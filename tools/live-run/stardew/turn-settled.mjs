/**
 * ONE TURN, AS THE PAIRED LANE CAN SEE IT: a player line opens a window, her first delivered answer closes it.
 *
 * <p>
 * The single-player lane reads a turn ledger. Here the window is the fixture's own script (`host-player-script`): it says
 * a line, and the lane waits `COMPANION_TURN_WAIT_MS` for the first `send_multiplayer_chat` receipt or presentation
 * piece. `design/operations/paired-live-instrumentation.md` decides that this IS the turn, and that an unanswered window
 * is the named `companion_never_answered:<timeoutMs>` rather than a reading nobody took.
 * </p>
 * <p>
 * ONE TURN, THREE LEGS. "How long did she take" is not one number a reader can act on: the owner's question is whether
 * the line waited before it entered Pi, whether Pi took the time, or whether a reply the world already had sat unread
 * here. So the same input identity is stamped at four moments - received, entered Pi, her line reached this process,
 * read here - and published as three legs, each beside the total it belongs to. A leg missing an endpoint is `null` and
 * names the moment nobody stamped; a leg whose two moments run backwards or sit on different clocks is `null` and is
 * named in `segments.named`, because a clamped or mixed-domain number would be a reading that means neither clock.
 * </p>
 */

/** Above this (1973-03-03) a value can only be an absolute epoch; a run-relative offset counts from its run's base. */
const EPOCH_FLOOR_MS = 1e11;

/** The one reading of an optional clock: a finite number, or nothing at all. Never a substitute zero. */
const momentOf = (value) => (Number.isFinite(value) ? value : null);

/**
 * HER FIRST RELATED REPLY AS THIS PROCESS SAW IT: the pieces in the window, the words those pieces carry, and the commit
 * clock of the earliest of them - which is the instant `describeTurnSettled` calls `answerDeliveredAtMs`.
 *
 * <p>
 * Both clocks this lane can hand a turn are its own epoch milliseconds: a presentation piece's `atMs` is stamped at its
 * commit, and a `send_multiplayer_chat` receipt's `atEpochMs` where the fact arrived. The Mod publishes no instant of its
 * own, so a leg measured from either clock to `answerPresentedAtMs` is THIS process's read gap (one poll), and however
 * long the world held her line before this run read it stays inside the entered-Pi leg - unnamed, not invented.
 * </p>
 */
export function presentedReplyOf({ presentationPieces = [], fromPresentationIndex = 0, sinceMs = null }) {
  const since = Number.isFinite(sinceMs) ? sinceMs : -Infinity;
  const pieces = presentationPieces
    .slice(fromPresentationIndex)
    .filter((piece) => !Number.isFinite(piece?.atMs) || piece.atMs >= since)
    .map((piece) =>
      Object.freeze({
        text: String(piece?.text ?? "").trim(),
        atMs: Number.isFinite(piece?.atMs) ? piece.atMs : null,
      }),
    )
    .filter((piece) => piece.text.length > 0);
  if (pieces.length === 0) return null;
  const bubbles = Object.freeze(pieces.map((piece) => piece.text));
  return Object.freeze({ text: bubbles.join("\n"), bubbles, answerDeliveredAtMs: pieces[0].atMs });
}

const ABSENT_LEG = Object.freeze({ ms: null, named: null });

/**
 * One leg of the turn: `to - from`, or nothing with the reason why not.
 *
 * <p>
 * `named` is written by the caller's own list, so a reader of the published turn sees `negative:presentation` without
 * having to reconstruct which leg the refusal belonged to.
 * </p>
 */
function measureLeg({ name, measured, fromMs, toMs, named }) {
  if (!measured || fromMs === null || toMs === null) return ABSENT_LEG;
  if (fromMs >= EPOCH_FLOOR_MS !== toMs >= EPOCH_FLOOR_MS) {
    named.push(`clock_domain_not_comparable:${name}`);
    return Object.freeze({ ms: null, named: "clock_domain_not_comparable" });
  }
  if (toMs < fromMs) {
    named.push(`negative:${name}`);
    return Object.freeze({ ms: null, named: "negative" });
  }
  return Object.freeze({ ms: toMs - fromMs, named: null });
}

export function describeTurnSettled({
  gateId,
  prompt = null,
  receivedAtMs = null,
  dispatchedAtMs = null,
  reply = null,
  timeoutMs = null,
}) {
  const answered = reply?.arrived === true;
  // THE FOUR MOMENTS, EACH NAMED FOR WHAT IT MEASURES. questionDeliveredAtMs is when the line reached her session;
  // answerDeliveredAtMs is when her reply reached the world (the receipt or the bubble's own commit clock, both stamped
  // by this process); answerPresentedAtMs is when this process read it. They were two fields until 2026-11-30: the
  // latency read question-delivered minus dispatch (12.245 s on one turn) while the same answer's presentation record
  // sat 20.695 s from dispatch.
  const received = momentOf(receivedAtMs);
  // WHERE THE LINE ENTERED Pi: the session record when a fold has not rewritten it away, otherwise the runner's own
  // write acknowledgement, which is the moment Pi took the line at all. Measured 2026-11-30 (`paired-verify-54`): the
  // session prompt line was gone, so every leg read null while the answer itself was stamped 62.163 s after the
  // player's line - the one number a reader needed was the one unmeasurable. `enteredVia` says which witness spoke.
  const enteredFromSession = momentOf(reply?.questionDeliveredAtMs);
  const enteredFromAck = enteredFromSession === null ? momentOf(reply?.enteredPiAtMs) : null;
  const enteredPi = enteredFromSession ?? enteredFromAck;
  const enteredVia = enteredFromSession === null ? (enteredFromAck === null ? null : "runner_ack") : "session_record";
  const reachedWorld = momentOf(reply?.answerDeliveredAtMs);
  const presented = momentOf(reply?.answerPresentedAtMs);
  const dispatched = momentOf(dispatchedAtMs);
  const named = [];
  const segments = Object.freeze({
    queuedBeforePi: measureLeg({
      name: "queuedBeforePi",
      measured: answered,
      fromMs: received,
      toMs: enteredPi,
      named,
    }),
    insidePi: measureLeg({ name: "insidePi", measured: answered, fromMs: enteredPi, toMs: reachedWorld, named }),
    presentation: measureLeg({
      name: "presentation",
      measured: answered,
      fromMs: reachedWorld,
      toMs: presented,
      named,
    }),
    // A MOMENT NOBODY STAMPED IS NAMED HERE, in clock order, so "0 ms" can never stand in for "not measured".
    unnamed: Object.freeze(
      [
        ["receivedAtMs", received],
        ["questionDeliveredAtMs", enteredPi],
        ["answerDeliveredAtMs", reachedWorld],
        ["answerPresentedAtMs", presented],
      ]
        .filter(([, value]) => value === null)
        .map(([name]) => name),
    ),
    named: Object.freeze(named),
  });
  return Object.freeze({
    gateId: typeof gateId === "string" ? gateId : null,
    prompt,
    receivedAtMs: received,
    dispatchedAtMs: dispatched,
    answered,
    questionDeliveredAtMs: enteredPi,
    questionDeliveredVia: enteredVia,
    answerDeliveredAtMs: reachedWorld,
    answerPresentedAtMs: presented,
    latencyMs: answered && dispatched !== null && presented !== null ? presented - dispatched : null,
    // THE WINDOW THE OWNER ASKS ABOUT: received -> presented, which is the sum of the three legs above. A total whose
    // clock ran backwards or mixed two clocks is no total, so it stays absent rather than becoming a number nobody can
    // join to the legs.
    receivedToPresentedMs:
      answered &&
      received !== null &&
      presented !== null &&
      received >= EPOCH_FLOOR_MS === presented >= EPOCH_FLOOR_MS &&
      presented >= received
        ? presented - received
        : null,
    segments,
    // A TURN THAT WAS NEVER ANSWERED SAYS SO, with the timeout the lane waited: silence is a result here.
    code: answered ? null : (reply?.reasonCode ?? `companion_never_answered:${String(timeoutMs ?? "unknown")}`),
  });
}
