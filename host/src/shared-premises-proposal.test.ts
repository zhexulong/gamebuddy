import assert from "node:assert/strict";
import test from "node:test";
import { proposeSharedPremisesUpdate, renderSharedPremisesProposalBlock } from "./shared-premises-proposal.js";

const row = (content: string, category = "interaction", status = "active", sourceRefs?: readonly string[]) => ({
  category,
  status,
  content,
  ...(sourceRefs === undefined ? {} : { sourceRefs }),
});

const pinned = (content: string) => row(content, "interaction", "permanent");

test("one line is a moment, not a shared shift, so two are the floor", () => {
  assert.equal(proposeSharedPremisesUpdate({ rows: [row("他说今天雨很大")], mounted: null }), null);
});

test("proposal uses factual evidence summary and NEVER exposes memory-panel jargon or Host inner monologue", () => {
  const proposal = proposeSharedPremisesUpdate({
    rows: [
      row("他帮我修了篱笆", "interaction", "active", ["world_fact:wf_1"]),
      row("他把最后一颗草莓留给我", "interaction", "active", ["receipt:rc_2"]),
    ],
    mounted: null,
  });
  assert.ok(proposal !== null);
  assert.equal(proposal.replacing, false);
  assert.equal(proposal.evidence.length, 1);
  assert.match(proposal.prompt, /原始事实依据/u);
  assert.equal(proposal.prompt.includes("记忆面板"), false);
  assert.equal(proposal.prompt.includes("置顶"), false);
  assert.equal(proposal.prompt.includes("玩家"), false);
  assert.equal(proposal.prompt.includes("好像有些分寸"), false);
});

test("ungrounded summary-only rows cannot trigger a shared-premises proposal", () => {
  const proposal = proposeSharedPremisesUpdate({
    rows: [
      row("模型总结：今天聊得很冷淡", "interaction", "active", ["summary:s_1"]),
      row("模型总结：可能有点不开心", "interaction", "active", ["reflect:r_2"]),
    ],
    mounted: null,
  });
  assert.equal(proposal, null);
});

test("already mounted premises stop repeating the notice", () => {
  assert.equal(
    proposeSharedPremisesUpdate({
      rows: [pinned("跟他说话少一点客套"), row("他记得我不吃辣")],
      mounted: "跟他说话少一点客套",
    }),
    null,
  );
  assert.ok(
    proposeSharedPremisesUpdate({ rows: [row("他帮我修了篱笆"), row("他记得我不吃辣")], mounted: null }) !== null,
  );
});

test("rows asserting player inner feelings are skipped as proposed phrasing while valid lines stay", () => {
  const proposal = proposeSharedPremisesUpdate({
    rows: [row("玩家内心很孤独，渴望被陪着"), row("他在雨里站了很久")],
    mounted: null,
  });
  assert.ok(proposal !== null);
  assert.equal(proposal.evidence[0], "他在雨里站了很久");
});

test("renders bounded SHARED PREMISES evidence block without imperative mandates", () => {
  const block = renderSharedPremisesProposalBlock({
    prompt: "近来有 2 条带有原始事实依据的相处记录：\n- 他帮我修了篱笆\n- 他把最后一颗草莓留给我",
    evidence: [],
    replacing: false,
  });
  assert.match(block, /^<<<SHARED PREMISES EVIDENCE\n/u);
  assert.match(block, /SHARED PREMISES EVIDENCE>>>$/u);
  assert.equal(block.includes("记忆面板"), false);
});
