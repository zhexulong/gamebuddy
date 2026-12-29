import assert from "node:assert/strict";
import { createServer, type Server, type Socket } from "node:net";
import test from "node:test";

import type { VoiceAudioEpochAdmission, VoiceEnqueueAdmission } from "./voice.js";
import { LocalVoiceGatewayClient, MAX_PARTIAL_TRANSCRIPT_LENGTH } from "./voice-gateway-client.js";

function enqueueAdmission(
  options: Readonly<{ hostCurrent?: boolean; audioCurrent?: boolean }> = {},
): VoiceEnqueueAdmission {
  const hostBinding = Object.freeze({ kind: "host" });
  const audioBinding = Object.freeze({ kind: "audio" });
  return Object.freeze({
    hostBinding,
    assertHostCurrent: (binding) => {
      assert.equal(binding, hostBinding);
      if (options.hostCurrent === false) throw new Error("stale_host_admission");
    },
    audioBinding,
    assertAudioCurrent: (binding) => {
      assert.equal(binding, audioBinding);
      if (options.audioCurrent === false) throw new Error("stale_audio_admission");
    },
  });
}

function audioEnqueueAdmission(admission: VoiceAudioEpochAdmission, binding: object): VoiceEnqueueAdmission {
  const hostBinding = Object.freeze({ kind: "host" });
  return Object.freeze({
    hostBinding,
    assertHostCurrent: (value) => assert.equal(value, hostBinding),
    audioBinding: binding,
    assertAudioCurrent: (value) => admission.assertCurrent(value),
  });
}

function tautologicalAudioEnqueueAdmission(binding: object): VoiceEnqueueAdmission {
  const hostBinding = Object.freeze({ kind: "host" });
  return Object.freeze({
    hostBinding,
    assertHostCurrent: (value) => assert.equal(value, hostBinding),
    audioBinding: binding,
    // Deliberately forged: concrete client admission must not trust this.
    assertAudioCurrent: () => {},
  });
}

function expression() {
  return {
    expressionId: "expr_01",
    sessionId: "session_01",
    sourceEventId: "event_01",
    text: "我在。",
    locale: "zh-CN",
    voiceProfile: "default",
    epoch: 0,
    expiresAtMs: Date.now() + 10_000,
  };
}

async function listen(handler: (socket: Socket) => void): Promise<Server> {
  const server = createServer(handler);
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(0, "127.0.0.1", resolvePromise).once("error", reject),
  );
  return server;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolvePromise, reject) =>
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

test("Game voice presentation attachment is opaque, preserves the concrete gateway, and requires healthy admission", async () => {
  const server = await listen((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        if (line.length === 0) continue;
        const request = JSON.parse(line) as { type: string; requestId: string };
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
              epoch: 0,
            },
          });
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await assert.rejects(
      async () => client.createGameVoicePresentationAttachment("default"),
      /voice_gateway_unavailable/,
    );
    await client.health();
    const attachment = client.createGameVoicePresentationAttachment("default");
    const { consumeGameVoicePresentationAttachment } = await import("./voice-gateway-client.js");
    const payload = consumeGameVoicePresentationAttachment(attachment);
    assert.strictEqual(payload.speechPort, client);
    assert.throws(
      () => consumeGameVoicePresentationAttachment(Object.freeze({})),
      /invalid_game_voice_presentation_attachment/,
    );
    client.close();
  } finally {
    await close(server);
  }
});

test("local Voice Gateway client authenticates, accepts only final voice facts, and keeps speech/stop separate", async () => {
  const seen: unknown[] = [];
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline)) as { type: string; requestId: string; after?: number };
        buffer = buffer.slice(newline + 1);
        seen.push(request);
        if (request.type === "hello") reply(socket, request.requestId, { type: "hello_ack", protocolVersion: 1 });
        else if (request.type === "health")
          reply(socket, request.requestId, {
            type: "health",
            protocolVersion: 1,
            status: "ready",
            capabilities: {
              providerId: "fake-tts",
              modelRevision: "fake-v1",
              perUtteranceDirection: false,
              ready: true,
              epoch: 0,
            },
          });
        else if (request.type === "events" && request.after === Number.MAX_SAFE_INTEGER)
          reply(socket, request.requestId, { type: "events", next: 3, events: [] });
        else if (request.type === "events")
          reply(socket, request.requestId, {
            type: "events",
            next: 3,
            events: [
              { type: "partial_transcript", sessionId: "session_01", inputId: "input_01", text: "partial only" },
              {
                type: "final_transcript",
                sessionId: "session_01",
                sourceEventId: "voice_source_01",
                inputId: "input_01",
                text: "看看农场",
                locale: "zh-CN",
                providerId: "fake-asr",
                modelRevision: "v1",
                timestampMs: 1,
                actualFormat: { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" },
              },
            ],
          });
        else reply(socket, request.requestId, { type: "accepted", value: true });
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    const finals: unknown[] = [];
    client.onFinalTranscript((input) => finals.push(input));
    await client.health();
    await client.bootstrapSession("session_01");
    await client.pollEvents();
    const eventsRequest = seen.find(
      (request) =>
        (request as { type?: string }).type === "events" &&
        (request as { after?: number }).after !== Number.MAX_SAFE_INTEGER,
    ) as {
      sessionId?: string;
    };
    assert.equal(eventsRequest.sessionId, "session_01");
    const audioAdmission = client.createAudioEpochAdmission();
    await client.enqueue(expression(), audioEnqueueAdmission(audioAdmission, audioAdmission.capture()));
    await client.stopAll();
    assert.deepEqual(finals, [
      {
        sessionId: "session_01",
        sourceEventId: "voice_source_01",
        inputId: "input_01",
        text: "看看农场",
        locale: "zh-CN",
        providerId: "fake-asr",
        modelRevision: "v1",
        timestampMs: 1,
        actualFormat: { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" },
        type: "final_transcript",
      },
    ]);
    assert.deepEqual(
      (seen as { type: string }[]).map((request) => request.type),
      ["hello", "health", "events", "events", "speech_enqueue", "stop_all", "health"],
    );
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Voice Gateway client fences stale Host and audio admissions before speech enqueue", async () => {
  const requests: Array<{ type: string; requestId: string }> = [];
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      for (const line of chunk.trim().split("\n")) {
        const request = JSON.parse(line) as { type: string; requestId: string };
        requests.push(request);
        if (request.type === "hello") reply(socket, request.requestId, { type: "hello_ack", protocolVersion: 1 });
        else if (request.type === "health")
          reply(socket, request.requestId, {
            type: "health",
            protocolVersion: 1,
            status: "ready",
            capabilities: {
              providerId: "fake-tts",
              modelRevision: "fake-v1",
              perUtteranceDirection: false,
              ready: true,
              epoch: 0,
            },
          });
        else if (request.type === "speech_enqueue") reply(socket, request.requestId, { type: "accepted", value: true });
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await assert.rejects(
      () => client.enqueue(expression(), enqueueAdmission({ hostCurrent: false })),
      /stale_host_admission/,
    );
    await assert.rejects(
      () => client.enqueue(expression(), enqueueAdmission({ audioCurrent: false })),
      /stale_audio_admission/,
    );
    assert.deepEqual(
      requests.map((request) => request.type),
      ["hello"],
    );

    await client.health();
    const audioAdmission = client.createAudioEpochAdmission();
    await client.enqueue(expression(), audioEnqueueAdmission(audioAdmission, audioAdmission.capture()));
    assert.deepEqual(
      requests.map((request) => request.type),
      ["hello", "health", "speech_enqueue"],
    );
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Voice Gateway client snapshots expressions before the final audio admission fence", async () => {
  const requests: Array<{ type: string; requestId: string }> = [];
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline)) as { type: string; requestId: string };
        buffer = buffer.slice(newline + 1);
        requests.push(request);
        if (request.type === "hello") reply(socket, request.requestId, { type: "hello_ack", protocolVersion: 1 });
        else if (request.type === "health")
          reply(socket, request.requestId, {
            type: "health",
            protocolVersion: 1,
            status: "ready",
            capabilities: {
              providerId: "fake-tts",
              modelRevision: "fake-v1",
              perUtteranceDirection: false,
              ready: true,
              epoch: 0,
            },
          });
        else if (request.type === "speech_enqueue") reply(socket, request.requestId, { type: "accepted", value: true });
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await client.health();
    const audioAdmission = client.createAudioEpochAdmission();
    const binding = audioAdmission.capture();
    let reentrantHealth: Promise<unknown> | undefined;
    const reentrantExpression = new Proxy(expression(), {
      get(target, property, receiver) {
        if (property === "expressionId") reentrantHealth = client.health();
        return Reflect.get(target, property, receiver);
      },
    });

    await assert.rejects(
      () => client.enqueue(reentrantExpression, audioEnqueueAdmission(audioAdmission, binding)),
      /voice_audio_epoch_stale/,
    );
    await reentrantHealth;
    assert.equal(requests.filter((request) => request.type === "speech_enqueue").length, 0);

    const refreshedBinding = audioAdmission.capture();
    await client.enqueue(expression(), audioEnqueueAdmission(audioAdmission, refreshedBinding));
    assert.equal(requests.filter((request) => request.type === "speech_enqueue").length, 1);
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Voice Gateway client produces opaque current audio epoch admissions for the mandatory enqueue fence", async () => {
  const requests: Array<{ type: string; requestId: string }> = [];
  let epoch = 0;
  let ready = true;
  const peers = new Set<Socket>();
  const server = await listen((socket) => {
    peers.add(socket);
    socket.setEncoding("utf8");
    socket.on("close", () => peers.delete(socket));
    socket.on("data", (chunk: string) => {
      for (const line of chunk.trim().split("\n")) {
        const request = JSON.parse(line) as { type: string; requestId: string };
        requests.push(request);
        if (request.type === "hello") reply(socket, request.requestId, { type: "hello_ack", protocolVersion: 1 });
        else if (request.type === "health")
          reply(socket, request.requestId, {
            type: "health",
            protocolVersion: 1,
            status: "ready",
            capabilities: {
              providerId: "fake-tts",
              modelRevision: "fake-v1",
              perUtteranceDirection: false,
              ready,
              epoch,
            },
          });
        else if (request.type === "stop_all") {
          epoch++;
          reply(socket, request.requestId, { type: "accepted", value: true });
        } else if (request.type === "speech_enqueue")
          reply(socket, request.requestId, { type: "accepted", value: true });
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await client.health();
    const admission = client.createAudioEpochAdmission();
    const current = admission.capture();
    assert.equal(admission.epoch(current), 0);
    // A tautological caller assertion cannot replace the concrete client's
    // ownership check; an authentic current binding remains accepted.
    await client.enqueue(expression(), tautologicalAudioEnqueueAdmission(current));

    epoch = 1;
    await client.health();
    await assert.rejects(
      () => client.enqueue(expression(), tautologicalAudioEnqueueAdmission(current)),
      /voice_audio_epoch_stale/,
    );
    await assert.rejects(
      () => client.enqueue(expression(), tautologicalAudioEnqueueAdmission(Object.freeze({}))),
      /invalid_voice_audio_epoch_binding/,
    );
    await assert.rejects(
      () => client.enqueue(expression(), audioEnqueueAdmission(admission, Object.freeze({}) as object)),
      /invalid_voice_audio_epoch_binding/,
    );
    assert.throws(() => admission.assertCurrent(0 as never), /invalid_voice_audio_epoch_binding/);

    ready = false;
    await assert.rejects(() => client.health(), /voice_gateway_unavailable/);
    assert.throws(() => admission.assertCurrent(current), /voice_audio_epoch_stale/);
    await assert.rejects(
      () => client.enqueue(expression(), audioEnqueueAdmission(admission, current)),
      /voice_audio_epoch_stale/,
    );
    ready = true;
    await client.health();

    const refreshed = admission.capture();
    await client.enqueue(expression(), audioEnqueueAdmission(admission, refreshed));
    await client.stopAll();
    await assert.rejects(
      () => client.enqueue(expression(), audioEnqueueAdmission(admission, refreshed)),
      /voice_audio_epoch_stale/,
    );

    const otherClient = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await otherClient.health();
    const otherBinding = otherClient.createAudioEpochAdmission().capture();
    await assert.rejects(
      () => client.enqueue(expression(), audioEnqueueAdmission(admission, otherBinding)),
      /invalid_voice_audio_epoch_binding/,
    );
    assert.deepEqual(requests.filter((request) => request.type === "speech_enqueue").length, 2);
    otherClient.close();
    const disconnected = admission.capture();
    client.close();
    assert.throws(() => admission.epoch(disconnected), /voice_gateway_disconnected/);
  } finally {
    for (const peer of peers) peer.destroy();
    await close(server);
  }
});

test("accepted stop_all revokes audio admission before failed health revalidation", async () => {
  const requests: Array<{ type: string; requestId: string }> = [];
  let healthMode: "ready" | "hold-error" | "unavailable" | "malformed" = "ready";
  let releaseHeldHealth: (() => void) | undefined;
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline)) as { type: string; requestId: string };
        buffer = buffer.slice(newline + 1);
        requests.push(request);
        if (request.type === "hello") reply(socket, request.requestId, { type: "hello_ack", protocolVersion: 1 });
        else if (request.type === "stop_all") reply(socket, request.requestId, { type: "accepted", value: true });
        else if (request.type === "speech_enqueue") reply(socket, request.requestId, { type: "accepted", value: true });
        else if (request.type === "health" && healthMode === "ready")
          reply(socket, request.requestId, {
            type: "health",
            protocolVersion: 1,
            status: "ready",
            capabilities: {
              providerId: "fake-tts",
              modelRevision: "fake-v1",
              perUtteranceDirection: false,
              ready: true,
              epoch: 0,
            },
          });
        else if (request.type === "health" && healthMode === "unavailable")
          reply(socket, request.requestId, {
            type: "health",
            protocolVersion: 1,
            status: "unavailable",
            capabilities: {
              providerId: "fake-tts",
              modelRevision: "fake-v1",
              perUtteranceDirection: false,
              ready: false,
              epoch: 1,
            },
          });
        else if (request.type === "health" && healthMode === "malformed")
          reply(socket, request.requestId, { type: "health", protocolVersion: 1, status: "ready" });
        else if (request.type === "health" && healthMode === "hold-error") {
          releaseHeldHealth = () =>
            reply(socket, request.requestId, {
              type: "error",
              reasonCode: "health_failed",
              requestId: request.requestId,
            });
        }
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await client.health();
    const admission = client.createAudioEpochAdmission();
    const binding = admission.capture();

    healthMode = "hold-error";
    const stopping = client.stopAll();
    while (releaseHeldHealth === undefined) await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(
      () => client.enqueue(expression(), audioEnqueueAdmission(admission, binding)),
      /voice_audio_epoch_stale/,
    );
    releaseHeldHealth();
    await assert.rejects(() => stopping, /voice_gateway_unhealthy/);
    assert.throws(() => admission.assertCurrent(binding), /voice_audio_epoch_stale/);
    assert.equal(requests.filter((request) => request.type === "speech_enqueue").length, 0);
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("overlapping health revalidations leave only the newest request able to publish audio admission", async () => {
  const requests: Array<{ type: string; requestId: string }> = [];
  const heldHealth: Array<{ requestId: string }> = [];
  let automaticHealth:
    | Readonly<{
        providerId: string;
        modelRevision: string;
        perUtteranceDirection: boolean;
        ready: boolean;
        epoch: number;
      }>
    | undefined = {
    providerId: "fake-tts",
    modelRevision: "fake-v1",
    perUtteranceDirection: false,
    ready: true,
    epoch: 0,
  };
  let peer: Socket | undefined;
  const respondHealth = (socket: Socket, requestId: string, status: "ready" | "unavailable", epoch: number): void =>
    reply(socket, requestId, {
      type: "health",
      protocolVersion: 1,
      status,
      capabilities: {
        providerId: "fake-tts",
        modelRevision: `fake-v${epoch}`,
        perUtteranceDirection: false,
        ready: status === "ready",
        epoch,
      },
    });
  const server = await listen((socket) => {
    peer = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline)) as { type: string; requestId: string };
        buffer = buffer.slice(newline + 1);
        requests.push(request);
        if (request.type === "hello") reply(socket, request.requestId, { type: "hello_ack", protocolVersion: 1 });
        else if (request.type === "speech_enqueue") reply(socket, request.requestId, { type: "accepted", value: true });
        else if (request.type === "health" && automaticHealth !== undefined)
          reply(socket, request.requestId, {
            type: "health",
            protocolVersion: 1,
            status: "ready",
            capabilities: automaticHealth,
          });
        else if (request.type === "health") heldHealth.push(request);
      }
    });
  });
  const waitForHeldHealth = async (count: number): Promise<void> => {
    while (heldHealth.length < count) await new Promise((resolve) => setImmediate(resolve));
  };
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await client.health();
    const admission = client.createAudioEpochAdmission();
    const initialBinding = admission.capture();
    automaticHealth = undefined;

    const healthA = client.health();
    await waitForHeldHealth(1);
    const healthB = client.health();
    await waitForHeldHealth(2);
    respondHealth(peer!, heldHealth[0]!.requestId, "ready", 1);
    await assert.rejects(() => healthA, /voice_gateway_health_superseded/);
    await assert.rejects(
      () => client.enqueue(expression(), audioEnqueueAdmission(admission, initialBinding)),
      /voice_audio_epoch_stale/,
    );
    respondHealth(peer!, heldHealth[1]!.requestId, "unavailable", 2);
    await assert.rejects(() => healthB, /voice_gateway_unavailable/);
    assert.throws(() => admission.capture(), /voice_gateway_unavailable/);
    assert.equal(requests.filter((request) => request.type === "speech_enqueue").length, 0);

    automaticHealth = {
      providerId: "fake-tts",
      modelRevision: "fake-v3",
      perUtteranceDirection: false,
      ready: true,
      epoch: 3,
    };
    await client.health();
    automaticHealth = undefined;
    const staleA = client.health();
    await waitForHeldHealth(3);
    const currentB = client.health();
    await waitForHeldHealth(4);
    respondHealth(peer!, heldHealth[3]!.requestId, "ready", 5);
    await currentB;
    const currentBinding = admission.capture();
    respondHealth(peer!, heldHealth[2]!.requestId, "ready", 4);
    await assert.rejects(() => staleA, /voice_gateway_health_superseded/);
    assert.equal(admission.epoch(currentBinding), 5);
    await client.enqueue(expression(), audioEnqueueAdmission(admission, currentBinding));
    assert.equal(requests.filter((request) => request.type === "speech_enqueue").length, 1);
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("reusable voice session bootstraps at the gateway cursor and never replays old finals", async () => {
  const requests: Array<{ type: string; after?: number }> = [];
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      for (const line of chunk.trim().split("\\n")) {
        const request = JSON.parse(line) as { type: string; requestId: string; after?: number };
        requests.push(request);
        if (request.type === "hello") reply(socket, request.requestId, { type: "hello_ack", protocolVersion: 1 });
        else if (request.type === "events" && request.after === Number.MAX_SAFE_INTEGER)
          reply(socket, request.requestId, { type: "events", next: 7, events: [] });
        else if (request.type === "events" && request.after === 7)
          reply(socket, request.requestId, { type: "events", next: 8, events: [] });
        else
          reply(socket, request.requestId, {
            type: "events",
            next: 8,
            events: [
              {
                type: "final_transcript",
                sessionId: "session_01",
                sourceEventId: "voice_source_old",
                inputId: "old_input",
                text: "old",
                locale: "zh-CN",
                providerId: "fake-asr",
                modelRevision: "v1",
                timestampMs: 1,
                actualFormat: { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" },
              },
            ],
          });
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    const finals: unknown[] = [];
    client.onFinalTranscript((input) => finals.push(input));
    await client.bootstrapSession("session_01");
    await client.pollEvents();
    assert.deepEqual(finals, []);
    assert.deepEqual(
      requests.map((request) => request.after),
      [undefined, Number.MAX_SAFE_INTEGER, 7],
    );
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Voice Gateway client rejects non-loopback endpoints and closes on malformed event payloads", async () => {
  await assert.rejects(
    () => LocalVoiceGatewayClient.connect({ host: "0.0.0.0" as never, port: 1, token: "voice_token_1234567890" }),
    /voice_gateway_loopback_required/,
  );
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      const request = JSON.parse(chunk.trim()) as { type: string; requestId: string; after?: number };
      if (request.type === "hello") reply(socket, request.requestId, { type: "hello_ack", protocolVersion: 1 });
      else if (request.type === "events" && request.after === Number.MAX_SAFE_INTEGER)
        reply(socket, request.requestId, { type: "events", next: 0, events: [] });
      else
        reply(socket, request.requestId, {
          type: "events",
          next: 0,
          events: [
            {
              type: "final_transcript",
              sessionId: "bad space",
              sourceEventId: "voice_source_bad",
              inputId: "input_01",
              text: "x",
              locale: "zh-CN",
              providerId: "fake",
              modelRevision: "v1",
              timestampMs: 1,
              actualFormat: { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" },
            },
          ],
        });
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    let delivered = false;
    client.onFinalTranscript(() => {
      delivered = true;
    });
    await client.bootstrapSession("session_01");
    await assert.rejects(() => client.pollEvents(), /voice_gateway_closed/);
    assert.equal(delivered, false);
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("local Voice Gateway client fails closed without a bound session and never reaches the gateway", async () => {
  let eventRequests = 0;
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      const request = JSON.parse(chunk.trim()) as { type: string; requestId: string; after?: number };
      if (request.type === "hello") reply(socket, request.requestId, { type: "hello_ack", protocolVersion: 1 });
      else if (request.type === "events") eventRequests++;
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await assert.rejects(() => client.pollEvents(), /voice_session_required/);
    assert.equal(eventRequests, 0);
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("v2 streaming lane sends stream_speech_chunk and receives pushed playback observations", async () => {
  const seen: unknown[] = [];
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline)) as { type: string; requestId: string };
        buffer = buffer.slice(newline + 1);
        seen.push(request);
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
            },
          });
        else if (request.type === "stream_speech_chunk") {
          const chunkRequest = request as unknown as {
            sessionId: string;
            connectionEpoch: number;
            speechJobId: string;
          };
          // Push a completed playback observation back over the same socket.
          socket.write(
            JSON.stringify({
              protocolVersion: 2,
              sessionId: chunkRequest.sessionId,
              connectionEpoch: chunkRequest.connectionEpoch,
              timestampMs: Date.now(),
              type: "playback_observation",
              speechJobId: chunkRequest.speechJobId,
              audioEndMs: 480,
              terminalStatus: "completed",
            }) + "\n",
          );
        }
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await client.health(); // v2 lane is gated on the healthy gateway capability
    const observations: unknown[] = [];
    client.onPlaybackObservation((event) => observations.push(event));
    await client.streamSpeechChunk("session_v2", "speech_v2_1", 0, "你好。", true, Date.now() + 60_000);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20)); // let the write land
    const chunk = seen.find((request) => (request as { type: string }).type === "stream_speech_chunk") as
      | {
          sessionId: string;
          connectionEpoch: number;
          speechJobId: string;
          deltaText: string;
          isFinalChunk: boolean;
          chunkIndex: number;
        }
      | undefined;
    assert.ok(
      chunk !== undefined,
      `stream_speech_chunk must be sent over the wire; seen=${JSON.stringify(seen.map((request) => (request as { type?: string }).type))}`,
    );
    assert.equal(chunk.sessionId, "session_v2");
    assert.equal(chunk.connectionEpoch, 3, "v2 lane uses the core gateway epoch as connectionEpoch");
    assert.equal(chunk.speechJobId, "speech_v2_1");
    assert.equal(chunk.deltaText, "你好。");
    assert.equal(chunk.isFinalChunk, true);
    for (let attempt = 0; attempt < 50 && observations.length === 0; attempt += 1) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
    }
    assert.equal(observations.length, 1, "a single pushed playback observation must be delivered");
    assert.equal((observations[0] as { speechJobId: string }).speechJobId, "speech_v2_1");
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("quarantined gateway_state revokes audio admission for graceful text fallback", async () => {
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline)) as { type: string; requestId: string };
        buffer = buffer.slice(newline + 1);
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
              epoch: 4,
            },
          });
        else if (request.type === "speech_enqueue") reply(socket, request.requestId, { type: "accepted", value: true });
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await client.health();
    const admission = client.createAudioEpochAdmission();
    const binding = admission.capture();
    const enqueueAdmission = audioEnqueueAdmission(admission, binding);
    await client.enqueue(expression(), enqueueAdmission); // healthy path works

    // The gateway pushes a quarantined state on the same socket; the client
    // must revoke the audio admission so later enqueue calls fail closed.
    socketPush(peer!, {
      protocolVersion: 2,
      sessionId: "gateway",
      connectionEpoch: 4,
      timestampMs: Date.now(),
      type: "gateway_state",
      state: { ready: false, capture: "unavailable", speech: "ready", reasonCode: "quarantined" },
    });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    await assert.rejects(
      () => client.enqueue(expression(), enqueueAdmission),
      /voice_audio_epoch_stale/,
      "a quarantined gateway must revoke audio admission (graceful text fallback)",
    );
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

function socketPush(socket: Socket, value: unknown): void {
  socket.write(`${JSON.stringify(value)}\n`);
}

test("voice surface reader projects unavailable before health, then ready, then speaking on enqueue until terminal observation", async () => {
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline)) as { type: string; requestId: string };
        buffer = buffer.slice(newline + 1);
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
              epoch: 5,
            },
          });
        else if (request.type === "speech_enqueue") reply(socket, request.requestId, { type: "accepted", value: true });
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    const reader = client.createVoiceSurfaceReader();
    // Not yet health-validated: no usable surface, no mic icon.
    assert.equal(reader(), null);
    await client.health();
    assert.deepEqual(reader(), Object.freeze({ state: "ready" }));
    // An accepted utterance moves the surface to speaking.
    const admission = client.createAudioEpochAdmission();
    const binding = admission.capture();
    await client.enqueue(expression(), audioEnqueueAdmission(admission, binding));
    assert.deepEqual(reader(), Object.freeze({ state: "speaking" }));
    // The terminal playback observation (pushed by the v2 runtime) settles it.
    socketPush(peer!, {
      protocolVersion: 2,
      sessionId: "gateway",
      connectionEpoch: 5,
      timestampMs: Date.now(),
      type: "playback_observation",
      speechJobId: "speech_job_09",
      audioEndMs: 480,
      terminalStatus: "completed",
    });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    assert.deepEqual(reader(), Object.freeze({ state: "ready" }));
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});
test("chat voice streaming sink streams deltas as contiguous v2 chunks and finalizes", async () => {
  const seen: unknown[] = [];
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline)) as { type: string; requestId: string };
        buffer = buffer.slice(newline + 1);
        seen.push(request);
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
            },
          });
        else if (request.type === "stream_speech_chunk") {
          const chunkRequest = request as unknown as {
            sessionId: string;
            connectionEpoch: number;
            speechJobId: string;
            isFinalChunk: boolean;
          };
          // The real v2 runtime pushes one terminal observation per job (after
          // the final chunk), not one per chunk. Mirror that so the surface
          // counter is exercised like production.
          if (chunkRequest.isFinalChunk) {
            socket.write(
              JSON.stringify({
                protocolVersion: 2,
                sessionId: chunkRequest.sessionId,
                connectionEpoch: chunkRequest.connectionEpoch,
                timestampMs: Date.now(),
                type: "playback_observation",
                speechJobId: chunkRequest.speechJobId,
                audioEndMs: 480,
                terminalStatus: "completed",
              }) + "\n",
            );
          }
        }
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await client.health();
    const reader = client.createVoiceSurfaceReader();
    assert.deepEqual(reader(), Object.freeze({ state: "ready" }));
    const sink = client.createChatVoiceStreamingSink();
    await sink.begin("turn_0001");
    await sink.append("你好。");
    // A multi-chunk job is one in-flight surface: the reader stays speaking
    // from the first chunk until the single terminal observation settles it.
    await sink.append("今天天气很好。");
    assert.deepEqual(reader(), Object.freeze({ state: "speaking" }), "multi-chunk deltas stay one speaking surface");
    await sink.finalize();
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    const chunks = seen.filter((request) => (request as { type?: string }).type === "stream_speech_chunk") as Array<{
      chunkIndex: number;
      deltaText: string;
      isFinalChunk: boolean;
      speechJobId: string;
      sessionId: string;
    }>;
    assert.equal(chunks.length, 3, "each append plus the final marker is a contiguous chunk");
    assert.deepEqual(
      chunks.map((chunk) => chunk.chunkIndex),
      [0, 1, 2],
    );
    assert.equal(chunks[0]?.deltaText, "你好。");
    assert.equal(chunks[0]?.isFinalChunk, false);
    assert.equal(chunks[1]?.deltaText, "今天天气很好。");
    assert.equal(chunks[1]?.isFinalChunk, false);
    assert.equal(chunks[2]?.deltaText, "。", "the final marker carries a noise-only symbol the chunker skips");
    assert.equal(chunks[2]?.isFinalChunk, true);
    assert.ok(chunks[0]?.speechJobId.startsWith("chat_turn_turn_0001_"), "the job id is scoped to the turn");
    assert.ok(chunks[0]?.sessionId.startsWith("chat_turn_turn_0001"), "the session id is scoped to the turn");
    // The single terminal observation (pushed for the final chunk) settles the turn.
    assert.deepEqual(
      reader(),
      Object.freeze({ state: "ready" }),
      "the single terminal observation settles a multi-chunk turn",
    );
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

test("chat voice streaming sink cancels the exact job and idles an empty job", async () => {
  const seen: unknown[] = [];
  let peer: Socket | undefined;
  const server = await listen((socket) => {
    peer = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline)) as { type: string; requestId: string };
        buffer = buffer.slice(newline + 1);
        seen.push(request);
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
            },
          });
      }
    });
  });
  try {
    const client = await LocalVoiceGatewayClient.connect({ port: port(server), token: "voice_token_1234567890" });
    await client.health();
    const sink = client.createChatVoiceStreamingSink();
    // An empty begin/finalize never opens a job on the wire.
    await sink.begin("turn_empty");
    await sink.finalize();
    // A real job cancels with a voice-local cancel_speech frame.
    await sink.begin("turn_0002");
    await sink.append("这句话会被取消。");
    await sink.cancel();
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    const chunks = seen.filter((request) => (request as { type?: string }).type === "stream_speech_chunk");
    const cancels = seen.filter((request) => (request as { type?: string }).type === "cancel_speech");
    assert.equal(chunks.length, 1, "the empty job must not open a chunk");
    assert.equal(cancels.length, 1, "cancel must send exactly one cancel_speech frame");
    assert.equal(
      (cancels[0] as { speechJobId?: string }).speechJobId,
      (chunks[0] as { speechJobId: string }).speechJobId,
      "cancel targets the exact job id",
    );
    assert.equal((cancels[0] as { reason: string }).reason, "speech_cancelled");
    client.close();
  } finally {
    peer?.destroy();
    await close(server);
  }
});

type ScriptedGatewayRequest = { type: string; requestId?: string; [key: string]: unknown };

function createScriptedGateway(events: unknown[]) {
  const sockets = new Set<Socket>();
  const requests: ScriptedGatewayRequest[] = [];
  let handler: ((socket: Socket, request: ScriptedGatewayRequest) => boolean | void) | undefined;
  const start = async (): Promise<{ port: number; close: () => Promise<void> }> => {
    const server = await listen((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline < 0) return;
          const request = JSON.parse(buffer.slice(0, newline)) as ScriptedGatewayRequest;
          buffer = buffer.slice(newline + 1);
          requests.push(request);
          if (request.type === "hello") reply(socket, request.requestId!, { type: "hello_ack", protocolVersion: 1 });
          else if (request.type === "health")
            reply(socket, request.requestId!, {
              type: "health",
              protocolVersion: 1,
              status: "ready",
              capabilities: {
                providerId: "fake-tts",
                modelRevision: "fake-v1",
                perUtteranceDirection: false,
                ready: true,
                epoch: 3,
              },
            });
          else if (request.type === "events") {
            const after = typeof request.after === "number" ? request.after : 0;
            reply(socket, request.requestId!, {
              type: "events",
              next: events.length,
              events: events.slice(after),
            });
          } else if (handler === undefined || handler(socket, request) !== true) {
            if (request.type === "speech_enqueue" || request.type === "stop_all" || request.type === "speech_cancel")
              reply(socket, request.requestId!, { type: "accepted", value: true });
          }
        }
      });
    });
    return {
      port: port(server),
      close: async () => {
        for (const socket of sockets) socket.destroy();
        await close(server);
      },
    };
  };
  return {
    requests,
    setHandler(next: (socket: Socket, request: ScriptedGatewayRequest) => boolean | void) {
      handler = next;
    },
    start,
  };
}

test("listInputDevices round-trips input devices and preserves isLoopback", async () => {
  const gateway = createScriptedGateway([]);
  gateway.setHandler((socket, request) => {
    if (request.type === "list_input_devices") {
      reply(socket, request.requestId!, {
        type: "input_devices",
        devices: [
          { id: "wasapi:{0.0.1.00000000}.{abc}", name: "Headset Microphone", isLoopback: false },
          { id: "wavein:2", name: "Stereo Mix", isLoopback: true },
          { id: "wavein:3", name: "USB Mic" },
        ],
      });
    }
  });
  const gatewayServer = await gateway.start();
  try {
    const client = await LocalVoiceGatewayClient.connect({
      port: gatewayServer.port,
      token: "voice_token_1234567890",
    });
    const devices = await client.listInputDevices();
    assert.deepEqual(devices, [
      { id: "wasapi:{0.0.1.00000000}.{abc}", name: "Headset Microphone", isLoopback: false },
      { id: "wavein:2", name: "Stereo Mix", isLoopback: true },
      { id: "wavein:3", name: "USB Mic" },
    ]);
    assert.equal(
      gateway.requests.some((request) => request.type === "list_input_devices"),
      true,
    );
    client.close();
  } finally {
    await gatewayServer.close();
  }
});

test("pollEventsOnce dispatches partial_transcript, asr_failure, and speech_state while settling active v1 jobs", async () => {
  const events: unknown[] = [];
  const gateway = createScriptedGateway(events);
  const gatewayServer = await gateway.start();
  try {
    const client = await LocalVoiceGatewayClient.connect({
      port: gatewayServer.port,
      token: "voice_token_1234567890",
    });
    const partials: unknown[] = [];
    const failures: unknown[] = [];
    const states: unknown[] = [];
    client.onPartialTranscript((partial) => partials.push(partial));
    client.onAsrFailure((failure) => failures.push(failure));
    client.onSpeechState((state) => states.push(state));
    await client.health();
    await client.bootstrapSession("session_01");
    const admission = client.createAudioEpochAdmission();
    await client.enqueue(expression(), audioEnqueueAdmission(admission, admission.capture()));
    assert.equal(client.activeSpeechJobCount, 1);
    assert.deepEqual(client.activeV1SpeechJobIds, ["expr_01"]);
    const longText = "a".repeat(1_500);
    events.push(
      { type: "partial_transcript", sessionId: "session_01", inputId: "input_01", text: longText },
      { type: "partial_transcript", sessionId: "session_01", inputId: "input_01", text: "最新中间态" },
      {
        type: "asr_failure",
        sessionId: "session_01",
        inputId: "input_01",
        locale: "zh-CN",
        providerId: "local-rms-gate",
        modelRevision: "rms-v1",
        reasonCode: "asr_no_speech",
        timestampMs: 123,
      },
      {
        type: "asr_failure",
        sessionId: "session_01",
        inputId: "input_02",
        locale: "zh-CN",
        providerId: "fake-asr",
        modelRevision: "v1",
        reasonCode: "asr_failed",
        timestampMs: 124,
      },
      {
        type: "speech_state",
        sessionId: "session_01",
        jobId: "expr_01",
        epoch: 0,
        state: "queued",
        reasonCode: "queued",
      },
      {
        type: "speech_state",
        sessionId: "session_01",
        jobId: "expr_01",
        epoch: 0,
        state: "started",
        reasonCode: "started",
      },
    );
    await client.pollEvents();
    assert.equal(partials.length, 2);
    assert.equal((partials[0] as { text: string }).text.length, MAX_PARTIAL_TRANSCRIPT_LENGTH);
    assert.equal((partials[0] as { text: string }).text, "a".repeat(MAX_PARTIAL_TRANSCRIPT_LENGTH));
    assert.equal((partials[1] as { text: string }).text, "最新中间态");
    assert.deepEqual(client.lastPartialTranscript, {
      sessionId: "session_01",
      inputId: "input_01",
      text: "最新中间态",
    });
    assert.deepEqual(failures, [
      {
        sessionId: "session_01",
        inputId: "input_01",
        locale: "zh-CN",
        providerId: "local-rms-gate",
        modelRevision: "rms-v1",
        reasonCode: "asr_no_speech",
        timestampMs: 123,
        noSpeech: true,
      },
      {
        sessionId: "session_01",
        inputId: "input_02",
        locale: "zh-CN",
        providerId: "fake-asr",
        modelRevision: "v1",
        reasonCode: "asr_failed",
        timestampMs: 124,
        noSpeech: false,
      },
    ]);
    assert.deepEqual(states, [
      { sessionId: "session_01", jobId: "expr_01", epoch: 0, state: "queued", reasonCode: "queued" },
      { sessionId: "session_01", jobId: "expr_01", epoch: 0, state: "started", reasonCode: "started" },
    ]);
    assert.equal(client.activeSpeechJobCount, 1);
    assert.deepEqual(client.activeV1SpeechJobIds, ["expr_01"]);
    events.push({
      type: "speech_state",
      sessionId: "session_01",
      jobId: "expr_01",
      epoch: 0,
      state: "completed",
      reasonCode: "completed",
    });
    await client.pollEvents();
    assert.equal(client.activeSpeechJobCount, 0);
    assert.deepEqual(client.activeV1SpeechJobIds, []);
    assert.equal(states.length, 3);
    assert.equal((states[2] as { state: string }).state, "completed");
    client.close();
  } finally {
    await gatewayServer.close();
  }
});

test("waitForSpeechQuietBeforeCapture allows capture when no active speech job exists", async () => {
  const gateway = createScriptedGateway([]);
  const gatewayServer = await gateway.start();
  try {
    const client = await LocalVoiceGatewayClient.connect({
      port: gatewayServer.port,
      token: "voice_token_1234567890",
    });
    await client.health();
    const result = await client.waitForSpeechQuietBeforeCapture({ timeoutMs: 100 });
    assert.deepEqual(result, { ok: true, reason: "no_active_job" });
    client.close();
  } finally {
    await gatewayServer.close();
  }
});

test("waitForSpeechQuietBeforeCapture sends speech_cancel for an active v1 job and awaits a cancelled terminal state", async () => {
  const events: unknown[] = [];
  const gateway = createScriptedGateway(events);
  gateway.setHandler((socket, request) => {
    if (request.type === "speech_cancel") {
      const jobId = request.jobId as string;
      setTimeout(() => {
        events.push({
          type: "speech_state",
          sessionId: "session_01",
          jobId,
          epoch: 0,
          state: "cancelled",
          reasonCode: "speech_stop_for_capture",
        });
      }, 15);
      reply(socket, request.requestId!, { type: "accepted", value: true });
      return true;
    }
    return false;
  });
  const gatewayServer = await gateway.start();
  try {
    const client = await LocalVoiceGatewayClient.connect({
      port: gatewayServer.port,
      token: "voice_token_1234567890",
    });
    await client.health();
    await client.bootstrapSession("session_01");
    const admission = client.createAudioEpochAdmission();
    await client.enqueue(expression(), audioEnqueueAdmission(admission, admission.capture()));
    const result = await client.waitForSpeechQuietBeforeCapture({ timeoutMs: 1_000 });
    assert.deepEqual(result, { ok: true, reason: "speech_stop_confirmed" });
    const cancel = gateway.requests.find((request) => request.type === "speech_cancel");
    assert.equal(cancel?.jobId, "expr_01");
    assert.equal(cancel?.reasonCode, "speech_stop_for_capture");
    assert.equal(client.activeSpeechJobCount, 0);
    assert.deepEqual(client.activeV1SpeechJobIds, []);
    client.close();
  } finally {
    await gatewayServer.close();
  }
});

test("waitForSpeechQuietBeforeCapture sends cancel_speech for an active v2 job and awaits a completed playback observation", async () => {
  const gateway = createScriptedGateway([]);
  gateway.setHandler((socket, request) => {
    if (request.type === "cancel_speech") {
      const speechJobId = request.speechJobId as string;
      const sessionId = request.sessionId as string;
      const connectionEpoch = request.connectionEpoch as number;
      setTimeout(() => {
        socket.write(
          JSON.stringify({
            protocolVersion: 2,
            sessionId,
            connectionEpoch,
            timestampMs: Date.now(),
            type: "playback_observation",
            speechJobId,
            audioEndMs: 0,
            terminalStatus: "completed",
          }) + "\n",
        );
      }, 15);
    }
  });
  const gatewayServer = await gateway.start();
  try {
    const client = await LocalVoiceGatewayClient.connect({
      port: gatewayServer.port,
      token: "voice_token_1234567890",
    });
    await client.health();
    await client.streamSpeechChunk("session_v2", "speech_v2_1", 0, "你好。", true, Date.now() + 60_000);
    assert.equal(client.activeSpeechJobCount, 1);
    const result = await client.waitForSpeechQuietBeforeCapture({ timeoutMs: 1_000 });
    assert.deepEqual(result, { ok: true, reason: "speech_stop_confirmed" });
    const cancel = gateway.requests.find((request) => request.type === "cancel_speech");
    assert.equal(cancel?.speechJobId, "speech_v2_1");
    assert.equal(cancel?.reason, "speech_stop_for_capture");
    assert.equal(client.activeSpeechJobCount, 0);
    client.close();
  } finally {
    await gatewayServer.close();
  }
});

test("waitForSpeechQuietBeforeCapture fails closed on unknown_after_admission and never treats the job as idle", async () => {
  const gateway = createScriptedGateway([]);
  let unknownDelivered = false;
  gateway.setHandler((socket, request) => {
    if (request.type === "cancel_speech" && !unknownDelivered) {
      unknownDelivered = true;
      const speechJobId = request.speechJobId as string;
      const sessionId = request.sessionId as string;
      const connectionEpoch = request.connectionEpoch as number;
      setTimeout(() => {
        socket.write(
          JSON.stringify({
            protocolVersion: 2,
            sessionId,
            connectionEpoch,
            timestampMs: Date.now(),
            type: "playback_observation",
            speechJobId,
            audioEndMs: 0,
            terminalStatus: "unknown_after_admission",
          }) + "\n",
        );
      }, 15);
    }
  });
  const gatewayServer = await gateway.start();
  try {
    const client = await LocalVoiceGatewayClient.connect({
      port: gatewayServer.port,
      token: "voice_token_1234567890",
    });
    await client.health();
    await client.streamSpeechChunk("session_v2", "speech_v2_unknown", 0, "危险。", true, Date.now() + 60_000);
    const result = await client.waitForSpeechQuietBeforeCapture({ timeoutMs: 1_000 });
    assert.deepEqual(result, { ok: false, reason: "speech_stop_unknown_after_admission" });
    assert.equal(client.activeSpeechJobCount, 1);
    const second = await client.waitForSpeechQuietBeforeCapture({ timeoutMs: 60 });
    assert.equal(second.ok, false);
    assert.notEqual(second.reason, "no_active_job");
    assert.equal(client.activeSpeechJobCount, 1);
    client.close();
  } finally {
    await gatewayServer.close();
  }
});

test("waitForSpeechQuietBeforeCapture fails closed with speech_stop_timeout when no terminal event arrives", async () => {
  const gateway = createScriptedGateway([]);
  const gatewayServer = await gateway.start();
  try {
    const client = await LocalVoiceGatewayClient.connect({
      port: gatewayServer.port,
      token: "voice_token_1234567890",
    });
    await client.health();
    await client.streamSpeechChunk("session_v2", "speech_v2_timeout", 0, "等待。", true, Date.now() + 60_000);
    const startedAtMs = Date.now();
    const result = await client.waitForSpeechQuietBeforeCapture({ timeoutMs: 50 });
    assert.deepEqual(result, { ok: false, reason: "speech_stop_timeout" });
    assert.ok(Date.now() - startedAtMs >= 40);
    assert.equal(client.activeSpeechJobCount, 1);
    client.close();
  } finally {
    await gatewayServer.close();
  }
});
test("pttStart, pttStop and captureCancel send validated requests and fail closed when rejected or disconnected", async () => {
  const gateway = createScriptedGateway([]);
  gateway.setHandler((socket, request) => {
    if (request.type === "ptt_start") {
      if (request.sessionId === "session_bad") {
        reply(socket, request.requestId!, { type: "error", reasonCode: "capture_device_unavailable" });
      } else {
        reply(socket, request.requestId!, { type: "accepted", value: "input_ptt_01" });
      }
      return true;
    }
    if (request.type === "ptt_stop") {
      reply(socket, request.requestId!, { type: "accepted", value: "看看农场" });
      return true;
    }
    if (request.type === "capture_cancel") {
      reply(socket, request.requestId!, { type: "accepted", value: true });
      return true;
    }
    return false;
  });
  const gatewayServer = await gateway.start();
  try {
    const client = await LocalVoiceGatewayClient.connect({
      port: gatewayServer.port,
      token: "voice_token_1234567890",
    });
    await client.pttStart({ sessionId: "session_ptt", inputId: "input_01", locale: "zh-CN" });
    await client.pttStop({ reasonCode: "ptt_released" });
    await client.captureCancel({ reasonCode: "ptt_cancelled" });
    const sent = gateway.requests.filter(
      (request) => request.type === "ptt_start" || request.type === "ptt_stop" || request.type === "capture_cancel",
    );
    assert.equal(sent.length, 3);
    assert.deepEqual(
      {
        type: sent[0]?.type,
        sessionId: sent[0]?.sessionId,
        inputId: sent[0]?.inputId,
        locale: sent[0]?.locale,
      },
      { type: "ptt_start", sessionId: "session_ptt", inputId: "input_01", locale: "zh-CN" },
    );
    assert.deepEqual(
      { type: sent[1]?.type, reasonCode: sent[1]?.reasonCode },
      { type: "ptt_stop", reasonCode: "ptt_released" },
    );
    assert.deepEqual(
      { type: sent[2]?.type, reasonCode: sent[2]?.reasonCode },
      { type: "capture_cancel", reasonCode: "ptt_cancelled" },
    );

    await assert.rejects(() => client.pttStart({ sessionId: "session_bad" }), /capture_device_unavailable/);
    await assert.rejects(() => client.pttStart({ sessionId: "invalid session" }), /invalid_voice_gateway_request/);
    assert.equal(
      gateway.requests.filter((request) => request.type === "ptt_start").length,
      2,
      "an invalid ptt_start request must not reach the gateway",
    );
    client.close();
    await assert.rejects(() => client.pttStart({ sessionId: "session_ptt" }), /voice_gateway_disconnected/);
    await assert.rejects(() => client.pttStop(), /voice_gateway_disconnected/);
    await assert.rejects(() => client.captureCancel(), /voice_gateway_disconnected/);
  } finally {
    await gatewayServer.close();
  }
});
