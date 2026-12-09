import {
  assertRequiredCapabilities,
  connectNativeLocalClient,
  executeFresh,
  observeFresh,
  readNativeClientConfig,
  summarizeReceipt,
  summarizeSnapshot,
  validateNativeLocalFixturePolicy,
  waitForActionable,
  waitForStableRevision,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";
import { loadHostTestModule } from "./lib/host-test-module.mjs";
import {
  moveToReachableTarget,
  sameTile,
  tilesAdjacent,
  travelToFarmViaEnterExit,
  validFixtureSlotRelationship,
} from "./lib/native-local-runner-primitives.mjs";

const SCENARIO = "native_plant_seed_v1";
const EXPECTED_ACTIONS = ["move_to_tile", "enter_exit", "plant_seed"];
const REQUIRED_CAPABILITIES = ["cancel_active_execution", "inspect_self", "move_to_tile", "plant_seed", "enter_exit"];
const EXPECTED_EVIDENCE_KEYS = ["crop", "inventory_after", "inventory_before", "item", "location", "target", "tile"];

/** Execute the plant-seed contract against an already-connected bridge session. */
export async function runPlantSeedSmoke(
  client,
  receipts,
  config,
  {
    terminalTimeoutMs = 5_000,
    postconditionTimeoutMs = 5_000,
    stabilizeTimeoutMs = 10_000,
    moveTimeoutMs = 55_000,
    travelTimeoutMs = 15_000,
  } = {},
) {
  const trace = [];
  const startedAt = Date.now();
  validateNativeLocalFixtureConfig(config);
  try {
    requireExactCapabilities(client.state?.capabilities, "hello");
    let snapshot = await observeFresh(client);
    assertRequiredCapabilities(snapshot, REQUIRED_CAPABILITIES);
    snapshot = await waitForActionable(client, snapshot, stabilizeTimeoutMs);
    if (snapshot.location !== "Farm")
      snapshot = await travelToFarmViaEnterExit({
        client,
        receipts,
        snapshot,
        dispatch: (phase, action, args, current) => execute(client, trace, phase, action, args, current),
        stabilizeTimeoutMs,
        terminalTimeoutMs: travelTimeoutMs,
        moveFailurePrefix: "navigation_failed",
        moveAllowedReasons: null,
        travelFailurePrefix: "navigation_failed",
        travelAllowedReasons: null,
        trace,
        moveTerminalTracePhase: "prerequisite_terminal",
        travelTerminalTracePhase: "travel_terminal",
      });
    snapshot = await moveToReachableTarget({
      client,
      receipts,
      snapshot,
      chooseTarget: chooseReachableSeedTarget,
      phase: "move_to_native_plant_seed_fixture",
      dispatch: (phase, action, args, current) => execute(client, trace, phase, action, args, current),
      missingErrorCode: "no_reachable_native_plant_seed_fixture_target",
      stabilizeTimeoutMs,
      moveTimeoutMs,
      moveOptions: {
        failurePrefix: "navigation_failed",
        allowedReasons: null,
        trace,
        terminalTracePhase: "prerequisite_terminal",
      },
    });
    if (snapshot.actionable !== true || snapshot.activeExecution != null)
      throw new Error("player_not_actionable_before_plant");

    // The opaque target comes from the fresh snapshot immediately preceding
    // the request; fixture coordinates never authorize which seed to plant.
    const target = chooseReachableSeedTarget(snapshot);
    if (!target) throw new Error("no_adjacent_live_seed_target");
    const accepted = await execute(
      client,
      trace,
      "plant",
      "plant_seed",
      {
        slot: target.slot,
        x: target.x,
        y: target.y,
        expectedQualifiedItemId: target.qualifiedItemId,
        expectedTargetId: target.targetId,
      },
      snapshot,
    );
    const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    const evidence = parseEvidence(terminal.evidence);
    const after = await waitForStableRevision(client, {
      revision: terminal.revision,
      timeoutMs: postconditionTimeoutMs,
      // cropTargets is a capability-gated water_crop input collection, not a
      // generic crop-result projection. This isolated plant-only profile must
      // not enable water_crop merely to observe the planted crop. Same-execution
      // production evidence binds crop creation; fresh state proves the exact
      // seed source is no longer actionable.
      check: (latest) =>
        latest.actionable === true &&
        latest.activeExecution == null &&
        latest.location === snapshot.location &&
        sameTile(latest.tile, snapshot.tile) &&
        Array.isArray(latest.seedTargets) &&
        latest.seedTargets.every(
          (entry) => entry.targetId !== target.targetId && (entry.x !== target.x || entry.y !== target.y),
        ),
    });
    const sourceDisappeared =
      Array.isArray(after.seedTargets) &&
      after.seedTargets.every(
        (entry) => entry.targetId !== target.targetId && (entry.x !== target.x || entry.y !== target.y),
      );
    const inventoryDeltaProven =
      Number.isSafeInteger(Number(evidence.inventory_before)) &&
      Number.isSafeInteger(Number(evidence.inventory_after)) &&
      Number(evidence.inventory_after) === Number(evidence.inventory_before) - 1;
    const evidenceBound =
      evidence.location === snapshot.location &&
      evidence.target === target.targetId &&
      evidence.tile === `${target.x},${target.y}` &&
      evidence.item === target.qualifiedItemId &&
      typeof evidence.crop === "string" &&
      evidence.crop.length > 0 &&
      evidence.crop !== "none";
    const freshPostcondition =
      Number.isInteger(after.revision) &&
      after.revision === terminal.revision &&
      after.location === snapshot.location &&
      sameTile(after.tile, snapshot.tile) &&
      after.actionable === true &&
      after.activeExecution == null &&
      sourceDisappeared;
    const passed =
      terminal.state === "succeeded" &&
      terminal.reasonCode === "seed_planted" &&
      evidenceBound &&
      inventoryDeltaProven &&
      freshPostcondition;
    return {
      state: passed ? "passed" : "blocked",
      reasonCode: passed ? "seed_planted" : terminal.reasonCode,
      target,
      receipt: summarizeReceipt(terminal),
      evidence,
      sourceDisappeared,
      inventoryDeltaProven,
      freshPostcondition,
      trace,
      before: summarizeWithSeed(snapshot),
      after: summarizeWithSeed(after),
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      state: "blocked",
      reasonCode: String(error instanceof Error ? error.message : error).slice(0, 256),
      latestReceipt: summarizeReceipt(client.state?.latestReceipt),
      trace,
      durationMs: Date.now() - startedAt,
    };
  }
}

if (import.meta.main) {
  const config = await readNativeClientConfig();
  const session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
  try {
    const result = await runPlantSeedSmoke(session.client, session.receipts, config);
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 2;
  } finally {
    session.close();
  }
}

async function execute(client, trace, phase, action, args, snapshot) {
  if (snapshot.actionable !== true || snapshot.activeExecution != null)
    throw new Error(`${phase}_player_not_actionable`);
  const nonce = `${Date.now()}_${trace.length}`;
  const requestId = `native_local_plant_seed_${phase}_${nonce}`;
  const receipt = await executeFresh(client, {
    requestId,
    idempotencyKey: `${requestId}_idem`,
    action,
    args,
    snapshot,
    timeoutMs: 30_000,
  });
  trace.push({ phase, action, args, requestId, receipt: summarizeReceipt(receipt) });
  return receipt;
}

function chooseReachableSeedTarget(snapshot) {
  return (
    snapshot.seedTargets?.find(
      (target) =>
        Number.isInteger(target.slot) &&
        Number.isInteger(target.x) &&
        Number.isInteger(target.y) &&
        typeof target.targetId === "string" &&
        target.targetId.length > 0 &&
        typeof target.qualifiedItemId === "string" &&
        target.qualifiedItemId.length > 0 &&
        tilesAdjacent(snapshot.tile, target),
    ) ?? null
  );
}

function requireExactCapabilities(actual, source) {
  if (
    JSON.stringify([...(Array.isArray(actual) ? actual : [])].sort()) !==
    JSON.stringify([...REQUIRED_CAPABILITIES].sort())
  )
    throw new Error(`native_local_plant_seed_${source}_capability_not_isolated`);
}

function validateNativeLocalFixtureConfig(value) {
  const fixture = value?.NativeLocalPlayerFixture;
  if (
    fixture?.Enable !== true ||
    fixture.Bootstrap?.Enable === true ||
    fixture.FixtureScenario !== SCENARIO ||
    !validFixtureSlotRelationship(fixture.LogicalSaveName, fixture.ObservedSaveSlot)
  )
    throw new Error("native_local_fixture_config_invalid");
  if (
    value.Portfolio?.Enable === true ||
    value.HostAutomation?.Enable === true ||
    value.HostFarmhandProvisioning?.Enable === true ||
    value.FarmhandProvisioner?.Enable === true
  )
    throw new Error("native_local_fixture_topology_not_isolated");
  validateNativeLocalFixturePolicy(value, { requiredActions: EXPECTED_ACTIONS });
}

function parseEvidence(evidence) {
  const detail = typeof evidence?.detail === "string" ? evidence.detail : "";
  const result = {};
  for (const part of detail.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0 || index === part.length - 1) throw new Error("invalid_plant_seed_evidence");
    const key = part.slice(0, index);
    const value = part.slice(index + 1);
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || value.length > 512 || Object.hasOwn(result, key))
      throw new Error("invalid_plant_seed_evidence");
    result[key] = value;
  }
  if (JSON.stringify(Object.keys(result).sort()) !== JSON.stringify(EXPECTED_EVIDENCE_KEYS))
    throw new Error("plant_seed_evidence_keys_mismatch");
  return result;
}

function summarizeWithSeed(snapshot) {
  return { ...summarizeSnapshot(snapshot), seedTargets: snapshot.seedTargets?.length ?? 0 };
}
