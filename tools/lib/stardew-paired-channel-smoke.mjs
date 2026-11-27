import {
  appendHostPlayerScript,
  awaitHostPlayerRecords,
} from "../run-stardew-native-local-player-paired-companion-live-run.mjs";
import { executeFresh, observeFresh } from "./stardew-native-smoke-harness-v1.mjs";

const MORNING_READY_BUDGET_MS = 12000;

/**
 * THE 0-LLM CHANNEL SMOKE: does the mouth reach her, does an action come back, does a night cross.
 *
 * <p>
 * WHY THIS EXISTS. Every infrastructure fact on the co-op path - the Host's line arriving as
 * `multiplayer_chat{speaker}`, an execution coming back through her bridge, and a night crossing once both
 * bodies are in bed - was being measured by a ten-minute run with a live model in the loop, so a wiring
 * defect cost ten minutes and a model's own variance was mixed into the reading. This drives the same three
 * facts with NO model at all: `client.execute` is called directly, her turn never opens, and the whole thing
 * is bounded by the caller's budget (60 s is the target, and the world load dominates it).
 * </p>
 *
 * <p>
 * WHAT IT DOES NOT PROVE. That she would have chosen these actions herself. This is the channel, not the
 * companion: a green smoke means the wires carry speech, execution and a night, and a red one means the
 * infrastructure - never "she was slow".
 * </p>
 */

/** One line of the smoke's own evidence, so a reader can say which beat failed without the report. */
function beat(name, ok, detail) {
  return Object.freeze({ beat: name, ok, detail: Object.freeze({ ...detail }) });
}

/**
 * Drive the three beats against an ALREADY CONNECTED client.
 *
 * Everything is injected - the script document paths, the clock, the polling interval and the execute call
 * itself - so the same code runs in a test with fakes and in the live smoke with a real bridge.
 */
export async function runPairedChannelSmoke({
  hostPlayerScript,
  hostPlayerScriptRecords,
  observe,
  execute,
  facts,
  taskSentence,
  // THE THING THIS WORLD ACTUALLY PUBLISHES, with the action that clears it, and the map it sits on: a fixed
  // `weedTargets` target is a reading about one save.
  clearable = null,
  budgetMs = 60_000,
  now = () => Date.now(),
  pollMs = 250,
  sleepStep = Object.freeze({ stepId: "sleep", action: "sleep" }),
}) {
  const beats = [];
  const waitFor = async (predicate, timeoutMs) => {
    const deadline = now() + timeoutMs;
    while (now() < deadline) {
      const answer = await predicate();
      if (answer !== null && answer !== undefined) return answer;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, pollMs));
    }
    return null;
  };

  // 1. THE MOUTH REACHES HER. The Host speaks one line through his own script and her client must publish the
  //    reception - the fact the product turns into player input.
  const before = facts.multiplayerChats.length;
  // THE HOST WALKS NOWHERE ON HER ACCOUNT. His `say` is the beat; a walk would have to name HIS OWN farmhouse door, and
  // the only tile this runner can read is HERS - walking him to the companion's spot is walking him into the other
  // body's house. The fixture already puts him where he stands (`ResolveHostAutomationFarmArrival`), so the script is
  // one step: the line.
  const voiceSteps = [Object.freeze({ stepId: "smoke_say", action: "say", text: taskSentence })];
  const armedVoice = appendHostPlayerScript(hostPlayerScript, voiceSteps);
  if (!armedVoice.ok)
    return Object.freeze({ state: "blocked", reasonCode: `host_script_refused:${armedVoice.reason}`, beats });
  const saysSettled = await awaitHostPlayerRecords({
    path: hostPlayerScriptRecords,
    seqs: armedVoice.seqs,
    timeoutMs: Math.trunc(budgetMs / 3),
    now,
    pollMs,
  });
  const said = saysSettled.records.find((record) => record.stepId === "smoke_say") ?? null;
  // THE CHANNEL'S REFUSAL IS THE ANSWER, when it made one: `no_record` about a document the lane refused says nothing
  // about which step was wrong, and this run's step was refused before any of it was performed.
  const channelRefusal =
    saysSettled.records.find((record) => record.action === "script" && record.state === "rejected") ?? null;
  beats.push(
    beat("host_said_it", said?.state === "succeeded", {
      reasonCode: channelRefusal?.reasonCode ?? said?.reasonCode ?? "no_record",
      detail: channelRefusal?.detail ?? null,
    }),
  );

  // NORMALISED WHERE IT IS USED, not only where it is collected: run 24 printed the record's own keys here
  // (`payloadJson`, `eventId`, …) after the sink had been changed to push the payload, so the two places disagreed.
  const heardRecord = await waitFor(
    async () =>
      facts.multiplayerChats.length > before ? facts.multiplayerChats[facts.multiplayerChats.length - 1] : null,
    Math.trunc(budgetMs / 3),
  );
  const heard = heardRecord === null ? null : payloadObjectOf(heardRecord);
  const speakerIsTheHuman = heard !== null && typeof heard.speaker === "string" && heard.speaker !== "";
  beats.push(
    beat(
      "she_heard_the_human",
      speakerIsTheHuman && String(heard?.text ?? "").includes(String(taskSentence ?? "").slice(0, 4)),
      {
        speaker: heard?.speaker ?? null,
        textLength: String(heard?.text ?? "").length,
        // WHAT HER STREAM CARRIED, BY KIND: `speaker: null` is the same sentence for "her Mod published nothing" and
        // "the line arrived after this window", and eleven runs could not tell them apart.
        worldFactsSeen: Object.fromEntries(facts.worldFactKinds ?? []),
        payloadKeys: heard === null ? [] : Object.keys(heard).slice(0, 8),
      },
    ),
  );

  // 2. AN ACTION COMES BACK, with no model in the loop: her own client dispatches one tile-addressed clear.
  let executed = null;
  if (clearable !== null) {
    const snapshot = await observe();
    const accepted = await execute({
      action: clearable.action,
      args: {
        x: clearable.x,
        y: clearable.y,
        ...(clearable.expectedTargetId === null ? {} : { expectedTargetId: clearable.expectedTargetId }),
      },
      snapshot,
      requestId: `smoke_clear_${now()}`,
      idempotencyKey: `smoke_clear_${now()}`,
    });
    const settled = await waitFor(
      async () => facts.receipts.find((receipt) => receipt.executionId === accepted.executionId) ?? null,
      Math.trunc(budgetMs / 3),
    );
    executed = Object.freeze({
      executionId: accepted.executionId ?? null,
      state: settled?.state ?? null,
      reasonCode: settled?.reasonCode ?? null,
    });
  }
  // WHICH FAMILIES THIS WORLD ACTUALLY PUBLISHES, when none of the three clearable ones was found: `no_clearable_target` is the
  // same sentence for "the world has nothing" and "the world has something this harness never looks at".
  let familiesWhenNoTarget = [];
  if (executed === null) {
    const seen = await observe();
    familiesWhenNoTarget = Object.entries(seen.snapshot ?? seen)
      .filter(([key, rows]) => key.endsWith("Targets") && Array.isArray(rows) && rows.length > 0)
      .map(([key, rows]) => `${key}=${rows.length}`)
      .slice(0, 12);
  }
  beats.push(
    beat(
      "an_action_came_back",
      executed?.state === "succeeded",
      executed ?? Object.freeze({ reasonCode: "no_clearable_target", snapshotFamilies: familiesWhenNoTarget }),
    ),
  );

  // 3. THE NIGHT CROSSES ONCE BOTH BODIES ARE IN. She is put to bed through her own client; the Host follows
  //    the moment her sleep is a receipt, and the world's own date is the answer.
  const dayBefore = readDayOfMonth((await observe()).snapshot ?? (await observe()));
  // HER OWN ACTIONS TAKE HER INDOORS FIRST. `sleep` is refused with `not_home` while she stands on the Farm (run 28), and
  // the door she has to pass is the one the snapshot publishes - the smoke asks the world where the home door is instead of
  // knowing a coordinate, and warps nobody from outside.
  // HOME IS WHICHEVER FAMILY THE WORLD PUTS IT IN. `doorTargets` carries the doors a map keeps for itself; a farm's own
  // farmhouse is published as a `farmBuildingTargets` row instead (run 29 answered `her_home_door_not_published` because this
  // reader only asked the first family). Both are read, and the coordinate is taken from whichever field the row carries.
  const at = (row) => {
    const x = row?.x ?? row?.sourceX ?? row?.doorX ?? row?.humanDoorX ?? row?.tileX ?? row?.targetX;
    const y = row?.y ?? row?.sourceY ?? row?.doorY ?? row?.humanDoorY ?? row?.tileY ?? row?.targetY;
    return Number.isInteger(x) && Number.isInteger(y) ? { x, y } : null;
  };
  const named = (row) =>
    String(row?.targetLocation ?? row?.interiorLocation ?? row?.location ?? "").includes("FarmHouse");
  const snapshotForHome = (await observe()).snapshot ?? (await observe());
  const homeDoor =
    at((snapshotForHome?.doorTargets ?? []).find((door) => named(door))) ??
    at((snapshotForHome?.farmBuildingTargets ?? []).find((building) => named(building)));
  const homeCensus = Object.freeze({
    doors: (snapshotForHome?.doorTargets ?? []).slice(0, 3).map((row) => Object.keys(row).slice(0, 6).join("+")),
    buildings: (snapshotForHome?.farmBuildingTargets ?? [])
      .slice(0, 3)
      .map((row) => Object.keys(row).slice(0, 6).join("+")),
    warps: (snapshotForHome?.warps ?? []).slice(0, 3).map((row) => Object.keys(row).slice(0, 6).join("+")),
  });
  // THE DOOR HAS A RANGE. `enter_exit` on the farmhouse warp row was refused with `door_out_of_range` (run 34) while she stood
  // across the farm, so she walks there with her own action first - `move_to_tile`, the catalogs walking action - and only then
  // enters and sleeps.
  const herWalk =
    homeDoor === null
      ? Object.freeze({ executionId: null, refused: "her_home_door_not_published" })
      : await execute({
          action: "move_to_tile",
          args: { x: homeDoor.x, y: homeDoor.y },
          snapshot: await observe(),
          requestId: `smoke_walk_home_${now()}`,
          idempotencyKey: `smoke_walk_home_${now()}`,
        }).catch((error) => Object.freeze({ executionId: null, refused: String(error?.message ?? error) }));
  const herWalkReceipt =
    herWalk.executionId === null
      ? null
      : await waitFor(
          async () => facts.receipts.find((receipt) => receipt.executionId === herWalk.executionId) ?? null,
          Math.trunc(budgetMs / 3),
        );
  const reachedTheDoor = herWalkReceipt?.state === "succeeded";
  const herEntry =
    homeDoor === null || !reachedTheDoor
      ? Object.freeze({ executionId: null, refused: "her_home_door_not_reached" })
      : await execute({
          action: "enter_exit",
          args: { x: homeDoor.x, y: homeDoor.y },
          snapshot: await observe(),
          requestId: `smoke_home_${now()}`,
          idempotencyKey: `smoke_home_${now()}`,
        }).catch((error) => Object.freeze({ executionId: null, refused: String(error?.message ?? error) }));
  // WHAT THE ENTRY BECAME, not only that it was dispatched: `sent` was printed while she stayed on the Farm, and a refusal
  // carries the code that says why.
  const herEntryReceipt =
    herEntry.executionId === null
      ? null
      : await waitFor(
          async () => facts.receipts.find((receipt) => receipt.executionId === herEntry.executionId) ?? null,
          Math.trunc(budgetMs / 6),
        );
  const herSleep = await execute({
    action: "sleep",
    args: {},
    snapshot: await observe(),
    requestId: `smoke_sleep_${now()}`,
    idempotencyKey: `smoke_sleep_${now()}`,
  }).catch((error) => Object.freeze({ executionId: null, refused: String(error?.message ?? error) }));
  // HER NIGHT CANNOT SETTLE BEFORE THE HOST SLEEPS (the engine barrier needs every player), so a full-budget wait here spends the window on something that cannot
  // happen - measured 2026-11-26 (run 95): frames reached 120 and the run ended before the 300-frame grace, because this wait had already eaten the beat's time.
  const herNight = await waitFor(
    async () => facts.receipts.find((receipt) => receipt.executionId === herSleep.executionId) ?? null,
    Math.trunc(budgetMs / 8),
  );
  const followed = appendHostPlayerScript(hostPlayerScript, [sleepStep]);
  const hostNight = followed.ok
    ? await awaitHostPlayerRecords({
        path: hostPlayerScriptRecords,
        seqs: followed.seqs,
        timeoutMs: budgetMs,
        now,
        pollMs,
      })
    : { records: [], timedOut: true, reason: followed.reason };
  const hostSleep = hostNight.records.find((record) => record.stepId === sleepStep.stepId) ?? null;
  // THE DAY IS READ WHILE THE NIGHT IS STILL CROSSING, IF IT IS: both players declared ready (`ready=2/2`) and the engine's `doSleep`
  // runs after that, so a single read taken the instant her dispatch returned answers 5 -> 5 for a crossing that had not happened yet.
  // Measured 2026-11-26 (run 70): the Host's own sleep record settled `sleeping` - which only happens once `Date.TotalDays` moved or
  // `Game1.newDay` is set - while this line read the same day twice.
  const crossingDeadline = now() + Math.trunc(budgetMs / 2);
  let dayAfter = readDayOfMonth(await observe());
  while (dayAfter === dayBefore && now() < crossingDeadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(250, Math.trunc(pollMs))));
    dayAfter = readDayOfMonth(await observe());
  }
  // IS THE BRIDGE ALIVE AFTER THE CROSSING AT ALL? `herSleep: no_receipt` has two readings - her execution was invalidated by a disconnect, or her
  // receipt simply has not settled yet - and one `observe()` after the crossing tells them apart. Measured 2026-11-26: two attempts to wait longer both
  // ended in `bridge_response_timeout`, so this decides whether waiting is even possible.
  let bridgeAfterNight = "unknown";
  // THE MORNING HAS TO BE PLAYABLE, not merely numbered: a night that settles while an end-of-night menu still owns the screen leaves the next action
  // answering `menu_open` - measured 2026-11-26, the client carried `menu=ShippingMenu;fadeToBlack=true` for the whole wait.
  let nextMorningActionable = null;
  // A SINGLE SNAPSHOT IS THE WRONG INSTRUMENT FOR A MORNING. The night settles while the screen is still fading (run 102 dismissed the summary and the day_advanced
  // receipt arrived while `actionable` was still false), so this waits - inside a bound - for the screen the player actually gets, and reports whether it came.
  const morningDeadline = now() + MORNING_READY_BUDGET_MS;
  try {
    for (;;) {
      const morning = await observe();
      bridgeAfterNight = "alive";
      nextMorningActionable = (morning?.snapshot ?? morning)?.actionable === true;
      if (nextMorningActionable === true || now() >= morningDeadline) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  } catch (error) {
    bridgeAfterNight = String(error?.message ?? error);
  }
  // SHE SETTLES AFTER THE CROSSING, NOT BEFORE IT - and the bridge survives it (`bridgeAfterNight: alive`, measured 2026-11-26), so her receipt is
  // late rather than invalidated: the engine releases the execution when the new day starts. A request that times out mid-transition must not end the
  // wait, which is exactly what turned the two earlier attempts into `bridge_response_timeout`.
  let herNightLate = null;
  if (bridgeAfterNight === "alive" && herNight === null) {
    const settleDeadline = now() + Math.trunc(budgetMs / 3);
    while (herNightLate === null && now() < settleDeadline) {
      try {
        herNightLate = facts.receipts.find((receipt) => receipt.executionId === herSleep.executionId) ?? null;
        if (herNightLate === null) await observe();
      } catch {
        // A transition in progress answers nothing; keep waiting rather than failing the beat on it.
      }
      if (herNightLate === null) await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  const herSleepSeen = herNight ?? herNightLate;
  beats.push(
    beat("the_night_crossed", dayBefore !== null && dayAfter !== null && dayAfter !== dayBefore, {
      herSleep: herSleepSeen?.state ?? herSleep.refused ?? "no_receipt",
      // WHY IT WAS REFUSED, not only that it was: `rejected` alone sends the next reader to the harness instead of to the
      // engine's own refusal code.
      herSleepDetail: herNight?.reasonCode ?? herNight?.detail ?? herSleep.refused ?? null,
      herEntry: herEntry.refused ?? "sent",
      // A BARE `rejected` NAMES NOTHING - the rule this repository keeps paying for. State and code together, always.
      herEntryState:
        herEntryReceipt === null ? "no_receipt" : `${herEntryReceipt.state}:${herEntryReceipt.reasonCode ?? "?"}`,
      herWalk:
        herWalkReceipt === null
          ? (herWalk.refused ?? "no_receipt")
          : `${herWalkReceipt.state}:${herWalkReceipt.reasonCode ?? "?"}`,
      homeCensus,
      hostSleep: hostSleep?.state ?? (hostNight.timedOut === true ? "timed_out" : "no_record"),
      dayBefore,
      dayAfter,
      bridgeAfterNight,
      nextMorningActionable,
    }),
  );

  const failed = beats.find((entry) => entry.ok !== true) ?? null;
  return Object.freeze({
    state: failed === null ? "passed" : "failed",
    reasonCode: failed === null ? "channel_smoke_passed" : `channel_smoke_failed:${failed.beat}`,
    beats: Object.freeze(beats),
  });
}

/**
 * The first clearable thing this world publishes, with the action whose receipt proves it was cleared.
 *
 * The families a snapshot publishes are the world's own answer about itself: a farm with grass and stone and no weeds
 * answered `no_weeds_target` to a question about the wires.
 */
function firstClearable(snapshot) {
  const families = [
    // A MAILBOX IS A TARGET THIS WORLD ACTUALLY PUBLISHES. Measured 2026-11-26 (run 74): the snapshot's only non-empty families are
    // `colorTargets=1 cookingRecipeTargets=1 craftingRecipeTargets=11 doorTargets=18 farmBuildingTargets=11 mailboxTargets=1
    // refillWateringCanTargets=8 specialOrderTargets=4 wearableTargets=6` - no weed, grass, rock or bush row at all, because the paired
    // fixture skips both single-player Givens on this day-5 save. `claim_mail_attachment` is the one of those that asks for nothing but
    // the row's own `x`, `y` and `expectedTargetId`, which is exactly what this beat can supply.
    ["claim_mail_attachment", snapshot?.mailboxTargets],
    ["cut_weeds", snapshot?.weedTargets],
    ["cut_grass", snapshot?.grassTargets],
    ["break_rock", snapshot?.rockSourceTargets],
    // A BERRY BUSH IS A TARGET, NOT A DIFFERENT KIND OF DAY. This paired world publishes no weed/grass/rock family at all (measured
    // 2026-11-26, run 72: `snapshotFamilies` listed twenty-two families, none of them those three), so the beat looked empty while
    // the world had bushes. `harvest_bush` needs the row's own `expectedTargetId`, which is why the target travels with the choice.
    ["harvest_bush", snapshot?.bushTargets],
  ];
  for (const [action, rows] of families) {
    if (!Array.isArray(rows)) continue;
    const row = rows.find((entry) => Number.isInteger(entry?.x) && Number.isInteger(entry?.y)) ?? null;
    if (row !== null)
      return Object.freeze({
        action,
        x: row.x,
        y: row.y,
        expectedTargetId: typeof row.targetId === "string" ? row.targetId : null,
      });
  }
  return null;
}

/** The date the world itself publishes, or null when the reading does not carry one. */
function readDayOfMonth(snapshot) {
  const day = snapshot?.dayOfMonth ?? snapshot?.snapshot?.dayOfMonth ?? null;
  return Number.isSafeInteger(day) ? day : null;
}

/** Collect the two fact streams the smoke reads, in the shapes the beats above expect. */
/**
 * The semantic kind of a world fact, in the chain the BRIDGE ITSELF documents (`local-stardew-bridge.ts:124-126`):
 * `payload.kind` first, then the record's own `semanticKind`/`type`/`kind`. ONE helper for both readers below, because a
 * census that reads a different field than the detection is the defect this whole session has been paying for.
 */
/**
 * The fact's payload as an object: the record carries it as JSON text in `payloadJson` (`BridgeWorldFact.PayloadJson`) - named
 * the text sees no speaker - measured 2026-11-22, after the reception began publishing: two `multiplayer_chat` facts
 * arrived and the beat still read `speaker: null, textLength: 0`.
 */
function payloadObjectOf(fact) {
  // UNWRAP ONLY WHEN THERE IS SOMETHING TO UNWRAP. Calling this twice must give the same answer: a payload that has already
  // been unwrapped has neither `payloadJson` nor `payload`, and answering `{}` for it is how the second call destroyed the
  // first one's result (both smoke tests failed on exactly that).
  const carried = fact?.payloadJson ?? fact?.payload;
  let payload = carried === undefined ? fact : carried;
  if (typeof payload !== "string") return typeof payload === "object" && payload !== null ? payload : Object.freeze({});
  try {
    for (let depth = 0; depth < 3 && typeof payload === "string"; depth += 1) payload = JSON.parse(payload);
    return typeof payload === "object" && payload !== null ? payload : Object.freeze({});
  } catch {
    return Object.freeze({});
  }
}

function semanticKindOf(fact) {
  const candidate = fact?.payload?.kind ?? fact?.semanticKind ?? fact?.kind ?? fact?.type;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
}

export function createSmokeFactSink() {
  const multiplayerChats = [];
  const receipts = [];
  // WHAT HER STREAM ACTUALLY CARRIED, by kind: "her Mod published nothing" and "it arrived outside the window" are two
  // different defects, and a beat that says `speaker: null` for both cannot tell them apart.
  const worldFactKinds = new Map();
  return Object.freeze({
    multiplayerChats,
    receipts,
    worldFactKinds,
    onFact(fact) {
      // THE KIND IS THE FACT'S, NOT THE PAYLOAD'S: `semanticKind` sits beside `payload` on a world fact, so reading it out
      // of the payload answered `speaker: null` for a line the world had published - measured 2026-11-26, with
      // `host_said_it: chat_sent` on the other side of the same run.
      if (fact?.type === "world_fact" && semanticKindOf(fact) === "multiplayer_chat")
        multiplayerChats.push(payloadObjectOf(fact));
      if (fact?.type === "execution_receipt") receipts.push({ ...fact.payload, atMs: Date.now() });
      if (fact?.type === "world_fact") {
        const kind = semanticKindOf(fact) ?? "kind_absent";
        worldFactKinds.set(kind, (worldFactKinds.get(kind) ?? 0) + 1);
      }
    },
  });
}

/**
 * The live entry: her bridge only, no agent turn, no model.
 *
 * `openSession` is injected so this file never owns the runtime's construction - the caller passes the same
 * client factory the paired run uses, and nothing here can start a model turn by accident.
 */
export async function runLiveChannelSmoke({
  openSession,
  hostPlayerScript,
  hostPlayerScriptRecords,
  budgetMs = 90_000,
}) {
  const sink = createSmokeFactSink();
  const session = await openSession({ onFact: sink.onFact });
  const client = session.client;
  try {
    const observed = await observeFresh(client);
    const snapshot = observed.snapshot ?? observed;
    return await runPairedChannelSmoke({
      hostPlayerScript,
      hostPlayerScriptRecords,
      observe: async () => (await observeFresh(client)).snapshot ?? (await observeFresh(client)),
      execute: (request) => executeFresh(client, request),
      facts: sink,
      taskSentence: "去清杂草。",
      clearable: firstClearable(snapshot),
      budgetMs,
    });
  } finally {
    try {
      client?.close?.("channel_smoke_done");
    } catch {
      // A close that throws has already dropped what it could.
    }
    session?.dispose?.();
  }
}
