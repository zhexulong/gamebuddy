/**
 * The run's delivery account, reconciled against what the run actually presented.
 *
 * <p>
 * The Host prints one `NATIVE_COMPANION_TURN_DELIVERY` line per turn that had anything to deliver
 * (`host/src/companion-loop.ts`): the assistant text PARTS that turn produced, how many reached the turn's bubble,
 * every part withheld with its reason, the assistant messages a bubble rolled up, and what the bubble itself cost.
 * The runner counts the bubbles itself, in `presentation.pieceCount`, from the port that committed them.
 * </p>
 * <p>
 * MEASURED 2026-11-09 (round41 `multiday_routine`): `presentation.pieceCount` 59, `AGENT_PRESENTATION_PIECE` 59 lines,
 * `sessionTurns[].spokenLines` 59, and thirteen delivery records accounting `textParts` 46 / `presented` 46 /
 * `unaccounted` 0. Both numbers were right, and nothing in the bundle explained the difference: the 59 pieces were 11
 * reaction sounds (one per paced turn), 46 paragraphs, and 2 extra pieces from a paragraph the length budget split, so
 * 13 pieces were not assistant text parts. A reader comparing the two could only report thirteen pieces - a whole
 * turn's worth - with no record at all, which is the failure this account exists to make impossible.
 * </p>
 * <p>
 * MEASURED 2026-11-11 (round46b, 15 minutes) is why the unit changed: 27 prompt turns produced 55 assistant messages
 * and 49 bubbles, because every assistant message was presented as a reply of its own. A bubble is now one prompt
 * turn's delivery, the reaction sound lives inside it, and the cadence gate below names every turn that presents
 * more than one.
 * </p>
 */

/** One parsed `NATIVE_COMPANION_TURN_DELIVERY` record, as the Host published it. */
export const TURN_DELIVERY_PREFIX = "NATIVE_COMPANION_TURN_DELIVERY ";

/**
 * The Host's own world-stale line (`host/src/host-service.ts` `#publishWorldStateStaleFact`): the age of the world
 * reading it was re-stating, once that age outlived its bound.
 *
 * <p>
 * Same channel and same reason as the stall line below: MEASURED 2026-11-10 (`round45`), the reading froze at `revision
 * 352` for the last fifty turns of the run and NOTHING in the bundle said so. The wake decider could not have woken her
 * for it, because the fact every layer after the pump would have needed did not exist. The pump mints it
 * (`takeWorldStateStaleFact`), the Host prints it here, and `newWorldStateStaleFacts` in the runner is the one reader.
 * </p>
 */
export const WORLD_STATE_STALE_PREFIX = "WORLD_STATE_STALE ";

/**
 * The Host's own stall line (`host/src/host-service.ts` `#publishStallFact`): an execution that stopped making
 * progress.
 *
 * <p>
 * It travels stderr beside the delivery line, which is why it reached no bundle for as long as nothing parsed it:
 * MEASURED 2026-11-09 (round44), ten stall facts existed in the Host's own log and `presentation` in the run's
 * `result.json` carried no trace of any of them. A fact that describes a stuck body is not a log detail - it is the
 * answer to "why did nothing happen for half an hour" - so the bundle keeps it.
 * </p>
 */
export const EXECUTION_STALL_PREFIX = "EXECUTION_STALL ";

/**
 * Stall facts one bundle keeps. The parser owns the cap AND the count of what it dropped.
 *
 * A stall re-arms at 120 s, 480 s, 840 s, ... (`EXECUTION_STALL_REARM_MULTIPLE`), so a long refusal is a handful of
 * facts, not one per bound; the cap is the bound on a pathological run, and `omitted` is what it hid.
 */
export const MAX_BUNDLE_STALL_FACTS = 20;

/**
 * The one line a reader and a log grep can act on when the three measured part populations do not agree.
 *
 * It is a fixed shape rather than prose because it is the run's delivery VERDICT: every number names the population it
 * counted, so the difference cannot be mistaken for a rounding of one of them. `missing` is the residual and is
 * REPORTED here - it is never what the reconciliation is computed from.
 */
export function describeDeliveryMismatch(parts) {
  return `delivery_mismatch:produced=${String(parts.produced)};presented=${String(parts.presented)};suppressed=${String(sumSuppressed(parts.suppressed))};missing=${String(parts.missing)}`;
}

/**
 * Every delivery record in a run's own log text.
 *
 * A line that does not parse is COUNTED rather than dropped: an account this module could not read is not an account
 * that agreed, and the caller has to be able to see that difference.
 */
export function readTurnDeliveryRecords(logText) {
  const records = [];
  let unparsable = 0;
  for (const line of String(logText ?? "").split("\n")) {
    if (!line.startsWith(TURN_DELIVERY_PREFIX)) continue;
    try {
      const record = JSON.parse(line.slice(TURN_DELIVERY_PREFIX.length));
      if (record === null || typeof record !== "object" || Array.isArray(record)) throw new Error("not_an_object");
      records.push(record);
    } catch {
      unparsable += 1;
    }
  }
  return Object.freeze({ records: Object.freeze(records), unparsable });
}

/**
 * What the run's log says about executions that stopped making progress, in the shape a bundle publishes.
 *
 * <p>
 * `facts` are the stall facts in arrival order; `omitted` counts the ones the cap hid, so a healthy run states `0`
 * rather than leaving the field out. `watched` and `evicted` are the pump's own reading carried on the LAST fact (how many
 * executions were timed, and how many the record's bound dropped while still running) - both `null` when nothing was
 * published, with `notMeasured` naming why. A zero there would be a claim that nothing was stuck, which is the one
 * answer this must never invent.
 * </p>
 */
export function readStallWatch(logText) {
  const facts = [];
  let published = 0;
  let unreadable = 0;
  for (const line of String(logText ?? "").split("\n")) {
    if (!line.startsWith(EXECUTION_STALL_PREFIX)) continue;
    let payload;
    try {
      payload = JSON.parse(line.slice(EXECUTION_STALL_PREFIX.length));
    } catch {
      unreadable += 1;
      continue;
    }
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      unreadable += 1;
      continue;
    }
    published += 1;
    if (facts.length < MAX_BUNDLE_STALL_FACTS) facts.push(Object.freeze(boundedStallFact(payload)));
  }
  const last = facts.at(-1);
  return Object.freeze({
    facts: Object.freeze(facts),
    omitted: published - facts.length,
    watched: last === undefined ? null : last.watched,
    evicted: last === undefined ? null : last.evicted,
    notMeasured:
      published > 0 ? null : unreadable > 0 ? "execution_stall_fact_unreadable" : "host_published_no_stall_fact",
    ...(unreadable === 0 ? {} : { unreadable }),
  });
}

/** The fields one stall fact publishes: identity, how long it has been silent, and what would release it. */
function boundedStallFact(payload) {
  return {
    atMs: numberOrNull(payload.atMs),
    executionId: typeof payload.executionId === "string" ? payload.executionId : null,
    actionId: typeof payload.actionId === "string" ? payload.actionId : null,
    elapsedMs: numberOrNull(payload.elapsedMs),
    lastFactKind: typeof payload.lastFactKind === "string" ? payload.lastFactKind : null,
    stallFactsSoFar: numberOrNull(payload.stallFactsSoFar),
    owner: typeof payload.owner === "string" ? payload.owner : null,
    endsOwnershipWith: typeof payload.endsOwnershipWith === "string" ? payload.endsOwnershipWith : null,
    ownershipAbsentReason: typeof payload.ownershipAbsentReason === "string" ? payload.ownershipAbsentReason : null,
    watched: numberOrNull(payload.watched),
    evicted: numberOrNull(payload.evicted),
  };
}

/** The fields one stale-world fact publishes: how old, which reading, and how many warnings it has had. */
export function readWorldStateStaleFacts(logText) {
  const facts = [];
  let published = 0;
  let unreadable = 0;
  for (const line of String(logText ?? "").split("\n")) {
    if (!line.startsWith(WORLD_STATE_STALE_PREFIX)) continue;
    let payload;
    try {
      payload = JSON.parse(line.slice(WORLD_STATE_STALE_PREFIX.length));
    } catch {
      unreadable += 1;
      continue;
    }
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      unreadable += 1;
      continue;
    }
    published += 1;
    if (facts.length < MAX_BUNDLE_STALL_FACTS) facts.push(Object.freeze(boundedWorldStateStaleFact(payload)));
  }
  return Object.freeze({
    facts: Object.freeze(facts),
    omitted: published - facts.length,
    // The same three zeroes the stall reading distinguishes, for the same reason: a run that published no stale fact and
    // a run whose stale facts could not be parsed are different answers about whether the world was ever re-read.
    notMeasured:
      published > 0
        ? null
        : unreadable > 0
          ? "world_state_stale_fact_unreadable"
          : "host_published_no_world_state_stale_fact",
    ...(unreadable === 0 ? {} : { unreadable }),
  });
}

function boundedWorldStateStaleFact(payload) {
  return {
    atMs: numberOrNull(payload.atMs),
    code: typeof payload.code === "string" ? payload.code : null,
    turns: numberOrNull(payload.turns),
    revision: numberOrNull(payload.revision),
    ageMs: numberOrNull(payload.ageMs),
    staleFactsSoFar: numberOrNull(payload.staleFactsSoFar),
  };
}

function numberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * HOW OFTEN SHE SPOKE: the two numbers a frequency claim needs, from the run's own pieces.
 *
 * <p>
 * WHY (measured 2026-11-18, `round73`). The audit of that run counted seven delivered bubbles in 252 s by hand, off
 * `run-progress.jsonl`, and the two facts it needed - one bubble every 36 s, and a 7-second gap between two of them -
 * existed in no artifact: `presentation.pieceCount` said `7` and the delivery account said `7`, so both were right and
 * neither could answer "how often did she talk". A frequency claim is not a count; it needs the span it happened over
 * and the shortest gap between two bubbles, and a reader who counts them has no way to say which window they counted.
 * </p>
 * <p>
 * POPULATION: every delivered bubble (`presentation.pieces`, which the presentation port counts where it commits).
 * `placedBubbles` says how many carry an absolute moment, because only those can produce a gap: a bundle that predates
 * `presentation-piece-time.mjs` carries `elapsedMs` against a turn start and has NO gap this can measure, and the three
 * zeroes are told apart - no bubble delivered, a window the run never recorded, and fewer than two bubbles placed on
 * the clock - rather than all three reading `0`.
 * </p>
 */
export function summarizeSpeechFrequency({ pieces, window, turns, spoke, lost, lostReasons }) {
  const list = Array.isArray(pieces) ? pieces : [];
  const placed = list.filter((piece) => numberOrNull(piece?.atMs) !== null);
  const bubbles = list.length;
  const startedAtMs = numberOrNull(window?.startedAtMs);
  const endedAtMs = numberOrNull(window?.endedAtMs);
  const spanMs = startedAtMs === null || endedAtMs === null || endedAtMs < startedAtMs ? null : endedAtMs - startedAtMs;
  let shortest = null;
  const gaps = [];
  for (let offset = 1; offset < placed.length; offset += 1) {
    const gapMs = placed[offset].atMs - placed[offset - 1].atMs;
    gaps.push(gapMs);
    if (shortest === null || gapMs < shortest.gapMs)
      shortest = { fromIndex: placed[offset - 1].index ?? offset - 1, toIndex: placed[offset].index ?? offset, gapMs };
  }
  // THE WHOLE POPULATION, NOT ONLY THE EXTREME. A cadence claim is about a run, and the shortest gap alone cannot tell a
  // metronome from one tight pair: the 2026-12-04 paired run published `shortestGapMs 2003` beside `medianGapMs 37745`
  // and `gaps 38`, and the pair was two answers to two player lines. The gate reads these numbers, so they have to be here.
  const sorted = [...gaps].sort((left, right) => left - right);
  const medianGapMs =
    sorted.length === 0
      ? null
      : sorted.length % 2 === 1
        ? sorted[(sorted.length - 1) / 2]
        : Math.round((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2);
  const notMeasured =
    bubbles === 0
      ? "run_presented_no_bubble"
      : spanMs === null
        ? "run_window_not_recorded"
        : placed.length < 2
          ? "fewer_than_two_bubbles_on_the_run_clock"
          : null;
  return Object.freeze({
    bubbles,
    placedBubbles: placed.length,
    turns: numberOrNull(turns),
    spoke: numberOrNull(spoke),
    lost: numberOrNull(lost),
    lostReasons: Object.freeze({ ...(lostReasons ?? {}) }),
    spanMs,
    oneEveryMs: spanMs === null || bubbles === 0 ? null : Math.round(spanMs / bubbles),
    shortestGapMs: shortest === null ? null : shortest.gapMs,
    shortestGap: shortest === null ? null : Object.freeze({ ...shortest }),
    gaps: gaps.length,
    gapsMs: Object.freeze([...gaps]),
    medianGapMs,
    notMeasured,
  });
}

/** Seconds to one decimal, without the trailing `.0` a whole number does not need: `36`, `7.1`. */
function seconds(ms) {
  return String(Math.round(ms / 100) / 10);
}

/**
 * The speech reading as the sentence the run prints for itself.
 *
 * The shape is the claim, in the order the claim is made: how many bubbles, over what span, one every how long, the
 * shortest gap between two of them, and how many turns produced them. A run that delivered nothing says `0` AND why -
 * an absent sentence would read as a run whose speech nobody measured.
 */
export function describeSpeechFrequency(speech) {
  if (speech === undefined || speech === null) return "speech not measured: the account carries no speech reading";
  if (speech.notMeasured === "run_presented_no_bubble")
    return "bubbles 0 · nothing was delivered, so there is no rate to report";
  const over = speech.spanMs === null ? `not measured (${String(speech.notMeasured)})` : `${seconds(speech.spanMs)} s`;
  const every = speech.oneEveryMs === null ? "not measured" : `${seconds(speech.oneEveryMs)} s`;
  const gap =
    speech.shortestGapMs === null
      ? `not measured (${String(speech.notMeasured)})`
      : `${seconds(speech.shortestGapMs)} s`;
  return `bubbles ${String(speech.bubbles)} over ${over} = one every ${every} · shortest gap ${gap} · turns ${String(speech.turns ?? "-")} · spoke ${String(speech.spoke ?? "-")} · lost ${String(speech.lost ?? "-")} ${formatReasons(speech.lostReasons)}`;
}

/** `{no_presentation_lease: 7}` as the account line spells it: a loss nobody can name is `{}`, not silence. */
function formatReasons(reasons) {
  const entries = Object.entries(reasons ?? {});
  if (entries.length === 0) return "{}";
  return `{${entries.map(([reason, count]) => `${reason}: ${String(count)}`).join(", ")}}`;
}

/**
 * The run-level account: both populations, each a partition, plus the one numbers the reader compares.
 *
 * `parts` is the assistant text the run produced, and it is reconciled from THREE populations that are each summed
 * from where they were measured: `produced` (Pi's own message stream, which `companion-loop.ts` counts),
 * `presented` (the projection's report of the parts it delivered) and `suppressed` (its report of the parts it
 * withheld, by reason). `missing` is the residual `produced - presented - suppressed` and it is REPORTED, never used
 * to balance the books: the identity that has to hold is `presented + suppressed === produced`, and a run whose three
 * numbers do not satisfy it is BLOCKED with `delivery_mismatch:...`.
 *
 * Why this is not pedantry: the previous version summed each turn's residual and kept the total as `unaccounted`, so two
 * turns that erred in opposite directions cancelled to zero and the account agreed with itself. A residual derived from
 * a total cannot disagree with that total, and an identity whose last term is computed from the difference is not an
 * identity. The per-turn check is therefore part of the gate, not a convenience: two totals can agree while every turn
 * behind them is wrong in a different direction, and `mismatchedTurns` is how many did.
 *
 * `bubbles` is the SAME account in the unit the player experienced. A bubble is one commit the surface made - a piece
 * of speech the player saw - and `presentation.pieceCount` is the runner's own count of those commits, so the two are
 * compared rather than derived from one another. `bubbles.accounted` sums what the Host named PER TURN, so a turn that
 * never printed its record cannot hide inside the total.
 *
 * `bubbles.perTurnMax` and `bubbles.overOne` are the cadence gate: ONE PROMPT TURN IS ONE BUBBLE. MEASURED 2026-11-11
 * (round46b, 15 minutes): 27 prompt turns, 55 assistant messages, 49 bubbles - 2.04 messages per turn - because every
 * assistant message was delivered as a reply of its own. A turn that presents two bubbles is BLOCKED by name, so the
 * defect cannot read as a busy companion nobody counted.
 *
 * `rollUp` names the many-to-one mapping that makes one bubble per turn possible: how many assistant messages carried
 * text, and into how many bubbles they went. `messages rolled up: 28 into 27` is a healthy run; the inverse is a turn
 * that spoke twice.
 *
 * `speech` is how often she talked, which no count answers: `pieces` and `window` are the delivered bubbles and the run
 * window, and `describeSpeechFrequency` prints them beside this account. The two readings are independent - a run can
 * keep one bubble per turn and still speak every seven seconds, which is exactly `round73`.
 */
export function summarizeDeliveryAccount({ records, bubblesProduced, unparsable = 0, pieces = [], window = null }) {
  const suppressed = {};
  let textParts = 0;
  let presented = 0;
  let accountedBubbles = 0;
  let messages = 0;
  let truncatedTurns = 0;
  let truncatedChars = 0;
  let mismatchedTurns = 0;
  let perTurnMax = 0;
  let spoke = 0;
  let lost = 0;
  const lostReasons = {};
  const overOne = [];
  for (const [index, record] of (records ?? []).entries()) {
    const turnParts = Number(record.textParts) || 0;
    const turnPresented = Number(record.presented) || 0;
    const turnSuppressed = sumSuppressed(record.suppressed);
    if (turnParts - turnPresented - turnSuppressed !== 0) mismatchedTurns += 1;
    textParts += turnParts;
    presented += turnPresented;
    for (const [reason, count] of Object.entries(record.suppressed ?? {}))
      suppressed[reason] = (suppressed[reason] ?? 0) + (Number(count) || 0);
    const bubbles = Number(record.bubbles) || 0;
    accountedBubbles += bubbles;
    // HOW MANY TURNS SPOKE, and how many composed bubbles nobody could present. `round42` is the shape: seventeen
    // deliveries of which three are `presented: 0` with `suppressed: {no_presentation_lease: 1}` - paid for in tokens and
    // thrown away. A cadence that ignores the losses measures half the problem, and a run that loses them would
    // otherwise read as quiet rather than broken.
    if (turnPresented > 0) spoke += 1;
    else if (turnParts > 0) {
      lost += 1;
      const reasons = Object.entries(turnSuppressedByReason(record));
      if (reasons.length === 0) lostReasons.unnamed = (lostReasons.unnamed ?? 0) + 1;
      for (const [reason, count] of reasons) lostReasons[reason] = (lostReasons[reason] ?? 0) + count;
    }
    perTurnMax = Math.max(perTurnMax, bubbles);
    // Named with the turn's own index and the messages it rolled up, so a reader knows WHICH turn spoke twice and what
    // it had to say: a bare count would leave them to bisect the run.
    if (bubbles > 1)
      overOne.push(
        Object.freeze({
          turn: index + 1,
          bubbles,
          messageIds: Object.freeze(Array.isArray(record.messages?.ids) ? record.messages.ids : []),
        }),
      );
    messages += Number(record.messages?.count) || 0;
    const turnTruncated = Number(record.bubble?.truncatedChars) || 0;
    if (turnTruncated > 0) {
      truncatedTurns += 1;
      truncatedChars += turnTruncated;
    }
  }
  const produced = Number(bubblesProduced) || 0;
  const unaccountedBubbles = produced - accountedBubbles;
  // WHICH ONES, when the totals disagree: the last `unaccounted` pieces on the delivered list, by their own index. A turn
  // record claims a bubble by existing; a piece past the last claim is one no record spoke for.
  const unattributed =
    unaccountedBubbles <= 0 || !Array.isArray(pieces)
      ? []
      : pieces
          .slice(Math.max(0, pieces.length - unaccountedBubbles))
          .map((piece, offset) => (typeof piece?.index === "number" ? piece.index : offset))
          .slice(0, 40);
  const missingParts = textParts - presented - sumSuppressed(suppressed);
  // Three zeroes, told apart. Nothing was presented and no turn had anything to deliver: a real state, named, and not
  // the same answer as an account that failed to add up.
  const nothingPresented = produced === 0 && (records ?? []).length === 0;
  const blocked = nothingPresented
    ? null
    : unparsable > 0
      ? "delivery_account_unreadable"
      : (records ?? []).length === 0
        ? "delivery_account_absent"
        : missingParts !== 0 || mismatchedTurns > 0
          ? "delivery_account_parts_do_not_add_up"
          : unaccountedBubbles !== 0
            ? "delivery_account_unaccounted_pieces"
            : overOne.length > 0
              ? "bubble_per_turn_over_one"
              : null;
  return Object.freeze({
    turns: (records ?? []).length,
    unreadableTurns: unparsable,
    nothingPresented,
    parts: Object.freeze({
      produced: textParts,
      presented,
      suppressed: Object.freeze(suppressed),
      missing: missingParts,
      mismatchedTurns,
    }),
    bubbles: Object.freeze({
      produced,
      accounted: accountedBubbles,
      unaccounted: unaccountedBubbles,
      unattributedIndexes: Object.freeze(unattributed),
      turns: (records ?? []).length,
      perTurnMax,
      // A turn that carried text is a turn that spoke; a turn that carried text and delivered none of it is a LOSS,
      // with the reason the projection gave. Both count turns, so `spoke + lost` is not the population - a turn that
      // carried nothing is neither.
      spoke,
      lost,
      lostReasons: Object.freeze(lostReasons),
      overOne: Object.freeze(overOne),
      truncatedTurns,
      truncatedChars,
    }),
    rollUp: Object.freeze({ messages, bubbles: accountedBubbles }),
    // The cadence in the other unit: `bubbles.perTurnMax` asks how many a TURN carried, `speech` asks how far apart
    // they were, and neither is derivable from the other.
    speech: summarizeSpeechFrequency({
      pieces,
      window,
      turns: (records ?? []).length,
      spoke,
      lost,
      lostReasons: Object.freeze(lostReasons),
    }),
    blocked,
  });
}

/** One line a reader (and every log grep) can act on: the two accounts, and the verdict.
 *
 * When the parts do not add up the line carries the two facts the reader needs to tell the shapes apart - how many TURNS
disagreed with their own numbers, and the run's `delivery_mismatch:produced=…;presented=…;suppressed=…;missing=…`. Both
 * are named where the account is printed, so the failure is in the log beside the account that produced it rather than
 * only in a verdict field somebody has to open the bundle to read.
 */
export function describeDeliveryAccount(account) {
  const { parts, bubbles } = account;
  const verdict =
    account.blocked === null ? (account.nothingPresented ? "nothing presented" : "reconciled") : account.blocked;
  const mismatched = parts.mismatchedTurns > 0 ? ` · turns mismatched ${parts.mismatchedTurns}` : "";
  const mismatch = parts.missing === 0 && parts.mismatchedTurns === 0 ? "" : ` · ${describeDeliveryMismatch(parts)}`;
  // The cadence sentence is the gate's own reading, in the unit the player experiences: how many turns were examined, how
  // many bubbles they produced, and the worst one. `messages rolled up` states the many-to-one mapping beside it, because
  // one bubble per turn is only legitimate while the mapping is many-to-one - and the count of truncations says when the
  // turning itself overshot the bubble.
  const cadence = `turns examined ${bubbles.turns} · bubbles ${bubbles.accounted} · per-turn max ${bubbles.perTurnMax} · messages rolled up: ${account.rollUp.messages} into ${account.rollUp.bubbles}`;
  const truncated =
    bubbles.truncatedTurns > 0
      ? ` · bubbles truncated ${bubbles.truncatedTurns} (chars ${bubbles.truncatedChars})`
      : "";
  const over =
    bubbles.overOne.length === 0
      ? ""
      : ` · ${bubbles.overOne
          .map(
            (turn) =>
              `bubble_per_turn_over_one:turn#${String(turn.turn)}:${String(turn.bubbles)}:${turn.messageIds.join(",") || "-"}`,
          )
          .join(" ")}`;
  return `bubbles produced ${bubbles.produced} · accounted ${bubbles.accounted} · unaccounted ${bubbles.unaccounted} · parts produced ${parts.produced} · presented ${parts.presented} · suppressed ${sumSuppressed(parts.suppressed)} · missing ${parts.missing}${mismatched} · ${cadence}${truncated} · ${verdict}${over}${mismatch} · ${describeSpeechFrequency(account.speech)}`;
}

/** The rung clause: a run whose own commitment count disagrees with its account is not a passed run. */
export function deliveryAccountClause(account) {
  // An account that could not be read is not an account that agreed: a missing one blocks by name rather than throwing
  // inside the verdict or, worse, passing because there was nothing to compare.
  if (account === undefined || account === null)
    return Object.freeze({
      id: "delivery_account",
      passed: false,
      reasonCode: "delivery_account_absent",
    });
  return Object.freeze({
    id: "delivery_account",
    passed: account.blocked === null,
    reasonCode: account.blocked ?? "delivery_account_reconciled",
  });
}

/**
 * The same invariant, asked of a bundle that was already written.
 *
 * A bundle that predates the fields is BLOCKED rather than passed: the question this gate asks ("do the committed
 * bubbles and the account agree, and was one turn one bubble?") cannot be answered from it, and a check whose
 * population is empty must not agree with itself.
 */
export function assessBundleDeliveryAccount(bundle) {
  const presentation = bundle?.presentation;
  if (presentation === undefined || presentation === null)
    return Object.freeze({ ok: false, code: "delivery_account_bundle_without_presentation" });
  const account = presentation.deliveryAccount;
  if (account === undefined || account === null) return Object.freeze({ ok: false, code: "delivery_account_absent" });
  const bubbles = account.bubbles;
  if (bubbles === undefined || bubbles === null)
    return Object.freeze({ ok: false, code: "delivery_account_bubbles_absent" });
  const produced = Number(presentation.pieceCount);
  if (Number.isFinite(produced) && produced !== Number(bubbles.produced))
    return Object.freeze({
      ok: false,
      code: "delivery_account_pieces_produced_disagrees",
      detail: `presentation.pieceCount ${String(presentation.pieceCount)} · account ${String(bubbles.produced)}`,
    });
  if (Number(bubbles.accounted) + Number(bubbles.unaccounted) !== Number(bubbles.produced))
    return Object.freeze({
      ok: false,
      code: "delivery_account_sum_does_not_hold",
      detail: `produced ${String(bubbles.produced)} · accounted ${String(bubbles.accounted)} + unaccounted ${String(bubbles.unaccounted)}`,
    });
  const parts = account.parts ?? {};
  if (Number(parts.presented) + sumSuppressed(parts.suppressed) !== Number(parts.produced))
    return Object.freeze({
      ok: false,
      code: "delivery_account_parts_do_not_add_up",
      detail: describeDeliveryMismatch({
        ...parts,
        missing: Number(parts.produced) - Number(parts.presented) - sumSuppressed(parts.suppressed),
      }),
    });
  if (typeof account.blocked === "string" && account.blocked.length > 0)
    return Object.freeze({
      ok: false,
      code: account.blocked,
      detail: describeDeliveryAccount(account),
    });
  return Object.freeze({ ok: true, code: "delivery_account_reconciled", detail: describeDeliveryAccount(account) });
}

function sumSuppressed(suppressed) {
  return Object.values(suppressed ?? {}).reduce((total, count) => total + (Number(count) || 0), 0);
}

/** A turn's withheld parts by reason, as whole numbers: a malformed count is not a reason to lose the reason. */
function turnSuppressedByReason(record) {
  const byReason = {};
  for (const [reason, count] of Object.entries(record?.suppressed ?? {})) {
    const value = Number(count) || 0;
    if (value > 0) byReason[reason] = value;
  }
  return byReason;
}
