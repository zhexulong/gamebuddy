// @zone contract:platform
import { assertNever } from "./assert-never.js";
// The appearance union and the interface-language union are the application's own, imported as TYPES for the same
// reason `management-pipeline-api.ts` imports them: this module emits nothing for either, and the guard beside the
// platform member re-spells the members the Host contract declares.
import { APPEARANCE_CHOICES, type AppearanceChoice } from "./appearance.js";
// The browser-side game problem vocabulary mirrors the Host contract's closed union.
import { COMPANION_MOD_OUTCOMES } from "./companion-mod-outcomes.generated.js";
import { GAME_RESYNC_REASONS, type GameResyncReasonV1 } from "./game-event-stream-resync-reasons.generated.js";
import type { Locale } from "./i18n.js";
import { STARDEW_PLAYER_WINDOW_MODES, type StardewPlayerWindowMode } from "./stardew-player-window-modes.generated.js";
import { type TavernStateSnapshotV1, validateSnapshot } from "./reference-pipeline-api.js";

/**
 * Browser-only boundary for the composed reference-game profile.
 *
 * The composed broker owns bootstrap/session identity and returns one strict
 * root. Nested Chat operations deliberately stay on the existing
 * `tavern_browser_api/v1` client; this module only owns the composed bootstrap,
 * the authoritative state read, and the Game slice's own read. In particular, it
 * never reads Tavern `/bootstrap` or `/state` as a composed refresh source.
 */

const COMPOSED_REFERENCE_GAME_BROWSER_API_V1 = "composed_reference_game_browser_api/v1" as const;
const COMPOSED_REFERENCE_GAME_BROWSER_API_VERSION = 1 as const;
const COMPOSED_REFERENCE_GAME_PROFILE_ID = "gamebuddy.composed.reference-game" as const;
const COMPOSED_REFERENCE_GAME_TAVERN_PROFILE_ID = "gamebuddy.chat-core.reference-pipeline" as const;
const COMPOSED_REFERENCE_GAME_PROFILE_ID_GAME = "gamebuddy.game.preview" as const;
const GAME_EVENTS_PATH = "/api/composed-reference-game/v1/events";
const EXTENSIONS_PATH = "/api/composed-reference-game/v1/extensions";

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const OPAQUE_HANDLE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const MAX_GAME_LABEL_LENGTH = 256;
const MAX_ATTACHMENT_LABEL_LENGTH = 128;
const MAX_GAME_MESSAGE_LENGTH = 512;

const PREREQUISITE_STATUSES = ["unknown", "met", "failed"] as const;
const INSTANCE_STATUSES = ["none", "launching", "running", "stopped", "crashed", "unread"] as const;
const COMPATIBILITY_STATUSES = ["unchecked", "compatible", "incompatible", "warning"] as const;
const ATTACHMENT_STATUSES = ["none", "pending", "attached", "failed"] as const;
const CONNECTION_STATUSES = [
  "none",
  "discovering",
  "launch_pending",
  "attach_pending",
  "compatibility_warning",
  "awaiting_confirmation",
  "connecting",
  "connected_idle",
  "active",
  "stopping",
  "reconnecting",
  "syncing",
  "stopped",
  "failed",
  "disconnected",
] as const;
const OUTCOMES = ["none", "succeeded", "failed", "cancelled"] as const;
const ACTION_AUTHORITY_STATUSES = ["unavailable", "active", "paused"] as const;
import {
  GAME_ADAPTER_CAPABILITIES as EXTENSION_CAPABILITIES,
  type GameAdapterCapability as ComposedExtensionCapabilityV1,
} from "./game-adapter-capabilities.generated";
export type { ComposedExtensionCapabilityV1 };
export type ComposedExtensionPermissionSummaryV1 = Readonly<Record<ComposedExtensionCapabilityV1, boolean>>;
const EXTENSION_REJECTION_CODES = [
  "extension_manifest_invalid",
  "extension_manifest_too_large",
  "extension_id_mismatch",
  "extension_path_unsafe",
  "extension_capability_unknown",
  "extension_protocol_version_unsupported",
  "extension_id_conflict",
  "extension_manifest_missing",
  "extension_entrypoint_missing",
  "extension_entrypoint_not_regular_file",
  "extension_read_failed",
] as const;
export type ComposedExtensionRejectionCodeV1 = (typeof EXTENSION_REJECTION_CODES)[number];
const EXTENSIONS_DISCOVERY_KEYS = ["apiVersion", "configured", "extensions", "rejected"] as const;
const INSTALLED_EXTENSION_KEYS = [
  "adapterId",
  "displayName",
  "version",
  "capabilities",
  "permissionSummary",
  "enabled",
] as const;
const REJECTED_EXTENSION_ALLOWED_KEYS: ReadonlySet<string> = new Set(["directoryName", "code", "field"]);
const EXTENSION_ADAPTER_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/u;
const EXTENSION_FIELD_PATTERN = /^[A-Za-z][A-Za-z0-9]*$/u;
const EXTENSION_CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const INSTALLATION_DISCOVERY_KEYS = ["apiVersion", "candidates", "diagnostics"] as const;
/**
 * A candidate's required members, and the members the contract declares `Type.Optional`.
 *
 * Enumerating whole key SETS is what this used to do (one list for "with location", one without), and on 2026-11-08
 * that broke the panel for real: the Host started sending the optional `modLoader` the contract has always declared,
 * the key set matched neither list, so `invalid_stardew_installation_candidate` was thrown, the panel caught a code it
 * does not recognise, and the player was shown "cannot read the installation search result" while the Host's own answer
 * was `resolved` with one candidate. A member declared optional by the contract must be validated on its own, never as
 * part of a combination, or every new optional member needs 2^n new lists - and the one that is forgotten is silent.
 */
const INSTALLATION_CANDIDATE_REQUIRED_KEYS = ["candidateId", "source", "label", "hint", "status"] as const;
const INSTALLATION_CANDIDATE_OPTIONAL_KEYS = ["location", "modLoader"] as const;
const INSTALLATION_CANDIDATE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  ...INSTALLATION_CANDIDATE_REQUIRED_KEYS,
  ...INSTALLATION_CANDIDATE_OPTIONAL_KEYS,
]);
/**
 * Every required member present, and nothing outside the required-plus-optional set. Optional members are checked
 * individually below (`location` as a bounded label, `modLoader` as one of its two literals).
 */
function hasInstallationCandidateKeys(value: Record<string, unknown>): boolean {
  const own = Object.keys(value);
  return (
    INSTALLATION_CANDIDATE_REQUIRED_KEYS.every((key) => own.includes(key)) &&
    own.every((key) => INSTALLATION_CANDIDATE_ALLOWED_KEYS.has(key))
  );
}
const INSTALLATION_DIAGNOSTICS_MAX = 32;

/**
 * The `game_browser_api/v1` problem vocabulary, mirrored.
 *
 * The Host declares it (`host/src/game-browser-contract/index.ts`,
 * `GAME_BROWSER_PROBLEM_CODES_V1`, and the `GameProblemCode` union beside it). This bundle cannot
 * import the Host package - no Host module, no typebox, no runtime code - so the mirror is the
 * browser's only copy, and `problem-code-gate.test.mjs` (`problem-code.9`) pins it to EQUALITY with
 * the declaration: a code the Host adds fails there until it is mirrored here, and the sentence map
 * in `composed-problem-view.ts` is typed over this union, so a mirrored code with no words for the
 * player fails the typecheck in the module that owes them.
 */
export const GAME_PROBLEM_CODES = [
  "unauthorized",
  "csrf_failed",
  "invalid_request",
  "unsupported_api_version",
  "profile_operation_unavailable",
  "idempotency_conflict",
  "idempotency_in_progress",
  "idempotency_expired",
  "game_unavailable",
  "closed",
  "malformed_request",
  "not_found",
  "state_unavailable",
  "settings_revision_conflict",
] as const;
export type GameProblemCode = (typeof GAME_PROBLEM_CODES)[number];

/**
 * The root's members, as the two facts a reader has to hold separately: which are always here, and
 * which a degraded Host may leave out.
 *
 * `platform` is the session's own facts and the two page-level preferences; `chat` and `game` are the two
 * surface halves. Each of the three answers by its own presence: a member that is there was read, and a member
 * that is absent could not be - which is why the key sets are required + optional rather than one list per
 * combination. Enumerating one key list per combination is what the installation candidate above already had to
 * stop doing: three optional members are eight lists, and the forgotten one is silent.
 */
const ROOT_REQUIRED_KEYS = ["apiVersion", "build"] as const;
const ROOT_OPTIONAL_KEYS = ["platform", "chat", "game"] as const;
const ROOT_ALLOWED_KEYS: ReadonlySet<string> = new Set([...ROOT_REQUIRED_KEYS, ...ROOT_OPTIONAL_KEYS]);
const ROOT_BUILD_KEYS = ["browserContract", "profileId"] as const;
const GAME_KEYS = [
  "prerequisites",
  "instance",
  "compatibility",
  "attachment",
  "connectionStatus",
  "actionAuthority",
  "role",
  "companionName",
  "selectedWorld",
  "selectedSave",
  "capabilitySummary",
  "latestOutcome",
] as const;
const GAME_STATE_KEYS = ["apiVersion", "build", "csrfToken", "browserSession", "game"] as const;
/**
 * The Game surface's push checkpoint, the one optional top-level member of a game read.
 *
 * Absent means this Host holds no Game event stream - it is a Host (or a mount) that only ever answers the snapshot,
 * which is why the panel subscribes exactly when the field is there.
 */
const GAME_STATE_OPTIONAL_KEYS = ["eventStream"] as const;
const GAME_STATE_ALLOWED_KEYS: ReadonlySet<string> = new Set([...GAME_STATE_KEYS, ...GAME_STATE_OPTIONAL_KEYS]);
const GAME_STREAM_CHECKPOINT_KEYS = ["epoch", "cursor"] as const;
/**
 * The three facts that can change without a player acting, and the frame members each one owns.
 *
 * A closed list, mirrored from `GameFactPatchV1Schema`: a fact the Host cannot publish has no shape here to arrive
 * in, and a frame carrying one is a protocol error rather than a field to merge. `prerequisites` and
 * `actionAuthority` are deliberately absent - they move only when a command moved them.
 */
const GAME_FACT_KEYS = Object.freeze({
  instance: ["instance", "compatibility", "latestOutcome"] as const,
  attachment: ["attachment", "connectionStatus", "capabilitySummary"] as const,
  selectedWorld: ["selectedWorld"] as const,
});
const GAME_FACTS = ["instance", "attachment", "selectedWorld"] as const;
const GAME_EVENT_TYPES = ["game.fact_changed", "game.stream_resync_required"] as const;
const GAME_BUILD_KEYS = ["browserContract", "profileId"] as const;
const GAME_PREREQUISITES_KEYS = ["status", "detectedGame"] as const;
const GAME_INSTANCE_REQUIRED_KEYS = ["status", "gameTitle", "generation"] as const;
/**
 * The instance members the contract declares `Type.Optional`. `playerHostExitCode` is one: it
 * exists only on a Host whose Guardian reported the game process ending, and its absence is the
 * honest "this Host observed no exit" rather than a number a client invented.
 */
const GAME_INSTANCE_OPTIONAL_KEYS = ["playerHostExitCode"] as const;
const GAME_INSTANCE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  ...GAME_INSTANCE_REQUIRED_KEYS,
  ...GAME_INSTANCE_OPTIONAL_KEYS,
]);
const GAME_COMPATIBILITY_KEYS = ["status", "message"] as const;
const GAME_ATTACHMENT_REQUIRED_KEYS = ["status", "generation"] as const;
/**
 * The attachment member the contract declares `Type.Optional`: `cabinLabel`.
 *
 * It is the word for the cabin the attachment bound, published by a Host that records one. Absent is "this Host does
 * not publish cabin labels" and `null` is "this attachment bound no cabin this Host can name" - both render as "her
 * cabin", and neither licenses this client to name a cabin from the offers it happens to be holding.
 */
const GAME_ATTACHMENT_OPTIONAL_KEYS = ["cabinLabel"] as const;
const GAME_ATTACHMENT_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  ...GAME_ATTACHMENT_REQUIRED_KEYS,
  ...GAME_ATTACHMENT_OPTIONAL_KEYS,
]);
const GAME_CAPABILITY_PUBLISHED_KEYS = ["status", "count"] as const;
const GAME_CAPABILITY_NOT_MEASURED_KEYS = ["status", "reason"] as const;

/**
 * The capability summary is ONE of two shapes, never a shape with a count that may be absent.
 *
 * `published` carries a count the Host measured - `0` there means the Mod advertised nothing. `not_measured` carries a
 * reason and no count at all: a count beside an unmeasured reading is the panel stating a number nobody produced, which
 * is what `{available: false, count: 0}` did on every reply.
 */
function isControlFreeBoundedString(value: unknown, minimum: number, maximum: number): value is string {
  return isBoundedString(value, minimum, maximum) && !EXTENSION_CONTROL_CHARACTER_PATTERN.test(value);
}

function validateInstalledExtension(value: unknown): ComposedInstalledExtensionV1 {
  const invalid = () => new ComposedReferenceGameProtocolError("invalid_extensions_discovery");
  if (
    !isRecord(value) ||
    !hasExactKeys(value, INSTALLED_EXTENSION_KEYS) ||
    value.enabled !== false ||
    typeof value.adapterId !== "string" ||
    !EXTENSION_ADAPTER_ID_PATTERN.test(value.adapterId) ||
    !isControlFreeBoundedString(value.displayName, 1, 200) ||
    !isControlFreeBoundedString(value.version, 1, 128) ||
    !Array.isArray(value.capabilities) ||
    value.capabilities.length === 0 ||
    value.capabilities.length > EXTENSION_CAPABILITIES.length ||
    !isRecord(value.permissionSummary) ||
    !hasExactKeys(value.permissionSummary, EXTENSION_CAPABILITIES)
  )
    throw invalid();
  const capabilities: ComposedExtensionCapabilityV1[] = [];
  const declared = new Set<ComposedExtensionCapabilityV1>();
  for (const capability of value.capabilities) {
    if (!isOneOf(capability, EXTENSION_CAPABILITIES)) throw invalid();
    if (declared.has(capability)) throw invalid();
    declared.add(capability);
    capabilities.push(capability);
  }
  const permissionSummary = {} as Record<ComposedExtensionCapabilityV1, boolean>;
  for (const capability of EXTENSION_CAPABILITIES) {
    const permitted = value.permissionSummary[capability];
    if (typeof permitted !== "boolean" || permitted !== declared.has(capability)) throw invalid();
    permissionSummary[capability] = permitted;
  }
  return Object.freeze({
    adapterId: value.adapterId,
    displayName: value.displayName,
    version: value.version,
    capabilities: Object.freeze(capabilities),
    permissionSummary: Object.freeze(permissionSummary),
    enabled: false,
  });
}

function validateRejectedExtension(value: unknown): ComposedRejectedExtensionV1 {
  const invalid = () => new ComposedReferenceGameProtocolError("invalid_extensions_discovery");
  if (
    !isRecord(value) ||
    !Object.keys(value).every((key) => REJECTED_EXTENSION_ALLOWED_KEYS.has(key)) ||
    !isControlFreeBoundedString(value.directoryName, 1, 255) ||
    !isOneOf(value.code, EXTENSION_REJECTION_CODES) ||
    (value.field !== undefined &&
      !(isControlFreeBoundedString(value.field, 1, 64) && EXTENSION_FIELD_PATTERN.test(value.field)))
  )
    throw invalid();
  return Object.freeze(
    value.field === undefined
      ? { directoryName: value.directoryName, code: value.code }
      : { directoryName: value.directoryName, code: value.code, field: value.field },
  );
}

function validateExtensionsDiscovery(value: unknown): ComposedExtensionsDiscoveryV1 {
  const invalid = () => new ComposedReferenceGameProtocolError("invalid_extensions_discovery");
  if (
    !isRecord(value) ||
    !hasExactKeys(value, EXTENSIONS_DISCOVERY_KEYS) ||
    value.apiVersion !== 1 ||
    typeof value.configured !== "boolean" ||
    !Array.isArray(value.extensions) ||
    !Array.isArray(value.rejected)
  )
    throw invalid();
  const extensions = value.extensions.map(validateInstalledExtension);
  const rejected = value.rejected.map(validateRejectedExtension);
  if (!value.configured && (extensions.length > 0 || rejected.length > 0)) throw invalid();
  return Object.freeze({
    apiVersion: 1,
    configured: value.configured,
    extensions: Object.freeze(extensions),
    rejected: Object.freeze(rejected),
  });
}

function isCapabilitySummary(value: Record<string, unknown>): boolean {
  if (value.status === "published")
    return hasExactKeys(value, GAME_CAPABILITY_PUBLISHED_KEYS) && isSafeInteger(value.count, 0) && value.count <= 512;
  if (value.status === "not_measured")
    return (
      hasExactKeys(value, GAME_CAPABILITY_NOT_MEASURED_KEYS) &&
      typeof value.reason === "string" &&
      value.reason.length > 0 &&
      value.reason.length <= 64
    );
  return false;
}

export type GameBrowserStateV1 = Readonly<{
  apiVersion: 1;
  build: Readonly<{
    browserContract: "game_browser_api/v1";
    profileId: string;
  }>;
  csrfToken: string;
  browserSession: Readonly<{ expiresAtMs: number }>;
  /**
   * The Game surface's own push checkpoint: the process epoch its stream is in, and the cursor to resume from.
   * Absent on a Host that holds no Game stream.
   */
  eventStream?: Readonly<{ epoch: string; cursor: string }>;
  game: Readonly<{
    prerequisites: Readonly<{
      status: (typeof PREREQUISITE_STATUSES)[number];
      detectedGame: string | null;
    }>;
    instance: Readonly<{
      status: (typeof INSTANCE_STATUSES)[number];
      gameTitle: string | null;
      generation: number;
      /**
       * The native exit code the game process ended with, present only when the Host's
       * Guardian reported an exit for this activation. Absent is "no exit observed", never
       * "running": `status` is the field that answers whether the game is there.
       */
      playerHostExitCode?: number;
    }>;
    compatibility: Readonly<{
      status: (typeof COMPATIBILITY_STATUSES)[number];
      message: string | null;
    }>;
    attachment: Readonly<{
      status: (typeof ATTACHMENT_STATUSES)[number];
      generation: number;
      /** The bound cabin's word; absent on a Host that publishes none, `null` when the binding named no cabin. */
      cabinLabel?: string | null;
    }>;
    connectionStatus: (typeof CONNECTION_STATUSES)[number];
    actionAuthority: (typeof ACTION_AUTHORITY_STATUSES)[number];
    role: "player" | "companion" | null;
    companionName: string | null;
    selectedWorld: string | null;
    selectedSave: string | null;
    capabilitySummary: Readonly<{ status: "published"; count: number } | { status: "not_measured"; reason: string }>;
    latestOutcome: (typeof OUTCOMES)[number];
  }>;
}>;

/** One member of the wire's closed fact union, named by its own `fact` tag. */
export type GameFactKindV1 = (typeof GAME_FACTS)[number];
export type { GameResyncReasonV1 };

/**
 * One fact group, as the push channel publishes it.
 *
 * Each member names exactly the projection fields its fact owns, so a frame is merged rather than mistrusted: what
 * it carries is authoritative for those fields at that sequence, and the snapshot keeps everything else.
 */
export type GameFactPatchV1 =
  | Readonly<{
      fact: "instance";
      game: Readonly<{
        instance: GameBrowserStateV1["game"]["instance"];
        compatibility: GameBrowserStateV1["game"]["compatibility"];
        latestOutcome: GameBrowserStateV1["game"]["latestOutcome"];
      }>;
    }>
  | Readonly<{
      fact: "attachment";
      game: Readonly<{
        attachment: GameBrowserStateV1["game"]["attachment"];
        connectionStatus: GameBrowserStateV1["game"]["connectionStatus"];
        capabilitySummary: GameBrowserStateV1["game"]["capabilitySummary"];
      }>;
    }>
  | Readonly<{
      fact: "selectedWorld";
      game: Readonly<{ selectedWorld: GameBrowserStateV1["game"]["selectedWorld"] }>;
    }>;

/**
 * One frame of the Game surface's stream.
 *
 * `game.stream_resync_required` carries no fact on purpose: this channel keeps a bounded replay window, so a position
 * it cannot serve has to be replaced from `/game` instead of guessed at from whatever arrived.
 */
export type GameEventV1 =
  | Readonly<{
      apiVersion: 1;
      epoch: string;
      sequence: number;
      eventType: "game.fact_changed";
      payload: GameFactPatchV1;
    }>
  | Readonly<{
      apiVersion: 1;
      epoch: string;
      sequence: number;
      eventType: "game.stream_resync_required";
      payload: Readonly<{ reason: GameResyncReasonV1 }>;
    }>;

export type ComposedReferenceGameBrowserRootV1 = Readonly<{
  apiVersion: 1;
  build: Readonly<{
    browserContract: typeof COMPOSED_REFERENCE_GAME_BROWSER_API_V1;
    profileId: typeof COMPOSED_REFERENCE_GAME_PROFILE_ID;
  }>;
  /**
   * The platform: this Host's session, the two page-level preferences it paints the page with, and whether it has
   * a connection directory to offer.
   *
   * Two answers, not three. The halves below answer three ways because a profile may mount neither - `null` is
   * "this build has no such surface" - while no build mounts "no platform": a root without this member is a root
   * whose platform could not be published, and the shell says exactly that instead of acting on a token it does
   * not have.
   */
  platform?: ComposedPlatformStateV1;
  /**
   * The Chat half: a projection, `null` for a Host whose profile mounts no Chat at all, and ABSENT when this
   * Host mounts one and could not read it.
   *
   * The same three answers `game` below gives, and for the same reason: the member's presence is the
   * distinction. A shell that treats `null` and absence alike is right about what it can draw - neither is a
   * conversation - so what it owes in exchange is that its Game surface is not drawn from a Chat answer.
   */
  chat?: TavernStateSnapshotV1 | null;
  /**
   * The Game half: a projection, `null` for a Host whose profile mounts no Game at all, and ABSENT when this
   * Host could not read the Game half it does mount.
   *
   * The member's presence is the distinction, and it is the only one: a surface that treats `null` and absence
   * alike is right about what it can draw (neither is a projection) and wrong about why - the profile has no
   * game to read in the first case and the game faulted in the second, which is the Game surface's own sentence.
   */
  game?: GameBrowserStateV1 | null;
}>;

/**
 * The platform member: the session, the two page-level preferences with the ONE revision of the record that
 * holds them, and whether this Host has a connection directory at all.
 *
 * It is not a third surface. `preference` carries both fields because one record holds them - `appearance` is a
 * choice (`system` is a real one) and `locale` is null until the player chooses - so a client cannot carry two
 * revisions for one fact.
 */
export type ComposedPlatformStateV1 = Readonly<{
  apiVersion: 1;
  csrfToken: string;
  browserSession: Readonly<{ expiresAtMs: number }>;
  preference: Readonly<{
    revision: number;
    appearance: AppearanceChoice;
    locale: Locale | null;
  }>;
  connection: "available" | "unavailable";
}>;

const PLATFORM_KEYS = ["apiVersion", "csrfToken", "browserSession", "preference", "connection"] as const;
const PLATFORM_PREFERENCE_KEYS = ["revision", "appearance", "locale"] as const;
const PLATFORM_BROWSER_SESSION_KEYS = ["expiresAtMs"] as const;

/** The three appearances, re-exported for validator parity without re-spelling the closed set. */
/** The interface languages this build ships a catalogue for; a third value cannot be painted at all. */
const UI_LOCALES = ["en", "zh-CN"] as const;

function isComposedPlatform(value: Record<string, unknown>): value is ComposedPlatformStateV1 {
  if (!hasExactKeys(value, PLATFORM_KEYS)) return false;
  if (value.apiVersion !== 1) return false;
  if (typeof value.csrfToken !== "string" || !isOpaqueHandle(value.csrfToken)) return false;
  if (!isRecord(value.browserSession) || !hasExactKeys(value.browserSession, PLATFORM_BROWSER_SESSION_KEYS))
    return false;
  if (!isSafeInteger(value.browserSession.expiresAtMs, 0)) return false;
  if (!isRecord(value.preference) || !hasExactKeys(value.preference, PLATFORM_PREFERENCE_KEYS)) return false;
  if (!isSafeInteger(value.preference.revision, 0)) return false;
  if (!isOneOf(value.preference.appearance, APPEARANCE_CHOICES)) return false;
  if (value.preference.locale !== null && !isOneOf(value.preference.locale, UI_LOCALES)) return false;
  return value.connection === "available" || value.connection === "unavailable";
}

export class ComposedReferenceGameProtocolError extends Error {
  readonly reason: string;

  constructor(reason = "protocol_error") {
    super("composed_reference_game_browser_api/v1 protocol error");
    this.name = "ComposedReferenceGameProtocolError";
    this.reason = reason;
  }
}

export class ComposedReferenceGameProblemError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId: string | null;
  readonly retryable: boolean;
  /**
   * The bounded producer code the Host named for this refusal, or `null` when it named
   * none. It is a snake_case code of the shape the Host's own `boundedProducerCode` admits,
   * so it can never carry producer text, a path or a token into the UI.
   */
  readonly causeCode: string | null;

  constructor(code: string, status: number, requestId: string | null = null, causeCode: string | null = null) {
    super("composed reference game request was rejected");
    this.name = "ComposedReferenceGameProblemError";
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    this.retryable = status >= 500 || code === "state_unavailable";
    this.causeCode = causeCode;
  }
}

/**
 * One action family the player may withhold, and whether they have. Checked means
 * the companion may use it; the surface unticks to withhold.
 */
export type StardewActionFamilyV1 = Readonly<{ familyId: string; denied: boolean }>;

/** The player's own Stardew settings: one revision, one family list, one night floor. */
export type StardewPlayerSettingsV1 = Readonly<{
  apiVersion: 1;
  revision: number;
  families: readonly StardewActionFamilyV1[];
  advanceDayMinimumOnlineFarmers: number;
  /**
   * Where each answer really takes effect. It is on the wire rather than in the
   * component so the sentence the player reads cannot drift from the Mod's own
   * behaviour: the action policy is re-read on a 120-tick throttle, the night floor
   * only when a world loads.
   */
  /** The window behaviour of the companion's own game window. Always answered, so the surface renders two choices. */
  windowMode: StardewPlayerWindowMode;
  /** Actions withheld individually, on top of the families. Absent means none. */
  deniedActions?: readonly string[];
  appliesToRunningGame: Readonly<{
    actionPolicy: "within_seconds";
    advanceDayMinimumOnlineFarmers: "next_world_load";
    /** The Mod reads its config once, at `Entry`, so the next world load is the earliest this can land. */
    windowMode: "next_world_load";
    /** Per-action denials ride the same policy document the families do. */
    deniedActions: "within_seconds";
  }>;
}>;

/** The two behaviours a player may choose: the generated vocabulary of `contracts/stardew-player-window-modes.v1.json`. */
export { STARDEW_PLAYER_WINDOW_MODES, type StardewPlayerWindowMode };

export type StardewPlayerSettingsRequestV1 = Readonly<{
  apiVersion: 1;
  expectedRevision: number;
  deniedActionFamilies: readonly string[];
  advanceDayMinimumOnlineFarmers: number;
  /** Absent keeps whatever the record holds, so a client that does not know the field cannot clear it. */
  windowMode?: StardewPlayerWindowMode;
  deniedActions?: readonly string[];
}>;

export type StardewInstallationCandidateV1 = Readonly<{
  candidateId: string;
  source: string;
  label: string;
  hint: string | null;
  /** Where it is, in the Host's redaction-safe words (`D: · SteamLibrary`), or null. */
  location: string | null;
  status: "candidate" | "invalid" | "admission_required";
  /**
   * Whether this folder already holds a mod loader, or `null` when the Host did not say.
   *
   * `present` means the folder can load the companion Mod, so choosing it registers immediately. `missing` means
   * the game is there and the loader is not: the player installs it, then finds again. `null` is not `missing` -
   * it means nothing was checked, and it is never rendered as a result.
   */
  modLoader: "present" | "missing" | null;
}>;
export type StardewInstallationDiscoveryV1 = Readonly<{
  apiVersion: 1;
  candidates: readonly StardewInstallationCandidateV1[];
  diagnostics: readonly string[];
}>;

export type StardewInstallationMutationV1 = Readonly<{
  apiVersion: 1;
  status: "accepted" | "registered" | "cancelled" | "unavailable" | "expired" | "refused";
  /** Bounded extension-owned refusal reason, present exactly when status is `refused`. */
  reason?: string;
  /**
   * What happened to the companion Mod in the folder that was just registered.
   *
   * Present exactly on `registered`, which is the first moment the folder provably holds a mod loader - and
   * therefore the first moment our Mod can go where the game will load it. Reported rather than assumed, so a
   * deployment that refused names its refusal instead of the panel implying the companion is ready.
   */
  companionMod?: (typeof COMPANION_MOD_OUTCOMES)[number];
}>;

export type ComposedInstalledExtensionV1 = Readonly<{
  adapterId: string;
  displayName: string;
  version: string;
  capabilities: readonly ComposedExtensionCapabilityV1[];
  permissionSummary: ComposedExtensionPermissionSummaryV1;
  enabled: false;
}>;

export type ComposedRejectedExtensionV1 = Readonly<{
  directoryName: string;
  code: ComposedExtensionRejectionCodeV1;
  field?: string;
}>;

export type ComposedExtensionsDiscoveryV1 = Readonly<{
  apiVersion: 1;
  configured: boolean;
  extensions: readonly ComposedInstalledExtensionV1[];
  rejected: readonly ComposedRejectedExtensionV1[];
}>;

export type ComposedSessionRenewalV1 = Readonly<{
  csrfToken: string;
  expiresAtMs: number;
}>;

export type ComposedReferenceGameBrowserApi = Readonly<{
  bootstrap(bootstrapToken: string): Promise<ComposedReferenceGameBrowserRootV1>;
  readState(): Promise<ComposedReferenceGameBrowserRootV1>;
  renewSession(): Promise<ComposedSessionRenewalV1>;
  /**
   * The Game slice alone, from the game's own route.
   *
   * A Game read is not a Chat read: the aggregate root carries the whole conversation beside the game's
   * few hundred bytes, so a panel polling it once a second re-reads a transcript it does not render -
   * and makes the Host re-project that transcript from its durable store, once per poll, for nothing.
   * This is the same projection, from the same Host seam and the same closed validator, without the
   * Chat half. It is a read, never a session writer: `bootstrap`/`readState` remain the only calls that
   * adopt a CSRF token.
   */
  readGameState(): Promise<GameBrowserStateV1>;
  /** The installed extension manifests under the Host's extension root, discovered read-only. */
  readExtensions(): Promise<ComposedExtensionsDiscoveryV1>;
  /** The player's own Stardew settings: the one settings route group the Game surface owns. */
  readStardewPlayerSettings(): Promise<StardewPlayerSettingsV1>;
  saveStardewPlayerSettings(request: StardewPlayerSettingsRequestV1): Promise<StardewPlayerSettingsV1>;
  readStardewInstallationDiscovery(): Promise<StardewInstallationDiscoveryV1>;
  confirmStardewInstallation(candidateId: string): Promise<StardewInstallationMutationV1>;
  retryStardewInstallationDiscovery(): Promise<StardewInstallationDiscoveryV1>;
  cancelStardewInstallationDiscovery(): Promise<StardewInstallationMutationV1>;
  openStardewInstallationPicker(): Promise<StardewInstallationMutationV1>;
  /**
   * `GET /api/composed-reference-game/v1/events`: the Game surface's own push channel.
   *
   * It is the Game channel, not the Chat one: no frame here carries a Chat selection generation, so switching Chats
   * cannot move this cursor, and the route is admitted on the same session cookie `/game` is. A cursor the Host
   * cannot serve comes back as one `game.stream_resync_required` frame, and the caller's answer to that is the
   * snapshot - which is why `/game` stays the authority and the recovery path.
   */
  openGameEvents(
    options: Readonly<{
      cursor?: string;
      onEvent(event: GameEventV1, lastEventId: string): void;
      onError(error: Event): void;
    }>,
  ): Readonly<{ close(): void }>;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const ownKeys = Object.keys(value);
  return ownKeys.length === keys.length && keys.every((key) => ownKeys.includes(key));
}

function isSafeInteger(value: unknown, minimum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
}

function isOneOf<T extends readonly string[]>(value: unknown, values: T): value is T[number] {
  return typeof value === "string" && values.includes(value as T[number]);
}

function isBoundedString(value: unknown, minimum: number, maximum: number): value is string {
  return typeof value === "string" && value.length >= minimum && value.length <= maximum;
}

function isCanonicalUnpaddedBase64Url(value: string): boolean {
  if (value.length === 0 || value.length % 4 === 1) return false;
  for (const character of value) {
    if (!BASE64URL_ALPHABET.includes(character)) return false;
  }
  const finalIndex = BASE64URL_ALPHABET.indexOf(value[value.length - 1]!);
  return value.length % 4 === 0 || (value.length % 4 === 2 ? finalIndex % 16 === 0 : finalIndex % 4 === 0);
}

function isOpaqueHandle(value: unknown): value is string {
  return typeof value === "string" && OPAQUE_HANDLE_PATTERN.test(value) && isCanonicalUnpaddedBase64Url(value);
}

function isInstallationCandidateId(value: unknown): value is string {
  return typeof value === "string" && OPAQUE_HANDLE_PATTERN.test(value) && isCanonicalUnpaddedBase64Url(value);
}

function isSafeId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function isNullableLabel(value: unknown, maximum: number): value is string | null {
  return value === null || isBoundedString(value, 1, maximum);
}

const SETTINGS_REQUIRED_KEYS = [
  "apiVersion",
  "revision",
  "families",
  "advanceDayMinimumOnlineFarmers",
  "windowMode",
  "appliesToRunningGame",
] as const;
/**
 * The members the contract declares `Type.Optional` for player settings, and the reason the list is separate.
 *
 * A required member missing from the reply is refused, and a member outside required-plus-optional is too. `windowMode`
 * is on the REQUIRED side now: the record always projects a mode, so a reply without one is a record the surface cannot
 * render rather than a player who never chose. This was one `SETTINGS_KEYS` list used with an exact-key check, and
 * `deniedActions` was added to it to stop a reply that CARRIED it being refused; splitting required from optional is what
 * keeps both directions honest.
 */
const SETTINGS_OPTIONAL_KEYS = ["deniedActions"] as const;
const SETTINGS_ALLOWED_KEYS: ReadonlySet<string> = new Set([...SETTINGS_REQUIRED_KEYS, ...SETTINGS_OPTIONAL_KEYS]);

function hasSettingsKeys(value: Record<string, unknown>): boolean {
  const own = Object.keys(value);
  return SETTINGS_REQUIRED_KEYS.every((key) => own.includes(key)) && own.every((key) => SETTINGS_ALLOWED_KEYS.has(key));
}
const SETTINGS_FAMILY_KEYS = ["familyId", "denied"] as const;
const SETTINGS_APPLIES_KEYS = [
  "actionPolicy",
  "advanceDayMinimumOnlineFarmers",
  "windowMode",
  "deniedActions",
] as const;
const DENIED_ACTION_LIMIT = 512;
const DENIED_ACTION_PATTERN = /^[a-z][a-z0-9_]{0,63}$/u;

/** The two behaviours the contract generates; anything else is not a mode this client will carry. */
function isStardewWindowMode(value: unknown): value is StardewPlayerWindowMode {
  return typeof value === "string" && (STARDEW_PLAYER_WINDOW_MODES as readonly string[]).includes(value);
}

/**
 * A per-action denial list is a set of action ids: bounded, duplicate-free, and shaped like an id.
 *
 * Validated here rather than trusted, for the same reason the family list beside it is - a value that reaches the surface must
 * not mean two things depending on which reader looked at it.
 */
function isDeniedActionIds(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > DENIED_ACTION_LIMIT) return false;
  if (!value.every((entry) => typeof entry === "string" && DENIED_ACTION_PATTERN.test(entry))) return false;
  return new Set(value).size === value.length;
}
const SETTINGS_MAX_FAMILIES = 64;
const SETTINGS_SAVE_REQUIRED_KEYS = [
  "apiVersion",
  "expectedRevision",
  "deniedActionFamilies",
  "advanceDayMinimumOnlineFarmers",
] as const;
/**
 * Every key a save may carry, required and optional.
 *
 * The request check is "exactly these keys and no others", so an optional member that is not named here would be refused on the
 * way out - the mirror would be stricter than the contract it mirrors, and a player who picked a window mode could not save.
 */
const SETTINGS_SAVE_KEYS = [
  "apiVersion",
  "expectedRevision",
  "deniedActionFamilies",
  "advanceDayMinimumOnlineFarmers",
  "windowMode",
  "deniedActions",
] as const;

function validateStardewPlayerSettings(value: unknown): StardewPlayerSettingsV1 {
  if (
    !isRecord(value) ||
    !hasSettingsKeys(value) ||
    value.apiVersion !== 1 ||
    !isSafeInteger(value.revision, 0) ||
    !Array.isArray(value.families) ||
    value.families.length > SETTINGS_MAX_FAMILIES ||
    !isSafeInteger(value.advanceDayMinimumOnlineFarmers, 1) ||
    value.advanceDayMinimumOnlineFarmers > 4 ||
    !isStardewWindowMode(value.windowMode) ||
    (value.deniedActions !== undefined && !isDeniedActionIds(value.deniedActions)) ||
    !isRecord(value.appliesToRunningGame) ||
    !hasExactKeys(value.appliesToRunningGame, SETTINGS_APPLIES_KEYS) ||
    value.appliesToRunningGame.actionPolicy !== "within_seconds" ||
    value.appliesToRunningGame.advanceDayMinimumOnlineFarmers !== "next_world_load" ||
    value.appliesToRunningGame.windowMode !== "next_world_load" ||
    value.appliesToRunningGame.deniedActions !== "within_seconds"
  )
    throw new ComposedReferenceGameProtocolError("invalid_stardew_player_settings");
  const families: StardewActionFamilyV1[] = [];
  const seen = new Set<string>();
  for (const family of value.families) {
    if (
      !isRecord(family) ||
      !hasExactKeys(family, SETTINGS_FAMILY_KEYS) ||
      !isSafeId(family.familyId) ||
      seen.has(family.familyId) ||
      typeof family.denied !== "boolean"
    )
      throw new ComposedReferenceGameProtocolError("invalid_stardew_player_settings_family");
    seen.add(family.familyId);
    families.push(Object.freeze({ familyId: family.familyId, denied: family.denied }));
  }
  return Object.freeze({
    apiVersion: 1,
    revision: value.revision,
    families: Object.freeze(families),
    windowMode: value.windowMode as StardewPlayerWindowMode,
    ...(value.deniedActions === undefined
      ? {}
      : { deniedActions: Object.freeze([...(value.deniedActions as readonly string[])]) }),
    advanceDayMinimumOnlineFarmers: value.advanceDayMinimumOnlineFarmers,
    appliesToRunningGame: Object.freeze({
      actionPolicy: "within_seconds" as const,
      advanceDayMinimumOnlineFarmers: "next_world_load" as const,
      windowMode: "next_world_load" as const,
      deniedActions: "within_seconds" as const,
    }),
  });
}

function validateStardewInstallationDiscovery(value: unknown): StardewInstallationDiscoveryV1 {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, INSTALLATION_DISCOVERY_KEYS) ||
    value.apiVersion !== 1 ||
    !Array.isArray(value.candidates) ||
    !Array.isArray(value.diagnostics) ||
    value.diagnostics.length > INSTALLATION_DIAGNOSTICS_MAX
  )
    throw new ComposedReferenceGameProtocolError("invalid_stardew_installation_discovery");
  const candidates: StardewInstallationCandidateV1[] = [];
  for (const candidate of value.candidates) {
    if (
      !isRecord(candidate) ||
      !hasInstallationCandidateKeys(candidate) ||
      !isInstallationCandidateId(candidate.candidateId) ||
      !isBoundedString(candidate.source, 1, 64) ||
      !isBoundedString(candidate.label, 1, 256) ||
      !isNullableLabel(candidate.hint, 256) ||
      ("location" in candidate && !isNullableLabel(candidate.location, 64)) ||
      ("modLoader" in candidate && candidate.modLoader !== "present" && candidate.modLoader !== "missing") ||
      !["candidate", "invalid", "admission_required"].includes(candidate.status as string)
    )
      throw new ComposedReferenceGameProtocolError("invalid_stardew_installation_candidate");
    candidates.push(
      Object.freeze({
        candidateId: candidate.candidateId,
        source: candidate.source,
        label: candidate.label,
        hint: candidate.hint,
        location: (candidate.location as string | null | undefined) ?? null,
        status: candidate.status as StardewInstallationCandidateV1["status"],
        modLoader: (candidate.modLoader as "present" | "missing" | undefined) ?? null,
      }),
    );
  }
  if (!value.diagnostics.every((item) => isBoundedString(item, 1, 128)))
    throw new ComposedReferenceGameProtocolError("invalid_stardew_installation_diagnostics");
  return Object.freeze({
    apiVersion: 1,
    candidates: Object.freeze(candidates),
    diagnostics: Object.freeze(value.diagnostics as string[]),
  });
}
function validateStardewInstallationMutation(value: unknown): StardewInstallationMutationV1 {
  if (
    !isRecord(value) ||
    value.apiVersion !== 1 ||
    !["accepted", "registered", "cancelled", "unavailable", "expired", "refused"].includes(value.status as string)
  )
    throw new ComposedReferenceGameProtocolError("invalid_stardew_installation_mutation");
  const status = value.status as StardewInstallationMutationV1["status"];
  if (status === "refused") {
    if (
      !hasExactKeys(value, ["apiVersion", "status", "reason"]) ||
      !isBoundedString(value.reason, 1, 64) ||
      !/^[a-z][a-z0-9_]{0,63}$/u.test(value.reason)
    )
      throw new ComposedReferenceGameProtocolError("invalid_stardew_installation_mutation");
    return Object.freeze({ apiVersion: 1, status, reason: value.reason as string });
  }
  if (status === "registered") {
    if (
      !(hasExactKeys(value, ["apiVersion", "status"]) || hasExactKeys(value, ["apiVersion", "status", "companionMod"]))
    )
      throw new ComposedReferenceGameProtocolError("invalid_stardew_installation_mutation");
    if (value.companionMod === undefined) return Object.freeze({ apiVersion: 1, status });
    if (!(COMPANION_MOD_OUTCOMES as readonly string[]).includes(value.companionMod as string))
      throw new ComposedReferenceGameProtocolError("invalid_stardew_installation_mutation");
    return Object.freeze({
      apiVersion: 1,
      status,
      companionMod: value.companionMod as StardewInstallationMutationV1["companionMod"],
    });
  }
  if (!hasExactKeys(value, ["apiVersion", "status"]))
    throw new ComposedReferenceGameProtocolError("invalid_stardew_installation_mutation");
  return Object.freeze({ apiVersion: 1, status });
}

function isGameStreamCheckpoint(value: unknown): value is Readonly<{ epoch: string; cursor: string }> {
  return (
    isRecord(value) &&
    hasExactKeys(value, GAME_STREAM_CHECKPOINT_KEYS) &&
    isOpaqueHandle(value.epoch) &&
    isOpaqueHandle(value.cursor)
  );
}

/**
 * One fact group, closed at every object boundary.
 *
 * The members are validated individually rather than as a key set per fact, for the reason the installation candidate
 * above records: a whole-set check is one hand-written combination per combination. The set that IS closed here is
 * the fact's own member list, which comes from the contract's union - a frame may not carry a field its fact does not
 * own, because a client merging it would be writing a word the Host never said.
 */
function validateGameFactPatch(value: unknown): GameFactPatchV1 {
  if (!isRecord(value) || !isOneOf(value.fact, GAME_FACTS) || !isRecord(value.game)) {
    throw new ComposedReferenceGameProtocolError("invalid_game_fact_patch");
  }
  const members = GAME_FACT_KEYS[value.fact];
  if (!hasExactKeys(value.game, members)) throw new ComposedReferenceGameProtocolError("invalid_game_fact_patch");
  const game = value.game;
  const invalid = new ComposedReferenceGameProtocolError("invalid_game_fact_patch");
  switch (value.fact) {
    case "instance": {
      const instance = game.instance;
      if (
        !isRecord(instance) ||
        !isOneOf(instance.status, INSTANCE_STATUSES) ||
        !isNullableLabel(instance.gameTitle, MAX_GAME_LABEL_LENGTH) ||
        !isSafeInteger(instance.generation, 0) ||
        (instance.playerHostExitCode !== undefined &&
          !(isSafeInteger(instance.playerHostExitCode, 0) && instance.playerHostExitCode <= 4_294_967_295)) ||
        !isRecord(game.compatibility) ||
        !hasExactKeys(game.compatibility, GAME_COMPATIBILITY_KEYS) ||
        !isOneOf(game.compatibility.status, COMPATIBILITY_STATUSES) ||
        !isNullableLabel(game.compatibility.message, MAX_GAME_MESSAGE_LENGTH) ||
        !isOneOf(game.latestOutcome, OUTCOMES)
      )
        throw invalid;
      return value as unknown as GameFactPatchV1;
    }
    case "attachment": {
      const attachmentKeys = isRecord(game.attachment) ? Object.keys(game.attachment) : [];
      if (
        !isRecord(game.attachment) ||
        !GAME_ATTACHMENT_REQUIRED_KEYS.every((key) => attachmentKeys.includes(key)) ||
        !attachmentKeys.every((key) => GAME_ATTACHMENT_ALLOWED_KEYS.has(key)) ||
        !isOneOf(game.attachment.status, ATTACHMENT_STATUSES) ||
        !isSafeInteger(game.attachment.generation, 0) ||
        (game.attachment.cabinLabel !== undefined &&
          !isNullableLabel(game.attachment.cabinLabel, MAX_ATTACHMENT_LABEL_LENGTH)) ||
        !isOneOf(game.connectionStatus, CONNECTION_STATUSES) ||
        !isRecord(game.capabilitySummary) ||
        !isCapabilitySummary(game.capabilitySummary)
      )
        throw invalid;
      return value as unknown as GameFactPatchV1;
    }
    case "selectedWorld": {
      if (!isNullableLabel(game.selectedWorld, MAX_GAME_LABEL_LENGTH)) throw invalid;
      return value as unknown as GameFactPatchV1;
    }
    default: {
      return assertNever(value.fact);
    }
  }
}

/**
 * Validates one frame of the Game stream.
 *
 * Nothing is merged from a frame this refuses: a frame that cannot be read is a protocol error, and the surface's
 * answer to it is the same as a resync - one snapshot read, which is the authority.
 */
function validateGameEvent(value: unknown): GameEventV1 {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["apiVersion", "epoch", "sequence", "eventType", "payload"]) ||
    value.apiVersion !== 1 ||
    !isOpaqueHandle(value.epoch) ||
    !isSafeInteger(value.sequence, 1) ||
    !isOneOf(value.eventType, GAME_EVENT_TYPES)
  ) {
    throw new ComposedReferenceGameProtocolError("invalid_game_event");
  }
  if (value.eventType === "game.stream_resync_required") {
    if (
      !isRecord(value.payload) ||
      !hasExactKeys(value.payload, ["reason"]) ||
      !isOneOf(value.payload.reason, GAME_RESYNC_REASONS)
    ) {
      throw new ComposedReferenceGameProtocolError("invalid_game_event");
    }
    return value as unknown as GameEventV1;
  }
  return Object.freeze({
    apiVersion: 1 as const,
    epoch: value.epoch,
    sequence: value.sequence,
    eventType: "game.fact_changed" as const,
    payload: validateGameFactPatch(value.payload),
  });
}

function isGameProjection(value: unknown): value is GameBrowserStateV1 {
  if (!isRecord(value) || !GAME_STATE_KEYS.every((key) => key in value) || value.apiVersion !== 1) return false;
  if (!Object.keys(value).every((key) => GAME_STATE_ALLOWED_KEYS.has(key))) return false;
  if (value.eventStream !== undefined && !isGameStreamCheckpoint(value.eventStream)) return false;
  if (
    !isRecord(value.build) ||
    !hasExactKeys(value.build, GAME_BUILD_KEYS) ||
    value.build.browserContract !== "game_browser_api/v1" ||
    value.build.profileId !== COMPOSED_REFERENCE_GAME_PROFILE_ID_GAME
  ) {
    return false;
  }
  if (
    !isOpaqueHandle(value.csrfToken) ||
    !isRecord(value.browserSession) ||
    !hasExactKeys(value.browserSession, ["expiresAtMs"]) ||
    !isSafeInteger(value.browserSession.expiresAtMs, 0) ||
    !isRecord(value.game) ||
    !hasExactKeys(value.game, GAME_KEYS)
  ) {
    return false;
  }

  const game = value.game;
  if (
    !isRecord(game.prerequisites) ||
    !hasExactKeys(game.prerequisites, GAME_PREREQUISITES_KEYS) ||
    !isOneOf(game.prerequisites.status, PREREQUISITE_STATUSES) ||
    !isNullableLabel(game.prerequisites.detectedGame, MAX_GAME_LABEL_LENGTH)
  ) {
    return false;
  }
  const instanceKeys = isRecord(game.instance) ? Object.keys(game.instance) : [];
  if (
    !isRecord(game.instance) ||
    !GAME_INSTANCE_REQUIRED_KEYS.every((key) => instanceKeys.includes(key)) ||
    !instanceKeys.every((key) => GAME_INSTANCE_ALLOWED_KEYS.has(key)) ||
    !isOneOf(game.instance.status, INSTANCE_STATUSES) ||
    !isNullableLabel(game.instance.gameTitle, MAX_GAME_LABEL_LENGTH) ||
    !isSafeInteger(game.instance.generation, 0) ||
    (game.instance.playerHostExitCode !== undefined &&
      !(isSafeInteger(game.instance.playerHostExitCode, 0) && game.instance.playerHostExitCode <= 4_294_967_295))
  ) {
    return false;
  }
  if (
    !isRecord(game.compatibility) ||
    !hasExactKeys(game.compatibility, GAME_COMPATIBILITY_KEYS) ||
    !isOneOf(game.compatibility.status, COMPATIBILITY_STATUSES) ||
    !isNullableLabel(game.compatibility.message, MAX_GAME_MESSAGE_LENGTH)
  ) {
    return false;
  }
  const attachmentKeys = isRecord(game.attachment) ? Object.keys(game.attachment) : [];
  if (
    !isRecord(game.attachment) ||
    !GAME_ATTACHMENT_REQUIRED_KEYS.every((key) => attachmentKeys.includes(key)) ||
    !attachmentKeys.every((key) => GAME_ATTACHMENT_ALLOWED_KEYS.has(key)) ||
    !isOneOf(game.attachment.status, ATTACHMENT_STATUSES) ||
    !isSafeInteger(game.attachment.generation, 0) ||
    (game.attachment.cabinLabel !== undefined &&
      !isNullableLabel(game.attachment.cabinLabel, MAX_ATTACHMENT_LABEL_LENGTH))
  ) {
    return false;
  }
  if (
    !isOneOf(game.connectionStatus, CONNECTION_STATUSES) ||
    !isOneOf(game.actionAuthority, ACTION_AUTHORITY_STATUSES) ||
    !(game.role === null || game.role === "player" || game.role === "companion") ||
    !isNullableLabel(game.companionName, MAX_GAME_LABEL_LENGTH) ||
    !isNullableLabel(game.selectedWorld, MAX_GAME_LABEL_LENGTH) ||
    !isNullableLabel(game.selectedSave, MAX_GAME_LABEL_LENGTH) ||
    !isRecord(game.capabilitySummary) ||
    !isCapabilitySummary(game.capabilitySummary) ||
    !isOneOf(game.latestOutcome, OUTCOMES)
  ) {
    return false;
  }
  return true;
}

/**
 * Validates the Game slice's own read.
 *
 * The same closed projection the aggregate root's `game` half carries, so the slice cannot come to mean
 * two things depending on which route answered it - and, like the aggregate's `mismatched_composed_session`
 * rule, a reply from a session this client does not hold is never rendered as Game state. The aggregate
 * compares the two halves against each other; a standalone read compares against the one session the
 * client already adopted.
 */
function validateGameState(value: unknown, csrfToken: string | undefined): GameBrowserStateV1 {
  if (!isGameProjection(value)) throw new ComposedReferenceGameProtocolError("invalid_composed_game");
  if (csrfToken !== undefined && value.csrfToken !== csrfToken)
    throw new ComposedReferenceGameProtocolError("mismatched_composed_session");
  return value;
}

/**
 * Validates the composed root and every nested redacted projection it carries.
 * Validation is closed at every object boundary: additive fields are not
 * silently ignored, and a foreign profile is never rendered as Game state. A surface
 * half this Host could not read is absent from the answer it is given and absent from
 * the answer this returns; a half its profile does not mount is `null`.
 */
export function validateComposedReferenceGameRoot(value: unknown): ComposedReferenceGameBrowserRootV1 {
  const chatPresent = isRecord(value) && value.chat !== undefined;
  const gamePresent = isRecord(value) && value.game !== undefined;
  const platformPresent = isRecord(value) && value.platform !== undefined;
  if (
    !isRecord(value) ||
    !ROOT_REQUIRED_KEYS.every((key) => Object.hasOwn(value, key)) ||
    !Object.keys(value).every((key) => ROOT_ALLOWED_KEYS.has(key)) ||
    value.apiVersion !== 1 ||
    !isRecord(value.build) ||
    !hasExactKeys(value.build, ROOT_BUILD_KEYS) ||
    value.build.browserContract !== COMPOSED_REFERENCE_GAME_BROWSER_API_V1 ||
    value.build.profileId !== COMPOSED_REFERENCE_GAME_PROFILE_ID
  ) {
    throw new ComposedReferenceGameProtocolError("invalid_composed_root");
  }

  const platform =
    platformPresent && isComposedPlatform(value.platform as Record<string, unknown>)
      ? (value.platform as ComposedPlatformStateV1)
      : null;
  if (platformPresent && platform === null) throw new ComposedReferenceGameProtocolError("invalid_composed_platform");

  let chat: TavernStateSnapshotV1 | null = null;
  if (chatPresent && value.chat !== null) {
    try {
      chat = validateSnapshot(value.chat);
    } catch {
      throw new ComposedReferenceGameProtocolError("invalid_composed_chat");
    }
    if (chat.build.profileId !== COMPOSED_REFERENCE_GAME_TAVERN_PROFILE_ID) {
      throw new ComposedReferenceGameProtocolError("invalid_composed_chat_profile");
    }
  }
  let game: GameBrowserStateV1 | null = null;
  if (gamePresent && value.game !== null) {
    if (!isGameProjection(value.game)) {
      throw new ComposedReferenceGameProtocolError("invalid_composed_game");
    }
    // One root, one browser session: two members that pair different credentials are a page acting as one session
    // with another's. A half that could not be read is absent from the answer and has nothing to compare with;
    // the platform is the session ITSELF, so it is compared with every member that is here.
    if (
      (chat !== null &&
        (value.game.csrfToken !== chat.csrfToken ||
          value.game.browserSession.expiresAtMs !== chat.browserSession.expiresAtMs)) ||
      (platform !== null &&
        (value.game.csrfToken !== platform.csrfToken ||
          value.game.browserSession.expiresAtMs !== platform.browserSession.expiresAtMs))
    ) {
      throw new ComposedReferenceGameProtocolError("mismatched_composed_session");
    }
    game = value.game;
  }
  if (
    platform !== null &&
    chat !== null &&
    (platform.csrfToken !== chat.csrfToken || platform.browserSession.expiresAtMs !== chat.browserSession.expiresAtMs)
  ) {
    // The half no Game member narrows above: the platform against the Chat half alone.
    throw new ComposedReferenceGameProtocolError("mismatched_composed_session");
  }
  return Object.freeze({
    apiVersion: value.apiVersion,
    build: Object.freeze({
      browserContract: value.build.browserContract,
      profileId: value.build.profileId,
    }),
    // A member that could not be read is answered with no member at all, so the absence this client was handed
    // survives the validation instead of being flattened into `null`: the two are different facts, and a shell
    // that lost the difference here could not tell its surface why it has nothing to draw.
    ...(platformPresent ? { platform: platform as ComposedPlatformStateV1 } : {}),
    ...(chatPresent ? { chat } : {}),
    ...(gamePresent ? { game } : {}),
  });
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new ComposedReferenceGameProtocolError("non_json_response");
  }
}

/**
 * Bounded token shapes for the only two fields a composed refusal may carry.
 * The shell's own vocabulary is closed, but a code this client build does not
 * know is still a *bounded* code and is preserved and shown rather than being
 * turned into an opaque protocol failure - that is the property that makes an
 * unfamiliar refusal diagnosable. Anything that is not a bounded token (raw
 * producer text, a path, a token, a space, a colon) is still refused outright.
 *
 * The cause used to be a coordinator code and nothing else (`^stardew_…`), because the
 * coordinator was the only producer that named one. It is now every producer code the Host
 * reports on a refused read of the composed root: the check that failed
 * (`chat_snapshot_mismatch`), the projection's own code
 * (`composed_reference_game_chat_snapshot_invalid`), the store's admission
 * (`semantic_chat_*`), or that a producer named nothing projectable
 * (`chat_projection_failed`). Those are minted at runtime, so this client cannot enumerate
 * them; what it can hold is the shape every one of them already has - the shape the Host's
 * own `boundedProducerCode` admits.
 */
const PROBLEM_CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const PROBLEM_CAUSE_PATTERN = /^[a-z][a-z0-9_]{0,95}$/;

function problemFromResponse(response: Response, value: unknown): ComposedReferenceGameProblemError {
  if (
    !isRecord(value) ||
    (!hasExactKeys(value, ["code"]) && !hasExactKeys(value, ["code", "cause"])) ||
    typeof value.code !== "string" ||
    !PROBLEM_CODE_PATTERN.test(value.code)
  ) {
    throw new ComposedReferenceGameProtocolError("invalid_problem");
  }
  if (Object.hasOwn(value, "cause")) {
    if (typeof value.cause !== "string" || !PROBLEM_CAUSE_PATTERN.test(value.cause)) {
      throw new ComposedReferenceGameProtocolError("invalid_problem");
    }
    return new ComposedReferenceGameProblemError(value.code, response.status, null, value.cause);
  }
  return new ComposedReferenceGameProblemError(value.code, response.status);
}

async function exchange<T>(
  fetchLike: typeof fetch,
  path: string,
  init: RequestInit,
  decode: (value: unknown) => T,
): Promise<T> {
  let response: Response;
  try {
    response = await fetchLike(path, { ...init, credentials: "same-origin" });
  } catch {
    throw new ComposedReferenceGameProtocolError("network_error");
  }
  const body = await readJson(response);
  if (!response.ok) throw problemFromResponse(response, body);
  if (response.status !== 200) throw new ComposedReferenceGameProtocolError("unexpected_status");
  return decode(body);
}

export function createComposedReferenceGameBrowserApi(
  fetchLike: typeof fetch = fetch,
): ComposedReferenceGameBrowserApi {
  if (typeof fetchLike !== "function") {
    throw new TypeError("createComposedReferenceGameBrowserApi requires a fetch-like function");
  }
  let csrfToken: string | undefined;
  return Object.freeze({
    async bootstrap(bootstrapToken: string): Promise<ComposedReferenceGameBrowserRootV1> {
      if (!isOpaqueHandle(bootstrapToken)) {
        throw new ComposedReferenceGameProtocolError("invalid_bootstrap_token");
      }
      const root = await exchange(
        fetchLike,
        "/api/composed-reference-game/v1/bootstrap",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            apiVersion: COMPOSED_REFERENCE_GAME_BROWSER_API_VERSION,
            bootstrapToken,
          }),
        },
        validateComposedReferenceGameRoot,
      );
      // The composed broker's own session token, for the routes that need one. Both halves publish the same
      // value when both are here (`validateComposedReferenceGameRoot` refuses a pair that disagrees), so a root
      // whose Chat half could not be read still hands this client the session the Game route is bound to.
      csrfToken = root.platform?.csrfToken ?? root.chat?.csrfToken ?? root.game?.csrfToken;
      return root;
    },
    async readState(): Promise<ComposedReferenceGameBrowserRootV1> {
      const root = await exchange(
        fetchLike,
        "/api/composed-reference-game/v1/state",
        { method: "GET" },
        validateComposedReferenceGameRoot,
      );
      csrfToken = root.platform?.csrfToken ?? root.chat?.csrfToken ?? root.game?.csrfToken;
      return root;
    },
    async renewSession(): Promise<ComposedSessionRenewalV1> {
      if (csrfToken === undefined) throw new ComposedReferenceGameProtocolError("missing_composed_session");
      const renewed = await exchange(
        fetchLike,
        "/api/composed-reference-game/v1/session/renew",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify({ apiVersion: COMPOSED_REFERENCE_GAME_BROWSER_API_VERSION }),
        },
        (value) => {
          if (
            !isRecord(value) ||
            !hasExactKeys(value, ["apiVersion", "csrfToken", "browserSession"]) ||
            value.apiVersion !== COMPOSED_REFERENCE_GAME_BROWSER_API_VERSION ||
            !isOpaqueHandle(value.csrfToken) ||
            !isRecord(value.browserSession) ||
            !hasExactKeys(value.browserSession, ["expiresAtMs"]) ||
            !isSafeInteger(value.browserSession.expiresAtMs, 1)
          ) {
            throw new ComposedReferenceGameProtocolError("invalid_session_renewal");
          }
          return Object.freeze({
            csrfToken: value.csrfToken,
            expiresAtMs: value.browserSession.expiresAtMs,
          });
        },
      );
      csrfToken = renewed.csrfToken;
      return renewed;
    },
    async readGameState(): Promise<GameBrowserStateV1> {
      return exchange(fetchLike, "/api/composed-reference-game/v1/game", { method: "GET" }, (value) =>
        validateGameState(value, csrfToken),
      );
    },
    async readExtensions(): Promise<ComposedExtensionsDiscoveryV1> {
      return exchange(fetchLike, EXTENSIONS_PATH, { method: "GET" }, validateExtensionsDiscovery);
    },
    async readStardewPlayerSettings(): Promise<StardewPlayerSettingsV1> {
      return exchange(
        fetchLike,
        "/api/composed-reference-game/v1/game/settings",
        { method: "GET" },
        validateStardewPlayerSettings,
      );
    },
    async saveStardewPlayerSettings(request: StardewPlayerSettingsRequestV1): Promise<StardewPlayerSettingsV1> {
      if (
        request.apiVersion !== 1 ||
        !isSafeInteger(request.expectedRevision, 0) ||
        !Array.isArray(request.deniedActionFamilies) ||
        !request.deniedActionFamilies.every((familyId) => isSafeId(familyId)) ||
        !isSafeInteger(request.advanceDayMinimumOnlineFarmers, 1) ||
        request.advanceDayMinimumOnlineFarmers > 4 ||
        // Required keys present, and nothing outside the declared set: an optional member is admitted but never required, which
        // a length comparison cannot say.
        !SETTINGS_SAVE_REQUIRED_KEYS.every((key) => Object.hasOwn(request, key)) ||
        !Object.keys(request).every((key) => (SETTINGS_SAVE_KEYS as readonly string[]).includes(key)) ||
        (request.windowMode !== undefined && !isStardewWindowMode(request.windowMode)) ||
        (request.deniedActions !== undefined && !isDeniedActionIds(request.deniedActions))
      )
        throw new ComposedReferenceGameProtocolError("invalid_stardew_player_settings_request");
      if (csrfToken === undefined) throw new ComposedReferenceGameProtocolError("missing_composed_session");
      return exchange(
        fetchLike,
        "/api/composed-reference-game/v1/game/settings",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify(request),
        },
        validateStardewPlayerSettings,
      );
    },
    async readStardewInstallationDiscovery(): Promise<StardewInstallationDiscoveryV1> {
      return exchange(
        fetchLike,
        "/api/composed-reference-game/v1/game/installation/discovery",
        { method: "GET" },
        validateStardewInstallationDiscovery,
      );
    },
    async confirmStardewInstallation(candidateId: string): Promise<StardewInstallationMutationV1> {
      if (!isInstallationCandidateId(candidateId))
        throw new ComposedReferenceGameProtocolError("invalid_stardew_installation_candidate_id");
      if (csrfToken === undefined) throw new ComposedReferenceGameProtocolError("missing_composed_session");
      return exchange(
        fetchLike,
        "/api/composed-reference-game/v1/game/installation/discovery/confirm",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify({ apiVersion: 1, candidateId }),
        },
        validateStardewInstallationMutation,
      );
    },
    async retryStardewInstallationDiscovery(): Promise<StardewInstallationDiscoveryV1> {
      if (csrfToken === undefined) throw new ComposedReferenceGameProtocolError("missing_composed_session");
      return exchange(
        fetchLike,
        "/api/composed-reference-game/v1/game/installation/discovery/retry",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify({ apiVersion: 1 }),
        },
        validateStardewInstallationDiscovery,
      );
    },
    async cancelStardewInstallationDiscovery(): Promise<StardewInstallationMutationV1> {
      if (csrfToken === undefined) throw new ComposedReferenceGameProtocolError("missing_composed_session");
      return exchange(
        fetchLike,
        "/api/composed-reference-game/v1/game/installation/discovery/cancel",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify({ apiVersion: 1 }),
        },
        validateStardewInstallationMutation,
      );
    },
    async openStardewInstallationPicker(): Promise<StardewInstallationMutationV1> {
      if (csrfToken === undefined) throw new ComposedReferenceGameProtocolError("missing_composed_session");
      return exchange(
        fetchLike,
        "/api/composed-reference-game/v1/game/installation/discovery/manual-picker",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify({ apiVersion: 1 }),
        },
        validateStardewInstallationMutation,
      );
    },
    openGameEvents(options) {
      if (
        typeof EventSource !== "function" ||
        options === null ||
        typeof options !== "object" ||
        typeof options.onEvent !== "function" ||
        typeof options.onError !== "function"
      )
        throw new ComposedReferenceGameProtocolError("invalid_game_events_request");
      if (options.cursor !== undefined && !isOpaqueHandle(options.cursor))
        throw new ComposedReferenceGameProtocolError("invalid_game_events_cursor");
      const query = options.cursor === undefined ? "" : `?cursor=${encodeURIComponent(options.cursor)}`;
      const source = new EventSource(`${GAME_EVENTS_PATH}${query}`, { withCredentials: true });
      const handle = (raw: Event): void => {
        const message = raw as MessageEvent<string>;
        try {
          const event = validateGameEvent(JSON.parse(message.data) as unknown);
          if (!isOpaqueHandle(message.lastEventId)) throw new ComposedReferenceGameProtocolError("invalid_game_event");
          options.onEvent(event, message.lastEventId);
        } catch {
          options.onError(new Event("protocol_error"));
        }
      };
      for (const eventType of GAME_EVENT_TYPES) source.addEventListener(eventType, handle);
      source.onerror = options.onError;
      return Object.freeze({
        close() {
          for (const eventType of GAME_EVENT_TYPES) source.removeEventListener(eventType, handle);
          source.close();
        },
      });
    },
  });
}
