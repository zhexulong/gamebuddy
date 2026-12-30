import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve, sep, win32 } from "node:path";
import type { ConnectedSemanticGameLease } from "../../continuity-semantic-deployment-composition/continuity-semantic-game-facade.internal.js";
import type { SemanticGameProductionAuthority } from "../../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import type { GameOperationalGateEvidence } from "../../game-operational-gate-evidence.js";
import type { FarmhandActionPolicyRequest } from "./bridge/protocol.js";
import { StardewAttachmentFlow, type StardewJoinManifest } from "./stardew-attachment.js";
import { projectStardewModActionPolicy } from "./stardew-mod-action-policy-projection.js";
import { StardewPlayerSettingsStore } from "./stardew-player-settings.js";
import { readIdentityProfile } from "../../identity-profile.js";
import {
  type ContainedPlayerLaunchedAiClient,
  startContainedPlayerLaunchedAiClient,
} from "../../player-launched-ai-client-containment.js";
import type {
  PlayerLaunchedAiClientMaterial,
  PlayerLaunchedCompanionTarget,
  PlayerLaunchedSetupStatus,
} from "../../player-launched-companion-session.js";
import { resolveCompanionLocale } from "../../settings/player-preference-store.js";
import {
  readStardewCompanionModPackage,
  writeStardewCompanionModPackage,
} from "../../stardew-game-install/deployment.js";
import {
  discoverStardewGameInstallation,
  probeStardewGameRoot,
  STARDEW_SMAPI_EXECUTABLE_FILE,
} from "../../stardew-game-install/discovery.js";
import { resolveWindowsPowerShell } from "../../windows-powershell-executable.js";
import { createTavernConnectionService } from "../../tavern/connection-service.js";
import { readPlayerLaunchedInstallationLocator } from "./player-launched-installation-registration.js";
import { ensurePlayerLaunchedWorldBinding } from "./player-launched-world-binding.js";
import {
  createStardewOwnedFarmhandGameSessionMaterializer,
  type StardewFarmhandGameSessionFacade,
} from "./stardew-owned-farmhand-game-session-materializer.internal.js";

export type PlayerLaunchedCompanionTargetOptions = Readonly<{
  manifest: HostDeploymentManifest;
  artifactRoot: string;
  agentDir: string;
  identityProfilePath: string;
  sessionRoot: string;
  game: SemanticGameProductionAuthority;
  /** Optional Host-gated streaming speech sink for Game turns. */
  gameSpeechSink?: import("../../voice.js").ChatVoiceSpeechPublisher;
  /**
   * Headless operational-gate mode. When supplied, the materialized Game
   * runtime arms the source-owned gate evidence projection for this nonce,
   * committed ingress stays armed until the operational lease owner releases
   * it, and the live runtime is exposed only through
   * `waitForOperationalRuntime`. The player-facing desktop path omits it.
   */
  operationalGate?: Readonly<{ nonceSha256: string }>;
}>;

export type PlayerLaunchedOperationalGateRuntime = Readonly<{
  piSessionId: string;
  gameSessionId: string;
  activateCommittedIngress(): void;
  dispatchPromptDefinedTask(task: string): Promise<void>;
  cancelPromptDefinedTask(): void;
  nextOperationalGateEvidence?(): Promise<Omit<GameOperationalGateEvidence, "nonceSha256" | "piSessionId">>;
}>;

type ActiveRecord = {
  readonly sessionId: string;
  readonly material: PlayerLaunchedAiClientMaterial;
  readonly abort: AbortController;
  profileRoot: string;
  launch: ContainedPlayerLaunchedAiClient | undefined;
  facade: StardewFarmhandGameSessionFacade | undefined;
  lease: ConnectedSemanticGameLease | undefined;
  gameSessionId: string | undefined;
  bindingRef: string | undefined;
  phase: "attaching" | "staging" | "bridging" | "live" | "failed";
  lastReason: string;
  stopPromise: Promise<void> | undefined;
};

export type PlayerLaunchedRuntimePresentationState = Readonly<{
  phase: "idle" | "attaching" | "staging" | "bridging" | "live" | "failed";
  attached: boolean;
  generation: number;
  connectionStatus: "none" | "connected_idle" | "reconnecting" | "failed" | "disconnected";
  actionAuthority: "unavailable" | "active";
  capability: Readonly<{ status: "published"; count: number } | { status: "not_measured"; reason: string }>;
  worldRef: string | null;
  gameSessionId: string | null;
  lastReason: string;
}>;

type StagedClient = Readonly<{
  profileRoot: string;
  launch: ContainedPlayerLaunchedAiClient;
  connection: Readonly<{
    scope: Readonly<{
      integrationId: "stardew";
      saveId: string;
      worldId: string;
      playerId: string;
      companionId: string;
    }>;
    pipeName: string;
    token: string;
    launchGeneration: string;
  }>;
}>;

const INTEGRATION_VERSION = "0.1.0";
const FAVORITE_THING = "Companion";
const STATUS_FILE = "stardew-player-launched-status.json";
const AI_CLIENT_STATUS_FILE = "stardew-ai-client-status.json";
const ATTACH_RETRY_MS = 250;
const PLAYER_SESSION_WINDOW_MS = 30_000;
const AI_CLIENT_START_WINDOW_MS = 45_000;
const LAN_JOIN_WINDOW_MS = 20_000;
const BRIDGE_RETRY_MS = 100;
const MANIFEST_TIMEOUT_MS = 45_000; // policy-anchor: integrations/stardew/ModConfig.cs FarmhandProvisionerConfig TimeoutSeconds
const BRIDGE_CONNECT_WINDOW_MS = 45_000;

export function createPlayerLaunchedCompanionTarget(
  options: PlayerLaunchedCompanionTargetOptions,
): PlayerLaunchedCompanionTarget &
  Readonly<{
    readPresentationState(): PlayerLaunchedRuntimePresentationState;
    waitForOperationalRuntime(signal?: AbortSignal): Promise<PlayerLaunchedOperationalGateRuntime>;
    pushPlayerActionPolicy(policy: FarmhandActionPolicyRequest): boolean;
  }> {
  if (options.operationalGate !== undefined && !/^[a-f0-9]{64}$/.test(options.operationalGate.nonceSha256))
    throw new Error("player_launched_operational_gate_nonce_invalid");
  const sessionRoot = resolve(options.sessionRoot);
  const active = new Map<string, ActiveRecord>();
  const materializerOptions = {
    ...(options.operationalGate === undefined
      ? {}
      : { gameOperationalGateNonceSha256: options.operationalGate.nonceSha256 }),
    ...(options.gameSpeechSink === undefined ? {} : { gameSpeechSink: options.gameSpeechSink }),
  };
  const materializer = createStardewOwnedFarmhandGameSessionMaterializer(
    options.manifest,
    options.game,
    Object.keys(materializerOptions).length === 0 ? undefined : Object.freeze(materializerOptions),
  );
  type OperationalWaiter = Readonly<{
    resolve(runtime: PlayerLaunchedOperationalGateRuntime): void;
    reject(error: Error): void;
  }>;
  let liveOperational: Readonly<{ record: ActiveRecord; runtime: PlayerLaunchedOperationalGateRuntime }> | undefined;
  let operationalFailure: Error | undefined;
  const operationalWaiters = new Set<OperationalWaiter>();
  let attachmentGeneration = 0;

  const readSetupStatus = async (): Promise<PlayerLaunchedSetupStatus> => {
    const connection = createTavernConnectionService({ agentDir: options.agentDir });
    let state: Awaited<ReturnType<typeof connection.read>>;
    try {
      state = await connection.read();
    } finally {
      await connection.close();
    }
    const missing: string[] = [];
    if (state.active === null) missing.push("provider", "model", "credential");
    else if (state.active.readiness !== "ready") missing.push("connection_check");
    let farmhandName = "GameBuddy";
    try {
      const profile = await readIdentityProfile(options.identityProfilePath);
      const candidate = profile.identity.name.trim();
      if (candidate.length > 0 && candidate.length <= 64 && /^[\p{L}\p{N} '._-]+$/u.test(candidate))
        farmhandName = candidate;
    } catch {
      // The Mod's default display name applies before an identity profile exists.
    }
    return Object.freeze({
      ready: missing.length === 0,
      missing: Object.freeze(missing),
      companion: Object.freeze({
        id: options.manifest.principal.companionId,
        farmhandName,
        favoriteThing: FAVORITE_THING,
        integrationVersion: INTEGRATION_VERSION,
      }),
    });
  };

  const writeStatus = async (
    record: ActiveRecord,
    phase: ActiveRecord["phase"] | "stopped",
    reason: string,
  ): Promise<void> => {
    try {
      const directory = resolve(record.material.sessionDirectory);
      const path = join(directory, STATUS_FILE);
      const temporary = join(directory, `.${STATUS_FILE}.${randomUUID()}`);
      await writeFile(
        temporary,
        `${JSON.stringify({
          schemaVersion: 1,
          sessionId: record.sessionId,
          phase,
          reasonCode: reason.slice(0, 96),
          updatedAtUnixMs: Date.now(),
        })}\n`,
        { encoding: "utf8", flag: "wx" },
      );
      await rename(temporary, path);
    } catch {
      // Status is a best-effort read-only projection; the session itself never depends on it.
    }
  };

  const releaseResources = (record: ActiveRecord): Promise<void> => {
    if (liveOperational?.record === record) liveOperational = undefined;
    if (record.stopPromise !== undefined) return record.stopPromise;
    record.abort.abort();
    record.stopPromise = (async () => {
      const facade = record.facade;
      record.facade = undefined;
      record.lease = undefined;
      try {
        await facade?.close().catch(() => undefined);
      } finally {
        const launch = record.launch;
        record.launch = undefined;
        try {
          await launch?.stop().catch(() => undefined);
        } finally {
          if (record.profileRoot.length > 0)
            await rm(record.profileRoot, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    })();
    return record.stopPromise;
  };

  const failRecord = async (record: ActiveRecord, reason: string): Promise<void> => {
    record.phase = "failed";
    record.lastReason = reason;
    await writeStatus(record, "failed", reason);
    await releaseResources(record);
  };

  const failOperationalWaiters = (reason: string): void => {
    if (options.operationalGate === undefined || liveOperational !== undefined) return;
    const error = new Error(reason);
    operationalFailure = error;
    for (const waiter of operationalWaiters) waiter.reject(error);
    operationalWaiters.clear();
  };

  const createOperationalRuntime = (record: ActiveRecord): PlayerLaunchedOperationalGateRuntime => {
    const requireLease = (): ConnectedSemanticGameLease => {
      if (active.get(record.sessionId) !== record || record.phase !== "live" || record.lease === undefined)
        throw new Error("player_launched_operational_runtime_unavailable");
      return record.lease;
    };
    const liveLease = requireLease();
    return Object.freeze({
      piSessionId: liveLease.piSessionId,
      gameSessionId: liveLease.gameSessionId,
      activateCommittedIngress: (): void => {
        requireLease().activateCommittedIngress();
      },
      dispatchPromptDefinedTask: async (task: string): Promise<void> => {
        await requireLease().dispatchPromptDefinedTask(task);
      },
      cancelPromptDefinedTask: (): void => {
        requireLease().cancelPromptDefinedTask();
      },
      ...(liveLease.nextOperationalGateEvidence === undefined
        ? {}
        : {
            nextOperationalGateEvidence: (): Promise<
              Omit<GameOperationalGateEvidence, "nonceSha256" | "piSessionId">
            > => requireLease().nextOperationalGateEvidence!(),
          }),
    });
  };

  const waitForOperationalRuntime = (signal?: AbortSignal): Promise<PlayerLaunchedOperationalGateRuntime> => {
    if (options.operationalGate === undefined)
      return Promise.reject(new Error("player_launched_operational_gate_unconfigured"));
    if (liveOperational !== undefined && active.get(liveOperational.record.sessionId) === liveOperational.record)
      return Promise.resolve(liveOperational.runtime);
    if (operationalFailure !== undefined) return Promise.reject(operationalFailure);
    if (signal?.aborted) return Promise.reject(new Error("activation_aborted"));
    return new Promise((resolveWait, rejectWait) => {
      let settled = false;
      let waiter: OperationalWaiter;
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        operationalWaiters.delete(waiter);
        rejectWait(new Error("activation_aborted"));
      };
      waiter = Object.freeze({
        resolve: (runtime) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          resolveWait(runtime);
        },
        reject: (error) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          rejectWait(error);
        },
      });
      operationalWaiters.add(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  const waitForManifest = async (record: ActiveRecord): Promise<StardewJoinManifest> => {
    const flow = new StardewAttachmentFlow({
      sessionDirectory: resolve(record.material.sessionDirectory),
      sessionToken: record.material.sessionToken,
      companionId: record.material.companionId,
    });
    const deadline = Date.now() + PLAYER_SESSION_WINDOW_MS;
    while (!record.abort.signal.aborted && active.get(record.sessionId) === record && Date.now() < deadline) {
      try {
        const session = await flow.readLiveSession();
        if (
          session.saveId !== record.material.saveId ||
          session.worldId !== record.material.worldId ||
          session.hostPlayerId !== record.material.playerId ||
          session.launchGeneration !== record.material.launchGeneration ||
          session.integrationVersion !== record.material.integrationVersion
        )
          throw new Error("session_tuple_mismatch");
        const chosen =
          session.cabins.find((cabin) => cabin.boundCompanionId === record.material.companionId) ??
          session.cabins.find(
            (cabin) => cabin.boundCompanionId === "" && cabin.ownerFarmhandId === "" && !cabin.isBusy,
          );
        if (chosen === undefined) {
          record.lastReason = "cabin_not_ready";
        } else {
          const choice = await flow.verifyCabinChoice(chosen.cabinId, record.material.launchGeneration);
          const requestId = await flow.confirmAndRequest(choice, {
            confirmed: true,
            expectedFarmhandId: chosen.ownerFarmhandId,
          });
          const manifest = await awaitManifestWithAbort(flow, requestId, MANIFEST_TIMEOUT_MS, record.abort.signal);
          if (
            manifest.saveId !== record.material.saveId ||
            manifest.worldId !== record.material.worldId ||
            manifest.companionId !== record.material.companionId ||
            manifest.integrationVersion !== record.material.integrationVersion
          )
            throw new Error("manifest_tuple_mismatch");
          return manifest;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "attach_failed";
        if (
          message === "session_tuple_mismatch" ||
          message === "manifest_tuple_mismatch" ||
          message === "activation_aborted"
        )
          throw error;
        if (!message.includes("ENOENT")) record.lastReason = message.slice(0, 96);
      }
      await abortableDelay(ATTACH_RETRY_MS, record.abort.signal);
    }
    throw new Error(record.abort.signal.aborted ? "activation_aborted" : record.lastReason || "player_session_timeout");
  };

  const stageAiClient = async (record: ActiveRecord, manifest: StardewJoinManifest): Promise<StagedClient> => {
    const material = record.material;
    const registeredLocator = await readPlayerLaunchedInstallationLocator(options.manifest.runtimeRoot);
    let installRoot: string;
    let smapiExecutable: string;
    if (registeredLocator !== null) {
      const probe = await probeStardewGameRoot(registeredLocator);
      if (!probe.readable || !probe.gameExecutable) throw new Error("game_installation_not_found");
      if (!probe.smapi) throw new Error("smapi_not_installed");
      installRoot = registeredLocator;
      smapiExecutable = win32.join(registeredLocator, STARDEW_SMAPI_EXECUTABLE_FILE);
    } else {
      const resolution = await discoverStardewGameInstallation();
      if (resolution.kind === "choice_required") throw new Error("game_installation_choice_required");
      if (resolution.kind === "not_found") throw new Error("game_installation_not_found");
      installRoot = resolution.installation.installRoot;
      const resolvedSmapi = resolution.installation.smapiExecutable;
      if (resolvedSmapi === null) throw new Error("smapi_not_installed");
      smapiExecutable = resolvedSmapi;
    }
    const pkg = await readStardewCompanionModPackage(options.artifactRoot);
    const profileRoot = join(resolve(material.sessionDirectory), "ai-client");
    const modDir = join(profileRoot, "Mods", "GameBuddy");
    await rm(profileRoot, { recursive: true, force: true });
    record.profileRoot = profileRoot;
    const writeFailure = await writeStardewCompanionModPackage(pkg, modDir);
    if (writeFailure !== undefined) throw new Error(writeFailure);
    const settings = await new StardewPlayerSettingsStore(options.manifest.runtimeRoot).read();
    const locale = await resolveCompanionLocale(options.manifest.runtimeRoot);
    const policy = projectStardewModActionPolicy(settings, locale);
    const pipeName = `gamebuddy-stardew-${randomUUID()}`;
    const bridgeToken = `${randomUUID()}${randomUUID()}`;
    const playerId = manifest.farmhandId;
    const manifestPath = join(resolve(material.sessionDirectory), "stardew-farmhand-manifest.json");
    const config = {
      EnableLocalBridge: true,
      PipeName: pipeName,
      BridgeToken: bridgeToken,
      SaveId: material.saveId,
      WorldId: material.worldId,
      PlayerId: playerId,
      CompanionId: material.companionId,
      ActionPolicyVersion: 1,
      ...(policy.PresentationLocale === undefined ? {} : { PresentationLocale: policy.PresentationLocale }),
      WindowMode: policy.WindowMode,
      DeniedActions: [...policy.DeniedActions],
      DeniedActionFamilies: [...policy.DeniedActionFamilies],
      AdvanceDayMinimumOnlineFarmers: policy.AdvanceDayMinimumOnlineFarmers,
      FarmhandProvisioner: {
        Enable: true,
        ManifestPath: manifestPath,
        SessionToken: material.sessionToken,
        IntegrationVersion: material.integrationVersion,
        TimeoutSeconds: 45, // policy-anchor: integrations/stardew/ModConfig.cs FarmhandProvisionerConfig TimeoutSeconds
      },
    };
    await writeFile(join(modDir, "config.json"), `${JSON.stringify(config)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    const environment: Record<string, string> = {
      GAMEBUDDY_STARDEW_LAUNCH_GENERATION: material.launchGeneration,
    };
    for (const name of ["SystemRoot", "SYSTEMROOT", "windir", "WINDIR", "TEMP", "TMP", "USERPROFILE"]) {
      const value = process.env[name];
      if (typeof value === "string" && value.length > 0 && !value.includes("\0")) environment[name] = value;
    }
    if (resolveWindowsPowerShell(environment) === undefined) throw new Error("child_environment_unavailable");
    const launch = await startContainedPlayerLaunchedAiClient({
      executable: smapiExecutable,
      args: ["--mods-path", join(profileRoot, "Mods")],
      cwd: installRoot,
      environment,
    });
    record.launch = launch;
    return Object.freeze({
      profileRoot,
      launch,
      connection: Object.freeze({
        scope: Object.freeze({
          integrationId: "stardew" as const,
          saveId: material.saveId,
          worldId: material.worldId,
          playerId,
          companionId: material.companionId,
        }),
        pipeName,
        token: bridgeToken,
        launchGeneration: material.launchGeneration,
      }),
    });
  };

  const materializeRuntime = async (
    record: ActiveRecord,
    staged: StagedClient,
  ): Promise<Readonly<{ facade: StardewFarmhandGameSessionFacade; lease: ConnectedSemanticGameLease }>> => {
    const deadline = Date.now() + BRIDGE_CONNECT_WINDOW_MS;
    let lastError: unknown;
    while (!record.abort.signal.aborted && active.get(record.sessionId) === record && Date.now() < deadline) {
      let facade: StardewFarmhandGameSessionFacade | undefined;
      try {
        facade = await materializer.materialize(staged.connection, deadline);
        if (record.abort.signal.aborted) {
          await facade.close().catch(() => undefined);
          facade = undefined;
          break;
        }
        const lease = await facade.runEnter();
        if (record.abort.signal.aborted) {
          await facade.close().catch(() => undefined);
          facade = undefined;
          break;
        }
        lease.host.attachVoiceStopper(async () => undefined);
        if (options.operationalGate === undefined) lease.activateCommittedIngress();
        return Object.freeze({ facade, lease });
      } catch (error) {
        lastError = error;
        if (facade !== undefined) await facade.close().catch(() => undefined);
        record.lastReason = error instanceof Error ? error.message.slice(0, 96) : "bridge_connect_failed";
      }
      await abortableDelay(BRIDGE_RETRY_MS, record.abort.signal);
    }
    if (record.abort.signal.aborted) throw new Error("activation_aborted");
    if (lastError instanceof Error) throw lastError;
    throw new Error(record.lastReason || "bridge_connect_timeout");
  };

  const readAiClientStatus = async (
    record: ActiveRecord,
  ): Promise<Readonly<{ stage: string; reasonCode: string }> | undefined> => {
    try {
      const parsed = JSON.parse(
        await readFile(join(resolve(record.material.sessionDirectory), AI_CLIENT_STATUS_FILE), "utf8"),
      ) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
      const value = parsed as Record<string, unknown>;
      if (typeof value.stage !== "string" || value.stage.length === 0 || value.stage.length > 64) return undefined;
      return Object.freeze({
        stage: value.stage,
        reasonCode: typeof value.reasonCode === "string" ? value.reasonCode.slice(0, 96) : "",
      });
    } catch {
      return undefined;
    }
  };

  const waitForAiClientReady = async (record: ActiveRecord): Promise<void> => {
    const startDeadline = Date.now() + AI_CLIENT_START_WINDOW_MS;
    let joinDeadline: number | undefined;
    while (!record.abort.signal.aborted && active.get(record.sessionId) === record) {
      const status = await readAiClientStatus(record);
      if (status?.stage === "failed") throw new Error(status.reasonCode || "ai_client_start_failed");
      if (joinDeadline === undefined && status !== undefined) {
        joinDeadline = Date.now() + LAN_JOIN_WINDOW_MS;
        record.phase = "bridging";
        record.lastReason = "joining_room";
        void writeStatus(record, "bridging", "joining_room");
      }
      if (status?.stage === "ready") return;
      if (joinDeadline === undefined && Date.now() >= startDeadline) throw new Error("ai_client_start_timeout");
      if (joinDeadline !== undefined && Date.now() >= joinDeadline) throw new Error("lan_join_timeout");
      await abortableDelay(ATTACH_RETRY_MS, record.abort.signal);
    }
    throw new Error("activation_aborted");
  };

  const runActivation = async (record: ActiveRecord): Promise<void> => {
    try {
      record.phase = "attaching";
      void writeStatus(record, "attaching", "waiting_for_cabin");
      const manifest = await waitForManifest(record);
      const binding = await ensurePlayerLaunchedWorldBinding(options.game, {
        saveId: record.material.saveId,
        worldId: record.material.worldId,
        playerId: record.material.playerId,
      });
      record.gameSessionId = binding.gameSessionId;
      record.bindingRef = binding.bindingRef;
      record.phase = "staging";
      record.lastReason = "starting_companion_client";
      void writeStatus(record, "staging", "starting_companion_client");
      const staged = await stageAiClient(record, manifest);
      await waitForAiClientReady(record);
      record.phase = "bridging";
      record.lastReason = "connecting_bridge";
      void writeStatus(record, "bridging", "connecting_bridge");
      const mounted = await materializeRuntime(record, staged);
      if (record.abort.signal.aborted || active.get(record.sessionId) !== record) {
        await mounted.facade.close().catch(() => undefined);
        return;
      }
      record.facade = mounted.facade;
      record.lease = mounted.lease;
      record.phase = "live";
      record.lastReason = "live";
      attachmentGeneration++;
      if (options.operationalGate !== undefined) {
        const runtime = createOperationalRuntime(record);
        liveOperational = Object.freeze({ record, runtime });
        for (const waiter of operationalWaiters) waiter.resolve(runtime);
        operationalWaiters.clear();
      }
      void writeStatus(record, "live", "live");
    } catch (error) {
      if (record.abort.signal.aborted) {
        await releaseResources(record);
        failOperationalWaiters("activation_aborted");
        return;
      }
      const reason = error instanceof Error ? error.message.slice(0, 96) : "activation_failed";
      await failRecord(record, reason);
      failOperationalWaiters(reason);
    }
  };

  const startAiClient = async (
    material: PlayerLaunchedAiClientMaterial,
  ): Promise<Readonly<{ ok: true } | { ok: false; reasonCode: string }>> => {
    if (active.has(material.sessionId)) return Object.freeze({ ok: false, reasonCode: "session_already_active" });
    if (!isSafeSessionDirectory(sessionRoot, material.sessionDirectory))
      return Object.freeze({ ok: false, reasonCode: "session_directory_invalid" });
    if (
      !(
        isIdentifier(material.sessionToken) &&
        isIdentifier(material.companionId) &&
        isIdentifier(material.saveId) &&
        isIdentifier(material.worldId) &&
        isIdentifier(material.playerId)
      )
    )
      return Object.freeze({ ok: false, reasonCode: "session_material_invalid" });
    const record: ActiveRecord = {
      sessionId: material.sessionId,
      material,
      abort: new AbortController(),
      profileRoot: "",
      launch: undefined,
      facade: undefined,
      lease: undefined,
      gameSessionId: undefined,
      bindingRef: undefined,
      phase: "attaching",
      lastReason: "attach_pending",
      stopPromise: undefined,
    };
    active.set(material.sessionId, record);
    void writeStatus(record, "attaching", "waiting_for_cabin");
    void runActivation(record).catch(() => undefined);
    return Object.freeze({ ok: true });
  };

  const pushPlayerActionPolicy = (policy: FarmhandActionPolicyRequest): boolean => {
    const record = [...active.values()].find(
      (candidate) => candidate.phase === "live" && candidate.facade !== undefined,
    );
    const facade = record?.facade;
    return facade === undefined ? false : facade.pushActionPolicy(policy);
  };

  const readPresentationState = (): PlayerLaunchedRuntimePresentationState => {
    const records = [...active.values()];
    const live = records.find((record) => record.phase === "live" && record.lease !== undefined);
    const record = live ?? records.find((record) => record.phase === "failed") ?? records[0];
    if (record === undefined) {
      return Object.freeze({
        phase: "idle",
        attached: false,
        generation: attachmentGeneration,
        connectionStatus: "none",
        actionAuthority: "unavailable",
        capability: Object.freeze({ status: "not_measured", reason: "no_attached_runtime" }),
        worldRef: null,
        gameSessionId: null,
        lastReason: "idle",
      });
    }
    if (record.phase === "live" && record.lease !== undefined) {
      const snapshot = record.lease.lifecycleSnapshot();
      const capability =
        snapshot.availability === "available" && snapshot.freshness === "current"
          ? Object.freeze({ status: "published" as const, count: snapshot.availableCapabilities.count })
          : Object.freeze({
              status: "not_measured" as const,
              reason:
                snapshot.availability !== "available"
                  ? "host_game_state_unavailable"
                  : `host_game_state_${snapshot.freshness}`,
            });
      return Object.freeze({
        phase: "live",
        attached: true,
        generation: attachmentGeneration,
        connectionStatus: "connected_idle",
        actionAuthority: "active",
        capability,
        worldRef: record.bindingRef ?? null,
        gameSessionId: record.gameSessionId ?? null,
        lastReason: record.lastReason,
      });
    }
    return Object.freeze({
      phase: record.phase,
      attached: false,
      generation: attachmentGeneration,
      connectionStatus: record.phase === "failed" ? "failed" : "reconnecting",
      actionAuthority: "unavailable",
      capability: Object.freeze({ status: "not_measured", reason: "no_attached_runtime" }),
      worldRef: record.bindingRef ?? null,
      gameSessionId: record.gameSessionId ?? null,
      lastReason: record.lastReason,
    });
  };

  return Object.freeze({
    readSetupStatus,
    startAiClient,
    readPresentationState,
    waitForOperationalRuntime,
    pushPlayerActionPolicy,
    isSessionLive: (sessionId: string) => active.get(sessionId)?.phase === "live",
    stopAiClient: async (sessionId: string) => {
      const record = active.get(sessionId);
      if (record === undefined) return;
      active.delete(sessionId);
      if (record.phase !== "failed") void writeStatus(record, "stopped", "stopped");
      await releaseResources(record);
      failOperationalWaiters("activation_aborted");
    },
  });
}

async function awaitManifestWithAbort(
  flow: StardewAttachmentFlow,
  requestId: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<StardewJoinManifest> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (signal.aborted) throw new Error("activation_aborted");
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("stardew_attachment_timeout");
    try {
      return await flow.waitForManifest(requestId, Math.min(2_000, remaining));
    } catch (error) {
      const message = error instanceof Error ? error.message : "stardew_attachment_failed";
      if (message === "stardew_attachment_timeout") {
        await abortableDelay(50, signal);
        continue;
      }
      throw error;
    }
  }
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolveDelay) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolveDelay();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolveDelay();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isIdentifier(value: string): boolean {
  return value.length >= 1 && value.length <= 256 && !value.includes("\0");
}

function isSafeSessionDirectory(root: string, candidate: string): boolean {
  if (!isAbsolute(candidate)) return false;
  const normalized = resolve(candidate);
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return normalized.startsWith(prefix) && normalized.length > prefix.length;
}
