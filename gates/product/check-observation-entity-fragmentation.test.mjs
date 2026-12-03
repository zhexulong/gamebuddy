// red-proof: real schema shows `entity_split_across_action_families:crop` (`cropTargets,harvestTargets,scytheCropTargets`), while consolidating `crop` resolves that group (`gates/product/check-observation-entity-fragmentation.test.mjs`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { evaluateEntityFragmentation, SCHEMA_REL } from "./check-observation-entity-fragmentation.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const GATE_PATH = resolve(fileURLToPath(new URL("./check-observation-entity-fragmentation.mjs", import.meta.url)));

function withSchemaProps(propNames, fn) {
  const root = mkdtempSync(join(tmpdir(), "obs-frag-"));
  try {
    const schemaPath = join(root, SCHEMA_REL);
    mkdirSync(join(schemaPath, ".."), { recursive: true });
    const properties = Object.fromEntries(propNames.map((n) => [n, { type: "array", items: { type: "object" } }]));
    writeFileSync(schemaPath, JSON.stringify({ $defs: { BridgeSnapshot: { type: "object", properties } } }), "utf8");
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("detects crop/hoe_dirt/tree action fragmentation on current schema", () => {
  const report = evaluateEntityFragmentation({ root: REPO_ROOT });
  assert.equal(report.blocked, null);
  const entities = new Set(report.findings.map((f) => f.entity));
  assert.ok(entities.has("crop"));
  const cropFinding = report.findings.find((f) => f.entity === "crop");
  assert.deepEqual(cropFinding?.families, ["cropTargets", "harvestTargets"]);
});

test("detects scytheCropTargets regression if crop is split three ways again", () => {
  withSchemaProps(["cropTargets", "harvestTargets", "scytheCropTargets"], (root) => {
    const report = evaluateEntityFragmentation({ root });
    assert.equal(report.blocked, null);
    const cropFinding = report.findings.find((f) => f.entity === "crop");
    assert.deepEqual(cropFinding?.families, ["cropTargets", "harvestTargets", "scytheCropTargets"]);
  });
});

test("passes cleanly once fragmented families consolidate into one family per entity", () => {
  withSchemaProps(
    ["cropTargets", "soilTiles", "treeChopSourceTargets", "crabPotTargets", "crabPotPlacementTargets"],
    (root) => {
      const report = evaluateEntityFragmentation({ root });
      assert.equal(report.blocked, null);
      assert.deepEqual(report.findings, []);
      assert.equal(report.placementSites, 1);
    },
  );
});

/**
 * A PLACEMENT SITE IS NOT THE OBJECT, and the declaration that says so must not outlive the family it names: a rename
 * that leaves `placementSites` naming the old family reddens instead of quietly grouping the site with the objects again.
 */
test("a declared placement site that is not in the schema reds by name", () => {
  withSchemaProps(["cropTargets", "soilTiles", "treeChopSourceTargets", "crabPotTargets"], (root) => {
    const report = evaluateEntityFragmentation({ root });
    assert.deepEqual(
      report.findings.map((finding) => `${finding.code}:${finding.families.join(",")}`),
      ["declared_placement_site_absent:crabPotPlacementTargets"],
    );
  });
});

test("exits 2 blocked when schema is absent", () => {
  const empty = mkdtempSync(join(tmpdir(), "obs-frag-empty-"));
  try {
    const res = spawnSync(process.execPath, [GATE_PATH, "--root", empty], { encoding: "utf8" });
    assert.equal(res.status, 2);
    assert.match(res.stdout, /observation_entity_fragmentation_blocked/u);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
