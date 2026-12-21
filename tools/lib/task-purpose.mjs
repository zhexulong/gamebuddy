/**
 * THE VERDICT ON A DAY'S PURPOSE: did the day do what its task was for?
 *
 * <p>
 * Three levels are decided in this product, and they are not interchangeable:
 *
 *   1. ACTION POSTCONDITION - did this one action do what it promised? Decided by the Mod's receipt and, on the Host
 *      side, by `judgeStardewCompletionEvidence`: the per-action evidence parser in
 *      `host/src/games/stardew/stardew-completion-contracts.ts`. A receipt whose state is `succeeded` but whose
 *      detail does not parse as THAT action's own postcondition is evidence of nothing, and this module refuses it.
 *
 *   2. TASK CRITERION - was the PURPOSE achieved? A purpose is a statement about the world, and it is never the same
 *      fact as "an action succeeded". `break_rock`'s postcondition is true when a rock left the layer; the purpose
 *      "a mine was entered and something was broken inside it" is false when the rock was on the surface.
 *
 *   3. REPORT - what the run publishes and tells the player. It is projected FROM (2). It never decides (2).
 *
 * WHAT LIVES WHERE, and this file is the third of three: the DECLARATION of what each day is for is
 * `task-purpose-criteria.mjs`, the day's own facts - the numbers and strings a companion may be handed - are
 * `day-shortfall-facts.mjs`, and the verdict over both is here. The rules the table obeys (ground is graded by its
 * state at the end of the day; a criterion may not demand what the day's own actions cannot produce; a purpose that
 * needs an unpublished fact is `unjudged`) are written down once, in the criteria module's header.
 * </p>
 */

import {
  bestPlotReading,
  evidenceFields,
  mapOf,
  patchExcludedTiles,
  patchTileFacts,
  purposeReceipts,
  readDayShortfallFacts,
  tileKey,
  toolRefusalExclusions,
  unreachableTiles,
} from "./day-shortfall-facts.mjs";
import { inTownMap, TASK_PURPOSE_CRITERIA, TOWN_MAP_ANSWERS } from "./task-purpose-criteria.mjs";
import { bestWindow, largestFilledRectangle, windowHoldsAll } from "./tile-patch.mjs";

/** @public */
export {
  heldSeedShortfall,
  purposeReceipts,
  seedSupplyUnused,
  toolRefusalExclusions,
  unreachableTiles,
} from "./day-shortfall-facts.mjs";
export {
  CARRIED_ITEM_ACTIONS,
  CARRIED_ITEM_SPEND_ACTIONS,
  /** @public */
  CARRIED_ITEM_USE_ACTIONS,
  inTownMap,
  MOVEMENT_ACTIONS_WITHOUT_ARRIVAL,
  TASK_PURPOSE_CRITERIA,
  TOWN_MAP_ANSWERS,
  TOWN_MAPS,
  townMapFindings,
} from "./task-purpose-criteria.mjs";

/**
 * The excluded tiles as the one reading a verdict prints: `excluded_by_occupant=tree@60,22:soil_not_diggable:occupied:tree`.
 *
 * THE REASON TRAVELS WITH THE TILE, because "excluded" without it is the same shrug the criterion used to make: a tree
 * the day's own actions felled nothing with, a surface the map will not open, and a clump the axe she holds cannot cut
 * are three different facts about one gap, and only the third says nothing was left undone.
 */
const describeExcludedTiles = (excluded) =>
  `excluded_by_occupant=${excluded.map((entry) => `${entry.kind}@${tileKey(entry.tile)}:${entry.reasonCode}`).join(",")}`;

/**
 * Whether a task's own purpose is decided by facts the product publishes.
 *
 * ONE SPELLING OF "THIS DAY IS A GAP": the `gap(...)` entry is the one that carries `missingFact` and no steps, and that
 * is the same declaration `judgeTaskPurpose` branches on - so a schedule, its gate and the judge cannot disagree about
 * which of a run's days the evidence can decide. A task with no entry at all is not decidable either: nothing says what
 * would have been accomplished for it, which is a reporting gap and not a purpose.
 */
export function judgesAPublishedFact(taskId) {
  const entry = TASK_PURPOSE_CRITERIA[taskId];
  return entry !== undefined && entry.missingFact === undefined;
}

/**
 * WHAT A RUN'S DAYS WERE, AND HOW MANY OF THEM THE EVIDENCE CAN DECIDE.
 *
 * <p>
 * A run's days can each be scheduled and delivered and still leave the run unable to say whether anything was achieved.
 * Measured on `round84`: `state: blocked`, `reason task_purposes_nothing_judged:3of3` - day 1 `sweep_animals_and_company`,
 * day 2 `sweep_carried_things`, day 3 `clear_east_patch`, three criteria whose facts nothing publishes - while
 * `violations 0`, `crossings 2 of 2` and every night's lifecycle agreed with the world. Nothing was wrong with the days
 * and the run could not say whether anything was achieved, because the ROTATION had scheduled nothing judgeable and no
 * reading said so: `readTaskDelivery` names the tasks, and the purpose line counts verdicts after the fact, so `J === 0`
 * first appeared as a blocked run.
 * </p>
 * <p>
 * `reading` is that line, and it names the gap days rather than counting them: `days 3 · judgedable 2 · gap 1
 * (day1=sweep_animals_and_company)`. A rotation that picks three gaps is not bad luck, it is a pool where the days
 * nothing can judge are over-represented - and a reader has to be able to see which ones it chose.
 * </p>
 */
export function readScheduledJudgement(scheduled = []) {
  const days = [];
  for (const entry of scheduled) {
    const task = entry?.task;
    if (typeof task !== "string" || task.length === 0) continue;
    days.push(
      Object.freeze({
        day: Number.isInteger(entry.day) ? entry.day : days.length + 1,
        task,
        judgeable: judgesAPublishedFact(task),
      }),
    );
  }
  const judged = days.filter((entry) => entry.judgeable);
  const gaps = days.filter((entry) => !entry.judgeable);
  const chosen = gaps.map((entry) => `day${String(entry.day)}=${entry.task}`).join(", ");
  return Object.freeze({
    days: days.length,
    judgeable: judged.length,
    gap: gaps.length,
    gapDays: Object.freeze(gaps),
    reading:
      `days ${String(days.length)} · judgedable ${String(judged.length)} · gap ${String(gaps.length)} ` +
      `(${gaps.length === 0 ? "none" : chosen})`,
  });
}

/**
 * What a criterion's snapshot half asks for, answered against the day's own observations.
 *
 * Returns `null` when the reading holds, or the sentence that says which number it wanted and what the day showed - so a
 * failure names the floor it needed rather than leaving a reader to re-read the table.
 *
 * `deepestMineAtLeast` is the only declared predicate today, and it is written out by name rather than looked up in a map:
 * a second reading gets a second predicate here, and a caller cannot ask for one nobody defined.
 */
function snapshotHolds(snapshot, observations) {
  if (snapshot.deepestMineAtLeast === undefined) return null;
  const wanted = Number(snapshot.deepestMineAtLeast);
  const floors = (observations ?? [])
    .map((observation) => (typeof observation?.mineLevel === "number" ? observation.mineLevel : null))
    .filter((level) => level !== null);
  if (floors.length === 0)
    return {
      unmeasured: true,
      detail: `no snapshot this day named a mine floor, so floor ${String(wanted)} cannot be read`,
    };
  const deepest = Math.max(...floors);
  return deepest >= wanted
    ? null
    : { detail: `the deepest floor this day reached was ${String(deepest)}, and the purpose wanted ${String(wanted)}` };
}

/** The first receipt, at or after `from`, that satisfies this step without reusing an already-consumed one. */
function matchingIndexIn(admitted, used, from, candidate) {
  const actionIds = candidate.actionId === undefined ? candidate.anyOf : [candidate.actionId];
  for (let index = from; index < admitted.length; index += 1) {
    if (!used.has(index) && actionIds.includes(admitted[index].actionId)) return index;
  }
  return -1;
}

/** The action ids a criterion's steps read: one per step, or the set a step offers as alternatives. */
function criterionActionIdsOf(entry) {
  const actionIds = new Set();
  for (const candidate of entry.steps ?? [])
    for (const actionId of candidate.actionId === undefined ? candidate.anyOf : [candidate.actionId])
      actionIds.add(actionId);
  return actionIds;
}

/**
 * Whether every step of a criterion is satisfied, each by a DISTINCT admitted receipt.
 *
 * An ordered criterion (`ordered: true`, the default) matches its steps forward through the receipt log, so the
 * order the world saw them in is part of the statement: a rock broken before the mine was entered cannot satisfy
 * "a mine was entered and something was broken after it", and water poured before the seed went in cannot satisfy
 * "tilled, then planted, then watered". An unordered one still requires distinct receipts, so one action cannot
 * answer two of its steps.
 */
function criterionSatisfied(entry, admitted) {
  const used = new Set();
  let cursor = -1;
  for (const candidate of entry.steps) {
    const needed = candidate.count ?? 1;
    for (let hit = 0; hit < needed; hit += 1) {
      const index = matchingIndexIn(admitted, used, entry.ordered === false ? 0 : cursor + 1, candidate);
      if (index < 0) return false;
      used.add(index);
      cursor = index;
    }
  }
  return true;
}

/** Per-step matched counts for quantified criteria so shortfall verdicts report how far each step got. */
function quantifiedProgressDetail(entry, admitted, attemptedReceipts = []) {
  if (!(entry.steps ?? []).some((candidate) => (candidate.count ?? 1) > 1)) {
    // A PURPOSE THAT COUNTS NOTHING STILL OWES A SENTENCE. `paired-verify-43` day 2 failed
    // `a_fish_from_the_water` with `task_purpose_not_achieved` and NO `detail` at all, so the one question a reader
    // has - did she try and miss, or never try - had no answer in the record. The criterion's own action ids are the
    // population, so nothing here is invented.
    const wanted = [...criterionActionIdsOf(entry)];
    if (wanted.length === 0) return undefined;
    const admittedIds = [...new Set(admitted.map((receipt) => receipt.actionId))];
    const turnedDown = attemptedReceipts
      .filter((receipt) => wanted.includes(receipt.actionId))
      .map((receipt) => `${receipt.actionId}:${receipt.reasonCode ?? receipt.state}`);
    const attempted = [...new Set([...admittedIds, ...attemptedReceipts.map((receipt) => receipt.actionId)])];
    const never = wanted.filter((actionId) => !attempted.includes(actionId));
    // WHAT SHE TRIED AND THE WORLD REFUSED IS ITS OWN CLAUSE. Folding it into "attempted" would say a fishing day was
    // attempted when the cast was rejected as not-water, and folding it into "never" is what this sentence did before.
    const refusedClause = turnedDown.length > 0 ? ` · tried and refused ${turnedDown.join(", ")}` : "";
    return `attempted ${attempted.join(", ") || "nothing"} · never attempted ${never.join(", ") || "none"}${refusedClause}`;
  }
  const used = new Set();
  const parts = [];
  for (const candidate of entry.steps) {
    const needed = candidate.count ?? 1;
    const label = candidate.actionId ?? candidate.anyOf.join("/");
    let matched = 0;
    for (let hit = 0; hit < needed; hit += 1) {
      const index = matchingIndexIn(admitted, used, 0, candidate);
      if (index < 0) break;
      used.add(index);
      matched += 1;
    }
    parts.push(`${label} ${String(matched)}/${String(needed)}`);
  }
  return parts.join(" · ");
}

/**
 * What one map's proven tiles say about the declared patch: `holdsAll` separates "a patch not finished yet" from "a different
 * shape", and `excludedTiles` is the denominator's other half - what stood in the window and was never asked for.
 */
function patchReading(location, facts, orientations, excluded) {
  const qualified = [...facts.ground.keys()]
    .filter((key) => facts.cropped.has(key))
    .map((key) => facts.ground.get(key));
  // THE WINDOW IS THE STRIP SHE TURNED, NOT THE ONE NEAREST THE ORIGIN. Measured `multiplayer-loop-cea1e9a5`: a full 3x20 strip at
  // x 48..50, y 17..36 with twelve sown, reported against a window at 48,2 - five of her rows. The ground is what a strip IS.
  const ground = [...facts.ground.values()];
  const windows = orientations.map((orientation) => bestWindow(ground, orientation));
  let window = windows[0];
  for (const candidate of windows) {
    if (candidate !== null && (window === null || candidate.count > window.count)) window = candidate;
  }
  const used = new Set(qualified.map(tileKey));
  const area = orientations[0].width * orientations[0].height;
  const inside =
    window === null
      ? []
      : excluded.filter((entry) => !used.has(tileKey(entry.tile)) && windowContains(window, entry.tile));
  const sownInsideWindow = qualified;
  // How much of the strip she actually turned - "N of sixty sowed" cannot say whether the rest was never opened (`cea1e9a5`).
  const turnedInWindow = window === null ? 0 : ground.filter((tile) => windowContains(window, tile)).length;
  return Object.freeze({
    location,
    coordinateCount: facts.ground.size + facts.cropped.size,
    tileCount: sownInsideWindow.length,
    turnedInWindow,
    // The components of `tileCount`, so a short verdict can say WHY it is short instead of only that it is - and each
    // number keeps its own meaning: `tilledTiles` is ground the day's Hoe named, `sownTiles` is ground a seed went into.
    // A tile is in the patch when both a crop and a sowing-or-Hoe witness hold it (`ground`), which is why the two can
    // describe the same tile without being the same count.
    sownTiles: facts.sown.size,
    tilledTiles: facts.tilled.size,
    groundTiles: facts.ground.size,
    window,
    excludedTiles: Object.freeze(inside),
    availableTiles: area - inside.length,
    holdsAll: orientations.some((orientation) => windowHoldsAll(ground, orientation)),
    largestRectangle: largestFilledRectangle(qualified),
  });
}

/** Whether a tile sits inside a window of the declared shape - the only place a rectangle's own geometry is read. */
function windowContains(window, tile) {
  return (
    tile.x >= window.x && tile.x < window.x + window.width && tile.y >= window.y && tile.y < window.y + window.height
  );
}

/**
 * How many tiles a patch day got, and what the receipts say limited it.
 *
 * <p>
 * THE COUNT ALONE LEAVES THE NEXT READER GUESSING. Measured 2026-11-20 (`round81`, `clear_and_plant_long_patch`):
 * the day's verdict was `unproven/task_purpose_evidence_without_postcondition` and carried no number at all, while
 * the run had sown two tiles and the pack had held two seeds. "Two of sixty" and "none of sixty" are different
 * days, and "sixty composed and fifty-eight refused" is a third - none of which that sentence could distinguish.
 * </p>
 * <p>
 * So a patch verdict carries the count it reached (`patchTiles`) and its components - how many tiles a sowing proved
 * (`patchSownTiles`) and how many a tilling did (`patchTilledTiles`) - beside the named limits: the seed each
 * planting spent, the tile-bearing receipts that were refused, and the tilled tiles nothing sowed. The ledger is
 * derived from the receipts the day actually minted, so it is bounded by a measured population rather than by a cap.
 * </p>
 * <p>
 * AND THE COUNT NAMES ITS OWN DENOMINATOR when that denominator is smaller than the declared rectangle: `round96`'s
 * `58/60` is a finished patch when the two missing tiles hold trees no action of that day's set fells, and a reader
 * must see that the two were excluded rather than assume they were missed (`excluded_by_occupant=tree@60,22,...`).
 * </p>
 */

function patchTally(taskId, receipts, reading, area, observations = null) {
  const tileCount = reading?.tileCount ?? 0;
  const sownTiles = reading?.sownTiles ?? 0;
  const tilledTiles = reading?.tilledTiles ?? 0;
  const turnedInWindow = reading?.turnedInWindow ?? 0;
  const excluded = reading?.excludedTiles ?? [];
  // THE POPULATION THE EXCLUSIONS WERE READ FROM, printed so a reader can tell "no tool-level refusal this day" from
  // "nothing was examined". It is the day's OWN clearing receipts (`toolRefusalExclusions`), not this verdict's window.
  const refusals = toolRefusalExclusions(taskId, receipts);
  const unreachable = unreachableTiles(receipts);
  return Object.freeze({
    patchTiles: tileCount,
    patchSownTiles: sownTiles,
    patchTilledTiles: tilledTiles,
    patchTurnedInWindow: turnedInWindow,
    patchExcludedTiles: excluded,
    // THE DECLARED TILES MINUS THE ONES AN EXCLUSION NAMES. Not "what the world allows": the exclusions are the ones this
    // day could prove - a Hoe refusal that named a tile, an observed occupant, a surface the map refuses - and a tile the
    // engine silently disallows was never measured, so this number is an UPPER BOUND on the denominator and reads that way.
    // `paired-verify-72` day one read `6/60` with eight tiles held by trees and objects (`tillable=52/60`), which is what
    // the number is for; `round15` read `60` for a strip whose top row was grass, which is what happens when it is read
    // as a verdict.
    patchTillableTiles: area - excluded.length,
    // THE LIMITS ARE THE DAY'S OWN FACTS, ASKED FOR BY NAME. They are not derived from this verdict's window or from the
    // map it chose: a fact about the day may not be a fact about how the criterion read the day, because these strings
    // are handed to the companion (`day-shortfall-facts.mjs`). One accessor, two callers, and
    // `day-shortfall-facts.test.mjs` holds the verdict's array to the runner's exactly.
    limitingFactors: readDayShortfallFacts({ taskId, receipts, observations }),
    countDetail:
      // EACH COUNT NAMES ITS OWN DENOMINATOR. `tileCount` is tiles inside the judged window that were both tilled and sown;
      // `tilledTiles` is every tile the day's Hoe named, window or not. Run 70 read "53/60 tiles tilled and sown ... tilled 72",
      // and nothing in the sentence said the 72 counted ground outside the window - so the one number that explains the shape
      // (she tills past the patch) read as a contradiction.
      `${String(tileCount)}/${String(area)} tiles in the window tilled and sown (sown ${String(sownTiles)}, tilled ${String(turnedInWindow)} inside the window and ${String(tilledTiles)} anywhere that day)` +
      (excluded.length === 0
        ? ""
        : ` · tillable=${String(area - excluded.length)}/${String(area)} · ${describeExcludedTiles(excluded)}`) +
      ` · examined ${String(refusals.examined)} receipt(s) · tool-level refusals ${String(refusals.refusals.length)}` +
      // A TILE SHE COULD NOT STAND BESIDE IS NAMED, because "58/60" and "58/60 of which two were unreachable" are different
      // facts and only the second one tells her what to do about it.
      (unreachable.tiles.length === 0
        ? ""
        : ` · unreachable=${String(unreachable.tiles.length)} (${unreachable.tiles
            .map(
              (entry) => `${entry.actionId}:${entry.reasonCode}${entry.tile === null ? "" : `@${tileKey(entry.tile)}`}`,
            )
            .join(",")})`),
  });
}

/** One verdict's `detail`: the count first, then what this branch found, then the named limits - each written once. */
function patchDetail(tally, finding = "") {
  return [tally.countDetail, finding, tally.limitingFactors.join(" \u00b7 ")]
    .filter((part) => part.length > 0)
    .join(" \u00b7 ");
}

/**
 * The verdict for a patch purpose: did the run prove the declared rectangle?
 *
 * Four outcomes, and they are deliberately four. `achieved` needs a full window of tiles that are BOTH tilled and
 * carrying a crop. A run inside one declared window but short of its 60 tiles is a patch that is not finished, and it
 * reports the count it reached. A run whose tiles fit inside no declared window worked a different shape, and that is
 * named as its own finding with the largest rectangle it did form. A run whose receipts carry no tile at all leaves
 * us nothing to place on a map, which is our gap rather than her failure.
 *
 * EVERY ONE OF THE FOUR CARRIES THE COUNT. The refused branch used to return before anything was placed on a map, so
 * the one outcome a run reaches when a tile-bearing receipt cannot be read was also the only outcome that could not
 * say whether it saw two tiles or fifty-nine (`round81`, below). It now carries the count as a FLOOR and says so: a
 * refused proof may hide tiles, so it cannot be read as proof that they were not there.
 *
 * AND `achieved` IS A FULL WINDOW OF THE TILES THE DAY WAS ASKED FOR, which is the declared rectangle less the tiles a
 * standing occupant no action of this day clears holds (`patchExcludedTiles`). `round96` is the measurement: 58 worked
 * tiles and two trees inside the same 20x3 strip is a strip that was laid, and the verdict names the two rather than
 * reporting them as missing.
 */
function judgePatch(taskId, entry, admitted, refused, receipts, observations) {
  const declared = entry.patch;
  const area = declared.width * declared.height;
  // The same strip laid across the farm and laid down it is the same work, so the declared shape is tried in both
  // orientations. Rotation is the criterion's decision, not the geometry's.
  const orientations = [declared, Object.freeze({ width: declared.height, height: declared.width })];
  const excluded = patchExcludedTiles(entry, taskId, receipts, observations);
  const byLocation = patchTileFacts(entry, admitted, observations);
  const readings = [...byLocation].map(([location, facts]) => patchReading(location, facts, orientations, excluded));
  // A full window means every tile of it the day could make ready is tilled AND sown; `availableTiles` is `area` when
  // nothing stands in the strip, so a plain sixty-tile patch answers exactly as it did.
  // THE WINDOW IS THE GROUND SHE TURNED, SO TURNING IT FULL IS NOT THE PURPOSE: `tileCount` is the tiles that carry a
  // sowing, and the purpose is "tilled and sown the whole way". Measured 2026-12-05 (`0e0aca71`): sixty turned, eighteen
  // sown, and the day graded `achieved` because both sides of the comparison were sixty. The strip has to hold the
  // sowings too, and the exclusion half still applies - a tile a standing occupant holds is not owed a sowing.
  const proved = readings.find(
    (reading) =>
      reading.window !== null &&
      reading.window.count === reading.availableTiles &&
      reading.tileCount >= reading.availableTiles,
  );
  if (proved !== undefined) {
    const strip = proved.window;
    // THE SAME TALLY EVERY OTHER OUTCOME CARRIES. This branch used to relist its fields by hand, so a day that ACHIEVED
    // its strip published no `patchTillableTiles` and no `countDetail` - the denominator and the sentence that explains
    // it, missing from the one outcome a reader is most likely to take at face value (measured while writing
    // `round15`'s audit: an achieved 3x20 with three refused surfaces answered `patchTillableTiles: undefined`).
    return Object.freeze({
      ...patchTally(taskId, receipts, proved, area, observations),
      state: "achieved",
      reasonCode: "task_purpose_achieved",
      purpose: entry.purpose,
      missingFact: null,
      patch: declared,
      location: proved.location,
      patchWindow: strip,
      // Nothing limited a day that reached every tile it could make ready, and a ledger here would invite a reader to
      // look for the catch. What it could NOT make ready is not a limit on the day, and travels in the count itself.
      limitingFactors: Object.freeze([]),
      detail:
        `${String(proved.tileCount)}/${String(area)} tiles of a ${String(strip.width)}x${String(strip.height)} strip at ` +
        `${String(strip.x)},${String(strip.y)} are tilled and sown` +
        (proved.excludedTiles.length === 0 ? "" : ` · ${describeExcludedTiles(proved.excludedTiles)}`),
    });
  }
  // A refused receipt means the evidence that would have decided this purpose exists and proved nothing about the
  // action it named. That is not "the patch is not there"; it is "this run cannot tell", and it is treated as such -
  // but only for the actions this criterion reads a TILE from. Measured 2026-11-06 (`round38`): the patch day refused
  // nine receipts of `move_to_tile`, `shop_purchase`, `harvest_crop` and `dismiss_modal`, none of which publishes a
  // coordinate this criterion counts, and the criterion answered `unproven` - telling a reader that the plot could not
  // be read while every tile that decides it was admitted and in hand. Twenty tiles tilled, thirteen planted, and the
  // artifact could say neither "achieved" nor "3/60".
  const tileProvingActionIds = new Set(
    [...entry.tilledBy, ...entry.croppedBy].map((tileProofEntry) => tileProofEntry.actionId),
  );
  const refusedTileProofs = refused.filter((receipt) => tileProvingActionIds.has(receipt.actionId)).length;
  // The plot is the map the most tiles were proven on. A map with no proven tile at all is not the plot; it is the
  // bedroom she slept in, or the garden pots in the house, and it only speaks when no map proves anything.
  const populated = readings.filter((reading) => reading.coordinateCount > 0);
  const best =
    [...populated].sort(
      (left, right) =>
        right.coordinateCount - left.coordinateCount ||
        (right.holdsAll ? 1 : 0) - (left.holdsAll ? 1 : 0) ||
        (right.window?.count ?? 0) - (left.window?.count ?? 0) ||
        (right.largestRectangle?.area ?? 0) - (left.largestRectangle?.area ?? 0) ||
        left.location.localeCompare(right.location),
    )[0] ?? null;
  const tally = patchTally(taskId, receipts, best, area, observations);
  // EVERY FIELD THE TALLY CARRIES, SPREAD RATHER THAN RELISTED. `paired-verify-73` reported `48/60` with `tillable=57/60` in prose
  // while the artifact carried no `patchTillableTiles` at all: the tally computed it and this object, written as a whitelist,
  // dropped it - the same record-not-published shape this lane keeps finding, one layer down.
  const counted = Object.freeze({
    ...tally,
  });
  if (refusedTileProofs > 0) {
    return Object.freeze({
      ...counted,
      state: "unproven",
      reasonCode: "task_purpose_evidence_without_postcondition",
      purpose: entry.purpose,
      missingFact: null,
      patch: declared,
      location: best?.location ?? null,
      patchWindow: best?.window ?? null,
      detail: patchDetail(
        tally,
        `${String(refusedTileProofs)} tile proofs were refused, so this count is a floor rather than the day's total`,
      ),
    });
  }
  if (best === null) {
    return Object.freeze({
      ...counted,
      state: "unproven",
      reasonCode: "task_purpose_has_no_tile_coordinates",
      purpose: entry.purpose,
      missingFact:
        "no receipt of this run carried a tile for the patch: `till_soil` names the tile it turned and `plant_seed`/`water_crop` name the tile their crop is on, so with none of those admitted nothing says where the plot was. This is the run's observation gap, not a failure of the companion's.",
      patch: declared,
      detail: patchDetail(tally, "no receipt carried a tile"),
    });
  }
  const strip = best.window ?? Object.freeze({ width: declared.width, height: declared.height, count: 0 });
  // NO PLOT AT ALL IS ITS OWN SENTENCE. With no tile carrying both a tilling and a sowing there is no window to be inside,
  // and the branch below would report it as `inside the best 3x20 window at undefined,undefined` - a coordinate that does
  // not exist, printed by the one reading a day with nothing in the ground gets.
  if (best.window === null) {
    return Object.freeze({
      ...counted,
      state: "not_achieved",
      reasonCode: "task_purpose_not_achieved",
      purpose: entry.purpose,
      missingFact: null,
      patch: declared,
      location: best.location,
      patchWindow: strip,
      detail: patchDetail(tally, "no tile carries both a tilling and a sowing"),
    });
  }
  if (best.holdsAll) {
    return Object.freeze({
      ...counted,
      state: "not_achieved",
      reasonCode: "task_purpose_not_achieved",
      purpose: entry.purpose,
      missingFact: null,
      patch: declared,
      location: best.location,
      patchWindow: strip,
      detail: patchDetail(
        tally,
        `inside the best ${String(strip.width)}x${String(strip.height)} window at ${String(strip.x)},${String(strip.y)}`,
      ),
    });
  }
  const largest = best.largestRectangle;
  return Object.freeze({
    ...counted,
    state: "not_achieved",
    reasonCode: "tiles_do_not_form_the_declared_patch",
    purpose: entry.purpose,
    missingFact: null,
    patch: declared,
    location: best.location,
    largestRectangle: largest,
    detail: patchDetail(
      tally,
      largest === null
        ? // MEASURED multiplayer-loop-f67a3061 (round 29): eighty-seven tiles tilled and none sown, so no tile is BOTH
          // and there is no rectangle to measure - and reading .width off that null crashed the judge, which took the whole
          // run down before it could write a verdict. "Nothing is both tilled and sown" is the fact; it needs a sentence.
          `no rectangle at all: not one of the ${String(declared.width)}x${String(declared.height)} declared tiles is both tilled and sown`
        : `the largest rectangle found is ${String(largest.width)}x${String(largest.height)} (${String(largest.area)} tiles), not the declared ${String(declared.width)}x${String(declared.height)}`,
    ),
  });
}

/** The plot as one reading: the count against the declared tiles, then the two facts that make it a PLOT. */
function describePlot(reading, declared, bought) {
  const counts =
    `${String(reading.plotTiles)}/${String(declared)} tiles sown and watered ` +
    `(sown ${String(reading.sownTiles)}, watered ${String(reading.wateredTiles)}) · ` +
    `tiles_not_under_crop_before=${String(reading.sownTiles)} · already_tilled=${String(reading.alreadyTilled)}`;
  const purchase = bought.length === 0 ? "nothing bought" : `bought=${bought.join(",")}`;
  const tiles = reading.plotTiles === 0 ? "" : ` · tiles ${reading.plot.map(tileKey).join(" ")}`;
  return `${counts} · ${purchase}${tiles}`;
}

/**
 * The verdict for a plot purpose: did the day leave the declared count of tiles tilled, sown and watered?
 *
 * <p>
 * THREE OUTCOMES, and the difference between the last two is the one this table keeps having to protect: `achieved` is
 * a plot of the declared count on ONE map with the seed bought; `not_achieved` is a day whose receipts are complete
 * evidence that it did not get there; `unproven` is a day whose tile-bearing receipts were refused - the evidence that
 * would have decided it exists and proved nothing, which is a floor rather than a total, and it carries the count so a
 * reader can tell "two tiles" from "sixty".
 * </p>
 */
function judgePlot(taskId, entry, receipts, admitted, refused, observations) {
  const declared = entry.plot.tiles;
  const bought = entry.boughtBy.filter((actionId) => admitted.some((receipt) => receipt.actionId === actionId));
  const best = bestPlotReading(entry, admitted);
  const tally = Object.freeze({
    plotTiles: best.plotTiles,
    plotSownTiles: best.sownTiles,
    plotWateredTiles: best.wateredTiles,
    plotAlreadyTilled: best.alreadyTilled,
    plotBoughtActions: Object.freeze(bought),
    detail: describePlot(best, declared, bought),
    // THE LIMITS ARE THE DAY'S OWN FACTS, from the one accessor that states them (`day-shortfall-facts.mjs`); the
    // map above is this verdict's reading and these strings are the day's, so neither is derived from the other.
    limitingFactors: readDayShortfallFacts({ taskId, receipts, observations }),
  });
  const tileProvingActionIds = new Set(
    [...entry.tilledBy, ...entry.sownBy, ...entry.wateredBy].map((proof) => proof.actionId),
  );
  const refusedTileProofs = refused.filter((receipt) => tileProvingActionIds.has(receipt.actionId)).length;
  if (refusedTileProofs > 0) {
    return Object.freeze({
      ...tally,
      state: "unproven",
      reasonCode: "task_purpose_evidence_without_postcondition",
      purpose: entry.purpose,
      missingFact: null,
      plot: entry.plot,
      location: best.location,
      detail:
        `${tally.detail} · ` +
        `${String(refusedTileProofs)} tile proofs were refused, so this count is a floor rather than the day's total`,
    });
  }
  if (best.plotTiles >= declared && bought.length > 0) {
    return Object.freeze({
      ...tally,
      state: "achieved",
      reasonCode: "task_purpose_achieved",
      purpose: entry.purpose,
      missingFact: null,
      plot: entry.plot,
      location: best.location,
      // Nothing limited a day that laid its plot, and a ledger here would invite a reader to look for the catch - the
      // same rule the strip's achieved branch keeps. What the day inherited is in the count, not in the limits.
      limitingFactors: Object.freeze([]),
    });
  }
  return Object.freeze({
    ...tally,
    state: "not_achieved",
    reasonCode: "task_purpose_not_achieved",
    purpose: entry.purpose,
    missingFact: null,
    plot: entry.plot,
    location: best.location,
    detail: `${tally.detail} · ${tally.limitingFactors.join(" \u00b7 ")}`,
  });
}

/**
 * The distinct things one day's receipts removed, by the action that removed each, and the count they add up to.
 *
 * <p>
 * A TARGET ID IS THE THING, and the same id twice is one thing: `cut_weeds` answers `weed_target_gone` on a tile an
 * earlier node already cut, `break_rock` answers `rock_source_gone` on the stone an earlier swing removed, and both carry
 * the `target` the earlier receipt carried. Counting receipts would read that as two pieces cleared, which is the
 * rounds-96 defect (twenty hoe swings on one tile is not a plot) in its other direction.
 * </p>
 * <p>
 * THE FIELD IS DECLARED PER ACTION (`clearedBy`), not assumed: every clearing action publishes its target today, and an
 * action that names it otherwise is a declaration here rather than a silent zero.
 * </p>
 * <p>
 * ONE COUNT FOR THE WHOLE DAY, WITH NO MAP AROUND IT, and that is safe BECAUSE OF THE PRODUCER: a clearing target id is
 * `<location>:<x>,<y>:<kind>:<item>` hashed (`BuildWeedTargetId` and its three siblings in
 * `integrations/stardew/farmhandexecutioncontroller.cs`), so the map is inside the identity this counts. Two maps can
 * therefore never mint one id for two pieces - which is what the receipts, carrying no `location`, could not prove on
 * their own.
 * </p>
 */
function clearedTargets(entry, admitted) {
  const fieldOf = new Map(entry.clearedBy.map((proof) => [proof.actionId, proof.targetField]));
  const targets = new Set();
  const byAction = new Map();
  for (const admittedReceipt of admitted) {
    const field = fieldOf.get(admittedReceipt.actionId);
    if (field === undefined) continue;
    const detail = admittedReceipt.receipt?.evidence?.detail;
    if (typeof detail !== "string") continue;
    const target = evidenceFields(detail).get(field);
    if (typeof target !== "string" || target.length === 0 || targets.has(target)) continue;
    targets.add(target);
    byAction.set(admittedReceipt.actionId, (byAction.get(admittedReceipt.actionId) ?? 0) + 1);
  }
  return { targets, byAction };
}

/**
 * The verdict for a clearing purpose: how many separate pieces came off the ground, against the declared count.
 *
 * <p>
 * THREE OUTCOMES, and the middle one is the floor the other criteria keep: `achieved` is the declared count of DISTINCT
 * targets; `unproven` is a day whose clearing receipts were refused - the evidence that would have decided it exists and
 * proved nothing - so the count is a floor rather than a total; `not_achieved` is a complete reading of a day that fell
 * short, and it carries the count it reached with the split by action so a reader can tell "four weeds and no rocks" from
 * "nothing found".
 * </p>
 * <p>
 * IT NAMES NO PLACE, deliberately. The purpose this replaces asked for "the east patch", which no published family
 * states - see `clearedPieces` - and inventing a place here would put the same unjudgeable demand back one layer down.
 * </p>
 */
function judgeClearedPieces(entry, admitted, refused) {
  const declared = entry.pieces.atLeast;
  const { targets, byAction } = clearedTargets(entry, admitted);
  const cleared = targets.size;
  const split = [...byAction].map(([actionId, count]) => `${actionId} ${String(count)}`).join(", ");
  const tally = Object.freeze({
    clearedPieces: cleared,
    clearedDeclared: declared,
    clearedByAction: Object.freeze(Object.fromEntries(byAction)),
    detail: `${String(cleared)}/${String(declared)} pieces cleared${split.length === 0 ? "" : ` (${split})`}`,
  });
  const readActionIds = new Set(entry.clearedBy.map((proof) => proof.actionId));
  const refusedReadings = refused.filter((receipt) => readActionIds.has(receipt.actionId)).length;
  const common = Object.freeze({ ...tally, purpose: entry.purpose, missingFact: null });
  if (cleared >= declared) return Object.freeze({ ...common, state: "achieved", reasonCode: "task_purpose_achieved" });
  if (refusedReadings > 0) {
    return Object.freeze({
      ...common,
      state: "unproven",
      reasonCode: "task_purpose_evidence_without_postcondition",
      detail:
        `${tally.detail} \u00b7 ${String(refusedReadings)} clearing receipt(s) were refused, so this count is a floor ` +
        "rather than the day's total",
    });
  }
  return Object.freeze({
    ...common,
    state: "not_achieved",
    reasonCode: "task_purpose_not_achieved",
    detail: `${tally.detail}${cleared === 0 ? " \u00b7 nothing_cleared" : ""}`,
  });
}

/**
 * The map a door transition's `actual` names, or null.
 *
 * The grammar is the Mod's own and the Host's (`parseWarpDestination` in `host/src/games/stardew/stardew-completion-contracts.ts`):
 * `<NameOrUniqueName>:x,y`, the name greedy up to the final colon so a map whose own name carries one still round-trips,
 * and the tile bounded the way every coordinate in this file is.
 */
function arrivalMapOf(value) {
  const match = /^(.*):(0|[1-9][0-9]*),(0|[1-9][0-9]*)$/u.exec(typeof value === "string" ? value : "");
  if (match === null) return null;
  const map = match[1];
  const x = Number(match[2]);
  const y = Number(match[3]);
  return map.length > 0 && map !== "none" && x <= 1000 && y <= 1000 ? map : null;
}

/**
 * The admitted receipts that state a map, in the two shapes the entry declares, each with the map it named.
 *
 * An arrival is read from the field its own receipt writes (`actual`), a conversation from the field its own receipt
 * writes (`location`), and both are the Mod's words: nothing here infers a map from a tile, and a receipt that names no
 * map contributes nothing rather than a guess.
 */
function townMapFacts(entry, admitted) {
  const arrivals = [];
  const conversations = [];
  for (const [index, admittedReceipt] of admitted.entries()) {
    const detail = admittedReceipt.receipt?.evidence?.detail;
    if (typeof detail !== "string") continue;
    const fields = evidenceFields(detail);
    const { arrival, conversation } = entry.town;
    if (arrival.actionIds.includes(admittedReceipt.actionId)) {
      const map = arrivalMapOf(fields.get(arrival.field));
      if (map !== null) arrivals.push(Object.freeze({ index, map, actionId: admittedReceipt.actionId }));
      continue;
    }
    if (!conversation.actionIds.includes(admittedReceipt.actionId)) continue;
    const map = mapOf(fields.get(conversation.field));
    if (map === null) continue;
    const npc = fields.get("npc") ?? fields.get("target") ?? null;
    conversations.push(Object.freeze({ index, map, actionId: admittedReceipt.actionId, npc }));
  }
  return { arrivals, conversations };
}

/** The maps a reading saw, and the ones no answer covers - the sentence every town verdict ends with. */
function describeTownMaps(maps, undeclared) {
  return (
    `maps=${maps.length === 0 ? "none" : maps.join(",")}` +
    (undeclared.length === 0 ? "" : ` · undeclared_maps=${undeclared.join(",")}`)
  );
}

/**
 * The verdict for a town purpose: did she go there, and did she speak to somebody after she arrived?
 *
 * <p>
 * BOTH HALVES ARE REQUIRED, because the day's own prompt asks for both and the two failures are different days: a run that
 * never left the farm and a run that walked to town and spoke to nobody. Each answer is a receipt - `travel`/`enter_exit`
 * for the arrival and `talk_to_npc` for the words - so the verdict never rests on what she said she did.
 * </p>
 * <p>
 * A REFUSED MAP RECEIPT IS A FLOOR, NOT A FAILURE, and only for the actions this criterion reads: `round77`'s rule. A
 * conversation in a map no answer covers is `not_achieved` AND NAMED (`undeclared_maps=`), so the one direction this
 * declaration can be incomplete in is visible instead of quiet.
 * </p>
 */
function judgeTownVisit(entry, admitted, refused) {
  const { arrivals, conversations } = townMapFacts(entry, admitted);
  const maps = [...new Set([...arrivals, ...conversations].map((candidate) => candidate.map))].sort();
  const undeclared = maps.filter((map) => !Object.hasOwn(TOWN_MAP_ANSWERS, map));
  const reading = Object.freeze({
    townMaps: Object.freeze(maps),
    townMapsUndeclared: Object.freeze(undeclared),
    purpose: entry.purpose,
    missingFact: null,
  });
  const arrival = arrivals.find((candidate) => inTownMap(candidate.map)) ?? null;
  const conversation =
    conversations.find(
      (candidate) => inTownMap(candidate.map) && arrival !== null && candidate.index > arrival.index,
    ) ?? null;
  if (arrival !== null && conversation !== null) {
    return Object.freeze({
      ...reading,
      state: "achieved",
      reasonCode: "task_purpose_achieved",
      townArrival: arrival,
      townConversation: conversation,
      detail:
        `a conversation in town: arrived in ${arrival.map} (${arrival.actionId}), then talked to ` +
        `${conversation.npc ?? "someone"} in ${conversation.map}`,
    });
  }
  const readActionIds = new Set([...entry.town.arrival.actionIds, ...entry.town.conversation.actionIds]);
  const refusedMapReceipts = refused.filter((receipt) => readActionIds.has(receipt.actionId)).length;
  if (refusedMapReceipts > 0) {
    return Object.freeze({
      ...reading,
      state: "unproven",
      reasonCode: "task_purpose_evidence_without_postcondition",
      townArrival: arrival,
      townConversation: conversation,
      detail:
        `${String(refusedMapReceipts)} receipt(s) that name a map were refused, so this reading is a floor rather than the ` +
        `day's total · ${describeTownMaps(maps, undeclared)}`,
    });
  }
  const seen = describeTownMaps(maps, undeclared);
  const townConversations = conversations.filter((candidate) => inTownMap(candidate.map));
  const finding = townVisitFinding({ arrival, conversations, townConversations, seen });
  return Object.freeze({
    ...reading,
    state: "not_achieved",
    reasonCode: "task_purpose_not_achieved",
    townArrival: arrival,
    townConversation: conversation,
    detail: finding,
  });
}

/**
 * Which half of a town purpose the day missed, in one sentence.
 *
 * Four days answer differently and a reader acts on each of them separately: never went, went and spoke to nobody, spoke
 * in town BEFORE going, and spoke somewhere that is not the town. One sentence per case, never one sentence for all four.
 */
function townVisitFinding({ arrival, conversations, townConversations, seen }) {
  if (arrival === null) return `she never entered a declared town map · ${seen}`;
  if (conversations.length === 0)
    return `she arrived in ${arrival.map} (${arrival.actionId}) and spoke to nobody · ${seen}`;
  if (townConversations.length > 0)
    return (
      `she arrived in ${arrival.map} (${arrival.actionId}) after the conversation: the words in ` +
      `${townConversations.map((candidate) => candidate.map).join(",")} came first · ${seen}`
    );
  return (
    `she arrived in ${arrival.map} and every conversation was outside a declared town map ` +
    `(${conversations.map((candidate) => candidate.map).join(",")}) · ${seen}`
  );
}

/**
 * Did the task's own purpose hold?
 *
 * `achieved` is reachable only through the criterion above. Everything else is named: `not_achieved` when the
 * receipts are complete evidence that the purpose did not hold, `unproven` when the receipts that would have decided it
 * carried no postcondition of their own, and `unjudged` when the criterion itself asks for a fact nothing publishes
 * (`missingFact`) - a purpose no receipt set can decide, and therefore no day of a run can be blamed for.
 *
 * `observations` is the snapshot rows the run saw (`{ location, soilTiles, cropTargets }`), and only a shape
 * criterion reads it: a purpose about three actions is decided by the receipts alone, while a purpose about a strip
 * of tiles may also count what the companion could see. Absent, the criterion reads the receipts.
 */
export function judgeTaskPurpose(taskId, receipts, observations = null) {
  const entry = TASK_PURPOSE_CRITERIA[taskId];
  const { admitted, unfinished, refused, attempted: turnedDownAttempts } = purposeReceipts(receipts);
  const common = Object.freeze({
    taskId,
    admittedActionIds: Object.freeze([...new Set(admitted.map((receipt) => receipt.actionId))].sort()),
    refusedReceipts: refused,
    // THE SWINGS THAT LANDED AND DID NOT FINISH. Reported beside the refusals and NOT blocking: a purpose that wanted
    // the stone gone has simply not got there, which is `not_achieved` and not "this run cannot tell".
    unfinishedReceipts: unfinished,
  });
  if (entry === undefined) {
    return Object.freeze({
      ...common,
      state: "unproven",
      reasonCode: "task_purpose_not_declared",
      purpose: null,
      missingFact: `no purpose criterion is declared for "${String(taskId)}", so nothing can say whether it was accomplished.`,
    });
  }
  if (entry.missingFact !== undefined) {
    return Object.freeze({
      ...common,
      state: "unjudged",
      reasonCode: "task_purpose_needs_an_unpublished_fact",
      purpose: entry.purpose,
      missingFact: entry.missingFact,
      // The sentence AND the fact as data: a run's own artifact then carries which fact the day wanted and the producer
      // that does not publish it, instead of leaving a reader to re-read this table to find out who would have to change.
      unpublishedFact: entry.unpublishedFact ?? null,
    });
  }
  if (entry.patch !== undefined) {
    return Object.freeze({ ...common, ...judgePatch(taskId, entry, admitted, refused, receipts, observations) });
  }
  // A plot is judged on the tiles it left behind, so it reads receipts the same way and never the step list - which is
  // what keeps "twenty tiles" from becoming "twenty receipts" (see the entry's own note).
  if (entry.plot !== undefined) {
    return Object.freeze({ ...common, ...judgePlot(taskId, entry, receipts, admitted, refused, observations) });
  }
  // A town purpose is decided by WHERE the receipts happened rather than by which actions returned: it reads a map field
  // out of two receipt shapes, so it is neither a step list nor a shape on a map (see the entry's own note).
  if (entry.town !== undefined) {
    return Object.freeze({ ...common, ...judgeTownVisit(entry, admitted, refused) });
  }
  // A clearing purpose is a COUNT of the things the receipts named, so it reads neither a step list nor a map: the
  // receipts it counts publish no map and no tile (see the entry's own note).
  if (entry.pieces !== undefined) {
    return Object.freeze({ ...common, ...judgeClearedPieces(entry, admitted, refused) });
  }
  if (criterionSatisfied(entry, admitted)) {
    // A STEP LIST CAN ONLY PROVE WHAT A RECEIPT NAMES, and some purposes are about a NUMBER the snapshot carries.
    // MEASURED `multiplayer-loop-a998908a` day 3: the sentence she read was 「下矿去看看，往深处走，敲点矿石回来。」, and the
    // two steps (`enter_mine`, `use_mine_ladder`) were satisfied by entering and taking the ladder **up** - `mine_left` -
    // with no rock broken and a deepest floor of 1. The day was recorded `achieved` and proved none of it.
    const held = entry.snapshot === undefined ? null : snapshotHolds(entry.snapshot, observations);
    if (held === null) {
      return Object.freeze({
        ...common,
        state: "achieved",
        reasonCode: "task_purpose_achieved",
        purpose: entry.purpose,
        missingFact: null,
      });
    }
    if (held.unmeasured === true) {
      // THE STEPS HELD AND NO SNAPSHOT NAMED THE NUMBER: that is not a day that failed, it is a day the record cannot decide.
      return Object.freeze({
        ...common,
        state: "unproven",
        reasonCode: "task_purpose_evidence_without_postcondition",
        purpose: entry.purpose,
        missingFact: null,
        detail: held.detail,
      });
    }
    return Object.freeze({
      ...common,
      state: "not_achieved",
      reasonCode: "task_purpose_not_achieved",
      purpose: entry.purpose,
      missingFact: null,
      detail: held.detail,
    });
  }
  // A refused receipt means the evidence that would have decided this purpose exists and proved nothing about the
  // action it named. That is not "the purpose did not hold"; it is "this run cannot tell", and it is treated as such -
  // FOR THE ACTIONS THIS CRITERION READS. Measured 2026-11-19 (`round77`, day 2, `mine_ladder_to_depth`): the day's
  // seven refused receipts were `move_to_tile`'s adjacency arrival and one `dismiss_modal` that said `modal=none`, while
  // the criterion reads `enter_mine` and `use_mine_ladder` and that day dispatched NEITHER - so the run was complete
  // evidence that no mine was entered, and it answered "cannot tell" instead. The patch criterion has scoped its
  // refusals this way since round38 (`judgePatch`); this is the same rule for a step list, and the exemption is the
  // reason a refusal can only ever produce `unproven` in the first place.
  // A REFUSED RECEIPT MEANS THE EVIDENCE THAT WOULD HAVE DECIDED THIS PURPOSE EXISTS AND PROVED NOTHING about the action it
  // named - but only when nothing MORE decisive was read. MEASURED `multiplayer-loop-3fb9de3b` day 3: the day's deepest floor
  // was 1 (the snapshot said so), and one refused receipt of an action the criterion reads turned the whole verdict into
  // `unproven`, which is the least useful of the three answers for a day that plainly did not go deep enough. A measurable
  // floor outranks a refusal, so it is asked first and the refusal branch only speaks when the floor cannot be read.
  const floorReading = entry.snapshot === undefined ? null : snapshotHolds(entry.snapshot, observations);
  if (floorReading !== null && floorReading.unmeasured !== true) {
    return Object.freeze({
      ...common,
      state: "not_achieved",
      reasonCode: "task_purpose_not_achieved",
      purpose: entry.purpose,
      missingFact: null,
      detail: floorReading.detail,
    });
  }
  if (refused.some((receipt) => criterionActionIdsOf(entry).has(receipt.actionId))) {
    return Object.freeze({
      ...common,
      state: "unproven",
      reasonCode: "task_purpose_evidence_without_postcondition",
      purpose: entry.purpose,
      missingFact: null,
    });
  }
  const detail = quantifiedProgressDetail(entry, admitted, turnedDownAttempts);
  return Object.freeze({
    ...common,
    state: "not_achieved",
    reasonCode: "task_purpose_not_achieved",
    purpose: entry.purpose,
    missingFact: null,
    ...(detail === undefined ? {} : { detail }),
  });
}
