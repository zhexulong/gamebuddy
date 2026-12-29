/**
 * The per-family target-fact predicates: pure readings of an untrusted bridge value.
 *
 * They were protocol.ts's own private helpers until that file's size ratchet required the
 * extraction; nothing here consults state, and every predicate answers only about the value it
 * was handed, so the family stands alone.
 */

import { STARDEW_TOOL_CATEGORIES } from "../../../stardew-tool-categories.generated.js";

/**
 * The largest rectangle one tile-area QUESTION may name, in tiles: 200x200, i.e. one whole map.
 *
 * It is the Mod's `TileAreaQuery.MaximumAreaTiles`, and it is the SAME number for a different reason than it used to be.
 * The bound used to be the frame divided by a fat row's ~263 bytes (~436 tiles), which was a bound on the TASK - it
 * refused a farm. The grid encoding (`TileAreaGridEncoding`) costs one character per tile, so a rectangle larger than one
 * message is PAGED instead of refused and what is left here is the ceiling that keeps a malformed frame from asking for a
 * million tiles.
 */
export const TILE_AREA_MAXIMUM_TILES = 40_000; // policy-anchor: integrations/stardew/TileAreaQuery.cs

/**
 * How many pages one assembled rectangle may take before the read is refused by name
 * (`tile_area_pages_unbounded:<rect>:<pages>`).
 *
 * It is the Mod's `TileAreaQuery.MaximumTileAreaPages`, and it is the arithmetic of the ceiling over the most expensive
 * tile a page can carry: 40,000 tiles at ~460 tiles per page is 87 pages, rounded up.
 */
export const TILE_AREA_PAGE_LIMIT = 128; // policy-anchor: integrations/stardew/TileAreaQuery.cs

export const EXECUTION_ENVELOPE_REQUEST_KEYS = [
  "requestId",
  "idempotencyKey",
  "action",
  "args",
  "expectedRevision",
  "deadlineMs",
] as const;

export function isBoundedNonEmptyString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= maxLength;
}

/**
 * A ground surface word: `stone`, `wood`, `grass`, `dirt`, `path`, `soil`.
 *
 * <p>
 * SHAPE, NOT AN ENUM, and the reason is the point. These are the engine's own ground words (`Type` in
 * `GameLocation.playTerrainSound`, plus a laid `Flooring` as `path` and `soil` for a tile the map declares no word on),
 * and the Mod owns that vocabulary. An enum here would make a new engine word a Host release; a shape check lets the word
 * arrive and the renderer print it verbatim, while anything that is not a lower-case word is still refused.
 * </p>
 */
const SURFACE_WORD = /^[a-z][a-z_]{0,31}$/u;

/**
 * A tile the Mod could not measure: `not_measured:<x>,<y>:<why>`, the reason being the Mod's own word for what it could
 * not read (`off_map`, `buildings_layer_without_surface_word`).
 */
const SURFACE_NOT_MEASURED = /^not_measured:-?\d+,-?\d+:[a-z][a-z_]{0,63}$/u;

/**
 * Whether a row's `surface` is a ground word or a `not_measured:<x>,<y>:<why>` refusal to guess.
 *
 * Absent is allowed because the field is younger than the wire (a Mod older than it publishes nothing); a PRESENT value
 * that is neither is a malformed row. There is no default to `soil` in this validator or in its reader: `soil` is a word
 * the Mod had to measure the absence of, and a missing field read as soil is the lie this field exists to end.
 */
export function isSurfaceWord(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "string") return false;
  if (value.startsWith("not_measured")) return SURFACE_NOT_MEASURED.test(value);
  return SURFACE_WORD.test(value);
}

/** The building whose own tile data answered a row's `surface` (`Greenhouse`), or null/absent when the map answered. */
export function isSurfaceOwner(value: unknown): boolean {
  return value === undefined || value === null || isBoundedNonEmptyString(value, 128);
}

/**
 * One engine clock reading: 24h minutes, `0` to `2600`, with a real minute component.
 *
 * This is the unit the engine's own timetable is written in (`LockedDoorWarp ... 900 2100`, `TIME 900 1600`, and
 * `Game1.timeOfDay` itself), so a wire number outside it is not a clock and is refused here rather than printed as
 * `12:75`. **The upper bound is 2600, not 2359**: the engine's day runs past midnight to 2:00 am, and Town's own doors
 * close at `2400` / `2600` - a validator that stopped at 2359 refused Town's `doorTargets`, closed the bridge with
 * `invalid_snapshot:doorTargets`, and ended round98 the moment she crossed into town. One definition, because two row
 * families publish a trading window and a bound stated twice is a bound that disagrees later.
 */
export function isGameClockMinute(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2600 && value % 100 <= 59;
}

/**
 * A trading window as two row members spell it: BOTH ends in the engine's clock, or NEITHER.
 *
 * One rule for the two families that publish a window (`doorTargets`, `shopTargets`), because "a pair or nothing" is the
 * whole meaning: one end alone is a number no reader can compare. **The ends need NOT ascend**: the engine's day wraps at
 * 02:00, so a saloon that opens at 12:00 and closes at 02:00 publishes `1200` and `120`, and a rule that demanded
 * `closesAt > opensAt` refused Town's own doors and closed the bridge with `invalid_snapshot:doorTargets` (round98).
 * A `closesAt` at or before `opensAt` therefore means the window crosses midnight; the two being equal is no window at
 * all, and that is the only pair refused.
 *
 * The pair's PRESENCE is the caller's half of the question - a row with neither is a subject that declares no hours,
 * which is a fact.
 */
export function isDeclaredWindow(opensAt: unknown, closesAt: unknown): boolean {
  if (opensAt === undefined && closesAt === undefined) return true;
  if (typeof opensAt !== "number" || typeof closesAt !== "number") return false;
  return isGameClockMinute(opensAt) && isGameClockMinute(closesAt) && closesAt !== opensAt;
}

/**
 * The Mod's canonical tool categories (`FarmhandActionCatalog.ToolEnum`): the words a `tool:<category>` claim and an
 * `equip_tool` selector share. Kept here because the tool slot's published `category` is that same vocabulary.
 *
 * <p>
 * TWELVE, and the two that used to be missing here are why this list is the one to check against the Mod rather than
 * against intuition. `Lantern` and `Raft` are real `Tool` subclasses of the target game version
 * (`ref/external/StardewValleyDecompiled/Stardew Valley/StardewValley.Tools/{Lantern,Raft}.cs`, Stardew Valley 1.6.15
 * build 24356 - the assembly's own `AssemblyFileVersion`), and the Mod's one tool-to-word mapping names them
 * (`farmhandexecutioncontroller.resourcetoolactions.cs` `ToolCategory`: `Lantern => "lantern"`, `Raft => "raft"`). Two
 * published actions declare them as requirements (`toggle_tool_light` claims `tool:lantern`, `use_raft` claims
 * `tool:raft`), so a planner that satisfies its claim with the action it already has needs the selector to name them.
 * </p>
 *
 * <p>
 * A word missing here is not a narrow list, it is two different refusals: `isToolSelector` answers
 * `invalid_tool_selector` for a selector the Mod's own `RequestLocalEquipTool` admits, and `isToolSlotCategory` answers
 * `invalid_snapshot:toolSlots` for the WHOLE snapshot the moment the pack holds a lantern or a raft. Measured
 * 2026-11-25: both lists agreed except for exactly these two words, in four files.
 * </p>
 *
 * `host/src/tool-category-vocabulary-agreement.test.ts` holds this set, the Mod's published `equip_tool` enum and the
 * wire schema's `toolSlot.category` enum to each other, so the two cannot drift apart again.
 */
export const TOOL_CATEGORY_VALUES: ReadonlySet<string> = new Set(STARDEW_TOOL_CATEGORIES);

/** The category a tool the Mod has no word for reports, instead of the nearest-looking guess. */
const UNKNOWN_TOOL_CATEGORY = "unknown";

export function isToolSlotFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["slot", "label", "upgradeLevel", "category", "chargeCeiling", "reaching"]) &&
    isToolSlot(value.slot) &&
    typeof value.label === "string" &&
    value.label.length > 0 &&
    value.label.length <= 128 &&
    // Optional because the Mod reports it only for tools that have an upgrade level; an absent value is
    // "this tool does not upgrade", never "unknown".
    (value.upgradeLevel === undefined ||
      (typeof value.upgradeLevel === "number" && Number.isInteger(value.upgradeLevel) && value.upgradeLevel >= 0)) &&
    // Optional at the wire level: a Mod older than the category projection publishes none. When it is present it must
    // be one of the Mod's own words or `unknown`, never free text, because a planner reads it to satisfy a claim.
    (value.category === undefined || isToolSlotCategory(value.category)) &&
    // THE CEILING THE HELD TOOL REACHES, and whether Reaching is what raised it. Both optional for the same reason the
    // two above are - a Mod older than this projection publishes neither - and both bounded when present, because the
    // engine's own charge ladder is small: a value outside it is not a reading, it is a mistake worth refusing by name.
    (value.chargeCeiling === undefined ||
      (typeof value.chargeCeiling === "number" &&
        Number.isInteger(value.chargeCeiling) &&
        value.chargeCeiling >= 0 &&
        value.chargeCeiling <= MAX_TOOL_CHARGE_CEILING)) &&
    (value.reaching === undefined || typeof value.reaching === "boolean")
  );
}

/** The highest charge the engine's ladder lets a tool reach; the wire refuses anything above it. */
const MAX_TOOL_CHARGE_CEILING = 4;

/** The category word one tool slot publishes: a canonical tool category, or `unknown`. */
function isToolSlotCategory(value: unknown): value is string {
  return typeof value === "string" && (value === UNKNOWN_TOOL_CATEGORY || TOOL_CATEGORY_VALUES.has(value));
}

export function isForageTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["targetId", "x", "y", "qualifiedItemId", "stack", "displayName", "isForage"]) &&
    isOpaqueId(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.stack === "number" &&
    Number.isSafeInteger(value.stack) &&
    value.stack > 0 &&
    value.stack <= 999 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128 &&
    // Optional at the wire: a Mod older than this field publishes no answer, and one that carries it publishes
    // `Object.isForage()`, so a non-boolean is a malformed row rather than a missing measurement.
    (value.isForage === undefined || typeof value.isForage === "boolean")
  );
}

export function isItemTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "x", "y", "kind", "qualifiedItemId", "stack", "displayName"]) &&
    // WHICH NATIVE SEAM ANSWERS A `pickup_item` NAMING THIS ROW. The row type in protocol.ts declares it and the Mod
    // publishes it, so a predicate that did not list it rejected every snapshot carrying a ground item with
    // `invalid_snapshot:itemTargets` and the bridge closed on the first real farm - measured again 2026-12-06, on the
    // live run that was meant to verify this batch (s1_attention: bridge_disconnected:invalid_snapshot:itemTargets).
    (value.kind === "forage" || value.kind === "item") &&
    isOpaqueId(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.stack === "number" &&
    Number.isSafeInteger(value.stack) &&
    value.stack > 0 &&
    value.stack <= 999 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

export function isWateringCanFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["slot", "qualifiedItemId", "label", "water", "max"]) &&
    isToolSlot(value.slot) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.label === "string" &&
    value.label.length > 0 &&
    value.label.length <= 128 &&
    typeof value.water === "number" &&
    Number.isSafeInteger(value.water) &&
    value.water >= 0 &&
    value.water <= 100 &&
    typeof value.max === "number" &&
    Number.isSafeInteger(value.max) &&
    value.max > 0 &&
    value.max <= 100 &&
    value.water <= value.max
  );
}

export function isRefillWateringCanTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "x", "y"]) &&
    isOpaqueId(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y)
  );
}

/**
 * One row of `waterTargets`: the engine's own castable water tile and the opaque id `fish_here` binds it with.
 *
 * The SAME shape as the refill family, deliberately: both name a water tile by a hash the Mod derives from the location
 * and the tile, and both carry nothing else. The two families differ in the PREDICATE that produced them
 * (`CanRefillWateringCanOnTile` vs `canFishHere` + `isTileFishable`), not in the row the wire carries.
 */
export function isWaterTargetFact(value: unknown): boolean {
  return isRefillWateringCanTargetFact(value);
}

/**
 * The CLOSED vocabulary of location-fixed interaction points, mirrored by the Mod's
 * `FixedInteractionPointKinds` and by the wire schema's own `enum` for the same field.
 *
 * <p>
 * The schema is the authority: `schema-contract.test.ts` compares this set with the schema's enum, so a
 * token added on one side alone fails there by name instead of producing `invalid_snapshot` on a real map.
 * The four `mine_*` words name the Buildings-layer tile indices `MineShaft.checkAction` dispatches on
 * (`MineShaft.cs:3057-3096`); `action_tile` and `touch_action_tile` name the engine's two tile properties.
 * </p>
 */
const FIXED_INTERACTION_POINT_KINDS: ReadonlySet<string> = new Set([
  "mine_elevator",
  "mine_ladder_up",
  "mine_ladder_down",
  "mine_shaft",
  "action_tile",
  "touch_action_tile",
]);

/**
 * One interaction point the MAP fixes at a tile: a mine ladder, a shop counter, a television.
 *
 * <p>
 * `actionWord` is the engine's own first word at that tile (`MinecartTransport` out of
 * `Action: MinecartTransport Default`) and is `null` where the engine carries no word at all - a mine
 * ladder is a tile INDEX, so it has nothing to quote. It is required-but-nullable rather than optional:
 * `hasExactKeys` then proves the Mod sends the member, and a null reads as "no word" instead of as
 * "this Mod is too old to have one".
 * </p>
 */
export function isFixedInteractionPointFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["x", "y", "kind", "actionWord"]) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.kind === "string" &&
    FIXED_INTERACTION_POINT_KINDS.has(value.kind) &&
    (value.actionWord === null || isBoundedNonEmptyString(value.actionWord, 64))
  );
}

export function isPetBowlTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "x", "y"]) &&
    isOpaqueId(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y)
  );
}

export function isSlimeHutchTroughTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "x", "y"]) &&
    isOpaqueId(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y)
  );
}

/**
 * `CropData.RegrowDays` as the engine reports it: -1 means the crop does not regrow at all, 0 means it regrows on the
 * day it is picked, and a positive number is the gap between harvests. The Host accepts the engine's range instead of a
 * normalised copy of it - the copy is what refused a real farm for 131 seconds.
 */
function isRegrowDays(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= -1;
}

export function isCropTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, [
      "targetId",
      "x",
      "y",
      "cropId",
      "displayName",
      "watered",
      "harvestable",
      "daysToHarvest",
      "regrowDays",
      "harvestMethod",
      "isRaised",
      "seasons",
      "fullyGrown",
      "tileBlockedNow",
      "cropFactsUnknown",
      "surface",
      "surfaceOwner",
      "qualifiedHarvestItemId",
      "regrowsAfterHarvest",
      "readyForHarvest",
      "forageCrop",
      "dead",
    ]) &&
    isOpaqueId(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.cropId === "string" &&
    value.cropId.length > 0 &&
    value.cropId.length <= 128 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128 &&
    // Optional at the wire: a Mod older than 2026-11-05 publishes neither, and a row that carries one publishes the
    // engine's own `isWatered()` / `readyForHarvest()` answer, so a non-boolean is a malformed row rather than a
    // missing measurement.
    (value.watered === undefined || typeof value.watered === "boolean") &&
    (value.harvestable === undefined || typeof value.harvestable === "boolean") &&
    // The `Data/Crops` half. Every one of these is absent together when the engine cannot resolve the crop's data row
    // (`cropFactsUnknown: "crop_data_missing"`), so absence is a stated fact rather than a default: a row may not carry a
    // number here and no data, and it may not carry the gap token and a number.
    (value.daysToHarvest === undefined || isNonNegativeSafeInteger(value.daysToHarvest)) &&
    // `CropData.RegrowDays` is **-1** for a crop that does not regrow; zero is a different answer (the engine's own
    // "regrows on day 0", which a modded crop may use). Measured 2026-11-09: a runner rejected a whole snapshot because
    // this validator demanded `>= 0` while the Mod published the engine's -1 faithfully (named at last as
    // `invalid_snapshot:cropTargets:entry0:keys=...`). The engine's range is the contract; a normalised copy of it is not.
    (value.regrowDays === undefined || isRegrowDays(value.regrowDays)) &&
    // The engine's own enum word, not a bounded string: this row is what `harvest_crop` dispatches on, so a
    // third word arriving here is a named refusal rather than a string the plan builder would have to guess about.
    (value.harvestMethod === undefined || isHarvestMethodWord(value.harvestMethod)) &&
    (value.isRaised === undefined || typeof value.isRaised === "boolean") &&
    (value.seasons === undefined || isCropSeasons(value.seasons)) &&
    (value.fullyGrown === undefined || typeof value.fullyGrown === "boolean") &&
    (value.tileBlockedNow === undefined || typeof value.tileBlockedNow === "boolean") &&
    (value.cropFactsUnknown === undefined || isBoundedNonEmptyString(value.cropFactsUnknown, 64)) &&
    !(value.cropFactsUnknown !== undefined && value.daysToHarvest !== undefined) &&
    // The harvest half of the same tile: what picking it yields, whether it survives, whether it is ready, whether it is
    // forage, and whether it is dead. Every one is a fact the record publishes, so a row carrying a wrong-typed one is a
    // malformed row rather than a missing measurement.
    (value.qualifiedHarvestItemId === undefined ||
      (typeof value.qualifiedHarvestItemId === "string" &&
        value.qualifiedHarvestItemId.length > 0 &&
        value.qualifiedHarvestItemId.length <= 128)) &&
    (value.regrowsAfterHarvest === undefined || typeof value.regrowsAfterHarvest === "boolean") &&
    (value.readyForHarvest === undefined || typeof value.readyForHarvest === "boolean") &&
    (value.forageCrop === undefined || typeof value.forageCrop === "boolean") &&
    (value.dead === undefined || typeof value.dead === "boolean") &&
    // The ground this crop stands on, on the same terms as a `soilTiles` row: a ground word or a
    // `not_measured:<x>,<y>:<why>` refusal, never a default.
    isSurfaceWord(value.surface) &&
    isSurfaceOwner(value.surfaceOwner)
  );
}

/** `CropData.Seasons` as the engine's season keys: at most four, each a bounded word. */
function isCropSeasons(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= 4 &&
    value.every((entry) => typeof entry === "string" && entry.length > 0 && entry.length <= 16)
  );
}
/**
 * The engine's own `StardewValley.GameData.Crops.HarvestMethod` members, lower-cased.
 *
 * Published as the fact rather than as the engine call name, because it is what the two crop actions branch on:
 * `HoeDirt.performUseAction` harvests a `grab` crop through `Crop.harvest` and hands a `scythe` crop to the scythe
 * branch (HoeDirt.cs:488-529). The target version's enum declares exactly these two members; a third one would arrive
 * here as a named `invalid_snapshot`, which is the intended loud failure.
 */
function isHarvestMethodWord(value: unknown): boolean {
  return typeof value === "string" && (value === "grab" || value === "scythe");
}

export function isWoodFenceTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "slot", "x", "y", "qualifiedItemId", "displayName"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isToolSlot(value.slot) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    value.qualifiedItemId === "(O)322" &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

export function isWoodFenceResultTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "targetId",
      "location",
      "slot",
      "x",
      "y",
      "qualifiedItemId",
      "isFence",
      "isGate",
      "health",
      "maxHealth",
      "displayName",
    ]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isToolSlot(value.slot) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    value.qualifiedItemId === "(O)322" &&
    value.isFence === true &&
    value.isGate === false &&
    isFiniteNumber(value.health) &&
    isFiniteNumber(value.maxHealth) &&
    value.health > 0 &&
    value.maxHealth >= value.health &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

export function isCrabPotPlacementTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "slot", "x", "y", "qualifiedItemId", "displayName"]) &&
    typeof value.targetId === "string" &&
    /^crab_pot_placement_[a-f0-9]{16}$/u.test(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isToolSlot(value.slot) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    value.qualifiedItemId === "(O)710" &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

/**
 * One owned crab pot, in whatever state it is in: the object family `collect_crab_pot_output` and `bait_crab_pot`
 * both address. `readyToCollect` and `needsBait` are the pot's own state, so a pot that is soaking is one row with both
 * false rather than an absent row.
 */
export function isCrabPotTargetFact(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (
    !hasOnlyKeys(value, [
      "targetId",
      "location",
      "x",
      "y",
      "qualifiedItemId",
      "displayName",
      "ownerId",
      "readyToCollect",
      "outputQualifiedItemId",
      "outputStack",
      "needsBait",
    ])
  )
    return false;
  if (typeof value.targetId !== "string" || !/^crab_pot_[a-f0-9]{16}$/u.test(value.targetId)) return false;
  if (typeof value.location !== "string" || value.location.length === 0 || value.location.length > 256) return false;
  if (!isTileCoordinate(value.x) || !isTileCoordinate(value.y)) return false;
  if (value.qualifiedItemId !== "(O)710") return false;
  if (typeof value.displayName !== "string" || value.displayName.length === 0 || value.displayName.length > 128)
    return false;
  if (typeof value.ownerId !== "string" || !/^[0-9]{1,20}$/u.test(value.ownerId)) return false;
  if (typeof value.readyToCollect !== "boolean" || typeof value.needsBait !== "boolean") return false;
  // The output pair travels together and only while the pot is collectable: a stack with no item id, or an item id on a
  // pot that answers `readyToCollect: false`, is a row whose two halves disagree.
  const hasOutputItem = value.outputQualifiedItemId !== undefined;
  const hasOutputStack = value.outputStack !== undefined;
  if (hasOutputItem !== hasOutputStack) return false;
  if (hasOutputItem) {
    if (typeof value.outputQualifiedItemId !== "string") return false;
    if (value.outputQualifiedItemId.length === 0 || value.outputQualifiedItemId.length > 128) return false;
    if (typeof value.outputStack !== "number" || !Number.isSafeInteger(value.outputStack)) return false;
    // Written as a floor rather than as `!(< 1)`: the declaration gate reads comparisons, and a `<` here would be read as
    // an upper bound of 1 - the reading that hid `c66ad0eb`. A stack the pot holds is one or more items, and the ceiling
    // is the item's own max stack, which the Mod publishes from `Object.Stack`.
    if (!(value.outputStack >= 1)) return false;
    if (value.readyToCollect !== true) return false;
  } else if (value.readyToCollect === true) return false;
  return true;
}

export function isCrabPotResultTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "targetId",
      "location",
      "slot",
      "x",
      "y",
      "qualifiedItemId",
      "ownerId",
      "offsetX",
      "offsetY",
      "overlayTiles",
      "displayName",
    ]) &&
    isCrabPotCore(value) &&
    typeof value.ownerId === "string" &&
    /^[0-9]{1,20}$/u.test(value.ownerId) &&
    isFiniteNumber(value.offsetX) &&
    isFiniteNumber(value.offsetY) &&
    Array.isArray(value.overlayTiles) &&
    value.overlayTiles.length <= 4 &&
    value.overlayTiles.every(
      (tile) =>
        isRecord(tile) &&
        hasExactKeys(tile, ["x", "y", "count"]) &&
        isTileCoordinate(tile.x) &&
        isTileCoordinate(tile.y) &&
        typeof tile.count === "number" &&
        Number.isSafeInteger(tile.count) &&
        tile.count > 0,
    ) &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

export function isBaitCrabPotResultTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "targetId",
      "location",
      "slot",
      "x",
      "y",
      "qualifiedItemId",
      "baitQualifiedItemId",
      "ownerId",
      "baitStack",
      "displayName",
    ]) &&
    isCrabPotCore(value) &&
    value.baitQualifiedItemId === "(O)685" &&
    typeof value.ownerId === "string" &&
    /^[0-9]{1,20}$/.test(value.ownerId) &&
    value.baitStack === 1 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

function isCrabPotCore(value: Record<string, unknown>): boolean {
  return (
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isToolSlot(value.slot) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    value.qualifiedItemId === "(O)710"
  );
}

export function isSeedTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, [
      "targetId",
      "slot",
      "x",
      "y",
      "qualifiedItemId",
      "displayName",
      "canPlantThisSeedHere",
      "crop",
      "surface",
      "surfaceOwner",
    ]) &&
    isOpaqueId(value.targetId) &&
    isToolSlot(value.slot) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128 &&
    // Optional at the wire: a Mod older than these fields publishes neither, and a row that carries one publishes the
    // engine's own `HoeDirt.canPlantThisSeedHere` / `HoeDirt.crop is not null` answer.
    (value.canPlantThisSeedHere === undefined || typeof value.canPlantThisSeedHere === "boolean") &&
    (value.crop === undefined || typeof value.crop === "boolean") &&
    // The ground this seed would go into, on the same terms as a `soilTiles` row: a ground word or a
    // `not_measured:<x>,<y>:<why>` refusal, never a default.
    isSurfaceWord(value.surface) &&
    isSurfaceOwner(value.surfaceOwner)
  );
}

export function isFertilizerTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, [
      "targetId",
      "slot",
      "x",
      "y",
      "qualifiedItemId",
      "displayName",
      "canApplyFertilizer",
      "surface",
      "surfaceOwner",
    ]) &&
    isOpaqueId(value.targetId) &&
    isToolSlot(value.slot) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128 &&
    // Optional at the wire for the same reason as the seed row's own two facts; the value is
    // `HoeDirt.CanApplyFertilizer`, the predicate `fertilize_tile` refuses on.
    (value.canApplyFertilizer === undefined || typeof value.canApplyFertilizer === "boolean") &&
    isSurfaceWord(value.surface) &&
    isSurfaceOwner(value.surfaceOwner)
  );
}

export function isDebrisTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(
      value,
      ["targetId", "slot", "x", "y", "parentSheetIndex", "toolKind", "requiredUpgradeLevel", "health"],
      // The clump's own `width`/`height`, with `x`/`y` its left-top origin. OPTIONAL and read as ONE tile when absent,
      // because a Mod older than the projection publishes neither and one tile is what its bare coordinate meant.
      ["w", "h"],
    ) &&
    isOpaqueId(value.targetId) &&
    isToolSlot(value.slot) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.parentSheetIndex === "number" &&
    Number.isSafeInteger(value.parentSheetIndex) &&
    value.parentSheetIndex >= 0 &&
    value.parentSheetIndex <= 2000 &&
    typeof value.toolKind === "string" &&
    /^(axe|pickaxe)$/.test(value.toolKind) &&
    typeof value.requiredUpgradeLevel === "number" &&
    Number.isSafeInteger(value.requiredUpgradeLevel) &&
    value.requiredUpgradeLevel >= 0 &&
    value.requiredUpgradeLevel <= 4 &&
    typeof value.health === "number" &&
    Number.isSafeInteger(value.health) &&
    value.health > 0 &&
    value.health <= 100 &&
    optionalExtent(value.w) &&
    optionalExtent(value.h)
  );
}

/**
 * One side of a row's footprint, in tiles: absent (which every reader takes as one tile), or an integer of at least one.
 *
 * The upper bound is a real bound and not a fencepost. The largest structure the engine places declares 8x8 in
 * `Data/Buildings`, so 64 admits every honest row and refuses a number that would make a renderer print a rectangle no
 * map holds. ZERO is refused by name: a `NetInt` whose initializer never ran divides to 0, and a zero-tile footprint is
 * not a place any caller can walk to - publishing it would be worse than publishing nothing, because it reads as a
 * measurement.
 */
export function optionalExtent(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 64);
}

export function isArtifactSpotTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["targetId", "location", "x", "y", "qualifiedItemId", "displayName"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 128 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    // Both diggable ids are legal: `(O)590` and `(O)SeedSpot` reach the identical
    // `t is Hoe` branch (Object.cs:1310) and every spawn site picks between them
    // (GameLocation.cs:15233, Mountain.cs:272). Pinning only `(O)590` hid roughly a
    // sixth of the artifact spots from the Agent.
    isBoundedNonEmptyString(value.qualifiedItemId, 128) &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

export function isHoeDirtTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, [
      "targetId",
      "location",
      "x",
      "y",
      "watered",
      "crop",
      "cropId",
      "fertilizerId",
      "surface",
      "surfaceOwner",
    ]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 128 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.watered === "boolean" &&
    typeof value.crop === "boolean" &&
    // The occupant id is present EXACTLY when something stands on the tile: a row may not claim a crop and name none, and
    // may not name one on an empty tile.
    (value.cropId === undefined ||
      (typeof value.cropId === "string" && value.cropId.length > 0 && value.cropId.length <= 128)) &&
    (value.crop === true) === (value.cropId !== undefined) &&
    (value.fertilizerId === undefined ||
      (typeof value.fertilizerId === "string" && value.fertilizerId.length > 0 && value.fertilizerId.length <= 128)) &&
    isSurfaceWord(value.surface) &&
    isSurfaceOwner(value.surfaceOwner)
  );
}

export function isArtifactSpotResultTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["targetId", "location", "x", "y", "crop", "ground", "surface", "surfaceOwner"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 128 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    value.crop === false &&
    value.ground === true &&
    isSurfaceWord(value.surface) &&
    isSurfaceOwner(value.surfaceOwner)
  );
}

export function isRockSourceTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "qualifiedItemId", "health", "displayName"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    // The native breakable-stone category is `Category == -999 && Name == "Stone"`
    // (Object.cs:6082), not one item id: the engine gives 8/10/12/14/25 their own
    // durability and routes every other stone id through the `default` arm at
    // durability 1 (Object.cs:920-943). Pinning `(O)2` here rejected the Mod's own
    // correct discovery on any other one-hit stone id. The id stays an opaque
    // bounded token; the native predicate is the authority.
    isBoundedNonEmptyString(value.qualifiedItemId, 128) &&
    // `health` is the rock's DURABILITY, which the native category does not bound and
    // `Pickaxe.DoFunction` lowers by `Math.Max(1, upgradeLevel + 1) + additionalPower`
    // per swing (Pickaxe.cs:139-140). It used to be `const 1` - "the basic pickaxe
    // removes it in one swing" - which refused every multi-hit rock the Mod had
    // correctly discovered, so the whole snapshot failed and no action could run.
    //
    // Both bounds are the ENGINE's, cited rather than rounded:
    //
    //   1..25  Every path that creates a breakable stone writes 1 or more and never 0:
    //          the constructor's `default` arm writes 1 and 8/10/12/14/25 get their own
    //          durability (Object.cs:920-943), the mountain writes 2-16 (Farm.cs:551-601,
    //          Mountain.cs:259-317), a mine node writes 1 up to 25 (MineShaft.cs:4354-4359),
    //          the volcano writes 1-16 (VolcanoDungeon.cs:1521-1556). 25 is the largest
    //          value ANY of them writes, and nothing clamps above it - so 25 is a measured
    //          ceiling, not a round number near one (the previous `100` was exactly that).
    //          A stone only reaches 0 INSIDE the swing that removes it - the subtraction at
    //          Object.cs:1129-1133 / Pickaxe.cs:139-146 is followed by the object's removal
    //          at Pickaxe.cs:169-178 in the same call - and `DiscoverRockSourceTargets` runs
    //          on the game thread, so 0 is never a discoverable stone. The floor stays 1.
    //
    // A value outside these is a malformed frame, not a gameplay judgement this layer makes.
    typeof value.health === "number" &&
    Number.isSafeInteger(value.health) &&
    value.health >= 1 &&
    value.health <= 25 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

/**
 * What one machine's rows declare it takes: the derived entries, and how many the cap withheld.
 *
 * `inputs` is the machine's own `Data/Machines` `ItemPlacedInMachine` trigger rows in the machine's order (an item id, a
 * `tag:` selector, or `any`), each with the count the row consumes; `omitted` counts what the cap withheld. Empty
 * `inputs` means the machine declares no load input - which is NOT the same fact as a `null` acceptance beside it.
 *
 * The cap is the language-neutral wire cap (`protocol/bridge-v1.schema.json`
 * `$defs.machineAcceptance.properties.inputs.maxItems`) and the Mod's `MachineInputAcceptance.InputLimit`; this validator
 * is bound to the same number, and `protocol.test.ts` reads it out of the schema rather than trusting this comment.
 */
const MACHINE_ACCEPTANCE_INPUT_LIMIT = 8;

function isMachineAcceptanceFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["inputs", "omitted"]) &&
    Array.isArray(value.inputs) &&
    value.inputs.length <= MACHINE_ACCEPTANCE_INPUT_LIMIT &&
    value.inputs.every((entry) => typeof entry === "string" && entry.length > 0 && entry.length <= 64) &&
    isNonNegativeSafeInteger(value.omitted)
  );
}

export function isMachineTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, [
      "targetId",
      "x",
      "y",
      "qualifiedItemId",
      "readyForHarvest",
      "minutesUntilReady",
      "heldObjectQualifiedItemId",
      "lastInputQualifiedItemId",
      "loadInputSlot",
      "loadInputQualifiedItemId",
      "loadInputStack",
      "collectOutputReady",
      "accepts",
      "displayName",
      "machineData",
    ]) &&
    isOpaqueId(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.readyForHarvest === "boolean" &&
    typeof value.minutesUntilReady === "number" &&
    Number.isSafeInteger(value.minutesUntilReady) &&
    value.minutesUntilReady >= 0 &&
    value.minutesUntilReady <= 100000 &&
    (value.heldObjectQualifiedItemId === undefined ||
      value.heldObjectQualifiedItemId === null ||
      typeof value.heldObjectQualifiedItemId === "string") &&
    (value.lastInputQualifiedItemId === undefined ||
      value.lastInputQualifiedItemId === null ||
      typeof value.lastInputQualifiedItemId === "string") &&
    (value.loadInputSlot === undefined || value.loadInputSlot === null || isToolSlot(value.loadInputSlot)) &&
    (value.loadInputQualifiedItemId === undefined ||
      value.loadInputQualifiedItemId === null ||
      isQualifiedItemId(value.loadInputQualifiedItemId)) &&
    (value.loadInputStack === undefined ||
      value.loadInputStack === null ||
      isMachineInputCount(value.loadInputStack)) &&
    (value.collectOutputReady === undefined ||
      value.collectOutputReady === null ||
      typeof value.collectOutputReady === "boolean") &&
    // Optional at the wire: `Object.GetMachineData() is not null`, the answer that makes this object a machine.
    (value.machineData === undefined || typeof value.machineData === "boolean") &&
    // What the machine's own Data/Machines rows declare it takes. ABSENT is not a fourth state here: the Mod writes the
    // key even when it cannot answer, so `null` is "the data could not answer" and `{"inputs": []}` is "it takes
    // nothing" - two facts a reader must be able to tell apart. Absent only means a Mod build older than the field.
    (value.accepts === undefined || value.accepts === null || isMachineAcceptanceFact(value.accepts)) &&
    // The three load fields are one fact: the slot that holds the input, the item it holds, and the count the machine's
    // own rows consume. Half a load is not a smaller promise, it is an unusable one, so all three appear together.
    ((value.loadInputSlot === undefined &&
      value.loadInputQualifiedItemId === undefined &&
      value.loadInputStack === undefined) ||
      (isToolSlot(value.loadInputSlot) &&
        isQualifiedItemId(value.loadInputQualifiedItemId) &&
        isMachineInputCount(value.loadInputStack))) &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

export function isTreeChopSourceTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "targetId",
      "location",
      "x",
      "y",
      "treeType",
      "growthStage",
      "health",
      "stump",
      "moss",
      "tapped",
      "hasSeed",
      "shakenToday",
    ]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.treeType === "string" &&
    value.treeType.length > 0 &&
    value.treeType.length <= 32 &&
    typeof value.growthStage === "number" &&
    Number.isSafeInteger(value.growthStage) &&
    // A sapling is a tree at growth stage 0 and a stump is felled at any stage: the row states the phase, so the
    // field's bounds are the engine's, not the standing phase's.
    value.growthStage >= 0 &&
    value.growthStage <= 20 &&
    // HEALTH IS THE DURABILITY LEFT, NOT A FLAG, and this read `=== 1`.
    //
    // A mature tree starts at 10 (`Tree.cs:187/203`) and one axe swing removes 1 (`Tree.cs:1177-1200`), so `1` is a tree
    // one swing from falling - only that one was admitted. The Mod's discovery predicate was the same mistake (`== 1f`)
    // and was fixed to `> 0f`; this half was not, so the moment the Mod started publishing a real tree the first snapshot
    // was refused `invalid_snapshot:treeChopSourceTargets` and the bridge closed. Measured 2026-10-31: six submissions,
    // then a dead pipe.
    //
    // The bound is the engine's: a tree is felled at `<= 0`, and 10 is a mature tree's starting value.
    typeof value.health === "number" &&
    value.health >= 0 &&
    value.health <= 10 &&
    typeof value.stump === "boolean" &&
    // MOSS IS NOT PART OF WHAT MAKES A CHOICE OF TREE: the Mod's chop-source exclusion drops stumps, saplings, tapped
    // trees and felled ones, and never looked at `hasMoss` - a mossy tree is an ordinary tree to an axe. Pinned to
    // `false` here, this predicate refused the truthful row the Mod publishes for it (`invalid_snapshot:
    // treeChopSourceTargets`, the bridge closes), which is the same defect the health comment above records.
    typeof value.moss === "boolean" &&
    typeof value.tapped === "boolean" &&
    typeof value.hasSeed === "boolean" &&
    typeof value.shakenToday === "boolean"
  );
}

export function isTreeChopResultTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "treeType", "health", "stump", "moss", "tapped"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.treeType === "string" &&
    value.treeType.length > 0 &&
    value.treeType.length <= 32 &&
    value.health === 5 &&
    value.stump === true &&
    // READ, NOT PINNED: the engine clears a tap on the felling swing but clears moss for a stump on the next day
    // update, so a tree felled while mossy is a truthful row this family must be able to carry.
    typeof value.moss === "boolean" &&
    typeof value.tapped === "boolean"
  );
}

export function isTreeSaplingTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "slot", "x", "y", "qualifiedItemId", "displayName"]) &&
    isOpaqueId(value.targetId) &&
    isToolSlot(value.slot) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

export function isWeedTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["targetId", "location", "x", "y", "health", "isWeeds"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.health === "number" &&
    Number.isSafeInteger(value.health) &&
    value.health >= 0 &&
    value.health <= 1000 &&
    // Optional at the wire: `Object.IsWeeds()`, the litter predicate `cut_weeds` re-checks on the target.
    (value.isWeeds === undefined || typeof value.isWeeds === "boolean")
  );
}

export function isGrassTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "grassType", "numberOfWeeds"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.grassType === "number" &&
    Number.isSafeInteger(value.grassType) &&
    value.grassType >= 1 &&
    value.grassType <= 8 &&
    typeof value.numberOfWeeds === "number" &&
    Number.isSafeInteger(value.numberOfWeeds) &&
    value.numberOfWeeds >= 1 &&
    value.numberOfWeeds <= 1000
  );
}

export function isPedestalTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "qualifiedItemId", "stack"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    Number.isSafeInteger(value.stack) &&
    (value.stack as number) > 0 &&
    (value.stack as number) <= 999
  );
}

export function isFenceGateTargetFact(value: unknown): boolean {
  return (
    isBushTargetFact({
      targetId: value && isRecord(value) ? value.targetId : null,
      location: value && isRecord(value) ? value.location : null,
      x: value && isRecord(value) ? value.x : null,
      y: value && isRecord(value) ? value.y : null,
    }) &&
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "isOpen"]) &&
    typeof value.isOpen === "boolean"
  );
}

export function isBushTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y)
  );
}

export function isCaskTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "hasHeldObject", "heldQualifiedItemId"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.hasHeldObject === "boolean" &&
    // A cask that claims to hold an object must name it. A name without the
    // flag is tolerated: discovery reads the held object directly (the fixture
    // and the runner disagree on whether an empty cask may carry a stray id).
    !(value.hasHeldObject === true && value.heldQualifiedItemId === null) &&
    (value.heldQualifiedItemId === null ||
      (typeof value.heldQualifiedItemId === "string" &&
        value.heldQualifiedItemId.length > 0 &&
        value.heldQualifiedItemId.length <= 128))
  );
}

export function isFacilityTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y)
  );
}

export function isSignTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(
      value,
      ["targetId", "location", "x", "y", "hasDisplayItem", "displayQualifiedItemId"],
      ["signText"],
    ) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.hasDisplayItem === "boolean" &&
    (value.displayQualifiedItemId === null ||
      (typeof value.displayQualifiedItemId === "string" &&
        value.displayQualifiedItemId.length > 0 &&
        value.displayQualifiedItemId.length <= 128)) &&
    (value.signText === undefined ||
      (typeof value.signText === "string" && value.signText.length > 0 && value.signText.length <= 512))
  );
}

export function isSiloTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "hay"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    Number.isSafeInteger(value.hay) &&
    (value.hay as number) >= 0
  );
}

export function isLanternSlotFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["slot", "isOn", "fuelLeft"]) &&
    isToolSlot(value.slot) &&
    typeof value.isOn === "boolean" &&
    Number.isSafeInteger(value.fuelLeft) &&
    (value.fuelLeft as number) >= 0 &&
    (value.fuelLeft as number) <= 100
  );
}

export function isNpcRelationshipTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "targetId",
      "x",
      "y",
      "npcName",
      "friendshipPoints",
      "friendshipStatus",
      "talkedToToday",
      "giftsToday",
      "giftsThisWeek",
      "marker",
      "isSleeping",
    ]) &&
    isOpaqueId(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.npcName === "string" &&
    value.npcName.length > 0 &&
    value.npcName.length <= 64 &&
    typeof value.friendshipPoints === "number" &&
    Number.isSafeInteger(value.friendshipPoints) &&
    value.friendshipPoints >= -1 &&
    value.friendshipPoints <= 10000 &&
    typeof value.friendshipStatus === "string" &&
    value.friendshipStatus.length > 0 &&
    value.friendshipStatus.length <= 32 &&
    typeof value.talkedToToday === "boolean" &&
    typeof value.giftsToday === "number" &&
    Number.isSafeInteger(value.giftsToday) &&
    value.giftsToday >= 0 &&
    value.giftsToday <= 10 &&
    typeof value.giftsThisWeek === "number" &&
    Number.isSafeInteger(value.giftsThisWeek) &&
    value.giftsThisWeek >= 0 &&
    value.giftsThisWeek <= 20 &&
    // The marker vocabulary is the engine's three states plus a measured absence. A word outside it is a malformed row
    // rather than an unknown marker: the set is closed on both sides of the wire.
    (value.marker === "quest" ||
      value.marker === "special_order" ||
      value.marker === "dialogue" ||
      value.marker === "none") &&
    // `NPC.isSleeping` decides whether a conversation opens at all, so a row without it is a villager a plan would walk
    // to and be refused by. Required, like every sibling fact of this row.
    typeof value.isSleeping === "boolean"
  );
}

export function isVillagerWhereaboutsFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "npcName", "displayName", "location", "x", "y", "inCurrentLocation"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.npcName === "string" &&
    value.npcName.length > 0 &&
    value.npcName.length <= 128 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128 &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.inCurrentLocation === "boolean"
  );
}

/**
 * One loaded location's ready-for-harvest crop summary. The count is bounded
 * to a safe non-negative integer (a full farm cannot exceed a few thousand
 * crops; 1_000_000 is a generous but still finite ceiling).
 *
 * `nearestX`/`nearestY` are OPTIONAL AND A PAIR. A count is a fact every loaded map has; the nearest tile is a fact only
 * the map the actor stands on has, so an off-map row publishes its count with neither coordinate. Requiring both when
 * either is present is what keeps a half-address - one axis of a tile, which names no place at all - out of the snapshot.
 */
export function isHarvestWhereaboutsFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(value, ["location", "readyForHarvestCount"], ["nearestX", "nearestY"]) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isNonNegativeSafeInteger(value.readyForHarvestCount) &&
    value.readyForHarvestCount <= 1_000_000 &&
    (value.nearestX === undefined
      ? value.nearestY === undefined
      : isTileCoordinate(value.nearestX) && isTileCoordinate(value.nearestY))
  );
}

export function isWateringWhereaboutsFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(value, ["location", "needsWaterCount"], ["nearestX", "nearestY"]) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isNonNegativeSafeInteger(value.needsWaterCount) &&
    value.needsWaterCount <= 1_000_000 &&
    (value.nearestX === undefined
      ? value.nearestY === undefined
      : isTileCoordinate(value.nearestX) && isTileCoordinate(value.nearestY))
  );
}

/**
 * The Mod's projected weather token. "unknown" is the world-not-ready
 * placeholder; the live tokens are the four native flags plus the sunny
 * default. Strict whitelist so a malformed Mod can never smuggle free text.
 */

/**
 * One published creature the act `pet_animal` lands on: the opaque identity the Mod re-derives from the live world, the
 * tile it was published at, the `kind` that names the native seam, its species, the friendship the pet itself raises, the
 * day marker and the engine's own "is it moving".
 *
 * ONE FAMILY, TWO ENGINE CLASSES, AND THE ROW SAYS WHICH. `pet` is `Pet.checkAction` with `lastPetDay`; `farm_animal` is
 * `FarmAnimal.pet` with `wasPet`. The two halves keep their own membership rules, and the shape has to admit both: a pet
 * row is published only while it is un-petted, a farm-animal row is published either way (its day marker is exactly the
 * fact that stops a second walk), and `wasAutoPet` belongs to the farm animal alone.
 */
export function isPetTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(
      value,
      ["targetId", "x", "y", "kind", "type", "friendship", "pettedToday", "stationary"],
      ["wasAutoPet"],
    ) &&
    isOpaqueId(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    (value.kind === "pet" || value.kind === "farm_animal") &&
    typeof value.type === "string" &&
    value.type.length > 0 &&
    value.type.length <= 64 &&
    typeof value.friendship === "number" &&
    Number.isSafeInteger(value.friendship) &&
    value.friendship >= 0 &&
    value.friendship <= 1000 &&
    typeof value.pettedToday === "boolean" &&
    typeof value.stationary === "boolean" &&
    (value.wasAutoPet === undefined ? value.kind === "pet" : typeof value.wasAutoPet === "boolean")
  );
}

export function isAnimalProductTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "targetId",
      "slot",
      "x",
      "y",
      "animalType",
      "qualifiedProduceItemId",
      "toolKind",
      "produceStack",
      "displayName",
    ]) &&
    isOpaqueId(value.targetId) &&
    isToolSlot(value.slot) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.animalType === "string" &&
    value.animalType.length > 0 &&
    value.animalType.length <= 64 &&
    typeof value.qualifiedProduceItemId === "string" &&
    value.qualifiedProduceItemId.length > 0 &&
    value.qualifiedProduceItemId.length <= 128 &&
    (value.toolKind === "milk_pail" || value.toolKind === "shears") &&
    typeof value.produceStack === "number" &&
    Number.isSafeInteger(value.produceStack) &&
    (value.produceStack === 1 || value.produceStack === 2) &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

/**
 * One empty trough row: the trough's address, the pack slot that fills it, and THAT slot's own Hay stack.
 *
 * `bagHay` is the actor's count, not the trough's - the family publishes only troughs holding nothing (see
 * `feedTroughTargets` in `host/src/extensions/stardew/bridge/protocol.ts`). A row that named the pack's stack as the trough's is the `round92`
 * reading this field exists to stop.
 */
export function isFeedTroughTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "slot", "x", "y", "bagHay"]) &&
    isOpaqueId(value.targetId) &&
    isToolSlot(value.slot) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.bagHay === "number" &&
    Number.isSafeInteger(value.bagHay) &&
    value.bagHay > 0 &&
    value.bagHay <= 999
  );
}

/**
 * One storage container as ENTITY STATE: the container, and every item inside it.
 *
 * `items` is deliberately not bounded here, not even at the native chest capacity. A container's contents are a
 * fact about the world, so a chest reports what it holds, whole: the two flattened families this replaced paired a
 * container against the pack and against its own items, and bounding that cross product had to hide pairs (the
 * retired `withheldChestStoreTargets`/`withheldChestRetrieveTargets` counts existed only to admit that). What is bounded
 * is how many CONTAINERS arrive - `SNAPSHOT_FAMILY_RULES` - and the frame itself, which `MAX_MESSAGE_BYTES` refuses.
 */
export function isChestStateFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(value, ["chestId", "x", "y", "displayName", "isFridge", "items"], ["color"]) &&
    isOpaqueId(value.chestId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    isBoundedNonEmptyString(value.displayName, 128) &&
    typeof value.isFridge === "boolean" &&
    (value.color === undefined ||
      (typeof value.color === "string" && value.color.length > 0 && value.color.length <= 32)) &&
    Array.isArray(value.items) &&
    value.items.every(isChestItemFact)
  );
}

/** One item inside a container: its slot IN THE CONTAINER, and the stack the slot holds. */
function isChestItemFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["slot", "qualifiedItemId", "displayName", "stack"]) &&
    isNonNegativeSafeInteger(value.slot) &&
    isBoundedNonEmptyString(value.qualifiedItemId, 128) &&
    isBoundedNonEmptyString(value.displayName, 128) &&
    typeof value.stack === "number" &&
    Number.isSafeInteger(value.stack) &&
    value.stack > 0
  );
}

/**
 * The container SUMMARY: the current location's chest count, item count and full count, in one row.
 *
 * A scalar record rather than an array family, so it is validated here beside the container it summarises and named in
 * `SNAPSHOT_KEYS` - the same treatment `artifactSpotFarmSourceCount` gets for the same reason (one number, not a list of
 * targets). It carries no `location` member on purpose: it describes `snapshot.location`, and a second spelling of that
 * fact could disagree with the field it is read beside.
 *
 * `itemCount` is the sum of every occupied slot's stack, so its ceiling is what a location's containers can hold rather
 * than the 36-slot cap of any one container. `fullCount` cannot exceed `chestCount`, and that is checked rather than
 * assumed: two numbers that describe the same containers must agree about how many there are.
 */
export function isChestsSummaryFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["chestCount", "itemCount", "fullCount"]) &&
    isNonNegativeSafeInteger(value.chestCount) &&
    value.chestCount <= 1_000_000 &&
    isNonNegativeSafeInteger(value.itemCount) &&
    value.itemCount <= 1_000_000_000 &&
    isNonNegativeSafeInteger(value.fullCount) &&
    value.fullCount <= value.chestCount
  );
}

export function isShippingBinTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "x", "y", "slot", "qualifiedItemId", "stack", "displayName"]) &&
    isOpaqueId(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    isToolSlot(value.slot) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.stack === "number" &&
    Number.isSafeInteger(value.stack) &&
    value.stack > 0 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

/**
 * One learned recipe row: the identity the action is dispatched with, and WHY it cannot be made right now.
 *
 * <p>
 * `missingIngredients` is required and is `[]` - never absent - when nothing is short: an absent array cannot be told
 * apart from "the producer did not compute it", and those are `not_measured` against `available`. Every entry in it is a
 * SHORT ingredient (`held < needed`), so the array can never describe an ingredient that is in fact covered.
 * </p>
 * <p>
 * The row states one fact twice - the boolean `craft_recipe`'s own ingredient gate decides on, and the array beside it -
 * so the equality `ingredientsAvailable === (missingIngredients.length === 0)` is ASSERTED here rather than assumed. The
 * refusal that names it is `recipe_row_two_spellings:ingredientsAvailable=<b>:missingIngredients=<n>`
 * (`protocol.ts` `recipeEntryReason`), which is a reading a producer can act on; a row that disagrees has one half
 * computed from something other than the engine's gate, and the boolean is the half the action will actually obey.
 * </p>
 */
export function isRecipeTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["targetId", "displayName", "ingredientsAvailable", "missingIngredients", "description"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128 &&
    typeof value.ingredientsAvailable === "boolean" &&
    Array.isArray(value.missingIngredients) &&
    value.missingIngredients.length <= 16 &&
    value.missingIngredients.every(isMissingRecipeIngredientFact) &&
    value.ingredientsAvailable === (value.missingIngredients.length === 0) &&
    (value.description === undefined || isBoundedNonEmptyString(value.description, 240))
  );
}

/**
 * One ingredient the backpack is short of, under the engine's own ingredient key.
 *
 * <p>
 * `qualifiedItemId` is `(O)388` where the key names an item, and the engine's negative category number where it names a
 * category instead (`-5`; `-777` is its seasonal-wild-seeds rule) - a recipe's ingredient keys are both kinds, and
 * `CraftingRecipe.ItemMatchesForCrafting` matches an item's `Category` before it looks at any `QualifiedItemId`
 * (CraftingRecipe.cs:358-378). So `held` means what that key counts: the carried stack of the named item, or, for a
 * category key, the sum of every carried item in that category. Its SHAPE is the one string shape every
 * `qualifiedItemId` on this wire has (non-empty, at most 128 characters): what an ingredient key may say is the data's
 * fact, and `ContentDataQuery.DescribeRecipeIngredient` is the one resolver that decides how it is spelled.
 * </p>
 */
function isMissingRecipeIngredientFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["qualifiedItemId", "displayName", "needed", "held"]) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128 &&
    isNonNegativeSafeInteger(value.needed) &&
    value.needed > 0 &&
    isNonNegativeSafeInteger(value.held) &&
    value.held < value.needed
  );
}

export function isCookingStationTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "stationKind"]) &&
    typeof value.targetId === "string" &&
    /^cooking_station_[a-f0-9]{16}$/u.test(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length >= 1 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    (value.stationKind === "kitchen" || value.stationKind === "cookout_kit")
  );
}

export function isRaftTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "x", "y"]) &&
    typeof value.targetId === "string" &&
    /^raft_[a-f0-9]{16}$/u.test(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y)
  );
}

export function isHorseTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "x", "y", "name"]) &&
    typeof value.targetId === "string" &&
    /^horse_[a-f0-9]{16}$/u.test(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.name === "string" &&
    value.name.length > 0 &&
    value.name.length <= 64
  );
}

/**
 * One mine ladder row, and WHICH WAY IT GOES is part of the fact.
 *
 * A floor publishes two of them and the two actions that consume them are mutually exclusive - `exit_mine` owns the
 * exit (Buildings tile 115), `enter_mine` owns the descent (tile 173) - so a row without `kind` is a row a plan cannot
 * choose from. MEASURED round f4c1fc76 (2026-12-08): 317 snapshots published both, one kind, and she pressed the exit
 * ladder with `exit_mine`; the day's `deepestMineAtLeast: 2` was unreachable for that reason alone.
 */
const MINE_ENTRANCE_KINDS: readonly string[] = Object.freeze(["entrance", "exit", "descent"]);

export function isMineEntranceTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "x", "y", "kind"]) &&
    typeof value.targetId === "string" &&
    /^mine_entrance_[a-f0-9]{16}$/u.test(value.targetId) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.kind === "string" &&
    MINE_ENTRANCE_KINDS.includes(value.kind)
  );
}

/**
 * One row of a shop counter's stock, as `shopTargets.stockPrices` publishes it: the item id, what the menu charges
 * for ONE unit of it, and whether the entry is a recipe rather than the edible item whose name it borrows.
 *
 * The pair is a row, not two parallel lists: the id is the identity and the price is its fact, and a reader that paired
 * them by position would report a price for the wrong item the first time a row moved. `price` is
 * `ItemStockInformation.Price` verbatim - the number `ShopMenu` multiplies by the quantity - so `price * quantity` is the
 * arithmetic the game performs, which is what makes a comparison against `snapshot.money` a statement about the wallet
 * rather than about the reader's guess. `isRecipe` is the engine's own `ISalable.IsRecipe` and is omitted when false;
 * a `(O)210` Hashbrowns recipe at the Saloon is a recipe, not edible Hashbrowns.
 */
function isShopStockPriceFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(value, ["qualifiedItemId", "price"], ["isRecipe"]) &&
    isQualifiedItemId(value.qualifiedItemId) &&
    isNonNegativeSafeInteger(value.price) &&
    (value.isRecipe === undefined || typeof value.isRecipe === "boolean")
  );
}

export function isShopTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(
      value,
      [
        "targetId",
        "shopId",
        "ownerName",
        "location",
        "ownerTileX",
        "ownerTileY",
        "ownerInReach",
        "stockCount",
        "stockItemIds",
      ],
      ["stockPrices", "opensAt", "closesAt", "hoursUnknown"],
    ) &&
    typeof value.targetId === "string" &&
    isOpaqueId(value.targetId) &&
    typeof value.shopId === "string" &&
    typeof value.ownerName === "string" &&
    typeof value.location === "string" &&
    typeof value.ownerTileX === "number" &&
    Number.isSafeInteger(value.ownerTileX) &&
    typeof value.ownerTileY === "number" &&
    Number.isSafeInteger(value.ownerTileY) &&
    typeof value.ownerInReach === "boolean" &&
    typeof value.stockCount === "number" &&
    Number.isSafeInteger(value.stockCount) &&
    value.stockCount >= 0 &&
    isStringArray(value.stockItemIds) &&
    (value.stockItemIds as readonly string[]).length <= 16 &&
    // The trading window, in the engine's own 24h minutes: a PAIR judged by the one rule both families share, with
    // `hoursUnknown` standing in for a declared window whose numbers the Mod could not state.
    isDeclaredWindow(value.opensAt, value.closesAt) &&
    (value.hoursUnknown === undefined ||
      (value.opensAt === undefined && isBoundedNonEmptyString(value.hoursUnknown, 64))) &&
    // Each price row is a pair, and the list covers ids the same list published: a price for an item the counter does
    // not name is a number nobody can act on, and it is the shape a stale or forged row would take.
    (value.stockPrices === undefined ||
      (Array.isArray(value.stockPrices) &&
        value.stockPrices.length <= 16 &&
        value.stockPrices.every(
          (row) => isShopStockPriceFact(row) && (value.stockItemIds as readonly string[]).includes(row.qualifiedItemId),
        )))
  );
}

/**
 * One row about a plantable seed the actor HOLDS: the count she holds, and - when a shop stocks it - where it is sold,
 * what the menu charges, whether that shop's own hours query says it is open, and where in the world that shop IS.
 *
 * The nullable keys are the three-valued answers, and they are optional at the wire because the Mod omits a null
 * member. `heldCount` absent means the published stack rows did not cover the holding slots; `shopId` absent means NO
 * shop in `Data/Shops` stocks this seed (a different answer from no row at all, which means she holds no plantable
 * seed, and from no family, which means nothing was measured); `declaredPrice` absent means the shop row names this
 * item as a query rather than literally; `hoursCondition` absent means the owner entry declares no trading window;
 * and `openNow` absent means the question could not be asked, with `openNowReason` naming why. `openNow` absent is
 * NOT `openNow: false` - one means the question could not be asked and the other means the shop is shut.
 *
 * The ADDRESS half is exactly one of three and is READ, never computed: `shopDestination` is the `shopTargets` row the
 * Mod already published for this location, `shopLocation` names the room the counter is in when it is somewhere else,
 * and `shopLocationUnknown` says why neither could be read. A row with two of them, or with none, is refused: two is a
 * counter that is both here and elsewhere, and none is a price with no shop to walk to, which is the defect this half
 * removes. The Host does not join the destination to `shopTargets` and does not turn a `shopLocation` into one.
 */
export function isSeedSupplyTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, [
      "qualifiedItemId",
      "displayName",
      "heldCount",
      "shopId",
      "shopDisplayName",
      "ownerName",
      "hoursCondition",
      "price",
      "declaredPrice",
      "currency",
      "openNow",
      "openNowReason",
      "shopDestination",
      "shopLocation",
      "shopLocationUnknown",
    ]) &&
    isQualifiedItemId(value.qualifiedItemId) &&
    isBoundedNonEmptyString(value.displayName, 128) &&
    (value.heldCount === undefined || isNonNegativeSafeInteger(value.heldCount)) &&
    (value.shopId === undefined || isBoundedNonEmptyString(value.shopId, 256)) &&
    (value.shopDisplayName === undefined ||
      (typeof value.shopDisplayName === "string" && value.shopDisplayName.length <= 256)) &&
    (value.ownerName === undefined || (typeof value.ownerName === "string" && value.ownerName.length <= 256)) &&
    (value.hoursCondition === undefined || isBoundedNonEmptyString(value.hoursCondition, 256)) &&
    (value.price === undefined || isNonNegativeSafeInteger(value.price)) &&
    (value.declaredPrice === undefined || isNonNegativeSafeInteger(value.declaredPrice)) &&
    (value.currency === undefined || isNonNegativeSafeInteger(value.currency)) &&
    (value.openNow === undefined || typeof value.openNow === "boolean") &&
    (value.openNowReason === undefined || isBoundedNonEmptyString(value.openNowReason, 64)) &&
    // The three address keys, of which EXACTLY ONE is written on every row the Mod publishes.
    (value.shopDestination === undefined || isShopDestinationFact(value.shopDestination)) &&
    (value.shopLocation === undefined || isBoundedNonEmptyString(value.shopLocation, 256)) &&
    (value.shopLocationUnknown === undefined || isBoundedNonEmptyString(value.shopLocationUnknown, 64)) &&
    [value.shopDestination, value.shopLocation, value.shopLocationUnknown].filter((member) => member !== undefined)
      .length === 1 &&
    // A shop half is all-or-nothing: a row that names a shop must also say what it charges, and a row that names no
    // shop must carry no half-answer about one. Otherwise a reader could see a price with no shop to walk to.
    (value.shopId === undefined
      ? value.price === undefined && value.currency === undefined && value.openNow === undefined
      : value.price !== undefined && value.currency !== undefined)
  );
}

/**
 * The id `shop_purchase` accepts for a shop counter, and the one spelling the `shopTargets` row it is copied from
 * publishes. The destination carries that row's own id rather than one minted for this family, so a reader can hand it
 * straight to the purchase.
 */
const SHOP_DESTINATION_TARGET_ID = /^shop_[a-f0-9]{16}$/u;

/**
 * The `shopTargets` row for the counter a supply row's shop trades at, copied into the seed family's own frame.
 *
 * Four members exactly, because a walk needs all four and a fifth would be a member the `shop_purchase` row does not
 * publish: the room, the target id in it, the tile that target stands on, and the name to show while walking. The tile
 * is the snapshot's own coordinate (`$defs.tile`), so a destination can be planned from without a second scale.
 */
function isShopDestinationFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["location", "targetId", "tile", "label"]) &&
    isBoundedNonEmptyString(value.location, 256) &&
    typeof value.targetId === "string" &&
    SHOP_DESTINATION_TARGET_ID.test(value.targetId) &&
    isRecord(value.tile) &&
    hasExactKeys(value.tile, ["x", "y"]) &&
    isTileCoordinate(value.tile.x) &&
    isTileCoordinate(value.tile.y) &&
    isBoundedNonEmptyString(value.label, 256)
  );
}

export function isFishPondTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "buildingType", "occupants", "fishType"]) &&
    typeof value.targetId === "string" &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    typeof value.x === "number" &&
    Number.isSafeInteger(value.x) &&
    typeof value.y === "number" &&
    Number.isSafeInteger(value.y) &&
    typeof value.buildingType === "string" &&
    typeof value.occupants === "number" &&
    Number.isSafeInteger(value.occupants) &&
    value.occupants >= 0 &&
    typeof value.fishType === "string"
  );
}

export function isAnimalDoorTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "buildingType", "isOpen"]) &&
    typeof value.targetId === "string" &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    typeof value.x === "number" &&
    Number.isSafeInteger(value.x) &&
    typeof value.y === "number" &&
    Number.isSafeInteger(value.y) &&
    typeof value.buildingType === "string" &&
    typeof value.isOpen === "boolean"
  );
}

export function isWearableTargetFact(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  // A missing optional member must be allowed: the Mod omits nulls on the wire.
  return hasExactKeys(record, ["targetId", "bodySlot", "occupantQualifiedItemId", "occupantDisplayName"]);
}

export function isWarpItemTargetFact(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  // A missing optional member must be allowed: the Mod omits nulls on the wire.
  return hasExactKeys(record, [
    "slot",
    "qualifiedItemId",
    "displayName",
    "stack",
    "destination",
    "destinationX",
    "destinationY",
  ]);
}

export function isPanSiteFact(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  // A missing optional member must be allowed: the Mod omits nulls on the wire.
  return hasExactKeys(record, ["x", "y"]);
}

export function isMailboxTargetFact(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  // A missing optional member must be allowed: the Mod omits nulls on the wire.
  return hasExactKeys(record, ["targetId", "location", "x", "y", "pendingCount"]);
}
/** The world-object lane's projection. Every member is always written (the Mod omits nulls,
 * which is why `kind`, `slot`, `qualifiedItemId` and `displayName` are required here), and a
 * missing or malformed array must fail closed rather than read as a transport fault. */

/** The world-object lane's projection. Every member is always written (the Mod omits nulls by
 * default, which is why `rotation` and `rotations` carry `JsonIgnoreCondition.Never` on the Mod
 * side), and a missing or malformed array must fail closed rather than read as a transport fault. */
export function isWorldObjectTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(
      value,
      ["targetId", "kind", "location", "x", "y", "slot", "qualifiedItemId", "displayName", "rotation", "rotations"],
      // The footprint, with `x`/`y` its left-top origin. Optional for the same reason the two fields above are: a Mod
      // older than the projection publishes neither, and one tile is what a bare coordinate meant.
      ["w", "h", "isChest"],
    ) &&
    typeof value.targetId === "string" &&
    isOpaqueId(value.targetId) &&
    // `placed_furniture` is a piece standing in `location.furniture` - where the room's own bed, sofa and rug live, and
    // where `place_owned_object` puts a piece down (Game1.cs:7033-7043) - never in `location.objects`, so none of the four
    // object kinds describes one. Its `slot` is -1 because no tool in this lane lifts furniture, and the piece is named
    // through `move_placed_furniture`, whose published target family IS this one. The Mod emitted this kind for a real
    // frame before this list named it, so the first snapshot carrying a room's furniture was refused
    // `invalid_snapshot:worldObjectTargets` and the bridge closed 331 ms into `round31`.
    (value.kind === "placement_candidate" ||
      value.kind === "removable_object" ||
      value.kind === "non_removable_object" ||
      value.kind === "breakable_container" ||
      value.kind === "placed_furniture" ||
      // `empty_pedestal` is a pedestal standing in `location.objects` that holds NOTHING, which is the only state
      // `place_item_on_pedestal` can address. `pedestalTargets` cannot supply it: that family is the TAKE projection and
      // carries only a pedestal that already holds an item, binding that item's identity and stack.
      value.kind === "empty_pedestal") &&
    typeof value.location === "string" &&
    typeof value.x === "number" &&
    Number.isSafeInteger(value.x) &&
    typeof value.y === "number" &&
    Number.isSafeInteger(value.y) &&
    typeof value.slot === "number" &&
    Number.isSafeInteger(value.slot) &&
    value.slot >= -1 &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    typeof value.displayName === "string" &&
    // `rotation`/`rotations` are the piece's live `currentRotation` and its own cycle length. They are
    // `null` for every kind that is not furniture, and `null` is the ONLY absence this accepts: a 0 or
    // -1 sentinel would pass `Number.isSafeInteger`, and 0 is a legal rotation, so the sentinel would
    // be silently readable as a value. A furniture row that carries no rotation is refused rather than
    // published without the fact the rotation postcondition reads.
    isCurrentRotationFact(value.rotation) &&
    isRotationCycleFact(value.rotations) &&
    (value.kind !== "placed_furniture" || (value.rotation !== null && value.rotations !== null)) &&
    (value.kind === "placed_furniture" || (value.rotation === null && value.rotations === null)) &&
    optionalExtent(value.w) &&
    optionalExtent(value.h) &&
    (value.isChest === undefined || typeof value.isChest === "boolean")
  );
}
/** `Furniture.currentRotation`: one quarter-turn of the engine's own cycle, or the explicit `null`. */
function isCurrentRotationFact(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 3);
}
/** `Furniture.rotations`: how many quarter-turns the piece's own data allows (Data/Furniture's 0, 2 or 4). */
function isRotationCycleFact(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 4);
}
/** One posted help-wanted quest the actor can name: the opaque id it was published under, the native
 * quest type, and the title a human would recognize. */

/** One posted help-wanted quest the actor can name: the opaque id it was published under, the native
 * quest type, and the title a human would recognize. */
export function isDailyQuestTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "questType", "title"]) &&
    typeof value.targetId === "string" &&
    isOpaqueId(value.targetId) &&
    typeof value.questType === "number" &&
    Number.isSafeInteger(value.questType) &&
    typeof value.title === "string"
  );
}

/** One offered special order: the opaque id it was published under, its `Data/SpecialOrders` key, its
 * board type (empty for the town board is legal), and the seed the pool generation chose for it. */

/** One offered special order: the opaque id it was published under, its `Data/SpecialOrders` key, its
 * board type (empty for the town board is legal), and the seed the pool generation chose for it. */
export function isSpecialOrderTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "questKey", "orderType", "generationSeed"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.questKey === "string" &&
    value.questKey.length > 0 &&
    typeof value.orderType === "string" &&
    typeof value.generationSeed === "number" &&
    Number.isSafeInteger(value.generationSeed)
  );
}

/** The museum's whole current reward set: the opaque id it was published under, the museum location, and
 * how many item rewards a claim would collect. */

/** The museum's whole current reward set: the opaque id it was published under, the museum location, and
 * how many item rewards a claim would collect. */
export function isMuseumRewardTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "rewardCount"]) &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    typeof value.rewardCount === "number" &&
    Number.isSafeInteger(value.rewardCount) &&
    value.rewardCount > 0
  );
}

/** One placed chest the actor can repaint: the opaque id discovery published, its location and tile, and
 * the colour it currently carries (the field the write changes, so the caller can see whether a repaint
 * would move anything). */

/** One placed chest the actor can repaint: the opaque id discovery published, its location and tile, and
 * the colour it currently carries (the field the write changes, so the caller can see whether a repaint
 * would move anything). */
export function isColorTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "location", "x", "y", "color"]) &&
    typeof value.targetId === "string" &&
    isOpaqueId(value.targetId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    typeof value.x === "number" &&
    Number.isSafeInteger(value.x) &&
    typeof value.y === "number" &&
    Number.isSafeInteger(value.y) &&
    typeof value.color === "string" &&
    value.color.length > 0
  );
}

/**
 * One pending profession milestone the companion may be asked to choose: the `(skill, level)` pair, the two
 * candidate ids in the game's own card order (`branch_a` is the left card, `branch_b` the right) with the engine's
 * own title and description, and the level-5 profession a level-10 pair continues from. `previousProfession` is
 * ABSENT when the pair does not depend on an earlier choice - the Mod's serializer omits null members - so it is
 * optional here while its VALUE, when present, is still bounded.
 */
export function isLevelUpChoiceFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, [
      "skill",
      "level",
      "previousProfession",
      "leftId",
      "leftTitle",
      "leftDescription",
      "rightId",
      "rightTitle",
      "rightDescription",
    ]) &&
    isNonNegativeSafeInteger(value.skill) &&
    value.skill <= 5 &&
    isNonNegativeSafeInteger(value.level) &&
    value.level <= 10 &&
    (value.previousProfession === undefined || isNonNegativeSafeInteger(value.previousProfession)) &&
    isNonNegativeSafeInteger(value.leftId) &&
    isBoundedNonEmptyString(value.leftTitle, 128) &&
    isBoundedNonEmptyString(value.leftDescription, 512) &&
    isNonNegativeSafeInteger(value.rightId) &&
    isBoundedNonEmptyString(value.rightTitle, 128) &&
    isBoundedNonEmptyString(value.rightDescription, 512)
  );
}

export function isLevelUpRecipeFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["skill", "level", "targetId", "displayName", "isCooking", "description"]) &&
    isNonNegativeSafeInteger(value.skill) &&
    value.skill <= 5 &&
    isNonNegativeSafeInteger(value.level) &&
    value.level >= 1 &&
    value.level <= 10 &&
    isBoundedNonEmptyString(value.targetId, 128) &&
    isBoundedNonEmptyString(value.displayName, 128) &&
    typeof value.isCooking === "boolean" &&
    (value.description === undefined || isBoundedNonEmptyString(value.description, 240))
  );
}

/** One sewing-machine target: the pair of backpack slots and the item ids they hold, the kind of act
 * (`recipe` or `dye`), the qualified id the act produces, and - for a dye target - the garment's
 * CURRENT colour and name. `garmentColour` is the fact `dye_clothing_with_item`'s postcondition
 * changes, so a target whose identity ignored it could not be verified. */

/** One sewing-machine target: the pair of backpack slots and the item ids they hold, the kind of act
 * (`recipe` or `dye`), the qualified id the act produces, and - for a dye target - the garment's
 * CURRENT colour and name. `garmentColour` is the fact `dye_clothing_with_item`'s postcondition
 * changes, so a target whose identity ignored it could not be verified. */
export function isTailoringTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    // The two garment fields are OPTIONAL: the bridge omits null members, so a craft target carries neither, and
    // `hasExactKeys` would refuse a value with fewer keys than it lists (that refusal was the live failure).
    hasOnlyKeys(value, [
      "targetId",
      "kind",
      "leftSlot",
      "rightSlot",
      "leftQualifiedItemId",
      "rightQualifiedItemId",
      "outputQualifiedItemId",
      "garmentColour",
      "garmentName",
    ]) &&
    typeof value.targetId !== "undefined" &&
    typeof value.kind !== "undefined" &&
    typeof value.leftSlot !== "undefined" &&
    typeof value.rightSlot !== "undefined" &&
    typeof value.leftQualifiedItemId !== "undefined" &&
    typeof value.rightQualifiedItemId !== "undefined" &&
    typeof value.outputQualifiedItemId !== "undefined" &&
    isOpaqueId(value.targetId) &&
    (value.kind === "recipe" || value.kind === "dye") &&
    isNonNegativeSafeInteger(value.leftSlot) &&
    isNonNegativeSafeInteger(value.rightSlot) &&
    typeof value.leftQualifiedItemId === "string" &&
    value.leftQualifiedItemId.length > 0 &&
    typeof value.rightQualifiedItemId === "string" &&
    value.rightQualifiedItemId.length > 0 &&
    typeof value.outputQualifiedItemId === "string" &&
    value.outputQualifiedItemId.length > 0 &&
    (value.garmentColour === undefined || value.garmentColour === null || typeof value.garmentColour === "string") &&
    (value.garmentName === undefined || value.garmentName === null || typeof value.garmentName === "string")
  );
}

export function isFarmBuildingTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(
      value,
      [
        "targetId",
        "kind",
        "location",
        "x",
        "y",
        "buildingType",
        "displayName",
        "buildCost",
        "buildDays",
        "buildingId",
        "daysOfConstructionLeft",
      ],
      // The footprint the structure occupies, `x`/`y` being its left-top origin: a `built` row's own
      // `Building.tilesWide`/`tilesHigh`, a `build_site` row's declared `Data/Buildings` size. Optional, and one tile when
      // absent - the reading every row carried before the field existed.
      //
      // The last three are the scene facts a `built` row carries about the structure itself: where its human door opens,
      // which of the rows in front of it its own tile data claims, and whether its ANIMAL door stands open. Every one of
      // them is absent when the engine names nothing, because the Mod's serializer omits null members.
      ["w", "h", "humanDoor", "ownTiles", "ownTilesOmitted", "animalDoorOpen"],
    ) &&
    typeof value.targetId === "string" &&
    isOpaqueId(value.targetId) &&
    (value.kind === "build_site" || value.kind === "built") &&
    typeof value.location === "string" &&
    typeof value.x === "number" &&
    Number.isSafeInteger(value.x) &&
    typeof value.y === "number" &&
    Number.isSafeInteger(value.y) &&
    typeof value.buildingType === "string" &&
    value.buildingType.length > 0 &&
    typeof value.displayName === "string" &&
    typeof value.buildCost === "number" &&
    Number.isSafeInteger(value.buildCost) &&
    value.buildCost >= 0 &&
    typeof value.buildDays === "number" &&
    Number.isSafeInteger(value.buildDays) &&
    value.buildDays >= 0 &&
    typeof value.buildingId === "string" &&
    typeof value.daysOfConstructionLeft === "number" &&
    Number.isSafeInteger(value.daysOfConstructionLeft) &&
    value.daysOfConstructionLeft >= -1 &&
    optionalExtent(value.w) &&
    optionalExtent(value.h) &&
    optionalTilePair(value.humanDoor) &&
    optionalTileList(value.ownTiles) &&
    optionalCount(value.ownTilesOmitted) &&
    // `Building.animalDoorOpen` is a boolean when the type declares an animal door, and ABSENT when it does not - a
    // `false` there would claim a closed door that cannot be opened.
    (value.animalDoorOpen === undefined || typeof value.animalDoorOpen === "boolean")
  );
}

/**
 * A `{x, y}` tile a row carries when the engine names one, or absent.
 *
 * Both members are required together: a pair with one end is a coordinate no reader can place, which is the same
 * refusal `isWarp` applies to a source tile spelled in halves.
 */
function optionalTilePair(value: unknown): boolean {
  return (
    value === undefined ||
    (isRecord(value) && hasExactKeys(value, ["x", "y"]) && isTileCoordinate(value.x) && isTileCoordinate(value.y))
  );
}

/**
 * A bounded list of `{x, y}` tiles, or absent.
 *
 * The bound is the Mod's own `OwnTileLimit` (8): a longer list means the two sides disagree about that cap, and a row
 * whose porch is silently longer than the bound prints as a structure with exactly those rows.
 */
function optionalTileList(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length >= 1 &&
      value.length <= 8 &&
      value.every(
        (tile) =>
          isRecord(tile) && hasExactKeys(tile, ["x", "y"]) && isTileCoordinate(tile.x) && isTileCoordinate(tile.y),
      ))
  );
}

/** A count a bounded list states beside itself: present only when something was left out, so never zero. */
function optionalCount(value: unknown): boolean {
  return value === undefined || (isNonNegativeSafeInteger(value) && value >= 1);
}

/** One building-declared chest. The counts are the live chest's own (`stackCount` slots, `itemCount`
 * items) and the branch is the native branch the chest's data declares; a Chest-type chest is never
 * published, so the union below is closed. */

/** One building-declared chest. The counts are the live chest's own (`stackCount` slots, `itemCount`
 * items) and the branch is the native branch the chest's data declares; a Chest-type chest is never
 * published, so the union below is closed. */
export function isBuildingChestTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    // hasOnlyKeys, not hasExactKeys: the three load-input hint fields are omitted entirely when
    // the actor holds nothing this chest accepts (the Mod's serializer omits nulls), exactly like
    // the optional members of `machineTargets`.
    hasOnlyKeys(value, [
      "targetId",
      "location",
      "x",
      "y",
      "buildingType",
      "chestId",
      "branch",
      "stackCount",
      "itemCount",
      "loadInputSlot",
      "loadInputQualifiedItemId",
      "loadInputStack",
    ]) &&
    typeof value.targetId === "string" &&
    /^building_chest_[a-f0-9]{16}$/u.test(value.targetId) &&
    isBoundedNonEmptyString(value.location, 256) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    isBoundedNonEmptyString(value.buildingType, 128) &&
    isBoundedNonEmptyString(value.chestId, 64) &&
    (value.branch === "load" || value.branch === "collect") &&
    isNonNegativeSafeInteger(value.stackCount) &&
    isNonNegativeSafeInteger(value.itemCount) &&
    (value.loadInputSlot === undefined || value.loadInputSlot === null || isToolSlot(value.loadInputSlot)) &&
    (value.loadInputQualifiedItemId === undefined ||
      value.loadInputQualifiedItemId === null ||
      isBoundedNonEmptyString(value.loadInputQualifiedItemId, 128)) &&
    (value.loadInputStack === undefined ||
      value.loadInputStack === null ||
      (Number.isSafeInteger(value.loadInputStack) && (value.loadInputStack as number) >= 1)) &&
    ((value.loadInputSlot === undefined &&
      value.loadInputQualifiedItemId === undefined &&
      value.loadInputStack === undefined) ||
      (isToolSlot(value.loadInputSlot) &&
        isBoundedNonEmptyString(value.loadInputQualifiedItemId, 128) &&
        Number.isSafeInteger(value.loadInputStack) &&
        (value.loadInputStack as number) >= 1))
  );
}

export function isObeliskTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "route", "location", "x", "y", "displayName", "destination", "forceDismount"]) &&
    typeof value.targetId === "string" &&
    isOpaqueId(value.targetId) &&
    typeof value.route === "string" &&
    typeof value.location === "string" &&
    typeof value.x === "number" &&
    Number.isSafeInteger(value.x) &&
    typeof value.y === "number" &&
    Number.isSafeInteger(value.y) &&
    typeof value.displayName === "string" &&
    typeof value.destination === "string" &&
    typeof value.forceDismount === "boolean"
  );
}

export function isMineElevatorFloorFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["targetId", "floor", "isCurrentFloor", "isMineEntrance"]) &&
    typeof value.targetId === "string" &&
    isOpaqueId(value.targetId) &&
    typeof value.floor === "number" &&
    Number.isSafeInteger(value.floor) &&
    value.floor >= 0 &&
    value.floor <= 120 &&
    typeof value.isCurrentFloor === "boolean" &&
    typeof value.isMineEntrance === "boolean"
  );
}

export function isMinecartTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "targetId",
      "networkId",
      "destinationId",
      "displayName",
      "price",
      "stationX",
      "stationY",
      "targetLocation",
      "targetTileX",
      "targetTileY",
    ]) &&
    typeof value.targetId === "string" &&
    /^minecart_[a-f0-9]{16}$/u.test(value.targetId) &&
    isBoundedNonEmptyString(value.networkId, 128) &&
    isBoundedNonEmptyString(value.destinationId, 128) &&
    isBoundedNonEmptyString(value.displayName, 128) &&
    typeof value.price === "number" &&
    Number.isSafeInteger(value.price) &&
    value.price >= 0 &&
    isTileCoordinate(value.stationX) &&
    isTileCoordinate(value.stationY) &&
    isBoundedNonEmptyString(value.targetLocation, 256) &&
    isTileCoordinate(value.targetTileX) &&
    isTileCoordinate(value.targetTileY)
  );
}

export function isInventoryItemFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["slot", "qualifiedItemId", "stack", "displayName"]) &&
    isToolSlot(value.slot) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.stack === "number" &&
    Number.isSafeInteger(value.stack) &&
    value.stack > 0 &&
    value.stack <= 999 &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

export function isFoodTargetFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["slot", "qualifiedItemId", "stack", "edibility", "isDrink", "displayName"]) &&
    isToolSlot(value.slot) &&
    typeof value.qualifiedItemId === "string" &&
    value.qualifiedItemId.length > 0 &&
    value.qualifiedItemId.length <= 128 &&
    typeof value.stack === "number" &&
    Number.isSafeInteger(value.stack) &&
    value.stack > 0 &&
    value.stack <= 999 &&
    typeof value.edibility === "number" &&
    Number.isSafeInteger(value.edibility) &&
    value.edibility >= -299 &&
    value.edibility <= 1000 &&
    typeof value.isDrink === "boolean" &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 128
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasOnlyKeys(value: Record<string, unknown>, allowedKeys: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowedKeys.includes(key));
}

export function hasExactKeys(value: Record<string, unknown>, allowedKeys: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === allowedKeys.length && keys.every((key) => allowedKeys.includes(key));
}

/**
 * The exact set, plus a named set of keys that may be present but need not be.
 *
 * A shape that grew one optional field used to force a choice between `hasExactKeys` (which refuses the new field) and
 * `keys.every(includes)` (which stops noticing any unexpected field at all). This keeps both properties: the required
 * set is exact, and the allowance is enumerated rather than implied.
 */
export function hasExactKeysOrOptional(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return (
    required.every((key) => keys.includes(key)) && keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

export function isOpaqueId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= OPAQUE_ID_MINIMUM_LENGTH &&
    value.length <= OPAQUE_ID_MAXIMUM_LENGTH &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

/**
 * A qualified item id: the engine's bracketed type prefix, then the item's own id - `(O)433`, `(O)Carrot`,
 * `(BC)Dehydrator`, `(T)WateringCan`, `(TR)FrogEgg`.
 *
 * The engine concatenates exactly those two parts (`QualifiedItemId => TypeDefinitionId + ItemId`, Item.cs:187-197).
 * The prefix is whatever `IItemDataDefinition.Identifier` a type registers (ItemRegistry.cs:22-58 publishes `(O)`,
 * `(BC)`, `(B)`, `(F)`, `(FL)`, `(H)`, `(M)`, `(P)`, `(S)`, `(T)`, `(TR)`, `(W)`, `(WP)`; mods register their own),
 * so it is named here by its SHAPE and not by a copy of that list. The body is the item's `ItemId`, documented as
 * "alphanumeric, underscore, and dot characters" (Item.cs:161-166) and NOT restricted to digits: 1.6 ships letter
 * ids such as `(O)SeedSpot`, `(O)CarrotSeeds` and `(T)WateringCan`. A digits-only body refused those rows as
 * `invalid_snapshot`, and the bridge CLOSES on that verdict (local-stardew-bridge.ts:853), so the digits were the
 * one spelling the engine never promised. What this admits that names no item compares false against the LIVE
 * qualified id the Mod resolves and comes back as a refusal - the failure this pattern can afford; the one it
 * cannot afford is refusing a row the engine really published.
 */
export function isQualifiedItemId(value: unknown): value is string {
  return typeof value === "string" && /^\([^()\s]+\)[^()\s]+$/.test(value);
}

/**
 * How many items a machine row consumes: a positive count. The engine reads the same number off the trigger rule that
 * matched (`MachineOutputTriggerRule.RequiredCount`) and refuses the load when the carried stack is smaller than it
 * (MachineDataUtility.cs:90-95), so a zero or negative count is not a smaller load - it is not a load.
 */
export function isMachineInputCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 9999;
}

/**
 * The four number domains the wire validates with a predicate, each stated ONCE beside the predicate that enforces it.
 *
 * <p>
 * They are exported because the tool schemas the model is handed must describe the same domain the validator admits, and
 * a schema that derived it by PROBING the predicate was a second authority for a number the predicate already decides -
 * and it answered with the wrong one wherever an action's own declaration is narrower or wider than the family predicate.
 * </p>
 */
export const TILE_COORDINATE_MINIMUM = 0;
export const TILE_COORDINATE_MAXIMUM = 1000;
/**
 * A warp SOURCE tile may lie one tile outside the map: walking off the west edge warps from `X = -1` (Town declares
 * `-1 53 BusStop`), which is why `travel` and `enter_exit` accept a floor a walk target does not.
 */
export const WARP_SOURCE_COORDINATE_MINIMUM = -1;
export const TOOL_SLOT_MINIMUM = 0;
export const TOOL_SLOT_MAXIMUM = 36;
export const OPAQUE_ID_MINIMUM_LENGTH = 1;
export const OPAQUE_ID_MAXIMUM_LENGTH = 128;

export function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item.length <= 128);
}

/** `ride_minecart` args are exactly {x, y, expectedTargetId} with an opaque `minecart_` selector. */

export function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
/** C# attempt counters are Int32 wire fields; the Host must not admit Int64-backed counters it cannot exchange. */

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isTileCoordinate(value: unknown): value is number {
  return (
    isFiniteNumber(value) &&
    Number.isInteger(value) &&
    value >= TILE_COORDINATE_MINIMUM &&
    value <= TILE_COORDINATE_MAXIMUM
  );
}

/**
 * Where a warp's SOURCE tile may stand: an ordinary map cell, or one tile outside it for an edge exit.
 *
 * Kept beside `isTileCoordinate` because the two ranges differ on their floor and nothing else, and an action taking a
 * warp source (`travel`, `enter_exit`) must be described by THIS one - a schema built from the walk-target range refuses
 * the one tile an edge exit has.
 */
export function isWarpSourceCoordinate(value: unknown): value is number {
  return (
    isFiniteNumber(value) &&
    Number.isInteger(value) &&
    value >= WARP_SOURCE_COORDINATE_MINIMUM &&
    value <= TILE_COORDINATE_MAXIMUM
  );
}

export function isToolSlot(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= TOOL_SLOT_MINIMUM && value <= TOOL_SLOT_MAXIMUM;
}

/**
 * An address a settlement may prove the world reading no longer describes, in the Mod's two spellings of ONE address
 * space: a row's own opaque id (`rock_source_d94198ebf7480082`), or the tile a row with no identity of its own is
 * addressed by (`62:19`, signed, no leading zero).
 *
 * <p>
 * The id half is `isOpaqueId`'s alphabet and length and the tile half is `AreaToolFootprint.Format`'s, because the
 * producing side validates exactly this union before it publishes (`BodyProgramValidation.IsEvictedAddress`, which is
 * `IsIdentifier(value) || IsTileAddress(value)`) - a frame the wire admits is one the Mod could have sent, and a value
 * outside it is a row address the reader would have to guess at. `fact-brief.ts#provedGoneTargets` states the same
 * grammar as `EVIDENCE_ADDRESS`; that copy is the one that must become an import of this declaration, so the field has
 * one spelling rather than two.
 * </p>
 */
export function isEvictedAddress(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const colon = value.indexOf(":");
  if (colon > 0 && isTileAddressHalf(value.slice(0, colon)) && isTileAddressHalf(value.slice(colon + 1))) return true;
  return isOpaqueId(value);
}

/** One coordinate of a tile address: an optional `-`, then the digits of a canonical integer (`62`, `-3`, no `007`). */
function isTileAddressHalf(value: string): boolean {
  const digits = value.startsWith("-") ? value.slice(1) : value;
  if (digits.length === 0 || digits.length > 9) return false;
  if (digits.length > 1 && digits.startsWith("0")) return false;
  return /^\d+$/u.test(digits);
}

export function isPositiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

export function isNonNegativeInt32(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647;
}

export function isReasonCode(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9_:-]{1,128}$/.test(value);
}

export function isUniqueOpaqueIdArray(value: unknown): value is readonly string[] {
  return isStringArray(value) && value.every(isOpaqueId) && new Set(value).size === value.length;
}

/**
 * Identifier-shaped list that may repeat a member.
 *
 * The action-policy frame carries the two denial lists verbatim from the player's record, and a record that names one
 * family twice would be refused by a uniqueness rule the Mod itself does not impose (its own reader collapses the list
 * into a set). Refusing here would make one of the two carriers stricter than the other for the same payload.
 */
export function isOpaqueIdList(value: unknown): value is readonly string[] {
  return isStringArray(value) && value.every(isOpaqueId);
}
