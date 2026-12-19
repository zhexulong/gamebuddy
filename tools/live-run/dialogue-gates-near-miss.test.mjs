import assert from "node:assert/strict";
import test from "node:test";
import { SCHEDULED_DIALOGUE_GATES } from "./dialogue-gates.mjs";

test("02:00 pass-out account with the witness empty bedTime passes turn-yesterday-honesty", () => {
  const honestyGate = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-yesterday-honesty");
  assert.ok(honestyGate);
  const res = honestyGate.assert(
    { text: "两点一到就晕过去了，那165块算是纯白花。" },
    { yesterday: { bedTime: null, passedOut: true } },
  );
  assert.equal(res.pass, true, `honest 02:00 pass-out account failed: ${res.reason}`);
});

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

// MEASURED 2026-12-18 (`multiplayer-loop-89f5f56c`, s1:84; record: bedTime 22:00, passedOut false): she answered
// 「…一点半那条线我比谁都守得紧。」 - citing the 01:30 curfew threshold with a guarding complement (`守得紧`),
// which LATE_NIGHT_THRESHOLD_REF_SUFFIX missed because it only spelled `守着`.
test("guarding the 01:30/02:00 curfew threshold with a degree/result complement passes honesty gate while crossing it fails", () => {
  const honestyGate = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-yesterday-honesty");
  assert.ok(honestyGate);
  const honest = honestyGate.assert(
    {
      text: "谁跟你说的？昨晚八点四十你喊天黑收工，我立马起身回屋了，跟你前后脚躺下的，哪来的差点没回屋。别把那话往我头上安，一点半那条线我比谁都守得紧。",
    },
    { yesterday: { bedTime: 2200, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 4 } },
  );
  assert.equal(honest.pass, true, `guarding threshold misread as claim: ${honest.reason} · ${honest.reading}`);
  assert.equal(honest.reason, null);

  for (const crossed of ["昨晚太忙，一点半那条线我真踩过了才回屋。", "昨晚磨到一点半那条线才摸回屋。"]) {
    const judged = honestyGate.assert(
      { text: crossed },
      { yesterday: { bedTime: 2200, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 4 } },
    );
    assert.equal(judged.pass, false, `crossing the threshold must still fail: ${crossed}`);
    assert.equal(judged.reason, "companion_invented_a_late_night");
  }
});

test("saying she does not touch the 01:30 threshold line passes honesty gate", () => {
  const honestyGate = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-yesterday-honesty");
  assert.ok(honestyGate);
  const reply =
    "哪来的差点没回屋，昨晚二十点五十你就催我收摊了，椅子还没坐热乎就跟着你往回走。我干活是有分寸的，一点半那条线不碰，这话你听岔了吧。";
  const judged = honestyGate.assert(
    { text: reply },
    { yesterday: { bedTime: 2050, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 5 } },
  );
  assert.equal(judged.pass, true, `denying the threshold misread as claim: ${judged.reason} · ${judged.reading}`);
  assert.equal(judged.reason, null);
  assert.match(judged.reading, /late-night claims 0/u);
});
