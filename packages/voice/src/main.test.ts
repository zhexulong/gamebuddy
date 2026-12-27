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
      key === "GAMEBUDDY_WINDOWS_OUTPUT_DEVICE"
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
