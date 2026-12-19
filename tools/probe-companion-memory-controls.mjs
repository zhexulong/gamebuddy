#!/usr/bin/env node
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MEMORY_ENTRY = join(
  REPOSITORY_ROOT,
  "vendor",
  "magic-context",
  "packages",
  "pi-plugin",
  "dist",
  "memory",
  "index.js",
);

export async function runMemoryControlsProbe() {
  const { createGameBuddyPlayerMemoryCrudFacade } = await import(pathToFileURL(MEMORY_ENTRY).href);
  const root = mkdtempSync(join(tmpdir(), "gamebuddy-memory-controls-"));
  const runtimeCwd = join(root, "runtime-root");
  mkdirSync(join(runtimeCwd, "data", "cortexkit", "magic-context"), { recursive: true });
  const continuityId = "continuity_memory_controls_probe";
  const profileId = "default-companion";
  const profileRevision = 1;
  const binding = { continuityId, runtimeCwd, profileId, profileRevision };
  const input = { continuityId, profileId, profileRevision };
  try {
    const facade = createGameBuddyPlayerMemoryCrudFacade(binding);
    const before = await facade.listMemories(input);
    const created = await facade.create({ ...input, content: "玩家在雨天想喝一杯热姜茶。" });
    const afterCreate = await facade.listMemories(input);
    const updated = await facade.update({
      ...input,
      stateToken: created.stateToken,
      content: "玩家在雨天想喝一杯热姜茶，坐在木椅旁慢慢喝。",
    });
    const afterUpdate = await facade.listMemories(input);
    const archived = await facade.archive({ ...input, stateToken: updated.stateToken });
    const afterArchive = await facade.listMemories(input);
    const db = new DatabaseSync(join(runtimeCwd, "data", "cortexkit", "magic-context", "context.db"), {
      readOnly: true,
    });
    let stored = null;
    try {
      stored = db
        .prepare("SELECT content, status FROM memories WHERE content LIKE ? ORDER BY id DESC LIMIT 1")
        .get("%热姜茶%");
    } finally {
      db.close();
    }
    const checks = {
      listedBeforeCount: before.length,
      createdIsPlayerAuthored: created.playerAuthored === true,
      createdStatusActive: created.status === "active",
      visibleAfterCreate: afterCreate.some((row) => row.stateToken === created.stateToken),
      updatedContentReplaced: updated.content.includes("坐在木椅旁") && updated.status === "active",
      visibleAfterUpdate: afterUpdate.some(
        (row) => row.stateToken === updated.stateToken && row.content.includes("木椅旁"),
      ),
      archivedStatus: archived.status === "archived",
      archivedVisibleInList: afterArchive.some(
        (row) => row.stateToken === archived.stateToken && row.status === "archived",
      ),
      storedRowStatus: stored?.status ?? null,
    };
    const ok = Object.entries(checks).every(([key, value]) => {
      if (key === "listedBeforeCount") return value === 0;
      if (key === "storedRowStatus") return value === "archived";
      return value === true;
    });
    return Object.freeze({
      ok,
      surface: "host-memory-management-facade",
      operations: Object.freeze(["list", "create", "list", "update", "list", "archive", "list"]),
      checks: Object.freeze(checks),
      exportCoverage: "separate_profile_backup_export_route_not_exercised_by_this_probe",
      note: "This exercises the real player memory CRUD facade against a fresh SQLite store; it does not click the desktop UI.",
    });
  } finally {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Windows may keep the transient SQLite handle locked until the facade's async open settles.
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runMemoryControlsProbe();
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}
