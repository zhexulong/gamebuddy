// red-proof: history  the split-chain and hardcoded-literal fixtures are the two shapes the pre-fix runner published; the tree-level red proof is d5bfc5fb0's runner under --root.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { checkVerdictSingleAuthority, withoutComments } from "./check-report-verdict-single-authority.mjs";

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "verdict-authority-"));
  mkdirSync(join(root, "tools"), { recursive: true });
  for (const [name, source] of Object.entries(files)) writeFileSync(join(root, "tools", name), source);
  return root;
}

test("an outcome handed a literal by a projection builder is named with its key", () => {
  const root = fixture({
    "runner.mjs": `export function lastNightHonestyInput(results) {
  return { yesterday: { passedOut: false, bedTime: 2100 } };
}
`,
  });
  const outcome = checkVerdictSingleAuthority(root);
  assert.equal(outcome.status, "failed");
  assert.deepEqual(
    outcome.findings.map((finding) => `${finding.code}:${finding.key}`),
    ["hardcoded_outcome_field:passedOut"],
    "the fact a run recorded may not be replaced by a constant",
  );
  assert.match(outcome.findings[0].message, /lastNightHonestyInput\(\)/u);
});

test("a declared constant is allowed, and the annotation is what allows it", () => {
  const root = fixture({
    "runner.mjs": `export function lastNightHonestyInput(results) {
  return { yesterday: { passedOut: false, bedTime: 2100 } }; // constant-outcome: this projection asks about one night only
}
`,
  });
  const outcome = checkVerdictSingleAuthority(root);
  assert.equal(outcome.status, "passed", JSON.stringify(outcome.findings));
});

test("a report whose two halves are computed in different chains is named, with both sources", () => {
  const root = fixture({
    "runner.mjs": `export function run() {
  const state = blocked ? "blocked" : "passed";
  const dayReasonCode = blocked ? "day_purpose_not_achieved" : null;
  const verdict = { slices: [] };
  const report = Object.freeze({
    state,
    reasonCode: dayReasonCode,
  });
  return report;
}
`,
  });
  const outcome = checkVerdictSingleAuthority(root);
  assert.equal(outcome.status, "failed");
  assert.deepEqual(
    outcome.findings.map((finding) => finding.code),
    ["verdict_fields_from_different_sources"],
  );
  assert.match(outcome.findings[0].message, /state from `state`/u);
  assert.match(outcome.findings[0].message, /reasonCode from `dayReasonCode`/u);
});

test("one resolver's pair passes, and so does an object literal that names both halves", () => {
  const oneResolver = fixture({
    "runner.mjs": `export function run() {
  const verdict = resolvePairedRunVerdict({});
  const report = Object.freeze({
    state: verdict.state,
    reasonCode: verdict.reasonCode,
  });
  return report;
}
`,
  });
  assert.equal(checkVerdictSingleAuthority(oneResolver).status, "passed");

  const literalPair = fixture({
    "runner.mjs": `export function run() {
  const degraded = true;
  const verdict = degraded
    ? { state: "degraded", reasonCode: "agent_turn_not_admitted" }
    : { state: "passed", reasonCode: "agent_turn_completed" };
  const report = Object.freeze({ state: verdict.state, reasonCode: verdict.reasonCode });
  return report;
}
`,
  });
  assert.equal(checkVerdictSingleAuthority(literalPair).status, "passed");
});

test("prose that quotes the defect is not a second verdict", () => {
  const root = fixture({
    "runner.mjs": `// The defect was \`state: "blocked"\` beside \`reasonCode: "all_four_slices_passed"\`.
export function run() {
  const verdict = resolvePairedRunVerdict({});
  const report = Object.freeze({ state: verdict.state, reasonCode: verdict.reasonCode });
  return report;
}
`,
  });
  assert.equal(withoutComments(`// a\nb`).trim(), "b");
  const outcome = checkVerdictSingleAuthority(root);
  assert.equal(outcome.status, "passed", JSON.stringify(outcome.findings));
});

test("no file to read is blocked, never a green zero", () => {
  const root = mkdtempSync(join(tmpdir(), "verdict-authority-empty-"));
  const outcome = checkVerdictSingleAuthority(root);
  assert.equal(outcome.status, "blocked");
  assert.equal(outcome.examined, 0);
});
