/**
 * The execution vocabulary every bridge frame speaks: what one execution can be, and which programme asked for it.
 *
 * <p>
 * These are the wire's own words, not one game's: a receipt, a snapshot's in-flight execution and the event pump all read
 * them, and the kernel that consumes them must not have to import a game's protocol module to name them. The game's
 * protocol re-exports this file, so a reader of the Stardew schema still meets one module.
 * </p>
 */

export const EXECUTION_STATES = [
  "accepted",
  "running",
  "meaningful_progress",
  "blocked",
  "invalidated",
  "succeeded",
  "partially_succeeded",
  "failed",
  "cancelled",
  "expired",
  "rejected",
  "uncertain",
] as const;
export type ExecutionState = (typeof EXECUTION_STATES)[number];

export type FactKind = "snapshot" | "execution_receipt" | "semantic_event" | "lifecycle" | "world_fact";

/**
 * Which programme an execution belongs to, as the MOD's OWN JOURNAL states it.
 *
 * <p>
 * WHY THIS IS ON THE WIRE. A receipt used to carry an `executionId` and nothing about the plan that asked for it, so a
 * consumer that had to know whether a `succeeded` receipt was a STEP of a programme or a LONE outcome had to infer it
 * from what happened to be running - and inference of that shape is what produced `turns opened 66 {adapter_ingress: 57}`
 * (`round57`), `88 {adapter_ingress: 79}` (`round59`) and `82 {adapter_ingress: 82}` (`round62`) against 224 programme
 * dispatches. The Mod's journal already binds every execution to the exact node that started it
 * (`NodeExecutionBinding`, minted at the admission boundary), so the fact can say it instead of being guessed at.
 * </p>
 * <p>
 * THREE MEMBERS, AND THE THIRD IS THE POINT. `standalone` says "no programme owns this execution" and `programme` says
 * which one does; both are COMPLETE statements the journal can make. `unattributed` says the journal could not answer -
 * a journal this build could not read, or one that set an older document aside - and it exists so that condition is
 * NAMED (`unattributed_execution:<id>`) rather than spelled as an absent field the reader resolves for itself, by time or
 * by whatever is in flight. Every guess this repository made about a receipt came from exactly that absence.
 * </p>
 */
export type ExecutionOrigin =
  | Readonly<{ kind: "programme"; programId: string; nodeId: string }>
  | Readonly<{ kind: "standalone" }>
  | Readonly<{ kind: "unattributed" }>;
