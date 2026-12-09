import {
  assertRequiredCapabilities,
  connectNativeLocalClient,
  executeFresh,
  observeFresh,
  readNativeClientConfig,
  summarizeReceipt,
  summarizeSnapshot,
  waitForActionable,
  waitForStableRevision,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";
import { loadHostTestModule } from "./lib/host-test-module.mjs";
import {
  moveToReachableTarget,
  tilesAdjacent,
  travelToFarmViaEnterExit,
  validFixtureSlotRelationship,
} from "./lib/native-local-runner-primitives.mjs";

const SCENARIO = "native_fertilize_tile_v1";
const REQUIRED_CAPABILITIES = [
  "cancel_active_execution",
  "fertilize_tile",
  "inspect_self",
  "move_to_tile",
  "enter_exit",
];

/** Execute the fertilize contract against an already-connected bridge session. */
export async function runFertilizeTileSmoke(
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
  assertNativeLocalFixtureConfig(config, SCENARIO);
  try {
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
        requireEvidence: true,
        trace,
        moveTerminalTracePhase: "prerequisite_terminal",
        travelTerminalTracePhase: "travel_terminal",
      });
    snapshot = await moveToReachableTarget({
      client,
      receipts,
      snapshot,
      chooseTarget: chooseReachableFertilizerTarget,
      phase: "move_to_native_fertilize_tile_fixture",
      dispatch: (phase, action, args, current) => execute(client, trace, phase, action, args, current),
      missingErrorCode: "no_reachable_native_fertilize_tile_fixture_target",
      stabilizeTimeoutMs,
      moveTimeoutMs,
      moveOptions: {
        failurePrefix: "navigation_failed",
        allowedReasons: null,
        requireEvidence: true,
        trace,
        terminalTracePhase: "prerequisite_terminal",
      },
    });
    if (snapshot.actionable !== true || snapshot.activeExecution != null)
      throw new Error(
        `player_not_actionable_after_navigation:location=${snapshot.location};tile=${snapshot.tile?.x},${snapshot.tile?.y};active=${snapshot.activeExecution?.state ?? "none"}`,
      );

    // This target is freshly discovered after every prerequisite receipt. Its
    // slot and qualified item ID are the only inventory authority used here.
    const target = chooseReachableFertilizerTarget(snapshot);
    if (target === null) throw new Error("no_adjacent_live_fertilizer_target");
    const accepted = await execute(
      client,
      trace,
      "fertilize",
      "fertilize_tile",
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
      check: (latest) =>
        latest.location === snapshot.location &&
        Array.isArray(latest.fertilizerTargets) &&
        latest.fertilizerTargets.every((entry) => entry.targetId !== target.targetId),
    });
    const targetGone = after.fertilizerTargets.every((entry) => entry.targetId !== target.targetId);
    const inventoryDeltaProven =
      Number.isSafeInteger(Number(evidence.inventory_before)) &&
      Number(evidence.inventory_after) === Number(evidence.inventory_before) - 1;
    const sameExecution =
      typeof terminal.executionId === "string" &&
      terminal.executionId.length > 0 &&
      terminal.requestId === accepted.requestId;
    const freshPostcondition =
      Number.isInteger(after.revision) &&
      after.revision === terminal.revision &&
      after.location === snapshot.location &&
      targetGone;
    const passed =
      terminal.state === "succeeded" &&
      terminal.reasonCode === "fertilizer_applied" &&
      sameExecution &&
      evidence.location === snapshot.location &&
      evidence.target === target.targetId &&
      evidence.tile === `${target.x},${target.y}` &&
      evidence.item === target.qualifiedItemId &&
      evidence.fertilizer_before === "none" &&
      evidence.fertilizer_after === target.qualifiedItemId &&
      inventoryDeltaProven &&
      freshPostcondition;
    return {
      state: passed ? "passed" : "blocked",
      reasonCode: passed ? "fertilizer_applied" : terminal.reasonCode,
      target,
      receipt: summarizeReceipt(terminal),
      evidence,
      targetGone,
      inventoryDeltaProven,
      freshPostcondition,
      trace,
      before: summarizeWithFertilizer(snapshot),
      after: summarizeWithFertilizer(after),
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
    const result = await runFertilizeTileSmoke(session.client, session.receipts, config);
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
  const requestId = `native_local_fertilize_tile_${phase}_${nonce}`;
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

function chooseReachableFertilizerTarget(snapshot) {
  if (!Array.isArray(snapshot.fertilizerTargets)) return null;
  const candidates = snapshot.fertilizerTargets.filter(
    (target) =>
      Number.isInteger(target.slot) &&
      Number.isInteger(target.x) &&
      Number.isInteger(target.y) &&
      typeof target.targetId === "string" &&
      target.targetId.length > 0 &&
      typeof target.qualifiedItemId === "string" &&
      target.qualifiedItemId.length > 0 &&
      tilesAdjacent(snapshot.tile, target),
  );
  if (candidates.length === 0) return null;
  const target = candidates[0];
  if (candidates.some((candidate, index) => index > 0 && candidate.targetId === target.targetId))
    throw new Error("ambiguous_fertilizer_target_id");
  return target;
}

function assertNativeLocalFixtureConfig(value, scenario) {
  const fixture = value?.NativeLocalPlayerFixture;
  if (
    fixture?.Enable !== true ||
    (fixture.Bootstrap != null && fixture.Bootstrap.Enable !== false) ||
    fixture.FixtureScenario !== scenario ||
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
}

function parseEvidence(evidence) {
  const detail = typeof evidence?.detail === "string" ? evidence.detail : "";
  const result = {};
  for (const field of detail.split(";")) {
    const separator = field.indexOf("=");
    if (separator <= 0 || separator === field.length - 1) throw new Error("invalid_fertilize_evidence");
    const key = field.slice(0, separator);
    const value = field.slice(separator + 1);
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || value.length > 512 || Object.hasOwn(result, key))
      throw new Error("invalid_fertilize_evidence");
    result[key] = value;
  }
  return result;
}

function summarizeWithFertilizer(snapshot) {
  return { ...summarizeSnapshot(snapshot), fertilizerTargets: snapshot.fertilizerTargets?.length ?? 0 };
}
