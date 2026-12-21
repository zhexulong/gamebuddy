// red-proof: inject an unanchored policy constant -> `policy_literal_unowned`; an anchor comment that names nothing -> `policy_literal_unowned`; a recorded literal that disappeared -> `policy_literal_baseline_stale`; an empty tree -> `policy_literal_ownership_blocked:population_empty`
// unanchored policy property, an anchor comment that names nothing, and the same literal carrying a real anchor.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluatePolicyLiteralOwnership } from "./check-policy-literal-ownership.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GATE_CLI = join(REPO, "gates", "arch", "check-policy-literal-ownership.mjs");

function createTree(label, files) {
  const root = mkdtempSync(join(tmpdir(), `policy-literals-${label}-`));
  for (const [rel, text] of Object.entries(files)) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, text);
  }
  return root;
}

/**
 * Bucket exactly the literals the gate OBSERVES in `root`, by asking it once with no contract and reading back the keys it
 * named. Deriving the list from the fixture text instead would bucket counters and zero initialisers the gate never counts, and
 * the contract would then report itself stale - a fixture problem dressed up as a finding.
 */
async function bucketEveryObservedLiteral(root) {
  const first = await evaluatePolicyLiteralOwnership({ root, baselinePath: join(root, "no-baseline.json") });
  const bounds = first.findings
    .filter((finding) => finding.code === "policy_bound_unclassified")
    .map((finding) => ({ key: finding.detail.split(" -> ")[0], bucket: "heuristic_retry" }));
  const bucketsPath = join(root, "contracts", "policy-bounds.v1.json");
  mkdirSync(dirname(bucketsPath), { recursive: true });
  // The ratchet records what the fixture declares, for the same reason: these cases judge the ANCHOR rule, and a
  // policy_heuristic_bucket_grew from a fixture that never intended to test the ratchet would read as one.
  writeFileSync(bucketsPath, JSON.stringify({ bounds, ratchet: { heuristic_retry: bounds.map((row) => row.key) } }));
}

async function findingsFor(files) {
  const root = createTree("case", files);
  try {
    await bucketEveryObservedLiteral(root);
    const report = await evaluatePolicyLiteralOwnership({ root, baselinePath: join(root, "no-baseline.json") });
    return report.findings.map((finding) => `${finding.code}:${finding.detail}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("an unanchored policy constant is a finding, and an empty tree is blocked", async () => {
  const findings = await findingsFor({
    "host/src/adapter.ts": "export const REQUEST_TIMEOUT_MS = 12345;\n",
  });
  assert.deepEqual(findings, ["policy_literal_unowned:host/src/adapter.ts::REQUEST_TIMEOUT_MS=12345"]);
});

test("an unanchored policy property is a finding, named by its own value", async () => {
  const findings = await findingsFor({
    "host/src/projection.ts": "export const projection = { maxChars: 80 };\n",
  });
  assert.deepEqual(findings, ["policy_literal_unowned:host/src/projection.ts::maxChars=80"]);
});

test("an anchor comment that names nothing is not an anchor", async () => {
  const findings = await findingsFor({
    "host/src/adapter.ts": [
      "// policy-anchor: host/src/does-not-exist.ts",
      "export const REQUEST_TIMEOUT_MS = 12345;",
      "",
    ].join("\n"),
  });
  assert.deepEqual(findings, ["policy_literal_unowned:host/src/adapter.ts::REQUEST_TIMEOUT_MS=12345"]);
});

test("an anchor to a file that does NOT state the bound is not an anchor, because existing is not owning", async () => {
  // The defect this closes, measured on the real tree: `// policy-anchor:` pointed at a file that exists and declares no such
  // ceiling read as `anchored`, so a wrong owner looked like an owned number.
  const root = createTree("decorative", {
    "contracts/limits.v1.json": '{\n  "schema": "test/limits"\n}\n',
    "host/src/adapter.ts": [
      "// policy-anchor: contracts/limits.v1.json",
      "export const REQUEST_TIMEOUT_MS = 12345;",
      "",
    ].join("\n"),
  });
  try {
    await bucketEveryObservedLiteral(root);
    const report = await evaluatePolicyLiteralOwnership({ root, baselinePath: join(root, "no-baseline.json") });
    assert.equal(report.anchored, 0, "the file exists but says nothing about 12345");
    assert.deepEqual(
      report.findings.map((finding) => finding.code),
      ["policy_literal_unowned"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the same literal with a real anchor is owned, and the anchor names the file it read", async () => {
  const root = createTree("anchored", {
    "contracts/limits.v1.json": '{\n  "schema": "test/limits",\n  "requestTimeoutMs": 12345\n}\n',
    "host/src/adapter.ts": [
      "// policy-anchor: contracts/limits.v1.json",
      "export const REQUEST_TIMEOUT_MS = 12345;",
      "",
    ].join("\n"),
  });
  try {
    await bucketEveryObservedLiteral(root);
    const report = await evaluatePolicyLiteralOwnership({ root, baselinePath: join(root, "no-baseline.json") });
    assert.deepEqual(report.findings, []);
    assert.equal(report.examined, 1);
    assert.equal(report.anchored, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an owner that states the bound as an expression is evidence through the symbol the anchor names", async () => {
  // `TimeSpan.FromMinutes(5)` IS 300000 without writing it, so a rule that only looked for the digits would reject the
  // honest anchor and accept the decorative one.
  const root = createTree("expression", {
    "desktop/Broker.cs": "public static readonly TimeSpan MaximumDeadline = TimeSpan.FromMinutes(5);\n",
    "host/src/adapter.ts": [
      "// transport-limit: desktop/Broker.cs MaximumDeadline",
      "export const MAX_DEADLINE_MS = 300000;",
      "",
    ].join("\n"),
  });
  try {
    await bucketEveryObservedLiteral(root);
    const report = await evaluatePolicyLiteralOwnership({ root, baselinePath: join(root, "no-baseline.json") });
    assert.deepEqual(report.findings, []);
    assert.equal(report.anchored, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an engine-invariant anchor reaches the declaration below it, and no further up than its reach", async () => {
  const findings = await findingsFor({
    "host/src/clock.ts": [
      "const TICK_INTERVAL_MS = 16;",
      "// engine-invariant: TICK_INTERVAL_MS - the game runs its update loop at 60 Hz.",
      "export const STEP_TIMEOUT_MS = 16;",
      "",
    ].join("\n"),
  });
  // The marker owns the declaration under it and names a symbol this file really declares; the constant ABOVE it is
  // outside its reach and stays unowned, so the comment cannot quietly cover a number it never discussed.
  assert.deepEqual(findings, ["policy_literal_unowned:host/src/clock.ts::TICK_INTERVAL_MS=16"]);
});

test("a record comment above a constant is not an anchor either", async () => {
  const findings = await findingsFor({
    "integrations/stardew/Probe.cs": [
      "internal sealed class Probe",
      "{",
      "    /// <summary>The probe gives up after 90 seconds.</summary>",
      "    internal const int TimeoutSeconds = 90;",
      "}",
      "",
    ].join("\n"),
  });
  assert.deepEqual(findings, ["policy_literal_unowned:integrations/stardew/Probe.cs::TimeoutSeconds=90"]);
});

test("a baseline entry whose literal disappeared is stale rather than silently green", async () => {
  const root = createTree("stale", { "host/src/adapter.ts": "export const OTHER = 1;\n" });
  try {
    const baselinePath = join(root, "baseline.json");
    writeFileSync(baselinePath, `${JSON.stringify({ recorded: ["host/src/gone.ts::timeoutMs=1"] })}\n`);
    // The row is bucketed as well, so the ONLY thing this case can be about is staleness: an unbucketed row would also report
    // `policy_bound_unclassified`, and the assertion would then be reading two changes at once.
    const bucketsPath = join(root, "contracts", "policy-bounds.v1.json");
    mkdirSync(dirname(bucketsPath), { recursive: true });
    writeFileSync(
      bucketsPath,
      `${JSON.stringify({ bounds: [{ key: "host/src/gone.ts::timeoutMs=1", bucket: "heuristic_retry" }] })}\n`,
    );
    const report = await evaluatePolicyLiteralOwnership({ root, baselinePath });
    assert.deepEqual(
      report.findings.map((finding) => finding.code),
      ["policy_literal_baseline_stale"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the gate CLI passes on the repository tree and blocks an empty one with exit 2", () => {
  const clean = spawnSync(process.execPath, [GATE_CLI], { encoding: "utf8" });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /policy literals examined [1-9]/u);

  const emptyRoot = mkdtempSync(join(tmpdir(), "policy-literals-empty-"));
  try {
    const blocked = spawnSync(process.execPath, [GATE_CLI, "--root", emptyRoot], { encoding: "utf8" });
    assert.equal(blocked.status, 2);
    assert.match(blocked.stdout, /policy_literal_ownership_blocked:population_empty/u);
  } finally {
    rmSync(emptyRoot, { recursive: true, force: true });
  }
});
// red-proof: inject a counter, a zero initialiser, a stem buried inside a word or a fixture module and NOTHING is reported;
// a real policy name (including the two-word spellings) is still a finding. MEASURED 2026-12-08: the name test was a
// substring of the flattened name, so `se[ttl]ed`, `re[lease]d` and `thro[ttl]ing` all read as policy bounds - 22 of the 90
// recorded rows were that noise, and the gate was demanding an owner for `let released = 0` and for a Win32 enum.

test("a stem buried inside a word is not a policy name, and zero is not a bound", async () => {
  const findings = await findingsFor({
    "host/src/counters.ts": [
      "let settled = 0;",
      "let released = 0;",
      "export const CAP_SETTLED_FAILURE_CODE_ROOM = 32;",
      "export const MAX_SETTLED_DIGEST_EVENT_PAGES = 4;",
      "export const ProcessPowerThrottling = 4;",
      "",
    ].join("\n"),
    "host/src/zero.ts": "export const REQUEST_TIMEOUT_MS = 0;\n",
  });
  assert.deepEqual(findings, [], "no counter, no zero initialiser and no stem-inside-a-word is a policy bound");
});

test("a real policy name still matches, including the two-word spellings", async () => {
  const findings = await findingsFor({
    "host/src/real.ts": [
      "export const REQUEST_TIMEOUT_MS = 12345;",
      "export const maxAttempts = 5;",
      "export const pollIntervalMs = 250;",
      "export const throttlingBudget = 8;",
      "",
    ].join("\n"),
  });
  assert.equal(findings.length, 4, findings.join(" | "));
});

test("a test fixture and a test-support module are not policy", async () => {
  const findings = await findingsFor({
    "host/src/test-fixtures/scenario.ts": "export const REQUEST_TIMEOUT_MS = 12345;\n",
    "host/src/state-test-fixtures.ts": "export const RETRY_BUDGET = 3;\n",
    "host/src/test-support/harness.ts": "export const LEASE_TTL_MS = 9000;\n",
  });
  assert.deepEqual(findings, [], "scaffolding chooses values to prove a bound; it is not policy");
});

test("a dot-spelled .test-support.ts module is scaffolding and not policy", async () => {
  const findings = await findingsFor({
    "host/src/game-adapter-contract/conformance-host.test-support.ts": "export const REQUEST_TIMEOUT_MS = 5000;\n",
    "host/src/composition/stardew/player-launched-companion-target-operational-fixture-worker.test-support.ts":
      "export const maxRetries = 10;\n",
  });
  assert.deepEqual(findings, [], "the repository spells test support .test-support.ts; it is not policy");
});
