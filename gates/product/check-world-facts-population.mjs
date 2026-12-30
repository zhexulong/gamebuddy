#!/usr/bin/env node
/**
 * `<world-facts>` growth must be bounded per failure cause and per counted success family.
 *
 * <p>
 * MEASURED (`multiplayer-loop-main-paired-verify-01` L57): `<world-facts>` reached 15,969 characters because twelve
 * same-blocker `no_reachable_approach` refusals repeated twelve 487-character remedy paragraphs and twelve copies of the
 * same address fields, while seven succeeded `cut_weeds` receipts carrying `qualified_item_id=(O)784` (the target weed
 * kind) failed the moved-item guard and stayed unaggregated. The two families must grow by one compact statement per
 * cause/family, not by one full receipt per node.
 * </p>
 *
 * <p>
 * This gate loads the production `composeFactBrief` from the compiled Host test artifact and drives it with real Mod
 * receipt fixtures shaped from `ToolActionEvidence.cs` and the measured L57 batch. It fails red when a cause or success
 * family grows by a full per-receipt line, when distinct refusal codes/blockers/non-tile details merge, or when the
 * folded address drops a tile.
 * </p>
 *
 * Usage:
 *   node gates/product/check-world-facts-population.mjs
 */
// source-invariant: the model-facing `<world-facts>` text is composed by host/src/fact-brief.ts and its growth class is only observable by running composeFactBrief over receipt batches; this gate loads the compiled artifact rather than reimplementing grouping.
// source-expiry: replace this gate when the world-facts composer enforces a per-family population bound structurally in the type system or a runtime invariant that fails at composition time.
// red-proof: inject  a duplicated-cause/success composer -> `world_facts_failure_cause_not_bounded` and `world_facts_counted_success_family_not_bounded` (gates/product/check-world-facts-population.test.mjs)

export const gateDeclaration = {
  id: "check-world-facts-population",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);

/** Per added receipt, the block may pay for a tile coordinate (or two digits of a remainder), never a full line. */
export const MAX_BYTES_PER_ADDED_RECEIPT = 32;

const SMALL_COUNT = 4;
const LARGE_COUNT = 16;

const FAILURE_TILES = Object.freeze([
  "63,24",
  "63,31",
  "65,31",
  "63,32",
  "63,34",
  "64,35",
  "64,37",
  "65,25",
  "65,24",
  "64,24",
  "64,23",
  "65,23",
  "66,24",
  "66,25",
  "67,24",
  "67,25",
]);

function fact(overrides) {
  return Object.freeze({
    source: "stardew_mod",
    correlationId: `${overrides.kind}_${overrides.eventId ?? "0"}`,
    revision: 90,
    payload: {},
    ...overrides,
  });
}

function receipt(actionId, state, detail, index, reasonCode, revision = 90) {
  return fact({
    kind: "execution_receipt",
    eventId: `receipt_${actionId}_${String(index)}`,
    executionId: `exec_${actionId}_${String(index)}`,
    revision,
    payload: {
      actionId,
      state,
      reasonCode,
      evidence: { detail },
    },
  });
}

function blockedApproachDetail(tile, chore, blocker = "stone@46,9") {
  return (
    `target=${tile};actor=45,9;reach=1;approach=none;standable_neighbour=unreachable;standable_tiles=4;` +
    `stance=cardinal;standable_outside_stance=5;footprint=1;clear_step=${blocker};stand_at=45,9;` +
    `remaining_clears=1;blocker_occupant=${blocker};clears_with=break_rock(stamina:4,tool=pickaxe,turns=1);` +
    `blocker_target=rock_source_7f1cc108ef0e1ff6;candidates=2;described=2;chore=${chore}`
  );
}

function cutWeedsSuccessDetail(index) {
  const hash = (0xd4866dc3e3dedc1e + index * 0x0101_0101).toString(16).padStart(16, "0");
  return (
    `target=weed_${hash};type=weed;tool=scythe;tool_selected=scythe;slot=4;tool_before=pickaxe;slot_before=3;` +
    `qualified_item_id=(O)784;health_before=0;health_after=removed;swings=1;removed=true;stamina_before=268;` +
    `stamina_after=268;stamina_delta=0;expected_stamina_cost=0;tool_restored=pickaxe;chore=weedTargets;steps=3`
  );
}

const WORLD = Object.freeze({
  revision: 90,
  location: "Farm",
  discoveryRadius: 6,
  tile: { x: 64, y: 20 },
  stamina: 218.4,
  health: 100,
  actionable: true,
  capabilities: [],
  catalogRevision: 3,
  enabledActionIds: [],
  presentationLocale: "zh-CN",
  exhausted: false,
  timeOfDay: 670,
  dayOfMonth: 5,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
  currentTool: "(T)Pickaxe",
  currentToolSlot: 3,
  toolSlots: [],
  inventoryItemFacts: [],
  cropTargets: [],
  weedTargets: [],
  debrisTargets: [],
  rockSourceTargets: [],
});

export function failureCauseBatch(count, tiles = FAILURE_TILES) {
  return Array.from({ length: count }, (_unused, index) => {
    const tile = tiles[index % tiles.length] ?? "63,24";
    return receipt(
      "cut_weeds",
      "rejected",
      blockedApproachDetail(tile, "weedTargets"),
      index,
      `no_reachable_approach:${tile.replace(",", ":")}`,
      2 + index,
    );
  });
}

export function countedSuccessBatch(count) {
  return Array.from({ length: count }, (_unused, index) =>
    receipt("cut_weeds", "succeeded", cutWeedsSuccessDetail(index), index, "weeds_cut", 19 + index),
  );
}

export function distinctCauseBatch() {
  return [
    receipt("till_soil", "rejected", "target=10,10;occupant=chest", 0, "soil_not_diggable:occupied:object"),
    receipt("till_soil", "rejected", "target=10,11;occupant=fence", 1, "soil_not_diggable:occupied:object"),
    receipt("till_soil", "rejected", "target=12,10;occupant=stone", 2, "soil_not_diggable:occupied:object"),
    receipt("till_soil", "rejected", "target=12,11;occupant=stone", 3, "soil_not_diggable:not_map_diggable"),
    receipt(
      "cut_weeds",
      "rejected",
      blockedApproachDetail("46,9", "weedTargets", "stone@46,9"),
      4,
      "no_reachable_approach:46:9",
    ),
    receipt(
      "cut_weeds",
      "rejected",
      blockedApproachDetail("55,15", "weedTargets", "weed@55,15"),
      5,
      "no_reachable_approach:55:15",
    ),
  ];
}

function worldFactsBlock(text) {
  const open = text.indexOf("<world-facts>");
  const close = text.indexOf("</world-facts>");
  return open >= 0 && close > open ? text.slice(open, close + "</world-facts>".length) : "";
}

function statementLines(block) {
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "));
}

/**
 * Evaluate the O(1)-growth contract over real Mod receipt fixtures with the supplied composer.
 *
 * `<p>
 * The composer is injected so a falsifier can replace it with a duplicated-cause implementation and watch the gate
 * report the same defect class the live L57 block carried; the production CLI supplies the compiled Host composer.
 * </p>
 */
export function evaluateWorldFactsPopulation({
  composeFactBrief,
  vocabulary,
  addressHead,
  smallCount = SMALL_COUNT,
  largeCount = LARGE_COUNT,
}) {
  const findings = [];
  const compose = (events) =>
    composeFactBrief({
      inputs: [],
      snapshot: { snapshot: WORLD, revision: 90, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
      events,
      locale: "zh-CN",
      refusalVocabulary: vocabulary,
    });

  const smallFailure = worldFactsBlock(compose(failureCauseBatch(smallCount)));
  const largeFailureEvents = failureCauseBatch(largeCount);
  const largeFailure = worldFactsBlock(compose(largeFailureEvents));
  const smallFailureLines = statementLines(smallFailure);
  const largeFailureLines = statementLines(largeFailure);
  const failureGrowth = (largeFailure.length - smallFailure.length) / Math.max(1, largeCount - smallCount);
  if (smallFailureLines.length !== 1 || largeFailureLines.length !== 1 || failureGrowth > MAX_BYTES_PER_ADDED_RECEIPT) {
    findings.push({
      code: "world_facts_failure_cause_not_bounded",
      detail: `lines=${String(smallFailureLines.length)}->${String(largeFailureLines.length)} bytes=${String(smallFailure.length)}->${String(largeFailure.length)} per_added_receipt=${String(failureGrowth.toFixed(1))} limit=${String(MAX_BYTES_PER_ADDED_RECEIPT)}`,
    });
  }
  if (!largeFailure.includes(`×${String(largeCount)}`)) {
    findings.push({
      code: "world_facts_failure_cause_not_bounded",
      detail: `missing exact count ×${String(largeCount)}`,
    });
  }
  const missingTiles = FAILURE_TILES.slice(0, Math.min(largeCount, FAILURE_TILES.length)).filter(
    (tile) => !largeFailure.includes(tile),
  );
  if (missingTiles.length > 0) {
    findings.push({
      code: "world_facts_failure_tiles_missing",
      detail: `missing=${missingTiles.join(",")}`,
    });
  }

  const smallSuccess = worldFactsBlock(compose(countedSuccessBatch(smallCount)));
  const largeSuccess = worldFactsBlock(compose(countedSuccessBatch(largeCount)));
  const smallSuccessLines = statementLines(smallSuccess);
  const largeSuccessLines = statementLines(largeSuccess);
  const successGrowth = (largeSuccess.length - smallSuccess.length) / Math.max(1, largeCount - smallCount);
  if (smallSuccessLines.length !== 1 || largeSuccessLines.length !== 1 || successGrowth > MAX_BYTES_PER_ADDED_RECEIPT) {
    findings.push({
      code: "world_facts_counted_success_family_not_bounded",
      detail: `lines=${String(smallSuccessLines.length)}->${String(largeSuccessLines.length)} bytes=${String(smallSuccess.length)}->${String(largeSuccess.length)} per_added_receipt=${String(successGrowth.toFixed(1))} limit=${String(MAX_BYTES_PER_ADDED_RECEIPT)}`,
    });
  }
  if (!largeSuccess.includes(`×${String(largeCount)}`)) {
    findings.push({
      code: "world_facts_counted_success_family_not_bounded",
      detail: `missing exact count ×${String(largeCount)}`,
    });
  }
  const detailOccurrences = (largeSuccess.match(/qualified_item_id=\(O\)784/gu) ?? []).length;
  if (detailOccurrences !== 1) {
    findings.push({
      code: "world_facts_counted_success_family_not_bounded",
      detail: `evidence_repeats=${String(detailOccurrences)} expected=1`,
    });
  }

  const distinct = worldFactsBlock(compose(distinctCauseBatch()));
  const distinctLines = statementLines(distinct);
  if (distinctLines.length !== 6) {
    findings.push({
      code: "world_facts_distinct_causes_merged",
      detail: `statements=${String(distinctLines.length)} expected=6`,
    });
  }
  if (addressHead !== undefined && !distinct.includes(addressHead)) {
    findings.push({
      code: "world_facts_distinct_causes_merged",
      detail: "missing address line",
    });
  }

  return {
    casesExamined: 5,
    fixturesExamined: smallCount * 2 + largeCount * 2 + 6,
    findings,
  };
}

async function loadProductionModules(root) {
  const factBriefPath = resolve(root, "host", "dist-test", "fact-brief.js");
  const remedyPath = resolve(root, "host", "dist-test", "extensions", "stardew", "stardew-action-remedy.js");
  if (!(existsSync(factBriefPath) && existsSync(remedyPath))) return null;
  const [factBrief, remedy] = await Promise.all([
    import(pathToFileURL(factBriefPath).href),
    import(pathToFileURL(remedyPath).href),
  ]);
  if (typeof factBrief.composeFactBrief !== "function" || typeof remedy.STARDEW_REFUSAL_VOCABULARY !== "object") {
    return null;
  }
  return {
    composeFactBrief: factBrief.composeFactBrief,
    vocabulary: remedy.STARDEW_REFUSAL_VOCABULARY,
    addressHead: factBrief.ADDRESSABLE_FACTS_HEAD,
  };
}

function rootFromArgs(args) {
  const index = args.indexOf("--root");
  return index >= 0 && typeof args[index + 1] === "string" ? resolve(args[index + 1]) : REPO_ROOT;
}

async function main(args) {
  const root = rootFromArgs(args);
  const modules = await loadProductionModules(root);
  if (modules === null) {
    process.stdout.write("world_facts_population_blocked: host/dist-test fact-brief or refusal vocabulary missing\n");
    process.exitCode = 2;
    return;
  }
  const report = evaluateWorldFactsPopulation(modules);
  const status = report.findings.length === 0 ? "world_facts_population_passed" : "world_facts_population_failed";
  process.stdout.write(
    `${status} cases=${String(report.casesExamined)} fixtures=${String(report.fixturesExamined)} findings=${String(report.findings.length)}\n`,
  );
  for (const finding of report.findings) process.stdout.write(`${finding.code}: ${finding.detail}\n`);
  process.exitCode = report.findings.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
}
