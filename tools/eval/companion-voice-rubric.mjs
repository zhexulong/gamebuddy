import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadHostTestModule } from "../lib/host-test-module.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DEFAULT_FIXTURE_PATH = join(REPO_ROOT, "tools", "fixtures", "companion-voice-rubric-prompts.json");
const DEFAULT_GAME_PRESET_PATH = join(REPO_ROOT, "assets", "tavern", "presets", "amber-game.json");

const USAGE = `Usage: node tools/eval/companion-voice-rubric.mjs [options]
  --samples <n> (default 2)  --thinking <level>  --surface game|chat|all (default all)
  --fixture <path>           --order canonical|alternate (default canonical)
  --preset-a <spec>          Arm A preset path or git:<rev>:<path>
  --preset-b <spec>          Arm B preset path or git:<rev>:<path>
  --dry-run (resolve fixture+arms, verify SHAs, print plan, no LLM)  --help`;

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

/** Loads one arm preset from a file path or `git:<rev>:<path>` and returns its exact SHA256. */
export function loadPresetSpec(spec) {
  if (typeof spec !== "string" || spec.length === 0) throw new Error("preset_spec_missing");
  let raw;
  if (spec.startsWith("git:")) {
    const rest = spec.slice(4);
    const sep = rest.indexOf(":");
    if (sep <= 0 || sep === rest.length - 1) throw new Error(`preset_git_spec_invalid:${spec}`);
    raw = execFileSync("git", ["show", `${rest.slice(0, sep)}:${rest.slice(sep + 1)}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
  } else {
    raw = readFileSync(resolve(REPO_ROOT, spec), "utf8");
  }
  return { source: spec, sha256: createHash("sha256").update(raw).digest("hex"), raw, document: JSON.parse(raw) };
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

async function runSurfaceSlices(sampleIdx, surface, slices, presetContent, thinkingLevel, arm) {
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
    if (surface === "game" && presetContent !== null) {
      await writeFile(join(paths.runtimeCwd, "preset.json"), presetContent);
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
        records.push({
          sample: sampleIdx,
          id: slice.id,
          surface,
          arm: arm ?? null,
          nonQuestion: slice.nonQuestion === true,
          salience: slice.salience ?? null,
          sequenceGroup: slice.sequenceGroup ?? null,
          preview: obs.preview,
          scored: scoreSliceOutcome(slice, obs),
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

function parseArgs(argv) {
  const opts = {
    samples: 2,
    thinking: undefined,
    surface: "all",
    order: "canonical",
    fixture: DEFAULT_FIXTURE_PATH,
    presetA: null,
    presetB: null,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`missing_value:${arg}`);
      i += 1;
      return value;
    };
    if (arg === "--samples") opts.samples = Math.max(1, Number(next()));
    else if (arg === "--thinking") opts.thinking = next();
    else if (arg === "--surface") opts.surface = next();
    else if (arg === "--order") opts.order = next();
    else if (arg === "--fixture") opts.fixture = next();
    else if (arg === "--preset-a") opts.presetA = next();
    else if (arg === "--preset-b") opts.presetB = next();
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`unknown_arg:${arg}`);
  }
  if (!["game", "chat", "all"].includes(opts.surface)) throw new Error(`invalid_surface:${opts.surface}`);
  if (!["canonical", "alternate"].includes(opts.order)) throw new Error(`invalid_order:${opts.order}`);
  if (!Number.isFinite(opts.samples)) throw new Error("invalid_samples");
  return opts;
}

function armOrderFor(order, sample, abMode) {
  if (!abMode) return [null];
  return order === "alternate" && sample % 2 === 0 ? ["B", "A"] : ["A", "B"];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const fixtureRaw = await readFile(resolve(REPO_ROOT, opts.fixture), "utf8");
  const fixtureSha256 = createHash("sha256").update(fixtureRaw).digest("hex");
  const fixture = JSON.parse(fixtureRaw);
  const surfaces = opts.surface === "all" ? ["game", "chat"] : [opts.surface];
  const armA = opts.presetA ? loadPresetSpec(opts.presetA) : null;
  const armB = opts.presetB ? loadPresetSpec(opts.presetB) : null;
  const abMode = armA !== null || armB !== null;
  if (abMode && (armA === null || armB === null)) throw new Error("both_preset_a_and_preset_b_required");

  if (opts.dryRun) {
    if (abMode && surfaces.includes("chat"))
      console.error("note: chat preset override is not wired in this harness yet");
    const plan = {
      dryRun: true,
      schema: fixture.schema,
      fixture: opts.fixture,
      fixtureSha256,
      surface: opts.surface,
      samples: opts.samples,
      order: opts.order,
      thinkingLevel: opts.thinking ?? null,
      armA: armA?.source ?? null,
      armASha256: armA?.sha256 ?? null,
      armB: armB?.source ?? null,
      armBSha256: armB?.sha256 ?? null,
      presetOverride: abMode
        ? { game: "write_preset_json", chat: surfaces.includes("chat") ? "not_wired" : "unused" }
        : { game: "shipped_amber_game", chat: "default_seed_only" },
      surfaces: surfaces.map((surface) => ({
        surface,
        slices: fixture.slices.filter((s) => s.surface === surface).map((s) => s.id),
      })),
      schedule: Array.from({ length: opts.samples }, (_, i) => ({
        sample: i + 1,
        arms: armOrderFor(opts.order, i + 1, abMode),
      })),
    };
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  const [
    { bindWindowsStaleLockReclaimer },
    { createBuildWindowsStaleLockReclaimer },
    { DEFAULT_COMPANION_MODEL_CONFIG },
  ] = await Promise.all([
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
    loadHostTestModule("runtime.js"),
  ]);
  const thinkingLevel = opts.thinking ?? DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel;
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

  if (abMode) {
    if (surfaces.includes("chat")) console.error("note: chat preset override is not wired in this harness yet");
    const recordsByArm = { A: [], B: [] };
    for (let sampleIdx = 1; sampleIdx <= opts.samples; sampleIdx += 1) {
      for (const armName of armOrderFor(opts.order, sampleIdx, true)) {
        const arm = armName === "A" ? armA : armB;
        for (const surface of surfaces) {
          const slices = fixture.slices.filter((s) => s.surface === surface);
          const presetContent = surface === "game" ? arm.raw : null;
          recordsByArm[armName].push(
            ...(await runSurfaceSlices(sampleIdx, surface, slices, presetContent, thinkingLevel, armName)),
          );
        }
      }
    }
    const distA = evaluateRubricDistribution(recordsByArm.A);
    const distB = evaluateRubricDistribution(recordsByArm.B);
    const compare = compareAbDistributions(distA, distB, recordsByArm.A, recordsByArm.B, fixtureSha256);
    console.log(
      JSON.stringify(
        {
          schema: fixture.schema,
          fixtureSha256,
          armASha256: armA.sha256,
          armBSha256: armB.sha256,
          samples: opts.samples,
          order: opts.order,
          surface: opts.surface,
          thinkingLevel,
          summary: { A: distA, B: distB, compare },
          records: [...recordsByArm.A, ...recordsByArm.B],
        },
        null,
        2,
      ),
    );
    if (
      [distA, distB].some(
        (dist) =>
          dist.counts.thinkingOnlyNoAnswer > 0 || dist.counts.emptyCompletion > 0 || dist.counts.highSalienceSilent > 0,
      )
    ) {
      process.exitCode = 1;
    }
    return;
  }

  const records = [];
  for (let sampleIdx = 1; sampleIdx <= opts.samples; sampleIdx += 1) {
    for (const surface of surfaces) {
      const slices = fixture.slices.filter((s) => s.surface === surface);
      const presetContent = surface === "game" ? readFileSync(DEFAULT_GAME_PRESET_PATH, "utf8") : null;
      records.push(...(await runSurfaceSlices(sampleIdx, surface, slices, presetContent, thinkingLevel, null)));
    }
  }
  const summary = evaluateRubricDistribution(records);
  console.log(
    JSON.stringify(
      { schema: fixture.schema, fixtureSha256, samples: opts.samples, thinkingLevel, summary, records },
      null,
      2,
    ),
  );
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
