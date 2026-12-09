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

const EXPECTED_ACTIONS = ["answer_dialogue", "cancel_active_execution", "move_to_tile", "enter_exit", "observe_scene"];
const REQUIRED_CAPABILITIES = [
  "answer_dialogue",
  "cancel_active_execution",
  "move_to_tile",
  "observe_scene",
  "enter_exit",
].sort();
const RESPONSE_KEY = "yes";

/**
 * WIA §4.2 answer_dialogue live proof (the question half of the modal family):
 * a move is interrupted by a REAL native question modal (createQuestionDialogue
 * via the same path a map Action tile uses); with the question on screen the
 * SAME session answers it through the Modal admission profile with the native
 * answerDialogue seam; the receipt must be succeeded/answer_dialogue_answered
 * with answered_by_native/outro_started facts; the outro closes the dialogue
 * on a later frame, which the fresh snapshot observes as the actor becoming
 * actionable again.
 */
export async function runWiaAnswerQuestionSmoke(
  client,
  receipts,
  config,
  {
    terminalTimeoutMs = 15_000,
    postconditionTimeoutMs = 15_000,
    stabilizeTimeoutMs = 10_000,
    moveTimeoutMs = 55_000,
    travelTimeoutMs = 15_000,
  } = {},
) {
  const trace = [];
  const startedAt = Date.now();
  validateNativeLocalFixtureConfig(config, { action: "answer_dialogue", requiredActions: EXPECTED_ACTIONS });
  try {
    let { snapshot, target } = await prepareFarmDistantSoil({
      client,
      receipts,
      requiredCapabilities: REQUIRED_CAPABILITIES,
      dispatch: (phase, action, args, current) => execute(phase, action, args, current, trace, client),
      stabilizeTimeoutMs,
      travelTimeoutMs,
    });

    // ---- phase 1: move into the native question modal ----
    const fresh1 = await waitForActionable(client, snapshot, stabilizeTimeoutMs);
    const accepted1 = await execute("interrupt", "move_to_tile", { x: target.x, y: target.y }, fresh1, trace, client);
    if (accepted1.state !== "accepted") throw new Error(`interrupt_not_accepted:${accepted1.reasonCode}`);
    const interrupted = await waitForTerminal(receipts, accepted1, terminalTimeoutMs);
    if (interrupted.state !== "invalidated" || interrupted.reasonCode !== "modal_interrupted")
      throw new Error(`interrupt_missing:state=${interrupted.state};reason=${interrupted.reasonCode}`);
    const interruptEvidence = parseCompleteEvidence(interrupted.evidence);
    // The interruption happens on the MOVE slot here (unlike the eat slot's
    // native_animation_pending), so the intent-breakpoint fields are the
    // evidence: who interrupted, the target tile, and where the actor was.
    if (
      typeof interruptEvidence.interrupted_by !== "string" ||
      interruptEvidence.interrupted_by.length === 0 ||
      !/^\d+(\.\d+)?,\d+(\.\d+)?$/.test(interruptEvidence.target_tile || "")
    )
      throw new Error(`interrupt_evidence_missing:${JSON.stringify(interruptEvidence)}`);

    // ---- phase 2: answer the question (Modal admission half-loop) ----
    const fresh2 = await waitForFreshSnapshot(client, {
      minRevision: interrupted.revision,
      timeoutMs: postconditionTimeoutMs,
    });
    const accepted2 = await execute("answer", "answer_dialogue", { responseKey: RESPONSE_KEY }, fresh2, trace, client, {
      requireActionable: false,
    });
    // answer_dialogue is a synchronous modal call: the bridge immediate response
    // IS the terminal, exactly like dismiss_modal; accept either shape.
    let answered =
      accepted2.state === "succeeded" && accepted2.reasonCode === "answer_dialogue_answered"
        ? accepted2
        : accepted2.state === "accepted"
          ? await waitForTerminal(receipts, accepted2, terminalTimeoutMs)
          : accepted2;
    if (answered.state !== "succeeded" || answered.reasonCode !== "answer_dialogue_answered")
      throw new Error(`answer_missing:state=${answered.state};reason=${answered.reasonCode}`);
    const answerEvidence = parseCompleteEvidence(answered.evidence);
    const answerOk =
      answerEvidence.modal_type === "DialogueBox" &&
      answerEvidence.question === "true" &&
      answerEvidence.response_key === RESPONSE_KEY &&
      answerEvidence.native_answered === "true" &&
      answerEvidence.outro_started === "true";

    // The recorded evidence rides on its own observation step that also names the action, so
    // tools/record-stardew-live-receipts.mjs can extract the Mod's terminal field set from this run's
    // artifact the way it does for clear_fish_pond.
    trace.push({ step: "observed", action: "answer_dialogue", evidence: answerEvidence });

    // ---- phase 3: the outro closes the dialogue on a later frame ----
    const after = await waitForActionable(
      client,
      await waitForFreshSnapshot(client, {
        minRevision: answered.revision,
        timeoutMs: postconditionTimeoutMs,
      }),
      stabilizeTimeoutMs,
    );
    const passed = answerOk && after.activeExecution == null;
    return {
      state: passed ? "passed" : "blocked",
      reasonCode: passed ? "answer_dialogue_complete" : "wia_answer_question_postcondition_mismatch",
      target,
      phases: {
        interrupt: summarizeReceipt(interrupted),
        answer: summarizeReceipt(answered),
      },
      interruptEvidence,
      answerEvidence,
      evidence: answerEvidence,
      answerOk,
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
    const result = await runWiaAnswerQuestionSmoke(session.client, session.receipts, config);
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 2;
  } finally {
    session.close();
  }
}

async function execute(phase, action, args, snapshot, trace, client, { requireActionable = true } = {}) {
  if (requireActionable && (snapshot.actionable !== true || snapshot.activeExecution != null))
    throw new Error(`${phase}_player_not_actionable`);
  const nonce = `${Date.now()}_${trace.length}`;
  const requestId = `native_local_wia_answer_${phase}_${nonce}`;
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
