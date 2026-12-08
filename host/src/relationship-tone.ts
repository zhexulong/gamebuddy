/**
 * THE CURRENT RELATIONSHIP TONE: one managed Memory row, one sentence, mounted where the session freezes.
 *
 * <p>
 * WHAT IT IS FOR. A card states who she is and how she treats people in general; it cannot state how the two of them stand
 * RIGHT NOW. That is a fact the product learns from what happened between them, it belongs to the player's own view of her
 * (so it is editable in the Memory panel), and it must modulate her manner rather than her identity - which is why it is
 * mounted after the card's directive and before anything that describes the turn.
 * </p>
 *
 * <p>
 * ONE AUTHORITY, ONE ROW, AND THE ROW IS IDENTIFIED BY THE STORE'S OWN FLAGS. The projection the panel and this reader
 * share publishes `content`, `category`, `status` and authorship - no title, no subject key - so a reserved name is not
 * available to match on. The tone is therefore the INTERACTION memory the player PINNED (`status: "permanent"`), which
 * is the product's own mark for "this is a standing fact", toggled from the same panel that edits the sentence. The
 * newest pinned row that still validates wins; a continuity with none has no tone block at all, which is the state
 * every card starts in.
 * </p>
 *
 * <p>
 * THE TWO THINGS IT MAY NOT DO. It may not assert the PLAYER's character, feelings or intentions - that is the player's
 * own fact, not something a companion gets to declare - and it may not be a stage direction for the delivery ("speak
 * warmly"), which belongs to the preset's sentence. Both are refused by name when the tone is written and again when it is
 * mounted, so a hand-edited row cannot slip past the panel.
 * </p>
 */

/**
 * The category and status a tone row must carry. One spelling, used by the reader and by whatever writes one.
 *
 * <p>
 * `interaction` rather than `semantic`: a tone is about how the two of them stand, which is interaction knowledge, not a
 * fact about the world. `permanent` rather than `active`: the projection's own word for the pinned mark, which is how a
 * player says "this one is a standing fact" from the same panel that edits it.
 * </p>
 */
export const RELATIONSHIP_TONE_CATEGORY = "interaction" as const;
export const RELATIONSHIP_TONE_STATUS = "permanent" as const;

/** A tone longer than this is a diary entry, not a stance. */
export const RELATIONSHIP_TONE_MAX_CHARS = 400;

/** The three fields of one projected Memory row this module reads. */
export type RelationshipToneRow = Readonly<{
  content: string;
  category: "semantic" | "interaction";
  status: "active" | "permanent" | "archived";
}>;

export type RelationshipToneRefusal = Readonly<{ ok: false; code: string; detail: string }>;
export type RelationshipToneAcceptance = Readonly<{ ok: true; text: string }>;

/**
 * Sentences that claim the PLAYER's own side. Written as patterns over the words a tone actually uses rather than as a
 * model call: the refusal must be the same one every time, and it must be a sentence a card author can read and fix.
 */
const PLAYER_CLAIM_PATTERNS: readonly Readonly<{ pattern: RegExp; detail: string }>[] = Object.freeze([
  {
    pattern:
      /\b(?:the player|they|you)\s+(?:is|are|was|were|feels|feel|felt|wants|want|wanted|thinks|think|thought|believes|believe|loves|love|hates|hate|likes|like|needs|need|prefers|prefer|enjoys|enjoy|misses|miss)\b/iu,
    detail: "a tone may describe her own manner, never the player's character, feelings or intentions",
  },
  {
    pattern: /玩家(?:是|很|挺|比较|太|觉得|感到|想要|喜欢|讨厌|相信)/u,
    detail: "基调只描述伴侣自己这一侧的分寸，不能替玩家下判断",
  },
]);

/** Stage directions for the delivery, which belong to the preset's sentence rather than to a fact row. */
const DELIVERY_SHAPE_PATTERNS: readonly Readonly<{ pattern: RegExp; detail: string }>[] = Object.freeze([
  {
    pattern: /\b(?:reply|respond|answer|speak|write)\s+(?:in|with|using)\b/iu,
    detail: "how a line is shaped belongs to the preset's sentence, not to the tone row",
  },
  {
    pattern: /(?:回复|回答|说话)(?:时)?(?:要|应该|必须)(?:用|带)/u,
    detail: "怎么说话是预设那层的事，基调只写相处分寸",
  },
]);

/**
 * Judges one candidate tone. The refusals are named, because the answer is read by whoever typed the sentence.
 */
export function validateRelationshipTone(value: unknown): RelationshipToneAcceptance | RelationshipToneRefusal {
  if (typeof value !== "string") return Object.freeze({ ok: false, code: "relationship_tone_not_text", detail: "a tone is one sentence of text" });
  const text = value.trim();
  if (text.length === 0)
    return Object.freeze({ ok: false, code: "relationship_tone_empty", detail: "an empty tone is no tone; remove the row instead" });
  if (text.length > RELATIONSHIP_TONE_MAX_CHARS)
    return Object.freeze({
      ok: false,
      code: "relationship_tone_too_long",
      detail: `${String(text.length)} characters exceeds ${String(RELATIONSHIP_TONE_MAX_CHARS)}`,
    });
  for (const claim of PLAYER_CLAIM_PATTERNS)
    if (claim.pattern.test(text))
      return Object.freeze({ ok: false, code: "relationship_tone_overreach", detail: claim.detail });
  for (const shape of DELIVERY_SHAPE_PATTERNS)
    if (shape.pattern.test(text))
      return Object.freeze({ ok: false, code: "relationship_tone_shapes_delivery", detail: shape.detail });
  return Object.freeze({ ok: true, text });
}

/**
 * The tone a continuity currently holds, or `null`.
 *
 * <p>
 * The NEWEST pinned row wins, and "newest" is the caller's order - the Memory projection publishes rows in the order it
 * reads them, so this walks from the end rather than inventing a timestamp comparison the projection does not promise. A
 * row that no longer validates is IGNORED rather than mounted: a hand-edited sentence that overreaches is not a stance the
 * session should freeze for its whole life.
 * </p>
 */
export function selectRelationshipTone(rows: readonly RelationshipToneRow[]): Readonly<{ text: string }> | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row === undefined) continue;
    if (row.category !== RELATIONSHIP_TONE_CATEGORY) continue;
    if (row.status !== RELATIONSHIP_TONE_STATUS) continue;
    const verdict = validateRelationshipTone(row.content);
    if (verdict.ok) return Object.freeze({ text: verdict.text });
  }
  return null;
}

/**
 * The block as the model reads it: bounded by Host-owned markers so the section is named as well as bounded, and stated
 * as HER current manner rather than as an instruction about the player.
 */
export function renderRelationshipToneBlock(text: string): string {
  return ["<<<RELATIONSHIP TONE", text, "RELATIONSHIP TONE>>>"].join("\n");
}
