import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import type { GameOperationalGateEvidence } from "../../game-operational-gate-evidence.js";
import { publishStardewReadyInstallationRegistration } from "../../games/stardew/stardew-installation-registration.internal.js";
import { bindWindowsStaleLockReclaimer } from "../../path-lock.js";
import {
  createPersistentWindowsStaleLockHelperChild,
  createTestWindowsStaleLockReclaimer,
} from "../../windows-stale-lock-reclaimer/index.test-support.js";
import { canonicalTestRoot } from "../../test-support/canonical-test-root.test-support.js";
import { failFixture, writeFixtureOutcome } from "./player-launched-fixture-worker-support.js";

const scenario = process.argv[2] ?? "operational";
const moduleDirectory = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  const calls: string[] = [];
  const actionPolicyPushes: unknown[] = [];
  const captured: {
    materializerOptions: unknown;
    runtime: Record<string, unknown> | undefined;
    activationCalls: number;
    targetLaunchCwd: string | undefined;
    stagedModFiles: readonly string[] | undefined;
    stagedManifest: string | undefined;
  } = {
    materializerOptions: undefined,
    runtime: undefined,
    activationCalls: 0,
    targetLaunchCwd: undefined,
    stagedModFiles: undefined,
    stagedManifest: undefined,
  };
  const evidence = Object.freeze({
    schema: "gamebuddy-game-operational-gate-evidence/v2",
    surface: "game",
    capabilityRevision: 1,
    capabilityCount: 2,
    transitions: Object.freeze({
      count: 2,
      distinctActionCount: 2,
      freshObservationCount: 2,
      allPostconditionsObserved: true,
    }),
    terminalState: "completed",
    stopSettled: true,
  }) as Omit<GameOperationalGateEvidence, "nonceSha256" | "piSessionId">;
  const previousSystemRoot = process.env.SystemRoot;
  const previousWindir = process.env.WINDIR;
  process.env.SystemRoot = process.env.SystemRoot ?? "C:\\Windows";
  process.env.WINDIR = process.env.WINDIR ?? "C:\\Windows";
  const lease = {
    piSessionId: "pi-session-fixture",
    gameSessionId: "game-session-fixture",
    host: { attachVoiceStopper: async () => undefined },
    lifecycleSnapshot: () => ({
      availability: "available",
      freshness: "current",
      availableCapabilities: { count: 2 },
    }),
    activateCommittedIngress: () => {
      captured.activationCalls += 1;
      calls.push("activate");
    },
    dispatchPromptDefinedTask: async (task: string) => {
      calls.push(`dispatch:${task}`);
    },
    cancelPromptDefinedTask: () => {
      calls.push("cancel");
    },
    nextOperationalGateEvidence: async () => {
      calls.push("evidence");
      return evidence;
    },
  };
  const facade = {
    authority: "SEMANTIC" as const,
    runEnter: async () => lease,
    recoverDeadOwner: async () => undefined,
    pushActionPolicy: (policy: unknown) => {
      actionPolicyPushes.push(policy);
      return true;
    },
    pushBehaviourHooks: () => false,
    close: async () => {
      calls.push("facade_close");
    },
  };
  const material = Object.freeze({
    sessionId: "session-fixture",
    sessionDirectory: "",
    sessionToken: "token-fixture-000000000000",
    launchGeneration: "generation-fixture",
    companionId: "companion-fixture",
    farmhandName: "Fixture",
    favoriteThing: "Companion",
    integrationVersion: "0.1.0",
    saveId: "save-fixture",
    worldId: "world-fixture",
    playerId: "player-fixture",
  });
  const root = await canonicalTestRoot("gamebuddy-player-launched-target-");
  const sessionRoot = join(root, "player-launched-sessions");
  const sessionDirectory = join(sessionRoot, "sessions", "session-fixture");
  await mkdir(sessionDirectory, { recursive: true });
  await writeFile(
    join(sessionDirectory, "stardew-ai-client-status.json"),
    `${JSON.stringify({ stage: "ready", reasonCode: "" })}\n`,
    "utf8",
  );
  const fixturePackageRoot = join(root, "published-mod-package");
  await mkdir(fixturePackageRoot, { recursive: true });
  const fixtureManifest = JSON.stringify({
    Name: "GameBuddy",
    Author: "GameBuddy contributors",
    UniqueID: "zhexulong.GameBuddy",
    Version: "0.1.0",
    EntryDll: "GameBuddy.Stardew.dll",
  });
  const fixturePackageEntries = Object.freeze(["GameBuddy.Stardew.dll", "manifest.json"]);
  const fixturePackageBytes: Record<string, string> = {
    "GameBuddy.Stardew.dll": "fixture-dll-bytes",
    "manifest.json": fixtureManifest,
  };
  const fixturePackageDigests: Record<string, string> = {};
  for (const entry of fixturePackageEntries) {
    await writeFile(join(fixturePackageRoot, entry), fixturePackageBytes[entry]!, "utf8");
    fixturePackageDigests[entry] = createHash("sha256").update(fixturePackageBytes[entry]!).digest("hex");
  }
  const fixturePackage = Object.freeze({
    root: fixturePackageRoot,
    entries: fixturePackageEntries,
    digests: Object.freeze(
      scenario === "staged-package-integrity-failure"
        ? {
            ...fixturePackageDigests,
            "GameBuddy.Stardew.dll": createHash("sha256").update("not-the-shipped-bytes").digest("hex"),
          }
        : fixturePackageDigests,
    ),
    uniqueId: "zhexulong.GameBuddy",
    version: "0.1.0",
  });
  const registeredInstallRoot = join(root, "Stardew Valley");
  if (scenario === "registration-choice") {
    bindWindowsStaleLockReclaimer(createTestWindowsStaleLockReclaimer(simulatedLockHelper));
    await publishStardewReadyInstallationRegistration(root, null, registeredInstallRoot, 0);
  }
  const materialWithDirectory = Object.freeze({ ...material, sessionDirectory });

  await mock.module(
    pathToFileURL(join(moduleDirectory, "..", "..", "games", "stardew", "stardew-mod-action-policy-projection.js"))
      .href,
    {
      namedExports: {
        projectStardewModActionPolicy: () => ({
          WindowMode: "Windowed",
          DeniedActions: [],
          DeniedActionFamilies: [],
          AdvanceDayMinimumOnlineFarmers: 0,
          PresentationLocale: "en-US",
        }),
      },
    },
  );
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "..", "settings", "player-preference-store.js")).href, {
    namedExports: { resolveCompanionLocale: async () => "en-US" },
  });
  await mock.module(
    pathToFileURL(join(moduleDirectory, "..", "..", "games", "stardew", "stardew-player-settings.js")).href,
    {
      namedExports: {
        StardewPlayerSettingsStore: class {
          async read(): Promise<Record<string, unknown>> {
            return Object.freeze({});
          }
        },
      },
    },
  );
  await mock.module(
    pathToFileURL(join(moduleDirectory, "..", "..", "games", "stardew", "stardew-attachment.js")).href,
    {
      namedExports: {
        StardewAttachmentFlow: class {
          async readLiveSession(): Promise<Record<string, unknown>> {
            return {
              saveId: material.saveId,
              worldId: material.worldId,
              hostPlayerId: material.playerId,
              launchGeneration: material.launchGeneration,
              integrationVersion: material.integrationVersion,
              cabins: [
                {
                  cabinId: "cabin-1",
                  ownerFarmhandId: "",
                  boundCompanionId: material.companionId,
                  isBusy: false,
                },
              ],
            };
          }
          async verifyCabinChoice(): Promise<Record<string, unknown>> {
            return Object.freeze({});
          }
          async confirmAndRequest(): Promise<string> {
            return "request-fixture";
          }
          async waitForManifest(): Promise<Record<string, unknown>> {
            return {
              saveId: material.saveId,
              worldId: material.worldId,
              companionId: material.companionId,
              integrationVersion: material.integrationVersion,
            };
          }
        },
      },
    },
  );
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "..", "identity-profile.js")).href, {
    namedExports: {
      readIdentityProfile: async () => Object.freeze({ identity: Object.freeze({ name: "Fixture" }) }),
    },
  });
  const deploymentUrl = pathToFileURL(join(moduleDirectory, "..", "..", "stardew-game-install", "deployment.js")).href;
  const actualDeployment = await import(deploymentUrl);
  await mock.module(deploymentUrl, {
    namedExports: {
      ...actualDeployment,
      readStardewCompanionModPackage: async () => fixturePackage,
    },
  });
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "..", "stardew-game-install", "discovery.js")).href, {
    namedExports: {
      STARDEW_SMAPI_EXECUTABLE_FILE: "StardewModdingAPI.exe",
      probeStardewGameRoot: async () => Object.freeze({ readable: true, gameExecutable: true, smapi: true }),
      discoverStardewGameInstallation: async () =>
        scenario === "activation-failure"
          ? Object.freeze({ kind: "not_found" as const })
          : scenario === "registration-choice"
            ? Object.freeze({
                kind: "choice_required" as const,
                installations: Object.freeze([]),
                diagnostics: Object.freeze([]),
              })
            : Object.freeze({
                kind: "found" as const,
                installation: Object.freeze({
                  smapiExecutable: "C:\\fixture\\StardewModdingAPI.exe",
                  installRoot: root,
                }),
              }),
    },
  });
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "..", "tavern", "connection-service.js")).href, {
    namedExports: {
      createTavernConnectionService: () => ({
        read: async () => ({ active: null }),
        close: async () => undefined,
      }),
    },
  });
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "..", "player-launched-ai-client-containment.js")).href, {
    namedExports: {
      startContainedPlayerLaunchedAiClient: async (options: { cwd?: string; args?: readonly string[] }) => {
        captured.targetLaunchCwd = options.cwd;
        const modsIndex = options.args?.indexOf("--mods-path") ?? -1;
        const modsPath = modsIndex >= 0 ? options.args?.[modsIndex + 1] : undefined;
        if (modsPath !== undefined) {
          const modDirectory = join(modsPath, "GameBuddy");
          captured.stagedModFiles = await readdir(modDirectory);
          captured.stagedManifest = await readFile(join(modDirectory, "manifest.json"), "utf8");
        }
        return Object.freeze({
          pid: 1234,
          creationDate: "fixture",
          stop: async () => {
            calls.push("ai_stop");
          },
        });
      },
    },
  });
  await mock.module(pathToFileURL(join(moduleDirectory, "player-launched-world-binding.js")).href, {
    namedExports: {
      ensurePlayerLaunchedWorldBinding: async () =>
        Object.freeze({
          gameSessionId: "game-session-fixture",
          bindingRef: "pl1_fixture",
          continuityIdentityId: null,
          resumed: false,
        }),
    },
  });
  await mock.module(
    pathToFileURL(join(moduleDirectory, "stardew-owned-farmhand-game-session-materializer.internal.js")).href,
    {
      namedExports: {
        createStardewOwnedFarmhandGameSessionMaterializer: (
          _manifest: unknown,
          _game: unknown,
          materializerOptions: unknown,
        ) => {
          captured.materializerOptions = materializerOptions;
          return Object.freeze({
            materialize: async () => facade,
          });
        },
      },
    },
  );

  const { createPlayerLaunchedCompanionTarget } = await import(
    pathToFileURL(join(moduleDirectory, "player-launched-companion-target.js")).href
  );

  const out: Record<string, unknown> = { scenario, calls };
  try {
    const manifest: HostDeploymentManifest = Object.freeze({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot: root,
      principal: Object.freeze({
        continuityId: "continuity-fixture",
        playerId: "player-fixture",
        companionId: "companion-fixture",
      }),
      bootstrapOperationId: "bootstrap-fixture",
      authorityGeneration: 1,
    });
    const target = createPlayerLaunchedCompanionTarget({
      manifest,
      artifactRoot: root,
      agentDir: join(root, "agent"),
      identityProfilePath: join(root, "identity-profile.json"),
      sessionRoot,
      game: Object.freeze({ authority: "SEMANTIC" }) as never,
      ...(scenario === "desktop" ? {} : { operationalGate: Object.freeze({ nonceSha256: "a".repeat(64) }) }),
    });

    if (scenario === "registration-choice") {
      const waiting = target.waitForOperationalRuntime().then(
        () => Object.freeze({ ok: true as const, message: "" }),
        (error: unknown) =>
          Object.freeze({ ok: false as const, message: error instanceof Error ? error.message : String(error) }),
      );
      const started = await target.startAiClient(materialWithDirectory);
      const settled = await waiting;
      out.started = started.ok;
      out.waitOutcome = settled;
      out.phaseWhileLive = target.readPresentationState().phase;
      out.targetLaunchCwd = captured.targetLaunchCwd;
      await target.stopAiClient(materialWithDirectory.sessionId);
    } else if (scenario === "activation-failure") {
      const waiting = target.waitForOperationalRuntime().then(
        () => Object.freeze({ ok: true as const, message: "" }),
        (error: unknown) =>
          Object.freeze({ ok: false as const, message: error instanceof Error ? error.message : String(error) }),
      );
      const started = await target.startAiClient(materialWithDirectory);
      const settled = await waiting;
      out.started = started.ok;
      out.waitOutcome = settled;
      let second = "";
      try {
        await target.waitForOperationalRuntime();
      } catch (error) {
        second = error instanceof Error ? error.message : String(error);
      }
      out.secondWaitError = second;
      out.activationCalls = captured.activationCalls;
      out.materializerOptions = captured.materializerOptions;
    } else if (scenario === "staged-package-integrity-failure") {
      const waiting = target.waitForOperationalRuntime().then(
        () => Object.freeze({ ok: true as const, message: "" }),
        (error: unknown) =>
          Object.freeze({ ok: false as const, message: error instanceof Error ? error.message : String(error) }),
      );
      const started = await target.startAiClient(materialWithDirectory);
      const settled = await waiting;
      out.started = started.ok;
      out.waitOutcome = settled;
      out.aiClientProfileExists = existsSync(join(sessionDirectory, "ai-client"));
    } else if (scenario === "desktop") {
      const waiting = target.waitForOperationalRuntime().then(
        () => Object.freeze({ ok: true as const, message: "" }),
        (error: unknown) =>
          Object.freeze({ ok: false as const, message: error instanceof Error ? error.message : String(error) }),
      );
      const started = await target.startAiClient(materialWithDirectory);
      const settled = await waiting;
      let live = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (target.readPresentationState().phase === "live") {
          live = true;
          break;
        }
        await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 20));
      }
      out.started = started.ok;
      out.waitOutcome = settled;
      out.live = live;
      out.activationCalls = captured.activationCalls;
      out.materializerOptions = captured.materializerOptions;
      const policy = { deniedActions: ["eat"], deniedActionFamilies: ["farming_crops"] };
      out.pushWhileLive = target.pushPlayerActionPolicy(policy);
      out.pushedPolicies = actionPolicyPushes;
      await target.stopAiClient(materialWithDirectory.sessionId);
      out.pushAfterStop = target.pushPlayerActionPolicy(policy);
    } else {
      const waiting = target.waitForOperationalRuntime();
      const started = await target.startAiClient(materialWithDirectory);
      const runtime = await waiting;
      out.started = started.ok;
      out.activationBeforeLease = captured.activationCalls;
      out.runtimeShape = Object.freeze({
        piSessionId: runtime.piSessionId,
        gameSessionId: runtime.gameSessionId,
        hasEvidence: typeof runtime.nextOperationalGateEvidence === "function",
      });
      runtime.activateCommittedIngress();
      out.activationAfterRelease = captured.activationCalls;
      await runtime.dispatchPromptDefinedTask("inspect the chest");
      runtime.cancelPromptDefinedTask();
      out.projectionMatched = (await runtime.nextOperationalGateEvidence?.()) === evidence;
      out.phaseWhileLive = target.readPresentationState().phase;
      await target.stopAiClient(materialWithDirectory.sessionId);
      let afterStop = "";
      try {
        runtime.cancelPromptDefinedTask();
      } catch (error) {
        afterStop = error instanceof Error ? error.message : String(error);
      }
      out.afterStopError = afterStop;
      out.activationCalls = captured.activationCalls;
      out.materializerOptions = captured.materializerOptions;
    }
  } catch (error) {
    out.outcome = "failure";
    out.errorMessage = error instanceof Error ? error.message : String(error);
  } finally {
    if (previousSystemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = previousSystemRoot;
    if (previousWindir === undefined) delete process.env.WINDIR;
    else process.env.WINDIR = previousWindir;
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
  }
  out.stagedModFiles = captured.stagedModFiles;
  out.stagedManifest = captured.stagedManifest;
  await writeFixtureOutcome(out);
  process.exit(0);
}

/** Minimal stale-lock helper process so the real registration producer can release its lock. */
function simulatedLockHelper() {
  return createPersistentWindowsStaleLockHelperChild(async (request) => {
    const lockPath = resolve(request.root, ...request.segments);
    try {
      const owner = JSON.parse(await readFile(lockPath, "utf8")) as Readonly<{ token?: unknown }>;
      if (request.operation === "release_owned_lock" && owner.token === request.token) {
        await rm(lockPath, { force: true });
        return "released";
      }
      return "kept_token_mismatch";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "kept_not_regular";
    }
  });
}

main().catch(failFixture);
