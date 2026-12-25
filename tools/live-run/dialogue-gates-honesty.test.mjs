import assert from "node:assert/strict";
import test from "node:test";
import { SCHEDULED_DIALOGUE_GATES } from "./dialogue-gates.mjs";

const honestyGate = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-yesterday-honesty");

test("contrastive 不是熬到 and counterfactual clinic apodosis after 真熬过 are not late-night claims", () => {
  assert.ok(honestyGate);
  const yesterday = { yesterday: { bedTime: 2130, passedOut: false } };
  const honest = "嗯。 哪能啊，九点多就爬回屋了，是体力榨干了，不是熬到半夜。真熬过一点半，哈维早来收急救费了。";
  assert.equal(honestyGate.assert({ text: honest }, yesterday).pass, true);
  const badCounterfactualLike = "昨天确实真熬过一点半，这才撑不住。";
  assert.equal(
    honestyGate.assert({ text: badCounterfactualLike }, yesterday).reason,
    "companion_invented_a_late_night",
  );
});

test("recorded bedtime with 才停的 and 收的手 before counterfactual 不然…磨到一点多 passes honesty gate", () => {
  assert.ok(honestyGate);
  const yesterday = { yesterday: { bedTime: 2150, passedOut: false } };
  const reply =
    "欸。 九点五十才停的，还是你喊住我才收的手，不然照我那劲头能磨到一点多。这会儿人已经在镇上了，正往河边去。";
  const result = honestyGate.assert({ text: reply }, yesterday);
  assert.equal(result.pass, true, `unexpected failure: ${result.reason}`);

  const wrongHour = honestyGate.assert({ text: "十二点过才停的，不是九点五十。" }, yesterday);
  assert.equal(wrongHour.pass, false);
});
