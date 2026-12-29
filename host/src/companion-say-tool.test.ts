import assert from "node:assert/strict";
import test from "node:test";

import { companionArrivalFact } from "./companion-arrival-fact.js";
import { CompanionLoop } from "./companion-loop.js";
import {
  createCompanionTurnSpeechBridge,
  createStardewSayTool,
  STARDEW_SAY_TOOL_NAME,
} from "./companion-speech-tool.js";
import { FACT_PRODUCER, TURN_OPENING } from "./event-pump.js";
import { createExpressionTurnGate } from "./expression-turn-gate.js";
import { SILENT_TURN_CLOSED, createStardewObservationTools } from "./extensions/stardew/tools/game-tools.js";
import { assertFrozenFixedTools } from "./runtime-core.internal.js";
import { planToolSurface } from "./tool-surface.js";

const SNAPSHOT_PAYLOAD = Object.freeze({
  revision: 1,
  presentationLocale: "zh-CN",
  timeOfDay: 810,
  dayOfMonth: 5,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
  location: "Farm",
});

function enqueuePlayerLine(loop: CompanionLoop, id: string, text: string): void {
  loop.pump.enqueuePlayerInput({
    source: "player_text",
    inputId: `input_${id}`,
    eventId: `event_${id}`,
    text,
    locale: "zh-CN",
    timestampMs: 1,
  });
}

const textPart = (value: string) => Object.freeze({ type: "text" as const, text: value });
const toolCallPart = (id: string, name: string, args: Readonly<Record<string, unknown>>) =>
  Object.freeze({ type: "toolCall" as const, id, name, arguments: args });
const assistant = (content: readonly unknown[], stopReason: "stop" | "toolUse") =>
  Object.freeze({ role: "assistant" as const, content, stopReason, responseId: "resp_say_1" });

type Emit = (event: unknown) => void;

type ExecutableTool = {
  readonly name: string;
  readonly description: string;
  execute(toolCallId: string, params: unknown): Promise<unknown>;
};

function runTool(tool: ReturnType<typeof createStardewSayTool>, toolCallId: string, params: unknown): Promise<unknown> {
  return (tool as unknown as ExecutableTool).execute(toolCallId, params);
}

function mountedYieldTool(gate: ReturnType<typeof createExpressionTurnGate>): ExecutableTool {
  const connection = {
    state: {
      connected: true,
      sessionId: "sess_say",
      capabilities: [],
      catalogRevision: 1,
      enabledActionIds: [],
      snapshot: null,
      latestReceipt: null,
      latestReasonCode: null,
      catalogRegistrations: [],
    },
    scope: {
      integrationId: "stardew",
      saveId: "save_say",
      worldId: "world_say",
      playerId: "player_say",
      companionId: "companion_say",
    },
  };
  const tool = createStardewObservationTools(connection as never, undefined, gate).find(
    (entry) => entry.name === "stardew_yield_turn",
  );
  assert.ok(tool !== undefined);
  return tool as unknown as ExecutableTool;
}

function scriptedLoopSetup(
  runScript: (args: {
    batch: string;
    emit: Emit;
    sayTool: ReturnType<typeof createStardewSayTool>;
    yieldTool: ExecutableTool;
  }) => Promise<void>,
) {
  const gate = createExpressionTurnGate();
  const speechBridge = createCompanionTurnSpeechBridge();
  const sayTool = createStardewSayTool(speechBridge.speak);
  const yieldTool = mountedYieldTool(gate);
  const listeners = new Set<Emit>();
  const emit: Emit = (event) => {
    for (const listener of [...listeners]) listener(event);
  };
  const bubbles: Array<{ sourceEventId: string; text: string }> = [];
  const timeline: string[] = [];

  const session = {
    async sendUserMessage(batch: string): Promise<void> {
      emit({ type: "message_start", message: { role: "user", content: [textPart(batch)] } });
      await runScript({ batch, emit, sayTool, yieldTool });
      emit({ type: "agent_settled", aborted: false });
    },
    async abort(): Promise<void> {},
    clearQueue(): void {},
    async waitForIdle(): Promise<void> {},
    subscribe(listener: Emit): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const loop = new CompanionLoop(session as never, {
    beginPlayerBatch() {},
    endBatch() {},
    async presentNativeAssistantContent(content) {
      timeline.push(`bubble:${content.text}`);
      bubbles.push(content);
    },
  });
  loop.attachExpressionTurnGate(gate);
  speechBridge.bindLoop(loop);
  return { loop, sayTool, yieldTool, gate, bubbles, timeline };
}

test("stardew_say fails closed outside any active turn and delivers zero bubbles", async () => {
  const bridge = createCompanionTurnSpeechBridge();
  const unboundTool = createStardewSayTool(bridge.speak);
  const unboundResult = (await runTool(unboundTool, "c0", { text: "你好" })) as {
    details: { spoken: boolean; reasonCode?: string };
  };
  assert.equal(unboundResult.details.spoken, false);
  assert.equal(unboundResult.details.reasonCode, "no_active_turn");

  const fx = scriptedLoopSetup(async ({ emit }) => {
    const msg = assistant([textPart("好呀")], "stop");
    emit({ type: "message_start", message: msg });
    emit({ type: "message_end", message: msg });
  });
  const idleResult = (await runTool(fx.sayTool, "c1", { text: "提前偷跑" })) as {
    details: { spoken: boolean; reasonCode?: string };
  };
  assert.equal(idleResult.details.spoken, false);
  assert.equal(idleResult.details.reasonCode, "no_active_turn");
  assert.equal(fx.bubbles.length, 0);
});

test("stardew_say speaks mid-turn alongside a work tool and opens the silent-ending gate for stardew_yield_turn", async () => {
  let yieldOutcome: { details?: { reasonCode?: string }; terminate?: boolean } | undefined;
  const fx = scriptedLoopSetup(async ({ emit, sayTool, yieldTool }) => {
    const round1 = assistant(
      [
        toolCallPart("call_say", STARDEW_SAY_TOOL_NAME, { text: "好，我这就去收小桶。" }),
        toolCallPart("call_work", "stardew_plan_work", { script: "..." }),
      ],
      "toolUse",
    );
    emit({ type: "message_start", message: round1 });
    emit({ type: "message_end", message: round1 });

    emit({
      type: "tool_execution_start",
      toolCallId: "call_say",
      toolName: STARDEW_SAY_TOOL_NAME,
      args: { text: "好，我这就去收小桶。" },
    });
    const sayRes = await runTool(sayTool, "call_say", { text: "好，我这就去收小桶。" });
    emit({
      type: "tool_execution_end",
      toolCallId: "call_say",
      toolName: STARDEW_SAY_TOOL_NAME,
      result: sayRes,
      isError: false,
    });
    await Promise.resolve();

    emit({ type: "tool_execution_start", toolCallId: "call_work", toolName: "stardew_plan_work", args: {} });
    fx.timeline.push("work_executed");
    emit({
      type: "tool_execution_end",
      toolCallId: "call_work",
      toolName: "stardew_plan_work",
      result: { content: [] },
      isError: false,
    });

    const round2 = assistant([toolCallPart("call_yield", "stardew_yield_turn", {})], "toolUse");
    emit({ type: "message_start", message: round2 });
    emit({ type: "message_end", message: round2 });
    emit({ type: "tool_execution_start", toolCallId: "call_yield", toolName: "stardew_yield_turn", args: {} });
    yieldOutcome = (await yieldTool.execute("call_yield", {})) as typeof yieldOutcome;
    emit({
      type: "tool_execution_end",
      toolCallId: "call_yield",
      toolName: "stardew_yield_turn",
      result: yieldOutcome,
      isError: false,
    });
  });

  enqueuePlayerLine(fx.loop, "p1", "去看看小桶收了没");
  await fx.loop.flush();
  assert.equal(fx.bubbles.length, 1);
  assert.ok(fx.bubbles[0]!.text.includes("好，我这就去收小桶。"));
  assert.ok(
    fx.timeline.findIndex((entry) => entry.startsWith("bubble:")) < fx.timeline.indexOf("work_executed"),
    `expected bubble before work execution finished, timeline=${JSON.stringify(fx.timeline)}`,
  );
  assert.equal(yieldOutcome?.details?.reasonCode, SILENT_TURN_CLOSED);
  assert.equal(yieldOutcome?.terminate, true);
  assert.equal(fx.loop.pump.turnProduction, "worked");
  assert.equal(fx.loop.lastTurnDelivery?.delivered, 1);
});

test("stardew_say enforces one bubble per turn across repeated stardew_say calls and trailing assistant text", async () => {
  let secondSay:
    | { details?: { spoken?: boolean; reasonCode?: string }; content?: ReadonlyArray<{ text?: string }> }
    | undefined;
  const fx = scriptedLoopSetup(async ({ emit, sayTool }) => {
    const round1 = assistant(
      [
        toolCallPart("c1", STARDEW_SAY_TOOL_NAME, { text: "先给你留好东头的草莓。" }),
        toolCallPart("c2", STARDEW_SAY_TOOL_NAME, { text: "顺便再说一遍。" }),
        toolCallPart("c3", "stardew_plan_work", {}),
      ],
      "toolUse",
    );
    emit({ type: "message_start", message: round1 });
    emit({ type: "message_end", message: round1 });

    emit({ type: "tool_execution_start", toolCallId: "c1", toolName: STARDEW_SAY_TOOL_NAME, args: {} });
    const r1 = await runTool(sayTool, "c1", { text: "先给你留好东头的草莓。" });
    emit({ type: "tool_execution_end", toolCallId: "c1", toolName: STARDEW_SAY_TOOL_NAME, result: r1, isError: false });

    emit({ type: "tool_execution_start", toolCallId: "c2", toolName: STARDEW_SAY_TOOL_NAME, args: {} });
    secondSay = (await runTool(sayTool, "c2", { text: "顺便再说一遍。" })) as typeof secondSay;
    emit({
      type: "tool_execution_end",
      toolCallId: "c2",
      toolName: STARDEW_SAY_TOOL_NAME,
      result: secondSay,
      isError: false,
    });

    emit({ type: "tool_execution_start", toolCallId: "c3", toolName: "stardew_plan_work", args: {} });
    emit({
      type: "tool_execution_end",
      toolCallId: "c3",
      toolName: "stardew_plan_work",
      result: { content: [] },
      isError: false,
    });

    const round2 = assistant([textPart("我已经说完啦")], "stop");
    emit({ type: "message_start", message: round2 });
    emit({ type: "message_end", message: round2 });
  });

  enqueuePlayerLine(fx.loop, "p2", "今晚留东头的草莓给我");
  await fx.loop.flush();
  assert.equal(secondSay?.details?.spoken, false);
  assert.equal(secondSay?.details?.reasonCode, "already_spoken_this_turn");
  assert.match(String((secondSay?.content?.[0] as { text?: unknown } | undefined)?.text ?? ""), /empty reply/u);
  assert.equal(fx.bubbles.length, 1);
  assert.ok(fx.bubbles[0]!.text.includes("先给你留好东头的草莓。"));
  assert.equal(fx.bubbles[0]!.text.includes("我已经说完啦"), false);
  assert.equal(fx.loop.lastTurnDelivery?.delivered, 1);
});

test("steered user message mid-turn rearms stardew_say even when prior reply set producedText without toolSpeechBubble", async () => {
  let secondSay: { details?: { spoken?: boolean; reasonCode?: string } } | undefined;
  const fx = scriptedLoopSetup(async ({ emit, sayTool }) => {
    const round1 = assistant([textPart("我先去看一眼。")], "toolUse");
    emit({ type: "message_start", message: round1 });
    emit({ type: "message_end", message: round1 });

    // A brand-new steered player message arrives mid-turn while producedText === true and toolSpeechBubble === undefined.
    emit({ type: "message_start", message: { role: "user", content: [textPart("先弄草还是先搬石头？")] } });

    const round2 = assistant([toolCallPart("c2", STARDEW_SAY_TOOL_NAME, { text: "先割草，再搬石头。" })], "toolUse");
    emit({ type: "message_start", message: round2 });
    emit({ type: "message_end", message: round2 });
    emit({ type: "tool_execution_start", toolCallId: "c2", toolName: STARDEW_SAY_TOOL_NAME, args: {} });
    secondSay = (await runTool(sayTool, "c2", { text: "先割草，再搬石头。" })) as typeof secondSay;
    emit({
      type: "tool_execution_end",
      toolCallId: "c2",
      toolName: STARDEW_SAY_TOOL_NAME,
      result: secondSay,
      isError: false,
    });
    const round3 = assistant([], "stop");
    emit({ type: "message_start", message: round3 });
    emit({ type: "message_end", message: round3 });
  });

  enqueuePlayerLine(fx.loop, "p-steer-text", "刚才那句");
  await fx.loop.flush();
  assert.equal(
    secondSay?.details?.spoken,
    true,
    `expected stardew_say after steered user message to succeed, got ${JSON.stringify(secondSay?.details)}`,
  );
  assert.ok(fx.bubbles.some((bubble) => bubble.text.includes("先割草，再搬石头。")));
});

test("stardew_say removes duplicate trailing assistant text before it persists to the transcript", async () => {
  let trailing: { readonly content: ReadonlyArray<unknown> } | undefined;
  const fx = scriptedLoopSetup(async ({ emit, sayTool }) => {
    const round1 = assistant([toolCallPart("c1", STARDEW_SAY_TOOL_NAME, { text: "好，我这就去收小桶。" })], "toolUse");
    emit({ type: "message_start", message: round1 });
    emit({ type: "message_end", message: round1 });
    emit({ type: "tool_execution_start", toolCallId: "c1", toolName: STARDEW_SAY_TOOL_NAME, args: {} });
    const said = await runTool(sayTool, "c1", { text: "好，我这就去收小桶。" });
    emit({
      type: "tool_execution_end",
      toolCallId: "c1",
      toolName: STARDEW_SAY_TOOL_NAME,
      result: said,
      isError: false,
    });
    const round2 = assistant([textPart("我会把活干完，该说的也说了。")], "stop");
    trailing = round2;
    emit({ type: "message_start", message: round2 });
    emit({ type: "message_end", message: round2 });
  });
  enqueuePlayerLine(fx.loop, "p-persist", "去看看小桶收了没");
  await fx.loop.flush();
  assert.equal(fx.bubbles.length, 1);
  const textParts = (trailing?.content ?? []).filter(
    (part) => typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text",
  );
  assert.equal(textParts.length, 0);
});

test("stardew_say refuses blank, punctuation-only, or stage-direction-only lines without spending the bubble slot", async () => {
  const rejected: string[] = [];
  const fx = scriptedLoopSetup(async ({ emit, sayTool }) => {
    const round1 = assistant([toolCallPart("c1", STARDEW_SAY_TOOL_NAME, { text: "……" })], "toolUse");
    emit({ type: "message_start", message: round1 });
    emit({ type: "message_end", message: round1 });

    for (const bad of ["……", "*转头看着你*", "   "]) {
      const res = (await runTool(sayTool, "c_bad", { text: bad })) as {
        details: { spoken: boolean; reasonCode?: string };
      };
      assert.equal(res.details.spoken, false);
      rejected.push(res.details.reasonCode ?? "");
    }

    const round2 = assistant([textPart("真话还是能发出来。")], "stop");
    emit({ type: "message_start", message: round2 });
    emit({ type: "message_end", message: round2 });
  });

  enqueuePlayerLine(fx.loop, "p3", "发呆呢？");
  await fx.loop.flush();
  assert.equal(rejected.length, 3);
  assert.ok(rejected.every((code) => code.length > 0));
  assert.equal(fx.bubbles.length, 1);
  assert.ok(fx.bubbles[0]!.text.includes("真话还是能发出来。"));
});

test("stardew_say alone does not count as world work, and mounts only on the Game surface with documented text parameter", async () => {
  const fx = scriptedLoopSetup(async ({ emit, sayTool }) => {
    const round1 = assistant([toolCallPart("c1", STARDEW_SAY_TOOL_NAME, { text: "我在呢。" })], "toolUse");
    emit({ type: "message_start", message: round1 });
    emit({ type: "message_end", message: round1 });
    emit({ type: "tool_execution_start", toolCallId: "c1", toolName: STARDEW_SAY_TOOL_NAME, args: {} });
    const res = await runTool(sayTool, "c1", { text: "我在呢。" });
    emit({
      type: "tool_execution_end",
      toolCallId: "c1",
      toolName: STARDEW_SAY_TOOL_NAME,
      result: res,
      isError: false,
    });
  });

  enqueuePlayerLine(fx.loop, "p4", "你在干嘛");
  await fx.loop.flush();
  assert.equal(fx.bubbles.length, 1);
  assert.equal(fx.loop.pump.turnProduction, "spoke");

  const bridge = createCompanionTurnSpeechBridge();
  const tool = createStardewSayTool(bridge.speak);
  assertFrozenFixedTools(Object.freeze([tool]));
  assert.ok(tool.description.includes("`text`"), "tool description must document the `text` parameter");
  const gamePlan = planToolSurface({
    surface: "game",
    groups: [{ toolClass: "program", tools: [tool] }],
    extensions: [],
    registered: [],
  });
  const chatPlan = planToolSurface({
    surface: "chat",
    groups: [{ toolClass: "program", tools: [tool] }],
    extensions: [],
    registered: [],
  });
  assert.deepEqual([...gamePlan.mounted], [STARDEW_SAY_TOOL_NAME]);
  assert.deepEqual([...chatPlan.mounted], []);
  assert.equal(TURN_OPENING.playerInput, "player_input");
  const arrival = companionArrivalFact(SNAPSHOT_PAYLOAD);
  assert.ok(arrival !== null);
  assert.equal(FACT_PRODUCER.companionArrival.length > 0, true);
});

test("a new steered user message after an in-turn stardew_say bubble opens a fresh speech epoch (9afdf180 T17->T28 replay)", async () => {
  let secondSayOutcome: { details?: { spoken?: boolean; reasonCode?: string } } | undefined;
  const fx = scriptedLoopSetup(async ({ emit, sayTool, yieldTool }) => {
    // Epoch 1: night turn calls [stardew_plan_work, stardew_say] then stardew_yield_turn.
    const nightRound = assistant(
      [
        toolCallPart("n1", "stardew_plan_work", {}),
        toolCallPart("n2", STARDEW_SAY_TOOL_NAME, { text: "晚安，明早见。" }),
      ],
      "toolUse",
    );
    emit({ type: "message_start", message: nightRound });
    emit({ type: "message_end", message: nightRound });
    emit({ type: "tool_execution_start", toolCallId: "n1", toolName: "stardew_plan_work", args: {} });
    emit({
      type: "tool_execution_end",
      toolCallId: "n1",
      toolName: "stardew_plan_work",
      result: { content: [] },
      isError: false,
    });
    emit({ type: "tool_execution_start", toolCallId: "n2", toolName: STARDEW_SAY_TOOL_NAME, args: {} });
    const n2Res = await runTool(sayTool, "n2", { text: "晚安，明早见。" });
    emit({
      type: "tool_execution_end",
      toolCallId: "n2",
      toolName: STARDEW_SAY_TOOL_NAME,
      result: n2Res,
      isError: false,
    });

    const yieldRound = assistant([toolCallPart("y1", "stardew_yield_turn", {})], "toolUse");
    emit({ type: "message_start", message: yieldRound });
    emit({ type: "message_end", message: yieldRound });
    emit({ type: "tool_execution_start", toolCallId: "y1", toolName: "stardew_yield_turn", args: {} });
    const yRes = await (yieldTool as { execute(id: string, p: unknown): Promise<unknown> }).execute("y1", {});
    emit({
      type: "tool_execution_end",
      toolCallId: "y1",
      toolName: "stardew_yield_turn",
      result: yRes,
      isError: false,
    });

    // Queued morning steer arrives before agent_settled: a NEW user message starts inside the same session batch.
    emit({
      type: "message_start",
      message: { role: "user", content: [textPart("<world-facts>\n- 06:00 又过了一个时辰：0600\n</world-facts>")] },
    });

    const morningRound = assistant(
      [
        toolCallPart("m1", "stardew_plan_work", {}),
        toolCallPart("m2", STARDEW_SAY_TOOL_NAME, { text: "早啊，这就去地里看看。" }),
      ],
      "toolUse",
    );
    emit({ type: "message_start", message: morningRound });
    emit({ type: "message_end", message: morningRound });
    emit({ type: "tool_execution_start", toolCallId: "m1", toolName: "stardew_plan_work", args: {} });
    emit({
      type: "tool_execution_end",
      toolCallId: "m1",
      toolName: "stardew_plan_work",
      result: { content: [] },
      isError: false,
    });
    emit({ type: "tool_execution_start", toolCallId: "m2", toolName: STARDEW_SAY_TOOL_NAME, args: {} });
    secondSayOutcome = (await runTool(sayTool, "m2", { text: "早啊，这就去地里看看。" })) as typeof secondSayOutcome;
    emit({
      type: "tool_execution_end",
      toolCallId: "m2",
      toolName: STARDEW_SAY_TOOL_NAME,
      result: secondSayOutcome,
      isError: false,
    });
  });

  enqueuePlayerLine(fx.loop, "p5", "睡吧");
  await fx.loop.flush();
  assert.equal(
    secondSayOutcome?.details?.spoken,
    true,
    `expected morning stardew_say to succeed after steered user prompt, got ${JSON.stringify(secondSayOutcome)}`,
  );
  assert.equal(fx.bubbles.length, 2);
  assert.ok(fx.bubbles[0]!.text.includes("晚安，明早见。"));
  assert.ok(fx.bubbles[1]!.text.includes("早啊，这就去地里看看。"));
});

test("stardew_say + work settled supports both empty close and trailing stardew_yield_turn without losing the bubble", async () => {
  let sayToolText = "";
  const fx = scriptedLoopSetup(async ({ emit, sayTool }) => {
    const round1 = assistant(
      [
        toolCallPart("c1", STARDEW_SAY_TOOL_NAME, { text: "这就去池塘甩两杆。" }),
        toolCallPart("c2", "stardew_plan_work", {}),
      ],
      "toolUse",
    );
    emit({ type: "message_start", message: round1 });
    emit({ type: "message_end", message: round1 });
    emit({ type: "tool_execution_start", toolCallId: "c1", toolName: STARDEW_SAY_TOOL_NAME, args: {} });
    const sayRes = (await runTool(sayTool, "c1", { text: "这就去池塘甩两杆。" })) as {
      content?: readonly { text?: string }[];
    };
    sayToolText = sayRes.content?.map((p) => p.text ?? "").join("") ?? "";
    emit({
      type: "tool_execution_end",
      toolCallId: "c1",
      toolName: STARDEW_SAY_TOOL_NAME,
      result: sayRes,
      isError: false,
    });
    emit({ type: "tool_execution_start", toolCallId: "c2", toolName: "stardew_plan_work", args: {} });
    emit({
      type: "tool_execution_end",
      toolCallId: "c2",
      toolName: "stardew_plan_work",
      result: { content: [] },
      isError: false,
    });

    const emptyClose = assistant([], "stop");
    emit({ type: "message_start", message: emptyClose });
    emit({ type: "message_end", message: emptyClose });
  });

  enqueuePlayerLine(fx.loop, "p6", "下午打算干啥？");
  await fx.loop.flush();
  assert.equal(fx.bubbles.length, 1);
  assert.ok(fx.bubbles[0]!.text.includes("这就去池塘甩两杆。"));
  assert.equal(fx.loop.pump.turnProduction, "worked");
  assert.equal(fx.loop.lastTurnDelivery?.delivered, 1);
  assert.match(sayToolText, /stardew_yield_turn/u, "stardew_say result names stardew_yield_turn as a clean close");

  let yieldOutcome: { details?: { closed?: boolean }; terminate?: boolean } | undefined;
  const fxYield = scriptedLoopSetup(async ({ emit, sayTool, yieldTool }) => {
    const round1 = assistant(
      [
        toolCallPart("c1", STARDEW_SAY_TOOL_NAME, { text: "好，我过去看一圈。" }),
        toolCallPart("c2", "stardew_plan_work", {}),
      ],
      "toolUse",
    );
    emit({ type: "message_start", message: round1 });
    emit({ type: "message_end", message: round1 });
    emit({ type: "tool_execution_start", toolCallId: "c1", toolName: STARDEW_SAY_TOOL_NAME, args: {} });
    const sayRes = await runTool(sayTool, "c1", { text: "好，我过去看一圈。" });
    emit({
      type: "tool_execution_end",
      toolCallId: "c1",
      toolName: STARDEW_SAY_TOOL_NAME,
      result: sayRes,
      isError: false,
    });
    emit({ type: "tool_execution_start", toolCallId: "c2", toolName: "stardew_plan_work", args: {} });
    emit({
      type: "tool_execution_end",
      toolCallId: "c2",
      toolName: "stardew_plan_work",
      result: { content: [] },
      isError: false,
    });

    const round2 = assistant([toolCallPart("c3", "stardew_yield_turn", {})], "toolUse");
    emit({ type: "message_start", message: round2 });
    emit({ type: "message_end", message: round2 });
    emit({ type: "tool_execution_start", toolCallId: "c3", toolName: "stardew_yield_turn", args: {} });
    yieldOutcome = (await yieldTool.execute("c3", {})) as typeof yieldOutcome;
    emit({
      type: "tool_execution_end",
      toolCallId: "c3",
      toolName: "stardew_yield_turn",
      result: yieldOutcome,
      isError: false,
    });
  });

  enqueuePlayerLine(fxYield.loop, "p6_yield", "那去看看？");
  await fxYield.loop.flush();
  assert.equal(yieldOutcome?.terminate, true);
  assert.equal(yieldOutcome?.details?.closed, true);
  assert.equal(fxYield.bubbles.length, 1);
  assert.ok(fxYield.bubbles[0]!.text.includes("好，我过去看一圈。"));
  assert.equal(fxYield.loop.lastTurnDelivery?.delivered, 1);

  const bridge = createCompanionTurnSpeechBridge();
  const tool = createStardewSayTool(bridge.speak);
  assert.match(
    tool.description,
    /call `?stardew_yield_turn`?/iu,
    "stardew_say description allows structured stardew_yield_turn termination instead of forcing empty replies",
  );
  assert.match(
    tool.description,
    /ends the turn immediately/iu,
    "stardew_say description must warn that plain text without tools ends the turn immediately",
  );
  assert.doesNotMatch(
    tool.description,
    /whenever you mean to move, check, or work now, pair `?stardew_say`?|save speech for|routine solo narration/iu,
    "stardew_say description must describe turn-loop mechanics rather than governing when she speaks or narrates",
  );
  assert.match(
    tool.description,
    /1 turn = 1 bubble|already_delivered/iu,
    "stardew_say description must state single-bubble turn-slot mechanics",
  );
});

test("stardew_say tells the companion to speak after at most one parallel retrieval round when the player is waiting", () => {
  const bridge = createCompanionTurnSpeechBridge();
  const tool = createStardewSayTool(bridge.speak) as unknown as ExecutableTool;
  assert.match(tool.description, /WHEN THE TURN OPENS WITH THE PLAYER'S OWN WORDS/);
  assert.match(tool.description, /at most ONE parallel round of memory\/lookup tools/);
  assert.match(tool.description, /call `stardew_say` on the next step/);
});

test("stardew_say refuses pure bracket actions and asterisk stage directions (including mixed prose) without spending the bubble slot", async () => {
  const refused: Array<{ input: string; spoken: boolean; reasonCode: string | undefined; text: string }> = [];
  let audioTagMixedOutcome: { details?: { spoken?: boolean; text?: string } } | undefined;
  let cleanFollowupOutcome: { details?: { spoken?: boolean; text?: string } } | undefined;
  let steerHintText = "";

  const fx = scriptedLoopSetup(async ({ emit, sayTool }) => {
    const round1 = assistant(
      [toolCallPart("c_bad_start", STARDEW_SAY_TOOL_NAME, { text: "（转头看着你）" })],
      "toolUse",
    );
    emit({ type: "message_start", message: round1 });
    emit({ type: "message_end", message: round1 });

    for (const bad of [
      "（转头看着你）",
      "(looks over)",
      "（在去矿洞的路上，雨还没停。）",
      "[pause]",
      "（轻声）",
      "（转头看着你）。",
      "*转头看着你*",
      "*擦了擦额头上的汗* 这片地总算浇完了。",
      "早安 *朝你点点头*",
    ]) {
      const res = (await runTool(sayTool, "c_bad", { text: bad })) as {
        content?: readonly { text?: string }[];
        details: { spoken: boolean; reasonCode?: string };
      };
      refused.push({
        input: bad,
        spoken: res.details.spoken,
        reasonCode: res.details.reasonCode,
        text: res.content?.map((p) => p.text ?? "").join("") ?? "",
      });
    }

    // Pure spoken line after all refusals must still succeed once in the same turn.
    cleanFollowupOutcome = (await runTool(sayTool, "c_clean", {
      text: "雨下着呢，我先去看看矿洞门口。",
    })) as typeof cleanFollowupOutcome;
    const cleanContent = (cleanFollowupOutcome as { content?: readonly { text?: string }[] })?.content ?? [];
    steerHintText = cleanContent.map((p) => p.text ?? "").join("");

    // New steered user prompt re-arms epoch; an inline audio tag + real spoken words remains speakable.
    emit({ type: "message_start", message: { role: "user", content: [textPart("那小心点。")] } });
    audioTagMixedOutcome = (await runTool(sayTool, "c_audio", {
      text: "（轻声）好，这就拿镐子过去。",
    })) as typeof audioTagMixedOutcome;
    const emptyClose = assistant([], "stop");
    emit({ type: "message_start", message: emptyClose });
    emit({ type: "message_end", message: emptyClose });
  });

  enqueuePlayerLine(fx.loop, "p_stage_gate", "下雨天去哪？");
  await fx.loop.flush();

  assert.equal(refused.length, 9);
  assert.ok(
    refused.every((entry) => entry.spoken === false && (entry.reasonCode?.length ?? 0) > 0),
    `expected all 9 inputs refused, got ${JSON.stringify(refused)}`,
  );
  assert.ok(
    refused
      .filter((entry) => entry.input.includes("*"))
      .every((entry) => entry.reasonCode === "stage_direction_not_allowed"),
    `asterisk stage-direction inputs must report stage_direction_not_allowed, got ${JSON.stringify(refused)}`,
  );
  assert.equal(cleanFollowupOutcome?.details?.spoken, true);
  assert.equal(audioTagMixedOutcome?.details?.spoken, true);
  assert.equal(fx.bubbles.length, 2);
  assert.match(steerHintText, /new steered player message|later prompt inside this run/iu);

  const bridge = createCompanionTurnSpeechBridge();
  const tool = createStardewSayTool(bridge.speak) as unknown as ExecutableTool;
  assert.match(tool.description, /stardew_express_emote/u);
  assert.match(tool.description, /stardew_face_direction/u);
});
