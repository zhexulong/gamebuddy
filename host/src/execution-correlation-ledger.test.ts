import assert from "node:assert/strict";
import test from "node:test";
import { ExecutionCorrelationLedger, TERMINAL_EXECUTION_STATES } from "./execution-correlation-ledger.js";
import { EXECUTION_STATES, type ExecutionReceipt, type ExecutionState } from "./extensions/stardew/bridge/protocol.js";

const receipt = (state: ExecutionState = "accepted") => ({
  requestId: "request_1",
  executionId: "execution_1",
  actionId: "move_to_tile",
  state,
  reasonCode: state,
  revision: 1,
  evidence: null,
});

test("epoch cancellation remains unsettled until a late receipt receives exact settled cancellation", async () => {
  const sent: string[][] = [];
  let settleCancel!: () => void;
  const cancelSettled = new Promise<void>((resolve) => {
    settleCancel = resolve;
  });
  const ledger = new ExecutionCorrelationLedger(async (...args) => {
    sent.push(args);
    await cancelSettled;
    return receipt("cancelled");
  });
  ledger.beforeWrite({ ownerId: "owner_1", epoch: 4, requestId: "request_1" });
  const pending = ledger.requestCancelEpoch(4, "stop_all");
  assert.equal(pending.length, 1);
  let completed = false;
  void Promise.all(pending).then(() => {
    completed = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(completed, false);
  ledger.bindReceipt(receipt());
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [["request_1", "execution_1", "stop_all"]]);
  assert.equal(completed, false);
  settleCancel();
  await Promise.all(pending);
  assert.equal(completed, true);
});

test("cancellation rejection settles the STOP barrier as a rejection", async () => {
  const ledger = new ExecutionCorrelationLedger(async () => {
    throw new Error("adapter_cancel_rejected");
  });
  ledger.beforeWrite({ ownerId: "owner_1", epoch: 4, requestId: "request_1" });
  const pending = ledger.requestCancelEpoch(4, "stop_all");
  ledger.bindReceipt(receipt("running"));
  await assert.rejects(() => Promise.all(pending), /adapter_cancel_rejected/);
});

test("terminal receipt after dispatch cancellation retires before it can send a cancel", async () => {
  for (const state of TERMINAL_EXECUTION_STATES) {
    const sent: string[][] = [];
    const ledger = new ExecutionCorrelationLedger(async (...args) => {
      sent.push(args);
      return receipt("cancelled");
    });
    ledger.beforeWrite({ ownerId: "owner_1", epoch: 4, requestId: "request_1" });
    assert.equal(ledger.requestCancelEpoch(4, "stop_all").length, 1);

    ledger.bindReceipt(receipt(state));
    ledger.bindReceipt(receipt(state));

    assert.deepEqual(sent, [], `${state} receipt must not send a cancel`);
  }
});

test("every terminal receipt settles the pre-receipt STOP barrier without sending a cancel", async () => {
  for (const state of TERMINAL_EXECUTION_STATES) {
    const sent: string[][] = [];
    const ledger = new ExecutionCorrelationLedger(async (...args) => {
      sent.push(args);
      return receipt("cancelled");
    });
    ledger.beforeWrite({ ownerId: "owner_1", epoch: 4, requestId: "request_1" });
    const pending = ledger.requestCancelEpoch(4, "stop_all");
    let settled = false;
    void Promise.all(pending).then(() => {
      settled = true;
    });
    // The receipt arrives (e.g. after a disconnect) before any execution id
    // was ever bound, so no cancel can be sent; the terminal receipt alone
    // must conclude the registration or the STOP barrier would hang.
    ledger.bindReceipt(receipt(state));
    await assertSettled(Promise.all(pending), "stop_barrier_never_settled");
    assert.equal(settled, true, `${state} must settle the STOP barrier`);
    assert.deepEqual(sent, [], `${state} receipt must not send a cancel`);
  }
});

test("an unknown write with no execution id concludes the STOP barrier instead of awaiting a cancel", async () => {
  // `markUncertain` is the ONE answer that says the write may have happened and the reply was lost. No execution
  // id was ever bound, so `#sendPendingCancel` can only answer null: a barrier left pending for that lineage is a
  // STOP that can never conclude, and `interrupt()` awaits every registration of the epoch - so the whole runtime
  // stop would be the thing that hangs, not the action. Measured reading of the code: nothing else resolves it.
  const sent: string[][] = [];
  const ledger = new ExecutionCorrelationLedger(async (...args) => {
    sent.push(args);
    return receipt("cancelled");
  });
  ledger.beforeWrite({ ownerId: "owner_1", epoch: 4, requestId: "request_1", idempotencyKey: "idem_1" });
  // STOP races the dispatch, so the barrier exists before the outcome is known.
  const barrier = ledger.requestCancelEpoch(4, "stop_all");
  await ledger.markUncertain({ ownerId: "owner_1", epoch: 4, requestId: "request_1" });

  await assertSettled(Promise.all(barrier), "stop_barrier_never_settled");
  assert.deepEqual(sent, [], "there is no execution id, so no exact cancel can be sent");
  assert.deepEqual(
    ledger.uncertainDispatches().map((dispatch) => dispatch.requestId),
    ["request_1"],
    "concluding the barrier is not a claim the write did not happen: the lineage stays recoverable",
  );
});

test("a STOP that arrives after the write went unknown concludes without a cancel", async () => {
  const sent: string[][] = [];
  const ledger = new ExecutionCorrelationLedger(async (...args) => {
    sent.push(args);
    return receipt("cancelled");
  });
  ledger.beforeWrite({ ownerId: "owner_1", epoch: 4, requestId: "request_1", idempotencyKey: "idem_1" });
  await ledger.markUncertain({ ownerId: "owner_1", epoch: 4, requestId: "request_1" });

  await assertSettled(Promise.all(ledger.requestCancelEpoch(4, "stop_all")), "stop_barrier_never_settled");
  assert.deepEqual(sent, []);
});

test("a lineage fenced by recovery concludes the STOP barrier it can never cancel", async () => {
  // The fence is the strongest form of the same fact: after it a late receipt is REFUSED
  // (`execution_correlation_recovery_required`), so no cancel can ever be produced for this lineage.
  const sent: string[][] = [];
  const ledger = new ExecutionCorrelationLedger(async (...args) => {
    sent.push(args);
    return receipt("cancelled");
  });
  const dispatch = { ownerId: "owner_1", epoch: 4, requestId: "request_1", idempotencyKey: "idem_1" } as const;
  ledger.beforeWrite(dispatch);
  await ledger.markUncertain(dispatch);
  await ledger.markRecoveryRequired(dispatch);

  await assertSettled(Promise.all(ledger.requestCancelEpoch(4, "stop_all")), "stop_barrier_never_settled");
  assert.deepEqual(sent, []);
});

test("terminal receipt settles the STOP barrier even while an exact cancel is still in flight", async () => {
  const sent: string[][] = [];
  const cancelInFlight = new Promise<ExecutionReceipt>(() => undefined);
  const ledger = new ExecutionCorrelationLedger(async (...args) => {
    sent.push(args);
    await cancelInFlight;
    return receipt("cancelled");
  });
  ledger.beforeWrite({ ownerId: "owner_1", epoch: 4, requestId: "request_1" });
  const pending = ledger.requestCancelEpoch(4, "stop_all");
  ledger.bindReceipt(receipt("running"));
  assert.deepEqual(sent, [["request_1", "execution_1", "stop_all"]]);
  let settled = false;
  void Promise.all(pending).then(() => {
    settled = true;
  });
  // A late terminal receipt after a disconnect must conclude STOP even when
  // the already-sent cancel can never settle or will reject.
  ledger.bindReceipt(receipt("cancelled"));
  await assertSettled(Promise.all(pending), "stop_barrier_never_settled");
  assert.equal(settled, true, "terminal receipt must settle the STOP barrier");
});

test("terminal classification is exactly the protocol receipt states minus progress states", () => {
  const progress = new Set<ExecutionState>(["accepted", "running", "meaningful_progress"]);
  const expected = [...EXECUTION_STATES].filter((state) => !progress.has(state)).sort();
  assert.deepEqual([...TERMINAL_EXECUTION_STATES].sort(), expected);
});

test("nonterminal receipt after dispatch cancellation sends one exact cancel", async () => {
  for (const state of ["accepted", "running", "meaningful_progress"] as const) {
    const sent: string[][] = [];
    const ledger = new ExecutionCorrelationLedger(async (...args) => {
      sent.push(args);
      return receipt("cancelled");
    });
    ledger.beforeWrite({ ownerId: "owner_1", epoch: 4, requestId: "request_1" });
    assert.equal(ledger.requestCancelEpoch(4, "stop_all").length, 1);

    ledger.bindReceipt(receipt(state));
    ledger.bindReceipt(receipt("succeeded"));

    assert.deepEqual(sent, [["request_1", "execution_1", "stop_all"]], `${state} receipt must send one cancel`);
  }
});

test("owner-scoped pending cancellation cannot cancel another owner in the same epoch", async () => {
  const sent: string[][] = [];
  const ledger = new ExecutionCorrelationLedger(async (...args) => {
    sent.push(args);
    return { ...receipt("cancelled"), requestId: args[0], executionId: args[1] };
  });
  const ownerOne = { ownerId: "owner_1", epoch: 4 };
  const ownerTwo = { ownerId: "owner_2", epoch: 4 };
  ledger.beforeWrite({ ...ownerOne, requestId: "request_1" });
  ledger.beforeWrite({ ...ownerTwo, requestId: "request_2" });
  assert.deepEqual(ledger.requestCancelOwner(ownerOne, "owner_one_stopped"), []);
  ledger.bindReceipt(receipt());
  ledger.bindReceipt({ ...receipt(), requestId: "request_2", executionId: "execution_2" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [["request_1", "execution_1", "owner_one_stopped"]]);
});

test("exact cancel rejects unknown or mismatched owner/epoch tuple", () => {
  const ledger = new ExecutionCorrelationLedger(async () => receipt("cancelled"));
  ledger.beforeWrite({ ownerId: "owner_1", epoch: 4, requestId: "request_1" });
  ledger.bindReceipt(receipt());
  assert.throws(
    () => ledger.requestCancelExact({ ownerId: "other", epoch: 4 }, "request_1", "execution_1", "stop"),
    /unknown_execution_correlation/,
  );
  assert.throws(
    () => ledger.requestCancelExact({ ownerId: "owner_1", epoch: 5 }, "request_1", "execution_1", "stop"),
    /unknown_execution_correlation/,
  );
  assert.throws(
    () => ledger.requestCancelExact({ ownerId: "owner_1", epoch: 4 }, "request_1", "other", "stop"),
    /unknown_execution_correlation/,
  );
});

test("terminal bindings retain bounded tombstones and reject request id reuse", () => {
  const ledger = new ExecutionCorrelationLedger(async () => receipt("cancelled"), { maxTombstones: 2 });
  for (const requestId of ["a", "b", "c"]) {
    ledger.beforeWrite({ ownerId: "owner", epoch: 1, requestId });
    ledger.bindReceipt({ ...receipt("succeeded"), requestId });
  }
  assert.doesNotThrow(() => ledger.beforeWrite({ ownerId: "owner", epoch: 1, requestId: "a" }));
  assert.throws(
    () => ledger.beforeWrite({ ownerId: "owner", epoch: 1, requestId: "c" }),
    /duplicate_execution_correlation/,
  );
});

async function assertSettled(promise: Promise<unknown>, message: string): Promise<void> {
  await Promise.race([
    promise.then(() => undefined),
    new Promise<undefined>((_, reject) => setTimeout(() => reject(new Error(message)), 1_000)),
  ]);
}

const dispatchOf = (
  requestId: string,
  action: "till_soil",
  args: Record<string, unknown>,
  expectedRevision: number,
) => ({
  ownerId: "owner_1",
  epoch: 4,
  requestId,
  idempotencyKey: `${requestId}_key`,
  recoveryMaterial: Object.freeze({
    logicalActionId: "logical_1",
    request: Object.freeze({
      action,
      args,
      expectedRevision,
      requestId,
      idempotencyKey: `${requestId}_key`,
      deadlineMs: 1_000,
    }),
  }),
});

const refusedReceipt = (requestId: string, action: string, reasonCode: string) => ({
  requestId,
  executionId: `execution_${requestId}`,
  actionId: action,
  state: "rejected" as ExecutionState,
  reasonCode,
  revision: 1,
  evidence: null,
});

test("a refusal in the same world is not dispatched a second time, and names the action that was refused", () => {
  const ledger = new ExecutionCorrelationLedger(async () => receipt());
  ledger.beforeWrite(dispatchOf("request_1", "till_soil", { x: 64, y: 17 }, 7));
  ledger.bindReceipt(refusedReceipt("request_1", "till_soil", "soil_not_diggable:not_map_diggable"));
  assert.throws(
    () => ledger.beforeWrite(dispatchOf("request_2", "till_soil", { x: 64, y: 17 }, 7)),
    /repeated_refused_request:till_soil:soil_not_diggable:not_map_diggable/,
  );
});

test("a world that moved forgets the refusal, so the tile that became tillable is tried again", () => {
  const ledger = new ExecutionCorrelationLedger(async () => receipt());
  ledger.beforeWrite(dispatchOf("request_1", "till_soil", { x: 64, y: 17 }, 7));
  ledger.bindReceipt(refusedReceipt("request_1", "till_soil", "soil_not_diggable:not_map_diggable"));
  // The same tile, one revision later: clearing a rock changes what the ground admits, and a guard that ignored that
  // would trade a repeated request for a tile she never gets to work again.
  assert.doesNotThrow(() => ledger.beforeWrite(dispatchOf("request_2", "till_soil", { x: 64, y: 17 }, 8)));
});

test("a different target is not collateral damage of one refused tile", () => {
  const ledger = new ExecutionCorrelationLedger(async () => receipt());
  ledger.beforeWrite(dispatchOf("request_1", "till_soil", { x: 64, y: 17 }, 7));
  ledger.bindReceipt(refusedReceipt("request_1", "till_soil", "soil_not_diggable:not_map_diggable"));
  assert.doesNotThrow(() => ledger.beforeWrite(dispatchOf("request_2", "till_soil", { x: 64, y: 18 }, 7)));
});
