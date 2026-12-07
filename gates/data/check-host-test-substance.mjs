#!/usr/bin/env node
/**
 * Host test substance: a `test(...)` whose body asserts nothing, asserts only truthiness, swallows an exception, or
 * leaves before it asserts anything is a green that says nothing about the Host.
 *
 * WHY (measured 2026-12-07). The Host keeps its falsifiers under `host/src` and `host/scripts`, and nothing asked what
 * any of them assert. The shapes that pass while proving nothing are mechanical, which is what makes them a gate:
 *
 *   `host_test_asserts_nothing`   the case builds a value, calls the producer and returns. A producer that threw would
 *                                 fail the build, so the case is one the compiler already covers. Reached through a
 *                                 same-file helper that asserts (`expectOutcome(...)`), the case IS asserting: the
 *                                 reading follows that hop, because a helper whose only job is to assert is the assertion.
 *   `host_test_vacuous_assertion` `assert.ok(value)` alone claims the value is truthy. It cannot fail when the value is
 *                                 the previous revision's, which is the failure these suites actually ship.
 *   `host_test_bare_catch`        `try { … } catch {}` converts the failure the case exists for into a pass. A catch
 *                                 that reads `.code`, `.message`, `.cause` or asserts is composing a falsifier.
 *   `host_test_silent_return`     `if (!exists) return;` in front of every assertion makes the case a no-op exactly
 *                                 where it matters - on the machine without the fixture - and reports the same green.
 *   `host_test_skip_without_reason` `t.skip()` with no reason is a hole nobody will revisit; `t.skip("…")` is a
 *                                 decision, and it is counted here.
 *
 * THE POPULATION, derived by parsing: `host/src/**\/*.test.ts` and `host/scripts/**\/*.test.mjs`, taken from
 * `tools/lib/maintained-test-population.mjs` rather than re-globbed here. A file the TypeScript parser rejects is COUNTED
 * AND NAMED (`unreadable`), never skipped: a scanner that drops what it cannot read measures a tree it did not look at.
 *
 * WHAT IS RECORDED rather than fixed, in `tools/host-test-substance-baseline.json` with a dated reason per code:
 * vacuous assertions, bare catches and the skips that already carry a reason. The two shapes that are a defect at any
 * size - a case that asserts nothing, and an early return before any assertion - are red on sight.
 *
 * ZERO POPULATION BLOCKS. "host test files examined 0" is a reader that lost the tree, not a tree without tests.
 *
 * Usage:
 *   node gates/data/check-host-test-substance.mjs              # 0 clean / 1 findings / 2 blocked
 *   node gates/data/check-host-test-substance.mjs --json       # the whole reading
 *   node gates/data/check-host-test-substance.mjs --root <dir>
 *   node gates/data/check-host-test-substance.mjs --update     # re-record the ledger
 *
 * red-proof: inject  a `test(...)` whose body calls a producer and asserts nothing -> `host_test_asserts_nothing`; a case
 *   whose only assertion is `assert.ok(x)` -> `host_test_vacuous_assertion`; `try { … } catch {}` ->
 *   `host_test_bare_catch`; `if (!exists) return;` before the only assertion -> `host_test_silent_return`; `t.skip()` with
 *   no reason -> `host_test_skip_without_reason`, while `t.skip("needs a junction")` is held by the ledger until
 *   recorded and then fails as `baseline_stale_entry` once the skip is gone; a root with no test file exits 2
 *   (gates/data/check-host-test-substance.test.mjs).
 */

// source-invariant: what a script test asserts is a property of the syntax tree (a bare assert.ok, a catch that checks no code, an early return before the first assertion), not of its types.
// source-expiry: when the Host test runner refuses a test whose body asserts nothing, so the shape cannot be committed at all.
export const gateDeclaration = {
  id: "check-host-test-substance",
  domain: "data",
  tier: "l1",
  kind: "ratchet",
};

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadHostTypeScript, rootFromArgv } from "../../tools/lib/gate-preamble.mjs";
import { maintainedTestFiles } from "../../tools/lib/maintained-test-population.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import {
  judgeQualityReading,
  readQualityLedger,
  reportQualityReading,
  writeQualityLedger,
} from "../../tools/lib/test-quality-ledger.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const BASELINE_PATH = "tools/host-test-substance-baseline.json";

/** What each ledger code records, written once so the document carries the date and the reason of the class. */
const LEDGER_REASONS = Object.freeze({
  host_test_vacuous_assertion:
    "the case's only claim is that a value is truthy; replacing it means deciding what the value should BE, which only the case's owner can state truthfully",
  host_test_bare_catch:
    "the catch either needs a named reason it is swallowed or needs the assertion its `try` was written for",
  host_test_skip_recorded:
    "a skip that states its reason is a decision; recording the reason is what keeps the skipped surface from growing anonymously",
  host_test_skip_condition:
    'the skip states a CONDITION (`process.platform !== "win32"`) rather than a reason, so a reader of the suite cannot tell why the surface is dark; naming the reason is the file owner\'s change',
  host_test_silent_return:
    'the case leaves before it asserts when its platform or fixture is unavailable, which reads as a pass on the machine that lacks it; spelling that as `{ skip: "…" }` is the file owner\'s change',
  host_test_file_unreadable:
    "the TypeScript parser rejected this file, so its cases are unjudged; the entry disappears when the file parses",
});

const EXIT_STATUS = Object.freeze({ passed: 0, failed: 1, blocked: 2 });

/** The globals that build a timer: how a race element rejects when a promise never settles. */
const TIMER_GLOBALS = new Set(["setTimeout", "setInterval", "setImmediate"]);

/** The two Host scopes this gate judges. */
const HOST_TEST_SCOPES = /^(?:host\/src\/.*\.test\.ts|host\/scripts\/.*\.test\.mjs)$/u;

/** The `node:test` entry points that declare a case. */
const TEST_DECLARATIONS = new Set(["test", "it"]);

/** The names a `node:test` callback parameter may carry: `t.skip`, `t.assert` read through this. */
const TEST_CONTEXT = "t";

/** The one claim that only says a value is truthy. */
const VACUOUS_ASSERTION = "ok";

/** The members a catch reads when it composes a falsifier rather than swallowing the failure. */
const ERROR_DETAILS = new Set(["code", "message", "cause", "name", "stack", "errors"]);

/** A method whose own name says it asserts: `expectOutcome`, `assertHostCurrent`, `verifyReceipt`. */
const ASSERTION_VERB = /^(?:assert|expect|verify)[A-Z]\w*$/u;

/** The names this file binds for `assert`: a default import, a namespace import, or a named one. */
export function assertNames(source, typescript) {
  const names = new Set();
  const visit = (node) => {
    if (
      typescript.isImportDeclaration(node) &&
      (node.moduleSpecifier.text === "node:assert" || node.moduleSpecifier.text === "node:assert/strict")
    ) {
      const clause = node.importClause;
      if (clause?.name !== undefined) names.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings !== undefined && typescript.isNamespaceImport(bindings)) names.add(bindings.name.text);
      if (bindings !== undefined && typescript.isNamedImports(bindings))
        for (const element of bindings.elements) names.add(element.propertyName?.text ?? element.name.text);
    }
    typescript.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/** The names this file binds for `test`/`it`, so a local function called `test` is not a case. */
export function testNames(source, typescript) {
  const names = new Set();
  const visit = (node) => {
    if (typescript.isImportDeclaration(node) && node.moduleSpecifier.text === "node:test") {
      const clause = node.importClause;
      // The default export of `node:test` IS the `test` function, and this tree's suites mostly name it `test`.
      if (clause?.name !== undefined) names.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings !== undefined && typescript.isNamedImports(bindings))
        for (const element of bindings.elements) names.add(element.propertyName?.text ?? element.name.text);
      if (bindings !== undefined && typescript.isNamespaceImport(bindings)) names.add(bindings.name.text);
    }
    typescript.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/** The method name when this expression is an assertion the file can make, or `null`. */
export function assertionName(expression, assertNames_, typescript) {
  if (!typescript.isCallExpression(expression)) return null;
  const callee = expression.expression;
  if (!typescript.isPropertyAccessExpression(callee)) return null;
  const method = callee.name.text;
  // A domain verb that names itself an assertion is one: `expectOutcome(…)`, `assertHostCurrent(…)`.
  if (ASSERTION_VERB.test(method)) return method;
  let receiver = callee.expression;
  while (typescript.isPropertyAccessExpression(receiver)) receiver = receiver.expression;
  if (!typescript.isIdentifier(receiver)) return null;
  // `t.assert.equal(...)` reads through the callback's own parameter; `assert.equal(...)` through the import.
  if (assertNames_.has(receiver.text)) return method;
  if (receiver.text === TEST_CONTEXT && typescript.isPropertyAccessExpression(callee.expression)) return method;
  return null;
}

/** Every assertion in a subtree, as the method names it asserts with. */
function assertionsIn(node, assertNames_, typescript) {
  const found = [];
  const visit = (child) => {
    const name = assertionName(child, assertNames_, typescript);
    if (name !== null) found.push(name);
    typescript.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/** Whether a case reaches an assertion through a same-file helper that asserts. */
function callsAssertingHelper(node, helpers, typescript) {
  let reached = false;
  const visit = (child) => {
    if (reached) return;
    if (
      typescript.isCallExpression(child) &&
      typescript.isIdentifier(child.expression) &&
      helpers.has(child.expression.text)
    )
      reached = true;
    typescript.forEachChild(child, visit);
  };
  visit(node);
  return reached;
}

/**
 * Whether this subtree races a promise against a timer that REJECTS: `Promise.race([work(), new Promise((_, reject) =>
 * setTimeout(() => reject(new Error("never_returned")), 1_000))])` IS a falsifier - the timer's rejection fails the
 * case - and a reader that only knew `assert.*` called such a case "asserts nothing" (2026-12-07,
 * `action-execution-coordinator.internal.test.ts:318`).
 */
function racesARejectingTimer(node, typescript) {
  let found = false;
  const visit = (child) => {
    if (found) return;
    if (
      typescript.isCallExpression(child) &&
      typescript.isPropertyAccessExpression(child.expression) &&
      (child.expression.name.text === "race" || child.expression.name.text === "all")
    )
      for (const argument of child.arguments)
        if (typescript.isArrayLiteralExpression(argument))
          for (const element of argument.elements) if (rejectsFromTimer(element, typescript)) found = true;
    typescript.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/** Whether one element of a race is a promise whose rejection comes from a timer. */
function rejectsFromTimer(element, typescript) {
  if (!typescript.isNewExpression(element)) return false;
  let rejects = false;
  const visit = (child) => {
    if (rejects) return;
    if (
      typescript.isCallExpression(child) &&
      typescript.isIdentifier(child.expression) &&
      TIMER_GLOBALS.has(child.expression.text) &&
      child.arguments.some((argument) => /reject/u.test(argument.getText()))
    )
      rejects = true;
    typescript.forEachChild(child, visit);
  };
  visit(element);
  return rejects;
}

/**
 * The names of the helpers a case may reach its assertion through: a same-file function whose body asserts, and every
 * name this file imports from a `*-test-support.*` module - a module whose whole purpose is to assert about the producer
 * it accompanies (`assertReportsWithoutInstructing`).
 */
function assertingHelpers(source, assertNames_, typescript) {
  const helpers = new Set();
  // A helper that runs a child process which must exit 0 is a falsifier: a non-zero exit throws into the case.
  const THROWING_PROCESS_CALL = /\b(?:execFileSync|execFileAsync|execFile|execSync|spawnSync)\s*\(/u;
  const visit = (node) => {
    if (typescript.isFunctionDeclaration(node) && node.name !== undefined && node.body !== undefined)
      if (
        assertionsIn(node.body, assertNames_, typescript).length > 0 ||
        THROWING_PROCESS_CALL.test(node.body.getText())
      )
        helpers.add(node.name.text);
    // `const expectRedacted = (…) => { assert… }` is the same helper spelled as a binding.
    if (
      typescript.isVariableDeclaration(node) &&
      typescript.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (typescript.isArrowFunction(node.initializer) || typescript.isFunctionExpression(node.initializer)) &&
      assertionsIn(node.initializer.body, assertNames_, typescript).length > 0
    )
      helpers.add(node.name.text);
    if (
      typescript.isImportDeclaration(node) &&
      /test-support(?:\.[jt]s)?$/u.test(node.moduleSpecifier.text.replace(/\.js$/u, ""))
    ) {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && typescript.isNamedImports(bindings))
        for (const element of bindings.elements) helpers.add(element.name.text);
    }
    typescript.forEachChild(node, visit);
  };
  visit(source);
  return helpers;
}

/** Whether a catch clause reads the failure rather than swallowing it. */
function catchAssertsSomething(clause, assertNames_, typescript) {
  if (assertionsIn(clause.block, assertNames_, typescript).length > 0) return true;
  let readsDetail = false;
  const visit = (child) => {
    if (readsDetail) return;
    if (typescript.isPropertyAccessExpression(child) && ERROR_DETAILS.has(child.name.text)) readsDetail = true;
    if (typescript.isBinaryExpression(child) && child.operatorToken.kind === typescript.SyntaxKind.InstanceOfKeyword)
      readsDetail = true;
    typescript.forEachChild(child, visit);
  };
  visit(clause.block);
  return readsDetail;
}

/**
 * The position of a `return` that leaves the case before it asserts anything, or `null`.
 *
 * Only statement lists are walked, and a nested function's body is not one of them: a `return` inside a callback the case
 * passes on is that callback's exit, not the case's. A return the case already ANNOUNCED is not silent either - the
 * sanctioned shape is `if (!available) { t.skip("needs a junction fixture"); return; }`, and a gate that reddened it
 * would force every honest skip to assert about a fixture it does not have.
 */
export function exitsBeforeAsserting(
  body,
  assertNames_,
  typescript,
  announcedSkips = [],
  skippingHelperNames = new Set(),
) {
  const isFunctionBoundary = (node) =>
    typescript.isFunctionDeclaration(node) ||
    typescript.isFunctionExpression(node) ||
    typescript.isArrowFunction(node) ||
    typescript.isMethodDeclaration(node) ||
    typescript.isConstructorDeclaration(node) ||
    typescript.isGetAccessorDeclaration(node) ||
    typescript.isSetAccessorDeclaration(node);
  let firstAssertion = null;
  const findFirst = (node) => {
    if (firstAssertion !== null) return;
    // An assertion inside a callback the case passes on belongs to that callback, not to the case's own body.
    if (isFunctionBoundary(node)) return;
    if (assertionName(node, assertNames_, typescript) !== null) {
      firstAssertion = node.pos;
      return;
    }
    typescript.forEachChild(node, findFirst);
  };
  findFirst(body);
  if (firstAssertion === null) return null;
  // A return guarded by a same-file helper that skips with a reason is an ANNOUNCED exit, not a silent one: the reason is
  // in the helper, and the reading has to follow the hop or it calls the best-documented exits in the suite holes.
  const guardedBySkipHelper = [];
  if (skippingHelperNames.size > 0) {
    const collect = (node) => {
      if (isFunctionBoundary(node)) return;
      // The guard is written if (!requireFixture(t)) return;, so the call sits under a ! - unwrap the negation
      // before asking whether a skipping helper decided the exit.
      const condition =
        typescript.isIfStatement(node) &&
        typescript.isPrefixUnaryExpression(node.expression) &&
        node.expression.operator === typescript.SyntaxKind.ExclamationToken
          ? node.expression.operand
          : node.expression;
      if (
        typescript.isIfStatement(node) &&
        typescript.isCallExpression(condition) &&
        typescript.isIdentifier(condition.expression) &&
        skippingHelperNames.has(condition.expression.text)
      ) {
        const findReturns = (child) => {
          if (isFunctionBoundary(child)) return;
          if (typescript.isReturnStatement(child)) guardedBySkipHelper.push({ position: child.pos });
          typescript.forEachChild(child, findReturns);
        };
        findReturns(node.thenStatement);
      }
      typescript.forEachChild(node, collect);
    };
    collect(body);
  }
  const announced = [...announcedSkips, ...guardedBySkipHelper];
  let position = null;
  const judgeReturn = (statement) => {
    // `return assert.rejects(pending, …)` IS the assertion: the return hands it back rather than leaving early.
    if (assertionsIn(statement, assertNames_, typescript).length > 0) return;
    if (position !== null || statement.pos >= firstAssertion) return;
    // <= because a guarded exit is announced AT the return itself: if (!requireFixture(t)) return; records the
    // return's own position, so a strict comparison would leave exactly the shape this rule is about unannounced.
    if (announced.some((skip) => skip.position <= statement.pos)) return;
    position = statement.pos;
  };
  const visitStatements = (node) => {
    for (const statement of node.statements ?? []) {
      if (typescript.isReturnStatement(statement)) judgeReturn(statement);
      else walk(statement);
    }
  };
  const walk = (node) => {
    if (isFunctionBoundary(node)) return;
    if (typescript.isReturnStatement(node)) {
      judgeReturn(node);
      return;
    }
    if (typescript.isBlock(node)) {
      visitStatements(node);
      return;
    }
    typescript.forEachChild(node, walk);
  };
  visitStatements(body);
  return position;
}

/**
 * The exits a case ANNOUNCES: a log/error/diagnostic/write call that prints this tree's `not_measured:`/`blocked` line.
 *
 * A case that says why it cannot measure has documented its exit; the reading pairs these with the skips so an early
 * return beside an announcement is a recorded decision rather than a silent one.
 */
function announcementsIn(node, typescript) {
  const announced = [];
  const collect = (child) => {
    if (
      typescript.isCallExpression(child) &&
      typescript.isPropertyAccessExpression(child.expression) &&
      ["log", "error", "diagnostic", "write"].includes(child.expression.name.text) &&
      /not_measured|blocked|BLOCKED/u.test(child.getText())
    )
      announced.push({ position: child.pos });
    typescript.forEachChild(child, collect);
  };
  collect(node);
  return announced;
}

/** How many `try` blocks a case carries whose `catch` asserts nothing about the failure. */
function bareCatchCount(node, assertNames_, typescript) {
  let bareCatch = 0;
  const count = (child) => {
    if (
      typescript.isTryStatement(child) &&
      child.catchClause !== undefined &&
      !catchAssertsSomething(child.catchClause, assertNames_, typescript)
    )
      bareCatch += 1;
    typescript.forEachChild(child, count);
  };
  count(node);
  return bareCatch;
}

/** The cases one file declares, as facts rather than findings. */
export function readCases({ file, ast, assertNames_, testNameSet, helpers, skippingHelpers = new Set(), typescript }) {
  const cases = [];
  const isCaseCallee = (callee) => {
    if (typescript.isIdentifier(callee)) return testNameSet.has(callee.text) && TEST_DECLARATIONS.has(callee.text);
    if (!typescript.isPropertyAccessExpression(callee)) return false;
    if (typescript.isIdentifier(callee.expression))
      return testNameSet.has(callee.expression.text) && ["only", "skip", "todo"].includes(callee.name.text);
    if (
      typescript.isPropertyAccessExpression(callee.expression) &&
      typescript.isIdentifier(callee.expression.expression)
    )
      return testNameSet.has(callee.expression.expression.text);
    return false;
  };
  const visit = (node) => {
    if (typescript.isCallExpression(node) && isCaseCallee(node.expression)) {
      const fact = caseFactOf(node, {
        typescript,
        ast,
        file,
        assertNames_,
        helpers,
        skippingHelperNames: skippingHelpers,
      });
      if (fact !== null) cases.push(fact);
    }
    typescript.forEachChild(node, visit);
  };
  visit(ast);
  return cases;
}

/**
 * One case's facts, or `null` when the call is not a case DECLARATION.
 *
 * A call to a function NAMED `test` is not a declaration: `assert.equal((await test()).outcome, "ready")` calls the
 * suite's own endpoint helper, and reading it as a case reported the host-service routes as asserting nothing.
 *
 * Separate from the walk so the walk is a walk: the reader had the callee check, the title, the option object, the
 * in-body `t.skip` call, the announcements, the bare-catch count and the exit position in one closure.
 */
function caseFactOf(node, { typescript, ast, file, assertNames_, helpers, skippingHelperNames = new Set() }) {
  const [title] = node.arguments;
  const callback = [...node.arguments]
    .reverse()
    .find((argument) => typescript.isArrowFunction(argument) || typescript.isFunctionExpression(argument));
  if (callback === undefined || node.arguments.length < 2) return null;
  const body = callback?.body;
  const block = body !== undefined && typescript.isBlock(body) ? body : undefined;
  // A case written as `() => withRoot(async (root) => { … })` carries its assertions in the CALL, not in the callback's
  // own statements, so the whole body is what the reading judges.
  const judged = body;
  let titleText = "<computed title>";
  if (title !== undefined) titleText = typescript.isStringLiteralLike(title) ? title.text : title.getText(ast);
  const skips = skipOptionsOf(node, typescript);
  if (block !== undefined) {
    const collect = (child) => {
      if (
        typescript.isCallExpression(child) &&
        typescript.isPropertyAccessExpression(child.expression) &&
        child.expression.name.text === "skip"
      )
        skips.push({ reason: child.arguments[0], condition: false, position: child.pos });
      typescript.forEachChild(child, collect);
    };
    collect(block);
  }
  const announced = judged === undefined ? [] : announcementsIn(judged, typescript);
  return {
    title: titleText,
    identity: `${file}::${titleText}`,
    skips,
    skipped: skips.length > 0,
    assertions: judged === undefined ? [] : assertionsIn(judged, assertNames_, typescript),
    reachesHelper: judged !== undefined && callsAssertingHelper(judged, helpers, typescript),
    awaitDeadlineFalsifier: judged !== undefined && racesARejectingTimer(judged, typescript),
    bareCatch: judged === undefined ? 0 : bareCatchCount(judged, assertNames_, typescript),
    exitPosition:
      block === undefined
        ? null
        : exitsBeforeAsserting(block, assertNames_, typescript, [...skips, ...announced], skippingHelperNames),
    line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1,
  };
}

/**
 * The names of same-file helpers that SKIP with a reason, so a case that returns because one of them refused is a recorded
 * decision rather than a silent exit.
 *
 * Measured 2026-12-07: `if (!requireFixture(t)) return;` was reported as `host_test_silent_return` at two sites, and
 * `requireFixture` is `if (existsSync(FIXTURE)) return true; t.skip("not measured: …"); return false;`. The reading judged
 * the CALL SITE and never followed the hop, so the most carefully-documented exits in the Host suite were the ones it
 * called holes - the same mistake the skip-reason rule made about template literals.
 */
export function skippingHelpers(source, typescript) {
  const helpers = new Set();
  const callsSkip = (body) =>
    body !== undefined &&
    /\bskip\s*\(/u.test(body.getText(source)) &&
    /\bskip\s*\(\s*[`"']/u.test(body.getText(source));
  const visit = (node) => {
    if (typescript.isFunctionDeclaration(node) && node.name !== undefined && callsSkip(node.body))
      helpers.add(node.name.text);
    if (
      typescript.isVariableDeclaration(node) &&
      typescript.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (typescript.isArrowFunction(node.initializer) || typescript.isFunctionExpression(node.initializer)) &&
      callsSkip(node.initializer.body)
    )
      helpers.add(node.name.text);
    typescript.forEachChild(node, visit);
  };
  visit(source);
  return helpers;
}

/**
 * Whether a skip's argument STATES a reason.
 *
 * Three spellings state one: a string literal, a template with no interpolation (`isStringLiteralLike` covers both), and a
 * template WITH an interpolation - `` t.skip(`symlink creation unavailable: ${error.code}`) `` - which is the most
 * informative form a suite writes and which `isStringLiteralLike` reports as false. Measured 2026-12-07: that last shape
 * was reported as `host_test_skip_without_reason` at eight sites, every one of them naming the actual failure, so the rule
 * was pushing authors toward a worse reason rather than catching a hole. A template whose head is blank (`${x}` alone)
 * states nothing and stays a finding.
 */
function statesAReason(reason, typescript) {
  if (reason === undefined) return false;
  if (typescript.isStringLiteralLike(reason)) return reason.text.trim() !== "";
  if (typescript.isTemplateExpression(reason)) return reason.head.text.trim() !== "";
  return false;
}

/** The judgements for one case. */
export function findingsForCase({ entry, typescript }) {
  const findings = [];
  for (const skip of entry.skips) {
    const stated = statesAReason(skip.reason, typescript);
    if (stated)
      findings.push({
        code: "host_test_skip_recorded",
        key: `host_test_skip_recorded::${entry.identity}::${skip.reason.getText()}`,
        detail: `${entry.title} skips: ${skip.reason.getText()}`,
      });
    else if (skip.condition && skip.reason !== undefined)
      findings.push({
        code: "host_test_skip_condition",
        key: `host_test_skip_condition::${entry.identity}::${skip.reason.getText()}`,
        detail: `${entry.title} skips on a condition, not a reason: ${skip.reason.getText()}`,
      });
    else
      findings.push({
        code: "host_test_skip_without_reason",
        key: `host_test_skip_without_reason::${entry.identity}::${skip.position}`,
        detail: `${entry.title} skips with no reason`,
      });
  }
  const reachesAssertion = entry.assertions.length > 0 || entry.reachesHelper || entry.awaitDeadlineFalsifier;
  // A case that declares itself skipped does not run, so it owes no assertion: its skip is the whole reading.
  if (entry.skipped) return findings;
  if (!reachesAssertion) {
    findings.push({
      code: "host_test_asserts_nothing",
      key: `host_test_asserts_nothing::${entry.identity}`,
      detail: `${entry.title} makes no assertion, directly or through an asserting helper`,
    });
    return findings;
  }
  if (entry.assertions.length > 0 && entry.assertions.every((name) => name === VACUOUS_ASSERTION))
    findings.push({
      code: "host_test_vacuous_assertion",
      key: `host_test_vacuous_assertion::${entry.identity}`,
      detail: `${entry.title} asserts only ${VACUOUS_ASSERTION}()`,
    });
  if (entry.exitPosition !== null)
    findings.push({
      code: "host_test_silent_return",
      key: `host_test_silent_return::${entry.identity}`,
      detail: `${entry.title} returns before it asserts anything`,
    });
  if (entry.bareCatch > 0)
    findings.push({
      code: "host_test_bare_catch",
      key: `host_test_bare_catch::${entry.identity}`,
      detail: `${entry.title} has ${entry.bareCatch} catch clause(s) that assert nothing about the failure`,
    });
  return findings;
}

/** The Host test files this gate judges: the two scopes, from the authored population. */
export function hostTestPopulationFiles({ root }) {
  return maintainedTestFiles({ root })
    .map((entry) => entry.file)
    .filter((file) => HOST_TEST_SCOPES.test(file))
    .sort();
}

/** The whole reading: every case in every Host test file, the findings, and the files that did not parse. */
export function auditHostTestSubstance({ root = REPOSITORY_ROOT } = {}) {
  const typescript = loadHostTypeScript(REPOSITORY_ROOT);
  const files = hostTestPopulationFiles({ root });
  const unreadable = [];
  const findings = [];
  let cases = 0;
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    const ast = typescript.createSourceFile(
      file,
      source,
      typescript.ScriptTarget.Latest,
      true,
      file.endsWith(".ts") ? typescript.ScriptKind.TS : typescript.ScriptKind.JS,
    );
    if (ast.parseDiagnostics !== undefined && ast.parseDiagnostics.length > 0) {
      unreadable.push(`${file}: ${String(ast.parseDiagnostics[0].messageText)}`);
      continue;
    }
    const names = assertNames(ast, typescript);
    const casesInFile = readCases({
      file,
      ast,
      assertNames_: names,
      testNameSet: testNames(ast, typescript),
      helpers: assertingHelpers(ast, names, typescript),
      skippingHelpers: skippingHelpers(ast, typescript),
      typescript,
    });
    for (const entry of casesInFile) {
      cases += 1;
      for (const finding of findingsForCase({ entry, typescript }))
        findings.push({ ...finding, file, detail: `${file}:${entry.line}: ${finding.detail}` });
    }
  }
  for (const line of unreadable)
    findings.push({
      code: "host_test_file_unreadable",
      key: `host_test_file_unreadable::${line.split(":")[0]}`,
      file: line.split(":")[0],
      detail: line,
    });
  return { examined: files.length, cases, files, findings, unreadable };
}

/**
 * The skips a case declares in its OPTION OBJECT: `test(title, { skip: "…" }, fn)`.
 *
 * Separate from the case reader because it is a small closed rule over one argument, and the reader already carries the
 * body judgement, the title, and the argument/callee checks at the same time.
 */
function skipOptionsOf(node, typescript) {
  const skips = [];
  const options = node.arguments.find((argument) => typescript.isObjectLiteralExpression(argument));
  if (options === undefined) return skips;
  for (const property of options.properties) {
    if (!typescript.isPropertyAssignment(property)) continue;
    if (!typescript.isIdentifier(property.name) || property.name.text !== "skip") continue;
    skips.push({
      reason: typescript.isBooleanLiteral(property.initializer) ? undefined : property.initializer,
      condition: !typescript.isBooleanLiteral(property.initializer),
      position: property.pos,
    });
  }
  return skips;
}

/** The verdict, from the reading and the ledger. */
export function evaluateHostTestSubstance({ reading, ledger }) {
  return judgeQualityReading({ reading, ledger });
}

function report(reading, verdict, ledger) {
  reportQualityReading({
    population: `host test files examined ${reading.examined} · test cases ${reading.cases} · unreadable ${reading.unreadable.length}`,
    reading,
    verdict,
    ledger,
  });
}

function main(argv) {
  const root = rootFromArgv(argv, REPOSITORY_ROOT);
  const reading = auditHostTestSubstance({ root });
  if (reading.examined === 0) {
    process.stdout.write(`host test files examined 0 in ${root}, so nothing can be judged\n`);
    process.stdout.write(
      `${JSON.stringify({ gate: gateDeclaration.id, status: "blocked", examined: 0, findings: ["host_test_population_empty"] })}\n`,
    );
    process.stderr.write(
      "host_test_substance_blocked:no_test_file_found: `host/src` and `host/scripts` produced no test file, so a green " +
        "run would describe a tree that was never read\n",
    );
    return EXIT_STATUS.blocked;
  }
  const ledger = readQualityLedger(root, BASELINE_PATH);
  if (argv.includes("--update")) {
    const written = writeQualityLedger(join(root, BASELINE_PATH), {
      dated: new Date().toISOString().slice(0, 10),
      note: "Host test cases whose claim is weaker than their title, measured at this commit. A record of debt, not an acceptance of it: delete an entry by strengthening the case, never by recording more.",
      reasons: LEDGER_REASONS,
      recorded: reading.findings.map((entry) => entry.key),
    });
    process.stdout.write(`host_test_substance_baseline_recorded entries=${written} into ${BASELINE_PATH}\n`);
    return EXIT_STATUS.passed;
  }
  const verdict = evaluateHostTestSubstance({ reading, ledger });
  if (argv.includes("--json"))
    for (const finding of verdict.findings)
      process.stderr.write(`${finding.code}:${finding.file}: ${finding.detail}\n`);
  else report(reading, verdict, ledger);
  process.stdout.write(
    `${JSON.stringify({
      gate: gateDeclaration.id,
      status: verdict.status,
      examined: reading.examined,
      cases: reading.cases,
      unreadable: reading.unreadable.length,
      held: verdict.held,
      ledger: ledger.recorded.size,
      findings: verdict.findings.map((entry) => `${entry.code}:${entry.file}`),
    })}\n`,
  );
  return EXIT_STATUS[verdict.status];
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
