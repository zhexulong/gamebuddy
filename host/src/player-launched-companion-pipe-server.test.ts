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
