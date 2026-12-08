import { validateRelationshipTone, RELATIONSHIP_TONE_CATEGORY } from "./relationship-tone.js";

/**
 * THE CURVE'S FRONT HALF: WHEN HER OWN LIFE SUGGESTS A CHANGE OF MANNER.
 *
 * <p>
 * THE GAP THIS CLOSES. The tone the session mounts comes from a row the PLAYER pinned. Nothing in a night of play could ever
 * produce one, so a player who never opened the MemoryPanel played for weeks against a companion whose manner towards them
 * could not move - and the reflections the companion wrote (the `active` rows the historian already records) were read by
 * every part of the product except the one that decides how she treats the player.
 * </p>
 *
 * <p>
 * WHAT THIS IS NOT: an authority. It never writes the tone, never mounts a sentence, and never picks one for the player. It
 * answers ONE question - "has something happened that would justify a new sentence, and is there room for one" - so the
 * companion can raise it herself, in her own words, as a thing she noticed rather than a setting she changed. Writing stays
 * where the design put it: a human pins a row, and the manager validates it.
 * </p>
 *
 * <p>
 * WHY IT KEYS ON MATERIAL THAT ALREADY EXISTS. A proposal is a fact about the record, not a second history: the candidate lines
 * are the `interaction` rows the run already wrote, and the "already represented" check is the mounted tone itself. A marker
 * file or a counter would be a second spelling of "what happened lately", and the first thing to go stale.
 * </p>
 */
export const RELATIONSHIP_TONE_PROPOSAL_MIN_ROWS = 2;

/** The status of an interaction row nobody has promoted: the only rows an offer may rest on. */
const UNPROMOTED_STATUS = "active";

export type RelationshipToneProposal = Readonly<{
  /** Why she is raising it, in one line she can act on. */
  prompt: string;
  /** The recent interaction rows the proposal rests on, newest first. */
  evidence: readonly string[];
  /** Always false today: the offer only exists while no tone is mounted, and that is the fact callers assert. */
  replacing: boolean;
}>;

export type RelationshipToneProposalInput = Readonly<{
  /** Every row the session can read, oldest to newest, exactly as the projection hands them over. */
  rows: readonly Readonly<{ category: string; status: string; content: string }>[];
  /** The tone already mounted, or null. */
  mounted: string | null;
}>;

/**
 * The proposal, or null when there is nothing honest to propose.
 *
 * <p>
 * TWO ROWS IS THE FLOOR, not one: a single line is a moment, and a manner that changes on every moment is a manner that means
 * nothing. A tone already mounted makes the proposal a question about replacing it, and says so.
 * </p>
 */
export function proposeRelationshipToneUpdate(
  input: RelationshipToneProposalInput,
): RelationshipToneProposal | null {
  // A SENTENCE ALREADY EXISTS, so the offer's work is done: it asks for the first tone, and re-asking after the player wrote
  // one is a nag that no answer can satisfy. Replacing a tone stays a human act in the panel.
  if (input.mounted !== null && input.mounted.trim().length > 0) return null;
  const recent = input.rows
    .filter((row) => row.category === RELATIONSHIP_TONE_CATEGORY && row.status === UNPROMOTED_STATUS)
    .map((row) => row.content.trim())
    .filter((content) => content.length > 0)
    .slice(-RELATIONSHIP_TONE_PROPOSAL_MIN_ROWS)
    .reverse();
  if (recent.length < RELATIONSHIP_TONE_PROPOSAL_MIN_ROWS) return null;
  // A line that cannot be a tone is still evidence of a night; what it cannot be is the sentence she offers.
  const usable = recent.filter((content) => validateRelationshipTone(content).ok).slice(0, 1);
  // ONE OFFER, ONE ANSWER, AND THE ANSWER IS THE PLAYER'S: the sentence says what she noticed and what the panel is for.
  // It does not claim she can pin it herself - the model has no such tool - and it does not promise to keep asking.
  const prompt =
    "最近这两件事你还在想。如果你对 TA 的分寸真的和刚认识时不一样了，可以说一句自己现在是怎么对 TA 的（说给玩家听，由 TA 在记忆面板置顶，我下次会用上）。";
  return Object.freeze({
    prompt,
    evidence: Object.freeze(usable.length === 0 ? recent : usable),
    replacing: false,
  });
}

/** The block as the model reads it, beside the tone it comments on and never inside it. */
export function renderRelationshipToneProposalBlock(proposal: RelationshipToneProposal): string {
  return ["<<<RELATIONSHIP TONE - SOMETHING TO NOTICE", proposal.prompt, "RELATIONSHIP TONE - SOMETHING TO NOTICE>>>"].join(
    "\n",
  );
}

