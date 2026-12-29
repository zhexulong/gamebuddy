import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import test from "node:test";

import type { SpeechJob } from "./gateway.js";
import {
  OpenAiCompatibleAsrProvider,
  OpenAiCompatibleTtsProvider,
  probeOpenAiCompatibleEndpoint,
} from "./openai-compatible.js";

const API_KEY = "sk-test-secret-0123456789abcdef";
const DUMMY_PCM16 = new Uint8Array([0, 0, 100, 0, 200, 0, 50, 0]);

function makeJob(overrides: Partial<SpeechJob> = {}): SpeechJob {
  return {
    jobId: "job-1",
    sessionId: "session-1",
    epoch: 0,
    sourceEventId: "event-1",
    text: "你好，今天天气不错。",
    locale: "zh-CN",
    voiceProfile: "default",
    expiresAtMs: Date.now() + 10_000,
    interruptible: true,
    ...overrides,
  };
}

async function collectPcm(iterable: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function startMockServer(
  handler: (request: IncomingMessage, response: ServerResponse, body: Buffer) => void | Promise<void>,
): Promise<Readonly<{ baseUrl: string; close: () => Promise<void> }>> {
  const server: Server = createServer((request, response) => {
    void (async () => {
      const body = await readBody(request);
      await handler(request, response, body);
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server_address_unavailable");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}

function captureUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

test("rejects invalid baseUrl and unauthorized SSRF or HTTP targets before fetch", () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  };
  const invalidUrls = [
    "not a url",
    "ftp://example.com",
    "https://user:pass@example.com",
    "https://example.com/v1?x=1",
    "https://example.com/v1#frag",
    "http://example.com",
    "https://169.254.169.254",
    "https://10.0.0.1",
    "https://192.168.1.1",
    "https://172.16.0.1",
    "https://0.0.0.0",
    "https://[fe80::1]",
    "https://[fc00::1]",
    "https://[fd00::1]",
    "https://metadata",
  ];
  for (const baseUrl of invalidUrls) {
    assert.throws(
      () => new OpenAiCompatibleAsrProvider({ baseUrl, apiKey: API_KEY, allowLoopbackHttp: true, fetch: fetchImpl }),
      /openai_compatible_/,
      `expected rejection for ${baseUrl}`,
    );
  }
  assert.throws(
    () => new OpenAiCompatibleAsrProvider({ baseUrl: "http://example.com", apiKey: API_KEY, allowLoopbackHttp: true }),
    /openai_compatible_https_required/,
  );
  for (const baseUrl of ["http://127.0.0.1:8080", "http://localhost:8080", "http://[::1]:8080"]) {
    assert.throws(
      () => new OpenAiCompatibleAsrProvider({ baseUrl, apiKey: API_KEY, fetch: fetchImpl }),
      /openai_compatible_loopback_http_not_allowed/,
      `expected loopback http rejection without flag for ${baseUrl}`,
    );
  }
  assert.throws(
    () => new OpenAiCompatibleAsrProvider({ baseUrl: "https://api.example.com", apiKey: API_KEY, expectedHost: "other.example.com", fetch: fetchImpl }),
    /openai_compatible_expected_host_mismatch/,
  );
  assert.throws(
    () => new OpenAiCompatibleAsrProvider({ baseUrl: "https://api.example.com", apiKey: "", fetch: fetchImpl }),
    /openai_compatible_api_key_not_configured/,
  );
  assert.throws(
    () => new OpenAiCompatibleAsrProvider({ baseUrl: "https://api.example.com", apiKey: API_KEY, sampleRate: 24000, fetch: fetchImpl }),
    /openai_compatible_sample_rate_not_supported/,
  );
  assert.throws(
    () => new OpenAiCompatibleTtsProvider({ baseUrl: "https://api.example.com", apiKey: API_KEY, responseFormat: "mp3" as "pcm", fetch: fetchImpl }),
    /openai_compatible_response_format_unsupported/,
  );
  assert.equal(calls, 0);
});

test("HTTPS custom baseUrl works with guarded injected fetch for ASR and TTS", async () => {
  const captured: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = captureUrl(input);
    captured.push({ url, init: init ?? {} });
    if (url.endsWith("/v1/audio/transcriptions")) {
      return new Response(JSON.stringify({ text: "  hello from custom host  " }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.endsWith("/v1/audio/speech")) {
      return new Response(Uint8Array.from([0x10, 0x00, 0x20, 0x00]), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  const asr = new OpenAiCompatibleAsrProvider({
    baseUrl: "https://api.example.com/",
    apiKey: API_KEY,
    expectedHost: "api.example.com",
    prompt: "Preserve English words.",
    fetch: fetchImpl,
  });
  const transcript = await asr.transcribe(DUMMY_PCM16, "zh-CN", new AbortController().signal);
  assert.equal(transcript, "hello from custom host");
  const asrCall = captured[0]!;
  assert.equal(asrCall.url, "https://api.example.com/v1/audio/transcriptions");
  assert.equal(asrCall.init.redirect, "error");
  assert.equal(asrCall.init.method, "POST");
  assert.equal((asrCall.init.headers as Record<string, string>).Authorization, `Bearer ${API_KEY}`);
  const formData = asrCall.init.body as FormData;
  assert.equal(formData.get("model"), "whisper-1");
  assert.equal(formData.get("language"), "zh");
  assert.equal(formData.get("prompt"), "Preserve English words.");
  const file = formData.get("file") as Blob;
  const wav = new Uint8Array(await file.arrayBuffer());
  assert.equal(Buffer.from(wav.subarray(0, 4)).toString("ascii"), "RIFF");
  assert.equal(wav.byteLength, 44 + DUMMY_PCM16.byteLength);

  const tts = new OpenAiCompatibleTtsProvider({
    baseUrl: "https://api.example.com/v1",
    apiKey: API_KEY,
    expectedHost: "api.example.com:443",
    model: "custom-tts",
    voice: "nova",
    fetch: fetchImpl,
  });
  const chunks = await collectPcm(tts.synthesize(makeJob({ text: "speak this" }), new AbortController().signal));
  assert.deepEqual(chunks.map((chunk) => Array.from(chunk)), [[0x10, 0x00, 0x20, 0x00]]);
  const ttsCall = captured[1]!;
  assert.equal(ttsCall.url, "https://api.example.com/v1/audio/speech");
  assert.equal(ttsCall.init.redirect, "error");
  assert.equal((ttsCall.init.headers as Record<string, string>).Authorization, `Bearer ${API_KEY}`);
  assert.deepEqual(JSON.parse(ttsCall.init.body as string), {
    model: "custom-tts",
    input: "speak this",
    voice: "nova",
    response_format: "pcm",
  });
});

test("explicit allowLoopbackHttp allows real local HTTP round-trip for ASR and TTS", async () => {
  const seen: Array<{ path: string; contentType: string | undefined }> = [];
  const mock = await startMockServer((request, response, body) => {
    seen.push({ path: request.url ?? "", contentType: request.headers["content-type"] });
    if (request.url === "/v1/audio/transcriptions") {
      assert.equal(request.method, "POST");
      assert.match(request.headers["content-type"] ?? "", /multipart\/form-data/);
      assert.equal(request.headers.authorization, `Bearer ${API_KEY}`);
      assert.ok(body.includes(Buffer.from("RIFF")));
      assert.ok(body.includes(Buffer.from('name="model"')));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ text: "local transcript" }));
      return;
    }
    if (request.url === "/v1/audio/speech") {
      assert.equal(request.method, "POST");
      assert.equal(request.headers.authorization, `Bearer ${API_KEY}`);
      const payload = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      assert.equal(payload.model, "tts-1");
      assert.equal(payload.input, "local speech");
      assert.equal(payload.voice, "alloy");
      assert.equal(payload.response_format, "pcm");
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(Buffer.from([1, 0, 2, 0]));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  try {
    const asr = new OpenAiCompatibleAsrProvider({
      baseUrl: mock.baseUrl,
      apiKey: API_KEY,
      allowLoopbackHttp: true,
      expectedHost: new URL(mock.baseUrl).host,
    });
    const transcript = await asr.transcribe(DUMMY_PCM16, "en-US", new AbortController().signal);
    assert.equal(transcript, "local transcript");

    const tts = new OpenAiCompatibleTtsProvider({
      baseUrl: mock.baseUrl,
      apiKey: API_KEY,
      allowLoopbackHttp: true,
    });
    const chunks = await collectPcm(tts.synthesize(makeJob({ text: "local speech" }), new AbortController().signal));
    assert.deepEqual(chunks.map((chunk) => Array.from(chunk)), [[1, 0, 2, 0]]);
    assert.deepEqual(
      seen.map((entry) => entry.path),
      ["/v1/audio/transcriptions", "/v1/audio/speech"],
    );
  } finally {
    await mock.close();
  }
});

test("3xx redirect is rejected without following and uses redirect error mode", async () => {
  let redirectRequests = 0;
  let followedRequests = 0;
  const mock = await startMockServer((request, response) => {
    if (request.url === "/elsewhere") {
      followedRequests += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ text: "should not be reached" }));
      return;
    }
    redirectRequests += 1;
    response.writeHead(302, { location: "/elsewhere" });
    response.end();
  });
  try {
    const asr = new OpenAiCompatibleAsrProvider({
      baseUrl: mock.baseUrl,
      apiKey: API_KEY,
      allowLoopbackHttp: true,
    });
    await assert.rejects(
      () => asr.transcribe(DUMMY_PCM16, "en", new AbortController().signal),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /openai_compatible_redirect_rejected|openai_compatible_network_error/);
        assert.equal(error.message.includes(API_KEY), false);
        return true;
      },
    );
    assert.equal(redirectRequests, 1);
    assert.equal(followedRequests, 0);
  } finally {
    await mock.close();
  }

  let capturedRedirect: RequestRedirect | undefined;
  const injected: typeof fetch = async (_input, init) => {
    capturedRedirect = init?.redirect;
    throw new Error("unexpected redirect status code");
  };
  const injectedProvider = new OpenAiCompatibleAsrProvider({
    baseUrl: "https://api.example.com",
    apiKey: API_KEY,
    fetch: injected,
  });
  await assert.rejects(
    () => injectedProvider.transcribe(DUMMY_PCM16, "en", new AbortController().signal),
    /openai_compatible_redirect_rejected/,
  );
  assert.equal(capturedRedirect, "error");
});

test("expectedHost mismatch is rejected before any network call", async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  };
  assert.throws(
    () =>
      new OpenAiCompatibleTtsProvider({
        baseUrl: "https://api.example.com:8443",
        apiKey: API_KEY,
        expectedHost: "api.example.com",
        fetch: fetchImpl,
      }),
    /openai_compatible_expected_host_mismatch/,
  );
  assert.throws(
    () =>
      new OpenAiCompatibleTtsProvider({
        baseUrl: "https://api.example.com",
        apiKey: API_KEY,
        expectedHost: "https://api.example.com",
        fetch: fetchImpl,
      }),
    /openai_compatible_expected_host_invalid/,
  );
  assert.equal(calls, 0);
});

test("provider errors never echo the API key, secrets, or raw provider bodies", async () => {
  const secretBody = `invalid api key ${API_KEY} token=sk_live_secret_payload`;
  let fetchImpl: typeof fetch = async () =>
    new Response(secretBody, { status: 401, headers: { "content-type": "application/json" } });
  const asr = new OpenAiCompatibleAsrProvider({
    baseUrl: "https://api.example.com",
    apiKey: API_KEY,
    fetch: fetchImpl,
  });
  await assert.rejects(
    () => asr.transcribe(DUMMY_PCM16, "en", new AbortController().signal),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "openai_compatible_transcription_failed:http_401");
      assert.equal(error.message.includes(API_KEY), false);
      assert.equal(error.message.includes("sk_live_secret_payload"), false);
      assert.equal(error.message.includes(secretBody), false);
      return true;
    },
  );

  const tts = new OpenAiCompatibleTtsProvider({
    baseUrl: "https://api.example.com",
    apiKey: API_KEY,
    fetch: fetchImpl,
  });
  await assert.rejects(
    () => collectPcm(tts.synthesize(makeJob(), new AbortController().signal)),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "openai_compatible_speech_failed:http_401");
      assert.equal(error.message.includes("sk_live_secret_payload"), false);
      return true;
    },
  );

  fetchImpl = async () => {
    throw new Error(`socket failed for ${API_KEY} with Bearer sk_network_secret_token`);
  };
  const leaking = new OpenAiCompatibleAsrProvider({
    baseUrl: "https://api.example.com",
    apiKey: API_KEY,
    fetch: fetchImpl,
  });
  await assert.rejects(
    () => leaking.transcribe(DUMMY_PCM16, "en", new AbortController().signal),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^openai_compatible_network_error:/);
      assert.equal(error.message.includes(API_KEY), false);
      assert.equal(error.message.includes("sk_network_secret_token"), false);
      return true;
    },
  );
});

test("invalid PCM, empty input, invalid responses, and AbortSignal are handled cleanly", async () => {
  let calls = 0;
  const countingFetch: typeof fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  };
  const asr = new OpenAiCompatibleAsrProvider({
    baseUrl: "https://api.example.com",
    apiKey: API_KEY,
    fetch: countingFetch,
  });
  await assert.rejects(
    () => asr.transcribe(new Uint8Array(0), "en", new AbortController().signal),
    /invalid_pcm16_audio/,
  );
  await assert.rejects(
    () => asr.transcribe(new Uint8Array([1, 2, 3]), "en", new AbortController().signal),
    /invalid_pcm16_audio/,
  );

  const tts = new OpenAiCompatibleTtsProvider({
    baseUrl: "https://api.example.com",
    apiKey: API_KEY,
    fetch: countingFetch,
  });
  await assert.rejects(
    () => collectPcm(tts.synthesize(makeJob({ text: "   " }), new AbortController().signal)),
    /openai_compatible_empty_input/,
  );

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(() => asr.transcribe(DUMMY_PCM16, "en", preAborted.signal), /asr_cancelled/);
  await assert.rejects(() => collectPcm(tts.synthesize(makeJob(), preAborted.signal)), /tts_cancelled/);
  assert.equal(calls, 0);

  const abortingFetch: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(new DOMException("aborted", "AbortError"));
        return;
      }
      signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    });
  const abortableAsr = new OpenAiCompatibleAsrProvider({
    baseUrl: "https://api.example.com",
    apiKey: API_KEY,
    fetch: abortingFetch,
  });
  const controller = new AbortController();
  const pending = abortableAsr.transcribe(DUMMY_PCM16, "en", controller.signal);
  controller.abort();
  await assert.rejects(() => pending, /asr_cancelled/);

  let responseFetch: typeof fetch = async () => new Response(new Uint8Array(0), { status: 200 });
  const emptyAudio = new OpenAiCompatibleTtsProvider({
    baseUrl: "https://api.example.com",
    apiKey: API_KEY,
    fetch: responseFetch,
  });
  await assert.rejects(
    () => collectPcm(emptyAudio.synthesize(makeJob(), new AbortController().signal)),
    /openai_compatible_empty_audio/,
  );

  responseFetch = async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  const oddAudio = new OpenAiCompatibleTtsProvider({
    baseUrl: "https://api.example.com",
    apiKey: API_KEY,
    fetch: responseFetch,
  });
  await assert.rejects(
    () => collectPcm(oddAudio.synthesize(makeJob(), new AbortController().signal)),
    /openai_compatible_invalid_pcm16_audio/,
  );

  responseFetch = async () => new Response("not json", { status: 200 });
  const badJsonAsr = new OpenAiCompatibleAsrProvider({
    baseUrl: "https://api.example.com",
    apiKey: API_KEY,
    fetch: responseFetch,
  });
  await assert.rejects(
    () => badJsonAsr.transcribe(DUMMY_PCM16, "en", new AbortController().signal),
    /openai_compatible_invalid_json_response/,
  );
});

test("endpoint probe validates endpoint and credentials before any fetch", async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  };
  for (const baseUrl of [
    "not a url",
    "http://example.com",
    "https://169.254.169.254",
    "https://10.0.0.1",
    "https://user:pass@example.com",
    "http://127.0.0.1:8080",
  ]) {
    assert.deepEqual(
      await probeOpenAiCompatibleEndpoint({ kind: "tts", baseUrl, apiKey: API_KEY, fetch: fetchImpl }),
      { ok: false, code: "invalid_endpoint" },
      baseUrl,
    );
  }
  assert.deepEqual(
    await probeOpenAiCompatibleEndpoint({
      kind: "stt",
      baseUrl: "https://api.example.com",
      apiKey: "",
      fetch: fetchImpl,
    }),
    { ok: false, code: "invalid_endpoint" },
  );
  assert.deepEqual(
    await probeOpenAiCompatibleEndpoint({
      kind: "tts",
      baseUrl: "https://api.example.com",
      apiKey: API_KEY,
      voice: "x".repeat(129),
      fetch: fetchImpl,
    }),
    { ok: false, code: "invalid_endpoint" },
  );
  assert.deepEqual(
    await probeOpenAiCompatibleEndpoint({
      kind: "other" as "tts",
      baseUrl: "https://api.example.com",
      apiKey: API_KEY,
      fetch: fetchImpl,
    }),
    { ok: false, code: "invalid_endpoint" },
  );
  assert.equal(calls, 0);
});

test("endpoint probe sends minimal authenticated TTS and STT probes with redirect error", async () => {
  const captured: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = captureUrl(input);
    captured.push({ url, init: init ?? {} });
    if (url.endsWith("/v1/audio/speech")) return new Response(Uint8Array.from([0, 0]), { status: 200 });
    return new Response(JSON.stringify({ text: "" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  assert.deepEqual(
    await probeOpenAiCompatibleEndpoint({
      kind: "tts",
      baseUrl: "https://api.example.com",
      apiKey: API_KEY,
      model: "custom-tts",
      voice: "nova",
      fetch: fetchImpl,
    }),
    { ok: true },
  );
  const ttsCall = captured[0]!;
  assert.equal(ttsCall.url, "https://api.example.com/v1/audio/speech");
  assert.equal(ttsCall.init.method, "POST");
  assert.equal(ttsCall.init.redirect, "error");
  assert.equal((ttsCall.init.headers as Record<string, string>).Authorization, `Bearer ${API_KEY}`);
  assert.deepEqual(JSON.parse(ttsCall.init.body as string), {
    model: "custom-tts",
    input: ".",
    voice: "nova",
    response_format: "pcm",
  });

  assert.deepEqual(
    await probeOpenAiCompatibleEndpoint({
      kind: "stt",
      baseUrl: "https://api.example.com/v1",
      apiKey: API_KEY,
      model: "custom-stt",
      fetch: fetchImpl,
    }),
    { ok: true },
  );
  const sttCall = captured[1]!;
  assert.equal(sttCall.url, "https://api.example.com/v1/audio/transcriptions");
  assert.equal(sttCall.init.method, "POST");
  assert.equal(sttCall.init.redirect, "error");
  assert.equal((sttCall.init.headers as Record<string, string>).Authorization, `Bearer ${API_KEY}`);
  const formData = sttCall.init.body as FormData;
  assert.equal(formData.get("model"), "custom-stt");
  assert.ok(formData.get("file") instanceof Blob);
});

test("endpoint probe maps HTTP statuses, network errors, redirects, and timeouts to stable codes", async () => {
  const statusCases: ReadonlyArray<readonly [number, string]> = [
    [401, "unauthorized"],
    [403, "unauthorized"],
    [404, "not_found"],
    [429, "rate_limited"],
    [400, "endpoint_error"],
    [500, "endpoint_error"],
    [503, "endpoint_error"],
  ];
  for (const [status, code] of statusCases) {
    const result = await probeOpenAiCompatibleEndpoint({
      kind: "tts",
      baseUrl: "https://api.example.com",
      apiKey: API_KEY,
      fetch: async () => new Response(`sensitive body ${API_KEY}`, { status }),
    });
    assert.deepEqual(result, { ok: false, code }, `status ${status}`);
    assert.equal(JSON.stringify(result).includes(API_KEY), false);
    assert.equal(JSON.stringify(result).includes("sensitive body"), false);
  }
  assert.deepEqual(
    await probeOpenAiCompatibleEndpoint({
      kind: "tts",
      baseUrl: "https://api.example.com",
      apiKey: API_KEY,
      fetch: async () => {
        throw new Error(`network failed for ${API_KEY} with raw body`);
      },
    }),
    { ok: false, code: "unreachable" },
  );
  assert.deepEqual(
    await probeOpenAiCompatibleEndpoint({
      kind: "tts",
      baseUrl: "https://api.example.com",
      apiKey: API_KEY,
      fetch: async () => {
        throw new Error("unexpected redirect status code 302");
      },
    }),
    { ok: false, code: "endpoint_error" },
  );
  const preAborted = new AbortController();
  preAborted.abort();
  assert.deepEqual(
    await probeOpenAiCompatibleEndpoint({
      kind: "stt",
      baseUrl: "https://api.example.com",
      apiKey: API_KEY,
      signal: preAborted.signal,
      fetch: async () => new Response("{}", { status: 200 }),
    }),
    { ok: false, code: "timeout" },
  );
  assert.deepEqual(
    await probeOpenAiCompatibleEndpoint({
      kind: "stt",
      baseUrl: "https://api.example.com",
      apiKey: API_KEY,
      timeoutMs: 20,
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), {
            once: true,
          });
        }),
    }),
    { ok: false, code: "timeout" },
  );
});

test("endpoint probe rejects malformed or empty successful responses as invalid_response", async () => {
  const invalidResponses: ReadonlyArray<readonly ["tts" | "stt", Response]> = [
    ["tts", new Response(new Uint8Array(0), { status: 200 })],
    ["tts", new Response(JSON.stringify({ error: "not audio" }), { status: 200, headers: { "content-type": "application/json" } })],
    ["stt", new Response("not json", { status: 200 })],
    ["stt", new Response(JSON.stringify({ transcript: "missing text" }), { status: 200 })],
  ];
  for (const [kind, response] of invalidResponses) {
    assert.deepEqual(
      await probeOpenAiCompatibleEndpoint({
        kind,
        baseUrl: "https://api.example.com",
        apiKey: API_KEY,
        fetch: async () => response,
      }),
      { ok: false, code: "invalid_response" },
    );
  }
  assert.deepEqual(
    await probeOpenAiCompatibleEndpoint({
      kind: "stt",
      baseUrl: "https://api.example.com",
      apiKey: API_KEY,
      fetch: async () => new Response(JSON.stringify({ text: "local probe" }), { status: 200 }),
    }),
    { ok: true },
  );
});

test("endpoint probe works against explicit loopback HTTP mock server for TTS and STT", async () => {
  const seen: Array<{ path: string; auth: string | undefined }> = [];
  const mock = await startMockServer((request, response, body) => {
    seen.push({ path: request.url ?? "", auth: request.headers.authorization });
    if (request.url === "/v1/audio/speech") {
      assert.equal(request.method, "POST");
      assert.ok(body.length > 0);
      response.writeHead(200, { "content-type": "audio/pcm" });
      response.end(Buffer.from([0, 0]));
      return;
    }
    if (request.url === "/v1/audio/transcriptions") {
      assert.equal(request.method, "POST");
      assert.match(request.headers["content-type"] ?? "", /multipart\/form-data/);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ text: "" }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  try {
    assert.deepEqual(
      await probeOpenAiCompatibleEndpoint({
        kind: "tts",
        baseUrl: mock.baseUrl,
        apiKey: API_KEY,
        allowLoopbackHttp: true,
      }),
      { ok: true },
    );
    assert.deepEqual(
      await probeOpenAiCompatibleEndpoint({
        kind: "stt",
        baseUrl: mock.baseUrl,
        apiKey: API_KEY,
        allowLoopbackHttp: true,
      }),
      { ok: true },
    );
    assert.deepEqual(
      seen.map((entry) => entry.path),
      ["/v1/audio/speech", "/v1/audio/transcriptions"],
    );
    assert.equal(seen.every((entry) => entry.auth === `Bearer ${API_KEY}`), true);
    assert.deepEqual(
      await probeOpenAiCompatibleEndpoint({
        kind: "tts",
        baseUrl: mock.baseUrl,
        apiKey: API_KEY,
        fetch: async () => new Response("{}", { status: 200 }),
      }),
      { ok: false, code: "invalid_endpoint" },
    );
  } finally {
    await mock.close();
  }
});
