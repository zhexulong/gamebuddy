/**
 * The observation snapshot the bridge publishes, and the vocabulary of its closed values.
 *
 * <p>
 * One observation frame's shape: the body, the clock, and the target families the Mod measured. It lives here because
 * both sides speak it - the game produces it and the kernel's lookup, event pump and fact brief read it - so the schema
 * has one home instead of a kernel module reaching into the game tree for it. `SNAPSHOT_KEYS` is derived from the same
 * declaration's field list and is the population every consumer is checked against.
 * </p>
 */

import type { PLAYER_DOING_VALUES, PLAYER_STAMINA_BANDS, WITNESSED_NPC_EVENT_KINDS } from "../player-state-policy.js";
import type { StardewFacingDirection } from "../stardew-facing-directions.generated.js";
import type { ExecutionState } from "./execution-vocabulary.js";

export type ActiveExecution = Readonly<{
  executionId: string;
  requestId: string;
  action: string;
  state: ExecutionState;
  reasonCode: string;
  evidence: Readonly<Record<string, unknown>> | null;
  /** Who owns the body, when the Mod names it; present only during an in-flight execution. */
  ownerKind?: string;
  /** Whether a new command can take that owner over. */
  interruptible?: boolean;
  /**
   * The holder's PHASE, when the Mod names it: `approaching` while the actor is still walking to the target,
   * `committed` once the native call has taken over. Cancel safety is a property of this phase rather than of an
   * action id - an approach leg is held in the same KIND as `move_to_tile` and can be braked, a committed step can
   * only exit through its terminal receipt.
   */
  phase?: string;
  /** Whether this hold can still be released. Derived by the Mod from the phase, so it cannot disagree with it. */
  cancelSafe?: boolean;
}>;

/**
 * One learned recipe, under the identity `craft_item` / `cook_recipe` accept, WITH the reasons it cannot be made.
 *
 * <p>
 * The row used to be `{ targetId, displayName, ingredientsAvailable }`, and `ingredientsAvailable: false` was the whole of
 * what a companion could see about a recipe she could not make: not which ingredient was short, and not by how much. The
 * observation budget then dropped those rows entirely and kept a count (`withheldUnavailableRecipes`), so the one row that
 * says "you cannot craft this, and here is why" was the row the bound removed - measured `round87b`, a `Furnace` row absent
 * from every observation while `craft_item(Furnace)` was dispatched and refused `craft_ingredients_missing`.
 * </p>
 * <p>
 * `missingIngredients` carries one row per short ingredient, and it is ALWAYS present: `[]` means the recipe needs
 * nothing more (measured, and the same fact `ingredientsAvailable: true` states), while an absent array would mean the
 * producer never computed it. The two spellings cannot disagree - `isRecipeTargetFact` refuses a row where
 * `ingredientsAvailable` is not exactly `missingIngredients.length === 0`.
 * </p>
 */
export type RecipeTargetRow = Readonly<{
  targetId: string;
  displayName: string;
  /** `missingIngredients.length === 0`, the same boolean `craft_recipe`'s ingredient gate decides on. */
  ingredientsAvailable: boolean;
  /**
   * The ingredients this backpack is short of, one row each; empty when nothing is short.
   *
   * The identity is the engine's own ingredient key, qualified where that key names an item (`(O)388`) and left as the
   * engine's negative category number where it names a category instead (`-5`, `-777` seasonal wild seeds) - a recipe's
   * `ingredientList` keys are both kinds (`CraftingRecipe.ItemMatchesForCrafting` matches either an item's
   * `QualifiedItemId` or its `Category`, CraftingRecipe.cs:358-378), so a category row's `held` is the sum across every
   * item in that category rather than the count of one item.
   */
  missingIngredients: readonly Readonly<{
    qualifiedItemId: string;
    displayName: string;
    needed: number;
    held: number;
  }>[];
  description?: string;
}>;

export type NpcMarker = "quest" | "special_order" | "dialogue" | "none";
export type FarmerFacing = StardewFacingDirection | "not_measured";
export type FarmerDoing = (typeof PLAYER_DOING_VALUES)[number];
/**
 * The discrete exertion band of an other player's body - the only stamina fact that crosses the wire.
 *
 * <p>
 * THE CONTINUOUS VALUE IS NOT PUBLISHED. `stamina` and `maxStamina` are the local player's own facts (`self` fields on the
 * snapshot) and are `forbidden_passive` about anybody else: a companion that could read another player's exact stamina
 * would be reading something no session shared. What a companion can act on is the band - `low` before the engine's own
 * `exhausted` flag, `exhausted` after it - so that is what the Mod discretises and publishes.
 * </p>
 */
export type OtherFarmerStaminaBand = (typeof PLAYER_STAMINA_BANDS)[number];
/**
 * One social moment another player was SEEN to have: a gift handed to a villager, or a first conversation today.
 *
 * <p>
 * AN INCREMENT, NOT A STATE. `giftsToday`/`talkedToToday` are counters, and publishing the counter would report the same
gift on every frame it stayed at one. The Mod publishes the increment on the frame it happens and nothing afterwards, so
 * `witnessedNpcEvents` is empty on every quiet frame - which is what makes it an edge rather than a per-turn fact.
 * </p>
 */
export type WitnessedNpcEventKind = (typeof WITNESSED_NPC_EVENT_KINDS)[number];
export type Snapshot = Readonly<{
  revision: number;
  location: string;
  /**
   * The engine's own display name for `location` in the running game's language (`GameLocation.GetDisplayName` read from
   * `Data/Locations`). Absent on older frames and on a map the game declares no name for; a present word is the one the
   * world-state line prints instead of the Host's closed fallback table.
   */
  locationDisplayName?: string | null;
  /**
   * The canonical map identity (`GameLocation.NameOrUniqueName`), matching `otherFarmers[].location` identically on
   * vanilla and instanced maps. Unlike `locationDisplayName`, this is the machine key for same-map comparison, never a
   * player-facing label; absent when no world is ready.
   */
  locationId?: string | null;
  tile: Readonly<{ x: number; y: number }>;
  /**
   * THE WINDOW THIS OBSERVATION LOOKED THROUGH, in tiles, as the Mod that produced it enforces it.
   *
   * Every row family is Chebyshev-bounded to this radius around the actor, so a tile INSIDE it that carries no row was
   * read and holds nothing, while a tile outside it was never looked at. The Host used to keep its own copy of the number
   * (`TARGET_DISCOVERY_RADIUS_TILES`), which nothing tied to the Mod's: `paired-verify-48` answered "60 tiles measured,
   * empty" about a strip that held weeds, a twig and a tree, because a stale 6 said the window had covered it.
   *
   * Required, not optional: an observation is the only thing that can know its own window, so a snapshot without it is a
   * frame this Host does not support (`validateSnapshot` refuses it) rather than one it fills in.
   */
  discoveryRadius: number;
  stamina: number;
  /** The actor's own maximum stamina when the Mod publishes it; absent when not measured. */
  maxStamina?: number | null;
  /**
   * The actor's wallet (`Farmer.Money`), the denomination every published price is stated in.
   *
   * Measured `round87b` (2026-11-21): `shop_purchase({expectedQualifiedItemId: "(O)378", quantity: 15})` was dispatched
   * at 75g a unit with 35g in hand, and the only answer the run got was the game's own
   * `insufficient_money ... price=75; available=35; short=40` refusal - there was no balance on the wire for any layer
   * to compare a price with. Absent means NOT MEASURED (no world was ready), never zero and never "she can afford it":
   * `compilePlanScript`'s affordability refusal only fires when this AND the counter's unit price are both published.
   */
  money?: number | null;
  health: number;
  /** The actor's own maximum health when the Mod publishes it; absent when not measured. */
  maxHealth?: number | null;
  actionable: boolean;
  /**
   * Whether the LOCATION half of the night's own eligibility admits where the actor stands.
   *
   * `SleepAndAdvanceDayLifecycle.HomeOf` is the executor's one declaration of it: the same test `TryEnterEligibility`
   * refuses `not_home` from, and the same one `WalkToBed` asks for the bed spot. The projection's Sleep line states
   * where the day can end from this field, because the rule cannot be read off `location` on this side: the executor
   * admits the FarmHouse TYPE (which the Farmhand's Cabin also is), while `location` is the map's own name.
   *
   * Only the location half: a paused clock, an open menu, a running event, a pass-out and the co-op minimum are
   * separate and transient, so `true` does not promise `sleep` succeeds now. Absent when no world is ready; older Mod
   * snapshots omit it.
   */
  sleepAdmitsHere?: boolean | null;
  /**
   * Whether the engine admits fishing in the current location (`location.canFishHere()`).
   *
   * `DiscoverWaterTargets` returns `[]` when this is `false`, so without it Standard Farm ponds appear as an
   * empty local search rather than a map that does not admit fishing. Absent when no world is ready.
   */
  fishingAdmitsHere?: boolean | null;
  capabilities: readonly string[];
  catalogRevision: number;
  enabledActionIds: readonly string[];
  /**
   * The engine's pending level-ups, as `skill@level` (0 Farming … 5 Luck) - what the next night boundary will ask the
   * companion to decide. Published 2026-10-19 because the harness was learning this pair by PARSING THE REFUSAL receipt
   * of `dismiss_modal`: the pair is a product fact, not a failure to be reverse-engineered. Older Mod snapshots may omit
   * the field, and an empty array means "nothing pending".
   */
  pendingLevelUps?: readonly string[];
  /**
   * The pending profession MILESTONES (levels 5 and 10) the next night boundary will offer, each with the two
   * candidates the engine's own rule puts on the left and right cards, carrying the engine's own title and
   * description, and the level-5 profession a level-10 pair continues from. Published because a profession branch
   * is a permanent, synced save write: the companion has to SEE the options before `respond_level_up` writes one,
   * and `branch_a` addresses `leftId` while `branch_b` addresses `rightId`. Older Mod snapshots may omit the field.
   */
  pendingLevelUpChoices?: readonly Readonly<{
    skill: number;
    level: number;
    previousProfession?: number;
    leftId: number;
    leftTitle: string;
    leftDescription: string;
    rightId: number;
    rightTitle: string;
    rightDescription: string;
  }>[];
  /** Recipes unlocked by pending skill level-ups (`pendingLevelUps`), carrying display names and native item descriptions. */
  pendingLevelUpRecipes?: readonly Readonly<{
    skill: number;
    level: number;
    targetId: string;
    displayName: string;
    isCooking: boolean;
    description?: string;
  }>[];
  /**
   * The actor's own profession ids. A fresh read of this set is how a caller sees that a milestone branch landed on
   * the chosen id and NOT on the other card. Older Mod snapshots may omit the field.
   */
  professions?: readonly number[];
  /** Older Mod snapshots may omit fields added after the initial bridge contract. */
  currentTool?: string | null;
  /**
   * The farmer's active tool slot (`Farmer.CurrentToolIndex`). The tool-family actions take a `slot` that must EQUAL
   * this index and hold the exact tool, so the slot cannot be judged statically: it is published here instead.
   */
  currentToolSlot?: number | null;
  /**
   * The qualified item id occupying `currentToolSlot`, whatever its kind, or null when that slot is empty.
   *
   * The held-slot actions (`dress_mannequin`, `set_sign_display`, `deposit_silo_hay`, `clear_cask`) refuse unless the
   * named slot holds the exact item AND is the held one (`CurrentToolIndex == slot`), so `currentToolSlot` alone says
   * where the hand is without saying what is in it. Read together, a present occupant beside an absent `currentTool`
   * reads as "holding something that is not a tool" rather than as an equip that silently did nothing.
   */
  currentToolSlotItem?: string | null;
  inventorySlots?: number;
  /**
   * The persistent native exhaustion flag. While set, Farmer's day-update
   * restores only half of MaxStamina the next morning, so this is the agent's
   * own accrued consequence, not a transient read. Required on every Mod snapshot:
   * while it was optional an absent field was indistinguishable from a real false,
   * so the projection reported "not exhausted" to the Agent for a Mod that simply
   * did not send it. The world-not-ready snapshot sends false.
   */
  exhausted: boolean;
  /** The World Model’s disposition for this snapshot’s tick: which of idle / modal / event / pass_out /
   * transient holds the body. `actorDispositionDetail` names the modal class or transient kind when the kind
   * carries one. Published so a planner can see WHAT is holding the actor, not only that it is held. */
  actorDispositionKind?: string;
  actorDispositionDetail?: string | null;
  actorDispositionActionOwned?: boolean;
  activeExecution?: ActiveExecution | null;
  /** Exact current Mod BCP-47 presentation locale; required on every Mod snapshot. */
  presentationLocale: string;
  /**
   * Macro time context, read straight from the game clock and calendar.
   *
   * Native behaviour is time-driven: a Pet sleeps from 20:00, villagers follow
   * schedules, shops open and close, crops advance. The snapshot previously
   * published no time at all, so the companion could not reason about any of it
   * -- including that the animal it was trying to reach was about to settle for
   * the night. These are the same values the native code reads, published
   * without interpretation: no derived phase such as "morning", no advice about
   * what the hour implies. Zero when the world is not ready.
   */
  timeOfDay: number;
  dayOfMonth: number;
  seasonIndex: number;
  year: number;
  /**
   * Native weather flags projected to one stable token ("sunny" | "rain" |
   * "snow" | "lightning" | "debris" | "unknown"). Same macro-context rule as
   * the date fields: plain reads of Game1 state, no interpretation.
   */
  weather: string;
  /** Live native warp targets; older Mod snapshots may omit this field. */
  warps?: readonly Readonly<{
    sourceX: number;
    sourceY: number;
    targetLocation: string;
    targetX: number;
    targetY: number;
    /**
     * Whether this exit's target location passes the engine's own accessibility gate
     * (`Game1.isLocationAccessible`). The Mod omits a null member, so ABSENT means the leg
     * was not measured and must never be read as `false`.
     */
    accessible?: boolean | null;
  }>[];
  /** Current live native door/entrance targets. */
  doorTargets?: readonly Readonly<{
    sourceX: number;
    sourceY: number;
    targetLocation: string;
    targetX: number;
    targetY: number;
    /**
     * The trading window the MAP declares for this doorway, in the engine's own 24h minutes
     * (`LockedDoorWarp <x> <y> <location> <openTime> <closeTime>` - GameLocation.cs:9537-9544, and the two numbers
     * `lockedDoorWarp` quotes back as `LockedDoor_OpenRange`, :10362-10368).
     *
     * <p>
     * Measured round96: a companion walked to Pierre's door at 08:00 twice, and the only place the 9:00~21:00 sign
     * existed was inside the `door_gate_refused` receipt. The hour belongs where the door is named, before the walk.
     * Both are ABSENT together for a doorway that declares no hours at all - a plain `Warp` has none, and no field is
     * the honest answer for it.
     * </p>
     */
    opensAt?: number;
    closesAt?: number;
    /**
     * Why a DECLARED window could not be stated (`declared_window_unreadable`). Present only when the tile is the
     * engine's timed-door family and its numbers could not be read: the hour is then MISSING, which is a different
     * answer from "this doorway has no schedule" and from a number nobody measured. A guessed hour is worse than none.
     */
    hoursUnknown?: string;
    /**
     * The readable name of where this door leads, when the identity it is addressed by is not one a reader can use: a
     * standing building's own `Data/Buildings` name (`Cabin`, `Barn`, `Greenhouse` - the value `farmBuildingTargets`
     * publishes for that same building) or the destination location's display name.
     *
     * <p>
     * ABSENT when the identity is already a name (`Farm`, `Town`) or when no readable one could be read - never a second
     * spelling of the identity, and never a GUID. Measured `multiplayer-loop-460e2549` frame 562: a cabin's doorway
     * published `targetLocation: "FarmHouse9efb61e8-…"`, which is the interior name `Building.createIndoors` mints
     * (Building.cs:1916) and says nothing a plan can use.
     * </p>
     */
    displayName?: string;
    /**
     * The kind of building this door belongs to (`Building.buildingType`, the key of its `Data/Buildings` row). Present
     * only when the doorway IS a standing building's human door, because a doorway drawn on a map belongs to no building.
     */
    buildingType?: string;
    /**
     * Whether the door itself opens right now, from the gate its own owner declares: a building still being built, a
     * greenhouse whose pantry is not restored, or a doorway whose declared window the clock has not reached.
     *
     * <p>
     * ABSENT means NOT MEASURED - a gate this row cannot read (the engine's own `ccDoorUnlock`, Caroline-hearts and
     * locker arms, and the festival and friendship clauses of a window that admits the clock) - and must never be read as
     * `false`. The difference matters: a door we know is locked is a plan's reason to wait, and a door nobody checked is
     * a reason to go and look.
     * </p>
     */
    enterable?: boolean | null;
    /** Why the door does not open, in one token, present exactly when `enterable` is `false`. */
    notEnterableReason?: string;
  }>[];
  /**
   * The map's OWN fixed interaction points, WHOLE MAP and without entities: a mine level's ladder tiles,
   * a shop counter, a television.
   *
   * <p>
   * Every other family on this type is either an entity within the Mod's six-tile discovery radius or a
   * table the engine keeps for itself (`warps`, `doorTargets`). A mine level's ladder-up is a
   * Buildings-layer TILE INDEX, so it is in neither, and no radius ever reaches it from anywhere - which
   * is why a companion in a mine could name no way out. `kind` is the closed vocabulary the wire schema
   * declares; `actionWord` is the engine's own first word at that tile and is null where it carries none.
   * Older Mod snapshots may omit the field.
   * </p>
   */
  fixedInteractionPoints?: readonly Readonly<{
    x: number;
    y: number;
    kind: string;
    actionWord: string | null;
  }>[];
  /**
   * The fixed interaction points the Mod's cap left out of `fixedInteractionPoints`, so a truncated list
   * says so instead of reading as the whole map. Absent on a Mod older than the field; null when the
   * family itself was not measured.
   */
  fixedInteractionPointsOmitted?: number | null;
  /**
   * The actor's own neighbourhood soil, in both states a soil action acts on: `hoeDirt` true for a tile that
   * already carries a HoeDirt (the `plant_seed`/`fertilize_tile`/`water_crop` target, and the record of work the
   * actor has already done), false for ground the Hoe would still admit. Radius-bounded and nearest-first.
   *
   * `blockX`/`blockY`/`blockW`/`blockH` are the connected strip the tile belongs to - every tile reachable by a
   * cardinal step over the same population, measured over the whole map. They are what makes "3 wide and 20 long" a
   * thing the caller can read instead of arithmetic it has to invent from a 13x13 window.
   *
   * `surface` is what the ground under the tile IS, and it is the fact this family could not state: the greenhouse's
   * stone doorstep read `hoeDirt: true` exactly as a field tile does. `surfaceOwner` names the building whose own tile
   * data answered (`Greenhouse`) when a building rather than the map did.
   */
  soilTiles?: readonly Readonly<{
    x: number;
    y: number;
    hoeDirt?: boolean;
    /** `stone`, `wood`, `grass`, `dirt`, `path` (a laid Flooring), `soil` (no surface word on the map), or `not_measured:<x>,<y>:<why>`. */
    surface?: string;
    surfaceOwner?: string | null;
    blockX: number;
    blockY: number;
    blockW: number;
    blockH: number;
  }>[];
  /**
   * The soil tiles the Mod's cap left out of `soilTiles`, so a neighbourhood larger than the bound says so
   * instead of reading as a complete patch. Absent on a Mod older than the field; null when the family itself
   * was not measured (`till_soil` not advertised).
   */
  soilTilesOmitted?: number | null;
  /**
   * The fishable tiles this map has but no body can stand beside and reach, so `waterTargets` is empty while
   * `fishingAdmitsHere` is true. Null when `fish_here` was not advertised.
   *
   * <p>
   * The two are different questions and the snapshot used to answer only the first: measured day 2 of
   * `.tmp/loop-1209-161905`, `fishingAdmitsHere: true` with `waterTargets: []` on the Farm - the map admits a rod, every
   * tile that admits one had no standable approach, and nothing said which of those two it was.
   * </p>
   */
  waterTargetsOmitted?: number | null;
  /**
   * The farm buildings the Mod's cap left out of `farmBuildingTargets`, so a farm with more buildings than the bound
   * says so instead of reading as exactly the bound. Null when the family itself was not measured
   * (`build_farm_building` not advertised).
   */
  farmBuildingTargetsOmitted?: number | null;
  /**
   * What discovery WITHHELD, and why - the sibling of the truncation counts above.
   *
   * <p>
   * `soilTilesOmitted` states "the cap took rows"; this states "the filter took rows, and here is the reason". A
   * family that filters its subjects and says nothing about the filter answers two different questions with one empty
   * list: "there is a tree on this tile but you cannot chop it" and "there is no tree here". The companion then plans
   * against an empty world - measured as a gate whose farm held only weeds scoring 100%.
   * </p>
   *
   * <p>
   * `family` is the WIRE FIELD NAME of the list the row explains (`treeChopSourceTargets`, `petTargets`, ...), so one
   * array still attributes every row to its family; `reason` is a member of the closed vocabulary below; `count` is at
   * least 1 and is a COUNT, never an identity - the subject the filter removed is by definition not addressable.
   * ABSENT means no exclusion-reporting family was measured this snapshot; an empty array means one was measured and
   * nothing was withheld. The two are different answers, exactly as `soilTiles` null differs from `soilTiles: []`.
   * </p>
   */
  discoveryExclusions?: readonly Readonly<{ family: string; reason: string; count: number }>[];
  /**
   * The distinct (family, reason) rows the Mod's cap left out of `discoveryExclusions`, so a truncated register says
   * so instead of reading as complete. Absent on a Mod older than the field; null when the family itself was not
   * measured.
   */
  discoveryExclusionsOmitted?: number | null;
  /**
   * Current Farmhand inventory Tool slots: the slot, its bounded label, the tool's upgrade level and the category word
   * a `tool:<category>` claim uses. `category` is absent on a Mod older than that projection.
   */
  toolSlots?: readonly Readonly<{
    slot: number;
    label: string;
    upgradeLevel?: number;
    category?: string;
    chargeCeiling?: number;
    reaching?: boolean;
  }>[];
  /**
   * Every loose thing `pickup_item` can take in reach: the forageable objects standing on the map's tiles first, then the
   * ground drop chunks.
   *
   * EACH ROW'S `kind` NAMES THE NATIVE SEAM, which is why one family carries both: `forage` is `Game1.tryToCheckAt`'s own
   * forage branch (the object leaves `location.objects` inside the call) and `item` is the engine's ground-chunk magnet
   * (`Debris.updateChunks` delivers it once the body is inside its reach). The two are one act to the player - a daffodil
   * on the grass and a chunk of copper are both "pick it up" - so the split used to be two families and two action ids, and
   * the caller had to answer a question only the row can.
   */
  itemTargets?: readonly Readonly<{
    targetId: string;
    x: number;
    y: number;
    /** Which native seam answers a `pickup_item` naming this row: `forage` (the object layer) or `item` (ground debris). */
    kind: "forage" | "item";
    qualifiedItemId: string;
    displayName: string;
    stack: number;
  }>[];
  /** Exact live Watering Can facts for a bounded refill request. */
  wateringCanFacts?: readonly Readonly<{
    slot: number;
    qualifiedItemId: string;
    displayName: string;
    label: string;
    water: number;
    max: number;
  }>[];
  /** Adjacent legal native Watering Can refill sources. */
  refillWateringCanTargets?: readonly Readonly<{ targetId: string; x: number; y: number }>[];
  /**
   * The tiles the ENGINE says a rod may be cast at in this location (`canFishHere` + `isTileFishable`), nearest first
   * and capped at 32. The address `fish_here` takes as `expectedTargetId`, recomputed by the Mod from the same location
   * identity and tile. A row promises no particular fish: which fish swims here is decided inside the engine at the bite.
   */
  waterTargets?: readonly Readonly<{ targetId: string; x: number; y: number }>[];
  /**
   * Every crop tile inside the Mod's window, one row per `HoeDirt`+`Crop` entity whatever state it is in: the row says
   * whether the tile is watered, whether it is ripe, whether it is dead, and which action the engine's harvest path
   * allows (`water_crop` / `harvest_crop` both read this one family), plus the `Data/Crops` facts that
   * decide what to do with the tile: the row can be joined to a `look_up` answer by `cropId` instead of costing a second
   * question. Measured 2026-11-09: `look_up({table:"Crops"})` was never asked across a day of runs, so a trellis
   * crop's blocking column was in no working set at all.
   */
  cropTargets?: readonly Readonly<{
    targetId: string;
    x: number;
    y: number;
    cropId: string;
    displayName: string;
    watered?: boolean;
    harvestable?: boolean;
    /** The sum of `CropData.DaysInPhase`, the same derivation the `Crops` data answer publishes. Absent with `cropFactsUnknown` for a crop whose data row the engine cannot resolve. */
    daysToHarvest?: number;
    /** `CropData.RegrowDays`; zero is a single-harvest crop. */
    regrowDays?: number;
    /** The engine's harvest-method word (`grab`/`scythe`): it decides whether `harvest_crop` answers this crop with the hand pick or with the scythe. */
    harvestMethod?: string;
    /** `CropData.IsRaised`: a trellis crop, planted on a tile that stops being walkable. */
    isRaised?: boolean;
    /** `CropData.Seasons`, as the engine's season keys (`spring`...`winter`). */
    seasons?: readonly string[];
    /**
     * `Crop.fullyGrown`: this plant has finished its phases. Deliberately NOT the same question as `harvestable`
     * (`HoeDirt.readyForHarvest()`): a crop just picked and regrowing is `fullyGrown` and not yet harvestable.
     */
    fullyGrown?: boolean;
    /**
     * Whether a farmer cannot walk onto this tile at the moment of publication - `GameLocation.isCollidingPosition`
     * over the tile's own 62x62 box, the admission test `PathFindController.cs:222` makes. Not
     * `GameLocation.isTilePassable`, which reads only the map's Back/Buildings layers and reports a trellis crop as
     * open ground. A reading of one instant: a plan made later re-observes rather than reusing it.
     */
    tileBlockedNow?: boolean;
    /** `crop_data_missing` when the engine has no `Data/Crops` row for this crop, which is why the five data facts above are absent. */
    cropFactsUnknown?: string;
    /** The same `surface` a `soilTiles` row carries: what the ground under this HoeDirt is, on the same terms (a ground word, or `not_measured:<x>,<y>:<why>`). */
    surface?: string;
    surfaceOwner?: string | null;
    /** The item `harvest_crop` would put in the pack, or `(O)0` on a dead crop, which drops nothing. */
    qualifiedHarvestItemId?: string;
    /** `Crop.RegrowsAfterHarvest()`: the plant survives being picked. */
    regrowsAfterHarvest?: boolean;
    /** `HoeDirt.readyForHarvest()`: it can be picked this instant. `harvest_crop` refuses an unready crop. */
    readyForHarvest?: boolean;
    /** `Crop.forageCrop`: `harvest_crop` refuses it while it is alive (the forage path is `pickup_forage`); it clears the tile once dead. */
    forageCrop?: boolean;
    /** `Crop.dead`: only `harvest_crop` can clear the tile and it drops nothing. */
    dead?: boolean;
  }>[];
  /** The current location's completed, unwatered native Pet Bowl (water_pet_bowl). */
  petBowlTargets?: readonly Readonly<{ targetId: string; x: number; y: number }>[];
  /** The current Slime Hutch's unwatered trough tiles (water_slime_hutch_trough). */
  slimeHutchTroughTargets?: readonly Readonly<{ targetId: string; x: number; y: number }>[];
  /** Current location's live, in-bloom berry bushes available to native shake. */
  bushTargets?: readonly Readonly<{ targetId: string; location: string; x: number; y: number }>[];
  fruitTreeTargets?: readonly Readonly<{ targetId: string; location: string; x: number; y: number }>[];
  pedestalTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    qualifiedItemId: string;
    stack: number;
  }>[];
  fenceGateTargets?: readonly Readonly<{ targetId: string; location: string; x: number; y: number; isOpen: boolean }>[];
  /**
   * Nearby empty HoeDirt targets paired with a live inventory seed slot: ONE ROW PER HELD SEED STACK, so a tile two
   * held seed kinds could sow is two rows (the Mod budgets a window per stack so neither kind is invisible).
   */
  seedTargets?: readonly Readonly<{
    targetId: string;
    slot: number;
    x: number;
    y: number;
    qualifiedItemId: string;
    displayName: string;
    canPlantThisSeedHere?: boolean;
    crop?: boolean;
    /** The same `surface` a `soilTiles` row carries for this tile: what a planting decision is a decision about. */
    surface?: string;
    surfaceOwner?: string | null;
  }>[];
  /** Nearby ground HoeDirt targets paired with a live fertilizer slot. */
  fertilizerTargets?: readonly Readonly<{
    targetId: string;
    slot: number;
    x: number;
    y: number;
    qualifiedItemId: string;
    displayName: string;
    canApplyFertilizer?: boolean;
    /** What the ground this fertilizer would go into is: a paved tile is not ground the map made tillable. */
    surface?: string;
    surfaceOwner?: string | null;
  }>[];
  /** Fresh empty Farm tiles paired with one qualified (O)322 inventory slot. */
  woodFenceTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    slot: number;
    x: number;
    y: number;
    qualifiedItemId: "(O)322";
    displayName: string;
  }>[];
  /** Same-location native non-gate Fence result published only after placement. */
  woodFenceResultTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    slot: number;
    x: number;
    y: number;
    qualifiedItemId: "(O)322";
    displayName: string;
    isFence: true;
    isGate: false;
    health: number;
    maxHealth: number;
  }>[];
  /** Fresh valid Farm water tiles paired with one qualified (O)710 inventory slot: where a pot may be PLACED. */
  crabPotPlacementTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    slot: number;
    x: number;
    y: number;
    qualifiedItemId: "(O)710";
    displayName: string;
  }>[];
  /** Same-location native Crab Pot result published only after placement. */
  crabPotResultTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    slot: number;
    x: number;
    y: number;
    qualifiedItemId: "(O)710";
    displayName: string;
    /** Decimal-string because Stardew multiplayer IDs may exceed JSON safe-integer range. */
    ownerId: string;
    offsetX: number;
    offsetY: number;
    overlayTiles: readonly { x: number; y: number; count: number }[];
  }>[];
  /**
   * One row per current-player-owned (O)710 Crab Pot, whatever state it is in: `collect_crab_pot_output` reads
   * `readyToCollect`, `bait_crab_pot` reads `needsBait`, and a pot that is soaking is stated by both being false.
   */
  crabPotTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    qualifiedItemId: "(O)710";
    displayName: string;
    /** Decimal-string because Stardew multiplayer IDs may exceed JSON safe-integer range. */
    ownerId: string;
    readyToCollect: boolean;
    outputQualifiedItemId?: string;
    outputStack?: number;
    needsBait: boolean;
  }>[];
  /** Same-pot native bait result published only after a successful (O)685 attachment. */
  baitCrabPotResultTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    slot: number;
    x: number;
    y: number;
    qualifiedItemId: "(O)710";
    displayName: string;
    baitQualifiedItemId: "(O)685";
    /** Decimal-string because Stardew multiplayer IDs may exceed JSON safe-integer range. */
    ownerId: string;
    baitStack: number;
  }>[];
  /** Nearby native ResourceClump targets paired with a usable tool slot. `w`/`h` are the clump's own
   * `ResourceClump.width`/`height` - the tiles it spans - with `x`/`y` as the LEFT-TOP origin. They are
   * omitted by a Mod older than the projection and then mean one tile, which is what an entity published
   * as a bare coordinate always meant. */
  debrisTargets?: readonly Readonly<{
    targetId: string;
    slot: number;
    x: number;
    y: number;
    parentSheetIndex: number;
    toolKind: string;
    requiredUpgradeLevel: number;
    health: number;
    w?: number;
    h?: number;
  }>[];
  /**
   * Nearby ordinary breakable stone sources for the bounded native Pickaxe path. `health` is the rock's remaining
   * durability, which one swing lowers by `Math.Max(1, upgradeLevel + 1) + additionalPower` (Pickaxe.cs:139-140) -
   * so most of these need more than one swing, and that is what the figure is for.
   */
  rockSourceTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    qualifiedItemId: string;
    displayName: string;
    health: number;
  }>[];
  /** Adjacent live empty ground HoeDirt targets for one Basic Pickaxe clear. */
  /**
   * Every TILLED tile nearby, one row per tile whatever stands on it: whether it is watered, what crop occupies it and
   * which fertilizer it carries. clear_hoedirt and water_crop both address the tile itself, so they read this family;
   * the plant's growth and harvest facts stay on cropTargets.
   */
  hoeDirtTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    /** HoeDirt.isWatered(): water_crop refuses a tile that answers true. */
    watered: boolean;
    /** HoeDirt.crop is not null: something stands here, which decides whether plant_seed or clear_hoedirt may use the tile. */
    crop: boolean;
    /** The occupant id, present exactly when crop is true. */
    cropId?: string;
    /** HoeDirt.fertilizer: present when the tile already carries one, which ertilize_tile refuses. */
    fertilizerId?: string;
    /** Which ground the tile stands on, on the same terms as a soilTiles row. */
    surface?: string;
    surfaceOwner?: string | null;
  }>[];
  /**
   * Adjacent intact diggable artifact spots for one native Basic Hoe use. The id
   * stays an opaque bounded token: `(O)590` and `(O)SeedSpot` reach the identical
   * `t is Hoe` branch (`Object.cs:1310`) and every spawn site picks between them
   * (`GameLocation.cs:15233`, `Mountain.cs:272`), so the native predicate is the
   * authority rather than any one id.
   */
  artifactSpotTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    qualifiedItemId: string;
    displayName: string;
  }>[];
  /** Same-location plain ground HoeDirt created by dig_artifact_spot, published only after that action. */
  artifactSpotResultTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    crop: false;
    ground: true;
    /** Which ground the Hoe turned over, on the same terms as a `soilTiles` row. */
    surface?: string;
    surfaceOwner?: string | null;
  }>[];
  /** Global Farm source count, published only while dig_artifact_spot is capable. */
  artifactSpotFarmSourceCount?: number | null;
  /** Mature untapped non-stump trees still standing (`health > 0`), with the durability left; `moss` is a reading, not a disposition. */
  treeChopSourceTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    treeType: string;
    growthStage: number;
    /** Durability remaining out of a mature tree's 10. An axe swing removes 1, so this is 10 on a fresh tree. */
    health: number;
    /** Whether the tree has been felled to a stump: `chop_tree` reads it to decide which of the row's two phases it owes. */
    stump: boolean;
    moss: boolean;
    tapped: boolean;
    /** Engine state `shake_tree` branches on: seed still to drop. */
    hasSeed: boolean;
    /** Engine state `shake_tree` branches on: a tree already shaken today drops nothing more. */
    shakenToday: boolean;
  }>[];
  /** Same-location native stump results after a terminal chop-tree-source strike. */
  treeChopResultTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    treeType: string;
    health: number;
    stump: true;
    moss: boolean;
    tapped: boolean;
  }>[];
  /** Nearby open plantable tiles paired with an owned wild-tree sapling slot (plant_sapling). */
  treeSaplingTargets?: readonly Readonly<{
    targetId: string;
    slot: number;
    x: number;
    y: number;
    qualifiedItemId: string;
    displayName: string;
  }>[];
  /** Nearby Weed objects cuttable by an equipped scythe (cut_weeds). `isWeeds` is `Object.IsWeeds()`. */
  weedTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    health: number;
    isWeeds?: boolean;
  }>[];
  /** Nearby Grass tufts (TerrainFeature) cuttable by an equipped scythe (cut_grass); grassType 1/7 drops Hay into a silo, 6 drops rare items. */
  grassTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    grassType: number;
    numberOfWeeds: number;
  }>[];
  /** Nearby live Casks available to clear_cask. */
  caskTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    hasHeldObject: boolean;
    heldQualifiedItemId: string | null;
  }>[];
  mannequinTargets?: readonly Readonly<{ targetId: string; location: string; x: number; y: number }>[];
  signTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    hasDisplayItem: boolean;
    displayQualifiedItemId: string | null;
    signText?: string;
  }>[];
  siloTargets?: readonly Readonly<{ targetId: string; location: string; x: number; y: number; hay: number }>[];
  lanternSlots?: readonly Readonly<{ slot: number; isOn: boolean; fuelLeft: number }>[];
  /**
   * Nearby native machines. An idle machine whose own `Data/Machines` rows accept a carried stack publishes that stack
   * (`loadInputSlot`/`loadInputQualifiedItemId`/`loadInputStack`), and a machine the game itself marked ready to harvest
   * publishes `collectOutputReady`. Both are the machine's own facts, not a table kept here.
   */
  machineTargets?: readonly Readonly<{
    targetId: string;
    x: number;
    y: number;
    qualifiedItemId: string;
    displayName: string;
    readyForHarvest: boolean;
    minutesUntilReady: number;
    heldObjectQualifiedItemId?: string | null;
    lastInputQualifiedItemId?: string | null;
    loadInputSlot?: number | null;
    loadInputQualifiedItemId?: string | null;
    loadInputStack?: number | null;
    collectOutputReady?: boolean | null;
    machineData?: boolean;
    /**
     * What this machine's own `Data/Machines` rows declare it takes, published so a caller does not have to guess: a
     * furnace says five copper ore, not coffee beans. Empty `inputs` means the machine declares no load input; `null`
     * means its data could not answer, which is a different fact from "takes nothing"; `omitted` counts what the cap
     * withheld. The live load hint (`loadInputSlot`/`loadInputQualifiedItemId`) stays the machine's own probe of the
     * carried stack, so the declaration and the current affordance are two answers to two questions.
     */
    accepts?: Readonly<{ inputs: readonly string[]; omitted: number }> | null;
  }>[];
  /** Nearby live NPCs with an existing Farmhand friendship record; inspection is read-only. */
  npcRelationshipTargets?: readonly Readonly<{
    targetId: string;
    x: number;
    y: number;
    npcName: string;
    friendshipPoints: number;
    friendshipStatus: string;
    talkedToToday: boolean;
    giftsToday: number;
    giftsThisWeek: number;
    /** What the world shows over this villager: a quest naming them, a live special order they requested, a
     * temporary message the engine holds for them, or `none` (measured - never silence). */
    marker: NpcMarker;
    /** `NPC.isSleeping`: a conversation does not open with a sleeping villager, so this is the fact that stops a
     * `talk_to_npc` walk that would be refused on arrival. */
    isSleeping: boolean;
  }>[];
  /**
   * Where every instantiated villager currently is, across the loaded world.
   * The per-location target arrays only describe the current map, so this is the
   * only fact that tells the Agent a villager is elsewhere instead of making it
   * search map by map.
   */
  villagerWhereabouts?: readonly Readonly<{
    /**
     * The villager's address: `BuildNpcRelationshipTargetId(location, npcName)`, the identical id `npcRelationshipTargets`
     * publishes and `talk_to_npc` re-resolves on the game thread.
     *
     * Published here because that family is bounded to the Mod's 6-tile discovery envelope: a villager 40 tiles away on
     * the actor's own map had a tile in this roster and no id anywhere, so no legal `talk_to_npc` node could name her.
     */
    targetId: string;
    npcName: string;
    displayName: string;
    location: string;
    x: number;
    y: number;
    inCurrentLocation: boolean;
  }>[];
  /**
   * The OTHER HUMAN PLAYERS standing where the observation can see them, read from `Game1.otherFarmers` - the engine's
   * dictionary of the players who are not the local one.
   *
   * It is the one fact the observation was missing: crops, weeds, objects, chests, animals, villagers, buildings and ground
   * were all published, and a co-op session in which someone stood three tiles away with a watering can read as a farm
   * with nobody else on it.
   *
   * THIS FAMILY HAS AN ADDRESS, NOT ONLY A FACT: `offer_gift_to_player` targets a teammate, and `playerId` is what it is
   * called with. There is no second `targetId` for the same person - one fact, one spelling - so the action's argument is
   * spelled after this property. The local player is never a row: her body is `tile`, `currentTool`, `stamina` and the
   * disposition fields.
   */
  otherFarmers?: readonly Readonly<{
    /**
     * WHO THIS ROW IS, in the engine's own words: `Farmer.UniqueMultiplayerID`, as a decimal string - the same spelling
     * the join manifest uses for `farmhandId` and the one `offer_gift_to_player`'s `expectedPlayerId` is parsed from.
     * Without it a caller could see a teammate standing beside her and had nothing to put in the request; measured
     * `gift-gate-114905`, where `otherFarmers: 1` and no addressable identity existed.
     */
    playerId: string;
    /** The map the other player stands on - the observation's own location, since only that map is read. */
    location: string;
    x: number;
    y: number;
    /** That player's own character name (`Farmer.Name`). Two humans may share a name; the tile tells such rows apart. */
    name: string;
    /** The engine's own four directions, or `not_measured` for a value outside them. */
    facing: FarmerFacing;
    /** What that player is holding right now, or `none` when the engine answers that the hand is empty. */
    heldQualifiedItemId: string;
    heldDisplayName: string;
    /** The first of the engine's own action predicates that holds, else a measured `idle`. */
    doing: FarmerDoing;
    /** Active emote word when emoting, `none` when idle/other action, or `not_measured`. */
    emote?: string;
    /**
     * The worn hat's display name, `none` when nothing is worn, or `not_measured` when the engine will not answer.
     *
     * THE OUTFIT IS A MOMENT, NOT A PRECONDITION (`PLAYER_STATE_POLICY`, `edge_diff_only`): a hat is the same for
     * game-weeks and says nothing until it changes. It reaches the companion as a one-shot `A -> B` edge and is never
     * printed in the per-turn `<world-state>` block.
     */
    hatDisplayName: string;
    /** The worn shirt's display name; `none` only for a body whose shirt the engine cannot describe. */
    shirtDisplayName: string;
    /** The worn pants' display name, with the same measurement rule as the shirt. */
    pantsDisplayName: string;
    /** The worn boots' display name, `none` when barefoot. */
    bootsDisplayName: string;
    /** The discrete exertion band of that body - never the continuous stamina value. */
    staminaBand: OtherFarmerStaminaBand;
    /**
     * The fish a rod is pulling out or holding caught, `none` otherwise, or `not_measured` for a body with no farmer
     * sprite. A moment fact (`edge_diff_only`): only the catch-entry transition is an edge.
     */
    caughtDisplayName: string;
    /**
     * The social moments this observation WITNESSED on its own map, each reported once.
     *
     * Only a moment on the actor's map is a witness: a gift handed over on another map is a fact the companion did not
     * see, and publishing it would be the cross-map peeking the whole family is bounded against. The row is empty on
     * every frame where nothing happened.
     */
    witnessedNpcEvents: readonly Readonly<{
      /** The villager's own engine name (`NPC.Name`), as `npcRelationshipTargets` spells it. */
      npcName: string;
      kind: WitnessedNpcEventKind;
    }>[];
  }>[];
  /**
   * The other farmers the window withheld - on another map, or on this one past the radius - so a session whose other
   * human is across the farm reads as one omitted rather than as nobody. Absent means the family was not measured.
   */
  otherFarmersOmitted?: number;
  /**
   * Every loaded location's ready-for-harvest crop summary, across the loaded
   * world. The per-location cropTargets array is Chebyshev-bounded to the
   * player's neighbourhood, so this is the only planning fact that tells the
   * Agent a ripe crop exists elsewhere — same role as villagerWhereabouts.
   *
   * `nearestX`/`nearestY` are a BOTH-OR-NEITHER pair and are published only for
   * the map the actor stands on: another map's coordinate is not an address, so
   * an off-map row carries its count and no tile at all.
   */
  harvestWhereabouts?: readonly Readonly<{
    location: string;
    readyForHarvestCount: number;
    nearestX?: number;
    nearestY?: number;
  }>[];
  /** The same row shape, for the crops that still need water. */
  wateringWhereabouts?: readonly Readonly<{
    location: string;
    needsWaterCount: number;
    nearestX?: number;
    nearestY?: number;
  }>[];
  /**
   * Every creature `pet_animal` can land on in reach: the household `Pet`s first, then the barn/coop `FarmAnimal`s
   * nearest-first, in one list.
   *
   * EACH ROW'S `kind` NAMES THE NATIVE SEAM, which is why one family carries both: `pet` runs `Pet.checkAction` and
   * reads `lastPetDay`, `farm_animal` runs `FarmAnimal.pet` and reads `wasPet`. The two interactions share the word and
   * nothing else, so the split used to be two families and two action ids - the caller had to answer a question only the
   * row can. The halves keep their own membership rules: a pet is published only while `pettedToday` is false (its second
   * interaction opens `AnimalQueryMenu`), a farm animal is published either way because `pettedToday` is exactly the fact
   * that stops a second walk.
   */
  petTargets?: readonly Readonly<{
    targetId: string;
    x: number;
    y: number;
    /** Which native seam answers a `pet_animal` naming this row: `pet` (`Pet.checkAction`) or `farm_animal` (`FarmAnimal.pet`). */
    kind: "pet" | "farm_animal";
    /** The creature's own native type: `Pet.petType` (`Dog`, `Cat`) or `FarmAnimal.type` (`White Chicken`). */
    type: string;
    /** `Pet.friendshipTowardFarmer` or `FarmAnimal.friendshipTowardFarmer`, the field the pet itself raises (capped at 1000). */
    friendship: number;
    /** `Pet.lastPetDay` / `FarmAnimal.wasPet`: the day's pet already landed on this one. */
    pettedToday: boolean;
    /**
     * The engine's own "is it moving right now": the negated `WalkInDirection` of the pet's current behaviour, or
     * `!FarmAnimal.isMoving()` for stock.
     *
     * It is the fact that answers "can I reach it now": a wandering creature will not be where it was when you observed
     * it, and the native interaction needs it to still be within one tile at the moment of dispatch. Publishing the
     * native flag rather than a phase name keeps the Mod a projector - adding idle/wandering/resting would be an
     * interpretation the game does not make and that this repo would then have to keep aligned with Data/Pets across
     * versions.
     */
    stationary: boolean;
    /** `FarmAnimal.wasAutoPet`: the auto-petter petted it today, so a manual pet is worth the reduced amount. Absent on a pet row. */
    wasAutoPet?: boolean;
  }>[];
  /** Nearby adult farm animals with a specific native MilkPail/Shears target and capacity for their current produce. */
  animalProductTargets?: readonly Readonly<{
    targetId: string;
    slot: number;
    x: number;
    y: number;
    animalType: string;
    qualifiedProduceItemId: string;
    displayName: string;
    toolKind: "milk_pail" | "shears";
    produceStack: number;
  }>[];
  /**
   * Nearby empty native AnimalHouse Trough tiles paired with an owned Hay slot.
   *
   * Membership IS the trough's fact: a row is published only for a trough tile the location holds no object at, so no row
   * of this family says a trough has hay in it. `bagHay` is the actor's own stack - the count in `slot` that `feed_animal`
   * spends one of - and is named for the bag. Measured `round92` day 2 (2026-11-22): three empty troughs published
   * `hayStack: 5` from the pack, she read it as the troughs' five hay and skipped feeding the day entirely.
   *
   * Placement does not prove an animal has eaten.
   */
  feedTroughTargets?: readonly Readonly<{
    targetId: string;
    slot: number;
    x: number;
    y: number;
    bagHay: number;
  }>[];
  /**
   * Every storage container the actor can reach, each carrying its own contents.
   *
   * A container is one ENTITY: the chest and the items inside it. The two families this replaced
   * (`chestStoreTargets`, `chestRetrieveTargets`) flattened that entity into a cross product of
   * (container x pack slot) and (container x chest item), which had to truncate to fit a window and
   * therefore could not publish a container's contents whole. Perception mirrors the world here;
   * execution takes its own safe slice by naming `chestId`/`itemId` out of this mirror.
   *
   * `items` is never truncated. The number of CONTAINERS is capped by `SNAPSHOT_FAMILY_RULES`.
   */
  chests?: readonly Readonly<{
    chestId: string;
    x: number;
    y: number;
    displayName: string;
    isFridge: boolean;
    color?: string;
    items: readonly Readonly<{ slot: number; qualifiedItemId: string; displayName: string; stack: number }>[];
  }>[];
  /**
   * The current location's chests as ONE line: how many there are, how many items they hold between them, and how
   * many have no free slot left.
   *
   * `chests` above is the entity family and cannot answer "what is in my chests" without the reader counting rows and
   * adding stacks - and its list is bounded to the Mod's six-tile discovery radius, so a chest across the farm is not
   * in it at all. This is the summary beside it, the split `wateringWhereabouts` already makes beside `cropTargets`.
   *
   * It carries no `location` member because it describes `snapshot.location`: the count is that location's, never a
   * world total, and the fact line that renders it says so. A radius-bounded count presented as a total is the defect
   * `待浇水作物: 0` was - measured 2026-10-31 - so the count is location-wide and the wording is qualified.
   *
   * `itemCount` is the sum of every occupied slot's stack, not the number of slots. `fullCount` counts containers at
   * the engine's own `Chest.GetActualCapacity()`, which is where `Chest.addItem` stops taking a new stack.
   */
  chestsSummary?: Readonly<{ chestCount: number; itemCount: number; fullCount: number }>;
  /** Bounded live inventory facts, currently published only for animal-product output rereads. */
  inventoryItemFacts?: readonly Readonly<{
    slot: number;
    qualifiedItemId: string;
    displayName: string;
    stack: number;
  }>[];
  /** Owned, ordinary edible inventory items available through the native eat path. */
  foodTargets?: readonly Readonly<{
    slot: number;
    qualifiedItemId: string;
    displayName: string;
    stack: number;
    edibility: number;
    isDrink: boolean;
  }>[];
  /** The current Farm's single native Shipping Bin paired with one shippable inventory slot (ship_item). */
  shippingBinTargets?: readonly Readonly<{
    targetId: string;
    x: number;
    y: number;
    slot: number;
    qualifiedItemId: string;
    displayName: string;
    stack: number;
  }>[];
  /** Learned crafting recipes, each under the exact expectedTargetId craft_item accepts. */
  craftingRecipeTargets?: readonly RecipeTargetRow[];
  /** Learned cooking recipes, each under the exact expectedTargetId cook_recipe accepts. */
  cookingRecipeTargets?: readonly RecipeTargetRow[];
  /** Live cooking stations (vanilla kitchen action tile or a placed (BC)278 cookout kit) on the current map. */
  cookingStationTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    stationKind: "kitchen" | "cookout_kit";
  }>[];
  /** Available native minecart rides from a station on the current map, as
   * advertised for the `ride_minecart` action. */
  /** Floors the mine elevator offers right now. The Mod derives them from the live
   * lowest level reached; a floor outside this list is refused on the game thread. */
  /** Shops whose owner is eligible AND standing in the actor's current location. The
   * owner tile is published so the Agent can walk into reach itself; this action
   * deliberately does not path. */
  shopTargets?: readonly Readonly<{
    targetId: string;
    shopId: string;
    ownerName: string;
    location: string;
    ownerTileX: number;
    ownerTileY: number;
    ownerInReach: boolean;
    stockCount: number;
    /** What the shop can sell right now, so callers do not have to guess an id. */
    stockItemIds: readonly string[];
    /**
     * What the menu CHARGES for one unit of each id in `stockItemIds`, one row per published id under the same cap.
     *
     * One row per id rather than a parallel list of numbers, because a price paired to an id by list position is an
     * identity keyed on position. `price` is the same member the supply family publishes for the same fact
     * (`ItemStockInformation.Price`, after the shop's and the entry's own modifiers), so the wire has one price
     * spelling: `price * quantity` is the arithmetic `ShopMenu` itself performs. Absent means the counter published no
     * prices at all (not measured), never "free" - `compilePlanScript` refuses an unaffordable purchase only when a
     * price for the named item and `snapshot.money` are both present.
     */
    stockPrices?: readonly Readonly<{ qualifiedItemId: string; price: number; isRecipe?: boolean }>[];
    /**
     * The trading window this counter's OWN owner entry declares, in the engine's own 24h minutes - the `TIME`
     * game-state query `ShopBuilder.GetCurrentOwners` evaluates (`ShopBuilder.cs:209-212`), read out of `Data/Shops`
     * rather than written per shop id. Same two members and same meaning as a `doorTargets` row's.
     *
     * <p>
     * `stockCount` says what would be sold and these say when. ABSENT together with no `hoursUnknown` means the entry
     * declares no window at all (a counter open all day is a fact, not an absence); `hoursUnknown` means the entry DOES
     * declare a window whose numbers could not be stated as one interval. See `declaredWindowSuffix` in
     * `game-world-vocabulary.ts` for the line that prints them.
     * </p>
     */
    opensAt?: number;
    closesAt?: number;
    hoursUnknown?: string;
  }>[];
  /**
   * Where the seeds this actor HOLDS are sold, what the menu charges, and whether the shop's own hours query says it is
   * open now. One row per (held plantable seed x shop that stocks it).
   *
   * This is the SUPPLY half of a shortage and it exists because `shopTargets` cannot answer it: that family publishes
   * only shops whose owner stands in the CURRENT location, so on the farm at 06:00 it is empty, and no field anywhere
   * carried a price or a trading window. `hoursCondition` is the shop row's own game-state query verbatim and `openNow`
   * is the engine's answer to it; `openNow` absent means the question could not be asked, never "closed".
   *
   * Absent means NOT MEASURED (`plant_seed` was not advertised); an empty array is the measured answer "this actor holds
   * no plantable seed".
   */
  seedSupplyTargets?: readonly Readonly<{
    qualifiedItemId: string;
    displayName: string;
    /** Summed from the published `inventoryItemFacts` rows for the slots that hold this seed; absent = not measured. */
    heldCount?: number;
    /** The shop that stocks it. Absent = no shop in `Data/Shops` stocks this seed (no known source). */
    shopId?: string;
    shopDisplayName?: string;
    ownerName?: string;
    /** The owner entry's own hours query, verbatim (vanilla spells the trading window this way). */
    hoursCondition?: string;
    /** What the menu would charge now (`ItemStockInformation.Price`, after the shop's and the entry's modifiers). */
    price?: number;
    /** The `Data/Shops` row's declared number, when that row names this item literally. */
    declaredPrice?: number;
    currency?: number;
    openNow?: boolean;
    /** Why `openNow` could not be answered (`no_owner_entry`, `owner_condition_unreadable`). */
    openNowReason?: string;
    /**
     * Where the counter IS, when it is in the location the actor is standing in: the `shopTargets` row this shop's
     * counter occupies, copied member for member (its id, its tile, its location) so `shop_purchase` resolves the same
     * counter. EXACTLY ONE of this, `shopLocation` and `shopLocationUnknown` is written per row.
     */
    shopDestination?: Readonly<{
      location: string;
      targetId: string;
      tile: Readonly<{ x: number; y: number }>;
      label: string;
    }>;
    /** The room the counter is in when it is elsewhere - enough to head for, and deliberately not a destination. */
    shopLocation?: string;
    /** Why neither a destination nor a location could be read (`shop_location_unreadable`, `no_shop_stocks_this_seed`). */
    shopLocationUnknown?: string;
  }>[];
  /**
   * How many supply rows the Mod's cap left out of `seedSupplyTargets`, beside the family it truncates, so a cap of
   * eight rows says so instead of reading as the whole seed supply. Absent on a Mod older than the field; null when the
   * family itself was not measured (`plant_seed` not advertised).
   */
  seedSupplyTargetsOmitted?: number | null;
  mineElevatorFloorTargets?: readonly Readonly<{
    targetId: string;
    floor: number;
    isCurrentFloor: boolean;
    isMineEntrance: boolean;
  }>[];
  minecartTargets?: readonly Readonly<{
    targetId: string;
    networkId: string;
    destinationId: string;
    displayName: string;
    price: number;
    stationX: number;
    stationY: number;
    targetLocation: string;
    targetTileX: number;
    targetTileY: number;
  }>[];
  /** Adjacent native water tiles where the equipped Raft can be launched. */
  raftTargets?: readonly Readonly<{ targetId: string; x: number; y: number }>[];
  horseTargets?: readonly Readonly<{ targetId: string; x: number; y: number; name: string }>[];
  mineEntranceTargets?: readonly Readonly<{ targetId: string; x: number; y: number; kind: string }>[];
  /** Warp obelisks the actor can reach. `route` names which native path reaches it (a
   * Data/Buildings obelisk building, or the island farm obelisk tile) and the opaque id
   * carries it, so an island-tile target can never be replayed against a building. */
  /** A building's animal door. `isOpen` is published because the action's postcondition is that the
   * state FLIPPED, and a target whose identity ignores its state cannot be verified. */
  animalDoorTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    buildingType: string;
    isOpen: boolean;
  }>[];

  /** Built fish ponds that currently HOLD fish. `occupants` is how many fish the action would eject
   * and `fishType` is what they are, because the fish land on the ground for the Agent to collect - a
   * count alone does not say whether they are what the errand wanted. An empty pond is never published,
   * since it has nothing to clear. */
  fishPondTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    buildingType: string;
    occupants: number;
    fishType: string;
  }>[];

  /** One object the world-object lane can act on at a world tile, plus the backpack slot that
   * acts. `kind` is what the live object IS for this lane ('placement_candidate',
   * 'removable_object', 'non_removable_object', 'breakable_container', 'placed_furniture', 'empty_pedestal');
   * `slot`
   * is the backpack slot the named action must act through, or -1 when the actor owns no tool for
   * it. EXISTENCE IS THE WORLD'S, THE SLOT IS THE PACK'S: every object standing in `location.objects`
   * inside the discovery radius is a row whether or not the pack carries a tool for it, so a
   * `removable_object` with `slot: -1` means "an axe or a pickaxe would take this and she has
   * neither" and the action names the missing tool. The walk used to sit inside a backpack loop that
   * skipped every non-heavy-hitter slot, which erased an unarmed actor's whole room (2026-11-23,
   * `round95`: the seed parcel standing in the farmhouse). */
  worldObjectTargets?: readonly Readonly<{
    targetId: string;
    kind: string;
    location: string;
    x: number;
    y: number;
    slot: number;
    qualifiedItemId: string;
    displayName: string;
    /** The piece's live `currentRotation`, and the size of its own rotation cycle. Both are
     * `null` for every kind that is not a piece of furniture - never 0 and never -1, because 0
     * is a legal rotation and a sentinel that reads as a value gets compared as one. */
    rotation: number | null;
    rotations: number | null;
    /** The footprint in tiles, `x`/`y` being its LEFT-TOP origin. A piece of furniture answers with its
     * own sprite-derived `Furniture.getTilesWide()`/`getTilesHigh()` - a bed is 2x3 - and every other kind
     * with the 1x1 tile it occupies. Absent means one tile, which is the only other thing a row can mean. */
    w?: number;
    h?: number;
    /** The Mod's own `TryDescribePlacedChest` answer; absent on every row that is not a chest. */
    isChest?: boolean;
  }>[];
  /**
   * The world-object rows the lane's caps left out of `worldObjectTargets`, so a bounded family says
   * so instead of reading as complete. Its population is every kind the lane publishes (placement
   * candidates, objects, placed furniture, empty pedestals), and the object half now publishes
   * everything standing in `location.objects`, so a farmhouse routinely offers more than the sixteen
   * object rows one budget admits. Null when the family itself was not measured (none of its
   * capabilities advertised).
   */
  worldObjectTargetsOmitted?: number | null;
  /** One farm-building fact the build_farm_building caller can name. `kind` is what the fact IS
   * for this lane: 'build_site' is a free footprint the named building type could go on now (the
   * structure does not exist yet, so `buildingId` is the literal 'none' and `daysOfConstructionLeft`
   * is -1), and 'built' is a building already standing in the current location, carrying its durable
   * id and construction days. `buildCost` and `buildDays` are the type's own Data/Buildings facts -
   * what the commission charges and how long it takes. */
  farmBuildingTargets?: readonly Readonly<{
    targetId: string;
    kind: string;
    location: string;
    x: number;
    y: number;
    buildingType: string;
    displayName: string;
    buildCost: number;
    buildDays: number;
    buildingId: string;
    daysOfConstructionLeft: number;
    /** The footprint the structure occupies in tiles, `x`/`y` being its LEFT-TOP origin: a `built` row's own
     * `Building.tilesWide`/`tilesHigh`, a `build_site` row's declared `Data/Buildings` size. Absent means one
     * tile, which is the reading every row carried before the field existed. */
    w?: number;
    h?: number;
    /** The tile the structure's human door opens on (`Building.getPointForHumanDoor()`), which is what an
     * `enter_exit` addresses. Absent when the type's `Data/Buildings` entry declares no door - a silo, a fish pond,
     * an obelisk - and on every `build_site` row, where no structure exists yet. Absent is the one spelling for
     * both: this wire omits nulls, so a `null` member would read as an absent one anyway. */
    humanDoor?: Readonly<{ x: number; y: number }>;
    /** The tiles OUTSIDE the footprint that the structure's OWN tile data answers for (`Building.doesTileHaveProperty`
     * with `Type`/`Back`): the porch, walkway and deck rows it draws, which the map underneath reports as ordinary
     * ground. Bounded at 8 tiles per row, and `ownTilesOmitted` counts the rest. */
    ownTiles?: readonly Readonly<{ x: number; y: number }>[];
    /** The tiles `ownTiles` left out, so a porch past the bound says so rather than reading as the whole of it. */
    ownTilesOmitted?: number | null;
    /** Whether the structure's ANIMAL door stands open (`Building.animalDoorOpen`), the flag
     * `Building.ToggleAnimalDoor` dirties - which is why it is `toggle_animal_door`'s postcondition. Absent when the
     * type declares no animal door (`Data/Buildings.AnimalDoor` has no area: a silo, an obelisk, a house) and on every
     * `build_site` row: a missing door is not a closed one. */
    animalDoorOpen?: boolean;
  }>[];
  /** The day's posted help-wanted quests the actor can name, and whether today's has already been
   * accepted. `acceptedDailyQuest` is the world flag the accept turns true, so a quest is never
   * offered twice; `questType` is the native `Quest.questType`. */
  dailyQuestTargets?: readonly Readonly<{ targetId: string; questType: number; title: string }>[];
  acceptedDailyQuest?: boolean;
  /**
   * WHERE IN THE MINE, from the engine's own two readings: `MineShaft.mineLevel` for a shaft, and the farmhand's
   * `Farmer.deepestMineLevel` for how far the elevator admits her. `null` is the surface and is not zero - level 0 does not
   * exist, so a reader never has to guess which the field meant.
   */
  mineLevel?: number | null;
  deepestMineLevel?: number | null;
  specialOrderTargets?: readonly Readonly<{
    targetId: string;
    questKey: string;
    orderType: string;
    generationSeed: number;
  }>[];
  activeSpecialOrderKeys?: readonly string[];
  museumRewardTargets?: readonly Readonly<{ targetId: string; location: string; rewardCount: number }>[];
  /** The sewing-machine targets this actor can act on right now: the pair of backpack slots and the
   * item ids they hold, the kind of act (`recipe` or `dye`), the qualified id the act produces, and -
   * for a dye target - the garment's CURRENT colour and name. `garmentColour` is the fact
   * `dye_clothing_with_item` changes, and this projection is the only read of it. */
  /** One placed chest the actor can repaint right now, with the colour it already carries. Published only
   * while `color_placed_object` is advertised. */
  colorTargets?: readonly Readonly<{ targetId: string; location: string; x: number; y: number; color: string }>[];
  tailoringTargets?: readonly Readonly<{
    targetId: string;
    kind: string;
    leftSlot: number;
    rightSlot: number;
    leftQualifiedItemId: string;
    rightQualifiedItemId: string;
    outputQualifiedItemId: string;
    garmentColour: string | null;
    garmentName: string | null;
  }>[];
  /** One body slot's occupant, if any. `bodySlot` is the slot a request names; the occupant fields
   * say what is really there, which is what makes a stale request detectable and what an unequip moves. */
  wearableTargets?: readonly Readonly<{
    targetId: string;
    bodySlot: string;
    occupantQualifiedItemId: string | null;
    occupantDisplayName: string | null;
  }>[];
  /** A held warp totem and the destination the totem ITSELF names. */
  warpItemTargets?: readonly Readonly<{
    slot: number;
    qualifiedItemId: string;
    displayName: string;
    stack: number;
    destination: string;
    destinationX: number;
    destinationY: number;
  }>[];
  /** The location's live ore-pan point; the game owns at most one per location. */
  panSites?: readonly Readonly<{ x: number; y: number }>[];
  /** One mailbox tile, with the number of letters waiting. */
  mailboxTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    pendingCount: number;
  }>[];
  /** A building's own declared chest (Data/Buildings -> BuildingData.Chests). `branch` is the native
   * branch the chest takes (`load` or `collect`; the Chest type is never published, because it can
   * only open a container menu) and `stackCount`/`itemCount` are the LIVE chest's own counts:
   * collect auto-collects exactly one stack and load moves whole `RequiredCount` quanta, so a target
   * whose identity ignored them could not be used to decide whether a call can succeed. */
  buildingChestTargets?: readonly Readonly<{
    targetId: string;
    location: string;
    x: number;
    y: number;
    buildingType: string;
    chestId: string;
    branch: "load" | "collect";
    stackCount: number;
    itemCount: number;
    loadInputSlot?: number;
    loadInputQualifiedItemId?: string;
    loadInputStack?: number;
  }>[];
  obeliskTargets?: readonly Readonly<{
    targetId: string;
    route: string;
    location: string;
    x: number;
    y: number;
    displayName: string;
    destination: string;
    forceDismount: boolean;
  }>[];
}>;
/**
 * Every key a Mod snapshot may carry: the bridge's admission boundary, and the population any consumer of a
 * snapshot must be checked against.
 */
export const SNAPSHOT_KEYS = [
  "revision",
  "location",
  "locationDisplayName",
  "locationId",
  "tile",
  "discoveryRadius",
  "stamina",
  "maxStamina",
  "money",
  "exhausted",
  "actorDispositionKind",
  "actorDispositionDetail",
  "actorDispositionActionOwned",
  "health",
  "maxHealth",
  "currentTool",
  "currentToolSlot",
  "currentToolSlotItem",
  "inventorySlots",
  "actionable",
  "sleepAdmitsHere",
  "fishingAdmitsHere",
  "capabilities",
  "catalogRevision",
  "pendingLevelUps",
  "pendingLevelUpChoices",
  "pendingLevelUpRecipes",
  "professions",
  "enabledActionIds",
  "presentationLocale",
  "timeOfDay",
  "dayOfMonth",
  "seasonIndex",
  "year",
  "activeExecution",
  "warps",
  "doorTargets",
  "fixedInteractionPoints",
  "fixedInteractionPointsOmitted",
  "soilTiles",
  "soilTilesOmitted",
  "farmBuildingTargetsOmitted",
  "discoveryExclusions",
  "discoveryExclusionsOmitted",
  "toolSlots",
  "wateringCanFacts",
  "refillWateringCanTargets",
  "waterTargets",
  "waterTargetsOmitted",
  "itemTargets",
  "cropTargets",
  "petBowlTargets",
  "slimeHutchTroughTargets",
  "seedTargets",
  "fertilizerTargets",
  "woodFenceTargets",
  "woodFenceResultTargets",
  "crabPotPlacementTargets",
  "crabPotResultTargets",
  "crabPotTargets",
  "baitCrabPotResultTargets",
  "debrisTargets",
  "rockSourceTargets",
  "hoeDirtTargets",
  "artifactSpotTargets",
  "artifactSpotResultTargets",
  "artifactSpotFarmSourceCount",
  "machineTargets",
  "treeChopSourceTargets",
  "treeChopResultTargets",
  "treeSaplingTargets",
  "weedTargets",
  "grassTargets",
  "caskTargets",
  "mannequinTargets",
  "signTargets",
  "siloTargets",
  "lanternSlots",
  "npcRelationshipTargets",
  "villagerWhereabouts",
  "otherFarmers",
  "otherFarmersOmitted",
  "harvestWhereabouts",
  "wateringWhereabouts",
  "petTargets",
  "animalProductTargets",
  "feedTroughTargets",
  "chests",
  "chestsSummary",
  "inventoryItemFacts",
  "foodTargets",
  "shippingBinTargets",
  "craftingRecipeTargets",
  "cookingRecipeTargets",
  "cookingStationTargets",
  "shopTargets",
  "seedSupplyTargets",
  "seedSupplyTargetsOmitted",
  "mineElevatorFloorTargets",
  "animalDoorTargets",
  "fishPondTargets",
  "buildingChestTargets",
  "obeliskTargets",
  "minecartTargets",
  "bushTargets",
  "fruitTreeTargets",
  "pedestalTargets",
  "fenceGateTargets",

  "worldObjectTargets",
  "worldObjectTargetsOmitted",
  "farmBuildingTargets",
  "dailyQuestTargets",
  "specialOrderTargets",
  "activeSpecialOrderKeys",
  "museumRewardTargets",
  "colorTargets",
  "tailoringTargets",
  "acceptedDailyQuest",
  "mineLevel",
  "deepestMineLevel",
  "wearableTargets",
  "warpItemTargets",
  "panSites",
  "mailboxTargets",
  "weather",
  "raftTargets",
  "horseTargets",
  "mineEntranceTargets",
] as const;

/** Body/clock/meta fields refreshed by `snapshot_delta` onto a cached full `Snapshot` base. */
export const SNAPSHOT_BODY_DELTA_FIELDS = [
  "revision",
  "location",
  "locationDisplayName",
  "locationId",
  "tile",
  "discoveryRadius",
  "stamina",
  "maxStamina",
  "money",
  "exhausted",
  "actorDispositionKind",
  "actorDispositionDetail",
  "actorDispositionActionOwned",
  "health",
  "maxHealth",
  "currentTool",
  "currentToolSlot",
  "currentToolSlotItem",
  "inventorySlots",
  "actionable",
  "sleepAdmitsHere",
  "fishingAdmitsHere",
  "capabilities",
  "catalogRevision",
  "pendingLevelUps",
  "pendingLevelUpChoices",
  "pendingLevelUpRecipes",
  "professions",
  "enabledActionIds",
  "presentationLocale",
  "timeOfDay",
  "dayOfMonth",
  "seasonIndex",
  "year",
  "activeExecution",
  "acceptedDailyQuest",
  "mineLevel",
  "deepestMineLevel",
  "weather",
] as const;

export const SNAPSHOT_DELTA_KEYS = [...SNAPSHOT_BODY_DELTA_FIELDS, "spatialRevision"] as const;

export type SnapshotDelta = Pick<Snapshot, (typeof SNAPSHOT_BODY_DELTA_FIELDS)[number]> &
  Readonly<{ spatialRevision: number }>;
