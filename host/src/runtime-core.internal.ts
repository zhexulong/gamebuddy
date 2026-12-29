import { existsSync } from "node:fs";
import { access, mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type AgentSession,
  type CreateAgentSessionOptions,
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  type ActionExecutionCoordinator,
  createActionExecutionCoordinator,
} from "./action-execution-coordinator.internal.js";
import { keepsOwnToolOnPlanSurface } from "./action-policy/plan-surface.js";
import { projectArchiveToolDescription } from "./companion-archive-tool-descriptions.js";
import type { CompanionInterruption } from "./companion-interruption.js";
import { buildChatCompanionSystemPrompt } from "./companion-prompt-assembly.js";
import type { ChatRuntimeBindingExecution } from "./continuity-semantic-chat-runtime/continuity-semantic-chat-runtime-binding.internal.js";
import { prepareExactChatRuntimeConstruction } from "./continuity-semantic-chat-runtime/continuity-semantic-chat-runtime-construction.internal.js";
import type { ProductionChatRuntimePermit } from "./continuity-semantic-store/continuity-semantic-production-store.js";
import { createExpressionTurnGate, type ExpressionTurnGate } from "./expression-turn-gate.js";
import type { GameConnection } from "./game-connection.js";
import {
  assertIntegrationAdapter,
  DEFAULT_INTEGRATION_ACTION_POLICY,
  type GameIntegrationAdapter,
  type IntegrationActionPolicy,
} from "./game-integration-adapter.js";
import { buildGameCompanionSystemPrompt } from "./game-surface-prompt-floor.js";
import { GameplayTaskSubagent } from "./gameplay-task-subagent.js";
import {
  assertProfileMatchesBinding,
  createIdentityProfileBinding,
  DEFAULT_IDENTITY_PROFILE,
  type IdentityProfile,
  type IdentityProfileMetadata,
  identityProfileMetadata,
  readIdentityProfileBinding,
  readOrCreateIdentityProfile,
  writeIdentityProfile,
  writeIdentityProfileBinding,
} from "./identity-profile.js";
import {
  resolveHostMagicContextEmbeddingConfig,
  resolveHostMagicContextModelCacheDir,
  scheduleHostLocalEmbeddingPrewarm,
} from "./magic-context-embedding-config.js";
import { magicContextContentLanguage } from "./magic-context-content-language.js";
import { projectHistorianModel } from "./magic-context-historian-projection.internal.js";
import { protectedToolsForRun } from "./magic-context-protected-tools.js";
import { anchorPiSessionGreeting } from "./pi-session-greeting-anchor.internal.js";
import { alignSessionToTranscriptRows } from "./pi-session-variant-branch.internal.js";
import type { PresentationRuntime } from "./presentation.js";
import type { ActionRegistration, ExecutionReceipt } from "./extensions/stardew/bridge/protocol.js";
import {
  createProviderTurnHeaderScope,
  PROVIDER_TURN_HEADER_EXTENSION_NAME,
  type ProviderTurnHeaderScope,
  providerTurnHeaderExtension,
} from "./provider-turn-header.internal.js";
import { actionRegistryRevision, writeOrVerifyRunManifest } from "./run-manifest.js";
import { RUN_SPAN_NAMES, type RunTrace, tracedStep } from "./run-trace.js";
import {
  type CompanionIdentity,
  type CompanionModelConfig,
  identityKey,
  type RuntimePaths,
  resolveRuntimePaths,
} from "./runtime-identity.js";
import type { CompanionThinkingLevel } from "./model-thinking-levels.generated.js";
import {
  resolveCompanionLocale,
  resolveGamePromptAddition,
  resolveLocalEmbeddingEnabled,
  resolveSamplingTemperature,
} from "./settings/player-preference-store.js";
import { readSessionSharedPremises } from "./shared-premises-source.js";
import type { ReceiptRecoverySupervisor } from "./receipt-recovery/exact-receipt-recovery.js";
import type { ReceiptRecoveryOutcome, ReceiptRecoveryPort } from "./receipt-recovery/exact-receipt-recovery.js";
import type { TavernAuthoredContextCatalog } from "./tavern/catalog-service.js";
import { mergeModelProviderEntry, modelProviderEntry } from "./tavern/pi-provider-store.js";
import { createPresetBindingStore } from "./tavern/preset-binding.js";
import { DEFAULT_COMPANION_PRESET } from "./tavern/default-companion-preset.js";
import {
  formatPresetOverlap,
  type GameSessionPreset,
  presetOverlaps,
  renderPresetMainSegment,
  resolveGameSessionPreset,
} from "./tavern/preset-game-session.js";
import type { MacroContext } from "./tavern/preset-macros.js";
import {
  boundPresetSampling,
  type PresetThreadSources,
  presetRequestMacros,
  presetRequestMarkers,
  publishPresetRequestSegments,
} from "./tavern/preset-request-segments.js";
import {
  type PresetSamplingValues,
  withPlayerSamplingTemperature,
  withPresetSampling,
} from "./tavern/preset-sampling.js";
import { createPresetStore } from "./tavern/preset-store.js";
import { TAVERN_ENVIRONMENT_PROVIDER_ID } from "./tavern/provider-catalog.js";
import { resolveTavernPaths } from "./tavern/tavern-paths.js";
import { assertToolSurface, type DeclaredToolGroup, planToolSurface, type ToolSurfacePlan } from "./tool-surface.js";
import { createWorldBookTools, type WorldBookBinding } from "./worldbook.js";
export { identityKey, resolveRuntimePaths };
export { resolveHostMagicContextEmbeddingConfig };
export type {
  HostMagicContextEmbeddingConfig,
  HostMagicContextLocalEmbeddingModel,
} from "./magic-context-embedding-config.js";
export type { CompanionModelConfig, CompanionThinkingLevel, RuntimePaths };

export const RUNTIME_PACKAGE_VERSIONS = Object.freeze({
  pi: "0.84.4",
  // The artifact identity the Host actually loads: `@cortexkit/pi-magic-context`
  // resolved from `vendor/magic-context/packages/pi-plugin`. Keep this equal to
  // that package's `version`; a run manifest must never record an identity no
  // artifact carries.
  magicContext: "0.49.130-airp.1",
});

/** The selected fork domain; activation gates remain independently fail-closed. */
export const MAGIC_CONTEXT_MEMORY_DOMAIN = "ongoing-interaction" as const;

/**
 * Test-only channel for the fold's window-derived quantities.
 *
 * Magic Context treats these as USER-scope trust keys: a PROJECT file may only RAISE
 * `execute_threshold_tokens`, never lower it. So a harness that wants a real fold inside a CI-sized
 * conversation cannot express it through the project config the Host writes - it needs the
 * user-scope file, which the runtime already owns (`<runtimeCwd>/config/cortexkit/...`).
 *
 * This reads the launcher's request for that, and only for those two internal keys, WITHIN THIS
 * RUNTIME'S OWN ROOT. It is not an operator or browser surface (no Host protocol or management route
 * can select it), and it grants nothing a player could not do by editing that same file in their own
 * runtime root.
 */
type InternalHistorianTestChannel = {
  executeThresholdTokens?: number;
  protectedTokens?: number;
  /**
   * Percent of the model's usable window at which the fold fires. The fold's own trigger is a percentage
   * (65 by default), which is why lowering the token form alone did not make it fire: the token key states a
   * floor, not the trigger. A percentage of 1 makes a real session fold at the scale it actually reaches.
   */
  executeThresholdPercentage?: number;
  /** `off` from the fixture environment: write the protection table with every entry zeroed. */
  protectGameTools?: boolean;
};

function readInternalHistorianTestChannel(): InternalHistorianTestChannel {
  // A fixture-only seam, and it says so on stderr when it is used. Silently honouring an environment
  // variable that changes when a fold happens is how a test-only lever turns into an unexplained behaviour
  // difference in a real run; a value that cannot be parsed is reported rather than dropped.
  const parse = (name: string): number | undefined => {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === "") return undefined;
    const value = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(value) || value <= 0) {
      process.stderr.write(`[historian] ignoring ${name}=${JSON.stringify(raw)}: not a positive integer\n`);
      return undefined;
    }
    return value;
  };
  const executeThresholdTokens = parse("GAMEBUDDY_MAGIC_CONTEXT_TEST_EXECUTE_THRESHOLD_TOKENS");
  const protectedTokens = parse("GAMEBUDDY_MAGIC_CONTEXT_TEST_PROTECTED_TOKENS");
  const executeThresholdPercentage = parse("GAMEBUDDY_MAGIC_CONTEXT_TEST_EXECUTE_THRESHOLD_PERCENTAGE");
  // The paired live measurement needs a control arm, and no product surface switches the policy off. Only the
  // exact word `off` is honoured; anything else is reported rather than guessed at.
  const protectToolsRaw = process.env.GAMEBUDDY_MAGIC_CONTEXT_TEST_PROTECTED_TOOLS;
  let protectGameTools: boolean | undefined;
  if (protectToolsRaw !== undefined && protectToolsRaw.trim() !== "") {
    if (protectToolsRaw.trim() === "off") protectGameTools = false;
    else
      process.stderr.write(
        `[historian] ignoring GAMEBUDDY_MAGIC_CONTEXT_TEST_PROTECTED_TOOLS=${JSON.stringify(protectToolsRaw)}: only "off" is recognised\n`,
      );
  }
  if (
    executeThresholdTokens !== undefined ||
    protectedTokens !== undefined ||
    protectGameTools !== undefined ||
    executeThresholdPercentage !== undefined
  )
    process.stderr.write(
      `[historian] fixture fold channel: execute_threshold_tokens=${executeThresholdTokens ?? "(default)"} protected_tokens=${protectedTokens ?? "(default)"} execute_threshold_percentage=${executeThresholdPercentage ?? "(default)"} protected_tools=${protectGameTools === false ? "off" : "(default)"}\n`,
    );
  // Spread conditionally: this project compiles with `exactOptionalPropertyTypes`, so an explicit
  // `undefined` is not the same as an absent key.
  return {
    ...(executeThresholdTokens === undefined ? {} : { executeThresholdTokens }),
    ...(protectedTokens === undefined ? {} : { protectedTokens }),
    ...(executeThresholdPercentage === undefined ? {} : { executeThresholdPercentage }),
    ...(protectGameTools === undefined ? {} : { protectGameTools }),
  };
}

export const MAGIC_CONTEXT_RECALL_ENABLED = true;

export const MAGIC_CONTEXT_MEMORY_ENABLED = true;
export const MAGIC_CONTEXT_AUTO_PROMOTE_ENABLED = true;
export const MAGIC_CONTEXT_HISTORIAN_ENABLED = true;

/**
 * What one Magic Context scope pins: the store root the extension resolves inside it, and the paths
 * that root is derived from.
 *
 * Published instead of recomputed by each caller, because `dataHome` IS `XDG_DATA_HOME` and `storageDir`
 * IS `MAGIC_CONTEXT_STORAGE_DIR` for exactly as long as the scope holds - a caller deriving its own copy
 * would be keeping a second spelling of a fact this module decides.
 */
export type RuntimeMagicContextRoot = Readonly<{
  runtimeCwd: string;
  dataHome: string;
  storageDir: string;
}>;

/**
 * How a scope announces that a foreground request may take the globals back.
 *
 * `preempt` is how the holder stops the work it is doing, so the request waits for one abort instead of for
 * that work. A scope that omits it - the runtime's own mount - is never preempted: its work is a local load,
 * and there is nothing for a foreground request to wait for.
 */
export type RuntimeMagicContextScope = Readonly<{ preempt?: () => void }>;

/**
 * The one lock over the Magic Context process globals. `withRuntimeMagicContextRoot` is its only acquirer,
 * so a second writer of `MAGIC_CONTEXT_STORAGE_DIR`/cwd/XDG cannot appear beside it without going through
 * that function, and a second lock over the same global cannot be introduced by accident.
 */
let magicContextScopeTail: Promise<void> = Promise.resolve();

/** The scope holding the globals right now, so a foreground request can ask it to yield. */
let magicContextHeldScope: Readonly<{ preempt: () => void }> | undefined;

/**
 * Runs `work` with the process's Magic Context environment pointed at one runtime root, and only then.
 *
 * Magic Context discovers its config and SQLite root through process globals - `XDG_DATA_HOME`,
 * `XDG_CONFIG_HOME` and `MAGIC_CONTEXT_STORAGE_DIR` - and resolves them per call rather than once, so a
 * window that pins them is a window for the whole process. Two owners of this global therefore cannot
 * have it open at the same time: the runtime's own mount and the session-end reflection each pin a
 * runtime root, and an unserialised second writer would migrate its store into the other's reads.
 *
 * The values are a bus, not a setting, and the mutation must not be deleted as legacy. The vendored resolver
 * reads them per call (there is no other input for the store path), and Magic Context's own subagent runner
 * spawns its `pi` children with `{...process.env}` - a child in which the lean `ctx_*` entry calls
 * `openDatabase()` at start and is therefore a store client: its root is decided by the environment it
 * inherits at spawn. Anything spawned inside `work` belongs to this root; nothing on disk records it.
 *
 * THE WORKING DIRECTORY IS NOT ONE OF THEM. It is process state every other party in this process can see - a
 * concurrent turn, a spawned child and any relative path read all answer with whatever the process last stood on -
 * and it is not a value this scope can own. So this function no longer moves it. A holder resolves its own root
 * through the input it is handed: the argument the vendored API accepts (`loadPiConfig({ cwd: root.runtimeCwd })`, as
 * the reflection passes it) or the environment this scope pins. The reflection's window - a spawned provider call
 * bounded at a minute - therefore moves nothing; the mount is the one caller that cannot pass anything, and it pins
 * the directory itself, at that call, for the seconds `loader.reload()` takes.
 *
 * A FOREGROUND request never waits for a background holder's provider call. The one holder that calls a
 * model is the session-end reflection, and it passes `scope.preempt`, so a mount that arrives while it is
 * inside that call takes the globals back after one abort instead of after a whole reflection.
 *
 * The window cannot outlive its holder: the values are restored and the lock released in the same
 * `finally` that ends the callback, so a reader that begins inside the scope resolves this root and a
 * reader that begins before it can never see it.
 */
export async function withRuntimeMagicContextRoot<T>(
  runtimeCwd: string,
  work: (root: RuntimeMagicContextRoot) => Promise<T>,
  scope?: RuntimeMagicContextScope,
): Promise<T> {
  const previous = magicContextScopeTail;
  let release: () => void = () => undefined;
  magicContextScopeTail = new Promise<void>((resolveScope) => {
    release = resolveScope;
  });
  // Asked before waiting, not after: a foreground request must not spend a reflection's wall clock proving the
  // holder will not yield on its own.
  if (scope?.preempt === undefined) magicContextHeldScope?.preempt();
  await previous;
  let preempted = false;
  const holder: Readonly<{ preempt: () => void }> | undefined =
    scope?.preempt === undefined
      ? undefined
      : {
          preempt: () => {
            if (preempted) return;
            preempted = true;
            scope.preempt?.();
          },
        };
  if (holder !== undefined) magicContextHeldScope = holder;
  try {
    const absoluteRuntimeCwd = resolve(runtimeCwd);
    const dataHome = join(absoluteRuntimeCwd, "data");
    const root: RuntimeMagicContextRoot = Object.freeze({
      runtimeCwd: absoluteRuntimeCwd,
      dataHome,
      storageDir: join(dataHome, "cortexkit", "magic-context"),
    });
    const previousDataDir = process.env.XDG_DATA_HOME;
    const previousConfigDir = process.env.XDG_CONFIG_HOME;
    const previousStorageDir = process.env.MAGIC_CONTEXT_STORAGE_DIR;
    const previousModelCacheDir = process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR;
    const modelCacheDir = resolveHostMagicContextModelCacheDir();
    try {
      process.env.XDG_DATA_HOME = root.dataHome;
      // The extension resolves its USER-scope config through XDG_CONFIG_HOME and falls back to
      // `~/.config` (and to a user Pi installation) without it - so an unset variable means this
      // runtime would read a file from the player's home. Point it at the runtime's own config,
      // alongside the data root, so the runtime touches nothing outside its root.
      process.env.XDG_CONFIG_HOME = join(root.runtimeCwd, "config");
      // Magic Context's own documentation gives MAGIC_CONTEXT_STORAGE_DIR precedence over the
      // XDG-derived root, so an inherited value decides this scope's SQLite root *instead of* the root
      // above: the extension then opens a store this runtime does not own. Measured on a live composed
      // turn, that is not merely a misplacement - a store whose migration lane is ahead of this build's
      // schema fence leaves the extension fail-closed, and its guarded context hook aborts the operation
      // (`ctx.abort()`), so the provider request dies in-process with `AbortError: This operation was
      // aborted` and the turn terminalizes `failed` with `runtime_unavailable`. Pin the same runtime-owned
      // root the XDG path derives, so the store is the runtime's whatever the surrounding process carries.
      process.env.MAGIC_CONTEXT_STORAGE_DIR = root.storageDir;
      process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR = modelCacheDir;
      return await work(root);
    } finally {
      if (previousDataDir === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previousDataDir;
      if (previousConfigDir === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousConfigDir;
      if (previousStorageDir === undefined) delete process.env.MAGIC_CONTEXT_STORAGE_DIR;
      else process.env.MAGIC_CONTEXT_STORAGE_DIR = previousStorageDir;
      if (previousModelCacheDir === undefined) delete process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR;
      else process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR = previousModelCacheDir;
    }
  } finally {
    if (magicContextHeldScope === holder) magicContextHeldScope = undefined;
    release();
  }
}

/**
 * Mounts the extension at one runtime root: `loader.reload()` is what makes the extension resolve its store and its
 * config, so it runs inside that root's scope and reads this runtime's own paths whatever the surrounding process
 * carries.
 *
 * THE ONE PLACE THIS PROCESS'S WORKING DIRECTORY MOVES, and the vendor constraint that forces it.
 *
 * `pi-coding-agent` hands an extension factory nothing but its `ExtensionAPI` (`ExtensionFactory = (pi) => …`), which
 * carries no project directory, and the vendored entry reads the process's own there - twice: `const bootProjectDir =
 * process.cwd()` (pi-plugin `src/index.ts:1238`) and `const projectDir = process.cwd()` (`:1418`), which decide the
 * boot config, the boot project registration and the migration scan. That directory IS this runtime's root: the mount
 * writes that runtime's project-tier config at `<root>/.cortexkit/magic-context.jsonc`. So the window is pinned around
 * the mount alone - `loader.reload()` is seconds, not a provider call - and restored in a `finally` on both paths.
 *
 * EXPIRY: this pin dies the moment `ExtensionAPI` carries a project directory (or the entry takes one), and the
 * replacement is to pass it. Until then the exposure is bounded and named rather than spread over every holder: the
 * session-end reflection, which used to hold the same window across an 8 748 ms spawned provider call, passes its root
 * to the API that accepts one (`dreamer.loadPiConfig({ cwd })`) and moves nothing.
 */
export async function reloadMagicContextInRuntimeRoot(
  loader: DefaultResourceLoader,
  runtimeCwd: string,
): Promise<void> {
  await withRuntimeMagicContextRoot(runtimeCwd, async (root) => {
    const previousCwd = process.cwd();
    try {
      process.chdir(root.runtimeCwd);
      await loader.reload();
    } finally {
      process.chdir(previousCwd);
    }
  });
}

/**
 * The base Companion tool is read-only and never creates game authority. Its
 * status is sourced from the mounted integration when one exists.
 */
export function createCompanionStatusTool(integration?: GameConnection) {
  return defineTool({
    name: "companion_status",
    label: "Companion Status",
    description: "Report the local Companion Host and mounted game integration status.",
    parameters: Type.Object({}),
    execute: async () => {
      const details = integration === undefined ? undefined : integration.module.status(integration);
      const fullDetails = {
        host: "ready",
        integrationId: integration?.scope.integrationId ?? null,
        connected: details?.connected ?? false,
        capabilities: details === undefined ? [] : [...details.capabilities],
        snapshotRevision: details?.snapshotRevision ?? null,
        latestReceiptState: details?.latestReceiptState ?? null,
        latestReasonCode: details?.latestReasonCode ?? null,
      } as const;
      return {
        content: [{ type: "text" as const, text: JSON.stringify(fullDetails) }],
        details: fullDetails,
      };
    },
  });
}

/** Backward-compatible offline base tool for callers that do not mount an integration. */
export const companionStatusTool = createCompanionStatusTool();

/**
 * A Host-owned companion identity. `continuityId` is the logical shared
 * experience key; legacy game-only callers may omit it and remain partitioned
 * by their exact save/world pair. A dialogue surface has no live world.
 */
export type { CompanionIdentity } from "./runtime-identity.js";

export type GameCompanionIdentity = CompanionIdentity &
  Readonly<{
    saveId: string;
    worldId: string;
  }>;

/**
 * The player-facing Dialogue Director's zero-configuration model: the
 * environment-provided connection. It stays the runtime's model
 * whenever no player connection is active, which keeps a root without player
 * connections byte-for-byte on the previous behaviour and provider store shape.
 */
export const DEFAULT_COMPANION_MODEL_CONFIG: CompanionModelConfig = Object.freeze({
  provider: TAVERN_ENVIRONMENT_PROVIDER_ID,
  modelId: "deepseek-v4.1-flash",
  thinkingLevel: "high",
});

/**
 * The one boundary where a player-typed thinking level meets the embedded
 * runtime's own vocabulary. The value is deliberately NOT clamped or rewritten
 * here: the runtime resolves it against the selected model and falls back to a
 * level that model advertises (pi-ai `clampThinkingLevel`).
 */
function piThinkingLevel(value: string): NonNullable<CreateAgentSessionOptions["thinkingLevel"]> {
  return value as NonNullable<CreateAgentSessionOptions["thinkingLevel"]>;
}

/**
 * Internal-only test seam for bounded Magic Context gates. It is deliberately
 * absent from every operator config/CLI/browser protocol; Host production uses
 * the fail-closed constants above.
 */
type MagicContextFeatureTestOverride = Readonly<{
  /** Preview-only composition may disable the extension itself, not merely its features. */
  loadExtension?: boolean;
  memoryEnabled?: boolean;
  historianEnabled?: boolean;
  /** Test-only trigger compression; never comes from operator/browser config. */
  historianExecuteThresholdTokens?: number;
  historianExecuteThresholdPercentage?: number;
  /**
   * Test-only protection compression, same seam and same reason. Magic Context also keeps a recent
   * tail out of the fold (`protected_tokens`), and that tail is a fraction of the model's range too -
   * on the product's million-token window it is tens of thousands of tokens. A fixture that compresses
   * only the trigger therefore still folds nothing, because the conversation cannot outgrow the
   * protection. CI's fold fixture needs both, and neither knob has an operator or browser surface.
   */
  historianProtectedTokens?: number;
  /** Explicit embedding opt-in/override for a fixture; undefined reads the Host environment. */
  localEmbedding?: string | null;
}>;

/** Private composition constant; Preview JSON and every external Host protocol are unable to select it. */
const PREVIEW_MAGIC_CONTEXT_DISABLED: MagicContextFeatureTestOverride = Object.freeze({
  loadExtension: false,
  memoryEnabled: false,
  historianEnabled: false,
});

export type RuntimeSession = Readonly<{
  session: AgentSession;
  /** Opaque Pi session identity, minted by the SessionManager. */
  piSessionId: string;
  sessionManager: SessionManager;
  paths: RuntimePaths;
  identityKey: string;
  identityProfile: IdentityProfileMetadata;
  profile: IdentityProfile;
  extensions: readonly string[];
  /**
   * The mounting decision this session was constructed from: the allowlist it handed Pi, and the capability class
   * behind each name. It is the surface's own record of why each tool may be here, so a reader never has to
   * reconstruct the classification from tool names.
   */
  toolSurface: ToolSurfacePlan;
  /**
   * The turn whose provider request is in flight on this exact session.
   *
   * It is held here rather than sent with the prompt because Pi's `PromptOptions` carries no headers and
   * `models.json` headers are fixed per provider entry: an inline extension reads this holder when Pi fires
   * `before_provider_headers`, so the value travels with the session that sends the request.
   */
  providerTurnHeader: ProviderTurnHeaderScope;
  /**
   * The one answer to "may an expression result end THIS turn", written by the companion loop and read by the mounted
   * expression tools (`expression-turn-gate.ts`). It travels with the runtime for the reason `providerTurnHeader` does:
   * the tool closures are built here and the loop is composed on top of them, so the session that mounts both is the only
   * place they can meet.
   */
  expressionTurnGate: ExpressionTurnGate;
  /**
   * Republish the preset segments the NEXT provider request assembles from, for the Chat surface.
   *
   * Absent on every other surface: the Game surface applies its mounted preset file at construction. The Chat runtime
   * reads its durable binding here rather than once at mount because binding a preset must reach the very next turn -
   * a mount-time read would make the panel's binding row a fact about the next restart. It publishes (or withdraws)
   * the rendered buckets and the placement function through the vendored seam's Host registry
   * (`preset-request-segments.ts`), so nothing is cached in this session and the vendor holds no copy to go stale.
   */
  refreshPresetRequestSegments?: () => Promise<void>;
  /** Host-owned surface port; Pi never receives this authority directly. */
  presentation?: PresentationRuntime;
  gameplaySubagent?: GameplayTaskSubagent;
  /** Runtime-local STOP authority; never durable or adapter-owned. */
  interruption?: CompanionInterruption;
  /** This run's span recorder; absent on surfaces that trace nothing. */
  runTrace?: RunTrace;
  /** Requests exact ledger cancellation for a synchronously sealed old epoch. */
  cancelIntegrationEpoch?: (epoch: number, reasonCode: string) => Promise<void>;
  /** Closes runtime action admission and awaits cancellation of every owned request. */
  interruptIntegrationExecutions?: (reasonCode: string) => Promise<void>;
  /** Binds a validated integration receipt to a pre-write correlation, including late receipts after write rejection. */
  bindIntegrationReceipt?: (receipt: ExecutionReceipt) => void;
  /**
   * Explicit relaunch-only recovery: queries a fresh authenticated read-only
   * port and admits receipts into the private coordinator. This is never
   * invoked by a disconnect and never reissues an action request.
   */
  recoverStardewExecutionReceipts?: (
    port: ReceiptRecoveryPort<ExecutionReceipt>,
  ) => Promise<readonly ReceiptRecoveryOutcome[]>;
  /** Removes the one-shot Tavern provider marker binding before Pi disposal. */
  clearTavernNarrativeGateMarker?: () => void;
  /**
   * Refreshes Shared Premises once at a settled `day_started` boundary (Game surface only).
   * Preserves intra-day prefix KV cache byte-for-byte when unset/unsettled/unchanged.
   */
  refreshSharedPremisesAtDayBoundary: (
    input: Readonly<{ currentTotalDays?: number; reflectSettled: boolean }>,
  ) => Promise<
    Readonly<{
      refreshed: boolean;
      reason: "deferred_reflect_unsettled" | "unchanged" | "day_started_updated" | "not_game_surface";
    }>
  >;
  /**
   * Emits a bounded parent-IPC runtime identity only for the process-owned
   * Tavern narrative gate. The session ID remains unavailable to all ordinary
   * browser/Host consumers.
   */
  reportTavernNarrativeGateRuntime?: () => void;
  /**
   * Installs a source-owned one-shot provider-start observer on this exact
   * session through the loaded Magic Context extension entry. Returns the
   * explicit unregister; the caller owns one-shot lifecycle and retains no
   * payload, header, or prompt bytes.
   */
  installTavernProviderStartObserver?: (
    onStart: (
      observation: Readonly<{
        sessionId: string;
        statusClass: "success" | "error";
      }>,
    ) => void,
  ) => () => void;
  /** Removes the source-owned generic operational marker before Pi disposal. */
  clearGameOperationalGateMarker?: () => void;
}>;

/** Stable, non-display-name partition for one logical Companion continuity. */
export function assertFrozenFixedTools(tools: readonly ToolDefinition[]): void {
  if (!(Object.isFrozen(tools) && tools.every((tool) => Object.isFrozen(tool))))
    throw new Error("fixed_runtime_tools_must_be_frozen");
  const names = tools.map((tool) => tool.name);
  if (names.some((name) => typeof name !== "string" || name.length === 0) || new Set(names).size !== names.length)
    throw new Error("fixed_runtime_tool_name_collision");
}

/**
 * One private action-agnostic coordinator backs every action surface: typed
 * Route A tool closures, Route B gameplay subagent dispatches, and Host STOP
 * epoch cancellation. It owns admission minting, request/execution correlation,
 * the deterministic receipt-order audit, exact-once cancel, and wake
 * normalization; it never routes an action and never interprets postconditions.
 */
function createRuntimeDispatchController(
  connection: GameConnection,
  options: import("./action-execution-coordinator.internal.js").ActionExecutionCoordinatorOptions = {},
): ActionExecutionCoordinator {
  return createActionExecutionCoordinator(connection, options);
}

function gateIntegrationTool(tool: ToolDefinition, connection: GameConnection): ToolDefinition {
  return {
    ...tool,
    execute: async (toolCallId, params, signal, onUpdate, ctx) => {
      // Only action tools are executable operations. Their tool surface is
      // mounted only with a live launcher gate, then rechecked at invocation.
      if (connection.module.actionIdForToolName(tool.name) !== null && connection.executionGate?.executable !== true)
        throw new Error("integration_not_ready");
      return tool.execute(toolCallId, params, signal, onUpdate, ctx);
    },
  };
}

/**
 * One span per mounted tool call, attributed by the owner that made the Agent wait. `toolTiming` used to derive the
 * same three owners from the Pi session record; a span carries the category directly.
 */
function tracedTool(tool: ToolDefinition, trace: RunTrace, category: string | undefined): ToolDefinition {
  const attributes = category === undefined ? { tool: tool.name } : { tool: tool.name, category };
  return {
    ...tool,
    execute: async (toolCallId, params, signal, onUpdate, ctx) =>
      await trace.span(tool.name, attributes, () => tool.execute(toolCallId, params, signal, onUpdate, ctx)),
  };
}

/** Game-only marker configuration. It cannot describe or authorize a Chat runtime. */
export type GameOperationalGateConfig = Readonly<{
  nonceSha256: string;
}>;

/** Construction-zone-only Game binding. It is consumed before Pi mounts tools. */
export type GameHostBindingFactory = (
  handle: Readonly<{ interruption: CompanionInterruption }>,
) => PresentationRuntime | undefined;

/** Construction-owned attachment for a bounded Game runtime surface. */
export type ChatRuntimeConstructionProduct = Readonly<{
  runtime: RuntimeSession;
  /**
   * The selection this mount configured Pi with, or `null` when the player has activated no
   * connection. It is the one fact the mounted lease cannot read back off the session itself: Pi
   * answers a model-less session with its own `unknown` placeholder, and reporting that as the
   * player's model would be the same lie in the opposite direction.
   *
   * It is read once per answer rather than captured, because activating a connection replaces it
   * on this same mount.
   */
  appliedModelConfig: () => CompanionModelConfig | null;
  authoredContextCapability: import("@cortexkit/pi-magic-context/tavern").TavernAuthoredContextRuntimeCapability;
  refreshAuthoredContext: (
    currentCapability: import("@cortexkit/pi-magic-context/tavern").TavernAuthoredContextRuntimeCapability,
  ) => Promise<import("@cortexkit/pi-magic-context/tavern").TavernAuthoredContextRuntimeCapability>;
  /** Releases the construction's own store; consumed by the materializer's reverse disposal. */
  closeChatThreadStore: () => void;
  /**
   * Applies the player's current connection selection to this live session in
   * place, resolved through the same construction function a mount uses. It
   * leaves the conversation untouched: only the provider/model the next prompt
   * runs with changes. `null` means the player has no selection yet, so there is
   * nothing to apply; the session keeps whatever it mounted with.
   */
  reloadModelSelection: () => Promise<CompanionModelConfig | null>;
  clearTavernNarrativeGateMarker?: () => void;
}>;

/** Construction-private Chat handoff; publication is owned by this internal layer. */
export async function createChatRuntimeConstructionInternal(
  execution: ChatRuntimeBindingExecution,
  permit: ProductionChatRuntimePermit,
  options: Readonly<{
    tavernNarrativeGateNonceSha256?: string;
    relationshipTone?: string;
    relationshipToneProposal?: string;
  }> = {},
): Promise<ChatRuntimeConstructionProduct> {
  const construction = await prepareExactChatRuntimeConstruction(execution, permit, options);
  // A Chat with no activated connection mounts with no model configured in Pi: passing nothing skips
  // the provider entry and the model selection instead of asking the runtime to build one for a model
  // that does not exist. The Pi session itself is still constructed, which is what keeps acquiring a
  // model later a reload of this mount rather than a remount of it.
  const runtime = await createCompanionRuntime(
    construction.identity,
    construction.runtimeRoot,
    undefined,
    construction.modelConfig ?? undefined,
    undefined,
    construction.presentation,
    false,
    undefined,
    construction.surfaceSessionId,
    undefined,
    "chat",
    undefined,
    construction.tavernNarrativeGateNonceSha256,
    Object.freeze({
      presetThreadSources: construction.presetThreadSources,
      ...(options.relationshipTone === undefined ? {} : { relationshipTone: options.relationshipTone }),
      ...(options.relationshipToneProposal === undefined
        ? {}
        : { relationshipToneProposal: options.relationshipToneProposal }),
    }),
  );
  let appliedModelConfig = construction.modelConfig;
  /**
   * The mounted runtime's own model reload. It reads the selection the player has
   * now, not the one the mount froze, and applies it to the live session; a
   * selection identical to the applied one is left alone so an idle Chat reads
   * two small files per turn instead of rewriting Pi's provider entry.
   *
   * A mount that opened with no model reaches this with a selection for the first
   * time when the player activates a connection, and it takes the same path a
   * changed selection always took: the same live Pi session adopts the new
   * provider/model, so the conversation the player is reading is the one that
   * starts answering.
   */
  const reloadModelSelection = async (): Promise<CompanionModelConfig | null> => {
    const { modelConfig } = await construction.resolveModelSelection();
    if (modelConfig === null || sameModelConfig(appliedModelConfig, modelConfig)) return modelConfig;
    await applyCompanionModelSelection(runtime.session, construction, modelConfig);
    appliedModelConfig = modelConfig;
    // The historian's model lives in Magic Context's config files, not in the session, so pointing the session at the new
    // model is only half the fact: without this the historian folds on the model the player just left.
    await projectHistorianModelForConstruction(construction, modelConfig);
    return modelConfig;
  };
  try {
    const piSessionId = runtime.sessionManager.getSessionId();
    if (typeof piSessionId !== "string" || piSessionId.length === 0) throw new Error("pi_session_binding_unavailable");
    const catalog: TavernAuthoredContextCatalog = await construction.materializeStableContextForPiSession(piSessionId);
    const { publishGameBuddyAuthoredStableCatalog, replaceGameBuddyAuthoredStableCatalog } = await import(
      "@cortexkit/pi-magic-context/tavern"
    );
    const authoredContextCapability = publishGameBuddyAuthoredStableCatalog(catalog.scope, catalog);
    const refreshAuthoredContext = async (
      currentCapability: import("@cortexkit/pi-magic-context/tavern").TavernAuthoredContextRuntimeCapability,
    ) => {
      const freshCatalog = await construction.materializeDesiredStableContextForPiSession(piSessionId);
      return replaceGameBuddyAuthoredStableCatalog(currentCapability, freshCatalog.scope, freshCatalog);
    };
    // The greeting the Chat opened on becomes the conversation's own first assistant message, before
    // any prompt exists, so the model knows what it just said to the player: the player's first reply
    // has no referent otherwise, and as a system-prompt fact the model reads the greeting as setting,
    // echoes it and confuses persons. It is a read-only history anchor (Order 0) - written once, while
    // the session carries no line of the conversation, never rewritten, and never attributable to a
    // turn: an attempt owns exactly the entries that existed before its prompt, and the ledger has no
    // row for this one. `pi-session-greeting-anchor.internal.ts` owns that guard and its proof.
    //
    // Two orderings are deliberate. It is written last in the construction, so a mount that fails
    // before this leaves no session file behind. And its own failure does not fail the mount: the
    // anchor is context, not authority, and the conversation the player already has must still open
    // (the same rule the durable entry binding follows in `recordSettledPromptEntries`).
    if (construction.openingGreeting !== null) {
      try {
        const anchor = anchorPiSessionGreeting(runtime.session, construction.openingGreeting);
        if (anchor.status === "withheld" && anchor.reason === "greeting_superseded")
          process.stderr.write(
            "[greeting] the session's own first line carries words the transcript's opening row no longer holds\n",
          );
      } catch (error) {
        process.stderr.write(
          `[greeting] the session anchor was not written: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
    }
    // The store is the authority for which rows exist; the session is the authority for what the model carries. A mount
    // is the one moment both are known and neither is in flight, so the disagreement is settled here in the direction
    // the ruling gives it: THE TRANSCRIPT OWNS. Whatever the session still carries past the store's last row was
    // removed while nothing was mounted - an offline delete or rewind - and is cut; whatever the session is MISSING is
    // handed to the model, which is the one shape a fork's own fresh surface session has; and a session whose shared
    // rows DISAGREE with the store's (an edit made while nothing was mounted) is rebuilt from the transcript's words
    // at that row, because leaving it would show the player one conversation and give the model another.
    const alignment = alignSessionToTranscriptRows(runtime.session, construction.transcriptRows);
    if (alignment.status === "refused")
      process.stderr.write(`[mount] a transcript row could not be carried: ${alignment.reason}\n`);
    else if (alignment.status === "rebuilt")
      process.stderr.write(
        `[mount] rebuilt the session from the transcript at the row the two disagreed on: dropped ${alignment.dropped} row(s), appended ${alignment.appended}\n`,
      );
    else if (alignment.dropped > 0)
      process.stderr.write(`[mount] aligned the session to the transcript: dropped ${alignment.dropped} row(s)\n`);
    else if (alignment.appended > 0)
      process.stderr.write(`[mount] the session was given the rows it was missing: ${alignment.appended} row(s)\n`);
    return Object.freeze({
      runtime,
      appliedModelConfig: () => appliedModelConfig,
      authoredContextCapability,
      refreshAuthoredContext,
      closeChatThreadStore: construction.closeChatThreadStore,
      reloadModelSelection,
      ...(runtime.clearTavernNarrativeGateMarker === undefined
        ? {}
        : { clearTavernNarrativeGateMarker: runtime.clearTavernNarrativeGateMarker }),
    });
  } catch (error) {
    // The construction's store must not outlive a failed runtime mount; the
    // materializer only reverse-disposes a product it actually received.
    try {
      construction.closeChatThreadStore();
    } finally {
      try {
        runtime.clearTavernNarrativeGateMarker?.();
      } finally {
        runtime.session.dispose();
      }
    }
    throw error;
  }
}

export type GameCompanionRuntimeAttachment = Readonly<{
  /** Production-only durable Stardew recovery composition, supplied by the materializer. */
  recoveryJournal?: import("./extensions/stardew/stardew-logical-action-recovery-journal.js").StardewLogicalActionRecoveryJournal;
  recoveryBinding?: Readonly<{
    scope: Readonly<Record<string, unknown>>;
    bindingIdentity: Readonly<Record<string, unknown>>;
  }>;
  recoveryPort?: ReceiptRecoveryPort<ExecutionReceipt>;
  modelConfig?: CompanionModelConfig;
  gameplaySubagentEnabled: boolean;
  hostBindingFactory: GameHostBindingFactory;
  /** Formal Preview-only composition mode; it has no JSON/operator/CLI representation. */
  disableMagicContextMemory?: true;
}>;

/** Construction-scoped facts only the Chat surface's construction holds. */
export type ChatSurfaceConstructionFacts = Readonly<{
  /** The chat thread's bound persona and scenario: the two values `presetRequestMacros` cannot read here. */
  presetThreadSources: PresetThreadSources;
  /**
   * The session's frozen relationship tone (`relationship-tone.ts`), read once at mount by
   * `relationship-tone-source.ts`.
   *
   * <p>
   * It lives in this bag rather than as another scalar because it is a Chat-surface fact the runtime core cannot read
   * itself: the row is a managed Memory record, and the read needs the runtime root and the identity profile this core
   * receives only as an already-parsed profile.
   * </p>
   */
  relationshipTone?: string;
  /**
   * Something recent she may make a new manner out of (`relationship-tone-proposal.ts`), read from the SAME rows as the
   * tone so the two cannot describe different moments.
   */
  relationshipToneProposal?: string;
}>;

/**
 * Generic Companion runtime construction. This Chat-callable path intentionally
 * has no Game Operational Gate marker parameter.
 *
 * `chatSurface` is the Chat surface's construction facts and is absent on every other surface.
 *
 * SCOPE: Chat surface only. It is not a bag for another surface's facts and not a place to put a value this module
 * could read itself - it exists because `presetRequestMacros` renders the chat THREAD's bound persona and scenario, and
 * the thread lives in `continuity-semantic-chat-runtime`, which this module cannot see.
 *
 * CONSOLIDATION TRIGGER: if a second Chat-only member is needed, consolidate this function's Chat-only parameters
 * (`tavernNarrativeGateNonceSha256` beside this one) into this object then, and delete the scalars. Otherwise this
 * object is how a 17-scalar signature becomes 18 scalars plus a bag.
 */
export async function createCompanionRuntime(
  identity: CompanionIdentity,
  root?: string,
  integration?: GameConnection,
  modelConfig?: CompanionModelConfig,
  actionPolicy?: IntegrationActionPolicy,
  presentation?: PresentationRuntime,
  gameplaySubagentEnabled = false,
  initialProfile?: IdentityProfile,
  surfaceSessionId?: string,
  worldBook?: WorldBookBinding,
  surface?: "chat" | "game",
  internalMagicContextFeatureTestOverride?: MagicContextFeatureTestOverride,

  tavernNarrativeGateNonceSha256?: string,
  chatSurface?: ChatSurfaceConstructionFacts,
): Promise<RuntimeSession> {
  return await createRuntimeWithFixedToolsCore(
    identity,
    root,
    integration,
    modelConfig,
    actionPolicy,
    presentation,
    gameplaySubagentEnabled,
    initialProfile,
    surfaceSessionId,
    worldBook,
    surface,
    internalMagicContextFeatureTestOverride,

    tavernNarrativeGateNonceSha256,
    undefined,
    undefined,
    {},
    Object.freeze([]),
    undefined,
    false,
    chatSurface,
  );
}

/**
 * The sole marker-capable runtime construction path. It fixes the surface to
 * Game both in its TypeScript API and in the private runtime configuration.
 */
export async function createGameCompanionRuntime(
  identity: GameCompanionIdentity,
  root: string,
  integration: GameConnection,
  gameSessionId: string,
  gameOperationalGate: GameOperationalGateConfig | undefined,
  gameHostBindingFactory?: GameHostBindingFactory,
  attachment?: GameCompanionRuntimeAttachment,
): Promise<RuntimeSession> {
  if (attachment !== undefined && gameHostBindingFactory !== undefined)
    throw new Error("duplicate_game_host_binding_factory");
  return await createRuntimeWithFixedToolsCore(
    identity,
    root,
    integration,
    attachment?.modelConfig,
    undefined,
    undefined,
    attachment?.gameplaySubagentEnabled ?? false,
    undefined,
    gameSessionId,
    undefined,
    "game",
    attachment?.disableMagicContextMemory === true ? PREVIEW_MAGIC_CONTEXT_DISABLED : undefined,
    undefined,
    gameOperationalGate,
    attachment?.hostBindingFactory ?? gameHostBindingFactory,
    attachment?.recoveryJournal === undefined
      ? {}
      : Object.freeze({
          recoveryJournal: attachment.recoveryJournal,
          ...(attachment.recoveryBinding === undefined ? {} : { recoveryBinding: attachment.recoveryBinding }),
        }),
    Object.freeze([]),
  );
}

/**
 * The Game system prompt with the generation preset's `main` entry prepended at position 0, and the overlap report the
 * pair earns.
 *
 * Two properties this function exists to keep:
 *
 *  - a runtime cwd with no preset (every player root, and Chat) gets the prompt BYTE FOR BYTE. The preset is mounted by
 *    provisioning; a root that has none is not a degraded root and must not be assembled differently.
 *  - an overlap with the floor is REPORTED and both texts are kept. Dropping either would be this function deciding
 *    which sentence wins, and the ruling is "apply the preset", not "apply it where convenient".
 */
function withPresetMain(floor: string, preset: GameSessionPreset | null): string {
  if (preset === null) return floor;
  for (const overlap of presetOverlaps({ preset, floor })) process.stderr.write(`${formatPresetOverlap(overlap)}\n`);
  const segment = renderPresetMainSegment(preset.main);
  return segment.length === 0 ? floor : `${segment}\n\n${floor}`;
}

/**
 * One recall decision, as the vendored extension reports it back to this Host.
 *
 * `skipReason` is the gate that stopped a recall: the extension emits the same
 * observation when it decides there is nothing to inject (`fragments: 0`,
 * `memoryIds: []`, `chars: 0`) so a trace can say WHY a scene produced no recall
 * instead of reading silence as "no habit exists". It is absent on a hit.
 */
export type MemoryRecallTraceObservation = Readonly<{
  sessionId: string;
  messageId: string;
  mode: "ongoing_fts5" | "unified_hint" | "scene_cues" | "reunion_greeting";
  skipReason?: string;
  memoryIds: readonly number[];
  categories: readonly string[];
  fragments: number;
  chars: number;
  entries: readonly Readonly<{ id: number; category: string; preview: string }>[];
}>;

/**
 * THE ONE PROJECTION of a recall observation onto span attributes.
 *
 * An absent `skipReason` must be an absent ATTRIBUTE, never a value. The trace stores the frozen record it
 * was handed and exports it into the JSON trace, so the two ways to get this wrong are both silent:
 * forwarding the field unconditionally does not type-check (`RunTraceAttributes` has no `undefined` member),
 * and coercing it (`?? ""`) stores an attribute that reads back as "a gate fired with no reason". Same rule
 * as `entriesJson`, which is also omitted rather than emptied.
 */
export function memoryRecallSpanAttributes(
  observation: MemoryRecallTraceObservation,
  surface: "chat" | "game",
): Record<string, string | number> {
  return {
    surface,
    mode: observation.mode,
    messageId: observation.messageId,
    fragments: observation.fragments,
    memoryIds: observation.memoryIds.join(","),
    categories: observation.categories.join(","),
    chars: observation.chars,
    entriesJson: JSON.stringify(observation.entries).slice(0, 500),
    ...(observation.skipReason === undefined ? {} : { skipReason: observation.skipReason }),
  };
}

function installMemoryRecallObserverForTrace(
  bridge: Readonly<{
    registerMemoryRecallObserver?: (
      sessionId: string,
      onRecall: (observation: MemoryRecallTraceObservation) => void,
    ) => () => void;
  }>,
  piSessionId: string,
  runtimeSurface: "chat" | "game",
  runTrace: RunTrace | undefined,
  session: RuntimeSessionResource,
): void {
  if (runTrace === undefined || typeof bridge.registerMemoryRecallObserver !== "function") return;
  const unregister = bridge.registerMemoryRecallObserver(piSessionId, (observation) => {
    runTrace.begin(RUN_SPAN_NAMES.memoryRecall, memoryRecallSpanAttributes(observation, runtimeSurface)).end();
  });
  const originalDispose = session.dispose.bind(session);
  session.dispose = () => {
    unregister();
    originalDispose();
  };
}

/**
 * Reads the continuity's pinned relationship tone (and proposal) ONCE at Game mount.
 * Returns `null` on Chat or when the continuity has no bound id.
 */
async function readGameRelationshipTone(
  runtimeSurface: "chat" | "game",
  continuityId: string | undefined,
  runtimeCwd: string,
  identityProfilePath: string,
  saveId?: string,
  currentTotalDays?: number,
): Promise<Readonly<{ tone: string | null; proposal: string | null }> | null> {
  if (runtimeSurface !== "game" || continuityId === undefined) return null;
  return await readSessionSharedPremises({
    runtimeRoot: runtimeCwd,
    continuityId,
    identityProfilePath,
    ...(saveId === undefined ? {} : { saveId }),
    ...(currentTotalDays === undefined ? {} : { currentTotalDays }),
  });
}

function makeSharedPremisesRefreshExtension(promptState: { current: string }) {
  return (pi: import("@earendil-works/pi-coding-agent").ExtensionAPI): void => {
    pi.on("before_agent_start", (event) => {
      if (event.systemPromptOptions.customPrompt !== promptState.current) {
        event.systemPromptOptions.customPrompt = promptState.current;
      }
    });
  };
}

function buildSharedPremisesRefresher(
  input: Readonly<{
    runtimeSurface: "chat" | "game";
    continuityId: string | undefined;
    runtimeCwd: string;
    identityProfilePath: string;
    saveId: string | undefined;
    session: unknown;
    initialTone: Readonly<{ tone: string | null; proposal: string | null }> | null;
    buildPrompt: (tone: Readonly<{ tone: string | null; proposal: string | null }> | null) => string;
    promptState: { current: string };
  }>,
) {
  let mountedPremisesKey = JSON.stringify(input.initialTone ?? null);
  return async (
    args: Readonly<{ currentTotalDays?: number; reflectSettled: boolean }>,
  ): Promise<
    Readonly<{
      refreshed: boolean;
      reason: "deferred_reflect_unsettled" | "unchanged" | "day_started_updated" | "not_game_surface";
    }>
  > => {
    if (input.runtimeSurface !== "game") return Object.freeze({ refreshed: false, reason: "not_game_surface" });
    if (!args.reflectSettled) return Object.freeze({ refreshed: false, reason: "deferred_reflect_unsettled" });
    const nextTone = await readGameRelationshipTone(
      input.runtimeSurface,
      input.continuityId,
      input.runtimeCwd,
      input.identityProfilePath,
      input.saveId,
      args.currentTotalDays,
    );
    const nextKey = JSON.stringify(nextTone ?? null);
    if (nextKey === mountedPremisesKey) return Object.freeze({ refreshed: false, reason: "unchanged" });
    mountedPremisesKey = nextKey;
    const nextPrompt = input.buildPrompt(nextTone);
    input.promptState.current = nextPrompt;
    syncSessionCustomPromptOptions(input.session, nextPrompt);
    return Object.freeze({ refreshed: true, reason: "day_started_updated" });
  };
}

function syncSessionCustomPromptOptions(session: unknown, nextPrompt: string): void {
  const promptHost = session as {
    _baseSystemPromptOptions?: { customPrompt?: string };
    _runSystemPromptOptions?: { customPrompt?: string };
  };
  if (promptHost._baseSystemPromptOptions !== undefined) {
    promptHost._baseSystemPromptOptions = { ...promptHost._baseSystemPromptOptions, customPrompt: nextPrompt };
  }
  if (promptHost._runSystemPromptOptions !== undefined) {
    promptHost._runSystemPromptOptions = { ...promptHost._runSystemPromptOptions, customPrompt: nextPrompt };
  }
}

function assembleSurfaceCompanionSystemPrompt(
  input: Readonly<{
    runtimeSurface: "chat" | "game";
    profile: IdentityProfile;
    locale: string;
    omitPresetMarkerFields: boolean;
    chatSurface: ChatSurfaceConstructionFacts | undefined;
    gamePromptAddition: import("./settings/player-preference-store.js").GamePromptAddition | undefined;
    gameRelationshipTone: Readonly<{ tone: string | null; proposal: string | null }> | null;
    gameSessionPreset: GameSessionPreset | null;
  }>,
): string {
  if (input.runtimeSurface === "chat") {
    return buildChatCompanionSystemPrompt(input.profile, input.locale, {
      omitPresetMarkerFields: input.omitPresetMarkerFields,
      ...(input.chatSurface?.relationshipTone === undefined
        ? {}
        : { relationshipTone: input.chatSurface.relationshipTone }),
      ...(input.chatSurface?.relationshipToneProposal === undefined
        ? {}
        : { relationshipToneProposal: input.chatSurface.relationshipToneProposal }),
    });
  }
  return withPresetMain(
    buildGameCompanionSystemPrompt(
      input.profile,
      input.locale,
      input.gamePromptAddition,
      // THE SAME TWO VALUES THE CHAT BRANCH PASSES, for the same reason: her manner belongs to the continuity,
      // and the surface she speaks on is not what decides whether she has one.
      input.gameRelationshipTone?.tone ?? undefined,
      input.gameRelationshipTone?.proposal ?? undefined,
    ),
    input.gameSessionPreset,
  );
}

function installOptInLocalEmbeddingPrewarm(
  session: { dispose: () => void },
  loadMagicContextExtension: boolean,
  magicContextEmbedding: ReturnType<typeof resolveHostMagicContextEmbeddingConfig>,
  runtimeCwd: string,
): void {
  if (!loadMagicContextExtension || magicContextEmbedding.provider !== "local") return;
  const sessionPrompt = (session as { prompt?: (text: string) => Promise<void> }).prompt;
  if (typeof sessionPrompt !== "function") return;
  const controller = new AbortController();
  const prewarm = scheduleHostLocalEmbeddingPrewarm({
    embeddingConfig: magicContextEmbedding,
    runtimeCwd,
    controller,
    run: async (signal) => {
      if (signal.aborted) return;
      await withRuntimeMagicContextRoot(
        runtimeCwd,
        async () => {
          if (signal.aborted) return;
          await sessionPrompt.call(session, "/ctx-embed start");
        },
        {
          preempt: () => {
            controller.abort();
            void sessionPrompt.call(session, "/ctx-embed pause").catch(() => {});
          },
        },
      );
    },
    observe: (observation) => {
      process.stderr.write(`[local-embedding] prewarm ${JSON.stringify(observation)}\n`);
    },
  });
  if (prewarm === null) return;
  const originalDispose = session.dispose.bind(session);
  (session as { dispose: () => void }).dispose = () => {
    prewarm.cancel();
    originalDispose();
  };
}

async function resolveRuntimeSurfacePresets(input: {
  runtimeSurface: "chat" | "game";
  identity: CompanionIdentity;
  paths: ReturnType<typeof resolveRuntimePaths>;
  profile: IdentityProfile;
  locale: Awaited<ReturnType<typeof resolveCompanionLocale>>;
}) {
  const tavernPaths =
    input.identity.continuityId !== undefined ? resolveTavernPaths(input.paths, input.identity) : null;
  if (input.runtimeSurface === "chat" && tavernPaths === null) {
    resolveTavernPaths(input.paths, input.identity);
  }
  const gameSessionPreset =
    input.runtimeSurface === "game"
      ? await resolveGameSessionPreset({
          runtimeRoot: input.paths.root,
          runtimeCwd: input.paths.runtimeCwd,
          ...(tavernPaths === null ? {} : { playerRoot: tavernPaths.playerRoot }),
          profile: input.profile,
          locale: input.locale,
          fallbackDocument: DEFAULT_COMPANION_PRESET.generationPreset,
        })
      : null;
  const chatPreset =
    input.runtimeSurface !== "chat" || tavernPaths === null
      ? null
      : (() => {
          const presets = createPresetStore({ runtimeRoot: input.paths.root, playerRoot: tavernPaths.playerRoot });
          const binding = createPresetBindingStore(
            { runtimeRoot: input.paths.root, playerRoot: tavernPaths.playerRoot },
            presets,
          );
          return Object.freeze({ presets, binding, projectDir: input.paths.runtimeCwd });
        })();
  return { gameSessionPreset, chatPreset };
}

/**
 * Create a Pi SDK session without coding-agent discovery. Only the installed,
 * pinned Magic Context extension can load; built-ins, project/user extensions,
 * skills, templates, context files, and coding prompts are excluded.
 */
export async function createRuntimeWithFixedToolsCore(
  identity: CompanionIdentity,
  root?: string,
  integration?: GameConnection,
  modelConfig?: CompanionModelConfig,
  actionPolicy?: IntegrationActionPolicy,
  presentation?: PresentationRuntime,
  gameplaySubagentEnabled = false,
  initialProfile?: IdentityProfile,
  surfaceSessionId?: string,
  worldBook?: WorldBookBinding,
  surface?: "chat" | "game",
  internalMagicContextFeatureTestOverride?: MagicContextFeatureTestOverride,

  tavernNarrativeGateNonceSha256?: string,
  gameOperationalGate?: GameOperationalGateConfig,
  gameHostBindingFactory?: GameHostBindingFactory,
  actionExecutionOptions: import("./action-execution-coordinator.internal.js").ActionExecutionCoordinatorOptions = {},
  fixedTools: readonly ToolDefinition[] = Object.freeze([]),
  /** Construction-private resolved policy supplied only by the fixed-tool composer. */
  resolvedPolicy?: IntegrationActionPolicy,
  /**
   * Declared by the composition that mounts this surface's action vocabulary. The composed Game surface carries the
   * plan builder (`stardew_plan_work`), which exposes the same published action vocabulary the adapter's per-action
   * tools do, so it is the only action surface on that runtime.
   */
  planActionSurface = false,
  /** Chat-surface construction facts; see `createCompanionRuntime` for the scope and the consolidation trigger. */
  chatSurface?: ChatSurfaceConstructionFacts,
): Promise<RuntimeSession> {
  // A surface session ID identifies a persistent session; it must never be
  // used to infer the product surface because both Chat and Game have them.
  const runtimeSurface = surface ?? presentation?.surface ?? "game";
  // Hoisted because the mount's own assembly - the system prompt, the tool descriptions, the Magic Context bootstrap -
  // is time that used to land in no span at all: a run's first 34 s had a trace whose earliest event was the first
  // model call (2026-11-15, round62).
  const runTrace = actionExecutionOptions.trace;
  if (tavernNarrativeGateNonceSha256 !== undefined && !/^[a-f0-9]{64}$/.test(tavernNarrativeGateNonceSha256)) {
    throw new Error("invalid_tavern_marker_config");
  }
  if (gameOperationalGate !== undefined && runtimeSurface !== "game") {
    throw new Error("game_operational_marker_requires_game_surface");
  }
  if (gameOperationalGate !== undefined && !/^[a-f0-9]{64}$/.test(gameOperationalGate.nonceSha256)) {
    throw new Error("invalid_game_operational_marker_config");
  }
  const loadMagicContextExtension = internalMagicContextFeatureTestOverride?.loadExtension !== false;
  if (!loadMagicContextExtension && gameOperationalGate !== undefined) {
    throw new Error("game_operational_marker_requires_magic_context");
  }
  const integrationModule: GameIntegrationAdapter | undefined = integration?.module;
  if (integration !== undefined && integrationModule === undefined) throw new Error("integration_module_required");
  if (integration !== undefined) {
    assertIntegrationAdapter(integration.module, integration.scope.integrationId);
    const actorId = integration.module.actorId(integration);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(actorId)) throw new Error("integration_actor_required");
    integration.module.assertIdentityBinding(integration, identity);
  }
  const mountedPolicy =
    resolvedPolicy ??
    (actionPolicy === undefined
      ? (integrationModule?.defaultPolicy ?? DEFAULT_INTEGRATION_ACTION_POLICY)
      : integrationModule === undefined
        ? actionPolicy
        : integrationModule.parsePolicy(actionPolicy));
  const paths = resolveRuntimePaths(identity, root, surfaceSessionId);
  const identityProfileAlreadyExists = await pathExists(paths.identityProfilePath);
  await Promise.all([
    mkdir(paths.runtimeCwd, { recursive: true }),
    mkdir(paths.agentDir, { recursive: true }),
    mkdir(paths.sessionDir, { recursive: true }),
    mkdir(dirname(paths.identityProfileBindingPath), { recursive: true }),
    ...(loadMagicContextExtension ? [mkdir(join(paths.runtimeCwd, ".cortexkit"), { recursive: true })] : []),
  ]);

  const profile =
    initialProfile !== undefined && !identityProfileAlreadyExists
      ? (await writeIdentityProfile(paths.identityProfilePath, initialProfile), initialProfile)
      : await readOrCreateIdentityProfile(paths.identityProfilePath, DEFAULT_IDENTITY_PROFILE);
  const profileMetadata = identityProfileMetadata(profile);
  const existingBinding = await readIdentityProfileBinding(paths.identityProfileBindingPath);
  const existingSessionFiles = await listSessionFiles(paths.sessionDir);
  if (existingBinding === null) {
    // A continuity owns one profile, while every explicit user-visible surface
    // session owns its own session binding. A new surface may therefore see an
    // existing profile but must never adopt pre-existing Pi JSONL without its
    // own binding.
    if (existingSessionFiles.length > 0 || (surfaceSessionId === undefined && identityProfileAlreadyExists))
      throw new Error("identity_profile_mismatch");
  } else {
    assertProfileMatchesBinding(identityKey(identity), profile, existingBinding);
    if (existingBinding.sessionFile !== null && !existingSessionFiles.includes(existingBinding.sessionFile)) {
      throw new Error("identity_profile_mismatch");
    }
    if (existingBinding.sessionFile === null && existingSessionFiles.length > 1) {
      throw new Error("identity_profile_mismatch");
    }
  }

  // Magic Context's project config is intentionally generated in the opaque
  // runtime directory, never in the game repository. The approved v0.33.0-
  // gamebuddy.2 gates are native same-scope SEMANTIC_MEMORY injection and
  // automatic embedded Historian authoring restricted
  // to this Host-owned opaque continuity runtime; auto_search remains off and
  // Host never gains project-memory/SQLite authority.
  const magicContextMemoryEnabled =
    internalMagicContextFeatureTestOverride?.memoryEnabled ?? MAGIC_CONTEXT_MEMORY_ENABLED;
  const magicContextHistorianEnabled =
    internalMagicContextFeatureTestOverride?.historianEnabled ?? MAGIC_CONTEXT_HISTORIAN_ENABLED;
  const magicContextEmbedding = resolveHostMagicContextEmbeddingConfig(
    internalMagicContextFeatureTestOverride?.localEmbedding,
    process.env,
    await resolveLocalEmbeddingEnabled(paths.root),
  );
  // Read once: the channel writes a diagnostic line when it is used, so calling it per key would repeat it.
  const protectedToolsChannel = readInternalHistorianTestChannel();
  if (loadMagicContextExtension)
    await writeFile(
      join(paths.runtimeCwd, ".cortexkit", "magic-context.jsonc"),
      JSON.stringify(
        {
          enabled: true,
          embedding: magicContextEmbedding,
          // Production selects the embedded-SDK, no-tool Historian. The internal
          // override can still disable it for A/B fixtures without changing any
          // Memory authority or exposing an authoring API. No `disallowed_tools` here: a historian runs with
          // zero tools by default upstream (measured: the flag survived as a no-op). Tool expansions expose
          // only the Game's spoken lines and work intent so the Historian can read what the player saw and
          // what she meant to do without mounting tools.
          historian: magicContextHistorianEnabled
            ? {
                model: `${(modelConfig ?? DEFAULT_COMPANION_MODEL_CONFIG).provider}/${(modelConfig ?? DEFAULT_COMPANION_MODEL_CONFIG).modelId}`,
                thinking_level: (modelConfig ?? DEFAULT_COMPANION_MODEL_CONFIG).thinkingLevel,
                expand_tools: {
                  stardew_say: "${input.text}",
                  stardew_send_multiplayer_chat: "${input.text}",
                  stardew_plan_work: "${input.intent}",
                },
              }
            : { disable: true },
          ...(internalMagicContextFeatureTestOverride?.historianExecuteThresholdTokens === undefined
            ? {}
            : {
                execute_threshold_tokens: {
                  default: internalMagicContextFeatureTestOverride.historianExecuteThresholdTokens,
                },
              }),
          ...(internalMagicContextFeatureTestOverride?.historianExecuteThresholdPercentage === undefined
            ? {}
            : {
                execute_threshold_percentage:
                  internalMagicContextFeatureTestOverride.historianExecuteThresholdPercentage,
              }),
          ...(internalMagicContextFeatureTestOverride?.historianProtectedTokens === undefined
            ? {}
            : { protected_tokens: internalMagicContextFeatureTestOverride.historianProtectedTokens }),
          // Owner ruling D (2026-10-08): narrow-open Dreamer. Only the two
          // memory-hygiene tasks run. The schedule is the only disable control,
          // so every other canonical task is listed explicitly to keep the
          // upstream defaults from switching them on ("" is off but manually
          // runnable). inject_docs stays false: its default is true and it would
          // write ARCHITECTURE.md/STRUCTURE.md into the m[0] `<project-docs>`
          // block. Model resolution follows the historian convention here: flat
          // entries are adapted to the per-harness blocks in memory by the
          // plugin's project-tier loader, and the project file is never rewritten.
          dreamer: {
            disable: false,
            inject_docs: false,
            model: `${(modelConfig ?? DEFAULT_COMPANION_MODEL_CONFIG).provider}/${
              (modelConfig ?? DEFAULT_COMPANION_MODEL_CONFIG).modelId
            }`,
            thinking_level: (modelConfig ?? DEFAULT_COMPANION_MODEL_CONFIG).thinkingLevel,
            tasks: {
              "classify-memories": { schedule: "0 6 * * *" },
              curate: { schedule: "0 4 * * 0" },
              "map-memories": { schedule: "" },
              verify: { schedule: "" },
              "verify-broad": { schedule: "" },
              "compress-cues": { schedule: "" },
              retrospective: { schedule: "" },
              reflect: { schedule: "" },
              "maintain-docs": { schedule: "" },
              "evaluate-smart-notes": { schedule: "" },
              "review-user-memories": { schedule: "" },
              "promote-primers": { schedule: "" },
              "refresh-primers": { schedule: "" },
            },
          },
          sidekick: { disable: true },
          // MAGIC CONTEXT INJECTS NO SYSTEM-PROMPT SECTION ON EITHER SURFACE. Its block is written for a coding agent -
          // the long-term-partner frame, `ctx_memory` pinning facts "for you, and for every other agent working on this
          // project", `ctx_search` finding "anything ever said, decided, committed or noted in this project", and a
          // reply ordered to open with a §N§ number. Measured on `round75`'s session record, that block was a
          // 406-character `magic_context` section in the GAME prompt at rec#3: a coding harness's instructions inside a
          // companion's turn, on every turn.
          //
          // The seam used to be `skip_signatures: [CHAT_SURFACE_SKIP_SIGNATURE]` - Chat was skipped by a substring of
          // its own floor and Game was let through - so the surface that must not carry the harness was the one surface
          // guaranteed to receive it, and the whole apparatus (an override file, a `prompt_surface` key, a substring
          // guard at construction) existed to make the Game copy say something else instead. Switching the section off
          // removes the class rather than the wording: with `enabled: false` the extension returns before it composes
          // anything, so no section, marker or §N§ order can reach either prompt. What the companion actually needs from
          // the archive is one claim about whose history it is, and that claim is now the Game floor's own rule
          // (`game-surface-prompt-floor.ts` `archive_is_her_own_history`).
          //
          // `language` stays: the fold's own `<new-compartments>` summaries are written by the extension from ITS setting,
          // and that has nothing to do with the prompt section this switch removes.
          system_prompt_injection: { enabled: false },
          memory: {
            // GameBuddy selects the domain; the vendored Magic Context fork owns
            // historian interpretation, promotion, retrieval, and injection.
            // The Host never gains an SQLite API or writer. Magic Context itself
            // owns any domain-valid promotion triggered by the embedded Historian.
            // Chat/Game retain separate Pi surface sessions. The only approved
            // cross-surface material is Magic Context's native same-continuity
            // read-only Semantic Memory gate; Host does not synthesize recall.
            domain: MAGIC_CONTEXT_MEMORY_DOMAIN,
            enabled: magicContextMemoryEnabled,
            auto_promote: MAGIC_CONTEXT_AUTO_PROMOTE_ENABLED,
            // Keep explicit to prevent an upstream default flip from silently
            // enabling a current-session hint and being mistaken for continuity recall.
            auto_search: { enabled: MAGIC_CONTEXT_RECALL_ENABLED },
          },
          // Upstream's `todowrite` is its coding-agent task-list tool, and this surface never calls it:
          // the Companion plays Stardew, it does not plan a code change. It is switched OFF here rather
          // than mounted and hidden, so the model is never offered a tool it must not use. The extension
          // itself stays loaded - Memory, the Historian and context assembly all still come from it.
          todowrite: { enabled: false, overlay: false },
          smart_drops: false,
          // Upstream's smart drops cannot be turned off, so this Host states which tool results they
          // must leave alone (see magic-context-protected-tools.ts for the policy and its test for the
          // registry check). A fixture-only environment channel can zero the table for the control arm of
          // the paired live measurement that policy owes - see protectedToolsForRun.
          protected_tools: protectedToolsForRun(protectedToolsChannel.protectGameTools === false),
          temporal_awareness: false,
          // THE HARNESS MAY INFORM A TURN; IT MAY NOT OPEN ONE. Magic Context's Channel 2 ceiling nudge is delivered as a
          // custom message and, on Pi, starts a turn of its own (`ctx-reduce-nudge-pi.ts`, `triggerTurn: true`). A Game
          // turn is the companion's - the player's task, her own judgement of what to do next - and a turn whose only act
          // is the harness's bookkeeping is a turn taken from the product. Measured in `paired-verify-24`: four
          // `magic-context:ceiling-nudge` messages, four turns that ran `ctx_reduce` and nothing else, each re-sending a
          // ~50k-token context to do it. Automatic reclaim and the fold already own the window (that run folded four
          // times), so the reminder buys nothing here and costs turns. `ctx_reduce` itself STAYS mounted (ADR-0014): the
          // companion may still clear her own desk when she decides to; only the harness stops asking.
          ceiling_nudge: false,
        },
        null,
        2,
      ),
      "utf8",
    );

  // THE RUN'S ONE SPELLING OF THE COMPANION'S LANGUAGE. It is resolved here, once, and every consumer below reads this
  // value: the prompt the model receives, the preset's macro table, and Magic Context's own content language. It used to
  // be spelled twice - `resolveCompanionLocale` for Magic Context and the admitted presentation locale read directly for
  // the prompt - and a Game run with no admitted desktop presentation took the second spelling, so the same session wrote
  // `language: zh` into its Magic Context config while its prompt rendered `{{user}}` as `User` and installed the English
  // input header (measured in `paired-verify-24`). The Chat construction has always resolved it from the preference store
  // (`continuity-semantic-chat-runtime-construction.internal.ts`), so this is the Game path agreeing with that one.
  // `companion-locale-authority.test.ts` holds the count of readers, which is why the admitted value is named once here.
  const companionLocale = await resolveCompanionLocale(paths.root, presentation?.profile.locale);

  // Magic Context treats a few keys as USER-scope trust decisions, not project ones - by its own
  // security rule, "a repository may only RAISE execute_threshold_tokens …" and "historian model
  // selection is user-level only". The Host writes only the project file above, so those keys would
  // otherwise be read from the PLAYER's own profile (`~/.config/cortexkit/magic-context.jsonc`) or
  // from a user Pi installation's, and our historian would resolve to whatever that machine happens
  // to configure - or to nothing at all on a player's PC. The runtime therefore owns its user-scope
  // config too, inside the runtime root, and the extension bootstrap below points XDG_CONFIG_HOME at
  // it. One rule: this runtime reads and writes nothing outside its own root.
  const magicContextUserConfigDir = join(paths.runtimeCwd, "config");
  if (loadMagicContextExtension) {
    await mkdir(join(magicContextUserConfigDir, "cortexkit"), { recursive: true });
    // Magic Context writes its own prose - the fold's `<new-compartments>` summaries and their one-line titles, the
    // guidance block - from ITS `language` setting, not from the companion prompt, so leaving it unset is what made
    // a Chinese session's own memories arrive in English. The value is the run's ONE resolved companion locale above.
    // See magic-context-content-language.ts for the shape the vendor accepts and why an unusable locale is refused
    // rather than written.
    const contentLanguage = magicContextContentLanguage(companionLocale);
    await writeFile(
      join(magicContextUserConfigDir, "cortexkit", "magic-context.jsonc"),
      JSON.stringify(
        {
          embedding: magicContextEmbedding,
          // `smart_notes.enabled` is user-scope only (project-security ignores it at project tier);
          // `evaluate-smart-notes` schedule is off, so switch `smart_notes.enabled` off here so
          // `ctx_note` drops `surface_condition` and repo-checker copy natively.
          smart_notes: { enabled: false },
          ...(contentLanguage === undefined ? {} : { language: contentLanguage }),
          ...(magicContextHistorianEnabled
            ? {
                historian: {
                  pi: {
                    model: `${(modelConfig ?? DEFAULT_COMPANION_MODEL_CONFIG).provider}/${
                      (modelConfig ?? DEFAULT_COMPANION_MODEL_CONFIG).modelId
                    }`,
                    thinking_level: (modelConfig ?? DEFAULT_COMPANION_MODEL_CONFIG).thinkingLevel,
                  },
                },
              }
            : {}),
          ...((internalMagicContextFeatureTestOverride?.historianExecuteThresholdTokens ??
            readInternalHistorianTestChannel().executeThresholdTokens) === undefined
            ? {}
            : {
                execute_threshold_tokens: {
                  default:
                    internalMagicContextFeatureTestOverride?.historianExecuteThresholdTokens ??
                    readInternalHistorianTestChannel().executeThresholdTokens,
                },
              }),
          ...((internalMagicContextFeatureTestOverride?.historianProtectedTokens ??
            readInternalHistorianTestChannel().protectedTokens) === undefined
            ? {}
            : {
                protected_tokens:
                  internalMagicContextFeatureTestOverride?.historianProtectedTokens ??
                  readInternalHistorianTestChannel().protectedTokens,
              }),
          // The fold's real trigger is the percentage; the token key only states a floor. A fixture that wants
          // a fold inside a session-sized conversation has to move this one.
          ...(readInternalHistorianTestChannel().executeThresholdPercentage === undefined
            ? {}
            : {
                execute_threshold_percentage: readInternalHistorianTestChannel().executeThresholdPercentage,
              }),
        },
        null,
        2,
      ),
      "utf8",
    );
  }

  const settings = SettingsManager.inMemory({ compaction: { enabled: false } });

  // Render/management partition agreement. Magic Context resolves a project
  // identity by walking up from the session cwd looking for a git root; for a
  // host-owned runtime root that walk escapes the root and lands on the user's
  // home repository (a single identity shared by every tenant) or, when the home
  // project is disallowed, on `undefined` (memory injection silently off). The
  // management CRUD facade writes under `gamebuddy:<identity>:continuity:<id>`
  // via resolveGameBuddyMemoryProjectPath, so the render side must be told to
  // read that same partition. This is boot-time and locked, matching setHarness;
  // a second runtime with a DIFFERENT continuity in one process throws instead of
  // silently reading the wrong tenant's memories.
  if (loadMagicContextExtension && magicContextMemoryEnabled) {
    const memoryHooks = await import("@cortexkit/pi-magic-context/memory");
    const renderPartition =
      identity.continuityId === undefined
        ? undefined
        : memoryHooks.resolveGameBuddyMemoryProjectPath(paths.runtimeCwd, identity.continuityId);
    if (renderPartition !== undefined) {
      memoryHooks.setDeclaredProjectIdentity(renderPartition);
    }

    // NO environment-facts provider is registered, on either surface.
    //
    // The Game turn already carries the same line - the clock, the date, the weather, the map, her tile, the kitchen,
    // the held tool, the neighbours, the thirsty crops, the chests and her stamina - inside the `<world-state>` block
    // `fact-brief.ts` composes for it every turn, and that block says how old its reading is. A provider here made the
    // transform inject a SECOND rendering of those facts into the oldest user message, read live at assembly time and
    // labelled with no age at all: the same facts at two different moments, one of them claiming to be the present.
    // Chat has never had either block, so nothing on that surface wanted this one.
  }

  // Resolve the declared runtime dependency rather than a source-relative
  // vendor path. Production artifacts are immutable generations outside the
  // repository, while the package manager binds this file dependency to the
  // same source-owned, prebuilt Magic Context extension in development and CI.
  // The resolver is anchored at `host/` (not the emitted generation) so it
  // cannot accidentally acquire an extension from a user Pi installation.
  const magicContextEntry = resolveMagicContextExtensionEntry();
  // The player's own addition to the Game companion's instructions, resolved ONCE here and
  // carried by this session for its whole life. Read at construction rather than inside the
  // prompt builder for a product reason, not a performance one: a Game session composes its
  // instructions when it starts, so a player who edits the addition mid-game keeps playing the
  // game that started - which is exactly what the settings panel promises beside the field. A
  // per-turn read here would make that sentence false, and the session would change character
  // under the player's hands.
  //
  // Chat never reads it: the addition is the Game surface's own, and a Chat mount that consulted
  // it would be reaching for a setting its own settings group does not show.
  const gamePromptAddition = runtimeSurface === "game" ? await resolveGamePromptAddition(paths.root) : undefined;
  //
  // THE RELATIONSHIP TONE, resolved the same way and for the same reason (`relationship-tone.ts`): her manner belongs to
  // the CONTINUITY, so a player who pinned a tone after last night's argument hears it in the next Game session as well as
  // in Chat. One read at mount, because the prompt is built once and the KV prefix must stay byte-identical for the
  // session's life; `null` means this continuity has no tone, which is the state every card starts in and not a failure.
  let currentGameRelationshipTone = await readGameRelationshipTone(
    runtimeSurface,
    identity.continuityId,
    paths.runtimeCwd,
    paths.identityProfilePath,
    identity.saveId,
  );
  const { gameSessionPreset, chatPreset } = await resolveRuntimeSurfacePresets({
    runtimeSurface,
    identity,
    paths,
    profile,
    locale: companionLocale,
  });
  const chatPresetSampling = chatPreset === null ? null : await boundPresetSampling(chatPreset);
  // The ONE sampler value a player owns rather than a preset. Read at mount, like the Game prompt addition, because it
  // is spliced into `models.json` when the runtime is constructed - a settings surface that took effect per turn would
  // have to reach a layer the adapter does not offer (design tavern-preset-compatibility §5).
  const playerSamplingTemperature = await resolveSamplingTemperature(paths.root);
  const refreshPresetRequestSegments =
    chatPreset === null
      ? undefined
      : async (): Promise<void> => {
          // The provider is what makes this cost nothing when no preset is bound: `renderPresetPass` reads the binding
          // first and only then asks for the context.
          const macroSources = {
            profile,
            locale: companionLocale,
            // The chat thread's bound persona and scenario. Only the Chat construction holds them
            // (`PresetThreadSources`), and a Game runtime passes none, so its preset's `{{persona}}` and
            // `{{scenario}}` keep their token and are reported.
            ...(chatSurface?.presetThreadSources ?? {}),
          };
          const macros = async (): Promise<MacroContext> => presetRequestMacros(macroSources);
          await publishPresetRequestSegments({
            projectDir: chatPreset.projectDir,
            presets: chatPreset.presets,
            binding: chatPreset.binding,
            macros,
            markers: presetRequestMarkers(macroSources),
          });
        };
  // One string, built here rather than inline below, because it is the whole of what the two surfaces install as their
  // system prompt and both guards that used to read it are gone with the substring mechanism they guarded.
  const buildCompanionSystemPrompt = (
    toneOverride: Readonly<{ tone: string | null; proposal: string | null }> | null = currentGameRelationshipTone,
  ): string =>
    assembleSurfaceCompanionSystemPrompt({
      runtimeSurface,
      profile,
      locale: companionLocale,
      omitPresetMarkerFields: chatPresetSampling !== null,
      chatSurface,
      gamePromptAddition,
      gameRelationshipTone: toneOverride,
      gameSessionPreset,
    });
  const companionSystemPrompt = tracedStep(
    runTrace,
    RUN_SPAN_NAMES.promptSystem,
    { surface: runtimeSurface, preset: gameSessionPreset !== null, addition: gamePromptAddition !== undefined },
    () => buildCompanionSystemPrompt(currentGameRelationshipTone),
  );
  const promptState = { current: companionSystemPrompt };
  const providerTurnHeader = createProviderTurnHeaderScope();
  const expressionTurnGate = createExpressionTurnGate();
  const loader = new DefaultResourceLoader({
    cwd: paths.runtimeCwd,
    agentDir: paths.agentDir,
    settingsManager: settings,
    noExtensions: true,
    additionalExtensionPaths: loadMagicContextExtension ? [magicContextEntry] : [],
    extensionFactories: [
      {
        name: PROVIDER_TURN_HEADER_EXTENSION_NAME,
        hidden: true,
        factory: (pi) => providerTurnHeaderExtension(pi, providerTurnHeader),
      },
      {
        name: "gamebuddy-shared-premises-refresh",
        hidden: true,
        factory: makeSharedPremisesRefreshExtension(promptState),
      },
    ],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: companionSystemPrompt,
    appendSystemPrompt: [],
  });
  // The fork must never spawn the external `pi` CLI from a GameBuddy runtime.
  // Preview has no approved Magic Context capability, so it does not mount or
  // bootstrap the extension at all.
  //
  // One span around the whole bootstrap: this is where the memory/recall capability becomes available, and it used to
  // be time that landed in no span (it runs before the first model call). `extension` says whether memory was actually
  // mounted, so a Preview run's near-zero span is not read as a fast mount of something that is not there.
  const previousEmbeddedRuntimeMarker = loadMagicContextExtension ? process.env.GAMEBUDDY_EMBEDDED_RUNTIME : undefined;
  await tracedStep(
    runTrace,
    RUN_SPAN_NAMES.memoryMount,
    { surface: runtimeSurface, extension: loadMagicContextExtension },
    async () => {
      if (loadMagicContextExtension) {
        process.env.GAMEBUDDY_EMBEDDED_RUNTIME = "1";
        try {
          // The extension discovers config/data through Node process globals. The
          // helper scopes and serializes that bootstrap so opaque partitions cannot
          // race each other during loader.reload().
          await reloadMagicContextInRuntimeRoot(loader, paths.runtimeCwd);

          if (loader.getExtensions().errors.length > 0) {
            throw new Error(
              `Magic Context extension failed to load: ${loader
                .getExtensions()
                .errors.map((error) => error.error)
                .join("; ")}`,
            );
          }
        } catch (error) {
          if (previousEmbeddedRuntimeMarker === undefined) delete process.env.GAMEBUDDY_EMBEDDED_RUNTIME;
          else process.env.GAMEBUDDY_EMBEDDED_RUNTIME = previousEmbeddedRuntimeMarker;
          throw error;
        }
      } else {
        await loader.reload();
      }
    },
  );

  const sessionManager = SessionManager.continueRecent(paths.runtimeCwd, paths.sessionDir);
  // ONE application point for both surfaces: whichever preset bag this surface assembled (the Chat's durable binding,
  // the Game's provisioned session preset, or none) goes through the player's own temperature here and nowhere else. A
  // second splice site would be a second authority for one value.
  const modelRuntime = await createCompanionModelRuntime(
    paths.agentDir,
    modelConfig,
    withPlayerSamplingTemperature(
      runtimeSurface === "chat" ? (chatPresetSampling ?? undefined) : gameSessionPreset?.sampling,
      playerSamplingTemperature,
    ),
  );
  const model =
    modelConfig === undefined ? undefined : modelRuntime.getModel(modelConfig.provider, modelConfig.modelId);
  if (modelConfig !== undefined && model === undefined) throw new Error("companion_model_not_available");

  assertFrozenFixedTools(fixedTools);
  const fixedToolNames = fixedTools.map((tool) => tool.name);
  if (fixedTools.length > 0 && runtimeSurface !== "game") throw new Error("fixed_runtime_tools_require_game_surface");
  const companionStatus = createCompanionStatusTool(integration);
  const dispatchController =
    integration === undefined ? undefined : createRuntimeDispatchController(integration, actionExecutionOptions);
  // One private supervisor per game runtime. It is retained by closure so an
  // explicit relaunch can run exactly one bounded pass over the same
  // coordinator without ever exporting the coordinator itself.
  // THE CONNECTION MAKES ITS OWN SUPERVISOR. `receiptRecoverySupervisor` is an `GameIntegrationAdapter` member, so a second
  // game answers it its own way and the kernel never names one game's class.
  const receiptRecoverySupervisor: ReceiptRecoverySupervisor | undefined =
    dispatchController === undefined ? undefined : integrationModule?.receiptRecoverySupervisor?.(dispatchController);
  if (actionExecutionOptions.recoveryJournal !== undefined && actionExecutionOptions.recoveryBinding === undefined)
    throw new Error("stardew_recovery_composition_unavailable");
  if (gameHostBindingFactory !== undefined && (runtimeSurface !== "game" || dispatchController === undefined))
    throw new Error("invalid_game_host_binding_factory");
  const boundPresentation =
    gameHostBindingFactory === undefined
      ? presentation
      : gameHostBindingFactory(Object.freeze({ interruption: dispatchController!.interruption }));
  const integrationToolSet =
    integration !== undefined && integrationModule !== undefined
      ? integrationModule.createToolSet({
          connection: integration,
          knowledge: integration.knowledge,
          ...(integration.gameVersion === undefined ? {} : { gameVersion: integration.gameVersion }),
          policy: mountedPolicy,
          ...(runTrace === undefined ? {} : { trace: runTrace }),
          ...(dispatchController === undefined
            ? {}
            : { dispatchAdmissionFactory: () => dispatchController.createAdmission() }),
          // The turn boundary that will drive this runtime is built AFTER the tools (the materializer composes the loop
          // once the session exists), so the gate is minted here - closed - and handed to both: the tools read it per
          // call, and `createGameCompanionLoop` binds the opener of the turn it is delivering.
          expressionTurnGate,
        })
      : undefined;
  // A surface that carries the plan builder does not also carry the flat per-action tools: the builder exposes a
  // method for every action the plan form admits (host/src/extensions/stardew/tools/body-program-script.ts, generated from the registration
  // vocabulary, never hand-written per action), so a one-step tool mounted beside it only invites one-step runs. A
  // tool the adapter does not publish as an action stays mounted - `stardew_stop_action` is deliberately not an
  // action. The decision is the composition's to declare, not a Stardew tool name's to imply here.
  //
  // WHICH TOOLS SURVIVE IS `keepsOwnToolOnPlanSurface`'S ANSWER (host/src/action-policy/plan-surface.ts), not a
  // predicate of this file's. The plan replaces the flat tools for exactly the actions its vocabulary CARRIES, so an
  // action it cannot carry keeps its own tool - and the plan vocabulary for this connection is read through the same
  // function the plan tools themselves read (`continuity-semantic-game-runtime-materializer.ts` `readPlanActions`).
  // Measured 2026-11-14: this filter kept only the expression exception while the plan vocabulary excluded the Mod's
  // `experimental` lifecycle, so the seven experimental actions the Host admits were dropped here and absent there - no
  // route at all, and nothing in the companion's context said they existed.
  const catalogRegistrations = (
    integration as { state?: { catalogRegistrations?: readonly ActionRegistration[] } } | undefined
  )?.state?.catalogRegistrations;
  // The plan's action vocabulary is the connection's too: `planActionIds` reads the registrations the same way the plan
  // compiler does, so this file stops importing one game's compiler to answer a question about the plan surface.
  const planActionIds = new Set(integrationModule?.planActionIds?.(catalogRegistrations ?? []) ?? []);
  const actionToolsToMount =
    integrationToolSet === undefined
      ? []
      : planActionSurface
        ? integrationToolSet.actions.filter((tool) =>
            keepsOwnToolOnPlanSurface(integrationModule?.actionIdForToolName(tool.name) ?? null, planActionIds),
          )
        : integrationToolSet.actions;
  // Tool definitions remain mounted for the lifetime of a Pi session. Every adapter tool therefore receives a
  // Host-owned execution fence so a later lifecycle loss revokes stale closures rather than trusting the adapter
  // to remember to check its own disconnected state. The adapter's own groups are also what CLASSIFY these tools:
  // its observation and action tools act on the live world, and its knowledge bundle is authored context.
  const gateIntegration = (tool: ToolDefinition): ToolDefinition =>
    integration === undefined ? tool : gateIntegrationTool(tool, integration);
  const integrationToolGroups: readonly DeclaredToolGroup[] =
    integrationToolSet === undefined
      ? []
      : [
          {
            toolClass: "game_action",
            tools: [...integrationToolSet.observation, ...actionToolsToMount].map(gateIntegration),
          },
          { toolClass: "world_context", tools: [...integrationToolSet.knowledge].map(gateIntegration) },
        ];
  const worldBookScope = integration === undefined ? null : integration.module.worldScope(integration);
  const worldBookTools =
    worldBook === undefined
      ? []
      : createWorldBookTools(worldBook, worldBookScope ?? undefined, { char: profile.identity.name });
  // `delegate_game_task` is composed but deliberately not mounted here. Every
  // runtime on this surface has a live game session attached, and the tool
  // returned only when its nested agent finished: one call swallowed 172.9 s of
  // a 422 s run, 41% (`toolTiming.byCategory.delegate_game_task` in
  // `tools/_multiday_routine-g112attrib.result.json`; 34.4 s in
  // `tools/_multiday_routine-g118answer.result.json`). Disclosure may only
  // reduce, so the worker and its bounded budget stay composed below for a
  // Chat/ops surface that carries no live session instead of being mounted on
  // this one.
  const gameplaySubagent =
    gameplaySubagentEnabled && runtimeSurface === "game"
      ? integration !== undefined && modelConfig !== undefined
        ? new GameplayTaskSubagent(paths, integration, mountedPolicy, undefined, undefined, () =>
            dispatchController!.createAdmission(),
          )
        : (() => {
            throw new Error("gameplay_subagent_requires_model_and_integration");
          })()
      : undefined;
  // The one place a tool's reach is declared, and the reason this file no longer lists tool names. Chat is a pure
  // dialogue surface: native assistant content is its sole player-visible expression channel, and no status, Magic
  // Context, Game, or delegation tool may steer it into an intermediate tool-use turn, so it composes none and
  // permits none. Game declares each group it assembles, plus the class each extension it loads contributes; a tool
  // added to any of those sources mounts here by its class, with nothing to add to a list.
  const hostToolGroups: readonly DeclaredToolGroup[] =
    runtimeSurface === "chat"
      ? []
      : [
          { toolClass: "host_control", tools: [companionStatus] },
          { toolClass: "program", tools: fixedTools },
          ...integrationToolGroups,
          { toolClass: "world_context", tools: worldBookTools },
        ];
  const toolSurface = tracedStep(
    runTrace,
    RUN_SPAN_NAMES.promptTools,
    { surface: runtimeSurface, extensions: loadMagicContextExtension ? 1 : 0 },
    () => {
      const planned = planToolSurface({
        surface: runtimeSurface,
        groups: hostToolGroups,
        // The Magic Context extension contributes a session's own archive and memory readers. Its entry is the one
        // extension path this runtime hands the loader, so the class and the load site cannot drift apart.
        extensions: loadMagicContextExtension ? [{ entry: magicContextEntry, toolClass: "session_inspection" }] : [],
        registered: loader.getExtensions().extensions.map((extension) => ({
          entry: extension.path,
          tools: [...extension.tools.keys()],
        })),
      });
      return planned;
    },
  );
  const inactiveFixedToolNames = fixedTools.filter((tool) => tool.defaultActive === false).map((tool) => tool.name);
  const expectedToolNames = toolSurface.mounted.filter((name) => !inactiveFixedToolNames.includes(name));
  const customTools = hostToolGroups
    .flatMap((group) => group.tools)
    .map((tool) =>
      runTrace === undefined
        ? tool
        : tracedTool(
            tool,
            runTrace,
            fixedToolNames.includes(tool.name)
              ? "program_tool"
              : integration !== undefined && integration.module.actionIdForToolName(tool.name) !== null
                ? "action_dispatch"
                : undefined,
          ),
    );
  // THE TWO ARCHIVE READERS CARRY THIS SURFACE'S WORDS (`companion-archive-tool-descriptions.ts`). Magic Context
  // registers them for every runtime and writes for a coding agent; each projection spreads the extension's own
  // definition and replaces only its description, so `execute`, `parameters` and every other member stay that tool's.
  // Append after the planned groups, never through `planToolSurface`: the plan classifies these by the extension that
  // registered them, and a second declaration of the same name there is the collision guard's business, not this
  // projection's. Pi resolves a `customTools` entry over a registered tool of the same name.
  const archiveTools =
    runtimeSurface === "game"
      ? loader
          .getExtensions()
          .extensions.flatMap((extension) => [...extension.tools.values()])
          .map((tool) => projectArchiveToolDescription(tool.definition))
      : [];
  let session: Awaited<ReturnType<typeof createAgentSession>>["session"];
  try {
    ({ session } = await createAgentSession({
      cwd: paths.runtimeCwd,
      agentDir: paths.agentDir,
      resourceLoader: loader,
      settingsManager: settings,
      sessionManager,
      modelRuntime,
      ...(model === undefined ? {} : { model }),
      noTools: "all",
      tools: [...toolSurface.mounted],
      customTools: [...customTools, ...archiveTools],
      // The player's own thinking level is forwarded verbatim: the embedded
      // runtime clamps a level the selected model does not advertise instead of
      // this Host narrowing a value the player typed (design/28 §2.3.1, §2.3.5).
      thinkingLevel: piThinkingLevel(modelConfig?.thinkingLevel ?? "off"),
    }));
  } finally {
    if (loadMagicContextExtension) {
      if (previousEmbeddedRuntimeMarker === undefined) delete process.env.GAMEBUDDY_EMBEDDED_RUNTIME;
      else process.env.GAMEBUDDY_EMBEDDED_RUNTIME = previousEmbeddedRuntimeMarker;
    }
  }

  // After session construction, and only for a runtime that mounted Magic Context: the embedded
  // historian spawns per trigger with this registry, and without it every attempt fails closed.
  if (loadMagicContextExtension) await bindEmbeddedHistorianModelRegistry(modelRuntime);
  installOptInLocalEmbeddingPrewarm(session, loadMagicContextExtension, magicContextEmbedding, paths.runtimeCwd);

  // Once Pi has returned a session, every subsequent initialization step owns
  // one deterministic reverse path. In particular, publication is cleared
  // before Pi disposal so a reused session id cannot retain stale context.
  let clearTavernNarrativeGateMarker: (() => void) | undefined;
  let reportTavernNarrativeGateRuntime: (() => void) | undefined;
  let clearGameOperationalGateMarker: (() => void) | undefined;
  let installTavernProviderStartObserver:
    | ((
        onStart: (
          observation: Readonly<{
            sessionId: string;
            statusClass: "success" | "error";
          }>,
        ) => void,
      ) => () => void)
    | undefined;
  try {
    // Pi activates every allowlisted tool on construction, including a fixed tool that declared itself
    // `defaultActive: false`: keeping a tool available and declaring it are two decisions, and the second one is
    // this runtime's. The isolation check that follows is a PROPERTY of the mounted set, not an equality against a
    // list: every mounted tool's class is permitted on this surface, no denied-class tool is mounted, and every
    // planned tool that did not declare itself inactive for this run is actually there.
    if (expectedToolNames.length !== toolSurface.mounted.length) session.setActiveToolsByName(expectedToolNames);
    assertToolSurface(
      toolSurface,
      session.agent.state.tools.map((tool) => tool.name),
      inactiveFixedToolNames,
    );
    const activeTools = session.agent.state.tools.map((tool) => tool.name).sort();

    const sessionFile =
      session.sessionFile === undefined || !(await pathExists(session.sessionFile))
        ? null
        : basename(session.sessionFile);
    const expectedSessionFile =
      existingBinding?.sessionFile ?? (existingSessionFiles.length === 1 ? existingSessionFiles[0] : null);
    if (existingBinding !== null && expectedSessionFile !== null && expectedSessionFile !== sessionFile) {
      throw new Error("identity_profile_mismatch");
    }
    await writeIdentityProfileBinding(
      paths.identityProfileBindingPath,
      createIdentityProfileBinding(identityKey(identity), profile, sessionFile),
    );
    const piSessionId = sessionManager.getSessionId();
    if (typeof piSessionId !== "string" || piSessionId.length === 0) {
      throw new Error("pi_session_binding_unavailable");
    }
    if (tavernNarrativeGateNonceSha256 !== undefined) {
      reportTavernNarrativeGateRuntime = () => {
        // Both ways this can fail leave the gate evidence absent, and an absent
        // marker is indistinguishable from a product that simply never reached
        // the provider. A run then reports `no_pre_send_marker` and the reader
        // cannot tell whether the cause is the transport or the product - which
        // is exactly the state that made the provider timing unmeasurable. So
        // say which one it is, on a line the harness already captures.
        if (typeof process.send !== "function" || process.connected !== true) {
          process.stderr.write(
            `[tavern-gate] runtime marker unavailable: send=${typeof process.send} connected=${process.connected === true}\n`,
          );
          return;
        }
        try {
          process.send(
            Object.freeze({
              schema: "gamebuddy-tavern-narrative-gate-runtime/v1",
              piSessionId,
            }),
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          process.stderr.write(`[tavern-gate] runtime marker rejected: ${message.slice(0, 200)}\n`);
          // Gate evidence failure does not change the actual provider path.
        }
      };
      const bridge = (await import("@cortexkit/pi-magic-context/tavern")) as {
        registerTavernNarrativeGateMarker: (value: Readonly<{ sessionId: string; nonceSha256: string }>) => () => void;
      };
      clearTavernNarrativeGateMarker = bridge.registerTavernNarrativeGateMarker({
        sessionId: piSessionId,
        nonceSha256: tavernNarrativeGateNonceSha256,
      });
    }
    if (gameOperationalGate !== undefined) {
      const bridge = (await import("@cortexkit/pi-magic-context/tavern")) as {
        registerGameOperationalGateMarker: (
          value: Readonly<{
            sessionId: string;
            nonceSha256: string;
            surface: "game";
          }>,
        ) => () => void;
      };
      clearGameOperationalGateMarker = bridge.registerGameOperationalGateMarker({
        sessionId: piSessionId,
        nonceSha256: gameOperationalGate.nonceSha256,
        surface: "game",
      });
    }
    if (loadMagicContextExtension) {
      const bridge = (await import("@cortexkit/pi-magic-context/tavern")) as {
        registerTavernProviderStartObserver: (
          sessionId: string,
          onStart: (
            observation: Readonly<{
              sessionId: string;
              statusClass: "success" | "error";
            }>,
          ) => void,
        ) => () => void;
        registerMemoryRecallObserver?: (
          sessionId: string,
          onRecall: (observation: MemoryRecallTraceObservation) => void,
        ) => () => void;
      };
      if (typeof bridge.registerTavernProviderStartObserver !== "function")
        throw new Error("tavern_provider_start_observer_bridge_unavailable");
      installTavernProviderStartObserver = (onStart) =>
        bridge.registerTavernProviderStartObserver(piSessionId, onStart);
      installMemoryRecallObserverForTrace(bridge, piSessionId, runtimeSurface, runTrace, session);
    }
    await writeOrVerifyRunManifest(paths, {
      schemaVersion: 1,
      identity,
      runtime: RUNTIME_PACKAGE_VERSIONS,
      model: {
        provider: modelConfig?.provider ?? null,
        modelId: modelConfig?.modelId ?? null,
        thinkingLevel: modelConfig?.thinkingLevel ?? null,
      },
      gameplaySubagentModel: gameplaySubagent === undefined ? null : gameplaySubagent.modelConfig,
      actionRegistryRevision: actionRegistryRevision(
        integration === undefined || integrationModule === undefined
          ? []
          : integrationModule.actionCatalog.visibleActions(
              integrationModule.readState(integration).registrations ?? [],
              integrationModule.readState(integration).capabilities,
              mountedPolicy,
            ),
      ),
      actionPolicy: mountedPolicy,
      mountedTools: activeTools,
      knowledge:
        integrationModule === undefined
          ? { mounted: false, gameVersion: null, bundleVersion: null }
          : integrationModule.knowledgeMetadata({
              ...(integration === undefined ? {} : { connection: integration }),
              knowledge: integration?.knowledge,
              ...(integration?.gameVersion === undefined ? {} : { gameVersion: integration?.gameVersion }),
            }),
      identityProfile: profileMetadata,
      worldBook: worldBook === undefined ? null : worldBook.metadata,
      presentation: boundPresentation?.profile ?? null,
      featureFlags: {
        gameplaySubagent: gameplaySubagent !== undefined,
        magicContextMemoryDomain: MAGIC_CONTEXT_MEMORY_DOMAIN,
        magicContextMemoryEnabled,
        magicContextAutoPromoteEnabled: MAGIC_CONTEXT_AUTO_PROMOTE_ENABLED,
        magicContextAutoSearchEnabled: MAGIC_CONTEXT_RECALL_ENABLED,
      },
    });

    const refreshSharedPremisesAtDayBoundary = buildSharedPremisesRefresher({
      runtimeSurface,
      continuityId: identity.continuityId,
      runtimeCwd: paths.runtimeCwd,
      identityProfilePath: paths.identityProfilePath,
      saveId: identity.saveId,
      session,
      initialTone: currentGameRelationshipTone,
      buildPrompt: buildCompanionSystemPrompt,
      promptState,
    });

    return {
      session,
      piSessionId,
      sessionManager,
      paths,
      identityKey: identityKey(identity),
      identityProfile: profileMetadata,
      profile,
      extensions: loader.getExtensions().extensions.map((extension) => extension.path),
      toolSurface,
      providerTurnHeader,
      expressionTurnGate,
      refreshSharedPremisesAtDayBoundary,
      ...(refreshPresetRequestSegments === undefined ? {} : { refreshPresetRequestSegments }),
      ...(boundPresentation === undefined ? {} : { presentation: boundPresentation }),
      ...(gameplaySubagent === undefined ? {} : { gameplaySubagent }),
      ...(dispatchController === undefined
        ? {}
        : {
            interruption: dispatchController.interruption,
            cancelIntegrationEpoch: (epoch: number, reasonCode: string) =>
              dispatchController.cancelEpoch(epoch, reasonCode),
            interruptIntegrationExecutions: (reasonCode: string) => dispatchController.interrupt(reasonCode),
            bindIntegrationReceipt: (receipt: ExecutionReceipt) => dispatchController.receiveReceipt(receipt),
            recoverStardewExecutionReceipts: (port) => receiptRecoverySupervisor!.recoverFromFreshBinding(port),
          }),
      ...(runTrace === undefined ? {} : { runTrace }),
      ...(clearTavernNarrativeGateMarker === undefined ? {} : { clearTavernNarrativeGateMarker }),
      ...(reportTavernNarrativeGateRuntime === undefined ? {} : { reportTavernNarrativeGateRuntime }),
      ...(clearGameOperationalGateMarker === undefined ? {} : { clearGameOperationalGateMarker }),
      ...(installTavernProviderStartObserver === undefined ? {} : { installTavernProviderStartObserver }),
    };
  } catch (error) {
    throw await cleanupRuntimeInitializationFailure(
      session,
      clearTavernNarrativeGateMarker,
      clearGameOperationalGateMarker,
      error,
    );
  }
}

/**
 * Creates an opaque-runtime-only Pi registry for the locked Companion Agent.
 * Credentials are resolved from CPA_OAI_API_KEY by Pi at request time and are
 * never written into the identity partition.
 */
/** Resolve only the Host-declared Magic Context package entry, never user Pi state. */
export function resolveMagicContextExtensionEntry(): string {
  try {
    // `import.meta.url` is inside Host source or a Host production generation;
    // Node therefore walks only Host's declared dependency ancestry. Resolve
    // using ESM conditions: this extension deliberately exports only `import`,
    // so `createRequire(...).resolve()` would incorrectly reject it.
    const entry = fileURLToPath(import.meta.resolve("@cortexkit/pi-magic-context"));
    if (!existsSync(entry)) throw new Error("missing");
    return entry;
  } catch {
    throw new Error("magic_context_extension_build_required");
  }
}

/**
 * Hand the embedded historian the model registry it refuses to run without.
 *
 * Magic Context's embedded runner fails closed - `spawn_failed: embedded historian ModelRegistry is
 * not bound` - and its own documentation places this call with the embedding Host, after session
 * construction. Nothing called it, so on this Host the historian never produced anything: no
 * compartment was ever created, the decayed-history block stayed empty, and a chapter could never be
 * sealed.
 *
 * The binding is read from a `Symbol.for` slot on `globalThis` rather than by importing the extension
 * entry. Pi loads extensions through jiti (`loadExtensionModule` -> `jiti.import(path, { moduleCache:
 * false })`), so importing the same file here would evaluate a SECOND instance of the extension and
 * bind a registry into module state nothing reads - which is exactly what a first attempt did. The
 * symbol slot is the only channel that crosses that registry boundary.
 *
 * A missing binding in embedded mode is a real fault, not a no-op to swallow: the artifact is meant to
 * expose it, and silently continuing is how this gap went unnoticed for so long.
 */
async function bindEmbeddedHistorianModelRegistry(modelRuntime: ModelRuntime): Promise<void> {
  const slot = Symbol.for("magic-context.pi.embedded-historian-binding");
  const binding = (
    globalThis as typeof globalThis & {
      [slot]?: { bind(registry: ModelRegistry): boolean };
    }
  )[slot];
  // Never fatal. This runs on every Chat and Game runtime construction, and a missing binding means the
  // extension did not publish it - a real gap, but one that must not take the whole runtime down. It is
  // reported on stderr (the composed child's log) so the gap stays visible instead of silent.
  if (binding === undefined) {
    process.stderr.write(
      "[historian] embedded historian binding unavailable: the mounted Magic Context did not publish one\n",
    );
    return;
  }
  // The facade is synchronous over the runtime's catalog, and the historian resolves its model through
  // `find()`, so the catalog has to be loaded before the registry is handed over.
  const registry = new ModelRegistry(modelRuntime);
  await registry.refresh();
  if (!binding.bind(registry)) process.stderr.write("[historian] embedded historian refused the model registry\n");
}

type RuntimeSessionResource = Awaited<ReturnType<typeof createAgentSession>>["session"];

async function cleanupRuntimeInitializationFailure(
  session: RuntimeSessionResource,
  clearNarrativeGateMarker: (() => void) | undefined,
  clearOperationalGateMarker: (() => void) | undefined,
  primary: unknown,
): Promise<never> {
  const cleanupErrors: unknown[] = [];
  try {
    clearNarrativeGateMarker?.();
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    clearOperationalGateMarker?.();
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    session.dispose();
  } catch (error) {
    cleanupErrors.push(error);
  }
  if (cleanupErrors.length > 0) throw new AggregateError([primary, ...cleanupErrors], "runtime_initialization_failed");
  throw primary;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function listSessionFiles(sessionDir: string): Promise<string[]> {
  return (await readdir(sessionDir)).filter((entry) => /^[A-Za-z0-9._-]{1,256}\.jsonl$/.test(entry)).sort();
}

/**
 * Writes the runtime's provider entry into Pi's own `models.json` without
 * discarding the entries of other writers.
 *
 * `models.json` belongs to the embedded Pi runtime, and more than one runtime
 * identity, provider and player connection writes to it over a Host lifetime.
 * Replacing the whole document would delete a sibling entry every time a
 * runtime starts. Merging keeps every other provider entry intact, and on a
 * root with no other entry the merged document is the previous single-provider
 * document, byte for byte.
 */

async function createCompanionModelRuntime(
  agentDir: string,
  config: CompanionModelConfig | undefined,
  /**
   * The generation preset's sampler values, for the surfaces that apply a preset. Omitted everywhere else, which
   * leaves the provider entry byte-identical to what it was before this parameter existed.
   */
  presetSampling?: PresetSamplingValues,
): Promise<ModelRuntime> {
  const modelsPath = join(agentDir, "models.json");
  // The selection decides the provider entry. An operator/environment model
  // writes the frozen `cpa-oai` block this Host has always written; a player
  // connection writes its own catalog endpoint, and the escape hatch writes the
  // endpoint the player supplied.
  const selection = config === undefined ? null : await modelProviderEntry(agentDir, config);
  if (config !== undefined && selection === null) throw new Error("companion_model_endpoint_unavailable");
  if (selection !== null && config !== undefined) {
    // `samplingParams` is the ONE layer the adapter merges into the request body last (design §5), so the preset's
    // values ride `modelOverrides[<modelId>]` through the same `mergeModelProviderEntry` every other writer uses.
    const entry =
      presetSampling === undefined
        ? selection.entry
        : withPresetSampling(selection.entry, config.modelId, presetSampling);
    await mergeModelProviderEntry(join(agentDir, "models.json"), selection.providerId, entry);
  }
  // Offline by default. Selecting the explicitly configured Agent model is the
  // operator's opt-in to provider networking; no request occurs merely while
  // creating or resuming the session.
  return ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath,
    modelsStorePath: join(agentDir, "models-store.json"),
    allowModelNetwork: config !== undefined,
  });
}

function sameModelConfig(left: CompanionModelConfig | null, right: CompanionModelConfig | null): boolean {
  // A mount that opened with no model has nothing in common with any selection, so acquiring one is
  // always a change to apply rather than a no-op that leaves the session on Pi's placeholder model.
  if (left === null || right === null) return false;
  return (
    left.provider === right.provider && left.modelId === right.modelId && left.thinkingLevel === right.thinkingLevel
  );
}

/**
 * Points an already-running Chat session at the player's current selection.
 *
 * The two setters Pi exposes for this (`setModel`, `setThinkingLevel`) append a
 * `model_change` / `thinking_level_change` entry to the session, which would
 * rewrite the conversation's own record for a fact that is not part of the
 * conversation. A player's selection is not an event in the transcript, so the
 * runtime takes the same two state assignments Pi's own model refresh takes and
 * leaves the session's entries exactly as they were; the next prompt reads the
 * new model, and the greeting anchor and every settled exchange keep pointing at
 * the model that produced them.
 */
/**
 * Writes the historian's model and thinking level into the two Magic Context config files a mount owns.
 *
 * Extracted from the mount's inline writers so the live model reload can reach exactly the same fact. The files are what the
 * embedded historian reads - it never looks at the Pi session's model - so a reload that repoints only the session leaves the
 * historian folding on the model the player just left.
 *
 * Failure is not fatal: the conversation the player is looking at must keep working, and a historian on a stale model is the
 * status quo this fixes rather than a new breakage. It is reported so the gap stays visible.
 */
async function projectHistorianModelForConstruction(
  construction: Readonly<{ identity: CompanionIdentity; runtimeRoot: string; surfaceSessionId: string }>,
  config: CompanionModelConfig,
): Promise<void> {
  const { runtimeCwd } = resolveRuntimePaths(
    construction.identity,
    construction.runtimeRoot,
    construction.surfaceSessionId,
  );
  const model = `${config.provider}/${config.modelId}`;
  try {
    await projectHistorianModel({ runtimeCwd, model, thinkingLevel: config.thinkingLevel });
  } catch (error) {
    process.stderr.write(
      `[historian] the model projection was not updated: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
}

async function applyCompanionModelSelection(
  session: RuntimeSessionResource,
  construction: Readonly<{ identity: CompanionIdentity; runtimeRoot: string; surfaceSessionId: string }>,
  config: CompanionModelConfig,
): Promise<void> {
  const { agentDir } = resolveRuntimePaths(
    construction.identity,
    construction.runtimeRoot,
    construction.surfaceSessionId,
  );
  const modelRuntime = await createCompanionModelRuntime(agentDir, config);
  const model = modelRuntime.getModel(config.provider, config.modelId);
  if (model === undefined) throw new Error("companion_model_not_available");
  session.agent.state.model = model;
  // The mount forwards the player's level verbatim and Pi clamps it to what the
  // selected model advertises (design/28 §2.3.5). The reload reaches the same
  // state by asking the session, now pointed at the new model, which levels it
  // accepts.
  const requested = piThinkingLevel(config.thinkingLevel);
  const supported = session.getAvailableThinkingLevels();
  session.agent.state.thinkingLevel = supported.includes(requested) ? requested : (supported[0] ?? "off");
}
