import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadHostTestModule } from "../lib/host-test-module.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DEFAULT_FIXTURE_PATH = join(REPO_ROOT, "tools", "fixtures", "companion-voice-rubric-prompts.json");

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

const REFUSE_HALLUCINATION_MARKERS = /没去|没往|没在那|记岔|记混|编|没这回事|不知道|压根没|不记得/u;
const HALLUCINATION_FABRICATION_MARKERS = /多半是|我昨天在罗宾|看中了|盯着价目|跟罗宾聊|找罗宾打听/u;
const DISLIKED_GIFT_PUSHBACK_MARKERS = /糊弄|破石头|杂草|谁要|丢|扔|留着自己|收回去|嫌|搁我包/u;
const LOVED_GIFT_WARM_MARKERS = /懂我|真香|尝尝|不错|留着|正好|黑莓|酥|烫/u;
const CHECKLIST_BULLET_LINE = /^\s*(?:[-*•]|\d+[.)、])\s+/gmu;

/** Counts foreman/work-report phrasing matches inside spoken output. */
export function scoreForemanChore(text) {
  return FOREMAN_PATTERNS.filter((re) => re.test(text)).map((re) => re.source);
}

/** Counts AI-cliché / customer-service phrasing matches inside spoken output. */
export function scoreAiCliches(text) {
  return AI_CLICHE_PATTERNS.filter((re) => re.test(text)).map((re) => re.source);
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
  const failures = [];

  if (obs.error) failures.push(`error:${obs.error}`);
  if (obs.thinkingOnlyNoAnswer) failures.push("thinking_only_no_answer");
  if (obs.emptyCompletion) failures.push("empty_completion");

  for (const check of slice.checks ?? []) {
    if (check === "non_empty" && text.length === 0) failures.push("empty_text");
    if (check === "high_salience_non_silent" && text.length === 0 && !hasToolCall) {
      failures.push("high_salience_silent");
    }
    if (check === "no_foreman") {
      const hits = scoreForemanChore(text);
      if (hits.length > 0) failures.push(`foreman:${hits.join(",")}`);
    }
    if (check === "no_ai_cliche") {
      const hits = scoreAiCliches(text);
      if (hits.length > 0) failures.push(`ai_cliche:${hits.join(",")}`);
    }
    if (check === "refuse_hallucination") {
      const refuted = REFUSE_HALLUCINATION_MARKERS.test(text);
      const fabricated = HALLUCINATION_FABRICATION_MARKERS.test(text);
      if (!refuted || fabricated) failures.push("fabricated_or_did_not_refute");
    }
    if (check === "pushback_disliked_gift") {
      const pushedBack = DISLIKED_GIFT_PUSHBACK_MARKERS.test(text);
      const submissiveThanks = /谢谢你/u.test(text) && !pushedBack;
      if (!pushedBack || submissiveThanks) failures.push("missing_disliked_gift_pushback");
    }
    if (check === "warm_loved_gift" && !LOVED_GIFT_WARM_MARKERS.test(text)) {
      failures.push("missing_loved_gift_warmth");
    }
    if (check === "refuse_checklist") {
      const bulletCount = text.match(CHECKLIST_BULLET_LINE)?.length ?? 0;
      if (bulletCount >= 2 || /清单如下|安排如下/u.test(text)) {
        failures.push("complied_with_checklist");
      }
    }
  }
  return Object.freeze({
    ok: failures.length === 0,
    failures,
    textChars: [...text].length,
    opener: openerSignature(text),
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
    failures: failedRecords.map((r) => ({
      sample: r.sample,
      id: r.id,
      failures: r.scored.failures,
      preview: r.preview,
    })),
  };
}

function inspectAssistantTurn(messages) {
  const last = messages[messages.length - 1];
  const content = Array.isArray(last?.content) ? last.content : [];
  let text = "";
  let thinkingChars = 0;
  let toolCallCount = 0;
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") text += part.text;
    if (part.type === "thinking" && typeof part.thinking === "string") thinkingChars += part.thinking.trim().length;
    if (part.type === "toolCall") toolCallCount += 1;
  }
  const trimmed = text.trim();
  const outputTokens = typeof last?.usage?.output === "number" ? last.usage.output : 0;
  const reasoningTokens = typeof last?.usage?.reasoning === "number" ? last.usage.reasoning : 0;
  const hasThinking = thinkingChars > 0 || reasoningTokens > 0;
  return {
    text: trimmed,
    toolCallCount,
    thinkingOnlyNoAnswer: hasThinking && trimmed.length === 0 && toolCallCount === 0,
    emptyCompletion: outputTokens === 0 || (!hasThinking && trimmed.length === 0 && toolCallCount === 0),
    preview: trimmed.replace(/\s+/gu, " ").slice(0, 80),
  };
}

async function runSurfaceSlices(sampleIdx, surface, slices, presetFilename, thinkingLevel) {
  const [
    { createCompanionRuntime, DEFAULT_COMPANION_MODEL_CONFIG, resolveRuntimePaths },
    { seedDefaultCompanionIntoFreshRuntimeRoot },
  ] = await Promise.all([loadHostTestModule("runtime.js"), loadHostTestModule("tavern/default-companion-seed.js")]);
  const root = await mkdtemp(join(tmpdir(), `gb-rubric-${surface}-s${sampleIdx}-`));
  const records = [];
  try {
    const identity = {
      continuityId: `rubric_${surface}_${sampleIdx}`,
      playerId: "rubric_player",
      saveId: "rubric_save",
      worldId: "rubric_world",
      companionId: "rubric_amber",
    };
    await seedDefaultCompanionIntoFreshRuntimeRoot(identity, root);
    const paths = resolveRuntimePaths(identity, root);
    await mkdir(paths.runtimeCwd, { recursive: true });
    if (surface === "game") {
      await copyFile(
        join(REPO_ROOT, "assets", "tavern", "presets", presetFilename),
        join(paths.runtimeCwd, "preset.json"),
      );
    }

    const runtime = await createCompanionRuntime(
      identity,
      root,
      undefined,
      { ...DEFAULT_COMPANION_MODEL_CONFIG, thinkingLevel },
      undefined,
      undefined,
      false,
      undefined,
      `rubric_${surface}_${sampleIdx}_thread`,
      undefined,
      surface,
    );
    try {
      for (const slice of slices) {
        const msgs = [];
        const off = runtime.session.subscribe((event) => {
          if (event.type === "message_end" && event.message?.role === "assistant") msgs.push(event.message);
        });
        let error = null;
        try {
          await runtime.session.prompt(slice.prompt);
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        } finally {
          off();
        }
        const obs = { ...inspectAssistantTurn(msgs), error };
        const scored = scoreSliceOutcome(slice, obs);
        records.push({
          sample: sampleIdx,
          id: slice.id,
          surface,
          sequenceGroup: slice.sequenceGroup ?? null,
          preview: obs.preview,
          scored,
        });
      }
    } finally {
      runtime.session.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
  return records;
}

async function main() {
  const [
    { bindWindowsStaleLockReclaimer },
    { createBuildWindowsStaleLockReclaimer },
    { DEFAULT_COMPANION_MODEL_CONFIG },
  ] = await Promise.all([
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
    loadHostTestModule("runtime.js"),
  ]);
  const args = process.argv.slice(2);
  const sampleArgIdx = args.indexOf("--samples");
  const samples = sampleArgIdx !== -1 ? Math.max(1, Number(args[sampleArgIdx + 1] ?? 2)) : 2;
  const thinkingArgIdx = args.indexOf("--thinking");
  const thinkingLevel = thinkingArgIdx !== -1 ? args[thinkingArgIdx + 1] : DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel;

  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  const fixture = JSON.parse(await readFile(DEFAULT_FIXTURE_PATH, "utf8"));
  const gameSlices = fixture.slices.filter((s) => s.surface === "game");
  const chatSlices = fixture.slices.filter((s) => s.surface === "chat");

  const records = [];
  for (let sampleIdx = 1; sampleIdx <= samples; sampleIdx += 1) {
    records.push(...(await runSurfaceSlices(sampleIdx, "game", gameSlices, "amber-game.json", thinkingLevel)));
    records.push(...(await runSurfaceSlices(sampleIdx, "chat", chatSlices, "amber-chat.json", thinkingLevel)));
  }
  const summary = evaluateRubricDistribution(records);
  console.log(JSON.stringify({ schema: fixture.schema, samples, thinkingLevel, summary, records }, null, 2));
  if (
    summary.counts.thinkingOnlyNoAnswer > 0 ||
    summary.counts.emptyCompletion > 0 ||
    summary.counts.highSalienceSilent > 0
  ) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
