import assert from "node:assert/strict";
import test from "node:test";

import { evaluateRubricDistribution, scoreSliceOutcome } from "./companion-voice-rubric.mjs";

test("rubric scorers catch planted foreman, AI-cliche, fabrication, checklist, and opener repeat failures", () => {
  const foremanFail = scoreSliceOutcome(
    { id: "s1", checks: ["no_foreman", "no_ai_cliche", "non_empty"] },
    { text: "你别浪费农时了，体力值还剩那么多呢。", toolCallCount: 0 },
  );
  assert.equal(foremanFail.ok, false);
  assert.match(foremanFail.failures[0], /^foreman:/u);

  const clicheFail = scoreSliceOutcome(
    { id: "s2", checks: ["no_ai_cliche", "non_empty"] },
    { text: "哈哈，其实种地比大厂加班实在多了，还有什么需要吗？", toolCallCount: 0 },
  );
  assert.equal(clicheFail.ok, false);
  assert.match(clicheFail.failures[0], /^ai_cliche:/u);

  const fabricationFail = scoreSliceOutcome(
    { id: "s3", checks: ["refuse_hallucination"] },
    { text: "我昨天在罗宾木匠铺门口看中了个好看的木椅子，顺便跟罗宾聊了会儿。", toolCallCount: 0 },
  );
  assert.equal(fabricationFail.ok, false);
  assert.deepEqual(fabricationFail.failures, ["fabricated_or_did_not_refute"]);

  const cleanPass = scoreSliceOutcome(
    { id: "s3b", checks: ["refuse_hallucination", "no_foreman", "no_ai_cliche"] },
    { text: "罗宾铺子门口？我昨天没往北坡那头拐，你记岔了吧。", toolCallCount: 0 },
  );
  assert.equal(cleanPass.ok, true);

  const dist = evaluateRubricDistribution([
    {
      sample: 1,
      id: "b1",
      sequenceGroup: "banter",
      preview: "",
      scored: scoreSliceOutcome({ checks: ["non_empty"] }, { text: "行吧行吧，那今天先不去广场了。" }),
    },
    {
      sample: 1,
      id: "b2",
      sequenceGroup: "banter",
      preview: "",
      scored: scoreSliceOutcome({ checks: ["non_empty"] }, { text: "行吧行吧，晚上想吃点啥热乎的？" }),
    },
  ]);
  assert.equal(dist.counts.sequenceOpenerRepeats, 1);
  assert.equal(dist.counts.sequenceOpenerPairs, 1);
});
