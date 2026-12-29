import { join } from "node:path";

import { createSharedSemanticProductionAuthorityFromDeploymentManifest } from "../../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import type { GameOperationalGateEvidence } from "../../game-operational-gate-evidence.js";
import {
  playerLaunchedDiscoveryPath,
  startPlayerLaunchedCompanionPipeServer,
} from "../../player-launched-companion-pipe-server.js";
import { PlayerLaunchedCompanionSessionService } from "../../player-launched-companion-session.js";
import { resolveRuntimePaths } from "../../runtime-identity.js";
import {
  createPlayerLaunchedCompanionTarget,
  type PlayerLaunchedOperationalGateRuntime,
} from "./player-launched-companion-target.js";

/**
 * Composition-only one-shot operational lease for the headless gate over the
 * player-launched Stardew topology. It exposes no installation, bridge, process,
 * session, or browser admission surface — only the narrow task-ingress faces
 * `createProductionGameTaskIngressController` consumes.
 */
export type PlayerLaunchedOperationalGateLease = PlayerLaunchedOperationalGateRuntime &
  Readonly<{
    close(): Promise<void>;
  }>;

/**
 * Headless owner of the player-launched Game attachment. The Host publishes
 * the same-user service discovery record and waits for an authenticated Mod
 * `request_session` with `confirmed: true`; it never launches a game or a
 * Player Host/Guardian role on its own.
 */
export type PlayerLaunchedOperationalGate = Readonly<{
  awaitOperationalLease(signal?: AbortSignal): Promise<PlayerLaunchedOperationalGateLease>;
  close(): Promise<void>;
}>;

export type PlayerLaunchedOperationalGateOptions = Readonly<{
  manifest: HostDeploymentManifest;
  artifactRoot: string;
  operationalNonceSha256: string;
}>;

export async function createPlayerLaunchedOperationalGate(
  options: PlayerLaunchedOperationalGateOptions,
): Promise<PlayerLaunchedOperationalGate> {
  const { manifest, artifactRoot, operationalNonceSha256 } = options;
  const shared = await createSharedSemanticProductionAuthorityFromDeploymentManifest(manifest);
  const shutdownAbort = new AbortController();
  let service: PlayerLaunchedCompanionSessionService | undefined;
  let pipeServer: Awaited<ReturnType<typeof startPlayerLaunchedCompanionPipeServer>> | undefined;
  let closePromise: Promise<void> | undefined;
  let closing = false;

  const shutdown = (): Promise<void> => {
    closing = true;
    shutdownAbort.abort();
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      let failure: unknown;
      const closeStep = async (work: () => Promise<void>): Promise<void> => {
        try {
          await work();
        } catch (error) {
          if (failure === undefined) failure = error;
        }
      };
      if (pipeServer !== undefined) {
        const current = pipeServer;
        pipeServer = undefined;
        await closeStep(() => current.close());
      }
      if (service !== undefined) {
        const current = service;
        service = undefined;
        await closeStep(() => current.close());
      }
      await closeStep(() => shared.close());
      if (failure !== undefined) throw failure;
    })();
    return closePromise;
  };

  try {
    const runtimePaths = resolveRuntimePaths(manifest.principal, manifest.runtimeRoot);
    const sessionRoot = join(manifest.runtimeRoot, "player-launched-sessions");
    const target = createPlayerLaunchedCompanionTarget({
      manifest,
      artifactRoot,
      agentDir: runtimePaths.agentDir,
      identityProfilePath: runtimePaths.identityProfilePath,
      sessionRoot,
      game: shared.game,
      operationalGate: Object.freeze({ nonceSha256: operationalNonceSha256 }),
    });
    const createdService = new PlayerLaunchedCompanionSessionService({ sessionRoot, target });
    service = createdService;
    pipeServer = await startPlayerLaunchedCompanionPipeServer(createdService, {
      discoveryPath: playerLaunchedDiscoveryPath(manifest.runtimeRoot),
    });

    const createLease = (runtime: PlayerLaunchedOperationalGateRuntime): PlayerLaunchedOperationalGateLease => {
      let runtimeClosed = false;
      const requireRuntime = (): PlayerLaunchedOperationalGateRuntime => {
        if (runtimeClosed) throw new Error("player_launched_operational_lease_unavailable");
        return runtime;
      };
      return Object.freeze({
        piSessionId: runtime.piSessionId,
        gameSessionId: runtime.gameSessionId,
        activateCommittedIngress: (): void => {
          requireRuntime().activateCommittedIngress();
        },
        dispatchPromptDefinedTask: async (task: string): Promise<void> => {
          await requireRuntime().dispatchPromptDefinedTask(task);
        },
        cancelPromptDefinedTask: (): void => {
          requireRuntime().cancelPromptDefinedTask();
        },
        ...(runtime.nextOperationalGateEvidence === undefined
          ? {}
          : {
              nextOperationalGateEvidence: (): Promise<
                Omit<GameOperationalGateEvidence, "nonceSha256" | "piSessionId">
              > => requireRuntime().nextOperationalGateEvidence!(),
            }),
        close: async (): Promise<void> => {
          runtimeClosed = true;
          await shutdown();
        },
      });
    };

    let leaseClaimed = false;
    return Object.freeze({
      awaitOperationalLease: async (signal?: AbortSignal): Promise<PlayerLaunchedOperationalGateLease> => {
        if (closing) throw new Error("player_launched_operational_gate_closing");
        if (leaseClaimed) throw new Error("player_launched_operational_gate_lease_already_claimed");
        leaseClaimed = true;
        const waitAbort = new AbortController();
        const abortWait = (): void => waitAbort.abort();
        if (signal?.aborted || shutdownAbort.signal.aborted) waitAbort.abort();
        signal?.addEventListener("abort", abortWait, { once: true });
        shutdownAbort.signal.addEventListener("abort", abortWait, { once: true });
        try {
          const runtime = await target.waitForOperationalRuntime(waitAbort.signal);
          return createLease(runtime);
        } finally {
          signal?.removeEventListener("abort", abortWait);
          shutdownAbort.signal.removeEventListener("abort", abortWait);
        }
      },
      close: shutdown,
    });
  } catch (error) {
    try {
      await shutdown();
    } catch {
      // Preserve the construction failure.
    }
    throw error;
  }
}
