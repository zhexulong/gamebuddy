#!/usr/bin/env node
/**
 * C# test substance: a `[Fact]` that asserts nothing, asserts only that something exists, swallows an exception, or
 * leaves before it asserts anything is a test whose green says nothing about the Mod.
 *
 * WHY (measured 2026-12-07). The Mod's test tree holds 495 `Tests.cs` files and 3400+ xUnit cases, and nothing in this
 * repository asked what any of them assert. The shapes that pass while proving nothing are mechanical, which is what
 * makes them a gate rather than a review note:
 *
 *   * NO ASSERTION AT ALL. A test that builds a value, calls a producer and returns proves only that nothing threw -
 *     and a producer that raises its own error would still fail the build, so the case is one the compiler already
 *     covers. Reached through a same-file helper that asserts (`Expect(provisioner, Owed())`), a test IS asserting: the
 *     reading follows that one hop, because a helper whose only job is to assert is the assertion.
 *   * PRESENCE ONLY. `.Should().NotBeNull()` and `.Should().NotBeEmpty()` say a thing arrived. They cannot fail when it
 *     arrives wrong, which is the failure this tree actually ships: a receipt with the right field names and the wrong
 *     numbers, a policy whose list is non-empty and whose entries are the previous revision's.
 *   * A `catch` THAT ASSERTS NOTHING. `try { ... } catch { }` around the seam under test converts the failure the test
 *     exists for into a pass. A catch that reads `.Message`, `.Code`, `Assert.Throws` or a `.Should()` composes a
 *     falsifier and is not a finding.
 *   * A SILENT EARLY EXIT. `if (installation is null) return;` in front of every assertion makes the case a no-op
 *     exactly where it matters - on the machine that has no game - and reports the same green as a machine that ran it.
 *     The skip vocabulary exists for that, and it is counted here (`Skip = "reason"`), because a skip that says why is
 *     a decision and one that says nothing is a hole.
 *
 * THE POPULATION, derived by parsing and never by name alone: every `.cs` file under `integrations/stardew/tests` whose
 * AST declares a method carrying a test attribute (`Fact`, `Theory`, `GameFolderFact`, and any other attribute whose
 * name ends in one of those words). A file that tree-sitter cannot parse is COUNTED AND NAMED (`unreadable`), never
 * skipped: a scanner that drops what it cannot read measures a tree it did not look at.
 *
 * WHAT IS RECORDED rather than fixed, in `tools/csharp-test-substance-baseline.json` with a dated reason per code:
 * vacuous assertions, bare catches, and the skips that already carry a reason. The two shapes that are a defect at any
 * size - a test that asserts nothing, and an early return before any assertion - are red on sight.
 *
 * ZERO POPULATION BLOCKS. "test files examined 0" is a reader that lost the tree, not a tree without tests.
 *
 * Usage:
 *   node gates/data/check-csharp-test-substance.mjs             # 0 clean / 1 findings / 2 blocked
 *   node gates/data/check-csharp-test-substance.mjs --json      # the whole reading
 *   node gates/data/check-csharp-test-substance.mjs --root <dir>
 *
 * red-proof: inject  a `[Fact]` whose body calls a producer and asserts nothing -> `csharp_test_asserts_nothing`; a
 *            `[Fact]` whose only assertion is `.Should().NotBeNull()` -> `csharp_test_vacuous_assertion`; a `catch { }`
 *            around the call -> `csharp_test_bare_catch`; `if (x is null) return;` before the only assertion ->
 *            `csharp_test_silent_early_return`; `[Fact(Skip = "")]` -> `csharp_test_skip_without_reason`, while
 *            `[Fact(Skip = "needs the game install")]` is held by the ledger until it is recorded, then
 *            `baseline_stale_entry` once the skip is gone; a directory with no `Tests.cs` exits 2
 *            (gates/data/check-csharp-test-substance.test.mjs).
 */

// source-invariant: whether a C# fact asserts anything is a property of the syntax tree (an uninstrumented try/catch, a bare Should() call, an early return), and no C# compiler or analyzer in this repository names it.
// source-expiry: when the suite runs under a runner that refuses a test whose body contains no assertion, so the shape is rejected before it is written.
export const gateDeclaration = {
  id: "check-csharp-test-substance",
  domain: "data",
  tier: "l0",
  kind: "ratchet",
};

import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { rootFromArgv } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { createCsharpParser } from "../../tools/lib/csharp-parser.mjs";
import { judgeQualityLedger, readQualityLedger, writeQualityLedger } from "../../tools/lib/test-quality-ledger.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const BASELINE_PATH = "tools/csharp-test-substance-baseline.json";
const TEST_DIRECTORY = "integrations/stardew/tests";

/** What each ledger code records, written once so the document can carry the date and the reason of the class. */
const LEDGER_REASONS = Object.freeze({
  csharp_test_vacuous_assertion:
    "the case's only claim is that something arrived; replacing it means deciding what the value should BE, which only the case's owner can state truthfully",
  csharp_test_bare_catch:
    "the catch either needs a named reason it is swallowed or needs the assertion its `try` was written for",
  csharp_test_skip_recorded:
    "a skip that states its reason is a decision; recording the reason is what keeps the skipped surface from growing anonymously",
  csharp_test_file_unreadable:
    "tree-sitter-c-sharp cannot parse this file, so its cases are unjudged; the entry is the debt and disappears when the file parses",
});

const EXIT_STATUS = Object.freeze({ passed: 0, failed: 1, blocked: 2 });

/** Attribute names that make a method a case. `GameFolderFact` is this tree's own spelling of `Fact`. */
const FACT_ATTRIBUTE = /(?:^|_)(?:Fact|Theory)$/u;

/** xUnit's assertion class, matched on the CALL's receiver root so `Assert.Equal(...)` is one and `MyAssert.Equal` is not. */
const XUNIT_ASSERT = "Assert";

/** FluentAssertions' entry point: an assertion chain always passes through `Should()`. */
const FLUENT_ENTRY = "Should";

/** The claims that only say a thing is there. */
const PRESENCE_ONLY = new Set(["NotBeNull", "NotBeEmpty"]);

/** Members a catch reads when it composes a falsifier rather than swallowing the failure. */
const EXCEPTION_DETAILS = new Set(["Message", "Code", "ParamName", "StackTrace", "InnerException", "GetType", "Data"]);

const SKIPPED_DIRECTORY_NAMES = new Set(["bin", "obj", "node_modules"]);

const textOf = (node, source) =>
  node === null || node === undefined ? "" : source.slice(node.startIndex, node.endIndex);

/** The unqualified name an expression ends with: `Assert.Equal` -> `Equal`, `x.Should` -> `Should`. */
function trailingName(node, source) {
  if (node === null || node === undefined) return null;
  if (node.type === "identifier") return textOf(node, source);
  if (node.type === "member_access_expression") {
    const name = node.childForFieldName("name");
    return name === null ? null : textOf(name, source);
  }
  if (node.type === "generic_name") {
    const identifier = node.namedChildren.find((child) => child.type === "identifier");
    return identifier === undefined ? null : textOf(identifier, source);
  }
  return null;
}

/** Every named node in a subtree, in source order. */
function walk(node, visit) {
  visit(node);
  for (const child of node.namedChildren) walk(child, visit);
}

/** The attribute names on a method, in source order. */
function attributeNames(method, source) {
  const names = [];
  for (const child of method.namedChildren) {
    if (child.type !== "attribute_list") continue;
    for (const attribute of child.namedChildren) {
      if (attribute.type !== "attribute") continue;
      const name = attribute.childForFieldName("name");
      const written = textOf(name, source);
      names.push(written.replace(/^[A-Za-z0-9_.]*\./u, ""));
    }
  }
  return names;
}

/** The `Skip = "..."` argument of an attribute, or null when the attribute carries none. */
function skipArgument(method, source) {
  const attributes = method.namedChildren.filter((child) => child.type === "attribute_list");
  for (const list of attributes.flatMap((child) => child.namedChildren)) {
    if (list.type !== "attribute") continue;
    if (!FACT_ATTRIBUTE.test(textOf(list.childForFieldName("name"), source))) continue;
    const arguments_ = list.namedChildren.filter((node) => node.type === "attribute_argument_list");
    for (const argument of arguments_.flatMap((node) => node.namedChildren)) {
      const assignment = argument.namedChildren.find((node) => node.type === "assignment_expression");
      if (assignment === undefined) continue;
      if (textOf(assignment.childForFieldName("left"), source) !== "Skip") continue;
      const right = assignment.childForFieldName("right");
      if (right === null || right.type !== "string_literal") return "";
      return textOf(right, source).replace(/^"|"$/gu, "").trim();
    }
  }
  return null;
}

/** Whether this invocation is an assertion: xUnit's `Assert.*`, a bare local `Assert(...)`, or a FluentAssertions
 * chain past `Should()`. */
function isAssertion(invocation, source) {
  const fn = invocation.childForFieldName("function");
  const name = trailingName(fn, source);
  if (name === null || name === FLUENT_ENTRY) return false;
  // `Assert(condition, "…")` is this tree's own assertion helper, spelled as a bare call rather than xUnit's class.
  if (fn.type === "identifier" && name === XUNIT_ASSERT) return true;
  if (fn.type === "member_access_expression") {
    const receiver = fn.childForFieldName("expression");
    const rootName = trailingName(receiver, source);
    if (rootName === XUNIT_ASSERT) return true;
  }
  let passesThroughFluentEntry = false;
  walk(fn, (node) => {
    if (passesThroughFluentEntry || node.type !== "invocation_expression") return;
    const inner = node.childForFieldName("function");
    if (trailingName(inner, source) === FLUENT_ENTRY) passesThroughFluentEntry = true;
  });
  return passesThroughFluentEntry;
}

/** The assertions in a subtree, as the names they assert with. */
function assertionsIn(node, source) {
  const names = [];
  walk(node, (child) => {
    if (child.type !== "invocation_expression") return;
    if (!isAssertion(child, source)) return;
    names.push(trailingName(child.childForFieldName("function"), source));
  });
  return names;
}

/**
 * The names of same-file methods that assert, followed to a fixpoint: a helper that calls another asserting helper is
 * itself the assertion. `FarmhandLocalPipeBridgeDeliveryTests.Run()` is nine `Run…()` methods with no assertion of their
 * own, and reading it as "asserts nothing" called a class of ~40 assertions empty (2026-12-07).
 */
function assertingHelpers(methods, source) {
  const direct = new Map();
  const calls = new Map();
  for (const method of methods) {
    const name = textOf(method.childForFieldName("name"), source);
    const body = method.childForFieldName("body");
    direct.set(name, body !== null && assertionsIn(body, source).length > 0);
    const callees = new Set();
    if (body !== null)
      walk(body, (child) => {
        if (child.type !== "invocation_expression") return;
        const callee = trailingName(child.childForFieldName("function"), source);
        if (callee !== null) callees.add(callee);
      });
    calls.set(name, callees);
  }
  const asserting = new Set([...direct].filter(([, asserts]) => asserts).map(([name]) => name));
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, callees] of calls) {
      if (asserting.has(name)) continue;
      if (![...callees].some((callee) => asserting.has(callee))) continue;
      asserting.add(name);
      changed = true;
    }
  }
  return asserting;
}

/** Whether a case's body calls one of the file's asserting helpers. */
function callsHelper(body, helpers, source) {
  let reached = false;
  walk(body, (child) => {
    if (reached || child.type !== "invocation_expression") return;
    const name = trailingName(child.childForFieldName("function"), source);
    if (name !== null && helpers.has(name)) reached = true;
  });
  return reached;
}

/** Whether a catch clause reads the exception rather than swallowing it. */
function catchAssertsSomething(clause, source) {
  if (assertionsIn(clause, source).length > 0) return true;
  let readsDetail = false;
  walk(clause, (child) => {
    if (readsDetail) return;
    if (child.type === "member_access_expression" && EXCEPTION_DETAILS.has(trailingName(child, source)))
      readsDetail = true;
  });
  return readsDetail;
}

/**
 * A `return` that leaves the case before it asserts anything: the statement's own position against the first assertion
 * in the body. A `return` INSIDE a lambda or a local function is not the case's exit and is not counted.
 */
function exitsBeforeAsserting(body, source) {
  const firstAssertion = (() => {
    let position = null;
    walk(body, (child) => {
      if (position !== null || child.type !== "invocation_expression" || !isAssertion(child, source)) return;
      position = child.startIndex;
    });
    return position;
  })();
  if (firstAssertion === null) return [];
  const exits = [];
  const visit = (node, insideFunction) => {
    for (const child of node.namedChildren) {
      const isFunctionBoundary =
        child.type === "lambda_expression" ||
        child.type === "local_function_statement" ||
        child.type === "anonymous_method_expression";
      if (child.type === "return_statement" && !insideFunction && child.startIndex < firstAssertion)
        exits.push(child.startIndex);
      visit(child, insideFunction || isFunctionBoundary);
    }
  };
  visit(body, false);
  return exits;
}

/**
 * One file's cases, as facts rather than findings: the judgements that need the whole tree (a call into another test
 * class's asserting helper) are made once every file has been read.
 */
function readCases({ file, source, tree, helpers }) {
  const methods = [];
  const visit = (node) => {
    for (const child of node.namedChildren) {
      if (child.type === "method_declaration") methods.push(child);
      visit(child);
    }
  };
  visit(tree.rootNode);
  const cases = [];
  for (const method of methods) {
    const names = attributeNames(method, source);
    if (!names.some((name) => FACT_ATTRIBUTE.test(name))) continue;
    const name = textOf(method.childForFieldName("name"), source);
    const body = method.childForFieldName("body");
    const qualifiedCalls = [];
    if (body !== null) {
      walk(body, (node) => {
        if (node.type !== "invocation_expression") return;
        const fn = node.childForFieldName("function");
        if (fn === null || fn.type !== "member_access_expression") return;
        const receiver = trailingName(fn.childForFieldName("expression"), source);
        const called = trailingName(fn, source);
        if (receiver !== null && called !== null) qualifiedCalls.push(`${receiver}.${called}`);
      });
    }
    cases.push({
      name,
      identity: `${file}::${name}`,
      skip: skipArgument(method, source),
      assertions: body === null ? [] : assertionsIn(body, source),
      reachesHelper: body !== null && callsHelper(body, helpers, source),
      qualifiedCalls,
      bareCatch:
        body === null
          ? 0
          : (() => {
              let count = 0;
              walk(body, (node) => {
                if (node.type === "catch_clause" && !catchAssertsSomething(node, source)) count += 1;
              });
              return count;
            })(),
      exits: body === null ? [] : exitsBeforeAsserting(body, source),
    });
  }
  for (const entry of cases)
    entry.exitLine = entry.exits.length === 0 ? null : source.slice(0, entry.exits[0]).split("\n").length;
  return cases;
}

/**
 * The judgements for one case, given the tree-wide set of asserting helpers other test classes expose.
 *
 * The cross-file hop is not a convenience: `CompanionPresentationRefusalTests` is one method calling
 * `CompanionPresentationPolicyTests.Run()`, whose body is 30 assertions. Reading that as "asserts nothing" would name
 * a case that asserts thirty times, so the reading follows a call into a class whose own name says it is a test class
 * and which is written as a static helper - and no further.
 */
function findingsForCase({ file, entry, crossFileHelpers }) {
  const findings = [];
  if (entry.skip !== null) {
    findings.push(
      entry.skip === ""
        ? {
            code: "csharp_test_skip_without_reason",
            key: `csharp_test_skip_without_reason::${entry.identity}`,
            file,
            detail: `${entry.name} skips with no reason`,
          }
        : {
            code: "csharp_test_skip_recorded",
            key: `csharp_test_skip_recorded::${entry.identity}::${entry.skip}`,
            file,
            detail: `${entry.name} skips: ${entry.skip}`,
          },
    );
  }
  const reachesAssertion =
    entry.assertions.length > 0 ||
    entry.reachesHelper ||
    entry.qualifiedCalls.some((call) => crossFileHelpers.has(call));
  if (!reachesAssertion) {
    findings.push({
      code: "csharp_test_asserts_nothing",
      key: `csharp_test_asserts_nothing::${entry.identity}`,
      file,
      detail: `${entry.name} makes no assertion, directly or through an asserting helper`,
    });
    return findings;
  }
  if (entry.assertions.length > 0 && entry.assertions.every((assertion) => PRESENCE_ONLY.has(assertion)))
    findings.push({
      code: "csharp_test_vacuous_assertion",
      key: `csharp_test_vacuous_assertion::${entry.identity}`,
      file,
      detail: `${entry.name} asserts only ${[...new Set(entry.assertions)].join(", ")}`,
    });
  if (entry.exitLine !== null)
    findings.push({
      code: "csharp_test_silent_early_return",
      key: `csharp_test_silent_early_return::${entry.identity}`,
      file,
      detail: `${entry.name} leaves at line ${entry.exitLine} before it asserts anything`,
    });
  if (entry.bareCatch > 0)
    findings.push({
      code: "csharp_test_bare_catch",
      key: `csharp_test_bare_catch::${entry.identity}`,
      file,
      detail: `${entry.name} has ${entry.bareCatch} catch clause(s) that assert nothing about the failure`,
    });
  return findings;
}

/** Every `.cs` file under the Mod's test tree, sorted, skipping build output. */
function csharpSources(root) {
  const files = [];
  const walkDirectory = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORY_NAMES.has(entry.name)) walkDirectory(path);
      } else if (entry.isFile() && entry.name.endsWith(".cs"))
        files.push(
          path
            .slice(root.length + 1)
            .split(/[\\/]+/u)
            .join("/"),
        );
    }
  };
  walkDirectory(join(root, TEST_DIRECTORY));
  return files.sort();
}

/**
 * The whole reading: every case in every C# test file, the findings, and the files whose AST could not be read.
 *
 * Two phases over one parse per file: the cases are read while the trees are open, and the "asserts nothing" verdict is
 * made afterwards, because it needs the tree-wide set of asserting helpers other test classes expose. The parser is
 * passed in so the falsifier suite can hand one instance to many fixtures; the CLI creates one.
 */
export async function auditCsharpTestSubstance({ root = REPOSITORY_ROOT, parser = undefined } = {}) {
  const csharp = parser ?? (await createCsharpParser());
  const sources = csharpSources(root);
  const unreadable = [];
  const files = [];
  const casesByFile = new Map();
  const crossFileHelpers = new Set();
  for (const file of sources) {
    const source = readFileSync(join(root, file), "utf8");
    const tree = csharp.parse(source);
    try {
      if (tree.rootNode.hasError) {
        unreadable.push(file);
        continue;
      }
      const methods = [];
      const visit = (node, className) => {
        for (const child of node.namedChildren) {
          const owner =
            child.type === "class_declaration" ? textOf(child.childForFieldName("name"), source) : className;
          if (child.type === "method_declaration") methods.push({ node: child, className });
          visit(child, owner);
        }
      };
      visit(tree.rootNode, null);
      const helpers = assertingHelpers(
        methods.map((entry) => entry.node),
        source,
      );
      for (const { node, className } of methods) {
        if (className === null || !className.endsWith("Tests")) continue;
        const name = textOf(node.childForFieldName("name"), source);
        // The fixpoint, not the method's own body: `Run()` forwards to nine asserting helpers.
        if (!helpers.has(name)) continue;
        crossFileHelpers.add(`${className}.${name}`);
      }
      const cases = readCases({ file, source, tree, helpers });
      if (cases.length > 0) files.push({ file, cases: cases.length });
      casesByFile.set(file, cases);
    } finally {
      if (typeof tree.delete === "function") tree.delete();
    }
  }
  const findings = unreadable.map((file) => ({
    code: "csharp_test_file_unreadable",
    key: `csharp_test_file_unreadable::${file}`,
    file,
    detail: "tree-sitter-c-sharp reported a parse error, so this file's cases are unjudged",
  }));
  for (const [file, cases] of casesByFile)
    for (const entry of cases) findings.push(...findingsForCase({ file, entry, crossFileHelpers }));
  return {
    examined: files.length,
    methods: files.reduce((total, entry) => total + entry.cases, 0),
    files,
    findings,
    unreadable,
  };
}

/** The verdict, from the reading and the ledger. */
export function evaluateCsharpTestSubstance({ reading, ledger }) {
  const { newFindings, stale, held } = judgeQualityLedger({ observed: reading.findings, ledger });
  const findings = [
    ...newFindings.map((entry) => ({ code: entry.code, file: entry.file, detail: entry.detail })),
    ...stale.map((key) => ({
      code: "baseline_stale_entry",
      file: key.split("::")[1] ?? key,
      detail: `${key} is recorded but no longer observed; delete its entry`,
    })),
  ];
  return { status: findings.length === 0 ? "passed" : "failed", newFindings, stale, held, findings };
}

function report(reading, verdict, ledger) {
  const byCode = new Map();
  for (const finding of reading.findings) byCode.set(finding.code, (byCode.get(finding.code) ?? 0) + 1);
  const counts = [...byCode.entries()]
    .sort(([left], [right]) => left.localeCompare(right, "en"))
    .map(([code, count]) => `${code}=${count}`)
    .join(" ");
  process.stdout.write(
    `csharp test files examined ${reading.examined} · test methods ${reading.methods} · ` +
      `unreadable ${reading.unreadable.length} · findings ${reading.findings.length} · held ${verdict.held} · ` +
      `ledger ${ledger.recorded.size}${counts === "" ? "" : ` · ${counts}`}\n`,
  );
  for (const finding of verdict.findings) process.stderr.write(`${finding.code}:${finding.file}: ${finding.detail}\n`);
}

async function main(argv) {
  const root = rootFromArgv(argv, REPOSITORY_ROOT);
  const reading = await auditCsharpTestSubstance({ root });
  if (reading.examined === 0) {
    process.stdout.write(`csharp test files examined 0 over ${TEST_DIRECTORY} in ${root}, so nothing can be judged\n`);
    process.stdout.write(
      `${JSON.stringify({ gate: gateDeclaration.id, status: "blocked", examined: 0, findings: ["csharp_test_population_empty"] })}\n`,
    );
    process.stderr.write(
      `csharp_test_substance_blocked:no_test_file_parsed: ${TEST_DIRECTORY} produced no case, so a green run would ` +
        "describe a tree that was never read\n",
    );
    return EXIT_STATUS.blocked;
  }
  const ledger = readQualityLedger(root, BASELINE_PATH);
  const update = argv.includes("--update");
  const verdict = evaluateCsharpTestSubstance({ reading, ledger });
  if (update) {
    const written = writeQualityLedger(join(root, BASELINE_PATH), {
      dated: new Date().toISOString().slice(0, 10),
      note: "C# test cases whose claim is weaker than their title, measured at this commit. A record of debt, not an acceptance of it: delete an entry by strengthening the case, never by recording more.",
      reasons: LEDGER_REASONS,
      // A ledger records the classes that need their owner to decide what the case SHOULD say. The two classes that are a
      // defect at any size - a case that asserts nothing and an early return before any assertion - are never recorded:
      // they stay red until the case is strengthened or deleted.
      recorded: reading.findings
        .filter(
          (entry) =>
            entry.code === "csharp_test_vacuous_assertion" ||
            entry.code === "csharp_test_bare_catch" ||
            entry.code === "csharp_test_skip_recorded" ||
            entry.code === "csharp_test_file_unreadable",
        )
        .map((entry) => entry.key),
    });
    process.stdout.write(`csharp_test_substance_baseline_recorded entries=${written} into ${BASELINE_PATH}\n`);
    return EXIT_STATUS.passed;
  }
  const status = verdict.status;
  if (!argv.includes("--json")) report(reading, verdict, ledger);
  process.stdout.write(
    `${JSON.stringify({
      gate: gateDeclaration.id,
      status,
      examined: reading.examined,
      methods: reading.methods,
      unreadable: reading.unreadable.length,
      held: verdict.held,
      ledger: ledger.recorded.size,
      findings: verdict.findings.map((entry) => `${entry.code}:${entry.file}`),
    })}\n`,
  );
  return EXIT_STATUS[status];
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));
