// red-proof: history `841bc4a3`'s schema shows `entity_split_across_action_families:crop` (`cropTargets,harvestTargets,scytheCropTargets`), while consolidating `crop` resolves that group; today's schema names `hoe_dirt` and `tree` and no `crop`, and a returning second crop family reds by name (`gates/product/check-observation-entity-fragmentation.test.mjs`).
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

test("the schema in this tree has no fragmented entity, and the merges it was filed for stay merged", () => {
  const report = evaluateEntityFragmentation({ root: REPO_ROOT });
  assert.equal(report.blocked, null);
  const entities = new Set(report.findings.map((f) => f.entity));
  // Every converged entity is closed: crop, hoe_dirt and tree are one row each, and each row's own fields state the phase
  // or the state its actions branch on. The reading is asserted in both directions below, so it cannot pass by measuring
  // nothing. The name above is historical: it was written when hoe_dirt and tree were open, and the groups are closed now.
  assert.equal(entities.has("crop"), false, "crop is one family now; a finding here means it was split again");
  assert.equal(entities.has("hoe_dirt"), false, "one tilled tile is one family now");
  assert.equal(entities.has("tree"), false, "one tree is one family now; a finding here means it was split again");
  const treeGroup = ENTITY_ACTION_SPLIT_GROUPS.find((group) => group.entity === "tree");
  assert.equal(treeGroup?.resolvedInto, "treeChopSourceTargets", "the closed group names the family that resolves it");
  assert.deepEqual(
    treeGroup?.families,
    ["treeChopSourceTargets", "mossyTreeTargets", "shakeTreeTargets", "treeStumpTargets", "wildTreeSaplingTargets"],
    "and still names the four families a returning split would arrive under",
  );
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
});

test("passes cleanly once fragmented families consolidate into one family per entity", () => {
  withSchemaProps(
    [
      "cropTargets",
      "soilTiles",
      "hoeDirtTargets",
      "seedTargets",
      "fertilizerTargets",
      "treeChopSourceTargets",
      "crabPotTargets",
      "crabPotPlacementTargets",
    ],
    (root) => {
      const report = evaluateEntityFragmentation({ root });
      assert.equal(report.blocked, null);
      assert.deepEqual(report.findings, []);
      // Two SITES are declared: the water tile a pot may go on and the ground a hoe may open.
      assert.equal(report.placementSites, 2);
    },
  );
});

test("a tilled tile is not fragmented by the site and the offers that name it", () => {
  withSchemaProps(
    ["soilTiles", "hoeDirtTargets", "seedTargets", "fertilizerTargets", "crabPotPlacementTargets", "crabPotTargets"],
    (root) => {
      const report = evaluateEntityFragmentation({ root });
      assert.deepEqual(
        report.findings.map((finding) => finding.entity),
        [],
        "soilTiles is a site and seed/fertilizer rows are offers, so none of them is a second spelling of the tile",
      );
    },
  );
});

/**
 * A PLACEMENT SITE IS NOT THE OBJECT, and the declaration that says so must not outlive the family it names: a rename
 * that leaves `placementSites` naming the old family reddens instead of quietly grouping the site with the objects again.
 */
test("a declared placement site that is not in the schema reds by name", () => {
  withSchemaProps(["cropTargets", "soilTiles", "hoeDirtTargets", "treeChopSourceTargets", "crabPotTargets"], (root) => {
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
