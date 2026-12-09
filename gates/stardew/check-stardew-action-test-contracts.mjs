#!/usr/bin/env node
/**
 * ACTION RUNNER & SMOKE TEST CONTRACT GATE
 *
 * Catches systemic runner and smoke-test drift classes statically before live runs spend 40+ seconds launching SMAPI
 * only to discover a broken mock, missing wire field, or unbound variable:
 *
 *   1. `runner_wire_args_missing`: A runner dispatching `executeFresh`, `execute`, or `dispatch` with a literal args
 *      object omits a required non-`resolvedAtExecution` argument declared in `action-surface.v1.json` (the class that
 *      broke `till_soil` and `water_crop` on `charge`, and currently breaks `chest_store` recovery runners on `chestId`
 *      and `expectedQualifiedItemId`).
 *   2. `action_file_undeclared_identifier`: Any `run-stardew-native-local-*.mjs` (runner, probe, or smoke test) references
 *      an undeclared identifier under Biome `correctness/noUndeclaredVariables` (the `travelToFarm` `ReferenceError` class).
 *   3. `smoke_test_unwired_in_package_scripts`: An indexed `run-stardew-native-local-*-smoke.test.mjs` suite is not named
 *      by any `package.json` script, leaving silent regressions unrun.
 *   4. `smoke_test_mock_missing_catalog_registrations`: A smoke test constructs a mock bridge client `{ state, execute|observe }`
 *      to drive a runner but omits `catalogRegistrations` / `publishedActionRegistrations` / `catalogRegistrationsFor`
 *      (without testing `native_catalog_registrations_missing`), guaranteeing `native_catalog_registrations_missing`.
 *
 * // source-invariant: runner dispatch call shapes, mock client literals, and package script wiring are properties of ASTs and generated contract manifests across JS/JSON boundaries with no single compiler covering both.
 * // source-expiry: when smoke runners validate arguments statically via TypeScript against generated action schemas and all smoke tests share one typed mock builder wired into a single directory-derived runner.
 *
 * red-proof: inject  (a) a runner calling `executeFresh` on `till_soil` without `charge` -> `runner_wire_args_missing`;
 *   (b) a runner calling undeclared `travelToFarm()` -> `action_file_undeclared_identifier`; (c) an unwired
 *   `*-smoke.test.mjs` absent from `package.json` -> `smoke_test_unwired_in_package_scripts`; (d) a mock client
 *   omitting `catalogRegistrations` -> `smoke_test_mock_missing_catalog_registrations`
 *   (gates/stardew/check-stardew-action-test-contracts.test.mjs).
 */
export const gateDeclaration = {
  id: "check-stardew-action-test-contracts",
  domain: "stardew",
  tier: "l0",
  kind: "contract",
};

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { loadHostTypeScript, runStructuredGateCli } from "../../tools/lib/gate-preamble.mjs";
import { untrackedSources } from "../../tools/lib/indexed-sources.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const SURFACE_REL = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";
const RUNNER_PATTERN = /^run-stardew-native-local-.*-smoke\.mjs$/u;
const SMOKE_TEST_PATTERN = /^run-stardew-native-local-.*-smoke\.test\.mjs$/u;
const ANY_ACTION_LOCAL_PATTERN = /^run-stardew-native-local-.*\.mjs$/u;
const BIOME_RELATIVE = join("node_modules", "@biomejs", "biome", "bin", "biome");

function loadRequiredWireArgsByAction(surfacePath) {
  const parsed = JSON.parse(readFileSync(surfacePath, "utf8"));
  const actions = Array.isArray(parsed?.actions) ? parsed.actions : [];
  const map = new Map();
  for (const entry of actions) {
    if (entry?.kind !== "execution" || typeof entry.actionId !== "string") continue;
    const schema = entry.argumentSchema ?? {};
    const required = Object.entries(schema)
      .filter(([, spec]) => spec && typeof spec === "object" && spec.resolvedAtExecution !== true)
      .map(([name]) => name);
    map.set(entry.actionId, required);
  }
  return map;
}

function listTrackedFiles(root) {
  const toolsDir = join(root, "tools");
  if (!existsSync(toolsDir)) return { blocked: `missing_tools_dir:${toolsDir}` };
  const untracked = existsSync(join(root, ".git")) ? untrackedSources({ roots: ["tools"], root }) : new Set();
  const entries = readdirSync(toolsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => ANY_ACTION_LOCAL_PATTERN.test(name) && !untracked.has(`tools/${name}`))
    .sort();
  return {
    allLocalFiles: entries,
    runnerFiles: entries.filter((name) => RUNNER_PATTERN.test(name)),
    smokeTestFiles: entries.filter((name) => SMOKE_TEST_PATTERN.test(name)),
    skippedUntracked: [...untracked].filter((rel) => ANY_ACTION_LOCAL_PATTERN.test(rel.replace(/^tools\//u, ""))),
  };
}

function propertyNameText(ts, prop) {
  if (!prop?.name) return null;
  if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) || ts.isNumericLiteral(prop.name))
    return prop.name.text;
  return null;
}

function collectObjectLiteralKeys(ts, objectNode) {
  const keys = new Set();
  let hasSpread = false;
  for (const prop of objectNode.properties) {
    if (ts.isSpreadAssignment(prop)) {
      hasSpread = true;
      continue;
    }
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop)) {
      const name = propertyNameText(ts, prop);
      if (name !== null) keys.add(name);
    }
  }
  return { keys, hasSpread };
}

function checkRunnerWireArgs(ts, relPath, sourceText, requiredByAction, unparsed, findings) {
  const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (Array.isArray(sf.parseDiagnostics) && sf.parseDiagnostics.length > 0) {
    unparsed.push({ file: relPath, diagnostics: sf.parseDiagnostics.length });
    return;
  }
  function checkArgsObject(actionId, argsNode, viaFn) {
    if (!requiredByAction.has(actionId) || !ts.isObjectLiteralExpression(argsNode)) return;
    const { keys, hasSpread } = collectObjectLiteralKeys(ts, argsNode);
    if (hasSpread) return;
    const required = requiredByAction.get(actionId) ?? [];
    const missing = required.filter((key) => !keys.has(key));
    if (missing.length > 0) {
      findings.push({
        code: "runner_wire_args_missing",
        file: relPath,
        actionId,
        via: viaFn,
        missing,
        detail: `${relPath}: ${viaFn}("${actionId}", ...) omits required wire arg(s): ${missing.join(", ")}`,
      });
    }
  }
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const fnName = ts.isIdentifier(node.expression) ? node.expression.text : "";
      if (fnName === "executeFresh" && node.arguments.length >= 2 && ts.isObjectLiteralExpression(node.arguments[1])) {
        const optionProps = new Map();
        for (const prop of node.arguments[1].properties) {
          if (ts.isPropertyAssignment(prop)) {
            const name = propertyNameText(ts, prop);
            if (name !== null) optionProps.set(name, prop.initializer);
          }
        }
        const actionNode = optionProps.get("action");
        const argsNode = optionProps.get("args");
        if (actionNode && ts.isStringLiteral(actionNode) && argsNode)
          checkArgsObject(actionNode.text, argsNode, "executeFresh");
      } else if ((fnName === "execute" || fnName === "dispatch") && node.arguments.length >= 3) {
        for (let i = 0; i < node.arguments.length - 1; i += 1) {
          const maybeAction = node.arguments[i];
          const maybeArgs = node.arguments[i + 1];
          if (ts.isStringLiteral(maybeAction) && requiredByAction.has(maybeAction.text))
            checkArgsObject(maybeAction.text, maybeArgs, fnName);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
}

function checkSmokeTestMockRegistrations(ts, relPath, sourceText, unparsed, findings) {
  const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (Array.isArray(sf.parseDiagnostics) && sf.parseDiagnostics.length > 0) {
    unparsed.push({ file: relPath, diagnostics: sf.parseDiagnostics.length });
    return;
  }
  let importsSmokeRunner = false;
  let hasCatalogRegistrationMention = false;
  let testsMissingCatalogRegistrations = false;
  let hasClientLikeLiteral = false;

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (RUNNER_PATTERN.test(node.moduleSpecifier.text.replace(/^.*\//u, ""))) importsSmokeRunner = true;
    }
    if (ts.isIdentifier(node)) {
      if (
        node.text === "catalogRegistrations" ||
        node.text === "publishedActionRegistrations" ||
        node.text === "catalogRegistrationsFor"
      ) {
        hasCatalogRegistrationMention = true;
      }
    }
    if (ts.isStringLiteralLike(node) && node.text.includes("native_catalog_registrations_missing"))
      testsMissingCatalogRegistrations = true;
    if (ts.isObjectLiteralExpression(node)) {
      const { keys } = collectObjectLiteralKeys(ts, node);
      if (keys.has("state") && (keys.has("execute") || keys.has("observe"))) hasClientLikeLiteral = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  if (
    importsSmokeRunner &&
    hasClientLikeLiteral &&
    !hasCatalogRegistrationMention &&
    !testsMissingCatalogRegistrations
  ) {
    findings.push({
      code: "smoke_test_mock_missing_catalog_registrations",
      file: relPath,
      detail: `${relPath}: mock bridge client defines state + execute/observe without catalogRegistrations / publishedActionRegistrations`,
    });
  }
}

function runBiomeUndeclaredCheck(root, relFiles) {
  if (relFiles.length === 0) return { blocked: "no_files_for_undeclared_check" };
  const localBiome = join(root, BIOME_RELATIVE);
  const biomeBin = existsSync(localBiome) ? localBiome : join(REPO_ROOT, BIOME_RELATIVE);
  if (!existsSync(biomeBin)) return { blocked: `biome_binary_missing:${biomeBin}` };
  const res = spawnSync(
    process.execPath,
    [biomeBin, "lint", "--only=correctness/noUndeclaredVariables", "--reporter=json", ...relFiles],
    { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
  );
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  const firstBrace = combined.indexOf("{");
  const lastBrace = combined.lastIndexOf("}");
  if (firstBrace < 0 || lastBrace < firstBrace)
    return { blocked: `biome_output_unreadable:status=${String(res.status)}` };
  let parsed;
  try {
    parsed = JSON.parse(combined.slice(firstBrace, lastBrace + 1));
  } catch (error) {
    return { blocked: `biome_json_parse_failed:${error instanceof Error ? error.message : String(error)}` };
  }
  const diagnostics = Array.isArray(parsed?.diagnostics) ? parsed.diagnostics : null;
  if (diagnostics === null) return { blocked: "biome_diagnostics_missing" };
  const findings = [];
  for (const diag of diagnostics) {
    const file = String(diag?.location?.path?.file ?? "unknown").replaceAll("\\", "/");
    const desc = typeof diag?.description === "string" ? diag.description : "undeclared_variable";
    findings.push({
      code: "action_file_undeclared_identifier",
      file,
      detail: `${file}: ${desc}`,
    });
  }
  return { blocked: null, findings };
}

export function evaluateActionTestContracts({ root = REPO_ROOT } = {}) {
  const surfacePath = join(root, SURFACE_REL);
  const pkgPath = join(root, "package.json");
  if (!existsSync(surfacePath)) return { blocked: true, reason: `missing_action_surface:${surfacePath}`, findings: [] };
  if (!existsSync(pkgPath)) return { blocked: true, reason: `missing_package_json:${pkgPath}`, findings: [] };
  const requiredByAction = loadRequiredWireArgsByAction(surfacePath);
  if (requiredByAction.size === 0) return { blocked: true, reason: "empty_action_surface", findings: [] };

  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const scriptValues = Object.values(pkg?.scripts ?? {}).map((value) => String(value));
  const listed = listTrackedFiles(root);
  if (listed.blocked) return { blocked: true, reason: listed.blocked, findings: [] };
  if (listed.runnerFiles.length === 0) return { blocked: true, reason: "empty_runner_population", findings: [] };
  if (listed.smokeTestFiles.length === 0) return { blocked: true, reason: "empty_smoke_test_population", findings: [] };

  const ts = loadHostTypeScript(existsSync(join(root, "host", "package.json")) ? root : REPO_ROOT);
  const findings = [];
  const unparsed = [];

  for (const name of listed.runnerFiles) {
    const relPath = `tools/${name}`;
    const text = readFileSync(join(root, relPath), "utf8");
    checkRunnerWireArgs(ts, relPath, text, requiredByAction, unparsed, findings);
  }

  for (const name of listed.smokeTestFiles) {
    const relPath = `tools/${name}`;
    const text = readFileSync(join(root, relPath), "utf8");
    if (!scriptValues.some((cmd) => cmd.includes(relPath))) {
      findings.push({
        code: "smoke_test_unwired_in_package_scripts",
        file: relPath,
        detail: `${relPath}: not referenced by any script in package.json`,
      });
    }
    checkSmokeTestMockRegistrations(ts, relPath, text, unparsed, findings);
  }

  if (unparsed.length > 0) {
    return {
      blocked: true,
      reason: `unparsed_ast_files:${unparsed.map((item) => item.file).join(",")}`,
      unparsed,
      findings,
    };
  }

  const biomeResult = runBiomeUndeclaredCheck(
    root,
    listed.allLocalFiles.map((name) => `tools/${name}`),
  );
  if (biomeResult.blocked) return { blocked: true, reason: biomeResult.blocked, findings };
  findings.push(...biomeResult.findings);

  return {
    blocked: false,
    examined: listed.allLocalFiles.length,
    runnersExamined: listed.runnerFiles.length,
    smokeTestsExamined: listed.smokeTestFiles.length,
    executionActionsDeclared: requiredByAction.size,
    skippedUntracked: listed.skippedUntracked,
    findings,
  };
}

runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: REPO_ROOT,
  evaluate: evaluateActionTestContracts,
  blockedText: (report) => `action-test-contracts blocked: ${report.reason}`,
  summaryText: (report) =>
    `examined ${report.examined} files (runners ${report.runnersExamined}, smoke tests ${report.smokeTestsExamined}, declared actions ${report.executionActionsDeclared}) · findings ${report.findings.length}`,
  formatFinding: (finding) => `${finding.code} :: ${finding.detail}`,
});
