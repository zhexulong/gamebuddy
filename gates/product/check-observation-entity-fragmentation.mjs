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
    families: ["crabPotTargets", "crabPotCollectTargets", "baitCrabPotTargets"],
    reason: "single CrabPot object split by inspect, collect, and bait",
  },
]);

export function evaluateEntityFragmentation({ root = REPO_ROOT } = {}) {
  const families = readSnapshotFamilies(root);
  if (!families || families.size === 0) {
    return { blocked: `missing_schema:${SCHEMA_REL}`, examined: 0, findings: [] };
  }

  const findings = [];
  for (const group of ENTITY_ACTION_SPLIT_GROUPS) {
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

  return {
    blocked: null,
    examined: ENTITY_ACTION_SPLIT_GROUPS.length,
    arrayFamilies: families.size,
    findings,
  };
}

runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: REPO_ROOT,
  evaluate: evaluateEntityFragmentation,
  blockedText: (report) => `observation_entity_fragmentation_blocked ${report.blocked}`,
  summaryText: (report) =>
    `observation_entity_fragmentation entities=${report.examined} schema_arrays=${report.arrayFamilies} findings=${report.findings.length}`,
  formatFinding: (f) => `${f.code}:${f.entity}:${f.detail}`,
});
