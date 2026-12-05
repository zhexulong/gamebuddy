import { parseEvidence } from "./native-local-runner-primitives.mjs";
import {
  assertRequiredCapabilities,
  executeFresh,
  observeFresh,
  summarizeReceipt,
  waitForTerminal,
} from "./stardew-native-smoke-harness-v1.mjs";

/**
 * Shared native-local smoke contract runner for adjacent Tree TerrainFeature tool actions
 * (`chop_tree`'s growing phase - the sapling `clear_tree_sapling` retired into - and `harvest_tree_moss`).
 * Parameterizes target family, tool slot label,
 * expected completion reason code, and receipt/snapshot postcondition checks.
 */
export async function runAdjacentTreeToolSmokeCli(
  isMain,
  runSmoke,
  { readNativeClientConfig, connectNativeLocalClient, loadHostTestModule },
) {
  if (!isMain) return;
  const config = await readNativeClientConfig();
  const session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
  try {
    const result = await runSmoke(session.client, session.receipts, config);
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 2;
  } finally {
    session.close();
  }
}

export async function runAdjacentTreeToolSmoke(
  client,
  receipts,
  { action, targetFamily, toolLabel, expectedReasonCode, verifyOutcome, terminalTimeoutMs = 5_000 },
) {
  const requiredCapabilities = ["cancel_active_execution", "inspect_self", action];
  const trace = [];
  const startedAt = Date.now();
  try {
    const snapshot = await observeFresh(client, { actionable: true });
    assertRequiredCapabilities(snapshot, requiredCapabilities);
    const target = chooseAdjacentTarget(snapshot, targetFamily, action);
    const slot = chooseUniqueToolSlot(snapshot, toolLabel);
    const requestId = `native_local_${action}_${Date.now()}`;
    const accepted = await executeFresh(client, {
      requestId,
      idempotencyKey: `${requestId}_idem`,
      action,
      args: { slot, x: target.x, y: target.y, expectedTargetId: target.targetId },
      snapshot,
      timeoutMs: 30_000,
    });
    trace.push({ action, target: target.targetId, slot, receipt: summarizeReceipt(accepted) });

    const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    if (terminal.executionId !== accepted.executionId || terminal.requestId !== requestId)
      throw new Error(`${action}_terminal_identity_mismatch`);
    if (terminal.state !== "succeeded" || terminal.reasonCode !== expectedReasonCode)
      throw new Error(`${action}_failed:${terminal.reasonCode}`);
    const evidence = parseEvidence(terminal.evidence);
    const after = await observeFresh(client, { actionable: true, minRevision: terminal.revision });
    assertRequiredCapabilities(after, requiredCapabilities);
    const remaining = (after[targetFamily] ?? []).some((entry) => entry.targetId === target.targetId);
    const passed = after.revision >= terminal.revision && !remaining && verifyOutcome(target, evidence);
    return {
      state: passed ? "passed" : "blocked",
      topology: "native_local_player_fixture",
      reasonCode: passed ? expectedReasonCode : `${action}_postcondition_mismatch`,
      target,
      slot,
      receipt: summarizeReceipt(terminal),
      evidence,
      trace,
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

function chooseUniqueToolSlot(snapshot, label) {
  const matches = (snapshot.toolSlots ?? []).filter((entry) => Number.isInteger(entry?.slot) && entry.label === label);
  if (matches.length !== 1) throw new Error(matches.length ? "ambiguous_tool_slot" : `no_tool_slot_${label}`);
  return matches[0].slot;
}

function chooseAdjacentTarget(snapshot, targetFamily, action) {
  const targets = snapshot[targetFamily] ?? [];
  if (!Array.isArray(targets) || targets.length === 0)
    throw new Error(`${action}_target_count_expected_at_least_1_got_0`);
  const wellFormed = targets.filter(
    (entry) => entry?.targetId && Number.isInteger(entry.x) && Number.isInteger(entry.y),
  );
  if (wellFormed.length === 0) throw new Error(`${action}_target_malformed`);
  const adjacent = wellFormed.filter(
    (entry) => Math.max(Math.abs(entry.x - snapshot.tile.x), Math.abs(entry.y - snapshot.tile.y)) <= 1,
  );
  if (adjacent.length === 0) throw new Error(`${action}_no_adjacent_target`);
  return adjacent[0];
}
