import assert from "node:assert/strict";
import { test } from "node:test";

import {
  captured,
  hostFamilyRules,
  hostValidators,
  lowerFirst,
  modFamilies,
  modRecords,
  validatorFor,
} from "./wire-declaration.test-support.js";
import { isTailoringTargetFact, isToolSlot } from "./games/stardew/bridge/protocol-target-facts.js";

/**
 * EVERY NUMERIC FIELD THE MOD PUBLISHES MUST BE A VALUE THE HOST ACCEPTS.
 *
 * <p>
 * `declaration-agreement.test.ts` compares field NAMES: a field on one side only is a wire break. That gate cannot see
 * the other half of the same defect - the field is on both sides, and the two sides disagree about what values it can
 * hold. Three shipped commits are that shape, and two of them are the same field:
 * </p>
 *
 * <pre>
 *   def2fb07  rockSourceTargets.health  Mod 1..25  | Host `=== 1`   -> every mine node invisible
 *   c66ad0eb  treeChopSourceTargets.health  Mod > 0 | Host `=== 1`  -> bridge closed on a real farm
 *   a2373de3  rockSourceTargets.health  Mod 1..25  | Host 1..100    -> the invented ceiling hid it
 * </pre>
 *
 * <p>
 * Each one was found by a live run dying, never by a gate - because the round-trip gate that could have found it covers
 * 7 of 78 families and the other 76 are "absent, with a reason". So this gate does not run the producer; it compares
 * the two DECLARATIONS, which exist for every family.
 * </p>
 *
 * <h2>What is compared</h2>
 * <ul>
 * <li><b>The producer's domain</b> - from the C# record's declared type. An `int` is the whole int range: the record
 * declares no clamp, and a reader is not entitled to assume one. Where the ENGINE really does bound a value, the
 * declared entry below says so and cites the line.</li>
 * <li><b>The consumer's interval</b> - from the Host predicate's own comparisons and the helpers it calls
 * (`isTileCoordinate`, `isToolSlot`, ...).</li>
 * </ul>
 *
 * <p>
 * A producer domain that is NOT a subset of the consumer's interval is a NARROWING: there is a value the Mod is
 * entitled to publish and the Host refuses. That is the defect, and it is reported with both ranges.
 * </p>
 *
 * <h2>Why a narrowing is not automatically a failure</h2>
 * <p>
 * Most of them are correct and deliberate - a tile coordinate really is `0..1000`, and the Mod's own discovery clamps
 * it there. But "deliberate" is a claim about the ENGINE, and a claim nobody wrote down is exactly what made
 * `health <= 100` look the same as `health <= 25`. So every narrowing is DECLARED below, grouped by the
 * `(declared type -> accepted interval)` signature that carries one reason.
 * </p>
 *
 * <h2>The ratchet, and why it counts rather than lists</h2>
 * <p>
 * 185 fields narrow today. Naming all 185 here would be a hand-maintained list that has to be edited on every unrelated
 * family change - the shape that stops being read. Instead each signature declares its REASON and its COUNT, and the
 * gate prints every member. A field that appears in a declared signature raises that signature's count and fails; a
 * field in a signature nothing declares fails by name; a declared signature whose count falls means the Host widened
 * something and the entry must be removed. The same three-way reading `TargetFamilyRoundTripTests` uses, for the same
 * reason: a repair without removing its entry is red rather than quietly absorbed.
 * </p>
 *
 * red-proof: history  reverting the rock bound from `<= 25` to the invented `<= 100` that `a2373de3` shipped -> the
 *                   declaration test names `RockSourceTargets.health: the Mod publishes a C# int
 *                   ([-2147483648, 2147483647]) and the Host accepts only [1, 100]`, and the count test reports the
 *                   `int [1, 100]` signature with no declaration
 *                   (host/src/protocol-target-facts-domain.test.ts)
 * red-proof: history  the same bound as `=== 1`, the state `def2fb07` shipped -> the same two tests name
 *                   `RockSourceTargets.health` against `[1, 1]` and the census drops it out of its declared signature
 *                   (host/src/protocol-target-facts-domain.test.ts)
 */

/** One end of an interval, with the inclusivity the predicate actually used. */
interface Bound {
  readonly value: number;
  readonly inclusive: boolean;
}

interface Interval {
  readonly low: Bound;
  readonly high: Bound;
}

const UNBOUNDED: Interval = {
  low: { value: Number.NEGATIVE_INFINITY, inclusive: false },
  high: { value: Number.POSITIVE_INFINITY, inclusive: false },
};

/**
 * The domain a C# declared type implies, before any clamp the record does not state.
 *
 * `float`/`double` are read as the whole real line rather than their IEEE range: the question is "is there a value the
 * engine can produce that the Host refuses", and a float durability of 1e-30 is a legal answer to it.
 */
const PRODUCER_DOMAINS: ReadonlyMap<string, Interval> = new Map([
  ["int", { low: { value: -2147483648, inclusive: true }, high: { value: 2147483647, inclusive: true } }],
  ["long", { low: { value: -(2 ** 63), inclusive: true }, high: { value: 2 ** 63, inclusive: true } }],
  ["short", { low: { value: -32768, inclusive: true }, high: { value: 32767, inclusive: true } }],
  ["byte", { low: { value: 0, inclusive: true }, high: { value: 255, inclusive: true } }],
  ["float", UNBOUNDED],
  ["double", UNBOUNDED],
  ["decimal", UNBOUNDED],
]);

/** The Host helpers that bound a numeric field, as the interval they impose. */
const HOST_HELPERS: ReadonlyMap<string, Interval> = new Map([
  ["isTileCoordinate", { low: { value: 0, inclusive: true }, high: { value: 1000, inclusive: true } }],
  ["isToolSlot", { low: { value: 0, inclusive: true }, high: { value: 36, inclusive: true } }],
  // Non-negative and within the safe-integer range, which is wider than `int`: never a narrowing on its own.
  [
    "isNonNegativeSafeInteger",
    { low: { value: 0, inclusive: true }, high: { value: Number.MAX_SAFE_INTEGER, inclusive: true } },
  ],
  ["isFiniteNumber", UNBOUNDED],
  // A machine's own trigger-row consumption count: positive, and bounded above by the Host's ceiling rather than by a
  // game fact (`MachineOutputTriggerRule.RequiredCount`).
  ["isMachineInputCount", { low: { value: 1, inclusive: true }, high: { value: 9999, inclusive: true } }],
]);

const escapePattern = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The interval one Host predicate imposes on one field.
 *
 * Reads only comparisons against LITERALS and the named helpers. A comparison against another field
 * (`value.maxHealth >= value.health`) says nothing about this field's own range and is skipped rather than guessed at.
 */
function consumerInterval(body: string, key: string): Interval {
  let low: Bound = UNBOUNDED.low;
  let high: Bound = UNBOUNDED.high;
  let exact: number | null = null;
  const escaped = escapePattern(key);
  for (const match of body.matchAll(
    new RegExp(`value\\.${escaped}\\s*(>=|<=|>|<|===)\\s*(-?\\d+(?:\\.\\d+)?)`, "gu"),
  )) {
    const operator = captured(match, 1, `a comparison operator on \`${key}\``);
    const bound = Number(captured(match, 2, `a comparison literal on \`${key}\``));
    if (operator === ">=") low = tighterLow(low, { value: bound, inclusive: true });
    else if (operator === ">") low = tighterLow(low, { value: bound, inclusive: false });
    else if (operator === "<=") high = tighterHigh(high, { value: bound, inclusive: true });
    else if (operator === "<") high = tighterHigh(high, { value: bound, inclusive: false });
    else exact = bound;
  }
  for (const [helper, interval] of HOST_HELPERS) {
    if (!new RegExp(`${helper}\\(\\s*value\\.${escaped}\\s*\\)`, "u").test(body)) continue;
    low = tighterLow(low, interval.low);
    high = tighterHigh(high, interval.high);
  }
  // `=== n` is a single value, and it is the tightest statement the predicate can make.
  if (exact !== null) return { low: { value: exact, inclusive: true }, high: { value: exact, inclusive: true } };
  return { low, high };
}

function tighterLow(current: Bound, candidate: Bound): Bound {
  if (candidate.value > current.value) return candidate;
  if (candidate.value < current.value) return current;
  return { value: current.value, inclusive: current.inclusive && candidate.inclusive };
}

function tighterHigh(current: Bound, candidate: Bound): Bound {
  if (candidate.value < current.value) return candidate;
  if (candidate.value > current.value) return current;
  return { value: current.value, inclusive: current.inclusive && candidate.inclusive };
}

/** Whether every value of `producer` is accepted by `consumer`. */
function isSubset(producer: Interval, consumer: Interval): boolean {
  if (producer.low.value < consumer.low.value) return false;
  if (producer.low.value === consumer.low.value && producer.low.inclusive && !consumer.low.inclusive) return false;
  if (producer.high.value > consumer.high.value) return false;
  if (producer.high.value === consumer.high.value && producer.high.inclusive && !consumer.high.inclusive) return false;
  return true;
}

function renderInterval(interval: Interval): string {
  const open = interval.low.inclusive ? "[" : "(";
  const close = interval.high.inclusive ? "]" : ")";
  const endpoint = (value: number): string => {
    if (Number.isFinite(value)) return String(value);
    return value > 0 ? "int.MaxValue+" : "-inf";
  };
  return `${open}${endpoint(interval.low.value)}, ${endpoint(interval.high.value)}${close}`;
}

/** One field whose producer domain the Host narrows. */
interface Narrowing {
  readonly field: string;
  readonly declaredType: string;
  readonly producer: Interval;
  readonly consumer: Interval;
}

/** The declared reason one `(declared type -> accepted interval)` signature is legitimate. */
interface DeclaredNarrowing {
  readonly declaredType: string;
  readonly accepts: string;
  readonly count: number;
  readonly reason: string;
}

/**
 * Every narrowing signature this tree accepts, with the ENGINE fact that makes it legitimate.
 *
 * `count` is the derived population at this commit, pinned so a new field in a known signature fails instead of
 * inheriting an assumption nobody checked. Removing an entry is how a widening is recorded.
 */
const DECLARED_NARROWINGS: readonly DeclaredNarrowing[] = [
  {
    declaredType: "int",
    accepts: "[0, 1000]",
    count: 102,
    reason:
      "a tile coordinate. `isTileCoordinate` bounds every one of them, and the Mod's own discovery clamps to the same " +
      "range before publishing - `DiscoverWeedTargets` and `DiscoverGrassTargets` both spell out `>= 0 && <= 1000`. A " +
      "coordinate outside it is not a place in any Stardew map. This is the largest group because a tile is on almost " +
      "every family. The three `farmAnimalPetTargets` fields that joined it: `x`/`y` are the animal's tile, and " +
      "`friendship` is `FarmAnimal.friendshipTowardFarmer`, which the engine itself caps with `Math.Min(1000, ...)` on " +
      "every branch of `FarmAnimal.pet` (FarmAnimal.cs:754/758/762/774) - so `[0, 1000]` is the animal's own range, " +
      "not a Host guess. Two more tile families joined after that reading and were never declared: " +
      "`fixedInteractionPoints` (`x`/`y` are the map's own row-major tile indices, from " +
      "`location.map.Layers[0].LayerWidth/Height` in farmhandexecutioncontroller.fixedpoints.cs:58-65) and `waterTargets` " +
      "(`BridgeWaterTarget` is the refill row's shape exactly, and the Host's `isWaterTargetFact` is a one-line " +
      "pass-through to `isRefillWateringCanTargetFact` that neither gate could follow until this change - the family was " +
      "invisible to BOTH, so its two coordinates are counted here for the first time). Neither of those two families " +
      "applies a discovery clamp: a map wider or taller than 1000 tiles would publish a coordinate the Host refuses, " +
      "which is the residual risk this entry records rather than hides. Two families joined since, each carrying the " +
      "tile it sits on: `animalProductTargets` (`BridgeAnimalProductTarget`'s `int X, int Y`, " +
      "BridgeProtocolModels.cs:930) and `artifactSpotResultTargets` (`BridgeArtifactSpotResultTarget`'s `int X, int Y`, " +
      "`BridgeArtifactSpotResultTarget.X`/`.Y`). THE CRAB-POT SPLIT MOVED FOUR MORE HERE and renamed one record: the " +
      "placement site family kept its tile pair under its own record (`crabPotPlacementTarget`, " +
      "`BridgeProtocolModels.cs:610) and the pot OBJECT family took the name back with its own (`crabPotTarget`, " +
      "`BridgeProtocolModels.cs:633), so two records carry two coordinates each where one record did before. None of the " +
      "four is a new fact - the tiles were already published - which is why the count moved and no new claim had to be " +
      "made.",
  },
  {
    declaredType: "int",
    accepts: "[0, 36]",
    count: 15,
    reason:
      "a backpack slot. The farmer's inventory is 36 slots, the same ceiling `isToolSlot` states and the same one the " +
      "Mod's `MaximumInventorySlot` names; a slot outside it indexes nothing.",
  },
  {
    declaredType: "int?",
    accepts: "[0, 36]",
    count: 2,
    reason: "the same 36-slot backpack bound, on a field the Mod may omit entirely.",
  },
  {
    declaredType: "int?",
    accepts: "[0, 9007199254740991]",
    count: 6,
    reason:
      "a count or an id the engine never states negative, absent when the Mod has no answer: the crop row's " +
      "`daysToHarvest`, four `seedSupplyTargets` shop facts, and the level-up pair's `previousProfession`. " +
      "`daysToHarvest` is a DAY COUNT from the engine's own crop data (`CropData.DaysInPhase`), absent when the engine " +
      "resolved no `Data/Crops` row, which is what `cropFactsUnknown: crop_data_missing` names. `CropTargets.regrowDays` " +
      "is NOT in this group and that is settled history: the Host accepts the engine's own `-1` through `isRegrowDays` " +
      "(protocol-target-facts.ts:211), so the producer's `int` is a subset and no narrowing remains at all. The four " +
      "shop facts are `heldCount` (a sum of inventory stacks), `price` (the `Data/Shops` row the menu charges), " +
      "`declaredPrice` (`DeclaredSeedPrice` publishes `entry.Price < 0f ? null : (int)entry.Price`, so a negative " +
      "declared price is absent rather than published) and `currency` (a `ShopCurrencyType` index). `price` is the one " +
      "member of the four whose floor the PRODUCER does not apply itself: `ReadShopStock` copies " +
      "`ItemStockInformation.Price` with no sign guard, so a modded shop row with a negative price would publish it and " +
      "the bridge would close. That is a residual risk recorded here rather than fixed - the guard `DeclaredSeedPrice` " +
      "has would belong beside it, and the Mod is not this unit's to change. `previousProfession` " +
      "is `skill * 6` or `skill * 6 + 1` from `player.professions` (farmhandexecutioncontroller.cs:2846-2850) - a " +
      "profession id, and modded profession tables only add ids above the vanilla range. The Host's bound is wider than " +
      "`int` on the top end, so only the floor is a real bound.",
  },
  {
    declaredType: "int?",
    accepts: "[0, 1000]",
    count: 4,
    reason:
      "the nearest ripening tile on `harvestWhereabouts` and `wateringWhereabouts`, absent when the row describes another " +
      "map. A coordinate for a map the actor is not on is not an address, so the Mod publishes its count alone; when the " +
      "pair IS present both members are a real tile, bounded by the same `isTileCoordinate` as every other coordinate.",
  },
  {
    declaredType: "int",
    accepts: "[1, 25]",
    count: 1,
    reason:
      "a breakable stone's DURABILITY, and both ends are the engine's. Every path that creates a stone writes 1 or " +
      "more and never 0 - the constructor's `default` arm writes 1 and 8/10/12/14/25 get their own value " +
      "(Object.cs:920-943), the mountain writes 2-16 (Farm.cs:551-601, Mountain.cs:259-317), a mine node writes 1 up " +
      "to 25 (MineShaft.cs:4354-4359), the volcano writes 1-16 (VolcanoDungeon.cs:1521-1556). 25 is the largest value " +
      "ANY path writes and nothing clamps above it, so 25 is measured, not rounded - the `100` this replaced was the " +
      "round number. A stone reaches 0 only inside the swing that removes it (Object.cs:1129-1133, Pickaxe.cs:139-178) " +
      "and discovery runs on the game thread, so 0 is never a discoverable stone.",
  },
  {
    declaredType: "int",
    accepts: "[0, 20]",
    count: 2,
    reason:
      "two rows bounded by the same interval. `TreeChopSourceTargets.growthStage`: the tree family publishes every " +
      "tree in reach, so a sapling is stage 0, a stump keeps the stage it was felled at, and 20 is the ceiling the Mod " +
      "applies before publishing. `NpcRelationshipTargets.giftsThisWeek`: the engine's own per-week gift count.",
  },
  {
    declaredType: "float",
    accepts: "[5, 5]",
    count: 1,
    reason:
      "a felled tree's stump health on the RESULT row. `Tree.performToolAction` sets `health.Value = 5f` on the " +
      "felling swing (Tree.cs:1496), so a stump IS the single value 5 and the Host's `=== 5` is the engine's constant.",
  },
  {
    declaredType: "float",
    accepts: "[0, 10]",
    count: 1,
    reason:
      "a tree row's health, the one family left after the stump and sapling families were folded into it. A sapling " +
      "at stage 0 carries 0, a felled tree is set to exactly 5 (`Tree.cs:1496`), a mature one starts at 10 and falls " +
      "at `<= 0` (`Tree.cs:1177-1200`), so `>= 0 && <= 10` is the engine's population for every phase of one subject.",
  },
  {
    declaredType: "int",
    accepts: "[1, 1000]",
    count: 1,
    reason:
      "a grass tuft's `numberOfWeeds`. Discovery refuses `<= 0` before publishing (`DiscoverGrassTargets`), and 1000 is " +
      "the same bound the Host applies to the tile the tuft occupies.",
  },
  {
    declaredType: "int",
    accepts: "[1, 8]",
    count: 1,
    reason: "a grass type. `Grass.grassType` is the game's own 1..8 index into the tuft's sprite sheet.",
  },
  {
    declaredType: "int",
    accepts: "[0, 100]",
    count: 1,
    reason:
      "the water currently in a watering can. The Host bounds it at the can's own `max`, which is on the same " +
      "predicate; 100 is that ceiling.",
  },
  {
    declaredType: "int",
    accepts: "(0, 100]",
    count: 2,
    reason:
      "a watering can's capacity and a debris clump's health. Both are bounded above by the Host's own `<= 100`, which " +
      "has NO engine citation behind it - this is one of the invented ceilings this gate was built to make visible.",
  },
  {
    declaredType: "int",
    accepts: "(0, 999]",
    count: 4,
    reason: "a stack count. `Item.maximumStackSize` is 999 and a published stack is never empty.",
  },
  {
    declaredType: "int",
    accepts: "[1, 1]",
    count: 1,
    reason:
      "the single bait item a crab pot holds; the Mod writes the literal `1` at the result publish site. It was two " +
      "sites while `bait_crab_pot` had a target family of its own (the discovery row and the result row); the pot's ONE " +
      "family publishes the pot's state now, so the only place the bait stack is stated is the result row.",
  },
  {
    declaredType: "int?",
    accepts: "[1, 9999]",
    count: 1,
    reason:
      "the count a machine's own `Data/Machines` trigger row declares for the input it accepts " +
      "(`MachineOutputTriggerRule.RequiredCount`), which the Mod publishes as `loadInputStack` and then consumes. The " +
      "floor is the engine's: a load consumes at least one item (the same row's count decides how many, so the Host's " +
      "9999 is an invented ceiling, not a game fact).",
  },
  {
    declaredType: "int",
    accepts: "[2, 2]",
    count: 1,
    reason:
      "the single produce stack the milk/shear contract admits; the Mod publishes `produce.Stack` for a tool that " +
      "yields 2.",
  },
  {
    declaredType: "int",
    accepts: "[0, 1]",
    count: 2,
    reason: "a per-map count the Host reads as a flag (`readyForHarvestCount`, `needsWaterCount`).",
  },
  {
    declaredType: "int",
    accepts: "[0, 2000]",
    count: 1,
    reason: "a `parentSheetIndex`, the game's own sprite index, bounded by the Host at 2000.",
  },
  {
    declaredType: "int",
    accepts: "[0, 4]",
    count: 1,
    reason:
      "a tool upgrade level. `Tool.upgradeLevel` is 0..4 (basic through iridium), the same closed set the Mod's " +
      "`FarmhandResourceTemplateValue.AnyUpgrade` admits.",
  },
  {
    declaredType: "int",
    accepts: "[0, 100000]",
    count: 1,
    reason:
      "a machine's `MinutesUntilReady`. The Host's ceiling has NO engine citation; a long-running machine's own " +
      "countdown is the only producer bound, so this is one of the invented ceilings.",
  },
  {
    declaredType: "int",
    accepts: "[-1, 10000]",
    count: 1,
    reason:
      "a friendship score. `Friendship.points` is a running total with no engine ceiling; -1 is the Host's floor for " +
      "an unmet villager and 10000 its upper bound.",
  },
  {
    declaredType: "int",
    accepts: "[0, 10]",
    count: 2,
    reason:
      "the gifts given today and a skill's level. The gift count is bounded by the Host at 10 around the game's own " +
      "two-gift daily limit; the level is the `level` half of a pending level-up pair (`player.newLevels` in " +
      "farmhandexecutioncontroller.cs:2839) and 10 is the engine's own cap on every skill.",
  },
  {
    declaredType: "int",
    accepts: "[0, 120]",
    count: 1,
    reason: "a mine elevator floor. The deepest reachable floor of the vanilla mine is 120.",
  },
  {
    declaredType: "int",
    accepts: "[-299, 1000]",
    count: 1,
    reason:
      "an item's `Edibility`, whose negative end is the engine's own inedible sentinel and whose upper end is the " +
      "Host's ceiling.",
  },
  {
    declaredType: "int",
    accepts: "[0, 9007199254740991]",
    count: 6,
    reason:
      "an index or a running total the engine never states negative, read through `isNonNegativeSafeInteger`: a " +
      "container's `stackCount` and `itemCount`, the level-up pair's two profession ids, and the tailoring pair's two " +
      "slots. The bound is wider than `int` on the top end, so only the floor is a real bound. The profession ids are " +
      "`LevelUpProfessionPair`'s own answers (`skill * 6`, `skill * 6 + 1`, farmhandexecutioncontroller.cs:2844). The " +
      "tailoring slots are the one place this census records a LOOSER Host bound than its siblings rather than " +
      "correcting it: every other backpack index in this file goes through `isToolSlot` (0..36, " +
      "protocol-target-facts.ts:2129) while `tailoringTargets.leftSlot`/`rightSlot` go through " +
      "`isNonNegativeSafeInteger` (protocol-target-facts.ts:2116), so the Host accepts a garment in slot 500. That may be " +
      "correct - a tailoring row may name an equipment slot rather than a backpack slot - but nothing in this tree " +
      "states which, and tightening an accept rule without the engine fact would refuse payloads nobody has shown to be " +
      "wrong. Pinned by `the tailoring slots accept a slot the backpack does not have, and that is recorded here` below.",
  },
  {
    declaredType: "int?",
    accepts: "[0, int.MaxValue+)",
    count: 1,
    reason:
      "a tool's UPGRADE LEVEL, and the nullable declared type is the point: `BridgeToolSlot.UpgradeLevel` is `int?` " +
      "because the Mod publishes `tool.UpgradeLevel >= 0 ? tool.UpgradeLevel : null` " +
      "(farmhandexecutioncontroller.cs:4370). The engine gives a non-upgradable tool `-1` (`new MilkPail().UpgradeLevel " +
      '== -1`), and the Host reads a level as a tier, so absence means "this tool does not upgrade" rather than a ' +
      "number. The Host's `Number.isInteger(...) && >= 0` has no top end and the producer's `int` fits under it, so the " +
      "only bound is the floor the Mod already applies - this signature exists because an `int?` field cannot hide in " +
      "the `int [0, int.MaxValue+)` entry below, whose count fell by exactly this member.",
  },
  {
    declaredType: "int",
    accepts: "[0, 5]",
    count: 1,
    reason:
      "the SKILL INDEX of a pending level-up pair: `BridgeLevelUpChoice.Skill` is `entry.X` from `player.newLevels` " +
      "(farmhandexecutioncontroller.cs:2838), and the Mod publishes only the five branchable skills - `skill == 5` " +
      "(Luck) is filtered out one line later (:2840) because it never branches. The Host's `isNonNegativeSafeInteger` " +
      "plus `<= 5` is the game's own six `SkillType` values, one wider than what the producer sends. A member added to " +
      "`BridgeLevelUpChoice` without a domain raises this signature's count and fails the count test in this file.",
  },
  {
    declaredType: "int",
    accepts: "[0, int.MaxValue+)",
    count: 6,
    reason:
      "an unbounded count floored at 0 by the Host and by no engine fact: a minecart price, a shop stock count, a fish " +
      "pond's occupants, a building's cost and its build days, and a TOOL'S CHARGE CEILING. `toolSlots.upgradeLevel` used " +
      "to be the sixth member and left when `BridgeToolSlot.UpgradeLevel` became `int?` - it is declared under its own " +
      "signature above, because an `int?` field's narrowing is a different reading from an `int` field's. " +
      "`chargeCeiling` joined when the tool row published its engine ladder (`ToolChargeCeiling`, 0..4 - a tool that " +
      "cannot be charged publishes 0), which is why the count is 6 again.",
  },
  {
    declaredType: "int?",
    accepts: "[1, int.MaxValue+)",
    count: 1,
    reason:
      "a crab pot's `outputStack` on its own nullable signature: the same row states whether a pot is collectable at " +
      "all, so the field is absent on a pot that is soaking - and when it is present it is a real stack " +
      "(`Object.Stack`), never zero. The strip width/height of a `soilTiles` row are the non-nullable members of the " +
      "same interval, declared below as their own reading.",
  },
  {
    declaredType: "int",
    accepts: "[1, int.MaxValue+)",
    count: 2,
    reason:
      "`soilTiles.blockW`/`blockH`: the WIDTH and HEIGHT of the connected strip a tile belongs to " +
      "(`BridgeSoilTile.BlockX`/`.BlockY`/`.BlockW`/`.BlockH`, the axis-aligned box of every tile reachable by a " +
      "cardinal step over ground a patch can be opened in, measured over the whole map). A strip is at least the one tile " +
      "it was measured from, so the floor is the engine's, not the Host's.",
  },
  {
    declaredType: "int",
    accepts: "(0, int.MaxValue+)",
    count: 2,
    reason: "a positive count the Host floors exclusively at 0 (`shippingBinTargets.stack`, `rewardCount`).",
  },
  {
    declaredType: "int",
    accepts: "[-1, int.MaxValue+)",
    count: 2,
    reason: "a slot or day counter whose -1 is the engine's own 'not set' sentinel.",
  },
  {
    declaredType: "float",
    accepts: "(0, int.MaxValue+)",
    count: 1,
    reason: "a fence's health, floored above zero by the Host; the Mod publishes it from the live fence.",
  },
  {
    declaredType: "long",
    accepts: "[0, int.MaxValue+)",
    count: 1,
    reason: "a player's `UniqueMultiplayerID`, a `long` the Host reads as a non-negative number.",
  },
];

const signatureOf = (declaredType: string, consumer: Interval): string => `${declaredType} ${renderInterval(consumer)}`;

/** Every numeric field of every family the Host validates, with the domain each side implies. */
function narrowings(): readonly Narrowing[] {
  const records = modRecords();
  const families = modFamilies();
  const validators = hostValidators();
  const rules = hostFamilyRules();
  const found: Narrowing[] = [];
  for (const [family, recordName] of families) {
    const matched = validatorFor(lowerFirst(family), rules, validators);
    if ("missing" in matched) continue;
    const fields = records.get(recordName);
    if (fields === undefined) continue;
    const declaredKeys = new Set(matched.validator.keys);
    for (const field of fields) {
      const declaredType = field.type.trim();
      const producer = PRODUCER_DOMAINS.get(declaredType.replace(/\?$/u, ""));
      // A `string`/`bool`/list field has no numeric domain; `int?` carries the same one as `int`.
      if (producer === undefined) continue;
      const key = lowerFirst(field.name);
      // A key the Host's own list does not name is `declaration-agreement.test.ts`'s finding, not this one's.
      if (!declaredKeys.has(key)) continue;
      const consumer = consumerInterval(matched.validator.body, key);
      if (isSubset(producer, consumer)) continue;
      found.push({ field: `${family}.${key}`, declaredType, producer, consumer });
    }
  }
  return found;
}

test("the comparison is not vacuous: the fields this repository got wrong are all found", () => {
  // A parser that found nothing would report perfect agreement with everything. These three are the fields the
  // round-trip work already proved exist on both sides, and two of them are the defect this gate was built for.
  const found = new Set(narrowings().map((entry) => entry.field));
  for (const field of ["RockSourceTargets.health", "TreeChopSourceTargets.health", "GrassTargets.numberOfWeeds"])
    assert.equal(found.has(field), true, `the gate must find \`${field}\`; it found ${found.size} narrowings in total`);

  assert.equal(modRecords().size > 100, true, `the Mod's records must have been parsed (found ${modRecords().size})`);
  assert.equal(modFamilies().size > 70, true, `BridgeSnapshot must declare its families (found ${modFamilies().size})`);
  assert.equal(
    hostValidators().size > 80,
    true,
    `the Host's validators must have been parsed (found ${hostValidators().size})`,
  );

  // And a field with NO Host bound must not be reported: the comparison has to be able to say "fine".
  assert.equal(found.has("ToolSlots.label"), false, "a string field must not be reported as a numeric narrowing");
  assert.equal(
    found.has("RockSourceTargets.targetId"),
    false,
    "an opaque id must not be reported as a numeric narrowing",
  );
});

test("every numeric field the Host narrows is declared, with the engine fact that justifies it", () => {
  const declared = new Set(
    DECLARED_NARROWINGS.map((entry) => signatureOf(entry.declaredType, parseInterval(entry.accepts))),
  );
  const undeclared = narrowings()
    .filter((entry) => !declared.has(signatureOf(entry.declaredType, entry.consumer)))
    .map(
      (entry) =>
        `${entry.field}: the Mod publishes a C# \`${entry.declaredType}\` (${renderInterval(entry.producer)}) and the ` +
        `Host accepts only ${renderInterval(entry.consumer)}`,
    );
  assert.deepEqual(
    undeclared,
    [],
    "a producer publishes a value the consumer's validator rejects, and because the Host refuses the WHOLE snapshot " +
      "one such field closes the bridge on a real farm - that is `c66ad0eb` (tree health `=== 1`) and `def2fb07` " +
      "(rock health `=== 1`), and eight live runs died one field at a time. Either widen the Host bound to the " +
      "producer's real range, or declare the narrowing here with the engine fact that makes it correct. The population " +
      "is the Mod RECORD's own members, so adding a member to a record whose type is already declared narrows ONE MORE " +
      "field and fails here by name - there is no list to keep in step:\n" +
      undeclared.join("\n"),
  );
});

test("every declared signature still narrows exactly the number of fields it recorded", () => {
  const counts = new Map<string, string[]>();
  for (const entry of narrowings()) {
    const signature = signatureOf(entry.declaredType, entry.consumer);
    const members = counts.get(signature) ?? [];
    members.push(entry.field);
    counts.set(signature, members);
  }

  const problems: string[] = [];
  for (const declared of DECLARED_NARROWINGS) {
    const signature = signatureOf(declared.declaredType, parseInterval(declared.accepts));
    const actual = (counts.get(signature) ?? []).sort();
    // A declared entry that matches nothing is a reason nobody can check, and a reason that outlives its fields is
    // exactly how "the validator is looser than the record" becomes invisible.
    if (actual.length === 0)
      problems.push(
        `${signature}: declared with ${declared.count} field(s), and the Host no longer narrows any - the consumer ` +
          "widened or the family is gone. Remove the entry, because a reason that outlives its field is a claim " +
          "nobody can falsify.",
      );
    else if (actual.length !== declared.count)
      problems.push(
        `${signature}: declared ${declared.count} field(s), found ${actual.length} [${actual.join(", ")}] - a field ` +
          "joined or left this signature. A new one needs its engine fact written down; a departure means the Host " +
          "widened and the count should fall with it. This test is the one that names a member added to a record whose " +
          "type is already declared, which is why the count is pinned instead of the field names.",
      );
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the census is printed, so the count is a reading and not a claim", () => {
  const found = narrowings();
  const bySignature = new Map<string, readonly string[]>();
  for (const entry of found) {
    const signature = signatureOf(entry.declaredType, entry.consumer);
    bySignature.set(signature, [...(bySignature.get(signature) ?? []), entry.field]);
  }
  console.log(
    `protocol-target-facts-domain: ${found.length} numeric fields narrowed by the Host, in ${bySignature.size} ` +
      `distinct (declared type -> accepted interval) signatures`,
  );
  for (const [signature, members] of [...bySignature].sort((left, right) => right[1].length - left[1].length))
    console.log(`  [${members.length}] ${signature}: ${[...members].sort().join(", ")}`);

  // The ratchet: this number may fall, and a fall is a declaration above that must be removed with it. It may not rise.
  assert.equal(
    found.length <= NARROWING_CEILING,
    true,
    `the census rose to ${found.length}, above the recorded ${NARROWING_CEILING}. A new narrowing is a new place the ` +
      "producer can publish what the consumer refuses - declare it with its engine fact, and raise this ceiling in " +
      "the same commit so the increase is a reviewed decision rather than a quiet one",
  );
});

/**
 * The one row where this census records a LOOSER Host bound than its siblings, pinned instead of tightened.
 *
 * Every other backpack index in `SNAPSHOT_FAMILY_RULES` is read through `isToolSlot` (0..36), which is the pack the
 * Mod publishes; `tailoringTargets.leftSlot`/`rightSlot` are read through `isNonNegativeSafeInteger`, so the Host accepts
 * a garment in slot 500 and the narrowing above it (`int [0, 9007199254740991]`) is the floor alone.
 *
 * UNDER REVIEW, deliberately. The looser accept may be CORRECT - a tailoring row may name an equipment slot, whose index
 * is not a backpack index - but nothing in this tree states which, and narrowing an accept rule without the engine fact
 * would refuse payloads nobody has shown to be wrong. So the behaviour is pinned with both readings from the same run:
 * the tailoring slot above the pack is accepted, and the pack helper the sibling families use refuses the same number.
 * Whoever settles the question deletes this test with the change that settles it.
 */
test("the tailoring slots accept a slot the backpack does not have, and that is recorded here", () => {
  const tailoringRow = (leftSlot: number): Record<string, unknown> => ({
    targetId: "tailor_0123456789abcdef",
    kind: "recipe",
    leftSlot,
    rightSlot: 1,
    leftQualifiedItemId: "(O)1",
    rightQualifiedItemId: "(O)2",
    outputQualifiedItemId: "(O)3",
  });
  assert.equal(isToolSlot(500), false, "the backpack helper every sibling family uses refuses slot 500");
  assert.equal(
    isTailoringTargetFact(tailoringRow(500)),
    true,
    "UNDER REVIEW: `isTailoringTargetFact` accepts slot 500 through `isNonNegativeSafeInteger`, so the accepted set " +
      "here is wider than the pack - see the `int [0, 9007199254740991]` entry's reason",
  );
  assert.equal(isTailoringTargetFact(tailoringRow(-1)), false, "the only bound it does apply is the floor at 0");
});

/** Read a declared `accepts` interval back into the shape the comparison uses. */
function parseInterval(text: string): Interval {
  const match = /^([[(])\s*(-?\d+|int\.MaxValue\+|-inf)\s*,\s*(-?\d+|int\.MaxValue\+|-inf)\s*([\])])$/u.exec(text);
  if (match === null) throw new Error(`a declared interval this reader cannot parse: "${text}"`);
  const endpoint = (raw: string): number => {
    if (raw === "int.MaxValue+") return Number.POSITIVE_INFINITY;
    if (raw === "-inf") return Number.NEGATIVE_INFINITY;
    return Number(raw);
  };
  return {
    low: {
      value: endpoint(captured(match, 2, "a declared lower endpoint")),
      inclusive: captured(match, 1, "a declared lower bracket") === "[",
    },
    high: {
      value: endpoint(captured(match, 3, "a declared upper endpoint")),
      inclusive: captured(match, 4, "a declared upper bracket") === "]",
    },
  };
}

/**
 * The recorded census.
 *
 * A ratchet, not a target: the number may fall as bounds are corrected, and every entry that disappears must be
 * deleted from `DECLARED_NARROWINGS` in the same change (the count test above enforces that half).
 *
 * RAISED FROM 166 TO 169 by `farmAnimalPetTargets`, whose three numeric fields (a tile `x`/`y` pair and the animal's
 * `friendship`) are declared above with the engine fact that makes each legitimate.
 *
 * RAISED FROM 169 TO 171 by the crop row's two day counts (`CropTargets.daysToHarvest`/`regrowDays`), declared above.
 * That commit also measured 173 and said the extra two "belong to work in flight in another file". They did not: they
 * are still here after every lane landed, which is the reading this note now corrects.
 *
 * RAISED FROM 171 TO 185. The 171 was a ceiling over a DECLARED population that had drifted from the measured one, and
 * this change declares the drift row by row instead of absorbing it in one bigger number:
 *
 * <pre>
 *   171
 *   + 2   `int [0, 1000]`            105 -> 107  fixedInteractionPoints' tile pair, from the live map's own dimensions
 *   + 4   `int? [0, 9007199254740991]`  2 -> 6    the four seedSupplyTargets shop facts
 *   + 4   `int [0, 9007199254740991]`   2 -> 6    two level-up profession ids and the tailoring slot pair
 *   + 1   `int [0, 10]`               1 -> 2     the level-up skill's level
 *   + 1   `int? [0, int.MaxValue+)`   0 -> 1     toolSlots.upgradeLevel, after the record made it `int?`
 *   + 1   `int [0, 5]`                0 -> 1     the level-up skill index
 *   - 1   `int [0, int.MaxValue+)`    6 -> 5     upgradeLevel leaving that signature
 *   = 183 measured
 *   + 2   the family this change's reader fix REVEALS: waterTargets' tile coordinates, both joining `int [0, 1000]`
 *         (107 -> 109), because `isWaterTargetFact` is a one-line pass-through to `isRefillWateringCanTargetFact`
 *         and neither gate could see through it
 *   = 185, which is the first ceiling that counts that family instead of skipping it
 * </pre>
 *
 * Each row above carries its reason in `DECLARED_NARROWINGS`, and each of those reasons names the code that writes the
 * field. Declaring 183 would have encoded the hole this change closes: a family invisible to BOTH censuses is not a
 * family with no narrowings, it is one nobody measured.
 *
 * RAISED FROM 185 TO 191, row by row again:
 *
 * <pre>
 *   185
 *   + 4   `int [0, 1000]`            109 -> 113  animalProductTargets' and artifactSpotResultTargets' tile pairs
 *   + 2   `int [1, int.MaxValue+)`     1 -> 3    soilTiles.blockW/blockH, the connected strip's own dimensions
 *   = 191
 * </pre>
 *
 * RAISED FROM 191 TO 195 by the crab-pot split, which renamed one row record and gave the pot object a second:
 *
 * <pre>
 *   191
 *   + 4   `int [0, 1000]`            113 -> 117  `crabPotPlacementTarget`'s and `crabPotTarget`'s tile pairs, where one
 *         record carried a pair before (the two families are one entity each now, not one family split two ways)
 *   + 1   `int [0, 36]`               14 -> 15   the placement row's backpack slot, under its own record name
 *   - 1   `int [1, 1]`                 2 -> 1    the bait stack's discovery site, which the object family no longer
 *         needs: the pot's state says it needs bait, and the bait's slot is pack state
 *   = 195
 * </pre>
 *
 * RAISED FROM 195 TO 196 by the crop merge's residue: one crop tile is one row, which took two tile coordinates out of
 * `int [0, 1000]` (117 -> 115), and three signature entries above were already measuring two members where the file
 * declared one - a mature tree, a stump and a sapling are three records for one entity, so `int [5, 20]`,
 * `float [0, 1000]` and `int [0, 4]` each name the same engine fact twice. Those three are the tree merge's to take
 * back down; they are declared at their measured values here rather than left as a red reading.
 *
 * FELL FROM 196 TO 193 by the pet merge, which is the first change to take entries back DOWN instead of adding them:
 * `farmAnimalPetTarget` is gone, and its three `int [0, 1000]` fields (`x`, `y`, `friendship`) went with it, because
 * the surviving `petTarget` row already carries the same three for the household-pet half
 * (`int [0, 1000]` 107 -> 104). Nothing about the engine's own bounds moved: `FarmAnimal.friendshipTowardFarmer` is
 * still `Math.Min(1000, ...)` on every branch of `FarmAnimal.pet` (FarmAnimal.cs:754/758/762/774), it is just declared
 * once now instead of twice.
 *
 * AND 193 FALLS TO 190 by the pickup merge, the same shape one step further: `forageTargets` retired into `itemTargets`, and
 * the row it published declared `x`, `y` (`int [0, 1000]`, 104 -> 102) and `stack` (`int (0, 999]`, 5 -> 4) for the same
 * engine facts the item half already declared for its own rows - `Object.stack` is one field whether the object is a
 * forageable or a dropped item. Nothing about the engine's bounds moved.
 */
const NARROWING_CEILING = 190;
