// red-proof: inject  pre-fix 2-arg `placedTargetTiles(value, ROW_STATE_FIELDS[family])` in `selectObservedRows` and unlabelled `ROW_FAMILY_SUFFIXES` entry -> asserts `selection_drops_family_row_renderer` and `unknown_row_renderer_family` (gates/product/check-observation-selection-parity.test.mjs)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateObservationSelectionParity, VOCABULARY_REL_PATH } from "./check-observation-selection-parity.mjs";

const GATE_PATH = resolve(fileURLToPath(new URL("./check-observation-selection-parity.mjs", import.meta.url)));

function withSyntheticVocab(source, fn) {
  const root = mkdtempSync(join(tmpdir(), "obs-selection-parity-"));
  try {
    const full = join(root, VOCABULARY_REL_PATH);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, source, "utf8");
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const HEALTHY_SOURCE = `
const TARGET_FAMILY_LABELS = { machineTargets: "机器", farmBuildingTargets: "农场建筑" };
const ROW_KIND_WORDS = { farmBuildingTargets: { slot: "空地" } };
const ROW_FAMILY_SUFFIXES = { machineTargets: () => "可收" };
const ROW_STATE_FIELDS = {};
function placedTargetTiles(rows: any[], state?: any, kindWords?: any, family?: string) { return rows; }
function nearbyTargetFamilies(standing: any[], family: string) {
  return placedTargetTiles(standing, ROW_STATE_FIELDS[family], ROW_KIND_WORDS[family], family);
}
function selectObservedRows(value: any[], family: string) {
  return placedTargetTiles(value, ROW_STATE_FIELDS[family], ROW_KIND_WORDS[family], family);
}
`;

test("passes when all row-rendering placedTargetTiles calls pass ROW_KIND_WORDS and family", () => {
  withSyntheticVocab(HEALTHY_SOURCE, (root) => {
    const report = evaluateObservationSelectionParity({ root });
    assert.equal(report.blocked, null);
    assert.equal(report.rowRenderers, 2);
    assert.deepEqual(report.findings, []);
  });
});

test("catches pre-fix 2-arg placedTargetTiles call in selectObservedRows as selection_drops_family_row_renderer", () => {
  const broken = HEALTHY_SOURCE.replace(
    "return placedTargetTiles(value, ROW_STATE_FIELDS[family], ROW_KIND_WORDS[family], family);",
    "return placedTargetTiles(value, ROW_STATE_FIELDS[family]);",
  );
  withSyntheticVocab(broken, (root) => {
    const report = evaluateObservationSelectionParity({ root });
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].code, "selection_drops_family_row_renderer");
    assert.equal(report.findings[0].fn, "selectObservedRows");
  });
});

test("allows coordinate-only extent loop to use 2 arguments", () => {
  const withExtent =
    HEALTHY_SOURCE +
    `
    function selectionExtent(value: any[], family: string) {
      let extent: any = undefined;
      for (const tile of placedTargetTiles(value, ROW_STATE_FIELDS[family])) {
        extent = { x: tile.x, y: tile.y };
      }
      return extent;
    }
  `;
  withSyntheticVocab(withExtent, (root) => {
    const report = evaluateObservationSelectionParity({ root });
    assert.deepEqual(report.findings, []);
    assert.equal(report.examinedCalls, 3);
    assert.equal(report.rowRenderers, 2);
  });
});

test("catches ROW_FAMILY_SUFFIXES family absent from TARGET_FAMILY_LABELS as unknown_row_renderer_family", () => {
  const missingLabel = HEALTHY_SOURCE.replace(
    `const TARGET_FAMILY_LABELS = { machineTargets: "机器", farmBuildingTargets: "农场建筑" };`,
    `const TARGET_FAMILY_LABELS = { farmBuildingTargets: "农场建筑" };`,
  );
  withSyntheticVocab(missingLabel, (root) => {
    const report = evaluateObservationSelectionParity({ root });
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].code, "unknown_row_renderer_family");
    assert.equal(report.findings[0].family, "machineTargets");
  });
});

test("exits 2 blocked when target source file is missing", () => {
  const root = mkdtempSync(join(tmpdir(), "obs-selection-parity-missing-"));
  try {
    const res = spawnSync(process.execPath, [GATE_PATH, "--root", root], { encoding: "utf8" });
    assert.equal(res.status, 2);
    assert.match(res.stdout, /observation_selection_parity_blocked/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
