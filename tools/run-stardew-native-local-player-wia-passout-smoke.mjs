import {
  connectNativeLocalClient,
  executeFresh,
  readNativeClientConfig,
  summarizeReceipt,
  summarizeSnapshot,
  waitForActionable,
  waitForFreshSnapshot,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";
import { loadHostTestModule } from "./lib/host-test-module.mjs";
import {
  parseCompleteEvidence,
  prepareFarmDistantSoil,
  validateNativeLocalFixtureConfig,
} from "./lib/native-local-runner-primitives.mjs";

const EXPECTED_ACTIONS = ["cancel_active_execution", "move_to_tile", "enter_exit", "observe_scene"];
const REQUIRED_CAPABILITIES = ["cancel_active_execution", "move_to_tile", "observe_scene", "enter_exit"].sort();

/**
 * WIA pass_out live proof (world-interruption-arbitration.md §4.3): a running
 * move execution is interrupted by the native pass-out precondition, and the
 * receipt must classify it as invalidated/pass_out with the body facts
 * (stamina / time_of_day / tile) — not as an action fault and not as a silent
 * player_not_actionable admission refusal (the opposite of the WIA behavior).
 *
 * The fixture (native_wia_pass_out_v1) stages the interruption a few ticks
 * AFTER the native path controller is up and clears far bare-soil targets, so
 * the runner picks a distant soil tile and the drop always lands mid-move.
 */
export async function runWiaPassOutSmoke(
  client,
  receipts,
  config,
  {
    terminalTimeoutMs = 15_000,
    postconditionTimeoutMs = 10_000,
    stabilizeTimeoutMs = 10_000,
    moveTimeoutMs = 55_000,
    travelTimeoutMs = 15_000,
  } = {},
) {
  const trace = [];
  const startedAt = Date.now();
  validateNativeLocalFixtureConfig(config, { action: "wia_pass_out", requiredActions: EXPECTED_ACTIONS });
  try {
    const { snapshot, target } = await prepareFarmDistantSoil({
      client,
      receipts,
      requiredCapabilities: REQUIRED_CAPABILITIES,
      dispatch: (phase, action, args, current) => execute(phase, action, args, current, trace, client),
      stabilizeTimeoutMs,
      travelTimeoutMs,
    });
    const fresh = await waitForActionable(client, snapshot, stabilizeTimeoutMs);
    const accepted = await execute("wia_pass_out", "move_to_tile", { x: target.x, y: target.y }, fresh, trace, client);
    if (accepted.state !== "accepted") throw new Error(`wia_pass_out_not_accepted:${accepted.reasonCode}`);

    const receipt = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    if (receipt.state !== "invalidated" || receipt.reasonCode !== "pass_out") {
      throw new Error(`wia_pass_out_missing:state=${receipt.state};reason=${receipt.reasonCode}`);
    }

    const evidence = parseCompleteEvidence(receipt.evidence);
    const evidenceOk =
      typeof evidence.stamina === "string" &&
      Number.isFinite(Number(evidence.stamina)) &&
      typeof evidence.time_of_day === "string" &&
      /^\d+$/.test(evidence.time_of_day) &&
      typeof evidence.tile === "string" &&
      parseTargetCoordinates(evidence.tile).x !== null;

    const after = await waitForFreshSnapshot(client, {
      minRevision: receipt.revision,
      timeoutMs: postconditionTimeoutMs,
      check: (latest) => latest.location === snapshot.location,
    });
    const passed =
      evidenceOk &&
      after.revision === receipt.revision &&
      after.location === snapshot.location &&
      (!after.actionable || after.activeExecution == null);
    return {
      state: passed ? "passed" : "blocked",
      reasonCode: passed ? "pass_out" : "wia_pass_out_postcondition_mismatch",
      target,
      receipt: summarizeReceipt(receipt),
      evidence,
      evidenceOk,
      after: summarizeSnapshot(after),
      trace,
      before: summarizeSnapshot(snapshot),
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
    const result = await runWiaPassOutSmoke(session.client, session.receipts, config);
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
  const requestId = `native_local_wia_passout_${phase}_${nonce}`;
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

function parseTargetCoordinates(value) {
  const match = typeof value === "string" ? value.match(/^([\d.]+),([\d.]+)$/) : null;
  if (!match) return { x: null, y: null };
  return { x: Number(match[1]), y: Number(match[2]) };
}
