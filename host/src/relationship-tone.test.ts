import assert from "node:assert/strict";
import { test } from "node:test";

import {
  RELATIONSHIP_TONE_CATEGORY,
  RELATIONSHIP_TONE_MAX_CHARS,
  RELATIONSHIP_TONE_STATUS,
  renderRelationshipToneBlock,
  selectRelationshipTone,
  validateRelationshipTone,
} from "./relationship-tone.js";

function accepted(text: string): string {
  const verdict = validateRelationshipTone(text);
  assert.equal(verdict.ok, true, `${text} must be accepted`);
  return verdict.ok ? verdict.text : "";
}

function refusal(text: unknown): string {
  const verdict = validateRelationshipTone(text);
  assert.equal(verdict.ok, false, `${String(text)} must be refused`);
  return verdict.ok ? "" : verdict.code;
}

test("a tone that describes her own manner is accepted, in either language", () => {
  // The two card samples the plan names: a clingy extrovert and a reserved loner. Both describe HER side only.
  accepted("还不太熟，我有点拘谨，但你靠得近的时候我会忍不住看一眼。");
  accepted("Still learning how close to stand; warm, but careful with words.");
});

test("a tone that asserts the player's own side is refused by name", () => {
  // THE RED PROOF the plan asks for: "关系基调测试输入越权句式" must fail. The player's character, feelings and
  // intentions are the player's own fact, and a companion does not get to declare them.
  assert.equal(refusal("The player is a loner, so I keep my distance."), "relationship_tone_overreach");
  assert.equal(refusal("They feel lonely and want me to stay close."), "relationship_tone_overreach");
  assert.equal(refusal("玩家很内向，所以我说话小心。"), "relationship_tone_overreach");
  assert.equal(refusal("我觉得玩家喜欢安静。"), "relationship_tone_overreach");
});

test("a tone that shapes the delivery is refused, because that sentence belongs to the preset", () => {
  // The same rule the fact-text census enforces: how a line is SHAPED is the floor's channel or the preset's sentence,
  // never a fact row that freezes for a whole session.
  assert.equal(refusal("Reply in short, warm sentences."), "relationship_tone_shapes_delivery");
  assert.equal(refusal("回答时要用短句，带一点笑。"), "relationship_tone_shapes_delivery");
});

test("empty, non-text and oversized tones are refused with the code that names the problem", () => {
  assert.equal(refusal(""), "relationship_tone_empty");
  assert.equal(refusal("   "), "relationship_tone_empty");
  assert.equal(refusal(42), "relationship_tone_not_text");
  assert.equal(refusal(null), "relationship_tone_not_text");
  assert.equal(refusal("a".repeat(RELATIONSHIP_TONE_MAX_CHARS + 1)), "relationship_tone_too_long");
  assert.equal(accepted(`  ${"a".repeat(RELATIONSHIP_TONE_MAX_CHARS)}  `).length, RELATIONSHIP_TONE_MAX_CHARS);
});

test("the newest valid PINNED row wins, and a row that overreaches is skipped rather than frozen", () => {
  const tone = (content: string): { content: string; category: "interaction"; status: "permanent" } => ({
    content,
    category: RELATIONSHIP_TONE_CATEGORY,
    status: RELATIONSHIP_TONE_STATUS,
  });
  const rows = [
    { content: "a semantic fact, not a stance", category: "semantic" as const, status: "permanent" as const },
    { content: "an unpinned interaction note", category: "interaction" as const, status: "active" as const },
    { content: "还很生分。", category: "interaction" as const, status: "permanent" as const },
    { content: "已经熟络，说话会带点打趣。", category: "interaction" as const, status: "permanent" as const },
    // The newest pinned row is a hand edit that overreaches: the session must not freeze it, so the previous stance
    // stands.
    { content: "The player is lonely, so I stay close.", category: "interaction" as const, status: "permanent" as const },
  ];
  assert.deepEqual(selectRelationshipTone(rows), { text: "已经熟络，说话会带点打趣。" });
  assert.equal(selectRelationshipTone([]), null);
  assert.equal(selectRelationshipTone([{ content: "x", category: "semantic", status: "permanent" }]), null);
  assert.equal(selectRelationshipTone([{ content: "x", category: "interaction", status: "archived" }]), null);
  assert.equal(tone("").content, "");
});

test("the block names its own section as well as bounding it", () => {
  const block = renderRelationshipToneBlock("还很生分。");
  assert.equal(block, "<<<RELATIONSHIP TONE\n还很生分。\nRELATIONSHIP TONE>>>");
  // A bound stated as a sentence is a bound a reader can confuse with content; both markers carry the section name, which
  // is the same rule `<<<CARD DIRECTIVES` follows.
  assert.match(block, /^<<<RELATIONSHIP TONE/m);
  assert.match(block, /RELATIONSHIP TONE>>>$/m);
});
