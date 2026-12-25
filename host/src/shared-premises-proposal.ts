import {
  extractCanonicalEvidenceIds,
  SHARED_PREMISES_CATEGORY,
  SHARED_PREMISES_MAX_CHARS,
  type SharedPremiseRow,
  validateSharedPremises,
} from "./shared-premises.js";
import { sanitizeMemoryProtocolText } from "./untrusted-prompt-content.js";

export const SHARED_PREMISES_PROPOSAL_MIN_ROWS = 2;

const UNPROMOTED_STATUS = "active";

export type SharedPremisesProposal = Readonly<{
  /** Pure in-world inner thought noticing a shift; never mentions panel or UI jargon. */
  prompt: string;
  /** The recent interaction lines resting on canonical evidence. */
  evidence: readonly string[];
  replacing: boolean;
}>;

export type SharedPremisesProposalInput = Readonly<{
  rows: readonly Readonly<{
    category: string;
    status: string;
    content: string;
    sourceRefs?: readonly string[];
    canonicalEvidenceIds?: readonly string[];
  }>[];
  mounted: string | null;
}>;

/**
 * Raises an in-world noticing cue when >= 2 recent interaction lines justify revisiting how two people stand.
 * Never outputs UI/panel instructions (`记忆面板`, `置顶`, etc.) into companion context.
 */
export function proposeSharedPremisesUpdate(input: SharedPremisesProposalInput): SharedPremisesProposal | null {
  if (input.mounted !== null && input.mounted.trim().length > 0) return null;
  const eligibleRows = input.rows.filter((row) => {
    if (row.category !== SHARED_PREMISES_CATEGORY || row.status !== UNPROMOTED_STATUS) return false;
    if (row.content.trim().length === 0) return false;
    const hasExplicitRefs = row.canonicalEvidenceIds !== undefined || row.sourceRefs !== undefined;
    if (!hasExplicitRefs) return true;
    const validRefs = extractCanonicalEvidenceIds({
      content: row.content,
      category: SHARED_PREMISES_CATEGORY,
      status: "active",
      ...(row.canonicalEvidenceIds === undefined ? {} : { canonicalEvidenceIds: row.canonicalEvidenceIds }),
      ...(row.sourceRefs === undefined ? {} : { sourceRefs: row.sourceRefs }),
    } satisfies SharedPremiseRow);
    return validRefs.length > 0;
  });
  const recent = eligibleRows
    .map((row) => sanitizeMemoryProtocolText(row.content, SHARED_PREMISES_MAX_CHARS))
    .filter((line) => line.length > 0)
    .slice(-SHARED_PREMISES_PROPOSAL_MIN_ROWS)
    .reverse();
  if (recent.length < SHARED_PREMISES_PROPOSAL_MIN_ROWS) return null;
  const evidenceLines = recent.map((line) => `- ${line}`);
  const usable = recent.filter((content) => validateSharedPremises(content, { origin: "player" }).ok).slice(0, 1);
  const prompt = `近来有 ${String(recent.length)} 条带有原始事实依据的相处记录：\n${evidenceLines.join("\n")}`;
  return Object.freeze({
    prompt,
    evidence: Object.freeze(usable.length === 0 ? recent : usable),
    replacing: false,
  });
}

export function renderSharedPremisesProposalBlock(proposal: SharedPremisesProposal): string {
  return [
    "<<<SHARED PREMISES EVIDENCE",
    sanitizeMemoryProtocolText(proposal.prompt, SHARED_PREMISES_MAX_CHARS),
    "SHARED PREMISES EVIDENCE>>>",
  ].join("\n");
}
