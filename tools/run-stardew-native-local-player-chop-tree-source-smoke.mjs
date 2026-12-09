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
  tilesAdjacent,
  travelToFarmViaEnterExit,
  validateNativeLocalFixtureConfig,
} from "./lib/native-local-runner-primitives.mjs";

const EXPECTED_ACTIONS = ["move_to_tile", "enter_exit", "equip_tool", "chop_tree"];
const REQUIRED_CAPABILITIES = [
  "cancel_active_execution",
  "chop_tree",
  "equip_tool",
  "inspect_self",
  "move_to_tile",
  "enter_exit",
].sort();

/** Execute the chop-tree-source contract against an already-connected bridge session. */
export async function runChopTreeSourceSmoke(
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
  validateNativeLocalFixtureConfig(config, { action: "chop_tree", requiredActions: EXPECTED_ACTIONS });
  try {
    let snapshot = await observeFresh(client, { actionable: true });
    assertRequiredCapabilities(snapshot, REQUIRED_CAPABILITIES);
    if (snapshot.location !== "FarmHouse") throw new Error("chop_tree_source_route_must_start_at_farmhouse");
    snapshot = await travelToFarmViaEnterExit({
      client,
      receipts,
      snapshot,
      dispatch: (phase, action, args, current) => execute(client, trace, phase, action, args, current),
      stabilizeTimeoutMs,
      terminalTimeoutMs: travelTimeoutMs,
    });
    snapshot = await moveToReachableTarget({
      client,
      receipts,
      snapshot,
      chooseTarget: (current) => chopTreeCandidates(current).length === 1,
      phase: "move_to_chop_tree_fixture",
      dispatch: (phase, action, args, current) => execute(client, trace, phase, action, args, current),
      missingErrorCode: "no_reachable_unique_native_chop_tree_target",
      stabilizeTimeoutMs,
      moveTimeoutMs,
      startRadius: 1,
      filterWaypoint: (point) => validTile(point.x) && validTile(point.y),
      tolerateMoveError: (reason) =>
        reason.endsWith("_not_accepted:no_native_path") || reason.startsWith("move_failed:no_native_path"),
      refreshOnReject: () => observeFresh(client, { actionable: true }),
      moveOptions: {
        failurePrefix: "move_failed",
        check: (latest, target) => latest.activeExecution == null && tilesAdjacent(latest.tile, target),
      },
    });
    const target = chooseChopTree(snapshot);
    const axe = chooseAxe(snapshot);
    const equipped = await execute(client, trace, "equip_axe", "equip_tool", { tool: "axe" }, snapshot);
    if (
      equipped.state !== "succeeded" ||
      (equipped.reasonCode !== "tool_equipped" && equipped.reasonCode !== "already_equipped")
    )
      throw new Error(`axe_equip_failed:${equipped.reasonCode}`);
    snapshot = await observeFresh(client, { actionable: true });
    const freshTarget = findSameChopTree(snapshot, target);
    if (!freshTarget || freshTarget.health !== 1 || freshTarget.stump !== false)
      throw new Error("tree_chop_target_changed_after_equip");
    const accepted = await execute(
      client,
      trace,
      "chop_tree",
      "chop_tree",
      { slot: axe.slot, x: freshTarget.x, y: freshTarget.y, expectedTargetId: freshTarget.targetId },
      snapshot,
    );
    const receipt = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    if (receipt.state !== "succeeded" || receipt.reasonCode !== "tree_source_chopped")
      throw new Error(`chop_tree_source_failed:${receipt.reasonCode}`);
    const evidence = parseEvidence(receipt.evidence);
    const after = await waitForStableRevision(client, {
      revision: receipt.revision,
      timeoutMs: postconditionTimeoutMs,
      check: (latest) => latest.actionable === true && latest.activeExecution == null,
    });
    const reread = findSameChopResult(after, freshTarget);
    const passed =
      after.revision === receipt.revision &&
      evidence.target === freshTarget.targetId &&
      evidence.tool === "axe" &&
      evidence.slot === String(axe.slot) &&
      evidence.health_before === "1" &&
      evidence.health_after === "5" &&
      evidence.stump_before === "false" &&
      evidence.stump_after === "true" &&
      evidence.source_transformed === "true" &&
      reread?.health === 5 &&
      reread.stump === true &&
      reread.moss === false &&
      reread.tapped === false;
    return {
      state: passed ? "passed" : "blocked",
      topology: "native_local_player_fixture",
      reasonCode: passed ? "tree_source_chopped" : "chop_tree_source_postcondition_mismatch",
      target: freshTarget,
      receipt: summarizeReceipt(receipt),
      evidence,
      trace,
      before: summarizeWithChop(snapshot),
      after: summarizeWithChop(after),
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      state: "blocked",
      topology: "native_local_player_fixture",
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
    const result = await runChopTreeSourceSmoke(session.client, session.receipts, config);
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
  const requestId = `native_local_chop_tree_source_${phase}_${nonce}`;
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

function chopTreeCandidates(snapshot) {
  return (snapshot.treeChopSourceTargets ?? []).filter(
    (entry) => validChopTree(entry) && entry.health === 1 && entry.stump === false,
  );
}
function chooseChopTree(snapshot) {
  const targets = chopTreeCandidates(snapshot);
  if (targets.length !== 1)
    throw new Error(targets.length ? "ambiguous_live_tree_chop_target" : "no_live_tree_chop_target");
  return targets[0];
}
function findSameChopTree(snapshot, target) {
  return (snapshot.treeChopSourceTargets ?? []).find(
    (entry) =>
      entry?.targetId === target.targetId && entry.x === target.x && entry.y === target.y && validChopTree(entry),
  );
}
function findSameChopResult(snapshot, target) {
  return (snapshot.treeChopResultTargets ?? []).find(
    (entry) =>
      validChopResult(entry) &&
      entry.location === target.location &&
      entry.x === target.x &&
      entry.y === target.y &&
      entry.treeType === target.treeType,
  );
}
function chooseAxe(snapshot) {
  const axes = (snapshot.toolSlots ?? []).filter((entry) => Number.isInteger(entry?.slot) && entry.label === "(T)Axe");
  if (axes.length !== 1) throw new Error(axes.length ? "ambiguous_live_axe_slot" : "no_live_axe_slot");
  return axes[0];
}
function validChopTree(entry) {
  return (
    typeof entry?.targetId === "string" &&
    entry.targetId.length > 0 &&
    validTile(entry.x) &&
    validTile(entry.y) &&
    typeof entry.location === "string" &&
    entry.location.length > 0 &&
    typeof entry.treeType === "string" &&
    entry.treeType.length > 0 &&
    Number.isInteger(entry.growthStage) &&
    Number.isFinite(entry.health) &&
    entry.stump === false &&
    entry.moss === false &&
    entry.tapped === false
  );
}
function validChopResult(entry) {
  return (
    typeof entry?.targetId === "string" &&
    entry.targetId.length > 0 &&
    validTile(entry.x) &&
    validTile(entry.y) &&
    typeof entry.location === "string" &&
    entry.location.length > 0 &&
    typeof entry.treeType === "string" &&
    entry.treeType.length > 0 &&
    Number.isFinite(entry.health) &&
    entry.stump === true &&
    entry.moss === false &&
    entry.tapped === false
  );
}
function parseEvidence(evidence) {
  const detail = typeof evidence?.detail === "string" ? evidence.detail : "";
  return Object.fromEntries(
    detail.split(";").flatMap((part) => {
      const index = part.indexOf("=");
      return index > 0 ? [[part.slice(0, index), part.slice(index + 1)]] : [];
    }),
  );
}
function validTile(value) {
  return Number.isInteger(value) && value >= 0 && value <= 1000;
}
function summarizeWithChop(snapshot) {
  return {
    ...summarizeSnapshot(snapshot),
    treeChopSourceTargets: Array.isArray(snapshot.treeChopSourceTargets) ? snapshot.treeChopSourceTargets.length : 0,
    treeChopResultTargets: Array.isArray(snapshot.treeChopResultTargets) ? snapshot.treeChopResultTargets.length : 0,
  };
}
