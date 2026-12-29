// @zone contract:chat
/**
 * Browser-only strict DTO validators and fetch client for the frozen
 * `tavern_browser_api/v1` reference-pipeline wire contract
 * (`gamebuddy.chat-core.reference-pipeline`).
 *
 * This module is deliberately dependency-free and closed:
 *
 * - it imports nothing (no Host package, no typebox, no runtime code) and
 *   runs identically in the browser and under Node;
 * - every DTO validator is strict and local: extra fields are rejected,
 *   `eventStream` is either `null` or the strict `{epoch,cursor}` checkpoint
 *   used by the reference profile's live events route, handles are canonical
 *   opaque unpadded base64url strings,
 *   idempotency keys are canonical 22-character unpadded base64url strings,
 *   and every union accepts only its exact frozen variants;
 * - the fetch client uses only same-origin relative routes with
 *   `credentials: "same-origin"`; `chat.submit` sends `Content-Type`,
 *   `x-csrf-token` and `idempotency-key`; `chat.submission_status` sends
 *   `Content-Type` only and never a CSRF or idempotency header;
 * - validated non-2xx responses surface the RFC-9457-style `TavernProblemV1`
 *   as `TavernProblemError`; any opaque protocol failure (invalid
 *   request construction, non-JSON body, invalid DTO, wrong success status)
 *   throws `TavernProtocolError` and never echoes raw body text;
 * - network/transport failures propagate unchanged so callers can
 *   distinguish them from protocol failures.
 *
 * The event transport is a validated EventSource boundary; durable state is
 * always read back through `/state`, and no local transcript or mock is
 * created in this module.
 */

import { RESYNC_REASONS, type ChatResyncReasonV1 } from "./chat-event-stream-resync-reasons.generated";
import { PROVIDER_FAILURES, type ProviderFailureV1 } from "./provider-failure-classes.generated";
import { NAVIGATION_ITEM_IDS } from "./tavern-navigation-item-ids.generated";
import { TURN_PROBLEM_CODES, type TurnProblemCodeV1 } from "./turn-terminal-failure-reasons.generated";

export { PROVIDER_FAILURES };

const TAVERN_BROWSER_API_VERSION = 1 as const;
const TAVERN_BROWSER_CONTRACT = "tavern_browser_api/v1" as const;
export const REFERENCE_PIPELINE_PROFILE_ID = "gamebuddy.chat-core.reference-pipeline" as const;

/**
 * The operation vocabulary this client declares. This module mirrors exactly ONE
 * profile (`gamebuddy.chat-core.reference-pipeline`), whose operation set is
 * `chat.submit`/`chat.cancel`: draft mutation belongs to the management profile
 * and is served on the client by `management-pipeline-api.ts`. Declaring here an
 * operation the reference profile can never project would advertise a capability
 * no request can produce, so the set is exported and a test holds it against the
 * profile's own declaration.
 */
export const REFERENCE_PIPELINE_OPERATION_IDS = ["chat.submit", "chat.cancel"] as const;

// --- Frozen v1 DTO shapes (structural mirrors of host/src/tavern/browser-contract). ---

type BrowserSwipeInfoV1 = Readonly<{
  currentIndex: number;
  totalSwipes: number;
  label: string;
  hasPrevious: boolean;
  hasNext: boolean;
}>;

/**
 * Additive v1 field for the one opening message whose opening is a reviewed greeting set: the
 * committed variant and its position in the set the Host drew it from. `locked` is the durable
 * opening seal - once set, no choice can be recorded and the browser must not offer the control.
 */
type BrowserOpeningVariantV1 = Readonly<{
  variantId: string;
  index: number;
  count: number;
  label: string | null;
  locked: boolean;
}>;

export type BrowserMessageV1 = Readonly<{
  handle: string;
  role: "player" | "companion";
  text: string;
  locale: "en" | "zh-CN" | "und";
  order: number;
  revision: number;
  swipeInfo?: BrowserSwipeInfoV1;
  openingVariant?: BrowserOpeningVariantV1;
  /**
   * A message ABOVE this one was rewritten in place after this row was written, so this row still
   * answers the wording the chat no longer shows. The Host derives it from the durable rewrite stamp
   * and the transcript's own order; absence is the ordinary row, and there is never a `false`.
   */
  answeredEarlierWording?: true;
}>;

/**
 * The `lang` tag a transcript bubble paints for the Host-projected message
 * locale, or `undefined` when the Host had no language fact.
 *
 * `und` is the Host's honest "the durable store carries no per-message language"
 * (both the reference and the management facade project it rather than infer
 * one), and it is deliberately NOT painted: `lang="und"` would override the
 * surface's own document language - breaking the `:lang(zh)` narration styling -
 * while omitting the attribute lets the message keep exactly the language the
 * document already declares. A concrete locale the Host did project (the
 * contract's `en`/`zh-CN`) is returned so the bubble can say the text's own
 * language.
 */
export function browserMessageLanguageTag(locale: BrowserMessageV1["locale"]): string | undefined {
  return locale === "und" ? undefined : locale;
}

export type BrowserTurnV1 = Readonly<{
  handle: string;
  state: "queued" | "running" | "response_visible" | "stopping" | "completed" | "cancelled" | "failed";
  projectionRevision: number;
  canCancel: boolean;
  problemCode?: TurnProblemCodeV1;
  /**
   * Why the endpoint refused the request, when the Host could classify it. `problemCode` says the
   * turn failed; this says which fixable cause it failed for. Absent means the Host settled the
   * failure without a provider refusal it could name, so the surface words `problemCode` alone.
   */
  providerFailure?: ProviderFailureV1;
  /**
   * The generation that wrote the reply the player can see stopped at the model's length
   * ceiling, so that reply is a prefix of what she was writing. The Host publishes it only
   * while that generation's text is the one on screen; absence is every other stop reason,
   * a provider that reported none, and a generation whose text the player has swiped away
   * from - none of which is a claim that the reply is complete.
   */
  truncated?: true;
}>;

export type BrowserDraftV1 = Readonly<{
  apiVersion: 1;
  revision: number;
  text: string | null;
}>;

/** One item of the mount's bindable World Info library, as the projection carries it. */
type WorldInfoItemV1 = Readonly<{
  handle: string;
  title: string;
  summary: string | null;
  selected: boolean;
  pending: boolean;
}>;

/**
 * The mounted Chat's World Info binding: its state, the exact revision and the items
 * at that revision. One projection of one read, so the revision always describes the
 * items beside it.
 */
type WorldInfoStateV1 = Readonly<{
  state: (typeof WORLD_INFO_STATES)[number];
  revision: string;
  items: readonly WorldInfoItemV1[];
}>;

export type VoicePartialTranscriptPayloadV1 = Readonly<{ text: string }>;

export type VoiceAsrFailurePayloadV1 = Readonly<{ reasonCode: string; noSpeech: boolean }>;

export type BrowserEventV1 =
  | Readonly<{
      apiVersion: 1;
      epoch: string;
      sequence: number;
      selectionGeneration: number;
      eventType: "companion.delta";
      payload: Readonly<{ turnHandle: string; delta: string }>;
    }>
  | Readonly<{
      apiVersion: 1;
      epoch: string;
      sequence: number;
      selectionGeneration: number;
      eventType: "message.committed";
      payload: BrowserMessageV1;
    }>
  | Readonly<{
      apiVersion: 1;
      epoch: string;
      sequence: number;
      selectionGeneration: number;
      eventType: "draft.changed";
      payload: Readonly<{ revision: number; present: boolean }>;
    }>
  | Readonly<{
      apiVersion: 1;
      epoch: string;
      sequence: number;
      selectionGeneration: number;
      eventType: "turn.state_changed";
      payload: BrowserTurnV1;
    }>
  | Readonly<{
      apiVersion: 1;
      epoch: string;
      sequence: number;
      selectionGeneration: number;
      eventType: "stream.resync_required";
      payload: Readonly<{ reason: ChatResyncReasonV1 }>;
    }>
  | Readonly<{
      apiVersion: 1;
      epoch: string;
      sequence: number;
      selectionGeneration: number;
      eventType: "voice.partial_transcript";
      payload: VoicePartialTranscriptPayloadV1;
    }>
  | Readonly<{
      apiVersion: 1;
      epoch: string;
      sequence: number;
      selectionGeneration: number;
      eventType: "voice.asr_failure";
      payload: VoiceAsrFailurePayloadV1;
    }>;

type TavernBrowserOperationV1 = Readonly<{
  operationId: (typeof REFERENCE_PIPELINE_OPERATION_IDS)[number];
  labelKey: "tavern.nav.chat" | "tavern.nav.memory" | "tavern.operation.submit" | "tavern.operation.cancel";
  availability: "available" | "busy" | "unavailable";
  routeId: string;
}>;

export type TavernStateSnapshotV1 = Readonly<{
  apiVersion: 1;
  build: Readonly<{
    browserContract: "tavern_browser_api/v1";
    profileId: "gamebuddy.chat-core.reference-pipeline";
  }>;
  csrfToken: string;
  browserSession: Readonly<{ expiresAtMs: number }>;
  operations: readonly TavernBrowserOperationV1[];
  navigation: readonly unknown[];
  selection: Readonly<{ chatHandle: string; generation: number; stateRevision: string }> | null;
  chat: Readonly<{
    companion: Readonly<{ name: string; handle: string }>;
    title: string | null;
    transcript: readonly BrowserMessageV1[];
    draft: Readonly<{ revision: number; present: boolean; text?: string | null }>;
    turn: BrowserTurnV1 | null;
    worldInfo: WorldInfoStateV1 | null;
  }> | null;
  memory: Readonly<{ readAvailable: boolean; mutationAvailable: boolean; projectionRevision: string | null }>;
  /** Additive optional v1 voice surface: present only when a Host voice surface is attached. */
  voice?: Readonly<{ state: "unavailable" | "ready" | "listening" | "capturing" | "speaking" }> | null;
  eventStream: Readonly<{ epoch: string; cursor: string }> | null;
}>;

type SubmitMessageCommandV1 = Readonly<{
  apiVersion: 1;
  selectionGeneration: number;
  text: string;
  locale: "en" | "zh-CN";
  expectedDraftRevision?: number;
}>;

export type SubmitResultV1 = Readonly<{
  apiVersion: 1;
  disposition: "accepted" | "duplicate";
  message: BrowserMessageV1;
  turn: BrowserTurnV1;
}>;

type CancelTurnCommandV1 = Readonly<{ apiVersion: 1; selectionGeneration: number }>;
type CancelTurnResultV1 = Readonly<{
  apiVersion: 1;
  disposition: "cancelled" | "completion_won" | "already_terminal";
  turn: BrowserTurnV1;
}>;

type MessageSubmissionStatusQueryV1 = Readonly<{
  apiVersion: 1;
  idempotencyKey: string;
  selectionGeneration: number;
}>;

export type MessageSubmissionStatusV1 = Readonly<{
  apiVersion: 1;
  disposition: "unknown" | "pending" | "accepted" | "terminal" | "expired";
  committedResult?: SubmitResultV1;
}>;

export type TavernProblemV1 = Readonly<{
  type: string;
  title: string;
  status: number;
  code: string;
  requestId: string;
  retryable: boolean;
}>;

// --- Errors. ---

/** A validated RFC-9457-style server problem; carries the frozen problem fields. */
export class TavernProblemError extends Error {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: string;
  readonly requestId: string;
  readonly retryable: boolean;

  constructor(problem: TavernProblemV1) {
    super(problem.title);
    this.name = "TavernProblemError";
    this.type = problem.type;
    this.title = problem.title;
    this.status = problem.status;
    this.code = problem.code;
    this.requestId = problem.requestId;
    this.retryable = problem.retryable;
  }
}

/**
 * Every opaque protocol failure: invalid request construction, non-JSON or
 * non-conforming response body, wrong success status, invalid DTO. The fixed
 * message never echoes raw body text.
 */
export class TavernProtocolError extends Error {
  constructor() {
    super("tavern_browser_api/v1 protocol error");
    this.name = "TavernProtocolError";
  }
}

// --- Local strict validation primitives (mirroring the frozen contract). ---

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const HANDLE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const ROUTE_ID_PATTERN = /^[a-z][a-z0-9._-]*$/;
const MAX_TEXT_UTF8_BYTES = 16_384;
const MAX_ARRAY_ITEMS = 100;
export const MAX_VOICE_PARTIAL_TRANSCRIPT_CHARS = 1_000;
export const MAX_VOICE_ASR_FAILURE_REASON_CODE_CHARS = 96;
const VOICE_ASR_FAILURE_REASON_CODE_PATTERN = /^[A-Za-z0-9_:-]+$/;

const MESSAGE_ROLES = ["player", "companion"] as const;
const MESSAGE_LOCALES = ["en", "zh-CN", "und"] as const;
const TURN_STATES = ["queued", "running", "response_visible", "stopping", "completed", "cancelled", "failed"] as const;
const SUBMIT_DISPOSITIONS = ["accepted", "duplicate"] as const;
const CANCEL_DISPOSITIONS = ["cancelled", "completion_won", "already_terminal"] as const;
const STATUS_DISPOSITIONS = ["unknown", "pending", "accepted", "terminal", "expired"] as const;
const OPERATION_AVAILABILITY = ["available", "busy", "unavailable"] as const;
const LABEL_KEYS = [
  "tavern.nav.chat",
  "tavern.nav.memory",
  "tavern.operation.submit",
  "tavern.operation.cancel",
] as const;
const NAVIGATION_AVAILABILITY = ["available", "unavailable"] as const;
/** The contract's `WorldInfoBindingState` union. `locked` is not a Host state; `pending` is. */
const WORLD_INFO_STATES = ["none", "selected", "pending", "unavailable"] as const;
// Every code the `tavern_browser_api/v1` router can send: the contract's `ProblemCode` union
// (`host/src/tavern/browser-contract/index.ts`) plus the transport-level `payload_too_large` the
// router answers an over-ceiling body with (`reference-pipeline-dialogue-web.ts:434`, deliberately
// outside its own schema check). The set must EQUAL that union, not approximate it - a code this
// list does not know turns a typed refusal into `TavernProtocolError` - and
// `dialogue-web/tests/problem-code-gate.test.mjs` (`problem-code.7`) fails on any difference.
export const PROBLEM_CODES = [
  "unauthorized",
  "csrf_failed",
  "invalid_request",
  "unsupported_api_version",
  "profile_operation_unavailable",
  "selection_conflict",
  "draft_conflict",
  "idempotency_conflict",
  "idempotency_in_progress",
  "idempotency_expired",
  "turn_busy",
  "stream_resync_required",
  "runtime_unavailable",
  // The Chat service that would answer this page has closed, which is not an outage of it: asking again
  // reaches the same closed door until GameBuddy is started again.
  "chat_service_closed",
  "storage_unavailable",
  "state_reconciliation_required",
  "settings_revision_conflict",
  // design/28 §5.3: activation may not switch a running turn, and the connection
  // routes carry their own closed problem codes.
  "dialogue_busy",
  "connection_not_found",
  "connection_not_ready",
  "connection_conflict",
  "connection_limit_reached",
  // design/28 §2 Character/Persona rows: library + authored-content operations.
  "companion_not_found",
  "companion_conflict",
  "persona_conflict",
  "scenario_conflict",
  "greeting_conflict",
  "authored_content_invalid",
  // design/28 §2 import/export row: the reviewed ST-card pipeline's own closed codes.
  "st_card_import_rejected",
  "character_import_not_found",
  "character_import_review_invalid",
  "character_import_confirm_invalid",
  // The new-chat opening choice's bounded refusals (sealed opening / not a greeting / unknown variant).
  "chat_opening_locked",
  "chat_opening_not_greeting",
  "chat_opening_variant_not_found",
  // Discarding one variant of a reply (`chat.swipe.remove`) refuses by name the one position that would
  // be left with no words: a reply with nothing to read is not a state the transcript has, and removing the
  // reply itself is the delete.
  "chat_swipe_last_variant",
  // The rewind refusals: each names one point the player asked for. See `TAVERN_BROWSER_PROBLEM_CODES_V1`'s
  // sibling in the Host contract.
  "chat_message_not_found",
  "chat_message_revision_conflict",
  "chat_rewind_opening_retained",
  "chat_rewind_turn_active",
  // The edit's own two: the row is neither the player's own words nor her reply, or a reply is being
  // written from the very text the edit would replace. (The greeting the Chat opened on is editable
  // in place now, so the Host's contract no longer names a refusal for it.)
  "chat_edit_turn_active",
  // The delete's own three. The last is not about the point the player chose: a row whose Pi session
  // entry the Host never recorded cannot be removed on its own, and refusing by name is better than
  // removing whatever happens to sit at the same position.
  "chat_delete_opening_retained",
  "chat_delete_turn_active",
  "chat_delete_binding_unavailable",
  // The regenerate's own one: the reply is her answer to a line the player has since deleted, so the
  // question it re-asked no longer exists. The nearest player row above it is a different question.
  "chat_regenerate_anchor_unavailable",
  // The branch's own three: a row this Chat does not carry, a reply still being written, and the
  // opening itself - a branch of nothing but the greeting is not a second view of the exchange.
  "chat_fork_target_not_found",
  "chat_fork_turn_active",
  "chat_fork_opening_retained",
  // Chat management names any Chat of the partition by its own handle (not only the mounted one);
  // a handle that names none is bounded and player-actionable, not a selection conflict.
  "chat_not_found",
  // A durable companion record that is absent, incomplete or unreadable is a data-integrity fact,
  // not a retryable runtime outage.
  "companion_record_unreadable",
  // Her own world book is one durable file replaced whole, so an edit CASes on the revision
  // the browser read: the book moved on, she has no book, or the threads that pin the revision
  // it replaced could not be carried along. Each is its own bounded fact.
  "companion_world_book_conflict",
  "companion_world_book_absent",
  "companion_world_book_binding_partial",
  // The companion's performance directive is CASed on the exact profile revision the browser
  // read; a stale edit is its own bounded refusal.
  "character_voice_conflict",
  // ...and a save that would carry the profile to the Chats pinning it, while one of them is
  // answering. Its own code: the next step is "save again once the reply finishes".
  "character_voice_turn_active",
  // Her example dialogues are the same kind of durable profile field one member over: the
  // whole set is CASed on the profile revision the browser read.
  "character_examples_conflict",
  // Her habit switches ride the same profile record: the same stale edit, its own name so the panel can say which save
  // went stale.
  "companion_habits_conflict",
  // The managed World Info library's own refusals (`world-info.create`/`update`/`delete`/`detail`).
  "world_info_not_found",
  "world_info_already_exists",
  "world_info_revision_conflict",
  "world_info_in_use",
  // `companion.card.export` refuses by name when a companion's own records will not fit
  // a Tavern card our import accepts, and again when the PNG form has no picture to carry.
  "companion_card_too_large",
  "companion_card_image_absent",
  // `companion.avatar.update` refuses a picture it will not keep by name: the file is over
  // the ceiling the avatar module reads by, or its bytes are not a complete PNG. Neither is
  // a runtime outage - retrying the same file cannot fix either.
  "companion_avatar_too_large",
  "companion_avatar_malformed",
  // `companion.delete` refuses the companion in play by name: her Chats are the mounted
  // conversation, so removing her would take the conversation the player is having.
  "companion_delete_in_play",
  // `companion.activate` records the player's choice rather than switching; the two ways it
  // refuses name the state that makes a switch impossible right now - she is already the one
  // in play, or a Game session owns the companion it was bound to.
  "companion_switch_already_in_play",
  "companion_switch_requires_no_session",
  // `chat.export` hands the player one file and the wire carries it whole or not at all: a Chat whose
  // own file is over the ceiling is a bounded fact about the conversation, not a runtime fault.
  "chat_export_too_large",
  // Transport: the over-ceiling request body the router refuses before any route runs.
  "payload_too_large",
] as const;

/**
 * The declared vocabulary as one type: a table that owes the player words for a refusal annotates
 * itself `Record<TavernProblemCode, ...>`, so a code this mirror learns (because `problem-code.7`
 * failed until it did) is a missing entry there rather than a silent one.
 */
export type TavernProblemCode = (typeof PROBLEM_CODES)[number];

export const MESSAGE_KEYS = ["handle", "role", "text", "locale", "order", "revision"] as const;
export const MESSAGE_OPTIONAL_KEYS = ["swipeInfo", "openingVariant", "answeredEarlierWording"] as const;
export const TURN_KEYS = ["handle", "state", "projectionRevision", "canCancel"] as const;
/**
 * The two additive optional facts a turn may carry, in any combination: the durable failure
 * classification, and the generation's own stop fact. A mirror that knew only one of them
 * would refuse a legal turn the moment the Host sent the other.
 */
export const TURN_OPTIONAL_KEYS = ["problemCode", "providerFailure", "truncated"] as const;
export const DRAFT_KEYS = ["apiVersion", "revision", "text"] as const;
export const OPERATION_KEYS = ["operationId", "labelKey", "availability", "routeId"] as const;
export const NAVIGATION_ITEM_KEYS = ["itemId", "labelKey", "availability"] as const;
export const WORLD_INFO_KEYS = ["state", "revision", "items"] as const;
export const WORLD_INFO_ITEM_KEYS = ["handle", "title", "summary", "selected", "pending"] as const;
export const SNAPSHOT_KEYS = [
  "apiVersion",
  "build",
  "csrfToken",
  "browserSession",
  "operations",
  "navigation",
  "selection",
  "chat",
  "memory",
  "eventStream",
] as const;
/** Additive v1 optional `voice` field: old shells send keys without it; new shells may include it. */
export const SNAPSHOT_KEYS_WITH_VOICE = [...SNAPSHOT_KEYS, "voice"] as const;
const VOICE_SURFACE_KEYS = ["state"] as const;
const VOICE_SURFACE_STATES = ["unavailable", "ready", "listening", "capturing", "speaking"] as const;
/**
 * The seven `eventType` members `BrowserEventV1Schema` declares. Named once because two things read
 * it - the `EventSource` listener list below and the payload dispatch - and because a contract that
 * grows an event type must fail the drift gate rather than be silently unsubscribed.
 */
const EVENT_TYPES = [
  "companion.delta",
  "message.committed",
  "draft.changed",
  "turn.state_changed",
  "stream.resync_required",
  "voice.partial_transcript",
  "voice.asr_failure",
] as const;
/** The languages `SubmitMessageCommandV1Schema` accepts (`BrowserMessageV1` additionally carries `und`). */
const SUBMIT_LOCALES = ["en", "zh-CN"] as const;
export const SNAPSHOT_BUILD_KEYS = ["browserContract", "profileId"] as const;
export const SNAPSHOT_BROWSER_SESSION_KEYS = ["expiresAtMs"] as const;
export const SNAPSHOT_SELECTION_KEYS = ["chatHandle", "generation", "stateRevision"] as const;
export const SNAPSHOT_CHAT_KEYS = ["companion", "title", "transcript", "draft", "turn", "worldInfo"] as const;
export const CHAT_COMPANION_KEYS = ["name", "handle"] as const;
export const CHAT_DRAFT_KEYS = ["revision", "present"] as const;
/**
 * The same shape carrying the additive optional `text` the Host now publishes with it: the body of
 * the draft this read already holds, so the shell needs no second route to fetch it.
 */
export const CHAT_DRAFT_KEYS_WITH_TEXT = ["revision", "present", "text"] as const;
export const MEMORY_KEYS = ["readAvailable", "mutationAvailable", "projectionRevision"] as const;
const SUBMIT_COMMAND_KEYS = ["apiVersion", "selectionGeneration", "text", "locale"] as const;
const SUBMIT_COMMAND_KEYS_DRAFT = [
  "apiVersion",
  "selectionGeneration",
  "text",
  "locale",
  "expectedDraftRevision",
] as const;
const SUBMIT_RESULT_KEYS = ["apiVersion", "disposition", "message", "turn"] as const;
const STATUS_KEYS = ["apiVersion", "disposition"] as const;
const STATUS_KEYS_WITH_RESULT = ["apiVersion", "disposition", "committedResult"] as const;
const STATUS_QUERY_KEYS = ["apiVersion", "idempotencyKey", "selectionGeneration"] as const;
export const PROBLEM_KEYS = ["type", "title", "status", "code", "requestId", "retryable"] as const;
const EVENT_KEYS = ["apiVersion", "epoch", "sequence", "selectionGeneration", "eventType", "payload"] as const;
const EVENT_STREAM_KEYS = ["epoch", "cursor"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const ownKeys = Object.keys(record);
  if (ownKeys.length !== keys.length) return false;
  for (const key of keys) {
    if (!ownKeys.includes(key)) return false;
  }
  return true;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return isNonNegativeSafeInteger(value) && value >= 1;
}

function isLengthBoundedString(value: unknown, minLength: number, maxLength: number): value is string {
  return typeof value === "string" && value.length >= minLength && value.length <= maxLength;
}

function isOneOf(value: unknown, allowed: readonly string[]): value is string {
  return typeof value === "string" && allowed.includes(value);
}

/** Canonical unpadded base64url: no padding, no length%4===1, zeroed trailing bits. */
function isCanonicalUnpaddedBase64Url(value: string): boolean {
  const length = value.length;
  if (length === 0 || length % 4 === 1) return false;
  for (let index = 0; index < length; index += 1) {
    if (BASE64URL_ALPHABET.indexOf(value.charAt(index)) < 0) return false;
  }
  const finalIndex = BASE64URL_ALPHABET.indexOf(value.charAt(length - 1));
  if (length % 4 === 0) return true;
  return length % 4 === 2 ? finalIndex % 16 === 0 : finalIndex % 4 === 0;
}

/** Canonical opaque handle: 22-128 chars, base64url alphabet, canonical unpadded encoding. */
function isOpaqueHandle(value: unknown): value is string {
  return typeof value === "string" && HANDLE_PATTERN.test(value) && isCanonicalUnpaddedBase64Url(value);
}

/** Canonical idempotency key: exactly 22 chars, base64url alphabet, canonical unpadded encoding. */
export function isIdempotencyKey(value: unknown): value is string {
  return typeof value === "string" && IDEMPOTENCY_KEY_PATTERN.test(value) && isCanonicalUnpaddedBase64Url(value);
}

function hasUnpairedUtf16Surrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return true;
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (nextCodeUnit < 0xdc00 || nextCodeUnit > 0xdfff) return true;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/** NFC, no unpaired surrogates, 1..16384 UTF-8 bytes (frozen BoundedText). */
function isNfcUtf8Text(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1) return false;
  if (hasUnpairedUtf16Surrogate(value)) return false;
  if (value !== value.normalize("NFC")) return false;
  return new TextEncoder().encode(value).byteLength <= MAX_TEXT_UTF8_BYTES;
}

export const SWIPE_INFO_KEYS = ["currentIndex", "totalSwipes", "label", "hasPrevious", "hasNext"] as const;
export const OPENING_VARIANT_KEYS = ["variantId", "index", "count", "label", "locked"] as const;
const OPENING_VARIANT_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

function isBrowserSwipeInfo(value: unknown): value is BrowserSwipeInfoV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, SWIPE_INFO_KEYS) &&
    isNonNegativeSafeInteger(value.currentIndex) &&
    isPositiveSafeInteger(value.totalSwipes) &&
    typeof value.label === "string" &&
    value.label.length >= 1 &&
    value.label.length <= 32 &&
    typeof value.hasPrevious === "boolean" &&
    typeof value.hasNext === "boolean"
  );
}

function isBrowserOpeningVariant(value: unknown): value is BrowserOpeningVariantV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, OPENING_VARIANT_KEYS) &&
    typeof value.variantId === "string" &&
    OPENING_VARIANT_ID_PATTERN.test(value.variantId) &&
    isNonNegativeSafeInteger(value.index) &&
    isPositiveSafeInteger(value.count) &&
    value.index < value.count &&
    (value.label === null ||
      (typeof value.label === "string" && value.label.length >= 1 && value.label.length <= 128)) &&
    typeof value.locked === "boolean"
  );
}

// --- DTO validators (strict closed shapes; every invalid value throws TavernProtocolError). ---

function isBrowserMessage(value: unknown): value is BrowserMessageV1 {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (!MESSAGE_KEYS.every((k) => keys.includes(k))) return false;
  // The additive optional facts a message may carry; any subset is legal.
  const expectedKeys = MESSAGE_KEYS.length + MESSAGE_OPTIONAL_KEYS.filter((k) => k in value).length;
  if (keys.length !== expectedKeys) return false;
  if ("swipeInfo" in value && !isBrowserSwipeInfo(value.swipeInfo)) return false;
  if ("openingVariant" in value && !isBrowserOpeningVariant(value.openingVariant)) return false;
  if ("answeredEarlierWording" in value && value.answeredEarlierWording !== true) return false;
  return (
    isOpaqueHandle(value.handle) &&
    isOneOf(value.role, MESSAGE_ROLES) &&
    isNfcUtf8Text(value.text) &&
    isOneOf(value.locale, MESSAGE_LOCALES) &&
    isNonNegativeSafeInteger(value.order) &&
    isNonNegativeSafeInteger(value.revision)
  );
}

function isBrowserTurn(value: unknown): value is BrowserTurnV1 {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (!TURN_KEYS.every((key) => keys.includes(key))) return false;
  if (keys.length !== TURN_KEYS.length + TURN_OPTIONAL_KEYS.filter((key) => key in value).length) return false;
  if (!isOpaqueHandle(value.handle) || !isOneOf(value.state, TURN_STATES)) return false;
  if (!isNonNegativeSafeInteger(value.projectionRevision) || typeof value.canCancel !== "boolean") return false;
  if ("problemCode" in value && !isOneOf(value.problemCode, TURN_PROBLEM_CODES)) return false;
  if ("providerFailure" in value && !isOneOf(value.providerFailure, PROVIDER_FAILURES)) return false;
  // `true` is the only member the Host publishes: the field is present exactly when the model
  // stopped at its length ceiling, so an explicit `false` is not a fact this contract has and a
  // mirror that accepted one would be inventing a claim the Host never made.
  if ("truncated" in value && value.truncated !== true) return false;
  return true;
}

function isBrowserDraft(value: unknown): value is BrowserDraftV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, DRAFT_KEYS) &&
    value.apiVersion === TAVERN_BROWSER_API_VERSION &&
    isNonNegativeSafeInteger(value.revision) &&
    (value.text === null || isNfcUtf8Text(value.text))
  );
}

function isTavernBrowserOperation(value: unknown): value is TavernBrowserOperationV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, OPERATION_KEYS) &&
    isOneOf(value.operationId, REFERENCE_PIPELINE_OPERATION_IDS) &&
    isOneOf(value.labelKey, LABEL_KEYS) &&
    isOneOf(value.availability, OPERATION_AVAILABILITY) &&
    isLengthBoundedString(value.routeId, 1, 128) &&
    ROUTE_ID_PATTERN.test(value.routeId)
  );
}

function isNavigationItem(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, NAVIGATION_ITEM_KEYS) &&
    isOneOf(value.itemId, NAVIGATION_ITEM_IDS) &&
    isOneOf(value.labelKey, LABEL_KEYS) &&
    isOneOf(value.availability, NAVIGATION_AVAILABILITY)
  );
}

function isWorldInfoItem(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, WORLD_INFO_ITEM_KEYS) &&
    isOpaqueHandle(value.handle) &&
    isLengthBoundedString(value.title, 1, 256) &&
    (value.summary === null || isLengthBoundedString(value.summary, 0, 512)) &&
    typeof value.selected === "boolean" &&
    typeof value.pending === "boolean"
  );
}

function isWorldInfo(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, WORLD_INFO_KEYS)) return false;
  return (
    isOneOf(value.state, WORLD_INFO_STATES) &&
    isOpaqueHandle(value.revision) &&
    Array.isArray(value.items) &&
    value.items.length <= MAX_ARRAY_ITEMS &&
    value.items.every(isWorldInfoItem)
  );
}

function isSelection(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, SNAPSHOT_SELECTION_KEYS) &&
    isOpaqueHandle(value.chatHandle) &&
    isPositiveSafeInteger(value.generation) &&
    isOpaqueHandle(value.stateRevision)
  );
}

/**
 * A draft projection: the snapshot's `chat.draft`, or the `draft.changed` event's payload.
 *
 * One rule for both because they carry one fact. The snapshot may additionally carry the body
 * (`text`, additive optional v1); the event never does, since a change notification that shipped up
 * to 16 KiB of draft text on every edit would be a different event. `null` is "no draft", never an
 * empty one - the same meaning `BrowserDraftV1.text` has on the draft route.
 */
function isDraftProjection(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!hasExactKeys(value, CHAT_DRAFT_KEYS) && !hasExactKeys(value, CHAT_DRAFT_KEYS_WITH_TEXT)) return false;
  if (!isNonNegativeSafeInteger(value.revision) || typeof value.present !== "boolean") return false;
  return value.text === undefined || value.text === null || isNfcUtf8Text(value.text);
}

function isChat(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, SNAPSHOT_CHAT_KEYS)) return false;
  if (
    !isRecord(value.companion) ||
    !hasExactKeys(value.companion, CHAT_COMPANION_KEYS) ||
    !isLengthBoundedString(value.companion.name, 1, 256) ||
    !isOpaqueHandle(value.companion.handle)
  )
    return false;
  if (value.title !== null && !isLengthBoundedString(value.title, 0, 256)) return false;
  if (!Array.isArray(value.transcript) || !value.transcript.every(isBrowserMessage)) return false;
  if (!isDraftProjection(value.draft)) return false;
  if (value.turn !== null && !isBrowserTurn(value.turn)) return false;
  if (value.worldInfo !== null && !isWorldInfo(value.worldInfo)) return false;
  return true;
}

function isEventStream(value: unknown): value is NonNullable<TavernStateSnapshotV1["eventStream"]> {
  return (
    isRecord(value) &&
    hasExactKeys(value, EVENT_STREAM_KEYS) &&
    isOpaqueHandle(value.epoch) &&
    isOpaqueHandle(value.cursor)
  );
}

function isBrowserEvent(value: unknown): value is BrowserEventV1 {
  if (!isRecord(value) || !hasExactKeys(value, EVENT_KEYS)) return false;
  if (
    value.apiVersion !== TAVERN_BROWSER_API_VERSION ||
    !isOpaqueHandle(value.epoch) ||
    !isPositiveSafeInteger(value.sequence) ||
    !isPositiveSafeInteger(value.selectionGeneration)
  )
    return false;
  if (value.eventType === "companion.delta")
    return (
      isRecord(value.payload) &&
      hasExactKeys(value.payload, ["turnHandle", "delta"]) &&
      isOpaqueHandle(value.payload.turnHandle) &&
      isNfcUtf8Text(value.payload.delta)
    );
  if (value.eventType === "message.committed") return isBrowserMessage(value.payload);
  if (value.eventType === "draft.changed") return isDraftProjection(value.payload);
  if (value.eventType === "turn.state_changed") return isBrowserTurn(value.payload);
  if (value.eventType === "stream.resync_required")
    return (
      isRecord(value.payload) &&
      hasExactKeys(value.payload, ["reason"]) &&
      isOneOf(value.payload.reason, RESYNC_REASONS)
    );
  if (value.eventType === "voice.partial_transcript") return isVoicePartialTranscriptPayload(value.payload);
  if (value.eventType === "voice.asr_failure") return isVoiceAsrFailurePayload(value.payload);
  return false;
}

function isVoicePartialTranscriptPayload(value: unknown): value is VoicePartialTranscriptPayloadV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["text"]) &&
    typeof value.text === "string" &&
    value.text.length >= 1 &&
    value.text.length <= MAX_VOICE_PARTIAL_TRANSCRIPT_CHARS &&
    isNfcUtf8Text(value.text)
  );
}

function isVoiceAsrFailurePayload(value: unknown): value is VoiceAsrFailurePayloadV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["reasonCode", "noSpeech"]) &&
    typeof value.reasonCode === "string" &&
    value.reasonCode.length >= 1 &&
    value.reasonCode.length <= MAX_VOICE_ASR_FAILURE_REASON_CODE_CHARS &&
    VOICE_ASR_FAILURE_REASON_CODE_PATTERN.test(value.reasonCode) &&
    typeof value.noSpeech === "boolean"
  );
}

function isSnapshot(value: unknown): value is TavernStateSnapshotV1 {
  if (!isRecord(value)) return false;
  // Additive optional `voice` may be absent or present; no other key may vary.
  const ownKeys = Object.keys(value).sort();
  const baseKeys = [...SNAPSHOT_KEYS].sort();
  const withVoiceKeys = [...SNAPSHOT_KEYS_WITH_VOICE].sort();
  if (!hasExactKeys(value, ownKeys.length === baseKeys.length ? baseKeys : withVoiceKeys)) return false;
  if (value.apiVersion !== TAVERN_BROWSER_API_VERSION) return false;
  if (
    !isRecord(value.build) ||
    !hasExactKeys(value.build, SNAPSHOT_BUILD_KEYS) ||
    value.build.browserContract !== TAVERN_BROWSER_CONTRACT ||
    value.build.profileId !== REFERENCE_PIPELINE_PROFILE_ID
  )
    return false;
  if (!isOpaqueHandle(value.csrfToken)) return false;
  if (
    !isRecord(value.browserSession) ||
    !hasExactKeys(value.browserSession, SNAPSHOT_BROWSER_SESSION_KEYS) ||
    !isNonNegativeSafeInteger(value.browserSession.expiresAtMs)
  )
    return false;
  if (
    !Array.isArray(value.operations) ||
    value.operations.length > MAX_ARRAY_ITEMS ||
    !value.operations.every(isTavernBrowserOperation)
  )
    return false;
  if (
    !Array.isArray(value.navigation) ||
    value.navigation.length > MAX_ARRAY_ITEMS ||
    !value.navigation.every(isNavigationItem)
  )
    return false;
  if (value.selection !== null && !isSelection(value.selection)) return false;
  if (value.chat !== null && !isChat(value.chat)) return false;
  if (!isRecord(value.memory) || !hasExactKeys(value.memory, MEMORY_KEYS)) return false;
  if (typeof value.memory.readAvailable !== "boolean" || typeof value.memory.mutationAvailable !== "boolean")
    return false;
  if (value.memory.projectionRevision !== null && !isOpaqueHandle(value.memory.projectionRevision)) return false;
  if (
    "voice" in value &&
    value.voice !== null &&
    (!isRecord(value.voice) ||
      !hasExactKeys(value.voice, VOICE_SURFACE_KEYS) ||
      !isOneOf(value.voice.state, VOICE_SURFACE_STATES))
  )
    return false;
  if (value.eventStream !== null && !isEventStream(value.eventStream)) return false;
  return true;
}

function isSubmitMessageCommand(value: unknown): value is SubmitMessageCommandV1 {
  if (!isRecord(value)) return false;
  const ownKeys = Object.keys(value);
  const expectedKeys = ownKeys.includes("expectedDraftRevision") ? SUBMIT_COMMAND_KEYS_DRAFT : SUBMIT_COMMAND_KEYS;
  if (!hasExactKeys(value, expectedKeys)) return false;
  if (value.apiVersion !== TAVERN_BROWSER_API_VERSION || !isPositiveSafeInteger(value.selectionGeneration))
    return false;
  if (!isNfcUtf8Text(value.text) || !isOneOf(value.locale, SUBMIT_LOCALES)) return false;
  if ("expectedDraftRevision" in value && !isNonNegativeSafeInteger(value.expectedDraftRevision)) return false;
  return true;
}

function isSubmitResult(value: unknown): value is SubmitResultV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, SUBMIT_RESULT_KEYS) &&
    value.apiVersion === TAVERN_BROWSER_API_VERSION &&
    isOneOf(value.disposition, SUBMIT_DISPOSITIONS) &&
    isBrowserMessage(value.message) &&
    isBrowserTurn(value.turn)
  );
}

function isCancelTurnCommand(value: unknown): value is CancelTurnCommandV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["apiVersion", "selectionGeneration"]) &&
    value.apiVersion === TAVERN_BROWSER_API_VERSION &&
    isPositiveSafeInteger(value.selectionGeneration)
  );
}

function isCancelTurnResult(value: unknown): value is CancelTurnResultV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["apiVersion", "disposition", "turn"]) &&
    value.apiVersion === TAVERN_BROWSER_API_VERSION &&
    isOneOf(value.disposition, CANCEL_DISPOSITIONS) &&
    isBrowserTurn(value.turn)
  );
}

function isMessageSubmissionStatusQuery(value: unknown): value is MessageSubmissionStatusQueryV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, STATUS_QUERY_KEYS) &&
    value.apiVersion === TAVERN_BROWSER_API_VERSION &&
    isIdempotencyKey(value.idempotencyKey) &&
    isPositiveSafeInteger(value.selectionGeneration)
  );
}

function isMessageSubmissionStatus(value: unknown): value is MessageSubmissionStatusV1 {
  if (!isRecord(value)) return false;
  if (!hasExactKeys(value, STATUS_KEYS) && !hasExactKeys(value, STATUS_KEYS_WITH_RESULT)) return false;
  if (value.apiVersion !== TAVERN_BROWSER_API_VERSION || !isOneOf(value.disposition, STATUS_DISPOSITIONS)) return false;
  if ("committedResult" in value && !isSubmitResult(value.committedResult)) return false;
  return true;
}

function isProblem(value: unknown): value is TavernProblemV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, PROBLEM_KEYS) &&
    isLengthBoundedString(value.type, 1, 256) &&
    isLengthBoundedString(value.title, 1, 256) &&
    typeof value.status === "number" &&
    Number.isSafeInteger(value.status) &&
    value.status >= 400 &&
    value.status <= 599 &&
    isOneOf(value.code, PROBLEM_CODES) &&
    isOpaqueHandle(value.requestId) &&
    typeof value.retryable === "boolean"
  );
}

// --- Public strict closed validators. ---

/**
 * Validates an exact reference-profile `TavernStateSnapshotV1`. Rejects any
 * extra/missing field, a malformed `eventStream`, a foreign profile/contract,
 * non-canonical opaque handles, non-canonical revisions/generations and any
 * union value outside the frozen variants. Throws `TavernProtocolError`.
 */
export function validateSnapshot(value: unknown): TavernStateSnapshotV1 {
  if (!isSnapshot(value)) throw new TavernProtocolError();
  return value;
}

/** Validates a frozen `BrowserDraftV1`; throws `TavernProtocolError`. */
export function validateEvent(value: unknown): BrowserEventV1 {
  if (!isBrowserEvent(value)) throw new TavernProtocolError();
  return value;
}

export function validateDraft(value: unknown): BrowserDraftV1 {
  if (!isBrowserDraft(value)) throw new TavernProtocolError();
  return value;
}

/** Validates a frozen `SubmitResultV1`; throws `TavernProtocolError`. */
export function validateSubmitResult(value: unknown): SubmitResultV1 {
  if (!isSubmitResult(value)) throw new TavernProtocolError();
  return value;
}

/** Validates a frozen `MessageSubmissionStatusV1`; throws `TavernProtocolError`. */
export function validateSubmissionStatus(value: unknown): MessageSubmissionStatusV1 {
  if (!isMessageSubmissionStatus(value)) throw new TavernProtocolError();
  return value;
}

function validateCancelTurnResult(value: unknown): CancelTurnResultV1 {
  if (!isCancelTurnResult(value)) throw new TavernProtocolError();
  return value;
}

/** Validates a frozen RFC-9457-style `TavernProblemV1`; throws `TavernProtocolError`. */
export function validateProblem(value: unknown): TavernProblemV1 {
  if (!isProblem(value)) throw new TavernProtocolError();
  return value;
}

// --- Fetch client for the five frozen reference routes. ---

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * One exchange over the frozen route table. `credentials: "same-origin"` is
 * always set; a JSON `Content-Type` is set exactly when a body is sent.
 * Validated non-2xx responses surface `TavernProblemError`; every other
 * failure (unreadable body, invalid DTO, unexpected success status) throws a
 * non-echoing `TavernProtocolError`. Network errors propagate unchanged.
 */
async function exchange<T>(
  transport: typeof fetch,
  method: string,
  path: string,
  expectedStatus: number,
  decode: (value: unknown) => T,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin" };
  const headerNames = Object.keys(headers);
  if (headerNames.length > 0) init.headers = headers;
  if (body !== undefined) init.body = JSON.stringify(body);
  const response = await transport(path, init);
  const bodyValue: unknown = await readJson(response);
  if (!response.ok) {
    // Validated known non-2xx surfaces the RFC-9457 problem; anything else
    // is an opaque protocol failure and must never echo the raw body/text.
    if (isProblem(bodyValue)) throw new TavernProblemError(bodyValue);
    throw new TavernProtocolError();
  }
  if (response.status !== expectedStatus) throw new TavernProtocolError();
  return decode(bodyValue);
}

type ReferencePipelineEventSource = Readonly<{ close(): void }>;

export type ReferencePipelineApi = Readonly<{
  /** POST /api/tavern/v1/bootstrap (one-time bootstrap token). */
  bootstrap(token: string): Promise<TavernStateSnapshotV1>;
  /** GET /api/tavern/v1/state (browser session cookie). */
  readState(): Promise<TavernStateSnapshotV1>;
  /** GET /api/tavern/v1/draft (browser session cookie). */
  readDraft(): Promise<BrowserDraftV1>;
  /** POST /api/tavern/v1/messages with Content-Type, x-csrf-token, idempotency-key. */
  submit(
    command: SubmitMessageCommandV1,
    options: Readonly<{ csrfToken: string; idempotencyKey: string }>,
  ): Promise<SubmitResultV1>;
  /** POST /api/tavern/v1/messages/swipe with CSRF */
  selectSwipe(
    command: Readonly<{
      apiVersion: 1;
      selectionGeneration: number;
      messageHandle: string;
      direction?: "prev" | "next";
      targetIndex?: number;
    }>,
    options: Readonly<{ csrfToken: string }>,
  ): Promise<Readonly<{ apiVersion: 1; message: BrowserMessageV1 }>>;
  /**
   * POST /api/tavern/v1/messages/swipe/remove with CSRF. Discards ONE variant of the reply at
   * `targetIndex` - the position the page rendered - and answers the row as the durable read-back
   * holds it, which is why the caller rereads rather than assuming which variant is now active.
   */
  removeSwipeVariant(
    command: Readonly<{
      apiVersion: 1;
      selectionGeneration: number;
      messageHandle: string;
      targetIndex: number;
    }>,
    options: Readonly<{ csrfToken: string }>,
  ): Promise<Readonly<{ apiVersion: 1; message: BrowserMessageV1 }>>;
  /** POST /api/tavern/v1/messages/regenerate with CSRF, idempotency-key */
  regenerate(
    command: Readonly<{
      apiVersion: 1;
      selectionGeneration: number;
      messageHandle: string;
    }>,
    options: Readonly<{ csrfToken: string; idempotencyKey: string }>,
  ): Promise<SubmitResultV1>;
  /**
   * POST /api/tavern/v1/messages/rewind with CSRF. The named message and every message after it
   * leave the conversation; the answer is the row that now ends it, or `null` when it is empty.
   */
  rewind(
    command: Readonly<{
      apiVersion: 1;
      selectionGeneration: number;
      messageHandle: string;
      expectedOrder: number;
    }>,
    options: Readonly<{ csrfToken: string }>,
  ): Promise<Readonly<{ apiVersion: 1; lastMessage: BrowserMessageV1 | null }>>;
  /**
   * POST /api/tavern/v1/messages/edit with CSRF. One of the player's own messages carries different
   * text from now on; the answer is that row as the durable read-back holds it.
   */
  edit(
    command: Readonly<{
      apiVersion: 1;
      selectionGeneration: number;
      messageHandle: string;
      expectedOrder: number;
      text: string;
    }>,
    options: Readonly<{ csrfToken: string }>,
  ): Promise<Readonly<{ apiVersion: 1; message: BrowserMessageV1 }>>;
  /**
   * POST /api/tavern/v1/messages/delete with CSRF. The named message leaves the conversation - from
   * the transcript and from the model's own memory of it - while every other message stays where it
   * is. The answer carries no row: the gap is the result, so the surface rereads the transcript
   * rather than being told what now occupies the position.
   */
  delete(
    command: Readonly<{
      apiVersion: 1;
      selectionGeneration: number;
      messageHandle: string;
      expectedOrder: number;
    }>,
    options: Readonly<{ csrfToken: string }>,
  ): Promise<Readonly<{ apiVersion: 1 }>>;
  /** POST /api/tavern/v1/turns/:turnHandle/cancel with CSRF. */
  cancel(turnHandle: string, command: CancelTurnCommandV1, csrfToken: string): Promise<CancelTurnResultV1>;
  /** POST /api/tavern/v1/message-submission-status (no CSRF/idempotency headers). */
  readSubmissionStatus(query: MessageSubmissionStatusQueryV1): Promise<MessageSubmissionStatusV1>;
  /** GET /api/tavern/v1/events; events are validated and never merged locally. */
  openEvents(
    options: Readonly<{
      cursor?: string;
      onEvent(event: BrowserEventV1, lastEventId: string): void;
      onError(error: Event): void;
    }>,
  ): ReferencePipelineEventSource;
}>;

/**
 * Creates the browser API client over a fetch-like transport (defaults to
 * `globalThis.fetch`). Requests use the exact frozen same-origin relative
 * routes with `credentials: "same-origin"` and validated request shapes;
 * responses are strictly validated before they are returned.
 */
export function createReferencePipelineApi(fetchLike: typeof fetch = fetch): ReferencePipelineApi {
  if (typeof fetchLike !== "function") {
    throw new TypeError("createReferencePipelineApi requires a fetch-like function");
  }
  return Object.freeze({
    async bootstrap(token: string): Promise<TavernStateSnapshotV1> {
      if (!isOpaqueHandle(token)) throw new TavernProtocolError();
      return exchange(
        fetchLike,
        "POST",
        "/api/tavern/v1/bootstrap",
        200,
        validateSnapshot,
        { "Content-Type": "application/json" },
        { apiVersion: TAVERN_BROWSER_API_VERSION, bootstrapToken: token },
      );
    },
    async readState(): Promise<TavernStateSnapshotV1> {
      return exchange(fetchLike, "GET", "/api/tavern/v1/state", 200, validateSnapshot);
    },
    async readDraft(): Promise<BrowserDraftV1> {
      return exchange(fetchLike, "GET", "/api/tavern/v1/draft", 200, validateDraft);
    },
    async submit(
      command: SubmitMessageCommandV1,
      options: Readonly<{ csrfToken: string; idempotencyKey: string }>,
    ): Promise<SubmitResultV1> {
      if (!isSubmitMessageCommand(command)) throw new TavernProtocolError();
      if (!isOpaqueHandle(options.csrfToken) || !isIdempotencyKey(options.idempotencyKey)) {
        throw new TavernProtocolError();
      }
      return exchange(
        fetchLike,
        "POST",
        "/api/tavern/v1/messages",
        202,
        validateSubmitResult,
        {
          "Content-Type": "application/json",
          "x-csrf-token": options.csrfToken,
          "idempotency-key": options.idempotencyKey,
        },
        command,
      );
    },
    async selectSwipe(command, options) {
      if (!isRecord(command) || !isOpaqueHandle(options.csrfToken)) throw new TavernProtocolError();
      return exchange(
        fetchLike,
        "POST",
        "/api/tavern/v1/messages/swipe",
        200,
        (body) => {
          if (!isRecord(body) || body.apiVersion !== 1 || !isBrowserMessage(body.message))
            throw new TavernProtocolError();
          return Object.freeze({ apiVersion: 1 as const, message: body.message });
        },
        { "Content-Type": "application/json", "x-csrf-token": options.csrfToken },
        command,
      );
    },
    async removeSwipeVariant(command, options) {
      if (!isRecord(command) || !isOpaqueHandle(options.csrfToken)) throw new TavernProtocolError();
      return exchange(
        fetchLike,
        "POST",
        "/api/tavern/v1/messages/swipe/remove",
        200,
        (body) => {
          if (!isRecord(body) || body.apiVersion !== 1 || !isBrowserMessage(body.message))
            throw new TavernProtocolError();
          return Object.freeze({ apiVersion: 1 as const, message: body.message });
        },
        { "Content-Type": "application/json", "x-csrf-token": options.csrfToken },
        command,
      );
    },
    async regenerate(command, options) {
      if (!isRecord(command) || !isOpaqueHandle(options.csrfToken) || !isIdempotencyKey(options.idempotencyKey))
        throw new TavernProtocolError();
      return exchange(
        fetchLike,
        "POST",
        "/api/tavern/v1/messages/regenerate",
        202,
        validateSubmitResult,
        {
          "Content-Type": "application/json",
          "x-csrf-token": options.csrfToken,
          "idempotency-key": options.idempotencyKey,
        },
        command,
      );
    },
    async rewind(command, options) {
      if (!isRecord(command) || !isOpaqueHandle(options.csrfToken)) throw new TavernProtocolError();
      return exchange(
        fetchLike,
        "POST",
        "/api/tavern/v1/messages/rewind",
        200,
        (body) => {
          if (
            !isRecord(body) ||
            body.apiVersion !== 1 ||
            (body.lastMessage !== null && !isBrowserMessage(body.lastMessage))
          )
            throw new TavernProtocolError();
          return Object.freeze({ apiVersion: 1 as const, lastMessage: body.lastMessage });
        },
        { "Content-Type": "application/json", "x-csrf-token": options.csrfToken },
        command,
      );
    },
    async edit(command, options) {
      if (!isRecord(command) || !isOpaqueHandle(options.csrfToken)) throw new TavernProtocolError();
      return exchange(
        fetchLike,
        "POST",
        "/api/tavern/v1/messages/edit",
        200,
        (body) => {
          if (!isRecord(body) || body.apiVersion !== 1 || !isBrowserMessage(body.message))
            throw new TavernProtocolError();
          return Object.freeze({ apiVersion: 1 as const, message: body.message });
        },
        { "Content-Type": "application/json", "x-csrf-token": options.csrfToken },
        command,
      );
    },
    async delete(command, options) {
      if (!isRecord(command) || !isOpaqueHandle(options.csrfToken)) throw new TavernProtocolError();
      return exchange(
        fetchLike,
        "POST",
        "/api/tavern/v1/messages/delete",
        200,
        (body) => {
          if (!isRecord(body) || body.apiVersion !== 1) throw new TavernProtocolError();
          return Object.freeze({ apiVersion: 1 as const });
        },
        { "Content-Type": "application/json", "x-csrf-token": options.csrfToken },
        command,
      );
    },
    async cancel(turnHandle: string, command: CancelTurnCommandV1, csrfToken: string): Promise<CancelTurnResultV1> {
      if (!isOpaqueHandle(turnHandle) || !isCancelTurnCommand(command) || !isOpaqueHandle(csrfToken))
        throw new TavernProtocolError();
      return exchange(
        fetchLike,
        "POST",
        `/api/tavern/v1/turns/${turnHandle}/cancel`,
        200,
        validateCancelTurnResult,
        { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        command,
      );
    },
    async readSubmissionStatus(query: MessageSubmissionStatusQueryV1): Promise<MessageSubmissionStatusV1> {
      if (!isMessageSubmissionStatusQuery(query)) throw new TavernProtocolError();
      // chat.submission_status is session-authenticated but carries no CSRF
      // and no idempotency header on the wire; only the JSON content type.
      return exchange(
        fetchLike,
        "POST",
        "/api/tavern/v1/message-submission-status",
        200,
        validateSubmissionStatus,
        { "Content-Type": "application/json" },
        query,
      );
    },
    openEvents(options) {
      if (
        typeof EventSource !== "function" ||
        options === null ||
        typeof options !== "object" ||
        typeof options.onEvent !== "function" ||
        typeof options.onError !== "function"
      )
        throw new TavernProtocolError();
      if (options.cursor !== undefined && !isOpaqueHandle(options.cursor)) throw new TavernProtocolError();
      const params = new URLSearchParams({ apiVersion: String(TAVERN_BROWSER_API_VERSION) });
      if (options.cursor !== undefined) params.set("cursor", options.cursor);
      const source = new EventSource(`/api/tavern/v1/events?${params.toString()}`, { withCredentials: true });
      const handle = (raw: Event): void => {
        const message = raw as MessageEvent<string>;
        let value: unknown;
        try {
          value = JSON.parse(message.data);
          const event = validateEvent(value);
          if (!isOpaqueHandle(message.lastEventId)) throw new TavernProtocolError();
          options.onEvent(event, message.lastEventId);
        } catch {
          options.onError(new Event("protocol_error"));
        }
      };
      for (const eventType of EVENT_TYPES) source.addEventListener(eventType, handle);
      source.onerror = options.onError;
      return Object.freeze({
        close() {
          for (const eventType of EVENT_TYPES) source.removeEventListener(eventType, handle);
          source.close();
        },
      });
    },
  });
}
