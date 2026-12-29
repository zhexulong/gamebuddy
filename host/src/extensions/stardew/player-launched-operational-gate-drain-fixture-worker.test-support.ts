import { dirname, join } from "node:path";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { GameOperationalGateEvidence } from "../../game-operational-gate-evidence.js";
import type { PlayerLaunchedOperationalGateRuntime } from "./player-launched-companion-target.js";
import { failFixture, writeFixtureOutcome } from "./player-launched-fixture-worker-support.js";

const scenario = process.argv[2] ?? "";
const moduleDirectory = dirname(fileURLToPath(import.meta.url));
async function main(): Promise<void> {
  const calls: string[] = [];
  const counts = { shared: 0, pipe: 0, service: 0, wait: 0 };
  const constructionFailure = new Error("windows_player_launched_service_required");
  let captured:
    | Readonly<{
        sharedGameUsed: boolean;
        artifactRoot: string;
        agentDir: string;
        identityProfilePath: string;
        sessionRoot: string;
        nonceSha256: string | null;
      }>
    | undefined;
  const sharedGame = Object.freeze({ authority: "SEMANTIC" });
  const sharedAuthority = Object.freeze({
    chat: Object.freeze({}),
    game: sharedGame,
    close: async () => {
      counts.shared += 1;
      calls.push("shared");
    },
  });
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
  const runtime: PlayerLaunchedOperationalGateRuntime = Object.freeze({
    piSessionId: "pi-session-fixture",
    gameSessionId: "game-session-fixture",
    activateCommittedIngress: () => {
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
  });
  const manifest = Object.freeze({
    schemaVersion: 2 as const,
    topology: "independent_chat_and_game_surfaces" as const,
    runtimeRoot: "C:\\fixture-runtime",
    principal: Object.freeze({
      continuityId: "continuity_fixture",
      playerId: "player_fixture",
      companionId: "companion_fixture",
    }),
    bootstrapOperationId: "bootstrap_fixture",
    authorityGeneration: 1,
  });
  const operationalNonceSha256 = "a".repeat(64);
  const artifactRoot = "C:\\fixture-generation";
  const target = Object.freeze({
    readSetupStatus: async () => Object.freeze({ ready: false, missing: ["provider"], companion: null }),
    startAiClient: async () => Object.freeze({ ok: false as const, reasonCode: "fixture" }),
    stopAiClient: async () => undefined,
    readPresentationState: () =>
      Object.freeze({
        phase: "idle" as const,
        attached: false,
        generation: 0,
        connectionStatus: "none" as const,
        actionAuthority: "unavailable" as const,
        capability: Object.freeze({ status: "not_measured" as const, reason: "no_attached_runtime" }),
        worldRef: null,
        gameSessionId: null,
        lastReason: "idle",
      }),
    waitForOperationalRuntime: (signal?: AbortSignal): Promise<PlayerLaunchedOperationalGateRuntime> => {
      counts.wait += 1;
      if (scenario === "activation-failure") return Promise.reject(new Error("session_tuple_mismatch"));
      if (scenario === "signal-abort" || scenario === "close-before-live") {
        return new Promise((_resolve, reject) => {
          if (signal?.aborted) {
            reject(new Error("activation_aborted"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new Error("activation_aborted")), { once: true });
        });
      }
      return Promise.resolve(runtime);
    },
  });
  await mock.module(
    pathToFileURL(
      join(
        moduleDirectory,
        "..",
        "..",
        "continuity-semantic-production-coordinator",
        "continuity-semantic-production-coordinator.js",
      ),
    ).href,
    { namedExports: { createSharedSemanticProductionAuthorityFromDeploymentManifest: async () => sharedAuthority } },
  );
  await mock.module(pathToFileURL(join(moduleDirectory, "player-launched-companion-target.js")).href, {
    namedExports: {
      createPlayerLaunchedCompanionTarget: (options: {
        artifactRoot: string;
        agentDir: string;
        identityProfilePath: string;
        sessionRoot: string;
        game: unknown;
        operationalGate?: Readonly<{ nonceSha256: string }>;
      }) => {
        captured = Object.freeze({
          sharedGameUsed: options.game === sharedGame,
          artifactRoot: options.artifactRoot,
          agentDir: options.agentDir,
          identityProfilePath: options.identityProfilePath,
          sessionRoot: options.sessionRoot,
          nonceSha256: options.operationalGate?.nonceSha256 ?? null,
        });
        return target;
      },
    },
  });
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "..", "player-launched-companion-session.js")).href, {
    namedExports: {
      PlayerLaunchedCompanionSessionService: class {
        async close(): Promise<void> {
          counts.service += 1;
          calls.push("service");
        }
      },
    },
  });
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "..", "player-launched-companion-pipe-server.js")).href, {
    namedExports: {
      playerLaunchedDiscoveryPath: (root: string) => join(root, "player-launched-service.json"),
      startPlayerLaunchedCompanionPipeServer: async () => {
        if (scenario === "pipe-start-failure") throw constructionFailure;
        return Object.freeze({
          close: async () => {
            counts.pipe += 1;
            calls.push("pipe");
          },
        });
      },
    },
  });

  const { createPlayerLaunchedOperationalGate } = await import(
    pathToFileURL(join(moduleDirectory, "player-launched-operational-gate.js")).href
  );

  const out: Record<string, unknown> = { scenario, counts, calls };
  try {
    const gate = await createPlayerLaunchedOperationalGate({
      manifest,
      artifactRoot,
      operationalNonceSha256,
    });

    if (scenario === "pipe-start-failure") {
      out.outcome = "unexpected_success";
      await gate.close();
    } else if (scenario === "activation-failure") {
      let error = "";
      try {
        await gate.awaitOperationalLease();
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
      }
      out.outcome = "activation_failure_observed";
      out.errorMessage = error;
      await gate.close();
    } else if (scenario === "signal-abort") {
      const abort = new AbortController();
      const waiting = gate.awaitOperationalLease(abort.signal).then(
        () => Object.freeze({ ok: true as const, message: "" }),
        (caught: unknown) =>
          Object.freeze({ ok: false as const, message: caught instanceof Error ? caught.message : String(caught) }),
      );
      abort.abort();
      const settled = await waiting;
      out.outcome = "aborted";
      out.errorMessage = settled.message;
      await gate.close();
    } else if (scenario === "close-before-live") {
      const waiting = gate.awaitOperationalLease().then(
        () => Object.freeze({ ok: true as const, message: "" }),
        (caught: unknown) =>
          Object.freeze({ ok: false as const, message: caught instanceof Error ? caught.message : String(caught) }),
      );
      await gate.close();
      const settled = await waiting;
      out.outcome = "closed_before_live";
      out.errorMessage = settled.message;
    } else {
      const lease = await gate.awaitOperationalLease();
      let duplicateError = "";
      try {
        await gate.awaitOperationalLease();
      } catch (caught) {
        duplicateError = caught instanceof Error ? caught.message : String(caught);
      }
      out.outcome = "lease_acquired";
      out.leaseShape = Object.freeze({
        piSessionId: lease.piSessionId,
        gameSessionId: lease.gameSessionId,
        hasEvidence: typeof lease.nextOperationalGateEvidence === "function",
      });
      out.duplicateError = duplicateError;
      lease.activateCommittedIngress();
      await lease.dispatchPromptDefinedTask("inspect the chest");
      lease.cancelPromptDefinedTask();
      const projection = await lease.nextOperationalGateEvidence?.();
      out.evidenceProjectionMatched = projection === evidence;
      await lease.close();
      await gate.close();
      const afterClose = { ...counts };
      out.idempotentClose = afterClose.pipe === 1 && afterClose.service === 1 && afterClose.shared === 1;
      out.closeCounts = afterClose;
    }
  } catch (error) {
    out.outcome = "construction_failure";
    out.errorMessage = error instanceof Error ? error.message : String(error);
    out.originalFailure = error === constructionFailure;
  }
  out.captured = captured;
  await writeFixtureOutcome(out);
  process.exit(0);
}

main().catch(failFixture);
