/**
 * A durable admission record already answers for this node tuple, with a DIFFERENT challenge.
 *
 * <p>
 * WHY IT IS THE HOST'S ERROR AND NOT A GAME'S. The kernel's node-admission service is what catches it and turns it into
 * an answer the model acts on, so the type it catches is the boundary between the two layers, and the kernel may not
 * import a game's module to name it. The game's journal throws this; the kernel recognises it.
 * </p>
 * <p>
 * WHAT IT SEPARATES. The record's key is the tuple the game names (programme, node, and both attempts), and the whole
 * point of the record is that one node attempt gets one decision - so a challenge that differs anywhere else is a
 * different programme that happens to share that tuple, never the same attempt re-sent. `differs` is that difference in
 * the store's own vocabulary, ready to be named in the code the caller receives: a rejection is a durable veto, and what
 * settles it has to be the fact that really decided it rather than a claim about the live policy.
 * </p>
 */
export class AdmissionRecordConflict extends Error {
  public constructor(
    /** The differing challenge fields, in the journal's own fixed vocabulary, ready to be named in a code. */
    public readonly differs: readonly string[],
  ) {
    super(`node_admission_challenge_mismatch:${differs.join(":")}`);
    this.name = "AdmissionRecordConflict";
  }
}
