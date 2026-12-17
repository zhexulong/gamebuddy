import assert from "node:assert/strict";
import test from "node:test";

import { CompanionLoop } from "./companion-loop.js";
import { FACT_PRODUCER } from "./event-pump.js";

test("player_input tool-only Turn 1 steers Turn 2 pure-text reply immediately and skips continuation after stardew_plan_work", async () => {
  const listeners = new Set<(event: unknown) => void>();
  const emit = (event: unknown) => {
    for (const listener of [...listeners]) listener(event);
  };
  const steers: string[] = [];
  const sentMessages: Array<{ text: string; deliverAs?: string | undefined }> = [];

  const session = {
    async steer(text: string) {
      steers.push(text);
    },
    async sendUserMessage(text: string, options?: { deliverAs?: string }) {
      sentMessages.push({ text, deliverAs: options?.deliverAs });
      emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });

      // Turn 1: model runs stardew_plan_work with zero text (DeepSeek toolUse text swallow).
      const m1 = { id: "a1", role: "assistant", content: [], stopReason: "pending" };
      emit({ type: "message_start", message: m1 });
      emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "stardew_plan_work" });
      emit({ type: "tool_execution_end", toolCallId: "t1", toolName: "stardew_plan_work" });
      emit({
        type: "message_end",
        message: {
          id: "a1",
          role: "assistant",
          content: [{ type: "toolCall", id: "t1", name: "stardew_plan_work", arguments: {} }],
          stopReason: "toolUse",
        },
      });

      assert.equal(steers.length, 1, "steer must be queued right after Turn 1 tool-only message_end");

      // Turn 2: Pi delivers steer -> model answers with pure text and stopReason="stop".
      const reply = "刚到地头，两只小桶正投着咖啡豆，熔炉我还得去敲点铜矿。";
      const m2 = { id: "a2", role: "assistant", content: [{ type: "text", text: reply }], stopReason: "stop" };
      emit({ type: "message_start", message: m2 });
      emit({
        type: "message_update",
        message: m2,
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: reply },
      });
      emit({ type: "message_end", message: m2 });
      emit({ type: "agent_settled", aborted: false });
    },
    subscribe(listener: (event: unknown) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const presented: string[] = [];
  const loop = new CompanionLoop(session as never, {
    beginPlayerBatch() {},
    endBatch() {},
    async presentNativeAssistantContent(content) {
      presented.push(content.text);
    },
  });
  loop.pump.enqueuePlayerInput({
    source: "player_text",
    inputId: "in_exec",
    eventId: "ev_exec",
    text: "你那边进展怎么样了？",
    locale: "zh-CN",
    timestampMs: 1_000,
  });

  const outcome = await loop.flush();
  assert.equal(outcome, "completed");
  assert.equal(steers.length, 1);
  assert.equal(sentMessages.length, 1, "stardew_plan_work already submitted -> no extra followUp turn needed");
  assert.equal(presented.length, 1);
  assert.match(presented[0]!, /咖啡豆/);
});

test("player_input read-only prep Turn 1 steers Turn 2 bubble BEFORE running silent Turn 3 work continuation", async () => {
  const listeners = new Set<(event: unknown) => void>();
  const emit = (event: unknown) => {
    for (const listener of [...listeners]) listener(event);
  };
  const steers: string[] = [];
  const sentMessages: Array<{ text: string; deliverAs?: string | undefined }> = [];
  const timeline: string[] = [];

  const session = {
    async steer(text: string) {
      steers.push(text);
    },
    async sendUserMessage(text: string, options?: { deliverAs?: string }) {
      sentMessages.push({ text, deliverAs: options?.deliverAs });
      if (sentMessages.length === 1) {
        emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });
        const m1 = { id: "a1", role: "assistant", content: [], stopReason: "pending" };
        emit({ type: "message_start", message: m1 });
        emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "stardew_look_up" });
        emit({ type: "tool_execution_end", toolCallId: "t1", toolName: "stardew_look_up" });
        emit({
          type: "message_end",
          message: {
            id: "a1",
            role: "assistant",
            content: [{ type: "toolCall", id: "t1", name: "stardew_look_up", arguments: {} }],
            stopReason: "toolUse",
          },
        });
        assert.equal(steers.length, 1, "must steer after read-only prep tool without text");

        const reply = "行，我这就出门看看桶和炉子。";
        const m2 = { id: "a2", role: "assistant", content: [{ type: "text", text: reply }], stopReason: "stop" };
        emit({ type: "message_start", message: m2 });
        emit({
          type: "message_update",
          message: m2,
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: reply },
        });
        emit({ type: "message_end", message: m2 });
        emit({ type: "agent_settled", aborted: false });
        return;
      }

      // Turn 3 continuation leg: must execute AFTER bubble already landed!
      timeline.push("continuation_start");
      emit({ type: "tool_execution_start", toolCallId: "t2", toolName: "stardew_plan_work" });
      emit({ type: "tool_execution_end", toolCallId: "t2", toolName: "stardew_plan_work" });
      emit({
        type: "message_end",
        message: {
          id: "a3",
          role: "assistant",
          content: [{ type: "toolCall", id: "t2", name: "stardew_plan_work", arguments: {} }],
          stopReason: "toolUse",
        },
      });
      emit({ type: "agent_settled", aborted: false });
    },
    subscribe(listener: (event: unknown) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const presented: string[] = [];
  const loop = new CompanionLoop(session as never, {
    beginPlayerBatch() {},
    endBatch() {},
    async presentNativeAssistantContent(content) {
      presented.push(content.text);
      timeline.push("bubble_delivered");
    },
  });
  loop.pump.enqueuePlayerInput({
    source: "player_text",
    inputId: "in_prep",
    eventId: "ev_prep",
    text: "把农场上的桶和熔炉都用起来。",
    locale: "zh-CN",
    timestampMs: 2_000,
  });

  const outcome = await loop.flush();
  assert.equal(outcome, "completed");
  assert.equal(presented.length, 1);
  assert.match(presented[0]!, /出门看看/);
  assert.equal(sentMessages.length, 2, "must trigger Turn 3 work continuation after delivering reply");
  assert.deepEqual(timeline, ["bubble_delivered", "continuation_start"]);
  assert.equal(loop.pump.turnProduction, "worked");
});

test("memory-lookup Q&A or world_fact turn does NOT trigger Stardew work continuation or world steer", async () => {
  const listeners = new Set<(event: unknown) => void>();
  const emit = (event: unknown) => {
    for (const listener of [...listeners]) listener(event);
  };
  const steers: string[] = [];
  const sentMessages: string[] = [];

  const session = {
    async steer(text: string) {
      steers.push(text);
    },
    async sendUserMessage(text: string) {
      sentMessages.push(text);
      emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });
      const m1 = { id: "a1", role: "assistant", content: [], stopReason: "pending" };
      emit({ type: "message_start", message: m1 });
      emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "ctx_search" });
      emit({ type: "tool_execution_end", toolCallId: "t1", toolName: "ctx_search" });
      emit({
        type: "message_end",
        message: {
          id: "a1",
          role: "assistant",
          content: [{ type: "toolCall", id: "t1", name: "ctx_search", arguments: {} }],
          stopReason: "toolUse",
        },
      });
      if (steers.length > 0) {
        const reply = "昨天你跟我说过下雨只喝热姜茶。";
        const m2 = { id: "a2", role: "assistant", content: [{ type: "text", text: reply }], stopReason: "stop" };
        emit({ type: "message_start", message: m2 });
        emit({
          type: "message_update",
          message: m2,
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: reply },
        });
        emit({ type: "message_end", message: m2 });
      }
      emit({ type: "agent_settled", aborted: false });
    },
    subscribe(listener: (event: unknown) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  // Case A: player asks memory question via ctx_search -> steers reply, does NOT force Stardew continuation
  const loopA = new CompanionLoop(session as never, {
    beginPlayerBatch() {},
    endBatch() {},
    async presentNativeAssistantContent() {},
  });
  loopA.pump.enqueuePlayerInput({
    source: "player_text",
    inputId: "in_qa",
    eventId: "ev_qa",
    text: "我之前说下雨天喜欢喝啥来着？",
    locale: "zh-CN",
    timestampMs: 3_000,
  });
  await loopA.flush();
  assert.equal(steers.length, 1);
  assert.equal(sentMessages.length, 1, "memory Q&A already answered -> must not force Stardew continuation");

  // Case B: world_fact silent tool turn -> never steers
  steers.length = 0;
  sentMessages.length = 0;
  loopA.pump.enqueueFact(
    {
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "wf_day",
      sourceEventId: "wf_day",
      correlationId: "wf_day",
      revision: 1,
      occurredAtMs: 4_000,
      semanticKind: "day_started",
      payload: { totalDays: 12 },
    },
    FACT_PRODUCER.adapterIngress,
  );
  await loopA.flush();
  assert.equal(steers.length, 0);
  assert.equal(sentMessages.length, 1);
});

test("player_input ack-first steer fires at most ONCE per batch even if Turn 2 ignores steer and runs another tool", async () => {
  const listeners = new Set<(event: unknown) => void>();
  const emit = (event: unknown) => {
    for (const listener of [...listeners]) listener(event);
  };
  const steers: string[] = [];
  const session = {
    async steer(text: string) {
      steers.push(text);
    },
    async sendUserMessage(text: string) {
      emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });
      for (const id of ["a1", "a2"]) {
        emit({ type: "message_start", message: { id, role: "assistant", content: [], stopReason: "pending" } });
        emit({ type: "tool_execution_start", toolCallId: `c_${id}`, toolName: "stardew_observe" });
        emit({ type: "tool_execution_end", toolCallId: `c_${id}`, toolName: "stardew_observe" });
        emit({
          type: "message_end",
          message: {
            id,
            role: "assistant",
            content: [{ type: "toolCall", id: `c_${id}`, name: "stardew_observe", arguments: {} }],
            stopReason: "toolUse",
          },
        });
      }
      const m3 = { id: "a3", role: "assistant", content: [{ type: "text", text: "看清地头了。" }], stopReason: "stop" };
      emit({ type: "message_start", message: m3 });
      emit({
        type: "message_update",
        message: m3,
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "看清地头了。" },
      });
      emit({ type: "message_end", message: m3 });
      emit({ type: "agent_settled", aborted: false });
    },
    subscribe(listener: (event: unknown) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const loop = new CompanionLoop(session as never, {
    beginPlayerBatch() {},
    endBatch() {},
    async presentNativeAssistantContent() {},
  });
  loop.pump.enqueuePlayerInput({
    source: "player_text",
    inputId: "in_cap",
    eventId: "ev_cap",
    text: "东头怎么样了？",
    locale: "zh-CN",
    timestampMs: 5_000,
  });
  await loop.flush();
  assert.equal(steers.length, 1, "steer must stay bounded at 1 per batch to prevent steer loops");
});
