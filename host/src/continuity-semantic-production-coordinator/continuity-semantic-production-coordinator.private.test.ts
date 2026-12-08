import assert from "node:assert/strict";
import { type ChildProcess, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import test, { before } from "node:test";
import { fileURLToPath } from "node:url";
import { createUnmountedDialogueSemanticFacade } from "../continuity-semantic-deployment-composition/continuity-semantic-deployment-composition.js";
import {
  createCanonicalProductionAuthorityAdmission,
  provisionFreshProductionContinuity,
} from "../continuity-semantic-provisioning/continuity-semantic-provisioning.internal.js";
import {
  mintGameSessionWorldBindingSlotLeaseVerdict,
  openProductionContinuityStore,
  type ProductionBootstrapInput,
  type ProductionChatCatalog,
  type ProductionChatRuntimeOwner,
  type ProductionChatRuntimeRequest,
  type ProductionGameSessionWorldBindingSlotReleaseInput,
  type ProductionGameSessionWorldBindingSlotReleaseProof,
  productionGameSessionWorldBindingSlotLeaseVerdict,
  type TavernExactContentReceipt,
} from "../continuity-semantic-store/continuity-semantic-production-store.js";
import { loadHostDeploymentManifest } from "../deployment-manifest.js";
import { canonicalTestRootSync } from "../test-support/canonical-test-root.test-support.js";
import { readSourceShape } from "../test-support/source-shape.test-support.js";
import { bindVerifiedWindowsLockReclaimerForTest } from "../test-support/windows-lock-reclaimer.test-support.js";
import { createManifestDerivedInitialChatExactContentPort } from "../tavern/initial-chat-exact-content-port.js";
import { authorityRootMutexName } from "../windows-partition-mutex.js";
import * as internalCoordinator from "./continuity-semantic-production-coordinator.internal.js";
import { createInitialChatResumeSemanticProductionAuthorityFromDeploymentManifest } from "./continuity-semantic-production-coordinator.internal.js";
import * as publicCoordinator from "./continuity-semantic-production-coordinator.js";
import {
  createKnownSemanticChatRuntimeProductionAuthorityFromDeploymentManifest,
  createKnownSemanticGameProductionAuthorityFromDeploymentManifest,
  type SemanticGameProductionAuthority,
} from "./continuity-semantic-production-coordinator.js";
import { createTestSemanticChatRuntimeCoordinator } from "./continuity-semantic-production-coordinator.test-support.js";

// The compiled test artifact is not a production artifact, so this suite binds the test-only Windows lock reclaimer
// every durable write in it releases through - and proves the release before the first fixture runs, because a suite
// whose correctness depends on who launched it fails from a release deep inside a fixture instead of here.
before(async () => {
  await bindVerifiedWindowsLockReclaimerForTest("continuity-semantic-production-coordinator.private.test");
});

const principal = Object.freeze({ continuityId: "continuity_01", companionId: "companion_01", playerId: "player_01" });
function cleanup(root: string): void {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    /* Windows SQLite cleanup is best effort */
  }
}
const PROCESS_TIMEOUT_MS = 30_000;
const timeout = (ms = PROCESS_TIMEOUT_MS) =>
  new Promise<never>((_resolve, reject) =>
    setTimeout(() => reject(new Error("semantic_known_game_process_timeout")), ms),
  );
type WorkerReply = Readonly<{
  type: "ready" | "prepared" | "rejected" | "terminalized" | "closed" | "fatal";
  code?: string;
}>;
async function next(child: ChildProcess): Promise<WorkerReply> {
  return Promise.race([once(child, "message").then(([message]) => message as WorkerReply), timeout()]);
}
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null && child.connected) {
    // Cleanup owns only the process, not its semantic lifecycle; an already
    // exited IPC pipe is expected after a rejected independent admission.
    child.send({ type: "close" }, (error) => {
      if (error && (error as NodeJS.ErrnoException).code !== "EPIPE") process.emitWarning(error);
    });
  }
  await Promise.race([
    once(child, "exit").then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 1_000)),
  ]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}
function worker(): ChildProcess {
  return fork(
    join(dirname(fileURLToPath(import.meta.url)), "..", "test-fixtures", "semantic-known-game-process-worker.js"),
    { stdio: ["ignore", "ignore", "ignore", "ipc"] },
  );
}
function initialChatWorker(mode: "crash-after-register" | "resume", manifestPath: string): ChildProcess {
  return fork(
    join(dirname(fileURLToPath(import.meta.url)), "..", "test-fixtures", "semantic-initial-chat-process-worker.js"),
    [mode, manifestPath],
    { stdio: ["ignore", "ignore", "ignore", "ipc"] },
  );
}
async function retainedAbandon(name: string): Promise<ChildProcess> {
  const child = spawn(
    "powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      join(dirname(fileURLToPath(import.meta.url)), "..", "test-fixtures", "windows-named-mutex-retained-abandon.ps1"),
      "-Name",
      name,
    ],
    { stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
  );
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  await Promise.race([once(lines, "line").then(([line]) => assert.equal(line, "ready")), timeout()]);
  return child;
}
async function releaseRetained(child: ChildProcess): Promise<void> {
  child.stdin?.end();
  await Promise.race([
    once(child, "exit").then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
  ]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}
function manifest(root: string): string {
  const runtimeRoot = join(root, "runtime");
  mkdirSync(runtimeRoot);
  const manifestPath = join(root, "manifest.json");
  writeFileSync(
    manifestPath,
    JSON.stringify({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot,
      principal,
      bootstrapOperationId: "bootstrap_01",
      authorityGeneration: 1,
    }),
  );
  return manifestPath;
}

/**
 * A native-lease verdict for one holder, in the shape the future trigger will
 * obtain it from the real same-name probe. This lane runs no probe, so the
 * release is exercised end to end with a synthetic `holder_gone` verdict minted
 * through the store's own minting function - the only honest way to reach it
 * without a dead process. The `holderHandle` is always the caller's own value,
 * never a derived one, because the release's correlation check is what makes the
 * verdict non-substitutable.
 */
function slotReleaseProof(holderHandle: string): ProductionGameSessionWorldBindingSlotReleaseProof {
  return Object.freeze({
    verdict: mintGameSessionWorldBindingSlotLeaseVerdict(productionGameSessionWorldBindingSlotLeaseVerdict.holderGone),
    holderHandle,
  });
}

test("v38 coordinator Chat request boundary reaches the actual store with an exact writable vector copy", (t) => {
  const root = canonicalTestRootSync("semantic-chat-runtime-store-boundary-");
  const bootstrap: ProductionBootstrapInput = {
    principal,
    bootstrapOperationId: "bootstrap_01",
    authorityGeneration: 1,
    authorityRootIdentity: "a".repeat(64),
  };
  let control: ReturnType<typeof openProductionContinuityStore> | undefined;
  // Registered before the store is opened, so the root is removed even when the open itself throws, and the close is not
  // swallowed: `try { close() } catch {}` reported a store whose close did nothing as a pass, leaving a SQLite authority
  // on disk for the next case to open over. The store's own refusal is the reading that it really is closed, and
  // `node:test` reports this hook's failure beside the body's instead of replacing it.
  t.after(() => {
    const opened = control;
    if (opened !== undefined) {
      opened.close();
      // The control's own refusal is the reading that the close happened. `close()` is idempotent, so a member probe is
      // the only answer that tells "closed" from "never closed" - the two the `catch {}` this replaces reported
      // identically.
      assert.throws(() => opened.configuration(), /production_continuity_store_closed/);
    }
    cleanup(root);
  });
  control = openProductionContinuityStore({ runtimeRoot: root });
  const metadata = control.bootstrapFresh(bootstrap);
  const store = control.bindBootstrapContext({ bootstrap, metadata });
  const claim = store.claim({
    holderBindingDigest: "b".repeat(64),
    operationId: "claim_01",
    expected: { partitionRevision: 1, fenceEpoch: 1, selectionRevision: 0 },
  });
  const registered = store.register({
    holderBindingDigest: "b".repeat(64),
    operationId: "register_01",
    expected: claim.vector,
  });
  const receipt: TavernExactContentReceipt = {
    chatThreadId: registered.chatThreadId!,
    chatSurfaceSessionId: registered.chatSurfaceSessionId!,
    continuityId: principal.continuityId,
    companionId: principal.companionId,
    digest: "c".repeat(64),
  };
  const verified = store.verify(
    {
      holderBindingDigest: "b".repeat(64),
      operationId: "verify_01",
      expected: registered.vector,
    },
    receipt,
  );
  const selected = store.select({
    holderBindingDigest: "b".repeat(64),
    operationId: "select_01",
    expected: verified.vector,
  });
  const catalog = store.readChatCatalog();
  assert.equal(Object.isFrozen(catalog), true);
  assert.equal(Object.isFrozen(catalog.vector), true);
  assert.throws(() => {
    (catalog.vector as { partitionRevision: number }).partitionRevision = 999;
  }, TypeError);
  const owner: ProductionChatRuntimeOwner = {
    ownerToken: "owner-token",
    runtimeInstanceId: "runtime-01",
    ownerPid: process.pid,
    ownerProcessStartIdentity: "process-start-01",
  };
  // This is the production coordinator's request shape: freeze only the
  // outer request while copying the exact catalog vector as writable data.
  const request: ProductionChatRuntimeRequest = Object.freeze({
    principal,
    operationId: "chat-runtime-01",
    requestId: "chat-request-01",
    chatThreadId: selected.chatThreadId!,
    chatSurfaceSessionId: selected.chatSurfaceSessionId!,
    runtimeBindingDigest: "d".repeat(64),
    owner: Object.freeze({ ...owner }),
    deadlineAtMs: Date.now() + 30_000,
    expected: { ...catalog.vector },
  });
  assert.equal(Object.isFrozen(request), true);
  assert.equal(Object.isFrozen(request.expected), false);
  const prepared = store.prepareChatRuntime(request);
  assert.equal(prepared.outcome, "effect_owned");
  if (!prepared.permit) throw new Error("missing_chat_runtime_permit");
  assert.deepEqual(prepared.permit.expected, catalog.vector);

  const forgedVectors: unknown[] = [
    Object.defineProperties(
      {},
      {
        partitionRevision: { enumerable: true, get: () => catalog.vector.partitionRevision },
        fenceEpoch: { enumerable: true, value: catalog.vector.fenceEpoch, writable: true },
        selectionRevision: { enumerable: true, value: catalog.vector.selectionRevision, writable: true },
      },
    ),
    { ...catalog.vector, unexpected: true },
    { ...catalog.vector, partitionRevision: 1.5 },
    Object.assign(Object.create({ partitionRevision: catalog.vector.partitionRevision }), {
      fenceEpoch: catalog.vector.fenceEpoch,
      selectionRevision: catalog.vector.selectionRevision,
    }),
    Object.assign({ ...catalog.vector }, { [Symbol("unexpected")]: true }),
  ];
  for (const expected of forgedVectors) {
    const forged = Object.freeze({ ...request, operationId: `forged-${forgedVectors.indexOf(expected)}`, expected });
    assert.throws(
      () => store.prepareChatRuntime(forged as ProductionChatRuntimeRequest),
      /invalid_chat_runtime_operation/,
    );
  }
});

test("production coordinator exports only the known Game constructor and its safe authority surface", () => {
  assert.deepEqual(Object.keys(publicCoordinator).sort(), [
    "SemanticProductionCoordinatorError",
    "abortMountedTurnThroughCancelSeam",
    "createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest",
    "createKnownSemanticChatRuntimeProductionAuthorityFromDeploymentManifest",
    "createKnownSemanticGameProductionAuthorityFromDeploymentManifest",
    "createSharedSemanticProductionAuthorityFromDeploymentManifest",
    "deleteMountedChatMessage",
    "editMountedChatMessage",
    "isCurrentMountedChatRuntimeLease",
    // The mounted-Chat mutations, in the order the surface lists them: a delete and an edit and a rewind
    // belong to the same family as the swipe and the authored-context settle - they reshape the mounted
    // Chat under the lease - which is why they are on the surface rather than internal to the pipeline
    // service.
    "removeMountedSwipeVariant",
    "rewindMountedChatTranscript",
    "selectMountedSwipeVariant",
    "settleMountedAuthoredContext",
    "stopMountedChatPresentationEpoch",
  ]);
  const authorityType: SemanticGameProductionAuthority | undefined = undefined;
  assert.equal(authorityType, undefined);
  assert.deepEqual(Object.keys(internalCoordinator).sort(), [
    "PROVIDER_INVOCATION_ADMISSION_DEADLINE_MS",
    "SemanticProductionCoordinatorError",
    "abortMountedTurnThroughCancelSeam",
    "acceptMountedDurableTurn",
    "chatRuntimeRecoveryReceipt",
    "chatRuntimeTeardownRecoveryReceipt",
    "claimMountedAttempt",
    "consumeMountedAttemptAdmission",
    "consumeMountedAttemptInvocationAdmission",
    "consumeMountedDurableAdmission",
    "createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest",
    "createFreshSemanticProductionAuthorityFromDeploymentManifest",
    "createInitialChatResumeSemanticProductionAuthorityFromDeploymentManifest",
    "createKnownSemanticChatRuntimeProductionAuthorityFromDeploymentManifest",
    "createKnownSemanticGameProductionAuthorityFromDeploymentManifest",
    "createSharedSemanticProductionAuthorityFromDeploymentManifest",
    "deleteMountedChatMessage",
    "editMountedChatMessage",
    "isCurrentMountedChatRuntimeLease",
    "orchestrateExplicitGameRecovery",
    "recoverChatRuntimeObligation",
    "removeMountedSwipeVariant",
    "rewindMountedChatTranscript",
    "selectMountedSwipeVariant",
    "settleAbandonedChatTurnOnStartup",
    "settleDurableChatRuntimeRecoveryOnStartup",
    "settleDurableGameRecoveryOnStartup",
    "settleMountedAuthoredContext",
    "settleNeverStartedChatTurnOnMount",
    "startMountedAttempt",
    "stopMountedChatPresentationEpoch",
  ]);
  assert.equal(typeof createTestSemanticChatRuntimeCoordinator, "function");
  const productionSource = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "src",
      "continuity-semantic-production-coordinator",
      "continuity-semantic-production-coordinator.internal.ts",
    ),
    "utf8",
  );
  assert.doesNotMatch(productionSource, /createSemanticChatRuntimeCoordinator|SemanticChatRuntimeCoordinatorOptions/);
});

test("unmounted composition owns its genuine mutex and exposes only the narrow Dialogue facade", async () => {
  const root = canonicalTestRootSync("semantic-s4-compose-");
  try {
    const authority = await createUnmountedDialogueSemanticFacade(Object.freeze({ manifestPath: manifest(root) }));
    assert.deepEqual(Object.keys(authority).sort(), [
      "authority",
      "close",
      "initializeInitialChat",
      "resumeInitialChat",
    ]);
    const initialized = await authority.initializeInitialChat();
    assert.equal(initialized.phase, "selected");
    const resumed = await authority.resumeInitialChat();
    assert.deepEqual(resumed, initialized);
    const first = authority.close(),
      second = authority.close();
    assert.strictEqual(first, second);
    await first;
    await assert.rejects(authority.resumeInitialChat(), /authority_closed/);
  } finally {
    cleanup(root);
  }
});

test("production Dialogue exposes close-drained manifest-bound Chat commands without caller IDs or vectors", async () => {
  const root = canonicalTestRootSync("semantic-chat-commands-");
  try {
    const manifestPath = manifest(root),
      deployment = await loadHostDeploymentManifest(manifestPath);
    const authority =
      await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(deployment);
    try {
      assert.deepEqual(Object.keys(authority).sort(), [
        "authority",
        "close",
        "initializeInitialChat",
        "readChatCatalog",
        "readPendingChatRuntimeRecoveryTarget",
        "recordExpectedSelection",
        "recoverChatRuntimeObligation",
        "registerChat",
        "registerInitialChat",
        "reselectTerminalChatRuntimeSuccessor",
        "resettleChatSuccessorFromDurableAuthority",
        "resumeInitialChat",
        "resumeInitialChatWithContent",
        "selectInitialChat",
        "selectVerifiedChat",
        "startInitialChat",
        "verifyInitialChat",
        "verifyRegisteredChatContent",
      ]);
      await authority.initializeInitialChat(createManifestDerivedInitialChatExactContentPort(deployment).port);
      const registered = await authority.registerChat();
      assert.equal(registered.kind, "register_chat");
      const catalog = await authority.readChatCatalog();
      const candidate = catalog.threads.find((thread) => thread.chatThreadId === registered.chatThreadId);
      assert.equal(candidate?.contentState, "registered");
      await assert.rejects(authority.selectVerifiedChat(), /semantic_chat_target_unavailable/);
    } finally {
      await authority.close();
    }
  } finally {
    cleanup(root);
  }
});

test("production Dialogue authorizes post-initial Tavern materialization outside the semantic mutex, then selects and archives", async () => {
  const root = canonicalTestRootSync("semantic-chat-flow-");
  try {
    const manifestPath = manifest(root),
      deployment = await loadHostDeploymentManifest(manifestPath);
    const authority =
      await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(deployment);
    try {
      const content = createManifestDerivedInitialChatExactContentPort(deployment);
      await authority.initializeInitialChat(content.port);
      const registered = await authority.registerChat();
      const receipt = await content.port.createExplicit(
        Object.freeze({
          chatThreadId: registered.chatThreadId,
          chatSurfaceSessionId: registered.chatSurfaceSessionId,
          companionId: principal.companionId,
          continuityId: principal.continuityId,
          opening: "blank",
        }),
      );
      const verified = await authority.verifyRegisteredChatContent(receipt);
      assert.equal(verified.kind, "verify_chat_content");
      const selected = await authority.selectVerifiedChat();
      assert.equal(selected.activeSelection?.chatThreadId, registered.chatThreadId);
      const original = await authority.resumeInitialChat();
      const originalThread = original!.chatThreadId!;
      const originalSurface = original!.chatSurfaceSessionId!;
      const registeredThread = registered.chatThreadId!;
      const registeredSurface = registered.chatSurfaceSessionId!;
      const contentOf = (catalog: ProductionChatCatalog, chatThreadId: string) =>
        catalog.threads.find((thread) => thread.chatThreadId === chatThreadId)?.contentState;
      // Every call carries the durable authority's answer for both Chats, which is what a
      // start reads from `tavern.sqlite` before it derives a mount target.
      const durableOf = (
        lifecycles: Readonly<{
          original: "active" | "archived" | "trashed";
          registered: "active" | "archived" | "trashed";
        }>,
      ) => [
        {
          chatThreadId: originalThread,
          chatSurfaceSessionId: originalSurface,
          lifecycle: lifecycles.original,
          updatedAtMs: 1,
        },
        {
          chatThreadId: registeredThread,
          chatSurfaceSessionId: registeredSurface,
          lifecycle: lifecycles.registered,
          updatedAtMs: 2,
        },
      ];
      // The durable transcript authority owns "is this Chat live". Its answer moves the
      // selection: the defect this replaces was a Chat the player archived staying the
      // selection, so the successor derivation re-selected it and the mount refused it.
      const moved = await authority.resettleChatSuccessorFromDurableAuthority(
        durableOf({ original: "active", registered: "archived" }),
      );
      assert.equal(moved.movedSelection, true);
      assert.equal(moved.catalog.activeSelection?.chatThreadId, originalThread);
      // The archived Chat keeps its content: this store no longer holds a lifecycle to disagree
      // with (ADR-0011), and a start that already wrote its settling `select_chat` may write
      // nothing else. The product's own select seat resolves its target from the durable list
      // and filters `lifecycleStatus === "active"` (`desktop-presentation-admission-owner.ts`),
      // so an archived Chat is not reachable as a selection - the selection is what this
      // reconciliation owns.
      assert.equal(contentOf(moved.catalog, registeredThread), "verified");
      // A live selection is left exactly alone: a start may write only the one command the
      // mount is proved against, so a settled selection must not be disturbed by a no-op.
      const settled = await authority.resettleChatSuccessorFromDurableAuthority(
        durableOf({ original: "active", registered: "active" }),
      );
      assert.equal(settled.movedSelection, false);
      assert.equal(settled.catalog.activeSelection?.chatThreadId, originalThread);
      // With no Chat the authority still holds, there is no successor to name: the
      // observation fails closed and writes nothing rather than leaving a dangling cursor.
      const orphaned = await authority
        .resettleChatSuccessorFromDurableAuthority(durableOf({ original: "archived", registered: "archived" }))
        .then(
          () => "accepted",
          (error: Error) => error.message,
        );
      assert.equal(orphaned, "semantic_chat_liveness_unrecoverable");
      const catalog = await authority.readChatCatalog();
      assert.equal(catalog.activeSelection?.chatThreadId, originalThread);
      assert.equal(contentOf(catalog, originalThread), "verified");
      assert.equal(contentOf(catalog, registeredThread), "verified");
    } finally {
      await authority.close();
    }
  } finally {
    cleanup(root);
  }
});

test("production Dialogue Chat operations reject forged Tavern receipt and retain no caller-selected capability", async () => {
  const root = canonicalTestRootSync("semantic-chat-receipt-");
  try {
    const manifestPath = manifest(root),
      deployment = await loadHostDeploymentManifest(manifestPath);
    const authority =
      await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(deployment);
    try {
      await authority.initializeInitialChat(createManifestDerivedInitialChatExactContentPort(deployment).port);
      const registered = await authority.registerChat();
      await assert.rejects(
        authority.verifyRegisteredChatContent(
          Object.freeze({
            chatThreadId: registered.chatThreadId,
            chatSurfaceSessionId: registered.chatSurfaceSessionId,
            companionId: principal.companionId,
            continuityId: principal.continuityId,
            digest: "0".repeat(64),
          }),
        ),
        /untrusted_tavern_exact_content_receipt|binding_rejected/,
      );
      const catalog = await authority.readChatCatalog();
      assert.equal(
        catalog.threads.find((thread) => thread.chatThreadId === registered.chatThreadId)?.contentState,
        "registered",
      );
    } finally {
      await authority.close();
    }
  } finally {
    cleanup(root);
  }
});

test("known Chat resume rejects an absent saga and a terminal selected saga", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case needs a real WindowsNamedMutexBroker lease, which a POSIX host cannot create; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const absentRoot = canonicalTestRootSync("semantic-known-absent-");
  try {
    const absentPath = manifest(absentRoot);
    const absentManifest = await loadHostDeploymentManifest(absentPath);
    const fresh =
      await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(absentManifest);
    await fresh.close();
    await assert.rejects(
      createInitialChatResumeSemanticProductionAuthorityFromDeploymentManifest(absentManifest),
      /initial_chat_known_open_saga_absent/,
    );
  } finally {
    cleanup(absentRoot);
  }
  const selectedRoot = canonicalTestRootSync("semantic-known-selected-");
  try {
    const selectedPath = manifest(selectedRoot);
    const selectedManifest = await loadHostDeploymentManifest(selectedPath);
    const fresh =
      await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(selectedManifest);
    const content = createManifestDerivedInitialChatExactContentPort(selectedManifest);
    await fresh.initializeInitialChat(content.port);
    await fresh.close();
    await assert.rejects(
      createInitialChatResumeSemanticProductionAuthorityFromDeploymentManifest(selectedManifest),
      /initial_chat_known_open_saga_selected/,
    );
  } finally {
    cleanup(selectedRoot);
  }
});

test("shared semantic production authority factory exposes a Chat runtime projection and Game authority with an idempotent owner close", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case needs a real WindowsNamedMutexBroker lease, which a POSIX host cannot create; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const root = canonicalTestRootSync("semantic-shared-authority-");
  let shared:
    | Awaited<ReturnType<typeof internalCoordinator.createSharedSemanticProductionAuthorityFromDeploymentManifest>>
    | undefined;
  try {
    const manifestPath = manifest(root);
    const deployment = await loadHostDeploymentManifest(manifestPath);
    shared = await internalCoordinator.createSharedSemanticProductionAuthorityFromDeploymentManifest(deployment);
    // `catalog` is the Dialogue authority's read-only observation, delegated under the same
    // mutex: which Chats carry verified content, and whether a recorded selection still waits for
    // its settlement. It exists because the composed product must judge ONE durable mutation -
    // removing the Chat the semantic authority selected - and whether a survivor can be mounted is
    // a fact only this side holds. It is not a widening for convenience: it carries no lease, no
    // command and no store, and `shared.chat` stays exactly as narrow (:585).
    assert.deepEqual(Object.keys(shared).sort(), ["catalog", "chat", "close", "game"]);
    assert.deepEqual(Object.keys(shared.chat).sort(), [
      "authority",
      "close",
      "requestChatSelection",
      "startChatRuntime",
      "startMountedChatRuntime",
    ]);
    assert.equal(Object.keys(shared.chat).includes("readChatCatalog"), false);
    // Closing the Game projection must never close the shared Chat projection
    // or its provision/mutex/broker; the Chat runtime authority stays open and
    // can be closed on its own while leaving shared resources for the owner.
    await shared.game.close();
    await assert.rejects(shared.game.listResumableGameSessions(), /semantic_game_authority_closed/);
    await shared.chat.close();
    await assert.rejects(shared.chat.startMountedChatRuntime(), /semantic_chat_runtime_authority_closed/);
    const firstClose = shared.close(),
      secondClose = shared.close();
    assert.strictEqual(firstClose, secondClose);
    await firstClose;
    await assert.rejects(shared.chat.startMountedChatRuntime(), /semantic_chat_runtime_authority_closed/);
    await assert.rejects(shared.game.listResumableGameSessions(), /semantic_game_authority_closed/);
    await shared.close();
  } finally {
    await shared?.close().catch(() => undefined);
    cleanup(root);
  }
});

test("public known Game authority constructor owns fresh store transitions without exposing its store or mutex", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case needs a real WindowsNamedMutexBroker lease, which a POSIX host cannot create; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const root = canonicalTestRootSync("semantic-known-game-");
  try {
    const manifestPath = manifest(root);
    const deployment = await loadHostDeploymentManifest(manifestPath);
    const chat = await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(deployment);
    await chat.close();
    const game = await createKnownSemanticGameProductionAuthorityFromDeploymentManifest(deployment);
    try {
      assert.deepEqual(Object.keys(game).sort(), [
        "authority",
        "close",
        "commitClose",
        "commitEnter",
        "completeGameSessionBinding",
        "createGameSessionMetadata",
        "failClose",
        "failEnter",
        "failGameSessionCreation",
        "listResumableGameSessions",
        "markGameSessionWorldBindingTerminal",
        "prepareClose",
        "prepareEnter",
        "readGameSessionMetadata",
        "readGameSessionWorldBinding",
        "readGameSessionWorldBindingSlotHolder",
        "recoverDeadOwner",
        "registerGameSessionWorldBinding",
        "releaseGameSessionWorldBindingSlot",
      ]);
      const facts = Object.freeze({
        world: Object.freeze({ integrationId: "stardew", saveId: "save_01", worldId: "world_01" }),
        bindingDigest: "a".repeat(64),
        owner: Object.freeze({
          ownerToken: "owner_01",
          runtimeInstanceId: "runtime_01",
          ownerPid: process.pid,
          ownerProcessStartIdentity: "creation_01",
        }),
      });
      const enter = await game.prepareEnter(facts);
      const enterReceipt = Object.freeze({
        kind: "runtime_bootstrapped" as const,
        operationId: enter.operationId,
        requestId: enter.requestId,
        gameSessionId: enter.gameSessionId,
        bindingDigest: enter.bindingDigest,
        world: enter.world,
        owner: enter.owner,
        fenceToken: enter.fenceToken,
        occurredAtMs: Date.now(),
      });
      const entered = await game.commitEnter(enter, enterReceipt);
      assert.strictEqual(await game.commitEnter(enter, enterReceipt), entered);
      const closing = await game.prepareClose(entered);
      const closed = await game.commitClose(
        entered,
        closing,
        Object.freeze({
          kind: "runtime_torn_down",
          operationId: closing.operationId,
          requestId: closing.requestId,
          gameSessionId: closing.gameSessionId,
          bindingDigest: closing.bindingDigest,
          world: closing.world,
          owner: closing.owner,
          fenceToken: closing.fenceToken,
          occurredAtMs: Date.now(),
        }),
      );
      assert.equal(closed.gameState, "ended");
    } finally {
      await game.close();
    }
  } finally {
    cleanup(root);
  }
});

test("known Game authority forwards design/105 Game session metadata operations and rejects them after close", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case needs a real WindowsNamedMutexBroker lease, which a POSIX host cannot create; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const root = canonicalTestRootSync("semantic-known-game-metadata-");
  let game: Awaited<ReturnType<typeof createKnownSemanticGameProductionAuthorityFromDeploymentManifest>> | undefined;
  try {
    const manifestPath = manifest(root);
    const deployment = await loadHostDeploymentManifest(manifestPath);
    const chat = await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(deployment);
    await chat.close();
    game = await createKnownSemanticGameProductionAuthorityFromDeploymentManifest(deployment);
    assert.deepEqual(await game.listResumableGameSessions(), []);
    const created = await game.createGameSessionMetadata(
      Object.freeze({
        creationRequestId: "creation_01",
        integrationId: "stardew",
        continuityIdentityId: principal.continuityId,
      }),
    );
    assert.equal(created.status, "pending");
    assert.equal(created.revision, 1);
    const idempotent = await game.createGameSessionMetadata(
      Object.freeze({
        creationRequestId: "creation_01",
        integrationId: "stardew",
        continuityIdentityId: principal.continuityId,
      }),
    );
    assert.equal(idempotent.gameSessionId, created.gameSessionId);
    assert.equal(idempotent.status, "pending");
    const binding = await game.registerGameSessionWorldBinding(
      Object.freeze({
        gameSessionId: created.gameSessionId,
        integrationId: "stardew",
        bindingRef: "opaque_world_ref",
        operationId: "binding_01",
        holderHandle: "holder_binding_01",
      }),
    );
    assert.equal(binding.status, "registered");
    assert.deepEqual(
      await game.readGameSessionWorldBinding(
        Object.freeze({ gameSessionId: created.gameSessionId, integrationId: "stardew" }),
      ),
      binding,
    );
    const read = await game.readGameSessionMetadata(Object.freeze({ gameSessionId: created.gameSessionId }));
    assert.deepEqual(read, created);
    assert.equal(await game.readGameSessionMetadata(Object.freeze({ gameSessionId: "session_absent" })), null);
    const completed = await game.completeGameSessionBinding(
      Object.freeze({
        creationRequestId: "creation_01",
        gameSessionId: created.gameSessionId,
        expectedRevision: 1,
      }),
    );
    assert.equal(completed.status, "resumable");
    assert.equal(completed.revision, 2);
    assert.deepEqual(await game.listResumableGameSessions(), [completed]);
    const failed = await game.createGameSessionMetadata(
      Object.freeze({
        creationRequestId: "creation_02",
        integrationId: "stardew",
        continuityIdentityId: null,
      }),
    );
    await game.failGameSessionCreation(
      Object.freeze({
        creationRequestId: "creation_02",
        gameSessionId: failed.gameSessionId,
        expectedRevision: 1,
      }),
    );
    assert.equal(
      (await game.readGameSessionMetadata(Object.freeze({ gameSessionId: failed.gameSessionId })))?.status,
      "failed",
    );
    assert.deepEqual(await game.listResumableGameSessions(), [completed]);
    await assert.rejects(
      game.completeGameSessionBinding(
        Object.freeze({
          creationRequestId: "creation_01",
          gameSessionId: created.gameSessionId,
          expectedRevision: 1,
        }),
      ),
      /game_session_metadata_conflict/,
    );
    await game.close();
    await assert.rejects(
      game.createGameSessionMetadata(
        Object.freeze({
          creationRequestId: "creation_03",
          integrationId: "stardew",
          continuityIdentityId: null,
        }),
      ),
      /semantic_game_authority_closed/,
    );
    await assert.rejects(
      game.readGameSessionMetadata(Object.freeze({ gameSessionId: created.gameSessionId })),
      /semantic_game_authority_closed/,
    );
    await assert.rejects(game.listResumableGameSessions(), /semantic_game_authority_closed/);
  } finally {
    await game?.close().catch(() => undefined);
    cleanup(root);
  }
});

test("independent known-open processes serialize Game admission and a closed terminal permits the next process", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case needs real Windows named mutexes held by independent child processes, which a POSIX host cannot create; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const root = canonicalTestRootSync("semantic-known-game-process-");
  let first: ChildProcess | undefined;
  let contender: ChildProcess | undefined;
  let successor: ChildProcess | undefined;
  try {
    const manifestPath = manifest(root);
    const deployment = await loadHostDeploymentManifest(manifestPath);
    const chat = await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(deployment);
    await chat.close();
    first = worker();
    assert.deepEqual(await next(first), { type: "ready" });
    first.send({ type: "attempt", manifestPath });
    assert.deepEqual(await next(first), { type: "prepared" });
    contender = worker();
    assert.deepEqual(await next(contender), { type: "ready" });
    contender.send({ type: "attempt", manifestPath });
    const rejected = await next(contender);
    assert.equal(rejected.type, "rejected");
    assert.match(
      rejected.code ?? "",
      /production_authority_artifact_present|semantic_game_enter_not_effect_owned|game_origin_unavailable|game_transition_invalid/,
    );
    first.send({ type: "terminalize" });
    assert.deepEqual(await next(first), { type: "terminalized" });
    first.send({ type: "close" });
    assert.deepEqual(await next(first), { type: "closed" });
    successor = worker();
    assert.deepEqual(await next(successor), { type: "ready" });
    successor.send({ type: "attempt", manifestPath });
    assert.deepEqual(await next(successor), { type: "prepared" });
    successor.send({ type: "terminalize" });
    assert.deepEqual(await next(successor), { type: "terminalized" });
    successor.send({ type: "close" });
    assert.deepEqual(await next(successor), { type: "closed" });
  } finally {
    await Promise.all(
      [first, contender, successor].filter((child): child is ChildProcess => child !== undefined).map(stop),
    );
    cleanup(root);
  }
});

test("independent initial Chat crash after registration fails closed when explicit creation did not complete", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case needs real Windows named mutexes held by independent child processes, which a POSIX host cannot create; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const root = canonicalTestRootSync("semantic-initial-process-");
  let crashed: ChildProcess | undefined;
  let successor: ChildProcess | undefined;
  try {
    const manifestPath = manifest(root);
    crashed = initialChatWorker("crash-after-register", manifestPath);
    assert.deepEqual(await next(crashed), { type: "registered" });
    await Promise.race([once(crashed, "exit").then(() => undefined), timeout()]);
    successor = initialChatWorker("resume", manifestPath);
    assert.deepEqual(await next(successor), { type: "fatal", code: "chat_thread_not_found" });
    await Promise.race([once(successor, "exit").then(() => undefined), timeout()]);
    const deployment = await loadHostDeploymentManifest(manifestPath);
    const reopened = await createInitialChatResumeSemanticProductionAuthorityFromDeploymentManifest(deployment);
    try {
      await assert.rejects(
        reopened.resumeInitialChatWithContent(createManifestDerivedInitialChatExactContentPort(deployment).port),
        /chat_thread_not_found/,
      );
    } finally {
      await reopened.close();
    }
  } finally {
    await Promise.all([crashed, successor].filter((child): child is ChildProcess => child !== undefined).map(stop));
    cleanup(root);
  }
});

test("an abandoned root mutex quarantines durably across independent known-open processes", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case needs real Windows named mutexes held by independent child processes, which a POSIX host cannot create; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const root = canonicalTestRootSync("semantic-known-game-abandoned-");
  let abandoned: ChildProcess | undefined;
  let first: ChildProcess | undefined;
  let second: ChildProcess | undefined;
  try {
    const manifestPath = manifest(root);
    const deployment = await loadHostDeploymentManifest(manifestPath);
    const chat = await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(deployment);
    await chat.close();
    const admission = createCanonicalProductionAuthorityAdmission(deployment.runtimeRoot);
    abandoned = await retainedAbandon(authorityRootMutexName(admission.authorityRootIdentity));
    first = worker();
    assert.deepEqual(await next(first), { type: "ready" });
    first.send({ type: "attempt", manifestPath });
    const quarantined = await next(first);
    assert.equal(quarantined.type, "rejected");
    assert.match(quarantined.code ?? "", /semantic_production_abandoned_mutex_quarantined/);
    second = worker();
    assert.deepEqual(await next(second), { type: "ready" });
    second.send({ type: "attempt", manifestPath });
    const reopened = await next(second);
    assert.equal(reopened.type, "rejected");
    assert.match(
      reopened.code ?? "",
      /production_continuity_quarantined|production_store_materialization_invalid|semantic_production_abandoned_mutex_quarantined/,
    );
  } finally {
    await Promise.all([first, second].filter((child): child is ChildProcess => child !== undefined).map(stop));
    if (abandoned) await releaseRetained(abandoned);
    cleanup(root);
  }
});

test("production mounted lease mints browser projections from its verified record without exposing durable identifiers", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case mounts the real Windows production authority (the named-mutex broker and the Host's own store), which a POSIX host cannot construct; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const firstRoot = canonicalTestRootSync("semantic-browser-projection-first-");
  const secondRoot = canonicalTestRootSync("semantic-browser-projection-second-");
  const mountInIsolatedProductionProcess = async (manifestPath: string) => {
    const coordinatorUrl = new URL("./continuity-semantic-production-coordinator.internal.js", import.meta.url).href;
    const manifestUrl = new URL("../deployment-manifest.js", import.meta.url).href;
    const pathLockUrl = new URL("../path-lock.js", import.meta.url).href;
    const reclaimerUrl = new URL("../windows-stale-lock-reclaimer/index.js", import.meta.url).href;
    const script = `
        const [coordinatorUrl, manifestUrl, pathLockUrl, reclaimerUrl, manifestPath] = process.argv.slice(1);
        const { createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest } = await import(coordinatorUrl);
        const { loadHostDeploymentManifest } = await import(manifestUrl);
        const { bindWindowsStaleLockReclaimer } = await import(pathLockUrl);
        const { createBuildWindowsStaleLockReclaimer } = await import(reclaimerUrl);
        bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
        const authority = await createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest(await loadHostDeploymentManifest(manifestPath));
        const lease = await authority.startMountedChatRuntime();
        const projection = lease.browserProjection;
        process.stdout.write(JSON.stringify({
          chatThreadId: lease.chatThreadId,
          chatSurfaceSessionId: lease.chatSurfaceSessionId,
          projection: {
            chatHandle: projection.chatHandle,
            selectionGeneration: projection.selectionGeneration,
            selectionStateRevision: projection.selectionStateRevision,
            messageHandle: projection.projectMessageHandle("message_01"),
            repeatedMessageHandle: projection.projectMessageHandle("message_01"),
          },
        }));
        await authority.close();
      `;
    const child = spawn(
      process.execPath,
      ["--input-type=module", "--eval", script, coordinatorUrl, manifestUrl, pathLockUrl, reclaimerUrl, manifestPath],
      {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    const [code] = (await once(child, "exit")) as [number | null];
    assert.equal(code, 0, Buffer.concat(errors).toString("utf8"));
    return JSON.parse(Buffer.concat(output).toString("utf8")) as Readonly<{
      chatThreadId: string;
      chatSurfaceSessionId: string;
      projection: Readonly<{
        chatHandle: string;
        selectionGeneration: number;
        selectionStateRevision: string;
        messageHandle: string;
        repeatedMessageHandle: string;
      }>;
    }>;
  };
  try {
    const first = await mountInIsolatedProductionProcess(manifest(firstRoot));
    const firstProjection = first.projection;
    assert.equal(firstProjection.selectionGeneration, 1);
    for (const handle of [
      firstProjection.chatHandle,
      firstProjection.selectionStateRevision,
      firstProjection.messageHandle,
      firstProjection.repeatedMessageHandle,
    ])
      assert.match(handle, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(firstProjection.repeatedMessageHandle, firstProjection.messageHandle);
    assert.notEqual(firstProjection.chatHandle, first.chatThreadId);
    assert.notEqual(firstProjection.selectionStateRevision, first.chatSurfaceSessionId);
    assert.notEqual(firstProjection.messageHandle, "message_01");
    assert.notEqual(firstProjection.chatHandle, firstProjection.selectionStateRevision);
    assert.notEqual(firstProjection.chatHandle, firstProjection.messageHandle);
    assert.notEqual(firstProjection.selectionStateRevision, firstProjection.messageHandle);

    const second = await mountInIsolatedProductionProcess(manifest(secondRoot));
    const secondProjection = second.projection;
    assert.equal(secondProjection.selectionGeneration, 1);
    assert.notEqual(secondProjection.chatHandle, firstProjection.chatHandle);
    assert.notEqual(secondProjection.selectionStateRevision, firstProjection.selectionStateRevision);
    assert.notEqual(secondProjection.messageHandle, firstProjection.messageHandle);
  } finally {
    cleanup(firstRoot);
    cleanup(secondRoot);
  }
});

test("mounted lease lifecycle tears down successfully, revokes its predicate, and rejects mount starts after authority close", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case mounts the real Windows production coordinator, which a POSIX host cannot construct; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const leaseRoot = canonicalTestRootSync("semantic-mounted-lease-lifecycle-");
  const closeRoot = canonicalTestRootSync("semantic-mounted-authority-close-");
  try {
    const leaseManifest = await loadHostDeploymentManifest(manifest(leaseRoot));
    const leaseAuthority =
      await publicCoordinator.createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest(leaseManifest);
    const lease = await leaseAuthority.startMountedChatRuntime();
    assert.equal(publicCoordinator.isCurrentMountedChatRuntimeLease(lease), true);
    const leaseClose = lease.close();
    // close() synchronously revokes even while teardown awaits durable work.
    assert.equal(publicCoordinator.isCurrentMountedChatRuntimeLease(lease), false);
    await assert.rejects(leaseAuthority.startMountedChatRuntime(), /semantic_chat_runtime_authority_closed/);
    await leaseClose;

    const closeManifest = await loadHostDeploymentManifest(manifest(closeRoot));
    const closeAuthority =
      await publicCoordinator.createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest(closeManifest);
    await closeAuthority.startChatRuntime();
    const authorityClose = closeAuthority.close();
    await assert.rejects(closeAuthority.startMountedChatRuntime(), /semantic_chat_runtime_authority_closed/);
    await authorityClose;
  } finally {
    cleanup(leaseRoot);
    cleanup(closeRoot);
  }
});

test("known-root Chat successor mounts only after terminal teardown and preserves the exact selected Chat", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case mounts the real Windows production coordinator, which a POSIX host cannot construct; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const root = canonicalTestRootSync("semantic-known-chat-successor-");
  let first:
    | Awaited<
        ReturnType<typeof publicCoordinator.createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest>
      >
    | undefined;
  let successor:
    | Awaited<ReturnType<typeof createKnownSemanticChatRuntimeProductionAuthorityFromDeploymentManifest>>
    | undefined;
  try {
    const deployment = await loadHostDeploymentManifest(manifest(root));
    first = await publicCoordinator.createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest(deployment);
    const firstLease = await first.startMountedChatRuntime();
    const firstIdentity = Object.freeze({
      chatThreadId: firstLease.chatThreadId,
      chatSurfaceSessionId: firstLease.chatSurfaceSessionId,
      selectionGeneration: firstLease.browserProjection.selectionGeneration,
    });
    await firstLease.close();
    await first.close();
    first = undefined;

    successor = await createKnownSemanticChatRuntimeProductionAuthorityFromDeploymentManifest(deployment);
    const successorLease = await successor.startMountedChatRuntime();
    assert.equal(successorLease.chatThreadId, firstIdentity.chatThreadId);
    assert.equal(successorLease.chatSurfaceSessionId, firstIdentity.chatSurfaceSessionId);
    assert.equal(successorLease.browserProjection.selectionGeneration, firstIdentity.selectionGeneration + 1);
    await successorLease.close();
    await successor.close();
    successor = undefined;
  } finally {
    await successor?.close().catch(() => undefined);
    await first?.close().catch(() => undefined);
    cleanup(root);
  }
});

test("production construction derives admission from the deployment manifest and refuses duplicate fresh authority", async () => {
  const root = canonicalTestRootSync("semantic-s4-manifest-");
  try {
    const manifestPath = manifest(root);
    const authority = await createUnmountedDialogueSemanticFacade(Object.freeze({ manifestPath }));
    await authority.close();
    await assert.rejects(
      createUnmountedDialogueSemanticFacade(Object.freeze({ manifestPath })),
      /production_authority_artifact_present/,
    );
  } finally {
    cleanup(root);
  }
});

test("Game coordinator source constructs independent enter and close requests without Chat origin lookup", () => {
  const { shape } = readSourceShape(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "src",
      "continuity-semantic-production-coordinator",
      "continuity-semantic-production-coordinator.internal.ts",
    ),
  );
  for (const forbidden of [
    "readExactSelectedGameOrigin",
    "prepareReturn",
    "commitReturn",
    "failReturn",
    "GameOrigin",
    "origin:",
  ])
    assert.equal(shape.includes(forbidden), false, `forbidden Game coordinator semantic: ${forbidden}`);
  assert.match(shape, /readGameAdmission\(\)/);
  assert.match(shape, /kind: "enter" as const/);
  assert.match(shape, /kind: "close" as const/);
});

test("provisioning wrapper exposes the world-slot read and release and reaches the real bound store", () => {
  const root = canonicalTestRootSync("semantic-slot-wrapper-");
  let provision: ReturnType<typeof provisionFreshProductionContinuity> | undefined;
  try {
    const runtimeRoot = join(root, "runtime");
    mkdirSync(runtimeRoot);
    provision = provisionFreshProductionContinuity(
      Object.freeze({
        runtimeCwd: runtimeRoot,
        principal,
        bootstrapOperationId: "bootstrap_01",
        authorityGeneration: 1,
      }),
    );
    const store = provision.store;
    // The projection exists at all: a wrapper that dropped either member would
    // leave the Game authority with no way to reach the store's slot surface.
    assert.equal(typeof store.readGameSessionWorldBindingSlotHolder, "function");
    assert.equal(typeof store.releaseGameSessionWorldBindingSlot, "function");
    // The call reaches the real store rather than a stub: an unheld slot reads as
    // absent and releases with the store's own bounded refusal.
    assert.equal(
      store.readGameSessionWorldBindingSlotHolder(
        Object.freeze({ integrationId: "stardew", bindingRef: "opaque_world_ref" }),
      ),
      null,
    );
    assert.throws(
      () =>
        store.releaseGameSessionWorldBindingSlot(
          Object.freeze({
            integrationId: "stardew",
            bindingRef: "opaque_world_ref",
            holderHandle: "holder_wrapper_01",
            proof: slotReleaseProof("holder_wrapper_01"),
          }),
        ),
      (error: unknown) => (error as Error).message === "game_session_world_binding_slot_missing",
    );
    const session = store.createGameSessionMetadata(
      Object.freeze({
        creationRequestId: "wrapper_creation_01",
        integrationId: "stardew",
        continuityIdentityId: principal.continuityId,
      }),
    );
    store.registerGameSessionWorldBinding(
      Object.freeze({
        gameSessionId: session.gameSessionId,
        integrationId: "stardew",
        bindingRef: "opaque_world_ref",
        operationId: "wrapper_binding_01",
        holderHandle: "holder_wrapper_01",
      }),
    );
    assert.equal(
      store.readGameSessionWorldBindingSlotHolder(
        Object.freeze({ integrationId: "stardew", bindingRef: "opaque_world_ref" }),
      )?.holderHandle,
      "holder_wrapper_01",
    );
    assert.equal(
      store.releaseGameSessionWorldBindingSlot(
        Object.freeze({
          integrationId: "stardew",
          bindingRef: "opaque_world_ref",
          holderHandle: "holder_wrapper_01",
          proof: slotReleaseProof("holder_wrapper_01"),
        }),
      ).status,
      "terminal",
    );
    // The wrapper's own lifecycle guard is the same one every other member uses,
    // so the new members cannot touch a closed store.
    provision.close();
    assert.throws(
      () =>
        store.readGameSessionWorldBindingSlotHolder(
          Object.freeze({ integrationId: "stardew", bindingRef: "opaque_world_ref" }),
        ),
      /production_store_already_closed/,
    );
    assert.throws(
      () =>
        store.releaseGameSessionWorldBindingSlot(
          Object.freeze({
            integrationId: "stardew",
            bindingRef: "opaque_world_ref",
            holderHandle: "holder_wrapper_01",
            proof: slotReleaseProof("holder_wrapper_01"),
          }),
        ),
      /production_store_already_closed/,
    );
  } finally {
    // Idempotent by the store's own lifecycle: the case above closes it on the happy path, so a second close must answer
    // with the store's closed code, and the probe after it is the reading the `catch {}` this replaces could not make -
    // "already closed" and "never closed" were the same pass. A close that fails any other way is a leaked authority.
    const opened = provision;
    if (opened !== undefined) {
      try {
        opened.close();
      } catch (error) {
        assert.match(String((error as Error).message), /production_store_already_closed/);
      }
      assert.throws(
        () =>
          opened.store.readGameSessionWorldBindingSlotHolder(
            Object.freeze({ integrationId: "stardew", bindingRef: "opaque_world_ref" }),
          ),
        /production_store_already_closed/,
      );
    }
    cleanup(root);
  }
});

test("known Game authority projects the world-slot holder read and the release onto the bound store", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case needs a real WindowsNamedMutexBroker lease, which a POSIX host cannot create; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const root = canonicalTestRootSync("semantic-known-game-slot-");
  let game: Awaited<ReturnType<typeof createKnownSemanticGameProductionAuthorityFromDeploymentManifest>> | undefined;
  try {
    const deployment = await loadHostDeploymentManifest(manifest(root));
    const chat = await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(deployment);
    await chat.close();
    game = await createKnownSemanticGameProductionAuthorityFromDeploymentManifest(deployment);
    const authority = game;
    const session = await authority.createGameSessionMetadata(
      Object.freeze({
        creationRequestId: "slot_creation_01",
        integrationId: "stardew",
        continuityIdentityId: principal.continuityId,
      }),
    );
    const registered = await authority.registerGameSessionWorldBinding(
      Object.freeze({
        gameSessionId: session.gameSessionId,
        integrationId: "stardew",
        bindingRef: "opaque_world_ref",
        operationId: "slot_binding_01",
        holderHandle: "holder_slot_01",
      }),
    );
    assert.equal(registered.status, "registered");
    // The read hands back exactly the holder the store wrote, including the
    // handle a release demands; the authority invents and derives nothing, and
    // it forwards the store's own frozen readback rather than re-wrapping it.
    const holder = await authority.readGameSessionWorldBindingSlotHolder(
      Object.freeze({ integrationId: "stardew", bindingRef: "opaque_world_ref" }),
    );
    assert.deepEqual(holder, {
      gameSessionId: session.gameSessionId,
      integrationId: "stardew",
      bindingRef: "opaque_world_ref",
      status: "registered",
      revision: 1,
      holderHandle: "holder_slot_01",
    });
    assert.equal(Object.isFrozen(holder), true);
    // A slot nobody holds is not this operation's business: the store's
    // `null` reaches the caller as `null`, not as a thrown or falsy stand-in.
    assert.equal(
      await authority.readGameSessionWorldBindingSlotHolder(
        Object.freeze({ integrationId: "stardew", bindingRef: "opaque_absent_ref" }),
      ),
      null,
    );
    // The release reaches the store: the holder lands on the canonical
    // terminal shape the store's own settle produces, and the authority's
    // independent reads observe it.
    const released = await authority.releaseGameSessionWorldBindingSlot(
      Object.freeze({
        integrationId: "stardew",
        bindingRef: "opaque_world_ref",
        holderHandle: "holder_slot_01",
        // Synthetic `holder_gone` verdict; the real probe belongs to the future
        // trigger, which is not part of this lane.
        proof: slotReleaseProof("holder_slot_01"),
      }),
    );
    assert.deepEqual(released, {
      gameSessionId: session.gameSessionId,
      integrationId: "stardew",
      bindingRef: "opaque_world_ref",
      status: "terminal",
      revision: 2,
    });
    assert.equal(Object.isFrozen(released), true);
    assert.equal(
      (
        await authority.readGameSessionWorldBinding(
          Object.freeze({ gameSessionId: session.gameSessionId, integrationId: "stardew" }),
        )
      )?.status,
      "terminal",
    );
    assert.equal(
      (
        await authority.readGameSessionWorldBindingSlotHolder(
          Object.freeze({ integrationId: "stardew", bindingRef: "opaque_world_ref" }),
        )
      )?.status,
      "terminal",
    );
    // One transaction: the session the released holder belonged to is failed at
    // revision 3, so no settled binding outlives a live session.
    assert.equal(
      (await authority.readGameSessionMetadata(Object.freeze({ gameSessionId: session.gameSessionId })))?.status,
      "failed",
    );
    // The new members are gated exactly like every other member: after close
    // they refuse with the authority's own bounded code.
    await authority.close();
    await assert.rejects(
      authority.readGameSessionWorldBindingSlotHolder(
        Object.freeze({ integrationId: "stardew", bindingRef: "opaque_world_ref" }),
      ),
      /semantic_game_authority_closed/,
    );
    await assert.rejects(
      authority.releaseGameSessionWorldBindingSlot(
        Object.freeze({
          integrationId: "stardew",
          bindingRef: "opaque_world_ref",
          holderHandle: "holder_slot_01",
          proof: slotReleaseProof("holder_slot_01"),
        }),
      ),
      /semantic_game_authority_closed/,
    );
  } finally {
    await game?.close().catch(() => undefined);
    cleanup(root);
  }
});

test("known Game authority surfaces each world-slot refusal with its own bounded code", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case needs a real WindowsNamedMutexBroker lease, which a POSIX host cannot create; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const root = canonicalTestRootSync("semantic-known-game-slot-refusals-");
  let game: Awaited<ReturnType<typeof createKnownSemanticGameProductionAuthorityFromDeploymentManifest>> | undefined;
  try {
    const deployment = await loadHostDeploymentManifest(manifest(root));
    const chat = await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(deployment);
    await chat.close();
    game = await createKnownSemanticGameProductionAuthorityFromDeploymentManifest(deployment);
    const authority = game;
    const session = await authority.createGameSessionMetadata(
      Object.freeze({
        creationRequestId: "refusal_creation_01",
        integrationId: "stardew",
        continuityIdentityId: principal.continuityId,
      }),
    );
    await authority.registerGameSessionWorldBinding(
      Object.freeze({
        gameSessionId: session.gameSessionId,
        integrationId: "stardew",
        bindingRef: "opaque_world_ref",
        operationId: "refusal_binding_01",
        holderHandle: "holder_refusal_01",
      }),
    );
    const codeOf = async (work: () => Promise<unknown>): Promise<string> => {
      try {
        await work();
        return "no_refusal";
      } catch (error) {
        return (error as Error).message;
      }
    };
    // Each refusal keeps its own code. Collapsing them into one generic error
    // would make a missing slot indistinguishable from a guessed handle and
    // from a lease that was not shown to be free.
    assert.equal(
      await codeOf(() =>
        authority.releaseGameSessionWorldBindingSlot(
          Object.freeze({
            integrationId: "stardew",
            bindingRef: "opaque_absent_ref",
            holderHandle: "holder_refusal_01",
            proof: slotReleaseProof("holder_refusal_01"),
          }),
        ),
      ),
      "game_session_world_binding_slot_missing",
    );
    assert.equal(
      await codeOf(() =>
        authority.releaseGameSessionWorldBindingSlot(
          Object.freeze({
            integrationId: "stardew",
            bindingRef: "opaque_world_ref",
            holderHandle: "holder_guessed_01",
            proof: slotReleaseProof("holder_guessed_01"),
          }),
        ),
      ),
      "game_session_world_binding_slot_handle_mismatch",
    );
    assert.equal(
      await codeOf(() =>
        authority.releaseGameSessionWorldBindingSlot(
          Object.freeze({
            integrationId: "stardew",
            bindingRef: "opaque_world_ref",
            holderHandle: "holder_refusal_01",
            proof: Object.freeze({
              verdict: mintGameSessionWorldBindingSlotLeaseVerdict(
                productionGameSessionWorldBindingSlotLeaseVerdict.leaseNotProvenFree,
              ),
              holderHandle: "holder_refusal_01",
            }),
          }),
        ),
      ),
      "game_session_world_binding_slot_holder_not_proven_gone",
    );
    // A caller-asserted string is not a verdict: the refusal is the proof's own
    // bounded code, never an optimistic reading of whatever was presented. The
    // forged proof is deliberately not a legal input, so the test casts it in
    // rather than widening the release's own type to admit it.
    assert.equal(
      await codeOf(() =>
        authority.releaseGameSessionWorldBindingSlot(
          Object.freeze({
            integrationId: "stardew",
            bindingRef: "opaque_world_ref",
            holderHandle: "holder_refusal_01",
            proof: Object.freeze({ verdict: "holder_gone", holderHandle: "holder_refusal_01" }),
          }) as unknown as ProductionGameSessionWorldBindingSlotReleaseInput,
        ),
      ),
      "game_session_world_binding_slot_proof_invalid",
    );
    // A refusal is not a half-write, and it is not a falsy success: the holder
    // is exactly where it was, so the same slot still releases with its own
    // handle and its own verdict.
    assert.equal(
      (
        await authority.readGameSessionWorldBindingSlotHolder(
          Object.freeze({ integrationId: "stardew", bindingRef: "opaque_world_ref" }),
        )
      )?.holderHandle,
      "holder_refusal_01",
    );
    assert.equal(
      (
        await authority.releaseGameSessionWorldBindingSlot(
          Object.freeze({
            integrationId: "stardew",
            bindingRef: "opaque_world_ref",
            holderHandle: "holder_refusal_01",
            proof: slotReleaseProof("holder_refusal_01"),
          }),
        )
      ).status,
      "terminal",
    );
    // A repeated call after success is the terminal refusal, not a silent no-op
    // that would report success for a call that released nothing.
    assert.equal(
      await codeOf(() =>
        authority.releaseGameSessionWorldBindingSlot(
          Object.freeze({
            integrationId: "stardew",
            bindingRef: "opaque_world_ref",
            holderHandle: "holder_refusal_01",
            proof: slotReleaseProof("holder_refusal_01"),
          }),
        ),
      ),
      "game_session_world_binding_slot_holder_terminal",
    );
    // The new members run the same store validation layer every other member
    // runs before its bounded refusals: a malformed slot and a malformed handle
    // are refused by that layer's own code, not by a member-specific one. Note
    // that these codes are produced after the store's own bootstrap-bound
    // transaction has opened (`validateExpectedBootstrap` + `rejectQuarantined`
    // run first inside it), so receiving them proves the bootstrap-bound path
    // executed on these members too.
    await assert.rejects(
      authority.readGameSessionWorldBindingSlotHolder(
        Object.freeze({ integrationId: "stardew", bindingRef: "not an opaque ref" }),
      ),
      /invalid_game_session_world_binding/,
    );
    await assert.rejects(
      authority.releaseGameSessionWorldBindingSlot(
        Object.freeze({
          integrationId: "stardew",
          bindingRef: "opaque_world_ref",
          holderHandle: "not an opaque handle",
          proof: slotReleaseProof("holder_refusal_01"),
        }),
      ),
      /invalid_game_session_world_binding/,
    );
  } finally {
    await game?.close().catch(() => undefined);
    cleanup(root);
  }
});

/**
 * The mount is the Host's own decision, so this drives the real constructor over the two shapes a
 * launcher used to classify by hand: a first run that died before publishing, and a published
 * authority. Nothing about these asserts a caller's opinion - the constructor is given the manifest
 * and nothing else, and what it does comes from the records in the runtime root.
 *
 * The shape it replaced is worth naming because it is the failure this test exists to prevent: a
 * cross-process "known" over a first run that never published made this first call reject with
 * `production_authority_artifact_present`, and the installation could never finish that first run
 * because nothing could discard the leftover any more. A launcher can only be right about the mount
 * by duplicating records the Host already holds, so it no longer says anything about it.
 */
test("the shared mount finishes a staged leftover and then opens the authority it published", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "the case needs a real WindowsNamedMutexBroker lease, which a POSIX host cannot create; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const root = canonicalTestRootSync("semantic-mount-staged-leftover-");
  const authorityRoot = join(root, "runtime", ".gamebuddy-semantic-continuity-v1");
  const markerPath = join(authorityRoot, "production-authority-marker.json");
  let shared:
    | Awaited<ReturnType<typeof internalCoordinator.createSharedSemanticProductionAuthorityFromDeploymentManifest>>
    | undefined;
  try {
    const deployment = await loadHostDeploymentManifest(manifest(root));
    const firstRun = await internalCoordinator.createFreshSemanticProductionAuthorityFromDeploymentManifest(deployment);
    await firstRun.close();
    // The crash this state is: the database is bootstrapped, the publication marker never landed.
    rmSync(markerPath);
    // The launcher's own two records, in the runtime root it names as `runtimeRoot`.
    writeFileSync(join(root, "runtime", "deployment-identity.json"), "{}\n");
    writeFileSync(join(root, "runtime", "deployment-first-run-staging.json"), "{}\n");

    shared = await internalCoordinator.createSharedSemanticProductionAuthorityFromDeploymentManifest(deployment);
    const published = readFileSync(markerPath);
    assert.ok(published.length > 0, "the shared mount did not publish an authority over the staged leftover");
    // The composition starts the mounted Chat runtime on the mount it just made, and a known
    // mount takes the terminal successor the previous run left behind.
    await (await shared.chat.startMountedChatRuntime()).close();
    await shared.close();
    shared = undefined;

    // The second launch is the ordinary one: the authority it just published is opened, and an
    // open never rewrites the publication marker.
    shared = await internalCoordinator.createSharedSemanticProductionAuthorityFromDeploymentManifest(deployment);
    assert.deepEqual(
      readFileSync(markerPath),
      published,
      "the second mount republished the authority, so it provisioned a root that was already complete",
    );
  } finally {
    await shared?.close().catch(() => undefined);
    cleanup(root);
  }
});
