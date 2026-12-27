import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadHostTestModule } from "../lib/host-test-module.mjs";
import { openHostModelJudge, runBlindJudgePairs } from "./companion-voice-rubric-judge.mjs";
import { bindChatPresetOverride } from "./companion-voice-rubric-preset.mjs";
import {
  compareAbDistributions,
  evaluateRubricDistribution,
  scoreSliceOutcome,
} from "./companion-voice-rubric-scoring.mjs";

export {
  aggregateSwappedJudgeVerdicts,
  buildBlindJudgePrompt,
  parseBlindJudgeVerdict,
} from "./companion-voice-rubric-judge.mjs";
export { bindChatPresetOverride };
export {
  compareAbDistributions,
  evaluateRubricDistribution,
  scoreAiCliches,
  scoreForemanChore,
  scoreSliceOutcome,
  scoreStepNarration,
} from "./companion-voice-rubric-scoring.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DEFAULT_FIXTURE_PATH = join(REPO_ROOT, "tools", "fixtures", "companion-voice-rubric-prompts.json");
const DEFAULT_GAME_PRESET_PATH = join(REPO_ROOT, "assets", "tavern", "presets", "amber-game.json");

const USAGE = `Usage: node tools/eval/companion-voice-rubric.mjs [options]
  --samples <n> (default 2)  --thinking <level>  --surface game|chat|all (default all)
  --fixture <path>           --order canonical|alternate (default canonical)
  --preset-a <spec>          Arm A preset path or git:<rev>:<path>
  --preset-b <spec>          Arm B preset path or git:<rev>:<path>
  --judge                    paired blind LLM judge with position swap (requires both arms)
  --dry-run (resolve fixture+arms, verify SHAs, print plan, no LLM)  --help`;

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
    if (surface === "chat" && presetContent !== null) {
      await bindChatPresetOverride({
        root,
        identity,
        paths,
        presetId: `rubric-arm-${String(arm ?? "override").toLowerCase()}`,
        presetDocument: JSON.parse(presetContent),
      });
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
          text: obs.text,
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
    judge: false,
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
    else if (arg === "--judge") opts.judge = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`unknown_arg:${arg}`);
  }
  if (!["game", "chat", "all"].includes(opts.surface)) throw new Error(`invalid_surface:${opts.surface}`);
  if (!["canonical", "alternate"].includes(opts.order)) throw new Error(`invalid_order:${opts.order}`);
  if (!Number.isFinite(opts.samples)) throw new Error("invalid_samples");
  if (opts.judge && (!opts.presetA || !opts.presetB)) throw new Error("judge_requires_preset_a_and_preset_b");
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
        ? { game: "write_preset_json", chat: surfaces.includes("chat") ? "bind_preset_store" : "unused" }
        : { game: "shipped_amber_game", chat: "default_seed_only" },
      judge: opts.judge,
      ...(opts.judge ? { judgeSwapsPerPair: 2 } : {}),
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
    { createCompanionRuntime, DEFAULT_COMPANION_MODEL_CONFIG },
  ] = await Promise.all([
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
    loadHostTestModule("runtime.js"),
  ]);
  const thinkingLevel = opts.thinking ?? DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel;
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

  if (abMode) {
    const recordsByArm = { A: [], B: [] };
    for (let sampleIdx = 1; sampleIdx <= opts.samples; sampleIdx += 1) {
      for (const armName of armOrderFor(opts.order, sampleIdx, true)) {
        const arm = armName === "A" ? armA : armB;
        for (const surface of surfaces) {
          const slices = fixture.slices.filter((s) => s.surface === surface);
          const presetContent = surface === "game" || surface === "chat" ? arm.raw : null;
          recordsByArm[armName].push(
            ...(await runSurfaceSlices(sampleIdx, surface, slices, presetContent, thinkingLevel, armName)),
          );
        }
      }
    }
    let judge = null;
    if (opts.judge) {
      const judgeClient = await openHostModelJudge({
        createCompanionRuntime,
        modelConfig: DEFAULT_COMPANION_MODEL_CONFIG,
      });
      try {
        judge = {
          model: judgeClient.model,
          ...(await runBlindJudgePairs({ fixture, recordsByArm, completeJudge: judgeClient.complete })),
        };
      } finally {
        await judgeClient.dispose();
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
          ...(judge === null ? {} : { judge }),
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
