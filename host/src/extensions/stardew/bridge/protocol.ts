import { randomUUID } from "node:crypto";
import { assertNever } from "../../../assert-never.js";
import { MAX_COMPANION_PRESENTATION_TEXT_CHARS } from "../../../companion-presentation-transport.js";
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
  isValidClearPathKindsSpec,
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
  diagnoseFramePayload,
  MAX_WORLD_FACT_PAYLOAD_JSON_BYTES,
  validateExecutionOrigin,
  validateLocalObservation,
  validateSemanticEvent,
  validateWorldFact,
} from "./protocol-frame-diagnostics.js";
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
  type TileAreaPageResult,
  type TileAreaQuery,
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
  PLAYER_DOING_VALUES,
  PLAYER_STAMINA_BANDS,
  WITNESSED_NPC_EVENT_KINDS,
  WITNESSED_NPC_EVENT_LIMIT,
} from "../../../player-state-policy.js";
import { STARDEW_FACING_DIRECTIONS } from "../../../stardew-facing-directions.generated.js";
import {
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
  isHoeDirtTargetFact,
  isHorseTargetFact,
  isInventoryItemFact,
  isItemTargetFact,
  isLanternSlotFact,
  isLevelUpChoiceFact,
  isLevelUpRecipeFact,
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
export { WITNESSED_NPC_EVENT_LIMIT };

import {
  type ActiveExecution,
  BODY_PROGRAM_NODE_STATES,
  BODY_PROGRAM_PROOF_NODE_STATES,
  BODY_PROGRAM_REFUSAL_DETAIL_NODE_STATES,
  type BodyProgramNodeState,
  EXECUTION_STATES,
  type ExecutionOrigin,
  type ExecutionState,
  MAX_BODY_PROGRAM_BINDINGS_PER_NODE,
  MAX_BODY_PROGRAM_NODES,
  MAX_BODY_PROGRAM_PROOF_LENGTH,
  MAX_BODY_PROGRAM_RECOVERY_DIAGNOSTIC_LENGTH,
  MAX_BODY_PROGRAM_REFUSAL_DETAIL_LENGTH,
  MAX_MESSAGE_BYTES,
  SNAPSHOT_DELTA_KEYS,
  SNAPSHOT_KEYS,
  type Snapshot,
  type SnapshotDelta,
} from "../../../bridge-protocol/index.js";
import { STARDEW_MATURITY_TIERS, type StardewMaturityTier } from "../../../stardew-maturity-tiers.generated.js";
import type { SystemNoticeKey } from "../../../system-notices.js";

export * from "../../../bridge-protocol/index.js";

const PROTOCOL_VERSION = 1;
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
    | "clear_twig"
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
    | "exit_mine"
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
  TileAreaPageResult,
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
   * The Mod publishes it on both the STATIC surface artifact the script compiler reads and the `hello_ack` wire
   * descriptor the runtime plan compiler reads; the artifact's own validator
   * (`packages/game-action-program/src/descriptors.mjs` `validEffects`) holds every member to the closed sets.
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
  clears?: readonly string[];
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

/** Frozen native-notice bounds, shared with the C# NativeNoticeObserver. */
const MAX_NATIVE_NOTICES = 8;
const MAX_NATIVE_NOTICE_CHARS = 512;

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
 * <p>
 * `asker` is WHO IS PAYING for the reading, one of `OBSERVE_ASKERS`: the pump's aged and opening asks, the catalog chase,
 * the stale re-take, the model and the launcher. The sender already puts it on the wire, and the observe bill is the reading
 * that needs it - a frame that cannot name its caller is a cost with no owner.
 * </p>
 */
export type ObserveRequest = Readonly<{
  light?: boolean;
  asker?: ObserveAsker;
  knownSpatialRevision?: number;
}>;

// THE VALIDATOR'S OWN BINDING: `export ... from` above re-exports without naming anything here, and the `observe_request`
// arm judges `asker` against this list rather than restating its words.
import { OBSERVE_ASKERS, type ObserveAsker } from "../../../bridge-protocol/observation-look.js";

export {
  OBSERVATION_LOOK,
  OBSERVE_ASKERS,
  type ObservationLook,
  type ObserveAsker,
} from "../../../bridge-protocol/observation-look.js";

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
  | Envelope<"tile_area_request", TileAreaQuery>
  | Envelope<"tile_area_result", TileAreaPageResult>
  | Envelope<"player_social_query_request", PlayerSocialQueryRequest>
  | Envelope<"player_social_query_result", PlayerSocialQueryResult>
  | Envelope<"observe_scene_request", ObserveSceneRequest>
  | Envelope<"observe_scene_result", ObserveSceneResult>
  | Envelope<"snapshot", Snapshot>
  | Envelope<"snapshot_delta", SnapshotDelta>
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
  "snapshot_delta",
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
  if (isRecord(value) && value.type === "snapshot_delta" && isRecord(value.payload))
    return diagnoseSnapshotDelta(value.payload);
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
  if (!(hasExactKeys(payload, ["hooks"]) && Array.isArray(payload.hooks))) return false;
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

/**
 * The two optional members of one `observe_request`: `light` (a body sync rather than the census) and `asker` (who is
 * paying for it).
 *
 * <p>
 * `hasExactKeysOrOptional` keeps both properties a shape that grew a field must keep: the required set is exact - so an
 * unknown member is still refused - and the allowance is enumerated rather than implied. The asker's words are
 * `OBSERVE_ASKERS`, the one authority the schema's enum, this Host list and the Mod's `DeclaredAskers` all restate; a word
 * this build does not declare is a sender disagreeing with the Host, not a seventh payer.
 * </p>
 */
function validObserveRequest(payload: Readonly<Record<string, unknown>>): boolean {
  if (!hasExactKeysOrOptional(payload, [], ["light", "asker", "knownSpatialRevision"])) return false;
  if (payload.light !== undefined && typeof payload.light !== "boolean") return false;
  if (
    payload.knownSpatialRevision !== undefined &&
    (payload.light !== true || !isNonNegativeSafeInteger(payload.knownSpatialRevision))
  )
    return false;
  if (payload.asker === undefined) return true;
  return typeof payload.asker === "string" && (OBSERVE_ASKERS as readonly string[]).includes(payload.asker);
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
      // THE ASKER IS THE SENDER'S OWN WORD, and this allowance said only `["light"]` while `StardewBridgeConnection.observe`
      // already sent `{ light: true, asker }` - so the frame every ambient refresh really puts on the wire was refused by
      // shape, and a legal ask was reported as a malformed one. See `validObserveRequest`.
      return validObserveRequest(payload) ? null : "invalid_observe_request";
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
    case "snapshot_delta":
      return validateSnapshotDelta(payload);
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
  exit_mine: 60_000,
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
  clear_twig: 60_000,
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
const ExecutorResolvesPlayerIdentity: readonly string[] = Object.freeze(["expectedPlayerId"]);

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
      ["x", "y", "clearPathWeeds", "maxPathClears", "clearPathKinds"],
      ["clearPathWeeds", "maxPathClears", "clearPathKinds"],
      "invalid_args",
    ),
    tileRow("invalid_target_tile"),
    requirement(
      "args.clearPathWeeds",
      "true or false when present",
      "invalid_args",
      (reading) => reading.args.clearPathWeeds === undefined || typeof reading.args.clearPathWeeds === "boolean",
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
    requirement(
      "args.clearPathKinds",
      "a comma-separated subset of weed,stone,twig,grass, or none/empty to disable auto-clearing",
      "invalid_args",
      (reading) => reading.args.clearPathKinds === undefined || isValidClearPathKindsSpec(reading.args.clearPathKinds),
      withArg("clearPathKinds", "crop"),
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
    exactArgsExceptResolved(
      ["x", "y", "slot", "expectedQualifiedItemId", "expectedTargetId"],
      ExecutorResolvesTargetIdentity,
      "invalid_args",
    ),
    tileRow("invalid_placement_tile"),
    slotRow("invalid_placement_slot"),
    itemRow("invalid_placement_item"),
    targetRow("invalid_placement_target", ExecutorResolvesTargetIdentity),
  ],
  clear_twig: [
    exactArgsExceptResolved(["x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    tileRow("invalid_world_object_tile"),
    targetRow("invalid_world_object_target", ExecutorResolvesTargetIdentity),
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
  exit_mine: [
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
    exactArgsExceptResolved(
      ["slot", "x", "y", "expectedQualifiedItemId", "expectedTargetId"],
      ExecutorResolvesTargetIdentity,
      "invalid_args",
    ),
    ...toolTileItemAndTarget(
      "invalid_machine_load_target",
      qualifiedItemRow("invalid_machine_load_target"),
      ExecutorResolvesTargetIdentity,
    ),
  ],
  machine_collect_output: [
    exactArgsExceptResolved(["x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    ...tileAndTarget("invalid_machine_collect_target", ExecutorResolvesTargetIdentity),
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
  // THE POSTURE PAIR: a seat is addressed by tile (and resolves its live id on execution unless the caller passes one),
  // while standing up names nothing because the subject is the body.
  sit_seat: [
    exactArgsExceptResolved(["x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
    ...tileAndTarget("invalid_sit_seat_target", ExecutorResolvesTargetIdentity),
  ],
  stand_up: [exactArgs([], "invalid_args")],
  hold_up_item: [exactArgs([], "invalid_args")],
  // Optional `expectedPlayerId` (`otherFarmers[].playerId`) lets an ActionProgram node resolve the teammate's live tile at dispatch time.
  accompany_player: [
    exactArgsExceptResolved(["x", "y", "expectedPlayerId"], ExecutorResolvesPlayerIdentity, "invalid_args"),
    requirement(
      "args.expectedPlayerId",
      "an opaque player id from otherFarmers[].playerId, or none",
      "invalid_args",
      (reading) => !("expectedPlayerId" in reading.args) || isOpaqueId(reading.args.expectedPlayerId),
      withArg("expectedPlayerId", ""),
    ),
  ],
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
    exactArgsExceptResolved(["slot", "x", "y", "expectedTargetId"], ExecutorResolvesTargetIdentity, "invalid_args"),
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
    action: "exit_mine",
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

/** Whether `EXECUTION_REQUEST_ARGUMENT_RULES` admits omitting `argumentName` so the body resolves it at execution. */
export function executionRequestAllowsOmittedArgument(
  action: ExecutionRequest["action"],
  argumentName: string,
): boolean {
  return EXECUTION_REQUEST_ARGUMENT_RULES[action].some(
    (row) => row.resolvableArguments?.includes(argumentName) === true,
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
 * own: `facing` is `FacingDirection` (0 up, 1 right, 2 down, 3 left) and `doing` is the first of `UsingTool` (dispatched
 * by tool subclass), `isEmoting`, `IsSitting()`, `isMoving()` that holds, with `idle` for a body all four answered no about
 * and `not_measured` for a body the engine holds no sprite for. `not_measured` is also what an engine direction outside the
 * four publishes, so a value this vocabulary has not met is never translated into one it has.
 *
 * THE SEVEN LATE MEMBERS ARE `edge_diff_only` (`PLAYER_STATE_POLICY`), and their presence here is not a licensing to print
 * them: `otherFarmerSuffix` renders this row every turn, and `gates/product/check-player-state-scope-policy.mjs` refuses
 * that renderer the moment one of these seven names appears in it. The row carries them because the edge queue is fed from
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
      "caughtDisplayName",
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
    (PLAYER_DOING_VALUES as readonly string[]).includes(value.doing as string) &&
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
    typeof value.caughtDisplayName === "string" &&
    value.caughtDisplayName.length > 0 &&
    value.caughtDisplayName.length <= 256 &&
    Array.isArray(value.witnessedNpcEvents) &&
    value.witnessedNpcEvents.length <= WITNESSED_NPC_EVENT_LIMIT &&
    value.witnessedNpcEvents.every(isWitnessedNpcEventFact) &&
    new Set(
      value.witnessedNpcEvents.map((event: { npcName: string; kind: string }) => `${event.kind}|${event.npcName}`),
    ).size === value.witnessedNpcEvents.length
  );
}

/** A garment slot's own answer: a display name, `none`, or `not_measured` - never an item id and never a blank. */
function isGarmentDisplayName(value: unknown): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

export const SNAPSHOT_FAMILY_RULES: readonly SnapshotFamilyRule[] = Object.freeze([
  { field: "worldObjectTargets", maxItems: 48, accepts: isWorldObjectTargetFact, narrate: namedEntryReason },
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
  { field: "pendingLevelUpRecipes", maxItems: 16, accepts: isLevelUpRecipeFact, narrate: namedEntryReason },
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
  { field: "doorTargets", maxItems: 64, accepts: isDoor },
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

function isOptionalPositiveFiniteNumber(value: unknown): boolean {
  return value === undefined || value === null || (isFiniteNumber(value) && value > 0);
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
  if (
    value.fixedInteractionPointsOmitted !== undefined &&
    value.fixedInteractionPointsOmitted !== null &&
    !isNonNegativeSafeInteger(value.fixedInteractionPointsOmitted)
  )
    return "invalid_snapshot:fixedInteractionPointsOmitted";
  if (
    value.soilTilesOmitted !== undefined &&
    value.soilTilesOmitted !== null &&
    !isNonNegativeSafeInteger(value.soilTilesOmitted)
  )
    return "invalid_snapshot:soilTilesOmitted";
  if (
    value.farmBuildingTargetsOmitted !== undefined &&
    value.farmBuildingTargetsOmitted !== null &&
    !isNonNegativeSafeInteger(value.farmBuildingTargetsOmitted)
  )
    return "invalid_snapshot:farmBuildingTargetsOmitted";
  if (
    value.discoveryExclusionsOmitted !== undefined &&
    value.discoveryExclusionsOmitted !== null &&
    !isNonNegativeSafeInteger(value.discoveryExclusionsOmitted)
  )
    return "invalid_snapshot:discoveryExclusionsOmitted";
  if (
    value.seedSupplyTargetsOmitted !== undefined &&
    value.seedSupplyTargetsOmitted !== null &&
    !isNonNegativeSafeInteger(value.seedSupplyTargetsOmitted)
  )
    return "invalid_snapshot:seedSupplyTargetsOmitted";
  if (
    value.worldObjectTargetsOmitted !== undefined &&
    value.worldObjectTargetsOmitted !== null &&
    !isNonNegativeSafeInteger(value.worldObjectTargetsOmitted)
  )
    return "invalid_snapshot:worldObjectTargetsOmitted";
  if (
    value.otherFarmersOmitted !== undefined &&
    value.otherFarmersOmitted !== null &&
    !isNonNegativeSafeInteger(value.otherFarmersOmitted)
  )
    return "invalid_snapshot:otherFarmersOmitted";
  if (
    value.waterTargetsOmitted !== undefined &&
    value.waterTargetsOmitted !== null &&
    !isNonNegativeSafeInteger(value.waterTargetsOmitted)
  )
    return "invalid_snapshot:waterTargetsOmitted";
  if (typeof value.location !== "string") return "invalid_snapshot:location";
  if (!(isRecord(value.tile) && isFiniteNumber(value.tile.x) && isFiniteNumber(value.tile.y)))
    return "invalid_snapshot:tile";
  if (!isFiniteNumber(value.stamina)) return "invalid_snapshot:stamina";
  if (!isOptionalPositiveFiniteNumber(value.maxStamina)) return "invalid_snapshot:maxStamina";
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
  if (!isOptionalPositiveFiniteNumber(value.maxHealth)) return "invalid_snapshot:maxHealth";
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
    isOptionalPositiveFiniteNumber(value.maxStamina) &&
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
    isOptionalPositiveFiniteNumber(value.maxHealth) &&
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
  if (
    value.locationDisplayName !== undefined &&
    value.locationDisplayName !== null &&
    typeof value.locationDisplayName !== "string"
  )
    return "invalid_snapshot";
  if (value.locationId !== undefined && value.locationId !== null && typeof value.locationId !== "string")
    return "invalid_snapshot";
  if (firstSnapshotFamilyVerdict(value) !== null) return "invalid_snapshot";
  if (acceptedDailyQuestVerdict(value) !== null) return "invalid_snapshot";
  if (mineLevelVerdict(value) !== null || deepestMineLevelVerdict(value) !== null) return "invalid_snapshot";
  if (!(isOptionalPositiveFiniteNumber(value.maxStamina) && isOptionalPositiveFiniteNumber(value.maxHealth)))
    return "invalid_snapshot";
  return snapshotDecisionScalarsAccepted(value) ? null : "invalid_snapshot";
}

function validateSnapshotDelta(value: Record<string, unknown>): string | null {
  return diagnoseSnapshotDelta(value) === "accepted" ? null : "invalid_snapshot_delta";
}

function diagnoseSnapshotDelta(value: Record<string, unknown>): string {
  if (!isNonNegativeSafeInteger(value.spatialRevision)) return "invalid_snapshot_delta:spatialRevision";
  if (
    value.locationDisplayName !== undefined &&
    value.locationDisplayName !== null &&
    typeof value.locationDisplayName !== "string"
  )
    return "invalid_snapshot_delta:locationDisplayName";
  if (value.locationId !== undefined && value.locationId !== null && typeof value.locationId !== "string")
    return "invalid_snapshot_delta:locationId";
  if (!hasOnlyKeys(value, SNAPSHOT_DELTA_KEYS)) {
    const unexpected = Object.keys(value)
      .filter((key) => !(SNAPSHOT_DELTA_KEYS as readonly string[]).includes(key))
      .sort();
    if (unexpected.length > 0) return `invalid_snapshot_delta:unexpected_keys:${unexpected.join(",")}`;
    return "invalid_snapshot_delta:missing_required_key";
  }
  const { spatialRevision: _ignoredSpatialRevision, ...asSnapshotKeys } = value;
  const bodyVerdict = diagnoseSnapshot(asSnapshotKeys);
  return bodyVerdict === "accepted"
    ? "accepted"
    : bodyVerdict.replace(/^invalid_snapshot\b/u, "invalid_snapshot_delta");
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

/**
 * The key set a `warps` row may carry: the transition itself, the accessibility verdict on its target, and the trading
 * window a doorway declares.
 */
const WARP_ROW_KEYS = Object.freeze([
  "sourceX",
  "sourceY",
  "targetLocation",
  "targetX",
  "targetY",
  "accessible",
  "opensAt",
  "closesAt",
  "hoursUnknown",
] as const);

/**
 * The key set a `doorTargets` row may carry: the warp's own keys plus WHOSE door it is and WHETHER IT OPENS.
 *
 * <p>
 * PER FAMILY, NOT "WIDER NOW". `warps` and `doorTargets` share a row SHAPE (`isTransitionRowShape`), not a vocabulary: a
 * warp is a map edge and has no building, no readable label and no entrance gate. Measured
 * `multiplayer-loop-460e2549` frame 562: one farm snapshot published four doorways - a ruined greenhouse's, the
 * farmhouse's, a cabin's and a barn's - and nothing on any row said which building it belonged to in words a model can
 * use, whether it opened that day, or that `FarmHouse<uuid>` and `FarmHouse` are the same kind of thing; she matched a
 * row by coordinate, walked to the greenhouse and took a `door_gate_refused`.
 * </p>
 */
const DOOR_ROW_KEYS = Object.freeze([
  ...WARP_ROW_KEYS,
  "displayName",
  "buildingType",
  "enterable",
  "notEnterableReason",
] as const);

/**
 * The half `warps` and `doorTargets` really do share: a source tile, a destination, and what the Mod measured about the
 * gate at the destination and on the tile.
 *
 * `accessible`/`opensAt`/`closesAt`/`hoursUnknown` are OPTIONAL: the Mod's serializer omits a null member
 * (WhenWritingNull), so a leg it could not measure carries no key at all. ABSENT and `null` both mean "not measured" and
 * must never be read as `false`. A `hasExactKeys` list here would refuse the Mod's own payload and close the bridge (the
 * `tailoringTargets` failure), so the key set stays per family and the optional members are type-checked when present.
 */
function isTransitionRowShape(value: unknown, allowedKeys: readonly string[]): boolean {
  if (!(isRecord(value) && hasOnlyKeys(value, allowedKeys))) return false;
  return (
    isWarpSourceCoordinate(value.sourceX) &&
    isWarpSourceCoordinate(value.sourceY) &&
    typeof value.targetLocation === "string" &&
    value.targetLocation.length > 0 &&
    value.targetLocation.length <= 256 &&
    isTileCoordinate(value.targetX) &&
    isTileCoordinate(value.targetY) &&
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

/** One `warps` row: the shared transition shape and the verdict on its destination's accessibility. */
function isWarp(value: unknown): boolean {
  if (!isTransitionRowShape(value, WARP_ROW_KEYS)) return false;
  return isOptionalBoolean((value as Record<string, unknown>).accessible);
}

/**
 * One `doorTargets` row: the shared transition shape, THEN the readable name and the entrance verdict.
 *
 * <p>
 * THE VERDICT AND ITS REASON ARE ONE ANSWER. `enterable` absent means NOT MEASURED - the gate is one this Mod cannot
 * read (the engine's own `ccDoorUnlock`, Caroline-hearts and locker arms, and the festival and friendship clauses of a
 * window that admits the clock) - and a reason without a `false` verdict would be a reason for nothing. Both halves are
 * judged here for the same reason `opensAt`/`hoursUnknown` are: a reader must not have to decide which half to believe.
 * </p>
 */
function isDoor(value: unknown): boolean {
  if (!isTransitionRowShape(value, DOOR_ROW_KEYS)) return false;
  const row = value as Record<string, unknown>;
  if (!isOptionalBoundedText(row.displayName, 128)) return false;
  if (!isOptionalBoundedText(row.buildingType, 128)) return false;
  if (!isOptionalBoolean(row.enterable)) return false;
  if (row.notEnterableReason === undefined) return row.enterable !== false;
  return row.enterable === false && isBoundedText(row.notEnterableReason, 64);
}

/** An absent member, or a non-empty text inside the bound the field's reader accepts. */
function isOptionalBoundedText(value: unknown, maxLength: number): boolean {
  return value === undefined || value === null || isBoundedText(value, maxLength);
}

/** A non-empty text inside the bound: the Mod's own words for a fact, never a blank. */
function isBoundedText(value: unknown, maxLength: number): boolean {
  return typeof value === "string" && value.length >= 1 && value.length <= maxLength;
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
export function isValidActionRegistration(
  item: unknown,
): item is Readonly<Record<string, unknown>> & { actionId: string } {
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
