#!/usr/bin/env node
/**
 * Detects physical game entities fragmented across multiple action-affordance snapshot target families
 * (e.g., `soilTiles` / `hoeDirtTargets` / `seedTargets` / `fertilizerTargets`) and tile overlap across
 * world-state families.
 *
 * Registered as `l0`: the four fragments it was filed for - crop, crab pot, hoe-dirt and tree - are one family each, and
 * a family that asks WHERE a pot may go is declared as a placement site rather than grouped with the object.
 * Population is derived from `protocol/bridge-v1.schema.json`. Exit 0 when clean, 1 on fragmentation findings, 2 when blocked.
 */
// red-proof: `841bc4a3` reports `entity_split_across_action_families:crop` naming `cropTargets,harvestTargets,scytheCropTargets`
//   -> exit 1. The three groups it named after that (`hoe_dirt`, `tree`, and the crab pot's object/placement split) are
//   closed today, so the falsifier proves the whole rule on synthetic schema fragments instead
//   (`gates/product/check-observation-entity-fragmentation.test.mjs`).

export const gateDeclaration = {
  id: "check-observation-entity-fragmentation",
  domain: "product",
  tier: "l0",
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
    // THE FULL POPULATION THE GROUP GUARDS, not the families that happen to exist today: `harvestTargets` and
    // `scytheCropTargets` are the names a second crop family would ARRIVE UNDER, and a list holding only the surviving
    // family could never notice one coming back.
    families: ["cropTargets", "harvestTargets", "scytheCropTargets"],
    /**
     * RESOLVED: `water_crop`, `harvest_crop` and `scythe_crop` all read `cropTargets`, whose row carries the water
     * state, the ready state, the engine's harvest-method word, the dead flag and the item a pick yields. Before that the
     * same `HoeDirt`+`Crop` tile was published three times, each with its own window and its own 64-row cap.
     *
     * `resolvedInto` is what makes the closure checkable rather than a comment: the gate fails if any OTHER family in the
     * list is present again, so a returning split reds by name instead of quietly becoming the new normal.
     */
    resolvedInto: "cropTargets",
    reason: "single HoeDirt+Crop entity split by watering vs grab harvest vs scythe harvest/clear",
  },
  {
    entity: "hoe_dirt",
    // ONE TILLED TILE, ONE ROW. `hoeDirtTargets` states the tile's own water/crop/fertilizer state and is what
    // `clear_hoedirt` and `water_crop` read; `clearHoeDirtTargets` is the name a returning split would arrive under.
    families: ["hoeDirtTargets", "clearHoeDirtTargets"],
    resolvedInto: "hoeDirtTargets",
    /**
     * THE OTHER TWO NAME SOMETHING OTHER THAN THE TILE.
     *
     * `soilTiles` is a SITE: ground `till_soil` can open, which by definition is not a tilled tile yet (the Mod skips a
     * tile that already answers `GetHoeDirtAtTile`). `seedTargets` and `fertilizerTargets` are OFFERS - one row per
     * (pack slot x tile) pair, because "this seed could go here" is a statement about two things rather than about either
     * one. Naming any of the three a second spelling of the tile is the misgrouping this gate exists to catch.
     */
    placementSites: ["soilTiles"],
    offers: ["seedTargets", "fertilizerTargets"],
    reason: "single soil/HoeDirt tile split across till, clear, plant, and fertilize",
  },
  {
    entity: "tree",
    // ONE TREE, ONE ROW. `treeChopSourceTargets` states the species, the growth, the durability and the three states the
    // actions branch on (stump, moss, tap) plus the two the shake branch reads (seed, shaken today), and all five tree
    // actions address it. The four families below are the names a returning split would arrive under.
    families: [
      "treeChopSourceTargets",
      "mossyTreeTargets",
      "shakeTreeTargets",
      "treeStumpTargets",
      "wildTreeSaplingTargets",
    ],
    resolvedInto: "treeChopSourceTargets",
    reason: "single Tree entity split by chop, collect moss, shake, stump, and clear sapling",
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
    const notTheEntity = new Set([...(group.placementSites ?? []), ...(group.offers ?? [])]);
    const present = group.families.filter((f) => families.has(f) && !notTheEntity.has(f));
    if (group.resolvedInto !== undefined) {
      // A CLOSED GROUP IS A CLAIM ABOUT THE POPULATION, not about today's list: the entity publishes ONE family, and any
      // other family the group names is a split that came back. Two readings, because they are two facts - the resolving
      // family vanishing means the declaration outlived its subject, and a sibling reappearing means the split returned.
      if (!families.has(group.resolvedInto))
        findings.push({
          code: "resolved_family_absent",
          entity: group.entity,
          families: [group.resolvedInto],
          detail: `${group.resolvedInto} (${group.reason})`,
        });
      const returned = present.filter((f) => f !== group.resolvedInto);
      if (returned.length > 0)
        findings.push({
          code: "entity_split_returned",
          entity: group.entity,
          families: returned,
          detail: `${returned.join(",")} next to ${group.resolvedInto} (${group.reason})`,
        });
      continue;
    }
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
