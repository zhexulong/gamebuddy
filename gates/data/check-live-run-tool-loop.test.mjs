// red-proof: inject a synthetic run root whose refusals repeat one code past the ceiling -> exit 1 naming the streak; a run diffing a committed baseline -> exit 1 naming the field; and a receipt answering a wild twig with a player-fixture action -> `natural_litter_is_only_cleared_by_an_action_that_declares_it` failed around the offender
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  REPEAT_CEILING,
  boughtSeedAndSowedNothingCheck,
  dayTaskStartedCheck,
  countPlanRefusals,
  longestRepeatStreak,
  planReadingCheck,
  planRefusalCheck,
  ranOutOfSeedCheck,
  readDayReports,
  readToolLoop,
  seedStillInHandCheck,
  boughtAndStillRanOutCheck,
  spreadRefusalCheck,
} from "./check-live-run-tool-loop.mjs";

const receipt = (actionId, state, reasonCode = null) => ({ actionId, state, reasonCode, atMs: 0 });

/** A run directory holding exactly the receipts a case declares; the gate reads `trace/timeline.jsonl`. */
function runWith(receipts) {
  const dir = mkdtempSync(join(tmpdir(), "tool-loop-"));
  mkdirSync(join(dir, "trace"), { recursive: true });
  writeFileSync(
    join(dir, "trace", "timeline.jsonl"),
    `${receipts.map((entry) => JSON.stringify({ type: "execution_receipt", atMs: 1, payload: entry })).join("\n")}\n`,
    "utf8",
  );
  return dir;
}

test("the gate names the looped action and code, and fails at the ceiling", () => {
  // MEASURED 2026-12-04 (`multiplayer-loop-dd3a784b`): seventeen nodes queued, every one refused `no_reachable_approach`.
  const streak = Array.from({ length: 17 }, () => receipt("cut_weeds", "rejected", "no_reachable_approach"));
  const dir = runWith(streak);
  try {
    const reading = readToolLoop(dir);
    assert.deepEqual(
      { actionId: reading.streak.actionId, reasonCode: reading.streak.reasonCode, length: reading.streak.length },
      { actionId: "cut_weeds", reasonCode: "no_reachable_approach", length: 17 },
      "the streak is named by the action and the code, so a reader knows which pair to fix",
    );
    assert.equal(reading.checks[0].status, "failed");
    assert.match(reading.checks[0].detail, /one blocker, read that many times/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a few ways in is not a loop, and a success resets the count", () => {
  const few = Array.from({ length: REPEAT_CEILING - 1 }, () =>
    receipt("till_soil", "rejected", "no_standing_tile:unreachable"),
  );
  const dir = runWith(few);
  try {
    assert.equal(readToolLoop(dir).checks[0].status, "passed", "four attempts is 'she tried a few ways in'");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const recovered = [
    ...Array.from({ length: 4 }, () => receipt("till_soil", "rejected", "no_standing_tile:unreachable")),
    receipt("till_soil", "succeeded"),
    ...Array.from({ length: 4 }, () => receipt("till_soil", "rejected", "no_standing_tile:unreachable")),
  ];
  const second = runWith(recovered);
  try {
    assert.equal(
      longestRepeatStreak(recovered.map((entry) => Object.freeze(entry))).length,
      4,
      "an episode that ended in a success is not continued by the next one",
    );
    assert.equal(readToolLoop(second).checks[0].status, "passed");
  } finally {
    rmSync(second, { recursive: true, force: true });
  }
});

test("a plan refused for adding no node is a failed run, and a run without sessions is unmeasured", () => {
  const refused = planRefusalCheck({ files: 6, refusals: 2 });
  assert.equal(refused.status, "failed");
  assert.match(refused.detail, /loop matched nothing/u);
  assert.equal(planRefusalCheck({ files: 6, refusals: 0 }).status, "passed");
  assert.equal(
    planRefusalCheck(null).status,
    "unmeasured",
    "a run that kept no session cannot answer, and must not read as a pass",
  );
});

test("the refusal count walks the run's own runtime-root and counts both spellings", () => {
  const dir = mkdtempSync(join(tmpdir(), "tool-loop-plan-"));
  try {
    mkdirSync(join(dir, "runtime-root", "contexts", "a", "sessions"), { recursive: true });
    writeFileSync(
      join(dir, "runtime-root", "contexts", "a", "sessions", "s.jsonl"),
      `${JSON.stringify({ text: "refused: plan_script_empty_no_builder_call" })}\n` +
        `${JSON.stringify({ text: "refused: plan_script_empty_no_node_added:rows" })}\n` +
        `${JSON.stringify({ text: "plan_script_empty_no_node_added:seeds" })}\n`,
      "utf8",
    );
    const counted = countPlanRefusals(dir);
    assert.deepEqual({ ...counted }, { files: 1, refusals: 3, withoutReads: 3 });
    assert.equal(planRefusalCheck(counted).status, "failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one toolResult repeating the refusal code in reasonCode, refusal.code, details and thinking counts as ONE refusal", () => {
  const dir = mkdtempSync(join(tmpdir(), "tool-loop-plan-dedupe-"));
  try {
    mkdirSync(join(dir, "runtime-root", "contexts", "a", "sessions"), { recursive: true });
    const refusalPayload = {
      planStatus: "refused",
      accepted: false,
      reasonCode: "plan_script_empty_no_builder_call:rows=waterTargets:0",
      refusal: { code: "plan_script_empty_no_builder_call", subject: "rows=waterTargets:0" },
      snapshotReads: { collections: ["waterTargets[0]"] },
    };
    const toolResultLine = JSON.stringify({
      type: "message",
      message: {
        role: "toolResult",
        toolName: "stardew_plan_work",
        content: [{ type: "text", text: JSON.stringify(refusalPayload) }],
        details: { result: refusalPayload },
      },
    });
    const assistantQuoteLine = JSON.stringify({
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking: "刚才被 plan_script_empty_no_builder_call 拒了一次" }],
      },
    });
    writeFileSync(
      join(dir, "runtime-root", "contexts", "a", "sessions", "s.jsonl"),
      `${toolResultLine}\n${assistantQuoteLine}\n`,
      "utf8",
    );
    const counted = countPlanRefusals(dir);
    assert.deepEqual({ ...counted }, { files: 1, refusals: 1, withoutReads: 0 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a streak reports the distinct causes its own details name", () => {
  // MEASURED 2026-12-04 (multiplayer-loop-daac2b6a): twelve consecutive water_crop refusals under
  // crop_target_unavailable, every one of them reason=crop_already_watered - so the reading has to name the cause, or a
  // reader hunts the wrong blocker.
  const receipts = Array.from({ length: 12 }, () =>
    Object.freeze({
      actionId: "water_crop",
      state: "rejected",
      reasonCode: "crop_target_unavailable",
      detail: "target=52,32;reason=crop_already_watered;remedy=reobserve_the_target_family",
      atMs: 0,
    }),
  );
  const streak = longestRepeatStreak(receipts);
  assert.equal(streak.length, 12);
  assert.deepEqual([...streak.causes], ["crop_already_watered"]);
});

test("a run with no readable timeline is blocked, never passed", () => {
  const dir = mkdtempSync(join(tmpdir(), "tool-loop-empty-"));
  try {
    const reading = readToolLoop(dir);
    assert.match(String(reading.blocked), /no_receipts_at/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a refusal about the request itself is not a world blocker", () => {
  const terminal = Array.from({ length: 9 }, () => receipt("chop_tree", "rejected", "tool_not_selected"));
  const dir = runWith(terminal);
  try {
    const reading = readToolLoop(dir);
    assert.equal(reading.refusals, 9, "the population still counts them");
    assert.equal(reading.streak.length, 0, "but they cannot be a loop of one blocker");
    assert.equal(reading.checks[0].status, "passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty-plan refusal that names no collection is the one the gate fails on", () => {
  // MEASURED `multiplayer-loop-5b8e09e7`: five refusals, every one of them `{planStatus:"refused",reasonCode,dropped:[]}`
  // with no `snapshotReads`, while the compiler had recorded what each loop touched. The gate reads the field's presence,
  // not whether the list is empty: a script that reads nothing honestly answers `collections: []`, and that is not this.
  const dir = mkdtempSync(join(tmpdir(), "tool-loop-reads-"));
  try {
    mkdirSync(join(dir, "runtime-root", "contexts", "a", "sessions"), { recursive: true });
    const session = join(dir, "runtime-root", "contexts", "a", "sessions", "s.jsonl");
    writeFileSync(
      session,
      `${JSON.stringify({ text: '{"planStatus":"refused","reasonCode":"plan_script_empty_no_builder_call"}' })}\n`,
      "utf8",
    );
    const silent = countPlanRefusals(dir);
    assert.deepEqual({ ...silent }, { files: 1, refusals: 1, withoutReads: 1 });
    assert.equal(
      planReadingCheck(silent).status,
      "failed",
      "a refusal that names no collection is a guess left to the model",
    );

    writeFileSync(
      session,
      `${JSON.stringify({
        text: '{"planStatus":"refused","reasonCode":"plan_script_empty_no_builder_call","snapshotReads":{"collections":["weedTargets[0]"],"collectionsCount":1}}',
      })}\n`,
      "utf8",
    );
    const answered = countPlanRefusals(dir);
    assert.deepEqual({ ...answered }, { files: 1, refusals: 1, withoutReads: 0 });
    assert.equal(planReadingCheck(answered).status, "passed", "the answer names the family its loop missed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a day whose task was never begun is named, and a day that put one of its actions into the world passes", async () => {
  const { dayTaskStartedCheck } = await import("./check-live-run-tool-loop.mjs");
  const report = (taskId, expected, attempted, accepted = false) => ({
    dayOf: 1,
    taskId,
    accepted,
    expected,
    attempted,
    neverAttempted: expected.filter((action) => !attempted.includes(action)),
  });

  // `multiplayer-loop-40154cce` day 2, word for word: the task asked for `fish_here` and she spent the day watering the
  // previous day's strip. `refusedReceipts` and `limitingFactors` were both empty - nothing refused her.
  const fishingDay = report(
    "a_fish_from_the_water",
    ["fish_here"],
    ["move_to_tile", "enter_exit", "water_crop", "refill_watering_can"],
  );
  const failed = dayTaskStartedCheck([
    report("clear_and_plant_long_patch", ["till_soil"], ["till_soil", "plant_seed"]),
    fishingDay,
  ]);
  assert.equal(failed.status, "failed");
  assert.match(failed.detail, /a_fish_from_the_water: expected=fish_here/u);
  assert.match(failed.detail, /attempted=move_to_tile/u);

  // The other direction: one of the task's OWN actions reached the world, so the day was begun even though it was not
  // achieved - a day she tried and lost is a different defect from a day she never started.
  const begun = dayTaskStartedCheck([report("a_fish_from_the_water", ["fish_here"], ["fish_here"])]);
  assert.equal(begun.status, "passed");

  // And an achieved day is begun by definition, whatever the attempt list says.
  assert.equal(dayTaskStartedCheck([report("a_fish_from_the_water", ["fish_here"], [], true)]).status, "passed");

  // No day reports at all is unmeasured, never a green pass.
  assert.equal(dayTaskStartedCheck([]).status, "unmeasured");
});

test("a day nobody could have begun because the opening pass could not decide it says so", async () => {
  const { dayTaskStartedCheck } = await import("./check-live-run-tool-loop.mjs");
  // `multiplayer-loop-40154cce`: `paired_opening_world` printed `feasible 12 · undecided 9 (… a_fish_from_the_water …)`,
  // and day 2 was then assigned that very task. Without the opening line the gate can only say "never begun", which reads
  // as the companion's fault; with it the reader knows the chooser handed her a task nothing could start.
  const report = {
    dayOf: 2,
    taskId: "a_fish_from_the_water",
    accepted: false,
    expected: ["fish_here"],
    attempted: ["water_crop"],
    neverAttempted: ["fish_here"],
    openingUndecided: true,
  };
  const withCause = dayTaskStartedCheck([report]);
  assert.equal(withCause.status, "failed");
  assert.match(withCause.detail, /the opening pass could not decide this task/u);

  const withoutCause = dayTaskStartedCheck([{ ...report, openingUndecided: false }]);
  assert.equal(withoutCause.status, "failed");
  assert.doesNotMatch(withoutCause.detail, /opening pass/u);
});

test("a_day_that_ran_out_of_seed_and_bought_none_is_named_by_its_own_arithmetic", () => {
  // `multiplayer-loop-73b4a9ec` day 1: `25/60`, `tilled_not_sown:35`, both ledgers `left=0`, `refusedReceipts: []`, and no
  // `shop_purchase` anywhere. Nothing refused her and the world published a seller, so the day stopped rather than ran out.
  const stuck = (bought) => [
    {
      dayOf: 1,
      accepted: false,
      unsown: 35,
      seedLedgersLeftZero: 2,
      expected: [],
      attempted: ["till_soil", "plant_seed"],
      neverAttempted: [],
      begun: true,
    },
  ];
  const withNoPurchase = ranOutOfSeedCheck(stuck(), [
    receipt("till_soil", "succeeded"),
    receipt("plant_seed", "succeeded"),
  ]);
  assert.equal(withNoPurchase.status, "failed");
  assert.match(withNoPurchase.reading, /day 1 · unsown 35 · seed ledgers at zero 2 · shop_purchase 0/u);
  // SAYS WHAT WOULD HAVE BEEN DIFFERENT: the shop is published, so this is a stop and not a shortage.
  assert.match(withNoPurchase.detail, /stopped rather than ran out/u);
  // A purchase anywhere in the run answers the question the other way.
  const bought = ranOutOfSeedCheck(stuck(), [receipt("shop_purchase", "succeeded")]);
  assert.equal(bought.status, "passed");
  // A day that never tilled ground (a fishing day) has no such arithmetic and is not a pass.
  const noArithmetic = ranOutOfSeedCheck(
    [
      {
        dayOf: 2,
        accepted: false,
        unsown: null,
        seedLedgersLeftZero: 0,
        expected: [],
        attempted: [],
        neverAttempted: [],
        begun: false,
      },
    ],
    [],
  );
  assert.equal(noArithmetic.status, "not_measured");
  assert.equal(ranOutOfSeedCheck(null, []).status, "not_measured");
});

/** A day's own arithmetic, as the gate's reader builds it from a `day_report`'s limits. */
function dayReport({ dayOf, unsown, sown, bought, held, accepted = false }) {
  const ledger = `seed_ledger:(O)472:sown=${String(sown)};bought=${String(bought)};left=${String(held)}`;
  return {
    dayOf,
    accepted,
    unsown,
    sown,
    heldSeed: held,
    seedLedgersBought: bought > 0 ? 1 : 0,
    seedLedgersLeftZero: held === 0 ? 1 : 0,
    limits: unsown > 0 ? [ledger, `tilled_not_sown:${String(unsown)}`] : [ledger],
  };
}

test("a day that bought seed and sowed none is red, and it names what she held", () => {
  // MEASURED `multiplayer-loop-6a7277a4` day 1: tilled 60, bought 35, held 50, sown 0.
  const reading = boughtSeedAndSowedNothingCheck([dayReport({ dayOf: 1, unsown: 60, sown: 0, bought: 35, held: 50 })]);
  assert.equal(reading.status, "failed");
  assert.match(reading.reading, /held 50/u);
  assert.match(reading.reading, /sown 0/u);
});

test("a day that bought seed and sowed some of it took the step", () => {
  assert.equal(
    boughtSeedAndSowedNothingCheck([dayReport({ dayOf: 1, unsown: 4, sown: 56, bought: 35, held: 0 })]).status,
    "passed",
  );
});

test("a day that bought nothing is the other question's, and an achieved day is nobody's", () => {
  assert.equal(
    boughtSeedAndSowedNothingCheck([dayReport({ dayOf: 1, unsown: 35, sown: 25, bought: 0, held: 0 })]).status,
    "not_measured",
  );
  assert.equal(
    boughtSeedAndSowedNothingCheck([dayReport({ dayOf: 1, unsown: 0, sown: 60, bought: 35, held: 0, accepted: true })])
      .status,
    "not_measured",
  );
  assert.equal(boughtSeedAndSowedNothingCheck(null).status, "not_measured");
});

test("the structured action list beats the prose when the prose has no attempted clause", () => {
  // MEASURED `multiplayer-loop-8767855b` day 1: `actions: [till_soil, plant_seed, …]` and a purpose detail carrying only
  // the count and the ledger - so a reader that parsed the prose called a 53-tilled, 48-sown day "never begun".
  const root = mkdtempSync(join(tmpdir(), "tool-loop-actions-"));
  try {
    mkdirSync(join(root, "trace"), { recursive: true });
    const report = {
      type: "day_report",
      atMs: 1,
      payload: {
        dayOf: 1,
        accepted: false,
        expectedActions: ["till_soil", "plant_seed", "fish_here"],
        actions: ["till_soil", "plant_seed"],
        purpose: {
          taskId: "clear_and_plant_long_patch",
          detail: "48/60 tiles in the window tilled and sown (sown 48, tilled 53 …)",
        },
      },
    };
    writeFileSync(join(root, "trace", "timeline.jsonl"), `${JSON.stringify(report)}\n`);
    const [read] = readDayReports(root);
    assert.deepEqual([...read.attempted], ["till_soil", "plant_seed"]);
    assert.deepEqual(
      [...read.neverAttempted],
      ["fish_here"],
      "never attempted is expected minus taken, not a prose clause",
    );
    assert.equal(
      dayTaskStartedCheck([read]).status,
      "passed",
      "the task was begun: two of its actions reached the world",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a report with no actions array still reads its prose", () => {
  const root = mkdtempSync(join(tmpdir(), "tool-loop-prose-"));
  try {
    mkdirSync(join(root, "trace"), { recursive: true });
    const report = {
      type: "day_report",
      atMs: 1,
      payload: {
        dayOf: 2,
        accepted: false,
        expectedActions: ["fish_here"],
        purpose: {
          taskId: "a_fish_from_the_water",
          detail: "attempted move_to_tile, water_crop · never attempted fish_here",
        },
      },
    };
    writeFileSync(join(root, "trace", "timeline.jsonl"), `${JSON.stringify(report)}\n`);
    const [read] = readDayReports(root);
    assert.deepEqual([...read.attempted], ["move_to_tile", "water_crop"]);
    assert.deepEqual([...read.neverAttempted], ["fish_here"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a day that ended holding seed with ground ready is named, with the clock beside it", () => {
  // MEASURED `multiplayer-loop-a998908a` day 1: tilled 59, sown 10, left=5, and every plant_seed it sent succeeded - the
  // last one two minutes into a 648 s day.
  const report = Object.freeze({ dayOf: 1, accepted: false, unsown: 49, seedLedgersLeftHeld: 5, finalGameTime: 1830 });
  const reading = seedStillInHandCheck([report]);
  assert.equal(reading.status, "failed");
  assert.match(reading.reading, /day 1 · unsown 49 · seed still held 5 · finalGameTime 1830/u);
});

test("a day whose bag was empty is a supply question, not this gate's", () => {
  const reading = seedStillInHandCheck([
    Object.freeze({ dayOf: 1, accepted: false, unsown: 35, seedLedgersLeftHeld: 0 }),
  ]);
  assert.equal(reading.status, "passed");
});

test("a day with no unsown ground is not measured, and neither is a run without a report", () => {
  // THE SECOND SHAPE, MEASURED `multiplayer-loop-a87fcb34` day 1: `56/60 tiles in the window tilled and sown`, `sown 56,
  // tilled 56`, `seed_ledger:(O)472:sown=56;bought=45;left=4` and NO `tilled_not_sown` line - so the original population
  // answered `not_measured` about a day that stopped four tiles and four seeds short.
  const stoppedShort = seedStillInHandCheck([
    Object.freeze({
      dayOf: 1,
      accepted: false,
      unsown: null,
      window: Object.freeze({ sown: 56, declared: 60 }),
      seedLedgersLeftHeld: 4,
      finalGameTime: 2100,
    }),
  ]);
  assert.equal(stoppedShort.status, "failed", "a day that stopped short of its window holding seed is named");
  assert.match(stoppedShort.reading, /window 56\/60/u);
  assert.match(stoppedShort.reading, /seed still held 4/u);
  // AND A FULL WINDOW IS NOT A SHORTFALL, even with seed left in the bag for tomorrow.
  assert.equal(
    seedStillInHandCheck([
      Object.freeze({
        dayOf: 2,
        accepted: true,
        unsown: null,
        window: Object.freeze({ sown: 60, declared: 60 }),
        seedLedgersLeftHeld: 4,
        finalGameTime: 2100,
      }),
    ]).status,
    "not_measured",
    "a day that met its window is not a seed shortfall",
  );
  assert.equal(
    seedStillInHandCheck([Object.freeze({ dayOf: 1, accepted: true, unsown: 0, seedLedgersLeftHeld: 9 })]).status,
    "not_measured",
  );
  assert.equal(
    seedStillInHandCheck([Object.freeze({ dayOf: 2, accepted: false, unsown: 0, seedLedgersLeftHeld: 9 })]).status,
    "not_measured",
  );
  assert.equal(seedStillInHandCheck(null).status, "not_measured");
});

test("a refusal repeated across requests is told apart from one plan reading the same blocker", () => {
  // MEASURED multiplayer-loop-a998908a: move_to_tile:native_path_ended x9 across 9 request(s), and earlier in the same
  // run cut_weeds:insufficient_stamina x7. Each plan was refused once and stopped nothing, which the per-plan bail-out
  // cannot see - and a bare count reads exactly like one plan meeting one blocker ten times.
  const spread = Array.from({ length: 6 }, (_, index) => ({
    actionId: "move_to_tile",
    state: "rejected",
    reasonCode: "native_path_ended",
    detail: null,
    requestId: `request_${String(index)}`,
    atMs: index,
  }));
  const onePlan = spread.map((row) => ({ ...row, requestId: "request_one" }));
  assert.equal(longestRepeatStreak(spread).requests, 6, "six requests carried six refusals");
  assert.equal(longestRepeatStreak(onePlan).requests, 1, "one request carried all six");
  assert.equal(longestRepeatStreak(spread).length, 6);
});

test("one refusal spread over several plans is named, and a single plan grinding is left to the per-plan check", () => {
  // MEASURED multiplayer-loop-a998908a: move_to_tile:native_path_ended x9 across 9 requests - each plan refused once, so
  // the per-plan bail-out (ceiling two inside one plan) never fires and a day can spend a third of its dispatches on it.
  const receipt = (index) => ({
    actionId: "move_to_tile",
    state: "rejected",
    reasonCode: "native_path_ended",
    detail: null,
    requestId: `request_${String(index)}`,
    atMs: index,
  });
  const spread = Array.from({ length: 5 }, (_, index) => receipt(index));
  const onePlan = spread.map((row) => ({ ...row, requestId: "request_one" }));
  const short = spread.slice(0, 3);
  assert.equal(spreadRefusalCheck(spread).status, "failed");
  assert.match(spreadRefusalCheck(spread).reading, /x5 across 5 request\(s\)/u);
  assert.equal(spreadRefusalCheck(onePlan).status, "passed", "one plan carrying them all is the per-plan check's job");
  assert.equal(
    spreadRefusalCheck(short).status,
    "passed",
    "under the ceiling a reader may still call it trying a few ways",
  );
  assert.equal(spreadRefusalCheck(null).status, "not_measured");
});

/**
 * The pair this gate reads is "the bag was filled" and "it was empty with prepared ground left". The real member is
 * `multiplayer-loop-91105daa` day 1: 39/60, `bought=24`, `left=0`, `tilled_not_sown:18`.
 */
const boughtAndRanOutDay = (overrides = {}) =>
  Object.freeze({
    dayOf: 1,
    accepted: false,
    unsown: 18,
    window: Object.freeze({ sown: 39, declared: 60 }),
    seedLedgersBought: 1,
    seedLedgersLeftHeld: 0,
    seedLedgersLeftZero: 1,
    ...overrides,
  });

test("a day that filled the bag and still ran dry with ground left is named with its own numbers", () => {
  const reading = boughtAndStillRanOutCheck([boughtAndRanOutDay()]);
  assert.equal(reading.status, "failed");
  assert.match(reading.reading, /day 1 · 1 ledger\(s\) filled · left 0 · unsown 18 · window 39\/60/u);
});

test("a day that still holds seed is the seed-in-hand gate's finding, not this one", () => {
  const reading = boughtAndStillRanOutCheck([boughtAndRanOutDay({ seedLedgersLeftHeld: 4 })]);
  assert.equal(reading.status, "not_measured");
});

test("a day that never bought belongs to the zero-purchase gate", () => {
  const reading = boughtAndStillRanOutCheck([boughtAndRanOutDay({ seedLedgersBought: 0 })]);
  assert.equal(reading.status, "not_measured");
});

test("no day report at all measures nothing rather than passing", () => {
  assert.equal(boughtAndStillRanOutCheck(null).status, "not_measured");
});

test("a day that tilled the window and obtained no seed at all is not 'still held seed'", () => {
  // MEASURED round 95e6d4a2 (2026-12-08) day 1: `0/60 tiles … tilled and sown`, `tilled_not_sown:60`, `nothing_sown`, and NO
  // `seed_ledger` line at all - she never held seed and never bought any. `ranOutOfSeedCheck` answered `passed` with
  // "every day that left ground tilled still held seed, or bought what it needed", which is the opposite of the report.
  // The mechanism: `seedLedgersLeftZero === 0` was read as "not out of seed" when it means "no ledger", and those are two
  // different facts - a day with no ledger is a day nobody can say she was short of, because she never had any.
  const noLedger = [
    {
      dayOf: 1,
      accepted: false,
      unsown: 60,
      sown: 0,
      seedLedgersLeftZero: 0,
      seedLedgersBought: 0,
      heldSeed: null,
      expected: [],
      attempted: ["till_soil"],
      neverAttempted: [],
      begun: true,
    },
  ];
  const verdict = ranOutOfSeedCheck(noLedger, [receipt("till_soil", "succeeded")]);
  assert.equal(verdict.status, "failed", "a day that never held seed cannot be the day that still held some");
  // THE WORDS SAY WHAT THE REPORT CAN SAY. MEASURED round 95e6d4a2: the run held 15 parsnip seeds in slot 7 in every one of
  // 776 snapshots, so "never held seed" is a claim the report cannot make - it has no ledger, which is a fact about the report
  // and not about her pack.
  assert.match(verdict.detail, /cannot say she was short of seed/u);
  assert.doesNotMatch(verdict.detail, /never held or bought seed/u);
  // A purchase anywhere in the run still answers the other way: she obtained seed, so the day is about her plan, not the supply.
  assert.equal(ranOutOfSeedCheck(noLedger, [receipt("shop_purchase", "succeeded")]).status, "passed");
  // A day WITH a ledger at zero keeps the reading it had.
  const withLedger = [{ ...noLedger[0], seedLedgersLeftZero: 2, seedLedgersBought: 1, heldSeed: 0 }];
  const ledgerVerdict = ranOutOfSeedCheck(withLedger, [receipt("till_soil", "succeeded")]);
  assert.equal(ledgerVerdict.status, "failed");
  assert.match(ledgerVerdict.detail, /stopped rather than ran out/u);
});
