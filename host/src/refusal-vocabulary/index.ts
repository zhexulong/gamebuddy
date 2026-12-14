/**
 * The refusal vocabulary a game owes the Host kernel, and the two shapes the Host owns.
 *
 * <p>
 * WHICH HALF LIVES HERE. The kernel renders a refusal on two surfaces that know nothing about which game minted it -
 * the event pump's bodies (`event-pump.ts` reads the Mod's `key=value;...` evidence detail) and the fact brief
 * (`fact-brief.ts` appends the countermeasure to a receipt or a failed plan node). What those two need from a game is
 * two answers and no more: what KIND of blocker a reason code is, and the one sentence a reader can act on. Both shapes
 * and the evidence reader are the Host's; the codes and the sentences are the game's, and they arrive as a
 * `RefusalVocabulary` the composition root hands over. Reading them here instead would put one game's English in the
 * kernel, which is what the physical seam exists to prevent.
 * </p>
 */
export type RefusalBlockerClass = "local" | "path" | "precondition" | "resource";

/** One refusal's countermeasure: the tool to call next, and the sentence that says why. */
export type RefusalRemedy = Readonly<{
  /** The tool to call next, or null when nothing can be called and the reader must wait, read or stop. */
  action: string | null;
  /** One sentence the reader can act on, including the tool name when there is one. */
  guidance: string;
}>;

/** The two questions the kernel asks of a game's refusal codes. */
export type RefusalVocabulary = Readonly<{
  /**
   * The countermeasure this game owes a code, or null when it knows no code by that name.
   *
   * Returning null matters rather than being a fallback: a remedy attached to a code the game does not understand would
   * tell the reader to close a dialogue that is not open.
   */
  describeRemedy(reasonCode: string | null, evidence: unknown): RefusalRemedy | null;
  /**
   * What kind of blocker a code is, or null when this game has never heard of it.
   *
   * Null is not `local`: a caller deciding whether the rest of a plan can still run must not read "I do not know this
   * code" as "this code is harmless".
   */
  blockerClass(reasonCode: string | null): RefusalBlockerClass | null;
  /**
   * Optional action-id -> mounted-tool-name lookup supplied by the selected game for host fact rendering.
   */
  actionToolName?(actionId: string): string | undefined;
}>;

/**
 * The vocabulary of a build that composes no game: every code is one it has never heard of.
 *
 * A caller that renders before its composition attaches a vocabulary states the refusal without the instruction beside
 * it, which is what it knows - never an invented sentence.
 */
export const NO_REFUSAL_VOCABULARY: RefusalVocabulary = Object.freeze({
  describeRemedy: () => null,
  blockerClass: () => null,
  actionToolName: () => undefined,
});

/** The Mod's evidence travels as `{ detail: "key=value;..." }`. */
export function evidenceDetailOf(evidence: unknown): string | null {
  if (typeof evidence === "string") return evidence;
  if (evidence !== null && typeof evidence === "object" && "detail" in evidence) {
    const detail = (evidence as { detail?: unknown }).detail;
    return typeof detail === "string" ? detail : null;
  }
  return null;
}

/** One `key=value` pair out of the Mod's `;`-separated evidence detail. */
export function evidenceField(detail: string | null, key: string): string | null {
  if (detail === null) return null;
  for (const part of detail.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at) === key) return part.slice(at + 1);
  }
  return null;
}
