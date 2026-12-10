import type { ActionExecutionCoordinator } from "../../action-execution-coordinator.internal.js";
import type {
  ReceiptRecoveryOutcome,
  ReceiptRecoveryPort,
  ReceiptRecoverySupervisor,
} from "../../receipt-recovery/exact-receipt-recovery.js";
import type { ExecutionReceipt } from "./bridge/protocol.js";

/**
 * The stable identity a Stardew receipt is bound to: the product, the continuity, the save and the world it was written
 * against - never a runtime owner, a generation or a session, which change while the world does not.
 *
 * It is declared HERE rather than imported from the composition that also attests it: the recovery port's exactness is
 * the game's own rule, and a game layer that imported the composition's type would be depending on the layer allowed to
 * assemble it (the physical seam rule, measured by `gates/product/check-host-game-physical-seam.mjs`).
 */
export type StardewReceiptBindingIdentity = Readonly<{
  product: "stardew";
  continuityId: string;
  integrationId: "stardew";
  saveId: string;
  worldId: string;
}>;

/**
 * The kernel's receipt-recovery outcome, re-exported where the Stardew launcher and binding already read it.
 */
export type { ReceiptRecoveryOutcome } from "../../receipt-recovery/exact-receipt-recovery.js";

/**
 * The port a freshly authenticated Stardew bridge exposes: the kernel's read-only query, bound to THIS world.
 *
 * The two identities are what makes it exact - the kernel only knows it may ask for a receipt, while this port refuses
 * to be pointed at a different continuity, save or world than the one the execution was written for.
 */
export type ExactReceiptRecoveryPort = ReceiptRecoveryPort<ExecutionReceipt> &
  Readonly<{
    /** Stable scope attested by the fresh authenticated binding. */
    scope: StardewReceiptBindingIdentity;
    /** Stable binding identity (never a runtime owner or generation). */
    bindingIdentity: StardewReceiptBindingIdentity;
  }>;

/**
 * Narrow capability guard for the composition boundary; it never widens GameConnection.
 *
 * It is the Stardew half of the question: the kernel says what a recovery capability IS, and this says whether the one a
 * launcher handed over is an exact, frozen, STABLE-STARDEW-IDENTITY-bound port rather than a structural copy that could
 * be pointed at another world.
 */
export function isExactReceiptRecoveryPort(value: unknown): value is ExactReceiptRecoveryPort {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.isFrozen(value) &&
    isExactStableStardewIdentity((value as Readonly<{ scope?: unknown }>).scope) &&
    isExactStableStardewIdentity((value as Readonly<{ bindingIdentity?: unknown }>).bindingIdentity) &&
    typeof (value as Readonly<{ queryExecutionReceipt?: unknown }>).queryExecutionReceipt === "function"
  );
}

/**
 * Replays each bounded uncertain tuple once after a product composition has
 * established a completely new, authenticated bridge binding. The coordinator
 * remains the only receipt-admission owner; this supervisor owns neither a
 * connection lifecycle nor action execution and intentionally performs no
 * retry loop. A later real binding transition may call it again.
 */
export class StardewExecutionRecoverySupervisor implements ReceiptRecoverySupervisor<ExecutionReceipt> {
  constructor(private readonly coordinator: ActionExecutionCoordinator) {}

  public async recoverFromFreshBinding(
    port: ExactReceiptRecoveryPort,
  ): Promise<readonly ReceiptRecoveryOutcome[]> {
    const outcomes: ReceiptRecoveryOutcome[] = [];
    for (const dispatch of this.coordinator.uncertainDispatches()) {
      try {
        if (!sameStableStardewIdentity(dispatch.scope, port.scope))
          throw new Error("bridge_rejected:receipt_scope_mismatch");
        if (!sameStableStardewIdentity(dispatch.bindingIdentity, port.bindingIdentity))
          throw new Error("bridge_rejected:receipt_binding_mismatch");
        const receipt = await port.queryExecutionReceipt({
          requestId: dispatch.requestId,
          idempotencyKey: dispatch.idempotencyKey,
        });
        if (!isRecord(receipt) || receipt.requestId !== dispatch.requestId || receipt.actionId !== dispatch.actionId) {
          const reasonCode =
            !isRecord(receipt) || receipt.requestId !== dispatch.requestId
              ? "receipt_request_mismatch"
              : "receipt_action_mismatch";
          await this.coordinator.markRecoveryRequired(dispatch);
          outcomes.push(Object.freeze({ requestId: dispatch.requestId, result: "recovery_required", reasonCode }));
          continue;
        }
        await this.coordinator.receiveReceipt(receipt);
        outcomes.push(Object.freeze({ requestId: dispatch.requestId, result: "admitted", state: receipt.state }));
      } catch (error) {
        const reasonCode = bridgeReasonCode(error);
        await this.coordinator.markRecoveryRequired(dispatch);
        outcomes.push(
          Object.freeze({
            requestId: dispatch.requestId,
            result: "recovery_required",
            reasonCode,
          }),
        );
      }
    }
    return Object.freeze(outcomes);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const STABLE_IDENTITY_KEYS = Object.freeze(["product", "continuityId", "integrationId", "saveId", "worldId"] as const);

function isExactStableStardewIdentity(value: unknown): value is StardewReceiptBindingIdentity {
  return isRecord(value) && Object.isFrozen(value) && sameStableStardewIdentity(value, value);
}

function sameStableStardewIdentity(left: unknown, right: unknown): boolean {
  if (!isRecord(left) || !isRecord(right)) return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  const expectedKeys = [...STABLE_IDENTITY_KEYS].sort();
  if (
    leftKeys.length !== expectedKeys.length ||
    rightKeys.length !== expectedKeys.length ||
    !leftKeys.every((key, index) => key === expectedKeys[index]) ||
    !rightKeys.every((key, index) => key === expectedKeys[index])
  )
    return false;
  return (
    left.product === "stardew" &&
    right.product === "stardew" &&
    left.integrationId === "stardew" &&
    right.integrationId === "stardew" &&
    typeof left.continuityId === "string" &&
    left.continuityId === right.continuityId &&
    typeof left.saveId === "string" &&
    left.saveId === right.saveId &&
    typeof left.worldId === "string" &&
    left.worldId === right.worldId
  );
}

function bridgeReasonCode(error: unknown): string {
  if (!(error instanceof Error)) return "recovery_query_failed";
  const prefix = "bridge_rejected:";
  return error.message.startsWith(prefix) ? error.message.slice(prefix.length) : "recovery_query_failed";
}
