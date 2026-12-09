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
 * WIA modal interruption live proof (world-interruption-arbitration.md §4.1
 * ② / §1.1): a running move execution is interrupted by a world-owned native
 * modal (the same drawObjectDialogue the door-gate refusal uses), and the
 * receipt must classify it as invalidated/modal_interrupted with the intent
 * breakpoint (interrupted_by / target_tile / interrupted_at /
 * remaining_distance / revision) — so the Agent can replan against the actual
 * blocked intent instead of receiving an opaque menu_opened failure.
 */
export async function runWiaModalInterruptSmoke(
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
  validateNativeLocalFixtureConfig(config, { action: "wia_modal_interrupt", requiredActions: EXPECTED_ACTIONS });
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
    const accepted = await execute(
      "wia_modal_interrupt",
      "move_to_tile",
      { x: target.x, y: target.y },
      fresh,
      trace,
      client,
    );
    if (accepted.state !== "accepted") throw new Error(`wia_modal_interrupt_not_accepted:${accepted.reasonCode}`);

    const receipt = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    if (receipt.state !== "invalidated" || receipt.reasonCode !== "modal_interrupted") {
      throw new Error(`wia_modal_interrupt_missing:state=${receipt.state};reason=${receipt.reasonCode}`);
    }

    const evidence = parseCompleteEvidence(receipt.evidence);
    const targetCoords = parseTargetCoordinates(evidence.target_tile);
    const interruptedAt = parseTargetCoordinates(evidence.interrupted_at);
    const evidenceOk =
      typeof evidence.interrupted_by === "string" &&
      evidence.interrupted_by.length > 0 &&
      targetCoords.x !== null &&
      targetCoords.y !== null &&
      interruptedAt.x !== null &&
      interruptedAt.y !== null &&
      Number.isFinite(Number(evidence.remaining_distance)) &&
      Number.isInteger(Number(receipt.revision));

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
      reasonCode: passed ? "modal_interrupted" : "wia_modal_interrupt_postcondition_mismatch",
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
    const result = await runWiaModalInterruptSmoke(session.client, session.receipts, config);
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
  const requestId = `native_local_wia_modal_${phase}_${nonce}`;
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
