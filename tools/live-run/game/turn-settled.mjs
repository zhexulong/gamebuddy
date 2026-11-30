/**
 * ONE TURN, AS THE PAIRED LANE CAN SEE IT: a player line opens a window, her first delivered answer closes it.
 *
 * <p>
 * The single-player lane reads a turn ledger. Here the window is the fixture's own script (`host-player-script`): it says
 * a line, and the lane waits `COMPANION_TURN_WAIT_MS` for the first `send_multiplayer_chat` receipt or presentation
 * piece. `design/operations/paired-live-instrumentation.md` decides that this IS the turn, and that an unanswered window
 * is the named `companion_never_answered:<timeoutMs>` rather than a reading nobody took.
 * </p>
 */
export function describeTurnSettled({ gateId, prompt = null, dispatchedAtMs = null, reply = null, timeoutMs = null }) {
  const answered = reply?.arrived === true;
  // TWO MOMENTS, TWO FIELDS. questionDeliveredAtMs is when the line reached her session; answerPresentedAtMs is
  // when this process saw her answer arrive, and that is what a reader means by "how long did she take". They were
  // one field until 2026-11-30: the latency read question-delivered minus dispatch (12.245 s on one turn) while the
  // same answer's presentation record sat 20.695 s from dispatch.
  const questionDeliveredAtMs = Number.isFinite(reply?.questionDeliveredAtMs) ? reply.questionDeliveredAtMs : null;
  const answerPresentedAtMs = Number.isFinite(reply?.answerPresentedAtMs) ? reply.answerPresentedAtMs : null;
  const latencyMs =
    answered && Number.isFinite(dispatchedAtMs) && answerPresentedAtMs !== null
      ? answerPresentedAtMs - dispatchedAtMs
      : null;
  return Object.freeze({
    gateId: typeof gateId === "string" ? gateId : null,
    prompt,
    dispatchedAtMs: Number.isFinite(dispatchedAtMs) ? dispatchedAtMs : null,
    answered,
    questionDeliveredAtMs,
    answerPresentedAtMs,
    latencyMs,
    // A TURN THAT WAS NEVER ANSWERED SAYS SO, with the timeout the lane waited: silence is a result here.
    code: answered ? null : (reply?.reasonCode ?? `companion_never_answered:${String(timeoutMs ?? "unknown")}`),
  });
}
