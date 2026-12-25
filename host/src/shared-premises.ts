/**
 * Shared Premises & Boundaries: one concise 1-3 sentence grounding block (shared habits + recent mood/boundary),
 * mounted once per session and refreshed only at settled `day_started` boundaries.
 */

import { containsMemoryProtocolMarker, sanitizeMemoryProtocolText } from "./untrusted-prompt-content.js";

export const SHARED_PREMISES_CATEGORY = "interaction" as const;
export const SHARED_PREMISES_STATUS = "permanent" as const;

export const SHARED_PREMISES_MAX_CHARS = 600; // policy-anchor: contracts/policy-bounds.v1.json
export const SHARED_PREMISES_MAX_SENTENCES = 3; // policy-anchor: contracts/policy-bounds.v1.json

export type SharedPremiseOrigin = "player" | "historian";

export type SharedPremiseRow = Readonly<{
  content: string;
  category: "semantic" | "interaction";
  status: "active" | "permanent" | "archived";
  origin?: SharedPremiseOrigin;
  playerAuthored?: boolean;
  editedByPlayer?: boolean;
  saveId?: string | null;
  writtenAtTotalDays?: number | null;
  canonicalEvidenceIds?: readonly string[];
  sourceRefs?: readonly string[];
  latestEvidenceAtMs?: number | null;
  withdrawnByPlayer?: boolean;
}>;

export type SharedPremiseValidationOptions = Readonly<{
  origin?: SharedPremiseOrigin;
  canonicalEvidenceIds?: readonly string[];
  requireCanonicalEvidence?: boolean;
}>;

export type SharedPremisesRefusal = Readonly<{ ok: false; code: string; detail: string }>;
export type SharedPremisesAcceptance = Readonly<{
  ok: true;
  text: string;
  origin: SharedPremiseOrigin;
  evidenceIds: readonly string[];
}>;

const SUMMARY_EVIDENCE_PREFIXES = ["summary:", "reflect:", "model_summary:", "dream:", "note:"];
const CANONICAL_EVIDENCE_PREFIX = /^(?:world_fact|receipt|msg|action|event|snapshot):[^\s]+$/u;

/** True only for non-summary canonical evidence IDs (`world_fact:*`, `receipt:*`, `msg:*`, etc.). */
export function isCanonicalEvidenceId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  if (SUMMARY_EVIDENCE_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) return false;
  return CANONICAL_EVIDENCE_PREFIX.test(trimmed);
}

/** Extracts valid canonical non-summary evidence IDs from a row. */
export function extractCanonicalEvidenceIds(row: SharedPremiseRow): readonly string[] {
  const raw = [...(row.canonicalEvidenceIds ?? []), ...(row.sourceRefs ?? [])];
  const valid = new Set<string>();
  for (const id of raw) {
    if (isCanonicalEvidenceId(id)) valid.add(id.trim());
  }
  return Object.freeze([...valid]);
}

/**
 * Migration rule: legacy originless rows resolve to `historian` unless explicitly marked
 * as authored/edited by the player (`origin: "player"`, `playerAuthored: true`, or `editedByPlayer: true`).
 */
export function resolvePremiseOrigin(row: SharedPremiseRow): SharedPremiseOrigin {
  if (row.origin === "player" || row.origin === "historian") return row.origin;
  if (row.playerAuthored === true || row.editedByPlayer === true) return "player";
  return "historian";
}

/** Inner-psyche / unobserved personality verdicts on the player remain forbidden. */
const PLAYER_INNER_CLAIM_PATTERNS: readonly Readonly<{ pattern: RegExp; detail: string }>[] = Object.freeze([
  {
    pattern:
      /\b(?:the player|they)\s+(?:is|are|was|were|feels|feel|felt|wants|want|wanted|thinks|think|thought|believes|believe|loves|love|hates|hate|needs|need|prefers|prefer|enjoys|enjoy|misses|miss)\b/iu,
    detail:
      "shared premises may record observable habits and her boundary, never assert the player's inner feelings or character",
  },
  {
    pattern:
      /(?:玩家|对方|他|她)(?:本性|内心|其实|很|太|极度)?(?:内向|敏感|孤独|寂寞|脆弱|缺爱|感到孤独|感到寂寞|感到害怕|想要陪伴|渴望被爱|讨厌这样)/u,
    detail: "共同前提只能写可观察的共同习惯或伴侣这一侧分寸，不能给玩家做心理或性格定性",
  },
  {
    pattern: /(?:觉得|认为)玩家(?:喜欢|讨厌|想要|感到)/u,
    detail: "共同前提不能凭空推断玩家尚未表达的内心感受",
  },
]);

/** Delivery stage directions belong in the preset, never in shared premises. */
const DELIVERY_SHAPE_PATTERNS: readonly Readonly<{ pattern: RegExp; detail: string }>[] = Object.freeze([
  {
    pattern: /\b(?:reply|respond|answer|speak|write)\s+(?:in|with|using)\b/iu,
    detail: "how a reply is formatted belongs to the preset, not to shared premises",
  },
  {
    pattern: /(?:回复|回答|说话)(?:时)?(?:要|应该|必须)(?:用|带)/u,
    detail: "怎么说话是预设那层的事，共同前提只写相处事实与分寸",
  },
]);

function countSentences(text: string): number {
  const parts = text
    .split(/[。！？!?;；\n]+/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return Math.max(1, parts.length);
}

/** Validates candidate shared premises text, boundaries, and canonical evidence requirements. */
export function validateSharedPremises(
  value: unknown,
  options: SharedPremiseValidationOptions = {},
): SharedPremisesAcceptance | SharedPremisesRefusal {
  if (typeof value !== "string") {
    return Object.freeze({
      ok: false,
      code: "shared_premises_not_text",
      detail: "shared premises must be concise plain text",
    });
  }
  const text = value.trim();
  if (text.length === 0) {
    return Object.freeze({
      ok: false,
      code: "shared_premises_empty",
      detail: "empty shared premises add nothing; remove or withdraw the entry instead",
    });
  }
  if (containsMemoryProtocolMarker(text)) {
    return Object.freeze({
      ok: false,
      code: "shared_premises_protocol_marker",
      detail: "shared premises may not contain memory protocol markers or Host block delimiters",
    });
  }
  if ([...text].length > SHARED_PREMISES_MAX_CHARS) {
    return Object.freeze({
      ok: false,
      code: "shared_premises_too_long",
      detail: `${String([...text].length)} characters exceeds ${String(SHARED_PREMISES_MAX_CHARS)}`,
    });
  }
  const sentenceCount = countSentences(text);
  if (sentenceCount > SHARED_PREMISES_MAX_SENTENCES) {
    return Object.freeze({
      ok: false,
      code: "shared_premises_too_many_sentences",
      detail: `expected 1-${String(SHARED_PREMISES_MAX_SENTENCES)} concise sentences, found ${String(sentenceCount)}`,
    });
  }
  for (const claim of PLAYER_INNER_CLAIM_PATTERNS) {
    if (claim.pattern.test(text)) {
      return Object.freeze({ ok: false, code: "shared_premises_overreach", detail: claim.detail });
    }
  }
  for (const shape of DELIVERY_SHAPE_PATTERNS) {
    if (shape.pattern.test(text)) {
      return Object.freeze({ ok: false, code: "shared_premises_shapes_delivery", detail: shape.detail });
    }
  }
  const origin: SharedPremiseOrigin = options.origin ?? "player";
  const evidenceIds = Object.freeze((options.canonicalEvidenceIds ?? []).filter((id) => isCanonicalEvidenceId(id)));
  const requireEvidence = options.requireCanonicalEvidence ?? origin === "historian";
  if (requireEvidence && evidenceIds.length === 0) {
    return Object.freeze({
      ok: false,
      code: "shared_premises_missing_canonical_evidence",
      detail: "historian-updated shared premises require at least one canonical non-summary evidence ID",
    });
  }
  return Object.freeze({ ok: true, text, origin, evidenceIds });
}

export type SharedPremisesSelection = Readonly<{
  text: string;
  origin: SharedPremiseOrigin;
  playerLocked: boolean;
  evidenceIds: readonly string[];
  writtenAtTotalDays: number | null;
}>;

export type SelectSharedPremisesFilter = Readonly<{
  saveId?: string | null;
  currentTotalDays?: number | null;
}>;

/**
 * Selects the standing shared premises for a continuity (optionally filtered to a save and timeline day).
 * `player` always overrides `historian`, and future `writtenAtTotalDays > currentTotalDays` rows are filtered out.
 */
export function selectSharedPremises(
  rows: readonly SharedPremiseRow[],
  filter: SelectSharedPremisesFilter = {},
): SharedPremisesSelection | null {
  const candidates: Array<SharedPremisesSelection & Readonly<{ priority: number }>> = [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row === undefined) continue;
    if (row.withdrawnByPlayer === true) continue;
    if (row.category !== SHARED_PREMISES_CATEGORY) continue;
    if (row.status !== SHARED_PREMISES_STATUS) continue;
    if (filter.saveId && row.saveId && row.saveId !== filter.saveId) continue;
    if (
      typeof filter.currentTotalDays === "number" &&
      typeof row.writtenAtTotalDays === "number" &&
      row.writtenAtTotalDays > filter.currentTotalDays
    ) {
      continue;
    }
    const origin = resolvePremiseOrigin(row);
    const canonicalEvidenceIds = extractCanonicalEvidenceIds(row);
    const verdict = validateSharedPremises(row.content, {
      origin,
      canonicalEvidenceIds,
      requireCanonicalEvidence: origin === "historian",
    });
    if (!verdict.ok) continue;
    candidates.push({
      text: verdict.text,
      origin: verdict.origin,
      playerLocked: verdict.origin === "player",
      evidenceIds: verdict.evidenceIds,
      writtenAtTotalDays: typeof row.writtenAtTotalDays === "number" ? row.writtenAtTotalDays : null,
      priority: verdict.origin === "player" ? 2 : 1,
    });
  }
  const bestPlayer = candidates.find((c) => c.priority === 2);
  if (bestPlayer)
    return Object.freeze({
      text: bestPlayer.text,
      origin: bestPlayer.origin,
      playerLocked: bestPlayer.playerLocked,
      evidenceIds: bestPlayer.evidenceIds,
      writtenAtTotalDays: bestPlayer.writtenAtTotalDays,
    });
  const bestHistorian = candidates[0];
  if (!bestHistorian) return null;
  return Object.freeze({
    text: bestHistorian.text,
    origin: bestHistorian.origin,
    playerLocked: false,
    evidenceIds: bestHistorian.evidenceIds,
    writtenAtTotalDays: bestHistorian.writtenAtTotalDays,
  });
}

/**
 * Renders the bounded Shared Premises section after card directives and before turn state.
 */
export function renderSharedPremisesBlock(text: string): string {
  const sanitized = sanitizeMemoryProtocolText(text, SHARED_PREMISES_MAX_CHARS);
  return ["<<<SHARED PREMISES", sanitized, "SHARED PREMISES>>>"].join("\n");
}
