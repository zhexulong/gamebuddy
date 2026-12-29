import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const MAIN_ENTRY = fileURLToPath(new URL("./main.js", import.meta.url));
const TOKEN = "voice_token_1234567890";

async function freePort(): Promise<number> {
  return await new Promise<number>((resolvePromise, rejectPromise) => {
    const server = createServer();
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        rejectPromise(new Error("voice_main_test_port_unavailable"));
        return;
      }
      const port = address.port;
      server.close((error) => (error === undefined ? resolvePromise(port) : rejectPromise(error)));
    });
  });
}

function childEnv(port: number, overrides: Readonly<Record<string, string>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (
      key === "GROQ_API_KEY" ||
      key === "GAMEBUDDY_SENSEVOICE_ASSET_MANIFEST" ||
      key === "MIMO_API_KEY" ||
      key === "GAMEBUDDY_MIMO_VOICE" ||
      key === "GAMEBUDDY_MIMO_PERSONA" ||
      key === "GAMEBUDDY_MIMO_STYLE" ||
      key === "GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION" ||
      key === "GAMEBUDDY_VOICE_CAPTURE_ADMISSION" ||
      key === "GAMEBUDDY_WINDOWS_INPUT_DEVICE" ||
      key === "GAMEBUDDY_WINDOWS_OUTPUT_DEVICE" ||
      key === "GAMEBUDDY_VOICE_ASR_LOCALE" ||
      key === "GAMEBUDDY_VOICE_ASR_PROVIDER" ||
      key === "GAMEBUDDY_VOICE_ASR_BASE_URL" ||
      key === "GAMEBUDDY_VOICE_ASR_API_KEY" ||
      key === "GAMEBUDDY_VOICE_ASR_MODEL" ||
      key === "GAMEBUDDY_VOICE_ASR_ALLOW_LOOPBACK_HTTP" ||
      key === "GAMEBUDDY_VOICE_TTS_PROVIDER" ||
      key === "GAMEBUDDY_VOICE_TTS_BASE_URL" ||
      key === "GAMEBUDDY_VOICE_TTS_API_KEY" ||
      key === "GAMEBUDDY_VOICE_TTS_MODEL" ||
      key === "GAMEBUDDY_VOICE_TTS_VOICE" ||
      key === "GAMEBUDDY_VOICE_TTS_ALLOW_LOOPBACK_HTTP" ||
      key === "GAMEBUDDY_VOICE_STRIP_ACTION_BEATS" ||
      key === "GAMEBUDDY_VOICE_VAD_SENSITIVITY" ||
      key === "GAMEBUDDY_VOICE_BARGE_IN_ENABLED" ||
      key === "GAMEBUDDY_VOICE_PLAYBACK_MODE" ||
      key === "GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_URL" ||
      key === "GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_TOKEN"
    ) {
      continue;
    }
    env[key] = value;
  }
  env.GAMEBUDDY_VOICE_PORT = String(port);
  env.GAMEBUDDY_VOICE_TOKEN = TOKEN;
  env.GROQ_API_KEY = "voice_main_test_groq_key_1234";
  for (const [key, value] of Object.entries(overrides)) env[key] = value;
  return env;
}

async function exchangeHealth(port: number): Promise<{ status: string; capabilities: Record<string, unknown> }> {
  return await new Promise((resolvePromise, rejectPromise) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let output = "";
    socket.setEncoding("utf8");
    socket.once("error", rejectPromise);
    socket.on("connect", () => {
      socket.write(
        `${[
          { type: "hello", token: TOKEN, protocolVersion: 1, requestId: "main_hello" },
          { type: "health", requestId: "main_health" },
        ]
          .map((message) => JSON.stringify(message))
          .join("\n")}\n`,
      );
    });
    socket.on("data", (chunk: string) => {
      output += chunk;
      const lines = output.split("\n").filter(Boolean);
      if (lines.length >= 2) {
        socket.end();
        const health = JSON.parse(lines[1]!) as { status: string; capabilities: Record<string, unknown> };
        resolvePromise({ status: health.status, capabilities: health.capabilities });
      }
    });
  });
}

async function probeMain(overrides: Readonly<Record<string, string>>): Promise<{
  status: string;
  capabilities: Record<string, unknown>;
}> {
  const port = await freePort();
  const directory = await mkdtemp(join(tmpdir(), "voice-main-admission-"));
  const child = spawn(process.execPath, [MAIN_ENTRY], {
    cwd: directory,
    env: childEnv(port, overrides),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const deadline = Date.now() + 10_000;
      const timer = setInterval(() => {
        if (stdout.includes("listening on")) {
          clearInterval(timer);
          resolvePromise();
          return;
        }
        if (child.exitCode !== null || Date.now() > deadline) {
          clearInterval(timer);
          rejectPromise(new Error(`voice_main_test_start_failed:${child.exitCode ?? "timeout"}:${stderr.slice(0, 200)}`));
        }
      }, 20);
      void new Promise<void>((resolve) => child.once("exit", () => resolve())).then(() => {
        clearInterval(timer);
        if (!stdout.includes("listening on")) rejectPromise(new Error("voice_main_test_exited_early"));
      });
    });
    return await exchangeHealth(port);
  } finally {
    if (child.exitCode === null) child.kill();
    await new Promise<void>((resolvePromise) => {
      if (child.exitCode !== null) {
        resolvePromise();
        return;
      }
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
        resolvePromise();
      }, 3_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

test("voice main keeps capture admission independent from cloud TTS admission", async () => {
  const captureReadyOnWindows = process.platform === "win32";
  const cases: Readonly<Record<string, string>>[] = [
    {},
    { GAMEBUDDY_VOICE_CAPTURE_ADMISSION: "desktop-mic-consent-v1" },
    { GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION: "revoked", GAMEBUDDY_VOICE_CAPTURE_ADMISSION: "desktop-mic-consent-v1" },
    { GAMEBUDDY_VOICE_CAPTURE_ADMISSION: "denied" },
    { GAMEBUDDY_VOICE_CAPTURE_ADMISSION: "revoked" },
    { GAMEBUDDY_VOICE_CAPTURE_ADMISSION: "undecided" },
    { GAMEBUDDY_VOICE_CAPTURE_ADMISSION: "unknown" },
    {
      MIMO_API_KEY: "voice_main_test_mimo_key_1234",
      GAMEBUDDY_MIMO_VOICE: "冰糖",
    },
  ];
  for (const overrides of cases) {
    const result = await probeMain(overrides);
    const captureAdmission = overrides.GAMEBUDDY_VOICE_CAPTURE_ADMISSION;
    const expectedCapture =
      captureReadyOnWindows && (captureAdmission === undefined || captureAdmission === "desktop-mic-consent-v1");
    assert.equal(
      result.capabilities.captureReady,
      expectedCapture,
      `captureReady for ${JSON.stringify(overrides)}`,
    );
    assert.equal(result.capabilities.speechReady, false, `speechReady for ${JSON.stringify(overrides)}`);
    assert.equal(result.capabilities.ready, false, `ready for ${JSON.stringify(overrides)}`);
    assert.equal(result.status, "unavailable", `status for ${JSON.stringify(overrides)}`);
  }
});

async function probeMainFailure(
  overrides: Readonly<Record<string, string>>,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const port = await freePort();
  const directory = await mkdtemp(join(tmpdir(), "voice-main-failure-"));
  const child = spawn(process.execPath, [MAIN_ENTRY], {
    cwd: directory,
    env: childEnv(port, overrides),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const exitCode = await new Promise<number | null>((resolvePromise) => {
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
        resolvePromise(null);
      }, 10_000);
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolvePromise(code);
      });
    });
    return { exitCode, stdout, stderr };
  } finally {
    if (child.exitCode === null) child.kill();
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

test("voice main honors explicit BYOK ASR provider and locale env without calling the network", async () => {
  const result = await probeMain({
    GAMEBUDDY_VOICE_ASR_PROVIDER: "openai_compatible",
    GAMEBUDDY_VOICE_ASR_BASE_URL: "https://api.example.com/v1",
    GAMEBUDDY_VOICE_ASR_API_KEY: "voice_main_test_byok_key_1234567890",
    GAMEBUDDY_VOICE_ASR_MODEL: "whisper-large-v3-turbo",
    GAMEBUDDY_VOICE_ASR_LOCALE: "en-US",
  });
  assert.equal(result.capabilities.captureReady, process.platform === "win32");
  assert.equal(result.capabilities.speechReady, false);
});

test("voice main keeps BYOK provider keys separated from speech consent admission", async () => {
  const withoutAdmission = await probeMain({
    GAMEBUDDY_VOICE_TTS_PROVIDER: "openai_compatible",
    GAMEBUDDY_VOICE_TTS_BASE_URL: "not-a-valid-url",
    GAMEBUDDY_VOICE_TTS_API_KEY: "voice_main_test_byok_key_1234567890",
  });
  assert.equal(withoutAdmission.capabilities.speechReady, false);

  const admittedValid = await probeMain({
    GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION: "desktop-consent-v1",
    GAMEBUDDY_VOICE_TTS_PROVIDER: "openai_compatible",
    GAMEBUDDY_VOICE_TTS_BASE_URL: "https://api.example.com/v1",
    GAMEBUDDY_VOICE_TTS_API_KEY: "voice_main_test_byok_key_1234567890",
    GAMEBUDDY_VOICE_TTS_MODEL: "tts-1",
    GAMEBUDDY_VOICE_TTS_VOICE: "nova",
  });
  assert.equal(admittedValid.capabilities.speechReady, false);
});

test("voice main fails closed when an explicitly selected provider is misconfigured", async () => {
  const invalidAsrProvider = await probeMainFailure({ GAMEBUDDY_VOICE_ASR_PROVIDER: "unknown_provider" });
  assert.equal(invalidAsrProvider.exitCode, 1);
  assert.match(invalidAsrProvider.stderr, /voice_asr_provider_invalid/);

  const misconfiguredAdmittedTts = await probeMainFailure({
    GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION: "desktop-consent-v1",
    GAMEBUDDY_VOICE_TTS_PROVIDER: "openai_compatible",
  });
  assert.equal(misconfiguredAdmittedTts.exitCode, 1);
  assert.match(misconfiguredAdmittedTts.stderr, /openai_compatible_base_url_invalid/);

  const invalidLocale = await probeMainFailure({ GAMEBUDDY_VOICE_ASR_LOCALE: "bad locale!" });
  assert.equal(invalidLocale.exitCode, 2);
});
