// red-proof: inject  an unbaselined gate-shaped script under gates/ and an on-demand prelive exemption ->
//   `unbaselined_unregistered_gate_script` naming that path and `prelive_no_scheduled_home` naming the retire
//   candidate, while the baselined script is listed with its live baseline source (audit-gates-consolidation.test.mjs)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { auditGatesConsolidation, renderMarkdown } from "./audit-gates-consolidation.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "audit-gates-consolidation.mjs");

function declaration(name) {
  return `export const gateDeclaration = { id: "${name}", domain: "product", tier: "l0", kind: "contract" };\n`;
}

async function withFixture(files, run) {
  const root = mkdtempSync(join(tmpdir(), "gate-consolidation-"));
  try {
    for (const [path, source] of Object.entries(files)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source);
    }
    return await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("real tree: every registered gate is classified from the live registry with owner and CI coverage", async () => {
  const report = await auditGatesConsolidation();
  assert.equal(report.status, "passed", JSON.stringify(report.findings));
  assert.ok(report.population > 0, `examined ${report.population}`);
  assert.equal(report.examined.registeredGates, report.examined.gateFiles);
  assert.equal(report.examined.undeclaredGates, 0);
  assert.equal(
    report.counts.disposition.keep +
      report.counts.disposition.merge_candidate +
      report.counts.disposition.retire_candidate,
    report.population,
  );
  assert.equal(
    report.counts.ciCoverage.workflow +
      report.counts.ciCoverage.gates_job +
      report.counts.ciCoverage.registered +
      report.counts.ciCoverage.uncovered,
    report.population,
  );
  for (const gate of report.gates) {
    assert.ok(["keep", "merge_candidate", "retire_candidate"].includes(gate.disposition), gate.path);
    assert.ok(gate.owner.length > 0, gate.path);
    assert.ok(gate.ciCoverage.length > 0, gate.path);
    if (gate.disposition !== "keep") assert.ok(gate.evidence.length > 0, gate.path);
  }
  assert.equal(report.unregistered.unbaselinedGateScripts.length, 0);
  assert.match(report.zeroes.unbaselinedUnregisteredScripts, /genuine_zero/u);
  assert.ok(renderMarkdown(report).includes("# Gate Consolidation & Retirement Audit"));
});

test("classifies keep, merge and retire candidates with owner and CI coverage from fixture data", async () => {
  const files = {
    "package.json": JSON.stringify({
      scripts: {
        "check:keep": "node gates/product/check-keep.mjs",
        "check:merged": "node gates/product/check-merged.mjs",
        "check:merged-alias": "node gates/product/check-merged.mjs",
      },
    }),
    ".github/workflows/ci.yml": "jobs:\n  gates:\n    steps:\n      - run: pnpm check:keep\n",
    "gates/product/check-keep.mjs": declaration("check-keep"),
    "gates/product/check-merged.mjs": declaration("check-merged"),
    "gates/product/check-retire.mjs": declaration("check-retire"),
  };
  await withFixture(files, async (root) => {
    const report = await auditGatesConsolidation({
      root,
      preludeRungs: [],
      exemptions: [
        {
          path: "gates/product/check-retire.mjs",
          reason: "on-demand: fixture retains this gate for a manual owner review",
          runsIn: "on-demand",
          expires: "when the owner schedules or retires this fixture gate",
        },
      ],
      unscannedGates: [],
    });
    assert.equal(report.status, "passed", JSON.stringify(report.findings));
    const byPath = new Map(report.gates.map((gate) => [gate.path, gate]));
    const keep = byPath.get("gates/product/check-keep.mjs");
    const merged = byPath.get("gates/product/check-merged.mjs");
    const retire = byPath.get("gates/product/check-retire.mjs");
    assert.equal(keep.disposition, "keep");
    assert.equal(keep.ciCoverage, "workflow");
    assert.equal(keep.owner, "Product + Experience Owner");
    assert.equal(merged.disposition, "merge_candidate");
    assert.equal(merged.ciCoverage, "gates_job");
    assert.ok(
      merged.evidence.some((line) => line.includes("multiple_package_scripts:check:merged,check:merged-alias")),
    );
    assert.equal(retire.disposition, "retire_candidate");
    assert.equal(retire.ciCoverage, "uncovered");
    assert.ok(retire.evidence.includes("prelive_no_scheduled_home:on-demand"));
    assert.deepEqual(report.counts.disposition, { keep: 1, merge_candidate: 1, retire_candidate: 1 });
  });
});

test("distinct modes of one gate script are kept, not merged as duplicate scripts", async () => {
  const files = {
    "package.json": JSON.stringify({
      scripts: {
        "check:modes-a": "node gates/product/check-modes.mjs --accept-machine-skip",
        "check:modes-b": "node gates/product/check-modes.mjs --scaling",
      },
    }),
    "gates/product/check-modes.mjs": declaration("check-modes"),
  };
  await withFixture(files, async (root) => {
    const report = await auditGatesConsolidation({
      root,
      preludeRungs: [],
      exemptions: [],
      unscannedGates: [],
      workflowText: "jobs:\n  gates:\n    steps:\n      - run: node gates/meta/check-ci-coverage.mjs --run\n",
    });
    assert.equal(report.status, "passed", JSON.stringify(report.findings));
    assert.equal(report.gates[0].disposition, "keep");
    assert.deepEqual(report.gates[0].packageScripts, ["check:modes-a", "check:modes-b"]);
    assert.deepEqual(report.counts.disposition, { keep: 1, merge_candidate: 0, retire_candidate: 0 });
  });
});

test("flags an unbaselined unregistered gate script but lists a baselined one with its live source", async () => {
  const stray = "gates/product/nested/check-stray.mjs";
  const recorded = "gates/product/nested/check-recorded.mjs";
  await withFixture(
    {
      "package.json": JSON.stringify({
        scripts: { "check:keep": "node gates/product/check-keep.mjs" },
      }),
      ".github/workflows/ci.yml": "jobs:\n  gates:\n    steps:\n      - run: pnpm check:keep\n",
      "gates/product/check-keep.mjs": declaration("check-keep"),
      "gates/product/check-keep.test.mjs": "export const falsifier = true;\n",
      "gates/product/helper.mjs": "export const helper = true;\n",
      [stray]: declaration("check-stray"),
      [recorded]: declaration("check-recorded"),
      "tools/source-reading-baseline.json": JSON.stringify({ gates: [recorded] }),
    },
    async (root) => {
      const report = await auditGatesConsolidation({ root, preludeRungs: [], exemptions: [], unscannedGates: [] });
      assert.equal(report.status, "failed");
      assert.deepEqual(report.unregistered.unbaselinedGateScripts, [stray]);
      assert.equal(report.examined.unregisteredFalsifiers, 1);
      assert.deepEqual(report.unregistered.supportModules, ["gates/product/helper.mjs"]);
      const entries = new Map(report.unregistered.gateScripts.map((entry) => [entry.path, entry]));
      assert.equal(entries.get(stray).unbaselined, true);
      assert.equal(entries.get(recorded).unbaselined, false);
      assert.deepEqual(entries.get(recorded).baselinedBy, ["tools/source-reading-baseline.json"]);
      assert.ok(
        report.findings.some(
          (finding) => finding.code === "unbaselined_unregistered_gate_script" && finding.path === stray,
        ),
        JSON.stringify(report.findings),
      );
    },
  );
});

test("an empty gate population is blocked, never a passed audit", async () => {
  await withFixture(
    {
      "package.json": JSON.stringify({ scripts: {} }),
      "gates/product/only.test.mjs": "export const falsifier = true;\n",
    },
    async (root) => {
      const report = await auditGatesConsolidation({ root, preludeRungs: [], exemptions: [], unscannedGates: [] });
      assert.equal(report.status, "blocked");
      assert.equal(report.population, 0);
      assert.equal(report.findings[0].code, "gate_population_empty");
      assert.match(renderMarkdown(report), /blocked:/u);
    },
  );
});

test("the CLI emits parseable JSON and exits nonzero for an unbaselined unregistered script", async () => {
  const stray = "gates/product/nested/check-stray.mjs";
  await withFixture(
    {
      "package.json": JSON.stringify({
        scripts: { "check:keep": "node gates/product/check-keep.mjs" },
      }),
      ".github/workflows/ci.yml": "jobs:\n  gates:\n    steps:\n      - run: pnpm check:keep\n",
      "gates/product/check-keep.mjs": declaration("check-keep"),
      [stray]: declaration("check-stray"),
    },
    (root) => {
      const result = spawnSync(process.execPath, [SCRIPT, "--root", root, "--json"], {
        encoding: "utf8",
        env: { ...process.env },
      });
      assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.status, "failed");
      assert.deepEqual(parsed.unregistered.unbaselinedGateScripts, [stray]);
    },
  );
});
