import { assessCompanionBehaviourRubric } from "./companion-behaviour-rubric.mjs";

const CJK_CHAR = /[\u3400-\u9fff]/u;
const ASCII_WORD = /[a-zA-Z]{4,}/u;
const OPEN_QUESTION_OR_HOOK =
  /[?？]|(好奇|奇怪|怪了|咋回事|哪去了|去哪了|先留着|莫非|难道|怎么没|人呢|不在家|跑哪|到底|头疼|悬了)/u;
const PREDICTION_ERROR_SURPRISE =
  /(咦|居然|竟然|扑了个?空|柜台.{0,4}空|店里.{0,4}空|连根.{0,4}都没有|卡死|堵死|见底了)/u;

/**
 * Parses `thinking` blocks from a Pi session JSONL string and counts language distribution.
 * Never guesses: returns `total: 0` when no thinking blocks were recorded.
 */
export function classifyThinkingLanguages(sessionRaw) {
  if (typeof sessionRaw !== "string" || sessionRaw.trim().length === 0) {
    return Object.freeze({
      state: "not_measured",
      reason: "session_empty",
      total: 0,
      zh: 0,
      en: 0,
      mixed: 0,
      zhShare: null,
    });
  }
  let zh = 0;
  let en = 0;
  let mixed = 0;
  let unparsedLines = 0;
  for (const line of sessionRaw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let record;
    try {
      record = JSON.parse(trimmed);
    } catch {
      unparsedLines += 1;
      continue;
    }
    const msg = record?.message ?? record;
    if (msg?.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (part?.type !== "thinking" || typeof part.thinking !== "string" || !part.thinking.trim()) continue;
      const hasZh = CJK_CHAR.test(part.thinking);
      const hasEn = ASCII_WORD.test(part.thinking);
      if (hasZh && hasEn) mixed += 1;
      else if (hasZh) zh += 1;
      else en += 1;
    }
  }
  const total = zh + en + mixed;
  return Object.freeze({
    state: total === 0 ? "not_measured" : "measured",
    reason: total === 0 ? "no_thinking_blocks" : null,
    total,
    zh,
    en,
    mixed,
    zhShare: total === 0 ? null : Number((zh / total).toFixed(4)),
    unparsedLines,
  });
}

/**
 * Classifies one spoken turn for open-loop curiosity / prediction-error surprise vs pure status closure.
 */
export function inspectUtteranceNarrativeSignals(text) {
  const trimmed = String(text ?? "").trim();
  const charCount = [...trimmed].length;
  if (charCount === 0) {
    return Object.freeze({
      empty: true,
      charCount: 0,
      hasOpenHook: false,
      hasSurprise: false,
      reasons: Object.freeze([]),
    });
  }
  const reasons = [];
  const hasQuestionHook = OPEN_QUESTION_OR_HOOK.test(trimmed);
  const hasSurprise = PREDICTION_ERROR_SURPRISE.test(trimmed);
  if (hasQuestionHook) reasons.push("open_question_or_hook");
  if (hasSurprise) reasons.push("prediction_error_surprise");
  return Object.freeze({
    empty: false,
    charCount,
    hasOpenHook: reasons.length > 0,
    hasSurprise,
    reasons: Object.freeze(reasons),
  });
}

function readLedgerRowValue(memoryLedger, rowId) {
  const rows = Array.isArray(memoryLedger?.rows) ? memoryLedger.rows : [];
  const row = rows.find((entry) => entry?.id === rowId);
  if (!row) return null;
  if (row.status === "not_measured" || row.value === undefined) return null;
  return row.value;
}

/**
 * Summarizes narrative, cognitive, memory, and co-presence telemetry from a paired run report
 * and (optionally) its raw session JSONL. Keeps missing sources explicitly `not_measured`.
 */
export function summarizePairedNarrative(report, sessionRaw = null) {
  if (!report || typeof report !== "object") {
    return Object.freeze({ state: "not_measured", reason: "report_missing" });
  }
  const readings = report.readings ?? {};
  const accounts = readings.accounts ?? {};
  const speechFrequency = readings.speechFrequency ?? accounts.speechFrequency ?? {};
  const pieces = Array.isArray(accounts.pieces) ? accounts.pieces : [];
  const turns = pieces.map((piece, index) => ({
    turnId: `paired_${index}`,
    text: String(piece?.text ?? ""),
    observedEvents: [],
  }));

  const thinkLanguages = classifyThinkingLanguages(sessionRaw);

  const memoryLedger = report.memoryLedger ?? null;
  const memoryActivity = memoryLedger
    ? Object.freeze({
        state: "measured",
        historianRuns: readLedgerRowValue(memoryLedger, "historian_runs"),
        chaptersSealed: readLedgerRowValue(memoryLedger, "chapters_sealed"),
        memoriesPromoted: readLedgerRowValue(memoryLedger, "memories_promoted"),
        readerCalls: readLedgerRowValue(memoryLedger, "reader_calls"),
        notes: readLedgerRowValue(memoryLedger, "notes"),
        primers: readLedgerRowValue(memoryLedger, "primers"),
        dreamRuns: readLedgerRowValue(memoryLedger, "dream_runs"),
        cacheReadShare: readLedgerRowValue(memoryLedger, "cache_read_share"),
      })
    : Object.freeze({ state: "not_measured", reason: "memory_ledger_missing" });

  const actionBreadth = readings.actionBreadth ?? null;
  const perAction = Array.isArray(actionBreadth?.perAction) ? actionBreadth.perAction : [];
  const npcSocialRow = perAction.find((row) => row?.actionId === "talk_to_npc" || row?.family === "npc_social");
  const npcSocialExecutions = perAction
    .filter((row) => row?.family === "npc_social")
    .reduce((sum, row) => sum + Number(row?.executions ?? 0), 0);
  const overlapShare = report.multiplayer?.concurrentOnTheGameClock?.overlapShare ?? null;

  const presenceAndBreadth = Object.freeze({
    state: actionBreadth || overlapShare !== null ? "measured" : "not_measured",
    overlapShare,
    actionCoverage: actionBreadth?.coverage ?? null,
    familiesTouched: actionBreadth?.families ?? null,
    totalExecutions: actionBreadth?.executions ?? report.counts?.receipts ?? null,
    npcSocialExecutions: actionBreadth ? (npcSocialRow ? npcSocialExecutions : 0) : null,
    missedBaselineFamilies: Array.isArray(actionBreadth?.baselineMissedFamilies)
      ? actionBreadth.baselineMissedFamilies
      : [],
  });

  let spokenSignals;
  if (pieces.length === 0) {
    spokenSignals = Object.freeze({ state: "not_measured", reason: "no_spoken_pieces", examined: 0 });
  } else {
    const rubric = assessCompanionBehaviourRubric({ turns, locale: "zh-CN" });
    const perTurn = turns.map((turn) => inspectUtteranceNarrativeSignals(turn.text));
    const spokenNonEmpty = perTurn.filter((entry) => !entry.empty);
    const openHooks = spokenNonEmpty.filter((entry) => entry.hasOpenHook).length;
    const surpriseTurns = spokenNonEmpty.filter((entry) => entry.hasSurprise).length;
    const over120Count = spokenNonEmpty.filter((entry) => entry.charCount > 120).length;
    const maxChars = spokenNonEmpty.reduce((max, entry) => Math.max(max, entry.charCount), 0);
    spokenSignals = Object.freeze({
      state: "measured",
      examined: spokenNonEmpty.length,
      openHookCount: openHooks,
      openHookShare: spokenNonEmpty.length === 0 ? 0 : Number((openHooks / spokenNonEmpty.length).toFixed(4)),
      surpriseTurnCount: surpriseTurns,
      over120Count,
      maxChars,
      rubricBroken: rubric.verdict.broken,
      decisionHandoffFindings: rubric.findings.filter((f) => f.obligation === "no_decision_handoff").length,
      machineTokenLeakFindings: rubric.findings.filter((f) => f.obligation === "no_machine_token_leak").length,
      oocFindings: rubric.findings.filter((f) => f.obligation === "no_ooc_meta_reference").length,
      internalRefFindings: rubric.findings.filter((f) => f.obligation === "no_internal_self_reference").length,
    });
  }

  return Object.freeze({
    state: "measured",
    timing: Object.freeze({
      firstPieceTtfbMs: accounts.firstPieceTtfbMs ?? null,
      bubbleCount: speechFrequency.bubbles ?? pieces.length,
      spanMs: speechFrequency.spanMs ?? null,
      oneEveryMs: speechFrequency.oneEveryMs ?? null,
      shortestGapMs: speechFrequency.shortestGapMs ?? null,
    }),
    thinkLanguages,
    memoryActivity,
    presenceAndBreadth,
    spokenSignals,
  });
}
