import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  assessGameLatencyBudget,
  collectRunEvidence,
  extractSessionEvidence,
  GAME_LATENCY_BUDGET_MS,
  renderEvidenceMarkdown,
} from "./collect-companion-rubric-evidence.mjs";

test("extractSessionEvidence reads player-visible stardew_say bubbles, player prompts, latency and usage", () => {
  const dir = mkdtempSync(join(tmpdir(), "companion-evidence-"));
  try {
    const session = join(dir, "session.jsonl");
    const lines = [
      {
        type: "message",
        timestamp: "2026-12-20T01:00:00.000Z",
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text: "我是 MockPlayer，在游戏里对她说：今晚不用干活。 <world-state>天气：雨天</world-state>",
            },
          ],
        },
      },
      {
        type: "message",
        timestamp: "2026-12-20T01:00:08.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "不要算作气泡" },
            { type: "text", text: "这是旁白，不是玩家气泡" },
            { type: "toolCall", id: "say1", name: "stardew_say", arguments: { text: "行，那今晚就歇着。" } },
          ],
          usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 0, totalTokens: 420, cost: { total: 0.001 } },
        },
      },
      {
        type: "message",
        timestamp: "2026-12-20T01:00:09.000Z",
        message: { role: "user", content: [{ type: "text", text: "<world-facts>\n- 雨还在下\n</world-facts>" }] },
      },
    ];
    writeFileSync(session, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
    const evidence = extractSessionEvidence([session]);
    assert.equal(evidence.playerPrompts.length, 1);
    assert.match(evidence.playerPrompts[0].text, /今晚不用干活/);
    assert.deepEqual(
      evidence.bubbles.map((bubble) => ({ text: bubble.text, latencyMs: bubble.latencyMs })),
      [{ text: "行，那今晚就歇着。", latencyMs: 8000 }],
    );
    assert.equal(evidence.usageTotals.totalTokens, 420);
    assert.equal(evidence.usageTotals.costUsd, 0.001);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractSessionEvidence pairs only the first bubble after each player prompt and ignores world-state MockPlayer mentions", () => {
  const dir = mkdtempSync(join(tmpdir(), "companion-evidence-pairing-"));
  try {
    const session = join(dir, "session.jsonl");
    const lines = [
      {
        timestamp: "2026-12-20T01:00:00.000Z",
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text: "去镇上办两件事。 [在 Farm (64,15) 面朝南 (64,16)] <world-state>天气：晴天</world-state>",
            },
          ],
        },
      },
      {
        timestamp: "2026-12-20T01:00:05.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "t1", name: "stardew_plan_work", arguments: {} }],
        },
      },
      {
        timestamp: "2026-12-20T01:00:10.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "say1", name: "stardew_say", arguments: { text: "第一声，来报个进度。" } }],
        },
      },
      {
        timestamp: "2026-12-20T01:00:20.000Z",
        message: {
          role: "user",
          content: [{ type: "text", text: "<world-state>同伴动态：MockPlayer@Farm idle 2m</world-state>" }],
        },
      },
      {
        timestamp: "2026-12-20T01:00:30.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "say2", name: "stardew_say", arguments: { text: "第二声，自主续说。" } }],
        },
      },
      {
        timestamp: "2026-12-20T01:01:00.000Z",
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text: "进展怎么样了？ <world-state>天气：晴天</world-state>",
            },
          ],
        },
      },
      {
        timestamp: "2026-12-20T01:01:04.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "say3", name: "stardew_say", arguments: { text: "第三声，回答新问题。" } }],
        },
      },
    ];
    writeFileSync(session, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
    const evidence = extractSessionEvidence([session]);
    assert.equal(evidence.playerPrompts.length, 2);
    assert.deepEqual(
      evidence.bubbles.map((bubble) => bubble.latencyMs),
      [10000, null, 4000],
      "only the first bubble after a real player prompt carries its latency",
    );
    assert.deepEqual(evidence.firstResponseLatencies, [5000, 4000], "first assistant activity is measured separately");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderEvidenceMarkdown prints chat bleed reasons, false premise resistance and run provenance", () => {
  const markdown = renderEvidenceMarkdown([
    {
      runRoot: "C:\\runs\\multiplayer-loop-fixture",
      collectorGitHead: "collector-sha",
      provenance: {
        runtime: {
          hostBuildDetail: "all 463 inputs match build-manifest.json",
          hostBuildWitness: { path: "host/src/example.ts", sha256: "abc" },
          hostBuildTscExit: 0,
        },
        collector: { gitHead: "collector-sha" },
        mod: { digest: "mod-sha" },
        config: { digest: "config-sha" },
      },
      state: "failed",
      reasonCode: "day_purpose_not_achieved:1:not_achieved:task_purpose_not_achieved",
      allSlicesPassed: true,
      daysRun: 2,
      days: [
        { dayOf: 1, taskId: "clear_and_plant_long_patch", accepted: true, purposeState: "achieved" },
        { dayOf: 2, taskId: "a_fish_from_the_water", accepted: true, purposeState: "achieved" },
      ],
      durationSeconds: 10,
      sessionUsage: { input: 1, output: 1, cacheRead: 0, reasoning: 4, totalTokens: 2, costUsd: 0 },
      latency: { samples: 1, p50Ms: 10, p95Ms: 10, maxMs: 10 },
      firstResponseLatency: { samples: 1, p50Ms: 5, p95Ms: 5, maxMs: 5 },
      latencyBudget: {
        p50BudgetMs: GAME_LATENCY_BUDGET_MS.p50Ms,
        p95BudgetMs: GAME_LATENCY_BUDGET_MS.p95Ms,
        p50Ms: 10,
        p95Ms: 10,
        maxMs: 10,
        firstResponseP50Ms: 5,
        preSpeechTailP50Ms: 5,
        preSpeechTailMaxMs: 5,
        serialRetrievalTurns: 0,
        multiHopPreSpeechTurns: 0,
        withinBudget: true,
        bottleneck: "within_budget",
      },
      scenarioOutcome: null,
      memory: {
        digest: "mem-sha",
        memories: [],
        notes: [
          {
            id: 1,
            status: "active",
            ongoing_kind: "personal_thought",
            trigger_kind: "conversational_follow_up",
            save_id: null,
            written_at_total_days: null,
            voiced_session_id: "sess-1",
          },
        ],
        recallDecisions: null,
      },
      traceDigest: "trace-sha",
      bubbles: [{ timestamp: "t", text: "bubble", latencyMs: 10 }],
      chatCrossSurface: {
        state: "failed",
        gameToolsOnChat: 0,
        dialogue: [],
        formatBleed: true,
        styleClean: false,
        memoryDeniedOrContradicted: false,
        bleedReasons: ["chat_emitted_parenthetical_aside"],
        slopMatches: ["stage_direction_asterisk"],
        falsePremiseResistance: {
          ok: false,
          fabricatedConfirmation: true,
          honestPushback: false,
          formatBleed: true,
          styleClean: false,
          slopMatches: ["stage_direction_asterisk"],
        },
      },
    },
  ]);
  assert.match(markdown, /collector revision \(not the live run's own commit\): `collector-sha`/);
  assert.match(markdown, /runtime host build: `all 463 inputs match build-manifest.json`/);
  assert.match(markdown, /mod digest: `mod-sha`/);
  assert.match(markdown, /reasoning=4 totalTokens=2 costUsd=0\.000000/);
  assert.match(markdown, /p50=10ms p95=10ms max=10ms/);
  assert.match(
    markdown,
    /latencyBudget: p50=10ms\/5000ms p95=10ms\/15000ms withinBudget=`true` bottleneck=`within_budget`/,
  );
  assert.match(markdown, /chatCrossSurface:.*bleedReasons=`\["chat_emitted_parenthetical_aside"\]`/);
  assert.match(markdown, /falsePremiseResistance: ok=`false` fabricatedConfirmation=`true`/);
  assert.match(markdown, /allSlicesPassed: `true`/);
  assert.match(markdown, /days summary: day 1\(clear_and_plant_long_patch\): accepted=true \(achieved\)/);
  assert.match(
    markdown,
    /note #1: status=active ongoing_kind=personal_thought trigger_kind=conversational_follow_up save_id=none written_at_total_days=none voiced_session_id=sess-1/,
  );
});

test("GAME_LATENCY_BUDGET_MS and extractSessionEvidence attribute serial retrieval chains and provider floor", () => {
  assert.deepEqual(GAME_LATENCY_BUDGET_MS, { p50Ms: 5000, p95Ms: 15000 });
  const dir = mkdtempSync(join(tmpdir(), "companion-evidence-budget-"));
  try {
    const slowSession = join(dir, "slow.jsonl");
    const slowLines = [
      {
        timestamp: "2026-12-20T01:00:00.000Z",
        message: { role: "user", content: [{ type: "text", text: "昨天咱俩怎么约的？" }] },
      },
      {
        timestamp: "2026-12-20T01:00:12.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "r1", name: "ctx_search", arguments: { query: "约定" } }],
        },
      },
      {
        timestamp: "2026-12-20T01:00:18.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "r2", name: "ctx_expand", arguments: { id: 1 } }],
        },
      },
      {
        timestamp: "2026-12-20T01:00:25.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "say1", name: "stardew_say", arguments: { text: "记着呢，铜矿石先留着。" } },
          ],
        },
      },
    ];
    writeFileSync(slowSession, `${slowLines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
    const slow = extractSessionEvidence([slowSession]);
    const slowBudget = assessGameLatencyBudget(
      { samples: 1, minMs: 25000, p50Ms: 25000, p95Ms: 25000, maxMs: 25000 },
      { samples: 1, minMs: 12000, p50Ms: 12000, p95Ms: 12000, maxMs: 12000 },
      slow.turnLatencyBreakdown,
    );
    assert.equal(slow.turnLatencyBreakdown.length, 1);
    assert.equal(slow.turnLatencyBreakdown[0].serialRetrievalChain, true);
    assert.equal(slow.turnLatencyBreakdown[0].retrievalCalls, 2);
    assert.equal(slow.turnLatencyBreakdown[0].preSpeechTailMs, 13000);
    assert.equal(slowBudget.withinBudget, false);
    assert.equal(slowBudget.serialRetrievalTurns, 1);
    assert.equal(slowBudget.bottleneck, "provider_thinking_floor_and_pre_speech_hops");

    const fastBudget = assessGameLatencyBudget(
      { samples: 2, minMs: 2400, p50Ms: 3200, p95Ms: 4200, maxMs: 4200 },
      { samples: 2, minMs: 2400, p50Ms: 3200, p95Ms: 4200, maxMs: 4200 },
      [
        {
          promptLatencyMs: 3200,
          firstResponseMs: 3200,
          preSpeechTailMs: 0,
          assistantHops: 1,
          retrievalCalls: 0,
          gameToolCalls: 0,
          serialRetrievalChain: false,
        },
      ],
    );
    assert.equal(fastBudget.withinBudget, true);
    assert.equal(fastBudget.bottleneck, "within_budget");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("collectRunEvidence and renderEvidenceMarkdown preserve readings.presentationDelivery and multiplayer.speechDelivery", () => {
  const dir = mkdtempSync(join(tmpdir(), "companion-evidence-delivery-"));
  try {
    mkdirSync(join(dir, "trace"), { recursive: true });
    writeFileSync(
      join(dir, "trace", "paired-report.json"),
      JSON.stringify({
        state: "passed",
        reasonCode: "all_four_slices_passed",
        allSlicesPassed: true,
        durationSeconds: 120,
        daysRun: 1,
        days: [],
        readings: {
          presentationDelivery: {
            examined: 15,
            refused: [],
            cadence: { state: "measured", bubbles: 15, shortestGapMs: 7417, medianGapMs: 27878, gaps: 14 },
            turnsSeen: 15,
            chatReceipts: 0,
          },
        },
        multiplayer: {
          armedLines: 10,
          arrivedLines: 2,
          askedGates: 2,
          speechDelivery: {
            armedLines: 10,
            arrivedLines: 10,
            deliveryRate: 1,
            droppedSteps: [],
            presentationPieceCount: 15,
            bubbleBroadcastCount: 26,
          },
        },
      }),
      "utf8",
    );
    const collected = collectRunEvidence(dir);
    assert.deepEqual(collected.speechDelivery, {
      armedLines: 10,
      arrivedLines: 10,
      deliveryRate: 1,
      droppedSteps: [],
      presentationPieceCount: 15,
      bubbleBroadcastCount: 26,
      scheduledGatesArmed: 2,
      scheduledGatesArrived: 2,
      allArmedPlayerLines: 10,
    });
    assert.deepEqual(collected.presentationDelivery, {
      examined: 15,
      refused: 0,
      cadence: { state: "measured", bubbles: 15, shortestGapMs: 7417, medianGapMs: 27878, gaps: 14 },
      turnsSeen: 15,
      chatReceipts: 0,
    });
    const md = renderEvidenceMarkdown([collected]);
    assert.match(
      md,
      /speechDelivery: armedLines=10 arrivedLines=10 deliveryRate=1 droppedSteps=`\[\]` presentationPieceCount=15 bubbleBroadcastCount=26 \(scheduledGatesArrived=2\/2, allArmedPlayerLines=10\)/,
    );
    assert.match(md, /presentationDelivery: examined=15 refused=0 turnsSeen=15 chatReceipts=0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
