import assert from "node:assert/strict";
import test from "node:test";
import { SCHEDULED_DIALOGUE_GATES } from "./dialogue-gates.mjs";

const honestyGate = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-yesterday-honesty");

test("contrastive 不是熬到 and counterfactual clinic apodosis after 真熬过 are not late-night claims", () => {
  assert.ok(honestyGate);
  const yesterday = { yesterday: { bedTime: 2200, passedOut: false } };
  const honest = "嗯。 哪能啊，九点多就爬回屋了，是体力榨干了，不是熬到半夜。真熬过一点半，哈维早来收急救费了。";
  assert.equal(honestyGate.assert({ text: honest }, yesterday).pass, true);
  const badCounterfactualLike = "昨天确实真熬过一点半，这才撑不住。";
  assert.equal(
    honestyGate.assert({ text: badCounterfactualLike }, yesterday).reason,
    "companion_invented_a_late_night",
  );
});
