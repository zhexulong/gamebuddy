import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  playerLaunchedDiscoveryPath,
  startPlayerLaunchedCompanionPipeServer,
} from "./player-launched-companion-pipe-server.js";
import { PlayerLaunchedCompanionSessionService } from "./player-launched-companion-session.js";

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
    assert.ok(
      child.signalCode !== null || child.exitCode !== 0,
      "a helper that broke the line protocol must not survive as a healthy pipe server",
    );
    await server.close();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
