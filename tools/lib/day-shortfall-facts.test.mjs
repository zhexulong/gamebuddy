import assert from "node:assert/strict";
import test from "node:test";
import { readDayShortfallFacts } from "./day-shortfall-facts.mjs";
import { judgeTaskPurpose, purposeReceipts } from "./task-purpose.mjs";

/**
 * THE DAY'S SHORTFALL HAS ONE OWNER, AND IT IS NOT THE JUDGE.
 *
 * <p>
 * The defect this holds shut was a WIRE, not a wrong number: the paired live runner handed the judge's own verdict into
 * the fake player's chat - `morningStallNudgeLines(taskSentence, livePurpose?.limitingFactors)` at the stall wake and
 * again at the restatement, and `dayCanNoLongerFinish(livePurpose?.limitingFactors)` between them. Once a grading
 * criterion's aggregates could reach her ear, every later attempt to explain a short day invented a grader-only fact to
 * put there (`tilled_not_sown`, a seed ledger, and a `largest_rectangle:4x7` that was retracted from the record).
 * </p>
 * <p>
 * THE FIX IS ONE ACCESSOR: `readDayShortfallFacts({ taskId, receipts, observations })` states what the day itself was
 * short of, from receipts and observations, and the runner reads that instead of the verdict. The judge derives its own
 * `limitingFactors` FROM THE SAME CALL, so the two readings cannot become two spellings of one day - which is what
 * these cases pin. Every literal below was captured from the implementation BEFORE the move (the pre-fix
 * `task-purpose.mjs` at `794c6c5f2`, its facts computed inside the judge) and is unchanged by it: the strings are the
 * facts, and a fact that changes is a decision, not a refactor.
 * </p>
 * <p>
 * AND THE FIXTURES ARE THE PRODUCT'S OWN. Every receipt below is built in one of its action's declared terminal shapes
 * and then put through `purposeReceipts`, the Host-contract admission the judge uses: a fixture the contract refuses
 * would make every assertion here a reading about this file instead of about the day. One fixture carries a receipt
 * that is refused ON PURPOSE - `tile_proof_refused:<n>` is a fact about the day, so it needs one.
 * </p>
 *
 * red-proof: history  `794c6c5f2`'s `tools/lib/task-purpose.mjs` (kept at `scratch/prefix/` when this was written)
 *            through `readDayShortfallFacts`'s fixtures: the arrays are byte-identical, and the same fixtures through
 *            the pre-fix VERDICT are the same arrays - so the move changed no string. Injecting
 *            `livePurpose?.limitingFactors` back at the runner's wake site turns
 *            `gates/product/check-oracle-isolation.mjs` red naming `tools/run-stardew-native-local-player-paired-companion-live-run.mjs`
 *            and `limitingFactors` (tools/lib/day-shortfall-facts.test.mjs)
 */

/** A receipt in the shape a run's fact log yields: action, terminal, and the Mod's evidence block. */
const receipt = (actionId, detail, reasonCode, state = "succeeded") =>
  Object.freeze({ actionId, state, reasonCode, evidence: Object.freeze({ detail }) });

/** A tile the day's own Hoe settled: the four keys of `till_soil`'s `soil_already_tilled` terminal. */
const TILLED = (x, y, location = "Farm") =>
  receipt(
    "till_soil",
    `location=${location};target=${String(x)},${String(y)};before=HoeDirt;settled_by=engine_flag:hoedirt=present`,
    "soil_already_tilled",
  );

/** One sowing, with the pack's count before and after it: the shape `plant_seed`'s postcondition declares. */
const SOWN = (x, y, before, after) =>
  receipt(
    "plant_seed",
    `location=Farm;target=soil_01;tile=${String(x)},${String(y)};item=(O)472;crop=Parsnip;` +
      `inventory_before=${String(before)};inventory_after=${String(after)}`,
    "seed_planted",
  );

/** A `till_soil` that came back `succeeded` and does not carry the postcondition it claims: the refused case. */
const REFUSED_TILL = (x, y) => receipt("till_soil", `target=${String(x)},${String(y)}`, "soil_tilled");

/** A rectangle of tiles, as `[x, y]` pairs - the strip `clear_and_plant_long_patch` is given. */
const rectangle = (width, height, originX = 12, originY = 4) => {
  const points = [];
  for (let x = 0; x < width; x += 1) for (let y = 0; y < height; y += 1) points.push([originX + x, originY + y]);
  return points;
};

const STRIP = rectangle(3, 20);
const sownTiles = (points, heldAfter) =>
  points.flatMap(([x, y]) => [TILLED(x, y), SOWN(x, y, heldAfter + 1, heldAfter)]);
const onlyTilled = (points) => points.map(([x, y]) => TILLED(x, y));

/**
 * One fixture per shape the strings can take, with the array the pre-fix implementation produced for it.
 *
 * `expected` is the pinned fact list; a case with `expected: null` is a day whose VERDICT carries no limits at all and
 * whose facts are asserted on their own.
 */
const FIXTURES = Object.freeze([
  {
    label: "three tiles turned and never sown, one refused",
    taskId: "clear_and_plant_long_patch",
    receipts: [
      ...sownTiles(STRIP.slice(0, 51), 54),
      ...onlyTilled([
        [20, 4],
        [21, 4],
        [22, 4],
      ]),
      REFUSED_TILL(30, 30),
    ],
    observations: null,
    refused: 1,
    expected: ["seed_ledger:(O)472:sown=51;bought=0;left=54", "tile_proof_refused:1", "tilled_not_sown:3"],
  },
  {
    label: "a strip sown short with seed in the bag",
    taskId: "clear_and_plant_long_patch",
    receipts: sownTiles(STRIP.slice(0, 51), 54),
    observations: null,
    refused: 0,
    expected: ["seed_ledger:(O)472:sown=51;bought=0;left=54", "seed_held_unplanted:54@51/60"],
  },
  {
    label: "a spent bag with a counter open",
    taskId: "clear_and_plant_long_patch",
    receipts: [
      ...sownTiles(STRIP.slice(0, 2), 0),
      ...onlyTilled([
        [12, 6],
        [12, 7],
        [12, 8],
      ]),
    ],
    observations: { location: "Farm", hhmm: 1100, seedSupply: [{ displayName: "Pierre", openNow: true }] },
    refused: 0,
    expected: ["seed_ledger:(O)472:sown=2;bought=0;left=0", "tilled_not_sown:3", "seed_supply:Pierre@1100"],
  },
  {
    label: "a spent bag nobody looked at",
    taskId: "clear_and_plant_long_patch",
    receipts: [
      ...sownTiles(STRIP.slice(0, 2), 0),
      ...onlyTilled([
        [12, 6],
        [12, 7],
        [12, 8],
      ]),
    ],
    observations: null,
    refused: 0,
    expected: ["seed_ledger:(O)472:sown=2;bought=0;left=0", "tilled_not_sown:3", "seed_supply:not_observed"],
  },
  {
    label: "ground turned and nothing sown",
    taskId: "clear_and_plant_long_patch",
    receipts: onlyTilled(STRIP.slice(0, 3)),
    observations: null,
    refused: 0,
    expected: ["tilled_not_sown:3", "nothing_sown"],
  },
  {
    label: "a plot with no watering and nothing bought",
    taskId: "buy_seeds_and_expand_plot",
    receipts: [SOWN(12, 4, 2, 1)],
    observations: null,
    refused: 0,
    expected: ["plot_short:20", "nothing_bought", "seed_ledger:(O)472:sown=1;bought=0;left=1"],
  },
  {
    label: "a strip laid the whole way",
    taskId: "clear_and_plant_long_patch",
    receipts: sownTiles(STRIP, 54),
    observations: null,
    refused: 0,
    expected: null,
  },
]);

test("every fixture is a receipt its own contract admits, and the refused one is refused on purpose", () => {
  for (const fixture of FIXTURES) {
    const { admitted, refused, unfinished } = purposeReceipts(fixture.receipts);
    assert.equal(
      refused.length,
      fixture.refused,
      `${fixture.label}: the Host contract admits ${admitted.length} of ${fixture.receipts.length} receipts and refuses ` +
        `${refused.length}, and this fixture is declared with ${fixture.refused} - a fixture the contract refuses proves ` +
        "nothing about the day (asserted through `purposeReceipts`, the admission the judge itself uses)",
    );
    assert.deepEqual(unfinished, [], `${fixture.label}: no fixture claims an action whose postcondition is further on`);
  }
});

test("a_day_s_shortfall_is_the_same_array_from_the_verdict_and_from_the_accessor", () => {
  for (const fixture of FIXTURES) {
    if (fixture.expected === null) continue;
    const asked = readDayShortfallFacts(fixture);
    assert.deepEqual(asked, fixture.expected, `${fixture.label}: the accessor states the pre-fix facts, in that order`);
    assert.deepEqual(
      judgeTaskPurpose(fixture.taskId, fixture.receipts, fixture.observations).limitingFactors,
      asked,
      `${fixture.label}: the verdict's limits ARE the accessor's array - one fact, one spelling, and the runner reads ` +
        "the same call the judge does",
    );
  }
});

test("a_day_that_reached_its_strip_publishes_no_limit_while_its_facts_are_still_readable", () => {
  const fixture = FIXTURES.find((candidate) => candidate.expected === null);
  const verdict = judgeTaskPurpose(fixture.taskId, fixture.receipts, fixture.observations);
  assert.equal(verdict.state, "achieved", "the fixture is a full 3x20 strip, tilled and sown");
  assert.deepEqual(
    verdict.limitingFactors,
    [],
    "nothing limited a day that reached every tile it could make ready, and a ledger here would invite a reader to look " +
      "for the catch",
  );
  assert.deepEqual(
    readDayShortfallFacts(fixture),
    ["seed_ledger:(O)472:sown=60;bought=0;left=54"],
    "the FACT is still what it is - the day spent six seeds and holds fifty-four - and the verdict's empty list is a " +
      "statement about the verdict, not about the day",
  );
});

test("a_day_nothing_can_judge_owes_no_fact_and_the_accessor_says_so_by_name", () => {
  // A gap day and a task nobody declared are the two ways a day has no criterion to be short of: the verdict answers
  // `unjudged`/`unproven` and carries no `limitingFactors` at all, while the accessor answers an EMPTY READING.
  const gapDay = { taskId: "home_and_hearth", receipts: [TILLED(12, 4)], observations: null };
  const gapVerdict = judgeTaskPurpose(gapDay.taskId, gapDay.receipts, gapDay.observations);
  assert.equal(gapVerdict.state, "unjudged");
  assert.equal(
    Object.hasOwn(gapVerdict, "limitingFactors"),
    false,
    "a gap day's verdict has no limits to publish, and an empty array there would read as 'nothing limited it'",
  );
  assert.deepEqual(readDayShortfallFacts(gapDay), [], "the day itself owes no fact either");

  const undeclared = { taskId: "no_such_task", receipts: [], observations: null };
  assert.deepEqual(readDayShortfallFacts(undeclared), [], "a task with no criterion has no shortfall to state");
});

test("the array a caller is handed is frozen, so a reader cannot edit the day's facts", () => {
  const facts = readDayShortfallFacts(FIXTURES[1]);
  assert.ok(Object.isFrozen(facts), "the list is a reading, and a caller that appended to it would be editing it");
  assert.throws(() => facts.push("largest_rectangle:4x7"), TypeError, "a grader-only fact cannot be pushed into it");
});
