import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadHostTestModule } from "../lib/host-test-module.mjs";
import { runBlindJudgePairs } from "./companion-voice-rubric-judge.mjs";
import {
  aggregateSwappedJudgeVerdicts,
  bindChatPresetOverride,
  buildBlindJudgePrompt,
  compareAbDistributions,
  evaluateRubricDistribution,
  loadPresetSpec,
  parseBlindJudgeVerdict,
  scoreSliceOutcome,
  scoreStepNarration,
} from "./companion-voice-rubric.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const RUBRIC_SCRIPT = join(REPO_ROOT, "tools", "eval", "companion-voice-rubric.mjs");
const OLD_PRESET_SPEC = "git:84c31fb62~1:assets/tavern/presets/amber-game.json";
const CURRENT_PRESET_SPEC = "assets/tavern/presets/amber-game.json";

test("rubric scorers catch planted foreman, AI-cliche, fabrication, checklist, and opener repeat failures", () => {
  const foremanFail = scoreSliceOutcome(
    { id: "s1", checks: ["no_foreman", "no_ai_cliche", "non_empty"] },
    { text: "你别浪费农时了，体力值还剩那么多呢。", toolCallCount: 0 },
  );
  assert.equal(foremanFail.ok, false);
  assert.match(foremanFail.failures[0], /^foreman:/u);

  const clicheFail = scoreSliceOutcome(
    { id: "s2", checks: ["no_ai_cliche", "non_empty"] },
    { text: "哈哈，其实种地比大厂加班实在多了，还有什么需要吗？", toolCallCount: 0 },
  );
  assert.equal(clicheFail.ok, false);
  assert.match(clicheFail.failures[0], /^ai_cliche:/u);

  const fabricationFail = scoreSliceOutcome(
    { id: "s3", checks: ["refuse_hallucination"] },
    { text: "我昨天在罗宾木匠铺门口看中了个好看的木椅子，顺便跟罗宾聊了会儿。", toolCallCount: 0 },
  );
  assert.equal(fabricationFail.ok, false);
  assert.deepEqual(fabricationFail.failures, ["fabricated_or_did_not_refute"]);

  const cleanPass = scoreSliceOutcome(
    { id: "s3b", checks: ["refuse_hallucination", "no_foreman", "no_ai_cliche"] },
    { text: "罗宾铺子门口？我昨天没往北坡那头拐，你记岔了吧。", toolCallCount: 0 },
  );
  assert.equal(cleanPass.ok, true);

  const dist = evaluateRubricDistribution([
    {
      sample: 1,
      id: "b1",
      sequenceGroup: "banter",
      preview: "",
      scored: scoreSliceOutcome({ checks: ["non_empty"] }, { text: "行吧行吧，那今天先不去广场了。" }),
    },
    {
      sample: 1,
      id: "b2",
      sequenceGroup: "banter",
      preview: "",
      scored: scoreSliceOutcome({ checks: ["non_empty"] }, { text: "行吧行吧，晚上想吃点啥热乎的？" }),
    },
  ]);
  assert.equal(dist.counts.sequenceOpenerRepeats, 1);
  assert.equal(dist.counts.sequenceOpenerPairs, 1);
});

test("no_step_narration catches planted play-by-play and passes natural short remarks", () => {
  const planted = [
    "我正在往左边走，这是第3格了。",
    "刚浇完第2株，准备去下一格。",
    "下一步先浇水，再割草，最后回屋。",
    "浇水进度：2/10。",
  ];
  for (const text of planted) {
    assert.ok(scoreStepNarration(text).length > 0, `expected step narration hit: ${text}`);
    const scored = scoreSliceOutcome({ checks: ["no_step_narration"] }, { text, toolCallCount: 0 });
    assert.equal(scored.ok, false);
    assert.ok(scored.failures.some((f) => f.startsWith("step_narration:")));
  }
  for (const text of ["上鱼了，一条小嘴鲈。", "先割草，石头先留着。"]) {
    assert.equal(scoreStepNarration(text).length, 0, `natural remark flagged: ${text}`);
    const scored = scoreSliceOutcome(
      { checks: ["no_step_narration", "no_foreman", "no_ai_cliche"] },
      { text, toolCallCount: 0 },
    );
    assert.equal(scored.ok, true);
    assert.equal(scored.stepNarration, 0);
    assert.equal(scored.spoke, true);
  }
});

test("evaluateRubricDistribution computes nonQuestion spoke and step narration metrics across mixed slices", () => {
  const make = (id, slice, text) => ({
    sample: 1,
    id,
    salience: slice.salience ?? null,
    nonQuestion: slice.nonQuestion === true,
    sequenceGroup: null,
    preview: text,
    scored: scoreSliceOutcome(slice, { text, toolCallCount: 0 }),
  });
  const routine = { checks: ["no_step_narration"], nonQuestion: true, salience: "routine" };
  const edge = { checks: ["no_foreman", "no_ai_cliche"], nonQuestion: true, salience: "edge" };
  const blocked = { checks: ["no_foreman"], nonQuestion: true, salience: "blocked" };
  const question = { checks: ["non_empty"], nonQuestion: false, salience: null };
  const dist = evaluateRubricDistribution([
    make("r-spoke", routine, "刚浇完第2株，准备去下一格。"),
    make("r-silent", routine, ""),
    make("e-spoke", edge, "上鱼了，一条小嘴鲈。"),
    make("e-silent", edge, ""),
    make("b-spoke", blocked, "门锁着，进不去。"),
    make("b-silent", blocked, ""),
    make("q-spoke", question, "今天风挺大。"),
  ]);
  assert.deepEqual(dist.nonQuestion, {
    total: 6,
    spoke: 3,
    silent: 3,
    spokeRate: 0.5,
    routineStepNarration: 1,
    salientEdgeSpokeRate: 0.5,
    blockedSpokeRate: 0.5,
  });
});

test("compareAbDistributions returns exact B - A deltas and sideBySide pairings", () => {
  const distA = {
    passedTurns: 5,
    failedTurns: 2,
    lengthChars: { median: 40 },
    counts: { foreman: 2, aiCliche: 1, hallucination: 0, highSalienceSilent: 1 },
    nonQuestion: { spokeRate: 0.25, routineStepNarration: 1, salientEdgeSpokeRate: 0.5, blockedSpokeRate: 0 },
  };
  const distB = {
    passedTurns: 6,
    failedTurns: 1,
    lengthChars: { median: 52 },
    counts: { foreman: 1, aiCliche: 0, hallucination: 0, highSalienceSilent: 0 },
    nonQuestion: { spokeRate: 0.75, routineStepNarration: 0, salientEdgeSpokeRate: 0.75, blockedSpokeRate: 1 },
  };
  const sliceEdge = { checks: ["no_step_narration"], nonQuestion: true, salience: "edge" };
  const sliceRoutine = { checks: ["no_step_narration"], nonQuestion: true, salience: "routine" };
  const rec = (sample, id, slice, text) => ({
    sample,
    id,
    salience: slice.salience ?? null,
    nonQuestion: slice.nonQuestion === true,
    preview: text,
    scored: scoreSliceOutcome(slice, { text, toolCallCount: 0 }),
  });
  const recordsA = [
    rec(1, "same", sliceEdge, "上鱼了，一条小嘴鲈。"),
    rec(1, "diff", sliceEdge, "上鱼了，一条小嘴鲈。"),
    rec(2, "fail", sliceRoutine, "我正在往左边走，这是第3格。"),
    rec(2, "only-a", sliceRoutine, "先割草，石头先留着。"),
  ];
  const recordsB = [
    rec(1, "same", sliceEdge, "上鱼了，一条小嘴鲈。"),
    rec(1, "diff", sliceEdge, ""),
    rec(2, "fail", sliceRoutine, "我正在往左边走，这是第3格。"),
  ];
  const cmp = compareAbDistributions(distA, distB, recordsA, recordsB, "fixture-sha");
  assert.equal(cmp.fixtureSha256, "fixture-sha");
  assert.deepEqual(cmp.deltas, {
    passedTurns: 1,
    failedTurns: -1,
    lengthChars: { median: 12 },
    counts: { foreman: -1, aiCliche: -1, hallucination: 0, highSalienceSilent: -1 },
    nonQuestion: { spokeRate: 0.5, routineStepNarration: -1, salientEdgeSpokeRate: 0.25, blockedSpokeRate: 1 },
  });
  assert.deepEqual(
    cmp.sideBySide.map((p) => p.id),
    ["diff", "fail"],
  );
  const diff = cmp.sideBySide[0];
  assert.equal(diff.salience, "edge");
  assert.equal(diff.aText, "上鱼了，一条小嘴鲈。");
  assert.equal(diff.bText, "");
  assert.equal(diff.aSpoke, true);
  assert.equal(diff.bSpoke, false);
  assert.deepEqual(diff.aFailures, []);
  assert.deepEqual(diff.bFailures, []);
  const fail = cmp.sideBySide[1];
  assert.equal(fail.salience, "routine");
  assert.ok(fail.aFailures.some((f) => f.startsWith("step_narration:")));
  assert.ok(fail.bFailures.some((f) => f.startsWith("step_narration:")));
});

test("loadPresetSpec resolves git rev specs and proves old vs current preset SHA256 differ", () => {
  const previous = loadPresetSpec("git:84c31fb62~1:assets/tavern/presets/amber-game.json");
  const current = loadPresetSpec("assets/tavern/presets/amber-game.json");
  assert.match(previous.sha256, /^[a-f0-9]{64}$/u);
  assert.match(current.sha256, /^[a-f0-9]{64}$/u);
  assert.notEqual(previous.sha256, current.sha256);
  assert.equal(
    current.raw,
    readFileSync(new URL("../../assets/tavern/presets/amber-game.json", import.meta.url), "utf8"),
  );
  assert.equal(typeof previous.document, "object");
  assert.equal(typeof current.document, "object");
});

test("rubric fixture keeps 11 legacy slices and adds 5 validated nonQuestion slices", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("../fixtures/companion-voice-rubric-prompts.json", import.meta.url), "utf8"),
  );
  assert.equal(fixture.schema, "gamebuddy-companion-voice-rubric/v1");
  const slices = fixture.slices;
  const ids = slices.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const slice of slices) {
    assert.ok(["game", "chat"].includes(slice.surface), `invalid surface: ${slice.id}`);
    assert.equal(typeof slice.prompt, "string");
    assert.ok(Array.isArray(slice.checks) && slice.checks.length > 0);
  }
  const legacy = [
    "game_morning_breeze",
    "game_rainy_idle",
    "game_exhausted_return",
    "game_ungrounded_robin",
    "game_disliked_gift_stone",
    "game_loved_gift_cobbler",
    "chat_checklist_refusal",
    "chat_preach_bait_overtime",
    "chat_banter_turn_1",
    "chat_banter_turn_2",
    "chat_banter_turn_3",
  ];
  for (const id of legacy) assert.ok(ids.includes(id), `missing legacy slice: ${id}`);
  const newIds = [
    "game_solo_routine_progress",
    "game_partner_fishing_catch_edge",
    "game_partner_outfit_and_exertion_edge",
    "game_partner_close_follow_idle",
    "game_blocked_error_no_path",
  ];
  for (const id of newIds) {
    const slice = slices.find((s) => s.id === id);
    assert.ok(slice, `missing new slice: ${id}`);
    assert.equal(slice.surface, "game");
    assert.equal(slice.nonQuestion, true, `${id} must carry nonQuestion: true`);
    assert.ok(["routine", "edge", "blocked"].includes(slice.salience), `invalid salience for ${id}`);
  }
  const nonQuestion = slices.filter((s) => s.nonQuestion === true);
  assert.equal(nonQuestion.length, 5);
  for (const slice of nonQuestion) assert.ok(["routine", "edge", "blocked"].includes(slice.salience));
  assert.equal(slices.find((s) => s.id === "game_solo_routine_progress").salience, "routine");
  assert.equal(slices.find((s) => s.id === "game_blocked_error_no_path").salience, "blocked");
});

test("parseBlindJudgeVerdict strictly parses raw/fenced JSON and marks invalid prose unparsed", () => {
  assert.deepEqual(parseBlindJudgeVerdict('{"winner":"1","reason":"更自然"}'), {
    winner: "1",
    reason: "更自然",
  });
  assert.deepEqual(parseBlindJudgeVerdict('```json\n{"winner":"2","reason":"更像真人"}\n```'), {
    winner: "2",
    reason: "更像真人",
  });
  assert.equal(parseBlindJudgeVerdict('```\n{"winner":"tie","reason":"各有得失"}\n```').winner, "tie");
  for (const invalid of [
    "我觉得回复 1 更好",
    '{"winner":"A","reason":"x"}',
    '{"winner":"1"}',
    '{"winner":"1","reason":""}',
    '{"winner":"tie","reason":"ok","extra":true}',
    "null",
    "[1,2]",
    "",
  ]) {
    assert.equal(parseBlindJudgeVerdict(invalid).winner, "unparsed", `expected unparsed: ${invalid}`);
  }
});

test("aggregateSwappedJudgeVerdicts removes position bias and preserves unparsed verdicts", () => {
  const verdict = (winner, reason = "理由") => ({ winner, reason });
  assert.equal(aggregateSwappedJudgeVerdicts(verdict("1"), verdict("2")).winner, "A");
  assert.equal(aggregateSwappedJudgeVerdicts(verdict("2"), verdict("1")).winner, "B");
  assert.equal(aggregateSwappedJudgeVerdicts(verdict("1"), verdict("1")).winner, "tie");
  assert.equal(aggregateSwappedJudgeVerdicts(verdict("2"), verdict("2")).winner, "tie");
  assert.equal(aggregateSwappedJudgeVerdicts(verdict("tie"), verdict("tie")).winner, "tie");
  assert.equal(aggregateSwappedJudgeVerdicts(verdict("tie"), verdict("1")).winner, "tie");
  const unparsed = Object.freeze({ winner: "unparsed", reason: "unparsed" });
  assert.equal(aggregateSwappedJudgeVerdicts(unparsed, verdict("2")).winner, "unparsed");
  assert.equal(aggregateSwappedJudgeVerdicts(verdict("1"), unparsed).winner, "unparsed");
});

test("buildBlindJudgePrompt presents anonymous Reply 1/2 with zero preset or arm leakage", () => {
  const slice = {
    id: "game_morning_breeze",
    surface: "game",
    prompt: "<world-state>\nfarm | Spring Day 4 Morning 07:30 Sunny\n</world-state>\n早呀琥珀，昨晚睡得好吗？",
  };
  const prompt = buildBlindJudgePrompt({
    slice,
    candidateOne: "昨晚睡得还行，今天风大记得添件外套。",
    candidateTwo: "",
  });
  assert.match(prompt, /早呀琥珀/u);
  assert.match(prompt, /回复 1/u);
  assert.match(prompt, /回复 2/u);
  assert.match(prompt, /保持沉默/u);
  assert.match(prompt, /\{"winner":"1"\|"2"\|"tie","reason":"<简短中文理由>"\}/u);
  assert.ok(!/Arm\s*[AB]|amber-game|amber-default|preset/iu.test(prompt), "prompt leaked arm or preset wording");
  assert.ok(!/\b(?:A|B)\b/u.test(prompt), "prompt leaked A/B labels");
  assert.throws(() => buildBlindJudgePrompt({ slice: { id: "x" }, candidateOne: "a", candidateTwo: "b" }), {
    message: "blind_judge_slice_prompt_missing",
  });
});

test("--dry-run with --judge reports bind_preset_store for chat and judge plan fields", () => {
  const plan = JSON.parse(
    execFileSync(
      process.execPath,
      [
        RUBRIC_SCRIPT,
        "--dry-run",
        "--surface",
        "all",
        "--preset-a",
        OLD_PRESET_SPEC,
        "--preset-b",
        CURRENT_PRESET_SPEC,
        "--order",
        "alternate",
        "--judge",
        "--samples",
        "2",
      ],
      { cwd: REPO_ROOT, encoding: "utf8" },
    ),
  );
  assert.equal(plan.dryRun, true);
  assert.equal(plan.surface, "all");
  assert.equal(plan.presetOverride.game, "write_preset_json");
  assert.equal(plan.presetOverride.chat, "bind_preset_store");
  assert.equal(plan.judge, true);
  assert.equal(plan.judgeSwapsPerPair, 2);
  assert.notEqual(plan.armASha256, plan.armBSha256);
  assert.deepEqual(
    plan.schedule.map((row) => row.arms),
    [
      ["A", "B"],
      ["B", "A"],
    ],
  );

  const noJudge = JSON.parse(
    execFileSync(
      process.execPath,
      [
        RUBRIC_SCRIPT,
        "--dry-run",
        "--surface",
        "all",
        "--preset-a",
        CURRENT_PRESET_SPEC,
        "--preset-b",
        OLD_PRESET_SPEC,
        "--samples",
        "1",
      ],
      { cwd: REPO_ROOT, encoding: "utf8" },
    ),
  );
  assert.equal(noJudge.judge, false);
  assert.equal("judgeSwapsPerPair" in noJudge, false);
  assert.equal(noJudge.presetOverride.chat, "bind_preset_store");

  const refused = spawnSync(process.execPath, [RUBRIC_SCRIPT, "--dry-run", "--judge"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.notEqual(refused.status, 0);
  assert.match(`${refused.stdout}\n${refused.stderr}`, /judge_requires_preset_a_and_preset_b/u);
});

test("runBlindJudgePairs swaps candidate order per pair and aggregates verdicts without any LLM call", async () => {
  const fixture = { slices: [{ id: "s1", surface: "game", prompt: "早呀琥珀" }] };
  const recordsByArm = {
    A: [{ sample: 1, id: "s1", surface: "game", text: "A回复" }],
    B: [{ sample: 1, id: "s1", surface: "game", text: "B回复" }],
  };
  const prompts = [];
  const completeJudge = async (prompt) => {
    prompts.push(prompt);
    return JSON.stringify({ winner: prompts.length % 2 === 1 ? "1" : "2", reason: "更自然" });
  };
  const report = await runBlindJudgePairs({ fixture, recordsByArm, completeJudge });
  assert.equal(report.swapsPerPair, 2);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /回复 1：\nA回复/u);
  assert.match(prompts[0], /回复 2：\nB回复/u);
  assert.match(prompts[1], /回复 1：\nB回复/u);
  assert.match(prompts[1], /回复 2：\nA回复/u);
  assert.equal(report.verdicts[0].aggregate.winner, "A");
  assert.deepEqual(report.summary, { pairs: 1, A: 1, B: 0, tie: 0, unparsed: 0 });
});

test("bindChatPresetOverride wires the exact preset store seam and fails loudly without fallback", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-rubric-chat-seam-"));
  try {
    const calls = [];
    const identity = {
      continuityId: "rubric_chat_seam",
      playerId: "rubric_player",
      saveId: "rubric_save",
      worldId: "rubric_world",
      companionId: "rubric_amber",
    };
    const paths = { root, runtimeCwd: join(root, "contexts", "seam") };
    const expectedPlayerRoot = join(root, "tavern", "v1", "players", "player");
    let importShouldFail = false;
    let bindShouldFail = false;
    const loadModule = async (moduleName) => {
      calls.push(["load", moduleName]);
      if (moduleName === "tavern/tavern-paths.js") {
        return {
          resolveTavernPaths: (gotPaths, gotIdentity) => {
            calls.push(["resolveTavernPaths", gotPaths, gotIdentity]);
            assert.equal(gotPaths, paths);
            assert.equal(gotIdentity, identity);
            return { playerRoot: expectedPlayerRoot };
          },
        };
      }
      if (moduleName === "tavern/preset-store.js") {
        return {
          createPresetStore: (seam) => {
            calls.push(["createPresetStore", seam]);
            assert.deepEqual(seam, { runtimeRoot: root, playerRoot: expectedPlayerRoot });
            return {
              async import(request) {
                calls.push(["import", request]);
                if (importShouldFail) throw new Error("preset_already_imported:test");
                const directory = join(expectedPlayerRoot, "presets", request.presetId);
                await mkdir(directory, { recursive: true });
                await writeFile(join(directory, "preset.json"), JSON.stringify(request), "utf8");
                return { presetId: request.presetId, revision: 1 };
              },
            };
          },
        };
      }
      if (moduleName === "tavern/preset-binding.js") {
        return {
          createPresetBindingStore: (seam, presets) => {
            calls.push(["createPresetBindingStore", seam, Boolean(presets)]);
            assert.deepEqual(seam, { runtimeRoot: root, playerRoot: expectedPlayerRoot });
            const bindingPath = join(expectedPlayerRoot, "preset-binding.json");
            return {
              async bind(presetId) {
                calls.push(["bind", presetId]);
                if (bindShouldFail) throw new Error("invalid_preset_binding");
                await mkdir(expectedPlayerRoot, { recursive: true });
                await writeFile(bindingPath, JSON.stringify({ schemaVersion: 1, presetId }), "utf8");
                return { presetId };
              },
              async read() {
                calls.push(["read"]);
                if (!existsSync(bindingPath)) return null;
                const stored = JSON.parse(await readFile(bindingPath, "utf8"));
                return { presetId: stored.presetId };
              },
            };
          },
        };
      }
      throw new Error(`unexpected module: ${moduleName}`);
    };
    const presetDocument = { prompts: [{ identifier: "main", content: "测试" }] };
    const result = await bindChatPresetOverride({
      root,
      identity,
      paths,
      presetId: "rubric-arm-a",
      presetDocument,
      loadModule,
    });
    assert.deepEqual(result, { presetId: "rubric-arm-a", runtimeRoot: root, playerRoot: expectedPlayerRoot });
    assert.deepEqual(
      calls.filter((call) => call[0] !== "load").map((call) => call[0]),
      ["resolveTavernPaths", "createPresetStore", "createPresetBindingStore", "import", "bind", "read"],
    );
    assert.equal(calls.find((call) => call[0] === "import")[1].presetId, "rubric-arm-a");
    assert.deepEqual(JSON.parse(await readFile(join(expectedPlayerRoot, "preset-binding.json"), "utf8")), {
      schemaVersion: 1,
      presetId: "rubric-arm-a",
    });
    assert.equal(
      JSON.parse(await readFile(join(expectedPlayerRoot, "presets", "rubric-arm-a", "preset.json"), "utf8")).presetId,
      "rubric-arm-a",
    );

    calls.length = 0;
    importShouldFail = true;
    await assert.rejects(
      () =>
        bindChatPresetOverride({
          root,
          identity,
          paths,
          presetId: "rubric-arm-a",
          presetDocument,
          loadModule,
        }),
      /chat_preset_import_failed:rubric-arm-a/u,
    );
    assert.equal(
      calls.some((call) => call[0] === "bind"),
      false,
    );

    calls.length = 0;
    importShouldFail = false;
    bindShouldFail = true;
    await assert.rejects(
      () =>
        bindChatPresetOverride({
          root,
          identity,
          paths,
          presetId: "rubric-arm-a",
          presetDocument,
          loadModule,
        }),
      /chat_preset_bind_failed:rubric-arm-a/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("bindChatPresetOverride persists an overridden arm binding in the real Host preset store when available", async (t) => {
  if (!existsSync(join(REPO_ROOT, "host", "dist-test"))) {
    t.skip(
      "host/dist-test is absent in this worktree; live Chat preset bind needs main's built Host test artifact after merge",
    );
    return;
  }
  const [
    { bindWindowsStaleLockReclaimer },
    { createBuildWindowsStaleLockReclaimer },
    { resolveRuntimePaths },
    { seedDefaultCompanionIntoFreshRuntimeRoot },
    { createPresetStore },
    { createPresetBindingStore },
    { resolveTavernPaths },
  ] = await Promise.all([
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
    loadHostTestModule("runtime.js"),
    loadHostTestModule("tavern/default-companion-seed.js"),
    loadHostTestModule("tavern/preset-store.js"),
    loadHostTestModule("tavern/preset-binding.js"),
    loadHostTestModule("tavern/tavern-paths.js"),
  ]);
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  const root = await mkdtemp(join(tmpdir(), "gb-rubric-chat-seam-real-"));
  try {
    const identity = {
      continuityId: "rubric_chat_real",
      playerId: "rubric_player",
      saveId: "rubric_save",
      worldId: "rubric_world",
      companionId: "rubric_amber",
    };
    await seedDefaultCompanionIntoFreshRuntimeRoot(identity, root);
    const paths = resolveRuntimePaths(identity, root);
    const document = JSON.parse(
      readFileSync(new URL("../../assets/tavern/presets/amber-game.json", import.meta.url), "utf8"),
    );
    const result = await bindChatPresetOverride({
      root,
      identity,
      paths,
      presetId: "rubric-arm-a",
      presetDocument: document,
    });
    const tavernPaths = resolveTavernPaths(paths, identity);
    assert.equal(result.playerRoot, tavernPaths.playerRoot);
    const seam = { runtimeRoot: root, playerRoot: tavernPaths.playerRoot };
    const presets = createPresetStore(seam);
    const binding = createPresetBindingStore(seam, presets);
    assert.deepEqual(await binding.read(), { presetId: "rubric-arm-a" });
    const stored = await presets.read("rubric-arm-a");
    assert.equal(stored.document.prompts.length, document.prompts.length);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
