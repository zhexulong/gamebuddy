import assert from "node:assert/strict";
import { createServer, type Server, type Socket } from "node:net";
import test from "node:test";

import { CompanionHostService } from "./host-service.js";
import type {
  FinalVoiceInput,
  VoiceChatSelectionBinding,
  VoiceDraftSaveInput,
  VoiceDraftTarget,
  VoiceTranscriptDeliveryMode,
} from "./voice.js";
import { LocalVoiceGatewayClient } from "./voice-gateway-client.js";

function finalVoice(text: string): FinalVoiceInput {
  return {
    sessionId: "session_01",
    sourceEventId: "voice_source_01",
    inputId: "voice_input_01",
    text,
    locale: "zh-CN",
    providerId: "fake-asr",
    modelRevision: "v1",
    timestampMs: 10,
    actualFormat: { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" },
  };
}

function createServiceHarness() {
  const inputs: unknown[] = [];
  const events = {
    onFact(_next: (fact: unknown) => void) {
      return () => {};
    },
    onLifecycle(_next: (event: unknown) => void) {
      return () => {};
    },
  };
  const loop = {
    pump: {
      pendingCount: 0,
      enqueueFact(_fact: unknown) {},
      enqueuePlayerInput(input: unknown) {
        inputs.push(input);
      },
    },
    async flush() {},
  };
  const service = new CompanionHostService(loop as never, events as never);
  return { service, inputs };
}

function createDraftTarget(
  initialSelection: VoiceChatSelectionBinding,
  initialDraft: Readonly<{ revision: number; text: string | null }>,
) {
  const state: {
    selection: VoiceChatSelectionBinding;
    draft: Readonly<{ revision: number; text: string | null }>;
    selectionReads: number;
    draftReads: number;
    saves: VoiceDraftSaveInput[];
    beforeSave: (() => void) | undefined;
  } = {
    selection: Object.freeze({ ...initialSelection }),
    draft: Object.freeze({ ...initialDraft }),
    selectionReads: 0,
    draftReads: 0,
    saves: [],
    beforeSave: undefined,
  };
  const target: VoiceDraftTarget = {
    readActiveSelection() {
      state.selectionReads += 1;
      return Object.freeze({ ...state.selection });
    },
    readDraft() {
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

const LISTEN_DEADLINE_MS = 5_000;

async function listen(handler: (socket: Socket) => void): Promise<Server> {
  const server = createServer(handler);
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      server.close();
      rejectPromise(new Error("voice_delivery_test_listen_timeout"));
    }, LISTEN_DEADLINE_MS);
    server
      .listen(0, "127.0.0.1", () => {
        clearTimeout(timer);
        resolvePromise();
      })
      .once("error", (error) => {
        clearTimeout(timer);
        rejectPromise(error);
      });
  });
  return server;
}

function close(server: Server): Promise<void> {
  return new Promise<void>((resolvePromise, reject) =>
    server.close((error) => (error == null ? resolvePromise() : reject(error))),
  );
}

function port(server: Server): number {
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return (address as { port: number }).port;
}

function reply(socket: Socket, requestId: string, value: Record<string, unknown>): void {
  socket.write(`${JSON.stringify({ requestId, ...value })}\n`);
}

test("manual_confirm writes the final transcript to ChatDraft through expectedDraftRevision CAS", async () => {
  const { service, inputs } = createServiceHarness();
  const binding: VoiceChatSelectionBinding = { chatThreadId: "chat_thread_01", selectionGeneration: 4 };
  const { state, target } = createDraftTarget(binding, { revision: 0, text: null });
  const result = await service.acceptFinalVoiceWithDraftPolicy(target, finalVoice("去农场看看"), {
    mode: "manual_confirm",
    binding,
  });
  assert.equal(result, "saved_to_draft");
  assert.deepEqual(state.draft, { revision: 1, text: "去农场看看" });
  assert.deepEqual(state.saves, [{ expectedDraftRevision: 0, text: "去农场看看" }]);
  assert.equal(state.selectionReads, 1);
  assert.equal(state.draftReads, 1);
  assert.equal(inputs.length, 0);
  service.close();
});

test("manual_confirm draft CAS conflict preserves the player's latest draft", async () => {
  const { service, inputs } = createServiceHarness();
  const binding: VoiceChatSelectionBinding = { chatThreadId: "chat_thread_01", selectionGeneration: 4 };
  const { state, target } = createDraftTarget(binding, { revision: 2, text: "玩家旧草稿" });
  state.beforeSave = () => {
    state.draft = Object.freeze({ revision: 3, text: "玩家最新编辑" });
  };
  const result = await service.acceptFinalVoiceWithDraftPolicy(target, finalVoice("语音识别结果"), {
    mode: "manual_confirm",
    binding,
  });
  assert.equal(result, "draft_conflict");
  assert.deepEqual(state.draft, { revision: 3, text: "玩家最新编辑" });
  assert.deepEqual(state.saves, [{ expectedDraftRevision: 2, text: "语音识别结果" }]);
  assert.equal(inputs.length, 0);
  service.close();
});

test("auto_submit submits to the player-input boundary when ChatDraft is empty or whitespace", async () => {
  const initialDrafts = [
    { revision: 0, text: null },
    { revision: 0, text: "  \n\t  " },
  ];
  for (const initial of initialDrafts) {
    const { service, inputs } = createServiceHarness();
    const binding: VoiceChatSelectionBinding = { chatThreadId: "chat_thread_01", selectionGeneration: 7 };
    const { state, target } = createDraftTarget(binding, initial);
    const result = await service.acceptFinalVoiceWithDraftPolicy(target, finalVoice("继续探索"), {
      mode: "auto_submit",
      binding,
    });
    assert.equal(result, "submitted");
    assert.equal(state.saves.length, 0);
    assert.deepEqual(state.draft, initial);
    assert.deepEqual(inputs, [
      {
        source: "voice_final",
        inputId: "voice_input_01",
        eventId: "voice_source_01",
        text: "继续探索",
        locale: "zh-CN",
        timestampMs: 10,
      },
    ]);
    service.close();
  }
});

test("auto_submit keeps a non-empty ChatDraft untouched and never submits or overwrites", async () => {
  const { service, inputs } = createServiceHarness();
  const binding: VoiceChatSelectionBinding = { chatThreadId: "chat_thread_01", selectionGeneration: 7 };
  const { state, target } = createDraftTarget(binding, { revision: 5, text: "玩家正在输入的内容" });
  const result = await service.acceptFinalVoiceWithDraftPolicy(target, finalVoice("继续探索"), {
    mode: "auto_submit",
    binding,
  });
  assert.equal(result, "kept_nonempty_draft");
  assert.deepEqual(state.draft, { revision: 5, text: "玩家正在输入的内容" });
  assert.equal(state.saves.length, 0);
  assert.equal(inputs.length, 0);
  service.close();
});

test("stale chatThreadId or selectionGeneration returns stale_selection with zero side effects", async () => {
  const cases: ReadonlyArray<{ binding: VoiceChatSelectionBinding; active: VoiceChatSelectionBinding }> = [
    {
      binding: { chatThreadId: "chat_thread_01", selectionGeneration: 9 },
      active: { chatThreadId: "chat_thread_other", selectionGeneration: 9 },
    },
    {
      binding: { chatThreadId: "chat_thread_01", selectionGeneration: 9 },
      active: { chatThreadId: "chat_thread_01", selectionGeneration: 10 },
    },
  ];
  const modes: readonly VoiceTranscriptDeliveryMode[] = ["manual_confirm", "auto_submit"];
  for (const entry of cases) {
    for (const mode of modes) {
      const { service, inputs } = createServiceHarness();
      const { state, target } = createDraftTarget(entry.binding, { revision: 1, text: "玩家草稿" });
      state.selection = Object.freeze({ ...entry.active });
      const result = await service.acceptFinalVoiceWithDraftPolicy(target, finalVoice("不能写入"), {
        mode,
        binding: entry.binding,
      });
      assert.equal(result, "stale_selection");
      assert.equal(state.draftReads, 0);
      assert.equal(state.saves.length, 0);
      assert.equal(inputs.length, 0);
      assert.deepEqual(state.draft, { revision: 1, text: "玩家草稿" });
      service.close();
    }
  }
});

test("asr_failure asr_no_speech keeps the existing ChatDraft untouched and never delivers voice input", async () => {
  const server = await listen((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      for (const line of chunk.trim().split("\n")) {
        if (line.length === 0) continue;
        const request = JSON.parse(line) as { type: string; requestId: string; after?: number };
        if (request.type === "hello") reply(socket, request.requestId, { type: "hello_ack", protocolVersion: 1 });
        else if (request.type === "health")
          reply(socket, request.requestId, {
            type: "health",
            protocolVersion: 1,
            status: "ready",
            capabilities: {
              providerId: "fake-tts",
              modelRevision: "v1",
              perUtteranceDirection: false,
              ready: true,
              epoch: 3,
              captureReady: true,
              speechReady: true,
            },
          });
        else if (request.type === "events" && request.after === Number.MAX_SAFE_INTEGER)
          reply(socket, request.requestId, { type: "events", next: 0, events: [] });
        else if (request.type === "events")
          reply(socket, request.requestId, {
            type: "events",
            next: 2,
            events: [
              { type: "partial_transcript", sessionId: "session_01", inputId: "input_01", text: "说了一半" },
              {
                type: "asr_failure",
                sessionId: "session_01",
                inputId: "input_01",
                locale: "zh-CN",
                providerId: "local-rms-gate",
                modelRevision: "rms-v1",
                reasonCode: "asr_no_speech",
                timestampMs: 77,
              },
            ],
          });
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({
      port: port(server),
      token: "voice_token_1234567890",
    });
    const { service, inputs } = createServiceHarness();
    const binding: VoiceChatSelectionBinding = { chatThreadId: "chat_thread_01", selectionGeneration: 2 };
    const { state, target } = createDraftTarget(binding, { revision: 4, text: "玩家保留的草稿" });
    const failures: unknown[] = [];
    client.onAsrFailure((failure) => failures.push(failure));
    client.onFinalTranscript((input) => {
      void service.acceptFinalVoiceWithDraftPolicy(target, input, { mode: "auto_submit", binding });
    });
    await client.health();
    await client.bootstrapSession("session_01");
    await client.pollEvents();
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
    assert.deepEqual(failures, [
      {
        sessionId: "session_01",
        inputId: "input_01",
        locale: "zh-CN",
        providerId: "local-rms-gate",
        modelRevision: "rms-v1",
        reasonCode: "asr_no_speech",
        timestampMs: 77,
        noSpeech: true,
      },
    ]);
    assert.deepEqual(state.draft, { revision: 4, text: "玩家保留的草稿" });
    assert.equal(state.saves.length, 0);
    assert.equal(inputs.length, 0);
    service.close();
    client.close();
  } finally {
    await close(server);
  }
});

test("legacy acceptFinalVoice still submits final transcripts through the unchanged path", async () => {
  const { service, inputs } = createServiceHarness();
  await service.acceptFinalVoice(finalVoice("旧路径"));
  assert.equal(inputs.length, 1);
  service.close();
});

test("acceptFinalVoiceWithDraftPolicy returns blocked_failure after service close without touching the draft", async () => {
  const { service, inputs } = createServiceHarness();
  const binding: VoiceChatSelectionBinding = { chatThreadId: "chat_thread_01", selectionGeneration: 1 };
  const { state, target } = createDraftTarget(binding, { revision: 0, text: null });
  service.close();
  const result = await service.acceptFinalVoiceWithDraftPolicy(target, finalVoice("关闭之后"), {
    mode: "auto_submit",
    binding,
  });
  assert.equal(result, "blocked_failure");
  assert.deepEqual(state.draft, { revision: 0, text: null });
  assert.equal(state.saves.length, 0);
  assert.equal(inputs.length, 0);
});
