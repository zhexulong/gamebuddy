import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  readWindowsOwnerDeathVerification,
  type WindowsOwnerDeathVerification,
} from "../composition/stardew/continuity-semantic-game-runtime-binding/continuity-semantic-game-runtime-binding.windows-owner-death.internal.js";
import {
  isProductionChatRuntimeDeadlineCancellation,
  type ProductionChatRuntimeDeadlineCancellationInput,
} from "./continuity-semantic-deadline-cancellation.internal.js";

/**
 * Production-only, fresh-only S4a substrate. It intentionally has no adoption or legacy imports.
 *
 * Raising this number is half a change: a store written by the previous version must still open, so the
 * bump needs a step in `PRODUCTION_CONTINUITY_STORE_SCHEMA_MIGRATIONS` beside it, applied by
 * `migrateProductionContinuityStoreSchema`. `productionStoreSchemaCoverage` is that gate - it reads this
 * constant and the migration table and fails naming the version nobody can come from
 * (design/adr/0011, the migration-policy section).
 */
export const PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION = 46;
export type ProductionPrincipal = Readonly<{ continuityId: string; companionId: string; playerId: string }>;
export type ProductionBootstrapInput = Readonly<{
  principal: ProductionPrincipal;
  bootstrapOperationId: string;
  authorityGeneration: number;
  authorityRootIdentity: string;
}>;
export type TavernExactContentReceipt = Readonly<{
  chatThreadId: string;
  companionId: string;
  continuityId: string;
  chatSurfaceSessionId: string;
  digest: string;
}>;
type SagaVector = Readonly<{ partitionRevision: number; fenceEpoch: number; selectionRevision: number }>;
type GameRevisionVector = Readonly<{
  partitionRevision: number;
  gameRevision: number;
  leaseRevision: number;
  fenceEpoch: number;
}>;
export type ProductionSagaReadback = Readonly<{
  phase: "claimed_empty" | "chat_registered" | "content_verified" | "selected";
  vector: SagaVector;
  chatThreadId: string | null;
  chatSurfaceSessionId: string | null;
  receipt: TavernExactContentReceipt | null;
}>;
type ProductionStoreMetadata = Readonly<{ storeId: string; schemaVersion: number }>;
/** Immutable admission facts supplied only by the provisioner after canonical bootstrap validation. */
type ProductionBootstrapContext = Readonly<{
  bootstrap: ProductionBootstrapInput;
  metadata: ProductionStoreMetadata;
}>;
type ProductionSagaInput = Readonly<{ holderBindingDigest: string; operationId: string; expected: SagaVector }>;
/** Fresh-only post-initial Chat command. The bound bootstrap principal is never caller input. */
type ProductionChatCommandInput = Readonly<{
  operationId: string;
  chatThreadId: string;
  chatSurfaceSessionId: string;
  expected: SagaVector;
}>;
/**
 * ADR 0009: a player's create/select is recorded as an expected selection -
 * intent, not a vector-advancing command. The next start's pre-mount phase
 * settles it with the ordinary `select_chat` bridge, so the runtime teardown
 * and successor comparisons keep comparing the values they compare today.
 */
export type ProductionChatSelectionIntent = Readonly<{
  kind: "create" | "select";
  chatThreadId: string;
  chatSurfaceSessionId: string;
}>;
/** One CAS-guarded write of the recorded expectation; it never advances the vector. */
export type ProductionChatSelectionIntentInput = Readonly<{
  intent: ProductionChatSelectionIntent;
  expected: SagaVector;
}>;
/** Clears a settled expectation under the same CAS. */
export type ProductionChatSelectionClearInput = Readonly<{ expected: SagaVector }>;
export type ProductionChatCatalog = Readonly<{
  vector: SagaVector;
  activeSelection: Readonly<{ chatThreadId: string; chatSurfaceSessionId: string; selectionRevision: number }> | null;
  /** The recorded expectation for the next mount, or null when none is pending. */
  expectedSelection: ProductionChatSelectionIntent | null;
  threads: readonly Readonly<{
    chatThreadId: string;
    chatSurfaceSessionId: string;
    contentState: "registered" | "verified";
  }>[];
}>;
export type ProductionChatCommandReadback = Readonly<{
  operationId: string;
  kind: "register_chat" | "verify_chat_content" | "select_chat";
  chatThreadId: string;
  chatSurfaceSessionId: string;
  vector: SagaVector;
  activeSelection: Readonly<{ chatThreadId: string; chatSurfaceSessionId: string; selectionRevision: number }> | null;
}>;
/** v38 Chat runtime request; production callers derive this only inside the Host construction zone. */
export type ProductionChatRuntimeOwner = Readonly<{
  ownerToken: string;
  runtimeInstanceId: string;
  ownerPid: number;
  ownerProcessStartIdentity: string;
}>;
export type ProductionChatRuntimeRequest = Readonly<{
  principal: ProductionPrincipal;
  operationId: string;
  requestId: string;
  chatThreadId: string;
  chatSurfaceSessionId: string;
  runtimeBindingDigest: string;
  owner: ProductionChatRuntimeOwner;
  deadlineAtMs: number;
  expected: SagaVector;
}>;
export type ProductionChatRuntimePermit = Readonly<
  ProductionChatRuntimeRequest & { payloadDigest: string; fenceToken: string; prepared: SagaVector }
>;
export type ProductionChatRuntimeReceipt = Readonly<{
  kind: "chat_runtime_bootstrapped";
  operationId: string;
  requestId: string;
  chatThreadId: string;
  chatSurfaceSessionId: string;
  runtimeBindingDigest: string;
  owner: ProductionChatRuntimeOwner;
  fenceToken: string;
  occurredAtMs: number;
}>;
export type ProductionChatRuntimeRecoveryReceipt = Readonly<{
  kind: "chat_runtime_recovery_completed";
  operationId: string;
  requestId: string;
  chatThreadId: string;
  chatSurfaceSessionId: string;
  runtimeBindingDigest: string;
  owner: ProductionChatRuntimeOwner;
  fenceToken: string;
  occurredAtMs: number;
}>;
export type ProductionChatRuntimeReadback = Readonly<{
  operationId: string;
  requestId: string;
  chatThreadId: string;
  chatSurfaceSessionId: string;
  status: "pending" | "terminal" | "recovery_required";
  runtimeState: "pending" | "active" | "recovery_required";
  vector: SagaVector;
  receipt: ProductionChatRuntimeReceipt | ProductionChatRuntimeRecoveryReceipt | null;
  recoveryReason: "effect_failed" | "receipt_invalid" | "deadline_expired" | "revision_conflict" | null;
}>;
export type ProductionChatRuntimePrepareOutcome = Readonly<{
  outcome: "effect_owned" | "completed" | "effect_pending" | "recovery_required";
  permit: ProductionChatRuntimePermit | null;
  readback: ProductionChatRuntimeReadback;
}>;
type ProductionChatRuntimeTerminalInput = Readonly<{
  principal: ProductionPrincipal;
  permit: ProductionChatRuntimePermit;
  receipt: ProductionChatRuntimeReceipt;
}>;
type ProductionChatRuntimeFailureInput = Readonly<{
  principal: ProductionPrincipal;
  permit: ProductionChatRuntimePermit;
  /** Existing coordinator path: effect failure is distinct from deadline cancellation. */
  reason: "effect_failed";
}>;
/** v40 teardown is a fresh-only append-only successor to one terminal bootstrap operation. */
export type ProductionChatRuntimeTeardownRequest = Readonly<{
  principal: ProductionPrincipal;
  operationId: string;
  requestId: string;
  bootstrapOperationId: string;
  chatThreadId: string;
  chatSurfaceSessionId: string;
  runtimeBindingDigest: string;
  owner: ProductionChatRuntimeOwner;
  deadlineAtMs: number;
  expected: SagaVector;
}>;
export type ProductionChatRuntimeTeardownPermit = Readonly<
  ProductionChatRuntimeTeardownRequest & { payloadDigest: string; fenceToken: string; prepared: SagaVector }
>;
export type ProductionChatRuntimeTeardownReceipt = Readonly<{
  kind: "chat_runtime_torn_down";
  operationId: string;
  requestId: string;
  bootstrapOperationId: string;
  chatThreadId: string;
  chatSurfaceSessionId: string;
  runtimeBindingDigest: string;
  owner: ProductionChatRuntimeOwner;
  fenceToken: string;
  occurredAtMs: number;
}>;
export type ProductionChatRuntimeTeardownRecoveryReceipt = Readonly<{
  kind: "chat_runtime_teardown_recovery_completed";
  operationId: string;
  requestId: string;
  bootstrapOperationId: string;
  chatThreadId: string;
  chatSurfaceSessionId: string;
  runtimeBindingDigest: string;
  owner: ProductionChatRuntimeOwner;
  fenceToken: string;
  occurredAtMs: number;
}>;
export type ProductionChatRuntimeTeardownReadback = Readonly<{
  operationId: string;
  requestId: string;
  bootstrapOperationId: string;
  chatThreadId: string;
  chatSurfaceSessionId: string;
  status: "pending" | "terminal" | "recovery_required";
  runtimeState: "pending" | "closed" | "recovery_required";
  vector: SagaVector;
  receipt: ProductionChatRuntimeTeardownReceipt | ProductionChatRuntimeTeardownRecoveryReceipt | null;
  recoveryReason: "effect_failed" | "receipt_invalid" | "deadline_expired" | "revision_conflict" | null;
}>;
type ProductionChatRuntimeTeardownPrepareOutcome = Readonly<{
  outcome: "effect_owned" | "completed" | "effect_pending" | "recovery_required";
  permit: ProductionChatRuntimeTeardownPermit | null;
  readback: ProductionChatRuntimeTeardownReadback;
}>;
type ProductionChatRuntimeTeardownTerminalInput = Readonly<{
  principal: ProductionPrincipal;
  permit: ProductionChatRuntimeTeardownPermit;
  receipt: ProductionChatRuntimeTeardownReceipt;
}>;
type ProductionChatRuntimeTeardownFailureInput = Readonly<{
  principal: ProductionPrincipal;
  permit: ProductionChatRuntimeTeardownPermit;
  reason: "effect_failed";
}>;
export type ProductionChatRuntimeTeardownRecoveryInput = Readonly<{
  principal: ProductionPrincipal;
  permit: ProductionChatRuntimeTeardownPermit;
  proof: ProductionChatRuntimeRecoveryProof;
  receipt: ProductionChatRuntimeTeardownRecoveryReceipt;
}>;
/** Branded internal operation for the sole authority that may cancel an expired permit. */
export type ProductionChatRuntimeRecoveryProof = Readonly<{ owner: ProductionChatRuntimeOwner; proof: "proven_dead" }>;
export type ProductionChatRuntimeRecoveryInput = Readonly<{
  principal: ProductionPrincipal;
  permit: ProductionChatRuntimePermit;
  proof: ProductionChatRuntimeRecoveryProof;
  receipt: ProductionChatRuntimeRecoveryReceipt;
}>;
/**
 * The one durable Chat runtime obligation a dead owner can leave behind, with the permit re-derived from
 * its own row: a caller cannot know an operation id it never minted in this process, and the row is the
 * only place the fence token and prepared vector still exist. Both halves of the runtime cycle carry the
 * same three statuses, so the target names which table it came from instead of guessing from the permit.
 */
export type ProductionChatRuntimeRecoveryTarget = Readonly<
  | {
      kind: "bootstrap";
      owner: ProductionChatRuntimeOwner;
      permit: ProductionChatRuntimePermit;
      readback: ProductionChatRuntimeReadback;
    }
  | {
      kind: "teardown";
      owner: ProductionChatRuntimeOwner;
      permit: ProductionChatRuntimeTeardownPermit;
      readback: ProductionChatRuntimeTeardownReadback;
    }
>;
const productionChatRuntimeRecoveryProofs = new WeakSet<object>();
export function productionChatOwnerProvenDead(owner: ProductionChatRuntimeOwner): ProductionChatRuntimeRecoveryProof {
  const proof = Object.freeze({ owner: Object.freeze({ ...owner }), proof: "proven_dead" as const });
  productionChatRuntimeRecoveryProofs.add(proof);
  return proof;
}
export type ProductionGameWorld = Readonly<{ integrationId: string; saveId: string; worldId: string }>;
export type ProductionGameOwner = Readonly<{
  ownerToken: string;
  runtimeInstanceId: string;
  ownerPid: number;
  ownerProcessStartIdentity: string;
}>;
export type ProductionGameRequest = Readonly<{
  principal: ProductionPrincipal;
  operationId: string;
  requestId: string;
  kind: "enter" | "close";
  gameSessionId: string;
  world: ProductionGameWorld;
  bindingDigest: string;
  owner: ProductionGameOwner;
  deadlineAtMs: number;
  expected: GameRevisionVector;
}>;
export type ProductionGamePermit = Readonly<
  ProductionGameRequest & { payloadDigest: string; fenceToken: string; prepared: GameRevisionVector }
>;
export type ProductionGameTerminalReceipt = Readonly<{
  kind: "runtime_bootstrapped" | "runtime_torn_down";
  operationId: string;
  requestId: string;
  gameSessionId: string;
  bindingDigest: string;
  world: ProductionGameWorld;
  owner: ProductionGameOwner;
  fenceToken: string;
  occurredAtMs: number;
}>;
type ProductionGameRecoveryReceipt = Readonly<{
  kind: "recovery_completed";
  operationId: string;
  requestId: string;
  gameSessionId: string;
  bindingDigest: string;
  world: ProductionGameWorld;
  owner: ProductionGameOwner;
  fenceToken: string;
  occurredAtMs: number;
}>;
export type ProductionGameReadback = Readonly<{
  operationId: string;
  requestId: string;
  status: "pending" | "terminal" | "recovery_required";
  gameSessionId: string;
  gameState: "pending" | "active" | "ended" | "recovery_required";
  leaseState: "owned" | "close_pending" | "recovery_required" | null;
  vector: GameRevisionVector;
  receipt: ProductionGameTerminalReceipt | ProductionGameRecoveryReceipt | null;
  recoveryReason: "effect_failed" | "receipt_invalid" | "deadline_expired" | "revision_conflict" | null;
}>;
type ProductionGamePrepareOutcome = Readonly<{
  outcome: "effect_owned" | "completed" | "effect_pending" | "recovery_required";
  permit: ProductionGamePermit | null;
  readback: ProductionGameReadback;
}>;
type ProductionGameTerminalInput = Readonly<{
  principal: ProductionPrincipal;
  permit: ProductionGamePermit;
  receipt: ProductionGameTerminalReceipt;
}>;
type ProductionGameFailureInput = Readonly<{
  principal: ProductionPrincipal;
  permit: ProductionGamePermit;
  reason: "effect_failed";
}>;
/** Opaque result from a fresh independent Windows OS owner query. */
type ProductionGameRecoveryProof = WindowsOwnerDeathVerification;
type ProductionGameRecoveryInput = Readonly<{
  /** Recovery is never an implicit close/failure fallback. */
  request: "recover_dead_owner";
  principal: ProductionPrincipal;
  permit: ProductionGamePermit;
  proof: ProductionGameRecoveryProof;
  receipt: ProductionGameRecoveryReceipt;
}>;
/** Internal recovery readback: owner tuple and permit originate from one durable row. */
export type ProductionGameRecoveryTarget = Readonly<{
  owner: ProductionGameOwner;
  permit: ProductionGamePermit;
  readback: ProductionGameReadback;
}>;
/** design/105 Slice 0: owner-free durable Game session metadata; activation is a separate owner-bound surface. */
export type ProductionGameSessionMetadata = Readonly<{
  gameSessionId: string;
  integrationId: string;
  continuityIdentityId: string | null;
  status: "pending" | "resumable" | "failed";
  revision: number;
}>;
/** Create is idempotent by the store-owned creation request identity; the store mints gameSessionId. */
export type ProductionGameSessionCreateInput = Readonly<{
  creationRequestId: string;
  integrationId: string;
  continuityIdentityId: string | null;
}>;
/** Atomic CAS transition; completion/failure requires the exact creation request and live session revision. */
export type ProductionGameSessionBindingInput = Readonly<{
  creationRequestId: string;
  gameSessionId: string;
  expectedRevision: number;
}>;
/** Owner-private relation between one durable session and its selected integration world. */
export type ProductionGameSessionWorldBinding = Readonly<{
  gameSessionId: string;
  integrationId: string;
  bindingRef: string;
  status: "registered" | "terminal";
  revision: number;
}>;
/**
 * Registration additionally writes the slot holder's own opaque handle.
 *
 * A slot that outlives its holder cannot be released by a caller that only knows
 * the slot: the per-command `operationId` a terminal settle demands exists only
 * in the registering process's memory (`SLOT WEDGE`), so a successor either
 * guesses (which the owner rejected) or holds a durable identity of the exact
 * holder it is about to replace. This field is that identity, minted by the one
 * place that already knows the attempt's own correlation (the registration
 * pointer and the attempt's owner record both carry it) and passed through here
 * verbatim: the store neither mints nor derives it, and deliberately rejects
 * anything that is not an opaque separator-free token, because a pid or a path
 * on a session record is what design/105:70 forbids.
 */
export type ProductionGameSessionWorldBindingInput = Readonly<{
  gameSessionId: string;
  integrationId: string;
  bindingRef: string;
  operationId: string;
  holderHandle: string;
}>;
export type ProductionGameSessionWorldBindingTerminalInput = Readonly<{
  gameSessionId: string;
  integrationId: string;
  expectedRevision: number;
  operationId: string;
}>;
/**
 * Slot-addressed holder readback. It exists because the successor's release
 * needs the holder's handle and nothing else: the binding readback deliberately
 * stays redacted (`ProductionGameSessionWorldBinding` carries no handle), and
 * the `operationId` a settle would otherwise demand is never exposed.
 */
export type ProductionGameSessionWorldBindingSlotHolder = Readonly<{
  gameSessionId: string;
  integrationId: string;
  bindingRef: string;
  status: "registered" | "terminal";
  revision: number;
  holderHandle: string;
}>;
/**
 * Closed set of machine-readable refusals of
 * `releaseGameSessionWorldBindingSlot`. Every one of them is a precondition that
 * failed, and none of them is a silent success: a repeated call after a
 * successful release is `holderTerminal` and not a no-op, because a no-op would
 * return success for a call that released nothing.
 */
export const productionGameSessionWorldBindingSlotRelease = Object.freeze({
  /** Nothing holds this slot: the caller is looking at a different world or integration. */
  slotMissing: "game_session_world_binding_slot_missing",
  /** The presented handle is not the handle written for this slot's holder. */
  handleMismatch: "game_session_world_binding_slot_handle_mismatch",
  /** The holder already settled; terminal is sticky, so there is nothing left to release. */
  holderTerminal: "game_session_world_binding_slot_holder_terminal",
  /**
   * The native lease check did not show the holder's lease free, so nothing here
   * establishes that the holder is gone.
   *
   * It deliberately does not say the holder is ALIVE, because that is not what
   * the check established: opening the holder's same-name mutex and finding it
   * already existing proves only that SOME process holds a handle under that
   * name. That handle may be another instance, or a recovery gate the Host
   * itself opened for the same name, and Windows exposes no mutex-owner query to
   * attribute it - so `alive` would be an overclaim the evidence does not
   * support, while "not proven gone" is exactly what the refusal establishes.
   */
  holderNotProvenGone: "game_session_world_binding_slot_holder_not_proven_gone",
  /**
   * No verdict, a forged verdict, a verdict correlated to another holder, or a
   * value that is not a usable native-lease verdict.
   */
  proofInvalid: "game_session_world_binding_slot_proof_invalid",
} as const);
export type ProductionGameSessionWorldBindingSlotReleaseRefusal =
  (typeof productionGameSessionWorldBindingSlotRelease)[keyof typeof productionGameSessionWorldBindingSlotRelease];
/**
 * The native lease check's answer, in exactly the two forms it can honestly
 * take.
 *
 * The two directions of one same-name Windows named-mutex probe are NOT
 * symmetric, and that asymmetry is why this closed set has two members and not
 * three. Creating the holder's mutex name and getting a NEW object is a genuine
 * cross-process proof that the holder is gone: a named mutex object dies with
 * its last handle, including when its owner crashes, so nothing holds that lease
 * any more. Getting `ERROR_ALREADY_EXISTS` instead proves only that some handle
 * exists under the name - possibly the Host's own recovery gate for that same
 * name, which no one can distinguish from the holder because Windows exposes no
 * mutex-owner query. There is therefore no honest "the holder is alive" member:
 * the held direction supports no more than "the lease was not shown to be
 * free", and the store refuses on it rather than inventing the stronger fact.
 */
export const productionGameSessionWorldBindingSlotLeaseVerdict = Object.freeze({
  /** The same-name object did not exist, so nothing holds the holder's lease. */
  holderGone: "holder_gone",
  /** The same-name object already existed, so the lease was not shown to be free. */
  leaseNotProvenFree: "lease_not_proven_free",
} as const);
export type ProductionGameSessionWorldBindingSlotLeaseVerdict =
  (typeof productionGameSessionWorldBindingSlotLeaseVerdict)[keyof typeof productionGameSessionWorldBindingSlotLeaseVerdict];
/**
 * Opaque native lease verdict. Like the Game recovery verdict, it is usable only
 * through its own reader: a look-alike object, a structured clone, a missing
 * verdict and a caller-asserted string are no verdict at all, and are refused
 * rather than being read as optimistically death-proving.
 */
export type ProductionGameSessionWorldBindingSlotLeaseVerdictToken = Readonly<{
  readonly __gameSessionWorldBindingSlotLeaseVerdict: unique symbol;
}>;
const productionGameSessionWorldBindingSlotLeaseVerdicts = new WeakMap<
  object,
  ProductionGameSessionWorldBindingSlotLeaseVerdict
>();
/**
 * Mints the opaque verdict for one same-name lease probe's own result. The
 * composition that runs the native probe calls this with what the probe
 * actually returned: the closed union admits the two real outcomes and nothing
 * weaker, so no caller can mint an optimistic verdict out of an answer the probe
 * never gave.
 *
 * The store only consumes the token; it neither runs the probe nor can verify
 * who did. That is the trust boundary the release documents and deliberately
 * does not close.
 */
export function mintGameSessionWorldBindingSlotLeaseVerdict(
  verdict: ProductionGameSessionWorldBindingSlotLeaseVerdict,
): ProductionGameSessionWorldBindingSlotLeaseVerdictToken {
  if (
    verdict !== productionGameSessionWorldBindingSlotLeaseVerdict.holderGone &&
    verdict !== productionGameSessionWorldBindingSlotLeaseVerdict.leaseNotProvenFree
  )
    throw new Error("invalid_game_session_world_binding_slot_lease_verdict");
  const token = Object.freeze(Object.create(null)) as ProductionGameSessionWorldBindingSlotLeaseVerdictToken;
  productionGameSessionWorldBindingSlotLeaseVerdicts.set(token, verdict);
  return token;
}
/** Private to this module: the only thing entitled to act on a verdict is the release path below. */
function readGameSessionWorldBindingSlotLeaseVerdict(
  value: unknown,
): ProductionGameSessionWorldBindingSlotLeaseVerdict {
  if (typeof value !== "object" || value === null || !Object.isFrozen(value))
    throw new Error("invalid_game_session_world_binding_slot_lease_verdict");
  const verdict = productionGameSessionWorldBindingSlotLeaseVerdicts.get(value);
  if (!verdict) throw new Error("invalid_game_session_world_binding_slot_lease_verdict");
  return verdict;
}
/**
 * A slot-release proof: the native lease verdict AND the holder the verdict was
 * obtained for.
 *
 * The correlation is not decoration. The verdict carries neither a holder nor a
 * lease name - it is the bare state of one same-name probe - so a bare verdict
 * only says "some lease is gone" and would release any handle-matched slot.
 * Carrying the holder here makes a verdict usable only for the holder it was
 * obtained about: the release requires this to equal the row's own
 * `holderHandle`, so a verdict obtained for one attempt is refused against
 * another attempt's slot - the cross-attempt substitution that was the
 * concretely exploitable shape.
 *
 * The trust boundary is exactly the one the existing settle-proof path already
 * has, and is deliberately not claimed to be stronger: the store checks the
 * proof's shape, its correlation and its verdict, but it CANNOT independently
 * verify that the probe ran against this attempt's lease, nor that this
 * correlation was attached by the composition that ran it. It is not a
 * cryptographic or independently authenticated proof; it is a chain-of-custody
 * obligation on the in-process composition, enforced the same way `recoverGame`
 * trusts its caller to present the verdict it obtained for the exact owner tuple
 * of the attempt.
 */
export type ProductionGameSessionWorldBindingSlotReleaseProof = Readonly<{
  /** The opaque native-lease verdict; one of the two outcomes above and nothing else. */
  verdict: ProductionGameSessionWorldBindingSlotLeaseVerdictToken;
  /** The holder `verdict` was obtained about; must equal the row's own handle. */
  holderHandle: string;
}>;
/**
 * Slot release ingress: the slot (`integrationId` + `bindingRef`), the holder's
 * own handle, and the correlated native lease verdict - never a caller-asserted
 * verdict, which any caller could forge into a release it is not entitled to.
 */
export type ProductionGameSessionWorldBindingSlotReleaseInput = Readonly<{
  integrationId: string;
  bindingRef: string;
  holderHandle: string;
  proof: ProductionGameSessionWorldBindingSlotReleaseProof;
}>;

export type ProductionSagaStore = Readonly<{
  claim(input: ProductionSagaInput): ProductionSagaReadback;
  register(input: ProductionSagaInput): ProductionSagaReadback;
  verify(input: ProductionSagaInput, receipt: TavernExactContentReceipt): ProductionSagaReadback;
  select(input: ProductionSagaInput): ProductionSagaReadback;
  /** Catalog and mutations are fresh-only v37 commands, isolated from Tavern content effects. */
  readChatCatalog(): ProductionChatCatalog;
  registerChat(input: ProductionChatCommandInput): ProductionChatCommandReadback;
  verifyChatContent(
    input: ProductionChatCommandInput,
    receipt: TavernExactContentReceipt,
  ): ProductionChatCommandReadback;
  selectChat(input: ProductionChatCommandInput): ProductionChatCommandReadback;
  /**
   * ADR 0009 intent. Recording never advances the runtime vector: the committed
   * expectation is settled by the next start's single `select_chat` bridge, so
   * a mounted runtime's teardown and successor comparisons stay unchanged.
   */
  recordChatSelectionIntent(input: ProductionChatSelectionIntentInput): ProductionChatCatalog;
  /** Clears an expectation the settlement already satisfied. */
  clearChatSelectionIntent(input: ProductionChatSelectionClearInput): ProductionChatCatalog;
  /** Short SQLite prepare only; runtime materialization must execute outside the mutex. */
  prepareChatRuntime(input: ProductionChatRuntimeRequest): ProductionChatRuntimePrepareOutcome;
  commitChatRuntime(input: ProductionChatRuntimeTerminalInput): ProductionChatRuntimeReadback;
  /** v40 append-only teardown protocol; runtime effects remain outside this store transaction. */
  prepareChatRuntimeTeardown(input: ProductionChatRuntimeTeardownRequest): ProductionChatRuntimeTeardownPrepareOutcome;
  commitChatRuntimeTeardown(input: ProductionChatRuntimeTeardownTerminalInput): ProductionChatRuntimeTeardownReadback;
  failChatRuntimeTeardown(input: ProductionChatRuntimeTeardownFailureInput): ProductionChatRuntimeTeardownReadback;
  recoverChatRuntimeTeardown(input: ProductionChatRuntimeTeardownRecoveryInput): ProductionChatRuntimeTeardownReadback;
  failChatRuntime(
    input: ProductionChatRuntimeFailureInput | ProductionChatRuntimeDeadlineCancellationInput,
  ): ProductionChatRuntimeReadback;
  recoverChatRuntime(input: ProductionChatRuntimeRecoveryInput): ProductionChatRuntimeReadback;
  /**
   * Reads the one durable Chat runtime obligation this continuity root carries right now - the intent a
   * dead owner left `pending` or `recovery_required` - across both halves of the runtime cycle. The
   * operation id is the intent row's own identity, so only the store can name what owes the recovery.
   */
  readPendingChatRuntimeRecoveryTarget(): ProductionChatRuntimeRecoveryTarget | null;
  resume(holderBindingDigest: string): ProductionSagaReadback | null;
  /** Durable fail-closed state for an abandoned Windows root mutex. */
  quarantineAfterAbandonedMutex(): void;
  readQuarantine(): Readonly<{ quarantined: boolean; reason: string | null }>;
  prepareGame(input: ProductionGameRequest): ProductionGamePrepareOutcome;
  commitGameTerminal(input: ProductionGameTerminalInput): ProductionGameReadback;
  failGame(input: ProductionGameFailureInput): ProductionGameReadback;
  recoverGame(input: ProductionGameRecoveryInput): ProductionGameReadback;
  /** Reads one exact durable dead-owner recovery target; only recovery-required or close-pending close intents qualify. */
  readGameRecoveryTarget(
    input: Readonly<{ principal: ProductionPrincipal; operationId: string }>,
  ): ProductionGameRecoveryTarget | null;
  /**
   * Reads the one durable Game recovery obligation this continuity root carries right now. The
   * operation id is the intent row's own identity, so only the store can name the operation that owes
   * the recovery: a caller cannot derive it, and a caller-minted one names no operation at all.
   */
  readPendingGameRecoveryTarget(): ProductionGameRecoveryTarget | null;
  /** Current independent Game admission; it never consults Chat selection or lifecycle. */
  readGameAdmission(): Readonly<{ vector: GameRevisionVector; activeGameSessionId: string | null }>;
  readGameOperation(
    input: Readonly<{ principal: ProductionPrincipal; operationId: string }>,
  ): ProductionGameReadback | null;
  /** design/105 Slice 0: owner-free durable Game session metadata, independent of activations above. */
  createGameSessionMetadata(input: ProductionGameSessionCreateInput): ProductionGameSessionMetadata;
  completeGameSessionBinding(input: ProductionGameSessionBindingInput): ProductionGameSessionMetadata;
  failGameSessionCreation(input: ProductionGameSessionBindingInput): ProductionGameSessionMetadata;
  readGameSessionMetadata(input: Readonly<{ gameSessionId: string }>): ProductionGameSessionMetadata | null;
  listResumableGameSessions(): readonly ProductionGameSessionMetadata[];
  registerGameSessionWorldBinding(input: ProductionGameSessionWorldBindingInput): ProductionGameSessionWorldBinding;
  readGameSessionWorldBinding(
    input: Readonly<{ gameSessionId: string; integrationId: string }>,
  ): ProductionGameSessionWorldBinding | null;
  markGameSessionWorldBindingTerminal(
    input: ProductionGameSessionWorldBindingTerminalInput,
  ): ProductionGameSessionWorldBinding;
}>;
/**
 * The world-slot release surface is declared next to `ProductionSagaStore`
 * instead of inside it on purpose: the store's existing consumers publish an
 * explicit projection of that interface (the provisioning wrapper and the Game
 * authority forward every member by hand), so widening `ProductionSagaStore`
 * would force those projections to grow in this change. The next wave projects
 * these two members through the same wrapper; nothing about the release itself
 * depends on where it is declared.
 */
export type ProductionGameSessionWorldBindingSlotAuthority = Readonly<{
  /** Reads the current holder of one world slot, including the handle its release demands. */
  readGameSessionWorldBindingSlotHolder(
    input: Readonly<{ integrationId: string; bindingRef: string }>,
  ): ProductionGameSessionWorldBindingSlotHolder | null;
  /** Releases a slot whose holder's native lease is proven gone, landing it on the canonical terminal shape. */
  releaseGameSessionWorldBindingSlot(
    input: ProductionGameSessionWorldBindingSlotReleaseInput,
  ): ProductionGameSessionWorldBinding;
}>;
export type ProductionContinuityStore = Readonly<{
  bootstrapFresh(input: ProductionBootstrapInput): ProductionStoreMetadata;
  validateBootstrap(input: ProductionBootstrapInput): ProductionStoreMetadata;
  /** Binds exactly once; all returned saga methods revalidate this immutable tuple in their transaction. */
  bindBootstrapContext(
    context: ProductionBootstrapContext,
  ): ProductionSagaStore & ProductionGameSessionWorldBindingSlotAuthority;
  configuration(): Readonly<{ journalMode: string; synchronous: number; busyTimeoutMs: number }>;
  close(): void;
}>;

const DB = "gamebuddy-continuity-v1.sqlite";
/**
 * How long a write may wait for another writer's lock before failing.
 *
 * A commit's write-lock occupancy grows with the store's history, because every command
 * transaction re-validates whole materialization. MEASURED with this store's own write path on
 * this machine, seeding rows with SQL so the reading is about the write path rather than about
 * how long the fixture takes to build:
 *
 *   rows      0: p50   4.7ms  max   7.6ms
 *   rows  5 000: p50  19.1ms  max  27.5ms
 *   rows 10 000: p50  31.7ms  max  38.1ms
 *   rows 20 000: p50  62.0ms  max  80.6ms
 *   rows 40 000: p50 189.6ms  max 241.2ms
 *   rows 80 000: p50 400.4ms  max 472.8ms
 *
 * At 80 000 rows a legitimate commit already outlasts the 250 ms this store used to allow, so
 * that budget did not bound a slow wait - it failed a normal one. A budget shorter than the
 * longest legitimate commit is a race by construction, not a tuning choice.
 *
 * Why the number is 5 s, and why it is not the journal mode. `journal_mode` is NOT what makes a commit
 * slow and changing it did not narrow this: the same file at the same row counts, measured with WAL
 * instead, commits in 72.4 ms (20 000 rows) and 268.8 ms (80 000) against DELETE's 56.4 ms and
 * 291.7 ms - indistinguishable, because the lock is held by the re-validation the store runs inside
 * every transaction, not by an fsync. Only the journal machinery itself differs, and it is negligible
 * beside that: a bare no-op commit is p50 0.16 ms under DELETE+FULL, 0.07 ms under WAL+FULL. So the
 * journal mode was moved to WAL for the READER's lock model (see the open path), `synchronous=FULL`
 * stays exactly as it is because it is the authority's durability and costs a fraction of a
 * millisecond, and this budget is the lever for commit latency.
 *
 * 5 s clears the largest commit measured at any size above by more than 10x, and is the budget the
 * sibling `chat-thread-store` already runs in this product. It is a contention budget, not a
 * latency target: each operation carries its own `deadlineAtMs` admission check, so a caller that
 * genuinely should give up still does, on its own deadline rather than on this one.
 */
export const PRODUCTION_CONTINUITY_BUSY_TIMEOUT_MS = 5000;

const tableNames = [
  "production_active_selection",
  "production_bootstrap",
  "production_chat_runtime_intent",
  "production_chat_runtime_teardown_intent",
  "production_continuity_command",
  "production_continuity_event",
  "production_continuity_thread",
  "production_game_intent",
  "production_game_lease",
  "production_game_session",
  "production_game_session_metadata",
  "production_game_session_world_binding",
  "production_initial_chat_saga",
  "production_partition",
  "production_quarantine",
  "production_saga_operation",
  "production_saga_receipt",
  "production_store_meta",
  "production_surface_session",
] as const;
const indexNames = [
  "production_event_partition_index",
  "production_game_intent_partition_index",
  "production_saga_operation_step_index",
  "production_surface_partition_index",
  "production_thread_partition_index",
  "production_chat_runtime_teardown_predecessor_index",
] as const;
const schema = `
 CREATE TABLE production_store_meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1), store_id TEXT NOT NULL UNIQUE, schema_version INTEGER NOT NULL CHECK(schema_version=46));
CREATE TABLE production_bootstrap (singleton INTEGER PRIMARY KEY CHECK(singleton=1), store_id TEXT NOT NULL REFERENCES production_store_meta(store_id), bootstrap_operation_id TEXT NOT NULL UNIQUE, continuity_id TEXT NOT NULL, companion_id TEXT NOT NULL, player_id TEXT NOT NULL, authority_generation INTEGER NOT NULL CHECK(authority_generation>=1), authority_root_identity TEXT NOT NULL);
CREATE TABLE production_partition (singleton INTEGER PRIMARY KEY CHECK(singleton=1), continuity_id TEXT NOT NULL UNIQUE, companion_id TEXT NOT NULL, player_id TEXT NOT NULL, partition_revision INTEGER NOT NULL CHECK(partition_revision>=1), fence_epoch INTEGER NOT NULL CHECK(fence_epoch>=1), selection_revision INTEGER NOT NULL CHECK(selection_revision>=0), game_partition_revision INTEGER NOT NULL CHECK(game_partition_revision>=1), game_fence_epoch INTEGER NOT NULL CHECK(game_fence_epoch>=1));
CREATE TABLE production_surface_session (session_id TEXT PRIMARY KEY, continuity_id TEXT NOT NULL REFERENCES production_partition(continuity_id), surface TEXT NOT NULL CHECK(surface IN ('chat','game')), state TEXT NOT NULL CHECK(state IN ('suspended','active','ended','pending','recovery_required')), created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0), updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms>=0));
CREATE TABLE production_continuity_thread (chat_surface_session_id TEXT PRIMARY KEY REFERENCES production_surface_session(session_id), continuity_id TEXT NOT NULL REFERENCES production_partition(continuity_id), chat_thread_id TEXT NOT NULL, companion_id TEXT NOT NULL, content_receipt_json TEXT, content_receipt_digest TEXT, UNIQUE(continuity_id,chat_thread_id), CHECK((content_receipt_json IS NULL AND content_receipt_digest IS NULL) OR (content_receipt_json IS NOT NULL AND content_receipt_digest IS NOT NULL)));
CREATE TABLE production_chat_runtime_intent (continuity_id TEXT NOT NULL REFERENCES production_partition(continuity_id), operation_id TEXT NOT NULL, request_id TEXT NOT NULL, chat_surface_session_id TEXT NOT NULL REFERENCES production_continuity_thread(chat_surface_session_id), chat_thread_id TEXT NOT NULL, payload_digest TEXT NOT NULL, request_json TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','terminal','recovery_required')), runtime_binding_digest TEXT NOT NULL, owner_json TEXT NOT NULL, fence_token TEXT NOT NULL, deadline_at_ms INTEGER NOT NULL CHECK(deadline_at_ms>=0), prepared_at_ms INTEGER NOT NULL CHECK(prepared_at_ms>=0), prepared_vector_json TEXT NOT NULL, committed_vector_json TEXT, receipt_json TEXT, receipt_digest TEXT, recovery_reason TEXT CHECK(recovery_reason IN ('effect_failed','receipt_invalid','deadline_expired','revision_conflict')), PRIMARY KEY(continuity_id,operation_id), UNIQUE(continuity_id,request_id));
CREATE TABLE production_chat_runtime_teardown_intent (continuity_id TEXT NOT NULL REFERENCES production_partition(continuity_id), operation_id TEXT NOT NULL, request_id TEXT NOT NULL, bootstrap_operation_id TEXT NOT NULL, chat_surface_session_id TEXT NOT NULL REFERENCES production_continuity_thread(chat_surface_session_id), chat_thread_id TEXT NOT NULL, payload_digest TEXT NOT NULL, request_json TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','terminal','recovery_required')), runtime_binding_digest TEXT NOT NULL, owner_json TEXT NOT NULL, fence_token TEXT NOT NULL, deadline_at_ms INTEGER NOT NULL CHECK(deadline_at_ms>=0), prepared_at_ms INTEGER NOT NULL CHECK(prepared_at_ms>=0), prepared_vector_json TEXT NOT NULL, committed_vector_json TEXT, receipt_json TEXT, receipt_digest TEXT, recovery_reason TEXT CHECK(recovery_reason IN ('effect_failed','receipt_invalid','deadline_expired','revision_conflict')), PRIMARY KEY(continuity_id,operation_id), UNIQUE(continuity_id,request_id));
CREATE TABLE production_continuity_event (event_id TEXT PRIMARY KEY, continuity_id TEXT NOT NULL REFERENCES production_partition(continuity_id), session_id TEXT NOT NULL REFERENCES production_surface_session(session_id), type TEXT NOT NULL CHECK(type='chat_registered'), surface TEXT NOT NULL CHECK(surface='chat'), occurred_at_ms INTEGER NOT NULL CHECK(occurred_at_ms>=0));
 CREATE TABLE production_active_selection (singleton INTEGER PRIMARY KEY CHECK(singleton=1), chat_surface_session_id TEXT NOT NULL REFERENCES production_continuity_thread(chat_surface_session_id), chat_thread_id TEXT NOT NULL, selection_revision INTEGER NOT NULL CHECK(selection_revision>=1), expected_selection_json TEXT);
CREATE TABLE production_game_session (session_id TEXT PRIMARY KEY REFERENCES production_surface_session(session_id), continuity_id TEXT NOT NULL REFERENCES production_partition(continuity_id), state TEXT NOT NULL CHECK(state IN ('pending','active','ended','recovery_required')));
CREATE TABLE production_game_session_metadata (game_session_id TEXT PRIMARY KEY, creation_request_id TEXT NOT NULL UNIQUE, integration_id TEXT NOT NULL, continuity_identity_id TEXT REFERENCES production_partition(continuity_id), status TEXT NOT NULL CHECK(status IN ('pending','resumable','failed')), revision INTEGER NOT NULL CHECK(revision>=1), CHECK((status='pending' AND revision=1) OR (status='resumable' AND revision=2) OR (status='failed' AND revision IN (2,3))));
 CREATE TABLE production_game_session_world_binding (game_session_id TEXT PRIMARY KEY REFERENCES production_game_session_metadata(game_session_id), integration_id TEXT NOT NULL, binding_ref TEXT NOT NULL, operation_id TEXT NOT NULL UNIQUE, holder_handle TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('registered','terminal')), revision INTEGER NOT NULL CHECK(revision>=1), CHECK((status='registered' AND revision=1) OR (status='terminal' AND revision=2)));
CREATE TABLE production_game_lease (continuity_id TEXT PRIMARY KEY REFERENCES production_partition(continuity_id), session_id TEXT NOT NULL REFERENCES production_game_session(session_id), binding_digest TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('owned','close_pending','recovery_required')), lease_revision INTEGER NOT NULL CHECK(lease_revision>=1), world_json TEXT NOT NULL DEFAULT '{}', owner_json TEXT NOT NULL DEFAULT '{}', fence_token TEXT NOT NULL DEFAULT '', deadline_at_ms INTEGER NOT NULL DEFAULT 0 CHECK(deadline_at_ms>=0));
CREATE TABLE production_game_intent (continuity_id TEXT NOT NULL REFERENCES production_partition(continuity_id), operation_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES production_game_session(session_id), payload_digest TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','terminal','aborted','recovery_required')), request_id TEXT NOT NULL DEFAULT '', request_json TEXT NOT NULL DEFAULT '{}', world_json TEXT NOT NULL DEFAULT '{}', owner_json TEXT NOT NULL DEFAULT '{}', fence_token TEXT NOT NULL DEFAULT '', deadline_at_ms INTEGER NOT NULL DEFAULT 0 CHECK(deadline_at_ms>=0), prepared_vector_json TEXT NOT NULL DEFAULT '{}', committed_vector_json TEXT, receipt_json TEXT, receipt_digest TEXT, recovery_reason TEXT CHECK(recovery_reason IN ('effect_failed','receipt_invalid','deadline_expired','revision_conflict')), PRIMARY KEY(continuity_id,operation_id));
CREATE TABLE production_continuity_command (continuity_id TEXT NOT NULL REFERENCES production_partition(continuity_id), operation_id TEXT NOT NULL, command_kind TEXT NOT NULL CHECK(command_kind IN ('register_chat','verify_chat_content','select_chat')), payload_json TEXT NOT NULL, payload_digest TEXT NOT NULL, response_json TEXT NOT NULL, response_digest TEXT NOT NULL, committed_vector_json TEXT NOT NULL, PRIMARY KEY(continuity_id,operation_id));
CREATE TABLE production_quarantine (quarantine_id TEXT PRIMARY KEY, continuity_id TEXT NOT NULL REFERENCES production_partition(continuity_id), reason TEXT NOT NULL);
CREATE TABLE production_initial_chat_saga (singleton INTEGER PRIMARY KEY CHECK(singleton=1), holder_binding_digest TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('claimed_empty','chat_registered','content_verified','selected')), chat_thread_id TEXT, chat_surface_session_id TEXT REFERENCES production_surface_session(session_id), receipt_json TEXT, receipt_digest TEXT, CHECK((phase='claimed_empty' AND chat_thread_id IS NULL AND chat_surface_session_id IS NULL AND receipt_json IS NULL AND receipt_digest IS NULL) OR (phase='chat_registered' AND chat_thread_id IS NOT NULL AND chat_surface_session_id IS NOT NULL AND receipt_json IS NULL AND receipt_digest IS NULL) OR (phase='content_verified' AND chat_thread_id IS NOT NULL AND chat_surface_session_id IS NOT NULL AND receipt_json IS NOT NULL AND receipt_digest IS NOT NULL) OR (phase='selected' AND chat_thread_id IS NOT NULL AND chat_surface_session_id IS NOT NULL AND receipt_json IS NOT NULL AND receipt_digest IS NOT NULL)));
CREATE TABLE production_saga_operation (operation_id TEXT PRIMARY KEY, step TEXT NOT NULL CHECK(step IN ('claim_empty','register_exact','verify_exact_content','select_open')), holder_binding_digest TEXT NOT NULL, request_json TEXT NOT NULL, request_digest TEXT NOT NULL, response_json TEXT NOT NULL, response_digest TEXT NOT NULL, committed_vector_json TEXT NOT NULL);
CREATE TABLE production_saga_receipt (operation_id TEXT PRIMARY KEY REFERENCES production_saga_operation(operation_id), step TEXT NOT NULL CHECK(step IN ('claim_empty','register_exact','verify_exact_content','select_open')), request_json TEXT NOT NULL, request_digest TEXT NOT NULL, response_json TEXT NOT NULL, response_digest TEXT NOT NULL, committed_vector_json TEXT NOT NULL);
CREATE INDEX production_event_partition_index ON production_continuity_event(continuity_id,event_id);
CREATE INDEX production_game_intent_partition_index ON production_game_intent(continuity_id,operation_id);
CREATE INDEX production_saga_operation_step_index ON production_saga_operation(step,operation_id);
CREATE INDEX production_surface_partition_index ON production_surface_session(continuity_id,session_id);
CREATE INDEX production_thread_partition_index ON production_continuity_thread(continuity_id,chat_thread_id);
CREATE UNIQUE INDEX production_chat_runtime_teardown_predecessor_index ON production_chat_runtime_teardown_intent(continuity_id,bootstrap_operation_id);`;

const canonical = (value: unknown): string => JSON.stringify(order(value));
const order = (value: any): any =>
  Array.isArray(value)
    ? value.map(order)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, order(value[key])]),
        )
      : value;
const digest = (value: unknown): string => createHash("sha256").update(canonical(value), "utf8").digest("hex");
const safeId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
/**
 * The two opaque refs a world binding row may carry: the slot reference and the
 * holder handle. The charset admits no separator and no whitespace, so neither
 * can ever be a path, a mutex namespace or a process identity - the property
 * design/105:70 asks for is enforced by shape, not by convention.
 */
const validOpaqueWorldBindingRef = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(v);
const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const validFenceToken = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(v);
function exactDataObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Reflect.ownKeys(value).length !== keys.length
  )
    return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return keys.every((key) => {
    const descriptor = descriptors[key];
    return (
      !!descriptor &&
      descriptor.enumerable === true &&
      descriptor.writable === true &&
      descriptor.configurable === true &&
      "value" in descriptor
    );
  });
}
/** Exact plain data shape for values that may be Host-frozen (for example permits). */
function exactPlainDataObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Reflect.ownKeys(value).length !== keys.length
  )
    return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return keys.every((key) => {
    const descriptor = descriptors[key];
    return !!descriptor && descriptor.enumerable === true && "value" in descriptor;
  });
}
/** Host lifecycle receipts are immutable canonical data, unlike writable request inputs. */
function exactFrozenPlainDataObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return Object.isFrozen(value) && exactPlainDataObject(value, keys);
}
const vectorKeys = ["partitionRevision", "fenceEpoch", "selectionRevision"] as const;
/** Reads only property descriptors so untrusted vector accessors never execute at ingress. */
const validVector = (v: unknown): v is SagaVector => validVectorRecord(v, true);
/** A Host-minted frozen permit preserves exact vector values but is not caller ingress. */
const validStoredVector = (v: unknown): v is SagaVector => validVectorRecord(v, false);
function validVectorRecord(v: unknown, requireWritable: boolean): v is SagaVector {
  if (!v || typeof v !== "object" || Object.getPrototypeOf(v) !== Object.prototype) return false;
  if (Reflect.ownKeys(v).length !== vectorKeys.length) return false;
  const descriptors = Object.getOwnPropertyDescriptors(v);
  for (const key of vectorKeys) {
    const descriptor = descriptors[key];
    if (
      !descriptor ||
      !descriptor.enumerable ||
      (requireWritable && descriptor.writable !== true) ||
      !("value" in descriptor) ||
      !Number.isSafeInteger(descriptor.value)
    )
      return false;
  }
  return (
    (descriptors.partitionRevision!.value as number) >= 1 &&
    (descriptors.fenceEpoch!.value as number) >= 1 &&
    (descriptors.selectionRevision!.value as number) >= 0
  );
}
const validPrincipal = (p: unknown): p is ProductionPrincipal =>
  !!p &&
  typeof p === "object" &&
  safeId((p as ProductionPrincipal).continuityId) &&
  safeId((p as ProductionPrincipal).companionId) &&
  safeId((p as ProductionPrincipal).playerId);

export function openProductionContinuityStore(
  options: Readonly<{
    runtimeRoot: string /** Deterministic clock seam for direct store tests. */;
    nowMs?: () => number;
  }>,
): ProductionContinuityStore {
  if (!options || typeof options.runtimeRoot !== "string" || !options.runtimeRoot)
    throw new Error("invalid_runtime_root");
  if (options.nowMs !== undefined && typeof options.nowMs !== "function") throw new Error("invalid_clock");
  const nowMs = options.nowMs ?? Date.now;
  const path = join(options.runtimeRoot, DB);
  const existed = existsSync(path);
  const db = new DatabaseSync(path);
  let closed = false;
  try {
    db.exec("PRAGMA foreign_keys=ON");
    // The budget has to be in force before ANY statement that can contend, and that includes the
    // ones that configure the journal. Configuring the journal can take the write lock: converting a
    // file that is still in DELETE does, and measured against a writer held by another process it
    // failed at 30.9 ms with the budget still at its default, and waited 1 525 ms and succeeded once
    // the budget was set first. Setting the budget after `admit` (where it used to be) covered none
    // of these statements, and setting it in the same `exec` as `journal_mode` was no better -
    // statements in one `exec` still run in order, so journal_mode went first. It is its own statement
    // for that reason.
    db.exec(`PRAGMA busy_timeout=${PRODUCTION_CONTINUITY_BUSY_TIMEOUT_MS}`);
    // WAL, not DELETE, and `synchronous=FULL` untouched. The rollback journal's lock model is what made
    // a reader wait: under DELETE a read takes SHARED for its own duration and SHARED is exactly what a
    // writer's EXCLUSIVE excludes, so every read behind a writer's transaction waited out the write
    // budget and then failed. MEASURED 2026-11-01 against another PROCESS holding `BEGIN EXCLUSIVE` plus
    // one uncommitted page change, at this store's 5 000ms budget:
    //
    //   DELETE  reader  7 271.3ms  database is locked      writer  1 534.2ms  waited out the reader's hold
    //   WAL     reader      1.4ms  answered, pre-writer     writer      3.1ms  committed
    //
    // That is the shape a live run produced as a 10 s `/state` wait ending in a 409. What WAL does NOT
    // change is durability: `synchronous=FULL` below is the fsync policy and it stays, so a commit is on
    // disk before it returns. Converting a file that is still in DELETE takes the write lock itself
    // (measured 7 124ms behind a held writer, bounded by the budget above) - that is a one-time upgrade
    // on the first open of an existing authority, not the steady state.
    db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
    admit(db, existed);
  } catch (error) {
    db.close();
    throw error;
  }
  const requireOpen = () => {
    if (closed) throw new Error("production_continuity_store_closed");
  };
  let bound: ProductionBootstrapContext | null = null;
  return Object.freeze({
    bootstrapFresh(input) {
      requireOpen();
      validateBootstrapInput(input);
      return transaction(db, () => {
        if (db.prepare("SELECT 1 FROM production_bootstrap").get()) return validateBootstrap(db, input);
        const meta = metadata(db)!;
        db.prepare("INSERT INTO production_bootstrap VALUES(1,?,?,?,?,?,?,?)").run(
          meta.storeId,
          input.bootstrapOperationId,
          input.principal.continuityId,
          input.principal.companionId,
          input.principal.playerId,
          input.authorityGeneration,
          input.authorityRootIdentity,
        );
        db.prepare("INSERT INTO production_partition VALUES(1,?,?,?,1,1,0,1,1)").run(
          input.principal.continuityId,
          input.principal.companionId,
          input.principal.playerId,
        );
        return validateBootstrap(db, input);
      });
    },
    validateBootstrap(input) {
      requireOpen();
      validateBootstrapInput(input);
      return readTransaction(db, () => validateBootstrap(db, input));
    },
    bindBootstrapContext(context) {
      requireOpen();
      if (bound) throw new Error("production_bootstrap_context_already_bound");
      const immutable = freezeBootstrapContext(context);
      readTransaction(db, () => validateExpectedBootstrap(db, immutable));
      bound = immutable;
      return Object.freeze({
        claim(input) {
          requireOpen();
          return step(db, immutable, "claim_empty", input);
        },
        register(input) {
          requireOpen();
          return step(db, immutable, "register_exact", input);
        },
        verify(input, receipt) {
          requireOpen();
          return step(db, immutable, "verify_exact_content", input, receipt);
        },
        select(input) {
          requireOpen();
          return step(db, immutable, "select_open", input);
        },
        readChatCatalog() {
          requireOpen();
          return readChatCatalog(db, immutable);
        },
        registerChat(input) {
          requireOpen();
          return runChatCommand(db, immutable, input, "register_chat");
        },
        verifyChatContent(input, receipt) {
          requireOpen();
          return runChatCommand(db, immutable, input, "verify_chat_content", receipt);
        },
        selectChat(input) {
          requireOpen();
          return runChatCommand(db, immutable, input, "select_chat");
        },
        recordChatSelectionIntent(input) {
          requireOpen();
          return recordChatSelectionIntent(db, immutable, input);
        },
        clearChatSelectionIntent(input) {
          requireOpen();
          return clearChatSelectionIntent(db, immutable, input);
        },
        prepareChatRuntime(input) {
          requireOpen();
          return prepareChatRuntime(db, immutable, input, nowMs);
        },
        commitChatRuntime(input) {
          requireOpen();
          return commitChatRuntime(db, immutable, input, nowMs);
        },
        prepareChatRuntimeTeardown(input) {
          requireOpen();
          return prepareChatRuntimeTeardown(db, immutable, input, nowMs);
        },
        commitChatRuntimeTeardown(input) {
          requireOpen();
          return commitChatRuntimeTeardown(db, immutable, input, nowMs);
        },
        failChatRuntimeTeardown(input) {
          requireOpen();
          return failChatRuntimeTeardown(db, immutable, input, nowMs);
        },
        recoverChatRuntimeTeardown(input) {
          requireOpen();
          return recoverChatRuntimeTeardown(db, immutable, input);
        },
        failChatRuntime(input) {
          requireOpen();
          return failChatRuntime(db, immutable, input, nowMs);
        },
        recoverChatRuntime(input) {
          requireOpen();
          return recoverChatRuntime(db, immutable, input);
        },
        readPendingChatRuntimeRecoveryTarget() {
          requireOpen();
          return readPendingChatRuntimeRecoveryTarget(db, immutable);
        },
        resume(holderBindingDigest) {
          requireOpen();
          if (!sha(holderBindingDigest)) throw new Error("invalid_saga_holder");
          return readTransaction(db, () => {
            validateExpectedBootstrap(db, immutable);
            rejectQuarantined(db);
            const saga = db.prepare("SELECT * FROM production_initial_chat_saga WHERE singleton=1").get() as any;
            if (!saga) return null;
            if (saga.holder_binding_digest !== holderBindingDigest) throw new Error("saga_holder_mismatch");
            return readSaga(db);
          });
        },
        quarantineAfterAbandonedMutex() {
          requireOpen();
          transaction(db, () => {
            validateExpectedBootstrap(db, immutable);
            const existing = db.prepare("SELECT * FROM production_quarantine").all() as any[];
            if (
              existing.length > 1 ||
              (existing.length === 1 &&
                (existing[0].reason !== "abandoned_windows_root_mutex" ||
                  existing[0].continuity_id !== immutable.bootstrap.principal.continuityId))
            )
              throw new Error("production_quarantine_invalid");
            if (!existing.length)
              db.prepare("INSERT INTO production_quarantine VALUES(?,?,?)").run(
                `abandoned-${immutable.metadata.storeId}`,
                immutable.bootstrap.principal.continuityId,
                "abandoned_windows_root_mutex",
              );
          });
        },
        readQuarantine() {
          requireOpen();
          return readTransaction(db, () => {
            validateExpectedBootstrap(db, immutable);
            const rows = db.prepare("SELECT * FROM production_quarantine").all() as any[];
            if (!rows.length) return Object.freeze({ quarantined: false, reason: null });
            if (
              rows.length !== 1 ||
              rows[0].continuity_id !== immutable.bootstrap.principal.continuityId ||
              rows[0].reason !== "abandoned_windows_root_mutex"
            )
              throw new Error("production_quarantine_invalid");
            return Object.freeze({ quarantined: true, reason: rows[0].reason });
          });
        },
        prepareGame(input) {
          requireOpen();
          return prepareGame(db, immutable, input, nowMs);
        },
        commitGameTerminal(input) {
          requireOpen();
          return commitGameTerminal(db, immutable, input, nowMs);
        },
        failGame(input) {
          requireOpen();
          return failGame(db, immutable, input);
        },
        recoverGame(input) {
          requireOpen();
          return recoverGame(db, immutable, input);
        },
        readGameRecoveryTarget(input) {
          requireOpen();
          return readGameRecoveryTarget(db, immutable, input);
        },
        readPendingGameRecoveryTarget() {
          requireOpen();
          return readPendingGameRecoveryTarget(db, immutable);
        },
        readGameAdmission() {
          requireOpen();
          return readGameAdmission(db, immutable);
        },
        readGameOperation(input) {
          requireOpen();
          return readGameOperation(db, immutable, input);
        },
        createGameSessionMetadata(input) {
          requireOpen();
          return createGameSessionMetadata(db, immutable, input);
        },
        completeGameSessionBinding(input) {
          requireOpen();
          return transitionGameSessionMetadata(db, immutable, input, "resumable");
        },
        failGameSessionCreation(input) {
          requireOpen();
          return transitionGameSessionMetadata(db, immutable, input, "failed");
        },
        readGameSessionMetadata(input) {
          requireOpen();
          return readGameSessionMetadata(db, immutable, input);
        },
        listResumableGameSessions() {
          requireOpen();
          return listResumableGameSessions(db, immutable);
        },
        registerGameSessionWorldBinding(input) {
          requireOpen();
          return registerGameSessionWorldBinding(db, immutable, input);
        },
        readGameSessionWorldBinding(input) {
          requireOpen();
          return readGameSessionWorldBinding(db, immutable, input);
        },
        markGameSessionWorldBindingTerminal(input) {
          requireOpen();
          return markGameSessionWorldBindingTerminal(db, immutable, input);
        },
        readGameSessionWorldBindingSlotHolder(input) {
          requireOpen();
          return readGameSessionWorldBindingSlotHolder(db, immutable, input);
        },
        releaseGameSessionWorldBindingSlot(input) {
          requireOpen();
          return releaseGameSessionWorldBindingSlot(db, immutable, input);
        },
      });
    },
    configuration() {
      requireOpen();
      return Object.freeze({
        journalMode: (db.prepare("PRAGMA journal_mode").get() as any).journal_mode,
        synchronous: (db.prepare("PRAGMA synchronous").get() as any).synchronous,
        busyTimeoutMs: (db.prepare("PRAGMA busy_timeout").get() as any).timeout,
      });
    },
    close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  });
}
/**
 * ADR 0009: the recorded expectation is durable state, so every materialization
 * revalidates its canonical shape and - for `select` - that it still names a
 * known Chat. A `create` names a Chat that only the settlement registers.
 */
function validateChatSelectionIntent(selection: any[], threads: any[]): void {
  const row = selection.length === 1 ? selection[0] : undefined;
  const raw = row?.expected_selection_json ?? null;
  if (raw === null) return;
  const intent = parseStoredSelectionIntent(raw);
  if (!intent || raw !== canonical(intent)) throw new Error("production_store_materialization_invalid");
  if (
    intent.kind === "select" &&
    !threads.some(
      (thread) =>
        thread.chat_thread_id === intent.chatThreadId && thread.chat_surface_session_id === intent.chatSurfaceSessionId,
    )
  )
    throw new Error("production_store_materialization_invalid");
}
function transaction<T>(db: DatabaseSync, callback: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = callback();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  }
}
/**
 * A pure read runs here, never through `transaction`.
 *
 * `BEGIN IMMEDIATE` takes the write lock, so routing a read through it made every reader wait on
 * whatever writer held the lock - measured against another connection holding `BEGIN IMMEDIATE`,
 * each of this store's pure read members failed at ~350 ms with `database is locked` while a plain
 * deferred read of the same rows answered in 0.2 ms. A read must not need the write lock at all.
 *
 * `query_only` makes that structural rather than a convention: a deferred transaction that turns
 * out to write fails here with `attempt to write a readonly database` instead of silently taking
 * the lock and stalling every concurrent writer. Under WAL a held read does not block a writer's
 * COMMIT at all (measured 3.1ms against a reader holding BEGIN for 1 500ms), so the reason this path
 * exists is the first one - a read must not need the write lock - and the second is why a mutation
 * misrouted into it is loud rather than merely slow.
 */
function readTransaction<T>(db: DatabaseSync, callback: () => T): T {
  db.exec("PRAGMA query_only=ON");
  try {
    db.exec("BEGIN");
    try {
      const result = callback();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw error;
    }
  } finally {
    db.exec("PRAGMA query_only=OFF");
  }
}
function admit(db: DatabaseSync, existed: boolean): void {
  const objects = db.prepare("SELECT type,name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all() as any[];
  if (!objects.length) {
    if (existed) throw new Error("unsupported_production_store_schema");
    transaction(db, () => {
      db.exec(schema);
      db.prepare("INSERT INTO production_store_meta VALUES(1,?,?)").run(
        randomUUID(),
        PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION,
      );
    });
  }
  // The recorded version is answered BEFORE the physical walk, and the order is the point: a store
  // written by an older build fails the column signature at its first difference, so asking there would
  // report "unknown schema" about a file whose only problem is that nothing has migrated it yet - a
  // refusal that names no cause and offers no next step.
  const recorded = recordedSchemaVersion(db);
  const admission = productionStoreSchemaAdmission(recorded);
  if (admission.status === "unopenable") throw new Error(admission.code);
  if (admission.status === "migrate") throw new Error(`production_store_schema_migration_required:${String(recorded)}`);
  validatePhysicalSignature(db);
  validateMaterialization(db);
}
function validatePhysicalSignature(db: DatabaseSync): void {
  const objects = db
    .prepare("SELECT type,name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name")
    .all() as any[];
  const actualTables = objects.filter((o) => o.type === "table").map((o) => o.name);
  const actualIndexes = objects.filter((o) => o.type === "index").map((o) => o.name);
  if (
    objects.some((o) => o.type !== "table" && o.type !== "index") ||
    actualTables.join("|") !== [...tableNames].sort().join("|") ||
    actualIndexes.join("|") !== [...indexNames].sort().join("|")
  )
    throw new Error("unsupported_production_store_schema");
  for (const name of tableNames) {
    const expected = columnSignature(name);
    const actual = db.prepare(`PRAGMA table_info(${name})`).all() as any[];
    const actualFk = db.prepare(`PRAGMA foreign_key_list(${name})`).all() as any[];
    const actualSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name) as any)?.sql;
    const approved = approvedTableSignature(name);
    if (
      canonical(
        actual.map((c) => [c.cid, c.name, String(c.type).toUpperCase(), Boolean(c.notnull), c.dflt_value, c.pk]),
      ) !== canonical(expected) ||
      canonical(actualFk.map((f) => [f.id, f.seq, f.table, f.from, f.to, f.on_update, f.on_delete, f.match])) !==
        canonical(approved.foreignKeys) ||
      normalizeSql(actualSql) !== approved.sql
    )
      throw new Error("unsupported_production_store_schema");
  }
  for (const name of indexNames) {
    const actual = indexSignature(db, name);
    const approved = approvedIndexSignature(name);
    if (canonical(actual) !== canonical(approved)) throw new Error("unsupported_production_store_schema");
  }
  const meta = metadata(db);
  if (
    !meta ||
    meta.schemaVersion !== PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION ||
    (db.prepare("PRAGMA integrity_check").get() as any).integrity_check !== "ok" ||
    (db.prepare("PRAGMA foreign_key_check").all() as any[]).length
  )
    throw new Error("unsupported_production_store_schema");
}
const expectedColumns = new Map<string, any[]>();
const approvedTables = new Map<string, Readonly<{ sql: string; foreignKeys: any[] }>>();
const approvedIndexes = new Map<string, any>();
function normalizeSql(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\s"`]/g, "").toLowerCase() : "";
}
function approvedTableSignature(table: string): Readonly<{ sql: string; foreignKeys: any[] }> {
  let value = approvedTables.get(table);
  if (value) return value;
  const temp = new DatabaseSync(":memory:");
  try {
    temp.exec(schema);
    value = Object.freeze({
      sql: normalizeSql(
        (temp.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as any).sql,
      ),
      foreignKeys: (temp.prepare(`PRAGMA foreign_key_list(${table})`).all() as any[]).map((f) => [
        f.id,
        f.seq,
        f.table,
        f.from,
        f.to,
        f.on_update,
        f.on_delete,
        f.match,
      ]),
    });
    approvedTables.set(table, value);
    return value;
  } finally {
    temp.close();
  }
}
function columnSignature(table: string): any[] {
  let value = expectedColumns.get(table);
  if (value) return value;
  const temp = new DatabaseSync(":memory:");
  try {
    temp.exec(schema);
    value = (temp.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => [
      c.cid,
      c.name,
      String(c.type).toUpperCase(),
      Boolean(c.notnull),
      c.dflt_value,
      c.pk,
    ]);
    expectedColumns.set(table, value);
    return value;
  } finally {
    temp.close();
  }
}
function indexTable(name: string): string {
  return name.includes("teardown_predecessor")
    ? "production_chat_runtime_teardown_intent"
    : name.includes("event")
      ? "production_continuity_event"
      : name.includes("intent")
        ? "production_game_intent"
        : name.includes("saga")
          ? "production_saga_operation"
          : name.includes("surface")
            ? "production_surface_session"
            : "production_continuity_thread";
}
function indexSignature(db: DatabaseSync, name: string): any {
  const listed = (db.prepare(`PRAGMA index_list(${indexTable(name)})`).all() as any[]).find((i) => i.name === name);
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").get(name) as any)?.sql;
  return [
    listed ? [listed.unique, listed.origin, listed.partial] : null,
    normalizeSql(sql),
    (db.prepare(`PRAGMA index_xinfo(${name})`).all() as any[]).map((c) => [
      c.seqno,
      c.cid,
      c.name,
      c.desc,
      c.coll,
      c.key,
    ]),
  ];
}
function approvedIndexSignature(name: string): any {
  let value = approvedIndexes.get(name);
  if (value) return value;
  const temp = new DatabaseSync(":memory:");
  try {
    temp.exec(schema);
    value = indexSignature(temp, name);
    approvedIndexes.set(name, value);
    return value;
  } finally {
    temp.close();
  }
}
function metadata(db: DatabaseSync): ProductionStoreMetadata | null {
  const rows = db.prepare("SELECT store_id,schema_version FROM production_store_meta").all() as any[];
  return rows.length === 1 &&
    typeof rows[0].store_id === "string" &&
    /^[0-9a-f-]{36}$/.test(rows[0].store_id) &&
    Number.isSafeInteger(rows[0].schema_version)
    ? Object.freeze({ storeId: rows[0].store_id, schemaVersion: rows[0].schema_version })
    : null;
}
/** The version the file records, or null when it holds no readable `production_store_meta` row. */
function recordedSchemaVersion(db: DatabaseSync): number | null {
  try {
    const rows = db.prepare("SELECT schema_version FROM production_store_meta").all() as any[];
    return rows.length === 1 && Number.isSafeInteger(rows[0].schema_version)
      ? (rows[0].schema_version as number)
      : null;
  } catch {
    return null;
  }
}
/**
 * One step of this store's schema history: the objects it deletes, and the work that turns a file written
 * by `from` into the file this build's `schema` describes exactly.
 *
 * `drops` is what an operator reads after an upgrade, so it names the removed objects the way they were
 * written, not the DDL that removed them.
 */
export type ProductionStoreMigration = Readonly<{
  from: number;
  to: number;
  drops: readonly string[];
  apply(db: DatabaseSync): void;
}>;
/**
 * The schema history this build can open. The population is derived from here and from
 * `PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION` - never from a hand list of versions - by
 * `productionStoreSchemaCoverage`, `productionStoreSchemaAdmission` and the provisioning marker check.
 */
export const PRODUCTION_CONTINUITY_STORE_SCHEMA_MIGRATIONS: readonly ProductionStoreMigration[] = Object.freeze([
  Object.freeze({
    from: 45,
    to: 46,
    drops: Object.freeze([
      "production_continuity_thread.lifecycle",
      "production_chat_lifecycle_metadata",
      "production_continuity_command.command_kind=transition_chat_lifecycle",
    ]),
    apply: migrateChatLifecycleMirrorAway,
  }),
]);
/**
 * What this build does with a store that records `version`: open it, run the steps that take it to this
 * build's schema first, or refuse by name.
 *
 * A version with a registered step is NOT opened backwards into - `migrate` is an answer for the
 * authority step that owns writing the root, and the open path turns it into
 * `production_store_schema_migration_required:<version>` rather than pretending the file is unreadable.
 */
export type ProductionStoreSchemaAdmission =
  | Readonly<{ status: "current" }>
  | Readonly<{ status: "migrate"; steps: readonly ProductionStoreMigration[] }>
  | Readonly<{ status: "unopenable"; code: string }>;
export function productionStoreSchemaAdmission(version: number | null): ProductionStoreSchemaAdmission {
  if (version === PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION) return Object.freeze({ status: "current" as const });
  if (version !== null) {
    const steps = productionStoreSchemaSteps(version);
    if (steps) return Object.freeze({ status: "migrate" as const, steps });
  }
  return Object.freeze({
    status: "unopenable" as const,
    code: `production_store_schema_unopenable:${version === null ? "unknown" : String(version)}`,
  });
}
/** Every step from `from` to this build's version, or null when the chain does not reach it. */
function productionStoreSchemaSteps(from: number): readonly ProductionStoreMigration[] | null {
  const byFrom = new Map(PRODUCTION_CONTINUITY_STORE_SCHEMA_MIGRATIONS.map((step) => [step.from, step]));
  const steps: ProductionStoreMigration[] = [];
  let cursor = from;
  while (cursor !== PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION) {
    const step = byFrom.get(cursor);
    if (!step) return null;
    steps.push(step);
    cursor = step.to;
  }
  return steps.length ? Object.freeze(steps) : null;
}
/** What a store recorded at `version` loses when it becomes this build's: the upgrade record's `drops`. */
export function productionStoreSchemaDrops(version: number): readonly string[] {
  const admission = productionStoreSchemaAdmission(version);
  return admission.status === "migrate"
    ? Object.freeze(admission.steps.flatMap((step) => [...step.drops]))
    : Object.freeze([]);
}
/**
 * The gate for this defect class: every version this build's migration table claims to cover must have a
 * step to the next one, and the chain must end exactly at `PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION`.
 *
 * Empty means the bump and its migration landed together. A version raised without a step - the defect
 * that made every root on this machine unopenable - comes back here naming the version nobody can come
 * from and the exact registration that is missing.
 */
export function productionStoreSchemaCoverage(): readonly string[] {
  const steps = PRODUCTION_CONTINUITY_STORE_SCHEMA_MIGRATIONS;
  const current = PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION;
  if (!steps.length)
    return Object.freeze([
      `schema version ${current} has no migration history: add { from: ${current - 1}, to: ${current} } to PRODUCTION_CONTINUITY_STORE_SCHEMA_MIGRATIONS beside the bump, or a store written by version ${current - 1} cannot open`,
    ]);
  const problems: string[] = [];
  for (const step of steps) {
    if (step.to !== step.from + 1) problems.push(`migration ${step.from}->${step.to} must move one version at a time`);
    if (step.to > current) problems.push(`migration ${step.from}->${step.to} leads past schema version ${current}`);
  }
  const froms = steps.map((step) => step.from).sort((left, right) => left - right);
  if (new Set(froms).size !== froms.length)
    problems.push(`two migrations start from the same version: ${froms.join(",")}`);
  for (let version = froms[0]!; version < current; version += 1)
    if (!froms.includes(version))
      problems.push(
        `schema version ${version + 1} has no migration registered: add { from: ${version}, to: ${version + 1} } to PRODUCTION_CONTINUITY_STORE_SCHEMA_MIGRATIONS beside the bump, or a store written by version ${version} cannot open`,
      );
  return Object.freeze(problems);
}
export type ProductionStoreSchemaUpgrade = Readonly<{ fromVersion: number; toVersion: number }>;
/**
 * Takes a store written by an older version of this build to this build's schema.
 *
 * This is a WRITE, and it is deliberately not reachable from `openProductionContinuityStore`: the open path
 * is a pure read that refuses a stale file by name, and this runs in the authority step that owns writing
 * the root (provisioning, under the root mutex, before any reader opens it). Both ends validate the result
 * with the same physical signature, and this one does so INSIDE the transaction - a step that did not
 * produce exactly this build's shape rolls back, leaving the file at the version it was.
 *
 * It answers null when the file already records this build's version.
 */
export function migrateProductionContinuityStoreSchema(
  options: Readonly<{ runtimeRoot: string }>,
): ProductionStoreSchemaUpgrade | null {
  const path = join(options.runtimeRoot, DB);
  if (!existsSync(path)) throw new Error("production_store_schema_migration_target_absent");
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=${PRODUCTION_CONTINUITY_BUSY_TIMEOUT_MS}`);
    const recorded = recordedSchemaVersion(db);
    const admission = productionStoreSchemaAdmission(recorded);
    if (admission.status === "current") return null;
    if (admission.status === "unopenable") throw new Error(admission.code);
    // `foreign_keys` is a no-op inside a transaction, and a rebuild renames its table aside before the
    // replacement exists. That is the procedure SQLite documents for reshaping a table: enforce nothing
    // while the shape moves, then prove it with `foreign_key_check` (inside `validatePhysicalSignature`)
    // before committing.
    //
    // MEASURED 2026-11-18 on node:sqlite 24: with `foreign_keys=OFF` alone, `ALTER TABLE ... RENAME TO`
    // still rewrote every child's `REFERENCES production_continuity_thread(...)` to
    // `REFERENCES "production_continuity_thread__pre_migration"(...)` - four tables came out of the rebuild
    // pointing at the name that was about to be dropped, and the signature check refused the result.
    // `legacy_alter_table=ON` is what turns the reference rewriting off; it is the second half of the
    // documented table-reshape procedure and not an optimisation.
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec("PRAGMA legacy_alter_table=ON");
    try {
      transaction(db, () => {
        for (const step of admission.steps) step.apply(db);
        validatePhysicalSignature(db);
      });
    } finally {
      db.exec("PRAGMA legacy_alter_table=OFF");
      db.exec("PRAGMA foreign_keys=ON");
    }
    return Object.freeze({ fromVersion: recorded!, toVersion: PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION });
  } finally {
    db.close();
  }
}
/**
 * The v45 shape differs from v46 in exactly the Chat lifecycle mirror: a column on the thread table, the
 * table that carried its CAS, and the `transition_chat_lifecycle` member of a `command_kind` CHECK.
 *
 * SQLite cannot drop a CHECK, so the two tables that carry one - `production_continuity_command` and the
 * version CHECK in `production_store_meta` - are rebuilt from this build's own DDL and their rows copied
 * column by column. A rebuild is a copy, not a re-derivation: every row of every surviving table is
 * carried over.
 */
function migrateChatLifecycleMirrorAway(db: DatabaseSync): void {
  if (!tableExists(db, "production_chat_lifecycle_metadata")) throw new Error("production_store_schema_unopenable:45");
  db.exec("DROP TABLE production_chat_lifecycle_metadata");
  rebuildTableAsApproved(db, "production_continuity_thread", ["lifecycle"]);
  rebuildTableAsApproved(db, "production_continuity_command", []);
  rebuildStoreMetaAsApproved(db);
}
/**
 * Rebuilds one table into this build's exact shape, copying the columns both shapes share.
 *
 * The pre-image is checked first: a column this build does not have and the step does not declare would be
 * silently dropped by the copy, so the file is refused instead. No version is refused quietly.
 */
function rebuildTableAsApproved(db: DatabaseSync, table: string, droppedColumns: readonly string[]): void {
  const approved = columnSignature(table).map((column) => String(column[1]));
  const present = (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((column) => column.name as string);
  const extra = present.filter((column) => !approved.includes(column));
  if (canonical(extra) !== canonical([...droppedColumns]) || present.length !== approved.length + droppedColumns.length)
    throw new Error("production_store_schema_unopenable:45");
  const aside = `${table}__pre_migration`;
  db.exec(`ALTER TABLE ${table} RENAME TO ${aside}`);
  db.exec(approvedSchemaDdl(table));
  db.prepare(`INSERT INTO ${table}(${approved.join(",")}) SELECT ${approved.join(",")} FROM ${aside}`).run();
  db.exec(`DROP TABLE ${aside}`);
  // Dropping the old table dropped its indexes with it; this build's copies come back verbatim. The set is
  // derived from `indexNames`/`indexTable`, so a future index on a rebuilt table is recreated without a
  // second hand list to keep in step.
  for (const index of indexNames.filter((name) => indexTable(name) === table)) db.exec(approvedSchemaDdl(index));
}
/** `production_store_meta` is the one table a rebuild cannot copy verbatim: the step's output is its version. */
function rebuildStoreMetaAsApproved(db: DatabaseSync): void {
  const aside = "production_store_meta__pre_migration";
  db.exec(`ALTER TABLE production_store_meta RENAME TO ${aside}`);
  db.exec(approvedSchemaDdl("production_store_meta"));
  db.prepare(
    "INSERT INTO production_store_meta(singleton,store_id,schema_version) SELECT singleton,store_id,? FROM production_store_meta__pre_migration",
  ).run(PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION);
  db.exec(`DROP TABLE ${aside}`);
}
function tableExists(db: DatabaseSync, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
const approvedDdl = new Map<string, string>();
/** The exact `CREATE` text this build runs for one object, so a rebuild is identical to a fresh store. */
function approvedSchemaDdl(name: string): string {
  const cached = approvedDdl.get(name);
  if (cached) return cached;
  const temp = new DatabaseSync(":memory:");
  try {
    temp.exec(schema);
    const row = temp
      .prepare("SELECT sql FROM sqlite_master WHERE name=? AND type IN ('table','index')")
      .get(name) as any;
    if (typeof row?.sql !== "string") throw new Error("unsupported_production_store_schema");
    const ddl: string = row.sql;
    approvedDdl.set(name, ddl);
    return ddl;
  } finally {
    temp.close();
  }
}
function validateBootstrapInput(input: ProductionBootstrapInput): void {
  if (
    !input ||
    !validPrincipal(input.principal) ||
    !safeId(input.bootstrapOperationId) ||
    !Number.isSafeInteger(input.authorityGeneration) ||
    input.authorityGeneration < 1 ||
    !sha(input.authorityRootIdentity)
  )
    throw new Error("invalid_production_bootstrap");
}
function freezeBootstrapContext(context: ProductionBootstrapContext): ProductionBootstrapContext {
  if (!context || !context.metadata || !context.bootstrap) throw new Error("invalid_production_bootstrap_context");
  validateBootstrapInput(context.bootstrap);
  if (
    typeof context.metadata.storeId !== "string" ||
    !/^[0-9a-f-]{36}$/.test(context.metadata.storeId) ||
    context.metadata.schemaVersion !== PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION
  )
    throw new Error("invalid_production_bootstrap_context");
  return Object.freeze({
    bootstrap: Object.freeze({
      principal: Object.freeze({ ...context.bootstrap.principal }),
      bootstrapOperationId: context.bootstrap.bootstrapOperationId,
      authorityGeneration: context.bootstrap.authorityGeneration,
      authorityRootIdentity: context.bootstrap.authorityRootIdentity,
    }),
    metadata: Object.freeze({ ...context.metadata }),
  });
}
function validateExpectedBootstrap(db: DatabaseSync, expected: ProductionBootstrapContext): ProductionStoreMetadata {
  const actual = validateBootstrap(db, expected.bootstrap);
  if (actual.storeId !== expected.metadata.storeId || actual.schemaVersion !== expected.metadata.schemaVersion)
    throw new Error("production_store_identity_mismatch");
  return actual;
}
function validateBootstrap(db: DatabaseSync, input: ProductionBootstrapInput): ProductionStoreMetadata {
  validatePhysicalSignature(db);
  const meta = metadata(db);
  const b = db.prepare("SELECT * FROM production_bootstrap").all() as any[];
  const p = db.prepare("SELECT * FROM production_partition").all() as any[];
  if (
    !meta ||
    b.length !== 1 ||
    p.length !== 1 ||
    b[0].store_id !== meta.storeId ||
    b[0].bootstrap_operation_id !== input.bootstrapOperationId ||
    b[0].continuity_id !== input.principal.continuityId ||
    b[0].companion_id !== input.principal.companionId ||
    b[0].player_id !== input.principal.playerId ||
    b[0].authority_generation !== input.authorityGeneration ||
    b[0].authority_root_identity !== input.authorityRootIdentity ||
    p[0].continuity_id !== input.principal.continuityId ||
    p[0].companion_id !== input.principal.companionId ||
    p[0].player_id !== input.principal.playerId
  )
    throw new Error("production_store_identity_mismatch");
  validateMaterialization(db);
  return meta;
}
function count(db: DatabaseSync, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as any).c;
}
function validateGameMaterialization(db: DatabaseSync): void {
  const p = db.prepare("SELECT * FROM production_partition WHERE singleton=1").get() as any,
    games = db.prepare("SELECT * FROM production_game_session").all() as any[],
    leases = db.prepare("SELECT * FROM production_game_lease").all() as any[],
    liveGames = games.filter((g) => g.state !== "ended"),
    sessionMetadata = db.prepare("SELECT * FROM production_game_session_metadata").all() as any[],
    worldBindings = db.prepare("SELECT * FROM production_game_session_world_binding").all() as any[];
  if (
    liveGames.length > 1 ||
    games.some(
      (g) =>
        g.continuity_id !== p?.continuity_id ||
        !safeId(g.session_id) ||
        !["pending", "active", "ended", "recovery_required"].includes(g.state) ||
        !db
          .prepare(
            "SELECT 1 FROM production_surface_session WHERE session_id=? AND continuity_id=? AND surface='game' AND state=?",
          )
          .get(g.session_id, p?.continuity_id, g.state),
    ) ||
    leases.length > 1 ||
    leases.some(
      (l) =>
        l.continuity_id !== p?.continuity_id ||
        !games.some((g) => g.session_id === l.session_id) ||
        !["owned", "close_pending", "recovery_required"].includes(l.state),
    ) ||
    sessionMetadata.some(
      (m) =>
        !safeId(m.game_session_id) ||
        !safeId(m.creation_request_id) ||
        !safeId(m.integration_id) ||
        (m.continuity_identity_id !== null && m.continuity_identity_id !== p?.continuity_id) ||
        !["pending", "resumable", "failed"].includes(m.status) ||
        !Number.isSafeInteger(m.revision) ||
        m.revision < 1 ||
        (m.status === "pending" && m.revision !== 1) ||
        (m.status === "resumable" && m.revision !== 2) ||
        (m.status === "failed" && ![2, 3].includes(m.revision)),
    ) ||
    worldBindings.some(
      (b) =>
        !safeId(b.game_session_id) ||
        !safeId(b.integration_id) ||
        typeof b.binding_ref !== "string" ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(b.binding_ref) ||
        !safeId(b.operation_id) ||
        // A holder without a handle could never be released, so a row that lost
        // it is a corrupt store: the handle column is NOT NULL, which makes this
        // predicate unreachable through this store and reachable only through an
        // out-of-band writer that bypassed it.
        !validOpaqueWorldBindingRef(b.holder_handle) ||
        !["registered", "terminal"].includes(b.status) ||
        !Number.isSafeInteger(b.revision) ||
        (b.status === "registered" && b.revision !== 1) ||
        (b.status === "terminal" && b.revision !== 2) ||
        !sessionMetadata.some(
          (m) =>
            m.game_session_id === b.game_session_id &&
            m.integration_id === b.integration_id &&
            ((b.status === "registered" && ["pending", "resumable"].includes(m.status)) ||
              (b.status === "terminal" && m.status === "failed" && m.revision === 3)),
        ),
    ) ||
    sessionMetadata.some(
      (m) =>
        (m.status === "resumable" &&
          !worldBindings.some(
            (b) =>
              b.game_session_id === m.game_session_id &&
              b.integration_id === m.integration_id &&
              b.status === "registered",
          )) ||
        (m.status === "failed" &&
          m.revision === 2 &&
          worldBindings.some((b) => b.game_session_id === m.game_session_id)) ||
        (m.status === "failed" &&
          m.revision === 3 &&
          !worldBindings.some(
            (b) =>
              b.game_session_id === m.game_session_id &&
              b.integration_id === m.integration_id &&
              b.status === "terminal",
          )),
    )
  )
    throw new Error("production_store_materialization_invalid");
}
function validateMaterialization(db: DatabaseSync): void {
  const boot = count(db, "production_bootstrap"),
    part = count(db, "production_partition");
  if ((boot === 0) !== (part === 0) || boot > 1 || part > 1)
    throw new Error("production_store_materialization_invalid");
  if (!part) {
    for (const table of tableNames)
      if (
        table !== "production_store_meta" &&
        table !== "production_bootstrap" &&
        table !== "production_game_session" &&
        table !== "production_game_lease" &&
        table !== "production_game_intent" &&
        table !== "production_game_session_metadata" &&
        table !== "production_game_session_world_binding" &&
        count(db, table)
      )
        throw new Error("production_store_materialization_invalid");
    return;
  }
  const saga = db.prepare("SELECT * FROM production_initial_chat_saga WHERE singleton=1").get() as any;
  if (!saga) {
    for (const table of [
      "production_active_selection",
      "production_continuity_thread",
      "production_continuity_event",
      "production_chat_runtime_intent",
      "production_continuity_command",
      "production_saga_operation",
      "production_saga_receipt",
    ])
      if (count(db, table)) throw new Error("production_store_materialization_invalid");
    const quarantines = db.prepare("SELECT * FROM production_quarantine").all() as any[];
    if (
      quarantines.length > 1 ||
      (quarantines.length === 1 &&
        (quarantines[0].continuity_id !==
          db.prepare("SELECT continuity_id FROM production_bootstrap WHERE singleton=1").get()?.continuity_id ||
          quarantines[0].reason !== "abandoned_windows_root_mutex" ||
          quarantines[0].quarantine_id !== `abandoned-${metadata(db)?.storeId}`))
    )
      throw new Error("production_store_materialization_invalid");
    validateGameMaterialization(db);
    return;
  }
  validateGameMaterialization(db);
  if (
    !sha(saga.holder_binding_digest) ||
    !["claimed_empty", "chat_registered", "content_verified", "selected"].includes(saga.phase)
  )
    throw new Error("production_store_materialization_invalid");
  const operations = db.prepare("SELECT * FROM production_saga_operation").all() as any[];
  const receipts = db.prepare("SELECT * FROM production_saga_receipt").all() as any[];
  if (
    operations.length !== receipts.length ||
    operations.some((o) => {
      const r = receipts.find((r) => r.operation_id === o.operation_id);
      return (
        !r ||
        o.step !== r.step ||
        o.request_json !== r.request_json ||
        o.request_digest !== r.request_digest ||
        o.response_json !== r.response_json ||
        o.response_digest !== r.response_digest ||
        o.committed_vector_json !== r.committed_vector_json ||
        digest(parse(o.request_json)) !== o.request_digest ||
        digest(parse(o.response_json)) !== o.response_digest ||
        canonical(parse(o.committed_vector_json)) !== o.committed_vector_json ||
        !validVector(parse(o.committed_vector_json))
      );
    })
  )
    throw new Error("production_store_materialization_invalid");
  const expectedSteps =
    saga.phase === "claimed_empty"
      ? ["claim_empty"]
      : saga.phase === "chat_registered"
        ? ["claim_empty", "register_exact"]
        : saga.phase === "content_verified"
          ? ["claim_empty", "register_exact", "verify_exact_content"]
          : ["claim_empty", "register_exact", "verify_exact_content", "select_open"];
  const orderedOperations = expectedSteps.map((step) => operations.find((o) => o.step === step));
  if (
    operations.length !== expectedSteps.length ||
    orderedOperations.some((o) => !o) ||
    orderedOperations.some((o, index) => {
      const vector = parse(o!.committed_vector_json);
      return (
        vector.partitionRevision !== index + 2 ||
        vector.fenceEpoch !== index + 2 ||
        vector.selectionRevision !== (index === 3 ? 1 : 0)
      );
    })
  )
    throw new Error("production_store_materialization_invalid");
  for (let index = 0; index < orderedOperations.length; index++) {
    const operation = orderedOperations[index]!;
    if (!validOperationHolderBinding(saga, operation, index))
      throw new Error("production_store_materialization_invalid");
    const expected = expectedOperationResponse(db, operation.step);
    if (
      operation.response_json !== canonical(expected) ||
      operation.response_digest !== digest(expected) ||
      operation.committed_vector_json !== canonical(expected.vector)
    )
      throw new Error("production_store_materialization_invalid");
  }
  const p = db.prepare("SELECT * FROM production_partition WHERE singleton=1").get() as any;
  const chat = db.prepare("SELECT * FROM production_surface_session WHERE surface='chat'").all() as any[],
    thread = db.prepare("SELECT * FROM production_continuity_thread").all() as any[],
    event = db.prepare("SELECT * FROM production_continuity_event").all() as any[],
    selection = db.prepare("SELECT * FROM production_active_selection").all() as any[];
  validateChatSelectionIntent(selection, thread);
  const chatRuntimeIntents = db.prepare("SELECT * FROM production_chat_runtime_intent").all() as any[];
  const bootstrap = db
    .prepare("SELECT continuity_id,companion_id,player_id FROM production_bootstrap WHERE singleton=1")
    .get() as any;
  const liveGameState = null,
    successorActive = false,
    successorEnter = false;
  const chatRuntimeState = currentChatRuntimeState(db, p.continuity_id, chatRuntimeIntents);
  if (count(db, "production_continuity_command")) {
    validateV35ChatExtension(
      db,
      saga,
      p,
      chat,
      thread,
      event,
      selection,
      liveGameState,
      successorActive,
      successorEnter,
      chatRuntimeState,
      bootstrap,
    );
    return;
  }
  if (
    !p ||
    p.continuity_id !==
      db.prepare("SELECT continuity_id FROM production_bootstrap WHERE singleton=1").get()?.continuity_id ||
    p.companion_id !==
      db.prepare("SELECT companion_id FROM production_bootstrap WHERE singleton=1").get()?.companion_id ||
    p.player_id !== db.prepare("SELECT player_id FROM production_bootstrap WHERE singleton=1").get()?.player_id ||
    p.partition_revision < expectedSteps.length + 1 ||
    p.fence_epoch < expectedSteps.length + 1 ||
    p.partition_revision !== p.fence_epoch ||
    p.selection_revision !== (saga.phase === "selected" ? 1 : 0) ||
    (saga.phase === "claimed_empty" && (chat.length || thread.length || event.length || selection.length)) ||
    (saga.phase !== "claimed_empty" &&
      (chat.length !== 1 ||
        thread.length !== 1 ||
        event.length !== 1 ||
        selection.length !== (saga.phase === "selected" ? 1 : 0))) ||
    count(db, "production_continuity_command")
  )
    throw new Error("production_store_materialization_invalid");
  const quarantines = db.prepare("SELECT * FROM production_quarantine").all() as any[];
  if (
    quarantines.length > 1 ||
    (quarantines.length === 1 &&
      (quarantines[0].continuity_id !== p.continuity_id ||
        quarantines[0].reason !== "abandoned_windows_root_mutex" ||
        quarantines[0].quarantine_id !== `abandoned-${metadata(db)?.storeId}`))
  )
    throw new Error("production_store_materialization_invalid");
  if (saga.phase !== "claimed_empty") {
    const s = chat[0],
      t = thread[0],
      e = event[0];
    if (
      s.session_id !== saga.chat_surface_session_id ||
      s.continuity_id !== p.continuity_id ||
      s.surface !== "chat" ||
      s.state !==
        (chatRuntimeState !== null
          ? chatRuntimeState === "recovery_required"
            ? "recovery_required"
            : chatRuntimeState === "closed"
              ? "ended"
              : chatRuntimeState === "active"
                ? "active"
                : "suspended"
          : saga.phase === "selected"
            ? "active"
            : "suspended") ||
      s.created_at_ms !== 0 ||
      t.chat_surface_session_id !== s.session_id ||
      t.continuity_id !== p.continuity_id ||
      t.chat_thread_id !== saga.chat_thread_id ||
      t.companion_id !== p.companion_id ||
      e.continuity_id !== p.continuity_id ||
      e.session_id !== s.session_id ||
      e.type !== "chat_registered" ||
      e.surface !== "chat" ||
      e.occurred_at_ms !== 0 ||
      (saga.phase === "selected" &&
        (selection[0].chat_surface_session_id !== s.session_id ||
          selection[0].chat_thread_id !== t.chat_thread_id ||
          selection[0].selection_revision !== 1))
    )
      throw new Error("production_store_materialization_invalid");
  }
  if (["content_verified", "selected"].includes(saga.phase)) {
    const receipt = parse(saga.receipt_json);
    if (
      !receipt ||
      digest(receipt) !== saga.receipt_digest ||
      !validReceipt(receipt) ||
      receipt.chatThreadId !== saga.chat_thread_id ||
      receipt.chatSurfaceSessionId !== saga.chat_surface_session_id ||
      receipt.continuityId !== p.continuity_id ||
      receipt.companionId !== p.companion_id
    )
      throw new Error("production_store_materialization_invalid");
  } else if (saga.receipt_json !== null || saga.receipt_digest !== null)
    throw new Error("production_store_materialization_invalid");
}
function parse(value: unknown): any {
  try {
    return typeof value === "string" ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}
function selectedReadback(
  db: DatabaseSync,
): Readonly<{ chatThreadId: string; chatSurfaceSessionId: string; selectionRevision: number }> | null {
  const row = db
    .prepare(
      "SELECT chat_thread_id,chat_surface_session_id,selection_revision FROM production_active_selection WHERE singleton=1",
    )
    .get() as any;
  return row
    ? Object.freeze({
        chatThreadId: row.chat_thread_id,
        chatSurfaceSessionId: row.chat_surface_session_id,
        selectionRevision: row.selection_revision,
      })
    : null;
}
function sagaVector(db: DatabaseSync): SagaVector {
  const p = db
    .prepare("SELECT partition_revision,fence_epoch,selection_revision FROM production_partition WHERE singleton=1")
    .get() as any;
  if (
    !p ||
    !positiveRevision(p.partition_revision) ||
    !positiveRevision(p.fence_epoch) ||
    !Number.isSafeInteger(p.selection_revision) ||
    p.selection_revision < 0
  )
    throw new Error("production_store_materialization_invalid");
  return Object.freeze({
    partitionRevision: p.partition_revision,
    fenceEpoch: p.fence_epoch,
    selectionRevision: p.selection_revision,
  });
}

const selectionIntentKeys = ["chatThreadId", "chatSurfaceSessionId", "kind"] as const;
function validSelectionIntent(value: unknown): value is ProductionChatSelectionIntent {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return false;
  if (Reflect.ownKeys(value).length !== selectionIntentKeys.length) return false;
  const intent = value as ProductionChatSelectionIntent;
  return (
    (intent.kind === "create" || intent.kind === "select") &&
    safeId(intent.chatThreadId) &&
    safeId(intent.chatSurfaceSessionId)
  );
}
function parseStoredSelectionIntent(value: unknown): ProductionChatSelectionIntent | null {
  const parsed = parse(value);
  if (!validSelectionIntent(parsed)) return null;
  const intent = parsed as ProductionChatSelectionIntent;
  return Object.freeze({
    kind: intent.kind,
    chatThreadId: intent.chatThreadId,
    chatSurfaceSessionId: intent.chatSurfaceSessionId,
  });
}
/**
 * The one recorded expectation. A non-null stored value that is not its own
 * canonical form is store corruption, never a defaultable field.
 */
function readExpectedSelection(db: DatabaseSync): ProductionChatSelectionIntent | null {
  const row = db
    .prepare("SELECT expected_selection_json AS value FROM production_active_selection WHERE singleton=1")
    .get() as any;
  if (!row || row.value === null) return null;
  const intent = parseStoredSelectionIntent(row.value);
  if (!intent || row.value !== canonical(intent)) throw new Error("production_store_materialization_invalid");
  return intent;
}
function writeExpectedSelection(db: DatabaseSync, intent: ProductionChatSelectionIntent | null): void {
  db.prepare("UPDATE production_active_selection SET expected_selection_json=? WHERE singleton=1").run(
    intent === null ? null : canonical(intent),
  );
}
/**
 * ADR 0009: the player's create/select intent, recorded without touching any
 * vector. It fails closed while a runtime transition is in flight and refuses a
 * target the settlement could never legitimately select.
 */
function recordChatSelectionIntent(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatSelectionIntentInput,
): ProductionChatCatalog {
  if (!input || typeof input !== "object" || !validSelectionIntent(input.intent) || !validVector(input.expected))
    throw new Error("invalid_chat_selection_operation");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    try {
      rejectChatRuntimeTransition(db);
    } catch {
      throw new Error("chat_selection_transition_in_flight");
    }
    if (canonical(sagaVector(db)) !== canonical(input.expected)) throw new Error("chat_selection_conflict");
    const initialSaga = db.prepare("SELECT phase FROM production_initial_chat_saga WHERE singleton=1").get() as any;
    if (initialSaga?.phase !== "selected") throw new Error("chat_initialization_incomplete");
    const principal = bootstrap.bootstrap.principal;
    const existing = db
      .prepare(
        "SELECT * FROM production_continuity_thread WHERE chat_surface_session_id=? OR (continuity_id=? AND chat_thread_id=?)",
      )
      .get(input.intent.chatSurfaceSessionId, principal.continuityId, input.intent.chatThreadId) as any;
    if (input.intent.kind === "create") {
      // A created Chat is new content: an id that already exists is a conflict,
      // not a rename of the existing Chat.
      if (existing) throw new Error("chat_selection_conflict");
    } else if (
      // `chat.select` names an existing, verified, active Chat (ADR 0009).
      !existing ||
      existing.continuity_id !== principal.continuityId ||
      existing.chat_thread_id !== input.intent.chatThreadId ||
      existing.companion_id !== principal.companionId ||
      !existing.content_receipt_json ||
      !existing.content_receipt_digest
    )
      throw new Error("chat_selection_conflict");
    writeExpectedSelection(db, Object.freeze({ ...input.intent }));
    validateMaterialization(db);
    return readChatCatalogLocked(db, bootstrap.bootstrap.principal.continuityId);
  });
}
/** Clears an expectation the pre-mount settlement already satisfied. */
function clearChatSelectionIntent(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatSelectionClearInput,
): ProductionChatCatalog {
  if (!input || typeof input !== "object" || !validVector(input.expected))
    throw new Error("invalid_chat_selection_operation");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    if (canonical(sagaVector(db)) !== canonical(input.expected)) throw new Error("chat_selection_conflict");
    writeExpectedSelection(db, null);
    validateMaterialization(db);
    return readChatCatalogLocked(db, bootstrap.bootstrap.principal.continuityId);
  });
}
function validChatInput(input: unknown): input is ProductionChatCommandInput {
  if (!input || typeof input !== "object") return false;
  const value = input as ProductionChatCommandInput;
  return (
    safeId(value.operationId) &&
    safeId(value.chatThreadId) &&
    safeId(value.chatSurfaceSessionId) &&
    validVector(value.expected)
  );
}
function runChatCommand(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatCommandInput,
  kind: "register_chat" | "verify_chat_content" | "select_chat",
  receipt?: TavernExactContentReceipt,
): ProductionChatCommandReadback {
  if (!validChatInput(input) || (kind === "verify_chat_content" && !validReceipt(receipt)))
    throw new Error("invalid_chat_operation");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const request = Object.freeze({
        kind,
        operationId: input.operationId,
        chatThreadId: input.chatThreadId,
        chatSurfaceSessionId: input.chatSurfaceSessionId,
        expected: input.expected,
        receipt: receipt ?? null,
      }),
      requestJson = canonical(request),
      requestDigest = digest(request);
    const old = db
      .prepare("SELECT * FROM production_continuity_command WHERE continuity_id=? AND operation_id=?")
      .get(bootstrap.bootstrap.principal.continuityId, input.operationId) as any;
    if (old) {
      if (old.command_kind !== kind || old.payload_json !== requestJson || old.payload_digest !== requestDigest)
        throw new Error("chat_operation_conflict");
      const response = parse(old.response_json);
      if (
        !validChatReadback(response) ||
        old.response_digest !== digest(response) ||
        old.committed_vector_json !== canonical(response.vector)
      )
        throw new Error("chat_receipt_corrupt");
      return freezeChatReadback(response);
    }
    const p = sagaVector(db);
    rejectChatRuntimeTransition(db);
    if (canonical(p) !== canonical(input.expected)) throw new Error("chat_vector_conflict");
    const initialSaga = db.prepare("SELECT phase FROM production_initial_chat_saga WHERE singleton=1").get() as any;
    if (initialSaga?.phase !== "selected") throw new Error("chat_initialization_incomplete");
    const principal = bootstrap.bootstrap.principal;
    const existing = db
      .prepare(
        "SELECT * FROM production_continuity_thread WHERE chat_surface_session_id=? OR (continuity_id=? AND chat_thread_id=?)",
      )
      .get(input.chatSurfaceSessionId, principal.continuityId, input.chatThreadId) as any;
    if (kind === "register_chat") {
      if (existing) throw new Error("chat_exact_binding_conflict");
      db.prepare("INSERT INTO production_surface_session VALUES(?,?,'chat','suspended',0,0)").run(
        input.chatSurfaceSessionId,
        principal.continuityId,
      );
      db.prepare(
        "INSERT INTO production_continuity_thread(chat_surface_session_id,continuity_id,chat_thread_id,companion_id,content_receipt_json,content_receipt_digest) VALUES(?,?,?,?,NULL,NULL)",
      ).run(input.chatSurfaceSessionId, principal.continuityId, input.chatThreadId, principal.companionId);
      db.prepare("INSERT INTO production_continuity_event VALUES(?,?,?,'chat_registered','chat',0)").run(
        `event-${input.operationId}`,
        principal.continuityId,
        input.chatSurfaceSessionId,
      );
    } else {
      if (
        !existing ||
        existing.continuity_id !== principal.continuityId ||
        existing.chat_thread_id !== input.chatThreadId ||
        existing.companion_id !== principal.companionId
      )
        throw new Error("chat_exact_binding_conflict");
      if (kind === "verify_chat_content") {
        if (existing.content_receipt_json !== null) throw new Error("chat_transition_invalid");
        if (
          receipt!.chatThreadId !== input.chatThreadId ||
          receipt!.chatSurfaceSessionId !== input.chatSurfaceSessionId ||
          receipt!.continuityId !== principal.continuityId ||
          receipt!.companionId !== principal.companionId
        )
          throw new Error("content_receipt_invalid");
        db.prepare(
          "UPDATE production_continuity_thread SET content_receipt_json=?,content_receipt_digest=? WHERE chat_surface_session_id=?",
        ).run(canonical(receipt), digest(receipt), input.chatSurfaceSessionId);
      } else {
        if (!existing.content_receipt_json || !existing.content_receipt_digest)
          throw new Error("chat_transition_invalid");
        const oldSelection = selectedReadback(db);
        const reselectingCurrent =
          oldSelection !== null &&
          oldSelection.chatThreadId === input.chatThreadId &&
          oldSelection.chatSurfaceSessionId === input.chatSurfaceSessionId;
        if (reselectingCurrent)
          requireSameChatRuntimeSuccessorBridge(
            db,
            principal.continuityId,
            input.expected,
            input.chatThreadId,
            input.chatSurfaceSessionId,
          );
        if (oldSelection && !reselectingCurrent)
          db.prepare("UPDATE production_surface_session SET state='suspended' WHERE session_id=?").run(
            oldSelection.chatSurfaceSessionId,
          );
        db.prepare("UPDATE production_surface_session SET state='active' WHERE session_id=?").run(
          input.chatSurfaceSessionId,
        );
        const nextSelection = p.selectionRevision + 1;
        db.prepare(
          "INSERT INTO production_active_selection(singleton,chat_surface_session_id,chat_thread_id,selection_revision) VALUES(1,?,?,?) ON CONFLICT(singleton) DO UPDATE SET chat_surface_session_id=excluded.chat_surface_session_id,chat_thread_id=excluded.chat_thread_id,selection_revision=excluded.selection_revision",
        ).run(input.chatSurfaceSessionId, input.chatThreadId, nextSelection);
      }
    }
    db.prepare(
      "UPDATE production_partition SET partition_revision=partition_revision+1,fence_epoch=fence_epoch+1,selection_revision=selection_revision+? WHERE singleton=1",
    ).run(kind === "select_chat" ? 1 : 0);
    const thread = db
      .prepare("SELECT * FROM production_continuity_thread WHERE chat_surface_session_id=?")
      .get(input.chatSurfaceSessionId) as any;
    const command = Object.freeze({
      operationId: input.operationId,
      kind,
      chatThreadId: thread.chat_thread_id,
      chatSurfaceSessionId: thread.chat_surface_session_id,
      vector: sagaVector(db),
      activeSelection: selectedReadback(db),
    });
    db.prepare("INSERT INTO production_continuity_command VALUES(?,?,?,?,?,?,?,?)").run(
      principal.continuityId,
      input.operationId,
      kind,
      requestJson,
      requestDigest,
      canonical(command),
      digest(command),
      canonical(command.vector),
    );
    return command;
  });
}
function rejectChatRuntimeTransition(db: DatabaseSync): void {
  if (db.prepare("SELECT 1 FROM production_chat_runtime_intent WHERE status IN ('pending','recovery_required')").get())
    throw new Error("chat_runtime_transition_pending");
  if (
    db
      .prepare("SELECT 1 FROM production_chat_runtime_teardown_intent WHERE status IN ('pending','recovery_required')")
      .get()
  )
    throw new Error("chat_runtime_transition_pending");
}
type ChatRuntimeSuccessorAdmission = Readonly<{ predecessor: any; endVector: SagaVector; bridge: any }>;
type ChatCommandChainStep = Readonly<{
  kind: ProductionChatCommandReadback["kind"];
  response: ProductionChatCommandReadback;
}>;
/**
 * ADR 0009: the recorded command chain that starts exactly at `start`. Every
 * step's `expected` is the previous step's committed vector, so the chain is a
 * linear replay of the immutable command ledger; a vector bump the ledger does
 * not record (a runtime prepare/commit/teardown) ends it. The trail validator
 * already refuses two commands with one expected vector, so at most one chain
 * starts at any vector.
 */
function chatCommandChain(db: DatabaseSync, continuityId: string, start: SagaVector): readonly ChatCommandChainStep[] {
  const rows = db
    .prepare("SELECT * FROM production_continuity_command WHERE continuity_id=?")
    .all(continuityId) as any[];
  const byExpected = new Map<string, ChatCommandChainStep>();
  for (const row of rows) {
    const request = parse(row.payload_json);
    if (!request || !validStoredVector(request.expected)) continue;
    byExpected.set(
      canonical(request.expected),
      Object.freeze({ kind: row.command_kind, response: parse(row.response_json) }),
    );
  }
  const steps: ChatCommandChainStep[] = [];
  let cursor: SagaVector = start;
  for (let index = 0; index < rows.length; index += 1) {
    const step = byExpected.get(canonical(cursor));
    if (!step || !validStoredVector(step.response?.vector)) break;
    steps.push(step);
    cursor = step.response.vector;
  }
  return Object.freeze(steps);
}
/** The vector a recorded command chain reaches from `start`; `start` itself when none does. */
function chatCommandChainTip(db: DatabaseSync, continuityId: string, start: SagaVector): SagaVector {
  const steps = chatCommandChain(db, continuityId, start);
  return steps.length ? steps[steps.length - 1]!.response.vector : start;
}
/**
 * The unique settling `select_chat` bridge of `root`: the tip of root's recorded
 * command chain, when that tip is a select whose committed readback is exactly
 * the requested mount vector and Chat. Anything else - a chain that ends in a
 * register or verify, a chain whose tip is another vector or another Chat - is
 * not a successor.
 */
function chatChainSettledSelection(
  db: DatabaseSync,
  continuityId: string,
  root: SagaVector,
  mount: Readonly<{ expected: SagaVector; chatThreadId: string; chatSurfaceSessionId: string }>,
): boolean {
  const steps = chatCommandChain(db, continuityId, root);
  const tip = steps[steps.length - 1];
  return (
    !!tip &&
    tip.kind === "select_chat" &&
    canonical(tip.response.vector) === canonical(mount.expected) &&
    tip.response.chatThreadId === mount.chatThreadId &&
    tip.response.chatSurfaceSessionId === mount.chatSurfaceSessionId
  );
}
/**
 * ADR 0009: the vector a terminal chat-runtime predecessor's cycle ended at, and
 * whether that cycle was interrupted rather than closed.
 *
 * A committed teardown is the graceful close: `commitChatRuntimeTeardown` advanced
 * the partition/fence and marked the surface `ended`, and the vector it committed is
 * the root the successor select bridge must consume.
 *
 * No teardown row at all is an interrupted cycle, read truthfully from the facts
 * rather than represented as a new state: the process died after the runtime was
 * committed and before any teardown was prepared, so nothing ever advanced past the
 * predecessor's own committed vector. That vector is where the runtime was, it is
 * still the live partition vector, and - because the authority root mutex makes this
 * process the sole owner of the root - the runtime that owned it is gone. The
 * successor select bridge therefore consumes that vector directly.
 *
 * Anything else is not a decidable end and returns `null` to fail closed: a
 * non-terminal teardown is an unresolved transition (the Chat command path already
 * refuses one with `chat_runtime_transition_pending` before reaching any admission),
 * and a terminal teardown without a valid committed vector is corrupt.
 */
function chatRuntimePredecessorEnd(
  db: DatabaseSync,
  continuityId: string,
  predecessor: Readonly<{ operation_id: string; committed_vector_json: string | null }>,
): Readonly<{ vector: SagaVector; interrupted: boolean }> | null {
  const teardowns = db
    .prepare(
      "SELECT status,committed_vector_json FROM production_chat_runtime_teardown_intent WHERE continuity_id=? AND bootstrap_operation_id=?",
    )
    .all(continuityId, predecessor.operation_id) as Array<{ status: string; committed_vector_json: string | null }>;
  if (teardowns.length === 0) {
    const own = parse(predecessor.committed_vector_json);
    return validStoredVector(own) ? Object.freeze({ vector: own, interrupted: true }) : null;
  }
  if (teardowns.length !== 1) return null;
  const teardown = teardowns[0]!;
  if (teardown.status !== "terminal") return null;
  const committed = parse(teardown.committed_vector_json);
  return validStoredVector(committed) ? Object.freeze({ vector: committed, interrupted: false }) : null;
}
function requireSameChatRuntimeSuccessorBridge(
  db: DatabaseSync,
  continuityId: string,
  expected: SagaVector,
  chatThreadId: string,
  chatSurfaceSessionId: string,
): void {
  const predecessors = db
    .prepare(
      "SELECT operation_id,committed_vector_json FROM production_chat_runtime_intent WHERE continuity_id=? AND status='terminal' AND chat_thread_id=? AND chat_surface_session_id=?",
    )
    .all(continuityId, chatThreadId, chatSurfaceSessionId) as Array<{
    operation_id: string;
    committed_vector_json: string | null;
  }>;
  // Exactly one predecessor's end vector may be consumed by this successor bridge.
  // A graceful teardown's end is consumed only when it is exactly the vector this
  // select starts from. An interrupted cycle's end - its own committed vector - is
  // consumed when the recorded command chain from that end already reaches this
  // vector (the empty chain included, when the vector never advanced past it); the
  // select written here then extends that same chain. Two matching predecessors, the
  // ambiguity this rule exists to refuse, still fail the count.
  const matches = predecessors.filter((predecessor) => {
    const end = chatRuntimePredecessorEnd(db, continuityId, predecessor);
    if (end === null) return false;
    if (end.interrupted) return sameSagaVector(chatCommandChainTip(db, continuityId, end.vector), expected);
    return canonical(end.vector) === canonical(expected);
  });
  if (matches.length !== 1) throw new Error("chat_runtime_reentry_selection_invalid");
}
function chatRuntimeSuccessorAdmissions(
  db: DatabaseSync,
  input: Readonly<{ continuityId: string; expected: SagaVector; chatThreadId: string; chatSurfaceSessionId: string }>,
): ChatRuntimeSuccessorAdmission[] {
  const predecessors = db
    .prepare("SELECT * FROM production_chat_runtime_intent WHERE continuity_id=? AND status='terminal'")
    .all(input.continuityId) as any[];
  const admissions: ChatRuntimeSuccessorAdmission[] = [];
  for (const predecessor of predecessors) {
    const end = chatRuntimePredecessorEnd(db, input.continuityId, predecessor);
    if (end === null) continue;
    // The end vector - the committed teardown's, or an interrupted cycle's own - must
    // be consumed by the unique select bridge producing this request's expected
    // vector. Operation-id order is not a temporal chain proof.
    if (
      !chatChainSettledSelection(db, input.continuityId, end.vector, {
        expected: input.expected,
        chatThreadId: input.chatThreadId,
        chatSurfaceSessionId: input.chatSurfaceSessionId,
      })
    )
      continue;
    admissions.push({
      predecessor,
      endVector: end.vector,
      bridge: chatCommandChain(db, input.continuityId, end.vector).at(-1),
    });
  }
  return admissions;
}
function requireChatRuntimeSuccessorAdmission(db: DatabaseSync, input: ProductionChatRuntimeRequest): void {
  const rows = db
    .prepare("SELECT * FROM production_chat_runtime_intent WHERE continuity_id=?")
    .all(input.principal.continuityId) as any[];
  if (!rows.length) {
    const initial = db
      .prepare("SELECT response_json,committed_vector_json FROM production_saga_operation WHERE step='select_open'")
      .all() as any[];
    const bridges = initial.filter((candidate) => {
      const response = parse(candidate.response_json),
        vector = parse(candidate.committed_vector_json);
      return (
        validStoredVector(vector) &&
        response?.phase === "selected" &&
        response?.vector &&
        canonical(response.vector) === canonical(vector)
      );
    });
    if (bridges.length !== 1) throw new Error("chat_runtime_chain_invalid");
    const rootVector = parse(bridges[0].committed_vector_json);
    if (!validStoredVector(rootVector)) throw new Error("chat_runtime_chain_invalid");
    // No Chat command has run since the initial selection: the initial saga's
    // own selection is the mount (the fresh-root shape).
    if (!chatCommandChain(db, input.principal.continuityId, rootVector).length) {
      if (canonical(input.expected) !== canonical(rootVector)) throw new Error("chat_runtime_chain_invalid");
      return;
    }
    // ADR 0009: the same single settling bridge rule for a root that has no
    // terminal runtime yet - a Chat created or picked before the first mount.
    if (
      !chatChainSettledSelection(db, input.principal.continuityId, rootVector, {
        expected: input.expected,
        chatThreadId: input.chatThreadId,
        chatSurfaceSessionId: input.chatSurfaceSessionId,
      })
    )
      throw new Error("chat_runtime_chain_invalid");
    return;
  }
  // The predecessor is the unique terminal bootstrap whose exact teardown
  // vector is consumed by the unique select bridge producing this request's
  // expected vector. Operation-id order is not a temporal chain proof.
  if (
    chatRuntimeSuccessorAdmissions(db, {
      continuityId: input.principal.continuityId,
      expected: input.expected,
      chatThreadId: input.chatThreadId,
      chatSurfaceSessionId: input.chatSurfaceSessionId,
    }).length !== 1
  )
    throw new Error("chat_runtime_chain_invalid");
}
function validChatReadback(value: unknown): value is ProductionChatCommandReadback {
  if (!value || typeof value !== "object") return false;
  const v = value as any;
  return (
    safeId(v.operationId) &&
    ["register_chat", "verify_chat_content", "select_chat"].includes(v.kind) &&
    safeId(v.chatThreadId) &&
    safeId(v.chatSurfaceSessionId) &&
    validVector(v.vector) &&
    (v.activeSelection === null ||
      (!!v.activeSelection &&
        safeId(v.activeSelection.chatThreadId) &&
        safeId(v.activeSelection.chatSurfaceSessionId) &&
        positiveRevision(v.activeSelection.selectionRevision)))
  );
}
function freezeChatReadback(value: ProductionChatCommandReadback): ProductionChatCommandReadback {
  return Object.freeze({
    operationId: value.operationId,
    kind: value.kind,
    chatThreadId: value.chatThreadId,
    chatSurfaceSessionId: value.chatSurfaceSessionId,
    vector: Object.freeze({ ...value.vector }),
    activeSelection: value.activeSelection === null ? null : Object.freeze({ ...value.activeSelection }),
  });
}
function readChatCatalog(db: DatabaseSync, bootstrap: ProductionBootstrapContext): ProductionChatCatalog {
  return readTransaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    return readChatCatalogLocked(db, bootstrap.bootstrap.principal.continuityId);
  });
}
/** Catalog read for the commands that already hold the store's transaction. */
function readChatCatalogLocked(db: DatabaseSync, continuityId: string): ProductionChatCatalog {
  const rows = db
    .prepare(
      "SELECT chat_thread_id,chat_surface_session_id,content_receipt_json,content_receipt_digest FROM production_continuity_thread WHERE continuity_id=? ORDER BY chat_surface_session_id",
    )
    .all(continuityId) as any[];
  const threads = rows.map((row) => {
    const receipt = row.content_receipt_json === null ? null : parse(row.content_receipt_json);
    if (
      !safeId(row.chat_thread_id) ||
      !safeId(row.chat_surface_session_id) ||
      (receipt !== null && (!validReceipt(receipt) || row.content_receipt_digest !== digest(receipt)))
    )
      throw new Error("production_store_materialization_invalid");
    return Object.freeze({
      chatThreadId: row.chat_thread_id,
      chatSurfaceSessionId: row.chat_surface_session_id,
      contentState: receipt === null ? ("registered" as const) : ("verified" as const),
    });
  });
  return Object.freeze({
    vector: sagaVector(db),
    activeSelection: selectedReadback(db),
    expectedSelection: readExpectedSelection(db),
    threads: Object.freeze(threads),
  });
}

/**
 * The materialization half of ADR-0011: the store no longer keeps a second answer to "is this Chat
 * live" - the transcript authority owns that, and the semantic row is gone. What survives here is the
 * rule the selection actually needs: **a selection names a Chat whose exact content this store holds**,
 * so a selection can never point at a Chat that was never materialized.
 */
function validateV35ChatExtension(
  db: DatabaseSync,
  saga: any,
  p: any,
  chat: any[],
  threads: any[],
  events: any[],
  selection: any[],
  _liveGameState: any,
  _successorActive: boolean,
  _successorEnter: boolean,
  chatRuntimeState: "pending" | "recovery_required" | "active" | "closed" | null,
  bootstrap: any,
): void {
  const quarantines = db.prepare("SELECT * FROM production_quarantine").all() as any[];
  if (
    quarantines.length > 1 ||
    (quarantines.length === 1 &&
      (quarantines[0].continuity_id !== p?.continuity_id ||
        quarantines[0].reason !== "abandoned_windows_root_mutex" ||
        quarantines[0].quarantine_id !== `abandoned-${metadata(db)?.storeId}`))
  )
    throw new Error("production_store_materialization_invalid");
  if (
    !p ||
    saga.phase !== "selected" ||
    p.continuity_id !== bootstrap?.continuity_id ||
    p.companion_id !== bootstrap?.companion_id ||
    p.player_id !== bootstrap?.player_id ||
    p.partition_revision !== p.fence_epoch ||
    !positiveRevision(p.selection_revision) ||
    selection.length !== 1 ||
    selection[0].selection_revision !== p.selection_revision ||
    chat.length !== threads.length ||
    threads.length !== events.length ||
    threads.length < 1
  )
    throw new Error("production_store_materialization_invalid");
  const selected = selection[0],
    knownSessions = new Map(chat.map((row) => [row.session_id, row]));
  validateChatSelectionIntent(selection, threads);
  const selectedThread = threads.find(
    (row) =>
      row.chat_surface_session_id === selected.chat_surface_session_id &&
      row.chat_thread_id === selected.chat_thread_id,
  );
  if (!selectedThread || selectedThread.content_receipt_json === null)
    throw new Error("production_store_materialization_invalid");
  const seenThread = new Set<string>(),
    seenSession = new Set<string>();
  for (const thread of threads) {
    const session = knownSessions.get(thread.chat_surface_session_id),
      receipt = thread.content_receipt_json === null ? null : parse(thread.content_receipt_json);
    if (
      !session ||
      thread.continuity_id !== p.continuity_id ||
      thread.companion_id !== p.companion_id ||
      !safeId(thread.chat_thread_id) ||
      !safeId(thread.chat_surface_session_id) ||
      seenThread.has(thread.chat_thread_id) ||
      seenSession.has(thread.chat_surface_session_id) ||
      (receipt === null) !== (thread.content_receipt_digest === null) ||
      (receipt !== null &&
        (!validReceipt(receipt) ||
          digest(receipt) !== thread.content_receipt_digest ||
          receipt.chatThreadId !== thread.chat_thread_id ||
          receipt.chatSurfaceSessionId !== thread.chat_surface_session_id ||
          receipt.companionId !== p.companion_id ||
          receipt.continuityId !== p.continuity_id)) ||
      session.state !==
        (thread.chat_surface_session_id === selected.chat_surface_session_id
          ? chatRuntimeState !== null
            ? chatRuntimeState === "recovery_required"
              ? "recovery_required"
              : chatRuntimeState === "closed"
                ? "ended"
                : chatRuntimeState === "active"
                  ? "active"
                  : "suspended"
            : "active"
          : "suspended")
    )
      throw new Error("production_store_materialization_invalid");
    seenThread.add(thread.chat_thread_id);
    seenSession.add(thread.chat_surface_session_id);
  }
  for (const event of events)
    if (
      event.continuity_id !== p.continuity_id ||
      event.type !== "chat_registered" ||
      event.surface !== "chat" ||
      !knownSessions.has(event.session_id) ||
      event.occurred_at_ms !== 0
    )
      throw new Error("production_store_materialization_invalid");
  const commands = db
    .prepare("SELECT * FROM production_continuity_command WHERE continuity_id=?")
    .all(p.continuity_id) as any[];
  if (
    !commands.length ||
    new Set(commands.map((row) => row.operation_id)).size !== commands.length ||
    commands.some(
      (row) =>
        !safeId(row.operation_id) ||
        !["register_chat", "verify_chat_content", "select_chat"].includes(row.command_kind) ||
        parse(row.payload_json) === null ||
        canonical(parse(row.payload_json)) !== row.payload_json ||
        row.payload_digest !== digest(parse(row.payload_json)) ||
        !validChatReadback(parse(row.response_json)) ||
        row.response_json !== canonical(parse(row.response_json)) ||
        row.response_digest !== digest(parse(row.response_json)) ||
        row.committed_vector_json !== canonical(parse(row.response_json).vector),
    )
  )
    throw new Error("production_store_materialization_invalid");
  validateV35ChatCommandTrail(saga, p, threads, events, selection, commands);
}

type V35TrailThread = {
  chatThreadId: string;
  chatSurfaceSessionId: string;
  receipt: TavernExactContentReceipt | null;
};

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}
function sameSagaVector(left: SagaVector, right: SagaVector): boolean {
  return (
    left.partitionRevision === right.partitionRevision &&
    left.fenceEpoch === right.fenceEpoch &&
    left.selectionRevision === right.selectionRevision
  );
}
/**
 * Replays only the v37 Chat command ledger; Game transitions may create partition/fence gaps, never
 * selection gaps.
 *
 * ADR-0011: the trail used to model a Chat lifecycle as well. It models content now, because content is
 * what the selection is admitted against: `register_chat` creates a Chat with no receipt,
 * `verify_chat_content` attaches one, and `select_chat` may only name a Chat that already carries one.
 */
function validateV35ChatCommandTrail(
  saga: any,
  partition: any,
  threads: any[],
  events: any[],
  selection: any[],
  commands: any[],
): void {
  const initialReceipt = parse(saga.receipt_json) as TavernExactContentReceipt | null;
  if (
    !validReceipt(initialReceipt) ||
    initialReceipt.chatThreadId !== saga.chat_thread_id ||
    initialReceipt.chatSurfaceSessionId !== saga.chat_surface_session_id
  )
    throw new Error("production_store_materialization_invalid");
  const model = new Map<string, V35TrailThread>();
  model.set(saga.chat_surface_session_id, {
    chatThreadId: saga.chat_thread_id,
    chatSurfaceSessionId: saga.chat_surface_session_id,
    receipt: initialReceipt,
  });
  let active: Readonly<{ chatThreadId: string; chatSurfaceSessionId: string; selectionRevision: number }> =
    Object.freeze({
      chatThreadId: saga.chat_thread_id as string,
      chatSurfaceSessionId: saga.chat_surface_session_id as string,
      selectionRevision: 1,
    });
  let previous: SagaVector | null = null;
  const seenExpected = new Set<string>();
  const ordered = commands
    .map((row) =>
      Object.freeze({
        row,
        request: parse(row.payload_json) as Record<string, unknown>,
        response: parse(row.response_json) as ProductionChatCommandReadback,
      }),
    )
    .sort(
      (left, right) =>
        ((left.request?.expected as SagaVector | undefined)?.partitionRevision ?? -1) -
        ((right.request?.expected as SagaVector | undefined)?.partitionRevision ?? -1),
    );
  for (const { row, request, response } of ordered) {
    if (!request || typeof request !== "object" || !response || typeof response !== "object")
      throw new Error("production_store_materialization_invalid");
    const kind = row.command_kind as ProductionChatCommandReadback["kind"],
      expected = request.expected as SagaVector;
    const baseKeys = ["kind", "operationId", "chatThreadId", "chatSurfaceSessionId", "expected", "receipt"];
    if (
      !exactKeys(request, baseKeys) ||
      request.kind !== kind ||
      request.operationId !== row.operation_id ||
      !safeId(request.operationId) ||
      !safeId(request.chatThreadId) ||
      !safeId(request.chatSurfaceSessionId) ||
      !validVector(expected) ||
      expected.partitionRevision !== expected.fenceEpoch ||
      expected.selectionRevision !== active.selectionRevision ||
      !sameSagaVector(response.vector, {
        partitionRevision: expected.partitionRevision + 1,
        fenceEpoch: expected.fenceEpoch + 1,
        selectionRevision: expected.selectionRevision + (kind === "select_chat" ? 1 : 0),
      }) ||
      response.operationId !== row.operation_id ||
      response.kind !== kind ||
      response.chatThreadId !== request.chatThreadId ||
      response.chatSurfaceSessionId !== request.chatSurfaceSessionId
    )
      throw new Error("production_store_materialization_invalid");
    const expectedKey = canonical(expected);
    if (seenExpected.has(expectedKey)) throw new Error("production_store_materialization_invalid");
    seenExpected.add(expectedKey);
    if (
      previous !== null &&
      (expected.partitionRevision < previous.partitionRevision || expected.fenceEpoch < previous.fenceEpoch)
    )
      throw new Error("production_store_materialization_invalid");
    if (
      previous !== null &&
      (expected.partitionRevision === previous.partitionRevision || expected.fenceEpoch === previous.fenceEpoch) &&
      !sameSagaVector(expected, previous)
    )
      throw new Error("production_store_materialization_invalid");
    if (
      previous === null &&
      (expected.partitionRevision < 5 || expected.fenceEpoch < 5 || expected.selectionRevision !== 1)
    )
      throw new Error("production_store_materialization_invalid");
    const known = model.get(request.chatSurfaceSessionId as string);
    if (kind === "register_chat") {
      if (
        request.receipt !== null ||
        known ||
        [...model.values()].some((thread) => thread.chatThreadId === request.chatThreadId)
      )
        throw new Error("production_store_materialization_invalid");
      model.set(request.chatSurfaceSessionId as string, {
        chatThreadId: request.chatThreadId as string,
        chatSurfaceSessionId: request.chatSurfaceSessionId as string,
        receipt: null,
      });
    } else if (kind === "verify_chat_content") {
      const receipt = request.receipt as TavernExactContentReceipt;
      if (
        !known ||
        known.receipt !== null ||
        !validReceipt(receipt) ||
        receipt.chatThreadId !== known.chatThreadId ||
        receipt.chatSurfaceSessionId !== known.chatSurfaceSessionId ||
        receipt.continuityId !== partition.continuity_id ||
        receipt.companionId !== partition.companion_id
      )
        throw new Error("production_store_materialization_invalid");
      known.receipt = receipt;
    } else {
      if (request.receipt !== null || !known || known.receipt === null)
        throw new Error("production_store_materialization_invalid");
      active = Object.freeze({
        chatThreadId: known.chatThreadId,
        chatSurfaceSessionId: known.chatSurfaceSessionId,
        selectionRevision: expected.selectionRevision + 1,
      });
    }
    if (
      (response.activeSelection === null) !== false ||
      response.activeSelection.chatThreadId !== active.chatThreadId ||
      response.activeSelection.chatSurfaceSessionId !== active.chatSurfaceSessionId ||
      response.activeSelection.selectionRevision !== active.selectionRevision
    )
      throw new Error("production_store_materialization_invalid");
    previous = response.vector;
  }
  if (
    !previous ||
    partition.partition_revision < previous.partitionRevision ||
    partition.fence_epoch < previous.fenceEpoch ||
    partition.selection_revision !== active.selectionRevision ||
    selection[0].chat_thread_id !== active.chatThreadId ||
    selection[0].chat_surface_session_id !== active.chatSurfaceSessionId
  )
    throw new Error("production_store_materialization_invalid");
  const eventSessions = new Set<string>();
  for (const event of events) {
    if (!safeId(event.event_id) || eventSessions.has(event.session_id) || !model.has(event.session_id))
      throw new Error("production_store_materialization_invalid");
    eventSessions.add(event.session_id);
  }
  if (model.size !== threads.length || eventSessions.size !== model.size)
    throw new Error("production_store_materialization_invalid");
  for (const thread of threads) {
    const expected = model.get(thread.chat_surface_session_id);
    if (
      !expected ||
      thread.chat_thread_id !== expected.chatThreadId ||
      (expected.receipt === null) !== (thread.content_receipt_json === null) ||
      (expected.receipt !== null &&
        (thread.content_receipt_json !== canonical(expected.receipt) ||
          thread.content_receipt_digest !== digest(expected.receipt)))
    )
      throw new Error("production_store_materialization_invalid");
  }
}

function validChatRuntimeOwner(value: unknown): value is ProductionChatRuntimeOwner {
  return validGameOwner(value);
}
function validChatRuntimeRequest(input: unknown): input is ProductionChatRuntimeRequest {
  return validChatRuntimeRequestRecord(input, validVector);
}
function validChatRuntimeTeardownRequest(input: unknown): input is ProductionChatRuntimeTeardownRequest {
  if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype) return false;
  const value = input as ProductionChatRuntimeTeardownRequest;
  return (
    validPrincipal(value.principal) &&
    safeId(value.operationId) &&
    safeId(value.requestId) &&
    safeId(value.bootstrapOperationId) &&
    safeId(value.chatThreadId) &&
    safeId(value.chatSurfaceSessionId) &&
    sha(value.runtimeBindingDigest) &&
    validChatRuntimeOwner(value.owner) &&
    Number.isSafeInteger(value.deadlineAtMs) &&
    value.deadlineAtMs >= 0 &&
    validVector(value.expected)
  );
}
function canonicalChatRuntimeTeardownRequest(input: ProductionChatRuntimeTeardownRequest): string {
  return canonical({
    principal: input.principal,
    operationId: input.operationId,
    requestId: input.requestId,
    bootstrapOperationId: input.bootstrapOperationId,
    chatThreadId: input.chatThreadId,
    chatSurfaceSessionId: input.chatSurfaceSessionId,
    runtimeBindingDigest: input.runtimeBindingDigest,
    owner: input.owner,
    deadlineAtMs: input.deadlineAtMs,
    expected: input.expected,
  });
}
function canonicalValidChatRuntimeTeardownRequest(input: unknown): input is ProductionChatRuntimeTeardownRequest {
  if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype) return false;
  const value = input as Record<string, unknown>;
  const keys = [
    "principal",
    "operationId",
    "requestId",
    "bootstrapOperationId",
    "chatThreadId",
    "chatSurfaceSessionId",
    "runtimeBindingDigest",
    "owner",
    "deadlineAtMs",
    "expected",
  ];
  return (
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key)) &&
    validChatRuntimeTeardownRequest(input)
  );
}
function validChatRuntimeRequestRecord(
  input: unknown,
  vectorValidator: (value: unknown) => value is SagaVector,
): input is ProductionChatRuntimeRequest {
  if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype) return false;
  const value = input as ProductionChatRuntimeRequest;
  return (
    validPrincipal(value.principal) &&
    safeId(value.operationId) &&
    safeId(value.requestId) &&
    safeId(value.chatThreadId) &&
    safeId(value.chatSurfaceSessionId) &&
    sha(value.runtimeBindingDigest) &&
    validChatRuntimeOwner(value.owner) &&
    Number.isSafeInteger(value.deadlineAtMs) &&
    value.deadlineAtMs >= 0 &&
    vectorValidator(value.expected)
  );
}

function canonicalValidChatRuntimeRequest(input: unknown): input is ProductionChatRuntimeRequest {
  if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype) return false;
  const value = input as Record<string, unknown>;
  const keys = [
    "principal",
    "operationId",
    "requestId",
    "chatThreadId",
    "chatSurfaceSessionId",
    "runtimeBindingDigest",
    "owner",
    "deadlineAtMs",
    "expected",
  ];
  return (
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key)) &&
    validChatRuntimeRequest(input)
  );
}
function canonicalChatRuntimeRequest(input: ProductionChatRuntimeRequest): string {
  return canonical({
    principal: input.principal,
    operationId: input.operationId,
    requestId: input.requestId,
    chatThreadId: input.chatThreadId,
    chatSurfaceSessionId: input.chatSurfaceSessionId,
    runtimeBindingDigest: input.runtimeBindingDigest,
    owner: input.owner,
    deadlineAtMs: input.deadlineAtMs,
    expected: input.expected,
  });
}
function chatRuntimeTeardownReadback(db: DatabaseSync, row: any): ProductionChatRuntimeTeardownReadback {
  const request = parse(row.request_json) as ProductionChatRuntimeTeardownRequest | null;
  const receipt =
    row.receipt_json === null ? null : (parse(row.receipt_json) as ProductionChatRuntimeTeardownReceipt | null);
  if (!request || !["pending", "terminal", "recovery_required"].includes(row.status))
    throw new Error("production_store_materialization_invalid");
  return Object.freeze({
    operationId: row.operation_id,
    requestId: row.request_id,
    bootstrapOperationId: row.bootstrap_operation_id,
    chatThreadId: row.chat_thread_id,
    chatSurfaceSessionId: row.chat_surface_session_id,
    status: row.status,
    runtimeState: row.status === "pending" ? "pending" : row.status === "terminal" ? "closed" : "recovery_required",
    vector: Object.freeze(sagaVector(db)),
    receipt,
    recoveryReason: row.recovery_reason ?? null,
  });
}
function chatRuntimeTeardownPermitFrom(row: any): ProductionChatRuntimeTeardownPermit {
  const request = parse(row.request_json) as ProductionChatRuntimeTeardownRequest | null;
  if (!request) throw new Error("production_store_materialization_invalid");
  return Object.freeze({
    ...request,
    payloadDigest: row.payload_digest,
    fenceToken: row.fence_token,
    prepared: Object.freeze(parse(row.prepared_vector_json)),
  });
}
function validChatRuntimeTeardownPermit(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  permit: ProductionChatRuntimeTeardownPermit,
): any | null {
  if (
    !permit ||
    !canonicalValidChatRuntimeTeardownRequest({
      principal: permit.principal,
      operationId: permit.operationId,
      requestId: permit.requestId,
      bootstrapOperationId: permit.bootstrapOperationId,
      chatThreadId: permit.chatThreadId,
      chatSurfaceSessionId: permit.chatSurfaceSessionId,
      runtimeBindingDigest: permit.runtimeBindingDigest,
      owner: permit.owner,
      deadlineAtMs: permit.deadlineAtMs,
      expected: permit.expected,
    }) ||
    !validStoredVector(permit.prepared) ||
    !sha(permit.payloadDigest) ||
    !validFenceToken(permit.fenceToken)
  )
    return null;
  try {
    validateGamePrincipal(bootstrap, permit.principal);
  } catch {
    return null;
  }
  const requestJson = canonicalChatRuntimeTeardownRequest(permit);
  const row = db
    .prepare("SELECT * FROM production_chat_runtime_teardown_intent WHERE continuity_id=? AND operation_id=?")
    .get(permit.principal.continuityId, permit.operationId) as any;
  return row &&
    row.payload_digest === permit.payloadDigest &&
    row.request_json === requestJson &&
    row.request_id === permit.requestId &&
    row.bootstrap_operation_id === permit.bootstrapOperationId &&
    row.chat_thread_id === permit.chatThreadId &&
    row.chat_surface_session_id === permit.chatSurfaceSessionId &&
    row.runtime_binding_digest === permit.runtimeBindingDigest &&
    row.owner_json === canonical(permit.owner) &&
    row.fence_token === permit.fenceToken &&
    row.deadline_at_ms === permit.deadlineAtMs &&
    row.prepared_vector_json === canonical(permit.prepared)
    ? row
    : null;
}
function chatRuntimeReadback(db: DatabaseSync, row: any): ProductionChatRuntimeReadback {
  const request = parse(row.request_json) as ProductionChatRuntimeRequest | null;
  const receipt = row.receipt_json === null ? null : (parse(row.receipt_json) as ProductionChatRuntimeReceipt | null);
  if (!request || !["pending", "terminal", "recovery_required"].includes(row.status))
    throw new Error("production_store_materialization_invalid");
  return Object.freeze({
    operationId: row.operation_id,
    requestId: row.request_id,
    chatThreadId: row.chat_thread_id,
    chatSurfaceSessionId: row.chat_surface_session_id,
    status: row.status,
    runtimeState: row.status === "pending" ? "pending" : row.status === "terminal" ? "active" : "recovery_required",
    vector: Object.freeze(sagaVector(db)),
    receipt,
    recoveryReason: row.recovery_reason ?? null,
  });
}
function chatRuntimePermitFrom(row: any): ProductionChatRuntimePermit {
  const request = parse(row.request_json) as ProductionChatRuntimeRequest | null;
  if (!request) throw new Error("production_store_materialization_invalid");
  return Object.freeze({
    ...request,
    payloadDigest: row.payload_digest,
    fenceToken: row.fence_token,
    prepared: Object.freeze(parse(row.prepared_vector_json)),
  });
}
function validChatRuntimePermit(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  permit: ProductionChatRuntimePermit,
): any | null {
  if (
    !permit ||
    !canonicalValidChatRuntimeRequest({
      principal: permit.principal,
      operationId: permit.operationId,
      requestId: permit.requestId,
      chatThreadId: permit.chatThreadId,
      chatSurfaceSessionId: permit.chatSurfaceSessionId,
      runtimeBindingDigest: permit.runtimeBindingDigest,
      owner: permit.owner,
      deadlineAtMs: permit.deadlineAtMs,
      expected: permit.expected,
    }) ||
    !validStoredVector(permit.prepared) ||
    !sha(permit.payloadDigest) ||
    !validFenceToken(permit.fenceToken)
  )
    return null;
  try {
    validateGamePrincipal(bootstrap, permit.principal);
  } catch {
    return null;
  }
  const row = db
    .prepare("SELECT * FROM production_chat_runtime_intent WHERE continuity_id=? AND operation_id=?")
    .get(permit.principal.continuityId, permit.operationId) as any;
  return row &&
    row.payload_digest === permit.payloadDigest &&
    row.request_json ===
      canonicalChatRuntimeRequest({
        principal: permit.principal,
        operationId: permit.operationId,
        requestId: permit.requestId,
        chatThreadId: permit.chatThreadId,
        chatSurfaceSessionId: permit.chatSurfaceSessionId,
        runtimeBindingDigest: permit.runtimeBindingDigest,
        owner: permit.owner,
        deadlineAtMs: permit.deadlineAtMs,
        expected: permit.expected,
      }) &&
    row.fence_token === permit.fenceToken &&
    row.deadline_at_ms === permit.deadlineAtMs &&
    row.prepared_vector_json === canonical(permit.prepared)
    ? row
    : null;
}
function chatRuntimeReceiptMatches(
  row: any,
  receipt: unknown,
  kind: "chat_runtime_bootstrapped" | "chat_runtime_recovery_completed" = "chat_runtime_bootstrapped",
  mode: "live" | "persisted" = "live",
): receipt is ProductionChatRuntimeReceipt | ProductionChatRuntimeRecoveryReceipt {
  const request = parse(row.request_json) as ProductionChatRuntimeRequest | null;
  const keys = [
    "kind",
    "operationId",
    "requestId",
    "chatThreadId",
    "chatSurfaceSessionId",
    "runtimeBindingDigest",
    "owner",
    "fenceToken",
    "occurredAtMs",
  ];
  const exactReceiptObject = mode === "live" ? exactFrozenPlainDataObject : exactDataObject;
  if (!request || !exactReceiptObject(receipt, keys) || !validFenceToken(row.fence_token)) return false;
  const value = receipt as ProductionChatRuntimeReceipt | ProductionChatRuntimeRecoveryReceipt;
  // The terminal receipt is JSON-persisted. Its nested owner is therefore
  // reconstructed as a writable exact data record during readback even though
  // the live ingress receipt and nested owner were both frozen before commit.
  const exactOwnerObject = mode === "live" ? exactFrozenPlainDataObject : exactDataObject;
  return (
    exactOwnerObject(value.owner, ["ownerToken", "runtimeInstanceId", "ownerPid", "ownerProcessStartIdentity"]) &&
    value.kind === kind &&
    value.operationId === row.operation_id &&
    value.requestId === row.request_id &&
    value.chatThreadId === row.chat_thread_id &&
    value.chatSurfaceSessionId === row.chat_surface_session_id &&
    value.runtimeBindingDigest === request.runtimeBindingDigest &&
    canonical(value.owner) === row.owner_json &&
    value.fenceToken === row.fence_token &&
    Number.isSafeInteger(value.occurredAtMs) &&
    value.occurredAtMs >= row.prepared_at_ms &&
    (kind === "chat_runtime_recovery_completed" || value.occurredAtMs <= row.deadline_at_ms)
  );
}
function transitionChatRuntimeToRecovery(
  db: DatabaseSync,
  row: any,
  reason: ProductionChatRuntimeReadback["recoveryReason"],
): any {
  if (!reason) throw new Error("chat_runtime_recovery_reason_invalid");
  db.prepare(
    "UPDATE production_chat_runtime_intent SET status='recovery_required',recovery_reason=? WHERE continuity_id=? AND operation_id=?",
  ).run(reason, row.continuity_id, row.operation_id);
  db.prepare(
    "UPDATE production_surface_session SET state='recovery_required' WHERE session_id=? AND surface='chat'",
  ).run(row.chat_surface_session_id);
  db.prepare(
    "UPDATE production_partition SET partition_revision=partition_revision+1,fence_epoch=fence_epoch+1 WHERE singleton=1",
  ).run();
  return db
    .prepare("SELECT * FROM production_chat_runtime_intent WHERE continuity_id=? AND operation_id=?")
    .get(row.continuity_id, row.operation_id);
}
/**
 * Settles a Chat runtime bootstrapping cycle its owner died inside, from the durable row that owner left:
 * the permit - fence token, prepared vector, request - comes from the row, so this cannot settle an
 * operation the caller never prepared.
 *
 * `pending` and `recovery_required` are one obligation seen twice: the first is the process dying between
 * the prepare and the commit, the second is this protocol's own failure exits (`deadline_expired`,
 * `receipt_invalid`, `revision_conflict`, `effect_failed`) over the same prepared effect. Neither is
 * retried - the effect ran in a process that is gone - so both are recorded terminal with a recovery
 * receipt, the way the Game half admits a close that is still `pending` (`owesDeadOwnerRecovery`).
 *
 * Restoring the Chat's surface to `active` is read from the durable truth rather than assumed: every Chat
 * command is refused while an intent is live (`rejectChatRuntimeTransition`), so the selection cannot have
 * moved off this Chat, and the materialization validator requires the selected session to be exactly
 * `active` once no live intent remains.
 */
function recoverChatRuntime(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatRuntimeRecoveryInput,
): ProductionChatRuntimeReadback {
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    if (!productionChatRuntimeRecoveryProofs.has(input.proof as object) || input.proof.proof !== "proven_dead")
      throw new Error("chat_runtime_recovery_proof_invalid");
    const row = validChatRuntimePermit(db, bootstrap, input.permit);
    if (!row || canonical(input.proof.owner) !== row.owner_json) throw new Error("chat_runtime_recovery_proof_invalid");
    if (row.status === "terminal") {
      const stored = parse(row.receipt_json);
      if (!stored || digest(stored) !== digest(input.receipt) || stored.kind !== "chat_runtime_recovery_completed")
        throw new Error("chat_runtime_permit_conflict");
      return chatRuntimeReadback(db, row);
    }
    if (row.status !== "pending" && row.status !== "recovery_required")
      throw new Error("chat_runtime_recovery_proof_invalid");
    if (!chatRuntimeReceiptMatches(row, input.receipt, "chat_runtime_recovery_completed"))
      throw new Error("chat_runtime_receipt_invalid");
    db.prepare("UPDATE production_surface_session SET state='active' WHERE session_id=? AND surface='chat'").run(
      row.chat_surface_session_id,
    );
    db.prepare(
      "UPDATE production_partition SET partition_revision=partition_revision+1,fence_epoch=fence_epoch+1 WHERE singleton=1",
    ).run();
    const committed = sagaVector(db);
    db.prepare(
      "UPDATE production_chat_runtime_intent SET status='terminal',recovery_reason=NULL,committed_vector_json=?,receipt_json=?,receipt_digest=? WHERE continuity_id=? AND operation_id=?",
    ).run(canonical(committed), canonical(input.receipt), digest(input.receipt), row.continuity_id, row.operation_id);
    return chatRuntimeReadback(
      db,
      db
        .prepare("SELECT * FROM production_chat_runtime_intent WHERE continuity_id=? AND operation_id=?")
        .get(row.continuity_id, row.operation_id),
    );
  });
}
function prepareChatRuntime(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatRuntimeRequest,
  nowMs: () => number,
): ProductionChatRuntimePrepareOutcome {
  if (!validChatRuntimeRequest(input)) throw new Error("invalid_chat_runtime_operation");
  if (nowMs() >= input.deadlineAtMs) throw new Error("chat_runtime_deadline_expired");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    const requestJson = canonicalChatRuntimeRequest(input),
      payloadDigest = digest(JSON.parse(requestJson)),
      old = db
        .prepare("SELECT * FROM production_chat_runtime_intent WHERE continuity_id=? AND operation_id=?")
        .get(input.principal.continuityId, input.operationId) as any;
    if (old) {
      if (
        old.payload_digest !== payloadDigest ||
        old.request_json !== requestJson ||
        old.request_id !== input.requestId
      )
        throw new Error("chat_runtime_operation_conflict");
      return Object.freeze({
        outcome:
          old.status === "pending" ? "effect_pending" : old.status === "terminal" ? "completed" : "recovery_required",
        permit: old.status === "pending" ? chatRuntimePermitFrom(old) : null,
        readback: chatRuntimeReadback(db, old),
      });
    }
    rejectChatRuntimeTransition(db);
    const p = sagaVector(db);
    if (canonical(p) !== canonical(input.expected)) throw new Error("chat_runtime_vector_conflict");
    requireChatRuntimeSuccessorAdmission(db, input);
    const selection = selectedReadback(db);
    const thread = db
      .prepare(
        "SELECT * FROM production_continuity_thread WHERE continuity_id=? AND chat_surface_session_id=? AND chat_thread_id=?",
      )
      .get(input.principal.continuityId, input.chatSurfaceSessionId, input.chatThreadId) as any;
    if (
      !selection ||
      selection.chatSurfaceSessionId !== input.chatSurfaceSessionId ||
      selection.chatThreadId !== input.chatThreadId ||
      selection.selectionRevision !== input.expected.selectionRevision ||
      !thread ||
      thread.content_receipt_json === null ||
      thread.content_receipt_digest === null
    )
      throw new Error("chat_runtime_origin_conflict");
    const fenceToken = randomUUID().replaceAll("-", "");
    db.prepare("UPDATE production_surface_session SET state='suspended' WHERE session_id=? AND surface='chat'").run(
      input.chatSurfaceSessionId,
    );
    db.prepare(
      "UPDATE production_partition SET partition_revision=partition_revision+1,fence_epoch=fence_epoch+1 WHERE singleton=1",
    ).run();
    const prepared = sagaVector(db);
    const preparedAtMs = nowMs();
    if (preparedAtMs >= input.deadlineAtMs) throw new Error("chat_runtime_deadline_expired");
    db.prepare(
      "INSERT INTO production_chat_runtime_intent(continuity_id,operation_id,request_id,chat_surface_session_id,chat_thread_id,payload_digest,request_json,status,runtime_binding_digest,owner_json,fence_token,deadline_at_ms,prepared_at_ms,prepared_vector_json,committed_vector_json,receipt_json,receipt_digest,recovery_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      input.principal.continuityId,
      input.operationId,
      input.requestId,
      input.chatSurfaceSessionId,
      input.chatThreadId,
      payloadDigest,
      requestJson,
      "pending",
      input.runtimeBindingDigest,
      canonical(input.owner),
      fenceToken,
      input.deadlineAtMs,
      preparedAtMs,
      canonical(prepared),
      null,
      null,
      null,
      null,
    );
    const row = db
      .prepare("SELECT * FROM production_chat_runtime_intent WHERE continuity_id=? AND operation_id=?")
      .get(input.principal.continuityId, input.operationId) as any;
    return Object.freeze({
      outcome: "effect_owned" as const,
      permit: chatRuntimePermitFrom(row),
      readback: chatRuntimeReadback(db, row),
    });
  });
}
function commitChatRuntime(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatRuntimeTerminalInput,
  nowMs: () => number,
): ProductionChatRuntimeReadback {
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    const row = validChatRuntimePermit(db, bootstrap, input.permit);
    if (!row) throw new Error("chat_runtime_permit_conflict");
    if (row.status === "terminal") {
      const stored = parse(row.receipt_json);
      if (!stored || digest(stored) !== digest(input.receipt)) throw new Error("chat_runtime_permit_conflict");
      return chatRuntimeReadback(db, row);
    }
    if (row.status !== "pending") throw new Error("chat_runtime_permit_conflict");
    if (nowMs() >= row.deadline_at_ms)
      return chatRuntimeReadback(db, transitionChatRuntimeToRecovery(db, row, "deadline_expired"));
    if (!chatRuntimeReceiptMatches(row, input.receipt))
      return chatRuntimeReadback(db, transitionChatRuntimeToRecovery(db, row, "receipt_invalid"));
    if (canonical(sagaVector(db)) !== row.prepared_vector_json)
      return chatRuntimeReadback(db, transitionChatRuntimeToRecovery(db, row, "revision_conflict"));
    db.prepare("UPDATE production_surface_session SET state='active' WHERE session_id=? AND surface='chat'").run(
      row.chat_surface_session_id,
    );
    db.prepare(
      "UPDATE production_partition SET partition_revision=partition_revision+1,fence_epoch=fence_epoch+1 WHERE singleton=1",
    ).run();
    const committed = sagaVector(db);
    db.prepare(
      "UPDATE production_chat_runtime_intent SET status='terminal',committed_vector_json=?,receipt_json=?,receipt_digest=? WHERE continuity_id=? AND operation_id=?",
    ).run(canonical(committed), canonical(input.receipt), digest(input.receipt), row.continuity_id, row.operation_id);
    return chatRuntimeReadback(
      db,
      db
        .prepare("SELECT * FROM production_chat_runtime_intent WHERE continuity_id=? AND operation_id=?")
        .get(row.continuity_id, row.operation_id),
    );
  });
}
function prepareChatRuntimeTeardown(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatRuntimeTeardownRequest,
  nowMs: () => number,
): ProductionChatRuntimeTeardownPrepareOutcome {
  if (!validChatRuntimeTeardownRequest(input)) throw new Error("invalid_chat_runtime_teardown_operation");
  if (nowMs() >= input.deadlineAtMs) throw new Error("chat_runtime_teardown_deadline_expired");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    const requestJson = canonicalChatRuntimeTeardownRequest(input),
      payloadDigest = digest(JSON.parse(requestJson)),
      old = db
        .prepare("SELECT * FROM production_chat_runtime_teardown_intent WHERE continuity_id=? AND operation_id=?")
        .get(input.principal.continuityId, input.operationId) as any;
    if (old) {
      if (
        old.payload_digest !== payloadDigest ||
        old.request_json !== requestJson ||
        old.request_id !== input.requestId
      )
        throw new Error("chat_runtime_teardown_operation_conflict");
      return Object.freeze({
        outcome:
          old.status === "pending"
            ? ("effect_pending" as const)
            : old.status === "terminal"
              ? ("completed" as const)
              : ("recovery_required" as const),
        permit: old.status === "pending" ? chatRuntimeTeardownPermitFrom(old) : null,
        readback: chatRuntimeTeardownReadback(db, old),
      });
    }
    rejectChatRuntimeTransition(db);
    const predecessor = db
      .prepare("SELECT * FROM production_chat_runtime_intent WHERE continuity_id=? AND operation_id=?")
      .get(input.principal.continuityId, input.bootstrapOperationId) as any;
    if (
      !predecessor ||
      predecessor.status !== "terminal" ||
      predecessor.chat_thread_id !== input.chatThreadId ||
      predecessor.chat_surface_session_id !== input.chatSurfaceSessionId ||
      predecessor.runtime_binding_digest !== input.runtimeBindingDigest ||
      predecessor.owner_json !== canonical(input.owner) ||
      !predecessor.receipt_json ||
      !["chat_runtime_bootstrapped", "chat_runtime_recovery_completed"].includes(parse(predecessor.receipt_json)?.kind)
    )
      throw new Error("chat_runtime_teardown_predecessor_invalid");
    if (
      db
        .prepare(
          "SELECT 1 FROM production_chat_runtime_teardown_intent WHERE continuity_id=? AND bootstrap_operation_id=?",
        )
        .get(input.principal.continuityId, input.bootstrapOperationId)
    )
      throw new Error("chat_runtime_teardown_operation_conflict");
    const p = sagaVector(db);
    if (
      canonical(p) !== canonical(input.expected) ||
      canonical(parse(predecessor.committed_vector_json)) !== canonical(input.expected)
    )
      throw new Error("chat_runtime_teardown_vector_conflict");
    const session = db
      .prepare("SELECT state FROM production_surface_session WHERE session_id=? AND surface='chat'")
      .get(input.chatSurfaceSessionId) as any;
    if (!session || session.state !== "active") throw new Error("chat_runtime_teardown_origin_invalid");
    db.prepare("UPDATE production_surface_session SET state='suspended' WHERE session_id=? AND surface='chat'").run(
      input.chatSurfaceSessionId,
    );
    db.prepare(
      "UPDATE production_partition SET partition_revision=partition_revision+1,fence_epoch=fence_epoch+1 WHERE singleton=1",
    ).run();
    const prepared = sagaVector(db),
      preparedAtMs = nowMs();
    if (preparedAtMs >= input.deadlineAtMs) throw new Error("chat_runtime_teardown_deadline_expired");
    const fenceToken = randomUUID().replaceAll("-", "");
    db.prepare(
      "INSERT INTO production_chat_runtime_teardown_intent(continuity_id,operation_id,request_id,bootstrap_operation_id,chat_surface_session_id,chat_thread_id,payload_digest,request_json,status,runtime_binding_digest,owner_json,fence_token,deadline_at_ms,prepared_at_ms,prepared_vector_json,committed_vector_json,receipt_json,receipt_digest,recovery_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      input.principal.continuityId,
      input.operationId,
      input.requestId,
      input.bootstrapOperationId,
      input.chatSurfaceSessionId,
      input.chatThreadId,
      payloadDigest,
      requestJson,
      "pending",
      input.runtimeBindingDigest,
      canonical(input.owner),
      fenceToken,
      input.deadlineAtMs,
      preparedAtMs,
      canonical(prepared),
      null,
      null,
      null,
      null,
    );
    const row = db
      .prepare("SELECT * FROM production_chat_runtime_teardown_intent WHERE continuity_id=? AND operation_id=?")
      .get(input.principal.continuityId, input.operationId) as any;
    return Object.freeze({
      outcome: "effect_owned" as const,
      permit: chatRuntimeTeardownPermitFrom(row),
      readback: chatRuntimeTeardownReadback(db, row),
    });
  });
}
function transitionChatRuntimeTeardownToRecovery(
  db: DatabaseSync,
  row: any,
  reason: Extract<
    ProductionChatRuntimeTeardownReadback["recoveryReason"],
    "effect_failed" | "receipt_invalid" | "deadline_expired"
  >,
  nowMs: () => number,
): any {
  if (canonical(sagaVector(db)) !== row.prepared_vector_json)
    throw new Error("chat_runtime_teardown_revision_conflict");
  db.prepare(
    "UPDATE production_chat_runtime_teardown_intent SET status='recovery_required',recovery_reason=? WHERE continuity_id=? AND operation_id=?",
  ).run(reason, row.continuity_id, row.operation_id);
  db.prepare(
    "UPDATE production_surface_session SET state='recovery_required',updated_at_ms=? WHERE session_id=? AND surface='chat'",
  ).run(nowMs(), row.chat_surface_session_id);
  db.prepare(
    "UPDATE production_partition SET partition_revision=partition_revision+1,fence_epoch=fence_epoch+1 WHERE singleton=1",
  ).run();
  return db
    .prepare("SELECT * FROM production_chat_runtime_teardown_intent WHERE continuity_id=? AND operation_id=?")
    .get(row.continuity_id, row.operation_id);
}
function commitChatRuntimeTeardown(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatRuntimeTeardownTerminalInput,
  nowMs: () => number,
): ProductionChatRuntimeTeardownReadback {
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    const row = validChatRuntimeTeardownPermit(db, bootstrap, input.permit);
    if (!row) throw new Error("chat_runtime_teardown_permit_conflict");
    if (row.status === "terminal") {
      const stored = parse(row.receipt_json);
      if (!stored || digest(stored) !== digest(input.receipt)) throw new Error("chat_runtime_teardown_permit_conflict");
      return chatRuntimeTeardownReadback(db, row);
    }
    if (row.status !== "pending") throw new Error("chat_runtime_teardown_permit_conflict");
    const currentNow = nowMs();
    if (currentNow >= row.deadline_at_ms)
      return chatRuntimeTeardownReadback(
        db,
        transitionChatRuntimeTeardownToRecovery(db, row, "deadline_expired", nowMs),
      );
    if (!teardownReceiptMatches(row, input.receipt))
      return chatRuntimeTeardownReadback(
        db,
        transitionChatRuntimeTeardownToRecovery(db, row, "receipt_invalid", nowMs),
      );
    if (canonical(sagaVector(db)) !== row.prepared_vector_json)
      throw new Error("chat_runtime_teardown_revision_conflict");
    db.prepare(
      "UPDATE production_surface_session SET state='ended',updated_at_ms=? WHERE session_id=? AND surface='chat'",
    ).run(input.receipt.occurredAtMs, row.chat_surface_session_id);
    db.prepare(
      "UPDATE production_partition SET partition_revision=partition_revision+1,fence_epoch=fence_epoch+1 WHERE singleton=1",
    ).run();
    const committed = sagaVector(db);
    db.prepare(
      "UPDATE production_chat_runtime_teardown_intent SET status='terminal',committed_vector_json=?,receipt_json=?,receipt_digest=? WHERE continuity_id=? AND operation_id=?",
    ).run(canonical(committed), canonical(input.receipt), digest(input.receipt), row.continuity_id, row.operation_id);
    return chatRuntimeTeardownReadback(
      db,
      db
        .prepare("SELECT * FROM production_chat_runtime_teardown_intent WHERE continuity_id=? AND operation_id=?")
        .get(row.continuity_id, row.operation_id),
    );
  });
}
function failChatRuntimeTeardown(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatRuntimeTeardownFailureInput,
  nowMs: () => number,
): ProductionChatRuntimeTeardownReadback {
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    const row = validChatRuntimeTeardownPermit(db, bootstrap, input.permit);
    if (!row) throw new Error("chat_runtime_teardown_permit_conflict");
    if (row.status !== "pending") return chatRuntimeTeardownReadback(db, row);
    return chatRuntimeTeardownReadback(db, transitionChatRuntimeTeardownToRecovery(db, row, "effect_failed", nowMs));
  });
}
function teardownRecoveryReceiptMatches(
  row: any,
  receipt: unknown,
  mode: "live" | "persisted" = "live",
): receipt is ProductionChatRuntimeTeardownRecoveryReceipt {
  const keys = [
    "kind",
    "operationId",
    "requestId",
    "bootstrapOperationId",
    "chatThreadId",
    "chatSurfaceSessionId",
    "runtimeBindingDigest",
    "owner",
    "fenceToken",
    "occurredAtMs",
  ];
  const exactReceiptObject = mode === "live" ? exactFrozenPlainDataObject : exactDataObject;
  if (!row || !exactReceiptObject(receipt, keys) || !validFenceToken(row.fence_token)) return false;
  const request = parse(row.request_json) as ProductionChatRuntimeTeardownRequest | null;
  const value = receipt as ProductionChatRuntimeTeardownRecoveryReceipt;
  const exactOwnerObject = mode === "live" ? exactFrozenPlainDataObject : exactDataObject;
  return (
    !!request &&
    exactOwnerObject(value.owner, ["ownerToken", "runtimeInstanceId", "ownerPid", "ownerProcessStartIdentity"]) &&
    value.kind === "chat_runtime_teardown_recovery_completed" &&
    value.operationId === row.operation_id &&
    value.requestId === row.request_id &&
    value.bootstrapOperationId === row.bootstrap_operation_id &&
    value.chatThreadId === row.chat_thread_id &&
    value.chatSurfaceSessionId === row.chat_surface_session_id &&
    value.runtimeBindingDigest === request.runtimeBindingDigest &&
    canonical(value.owner) === row.owner_json &&
    value.fenceToken === row.fence_token &&
    Number.isSafeInteger(value.occurredAtMs) &&
    value.occurredAtMs >= row.prepared_at_ms
  );
}
/**
 * The teardown half of the same settlement: `pending` and `recovery_required` are one obligation, settled
 * from the permit the dead owner's own row still holds. The vector and the surface the teardown left are
 * re-derived from that row's status instead of assumed, so a `pending` teardown is not read as if its
 * failure exit had already advanced the partition.
 */
function recoverChatRuntimeTeardown(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatRuntimeTeardownRecoveryInput,
): ProductionChatRuntimeTeardownReadback {
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    if (!productionChatRuntimeRecoveryProofs.has(input.proof as object) || input.proof.proof !== "proven_dead")
      throw new Error("chat_runtime_teardown_recovery_proof_invalid");
    const row = validChatRuntimeTeardownPermit(db, bootstrap, input.permit);
    if (!row || canonical(input.proof.owner) !== row.owner_json)
      throw new Error("chat_runtime_teardown_recovery_proof_invalid");
    if (row.status === "terminal") {
      const stored = parse(row.receipt_json);
      if (
        !stored ||
        stored.kind !== "chat_runtime_teardown_recovery_completed" ||
        digest(stored) !== digest(input.receipt)
      )
        throw new Error("chat_runtime_teardown_permit_conflict");
      return chatRuntimeTeardownReadback(db, row);
    }
    if (row.status !== "pending" && row.status !== "recovery_required")
      throw new Error("chat_runtime_teardown_recovery_proof_invalid");
    if (!teardownRecoveryReceiptMatches(row, input.receipt)) throw new Error("chat_runtime_teardown_receipt_invalid");
    // `recovery_required` was written on top of the prepared vector by this protocol's own failure exits;
    // `pending` is the process dying before its commit wrote anything. The expected vector and the surface
    // the teardown left behind therefore differ by exactly those one-time advances.
    const pending = row.status === "pending",
      prepared = parse(row.prepared_vector_json);
    if (
      canonical(sagaVector(db)) !==
      canonical({
        partitionRevision: prepared.partitionRevision + (pending ? 0 : 1),
        fenceEpoch: prepared.fenceEpoch + (pending ? 0 : 1),
        selectionRevision: prepared.selectionRevision,
      })
    )
      throw new Error("chat_runtime_teardown_revision_conflict");
    const session = db
      .prepare("SELECT state FROM production_surface_session WHERE session_id=? AND surface='chat'")
      .get(row.chat_surface_session_id) as any;
    if (!session || session.state !== (pending ? "suspended" : "recovery_required"))
      throw new Error("chat_runtime_teardown_recovery_state_invalid");
    db.prepare(
      "UPDATE production_surface_session SET state='ended',updated_at_ms=? WHERE session_id=? AND surface='chat'",
    ).run(input.receipt.occurredAtMs, row.chat_surface_session_id);
    db.prepare(
      "UPDATE production_partition SET partition_revision=partition_revision+1,fence_epoch=fence_epoch+1 WHERE singleton=1",
    ).run();
    const committed = sagaVector(db);
    db.prepare(
      "UPDATE production_chat_runtime_teardown_intent SET status='terminal',recovery_reason=NULL,committed_vector_json=?,receipt_json=?,receipt_digest=? WHERE continuity_id=? AND operation_id=?",
    ).run(canonical(committed), canonical(input.receipt), digest(input.receipt), row.continuity_id, row.operation_id);
    return chatRuntimeTeardownReadback(
      db,
      db
        .prepare("SELECT * FROM production_chat_runtime_teardown_intent WHERE continuity_id=? AND operation_id=?")
        .get(row.continuity_id, row.operation_id),
    );
  });
}
/**
 * The non-terminal statuses that owe a dead-owner settlement. Both are live intents the store refuses every
 * Chat operation for (`rejectChatRuntimeTransition`), and neither can be closed by a caller that was not the
 * process which prepared it: a commit needs the live effect's receipt, and a retry would replay a side effect
 * whose outcome nobody recorded.
 */
function owesChatRuntimeRecovery(row: any): boolean {
  return row.status === "pending" || row.status === "recovery_required";
}
function chatRuntimeRecoveryTarget(db: DatabaseSync, row: any): ProductionChatRuntimeRecoveryTarget {
  const permit = chatRuntimePermitFrom(row);
  return Object.freeze({
    kind: "bootstrap" as const,
    owner: Object.freeze({ ...permit.owner }),
    permit,
    readback: chatRuntimeReadback(db, row),
  });
}
function chatRuntimeTeardownRecoveryTarget(db: DatabaseSync, row: any): ProductionChatRuntimeRecoveryTarget {
  const permit = chatRuntimeTeardownPermitFrom(row);
  return Object.freeze({
    kind: "teardown" as const,
    owner: Object.freeze({ ...permit.owner }),
    permit,
    readback: chatRuntimeTeardownReadback(db, row),
  });
}
/**
 * Reads the one durable Chat runtime obligation this root carries right now, across both halves of the
 * runtime cycle: the intent a dead owner left `pending` or `recovery_required`, with the permit re-derived
 * from its own row so the recovery can name the exact fence token and prepared vector it settles. The
 * materialization validator admits at most one such row in total, so more than one is a corrupt root rather
 * than an order for this read to invent.
 */
function readPendingChatRuntimeRecoveryTarget(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
): ProductionChatRuntimeRecoveryTarget | null {
  return readTransaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const continuityId = bootstrap.bootstrap.principal.continuityId;
    const intents = (
      db.prepare("SELECT * FROM production_chat_runtime_intent WHERE continuity_id=?").all(continuityId) as any[]
    ).filter(owesChatRuntimeRecovery);
    const teardowns = (
      db
        .prepare("SELECT * FROM production_chat_runtime_teardown_intent WHERE continuity_id=?")
        .all(continuityId) as any[]
    ).filter(owesChatRuntimeRecovery);
    if (intents.length + teardowns.length > 1) throw new Error("chat_runtime_recovery_ambiguous");
    if (intents[0] !== undefined) return chatRuntimeRecoveryTarget(db, intents[0]);
    return teardowns[0] === undefined ? null : chatRuntimeTeardownRecoveryTarget(db, teardowns[0]);
  });
}
function failChatRuntime(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionChatRuntimeFailureInput | ProductionChatRuntimeDeadlineCancellationInput,
  nowMs: () => number,
): ProductionChatRuntimeReadback {
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    if (!isProductionChatRuntimeDeadlineCancellation(input as object) && !Object.hasOwn(input, "reason"))
      throw new Error("chat_runtime_permit_conflict");
    validateGamePrincipal(bootstrap, input.principal);
    const row = validChatRuntimePermit(db, bootstrap, input.permit);
    if (!row) throw new Error("chat_runtime_permit_conflict");
    if (!isProductionChatRuntimeDeadlineCancellation(input as object)) {
      if (!("reason" in input) || input.reason !== "effect_failed") throw new Error("chat_runtime_permit_conflict");
      if (row.status !== "pending") return chatRuntimeReadback(db, row);
      return chatRuntimeReadback(db, transitionChatRuntimeToRecovery(db, row, "effect_failed"));
    }
    if (row.status === "recovery_required") {
      if (row.recovery_reason !== "deadline_expired") throw new Error("chat_runtime_permit_conflict");
      return chatRuntimeReadback(db, row);
    }
    if (row.status !== "pending" || nowMs() < row.deadline_at_ms) throw new Error("chat_runtime_permit_conflict");
    return chatRuntimeReadback(db, transitionChatRuntimeToRecovery(db, row, "deadline_expired"));
  });
}

function teardownReceiptMatches(
  row: any,
  receipt: unknown,
  mode: "live" | "persisted" = "live",
): receipt is ProductionChatRuntimeTeardownReceipt {
  const request = parse(row.request_json) as ProductionChatRuntimeTeardownRequest | null;
  const keys = [
    "kind",
    "operationId",
    "requestId",
    "bootstrapOperationId",
    "chatThreadId",
    "chatSurfaceSessionId",
    "runtimeBindingDigest",
    "owner",
    "fenceToken",
    "occurredAtMs",
  ];
  const exactReceiptObject = mode === "live" ? exactFrozenPlainDataObject : exactDataObject;
  if (!request || !exactReceiptObject(receipt, keys) || !validFenceToken(row.fence_token)) return false;
  const value = receipt as ProductionChatRuntimeTeardownReceipt;
  const exactOwnerObject = mode === "live" ? exactFrozenPlainDataObject : exactDataObject;
  return (
    exactOwnerObject(value.owner, ["ownerToken", "runtimeInstanceId", "ownerPid", "ownerProcessStartIdentity"]) &&
    value.kind === "chat_runtime_torn_down" &&
    value.operationId === row.operation_id &&
    value.requestId === row.request_id &&
    value.bootstrapOperationId === row.bootstrap_operation_id &&
    value.chatThreadId === row.chat_thread_id &&
    value.chatSurfaceSessionId === row.chat_surface_session_id &&
    value.runtimeBindingDigest === request.runtimeBindingDigest &&
    canonical(value.owner) === row.owner_json &&
    value.fenceToken === row.fence_token &&
    Number.isSafeInteger(value.occurredAtMs) &&
    value.occurredAtMs >= row.prepared_at_ms &&
    value.occurredAtMs <= row.deadline_at_ms
  );
}
function currentChatRuntimeState(
  db: DatabaseSync,
  continuityId: string,
  intents: any[],
): "pending" | "recovery_required" | "active" | "closed" | null {
  const current = sagaVector(db);
  const live = intents.filter((row) => row.status === "pending" || row.status === "recovery_required");
  if (live.length > 1) throw new Error("production_store_materialization_invalid");
  const teardowns = db
    .prepare("SELECT * FROM production_chat_runtime_teardown_intent ORDER BY operation_id")
    .all() as any[];
  const liveTeardowns = teardowns.filter((row) => row.status === "pending" || row.status === "recovery_required");
  if (liveTeardowns.length > 1) throw new Error("production_store_materialization_invalid");
  const terminalTeardowns = teardowns.filter((row) => row.status === "terminal");
  // ADR 0009: a terminal teardown's tip is the vector its recorded command chain
  // reaches - the same-selection re-entry bridge, or the settlement chain of the
  // Chat the player asked for. An equal-delta advance is no longer the test: a
  // settlement records a register and a verify before its select bridge.
  const exactTipCandidates = terminalTeardowns.filter((row) => {
    const committed = parse(row.committed_vector_json);
    if (!validStoredVector(committed)) return false;
    return sameSagaVector(chatCommandChainTip(db, continuityId, committed), current);
  });
  if (exactTipCandidates.length > 1) throw new Error("production_store_materialization_invalid");
  const teardown = liveTeardowns[0] ?? exactTipCandidates[0];
  // A teardown is itself the live Chat barrier while its effect is unresolved.
  // The predecessor bootstrap is terminal history, but its surface remains
  // suspended until teardown terminally closes it (or recovery is required).
  if (teardown && (teardown.status === "pending" || teardown.status === "recovery_required")) {
    if (live.length) throw new Error("production_store_materialization_invalid");
    const prepared = parse(teardown.prepared_vector_json);
    if (!validStoredVector(prepared)) throw new Error("production_store_materialization_invalid");
    const expectedPartition = prepared.partitionRevision + (teardown.status === "recovery_required" ? 1 : 0);
    const expectedFence = prepared.fenceEpoch + (teardown.status === "recovery_required" ? 1 : 0);
    if (
      current.partitionRevision !== expectedPartition ||
      current.fenceEpoch !== expectedFence ||
      current.selectionRevision !== prepared.selectionRevision
    )
      throw new Error("production_store_materialization_invalid");
    return teardown.status;
  }
  if (!live.length) {
    if (teardown?.status === "terminal") {
      const committed = parse(teardown.committed_vector_json);
      if (!validStoredVector(committed)) throw new Error("production_store_materialization_invalid");
      const successor = intents
        .filter((row) => row.status === "terminal")
        .map((row) => parse(row.committed_vector_json))
        .find(
          (vector) =>
            validStoredVector(vector) &&
            vector.partitionRevision > committed.partitionRevision &&
            vector.partitionRevision === current.partitionRevision &&
            vector.fenceEpoch === current.fenceEpoch &&
            vector.selectionRevision === current.selectionRevision,
        );
      if (successor) return "active";
      if (chatCommandChain(db, continuityId, committed).length || sameSagaVector(committed, current)) {
        // ADR 0009: the pre-mount window is classified by the active selection's
        // own surface session. Before the settlement the torn-down Chat is still
        // selected and its session is `ended` (closed); a settled selection -
        // the same Chat re-entered or the one the player asked for - is `active`.
        const selected = db
          .prepare(
            "SELECT s.state AS state FROM production_active_selection a JOIN production_surface_session s ON s.session_id=a.chat_surface_session_id WHERE a.singleton=1",
          )
          .get() as any;
        return selected?.state === "active" ? "active" : "closed";
      }
      throw new Error("production_store_materialization_invalid");
    }
    return null;
  }
  const row = live[0]!,
    prepared = parse(row.prepared_vector_json);
  if (!validStoredVector(prepared)) throw new Error("production_store_materialization_invalid");
  const expectedPartition = prepared.partitionRevision + (row.status === "recovery_required" ? 1 : 0);
  const expectedFence = prepared.fenceEpoch + (row.status === "recovery_required" ? 1 : 0);
  if (
    current.partitionRevision !== expectedPartition ||
    current.fenceEpoch !== expectedFence ||
    current.selectionRevision !== prepared.selectionRevision
  )
    throw new Error("production_store_materialization_invalid");
  return row.status;
}
function validOperationHolderBinding(saga: any, operation: any, index: number): boolean {
  const request = parse(operation.request_json),
    step = ["claim_empty", "register_exact", "verify_exact_content", "select_open"][index];
  const expected = { partitionRevision: index + 1, fenceEpoch: index + 1, selectionRevision: 0 };
  const receipt = step === "verify_exact_content" ? parse(saga.receipt_json) : null;
  return (
    operation.holder_binding_digest === saga.holder_binding_digest &&
    request !== null &&
    canonical(request) === operation.request_json &&
    request.step === step &&
    request.holderBindingDigest === saga.holder_binding_digest &&
    request.operationId === operation.operation_id &&
    canonical(request.expected) === canonical(expected) &&
    canonical(request.receipt) === canonical(receipt)
  );
}
function validReceipt(value: unknown): value is TavernExactContentReceipt {
  const keys = ["chatThreadId", "companionId", "continuityId", "chatSurfaceSessionId", "digest"];
  if (
    !value ||
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Reflect.ownKeys(value).length !== keys.length
  )
    return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return keys.every((key) => {
    const descriptor = descriptors[key];
    return (
      !!descriptor &&
      descriptor.enumerable &&
      "value" in descriptor &&
      safeId(
        key === "chatThreadId" || key === "companionId" || key === "continuityId" || key === "chatSurfaceSessionId"
          ? descriptor.value
          : descriptor.value,
      ) &&
      (key !== "digest" || sha(descriptor.value))
    );
  });
}
function rejectQuarantined(db: DatabaseSync): void {
  const rows = db.prepare("SELECT * FROM production_quarantine").all() as any[];
  if (rows.length) throw new Error("production_continuity_quarantined");
}
function positiveRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}
function step(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  stepName: "claim_empty" | "register_exact" | "verify_exact_content" | "select_open",
  input: ProductionSagaInput,
  receipt?: TavernExactContentReceipt,
): ProductionSagaReadback {
  if (
    !input ||
    !sha(input.holderBindingDigest) ||
    !safeId(input.operationId) ||
    !validVector(input.expected) ||
    (stepName === "verify_exact_content" && !validReceipt(receipt))
  )
    throw new Error("invalid_saga_operation");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const request = Object.freeze({
      step: stepName,
      holderBindingDigest: input.holderBindingDigest,
      operationId: input.operationId,
      expected: input.expected,
      receipt: receipt ?? null,
    });
    const requestJson = canonical(request),
      requestDigest = digest(request);
    const old = db
      .prepare("SELECT * FROM production_saga_operation WHERE operation_id=?")
      .get(input.operationId) as any;
    if (old) {
      if (old.step !== stepName || old.request_digest !== requestDigest || old.request_json !== requestJson)
        throw new Error("saga_operation_conflict");
      const expected = expectedOperationResponse(db, stepName);
      if (
        old.response_json !== canonical(expected) ||
        old.response_digest !== digest(expected) ||
        old.committed_vector_json !== canonical(expected.vector)
      )
        throw new Error("saga_receipt_corrupt");
      return expected;
    }
    const p = db.prepare("SELECT * FROM production_partition WHERE singleton=1").get() as any;
    if (
      !p ||
      p.partition_revision !== input.expected.partitionRevision ||
      p.fence_epoch !== input.expected.fenceEpoch ||
      p.selection_revision !== input.expected.selectionRevision
    )
      throw new Error("saga_vector_conflict");
    const saga = db.prepare("SELECT * FROM production_initial_chat_saga WHERE singleton=1").get() as any;
    if (stepName === "claim_empty") {
      if (
        saga ||
        canonical(input.expected) !== canonical({ partitionRevision: 1, fenceEpoch: 1, selectionRevision: 0 }) ||
        !strictEmpty(db)
      )
        throw new Error("saga_not_empty");
      db.prepare("INSERT INTO production_initial_chat_saga VALUES(1,?,'claimed_empty',NULL,NULL,NULL,NULL)").run(
        input.holderBindingDigest,
      );
    } else {
      if (!saga || saga.holder_binding_digest !== input.holderBindingDigest) throw new Error("saga_holder_mismatch");
      const threadId = `initial-${input.holderBindingDigest.slice(0, 16)}`,
        sessionId = `surface-${input.holderBindingDigest.slice(0, 16)}`;
      if (stepName === "register_exact" && saga.phase === "claimed_empty") {
        db.prepare("INSERT INTO production_surface_session VALUES(?,?,'chat','suspended',0,0)").run(
          sessionId,
          p.continuity_id,
        );
        db.prepare(
          "INSERT INTO production_continuity_thread(chat_surface_session_id,continuity_id,chat_thread_id,companion_id,content_receipt_json,content_receipt_digest) VALUES(?,?,?,?,NULL,NULL)",
        ).run(sessionId, p.continuity_id, threadId, p.companion_id);
        db.prepare("INSERT INTO production_continuity_event VALUES(?,?,?,'chat_registered','chat',0)").run(
          `event-${input.holderBindingDigest.slice(0, 16)}`,
          p.continuity_id,
          sessionId,
        );
        db.prepare(
          "UPDATE production_initial_chat_saga SET phase='chat_registered',chat_thread_id=?,chat_surface_session_id=? WHERE singleton=1",
        ).run(threadId, sessionId);
      } else if (stepName === "verify_exact_content" && saga.phase === "chat_registered" && receipt) {
        if (
          receipt.chatThreadId !== saga.chat_thread_id ||
          receipt.chatSurfaceSessionId !== saga.chat_surface_session_id ||
          receipt.continuityId !== p.continuity_id ||
          receipt.companionId !== p.companion_id
        )
          throw new Error("content_receipt_invalid");
        db.prepare(
          "UPDATE production_initial_chat_saga SET phase='content_verified',receipt_json=?,receipt_digest=? WHERE singleton=1",
        ).run(canonical(receipt), digest(receipt));
        db.prepare(
          "UPDATE production_continuity_thread SET content_receipt_json=?,content_receipt_digest=? WHERE chat_surface_session_id=?",
        ).run(canonical(receipt), digest(receipt), saga.chat_surface_session_id);
      } else if (stepName === "select_open" && saga.phase === "content_verified") {
        const stored = parse(saga.receipt_json);
        const thread = db
          .prepare("SELECT content_receipt_json FROM production_continuity_thread WHERE chat_surface_session_id=?")
          .get(saga.chat_surface_session_id) as any;
        const session = db
          .prepare("SELECT state FROM production_surface_session WHERE session_id=?")
          .get(saga.chat_surface_session_id) as any;
        if (
          !validReceipt(stored) ||
          digest(stored) !== saga.receipt_digest ||
          !thread ||
          thread.content_receipt_json === null ||
          !session ||
          session.state !== "suspended" ||
          count(db, "production_game_session") ||
          count(db, "production_game_lease") ||
          count(db, "production_game_intent")
        )
          throw new Error("saga_materialization_invalid");
        db.prepare(
          "INSERT INTO production_active_selection(singleton,chat_surface_session_id,chat_thread_id,selection_revision) VALUES(1,?,?,1)",
        ).run(saga.chat_surface_session_id, saga.chat_thread_id);
        db.prepare("UPDATE production_surface_session SET state='active',updated_at_ms=0 WHERE session_id=?").run(
          saga.chat_surface_session_id,
        );
        db.prepare("UPDATE production_initial_chat_saga SET phase='selected' WHERE singleton=1").run();
      } else throw new Error("saga_transition_invalid");
    }
    db.prepare(
      "UPDATE production_partition SET partition_revision=partition_revision+1,fence_epoch=fence_epoch+1,selection_revision=selection_revision+? WHERE singleton=1",
    ).run(stepName === "select_open" ? 1 : 0);
    const response = readSaga(db);
    const responseJson = canonical(response),
      responseDigest = digest(response),
      vectorJson = canonical(response.vector);
    db.prepare("INSERT INTO production_saga_operation VALUES(?,?,?,?,?,?,?,?)").run(
      input.operationId,
      stepName,
      input.holderBindingDigest,
      requestJson,
      requestDigest,
      responseJson,
      responseDigest,
      vectorJson,
    );
    db.prepare("INSERT INTO production_saga_receipt VALUES(?,?,?,?,?,?,?)").run(
      input.operationId,
      stepName,
      requestJson,
      requestDigest,
      responseJson,
      responseDigest,
      vectorJson,
    );
    return response;
  });
}
function expectedOperationResponse(db: DatabaseSync, step: string): ProductionSagaReadback {
  const saga = db.prepare("SELECT * FROM production_initial_chat_saga WHERE singleton=1").get() as any;
  const p = db.prepare("SELECT * FROM production_partition WHERE singleton=1").get() as any;
  if (!saga || !p) throw new Error("saga_materialization_invalid");
  const phase =
    step === "claim_empty"
      ? "claimed_empty"
      : step === "register_exact"
        ? "chat_registered"
        : step === "verify_exact_content"
          ? "content_verified"
          : step === "select_open"
            ? "selected"
            : null;
  if (!phase) throw new Error("saga_materialization_invalid");
  const receipt = phase === "content_verified" || phase === "selected" ? parse(saga.receipt_json) : null;
  return Object.freeze({
    phase,
    vector: {
      partitionRevision:
        phase === "claimed_empty" ? 2 : phase === "chat_registered" ? 3 : phase === "content_verified" ? 4 : 5,
      fenceEpoch:
        phase === "claimed_empty" ? 2 : phase === "chat_registered" ? 3 : phase === "content_verified" ? 4 : 5,
      selectionRevision: phase === "selected" ? 1 : 0,
    },
    chatThreadId: phase === "claimed_empty" ? null : saga.chat_thread_id,
    chatSurfaceSessionId: phase === "claimed_empty" ? null : saga.chat_surface_session_id,
    receipt,
  });
}
function validateGamePrincipal(bootstrap: ProductionBootstrapContext, principal: ProductionPrincipal): void {
  const expected = bootstrap.bootstrap.principal;
  if (!validPrincipal(principal) || canonical(principal) !== canonical(expected))
    throw new Error("production_game_principal_mismatch");
}
function validGameWorld(value: unknown): value is ProductionGameWorld {
  return (
    exactPlainDataObject(value, ["integrationId", "saveId", "worldId"]) &&
    safeId(value.integrationId) &&
    safeId(value.saveId) &&
    safeId(value.worldId)
  );
}
function validGameOwner(value: unknown): value is ProductionGameOwner {
  return (
    exactPlainDataObject(value, ["ownerToken", "runtimeInstanceId", "ownerPid", "ownerProcessStartIdentity"]) &&
    safeId(value.ownerToken) &&
    safeId(value.runtimeInstanceId) &&
    Number.isSafeInteger(value.ownerPid) &&
    (value.ownerPid as number) > 0 &&
    safeId(value.ownerProcessStartIdentity)
  );
}
function validGameVector(value: unknown): value is GameRevisionVector {
  return (
    !!value &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).length === 4 &&
    ["partitionRevision", "gameRevision", "leaseRevision", "fenceEpoch"].every((k) =>
      Number.isSafeInteger((value as any)[k]),
    ) &&
    (value as any).partitionRevision >= 1 &&
    (value as any).gameRevision >= 0 &&
    (value as any).leaseRevision >= 0 &&
    (value as any).fenceEpoch >= 1
  );
}
function validGameRequest(value: unknown): value is ProductionGameRequest {
  if (
    !exactPlainDataObject(value, [
      "principal",
      "operationId",
      "requestId",
      "kind",
      "gameSessionId",
      "world",
      "bindingDigest",
      "owner",
      "deadlineAtMs",
      "expected",
    ])
  )
    return false;
  const x = value as ProductionGameRequest;
  return (
    validPrincipal(x.principal) &&
    safeId(x.operationId) &&
    safeId(x.requestId) &&
    (x.kind === "enter" || x.kind === "close") &&
    safeId(x.gameSessionId) &&
    validGameWorld(x.world) &&
    sha(x.bindingDigest) &&
    validGameOwner(x.owner) &&
    Number.isSafeInteger(x.deadlineAtMs) &&
    x.deadlineAtMs >= 0 &&
    validGameVector(x.expected)
  );
}
function currentGameVector(db: DatabaseSync): GameRevisionVector {
  const p = db
      .prepare("SELECT game_partition_revision,game_fence_epoch FROM production_partition WHERE singleton=1")
      .get() as any,
    g = db.prepare("SELECT state FROM production_game_session WHERE state!='ended' LIMIT 1").get() as any,
    l = db.prepare("SELECT lease_revision FROM production_game_lease").get() as any;
  return {
    partitionRevision: p.game_partition_revision,
    gameRevision: g?.state === "active" ? 1 : 0,
    leaseRevision: l?.lease_revision ?? 0,
    fenceEpoch: p.game_fence_epoch,
  };
}
function sameGameVector(a: unknown, b: unknown): boolean {
  return validGameVector(a) && validGameVector(b) && canonical(a) === canonical(b);
}
function gameReadback(db: DatabaseSync, row: any): ProductionGameReadback {
  const g = db.prepare("SELECT state FROM production_game_session WHERE session_id=?").get(row.session_id) as any,
    l = db.prepare("SELECT state FROM production_game_lease WHERE continuity_id=?").get(row.continuity_id) as any;
  return Object.freeze({
    operationId: row.operation_id,
    requestId: row.request_id,
    status: row.status,
    gameSessionId: row.session_id,
    gameState: g?.state ?? "recovery_required",
    leaseState: l?.state ?? null,
    vector: Object.freeze(currentGameVector(db)),
    receipt: parse(row.receipt_json),
    recoveryReason: row.recovery_reason ?? null,
  });
}
function canonicalGameRequest(input: ProductionGameRequest): string {
  return canonical({
    principal: input.principal,
    operationId: input.operationId,
    requestId: input.requestId,
    kind: input.kind,
    gameSessionId: input.gameSessionId,
    world: input.world,
    bindingDigest: input.bindingDigest,
    owner: input.owner,
    deadlineAtMs: input.deadlineAtMs,
    expected: input.expected,
  });
}
function permitFromGame(input: ProductionGameRequest, row: any): ProductionGamePermit {
  return Object.freeze({
    ...input,
    payloadDigest: row.payload_digest,
    fenceToken: row.fence_token,
    prepared: Object.freeze(parse(row.prepared_vector_json)),
  });
}
function validGamePermit(db: DatabaseSync, bootstrap: ProductionBootstrapContext, permit: ProductionGamePermit): any {
  if (
    !permit ||
    !validGameRequest({
      principal: permit.principal,
      operationId: permit.operationId,
      requestId: permit.requestId,
      kind: permit.kind,
      gameSessionId: permit.gameSessionId,
      world: permit.world,
      bindingDigest: permit.bindingDigest,
      owner: permit.owner,
      deadlineAtMs: permit.deadlineAtMs,
      expected: permit.expected,
    }) ||
    !validGameVector(permit.prepared) ||
    !sha(permit.payloadDigest) ||
    !validFenceToken(permit.fenceToken)
  )
    return null;
  try {
    validateGamePrincipal(bootstrap, permit.principal);
  } catch {
    return null;
  }
  const row = db
    .prepare("SELECT * FROM production_game_intent WHERE continuity_id=? AND operation_id=?")
    .get(permit.principal.continuityId, permit.operationId) as any;
  return row &&
    row.payload_digest === permit.payloadDigest &&
    row.fence_token === permit.fenceToken &&
    row.request_json === canonicalGameRequest(permit) &&
    row.prepared_vector_json === canonical(permit.prepared)
    ? row
    : null;
}
function validGameReceiptShape(x: unknown): x is ProductionGameTerminalReceipt | ProductionGameRecoveryReceipt {
  if (
    !exactPlainDataObject(x, [
      "kind",
      "operationId",
      "requestId",
      "gameSessionId",
      "bindingDigest",
      "world",
      "owner",
      "fenceToken",
      "occurredAtMs",
    ])
  )
    return false;
  const r = x as any;
  return (
    ["runtime_bootstrapped", "runtime_torn_down", "recovery_completed"].includes(r.kind) &&
    safeId(r.operationId) &&
    safeId(r.requestId) &&
    safeId(r.gameSessionId) &&
    sha(r.bindingDigest) &&
    validGameWorld(r.world) &&
    validGameOwner(r.owner) &&
    validFenceToken(r.fenceToken) &&
    Number.isSafeInteger(r.occurredAtMs) &&
    r.occurredAtMs >= 0
  );
}
function receiptMatches(row: any, r: any, recovery = false): boolean {
  const q = parse(row.request_json);
  return (
    !!q &&
    validGameReceiptShape(r) &&
    r.operationId === row.operation_id &&
    r.requestId === row.request_id &&
    r.gameSessionId === row.session_id &&
    r.bindingDigest === q.bindingDigest &&
    canonical(r.world) === row.world_json &&
    canonical(r.owner) === row.owner_json &&
    r.fenceToken === row.fence_token &&
    (recovery
      ? r.kind === "recovery_completed"
      : r.kind === (q.kind === "enter" ? "runtime_bootstrapped" : "runtime_torn_down"))
  );
}
function prepareGame(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionGameRequest,
  nowMs: () => number,
): ProductionGamePrepareOutcome {
  if (!validGameRequest(input)) throw new Error("invalid_game_operation");
  if (nowMs() >= input.deadlineAtMs) throw new Error("game_deadline_expired");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    if (nowMs() >= input.deadlineAtMs) throw new Error("game_deadline_expired");
    const json = canonicalGameRequest(input),
      hash = digest(input),
      old = db
        .prepare("SELECT * FROM production_game_intent WHERE continuity_id=? AND operation_id=?")
        .get(input.principal.continuityId, input.operationId) as any;
    if (old) {
      if (old.payload_digest !== hash || old.request_json !== json) throw new Error("game_operation_conflict");
      return Object.freeze({
        outcome:
          old.status === "pending" ? "effect_pending" : old.status === "terminal" ? "completed" : "recovery_required",
        permit: old.status === "pending" ? permitFromGame(input, old) : null,
        readback: gameReadback(db, old),
      });
    }
    if (!sameGameVector(currentGameVector(db), input.expected)) throw new Error("game_vector_conflict");
    const lease = db
      .prepare("SELECT * FROM production_game_lease WHERE continuity_id=?")
      .get(input.principal.continuityId) as any;
    if (input.kind === "enter") {
      if (
        input.expected.gameRevision !== 0 ||
        input.expected.leaseRevision !== 0 ||
        lease ||
        db
          .prepare("SELECT 1 FROM production_game_session WHERE continuity_id=? AND state!='ended'")
          .get(input.principal.continuityId)
      )
        throw new Error("game_transition_invalid");
      db.prepare("INSERT INTO production_surface_session VALUES(?,?,'game','pending',0,0)").run(
        input.gameSessionId,
        input.principal.continuityId,
      );
      db.prepare("INSERT INTO production_game_session VALUES(?,?,'pending')").run(
        input.gameSessionId,
        input.principal.continuityId,
      );
      db.prepare(
        "INSERT INTO production_game_lease(continuity_id,session_id,binding_digest,state,lease_revision,world_json,owner_json,fence_token,deadline_at_ms) VALUES(?,?,?,?,?,?,?,?,?)",
      ).run(
        input.principal.continuityId,
        input.gameSessionId,
        input.bindingDigest,
        "owned",
        1,
        canonical(input.world),
        canonical(input.owner),
        randomUUID().replaceAll("-", ""),
        input.deadlineAtMs,
      );
    } else {
      if (
        !lease ||
        lease.session_id !== input.gameSessionId ||
        lease.state !== "owned" ||
        lease.binding_digest !== input.bindingDigest ||
        canonical(parse(lease.world_json)) !== canonical(input.world) ||
        canonical(parse(lease.owner_json)) !== canonical(input.owner)
      )
        throw new Error("game_transition_invalid");
      db.prepare(
        "UPDATE production_game_lease SET state='close_pending',lease_revision=lease_revision+1,deadline_at_ms=? WHERE continuity_id=?",
      ).run(input.deadlineAtMs, input.principal.continuityId);
    }
    db.prepare(
      "UPDATE production_partition SET game_partition_revision=game_partition_revision+1,game_fence_epoch=game_fence_epoch+1 WHERE singleton=1",
    ).run();
    const prepared = currentGameVector(db),
      fence = randomUUID().replaceAll("-", "");
    db.prepare(
      "INSERT INTO production_game_intent(continuity_id,operation_id,session_id,payload_digest,status,request_id,request_json,world_json,owner_json,fence_token,deadline_at_ms,prepared_vector_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      input.principal.continuityId,
      input.operationId,
      input.gameSessionId,
      hash,
      "pending",
      input.requestId,
      json,
      canonical(input.world),
      canonical(input.owner),
      fence,
      input.deadlineAtMs,
      canonical(prepared),
    );
    const row = db
      .prepare("SELECT * FROM production_game_intent WHERE continuity_id=? AND operation_id=?")
      .get(input.principal.continuityId, input.operationId) as any;
    return Object.freeze({
      outcome: "effect_owned" as const,
      permit: permitFromGame(input, row),
      readback: gameReadback(db, row),
    });
  });
}
function transitionGameToRecovery(db: DatabaseSync, row: any, reason: any): any {
  db.prepare(
    "UPDATE production_game_intent SET status='recovery_required',recovery_reason=? WHERE continuity_id=? AND operation_id=?",
  ).run(reason, row.continuity_id, row.operation_id);
  db.prepare("UPDATE production_game_session SET state='recovery_required' WHERE session_id=?").run(row.session_id);
  db.prepare("UPDATE production_surface_session SET state='recovery_required' WHERE session_id=?").run(row.session_id);
  db.prepare("UPDATE production_game_lease SET state='recovery_required' WHERE continuity_id=?").run(row.continuity_id);
  db.prepare(
    "UPDATE production_partition SET game_partition_revision=game_partition_revision+1,game_fence_epoch=game_fence_epoch+1 WHERE singleton=1",
  ).run();
  return db
    .prepare("SELECT * FROM production_game_intent WHERE continuity_id=? AND operation_id=?")
    .get(row.continuity_id, row.operation_id);
}
function commitGameTerminal(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionGameTerminalInput,
  nowMs: () => number,
): ProductionGameReadback {
  if (!validGameReceiptShape(input?.receipt)) throw new Error("receipt_invalid");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    const row = validGamePermit(db, bootstrap, input.permit);
    if (!row) throw new Error("game_permit_conflict");
    if (row.status === "terminal") return gameReadback(db, row);
    if (row.status !== "pending") throw new Error("game_permit_conflict");
    if (
      nowMs() >= row.deadline_at_ms ||
      input.receipt.occurredAtMs > row.deadline_at_ms ||
      !receiptMatches(row, input.receipt)
    )
      return gameReadback(
        db,
        transitionGameToRecovery(db, row, nowMs() >= row.deadline_at_ms ? "deadline_expired" : "receipt_invalid"),
      );
    if (!sameGameVector(currentGameVector(db), parse(row.prepared_vector_json)))
      return gameReadback(db, transitionGameToRecovery(db, row, "revision_conflict"));
    const close = parse(row.request_json).kind === "close";
    db.prepare("UPDATE production_game_session SET state=? WHERE session_id=?").run(
      close ? "ended" : "active",
      row.session_id,
    );
    db.prepare("UPDATE production_surface_session SET state=? WHERE session_id=?").run(
      close ? "ended" : "active",
      row.session_id,
    );
    if (close) db.prepare("DELETE FROM production_game_lease WHERE continuity_id=?").run(row.continuity_id);
    db.prepare(
      "UPDATE production_partition SET game_partition_revision=game_partition_revision+1,game_fence_epoch=game_fence_epoch+1 WHERE singleton=1",
    ).run();
    db.prepare(
      "UPDATE production_game_intent SET status='terminal',committed_vector_json=?,receipt_json=?,receipt_digest=? WHERE continuity_id=? AND operation_id=?",
    ).run(
      canonical(currentGameVector(db)),
      canonical(input.receipt),
      digest(input.receipt),
      row.continuity_id,
      row.operation_id,
    );
    return gameReadback(
      db,
      db
        .prepare("SELECT * FROM production_game_intent WHERE continuity_id=? AND operation_id=?")
        .get(row.continuity_id, row.operation_id),
    );
  });
}
function failGame(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionGameFailureInput,
): ProductionGameReadback {
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    const row = validGamePermit(db, bootstrap, input.permit);
    if (!row || input.reason !== "effect_failed") throw new Error("game_permit_conflict");
    return gameReadback(db, row.status === "pending" ? transitionGameToRecovery(db, row, "effect_failed") : row);
  });
}
function recoverGame(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionGameRecoveryInput,
): ProductionGameReadback {
  if (input?.request !== "recover_dead_owner" || !validGameReceiptShape(input?.receipt))
    throw new Error("receipt_invalid");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    const verification = readWindowsOwnerDeathVerification(input.proof);
    if (verification.outcome !== "proven_dead") throw new Error("recovery_owner_not_proven_dead");
    const row = validGamePermit(db, bootstrap, input.permit);
    if (!row || canonical(verification.owner) !== row.owner_json || !receiptMatches(row, input.receipt, true))
      throw new Error("recovery_proof_invalid");
    const request = parse(row.request_json),
      closePending = row.status === "pending" && request?.kind === "close",
      recoveryRequired = row.status === "recovery_required";
    if (!closePending && !recoveryRequired) throw new Error("receipt_invalid");
    if (closePending && !sameGameVector(currentGameVector(db), parse(row.prepared_vector_json)))
      throw new Error("recovery_exact_owner_cas_conflict");
    const expectedState = closePending ? "close_pending" : "recovery_required",
      sessionState = closePending ? "active" : "recovery_required";
    const lease = db.prepare("SELECT * FROM production_game_lease WHERE continuity_id=?").get(row.continuity_id) as any;
    if (
      !lease ||
      lease.session_id !== row.session_id ||
      lease.state !== expectedState ||
      lease.binding_digest !== request.bindingDigest ||
      lease.owner_json !== row.owner_json ||
      !validFenceToken(lease.fence_token)
    )
      throw new Error("recovery_exact_owner_cas_conflict");
    const ended = db
      .prepare("UPDATE production_game_session SET state='ended' WHERE session_id=? AND continuity_id=? AND state=?")
      .run(row.session_id, row.continuity_id, sessionState);
    if (ended.changes !== 1) throw new Error("recovery_exact_owner_cas_conflict");
    const surfaced = db
      .prepare(
        "UPDATE production_surface_session SET state='ended' WHERE session_id=? AND continuity_id=? AND surface='game' AND state=?",
      )
      .run(row.session_id, row.continuity_id, sessionState);
    if (surfaced.changes !== 1) throw new Error("recovery_exact_owner_cas_conflict");
    const deleted = db
      .prepare(
        "DELETE FROM production_game_lease WHERE continuity_id=? AND session_id=? AND state=? AND binding_digest=? AND owner_json=? AND fence_token=? AND lease_revision=?",
      )
      .run(
        row.continuity_id,
        row.session_id,
        expectedState,
        lease.binding_digest,
        row.owner_json,
        lease.fence_token,
        lease.lease_revision,
      );
    if (deleted.changes !== 1) throw new Error("recovery_exact_owner_cas_conflict");
    db.prepare(
      "UPDATE production_partition SET game_partition_revision=game_partition_revision+1,game_fence_epoch=game_fence_epoch+1 WHERE singleton=1",
    ).run();
    const terminalized = db
      .prepare(
        "UPDATE production_game_intent SET status='terminal',recovery_reason=NULL,receipt_json=?,receipt_digest=?,committed_vector_json=? WHERE continuity_id=? AND operation_id=? AND status=? AND session_id=? AND owner_json=? AND fence_token=? ",
      )
      .run(
        canonical(input.receipt),
        digest(input.receipt),
        canonical(currentGameVector(db)),
        row.continuity_id,
        row.operation_id,
        row.status,
        row.session_id,
        row.owner_json,
        row.fence_token,
      );
    if (terminalized.changes !== 1) throw new Error("recovery_exact_owner_cas_conflict");
    return gameReadback(
      db,
      db
        .prepare("SELECT * FROM production_game_intent WHERE continuity_id=? AND operation_id=?")
        .get(row.continuity_id, row.operation_id),
    );
  });
}
function owesDeadOwnerRecovery(row: any): boolean {
  const request = parse(row.request_json);
  return row.status === "recovery_required" || (row.status === "pending" && request?.kind === "close");
}
function deadOwnerRecoveryTarget(db: DatabaseSync, row: any): ProductionGameRecoveryTarget {
  const request = parse(row.request_json),
    permit = request && validGameRequest(request) ? permitFromGame(request, row) : null;
  if (!permit || canonical(permit.owner) !== row.owner_json) throw new Error("recovery_target_invalid");
  return Object.freeze({ owner: Object.freeze({ ...permit.owner }), permit, readback: gameReadback(db, row) });
}
function readGameRecoveryTarget(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: Readonly<{ principal: ProductionPrincipal; operationId: string }>,
): ProductionGameRecoveryTarget | null {
  if (!validPrincipal(input?.principal) || !safeId(input?.operationId)) throw new Error("invalid_game_operation");
  return readTransaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    const row = db
      .prepare("SELECT * FROM production_game_intent WHERE continuity_id=? AND operation_id=?")
      .get(input.principal.continuityId, input.operationId) as any;
    if (!row || !owesDeadOwnerRecovery(row)) return null;
    return deadOwnerRecoveryTarget(db, row);
  });
}
function readPendingGameRecoveryTarget(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
): ProductionGameRecoveryTarget | null {
  return readTransaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const rows = (
      db
        .prepare("SELECT * FROM production_game_intent WHERE continuity_id=?")
        .all(bootstrap.bootstrap.principal.continuityId) as any[]
    ).filter(owesDeadOwnerRecovery);
    // Two obligations cannot both be the one a dead owner left behind, and picking either would
    // be this read inventing an order the durable state does not have.
    if (rows.length > 1) throw new Error("game_recovery_ambiguous");
    const row = rows[0];
    return row === undefined ? null : deadOwnerRecoveryTarget(db, row);
  });
}
function readGameAdmission(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
): Readonly<{ vector: GameRevisionVector; activeGameSessionId: string | null }> {
  return readTransaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const rows = db
      .prepare("SELECT session_id FROM production_game_session WHERE continuity_id=? AND state!='ended'")
      .all(bootstrap.bootstrap.principal.continuityId) as any[];
    if (rows.length > 1) throw new Error("game_admission_ambiguous");
    return Object.freeze({
      vector: Object.freeze(currentGameVector(db)),
      activeGameSessionId: rows.length === 1 ? (rows[0].session_id as string) : null,
    });
  });
}
function readGameOperation(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: Readonly<{ principal: ProductionPrincipal; operationId: string }>,
): ProductionGameReadback | null {
  if (!validPrincipal(input.principal) || !safeId(input.operationId)) throw new Error("invalid_game_operation");
  return readTransaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    validateGamePrincipal(bootstrap, input.principal);
    const row = db
      .prepare("SELECT * FROM production_game_intent WHERE continuity_id=? AND operation_id=?")
      .get(input.principal.continuityId, input.operationId) as any;
    return row ? gameReadback(db, row) : null;
  });
}
function validGameSessionCreateInput(value: unknown): value is ProductionGameSessionCreateInput {
  return (
    exactPlainDataObject(value, ["creationRequestId", "integrationId", "continuityIdentityId"]) &&
    safeId(value.creationRequestId) &&
    safeId(value.integrationId) &&
    (value.continuityIdentityId === null || safeId(value.continuityIdentityId))
  );
}
function validGameSessionBindingInput(value: unknown): value is ProductionGameSessionBindingInput {
  return (
    exactPlainDataObject(value, ["creationRequestId", "gameSessionId", "expectedRevision"]) &&
    safeId(value.creationRequestId) &&
    safeId(value.gameSessionId) &&
    Number.isSafeInteger(value.expectedRevision) &&
    (value.expectedRevision as number) >= 1
  );
}
function validGameSessionWorldBindingInput(value: unknown): value is ProductionGameSessionWorldBindingInput {
  return (
    exactPlainDataObject(value, ["gameSessionId", "integrationId", "bindingRef", "operationId", "holderHandle"]) &&
    safeId(value.gameSessionId) &&
    safeId(value.integrationId) &&
    validOpaqueWorldBindingRef(value.bindingRef) &&
    safeId(value.operationId) &&
    validOpaqueWorldBindingRef(value.holderHandle)
  );
}
function validGameSessionWorldBindingTerminalInput(
  value: unknown,
): value is ProductionGameSessionWorldBindingTerminalInput {
  return (
    exactPlainDataObject(value, ["gameSessionId", "integrationId", "expectedRevision", "operationId"]) &&
    safeId(value.gameSessionId) &&
    safeId(value.integrationId) &&
    safeId(value.operationId) &&
    Number.isSafeInteger(value.expectedRevision) &&
    (value.expectedRevision as number) >= 1
  );
}
function gameSessionWorldBindingReadback(row: any): ProductionGameSessionWorldBinding {
  return Object.freeze({
    gameSessionId: row.game_session_id,
    integrationId: row.integration_id,
    bindingRef: row.binding_ref,
    status: row.status,
    revision: row.revision,
  });
}
function gameSessionWorldBindingSlotHolderReadback(row: any): ProductionGameSessionWorldBindingSlotHolder {
  return Object.freeze({
    gameSessionId: row.game_session_id,
    integrationId: row.integration_id,
    bindingRef: row.binding_ref,
    status: row.status,
    revision: row.revision,
    holderHandle: row.holder_handle,
  });
}
function gameSessionMetadataReadback(_db: DatabaseSync, row: any): ProductionGameSessionMetadata {
  return Object.freeze({
    gameSessionId: row.game_session_id,
    integrationId: row.integration_id,
    continuityIdentityId: row.continuity_identity_id,
    status: row.status,
    revision: row.revision,
  });
}
/** design/105 Slice 0 create: may record a pending row before external world creation; never resumable until bound. */
function createGameSessionMetadata(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionGameSessionCreateInput,
): ProductionGameSessionMetadata {
  if (!validGameSessionCreateInput(input)) throw new Error("invalid_game_session_metadata");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    if (
      input.continuityIdentityId !== null &&
      input.continuityIdentityId !== bootstrap.bootstrap.principal.continuityId
    )
      throw new Error("invalid_game_session_metadata");
    const old = db
      .prepare("SELECT * FROM production_game_session_metadata WHERE creation_request_id=?")
      .get(input.creationRequestId) as any;
    if (old) {
      if (old.integration_id !== input.integrationId || old.continuity_identity_id !== input.continuityIdentityId)
        throw new Error("game_session_creation_conflict");
      return gameSessionMetadataReadback(db, old);
    }
    const gameSessionId = randomUUID().replaceAll("-", "");
    db.prepare(
      "INSERT INTO production_game_session_metadata(game_session_id,creation_request_id,integration_id,continuity_identity_id,status,revision) VALUES(?,?,?,?,'pending',1)",
    ).run(gameSessionId, input.creationRequestId, input.integrationId, input.continuityIdentityId);
    return gameSessionMetadataReadback(
      db,
      db.prepare("SELECT * FROM production_game_session_metadata WHERE game_session_id=?").get(gameSessionId),
    );
  });
}
/** Atomic pending-only CAS: rejects stale request identities, stale revisions, and already-transitioned rows. */
function transitionGameSessionMetadata(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionGameSessionBindingInput,
  target: "resumable" | "failed",
): ProductionGameSessionMetadata {
  if (!validGameSessionBindingInput(input)) throw new Error("invalid_game_session_metadata");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const row = db
      .prepare("SELECT * FROM production_game_session_metadata WHERE game_session_id=?")
      .get(input.gameSessionId) as any;
    if (!row) throw new Error("game_session_metadata_missing");
    if (row.creation_request_id !== input.creationRequestId || row.revision !== input.expectedRevision)
      throw new Error("game_session_metadata_conflict");
    const binding = db
      .prepare("SELECT * FROM production_game_session_world_binding WHERE game_session_id=?")
      .get(input.gameSessionId) as any;
    if (target === "resumable") {
      if (!binding || binding.integration_id !== row.integration_id || binding.status !== "registered")
        throw new Error("game_session_world_binding_missing");
    } else if (binding) {
      throw new Error("game_session_metadata_conflict");
    }
    const updated = db
      .prepare(
        "UPDATE production_game_session_metadata SET status=?,revision=revision+1 WHERE game_session_id=? AND status='pending' AND revision=? AND creation_request_id=?",
      )
      .run(target, input.gameSessionId, input.expectedRevision, input.creationRequestId);
    if (updated.changes !== 1) throw new Error("game_session_metadata_conflict");
    return gameSessionMetadataReadback(
      db,
      db.prepare("SELECT * FROM production_game_session_metadata WHERE game_session_id=?").get(input.gameSessionId),
    );
  });
}
function readGameSessionMetadata(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: Readonly<{ gameSessionId: string }>,
): ProductionGameSessionMetadata | null {
  if (!exactPlainDataObject(input, ["gameSessionId"]) || !safeId(input.gameSessionId))
    throw new Error("invalid_game_session_metadata");
  return readTransaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const row = db
      .prepare("SELECT * FROM production_game_session_metadata WHERE game_session_id=?")
      .get(input.gameSessionId) as any;
    return row ? gameSessionMetadataReadback(db, row) : null;
  });
}
function listResumableGameSessions(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
): readonly ProductionGameSessionMetadata[] {
  return readTransaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const rows = db
      .prepare(
        "SELECT m.* FROM production_game_session_metadata m JOIN production_game_session_world_binding b ON b.game_session_id=m.game_session_id AND b.integration_id=m.integration_id WHERE m.status='resumable' AND b.status='registered' ORDER BY m.game_session_id",
      )
      .all() as any[];
    return Object.freeze(rows.map((row) => gameSessionMetadataReadback(db, row)));
  });
}
function registerGameSessionWorldBinding(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionGameSessionWorldBindingInput,
): ProductionGameSessionWorldBinding {
  if (!validGameSessionWorldBindingInput(input)) throw new Error("invalid_game_session_world_binding");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const metadata = db
      .prepare("SELECT * FROM production_game_session_metadata WHERE game_session_id=?")
      .get(input.gameSessionId) as any;
    if (!metadata) throw new Error("game_session_world_binding_session_missing");
    const byOperation = db
      .prepare("SELECT * FROM production_game_session_world_binding WHERE operation_id=?")
      .get(input.operationId) as any;
    if (byOperation) {
      if (
        byOperation.game_session_id !== input.gameSessionId ||
        byOperation.integration_id !== input.integrationId ||
        byOperation.binding_ref !== input.bindingRef ||
        // A replay is the store-owned operation identity replayed with the same
        // facts. A different handle is not that registration but a second
        // caller claiming another holder's identity for the same operation, so
        // it is this session's own conflict instead of a silent overwrite.
        byOperation.holder_handle !== input.holderHandle
      )
        throw new Error("game_session_world_binding_conflict");
      return gameSessionWorldBindingReadback(byOperation);
    }
    if (metadata.integration_id !== input.integrationId || metadata.status !== "pending")
      throw new Error("game_session_world_binding_conflict");
    const existing = db
      .prepare("SELECT * FROM production_game_session_world_binding WHERE game_session_id=?")
      .get(input.gameSessionId) as any;
    if (existing) throw new Error("game_session_world_binding_conflict");
    // One world slot is held by at most one non-terminal session: resume resolves
    // the registered `(gameSessionId, integrationId, bindingRef)` tuple, so a
    // second live session registering a slot another live session already holds
    // would resolve two sessions to the same world. The store owns this rule
    // because a caller only ever sees its own session, and it rejects the write
    // instead of handing back a special outcome: no binding row is inserted, so
    // the rejected session can never become a second resumable session and the
    // shared settle path (pending rev1 -> failed rev2, no binding row) stays the
    // only shape a rejected registration can leave. The code is distinct from
    // `game_session_world_binding_conflict` because a duplicated slot is a
    // foreign session's claim while a conflict is this session's own stale or
    // replayed write. A `registered` binding is by construction a non-terminal
    // session (materialization pairs `registered` with pending/resumable metadata
    // and `terminal` with failed revision 3), while a terminal binding belongs to
    // an already settled session, whose residual save the native game owns, so it
    // never blocks a later create. Slots are integration-scoped: the same
    // bindingRef under another integration is another world.
    const duplicate = db
      .prepare(
        "SELECT game_session_id FROM production_game_session_world_binding WHERE integration_id=? AND binding_ref=? AND status='registered' AND game_session_id<>?",
      )
      .get(input.integrationId, input.bindingRef, input.gameSessionId) as any;
    if (duplicate) throw new Error("game_session_world_binding_duplicate");
    db.prepare(
      "INSERT INTO production_game_session_world_binding(game_session_id,integration_id,binding_ref,operation_id,holder_handle,status,revision) VALUES(?,?,?,?,?, 'registered',1)",
    ).run(input.gameSessionId, input.integrationId, input.bindingRef, input.operationId, input.holderHandle);
    return gameSessionWorldBindingReadback(
      db
        .prepare("SELECT * FROM production_game_session_world_binding WHERE game_session_id=?")
        .get(input.gameSessionId),
    );
  });
}
function readGameSessionWorldBinding(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: Readonly<{ gameSessionId: string; integrationId: string }>,
): ProductionGameSessionWorldBinding | null {
  if (
    !exactPlainDataObject(input, ["gameSessionId", "integrationId"]) ||
    !safeId(input.gameSessionId) ||
    !safeId(input.integrationId)
  )
    throw new Error("invalid_game_session_world_binding");
  return readTransaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const row = db
      .prepare(
        "SELECT b.* FROM production_game_session_world_binding b JOIN production_game_session_metadata m ON m.game_session_id=b.game_session_id WHERE b.game_session_id=? AND b.integration_id=? AND m.integration_id=?",
      )
      .get(input.gameSessionId, input.integrationId, input.integrationId) as any;
    return row ? gameSessionWorldBindingReadback(row) : null;
  });
}
/**
 * Locates the one row a slot operation is about. A slot is integration-scoped
 * and the cross-session duplicate rule keeps at most one `registered` row per
 * slot, so a registered row is always *the* holder; settled rows can pile up for
 * the same slot (each settled session keeps its row - nothing is deleted), and
 * then the choice is ordered so a readback never depends on row luck.
 */
function selectGameSessionWorldBindingSlotRow(db: DatabaseSync, integrationId: string, bindingRef: string): any {
  const holder = db
    .prepare(
      "SELECT * FROM production_game_session_world_binding WHERE integration_id=? AND binding_ref=? AND status='registered'",
    )
    .get(integrationId, bindingRef) as any;
  if (holder) return holder;
  return db
    .prepare(
      "SELECT * FROM production_game_session_world_binding WHERE integration_id=? AND binding_ref=? ORDER BY game_session_id LIMIT 1",
    )
    .get(integrationId, bindingRef) as any;
}
function readGameSessionWorldBindingSlotHolder(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: Readonly<{ integrationId: string; bindingRef: string }>,
): ProductionGameSessionWorldBindingSlotHolder | null {
  if (
    !exactPlainDataObject(input, ["integrationId", "bindingRef"]) ||
    !safeId(input.integrationId) ||
    !validOpaqueWorldBindingRef(input.bindingRef)
  )
    throw new Error("invalid_game_session_world_binding");
  return readTransaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const row = selectGameSessionWorldBindingSlotRow(db, input.integrationId, input.bindingRef);
    return row ? gameSessionWorldBindingSlotHolderReadback(row) : null;
  });
}
/**
 * Terminal settle of a session that owns a world binding: the binding becomes
 * terminal and the session metadata becomes failed inside this one transaction.
 *
 * A registered binding reaches this settle from two live shapes, and both are
 * the same durable fact (the world this session bound is finished together with
 * the session): a completed session (`resumable` rev2) that failed after
 * registration, and a session whose completion never landed (`pending` rev1) -
 * `game.create` registers the world binding and only then completes the
 * session, so a completion that fails leaves exactly that shape. Exactly two
 * operations can settle it: this one, for a caller that still holds the live
 * command identity, and `releaseGameSessionWorldBindingSlot`, for a successor
 * that holds the holder's own handle and a native verdict that the holder's
 * lease is gone instead. No
 * other operation can settle it: `failGameSessionCreation` refuses a session
 * that already has a binding row, and `completeGameSessionBinding` only ever
 * makes a session resumable. Both shapes settle on the one canonical terminal
 * metadata revision 3 that the materialization rules pair with a terminal
 * binding, so a reopen accepts the settled session instead of rejecting it as a
 * corrupt row pair; a row pair that matches neither shape fails closed rather
 * than being guessed at.
 */
function markGameSessionWorldBindingTerminal(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionGameSessionWorldBindingTerminalInput,
): ProductionGameSessionWorldBinding {
  if (!validGameSessionWorldBindingTerminalInput(input)) throw new Error("invalid_game_session_world_binding");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const row = db
      .prepare(
        "SELECT b.*,m.integration_id AS session_integration_id FROM production_game_session_world_binding b JOIN production_game_session_metadata m ON m.game_session_id=b.game_session_id WHERE b.game_session_id=? AND b.integration_id=?",
      )
      .get(input.gameSessionId, input.integrationId) as any;
    if (!row) throw new Error("game_session_world_binding_missing");
    if (row.session_integration_id !== input.integrationId || row.operation_id !== input.operationId)
      throw new Error("game_session_world_binding_conflict");
    if (row.status === "terminal") {
      if (input.expectedRevision !== 1) throw new Error("game_session_world_binding_conflict");
      return gameSessionWorldBindingReadback(row);
    }
    if (row.revision !== input.expectedRevision || row.status !== "registered")
      throw new Error("game_session_world_binding_conflict");
    return settleRegisteredGameSessionWorldBinding(db, {
      gameSessionId: input.gameSessionId,
      integrationId: input.integrationId,
      operationId: input.operationId,
      expectedRevision: input.expectedRevision,
    });
  });
}
/**
 * The store's one terminal settle body: a registered binding becomes terminal
 * (revision 2) and its session metadata becomes failed (revision 3) in the same
 * transaction, because a settled binding must never outlive a live session.
 * It runs no transaction of its own - both callers (the command-identified
 * terminal operation and the slot release) run it inside their own single
 * transaction, so the released holder lands on exactly the state a completed
 * command settle produces and the CAS below is the only writer.
 */
function settleRegisteredGameSessionWorldBinding(
  db: DatabaseSync,
  input: Readonly<{ gameSessionId: string; integrationId: string; operationId: string; expectedRevision: number }>,
): ProductionGameSessionWorldBinding {
  const updated = db
    .prepare(
      "UPDATE production_game_session_world_binding SET status='terminal',revision=revision+1 WHERE game_session_id=? AND integration_id=? AND operation_id=? AND status='registered' AND revision=?",
    )
    .run(input.gameSessionId, input.integrationId, input.operationId, input.expectedRevision);
  if (updated.changes !== 1) throw new Error("game_session_world_binding_conflict");
  // The metadata the terminal binding belongs to is failed here, in this same
  // transaction, so a settled binding never outlives a live session: only the
  // two legal pre-settle revisions are accepted and both land on revision 3.
  const metadataUpdated = db
    .prepare(
      "UPDATE production_game_session_metadata SET status='failed',revision=3 WHERE game_session_id=? AND integration_id=? AND ((status='pending' AND revision=1) OR (status='resumable' AND revision=2))",
    )
    .run(input.gameSessionId, input.integrationId);
  if (metadataUpdated.changes !== 1) throw new Error("game_session_world_binding_conflict");
  return gameSessionWorldBindingReadback(
    db.prepare("SELECT * FROM production_game_session_world_binding WHERE game_session_id=?").get(input.gameSessionId),
  );
}
/**
 * design/105 Slice 0 world-slot release (owner ruling D2-A', 2026-10-05 evening).
 *
 * A create registers the world binding and only then completes the session, so a
 * create that dies between the two - or whose settle closure could not be
 * applied - leaves a slot held by a session that can never settle itself: the
 * per-command `operationId` the terminal settle demands lives only in the dead
 * process's memory (`SLOT WEDGE`). The owner ruled that such a slot is released
 * by a successor that presents BOTH the holder's own handle and a native lease
 * verdict proving the holder's lease gone, and nothing weaker:
 *
 * - The handle is what makes "the holder I release is the holder I observed"
 *   checkable. A caller that knows only the slot cannot manufacture the holder's
 *   identity, and a second caller racing the same slot fails on the handle
 *   instead of guessing twice.
 * - The proof is the native lease verdict - the state of the holder's own
 *   same-name mutex probe - carried together with the holder it was obtained
 *   for. Only the `holderGone` direction releases, because only there did the
 *   probe show nothing holds the lease any more; the other outcome is refused as
 *   "not proven gone" (`holderNotProvenGone`) and is never reported as "alive",
 *   since a held name proves only that some handle exists and Windows cannot
 *   attribute it. A caller-asserted string, a plain object or a structured clone
 *   of a verdict is not a weaker proof - it is no proof at all - and a proof
 *   whose correlation is not this row's holder is no proof for this slot either;
 *   the reader rejects all of them before this operation looks at anything but
 *   the handle. See
 *   `ProductionGameSessionWorldBindingSlotReleaseProof` for why the correlation
 *   is what makes the verdict non-substitutable, and for the trust boundary this
 *   operation deliberately does not close.
 * - Success reuses the one settle body above, so the holder lands on the
 *   canonical terminal row pair inside a single transaction. No row is deleted,
 *   the duplicate-slot rule is untouched, the CAS revision semantics are the
 *   settle's own, and `terminal` stays sticky.
 * - A repeated call is a bounded refusal (`holderTerminal`), never a silent
 *   no-op: a no-op would report success for a call that released nothing.
 *
 * Rows whose holder has no handle are unreleasable by construction, and are not
 * pretend-fixable here: the handle column is NOT NULL, so no holder without a
 * handle can be written, and a store written before this column existed is
 * refused at open by the physical-signature check
 * (`unsupported_production_store_schema`) rather than being read with unknown
 * holders or backfilled. Backfilling would have to invent the handle of a dead
 * attempt, which is exactly the guess this ruling forbids; disposing of such a
 * store is an out-of-band operation.
 */
function releaseGameSessionWorldBindingSlot(
  db: DatabaseSync,
  bootstrap: ProductionBootstrapContext,
  input: ProductionGameSessionWorldBindingSlotReleaseInput,
): ProductionGameSessionWorldBinding {
  if (!validGameSessionWorldBindingSlotReleaseInput(input)) throw new Error("invalid_game_session_world_binding");
  return transaction(db, () => {
    validateExpectedBootstrap(db, bootstrap);
    rejectQuarantined(db);
    const row = selectGameSessionWorldBindingSlotRow(db, input.integrationId, input.bindingRef);
    if (!row) throw new Error(productionGameSessionWorldBindingSlotRelease.slotMissing);
    // The handle is checked before anything else is revealed: a caller that
    // cannot present this holder's identity gets the same bounded refusal
    // whether the holder is live, dead or already settled, so the operation
    // never becomes an oracle for slots a caller does not hold.
    if (row.holder_handle !== input.holderHandle)
      throw new Error(productionGameSessionWorldBindingSlotRelease.handleMismatch);
    if (row.status !== "registered") throw new Error(productionGameSessionWorldBindingSlotRelease.holderTerminal);
    // Only the free-lease direction releases. The other outcome is refused as
    // "not proven gone": the probe's held direction cannot be promoted into
    // "the holder is alive" (see `holderNotProvenGone`), and it cannot be read
    // as gone either.
    const verdict = readGameSessionWorldBindingSlotReleaseProof(input.proof, row.holder_handle);
    if (verdict !== productionGameSessionWorldBindingSlotLeaseVerdict.holderGone)
      throw new Error(productionGameSessionWorldBindingSlotRelease.holderNotProvenGone);
    return settleRegisteredGameSessionWorldBinding(db, {
      gameSessionId: row.game_session_id,
      integrationId: input.integrationId,
      // The holder's own command identity is used here precisely because the
      // successor does not know it: the release is not a replay of the dead
      // command, it is the same settle applied to the holder the slot names.
      operationId: row.operation_id,
      expectedRevision: row.revision,
    });
  });
}
function validGameSessionWorldBindingSlotReleaseInput(
  value: unknown,
): value is ProductionGameSessionWorldBindingSlotReleaseInput {
  return (
    exactPlainDataObject(value, ["integrationId", "bindingRef", "holderHandle", "proof"]) &&
    safeId(value.integrationId) &&
    validOpaqueWorldBindingRef(value.bindingRef) &&
    validOpaqueWorldBindingRef(value.holderHandle)
  );
}
/**
 * Reads a release proof - the native lease verdict plus the holder it was
 * obtained for - or refuses with the release's own bounded code. A
 * caller-asserted string, a look-alike, a structured clone, a missing verdict
 * and a proof correlated to another holder are all the same refusal: none of
 * them is a usable verdict for THIS slot, and refusing them alike keeps this
 * operation from becoming an oracle for whether the holder's lease is gone,
 * still held, or already settled.
 */
function readGameSessionWorldBindingSlotReleaseProof(
  proof: unknown,
  holderHandle: string,
): ProductionGameSessionWorldBindingSlotLeaseVerdict {
  if (
    !exactPlainDataObject(proof, ["verdict", "holderHandle"]) ||
    !validOpaqueWorldBindingRef(proof.holderHandle) ||
    proof.holderHandle !== holderHandle
  )
    throw new Error(productionGameSessionWorldBindingSlotRelease.proofInvalid);
  try {
    return readGameSessionWorldBindingSlotLeaseVerdict(proof.verdict);
  } catch {
    throw new Error(productionGameSessionWorldBindingSlotRelease.proofInvalid);
  }
}
function strictEmpty(db: DatabaseSync): boolean {
  return [
    "production_active_selection",
    "production_surface_session",
    "production_continuity_thread",
    "production_continuity_event",
    "production_game_session",
    "production_game_lease",
    "production_game_intent",
    "production_game_session_metadata",
    "production_game_session_world_binding",
    "production_continuity_command",
    "production_quarantine",
    "production_initial_chat_saga",
    "production_saga_operation",
    "production_saga_receipt",
  ].every((table) => count(db, table) === 0);
}
function readSaga(db: DatabaseSync): ProductionSagaReadback {
  const p = db.prepare("SELECT * FROM production_partition WHERE singleton=1").get() as any,
    saga = db.prepare("SELECT * FROM production_initial_chat_saga WHERE singleton=1").get() as any;
  if (!p || !saga) throw new Error("saga_materialization_invalid");
  const receipt = saga.receipt_json === null ? null : parse(saga.receipt_json);
  if (receipt !== null && (!validReceipt(receipt) || digest(receipt) !== saga.receipt_digest))
    throw new Error("saga_receipt_corrupt");
  return Object.freeze({
    phase: saga.phase,
    vector: {
      partitionRevision: p.partition_revision,
      fenceEpoch: p.fence_epoch,
      selectionRevision: p.selection_revision,
    },
    chatThreadId: saga.chat_thread_id,
    chatSurfaceSessionId: saga.chat_surface_session_id,
    receipt,
  });
}
