import {
  assertRequiredCapabilities,
  connectNativeLocalClient,
  executeFresh,
  observeFresh,
  readNativeClientConfig,
  summarizeReceipt,
  summarizeSnapshot,
  waitForStableRevision,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";
import { loadHostTestModule } from "./lib/host-test-module.mjs";
import {
  moveToReachableTarget,
  parseEvidence,
  tilesAdjacent,
  tilesCardinallyAdjacent,
  travelToFarmViaEnterExit,
  validateNativeLocalFixtureConfig,
} from "./lib/native-local-runner-primitives.mjs";

const EXPECTED_ACTIONS = ["move_to_tile", "enter_exit", "equip_tool", "till_soil"];
const REQUIRED_CAPABILITIES = [
  "cancel_active_execution",
  "equip_tool",
  "inspect_self",
  "move_to_tile",
  "enter_exit",
  "till_soil",
].sort();

/** Execute the till-soil contract against an already-connected bridge session. */
export async function runTillSoilSmoke(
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
  validateNativeLocalFixtureConfig(config, { action: "till_soil", requiredActions: EXPECTED_ACTIONS });
  try {
    let snapshot = await observeFresh(client);
    assertRequiredCapabilities(snapshot, REQUIRED_CAPABILITIES);
    const hasHoe = (snapshot.toolSlots ?? []).some(
      (entry) => typeof entry.label === "string" && entry.label.toLowerCase().includes("hoe"),
    );
    if (!hasHoe) throw new Error("hoe_not_found_in_live_tool_slots");
    const equipped = await execute("equip_hoe", "equip_tool", { tool: "hoe" }, snapshot, trace, client);
    if (
      equipped.state !== "succeeded" ||
      (equipped.reasonCode !== "tool_equipped" && equipped.reasonCode !== "already_equipped")
    )
      throw new Error(`hoe_equip_failed:${equipped.reasonCode}`);
    snapshot = await observeFresh(client);
    if (!snapshot.currentTool?.toLowerCase().includes("hoe")) throw new Error("hoe_postcondition_missing");
    if (snapshot.location !== "Farm")
      snapshot = await travelToFarmViaEnterExit({
        client,
        receipts,
        snapshot,
        dispatch: (phase, action, args, current) => execute(phase, action, args, current, trace, client),
        stabilizeTimeoutMs,
        terminalTimeoutMs: travelTimeoutMs,
      });
    snapshot = await moveToReachableTarget({
      client,
      receipts,
      snapshot,
      chooseTarget: chooseReachableSoilTile,
      phase: "move_to_native_till_fixture_ground",
      dispatch: (phase, action, args, current) => execute(phase, action, args, current, trace, client),
      missingErrorCode: "no_reachable_native_till_fixture_ground",
      stabilizeTimeoutMs,
      moveTimeoutMs,
    });
    if (snapshot.actionable !== true || snapshot.activeExecution != null)
      throw new Error(
        `player_not_actionable_after_navigation:location=${snapshot.location};tile=${snapshot.tile?.x},${snapshot.tile?.y};active=${snapshot.activeExecution?.state ?? "none"}`,
      );
    const target = chooseReachableSoilTile(snapshot);
    if (target === null) throw new Error("no_adjacent_live_soil_tile");
    if (
      snapshot.location !== "Farm" ||
      !snapshot.soilTiles.some((entry) => entry.x === target.x && entry.y === target.y)
    )
      throw new Error("till_before_snapshot_target_not_bound");
    const accepted = await execute(
      "till",
      "till_soil",
      { x: target.x, y: target.y, charge: 0 },
      snapshot,
      trace,
      client,
    );
    const receipt = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    if (receipt.state !== "succeeded" || receipt.reasonCode !== "soil_tilled")
      throw new Error(`till_failed:${receipt.reasonCode}`);
    const evidence = parseEvidence(receipt.evidence, {
      requiredKeys: [
        "location",
        "target",
        "before",
        "after",
        "stamina_before",
        "stamina_after",
        "stamina_delta",
        "expected_stamina_cost",
      ],
    });
    const after = await waitForStableRevision(client, {
      revision: receipt.revision,
      timeoutMs: postconditionTimeoutMs,
      check: (latest) =>
        latest.actionable === true &&
        latest.activeExecution == null &&
        latest.location === snapshot.location &&
        tilesCardinallyAdjacent(latest.tile, target) &&
        Array.isArray(latest.soilTiles),
    });
    const evidenceTarget = parseTargetCoordinates(evidence.target);
    const freshTargetGone =
      Array.isArray(after.soilTiles) &&
      !after.soilTiles.some((entry) => entry?.x === target.x && entry?.y === target.y);
    const passed =
      evidence.location === snapshot.location &&
      evidenceTarget.x === target.x &&
      evidenceTarget.y === target.y &&
      evidence.before === "none" &&
      evidence.after === "HoeDirt" &&
      after.revision === receipt.revision &&
      after.actionable === true &&
      after.activeExecution == null &&
      after.location === snapshot.location &&
      tilesCardinallyAdjacent(after.tile, target) &&
      freshTargetGone;
    return {
      state: passed ? "passed" : "blocked",
      reasonCode: passed ? "soil_tilled" : "till_postcondition_mismatch",
      target,
      receipt: summarizeReceipt(receipt),
      evidence,
      evidenceTarget,
      freshTargetGone,
      trace,
      before: summarizeWithSoil(snapshot),
      after: summarizeWithSoil(after),
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      state: "blocked",
      reasonCode: String(error instanceof Error ? error.message : error).slice(0, 256),
      latestReceipt: summarizeReceipt(client.state?.latestReceipt),
      trace,
    };
  }
}

if (import.meta.main) {
  const config = await readNativeClientConfig();
  const session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
  try {
    const result = await runTillSoilSmoke(session.client, session.receipts, config);
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 2;
  } finally {
    session.close();
  }
}

async function execute(phase, action, args, snapshot, trace, client) {
  if (snapshot.actionable !== true || snapshot.activeExecution != null)
    throw new Error(`${phase}_player_not_actionable`);
  const nonce = `${Date.now()}_${trace.length}`;
  const requestId = `native_local_till_${phase}_${nonce}`;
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
function chooseReachableSoilTile(snapshot) {
  const tile = snapshot.soilTiles?.find(
    (entry) =>
      !entry.hoed && Number.isInteger(entry.x) && Number.isInteger(entry.y) && tilesAdjacent(snapshot.tile, entry),
  );
  return tile ? { x: tile.x, y: tile.y } : null;
}
function parseTargetCoordinates(value) {
  const match = typeof value === "string" ? value.match(/^(\d+),(\d+)$/) : null;
  if (!match) return { x: null, y: null };
  return { x: Number(match[1]), y: Number(match[2]) };
}
function summarizeWithSoil(snapshot) {
  return { ...summarizeSnapshot(snapshot), soilTiles: snapshot.soilTiles?.length ?? 0 };
}
