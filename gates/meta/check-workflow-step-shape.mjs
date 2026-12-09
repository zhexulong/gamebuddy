#!/usr/bin/env node
/**
 * Gate: a workflow STEP has a shape, and nothing in this tree read one.
 *
 * THE ACCIDENT (measured on `65833b48d`). Two lines were inserted between the compile step's `timeout-minutes`
 * and the `run:` that followed it, and `.github/workflows/ci.yml` came out like this:
 *
 *     - name: Compile every tracked C# project
 *       id: csharp_compile
 *       timeout-minutes: 20
 *     - name: the package suites whose scripts nothing invoked
 *       run: |
 *         ...
 *     - name: the tools/lib suites, whose runner nothing invoked
 *       run: pnpm run test:tools-lib
 *       run: pnpm check:csharp-compile
 *
 * Two defects in one edit, and each reports success at runtime: a step with `name`, `id` and `timeout-minutes`
 * and NEITHER `run:` nor `uses:` - it runs nothing at all, and it was the only step that compiles the Mod's own
 * source - and a step carrying `run:` twice, where YAML's last-wins rule drops `test:tools-lib` without a word.
 * The job summary was green, the suite that did not run was green, and `4166b815c` was written to repair it.
 *
 * WHY THIS FILE IS THE LAYER THAT CAN SEE IT. Four workflow gates were green throughout, and each owns a LINE
 * SHAPE rather than a step: `check-workflow-expressions` walks lines for `if:` / `env:` pairs,
 * `check-ci-coverage` tokenises step names into a set of covered scripts, `check-local-ci-parity` reads `run:`
 * bodies for the files they name, and `check-ci-dead-conditions` pairs what an `if:` reads with what anything
 * writes. None of the four builds a STEP OBJECT, so both properties above are invisible to all of them by
 * construction: "this step has neither selector" is a statement about a SET of keys, and "this key appears
 * twice" needs that set two times over. This gate is the only reading in the tree whose unit is the step.
 *
 * WHAT IS ASSERTED, and every rule is a property of the SHAPE - never a list of known steps, which is what makes
 * it outlive today's file:
 *
 *   step_not_a_mapping          a `steps:` item that is a scalar (`- echo hi`). A step is a mapping.
 *   step_duplicate_key          one key twice in one step. YAML keeps the last and silently drops the first,
 *                               so the run that was meant to happen cannot be seen in the file any more.
 *   step_run_and_uses           both selectors: a step runs a command or uses an action, never both.
 *   step_neither_run_nor_uses   neither: a step that declares only metadata and runs nothing. THE accident.
 *   step_run_empty              `run:` with no command - an inline empty scalar, or a `|` block with no body.
 *   step_uses_empty             `uses:` naming no action.
 *   step_with_without_uses      `with:` (the input map of an ACTION) on a step that uses no action.
 *   job_steps_empty             a job that declares `steps:` and no step under it - `steps: []`, or the key with
 *                               nothing below it. Zero steps is not a job, and it would otherwise be a reading that
 *                               never reaches the rules above.
 *
 * WHY A SCANNER AND NOT A PARSER, measured rather than assumed: `package.json` declares no YAML dependency
 * (`yaml` and `js-yaml` are in neither `dependencies` nor `devDependencies`, and `require.resolve` on this tree
 * answers `MODULE_NOT_FOUND` for both), and a gate may not add one. The subset a step's shape uses is small -
 * block mappings, list items, block scalars and comments - and it is decidable line by line. The limits are
 * stated here rather than discovered later, because a scanner that mis-splits them produces findings on a file
 * that is fine:
 *
 *   - a block scalar (`run: |`, `run: >-`, `run: |2`) swallows every more-indented line and every blank line, so
 *     YAML-looking text INSIDE a command cannot become a step key. The body is taken from the raw line, never
 *     from the comment-stripped one: `#` in a shell body is a shell comment, not YAML's.
 *   - a `#` starts a comment exactly where YAML says it does - at line start or after whitespace - so
 *     `name: Compile every tracked C# project` keeps its `#`. The rule is IMPORTED from `check-ci-coverage.mjs`
 *     rather than restated, and its one limit is stated with it: it is not quote-aware, so a `#` inside a quoted
 *     value truncates the value this gate reports (`run: echo 'a # b'` reads as `echo 'a`). No verdict can move
 *     with it: every rule reads a key's presence or its non-emptiness, and a truncation happens at a space, so a
 *     truncated value still carries a command and `run: # nothing` still reads as empty, which is what YAML says.
 *   - `key: value` splits at the FIRST `:` followed by a space or the end of the line, outside quotes, so
 *     `run: node -e "x: y"` is the key `run` and not the key `run: node -e "x`.
 *   - flow-style `steps: [{...}]` is NOT read. It is reported `steps_not_block_style` and the file counts
 *     `not_measured`, because a scanner that guessed would be inventing the population it then judges.
 *   - `steps:` names a job's step list and nothing else in GitHub's schema, so it is read wherever it appears. A
 *     workflow that introduced a different `steps:` key - a matrix axis, a `with:` input - would have that key
 *     read as a step list, and the misreading is loud rather than silent (its items carry no selector, so every
 *     one is a violation). No such key exists in this tree; the limit is stated so it is not discovered later.
 *   - a value continued onto the next line with a plain multi-line scalar is read as two lines and refused the
 *     same way, by name, rather than silently dropped.
 *
 * FAIL CLOSED, AND THE THREE ZEROES KEPT APART. The population is `.github/workflows/*.yml` under `--root`, a
 * directory scan, so a new workflow joins on its own. `examined N step(s) across M workflow file(s)` is printed
 * on every run, and:
 *
 *   passed        N > 0, every step has a shape
 *   failed        a step broke a rule; the file, the job, the step's index and `name`, the line and the rule
 *                 are all printed
 *   not_measured  no workflow file, or one that could not be read or parsed. exit 2, naming the file and the
 *                 line. A zero population agrees with itself, so it is never a pass.
 *
 * USAGE:
 *   node gates/ci/check-workflow-step-shape.mjs                    # this repository's workflows
 *   node gates/ci/check-workflow-step-shape.mjs --root <dir>       # another tree's `.github/workflows`
 *
 * `--root` is not a convenience: the red proof for this gate points it at workflow files EXTRACTED FROM HISTORY,
 * and a gate that ignored the argument would be validating a population nobody asked about.
 *
 * red-proof: history  `git show <rev>:.github/workflows/*.yml` for all four workflows, extracted under `.tmp/` and read
 *                     with `--root`. Three revisions, one command each:
 *                       65833b48d  examined 202 step(s) across 4 workflow file(s) -> FAILED, 2 violations:
 *                                   ci.yml · stardew-scaffold · step 8 (line 503) "Compile every tracked C# project"
 *                                     ✖ step_neither_run_nor_uses
 *                                   ci.yml · stardew-scaffold · step 10 (line 515) "the tools/lib suites, whose
 *                                     runner nothing invoked" ✖ step_duplicate_key: `run:` at lines 516 and 517
 *                       4166b815c  examined 148 step(s) across 4 workflow file(s) -> passed (the repair commit)
 *                       b59089e03  examined 205 step(s) across 4 workflow file(s) -> passed
 * red-proof: inject   a step with `name` and `timeout-minutes` and no selector -> `step_neither_run_nor_uses`
 *                     (gates/ci/check-workflow-step-shape.test.mjs, over the real `65833b48d` lines)
 * red-proof: inject   removing the duplicate recording in `recordStepKey` -> 5 of 13 cases fail, naming the history
 *                     pair, the CRLF copy, the rule table and the CLI exit status (same suite)
 * red-proof: inject   letting a block-scalar body be read as structure (`if (block !== null && false)`) -> 6 of 13
 *                     fail, including the clean `4166b815c` region and this repository's own workflows - the
 *                     false-finding shape the `run: |` case exists for (same suite)
 * red-proof: inject   a workflows directory with no `.yml` in it -> `examined 0`, exit 2 (same suite)
 * red-proof: inject   dropping the empty-sequence branch (`steps:` with nothing under it) ->
 *                     "a steps: key that carries a sequence of no items is a job with no steps ..." fails with
 *                     `steps_not_a_list`, i.e. an unreadable file where there is only a job with no steps (same suite)
 */
// source-invariant: a workflow step's SHAPE - exactly one of `run`/`uses`, no duplicate key inside one step - is a fact
//   about YAML mappings that no compiler relates to the runner that reads them, and a step with neither key is not a type
//   error anywhere else in this tree.
// source-expiry: when the workflows are generated from a typed declaration, or when a runner refuses to start on a step it
//   cannot classify, retire this reading.

export const gateDeclaration = {
  id: "check-workflow-step-shape",
  domain: "meta",
  tier: "l0",
  kind: "contract",
};

import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { stripYamlComments } from "../meta/check-ci-coverage.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..", "..");
const WORKFLOW_DIRECTORY = join(".github", "workflows");
const WORKFLOW_FILE = /\.ya?ml$/iu;

/**
 * Every rule this gate can report, in the order a reader wants them. Exported because the falsifier asserts a
 * fixture for EACH member: a rule added here without a case is red, which is the only way a rule list cannot
 * quietly grow past its evidence.
 */
export const STEP_SHAPE_RULES = Object.freeze([
  "step_not_a_mapping",
  "step_duplicate_key",
  "step_run_and_uses",
  "step_neither_run_nor_uses",
  "step_run_empty",
  "step_uses_empty",
  "step_with_without_uses",
  "job_steps_empty",
]);

/** A value that opens a block scalar instead of holding one: `|`, `|-`, `>+`, `|2`, `|2-`, `|-2`. */
const BLOCK_SCALAR = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?$/u;
/** `- name: x`, and `-` alone - the two ways a step's mapping can open. */
const LIST_ITEM = /^(\s*)-(\s*)(.*)$/u;

const indentOf = (line) => /^ */u.exec(line)[0].length;

/**
 * `key: value`, split at the FIRST `:` that ends a key: one followed by a space or by the end of the line, and
 * outside quotes. `run: node -e "x: y"` is therefore the key `run`, and `uses: actions/x@v4` is the key `uses`.
 */
export function splitKeyValue(text) {
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quote === '"' && character === "\\") {
      index += 1;
      continue;
    }
    if (quote === null && (character === '"' || character === "'")) {
      quote = character;
      continue;
    }
    if (character === quote) {
      quote = null;
      continue;
    }
    if (quote !== null || character !== ":") continue;
    if (index + 1 < text.length && text[index + 1] !== " ") continue;
    const key = text.slice(0, index).trim();
    if (key === "") return null;
    return { key, value: text.slice(index + 1).trim() };
  }
  return null;
}

/** What a selector key actually carries: an inline scalar, or the collected body of its block scalar. */
function selectorValue(entry) {
  return entry.body === null ? entry.value : entry.body.join("").trim();
}

/** One step object: the key set that makes it a step, in source order, with duplicates kept apart. */
const newStep = ({ line, job, index }) => ({
  job,
  index,
  line,
  keyIndent: null,
  order: [],
  entries: new Map(),
  duplicates: [],
  notAMapping: null,
});

/**
 * Record one `key: value` of a step. A repeat is kept in `duplicates` AND overwrites `entries`, because that is
 * what YAML does to the file: the reading has to describe the file the runner executes, not a merged one.
 */
function recordStepKey({ step, text, lineNumber, keyIndent, block }) {
  const parsed = splitKeyValue(text);
  if (parsed === null) {
    step.notAMapping ??= { line: lineNumber, text: text.trim().slice(0, 120) };
    return block;
  }
  step.order.push(parsed.key);
  const previous = step.entries.get(parsed.key);
  if (previous !== undefined) step.duplicates.push({ key: parsed.key, lines: [previous.line, lineNumber] });
  const entry = { line: lineNumber, value: parsed.value, body: null };
  step.entries.set(parsed.key, entry);
  if (!BLOCK_SCALAR.test(parsed.value)) return block;
  entry.body = [];
  return { keyIndent, entry };
}

/** The name a reader recognises a step by, or `null` when it declares none. */
const stepName = (step) => step.entries.get("name")?.value ?? step.entries.get("id")?.value ?? null;

/**
 * The step objects one workflow text declares, plus everything that stopped this scanner from reading it.
 *
 * `steps` are the population; `problems` are `not_measured` - a `steps:` sequence this scanner refused rather
 * than guessed at - and `emptyJobLists` are jobs that declare `steps:` and no step.
 */
export function parseWorkflowSteps({ text }) {
  // Both endings: a CRLF copy is the same workflow, and an anchored rule that stopped matching would report a
  // file valid because it could not read it.
  const raw = text.split(/\r?\n/u);
  // Comment-stripped per line, one for one with `raw`, so an index means the same line in both.
  const structural = raw.map((line) => stripYamlComments(line));
  const steps = [];
  const problems = [];
  const emptyJobLists = [];

  let jobsIndent = null;
  let jobKeyIndent = null;
  let job = null;
  // A block scalar open at workflow/job level: its body is text, so a `steps:` inside a `run:` cannot be read.
  let block = null;

  for (let index = 0; index < structural.length; index += 1) {
    const line = structural[index];
    if (block !== null) {
      if (line.trim() === "" || indentOf(line) > block.keyIndent) continue;
      block = null;
    }
    if (line.trim() === "") continue;

    const item = LIST_ITEM.exec(line);
    const indent = item === null ? indentOf(line) : item[1].length;
    const keyIndent = item === null ? indent : indent + 1 + item[2].length;
    const parsed = splitKeyValue(item === null ? line.trim() : item[3]);
    if (parsed === null) continue;

    if (parsed.key === "jobs" && parsed.value === "") {
      jobsIndent = keyIndent;
      jobKeyIndent = null;
      job = null;
      continue;
    }
    if (jobsIndent !== null && keyIndent > jobsIndent) {
      jobKeyIndent ??= keyIndent;
      if (keyIndent === jobKeyIndent && item === null) job = parsed.key;
    }
    if (parsed.key !== "steps") {
      // A nested block scalar still has to swallow its body, or the body's lines are read as structure.
      if (BLOCK_SCALAR.test(parsed.value)) block = { keyIndent };
      continue;
    }

    if (parsed.value === "[]") {
      emptyJobLists.push({ line: index + 1, job });
      continue;
    }
    if (parsed.value !== "") {
      problems.push({
        line: index + 1,
        reason: "steps_not_block_style",
        detail: `\`steps: ${parsed.value}\` is a flow sequence, which this scanner does not read`,
      });
      continue;
    }

    const list = parseStepList({ raw, structural, start: index + 1, job, keyIndent });
    steps.push(...list.steps);
    problems.push(...list.problems);
    emptyJobLists.push(...list.emptyJobLists);
    index = list.next - 1;
    block = null;
  }

  return { steps, problems, emptyJobLists };
}

/**
 * One `steps:` sequence, from the line after the key to the first line that is not part of it.
 *
 * A step opens at the sequence's own indent and runs until a line at that indent that is not an item. Its keys
 * live at one column (`step.keyIndent`), which the dash line states when the first key is on it and the first
 * continuation line states when it is not.
 *
 * `keyIndent` is the `steps:` key's own column: a first line that does not start DEEPER than it is not this
 * key's value, so the sequence is empty - a job with no steps, which is a finding, not a file that cannot be read.
 */
function parseStepList({ raw, structural, start, job, keyIndent }) {
  const steps = [];
  const problems = [];
  let emptyJobLists = [];
  let next = start;
  while (next < structural.length && structural[next].trim() === "") next += 1;
  if (next >= structural.length || indentOf(structural[next]) <= keyIndent) {
    emptyJobLists = [{ line: start, job }];
    return { steps, problems, emptyJobLists, next };
  }
  const first = LIST_ITEM.exec(structural[next]);
  if (first === null) {
    problems.push({
      line: next + 1,
      reason: "steps_not_a_list",
      detail: `\`steps:\` is followed by \`${structural[next].trim().slice(0, 80)}\`, not by a sequence item`,
    });
    return { steps, problems, emptyJobLists, next };
  }

  const itemIndent = first[1].length;
  let step = null;
  let block = null;

  while (next < structural.length) {
    const line = structural[next];
    if (block !== null) {
      if (line.trim() === "" || indentOf(line) > block.keyIndent) {
        block.entry.body.push(raw[next]);
        next += 1;
        continue;
      }
      block = null;
    }
    if (line.trim() === "") {
      next += 1;
      continue;
    }
    const indent = indentOf(line);
    if (indent < itemIndent) break;
    const item = LIST_ITEM.exec(line);

    if (indent === itemIndent) {
      if (item === null) break;
      step = newStep({ line: next + 1, job, index: steps.length + 1 });
      steps.push(step);
      const rest = item[3];
      if (rest !== "") {
        step.keyIndent = itemIndent + 1 + item[2].length;
        block = recordStepKey({ step, text: rest, lineNumber: next + 1, keyIndent: step.keyIndent, block });
      }
      next += 1;
      continue;
    }

    // Deeper than the dash: the step's own keys, or something a key owns.
    if (step === null) {
      problems.push({
        line: next + 1,
        reason: "step_content_without_a_step",
        detail: "content indented under `steps:` before any sequence item",
      });
      next += 1;
      continue;
    }
    step.keyIndent ??= indent;
    if (indent === step.keyIndent) {
      block = recordStepKey({
        step,
        text: item === null ? line.trim() : item[3],
        lineNumber: next + 1,
        keyIndent: indent,
        block,
      });
    } else {
      // Nested content (a `with:` map, a list under a key). Only a block scalar opening matters here: its body
      // must not be read as this step's keys.
      const nested = splitKeyValue(item === null ? line.trim() : item[3]);
      if (nested !== null && BLOCK_SCALAR.test(nested.value)) block = { keyIndent: indent, entry: { body: [] } };
    }
    next += 1;
  }

  return { steps, problems, emptyJobLists, next };
}

/** Every shape rule one step breaks, each naming the property rather than the step. */
export function stepShapeFindings(step) {
  const findings = [];
  const keys = step.order.length === 0 ? "no keys" : [...new Set(step.order)].join(", ");
  const run = step.entries.get("run") ?? null;
  const uses = step.entries.get("uses") ?? null;

  if (step.notAMapping !== null)
    findings.push({
      rule: "step_not_a_mapping",
      detail: `the item is the scalar \`${step.notAMapping.text}\`, not a mapping of step keys, so it declares no selector at all`,
    });

  for (const duplicate of step.duplicates)
    findings.push({
      rule: "step_duplicate_key",
      key: duplicate.key,
      detail:
        `\`${duplicate.key}:\` is declared at lines ${duplicate.lines.join(" and ")} of the same step; YAML keeps the ` +
        "last value and drops the first, so the earlier one can never run",
    });

  // A scalar item has no key set at all, so the selector rules would only restate the finding above ("declares no
  // keys") in a second spelling.
  if (step.notAMapping !== null) return findings;

  if (run !== null && uses !== null)
    findings.push({
      rule: "step_run_and_uses",
      detail: "the step carries both `run:` and `uses:`; a step runs a command or uses an action, never both",
    });

  if (run === null && uses === null)
    findings.push({
      rule: "step_neither_run_nor_uses",
      detail: `the step declares ${keys} and neither \`run:\` nor \`uses:\`, so it runs nothing`,
    });

  if (run !== null && selectorValue(run) === "")
    findings.push({ rule: "step_run_empty", detail: "`run:` carries no command; the step runs an empty script" });

  if (uses !== null && selectorValue(uses) === "")
    findings.push({ rule: "step_uses_empty", detail: "`uses:` names no action" });

  if (step.entries.has("with") && uses === null)
    findings.push({
      rule: "step_with_without_uses",
      detail: "`with:` is the input map of an action, and this step uses no action",
    });

  return findings;
}

const normalize = (path) => path.replaceAll("\\", "/");

/**
 * The whole reading: every workflow file under `root`, every step in it, and what broke. `root` is the directory
 * that HOLDS `.github/workflows`, which is what `--root` points at.
 */
export async function auditWorkflowStepShape({ root = repositoryRoot } = {}) {
  const directory = join(root, WORKFLOW_DIRECTORY);
  let names = [];
  try {
    names = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && WORKFLOW_FILE.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    names = [];
  }

  const violations = [];
  const problems = [];
  let examined = 0;

  for (const name of names) {
    const path = join(directory, name);
    const file = normalize(relative(root, path));
    let text;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      problems.push({ file, line: 0, reason: "workflow_unreadable", detail: String(error?.message ?? error) });
      continue;
    }
    const reading = parseWorkflowSteps({ text });
    for (const problem of reading.problems) problems.push({ file, ...problem });
    for (const empty of reading.emptyJobLists)
      violations.push({
        file,
        job: empty.job,
        index: 0,
        name: null,
        line: empty.line,
        rule: "job_steps_empty",
        detail: "the job declares `steps:` and no step follows it, so the job runs nothing",
      });
    for (const step of reading.steps) {
      examined += 1;
      for (const finding of stepShapeFindings(step)) violations.push({ file, step, line: step.line, ...finding });
    }
  }

  const status = names.length === 0 || problems.length > 0 ? "blocked" : violations.length === 0 ? "passed" : "failed";
  return { files: names.length, examined, violations, problems, status };
}

/** The `{gate, checks[]}` verdict, with the population, so a zero can never read as a pass. */
export function buildReport(reading) {
  return {
    gate: "workflow-step-shape",
    status: reading.status,
    population: reading.examined,
    examined: reading.examined,
    workflowFiles: reading.files,
    violations: reading.violations.map((violation) => describeViolation(violation)),
    notMeasured: reading.problems,
    checks: STEP_SHAPE_RULES.map((rule) => {
      const hits = reading.violations.filter((violation) => violation.rule === rule).length;
      return { id: rule, status: hits === 0 ? "passed" : "failed", detail: `${hits} member(s)` };
    }),
  };
}

/** `ci.yml · job x · step 12 "name" (line 515) ✖ rule: what broke`. One line per violation, in file order. */
function describeViolation(violation) {
  if (violation.step === undefined)
    return `${violation.file} · job ${violation.job ?? "?"} · (line ${violation.line}) ✖ ${violation.rule}: ${violation.detail}`;
  const { step } = violation;
  const name = stepName(step);
  return (
    `${violation.file} · job ${step.job ?? "?"} · step ${step.index}${name === null ? "" : ` ${JSON.stringify(name)}`} ` +
    `(line ${violation.line}) ✖ ${violation.rule}: ${violation.detail}`
  );
}

export function report(reading, { out = process.stdout, err = process.stderr } = {}) {
  out.write(
    `workflow_step_shape examined ${reading.examined} step(s) across ${reading.files} workflow file(s)\n`,
  );
  for (const violation of reading.violations) out.write(`  ${describeViolation(violation)}\n`);
  for (const problem of reading.problems)
    err.write(`workflow_step_shape_not_measured:${problem.file}:${problem.line}:${problem.reason} ${problem.detail}\n`);
  if (reading.files === 0)
    err.write(
      "workflow_step_shape_blocked:no_workflow_file_examined: examined 0 step(s) across 0 workflow file(s) - no " +
        `.yml or .yaml under ${WORKFLOW_DIRECTORY}, so no step was read\n`,
    );
  else if (reading.status === "blocked")
    err.write(
      `workflow_step_shape_blocked:${reading.problems.length}_workflow_file(s)_could_not_be_read: the population is ` +
        "smaller than the tree's, so this run is not a reading\n",
    );
  const built = buildReport(reading);
  out.write(`${JSON.stringify(built)}\n`);
  return reading.status === "blocked" ? 2 : reading.status === "failed" ? 1 : 0;
}

async function main(argv) {
  const index = argv.indexOf("--root");
  const root = index === -1 ? repositoryRoot : resolve(argv[index + 1] ?? "");
  return report(await auditWorkflowStepShape({ root }));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  process.exitCode = await main(process.argv.slice(2));
}
