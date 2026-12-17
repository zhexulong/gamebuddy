import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { validateScenario } from "./headless-scenario-contract.mjs";
import { runHeadlessScenario } from "./headless-action-runner.mjs";
import { rankReasonCodes, summarizeHostToolFrictionFromEntries } from "../../lib/host-tool-friction.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DEFAULT_SURFACE_PATH = join(
  REPOSITORY_ROOT,
  "integrations",
  "stardew",
  "action-development",
  "contracts",
  "generated",
  "action-surface.v1.json",
);

const BASE_ARRANGE = Object.freeze({
  actor: { x: 8, y: 7 },
  clock: { timeOfDay: 1000, dayOfMonth: 5, seasonIndex: 0, year: 1 },
  packTools: [{ slot: 0, kind: "Hoe", qualifiedItemId: "(T)Hoe", upgradeLevel: 0 }],
});

const baseScenario = (seed, scenarioId, overrides, actionSteps, expectedInvariants) => ({
  version: 1,
  scenarioId,
  fixtureTemplate: "farm_content",
  seed,
  tickClock: { frameMs: 16 },
  arrangeOverrides: {
    ...BASE_ARRANGE,
    ...overrides,
  },
  actionSteps,
  expectedInvariants,
});

const tillStep = (id, x, y, charge) => ({
  id,
  actionId: "till_soil",
  intent: `till soil at ${String(x)},${String(y)} with charge ${String(charge)}`,
  script: `builder.till_soil({ x: ${String(x)}, y: ${String(y)}, charge: ${String(charge)} });`,
});

export function generateDeterministicVariants({ seed = 20261217, surfacePath = DEFAULT_SURFACE_PATH } = {}) {
  const surface = JSON.parse(readFileSync(surfacePath, "utf8"));
  const published = new Set((surface.actions ?? []).map((action) => action.actionId));
  for (const required of ["till_soil", "machine_load"]) {
    if (!published.has(required)) throw new Error(`variant_radar_surface_missing_action:${required}`);
  }
  const variants = [
    baseScenario(
      seed,
      "radar_till_soil_valid",
      { diggableTiles: [{ x: 8, y: 8 }] },
      [tillStep("step_1", 8, 8, 0)],
      [
        { kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: "soil_tilled" },
        { kind: "tile_feature", x: 8, y: 8, feature: "soil_target_absent" },
      ],
    ),
    baseScenario(
      seed,
      "radar_till_soil_tile_ablation",
      { diggableTiles: [] },
      [tillStep("step_1", 8, 8, 0)],
      [
        {
          kind: "receipt_terminal",
          stepId: "step_1",
          state: "rejected",
          reasonCode: "soil_not_diggable:not_map_diggable",
        },
      ],
    ),
    baseScenario(
      seed,
      "radar_till_soil_tool_ablation",
      { diggableTiles: [{ x: 8, y: 8 }], packTools: [] },
      [tillStep("step_1", 8, 8, 0)],
      [{ kind: "receipt_terminal", stepId: "step_1", state: "rejected", reasonCode: "tool_not_owned:hoe" }],
    ),
    baseScenario(
      seed,
      "radar_till_soil_charge_boundary",
      { diggableTiles: [{ x: 8, y: 8 }] },
      [tillStep("step_1", 8, 8, 1)],
      [
        {
          kind: "receipt_terminal",
          stepId: "step_1",
          state: "rejected",
          reasonCode: "charge_exceeds_tool_upgrade:1:0",
        },
      ],
    ),
    baseScenario(
      seed,
      "radar_machine_load_missing_input",
      {
        actor: { x: 2, y: 2 },
        packTools: [],
        packItems: [{ slot: 0, qualifiedItemId: "(O)378", stack: 5 }],
        objects: [{ kind: "furnace", x: 3, y: 2 }],
      },
      [
        {
          id: "step_1",
          actionId: "machine_load",
          intent: "load parsnip into furnace",
          script: "builder.machine_load({ x: 3, y: 2, slot: 0, expectedQualifiedItemId: '(O)378' });",
        },
      ],
      [
        {
          kind: "receipt_terminal",
          stepId: "step_1",
          state: "rejected",
          reasonCode: "machine_load_unsupported_input",
        },
      ],
    ),
  ];
  for (const scenario of variants) {
    const validation = validateScenario(scenario);
    if (!validation.ok)
      throw new Error(`variant_radar_invalid_scenario:${scenario.scenarioId}:${validation.errors.join(",")}`);
  }
  return variants;
}

function divergenceOf(result) {
  const step = result.steps[0];
  const record = step.settled.receipts.at(-1);
  if (step.compiled?.status !== "compiled") return null;
  if (record === undefined) return null;
  if (record.verdict.accepted) return null;
  return {
    scenario: result.scenarioId,
    hostCompileStatus: step.compiled.status,
    receiptState: record.receipt.state,
    receiptReasonCode: record.receipt.reasonCode,
    verdictRefusal: record.verdict.refusal,
  };
}

export async function harvestContractDivergences({
  seed = 20261217,
  surfacePath = DEFAULT_SURFACE_PATH,
  runs = 1,
} = {}) {
  const scenarios = generateDeterministicVariants({ seed, surfacePath });
  const harvested = [];
  for (const scenario of scenarios) {
    const trialRecords = [];
    for (let index = 0; index < Math.max(1, runs); index += 1) {
      const result = await runHeadlessScenario({ scenario, maxFrames: 60 });
      const divergence = divergenceOf(result);
      if (divergence) {
        trialRecords.push({
          ...divergence,
          receiptEvidence: result.steps[0].settled.receipts.at(-1).receipt.evidence?.detail ?? "",
        });
      }
    }
    if (trialRecords.length === Math.max(1, runs)) {
      const first = trialRecords[0];
      const stable = trialRecords.every(
        (entry) =>
          entry.hostCompileStatus === first.hostCompileStatus &&
          entry.receiptState === first.receiptState &&
          entry.receiptReasonCode === first.receiptReasonCode &&
          entry.verdictRefusal === first.verdictRefusal,
      );
      if (stable) harvested.push({ divergence: first, scenario });
    }
  }
  return { corpusSeed: seed, examined: scenarios.length, harvested };
}

export function summarizeSemanticDiscoveryReport({ rounds, topK = 5 }) {
  if (!Array.isArray(rounds) || rounds.length === 0)
    return { nonBlocking: true, measured: false, reason: "no_rounds", discoveryTax: null, topReasonCodes: [] };
  const readings = rounds.map((entries) => summarizeHostToolFrictionFromEntries(entries));
  const aggregate = {
    discoveryCalls: readings.reduce((sum, reading) => sum + (reading.discovery?.calls ?? 0), 0),
    zeroMatchQueries: readings.flatMap((reading) => reading.discovery?.zeroMatchQueries ?? []),
    unknownActionCodes: readings.flatMap((reading) => reading.unknownActions ?? []),
    rounds: readings.length,
  };
  const reasonCounts = {};
  for (const reading of readings) {
    for (const [code, count] of Object.entries(reading.reasonCounts ?? {})) {
      reasonCounts[code] = (reasonCounts[code] ?? 0) + count;
    }
  }
  return {
    nonBlocking: true,
    measured: true,
    discoveryTax: aggregate,
    topReasonCodes: rankReasonCodes(reasonCounts, topK),
    note: "discovery-tax findings are non-blocking and never decide a gate from a single-round token fluctuation",
  };
}
