// red-proof: fixture  a `test(...)` whose body calls a producer and asserts nothing -> `host_test_asserts_nothing`; the
//   same case with one `assert.equal` -> nothing.
// red-proof: fixture  a case whose only claim is `assert.ok(value)` -> `host_test_vacuous_assertion`; `try { … } catch {}`
//   -> `host_test_bare_catch`; `if (!ready) return;` before the assertion -> `host_test_silent_return`.
// red-proof: fixture  `t.skip()` -> `host_test_skip_without_reason`; `t.skip("needs a junction")` -> held by the ledger,
//   and the same record fails as `baseline_stale_entry` once the skip is gone; a root with no Host test exits 2.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import {
  auditHostTestSubstance,
  evaluateHostTestSubstance,
  hostTestPopulationFiles,
} from "./check-host-test-substance.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const GATE = join(REPOSITORY_ROOT, "gates", "data", "check-host-test-substance.mjs");

/** One throwaway root holding the given test files, keyed by their path inside it. */
function rootWith(files) {
  const root = mkdtempSync(join(tmpdir(), "host-test-substance-"));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents, "utf8");
  }
  return root;
}

/** The reading for one fixture, with the root removed again. */
function readingFor(files) {
  const root = rootWith(files);
  try {
    return auditHostTestSubstance({ root });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The gate CLI over a fixture root: what an operator sees, including the exit status. */
function runGate(root, ...flags) {
  const result = spawnSync(process.execPath, [GATE, "--root", root, "--json", ...flags], { encoding: "utf8" });
  return {
    status: result.status,
    report: JSON.parse(String(result.stdout).trim().split("\n").at(-1)),
    stderr: String(result.stderr),
  };
}

/** The codes a reading reported, in order. */
const codesOf = (reading) => reading.findings.map((finding) => finding.code);

/** A Host test file whose one case has the given body, so each case varies only in what it claims. */
const hostTest = (body) =>
  [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    "",
    'test("a case", async () => {',
    body,
    "});",
  ].join("\n");

test("a case that calls a producer and asserts nothing is red, and one assertion clears it", () => {
  const silent = readingFor({
    "host/src/silent.test.ts": hostTest("  await produce();"),
  });
  assert.deepEqual(codesOf(silent), ["host_test_asserts_nothing"]);
  assert.equal(silent.examined, 1);
  assert.equal(silent.cases, 1);

  const asserting = readingFor({
    "host/src/asserting.test.ts": hostTest('  assert.equal(await produce(), "done");'),
  });
  assert.deepEqual(codesOf(asserting), []);
});

test("a same-file helper that asserts is the assertion, so a case reaching it claims something", () => {
  const reading = readingFor({
    "host/src/helper.test.ts": [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      "function expectDone(value: string) {",
      '  assert.equal(value, "done");',
      "}",
      "",
      'test("a case", () => {',
      "  expectDone(produce());",
      "});",
    ].join("\n"),
  });
  assert.deepEqual(codesOf(reading), []);
});

test("assert.ok alone is vacuous, and a catch that reads the code is not a bare catch", () => {
  const vacuous = readingFor({ "host/src/vacuous.test.ts": hostTest("  assert.ok(produce());") });
  assert.deepEqual(codesOf(vacuous), ["host_test_vacuous_assertion"]);

  const bare = readingFor({
    "host/src/catch.test.ts": hostTest("  try {\n    await produce();\n  } catch {}\n  assert.equal(1, 1);"),
  });
  assert.deepEqual(codesOf(bare), ["host_test_bare_catch"]);

  const readsTheCode = readingFor({
    "host/src/catch-code.test.ts": hostTest(
      '  try {\n    await produce();\n  } catch (error) {\n    assert.equal((error as Error & { code: string }).code, "refused");\n  }\n  assert.equal(1, 1);',
    ),
  });
  assert.deepEqual(codesOf(readsTheCode), []);
});

test("an early return before any assertion is silent, and a return that carries the assertion is not", () => {
  const silent = readingFor({
    "host/src/early.test.ts": hostTest('  if (!ready()) return;\n  assert.equal(await produce(), "done");'),
  });
  assert.deepEqual(codesOf(silent), ["host_test_silent_return"]);

  const carries = readingFor({
    "host/src/carries.test.ts": hostTest("  return assert.rejects(produce(), /refused/);"),
  });
  assert.deepEqual(codesOf(carries), []);

  const announced = readingFor({
    "host/src/announced.test.ts": hostTest(
      '  if (!ready()) {\n    console.log("not_measured: the fixture is not on this machine");\n    return;\n  }\n  assert.equal(await produce(), "done");',
    ),
  });
  assert.deepEqual(codesOf(announced), [], "a case that names why it cannot measure has announced its exit");
});

test("an exit guarded by a same-file helper that skips with a reason is announced, not silent", () => {
  // The most carefully documented exits in the Host suite were the ones the rule called holes: `requireFixture` skips with
  // a reason naming the fixture, and the case returns because of it.
  const announced = readingFor({
    "host/scripts/helper-skip.test.mjs": [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'function requireFixture(t) { t.skip("not measured: the fixture is absent"); return false; }',
      'test("a case", async (t) => {',
      "  if (!requireFixture(t)) return;",
      "  assert.equal(1, 1);",
      "});",
    ].join("\n"),
  });
  assert.deepEqual(codesOf(announced), [], "the helper states the reason, so the case is a recorded decision");

  // The same guard over a helper that does NOT skip is a silent exit: the hop only counts when the helper states why.
  const silent = readingFor({
    "host/scripts/helper-plain.test.mjs": [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      "function requireFixture() { return false; }",
      'test("a case", async (t) => {',
      "  if (!requireFixture()) return;",
      "  assert.equal(1, 1);",
      "});",
    ].join("\n"),
  });
  assert.deepEqual(codesOf(silent), ["host_test_silent_return"]);
});

test("a skip without a reason is red, a stated reason is recorded, and a condition is its own class", () => {
  const silentSkip = readingFor({
    "host/scripts/skip.test.mjs": [
      'import test from "node:test";',
      'test("a case", (t) => {',
      "  t.skip();",
      "  assert.equal(1, 1);",
      "});",
    ].join("\n"),
  });
  assert.deepEqual(codesOf(silentSkip), ["host_test_skip_without_reason"]);

  const stated = readingFor({
    "host/scripts/stated.test.mjs": [
      'import test from "node:test";',
      'test("a case", (t) => {',
      '  t.skip("needs a junction fixture");',
      "  assert.equal(1, 1);",
      "});",
    ].join("\n"),
  });
  assert.deepEqual(codesOf(stated), ["host_test_skip_recorded"]);
  assert.match(stated.findings[0].detail, /needs a junction fixture/u);

  // A template WITH an interpolation is the most informative reason a suite writes, and `isStringLiteralLike` reports it
  // as false - so before this case the rule called eight real reasons "no reason".
  const interpolated = readingFor({
    "host/scripts/interpolated.test.mjs": [
      'import test from "node:test";',
      'test("a case", (t) => {',
      "  const code = 'EPERM';",
      "  t.skip(`symlink unavailable: ${code}`);",
      "  assert.equal(1, 1);",
      "});",
    ].join("\n"),
  });
  assert.deepEqual(codesOf(interpolated), ["host_test_skip_recorded"]);
  assert.match(interpolated.findings[0].detail, /symlink unavailable/u);

  // A template whose HEAD is blank states nothing: `t.skip(`${code}`)` is a hole wearing a reason's clothes.
  const blankHead = readingFor({
    "host/scripts/blank-head.test.mjs": [
      'import test from "node:test";',
      'test("a case", (t) => {',
      "  const code = 'EPERM';",
      "  t.skip(`${code}`);",
      "  assert.equal(1, 1);",
      "});",
    ].join("\n"),
  });
  assert.deepEqual(codesOf(blankHead), ["host_test_skip_without_reason"]);

  const conditional = readingFor({
    "host/scripts/conditional.test.mjs": [
      'import test from "node:test";',
      'test("a case", { skip: process.platform !== "win32" }, () => {',
      "  assert.equal(1, 1);",
      "});",
    ].join("\n"),
  });
  assert.deepEqual(codesOf(conditional), ["host_test_skip_condition"]);
});

test("a declared skip owes no assertion, so a skipped case is not also an asserting-nothing finding", () => {
  const reading = readingFor({
    "host/scripts/skipped.test.mjs": [
      'import test from "node:test";',
      'test("a case", { skip: "retired pending a bell" }, () => {});',
    ].join("\n"),
  });
  assert.deepEqual(codesOf(reading), ["host_test_skip_recorded"]);
});

test("a race against a rejecting timer and a child-process helper are falsifiers the parser can see", () => {
  const race = readingFor({
    "host/src/race.test.ts": hostTest(
      "  await Promise.race([\n    interrupt(),\n    new Promise((_, reject) => setTimeout(() => reject(new Error('never_returned')), 1_000)),\n  ]);",
    ),
  });
  assert.deepEqual(codesOf(race), []);

  const subprocess = readingFor({
    "host/scripts/subprocess.test.mjs": [
      'import test from "node:test";',
      'import { execFileSync } from "node:child_process";',
      "function runChild() {",
      '  execFileSync(process.execPath, ["-e", ""]);',
      "}",
      "",
      'test("a case", () => {',
      "  runChild();",
      "});",
    ].join("\n"),
  });
  assert.deepEqual(codesOf(subprocess), []);
});

test("the ledger holds a recorded finding, reddens a new one, and names a record that is gone", () => {
  const reading = readingFor({ "host/src/vacuous.test.ts": hostTest("  assert.ok(produce());") });
  const recorded = reading.findings.map((finding) => finding.key);
  const held = evaluateHostTestSubstance({ reading, ledger: { recorded: new Set(recorded) } });
  assert.equal(held.status, "passed");
  assert.equal(held.held, 1);

  const fresh = evaluateHostTestSubstance({ reading, ledger: { recorded: new Set() } });
  assert.equal(fresh.status, "failed");
  assert.deepEqual(
    fresh.findings.map((finding) => finding.code),
    ["host_test_vacuous_assertion"],
  );

  const stale = evaluateHostTestSubstance({
    reading: { ...reading, findings: [] },
    ledger: { recorded: new Set(["host_test_vacuous_assertion::host/src/gone.test.ts::a case"]) },
  });
  assert.equal(stale.status, "failed");
  assert.match(stale.findings[0].detail, /recorded but no longer observed/u);
});

test("the population is the two Host scopes and nothing else", () => {
  const root = rootWith({
    "host/src/a.test.ts": hostTest("  assert.equal(1, 1);"),
    "host/scripts/b.test.mjs": 'import test from "node:test";\ntest("b", () => {});\n',
    "dialogue-web/tests/c.test.mjs": 'import test from "node:test";\ntest("c", () => {});\n',
  });
  try {
    assert.deepEqual(hostTestPopulationFiles({ root }), ["host/scripts/b.test.mjs", "host/src/a.test.ts"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the CLI exits 0 on a clean fixture, 1 naming the vacuous assertion, and 2 when it measured nothing", () => {
  const clean = rootWith({ "host/src/clean.test.ts": hostTest('  assert.equal(await produce(), "done");') });
  const dirty = rootWith({ "host/src/vacuous.test.ts": hostTest("  assert.ok(produce());") });
  const empty = mkdtempSync(join(tmpdir(), "host-test-substance-empty-"));
  try {
    assert.equal(runGate(clean).status, 0);
    const failed = runGate(dirty);
    assert.equal(failed.status, 1);
    assert.deepEqual(failed.report.findings, ["host_test_vacuous_assertion:host/src/vacuous.test.ts"]);
    assert.match(failed.stderr, /host_test_vacuous_assertion:host\/src\/vacuous\.test\.ts/u);
    const blocked = runGate(empty);
    assert.equal(blocked.status, 2);
    assert.equal(blocked.report.status, "blocked");
    assert.equal(blocked.report.examined, 0);
    assert.match(blocked.stderr, /host_test_substance_blocked/u);
  } finally {
    for (const root of [clean, dirty, empty]) rmSync(root, { recursive: true, force: true });
  }
});
