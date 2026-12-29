import assert from "node:assert/strict";
import test from "node:test";
import {
  createActionExecutionCoordinator,
  executionWakeSourceFor,
  normalizeExecutionWake,
  type ActionExecutionAdmission,
  type ActionExecutionCoordinator,
  HostNodeAdmissionService,
} from "./action-execution-coordinator.internal.js";
import { ExecutionCorrelationLedger } from "./execution-correlation-ledger.js";
import { StardewLogicalActionRecoveryJournal } from "./extensions/stardew/stardew-logical-action-recovery-journal.js";
import type { BodyNodeAdmissionChallenge } from "./extensions/stardew/bridge/protocol.js";
import { createIntegrationActionCatalog, type GameIntegrationAdapter } from "./game-integration-adapter.js";
import type { GameConnection } from "./game-connection.js";
import type { ExecutionReceipt, ExecutionState } from "./extensions/stardew/bridge/protocol.js";
import { RUN_SPAN_NAMES, createRunTrace, type RunTrace } from "./run-trace.js";

function receipt(overrides: Partial<ExecutionReceipt> = {}): ExecutionReceipt {
  return {
    requestId: "request_01",
    executionId: "execution_01",
    actionId: "move_to_tile",
    state: "accepted" as ExecutionState,
    reasonCode: "accepted",
    revision: 1,
    evidence: null,
    ...overrides,
  };
}

/**
 * One deadline for every challenge this file builds.
 *
 * It used to be `Date.now() + 10_000` per challenge, so a REPLAY built a few milliseconds later disagreed with the first
 * challenge's deadline as well as with whatever the test had changed - and the coordinator, which now names every field that
 * disagreed, answered `admission_record_conflict:deadline:policy_identity` where the test asked about the identity alone. The
 * fixture has to differ only in what a test changes, which is what a repeatable fixture means; the value stays in the future so
 * an expiry check still sees a live deadline.
 */
const DEADLINE_MS = Date.now() + 600_000;

function challenge(overrides: Partial<BodyNodeAdmissionChallenge> = {}): BodyNodeAdmissionChallenge {
  return {
    programId: "program_01",
    nodeId: "node_source",
    nodeAttempt: 1,
    admissionAttempt: 1,
    stopEpoch: 4,
    catalogRevision: 11,
    policyIdentity: { value: "mod-policy_01", capabilityRevision: 7 },
    actionId: "move_to_tile",
    canonicalBoundArgs: { x: { type: "integer", canonicalValue: "1" }, y: { type: "integer", canonicalValue: "2" } },
    derivedResourceClaims: { actor: "embodied_actor" },
    deadlineMs: DEADLINE_MS,
    ...overrides,
  };
}

function coordinatorFixture(
  cancelCalls: string[][],
  trace?: RunTrace,
): Readonly<{ coordinator: ActionExecutionCoordinator; cancelCalls: string[][] }> {
  const base: GameIntegrationAdapter = {
    descriptor: Object.freeze({
      integrationId: "test-arcade",
      version: "fixture-v1",
      toolNamePrefix: "arcade_",
    }),
    actionCatalog: createIntegrationActionCatalog([]),
    defaultPolicy: Object.freeze({ policyVersion: 1, deniedActions: [], deniedFamilies: [] }),
    parsePolicy: (value: unknown) => value as never,
    actorId: () => "fixture_actor",
    assertIdentityBinding: () => undefined,
    worldScope: () => null,
    createToolSet: () => ({ observation: [], actions: [], knowledge: [] }),
    knowledgeMetadata: () => ({ mounted: false, gameVersion: null, bundleVersion: null }),
    status: () => ({
      connected: true,
      capabilities: [],
      capabilityRevision: null,
      snapshotRevision: null,
      latestReceiptState: null,
      latestReasonCode: null,
    }),
    readState: () => ({
      connected: true,
      sessionId: null,
      capabilities: [],
      capabilityRevision: null,
      snapshotRevision: null,
      activeExecution: null,
      latestReceipt: null,
      latestReasonCode: null,
    }),
    cancelExecution: () => "cancelled",
    parseReceipt: () => null,
    actionIdForToolName: () => null,
    isCancellationTool: () => false,
  };
  const connection: GameConnection = {
    scope: { integrationId: "test-arcade" },
    module: {
      ...base,
      cancelExecution: (_connection_, requestId, executionId, reasonCode) => {
        cancelCalls.push([requestId, executionId, reasonCode]);
        return "cancelled";
      },
    },
    state: { connected: true },
  };
  return {
    coordinator: createActionExecutionCoordinator(connection, trace === undefined ? {} : { trace }),
    cancelCalls,
  };
}

test("one exact-node admission state machine grants controller-named source and successor nodes without rewriting them", async () => {
  const journal = new StardewLogicalActionRecoveryJournal();
  const seen: BodyNodeAdmissionChallenge[] = [];
  const service = new HostNodeAdmissionService(journal, (item) => {
    seen.push(item);
    return { result: "granted", attachmentGeneration: "attachment_01", policyRevision: "policy_01" };
  });
  const source = challenge();
  const successor = challenge({ nodeId: "node_successor" });
  const [sourceResult, successorResult] = await Promise.all([service.admit(source), service.admit(successor)]);
  assert.equal(sourceResult.result, "granted");
  assert.equal(successorResult.result, "granted");
  assert.deepEqual(seen, [source, successor]);
  if (sourceResult.result === "granted") {
    assert.deepEqual(sourceResult.grant.canonicalBoundArgs, source.canonicalBoundArgs);
    assert.deepEqual(sourceResult.grant.policyIdentity, source.policyIdentity);
  }
  assert.equal(journal.admissionRecord(source)?.state, "grant_issued");
});

test("node admission binds grants to opaque Mod policy identity and rejects mismatched replay", async () => {
  const journal = new StardewLogicalActionRecoveryJournal();
  const service = new HostNodeAdmissionService(journal, (_item) => ({
    result: "granted",
    attachmentGeneration: "attachment_01",
    policyRevision: "host-policy_01",
  }));
  const issued = await service.admit(challenge());
  assert.equal(issued.result, "granted");
  if (issued.result === "granted")
    assert.deepEqual(issued.grant.policyIdentity, { value: "mod-policy_01", capabilityRevision: 7 });

  // Same node lineage but a substituted Mod identity cannot replay its earlier grant. The answer names the field the
  // durable record disagreed on, and nothing about the LIVE policy identity: `policy_identity_mismatch` claimed a
  // disagreement the validator never found, which is what made the model read a terminal veto as transient.
  const substituted = challenge({ policyIdentity: { value: "mod-policy_02", capabilityRevision: 7 } });
  assert.throws(() => journal.admissionRecord(substituted), /node_admission_challenge_mismatch/);
  assert.deepEqual(await service.admit(substituted), {
    result: "rejected",
    code: "admission_record_conflict:policy_identity",
  });
});

test("node admission journals before reply and treats write loss, response loss, and validator loss as unavailable", async () => {
  const item = challenge();
  const lostWrite = new HostNodeAdmissionService(
    new StardewLogicalActionRecoveryJournal({
      write: () => {
        throw new Error("disk");
      },
    }),
    () => ({ result: "granted", attachmentGeneration: "attachment_01", policyRevision: "policy_01" }),
  );
  assert.deepEqual(await lostWrite.admit(item), {
    result: "unavailable",
    code: "admission_unavailable:validator_threw:disk",
  });

  const journal = new StardewLogicalActionRecoveryJournal();
  const service = new HostNodeAdmissionService(journal, () => ({
    result: "granted",
    attachmentGeneration: "attachment_01",
    policyRevision: "policy_01",
  }));
  const issued = await service.admit(item);
  assert.equal(issued.result, "granted");
  // A lost response is replayed from durable grant correlation, not recomputed.
  assert.deepEqual(await service.admit(item), issued);
  const unavailable = new HostNodeAdmissionService(journal, () => {
    throw new Error("bridge_lost");
  });
  assert.deepEqual(await unavailable.admit(challenge({ admissionAttempt: 2 })), {
    result: "unavailable",
    code: "admission_unavailable",
  });

  const decisionUnavailable = new HostNodeAdmissionService(journal, () => ({
    result: "unavailable",
    code: "admission_unavailable",
  }));
  assert.deepEqual(await decisionUnavailable.admit(challenge({ admissionAttempt: 3 })), {
    result: "unavailable",
    code: "admission_unavailable",
  });
});

test("node admission deterministically rejects deadline, STOP, catalog, and policy vetoes without calling execute", async () => {
  const journal = new StardewLogicalActionRecoveryJournal();
  const service = new HostNodeAdmissionService(journal, (item) => {
    if (item.stopEpoch !== 4) return { result: "rejected", code: "stop_epoch_closed" };
    if (item.catalogRevision !== 11) return { result: "rejected", code: "catalog_revision_mismatch" };
    return { result: "rejected", code: "policy_denied" };
  });
  assert.deepEqual(await service.admit(challenge({ deadlineMs: Date.now() - 1 })), {
    result: "rejected",
    code: "deadline_expired",
  });
  assert.deepEqual(await service.admit(challenge({ admissionAttempt: 2, stopEpoch: 5 })), {
    result: "rejected",
    code: "stop_epoch_closed",
  });
  assert.deepEqual(await service.admit(challenge({ admissionAttempt: 3, catalogRevision: 12 })), {
    result: "rejected",
    code: "catalog_revision_mismatch",
  });
  assert.deepEqual(await service.admit(challenge({ admissionAttempt: 4 })), {
    result: "rejected",
    code: "policy_denied",
  });
});

test("Host admission grants preserve independent catalog and Mod capability revisions", async () => {
  const journal = new StardewLogicalActionRecoveryJournal();
  const item = challenge({ catalogRevision: 19, policyIdentity: { value: "mod-policy_02", capabilityRevision: 3 } });
  const service = new HostNodeAdmissionService(journal, () => ({
    result: "granted",
    attachmentGeneration: "attachment_02",
    policyRevision: "host-policy_02",
  }));
  const admitted = await service.admit(item);
  assert.equal(admitted.result, "granted");
  if (admitted.result === "granted") {
    assert.equal(admitted.grant.catalogRevision, 19);
    assert.equal(admitted.grant.policyIdentity.capabilityRevision, 3);
    assert.notEqual(admitted.grant.catalogRevision, admitted.grant.policyIdentity.capabilityRevision);
    assert.deepEqual(admitted.grant.canonicalBoundArgs, item.canonicalBoundArgs);
    assert.deepEqual(admitted.grant.derivedResourceClaims, item.derivedResourceClaims);
  }
});

test("coordinator mints an admission whose response receipt and fact-route receipt are the same bridge transition", async () => {
  const { coordinator } = coordinatorFixture([]);
  const admission = coordinator.createAdmission();
  const dispatch = { ...admission.owner, requestId: "request_01" };
  await admission.observer.beforeWrite(dispatch);
  const first = receipt();
  // The Mod fact route delivers the transition before the execute response
  // resolves. Both carry the identical receipt; the second delivery must be an
  // idempotent no-op rather than a false order violation.
  coordinator.receiveReceipt(first);
  assert.doesNotThrow(() => admission.observer.bindReceipt(first));
});

test("coordinator admission observer forwards the ledger beforeWrite settlement", async () => {
  const beforeWrite = ExecutionCorrelationLedger.prototype.beforeWrite;
  const settled = Promise.resolve();
  let called = false;
  ExecutionCorrelationLedger.prototype.beforeWrite = () => {
    called = true;
    return settled;
  };
  try {
    const { coordinator } = coordinatorFixture([]);
    const admission = coordinator.createAdmission();
    const result = admission.observer.beforeWrite({
      ...admission.owner,
      requestId: "request_01",
    });
    assert.equal(typeof (result as Promise<void>).then, "function");
    await result;
    assert.equal(called, true);
  } finally {
    ExecutionCorrelationLedger.prototype.beforeWrite = beforeWrite;
  }
});

test("coordinator admission observer rejects when interruption occurs during ledger beforeWrite", async () => {
  const beforeWrite = ExecutionCorrelationLedger.prototype.beforeWrite;
  let releaseBeforeWrite!: () => void;
  let beforeWriteCalled = false;
  const blocked = new Promise<void>((resolve) => {
    releaseBeforeWrite = resolve;
  });
  ExecutionCorrelationLedger.prototype.beforeWrite = () => {
    beforeWriteCalled = true;
    return blocked;
  };
  try {
    const { coordinator } = coordinatorFixture([]);
    const admission = coordinator.createAdmission();
    const result = admission.observer.beforeWrite({
      ...admission.owner,
      requestId: "request_01",
    });
    await Promise.resolve();
    assert.equal(beforeWriteCalled, true);

    await coordinator.interrupt("runtime_stopped");
    releaseBeforeWrite();

    await assert.rejects(result as Promise<void>, /stale_interruption_admission/);
  } finally {
    ExecutionCorrelationLedger.prototype.beforeWrite = beforeWrite;
  }
});

test("coordinator admission observer fences synchronous ledger admission when STOP is queued before tool continuation", async () => {
  const { coordinator } = coordinatorFixture([]);
  const admission = coordinator.createAdmission();
  const result = admission.observer.beforeWrite({
    ...admission.owner,
    requestId: "request_01",
  });
  const interruption = coordinator.interrupt("runtime_stopped");
  await assert.rejects(Promise.resolve(result), /stale_interruption_admission/);
  // The interrupted pre-write registration still owns the STOP barrier. A
  // terminal Mod fact concludes that barrier without permitting a native write.
  coordinator.receiveReceipt(receipt({ state: "rejected", reasonCode: "runtime_stopped" }));
  await interruption;
});

test("an unknown write concludes the STOP barrier, so interrupt() returns instead of waiting for a cancel", async () => {
  // The end of the hang the ledger settles: `interrupt()` awaits every registration of the epoch, and an unknown
  // write has no execution id to cancel. Nothing may arrive to conclude it, so the barrier has to conclude itself.
  const { coordinator } = coordinatorFixture([]);
  const admission = coordinator.createAdmission();
  await admission.observer.beforeWrite({ ...admission.owner, requestId: "request_01" });
  await admission.observer.markUncertain({ ...admission.owner, requestId: "request_01" });

  await Promise.race([
    coordinator.interrupt("runtime_stopped"),
    new Promise<undefined>((_, reject) => setTimeout(() => reject(new Error("interrupt_never_returned")), 1_000)),
  ]);
});

test("coordinator admission observer binds a fresh response through the single audited path", async () => {
  const { coordinator } = coordinatorFixture([]);
  const admission = coordinator.createAdmission();
  await admission.observer.beforeWrite({ ...admission.owner, requestId: "request_01" });
  const succeeded = receipt({ state: "succeeded", reasonCode: "done", evidence: { detail: "ok" } });
  assert.doesNotThrow(() => admission.observer.bindReceipt(succeeded));
});

test("coordinator rejects an otherwise-identical duplicate delivery with a different action ID", async () => {
  const { coordinator } = coordinatorFixture([]);
  const admission = coordinator.createAdmission();
  await admission.observer.beforeWrite({ ...admission.owner, requestId: "request_01" });
  const factReceipt = receipt();
  coordinator.receiveReceipt(factReceipt);
  assert.throws(
    () =>
      admission.observer.bindReceipt({
        ...factReceipt,
        actionId: "chop_tree",
      }),
    /execution_receipt_replay_rejected:non_monotonic_revision/,
  );
});

test("coordinator rejects a duplicate delivery with a different reason code", async () => {
  const { coordinator } = coordinatorFixture([]);
  const admission = coordinator.createAdmission();
  await admission.observer.beforeWrite({ ...admission.owner, requestId: "request_01" });
  const factReceipt = receipt({ state: "accepted", reasonCode: "accepted_from_fact" });
  coordinator.receiveReceipt(factReceipt);
  assert.throws(
    () =>
      admission.observer.bindReceipt({
        ...factReceipt,
        reasonCode: "different_response_reason",
      }),
    /execution_receipt_replay_rejected:non_monotonic_revision/,
  );
});

test("coordinator rejects receipt order violations fail-closed on the dispatch path", async () => {
  const { coordinator } = coordinatorFixture([]);
  const admission = coordinator.createAdmission();
  await admission.observer.beforeWrite({ ...admission.owner, requestId: "request_01" });
  assert.doesNotThrow(() => coordinator.receiveReceipt(receipt({ state: "accepted", revision: 1 })));
  const succeeded = receipt({ state: "succeeded", revision: 2, evidence: { detail: "ok" } });
  assert.doesNotThrow(() => coordinator.receiveReceipt(succeeded));
  // A genuine transition regression can never be admitted through the response
  // or fact route: it must fail closed before it can reach the correlation ledger.
  assert.throws(
    () => coordinator.receiveReceipt(receipt({ state: "running", revision: 3 })),
    /execution_receipt_replay_rejected:terminal_state_rewritten/,
  );
  // Rewriting a settled transition at the SAME revision is still a rewrite.
  assert.throws(
    () => coordinator.receiveReceipt(receipt({ state: "failed", revision: 2 })),
    /execution_receipt_replay_rejected:non_monotonic_revision/,
  );
});

test("coordinator drops a late lower-revision delivery of a transition it already passed", async () => {
  // The Mod publishes progress transitions as facts while it routes and answers
  // the execution_request with the transition its router produced. When that
  // response arrives after later facts, the execution legitimately reports an
  // earlier revision. Forwarding it reported "not created" for an action the
  // world had already performed (the caller then re-dispatched it) and could
  // downgrade correlation state, so it is dropped instead.
  const { coordinator } = coordinatorFixture([]);
  const admission = coordinator.createAdmission();
  await admission.observer.beforeWrite({ ...admission.owner, requestId: "request_01" });
  // Facts already advanced the execution past `accepted`.
  assert.doesNotThrow(() => coordinator.receiveReceipt(receipt({ state: "accepted", revision: 14 })));
  assert.doesNotThrow(() =>
    coordinator.receiveReceipt(receipt({ state: "meaningful_progress", revision: 18, evidence: { detail: "step" } })),
  );
  // The late response carries the router's earlier transition: dropped, not raised.
  assert.doesNotThrow(() => coordinator.receiveReceipt(receipt({ state: "accepted", revision: 13 })));
  // The newer transition still governs and a later genuine transition is admitted.
  assert.doesNotThrow(() =>
    coordinator.receiveReceipt(receipt({ state: "meaningful_progress", revision: 18, evidence: { detail: "step" } })),
  );
  assert.doesNotThrow(() =>
    coordinator.receiveReceipt(receipt({ state: "succeeded", revision: 20, evidence: { detail: "ok" } })),
  );
  // And a real rewrite at the same revision still fails closed.
  assert.throws(
    () => coordinator.receiveReceipt(receipt({ state: "failed", revision: 20 })),
    /execution_receipt_replay_rejected:non_monotonic_revision/,
  );
});

test("coordinator rejects success without evidence and mismatched executions", async () => {
  const { coordinator } = coordinatorFixture([]);
  assert.throws(
    () => coordinator.receiveReceipt(receipt({ state: "succeeded", revision: 1, evidence: null })),
    /execution_receipt_replay_rejected:success_without_evidence/,
  );
  const admission = coordinator.createAdmission();
  await admission.observer.beforeWrite({ ...admission.owner, requestId: "request_01" });
  coordinator.receiveReceipt(receipt({ state: "accepted", revision: 1 }));
  assert.throws(
    () => coordinator.receiveReceipt({ ...receipt({ state: "accepted", revision: 2 }), requestId: "request_02" }),
    /execution_receipt_replay_rejected:execution_request_mismatch/,
  );
});

test("coordinator exact cancel is owner-bound and epoch cancellation reaches only module.cancelExecution", async () => {
  const cancelCalls: string[][] = [];
  const { coordinator } = coordinatorFixture(cancelCalls);
  const admission = coordinator.createAdmission() as ActionExecutionAdmission;
  const epoch = admission.owner.epoch;
  await admission.observer.beforeWrite({ ...admission.owner, requestId: "request_01" });
  coordinator.receiveReceipt(receipt({ state: "accepted", revision: 1 }));
  // The admission's owner is fixed at minting time; a wrong tuple or a foreign
  // admission's owner can never target this pre-write registration.
  const otherAdmission = coordinator.createAdmission();
  assert.throws(
    () => otherAdmission.cancelExact("request_01", "execution_01", "forged"),
    /unknown_execution_correlation/,
  );
  assert.throws(
    () => admission.cancelExact("request_01", "other-execution", "forged"),
    /unknown_execution_correlation/,
  );
  await coordinator.cancelEpoch(epoch, "stop_all");
  assert.deepEqual(cancelCalls, [["request_01", "execution_01", "stop_all"]]);
});

test("coordinator interrupt seals admission and settles owned cancellation once", async () => {
  const cancelCalls: string[][] = [];
  const { coordinator } = coordinatorFixture(cancelCalls);
  const admission = coordinator.createAdmission();
  await admission.observer.beforeWrite({ ...admission.owner, requestId: "request_01" });
  coordinator.receiveReceipt(receipt({ state: "accepted", revision: 1 }));
  await coordinator.interrupt("runtime_stopped");
  assert.deepEqual(cancelCalls, [["request_01", "execution_01", "runtime_stopped"]]);
  // A sealed epoch must refuse every subsequent pre-write on any admission,
  // including ones minted after the interruption boundary.
  const stale = coordinator.createAdmission();
  assert.throws(
    () => stale.observer.beforeWrite({ ...stale.owner, requestId: "request_02" }),
    /stale_interruption_admission/,
  );
});

test("coordinator receiveWake shares one fail-closed wake normalization", () => {
  const { coordinator } = coordinatorFixture([]);
  assert.deepEqual(
    coordinator.receiveWake({
      kind: "terminal",
      requestId: "request_01",
      executionId: "execution_01",
      state: "succeeded",
      reasonCode: "done",
    }),
    {
      kind: "terminal",
      requestId: "request_01",
      executionId: "execution_01",
      state: "succeeded",
      reasonCode: "done",
    },
  );
  assert.deepEqual(coordinator.receiveWake({ kind: "invalidated", reasonCode: "fenced" }), {
    kind: "invalidated",
    reasonCode: "fenced",
  });
  assert.equal(
    coordinator.receiveWake({ kind: "terminal", requestId: "", executionId: "x", state: "s", reasonCode: "r" }),
    null,
  );
  assert.equal(coordinator.receiveWake({ kind: "disconnected", reasonCode: "" }), null);
  assert.equal(coordinator.receiveWake(null), null);
});

test("coordinator wake helper lookup and normalization remain launcher-compatible", () => {
  const source = { onExecutionWake: () => () => undefined };
  assert.equal(executionWakeSourceFor({ executionWakeSource: source }), source);
  assert.equal(executionWakeSourceFor({}), undefined);
  assert.equal(executionWakeSourceFor(null), undefined);
  assert.deepEqual(normalizeExecutionWake({ kind: "disconnected", reasonCode: "pipe_closed" }), {
    kind: "disconnected",
    reasonCode: "pipe_closed",
  });
  assert.deepEqual(normalizeExecutionWake({ kind: "invalidated", reasonCode: "pipe_closed" }), {
    kind: "invalidated",
    reasonCode: "pipe_closed",
  });
});

test("the Mod execution window is one span from the first progress receipt to the terminal one", async () => {
  const trace = createRunTrace("run_mod_execution");
  const { coordinator } = coordinatorFixture([], trace);
  const admission = coordinator.createAdmission();
  await admission.observer.beforeWrite({ ...admission.owner, requestId: "request_01" });

  // The execute response arrives while the Mod is still working: the span is open, not settled.
  coordinator.receiveReceipt(receipt({ state: "accepted", revision: 1 }));
  const [open] = trace.spans();
  assert.equal(open!.name, RUN_SPAN_NAMES.modExecute);
  assert.equal(open!.endMs, null);
  assert.equal(open!.attributes.state, "accepted");

  coordinator.receiveReceipt(
    receipt({ state: "succeeded", revision: 2, reasonCode: "target_reached", evidence: { detail: "ok" } }),
  );
  const spans = trace.spans();
  assert.equal(spans.length, 1);
  assert.equal(spans[0]!.attributes.state, "succeeded");
  assert.equal(spans[0]!.attributes.reasonCode, "target_reached");
  assert.ok(spans[0]!.endMs !== null);
});
