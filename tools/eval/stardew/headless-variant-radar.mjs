import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rankReasonCodes, summarizeHostToolFrictionFromEntries } from "../../lib/host-tool-friction.mjs";
import { runHeadlessScenario } from "./headless-action-runner.mjs";
import { validateScenario } from "./headless-scenario-contract.mjs";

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

const FIXTURE_TOOL_BY_CLAIM = Object.freeze({
  hoe: Object.freeze({ kind: "Hoe", qualifiedItemId: "(T)Hoe" }),
});

const FIXTURE_AXES = Object.freeze({
  soil: Object.freeze({
    actor: { x: 8, y: 7 },
    target: { x: 8, y: 8 },
    seed: 20261217,
  }),
  machine: Object.freeze({
    actor: { x: 2, y: 2 },
    target: { x: 3, y: 2 },
    inputItemId: "(O)378",
  }),
});

function actionById(surface, actionId, role) {
  const action = (surface.actions ?? []).find((candidate) => candidate.actionId === actionId);
  if (!action) throw new Error(`variant_radar_surface_missing_action:${role}:${actionId}`);
  if (action.kind !== "execution") throw new Error(`variant_radar_surface_action_not_execution:${actionId}`);
  return action;
}

function toolClaimOf(action) {
  const claim = (action.resourceTemplate?.claims ?? []).find(
    (entry) => typeof entry.key === "string" && entry.key.startsWith("tool:"),
  );
  if (!claim) throw new Error(`variant_radar_tool_claim_missing:${action.actionId}`);
  const suffix = claim.key.slice("tool:".length);
  const fixture = FIXTURE_TOOL_BY_CLAIM[suffix];
  if (!fixture) throw new Error(`variant_radar_tool_fixture_missing:${suffix}`);
  return { suffix, ...fixture };
}

function declaredConsumeReason(action) {
  const declaration = (action.effects?.declared ?? []).find((entry) => entry.class === "consumes");
  if (!declaration || typeof declaration.observedBy !== "string" || declaration.observedBy.length === 0)
    throw new Error(`variant_radar_consume_effect_missing:${action.actionId}`);
  return declaration.observedBy;
}

function integerArgument(action, name) {
  const schema = action.argumentSchema?.[name];
  if (
    !schema ||
    schema.type !== "integer" ||
    !Number.isSafeInteger(schema.minimum) ||
    !Number.isSafeInteger(schema.maximum)
  )
    throw new Error(`variant_radar_integer_argument_missing:${action.actionId}:${name}`);
  return { minimum: schema.minimum, maximum: schema.maximum };
}

/**
 * Enumerates the deterministic variant population from the published action surface and its own fixture axes.
 * The bounds, tool claims, effects and expected reason codes come from the surface descriptor; only the fixture's
 * concrete tile/item identities live here.
 */
export function generateDeterministicVariants({ seed = 20261217, surfacePath = DEFAULT_SURFACE_PATH } = {}) {
  const surface = JSON.parse(readFileSync(surfacePath, "utf8"));
  const tillSoil = actionById(surface, "till_soil", "soil");
  const machineLoad = actionById(surface, "machine_load", "machine");
  const soilCharge = integerArgument(tillSoil, "charge");
  const soilTool = toolClaimOf(tillSoil);
  const machineInputReason = declaredConsumeReason(machineLoad);
  const { x: soilX, y: soilY } = FIXTURE_AXES.soil.target;
  const actor = FIXTURE_AXES.soil.actor;
  const baselineTool = {
    slot: 0,
    kind: soilTool.kind,
    qualifiedItemId: soilTool.qualifiedItemId,
    upgradeLevel: 0,
  };
  const soilStep = (charge) => [
    {
      id: "step_1",
      actionId: "till_soil",
      intent: `till soil at ${soilX},${soilY} with charge ${charge}`,
      script: `builder.till_soil({ x: ${soilX}, y: ${soilY}, charge: ${charge} });`,
    },
  ];
  const machineStep = () => [
    {
      id: "step_1",
      actionId: "machine_load",
      intent: "load kindling into furnace",
      script: `builder.machine_load({ x: ${FIXTURE_AXES.machine.target.x}, y: ${FIXTURE_AXES.machine.target.y}, slot: 0, expectedQualifiedItemId: '${FIXTURE_AXES.machine.inputItemId}' });`,
    },
  ];
  const chargeBoundary = soilCharge.minimum + 1;
  const machineOverrides = (packItems) => ({
    actor: FIXTURE_AXES.machine.actor,
    packTools: [],
    packItems,
    objects: [{ kind: "furnace", x: FIXTURE_AXES.machine.target.x, y: FIXTURE_AXES.machine.target.y }],
  });
  const variants = [
    baseScenario(
      seed,
      "radar_till_soil_valid",
      { actor, packTools: [baselineTool], diggableTiles: [FIXTURE_AXES.soil.target] },
      soilStep(soilCharge.minimum),
      [
        { kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: "soil_tilled" },
        { kind: "tile_feature", ...FIXTURE_AXES.soil.target, feature: "soil_target_absent" },
      ],
    ),
    baseScenario(
      seed,
      "radar_till_soil_tile_ablation",
      { actor, packTools: [baselineTool], diggableTiles: [] },
      soilStep(soilCharge.minimum),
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
      { actor, packTools: [], diggableTiles: [FIXTURE_AXES.soil.target] },
      soilStep(soilCharge.minimum),
      [
        {
          kind: "receipt_terminal",
          stepId: "step_1",
          state: "rejected",
          reasonCode: `tool_not_owned:${soilTool.suffix}`,
        },
      ],
    ),
    baseScenario(
      seed,
      "radar_till_soil_charge_boundary",
      { actor, packTools: [baselineTool], diggableTiles: [FIXTURE_AXES.soil.target] },
      soilStep(chargeBoundary),
      [
        {
          kind: "receipt_terminal",
          stepId: "step_1",
          state: "rejected",
          reasonCode: `charge_exceeds_tool_upgrade:${chargeBoundary}:0`,
        },
      ],
    ),
    baseScenario(
      seed,
      "radar_till_soil_charge_schema_max",
      { actor, packTools: [baselineTool], diggableTiles: [FIXTURE_AXES.soil.target] },
      soilStep(soilCharge.maximum),
      [
        {
          kind: "receipt_terminal",
          stepId: "step_1",
          state: "rejected",
          reasonCode: `charge_exceeds_tool_upgrade:${soilCharge.maximum}:0`,
        },
      ],
    ),
    baseScenario(seed, "radar_machine_load_missing_input", machineOverrides([]), machineStep(), [
      { kind: "receipt_terminal", stepId: "step_1", state: "rejected", reasonCode: machineInputReason },
    ]),
    baseScenario(
      seed,
      "radar_machine_load_same_item_two_stacks",
      machineOverrides([
        { slot: 0, qualifiedItemId: FIXTURE_AXES.machine.inputItemId, stack: 2 },
        { slot: 1, qualifiedItemId: FIXTURE_AXES.machine.inputItemId, stack: 3 },
      ]),
      machineStep(),
      [{ kind: "receipt_terminal", stepId: "step_1", state: "rejected", reasonCode: "machine_load_unsupported_input" }],
    ),
    baseScenario(
      seed,
      "radar_machine_load_unsupported_input",
      machineOverrides([{ slot: 0, qualifiedItemId: FIXTURE_AXES.machine.inputItemId, stack: 5 }]),
      machineStep(),
      [{ kind: "receipt_terminal", stepId: "step_1", state: "rejected", reasonCode: "machine_load_unsupported_input" }],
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

function divergenceOfResult(result) {
  const step = result.steps?.[0];
  const record = step?.settled?.receipts?.at(-1);
  if (step?.compiled?.status !== "compiled" || record === undefined) return null;
  if (record.verdict.accepted) return null;
  return {
    hostCompileStatus: step.compiled.status,
    receiptState: record.receipt.state,
    receiptReasonCode: record.receipt.reasonCode,
    verdictRefusal: record.verdict.refusal,
  };
}

function sameDivergence(left, right) {
  return (
    left !== null &&
    right !== null &&
    left.hostCompileStatus === right.hostCompileStatus &&
    left.receiptState === right.receiptState &&
    left.receiptReasonCode === right.receiptReasonCode &&
    left.verdictRefusal === right.verdictRefusal
  );
}

/**
 * Shrinks one harvested contract divergence while preserving the exact Host-compile / Mod-receipt / judge signature.
 * Every accepted reduction is replayed through the real headless worker, so the returned scenario is a witnessed
 * minimal reproducer rather than a structural guess.
 */
export async function shrinkDivergenceScenario({
  scenario,
  expectedReasonCode,
  run = runHeadlessScenario,
  maxFrames = 60,
} = {}) {
  if (!scenario || typeof expectedReasonCode !== "string" || expectedReasonCode.length === 0)
    throw new Error("variant_radar_shrink_arguments_invalid");
  const baselineResult = await run({ scenario, maxFrames });
  const baseline = divergenceOfResult(baselineResult);
  if (!baseline || baseline.receiptReasonCode !== expectedReasonCode)
    throw new Error(`variant_radar_shrink_not_reproducible:${String(expectedReasonCode)}`);
  let best = structuredClone(scenario);
  let attempts = 0;
  const probe = async (candidate) => {
    if (!validateScenario(candidate).ok) return false;
    attempts += 1;
    const result = await run({ scenario: candidate, maxFrames });
    return sameDivergence(divergenceOfResult(result), baseline);
  };
  const tryDropOverrideKey = async (key) => {
    if (!(best.arrangeOverrides && key in best.arrangeOverrides)) return false;
    const candidate = structuredClone(best);
    delete candidate.arrangeOverrides[key];
    if (!(await probe(candidate))) return false;
    best = candidate;
    return true;
  };
  const tryShrinkArray = async (key) => {
    const array = best.arrangeOverrides?.[key];
    if (!Array.isArray(array) || array.length <= 1) return false;
    let changed = false;
    for (let index = array.length - 1; index >= 0; index -= 1) {
      const current = best.arrangeOverrides?.[key];
      if (!Array.isArray(current) || current.length <= 1) break;
      const candidate = structuredClone(best);
      candidate.arrangeOverrides[key].splice(index, 1);
      if (!(await probe(candidate))) continue;
      best = candidate;
      changed = true;
    }
    return changed;
  };
  for (const key of ["packItems", "packTools", "diggableTiles", "objects", "waterTiles", "walls"]) {
    await tryShrinkArray(key);
  }
  for (const key of ["packItems", "packTools", "diggableTiles", "waterTiles", "walls", "objects"]) {
    const value = best.arrangeOverrides?.[key];
    if (Array.isArray(value) && value.length === 0) await tryDropOverrideKey(key);
  }
  if (Array.isArray(best.expectedInvariants) && best.expectedInvariants.length === 0) {
    const candidate = structuredClone(best);
    delete candidate.expectedInvariants;
    if (await probe(candidate)) best = candidate;
  }
  return { scenario: best, attempts, minimized: JSON.stringify(best) !== JSON.stringify(scenario) };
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
