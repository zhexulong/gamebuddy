import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

import { discoverStardewGameInstallation } from "../../stardew-game-install/discovery.js";
import { readStardewCompanionModPackage } from "../../stardew-game-install/deployment.js";
import { readIdentityProfile } from "../../identity-profile.js";
import { createTavernConnectionService } from "../../tavern/connection-service.js";
import { StardewAttachmentFlow } from "../../games/stardew/stardew-attachment.js";
import type {
  PlayerLaunchedAiClientMaterial,
  PlayerLaunchedCompanionTarget,
  PlayerLaunchedSetupStatus,
} from "../../player-launched-companion-session.js";
import {
  startContainedPlayerLaunchedAiClient,
  type ContainedPlayerLaunchedAiClient,
} from "../../player-launched-ai-client-containment.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";

export type PlayerLaunchedCompanionTargetOptions = Readonly<{
  manifest: HostDeploymentManifest;
  artifactRoot: string;
  agentDir: string;
  identityProfilePath: string;
  sessionRoot: string;
}>;

type ActiveClient = {
  readonly sessionId: string;
  readonly material: PlayerLaunchedAiClientMaterial;
  readonly profileRoot: string;
  readonly launch: ContainedPlayerLaunchedAiClient;
  readonly abort: AbortController;
  attached: boolean;
  lastAttachReason: string;
};

const INTEGRATION_VERSION = "0.1.0";
const FAVORITE_THING = "Companion";
const ATTACH_RETRY_MS = 250;
const ATTACH_WINDOW_MS = 180_000;

export function createPlayerLaunchedCompanionTarget(
  options: PlayerLaunchedCompanionTargetOptions,
): PlayerLaunchedCompanionTarget {
  const sessionRoot = resolve(options.sessionRoot);
  const active = new Map<string, ActiveClient>();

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
      // No identity profile yet: the Mod's own default display name applies.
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

  const stopClient = async (record: ActiveClient): Promise<void> => {
    active.delete(record.sessionId);
    record.abort.abort();
    await record.launch.stop().catch(() => undefined);
    await rm(record.profileRoot, { recursive: true, force: true }).catch(() => undefined);
  };

  const startAiClient = async (
    material: PlayerLaunchedAiClientMaterial,
  ): Promise<Readonly<{ ok: true } | { ok: false; reasonCode: string }>> => {
    if (active.has(material.sessionId)) return Object.freeze({ ok: false, reasonCode: "session_already_active" });
    if (!isSafeSessionDirectory(sessionRoot, material.sessionDirectory))
      return Object.freeze({ ok: false, reasonCode: "session_directory_invalid" });
    if (!isIdentifier(material.sessionToken) || !isIdentifier(material.companionId))
      return Object.freeze({ ok: false, reasonCode: "session_material_invalid" });
    let profileRoot = "";
    let launch: ContainedPlayerLaunchedAiClient | undefined;
    try {
      const resolution = await discoverStardewGameInstallation();
      if (resolution.kind === "choice_required")
        return Object.freeze({ ok: false, reasonCode: "game_installation_choice_required" });
      if (resolution.kind === "not_found")
        return Object.freeze({ ok: false, reasonCode: "game_installation_not_found" });
      const smapiExecutable = resolution.installation.smapiExecutable;
      if (smapiExecutable === null) return Object.freeze({ ok: false, reasonCode: "smapi_not_installed" });
      const pkg = await readStardewCompanionModPackage(options.artifactRoot);
      profileRoot = join(resolve(material.sessionDirectory), "ai-client");
      const modDir = join(profileRoot, "Mods", "GameBuddy");
      await rm(profileRoot, { recursive: true, force: true });
      await mkdir(modDir, { recursive: true });
      for (const entry of pkg.entries) {
        const destination = join(modDir, entry);
        await mkdir(dirname(destination), { recursive: true });
        await copyFile(join(pkg.root, entry), destination);
      }
      const manifestPath = join(resolve(material.sessionDirectory), "stardew-farmhand-manifest.json");
      await writeFile(
        join(modDir, "config.json"),
        `${JSON.stringify({
          EnableLocalBridge: false,
          WindowMode: "background",
          DeniedActions: [],
          DeniedActionFamilies: [],
          FarmhandProvisioner: {
            Enable: true,
            ManifestPath: manifestPath,
            SessionToken: material.sessionToken,
            IntegrationVersion: material.integrationVersion,
            TimeoutSeconds: 45,
          },
        })}\n`,
        { encoding: "utf8", flag: "wx" },
      );
      const environment: Record<string, string> = {
        GAMEBUDDY_STARDEW_LAUNCH_GENERATION: material.launchGeneration,
      };
      for (const name of ["SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE"]) {
        const value = process.env[name];
        if (typeof value === "string" && value.length > 0 && !value.includes("\0")) environment[name] = value;
      }
      if (environment.SystemRoot === undefined || environment.WINDIR === undefined)
        return Object.freeze({ ok: false, reasonCode: "child_environment_unavailable" });
      launch = await startContainedPlayerLaunchedAiClient({
        executable: smapiExecutable,
        args: ["--mods-path", join(profileRoot, "Mods")],
        cwd: resolution.installation.installRoot,
        environment,
      });
      const record: ActiveClient = {
        sessionId: material.sessionId,
        material,
        profileRoot,
        launch,
        abort: new AbortController(),
        attached: false,
        lastAttachReason: "attach_pending",
      };
      active.set(material.sessionId, record);
      void runAttachment(record).catch(() => undefined);
      return Object.freeze({ ok: true });
    } catch {
      if (launch !== undefined) await launch.stop().catch(() => undefined);
      if (profileRoot.length > 0) await rm(profileRoot, { recursive: true, force: true }).catch(() => undefined);
      return Object.freeze({ ok: false, reasonCode: "ai_client_stage_or_launch_failed" });
    }
  };

  const runAttachment = async (record: ActiveClient): Promise<void> => {
    const flow = new StardewAttachmentFlow({
      sessionDirectory: resolve(record.material.sessionDirectory),
      sessionToken: record.material.sessionToken,
      companionId: record.material.companionId,
    });
    const deadline = Date.now() + ATTACH_WINDOW_MS;
    while (!record.abort.signal.aborted && active.get(record.sessionId) === record && Date.now() < deadline) {
      try {
        const session = await flow.readLiveSession();
        if (session.integrationVersion !== record.material.integrationVersion)
          throw new Error("integration_version_mismatch");
        const chosen =
          session.cabins.find((cabin) => cabin.boundCompanionId === record.material.companionId) ??
          session.cabins.find(
            (cabin) => cabin.boundCompanionId === "" && cabin.ownerFarmhandId === "" && !cabin.isBusy,
          );
        if (chosen === undefined) {
          record.lastAttachReason = "cabin_not_ready";
        } else {
          const choice = await flow.verifyCabinChoice(chosen.cabinId, session.launchGeneration);
          const requestId = await flow.confirmAndRequest(choice, {
            confirmed: true,
            expectedFarmhandId: chosen.ownerFarmhandId,
          });
          await flow.waitForManifest(requestId, 45_000);
          record.attached = true;
          return;
        }
      } catch (error) {
        record.lastAttachReason = error instanceof Error ? error.message.slice(0, 96) : "attach_failed";
      }
      await new Promise<void>((resolveDelay) => {
        const timer = setTimeout(() => {
          record.abort.signal.removeEventListener("abort", onAbort);
          resolveDelay();
        }, ATTACH_RETRY_MS);
        const onAbort = (): void => {
          clearTimeout(timer);
          resolveDelay();
        };
        record.abort.signal.addEventListener("abort", onAbort, { once: true });
      });
    }
  };

  return Object.freeze({
    readSetupStatus,
    startAiClient,
    stopAiClient: async (sessionId: string) => {
      const record = active.get(sessionId);
      if (record !== undefined) await stopClient(record);
    },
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
