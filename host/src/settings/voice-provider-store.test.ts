import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindWindowsStaleLockReclaimer } from "../path-lock.js";
import { createBuildWindowsStaleLockReclaimer } from "../windows-stale-lock-reclaimer/index.js";
import {
  createVoiceProviderService,
  voiceProviderKeysPath,
  VoiceProviderInputError,
  VoiceProviderRevisionConflict,
  voiceProvidersPath,
} from "./voice-provider-store.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

async function withTempRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "gb-voice-provider-store-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("voice provider store returns masked write-only keys and separates keys from provider config", async () => {
  await withTempRoot(async (root) => {
    const store = createVoiceProviderService(root);
    const initial = await store.read();
    assert.equal(initial.revision, 0);
    assert.equal(initial.tts.mode, "builtin_mimo");
    assert.equal(initial.tts.hasApiKey, false);
    assert.equal(initial.tts.apiKeyMask, null);
    assert.equal(initial.stt.mode, "builtin_groq");

    const updated = await store.update({
      expectedRevision: 0,
      tts: {
        mode: "openai_compatible",
        baseUrl: "https://tts.example.com/v1",
        model: "tts-1",
        voice: "alloy",
        allowLoopbackHttp: false,
        apiKey: "sk-live-secret-value-9876",
      },
    });
    assert.equal(updated.revision, 1);
    assert.equal(updated.tts.hasApiKey, true);
    assert.ok(updated.tts.apiKeyMask !== null);
    assert.ok(!JSON.stringify(updated).includes("sk-live-secret-value-9876"));

    const configRaw = await readFile(voiceProvidersPath(root), "utf8");
    assert.ok(!configRaw.includes("sk-live-secret-value-9876"));
    const keysRaw = await readFile(voiceProviderKeysPath(root), "utf8");
    assert.ok(keysRaw.includes("sk-live-secret-value-9876"));

    await assert.rejects(
      () => store.update({ expectedRevision: 0, stt: { model: "whisper-large-v3" } }),
      VoiceProviderRevisionConflict,
    );

    const cleared = await store.update({
      expectedRevision: 1,
      tts: { clearApiKey: true },
    });
    assert.equal(cleared.revision, 2);
    assert.equal(cleared.tts.hasApiKey, false);
    assert.equal(cleared.tts.apiKeyMask, null);
    await store.close();
  });
});

test("voice provider store blocks private/public-HTTP endpoints and requires opt-in for loopback HTTP", async () => {
  await withTempRoot(async (root) => {
    const store = createVoiceProviderService(root);
    await assert.rejects(
      () =>
        store.update({
          expectedRevision: 0,
          tts: { mode: "openai_compatible", baseUrl: "http://example.com/v1", allowLoopbackHttp: true },
        }),
      VoiceProviderInputError,
    );
    await assert.rejects(
      () =>
        store.update({
          expectedRevision: 0,
          tts: { mode: "openai_compatible", baseUrl: "http://192.168.1.5:8000/v1", allowLoopbackHttp: true },
        }),
      VoiceProviderInputError,
    );
    await assert.rejects(
      () =>
        store.update({
          expectedRevision: 0,
          tts: { mode: "openai_compatible", baseUrl: "http://127.0.0.1:8880/v1", allowLoopbackHttp: false },
        }),
      VoiceProviderInputError,
    );

    const loopback = await store.update({
      expectedRevision: 0,
      tts: { mode: "local", baseUrl: "http://127.0.0.1:8880/v1", model: "kokoro", allowLoopbackHttp: true },
    });
    assert.equal(loopback.revision, 1);
    assert.equal(loopback.tts.allowLoopbackHttp, true);
    await store.close();
  });
});

test("voice provider test maps mock transport responses to closed outcomes with redirect error", async () => {
  await withTempRoot(async (root) => {
    let nextStatus = 200;
    let sawRedirect: RequestRedirect | undefined;
    const store = createVoiceProviderService(root, {
      transport: async (_url, init) => {
        sawRedirect = init?.redirect;
        return new Response("{}", { status: nextStatus, headers: { "content-type": "application/json" } });
      },
    });
    await store.update({
      expectedRevision: 0,
      tts: {
        mode: "openai_compatible",
        baseUrl: "https://tts.example.com/v1",
        model: "tts-1",
        voice: "alloy",
        apiKey: "sk-test-probe-key-1234",
      },
    });

    const ok = await store.test({ expectedRevision: 1, target: "tts" });
    assert.deepEqual(ok, { outcome: "connected", target: "tts" });
    assert.equal(sawRedirect, "error");

    nextStatus = 401;
    const unauth = await store.test({ expectedRevision: 1, target: "tts" });
    assert.deepEqual(unauth, { outcome: "unauthorized", target: "tts" });
    await store.close();
  });
});
