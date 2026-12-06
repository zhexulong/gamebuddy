#!/usr/bin/env node
/**
 * Gate: multiday_transition_cases/v1
 *
 * THE DEFECT CLASS: day-1-only testing on cross-day and clocked Mod state. A handler or state machine runs cleanly
 * through day 1 (or when only source-pinned via `MethodBody(...)`), then fails on day >= 2 (`dawn day 2`, `Tick` across
 * sleep/reconnect, stale dialogue left from ended day, crop ledger or invalidation on second day-start).
 *
 * POPULATION IS DERIVED from `integrations/stardew/` C# ASTs via `tree-sitter-c-sharp`:
 *   1. Concrete classes implementing `IClockedGameState`;
 *   2. Production methods wired to SMAPI `DayStarted +=` and their Mod day-boundary callees.
 *
 * PROPERTY: Each population member must have at least one `[Fact]` or `[Theory]` behavioral unit test under
 * `integrations/stardew/tests/` that invokes/exercises it across a multi-day or multi-step transition (not merely
 * `MethodBody(...)` source pinning, and not a single-shot call).
 *
 * Pre-existing untested handlers sit in `tools/multiday-transition-cases-baseline.json` (shrinking ratchet: stale
 * entries fail once behavioral multi-day tests are added; new handlers/clocked machines fail immediately).
 *
 * red-proof: inject  a runtime `DayStarted +=` handler calling `ResetDailyState()` and a runtime `IClockedGameState`
 *   with only a single-shot or `MethodBody()`-only test -> fails RED (`multiday_handler_untested`); behavioral
 *   two-day/two-tick test passes; empty `integrations/stardew` exits 2 (`population_empty`)
 *   (gates/stardew/check-multiday-transition-cases.test.mjs).
 */
// source-invariant: Multi-day and clocked-machine regressions occur on day >= 2 or repeated cycles where day-1 tests and MethodBody() text pins stay green; AST analysis across runtime handlers and xUnit Facts/Theories verifies behavioral multi-step test coverage.
// source-expiry: when xUnit/reflection integration suites enforce parameterized MultiDay/Epoch contracts across every DayStarted callee as well as IClockedGameState.

export const gateDeclaration = {
  id: "check-multiday-transition-cases",
  domain: "stardew",
  tier: "l0",
  kind: "totality",
};

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createCsharpParser } from "../../tools/lib/csharp-parser.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const DEFAULT_BASELINE = join(REPOSITORY_ROOT, "tools", "multiday-transition-cases-baseline.json");

const SKIP_RUNTIME_DIRS = new Set(["tests", "obj", "bin", "node_modules"]);
const SKIP_TEST_OBJ_DIRS = new Set(["obj", "bin", "node_modules"]);
const FRAMEWORK_CALLEES = new Set(["Log", "TryGetAiState", "PublishLifecycle", "Observe"]);

function collectCsharpFiles(root, { includeTests }) {
  const dir = join(root, "integrations", "stardew");
  if (!existsSync(dir)) return [];
  const found = [];
  const walk = (current) => {
    for (const entry of readdirSync(current)) {
      if (entry.startsWith(".")) continue;
      if (includeTests ? SKIP_TEST_OBJ_DIRS.has(entry) : SKIP_RUNTIME_DIRS.has(entry)) continue;
      const full = join(current, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        if (includeTests && current === dir && entry !== "tests") continue;
        walk(full);
      } else if (entry.endsWith(".cs") && (!includeTests || full.includes(`${sep}tests${sep}`))) {
        found.push(relative(root, full).split(sep).join("/"));
      }
    }
  };
  if (includeTests) {
    const testsDir = join(dir, "tests");
    if (!existsSync(testsDir)) return [];
    walk(testsDir);
  } else {
    walk(dir);
  }
  return found.sort();
}

function astWalk(node, visit) {
  visit(node);
  for (const child of node.namedChildren) astWalk(child, visit);
}

function nodeText(node, source) {
  return node ? source.slice(node.startIndex, node.endIndex) : "";
}

function invokedMethodName(invocationNode, source) {
  const fn = invocationNode.childForFieldName("function");
  if (!fn) return null;
  if (fn.type === "identifier") return nodeText(fn, source);
  if (fn.type === "member_access_expression") {
    const nameNode = fn.childForFieldName("name");
    return nameNode ? nodeText(nameNode, source) : null;
  }
  return null;
}

function scanRuntimeFile({ relPath, source, tree }, clockedMachines, dayHandlerNames, methodBodiesByName) {
  astWalk(tree.rootNode, (node) => {
    if (node.type === "class_declaration") {
      const baseList = node.namedChildren.find((c) => c.type === "base_list");
      if (nodeText(baseList, source).includes("IClockedGameState")) {
        const className = nodeText(node.childForFieldName("name"), source);
        if (className) {
          clockedMachines.push({
            kind: "clocked_machine",
            name: className,
            matchTokens: [className, "IClockedGameState", "Tick"],
            relPath,
            key: `${relPath}::${className}::multiday_clocked_untested`,
          });
        }
      }
      return;
    }
    if (node.type === "assignment_expression") {
      const text = nodeText(node, source);
      if (text.includes("DayStarted") && text.includes("+=")) {
        const handler = nodeText(node.childForFieldName("right"), source).split(".").at(-1);
        if (handler) dayHandlerNames.add(handler);
      }
      return;
    }
    if (node.type === "method_declaration") {
      const methodName = nodeText(node.childForFieldName("name"), source);
      const paramsText = nodeText(node.childForFieldName("parameters"), source);
      if (paramsText.includes("DayStartedEventArgs")) dayHandlerNames.add(methodName);
      if (methodName) {
        const list = methodBodiesByName.get(methodName) ?? [];
        list.push({ relPath, source, node });
        methodBodiesByName.set(methodName, list);
      }
    }
  });
}

function collectRuntimeDayPopulation(parsedRuntime) {
  const dayHandlerNames = new Set();
  const methodBodiesByName = new Map();
  const clockedMachines = [];
  for (const parsedFile of parsedRuntime) {
    scanRuntimeFile(parsedFile, clockedMachines, dayHandlerNames, methodBodiesByName);
  }

  const population = [...clockedMachines];
  const seenHandlerKeys = new Set();
  for (const handlerName of [...dayHandlerNames].sort()) {
    const defs = methodBodiesByName.get(handlerName) ?? [];
    for (const { relPath, source, node } of defs) {
      const callees = [];
      astWalk(node, (child) => {
        if (child.type !== "invocation_expression") return;
        const callee = invokedMethodName(child, source);
        if (!callee || FRAMEWORK_CALLEES.has(callee)) return;
        if (callee === handlerName) return;
        const fnText = nodeText(child.childForFieldName("function"), source);
        if (fnText.startsWith("Game1.") || fnText.startsWith("Monitor.") || fnText.includes(".Monitor.")) return;
        callees.push(callee);
      });
      if (callees.length === 0) {
        const key = `${relPath}::${handlerName}::multiday_handler_untested`;
        if (!seenHandlerKeys.has(key)) {
          seenHandlerKeys.add(key);
          population.push({
            kind: "day_handler",
            name: handlerName,
            matchTokens: [handlerName],
            relPath,
            key,
          });
        }
      } else {
        for (const callee of [...new Set(callees)]) {
          const key = `${relPath}::${handlerName}->${callee}::multiday_handler_untested`;
          if (seenHandlerKeys.has(key)) continue;
          seenHandlerKeys.add(key);
          const extra = callee === "TryEmitCropFieldLedger" ? ["CropFieldLedger"] : [];
          // Include 1-hop same-file helper callees (e.g. wrapper delegating to SleepAndAdvanceDayLifecycle helper).
          const wrapperDefs = (methodBodiesByName.get(callee) ?? []).filter((d) => d.relPath === relPath);
          for (const wDef of wrapperDefs) {
            astWalk(wDef.node, (wChild) => {
              if (wChild.type !== "invocation_expression") return;
              const inner = invokedMethodName(wChild, wDef.source);
              if (inner && !FRAMEWORK_CALLEES.has(inner) && inner !== callee) extra.push(inner);
            });
          }
          population.push({
            kind: "day_callee",
            name: callee,
            matchTokens: [...new Set([callee, ...extra])],
            relPath,
            key,
          });
        }
      }
    }
  }
  return population;
}

function isXunitTestMethod(methodNode, source) {
  for (const child of methodNode.namedChildren) {
    if (child.type !== "attribute_list") continue;
    const text = nodeText(child, source);
    if (text.includes("[Fact") || text.includes("[Theory") || text.includes("Fact]") || text.includes("Theory]")) {
      return true;
    }
  }
  return false;
}

function inspectTestBody(body, source) {
  const nonPinCalls = [];
  let stringRefCount = 0;
  let numericDayGe2 = false;
  astWalk(body, (c) => {
    if (c.type === "invocation_expression" || c.type === "object_creation_expression") {
      const callTxt = nodeText(c, source);
      if (!(callTxt.startsWith("MethodBody(") || callTxt.includes(".Should().Contain("))) {
        nonPinCalls.push(callTxt);
      }
      return;
    }
    if (c.type === "string_literal") {
      const lit = nodeText(c, source);
      if (lit.includes("day_started") || lit.includes("Day")) stringRefCount += 1;
      return;
    }
    if (c.type === "integer_literal" && Number(nodeText(c, source)) >= 2) {
      numericDayGe2 = true;
    }
  });
  return { nonPinCalls, stringRefCount, numericDayGe2 };
}

function collectTestMethodEntries(parsedTests) {
  const entries = [];
  for (const { relPath, source, tree } of parsedTests) {
    const fileConsts = [];
    astWalk(tree.rootNode, (node) => {
      if (node.type === "field_declaration") {
        const txt = nodeText(node, source);
        if (txt.includes("Day") || txt.includes("day")) fileConsts.push(txt);
        return;
      }
      if (node.type !== "method_declaration" || !isXunitTestMethod(node, source)) return;
      const body = node.childForFieldName("body");
      if (!body) return;
      const methodName = nodeText(node.childForFieldName("name"), source);
      const { nonPinCalls, stringRefCount, numericDayGe2 } = inspectTestBody(body, source);
      const bodyTxt = nodeText(body, source);
      const classMultidayEvidence =
        fileConsts.some((decl) => decl.includes("2") || decl.includes("DawnDay")) ||
        methodName.includes("Day") ||
        methodName.includes("Tick") ||
        methodName.includes("Epoch") ||
        methodName.includes("Night") ||
        stringRefCount > 0 ||
        numericDayGe2;
      entries.push({ relPath, methodName, nonPinCalls, bodyTxt, classMultidayEvidence });
    });
  }
  return entries;
}

function methodCoversMember(entry, member) {
  const tokens = member.matchTokens;
  if (member.kind === "clocked_machine") {
    const tickCalls = entry.nonPinCalls.filter((c) => c.includes(".Tick(") || c.includes("Tick("));
    const referencesMachine =
      entry.nonPinCalls.some((c) => tokens.some((t) => c.includes(t))) || entry.bodyTxt.includes(member.name);
    return (tickCalls.length >= 2 || (tickCalls.length >= 1 && entry.classMultidayEvidence)) && referencesMachine;
  }
  const matchingCalls = entry.nonPinCalls.filter((c) =>
    tokens.some((t) => c.includes(`${t}(`) || c.includes(`"${t}"`) || c.includes(`nameof(${t})`)),
  );
  const reflectionCall = entry.nonPinCalls.some(
    (c) =>
      (c.includes("Call(") || c.includes("Observe(") || c.includes("Settle(")) &&
      tokens.some((t) => entry.bodyTxt.includes(t)),
  );
  if (matchingCalls.length === 0 && !reflectionCall) return false;
  return matchingCalls.length >= 2 || entry.classMultidayEvidence;
}

export async function checkMultidayTransitionCases({
  root = REPOSITORY_ROOT,
  baselinePath,
  updateBaseline = false,
} = {}) {
  const runtimeFiles = collectCsharpFiles(root, { includeTests: false });
  if (runtimeFiles.length === 0) {
    return {
      status: "blocked",
      reason: "population_empty",
      examined: 0,
      covered: 0,
      baselineCount: 0,
      findings: [],
    };
  }
  const testFiles = collectCsharpFiles(root, { includeTests: true });
  const parser = await createCsharpParser();
  const parsedRuntime = runtimeFiles.map((relPath) => {
    const source = readFileSync(join(root, relPath), "utf8");
    return { relPath, source, tree: parser.parse(source) };
  });
  const parsedTests = testFiles.map((relPath) => {
    const source = readFileSync(join(root, relPath), "utf8");
    return { relPath, source, tree: parser.parse(source) };
  });

  const population = collectRuntimeDayPopulation(parsedRuntime);
  if (population.length === 0) {
    return {
      status: "blocked",
      reason: "population_empty",
      examined: 0,
      covered: 0,
      baselineCount: 0,
      findings: [],
    };
  }

  const testEntries = collectTestMethodEntries(parsedTests);
  const observed = [];
  let covered = 0;

  for (const member of population) {
    const matchingTests = testEntries.filter((entry) => methodCoversMember(entry, member));
    if (matchingTests.length > 0) {
      covered += 1;
    } else {
      observed.push({
        rule: member.kind === "clocked_machine" ? "multiday_clocked_untested" : "multiday_handler_untested",
        key: member.key,
        detail: `${member.relPath}: ${member.kind} '${member.name}' has no behavioral multi-day/multi-cycle xUnit test in integrations/stardew/tests/`,
      });
    }
  }

  const effectiveBaselinePath = baselinePath ?? DEFAULT_BASELINE;
  if (updateBaseline) {
    mkdirSync(dirname(effectiveBaselinePath), { recursive: true });
    writeFileSync(
      effectiveBaselinePath,
      `${JSON.stringify({ recorded: observed.map((f) => f.key).sort() }, null, 2)}\n`,
    );
  }
  const baseline = new Set(
    existsSync(effectiveBaselinePath) ? (JSON.parse(readFileSync(effectiveBaselinePath, "utf8")).recorded ?? []) : [],
  );

  const findings = observed.filter((f) => !baseline.has(f.key));
  const observedKeys = new Set(observed.map((f) => f.key));
  for (const recorded of baseline) {
    if (!observedKeys.has(recorded)) {
      findings.push({
        rule: "stale_multiday_transition_baseline",
        key: `${recorded}::stale`,
        detail: `${recorded} now has behavioral multi-day test coverage or no longer exists; update tools/multiday-transition-cases-baseline.json`,
      });
    }
  }

  return {
    status: findings.length === 0 ? "passed" : "failed",
    examined: population.length,
    covered,
    baselineCount: baseline.size,
    findings,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf("--root");
  const root = rootIdx >= 0 && args[rootIdx + 1] ? resolve(args[rootIdx + 1]) : REPOSITORY_ROOT;
  const report = await checkMultidayTransitionCases({
    root,
    updateBaseline: args.includes("--update"),
  });
  if (report.status === "blocked") {
    console.log(JSON.stringify({ gate: "multiday_transition_cases/v1", ...report }));
    process.exit(2);
  }
  console.log(
    `multiday_transition_cases population=${report.examined} covered=${report.covered} baseline=${report.baselineCount} findings=${report.findings.length}`,
  );
  for (const f of report.findings) console.error(f.detail);
  if (args.includes("--json") || report.findings.length > 0) {
    console.log(JSON.stringify({ gate: "multiday_transition_cases/v1", ...report }));
  }
  process.exit(report.findings.length === 0 ? 0 : 1);
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) await main();
