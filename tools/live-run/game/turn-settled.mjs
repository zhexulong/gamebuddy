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
  const deliveredAtMs = Number.isFinite(reply?.deliveredAtMs) ? reply.deliveredAtMs : null;
  const latencyMs =
    answered && Number.isFinite(dispatchedAtMs) && deliveredAtMs !== null ? deliveredAtMs - dispatchedAtMs : null;
  return Object.freeze({
    gateId: typeof gateId === "string" ? gateId : null,
    prompt,
    dispatchedAtMs: Number.isFinite(dispatchedAtMs) ? dispatchedAtMs : null,
    answered,
    deliveredAtMs,
    latencyMs,
    // A TURN THAT WAS NEVER ANSWERED SAYS SO, with the timeout the lane waited: silence is a result here.
    code: answered ? null : (reply?.reasonCode ?? `companion_never_answered:${String(timeoutMs ?? "unknown")}`),
  });
}
