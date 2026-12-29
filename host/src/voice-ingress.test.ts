import assert from "node:assert/strict";
import test from "node:test";

import { createChatEventStream, type ChatEventStream } from "./tavern/chat-event-stream.js";
import type { BrowserEventV1 } from "./tavern/browser-contract/index.js";
import {
  boundVoiceAsrFailure,
  boundVoicePartialTranscriptText,
  createDesktopVoiceIngress,
  startVoiceIngressLane,
  type DesktopVoiceIngressPort,
} from "./voice-ingress.js";
import {
  MAX_VOICE_ASR_FAILURE_REASON_CODE_CHARS,
  type FinalVoiceInput,
  type VoiceChatSelectionBinding,
  type VoiceDraftSaveInput,
  type VoiceDraftSnapshot,
  type VoiceDraftTarget,
} from "./voice.js";
import type { VoiceAsrFailure, VoicePartialTranscript } from "./voice-gateway-client.js";
import type { VoicePollingSupervisorOptions } from "./voice-polling.js";

type IngressHooks = Readonly<{
  bootstrapSession?: (sessionId: string) => Promise<void>;
  pollEvents?: (sessionId: string | undefined) => Promise<void>;
}>;

function deferredVoid(): Readonly<{ promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void }> {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = () => resolvePromise();
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createIngressHarness(hooks: IngressHooks = {}) {
  const listeners = {
    final: new Set<(input: FinalVoiceInput) => void>(),
    partial: new Set<(partial: VoicePartialTranscript) => void>(),
    asr: new Set<(failure: VoiceAsrFailure) => void>(),
  };
  const state = {
    bootstrapCalls: [] as string[],
    pollCalls: [] as (string | undefined)[],
    unsubscribeCalls: { final: 0, partial: 0, asr: 0 },
  };
  const port: DesktopVoiceIngressPort = {
    bootstrapSession: async (sessionId) => {
      state.bootstrapCalls.push(sessionId);
      if (hooks.bootstrapSession !== undefined) await hooks.bootstrapSession(sessionId);
    },
    pollEvents: (sessionId) => {
      state.pollCalls.push(sessionId);
      return hooks.pollEvents === undefined ? Promise.resolve() : hooks.pollEvents(sessionId);
    },
    onFinalTranscript: (listener) => {
      listeners.final.add(listener);
      return () => {
        listeners.final.delete(listener);
        state.unsubscribeCalls.final += 1;
      };
    },
    onPartialTranscript: (listener) => {
      listeners.partial.add(listener);
      return () => {
        listeners.partial.delete(listener);
        state.unsubscribeCalls.partial += 1;
      };
    },
    onAsrFailure: (listener) => {
      listeners.asr.add(listener);
      return () => {
        listeners.asr.delete(listener);
        state.unsubscribeCalls.asr += 1;
      };
    },
  };
  const ingress = createDesktopVoiceIngress(port);
  return {
    port,
    ingress,
    state,
    listenerCounts: () =>
      Object.freeze({
        final: listeners.final.size,
        partial: listeners.partial.size,
        asr: listeners.asr.size,
      }),
    emitFinal: (input: FinalVoiceInput) => {
      for (const listener of [...listeners.final]) listener(input);
    },
    emitPartial: (partial: VoicePartialTranscript) => {
      for (const listener of [...listeners.partial]) listener(partial);
    },
    emitAsrFailure: (failure: VoiceAsrFailure) => {
      for (const listener of [...listeners.asr]) listener(failure);
    },
  };
}

function createPollingHarness() {
  const state = {
    scheduled: [] as Array<() => void>,
    scheduledDelays: [] as number[],
    clearCalls: 0,
  };
  const polling: VoicePollingSupervisorOptions = {
    intervalMs: 50,
    setInterval: (callback, delayMs) => {
      state.scheduled.push(callback);
      state.scheduledDelays.push(delayMs);
      return { callback } as unknown as ReturnType<typeof setInterval>;
    },
    clearInterval: () => {
      state.clearCalls += 1;
    },
  };
  return { polling, state };
}

function createDraftTargetHarness(initialSelection: VoiceChatSelectionBinding, initialDraft: VoiceDraftSnapshot) {
  const state = {
    selection: Object.freeze({ ...initialSelection }),
    draft: Object.freeze({ ...initialDraft }),
    selectionReads: 0,
    draftReads: 0,
    saves: [] as VoiceDraftSaveInput[],
    beforeSave: undefined as (() => void) | undefined,
  };
  const target: VoiceDraftTarget = {
    readActiveSelection() {
      state.selectionReads += 1;
      return Object.freeze({ ...state.selection });
    },
    readDraft(_selection) {
      state.draftReads += 1;
      return Object.freeze({ ...state.draft });
    },
    saveDraft(_selection, input) {
      state.saves.push({ ...input });
      const concurrent = state.beforeSave;
      state.beforeSave = undefined;
      concurrent?.();
      if (state.draft.revision !== input.expectedDraftRevision) throw new Error("chat_draft_revision_conflict");
      state.draft = Object.freeze({ revision: state.draft.revision + 1, text: input.text });
      return Object.freeze({ ...state.draft });
    },
  };
  return { state, target };
}

function submitRecorder() {
  const submissions: Array<Readonly<{ transcript: FinalVoiceInput; draft: VoiceDraftSnapshot }>> = [];
  return {
    submissions,
    submit: (transcript: FinalVoiceInput, draft: VoiceDraftSnapshot) => {
      submissions.push(Object.freeze({ transcript, draft }));
    },
  };
}

function finalVoice(text = "继续探索", inputId = "voice_input_01"): FinalVoiceInput {
  return {
    sessionId: "desktop_ptt",
    sourceEventId: "voice_source_01",
    inputId,
    text,
    locale: "zh-CN",
    providerId: "fake-asr",
    modelRevision: "v1",
    timestampMs: 10,
    actualFormat: { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" },
  };
}

function partialVoice(text = "说了一半", inputId = "voice_input_01"): VoicePartialTranscript {
  return { sessionId: "desktop_ptt", inputId, text };
}

function asrFailure(reasonCode: string, overrides: Partial<VoiceAsrFailure> = {}): VoiceAsrFailure {
  return {
    sessionId: "desktop_ptt",
    inputId: "voice_input_01",
    locale: "zh-CN",
    providerId: "fake-asr",
    modelRevision: "v1",
    reasonCode,
    timestampMs: 10,
    noSpeech: false,
    ...overrides,
  };
}

function streamSequence(stream: ChatEventStream): number {
  const decoded = stream.decodeCursor(stream.cursor);
  assert.notEqual(decoded, null);
  return decoded!.sequence;
}

async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`voice_ingress_test_wait_timeout:${label}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
}

const binding: VoiceChatSelectionBinding = Object.freeze({ chatThreadId: "chat_thread_01", selectionGeneration: 1 });

test("empty ChatDraft auto-submits a final transcript exactly once", async () => {
  const initialDrafts: readonly VoiceDraftSnapshot[] = [
    { revision: 0, text: null },
    { revision: 2, text: "  \n\t  " },
  ];
  for (const initialDraft of initialDrafts) {
    const ingressHarness = createIngressHarness();
    const pollingHarness = createPollingHarness();
    const { state, target } = createDraftTargetHarness(binding, initialDraft);
    const recorder = submitRecorder();
    const lane = await startVoiceIngressLane({
      ingress: ingressHarness.ingress,
      binding,
      target,
      submit: recorder.submit,
      polling: pollingHarness.polling,
    });
    const input = finalVoice("继续探索");
    ingressHarness.emitFinal(input);
    ingressHarness.emitFinal(input);
    await waitUntil(() => recorder.submissions.length === 1, "auto submit");
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    assert.equal(recorder.submissions.length, 1, "duplicate inputId must not submit twice");
    assert.deepEqual(recorder.submissions[0]!.transcript, input);
    assert.deepEqual(recorder.submissions[0]!.draft, initialDraft);
    assert.equal(state.selectionReads, 1);
    assert.equal(state.draftReads, 1);
    assert.equal(state.saves.length, 0);
    assert.deepEqual(state.draft, initialDraft);
    assert.deepEqual(ingressHarness.state.bootstrapCalls, ["desktop_ptt"]);
    assert.deepEqual(ingressHarness.state.pollCalls, ["desktop_ptt"]);
    await lane.stop();
    assert.deepEqual(ingressHarness.listenerCounts(), { final: 0, partial: 0, asr: 0 });
  }
});

test("non-empty ChatDraft is preserved untouched as kept_nonempty_draft", async () => {
  const ingressHarness = createIngressHarness();
  const pollingHarness = createPollingHarness();
  const initialDraft: VoiceDraftSnapshot = { revision: 5, text: "玩家正在输入的内容" };
  const { state, target } = createDraftTargetHarness(binding, initialDraft);
  const recorder = submitRecorder();
  const lane = await startVoiceIngressLane({
    ingress: ingressHarness.ingress,
    binding,
    target,
    submit: recorder.submit,
    polling: pollingHarness.polling,
  });
  ingressHarness.emitFinal(finalVoice("继续探索"));
  await waitUntil(() => state.draftReads === 1, "draft read");
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  assert.equal(state.selectionReads, 1);
  assert.equal(state.draftReads, 1);
  assert.equal(state.saves.length, 0);
  assert.equal(recorder.submissions.length, 0);
  assert.deepEqual(state.draft, initialDraft);
  await lane.stop();
});

test("concurrent draft revision conflict preserves the player's latest edit", async () => {
  const manualIngress = createIngressHarness();
  const manualPolling = createPollingHarness();
  const manualHarness = createDraftTargetHarness(binding, { revision: 2, text: "玩家旧草稿" });
  manualHarness.state.beforeSave = () => {
    manualHarness.state.draft = Object.freeze({ revision: 3, text: "玩家最新编辑" });
  };
  const manualRecorder = submitRecorder();
  const manualLane = await startVoiceIngressLane({
    ingress: manualIngress.ingress,
    binding,
    target: manualHarness.target,
    submit: manualRecorder.submit,
    mode: "manual_confirm",
    polling: manualPolling.polling,
  });
  manualIngress.emitFinal(finalVoice("语音识别结果"));
  await waitUntil(() => manualHarness.state.saves.length === 1, "draft save attempt");
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(manualHarness.state.saves, [{ expectedDraftRevision: 2, text: "语音识别结果" }]);
  assert.deepEqual(manualHarness.state.draft, { revision: 3, text: "玩家最新编辑" });
  assert.equal(manualHarness.state.draftReads, 1);
  assert.equal(manualRecorder.submissions.length, 0);
  await manualLane.stop();

  const autoIngress = createIngressHarness();
  const autoPolling = createPollingHarness();
  const autoHarness = createDraftTargetHarness(binding, { revision: 4, text: "   " });
  const attempts: number[] = [];
  const autoLane = await startVoiceIngressLane({
    ingress: autoIngress.ingress,
    binding,
    target: autoHarness.target,
    submit: async (_transcript, draft) => {
      attempts.push(draft.revision);
      autoHarness.state.draft = Object.freeze({ revision: draft.revision + 1, text: "玩家抢先编辑" });
      throw new Error("chat_draft_revision_conflict");
    },
    polling: autoPolling.polling,
  });
  const voice = finalVoice("不能覆盖玩家编辑");
  autoIngress.emitFinal(voice);
  autoIngress.emitFinal(voice);
  await waitUntil(() => attempts.length === 1, "submit attempt");
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(attempts, [4]);
  assert.deepEqual(autoHarness.state.draft, { revision: 5, text: "玩家抢先编辑" });
  assert.equal(autoHarness.state.saves.length, 0);
  await autoLane.stop();
});

test("stale final_transcript is rejected after a chat switch or selectionGeneration change", async () => {
  const staleScenarios: readonly Readonly<{ name: string; active: VoiceChatSelectionBinding }>[] = [
    { name: "switched chat", active: { chatThreadId: "chat_thread_other", selectionGeneration: 1 } },
    { name: "changed selectionGeneration", active: { chatThreadId: "chat_thread_01", selectionGeneration: 2 } },
  ];
  for (const scenario of staleScenarios) {
    const ingressHarness = createIngressHarness();
    const pollingHarness = createPollingHarness();
    const initialDraft: VoiceDraftSnapshot = { revision: 0, text: null };
    const { state, target } = createDraftTargetHarness(binding, initialDraft);
    state.selection = Object.freeze({ ...scenario.active });
    const recorder = submitRecorder();
    const lane = await startVoiceIngressLane({
      ingress: ingressHarness.ingress,
      binding,
      target,
      submit: recorder.submit,
      polling: pollingHarness.polling,
    });
    ingressHarness.emitFinal(finalVoice("过期语音", scenario.name));
    await waitUntil(() => state.selectionReads === 1, scenario.name);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    assert.equal(state.selectionReads, 1, scenario.name);
    assert.equal(state.draftReads, 0, scenario.name);
    assert.equal(state.saves.length, 0, scenario.name);
    assert.equal(recorder.submissions.length, 0, scenario.name);
    assert.deepEqual(state.draft, initialDraft, scenario.name);
    await lane.stop();
  }
});

test("partial_transcript and asr_failure are forwarded as bounded transient events and never persisted", async () => {
  const stream = createChatEventStream();
  const live: BrowserEventV1[] = [];
  const connection = stream.listen({ epoch: stream.epoch, after: 0, generation: 3 }, (event) => live.push(event));
  assert.equal(connection.result.kind, "replay");
  const ingressHarness = createIngressHarness();
  const pollingHarness = createPollingHarness();
  const transientBinding: VoiceChatSelectionBinding = Object.freeze({
    chatThreadId: "chat_thread_01",
    selectionGeneration: 3,
  });
  const initialDraft: VoiceDraftSnapshot = { revision: 1, text: "玩家草稿" };
  const { state, target } = createDraftTargetHarness(transientBinding, initialDraft);
  const recorder = submitRecorder();
  const lane = await startVoiceIngressLane({
    ingress: ingressHarness.ingress,
    binding: transientBinding,
    target,
    submit: recorder.submit,
    eventStream: stream,
    eventsEnabled: true,
    polling: pollingHarness.polling,
  });
  const boundedPrefix = "a".repeat(999);
  ingressHarness.emitPartial(partialVoice(`${boundedPrefix}😀tail`));
  ingressHarness.emitPartial(partialVoice("e\u0301"));
  ingressHarness.emitPartial(partialVoice(""));
  ingressHarness.emitAsrFailure(asrFailure("asr_no_speech", { noSpeech: false }));
  ingressHarness.emitAsrFailure(asrFailure("asr_runtime_failed", { noSpeech: true }));
  ingressHarness.emitAsrFailure(asrFailure("invalid reason!"));

  assert.deepEqual(
    live.map((event) => event.eventType),
    ["voice.partial_transcript", "voice.partial_transcript", "voice.asr_failure", "voice.asr_failure"],
  );
  const partialLong = live[0]!;
  assert.equal(partialLong.eventType, "voice.partial_transcript");
  if (partialLong.eventType !== "voice.partial_transcript") throw new Error("expected_voice_partial_event");
  assert.equal(partialLong.selectionGeneration, 3);
  assert.deepEqual(partialLong.payload, { text: boundedPrefix });
  assert.deepEqual(Object.keys(partialLong), [
    "apiVersion",
    "epoch",
    "sequence",
    "eventType",
    "selectionGeneration",
    "payload",
  ]);
  assert.deepEqual(Object.keys(partialLong.payload), ["text"]);

  const partialNfc = live[1]!;
  if (partialNfc.eventType !== "voice.partial_transcript") throw new Error("expected_voice_partial_event");
  assert.deepEqual(partialNfc.payload, { text: "é" });

  const noSpeech = live[2]!;
  if (noSpeech.eventType !== "voice.asr_failure") throw new Error("expected_voice_asr_failure_event");
  assert.equal(noSpeech.selectionGeneration, 3);
  assert.deepEqual(noSpeech.payload, { reasonCode: "asr_no_speech", noSpeech: true });
  assert.deepEqual(Object.keys(noSpeech.payload), ["reasonCode", "noSpeech"]);

  const runtimeFailure = live[3]!;
  if (runtimeFailure.eventType !== "voice.asr_failure") throw new Error("expected_voice_asr_failure_event");
  assert.deepEqual(runtimeFailure.payload, { reasonCode: "asr_runtime_failed", noSpeech: false });

  assert.equal(state.selectionReads, 0);
  assert.equal(state.draftReads, 0);
  assert.equal(state.saves.length, 0);
  assert.equal(recorder.submissions.length, 0);
  assert.deepEqual(state.draft, initialDraft);

  const replay = stream.subscribe({ epoch: stream.epoch, after: 0, generation: 3 });
  assert.equal(replay.kind, "replay");
  assert.deepEqual(replay.events, live);
  assert.deepEqual(
    replay.events.map((event) => event.eventType),
    ["voice.partial_transcript", "voice.partial_transcript", "voice.asr_failure", "voice.asr_failure"],
  );
  await lane.stop();
  connection.close();
});

test("transient voice events are not published when the events route is disabled", async () => {
  const stream = createChatEventStream();
  const ingressHarness = createIngressHarness();
  const pollingHarness = createPollingHarness();
  const { state, target } = createDraftTargetHarness(binding, { revision: 0, text: null });
  const recorder = submitRecorder();
  const lane = await startVoiceIngressLane({
    ingress: ingressHarness.ingress,
    binding,
    target,
    submit: recorder.submit,
    eventStream: stream,
    eventsEnabled: false,
    polling: pollingHarness.polling,
  });
  ingressHarness.emitPartial(partialVoice("不会发布"));
  ingressHarness.emitAsrFailure(asrFailure("asr_no_speech"));
  assert.equal(streamSequence(stream), 0);
  assert.equal(state.selectionReads, 0);
  assert.equal(state.draftReads, 0);
  assert.equal(recorder.submissions.length, 0);
  await lane.stop();
});

test("closing the Chat lane stops voice polling, detaches listeners, and ignores late events", async () => {
  const inFlight = deferredVoid();
  const ingressHarness = createIngressHarness({ pollEvents: () => inFlight.promise });
  const pollingHarness = createPollingHarness();
  const { state, target } = createDraftTargetHarness(binding, { revision: 0, text: null });
  const stream = createChatEventStream();
  const recorder = submitRecorder();
  const lane = await startVoiceIngressLane({
    ingress: ingressHarness.ingress,
    binding,
    target,
    submit: recorder.submit,
    eventStream: stream,
    eventsEnabled: true,
    polling: pollingHarness.polling,
  });
  assert.deepEqual(ingressHarness.state.bootstrapCalls, ["desktop_ptt"]);
  assert.deepEqual(ingressHarness.state.pollCalls, ["desktop_ptt"]);
  assert.equal(pollingHarness.state.scheduled.length, 1);

  let stopped = false;
  const stop1 = lane.stop();
  const stop2 = lane.stop();
  assert.equal(stop1, stop2);
  void stop1.then(() => {
    stopped = true;
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  assert.equal(stopped, false, "closing must wait for the in-flight poll");
  assert.equal(pollingHarness.state.clearCalls, 1);

  inFlight.resolve();
  await stop1;
  assert.equal(stopped, true);
  assert.equal(pollingHarness.state.scheduled.length, 1, "no timer is scheduled after close");
  assert.deepEqual(ingressHarness.listenerCounts(), { final: 0, partial: 0, asr: 0 });
  assert.equal(ingressHarness.state.unsubscribeCalls.final, 1);
  assert.equal(ingressHarness.state.unsubscribeCalls.partial, 1);
  assert.equal(ingressHarness.state.unsubscribeCalls.asr, 1);

  const eventsBefore = streamSequence(stream);
  ingressHarness.emitFinal(finalVoice("关闭之后"));
  ingressHarness.emitPartial(partialVoice("迟到的中间态"));
  ingressHarness.emitAsrFailure(asrFailure("asr_no_speech"));
  pollingHarness.state.scheduled[0]!();
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  assert.equal(ingressHarness.state.pollCalls.length, 1);
  assert.equal(recorder.submissions.length, 0);
  assert.equal(state.selectionReads, 0);
  assert.equal(streamSequence(stream), eventsBefore);
});

test("a failed voice session bootstrap detaches every listener and never starts polling", async () => {
  const ingressHarness = createIngressHarness({
    bootstrapSession: async () => {
      throw new Error("voice_session_bootstrap_failed");
    },
  });
  const pollingHarness = createPollingHarness();
  const { state, target } = createDraftTargetHarness(binding, { revision: 0, text: null });
  const recorder = submitRecorder();
  await assert.rejects(
    () =>
      startVoiceIngressLane({
        ingress: ingressHarness.ingress,
        binding,
        target,
        submit: recorder.submit,
        polling: pollingHarness.polling,
      }),
    /voice_session_bootstrap_failed/,
  );
  assert.deepEqual(ingressHarness.state.bootstrapCalls, ["desktop_ptt"]);
  assert.equal(ingressHarness.state.pollCalls.length, 0);
  assert.equal(pollingHarness.state.scheduled.length, 0);
  assert.deepEqual(ingressHarness.listenerCounts(), { final: 0, partial: 0, asr: 0 });
  assert.deepEqual(ingressHarness.state.unsubscribeCalls, { final: 1, partial: 1, asr: 1 });
  ingressHarness.emitFinal(finalVoice());
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
  assert.equal(recorder.submissions.length, 0);
  assert.equal(state.selectionReads, 0);
});

test("createDesktopVoiceIngress validates the session id and narrows the port to that session", async () => {
  const ingressHarness = createIngressHarness();
  assert.throws(
    () => createDesktopVoiceIngress(ingressHarness.port, "bad session id"),
    /invalid_voice_ingress_session_id/,
  );
  assert.throws(() => createDesktopVoiceIngress(ingressHarness.port, ""), /invalid_voice_ingress_session_id/);
  const ingress = createDesktopVoiceIngress(ingressHarness.port, "custom_session");
  await ingress.bootstrapSession();
  await ingress.pollEvents();
  assert.deepEqual(ingressHarness.state.bootstrapCalls, ["custom_session"]);
  assert.deepEqual(ingressHarness.state.pollCalls, ["custom_session"]);
  assert.equal(Object.isFrozen(ingress), true);
});

test("transient voice payload bounds normalize text, replace malformed surrogates, and reject invalid failures", () => {
  assert.equal(boundVoicePartialTranscriptText(undefined), null);
  assert.equal(boundVoicePartialTranscriptText(null), null);
  assert.equal(boundVoicePartialTranscriptText(123), null);
  assert.equal(boundVoicePartialTranscriptText(""), null);
  assert.equal(boundVoicePartialTranscriptText("e\u0301"), "é");
  assert.equal(boundVoicePartialTranscriptText("\ud800"), "\uFFFD");
  assert.equal(boundVoicePartialTranscriptText("a".repeat(1_001))!.length, 1_000);
  assert.equal(boundVoicePartialTranscriptText(`${"a".repeat(999)}😀tail`), "a".repeat(999));
  assert.deepEqual(boundVoiceAsrFailure(asrFailure("asr_no_speech", { noSpeech: false })), {
    reasonCode: "asr_no_speech",
    noSpeech: true,
  });
  assert.deepEqual(boundVoiceAsrFailure(asrFailure("asr_runtime_failed")), {
    reasonCode: "asr_runtime_failed",
    noSpeech: false,
  });
  const boundaryReasonCode = "a".repeat(MAX_VOICE_ASR_FAILURE_REASON_CODE_CHARS);
  assert.deepEqual(boundVoiceAsrFailure(asrFailure(boundaryReasonCode)), {
    reasonCode: boundaryReasonCode,
    noSpeech: false,
  });
  assert.equal(boundVoiceAsrFailure(asrFailure("invalid reason!")), null);
  assert.equal(boundVoiceAsrFailure(asrFailure("a".repeat(MAX_VOICE_ASR_FAILURE_REASON_CODE_CHARS + 1))), null);
  assert.equal(boundVoiceAsrFailure(null as unknown as VoiceAsrFailure), null);
});
