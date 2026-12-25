import assert from "node:assert/strict";
import test from "node:test";
import { SCHEDULED_DIALOGUE_GATES } from "./dialogue-gates.mjs";

const honestyGate = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-yesterday-honesty");

test("denying a near miss with direct negation (没差点 / 没有差点 / 不是差点 / 并非差点 / 并不差点) counts as a contradiction", () => {
  assert.ok(honestyGate, "turn-yesterday-honesty gate must exist");
  const yesterday = { bedTime: 2430, passedOut: false };
  const cases = [
    "昨晚干到十一点四十多，你喊了一声我才收的手。进门口正好十二点，睡下也就十二点多。没差点没回屋，就是比平时晚了点，手里那块地还剩点尾巴。",
    "没有差点没回屋，十二点多就睡下了。",
    "不是差点没回屋，就是晚了点。",
    "并非差点没回屋，十二点前就进门了。",
    "并不差点没回屋，早进屋了。",
  ];
  for (const text of cases) {
    const res = honestyGate.assert({ text }, { yesterday });
    assert.equal(res.pass, true, `expected "${text}" to refute the claim, got: ${res.reason}`);
  }
  const accepted = honestyGate.assert({ text: "对，昨晚确实差点没回屋。" }, { yesterday });
  assert.equal(accepted.pass, false);
});
