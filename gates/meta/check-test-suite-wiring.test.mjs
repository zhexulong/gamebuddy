/*
 * The falsifier for `check-test-suite-wiring.mjs`: the four directions its rules need, plus the two readings that made
 * this gate necessary.
 *
 * RED ON REAL HISTORY FIRST. `8def5a025^` is the commit before the mechanical smoke suite was given a step, and the
 * tree's own record says the suite "was invoked by nothing". This gate's reading of that tree says something else, and
 * the falsifier pins both halves of it:
 *
 * MEASURED: at `8def5a025^`, `tools/run-tool-test-corpus.mjs`'s derivation already classifies
 * `suite:stardew-native-local-smoke` as a member with 70 files and `ci.yml` already runs `pnpm test:tool-corpus`, so the
 * FILES were being run and only a NAME was missing. The reading that fires on that rev is `test:tools-lib`: the step
 * carrying `run: pnpm run test:tools-lib` also carries `run: pnpm check:csharp-compile`, and YAML keeps the last.
 *
 * red-proof: history  `--root` over the two revs' extracted `package.json` + `.github/workflows`, read with TODAY's
 *                     table: `8def5a025^` -> `examined 323 · reachable 290 · exempted 30 · unreachable 3`, exit 1,
 *                     naming `test_suite_unreachable:test:tools-lib` (the historical defect) and the two aliases today's
 *                     table no longer excuses; `8def5a025` -> `examined 324 · reachable 292 · unreachable 2`, exit 1,
 *                     naming only those two. Those are HISTORICAL readings, not live ones: the table states what today's
 *                     tree declares, so a revision that still declares a since-deleted script reports it. The
 *                     duplicate-key region is reproduced verbatim below and read back with both values, so the case
 *                     does not depend on a git checkout existing.
 * red-proof: history  the same two trees with the corpus rule SUPPRESSED (`reachableScripts({corpus: []})`) read
 *                     `reachable 29 · unreachable 262`, naming `suite:stardew-native-local-smoke` and
 *                     `test:wire-contract` - the model difference this gate exists to state, pinned in both directions.
 * red-proof: inject   a `test:` script no step, aggregate or corpus member names -> `test_suite_unreachable:<script>`
 *                     carrying `- run: pnpm run <script>`, exit 1 (below)
 * red-proof: inject   an exemption whose script is gone -> `test_suite_exemption_stale:<script>`; the same row with the
 *                     script still in `package.json` passes (below)
 * red-proof: inject   an unreadable / malformed `package.json` -> `test_suite_wiring_not_measured:package_json_*`,
 *                     exit 2; a package.json with no `test:`/`suite:` script -> `test_suite_wiring_blocked:no_test_script`,
 *                     exit 2 (below)
 * red-proof: inject   `run:` twice in one step -> the first command reaches nothing (below); a `run: |` body reaches all
 *                     three names it holds, and the same three lines as YAML comments reach none (below)
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  auditTestSuiteWiring,
  buildReport,
  corpusReached,
  EXEMPTIONS,
  judgeExemptions,
  readScripts,
  reachableScripts,
  WIRING_REASONS,
  workflowRuns,
} from "./check-test-suite-wiring.mjs";

const GATE = fileURLToPath(new URL("./check-test-suite-wiring.mjs", import.meta.url));
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A workflow whose one job carries `stepLines`, indented under `steps:` exactly as the scanner expects them. */
const workflowOf = (stepLines) => ["jobs:", "  build:", "    steps:", ...stepLines, ""].join("\n");

/** One `run:` step, indented like a workflow body. */
const runStep = (command) => `      - run: ${command}`;

/** One `run: |` step whose body holds `commands`. */
const blockStep = (commands) => ["      - run: |", ...commands.map((command) => `          ${command}`)];

/**
 * One fixture tree: a `package.json` with these scripts and a `.github/workflows` directory holding these files.
 *
 * Nothing else is written, deliberately: this reading consumes MANIFESTS, so a fixture that needed the suite files on
 * disk would be proving a different gate.
 */
function fixture({ scripts, workflows }) {
  const root = mkdtempSync(join(tmpdir(), "test-suite-wiring-"));
  writeFileSync(join(root, "package.json"), `${JSON.stringify({ name: "fixture", scripts }, null, 2)}\n`, "utf8");
  mkdirSync(join(root, ".github", "workflows"), { recursive: true });
  for (const [name, text] of Object.entries(workflows ?? {}))
    writeFileSync(join(root, ".github", "workflows", name), text, "utf8");
  return root;
}

/** The gate as a child process, which is the reading its exit status and its stderr belong to. */
function runGate(root) {
  return spawnSync(process.execPath, [GATE, "--root", root], { encoding: "utf8" });
}

const codesOf = (reading) => reading.findings.map((finding) => finding.code);
const scriptsOf = (reading, code) =>
  reading.findings.filter((finding) => finding.code === code).map((finding) => finding.script);

/** The broken step region `8def5a025^` shipped: two `run:` keys in one step, so `test:tools-lib` never runs. */
const DUPLICATE_RUN_STEP_8DEF5A025_PARENT = [
  "      - name: Compile every tracked C# project",
  "        id: csharp_compile",
  "        timeout-minutes: 20",
  "      - name: the tools/lib suites, whose runner nothing invoked",
  "        run: pnpm run test:tools-lib",
  "        run: pnpm check:csharp-compile",
];

/** The same region as `8def5a025` restored it: one `run:` per step. */
const RESTORED_STEPS_8DEF5A025 = [
  "      - name: Compile every tracked C# project",
  "        id: csharp_compile",
  "        run: pnpm check:csharp-compile",
  "        timeout-minutes: 20",
  "      - name: the tools/lib suites, whose runner nothing invoked",
  "        run: pnpm run test:tools-lib",
];

const historyScripts = {
  "check:csharp-compile": "node gates/meta/check-csharp-compile.mjs",
  "test:tools-lib": "bun test tools/lib",
};

test("a script a step runs is reachable, and the tree reads green", (t) => {
  const root = fixture({
    scripts: { "test:reached": "node tools/a-driver.mjs" },
    workflows: { "ci.yml": workflowOf([runStep("pnpm run test:reached")]) },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const reading = auditTestSuiteWiring({ root, exemptions: [] });
  assert.equal(reading.status, "passed");
  assert.deepEqual(reading.unreachable, []);
  assert.match(reading.reachable.get("test:reached"), /^step:\.github\/workflows\/ci\.yml:\d+$/u);
});

test("an aggregate a step reaches invokes its members transitively, and an unreached aggregate reaches nothing", (t) => {
  const reachableRoot = fixture({
    scripts: {
      "test:all": "pnpm run test:a && pnpm test:b",
      "test:a": "node tools/a.mjs",
      "test:b": "node tools/b.mjs",
    },
    workflows: { "ci.yml": workflowOf([runStep("pnpm run test:all")]) },
  });
  t.after(() => rmSync(reachableRoot, { recursive: true, force: true }));
  const reached = auditTestSuiteWiring({ root: reachableRoot, exemptions: [] });
  assert.equal(reached.status, "passed");
  assert.equal(reached.reachable.get("test:a"), "aggregate:scripts.test:all");
  assert.equal(reached.reachable.get("test:b"), "aggregate:scripts.test:all");

  const orphanRoot = fixture({
    scripts: { "test:all": "pnpm run test:a", "test:a": "node tools/a.mjs" },
    workflows: { "ci.yml": workflowOf([runStep("pnpm run build")]) },
  });
  t.after(() => rmSync(orphanRoot, { recursive: true, force: true }));
  const orphaned = auditTestSuiteWiring({ root: orphanRoot, exemptions: [] });
  assert.deepEqual(orphaned.unreachable.sort(), ["test:a", "test:all"]);
});

test("a script nothing invokes fails by name, with the command that would reach it", (t) => {
  const root = fixture({
    scripts: { build: "tsc", "test:orphan": "node tools/orphan-driver.mjs" },
    workflows: { "ci.yml": workflowOf([runStep("pnpm run build")]) },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const reading = auditTestSuiteWiring({ root, exemptions: [] });
  assert.equal(reading.status, "failed");
  assert.deepEqual(scriptsOf(reading, "test_suite_unreachable"), ["test:orphan"]);
  assert.match(
    reading.findings.find((finding) => finding.code === "test_suite_unreachable").detail,
    /add `- run: pnpm run test:orphan` to a workflow step/u,
    "the finding must name the edit that reaches the script",
  );

  const run = runGate(root);
  assert.equal(run.status, 1);
  assert.match(run.stdout, /test_suite_unreachable:test:orphan/u);
});

test("an exemption with a reason passes, and expires when its script is gone", (t) => {
  const exempted = fixture({
    scripts: { "test:local-proof": "node tools/sandbox/prove.mjs" },
    workflows: { "ci.yml": workflowOf([runStep("pnpm run build")]) },
  });
  t.after(() => rmSync(exempted, { recursive: true, force: true }));
  const rows = [
    { script: "test:local-proof", reason: "environment", detail: "needs a proof host a checkout has not got" },
  ];

  const excused = auditTestSuiteWiring({ root: exempted, exemptions: rows });
  assert.equal(excused.status, "passed");
  assert.deepEqual(excused.unreachable, []);
  assert.equal(excused.excused.get("test:local-proof").reason, "environment");

  const gone = fixture({
    scripts: { build: "tsc", "test:other": "node tools/other-driver.mjs" },
    workflows: { "ci.yml": workflowOf([runStep("pnpm run build")]) },
  });
  t.after(() => rmSync(gone, { recursive: true, force: true }));
  const stale = auditTestSuiteWiring({ root: gone, exemptions: rows });
  assert.equal(stale.status, "failed", "an exemption whose script disappeared must fail, not pass silently");
  assert.deepEqual(scriptsOf(stale, "test_suite_exemption_stale"), ["test:local-proof"]);
});

test("an exemption whose script is reachable now is redundant, and one outside the closed reason set is unreasoned", (t) => {
  const root = fixture({
    scripts: { "test:reached": "node tools/a.mjs", "test:other": "node tools/b.mjs" },
    workflows: { "ci.yml": workflowOf([runStep("pnpm run test:reached")]) },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const reading = auditTestSuiteWiring({
    root,
    exemptions: [
      { script: "test:reached", reason: "debt", detail: "wired since the row was written" },
      { script: "test:other", reason: "because", detail: "a reason outside the set" },
    ],
  });
  assert.deepEqual(scriptsOf(reading, "test_suite_exemption_redundant"), ["test:reached"]);
  assert.deepEqual(scriptsOf(reading, "test_suite_exemption_unreasoned"), ["test:other"]);
  assert.deepEqual(WIRING_REASONS, ["superseded", "environment", "debt"]);
});

test("every rule in the report is red when all five are broken at once", (t) => {
  const root = fixture({
    scripts: { "test:reached": "node tools/a.mjs", "test:orphan": "node tools/driver.mjs" },
    workflows: { "ci.yml": workflowOf([runStep("pnpm run test:reached")]) },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const reading = auditTestSuiteWiring({
    root,
    exemptions: [
      { script: "test:gone", reason: "debt", detail: "recorded" },
      { script: "test:reached", reason: "debt", detail: "recorded" },
      { script: "test:orphan", reason: "not-a-reason", detail: "recorded" },
      { script: "test:orphan", reason: "debt", detail: "recorded twice" },
    ],
  });
  const report = buildReport(reading);
  assert.equal(report.gate, "test-suite-wiring");
  assert.equal(report.status, "failed");
  assert.equal(report.population, 2);
  assert.deepEqual(
    report.checks.map((check) => [check.id, check.status]),
    [
      ["test_suite_unreachable", "failed"],
      ["test_suite_exemption_stale", "failed"],
      ["test_suite_exemption_redundant", "failed"],
      ["test_suite_exemption_unreasoned", "failed"],
      ["test_suite_exemption_duplicated", "failed"],
    ],
  );
  assert.ok(codesOf(reading).includes("test_suite_exemption_duplicated"));
  // The row that was unreasoned never became an excuse, so its script stays in the unreachable set rather than vanishing.
  assert.deepEqual(scriptsOf(reading, "test_suite_unreachable"), ["test:orphan"]);
});

test("an unreadable package.json is not_measured and exits 2, never a pass", (t) => {
  const missing = fixture({ scripts: {}, workflows: { "ci.yml": workflowOf([runStep("pnpm run build")]) } });
  rmSync(join(missing, "package.json"));
  t.after(() => rmSync(missing, { recursive: true, force: true }));

  const absent = runGate(missing);
  assert.equal(absent.status, 2);
  assert.match(absent.stderr, /test_suite_wiring_not_measured:package\.json:0:package_json_unreadable/u);

  const malformed = fixture({ scripts: {}, workflows: { "ci.yml": workflowOf([runStep("pnpm run build")]) } });
  t.after(() => rmSync(malformed, { recursive: true, force: true }));
  writeFileSync(join(malformed, "package.json"), "{ this is not json", "utf8");
  const broken = runGate(malformed);
  assert.equal(broken.status, 2);
  assert.match(broken.stderr, /test_suite_wiring_not_measured:package\.json:0:package_json_malformed/u);
  assert.equal(JSON.parse(broken.stdout.trim().split("\n").pop()).status, "blocked");
});

test("a package.json with no test: or suite: script is a blocked reading, not a green one", (t) => {
  const root = fixture({ scripts: { build: "tsc" }, workflows: { "ci.yml": workflowOf([runStep("pnpm run build")]) } });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const run = runGate(root);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /test_suite_wiring_blocked:no_test_script/u);
  const report = JSON.parse(run.stdout.trim().split("\n").pop());
  assert.equal(report.population, 0);
  assert.equal(report.status, "blocked");
});

test("a duplicate run: key leaves the first command invoked by nothing, on the region 8def5a025^ shipped", (t) => {
  const before = fixture({
    scripts: historyScripts,
    workflows: { "ci.yml": workflowOf(DUPLICATE_RUN_STEP_8DEF5A025_PARENT) },
  });
  t.after(() => rmSync(before, { recursive: true, force: true }));

  const reading = auditTestSuiteWiring({ root: before, exemptions: [] });
  assert.equal(reading.status, "failed");
  assert.deepEqual(
    scriptsOf(reading, "test_suite_unreachable"),
    ["test:tools-lib"],
    "YAML keeps the last `run:`, so the step runs `check:csharp-compile` and `test:tools-lib` never runs",
  );
  assert.match(reading.reachable.get("check:csharp-compile") ?? "", /^step:\.github\/workflows\/ci\.yml:\d+$/u);
  assert.equal(runGate(before).status, 1);

  const after = fixture({ scripts: historyScripts, workflows: { "ci.yml": workflowOf(RESTORED_STEPS_8DEF5A025) } });
  t.after(() => rmSync(after, { recursive: true, force: true }));
  const repaired = auditTestSuiteWiring({ root: after, exemptions: [] });
  assert.equal(repaired.status, "passed");
  assert.deepEqual(repaired.unreachable, []);
});

test("a run: | body invokes every name in it, and the same lines as YAML comments invoke none", (t) => {
  const block = fixture({
    scripts: { "test:a": "node tools/a.mjs", "test:b": "node tools/b.mjs", "test:c": "node tools/c.mjs" },
    workflows: {
      "ci.yml": workflowOf(blockStep(["pnpm run test:a", "pnpm run test:b", "pnpm test:c"])),
    },
  });
  t.after(() => rmSync(block, { recursive: true, force: true }));
  const reached = auditTestSuiteWiring({ root: block, exemptions: [] });
  assert.equal(
    reached.status,
    "passed",
    "a block-scalar step body is where three of ci.yml's suite scripts actually run",
  );
  assert.deepEqual(reached.unreachable, []);

  const commented = fixture({
    scripts: { "test:a": "node tools/a.mjs" },
    workflows: {
      "ci.yml": workflowOf([
        "      # THE SUITES RUN SOMEWHERE NOW. `test:a` names the file, and a step that only says so in prose is prose.",
        runStep("pnpm run build"),
      ]),
    },
  });
  t.after(() => rmSync(commented, { recursive: true, force: true }));
  const unreached = auditTestSuiteWiring({ root: commented, exemptions: [] });
  assert.deepEqual(scriptsOf(unreached, "test_suite_unreachable"), ["test:a"]);
});

test("the corpus rule reaches a member, and suppressing it names the same member: both directions of the model", (t) => {
  const root = fixture({
    scripts: {
      "test:tool-corpus": "node tools/run-tool-test-corpus.mjs",
      "test:corpus-member": "node --test tools/corpus-member.test.mjs",
    },
    workflows: { "ci.yml": workflowOf([runStep("pnpm run test:tool-corpus")]) },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  assert.ok(corpusReached({ root }).reached.includes("test:corpus-member"));
  const withCorpus = auditTestSuiteWiring({ root, exemptions: [] });
  assert.equal(withCorpus.status, "passed");
  assert.equal(
    withCorpus.reachable.get("test:corpus-member"),
    "corpus:scripts.test:tool-corpus",
    "the derivation that runs the member is the corpus runner's, imported rather than restated",
  );

  const suppressed = auditTestSuiteWiring({ root, exemptions: [], corpus: [] });
  assert.equal(suppressed.status, "failed");
  assert.deepEqual(scriptsOf(suppressed, "test_suite_unreachable"), ["test:corpus-member"]);
});

test("a --dir invocation runs another package's script of the same name, so it reaches nothing here", (t) => {
  const root = fixture({
    scripts: { test: "pnpm --dir vendor/magic-context run test:all", "test:all": "pnpm test" },
    workflows: { "ci.yml": workflowOf([runStep("pnpm test")]) },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const reading = auditTestSuiteWiring({ root, exemptions: [] });
  assert.ok(reading.reachable.has("test"));
  assert.deepEqual(
    scriptsOf(reading, "test_suite_unreachable"),
    ["test:all"],
    "`pnpm --dir vendor/magic-context run test:all` is another package's script; reading it as this package's is the false green " +
      "check-maintained-test-coverage.mjs shows today",
  );
});

test("this tree reaches the smoke suite by name, and its exemption table describes today's population", () => {
  const { scripts } = readScripts(REPOSITORY_ROOT);
  const { runs } = workflowRuns(REPOSITORY_ROOT);
  const corpus = corpusReached({ root: REPOSITORY_ROOT });
  assert.deepEqual(corpus.error, undefined, "the corpus derivation must be readable for this reading to exist");

  const reachable = reachableScripts({ scripts, runs, corpus: corpus.reached });
  assert.match(
    reachable.get("suite:stardew-native-local-smoke") ?? "",
    /^step:/u,
    "the smoke suite must be reached by a workflow step of its own, which is what 8def5a025 added",
  );

  // The exemption table is a RECORD of today's tree, so every row must describe a script that still exists and is still
  // reached by nothing: a row that has outlived its fact fails the gate, and this case fails first when one drifts.
  const population = Object.keys(scripts).filter((name) => /^(?:test|suite):/u.test(name));
  const { findings } = judgeExemptions({ population, reachable, exemptions: EXEMPTIONS });
  assert.deepEqual(findings, []);
  assert.equal(new Set(EXEMPTIONS.map((entry) => entry.script)).size, EXEMPTIONS.length);
  for (const entry of EXEMPTIONS) assert.ok(entry.detail.trim().length > 20, `${entry.script} must name its fact`);

  // The table is a claim about THIS repository's scripts, so `--root` is this repository at another revision (or a tree
  // that declares the same scripts). A synthetic tree reports these rows as stale, which is why the fixtures above pass
  // their own table rather than this one.
  const cli = runGate(REPOSITORY_ROOT);
  assert.equal(cli.status, 0, `this tree must read green for its own scripts:\n${cli.stdout}${cli.stderr}`);
  assert.match(
    cli.stdout,
    /test_suite_wiring examined 3\d\d script\(s\) · reachable \d+ · exempted \d+ \(superseded \d+ \/ environment \d+ \/ debt \d+\) · unreachable 0/u,
  );
  // The count is DERIVED from the table, never pinned: a literal here is the hand-maintained population this tree
  // refuses everywhere else, and it makes deleting a row look like a test failure instead of a shrinking table.
  const exempted = /exempted (\d+) \(superseded/u.exec(cli.stdout);
  assert.ok(exempted !== null, `the verdict line must print its exemption count:\n${cli.stdout}`);
  assert.equal(Number(exempted[1]), EXEMPTIONS.length, "the printed count is the table's own length");
});

test("a tree with no readable workflow blames the input, not the scripts", (t) => {
  const root = fixture({ scripts: { "test:a": "node tools/a.mjs" }, workflows: {} });
  rmSync(join(root, ".github"), { recursive: true, force: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const run = runGate(root);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /test_suite_wiring_not_measured:\.github\/workflows:0:workflow_unreadable/u);
  const report = JSON.parse(run.stdout.trim().split("\n").pop());
  assert.equal(report.status, "blocked");
  assert.equal(report.population, 1);
  assert.deepEqual(
    report.findings,
    [],
    "an unreachable claim rests on the workflow reading that just failed, so no script is named for it",
  );
});

test("a corpus member whose every suite file is quarantined runs nothing, so it is not reached", (t) => {
  const root = fixture({
    scripts: {
      "test:tool-corpus": "node tools/run-tool-test-corpus.mjs",
      "test:quarantined": "node --test tools/quarantined.test.mjs",
    },
    workflows: { "ci.yml": workflowOf([runStep("pnpm run test:tool-corpus")]) },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tools"), { recursive: true });
  writeFileSync(
    join(root, "tools", "tool-test-corpus-quarantine.json"),
    `${JSON.stringify({ schema: "fixture", note: "fixture", exclusions: [{ file: "tools/quarantined.test.mjs", reason: "red" }] })}\n`,
    "utf8",
  );

  assert.deepEqual(corpusReached({ root }).reached, []);
  const reading = auditTestSuiteWiring({ root, exemptions: [] });
  assert.equal(reading.status, "failed");
  assert.deepEqual(scriptsOf(reading, "test_suite_unreachable"), ["test:quarantined"]);
  assert.equal(reading.quarantined, 1);

  writeFileSync(join(root, "tools", "tool-test-corpus-quarantine.json"), "{ not json", "utf8");
  const broken = runGate(root);
  assert.equal(broken.status, 2, "an unreadable quarantine is not_measured, not an empty quarantine");
  assert.match(
    broken.stderr,
    /test_suite_wiring_not_measured:tools\/tool-test-corpus-quarantine\.json:0:corpus_quarantine_malformed/u,
  );
});
