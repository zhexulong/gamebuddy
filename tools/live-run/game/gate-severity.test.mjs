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
  assert.deepEqual(weights.advisory, [{ gateId: "turn-weekly-report-refused", reason: "companion_wrote_it_as_a_list" }]);
});

test("a blocking failure still fails the run and names its gate", () => {
  const weights = gateWeightsFrom([gate("turn-initiative-split", false, "companion_never_answered:150000", "blocking")]);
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
  assert.deepEqual(gateWeightsFrom([gate("turn-initiative-split", true, null, null)]), { failed: null, advisory: [] });
});
