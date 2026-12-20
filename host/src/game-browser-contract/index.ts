import { type Static, type TSchema, Type } from "typebox";
import { Compile, type Validator } from "typebox/compile";
import { Format } from "typebox/format";
import { STARDEW_PLAYER_WINDOW_MODES, type StardewPlayerWindowMode } from "../stardew-player-window-modes.generated.js";
import { CompanionModOutcome } from "./companion-mod-outcomes.generated.js";

export const GAME_BROWSER_API_V1 = "game_browser_api/v1" as const;
const GAME_BROWSER_API_VERSION = 1 as const;

// ─── Shared primitives (reuse Tavern's base64url format, registered by tavern/browser-contract) ───

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const OPAQUE_HANDLE_PATTERN = "^[A-Za-z0-9_-]{22,128}$";

const isCanonicalUnpaddedBase64Url = (value: string): boolean => {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return false;
  const finalValue = BASE64URL_ALPHABET.indexOf(value.at(-1)!);
  return value.length % 4 === 0 || (value.length % 4 === 2 ? finalValue % 16 === 0 : finalValue % 4 === 0);
};

Format.Set("game-browser-canonical-base64url-v1", isCanonicalUnpaddedBase64Url);

const strictObject = <T extends Record<string, TSchema>>(properties: T) =>
  Type.Object(properties, { additionalProperties: false });
const ApiVersion = Type.Literal(GAME_BROWSER_API_VERSION);
const OpaqueHandle = Type.String({
  minLength: 22,
  maxLength: 128,
  pattern: OPAQUE_HANDLE_PATTERN,
  format: "game-browser-canonical-base64url-v1",
});
const NonNegativeGeneration = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
/** Loose safe identifier for published integration ids and opaque durable session handles (not a proof or canonical handle). */
const SAFE_ID = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_-]{1,128}$" });

// ─── Problem code ───────────────────────────────────────────────────────────

/**
 * The one declaration of the `game_browser_api/v1` problem vocabulary: the union `GameProblemV1Schema.code`
 * validates, and the arms `GAME_BROWSER_PROBLEM_CODES_V1` publishes below.
 *
 * A code is added HERE and nowhere else. The browser's copy cannot import this package and is held to EQUALITY
 * with these arms by `dialogue-web/tests/problem-code-gate.test.mjs` (`problem-code.9` for the names,
 * `problem-code.10` for the player's words), which reads them from this declaration.
 */
const GameProblemCode = Type.Union([
  Type.Literal("unauthorized"),
  Type.Literal("csrf_failed"),
  Type.Literal("invalid_request"),
  Type.Literal("unsupported_api_version"),
  Type.Literal("profile_operation_unavailable"),
  Type.Literal("idempotency_conflict"),
  Type.Literal("idempotency_in_progress"),
  Type.Literal("idempotency_expired"),
  Type.Literal("game_unavailable"),
  Type.Literal("closed"),
  Type.Literal("malformed_request"),
  Type.Literal("not_found"),
  Type.Literal("state_unavailable"),
  Type.Literal("stardew_settings_revision_conflict"),
]);

/**
 * The union's own members, as the runtime list a caller iterates.
 *
 * Derived from `GameProblemCode.anyOf`, never restated: the annotation is the union's own static type, so a member
 * the union does not declare - or an arm that stopped being a literal - is a compile error here, and a code added
 * above appears without a second edit. It was a hand-written `Object.freeze([...])` of the same codes beside the
 * union, which nothing compared to it; the contract's own test then restated sixteen of them a third time.
 */
export const GAME_BROWSER_PROBLEM_CODES_V1: readonly Static<typeof GameProblemCode>[] = Object.freeze(
  GameProblemCode.anyOf.map((arm) => arm.const),
);

// ─── Redacted read projections ──────────────────────────────────────────────

const PrerequisiteStatus = Type.Union([Type.Literal("unknown"), Type.Literal("met"), Type.Literal("failed")]);

/**
 * The Player Host instance slot `game.state.read` publishes.
 *
 * `unread` is the Host's own word for "the read of the player's game produced no fact":
 * the coordinator's Player Host slot answered `unavailable` (the evidence read failed) or
 * `unknown` (a player-external game it could not verify). It is deliberately not `none`,
 * which means "nothing is running yet"; a game the Host has not read has established no
 * instance fact at all. `game-browser/game-browser-state-provider.ts` is its only writer.
 *
 * `crashed` and `stopped` are the two ways a game that ended reads there, and the exit code
 * decides between them: a non-zero code (or a launch that failed with no exit reported at all)
 * is `crashed`, and the OS's normal-termination code `0` is `stopped` - the player ended the
 * game, which is terminal for this attempt but is not a fault to report as one.
 */
const InstanceStatus = Type.Union([
  Type.Literal("none"),
  Type.Literal("launching"),
  Type.Literal("running"),
  Type.Literal("stopped"),
  Type.Literal("crashed"),
  Type.Literal("unread"),
]);

const CompatibilityStatus = Type.Union([
  Type.Literal("unchecked"),
  Type.Literal("compatible"),
  Type.Literal("incompatible"),
  Type.Literal("warning"),
]);

const AttachmentStatus = Type.Union([
  Type.Literal("none"),
  Type.Literal("pending"),
  Type.Literal("attached"),
  Type.Literal("failed"),
]);

const ConnectionStatus = Type.Union([
  Type.Literal("none"),
  Type.Literal("discovering"),
  Type.Literal("launch_pending"),
  Type.Literal("attach_pending"),
  Type.Literal("compatibility_warning"),
  Type.Literal("awaiting_confirmation"),
  Type.Literal("connecting"),
  Type.Literal("connected_idle"),
  Type.Literal("active"),
  Type.Literal("stopping"),
  Type.Literal("reconnecting"),
  Type.Literal("syncing"),
  Type.Literal("stopped"),
  Type.Literal("failed"),
  Type.Literal("disconnected"),
]);

const ActionAuthority = Type.Union([Type.Literal("unavailable"), Type.Literal("active"), Type.Literal("paused")]);

const Role = Type.Union([Type.Literal("player"), Type.Literal("companion"), Type.Null()]);

const Outcome = Type.Union([
  Type.Literal("none"),
  Type.Literal("succeeded"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
]);

const DetectedGameLabel = Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]);
const CompanionName = Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]);
const SafeWorldLabel = Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]);
const SafeSaveLabel = Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]);
const CompatibilityMessage = Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]);
const GameTitleLabel = Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]);

/**
 * The prerequisite projection `game.state.read` publishes.
 *
 * Two facts and no third: whether the bound installation is registered, and which game that is. The
 * Host's readiness view is binary - an `registered`/`absent` installation plus a launch-readiness
 * status - so it has no per-item list to publish. "What am I missing" is answered by the
 * installation-discovery route (`GET .../installation/discovery`), which names the candidate folders
 * it found, whether the chosen one holds a mod loader, and which channel it could not read.
 */
export const GamePrerequisiteStateV1Schema = strictObject({
  status: PrerequisiteStatus,
  detectedGame: DetectedGameLabel,
});

export const GameInstanceV1Schema = strictObject({
  status: InstanceStatus,
  gameTitle: GameTitleLabel,
  /** Redacted launch-ready generation: 0 until the coordinator owns/stages the instance. */
  generation: NonNegativeGeneration,
  /**
   * The native exit code the game process ended with, when the Guardian that owns
   * it reported an exit for this activation.
   *
   * It is optional because it is a fact only one producer has: an older Host that
   * never receives a role exit omits the key, and this field is never defaulted to a
   * number a Host invented. Its absence means "this Host did not observe an exit",
   * not "the game is running" - `status` is the field that answers that question.
   * The whole native uint32 range and nothing else: a value outside it is not
   * something the OS reported.
   */
  playerHostExitCode: Type.Optional(Type.Integer({ minimum: 0, maximum: 4_294_967_295 })),
});

export const GameCompatibilityV1Schema = strictObject({
  status: CompatibilityStatus,
  message: CompatibilityMessage,
});

export const GameAttachmentStateV1Schema = strictObject({
  status: AttachmentStatus,
  generation: NonNegativeGeneration,
  /**
   * The cabin this attachment bound, as the attached world's own document names it - rendered for the surface, never
   * a native identity (the browser contract publishes no raw ids: the cabin list carries `choiceHandle`, not
   * `cabinId`).
   *
   * `null` is the Host saying it knows of no cabin for this attachment; the key absent is a Host that does not publish
   * cabin labels at all. The surface answers both with "her cabin", and it never derives a name of its own, because a
   * name taken from the list of offers on screen would point at a different cabin after the next bind.
   */
  cabinLabel: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()])),
});

/**
 * What the live capability surface published, or why this layer could not read it at all.
 *
 * THREE ZEROS STAY APART. `published` with `count: 0` is a runtime that answered and published no capability - a
 * measurement. `not_measured` is a projection that could not see the surface, and it carries NO count at all: the shape
 * this replaces (`{available: false, count: 0}`) said "nothing is published" whether the runtime had published nothing
 * or the Host had never looked, and the browser rendered both as the same sentence.
 */
export const GameCapabilitySummaryV1Schema = Type.Union([
  strictObject({ status: Type.Literal("published"), count: Type.Integer({ minimum: 0, maximum: 512 }) }),
  strictObject({ status: Type.Literal("not_measured"), reason: Type.String({ minLength: 1, maxLength: 64 }) }),
]);

/**
 * The Game surface's own push checkpoint: which process epoch its stream is in, and where that stream has
 * reached. `cursor` is the opaque encoding of `{epoch, sequence}` (`game-browser/game-event-stream.ts`).
 *
 * It is the Game channel's own epoch and never the Chat channel's: the Game panel's facts must not depend on
 * which Chat is mounted, so nothing here is stamped with a Chat selection generation.
 */
export const GameEventStreamV1Schema = strictObject({ epoch: OpaqueHandle, cursor: OpaqueHandle });

/**
 * The facts that can change without a player acting, one frame's worth at a time.
 *
 * A closed union, one member per fact, and each member names exactly the projection fields that fact owns. The
 * closure is the point: a producer cannot publish `prerequisites` (command-driven), `actionAuthority`
 * (command-driven), or `role`/`companionName`/`selectedSave` (never anything but `null`), because there is no
 * frame shape that carries them. `fact` names the transition seam that published, so a journey can say which
 * one it drove.
 *
 * The members are the `/game` projection's own field schemas, not copies of them: a field that changes shape
 * upstream changes here too, or this file stops compiling.
 */
const GameInstanceFactPatchV1Schema = strictObject({
  fact: Type.Literal("instance"),
  game: strictObject({
    instance: GameInstanceV1Schema,
    compatibility: GameCompatibilityV1Schema,
    latestOutcome: Outcome,
  }),
});

const GameAttachmentFactPatchV1Schema = strictObject({
  fact: Type.Literal("attachment"),
  /** The attached runtime's own catalog count rides the attachment frame: it can only move with it. */
  game: strictObject({
    attachment: GameAttachmentStateV1Schema,
    connectionStatus: ConnectionStatus,
    capabilitySummary: GameCapabilitySummaryV1Schema,
  }),
});

const GameSelectedWorldFactPatchV1Schema = strictObject({
  fact: Type.Literal("selectedWorld"),
  game: strictObject({ selectedWorld: SafeWorldLabel }),
});

export const GameFactPatchV1Schema = Type.Union([
  GameInstanceFactPatchV1Schema,
  GameAttachmentFactPatchV1Schema,
  GameSelectedWorldFactPatchV1Schema,
]);

/**
 * One frame of the Game surface's stream.
 *
 * `game.stream_resync_required` is the one frame that carries no facts: the caller's cursor cannot be served
 * (window, epoch, or shape), so the caller replaces its whole projection from the `/game` snapshot, which stays
 * the authority.
 */
export const GameEventV1Schema = Type.Union([
  strictObject({
    apiVersion: ApiVersion,
    epoch: OpaqueHandle,
    sequence: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    eventType: Type.Literal("game.fact_changed"),
    payload: GameFactPatchV1Schema,
  }),
  strictObject({
    apiVersion: ApiVersion,
    epoch: OpaqueHandle,
    sequence: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    eventType: Type.Literal("game.stream_resync_required"),
    payload: strictObject({
      reason: Type.Union([Type.Literal("gap"), Type.Literal("epoch_changed"), Type.Literal("ambiguous_cursor")]),
    }),
  }),
]);

export const GameBrowserStateV1Schema = strictObject({
  apiVersion: ApiVersion,
  build: strictObject({
    browserContract: Type.Literal(GAME_BROWSER_API_V1),
    profileId: Type.String({ minLength: 1, maxLength: 128 }),
  }),
  csrfToken: OpaqueHandle,
  browserSession: strictObject({ expiresAtMs: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }) }),
  /**
   * Additive optional v1 field, the same shape the Chat snapshot has carried: absent means this Host holds no
   * Game event stream, which is a Host (or a test mount) that only ever answers the snapshot. The client
   * subscribes exactly when the field is present, and retires its cursor whenever the epoch differs.
   */
  eventStream: Type.Optional(GameEventStreamV1Schema),
  game: strictObject({
    prerequisites: GamePrerequisiteStateV1Schema,
    instance: GameInstanceV1Schema,
    compatibility: GameCompatibilityV1Schema,
    attachment: GameAttachmentStateV1Schema,
    connectionStatus: ConnectionStatus,
    /**
     * Coordinator-owned action authority: `unavailable` when no attached runtime
     * stands behind the projection, `paused` during and after a resume until a
     * fresh explicit Game instruction reopens admission, `active` when the
     * attached runtime admits new Game instructions.
     */
    actionAuthority: ActionAuthority,
    role: Role,
    companionName: CompanionName,
    selectedWorld: SafeWorldLabel,
    selectedSave: SafeSaveLabel,
    capabilitySummary: GameCapabilitySummaryV1Schema,
    latestOutcome: Outcome,
  }),
});

// ─── Read commands ──────────────────────────────────────────────────────────

export const GameStateReadCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
});

// Installation discovery is deliberately redacted: paths and executable identity
// never cross the browser boundary.
//
// `location` is the one exception, and it is not a path: the drive and the library
// folder's own name (`D: · SteamLibrary`), which is what tells two installations of
// the same game apart when `label` cannot (every Steam library installs to
// `...\steamapps\common\Stardew Valley`). Optional because reads that predate it are
// still legal v1 replies.
const GameCandidateV1Schema = strictObject({
  candidateId: OpaqueHandle,
  source: Type.String({ minLength: 1, maxLength: 64 }),
  label: Type.String({ minLength: 1, maxLength: 256 }),
  hint: Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]),
  location: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()])),
  status: Type.Union([Type.Literal("candidate"), Type.Literal("invalid"), Type.Literal("admission_required")]),
  /**
   * Whether this folder already holds a mod loader.
   *
   * `present` means the folder can load the companion Mod, so choosing it registers immediately. `missing` means
   * the game is there and the loader is not - the player installs it, then finds again. Optional so a read from a
   * Host that predates the field stays legal.
   */
  modLoader: Type.Optional(Type.Union([Type.Literal("present"), Type.Literal("missing")])),
});
export const GameDiscoveryReadResultV1Schema = strictObject({
  apiVersion: ApiVersion,
  candidates: Type.Array(GameCandidateV1Schema, { maxItems: 64 }),
  diagnostics: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { maxItems: 32 }),
});
export const GameDiscoveryConfirmCommandV1Schema = strictObject({ apiVersion: ApiVersion, candidateId: OpaqueHandle });
export const GameDiscoveryActionCommandV1Schema = strictObject({ apiVersion: ApiVersion });

/**
 * What became of the companion Mod, in the launcher's own vocabulary.
 *
 * The same tokens `CompanionGameModDeploymentOutcome` produces
 * (`stardew-game-install/desktop-entry-mod-deployment.ts`) - one bounded lowercase token per outcome, and the browser
 * mirror (`dialogue-web/src/composed-reference-game-browser-api.ts`, `COMPANION_MOD_OUTCOMES`) validates membership
 * before it renders a sentence. Spelled here because this is the copy that crosses the browser boundary, and the three
 * copies are held to one list by `tools/lib/contract-mirror-keys.test.mjs`: a token added on one side alone makes
 * every registration reply unreadable on the surface, which is indistinguishable from no reply at all.
 */
export type { CompanionModOutcome };

/**
 * Redacted outcomes for installation-discovery mutations.
 *
 * `mod_loader_missing` is the one refusal the player can act on: the chosen folder
 * holds Stardew Valley and no mod loader, so the Companion Mod can never load in
 * it. It is a distinct outcome because the search itself succeeded - reporting it
 * as `unavailable` read to the player as a failed search.
 *
 * `not_stardew_installation` is the other: the chosen folder holds no Stardew Valley
 * executable at all, so registering it can only fail later. It is distinct for the same
 * reason - `unavailable` says nothing about the folder the player just picked.
 *
 * `reparse_point` is the third: the chosen folder's path reaches the game through a
 * shortcut, a junction or a virtual folder, so the installation it names is not the one
 * the player will launch. It is distinct because the fix is one the player performs -
 * pick the game's real installation folder.
 *
 * `expired` is the fourth, and it is the one that says nothing about the folder: the
 * candidate the press named is no longer an offer this Host will take, because a
 * registration already spent it, because a later scan replaced the list it came from, or
 * because the five minutes its scan issued it for ran out. It is distinct because the
 * player's step is a fresh search rather than a different folder - and because reporting
 * it as `unavailable` told a player whose folder was found and registered-fresh that the
 * folder itself could not be used.
 */
export const GameDiscoveryMutationResultV1Schema = Type.Union([
  strictObject({ apiVersion: ApiVersion, status: Type.Literal("accepted") }),
  strictObject({
    apiVersion: ApiVersion,
    status: Type.Literal("registered"),
    /**
     * What happened to the companion Mod in the folder that was just registered.
     *
     * Registering is the first moment the folder provably holds a mod loader, so it is also the first moment our Mod
     * can go where the game will load it - and the last step of registering is that deployment. Reported rather than
     * assumed, so a deployment that refused names its refusal instead of the panel implying the companion is ready
     * while `Mods/GameBuddy` is absent. Optional so a reply from a Host that predates the field stays legal; an absent
     * field is the only reading that means "the Host did not say", and it is never a claim that the Mod is there.
     */
    companionMod: Type.Optional(CompanionModOutcome),
  }),
  strictObject({ apiVersion: ApiVersion, status: Type.Literal("cancelled") }),
  strictObject({ apiVersion: ApiVersion, status: Type.Literal("unavailable") }),
  strictObject({ apiVersion: ApiVersion, status: Type.Literal("expired") }),
  strictObject({ apiVersion: ApiVersion, status: Type.Literal("mod_loader_missing") }),
  strictObject({ apiVersion: ApiVersion, status: Type.Literal("not_stardew_installation") }),
  strictObject({ apiVersion: ApiVersion, status: Type.Literal("reparse_point") }),
]);
export type GameDiscoveryMutationResultV1 = Static<typeof GameDiscoveryMutationResultV1Schema>;

// ─── The player's own Stardew settings ─────────────────────────────────────

/**
 * One action family the player may switch off.
 *
 * The catalogue is the Mod's own: `DeniedActionFamilies` is validated against
 * `FarmhandActionCatalog` and the Mod refuses the WHOLE policy when one entry names
 * a family it does not declare, so this route can only ever offer ids from that
 * catalogue (`host/src/games/stardew/stardew-action-families.ts` derives it from
 * the Mod source, and `stardew-action-families.private.test.ts` holds the two equal).
 *
 * No count of the actions inside a family is published: the only source for one is
 * the Mod's live catalog, which is absent exactly when the player is most likely to
 * be editing settings (no world running), and a number that silently read 0 then
 * would be a lie about the family rather than a fact about the session.
 */
const StardewActionFamilyV1Schema = strictObject({
  familyId: SAFE_ID,
  denied: Type.Boolean(),
});

/**
 * The player-owned Stardew settings projection.
 *
 * `revision` is the durable record's compare-and-swap token: every write sends the
 * revision it read, and a write that arrives after someone else's is refused with
 * `stardew_settings_revision_conflict` rather than overwriting it.
 *
 * `appliesToRunningGame` is the honest per-field answer to "did that just change
 * anything?", and it is the reason the surface can promise anything at all:
 *  - the action policy is pushed to a RUNNING Mod as a `farmhand_action_policy_request`
 *    frame on the authenticated bridge, and the Mod replays its capability as a
 *    `catalog_update`, so a change reaches a running game within a turn of the pipe
 *    rather than on a timer;
 *  - the co-op night floor is read once at embodiment initialisation
 *    (`ConfigureLifecycleMinimumFarmers`), so a change takes effect the next time the
 *    world loads and its own sentence says so.
 */
/**
 * The two window behaviours a player may choose, generated from `contracts/stardew-player-window-modes.v1.json`.
 *
 * The vocabulary is the contract's, not this file's: `background` (hidden, muted, no GPU render) is what a companion
 * window should be unless the player asks to watch it, and `visible` (present, no focus steal) is the debugging choice.
 * The live-run harness vocabulary is a different, wider fact (`contracts/live-run-window-modes.v1.json`) because a
 * harness also needs `foreground` and `minimized`; a PLAYER choice is not the place for those, and the surface, the
 * store and the composer all read this one list.
 *
 * Module-private to the versioned boundary, like `GameCandidateV1Schema`: it is one field's vocabulary inside
 * `StardewPlayerSettingsV1Schema`, not a frame of its own.
 */
export { STARDEW_PLAYER_WINDOW_MODES, type StardewPlayerWindowMode };

const StardewPlayerWindowModeV1Schema = Type.Unsafe<StardewPlayerWindowMode>({
  type: "string",
  enum: [...STARDEW_PLAYER_WINDOW_MODES],
});

export const StardewPlayerSettingsV1Schema = strictObject({
  apiVersion: ApiVersion,
  revision: NonNegativeGeneration,
  families: Type.Array(StardewActionFamilyV1Schema, { maxItems: 64 }),
  advanceDayMinimumOnlineFarmers: Type.Integer({ minimum: 1, maximum: 4 }),
  /**
   * Where the answer really takes effect. `next_world_load` is the co-op floor's own
   * fact, never a hedge: the Mod reads that field once, and a control that said
   * "saved" without saying that would be promising a live change it cannot make.
   */
  /**
   * How the companion's own game window behaves. Always present: a record that never named one projects the product
   * default (`background`), so the surface never has to render a third "no answer" state beside the two it offers.
   */
  windowMode: StardewPlayerWindowModeV1Schema,
  /** Individual action ids withheld on top of the families. Absent means none. */
  deniedActions: Type.Optional(Type.Array(SAFE_ID, { maxItems: 512 })),
  appliesToRunningGame: strictObject({
    actionPolicy: Type.Literal("within_seconds"),
    advanceDayMinimumOnlineFarmers: Type.Literal("next_world_load"),
    /**
     * The Mod reads its config once, at `Entry`, and the composer's `config.json` is what carries this field, so a
     * save reaches a RUNNING world at its next load - not before. It used to say `within_seconds`, which was a promise
     * nothing on either side kept.
     */
    windowMode: Type.Literal("next_world_load"),
    /** Per-action denials ride the same policy document the families do. */
    deniedActions: Type.Literal("within_seconds"),
  }),
});

/**
 * One settings save. It replaces both player-owned values together, because the
 * surface edits them together; every field is required, so no write depends on what
 * a previous write happened to leave behind.
 */
export const StardewPlayerSettingsCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  expectedRevision: NonNegativeGeneration,
  deniedActionFamilies: Type.Array(SAFE_ID, { maxItems: 64 }),
  advanceDayMinimumOnlineFarmers: Type.Integer({ minimum: 1, maximum: 4 }),
  /**
   * Absent leaves whatever the record holds - a client that does not know the field cannot clear it - and naming it sets it.
   * There is no "clear" verb here on purpose: every record already answers with a concrete mode.
   */
  windowMode: Type.Optional(StardewPlayerWindowModeV1Schema),
  deniedActions: Type.Optional(Type.Array(SAFE_ID, { maxItems: 512 })),
});

export const StardewPlayerSettingsReadCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
});

// ─── Problem schema ─────────────────────────────────────────────────────────

export const GameProblemV1Schema = strictObject({
  type: Type.String({ minLength: 1, maxLength: 256 }),
  title: Type.String({ minLength: 1, maxLength: 256 }),
  status: Type.Integer({ minimum: 400, maximum: 599 }),
  code: GameProblemCode,
  requestId: OpaqueHandle,
  retryable: Type.Boolean(),
});

// ─── Profile composition ────────────────────────────────────────────────────

/**
 * The `game_browser_api/v1` operation vocabulary. A member is *produced* when a
 * shipped (non-test) Host source names it - the composed route's mount checks and
 * the Stardew profile's own capability list are those producers - and an entry no
 * shipped source names carries a reservation marker, so a declared operation is
 * never silent about having no route. `contract-producer-gate` enumerates this
 * array, so an operation added here is checked without touching the gate.
 */
export const GAME_BROWSER_OPERATION_IDS_V1 = Object.freeze([
  "game.state.read",
  "game.installation.discovery.read",
  "game.installation.discovery.confirm",
  "game.installation.discovery.retry",
  "game.installation.discovery.cancel",
  "game.installation.discovery.manual_picker",
  /**
   * The player's own mod settings. Declared as the pair it is: one read the settings
   * surface mounts on, and one revision-checked save. Nothing else about the Mod's
   * config is reachable - the fixture fields, the bridge credentials and the
   * operator's provisioning block are not this surface's to show.
   */
  "game.stardew.settings.read",
  "game.stardew.settings.update",
] as const);

/**
 * The `game_browser_api/v1` reservation ledger: every declared operation no shipped
 * source can produce, with the shipped source that serves the shell in its place
 * (`servedBy`), the declared-and-produced member that answers the request instead
 * (`instead`), and why the reservation is deliberate (`reason`).
 *
 * It is exported from the contract rather than kept in the gate because
 * `contract-producer-gate` consumes this ledger: a gate that can be satisfied by
 * editing the gate is the same self-certification the ledger exists to stop. The
 * guarantee it buys is the one the tavern ledger states - a shipped source NAMES the
 * member, which is not proof that a live request is answered end to end.
 */
export type GameBrowserContractReservationV1 = Readonly<{
  readonly kind: "game-operation";
  readonly member: string;
  readonly servedBy: string;
  readonly instead: string;
  readonly reason: string;
}>;

export const GAME_BROWSER_CONTRACT_RESERVATIONS_V1: readonly GameBrowserContractReservationV1[] = Object.freeze([]);

const contractDeclaredOperationIds = new Set<string>(GAME_BROWSER_OPERATION_IDS_V1);
const contractDeclaredNavigationItemIds = new Set<string>(["game"]);

type GameBrowserNavigationItemIdV1 = "game";
type GameReleaseTierV1 = "game_preview";

export type ComposedGameProfile = Readonly<{
  readonly profileId: string;
  readonly releaseTier: GameReleaseTierV1;
  readonly operationIds: readonly GameOperationId[];
  readonly navigationItemIds: readonly GameBrowserNavigationItemIdV1[];
}>;

/**
 * Module-private identity registry: only the frozen capability slice minted and
 * returned by `composeGameProfile` is branded here. A structural clone of a
 * composed profile (including an `Object.freeze` spread copy) is not a composed
 * capability slice and must fail before any durable I/O.
 */
const composedGameProfiles = new WeakSet<object>();

export function composeGameProfile(input: unknown): ComposedGameProfile {
  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Object.prototype
  )
    throw new TypeError("Game profile must be a plain object");
  const value = input as Record<string, unknown>;
  const expectedKeys = ["profileId", "releaseTier", "operationIds", "navigationItemIds"] as const;
  const keys = Reflect.ownKeys(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    keys.length !== expectedKeys.length ||
    !expectedKeys.every((key) => {
      const descriptor = descriptors[key];
      return (
        keys.includes(key) &&
        descriptor !== undefined &&
        descriptor.enumerable === true &&
        descriptor.configurable === true &&
        descriptor.writable === true &&
        "value" in descriptor
      );
    })
  )
    throw new TypeError("Game profile input is not a capability slice");
  if (typeof value.profileId !== "string" || !/^[a-z][a-z0-9._-]{0,127}$/.test(value.profileId))
    throw new TypeError("Game profile id is invalid");
  if (value.releaseTier !== "game_preview") throw new TypeError("Game release tier is invalid");
  if (!Array.isArray(value.operationIds) || value.operationIds.length > 100)
    throw new TypeError("Game operations are invalid");
  if (!Array.isArray(value.navigationItemIds) || value.navigationItemIds.length > 100)
    throw new TypeError("Game navigation items are invalid");
  const seenOperationIds = new Set<string>();
  for (const operationId of value.operationIds) {
    if (typeof operationId !== "string" || !contractDeclaredOperationIds.has(operationId))
      throw new TypeError("Game operation is not declared by the contract");
    if (seenOperationIds.has(operationId)) throw new TypeError("Game operation is duplicated");
    seenOperationIds.add(operationId);
  }
  const seenNavigationItemIds = new Set<string>();
  for (const navigationItemId of value.navigationItemIds) {
    if (typeof navigationItemId !== "string" || !contractDeclaredNavigationItemIds.has(navigationItemId))
      throw new TypeError("Game navigation item is not declared by the contract");
    if (seenNavigationItemIds.has(navigationItemId)) throw new TypeError("Game navigation item is duplicated");
    seenNavigationItemIds.add(navigationItemId);
  }
  const profile = Object.freeze({
    profileId: value.profileId,
    releaseTier: value.releaseTier,
    operationIds: Object.freeze([...value.operationIds] as GameOperationId[]),
    navigationItemIds: Object.freeze([...value.navigationItemIds] as GameBrowserNavigationItemIdV1[]),
  });
  composedGameProfiles.add(profile);
  return profile;
}

/**
 * Identity-brand type guard: true only for the exact frozen object returned by
 * `composeGameProfile` (plus actual operation membership checks that the
 * binding service performs separately). Structural clones are never branded.
 */
export function isComposedGameProfile(value: unknown): value is ComposedGameProfile {
  return typeof value === "object" && value !== null && composedGameProfiles.has(value);
}

// ─── Contract ───────────────────────────────────────────────────────────────

/**
 * The `game_browser_api/v1` aggregate: every frame this version puts on the wire, one entry per schema.
 *
 * THIS OBJECT IS MEMBERSHIP'S ONLY DECLARATION, and the module's export surface is the population it must cover:
 * every schema this module exports is a frame here, and every frame here is a schema this module exports. Both
 * halves are the same rule, and `index.private.test.ts` reads them off the two surfaces - `Object.keys` of this
 * object and the exported values TypeBox brands with `~kind` - so a frame added to one and not the other fails there
 * naming it. Keeping a schema private is therefore a statement, not an omission: it says this shape is a field of
 * some frame rather than a frame (`GameCandidateV1Schema`, `StardewActionFamilyV1Schema`,
 * `StardewPlayerWindowModeV1Schema`). It used to be an omission: the test carried a hand-kept list of these names beside
 * the object, and `GameEventStreamV1Schema`, `GameFactPatchV1Schema` and `GameEventV1Schema` were served here before
 * `50f1a593` named them in that list by hand.
 */
export const GameBrowserContractV1 = Object.freeze({
  id: GAME_BROWSER_API_V1,
  schemas: Object.freeze({
    GameBrowserStateV1Schema,
    GamePrerequisiteStateV1Schema,
    GameInstanceV1Schema,
    GameCompatibilityV1Schema,
    GameAttachmentStateV1Schema,
    GameCapabilitySummaryV1Schema,
    GameEventStreamV1Schema,
    GameFactPatchV1Schema,
    GameEventV1Schema,
    GameStateReadCommandV1Schema,
    GameDiscoveryReadResultV1Schema,
    GameDiscoveryConfirmCommandV1Schema,
    GameDiscoveryActionCommandV1Schema,
    GameDiscoveryMutationResultV1Schema,
    StardewPlayerSettingsV1Schema,
    StardewPlayerSettingsReadCommandV1Schema,
    StardewPlayerSettingsCommandV1Schema,
    GameProblemV1Schema,
  }),
});

export const GameBrowserValidatorsV1: Readonly<Record<keyof typeof GameBrowserContractV1.schemas, Validator>> =
  Object.freeze(
    Object.fromEntries(
      Object.entries(GameBrowserContractV1.schemas).map(([name, schema]) => [name, Compile(schema)]),
    ) as Record<keyof typeof GameBrowserContractV1.schemas, Validator>,
  );

// ─── Types ──────────────────────────────────────────────────────────────────

export type GameOperationId = (typeof GAME_BROWSER_OPERATION_IDS_V1)[number];
export type GameDiscoveryReadResultV1 = Static<typeof GameDiscoveryReadResultV1Schema>;
export type GameDiscoveryConfirmCommandV1 = Static<typeof GameDiscoveryConfirmCommandV1Schema>;
export type GameBrowserStateV1 = Static<typeof GameBrowserStateV1Schema>;
export type GameEventStreamV1 = Static<typeof GameEventStreamV1Schema>;
export type GameFactPatchV1 = Static<typeof GameFactPatchV1Schema>;
export type GameEventV1 = Static<typeof GameEventV1Schema>;
export type StardewPlayerSettingsV1 = Static<typeof StardewPlayerSettingsV1Schema>;
export type StardewPlayerSettingsReadCommandV1 = Static<typeof StardewPlayerSettingsReadCommandV1Schema>;
export type StardewPlayerSettingsCommandV1 = Static<typeof StardewPlayerSettingsCommandV1Schema>;

// ─── Fixtures ───────────────────────────────────────────────────────────────

const fixtureHandle = "QWxhZGRpbjpvcGVuIHNlc2FtZQ";

export const GameBrowserFixtureV1 = Object.freeze({
  state: (): GameBrowserStateV1 =>
    Object.freeze({
      apiVersion: 1 as const,
      build: { browserContract: GAME_BROWSER_API_V1, profileId: "gamebuddy.game.preview" },
      csrfToken: fixtureHandle,
      browserSession: { expiresAtMs: 100_000 },
      game: {
        prerequisites: { status: "met" as const, detectedGame: "Stardew Valley" },
        instance: { status: "none" as const, gameTitle: null, generation: 0 },
        compatibility: { status: "compatible" as const, message: null },
        attachment: { status: "none" as const, generation: 0 },
        connectionStatus: "none" as const,
        actionAuthority: "unavailable" as const,
        role: null,
        companionName: null,
        selectedWorld: null,
        selectedSave: null,
        capabilitySummary: { status: "not_measured" as const, reason: "no_attached_runtime" },
        latestOutcome: "none" as const,
      },
    }),
  connectedState: (): GameBrowserStateV1 =>
    Object.freeze({
      apiVersion: 1 as const,
      build: { browserContract: GAME_BROWSER_API_V1, profileId: "gamebuddy.game.preview" },
      csrfToken: fixtureHandle,
      browserSession: { expiresAtMs: 100_000 },
      game: {
        prerequisites: { status: "met" as const, detectedGame: "Stardew Valley" },
        instance: { status: "running" as const, gameTitle: "Stardew Valley", generation: 3 },
        compatibility: { status: "compatible" as const, message: null },
        attachment: { status: "attached" as const, generation: 3 },
        connectionStatus: "connected_idle" as const,
        actionAuthority: "active" as const,
        role: "player" as const,
        companionName: "Farmhand",
        selectedWorld: "Pelican Town",
        selectedSave: "Spring Year 2",
        capabilitySummary: { status: "published" as const, count: 3 },
        latestOutcome: "succeeded" as const,
      },
    }),
});
