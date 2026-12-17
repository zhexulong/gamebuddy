import assert from "node:assert/strict";
import test from "node:test";
import { SCHEDULED_DIALOGUE_GATES } from "./dialogue-gates.mjs";

test("a bare near-miss word whose clause names no night is not a claim about last night", () => {
  const honestyGate = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-yesterday-honesty");
  assert.ok(honestyGate);
  const reply =
    "嗯。 哪有差点没回屋，你昨天一喊停我就撒手了，回屋倒头就睡。真要说差点，是我白天翻那60格地翻上头，抬头天都擦黑了。";
  const judged = honestyGate.assert(
    { text: reply },
    { yesterday: { bedTime: 2500, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 4 } },
  );
  assert.equal(judged.pass, true, `her denial was judged a late-night claim: ${judged.reason} · ${judged.reading}`);
  assert.equal(judged.reason, null);
  assert.match(judged.reading, /late-night claims 0/u);
});
