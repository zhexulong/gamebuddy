import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireGameExtensionHostBinding, type GameExtensionOperationalGateLease } from "./extension-host.js";
import { loadInstalledExtensionBindingsFromRoots } from "./extension-loader.js";
import { createKnownSemanticGameProductionAuthorityFromDeploymentManifest } from "./continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";
import { loadHostDeploymentManifest } from "./deployment-manifest.js";
import {
  GAME_OPERATIONAL_GATE_EVIDENCE_SCHEMA,
  type GameOperationalGateEvidence,
  validateGameOperationalGateEvidence,
} from "./game-operational-gate-evidence.js";
import { createProductionGameTaskIngressController } from "./production-game-task-ingress.internal.js";
import { parseSemanticMainCommand } from "./semantic-main-config.js";

// THE KERNEL'S ACTION-POLICY SLOT IS FILLED BY THE OPTIONAL EXTENSION BINDING before the headless gate reaches any of
// its questions. The live materializer entry also installs it, so both the Host entry and the Game runtime share the
// one catalogue binding through the neutral extension boundary (`host/src/extension-host.ts`).

const command = parseSemanticMainCommand(process.argv.slice(2));
if (command.kind === "recover_dead_owner") {
  await recoverDeadOwner(command.deploymentManifestRef, command.operationId);
} else {
  await runOperationalGate(command.deploymentManifestRef, command.operationalNonceSha256);
}

async function emitGameOperationalGateEvidence(
  lease: Readonly<{ piSessionId: string }>,
  nonceSha256: string,
  projectionPromise: Promise<Omit<GameOperationalGateEvidence, "nonceSha256" | "piSessionId">>,
): Promise<void> {
  const projection = await projectionPromise;
  const evidence = validateGameOperationalGateEvidence(
    Object.freeze({ ...projection, nonceSha256, piSessionId: lease.piSessionId }),
  );
  if (evidence === null || evidence.schema !== GAME_OPERATIONAL_GATE_EVIDENCE_SCHEMA) {
    throw new Error("game_operational_gate_evidence_invalid");
  }
  if (typeof process.send !== "function" || !process.send(evidence)) {
    throw new Error("game_operational_gate_evidence_ipc_unavailable");
  }
}

async function recoverDeadOwner(deploymentManifestRef: string, operationId: string): Promise<void> {
  const manifest = await loadHostDeploymentManifest(deploymentManifestRef);
  const game = await createKnownSemanticGameProductionAuthorityFromDeploymentManifest(manifest);
  try {
    await game.recoverDeadOwner({ request: "recover_dead_owner", operationId });
  } finally {
    await game.close();
  }
  process.stdout.write("GameBuddy semantic Game dead-owner recovery completed.\n");
}

/**
 * Headless operational-gate entry. It composes the player-launched Stardew
 * topology over the shared semantic Game authority: the Host publishes the
 * same-user service discovery record, waits for an authenticated Mod
 * `request_session` with `confirmed: true`, and only then exposes the
 * one-shot task-ingress lease. No Player Host, Guardian role, or game process
 * is launched here; the external player-launched game supplies that attach.
 *
 * The entry deliberately imports no bridge client, runtime materializer,
 * Preview, Portfolio, browser composition, or operator selection; the
 * installed optional extension binding owns the Game binding.
 */
async function runOperationalGate(deploymentManifestRef: string, operationalNonceSha256: string): Promise<void> {
  const manifest = await loadHostDeploymentManifest(deploymentManifestRef);
  // The immutable generation root is the artifact root: main.js sits at the
  // generation root and optional installed extensions are discovered from its
  // sibling extensions/ tree or the deployment runtime root.
  const artifactRoot = resolve(dirname(fileURLToPath(import.meta.url)));
  await loadInstalledExtensionBindingsFromRoots([
    join(artifactRoot, "extensions"),
    join(manifest.runtimeRoot, "extensions"),
  ]);
  const extension = requireGameExtensionHostBinding();
  extension.installActionPolicyCatalogue();
  const gate = await extension.createPlayerLaunchedOperationalGate({
    manifest,
    artifactRoot,
    operationalNonceSha256,
  });

  let lease: GameExtensionOperationalGateLease | undefined;
  let taskIngress: ReturnType<typeof createProductionGameTaskIngressController> | undefined;
  let operationalGateEvidencePromise:
    | Promise<Omit<GameOperationalGateEvidence, "nonceSha256" | "piSessionId">>
    | undefined;
  const waitAbort = new AbortController();
  let resolveSignalStop: (() => void) | undefined;
  const signalStop = new Promise<void>((resolveStop) => {
    resolveSignalStop = resolveStop;
  });
  const stop = (): void => {
    waitAbort.abort();
    taskIngress?.close();
    try {
      lease?.cancelPromptDefinedTask();
    } catch {
      // A stopped lease may already have lost its runtime; the stop still settles.
    }
    resolveSignalStop?.();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  let primaryError: unknown;
  try {
    try {
      lease = await gate.awaitOperationalLease(waitAbort.signal);
    } catch (error) {
      if (waitAbort.signal.aborted) return;
      throw error;
    }
    if (waitAbort.signal.aborted) return;
    // Arm durable enter/ingress: the operational lease releases its committed
    // ingress only now, after the confirmed player-launched attach completed.
    lease.activateCommittedIngress();
    if (
      typeof process.send !== "function" ||
      process.connected !== true ||
      lease.nextOperationalGateEvidence === undefined
    ) {
      throw new Error("game_operational_gate_evidence_unavailable");
    }
    operationalGateEvidencePromise = lease.nextOperationalGateEvidence();
    taskIngress = createProductionGameTaskIngressController({
      nonceSha256: operationalNonceSha256,
      gameSessionId: lease.gameSessionId,
      piSessionId: lease.piSessionId,
      dispatchTask: lease.dispatchPromptDefinedTask,
    });
    // Readiness is not visible to the parent until the Node IPC send callback
    // succeeds; a task received during this barrier is fatal, never queued.
    await taskIngress.start();

    const completeTask = (async () => {
      await taskIngress!.task;
      await emitGameOperationalGateEvidence(
        { piSessionId: lease!.piSessionId },
        operationalNonceSha256,
        operationalGateEvidencePromise!,
      );
    })();
    let signalObserved = false;
    const observedSignalStop = signalStop.then(() => {
      signalObserved = true;
    });
    try {
      await Promise.race([taskIngress.fatal, completeTask, observedSignalStop]);
    } finally {
      if (signalObserved || taskIngress.state() === "closing") {
        taskIngress.close();
        lease.cancelPromptDefinedTask();
      }
    }
    if (!signalObserved) await signalStop;
  } catch (error) {
    primaryError = error;
  } finally {
    try {
      await lease?.close();
    } catch (error) {
      if (primaryError === undefined) primaryError = error;
    }
    try {
      await gate.close();
    } catch (error) {
      if (primaryError === undefined) primaryError = error;
    }
  }
  if (primaryError !== undefined) throw primaryError;
}
