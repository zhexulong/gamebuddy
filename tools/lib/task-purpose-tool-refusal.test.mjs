import assert from "node:assert/strict";
import test from "node:test";

import { patchReceipts, rectangle, TILLED } from "./task-purpose-fixtures.mjs";
import { judgeTaskPurpose, toolRefusalExclusions } from "./task-purpose.mjs";

/**
 * AN OBSTACLE THE ENGINE REFUSED FOR TOOL LEVEL IS AN EXCLUDED OCCUPANT, NOT A TILE SHE FAILED TO WORK.
 *
 * <p>
 * The defect class: a patch criterion derives "what this day must clear" from the day's declared actions crossed with
 * the Mod's `Clears(...)` declarations, so an action the day OFFERS makes every occupant kind it names a tile the day
 * owes. The engine can still refuse that action for the tool she holds - and then the tile was never hers to clear.
 * `toolRefusalExclusions` in `day-shortfall-facts.mjs` reads that refusal out of the run's own receipts, and these cases
 * hold the verdict to it from both sides: the tile leaves the denominator with its reason named, and a refusal that is
 * NOT about the tool leaves it owed.
 * </p>
 * <p>
 * WHY ITS OWN FILE. `task-purpose.test.mjs` is 3600 lines against a 1700-line ceiling and a baselined record; the
 * fixtures these cases need live in `task-purpose-fixtures.mjs`, which it and this file share rather than copy.
 * </p>
 */
/**
 * `multiplayer-loop-1908e417`'S DAY 1, as the day's own receipts describe it.
 *
 * <p>
 * She selected exactly the declared strip - x 33..52, y 17..19, sixty tiles - so the shape was never the question. One
 * tile of it holds a hardwood clump her basic axe cannot cut: exactly ONE `break_resource_clump` receipt in that day's
 * log answered `clump_tool_too_weak` (with `remedy=reobserve_the_target_family`), and the engine's own detail names the
 * tile, the tool and the two upgrade levels. She then bought thirty seeds at Pierre's counter (fifteen, ten, thirty -
 * fifty-five spent in all) and left three of the tiles she had turned unsown.
 * </p>
 * <p>
 * THE REFUSAL IS THE MOD'S OWN WIRE, quoted rather than invented: `DescribeClumpToolRefusal` writes
 * `target=<id>;tile=<x>,<y>;parent=<index>;tool=<kind>;required_upgrade=<n>;best_owned_upgrade=<n>;tool_refusal=<code>`
 * and `RefusalLayerToken(RefusalLayerKind.Tool, toolKind)` adds `blocked_by=tool:<kind>`.
 * </p>
 */
const CLUMP_STRIP = Object.freeze({ x: 33, y: 17, width: 20, height: 3 });
const CLUMP_TILE = Object.freeze([45, 17]);

/** The declared strip's sixty tiles, in the order `rectangle` walks one. */
const clumpStrip = () => rectangle(CLUMP_STRIP.width, CLUMP_STRIP.height, CLUMP_STRIP.x, CLUMP_STRIP.y);

const onClumpTile = ([x, y]) => x === CLUMP_TILE[0] && y === CLUMP_TILE[1];

/** One `break_resource_clump` the engine refused for the AXE SHE HOLDS: the tile, the tool and the two levels. */
const CLUMP_TOOL_REFUSED = (x = CLUMP_TILE[0], y = CLUMP_TILE[1]) =>
  Object.freeze({
    actionId: "break_resource_clump",
    state: "rejected",
    reasonCode: "clump_tool_too_weak",
    evidence: {
      detail:
        `target=debris_23;tile=${String(x)},${String(y)};parent=602;tool=axe;required_upgrade=3;best_owned_upgrade=1;` +
        "tool_refusal=tool_upgrade_insufficient:axe:3:1;remedy=reobserve_the_target_family;blocked_by=tool:axe",
    },
  });

/**
 * AN OBSTACLE THE ENGINE REFUSED FOR TOOL LEVEL IS NOT A TILE SHE FAILED TO WORK.
 *
 * <p>
 * THE DEFECT, measured `multiplayer-loop-1908e417` day 1. `patchClearableKinds` derives "what this day must clear" from
 * the day's declared actions crossed with the Mod's `Clears(...)`; `break_resource_clump` IS declared by
 * `clear_and_plant_long_patch`, so `stump` counted as a kind the day owed and the clump's tile was graded as work she
 * left standing. The engine had already answered that question about the tool in her pack.
 * </p>
 * <p>
 * WHY THIS IS THE SHARP CASE: every tile of the strip she COULD open was tilled and sown, so before this the verdict was
 * `not_achieved · 59/60 · tillable 60` - a finished strip marked short by a tile no tool on hand could ever clear. The
 * denominator is the declared rectangle less the tiles the engine refused, which is what `availableTiles` already means
 * for a surface the map will not dig and a tree the day's own actions cannot fell.
 * </p>
 *
 * red-proof: before `toolRefusalExclusions` existed, this exact fixture read `not_achieved · task_purpose_not_achieved`,
 *            `patchTillableTiles 60`, `patchExcludedTiles []` (measured by executing the judge on these bytes).
 */
test("a_patch_day_is_not_short_of_a_tile_the_engine_refused_for_tool_level", () => {
  const receipts = [...patchReceipts(clumpStrip().filter((tile) => !onClumpTile(tile))), CLUMP_TOOL_REFUSED()];
  const judged = judgeTaskPurpose("clear_and_plant_long_patch", receipts);
  assert.equal(
    judged.state,
    "achieved",
    `a strip whose every openable tile is worked is the strip: ${String(judged.detail)}`,
  );
  assert.equal(judged.patchTillableTiles, 59, "the declared sixty less the one tile the axe cannot open");
  assert.deepEqual(
    judged.patchExcludedTiles,
    [{ tile: { x: CLUMP_TILE[0], y: CLUMP_TILE[1] }, kind: "clump", reasonCode: "clump_tool_too_weak" }],
    "and the exclusion names the occupant and the engine's own reason word",
  );
  assert.match(
    String(judged.countDetail),
    /tillable=59\/60 · excluded_by_occupant=clump@45,17:clump_tool_too_weak/u,
    `the verdict says which tile left the denominator and why: ${String(judged.countDetail)}`,
  );
  assert.match(
    String(judged.countDetail),
    /examined 1 receipt\(s\) · tool-level refusals 1/u,
    `and prints the population it read: ${String(judged.countDetail)}`,
  );

  const population = toolRefusalExclusions("clear_and_plant_long_patch", receipts);
  const summary = `examined ${String(population.examined)} receipt(s) · tool-level refusals ${String(population.refusals.length)}`;
  assert.ok(population.examined > 0, `blocked: ${summary} - no clearing receipt of this day was examined`);
  assert.equal(
    summary,
    "examined 1 receipt(s) · tool-level refusals 1",
    "the population is the day's own clearing receipts, and the refusal among them is counted rather than assumed",
  );
});

/**
 * `multiplayer-loop-1908e417`'s day, at its own numbers: sixty declared, one excluded by `clump_tool_too_weak`, three
 * tiles turned and left unsown.
 *
 * <p>
 * THE TWO FACTS STAY APART. The clump tile is OUT of the sixty that were owed (59 owed, 56 of them sown), and the three
 * bare tiles are the shortfall she really has. A verdict that merged them into one sentence would either excuse the
 * three unsown tiles or demand the tile her axe cannot cut.
 * </p>
 *
 * red-proof: on the pre-fix bytes the same fixture reported `tillable=60/60` and no `excluded_by_occupant` line at all.
 */
test("multiplayer-loop-1908e417's_day_names_the_clump_beside_the_seed_she_lacked", () => {
  const unsown = Object.freeze([
    [33, 17],
    [42, 18],
    [51, 19],
  ]);
  const sown = clumpStrip().filter(
    (tile) => !(onClumpTile(tile) || unsown.some(([x, y]) => x === tile[0] && y === tile[1])),
  );
  const receipts = [...patchReceipts(sown), ...unsown.map(([x, y]) => TILLED(x, y)), CLUMP_TOOL_REFUSED()];

  const judged = judgeTaskPurpose("clear_and_plant_long_patch", receipts);
  assert.equal(
    judged.state,
    "not_achieved",
    `three tiles she turned and left bare is not the strip: ${String(judged.detail)}`,
  );
  assert.equal(judged.reasonCode, "task_purpose_not_achieved", "a strip that is short is short, not a different shape");
  assert.equal(judged.patchTiles, 56, "fifty-six of the sixty declared tiles carry a sowing");
  assert.equal(judged.patchTillableTiles, 59, "and fifty-nine of them were hers to sow at all");
  assert.match(
    String(judged.countDetail),
    /excluded_by_occupant=clump@45,17:clump_tool_too_weak/u,
    `the exclusion is named with its reason: ${String(judged.countDetail)}`,
  );
  assert.ok(
    judged.limitingFactors.includes("tilled_not_sown:3"),
    `and the shortfall she really has is named beside it: ${JSON.stringify(judged.limitingFactors)}`,
  );
});

/**
 * THE SAME DAY WITH ONE TILE WORKED OUTSIDE THE STRIP - `multiplayer-loop-1908e417`'s real ground, which spans 21
 * columns rather than the declared 20.
 *
 * <p>
 * THE SHAPE CODE IS NOT THIS LANE'S, AND IT STAYS. `holdsAll` asks whether all her ground fits inside one
 * declared-shaped window; 21 columns of ground cannot fit inside a 20-column strip, so the largest-rectangle branch
 * answers its own question correctly and `round38`'s measured day (thirteen tiles over eighteen columns) is pinned on
 * the same answer. What this lane adds is that the SAME verdict now names the tile the engine refused and the tiles she
 * has not sown: a day that is both short and wrongly shaped says both, and the one thing it no longer does is charge
 * her for the clump.
 * </p>
 *
 * red-proof: on the pre-fix bytes this fixture's detail carried neither the exclusion nor a populated factor line for the
 *            clump; the shape reason code and the rectangle were identical, which is what pins this case as "unchanged
 *            except for the two facts added".
 */
test("a_day_both_short_and_wrongly_shaped_says_both_and_still_does_not_charge_her_for_the_clump", () => {
  const unsown = Object.freeze([
    [33, 17],
    [42, 18],
    [51, 19],
  ]);
  const sown = clumpStrip().filter(
    (tile) => !(onClumpTile(tile) || unsown.some(([x, y]) => x === tile[0] && y === tile[1])),
  );
  const receipts = [
    ...patchReceipts(sown),
    ...unsown.map(([x, y]) => TILLED(x, y)),
    ...patchReceipts([[53, 17]]),
    CLUMP_TOOL_REFUSED(),
  ];

  const judged = judgeTaskPurpose("clear_and_plant_long_patch", receipts);
  assert.equal(
    judged.reasonCode,
    "tiles_do_not_form_the_declared_patch",
    "her ground spans twenty-one columns, and a declared twenty cannot hold it - the classifier is right about the shape",
  );
  assert.match(
    String(judged.detail),
    /excluded_by_occupant=clump@45,17:clump_tool_too_weak/u,
    `and the clump she could not cut is still named: ${String(judged.detail)}`,
  );
  assert.match(
    String(judged.detail),
    /tilled_not_sown:3/u,
    `beside the three tiles she turned and did not sow: ${String(judged.detail)}`,
  );
});

/**
 * THE OTHER DIRECTION: when the tool COULD do the work, the tile is owed and nothing is excluded.
 *
 * A `break_resource_clump` that failed for a reason that is not the tool - `clump_out_of_range` is the Mod's own code
 * for a clump she never got within reach of - leaves the tile in the denominator exactly as before, and the strip is
 * short by it. An exclusion rule that excused any failed clearing receipt would grade nothing.
 */
test("a_clearing_refusal_that_is_not_about_the_tool_leaves_the_tile_owed", () => {
  const receipts = [
    ...patchReceipts(clumpStrip().filter((tile) => !onClumpTile(tile))),
    Object.freeze({
      actionId: "break_resource_clump",
      state: "rejected",
      reasonCode: "clump_out_of_range",
      evidence: { detail: "target=45,17;reach=1;approach=did_not_arrive;blocked_by=range:adjacent:4" },
    }),
  ];
  const judged = judgeTaskPurpose("clear_and_plant_long_patch", receipts);
  assert.deepEqual(
    judged.patchExcludedTiles,
    [],
    "a clump she never reached is a tile she still owes, not one the engine refused for the tool",
  );
  assert.equal(judged.patchTillableTiles, 60, "so the denominator stays the declared sixty");
  assert.equal(judged.state, "not_achieved", `and the day is short by that tile: ${String(judged.detail)}`);
  assert.match(
    String(judged.countDetail),
    /examined 1 receipt\(s\) · tool-level refusals 0/u,
    "the population still counts the receipt it read, and finds no tool-level refusal in it",
  );
});

/**
 * A TILE THE WALK COULD NOT STAND BESIDE IS ITS OWN FACT, not a missing tile.
 *
 * <p>
 * MEASURED `multiplayer-loop-8c2aa04d` (round 28): the day read 58/60 and the sentence said only the number, while one
 * receipt in that same day answered `till_soil` `rejected` `no_standing_tile:unreachable`. Two tiles were neither worked
 * nor excluded by an occupant, and nothing could tell that apart from her stopping early.
 * </p>
 *
 * red-proof: on the pre-fix bytes the same fixture's detail carried no `unreachable=` segment at all.
 */
test("a tile the walk could not reach is named beside the count", () => {
  const strip = clumpStrip();
  const [tileX, tileY] = strip[0];
  const rest = strip.filter((tile) => !(tile[0] === tileX && tile[1] === tileY));
  const rejected = Object.freeze({
    actionId: "till_soil",
    state: "rejected",
    reasonCode: "no_standing_tile:unreachable",
    evidence: { detail: "location=Farm;target=soil_1;tile=" + String(tileX) + "," + String(tileY) + ";reach=0" },
  });

  const judged = judgeTaskPurpose("clear_and_plant_long_patch", [...patchReceipts(rest), rejected]);
  assert.equal(judged.state, "not_achieved", "fifty-nine of sixty is short");
  assert.match(
    String(judged.countDetail),
    new RegExp(
      "unreachable=1 \\(till_soil:no_standing_tile:unreachable@" + String(tileX) + "," + String(tileY) + "\\)",
      "u",
    ),
    "the count must name the tile the walk could not stand beside: " + String(judged.countDetail),
  );
});

/**
 * A DAY WITH NOTHING SOWN HAS NO RECTANGLE, AND THAT IS AN ANSWER, NOT A CRASH.
 *
 * <p>
 * MEASURED \`multiplayer-loop-f67a3061\` (round 29): eighty-seven tiles tilled, none sown. No tile was both, so
 * \`largestFilledRectangle\` answered null and the sentence builder read \`.width\` off it - \`TypeError: Cannot read properties
 * of null\` at \`task-purpose.mjs:523\`, thrown out of \`judgeTaskPurpose\` and out of the runner, so the round died before it
 * could write a verdict. A judge that cannot describe the emptiest day a criterion can have is a judge with a hole in it.
 * </p>
 *
 * red-proof: on the pre-fix bytes this fixture throws instead of returning a verdict.
 */
test("a day with nothing sown is refused by name instead of crashing the judge", () => {
  // THE REAL DAY'S SHAPE, not a tidy one: `multiplayer-loop-f67a3061` tilled eighty-seven tiles, scattered past the
  // declared strip, and sowed none - so the window was not held AND no tile was both tilled and sown.
  const strip = clumpStrip();
  const inside = strip.slice(0, 10);
  const outside = Array.from({ length: 20 }, (_, index) => [70 + (index % 5), 40 + Math.floor(index / 5)]);
  const receipts = [...inside, ...outside].map(([x, y]) => TILLED(x, y));

  const judged = judgeTaskPurpose("clear_and_plant_long_patch", receipts);
  assert.equal(judged.state, "not_achieved", "sixty tiles turned and none sown is short");
  assert.equal(judged.patchTiles, 0, "no tile of the strip is both tilled and sown");
  assert.match(
    String(judged.detail),
    /no rectangle at all/u,
    `the sentence must say there is no rectangle rather than throw: ${String(judged.detail)}`,
  );
});
