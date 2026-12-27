import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  playerLaunchedDiscoveryPath,
  startPlayerLaunchedCompanionPipeServer,
} from "./player-launched-companion-pipe-server.js";
import { PlayerLaunchedCompanionSessionService } from "./player-launched-companion-session.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const rustHelperPath = resolve(
  hostRoot,
  "native-rs",
  "gamebuddy-win-helper",
  "target",
  "x86_64-pc-windows-msvc",
  "release",
  "gamebuddy-win-helper.exe",
);

test("player-launched discovery uses the canonical data-root record and replaces stale residue", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-player-launched-pipe-"));
  const service = new PlayerLaunchedCompanionSessionService({
    sessionRoot: join(root, "sessions"),
    target: {
      readSetupStatus: async () => ({ ready: true, missing: [], companion: null }),
      startAiClient: async () => ({ ok: true }),
      stopAiClient: async () => undefined,
    },
  });
  try {
    const discoveryPath = playerLaunchedDiscoveryPath(root);
    assert.equal(discoveryPath, join(root, "player-launched-service.json"));
    await writeFile(discoveryPath, '{"schemaVersion":0,"pipeName":"dead"}\n', "utf8");
    const server = await startPlayerLaunchedCompanionPipeServer(
      service,
      { discoveryPath, pipeNameFactory: () => "gamebuddy-player-launch-fixed" },
      {
        platform: "win32",
        spawnHelper: () => spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: "pipe" }),
      },
    );
    const record = JSON.parse(await readFile(discoveryPath, "utf8"));
    assert.deepEqual(record, {
      schemaVersion: 1,
      protocolVersion: 1,
      pipeName: "gamebuddy-player-launch-fixed",
      serviceInstanceId: service.serviceInstanceId,
    });
    assert.deepEqual(await readdir(root), ["player-launched-service.json"]);
    await server.close();
    await assert.rejects(readFile(discoveryPath, "utf8"), { code: "ENOENT" });
    await server.close();
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a malformed helper frame fails the helper closed instead of being silently dropped", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-player-launched-pipe-"));
  const service = new PlayerLaunchedCompanionSessionService({
    sessionRoot: join(root, "sessions"),
    target: {
      readSetupStatus: async () => ({ ready: true, missing: [], companion: null }),
      startAiClient: async () => ({ ok: true }),
      stopAiClient: async () => undefined,
    },
  });
  const child = spawn(process.execPath, ["-e", "process.stdout.write('not-json\\n'); setInterval(() => {}, 1000);"], {
    stdio: "pipe",
  });
  try {
    const server = await startPlayerLaunchedCompanionPipeServer(
      service,
      { discoveryPath: playerLaunchedDiscoveryPath(root), pipeNameFactory: () => "gamebuddy-player-launch-fixed" },
      { platform: "win32", spawnHelper: () => child },
    );
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    await Promise.race([
      exited,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("helper_not_terminated")), 5_000)),
    ]);
    assert.equal(child.signalCode !== null || child.exitCode !== 0, true);
    await server.close();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("player-launched pipe server spawns the native Rust control-pipe helper when configured", async (t) => {
  if (process.platform !== "win32") return t.skip("win32 only");
  try {
    await access(rustHelperPath);
  } catch {
    return t.skip("gamebuddy-win-helper.exe release build absent");
  }
  const root = await mkdtemp(join(tmpdir(), "gb-player-launched-pipe-rs-"));
  const service = new PlayerLaunchedCompanionSessionService({
    sessionRoot: join(root, "sessions"),
    target: {
      readSetupStatus: async () => ({ ready: true, missing: [], companion: null }),
      startAiClient: async () => ({ ok: true }),
      stopAiClient: async () => undefined,
    },
  });
  try {
    const server = await startPlayerLaunchedCompanionPipeServer(
      service,
      {
        discoveryPath: playerLaunchedDiscoveryPath(root),
        pipeNameFactory: () => `gb-pl-rs-${process.pid}-${Date.now()}`,
      },
      { platform: "win32", nativeHelperPath: rustHelperPath },
    );
    const record = JSON.parse(await readFile(server.discoveryPath, "utf8"));
    assert.equal(record.schemaVersion, 1);
    assert.equal(record.pipeName, server.pipeName);
    await server.close();
    await assert.rejects(readFile(server.discoveryPath, "utf8"), { code: "ENOENT" });
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
