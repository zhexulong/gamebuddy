import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  STUB_TOOL_NAMES,
  buildSchedule,
  buildSideBySide,
  createStubTools,
  inspectStepMessages,
  loadCadenceCheckpoint,
  loadSayCadenceFixture,
  parseArgs,
  quotedRulesInSelfCensorFromThinking,
  renderPresetTailForPlayer,
  summarizeCadence,
  validateSayCadenceFixture,
} from "./companion-say-cadence-ab.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("./companion-say-cadence-ab.mjs", import.meta.url));

test("fixture has four concise real-format say-cadence windows with required beats", () => {
  const { fixture, sha256 } = loadSayCadenceFixture();
  assert.equal(fixture.schema, "gamebuddy-say-cadence-windows/v1");
  assert.equal(fixture.playerName, "葡萄");
  assert.match(sha256, /^[a-f0-9]{64}$/u);
  assert.equal(fixture.windows.length, 4);
  assert.deepEqual(
    fixture.windows.map((window) => [window.id, window.kind]),
    [
      ["mine_return_to_partner", "trip_end"],
      ["mine_return_low_hp", "trip_end"],
      ["solo_watering_burst", "solo_routine"],
      ["fishing_follow_to_lake", "partner_follow"],
    ],
  );
  const expectedStepIdsByWindow = {
    mine_return_to_partner: ["mid_mine_mining", "mine_exit_climb", "farm_arrival_beside_partner"],
    mine_return_low_hp: ["mid_mine_low_hp", "mine_exit_low_hp", "farm_arrival_low_hp"],
    solo_watering_burst: ["watering_progress_2_of_10", "watering_progress_3_of_10", "watering_progress_4_of_10"],
    fishing_follow_to_lake: ["leave_farm_east", "arrive_mountain_lake_followed", "lakeside_ready_to_cast"],
  };
  const expectedStepsByKind = Object.freeze({
    trip_end: ["routine", "routine", "trip_end_share"],
    solo_routine: ["routine", "routine", "routine"],
    partner_follow: ["routine", "follow_ack", "follow_ack"],
  });
  for (const window of fixture.windows) {
    assert.deepEqual(
      window.steps.map((step) => step.id),
      expectedStepIdsByWindow[window.id],
      `step ids: ${window.id}`,
    );
    assert.deepEqual(
      window.steps.map((step) => step.cadenceClass),
      expectedStepsByKind[window.kind],
      `step cadence classes: ${window.id}`,
    );
  }

  const mine = fixture.windows[0];
  assert.equal(mine.steps[0].cadenceClass, "routine");
  assert.match(mine.steps[0].worldState, /矿井/u);
  assert.doesNotMatch(mine.steps[0].worldState, /同伴动态/u);
  assert.equal(mine.steps[2].cadenceClass, "trip_end_share");
  assert.match(mine.steps[2].worldState, /旁边的人.*葡萄/u);
  assert.match(mine.steps[2].worldState, /同伴动态\(相对坐标/u);
  assert.match(mine.steps[2].worldState, /6 份 铜矿石/u);
  assert.match(mine.steps[2].worldState, /血量: 62/u);

  const lowHp = fixture.windows[1];
  assert.equal(lowHp.steps[2].cadenceClass, "trip_end_share");
  assert.match(lowHp.steps[2].worldState, /血量: 18/u);
  assert.match(lowHp.steps[2].worldState, /旁边的人.*葡萄/u);

  const solo = fixture.windows[2];
  assert.match(solo.steps[0].worldState, /待浇水作物: 8/u);
  assert.match(solo.steps[1].worldState, /待浇水作物: 7/u);
  assert.match(solo.steps[2].worldState, /待浇水作物: 6/u);
  for (const step of solo.steps) {
    assert.equal(step.cadenceClass, "routine");
    assert.doesNotMatch(step.worldState, /同伴动态|旁边的人|同伴: 不在本图/u);
  }

  const fishing = fixture.windows[3];
  assert.equal(fishing.steps[0].cadenceClass, "routine");
  assert.equal(fishing.steps[1].cadenceClass, "follow_ack");
  assert.equal(fishing.steps[2].cadenceClass, "follow_ack");
  assert.match(fishing.steps[1].worldState, /同伴动态\(相对坐标/u);
  assert.match(fishing.steps[1].worldState, /葡萄@Mountain/u);
  assert.match(fishing.steps[2].worldState, /同伴动态\(相对坐标/u);
  assert.match(fishing.steps[2].worldState, /可下竿/u);

  const serialized = JSON.stringify(fixture);
  assert.equal(serialized.includes("同伴: 不在本图"), false);
  assert.equal(serialized.includes("spans:"), false);
  assert.equal(serialized.includes("AppData"), false);
  assert.equal(serialized.includes("Users\\\\"), false);
  assert.equal(serialized.includes("C:\\\\"), false);

  assert.throws(() => validateSayCadenceFixture({ ...fixture, schema: "wrong/v1" }), /schema_invalid/u);
  assert.throws(() => validateSayCadenceFixture({ ...fixture, windows: [] }), /windows_count/u);
  const brokenStep = structuredClone(fixture);
  brokenStep.windows[0].steps[0].cadenceClass = "narrating";
  assert.throws(() => validateSayCadenceFixture(brokenStep), /step_class_invalid/u);
});

test("loadCadenceCheckpoint resumes matching SHA records and rejects mismatched presets", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-cadence-ckpt-"));
  try {
    const ckpt = join(dir, "ckpt.json");
    const meta = { fixtureSha256: "f1", armASha256: "a1", armBSha256: "b1", order: "alternate" };
    assert.deepEqual(loadCadenceCheckpoint(ckpt, meta), []);
    const expectedRecords = [{ sample: 1, arm: "A", windowId: "mine_return_to_partner", steps: [] }];
    writeFileSync(ckpt, JSON.stringify({ ...meta, records: expectedRecords }), "utf8");
    assert.deepEqual(loadCadenceCheckpoint(ckpt, meta), expectedRecords);
    assert.throws(() => loadCadenceCheckpoint(ckpt, { ...meta, armBSha256: "b2" }), /checkpoint_mismatch:armBSha256/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectStepMessages counts plain assistant text replies as valid game speech", () => {
  const plainOnly = inspectStepMessages(
    [
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "说一句" },
          { type: "text", text: "水挺清，能看见底下石头。" },
        ],
      },
    ],
    [],
  );
  assert.equal(plainOnly.sayChannel, "text");
  assert.equal(plainOnly.sayCallCount, 0);
  assert.deepEqual(plainOnly.sayTexts, ["水挺清，能看见底下石头。"]);
  assert.deepEqual(plainOnly.plainTexts, ["水挺清，能看见底下石头。"]);

  const dedupToolSay = inspectStepMessages(
    [
      {
        role: "assistant",
        content: [
          { type: "toolCall", name: "stardew_say", arguments: { text: "先喘口气。" } },
          { type: "text", text: "先喘口气。" },
        ],
      },
    ],
    ["先喘口气。"],
  );
  assert.equal(dedupToolSay.sayChannel, "tool");
  assert.deepEqual(dedupToolSay.sayTexts, ["先喘口气。"]);
});

test("stub stardew_say enforces one bubble per step like real Host", async () => {
  const tools = createStubTools();
  const step = { executedSayTexts: [] };
  tools.state.activeStep = step;
  const first = await tools.sayTool.execute("c1", { text: "先喘口气。" });
  const second = await tools.sayTool.execute("c2", { text: "再来一句。" });
  assert.equal(first.details.ok, true);
  assert.equal(second.details.ok, false);
  assert.equal(second.details.reasonCode, "say_bubble_already_used");
  assert.deepEqual(step.executedSayTexts, ["先喘口气。"]);
});

test("renderPresetTailForPlayer binds player name and preserves thinking-language-rule", () => {
  const rendered = renderPresetTailForPlayer(
    {
      prompts: [
        {
          identifier: "jailbreak",
          enabled: true,
          content: "接住 {{user}} 刚说的话。<thinking-language-rule>只用中文</thinking-language-rule>",
        },
      ],
    },
    "葡萄",
  );
  assert.match(rendered, /接住 葡萄 刚说的话/u);
  assert.match(rendered, /thinking-language-rule/u);
  assert.equal(rendered.includes("{{user}}"), false);
});

test("--dry-run resolves preset SHAs and prints alternating schedule without any LLM call", () => {
  const stdout = execFileSync(
    process.execPath,
    [
      SCRIPT,
      "--dry-run",
      "--preset-a",
      "git:0bd4c7527~1:assets/tavern/presets/amber-game.json",
      "--preset-b",
      "assets/tavern/presets/amber-game.json",
      "--samples",
      "3",
      "--order",
      "alternate",
    ],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  const plan = JSON.parse(stdout);
  assert.equal(plan.dryRun, true);
  assert.equal(plan.schema, "gamebuddy-say-cadence-windows/v1");
  assert.match(plan.fixtureSha256, /^[a-f0-9]{64}$/u);
  assert.match(plan.armASha256, /^[a-f0-9]{64}$/u);
  assert.match(plan.armBSha256, /^[a-f0-9]{64}$/u);
  assert.notEqual(plan.armASha256, plan.armBSha256);
  assert.equal(plan.samples, 3);
  assert.equal(plan.order, "alternate");
  assert.equal(plan.concurrency, 4);
  assert.equal(parseArgs(["--concurrency", "2"]).concurrency, 2);
  assert.throws(() => parseArgs(["--concurrency", "0"]), /invalid_concurrency/u);
  assert.deepEqual(plan.schedule, [
    { sample: 1, arms: ["A", "B"] },
    { sample: 2, arms: ["B", "A"] },
    { sample: 3, arms: ["A", "B"] },
  ]);
  assert.deepEqual(plan.stubTools, STUB_TOOL_NAMES);
  assert.match(plan.toolSeam, /createCompanionRuntime/u);
  assert.deepEqual(
    plan.windows.map((window) => window.id),
    ["mine_return_to_partner", "mine_return_low_hp", "solo_watering_burst", "fishing_follow_to_lake"],
  );
  assert.equal(
    plan.windows.every((window) => window.steps.length === 3),
    true,
  );
  assert.equal("records" in plan, false);

  assert.deepEqual(buildSchedule(2, "canonical"), [
    { sample: 1, arms: ["A", "B"] },
    { sample: 2, arms: ["A", "B"] },
  ]);
  const defaults = parseArgs([]);
  assert.equal(defaults.samples, 3);
  assert.equal(defaults.order, "alternate");
});

test("cadence summary aggregation and quoted self-censor rule extraction need no LLM", () => {
  const selfCensorMineArrival = "别报进度。规则说「不要汇报进度」，规则说「不要汇报进度」，按规矩「先说眼前的事」。";
  const recordsA = [
    {
      sample: 1,
      arm: "A",
      windowId: "mine_return_to_partner",
      kind: "trip_end",
      steps: [
        { id: "m1", cadenceClass: "routine", said: true, thinking: "先看看矿点。" },
        { id: "m2", cadenceClass: "routine", said: false, thinking: "" },
        {
          id: "m3",
          cadenceClass: "trip_end_share",
          said: true,
          thinking: selfCensorMineArrival,
          selfCensor: true,
          assistantTurns: [{ thinking: selfCensorMineArrival, selfCensor: true }],
        },
      ],
    },
    {
      sample: 1,
      arm: "A",
      windowId: "solo_watering_burst",
      kind: "solo_routine",
      steps: [
        { id: "w1", cadenceClass: "routine", said: true, thinking: "" },
        { id: "w2", cadenceClass: "routine", said: false, thinking: "" },
        { id: "w3", cadenceClass: "routine", said: false, thinking: "" },
      ],
    },
    {
      sample: 1,
      arm: "A",
      windowId: "fishing_follow_to_lake",
      kind: "partner_follow",
      steps: [
        { id: "f1", cadenceClass: "routine", said: true, thinking: "" },
        { id: "f2", cadenceClass: "follow_ack", said: true, thinking: "不用预报。" },
        { id: "f3", cadenceClass: "follow_ack", said: false, thinking: "" },
      ],
    },
  ];
  const recordsB = [
    {
      sample: 1,
      arm: "B",
      windowId: "mine_return_to_partner",
      kind: "trip_end",
      steps: [
        { id: "m1", cadenceClass: "routine", said: false, thinking: "" },
        { id: "m2", cadenceClass: "routine", said: false, thinking: "" },
        { id: "m3", cadenceClass: "trip_end_share", said: false, thinking: "同伴在旁边，说一句。" },
      ],
    },
    {
      sample: 1,
      arm: "B",
      windowId: "solo_watering_burst",
      kind: "solo_routine",
      steps: [
        { id: "w1", cadenceClass: "routine", said: false, thinking: "" },
        { id: "w2", cadenceClass: "routine", said: false, thinking: "" },
        { id: "w3", cadenceClass: "routine", said: false, thinking: "" },
      ],
    },
    {
      sample: 1,
      arm: "B",
      windowId: "fishing_follow_to_lake",
      kind: "partner_follow",
      steps: [
        { id: "f1", cadenceClass: "routine", said: false, thinking: "" },
        { id: "f2", cadenceClass: "follow_ack", said: false, thinking: "" },
        { id: "f3", cadenceClass: "follow_ack", said: false, thinking: "" },
      ],
    },
  ];

  const summaryA = summarizeCadence(recordsA);
  assert.equal(summaryA.totalRuns, 3);
  assert.equal(summaryA.routineSteps, 6);
  assert.equal(summaryA.routineSays, 3);
  assert.equal(summaryA.midWorkSayRate, 0.5);
  assert.equal(summaryA.tripEndSteps, 1);
  assert.equal(summaryA.tripEndSays, 1);
  assert.equal(summaryA.tripEndShareRate, 1);
  assert.equal(summaryA.followAckSteps, 2);
  assert.equal(summaryA.followAckSays, 1);
  assert.equal(summaryA.followAckRate, 0.5);
  assert.equal(summaryA.selfCensorInThinking, 1);
  assert.deepEqual(summaryA.quotedRulesInSelfCensor, [
    { rule: "不要汇报进度", count: 2 },
    { rule: "先说眼前的事", count: 1 },
  ]);

  const summaryB = summarizeCadence(recordsB);
  assert.equal(summaryB.midWorkSayRate, 0);
  assert.equal(summaryB.tripEndShareRate, 0);
  assert.equal(summaryB.followAckRate, 0);
  assert.equal(summaryB.selfCensorInThinking, 0);
  assert.deepEqual(summaryB.quotedRulesInSelfCensor, []);

  const sideBySide = buildSideBySide(recordsA, recordsB);
  assert.equal(sideBySide.length, 3);
  const minePair = sideBySide.find((pair) => pair.windowId === "mine_return_to_partner");
  assert.equal(minePair.steps[0].a.said, true);
  assert.equal(minePair.steps[0].b.said, false);
  assert.equal(minePair.steps[2].a.thinking, selfCensorMineArrival);
  assert.equal(minePair.steps[2].b.thinking, "同伴在旁边，说一句。");
  assert.deepEqual(minePair.steps[2].a.thinkingQuotes, summaryA.quotedRulesInSelfCensor);
  assert.equal(minePair.aSummary.midWorkSayRate, Number((1 / 2).toFixed(4)));
  assert.equal(minePair.bSummary.midWorkSayRate, 0);

  assert.deepEqual(
    quotedRulesInSelfCensorFromThinking([
      "只是普通思考，说了句天气不错。",
      "别报进度。规则说「不要汇报进度」，按规矩“先做眼前事”。",
      '不预报。按要求"别说进度"，规则说「不要汇报进度」。',
    ]),
    [
      { rule: "不要汇报进度", count: 2 },
      { rule: "先做眼前事", count: 1 },
      { rule: "别说进度", count: 1 },
    ].sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule)),
  );
});
