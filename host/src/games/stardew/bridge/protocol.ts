import { randomUUID } from "node:crypto";
import { assertNever } from "../../../assert-never.js";
import { MAX_COMPANION_PRESENTATION_TEXT_CHARS } from "../../../companion-presentation-transport.js";
import {
  diagnoseFramePayload,
  MAX_WORLD_FACT_PAYLOAD_JSON_BYTES,
  validateExecutionOrigin,
  validateLocalObservation,
  validateSemanticEvent,
  validateWorldFact,
} from "./protocol-frame-diagnostics.js";
import { LEVEL_UP_CHOICES } from "../../../level-up-choices.generated.js";
import {
  OBSERVE_SCENE_TRUNCATION_REASONS as OBSERVE_SCENE_TRUNCATION_REASON_VALUES,
  type ObserveSceneTruncationReason,
} from "../../../observe-scene-truncation-reasons.generated.js";
import {
  type BodyNodeAdmissionChallenge,
  type BodyNodeAdmissionGrant,
  type BodyNodeAdmissionResult,
  type FarmhandPolicyIdentity,
  isFarmhandPolicyIdentity,
  validateBodyNodeAdmissionChallenge,
  validateBodyNodeAdmissionGrant,
  validateBodyNodeAdmissionPayload,
  validateBodyNodeAdmissionResult,
} from "./protocol-body-admission.js";
import {
  type BodyProgramCandidateRequest,
  type BodyProgramEventsRequest,
  type BodyProgramEventsResult,
  type BodyProgramReprioritizeRequest,
  type BodyProgramReprioritizeResult,
  type BodyProgramStatusRequest,
  type BodyProgramStatusResult,
  type BodyProgramStopRequest,
  type BodyProgramStopResult,
  type BodyProgramSubmitResult,
  type BodyProgramValidationRules,
  validateBodyProgramCandidate,
  validateBodyProgramControlRequest,
  validateBodyProgramEvents,
  validateBodyProgramReprioritize,
  validateBodyProgramStatus,
  validateBodyProgramStop,
  validateBodyProgramSubmit,
  validateBodyProgramVerification,
} from "./protocol-body-program.js";
import {
  type DataQueryRequest,
  type DataQueryResult,
  type DestinationIndexRequest,
  type DestinationIndexResult,
  type NavigationReadRequest,
  type NavigationReadResult,
  type ObserveSceneRequest,
  type ObserveSceneVocabularyRules,
  readDestinationSelector,
  type TileAreaRequest,
  type TileAreaResult,
  validateDataQueryRequest,
  validateDataQueryResult,
  validateDestinationIndexRequest,
  validateDestinationIndexResult,
  validateNavigationReadRequest,
  validateNavigationReadResult,
  validateObserveSceneRequest,
  validateObserveSceneResultWithRules,
  validateTileAreaRequest,
  validateTileAreaResult,
} from "./protocol-observe-navigation.js";
import {
  PLAYER_SOCIAL_OVERVIEW_LIMIT,
  PLAYER_SOCIAL_QUERY_REFUSAL_STATUSES,
  type PlayerNpcRelationshipRow,
  type PlayerSocialAnswerRow,
  type PlayerSocialQueryRequest,
  type PlayerSocialQueryResult,
  type PlayerSocialQueryResultStatus,
  validatePlayerSocialQueryRequest,
  validatePlayerSocialQueryResult,
} from "./protocol-player-social.js";
export { PLAYER_SOCIAL_OVERVIEW_LIMIT, PLAYER_SOCIAL_QUERY_REFUSAL_STATUSES };
export type {
  PlayerNpcRelationshipRow,
  PlayerSocialAnswerRow,
  PlayerSocialQueryRequest,
  PlayerSocialQueryResult,
  PlayerSocialQueryResultStatus,
};
import {
  BRIDGE_MAXIMUM_MESSAGE_BYTES,
  EXECUTION_ENVELOPE_REQUEST_KEYS,
  hasExactKeys,
  hasExactKeysOrOptional,
  hasOnlyKeys,
  isAnimalDoorTargetFact,
  isAnimalProductTargetFact,
  isArtifactSpotResultTargetFact,
  isArtifactSpotTargetFact,
  isBaitCrabPotResultTargetFact,
  isBoundedNonEmptyString,
  isBuildingChestTargetFact,
  isBushTargetFact,
  isCaskTargetFact,
  isChestStateFact,
  isChestsSummaryFact,
  isHoeDirtTargetFact,
  isColorTargetFact,
  isCookingStationTargetFact,
  isCrabPotPlacementTargetFact,
  isCrabPotResultTargetFact,
  isCrabPotTargetFact,
  isCropTargetFact,
  isDailyQuestTargetFact,
  isDebrisTargetFact,
  isDeclaredWindow,
  isFacilityTargetFact,
  isFarmBuildingTargetFact,
  isFeedTroughTargetFact,
  isFenceGateTargetFact,
  isFertilizerTargetFact,
  isFiniteNumber,
  isFishPondTargetFact,
  isFixedInteractionPointFact,
  isFoodTargetFact,
  isGrassTargetFact,
  isHarvestWhereaboutsFact,
  isHorseTargetFact,
  isInventoryItemFact,
  isItemTargetFact,
  isLanternSlotFact,
  isLevelUpChoiceFact,
  isMachineTargetFact,
  isMailboxTargetFact,
  isMinecartTargetFact,
  isMineElevatorFloorFact,
  isMineEntranceTargetFact,
  isMuseumRewardTargetFact,
  isNonNegativeSafeInteger,
  isNpcRelationshipTargetFact,
  isObeliskTargetFact,
  isOpaqueId,
  isOpaqueIdList,
  isPanSiteFact,
  isPedestalTargetFact,
  isPetBowlTargetFact,
  isPetTargetFact,
  isQualifiedItemId,
  isRaftTargetFact,
  isReasonCode,
  isRecipeTargetFact,
  isRecord,
  isRefillWateringCanTargetFact,
  isRockSourceTargetFact,
  isSeedSupplyTargetFact,
  isSeedTargetFact,
  isShippingBinTargetFact,
  isShopTargetFact,
  isSignTargetFact,
  isSiloTargetFact,
  isSlimeHutchTroughTargetFact,
  isSpecialOrderTargetFact,
  isStringArray,
  isSurfaceOwner,
  isSurfaceWord,
  isTailoringTargetFact,
  isTileCoordinate,
  isToolSlot,
  isToolSlotFact,
  isTreeChopResultTargetFact,
  isTreeChopSourceTargetFact,
  isTreeSaplingTargetFact,
  isUniqueOpaqueIdArray,
  isVillagerWhereaboutsFact,
  isWarpItemTargetFact,
  isWarpSourceCoordinate,
  isWateringCanFact,
  isWateringWhereaboutsFact,
  isWaterTargetFact,
  isWearableTargetFact,
  isWeedTargetFact,
  isWoodFenceResultTargetFact,
  isWoodFenceTargetFact,
  isWorldObjectTargetFact,
  TILE_COORDINATE_MAXIMUM,
  TOOL_CATEGORY_VALUES,
} from "./protocol-target-facts.js";
import { STARDEW_FACING_DIRECTIONS, type StardewFacingDirection } from "../../../stardew-facing-directions.generated.js";
import { PLAYER_STAMINA_BANDS, WITNESSED_NPC_EVENT_KINDS, WITNESSED_NPC_EVENT_LIMIT } from "../../../player-state-policy.js";
export { WITNESSED_NPC_EVENT_LIMIT };
import { STARDEW_MATURITY_TIERS, type StardewMaturityTier } from "../../../stardew-maturity-tiers.generated.js";
import type { SystemNoticeKey } from "../../../system-notices.js";

const PROTOCOL_VERSION = 1;
// The frame bound is declared once, in `protocol-target-facts.ts`: the tile-area row cap is this number divided by the
// Mod's per-tile budget, and that leaf is the one module both a wire validator and this file may import.
export const MAX_MESSAGE_BYTES = BRIDGE_MAXIMUM_MESSAGE_BYTES;
/** An argument's own sentence, on the wire and in the artifact: 512 is what hello_ack carries once 106 registrations are in the frame (71 sentences at 2,048 would be 145,408 characters of prose), and the Mod's FarmhandActionArgument.MaximumDescriptionLength is held to it by rgument-description-bound-agreement.test.ts. */
export const MAX_ARGUMENT_DESCRIPTION_LENGTH = 512;
export { MAX_WORLD_FACT_PAYLOAD_JSON_BYTES, validateExecutionOrigin, validateLocalObservation, validateWorldFact };

export type Scope = Readonly<{
  integrationId: string;
  saveId: string;
  worldId: string;
  playerId: string;
  companionId: string;
}>;

export type {
  BodyCanonicalValue,
  BodyExecutionBinding,
  BodyNodeAdmissionChallenge,
  BodyNodeAdmissionChallengeHandler,
  BodyNodeAdmissionGrant,
  BodyNodeAdmissionResult,
  BodyPolicyIdentity,
  FarmhandPolicyIdentity,
} from "./protocol-body-admission.js";

export type Envelope<TType extends string, TPayload> = Readonly<{
  protocolVersion: number;
  messageId: string;
  correlationId: string;
  timestampMs: number;
  scope: Scope;
  type: TType;
  payload: TPayload;
}>;

export const EXECUTION_STATES = [
  "accepted",
  "running",
  "meaningful_progress",
  "blocked",
  "invalidated",
  "succeeded",
  "partially_succeeded",
  "failed",
  "cancelled",
  "expired",
  "rejected",
  "uncertain",
] as const;
export type ExecutionState = (typeof EXECUTION_STATES)[number];

export type FactKind = "snapshot" | "execution_receipt" | "semantic_event" | "lifecycle" | "world_fact";

/**
 * Which programme an execution belongs to, as the MOD's OWN JOURNAL states it.
 *
 * <p>
 * WHY THIS IS ON THE WIRE. A receipt used to carry an `executionId` and nothing about the plan that asked for it, so a
 * consumer that had to know whether a `succeeded` receipt was a STEP of a programme or a LONE outcome had to infer it
 * from what happened to be running - and inference of that shape is what produced `turns opened 66 {adapter_ingress: 57}`
 * (`round57`), `88 {adapter_ingress: 79}` (`round59`) and `82 {adapter_ingress: 82}` (`round62`) against 224 programme
 * dispatches. The Mod's journal already binds every execution to the exact node that started it
 * (`NodeExecutionBinding`, minted at the admission boundary), so the fact can say it instead of being guessed at.
 * </p>
 * <p>
 * THREE MEMBERS, AND THE THIRD IS THE POINT. `standalone` says "no programme owns this execution" and `programme` says
 * which one does; both are COMPLETE statements the journal can make. `unattributed` says the journal could not answer -
 * a journal this build could not read, or one that set an older document aside - and it exists so that condition is
 * NAMED (`unattributed_execution:<id>`) rather than spelled as an absent field the reader resolves for itself, by time or
 * by whatever is in flight. Every guess this repository made about a receipt came from exactly that absence.
 * </p>
 */
export type ExecutionOrigin =
  | Readonly<{ kind: "programme"; programId: string; nodeId: string }>
  | Readonly<{ kind: "standalone" }>
  | Readonly<{ kind: "unattributed" }>;

type ActiveExecution = Readonly<{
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
type RecipeTargetRow = Readonly<{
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
}>;

export type NpcMarker = "quest" | "special_order" | "dialogue" | "none";
export type FarmerFacing = StardewFacingDirection | "not_measured";
export type FarmerDoing = "using_tool" | "emoting" | "sitting" | "walking" | "idle" | "not_measured";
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
    ownerId: number;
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
    stockPrices?: readonly Readonly<{ qualifiedItemId: string; price: number }>[];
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

/** Mod-local player policy is summarized as live capabilities, not bearer tokens. */
export type ExecutionRequest = Readonly<{
  requestId: string;
  idempotencyKey: string;
  action:
    | "move_to_tile"
    | "navigate_to_destination"
    | "equip_tool"
    | "shop_purchase"
    | "ride_minecart"
    | "select_mine_elevator_floor"
    | "ride_bus"
    | "withdraw_silo_hay"
    | "place_owned_object"
    | "remove_placed_item"
    | "move_placed_furniture"
    | "rotate_furniture"
    | "remove_fence"
    | "put_item_in_fish_tank"
    | "place_item_on_pedestal"
    | "break_container"
    | "use_obelisk"
    | "toggle_animal_door"
    | "clear_fish_pond"
    | "accept_daily_quest"
    | "accept_special_order"
    | "claim_museum_reward"
    | "build_farm_building"
    | "redeem_prize_ticket"
    | "tailor_clothing"
    | "dye_clothing_with_item"
    | "open_geode"
    | "color_placed_object"
    | "send_multiplayer_chat"
    | "offer_gift_to_player"
    | "name_entity"
    | "use_warp_item"
    | "pan_ore"
    | "claim_mail_attachment"
    | "load_building_chest"
    | "collect_building_chest_output"
    | "use_raft"
    | "mount_transport"
    | "enter_mine"
    | "use_mine_ladder"
    | "enter_exit"
    | "till_soil"
    | "pickup_item"
    | "water_crop"
    | "refill_watering_can"
    | "harvest_crop"
    | "plant_seed"
    | "fertilize_tile"
    | "place_wood_fence"
    | "place_crab_pot"
    | "bait_crab_pot"
    | "use_bomb"
    | "break_resource_clump"
    | "fish_here"
    | "machine_inspect"
    | "machine_load"
    | "machine_collect_output"
    | "npc_relationship"
    | "talk_to_npc"
    | "equip_wearable"
    | "unequip_wearable"
    | "dismount_transport"
    | "pet_animal"
    | "collect_animal_product"
    | "feed_animal"
    | "use_item"
    | "chop_tree"
    | "break_rock"
    | "clear_hoedirt"
    | "dig_artifact_spot"
    | "express_emote"
    | "face_direction"
    | "sit_seat"
    | "stand_up"
    | "hold_up_item"
    | "accompany_player"
    | "chest_store"
    | "chest_retrieve"
    | "harvest_tree_moss"
    | "plant_sapling"
    | "cut_weeds"
    | "cut_grass"
    | "sweep_scythe"
    | "clear_cask"
    | "dress_mannequin"
    | "set_sign_display"
    | "deposit_silo_hay"
    | "toggle_tool_light"
    | "interact_npc_with_item"
    | "craft_item"
    | "cook_recipe"
    | "collect_crab_pot_output"
    | "ship_item"
    | "water_pet_bowl"
    | "dismiss_modal"
    | "answer_dialogue"
    | "respond_level_up"
    | "water_slime_hutch_trough"
    | "harvest_bush"
    | "harvest_fruit_tree"
    | "shake_tree"
    | "take_pedestal_item"
    | "toggle_fence_gate"
    // The cross-day lifecycle. It carries no arguments: its target is the
    // actor's own bed and its readiness is native state.
    | "sleep";
  args: Readonly<Record<string, unknown>>;
  expectedRevision: number;
  deadlineMs: number;
}>;

/** Read-only exact recovery identity for a dispatch which may have lost its first receipt. */
export type ExecutionReceiptQuery = Readonly<{
  requestId: string;
  idempotencyKey: string;
}>;

export type {
  DataQueryFieldValue,
  DataQueryRequest,
  DataQueryResult,
  DataQueryRow,
  DestinationIndexRequest,
  DestinationIndexResult,
  DestinationIndexRow,
  DestinationMatchReason,
  DestinationSelectorPosition,
  NamedDestinationSelector,
  NavigationReadRequest,
  NavigationReadResult,
  ObserveSceneRequest,
  TileAreaQuery,
  TileAreaRequest,
  TileAreaResult,
  TileAreaRow,
} from "./protocol-observe-navigation.js";
export {
  isValidNavigationReadRequest,
  isValidObserveSceneRequest,
  readDestinationSelector,
} from "./protocol-observe-navigation.js";

export type ObserveSceneAffordance = Readonly<{
  ref: string;
  kind:
    | "npc"
    | "chest"
    | "crop"
    | "tree"
    | "animal"
    | "forage"
    | "door"
    | "machine"
    | "water_source"
    | "weed"
    | "stone"
    | "debris"
    | "artifact_spot";
  name: string;
  distance: number;
  direction: "North" | "South" | "East" | "West" | "CurrentTile";
  actionHint: string | null;
  /**
   * Whether the actor can act on this target from where it stands (walk onto the tile or stand beside it).
   * ABSENT means undecided — nobody measured it — which is deliberately NOT `false`: "we could not check" is not
   * "you cannot go there". Published so the Agent stops learning reachability from refusals.
   */
  reachable?: boolean;
}>;

/** Bounded, factual scene projection. Scene refs are opaque observation labels, not mutation authority. */
export type ObserveSceneResult = Readonly<{
  /** Fresh identity for this scene; refs are valid only within this observation. */
  observationId: string;
  currentLocation: string;
  currentRegion: string;
  affordances: readonly ObserveSceneAffordance[];
  summary: string;
  partial: boolean;
  truncatedReason: ObserveSceneTruncationReason | null;
  /**
   * Ground underfoot, read from the map's Back-layer `Type` property. Present only
   * when the Mod scanned tiles; `null` means "not reported", not "no ground".
   */
  ground: ObserveSceneGround | null;
}>;

/** One tile that differs from the dominant ground kind. */
export type ObserveSceneGroundTile = Readonly<{
  tileX: number;
  tileY: number;
  kind: SceneGroundKind;
}>;

/**
 * Back-layer surface of a tile. The engine reads the same property for footstep
 * sounds and pathfinding weights, so this is a native fact rather than an
 * inferred label. `other` is the engine's own fallback for unnamed surfaces.
 */
export type SceneGroundKind = "grass" | "dirt" | "stone" | "wood" | "other";

/**
 * Dominant ground plus only the tiles that deviate from it, so a uniform meadow
 * costs one entry instead of restating every scanned tile.
 */
export type ObserveSceneGround = Readonly<{
  dominantKind: SceneGroundKind;
  dominantTileCount: number;
  scannedTileCount: number;
  exceptions: readonly ObserveSceneGroundTile[];
  omittedExceptionTileCount: number;
}>;

export type LocalObservation = Readonly<{
  location: string;
  tileX: number;
  tileY: number;
  facing: number;
  inGameTime: string;
  playerNearby: boolean;
  revision: number;
}>;

export type ExecutionReceipt = Readonly<{
  executionId: string;
  requestId: string;
  /** Exact Mod-authored action lineage; Host must never infer it from tool context. */
  actionId: string;
  /**
   * The programme this execution belongs to, as the Mod's journal states it - never inferred by the Host.
   *
   * REQUIRED ON THE WIRE AND OPTIONAL IN THIS TYPE, on purpose: `validateReceipt` refuses a frame that does not carry it,
   * so every receipt that reaches this type through the bridge has one - while a test or a tool that READS a receipt for
   * another purpose (`execution-correlation-ledger.test.ts`'s cancel sender) does not have to invent a statement it is not
   * making. The pump treats an absent one as NO STATEMENT (`factExecutionOrigin`), which owes a turn rather than being
   * filed as somebody's step.
   */
  origin?: ExecutionOrigin;
  state: ExecutionState;
  reasonCode: string;
  revision: number;
  evidence: Readonly<Record<string, unknown>> | null;
  observation?: LocalObservation | null;
  /**
   * Optional bounded destination scene attached to a succeeded Navigation
   * receipt. Host only forwards it; it never resolves/creates observation
   * identity or refs inside it.
   */
  piggybackedScene?: ObserveSceneResult | null;
  /**
   * Raw native HUD notice text the game itself emitted inside the action's
   * synchronous window (for example "Out of season."). Host forwards it
   * verbatim: it never interprets a notice into a reason or an intent.
   */
  nativeNotices?: readonly string[] | null;
}>;

export interface WorldFactPayload {
  readonly eventId: string;
  readonly sourceEventId: string;
  readonly kind: string;
  readonly observedTick: number;
  readonly gameTime?: string | null;
  readonly revision: number;
  readonly deduplicationKey?: string;
  readonly payload?: Readonly<Record<string, unknown>> | null;
  readonly payloadJson?: string | null;
}

export interface WorldFact extends WorldFactPayload {}

/**
 * Typed cancel identity for one exact execution. The Mod rejects a missing,
 * stale (older cancelEpoch), or mismatched (different cancelId/executionId)
 * identity before its action-owned ledger converges, so a cancel can never
 * settle a different execution than the one the Host bound.
 */
export type CancelRequestPayload = Readonly<{
  requestId: string;
  executionId: string;
  cancelId: string;
  cancelEpoch: number;
  reasonCode: string;
}>;

export type CancelIdentity = Readonly<{ cancelId: string; cancelEpoch: number }>;

/**
 * Mint one stable cancelId per request and a strictly increasing cancelEpoch
 * per distinct cancel attempt. Replays of the same attempt keep the same
 * identity tuple; a new attempt raises only the epoch.
 */
export function nextCancelIdentity(previous: CancelIdentity | null): CancelIdentity {
  if (previous === null) return { cancelId: randomUUID(), cancelEpoch: 1 };
  return { cancelId: previous.cancelId, cancelEpoch: previous.cancelEpoch + 1 };
}

type BodyTrace = Readonly<{
  category:
    | "execution_started"
    | "route_progress"
    | "execution_settled_succeeded"
    | "execution_settled_cancelled"
    | "execution_settled_failed"
    | "execution_invalidated"
    | "body_idle";
  executionId: string;
  requestId: string;
  tick: number;
  revision: number;
  /**
   * The same provenance a receipt for this execution carries, from the same journal lookup.
   *
   * A body trace is the SAME STEP stated a second way (`event-pump.ts#IN_FLIGHT_SEMANTIC_PROGRESS_KINDS`), so a producer
   * that stated the programme on the receipt and not here would leave half the turn-opening facts guessing. Required on the
   * wire (`validateBodyTrace`), optional in this reading type for the same reason as `ExecutionReceipt.origin`.
   */
  origin?: ExecutionOrigin;
  location?: string;
  tile?: Readonly<{ x: number; y: number }>;
}>;

type SemanticEvent = Readonly<{
  kind:
    | "snapshot_changed"
    | "execution_state"
    | "connection_state"
    | "lifecycle"
    | "player_input"
    | "stop_all"
    | "body_settled"
    | BodyTrace["category"];
  revision: number;
  activeExecution: ActiveExecution | null;
  reasonCode: string;
  bodyTrace?: BodyTrace;
  /** Mod-authenticated Host-human chat fact, never model-generated text. */
  playerControl?: Readonly<{
    kind: "player_input" | "stop_all";
    controlId: string;
    sourceEventId: string;
    text?: string;
    locale: string;
    issuerPlayerId: string;
  }>;
  /** Mod/game-thread observation after a typed stop control; no Host inference. */
  stopObservation?: Readonly<{
    kind: "body_settled";
    stopId: string;
    sourceEventId: string;
    epoch: number;
  }>;
}>;

export type CompanionPresentationRequest = Readonly<{
  expressionId: string;
  sourceEventId: string;
  text: string;
  locale: string;
  /**
   * The STOP epoch this bubble was admitted under. It is the only ordering claim a presentation
   * makes: a request queued before a stop must not land after it. World revision is deliberately
   * absent — presentation mutates no world state, and no caller can know the Mod's exact current
   * action-transaction revision (see `farmhand-companion-presentation.ts`).
   */
  presentationEpoch: number;
}>;

export type SystemNoticeRequest = Readonly<{
  noticeId: string;
  /**
   * One of the Host-authored lines the game thread knows how to draw. The Mod validates the
   * copy under every key, so this union and `BridgeSession.IsValidSystemNoticeCopy` are the
   * same set: `system.provider.unavailable` is the one member whose text carries third-party
   * bytes, and it is accepted only behind its registered sentence.
   */
  key: SystemNoticeKey;
  text: string;
  locale: string;
}>;

type SystemNoticeReceipt = Readonly<{
  noticeId: string;
  revision: number;
}>;

/**
 * The folded activity states a companion status frame may carry.
 *
 * `connecting` and `disconnected` are deliberately NOT here: they are the Player Host's own readings of the lobby and
 * the one part of the picture a pipe cannot carry, because the pipe belongs to the process whose death they describe.
 * The Mod derives them from SMAPI's peer events; a sender may not claim them.
 */
export type CompanionStatusState = "waiting_model" | "thinking" | "acting" | "idle" | "provider_error" | "terminated";

/** The reasons an attention state may carry; every other state carries the empty reason. */
export type CompanionStatusReason = "provider_error" | "run_terminated";

/**
 * One companion activity frame: the narrowest shape a status dot needs.
 *
 * No action name, no tile, no coordinate, no error text - it is drawn in a corner of a player's farm, so it carries the
 * smallest set of words that surface can use. `statusId` makes replay exact; `sequence` orders frames inside one
 * authenticated connection, and the Mod's own bridge generation orders connections, which is why no generation is here.
 */
export type CompanionStatusRequest = Readonly<{
  statusId: string;
  sequence: number;
  state: CompanionStatusState;
  reasonKey: "" | CompanionStatusReason;
  ttlMs: number;
}>;

/** Host acknowledgement only after its registered listener has synchronously received a native player-control fact. */
type PlayerControlReceipt = Readonly<{
  controlId: string;
  sourceEventId: string;
  status: "accepted";
}>;

export type ActionDescriptorArgument = Readonly<{
  name: string;
  type: string;
  enum?: readonly string[];
  boundedEnumValues?: readonly string[];
  /**
   * What this argument MEANS, in the Mod's own words.
   *
   * The field exists because a single Host-side sentence about a shared argument name cannot be true for every action
   * that takes it. Measured 2026-10-29: `PLAN_TOOL_SLOT_MEANING` said a `slot` is "never a backpack index", and all
   * thirteen actions that take a `slot` read a backpack index - three of them additionally require it to be the held
   * tool. The meaning belongs to the action, so the action's owner states it and it cannot drift from the handler.
   */
  description?: string;
  /**
   * The Mod's own declaration that this argument's value may be ABSENT from a Body Program node, because the body
   * resolves it on the game thread from the arguments that are present (`FarmhandActionArgument.ResolvedAtExecution`).
   *
   * Read rather than tolerated: it is what lets a plan leave out a value it cannot observe - the identity of a target
   * its own earlier node creates - while every other argument stays mandatory. `true` only; the Mod omits the member
   * when it has nothing to declare, so its absence is the claim that the argument is the caller's to supply.
   */
  resolvedAtExecution?: boolean;
  /**
   * The value range the Mod's own acceptance validator enforces for this argument, or absent when it declares none.
   *
   * The tool schema the model is handed must describe the same domain the Mod admits, and this is the Mod's answer:
   * `x`/`y` are 0..1000 for a walk target and -1..1000 for a warp SOURCE tile, `slot` is 0..36, `charge` is 0..5.
   * Before this reached the Host, `game-tools.ts` derived those numbers by PROBING its own predicates
   * (`largestAcceptedWholeNumber`), which made tool assembly depend on provoking refusals and answered with the
   * walk-target floor for `travel`/`enter_exit` - refusing the one tile an edge exit names.
   *
   * `maximum` is absent on its own for an argument whose ceiling is not the Mod's to state (`colorSelection`), and
   * `minLength`/`maxLength` are the same fact for a bounded string.
   */
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
}>;

export type ActionEffectClass = "moves_actor" | "requires_place" | "produces" | "consumes";
export type ActionRegistrationDescriptor = Readonly<{
  arguments?: readonly ActionDescriptorArgument[];
  argumentSchema?: Readonly<
    Record<
      string,
      {
        type: string;
        enum?: readonly string[];
        description?: string;
        resolvedAtExecution?: boolean;
        minimum?: number;
        maximum?: number;
        minLength?: number;
        maxLength?: number;
      }
    >
  >;
  outputFacts?: Readonly<Record<string, string>>;
  resourceTemplate?: Readonly<{ claims: readonly Readonly<{ key: string; value: string }>[] }> | string;
  effect?: "read" | "write";
  evidenceSchema?: string | Readonly<Record<string, unknown>>;
  nativeBinding?: string;
  canonicalCodec?: string;
  /**
   * The Mod's OWN watchdog for this action, in milliseconds: hang protection it already owns (`WatchdogMs` on the
   * Mod's descriptor; the lifecycle actions carry 600s because a night waits on other players, the save and the day
   * start). Published so a dispatch deadline can be sized the way the action was designed to be waited on, instead
   * of one hard-coded number for every action - measured 2026-10-17: `advance_day` went out with a 30s deadline
   * against a 600s watchdog, so it timed out by construction and the failure read as the companion being unable to
   * sleep.
   */
  watchdogMs?: number;
  /**
   * Where the body must already stand, in the Mod's own words, or absent when this action declares no such
   * precondition. Published because one the Mod enforces and never declares can only be learned by being
   * refused: measured 2026-10-25, `enter_exit` refused with `door_out_of_range` from six tiles away.
   *
   * `withinTiles` is ABSENT when the Mod's relation states no distance (its serializer omits nulls), which is never
   * the same statement as zero tiles.
   */
  approach?: Readonly<{ relation: string; withinTiles?: number }>;
  postcondition?: string | Readonly<{ name: string }>;
  /**
   * The snapshot family that supplies this action's targets (`cropTargets`), or absent when the surface declares none.
   *
   * A `BridgeSnapshot` FIELD name, which is why `isValidActionDescriptor` holds it to a lower-camel name rather than
   * to the action-id rule: `move_to_tile` is a snake_case verb phrase and `toolSlots` is a serialized property.
   */
  targetFamily?: string;
  /**
   * The observation binding this action declares - what it reads out of a scene read - or absent when it addresses nothing
   * a scene read names.
   *
   * <p>
   * READ, NOT MERELY TOLERATED. It sat in `KNOWN_ACTION_DESCRIPTOR_KEYS` with no reader on either side
   * (`descriptor-wire-keys.test.ts` said so in its own words until this member got one). What it states is that this
   * action's meaning is BOUND to a scene somebody read, which is why `lookaheadIneligibility` (`body-program-script.ts`)
   * will not compose it ahead of a programme still in flight: the scene it binds to may be gone by the time its node runs.
   * </p>
   */
  sceneTarget?: Readonly<{
    type: string;
    version: number;
    required: boolean;
    requiredProperties: readonly string[];
  }>;
  /**
   * `true` on an action whose effect happens WITHOUT the NPC counter the player would use: the Mod spends the cost and
   * places the result itself instead of opening the shop or menu that owns the transaction (`build_farm_building`
   * deducts the `Data/Buildings` cost and materials and calls `GameLocation.buildStructure`, never Robin's carpenter
   * menu). ABSENT on every action that does go through its counter - the Mod omits the member when it is false - so a
   * reader can tell a counter purchase from one the companion performed on its own.
   *
   * Present-but-`false` is refused: the member is a claim, and the Mod never publishes the opposite of one.
   */
  synthetic?: boolean;
  /**
   * What the action REQUIRES of the world and what it CHANGES, each effect with the seam that observes it
   * (`FarmhandActionEffect`), or the surface's own reason it has none.
   *
   * <p>
   * The four classes are a closed vocabulary because they answer one question - "can my next step depend on this one" -
   * and that is the question a Body Program's edges are made of: `moves_actor` is what a later step may be written on top
   * of, `requires_place` is what it may be waiting for, and `produces`/`consumes` are the resource pair. Read by
   * `body-program-script.ts` (`planActionsFromRegistrations`), which is why it is declared here rather than as a second
   * shape beside this one.
   * </p>
   * <p>
   * The Mod publishes it on the STATIC surface artifact the script compiler reads; the `hello_ack` wire descriptor does
   * not carry it, and the artifact's own validator (`packages/game-action-program/src/descriptors.mjs` `validEffects`)
   * holds every member to the closed sets before this side ever sees it.
   * </p>
   */
  effects?: Readonly<{
    declared: readonly Readonly<{
      class: ActionEffectClass;
      subject: string;
      observedBy: string;
    }>[];
    none?: string;
  }>;
  /**
   * What this action is CALLED and the kinds of thing it acts on - the Mod's own declaration
   * (`FarmhandActionPresentation`), absent on every action that publishes none.
   *
   * <p>
   * READ, NOT MERELY TOLERATED. Both were Host presentation: the label sat in `game-tools.ts`'s presentation table
   * keyed by action id and the kinds sat in the adapter table beside it, so a consumer that builds a tool out of a
   * declaration instead of out of a name it recognizes could not exist. The mount loop reads `label` from here, and
   * the action's own publication decides whether it has one: an absent pair is the statement that this action's tool
   * is still written in its own mount block.
   * </p>
   * <p>
   * THE BOUNDARY. These are FACTS about the action - its name and what it addresses - and the wire carries no SENTENCE
   * a model reads: every tool description is the Host's (`DECLARED_ACTION_TOOL_DESCRIPTIONS` in `game-tools.ts`),
   * because prose about the model's experience of a tool changes for reasons the game knows nothing about. A
   * descriptor that publishes a `description` is therefore refused by `KNOWN_ACTION_DESCRIPTOR_KEYS` rather than
   * ignored, so the member cannot come back as a third spelling of the same fact.
   * </p>
   * <p>
   * THE PAIR TRAVELS TOGETHER. A kinds list with no label is a fact about an action nothing can name, so
   * `isValidActionDescriptor` refuses a descriptor that carries one without the other - and refuses a blank one,
   * because absence is how an action says it publishes no label.
   * </p>
   */
  label?: string;
  targetKinds?: readonly string[];
}>;

export type ActionRegistration = Readonly<{
  actionId: string;
  familyId: string;
  identityVersion: number;
  lifecycle: StardewMaturityTier;
  kind: "execution" | "read_only";
  descriptor?: ActionRegistrationDescriptor;
}>;

export type {
  BodyProgramCandidateRequest,
  BodyProgramEventsRequest,
  BodyProgramEventsResult,
  BodyProgramPriority,
  BodyProgramReprioritizeRequest,
  BodyProgramReprioritizeResult,
  BodyProgramStatusRequest,
  BodyProgramStatusResult,
  BodyProgramStatusSnapshot,
  BodyProgramStopRequest,
  BodyProgramStopResult,
  BodyProgramSubmitResult,
} from "./protocol-body-program.js";
export const MAX_BODY_PROGRAM_NODES = 256;
/** Frozen native-notice bounds, shared with the C# NativeNoticeObserver. */
const MAX_NATIVE_NOTICES = 8;
const MAX_NATIVE_NOTICE_CHARS = 512;
/** Frozen per-node binding-map bound, aligned with the existing C# Core verifier bound of 4. */
export const MAX_BODY_PROGRAM_BINDINGS_PER_NODE = 4;

/**
 * Every node state the Mod's journal can settle a node in, in ONE declaration that also says what each one OWES a reader.
 *
 * The population is the Mod's own `BodyProgramNodeState` (thirteen durable values, `BodyProgramModels.cs`), and it is
 * declared here as a value rather than as thirteen `||` arms for one reason: the state list is what
 * `isBodyProgramNodeState` accepts AND what every reader of a plan row has to answer for, and a rule that says "only a
 * node that STOPPED owes a reason" cannot derive its population from a boolean function's source.
 *
 * `skipped_dependency` and `abandoned` are in it because the journal really settles nodes there: 30 skipped and 1
 * abandoned against ZERO `recovery_required` in one measured run, while the wire projection named nine states and folded
 * both into `recovery_required` - a vocabulary collapse that read as a condition.
 *
 * THE VERDICT IS PART OF THE STATE, not a second list beside it, because a waiter that decided this for itself would be
 * a second authority over the same fact:
 *  - `moving` - not stopped; nothing has ended, so a reader is owed no reason at all.
 *  - `stopped_succeeded` - stopped, and the receipt proved the effect; the effect IS the answer.
 *  - `stopped_without_success` - stopped short of the effect; it owes a reason, and a settlement that named none anywhere
 *    on its row is a defect the reader must be told about (`unknown_reason:<state>`) instead of having quietly passed over.
 *
 * `partially_succeeded` answers `stopped_without_success` rather than a fourth verdict, and the word is exact there: the
 * node did NOT fully succeed, so it owes the reason for the part that did not happen - while its `state` token, which
 * travels verbatim on the same row, is what says it also did something. A fourth verdict would be a second spelling of that
 * distinction in the one place that only needs to know whether a reason is owed.
 */
export const BODY_PROGRAM_NODE_STATE_VERDICTS = Object.freeze({
  pending: "moving",
  awaiting_host_admission: "moving",
  host_admitted: "moving",
  running: "moving",
  succeeded: "stopped_succeeded",
  // Stopped short of the effect - it did PART of it - so it owes the reason for the rest, exactly as a `failed` node does.
  partially_succeeded: "stopped_without_success",
  failed: "stopped_without_success",
  cancelled: "stopped_without_success",
  recovery_required: "stopped_without_success",
  rejected: "stopped_without_success",
  skipped_dependency: "stopped_without_success",
  // Never attempted, and never will be, because the PROGRAMME was abandoned rather than a dependency failing. Its own
  // token because the two causes are different facts: `round85`'s `plan_180` closed three untilled tiles under
  // `skipped_dependency` and every one of them read as a tile to go back for.
  skipped_program_abandoned: "stopped_without_success",
  abandoned: "stopped_without_success",
} as const);
export type BodyProgramNodeState = keyof typeof BODY_PROGRAM_NODE_STATE_VERDICTS;
/** What one node state owes a reader: nothing while it moves, nothing when it succeeded, a reason when it stopped short. */
export type BodyProgramNodeStateVerdict = (typeof BODY_PROGRAM_NODE_STATE_VERDICTS)[BodyProgramNodeState];

/**
 * The same states as an ordered list, DERIVED from the verdicts above so the two cannot disagree about which state a node
 * can be in. A reader that only needs membership uses this; one that needs the reason rule asks the declaration.
 */
export const BODY_PROGRAM_NODE_STATES: readonly BodyProgramNodeState[] = Object.freeze(
  Object.keys(BODY_PROGRAM_NODE_STATE_VERDICTS) as BodyProgramNodeState[],
);

/** What the declaration says about one state - `undefined` for a token it does not name (the Host's own `unknown`). */
export function bodyProgramNodeStateVerdict(state: string): BodyProgramNodeStateVerdict | undefined {
  return Object.hasOwn(BODY_PROGRAM_NODE_STATE_VERDICTS, state)
    ? BODY_PROGRAM_NODE_STATE_VERDICTS[state as BodyProgramNodeState]
    : undefined;
}
/**
 * The states a node may carry `refusalDetail` on: the ones where it settled without succeeding.
 *
 * The same four the Mod's journal permits (`BodyProgramValidation.MayCarryRefusalDetail`), stated over the wire token: a
 * `succeeded` node proves an effect, an in-flight one has refused nothing, and `recovery_required` says why in
 * `recoveryDiagnostic` instead. `partially_succeeded` is in the set because what part of it did NOT happen is a refusal
 * of exactly that kind, one row at a time. A state the Mod allows here and this set does not is a frame the Mod sends
 * and this validator refuses, which `local-stardew-bridge.ts` answers by closing the transport;
 * `tools/check-refusal-detail-state-parity.mjs` derives both sides from those declarations and names the drifting state
 * rather than leaving the disagreement to a live run. Exported so a gate can exercise the real-detail arm on exactly the
 * states the wire permits it, instead of on a second list written in the test.
 */
export const BODY_PROGRAM_REFUSAL_DETAIL_NODE_STATES: ReadonlySet<BodyProgramNodeState> = new Set([
  "failed",
  "cancelled",
  "rejected",
  "partially_succeeded",
]);

/** The Mod's own bound on a refusal detail (`BodyProgramValidation.MaximumNodeRefusalDetailLength`). */
export const MAX_BODY_PROGRAM_REFUSAL_DETAIL_LENGTH = 512;

/** The Mod's own bound on a recovery diagnostic (`BodyProgramValidation.MaximumRecoveryDiagnosticLength`). */
export const MAX_BODY_PROGRAM_RECOVERY_DIAGNOSTIC_LENGTH = 4096;

/**
 * The states a node may carry `evidence` / `postconditionVerification` on: the ones where it PROVED an effect.
 *
 * The wire half of one rule the Mod already states once - `OpenBodyProgramJournalAuthority.TryComplete`'s
 * `provesEffect = outcome is Succeeded or PartiallySucceeded`, which decides both the validation and the assignment
 * (`Evidence = provesEffect ? result.Evidence : null`). `partially_succeeded` is in the set because a `for_each` pass that
 * did forty-five of sixty rows proved those forty-five; `failed`/`cancelled`/`rejected`/`recovery_required` prove nothing and
 * carry the reason instead (ADR-006). A state this set names and the journal forbids, or one it omits and the journal
 * writes, is a frame one side sends and the other refuses.
 */
export const BODY_PROGRAM_PROOF_NODE_STATES: ReadonlySet<BodyProgramNodeState> = new Set([
  "succeeded",
  "partially_succeeded",
]);

/**
 * The Mod's own bound on one proof field, verbatim.
 *
 * `BodyProgramValidation.IsOpaqueTerminalProof` is 1..4096 and control-character free, and it is not a number chosen for
 * this wire: the aggregate a `for_each` pass writes into `Evidence` is built to the same 4096
 * (`RouteReenteringBodyProgramExecutor.MaximumAggregateChars`) and counts the rows it could not fit. A smaller ceiling
 * here would truncate a table that is already whole, which is the drop this field exists to stop.
 */
export const MAX_BODY_PROGRAM_PROOF_LENGTH = 4096;

/**
 * The player's action policy, pushed to a RUNNING Mod.
 *
 * The SAME two denial keys `config.json` carries, holding the same values that `writeStardewModActionPolicyIntoConfig`
 * merges into the document - one shape, two carriers: the file for the next world load, this frame for the world that is
 * already running. The Mod reads them into the `FarmhandActionPolicy` record its own config document binds to, through the
 * bridge's one camelCase codec, so neither side keeps a second schema for the same policy.
 *
 * Only the denial half travels. Consent is deny-by-exception on the Mod's own registration catalog, so a frame can only
 * ever narrow the published action surface - and a push the Mod refuses is answered with an `error` naming the policy,
 * never by silently applying part of it.
 */
export type FarmhandActionPolicyRequest = Readonly<{
  deniedActions: readonly string[];
  deniedActionFamilies: readonly string[];
}>;

/**
 * One card rule as the Mod receives it. The Host has already judged it (`behaviour-hooks.ts`): the point is one of the
 * closed set, the action is cancel-safe body language, the edge is declared and the debounce is above the ping-pong
 * floor. The Mod enforces only the half that needs the world.
 */
export type FarmhandBehaviourHookRequest = Readonly<{
  point: string;
  actionId: string;
  edge: "enter" | "leave";
  debounceMs: number;
}>;

/**
 * The pushed hook table for one world. An EMPTY list is a statement that the card carries no hooks, so a world that had
 * rules and now has none stops scanning rather than keeping stale ones.
 */
export type FarmhandBehaviourHooksRequest = Readonly<{ hooks: readonly FarmhandBehaviourHookRequest[] }>;

/**
 * One observation request.
 *
 * <p>
 * `light: true` asks the Mod for a BODY SYNC instead of a spatial census: the answer is the same `snapshot` frame, with its
 * body and clock read live and its spatial row families reused from the last full observation while that reading is still
 * valid for this world (`ExecutionManager.CreateLightBridgeSnapshot`). ABSENT IS THE FULL OBSERVATION, so every sender that
 * says nothing - the model's own `stardew_observe`, the execute path's stale-snapshot re-take, every fixture - asks exactly
 * what it asked before, and only the pump's ambient look says `light: true`.
 * </p>
 */
export type ObserveRequest = Readonly<{ light?: boolean }>;

/**
 * WHICH observation is being asked for, in one word both ends read.
 *
 * <p>
 * `full` is the census: every `Discover*` family re-read from the live map. `light` is the body sync: the same snapshot
 * frame, its body and clock read live, its row families reused while the last full reading is still valid for this world.
 * The pump's ambient look asks `light` because it is asking "did her situation move"; the model's own `stardew_observe`
 * asks `full` because it is asking "what is in the world". The word is spelled once here so the port, the connection and
 * the wire flag cannot drift apart.
 * </p>
 */
export const OBSERVATION_LOOK = Object.freeze({ full: "full", light: "light" } as const);

/**
 * WHO ASKED, as a closed vocabulary with exactly one authority: this list.
 *
 * <p>
 * MEASURED 2026-12-07 (multiplayer-loop-6fac3d76): one run bought 1,049 observations from a process with six possible
 * callers - the aged pump, the opening pump, the catalog chase, the stale re-take, the model and the launcher - and
 * nothing in the frame could say which. Every attribution after that was a guess, and two of mine were wrong before the
 * day window turned out to be the buyer. The schema carries the same six words and the Mod normalises anything else to
 * `undeclared` rather than refusing the frame, so a billing label can never cost a run its bridge.
 * </p>
 */
export const OBSERVE_ASKERS = Object.freeze([
  "pump_aged",
  "pump_opening",
  "catalog_chase",
  "stale_retake",
  "model",
  "launcher",
] as const);

/** The name one caller uses when it asks. */
export type ObserveAsker = (typeof OBSERVE_ASKERS)[number];

export type ObservationLook = (typeof OBSERVATION_LOOK)[keyof typeof OBSERVATION_LOOK];

export type BridgeMessage =
  | Envelope<"hello", Readonly<{ token: string }>>
  | Envelope<
      "hello_ack",
      Readonly<{
        sessionId: string;
        capabilities: readonly string[];
        catalogRevision: number;
        policyIdentity: FarmhandPolicyIdentity;
        enabledActionIds: readonly string[];
        presentationLocale: string;
        registrations: readonly ActionRegistration[];
        runtimeRole: "farmhand_client" | "native_local_fixture" | "unattested";
        launchGeneration: string | null;
        /**
         * Why this Mod cannot honour an ActionProgram, when it says so on the ack. Absent means it did not say, which
         * the mount gate treats as available (the pre-existing behaviour); present means the Host must not mount the
         * program tools, because advertising a capability the Mod refuses on every call reads as a broken tool rather
         * than an absent one (measured 2026-10-18).
         */
        bodyProgramUnavailableReason?: string | null;
      }>
    >
  | Envelope<"observe_request", ObserveRequest>
  | Envelope<"navigation_read_request", NavigationReadRequest>
  | Envelope<"navigation_read_result", NavigationReadResult>
  | Envelope<"destination_index_request", DestinationIndexRequest>
  | Envelope<"destination_index_result", DestinationIndexResult>
  | Envelope<"data_query_request", DataQueryRequest>
  | Envelope<"data_query_result", DataQueryResult>
  | Envelope<"tile_area_request", TileAreaRequest>
  | Envelope<"tile_area_result", TileAreaResult>
  | Envelope<"player_social_query_request", PlayerSocialQueryRequest>
  | Envelope<"player_social_query_result", PlayerSocialQueryResult>
  | Envelope<"observe_scene_request", ObserveSceneRequest>
  | Envelope<"observe_scene_result", ObserveSceneResult>
  | Envelope<"snapshot", Snapshot>
  | Envelope<
      "catalog_update",
      Readonly<{ catalogRevision: number; policyIdentity: FarmhandPolicyIdentity; enabledActionIds: readonly string[] }>
    >
  | Envelope<"execution_request", ExecutionRequest>
  | Envelope<"body_node_admission_challenge", BodyNodeAdmissionChallenge>
  | Envelope<"body_node_admission_grant", BodyNodeAdmissionGrant>
  | Envelope<"body_node_admission_result", BodyNodeAdmissionResult>
  | Envelope<"execution_receipt_query", ExecutionReceiptQuery>
  | Envelope<"cancel_request", CancelRequestPayload>
  | Envelope<"companion_presentation_request", CompanionPresentationRequest>
  | Envelope<"system_notice_request", SystemNoticeRequest>
  | Envelope<"companion_status_request", CompanionStatusRequest>
  | Envelope<"farmhand_action_policy_request", FarmhandActionPolicyRequest>
  | Envelope<"farmhand_behaviour_hooks_request", FarmhandBehaviourHooksRequest>
  | Envelope<"system_notice_receipt", SystemNoticeReceipt>
  | Envelope<"companion_presentation_receipt", Readonly<{ expressionId: string; presentationEpoch: number }>>
  | Envelope<"player_control_receipt", PlayerControlReceipt>
  | Envelope<"execution_receipt", ExecutionReceipt>
  | Envelope<"program_submit", BodyProgramCandidateRequest>
  | Envelope<"program_submit_result", BodyProgramSubmitResult>
  | Envelope<"program_status", BodyProgramStatusRequest>
  | Envelope<"program_status_result", BodyProgramStatusResult>
  | Envelope<"program_stop", BodyProgramStopRequest>
  | Envelope<"program_stop_result", BodyProgramStopResult>
  | Envelope<"program_reprioritize", BodyProgramReprioritizeRequest>
  | Envelope<"program_reprioritize_result", BodyProgramReprioritizeResult>
  | Envelope<"program_events", BodyProgramEventsRequest>
  | Envelope<"program_events_result", BodyProgramEventsResult>
  | Envelope<"error", Readonly<{ reasonCode: string }>>
  | Envelope<"semantic_event", SemanticEvent>
  | Envelope<"lifecycle", Readonly<{ state: "connected" | "disconnected" | "world_unavailable"; reasonCode: string }>>
  | Envelope<"world_fact", WorldFactPayload>;

const BRIDGE_MESSAGE_TYPES = [
  "hello",
  "hello_ack",
  "observe_request",
  "navigation_read_request",
  "navigation_read_result",
  "destination_index_request",
  "destination_index_result",
  "data_query_request",
  "data_query_result",
  "tile_area_request",
  "tile_area_result",
  "player_social_query_request",
  "player_social_query_result",
  "observe_scene_request",
  "observe_scene_result",
  "snapshot",
  "catalog_update",
  "execution_request",
  "body_node_admission_challenge",
  "body_node_admission_grant",
  "body_node_admission_result",
  "execution_receipt_query",
  "cancel_request",
  "companion_presentation_request",
  // THE STATUS PUSH IS A WIRE TYPE THE HOST REALLY SENDS: `pushCompanionStatus` mints `companion_status_request` envelopes and
  // the schema declares it, so the array that says which types exist on this wire has to name it too - the promotion gate reads
  // this array as the Host's half of that comparison, and its absence was reported as a schema orphan.
  "companion_status_request",
  "system_notice_request",
  "farmhand_action_policy_request",
  "farmhand_behaviour_hooks_request",
  "system_notice_receipt",
  "companion_presentation_receipt",
  "player_control_receipt",
  "execution_receipt",
  "program_submit",
  "program_submit_result",
  "program_status",
  "program_status_result",
  "program_stop",
  "program_stop_result",
  "program_reprioritize",
  "program_reprioritize_result",
  "program_events",
  "program_events_result",
  "error",
  "semantic_event",
  "lifecycle",
  "world_fact",
] as const;

/**
 * Every key a Mod snapshot may carry: the bridge's admission boundary, and the population any consumer of a
 * snapshot must be checked against.
 */
export const SNAPSHOT_KEYS = [
  "revision",
  "location",
  "tile",
  "discoveryRadius",
  "stamina",
  "money",
  "exhausted",
  "actorDispositionKind",
  "actorDispositionDetail",
  "actorDispositionActionOwned",
  "health",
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

export function newEnvelope<
  TType extends BridgeMessage["type"],
  TPayload extends Extract<BridgeMessage, Readonly<{ type: TType }>>["payload"],
>(
  type: TType,
  scope: Scope,
  payload: TPayload,
  correlationId?: string,
  timestampMs?: number,
): Envelope<TType, TPayload>;
/** Build malformed envelopes in protocol validator tests without weakening production validation. */
export function newEnvelope<TType extends BridgeMessage["type"], TPayload>(
  type: TType,
  scope: Scope,
  payload: TPayload,
  correlationId?: string,
  timestampMs?: number,
): Envelope<TType, TPayload>;
export function newEnvelope<TType extends BridgeMessage["type"], TPayload>(
  type: TType,
  scope: Scope,
  payload: TPayload,
  correlationId: string = randomUUID(),
  timestampMs = Date.now(),
): Envelope<TType, TPayload> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    messageId: randomUUID(),
    correlationId,
    timestampMs,
    scope,
    type,
    payload,
  };
}

function validateScope(expected: Scope, actual: Scope): string | null {
  for (const key of Object.keys(expected) as (keyof Scope)[]) {
    if (expected[key] !== actual[key]) return `scope_mismatch:${key}`;
  }
  return null;
}

export function validateEnvelope(value: unknown, expectedScope: Scope, nowMs = Date.now()): string | null {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ["protocolVersion", "messageId", "correlationId", "timestampMs", "scope", "type", "payload"])
    )
  )
    return "invalid_envelope";
  if (value.protocolVersion !== PROTOCOL_VERSION) return "unsupported_protocol_version";
  if (typeof value.messageId !== "string" || !isOpaqueId(value.messageId)) return "invalid_message_id";
  if (typeof value.correlationId !== "string" || !isOpaqueId(value.correlationId)) return "invalid_correlation_id";
  if (
    typeof value.timestampMs !== "number" ||
    !Number.isSafeInteger(value.timestampMs) ||
    Math.abs(nowMs - value.timestampMs) > 5 * 60_000
  )
    return "stale_or_invalid_timestamp";
  if (!isScope(value.scope)) return "invalid_scope";
  if (
    typeof value.type !== "string" ||
    !BRIDGE_MESSAGE_TYPES.includes(value.type as (typeof BRIDGE_MESSAGE_TYPES)[number])
  )
    return "unknown_message_type";
  if (!("payload" in value && isRecord(value.payload))) return "invalid_payload";
  return validateScope(expectedScope, value.scope);
}

export function diagnoseBridgeMessage(value: unknown, expectedScope: Scope, nowMs = Date.now()): string | null {
  const envelopeError = validateEnvelope(value, expectedScope, nowMs);
  if (envelopeError !== null) return envelopeError;
  if (isRecord(value) && value.type === "snapshot" && isRecord(value.payload)) return diagnoseSnapshot(value.payload);
  if (isRecord(value) && value.type === "hello_ack" && isRecord(value.payload)) {
    const faults = helloAckMemberFaults(value.payload);
    return faults.length === 0 ? null : `hello_ack_member:${faults[0]}`;
  }
  if (isRecord(value) && isRecord(value.payload)) {
    const framed = diagnoseFramePayload(value.type, value.payload, {
      validateActiveExecution,
      describeReceipt: describeReceiptRefusalClause,
    });
    if (framed !== null) return framed;
  }
  return validateBridgeMessage(value, expectedScope, nowMs);
}

/** The members a `hello_ack` carries, in the order the contract states them; the reason is the one optional member. */
const HELLO_ACK_KEYS = [
  "sessionId",
  "capabilities",
  "catalogRevision",
  "policyIdentity",
  "enabledActionIds",
  "presentationLocale",
  "registrations",
  "runtimeRole",
  "launchGeneration",
] as const;

/**
 * Which members of a `hello_ack` this frame fails, named.
 *
 * ONE declaration, two readers. `validateBridgeMessage` asks only whether the list is empty - `invalid_hello_ack` is the
 * bounded code the wire contract states for every refusal, and the Mod and the fixtures pin it - while
 * `diagnoseBridgeMessage` names the member a fixer has to look at. Two hand-kept copies of these predicates would be
 * the defect, not the repair.
 *
 * It exists because the refusal had no member: run `round32b` (pin `c0d3ce83`) answered a live cabin hand-off with
 * `bridge_disconnected:invalid_hello_ack` and nothing else - the session id, the capability list, the policy identity,
 * the locale, the key set and all 106 registrations were indistinguishable, so the attach could be neither fixed nor
 * accounted for. `diagnoseSnapshot` already answers this way for the snapshot frame; a handshake deserves the same.
 */
function helloAckMemberFaults(payload: Readonly<Record<string, unknown>>): readonly string[] {
  const faults: string[] = [];
  // The members FIRST and the key set last: a member that is absent fails its own predicate, so it is named by the
  // fact it states rather than by the shape that follows from it, and only an UNKNOWN member reaches the key set.
  if (payload.bodyProgramUnavailableReason !== undefined && !isOpaqueId(payload.bodyProgramUnavailableReason))
    faults.push("bodyProgramUnavailableReason");
  if (!isOpaqueId(payload.sessionId)) faults.push("sessionId");
  if (!isStringArray(payload.capabilities)) faults.push("capabilities");
  if (!isNonNegativeSafeInteger(payload.catalogRevision)) faults.push("catalogRevision");
  if (!isFarmhandPolicyIdentity(payload.policyIdentity)) faults.push("policyIdentity");
  if (!isUniqueOpaqueIdArray(payload.enabledActionIds)) faults.push("enabledActionIds");
  if (!isBcp47Locale(payload.presentationLocale)) faults.push("presentationLocale");
  if (!isValidRuntimeAttestation(payload.runtimeRole, payload.launchGeneration)) faults.push("runtimeAttestation");
  if (!Array.isArray(payload.registrations)) faults.push("registrations");
  else if (payload.registrations.length === 0 || payload.registrations.length > 128)
    faults.push("registrations.length");
  else {
    const refused = payload.registrations.findIndex((item) => !isValidActionRegistration(item));
    if (refused >= 0) faults.push(`registrations.${registrationName(payload.registrations[refused], refused)}`);
    else if (new Set(payload.registrations.map((item) => item.actionId)).size !== payload.registrations.length)
      faults.push("registrations.actionId");
  }
  if (
    !(
      hasExactKeys(payload, [...HELLO_ACK_KEYS]) ||
      hasExactKeys(payload, [...HELLO_ACK_KEYS, "bodyProgramUnavailableReason"])
    )
  )
    faults.push("keySet");
  return faults;
}

/** One refused registration's own name, so the refusal identifies the action instead of its position alone. */
function registrationName(item: unknown, index: number): string {
  return isRecord(item) && typeof item.actionId === "string" && isOpaqueId(item.actionId)
    ? item.actionId
    : `[${index}]`;
}

/** The companion status frame's own lifetime ceiling, in milliseconds; the same bound the Mod enforces. */
export const COMPANION_STATUS_MAX_TTL_MS = 120_000; // policy-anchor: integrations/stardew/CompanionStatus.cs

/**
 * Whether a value is one of the six activity states a status frame may carry.
 *
 * A switch rather than a list: the union above is the declaration, and this is the runtime reading of that same set, so
 * there is no second spelling for a later reader to keep in step.
 */
function isCompanionStatusState(value: unknown): value is CompanionStatusState {
  return (
    value === "waiting_model" ||
    value === "thinking" ||
    value === "acting" ||
    value === "idle" ||
    value === "provider_error" ||
    value === "terminated"
  );
}

/** The reason a state requires, or the empty reason when it requires none - one fact, one spelling. */
function isCompanionStatusReason(state: unknown, reason: unknown): boolean {
  if (state === "provider_error") return reason === "provider_error";
  if (state === "terminated") return reason === "run_terminated";
  return reason === "";
}

/**
 * The four-field shape of one behaviour-hooks table: an array of rules, each with a point, an action id, an edge and a
 * positive integer debounce. The VOCABULARY is not judged here - `behaviour-hooks.ts` owns that, because it is a judgement
 * about the Mod's published surface and a protocol validator has no business reading one.
 */
function isBehaviourHooksPayload(payload: Readonly<Record<string, unknown>>): boolean {
  if (!hasExactKeys(payload, ["hooks"]) || !Array.isArray(payload.hooks)) return false;
  for (const hook of payload.hooks as readonly unknown[]) {
    if (typeof hook !== "object" || hook === null) return false;
    const rule = hook as Record<string, unknown>;
    if (!hasExactKeys(rule, ["point", "actionId", "edge", "debounceMs"])) return false;
    if (typeof rule["point"] !== "string" || !isOpaqueId(rule["point"])) return false;
    if (typeof rule["actionId"] !== "string" || !isOpaqueId(rule["actionId"])) return false;
    if (rule["edge"] !== "enter" && rule["edge"] !== "leave") return false;
    if (!Number.isSafeInteger(rule["debounceMs"]) || (rule["debounceMs"] as number) <= 0) return false;
  }
  return true;
}

export function validateBridgeMessage(value: unknown, expectedScope: Scope, nowMs = Date.now()): string | null {
  const envelopeError = validateEnvelope(value, expectedScope, nowMs);
  if (envelopeError !== null) return envelopeError;
  const message = value as BridgeMessage;
  const payload = message.payload as Record<string, unknown>;
  if (
    message.type === "body_node_admission_challenge" ||
    message.type === "body_node_admission_grant" ||
    message.type === "body_node_admission_result"
  ) {
    try {
      serializeBounded(message);
    } catch (error) {
      return error instanceof Error ? error.message : "message_not_serializable";
    }
  }
  switch (message.type) {
    case "hello":
      return hasExactKeys(payload, ["token"]) && validToken(payload.token) ? null : "invalid_hello_token";
    case "hello_ack":
      // One declaration, two readers: this arm asks only whether the list is empty, because `invalid_hello_ack` is the
      // bounded code the wire contract states for every refusal, while `diagnoseBridgeMessage` names the member.
      return helloAckMemberFaults(payload).length === 0 ? null : "invalid_hello_ack";
    case "observe_request":
      // ONE optional member, and its absence is the full census every existing sender asks for. `hasExactKeysOrOptional`
      // keeps both properties a shape that grew a field must keep: the required set is exact (so an unknown member is still
      // refused) and the allowance is enumerated rather than implied.
      // ONE optional member, and its absence is the full census every existing sender asks for. `hasExactKeysOrOptional`
      // keeps both properties a shape that grew a field must keep: the required set is exact (so an unknown member is still
      // refused) and the allowance is enumerated rather than implied.
      return hasExactKeysOrOptional(payload, [], ["light"]) &&
        (payload.light === undefined || typeof payload.light === "boolean")
        ? null
        : "invalid_observe_request";
    case "navigation_read_request":
      return validateNavigationReadRequest(payload);
    case "navigation_read_result":
      return validateNavigationReadResult(payload);
    case "destination_index_request":
      return validateDestinationIndexRequest(payload);
    case "destination_index_result":
      return validateDestinationIndexResult(payload);
    case "data_query_request":
      return validateDataQueryRequest(payload);
    case "data_query_result":
      return validateDataQueryResult(payload);
    case "tile_area_request":
      return validateTileAreaRequest(payload);
    case "tile_area_result":
      return validateTileAreaResult(payload);
    case "player_social_query_request":
      return validatePlayerSocialQueryRequest(payload);
    case "player_social_query_result":
      return validatePlayerSocialQueryResult(payload);
    case "observe_scene_request":
      return validateObserveSceneRequest(payload);
    case "observe_scene_result":
      return validateObserveSceneResult(payload);
    case "snapshot":
      return validateSnapshot(payload);
    case "catalog_update":
      return hasExactKeys(payload, ["catalogRevision", "policyIdentity", "enabledActionIds"]) &&
        isNonNegativeSafeInteger(payload.catalogRevision) &&
        isFarmhandPolicyIdentity(payload.policyIdentity) &&
        isUniqueOpaqueIdArray(payload.enabledActionIds)
        ? null
        : "invalid_catalog_update";
    case "execution_request":
      return validateExecutionRequestEnvelope(payload);
    case "execution_receipt_query":
      return hasExactKeys(payload, ["requestId", "idempotencyKey"]) &&
        isOpaqueId(payload.requestId) &&
        isOpaqueId(payload.idempotencyKey)
        ? null
        : "invalid_execution_receipt_query";
    case "cancel_request": {
      const cancelEpoch = payload.cancelEpoch;
      return hasExactKeys(payload, ["requestId", "executionId", "cancelId", "cancelEpoch", "reasonCode"]) &&
        isOpaqueId(payload.requestId) &&
        isOpaqueId(payload.executionId) &&
        isOpaqueId(payload.cancelId) &&
        Number.isSafeInteger(cancelEpoch) &&
        (cancelEpoch as number) >= 1 &&
        isReasonCode(payload.reasonCode)
        ? null
        : "invalid_cancel_request";
    }
    case "companion_presentation_request": {
      const presentationEpoch = payload.presentationEpoch;
      if (typeof presentationEpoch !== "number" || !Number.isSafeInteger(presentationEpoch) || presentationEpoch < 0)
        return "invalid_companion_presentation_request";
      return hasExactKeys(payload, ["expressionId", "sourceEventId", "text", "locale", "presentationEpoch"]) &&
        isOpaqueId(payload.expressionId) &&
        isOpaqueId(payload.sourceEventId) &&
        typeof payload.text === "string" &&
        payload.text.trim().length > 0 &&
        payload.text.length <= MAX_COMPANION_PRESENTATION_TEXT_CHARS &&
        isBcp47Locale(payload.locale)
        ? null
        : "invalid_companion_presentation_request";
    }
    case "system_notice_request":
      return hasExactKeys(payload, ["noticeId", "key", "text", "locale"]) &&
        isOpaqueId(payload.noticeId) &&
        (payload.key === "system.stop.active_turn_cancelled" ||
          payload.key === "system.stop.queued_turn_cancelled" ||
          payload.key === "system.stop.no_active_turn") &&
        typeof payload.text === "string" &&
        payload.text.trim().length > 0 &&
        payload.text.length <= 256 &&
        isBcp47Locale(payload.locale)
        ? null
        : "invalid_system_notice_request";
    case "farmhand_behaviour_hooks_request":
      // THE SHAPE ONLY, in a named predicate: this arm is one call so the validator's own complexity stays where the
      // baseline froze it, and the judgement about which words are legal still lives in one place (`behaviour-hooks.ts`).
      return isBehaviourHooksPayload(payload) ? null : "invalid_farmhand_behaviour_hooks_request";
    case "farmhand_action_policy_request":
      // Two keys, and the same two the config document carries. Each list is identifier-shaped and may be empty (the
      // catalogue's default consent set). No length is imposed beyond the frame's own byte bound: the population is the
      // Mod's registration catalog, which grows, and a second cap here would be a number no code derives from.
      return hasExactKeys(payload, ["deniedActions", "deniedActionFamilies"]) &&
        isOpaqueIdList(payload.deniedActions) &&
        isOpaqueIdList(payload.deniedActionFamilies)
        ? null
        : "invalid_farmhand_action_policy_request";
    case "system_notice_receipt":
      return hasExactKeys(payload, ["noticeId", "revision"]) &&
        isOpaqueId(payload.noticeId) &&
        Number.isSafeInteger(payload.revision) &&
        (payload.revision as number) >= 0
        ? null
        : "invalid_system_notice_receipt";
    case "companion_presentation_receipt": {
      const presentationEpoch = payload.presentationEpoch;
      if (typeof presentationEpoch !== "number" || !Number.isSafeInteger(presentationEpoch) || presentationEpoch < 0)
        return "invalid_companion_presentation_receipt";
      return hasExactKeys(payload, ["expressionId", "presentationEpoch"]) && isOpaqueId(payload.expressionId)
        ? null
        : "invalid_companion_presentation_receipt";
    }
    case "player_control_receipt":
      return hasExactKeys(payload, ["controlId", "sourceEventId", "status"]) &&
        isOpaqueId(payload.controlId) &&
        isOpaqueId(payload.sourceEventId) &&
        payload.status === "accepted"
        ? null
        : "invalid_player_control_receipt";
    case "execution_receipt":
      return validateReceipt(payload);
    case "body_node_admission_challenge":
      return validateBodyNodeAdmissionChallenge(payload);
    case "body_node_admission_grant":
      return validateBodyNodeAdmissionGrant(payload);
    case "body_node_admission_result":
      return validateBodyNodeAdmissionResult(payload);
    case "program_submit":
      return validateBodyProgramCandidateRequest(payload);
    case "program_submit_result":
      return validateBodyProgramSubmitResult(payload);
    case "program_status":
      return hasExactKeys(payload, ["programId"]) && isOpaqueId(payload.programId)
        ? null
        : "invalid_body_program_request";
    case "program_status_result":
      return validateBodyProgramStatusResult(payload);
    case "program_stop":
    case "program_reprioritize":
      return validateBodyProgramControlRequest(message.type, payload);
    case "program_stop_result":
      return validateBodyProgramStopResult(payload);
    case "program_reprioritize_result":
      return validateBodyProgramReprioritizeResult(payload);
    case "program_events":
      return hasExactKeys(payload, ["programId", "cursor", "pageSize"]) &&
        isOpaqueId(payload.programId) &&
        isNonNegativeSafeInteger(payload.cursor) &&
        Number.isSafeInteger(payload.pageSize) &&
        (payload.pageSize as number) >= 1 &&
        (payload.pageSize as number) <= 32
        ? null
        : "invalid_body_program_request";
    case "program_events_result":
      return validateBodyProgramEventsResult(payload);
    case "error":
      return hasExactKeys(payload, ["reasonCode"]) && isReasonCode(payload.reasonCode) ? null : "invalid_error";
    case "semantic_event":
      return validateSemanticEvent(payload, validateActiveExecution);
    case "lifecycle":
      return hasExactKeys(payload, ["state", "reasonCode"]) &&
        (payload.state === "connected" || payload.state === "disconnected" || payload.state === "world_unavailable") &&
        isReasonCode(payload.reasonCode)
        ? null
        : "invalid_lifecycle";
    case "world_fact":
      return validateWorldFact(payload);
    case "companion_status_request": {
      const sequence = payload.sequence;
      const ttlMs = payload.ttlMs;
      return hasExactKeys(payload, ["statusId", "sequence", "state", "reasonKey", "ttlMs"]) &&
        isOpaqueId(payload.statusId) &&
        Number.isSafeInteger(sequence) &&
        (sequence as number) >= 1 &&
        isCompanionStatusState(payload.state) &&
        isCompanionStatusReason(payload.state, payload.reasonKey) &&
        Number.isSafeInteger(ttlMs) &&
        (ttlMs as number) >= 0 &&
        (ttlMs as number) <= COMPANION_STATUS_MAX_TTL_MS
        ? null
        : "invalid_companion_status_request";
    }
    default:
      return assertNever(message);
  }
}

export { validateBodyNodeAdmissionPayload };

const OBSERVE_SCENE_KINDS = new Set([
  "npc",
  "chest",
  "crop",
  "tree",
  "animal",
  "forage",
  "door",
  "machine",
  "water_source",
  "weed",
  "stone",
  "debris",
  "artifact_spot",
]);
const OBSERVE_SCENE_DIRECTIONS = new Set(["North", "South", "East", "West", "CurrentTile"]);
const SCENE_GROUND_KINDS = new Set(["grass", "dirt", "stone", "wood", "other"]);
const OBSERVE_SCENE_VOCABULARY_RULES: ObserveSceneVocabularyRules = Object.freeze({
  kinds: OBSERVE_SCENE_KINDS,
  directions: OBSERVE_SCENE_DIRECTIONS,
  groundKinds: SCENE_GROUND_KINDS,
  truncationReasons: new Set<string>(OBSERVE_SCENE_TRUNCATION_REASON_VALUES),
});

export function validateObserveSceneResult(value: Record<string, unknown>): string | null {
  return validateObserveSceneResultWithRules(value, OBSERVE_SCENE_VOCABULARY_RULES);
}

export function isValidObserveSceneResult(value: unknown): value is ObserveSceneResult {
  return isRecord(value) && validateObserveSceneResult(value) === null;
}

/**
 * What one row of the execution-request declaration decides.
 *
 * `field` and `shape` are what a refusal points at, and `refusal` is the code it returns. The codes are the ones this
 * validator has always returned, word for word, because a validator that stops saying which field it rejected is worse
 * than a long one. `violated` is the same reading with that one fact broken, so a test walks the rows instead of
 * trusting them; `execution-request-declaration.test.ts` does exactly that, one row at a time.
 */
export type ExecutionRequestRequirement = Readonly<{
  field: string;
  shape: string;
  refusal: string;
  /**
   * The exact argument names this row pins, for the rows that pin a set.
   *
   * `field` and `shape` describe the row to a READER; this is the same fact as data, so a gate that compares the Host's
   * demand against the Mod's published `argumentSchema` reads a key list instead of parsing a sentence.
   */
  argumentNames?: readonly string[];
  /**
   * The names in `argumentNames` the caller may OMIT, because the Mod's own row declares the body resolves them at
   * execution (`FarmhandActionArgument.ResolvedAtExecution`).
   *
   * <p>
   * WHY THE HOST CARRIES THIS AT ALL. A value the body mints on the game thread from the live tile is not the caller's to
   * supply, and the Mod's parser already says so (`BridgeProtocol.HasExecutionArgumentShape` reads the declaration). The
   * Host's own table still demanded the key, so a `water_crop` that named its tile and left the crop to the executor was
   * refused `invalid_args` before it left the Host - a wire that refused what its own argument description tells the
   * caller to do ("OMIT IT: the body mints it from the LIVE tile").
   * </p>
   * <p>
   * THIS LIST IS A COPY AND IS HELD TO ITS AUTHORITY. `validateExecutionRequest` receives the payload and the snapshot
   * only - the catalogue arrives on `hello_ack` and lives on the integration state, which this validator is never handed -
   * so the flags cannot be read here at run time. `protocol-catalog-agreement.test.ts` therefore compares these names with
   * the generated artifact's own `resolvedAtExecution` flags in BOTH directions over the whole table: a row that permits
   * an omission the catalogue does not declare is red, and so is an action whose catalogue row declares one and whose
   * Host row still demands the key. A fifth action that declares the flag fails there by name instead of shipping.
   * </p>
   */
  resolvableArguments?: readonly string[];
  /**
   * The whole-number range this row pins, for the rows that pin one.
   *
   * The range used to exist only inside the predicate and the prose `shape`, so every surface that had to state the same
   * argument again - the tool schema the model reads, the plan example it copies - wrote the bounds a second time, and a
   * second copy of a range the validator enforces is a disagreement waiting for someone to change one of them.
   */
  integerBound?: ExecutionRequestIntegerBound;
  isMet: (reading: ExecutionRequestReading) => boolean;
  violated: (reading: ExecutionRequestReading) => ExecutionRequestReading;
}>;

/** One whole-number argument and the range the wire accepts for it, as data rather than as a sentence. */
export type ExecutionRequestIntegerBound = Readonly<{
  argument: string;
  minimum: number;
  /** `null` is no ceiling, which is not the same as a ceiling nobody wrote down. */
  maximum: number | null;
}>;

/**
 * The payload under judgement, plus the two facts a row may consult beyond it.
 *
 * `args` is the payload's own `args` read as a key set. The `invalid_args` envelope row refuses a payload whose `args` is
 * not a record before any argument row is reached, so the empty object left here for an unreadable `args` is never the
 * reason a row agrees.
 */
export type ExecutionRequestReading = Readonly<{
  request: Readonly<Record<string, unknown>>;
  args: Readonly<Record<string, unknown>>;
  snapshot: Snapshot;
  nowMs: number;
  /**
   * The per-action deadline windows the `deadlineMs` row is judged against.
   *
   * A field rather than a closure over the module constant for the same reason `nowMs` is one: the row's own test has to
   * be able to state a DIFFERENT declaration (a 300 s window, an action the declaration does not carry) or it can only
   * ever confirm today's table against itself. Every reading `executionRequestReading` builds carries
   * `EXECUTION_REQUEST_DEADLINE_WINDOWS`.
   */
  deadlineWindows: Readonly<Record<string, number>>;
}>;

function requirement(
  field: string,
  shape: string,
  refusal: string,
  isMet: ExecutionRequestRequirement["isMet"],
  violated: ExecutionRequestRequirement["violated"],
  argumentNames?: readonly string[],
  integerBound?: ExecutionRequestIntegerBound,
  resolvableArguments?: readonly string[],
): ExecutionRequestRequirement {
  return Object.freeze({
    field,
    shape,
    refusal,
    ...(argumentNames === undefined ? {} : { argumentNames }),
    ...(integerBound === undefined ? {} : { integerBound }),
    ...(resolvableArguments === undefined ? {} : { resolvableArguments }),
    isMet,
    violated,
  });
}

/** The reading with one argument value replaced, in the payload as well as in the key set the rows read. */
function withArg(name: string, value: unknown): ExecutionRequestRequirement["violated"] {
  return (reading) => {
    const args = { ...reading.args, [name]: value };
    return { ...reading, args, request: { ...reading.request, args } };
  };
}

/** The reading with one required argument REMOVED: the smallest faithful violation of an exact key set. */
function withoutArg(name: string): ExecutionRequestRequirement["violated"] {
  return (reading) => {
    const args = Object.fromEntries(Object.entries(reading.args).filter(([key]) => key !== name));
    return { ...reading, args, request: { ...reading.request, args } };
  };
}

/** The one construction of a reading: the payload, its own `args` as a key set, and the facts a row may consult. */
export function executionRequestReading(
  request: Readonly<Record<string, unknown>>,
  snapshot: Snapshot,
  nowMs: number,
  deadlineWindows: Readonly<Record<string, number>> = EXECUTION_REQUEST_DEADLINE_WINDOWS,
): ExecutionRequestReading {
  return { request, args: isRecord(request.args) ? request.args : {}, snapshot, nowMs, deadlineWindows };
}

/** The exact argument set the action's own Mod-side wire parser pins (`BridgeProtocol.ExecutionArgumentProperties`). */
function exactArgs(names: readonly string[], refusal: string): ExecutionRequestRequirement {
  return requirement(
    "args",
    names.length === 0 ? "no arguments at all" : `exactly [${names.join(", ")}] and nothing else`,
    refusal,
    (reading) => hasExactKeys(reading.args, names),
    names.length === 0 ? withArg("unexpected", true) : withoutArg(names[0] ?? ""),
    names,
  );
}

/**
 * The argument set the Mod's parser pins, EXCEPT the names its own row declares the body resolves at execution.
 *
 * <p>
 * ONE ROW, TWO ANSWERS, AND ONLY ONE OF THEM IS PERMISSION. A name in `resolvable` may be absent - the handler mints it
 * on the game thread from the arguments that are there - while every other name stays mandatory and every name outside
 * the list stays forbidden. The refusal is `invalid_args` for both halves, because that is the code this validator has
 * always answered a wrong `args` set with; what differs is which set is wrong.
 * </p>
 * <p>
 * THE VIOLATION REMOVES A NAME THAT CANNOT BE OMITTED. `execution-request-declaration.test.ts` breaks each row and
 * requires the refusal, so the row it breaks must be the required half: taking out a resolvable name would leave the row
 * met and the test would be checking nothing.
 * </p>
 */
function exactArgsExceptResolved(
  names: readonly string[],
  resolvable: readonly string[],
  refusal: string,
): ExecutionRequestRequirement {
  const required = names.filter((name) => !resolvable.includes(name));
  return requirement(
    "args",
    `exactly [${names.join(", ")}] and nothing else, except [${resolvable.join(", ")}] which the body resolves at execution`,
    refusal,
    (reading) => hasExactKeysOrOptional(reading.args, required, resolvable),
    required.length === 0 ? withArg("unexpected", true) : withoutArg(required[0] ?? ""),
    names,
    undefined,
    resolvable,
  );
}

/** `args.x`/`args.y` as a walkable tile: the in-map range, not the warp-source range. */
function tileRow(refusal: string): ExecutionRequestRequirement {
  return requirement(
    "args.x, args.y",
    "a tile inside the map",
    refusal,
    (reading) => isTileCoordinate(reading.args.x) && isTileCoordinate(reading.args.y),
    withArg("x", -1),
  );
}

/**
 * `args.x`/`args.y` as a WARP SOURCE.
 *
 * A map declares an edge exit with its source outside the grid (`-1 53 BusStop 42 23`) and `snapshot.warps[]` publishes
 * exactly that source, so requiring an in-map tile here refused the very exit the snapshot had just advertised: the model
 * copied `{sourceX, sourceY}` and the Host answered `invalid_warp_source`. `isWarpSourceCoordinate` is this side's one
 * declaration of that range and is already what the `warps` rows are validated with, so reading and asking agree.
 */
function warpSourceRow(refusal: string): ExecutionRequestRequirement {
  return requirement(
    "args.x, args.y",
    "a warp source, which may sit at -1 on a boundary axis",
    refusal,
    (reading) => isWarpSourceCoordinate(reading.args.x) && isWarpSourceCoordinate(reading.args.y),
    withArg("x", -2),
  );
}

/** `args.slot`: a backpack slot. */
function slotRow(refusal: string): ExecutionRequestRequirement {
  return requirement(
    "args.slot",
    "a backpack slot",
    refusal,
    (reading) => isToolSlot(reading.args.slot),
    withArg("slot", 99),
  );
}

/**
 * `args.expectedTargetId`: the opaque id a snapshot family published, or nothing where the row's body mints it.
 *
 * `executionResolved` is the SAME list the action's argument row permits to be absent (`exactArgsExceptResolved`), passed
 * here so the two halves of one action's declaration cannot disagree: the key may be missing exactly where the body
 * resolves it, and a value that IS sent is still held to an opaque id either way - a caller who states one gets it
 * compared by the handler.
 */
function targetRow(refusal: string, executionResolved: readonly string[] = []): ExecutionRequestRequirement {
  const optional = executionResolved.includes("expectedTargetId");
  return requirement(
    "args.expectedTargetId",
    optional
      ? "an opaque target id the snapshot published, or none: the body mints it from the live tile"
      : "an opaque target id the snapshot published",
    refusal,
    (reading) => (optional && reading.args.expectedTargetId === undefined) || isOpaqueId(reading.args.expectedTargetId),
    withArg("expectedTargetId", "not an id"),
  );
}

/** `args.expectedQualifiedItemId`: the item's own wire identity, non-empty. */
function itemRow(refusal: string): ExecutionRequestRequirement {
  return requirement(
    "args.expectedQualifiedItemId",
    "the item's own wire identity",
    refusal,
    (reading) =>
      typeof reading.args.expectedQualifiedItemId === "string" && reading.args.expectedQualifiedItemId.length > 0,
    withArg("expectedQualifiedItemId", ""),
  );
}

/** The same, at the ceiling the action's own Mod-side handler also enforces. */
function boundedItemRow(refusal: string, maxLength: number): ExecutionRequestRequirement {
  return requirement(
    "args.expectedQualifiedItemId",
    `the item's own wire identity, at most ${maxLength} characters`,
    refusal,
    (reading) => isBoundedNonEmptyString(reading.args.expectedQualifiedItemId, maxLength),
    withArg("expectedQualifiedItemId", ""),
  );
}

/**
 * The same, for an action that does not need the item NAMED: the body reads it off the live target
 * (`resolvedAtExecution`) and compares it only when the caller sends one.
 *
 * <p>
 * One row needs it: `harvest_crop` answers for every crop tile, and only the hand-picked half has an item a caller can
 * promise - a scythe-method crop's produce leaves the plant as ground debris and a dead crop drops nothing, which is why
 * `cropTargets` publishes `qualifiedHarvestItemId` for neither. A required id would have made those two states
 * unwritable from the same reading the grab crop is written from.
 * </p>
 */
function optionalBoundedItemRow(refusal: string, maxLength: number): ExecutionRequestRequirement {
  return requirement(
    "args.expectedQualifiedItemId",
    `the item's own wire identity, at most ${maxLength} characters, or none: the body reads it off the live target`,
    refusal,
    (reading) =>
      reading.args.expectedQualifiedItemId === undefined ||
      isBoundedNonEmptyString(reading.args.expectedQualifiedItemId, maxLength),
    withArg("expectedQualifiedItemId", ""),
  );
}

/** The same, as the engine's qualified form `(prefix)id`. */
function qualifiedItemRow(refusal: string): ExecutionRequestRequirement {
  return requirement(
    "args.expectedQualifiedItemId",
    "the engine's qualified item id, `(prefix)id`",
    refusal,
    (reading) => isQualifiedItemId(reading.args.expectedQualifiedItemId),
    withArg("expectedQualifiedItemId", "Carrot"),
  );
}

/**
 * The same, pinned to the ONE item the action places.
 *
 * A fence, a crab pot and a bait pot are placed from a specific carried item, so the wire names it and the Host refuses
 * any other: a request that reached the Mod with a different stack would place something the caller did not ask for.
 */
function pinnedItemRow(refusal: string, qualifiedItemId: string): ExecutionRequestRequirement {
  return requirement(
    "args.expectedQualifiedItemId",
    `the pinned item \`${qualifiedItemId}\``,
    refusal,
    (reading) => reading.args.expectedQualifiedItemId === qualifiedItemId,
    withArg("expectedQualifiedItemId", ``),
  );
}

/** `args.<name>` as an opaque id. */
function opaqueArgRow(name: string, refusal: string): ExecutionRequestRequirement {
  return requirement(
    `args.${name}`,
    "an opaque id",
    refusal,
    (reading) => isOpaqueId(reading.args[name]),
    withArg(name, "not an id"),
  );
}

/** `args.<name>` as a whole number in `[minimum, maximum]`, where a null `maximum` is no ceiling. */
function integerRow(
  name: string,
  minimum: number,
  maximum: number | null,
  refusal: string,
): ExecutionRequestRequirement {
  return requirement(
    `args.${name}`,
    maximum === null ? `a whole number of at least ${minimum}` : `a whole number from ${minimum} to ${maximum}`,
    refusal,
    (reading) =>
      Number.isSafeInteger(reading.args[name]) &&
      (reading.args[name] as number) >= minimum &&
      (maximum === null || (reading.args[name] as number) <= maximum),
    withArg(name, minimum - 1),
    undefined,
    Object.freeze({ argument: name, minimum, maximum }),
  );
}

/** `args.<name>` as a non-empty string of at most `maxLength` characters. */
function boundedTextRow(name: string, maxLength: number, refusal: string): ExecutionRequestRequirement {
  return requirement(
    `args.${name}`,
    `a non-empty string of at most ${maxLength} characters`,
    refusal,
    (reading) => isBoundedNonEmptyString(reading.args[name], maxLength),
    withArg(name, ""),
  );
}

/**
 * `args.text` as the action's ONLY argument.
 *
 * One row and not two, because here the arguments are one field: the key set, the blankness and the ceiling are that
 * field's shape, and all three are refused under the same code.
 */
function textOnlyRow(maxLength: number): ExecutionRequestRequirement {
  return requirement(
    "args.text",
    `the only argument, a non-blank string of at most ${maxLength} characters`,
    "invalid_execution_request",
    (reading) =>
      hasExactKeys(reading.args, ["text"]) &&
      typeof reading.args.text === "string" &&
      reading.args.text.trim().length > 0 &&
      reading.args.text.length <= maxLength,
    withArg("text", ""),
    ["text"],
  );
}

/** The `{x, y, expectedTargetId}` shape, refused under the one code the action's own handler names. */
function tileAndTarget(
  refusal: string,
  executionResolved: readonly string[] = [],
): readonly ExecutionRequestRequirement[] {
  return [tileRow(refusal), targetRow(refusal, executionResolved)];
}

/** The `{slot, x, y, expectedTargetId}` shape. */
function toolTileAndTarget(
  refusal: string,
  executionResolved: readonly string[] = [],
): readonly ExecutionRequestRequirement[] {
  return [slotRow(refusal), tileRow(refusal), targetRow(refusal, executionResolved)];
}

/** The `{x, y, expectedQualifiedItemId, expectedTargetId}` shape. */
function tileItemAndTarget(
  refusal: string,
  item: ExecutionRequestRequirement,
  executionResolved: readonly string[] = [],
): readonly ExecutionRequestRequirement[] {
  return [tileRow(refusal), item, targetRow(refusal, executionResolved)];
}

/** The `{slot, x, y, expectedQualifiedItemId, expectedTargetId}` shape. */
function toolTileItemAndTarget(
  refusal: string,
  item: ExecutionRequestRequirement,
  executionResolved: readonly string[] = [],
): readonly ExecutionRequestRequirement[] {
  return [slotRow(refusal), tileRow(refusal), item, targetRow(refusal, executionResolved)];
}

/**
 * The most arguments an execution request may carry, whatever its action takes.
 *
 * The wire layer held this bound anonymously - `Object.keys(value.args).length <= 8` inside the envelope expression - and
 * a bound written inside an `&&` is a bound nobody can find. It is declared here and named by the row below. Which
 * arguments an action takes is that action's own row list, and every one of those sets is smaller than this ceiling: what
 * this row says is how many arguments a frame may carry before the frame is no longer the shape of an execution request.
 *
 * Because it fires before the action's exact-set row, a nine-argument payload is now refused `invalid_args` where the
 * actions whose exact-set row carries `invalid_execution_request` used to answer with that code. The count is the
 * envelope's fact and the names are the action's, so the more specific code is the one that belongs to the payload.
 */
export const EXECUTION_REQUEST_ARGUMENT_CEILING = 8;

/**
 * The deadline window this validator admits for each action: the Mod's own declaration, one entry per action.
 *
 * The ceiling this replaces was chosen by NAME, inside the `deadlineMs` row:
 *
 *   `action === "navigate_to_destination" || action === "sleep" ? 600_000 : 60_000`
 *
 * Every other action was therefore capped at 60 s, while `game-tools.ts` sizes the same request's deadline from the
 * watchdog the Mod PUBLISHES for that action (`descriptor.watchdogMs`, clamped to the bridge's 600 s maximum). Two
 * Host files disagreeing about one number, at the point of refusal, with neither side named: an action whose Mod window
 * is longer than a minute but whose id is not one of those two literals was refused `invalid_deadline` before the game
 * ever saw the request, and the only place that could have said why was a `||` between two strings.
 *
 * The owner is the Mod. `FarmhandActionDeadlineAdmission.WindowMs`
 * (`integrations/stardew/src/Core/Policy/FarmhandActionDeadlineWindow.cs`) bounds a request with that action's own
 * `WatchdogMs`, and `action-deadline-windows.v1.json` publishes the result of that rule for every registered action.
 * This table is that declaration on the Host side, in the artifact's own order so the two can be read side by side, and
 * `execution-request-deadline-window.test.ts` holds it equal to the artifact in BOTH directions: a window the Mod
 * lengthens without this table following is red there and named, which is what the name list it replaced could never
 * be - it would have kept answering 60 s, silently, forever.
 *
 * WHY AN ACTION THIS TABLE DOES NOT CARRY IS REFUSED RATHER THAN GIVEN A DEFAULT. The Mod has such a number
 * (`FarmhandActionDeadlineAdmission.UnpublishedActionWindowMs`, the ordinary 60 s) and it is the window of an action
 * that publishes NO watchdog. An action the artifact does not name is not the same thing: the two entries below that are
 * not 60 s are exactly the actions whose declared window is longer than the ordinary one, so inheriting 60 s here is the
 * silent cap this table exists to remove. An id the declaration does not carry gets no window
 * (`declaredDeadlineWindow` answers `null`) and the `deadlineMs` row refuses it `invalid_deadline`. That can only be a
 * Host-side shortfall: `satisfies Record<ExecutionRequest["action"], number>` makes a missing ACTION a compile error,
 * and the test above makes a missing WINDOW red.
 *
 * The three actions the artifact carries and this union does not (`inspect_world_map`, `find_destination`,
 * `observe_scene`) are read-only: they publish no `execution_request`, so they have no dispatch deadline to bound.
 */
export const EXECUTION_REQUEST_DEADLINE_WINDOWS: Readonly<Record<ExecutionRequest["action"], number>> = Object.freeze({
  move_to_tile: 60_000,
  equip_tool: 60_000,
  ride_minecart: 60_000,
  ride_bus: 60_000,
  select_mine_elevator_floor: 60_000,
  use_raft: 60_000,
  mount_transport: 60_000,
  enter_mine: 60_000,
  use_mine_ladder: 60_000,
  enter_exit: 60_000,
  till_soil: 60_000,
  pickup_item: 60_000,
  water_crop: 60_000,
  plant_seed: 60_000,
  fertilize_tile: 60_000,
  machine_inspect: 60_000,
  machine_load: 60_000,
  machine_collect_output: 60_000,
  collect_animal_product: 60_000,
  feed_animal: 60_000,
  use_item: 60_000,
  harvest_crop: 60_000,
  place_wood_fence: 60_000,
  place_crab_pot: 60_000,
  bait_crab_pot: 60_000,
  use_bomb: 60_000,
  place_owned_object: 60_000,
  remove_placed_item: 60_000,
  move_placed_furniture: 60_000,
  break_container: 60_000,
  rotate_furniture: 60_000,
  remove_fence: 60_000,
  put_item_in_fish_tank: 60_000,
  place_item_on_pedestal: 60_000,
  chop_tree: 60_000,
  break_rock: 60_000,
  clear_hoedirt: 60_000,
  dig_artifact_spot: 60_000,
  refill_watering_can: 60_000,
  navigate_to_destination: 600_000,
  break_resource_clump: 60_000,
  fish_here: 60_000,
  npc_relationship: 60_000,
  pet_animal: 60_000,
  water_pet_bowl: 60_000,
  water_slime_hutch_trough: 60_000,
  interact_npc_with_item: 60_000,
  talk_to_npc: 60_000,
  express_emote: 60_000,
  face_direction: 60_000,
  // A seat must be walked to (the same leg `talk_to_npc` uses), so this window is the walking one; standing up is an
  // in-place body write with no walk at all.
  sit_seat: 60_000,
  stand_up: 60_000,
  hold_up_item: 60_000,
  // The accompaniment walks, so it shares the walking window.
  accompany_player: 60_000,
  chest_store: 60_000,
  chest_retrieve: 60_000,
  harvest_tree_moss: 60_000,
  plant_sapling: 60_000,
  cut_weeds: 60_000,
  cut_grass: 60_000,
  clear_cask: 60_000,
  dress_mannequin: 60_000,
  set_sign_display: 60_000,
  deposit_silo_hay: 60_000,
  toggle_tool_light: 60_000,
  withdraw_silo_hay: 60_000,
  use_obelisk: 60_000,
  toggle_animal_door: 60_000,
  use_warp_item: 60_000,
  pan_ore: 60_000,
  claim_mail_attachment: 60_000,
  load_building_chest: 60_000,
  collect_building_chest_output: 60_000,
  sweep_scythe: 60_000,
  harvest_bush: 60_000,
  harvest_fruit_tree: 60_000,
  shake_tree: 60_000,
  take_pedestal_item: 60_000,
  toggle_fence_gate: 60_000,
  craft_item: 60_000,
  cook_recipe: 60_000,
  collect_crab_pot_output: 60_000,
  shop_purchase: 60_000,
  ship_item: 60_000,
  equip_wearable: 60_000,
  unequip_wearable: 60_000,
  dismount_transport: 60_000,
  dismiss_modal: 60_000,
  answer_dialogue: 60_000,
  respond_level_up: 60_000,
  sleep: 600_000,
  send_multiplayer_chat: 60_000,
  offer_gift_to_player: 60_000,
  color_placed_object: 60_000,
  clear_fish_pond: 60_000,
  build_farm_building: 60_000,
  accept_daily_quest: 60_000,
  accept_special_order: 60_000,
  claim_museum_reward: 60_000,
  name_entity: 60_000,
  redeem_prize_ticket: 60_000,
  tailor_clothing: 60_000,
  dye_clothing_with_item: 60_000,
  open_geode: 60_000,
});

/**
 * The window this declaration carries for one action, or `null` when it carries none.
 *
 * `null` is not a number and must never be read as one: the `deadlineMs` row refuses a request it cannot bound, so a
 * declaration that lost an entry fails closed on the first dispatch instead of admitting it under yesterday's 60 s.
 * `windows` is a parameter rather than the module constant because the reading carries the declaration it is judged
 * against - `executionRequestReading` builds every reading with this table, and the falsifier beside this row's test
 * states a 300 s window and an absent one to prove the value is READ rather than known.
 */
export function declaredDeadlineWindow(windows: Readonly<Record<string, number>>, action: unknown): number | null {
  if (typeof action !== "string" || !Object.hasOwn(windows, action)) return null;
  const window = windows[action];
  return typeof window === "number" && Number.isFinite(window) && window > 0 ? window : null;
}

/**
 * The fields of the execution-request payload the Host validates, in the order it decides them.
 *
 * Shape plus code per row, and the order IS the contract: a caller is told the FIRST fact that stopped it, so moving a
 * row moves which refusal a doubly-wrong payload receives.
 */
export const EXECUTION_REQUEST_REQUIREMENTS: readonly ExecutionRequestRequirement[] = Object.freeze([
  requirement(
    "the payload",
    "exactly {requestId, idempotencyKey, action, args, expectedRevision, deadlineMs}",
    "invalid_request",
    (reading) => hasExactKeys(reading.request, EXECUTION_ENVELOPE_REQUEST_KEYS),
    (reading) => ({ ...reading, request: {} }),
  ),
  requirement(
    "requestId, idempotencyKey",
    "each an opaque id",
    "invalid_request_id",
    (reading) => isOpaqueId(reading.request.requestId) && isOpaqueId(reading.request.idempotencyKey),
    (reading) => ({ ...reading, request: { ...reading.request, idempotencyKey: "not an opaque id" } }),
  ),
  requirement(
    "action",
    "one of the action ids this declaration carries argument rows for",
    "unknown_action",
    (reading) => isExecutionAction(reading.request.action),
    (reading) => ({ ...reading, request: { ...reading.request, action: "sell_item" } }),
  ),
  requirement(
    "args",
    "a record",
    "invalid_args",
    (reading) => isRecord(reading.request.args),
    (reading) => ({ ...reading, request: { ...reading.request, args: 5 } }),
  ),
  requirement(
    "args",
    `at most ${EXECUTION_REQUEST_ARGUMENT_CEILING} arguments`,
    "invalid_args",
    (reading) => Object.keys(reading.args).length <= EXECUTION_REQUEST_ARGUMENT_CEILING,
    (reading) => {
      const args = Object.fromEntries(
        Array.from({ length: EXECUTION_REQUEST_ARGUMENT_CEILING + 1 }, (_, index) => [`argument${index}`, index]),
      );
      return { ...reading, args, request: { ...reading.request, args } };
    },
  ),
  requirement(
    "expectedRevision",
    "the revision of the snapshot the request is dispatched against",
    "stale_snapshot",
    (reading) =>
      Number.isSafeInteger(reading.request.expectedRevision) &&
      reading.request.expectedRevision === reading.snapshot.revision,
    (reading) => ({ ...reading, request: { ...reading.request, expectedRevision: reading.snapshot.revision + 1 } }),
  ),
  requirement(
    "deadlineMs",
    "a finite number at or after now, no later than the deadline window the Mod declares for this action",
    "invalid_deadline",
    (reading) => {
      const { deadlineMs, action } = reading.request;
      if (typeof deadlineMs !== "number" || !Number.isFinite(deadlineMs) || deadlineMs < reading.nowMs) return false;
      // The ceiling is the window the Mod DECLARES for this action (`EXECUTION_REQUEST_DEADLINE_WINDOWS`), not a name
      // list of the two ids someone remembered: a night and a walk wait on native state and declare ten minutes, and an
      // action that declares three has to be admitted to three. An id the declaration does not carry has no window and
      // is refused rather than capped - see the declaration for why 60 s is not a safe default here.
      const window = declaredDeadlineWindow(reading.deadlineWindows, action);
      return window !== null && deadlineMs <= reading.nowMs + window;
    },
    (reading) => ({ ...reading, request: { ...reading.request, deadlineMs: reading.nowMs - 1 } }),
  ),
  // REMOVED HERE, and deliberately not replaced: the `actionable` short-circuit that returned `player_not_actionable`
  // before the Mod could see the request. That line was a SECOND implementation of the Mod's admission rule, and it was
  // the harmful one. WIA §4.2 makes the Mod the single authority on whether the actor's body is free, and
  // `snapshot.actionable` is false in exactly the situation the modal family exists for (a mounted dialogue), so the
  // gateway refused `dismiss_modal` and `answer_dialogue` at the moment they were the only way out - the whole
  // interruption-and-resume loop was unreachable on the Host path. It also collapsed five different holds into one blind
  // code before the Mod could name them. The request now travels, and the Mod answers with a named hold
  // (WorldModel.HoldReasonCode) plus the facts its countermeasure needs.
  requirement(
    "action",
    "declared in the snapshot's live capabilities",
    "capability_not_declared",
    (reading) =>
      typeof reading.request.action === "string" && reading.snapshot.capabilities.includes(reading.request.action),
    (reading) => ({ ...reading, snapshot: { ...reading.snapshot, capabilities: [] } }),
  ),
]);

/** The world-object removal shape: the tile, the tool slot and the opaque object target, and nothing else. */
const REMOVES_PLACED_OBJECT: readonly ExecutionRequestRequirement[] = Object.freeze([
  exactArgs(["x", "y", "slot", "expectedTargetId"], "invalid_args"),
  tileRow("invalid_world_object_tile"),
  slotRow("invalid_world_object_slot"),
]);

/**
 * THE IDENTITY THE FOUR TILE-ADDRESSED ACTIONS BELOW LEAVE TO THE EXECUTOR, spelled once.
 *
 * `harvest_crop`, `water_crop` and `pickup_item` name a tile; the object standing on it is minted on the
 * game thread (`TileTargetMint`, by the family the row's own `TargetFamily` declares) and reported back in the receipt as
 * `targetId_source=resolved_at_execution`. The name appears in TWO rows of each action - the argument set and the opaque
 * id's own shape - so it is one constant rather than two lists that happen to agree today, and
 * `protocol-catalog-agreement.test.ts` holds it to the catalogue's `resolvedAtExecution` flags in both directions.
 */
const ExecutorResolvesTargetIdentity: readonly string[] = Object.freeze(["expectedTargetId"]);

/**
 * THE TWO `expected*` ARGUMENTS ONE ACTION ANSWERS FOR ITSELF, spelled once.
 *
 * <p>
 * `harvest_crop` is the one type at the crop tile, and BOTH identities are the executor's: the tile it stands on mints
 * the crop (`expectedTargetId`, see above) and the live crop mints the item a hand pick would put in the pack
 * (`expectedQualifiedItemId`). The item cannot be the caller's on every tile - a scythe-method crop's produce lands as
 * ground debris and a dead crop yields nothing - so `cropTargets` publishes an item for neither and the body derives it.
 * Sent anyway, both are compared and a different one refuses by name. `protocol-catalog-agreement.test.ts` holds this
 * list to the catalogue's `resolvedAtExecution` flags in both directions.
 * </p>
 */
const ExecutorResolvesTargetAndItemIdentity: readonly string[] = Object.freeze([
  "expectedTargetId",
  "expectedQualifiedItemId",
]);

/**
 * The argument rows per action id.
 *
 * This is the per-action half of the request as a DECLARATION rather than a ladder of `value.action === …` arms: each
 * action lists the fields its Mod-side wire parser pins and the code the Host returns for each, and `satisfies` holds the
 * table to `ExecutionRequest["action"]` in BOTH directions - an action without rows, or rows for an id the union does
 * not declare, is a compile error rather than a silent shortfall in a chain. The rows are read, not restated, by
 * `execution-request-declaration.test.ts`, which walks each one against a payload that breaks exactly it.
 *
 * Where a group of actions genuinely shares one decision the rows are one frozen list referenced by each of them
 * (`REMOVES_PLACED_OBJECT`); where two actions differ only in a code, the code is what the row says. Every refusal string
 * here is the one this validator has always returned, so a caller reading a receipt sees no change.
 */
export const EXECUTION_REQUEST_ARGUMENT_RULES = Object.freeze({
  move_to_tile: [
    // The walk's two authorisation names are declared `ResolvedAtExecution` by the descriptor, so a request that says
    // nothing carries exactly the two coordinates it always did and a request that asks to clear is judged on what it
    // asked. Without them here the Host refuses an argument the Mod's own parser reads.
    exactArgsExceptResolved(
      ["x", "y", "clearPathWeeds", "maxPathClears"],
      ["clearPathWeeds", "maxPathClears"],
      "invalid_args",
    ),
    tileRow("invalid_target_tile"),
    requirement(
      "args.clearPathWeeds",
      "true or false when present",
      "invalid_args",
      (reading) =>
        reading.args.clearPathWeeds === undefined || typeof reading.args.clearPathWeeds === "boolean",
      withArg("clearPathWeeds", "yes"),
    ),
    // THE ONE CEILING A WALK'S AUTHORISATION HAS, and it is the Mod's own number: `PathClearancePolicy.MaximumClears`
    // (16) with `MinimumPathClears` (1) as its floor — a ceiling of zero says nothing an absent authorisation does not
    // already say. Every integer argument the wire pins carries its range here, or the mount that reads that range
    // refuses to be built (`execution_request_integer_bound_missing`), which is how this row was found.
    // ABSENT IS LEGAL, so this is not `integerRow`: both names are the action's `ResolvedAtExecution` half, and a walk
    // that says nothing carries exactly the two coordinates it always did. The range is still declared here, because
    // `declaredIntegerArgument` reads the mount's schema out of this row - a name with no range is a tool that cannot
    // be mounted at all.
    requirement(
      "args.maxPathClears",
      "a whole number from 1 to 16 when present",
      "invalid_args",
      (reading) =>
        reading.args.maxPathClears === undefined ||
        (Number.isSafeInteger(reading.args.maxPathClears) &&
          (reading.args.maxPathClears as number) >= 1 &&
          (reading.args.maxPathClears as number) <= 16),
      withArg("maxPathClears", 0),
      undefined,
      Object.freeze({ argument: "maxPathClears", minimum: 1, maximum: 16 }),
    ),
  ],
  navigate_to_destination: [
    exactArgs(["destination"], "invalid_args"),
    requirement(
      "args.destination",
      "the label-or-ref selector discovery published",
      "invalid_navigation_destination",
      (reading) => readDestinationSelector(reading.args.destination, "argument") !== null,
      withArg("destination", { kind: "label" }),
    ),
  ],
  equip_tool: [
    exactArgs(["tool"], "invalid_args"),
    requirement(
      "args.tool",
      "one of the tool categories the Mod publishes",
      "invalid_tool_selector",
      (reading) => isToolSelector(reading.args.tool),
      withArg("tool", "not_a_tool"),
    ),
  ],
  shop_purchase: [
    exactArgs(["expectedTargetId", "expectedQualifiedItemId", "quantity"], "invalid_args"),
    targetRow("invalid_shop_target"),
    itemRow("invalid_expected_item"),
    // The Mod re-resolves the target and clamps the quantity against live stock and the purse on the game thread, so
    // nothing here models pricing or stock.
    integerRow("quantity", 1, null, "invalid_quantity"),
  ],
  // The station tile plus the opaque ride selector. Both x/y and the selector are mandatory: unlike `travel` there is
  // no "plain" form, so a missing selector is a malformed request rather than an ordinary warp. WHICH ride that selector
  // names is the game thread's to say: `ResolveMinecartRide` re-derives it from the station tile's own `MinecartTransport`
  // action and answers `minecart_target_changed` when the station no longer offers it.
  ride_minecart: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    tileRow("invalid_minecart_station"),
    // The Mod's own `hasMinecartRideArgs` refused a malformed selector by returning `invalid_args`, and this row keeps
    // that code: what is wrong is the argument's shape, not the station.
    requirement(
      "args.expectedTargetId",
      "a published `minecart_` ride selector",
      "invalid_args",
      (reading) =>
        typeof reading.args.expectedTargetId === "string" &&
        /^minecart_[a-f0-9]{16}$/u.test(reading.args.expectedTargetId),
      withArg("expectedTargetId", "minecart_not_a_selector"),
    ),
  ],
  // Only the opaque floor target: the floor SET is derived by the Mod from the live lowest level reached, so there is no
  // coordinate or raw level to check here beyond the shape and the opaque-id form.
  select_mine_elevator_floor: [
    exactArgs(["expectedTargetId"], "invalid_args"),
    opaqueArgRow("expectedTargetId", "invalid_mine_elevator_floor"),
  ],
  ride_bus: [exactArgs([], "invalid_args")],
  withdraw_silo_hay: [exactArgs(["x", "y", "expectedTargetId"], "invalid_execution_request")],
  // The native placement path needs the item to be the HELD one, so the slot and the identity are both mandatory. No
  // target: the tile is the placement.
  place_owned_object: [
    exactArgs(["x", "y", "slot", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    tileRow("invalid_placement_tile"),
    slotRow("invalid_placement_slot"),
    itemRow("invalid_placement_item"),
  ],
  remove_placed_item: [
    exactArgsExceptResolved(["x", "y", "slot", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    tileRow("invalid_world_object_tile"),
    slotRow("invalid_world_object_slot"),
    targetRow("invalid_world_object_target", ExecutorResolvesTargetIdentity),
  ],
  // The same four-argument shape the Mod's own wire parser pins, minus the target id: `use_bomb` declares NO target
  // family (`FarmhandActionDefinitions.cs`), because a bomb goes on a bare tile the caller names and discovery publishes
  // no "a tile a bomb may go on" collection. So an `expectedTargetId` here would demand a value nothing publishes.
  // Everything a bomb can be REFUSED for is a fact about the live world - the pack does not hold it, the tile is off the
  // map, the engine's own placement predicate says no, or the blast would catch another farmer or a building - and the
  // Mod answers each on the game thread by name (`bomb_not_held`, `bomb_target_out_of_map`, ...). Only the argument SHAPE
  // is refused here, which is why the codes are the placement family's.
  use_bomb: [
    exactArgs(["x", "y", "slot", "expectedQualifiedItemId"], "invalid_args"),
    tileRow("invalid_placement_tile"),
    slotRow("invalid_placement_slot"),
    itemRow("invalid_placement_item"),
  ],
  // No slot: which backpack slot receives the piece is the game's own decision
  // (`GameLocation.removeQueuedFurniture`, GameLocation.cs:8084-8093), so a caller-supplied one would be a value nothing
  // reads. The id itself is re-derived by the Mod on the game thread and a stale one is refused there by name.
  move_placed_furniture: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    tileRow("invalid_world_object_tile"),
  ],
  // No angle either: which rotation the turn lands on is the piece's own cycle (`Furniture.rotate`, Furniture.cs:1153-
  // 1162), so a caller-supplied angle would have to pretend to accept orientations the game does not have.
  rotate_furniture: [exactArgs(["x", "y", "expectedTargetId"], "invalid_args"), tileRow("invalid_world_object_tile")],
  remove_fence: REMOVES_PLACED_OBJECT,
  // The native method deposits whatever the actor is HOLDING (`who.ActiveObject`/`who.CurrentItem`,
  // FishTankFurniture.cs:235), so the slot is what selects the stack and the id is what proves the stack is still the one
  // the caller saw.
  put_item_in_fish_tank: [
    exactArgs(["x", "y", "slot", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    tileRow("invalid_world_object_tile"),
    slotRow("invalid_world_object_slot"),
    itemRow("invalid_placement_item"),
  ],
  place_item_on_pedestal: [
    exactArgs(["x", "y", "slot", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    tileRow("invalid_world_object_tile"),
    slotRow("invalid_world_object_slot"),
    itemRow("invalid_placement_item"),
  ],
  break_container: REMOVES_PLACED_OBJECT,
  use_obelisk: [exactArgs(["x", "y", "expectedTargetId"], "invalid_execution_request")],
  toggle_animal_door: [exactArgs(["x", "y", "expectedTargetId"], "invalid_execution_request")],
  clear_fish_pond: [exactArgs(["x", "y", "expectedTargetId"], "invalid_execution_request")],
  // The quest identity ALONE. `dailyQuestTargets` publishes no tile, and the Mod's own wire parser pins exactly
  // { expectedTargetId } (BridgeProtocol.ExecutionArgumentProperties, asserted by AcceptDailyQuestActionTests).
  // Demanding x/y here - as this row once did, sharing the sibling shape - refused every request the Mod would have
  // accepted, so the action was advertised and could never execute.
  accept_daily_quest: [exactArgs(["expectedTargetId"], "invalid_execution_request")],
  // The offer's identity alone: that projection publishes no tile either.
  accept_special_order: [exactArgs(["expectedTargetId"], "invalid_execution_request")],
  claim_museum_reward: [exactArgs(["expectedTargetId"], "invalid_execution_request")],
  // The Data/Buildings type id, the top-left footprint tile and the opaque site id. The Mod re-resolves the type against
  // Game1.buildingData and the site against the LIVE world.
  build_farm_building: [
    exactArgs(["buildingType", "x", "y", "expectedTargetId"], "invalid_execution_request"),
    boundedTextRow("buildingType", 128, "invalid_build_building_type"),
    tileRow("invalid_build_site"),
    opaqueArgRow("expectedTargetId", "invalid_build_target"),
  ],
  // No client-supplied target at all: the prize track head is the game's own `ticketPrizesClaimed` state and the subject
  // is the actor's own ticket stack, so the args must be exactly empty - the Mod's own wire parser pins the empty set. A
  // target id "for safety" would make every request invalid.
  redeem_prize_ticket: [exactArgs([], "invalid_args")],
  // The sewing-machine pair names the TWO backpack slots and the opaque pair identity discovery published; there is no
  // coordinate. The Mod's own wire parser pins exactly this shape.
  tailor_clothing: [
    exactArgs(["leftSlot", "rightSlot", "expectedTargetId"], "invalid_execution_request"),
    integerRow("leftSlot", 0, null, "invalid_execution_request"),
    integerRow("rightSlot", 0, null, "invalid_execution_request"),
  ],
  // The same two-slot shape over the dye route: the garment slot, the dye slot and the opaque pair identity.
  dye_clothing_with_item: [
    exactArgs(["leftSlot", "rightSlot", "expectedTargetId"], "invalid_execution_request"),
    integerRow("leftSlot", 0, null, "invalid_execution_request"),
    integerRow("rightSlot", 0, null, "invalid_execution_request"),
  ],
  // The geode travels to the blacksmith's counter as the CURSOR item, so the request names the one backpack slot it comes
  // from and the id it expects to find there. No coordinate: the counter is Clint's own dialogue case
  // (`Game1.activeClickableMenu = new GeodeMenu()`, GameLocation.cs:12345-12346), and no opaque target id: the slot's own
  // live item identifies it.
  open_geode: [
    exactArgs(["slot", "expectedQualifiedItemId"], "invalid_execution_request"),
    integerRow("slot", 0, null, "invalid_execution_request"),
    boundedItemRow("invalid_execution_request", 128),
  ],
  // The chest tile, the opaque target id, and the palette index the repaint asks for. The palette's own SIZE belongs to
  // the game (`DiscreteColorPicker.totalColors`), so the wire only refuses a negative index; the Mod names
  // `invalid_color_selection` for one past the palette.
  color_placed_object: [
    exactArgs(["x", "y", "expectedTargetId", "colorSelection"], "invalid_execution_request"),
    integerRow("colorSelection", 0, null, "invalid_color_selection"),
  ],
  // One string and nothing else, bounded by the SAME length the Mod enforces (its ChatMessageMaximumLength): an argument
  // the wire accepts but the handler refuses would be a registered capability that cannot be invoked.
  send_multiplayer_chat: [textOnlyRow(256)],
  // The teammate's id IS the address the request names, and it is spelled after the row property the model copies -
  // `otherFarmers[].playerId` - so one teammate has one spelling across the snapshot and the request. The item is named by
  // its wire identity, the same two spellings every other slot-bearing action uses. Both are re-read on the game thread;
  // the recipient's answer is what settles it.
  offer_gift_to_player: [
      exactArgs(["slot", "expectedPlayerId", "expectedQualifiedItemId"], "invalid_execution_request"),
      integerRow("slot", 0, null, "invalid_gift_slot"),
      itemRow("invalid_expected_item"),
  ],
  // The name to write, bounded by the SAME length the Mod enforces (EntityNameMaximumLength).
  name_entity: [textOnlyRow(64)],
  // The slot that must hold the totem plus the totem's wire identity; both are re-read on the game thread.
  use_warp_item: [
    exactArgs(["slot", "expectedQualifiedItemId"], "invalid_execution_request"),
    integerRow("slot", 0, null, "invalid_warp_item_slot"),
    itemRow("invalid_expected_item"),
  ],
  // The pan slot plus the live ore-pan site the Mod re-resolves against `orePanPoint`.
  pan_ore: [
    exactArgs(["slot", "x", "y"], "invalid_execution_request"),
    integerRow("slot", 0, null, "invalid_pan_slot"),
    tileRow("invalid_pan_site"),
  ],
  // The mailbox tile plus the opaque id that binds the pending count AND the head letter.
  claim_mail_attachment: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_execution_request"),
    tileRow("invalid_mailbox_target"),
  ],
  // load_building_chest carries a required `slot` on top of the tile shape: the native Load branch reads
  // who.ActiveObject (the HELD item), not "some item in the pack", so the request must name the slot that is already the
  // held one.
  load_building_chest: [exactArgs(["x", "y", "slot", "expectedTargetId"], "invalid_execution_request")],
  collect_building_chest_output: [exactArgs(["x", "y", "expectedTargetId"], "invalid_execution_request")],
  // The raft slot and the water tile it is used on. That the tile IS water, and that the actor can reach it, are the
  // handler's own admission: `RequestLocalUseRaft` asks `isWaterTile` of the live location, which is a wider set than the
  // four cardinal neighbours discovery publishes.
  use_raft: [
    exactArgs(["slot", "x", "y"], "invalid_args"),
    slotRow("invalid_raft_target"),
    tileRow("invalid_raft_target"),
  ],
  // The horse is resolved by its opaque id from the location's own characters (`ResolveHorseTarget`), and the mount walks
  // to it once it is out of reach, so the id is a name rather than a claim about where the horse stands now.
  mount_transport: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    tileRow("invalid_horse_target"),
    opaqueArgRow("expectedTargetId", "invalid_horse_target"),
  ],
  // `ResolveMineEntrance` reads the tile's own `Action` property and the level that property declares, so the entrance is
  // a place the actor can walk to rather than a row discovery happened to publish inside its radius.
  enter_mine: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    tileRow("invalid_mine_entrance"),
    opaqueArgRow("expectedTargetId", "invalid_mine_entrance"),
  ],
  // The mine level's own way OUT. The wire shape is `enter_mine`'s - the ladder tile plus the opaque id - because both are
  // rows of one family and the Mod is the side that can tell the kinds apart: `ResolveMineLadderTarget` re-scans the
  // level's Buildings layer, and a row of the other kind comes back refused by name with the action that owns it.
  use_mine_ladder: [
    exactArgsExceptResolved(["x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    tileRow("invalid_mine_exit_ladder"),
    targetRow("invalid_mine_exit_ladder", ExecutorResolvesTargetIdentity),
  ],
  // The same WARP SOURCE range as `travel`: `enter_exit` resolves the door or warp from this tile, and an edge exit lives
  // at `-1` on the axis it is the boundary of. The in-map floor belongs to the walk targets, not to the tile a transition
  // leaves from.
  enter_exit: [exactArgs(["x", "y"], "invalid_args"), warpSourceRow("invalid_door_target")],
  // till_soil names the tile and the tool charge ONE native use covers. `charge` is required, not optional: the Mod's
  // own argument whitelist demands exact arity (an optional argument is not expressible there), and `0` is how a caller
  // asks for the single named tile. The ladder's ends are the engine's (`Tool.tilesAffected`'s last case is `power >= 6`);
  // a charge above the HELD tool's ceiling is refused by the Mod by name, never clamped.
  till_soil: [
    exactArgs(["x", "y", "charge"], "invalid_args"),
    tileRow("invalid_soil_target"),
    integerRow("charge", 0, 5, "invalid_args"),
  ],
  pickup_item: [
    exactArgsExceptResolved(
      ["x", "y", "expectedQualifiedItemId", "expectedTargetId"],
      ExecutorResolvesTargetIdentity,
      "invalid_args",
    ),
    ...tileItemAndTarget(
      "invalid_item_target",
      boundedItemRow("invalid_item_target", 128),
      ExecutorResolvesTargetIdentity,
    ),
  ],
  // THE TILE IS THE ADDRESS. `water_crop` names the tile and the charge one native use covers; the crop standing there
  // is the executor's answer (`ResolvedAtExecution`), minted from the LIVE tile by `TileTargetMint` when the swing
  // happens. The key stays legal, because a caller that knows the crop may still name it - and the handler then compares
  // it, answering `water_crop_target_changed:<expected>:<found>` for a tile that now holds another one.
  water_crop: [
    exactArgsExceptResolved(["x", "y", "expectedTargetId", "charge"], ExecutorResolvesTargetIdentity, "invalid_args"),
    ...tileAndTarget("invalid_crop_target", ExecutorResolvesTargetIdentity),
    integerRow("charge", 0, 5, "invalid_args"),
  ],
  refill_watering_can: [
    exactArgs(["slot", "x", "y", "expectedTargetId"], "invalid_args"),
    ...toolTileAndTarget("invalid_refill_watering_can_target"),
  ],
  harvest_crop: [
    exactArgsExceptResolved(
      ["x", "y", "expectedQualifiedItemId", "expectedTargetId"],
      ExecutorResolvesTargetAndItemIdentity,
      "invalid_args",
    ),
    ...tileItemAndTarget(
      "invalid_harvest_target",
      optionalBoundedItemRow("invalid_harvest_target", 128),
      ExecutorResolvesTargetAndItemIdentity,
    ),
  ],
  plant_seed: [
    exactArgsExceptResolved(
      ["slot", "x", "y", "expectedQualifiedItemId", "expectedTargetId"],
      ExecutorResolvesTargetIdentity,
      "invalid_args",
    ),
    ...toolTileItemAndTarget(
      "invalid_seed_target",
      boundedItemRow("invalid_seed_target", 128),
      ExecutorResolvesTargetIdentity,
    ),
  ],
  fertilize_tile: [
    exactArgs(["slot", "x", "y", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    ...toolTileItemAndTarget("invalid_fertilizer_target", boundedItemRow("invalid_fertilizer_target", 128)),
  ],
  // The three placement actions name the item they place, and the pinned identity IS the check.
  place_wood_fence: [
    exactArgs(["slot", "x", "y", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    ...toolTileItemAndTarget("invalid_wood_fence_target", pinnedItemRow("invalid_wood_fence_target", "(O)322")),
  ],
  place_crab_pot: [
    exactArgs(["slot", "x", "y", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    ...toolTileItemAndTarget("invalid_crab_pot_target", pinnedItemRow("invalid_crab_pot_target", "(O)710")),
  ],
  bait_crab_pot: [
    exactArgs(["slot", "x", "y", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    ...toolTileItemAndTarget("invalid_bait_crab_pot_target", pinnedItemRow("invalid_bait_crab_pot_target", "(O)685")),
  ],
  break_resource_clump: [
    exactArgsExceptResolved(["x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    ...tileAndTarget("invalid_clump_target", ExecutorResolvesTargetIdentity),
  ],
  fish_here: [exactArgs(["x", "y", "expectedTargetId"], "invalid_args"), ...tileAndTarget("invalid_fish_here_target")],
  machine_inspect: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    ...tileAndTarget("invalid_machine_target"),
  ],
  // The machine's own `Data/Machines` rows decide which inputs it takes and how many it consumes, and `ResolveLoadInput`
  // accepts ANY backpack slot holding the named item - not only the first slot discovery published a row for. So neither
  // the slot nor the pair is a Host-side question: `MachineLoadRefusal` answers from the live machine and names the inputs
  // it does take (`machine_load_unsupported_input`).
  machine_load: [
    exactArgs(["slot", "x", "y", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    ...toolTileItemAndTarget("invalid_machine_load_target", qualifiedItemRow("invalid_machine_load_target")),
  ],
  machine_collect_output: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    ...tileAndTarget("invalid_machine_collect_target"),
  ],
  npc_relationship: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    ...tileAndTarget("invalid_npc_relationship_target"),
  ],
  // The NPC family's shared shape: the opaque family target id names the villager and x/y is only the published tile the
  // walk leg heads for. The Mod re-resolves the person from the id on the game thread.
  talk_to_npc: [exactArgs(["x", "y", "expectedTargetId"], "invalid_args"), ...tileAndTarget("invalid_npc_talk_target")],
  // The wearable family's shape: an opaque body-slot target id, the backpack slot the item comes from, and that item's
  // wire identity. The Mod re-resolves the slot and its occupant on the game thread.
  equip_wearable: [
    exactArgs(["slot", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    slotRow("invalid_equip_wearable_target"),
    itemRow("invalid_equip_wearable_target"),
    targetRow("invalid_equip_wearable_target"),
  ],
  // No item id: the item is whatever the named body slot already holds, and `slot` is the EMPTY backpack slot the removed
  // wearable must land in.
  unequip_wearable: [
    exactArgs(["slot", "expectedTargetId"], "invalid_args"),
    slotRow("invalid_unequip_wearable_target"),
    targetRow("invalid_unequip_wearable_target"),
  ],
  // No arguments at all: the subject is the actor's own mount and its readiness is native state.
  dismount_transport: [exactArgs([], "invalid_args")],
  // The pet family's shape, for BOTH kinds it publishes: the tile the creature was published at (only the approach
  // leg's destination), and the opaque id. The Mod re-resolves it from its CURRENT location and measures reach against
  // its live tile, so a creature that wandered is refused by name rather than petted through a stale coordinate.
  pet_animal: [exactArgs(["x", "y", "expectedTargetId"], "invalid_args"), ...tileAndTarget("invalid_pet_target")],
  collect_animal_product: [
    exactArgs(["slot", "x", "y", "expectedTargetId"], "invalid_args"),
    ...toolTileAndTarget("invalid_animal_product_target"),
  ],
  feed_animal: [
    exactArgs(["slot", "x", "y", "expectedTargetId"], "invalid_args"),
    ...toolTileAndTarget("invalid_feed_trough_target"),
  ],
  use_item: [
    exactArgs(["slot", "expectedQualifiedItemId"], "invalid_args"),
    slotRow("invalid_item_use_target"),
    boundedItemRow("invalid_item_use_target", 128),
  ],
  chop_tree: [
    exactArgsExceptResolved(["slot", "x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    ...toolTileAndTarget("invalid_chop_tree_target", ExecutorResolvesTargetIdentity),
  ],
  break_rock: [
    exactArgsExceptResolved(["slot", "x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    ...toolTileAndTarget("invalid_break_rock_target", ExecutorResolvesTargetIdentity),
  ],
  clear_hoedirt: [
    exactArgs(["slot", "x", "y", "expectedTargetId"], "invalid_args"),
    ...toolTileAndTarget("invalid_clear_hoedirt_target"),
  ],
  dig_artifact_spot: [
    exactArgs(["slot", "x", "y", "expectedTargetId"], "invalid_args"),
    ...toolTileAndTarget("invalid_dig_artifact_spot_target"),
  ],
  express_emote: [exactArgs(["emote"], "invalid_args"), boundedTextRow("emote", 64, "invalid_emote")],
  face_direction: [exactArgs(["direction"], "invalid_args"), boundedTextRow("direction", 64, "invalid_direction")],
  // THE POSTURE PAIR: a seat is addressed exactly like every other placed piece (the tile plus the opaque id), and standing
  // up names nothing because the subject is the body.
  sit_seat: [exactArgs(["x", "y", "expectedTargetId"], "invalid_args"), ...tileAndTarget("invalid_sit_seat_target")],
  stand_up: [exactArgs([], "invalid_args")],
  hold_up_item: [exactArgs([], "invalid_args")],
  // THE PLAYER'S TILE, not a target id: the player is not a world object the discovery publishes, and an id here would let
  // a stale one claim the right person.
  accompany_player: [exactArgs(["x", "y"], "invalid_args")],
  // THE CONTAINER IS THE TARGET, so these take a container id and an item id - not a slot, a tile and a target id.
  //
  // This row once read the pre-`chests` shape (`slot`, `x`, `y`, `expectedTargetId`). Both the Mod's descriptors
  // (`ContainerItemTarget`, FarmhandActionDefinitions.cs:290-291) and the generated catalog had moved to
  // `[chestId, expectedQualifiedItemId]`, so **every** `chest_store`/`chest_retrieve` request was refused `invalid_args`
  // here before anyone looked at it: the model read the new shape from the catalog and the Host demanded the old one.
  chest_store: [
    exactArgs(["chestId", "expectedQualifiedItemId"], "invalid_args"),
    opaqueArgRow("chestId", "invalid_chest_target"),
    boundedItemRow("invalid_chest_target", 128),
  ],
  chest_retrieve: [
    exactArgs(["chestId", "expectedQualifiedItemId"], "invalid_args"),
    opaqueArgRow("chestId", "invalid_chest_target"),
    boundedItemRow("invalid_chest_target", 128),
  ],
  harvest_tree_moss: [
    // THE MOD MINTS THE TARGET ID ON THE GAME THREAD for this action (its catalogue row carries
    // `ResolvedAtExecution`), so a caller that names the tile and leaves the id to the executor is doing what the action's
    // own description teaches. `cut_weeds` and `cut_grass` above declare the same and are the shape this copies.
    exactArgsExceptResolved(
      ["slot", "x", "y", "expectedTargetId"],
      ExecutorResolvesTargetIdentity,
      "invalid_args",
    ),
    ...toolTileAndTarget("invalid_tool_target", ExecutorResolvesTargetIdentity),
  ],
  plant_sapling: [
    exactArgsExceptResolved(
      ["slot", "x", "y", "expectedQualifiedItemId", "expectedTargetId"],
      ExecutorResolvesTargetIdentity,
      "invalid_args",
    ),
    ...toolTileItemAndTarget(
      "invalid_sapling_target",
      itemRow("invalid_sapling_target"),
      ExecutorResolvesTargetIdentity,
    ),
  ],
  cut_weeds: [
    exactArgsExceptResolved(["slot", "x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    ...toolTileAndTarget("invalid_tool_target", ExecutorResolvesTargetIdentity),
  ],
  cut_grass: [
    exactArgsExceptResolved(["slot", "x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    ...toolTileAndTarget("invalid_tool_target", ExecutorResolvesTargetIdentity),
  ],
  // sweep_scythe names the tile the actor must FACE and nothing else: no slot (the scythe comes from the action's own
  // `tool:scythe` claim, as till_soil's hoe does) and no target id (the arc covers a SET of occupants, so one occupant's
  // opaque id could not describe it). The Mod refuses a diagonal stance, an arc that misses the named tile, an arc that
  // would destroy a planted tuft or a crop the caller did not name, and an arc with nothing cuttable on it.
  sweep_scythe: [exactArgs(["x", "y"], "invalid_args"), tileRow("invalid_tool_target")],
  clear_cask: [
    exactArgs(["slot", "x", "y", "expectedTargetId"], "invalid_args"),
    ...toolTileAndTarget("invalid_cask_target"),
  ],
  dress_mannequin: [
    exactArgs(["slot", "x", "y", "expectedTargetId"], "invalid_args"),
    ...toolTileAndTarget("invalid_facility_target"),
  ],
  set_sign_display: [
    exactArgs(["slot", "x", "y", "expectedTargetId"], "invalid_args"),
    ...toolTileAndTarget("invalid_facility_target"),
  ],
  deposit_silo_hay: [
    exactArgs(["slot", "x", "y", "expectedTargetId"], "invalid_args"),
    ...toolTileAndTarget("invalid_facility_target"),
  ],
  toggle_tool_light: [
    exactArgs(["slot", "x", "y"], "invalid_args"),
    slotRow("invalid_lantern_slot"),
    tileRow("invalid_lantern_slot"),
  ],
  interact_npc_with_item: [
    exactArgs(["slot", "x", "y", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    ...toolTileItemAndTarget("invalid_npc_item_interaction_target", itemRow("invalid_npc_item_interaction_target")),
  ],
  craft_item: [
    exactArgs(["expectedTargetId"], "invalid_args"),
    opaqueArgRow("expectedTargetId", "invalid_recipe_target"),
  ],
  cook_recipe: [
    exactArgs(["expectedTargetId"], "invalid_args"),
    opaqueArgRow("expectedTargetId", "invalid_recipe_target"),
  ],
  collect_crab_pot_output: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    ...tileAndTarget("invalid_crab_pot_target"),
  ],
  // No `slot`: a walk to a bin takes tens of ticks, and a magnet pickup or a stack merge on the way shifts every slot
  // behind the one that changed. The item id is the intent; the Mod resolves the first carried stack of it on arrival and
  // names the slot it actually shipped in the receipt.
  ship_item: [
    exactArgs(["x", "y", "expectedQualifiedItemId", "expectedTargetId"], "invalid_args"),
    ...tileItemAndTarget("invalid_ship_target", itemRow("invalid_ship_target")),
  ],
  water_pet_bowl: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    ...tileAndTarget("invalid_pet_bowl_target"),
  ],
  dismiss_modal: [exactArgs([], "invalid_args")],
  answer_dialogue: [
    exactArgs(["responseKey"], "invalid_args"),
    boundedTextRow("responseKey", 128, "invalid_response_key"),
  ],
  // The pair is the binding, so the Host refuses an unshaped request before it can reach the Mod: a persistent save
  // write must not be dispatchable without naming the level-up it is for.
  //
  // The three values are the Mod's OWN published vocabulary (`FarmhandActionCatalog.LevelUpChoiceEnum`, projected onto the
  // descriptor and onto the generated action surface) and the Mod's registry acceptance refuses anything outside it on the
  // game thread. They are spelled here so the refusal is specific and pre-bridge; `game-tools-argument-contract.test.ts`
  // holds this list and the published one equal, so a value the Mod's contract declares legal can never be refused here.
  respond_level_up: [
    exactArgs(["choice", "expectedSkill", "expectedLevel"], "invalid_args"),
    requirement(
      "args.choice",
      "one of the published level-up choices",
      "invalid_level_up_choice",
      (reading) => (LEVEL_UP_CHOICES as readonly string[]).includes(String(reading.args.choice)),
      withArg("choice", "branch_c"),
    ),
    integerRow("expectedSkill", 0, 5, "invalid_level_up_choice"),
    integerRow("expectedLevel", 1, 10, "invalid_level_up_choice"),
  ],
  water_slime_hutch_trough: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    ...tileAndTarget("invalid_slime_hutch_trough_target"),
  ],
  harvest_bush: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    ...tileAndTarget("invalid_harvest_bush_target"),
  ],
  harvest_fruit_tree: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    ...tileAndTarget("invalid_harvest_fruit_tree_target"),
  ],
  shake_tree: [
    // The same omission `harvest_tree_moss` above now allows: the Mod's row resolves the target identity at execution.
    exactArgsExceptResolved(["x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    ...tileAndTarget("invalid_shake_tree_target", ExecutorResolvesTargetIdentity),
  ],
  take_pedestal_item: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    ...tileAndTarget("invalid_take_pedestal_item_target"),
  ],
  toggle_fence_gate: [
    exactArgs(["x", "y", "expectedTargetId"], "invalid_args"),
    ...tileAndTarget("invalid_toggle_fence_gate_target"),
  ],
  // The cross-day lifecycle: no client-supplied target, because the bed and the ready state are native facts.
  sleep: [exactArgs([], "invalid_args")],
} satisfies Record<ExecutionRequest["action"], readonly ExecutionRequestRequirement[]>);

/** The action ids this declaration carries rows for: the key set the compiler holds equal to `ExecutionRequest["action"]`. */
const EXECUTION_ACTIONS: ReadonlySet<string> = new Set(Object.keys(EXECUTION_REQUEST_ARGUMENT_RULES));

function isExecutionAction(value: unknown): value is ExecutionRequest["action"] {
  return typeof value === "string" && EXECUTION_ACTIONS.has(value);
}

/**
 * The argument rows for one action id, or none for an id no row declares.
 *
 * The `unknown_action` envelope row runs before this lookup and admits only an id the table carries, so the empty list is
 * unreachable on the decision path; it is what a caller would get if that row ever stopped running.
 */
function argumentRulesFor(action: unknown): readonly ExecutionRequestRequirement[] {
  return isExecutionAction(action) ? EXECUTION_REQUEST_ARGUMENT_RULES[action] : [];
}

/** What a row of this declaration is allowed to be doing when it reads the snapshot it is judged against. */
export type ExecutionRequestSnapshotReadBucket = "transport" | "policy" | "game-owned" | "stale-snapshot";

/**
 * One row that reads a snapshot field, and why that read is not a second authority on the state of the world.
 *
 * The three admitted buckets are the three claims a Host-side preflight may make: `transport` (the envelope's own shape, a
 * field of the request compared with the snapshot it is dispatched against), `policy` (what the Host permits at all), and
 * `game-owned` (a fact the game thread decides, recorded here only because some reader had to name it). `stale-snapshot` -
 * a request refused because a cached row is older than the game - is the one bucket this validator may never use, which is
 * why it is a member rather than an absence: `execution-request-snapshot-authority.test.ts` fails on it by name.
 */
export type ExecutionRequestSnapshotRead = Readonly<{
  /** The row's own `field`. Paired with `shape` it is the row's content identity, so the table cannot drift by position. */
  field: string;
  shape: string;
  bucket: ExecutionRequestSnapshotReadBucket;
  reason: string;
}>;

/**
 * Every row of the two declarations below that reads a snapshot field, and the bucket that read belongs to.
 *
 * The population is NOT this table. `execution-request-snapshot-authority.test.ts` walks every row of both declarations with
 * the snapshot replaced by a recording proxy, so the set of rows that read a snapshot field is measured from the rows
 * themselves; this table only says which bucket each measured read is in, and an unmeasured entry (a row that stopped
 * reading) or an unclassified row (a row that started) is red there by name.
 *
 * Two rows are admitted. `expectedRevision` compares a field of the request with the revision of the snapshot that request
 * was built against - `executeGameAction` writes both from the one snapshot it holds, so the comparison cannot fail on
 * staleness, and the revision a caller actually raced against is compared with the Mod's live one on the game thread.
 * `capabilities` is the Host's own restrictive projection: the tool surface it mounts and the requests it forwards are
 * both limited to what the Mod advertised (ADR 635), and whether the action is still ENABLED for this body is the Mod's
 * own refusal from live policy. Neither is a claim about where a minecart is.
 */
export const EXECUTION_REQUEST_SNAPSHOT_READS: readonly ExecutionRequestSnapshotRead[] = Object.freeze([
  {
    field: "expectedRevision",
    shape: "the revision of the snapshot the request is dispatched against",
    bucket: "transport",
    reason:
      "the request's own field, compared with the snapshot that request was constructed from; the caller's revision is judged against the game's live one by the Mod",
  },
  {
    field: "action",
    shape: "declared in the snapshot's live capabilities",
    bucket: "policy",
    reason:
      "the Host may only forward what its own tool surface advertised, and the Mod still refuses an action its live EnabledActionSet does not offer",
  },
]);

/**
 * One world fact this validator used to decide from a snapshot row, and the game-thread refusal that answers it instead.
 *
 * These are the rows that were DELETED rather than refreshed. Each read a discovery family - a minecart at a station, a
 * raft site, a horse at a tile, a mine entrance, a ladder, a machine's load row - as though the cached projection were the
 * world. The Mod re-resolves every one of them from live native state before it acts, and answers with a code that names
 * what it found; the six codes below are read from the Mod's own sources by
 * `execution-request-snapshot-authority.test.ts`, so this table is a handoff that is checked rather than a comment saying a
 * handoff happened. `producer` is repo-relative.
 */
export type ExecutionRequestWorldFact = Readonly<{
  action: ExecutionRequest["action"];
  /** The snapshot field the Host read, and no longer reads, to decide this action. */
  snapshotField: keyof Snapshot;
  /** The code the Mod answers with from the live game thread where the Host used to refuse. */
  gameRefusal: string;
  /** The Mod source that produces `gameRefusal`. */
  producer: string;
  reason: string;
}>;

export const EXECUTION_REQUEST_WORLD_FACTS_OWED_TO_THE_GAME: readonly ExecutionRequestWorldFact[] = Object.freeze([
  {
    action: "ride_minecart",
    snapshotField: "minecartTargets",
    gameRefusal: "minecart_target_changed",
    producer: "integrations/stardew/farmhandexecutioncontroller.minecartactions.cs",
    reason:
      "discovery publishes only stations within its radius, so a station the player walked away from and back to is a ride the snapshot does not offer and the level still does",
  },
  {
    action: "use_raft",
    snapshotField: "raftTargets",
    gameRefusal: "raft_target_not_water",
    producer: "integrations/stardew/farmhandexecutioncontroller.transportactions.cs",
    reason:
      "discovery publishes the four cardinal neighbours that are water; the handler's own admission is `isWaterTile` on the live location, which is a wider set than the row that was refusing",
  },
  {
    action: "mount_transport",
    snapshotField: "horseTargets",
    gameRefusal: "horse_target_unavailable",
    producer: "integrations/stardew/farmhandexecutioncontroller.transportactions.cs",
    reason:
      "`ResolveHorseTarget` re-reads the location's own characters by the opaque id, and the mount walks to the horse once it is out of reach",
  },
  {
    action: "enter_mine",
    snapshotField: "mineEntranceTargets",
    gameRefusal: "mine_entrance_target_unavailable",
    producer: "integrations/stardew/farmhandexecutioncontroller.transportactions.cs",
    reason:
      "`ResolveMineEntrance` reads the tile's own `Action` property, so the entrance is a place the actor can walk to, not a row discovery happened to publish inside its radius",
  },
  {
    action: "use_mine_ladder",
    snapshotField: "mineEntranceTargets",
    gameRefusal: "mine_exit_ladder_target_unavailable",
    producer: "integrations/stardew/farmhandexecutioncontroller.transportactions.cs",
    reason:
      "`ResolveMineLadderTarget` re-scans the level's Buildings layer for the exit tile and names the kind it found, which is the one fact the Host could not tell from the shared id family",
  },
  {
    action: "machine_load",
    snapshotField: "machineTargets",
    gameRefusal: "machine_load_unsupported_input",
    producer: "integrations/stardew/farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
    reason:
      "discovery publishes the FIRST backpack slot a machine accepts, while `ResolveLoadInput` accepts any slot holding the named item - the row refused a load the machine performs",
  },
]);

/**
 * The whole-number ranges one action's arguments pin, in declaration order.
 *
 * The readers that state an argument a second time - the tool schema the model is handed (`game-tools.ts`) and the plan
 * example it copies (`body-program-script.ts`) - read the range from here instead of writing it again, so a bound that
 * moves in the validator moves on both surfaces. A row that pins no range contributes nothing, and an action whose range
 * is removed shows up as a missing bound in those readers rather than as a stale schema.
 */
export function executionRequestIntegerBounds(
  action: ExecutionRequest["action"],
): readonly ExecutionRequestIntegerBound[] {
  return EXECUTION_REQUEST_ARGUMENT_RULES[action].flatMap((row) =>
    row.integerBound === undefined ? [] : [row.integerBound],
  );
}

/**
 * The first row of a list that refuses the reading, or null when every row is met.
 *
 * A bounded fold over a declaration, exported because it IS the decision: `execution-request-declaration.test.ts` runs it
 * over the full list and over the same list with one row removed, so the table and the behaviour cannot drift apart.
 */
export function firstExecutionRequestRefusal(
  rows: readonly ExecutionRequestRequirement[],
  reading: ExecutionRequestReading,
): string | null {
  for (const row of rows) if (!row.isMet(reading)) return row.refusal;
  return null;
}

/**
 * Whether a dispatch may leave the Host at all, and if not, the one code that says why.
 *
 * A lookup and a bounded fold: the envelope rows decide the payload and the action's own argument rows decide `args`, and
 * neither the order nor a code lives in this function. It was a ladder of `value.action === …` arms 255 cognitive points
 * long; the ladder is now `EXECUTION_REQUEST_REQUIREMENTS` and `EXECUTION_REQUEST_ARGUMENT_RULES` above, and the answer
 * to "which field did it refuse" is a row's `field` rather than a branch a reader has to count.
 */
export function validateExecutionRequest(
  value: unknown,
  snapshot: Snapshot,
  nowMs = Date.now(),
  deadlineWindows: Readonly<Record<string, number>> = EXECUTION_REQUEST_DEADLINE_WINDOWS,
): string | null {
  if (!isRecord(value)) return "invalid_request";
  const reading = executionRequestReading(value, snapshot, nowMs, deadlineWindows);
  const envelopeVerdict = firstExecutionRequestRefusal(EXECUTION_REQUEST_REQUIREMENTS, reading);
  if (envelopeVerdict !== null) return envelopeVerdict;
  return firstExecutionRequestRefusal(argumentRulesFor(reading.request.action), reading);
}

export function serializeBounded(value: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new Error("message_not_serializable");
  }
  if (json === undefined) throw new Error("message_not_serializable");
  if (Buffer.byteLength(json, "utf8") > MAX_MESSAGE_BYTES) throw new Error("message_too_large");
  if (
    isRecord(value) &&
    (value.type === "body_node_admission_challenge" ||
      value.type === "body_node_admission_grant" ||
      value.type === "body_node_admission_result")
  ) {
    const serialized = JSON.parse(json) as Record<string, unknown>;
    const envelopeError = validateEnvelope(serialized, serialized.scope as Scope, serialized.timestampMs as number);
    const payloadError = isRecord(serialized.payload)
      ? serialized.type === "body_node_admission_grant"
        ? validateBodyNodeAdmissionGrant(serialized.payload)
        : serialized.type === "body_node_admission_result"
          ? validateBodyNodeAdmissionResult(serialized.payload)
          : validateBodyNodeAdmissionChallenge(serialized.payload)
      : "invalid_payload";
    if (envelopeError || payloadError) throw new Error(envelopeError ?? payloadError!);
  }
  return json;
}

/**
 * One array-valued snapshot family: the wire field, the entry cap, and the entry predicate.
 *
 * Every family is declared ONCE here. `diagnoseSnapshot` walks this table to NAME the offending
 * field (and, where the publisher needs it, the offending entry) and `validateSnapshot` walks the
 * same table to decide. The two hand-written lists this replaced had already drifted: families were
 * validated while the diagnostic returned its SUCCESS marker, which is how a rejected snapshot
 * surfaced as `bridge_disconnected:accepted` instead of naming its culprit.
 *
 * The table is the Host's projection of `protocol/bridge-v1.schema.json`'s `$defs.snapshot`;
 * `schema-contract.test.ts` proves the field set and every cap against the schema, so a family the
 * schema declares cannot go unvalidated here and a bound changed on one side alone fails the suite.
 */
export type SnapshotFamilyRule = Readonly<{
  field: keyof Snapshot;
  /** Entry cap. Must equal the schema's `maxItems` for the same field. */
  maxItems: number;
  accepts: (entry: unknown) => boolean;
  /** Set only for families whose publisher needs the offending entry named, not just the field. */
  narrate?: (targets: unknown, rule: SnapshotFamilyRule) => string;
}>;

/**
 * The closed vocabulary of reasons a discovery family may publish for withholding a subject it could SEE.
 *
 * A reason is admitted ONLY when the engine itself refuses the same action on the same subject today, and each entry
 * carries the engine member that refuses it. That rule is what keeps this list from becoming a place to file
 * inconvenient filters: a filter the engine does not share is a BUG in discovery, and it belongs on
 * `tools/stardew-discovery-exclusions-backlog.json` as "not vanilla", not here as a reason.
 *
 * The Mod publishes the same set (`DiscoveryExclusionReasons` in
 * `integrations/stardew/src/Core/Policy/DiscoveryExclusionReasons.cs`). The comparison is
 * `tools/check-stardew-discovery-exclusions.mjs`, which reads both declarations by name so a token added on one side
 */
export const DISCOVERY_EXCLUSION_REASONS = Object.freeze([
  // `Tree.tapped`: the engine's own chop refuses it - `if (tapped.Value) { return false; }` in `Tree.performToolAction`
  // (Tree.cs:1116-1119).
  "already_tapped",
  // `Tree.stump`: the FELLED phase (`stump.Value = true`, Tree.cs:1495). The tree row is still published for it - the same
  // subject, one row with `stump` set - so no family withholds a row with this word today.
  "stump",
  // `Tree.growthStage < Tree.treeStage`: the chop branch needs `growthStage.Value >= 5` (Tree.cs:1085) and an axe on a
  // growing tree returns false (Tree.cs:1157-1160).
  "not_grown",
  // `Tree.health <= 0` / `Crop.dead`: the engine's own felled/spent terminal (`Tree.performToolAction` returns false at
  // `health.Value <= -99f`, Tree.cs:1081).
  "dead",
  // `Pet.lastPetDay` / `FarmAnimal.wasPet`: today's friendship is already granted (Pet.cs:641-643, FarmAnimal.cs:745-749).
  "petted_today",
  // `HoeDirt.isWatered()` (`state.Value == 1`, HoeDirt.cs:391-394), `PetBowl.watered`, `SlimeHutch.waterSpots[]`.
  "already_watered",
  // `HoeDirt.readyForHarvest()` false (HoeDirt.cs:465); `Building.daysOfConstructionLeft` above zero.
  "not_ready",
  // `Crop.GetHarvestMethod() != HarvestMethod.Grab` (HoeDirt.cs:483): a scythe crop is taken by a tool swing.
  "wrong_harvest_method",
  // The shop's resolved owner entry carries `ClosedMessage`: `Utility.TryOpenShopMenu` draws it and opens nothing
  // (Utility.cs:4305-4317), over the entries `ShopBuilder.GetCurrentOwners` left after their condition matched.
  "shop_closed_today",
  // The subject needs a TOOL the actor does not hold at the tier the action needs: `ResourceClump.performToolAction`
  // dispatches on `parentSheetIndex` and returns false unless the activating tool is the matching family at or above
  // that clump's upgrade level (ResourceClump.cs:150-234). The boulder stays in the world; a snapshot that omits it says
  // the farm is clear.
  "tool_insufficient",
] as const);

/**
 * One exclusion row: the family it explains, the reason, and how many subjects the filter took.
 *
 * The family must be a WIRE FIELD NAME this snapshot can carry, so a row cannot name a list nobody publishes; the
 * reason must be in the closed vocabulary; the count is at least one, because a zero-count exclusion is not an
 * exclusion.
 */
function isDiscoveryExclusionFact(entry: unknown): boolean {
  if (!(isRecord(entry) && hasExactKeys(entry, ["family", "reason", "count"]))) return false;
  if (typeof entry.family !== "string" || !(SNAPSHOT_KEYS as readonly string[]).includes(entry.family)) return false;
  if (typeof entry.reason !== "string" || !(DISCOVERY_EXCLUSION_REASONS as readonly string[]).includes(entry.reason))
    return false;
  return isNonNegativeSafeInteger(entry.count) && entry.count >= 1;
}

/**
 * One player-vs-villager social moment another player was seen to cause.
 *
 * THE PAIR IS THE IDENTITY, so a frame cannot report the same gift twice: a row naming one villager twice for one kind is
 * a counter read as an increment, which is the "喝奶茶了吗" repetition this family exists to prevent.
 */
function isWitnessedNpcEventFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["npcName", "kind"]) &&
    typeof value.npcName === "string" &&
    value.npcName.length > 0 &&
    value.npcName.length <= 64 &&
    (WITNESSED_NPC_EVENT_KINDS as readonly string[]).includes(value.kind as string)
  );
}

/**
 * One other human player, in the facts that player's own body answers.
 *
 * THE SHAPE IS THE MOD'S `BridgeOtherFarmerTarget`, member for member, and the two closed vocabularies are the engine's
 * own: `facing` is `FacingDirection` (0 up, 1 right, 2 down, 3 left) and `doing` is the first of `UsingTool`,
 * `isEmoting`, `IsSitting()`, `isMoving()` that holds, with `idle` for a body all four answered no about and
 * `not_measured` for a body the engine holds no sprite for. `not_measured` is also what an engine direction outside the
 * four publishes, so a value this vocabulary has not met is never translated into one it has.
 *
 * THE SIX LATE MEMBERS ARE `edge_diff_only` (`PLAYER_STATE_POLICY`), and their presence here is not a licensing to print
 * them: `otherFarmerSuffix` renders this row every turn, and `gates/product/check-player-state-scope-policy.mjs` refuses
 * that renderer the moment one of these six names appears in it. The row carries them because the edge queue is fed from
 * the snapshot; the block does not, because their whole value is the frame they changed on.
 *
 * `playerId` IS THE ADDRESS, AND IT IS THE ONE SPELLING. The rule above used to read "no `targetId`, deliberately: no
 * published action takes a human player as its target" - and `offer_gift_to_player` does exactly that: its
 * `expectedPlayerId` is a teammate's `UniqueMultiplayerID`. Measured `gift-gate-114905`: `otherFarmers: 1`, a teammate
 * standing beside her, and nothing to put in the request. A family that names a person must say who he is, in the same
 * decimal spelling the join manifest uses for `farmhandId` - so the action copies `playerId` rather than the row growing a
 * second name for the same person.
 */
function isOtherFarmerFact(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "playerId",
      "location",
      "x",
      "y",
      "name",
      "facing",
      "heldQualifiedItemId",
      "heldDisplayName",
      "doing",
      "emote",
      "hatDisplayName",
      "shirtDisplayName",
      "pantsDisplayName",
      "bootsDisplayName",
      "staminaBand",
      "witnessedNpcEvents",
    ]) &&
    typeof value.playerId === "string" &&
    /^-?[0-9]{1,20}$/u.test(value.playerId) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    typeof value.name === "string" &&
    value.name.length <= 128 &&
    ((STARDEW_FACING_DIRECTIONS as readonly string[]).includes(value.facing as string) ||
      value.facing === "not_measured") &&
    typeof value.heldQualifiedItemId === "string" &&
    value.heldQualifiedItemId.length > 0 &&
    value.heldQualifiedItemId.length <= 256 &&
    typeof value.heldDisplayName === "string" &&
    value.heldDisplayName.length > 0 &&
    value.heldDisplayName.length <= 256 &&
    (value.doing === "using_tool" ||
      value.doing === "emoting" ||
      value.doing === "sitting" ||
      value.doing === "walking" ||
      value.doing === "idle" ||
      value.doing === "not_measured") &&
    typeof value.emote === "string" &&
    value.emote.length > 0 &&
    value.emote.length <= 64 &&
    // A DISPLAY NAME, NOT AN ITEM ID: the model is told what a person wears, never the number a content id would leak.
    // `none` is a measured absence (nothing in that slot) and `not_measured` is the engine declining to answer.
    isGarmentDisplayName(value.hatDisplayName) &&
    isGarmentDisplayName(value.shirtDisplayName) &&
    isGarmentDisplayName(value.pantsDisplayName) &&
    isGarmentDisplayName(value.bootsDisplayName) &&
    (PLAYER_STAMINA_BANDS as readonly string[]).includes(value.staminaBand as string) &&
    Array.isArray(value.witnessedNpcEvents) &&
    value.witnessedNpcEvents.length <= WITNESSED_NPC_EVENT_LIMIT &&
    value.witnessedNpcEvents.every(isWitnessedNpcEventFact) &&
    new Set(value.witnessedNpcEvents.map((event: { npcName: string; kind: string }) => `${event.kind}|${event.npcName}`))
      .size === value.witnessedNpcEvents.length
  );
}

/** A garment slot's own answer: a display name, `none`, or `not_measured` - never an item id and never a blank. */
function isGarmentDisplayName(value: unknown): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

export const SNAPSHOT_FAMILY_RULES: readonly SnapshotFamilyRule[] = Object.freeze([
  { field: "worldObjectTargets", maxItems: 48, accepts: isWorldObjectTargetFact },
  { field: "farmBuildingTargets", maxItems: 16, accepts: isFarmBuildingTargetFact },
  { field: "dailyQuestTargets", maxItems: 16, accepts: isDailyQuestTargetFact },
  { field: "specialOrderTargets", maxItems: 16, accepts: isSpecialOrderTargetFact },
  { field: "activeSpecialOrderKeys", maxItems: 16, accepts: (entry) => typeof entry === "string" && entry.length > 0 },
  // The engine's pending level-ups, as `skill@level`. Bounded at 8 (the engine's own list is a handful) and checked
  // against the vocabulary the receipts already publish, so a malformed entry is a named snapshot refusal rather than a
  // fact the companion reads.
  { field: "pendingLevelUps", maxItems: 8, accepts: (entry) => typeof entry === "string" && /^\d+@\d+$/u.test(entry) },
  // The pending profession milestones, each with both candidates and the level-5 constraint a level-10 pair depends
  // on. Bounded at 8 like the pending pair it is derived from, and validated entry-by-entry so a malformed candidate
  // is a NAMED snapshot refusal rather than a choice the companion reads.
  { field: "pendingLevelUpChoices", maxItems: 8, accepts: isLevelUpChoiceFact, narrate: namedEntryReason },
  // The actor's own profession ids, the set a milestone branch writes and a fresh read confirms.
  { field: "professions", maxItems: 16, accepts: (entry) => isNonNegativeSafeInteger(entry) },
  { field: "museumRewardTargets", maxItems: 16, accepts: isMuseumRewardTargetFact },
  { field: "tailoringTargets", maxItems: 32, accepts: isTailoringTargetFact, narrate: namedEntryReason },
  { field: "colorTargets", maxItems: 32, accepts: isColorTargetFact, narrate: namedEntryReason },
  { field: "wearableTargets", maxItems: 16, accepts: isWearableTargetFact },
  { field: "warpItemTargets", maxItems: 16, accepts: isWarpItemTargetFact },
  { field: "panSites", maxItems: 16, accepts: isPanSiteFact },
  { field: "mailboxTargets", maxItems: 16, accepts: isMailboxTargetFact },
  { field: "fishPondTargets", maxItems: 16, accepts: isFishPondTargetFact },
  { field: "warps", maxItems: 512, accepts: isWarp },
  { field: "doorTargets", maxItems: 64, accepts: isWarp },
  // The map's own fixed interaction points. `isWarp` is the wrong shape here on purpose: a ladder tile names
  // no destination, so this family carries a closed `kind` instead of a target location.
  { field: "fixedInteractionPoints", maxItems: 64, accepts: isFixedInteractionPointFact },
  { field: "soilTiles", maxItems: 64, accepts: isSoilTile },
  { field: "toolSlots", maxItems: 36, accepts: isToolSlotFact },
  { field: "itemTargets", maxItems: 64, accepts: isItemTargetFact },
  { field: "wateringCanFacts", maxItems: 36, accepts: isWateringCanFact },
  { field: "refillWateringCanTargets", maxItems: 8, accepts: isRefillWateringCanTargetFact },
  // The water `fish_here` may cast at. Bounded at the Mod's own cap (32) and validated entry by entry, so a malformed
  // row is a NAMED snapshot refusal rather than a tile the companion aims at.
  { field: "waterTargets", maxItems: 32, accepts: isWaterTargetFact },
  { field: "cropTargets", maxItems: 64, accepts: isCropTargetFact, narrate: namedEntryReason },
  { field: "petBowlTargets", maxItems: 8, accepts: isPetBowlTargetFact },
  { field: "slimeHutchTroughTargets", maxItems: 4, accepts: isSlimeHutchTroughTargetFact },
  { field: "bushTargets", maxItems: 32, accepts: isBushTargetFact },
  { field: "fruitTreeTargets", maxItems: 16, accepts: isBushTargetFact },
  { field: "pedestalTargets", maxItems: 16, accepts: isPedestalTargetFact },
  { field: "fenceGateTargets", maxItems: 16, accepts: isFenceGateTargetFact },
  { field: "seedTargets", maxItems: 64, accepts: isSeedTargetFact },
  { field: "fertilizerTargets", maxItems: 64, accepts: isFertilizerTargetFact },
  { field: "debrisTargets", maxItems: 64, accepts: isDebrisTargetFact },
  { field: "rockSourceTargets", maxItems: 8, accepts: isRockSourceTargetFact },
  // THE HOE-DIRT ROWS ARE THE ONES A LIVE SAVE HAS REFUSED (2026-12-04: `invalid_snapshot:hoeDirtTargets` dropped the
  // bridge three times), and a bare family name is what made each of them an investigation instead of a reading: the
  // reader needs WHICH entry and WHICH keys. `namedEntryReason` prints both.
  { field: "hoeDirtTargets", maxItems: 64, accepts: isHoeDirtTargetFact, narrate: namedEntryReason },
  { field: "artifactSpotTargets", maxItems: 8, accepts: isArtifactSpotTargetFact },
  { field: "artifactSpotResultTargets", maxItems: 1, accepts: isArtifactSpotResultTargetFact },
  { field: "machineTargets", maxItems: 64, accepts: isMachineTargetFact },
  { field: "treeChopSourceTargets", maxItems: 64, accepts: isTreeChopSourceTargetFact },
  { field: "treeChopResultTargets", maxItems: 64, accepts: isTreeChopResultTargetFact },
  { field: "treeSaplingTargets", maxItems: 64, accepts: isTreeSaplingTargetFact },
  { field: "weedTargets", maxItems: 16, accepts: isWeedTargetFact },
  { field: "grassTargets", maxItems: 16, accepts: isGrassTargetFact },
  { field: "caskTargets", maxItems: 16, accepts: isCaskTargetFact },
  { field: "mannequinTargets", maxItems: 16, accepts: isFacilityTargetFact },
  { field: "signTargets", maxItems: 16, accepts: isSignTargetFact },
  { field: "siloTargets", maxItems: 16, accepts: isSiloTargetFact },
  { field: "lanternSlots", maxItems: 16, accepts: isLanternSlotFact },
  { field: "npcRelationshipTargets", maxItems: 64, accepts: isNpcRelationshipTargetFact },
  { field: "villagerWhereabouts", maxItems: 64, accepts: isVillagerWhereaboutsFact },
  { field: "otherFarmers", maxItems: 16, accepts: isOtherFarmerFact },
  { field: "harvestWhereabouts", maxItems: 64, accepts: isHarvestWhereaboutsFact },
  { field: "wateringWhereabouts", maxItems: 64, accepts: isWateringWhereaboutsFact },
  { field: "petTargets", maxItems: 32, accepts: isPetTargetFact },
  { field: "animalProductTargets", maxItems: 32, accepts: isAnimalProductTargetFact },
  { field: "feedTroughTargets", maxItems: 32, accepts: isFeedTroughTargetFact },
  // One container row carries its own contents, so this cap bounds CONTAINERS, not items: `items` is the complete
  // mirror and is never shortened. 64 is the per-family ceiling the snapshot schema already declares for the container
  // families this replaces, and the same ceiling the Mod's `TargetRowBudget.FamilyRowLimit` names.
  { field: "chests", maxItems: 64, accepts: isChestStateFact },
  { field: "inventoryItemFacts", maxItems: 36, accepts: isInventoryItemFact },
  { field: "foodTargets", maxItems: 36, accepts: isFoodTargetFact },
  { field: "shippingBinTargets", maxItems: 1, accepts: isShippingBinTargetFact },
  // The recipe pair states availability TWICE (the boolean the action's gate decides on, and the missing ingredients
  // beside it), so a refused row is narrated with both readings rather than with its key set.
  { field: "craftingRecipeTargets", maxItems: 64, accepts: isRecipeTargetFact, narrate: recipeEntryReason },
  { field: "cookingRecipeTargets", maxItems: 64, accepts: isRecipeTargetFact, narrate: recipeEntryReason },
  { field: "cookingStationTargets", maxItems: 16, accepts: isCookingStationTargetFact },
  { field: "mineElevatorFloorTargets", maxItems: 32, accepts: isMineElevatorFloorFact },
  { field: "minecartTargets", maxItems: 24, accepts: isMinecartTargetFact },
  { field: "raftTargets", maxItems: 16, accepts: isRaftTargetFact },
  { field: "woodFenceTargets", maxItems: 16, accepts: isWoodFenceTargetFact },
  { field: "woodFenceResultTargets", maxItems: 1, accepts: isWoodFenceResultTargetFact },
  { field: "crabPotPlacementTargets", maxItems: 16, accepts: isCrabPotPlacementTargetFact },
  { field: "crabPotResultTargets", maxItems: 1, accepts: isCrabPotResultTargetFact },
  { field: "crabPotTargets", maxItems: 16, accepts: isCrabPotTargetFact },
  { field: "baitCrabPotResultTargets", maxItems: 1, accepts: isBaitCrabPotResultTargetFact },
  { field: "shopTargets", maxItems: 32, accepts: isShopTargetFact },
  { field: "seedSupplyTargets", maxItems: 8, accepts: isSeedSupplyTargetFact, narrate: namedEntryReason },
  { field: "horseTargets", maxItems: 16, accepts: isHorseTargetFact },
  { field: "mineEntranceTargets", maxItems: 16, accepts: isMineEntranceTargetFact },
  { field: "animalDoorTargets", maxItems: 32, accepts: isAnimalDoorTargetFact },
  { field: "obeliskTargets", maxItems: 32, accepts: isObeliskTargetFact },
  { field: "buildingChestTargets", maxItems: 16, accepts: isBuildingChestTargetFact },
  // What discovery WITHHELD, and why: the sibling of the truncation counts. One array for every family, because one
  // additive field with a closed vocabulary is one validator; `family` carries the wire field name of the list the row
  // explains, so the row is still attributable. `narrate` names the offending entry, because a reason outside the
  // vocabulary is exactly what a field-only message hides.
  { field: "discoveryExclusions", maxItems: 16, accepts: isDiscoveryExclusionFact, narrate: namedEntryReason },
]);

/** The verdict for one family, or null when the field is absent or acceptable. */
function snapshotFamilyVerdict(value: Record<string, unknown>, rule: SnapshotFamilyRule): string | null {
  const targets = value[rule.field];
  if (targets === undefined) return null;
  if (Array.isArray(targets) && targets.length <= rule.maxItems && targets.every(rule.accepts)) return null;
  return rule.narrate?.(targets, rule) ?? `invalid_snapshot:${rule.field}`;
}

/**
 * The reason a family with opaque entries was refused, naming why and which entry: an entry the Mod
 * emitted but the Host cannot read is exactly what a field-only message hides.
 */
function namedEntryReason(targets: unknown, rule: SnapshotFamilyRule): string {
  if (!Array.isArray(targets)) return `invalid_snapshot:${rule.field}:not_an_array`;
  if (targets.length > rule.maxItems) return `invalid_snapshot:${rule.field}:count=${targets.length}`;
  const index = targets.findIndex((entry) => !rule.accepts(entry));
  const entry: unknown = targets[index];
  // WHICH FIELD is what the reader needs. A null is the failure this family actually had (measured 2026-11-09: a
  // nullable C# member serialised as `"daysToHarvest": null` and the whole snapshot was refused), and naming only the
  // entry's key set left the reader to diff two lists. The null keys are printed by name.
  const nullKeys = isRecord(entry)
    ? Object.keys(entry).filter((key) => (entry as Record<string, unknown>)[key] === null)
    : [];
  return `invalid_snapshot:${rule.field}:entry${index}:keys=${
    isRecord(entry) ? Object.keys(entry).join("|") : typeof entry
  }${nullKeys.length > 0 ? `:nulls=${nullKeys.join("|")}` : ""}`;
}

/**
 * Why a recipe row was refused: the two spellings of its one availability fact, printed side by side.
 *
 * `ingredientsAvailable` is `missingIngredients.length === 0` (`isRecipeTargetFact` asserts it), so a row whose halves
 * disagree is `recipe_row_two_spellings:ingredientsAvailable=<b>:missingIngredients=<n>` rather than a key list: the
 * reader's next move is to find which half the producer computed from something other than the engine's own gate. Any
 * OTHER refusal - a missing key, a bad id, a non-short entry - stays the named-entry reading.
 */
function recipeEntryReason(targets: unknown, rule: SnapshotFamilyRule): string {
  if (!Array.isArray(targets)) return `invalid_snapshot:${rule.field}:not_an_array`;
  if (targets.length > rule.maxItems) return `invalid_snapshot:${rule.field}:count=${targets.length}`;
  const entry: unknown = targets.find((candidate) => !rule.accepts(candidate));
  const missing = isRecord(entry) ? entry.missingIngredients : undefined;
  const available = isRecord(entry) ? entry.ingredientsAvailable : undefined;
  if (!Array.isArray(missing) || typeof available !== "boolean" || available === (missing.length === 0))
    return namedEntryReason(targets, rule);
  return `recipe_row_two_spellings:ingredientsAvailable=${String(available)}:missingIngredients=${String(missing.length)}`;
}

/** The first family its table rule refuses, or null when every family is acceptable. */
function firstSnapshotFamilyVerdict(value: Record<string, unknown>): string | null {
  for (const rule of SNAPSHOT_FAMILY_RULES) {
    const verdict = snapshotFamilyVerdict(value, rule);
    if (verdict !== null) return verdict;
  }
  return null;
}

/**
 * THE DEPTH IS AN INTEGER OR NOTHING: a shaft reports its level, the surface reports `null`, and a string or a fraction is
 * a frame this Mod never wrote.
 */
/**
 * A FLOOR IS A POSITIVE INTEGER, BUT "HOW DEEP SHE HAS EVER BEEN" IS ZERO ON A FRESH FARMHAND - and that zero is a fact,
 * not a missing reading. MEASURED 2026-12-07: treating `deepestMineLevel: 0` as invalid made every snapshot on day 1 refuse
 * (`invalid_snapshot:deepestMineLevel`), the bridge closed, and the companion player's control pipe hit EOF three seconds
 * after placement - a run that died in 30 seconds with nothing in any log naming the cause.
 */
function isMineDepth(reported: unknown, minimum: number): boolean {
  if (reported === undefined || reported === null) return true;
  return Number.isSafeInteger(reported) && (reported as number) >= minimum;
}

/**
 * ONE VERDICT PER KEY, NAMED AFTER IT. The wire-declaration agreement resolves a scalar's validator by name
 * (`<key>Verdict`), the way `acceptedDailyQuestVerdict` is resolved for its own key - so a shared
 * `mineDepthVerdict` would leave both keys looking unnamed even though it read them.
 */
function mineLevelVerdict(value: Record<string, unknown>): string | null {
  return isMineDepth(value.mineLevel, 1) ? null : "invalid_snapshot:mineLevel";
}

function deepestMineLevelVerdict(value: Record<string, unknown>): string | null {
  return isMineDepth(value.deepestMineLevel, 0) ? null : "invalid_snapshot:deepestMineLevel";
}

/** `acceptedDailyQuest` is a scalar, but both paths report it, so it lives beside the families. */
function acceptedDailyQuestVerdict(value: Record<string, unknown>): string | null {
  return value.acceptedDailyQuest !== undefined && typeof value.acceptedDailyQuest !== "boolean"
    ? "invalid_snapshot:acceptedDailyQuest"
    : null;
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "boolean";
}

function diagnoseSnapshot(value: Record<string, unknown>): string {
  const familyVerdict = firstSnapshotFamilyVerdict(value);
  if (familyVerdict !== null) return familyVerdict;
  const dailyQuestVerdict = acceptedDailyQuestVerdict(value);
  const mineLevelVerdictHere = mineLevelVerdict(value);
  if (mineLevelVerdictHere !== null) return mineLevelVerdictHere;
  const deepestMineLevelVerdictHere = deepestMineLevelVerdict(value);
  if (deepestMineLevelVerdictHere !== null) return deepestMineLevelVerdictHere;
  if (dailyQuestVerdict !== null) return dailyQuestVerdict;
  if (!Number.isSafeInteger(value.revision)) return "invalid_snapshot:revision";
  // THE CAP COUNTS, NAMED ONE BY ONE. The decision path admits each `…Omitted` number and the diagnostic did not name any of
  // them, so the wire-declaration agreement reported seven keys as "named by the decision path only": a frame could carry a
  // string in one and the diagnostic would explain some other refusal. Each key is written out here because the agreement
  // reads this source and a loop over a list would name none of them.
  if (value.fixedInteractionPointsOmitted !== undefined && value.fixedInteractionPointsOmitted !== null && !isNonNegativeSafeInteger(value.fixedInteractionPointsOmitted))
    return "invalid_snapshot:fixedInteractionPointsOmitted";
  if (value.soilTilesOmitted !== undefined && value.soilTilesOmitted !== null && !isNonNegativeSafeInteger(value.soilTilesOmitted))
    return "invalid_snapshot:soilTilesOmitted";
  if (value.farmBuildingTargetsOmitted !== undefined && value.farmBuildingTargetsOmitted !== null && !isNonNegativeSafeInteger(value.farmBuildingTargetsOmitted))
    return "invalid_snapshot:farmBuildingTargetsOmitted";
  if (value.discoveryExclusionsOmitted !== undefined && value.discoveryExclusionsOmitted !== null && !isNonNegativeSafeInteger(value.discoveryExclusionsOmitted))
    return "invalid_snapshot:discoveryExclusionsOmitted";
  if (value.seedSupplyTargetsOmitted !== undefined && value.seedSupplyTargetsOmitted !== null && !isNonNegativeSafeInteger(value.seedSupplyTargetsOmitted))
    return "invalid_snapshot:seedSupplyTargetsOmitted";
  if (value.worldObjectTargetsOmitted !== undefined && value.worldObjectTargetsOmitted !== null && !isNonNegativeSafeInteger(value.worldObjectTargetsOmitted))
    return "invalid_snapshot:worldObjectTargetsOmitted";
  if (value.otherFarmersOmitted !== undefined && value.otherFarmersOmitted !== null && !isNonNegativeSafeInteger(value.otherFarmersOmitted))
    return "invalid_snapshot:otherFarmersOmitted";
  if (value.waterTargetsOmitted !== undefined && value.waterTargetsOmitted !== null && !isNonNegativeSafeInteger(value.waterTargetsOmitted))
    return "invalid_snapshot:waterTargetsOmitted";
  if (typeof value.location !== "string") return "invalid_snapshot:location";
  if (!(isRecord(value.tile) && isFiniteNumber(value.tile.x) && isFiniteNumber(value.tile.y)))
    return "invalid_snapshot:tile";
  if (!isFiniteNumber(value.stamina)) return "invalid_snapshot:stamina";
  // The wallet the affordability refusal reads. A balance that is a string or a negative is a number nobody can
  // subtract a price from, and `undefined` is the not-measured state the refusal must leave alone rather than refuse on.
  if (value.money !== undefined && value.money !== null && !isNonNegativeSafeInteger(value.money))
    return "invalid_snapshot:money";
  if (typeof value.exhausted !== "boolean") return "invalid_snapshot:exhausted";
  // The disposition is a CLOSED set, checked where the decision is made: a planner that switched on an
  // unknown kind would silently treat it as not-a-disposition. An earlier version of this check landed in
  // `diagnoseSnapshot` instead - the two functions share the `exhausted` line, and the edit took the first
  // occurrence - so the decision path accepted a kind the diagnostic would have named.
  if (value.actorDispositionKind !== undefined) {
    if (typeof value.actorDispositionKind !== "string") return "invalid_snapshot:actorDispositionKind";
    if (!["idle", "modal", "event", "pass_out", "transient"].includes(value.actorDispositionKind))
      return `invalid_snapshot:actorDispositionKind:${value.actorDispositionKind}`;
    if (
      value.actorDispositionDetail !== undefined &&
      value.actorDispositionDetail !== null &&
      typeof value.actorDispositionDetail !== "string"
    )
      return "invalid_snapshot:actorDispositionDetail";
    if (value.actorDispositionActionOwned !== undefined && typeof value.actorDispositionActionOwned !== "boolean")
      return "invalid_snapshot:actorDispositionActionOwned";
  }
  if (!isFiniteNumber(value.health)) return "invalid_snapshot:health";
  if (typeof value.actionable !== "boolean") return "invalid_snapshot:actionable";
  // The night's location verdict, which the projection's Sleep line reads: a number here would be read as a verdict by
  // a `=== true` test and silently refuse a night the executor admits.
  if (!isOptionalBoolean(value.sleepAdmitsHere)) return "invalid_snapshot:sleepAdmitsHere";
  if (!isOptionalBoolean(value.fishingAdmitsHere)) return "invalid_snapshot:fishingAdmitsHere";
  if (!isBcp47Locale(value.presentationLocale)) return "invalid_snapshot:presentationLocale";
  // Time context: bounded non-negative integers, so no consumer can be handed a
  // nonsense clock. Zero is the "unknown" value the Mod uses when the world is
  // not ready, which is why non-negative and not positive.
  if (!isNonNegativeSafeInteger(value.timeOfDay) || value.timeOfDay > 2600) return "invalid_snapshot:timeOfDay";
  if (!isNonNegativeSafeInteger(value.dayOfMonth) || value.dayOfMonth > 28) return "invalid_snapshot:dayOfMonth";
  if (!isNonNegativeSafeInteger(value.seasonIndex) || value.seasonIndex > 3) return "invalid_snapshot:seasonIndex";
  if (!isNonNegativeSafeInteger(value.year)) return "invalid_snapshot:year";
  if (value.weather !== undefined && value.weather !== null && !isWeatherToken(value.weather))
    return "invalid_snapshot:weather";
  if (value.currentTool !== undefined && value.currentTool !== null && typeof value.currentTool !== "string")
    return "invalid_snapshot:currentTool";
  if (
    value.currentToolSlot !== undefined &&
    value.currentToolSlot !== null &&
    !isNonNegativeSafeInteger(value.currentToolSlot)
  )
    return "invalid_snapshot:currentToolSlot";
  if (
    value.currentToolSlotItem !== undefined &&
    value.currentToolSlotItem !== null &&
    typeof value.currentToolSlotItem !== "string"
  )
    return "invalid_snapshot:currentToolSlotItem";
  if (value.inventorySlots !== undefined && !Number.isSafeInteger(value.inventorySlots))
    return "invalid_snapshot:inventorySlots";
  if (
    value.artifactSpotFarmSourceCount !== undefined &&
    value.artifactSpotFarmSourceCount !== null &&
    (typeof value.artifactSpotFarmSourceCount !== "number" ||
      !Number.isSafeInteger(value.artifactSpotFarmSourceCount) ||
      value.artifactSpotFarmSourceCount < 0)
  )
    return "invalid_snapshot:artifactSpotFarmSourceCount";
  // Bounded-family omission counts: each is optional, non-negative safe integer when present.
  for (const omittedField of [
    "fixedInteractionPointsOmitted",
    "soilTilesOmitted",
    "farmBuildingTargetsOmitted",
    "worldObjectTargetsOmitted",
    "otherFarmersOmitted",
    "discoveryExclusionsOmitted",
    "seedSupplyTargetsOmitted",
  ] as const) {
    const count = value[omittedField];
    if (count !== undefined && count !== null && !isNonNegativeSafeInteger(count))
      return `invalid_snapshot:${omittedField}`;
  }
  // A scalar record, not a family, so it is checked here rather than by `SNAPSHOT_FAMILY_RULES`. Absent means the Mod did
  // not measure it (the container actions were not advertised); a present one must be the whole shape.
  if (value.chestsSummary !== undefined && !isChestsSummaryFact(value.chestsSummary))
    return "invalid_snapshot:chestsSummary";
  if (!isStringArray(value.capabilities)) return "invalid_snapshot:capabilities";
  if (!isNonNegativeSafeInteger(value.catalogRevision)) return "invalid_snapshot:catalogRevision";
  if (!isUniqueOpaqueIdArray(value.enabledActionIds)) return "invalid_snapshot:enabledActionIds";
  if (
    value.activeExecution !== undefined &&
    value.activeExecution !== null &&
    (!isRecord(value.activeExecution) || validateActiveExecution(value.activeExecution) !== null)
  )
    // WHICH CLAUSE, because ten predicates answer one code. Measured `multiplayer-loop-dfa64643` and `multiplayer-loop-73b4a9ec`:
    // both runs closed with `invalid_snapshot:activeExecution` while the in-flight action was `move_to_tile`, and the payload
    // the timeline recorded passes every predicate a reader can test by hand - so the code named the frame and not the
    // reason, and the defect could not be fixed from the artifacts. The clause is a schema word, never a player value.
    return `invalid_snapshot:activeExecution:${
      isRecord(value.activeExecution)
        ? (validateActiveExecution(value.activeExecution) ?? "unknown_clause")
        : "not_an_object"
    }`;
  // The key set, which this function did NOT check: an unexpected key therefore made it return its
  // "accepted" sentinel, the bridge's guard discarded that, and the operator saw a bare
  // `invalid_snapshot` naming nothing. Keys are schema names, so naming them leaks no player data.
  if (!hasOnlyKeys(value, SNAPSHOT_KEYS)) {
    const unexpected = Object.keys(value)
      .filter((key) => !(SNAPSHOT_KEYS as readonly string[]).includes(key))
      .sort();
    if (unexpected.length > 0) return `invalid_snapshot:unexpected_keys:${unexpected.join(",")}`;
    return "invalid_snapshot:missing_required_key";
  }

  return "accepted";
}

/**
 * The non-family snapshot members the decision path requires.
 *
 * These rules are deliberately NOT shared with `diagnoseSnapshot`: three of them genuinely differ
 * (the `tile` key set is only demanded here, `weather` may not be null here, and `actorDispositionKind` is
 * only type-checked here while the diagnostic enforces the closed set), so merging the two would change
 * which snapshots the bridge admits. What they may NOT do is differ by OMISSION: a member this function
 * forgets is a member `validateSnapshot` admits with any value, and a check that exists only in the
 * diagnostic refuses nothing - it runs after the frame was already admitted. `declaration-agreement.test.ts`
 * holds every scalar the Mod publishes to being named here, so a member added to one path and not the other
 * fails by name.
 */
function snapshotDecisionScalarsAccepted(value: Record<string, unknown>): boolean {
  return (
    Number.isSafeInteger(value.revision) &&
    typeof value.location === "string" &&
    isRecord(value.tile) &&
    hasExactKeys(value.tile, ["x", "y"]) &&
    isFiniteNumber(value.tile.x) &&
    isFiniteNumber(value.tile.y) &&
    isFiniteNumber(value.stamina) &&
    // The window the observation looked through. A frame without it reads as "every tile was looked at" to the selection
    // answer, which is the one direction that turns "never read" into "measured empty".
    isNonNegativeSafeInteger(value.discoveryRadius) &&
    value.discoveryRadius <= TILE_COORDINATE_MAXIMUM &&
    // The wallet a price is compared with. Absent is the unmeasured state (`no world was ready`), so only a present
    // value has to be a non-negative integer: a string here would be read as "she can afford it" by every `>` test.
    (value.money === undefined || value.money === null || isNonNegativeSafeInteger(value.money)) &&
    typeof value.exhausted === "boolean" &&
    (value.actorDispositionKind === undefined || typeof value.actorDispositionKind === "string") &&
    // The disposition's detail and ownership answer, both of which the diagnostic already names: a modal
    // class read as a number and an ownership flag read as a string are the same defect `actorDispositionKind`
    // was moved here for (see the comment in `diagnoseSnapshot`).
    (value.actorDispositionDetail === undefined ||
      value.actorDispositionDetail === null ||
      typeof value.actorDispositionDetail === "string") &&
    (value.actorDispositionActionOwned === undefined || typeof value.actorDispositionActionOwned === "boolean") &&
    isFiniteNumber(value.health) &&
    typeof value.actionable === "boolean" &&
    isOptionalBoolean(value.sleepAdmitsHere) &&
    isOptionalBoolean(value.fishingAdmitsHere) &&
    (value.currentTool === undefined || value.currentTool === null || typeof value.currentTool === "string") &&
    // The tool slot and the item occupying it, the pair `currentTool` is answered with: a slot is a non-negative
    // integer and the occupant is a qualified id or absent. Both were named only by the diagnostic.
    (value.currentToolSlot === undefined ||
      value.currentToolSlot === null ||
      isNonNegativeSafeInteger(value.currentToolSlot)) &&
    (value.currentToolSlotItem === undefined ||
      value.currentToolSlotItem === null ||
      typeof value.currentToolSlotItem === "string") &&
    (value.inventorySlots === undefined || Number.isSafeInteger(value.inventorySlots)) &&
    isBcp47Locale(value.presentationLocale) &&
    isNonNegativeSafeInteger(value.timeOfDay) &&
    value.timeOfDay <= 2600 &&
    isNonNegativeSafeInteger(value.dayOfMonth) &&
    value.dayOfMonth <= 28 &&
    isNonNegativeSafeInteger(value.seasonIndex) &&
    value.seasonIndex <= 3 &&
    isNonNegativeSafeInteger(value.year) &&
    (value.weather === undefined || isWeatherToken(value.weather)) &&
    (value.artifactSpotFarmSourceCount === undefined ||
      value.artifactSpotFarmSourceCount === null ||
      (typeof value.artifactSpotFarmSourceCount === "number" &&
        Number.isSafeInteger(value.artifactSpotFarmSourceCount) &&
        value.artifactSpotFarmSourceCount >= 0)) &&
    (value.fixedInteractionPointsOmitted === undefined ||
      value.fixedInteractionPointsOmitted === null ||
      isNonNegativeSafeInteger(value.fixedInteractionPointsOmitted)) &&
    (value.soilTilesOmitted === undefined ||
      value.soilTilesOmitted === null ||
      isNonNegativeSafeInteger(value.soilTilesOmitted)) &&
    (value.farmBuildingTargetsOmitted === undefined ||
      value.farmBuildingTargetsOmitted === null ||
      isNonNegativeSafeInteger(value.farmBuildingTargetsOmitted)) &&
    (value.worldObjectTargetsOmitted === undefined ||
      value.worldObjectTargetsOmitted === null ||
      isNonNegativeSafeInteger(value.worldObjectTargetsOmitted)) &&
    (value.seedSupplyTargetsOmitted === undefined ||
      value.seedSupplyTargetsOmitted === null ||
      isNonNegativeSafeInteger(value.seedSupplyTargetsOmitted)) &&
    (value.otherFarmersOmitted === undefined ||
      value.otherFarmersOmitted === null ||
      isNonNegativeSafeInteger(value.otherFarmersOmitted)) &&
    (value.discoveryExclusionsOmitted === undefined ||
      value.discoveryExclusionsOmitted === null ||
      isNonNegativeSafeInteger(value.discoveryExclusionsOmitted)) &&
    (value.waterTargetsOmitted === undefined ||
      value.waterTargetsOmitted === null ||
      isNonNegativeSafeInteger(value.waterTargetsOmitted)) &&
    (value.chestsSummary === undefined || isChestsSummaryFact(value.chestsSummary)) &&
    isStringArray(value.capabilities) &&
    isNonNegativeSafeInteger(value.catalogRevision) &&
    isUniqueOpaqueIdArray(value.enabledActionIds) &&
    (value.activeExecution === undefined ||
      value.activeExecution === null ||
      (isRecord(value.activeExecution) && validateActiveExecution(value.activeExecution) === null))
  );
}

/**
 * The decision path. Every array family is decided by `SNAPSHOT_FAMILY_RULES`, so a family can no
 * longer be validated here and forgotten by the diagnostic. The reason stays the bare
 * `invalid_snapshot` that `local-stardew-bridge` resolves through `diagnoseSnapshot` into the field
 * and entry name; that is why a family fault is reported by name on the diagnostic path and not here.
 */
function validateSnapshot(value: Record<string, unknown>): string | null {
  if (!hasOnlyKeys(value, SNAPSHOT_KEYS)) return "invalid_snapshot";
  if (firstSnapshotFamilyVerdict(value) !== null) return "invalid_snapshot";
  if (acceptedDailyQuestVerdict(value) !== null) return "invalid_snapshot";
  if (mineLevelVerdict(value) !== null || deepestMineLevelVerdict(value) !== null) return "invalid_snapshot";
  return snapshotDecisionScalarsAccepted(value) ? null : "invalid_snapshot";
}

/**
 * The structural half of an execution request: what the frame says about itself, decided without a snapshot.
 *
 * Every payload is held to the SAME requirement set whatever its `action` says, and each refusal is the code
 * `EXECUTION_REQUEST_REQUIREMENTS` gives that field - `invalid_request` for the key set, `invalid_request_id` for the two
 * ids, `unknown_action` for the vocabulary, `invalid_args` for `args`, `stale_snapshot` for `expectedRevision` and
 * `invalid_deadline` for `deadlineMs` - so a frame refused here is refused for the reason the declaration would give.
 * What depends on the action is an ARGUMENT rule, and `EXECUTION_REQUEST_ARGUMENT_RULES` is where those live and where
 * they are decided against a snapshot; the vocabulary is that same declaration's key set, read through
 * `isExecutionAction`, so nothing carries a second list of action ids.
 *
 * The rows are decided in the declaration's order. The last two ask only the shape half of their row, because the row on
 * the send path compares `expectedRevision` with the live snapshot and `deadlineMs` with a clock, and the transport
 * boundary has neither.
 *
 * Measured on the expression this replaced (1 + 27 + 74 = 102 actions): `clear_fish_pond` alone had the key set and the
 * two ids; 27 actions were admitted by `value.action === "<id>"` alone, with no field read at all; 74 had `args`,
 * `expectedRevision` and `deadlineMs` but no identity. `&&` binds tighter than `||`, so the grouping read as one
 * conjunction and was three disjuncts - a frame carrying `{ action: "build_farm_building" }` and nothing else was
 * admitted. `protocol.test.ts` walks the declaration's whole population and refuses each action once per required field.
 */
function validateExecutionRequestEnvelope(value: Record<string, unknown>): string | null {
  if (!hasExactKeys(value, EXECUTION_ENVELOPE_REQUEST_KEYS)) return "invalid_request";
  if (!(isOpaqueId(value.requestId) && isOpaqueId(value.idempotencyKey))) return "invalid_request_id";
  if (!isExecutionAction(value.action)) return "unknown_action";
  if (!isRecord(value.args) || Object.keys(value.args).length > EXECUTION_REQUEST_ARGUMENT_CEILING)
    return "invalid_args";
  if (!Number.isSafeInteger(value.expectedRevision)) return "stale_snapshot";
  if (typeof value.deadlineMs !== "number" || !Number.isFinite(value.deadlineMs)) return "invalid_deadline";
  return null;
}

/**
 * WHICH CLAUSE OF A RECEIPT REFUSED IT. Every one of these checks used to answer `invalid_receipt`, so a refused receipt named nothing:
 * measured 2026-11-26, sixty runs ended with `bridge_frame_refused:execution_receipt:invalid_receipt` and six different clauses could have
 * produced it. The wire code stays `invalid_receipt` (`protocol.ts:3159` returns it into the message validator, i.e. it is protocol vocabulary);
 * this function exists so a diagnostic can name the member.
 */
function receiptRefusalClause(value: Record<string, unknown>): string | null {
  const allowedKeys = ["executionId", "requestId", "actionId", "state", "reasonCode", "revision", "evidence", "origin"];
  if ("observation" in value) allowedKeys.push("observation");
  if ("piggybackedScene" in value) allowedKeys.push("piggybackedScene");
  if ("nativeNotices" in value) allowedKeys.push("nativeNotices");
  if ("ownerKind" in value) allowedKeys.push("ownerKind");
  if ("interruptible" in value) allowedKeys.push("interruptible");
  if ("chore" in value) allowedKeys.push("chore");
  if (!hasExactKeys(value, allowedKeys))
    return `keys_unexpected:${
      Object.keys(value)
        .filter((key) => !allowedKeys.includes(key))
        .slice(0, 4)
        .join(",") || "missing"
    }`;
  if (!isOpaqueId(value.executionId)) return "execution_id";
  if (!isOpaqueId(value.requestId)) return "request_id";
  if (typeof value.actionId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.actionId)) return "action_id";
  if (typeof value.state !== "string" || !EXECUTION_STATES.includes(value.state as ExecutionState)) return "state";
  if (!isReasonCode(value.reasonCode)) return "reason_code";
  if (validateExecutionOrigin(value.origin) !== null) return "origin";
  if (!Number.isSafeInteger(value.revision)) return "revision";
  if (value.evidence !== null && !isRecord(value.evidence)) return "evidence";
  if (value.ownerKind !== undefined && (typeof value.ownerKind !== "string" || value.ownerKind.length > 128))
    return "owner_kind";
  if (value.interruptible !== undefined && typeof value.interruptible !== "boolean") return "interruptible";
  if ("chore" in value && value.chore !== null && typeof value.chore !== "string") return "chore";
  if ("observation" in value && value.observation !== null && validateLocalObservation(value.observation) !== null)
    return "observation";
  if (
    "piggybackedScene" in value &&
    value.piggybackedScene !== null &&
    validateObserveSceneResult(value.piggybackedScene as Record<string, unknown>) !== null
  )
    return "piggybacked_scene";
  if ("nativeNotices" in value && value.nativeNotices !== null && !isNativeNotices(value.nativeNotices))
    return "native_notices";
  return null;
}

function validateReceipt(value: Record<string, unknown>): string | null {
  return receiptRefusalClause(value) === null ? null : "invalid_receipt";
}

/** Diagnostic-only: the clause a receipt would be refused by, or null. Never used as a wire code. */
export function describeReceiptRefusalClause(value: unknown): string | null {
  if (!isRecord(value)) return "not_an_object";
  const clause = receiptRefusalClause(value);
  // THE VALUE ITSELF, for the one clause whose answer is a string: "reason_code" says which field, not why it failed.
  if (clause === "reason_code") return `reason_code:${String(value.reasonCode).slice(0, 64)}`;
  return clause;
}

/**
 * Raw native notice text is forwarded verbatim, so only the transport shape is
 * bounded: at most 8 short strings, each non-empty and single-line.
 */
function isNativeNotices(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_NATIVE_NOTICES &&
    value.every(
      (item) =>
        typeof item === "string" &&
        item.length >= 1 &&
        item.length <= MAX_NATIVE_NOTICE_CHARS &&
        item.trim().length > 0,
    )
  );
}

export function isWorldFactPayload(value: unknown): value is WorldFactPayload {
  return isRecord(value) && validateWorldFact(value) === null;
}

export function isWorldFactMessage(value: unknown): value is Envelope<"world_fact", WorldFactPayload> {
  return isRecord(value) && value.type === "world_fact" && isWorldFactPayload(value.payload);
}

export const MAX_BODY_PROGRAM_RECENT_PROGRAMS = 8;

const BODY_PROGRAM_VALIDATION_RULES: BodyProgramValidationRules = Object.freeze({
  maxNodes: MAX_BODY_PROGRAM_NODES,
  maxBindingsPerNode: MAX_BODY_PROGRAM_BINDINGS_PER_NODE,
  maxRecentPrograms: MAX_BODY_PROGRAM_RECENT_PROGRAMS,
  maxRefusalDetailLength: MAX_BODY_PROGRAM_REFUSAL_DETAIL_LENGTH,
  maxRecoveryDiagnosticLength: MAX_BODY_PROGRAM_RECOVERY_DIAGNOSTIC_LENGTH,
  maxProofLength: MAX_BODY_PROGRAM_PROOF_LENGTH,
  isHintWithinBound: (value: { readonly hint: string }) => value.hint.length <= 256,
  isValidNodeState: (state) =>
    typeof state === "string" && (BODY_PROGRAM_NODE_STATES as readonly string[]).includes(state),
  allowsRefusalDetail: (state) => BODY_PROGRAM_REFUSAL_DETAIL_NODE_STATES.has(state as BodyProgramNodeState),
  allowsProof: (state) => BODY_PROGRAM_PROOF_NODE_STATES.has(state as BodyProgramNodeState),
});
export function validateBodyProgramCandidateRequest(v: Record<string, unknown>): string | null {
  return validateBodyProgramCandidate(v, BODY_PROGRAM_VALIDATION_RULES);
}
export function validateBodyProgramVerificationResult(v: Record<string, unknown>): string | null {
  return validateBodyProgramVerification(v);
}
export function validateBodyProgramSubmitResult(v: Record<string, unknown>): string | null {
  return validateBodyProgramSubmit(v, BODY_PROGRAM_VALIDATION_RULES);
}
export function validateBodyProgramStopResult(p: Record<string, unknown>): string | null {
  return validateBodyProgramStop(p, BODY_PROGRAM_VALIDATION_RULES);
}
export function validateBodyProgramReprioritizeResult(p: Record<string, unknown>): string | null {
  return validateBodyProgramReprioritize(p, BODY_PROGRAM_VALIDATION_RULES);
}
export function validateBodyProgramStatusResult(v: Record<string, unknown>): string | null {
  return validateBodyProgramStatus(v, BODY_PROGRAM_VALIDATION_RULES);
}
export function validateBodyProgramEventsResult(v: Record<string, unknown>): string | null {
  return validateBodyProgramEvents(v);
}

function isSoilTile(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["x", "y", "surface", "surfaceOwner", "blockX", "blockY", "blockW", "blockH"]) &&
    isTileCoordinate(value.x) &&
    isTileCoordinate(value.y) &&
    // NO TILE STATE: this family publishes SITES, so whether the tile is already under the Hoe is not a fact a row here
    // can carry - the discovery skips those tiles and `hoeDirtTargets` publishes them instead. A row that carried
    // `hoeDirt` would be the split undone at the wire, which `hasOnlyKeys` refuses.

    // What the ground IS. A tile the Mod could not measure says `not_measured:<x>,<y>:<why>`, which is a word in this
    // same field - a row that omitted it instead would read as soil, and soil is the answer this field exists to stop
    // being assumed.
    isSurfaceWord(value.surface) &&
    isSurfaceOwner(value.surfaceOwner) &&
    // The connected strip the tile belongs to. Every side is required: a row without a box would be a row a reader
    // cannot plan a rectangle from, which is the defect the box exists for.
    isTileCoordinate(value.blockX) &&
    isTileCoordinate(value.blockY) &&
    typeof value.blockW === "number" &&
    Number.isSafeInteger(value.blockW) &&
    value.blockW >= 1 &&
    typeof value.blockH === "number" &&
    Number.isSafeInteger(value.blockH) &&
    value.blockH >= 1
  );
}

function isWeatherToken(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (value === "sunny" ||
      value === "rain" ||
      value === "snow" ||
      value === "lightning" ||
      value === "debris" ||
      value === "unknown")
  );
}

function isWarp(value: unknown): boolean {
  // `accessible` is OPTIONAL: the Mod's serializer omits a null member (WhenWritingNull), so a leg it
  // could not measure carries no key at all. ABSENT and `null` both mean "not measured" and must never
  // be read as `false`. A `hasExactKeys` list here would refuse the Mod's own payload and close the
  // bridge (the `tailoringTargets` failure), so the key set stays open and the optional member is
  // type-checked when it is present.
  //
  // `opensAt`/`closesAt`/`hoursUnknown` are the door's own trading window and are optional for the same reason: the
  // Mod writes them only on a doorway that declares one. They are allowed here rather than in a second validator
  // because `warps` and `doorTargets` are one row shape on this wire, and the producer (`DiscoverDoorTargets`) only
  // ever writes them on a door row.
  if (
    !(
      isRecord(value) &&
      hasOnlyKeys(value, [
        "sourceX",
        "sourceY",
        "targetLocation",
        "targetX",
        "targetY",
        "accessible",
        "opensAt",
        "closesAt",
        "hoursUnknown",
      ])
    )
  )
    return false;
  return (
    isWarpSourceCoordinate(value.sourceX) &&
    isWarpSourceCoordinate(value.sourceY) &&
    typeof value.targetLocation === "string" &&
    value.targetLocation.length > 0 &&
    value.targetLocation.length <= 256 &&
    isTileCoordinate(value.targetX) &&
    isTileCoordinate(value.targetY) &&
    (value.accessible === undefined || value.accessible === null || typeof value.accessible === "boolean") &&
    // A window is a PAIR or it is not a window: one end alone is a number no reader can compare, so the two ends are
    // judged together (one rule, in `isDeclaredWindow`) rather than each on its own.
    isDeclaredWindow(value.opensAt, value.closesAt) &&
    // The window and the not-measured reason are answers to the same question, so never both: a row that states hours
    // and also says they could not be measured is a row whose reader has to choose which half to believe.
    (value.hoursUnknown === undefined ||
      (value.opensAt === undefined &&
        typeof value.hoursUnknown === "string" &&
        value.hoursUnknown.length >= 1 &&
        value.hoursUnknown.length <= 64))
  );
}

/** The exact key set a wire active execution may carry. */
const ACTIVE_EXECUTION_KEYS = Object.freeze([
  "executionId",
  "requestId",
  "action",
  "state",
  "reasonCode",
  "evidence",
  "ownerKind",
  "interruptible",
  "phase",
  "cancelSafe",
] as const);

function validateActiveExecution(value: Record<string, unknown>): string | null {
  // `ownerKind`/`interruptible`/`phase`/`cancelSafe` are OPTIONAL, so an older Mod that does not send them still
  // validates - but a newer one that does must not be refused, which is exactly what happened when the Mod gained
  // the first two and this list did not (every in-flight snapshot would have been `invalid_snapshot` and closed the
  // bridge). The additions are declared HERE, once, so the next field cannot be forgotten in a second list.
  //
  // AND EACH PREDICATE NAMES ITSELF. One `invalid_active_execution` for ten clauses is the same defect as a gate that says
  // only "failed". Measured `multiplayer-loop-dfa64643` and `multiplayer-loop-73b4a9ec`: both closed on
  // `invalid_snapshot:activeExecution` with a payload that passes every check a reader can reproduce by hand, so the code
  // named the frame and not the reason. The clause is a schema word, never a player value.
  if (!hasOnlyKeys(value, [...ACTIVE_EXECUTION_KEYS])) return "unexpected_key";
  if (!isOpaqueId(value.executionId)) return "executionId";
  if (!isOpaqueId(value.requestId)) return "requestId";
  if (typeof value.action !== "string" || value.action.length > 128) return "action";
  if (typeof value.state !== "string" || !EXECUTION_STATES.includes(value.state as ExecutionState)) return "state";
  if (!isReasonCode(value.reasonCode)) return "reasonCode";
  if (!(value.evidence === null || isRecord(value.evidence))) return "evidence";
  if (value.ownerKind !== undefined && !(typeof value.ownerKind === "string" && value.ownerKind.length <= 128))
    return "ownerKind";
  if (value.interruptible !== undefined && typeof value.interruptible !== "boolean") return "interruptible";
  if (value.phase !== undefined && !(typeof value.phase === "string" && value.phase.length <= 64)) return "phase";
  if (value.cancelSafe !== undefined && typeof value.cancelSafe !== "boolean") return "cancelSafe";
  return null;
}
function isScope(value: unknown): value is Scope {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["integrationId", "saveId", "worldId", "playerId", "companionId"]) &&
    ["integrationId", "saveId", "worldId", "playerId", "companionId"].every(
      (key) => typeof value[key] === "string" && isOpaqueId(value[key]),
    )
  );
}
function isBcp47Locale(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,16}){0,3}$/.test(value);
}
function validToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{16,256}$/.test(value);
}

import { isValidActionDescriptor } from "./protocol-action-descriptor.js";

export { isValidActionDescriptor };

/**
 * One registration of the list `hello_ack` publishes, in the Mod's own declaration.
 *
 * Uniqueness among the list is the LIST's fact and stays in `helloAckMemberFaults`; every other question is this one
 * member's, so the validator and the refusal that names the drifting registration cannot state two contracts.
 */
function isValidActionRegistration(item: unknown): item is Readonly<Record<string, unknown>> & { actionId: string } {
  if (!isRecord(item)) return false;
  const allowedKeys =
    "descriptor" in item
      ? ["actionId", "familyId", "identityVersion", "lifecycle", "kind", "descriptor"]
      : ["actionId", "familyId", "identityVersion", "lifecycle", "kind"];
  if (!hasExactKeys(item, allowedKeys)) return false;
  if (!(isOpaqueId(item.actionId) && isOpaqueId(item.familyId))) return false;
  if (
    typeof item.identityVersion !== "number" ||
    !Number.isSafeInteger(item.identityVersion) ||
    item.identityVersion < 1
  )
    return false;
  if (!(STARDEW_MATURITY_TIERS as readonly string[]).includes(item.lifecycle as string)) return false;
  if (item.kind !== "execution" && item.kind !== "read_only") return false;
  if ("descriptor" in item && (item.descriptor === undefined || !isValidActionDescriptor(item.descriptor)))
    return false;
  return true;
}
function isValidRuntimeAttestation(role: unknown, generation: unknown): boolean {
  return role === "farmhand_client"
    ? isOpaqueId(generation)
    : (role === "native_local_fixture" || role === "unattested") && generation === null;
}
/** The `equip_tool` selector vocabulary: the same words a tool slot's published `category` and a `tool:<category>`
 * claim use, so a claim, a selector and a slot can never name one tool three ways. */
export const TOOL_SELECTOR_VALUES: ReadonlySet<string> = TOOL_CATEGORY_VALUES;

/** equip_tool/v2 semantic category selector; slot stays Mod-private. */
function isToolSelector(value: unknown): value is string {
  return typeof value === "string" && TOOL_SELECTOR_VALUES.has(value);
}
