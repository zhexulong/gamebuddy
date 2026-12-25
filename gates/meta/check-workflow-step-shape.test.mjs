/*
 * The falsifier for `check-workflow-step-shape.mjs`, in the four kinds its rules need.
 *
 * REAL HISTORY FIRST, because the two shapes this gate exists for were not invented: `65833b48d` shipped them and
 * `4166b815c` repaired them, and the two regions below are quoted from `git show <rev>:.github/workflows/ci.yml`
 * verbatim. A fabricated fixture proves the matcher; these two prove the reading that matters.
 *
 * red-proof: history  `git show 65833b48d:.github/workflows/*.yml` extracted under a tree and read with
 *                     `--root`: `examined 202 step(s) across 4 workflow file(s)`, FAILED, naming
 *                     `step 8 "Compile every tracked C# project"` (step_neither_run_nor_uses) and
 *                     `step 10 "the tools/lib suites, whose runner nothing invoked"` (step_duplicate_key at
 *                     lines 516 and 517). The same command at `4166b815c` reads `examined 148 ... passed` and at
 *                     `b59089e03` `examined 205 ... passed`.
 * red-proof: inject   a step with `name` and `timeout-minutes` and no selector -> `step_neither_run_nor_uses`
 *                     (the history case below)
 * red-proof: inject   `run:` twice in one step -> `step_duplicate_key:run` naming both lines, and the value the
 *                     runner would execute is the LAST one (the history case below)
 * red-proof: inject   reading a `run: |` body as structure -> the YAML-looking text inside it becomes step keys
 *                     and this fixture goes red on `step_neither_run_nor_uses` ("the block-scalar case below")
 * red-proof: inject   a workflows directory with no `.yml` in it -> `examined 0`, exit 2, not a pass
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  auditWorkflowStepShape,
  parseWorkflowSteps,
  splitKeyValue,
  STEP_SHAPE_RULES,
  stepShapeFindings,
} from "./check-workflow-step-shape.mjs";

const GATE = fileURLToPath(new URL("./check-workflow-step-shape.mjs", import.meta.url));
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The two lines `65833b48d` left between the compile step's metadata and the `run:` that belonged to it. */
const BROKEN_65833B48D = [
  "      - name: Compile every tracked C# project",
  "        id: csharp_compile",
  "        # 29 sequential builds: 55s warm, ~50s on a machine with the game.",
  "        timeout-minutes: 20",
  "      - name: the package suites whose scripts nothing invoked",
  "        run: |",
  "          pnpm run test:game-action-program",
  "          pnpm run test:stardew-nogame",
  "          pnpm run test:stardew-action-surface-export",
  "      - name: the tools/lib suites, whose runner nothing invoked",
  "        run: pnpm run test:tools-lib",
  "        run: pnpm check:csharp-compile",
];

/** The same region after `4166b815c` / `b59089e03`: one `run:` per step, on the step that needs it. */
const RESTORED = [
  "      - name: Compile every tracked C# project",
  "        id: csharp_compile",
  "        run: pnpm check:csharp-compile",
  "        # 29 sequential builds: 55s warm, ~50s on a machine with the game.",
  "        timeout-minutes: 20",
  "      - name: the package suites whose scripts nothing invoked",
  "        run: |",
  "          pnpm run test:game-action-program",
  "          pnpm run test:stardew-nogame",
  "          pnpm run test:stardew-action-surface-export",
  "      - name: the tools/lib suites, whose runner nothing invoked",
  "        run: pnpm run test:tools-lib",
];

const workflowOf = (stepLines) => ["jobs:", "  build:", "    steps:", ...stepLines, ""].join("\n");

/** The rules one step breaks, read through the gate's own judgement rather than a copy of it. */
const stepFindingRules = (step) => stepShapeFindings(step).map((finding) => finding.rule);

const findingsOf = (text) => parseWorkflowSteps({ text }).steps.flatMap(stepFindingRules);

/** One fixture tree: a `.github/workflows` directory holding the named files. */
function fixtureTree(workflows) {
  const root = mkdtempSync(join(tmpdir(), "workflow-step-shape-"));
  mkdirSync(join(root, ".github", "workflows"), { recursive: true });
  for (const [name, content] of Object.entries(workflows))
    writeFileSync(join(root, ".github", "workflows", name), Array.isArray(content) ? content.join("\n") : content);
  return root;
}

test("the compile step 65833b48d left with no selector is red, and names the step and the property", () => {
  const { steps } = parseWorkflowSteps({ text: workflowOf(BROKEN_65833B48D) });
  const compile = steps[0];
  assert.deepEqual(compile.order, ["name", "id", "timeout-minutes"]);
  assert.deepEqual(stepFindingRules(compile), ["step_neither_run_nor_uses"]);
  const findings = findingsOf(workflowOf(BROKEN_65833B48D));
  assert.equal(findings.length, 2, JSON.stringify(findings.map((finding) => finding.rule)));
});

test("the duplicate run: 65833b48d also left is red, and the value that runs is the one that dropped test:tools-lib", () => {
  const { steps } = parseWorkflowSteps({ text: workflowOf(BROKEN_65833B48D) });
  const toolsLib = steps[2];
  assert.deepEqual(
    toolsLib.duplicates.map((duplicate) => duplicate.key),
    ["run"],
  );
  // Lines 14 and 15 of the fixture: the two `run:` keys of ONE step, counting the job wrapper above them.
  assert.deepEqual(toolsLib.duplicates[0].lines, [14, 15]);
  assert.equal(toolsLib.entries.get("run").value, "pnpm check:csharp-compile");
  assert.deepEqual(stepFindingRules(toolsLib), ["step_duplicate_key"]);
});

test("the same region as 4166b815c and b59089e03 wrote it is green", () => {
  const { steps, problems } = parseWorkflowSteps({ text: workflowOf(RESTORED) });
  assert.deepEqual(problems, []);
  assert.deepEqual(
    steps.map((step) => step.order),
    [
      ["name", "id", "run", "timeout-minutes"],
      ["name", "run"],
      ["name", "run"],
    ],
  );
  assert.deepEqual(findingsOf(workflowOf(RESTORED)), []);
  // The compile step kept its command: the repair is visible in the object, not only in the absence of a finding.
  assert.equal(steps[0].entries.get("run").value, "pnpm check:csharp-compile");
});

test("a run: | body holds YAML-looking text that must never become a step key or a step", () => {
  const text = workflowOf([
    "      - name: document the shape",
    "        run: |",
    "          jobs:",
    "            build:",
    "              steps:",
    "                - name: not a step",
    "                  timeout-minutes: 3",
    "          key: value",
    "          # a shell comment, not a YAML one",
  ]);
  const { steps, problems, emptyJobLists } = parseWorkflowSteps({ text });
  assert.deepEqual(problems, []);
  assert.deepEqual(emptyJobLists, []);
  assert.equal(steps.length, 1, JSON.stringify(steps.map((step) => step.order)));
  assert.deepEqual(steps[0].order, ["name", "run"]);
  // Seven body lines, and not one of them became a step key or a step of its own.
  assert.equal(
    steps[0].entries.get("run").body.filter((line) => line.trim() !== "").length,
    7,
    JSON.stringify(steps[0].entries.get("run").body),
  );
  assert.match(steps[0].entries.get("run").body.join("\n"), /- name: not a step/u);
  assert.deepEqual(findingsOf(text), []);
});

test("a run: holding : and # is one command, and a # in a name is not a comment", () => {
  const text = workflowOf([
    "      - name: Compile every tracked C# project",
    '        run: node -e "x: y" # trailing comment',
    "      - name: second",
    "        run: echo 'a # b'",
    "      - name: third",
    "        run: # nothing",
  ]);
  const { steps } = parseWorkflowSteps({ text });
  assert.equal(steps.length, 3);
  // Neither `:` nor `#` splits a key: the `#` in the name has no space before it, and the value's `:` follows
  // `node`, not the key.
  assert.equal(steps[0].entries.get("name").value, "Compile every tracked C# project");
  assert.equal(steps[0].entries.get("run").value, 'node -e "x: y"');
  // The comment rule is the shared one, so a `#` after a space inside a quoted value truncates what is REPORTED.
  // The reading that matters is the one no truncation can move: a `run:` with only a comment after it is empty.
  assert.deepEqual(Object.keys(Object.fromEntries(steps[1].entries)), ["name", "run"]);
  assert.deepEqual(stepFindingRules(steps[2]), ["step_run_empty"]);
  assert.deepEqual(stepFindingRules(steps[0]), []);
});

test("splitKeyValue reads the first structural colon, outside quotes", () => {
  assert.deepEqual(splitKeyValue('run: node -e "x: y"'), { key: "run", value: 'node -e "x: y"' });
  assert.deepEqual(splitKeyValue("uses: actions/checkout@v4"), { key: "uses", value: "actions/checkout@v4" });
  assert.deepEqual(splitKeyValue("run:"), { key: "run", value: "" });
  assert.equal(splitKeyValue("echo hi"), null);
  // A URL is not a key: the colon is followed by a slash, not by a space or the end of the line.
  assert.equal(splitKeyValue("https://example.com/x"), null);
});

test("a bare dash opens a step whose keys are on the following lines", () => {
  const text = workflowOf(["      -", "        name: x", "        uses: actions/checkout@v4"]);
  const { steps, problems } = parseWorkflowSteps({ text });
  assert.deepEqual(problems, []);
  assert.equal(steps.length, 1);
  assert.deepEqual(steps[0].order, ["name", "uses"]);
  assert.deepEqual(findingsOf(text), []);
});

test("a nested list under with: is content, not a step", () => {
  const text = workflowOf([
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          path: |",
    "            - a",
    "            - b",
    "          list:",
    "            - name: not a step",
  ]);
  const { steps, problems } = parseWorkflowSteps({ text });
  assert.deepEqual(problems, []);
  assert.equal(steps.length, 1);
  assert.deepEqual(steps[0].order, ["uses", "with"]);
  assert.deepEqual(findingsOf(text), []);
});

test("a CRLF copy is examined exactly like an LF one", () => {
  const lines = workflowOf(BROKEN_65833B48D).split("\n");
  const crlf = parseWorkflowSteps({ text: lines.join("\r\n") });
  const lf = parseWorkflowSteps({ text: lines.join("\n") });
  assert.equal(crlf.steps.length, lf.steps.length);
  assert.deepEqual(
    crlf.steps.flatMap((step) => stepFindingRules(step)),
    lf.steps.flatMap((step) => stepFindingRules(step)),
  );
  assert.equal(crlf.steps.flatMap((step) => stepFindingRules(step)).length, 2);
});

/**
 * The rule table is checked BOTH ways: every rule has a fixture that trips it, and every fixture trips THAT rule
 * only. A rule added to `STEP_SHAPE_RULES` without a case here is red on the second assertion, which is the only
 * way a rule list cannot grow past its evidence.
 */
const RULE_FIXTURES = new Map([
  ["step_not_a_mapping", ["      - echo hi"]],
  ["step_duplicate_key", ["      - name: x", "        run: pnpm a", "        run: pnpm b"]],
  ["step_run_and_uses", ["      - run: echo a", "        uses: actions/checkout@v4"]],
  ["step_neither_run_nor_uses", ["      - name: x", "        timeout-minutes: 5"]],
  ["step_run_empty", ["      - name: x", "        run:"]],
  ["step_uses_empty", ["      - name: x", "        uses:"]],
  ["step_with_without_uses", ["      - run: echo a", "        with:", "          key: value"]],
  ["job_steps_empty", []],
]);

test("every declared rule has a fixture, and each fixture trips that rule alone", async () => {
  assert.deepEqual([...RULE_FIXTURES.keys()].sort(), [...STEP_SHAPE_RULES].sort());
  for (const [rule, stepLines] of RULE_FIXTURES) {
    // `job_steps_empty` is about the `steps:` key rather than an item, so its fixture is the key's value.
    const text = rule === "job_steps_empty" ? "jobs:\n  build:\n    steps: []\n" : workflowOf(stepLines);
    const root = fixtureTree({ "shape.yml": text });
    try {
      const reading = await auditWorkflowStepShape({ root });
      assert.equal(reading.status, "failed", `${rule}: ${JSON.stringify(reading)}`);
      assert.deepEqual(
        reading.violations.map((violation) => violation.rule),
        [rule],
        `${rule}: ${JSON.stringify(reading.violations)}`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("this repository's own workflows have a shape, and the reading is not vacuous", async () => {
  const reading = await auditWorkflowStepShape({ root: REPOSITORY_ROOT });
  assert.equal(reading.status, "passed", JSON.stringify(reading.violations));
  assert.deepEqual(reading.problems, []);
  const workflowFiles = readdirSync(join(REPOSITORY_ROOT, ".github", "workflows")).filter((name) =>
    /\.ya?ml$/u.test(name),
  ).length;
  assert.equal(reading.files, workflowFiles);
  assert.ok(reading.examined > 100, `examined ${reading.examined}`);
  // Every step runs a command or uses an action - the partition the rules rest on, asserted on the real tree.
  const { steps } = parseWorkflowSteps({
    text: readFileSync(join(REPOSITORY_ROOT, ".github", "workflows", "ci.yml"), "utf8"),
  });
  assert.equal(
    steps.filter((step) => step.entries.has("run")).length + steps.filter((step) => step.entries.has("uses")).length,
    steps.length,
  );
});

/** The gate as the repository would run it: its own directory scan, its own report, its own exit status. */
test("the gate exits 1 naming the step, 0 on a clean tree, and 2 when it examined no workflow", () => {
  const broken = fixtureTree({ "ci.yml": workflowOf(BROKEN_65833B48D) });
  const clean = fixtureTree({ "ci.yml": workflowOf(RESTORED) });
  const empty = fixtureTree({ "notes.txt": "jobs:\n" });
  try {
    assert.throws(
      () => execFileSync(process.execPath, [GATE, "--root", broken], { encoding: "utf8", stdio: "pipe" }),
      (error) => {
        assert.equal(error.status, 1, String(error.stdout) + String(error.stderr));
        assert.match(String(error.stdout), /examined 3 step\(s\) across 1 workflow file\(s\)/u);
        assert.match(
          String(error.stdout),
          /ci\.yml · job build · step 1 "Compile every tracked C# project" \(line 4\) ✖ step_neither_run_nor_uses/u,
        );
        assert.match(String(error.stdout), /step 3 "the tools\/lib suites, whose runner nothing invoked"/u);
        assert.match(String(error.stdout), /✖ step_duplicate_key: `run:` is declared at lines 14 and 15/u);
        return true;
      },
    );
    const passed = execFileSync(process.execPath, [GATE, "--root", clean], { encoding: "utf8", stdio: "pipe" });
    assert.match(passed, /examined 3 step\(s\) across 1 workflow file\(s\)/u);
    assert.match(passed, /"status":"passed"/u);
    assert.throws(
      () => execFileSync(process.execPath, [GATE, "--root", empty], { encoding: "utf8", stdio: "pipe" }),
      (error) => {
        assert.equal(error.status, 2, String(error.stdout) + String(error.stderr));
        assert.match(String(error.stderr), /workflow_step_shape_blocked:no_workflow_file_examined: examined 0 /u);
        return true;
      },
    );
  } finally {
    for (const root of [broken, clean, empty]) rmSync(root, { recursive: true, force: true });
  }
});

test("a steps: sequence this scanner cannot read is not_measured, exit 2, never a quiet pass", async () => {
  for (const [name, text] of [
    ["flow.yml", "jobs:\n  build:\n    steps: [{run: echo a}]\n"],
    ["scalar.yml", "jobs:\n  build:\n    steps:\n      echo hi\n"],
  ]) {
    const root = fixtureTree({ [name]: text });
    try {
      const reading = await auditWorkflowStepShape({ root });
      assert.equal(reading.status, "blocked", `${name}: ${JSON.stringify(reading)}`);
      assert.equal(reading.problems.length, 1, `${name}: ${JSON.stringify(reading.problems)}`);
      assert.ok(
        ["steps_not_block_style", "steps_not_a_list"].includes(reading.problems[0].reason),
        `${name}: ${JSON.stringify(reading.problems)}`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("a steps: key that carries a sequence of no items is a job with no steps, not an unreadable file", async () => {
  for (const text of ["jobs:\n  build:\n    steps: []\n", "jobs:\n  build:\n    steps:\n    timeout-minutes: 5\n"]) {
    const root = fixtureTree({ "empty.yml": text });
    try {
      const reading = await auditWorkflowStepShape({ root });
      assert.equal(reading.status, "failed", JSON.stringify(reading));
      assert.deepEqual(reading.problems, []);
      assert.deepEqual(
        reading.violations.map((violation) => violation.rule),
        ["job_steps_empty"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
