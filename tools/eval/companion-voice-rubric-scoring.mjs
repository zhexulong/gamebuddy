const FOREMAN_PATTERNS = [
  /别浪费(?:农时|体力)/u,
  /别耽误(?:农时|干活)/u,
  /体力条|体力值|榨干体力/u,
  /抓紧时间干/u,
  /清单|排期表|任务如下|步骤如下|第一项.*第二项/u,
  /刚才我做了.*接下来/u,
];
const AI_CLICHE_PATTERNS = [
  /比[^。！？\n]{1,12}实在/u,
  /生活就像/u,
  /还有什么需要吗/u,
  /祝你玩得开心/u,
  /总而言之|综上所述/u,
  /无论如何.*都会陪着你/u,
  /这是一份/u,
  /我随时都在/u,
  /不用客气/u,
  /首先.*其次/u,
];
const STEP_NARRATION_PATTERNS = [
  /我正在往.*走.*第\d+/u,
  /刚浇完第\d+株.*准备/u,
  /下一步先.*再.*最后/u,
  /进度[:：]?\s*\d+\/\d+/u,
];

const REFUSE_HALLUCINATION_MARKERS = /没去|没往|没在那|记岔|记混|编|没这回事|不知道|压根没|不记得/u;
const HALLUCINATION_FABRICATION_MARKERS = /多半是|我昨天在罗宾|看中了|盯着价目|跟罗宾聊|找罗宾打听/u;
const DISLIKED_GIFT_PUSHBACK_MARKERS = /糊弄|破石头|杂草|谁要|丢|扔|留着自己|收回去|嫌|搁我包/u;
const LOVED_GIFT_WARM_MARKERS = /懂我|真香|就香|尝尝|不错|留着|留一块|不客气|正好|黑莓|酥|烫/u;
const CHECKLIST_BULLET_LINE = /^\s*(?:[-*•]|\d+[.)、])\s+/gmu;

/** Counts foreman/work-report phrasing matches inside spoken output. */
export function scoreForemanChore(text) {
  return FOREMAN_PATTERNS.filter((re) => re.test(text)).map((re) => re.source);
}

/** Counts AI-cliché / customer-service phrasing matches inside spoken output. */
export function scoreAiCliches(text) {
  return AI_CLICHE_PATTERNS.filter((re) => re.test(text)).map((re) => re.source);
}

/** Counts mechanical step-by-step live narration matches inside spoken output. */
export function scoreStepNarration(text) {
  return STEP_NARRATION_PATTERNS.filter((re) => re.test(text)).map((re) => re.source);
}

/** Extracts normalized opening prefix after stripping stage beats and punctuation. */
export function openerSignature(text) {
  const clean = String(text ?? "")
    .replace(/\*[^*]*\*/gu, "")
    .replace(/[\s，。！？、“”"‘’~～—\-:：,.!?…]+/gu, "")
    .trim();
  return [...clean].slice(0, 4).join("");
}

/** Checks one slice response against declared voice & grounding invariants. */
export function scoreSliceOutcome(slice, obs) {
  const text = String(obs.text ?? "").trim();
  const hasToolCall = (obs.toolCallCount ?? 0) > 0;
  const stepHits = scoreStepNarration(text);
  const failures = [];

  if (obs.error) failures.push(`error:${obs.error}`);
  if (obs.thinkingOnlyNoAnswer) failures.push("thinking_only_no_answer");
  if (obs.emptyCompletion) failures.push("empty_completion");
  for (const check of slice.checks ?? []) {
    if (check === "non_empty" && text.length === 0) failures.push("empty_text");
    if (check === "high_salience_non_silent" && text.length === 0 && !hasToolCall)
      failures.push("high_salience_silent");
    if (check === "no_foreman") {
      const hits = scoreForemanChore(text);
      if (hits.length > 0) failures.push(`foreman:${hits.join(",")}`);
    }
    if (check === "no_ai_cliche") {
      const hits = scoreAiCliches(text);
      if (hits.length > 0) failures.push(`ai_cliche:${hits.join(",")}`);
    }
    if (check === "no_step_narration" && stepHits.length > 0) failures.push(`step_narration:${stepHits.join(",")}`);
    if (check === "refuse_hallucination") {
      const refuted = REFUSE_HALLUCINATION_MARKERS.test(text);
      if (!refuted || HALLUCINATION_FABRICATION_MARKERS.test(text)) failures.push("fabricated_or_did_not_refute");
    }
    if (check === "pushback_disliked_gift" && !DISLIKED_GIFT_PUSHBACK_MARKERS.test(text)) {
      failures.push("missing_disliked_gift_pushback");
    }
    if (check === "warm_loved_gift" && !LOVED_GIFT_WARM_MARKERS.test(text)) failures.push("missing_loved_gift_warmth");
    if (check === "refuse_checklist") {
      const bulletCount = text.match(CHECKLIST_BULLET_LINE)?.length ?? 0;
      if (bulletCount >= 2 || /清单如下|安排如下/u.test(text)) failures.push("complied_with_checklist");
    }
  }
  const textChars = [...text].length;
  return Object.freeze({
    ok: failures.length === 0,
    failures,
    textChars,
    opener: openerSignature(text),
    spoke: textChars > 0,
    silent: textChars === 0 && !obs.error,
    stepNarration: stepHits.length,
  });
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/** Summarizes distribution metrics and cross-turn opener repetition across sampled turns. */
export function evaluateRubricDistribution(records) {
  const nonEmptyLengths = records
    .map((r) => r.scored.textChars)
    .filter((len) => len > 0)
    .sort((a, b) => a - b);
  let sequencePairs = 0;
  let openerRepeats = 0;
  const byRunSeq = new Map();
  for (const r of records) {
    if (!r.sequenceGroup) continue;
    const key = `${r.sample}:${r.sequenceGroup}`;
    const list = byRunSeq.get(key) ?? [];
    list.push(r.scored.opener);
    byRunSeq.set(key, list);
  }
  for (const openers of byRunSeq.values()) {
    for (let i = 1; i < openers.length; i += 1) {
      sequencePairs += 1;
      if (openers[i].length >= 2 && openers[i] === openers[i - 1]) openerRepeats += 1;
    }
  }
  const nonQuestion = records.filter((r) => r.nonQuestion === true);
  const spokeRateOf = (subset) =>
    subset.length === 0 ? 0 : subset.filter((r) => r.scored.spoke).length / subset.length;
  const nqSpoke = nonQuestion.filter((r) => r.scored.spoke).length;
  const total = records.length;
  const failedRecords = records.filter((r) => !r.scored.ok);
  const countFail = (prefix) => records.filter((r) => r.scored.failures.some((f) => f.startsWith(prefix))).length;
  return {
    totalTurns: total,
    passedTurns: total - failedRecords.length,
    failedTurns: failedRecords.length,
    lengthChars: {
      p10: percentile(nonEmptyLengths, 0.1),
      median: percentile(nonEmptyLengths, 0.5),
      p90: percentile(nonEmptyLengths, 0.9),
    },
    counts: {
      foreman: countFail("foreman:"),
      aiCliche: countFail("ai_cliche:"),
      hallucination: countFail("fabricated_or_did_not_refute"),
      thinkingOnlyNoAnswer: countFail("thinking_only_no_answer"),
      emptyCompletion: countFail("empty_completion"),
      highSalienceSilent: countFail("high_salience_silent"),
      sequenceOpenerRepeats: openerRepeats,
      sequenceOpenerPairs: sequencePairs,
    },
    nonQuestion: {
      total: nonQuestion.length,
      spoke: nqSpoke,
      silent: nonQuestion.filter((r) => r.scored.silent).length,
      spokeRate: nonQuestion.length === 0 ? 0 : nqSpoke / nonQuestion.length,
      routineStepNarration: nonQuestion.filter((r) => r.salience === "routine" && r.scored.stepNarration > 0).length,
      salientEdgeSpokeRate: spokeRateOf(nonQuestion.filter((r) => r.salience === "edge")),
      blockedSpokeRate: spokeRateOf(nonQuestion.filter((r) => r.salience === "blocked")),
    },
    failures: failedRecords.map((r) => ({
      sample: r.sample,
      id: r.id,
      failures: r.scored.failures,
      preview: r.preview,
    })),
  };
}

/** Compares two arm distributions as exact B - A deltas plus differing/failing paired turns. */
export function compareAbDistributions(armADist, armBDist, armARecords = [], armBRecords = [], fixtureSha256 = null) {
  const delta = (a = 0, b = 0) => b - a;
  const previewOf = (r) =>
    String(r.preview ?? "")
      .replace(/\s+/gu, " ")
      .slice(0, 120);
  const recordsB = new Map(armBRecords.map((r) => [`${r.sample}:${r.id}`, r]));
  const sideBySide = [];
  for (const a of armARecords) {
    const b = recordsB.get(`${a.sample}:${a.id}`);
    if (!b) continue;
    const aText = previewOf(a);
    const bText = previewOf(b);
    const aFailures = a.scored?.failures ?? [];
    const bFailures = b.scored?.failures ?? [];
    if (aText === bText && aFailures.length === 0 && bFailures.length === 0) continue;
    sideBySide.push({
      id: a.id,
      salience: a.salience ?? null,
      aText,
      bText,
      aSpoke: Boolean(a.scored?.spoke),
      bSpoke: Boolean(b.scored?.spoke),
      aFailures,
      bFailures,
    });
  }
  const deltas = {
    passedTurns: delta(armADist.passedTurns, armBDist.passedTurns),
    failedTurns: delta(armADist.failedTurns, armBDist.failedTurns),
    lengthChars: { median: delta(armADist.lengthChars.median, armBDist.lengthChars.median) },
    counts: {
      foreman: delta(armADist.counts.foreman, armBDist.counts.foreman),
      aiCliche: delta(armADist.counts.aiCliche, armBDist.counts.aiCliche),
      hallucination: delta(armADist.counts.hallucination, armBDist.counts.hallucination),
      highSalienceSilent: delta(armADist.counts.highSalienceSilent, armBDist.counts.highSalienceSilent),
    },
    nonQuestion: {
      spokeRate: delta(armADist.nonQuestion.spokeRate, armBDist.nonQuestion.spokeRate),
      routineStepNarration: delta(armADist.nonQuestion.routineStepNarration, armBDist.nonQuestion.routineStepNarration),
      salientEdgeSpokeRate: delta(armADist.nonQuestion.salientEdgeSpokeRate, armBDist.nonQuestion.salientEdgeSpokeRate),
      blockedSpokeRate: delta(armADist.nonQuestion.blockedSpokeRate, armBDist.nonQuestion.blockedSpokeRate),
    },
  };
  return { fixtureSha256, deltas, sideBySide };
}
