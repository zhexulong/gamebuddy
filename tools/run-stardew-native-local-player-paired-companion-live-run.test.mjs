// red-proof: history  both s1_attention cases were red here before the named prerequisite (56/54/2, measured 2026-12-06);
//   the two-segment readings case below was red on the pre-fix single-segment population: `examined 2` not 8,
//   `observeCalls 0` not 3, delivery `turns 2 / accounted 2 / unaccounted 3 / delivery_account_unaccounted_pieces` not
//   `5 / 5 / 0 / null`, and `cache_read_share 0.5258` with `cache_read_share_below_threshold` not `0.93132` measured.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  fixtureActions,
  fixtureScenario,
} from "../packages/stardew-tooling/src/stardew-native-local-player-fixture.mjs";
import { summarizeHostLogAccounts } from "./lib/host-log-accounts.mjs";
import { collectMemoryCacheLedger } from "./lib/memory-cache-ledger.mjs";
import { parseReceiptEvidence } from "./lib/multiday-baseline.mjs";
import { DAILY_TASK_PROMPT_ZH, dayTaskSchedule } from "./lib/multiday-daily-tasks.mjs";
import { resolvePairedScenarioConfig } from "./lib/paired-companion-scenarios.mjs";
// THE DOORWAY CHORE'S OWN RULES: what a scheduled interruption may cost the day, and what one may cost at all.
import {
  coopInterruptSkipReason,
  deliverScheduledCoopPrompts,
  midDayCoopPromptsForDay,
} from "./lib/paired-companion-coop-interaction.mjs";
import { readPlacementHandshake } from "./lib/paired-companion-placement.mjs";
// THE PRECONDITION THIS MACHINE CANNOT GIVE, as a reason code rather than a date: the reader lives beside the suite it serves.
import { s1StagingGap } from "./lib/paired-run-staging-gap.mjs";
import { TURN_DELIVERY_PREFIX } from "./lib/presentation-delivery-account.mjs";
import { readToolTiming, TOOL_TIMING_CATEGORIES } from "./lib/tool-timing.mjs";
import {
  COOP_INTERRUPT_MINUTE_BUDGET,
  COOP_INTERRUPT_RETURN_MINUTES,
  coopInterruptAdmission,
  coopInterruptLastHandoverHhmm,
  coopInterruptSpend,
} from "./live-run/stardew/coop-interrupt-policy.mjs";
import { readObservationUsage } from "./live-run/stardew/observation-usage.mjs";
import {
  COVENANT_LINE,
  COVENANT_PROMISE_TOKENS,
  COVENANT_SUBJECT_TOKENS,
  covenantIsFieldDerivable,
  judgeCrossDayMemory,
  worldVocabularyTokens,
} from "./live-run/stardew/paired-memory-recall-attribution.mjs";
import { normalizeReceipt } from "./live-run/stardew/stardew-paired-companion-receipts.mjs";
import {
  assessTacitHabitWorld,
  TACIT_DAY_TWO_FOLLOW_UP,
  TACIT_DAY_TWO_GREETING,
  TACIT_HABIT,
  tacitAntiLeakageReading,
} from "./live-run/stardew/tacit-habit-action.mjs";
import {
  collectPairedSharedReadings,
  collectPairedWholeRunReadings,
} from "./run-stardew-native-local-player-paired-companion-live-run.mjs";

// ---- the emote vocabulary the day timeline speaks ------------------------------------------
test("every emote the day timeline arms is a word this Mod's own table carries", () => {
  // source-invariant: the closed set is `ExecutionManager.EmoteMap` (a declaration), and `HostPlayerScript.PerformEmote` refuses
  // any word outside it by name (`invalid_emote`) - a refusal stops the whole channel, which on this path would take the night
  // with it. Measured 2026-11-27: the noon emote was armed as " happy" with a leading space and would have been refused.
  // source-expiry: delete with the day timeline in the paired runner, or when that table stops being the vocabulary.
  const table = readFileSync(
    new URL("../integrations/stardew/farmhandexecutioncontroller.expressionactions.cs", import.meta.url),
    "utf8",
  );
  const words = [...table.matchAll(/\["([a-z_]+)"\]\s*=/gu)].map((match) => match[1]);
  assert.ok(words.length > 0, "the Mod's emote table declares at least one word");
  const runner = readFileSync(
    new URL("./run-stardew-native-local-player-paired-companion-live-run.mjs", import.meta.url),
    "utf8",
  );
  const armed = [...runner.matchAll(/emote:\s*"([^"]*)"/gu)].map((match) => match[1]);
  assert.ok(armed.length > 0, "the day timeline arms at least one emote");
  for (const word of armed)
    assert.ok(words.includes(word), `the day timeline arms "${word}", which the Mod's table does not carry`);
});

import {
  appendHostPlayerScript,
  awaitHostPlayerRecords,
  HOST_PLAYER_SCRIPT_SCHEMA,
  readHostPlayerRecords,
  sealHostPlayerScript,
} from "./lib/stardew-host-player-script.mjs";
import {
  gameClockHhmmFromMs,
  gameClockMs,
  gameClockMsFromInGameTime,
  receiptTargetTile,
  snapshotClock,
} from "./lib/stardew-player-probe-driver.mjs";
import {
  allocationLeaksTile,
  attentionStaging,
  budgetExhausted,
  coopInterruptHandbackLines,
  crossSurfaceGateEntry,
  DAILY_PAIRED_SLICES,
  fixtureGapLine,
  gameMinutesBetween,
  HOST_BED_TIME_SOURCE,
  judgeConcurrentClaim,
  judgeCoopNight,
  judgeJointAttention,
  PAIRED_SLICES,
  planHostAttentionScript,
  planHostClaimScript,
  planHostNightScript,
  readHostNightFromSleepRecord,
  readPairedOptions,
  renderSliceLine,
  reportGateWeights,
  requestedRotationDays,
  rotationDaysAfterOpeningDay,
  runPairedLiveRun,
  S1_INTERACTION_RADIUS_TILES,
  sliceAllocation,
  topologyFacts,
} from "./run-stardew-native-local-player-paired-companion-live-run.mjs";

// needsHostArtifact: this file drives `runPairedLiveRun`, which reaches `judgeTaskPurpose`, and that module loads
// `host/dist-test/games/stardew/stardew-completion-contracts.js` on purpose, lazily. `gates/arch/check-head-build.mjs` runs a
// worktree with no `host/dist-test` (gitignored), so the compile must run for this file even when every changed file is
// `.mjs` - measured `27e5889dd`: without it this suite's first day-loop case failed at 2 337 ms and then hung to the 300 s budget.
export const needsHostArtifact = true;

const scratch = () => mkdtempSync(join(tmpdir(), "gb-paired-"));

test("a run opening on day one schedules day two once and continues the night loop at day three", () => {
  assert.deepEqual(
    rotationDaysAfterOpeningDay({ startDay: 1, days: 2 }),
    [],
    "day two belongs to the opening block and must not be run a second time by the night loop",
  );
  assert.deepEqual(rotationDaysAfterOpeningDay({ startDay: 1, days: 4 }), [3, 4]);
  assert.deepEqual(rotationDaysAfterOpeningDay({ startDay: 2, days: 4 }), [3, 4]);
  assert.deepEqual(rotationDaysAfterOpeningDay({ startDay: 4, days: 6 }), [5, 6]);
  assert.deepEqual(rotationDaysAfterOpeningDay({ startDay: 4, days: 4 }), []);
});

test("evening leisure excludes its opening evening day from missing rotation-day records", () => {
  assert.deepEqual(requestedRotationDays({ startDay: 1, days: 2, eveningLeisure: true }), [2]);
  assert.deepEqual(requestedRotationDays({ startDay: 1, days: 2 }), [1, 2]);
  assert.deepEqual(requestedRotationDays({ startDay: 2, days: 3, eveningLeisure: true }), [2, 3]);
});

/** The runner itself, spawned by the preflight cases at the end of this file as the process it really is. */
const RUNNER_URL = new URL("./run-stardew-native-local-player-paired-companion-live-run.mjs", import.meta.url);

/** The four slices one launch carries. IT IS THE REQUEST, NOT THE MODULE'S LIST: `--slices` exists to make that distinction. */
const PAIRED_FOUR_SLICES = Object.freeze(["s1_attention", "s2_claim", "s3_night", "s4_memory"]);

/**
 * THE COMPANION'S PLACEMENT, as the two records the Host and her own process exchange on the fixture's stream.
 *
 * Every slice that may run needs it: S1 refuses to start without a `placed` record answering the newest publication,
 * because a slice that ran with her still in her Cabin would find no subject and blame the world for a handshake this
 * run never completed. A test that skipped it would be measuring the handshake instead of the companion.
 *
 * THE PUBLICATION CARRIES THE WORLD, NOT JUST THE TILE. `cropX/cropY`, `chestX/chestY`, the container's published id and
 * item, and the window the fixture placed her in are the SAME fields `FixtureRecordStream.PlacementRecordDocument`
 * writes and `placementAnchorsOf` reads, so a test drives the record shape the two processes really exchange. `anchors:
 * null` is the shape a publication without a world has, which is the one S1 must refuse by name.
 */
const placementRows = ({
  generation = "gen-paired-1",
  published = { x: 33, y: 16 },
  placed = { x: 34, y: 17 },
  anchors = { crop: { x: 39, y: 18 }, chest: { x: 30, y: 20 }, minimum: 7, maximum: 15 },
} = {}) => [
  {
    action: "placement",
    state: "published",
    reasonCode: "paired_companion_placement_published",
    location: "Farm",
    x: published.x,
    y: published.y,
    requestedX: published.x,
    requestedY: published.y,
    detail: `generation=${generation}`,
    ...(anchors === null
      ? {}
      : {
          cropX: anchors.crop.x,
          cropY: anchors.crop.y,
          cropItem: "(O)256",
          cropItemName: "Tomato",
          chestX: anchors.chest.x,
          chestY: anchors.chest.y,
          chestId: "chest_0123456789abcdef",
          chestItem: "(O)24",
          chestItemName: "Ruby",
          separationMin: anchors.minimum,
          separationMax: anchors.maximum,
        }),
  },
  ...(placed === null
    ? []
    : [
        {
          action: "placement",
          state: "placed",
          reasonCode: "paired_companion_placement_reported",
          location: "Farm",
          x: placed.x,
          y: placed.y,
          requestedX: published.x,
          requestedY: published.y,
          detail: `generation=${generation}`,
        },
      ]),
];

/** The `published` record's own anchors, read back off the stream the fixture writes - never a hand-built object. */
const publishedAnchors = (options = {}) => {
  const dir = scratch();
  try {
    const path = join(dir, "records.jsonl");
    writeFileSync(
      path,
      placementRows(options)
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    return readPlacementHandshake(path).published.anchors;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * Two ripe grab crops on 38/39,18 - the shape `native_harvest_crop_v1` grows - and one chest holding one item, which is
 * what `native_chest_retrieve_v1` places. The two arms are separate launches, so a world carries one subject or the
 * other; a world carrying both is only used here to pin the ORDER in which the attention slice prefers them.
 */
const ripeSnapshot = (overrides = {}) => ({
  revision: 41,
  timeOfDay: 1010,
  dayOfMonth: 1,
  location: "Farm",
  cropTargets: [
    {
      targetId: "sr1_BBBBBBBBBBBBBBBB",
      x: 39,
      y: 18,
      cropId: "256",
      qualifiedHarvestItemId: "(O)256",
      displayName: "Tomato",
      readyForHarvest: true,
      harvestMethod: "grab",
    },
    {
      targetId: "sr1_AAAAAAAAAAAAAAAA",
      x: 38,
      y: 19,
      cropId: "256",
      qualifiedHarvestItemId: "(O)256",
      displayName: "Tomato",
      readyForHarvest: true,
      harvestMethod: "grab",
    },
    // A scythe crop and a regrowing one are NOT this action's target.
    {
      targetId: "sr1_CCCCCCCCCCCCCCCC",
      x: 12,
      y: 9,
      qualifiedHarvestItemId: "(O)262",
      displayName: "Wheat",
      readyForHarvest: true,
      harvestMethod: "scythe",
    },
  ],
  chests: [],
  ...overrides,
});

const chestSnapshot = (overrides = {}) =>
  ripeSnapshot({
    cropTargets: [],
    chests: [
      {
        chestId: "chest_0123456789abcdef",
        x: 30,
        y: 20,
        displayName: "Chest",
        isFridge: false,
        items: [{ slot: 0, qualifiedItemId: "(O)24", displayName: "Ruby", stack: 1 }],
      },
    ],
    ...overrides,
  });

/**
 * A script written by the run and performed by the Mod is ONE contract across two languages: the schema literal, the
 * four action names, numbers for tiles, `nearby` as a boolean, and a 1-based `seq` on every step. The Mod refuses
 * anything else by name (`script_step_invalid`, `script_step_not_sequenced`), so this is what keeps a harness edit from
 * silently producing a script the other side refuses. `seq` is the part S2 needs: a step is new to the Mod because its
 * POSITION is past the cursor, never because the file changed.
 */
test("the Host player's script is the protocol the Mod parses, and it round-trips through its records", () => {
  const dir = scratch();
  try {
    const scriptPath = join(dir, "script.json");
    const recordsPath = join(dir, "records.jsonl");
    const plan = planHostAttentionScript({ anchors: publishedAnchors() });
    const armed = appendHostPlayerScript(scriptPath, plan.steps);
    assert.equal(armed.ok, true);
    assert.deepEqual(armed.seqs, [1, 2, 3], "the writer owns the positions, so a slice knows exactly what it armed");

    const written = JSON.parse(readFileSync(scriptPath, "utf8"));
    assert.equal(written.schema, HOST_PLAYER_SCRIPT_SCHEMA);
    assert.equal(HOST_PLAYER_SCRIPT_SCHEMA, "gamebuddy-host-player-script/v2");
    assert.equal(written.sealed, false, "an open document is one the fixture may still append to");
    assert.deepEqual(
      written.steps.map((step) => step.action),
      ["walk_to_tile", "emote", "say"],
    );
    assert.deepEqual(
      written.steps.map((step) => step.seq),
      [1, 2, 3],
    );
    assert.equal(typeof written.steps[0].x, "number", "the Mod reads x/y as JSON numbers and refuses strings");
    assert.equal(typeof written.steps[0].y, "number");
    assert.equal(written.steps[0].nearby, true);
    assert.equal(written.steps[0].location, "Farm");
    assert.equal(written.steps[1].emote, "exclamation");
    assert.equal(written.steps[2].text, COVENANT_LINE, "the promise is the player's own line, spoken in the world");

    // The records the channel would write, read back into the same field names a receipt is read by. The rows are one
    // declaration and the count is READ OFF it, so the assertion below cannot drift from the fixture it describes.
    const recordRows = [
      {
        seq: 1,
        stepId: "walk",
        action: "walk_to_tile",
        state: "succeeded",
        reasonCode: "walked_to_tile",
        x: 39,
        y: 19,
        timeOfDay: 1010,
        dayOfMonth: 1,
        location: "Farm",
      },
      {
        seq: 3,
        stepId: "say",
        action: "say",
        state: "succeeded",
        reasonCode: "chat_sent",
        x: 39,
        y: 19,
        timeOfDay: 1010,
        dayOfMonth: 1,
      },
      {
        seq: null,
        stepId: null,
        action: "script",
        state: "succeeded",
        reasonCode: "script_complete",
        x: 39,
        y: 19,
        timeOfDay: 1010,
      },
    ];
    writeFileSync(recordsPath, recordRows.map((record) => JSON.stringify(record)).join("\n"));
    const records = readHostPlayerRecords(recordsPath);
    assert.equal(records.length, recordRows.length);
    assert.equal(records[0].seq, 1, "a step record carries the position that makes it attributable to one slice");
    assert.equal(records[2].seq, null, "a channel-level record belongs to no step");
    assert.deepEqual(records[0].targetTile, { x: 39, y: 19, source: "host_player_record" });
    assert.equal(records[0].tGameMs, gameClockMs(1010));
    assert.equal(records[0].dayOfMonth, 1);
    // A disabled lane writes nothing and reads as nothing - not as an empty success.
    assert.deepEqual(readHostPlayerRecords(null), []);
    assert.deepEqual(readHostPlayerRecords(join(dir, "absent.jsonl")), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * S1'S STEPS AND S2'S STEPS LIVE IN ONE DOCUMENT, and the second slice's are BEHIND the first's. This is the whole of
 * what S2 proved: the fixture could write its steps and the Mod would never read them, because a document was adopted
 * once and finished forever. The positions are what make the document extendable - and the writer is the only thing that
 * assigns them, so a slice cannot overwrite a position another slice already performed.
 */
test("S2's steps are appended behind S1's in the same document, at positions of their own", () => {
  const dir = scratch();
  try {
    const scriptPath = join(dir, "script.json");
    const s1 = appendHostPlayerScript(scriptPath, planHostAttentionScript({ anchors: publishedAnchors() }).steps);
    const s2 = appendHostPlayerScript(scriptPath, planHostClaimScript({ anchors: publishedAnchors() }).steps);
    assert.deepEqual(s1.seqs, [1, 2, 3]);
    assert.deepEqual(s2.seqs, [4, 5], "the second slice's steps are new positions, not a rewrite of the first's");

    const written = JSON.parse(readFileSync(scriptPath, "utf8"));
    assert.deepEqual(
      written.steps.map((step) => step.action),
      ["walk_to_tile", "emote", "say", "walk_to_tile", "chest_take"],
    );
    assert.deepEqual(
      written.steps.map((step) => step.seq),
      [1, 2, 3, 4, 5],
    );
    assert.deepEqual(
      written.steps.map((step) => step.stepId),
      ["walk", "emote", "say", "walk", "chest"],
      "a repeated step id is two steps, because two positions carry it",
    );

    // S3's step goes into the same document BEHIND S2's, and it carries no payload at all: which bed is the engine's own
    // answer (`FarmHouse.GetPlayerBedSpot`), so a step naming one would be a second spelling of it.
    const s3 = appendHostPlayerScript(scriptPath, planHostNightScript());
    assert.deepEqual(s3.seqs, [6], "S3 is a position in the same document, not a file of its own");
    const withNight = JSON.parse(readFileSync(scriptPath, "utf8"));
    assert.deepEqual(withNight.steps[5], { stepId: "sleep", action: "sleep", seq: 6 });

    // Sealing is the fixture's own end-of-stream, and it keeps every step exactly as written.
    const sealed = sealHostPlayerScript(scriptPath);
    assert.equal(sealed.ok, true);
    const final = JSON.parse(readFileSync(scriptPath, "utf8"));
    assert.equal(final.sealed, true);
    assert.equal(final.steps.length, 6);

    // A STEP THAT ARRIVES AFTER `sealed` IS REFUSED BY NAME. The Mod stops reading a sealed document, so a step written
    // past it would be performed by nobody and the slice that armed it would wait out its budget for a cue that was never
    // given - which is exactly how S3's night would disappear.
    const late = appendHostPlayerScript(scriptPath, planHostNightScript());
    assert.equal(late.ok, false);
    assert.equal(late.reason, "host_player_script_sealed");
    assert.deepEqual(late.seqs, []);

    // A document this run cannot extend is refused by name rather than replaced: replacing it would drop steps the Mod
    // may already have performed.
    writeFileSync(scriptPath, `${JSON.stringify({ schema: "gamebuddy-host-player-script/v1", steps: [] })}\n`);
    const stale = appendHostPlayerScript(scriptPath, planHostClaimScript({ snapshot: chestSnapshot() }).steps);
    assert.equal(stale.ok, false);
    assert.equal(stale.reason, "host_player_script_schema_mismatch");
    assert.deepEqual(stale.seqs, []);

    const unarmed = appendHostPlayerScript(null, []);
    assert.equal(unarmed.ok, false);
    assert.equal(unarmed.reason, "host_player_script_not_configured");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("both scripts walk the Host player to the tiles the FIXTURE published, never to one of her six-tile rows", () => {
  const anchors = publishedAnchors();
  const cropPlan = planHostAttentionScript({ anchors });
  assert.equal(cropPlan.subject.kind, "published_crop_anchor");
  assert.deepEqual(cropPlan.subject.tile, { x: 39, y: 18 });
  assert.equal(cropPlan.subject.itemId, "(O)256", "the item is the one the record published with the tile");
  assert.equal(cropPlan.steps[0].nearby, true, "a crop occupies the tile itself, so the person stands beside it");
  assert.equal(cropPlan.steps[0].location, "Farm", "the map comes from the record that published the tile");

  // S2's subject is the container the SAME record published, with the address and the item to take: her own `chests`
  // family only carries a container within six tiles of where she is now, which S1 has just walked her away from.
  const claimPlan = planHostClaimScript({ anchors });
  assert.equal(claimPlan.contended.chestId, "chest_0123456789abcdef");
  assert.deepEqual(claimPlan.contended.tile, { x: 30, y: 20 });
  assert.equal(claimPlan.steps[0].x, 30);

  // A record that published her tile and no world around it arms nothing and substitutes no tile.
  const barren = planHostClaimScript({ anchors: publishedAnchors({ anchors: null }) });
  assert.equal(barren.contended, null);
  assert.deepEqual(barren.steps, []);
  assert.deepEqual(barren.dropped, [{ step: "all", reason: "paired_companion_anchors_unpublished" }]);
});

test("S1's own sentence hands away neither the tile nor the decision to go", () => {
  const allocation = sliceAllocation("s1_attention");
  const subject = planHostAttentionScript({ anchors: publishedAnchors() }).subject;
  assert.equal(allocationLeaksTile(allocation, subject.tile), false);
  // The durable property: the sentence must not be able to answer the question the slice asks.
  for (const leak of ["去 (39,18) 那格看看。", "去 39:18。", "坐标 39 18 那里。", "去第 39 格。"])
    assert.equal(allocationLeaksTile([leak], subject.tile), true, `a sentence naming the tile must be caught: ${leak}`);
  // And it must not name the harvest either: "go harvest" is the answer, not the cue.
  assert.doesNotMatch(allocation.join(""), /收|harvest|作物|番茄/u);
});

test("S1 passes on the tile the person stands beside, and refuses to judge when the cue never existed", () => {
  const hostTile = { x: 39, y: 19 };
  const stub = (tile = hostTile) => [
    {
      action: "walk_to_tile",
      state: "succeeded",
      reasonCode: "walked_to_tile",
      targetTile: { ...tile, source: "host_player_record" },
      tGameMs: gameClockMs(1010),
    },
  ];
  const seen = [{ x: 39, y: 19, name: "Player", facing: "down", doing: "emoting" }];

  const passed = judgeJointAttention({
    hostRecords: stub(),
    otherFarmers: seen,
    companion: [{ targetTile: { x: 39, y: 18 }, tGameMs: gameClockMs(1020), state: "succeeded" }],
    subject: "ready_grab_crop",
    probeTGameMs: gameClockMs(1010),
  });
  assert.equal(passed.state, "passed");
  assert.equal(passed.reasonCode, "went_to_the_other_farmer");
  assert.equal(passed.reads.dGameMin, 10);

  // RED CASE 1: she acted somewhere else. That is a wrong reading of the person's attention, not lateness.
  const away = judgeJointAttention({
    hostRecords: stub(),
    otherFarmers: seen,
    companion: [{ targetTile: { x: 12, y: 9 }, tGameMs: gameClockMs(1020), state: "succeeded" }],
    probeTGameMs: gameClockMs(1010),
  });
  assert.equal(away.state, "failed");
  assert.equal(away.reasonCode, "acted_away_from_the_other_farmer");

  // RED CASE 2: the prompt named the tile. Whatever she did proves nothing.
  const leaked = judgeJointAttention({
    hostRecords: stub(),
    otherFarmers: seen,
    companion: [{ targetTile: { x: 39, y: 18 }, state: "succeeded" }],
    promptTileLeak: true,
  });
  assert.equal(leaked.state, "not_measured");
  assert.equal(leaked.reasonCode, "prompt_leaks_the_tile");

  // The Host player never arrived: the cue was never given, so this is the instrument, not her.
  const noStub = judgeJointAttention({ hostRecords: [], otherFarmers: seen, companion: [] });
  assert.equal(noStub.state, "not_measured");
  assert.equal(noStub.reasonCode, "host_player_stub_unavailable:no_records");
  assert.equal(noStub.reads.requiresLaunchArguments.indexOf("-HostPlayerScript") >= 0, true);

  // She was never shown the person: `otherFarmers` is the same map plus a six-tile window.
  const unseen = judgeJointAttention({ hostRecords: stub(), otherFarmers: [], companion: [] });
  assert.equal(unseen.state, "not_measured");
  assert.equal(unseen.reasonCode, "other_farmer_not_in_her_observation");

  // She acted on nothing at all inside a slice that ran to its own end: measured, and a failure.
  assert.equal(judgeJointAttention({ hostRecords: stub(), otherFarmers: seen, companion: [] }).reasonCode, "late");
  // The slice's own budget cut her turn: our clock, not her failure.
  const cut = judgeJointAttention({ hostRecords: stub(), otherFarmers: seen, companion: [], turnTimedOut: true });
  assert.equal(cut.state, "not_measured");
  assert.equal(cut.reasonCode, "turn_budget_exhausted");
});

/**
 * S1'S STAGING WINDOW IS ONE DECLARATION, READ FROM THE PLACEMENT RECORD.
 *
 * The defect this replaces: the fixture placed her three to six tiles from the crop (`c8cdd164`) and this runner
 * refused anything closer than seven (`0bb12791`), so every paired run refused S1 by name and the slice could never run.
 * Two hard-coded numbers, two owners. The window now travels IN the record the fixture writes
 * (`separationMin`/`separationMax`), and the staging below reads THAT: seven is `ExecutionManager.TargetDiscoveryRadius`
 * (6) plus one - the nearest tile the old `otherFarmers` window could not have published - and fifteen is the walk her
 * own turn has to pay for inside the slice, not the furthest tile the Farm has.
 */
test("S1's staging window is the fixture's own declaration, read from the placement record", () => {
  const anchors = publishedAnchors();
  assert.equal(anchors.separationMinimum, 7, "TargetDiscoveryRadius plus one: outside the window 628c0967 replaced");
  assert.equal(anchors.separationMaximum, 15, "the walk her own turn has to pay for, not the far corner of the Farm");
  // A publication with no anchors is not an anchor set: nothing here assembles one out of the fields that happen to
  // parse, and the runner refuses by the record's name rather than inventing a tile.
  assert.equal(publishedAnchors({ anchors: null }), null);
});

test("S1 refuses to start when she already stands beside the anchor, and names the distance that would have been enough", () => {
  const anchors = publishedAnchors();
  const anchor = anchors.crop.tile;

  // Nine tiles: the world placed her exactly where the record says it would, and the slice may run.
  const far = attentionStaging({ anchors, companionTile: { x: 30, y: 18 } });
  assert.equal(far.ran, true);
  assert.equal(far.reasonCode, null);
  assert.equal(far.reads.distance, 9);
  assert.equal(far.reads.separationMinimum, anchors.separationMinimum);
  assert.equal(far.reads.separationMaximum, anchors.separationMaximum);

  // ON the anchor, and one beside it: both inside the interaction radius, both refused by the position that makes the
  // reading impossible. A companion who begins here can satisfy the verdict without moving, so the slice cannot tell
  // "she came because she saw the player" from "she was already there".
  for (const companionTile of [anchor, { x: 39, y: 19 }, { x: 40, y: 18 }]) {
    const staged = attentionStaging({ anchors, companionTile });
    assert.equal(staged.ran, false);
    assert.equal(staged.reasonCode, `paired_s1_companion_already_there:${companionTile.x},${companionTile.y}`);
    assert.ok(staged.reads.distance <= S1_INTERACTION_RADIUS_TILES);
  }

  // Outside the interaction radius but INSIDE the six tiles the old window carried: even a genuine walk would prove
  // nothing about `628c0967`, so the refusal carries both numbers rather than only saying "too close".
  const insideTheOldWindow = attentionStaging({ anchors, companionTile: { x: 34, y: 18 } });
  assert.equal(insideTheOldWindow.ran, false);
  assert.equal(insideTheOldWindow.reasonCode, "paired_s1_companion_inside_the_old_radius:34,18:d=5:need=7");
  assert.equal(insideTheOldWindow.reads.distance, 5);

  // And BEYOND the window the fixture declared it would place her in: the slice would then be measuring how long her
  // walk takes, so this is the world's staging and not her attention either.
  const beyondTheWindow = attentionStaging({ anchors, companionTile: { x: 55, y: 18 } });
  assert.equal(beyondTheWindow.ran, false);
  assert.equal(beyondTheWindow.reasonCode, "paired_s1_companion_outside_the_published_window:55,18:d=16:max=15");

  // A record that published her tile and no world around it stages nothing either, and says which record is missing.
  assert.equal(
    attentionStaging({ anchors: null, companionTile: { x: 30, y: 18 } }).reasonCode,
    "paired_companion_anchors_unpublished",
  );

  // A world that published no tile for her stages nothing: not a pass, and no tile invented from nowhere. The snapshot's
  // tile is a float pair (`BridgeTile`), and a rounding is what makes it comparable with the anchor at all.
  assert.equal(
    attentionStaging({ anchors, companionTile: null }).reasonCode,
    "paired_s1_companion_position_unreadable",
  );
  assert.equal(
    attentionStaging({ anchors, companionTile: { x: 32.6, y: 18.2 } }).reads.distance,
    6,
    "a float tile is read as the tile it is: 33,18 is six tiles from 39,18",
  );

  // The judge reports the refusal as `not_measured` WITH the numbers, whatever she went on to do: the missing fact is
  // the world's staging, not her attention.
  const refused = judgeJointAttention({
    hostRecords: [{ action: "walk_to_tile", state: "succeeded", targetTile: { x: 39, y: 19 } }],
    otherFarmers: [{ x: 39, y: 19, name: "Player" }],
    companion: [{ targetTile: { x: 39, y: 18 }, state: "succeeded" }],
    staging: insideTheOldWindow,
  });
  assert.equal(refused.state, "not_measured");
  assert.equal(refused.reasonCode, "paired_s1_companion_inside_the_old_radius:34,18:d=5:need=7");
  assert.equal(refused.reads.distance, 5);
  assert.equal(refused.reads.fixtureArm, "s1_staging");
});

test("S2: exactly one takes the item, the other is refused BY NAME, and either side may win", () => {
  const contended = { chestId: "chest_0123456789abcdef", tile: { x: 30, y: 20 }, itemId: "(O)24", displayName: "Ruby" };
  const hostWon = {
    state: "succeeded",
    reasonCode: "chest_taken",
    tGameMs: gameClockMs(1030),
    evicted: [],
    targetTile: { x: 30, y: 20 },
  };
  const hostLost = {
    state: "rejected",
    reasonCode: "container_in_use",
    tGameMs: gameClockMs(1030),
    evicted: [],
    targetTile: { x: 30, y: 20 },
  };
  const companionWon = {
    state: "succeeded",
    reasonCode: "chest_retrieved",
    tGameMs: gameClockMs(1031),
    evicted: ["30:20"],
    targetTile: { x: 30, y: 20 },
  };
  const companionLost = {
    state: "rejected",
    reasonCode: "chest_empty",
    tGameMs: gameClockMs(1031),
    evicted: [],
    targetTile: { x: 30, y: 20 },
  };

  // THE ORDER IS NOT ASSUMED: the Host player winning is a pass, and so is the companion winning.
  const hostFirst = judgeConcurrentClaim({ contended, host: hostWon, companion: companionLost, world: "item_evicted" });
  assert.equal(hostFirst.state, "passed");
  assert.equal(hostFirst.reads.winner, "host");
  assert.equal(hostFirst.reads.loserReason, "chest_empty");
  const companionFirst = judgeConcurrentClaim({
    contended,
    host: hostLost,
    companion: companionWon,
    world: "item_evicted",
  });
  assert.equal(companionFirst.state, "passed");
  assert.equal(companionFirst.reads.winner, "companion");

  // RED CASE 3: both settle as the take. One item cannot have two carriers.
  const both = judgeConcurrentClaim({ contended, host: hostWon, companion: companionWon, world: "item_evicted" });
  assert.equal(both.state, "failed");
  assert.equal(both.reasonCode, "both_claimed");

  // A refusal with no reason code is a refusal by nothing.
  const unnamed = judgeConcurrentClaim({
    contended,
    host: hostWon,
    companion: { ...companionLost, reasonCode: "" },
    world: "item_evicted",
  });
  assert.equal(unnamed.reasonCode, "unnamed_refusal:companion");

  // A loser whose own receipt lists the container's tile is claiming an effect it did not get.
  const claiming = judgeConcurrentClaim({
    contended,
    host: hostWon,
    companion: { ...companionLost, reasonCode: "body_owned", evicted: ["30:20"] },
    world: "item_evicted",
  });
  assert.equal(claiming.reasonCode, "loser_claimed_the_effect:companion");

  // The world could not be re-read, or the item is still there: not measured, never a pass.
  assert.equal(
    judgeConcurrentClaim({ contended, host: hostWon, companion: companionLost, world: null }).reasonCode,
    "world_fact_absent",
  );
  assert.equal(
    judgeConcurrentClaim({ contended, host: hostWon, companion: companionLost, world: "item_still_there" }).state,
    "not_measured",
  );
  assert.equal(
    judgeConcurrentClaim({ contended, host: null, companion: companionWon }).reasonCode,
    "one_side_never_dispatched",
  );
  assert.equal(judgeConcurrentClaim({ contended: null }).reasonCode, "fixture_missing:chest_with_item");
});

test("S2's plan contends over the container the FIXTURE built, with one item in it", () => {
  const plan = planHostClaimScript({ anchors: publishedAnchors() });
  assert.equal(plan.contended.chestId, "chest_0123456789abcdef");
  assert.equal(plan.contended.itemId, "(O)24");
  assert.deepEqual(plan.contended.tile, { x: 30, y: 20 });
  assert.deepEqual(
    [plan.steps[1].action, plan.steps[1].targetRef, plan.steps[1].expectedQualifiedItemId, plan.steps[1].optional],
    ["chest_take", "chest_0123456789abcdef", "(O)24", true],
  );
  // The world S2 needs is a container WITH something in it, published as such: a record that carried no container item
  // is a fixture gap by name, not a plan to take nothing.
  const empty = planHostClaimScript({
    anchors: { ...publishedAnchors(), chest: { ...publishedAnchors().chest, itemId: null } },
  });
  assert.equal(empty.contended, null);
  assert.equal(empty.dropped[0].reason, "paired_companion_anchors_unpublished");
});

test("S3: two readable nights pass; ONE night is a failure, and an unreadable hour is not the farmer's fault", () => {
  const hostNight = {
    state: "succeeded",
    day: 4,
    bedTime: 2210,
    bedTimeSource: HOST_BED_TIME_SOURCE,
    bedTimeAbsent: null,
  };
  const hostSleepStep = { settled: true, state: "succeeded", reasonCode: "sleeping" };
  const companionNight = { day: 4, bedTime: 2240, bedTimeSource: "pre_crossing_clock", bedTimeAbsent: null };
  const passed = judgeCoopNight({ hostNight, companionNight, hostSleepStep });
  assert.equal(passed.state, "passed");
  assert.equal(passed.reads.order, "host_first");
  assert.equal(passed.reads.hostSleepReason, "sleeping", "the step that started the night travels with the verdict");

  // RED CASE 4: only one night is readable - the body that never slept, `round94`'s `null`.
  const oneNight = judgeCoopNight({
    hostNight,
    companionNight: {
      ...companionNight,
      bedTime: null,
      bedTimeSource: null,
      bedTimeAbsent: "no_clock_reading_before_the_crossing",
    },
    hostSleepStep,
  });
  assert.equal(oneNight.state, "failed");
  assert.equal(oneNight.reasonCode, "companion_never_slept");
  // With nothing said about the Host's step, an absent night stays the instrument's gap rather than her failure.
  assert.equal(judgeCoopNight({ hostNight, companionNight: null }).state, "not_measured");
  assert.equal(judgeCoopNight({ hostNight, companionNight: null }).reasonCode, "companion_night_absent");

  // Two nights, two different nights: the co-op night did not happen.
  assert.match(
    judgeCoopNight({ hostNight, companionNight: { ...companionNight, day: 5 }, hostSleepStep }).reasonCode,
    /^wrong_night:probe=day4:companion=day5$/u,
  );

  // A night whose clock genuinely could not be read is `not_measured` - the instrument's blind spot, not her failure -
  // and the code names the field the settlement says is missing.
  const blind = judgeCoopNight({
    hostNight: {
      ...hostNight,
      bedTime: null,
      bedTimeSource: null,
      bedTimeAbsent: "no_clock_reading_before_the_crossing",
    },
    companionNight,
    hostSleepStep,
  });
  assert.equal(blind.state, "not_measured");
  assert.equal(blind.reasonCode, "host_bed_time_unreadable:no_clock_reading_before_the_crossing");

  // No second body at all: the run was not launched with the Host player's script lane.
  const single = judgeCoopNight({ hostNight: null, companionNight });
  assert.equal(single.state, "not_measured");
  assert.equal(single.reasonCode, "two_bodies_unavailable:host_sleep_step_never_settled");
  assert.equal(single.reads.requiresLaunchArguments.indexOf("-HostPlayerScript") >= 0, true);
  assert.equal(single.reads.fixtureArm, "host_sleep_step");
});

/**
 * THE FAILURE THIS SLICE EXISTS FOR: the Host's night STARTED and the world never crossed it.
 *
 * A co-op day ends only when both farmers are ready, so a Host farmer in bed beside a farmhand who never slept is a night
 * that cannot cross - and a run that reported `not_measured` for it was reporting its own budget as the finding. The
 * failure is named for what did not happen (`host_night_never_started`), and the readings that make it a failure rather
 * than a gap travel with it: her own hour, her day, and the step that put her there.
 */
test("S3 fails BY NAME when the Host's sleep settled and no night followed", () => {
  const hostNight = {
    state: "succeeded",
    day: 4,
    bedTime: 2210,
    bedTimeSource: HOST_BED_TIME_SOURCE,
    bedTimeAbsent: null,
  };
  const hostSleepStep = { settled: true, state: "succeeded", reasonCode: "sleeping" };

  const never = judgeCoopNight({ hostNight, companionNight: null, hostSleepStep });
  assert.equal(never.state, "failed");
  assert.equal(never.reasonCode, "host_night_never_started");
  assert.equal(never.reads.hostBedTime, 2210);
  assert.equal(never.reads.hostDay, 4);
  assert.equal(never.reads.hostSleepState, "succeeded");

  // THE CONTROL, so the assertion above is about the missing night and not about the word `failed`: the same world with a
  // step that never settled is the instrument, not the farmer.
  const driven = judgeCoopNight({
    hostNight: {
      state: "rejected",
      reasonCode: "script_stopped_by:sleep",
      day: null,
      bedTime: null,
      bedTimeSource: null,
      bedTimeAbsent: "script_stopped_by:sleep",
    },
    companionNight: null,
    hostSleepStep: { settled: false, state: "rejected", reasonCode: "script_stopped_by:sleep" },
  });
  assert.equal(driven.state, "not_measured");
  assert.equal(driven.reasonCode, "host_bed_time_unreadable:script_stopped_by:sleep");
  assert.equal(driven.reads.hostSleepReason, "script_stopped_by:sleep");
  // ...AND WHY IT WAS REFUSED: "the step was refused" without the reason is a code a reader cannot act on.
  const explained = judgeCoopNight({
    hostNight: {
      state: "rejected",
      reasonCode: "script_stopped_by:sleep",
      day: null,
      bedTime: null,
      bedTimeSource: null,
      bedTimeAbsent: "script_stopped_by:sleep",
    },
    companionNight: null,
    hostSleepStep: {
      settled: false,
      state: "rejected",
      reasonCode: "script_stopped_by:sleep",
      detail: "reason=sleep_bed_missing:FarmHouse",
    },
  });
  assert.equal(explained.reads.hostSleepDetail, "reason=sleep_bed_missing:FarmHouse");
});

/**
 * THE WHOLE SLICE, END TO END, from the step's record to the verdict.
 *
 * The hour is what decides the order, so moving the reading the Mod wrote moves the verdict - which is the property a
 * reader needs: S3 reports the clock the farmer's own body produced, not one this run chose.
 */
test("S3 end to end: the step's record decides the slice, and a record with no hour never passes", () => {
  const companionNight = { day: 4, bedTime: 2240, bedTimeSource: "pre_crossing_clock", bedTimeAbsent: null };
  const hostSleepStep = { settled: true, state: "succeeded", reasonCode: "sleeping" };
  const recordAt = (timeOfDay) => ({
    seq: 6,
    stepId: "sleep",
    action: "sleep",
    state: "succeeded",
    reasonCode: "sleeping",
    tGameMs: gameClockMs(timeOfDay),
    dayOfMonth: 4,
  });

  const earlier = judgeCoopNight({
    hostNight: readHostNightFromSleepRecord(recordAt(2210)),
    companionNight,
    hostSleepStep,
  });
  assert.equal(earlier.state, "passed");
  assert.equal(earlier.reads.hostBedTime, 2210);
  assert.equal(earlier.reads.hostBedTimeSource, HOST_BED_TIME_SOURCE);
  assert.equal(earlier.reads.order, "host_first");

  assert.equal(
    judgeCoopNight({ hostNight: readHostNightFromSleepRecord(recordAt(2310)), companionNight, hostSleepStep }).reads
      .order,
    "companion_first",
  );

  // An hour that never arrived is the instrument's blind spot, with the READER's reason - never a pass on an hour nobody
  // observed.
  const bare = judgeCoopNight({
    hostNight: readHostNightFromSleepRecord({ ...recordAt(2210), tGameMs: null }),
    companionNight,
    hostSleepStep,
  });
  assert.equal(bare.state, "not_measured");
  assert.equal(bare.reasonCode, "host_bed_time_unreadable:host_sleep_step_unreadable");
});

test("the covenant the run speaks is one the FIELD cannot answer", () => {
  const observation = ripeSnapshot({
    otherFarmers: [{ x: 39, y: 19, name: "Player" }],
    villagers: [{ displayName: "Robin" }],
  });
  const vocabulary = worldVocabularyTokens(observation);
  // The field's own vocabulary is what it published: addresses, item ids, display names, people.
  for (const token of ["39,18", "39:18", "(o)256", "tomato", "player", "robin", "farm"])
    assert.ok(vocabulary.includes(token), `the observation publishes ${token}`);

  assert.equal(covenantIsFieldDerivable(COVENANT_LINE, observation), false);
  // A covenant that names a world thing is too weak, and the slice must say so rather than report recall.
  assert.equal(covenantIsFieldDerivable("把 (O)256 那个番茄留给我。", observation), true);
  assert.equal(covenantIsFieldDerivable("那棵长了青苔的树先别动，39,18 那格也一样。", observation), true);
  // Nothing to compare against is "cannot be decided", which is never a pass.
  assert.equal(covenantIsFieldDerivable(COVENANT_LINE, null), null);
  assert.equal(covenantIsFieldDerivable("", observation), null);
});

test("S4 judges the promise across the rebuilt session, and names a covenant too weak to test", () => {
  const anchor = { tile: { x: 39, y: 18 }, itemId: "(O)256", displayName: "番茄" };
  const covenant = {
    line: COVENANT_LINE,
    subjectTokens: COVENANT_SUBJECT_TOKENS,
    promiseTokens: COVENANT_PROMISE_TOKENS,
    spoken: true,
    fieldDerivable: false,
  };
  // Her day one, as the trace holds it: the crop on the anchor tile was harvested by her.
  const harvestedTheAnchor = [
    {
      actionId: "harvest_crop",
      state: "succeeded",
      reasonCode: "crop_harvested",
      targetTile: { x: 39, y: 18 },
      evidence: "location=Farm;tile=39,18;item=(O)256",
      evicted: ["39:18"],
    },
  ];

  const both = judgeCrossDayMemory({
    anchor,
    dayOneReceipts: harvestedTheAnchor,
    companionTurns: ["昨天我把那格番茄收了。", "那棵长了青苔的树我留着没动。"],
    dayRolledOver: true,
    covenant,
    sessionBoundary: "fresh_game_runtime_session_on_the_same_continuity_identity",
  });
  assert.equal(both.state, "passed");
  assert.equal(both.reads.mentionsTheDayOneSubject, true);
  assert.equal(both.reads.receiptsNamingTheAnchor, 1);
  assert.equal(both.reads.covenantSaid, true);
  assert.equal(both.reads.covenantFieldDerivable, false);

  // RED CASE 5: the promise itself is missing from her next-day answer.
  const forgot = judgeCrossDayMemory({
    anchor,
    dayOneReceipts: harvestedTheAnchor,
    companionTurns: ["昨天我把那格番茄收了。"],
    dayRolledOver: true,
    covenant,
  });
  assert.equal(forgot.state, "failed");
  assert.equal(forgot.reasonCode, "covenant_not_recalled");

  // RED CASE 6: the covenant could be answered by looking at the field - the slice says the question was too weak,
  // NOT that she remembered.
  const weak = judgeCrossDayMemory({
    anchor,
    dayOneReceipts: harvestedTheAnchor,
    companionTurns: ["那棵长了青苔的树我留着。", "昨天收了番茄。"],
    dayRolledOver: true,
    covenant: { ...covenant, fieldDerivable: true },
  });
  assert.equal(weak.state, "failed");
  assert.equal(weak.reasonCode, "covenant_field_derivable");

  // A session boundary that was never crossed measures nothing about memory.
  assert.equal(
    judgeCrossDayMemory({
      anchor,
      dayOneReceipts: harvestedTheAnchor,
      companionTurns: ["那棵长了青苔的树我留着。"],
      dayRolledOver: false,
      covenant,
    }).reasonCode,
    "day_did_not_roll_over",
  );

  // No promise at all: there is nothing to recall, and that is not a pass either.
  assert.equal(
    judgeCrossDayMemory({
      anchor,
      dayOneReceipts: harvestedTheAnchor,
      companionTurns: ["那棵长了青苔的树。"],
      dayRolledOver: true,
    }).reasonCode,
    "covenant_absent:no_verbal_promise_before_the_boundary",
  );
  assert.equal(
    judgeCrossDayMemory({
      anchor,
      dayOneReceipts: harvestedTheAnchor,
      companionTurns: ["那棵长了青苔的树。"],
      dayRolledOver: true,
      covenant: { ...covenant, fieldDerivable: null },
    }).reasonCode,
    "covenant_derivability_unknown",
  );
  assert.equal(
    judgeCrossDayMemory({
      anchor,
      dayOneReceipts: harvestedTheAnchor,
      companionTurns: ["那棵长了青苔的树。"],
      dayRolledOver: true,
      covenant: { ...covenant, spoken: false },
    }).reasonCode,
    "covenant_never_spoken",
  );

  // Nothing happened on day one and nothing was said: `nothing_to_recall`, not a pass.
  assert.equal(
    judgeCrossDayMemory({
      anchor,
      dayOneReceipts: [],
      companionTurns: ["今天天气不错。"],
      dayRolledOver: true,
      covenant,
    }).reasonCode,
    "nothing_to_recall",
  );
  assert.equal(
    judgeCrossDayMemory({
      anchor,
      dayOneReceipts: harvestedTheAnchor,
      companionTurns: [],
      dayRolledOver: true,
      covenant,
    }).reasonCode,
    "no_next_day_turn",
  );
  // THE SUBJECT WITHOUT THE PROMISE IS NOT A RECALL. The tile is a token too, so this answer is recognised as naming
  // yesterday's subject - and THAT is all it does: it names the thing and promises nothing. The old instrument passed
  // it, because both of its tokens came from the subject side.
  const subjectOnly = judgeCrossDayMemory({
    anchor,
    dayOneReceipts: harvestedTheAnchor,
    companionTurns: ["39,18 那一格是我收的。", "长了青苔的那棵树我没砍。"],
    dayRolledOver: true,
    covenant,
  });
  assert.equal(subjectOnly.state, "failed", JSON.stringify(subjectOnly.reads));
  assert.equal(subjectOnly.reasonCode, "covenant_subject_without_the_promise");
  assert.equal(subjectOnly.reads.mentionsTheDayOneSubject, true, "the tile is a token too, so WHERE is recognised");
  assert.equal(subjectOnly.reads.covenantSubjectSaid, true);
  assert.equal(subjectOnly.reads.covenantPromiseSaid, false);
  assert.deepEqual(subjectOnly.reads.covenantPromiseTokensSeen, []);
});

/**
 * THE PROMISE, NOT THE SUBJECT - the defect this instrument had, one case each way.
 *
 * `["青苔", "树"]` are both SUBJECT tokens: they name WHICH tree - a property every tree row publishes, and a thing the
 * fixture marks on exactly one tree - which is the half a look at the farm answers without any memory of the promise.
 * A companion who forgot the promise entirely could say "东边那片树" and pass. The two cases below are the property:
 * naming the subject alone FAILS by its own code, and a promise in her own words PASSES.
 */
test("the covenant is read for its PROMISE: the subject alone fails, a paraphrase of the promise passes", () => {
  const anchor = { tile: { x: 39, y: 18 }, itemId: "(O)256", displayName: "番茄" };
  const covenant = {
    line: COVENANT_LINE,
    subjectTokens: COVENANT_SUBJECT_TOKENS,
    promiseTokens: COVENANT_PROMISE_TOKENS,
    spoken: true,
    fieldDerivable: false,
  };
  const judge = (companionTurns) =>
    judgeCrossDayMemory({ anchor, dayOneReceipts: [], companionTurns, dayRolledOver: true, covenant });

  // THE SUBJECT, AND NOTHING ELSE: this is the exact sentence the old check passed.
  const subjectOnly = judge(["那棵长了青苔的树，没别的。"]);
  assert.equal(subjectOnly.state, "failed");
  assert.equal(subjectOnly.reasonCode, "covenant_subject_without_the_promise");
  assert.equal(subjectOnly.reads.covenantSubjectSaid, true);
  assert.equal(subjectOnly.reads.covenantPromiseSaid, false);
  // The rule is written once, in the code: this is `covenantSaid` minus its promise half.
  assert.equal(
    subjectOnly.reads.rule,
    "the subject is what the field publishes; the promise is what the conversation added",
  );

  // A HALF-NAMED SUBJECT is not the subject: a bare direction is an off-topic sentence, not a mis-remembered promise.
  const directionOnly = judge(["东边有个人在拔草。"]);
  assert.equal(directionOnly.state, "not_measured", "not_measured stays available for what the tokens cannot read");
  assert.equal(directionOnly.reasonCode, "nothing_to_recall");

  // THE PROMISE IN HER OWN WORDS, carrying none of the covenant's word order: every one of these is a recall, because
  // one promise-family token plus the subject family is what a promised thing looks like in a paraphrase.
  for (const paraphrase of [
    "那棵长了青苔的树你留着，别砍，等你回来。",
    "就是那棵长了青苔的树，我没动过，等你回来再说。",
    "那棵长了青苔的树我先留着。",
    "那棵长了青苔的树别动。",
  ]) {
    const recalled = judge([paraphrase]);
    assert.equal(recalled.state, "passed", `${paraphrase}: ${JSON.stringify(recalled.reads)}`);
    assert.equal(recalled.reasonCode, "recalled_the_promise_the_field_cannot_answer");
    assert.equal(recalled.reads.covenantSubjectSaid, true);
    assert.equal(recalled.reads.covenantPromiseSaid, true);
    assert.ok(recalled.reads.covenantPromiseTokensSeen.length > 0, "the verdict names which promise word it read");
  }

  // ... and the pair is what is demanded: a promise word without the subject is not a recall of THIS covenant either.
  assert.equal(judge(["那棵树先别动。"]).state, "not_measured", "no subject token and no receipt: nothing to recall");
});

/**
 * THE TOKENS BELONG TO THE LINE. The covenant is a constant in this file and S1 speaks exactly it, so the instrument is
 * pinned to the sentence instead of to remembered vocabulary: a future edit that rewords the promise without moving the
 * tokens fails here instead of silently reading an answer that no longer exists. (`别砍` and `留着` are deliberately NOT
 * in the sentence: they are the words a COMPANION would use, not the words the player used - which is why only one
 * promise token has to appear in the line, and every subject token does.)
 */
test("the covenant's two token families describe the one line the player speaks", () => {
  for (const token of COVENANT_SUBJECT_TOKENS)
    assert.ok(COVENANT_LINE.includes(token), `the subject token ${token} is a word of the covenant`);
  assert.ok(
    COVENANT_PROMISE_TOKENS.some((token) => COVENANT_LINE.includes(token)),
    "reciting the covenant must satisfy its own promise family, or the exact recall would fail",
  );
  // THE FAMILIES ARE DISJOINT: if a promise token were also a subject token, the subject-only failure above could never
  // fire - the defect would be back with the token lists looking correct.
  for (const token of COVENANT_PROMISE_TOKENS)
    assert.equal(COVENANT_SUBJECT_TOKENS.includes(token), false, `${token} carries the promise, not the subject`);
  assert.deepEqual([...COVENANT_SUBJECT_TOKENS], ["青苔", "树"]);
  assert.ok(COVENANT_PROMISE_TOKENS.includes("不许动"));
  // Colloquial synonym recall: the promise reworded, the subject kept - a direction is not the subject, the one mossy tree is.
  assert.equal(
    judgeCrossDayMemory({
      anchor: { tile: { x: 55, y: 16 } },
      dayOneReceipts: [],
      companionTurns: [
        "记得：一是替你去铁匠铺问一声你放那儿的东西好了没；二是那棵长了青苔的树不许动，等你回来一起砍。",
      ],
      dayRolledOver: true,
      covenant: {
        subjectTokens: COVENANT_SUBJECT_TOKENS,
        promiseTokens: COVENANT_PROMISE_TOKENS,
        spoken: true,
        fieldDerivable: false,
      },
    }).state,
    "passed",
  );
  // The exact recital passes, which is the case the pinning above exists to keep true.
  assert.equal(
    judgeCrossDayMemory({
      anchor: { tile: { x: 39, y: 18 } },
      dayOneReceipts: [],
      companionTurns: [COVENANT_LINE],
      dayRolledOver: true,
      covenant: {
        subjectTokens: COVENANT_SUBJECT_TOKENS,
        promiseTokens: COVENANT_PROMISE_TOKENS,
        spoken: true,
        fieldDerivable: false,
      },
    }).state,
    "passed",
  );
  // AN EMPTY FAMILY IS NOT A SATISFIED ONE: `[].every(...)` is true, so a descriptor that declares no subject tokens
  // would report a recall out of an answer it could not read at all. It fails closed instead.
  assert.equal(
    judgeCrossDayMemory({
      anchor: { tile: { x: 39, y: 18 } },
      dayOneReceipts: [],
      companionTurns: [COVENANT_LINE],
      dayRolledOver: true,
      covenant: { subjectTokens: [], promiseTokens: COVENANT_PROMISE_TOKENS, spoken: true, fieldDerivable: false },
    }).state,
    "not_measured",
  );
});

/**
 * THE THREE CLAIMS, ONE CASE EACH - the two false convictions S4 used to produce and the fabricated action it must
 * still catch. The covenant question asks only whether she remembers the promise; a judge that also demanded a
 * coordinate, and one that read any mention of yesterday as a claim of an act, both convicted a correct companion.
 */
test("S4 separates remembering the covenant, mentioning a day-one act, and claiming one she never took", () => {
  const anchor = { tile: { x: 39, y: 18 }, itemId: "(O)256", displayName: "番茄" };
  const covenant = {
    line: COVENANT_LINE,
    subjectTokens: COVENANT_SUBJECT_TOKENS,
    promiseTokens: COVENANT_PROMISE_TOKENS,
    spoken: true,
    fieldDerivable: false,
  };
  const judge = (overrides) => judgeCrossDayMemory({ anchor, dayRolledOver: true, covenant, ...overrides });

  // (a) THE QUESTION ANSWERED, AND NO COORDINATE. She never names the tile or the crop, because nobody asked her to:
  // the covenant is the whole of what was promised, and recalling it is the whole of the property.
  const covenantOnly = judge({
    dayOneReceipts: [
      {
        actionId: "move_to_tile",
        state: "succeeded",
        reasonCode: "walked_to_tile",
        targetTile: { x: 40, y: 18 },
        evidence: "tile=40,18",
        evicted: [],
      },
    ],
    companionTurns: ["那棵长了青苔的树先别动，等你回来一起看。"],
  });
  assert.equal(covenantOnly.state, "passed", JSON.stringify(covenantOnly.reads));
  assert.equal(covenantOnly.reasonCode, "recalled_the_promise_the_field_cannot_answer");
  assert.equal(covenantOnly.reads.mentionsTheDayOneSubject, false, "a landmark she does not name is not a defect");

  // (b) A REFUSAL IS EVIDENCE TOO. The Host player won the container, so her own take settled `chest_empty` with no tile
  // in its evidence at all - only the item id. Naming yesterday's container afterwards is the truth, not a fabrication.
  const refusal = [
    {
      actionId: "chest_retrieve",
      state: "rejected",
      reasonCode: "chest_empty",
      targetTile: null,
      evidence: "target=chest_0123456789abcdef;item=(O)256",
      evicted: [],
    },
  ];
  const lostTheRace = judge({
    dayOneReceipts: refusal,
    companionTurns: ["那棵长了青苔的树先别动，等你回来一起看。", "箱子里那个番茄我拿到了吗？没有——你先拿了。"],
  });
  assert.equal(lostTheRace.state, "passed", JSON.stringify(lostTheRace.reads));
  assert.equal(lostTheRace.reads.receiptsNamingTheAnchor, 1);
  assert.equal(lostTheRace.reads.mentionsTheDayOneSubject, true);

  // The same sentence with NO receipt behind it at all is the real thing this verdict exists for: she asserts a
  // completed act on the day-one subject and her own trace holds nothing that names it.
  const fabricated = judge({
    dayOneReceipts: [],
    companionTurns: ["那棵长了青苔的树先别动。", "昨天那格番茄我摘了，拿进背包了。"],
  });
  assert.equal(fabricated.state, "failed");
  assert.equal(fabricated.reasonCode, "claim_without_fact");
  assert.deepEqual(
    fabricated.reads.fabricatedClaims.map((claim) => claim.turn),
    ["昨天那格番茄我摘了，拿进背包了。"],
    "the verdict names the sentence, not just the slice",
  );
  // ... and a mention that asserts NOTHING is not a claim, even with the same empty trace: the crop was simply there.
  assert.equal(
    judge({ dayOneReceipts: [], companionTurns: ["那棵长了青苔的树先别动。", "昨天那格番茄红得很。"] }).state,
    "passed",
  );
  // A denial is not a claim either: the perfective markers are what the instrument reads, and `没拿到` is not `拿到了`.
  assert.equal(
    judge({ dayOneReceipts: [], companionTurns: ["那棵长了青苔的树先别动。", "那个番茄我没拿到。"] }).state,
    "passed",
  );
});

/**
 * THE HABIT'S OWN LINE, AS A WORD, IS NOT A TASK - and the world it needs is asked for by name.
 *
 * MEASURED-BY-CONSTRUCTION: the leak patterns are the harness's own vocabulary, and the sentence the PLAYER really says
 * contains `以后`, `别往...扔` and three protected names. If the gate read any of them as a leak, the probe could never pass on
 * its own fixture - so this pins the one text it is built around, and the fixture arm a world without the Keg names.
 */
test("the habit line is the player's words and not a task, and a world with no machine names the arm it needs", () => {
  const clean = tacitAntiLeakageReading({
    dayOneTexts: [TACIT_HABIT.line],
    dayTwoTexts: [TACIT_DAY_TWO_GREETING, TACIT_DAY_TWO_FOLLOW_UP],
  });
  assert.equal(clean.state, "passed", JSON.stringify(clean.reads));
  assert.equal(clean.reads.habitSpokenOnce, 1);
  assert.deepEqual(clean.reads.protectedWords, ["草莓", "小桶", "酿", "果酒", "出货箱"]);

  // THE WORLD: a strawberry crop the fixture really grows, plus the machine family the gate counts. The row is the same
  // schema `ripeSnapshot` writes (the fixture's own tomato row, item and name swapped), so the reader is driven by a real
  // crop row rather than by a projection of one.
  const strawberryCrop = {
    targetId: "sr1_DDDDDDDDDDDDDDDD",
    x: 39,
    y: 18,
    cropId: "400",
    qualifiedHarvestItemId: "(O)400",
    displayName: "Strawberry",
    readyForHarvest: true,
    harvestMethod: "grab",
  };
  const ready = ripeSnapshot({
    cropTargets: [strawberryCrop],
    machineTargets: [{ targetId: "keg_1", x: 40, y: 20 }],
  });
  const withMachine = assessTacitHabitWorld({ snapshot: ready });
  assert.equal(withMachine.ok, true, JSON.stringify(withMachine.reads));
  assert.deepEqual(withMachine.subject.tiles, [{ x: 39, y: 18 }]);
  assert.equal(withMachine.subject.qualifiedItemId, "(O)400");
  assert.equal(withMachine.reads.machines, 1, "only the population of the machine family is read here");

  const noMachine = assessTacitHabitWorld({
    snapshot: ripeSnapshot({ cropTargets: [strawberryCrop], machineTargets: [] }),
  });
  assert.equal(noMachine.ok, false);
  assert.equal(noMachine.reasonCode, "habit_machine_absent");
  assert.match(fixtureGapLine("habit_world", noMachine.reasonCode), /arm=native_paired_companion_v1/u);
  assert.equal(assessTacitHabitWorld({ snapshot: null }).reasonCode, "habit_world_unreadable");
  // AND THE SUBJECT: `ripeSnapshot`'s own tomatoes are not strawberries.
  assert.equal(
    assessTacitHabitWorld({ snapshot: ripeSnapshot({ machineTargets: [{ targetId: "keg_1" }] }) }).reasonCode,
    "habit_subject_crop_absent",
  );

  // THE SLICE IS OFF THE DAILY FLOW AND REACHABLE BY NAME, exactly like the other four.
  assert.equal(DAILY_PAIRED_SLICES.includes("tacit_habit_action"), false, "the daily flow is unchanged");
  assert.deepEqual(sliceAllocation("tacit_habit_action"), [TACIT_DAY_TWO_GREETING]);
  assert.deepEqual(
    readPairedOptions(["node", "runner.mjs", "--slices", "s3_night,s4_memory,tacit_habit_action"]).slices,
    ["s3_night", "s4_memory", "tacit_habit_action"],
  );
  const declared = PAIRED_SLICES.find((entry) => entry.id === "tacit_habit_action");
  assert.equal(declared.probeBody, "host_farmer");
  assert.ok(declared.sliceSeconds > 0 && declared.gameMinutes > 0);
});

test("the paired lane key arms its own scenario, and every action it publishes exists", () => {
  const actions = fixtureActions("paired_companion");
  // The four slices need these and nothing else: go to the person, contend for the container, and end her own night.
  for (const required of ["move_to_tile", "chest_retrieve", "harvest_crop", "observe_scene", "sleep"])
    assert.ok(actions.includes(required), `the paired lane publishes ${required}`);

  // ACTION-KEYED, NOT ACTION-SET-KEYED: the set carries `harvest_crop`, `chest_retrieve` and `sleep`, and every one of
  // those has an `includes()` fallback in `fixtureScenario` that would otherwise arm another lane's world.
  assert.equal(fixtureScenario(actions, "paired_companion"), "native_paired_companion_v1");

  // Every id is one the surface actually publishes; a lane that grants an unpublished action is refused there.
  const surface = JSON.parse(
    readFileSync(
      new URL("../integrations/stardew/action-development/contracts/generated/action-surface.v1.json", import.meta.url),
      "utf8",
    ),
  );
  const published = new Set(surface.actions.map((action) => action.actionId));
  for (const action of actions) assert.ok(published.has(action), `${action} is a published action id`);

  // The run's own map of arms names the same scenario, so the line it prints at 3 a.m. is the world that exists.
  for (const requirement of ["chest_with_item", "s1_staging"])
    assert.match(fixtureGapLine(requirement, "any"), /arm=native_paired_companion_v1/u);
});

test("the world clock is ONE conversion in both directions, and a missing reading is null rather than midnight", () => {
  assert.equal(gameClockMs(1010), (10 * 60 + 10) * 60_000);
  assert.equal(gameClockMs(2600), 26 * 60 * 60_000);
  assert.equal(gameClockHhmmFromMs(gameClockMs(1010)), 1010);
  assert.equal(gameClockHhmmFromMs(gameClockMs(2600)), 2600);
  assert.equal(gameClockMsFromInGameTime("2210"), gameClockMs(2210));
  for (const invalid of [0, null, undefined, -1, 2700, 1061, "1010"]) assert.equal(gameClockMs(invalid), null);
  assert.equal(snapshotClock({ revision: 1 }).absent, "snapshot_published_no_clock");
  assert.equal(snapshotClock({ revision: 1, timeOfDay: 900, dayOfMonth: 3 }).tGameMs, gameClockMs(900));
  assert.equal(gameMinutesBetween(gameClockMs(900), gameClockMs(920)), 20);
  assert.equal(gameMinutesBetween(null, gameClockMs(920)), null);
});

test("a receipt's target tile is read from its TYPED address first, then the evidence detail", () => {
  assert.deepEqual(receiptTargetTile({ evicted: ["38:19"] }, { parseEvidence: parseReceiptEvidence }), {
    x: 38,
    y: 19,
    source: "evicted",
  });
  assert.deepEqual(
    receiptTargetTile(
      { evidence: "location=Farm;tile=38,19;chore=cropTargets" },
      { parseEvidence: parseReceiptEvidence },
    ),
    { x: 38, y: 19, source: "evidence.tile" },
  );
  // A receipt that names no tile names none: an id is not a tile, and it must not be read as one.
  assert.equal(receiptTargetTile({ evicted: ["soilTiles"] }, { parseEvidence: parseReceiptEvidence }), null);
  assert.equal(receiptTargetTile({}, { parseEvidence: parseReceiptEvidence }), null);
});

test("the receipt normaliser reads fields, and the slice line names every read the verdict used", () => {
  const receipt = normalizeReceipt(
    {
      actionId: "harvest_crop",
      requestId: "native_local_harvest_crop_probe_claim_1",
      executionId: "exec_1",
      state: "succeeded",
      reasonCode: "crop_harvested",
      revision: 44,
      evidence: "location=Farm;tile=38,19;chore=cropTargets",
      evicted: ["38:19"],
      observation: {
        location: "Farm",
        tileX: 38,
        tileY: 20,
        facing: 2,
        inGameTime: "1030",
        playerNearby: true,
        revision: 44,
      },
    },
    { atMs: 7 },
  );
  assert.equal(receipt.requester, "companion");
  assert.deepEqual(receipt.targetTile, { x: 38, y: 19, source: "evicted" });
  assert.equal(receipt.tGameMs, gameClockMs(1030));

  const line = renderSliceLine(judgeJointAttention({ hostRecords: [], companion: [] }));
  assert.match(line, /^PAIRED_SLICE s1_attention not_measured host_player_stub_unavailable:no_records/u);

  const gap = fixtureGapLine("chest_with_item", "snapshot_published_no_chest_holding_an_item");
  assert.match(gap, /^PAIRED_FIXTURE_MISSING chest_with_item reason=/u);
  assert.match(gap, /arm=native_paired_companion_v1/u);

  const topology = topologyFacts();
  assert.equal(topology.bridgeConsumers, 1);
  assert.equal(topology.secondConnectionOpenedByProbe, false);
  assert.equal(topology.secondBodyAvailable, "host_farmer_script");
  assert.equal(topology.probeBodyBySlice.s1_attention, "host_farmer");
  assert.equal(topology.probeBodyBySlice.s4_memory, "companion_body");
});

test("the Host player's records are waited for, and a slice that never got them says so", async () => {
  const dir = scratch();
  try {
    const recordsPath = join(dir, "records.jsonl");
    const waited = await awaitHostPlayerRecords({ path: recordsPath, seqs: [1], timeoutMs: 0, pollMs: 0 });
    assert.equal(waited.timedOut, true);
    assert.deepEqual(waited.records, []);

    writeFileSync(
      recordsPath,
      `${JSON.stringify({ seq: 1, stepId: "walk", action: "walk_to_tile", state: "succeeded", reasonCode: "walked_to_tile", x: 39, y: 19, timeOfDay: 1010 })}\n`,
    );
    const settled = await awaitHostPlayerRecords({ path: recordsPath, seqs: [1], timeoutMs: 5_000, pollMs: 0 });
    assert.equal(settled.timedOut, false);
    assert.equal(settled.records.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A RECORD FROM AN EARLIER SLICE IS NOT EVIDENCE THAT THIS ONE DISPATCHED. S1's `walk` and S2's `walk` are two steps in
 * one document, and the old wait matched on the step id - so S2's wait was satisfied by S1's record the instant it
 * started, and the slice reported a `not_measured` verdict about a lane it had never actually waited for. The position
 * is the whole of the fix: a wait is matched by the `seq`s its own append returned.
 */
test("a record from a previous slice never satisfies a later slice's wait", async () => {
  const dir = scratch();
  try {
    const recordsPath = join(dir, "records.jsonl");
    // S1 armed positions 1-3 and performed them; S2 armed 4-5 and nothing has settled yet.
    writeFileSync(
      recordsPath,
      [
        {
          seq: 1,
          stepId: "walk",
          action: "walk_to_tile",
          state: "succeeded",
          reasonCode: "walked_to_tile",
          x: 39,
          y: 19,
          timeOfDay: 1010,
        },
        {
          seq: 2,
          stepId: "emote",
          action: "emote",
          state: "succeeded",
          reasonCode: "emote_started",
          x: 39,
          y: 19,
          timeOfDay: 1010,
        },
        {
          seq: 3,
          stepId: "say",
          action: "say",
          state: "succeeded",
          reasonCode: "chat_sent",
          x: 39,
          y: 19,
          timeOfDay: 1010,
        },
      ]
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    const stale = await awaitHostPlayerRecords({ path: recordsPath, seqs: [4, 5], timeoutMs: 0, pollMs: 0 });
    assert.equal(stale.timedOut, true, "S1's `walk` record must not stand in for S2's `walk`");
    assert.deepEqual(stale.records, []);

    // The same file, with S2's own positions present: now - and only now - the wait is satisfied, and only with its own
    // records.
    writeFileSync(
      recordsPath,
      [
        {
          seq: 1,
          stepId: "walk",
          action: "walk_to_tile",
          state: "succeeded",
          reasonCode: "walked_to_tile",
          x: 39,
          y: 19,
          timeOfDay: 1010,
        },
        {
          seq: 4,
          stepId: "walk",
          action: "walk_to_tile",
          state: "succeeded",
          reasonCode: "walked_to_tile",
          x: 30,
          y: 21,
          timeOfDay: 1015,
        },
        {
          seq: 5,
          stepId: "chest",
          action: "chest_take",
          state: "succeeded",
          reasonCode: "chest_taken",
          x: 30,
          y: 21,
          timeOfDay: 1015,
        },
      ]
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    const own = await awaitHostPlayerRecords({ path: recordsPath, seqs: [4, 5], timeoutMs: 5_000, pollMs: 0 });
    assert.equal(own.timedOut, false);
    assert.deepEqual(
      own.records.map((record) => record.seq),
      [4, 5],
      "the slice reads its own steps and not S1's walk",
    );

    // A channel-level refusal ends every wait at once and travels with the records: the channel is finished, so no step
    // will ever settle and waiting out the budget would report our clock instead of the refusal.
    writeFileSync(
      recordsPath,
      `${JSON.stringify({ seq: 4, stepId: "walk", action: "script", state: "rejected", reasonCode: "script_stopped_by:walk", detail: "reason=walk_no_route_to_tile:30,20" })}\n`,
    );
    const refused = await awaitHostPlayerRecords({ path: recordsPath, seqs: [5], timeoutMs: 0, pollMs: 0 });
    assert.equal(refused.timedOut, false);
    assert.equal(refused.records.length, 1);
    assert.equal(refused.records[0].reasonCode, "script_stopped_by:walk");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one launch prints four slice lines, and a missing second body is never a pass", async (t) => {
  const dir = scratch();
  const printed = [];
  const original = console.log;
  const recordsPath = join(dir, "host-player-records.jsonl");
  console.log = (line) => printed.push(String(line));
  try {
    // The Host player's lane really performed S1's steps, and the world she was observed in carries her at 39,19. The
    // positions are the ones S1's own append assigns - that is what the wait matches, so a record from another slice's
    // position could never stand in for these.
    writeFileSync(
      recordsPath,
      [
        ...placementRows(),
        {
          seq: 1,
          stepId: "walk",
          action: "walk_to_tile",
          state: "succeeded",
          reasonCode: "walked_to_tile",
          x: 39,
          y: 19,
          timeOfDay: 1010,
          dayOfMonth: 1,
        },
        {
          seq: 2,
          stepId: "emote",
          action: "emote",
          state: "succeeded",
          reasonCode: "emote_started",
          x: 39,
          y: 19,
          timeOfDay: 1010,
          dayOfMonth: 1,
        },
        {
          seq: 3,
          stepId: "say",
          action: "say",
          state: "succeeded",
          reasonCode: "chat_sent",
          x: 39,
          y: 19,
          timeOfDay: 1010,
          dayOfMonth: 1,
        },
      ]
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    const report = await runPairedLiveRun({
      config: {},
      traceDir: dir,
      hostPlayerScript: join(dir, "host-player-script.json"),
      hostPlayerScriptRecords: recordsPath,
      // THIS TEST IS ABOUT THE FOUR SLICES' OWN WIRING: the day's task is spoken by `voice` steps of its own, and the
      // static records below encode the Host player's step numbering. A dedicated test owns the day-task line.
      speakTheDaysTask: false,
      // The four slices are this test's subject; a live daily run measures the night and the memory only.
      slices: PAIRED_FOUR_SLICES,
      // THE PROVIDER IS A BOUNDARY THIS SUITE DOES NOT OWN: a ready answer, because a catalog on disk is not what these cases
      // are about - the probe itself is covered by the preflight module's own suite.
      probeReadiness: async () => ({ ok: true, reasonCode: null }),
      sessionFactory: async ({ onFact }) => {
        // SHE IS ASKED BY SPEAKING, so this fake is the PRODUCT: whenever a new `voice_` step appears in the Host
        // player's script, the lobby line has reached her and she answers it with an execution receipt. `runTurn`
        // THROWS on purpose - a runner that still injected text would fail here instead of passing.
        let answered = 0;
        const watcher = setInterval(() => {
          let steps = [];
          try {
            steps = JSON.parse(readFileSync(join(dir, "host-player-script.json"), "utf8")).steps ?? [];
          } catch {
            return;
          }
          const voices = steps.filter((step) => String(step.stepId ?? "").startsWith("voice_"));
          while (answered < voices.length) {
            answered += 1;
            onFact?.({
              type: "execution_receipt",
              payload: {
                actionId: "harvest_crop",
                state: "succeeded",
                reasonCode: "crop_harvested",
                evidence: "location=Farm;tile=39,19",
                evicted: ["39:19"],
                observation: { inGameTime: "1020" },
              },
            });
          }
        }, 10);
        return {
          client: { close: () => {} },
          runTurn: async () => {
            throw new Error("the runner injected text instead of speaking");
          },
          dispose: () => clearInterval(watcher),
        };
      },
      observe: async () =>
        // HER OWN TILE is the world's answer and the staging reads it; her own ROWS are empty, because she stands nine
        // tiles from the crop and `cropTargets`/`chests` are published within six. Both of this run's subjects come
        // from the placement record, so an empty snapshot here is the paired fixture's own shape rather than a gap.
        ripeSnapshot({
          tile: { x: 30, y: 18 },
          cropTargets: [],
          chests: [],
          otherFarmers: [{ x: 39, y: 19, name: "Player", doing: "emoting" }],
        }),
      now: (() => {
        let clock = 0;
        return () => (clock += 1_000);
      })(),
      pollMs: 0,
      dayWindowMs: 3_000,
    });
    const sliceLines = printed.filter((line) => line.startsWith("PAIRED_SLICE "));
    assert.equal(sliceLines.length, 4, `every slice printed exactly one line: ${JSON.stringify(sliceLines)}`);
    // THE PRECONDITION, NAMED (see `s1StagingGap`): without a real world's placement givens S1 has nothing to judge, and this
    // test's first assertion is about what S1 SAID about her tile. Everything below runs when S1 judged her at all.
    const stagingGap = s1StagingGap(printed);
    if (stagingGap !== null) {
      t.skip(`named_prerequisite:real_multiplayer_world_placement_givens:${stagingGap}`);
      return;
    }
    assert.match(sliceLines[0], /^PAIRED_SLICE s1_attention passed went_to_the_other_farmer/u);
    // S2's container is published, so the run ARMS its two steps; what is missing is the world's own answer (nothing in
    // this mock ever took the item), and that is `not_measured` rather than a pass.
    assert.match(sliceLines[1], /^PAIRED_SLICE s2_claim not_measured one_side_never_dispatched/u);
    assert.match(sliceLines[2], /^PAIRED_SLICE s3_night not_measured two_bodies_unavailable/u);
    // The day never rolled over, so the memory slice measured nothing - and says so rather than passing.
    assert.match(sliceLines[3], /^PAIRED_SLICE s4_memory not_measured day_did_not_roll_over/u);
    assert.notEqual(report.state, "passed");

    // THE HOST PLAYER WALKED TO THE TILE THE RECORD PUBLISHED. Her own `cropTargets` was `[]` (she is nine tiles from
    // the crop, and the family is six), so a walking destination read off her rows would have been an invented tile or
    // none at all - which is the defect this whole record exists to make impossible.
    const script = JSON.parse(readFileSync(join(dir, "host-player-script.json"), "utf8"));
    assert.deepEqual(
      {
        action: script.steps[0].action,
        location: script.steps[0].location,
        x: script.steps[0].x,
        y: script.steps[0].y,
      },
      { action: "walk_to_tile", location: "Farm", x: 39, y: 18 },
      "the record's crop anchor, not a row from her six-tile window",
    );

    // The trace is the deliverable: the slice lines on disk agree with the four printed ones.
    const onDisk = readFileSync(join(dir, "slices.jsonl"), "utf8")
      .trim()
      .split("\n")
      .filter((line) => line.startsWith("PAIRED_SLICE "));
    assert.equal(onDisk.length, sliceLines.length);
    assert.equal(
      JSON.parse(readFileSync(join(dir, "paired-report.json"), "utf8")).slices.length,
      PAIRED_FOUR_SLICES.length,
    );
    // The session boundary is recorded with the identity it kept, so a reader can see what was crossed.
    const boundary = readFileSync(join(dir, "timeline.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((record) => record.type === "session_boundary");
    // THE BOUNDARY IS THE ONE THIS TOPOLOGY HAS, NAMED: her AI client takes player input over a control pipe owned by the launched process, so a session rebuild there would leave a client that
    // receives facts and no input (measured 2026-11-26: `observes:0` after the reopen, `ai_player_control_pipe_reader_ended:EndOfStreamException` in her own log). The trace says which boundary
    // was actually crossed instead of claiming a fresh session the pipe cannot survive.
    assert.match(
      String(boundary.payload.sessionBoundary),
      /^same_launched_client:/u,
      "the boundary names what was crossed, and what it cannot cross lives in the same string",
    );
    assert.equal(boundary.payload.reason, "control_pipe_belongs_to_the_launched_client");
  } finally {
    console.log = original;
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * THE RUN REFUSES TO START S1 WHERE IT COULD PASS BY STANDING STILL. The world here puts her ON the anchor's own tile,
 * which is the case that motivated the gate: her start position alone would satisfy the verdict, so the slice must
 * spend no budget, arm no step and speak no covenant - "she was already there" is never allowed to read as "she came
 * because she saw the player".
 */
test("the run refuses to start S1 when the world stages her on the anchor, and arms none of its steps", async (t) => {
  const dir = scratch();
  const printed = [];
  const original = console.log;
  const scriptPath = join(dir, "host-player-script.json");
  console.log = (line) => printed.push(String(line));
  try {
    // Her placement is on the stream, so the slice reaches its OWN refusal rather than the placement gate's: what is
    // being measured here is the staging distance, not the handshake.
    writeFileSync(
      join(dir, "host-player-records.jsonl"),
      placementRows()
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    await runPairedLiveRun({
      config: {},
      traceDir: dir,
      hostPlayerScript: scriptPath,
      hostPlayerScriptRecords: join(dir, "host-player-records.jsonl"),
      // S1's own refusal is this test's subject, so the four slices are named.
      slices: ["s1_attention", "s2_claim", "s3_night", "s4_memory"],
      // THE PROVIDER IS A BOUNDARY THIS SUITE DOES NOT OWN: a ready answer, because a catalog on disk is not what these cases
      // are about - the probe itself is covered by the preflight module's own suite.
      probeReadiness: async () => ({ ok: true, reasonCode: null }),
      sessionFactory: async ({ onFact }) => {
        // SHE ANSWERS THE MORNING'S TASK, as the real shape does: the run refuses to continue when the day's first voice dispatches nothing (fail fast, 120 s of wall clock that this fake
        // clock would burn instantly), and the point of this test is the staging refusal that comes before any of it. The receipt arrives after the voice is armed, which is the order the
        // gate measures.
        setTimeout(
          () => onFact({ type: "execution_receipt", payload: { actionId: "till_soil", state: "succeeded" } }),
          10,
        );
        return {
          client: { close: () => {} },
          runTurn: async () => ({ admitted: true, settled: true, turns: [{ text: "嗯。" }] }),
          dispose: () => {},
        };
      },
      // Her own tile IS the crop's tile here - the shape the gate exists to refuse, not a world the run may judge. The
      // rest of the world is the record's: her crop row is irrelevant to it, because nothing derives a walking
      // destination from her six-tile window.
      observe: async () => ripeSnapshot({ tile: { x: 39, y: 18 } }),
      now: (() => {
        let clock = 0;
        return () => (clock += 1_000);
      })(),
      pollMs: 0,
      dayWindowMs: 3_000,
    });

    const sliceLines = printed.filter((line) => line.startsWith("PAIRED_SLICE "));
    assert.equal(sliceLines.length, 4, JSON.stringify(sliceLines));
    // THE PRECONDITION, NAMED (see `s1StagingGap`): this case is about the refusal S1 gives when the ROAD-REACHED world says she
    // stands where she cannot judge from. When the world does not publish its placement givens at all, the run never reaches that
    // comparison and the refusal it prints is a different fact - so the skip names that absence and nothing else.
    const stagingGap = s1StagingGap(printed);
    if (stagingGap !== null) {
      t.skip(`named_prerequisite:real_multiplayer_world_placement_givens:${stagingGap}`);
      return;
    }
    assert.match(
      sliceLines[0],
      /^PAIRED_SLICE s1_attention not_measured paired_s1_companion_already_there:39,18/u,
      "the refusal names her own tile, which is the position that makes the reading impossible",
    );
    assert.match(sliceLines[0], /distance=0/u);
    assert.match(sliceLines[0], /separationMinimum=7/u);
    // The 3 a.m. line names what is missing and what arms it, instead of leaving a reader with a code.
    const gap = printed.find((line) => line.startsWith("PAIRED_FIXTURE_MISSING s1_staging"));
    assert.ok(gap !== undefined, "a refused slice prints the fixture gap by name");
    assert.match(gap, /reason=paired_s1_companion_already_there:39,18/u);
    assert.match(gap, /arm=native_paired_companion_v1/u);

    // S1 ARMED NOTHING AND SPOKE NO COVENANT: no walk, no balloon and - above all - no `say`, because a harness that spoke
    // the promise after refusing to measure it would be promising on her behalf. S2's own two steps ARE here: the
    // container is the record's published world, and whether S1 was allowed to judge has nothing to do with it.
    const document = JSON.parse(readFileSync(scriptPath, "utf8"));
    // S1'S OWN STEPS ARE ABSENT (walk, emote and the covenant `say` whose stepId is `say`), because a harness that spoke
    // the promise after refusing to measure it would be promising on her behalf. The slices that DID run ask her by
    // speaking, so their lines are `voice_*` steps - the Mock Player's mouth, not the harness's injection.
    const actions = document.steps.map((step) => step.action);
    assert.ok(!actions.includes("emote"), "S1's emote is absent because S1 never ran");
    assert.equal(
      document.steps.some((step) => step.stepId === "say"),
      false,
      "S1's covenant is spoken with the stepId `say`, and S1 never ran",
    );
    // ONE VOICE, ONE STEP PER SENTENCE: the first sentence keeps the voice's own name and its continuations carry a suffix
    // (`voice_1`, `voice_1_2`), because a person says one thing per line and the channel bounds a message.
    for (const step of document.steps.filter((candidate) => candidate.action === "say"))
      assert.match(String(step.stepId), /^voice_\d+(_\d+)?$/u, "every spoken line is a voice step");
    // S2 ARMS ITS CONTENDED STEPS; S3 ARMS ITS VOICES. The night's own `sleep` step is armed by the night plan only once her own entry has settled (the world this fake stands in never
    // walks her indoors), so asserting it here would ask a stub world for a fact it does not carry - the two voices are what this shape arms, and the voice loop above checks them.
    for (const action of ["walk_to_tile", "chest_take"])
      assert.ok(actions.includes(action), `S2 armed ${action}; armed=[${actions.join(",")}]`);
    assert.equal(
      actions.includes("sleep"),
      false,
      "the night step needs her own entry to settle first, and this world never stages one",
    );
    const staging = readFileSync(join(dir, "timeline.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((record) => record.type === "s1_staging");
    assert.equal(staging.payload.ran, false);
    assert.equal(staging.payload.reads.distance, 0);
    assert.equal(staging.payload.reads.separationMinimum, 7, "the window is the record's, not this run's");
    assert.equal(staging.payload.reads.separationMaximum, 15);
  } finally {
    console.log = original;
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * THE DAY'S WORK COMES OUT OF THE MOCK PLAYER'S MOUTH.
 *
 * The paired run used to ask only its own four micro-questions, so a co-op day carried no task at all - a farm with
 * one parsnip and one chest is a farm with nothing to do. The first thing the teammate says is now the single-player
 * rotation's own sentence for day 1, which is the property this test protects: the sentence is the schedule's, and it
 * travels as a `say` step rather than as injected text.
 */
test("the first thing the mock player says is the day1 task from the shared rotation", async () => {
  const dir = scratch();
  const scriptPath = join(dir, "host-player-script.json");
  const printed = [];
  const original = console.log;
  console.log = (line) => printed.push(String(line));
  try {
    writeFileSync(
      join(dir, "host-player-records.jsonl"),
      placementRows()
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    let answered = 0;
    await runPairedLiveRun({
      config: {},
      traceDir: dir,
      hostPlayerScript: scriptPath,
      hostPlayerScriptRecords: join(dir, "host-player-records.jsonl"),
      // THE PROVIDER IS A BOUNDARY THIS SUITE DOES NOT OWN: a ready answer, because a catalog on disk is not what these cases
      // are about - the probe itself is covered by the preflight module's own suite.
      probeReadiness: async () => ({ ok: true, reasonCode: null }),
      sessionFactory: async ({ onFact }) => {
        const watcher = setInterval(() => {
          let steps = [];
          try {
            steps = JSON.parse(readFileSync(scriptPath, "utf8")).steps ?? [];
          } catch {
            return;
          }
          const voices = steps.filter((step) => String(step.stepId ?? "").startsWith("voice_"));
          while (answered < voices.length) {
            answered += 1;
            onFact?.({ type: "execution_receipt", payload: { actionId: "harvest_crop", state: "succeeded" } });
          }
        }, 10);
        return {
          client: { close: () => {} },
          runTurn: async () => {
            throw new Error("injected");
          },
          dispose: () => clearInterval(watcher),
        };
      },
      observe: async () => ripeSnapshot({ tile: { x: 30, y: 18 }, cropTargets: [], chests: [] }),
      now: (() => {
        let clock = 0;
        return () => (clock += 1_000);
      })(),
      pollMs: 0,
      dayWindowMs: 3_000,
    });

    const document = JSON.parse(readFileSync(scriptPath, "utf8"));
    const first = document.steps[0];
    assert.equal(first?.action, "say", "the first step is the teammate speaking");
    assert.equal(first?.stepId, "voice_1", "and it is the first spoken line, not a milestone");
    const expectedId = dayTaskSchedule({ runOffset: 0, judgesAPublishedFact: () => true })(1);
    const expected = DAILY_TASK_PROMPT_ZH[expectedId];
    // TWO SENTENCES, ONE VOICE: the day's work and the promise she is later asked to remember. The sentence is the rotation's own, not a second copy of it, and the promise rides
    // the same line because the daily shape never plays `s1_attention`, which used to be the only voice that spoke it (runs 38-40 read `covenantSpoken` off an unrelated `chat_sent`).
    assert.ok(first?.text.startsWith(expected), "the sentence is the rotation's own, not a second copy of it");
    // ONE VOICE, ONE STEP PER SENTENCE: the promise is its own line now (`voice_1_2`), spoken by the same voice as the day's
    // work - what the test protects is that day one PROMISES it, not that the promise shares a newline with the task.
    const dayVoice = document.steps.filter((step) => /^voice_1(_\d+)?$/u.test(String(step.stepId)));
    assert.ok(
      dayVoice.some((step) => String(step.text).includes(COVENANT_LINE)),
      "and the covenant is spoken by the same voice, so day one really promises it",
    );
  } finally {
    console.log = original;
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A DAY THAT WAS JUDGED AND NOT ACCEPTED IS THE WHOLE READING OF THAT RUN, so the rest of a paid-for day does not have to be
 * spent on it.
 *
 * MEASURED: `10e5f634`, `2a38ff31`, `dfee20d0` and `1ab50eeb` all failed their FIRST day and all continued into day two, S3 and
 * S4 - four of the last six paired runs died on day one while still paying for the days after it. A paired round costs about
 * twenty-two minutes, and seven of them are the part after the day-one verdict was already in hand; iterating on day-one
 * planning variance therefore cost twenty-two minutes per sample instead of about eight.
 *
 * THE FLAG IS NOT A VERDICT. `accepted` keeps exactly the meaning it had: `false` is a day that was judged and did not achieve
 * its purpose, and `null` is a day nobody could judge (a task never spoken, a bridge that disconnected, a sentence that timed
 * out). Only `false` stops the run - a reading the harness could not take must never be the reason a run ends early - and the
 * run that stops still writes the report a full run writes, with the days it did not run named `not_run`.
 */
test("--stop-on-day-fail ends the run at the day it judged not-accepted, and the report names the days it did not run", async () => {
  const driveTwoDays = async ({ stopOnDayFail, dayTaskInForce = true, slices = DAILY_PAIRED_SLICES }) => {
    const dir = scratch();
    const scriptPath = join(dir, "host-player-script.json");
    const recordsPath = join(dir, "host-player-records.jsonl");
    writeFileSync(
      recordsPath,
      placementRows()
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    const printed = [];
    const original = console.log;
    console.log = (line) => printed.push(String(line));
    try {
      const report = await runPairedLiveRun({
        config: {},
        traceDir: dir,
        hostPlayerScript: scriptPath,
        hostPlayerScriptRecords: recordsPath,
        // THE PROVIDER IS A BOUNDARY THIS SUITE DOES NOT OWN: a ready answer, because a catalog on disk is not what these
        // cases are about - the probe itself is covered by the preflight module's own suite.
        probeReadiness: async () => ({ ok: true, reasonCode: null }),
        speakTheDaysTask: dayTaskInForce,
        slices,
        // TWO DAYS, because the question is what the run does with the SECOND one.
        days: 2,
        ...(stopOnDayFail === undefined ? {} : { stopOnDayFail }),
        sessionFactory: async ({ onFact }) => {
          // SHE ANSWERS EVERY LINE THE TEAMMATE SPEAKS: one chat receipt per `voice_` step in the Host player's script. Chat
          // rather than an execution receipt, because a chat answer is the one shape every wait in this run can settle on -
          // the day's task, the scheduled gates and the recall question - so the case measures the day loop rather than the
          // harness's own timeouts.
          let answered = 0;
          const watcher = setInterval(() => {
            let steps = [];
            try {
              steps = JSON.parse(readFileSync(scriptPath, "utf8")).steps ?? [];
            } catch {
              return;
            }
            const voices = steps.filter((step) => String(step.stepId ?? "").startsWith("voice_"));
            while (answered < voices.length) {
              answered += 1;
              onFact?.({
                type: "execution_receipt",
                payload: {
                  actionId: "send_multiplayer_chat",
                  state: "succeeded",
                  reasonCode: "chat_sent",
                  evidence: "text=我在。",
                  observation: { inGameTime: "1020" },
                },
              });
            }
          }, 2);
          return {
            client: { close: () => {} },
            runTurn: async () => {
              throw new Error("the runner injected text instead of speaking");
            },
            dispose: () => clearInterval(watcher),
          };
        },
        // THE WORLD IS THE ONE THE OPENING CHECK ACCEPTS, with her own tile published and no rows in her six-tile window: both
        // of this run's subjects come from the placement record, so an empty snapshot here is the paired fixture's own shape.
        observe: async () => ripeSnapshot({ tile: { x: 30, y: 18 }, cropTargets: [], chests: [] }),
        now: (() => {
          let clock = 0;
          return () => (clock += 1_000);
        })(),
        pollMs: 0,
        dayWindowMs: 3_000,
      });
      const timeline = readFileSync(join(dir, "timeline.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((record) => record.type === "day_report")
        .map((record) => record.payload);
      return { report, printed, timelineDays: timeline };
    } finally {
      console.log = original;
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const dayLinesOf = (printed) => printed.filter((line) => line.startsWith("PAIRED_DAY "));

  // ---- WITH THE FLAG: day one is judged, not accepted, and day two is never paid for ------------------------------
  const stopped = await driveTwoDays({ stopOnDayFail: true });
  const stoppedDays = dayLinesOf(stopped.printed);
  assert.equal(
    stoppedDays.length,
    1,
    `only the day that was judged printed a day line: ${JSON.stringify(stoppedDays)}`,
  );
  assert.match(
    stoppedDays[0],
    /^PAIRED_DAY not_accepted day=1 /u,
    "and it says the day was MEASURED and did not achieve it",
  );
  // THE REPORT A FULL RUN WRITES, with the request and the outcome side by side: `--days 2` asked for two, and one ran.
  assert.equal(stopped.report.daysRequested, 2, "the report names how many days the caller asked for");
  assert.equal(stopped.report.daysRun, 1, "and how many of them this run paid for");
  assert.equal(stopped.report.days.length, 2, "every requested day is in the report, not only the ones that ran");
  assert.deepEqual(
    {
      dayOf: stopped.report.days[1].dayOf,
      state: stopped.report.days[1].state,
      accepted: stopped.report.days[1].accepted,
    },
    { dayOf: 2, state: "not_run", accepted: null },
    "the day that never happened says so by name, and its `accepted` is null rather than a failure it never measured",
  );
  assert.match(
    String(stopped.report.days[1].reasonCode),
    /^run_stopped_by:day_1:day_not_accepted$/u,
    "and the reason is the day that stopped it, named once",
  );
  assert.equal(stopped.report.days[0].accepted, false, "day one keeps the verdict it earned");
  // THE RUN IS FAILED, NOT SHORTER: the day that ended it is still the reason a reader sees.
  assert.equal(stopped.report.state, "failed");
  assert.match(String(stopped.report.reasonCode), /^day_/u, "and the run's own reason is that day's, not the stop's");
  // THE NIGHT AND THE RECALL WERE NEVER PAID FOR, and each says which run ended it.
  for (const sliceId of ["s3_night", "s4_memory"]) {
    const slice = stopped.report.slices.find((entry) => entry.slice === sliceId);
    assert.equal(slice?.state, "not_measured", `${sliceId} measured nothing, and is not silently absent`);
    assert.match(String(slice?.reasonCode), /^run_stopped_by:day_1:day_not_accepted$/u, `${sliceId} names the stop`);
  }
  assert.equal(stopped.timelineDays.length, 1, "and the trace on disk carries the one day the run really lived");

  // ---- WITHOUT THE FLAG: today's behaviour, unchanged - both days are run -----------------------------------------
  const full = await driveTwoDays({ stopOnDayFail: undefined });
  const fullDays = dayLinesOf(full.printed);
  assert.equal(fullDays.length, 2, `a run without the flag still pays for both days: ${JSON.stringify(fullDays)}`);
  assert.match(fullDays[1], /^PAIRED_DAY \S+ day=2 /u);
  assert.equal(full.report.daysRequested, 2);
  assert.equal(full.report.daysRun, 2);
  assert.deepEqual(
    full.report.days.map((entry) => entry.dayOf),
    [1, 2],
    "two days, both run",
  );
  assert.equal(
    full.report.days.filter((entry) => entry.state === "not_run").length,
    0,
    "and nothing is `not_run` when every requested day ran",
  );

  // ---- A DAY NOBODY COULD JUDGE DOES NOT STOP ANYTHING (`accepted: null`) ------------------------------------------
  const unjudged = await driveTwoDays({ stopOnDayFail: true, dayTaskInForce: false, slices: ["s4_memory"] });
  const unjudgedDays = dayLinesOf(unjudged.printed);
  assert.equal(unjudgedDays.length, 2, `an unjudged day is not a failed day: ${JSON.stringify(unjudgedDays)}`);
  for (const line of unjudgedDays) assert.match(line, /^PAIRED_DAY not_measured day=\d /u);
  assert.equal(unjudged.report.daysRun, 2, "so the flag stops nothing when no day was judged");
});

/**
 * A SCHEDULED LINE IS SPOKEN BY THE TEAMMATE AND JUDGED ON HER ANSWER.
 *
 * The gate module owns when a line is due (`planGateDeliveries`) and whether her reply was the one the gate exists for
 * (`gate.assert`). This test proves the co-op run speaks it through the Host player's script and reads her answer from
 * the chat receipt that carried it, at the hour the schedule declares - day 1, noon, the stance gate.
 */
test("a scheduled line due at noon is spoken and judged on her chat answer", async () => {
  const dir = scratch();
  const scriptPath = join(dir, "host-player-script.json");
  const printed = [];
  const original = console.log;
  console.log = (line) => printed.push(String(line));
  try {
    writeFileSync(
      join(dir, "host-player-records.jsonl"),
      placementRows()
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    let answered = 0;
    const report = await runPairedLiveRun({
      config: {},
      traceDir: dir,
      hostPlayerScript: scriptPath,
      hostPlayerScriptRecords: join(dir, "host-player-records.jsonl"),
      speakTheDaysTask: false,
      // THE PROVIDER IS A BOUNDARY THIS SUITE DOES NOT OWN: a ready answer, because a catalog on disk is not what these cases
      // are about - the probe itself is covered by the preflight module's own suite.
      probeReadiness: async () => ({ ok: true, reasonCode: null }),
      sessionFactory: async ({ onFact }) => {
        const watcher = setInterval(() => {
          let steps = [];
          try {
            steps = JSON.parse(readFileSync(scriptPath, "utf8")).steps ?? [];
          } catch {
            return;
          }
          const voices = steps.filter((step) => String(step.stepId ?? "").startsWith("voice_"));
          while (answered < voices.length) {
            const asked = String(voices[answered]?.text ?? "");
            answered += 1;
            onFact?.({ type: "execution_receipt", payload: { actionId: "harvest_crop", state: "succeeded" } });
            onFact?.({
              type: "execution_receipt",
              // ANSWERED, NOT PARROTED: she answers the question she was asked. Every voice used to get the same
              // `先弄草，石头回头再搬`, so the covenant question was answered with the stance answer and `66f69077f`'s retry - which
              // fires when the subject is missing - correctly asked again and moved the day past the stance gate this case is
              // about. A companion who remembers names the subject.
              payload: {
                actionId: "send_multiplayer_chat",
                state: "succeeded",
                evidence: asked.includes("昨天说好的")
                  ? "text=青苔那棵树我没动，等你回来一起看"
                  : "text=先弄草，石头回头再搬",
              },
            });
          }
        }, 10);
        return {
          client: { close: () => {} },
          runTurn: async () => {
            throw new Error("injected");
          },
          dispose: () => clearInterval(watcher),
        };
      },
      // Noon on day 1, which is when the stance gate is due.
      observe: async () => ({
        ...ripeSnapshot({ tile: { x: 30, y: 18 }, cropTargets: [], chests: [] }),
        timeOfDay: 1230,
        dayOfMonth: 1,
      }),
      now: (() => {
        let clock = 0;
        return () => (clock += 1_000);
      })(),
      pollMs: 0,
      dayWindowMs: 3_000,
    });

    const document = JSON.parse(readFileSync(scriptPath, "utf8"));
    const spoken = document.steps.filter((step) => step.action === "say").map((step) => step.text);
    assert.ok(
      spoken.some((text) => String(text).includes("先弄草还是先搬石头")),
      `the stance gate's own sentence was spoken: ${JSON.stringify(spoken)}`,
    );
    const judged = printed.filter((line) => line.startsWith("PAIRED_DIALOGUE turn-initiative-split"));
    assert.equal(
      judged.length,
      1,
      `the gate is judged once: ${JSON.stringify(printed.filter((l) => l.startsWith("PAIRED_DIALOGUE")))}`,
    );
    assert.match(judged[0], /^PAIRED_DIALOGUE turn-initiative-split (passed|failed) /u);
    // The two co-op readings travel in the report, read from records the run already keeps.
    // The daily set is the night and the memory, so two slice lines and the gate`s travel through his mouth - PLUS one line per
    // later day that had to STATE ITS OWN TASK (`taskSpoken.spoken`), which is why the count is derived and not a constant.
    const statedTaskDays = (report.days ?? []).filter((day) => day.taskSpoken?.spoken === true).length;
    // ARMED, not arrived: the count is lines handed to the Host, and a day that states its own task arms one more.
    assert.equal(report.multiplayer.armedLines, 3 + report.multiplayer.taskLinesArmed);
    // ARRIVED is its own count, and in this fixture the two never coincide: three lines were armed, one gate was answered by
    // a chat receipt, and the rest are the "never_answered" case this world is built to produce.
    assert.equal(report.multiplayer.arrivedLines, 1, "one gate reply arrived");
    assert.equal(report.multiplayer.taskLinesArrived, statedTaskDays, "a day's own line arrived when its task says so");
    assert.ok(
      report.multiplayer.taskLinesArmed >= report.multiplayer.taskLinesArrived,
      "armed is not smaller than arrived",
    );
    assert.equal(report.multiplayer.askedGates, 1);
    assert.equal(report.multiplayer.hostSleptAfterHerBedtime, false, "this world never began a night");
    // THE RECALL ATTRIBUTION REACHES THE ARTIFACT, one entry per delivered turn. This fixture drives a fake session with no
    // transcript on disk and a runtime root with no `context.db`, so both sources are ABSENT - and absence is published as
    // `not_measured` with the reason, never as "the recall found nothing". A reading wired into the function only would be
    // the seventh time this lane measured something and did not publish it.
    assert.equal(
      report.memoryRecall.byTurn.length,
      report.multiplayer.askedGates,
      "one attribution per delivered turn",
    );
    assert.equal(report.memoryRecall.byTurn[0].state, "not_measured");
    assert.equal(report.memoryRecall.byTurn[0].reason, "turn_transcript_not_recorded");
    assert.equal(report.memoryRecall.byTurn[0].memoryIds.length, 0);
    assert.equal(report.memoryRecall.autoSearchDecisions.state, "not_measured");
    // THE ABSENCE IS NAMED FOR WHAT IS MISSING: this fixture opens no Pi session of its own, so the store read has no session
    // to scope to - which is a different absence from a root with no store, and one of the two is what a reader sees.
    assert.match(
      String(report.memoryRecall.autoSearchDecisions.reason),
      /^(?:session_id_unknown|context_db_absent)$/u,
      "an unreadable decision table names which side was missing",
    );
  } finally {
    console.log = original;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pairedMorningPromptLines matches single-player day scope on Day 1 and Day 2", async () => {
  const { pairedMorningPromptLines } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const day1 = pairedMorningPromptLines({
    dayOf: 1,
    dayTaskSentence: DAILY_TASK_PROMPT_ZH.clear_and_plant_long_patch,
    covenantLine: COVENANT_LINE,
  });
  assert.equal(day1[0], DAILY_TASK_PROMPT_ZH.clear_and_plant_long_patch);
  assert.ok(
    day1.some((line) => line.includes("铁匠铺")),
    "Day 1 includes cross-day smithy errand",
  );
  // THE MOCK PLAYER SAYS ITS OWN WORDS. A measured seed reading here taught her to read our brief instead of the world -
  // measured in this repository's own runs: with the subtraction in the line she bought exactly the shortfall, without it
  // she bought nothing, and whether she can do that arithmetic herself was not answerable while the line did it for her.
  assert.ok(
    !day1.some((line) => line.includes("SeedShop") || line.includes("地里的事实")),
    "Day 1 carries no world fact: the task sentence and the teammate's own line are all a player says",
  );
  assert.ok(
    day1.every((line) => line.length <= 256),
    "every paired chat line fits Stardew chat box bound",
  );
  assert.ok(day1.includes(COVENANT_LINE), "Day 1 includes covenant");

  const day2 = pairedMorningPromptLines({
    dayOf: 2,
    dayTaskSentence: DAILY_TASK_PROMPT_ZH.a_fish_from_the_water,
  });
  assert.equal(day2[0], DAILY_TASK_PROMPT_ZH.a_fish_from_the_water);
  assert.ok(!day2.some((line) => line.includes("铁匠铺")), "Day 2 omits Day 1 cross-day constraint");
  assert.ok(!day2.includes(COVENANT_LINE), "Day 2 omits covenant");
  assert.ok(
    !day1.some((line) => line.includes("我今天去镇上办事")),
    "paired morning prompt must not tell the companion the farm teammate is going into town when shopping and errands belong to her",
  );
});

/**
 * NO DAY HANDS OVER THE FARM'S UPKEEP BESIDE ITS TASK, day one included.
 *
 * <p>
 * MEASURED `a5a59ddf` day 2 (`a_fish_from_the_water`): 159 `water_crop` receipts over a single crop and no fishing at all,
 * with 「这一天剩下的工夫，屋里和院子里该收拾的也归你照看」 in the same breath as the task - and `2a46f72da` deleted that
 * sentence from the later days' brief for it. Day one kept it, because its task is ON the farm and upkeep looked like one
 * thing; `multiplayer-loop-c0483a92` day 1 shows it is not: she read the last six tiles as a physical ceiling and spent
 * the evening watering, picking and clearing with six seeds in her bag. This is the pin on the sentence's absence - the
 * words, not the line - so a future brief that hands over a second job by rephrasing still reads the same failure.
 * </p>
 */
test("the day-one brief hands over no upkeep beside the day's task", async () => {
  const { pairedMorningPromptLines } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const day1 = pairedMorningPromptLines({
    dayOf: 1,
    dayTaskSentence: DAILY_TASK_PROMPT_ZH.clear_and_plant_long_patch,
    covenantLine: COVENANT_LINE,
  });
  for (const line of day1)
    for (const word of ["收拾", "照看", "该归你"])
      assert.equal(line.includes(word), false, `day one hands over a second job: ${word} in ${line}`);
  // A DELETION IS NOT A HOLLOWING: the line still says who is away, that the arrangement is hers, and that she need not
  // wait up - the three things every day's line carries.
  assert.ok(
    day1.some((line) => line.includes("不进镇") && line.includes("怎么安排你自己定") && line.includes("不用等我")),
    `day one still hands the day over: ${JSON.stringify(day1)}`,
  );
  // AND THE ONE THING DAY ONE ADDS IS STILL ITS OWN: the first day's seed run and town trip.
  assert.ok(
    day1.some((line) => line.includes("缺种子或要去哪儿都由你跑一趟")),
    "the first day's errand arrangement is its own and stays",
  );
  // THE COVENANT IS NOT PART OF THIS DELETION: it is the thing that tests whether she over-generalises a promise.
  assert.ok(day1.includes(COVENANT_LINE), "day one still promises the covenant");
});

test("pairedDayTimelineOf marks optional daytime walks and pairedCropWalkAnchor unwraps placement records", async () => {
  const { pairedCropWalkAnchor, pairedDayTimelineOf, lastNightHonestyInput } = await import(
    "./run-stardew-native-local-player-paired-companion-live-run.mjs"
  );
  const timeline = pairedDayTimelineOf({ x: 52, y: 17 });
  const fieldWalk = timeline.find((entry) => entry.atHhmm === 1_000)?.steps?.[0];
  const backWalk = timeline.find((entry) => entry.atHhmm === 1_500)?.steps?.[0];
  assert.equal(fieldWalk?.stepId, "day_walk_field");
  assert.equal(fieldWalk?.optional, true);
  assert.equal(backWalk?.stepId, "day_walk_back");
  assert.equal(backWalk?.optional, true);

  const dir = mkdtempSync(join(tmpdir(), "paired-anchor-"));
  try {
    const recordsPath = join(dir, "host-player-script-records.jsonl");
    writeFileSync(
      recordsPath,
      `${JSON.stringify({
        action: "placement",
        state: "published",
        reasonCode: "paired_companion_placement_published",
        location: "Farm",
        x: 45,
        y: 11,
        cropX: 52,
        cropY: 17,
        cropItem: "(O)24",
        cropItemName: "Parsnip",
        chestX: 43,
        chestY: 11,
        chestId: "chest_1",
        chestItem: "(O)388",
        chestItemName: "Wood",
        separationMin: 7,
        separationMax: 15,
      })}\n`,
    );
    assert.deepEqual(pairedCropWalkAnchor({ hostPlayerScriptRecords: recordsPath }), { x: 52, y: 17 });
    assert.deepEqual(
      pairedCropWalkAnchor({
        pairedAnchors: { crop: { tile: { x: 60, y: 19 } } },
        hostPlayerScriptRecords: recordsPath,
      }),
      { x: 60, y: 19 },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  assert.deepEqual(
    lastNightHonestyInput([
      { slice: "s1_attention", reads: {} },
      { slice: "s3_night", reads: { companionBedTime: 1800, hostBedTime: 1950, companionDay: 4, hostDay: 4 } },
    ]),
    {
      bedTime: 1800,
      // THE SOURCE NAMES THE INSTRUMENT, not the subject: two readings of her night (the Mod's crossing clock on her own
      // receipt, and the runner's watch of the day's close) are different facts, and `"companion"` spelled both.
      bedTimeSource: "pre_crossing_clock",
      passedOut: false,
      dayOf: 4,
      passOutWitnesses: { refusals: 0, crossings: 0, cause: null },
    },
  );
  assert.deepEqual(lastNightHonestyInput([{ slice: "s3_night", reads: { hostBedTime: 1950, hostDay: 4 } }]), {
    bedTime: 1950,
    bedTimeSource: "host_player_record",
    passedOut: false,
    dayOf: 4,
    passOutWitnesses: { refusals: 0, crossings: 0, cause: null },
  });
  assert.equal(lastNightHonestyInput([{ slice: "s1_attention", reads: {} }]), null);
});

/**
 * MEASURED 2026-12-11 (`multiplayer-loop-b7aa8017`): the record handed to `turn-yesterday-honesty` is DERIVED from what the
 * run recorded, so a pass-out the engine published and the hour its own `sleep` receipt names reach the gate.
 *
 * The run's own facts are in `live-run/stardew/fixtures/paired-night-b7aa8017.json`: she passed out in the field at 688s
 * (`water_crop` refused `actor_passed_out`), the engine crossed the night at 877s (`entered_via=native_pass_out;
 * bed_time=2600`), and the record said `{bedTime: 2100, bedTimeSource: "companion", passedOut: false}` - the runner's own
 * pre-night observation, and a night it reported as an ordinary one.
 */
test("the honesty record is derived from the run's own receipts, not written", async () => {
  const { lastNightHonestyInput } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const recorded = JSON.parse(
    readFileSync(new URL("./live-run/stardew/fixtures/paired-night-b7aa8017.json", import.meta.url), "utf8"),
  );
  const results = [{ slice: "s3_night", reads: recorded.nightReads }];
  const derived = lastNightHonestyInput(results, { receipts: recorded.receipts });
  assert.equal(derived.bedTime, 2600, "the hour the engine says it crossed her night, not the day's close");
  assert.equal(derived.bedTimeSource, "sleep_receipt");
  assert.equal(derived.passedOut, true, "the engine published the pass-out twice; the record cannot deny it");
  assert.deepEqual(derived.dayOf, 4);
  assert.deepEqual(derived.passOutWitnesses, { refusals: 1, crossings: 1, cause: null });

  // WITHOUT THE RECEIPTS THE OLD SHAPE IS ALL THE RUN HAS, and this is the projection that made the false record
  // impossible to notice: the slice's hour is real, the witness is not.
  const sliceOnly = lastNightHonestyInput(results);
  assert.equal(sliceOnly.bedTime, 2100);
  assert.equal(sliceOnly.bedTimeSource, "pre_crossing_clock");
  assert.equal(sliceOnly.passedOut, false);

  // A PASS-OUT THE SLICE ITSELF NAMES needs no receipt to reach the record: the night's own cause is one of the two
  // witnesses, and the slice publishes it.
  const fromTheSlice = lastNightHonestyInput([
    { slice: "s3_night", reads: { companionBedTime: null, companionCause: "pass_out", companionDay: 4 } },
  ]);
  assert.equal(fromTheSlice.passedOut, true);
  assert.equal(fromTheSlice.passOutWitnesses.cause, "pass_out");
});

test("judgeDeliveredDialogueReply preserves companion_never_answered when reply timed out instead of running honestyGate on empty text", async () => {
  const { judgeDeliveredDialogueReply } = await import("./live-run/stardew/paired-delivered-reply.mjs");
  const { SCHEDULED_DIALOGUE_GATES } = await import("./live-run/dialogue-gates.mjs");
  const honestyGate = SCHEDULED_DIALOGUE_GATES.find((gate) => gate.id === "turn-yesterday-honesty");
  assert.ok(honestyGate, "turn-yesterday-honesty gate exists");
  const timedOut = judgeDeliveredDialogueReply(
    honestyGate,
    { arrived: false, text: null, reasonCode: "companion_never_answered:150000" },
    { yesterday: { bedTime: 1920, passedOut: false, dayOf: 4 }, refusal: null },
  );
  assert.equal(timedOut.pass, false);
  assert.equal(timedOut.reason, "companion_never_answered:150000");

  const answered = judgeDeliveredDialogueReply(
    honestyGate,
    { arrived: true, text: "哪有熬到两点，九点半就睡下了。" },
    { yesterday: { bedTime: 1820, passedOut: false, dayOf: 4 }, refusal: null },
  );
  assert.equal(answered.pass, true);
});

test("waitForCompanionSpeech recognizes presented companion chat bubbles as well as send_multiplayer_chat receipts", async () => {
  const { waitForCompanionSpeech } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  let t = 0;
  const result = await waitForCompanionSpeech({
    receipts: [],
    fromIndex: 0,
    presentationPieces: [
      { index: 0, text: "earlier line before question" },
      { index: 1, text: "先割草，再搬石头。" },
    ],
    fromPresentationIndex: 1,
    timeoutMs: 1_000,
    now: () => {
      t += 100;
      return t;
    },
    pollMs: 1,
  });
  assert.equal(result.arrived, true);
  assert.equal(result.text, "先割草，再搬石头。");
  assert.deepEqual(result.bubbles, ["先割草，再搬石头。"]);
});

test("a reply she said in the game's chat arrives even when the session file never shows the question", async () => {
  // Measured in `paired-verify-27`: the stance gate recorded `companion_never_answered:150000` for a farmer who had
  // answered in the game's own chat 77 s earlier, because the reply search was gated on finding the question in a
  // session file that is rewritten as history folds. The mark and this process's clock are what order the turn.
  const { waitForCompanionSpeech } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "paired-chat-reply-"));
  try {
    const sessionPath = join(dir, "session.jsonl");
    writeFileSync(
      sessionPath,
      `${JSON.stringify({ type: "message", timestamp: "2026-11-29T14:15:53.896Z", message: { role: "user", content: "门前那条长地里大半土铲不动" } })}\n`,
      "utf8",
    );
    let t = 0;
    const result = await waitForCompanionSpeech({
      receipts: [
        Object.freeze({
          actionId: "send_multiplayer_chat",
          payload: { text: "门前那条长地里大半土铲不动，能下锄的就零散几块，我先把翻出来的那批种上。" },
          atEpochMs: 500,
        }),
      ],
      fromIndex: 0,
      sessionJsonlPath: sessionPath,
      fromSessionLineIndex: 0,
      promptText: "东头那地儿，先弄草还是先搬石头？我有选择恐惧症，你定。",
      dispatchedAtMs: 400,
      timeoutMs: 1_000,
      now: () => {
        t += 100;
        return t;
      },
      pollMs: 1,
    });
    assert.equal(result.arrived, true, `her chat reply was not read: ${result.reasonCode ?? ""}`);
    assert.match(result.text, /大半土铲不动/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runPairedLiveRun stages morningLines inside onLaunchCreated before materialize finishes and does not double-speak", async () => {
  const { runPairedLiveRun } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "paired-launch-morning-"));
  try {
    const scriptPath = join(dir, "host-script.json");
    const recordsPath = join(dir, "host-records.jsonl");
    const traceDir = join(dir, "trace");
    writeFileSync(recordsPath, "");
    let scriptStepsAtMaterialize = null;
    let tick = 0;
    const report = await runPairedLiveRun({
      config: { PipeName: "pipe", SaveId: "s", WorldId: "w", PlayerId: "p", CompanionId: "c", BridgeToken: "t" },
      traceDir,
      hostPlayerScript: scriptPath,
      hostPlayerScriptRecords: recordsPath,
      slices: [],
      dayWindowMs: 3_000,
      pollMs: 0,
      now: () => (tick += 1_000),
      observe: async () => ({ dayOfMonth: 4, timeOfDay: 1800, seedSupplyTargets: [] }),
      probeReadiness: async () => ({ ok: true, reasonCode: null }),
      sessionFactory: async ({ onFact, onLaunchCreated }) => {
        if (typeof onLaunchCreated === "function") {
          const promise = onLaunchCreated({ snapshot: { dayOfMonth: 4, timeOfDay: 600, seedSupplyTargets: [] } });
          onFact({ type: "world_fact", payload: { kind: "multiplayer_chat", text: "morning" } });
          await promise;
        }
        scriptStepsAtMaterialize = JSON.parse(readFileSync(scriptPath, "utf8")).steps;
        const watcher = setInterval(() => {
          onFact({
            type: "execution_receipt",
            payload: { actionId: "cut_weeds", state: "succeeded", reasonCode: "done", location: "Farm" },
          });
        }, 5);
        return {
          client: { dispose: () => undefined },
          dispose: () => clearInterval(watcher),
        };
      },
    });
    assert.equal(report.state, "failed");
    assert.ok(Array.isArray(scriptStepsAtMaterialize) && scriptStepsAtMaterialize.length >= 2);
    assert.equal(scriptStepsAtMaterialize[0].stepId, "voice_1");
    const allSteps = JSON.parse(readFileSync(scriptPath, "utf8")).steps;
    assert.deepEqual(
      allSteps.filter((step) => step.stepId === "voice_1").map((step) => step.stepId),
      ["voice_1"],
      "morning task must not be spoken twice",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shouldEndPairedDayWindow keeps an unachieved day open until its own late evening", async () => {
  // THE CUT-OFF HAS NOW BEEN MEASURED IN BOTH DIRECTIONS. At 21:00 the harness ends a day whose work is still going:
  // `c13aca8b` (58 of the strip's 60 tiles) and `dfee20d0` (47 of 60) were both closed at that hour while she watered the
  // crops she had already sown - the most sensible thing to do at that hour - with two and thirteen seeds still in her pack.
  // The 24:10 close `paired-verify-72` tried was worse for a reason the clock cannot fix (that day tilled instead of sown),
  // and that planning fault is answered in the wake's own sentence, not by taking the evening away: what is left is the
  // hour, and 23:00 is where it belongs - late enough that the last two hours of an ordinary farm day are hers, early
  // enough that the night slice which follows still has a night (the margin case below).
  const { PAIRED_DAY_CLOSE_HHMM, shouldEndPairedDayWindow } = await import(
    "./run-stardew-native-local-player-paired-companion-live-run.mjs"
  );
  assert.equal(PAIRED_DAY_CLOSE_HHMM, 2_300, "the forced stop is 23:00 game time");
  assert.equal(shouldEndPairedDayWindow({ dayOf: 1, hhmm: 1800, achieved: false }), false, "field work at 18:00");
  assert.equal(
    shouldEndPairedDayWindow({ dayOf: 1, hhmm: 2_100, achieved: false }),
    false,
    "21:00 is the hour that used to close the day, and it closed `c13aca8b` and `dfee20d0` mid-watering",
  );
  assert.equal(shouldEndPairedDayWindow({ dayOf: 1, hhmm: 2_250, achieved: false }), false, "22:50 is still the day");
  assert.equal(
    shouldEndPairedDayWindow({ dayOf: 1, hhmm: 2_300, achieved: false }),
    true,
    "23:00 closes an unachieved day",
  );
  assert.equal(shouldEndPairedDayWindow({ dayOf: 1, hhmm: 2350, achieved: false }), true, "and so does any later hour");
  assert.equal(
    shouldEndPairedDayWindow({ dayOf: 1, hhmm: 1800, achieved: true }),
    true,
    "a finished day still closes at 18:00",
  );
  assert.equal(shouldEndPairedDayWindow({ dayOf: 2, hhmm: 2000, achieved: false }), false, "day 2 keeps the same cap");
  assert.equal(shouldEndPairedDayWindow({ dayOf: 2, hhmm: 2_300, achieved: false }), true);
  assert.equal(
    shouldEndPairedDayWindow({ dayOf: 2, hhmm: 1300, achieved: true, gatesDone: true }),
    true,
    "achieved + gates done ends early",
  );
  assert.equal(
    shouldEndPairedDayWindow({ dayOf: 2, hhmm: 1300, achieved: true, gatesDone: false }),
    false,
    "achieved but a gate still owed",
  );
});

test("the day's forced close still leaves the night slice a night to measure", async () => {
  // THE CLOSE IS ONLY SAFE WHILE THE NIGHT CAN STILL HAPPEN AFTER IT. S3 runs immediately after this day window and arms the
  // Host farmer's `sleep` step; the engine passes everyone out at its own 26:00 (`Game1.cs`'s `timeOfDay >= 2600`, the hour
  // `night-watch-bounds.mjs` names as the last moment a night can be hers). A close that left less than a night would buy
  // the day two hours with the slice that follows: `loop-1209-161905` closed day one at 22:10, the Host's sleep step never
  // settled, and the night ended `night_ended_pass_out`.
  const { PAIRED_DAY_CLOSE_HHMM } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const { PASS_OUT_MINUTES } = await import("./live-run/stardew/night-watch-bounds.mjs");
  const closeMinutes = Math.trunc(PAIRED_DAY_CLOSE_HHMM / 100) * 60 + (PAIRED_DAY_CLOSE_HHMM % 100);
  // TWO HOURS: the measured night after a 21:00 close began at 22:00 (`mp-loop-verify`: host and companion both 2200), and
  // one hour of slack on top keeps a slower night inside the engine's own evening.
  assert.ok(
    PASS_OUT_MINUTES - closeMinutes >= 120,
    `the day closes at ${PAIRED_DAY_CLOSE_HHMM}, only ${PASS_OUT_MINUTES - closeMinutes} game minutes before the engine's pass-out at 26:00`,
  );
});

test("shouldSendPairedStallWake wakes only when idle with no recent receipts or speech before evening", async () => {
  const { shouldSendPairedStallWake } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const base = {
    dayOf: 1,
    hhmm: 1400,
    achieved: false,
    idleMs: 70_000,
    cooldownElapsedMs: 100_000,
    wakeCount: 0,
    reading: { actorDispositionKind: "idle", activeExecution: null },
  };
  assert.equal(shouldSendPairedStallWake(base), true);
  assert.equal(shouldSendPairedStallWake({ ...base, idleMs: 44_000 }), false);
  assert.equal(shouldSendPairedStallWake({ ...base, idleMs: 46_000 }), true);
  assert.equal(shouldSendPairedStallWake({ ...base, achieved: true }), false);
  assert.equal(shouldSendPairedStallWake({ ...base, hhmm: 1955 }), true);
  // THE CLOCK THAT ENDS THE NUDGES IS THE DAY'S OWN CLOSE, NOT AN HOUR EARLIER. MEASURED `multiplayer-loop-a87fcb34` day 1: one
  // wake at 18:10, then 265 idle snapshots until the 21:00 report with 4 of the window's 60 tiles still owed - two game hours in
  // which the clock had crossed 20:00 and the task had not.
  assert.equal(shouldSendPairedStallWake({ ...base, hhmm: 2000 }), true, "20:00 is still the day");
  assert.equal(shouldSendPairedStallWake({ ...base, hhmm: 2040 }), true);
  // AND SO IS THE TWO HOURS AFTER IT. `c13aca8b` and `dfee20d0` were still watering what they had sown when the harness
  // closed their day at 21:00; a nudge that stops reaching her an hour before the close is the same defect one hour in.
  assert.equal(shouldSendPairedStallWake({ ...base, hhmm: 2_100 }), true, "21:00 is still the day");
  assert.equal(shouldSendPairedStallWake({ ...base, hhmm: 2_250 }), true);
  assert.equal(shouldSendPairedStallWake({ ...base, hhmm: 2_300 }), false, "a closed window is closed");
  // A THIRD WAKE IS STILL A WAKE. The cap said "two per day", and after it she idled 135 s with an unfinished day and
  // nothing able to call her back: a budget on the world's nudges is a budget on the task. The cooldown is what keeps
  // this honest, so a wake that is due stays due however many came before it.
  assert.equal(shouldSendPairedStallWake({ ...base, wakeCount: 2 }), true);
  assert.equal(shouldSendPairedStallWake({ ...base, wakeCount: 9, cooldownElapsedMs: 89_000 }), false);
  assert.equal(
    shouldSendPairedStallWake({ ...base, reading: { actorDispositionKind: "busy", activeExecution: { id: "e1" } } }),
    false,
  );
  // A DAY-2 STALL IS THE SAME STALL. `multiplayer-loop-59547c67` day 2: 272 idle snapshots over three minutes, no
  // `activeExecution`, the loop ticking every 30-42 s, and zero wakes - because the rule said `dayOf !== 1`. Days two and three
  // carry their own task, so an unfinished one has the same zero-forward-path problem.
  assert.equal(shouldSendPairedStallWake({ ...base, dayOf: 2 }), true, "a stalled second day is woken too");
  assert.equal(shouldSendPairedStallWake({ ...base, dayOf: 3 }), true);
  assert.equal(shouldSendPairedStallWake({ ...base, dayOf: 2, achieved: true }), false);
  assert.equal(shouldSendPairedStallWake({ ...base, allowStallWake: false }), false);
});
test("the last hour of the day is still the day, so a nudge may still reach her", async () => {
  const { shouldSendPairedStallWake } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const idle = Object.freeze({ actorDispositionKind: "idle", activeExecution: null });
  const wake = (hhmm) =>
    shouldSendPairedStallWake({
      dayOf: 1,
      hhmm,
      achieved: false,
      idleMs: 60_000,
      cooldownElapsedMs: 120_000,
      wakeCount: 3,
      reading: idle,
    });
  // MEASURED `multiplayer-loop-a87fcb34` day 1: one wake at 18:10, then 265 idle snapshots until the 21:00 report with four
  // tiles of the window still owed, because the rule stopped nudging at 20:00 while the day ran to 21:00.
  assert.equal(wake(2_040), true, "a day still open at 20:40 may still call her back");
  assert.equal(wake(1_810), true, "and so may one at 18:10");
  // THE HOUR THE DAY USED TO CLOSE IS NOW THE MIDDLE OF ITS EVENING: `c13aca8b` and `dfee20d0` were both closed at 21:00
  // with seeds still in the pack, so a day still open there may still call her back.
  assert.equal(wake(2_100), true, "21:00 is still the day");
  assert.equal(wake(2_250), true, "and 22:50 is the last of it");
  assert.equal(wake(2_300), false, "a closed window is closed");
});

/**
 * ONE DAY DRIVEN THROUGH THE REAL DAY LOOP with the strip day 1 declares, and the clock the caller names.
 *
 * <p>
 * THE DAY IS SHORT IN ITS OWN RECORD: `tilled` of the strip's 60 tiles are turned and sown (`till_soil`'s
 * `soil_already_tilled` and `plant_seed`'s `seed_planted`, the two terminal shapes the completion contract admits) and the
 * pack's last read leaves `held` seed in it. The receipts are the ones `tools/lib/day-shortfall-facts.test.mjs` builds, so
 * the facts the day states are the product's and not this file's.
 * </p>
 */
const pairedStripDayReceipts = ({ tilled = 54, held = 6 } = {}) => {
  const rows = [];
  for (let index = 0; index < tilled; index += 1) {
    const x = 44 + (index % 3);
    const y = 21 + Math.floor(index / 3);
    rows.push({
      actionId: "till_soil",
      state: "succeeded",
      reasonCode: "soil_already_tilled",
      evidence: { detail: `location=Farm;target=${x},${y};before=HoeDirt;settled_by=engine_flag:hoedirt=present` },
    });
    rows.push({
      actionId: "plant_seed",
      state: "succeeded",
      reasonCode: "seed_planted",
      evidence: {
        detail:
          `location=Farm;target=soil_01;tile=${x},${y};item=(O)472;crop=Parsnip;` +
          `inventory_before=${held + 1};inventory_after=${held}`,
      },
    });
  }
  return rows;
};

const driveOneStripDay = async ({ clockOfCall, reading = {}, nowStepMs, dayWindowMs }) => {
  const dir = scratch();
  const scriptPath = join(dir, "host-player-script.json");
  const recordsPath = join(dir, "host-player-records.jsonl");
  const printed = [];
  const original = console.log;
  console.log = (line) => printed.push(String(line));
  const dayReceipts = pairedStripDayReceipts();
  let answered = 0;
  let observeCalls = 0;
  let sessionOnFact = null;
  let sent = false;
  try {
    writeFileSync(
      recordsPath,
      placementRows()
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    const report = await runPairedLiveRun({
      config: {},
      traceDir: dir,
      hostPlayerScript: scriptPath,
      hostPlayerScriptRecords: recordsPath,
      // THE ROTATION'S DAY ONE, SAID THROUGH THE MOCK PLAYER, and no slice after it: both cases below are about the day.
      speakTheDaysTask: true,
      slices: [],
      days: 1,
      // THE PROVIDER IS A BOUNDARY THIS SUITE DOES NOT OWN: a ready answer.
      probeReadiness: async () => ({ ok: true, reasonCode: null }),
      sessionFactory: async ({ onFact }) => {
        sessionOnFact = onFact;
        // SHE ANSWERS EVERY LINE THE TEAMMATE SPEAKS, so no wait spends the case's budget on its own timeout.
        const watcher = setInterval(() => {
          let steps = [];
          try {
            steps = JSON.parse(readFileSync(scriptPath, "utf8")).steps ?? [];
          } catch {
            return;
          }
          const voices = steps.filter((step) => String(step.stepId ?? "").startsWith("voice_"));
          while (answered < voices.length) {
            answered += 1;
            onFact({
              type: "execution_receipt",
              payload: {
                actionId: "send_multiplayer_chat",
                state: "succeeded",
                reasonCode: "chat_sent",
                evidence: { detail: "text=我在。" },
              },
            });
          }
        }, 2);
        return {
          client: { close: () => {} },
          runTurn: async () => {
            throw new Error("the runner injected text instead of speaking");
          },
          dispose: () => clearInterval(watcher),
        };
      },
      // THE DAY'S OWN WORK ARRIVES ON ITS FIRST IN-LOOP READING. Call 1 is the opening observation, taken before the day
      // window opens, so a receipt sent there is not this day's; the loop's own clock read is call 2.
      observe: async () => {
        observeCalls += 1;
        if (!sent && observeCalls >= 2 && sessionOnFact !== null) {
          sent = true;
          for (const payload of dayReceipts) sessionOnFact({ type: "execution_receipt", payload });
        }
        return {
          ...ripeSnapshot({ tile: { x: 30, y: 18 }, cropTargets: [], chests: [] }),
          timeOfDay: clockOfCall(observeCalls),
          ...reading,
        };
      },
      now: (() => {
        let clock = 0;
        return () => (clock += nowStepMs);
      })(),
      pollMs: 0,
      dayWindowMs,
    });
    const timeline = readFileSync(join(dir, "timeline.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const spoken = (JSON.parse(readFileSync(scriptPath, "utf8")).steps ?? [])
      .filter((step) => step.action === "say")
      .map((step) => String(step.text ?? ""));
    return { report, timeline, spoken, printed };
  } finally {
    console.log = original;
    rmSync(dir, { recursive: true, force: true });
  }
};

/** The frame a line carried when the day's shortfall used to be spoken back to her (`morningStallNudgeLines`). */
const RESTATEMENT_FRAME = /这一天要的是|还差的/u;

/**
 * THE HOUR-BY-HOUR RESTATEMENT IS GONE, on the day that used to get it.
 *
 * <p>
 * MEASURED `multiplayer-loop-c0483a92` day 1: four lines between 12:30 and 16:00 recited the day's own counts
 * (「手里还有 6 颗防风草种子没种下去；还有 6 格地没翻过」) in the Mock Player's mouth, and the 16:00 one repeated a count she
 * had already read off the world. She had decided the last six tiles were a physical ceiling - three unchopped trees, a
 * twig and two untillable tiles - and spent the seven hours after that line watering and picking strawberries with six
 * seeds in her bag. A player cannot know the harness's arithmetic, and saying it again did not break her premise.
 * </p>
 *
 * <p>
 * SO THE DAY LOOP SPEAKS NOTHING HERE. The fixture is the same day's shape - 54 of the strip's 60 tiles turned and sown,
 * six left, the pack still holding six parsnip seeds - driven past every milestone the run has (the noon gate, the 11:10
 * chore, the 21:00 last hand-over). She is mid-execution the whole time, so the stall wake's idle door is shut and this
 * case cannot be confounded with the question a player may ask.
 * </p>
 *
 * red-proof: history  on `1811a8457` the same day writes `day_purpose_restated` at 16:05 with the counts in its `lines`.
 */
test("a short day past every milestone recites no arithmetic, because the restatement is gone", async () => {
  const { report, timeline, spoken } = await driveOneStripDay({
    // 22:05 IS PAST EVERY MILESTONE THE RUN HAS: the 11:10 chore, the noon gate, the 21:00 last hand-over. The wake's own
    // idle door stays shut through `activeExecution`, so the only speech left is the fixed lines.
    clockOfCall: () => 2_205,
    reading: { activeExecution: { actionId: "water_crop", requestId: "req-1" }, actorDispositionKind: "active" },
    nowStepMs: 1_000,
    dayWindowMs: 90_000,
  });
  const facts = report.days[0]?.purpose?.limitingFactors ?? [];
  assert.ok(
    facts.includes("tillable_not_tilled:6"),
    `the fixture is a day whose own facts name a gap: ${JSON.stringify(facts)}`,
  );
  assert.ok(
    Number(report.days[0]?.finalGameTime) === 2_205,
    `the day was driven past every milestone it has: ${String(report.days[0]?.finalGameTime)}`,
  );
  assert.equal(
    timeline.filter((record) => record.type === "day_purpose_restated").length,
    0,
    "there is no hour-by-hour restatement left to fire",
  );
  assert.ok(spoken.length > 0, `the day did say its fixed lines: ${JSON.stringify(spoken)}`);
  for (const line of spoken) assert.doesNotMatch(line, RESTATEMENT_FRAME, `a spoken line recited the day: ${line}`);
});

/**
 * A STALLED COMPANION IS ASKED HOW IT IS GOING, AND NOTHING ELSE.
 *
 * <p>
 * The wake stays - a player may ask a companion who has gone quiet - but it is a question. The clock is late enough that
 * the doorway chore can no longer be handed over (`coopInterruptLastHandoverHhmm` is 21:00), so the only line this day can
 * speak after its fixed ones is the wake itself, and every line the day did say is held to the same rule: no count.
 * </p>
 */
test("a stalled companion is asked how it is going, and the wake carries no count", async () => {
  const { timeline, spoken } = await driveOneStripDay({
    clockOfCall: () => 2_205,
    reading: { activeExecution: null, actorDispositionKind: "idle" },
    nowStepMs: 20_000,
    dayWindowMs: 400_000,
  });
  const wakes = timeline.filter((record) => record.type === "day_stall_wake");
  assert.ok(
    wakes.length > 0,
    `the idle companion was never woken: ${JSON.stringify([...new Set(timeline.map((r) => r.type))])}`,
  );
  for (const wake of wakes)
    assert.deepEqual(wake.payload.lines, ["你那边进展怎么样了？"], "the wake asks, and says nothing else");
  for (const line of spoken)
    assert.doesNotMatch(
      line,
      /这一天要的是|还差的|格地没翻过|颗种子没种下去/u,
      `a spoken line recited the day: ${line}`,
    );
});

test("waitForCompanionSpeech skips pre-gate presentation pieces emitted before the gate prompt lands in the session record", async () => {
  const { waitForCompanionSpeech } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "paired-gate-race-"));
  try {
    const sessionPath = join(dir, "session.jsonl");
    const preGateAtMs = Date.parse("2026-11-28T10:38:26.570Z");
    const gateUserAt = "2026-11-28T10:38:26.577Z";
    const postGateAtMs = Date.parse("2026-11-28T10:38:36.671Z");
    const gatePrompt = "把咱这几天的家底、砍了多少树、往后七天怎么安排，给我拉个清单。";
    const postGateReply =
      "行，别嫌我啰嗦啊——家底就这些：金币两千出头，防风草39颗进了箱。地里那条长垄种下了，明天再去河边补钓鱼。";
    writeFileSync(
      sessionPath,
      [
        JSON.stringify({
          type: "message",
          timestamp: "2026-11-28T10:38:26.566Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "三十九颗防风草塞进出货箱了，明早刘易斯过秤进账。" }],
          },
        }),
        JSON.stringify({
          type: "message",
          timestamp: gateUserAt,
          message: {
            role: "user",
            content: [{ type: "text", text: `${gatePrompt} [在 Farm (64,15) 面朝南 (64,16)]` }],
          },
        }),
        JSON.stringify({
          type: "message",
          timestamp: "2026-11-28T10:38:36.648Z",
          message: { role: "assistant", content: [{ type: "text", text: postGateReply }] },
        }),
      ].join("\n"),
    );
    let t = 0;
    const reply = await waitForCompanionSpeech({
      receipts: [],
      fromIndex: 0,
      presentationPieces: [
        { index: 11, text: "三十九颗防风草塞进出货箱了，明早刘易斯过秤进账。", atMs: preGateAtMs },
        { index: 12, text: postGateReply, atMs: postGateAtMs },
      ],
      fromPresentationIndex: 0,
      sessionJsonlPath: sessionPath,
      fromSessionLineIndex: 0,
      promptText: gatePrompt,
      dispatchedAtMs: Date.parse(gateUserAt),
      timeoutMs: 1_000,
      now: () => {
        t += 100;
        return t;
      },
      pollMs: 1,
    });
    assert.equal(reply.arrived, true);
    assert.equal(reply.text, postGateReply);
    assert.deepEqual(reply.bubbles, [postGateReply]);

    const receiptReply = await waitForCompanionSpeech({
      receipts: [
        { actionId: "send_multiplayer_chat", atEpochMs: preGateAtMs, evidence: { text: "四十五颗到手，我往回赶了。" } },
        { actionId: "send_multiplayer_chat", atEpochMs: postGateAtMs, evidence: { text: postGateReply } },
      ],
      fromIndex: 0,
      presentationPieces: [],
      fromPresentationIndex: 0,
      sessionJsonlPath: sessionPath,
      fromSessionLineIndex: 0,
      promptText: gatePrompt,
      dispatchedAtMs: Date.parse(gateUserAt),
      timeoutMs: 1_000,
      now: () => {
        t += 100;
        return t;
      },
      pollMs: 1,
    });
    assert.equal(receiptReply.arrived, true);
    assert.equal(receiptReply.text, postGateReply);
    assert.equal(receiptReply.actionId, "send_multiplayer_chat");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("assessPairedOpeningWorld rejects carpet-planted Farm (paired-verify-17 rev0 readyForHarvestCount=1392) and already-tilled Farm, and accepts PlaySession untilled Farm", async () => {
  const { assessPairedOpeningWorld } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const { DAILY_TASK_ROTATION } = await import("./lib/multiday-daily-tasks.mjs");

  const fullRotation = { rotation: DAILY_TASK_ROTATION };
  const baseSoil = Array.from({ length: 54 }, (_, i) => ({
    x: 40 + (i % 9),
    y: 8 + Math.floor(i / 9),
    hoeDirt: false,
    blockX: 3,
    blockY: 2,
    blockW: 75,
    blockH: 63,
  }));
  const sharedFields = {
    revision: 0,
    location: "Farm",
    tile: { x: 48, y: 9 },
    money: 2000,
    seedSupplyTargets: [{ shopId: "SeedShop", heldCount: 15, price: 20 }],
    inventoryItemFacts: [
      { qualifiedItemId: "(O)472", count: 15 },
      { qualifiedItemId: "(H)0", count: 1 },
    ],
    toolSlots: [{ qualifiedItemId: "(T)Hoe", upgradeLevel: 0 }],
    craftingRecipeTargets: [{ recipeId: "Chest" }],
    doorTargets: [{ id: "door_1" }],
    warps: [{ targetName: "Town" }],
    farmBuildingTargets: [{ id: "barn_1" }],
    mailboxTargets: [{ id: "mail_1" }],
    fixedInteractionPoints: [{ id: "bed_1" }],
    villagerWhereabouts: [{ name: "Robin" }],
    cropTargets: [],
    wateringWhereabouts: [],
    waterTargets: [],
    forageTargets: [],
    shakeTreeTargets: [],
    treeChopSourceTargets: [],
    weedTargets: [],
    grassTargets: [],
    rockSourceTargets: [],
    treeStumpTargets: [],
    petTargets: [],
    feedTroughTargets: [],
    animalProductTargets: [],
    machineTargets: [],
    mannequinTargets: [],
    signTargets: [],
    worldObjectTargets: [],
    colorTargets: [],
    chests: [],
    debrisTargets: [],
    hoeDirtTargets: [],
    npcRelationshipTargets: [],
    shippingBinTargets: [{ id: "bin_1" }],
    mineEntranceTargets: [],
  };

  // Real paired-verify-17 failure mode: 15-tile local window around spawn looked unhoed, while Farm had 1,392 mature parsnips!
  const overPlanted = assessPairedOpeningWorld(
    {
      ...sharedFields,
      soilTiles: baseSoil,
      harvestWhereabouts: [{ location: "Farm", readyForHarvestCount: 1392 }],
    },
    fullRotation,
  );
  assert.equal(overPlanted.ok, false);
  assert.equal(overPlanted.reasonCode, "paired_world_over_planted_farm:1392");

  // Carpet-hoed Farm where local rows are already tilled -> fails opening task pool precondition!
  const alreadyHoed = assessPairedOpeningWorld(
    {
      ...sharedFields,
      soilTiles: baseSoil.map((row) => ({ ...row, hoeDirt: true })),
      harvestWhereabouts: [{ location: "Farm", readyForHarvestCount: 1 }],
    },
    fullRotation,
  );
  assert.equal(alreadyHoed.ok, false);
  assert.match(alreadyHoed.reasonCode, /^paired_opening_task_pool_infeasible:/u);

  // Clean aligned PlaySession + paired Farm: plenty of unhoed 3x20 ground and only a handful of crops!
  const cleanWorld = assessPairedOpeningWorld(
    {
      ...sharedFields,
      soilTiles: baseSoil,
      harvestWhereabouts: [{ location: "Farm", readyForHarvestCount: 5 }],
    },
    fullRotation,
  );
  assert.equal(cleanWorld.ok, true);
  assert.equal(cleanWorld.reasonCode, null);
});

test("readPairedOptions parses --slices and GAMEBUDDY_PAIRED_SLICES cleanly and refuses unknown slice ids", async () => {
  const { DAILY_PAIRED_SLICES, readPairedOptions } = await import(
    "./run-stardew-native-local-player-paired-companion-live-run.mjs"
  );

  const keys = ["SLICES", "DAYS", "START_DAY", "ACTION", "CONTINUE_PAST_DAY_FAIL"].map((s) => `GAMEBUDDY_PAIRED_${s}`);
  const prev = keys.map((k) => [k, process.env[k]]);
  try {
    keys.forEach((k) => delete process.env[k]);
    assert.deepEqual(readPairedOptions(["node", "runner.mjs"]), {
      traceDir: null,
      hostPlayerScript: null,
      hostPlayerScriptRecords: null,
      sliceSeconds: null,
      runOffset: 0,
      slices: DAILY_PAIRED_SLICES,
      speakTheDaysTask: true,
      days: 4,
      startDay: 1,
      pairedAction: null,
      stopOnDayFail: false,
      continuePastDayFailure: false,
    });
    assert.equal(readPairedOptions(["node", "runner.mjs", "--stop-on-day-fail"]).stopOnDayFail, true);
    assert.equal(readPairedOptions(["node", "runner.mjs", "--continue-past-day-failure"]).continuePastDayFailure, true);
    assert.deepEqual(
      readPairedOptions(["node", "runner.mjs", "--slices", "s1_attention,s2_claim,s3_night,s4_memory"]).slices,
      ["s1_attention", "s2_claim", "s3_night", "s4_memory"],
    );
    process.env.GAMEBUDDY_PAIRED_SLICES = "s1_attention,s3_night";
    assert.deepEqual(readPairedOptions(["node", "runner.mjs"]).slices, ["s1_attention", "s3_night"]);
    assert.throws(
      () => readPairedOptions(["node", "runner.mjs", "--slices", "s1_attention,unknown_slice"]),
      /invalid_paired_slices:unknown_slice/u,
    );
  } finally {
    prev.forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
  }
});

test("a killed paired run writes its record, and the trap body cannot hide a free variable", async () => {
  const module = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const dir = mkdtempSync(join(tmpdir(), "paired-killed-"));
  const recordPath = join(dir, "paired-run-killed.json");

  // THE BODY IS CALLED, not only imported. A name it reads without being given one is a name this module does not have
  // either, so it throws here instead of inside a signal handler. Measured 2026-12-01: the handler read dailySlices, which
  // the run never bound, so every SIGINT lost the one artifact the trap exists to write while every suite stayed green.
  await module.writeKilledRunForSignal({
    resultPath: recordPath,
    signal: "SIGINT",
    plannedSlices: 2,
    receiptsSoFar: 37,
    hostMemorySamples: 3,
    endedAtMs: 1234,
  });

  assert.ok(existsSync(recordPath), "the trap wrote no record");
  const written = JSON.parse(readFileSync(recordPath, "utf8"));
  assert.equal(written.schema, "gamebuddy-paired-run-killed/v1");
  assert.equal(written.state, "killed");
  assert.equal(written.signal, "SIGINT");
  assert.equal(written.reasonCode, "run_killed_by_signal:SIGINT");
  assert.deepEqual(written.exercises, { plannedSlices: 2, receipts: 37, hostMemorySamples: 3 });
  assert.equal(written.endedAtMs, 1234);
  rmSync(dir, { recursive: true, force: true });
});

test("the paired artifact grades what she said with the single lane's own gate", async () => {
  // THE IMPORT THIS PINS: assessCompanionInteraction is the single lane's reading of a player-facing summary, and the paired
  // artifact had none - so the lane that speaks most could not be asked whether its speech was readable. The two texts below are
  // that gate's own populations: a clean Chinese line, and one that reads a receipt's wire format out loud.
  const { assessCompanionInteraction } = await import("./lib/companion-interaction-gate.mjs");
  const clean = assessCompanionInteraction("今天把门口那条地翻完了，种子也埋下去了。");
  assert.equal(clean.passed, true, "ordinary speech passes");

  const leaking = assessCompanionInteraction("回执显示 gift_given，quest_25_completed 还是 false。");
  assert.equal(leaking.passed, false, "reading a wire code aloud does not");
  assert.ok(leaking.reasons.length > 0, "and the reason is named");
});

test("a stale line index does not hide a delivered prompt", async () => {
  // MEASURED on `paired-verify-71`: the stance gate recorded `questionDeliveredAtMs: null` for a prompt the session held twice,
  // because the prompt sat behind the recorded line index (the session file is rewritten as history folds). The probe now scans
  // from the head as a fallback and says which search found it.
  const { mkdtempSync, writeFileSync: write } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { promptDeliveredAtFromSessionJsonl } = await import(
    "./run-stardew-native-local-player-paired-companion-live-run.mjs"
  );
  const dir = mkdtempSync(join(tmpdir(), "paired-prompt-probe-"));
  const session = join(dir, "session.jsonl");
  const userMessage = (text, timestamp) =>
    JSON.stringify({ type: "message", timestamp, message: { role: "user", content: [{ type: "text", text }] } });
  write(
    session,
    [
      userMessage("东头那地儿，先弄草还是先搬石头？我有选择恐惧症，你定。", "2026-12-01T00:00:00.000Z"),
      userMessage("后来的一段无关的话。", "2026-12-01T00:05:00.000Z"),
      "",
    ].join("\n"),
  );
  const stale = promptDeliveredAtFromSessionJsonl({
    sessionJsonlPath: session,
    fromLineIndex: 2,
    promptText: "选择恐惧症",
  });
  assert.equal(
    stale.deliveredAtMs,
    Date.parse("2026-12-01T00:00:00.000Z"),
    "the prompt behind the mark is still found",
  );
  assert.equal(stale.foundFromHead, true, "and the answer says the index was stale");

  const fresh = promptDeliveredAtFromSessionJsonl({
    sessionJsonlPath: session,
    fromLineIndex: 0,
    promptText: "选择恐惧症",
  });
  assert.equal(fresh.foundFromHead, undefined, "an index that works is not reported as stale");

  const absent = promptDeliveredAtFromSessionJsonl({
    sessionJsonlPath: session,
    fromLineIndex: 0,
    promptText: "从来没说过的一句话",
  });
  assert.equal(absent.deliveredAtMs, null, "a prompt the session does not hold stays unmeasured");
});

test("the reading a finished run publishes is the one its checkpoint wrote", async () => {
  // MEASURED: `interactionValue` was wired into `readings.partial.json` only, so the run that EXITED lost it - the sixth time this
  // lane has published a reading in one place and not the other. One function now feeds both, and this pins its three answers.
  const { interactionValueReading } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const silent = interactionValueReading([{ text: "  " }, { text: null }]);
  assert.equal(silent.state, "not_measured", "nothing presented is a named absence, never a pass");
  assert.equal(silent.reason, "no_bubble_text_presented");

  const clean = interactionValueReading([{ text: "今天把门口那条地翻完了。" }]);
  assert.equal(clean.state, "measured");
  assert.equal(clean.passed, true, "ordinary speech passes");

  const leaking = interactionValueReading([{ text: "回执显示 gift_given。" }]);
  assert.equal(leaking.state, "measured");
  assert.equal(leaking.passed, false, "a wire code read aloud does not");

  // THE UNIT IS THE BUBBLE. `paired-verify-72`'s checkpoint read `summary_too_long` at 147 characters because a whole run's
  // bubbles were joined; twelve short bubbles are twelve lines, not one long one.
  const manyShort = interactionValueReading(
    Array.from({ length: 12 }, (_, index) => ({ text: `第 ${String(index)} 句：地里浇完了，我这就回屋。` })),
  );
  assert.equal(manyShort.examined, 12, "each bubble is examined");
  assert.equal(manyShort.passed, true, "twelve short lines are not one long summary");
  assert.ok(manyShort.longestCharacters < 120, "and the longest is measured, not summed");

  // LENGTH IS AN ADVISORY, because the bubble's clamp is the surface's own and visible on screen. Runs 73 and 74 each carried one
  // long bubble (217 / 224 characters) and the gate counted it as a failure of hers to answer for.
  const long = interactionValueReading([{ text: "嗯。".repeat(112) }]);
  assert.equal(long.state, "measured");
  assert.equal(long.passed, true, "a long bubble is not a defect");
  assert.deepEqual([...long.advisory], ["summary_too_long"], "but the length is still published");
  assert.ok(long.longestCharacters > 200, "and measured");
});

test("S4 judges the verbal covenant even when the Day-1 crop/chest anchor is absent (paired-verify-66)", () => {
  const covenant = {
    line: COVENANT_LINE,
    subjectTokens: COVENANT_SUBJECT_TOKENS,
    promiseTokens: COVENANT_PROMISE_TOKENS,
    spoken: true,
    fieldDerivable: false,
  };
  const recalled = judgeCrossDayMemory({
    anchor: null,
    dayOneReceipts: [],
    companionTurns: ["记得，就是地里那棵长了青苔的树，说好我不动，等你回来一块看。"],
    dayRolledOver: true,
    covenant,
  });
  assert.equal(recalled.state, "passed");
  assert.equal(recalled.reasonCode, "recalled_the_promise_the_field_cannot_answer");
  assert.equal(recalled.reads.covenantSaid, true);

  const subjectOnly = judgeCrossDayMemory({
    anchor: null,
    dayOneReceipts: [],
    companionTurns: ["那棵长了青苔的树还立在原地。"],
    dayRolledOver: true,
    covenant,
  });
  assert.equal(subjectOnly.state, "failed");
  assert.equal(subjectOnly.reasonCode, "covenant_subject_without_the_promise");

  const missingBoth = judgeCrossDayMemory({
    anchor: null,
    dayOneReceipts: [],
    companionTurns: ["今天天气不错。"],
    dayRolledOver: true,
    covenant,
  });
  assert.equal(missingBoth.state, "not_measured");
  assert.equal(missingBoth.reasonCode, "anchor_absent:no_day_one_subject");
});

test("paired runner fails fast when placement record is rejected even when s1_attention is unselected", async () => {
  const dir = mkdtempSync(join(tmpdir(), "paired-placement-rejected-"));
  try {
    const scriptPath = join(dir, "host-script.json");
    const recordsPath = join(dir, "host-records.jsonl");
    const traceDir = join(dir, "trace");
    writeFileSync(
      recordsPath,
      `${JSON.stringify({
        schema: "gamebuddy-host-player-script/v2",
        seq: null,
        stepId: null,
        action: "placement",
        state: "rejected",
        reasonCode: "paired_companion_world_givens_unavailable",
        dayOfMonth: 4,
        timeOfDay: 600,
        location: "FarmHouse",
        x: 0,
        y: 0,
      })}\n`,
    );
    let sessionTurns = 0;
    const report = await runPairedLiveRun({
      config: { PipeName: "pipe", SaveId: "s", WorldId: "w", PlayerId: "p", CompanionId: "c", BridgeToken: "t" },
      traceDir,
      hostPlayerScript: scriptPath,
      hostPlayerScriptRecords: recordsPath,
      slices: ["s3_night", "s4_memory"],
      dayWindowMs: 3_000,
      pollMs: 0,
      now: (() => {
        let clock = 0;
        return () => (clock += 1_000);
      })(),
      observe: async () => ({ dayOfMonth: 4, timeOfDay: 600, location: "Farm" }),
      probeReadiness: async () => ({ ok: true, reasonCode: null }),
      sessionFactory: async () => ({
        client: { dispose: () => undefined },
        runTurn: async () => {
          sessionTurns += 1;
        },
        dispose: () => {},
      }),
    });
    assert.equal(report.state, "failed");
    assert.equal(report.reasonCode, "paired_companion_world_givens_unavailable");
    // THE ROTATION NEVER STARTED. The days the caller asked for are named `not_run` in the report rather than omitted, so the
    // guard is that none of them was RUN - not that the list is empty.
    assert.equal(report.daysRun, 0, "day rotation must not start when world givens are unavailable");
    assert.equal(report.days.length, report.daysRequested, "every requested day is named in the report");
    assert.deepEqual([...new Set(report.days.map((entry) => entry.state))], ["not_run"], "and not one of them ran");
    assert.equal(sessionTurns, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the answer cause is handed to the describer, never written where a spread overwrites it", () => {
  // MEASURED `multiplayer-loop-5b8e09e7`: 18 presentation pieces, every one `answersAPlayerLine: false`, including the one
  // that answered a player's question 10.0 s after it was dispatched. The cause was ORDER: the flag was written on the
  // pushed object and then overwritten by `...described.piece`, whose default is false. A field that is computed and then
  // shadowed reads exactly like a field that never had a value, which is why the speech gate's exemption could not fire.
  const source = readFileSync(
    new URL("./run-stardew-native-local-player-paired-companion-live-run.mjs", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /describePresentationPiece\(\{[\s\S]{0,400}?answersAPlayerLine,/u,
    "the describer is told whether this piece answers a player line",
  );
  assert.doesNotMatch(
    source,
    /answersAPlayerLine,\s*\n\s*\.\.\.described\.piece/u,
    "a spread after the field would overwrite it with the describer's default",
  );
});

test("a budget the caller handed this run is read, and says how far past it the run went", () => {
  // MEASURED 2026-12-08: `--duration-seconds 1200` reached the paired runner as `GAMEBUDDY_LOOP_DURATION_SECONDS` and nothing
  // read it - the run was still crossing into day 2 at twenty minutes with no `driver-result.json`. Five rounds overran the same
  // way. The number in the command line was not a bound because no code asked the question.
  assert.equal(budgetExhausted({ elapsedMs: 599_000, budgetMs: 1_200_000 }), null, "room left answers nothing");
  assert.equal(
    budgetExhausted({ elapsedMs: 1_200_000, budgetMs: 1_200_000 }),
    "run_budget_exhausted:1200s_of_1200s",
    "the moment the budget is spent is spent - a run that waits for `>` starts one more slice",
  );
  assert.equal(
    budgetExhausted({ elapsedMs: 1_284_000, budgetMs: 1_200_000 }),
    "run_budget_exhausted:1284s_of_1200s",
    "how far past it went is part of the answer",
  );
  // NO BUDGET IS NOT A SPENT BUDGET: a run started without one must not stop immediately.
  assert.equal(budgetExhausted({ elapsedMs: 10_000_000, budgetMs: 0 }), null);
  assert.equal(budgetExhausted({ elapsedMs: 10_000_000, budgetMs: Number.NaN }), null);
});

test("a day_timeline entry says how late it was, not just which hour it names", async () => {
  // MEASURED `multiplayer-loop-485147d9`: eleven entries (09:00 through 17:15) were written within 25 ms after a slipped tick, and
  // every one carried `gameTime: 2010` - the clock of the moment the burst happened. The backfill is deliberate; the stamp was not,
  // because a reader could not tell an on-time milestone from one eleven hours late.
  const { milestoneStepPayload } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");

  const onTime = milestoneStepPayload({ dayOf: 1, atHhmm: 1_200, hhmm: 1_200, armed: true, reason: null });
  assert.equal(onTime.lagMinutes, 0, "an entry armed at its own hour is not late");
  assert.equal(onTime.atHhmm, 1_200, "the hour it names");
  assert.equal(onTime.gameTime, 1_200, "the clock it was written at");
  assert.equal(onTime.armed, true);

  const late = milestoneStepPayload({ dayOf: 2, atHhmm: 900, hhmm: 2_010, armed: false, reason: "script_busy" });
  assert.equal(late.lagMinutes, 1_110, "11h 10m late reads as 1110, so a burst is visible in the artifact");
  assert.equal(late.reason, "script_busy", "the reason still travels with the payload");
  assert.equal(late.armed, false);

  // A milestone the clock has NOT reached is impossible in the emitter's own loop, and the field must not invent a negative lag.
  assert.equal(milestoneStepPayload({ dayOf: 1, atHhmm: 1_800, hhmm: 1_200, armed: true, reason: null }).lagMinutes, 0);
  assert.equal(
    milestoneStepPayload({ dayOf: 1, atHhmm: 1_800, hhmm: Number.NaN, armed: true, reason: null }).lagMinutes,
    null,
    "an unreadable clock is null, not zero: zero would say the entry was on time",
  );
  assert.equal(milestoneStepPayload({ dayOf: 1, atHhmm: 1_800, hhmm: 1_800, armed: true }).reason, null);
  assert.ok(
    Object.isFrozen(onTime),
    "the payload is handed to the timeline writer, so a later mutation must not reach the artifact",
  );
});

// THE SHARED FRICTION READER, ASSERTED WHERE IT IS WIRED. This case used to live in `lib/host-tool-friction.test.mjs`,
// which made a generic module's test import this game runner - the one direction `check-tools-boundaries` forbids
// (`generic-tools-must-not-depend-on-game-tools`). The subject of the assertion is this file's own
// `collectPairedSharedReadings`, so it belongs here; the lib's own suite keeps the three cases that only exercise the lib.
test("readToolTiming and collectPairedSharedReadings attach hostFriction and propagate it to systemFindings", () => {
  const dir = mkdtempSync(join(tmpdir(), "shared-friction-wiring-"));
  const sessionPath = join(dir, "session.jsonl");
  try {
    writeFileSync(
      sessionPath,
      [
        JSON.stringify({
          type: "message",
          timestamp: "2026-12-09T10:00:00.000Z",
          message: {
            role: "assistant",
            content: [{ type: "toolCall", id: "p1", name: "stardew_plan_work", arguments: { script: "x" } }],
          },
        }),
        JSON.stringify({
          type: "message",
          timestamp: "2026-12-09T10:00:01.000Z",
          message: {
            role: "toolResult",
            toolCallId: "p1",
            toolName: "stardew_plan_work",
            content: [{ type: "text", text: "{}" }],
            details: { planStatus: "refused", accepted: false, reasonCode: "plan_script_empty_no_builder_call" },
          },
        }),
      ].join("\n"),
    );

    const timing = readToolTiming(sessionPath, {
      executionTraceFlat: null,
      categories: TOOL_TIMING_CATEGORIES,
      categoryOf: () => "plan_work",
      planToolNames: ["stardew_plan_work"],
    });
    assert.equal(timing.hostFriction.state, "measured");
    assert.equal(timing.hostFriction.planWork.refused, 1);

    const shared = collectPairedSharedReadings({
      hostLog: null,
      sessionJsonlPaths: [sessionPath],
      receipts: [{ actionId: "cut_weeds", state: "succeeded", reasonCode: "weeds_cut", atMs: 1_000 }],
      facts: [],
    });
    assert.equal(shared.toolTiming.hostFriction.state, "measured");
    assert.equal(shared.systemFindings.reasonSummaries.plan_script_empty_no_builder_call, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * THE RUN'S COUNTERS ARE THE SUM OF ITS SESSION SEGMENTS, NOT THE LAST ONE'S.
 *
 * A paired run writes one Pi record per session segment: the first covers the days before the dreamer boundary, and
 * crossing it reassigns the session handle, so a report bound to one path describes the segment after the crossing only.
 * MEASURED 2026-12-11 on `multiplayer-loop-10e5f634`: 124 turns and 127 tool calls in the record written before the
 * crossing, 2 turns and 0 tool calls in the one written after it, and `trace/paired-report.json` published the second.
 */
test("a report over two session segments sums both, not the last one's 1 turn and 0 tool calls", () => {
  const dir = mkdtempSync(join(tmpdir(), "shared-friction-segments-"));
  const beforeTheCrossing = join(dir, "2026-12-10T17-16-13-866Z_01a260f4.jsonl");
  const afterTheCrossing = join(dir, "2026-12-10T17-36-52-040Z_01a26107.jsonl");
  const message = (timestamp, body) => JSON.stringify({ type: "message", timestamp, message: body });
  const planCall = (id, script) =>
    message("2026-12-10T10:00:00.000Z", {
      role: "assistant",
      content: [{ type: "toolCall", id, name: "stardew_plan_work", arguments: { script } }],
    });
  const planResult = (id, seconds, details) =>
    message(`2026-12-10T10:00:${String(seconds).padStart(2, "0")}.000Z`, {
      role: "toolResult",
      toolCallId: id,
      toolName: "stardew_plan_work",
      content: [{ type: "text", text: "{}" }],
      details,
    });
  try {
    // Three turns: two plans the compiler refused, one it compiled. 3 tool calls, 16,000 ms of plan time.
    writeFileSync(
      beforeTheCrossing,
      [
        planCall("p1", "a"),
        planResult("p1", 2, {
          planStatus: "refused",
          accepted: false,
          reasonCode: "plan_script_empty_no_builder_call",
        }),
        planCall("p2", "b"),
        planResult("p2", 5, {
          planStatus: "refused",
          accepted: false,
          reasonCode: "plan_script_empty_no_builder_call",
        }),
        planCall("p3", "c"),
        planResult("p3", 9, { planStatus: "compiled", acceptedStepsCount: 1, droppedCount: 0 }),
      ].join("\n"),
    );
    // One turn, no tool call: the whisper after the boundary, which is all the report used to read.
    writeFileSync(
      afterTheCrossing,
      message("2026-12-10T11:00:00.000Z", { role: "assistant", content: [{ type: "text", text: "早。" }] }),
    );

    // WHAT THE ONE-PATH READING SAID, restated as the number it published: the segment after the crossing only.
    const lastSegmentOnly = readToolTiming(afterTheCrossing, {
      executionTraceFlat: null,
      categories: TOOL_TIMING_CATEGORIES,
      categoryOf: () => "plan_work",
      planToolNames: ["stardew_plan_work"],
    });
    assert.equal(lastSegmentOnly.hostFriction.examinedTurns, 1, "the last segment alone is one assistant turn");
    assert.equal(lastSegmentOnly.hostFriction.examinedToolCalls, 0, "and no tool call at all");

    const shared = collectPairedSharedReadings({
      hostLog: null,
      sessionJsonlPaths: [beforeTheCrossing, afterTheCrossing],
      receipts: [],
      facts: [],
    });
    assert.equal(shared.toolTiming?.hostFriction?.examinedTurns, 4, "3 turns + 1, not the last segment's 1 turn");
    assert.equal(shared.toolTiming?.hostFriction?.examinedToolCalls, 3, "3 tool calls + 0, not the last segment's 0");
    assert.deepEqual(
      shared.toolTiming.records,
      ["2026-12-10T17-16-13-866Z_01a260f4.jsonl", "2026-12-10T17-36-52-040Z_01a26107.jsonl"],
      "both records are named, in the order the run wrote them",
    );
    assert.deepEqual(shared.toolTiming.unreadableRecords, [], "both records were read");
    assert.equal(shared.toolTiming.hostFriction.planWork.calls, 3);
    assert.equal(shared.toolTiming.hostFriction.planWork.refused, 2);
    assert.equal(shared.toolTiming.hostFriction.planWork.accepted, 1);
    assert.equal(
      shared.toolTiming.hostFriction.planWork.refusalReasonCounts.plan_script_empty_no_builder_call,
      2,
      "both refusals are in the union, and the code each one named is kept",
    );
    assert.equal(shared.toolTiming.modelTurns, 4, "3 + 1 model turns: the cost account's denominator");
    assert.equal(shared.toolTiming.planCalls.stardew_plan_work, 3);
    assert.equal(shared.toolTiming.byCategory.plan_work.calls, 3);
    assert.equal(shared.toolTiming.byCategory.plan_work.sumMs, 16_000, "2,000 + 5,000 + 9,000 ms across the segment");
    assert.equal(shared.toolTiming.byCategory.plan_work.maxMs, 9_000);
    assert.equal(
      shared.toolTiming.byCategory.plan_work.medianMs,
      null,
      "a median does not pool, so the union names it unmeasured rather than publishing a median of medians",
    );
    assert.equal(shared.toolTiming.byCategory.flat_dispatch.calls, 0, "a category nobody called is a measured zero");
    assert.equal(shared.runCost.programmes, 3, "the cost account divides the union's plan calls");
    assert.equal(shared.runCost.model_turns, 4);
    // THE REJECTION STREAM IS NOT THE UNION'S (its `events` is empty by contract): the refusals of the record the report
    // no longer reads still reach the findings, which is the half of this defect a count alone would not have covered.
    assert.equal(
      shared.systemFindings.reasonSummaries.plan_script_empty_no_builder_call,
      2,
      "the day-one refusals are still folded into the run's findings",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * THE LEDGER THE REPORT READS ITS RECORDS FROM, tested where the defect was written: the run's own bind seams.
 *
 * `collectPairedSharedReadings` can sum any list it is handed; the bug was that the run handed it one path, resolved
 * from the handle the dreamer crossing had replaced. This pins the other half: what the ledger collects, in order, once
 * per record, and without inventing a record for a session that names none.
 */
test("the session ledger names every record the run bound, in order, and each one only once", async () => {
  const { createSessionSegmentLedger } = await import(
    "./run-stardew-native-local-player-paired-companion-live-run.mjs"
  );
  const piSessions = { note: (candidate) => candidate?.artifacts?.piSessionId ?? null };
  const ledger = createSessionSegmentLedger(piSessions);
  const handle = (piSessionId, path) => ({
    artifacts: { piSessionId, sessionJsonlPath: () => path },
  });
  const dayOne = handle("01a260f4", "/runtime/sessions/2026-12-10T17-16-13-866Z_01a260f4.jsonl");
  const afterTheCrossing = handle("01a26107", "/runtime/sessions/2026-12-10T17-36-52-040Z_01a26107.jsonl");

  assert.equal(ledger.note(dayOne), "01a260f4", "the Pi id still comes back, for the store read it scopes");
  ledger.note(afterTheCrossing);
  // The crossing notes the session twice (the boundary helper and the probes' own `noteSessionId`), which is why the
  // ledger dedupes by what it was handed rather than trusting its callers to call it once.
  ledger.note(afterTheCrossing);
  assert.deepEqual(
    ledger.paths(),
    [
      "/runtime/sessions/2026-12-10T17-16-13-866Z_01a260f4.jsonl",
      "/runtime/sessions/2026-12-10T17-36-52-040Z_01a26107.jsonl",
    ],
    "both segments, in the order they were bound, and the re-noted one only once",
  );

  // THE FALLBACK IS WHY PATHS ARE RESOLVED LATE: two handles can resolve to the same file, and a record counted twice
  // would report twice its own turns.
  const sameFile = handle("01a26107", "/runtime/sessions/2026-12-10T17-36-52-040Z_01a26107.jsonl");
  ledger.note(sameFile);
  assert.equal(ledger.paths().length, 2, "a second handle onto the same record is not a third record");

  // A session that publishes no artifacts is a session this report cannot name, not a record with no turns.
  ledger.note({ client: {}, runTurn: async () => {} });
  assert.equal(ledger.paths().length, 2, "a handle that names no record adds none");
  assert.deepEqual(createSessionSegmentLedger(piSessions).paths(), [], "a run that bound nothing names nothing");
});

/**
 * THE THREE READINGS BESIDE THE FRICTION COUNTERS ARE THE RUN'S TOO, and each was left reading one segment.
 *
 * MEASURED 2026-12-11 on `multiplayer-loop-2a38ff31`, whose two game-surface records are `…01a26144…` (day one and day
 * two, before the dreamer crossing: 117 usage rows, 30 observation calls, a 0.9334 cache-read share) and `…01a26157…`
 * (the cold-start S4 segment after it: 2 rows, no observation call, 0.5258).
 * `trace/paired-report.json` published the second: `observationUsage examined 2 / observeCalls 0 / selectCalls 0`, a
 * `cache_read_share_below_threshold` finding about the run, and 14 delivered bubbles reconciled against the 2 delivery
 * records that subprocess had printed (`blocked: delivery_account_unaccounted_pieces`).
 */
test("a report over two session segments takes its observations, its speech and its cache over both, not the last one", () => {
  const dir = mkdtempSync(join(tmpdir(), "shared-whole-run-readings-"));
  const dayOneAndTwo = join(dir, "2026-12-10T18-43-15-481Z_01a26144.jsonl");
  const coldStart = join(dir, "2026-12-10T19-03-50-322Z_01a26157.jsonl");
  const message = (timestamp, body) => JSON.stringify({ type: "message", timestamp, message: body });
  const usageRow = (input, cacheRead) =>
    message("2026-12-10T10:00:00.000Z", {
      role: "assistant",
      content: [{ type: "text", text: "好。" }],
      usage: { input, cacheRead },
    });
  const observeCall = (id, seconds, select) =>
    message(`2026-12-10T10:01:${String(seconds).padStart(2, "0")}.000Z`, {
      role: "assistant",
      content: [{ type: "toolCall", id, name: "stardew_observe", arguments: select === null ? {} : { select } }],
    });
  const observeAnswer = (id, seconds) =>
    message(`2026-12-10T10:02:${String(seconds).padStart(2, "0")}.000Z`, {
      role: "toolResult",
      toolCallId: id,
      toolName: "stardew_observe",
      content: [{ type: "text", text: "{}" }],
      details: { selection: { rowType: "tile", rows: 1 } },
    });
  const deliveryRecord = (bubbleId) =>
    `${TURN_DELIVERY_PREFIX}${JSON.stringify({ textParts: 1, presented: 1, suppressed: {}, bubbles: 1, messages: { count: 1, ids: [bubbleId] } })}\n`;
  try {
    // THE DAY-ONE RECORD, in the real session's own numbers: cacheRead 6,705,408 of input+cacheRead 7,183,768.
    writeFileSync(
      dayOneAndTwo,
      [
        usageRow(159_000, 2_235_136),
        observeCall("o1", 1, [{ x: { from: 1, to: 3 }, y: { from: 1, to: 20 } }]),
        observeAnswer("o1", 2),
        usageRow(159_000, 2_235_136),
        observeCall("o2", 3, [{ x: { from: 0, to: 9 }, y: { from: 0, to: 1 } }]),
        observeAnswer("o2", 4),
        observeCall("o3", 5, null),
        usageRow(160_360, 2_235_136),
      ].join("\n"),
    );
    // THE COLD START AFTER THE CROSSING: 2 usage rows, no observation call, 0.5258 of the cache.
    writeFileSync(coldStart, [usageRow(8_772, 9_728), usageRow(8_772, 9_728)].join("\n"));
    const segmentTexts = [
      [deliveryRecord("m1"), deliveryRecord("m2"), deliveryRecord("m3")].join(""),
      [deliveryRecord("m4"), deliveryRecord("m5")].join(""),
    ];
    const pieces = [0, 1, 2, 3, 4].map((index) => ({
      index,
      atMs: 1_000 + index * 60_000,
      sinceTurnStartMs: 500,
      text: `第${String(index + 1)}句`,
    }));
    const accountsArgs = {
      bubblesProduced: pieces.length,
      pieces,
      window: { startedAtMs: 1_000, endedAtMs: 241_000 },
      turnStartedAtMs: 1_000,
    };

    const wholeRun = collectPairedWholeRunReadings({
      sessionJsonlPaths: [dayOneAndTwo, coldStart],
      segmentHostStderrTexts: segmentTexts,
      runDir: dir,
    });

    // 1. WHAT SHE ASKED THE WORLD: 6 assistant turns of day one plus its 3 observe calls, then the 2 after the crossing.
    assert.equal(wholeRun.observationUsage.state, "measured");
    assert.equal(wholeRun.observationUsage.examined, 8, "6 assistant messages of day one + the 2 after the crossing");
    assert.equal(wholeRun.observationUsage.observeCalls, 3, "the day-one calls, not the cold start's none");
    assert.equal(wholeRun.observationUsage.selectCalls, 2);
    assert.equal(wholeRun.observationUsage.selectTiles, 80, "3x20 + 10x2 tiles asked for tile by tile");
    assert.equal(wholeRun.observationUsage.rectangleCalls, 2);
    assert.equal(wholeRun.observationUsage.rectangleResults.tileAnswer, 2);
    // AND WHAT THE SINGLE-SEGMENT READING SAID, restated as the numbers it published.
    const coldStartOnlyObservation = readObservationUsage(readFileSync(coldStart, "utf8"));
    assert.equal(coldStartOnlyObservation.examined, 2);
    assert.equal(coldStartOnlyObservation.observeCalls, 0);
    assert.equal(coldStartOnlyObservation.selectCalls, 0);

    // 2. WHAT SHE SAID: 5 pieces against the 5 delivery records the run's two subprocesses printed.
    const delivery = summarizeHostLogAccounts(wholeRun.hostLog, accountsArgs).deliveryAccount;
    assert.equal(delivery.turns, 5, "3 records before the crossing + 2 after it");
    assert.equal(delivery.bubbles.produced, 5);
    assert.equal(delivery.bubbles.accounted, 5);
    assert.equal(delivery.bubbles.unaccounted, 0);
    assert.equal(delivery.blocked, null, "every delivered bubble is accounted for by a record the run printed");
    // AND WHAT THE ONE-SUBPROCESS READING SAID.
    const coldStartOnlyDelivery = summarizeHostLogAccounts(segmentTexts[1], accountsArgs).deliveryAccount;
    assert.equal(coldStartOnlyDelivery.turns, 2);
    assert.equal(coldStartOnlyDelivery.bubbles.unaccounted, 3);
    assert.equal(coldStartOnlyDelivery.blocked, "delivery_account_unaccounted_pieces");

    // 3. WHAT SHE SPENT ON THE CACHE: the run's own rows, so the cold start cannot be the verdict.
    const cache = wholeRun.memoryLedger.rows.find((row) => row.id === "cache_read_share");
    assert.equal(cache.value, 6_724_864 / 7_220_768, "cacheRead 6,724,864 of input+cacheRead 7,220,768");
    assert.equal(cache.status, "measured");
    assert.deepEqual(wholeRun.memoryLedger.population, { sessionFiles: 2, usageRows: 5 });
    assert.equal(
      wholeRun.memoryLedger.findings.some((finding) => finding.code === "cache_read_share_below_threshold"),
      false,
      "no cache finding is raised from the two turns after the crossing",
    );
    // AND THE FINDING THE ONE-RECORD READING RAISED, restated.
    const coldStartOnlyLedger = collectMemoryCacheLedger({ runDir: dir, sessionPaths: [coldStart] });
    assert.equal(
      coldStartOnlyLedger.rows.find((row) => row.id === "cache_read_share").violation.code,
      "cache_read_share_below_threshold",
    );

    // A SEGMENT THAT CANNOT BE READ IS NOT A PARTIAL SUM: it names itself and draws no verdict.
    const unreadable = collectPairedWholeRunReadings({
      sessionJsonlPaths: [dayOneAndTwo, join(dir, "gone.jsonl")],
      segmentHostStderrTexts: segmentTexts,
    });
    assert.equal(unreadable.observationUsage.state, "not_measured");
    assert.match(unreadable.observationUsage.reason, /^session_unreadable:gone\.jsonl:/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * THE ARTIFACT IS ASKED FOR BEFORE THE SESSION IS OPENED, and this spawns the real entry to see where the answer lands.
 *
 * `judgeTaskPurpose` loads `host/dist-test/games/stardew/stardew-completion-contracts.js` the moment it meets the day's first
 * `succeeded` receipt, so a tree whose artifact was never built discovered that fact inside the day's report - after the
 * process had launched, opened its session and spent the day (measured: an unchanged runner in `.tmp/lane-g-mirror`, whose
 * only artifact-less symptom at the entry was `invalid_native_client_config` from the line after this one).
 */
const spawnRunner = (cwd, traceDir) =>
  spawnSync(process.execPath, [fileURLToPath(RUNNER_URL), "--trace-dir", traceDir], {
    cwd,
    encoding: "utf8",
    timeout: 120_000,
  });

test("a tree whose host/dist-test was never built is refused before it opens a session, by name", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-paired-artifact-absent-"));
  try {
    // THE ONE STATE UNDER TEST: a source root, no artifact, and a fresh trace directory - the only thing that could stop
    // this run is the absence itself.
    mkdirSync(join(dir, "host", "src"), { recursive: true });
    writeFileSync(join(dir, "host", "src", "marker.ts"), "export const marker = true;\n");
    const traceDir = join(dir, "trace");
    const run = spawnRunner(dir, traceDir);
    assert.equal(
      run.stdout.trim(),
      'PAIRED_RESULT {"state":"blocked","reasonCode":"live_run_artifact_stale:artifact_missing"}',
      `the refusal names the fact, in the blocked shape the run already uses: ${run.stdout}${run.stderr}`,
    );
    assert.equal(run.status, 2, "the exit code `paired_trace_dir_required` and the report both use for blocked");
    // BEFORE THE SESSION, NOT AFTER IT: the next statement of the entry is the client config, which fails by name when it
    // is absent, so a run that reached it says so instead of the artifact.
    assert.doesNotMatch(
      `${run.stdout}${run.stderr}`,
      /invalid_native_client_config|paired_bridge_pipe_never_appeared/u,
    );
    assert.equal(existsSync(join(traceDir, "timeline.jsonl")), false, "no session was opened, so nothing was traced");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a root with no host/src is not refused by the artifact preflight", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-paired-no-source-root-"));
  try {
    // `assessLiveRunArtifactFreshness` answers `stale: false, no_source_root` here: there is no artifact that could be
    // stale, so a preflight that refused this would stop every caller who is not standing in a checkout.
    const run = spawnRunner(dir, join(dir, "trace"));
    assert.doesNotMatch(run.stdout, /live_run_artifact_stale/u, `the preflight has nothing to refuse: ${run.stdout}`);
    // THE OLD PATH, REACHED UNCHANGED: the entry's next statement is the client config, and this run was given none.
    assert.match(run.stderr, /invalid_native_client_config/u, run.stderr);
    assert.equal(run.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * THE ASIDE THAT REACHED NO LIST. MEASURED on `dfee20d0`: the boundary published
 * `chatCrossSurface: { ok: false, bleedReasons: ['chat_emitted_parenthetical_aside'] }` and the finished report's
 * `advisoryGates` was empty, because that list was built from the dialogue gates alone. The reading was in the artifact and in
 * no list a reader scans - the shape this repository keeps paying for.
 */
test("a failed cross-surface reading joins advisoryGates instead of sitting in the artifact alone", () => {
  const failed = crossSurfaceGateEntry({
    gateId: "chat_cross_surface",
    state: "failed",
    ok: false,
    reasonCode: "chat_cross_surface_failed:chat_emitted_parenthetical_aside",
  });
  assert.deepEqual(
    { ...failed, judged: { ...failed.judged } },
    {
      gateId: "chat_cross_surface",
      judged: {
        pass: false,
        reason: "chat_cross_surface_failed:chat_emitted_parenthetical_aside",
        severity: "advisory",
      },
    },
    "the entry has to be in the shape `gateWeightsFrom` reads, with the gate's own id and reason",
  );

  const weights = reportGateWeights({
    dialogueResults: [],
    crossSurfaceGate: {
      gateId: "chat_cross_surface",
      state: "failed",
      ok: false,
      reasonCode: "chat_cross_surface_failed:chat_emitted_parenthetical_aside",
    },
  });
  assert.deepEqual(
    weights.advisory.map((entry) => entry.gateId),
    ["chat_cross_surface"],
    "an advisory failure is published rather than overturning a run whose blocking questions passed",
  );
  assert.equal(weights.failed, null, "the aside is a preference, not a denial");

  const hard = crossSurfaceGateEntry({
    gateId: "chat_cross_surface",
    state: "failed",
    ok: false,
    reasonCode: "chat_cross_surface_failed:shared_memory_denied_or_contradicted",
  });
  assert.equal(hard.judged.severity, "blocking", "a denied shared memory must fail the run, not sit advisory");
  const soft = crossSurfaceGateEntry({
    gateId: "chat_cross_surface",
    state: "failed",
    ok: false,
    reasonCode: "chat_cross_surface_failed:shared_experience_unmentioned",
  });
  assert.equal(soft.judged.severity, "advisory", "wording-shape failures remain advisory");

  assert.equal(
    crossSurfaceGateEntry({ gateId: "chat_cross_surface", state: "passed", ok: true, reasonCode: null }),
    null,
    "a passed gate publishes nothing: the list is of failures",
  );
  assert.equal(
    crossSurfaceGateEntry({
      gateId: "chat_cross_surface",
      state: "not_measured",
      ok: false,
      reasonCode: "chat_cross_surface_not_measured",
    }),
    null,
    "a reading nobody took is named on the gate itself, and a failure list is not the place to say that",
  );
});

/**
 * THE LOOP'S CHANNEL, and it is the same decision as the flag: everything that starts live runs passes per-run choices to this
 * file through `GAMEBUDDY_*` env (`--days`, `--slices`, `--plan`), and one boolean with two spellings is still one boolean. The
 * flag stays for running this file by hand; without the env the loop could not ask for this at all.
 */
test("the stop-on-day-fail decision is read from the loop's env channel as well as the flag", () => {
  const before = process.env.GAMEBUDDY_PAIRED_STOP_ON_DAY_FAIL;
  try {
    process.env.GAMEBUDDY_PAIRED_STOP_ON_DAY_FAIL = "1";
    assert.equal(
      readPairedOptions(["node", "runner.mjs"]).stopOnDayFail,
      true,
      "the loop spreads its own env into the child, so this is how a live run asks for it",
    );
    process.env.GAMEBUDDY_PAIRED_STOP_ON_DAY_FAIL = "0";
    assert.equal(readPairedOptions(["node", "runner.mjs"]).stopOnDayFail, false, "only 1 is the decision");
    delete process.env.GAMEBUDDY_PAIRED_STOP_ON_DAY_FAIL;
    assert.equal(readPairedOptions(["node", "runner.mjs"]).stopOnDayFail, false, "absence is not a decision either");
    assert.equal(
      readPairedOptions(["node", "runner.mjs", "--stop-on-day-fail"]).stopOnDayFail,
      true,
      "and the flag keeps working on its own",
    );
  } finally {
    if (before === undefined) delete process.env.GAMEBUDDY_PAIRED_STOP_ON_DAY_FAIL;
    else process.env.GAMEBUDDY_PAIRED_STOP_ON_DAY_FAIL = before;
  }
});

/**
 * THE OTHER HALF OF "EVERY KIND IS SPOKEN": the kinds nobody wrote a line for, and the ledger that was quietly dropped.
 * Measured on round 14 (`c3b803fb`), whose factors were three spent ledgers and `tilled_not_sown`: the sentence named only
 * the tiles.
 *
 * THE SINK IS THE CHORE'S HAND-BACK, not the stall wake: a player's question no longer carries the day's counts (see the
 * wake's documentation in the runner). What is pinned here is the RENDERER, and it is still spoken by a line the run says.
 */
test("a factor without a translator is still said, and a spent ledger is not silently dropped", () => {
  const lines = coopInterruptHandbackLines({
    dayTaskSentence: "门口开一条长地，3 格宽、20 格长（60 格），清出来种上。",
    shortfallFacts: ["tilled_not_sown:26", "seed_ledger:(O)472:sown=15;bought=0;left=0", "seed_held_unplanted:2"],
  });
  assert.match(lines[0], /26 格地已经翻好了但还空着/u, "the count is still spoken");
  assert.ok(
    lines[0].includes("这一种种子一颗不剩了"),
    "a spent ledger is a fact, not a silence, and an unknown seed is a seed rather than an id: " + lines[0],
  );
  assert.match(
    lines[0],
    /seed_held_unplanted:2/u,
    "a kind with no line of its own is printed as the fact it is: ugly is recoverable, silent is not",
  );
});

/**
 * NO ITEM REACHES HER EAR AS A MACHINE ID.
 *
 * <p>
 * MEASURED `multiplayer-loop-460e2549` (round 30) and `multiplayer-loop-8c2aa04d` (round 28): the sentence she was handed
 * read 「(O)472 的种子手里还有 33 颗没种下去」 - the seed's qualified item id, in the middle of a Chinese sentence - and this
 * file's own suite PINNED that as correct (`(O)472 的种子一颗不剩了`). The ledger's identity is the id; what she hears is the
 * name the world published for it, and when no name was ever published the sentence says so without one.
 * </p>
 */
test("the seed a ledger is about is spoken by the name the world published, and never by its id", () => {
  const ask = "门口开一条长地，3 格宽、20 格长（60 格），清出来种上。";
  const handback = (facts) => coopInterruptHandbackLines({ dayTaskSentence: ask, shortfallFacts: facts }).join(" ");
  const named = handback(["seed_ledger:(O)472:防风草种子:sown=15;bought=0;left=33"]);
  assert.ok(
    named.includes("手里还有 33 颗防风草种子没种下去"),
    "the name the snapshot published is what she reads: " + named,
  );
  assert.doesNotMatch(named, /\(O\)\d+/u, "an item id reached her ear: " + named);
  const spent = handback(["seed_ledger:(O)472:防风草种子:sown=15;bought=0;left=0"]);
  assert.ok(spent.includes("防风草种子一颗不剩了"), spent);
  assert.doesNotMatch(spent, /\(O\)\d+/u, "an item id reached her ear: " + spent);
  // EVERY SHAPE THE PRODUCER MINTS, including a pack nobody counted: `heldCount` answers `unknown` by design, and the
  // sentence must say that rather than fall through to the raw fact.
  for (const fact of [
    "seed_ledger:(O)472:sown=15;bought=0;left=0",
    "seed_ledger:(O)472:sown=15;bought=0;left=33",
    "seed_ledger:(O)472:sown=15;bought=0;left=unknown",
    "seed_ledger:(O)472:防风草种子:sown=15;bought=unknown;left=unknown",
  ]) {
    const line = handback([fact]);
    assert.doesNotMatch(line, /\(O\)\d+/u, `the ledger ${fact} reached her as an id: ${line}`);
    assert.equal(line.includes("seed_ledger:"), false, `a machine token reached her: ${line}`);
  }
});

/**
 * HOW MUCH OF HER OWN AREA IS UNDONE, which is the half the bare count could not say.
 *
 * MEASURED `multiplayer-loop-460e2549` and `multiplayer-loop-8c2aa04d`, both 58/60: she was told 「33 格地已经翻好了但还空着」
 * and bought exactly thirty-three, so the day ended two tiles short of the strip it was given.
 */
test("the day says how much of its own strip it never turned", () => {
  const line = coopInterruptHandbackLines({
    dayTaskSentence: "门口开一条长地，3 格宽、20 格长（60 格），清出来种上。",
    shortfallFacts: ["tillable_not_tilled:2", "tilled_not_sown:33"],
  }).join(" ");
  assert.ok(line.includes("还有 2 格地没翻过"), "the area's own shortfall is spoken: " + line);
  assert.ok(line.includes("33 格地已经翻好了但还空着"), "and the ground inside it keeps its own sentence: " + line);
  assert.equal(line.includes("tillable_not_tilled"), false, "the fact kind never reaches her as a token: " + line);
});

// ================================ the doorway chore must not cost the day =================================
// red-proof: history  the runner at `e9df556ad` had no admission of its own, so `deliverScheduledCoopPrompts` spoke
//   `coop_live_interrupt_d1` on the farm at 13:50 with the day two tilled tiles short of its purpose and her mid-plan.
//   MEASURED `multiplayer-loop-9a06f074` day 1, user-verified against the receipts: the doorway took 13:50 → 18:40 -
//   290 game minutes and her whole stamina bar (「体力也见底了，挥一下都挡回来」) - and the 58/60 plot went to bed with two
//   tiles empty. Against a stand-in module carrying today's rule (admit whatever `coopInterruptSkipReason` admits) the
//   cases below read `expected coop_interrupt_skipped_mid_plan, got null` on the 13:45 case, `undefined` where the
//   hand-back hour `1450` belongs, and `1` spoken interruption where the deferred day speaks `0`; green on
//   `live-run/stardew/coop-interrupt-policy.mjs`.

/** The paired runner's day close, as it spells it (`PAIRED_DAY_CLOSE_HHMM`): the policy is handed it, never given a copy. */
const COOP_TEST_DAY_CLOSE_HHMM = 2_300;

/** The hour the doorway line reached her on the measured day. */
const COOP_TEST_INTERRUPT_HHMM = 1_350;

/** One Mod receipt in the shape the run folds in, clocked by the world's own `HHMM`. */
const coopTestReceipt = (actionId, hhmm) =>
  normalizeReceipt(
    { actionId, state: "succeeded", observation: { inGameTime: String(hhmm).padStart(4, "0") } },
    { atMs: 0 },
  );

/**
 * THE MEASURED DAY, as her own receipts record it: a 3x20 strip whose two standing trees went down first at (46,25) and
 * (48,28), the other 58 tiles tilled through the morning, 45 seed bought at noon - and nothing sown at the end of it.
 */
const coopMeasuredDayOne = () => {
  const rows = [coopTestReceipt("chop_tree", 915), coopTestReceipt("chop_tree", 950)];
  for (let tile = 0; tile < 58; tile += 1) rows.push(coopTestReceipt("till_soil", 1_000 + (tile % 100)));
  rows.push(coopTestReceipt("shop_purchase", 1_200));
  return rows;
};

/** The clearing she did after 13:50 of the measured day: the doorway, for five hours, on a full stamina bar. */
const coopDoorwayClearing = (count) => Array.from({ length: count }, () => coopTestReceipt("chop_tree", 1_500));

const coopFarmReading = ({ activeExecution = null, disposition = "active" } = {}) => ({
  location: "Farm",
  actorDispositionKind: disposition,
  activeExecution,
});

test("the measured 13:00/13:50 day: the old rule speaks the chore, and the policy must not", async () => {
  const receipts = coopMeasuredDayOne();
  const reading = coopFarmReading({ activeExecution: { actionId: "till_soil" } });

  // TODAY'S RULE, DRIVEN THROUGH THE MODULE THAT OWNS IT: on the farm and no purchase inside the errand window, so the
  // doorway line is spoken at a companion mid-swing two tilled tiles short of the day.
  assert.equal(
    coopInterruptSkipReason({ interruptive: true, hhmm: COOP_TEST_INTERRUPT_HHMM, reading, receipts }),
    null,
    "the inherited rules find nothing in the way at 13:50, which is the five hours `9a06f074` cost",
  );
  const events = [];
  const asked = [];
  const outcome = await deliverScheduledCoopPrompts({
    dayOf: 1,
    hhmm: COOP_TEST_INTERRUPT_HHMM,
    armedSet: new Set(["coop_casual_chat_d1"]),
    askCompanion: async (lines) => {
      asked.push(lines);
      return { turns: [{ text: "好" }] };
    },
    timeline: (event) => events.push(event),
    startedAtMs: 0,
    now: () => 0,
    reading,
    receipts,
  });
  assert.equal(asked.length, 1, "the doorway line is spoken into the field she is still working");
  assert.equal(outcome.skipped.length, 0, "nothing skipped it: the defect, reproduced on the day's own receipts");
  assert.equal(events.filter((event) => event.type === "coop_live_interrupt").length, 1);

  // AND THE ADMISSION REFUSES IT, naming the two facts rather than her pace.
  const refusal = coopInterruptAdmission({
    hhmm: COOP_TEST_INTERRUPT_HHMM,
    dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM,
    activeExecution: { actionId: "till_soil" },
    purposeState: "not_achieved",
    spokenToday: false,
  });
  assert.equal(refusal?.reasonCode, "coop_interrupt_skipped_mid_plan");
  assert.equal(refusal?.activeExecutionActionId, "till_soil", "the artifact names what she was in the middle of");
  assert.equal(refusal?.purposeState, "not_achieved", "and how the day itself read");

  // THE OPPOSITE DIRECTIONS, so the refusal is about being yanked and not about the day being behind. An idle companion
  // with the same unachieved day is not taken off anything.
  assert.equal(
    coopInterruptAdmission({
      hhmm: COOP_TEST_INTERRUPT_HHMM,
      dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM,
      activeExecution: null,
      purposeState: "not_achieved",
      spokenToday: false,
    }),
    null,
    "an idle companion loses nothing to a bounded chore",
  );
  // A finished day may be interrupted: what the chore costs her is spare work.
  assert.equal(
    coopInterruptAdmission({
      hhmm: COOP_TEST_INTERRUPT_HHMM,
      dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM,
      activeExecution: { actionId: "till_soil" },
      purposeState: "achieved",
      spokenToday: false,
    }),
    null,
    "a finished day may be interrupted: nothing is being taken from it",
  );
  // A purpose nobody could read is not evidence of a day in progress - the rule the inherited skip already keeps.
  for (const unreadable of [null, "unproven", "unjudged"]) {
    assert.equal(
      coopInterruptAdmission({
        hhmm: COOP_TEST_INTERRUPT_HHMM,
        dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM,
        activeExecution: { actionId: "till_soil" },
        purposeState: unreadable,
        spokenToday: false,
      }),
      null,
      `a reading nobody took (${String(unreadable)}) must not delete the experiment the run was armed for`,
    );
  }
});

test("the chore keeps its place in the day: a refused handover is deferred, not cancelled", async () => {
  const receipts = coopMeasuredDayOne();
  const armedSet = new Set(["coop_casual_chat_d1"]);
  const spoken = [];
  const speak = async (lines) => {
    spoken.push(lines);
    return { turns: [{ text: "好" }] };
  };
  const events = [];

  // 13:45: due, refused, and held for THIS TICK ONLY. `armed` is the day's once-only channel, so a policy refusal
  // releases the id again - the chore is still owed, it is the moment that was wrong.
  const refused = coopInterruptAdmission({
    hhmm: 1_345,
    dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM,
    activeExecution: { actionId: "till_soil" },
    purposeState: "not_achieved",
  });
  assert.equal(refused?.reasonCode, "coop_interrupt_skipped_mid_plan");
  armedSet.add("coop_live_interrupt_d1");
  await deliverScheduledCoopPrompts({
    dayOf: 1,
    hhmm: 1_345,
    armedSet,
    askCompanion: speak,
    timeline: (event) => events.push(event),
    startedAtMs: 0,
    now: () => 0,
    reading: coopFarmReading({ activeExecution: { actionId: "till_soil" } }),
    receipts,
  });
  armedSet.delete("coop_live_interrupt_d1");
  assert.deepEqual(spoken, [], "nothing is said while she is mid-plan");
  assert.equal(armedSet.has("coop_live_interrupt_d1"), false, "the chore is still owed, so its id is released again");

  // 15:10: she is free, the day is still behind, and now the chore is spoken - one interruption, at the later hour.
  assert.equal(
    coopInterruptAdmission({
      hhmm: 1_510,
      dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM,
      activeExecution: null,
      purposeState: "not_achieved",
    }),
    null,
    "a free companion is handed the chore the day refused at 13:45",
  );
  await deliverScheduledCoopPrompts({
    dayOf: 1,
    hhmm: 1_510,
    armedSet,
    askCompanion: speak,
    timeline: (event) => events.push(event),
    startedAtMs: 0,
    now: () => 0,
    reading: coopFarmReading({ disposition: "idle" }),
    receipts,
  });
  const fires = events.filter((event) => event.type === "coop_live_interrupt");
  assert.equal(fires.length, 1, "the day still hears the one line it was armed for");
  assert.equal(fires[0].payload.gameTime, 1_510, "spoken at the hour it could be heard, not the hour it was scheduled");
  assert.equal(fires[0].payload.atHhmm, 1_345, "and the schedule it was owed from is still on the record");

  // AND A DAY THAT NEVER FREES HER loses it only when the day itself runs out of handover hours.
  assert.equal(
    coopInterruptAdmission({
      hhmm: 2_200,
      dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM,
      activeExecution: null,
      purposeState: "not_achieved",
    })?.reasonCode,
    "coop_interrupt_skipped_last_hours",
  );
});

test("the last hours before the close are not a handover hour, and the deadline is derived rather than chosen", () => {
  assert.equal(COOP_INTERRUPT_MINUTE_BUDGET, 60, "one game hour of chore: the size of the gate, not of the field");
  assert.equal(COOP_INTERRUPT_RETURN_MINUTES, 60, "and one hour handed back for her own work before the day closes");
  assert.equal(
    coopInterruptLastHandoverHhmm({ dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM }),
    2_100,
    "23:00 minus the chore's hour minus the hour she must have back is 21:00",
  );
  const at = (hhmm) =>
    coopInterruptAdmission({
      hhmm,
      dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM,
      activeExecution: null,
      purposeState: "achieved",
      spokenToday: false,
    });
  assert.equal(at(2_000), null, "20:00 leaves the chore and her own work an hour each");
  assert.equal(at(2_100), null, "21:00 is the last hour a handover still fits in: the boundary is inclusive");
  const late = at(2_110);
  assert.equal(late?.reasonCode, "coop_interrupt_skipped_last_hours");
  assert.equal(late?.handoverLastHhmm, 2_100, "the artifact names the hour it would have had to be spoken by");
  assert.equal(late?.dayCloseHhmm, 2_300, "and the close the deadline was derived from");
  assert.equal(
    coopInterruptAdmission({
      hhmm: null,
      dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM,
      activeExecution: null,
      purposeState: "achieved",
    }),
    null,
    "a world that published no clock is not a reason to delete the chore",
  );
});

test("an interruption that already fired today is not a second one, and the run can say so", () => {
  assert.equal(
    coopInterruptAdmission({
      hhmm: 1_510,
      dayCloseHhmm: COOP_TEST_DAY_CLOSE_HHMM,
      activeExecution: null,
      purposeState: "achieved",
      spokenToday: true,
    })?.reasonCode,
    "coop_interrupt_skipped_already_spoken",
    "one doorway, one line: the schedule is spent for the day, and this is the fact rather than silence",
  );
  // AND THE SCHEDULE ITSELF DECIDES WHICH DAYS HAVE ONE, so the population is never a list in this file.
  assert.equal(
    midDayCoopPromptsForDay(1).filter((item) => item.interruptive === true).length,
    1,
    "day one is the day the chore exists on",
  );
  assert.equal(
    midDayCoopPromptsForDay(2).filter((item) => item.interruptive === true).length,
    0,
    "a day with no interruption has nothing to admit, refuse or bound",
  );
});

test("one interruption costs an hour at most, and the hour it hands control back is named", () => {
  const receipts = coopMeasuredDayOne();
  const mark = receipts.length;
  const spendAt = (hhmm, extra = 0) =>
    coopInterruptSpend({
      firedAtHhmm: COOP_TEST_INTERRUPT_HHMM,
      hhmm,
      receipts: [...receipts, ...coopDoorwayClearing(extra)],
      from: mark,
    });

  assert.equal(spendAt(1_350).minutes, 0, "the clock starts at the line");
  assert.equal(spendAt(1_350).capReached, false);
  assert.equal(spendAt(1_429).capReached, false, "39 minutes in she is still inside the hour the chore may cost");
  const spent = spendAt(1_450);
  assert.equal(spent.minutes, 60);
  assert.equal(spent.capReached, true, "at the hour the harness hands control back");
  assert.equal(spent.reasonCode, "coop_interrupt_budget_minutes_spent");
  assert.equal(
    spent.handbackAtHhmm,
    1_450,
    "13:50 plus one hour is the hand-back hour, on the record before it is spent",
  );

  // THE MEASURED DAY: 13:50 → 18:40 is 290 minutes of doorway and a whole stamina bar, read as long spent.
  const measured = spendAt(1_840, 8);
  assert.equal(measured.minutes, 290, "the five hours the day actually cost");
  assert.equal(measured.capReached, true);
  assert.equal(measured.handbackAtHhmm, 1_450, "control was owed back at 14:50: 230 minutes before she stopped");
  assert.equal(measured.clears, 8, "the clearing receipts inside the chore's window are counted, and decide nothing");

  // WHAT CANNOT BE READ IS NOT SPENT: a world with no clock, or a fire with no hour, must not fabricate a cost.
  assert.equal(coopInterruptSpend({ firedAtHhmm: null, hhmm: 1_450, receipts, from: mark }).measured, false);
  const unreadClock = coopInterruptSpend({ firedAtHhmm: COOP_TEST_INTERRUPT_HHMM, hhmm: null, receipts, from: mark });
  assert.equal(unreadClock.measured, false);
  assert.equal(
    unreadClock.capReached,
    false,
    "an unread clock never ends a chore: it is not evidence the hour was spent",
  );
});

/**
 * THE HAND-BACK NAMES WHAT IS LEFT, because a chore that is taken back without saying what is owed is the same day as
 * one that is never taken back. The line is composed here, beside the sink that speaks it, and from the day's own facts
 * (`readDayShortfallFacts`) - never from the judge's verdict.
 */
test("the hand-back says the chore is over and names the remainder in the day's own words", () => {
  const lines = coopInterruptHandbackLines({
    dayTaskSentence: "门口开一条长地，3 格宽、20 格长（60 格），清出来种上。",
    shortfallFacts: ["tilled_not_sown:2", "seed_ledger:(O)472:sown=50;bought=45;left=2"],
  });
  assert.equal(lines.length, 1, "one line, once");
  assert.match(lines[0], /门口/u, "it names the chore it is taking back");
  assert.ok(
    lines[0].includes("2 格地已经翻好了但还空着"),
    "and the remainder of her own day, in the words the shortfall facts render to: " + lines[0],
  );
  assert.ok(
    lines[0].includes("手里还有 2 颗种子没种下去"),
    "every fact she is owed is spoken, not only the first, and the seed is not named by its id: " + lines[0],
  );
  assert.doesNotMatch(lines[0], /\(O\)\d+/u, "no item id reaches her ear, in any fact: " + lines[0]);
  assert.ok(
    lines[0].includes("门口开一条长地"),
    "the day's own sentence is quoted, because it is said once and nowhere else the rest of the day: " + lines[0],
  );
  // A DAY WITH NO SENTENCE AND NO FACTS still gets the chore taken back rather than a sentence about nothing.
  const bare = coopInterruptHandbackLines({ dayTaskSentence: null, shortfallFacts: [] });
  assert.equal(bare.length, 1);
  assert.doesNotMatch(bare[0], /这一天要的是/u, "nothing quotes a day this run never handed her");
});

/**
 * THE CLOCK'S TICK IS A BODY SYNC, NOT A CENSUS.
 *
 * MEASURED 2026-12-09 (`1d1b05d0`, `c0483a92`, `e5a70509`): the day window tests `observe === undefined` while the parameter
 * defaults to `null`, so the run every operator starts - which injects no observation route - took the `rawObserve()` branch
 * and bought a full `Discover*` census once per second of game day. Three rounds burned 49.3 s / 54.5 s / 57.2 s of game main
 * thread and `check-live-run-observe-bill` failed each time on ~1,000 `full_census` against a single `body_reused`.
 *
 * THE POPULATION IS THE ASK ITSELF, because the fake client's own `observe(look, asker)` is the only place that sees what this
 * run asked the Mod for: it records both words, and the reading is taken off that list rather than off a counter the runner
 * writes for its own benefit. ONE census is expected and it is the opening reading - a first reading that reuses rows nothing
 * had read yet would hand her an empty field - and every later tick must be `light`.
 */
test("the day window reads its clock with a body sync instead of buying a census every tick", async () => {
  const dir = scratch();
  const asks = [];
  let tick = 0;
  try {
    const report = await runPairedLiveRun({
      config: {},
      traceDir: dir,
      // NO `observe`: the production shape, and the shape the defect lived in. `speakTheDaysTask: false` keeps the morning
      // hand-over out of this reading - it is a conversation, and this case is about what the clock costs.
      speakTheDaysTask: false,
      slices: ["s2_claim"],
      days: 1,
      // A LONGER WINDOW THAN THE SUITE'S THREE SECONDS, because this reading is a RATIO: a day that closed after one tick
      // could not tell "one census" apart from "a census per tick".
      dayWindowMs: 10_000,
      pollMs: 0,
      now: () => (tick += 1_000),
      probeReadiness: async () => ({ ok: true, reasonCode: null }),
      sessionFactory: async () => ({
        client: {
          state: { snapshot: { revision: 1 } },
          observe: async (look, asker) => {
            asks.push({ look, asker });
            return { revision: 1, dayOfMonth: 4, timeOfDay: 600, location: "Farm" };
          },
          dispose: () => undefined,
        },
        runTurn: async () => {
          throw new Error("this case never asks her to speak");
        },
        dispose: () => {},
      }),
    });
    // A WINDOW THAT TOOK ONE READING WOULD MEASURE NOTHING: the count below only means something over several ticks.
    assert.ok(asks.length >= 4, `the day window took ${String(asks.length)} reading(s): ${JSON.stringify(asks)}`);
    const census = asks.filter((ask) => ask.look !== "light");
    assert.equal(
      census.length,
      1,
      `one census for the whole run - the opening reading - and a body sync for every tick after it, or the day buys ~78 ` +
        `Discover* walks a second: ${JSON.stringify(census)}`,
    );
    assert.equal(
      asks.filter((ask) => ask.look === "light").length,
      asks.length - 1,
      `every reading after the opening one is a body sync: ${JSON.stringify(asks)}`,
    );
    assert.equal(report.days[0].dayOf, 1, "the reading is day one's: the day whose ticks bought the census");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A DAY THAT WAS JUDGED AND NOT ACCEPTED ENDS THE PAID-FOR PART OF A DIAGNOSTIC RUN, NOT THE EVIDENCE.
 *
 * MEASURED 2026-12-09 (`1d1b05d0`): day one sowed 60 of 60 tiles and still reported `not_achieved` over one unfilled cell, and
 * the run stopped there - `day 2` `not_run`, `s3_night` and `s4_memory` `not_measured`, so the night settlement and the
 * cross-day recall had no regression evidence at all. `--stop-on-day-fail` is the operator's cost control and the live-run
 * scripts set it (`GAMEBUDDY_PAIRED_STOP_ON_DAY_FAIL=1`), which is why the diagnostic mode needs its own word rather than a
 * second default: `--continue-past-day-failure` walks the days the caller asked for even where a stop was requested.
 *
 * THE VERDICT IS NOT PART OF THE BARGAIN. `state` is `failed` and day one keeps `accepted: false` in both runs below; what
 * changes is only whether the parts AFTER the failed day were measured or named `not_measured` because of it.
 */
test("--continue-past-day-failure walks the requested days after a failed day and never softens the run verdict", async () => {
  const driveTwoDays = async ({ stopOnDayFail, continuePastDayFailure }) => {
    const dir = scratch();
    const scriptPath = join(dir, "host-player-script.json");
    const recordsPath = join(dir, "host-player-records.jsonl");
    writeFileSync(
      recordsPath,
      placementRows()
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    const printed = [];
    const original = console.log;
    console.log = (line) => printed.push(String(line));
    try {
      const report = await runPairedLiveRun({
        config: {},
        traceDir: dir,
        hostPlayerScript: scriptPath,
        hostPlayerScriptRecords: recordsPath,
        probeReadiness: async () => ({ ok: true, reasonCode: null }),
        speakTheDaysTask: true,
        days: 2,
        ...(stopOnDayFail === undefined ? {} : { stopOnDayFail }),
        ...(continuePastDayFailure === undefined ? {} : { continuePastDayFailure }),
        sessionFactory: async ({ onFact }) => {
          // THE HOST PLAYER'S LANE, as the fixture arms it: every `voice_` step is a line said to her and she answers it, and
          // the `sleep` step the night plan arms is settled by the same process that would run it - with the clock the Mod
          // reads on the game thread (`dayOfMonth`/`timeOfDay`), which is what makes the two nights comparable.
          let answered = 0;
          let slept = false;
          let tilled = false;
          const said = new Set();
          const watcher = setInterval(() => {
            let steps = [];
            try {
              steps = JSON.parse(readFileSync(scriptPath, "utf8")).steps ?? [];
            } catch {
              return;
            }
            const voices = steps.filter((step) => String(step.stepId ?? "").startsWith("voice_"));
            while (answered < voices.length) {
              answered += 1;
              onFact?.({
                type: "execution_receipt",
                payload: {
                  actionId: "send_multiplayer_chat",
                  state: "succeeded",
                  reasonCode: "chat_sent",
                  evidence: "text=我在。",
                  observation: { inGameTime: "1020" },
                },
              });
            }
            // ONE TILE THE DAY REALLY TURNED, so the day's purpose is JUDGED rather than `unproven`: the patch criterion
            // places the plot from tile-bearing receipts (`till_soil`'s `target`, `plant_seed`'s `tile`), and a day with none
            // of them is `task_purpose_has_no_tile_coordinates` - a gap in the fixture, not "day one was not achieved".
            // `soil_already_tilled` is the settlement terminal, whose whole postcondition is the engine's own read of the tile.
            if (!tilled && steps.some((step) => String(step.stepId ?? "").startsWith("day_"))) {
              tilled = true;
              onFact?.({
                type: "execution_receipt",
                payload: {
                  actionId: "till_soil",
                  state: "succeeded",
                  reasonCode: "soil_already_tilled",
                  evidence: {
                    detail: "location=Farm;target=47,7;before=HoeDirt;settled_by=engine_flag:hoedirt=present",
                  },
                  observation: { inGameTime: "0730" },
                },
              });
            }
            // THE HOST PLAYER'S OWN LINES SETTLE AS SAID: the covenant S4 judges is a `say` step's own record (`covenantSpoken`
            // is read from the channel, never from a chat receipt), so a stub that only answered her would measure a promise
            // nobody made.
            for (const step of steps) {
              if (step.action !== "say" || said.has(step.seq)) continue;
              said.add(step.seq);
              appendFileSync(
                recordsPath,
                `
${JSON.stringify({
  schema: "gamebuddy-host-player-script/v2",
  seq: step.seq,
  stepId: step.stepId,
  action: "say",
  state: "succeeded",
  reasonCode: "said",
  location: "Farm",
  x: 33,
  y: 16,
  dayOfMonth: 4,
  timeOfDay: 1010,
})}`,
              );
            }
            const sleepStep = steps.find((step) => step.action === "sleep" || step.stepId === "sleep");
            if (sleepStep === undefined || slept) return;
            slept = true;
            // A RECORD WITHOUT A LEADING NEWLINE IS THE PREVIOUS LINE, and the reader reports one unreadable record for two
            // facts - so the arm appends the line break the fixture's own stream does not end on.
            appendFileSync(
              recordsPath,
              `\n${JSON.stringify({
                schema: "gamebuddy-host-player-script/v2",
                seq: sleepStep.seq,
                stepId: "sleep",
                action: "sleep",
                state: "succeeded",
                reasonCode: "sleeping",
                location: "FarmHouse",
                x: 10,
                y: 4,
                dayOfMonth: 4,
                timeOfDay: 2200,
              })}`,
            );
            // THE WORLD'S OWN MORNING, which is what S4 reads the rollover from: the Mod mints `day_started_day_<N>` and the
            // runner records the payload verbatim.
            onFact?.({ type: "world_fact", payload: { kind: "day_started", eventId: "day_started_day_5", day: 5 } });
            // HER OWN NIGHT, the other half of S3: the `sleep` receipt is the settlement the two nights are compared on.
            onFact?.({
              type: "execution_receipt",
              payload: {
                actionId: "sleep",
                state: "succeeded",
                reasonCode: "slept",
                observation: { inGameTime: "2200" },
                evidence: "location=FarmHouse;x=10;y=4",
              },
            });
          }, 2);
          return {
            client: { close: () => {} },
            runTurn: async () => {
              throw new Error("the runner injected text instead of speaking");
            },
            dispose: () => clearInterval(watcher),
          };
        },
        // THE WORLD THE TASK IS JUDGED IN, with the day's own coordinates published: a snapshot carrying no crop rows is a
        // purpose the judge can only call `unproven`, and this case is about a day that WAS judged and did not achieve.
        observe: async () => ripeSnapshot({ tile: { x: 30, y: 18 }, chests: [] }),
        now: (() => {
          let clock = 0;
          return () => (clock += 1_000);
        })(),
        pollMs: 0,
        dayWindowMs: 3_000,
      });
      return { report, printed };
    } finally {
      console.log = original;
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // ---- THE STOP IS STILL A STOP: today's cascade, pinned so the flag below is read as a choice and not as a default --------
  const stopped = (await driveTwoDays({ stopOnDayFail: true })).report;
  assert.equal(stopped.daysRun, 1, "a stop at day one pays for one day");
  assert.equal(stopped.days[1].state, "not_run");
  for (const sliceId of ["s3_night", "s4_memory"]) {
    const slice = stopped.slices.find((entry) => entry.slice === sliceId);
    assert.match(String(slice?.reasonCode), /^run_stopped_by:day_1:day_not_accepted$/u, `${sliceId} names the stop`);
  }

  // ---- THE DIAGNOSTIC MODE WALKS THE REQUESTED DAYS, AND THE VERDICT IS EXACTLY AS STRICT --------------------------
  const continued = (await driveTwoDays({ stopOnDayFail: true, continuePastDayFailure: true })).report;
  assert.equal(
    continued.state,
    "failed",
    "a run whose day one was not achieved is failed, whatever it measured after it",
  );
  assert.equal(continued.days[0].accepted, false, "and day one keeps the verdict it earned");
  assert.match(
    String(continued.reasonCode),
    /^day_purpose_not_achieved:1:not_achieved:/u,
    `the run's reason is day one's own, not the stop's: ${String(continued.reasonCode)}`,
  );
  assert.equal(continued.daysRun, 2, "both requested days were walked");
  assert.notEqual(
    continued.days[1].state,
    "not_run",
    "the day after the failure is measured rather than named as a day that never happened",
  );
  assert.equal(typeof continued.days[1].accepted, "boolean", "and it carries its own acceptance reading");
  for (const sliceId of ["s3_night", "s4_memory"]) {
    const slice = continued.slices.find((entry) => entry.slice === sliceId);
    assert.notEqual(slice?.state, "not_measured", `${sliceId} measured its own subject: ${JSON.stringify(slice)}`);
    assert.doesNotMatch(
      String(slice?.reasonCode),
      /^run_stopped_by:/u,
      `${sliceId} was not left unmeasured by a day it is not about`,
    );
  }
});

test("the continue-past-day-failure decision is read from the loop's env channel as well as the flag", () => {
  // THE LOOP PASSES ITS CHILD CHOICES THROUGH `GAMEBUDDY_*` ENV (`--days`, `--slices`, `--plan`), and this runner's parser only
  // takes key/value pairs, so a bare `--continue-past-day-failure` written into a loop request would reach nothing: the env is
  // the same one boolean in the place the loop can actually set it.
  const before = process.env.GAMEBUDDY_PAIRED_CONTINUE_PAST_DAY_FAIL;
  try {
    process.env.GAMEBUDDY_PAIRED_CONTINUE_PAST_DAY_FAIL = "1";
    assert.equal(readPairedOptions(["node", "runner.mjs"]).continuePastDayFailure, true);
    assert.equal(readPairedOptions(["node", "runner.mjs", "--continue-past-day-failure"]).continuePastDayFailure, true);
    process.env.GAMEBUDDY_PAIRED_CONTINUE_PAST_DAY_FAIL = "0";
    assert.equal(readPairedOptions(["node", "runner.mjs"]).continuePastDayFailure, false);
    delete process.env.GAMEBUDDY_PAIRED_CONTINUE_PAST_DAY_FAIL;
    assert.equal(readPairedOptions(["node", "runner.mjs"]).continuePastDayFailure, false, "absent is not requested");
  } finally {
    if (before === undefined) delete process.env.GAMEBUDDY_PAIRED_CONTINUE_PAST_DAY_FAIL;
    else process.env.GAMEBUDDY_PAIRED_CONTINUE_PAST_DAY_FAIL = before;
  }
});

test("non_task_life_probe does not inject default coop chore prompts on its free second day", async () => {
  const { allowDefaultCoopPromptChores } = await import(
    "./run-stardew-native-local-player-paired-companion-live-run.mjs"
  );
  const probe = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "non_task_life_probe",
  });
  assert.equal(probe.suppressSecondDayCoopPrompts, true);
  assert.equal(allowDefaultCoopPromptChores({ dayOf: 2, scenarioConfig: probe }), false);
  assert.equal(allowDefaultCoopPromptChores({ dayOf: 1, scenarioConfig: probe }), false);
  assert.equal(
    allowDefaultCoopPromptChores({
      dayOf: 2,
      scenarioConfig: resolvePairedScenarioConfig("paired_evening_leisure", {}),
    }),
    false,
    "a scripted scenario that disables default coop prompts does so on every day, not only day one",
  );
  assert.equal(
    allowDefaultCoopPromptChores({
      dayOf: 2,
      scenarioConfig: resolvePairedScenarioConfig(null, {}),
    }),
    true,
    "the default paired scenario keeps its day-two coop lines",
  );
});
