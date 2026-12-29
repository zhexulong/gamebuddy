/**
 * Worker Migration Red Suite — Multi-Game Decoupling, Directory Taxonomy & Dependency-Cruiser Boundaries
 *
 * Plan: design/tasks/active/stardew-tool-friction-and-eval-methodology-plan.md
 *
 * Standard obeyed by every case below:
 *   1. Population derived from git index / filesystem (never hand-written lists), printing `examined N`.
 *   2. Real execution against real sources, real child processes, and real dependency-cruiser configs.
 *   3. Every migration assertion (Cases 2-7) is genuinely RED on current HEAD and turns GREEN only through
 *      structural migration (never via expanding allow-lists, skipping tests, or adding suppressions).
 *   4. Case 1 serves as the green regression guard confirming tools/lib telemetry stays game-agnostic.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { summarizeHostToolFrictionFromEntries } from "../lib/host-tool-friction.mjs";
import { repositoryRoot } from "../lib/repository-root.mjs";

const REPO = repositoryRoot(import.meta.url);

function gitTrackedFiles(prefix) {
  const stdout = execFileSync("git", ["ls-files", "-z", "--", prefix], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 1 << 24,
  });
  return stdout
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.replace(/\\/gu, "/"));
}

function readRepoFile(relPath) {
  return readFileSync(join(REPO, relPath), "utf8");
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
}

// ---------------------------------------------------------------------------
// Case 1 (Regression Guard): tools/lib telemetry stays game-agnostic
// ---------------------------------------------------------------------------

test("Case 1 [Guard]: host-tool-friction telemetry works for a second game and avoids hardcoded stardew literals", () => {
  const entries = [
    {
      type: "message",
      message: {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c1",
            name: "customgame_search_interactions",
            arguments: { query: "torch" },
          },
          {
            type: "toolCall",
            id: "c2",
            name: "customgame_plan_work",
            arguments: { intent: "craft torch", script: "craft('torch')" },
          },
        ],
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "customgame_search_interactions",
        details: { actions: [] },
        content: [{ type: "text", text: JSON.stringify({ actions: [] }) }],
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "c2",
        toolName: "customgame_plan_work",
        details: {
          planStatus: "refused",
          accepted: false,
          reasonCode: "plan_script_empty_no_builder_call",
        },
        content: [{ type: "text", text: "{}" }],
      },
    },
  ];

  const measured = summarizeHostToolFrictionFromEntries(entries, {
    planToolNames: ["customgame_plan_work"],
    discoveryToolNames: ["customgame_search_interactions"],
  });

  assert.equal(measured.planWork.calls, 1, "expected second-game plan tool call to be counted");
  assert.equal(measured.planWork.refused, 1, "expected second-game plan refusal to be counted");
  assert.equal(measured.discovery.calls, 1, "expected second-game discovery tool call to be counted");
  assert.equal(measured.discovery.zeroMatchCount, 1, "expected second-game zero-match search to be counted");

  const telemetryFiles = ["tools/lib/host-tool-friction.mjs", "tools/lib/system-findings.mjs"];
  const violations = [];
  for (const file of telemetryFiles) {
    const code = stripComments(readRepoFile(file));
    const matches = [...code.matchAll(/\bstardew_[a-z0-9_]+\b/gu)].map((m) => m[0]);
    if (matches.length > 0) violations.push(`${file}: ${[...new Set(matches)].join(", ")}`);
  }
  assert.deepEqual(
    violations,
    [],
    `examined ${telemetryFiles.length} generic tools/lib telemetry files; found hardcoded stardew tool literals`,
  );
});

// ---------------------------------------------------------------------------
// Case 2 [RED on HEAD - Wave 1]: compare-live-run-findings must diff hostFriction
// ---------------------------------------------------------------------------

test("Case 2 [RED - Wave 1]: compare-live-run-findings flags hostFriction regressions even when actionTrace is identical", () => {
  const dir = mkdtempSync(join(tmpdir(), "compare-friction-red-"));
  try {
    const cleanTrace = [{ actionId: "cut_weeds", state: "succeeded", reasonCode: "weeds_cut" }];
    const baseFile = join(dir, "baseline.result.json");
    const afterFile = join(dir, "after.result.json");
    mkdirSync(dir, { recursive: true });

    const makeResult = (hostFriction) =>
      JSON.stringify({
        state: "passed",
        actionTrace: cleanTrace,
        systemFindings: { rejectedCount: 0, findings: [], reasonSummaries: {} },
        toolTiming: { observed: true, hostFriction },
      });

    writeFileSync(
      baseFile,
      makeResult({
        state: "measured",
        planWork: {
          calls: 5,
          accepted: 5,
          partialWithDrops: 0,
          refused: 0,
          droppedSteps: 0,
          refusalReasonCounts: {},
          droppedReasonCounts: {},
        },
        discovery: { calls: 1, zeroMatchCount: 0, zeroMatchQueries: [] },
        toolRefusals: { count: 0, reasonCounts: {} },
        repeatedCalls: { count: 0, items: [] },
      }),
    );
    writeFileSync(
      afterFile,
      makeResult({
        state: "measured",
        planWork: {
          calls: 8,
          accepted: 3,
          partialWithDrops: 1,
          refused: 5,
          droppedSteps: 11,
          refusalReasonCounts: { "active_plan_in_flight:plan_1:pass_stopActive_true_to_replace": 5 },
          droppedReasonCounts: { "plan_script_unknown_argument:water_crop.slot": 11 },
        },
        discovery: {
          calls: 2,
          zeroMatchCount: 2,
          zeroMatchQueries: [{ tool: "stardew_search_interactions", query: "twig" }],
        },
        toolRefusals: { count: 1, reasonCounts: { "observation_selection_unknown_kind:toolSlots": 1 } },
        repeatedCalls: { count: 1, items: [] },
      }),
    );

    const run = spawnSync("node", [join(REPO, "tools/compare-live-run-findings.mjs"), baseFile, afterFile], {
      cwd: REPO,
      encoding: "utf8",
    });
    assert.equal(
      run.status,
      1,
      `expected compare-live-run-findings.mjs to exit 1 on severe hostFriction regression (got status=${run.status})`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Case 3 [RED on HEAD - Wave 1/2]: Domain docs & eval/live-run directory taxonomy
// ---------------------------------------------------------------------------

test("Case 3 [RED - Wave 1/2]: domain AGENTS.md carry rules directly and eval/live-run are separated cleanly", () => {
  const issues = [];

  const hostAgentsPath = join(REPO, "host/AGENTS.md");
  if (existsSync(hostAgentsPath)) {
    const text = readFileSync(hostAgentsPath, "utf8");
    if (!/tools\/eval\/stardew/u.test(text)) issues.push("host/AGENTS.md missing tools/eval/stardew guidance");
    if (!/build:test/u.test(text)) issues.push("host/AGENTS.md missing build:test refresh rule");
  } else {
    issues.push("missing_doc:host/AGENTS.md (must live beside host/, not only in skills)");
  }

  const liveAgents = readRepoFile("tools/live-run/AGENTS.md");
  if (!/tools\/eval\/stardew/u.test(liveAgents)) {
    issues.push("tools/live-run/AGENTS.md missing 4-tier ladder referencing tools/eval/stardew");
  }

  const iterLoop = readRepoFile("tools/live-run/ITERATION-LOOP.md");
  if (!/hostToolFriction/u.test(iterLoop)) {
    issues.push("tools/live-run/ITERATION-LOOP.md VERDICT checklist missing hostToolFriction");
  }

  const trackedTools = gitTrackedFiles("tools");
  assert.ok(trackedTools.length > 0, "blocked: zero tracked files under tools/");

  for (const p of trackedTools) {
    if (p === "tools/probe-stardew-host-tool-friction.mjs" || p.startsWith("tools/lib/host-tool-blind-eval")) {
      issues.push(`misplaced_blind_eval:${p} -> migrate into tools/eval/stardew/`);
    }
  }
  if (!trackedTools.some((p) => p.startsWith("tools/eval/stardew/"))) {
    issues.push("missing_directory_population:tools/eval/stardew/ has no tracked eval files yet");
  }
  const legacyGameCount = trackedTools.filter((p) => p.startsWith("tools/live-run/game/")).length;
  if (legacyGameCount > 0) {
    issues.push(
      `legacy_live_run_dir:tools/live-run/game/ (${legacyGameCount} files) -> converge into tools/live-run/stardew/`,
    );
  }

  const hostEvalLeaks = gitTrackedFiles("host").filter((p) => /blind-eval|tool-friction/u.test(p));
  for (const p of hostEvalLeaks) issues.push(`host_must_not_hold_game_eval:${p}`);
  const modEvalLeaks = gitTrackedFiles("integrations/stardew").filter(
    (p) => /\.(?:[cm]?[jt]s|cs)$/u.test(p) && /blind-eval|tool-friction/u.test(p),
  );
  for (const p of modEvalLeaks) issues.push(`mod_must_stay_separated:${p}`);

  assert.deepEqual(
    issues,
    [],
    `examined ${trackedTools.length} tracked tools/ files + domain docs; found ${issues.length} taxonomy/doc issues:\n${issues.join("\n")}`,
  );
});

// ---------------------------------------------------------------------------
// Case 4 [RED on HEAD - Wave 2]: dependency-cruiser covers tools/{eval,live-run,lib}, action-dev & packages
// ---------------------------------------------------------------------------

test("Case 4 [RED - Wave 2]: tools, action-development, and packages enforce dependency-cruiser isolation", () => {
  const issues = [];
  const toolsCruiser = readRepoFile(".dependency-cruiser.tools.cjs");
  if (!/tools\/eval\//u.test(toolsCruiser)) {
    issues.push("missing_rule:.dependency-cruiser.tools.cjs lacks tools/eval/ -/-> tools/live-run/ separation");
  }
  if (!/tools\/lib\//u.test(toolsCruiser)) {
    issues.push("missing_rule:.dependency-cruiser.tools.cjs lacks tools/lib/ -/-> tools/{eval,live-run}/ separation");
  }

  const rootFiles = gitTrackedFiles(".");
  const hasPackagesCruiser = rootFiles.some((p) =>
    /^\.dependency-cruiser\.(?:packages|action-development).*\.cjs$/u.test(p),
  );
  if (!hasPackagesCruiser) {
    issues.push(
      "missing_config:.dependency-cruiser.{packages|action-development}*.cjs covering packages/* & action-development/",
    );
  }

  const actionDevFiles = gitTrackedFiles("integrations/stardew/action-development/src").filter((p) =>
    /\.(?:[cm]?[jt]s)$/u.test(p),
  );
  assert.ok(actionDevFiles.length > 0, "blocked: zero action-development/src files found");

  for (const file of actionDevFiles) {
    const content = stripComments(readRepoFile(file));
    for (const match of content.matchAll(
      /(?:from|import\s*\(|resolve\([^)]*)\s*["']([^"']*(?:tools|host|dialogue-web)\/[^"']+)["']/gu,
    )) {
      issues.push(`reverse_edge:${file} -> ${match[1]}`);
    }
  }

  assert.deepEqual(
    issues,
    [],
    `examined ${actionDevFiles.length} action-development/src files & cruiser configs; found ${issues.length} violations:\n${issues.join("\n")}`,
  );
});

// ---------------------------------------------------------------------------
// Case 5 [RED on HEAD - Wave 3]: host/ Generic Kernel vs host/src/games/<game>/ isolation
// ---------------------------------------------------------------------------

/** The four production roots the physical seam is judged from: the Host, both Stardew entries and the composition root. */
const HOST_PRODUCTION_ROOTS = Object.freeze([
  "host/src/main.ts",
  "host/src/extensions/stardew/stardew-attachment.ts",
  "host/src/extensions/stardew/farmhand-companion-preview.ts",
  "host/src/composition/desktop-host-composition.ts",
]);

/** The two gates that judge the same seam from source text, because the graph above cannot see type-only edges. */
const SEAM_GATES = Object.freeze([
  "gates/product/check-host-game-physical-seam.mjs",
  "gates/arch/check-host-source-directories.mjs",
]);

const DEPCRUISE_BIN = "node_modules/dependency-cruiser/bin/dependency-cruise.mjs";
const HOST_PRODUCTION_CONFIG = ".dependency-cruiser.host-production.cjs";

/**
 * What `depcruise` answers for the four production roots, read from its JSON report rather than from its exit code.
 *
 * The exit code is the violation COUNT (20 errors exit 20), so a run that could not start and a run that found twenty
 * edges are one reading apart; the report is the reading. A run that parsed nothing, cruised no module or carried no
 * violations list is `blocked` - a zero that agrees with itself is the shape this case kept passing on.
 */
function runHostProductionCruise() {
  const run = spawnSync(
    process.execPath,
    [DEPCRUISE_BIN, "--config", HOST_PRODUCTION_CONFIG, "--output-type", "json", ...HOST_PRODUCTION_ROOTS],
    { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.error) return { ok: false, reason: `spawn_error:${run.error.message}` };
  const stdout = String(run.stdout ?? "").trim();
  if (stdout === "") return { ok: false, reason: `depcruise_empty_output:exit_${run.status ?? "null"}` };
  let report;
  try {
    report = JSON.parse(stdout);
  } catch (error) {
    return { ok: false, reason: `depcruise_invalid_json:${error.message}` };
  }
  const modules = Array.isArray(report?.modules) ? report.modules.length : 0;
  if (modules === 0) return { ok: false, reason: "zero_modules_examined" };
  const rawViolations = Array.isArray(report?.summary?.violations) ? report.summary.violations : null;
  if (rawViolations === null) return { ok: false, reason: "missing_summary_violations" };
  const slash = (value) => String(value ?? "").replace(/\\/gu, "/");
  const violations = rawViolations
    .map((violation) => `${violation?.rule?.name ?? "unknown"}: ${slash(violation?.from)} -> ${slash(violation?.to)}`)
    .sort();
  return { ok: true, reason: null, modules, violations };
}

/**
 * The findings a seam gate's own report names, so a red seam names what drifted instead of dumping its report.
 *
 * Both gates print one JSON report after their reading, and the two say "the rules it broke" under different keys - the
 * seam gate's `violations` carry a `kind`, the directory gate's `findings` carry a `code` - so one reader names either.
 * A report this cannot read is passed through as the gate printed it rather than summarised into "failed".
 */
function namedFindings(stdout) {
  const text = String(stdout ?? "");
  const start = text.indexOf("{");
  if (start >= 0) {
    try {
      const report = JSON.parse(text.slice(start));
      const findings = [report?.findings, report?.violations].find((list) => Array.isArray(list) && list.length > 0);
      if (findings !== undefined)
        return findings.map((finding) => finding?.kind ?? finding?.code ?? "unnamed_finding").join(", ");
      return `verdict ${report?.verdict ?? report?.status ?? "unknown"} with no finding named`;
    } catch {
      // Not a parseable report: the collapsed text below is the reading then.
    }
  }
  return text.replace(/\s+/gu, " ").trim().slice(0, 300) || "printed nothing";
}

test("Case 5 [RED - Wave 3]: host generic kernel is isolated from Stardew modules, stardew_* literals, and cross-game edges", () => {
  const issues = [];
  const hostCruiser = readRepoFile(".dependency-cruiser.host-production.cjs");
  if (!/games-must-not-import-other-games|cross-game/iu.test(hostCruiser)) {
    issues.push("missing_rule:.dependency-cruiser.host-production.cjs lacks games/<A> -/-> games/<B> cross-game rule");
  }
  if (!/generic-non-composition-must-not-import-games|pathNot:.*(?:games|composition)/iu.test(hostCruiser)) {
    issues.push(
      "missing_rule:.dependency-cruiser.host-production.cjs only guards bootstrap|containment, leaving other host/src generic dirs able to import games/*",
    );
  }

  // A RULESET THAT IS ONLY READ IS A RULESET NOBODY RUNS. Everything above judges the config as PROSE, and the tree it
  // describes was already broken when this case passed: measured 2026-12-13, the four production roots answered 20
  // dependency errors (16 `generic-non-composition-must-not-import-games`, 2 `games-must-not-import-unapproved-generic-
  // layers`, 2 `no-host-production-circular-dependencies`) with this text unchanged and green. So the same ruleset is RUN
  // over those roots here, and every edge it reports is named.
  const cruise = runHostProductionCruise();
  if (cruise.ok) {
    for (const violation of cruise.violations) issues.push(`host_production_cruise_violation:${violation}`);
  } else {
    issues.push(`host_production_cruise_blocked:${cruise.reason}`);
  }

  // The graph above is blind to type-only edges by construction (`.dependency-cruiser.host-production.cjs` states it),
  // so the two source-reading gates that own that half are RUN rather than assumed: a seam gate that is red is the
  // reading this case needs, and its own verdict is one `spawnSync` away.
  for (const gate of SEAM_GATES) {
    const run = spawnSync(process.execPath, [join(REPO, gate)], {
      cwd: REPO,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (run.status === 0) continue;
    issues.push(
      `seam_gate_failed:${gate}:exit_${run.status ?? "null"}:${namedFindings(`${run.stdout ?? ""}\n${run.stderr ?? ""}`)}`,
    );
  }

  const trackedHostSrc = gitTrackedFiles("host/src").filter(
    (p) =>
      p.endsWith(".ts") &&
      !p.endsWith(".test.ts") &&
      !p.endsWith(".test-support.ts") &&
      !p.includes("/test-fixtures/") &&
      !p.includes("/test-support/") &&
      !p.endsWith(".generated.ts"),
  );
  assert.ok(trackedHostSrc.length > 0, "blocked: zero production files found under host/src/");

  const outsideGamesTree = trackedHostSrc.filter((p) => {
    if (
      p.startsWith("host/src/extensions/stardew/") ||
      p.startsWith("host/src/extensions/stardew/") ||
      p.startsWith("host/src/game-adapter-contract/") ||
      p.startsWith("host/src/windows-bootstrap-guardian/") ||
      p === "host/src/bootstrap/roots/stardew-private-mod-profile-staging.ts"
    ) {
      return false;
    }
    const base = p.split("/").at(-1) ?? "";
    return (
      base.startsWith("stardew-") ||
      base.startsWith("farmhand-") ||
      base.startsWith("body-program-") ||
      base === "game-tools.ts" ||
      base === "local-stardew-bridge.ts" ||
      base === "action-registry.ts" ||
      base === "protocol.ts" ||
      base.startsWith("protocol-") ||
      base.startsWith("snapshot-projection")
    );
  });
  for (const file of outsideGamesTree) {
    issues.push(`stardew_module_outside_games_tree:${file}`);
  }

  const genericRuntimeFiles = ["host/src/companion-loop.ts", "host/src/event-pump.ts", "host/src/fact-brief.ts"];
  for (const file of genericRuntimeFiles) {
    if (!existsSync(join(REPO, file))) continue;
    const code = stripComments(readRepoFile(file));
    const hits = [...new Set([...code.matchAll(/\bstardew_[a-z0-9_]+\b/gu)].map((m) => m[0]))];
    if (hits.length > 0) issues.push(`generic_kernel_stardew_literal:${file}:${hits.join(",")}`);
  }

  assert.deepEqual(
    issues,
    [],
    `examined ${trackedHostSrc.length} host/src production files · cruised ${cruise.ok ? cruise.modules : "0"} module(s) from ${HOST_PRODUCTION_ROOTS.length} production roots · ran ${SEAM_GATES.length} seam gates; found ${issues.length} coupling violations:\n${issues.join("\n")}`,
  );
});

// ---------------------------------------------------------------------------
// Case 6 [RED on HEAD - Wave 3]: External runners/evals must not scatter-import host/dist-test shards
// ---------------------------------------------------------------------------

test("Case 6 [RED - Wave 3]: external game runners and evals use narrow Host contract instead of host/dist-test shards", () => {
  const candidateFiles = gitTrackedFiles("tools").filter(
    (p) =>
      (p.startsWith("tools/live-run/") || p.startsWith("tools/eval/")) &&
      p.endsWith(".mjs") &&
      !p.endsWith(".test.mjs"),
  );
  assert.ok(candidateFiles.length > 0, "blocked: zero runner/eval scripts found");

  const distTestEdgeViolations = [];
  for (const file of candidateFiles) {
    const code = stripComments(readRepoFile(file));
    const distImports = [...code.matchAll(/from\s+["']([^"']*host\/dist-test\/[^"']+)["']/gu)].map((m) => m[1]);
    if (distImports.length > 0) {
      distTestEdgeViolations.push(`${file} (${distImports.length} imports: ${distImports.slice(0, 3).join(", ")}...)`);
    }
  }
  assert.deepEqual(
    distTestEdgeViolations,
    [],
    `examined ${candidateFiles.length} runner/eval scripts; replace host/dist-test internal imports with narrow published contract entries:\n${distTestEdgeViolations.join("\n")}`,
  );
});

// ---------------------------------------------------------------------------
// Case 7 [RED on HEAD - Wave 3]: dialogue-web cross-layer cruiser & no hardcoded stardew_* enums
// ---------------------------------------------------------------------------

test("Case 7 [RED - Wave 3]: dialogue-web enforces cross-layer cruiser guard and avoids hardcoded stardew_* cause enums", () => {
  const issues = [];
  const dwCruiser = readRepoFile(".dependency-cruiser.dialogue-web.cjs");
  for (const forbiddenTarget of ["host/", "integrations/", "tools/"]) {
    if (!dwCruiser.includes(forbiddenTarget)) {
      issues.push(
        `missing_rule:.dependency-cruiser.dialogue-web.cjs lacks cross-repo forbid against ${forbiddenTarget}`,
      );
    }
  }

  const dwSources = gitTrackedFiles("dialogue-web/src").filter(
    (p) => (p.endsWith(".ts") || p.endsWith(".tsx")) && !p.endsWith(".test.ts") && !p.endsWith(".test.tsx"),
  );
  assert.ok(dwSources.length > 0, "blocked: zero dialogue-web/src production files found");

  for (const file of dwSources) {
    const code = stripComments(readRepoFile(file));
    const hits = [...new Set([...code.matchAll(/\bstardew_[a-z0-9_]+\b/gu)].map((m) => m[0]))];
    if (hits.length > 0)
      issues.push(`dialogue_web_hardcodes_stardew:${file}:${hits.length}_keys(${hits.slice(0, 4).join(",")})`);
  }

  assert.deepEqual(
    issues,
    [],
    `examined ${dwSources.length} dialogue-web/src production files; found ${issues.length} boundary violations:\n${issues.join("\n")}`,
  );
});
