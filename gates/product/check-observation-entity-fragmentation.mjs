#!/usr/bin/env node
/**
 * Detects physical game entities fragmented across multiple action-affordance snapshot target families
 * (e.g., `cropTargets` / `harvestTargets` / `scytheCropTargets`; `soilTiles` / `clearHoeDirtTargets` /
 * `seedTargets` / `fertilizerTargets`) and tile overlap across world-state families.
 *
 * Registered as `debt` until Step 2 consolidates Mod discovery + `protocol/bridge-v1.schema.json`.
 * Population is derived from `protocol/bridge-v1.schema.json`. Exit 0 when clean, 1 on fragmentation findings, 2 when blocked.
 */
// red-proof: pre-fix HEAD reports `entity_split_across_action_families:crop` naming `cropTargets,harvestTargets,scytheCropTargets` -> exit 1 (`gates/product/check-observation-entity-fragmentation.test.mjs`).

export const gateDeclaration = {
  id: "check-observation-entity-fragmentation",
  domain: "product",
  tier: "debt",
  kind: "contract",
};

import { runStructuredGateCli } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { readSnapshotFamilies, SCHEMA_REL } from "./check-observation-signal-value.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
export { SCHEMA_REL };

/**
 * Physical Stardew entity groups whose families represent the SAME underlying game object split by tool/action:
 * a clean entity-centric observation model represents each as one object family with per-row states/affordances.
 */
export const ENTITY_ACTION_SPLIT_GROUPS = Object.freeze([
  {
    entity: "crop",
    families: ["cropTargets", "harvestTargets", "scytheCropTargets"],
    reason: "single HoeDirt+Crop entity split by watering vs grab harvest vs scythe harvest/clear",
  },
  {
    entity: "hoe_dirt",
    families: ["soilTiles", "clearHoeDirtTargets", "seedTargets", "fertilizerTargets"],
    reason: "single soil/HoeDirt tile split across till, clear, plant, and fertilize",
  },
  {
    entity: "tree",
    families: [
      "treeChopSourceTargets",
      "mossyTreeTargets",
      "shakeTreeTargets",
      "treeStumpTargets",
      "wildTreeSaplingTargets",
    ],
    reason: "tree/sapling entities split by chop, collect moss, shake, stump, and clear sapling",
  },
  {
    entity: "crab_pot",
    families: ["crabPotTargets"],
    reason: "single CrabPot object split by inspect, collect, and bait",
    /**
     * A family that asks WHERE a pot may go is a placement SITE, not the pot: `crabPotPlacementTargets` rows come from
     * `CrabPot.IsValidCrabpotLocationTile` (a water tile `place_crab_pot` may use), exactly like `woodFenceTargets` for
     * `place_wood_fence`. It used to be named `crabPotTargets` and was grouped with the object families, which is how
     * this gate reported a split that the Mod's own model does not have.
     */
    placementSites: ["crabPotPlacementTargets"],
  },
]);

export function evaluateEntityFragmentation({ root = REPO_ROOT } = {}) {
  const families = readSnapshotFamilies(root);
  if (!families || families.size === 0) {
    return { blocked: `missing_schema:${SCHEMA_REL}`, examined: 0, findings: [] };
  }

  const findings = [];
  for (const group of ENTITY_ACTION_SPLIT_GROUPS) {
    // A DECLARED PLACEMENT SITE MUST BE IN THE SCHEMA, or the record that says "this family is a site, not the object"
    // outlives the family it names. That is the failure this declaration was added for: the site family was grouped
    // with the object families and reported as a split the Mod's model does not have.
    for (const site of group.placementSites ?? [])
      if (!families.has(site))
        findings.push({
          code: "declared_placement_site_absent",
          entity: group.entity,
          families: [site],
          detail: `${site} (${group.reason})`,
        });
    const present = group.families.filter((f) => families.has(f));
    if (present.length > 1) {
      findings.push({
        code: "entity_split_across_action_families",
        entity: group.entity,
        families: present,
        detail: `${present.join(",")} (${group.reason})`,
      });
    }
  }

  const placementSites = ENTITY_ACTION_SPLIT_GROUPS.reduce(
    (total, group) => total + (group.placementSites ?? []).length,
    0,
  );
  return {
    blocked: null,
    examined: ENTITY_ACTION_SPLIT_GROUPS.length,
    arrayFamilies: families.size,
    placementSites,
    findings,
  };
}

runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: REPO_ROOT,
  evaluate: evaluateEntityFragmentation,
  blockedText: (report) => `observation_entity_fragmentation_blocked ${report.blocked}`,
  summaryText: (report) =>
    `observation_entity_fragmentation entities=${report.examined} schema_arrays=${report.arrayFamilies} placement_sites=${report.placementSites} findings=${report.findings.length}`,
  formatFinding: (f) => `${f.code}:${f.entity}:${f.detail}`,
});
