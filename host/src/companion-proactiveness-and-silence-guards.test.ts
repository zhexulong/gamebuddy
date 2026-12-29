import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";

import { CompanionLoop, isProviderEmptyCompletion, isProviderThinkingOnlyNoAnswer } from "./companion-loop.js";
import { SaveVisitStore, saveVisitStorePath } from "./save-visit-store.js";
import { FACT_PRODUCER, IDLE_INTENTION_SEMANTIC_KIND, PARTNER_PRESENCE_EDGE_SEMANTIC_KIND } from "./event-pump.js";
import { createExpressionTurnGate } from "./expression-turn-gate.js";
import { createStardewObservationTools } from "./extensions/stardew/tools/game-tools.js";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";

function makeThinkingOnlySession(options: {
  thinking: string;
  reasoning: number;
  output: number;
  stopReason?: string;
}) {
  const listeners = new Set<(event: unknown) => void>();
  const emit = (event: unknown) => {
    for (const listener of [...listeners]) listener(event);
  };
  return {
    async sendUserMessage(batch: string): Promise<void> {
      emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: batch }] } });
      const msg = {
        id: "assistant_thinking_only",
        role: "assistant",
        content: options.thinking.length > 0 ? [{ type: "thinking", thinking: options.thinking }] : [],
        usage: {
          input: 100,
          output: options.output,
          reasoning: options.reasoning,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 100 + options.output,
        },
        stopReason: options.stopReason ?? "stop",
      };
      emit({ type: "message_start", message: msg });
      emit({ type: "message_end", message: msg });
      emit({ type: "agent_settled", aborted: false });
    },
    async abort(): Promise<void> {},
    clearQueue(): void {},
    async waitForIdle(): Promise<void> {},
    subscribe(listener: (event: unknown) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function makeHighSalienceYieldSession(gate: ReturnType<typeof createExpressionTurnGate>) {
  const bridge = {
    state: {
      connected: true,
      sessionId: "s_high_salience",
      capabilities: [],
      catalogRevision: 1,
      enabledActionIds: [],
      snapshot: null,
      latestReceipt: null,
      latestReasonCode: null,
      catalogRegistrations: [],
    },
    scope: { integrationId: "stardew", saveId: "save_1", worldId: "world_1", playerId: "p_1", companionId: "c_1" },
  };
  const tools = createStardewObservationTools(bridge as never, undefined, gate);
  const yieldTool = tools.find((candidate) => candidate.name === "stardew_yield_turn");
  assert.ok(yieldTool !== undefined);

  const listeners = new Set<(event: unknown) => void>();
  const emit = (event: unknown) => {
    for (const listener of [...listeners]) listener(event);
  };
  const outcome = { terminated: false, resultText: "" };
  const session = {
    async sendUserMessage(batch: string): Promise<void> {
      emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: batch }] } });
      const callMsg = {
        id: "assistant_call",
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "stardew_yield_turn", arguments: {} }],
        stopReason: "toolUse",
      };
      emit({ type: "message_start", message: callMsg });
      emit({ type: "message_end", message: callMsg });
      const result = (await yieldTool.execute(
        "c1",
        {},
        new AbortController().signal,
        undefined,
        undefined as never,
      )) as {
        terminate?: boolean;
        content?: readonly { text?: string }[];
      };
      outcome.terminated = result.terminate === true;
      outcome.resultText = (result.content ?? []).map((p) => p.text ?? "").join("");
      emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "stardew_yield_turn", args: {} });
      emit({ type: "tool_execution_end", toolCallId: "c1", toolName: "stardew_yield_turn", result, isError: false });
      if (!outcome.terminated) {
        const reply = {
          id: "assistant_reply",
          role: "assistant",
          content: [{ type: "text", text: "刚回屋怎么累成这样，快坐下歇会儿。" }],
          stopReason: "stop",
        };
        emit({ type: "message_start", message: reply });
        emit({ type: "message_end", message: reply });
      }
      emit({ type: "agent_settled", aborted: false });
    },
    async abort(): Promise<void> {},
    clearQueue(): void {},
    async waitForIdle(): Promise<void> {},
    subscribe(listener: (event: unknown) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { session, outcome };
}

test("thinking_only_no_answer emits named diagnostic and fails closed instead of silent settle", async () => {
  const loop = new CompanionLoop(
    makeThinkingOnlySession({
      thinking: "我先想想她这会儿可能在干嘛…",
      reasoning: 140,
      output: 140,
      stopReason: "stop",
    }) as never,
    { beginPlayerBatch() {}, endBatch() {}, async presentNativeAssistantContent() {} },
  );
  let stderr = "";
  const prevWrite = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    loop.pump.enqueueFact(
      {
        source: "host_game_session",
        kind: "world_fact",
        eventId: "idle_1",
        sourceEventId: "idle_1",
        correlationId: "idle_1",
        revision: 1,
        occurredAtMs: 1,
        semanticKind: IDLE_INTENTION_SEMANTIC_KIND,
        payload: { kind: IDLE_INTENTION_SEMANTIC_KIND, timeOfDay: 1000, quietMs: 70_000, gapMs: 63_486, asked: 1 },
      },
      FACT_PRODUCER.idleIntention,
    );
    await assert.rejects(
      async () => await loop.flush(),
      (error: unknown) => isProviderEmptyCompletion(error) && isProviderThinkingOnlyNoAnswer(error),
    );
  } finally {
    process.stderr.write = prevWrite;
  }
  assert.match(stderr, /THINKING_ONLY_NO_ANSWER /u);
});

test("true zero-output empty_completion fails closed WITHOUT THINKING_ONLY_NO_ANSWER diagnostic", async () => {
  const loop = new CompanionLoop(
    makeThinkingOnlySession({ thinking: "", reasoning: 0, output: 0, stopReason: "stop" }) as never,
    { beginPlayerBatch() {}, endBatch() {}, async presentNativeAssistantContent() {} },
  );
  let stderr = "";
  const prevWrite = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    loop.pump.enqueuePlayerInput({
      source: "player_text",
      inputId: "p_empty",
      text: "在干嘛",
      locale: "zh-CN",
      timestampMs: 1,
    });
    await assert.rejects(
      async () => await loop.flush(),
      (error: unknown) => isProviderEmptyCompletion(error) && !isProviderThinkingOnlyNoAnswer(error),
    );
  } finally {
    process.stderr.write = prevWrite;
  }
  assert.doesNotMatch(stderr, /THINKING_ONLY_NO_ANSWER/u);
});

test("high-salience world wake (low-stamina exertion / gift / pass-out / 3d+ reunion) refuses stardew_yield_turn silence", async () => {
  const gate = createExpressionTurnGate();
  const { session, outcome } = makeHighSalienceYieldSession(gate);
  const loop = new CompanionLoop(session as never, {
    beginPlayerBatch() {},
    endBatch() {},
    async presentNativeAssistantContent() {},
  });
  loop.attachExpressionTurnGate(gate);
  loop.pump.enqueueFact(
    {
      source: "host_game_session",
      kind: "world_fact",
      eventId: "presence_exertion_1",
      sourceEventId: "presence_exertion_1",
      correlationId: "presence_exertion_1",
      revision: 2,
      occurredAtMs: 2,
      semanticKind: PARTNER_PRESENCE_EDGE_SEMANTIC_KIND,
      payload: {
        kind: PARTNER_PRESENCE_EDGE_SEMANTIC_KIND,
        timeOfDay: 2130,
        edgeKinds: ["exertion"],
        actors: ["player"],
        asked: 1,
      },
    },
    FACT_PRODUCER.partnerPresenceEdge,
  );
  await loop.flush();
  assert.equal(
    outcome.terminated,
    false,
    "high-salience wake must NOT be allowed to end silently via stardew_yield_turn",
  );
  assert.match(outcome.resultText, /^silent_turn_owes_the_player:/u);
});

test("SaveVisitStore isolates continuity x save entries and enforces high-water totalDays", async () => {
  const root = await canonicalTestRoot("gb-save-visit-store-");
  try {
    const store = new SaveVisitStore(saveVisitStorePath(root));
    const initialA = await store.read("save_alpha");
    assert.equal(initialA.lastVisitedTotalDays, null);

    const firstA = await store.recordSaveVisitTotalDays("save_alpha", 5);
    assert.equal(firstA.daysAbsent, 0);
    assert.equal(firstA.previousTotalDays, null);
    assert.equal((await store.read("save_alpha")).lastVisitedTotalDays, 5);

    const readB = await store.read("save_beta");
    assert.equal(readB.lastVisitedTotalDays, null, "save_beta must stay isolated when save_alpha updates");

    const reloadEarlier = await store.recordSaveVisitTotalDays("save_alpha", 3);
    assert.equal(reloadEarlier.daysAbsent, 0);
    assert.equal((await store.read("save_alpha")).lastVisitedTotalDays, 5, "save reloads never lower high-water mark");

    const reunion = await store.recordSaveVisitTotalDays("save_alpha", 9);
    assert.equal(reunion.daysAbsent, 4);
    assert.equal((await store.read("save_alpha")).lastVisitedTotalDays, 9);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
