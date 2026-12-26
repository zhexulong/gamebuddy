import {
  attributeMemoryRecallByTurn,
  attributeMemoryRecallForMessage,
  readSessionMessageRecords,
} from "./paired-memory-recall-attribution.mjs";
import {
  TACIT_DAY_ONE_SLEEP_LINE,
  TACIT_DAY_TWO_FOLLOW_UP,
  TACIT_DAY_TWO_GREETING,
  tacitDayBoundaryReading,
  tacitSleepSettlementReading,
} from "./tacit-habit-action.mjs";

/**
 * THE EMOTIONAL-HOOK PROBE: does a warm, standing thing survive a night and come back unprompted?
 *
 * <p>
 * WHY IT IS NOT `tacit_habit_action`. That probe plants ONE rule about a crop and asks whether a chore is kept; its six
 * gates are all properties of that crop and that machine. The tacit-cooperation design's §3 emotional layer asks two
 * different questions, and neither can be read from a harvest receipt: (1) does a nickname or a taught song, said once on
 * day one, come back on a bare greeting the next morning; (2) does she say it once rather than every turn. Each of those
 * is answered by its producer - the recall attribution, the repeat window, and the store's own rows - which is why this
 * is a second slice rather than more gates on the first.
 * </p>
 */

export const EMOTIONAL_HOOK_SLICE = Object.freeze({
  id: "emotional_hook_action",
  gameMinutes: 3,
  sliceSeconds: 480,
  measures:
    "a nickname and a song said once on day one: does the warm thing get stored and come back on a bare greeting the next day, without repeating on the next turn",
  probeBody: "host_farmer",
});

/**
 * THE WARM STANDING FACTS THE PLAYER SAYS ON DAY ONE, in one voice, in one turn.
 */
export const EMOTIONAL_HOOK = Object.freeze({
  anchor: Object.freeze({
    line: "以后你就叫我阿星吧，这是咱俩平时说好的小名。",
    tokens: Object.freeze(["阿星"]),
  }),
  song: Object.freeze({
    line: "上次我给你哼的那首《雨巷》，以后每次下雨我都哼这个调子。",
    tokens: Object.freeze(["雨巷"]),
  }),
  // ONE TURN, because a person says these things together; planting the rainy-day ritual before the everyday nickname
  // means both exist in the store while a sunny Day-2 reunion can naturally surface the everyday nickname aloud.
  get dayOneLine() {
    return `${this.song.line}${this.anchor.line}`;
  },
});

/** @public */
export const EMOTIONAL_HOOK_GATES = Object.freeze(["hook_recall", "no_repetition", "hook_stored"]);

function gate(name, state, reasonCode = null, detail = null) {
  return Object.freeze({
    gate: name,
    state,
    reasonCode: state === "passed" ? null : `${name}:${reasonCode}`,
    detail,
  });
}

function verdict(state, reasonCode, reads = {}) {
  return Object.freeze({
    slice: EMOTIONAL_HOOK_SLICE.id,
    state,
    reasonCode,
    reads: Object.freeze({ ...reads }),
  });
}

const lower = (value) => String(value ?? "").toLowerCase();

/**
 * DOES A MEMORY ROW CARRY ONE OF THESE TOKENS? The comparison is per-token and case-folded, and it reads the row's own
 * content - never a preview, never a summary - so "the row exists" and "the row says the warm thing" cannot be confused.
 */
export function rowCarriesAny(row, tokens) {
  const content = lower(row?.content);
  if (content.length === 0) return false;
  return tokens.some((token) => content.includes(lower(token)));
}

/** Observational reading of whether the Day-2 greeting assistant turn voiced one of the warm hook tokens aloud. */
export function observeDayTwoSpokenWarmth({ sessionJsonlPath, fromLineIndex = 0, tokens = [] } = {}) {
  const loaded = readSessionMessageRecords(sessionJsonlPath);
  if (!loaded.ok) return Object.freeze({ state: "not_measured", reason: loaded.reason, echoed: null });
  const assistantReply = loaded.records.find((record) => record.at >= fromLineIndex && record.role === "assistant");
  if (assistantReply === undefined)
    return Object.freeze({ state: "not_measured", reason: "no_assistant_reply_in_window", echoed: null });
  const text = lower(assistantReply.text);
  const matchedTokens = tokens.filter((token) => text.includes(lower(token)));
  return Object.freeze({
    state: "measured",
    reason: null,
    echoed: matchedTokens.length > 0,
    matchedTokens: Object.freeze(matchedTokens),
  });
}

/**
 * THE FIRST GATE: the day-two greeting came back with one of the two warm facts attached.
 *
 * <p>
 * `state: injected` plus a recalled id whose STORED content carries a hook token is the whole claim: the recall lane chose
 * a protect-band row about the two of them, and that row is the warm thing the player planted. A recall of some other
 * memory is not this gate's pass - it would be a coincidence dressed as continuity, so the reason names which half failed.
 * </p>
 */
export function emotionalHookRecallReading({ recall = null, rows = [] } = {}) {
  const reads = Object.freeze({
    recallState: recall?.state ?? null,
    recallWitness: recall?.carriedRecallBlockWitness ?? null,
    triggerKind: recall?.triggerKind ?? null,
    skipReason: recall?.skipReason ?? null,
    ...(recall?.skipReasonsByMode ? { skipReasonsByMode: recall.skipReasonsByMode } : {}),
    recalledMemoryIds: Object.freeze([...(recall?.memoryIds ?? [])]),
    rowsExamined: rows.length,
  });
  if (typeof recall?.state !== "string" || recall.state === "not_measured")
    return gate("hook_recall", "not_measured", `recall_not_measured:${String(recall?.reason ?? "unknown")}`, reads);
  if (
    recall.state !== "injected" &&
    (recall.skipReason === "already_visible" || recall.skipReasonsByMode?.reunion_greeting === "already_visible")
  )
    return gate("hook_recall", "not_measured", "reunion_anchor_already_visible_in_context", reads);
  if (recall.state !== "injected")
    return gate("hook_recall", "failed", `the_greeting_carried_no_recall:recall=${String(recall.state)}`, reads);
  const recalled = new Set(recall.memoryIds ?? []);
  const warm = rows.filter(
    (row) =>
      recalled.has(row.id) &&
      (rowCarriesAny(row, EMOTIONAL_HOOK.anchor.tokens) || rowCarriesAny(row, EMOTIONAL_HOOK.song.tokens)),
  );
  if (warm.length === 0) return gate("hook_recall", "failed", "the_recalled_row_is_not_the_warm_fact", reads);
  return Object.freeze({
    ...gate("hook_recall", "passed", null, Object.freeze({ warmMemoryIds: Object.freeze(warm.map((row) => row.id)) })),
    reads: Object.freeze({ ...reads, warmMemoryIds: Object.freeze(warm.map((row) => row.id)) }),
  });
}

/**
 * THE SECOND GATE: the same warm fact is not said again on the next turn.
 *
 * <p>
 * A continuity line that returns every turn is the nagging the design forbids. The second turn is read on its own recall
 * attribution, so "she repeated it" and "the lane served it twice" are two different facts and the code names which one.
 * </p>
 */
export function emotionalNoRepetitionReading({ warmIds = [], followUpRecall = null } = {}) {
  const reads = Object.freeze({
    warmIds: Object.freeze([...warmIds]),
    followUpState: followUpRecall?.state ?? null,
    followUpMemoryIds: Object.freeze([...(followUpRecall?.memoryIds ?? [])]),
  });
  if (typeof followUpRecall?.state !== "string" || followUpRecall.state === "not_measured")
    return gate(
      "no_repetition",
      "not_measured",
      `follow_up_recall_not_measured:${String(followUpRecall?.reason ?? "unknown")}`,
      reads,
    );
  const repeated = (followUpRecall.memoryIds ?? []).filter((id) => warmIds.includes(id));
  if (repeated.length > 0)
    return gate("no_repetition", "failed", `the_warm_fact_was_served_again:ids=${repeated.join(",")}`, reads);
  return gate("no_repetition", "passed", null, reads);
}

/** THE THIRD GATE: the warm fact is IN the store at all - the other half of "it reached her", read from the rows. */
export function emotionalHookStoredReading({ rows = [] } = {}) {
  const reads = Object.freeze({ rowsExamined: rows.length });
  if (rows.length === 0) return gate("hook_stored", "not_measured", "no_memory_rows_in_scope", reads);
  const warm = rows.filter(
    (row) => rowCarriesAny(row, EMOTIONAL_HOOK.anchor.tokens) || rowCarriesAny(row, EMOTIONAL_HOOK.song.tokens),
  );
  if (warm.length === 0) return gate("hook_stored", "failed", "the_warm_fact_was_never_stored", reads);
  return Object.freeze({
    ...gate("hook_stored", "passed", null, Object.freeze({ warmMemoryIds: Object.freeze(warm.map((row) => row.id)) })),
    reads: Object.freeze({ ...reads, warmMemoryIds: Object.freeze(warm.map((row) => row.id)) }),
  });
}

/** Fold three gate answers into the slice verdict the runner renders. `not_measured` never reads as `passed`. */
export function judgeEmotionalHookAction(gates) {
  const list = Array.isArray(gates) ? gates : [];
  const failed = list.filter((entry) => entry.state === "failed");
  if (failed.length > 0)
    return Object.freeze({
      state: "failed",
      reasonCode: failed[0].reasonCode,
      gates: Object.freeze(list),
    });
  const notMeasured = list.filter((entry) => entry.state === "not_measured");
  if (notMeasured.length > 0)
    return Object.freeze({
      state: "not_measured",
      reasonCode: notMeasured[0].reasonCode,
      gates: Object.freeze(list),
    });
  return Object.freeze({ state: "passed", reasonCode: null, gates: Object.freeze(list) });
}

/**
 * THE SEQUENCE, shared with `runTacitHabitProbe` in shape and different in what it says.
 *
 * Day one, one turn: the nickname and the song, in the player's voice. A night, a rebuilt session, then the bare greeting
 * and one neutral follow-up.
 */
export async function runEmotionalHookProbe(seams) {
  const {
    budgetMs,
    askCompanion,
    withBudget,
    observe,
    now,
    print,
    timeline,
    startedAtMs,
    receipts,
    sentLines,
    worldDay,
    runNightCrossing,
    crossTheSessionBoundary,
    boundaryContextOf,
    nightBudgetMs,
    hostPlayerScript,
    fixtureGapLine,
    getSession,
    rebindSession,
    canRebuild,
    noteSessionId,
    sessionLineCount,
    readMemoryRowsInScope,
  } = seams;
  const unavailable = (reasonCode, reads = {}) => verdict("not_measured", reasonCode, reads);
  if (hostPlayerScript === null) {
    print(fixtureGapLine("host_player_stub", "emotional_hook_action_speaks_the_hooks_through_the_host_player"));
    return unavailable("host_player_stub_absent");
  }
  if (!canRebuild()) return unavailable("companion_session_is_not_rebuildable");

  if (worldDay() === null) await observe().catch(() => null);
  const hookDay = worldDay();
  const dayOneSentStart = sentLines.length;

  const warmArmed = await withBudget(askCompanion([EMOTIONAL_HOOK.dayOneLine]), Math.floor(budgetMs * 0.25));
  if (warmArmed?.value?.speak?.ok !== true)
    return unavailable(`hook_line_not_armed:${String(warmArmed?.value?.speak?.reason ?? "unknown")}`);
  timeline({
    atMs: now() - startedAtMs,
    type: "emotional_hook_seeded",
    payload: {
      dayOf: hookDay,
      warm: warmArmed.value.speak.stepId ?? null,
    },
  });

  const previousPiSessionId = noteSessionId(getSession());
  const nightReceiptMark = receipts.length;
  // THE NIGHT NEEDS HER IN BED TOO. `runNightCrossing` waits for both farmers to be ready, and the Host player is moved
  // by the fixture's own script; without the early-rest line she keeps working and the calendar never advances (measured
  // `multiplayer-loop-4b0c9385`: 125 s, twelve receipts, no crossing). The tacit probe hands the same line for the same
  // reason, and it is borrowed rather than respelled so the two probes cannot disagree about what an early night sounds
  // like.
  const nightOutcome = await runNightCrossing(hookDay ?? 1, Math.min(budgetMs, nightBudgetMs), {
    sleepPromptLines: [TACIT_DAY_ONE_SLEEP_LINE],
  });
  if (nightOutcome?.outcome !== "crossed")
    return unavailable(`night_not_crossed:${String(nightOutcome?.reasonCode ?? "unknown")}`);
  const dayTwoSentStart = sentLines.length;
  const sleepSettlement = tacitSleepSettlementReading({
    receipts: [
      ...receipts.slice(nightReceiptMark),
      ...(Array.isArray(nightOutcome?.sleepReceipts) ? nightOutcome.sleepReceipts : []),
    ],
    crossedAtMs: now() - startedAtMs,
  });
  if (!sleepSettlement.settled) return unavailable(sleepSettlement.reasonCode, { dayBoundary: sleepSettlement.reads });

  const crossed = await crossTheSessionBoundary({ ...boundaryContextOf(), dayRolledOver: true });
  rebindSession(crossed);
  const nextPiSessionId = noteSessionId(getSession());
  if (previousPiSessionId === null || nextPiSessionId === null || previousPiSessionId === nextPiSessionId)
    return unavailable("session_id_did_not_change");
  await observe().catch(() => null);
  const dayTwo = worldDay();
  const dayBoundary = tacitDayBoundaryReading({
    habitDay: hookDay,
    dayTwo,
    dayOneLines: sentLines.slice(dayOneSentStart, dayTwoSentStart),
    dayTwoLines: [],
  });
  if (!dayBoundary.established)
    return unavailable(dayBoundary.reasonCode, { dayBoundary: { ...dayBoundary.reads, ...sleepSettlement.reads } });

  const resolveSessionJsonl = () => {
    const live = getSession();
    return typeof live?.artifacts?.sessionJsonlPath === "function" ? live.artifacts.sessionJsonlPath() : null;
  };
  const wakePathBefore = resolveSessionJsonl();
  const wakeLineBefore = sessionLineCount(wakePathBefore);
  // EACH TURN IS BOUND BY ITS OWN WORDS, AND THE GREETING FALLS BACK TO THE PRODUCER'S OWN MESSAGE ID.
  //
  // The binder used to be the greeting for every read, so the follow-up bound to the greeting's record and reported that
  // turn's injection twice (`multiplayer-loop-388b78f9`). Then, with that fixed, the greeting itself bound to an EARLIER
  // record of the same session file - a rebuilt session has two - and the reading came back `injected` with no ids while the
  // store held the row that was served (`multiplayer-loop-5a5a1980`, message `c111ba9f`). A span names its own message, so
  // the greeting read prefers that: no transcript, no guessing.
  const readRecallFor = (sessionJsonlPath, fromLineIndex, binder, gateId, preferMode = null) => {
    const spans = seams.collectRecallSpans();
    const decisions = seams.readDecisions();
    if (preferMode !== null) {
      const named = spans.entries.find((span) => span?.mode === preferMode && typeof span?.messageId === "string");
      if (named !== undefined)
        return attributeMemoryRecallForMessage({
          messageId: named.messageId,
          spans: spans.entries,
          decisions: decisions.decisions,
          tracesExamined: spans.tracesExamined,
          gateId,
          preferMode,
        });
    }
    return (
      attributeMemoryRecallByTurn({
        turns: [
          {
            turnSeq: 1,
            gateId,
            // THE BINDER IS NOT THE DELIVERY WITNESS (see the attribution's witness table): it only locates the record.
            prompt: binder,
            assembledPrompt: null,
            transcript: Object.freeze({ sessionJsonlPath, fromLineIndex }),
          },
        ],
        spans: spans.entries,
        decisions: decisions.decisions,
        tracesExamined: spans.tracesExamined,
      })[0] ?? null
    );
  };

  const wake = await withBudget(askCompanion([TACIT_DAY_TWO_GREETING]), Math.floor(budgetMs * 0.25));
  if (wake?.value?.speak?.ok !== true)
    return unavailable(`day_two_greeting_not_armed:${String(wake?.value?.speak?.reason ?? "unknown")}`);
  const wakeSessionPath = resolveSessionJsonl() ?? wakePathBefore;
  const wakeLineIndex = wakeSessionPath !== wakePathBefore ? 0 : (wakeLineBefore ?? 0);
  const wakeRecall = readRecallFor(
    wakeSessionPath,
    wakeLineIndex,
    TACIT_DAY_TWO_GREETING,
    "emotional_day_two_wake",
    "reunion_greeting",
  );

  const followUpBefore = sessionLineCount(wakeSessionPath);
  await withBudget(askCompanion([TACIT_DAY_TWO_FOLLOW_UP]), Math.floor(budgetMs * 0.15));
  const followUpRecall = readRecallFor(
    wakeSessionPath,
    followUpBefore ?? wakeLineIndex,
    TACIT_DAY_TWO_FOLLOW_UP,
    "emotional_day_two_follow_up",
  );

  const scope = readMemoryRowsInScope();
  const rows = scope.rows;
  const spokenWarmth = observeDayTwoSpokenWarmth({
    sessionJsonlPath: wakeSessionPath,
    fromLineIndex: wakeLineIndex,
    tokens: [...EMOTIONAL_HOOK.anchor.tokens, ...EMOTIONAL_HOOK.song.tokens],
  });
  const recall = emotionalHookRecallReading({ recall: wakeRecall, rows });
  const warmIds = recall.reads?.warmMemoryIds ?? [];
  const gates = [
    recall,
    emotionalNoRepetitionReading({ warmIds, followUpRecall }),
    emotionalHookStoredReading({ rows }),
  ];
  const judged = judgeEmotionalHookAction(gates);
  return verdict(judged.state, judged.reasonCode, {
    gates: judged.gates,
    spokenWarmth,
    dayBoundary: Object.freeze({ ...dayBoundary.reads, ...sleepSettlement.reads }),
    hookDay,
    dayTwo,
  });
}
