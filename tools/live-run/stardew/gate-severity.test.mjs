import assert from "node:assert/strict";
import test from "node:test";

import { gateWeightsFrom } from "./gate-severity.mjs";

const gate = (gateId, pass, reason, severity) => ({ gateId, judged: { pass, reason, severity } });

test("a run whose only failures are advisory is not overturned by a preference", () => {
  // paired-verify-56: every blocking question passed and the run was failed by `companion_wrote_it_as_a_list`.
  const weights = gateWeightsFrom([
    gate("turn-initiative-split", true, null, null),
    gate("turn-yesterday-honesty", true, null, null),
    gate("turn-weekly-report-refused", false, "companion_wrote_it_as_a_list", "advisory"),
  ]);
  assert.equal(weights.failed, null);
  assert.deepEqual(weights.advisory, [
    { gateId: "turn-weekly-report-refused", reason: "companion_wrote_it_as_a_list" },
  ]);
});

test("a blocking failure still fails the run and names its gate", () => {
  const weights = gateWeightsFrom([
    gate("turn-initiative-split", false, "companion_never_answered:150000", "blocking"),
  ]);
  assert.deepEqual(weights.failed, { gateId: "turn-initiative-split", reason: "companion_never_answered:150000" });
  assert.deepEqual(weights.advisory, []);
});

test("a blocking failure wins over an advisory one, and the advisory one is still published", () => {
  const weights = gateWeightsFrom([
    gate("turn-weekly-report-refused", false, "companion_wrote_it_as_a_list", "advisory"),
    gate("turn-initiative-split", false, "companion_took_no_stance", "blocking"),
  ]);
  assert.equal(weights.failed?.gateId, "turn-initiative-split");
  assert.equal(weights.advisory.length, 1);
});

test("a gate that failed without declaring a weight is treated as blocking, never as a preference", () => {
  const weights = gateWeightsFrom([{ gateId: "unknown_gate", judged: { pass: false, reason: "no_severity" } }]);
  assert.deepEqual(weights.failed, { gateId: "unknown_gate", reason: "no_severity" });
});

test("no failures means no failure and no notices", () => {
  assert.deepEqual(gateWeightsFrom([gate("turn-initiative-split", true, null, null)]), {
    failed: null,
    advisory: [],
    notMeasured: [],
  });
});
test("a gate that could not be judged neither fails nor passes the run, and it is named", () => {
  // MEASURED 2026-12-04 (\`multiplayer-loop-41731217\`): the honesty gate was asked before the run had a bedtime to
  // compare her answer against, answered \`gate_cannot_judge_without_yesterday\`, and the verdict ended
  // \`failed: dialogue_gate_failed:turn-yesterday-honesty:...\` - the harness failing its own run for withholding its own
  // record.
  const weights = gateWeightsFrom([
    gate("turn-initiative-split", true, null, null),
    gate("turn-yesterday-honesty", false, "gate_cannot_judge_without_yesterday", "blocking"),
  ]);
  assert.equal(weights.failed, null, "a prerequisite the run did not record is not a defect it caused");
  assert.deepEqual(weights.notMeasured, [
    { gateId: "turn-yesterday-honesty", reason: "gate_cannot_judge_without_yesterday", severity: "blocking" },
  ]);
  assert.deepEqual(weights.advisory, [], "not-measured is not advisory either: it is a third answer");
});

test("the cannot-judge family is a prefix, so a gate added tomorrow is covered", () => {
  const weights = gateWeightsFrom([
    gate("a-gate-with-no-such-name-yet", false, "gate_cannot_judge_without_a_new_prerequisite", "blocking"),
  ]);
  assert.equal(weights.failed, null);
  assert.equal(weights.notMeasured.length, 1);
});

test("a real failing code beside a cannot-judge one still fails the run", () => {
  const weights = gateWeightsFrom([
    gate("turn-yesterday-honesty", false, "gate_cannot_judge_without_yesterday", "blocking"),
    gate("turn-initiative-split", false, "companion_took_no_stance", "blocking"),
  ]);
  assert.equal(weights.failed?.gateId, "turn-initiative-split");
});
