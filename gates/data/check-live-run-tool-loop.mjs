/**
// red-proof: history a finished run whose receipts repeat one refusal code past the ceiling whose receipts repeat one refusal code past the ceiling -> exit 1 naming the
//   streak (`move_to_tile:path_blocked_by_character x10 · ceiling 5`), measured on
//   `multiplayer-loop-13221e7b`; a run whose session files refuse a plan for adding no node -> exit 1 naming the
//   file; and the litter route, measured on the same run at 602 s: `sweep_scythe answered twig with
//   remove_placed_item` -> exit 1 with the litter and the clearer named
// source-invariant: a run directory is read as the Mod wrote it - receipts from `trace/*.jsonl` and session files from the runtime root - so the gate's population is whatever that run produced, never a list in this file
// source-expiry: when the runner publishes a typed refusal ledger, read that instead of parsing `trace/*.jsonl` and this declaration retires with the parsing
 * The tool-loop gate: a run that keeps failing the same way, at the same thing, must stop.
 *
 * WHY (measured 2026-12-04, `multiplayer-loop-dd3a784b`). A submitted plan queued seventeen nodes that all died with
 * `no_reachable_approach` while the plan kept going: the Mod attempts every queued node itself, and a `failed` node
 * propagates no skip to its siblings (`integrations/stardew/src/Core/FailedDependents.cs` - `Rejected` propagates a
 * `SkippedDependency` closure, `Failed` did not). Seventeen identical refusals are not seventeen decisions; they are one
 * blocker read seventeen times, and the run paid for each of them in wall clock and in `in_flight_not_done` emotes.
 *
 * THE POPULATION IS THE RUN'S OWN RECEIPTS, and the test is a STREAK: consecutive refusals of one action under one reason
 * code, with no successful mutation of that action between them. The gate does not decide what the streak means - a plan
 * that bails out ends it, and one that does not cannot. `REPEAT_CEILING` is the number of attempts a reader can still call
 * "she tried a few ways in"; the plan contract allows four.
 *
 *   node gates/data/check-live-run-tool-loop.mjs --run-dir <dir>
 *
 * Exit 0 passed, 1 failed, 2 blocked (no readable receipts), 3 unmeasured.
 */
export const gateDeclaration = {
  id: "check-live-run-tool-loop",
  domain: "data",
  tier: "l2",
  kind: "contract",
};

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { litterRouteCheck } from "./live-run-litter-route.mjs";

/** How many consecutive same-way refusals a run may still spend. Four is "a few ways in", five is a loop. */
export const REPEAT_CEILING = 5;

/** Refusals that are a fact about the action's own arguments, not about the world: they cannot be a loop. */
const TERMINAL_CODES = Object.freeze(["tool_not_selected", "unknown_action"]);

export function readReceipts(runDir) {
  const path = `${runDir}/trace/timeline.jsonl`;
  if (!existsSync(path)) return null;
  const receipts = [];
  for (const line of readFileSync(path, "utf8").trim().split("\n")) {
    if (line.length === 0) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type !== "execution_receipt") continue;
    const payload = event.payload ?? {};
    receipts.push(
      Object.freeze({
        actionId: String(payload.actionId ?? ""),
        state: String(payload.state ?? ""),
        reasonCode: typeof payload.reasonCode === "string" ? payload.reasonCode : null,
        detail: typeof payload.evidence?.detail === "string" ? payload.evidence.detail : null,
        // WHICH REQUEST CARRIED IT: one plan's ten nodes hitting the same blocker and ten plans each refused once are
        // the same number and different defects, so the identity travels with the receipt.
        requestId: typeof payload.requestId === "string" ? payload.requestId : null,
        atMs: Number.isFinite(event.atMs) ? event.atMs : null,
      }),
    );
  }
  return receipts;
}

/**
 * The longest run of same-action, same-code refusals with no success of that action in between.
 *
 * A success RESETS the streak for its own action: a plan that tried four ways, worked, and then met the blocker again
 * later is two episodes, and calling that a loop would punish the very recovery the contract asks for.
 */
/** The cause a refusal's own detail names ("reason=crop_already_watered"), or null when it names none. */
export function namedCause(receipt) {
  const detail = typeof receipt.detail === "string" ? receipt.detail : "";
  const match = /\breason=([^;\s]+)/u.exec(detail);
  return match === null ? null : match[1];
}

export function longestRepeatStreak(receipts) {
  const streaks = new Map();
  let worst = Object.freeze({ actionId: null, reasonCode: null, length: 0, requests: 0, causes: Object.freeze([]) });
  for (const receipt of receipts) {
    if (receipt.state === "succeeded") {
      // A SUCCESS RESETS EVERY REASON CODE THAT ACTION CARRYED: the keys are `action\u0000code`, so the action's whole
      // prefix leaves, not one spelling of it.
      const prefix = `${receipt.actionId}\u0000`;
      for (const key of [...streaks.keys()]) if (key.startsWith(prefix)) streaks.delete(key);
      continue;
    }
    if (receipt.reasonCode === null || TERMINAL_CODES.includes(receipt.reasonCode)) continue;
    const key = `${receipt.actionId}\u0000${receipt.reasonCode}`;
    const seen = streaks.get(key) ?? { length: 0, causes: new Set(), requests: new Set() };
    seen.length += 1;
    // HOW MANY REQUESTS CARRIED THE REFUSALS, not just how many there were: one plan whose ten nodes all hit the same
    // blocker is the `plan-bailout` question, while ten separate plans each refused once is the cross-plan question - and
    // the two read identically in a bare count. MEASURED `multiplayer-loop-a998908a`: `cut_weeds:insufficient_stamina x7`
    // over seven requests, where the per-plan ceiling (two) never fires.
    if (typeof receipt.requestId === "string" && receipt.requestId.length > 0) seen.requests.add(receipt.requestId);
    const cause = namedCause(receipt);
    if (cause !== null) seen.causes.add(cause);
    streaks.set(key, seen);
    if (seen.length > worst.length)
      worst = Object.freeze({
        actionId: receipt.actionId,
        reasonCode: receipt.reasonCode,
        length: seen.length,
        requests: seen.requests.size,
        causes: Object.freeze([...seen.causes].sort()),
      });
  }
  return worst;
}

export function readToolLoop(runDir) {
  /** ONE read of the sessions, because both plan checks read the same files. */
  function planRefusalCount() {
    return countPlanRefusals(runDir);
  }
  const receipts = readReceipts(runDir);
  if (receipts === null) return Object.freeze({ blocked: `no_receipts_at:${runDir}/trace/timeline.jsonl` });
  const refusals = receipts.filter((receipt) => receipt.state !== "succeeded").length;
  const worst = longestRepeatStreak(receipts);
  const checks = [
    Object.freeze({
      id: "a_run_does_not_spend_the_same_refusal_more_than_the_ceiling",
      status: worst.length < REPEAT_CEILING ? "passed" : "failed",
      reading:
        `${String(worst.actionId ?? "none")}:${String(worst.reasonCode ?? "none")} x${String(worst.length)}` +
        ` across ${String(worst.requests ?? 0)} request(s) · ceiling ${String(REPEAT_CEILING)}`,
      detail:
        worst.length < REPEAT_CEILING
          ? "no action was refused the same way five times in a row"
          : `the plan spent ${String(worst.length)} consecutive ${String(worst.reasonCode)} refusals of ` +
            `${String(worst.actionId)} with no success between them, over ${String(worst.requests ?? 0)} request(s): ` +
            ((worst.requests ?? 0) >= 3
              ? "the refusals are spread over several requests, which the per-plan bail-out cannot see - each plan was " +
                "refused once and stopped nothing"
              : "one blocker, read that many times"),
    }),
    spreadRefusalCheck(receipts),
    planRefusalCheck(planRefusalCount()),
    planReadingCheck(planRefusalCount()),
    litterRouteCheck(
      // EVERY receipt, not only the refused ones: the defect this check names has two shapes - a run that is TOLD a fixture action
      // clears a twig, and a run that simply CALLS one and succeeds. Measured `multiplayer-loop-cea1e9a5`: `remove_placed_item`
      // accepted on `type=Litter;tile=48,12;item=(O)294`, which the refusal-only population could not see.
      receipts.filter((receipt) => receipt.detail !== null),
    ),
    dayTaskStartedCheck(
      (() => {
        const reports = readDayReports(runDir);
        if (reports === null) return null;
        const opening = openingFeasibility(runDir);
        return reports.map((entry) =>
          Object.freeze({
            ...entry,
            openingUndecided: opening !== null && entry.taskId !== null && opening.undecided.has(entry.taskId),
          }),
        );
      })(),
    ),
    ranOutOfSeedCheck(readDayReports(runDir), receipts),
    boughtSeedAndSowedNothingCheck(readDayReports(runDir)),
    seedStillInHandCheck(readDayReports(runDir)),
    boughtAndStillRanOutCheck(readDayReports(runDir)),
  ];
  return Object.freeze({ receipts: receipts.length, refusals, streak: worst, checks });
}

/** The two directions a reader of this gate needs proved, in memory: five same-way refusals fail, four pass. */
export function selfCheck() {
  const repeat = (count) =>
    Array.from({ length: count }, () =>
      Object.freeze({ actionId: "cut_weeds", state: "rejected", reasonCode: "no_reachable_approach", atMs: 0 }),
    );
  const loop = longestRepeatStreak(repeat(REPEAT_CEILING));
  const few = longestRepeatStreak(repeat(REPEAT_CEILING - 1));
  return Object.freeze({
    loopLength: loop.length,
    fewLength: few.length,
    passed: loop.length === REPEAT_CEILING && few.length === REPEAT_CEILING - 1,
  });
}

/**
 * How often a plan was refused for adding no node, read from the sessions the run kept.
 *
 * `plan_script_empty_no_builder_call` and `plan_script_empty_no_node_added:*` are the two refusals a model meets when its
 * loop matched nothing; MEASURED 2026-12-04 (`multiplayer-loop-daac2b6a`): both appear in that run's own game sessions, and
 * the model's reply was to abandon the loop and hand-write coordinates - which is the blind spot Task 1 exists to close. A
 * refusal is allowed to exist; a run is not allowed to be refused for it.
 */
const EMPTY_PLAN_REFUSAL_CODE = /plan_script_empty_no_(?:builder_call|node_added)/u;

function lineCountsAsEmptyPlanRefusal(rawLine) {
  if (!EMPTY_PLAN_REFUSAL_CODE.test(rawLine)) return false;
  try {
    const parsed = JSON.parse(rawLine);
    if (parsed && typeof parsed === "object" && typeof parsed.message?.role === "string") {
      return parsed.message.role === "toolResult";
    }
  } catch {
    return true;
  }
  return true;
}

export function countPlanRefusals(runDir) {
  const root = `${runDir}/runtime-root`;
  if (!existsSync(root)) return null;
  let files = 0;
  let refusals = 0;
  let withoutReads = 0;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        stack.push(path);
        continue;
      }
      if (!entry.name.endsWith(".jsonl")) continue;
      files += 1;
      for (const rawLine of readFileSync(path, "utf8").split("\n")) {
        if (!lineCountsAsEmptyPlanRefusal(rawLine)) continue;
        refusals += 1;
        if (!rawLine.includes("snapshotReads")) withoutReads += 1;
      }
    }
  }
  return Object.freeze({ files, refusals, withoutReads });
}

/** The plan-refusal check: a run that was refused for adding no node is a run that had no loop to write. */
export function planRefusalCheck(counted) {
  if (counted === null)
    return Object.freeze({
      id: "a_plan_is_never_refused_for_adding_no_node",
      status: "unmeasured",
      reading: "no runtime-root sessions",
      detail: "this run kept no session jsonl, so the refusal cannot be counted",
    });
  return Object.freeze({
    id: "a_plan_is_never_refused_for_adding_no_node",
    status: counted.refusals === 0 ? "passed" : "failed",
    reading: `session files ${String(counted.files)} · refusals ${String(counted.refusals)}`,
    detail:
      counted.refusals === 0
        ? "no plan was refused for adding no node"
        : `${String(counted.refusals)} plan refusal(s) for adding no node: the model's loop matched nothing, which is the ` +
          "blind spot a typed row contract and a runtime sample exist to close",
  });
}

/**
 * A REFUSAL THAT SAYS NOTHING WAS COMPOSED MUST SAY WHAT WAS READ.
 *
 * The compiler records every collection a plan script touched and one real entry from them (`snapshotReads`), and until the
 * projection forwarded it the model received `{planStatus:"refused",reasonCode:"plan_script_empty_no_builder_call",dropped:[]}`
 * and nothing else. Measured `multiplayer-loop-5b8e09e7`: five such refusals, and her own note guesses "maybe snapshot has none
 * of those arrays?" - a question the answer knew.
 */
export function planReadingCheck(counted) {
  if (counted === null)
    return Object.freeze({
      id: "a_plan_refused_for_composing_nothing_says_what_it_read",
      status: "unmeasured",
      reading: "no runtime-root sessions",
      detail: "this run kept no session jsonl, so the refusals cannot be read",
    });
  return Object.freeze({
    id: "a_plan_refused_for_composing_nothing_says_what_it_read",
    status: counted.withoutReads === 0 ? "passed" : "failed",
    reading: `empty-plan refusals ${String(counted.refusals)} · without snapshotReads ${String(counted.withoutReads)}`,
    detail:
      counted.withoutReads === 0
        ? "every empty-plan refusal named the collections the script read"
        : `${String(counted.withoutReads)} refusal(s) of ${String(counted.refusals)} reached the model with no record of what the ` +
          "script read, so the model has to guess which family its loop missed",
  });
}

/**
 * A DAY THE COMPANION NEVER BEGAN IS NOT A DAY SHE TRIED AND LOST.
 *
 * The paired runner's day report already says which of the task's actions were attempted and which were never attempted,
 * but it says it in one prose `detail`. `multiplayer-loop-40154cce` day 2 (`a_fish_from_the_water`) read
 * `attempted move_to_tile, enter_exit, water_crop, refill_watering_can · never attempted … fish_here` with
 * `refusedReceipts: []` and `limitingFactors: []`: nothing refused her, she simply spent the day on the previous day's
 * work. Buried in prose, that is indistinguishable from a task that was tried and missed; as a named check it is the one
 * fact a reader needs first.
 */
export function dayTaskStartedCheck(reports) {
  if (reports === null || reports.length === 0)
    return Object.freeze({
      id: "a_day_task_is_at_least_begun",
      status: "unmeasured",
      reading: "no day reports",
      detail: "this run wrote no day_report, so no day can be asked whether it was begun",
    });
  // BEGUN IS COMPUTED HERE, from the day's OWN expected actions: a check must not depend on the reader having agreed with
  // it, or the two spellings drift exactly the way the day report's prose did.
  const begun = (entry) =>
    entry.begun === true ||
    entry.accepted === true ||
    entry.expected.some((action) => entry.attempted.includes(action));
  const neverStarted = reports.filter((entry) => entry.accepted !== true && !begun(entry));
  return Object.freeze({
    id: "a_day_task_is_at_least_begun",
    status: neverStarted.length === 0 ? "passed" : "failed",
    reading: `day reports examined ${String(reports.length)} · never begun ${String(neverStarted.length)}`,
    detail:
      neverStarted.length === 0
        ? "every day that was not achieved still put at least one of its task's actions into the world"
        : neverStarted
            .map((entry) => {
              const cause =
                entry.openingUndecided === true
                  ? " (the opening pass could not decide this task, so nothing could have begun it)"
                  : "";
              return `${String(entry.taskId ?? "?")}: expected=${entry.expected.join(",") || "?"} attempted=${entry.attempted.join(",") || "none"}${cause}`;
            })
            .join(" · "),
  });
}

/** The day reports of a run, with the task's actions split into attempted and never attempted. */
export function readDayReports(runDir) {
  const path = join(runDir, "trace", "timeline.jsonl");
  if (!existsSync(path)) return null;
  const reports = [];
  for (const line of readFileSync(path, "utf8").split(/\r?\n/u)) {
    if (line.trim().length === 0) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event?.type !== "day_report") continue;
    const detail = event.payload?.purpose?.detail;
    if (typeof detail !== "string") continue;
    const attempt = detail
      .split("\u00b7")
      .map((part) => part.trim())
      .find((part) => part.startsWith("attempted "));
    const never = detail
      .split("\u00b7")
      .map((part) => part.trim())
      .find((part) => part.startsWith("never attempted "));
    // THE STRUCTURED LIST WINS. MEASURED `multiplayer-loop-8767855b` day 1: the report carried
    // `actions: [till_soil, plant_seed, …]` and a purpose detail with no "attempted" clause at all, so a reader that parsed
    // only the prose answered "never begun 1" about a day that tilled 53 tiles and sowed 48 of them. One fact, two spellings
    // - and the array is what the report computed, while the prose is a rendering that legitimately drops clauses when there
    // are limits to name.
    const structured = Array.isArray(event.payload?.actions)
      ? event.payload.actions.filter((name) => typeof name === "string")
      : null;
    const listed = (part) =>
      part === undefined
        ? []
        : part
            .replace(/^(never )?attempted /u, "")
            .split(",")
            .map((name) => name.trim())
            .filter((name) => name.length > 0);
    reports.push(
      Object.freeze({
        dayOf: event.payload?.dayOf ?? null,
        taskId: event.payload?.purpose?.taskId ?? event.payload?.taskId ?? null,
        accepted: event.payload?.accepted,
        expected: Object.freeze(Array.isArray(event.payload?.expectedActions) ? event.payload.expectedActions : []),
        attempted: Object.freeze(structured ?? listed(attempt)),
        neverAttempted: Object.freeze(
          structured === null
            ? listed(never)
            : (event.payload?.expectedActions ?? []).filter(
                (name) => typeof name === "string" && !structured.includes(name),
              ),
        ),
        // THE DAY'S OWN SEED ARITHMETIC, because "she ran out of seeds and stayed home" is a fact the report already
        // carries and no gate read: `73b4a9ec` day 1 printed `sown 25 / tilled 60`, `left=0` on both ledgers and
        // `tilled_not_sown:35`, and nothing anywhere asked whether she bought more.
        //
        // AND THE TWO COUNTS OUT OF THE SENTENCE BESIDE IT, because `unsown` alone cannot see a day that stopped short of
        // its own window with seed in the bag. MEASURED `multiplayer-loop-a87fcb34` day 1: `56/60 tiles in the window tilled
        // and sown (sown 56, tilled 56 …)`, `seed_ledger:(O)472:sown=56;bought=45;left=4` and `tilled_not_sown` ABSENT - the
        // four missing tiles were never tilled, so every seed gate answered `not_measured` about a day that plainly stopped
        // four tiles and four seeds short.
        window: (() => {
          const match = /(\d+)\/(\d+) tiles in the window/u.exec(String(event.payload?.purpose?.countDetail ?? ""));
          return match === null ? null : { sown: Number(match[1]), declared: Number(match[2]) };
        })(),
        unsown: (() => {
          const entry = (event.payload?.purpose?.limitingFactors ?? []).find(
            (factor) => typeof factor === "string" && factor.startsWith("tilled_not_sown:"),
          );
          return entry === undefined ? null : Number(entry.slice("tilled_not_sown:".length));
        })(),
        seedLedgersLeftZero: (event.payload?.purpose?.limitingFactors ?? []).filter(
          (factor) => typeof factor === "string" && factor.startsWith("seed_ledger:") && factor.includes("left=0"),
        ).length,
        // THE OTHER HALF OF THE SAME LEDGER: `multiplayer-loop-a998908a` day 1 tilled 59, sowed 10 and ended holding five
        // seeds, so "ran out" and "stopped holding them" are two readings of one line and no gate read the second.
        seedLedgersLeftHeld: (event.payload?.purpose?.limitingFactors ?? []).reduce((held, factor) => {
          if (typeof factor !== "string" || !factor.startsWith("seed_ledger:")) return held;
          const match = /left=(\d+)/u.exec(factor);
          return held + (match === null ? 0 : Number(match[1]));
        }, 0),
        finalGameTime: typeof event.payload?.finalGameTime === "number" ? event.payload.finalGameTime : null,
        // A DAY THAT BOUGHT AND STILL SOWED NOTHING: `multiplayer-loop-6a7277a4` day 1 tilled 60, bought 35, held 50 and
        // sowed 0. The ledger says `bought=35;left=50` and the count says `sown 0`, and no gate read the pair.
        seedLedgersBought: (event.payload?.purpose?.limitingFactors ?? []).filter(
          (factor) =>
            typeof factor === "string" && factor.startsWith("seed_ledger:") && !/(?:^|;)bought=0(?:;|$)/u.test(factor),
        ).length,
        heldSeed: (() => {
          const held = (event.payload?.purpose?.limitingFactors ?? [])
            .filter((factor) => typeof factor === "string" && factor.startsWith("seed_ledger:"))
            .map((factor) => Number(/(?:^|;)left=(\d+)/u.exec(factor)?.[1] ?? 0));
          return held.length === 0 ? null : held.reduce((sum, count) => sum + count, 0);
        })(),
        sown: typeof event.payload?.purpose?.patchSownTiles === "number" ? event.payload.purpose.patchSownTiles : null,
        // BEGUN means one of the TASK's own actions reached the world. What she did instead of the task (`water_crop` on
        // a fishing day) is not evidence of starting it, and a run that reports `attempted` without that distinction
        // reads as a day she tried.
        begun:
          event.payload?.accepted === true ||
          (Array.isArray(event.payload?.expectedActions)
            ? event.payload.expectedActions.some((action) => listed(attempt).includes(action))
            : listed(attempt).length > 0),
      }),
    );
  }
  return reports;
}

/**
 * A DAY THAT RAN OUT OF SEED AND BOUGHT NONE.
 *
 * <p>
 * `multiplayer-loop-73b4a9ec` day 1: `25/60`, `sown 25`, `tilled 60`, `tilled_not_sown:35`, both `seed_ledger` lines
 * `left=0`, `refusedReceipts: []`, and **no `shop_purchase` anywhere**. The same run family elsewhere reached 60/60 by
 * buying (`dfa64643`, `40154cce` bought 36). Nothing refused her and nothing was missing from the world: she simply stopped
 * when her pocket ran out, and the report recorded that fact in three fields no gate read together.
 * </p>
 *
 * <p>
 * WHICH DAYS THIS ASKS ABOUT: a day whose purpose was not achieved, that left ground tilled but unsown, and whose ledgers
 * say she held nothing. A day that never tilled ground (a fishing day) has no such arithmetic and is `unmeasured` for this
 * question, not a pass.
 * </p>
 */
/**
 * A DAY THAT ENDED WITH SEED IN THE BAG AND GROUND READY TO TAKE IT.
 *
 * <p>
 * MEASURED `multiplayer-loop-a998908a` day 1: 59 tiles tilled, **10 sown**, `left=5` seeds in the bag and `bought=0` - and
 * every `plant_seed` she sent succeeded (`seed_planted × 10`, the last at 123650 ms, two minutes into a 648 s day). Neither
 * existing seed gate could see it: `ran_out_of_seed` asks about a bag at zero, `bought_seed_sowed_some` asks about a day
 * that bought seeds. A day that stops sowing while still holding them has no gate at all.
 * </p>
 *
 * <p>
 * THE READING KEEPS TIME BESIDE IT: `finalGameTime` is printed, because "she stopped at 09:20 with 49 tiles ready" and
 * "she stopped at 01:50 when the day ran out" are the same numbers and different stories.
 * </p>
 */
/**
 * A DAY THAT FILLED THE BAG AND STILL RAN DRY WITH PREPARED GROUND LEFT.
 *
 * <p>
 * MEASURED 2026-12-08 (`multiplayer-loop-91105daa` day 1): `39/60`, `seed_ledger:(O)472 sow=39 bought=24 left=0`,
 * `tilled_not_sown:18`. She BOUGHT, which is why `a_day_that_ran_out_of_seed_bought_some` passed - and she still stopped with
 * eighteen tilled tiles bare and nothing in the bag, which no gate read because `a_day_that_ends_with_seed_in_hand_and_ground_ready`
 * requires seed left in hand.
 * </p>
 *
 * <p>
 * IT DELIBERATELY DOES NOT SAY SHE GAVE UP. A second trip to the shop is not in a day report, so a name like
 * "did_not_try_again" would promise more than the population can prove - the same defect as a task called `mine_ladder_to_depth`
 * whose criterion only asked for `enter_mine` and `use_mine_ladder`. What this gate knows is the pair: the bag was filled and
 * then emptied with ground ready.
 * </p>
 */
export function boughtAndStillRanOutCheck(reports) {
  const id = "a_day_that_bought_seed_and_still_ran_out";
  if (reports === null)
    return Object.freeze({ id, status: "not_measured", reading: "no day_report", detail: "no report to ask" });
  const relevant = reports.filter(
    (report) =>
      report.accepted !== true &&
      typeof report.unsown === "number" &&
      report.unsown > 0 &&
      typeof report.seedLedgersBought === "number" &&
      report.seedLedgersBought > 0 &&
      typeof report.seedLedgersLeftHeld === "number" &&
      report.seedLedgersLeftHeld === 0,
  );
  if (relevant.length === 0)
    return Object.freeze({
      id,
      status: "not_measured",
      reading: "no day ended with an empty bag after filling it, while prepared ground stayed bare",
      detail:
        "a day that never bought is the zero-purchase gate's finding, and a day that still holds seed is the seed-in-hand gate's",
    });
  return Object.freeze({
    id,
    status: "failed",
    reading: relevant
      .map((report) => {
        const filled = `${String(report.seedLedgersBought)} ledger(s) filled`;
        const unsown = `unsown ${String(report.unsown)}`;
        const window =
          report.window === null || typeof report.window !== "object"
            ? ""
            : ` · window ${String(report.window.sown)}/${String(report.window.declared)}`;
        return `day ${String(report.dayOf)} · ${filled} · left 0 · ${unsown}${window}`;
      })
      .join(" · "),
    detail:
      "the bag was filled at least once and still emptied with prepared ground left; whether a second trip was attempted is" +
      " not in this report, so this gate does not claim she gave up",
  });
}

export function seedStillInHandCheck(reports) {
  const id = "a_day_that_ends_with_seed_in_hand_and_ground_ready";
  if (reports === null)
    return Object.freeze({ id, status: "not_measured", reading: "no day_report", detail: "no report to ask" });
  // TWO SHAPES OF "STOPPED WITH SEED IN THE BAG", because they are two readings of one day and a reader acting on them does
  // different work: ground ALREADY TILLED and never sown (`tilled_not_sown`, the original finding) and a day that stopped short
  // of its own WINDOW with seed left (`multiplayer-loop-a87fcb34` day 1: 56 of 60, sowed 56, tilled 56, `left=4`) - the second
  // has no `tilled_not_sown` line at all, so the original population could not see it and answered `not_measured`.
  const relevant = reports.filter(
    (report) =>
      report.accepted !== true &&
      ((typeof report.unsown === "number" && report.unsown > 0) ||
        (report.window !== null &&
          typeof report.window === "object" &&
          report.window.sown < report.window.declared &&
          typeof report.seedLedgersLeftHeld === "number" &&
          report.seedLedgersLeftHeld > 0)),
  );
  if (relevant.length === 0)
    return Object.freeze({
      id,
      status: "not_measured",
      reading: "no day left tilled ground unsown, and no day stopped short of its window holding seed",
      detail: "no day can be asked",
    });
  const holding = relevant.filter(
    (report) => typeof report.seedLedgersLeftHeld === "number" && report.seedLedgersLeftHeld > 0,
  );
  if (holding.length === 0)
    return Object.freeze({
      id,
      status: "passed",
      reading: `days ${String(relevant.length)} · none ended holding seed`,
      detail: "every day that left ground ready had an empty bag, which is a supply question and a different gate",
    });
  return Object.freeze({
    id,
    status: "failed",
    reading: holding
      .map((report) => {
        const shortOf =
          report.window === null || typeof report.window !== "object"
            ? ""
            : ` · window ${String(report.window.sown)}/${String(report.window.declared)}`;
        const unsown = typeof report.unsown === "number" ? ` · unsown ${String(report.unsown)}` : "";
        return (
          `day ${String(report.dayOf)}${unsown}${shortOf} · seed still held ${String(report.seedLedgersLeftHeld)}` +
          ` · finalGameTime ${String(report.finalGameTime ?? "?")}`
        );
      })
      .join(" · "),
    detail:
      "the day ended with seed in the bag and ground still owed to it; the plan that addressed the sowing stopped before the " +
      "field did, and nothing re-read the field",
  });
}

/**
 * ONE REFUSAL, SPREAD OVER SEVERAL PLANS.
 *
 * <p>
 * MEASURED `multiplayer-loop-a998908a`: `move_to_tile:native_path_ended` was refused nine times across nine requests and
 * `cut_weeds:insufficient_stamina` seven times across seven. The per-plan bail-out (`plan-bailout.ts`, ceiling two, nothing
 * proved in between) never fires on that shape - each plan was refused once and then ended - so a whole day can spend a
 * third of its dispatches on one blocker and no gate says so.
 * </p>
 *
 * <p>
 * THE THRESHOLD IS THE SAME CEILING the per-plan check uses, because the question is the same one asked of a different
 * population: five attempts at one cause is where a reader may still call it "trying a few ways in", and past that it is
 * the day repeating itself. The population is bounded to streaks where the refusals outnumber the plans by less than
 * two - i.e. essentially one refusal per plan - so a single plan grinding through its own four attempts is left to the
 * per-plan check rather than reported twice.
 * </p>
 */
export function spreadRefusalCheck(receipts) {
  const id = "one_refusal_spread_over_several_plans_is_named";
  if (receipts === null)
    return Object.freeze({ id, status: "not_measured", reading: "no receipts", detail: "no timeline to read" });
  const worst = longestRepeatStreak(receipts);
  const requests = worst.requests ?? 0;
  if (worst.length < REPEAT_CEILING)
    return Object.freeze({
      id,
      status: "passed",
      reading: `worst streak ${String(worst.length)} · ceiling ${String(REPEAT_CEILING)}`,
      detail: "no cause was refused the ceiling's worth of times",
    });
  if (requests < REPEAT_CEILING)
    return Object.freeze({
      id,
      status: "passed",
      reading: `${String(worst.actionId)}:${String(worst.reasonCode)} x${String(worst.length)} in ${String(requests)} request(s)`,
      detail: "the refusals came from one or two plans, which the per-plan bail-out already covers",
    });
  return Object.freeze({
    id,
    status: "failed",
    reading: `${String(worst.actionId)}:${String(worst.reasonCode)} x${String(worst.length)} across ${String(requests)} request(s)`,
    detail:
      "each plan was refused once and stopped nothing, so no per-plan ceiling can see this: the day kept handing her the " +
      "same blocker instead of noticing it",
  });
}

export function ranOutOfSeedCheck(reports, receipts) {
  if (reports === null)
    return Object.freeze({
      id: "a_day_that_ran_out_of_seed_bought_some",
      status: "not_measured",
      reading: "no day_report",
      detail: "this run wrote no day_report",
    });
  const bought = (receipts ?? []).filter((receipt) => receipt.actionId === "shop_purchase").length;
  const stuck = reports.filter(
    (report) =>
      report.accepted !== true &&
      typeof report.unsown === "number" &&
      report.unsown > 0 &&
      report.seedLedgersLeftZero > 0,
  );
  const relevant = reports.filter((report) => typeof report.unsown === "number" && report.unsown > 0);
  if (relevant.length === 0)
    return Object.freeze({
      id: "a_day_that_ran_out_of_seed_bought_some",
      status: "not_measured",
      reading: "no day left tilled ground unsown",
      detail: "no day reported tilled_not_sown, so no day can be asked about seed supply",
    });
  // A DAY WITH NO SEED LEDGER AT ALL IS NOT A DAY THAT STILL HELD SEED. MEASURED round 95e6d4a2 (2026-12-08) day 1: `0/60`,
  // `tilled_not_sown:60`, `nothing_sown` and NO ledger line - she never held seed and never bought any. `stuck` was empty
  // (`seedLedgersLeftZero === 0`) so this answered `passed` with "every day that left ground tilled still held seed", which is
  // the opposite of the report: `left=0` means "the ledger says none left" and "no ledger" means "she never had any", and only
  // one of those is a day that can still be worked.
  const neverHeld = reports.filter(
    (report) =>
      report.accepted !== true &&
      typeof report.unsown === "number" &&
      report.unsown > 0 &&
      report.heldSeed === null &&
      (report.seedLedgersBought ?? 0) === 0,
  );
  if (stuck.length === 0 && neverHeld.length === 0)
    return Object.freeze({
      id: "a_day_that_ran_out_of_seed_bought_some",
      status: "passed",
      reading: `days ${String(relevant.length)} · bought ${String(bought)}`,
      detail: "every day that left ground tilled still held seed, or bought what it needed",
    });
  if (bought > 0)
    return Object.freeze({
      id: "a_day_that_ran_out_of_seed_bought_some",
      status: "passed",
      reading: `days ${String(relevant.length)} · bought ${String(bought)}`,
      detail: "a purchase happened in this run, so running out was not the end of it",
    });
  if (stuck.length === 0) {
    const empty = neverHeld[0];
    return Object.freeze({
      id: "a_day_that_ran_out_of_seed_bought_some",
      status: "failed",
      reading: `day ${String(empty.dayOf)} · unsown ${String(empty.unsown)} · no seed ledger · shop_purchase 0`,
      detail: `day ${String(empty.dayOf)} left ${String(empty.unsown)} tilled tiles unsown, its report carries no seed ledger and the run bought nothing: the report cannot say she was short of seed, so what stopped her is not in these numbers`,
    });
  }
  const worst = stuck[0];
  return Object.freeze({
    id: "a_day_that_ran_out_of_seed_bought_some",
    status: "failed",
    reading: `day ${String(worst.dayOf)} · unsown ${String(worst.unsown)} · seed ledgers at zero ${String(worst.seedLedgersLeftZero)} · shop_purchase 0`,
    detail: `day ${String(worst.dayOf)} left ${String(worst.unsown)} tilled tiles unsown with no seed held and never bought any: the seeds are bought at a shop the world publishes, so a day that ends here stopped rather than ran out`,
  });
}

/**
 * A DAY THAT BOUGHT SEED AND SOWED NONE OF IT.
 *
 * <p>
 * MEASURED `multiplayer-loop-6a7277a4` day 1: `0/60 tiles … (sown 0, tilled 60 …)`, `seed_ledger:(O)472:sown=0;bought=35;left=50`,
 * `tilled_not_sown:60`, `nothing_sown`. She walked to Pierre, bought thirty-five, held fifty - and put none of them in the
 * ground. `ranOutOfSeedCheck` answers `passed` here, because a purchase happened somewhere in the run: buying was the step
 * it asked about, and this is the step after buying.
 * </p>
 *
 * <p>
 * WHICH DAYS THIS ASKS ABOUT: a day whose purpose was not achieved, that left tilled ground unsown, and whose ledger says
 * it bought seed. A day that bought nothing is the other question's; a day that achieved its purpose is nobody's.
 * </p>
 */
export function boughtSeedAndSowedNothingCheck(reports) {
  const id = "a_day_that_bought_seed_sowed_some";
  if (reports === null)
    return Object.freeze({
      id,
      status: "not_measured",
      reading: "no day_report",
      detail: "this run wrote no day_report",
    });
  const relevant = reports.filter(
    (report) =>
      report.accepted !== true &&
      typeof report.unsown === "number" &&
      report.unsown > 0 &&
      (report.seedLedgersBought ?? 0) > 0,
  );
  if (relevant.length === 0)
    return Object.freeze({
      id,
      status: "not_measured",
      reading: "no day bought seed and left ground unsown",
      detail: "no day reports both a seed purchase and tilled ground left unsown",
    });
  const empty = relevant.filter((report) => report.sown === 0);
  if (empty.length === 0)
    return Object.freeze({
      id,
      status: "passed",
      reading: `days ${String(relevant.length)}`,
      detail: "every day that bought seed sowed some of it",
    });
  const worst = empty[0];
  return Object.freeze({
    id,
    status: "failed",
    reading: `day ${String(worst.dayOf)} · bought · held ${String(worst.heldSeed)} · sown ${String(worst.sown)} · unsown ${String(worst.unsown)}`,
    detail:
      `day ${String(worst.dayOf)} bought seed, held ${String(worst.heldSeed)}, left ${String(worst.unsown)} tilled tiles unsown ` +
      `and sowed ${String(worst.sown)}: the seeds are in the bag and the ground is ready, so the missing step is the planting.`,
  });
}

/**
 * THE OPENING LIST SAYS WHICH TASKS THE WORLD COULD ALREADY ANSWER, and the day report never repeated it.
 *
 * `paired_opening_world` prints `tasks 21 · feasible 12 · infeasible 0 · undecided 9 (…)`; `multiplayer-loop-40154cce`
 * then spent day 2 on `a_fish_from_the_water`, one of the nine the opening pass could not decide, and its day report says
 * only `never attempted fish_here`. Reading the opening line back gives the failure a cause it can act on: a task nobody
 * could decide is not the companion's fault, and it is not the same defect as a task she could have begun and did not.
 */
export function openingFeasibility(runDir) {
  const path = join(runDir, "trace", "timeline.jsonl");
  if (!existsSync(path)) return null;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/u)) {
    if (!line.includes("paired_opening_world")) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const detail = event?.payload?.detail;
    if (typeof detail !== "string") continue;
    const undecided = /undecided \d+ \(([^)]*)\)/u.exec(detail);
    const names = new Set(
      (undecided?.[1] ?? "")
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name.length > 0),
    );
    return Object.freeze({ undecided: names });
  }
  return null;
}

const option = (name) => {
  const index = process.argv.indexOf(name);
  return index < 0 || index + 1 >= process.argv.length ? null : process.argv[index + 1];
};

const runDir = option("--run-dir");
// ONLY THE SCRIPT IS A COMMAND: importing this module (its own test does) must not set an exit code or print.
const executedAsCommand = process.argv[1]?.endsWith("check-live-run-tool-loop.mjs") === true;
if (!executedAsCommand) {
  // imported: the functions above are the whole surface
} else if (process.argv.includes("--self-check")) {
  // THE AUTOMATED HALF, for CI: the ceiling must still separate a loop from a few ways in.
  const reading = selfCheck();
  process.stdout.write(`streaks examined 2 · loop ${String(reading.loopLength)} · few ${String(reading.fewLength)}\n`);
  if (!reading.passed) process.exitCode = 1;
} else if (runDir === null) {
  process.stdout.write("usage: node gates/data/check-live-run-tool-loop.mjs --run-dir <finished run>\n");
  process.exitCode = 2;
} else {
  const reading = readToolLoop(runDir);
  const blocked = reading.blocked ?? null;
  const failed = (reading.checks ?? []).filter((entry) => entry.status === "failed");
  const status = blocked !== null ? "blocked" : failed.length > 0 ? "failed" : "passed";
  const report = {
    gate: "live_run_tool_loop/v1",
    runDir,
    status,
    receiptsExamined: reading.receipts ?? 0,
    examined: reading.receipts ?? 0,
    refusalsExamined: reading.refusals ?? 0,
    longestStreak: reading.streak ?? null,
    checks: reading.checks ?? [],
    ...(blocked === null ? {} : { blocked }),
  };
  process.stdout.write(
    `receipts examined ${String(report.receiptsExamined)} · refusals ${String(report.refusalsExamined)} · ` +
      `longest same-way streak ${String(reading.streak?.length ?? 0)}\n`,
  );
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (status === "blocked") process.exitCode = 2;
  else if (status === "failed") process.exitCode = 1;
}
