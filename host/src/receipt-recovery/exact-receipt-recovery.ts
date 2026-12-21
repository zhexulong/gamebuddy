import type { ActionExecutionCoordinator } from "../action-execution-coordinator.internal.js";

/**
 * The kernel's half of exact receipt recovery.
 *
 * <p>
 * WHAT THE HOST OWNS AND WHAT A GAME OWNS. The kernel owns the question - after a product composition has established a
 * completely new authenticated binding, replay each bounded uncertain tuple ONCE and admit the receipt the game answers
 * with into the correlation ledger. A game owns the answer: its own binding identity, its own receipt frame, and its own
 * rule for what counts as the same scope. So the shapes travel here and the sentences do not: this module declares the
 * capability a game's supervisor is written against, and `games/<game>/` declares the richer port its launcher hands over
 * (its bindings plus this query).
 * </p>
 * <p>
 * THE PORT IS READ-ONLY ON PURPOSE. Recovery cannot reissue an action, construct a request, or mint a cancel identity -
 * it can only ask the freshly authenticated binding what it already decided. A call site that could do more would be a
 * retry path, which is the one thing an unknown native side effect may never gain.
 * </p>
 */

/** The exact tuple recovery asks about: the original request and the original idempotency key, nothing new. */
export type ReceiptRecoveryQuery = Readonly<{
  requestId: string;
  idempotencyKey: string;
}>;

/**
 * The three fields recovery itself reads from a receipt.
 *
 * A game's port answers with its own full frame (parameterised below), because the receipt is admitted through the same
 * ledger a live one goes through and that ledger reads more of it than recovery does. This is the minimum the kernel may
 * rely on while doing so, and the fields it compares before admitting anything.
 */
export type RecoveredExecutionReceipt = Readonly<{
  requestId: string;
  actionId: string;
  state: string;
}>;

/**
 * Instance-bound port exposed only by a freshly authenticated binding. It is intentionally read-only: recovery cannot
 * reissue an action, construct a request, or mint a cancel identity.
 */
export type ReceiptRecoveryPort<Receipt extends RecoveredExecutionReceipt = RecoveredExecutionReceipt> = Readonly<{
  queryExecutionReceipt(query: ReceiptRecoveryQuery): Promise<Receipt>;
}>;

export type ReceiptRecoveryOutcome =
  | Readonly<{ requestId: string; result: "admitted"; state: string }>
  | Readonly<{ requestId: string; result: "recovery_required"; reasonCode: string }>;

/**
 * One bounded pass over the coordinator's uncertain tuples.
 *
 * There is no retry loop and no connection lifecycle here: a later real binding transition may call it again, and the
 * coordinator remains the only receipt-admission owner.
 */
export type ReceiptRecoverySupervisor<Receipt extends RecoveredExecutionReceipt = RecoveredExecutionReceipt> =
  Readonly<{
    recoverFromFreshBinding(port: ReceiptRecoveryPort<Receipt>): Promise<readonly ReceiptRecoveryOutcome[]>;
  }>;

/** What a game hands the kernel so a runtime can own exactly one supervised pass. */
/** @public */
export type ReceiptRecoverySupervisorFactory<Receipt extends RecoveredExecutionReceipt = RecoveredExecutionReceipt> = (
  coordinator: ActionExecutionCoordinator,
) => ReceiptRecoverySupervisor<Receipt>;
