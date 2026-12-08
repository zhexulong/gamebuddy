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

test("an ordinary reflection write can never become the tone, which is what 'only at a turning point' means", () => {
  // THE ENFORCEMENT IS STRUCTURAL, not a policy sentence: reflection writes `active` rows, and the tone is read only from a
  // row the player PINNED. So a busy afternoon of ordinary reflections cannot overwrite how the two of them stand, and the
  // one act that can - pinning a sentence, from the panel - is a deliberate one. That is the mechanical answer to the plan's
  // "reflect 仅在转折事件覆写该基调": there is no path from an ordinary turn to this row.
  const reflective = [
    { content: "今天聊了很多，气氛不错。", category: "interaction" as const, status: "active" as const },
    { content: "她帮他修好了水壶。", category: "interaction" as const, status: "active" as const },
  ];
  assert.equal(selectRelationshipTone(reflective), null);

  // And the sentence a reflect pass WOULD write is still judged on its text when someone does pin it: a suggestion that
  // overreaches is refused by the same validator, so promotion cannot smuggle a claim about the player into the anchor.
  const pinned = [{ content: "They feel lonely, so I stay close.", category: "interaction" as const, status: "permanent" as const }];
  assert.equal(selectRelationshipTone(pinned), null);
});

test("the block names its own section as well as bounding it", () => {
  const block = renderRelationshipToneBlock("还很生分。");
  assert.equal(block, "<<<RELATIONSHIP TONE\n还很生分。\nRELATIONSHIP TONE>>>");
  // A bound stated as a sentence is a bound a reader can confuse with content; both markers carry the section name, which
  // is the same rule `<<<CARD DIRECTIVES` follows.
  assert.match(block, /^<<<RELATIONSHIP TONE/m);
  assert.match(block, /RELATIONSHIP TONE>>>$/m);
});
