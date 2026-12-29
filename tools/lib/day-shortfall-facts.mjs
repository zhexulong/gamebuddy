/**
 * EVERY KIND THIS ACCESSOR CAN PUT IN FRONT OF HER EAR, as one declaration.
 *
 * <p>
 * It exists because a fact kind is a vocabulary with two ends: this module emits it and one renderer turns it into a sentence.
 * The two drifted twice - `973d426fd` spoke `nothing_sown` as a machine word, and a Mod-side `clump_tool_too_weak` reached
 * the day judge with no consumer at all - because neither end could name the set. `gates/product/check-exhaustive-fact-renderers.mjs`
 * reads this array, refuses a kind the file emits but does not declare, and refuses a declared kind the renderer has no
 * sentence for.
 * </p>
 */
/** @public */
export const SHORTFALL_FACT_KINDS = Object.freeze([
  "seed_ledger",
  "seed_supply",
  "seed_held_unplanted",
  "tillable_not_tilled",
  "tilled_not_sown",
  "tile_proof_refused",
  "plot_short",
  "nothing_sown",
  "nothing_bought",
]);

/**
 * THE DAY'S OWN SHORTFALL, as facts a receipt or an observation states.
 *
 * <p>
 * THE ONE ACCESSOR ANYTHING THAT REACHES HER EAR MAY READ. A companion's morning line, a mid-day nudge and the
 * decision to restate the day are built from these strings - `seed_ledger:<item>[:<name>]:sown=..;bought=..;left=..`,
 * `tile_proof_refused:<n>`, `tillable_not_tilled:<n>`, `tilled_not_sown:<n>`, `nothing_sown`, `seed_supply:<shop>`,
 * `plot_short:<n>`, `nothing_bought` and `seed_held_unplanted:<held>@<sown>/<tillable>` - and from nothing else.
 * </p>
 * <p>
 * MEASURED, AND THE REASON THIS FILE EXISTS. The runner used to hand the JUDGE's own verdict into the fake player's
 * chat: `morningStallNudgeLines(taskSentence, livePurpose?.limitingFactors)` at the stall wake and again at the
 * restatement, and `dayCanNoLongerFinish(livePurpose?.limitingFactors)` between them. A verdict is the grading
 * criterion's own reading - it carries the window it found, the rectangle it compared against, the map it decided the
 * day was on - and once that wire existed, every later attempt to explain a short day invented a grader-only fact to
 * put in her ear (`tilled_not_sown`, the seed ledger, and a `largest_rectangle:4x7` that was retracted). The
 * vocabulary of the grading criterion must be UNABLE to reach the companion's input, so the facts moved out of the
 * judge and the wire was cut: `gates/product/check-oracle-isolation.mjs` fails naming the file and the field if a
 * module that reaches her input reads one of the judge's aggregates again.
 * </p>
 * <p>
 * WHAT THIS MODULE MAY AND MAY NOT SAY. It returns the fact STRINGS and never the geometry behind them: no window,
 * no rectangle, no per-map tile set, no `largestRectangle`. The counts a fact needs are computed here, from the
 * receipts that named a tile and the observations that described one, and they leave as a number inside a sentence a
 * reader can check against the same day's verdict. That is the boundary the isolation gate holds this file to by name.
 * </p>
 * <p>
 * WHAT IT COSTS. The criterion still decides WHICH actions prove a tile and how many tiles the day asked for, because
 * those are the day's declaration rather than the verdict's judgement; the module reads the criterion table
 * (`task-purpose-criteria.mjs`) and never the judge. The day's map is the one that proved the most tiles - the
 * criterion's window can only break a tie among maps that proved the same number, and a fact does not need a window
 * to say which map the day worked.
 * </p>
 */

import { readFileSync } from "node:fs";

import { clearedKinds, constantsIn, SOURCES } from "../../gates/stardew/audit-stardew-clearing-vocabulary.mjs";
import { DAILY_TASK_ACTION_HINTS } from "./multiday-daily-tasks.mjs";
import { COMPLETION_CONTRACT_ARTIFACT, hostArtifact, TASK_PURPOSE_CRITERIA } from "./task-purpose-criteria.mjs";

const REPOSITORY_ROOT = new URL("../../", import.meta.url);

function readOccupantClearers() {
  const constants = constantsIn(readFileSync(new URL(SOURCES.vocabulary, REPOSITORY_ROOT), "utf8"));
  const cleared = clearedKinds(readFileSync(new URL(SOURCES.catalog, REPOSITORY_ROOT), "utf8"), constants);
  // A catalog that parsed to nothing would answer "no action clears anything", which silently excuses every occupied
  // tile in every strip - the direction that reads like a finished patch.
  if (cleared.size === 0) throw new Error("stardew_clearing_vocabulary_has_no_cleared_kinds");
  return cleared;
}

const OCCUPANT_CLEARERS = readOccupantClearers();

/**
 * The occupant kinds ONE DAY's declared actions can clear - the tiles that day was asked to open, and no others.
 *
 * <p>
 * WHY THE DAY'S OWN ACTIONS AND NOT THE WHOLE CATALOG. `round96` stands on the difference: `chop_tree` fells a tree, and
 * that task's own declaration (`SCENARIO_TASK_ACTION_HINTS.clear_and_plant_long_patch` in
 * `multiday-daily-tasks.mjs`) leaves `chop_tree` out on purpose - "a tile a tree stands on is not a tile you till". A
 * reader that asked the catalog instead would call the tree tile openable ground and demand it, which is the verdict
 * that run was filed under. A task that DOES declare `chop_tree` tomorrow becomes answerable to trees with no edit here.
 * </p>
 * <p>
 * A patch task with no declared actions is refused by name (`declaredActions`): with none, everything would read as "no
 * action of this day clears it" and the criterion would agree with any short day.
 * </p>
 */
function patchClearableKinds(taskId) {
  const offered = new Set(declaredActions(taskId));
  const kinds = new Set();
  for (const [kind, clearers] of OCCUPANT_CLEARERS)
    if (clearers.some((actionId) => offered.has(actionId))) kinds.add(kind);
  return kinds;
}

/**
 * The actions ONE DAY declared it may reach for, refused by name when it declared none.
 *
 * The population every exclusion reading is drawn from, in one spelling: a receipt the day did not declare is not a
 * receipt about its patch, and a day with no declaration at all cannot be judged rather than judged leniently.
 */
function declaredActions(taskId) {
  const actions = DAILY_TASK_ACTION_HINTS[taskId];
  if (!Array.isArray(actions) || actions.length === 0)
    throw new Error(`stardew_patch_task_declares_no_actions:${String(taskId)}`);
  return actions;
}

/** Every action that clears at least one occupant kind, read from the catalog rather than listed here. */
const CLEARING_ACTION_IDS = new Set([...OCCUPANT_CLEARERS.values()].flat());

/**
 * THE MOD'S OWN WORDS FOR "THE TOOL SHE HOLDS CANNOT DO THIS", as one refusal spells them.
 *
 * <p>
 * TWO STATEMENTS, NEITHER A LIST WRITTEN HERE. `blocked_by=tool:<detail>` is the refusal's LAYER
 * (`RefusalLayerToken(RefusalLayerKind.Tool, ...)`, `integrations/stardew/RefusalLayer.cs`), and the reason code's own
 * family word carries what the ladder refused (`clump_tool_too_weak` - `ClumpToolRefusalCode` in
 * `farmhandexecutioncontroller.farmingconstructionactions.cs` mints it, and a second such ladder arrives as
 * `<family>_tool_too_weak` with no edit here). The layer decides WHETHER the day's own clearing action was refused for
 * the tool it holds; the family word decides what to call the occupant it could not cut.
 * </p>
 * <p>
 * MEASURED, AND THE REASON THIS EXISTS. `multiplayer-loop-1908e417` day 1: she selected exactly the declared 20x3 strip
 * at x 33..52, y 17..19, and tile (45,17) holds a hardwood clump her basic axe cannot cut - one `break_resource_clump`
 * answered `clump_tool_too_weak` with `remedy=reobserve_the_target_family`. `break_resource_clump` is in that day's own
 * declared actions, so `patchClearableKinds` counted `stump` as a kind the day owes and the judge treated the clump's
 * tile as work she failed to do. An obstacle the engine refused for tool level is an EXCLUDED OCCUPANT with a named
 * reason, not a tile she left standing.
 * </p>
 */
const TOOL_REFUSAL_LAYER = "tool";
const TOOL_LAYER_STATEMENT = /(?:^|;)blocked_by=tool(?::[^;]*)?(?:;|$)/u;
const TOOL_TOO_WEAK_FAMILY = /^([a-z][a-z0-9_]*)_tool_too_weak$/u;

function toolRefusalFamily(reasonCode, detail) {
  const family = TOOL_TOO_WEAK_FAMILY.exec(reasonCode);
  if (family !== null) return family[1];
  return TOOL_LAYER_STATEMENT.test(detail) ? TOOL_REFUSAL_LAYER : null;
}

/**
 * The fields a CLEARING refusal spells its tile in: a resource clump writes `tile` and the weeds clearance writes
 * `named_tile` - the two producers of this day's own clearing actions that name a coordinate at all.
 *
 * `target` IS DELIBERATELY NOT ONE, and it is not an omission: on this family `target` is the OPAQUE target id the caller
 * addressed (`target=debris_23` for a clump, `target=weed_01` for weeds), which is not a tile. A `till_soil` refusal does
 * write `target=x,y` - that receipt is read by `patchExcludedTiles` against its own field, and teaching the clearing
 * reader to parse `target` would make an id that happens to look like two numbers a coordinate.
 */
const REFUSAL_TILE_FIELDS = Object.freeze(["tile", "named_tile"]);

function tileFromEvidence(fields) {
  for (const field of REFUSAL_TILE_FIELDS) {
    const tile = tileOf(fields.get(field));
    if (tile !== null) return tile;
  }
  return null;
}

/**
 * THE TILES THE ENGINE REFUSED FOR TOOL LEVEL, on the actions the day itself declared.
 *
 * <p>
 * Returns the population with the reading - `examined` receipts of the day's own clearing actions, and the `refusals`
 * among them - so a caller can print `examined N receipt(s) · tool-level refusals M` and a zero is a measured zero
 * rather than a silence. Only the day's DECLARED clearing actions are read (`declaredActions` ∩ `CLEARING_ACTION_IDS`):
 * a refusal from an action the day never offered says nothing about the patch it declared.
 * </p>
 * <p>
 * A REFUSAL THAT NAMES NO TILE EXCLUDES NOTHING, and says so by not being in `refusals`: `chop_tree`'s
 * `tool_upgrade_insufficient` refusal (`DescribeDeclaredToolRefusal`) spells a slot and a tool and no coordinate, so there
 * is no tile to take out of a denominator and this reading never invents one.
 * </p>
 */
/**
 * THE TILES THE DAY COULD NOT STAND BESIDE, named so a short count can point at them.
 *
 * <p>
 * MEASURED `multiplayer-loop-8c2aa04d` (round 28): 58 of 60, and the verdict said only the number - while one receipt in the
 * same day read `till_soil` `rejected` `no_standing_tile:unreachable`. Two tiles were neither tilled nor excluded by an
 * occupant, and nothing in the sentence could tell that from "she stopped early". A tile the walk could not reach is its own
 * fact, not a missing tile.
 * </p>
 */
export function unreachableTiles(receipts) {
  const tiles = [];
  let examined = 0;
  for (const receipt of receipts ?? []) {
    if (receipt === null || typeof receipt !== "object") continue;
    examined += 1;
    if (receipt.state === "succeeded") continue;
    const reasonCode = typeof receipt.reasonCode === "string" ? receipt.reasonCode : "";
    if (!/no_standing_tile|unreachable/u.test(reasonCode)) continue;
    const detail = receipt.evidence?.detail;
    const tile = typeof detail === "string" ? tileFromEvidence(evidenceFields(detail)) : null;
    tiles.push(Object.freeze({ actionId: String(receipt.actionId ?? ""), reasonCode, tile }));
  }
  return Object.freeze({ examined, tiles: Object.freeze(tiles) });
}

export function toolRefusalExclusions(taskId, receipts) {
  const clearing = new Set(declaredActions(taskId).filter((actionId) => CLEARING_ACTION_IDS.has(actionId)));
  const refusals = [];
  let examined = 0;
  for (const receipt of receipts ?? []) {
    if (receipt === null || typeof receipt !== "object") continue;
    if (!clearing.has(receipt.actionId)) continue;
    examined += 1;
    if (receipt.state === "succeeded") continue;
    const detail = receipt.evidence?.detail;
    if (typeof detail !== "string") continue;
    const reasonCode = typeof receipt.reasonCode === "string" ? receipt.reasonCode : "";
    if (reasonCode.length === 0) continue;
    const family = toolRefusalFamily(reasonCode, detail);
    if (family === null) continue;
    const tile = tileFromEvidence(evidenceFields(detail));
    if (tile === null) continue;
    refusals.push(Object.freeze({ tile, kind: family, reasonCode }));
  }
  return Object.freeze({ examined, refusals: Object.freeze(refusals) });
}

/**
 * The Mod's two words for a tile the Hoe could not open: something stands on it (`soil_not_diggable:occupied:tree`), or
 * the map itself says the ground is not soil (`soil_not_diggable:not_map_diggable`).
 *
 * The second was missing here until `round15` (`multiplayer-loop-5b8e09e7`): a declared 3x20 strip whose whole y=17 row
 * is grass, three tiles no amount of work could open, and the day reported `patchTillableTiles: 60` because the row had
 * never been refused at the Hoe - she read `不可锄` from the rectangle first and skipped it. A surface cannot be cleared by
 * any action, so it is excluded without asking which actions the day declares.
 */
const PATCH_OCCUPANT_REFUSAL = /^soil_not_diggable:occupied:(.+)$/u;
const PATCH_NOT_DIGGABLE_REFUSAL = /^soil_not_diggable:not_map_diggable$/u;

/**
 * The tiles of the day's rectangle the day was never asked for: a standing occupant no action IT declares clears.
 *
 * <p>
 * The fact comes from the REFUSAL, which is the only receipt that names a tile the day could not work: `till_soil`
 * answered `soil_not_diggable:occupied:tree` with `target=60,22`, so the tile AND the kind are the Mod's own statement
 * and neither is inferred here. An occupant the day's own actions CAN clear is deliberately not excluded - a weed left
 * standing in the strip is work it owes, and a criterion that excused it would grade nothing.
 * </p>
 * <p>
 * WHAT THIS DOES NOT READ: the refusal carries no `location` (its evidence is `target`, `diggable_tiles`,
 * `diggable_nearest`, `search_radius`), so an excluded tile is read against the strip each map's own admitted tiles
 * form. It can only ever shrink the denominator of a window that covers it, and the two strips a day proves on two maps
 * are already never added together (`patchTileFacts` groups by map).
 * </p>
 * <p>
 * THREE SOURCES, and each is the Mod saying something this module cannot infer: a Hoe refusal that named a tile and why
 * the ground refused it, a discovery row naming what stands on a tile no declared action clears, and - first, because it
 * is the strongest - a clearing action the day ITSELF declared that the engine refused for tool level
 * (`toolRefusalExclusions`). The third is not filtered through `clearable`: the engine has already answered that
 * question about the tool she holds, and a criterion that re-asked it would demand a tile nothing on hand can open.
 * </p>
 */
/**
 * The exclusions the engine's own tool-level refusals name, keyed by tile: the strongest reading of the three, so it is
 * laid first and the Hoe refusals and observations below only add tiles it did not name.
 */
function toolRefusalExclusionMap(taskId, receipts) {
  const byTile = new Map();
  for (const refusal of toolRefusalExclusions(taskId, receipts).refusals) {
    const key = tileKey(refusal.tile);
    if (!byTile.has(key)) byTile.set(key, refusal);
  }
  return byTile;
}

export function patchExcludedTiles(entry, taskId, receipts, observations = null) {
  const tillActionIds = new Set(entry.tilledBy.map((proof) => proof.actionId));
  const clearable = patchClearableKinds(taskId);
  const byTile = toolRefusalExclusionMap(taskId, receipts);
  for (const receipt of receipts ?? []) {
    if (receipt === null || typeof receipt !== "object") continue;
    if (receipt.state === "succeeded") continue;
    if (!tillActionIds.has(receipt.actionId)) continue;
    const detail = receipt.evidence?.detail;
    if (typeof detail !== "string") continue;
    const reasonCode = typeof receipt.reasonCode === "string" ? receipt.reasonCode : "";
    const match = PATCH_OCCUPANT_REFUSAL.exec(reasonCode);
    const notDiggable = match === null && PATCH_NOT_DIGGABLE_REFUSAL.test(reasonCode);
    if (match === null && !notDiggable) continue;
    const kind = match === null ? "surface" : match[1];
    if (clearable.has(kind)) continue;
    const tile = tileOf(evidenceFields(detail).get("target"));
    if (tile === null) continue;
    const key = tileKey(tile);
    if (!byTile.has(key)) byTile.set(key, Object.freeze({ tile, kind, reasonCode: receipt.reasonCode }));
  }
  for (const observed of observedOccupants(observations)) {
    if (clearable.has(observed.kind)) continue;
    const key = tileKey(observed.tile);
    if (!byTile.has(key))
      byTile.set(
        key,
        Object.freeze({ tile: observed.tile, kind: observed.kind, reasonCode: `observed_occupant:${observed.family}` }),
      );
  }
  return Object.freeze([...byTile.values()]);
}

/**
 * The occupant kinds a discovery FAMILY publishes, as the tile the row names.
 *
 * The kind is the word the Mod's own refusal uses (the occupant type's name, lowercased), so a row read here and a refusal
 * read above cannot disagree about what stands on a tile. Only families whose kind is certain are listed: a row that
 * guesses would shrink a denominator on a guess.
 */
const OBSERVED_OCCUPANT_FAMILIES = new Map([["treeChopSourceTargets", "tree"]]);

function observedOccupants(observations) {
  const found = [];
  if (observations === null || typeof observations !== "object") return found;
  // THE DAY HANDS A LIST (one compact reading per clock tick) and other callers hand one full snapshot; both are read, so a
  // tree she walked past in the morning still excludes its tile at dusk.
  const entries = Array.isArray(observations) ? observations : [observations];
  const push = (family, kind, row) => {
    const x = Number(row?.x);
    const y = Number(row?.y);
    if (Number.isSafeInteger(x) && Number.isSafeInteger(y)) found.push({ family, kind, tile: { x, y } });
  };
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object") continue;
    for (const [family, kind] of OBSERVED_OCCUPANT_FAMILIES) {
      for (const row of Array.isArray(entry[family]) ? entry[family] : []) push(family, kind, row);
    }
    if (OBSERVED_OCCUPANT_FAMILIES.has("treeChopSourceTargets")) {
      const kind = OBSERVED_OCCUPANT_FAMILIES.get("treeChopSourceTargets");
      for (const row of Array.isArray(entry.treeTiles) ? entry.treeTiles : []) push("treeChopSourceTargets", kind, row);
    }
  }
  return found;
}

/**
 * The admitted evidence a purpose may read: one entry per receipt that is BOTH a success state AND its own
 * action's postcondition, as the Host decides that question.
 *
 * THREE ANSWERS, NOT TWO. A `succeeded` receipt is admitted, unfinished or refused, and the difference between the last
 * two is the difference between "the action did what one dispatch does and the postcondition is further on" and "this
 * receipt proves nothing at all". The Host is the one that decides which, and it says so in its own words
 * (`before_its_postcondition:<reasonCode>`, `host/src/extensions/stardew/stardew-completion-contracts.ts`); this module does not re-decide
 * it.
 *
 * WHY THE THIRD LIST EXISTS. Measured 2026-11-22 (`round90`, day 1 `mine_delve`): four `break_rock` receipts came back
 * `succeeded` with `removed=false;durability_after=1` - one hit of two on a stone that was still standing - and this
 * module filed all four as `succeeded_receipt_without_its_own_postcondition`, which reads as "the Host cannot read
 * this" about receipts it reads in full. One label for three facts teaches the next reader that four honest swings were
 * a contract hole. The reading a caller gets is `succeeded_before_its_postcondition:<actionId>:<warrant>`, and it blocks
 * nothing: the swing landed, and the purpose that wants the stone gone simply has not got there yet.
 *
 * The admitted entry keeps the receipt it admitted, so a criterion about tiles reads the SAME evidence the Host just
 * validated instead of re-deciding admission: one authority per fact, even when the fact is "this receipt proves a
 * tile".
 *
 * A receipt set is only readable against the Host's OWN contract (`host/dist-test/extensions/stardew/stardew-completion-contracts.js`). When
 * that artifact was never built, this call refuses by name - `host_dist_test_artifact_absent: run pnpm --dir host
 * build:test` - naming the action whose verdict it wanted, rather than admitting nothing and reporting an empty day.
 */
export function purposeReceipts(receipts) {
  const admitted = [];
  const unfinished = [];
  const refused = [];
  const attempted = [];
  for (const receipt of receipts ?? []) {
    if (receipt === null || typeof receipt !== "object") continue;
    const actionId = receipt.actionId;
    if (typeof actionId !== "string" || actionId.length === 0) continue;
    // AN ATTEMPT THE WORLD TURNED DOWN IS STILL AN ATTEMPT. MEASURED on run `c13aca8b`: day 2 carried two
    // `fish_here` receipts, both `state: "failed"` with `reasonCode: "water_not_fishable:not_water"`, and the day's
    // purpose sentence said "never attempted … fish_here" - because this line dropped every non-succeeded receipt
    // before anything could count it. The reader could not tell "she never tried" from "she tried and the world
    // said no", which is the one distinction that sentence exists to make.
    //
    // It is NOT a completion refusal (`refused` above) and not an admission: the completion contract judges what a
    // success claims, so a failed attempt has no postcondition to judge. It is filed on its own so every caller can
    // see that the action was reached.
    if (receipt.state !== "succeeded") {
      attempted.push(
        Object.freeze({
          actionId,
          state: typeof receipt.state === "string" ? receipt.state : "unknown",
          reasonCode: typeof receipt.reasonCode === "string" ? receipt.reasonCode : null,
        }),
      );
      continue;
    }
    const { judgeStardewCompletionEvidence } = hostArtifact(
      COMPLETION_CONTRACT_ARTIFACT,
      `the completion verdict of \`${actionId}\`'s \`succeeded\` receipt`,
    );
    const verdict = judgeStardewCompletionEvidence(actionId, {
      state: receipt.state,
      reasonCode: typeof receipt.reasonCode === "string" ? receipt.reasonCode : "",
      evidence: receipt.evidence,
    });
    if (verdict.accepted === true) {
      admitted.push(Object.freeze({ actionId, receipt }));
      continue;
    }
    const BEFORE_ITS_POSTCONDITION = "before_its_postcondition:";
    if (typeof verdict.refusal === "string" && verdict.refusal.startsWith(BEFORE_ITS_POSTCONDITION)) {
      unfinished.push(
        Object.freeze({
          actionId,
          reasonCode: "succeeded_before_its_postcondition",
          warrant: verdict.refusal.slice(BEFORE_ITS_POSTCONDITION.length),
        }),
      );
      continue;
    }
    refused.push(Object.freeze({ actionId, reasonCode: "succeeded_receipt_without_its_own_postcondition" }));
  }
  return Object.freeze({
    admitted: Object.freeze(admitted),
    unfinished: Object.freeze(unfinished),
    refused: Object.freeze(refused),
    attempted: Object.freeze(attempted),
  });
}

/**
 * The fields of the Mod's evidence literal, as the producer wrote them.
 *
 * A lenient reader on purpose: this parses what admission ALREADY accepted, so a field it cannot read costs a tile
 * rather than a verdict - and a criterion that loses a tile reports `unproven` or a smaller count, never an
 * achievement it did not see.
 */
export function evidenceFields(detail) {
  const fields = new Map();
  for (const part of detail.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    const field = part.slice(0, separator);
    if (!fields.has(field)) fields.set(field, part.slice(separator + 1));
  }
  return fields;
}

/** A tile the way the Mod spells one - `x,y`, both within the map's coordinate bound - or null. */
export function tileOf(value) {
  const match = /^(0|[1-9][0-9]*),(0|[1-9][0-9]*)$/u.exec(typeof value === "string" ? value : "");
  if (match === null) return null;
  const x = Number(match[1]);
  const y = Number(match[2]);
  return x <= 1000 && y <= 1000 ? Object.freeze({ x, y }) : null;
}

export const tileKey = (tile) => `${String(tile.x)},${String(tile.y)}`;

/**
 * The seed a receipt put in the ground, or null when it put none there.
 *
 * ONE SPELLING OF "THIS TILE WAS SOWN": an action the entry declares as a SOWING (`sownBy` on a plot, the crop proofs
 * of a patch) that also names the `item` it spent. `plant_seed`'s postcondition carries `item`, `inventory_before` and
 * `inventory_after`; a `water_crop` carries the water it spent and no seed, so it proves a crop without proving a
 * sowing. Adding a second declaration of which actions sow would be the same fact written twice, and the two copies
 * would drift.
 */
const sowingProofsOf = (entry) => entry.sownBy ?? entry.croppedBy;

function sownSeed(entry, actionId, fields) {
  if (!sowingProofsOf(entry).some((proof) => proof.actionId === actionId)) return null;
  const item = fields.get("item");
  return typeof item === "string" && item.length > 0 ? item : null;
}

/**
 * The tiles the run proved, grouped by the map they are on.
 *
 * Two sources, and they are not the same kind of fact. A receipt proves what IT changed, and the tile it names is
 * part of that action's own postcondition, so the coordinate is exactly as trustworthy as the receipt. An observed
 * row is what the companion could see at one moment, and it is read as it describes itself: a `cropTargets` row is a
 * crop, while a `soilTiles` row counts as tilled ONLY when the row's own `hoeDirt` says so - the Mod's
 * `DiscoverSoilTiles` skips every tile that already has HoeDirt, because the family is the `till_soil` target list,
 * and counting those rows as tilled would let untilled ground be reported as a finished plot.
 *
 * `sown` is the subset of `cropped` that a receipt proved by naming the seed it spent (`sownSeed`). It exists because
 * "a crop is on this tile" and "a seed went into this tile" answer differently: a day that waters the crops of an
 * earlier week proves forty crops and sows none, and a verdict that called those forty "sown" would report a patch
 * day she never planted.
 *
 * AND A TILE A SOWING NAMED IS TILLED GROUND. `plant_seed` succeeded ON that tile, and the one place a seed goes is
 * tilled soil, so the receipt that proves the seed also proves the ground under it - whether this day's Hoe turned it or
 * a day before did. The rule is the header's: the strip's state at the end of the day, never the swings that got it
 * there. One observation can still contradict it, and only one: a `soilTiles` row whose own `hoeDirt` is `false` says
 * the Hoe can turn that tile NOW, and a receipt and an observation that disagree are not a strip laid. That is why the
 * contradiction is read before the inference and kept per map.
 */
export const mapOf = (location) =>
  typeof location === "string" && location.length > 0 && location !== "none" ? location : null;

export function patchTileFacts(entry, admitted, observations) {
  const byLocation = new Map();
  const factsFor = (location) => {
    const existing = byLocation.get(location);
    if (existing !== undefined) return existing;
    const created = { tilled: new Map(), cropped: new Map(), sown: new Map(), untilled: new Set() };
    byLocation.set(location, created);
    return created;
  };
  for (const admittedReceipt of admitted) {
    const proofs = [...entry.tilledBy, ...entry.croppedBy].filter(
      (proof) => proof.actionId === admittedReceipt.actionId,
    );
    const detail = admittedReceipt.receipt?.evidence?.detail;
    if (proofs.length === 0 || typeof detail !== "string") continue;
    const fields = evidenceFields(detail);
    const location = mapOf(fields.get("location"));
    const tile = tileOf(fields.get(proofs[0].tileField));
    if (location === null || tile === null) continue;
    const facts = factsFor(location);
    for (const proof of proofs) {
      if (entry.tilledBy.includes(proof)) {
        facts.tilled.set(tileKey(tile), tile);
        continue;
      }
      facts.cropped.set(tileKey(tile), tile);
      if (sownSeed(entry, admittedReceipt.actionId, fields) !== null) facts.sown.set(tileKey(tile), tile);
    }
  }
  const observedOn = mapOf(observations?.location);
  if (observedOn !== null) {
    const facts = factsFor(observedOn);
    for (const row of observations?.soilTiles ?? []) {
      const tile = tileOf(`${String(row?.x)},${String(row?.y)}`);
      if (tile === null) continue;
      if (row?.hoeDirt === true) facts.tilled.set(tileKey(tile), tile);
      else if (row?.hoeDirt === false) {
        facts.untilled.add(tileKey(tile));
        // THE WORLD OVERRULES THE RECEIPT: a later read that says bare is the newer fact (cea1e9a5: 60 receipts, 48 in the save).
        facts.tilled.delete(tileKey(tile));
      }
    }
    for (const row of observations?.cropTargets ?? []) {
      const tile = tileOf(`${String(row?.x)},${String(row?.y)}`);
      if (tile !== null) facts.cropped.set(tileKey(tile), tile);
    }
  }
  for (const facts of byLocation.values()) {
    // THE GROUND THE DAY HOLDS, which is the state the strip is judged on: a tile the day's Hoe named, plus a tile a
    // sowing proved and no observation contradicted. `tilled` stays what the Hoe named, so `tilled 20` in a verdict still
    // means twenty swings or settlements and never twenty plus whatever she sowed into.
    facts.ground = new Map(facts.tilled);
    for (const [key, tile] of facts.sown) if (!facts.untilled.has(key)) facts.ground.set(key, tile);
  }
  return byLocation;
}

/**
 * THE NAME EACH SEED WAS PUBLISHED UNDER, so the ledger can speak it instead of the item id.
 *
 * <p>
 * THE NAME IS NOT WRITTEN DOWN HERE AND IS NOT DERIVED FROM THE ID. The Mod already publishes it: a
 * `seedSupplyTargets` row carries the seed's `qualifiedItemId` beside its `displayName`
 * (`DiscoverSeedSupplyTargets`, which answers `RequireDisplayName(seedId)`), and the runner keeps the pair for the whole
 * day because `observations` is a rolling window of the last eight readings while the ledger is the day's.
 * </p>
 * <p>
 * A NAME EQUAL TO THE ITEM IS NO NAME. `RequireDisplayName` falls back to the qualified id when the game has no row for
 * an item, so `displayName: "(O)472"` is the Mod saying it has no name for that seed - and a fact that carried it would
 * put back the very token this field exists to stop speaking.
 * </p>
 */
function publishedSeedNames(observations) {
  const byItem = new Map();
  if (observations === null || typeof observations !== "object") return byItem;
  const entries = Array.isArray(observations) ? observations : [observations];
  for (const entry of entries) {
    for (const row of Array.isArray(entry?.seedNames) ? entry.seedNames : []) {
      const item = row?.qualifiedItemId;
      const name = row?.displayName;
      if (typeof item !== "string" || item.length === 0) continue;
      if (typeof name !== "string" || name.length === 0 || name === item) continue;
      byItem.set(item, name);
    }
  }
  return byItem;
}

/**
 * The seed each planting spent, in the words of the receipt that spent it.
 *
 * `plant_seed`'s own postcondition carries `item`, `inventory_before` and `inventory_after`, so the pack's count of
 * THAT seed before the day's first sowing and after its last is a published fact rather than an inference. It is the
 * number that tells "sown 2, and the pack was empty" from "sown 2 of 60, and seed was never the limit".
 *
 * An unpublished count stays `unknown` rather than becoming zero, for the reason every count in this product does: a
 * zero derived from an absence tells a reader she holds none of a seed nobody counted.
 */
function seedLedger(entry, admitted, observations = null) {
  const names = publishedSeedNames(observations);
  const byItem = new Map();
  const entryFor = (item) => {
    const existing = byItem.get(item);
    if (existing !== undefined) return existing;
    const created = { item, name: names.get(item) ?? null, before: "unknown", after: "unknown", sown: 0, bought: 0 };
    byItem.set(item, created);
    return created;
  };
  for (const admittedReceipt of admitted) {
    const detail = admittedReceipt.receipt?.evidence?.detail;
    if (typeof detail !== "string") continue;
    const fields = evidenceFields(detail);
    // A DAY THAT BOUGHT IS NOT A DAY THAT SOWED: measured `multiplayer-loop-5b8e09e7`, a day sowed 15, bought 40, sowed 28
    // and ended holding 12, and the ledger read `15->12` - the difference between the first sowing's pack and the last
    // one's, spanning the purchase, which reads as "three seeds were used". The seed that a sowing spent and the seed a
    // counter sold are two receipts, so both are counted here.
    if (admittedReceipt.actionId === SEED_PURCHASE_ACTION_ID) {
      const item = fields.get("item");
      if (typeof item !== "string" || item.length === 0) continue;
      const ledger = entryFor(item);
      const purchased = heldCount(fields.get("purchased"));
      ledger.bought = addCount(ledger.bought, purchased);
      // A PURCHASE IS THE LAST THING THE LEDGER KNOWS ABOUT THE PACK. `left` was read only from a SOWING receipt's
      // `inventory_after`, so a day that sowed its last seed and THEN walked to Pierre read `left=0` while holding 35:
      // measured `multiplayer-loop-cf5a22e4`, ten sows of (O)433 and fifteen of (O)472 brought both to zero, and the
      // purchase at 13:40 left `owned_after=35` that the ledger never looked at. What the counter says she owns is the
      // freshest fact about that item, so it wins.
      const owned = heldCount(fields.get("owned_after"));
      if (owned !== "unknown") ledger.after = owned;
      continue;
    }
    const item = sownSeed(entry, admittedReceipt.actionId, fields);
    if (item === null) continue;
    const ledger = entryFor(item);
    ledger.sown += 1;
    if (ledger.before === "unknown") ledger.before = heldCount(fields.get("inventory_before"));
    ledger.after = heldCount(fields.get("inventory_after"));
  }
  return [...byItem.values()].sort((left, right) => left.item.localeCompare(right.item));
}

/** The one action a seed counter answers to; a purchase names the item and the count the counter sold. */
const SEED_PURCHASE_ACTION_ID = "shop_purchase";

/**
 * One seed's day, in the three counts a receipt can prove: what a sowing spent, what a counter sold, what the pack held at
 * the last sowing. The old spelling was the last sowing's pack minus the first one's, which across a purchase read as
 * "three seeds used" for a day that sowed forty-three (`multiplayer-loop-5b8e09e7`).
 *
 * THE NAME RIDES IN THE HEAD, between the item and the counts, for two reasons: a reader of the fields (`left=0`,
 * `bought=0`) keeps parsing them where they always were, and a name that is absent leaves no token behind - the fact
 * simply has one head segment. `seedLedgerLine` is the only place either shape is written.
 */
const seedLedgerLine = (seed) =>
  `seed_ledger:${seed.item}${seed.name === null ? "" : `:${seed.name}`}:sown=${String(seed.sown)};` +
  `bought=${String(seed.bought)};left=${String(seed.after)}`;

/** Two counts, where either may be `unknown`: an unpublished count never becomes a zero by arithmetic. */
function addCount(left, right) {
  return typeof left === "number" && typeof right === "number" ? left + right : "unknown";
}

/** A published count, or `unknown`. `Number("")` is 0, which is why an absent field is read as text first. */
function heldCount(value) {
  return typeof value === "string" && /^(0|[1-9][0-9]*)$/u.test(value) ? Number(value) : "unknown";
}

/**
 * WHERE THE SEEDS SHE RAN OUT OF ARE SOLD, when the day left ground unsown and bought nothing.
 *
 * <p>
 * MEASURED `multiplayer-loop-43288935` day one: 59 tiles tilled, 25 sown, every seed ledger ending `left=0`, and no
 * `shop_purchase` at all - while the world was publishing an open seed row the whole time. The verdict said only
 * `tilled_not_sown:34`, which is the shape of the day and not the step it was missing.
 * </p>
 * <p>
 * THE BAG IS THE LEDGER, NOT A SECOND READING OF THE RECEIPTS. The first version of this parsed `inventory_after` out of
 * the receipts again, and was silently dead: `purposeReceipts` hands its callers `{ actionId, receipt }` wrappers, so
 * every field it looked for was `undefined`, `remaining.size` was 0, and the factor never appeared - the same "a second
 * spelling of one fact" this lane keeps finding. `seedLedger` already answers "what did the day end holding", so the
 * rows it returns are the only input here.
 * </p>
 */
export function seedSupplyUnused(ledgers, groundUnsown, observations) {
  if (!groundUnsown) return [];
  if (ledgers.length === 0) return [];
  // A PURCHASE IS NOT A SUPPLY. MEASURED `multiplayer-loop-357d61a0`: she bought 20 seeds at 11:00, planted them, ran dry
  // with eight tilled tiles empty, and this guard's `bought > 0` silenced every `seed_supply` fact for the rest of the day - so
  // the four restatements said 「种子一颗不剩」 and never once said a counter was open, and she never went back. Only a pack that
  // still HOLDS seed after the purchase makes the shop irrelevant.
  if (ledgers.some((seed) => seed.bought > 0 && Number(seed.after) > 0)) return [];
  // `unknown` is not "empty": a day whose pack was never read cannot be told to go shopping.
  const held = ledgers.map((seed) => Number(seed.after));
  if (held.some((count) => !Number.isFinite(count))) return [];
  if (held.some((count) => count > 0)) return [];
  const rows = Array.isArray(observations) ? observations : [observations];
  // AN EMPTY LIST IS NOT A CLOSED SHOP. MEASURED `multiplayer-loop-6a68c094`: 566 `openNow:true` rows in her own sessions and
  // the day still said `seed_supply:no_shop_open`, because the newest observation was taken on the farm, where this family
  // publishes no rows at all - so the fact answered "no shop is open" from a reading that never mentioned a shop. The newest
  // reading that CARRIED shop rows answers; a day whose readings never carried any says it never looked.
  const latest = rows.filter((row) => Array.isArray(row?.seedSupply) && row.seedSupply.length > 0).at(-1);
  if (latest === undefined) return ["seed_supply:not_observed"];
  const open = latest.seedSupply.filter((row) => row?.openNow === true);
  // A SHOP ROW IS A READING, AND A READING HAS AN HOUR. MEASURED `multiplayer-loop-cd46ecef`: the day report's facts still said
  // `seed_supply:混合种子` at 23:00, hours after the counter closed, because the row was the last one the day had OBSERVED - and
  // `dayCanNoLongerFinish` read that unstamped fact as "a counter is open right now", which is what kept the day "reachable" all
  // afternoon. The hour travels with the fact so the consumer can tell "open now" from "was open when I looked"; a reading with no
  // hour says so rather than claiming to be current.
  const hhmm = Number(latest?.hhmm);
  const stamp = Number.isFinite(hhmm) && hhmm > 0 ? `@${String(hhmm)}` : "@unknown";
  // THE NEGATIVE READING CARRIES ITS HOUR TOO, for the same reason the positive one does: "no shop is open" is a claim about
  // the minute it was read, and without the hour it is read as a claim about now.
  return open.length === 0
    ? [`seed_supply:no_shop_open${stamp}`]
    : open.map((row) => `seed_supply:${offeredSeedName(row)}${stamp}`);
}

/**
 * THE SEED AN OPEN COUNTER IS SELLING, by the name the world published for it - and `unnamed_seed` when it published none.
 *
 * <p>
 * THE FALLBACK CANNOT BE THE ID HERE EITHER. This row's `displayName` is the seed's own name
 * (`DiscoverSeedSupplyTargets` -> `RequireDisplayName(seedId)`), and that resolver answers the QUALIFIED ITEM ID when the
 * game has no row for the item - which would put `(O)472` in her ear through the shop sentence instead of through the
 * ledger. The id is the row's identity and its own field, so a name equal to it is no name; so is an absent one.
 * </p>
 * <p>
 * AND A NAMELESS ROW IS STILL AN OPEN COUNTER. The earlier reading required a string `displayName` to count a row as open,
 * which answered `no_shop_open` for a counter that was open and had no name for its stock - a false negative about the one
 * thing the fact exists to say.
 * </p>
 */
function offeredSeedName(row) {
  const name = row?.displayName;
  if (typeof name !== "string" || name.length === 0) return "unnamed_seed";
  const item = row?.qualifiedItemId;
  return typeof item === "string" && item === name ? "unnamed_seed" : name;
}

/**
 * A DAY THAT HELD SEED AND STOPPED SHORT OF ITS WINDOW, named beside the count it reached.
 *
 * <p>
 * MEASURED `multiplayer-loop-11d02c41` day 1: `51/60 tiles in the window tilled and sown`, the ledger
 * `seed_ledger:(O)472:sown=51;bought=90;left=54`, and `tilled_not_sown` ABSENT - the nine missing tiles were never turned -
 * so all three seed factors beside it stayed silent and the verdict said only "51/60": the shape of the day rather than the
 * step it stopped at. Fifty-four seeds were in her pack while nine tiles of the strip she was asked for stood bare, and that
 * is the one fact none of the neighbours states.
 * </p>
 * <p>
 * WHICH IS WHY IT SPEAKS ONLY IN THE HOLE BETWEEN THEM. `seedSupplyUnused` owns the empty bag (`left=0`, nothing bought),
 * and `tilled_not_sown` owns ground she turned and did not sow; naming either again here would be one fact in two
 * spellings. That is why the caller hands it `tilledNotSown` - the very flag that printed `tilled_not_sown` - rather than
 * the two counts to compare again. A full window owes nothing, and `unknown` is not zero: a ledger nobody read cannot be
 * told to go back to the field with the seed still in hand.
 * </p>
 */
export function heldSeedShortfall(ledgers, { tileCount, tillableTiles, tilledNotSown }) {
  // A DENOMINATOR NOBODY COMPUTED IS NOT A SHORTFALL, and a window that is full owes nothing.
  if (!(Number.isFinite(tillableTiles) && Number.isFinite(tileCount))) return [];
  if (tileCount >= tillableTiles) return [];
  if (tilledNotSown === true) return [];
  // AN UNREAD BAG IS NOT AN EMPTY ONE: `seedLedger` writes `unknown` for a count nobody published.
  const held = ledgers.map((seed) => Number(seed?.after));
  if (held.length === 0 || held.some((count) => !Number.isFinite(count))) return [];
  const total = held.reduce((sum, count) => sum + count, 0);
  if (total <= 0) return [];
  return [`seed_held_unplanted:${String(total)}@${String(tileCount)}/${String(tillableTiles)}`];
}

/**
 * The tiles one day's receipts named, grouped by the map they are on, split by what each receipt PROVES.
 *
 * <p>
 * One map at a time, for the reason the strip is read that way: Stardew's coordinates restart at `(0, 0)` in every
 * location, so a plot half on the Farm and half in the greenhouse names the same coordinates as one plot and would be
 * counted as twenty tiles of ground that exists on no map.
 * </p>
 */
function plotFacts(entry, admitted) {
  const byLocation = new Map();
  const factsFor = (location) => {
    const existing = byLocation.get(location);
    if (existing !== undefined) return existing;
    const created = { tilled: new Map(), sown: new Map(), watered: new Map() };
    byLocation.set(location, created);
    return created;
  };
  const sinks = [
    [entry.tilledBy, "tilled"],
    [entry.sownBy, "sown"],
    [entry.wateredBy, "watered"],
  ];
  for (const admittedReceipt of admitted) {
    const detail = admittedReceipt.receipt?.evidence?.detail;
    if (typeof detail !== "string") continue;
    const fields = evidenceFields(detail);
    const location = mapOf(fields.get("location"));
    if (location === null) continue;
    for (const [proofs, sink] of sinks) {
      const proof = proofs.find((candidate) => candidate.actionId === admittedReceipt.actionId);
      if (proof === undefined) continue;
      const tile = tileOf(fields.get(proof.tileField));
      if (tile !== null) factsFor(location)[sink].set(tileKey(tile), tile);
    }
  }
  return byLocation;
}

/**
 * What one map's tiles say about the declared plot.
 *
 * <p>
 * THE PLOT IS THE TILES THAT CARRY A SOWING AND A WATERING, so the two sets have to be the SAME tiles: twenty sows on
 * one field and twenty waterings on another is a plot nowhere. That is the whole reason the entry is a count of tiles
 * instead of a step list, and it is why a step list could not be repaired into one - a step list has no way to say
 * "these, and not those".
 * </p>
 * <p>
 * `alreadyTilled` is the ground the day inherited: a sown tile whose ground this day's own `till_soil` never named.
 * It is not a deduction about yesterday - the sowing proves the tile was tilled when the seed went in - and it is the
 * number that makes "expand" a measurement rather than a word.
 * </p>
 */
function plotReading(location, facts) {
  const plot = [...facts.sown.keys()]
    .filter((key) => facts.watered.has(key))
    .map((key) => facts.sown.get(key))
    .sort((left, right) => left.y - right.y || left.x - right.x);
  return Object.freeze({
    location,
    plot: Object.freeze(plot),
    plotTiles: plot.length,
    sownTiles: facts.sown.size,
    wateredTiles: facts.watered.size,
    tilledTiles: facts.tilled.size,
    // A sow on a tile the day's Hoe never named: the ground was already tilled when the seed went in.
    alreadyTilled: [...facts.sown.keys()].filter((key) => !facts.tilled.has(key)).length,
  });
}

/** One map's tile counts, as the criterion counts them: ground the day holds, and the sowings inside it. */
function tileCountsOf(facts) {
  // THE SAME THREE NUMBERS `task-purpose.mjs` publishes as `patchTiles`, `patchSownTiles` and `patchTilledTiles`:
  // ground is every tile a Hoe named plus a tile a sowing proved (`patchTileFacts`), and a counted tile carries BOTH
  // ground and a crop. A tile a tree stands on is not a tile the day laid, which is why the two sets are crossed.
  const qualified = [...facts.ground.keys()].filter((key) => facts.cropped.has(key));
  return Object.freeze({
    coordinateCount: facts.ground.size + facts.cropped.size,
    tileCount: qualified.length,
    sownTiles: facts.sown.size,
    tilledTiles: facts.tilled.size,
  });
}

const EMPTY_TILE_COUNTS = Object.freeze({ coordinateCount: 0, tileCount: 0, sownTiles: 0, tilledTiles: 0 });

/**
 * The map the day worked: the one that proved the most tiles.
 *
 * <p>
 * A FACT DOES NOT NEED A WINDOW TO SAY WHICH MAP THE DAY WAS ON. The verdict picks its map with the window it found
 * in the tiles; a fact cannot, because a window is the criterion's reading. Ties break on the tiles the day actually
 * laid (tilled and sown), then on the ground it turned, then on the name, so the same day always answers the same way.
 * </p>
 * <p>
 * WHAT THIS COSTS, stated rather than discovered: for a day that proved tiles on two maps with the SAME total, the
 * verdict's window can name one map while these counts describe the other. Both are the day's own receipts, and the
 * count in the verdict's sentence and the count inside a fact are read from the same map whenever the day's work is
 * on one map - which every run of the rotation has been.
 * </p>
 */
export function dayTileCounts(entry, admitted, observations) {
  let best = null;
  for (const facts of patchTileFacts(entry, admitted, observations).values()) {
    const counts = tileCountsOf(facts);
    if (
      best === null ||
      counts.coordinateCount > best.coordinateCount ||
      (counts.coordinateCount === best.coordinateCount && counts.tileCount > best.tileCount) ||
      (counts.coordinateCount === best.coordinateCount &&
        counts.tileCount === best.tileCount &&
        counts.tilledTiles > best.tilledTiles)
    )
      best = counts;
  }
  return best ?? EMPTY_TILE_COUNTS;
}

const EMPTY_PLOT_READING = Object.freeze({
  location: null,
  plot: Object.freeze([]),
  plotTiles: 0,
  sownTiles: 0,
  wateredTiles: 0,
  tilledTiles: 0,
  alreadyTilled: 0,
});

/**
 * The plot the day laid: the map that carries the most of it, ties broken by its own sowings and then by name.
 *
 * Exported because the verdict reads its plot from the same place the facts do - `plot_short:<n>` is the declared
 * count minus this reading's `plotTiles`, and a second selection rule in the judge would be the same day counted twice.
 */
export function bestPlotReading(entry, admitted) {
  const readings = [...plotFacts(entry, admitted)].map(([location, facts]) => plotReading(location, facts));
  return (
    [...readings].sort(
      (left, right) =>
        right.plotTiles - left.plotTiles ||
        right.sownTiles - left.sownTiles ||
        left.location.localeCompare(right.location),
    )[0] ?? EMPTY_PLOT_READING
  );
}

/**
 * WHAT THE DAY ITSELF SAYS IT WAS SHORT OF, in the strings a companion may be handed.
 *
 * <p>
 * ONE ACCESSOR, TWO CALLERS THAT MUST AGREE. The runner asks this question to say what the day still owes her; the
 * judge asks the same question to publish `limitingFactors` on its verdict. Both get this array, in this order, from
 * this code - `day-shortfall-facts.test.mjs` drives one fixture through both and compares the arrays exactly, so the
 * two readings cannot drift into two spellings of one day.
 * </p>
 * <p>
 * A TASK IT CANNOT ANSWER ANSWERS NOTHING. A task with no criterion, or with a criterion whose fact nothing publishes
 * (`missingFact`), has no shortfall this module can state: the verdict for it is `unjudged`, and a day nothing can
 * judge owes no fact. An empty array is a reading - the day named no seed, refused no tile proof and left no ground
 * unsown - and never a shrug.
 * </p>
 */
export function readDayShortfallFacts({ taskId, receipts, observations = null }) {
  const entry = TASK_PURPOSE_CRITERIA[taskId];
  if (entry === undefined || entry.missingFact !== undefined) return Object.freeze([]);
  const { admitted, refused } = purposeReceipts(receipts);
  if (entry.patch !== undefined)
    return patchDayShortfallFacts(taskId, entry, receipts, admitted, refused, observations);
  if (entry.plot !== undefined) return plotDayShortfallFacts(entry, admitted, observations);
  return Object.freeze([]);
}

/** The patch day's shortfall: what the seed ledgers, the refusals and the tile counts state, one fact per line. */
function patchDayShortfallFacts(taskId, entry, receipts, admitted, refused, observations) {
  const ledger = seedLedger(entry, admitted, observations);
  // A REFUSED TILE PROOF IS A FLOOR, NOT A FAILURE (`round38`): only the actions this criterion reads a TILE from,
  // because a refused `move_to_tile` says nothing about the strip.
  const tileProvingActionIds = new Set(
    [...entry.tilledBy, ...entry.croppedBy].map((tileProofEntry) => tileProofEntry.actionId),
  );
  const refusedTileProofs = refused.filter((receipt) => tileProvingActionIds.has(receipt.actionId)).length;
  const counts = dayTileCounts(entry, admitted, observations);
  // THE DECLARED TILES MINUS THE ONES AN EXCLUSION NAMES, and the exclusion is the day's own evidence: a Hoe refusal
  // that named a tile, or an observed occupant its declared actions cannot clear (`patchExcludedTiles`).
  const tillableTiles =
    entry.patch.width * entry.patch.height - patchExcludedTiles(entry, taskId, receipts, observations).length;
  // ONE DERIVATION, THREE CONSUMERS: the factor that names it, the factor that only speaks when it is absent, and the
  // one that names the other half of the same hole.
  const tilledNotSown = counts.tilledTiles > counts.tileCount;
  // HOW MUCH OF THE DAY'S OWN AREA IS UNDONE. `tilled_not_sown` states the ground she turned and left bare, so on a day
  // whose `tilledTiles` equals its `tileCount` it says nothing - and the count that IS spoken then reads as the amount to
  // buy. MEASURED `multiplayer-loop-460e2549` (round 30) and `multiplayer-loop-8c2aa04d` (round 28), both 58/60: she heard
  // 「33 格地已经翻好了但还空着」, bought exactly thirty-three, and ended two tiles short of the strip she was given.
  //
  // THE REST OF THE SAME HOLE, and that is the division of labour between the two facts: the tiles of the declared ground
  // (`tillableTiles`, the criterion's own denominator) that are neither turned nor sown. `max` of the two counts, because
  // a tile can be in both - so each tile is owed by exactly one fact and no day is told the same two tiles twice.
  const unturnedTiles = tillableTiles - Math.max(counts.tileCount, counts.tilledTiles);
  return Object.freeze([
    ...ledger.map(seedLedgerLine),
    ...(refusedTileProofs > 0 ? [`tile_proof_refused:${String(refusedTileProofs)}`] : []),
    ...(unturnedTiles > 0 ? [`tillable_not_tilled:${String(unturnedTiles)}`] : []),
    ...(tilledNotSown ? [`tilled_not_sown:${String(counts.tilledTiles - counts.tileCount)}`] : []),
    ...(counts.sownTiles === 0 ? ["nothing_sown"] : []),
    ...seedSupplyUnused(ledger, tilledNotSown, observations),
    ...heldSeedShortfall(ledger, {
      tileCount: counts.tileCount,
      tillableTiles,
      tilledNotSown,
    }),
  ]);
}

/** The plot day's shortfall: the tiles it lacks, the seed it never bought, and what each sowing spent. */
function plotDayShortfallFacts(entry, admitted, observations) {
  const declared = entry.plot.tiles;
  const best = bestPlotReading(entry, admitted);
  const bought = entry.boughtBy.filter((actionId) => admitted.some((receipt) => receipt.actionId === actionId));
  return Object.freeze([
    ...(best.plotTiles < declared ? [`plot_short:${String(declared - best.plotTiles)}`] : []),
    ...(bought.length === 0 ? ["nothing_bought"] : []),
    ...seedLedger(entry, admitted, observations).map(seedLedgerLine),
  ]);
}
