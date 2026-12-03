// red-proof: `841bc4a3`'s schema shows `entity_split_across_action_families:crop` (`cropTargets,harvestTargets,scytheCropTargets`), while consolidating `crop` resolves that group; today's schema names `hoe_dirt` and `tree` and no `crop`, and a returning second crop family reds by name (`gates/product/check-observation-entity-fragmentation.test.mjs`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import {
  ENTITY_ACTION_SPLIT_GROUPS,
  evaluateEntityFragmentation,
  SCHEMA_REL,
} from "./check-observation-entity-fragmentation.mjs";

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

test("detects hoe_dirt/tree action fragmentation on current schema, and crop is CLOSED", () => {
  const report = evaluateEntityFragmentation({ root: REPO_ROOT });
  assert.equal(report.blocked, null);
  const entities = new Set(report.findings.map((f) => f.entity));
  // The crop group is resolved: one `HoeDirt`+`Crop` tile is one row, and the row's own fields say whether it is watered,
  // ripe, dead or scythe-only. The two groups still open are named, so this reading cannot pass by measuring nothing.
  assert.equal(entities.has("crop"), false, "crop is one family now; a finding here means it was split again");
  assert.ok(entities.has("hoe_dirt"));
  assert.ok(entities.has("tree"));
  const cropGroup = ENTITY_ACTION_SPLIT_GROUPS.find((group) => group.entity === "crop");
  assert.equal(cropGroup?.resolvedInto, "cropTargets", "the closed group names the family that resolves it");
  assert.deepEqual(
    cropGroup?.families,
    ["cropTargets", "harvestTargets", "scytheCropTargets"],
    "and still names the family a returning split would arrive under",
  );
});

test("names the crop split again if a second crop family returns", () => {
  withSchemaProps(["cropTargets", "harvestTargets"], (root) => {
    const report = evaluateEntityFragmentation({ root });
    assert.equal(report.blocked, null);
    const cropFinding = report.findings.find((f) => f.entity === "crop");
    assert.equal(cropFinding?.code, "entity_split_returned", "a returning family is a return, not a split of two");
    assert.deepEqual(cropFinding?.families, ["harvestTargets"]);
  });
  withSchemaProps(["cropTargets", "harvestTargets", "scytheCropTargets"], (root) => {
    const report = evaluateEntityFragmentation({ root });
    const cropFinding = report.findings.find((f) => f.entity === "crop");
    assert.deepEqual(cropFinding?.families, ["harvestTargets", "scytheCropTargets"]);
  });
  withSchemaProps(["harvestTargets"], (root) => {
    const report = evaluateEntityFragmentation({ root });
    assert.deepEqual(
      report.findings
        .map((finding) => `${finding.code}:${finding.families.join(",")}`)
        .filter((row) => !row.startsWith("declared_placement_site_absent")),
      ["resolved_family_absent:cropTargets", "entity_split_returned:harvestTargets"],
      "the resolving family vanishing is its own finding, not a silent pass",
    );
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
