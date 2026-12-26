import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { canonicalTestRoot, removeTestRoot } from "./canonical-test-root.mjs";
import {
  buildLoopLaunchCommand,
  CHECKPOINT_SCHEMA,
  digestDirectory,
  inspectCheckpoint,
  listCheckpoints,
  NOTES_TEMPORAL_COLUMNS,
  readDatabaseSummary,
  resolveCheckpointStore,
  restoreCheckpoint,
  saveCheckpoint,
  sha256File,
  validateCheckpointName,
} from "./live-checkpoint.mjs";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, "..", "..");
const CLI_PATH = join(REPO_ROOT, "tools", "live-checkpoint.mjs");
const LOOP_PATH = join(REPO_ROOT, "tools", "run-stardew-multiplayer-live-loop.mjs");

function makeTempDir(t, prefix) {
  const dir = canonicalTestRoot(prefix);
  t.after(() => removeTestRoot(dir));
  return dir;
}

function sortedEntries(dir) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function snapshotTree(root) {
  const entries = [];
  const walk = (dir, relDir) => {
    for (const entry of sortedEntries(dir)) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(absolute, relPath);
      } else if (entry.isFile()) {
        const stats = statSync(absolute);
        entries.push({ path: relPath, sha256: sha256File(absolute), size: stats.size, mtimeMs: stats.mtimeMs });
      }
    }
  };
  walk(root, "");
  return entries;
}

function createContextDb(dbPath, { includeTemporalColumns, forkVersions }) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL, description TEXT)",
    );
    const insertMigration = db.prepare(
      "INSERT INTO schema_migrations(version, applied_at, description) VALUES (?, 0, ?)",
    );
    for (const version of forkVersions) insertMigration.run(version, `migration ${version}`);
    const commonColumns =
      "id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL DEFAULT 'session', status TEXT NOT NULL DEFAULT 'active', " +
      "content TEXT NOT NULL, ongoing_kind TEXT, save_id TEXT, written_at_total_days INTEGER, " +
      "player_locked INTEGER NOT NULL DEFAULT 0, stance_state TEXT";
    const temporalColumns = includeTemporalColumns
      ? ", invalid_at_day INTEGER, invalidation_reason TEXT, invalidation_evidence TEXT, superseded_by_note_id INTEGER"
      : "";
    db.exec(`CREATE TABLE notes (${commonColumns}${temporalColumns})`);
    db.exec(
      "CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT NOT NULL, status TEXT DEFAULT 'active', category TEXT)",
    );
    db.prepare("INSERT INTO memories(content, status, category) VALUES (?, 'active', 'FACT')").run("memory one");
    db.prepare("INSERT INTO memories(content, status, category) VALUES (?, 'active', 'FACT')").run("memory two");
    if (includeTemporalColumns) {
      const insert = db.prepare(
        `INSERT INTO notes (type, status, content, ongoing_kind, written_at_total_days, player_locked, stance_state,
          invalid_at_day, invalidation_reason, superseded_by_note_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      insert.run("session", "active", "session note", null, null, 0, null, null, null, null);
      insert.run("ongoing", "active", "aftermath active", "aftermath", 1, 0, "unresolved", null, null, null);
      insert.run("ongoing", "dismissed", "aftermath faded", "aftermath", 1, 0, "faded", 2, "faded", 1);
      insert.run("ongoing", "active", "thought active", "personal_thought", 1, 0, null, null, null, null);
    } else {
      const insert = db.prepare(
        `INSERT INTO notes (type, status, content, ongoing_kind, written_at_total_days, player_locked, stance_state)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      insert.run("session", "active", "session note", null, null, 0, null);
      insert.run("ongoing", "active", "aftermath active", "aftermath", 1, 0, "unresolved");
      insert.run("ongoing", "active", "thought active", "personal_thought", 1, 0, null);
    }
  } finally {
    db.close();
  }
}

function createRunFixture(
  t,
  {
    includeTemporalColumns = true,
    forkVersions = [10010, 10011],
    withReport = true,
    withDb = true,
    reportContinuityId = "continuity_from_report",
    contextName = "continuity_round_trip",
    saveName = "GameBuddyFixturePaired_447088730",
  } = {},
) {
  const root = makeTempDir(t, "gb-live-checkpoint-case-");
  const runDir = join(root, "run");
  const runtimeRoot = join(runDir, "runtime-root");
  const contextDir = join(runtimeRoot, "contexts", contextName);
  const dbPath = join(contextDir, "data", "cortexkit", "magic-context", "context.db");
  if (withDb) createContextDb(dbPath, { includeTemporalColumns, forkVersions });
  mkdirSync(contextDir, { recursive: true });
  for (const sidecar of [
    ["shared-premises-by-save.json", { schema: 1, premises: ["porch"] }],
    ["save-visit-store.json", { schema: 1, visits: [{ day: 1 }] }],
    ["proactiveness-by-save.json", { schema: 1, bySave: { save_a: "normal" } }],
  ]) {
    writeFileSync(join(contextDir, sidecar[0]), `${JSON.stringify(sidecar[1], null, 2)}\n`, "utf8");
  }
  mkdirSync(join(runtimeRoot, "settings"), { recursive: true });
  writeFileSync(
    join(runtimeRoot, "settings", "model-profiles.json"),
    `${JSON.stringify({ schema: 1, profiles: [] }, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(
    join(runtimeRoot, "settings", "player-preference.json"),
    `${JSON.stringify({ schema: 1, locale: "zh-CN" }, null, 2)}\n`,
    "utf8",
  );
  mkdirSync(join(contextDir, "pi-agent"), { recursive: true });
  writeFileSync(join(contextDir, "pi-agent", "huge-session-cache.bin"), "must-not-be-copied", "utf8");
  mkdirSync(join(contextDir, "surface-sessions", "surface-1", "sessions"), { recursive: true });
  writeFileSync(join(contextDir, "surface-sessions", "surface-1", "sessions", "session.jsonl"), "{}\n", "utf8");

  const saveDir = join(root, "save-source");
  const saveFiles = [
    {
      segments: ["GameBuddyFixturePaired_447088730", "SaveGameInfo"],
      content: "save-info-bytes",
    },
    {
      segments: ["GameBuddyFixturePaired_447088730", "GameBuddyFixturePaired_447088730"],
      content: "savegame-bytes",
    },
    {
      segments: ["GameBuddyFixturePaired_447088730", "extra", "nested.txt"],
      content: "nested-bytes",
    },
  ];
  for (const file of saveFiles) {
    const absolute = join(saveDir, ...file.segments);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, file.content, "utf8");
  }

  if (withReport) {
    writeFileSync(
      join(runDir, "loop-entry-report.json"),
      `${JSON.stringify({ state: "passed", saveName }, null, 2)}\n`,
      "utf8",
    );
    mkdirSync(join(runDir, "trace"), { recursive: true });
    writeFileSync(
      join(runDir, "trace", "paired-report.json"),
      `${JSON.stringify(
        {
          state: "passed",
          saveName,
          expectedFarmhandId: "123456",
          ...(reportContinuityId === undefined ? {} : { continuityId: reportContinuityId }),
          daysRequested: 4,
          weather: "rain",
          days: [{ dayOf: 1, weather: ["rain"] }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }
  return { root, runDir, runtimeRoot, contextDir, dbPath, saveDir, saveFileCount: saveFiles.length };
}

function spawnCli(args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    windowsHide: true,
  });
}

test("save -> list -> inspect -> restore round-trip on a 10_011 checkpoint without mutating the source", (t) => {
  const fixture = createRunFixture(t);
  const store = join(fixture.root, "checkpoint-store");
  const target = join(fixture.root, "restored-day2");
  const sourceBefore = snapshotTree(fixture.runDir);

  const saved = saveCheckpoint({
    name: "day1-end",
    fromRun: fixture.runDir,
    saveDir: fixture.saveDir,
    store,
    notes: "Day 1 complete; resume at Day 2 morning",
  });
  const manifest = saved.manifest;
  assert.equal(manifest.schema, CHECKPOINT_SCHEMA);
  assert.equal(manifest.name, "day1-end");
  assert.ok(!Number.isNaN(Date.parse(manifest.createdAt)), "createdAt must be an ISO timestamp");
  assert.equal(manifest.notes, "Day 1 complete; resume at Day 2 morning");
  assert.equal(manifest.sourceRunDir, resolve(fixture.runDir));
  assert.equal(manifest.sourceRuntimeRoot, resolve(fixture.runtimeRoot));
  assert.equal(manifest.saveName, "GameBuddyFixturePaired_447088730");
  assert.equal(manifest.expectedFarmhandId, "123456");
  assert.equal(manifest.continuityId, "continuity_from_report");
  assert.equal(manifest.totalDays, 4);
  assert.equal(manifest.weather, "rain");
  assert.equal(manifest.db.relPath, expectDbRelPath(fixture));
  assert.equal(manifest.db.sha256, sha256File(fixture.dbPath));
  assert.equal(manifest.db.maxForkMigrationVersion, 10011);
  assert.deepEqual(manifest.db.counts, {
    memories: 2,
    notes: 4,
    activeAftermath: 1,
    activeThoughts: 1,
  });
  assert.equal(manifest.saveDir.relPath, "save");
  assert.equal(manifest.saveDir.fileCount, fixture.saveFileCount);
  assert.equal(manifest.saveDir.digestSha256, digestDirectory(fixture.saveDir).digestSha256);
  assert.equal(manifest.companionStateFiles.length, 5);
  for (const entry of manifest.companionStateFiles) {
    assert.match(entry.relPath, /^runtime-root\//u);
    assert.match(entry.sha256, /^[0-9a-f]{64}$/u);
  }
  assert.ok(
    !manifest.companionStateFiles.some(
      (entry) => entry.relPath.includes("pi-agent") || entry.relPath.includes("surface-sessions"),
    ),
    "session caches are never copied",
  );

  const listed = listCheckpoints({ store });
  assert.equal(listed.examined, 1);
  assert.equal(listed.storeExists, true);
  assert.deepEqual(
    listed.checkpoints.map((entry) => entry.name),
    ["day1-end"],
  );

  const inspected = inspectCheckpoint({ name: "day1-end", store });
  assert.deepEqual(inspected.manifest, manifest);
  assert.equal(inspected.notes.tableAvailable, true);
  assert.deepEqual(inspected.notes.missingColumns, []);
  assert.equal(inspected.notes.rowCount, 4);
  for (const row of inspected.notes.rows) {
    assert.deepEqual(Object.keys(row), [...NOTES_TEMPORAL_COLUMNS]);
  }
  assert.deepEqual(
    inspected.notes.rows.map((row) => [row.ongoing_kind, row.status, row.invalid_at_day, row.stance_state]),
    [
      [null, "active", null, null],
      ["aftermath", "active", null, "unresolved"],
      ["aftermath", "dismissed", 2, "faded"],
      ["personal_thought", "active", null, null],
    ],
  );

  const restored = restoreCheckpoint({ name: "day1-end", toDir: target, store });
  assert.equal(restored.toDir, resolve(target));
  assert.equal(restored.runtimeRoot, join(resolve(target), "runtime-root"));
  assert.equal(restored.saveDir, join(resolve(target), "save"));
  assert.equal(restored.verified.dbSha256, manifest.db.sha256);
  assert.equal(restored.verified.saveDigestSha256, manifest.saveDir.digestSha256);
  assert.equal(restored.warnings.length, 0);
  assert.equal(sha256File(join(target, manifest.db.relPath)), manifest.db.sha256);
  assert.equal(digestDirectory(join(target, "save")).digestSha256, manifest.saveDir.digestSha256);
  for (const entry of manifest.companionStateFiles) {
    assert.equal(sha256File(join(target, ...entry.relPath.split("/"))), entry.sha256);
  }
  assert.equal(
    existsSync(join(target, "runtime-root", "contexts", "continuity_round_trip", "pi-agent")),
    false,
    "pi-agent cache is not restored",
  );
  assert.match(restored.launchCommand, /^node tools\/run-stardew-multiplayer-live-loop\.mjs /u);
  assert.ok(restored.launchCommand.includes('--game-path "'));
  assert.ok(restored.launchCommand.includes("--save-name GameBuddyFixturePaired_447088730"));
  assert.ok(restored.launchCommand.includes(`--run-root "${resolve(target)}"`));
  assert.ok(restored.launchCommand.includes("--days 4"));
  assert.ok(restored.launchCommand.includes("--start-day 2"));
  assert.ok(restored.launchCommand.includes("--expected-farmhand-id 123456"));

  assert.deepEqual(snapshotTree(fixture.runDir), sourceBefore, "the source run dir is never mutated");
});

function expectDbRelPath(fixture) {
  return `runtime-root/contexts/${fixture.contextDir.split(/[\\/]/u).at(-1)}/data/cortexkit/magic-context/context.db`;
}

test("pre-10_011 schema checkpoint saves, inspects gracefully, and restores", (t) => {
  const fixture = createRunFixture(t, {
    includeTemporalColumns: false,
    forkVersions: [10010],
    withReport: false,
    contextName: "continuity_path_probe",
  });
  const store = join(fixture.root, "legacy-store");
  const target = join(fixture.root, "legacy-target");
  const sourceBefore = snapshotTree(fixture.runDir);

  const saved = saveCheckpoint({
    name: "legacy-day1",
    fromRun: fixture.runDir,
    saveDir: fixture.saveDir,
    store,
    saveName: "GameBuddyFixtureLegacy_1",
    totalDays: 3,
    weather: "sunny",
  });
  const manifest = saved.manifest;
  assert.equal(manifest.name, "legacy-day1");
  assert.equal(manifest.saveName, "GameBuddyFixtureLegacy_1");
  assert.equal(manifest.expectedFarmhandId, undefined);
  assert.equal(manifest.continuityId, "continuity_path_probe");
  assert.equal(manifest.totalDays, 3);
  assert.equal(manifest.weather, "sunny");
  assert.equal(manifest.db.maxForkMigrationVersion, 10010);
  assert.deepEqual(manifest.db.counts, {
    memories: 2,
    notes: 3,
    activeAftermath: 1,
    activeThoughts: 1,
  });

  const inspected = inspectCheckpoint({ name: "legacy-day1", store });
  assert.equal(inspected.notes.tableAvailable, true);
  assert.deepEqual(inspected.notes.missingColumns, ["invalid_at_day", "invalidation_reason", "superseded_by_note_id"]);
  assert.equal(inspected.notes.rowCount, 3);
  for (const row of inspected.notes.rows) {
    assert.equal(Object.hasOwn(row, "invalid_at_day"), true);
    assert.equal(row.invalid_at_day, null);
    assert.equal(row.invalidation_reason, null);
    assert.equal(row.superseded_by_note_id, null);
  }

  const restored = restoreCheckpoint({ name: "legacy-day1", toDir: target, store });
  assert.equal(sha256File(join(target, manifest.db.relPath)), manifest.db.sha256);
  assert.ok(restored.launchCommand.includes("--days 3"));
  assert.ok(restored.launchCommand.includes("--start-day 2"));
  assert.ok(restored.launchCommand.includes("--expected-farmhand-id <expected-farmhand-id>"));
  assert.deepEqual(snapshotTree(fixture.runDir), sourceBefore);
});

test("checkpoint name validation rejects traversal, uppercase, spaces, and empty names", () => {
  assert.equal(validateCheckpointName("day1-end_2"), "day1-end_2");
  for (const invalid of ["../escape", "..", "Uppercase", "has space", "a/b", "", "-leading", "x".repeat(65)]) {
    assert.throws(
      () => validateCheckpointName(invalid),
      (error) => error.code === "checkpoint_invalid_name",
      `expected checkpoint_invalid_name for ${JSON.stringify(invalid)}`,
    );
  }
  const store = join(tmpdir(), `gb-checkpoint-never-created-${Date.now()}`);
  assert.throws(
    () => saveCheckpoint({ name: "../escape", fromRun: "ignored", store }),
    (error) => error.code === "checkpoint_invalid_name",
  );
  assert.equal(existsSync(store), false, "invalid names never create a store directory");
});

test("duplicate save is refused without --overwrite and replaces cleanly with it", (t) => {
  const fixture = createRunFixture(t);
  const store = join(fixture.root, "overwrite-store");
  const first = saveCheckpoint({ name: "day1-end", fromRun: fixture.runDir, store, notes: "first" });
  writeFileSync(join(first.checkpointDir, "stale.txt"), "stale", "utf8");
  assert.throws(
    () => saveCheckpoint({ name: "day1-end", fromRun: fixture.runDir, store, notes: "second" }),
    (error) => error.code === "checkpoint_exists",
  );
  assert.equal(JSON.parse(readFileSync(join(first.checkpointDir, "checkpoint.json"), "utf8")).notes, "first");
  const replaced = saveCheckpoint({
    name: "day1-end",
    fromRun: fixture.runDir,
    store,
    notes: "second",
    overwrite: true,
  });
  assert.equal(replaced.manifest.notes, "second");
  assert.equal(existsSync(join(replaced.checkpointDir, "stale.txt")), false);
  assert.equal(listCheckpoints({ store }).examined, 1);
});

test("restore refuses in-place targets with checkpoint_restore_refused_in_place", (t) => {
  const fixture = createRunFixture(t);
  const store = join(fixture.root, "in-place-store");
  const saved = saveCheckpoint({ name: "day1-end", fromRun: fixture.runDir, store });
  for (const target of [store, saved.checkpointDir, fixture.runDir, fixture.runtimeRoot]) {
    assert.throws(
      () => restoreCheckpoint({ name: "day1-end", toDir: target, store }),
      (error) => error.code === "checkpoint_restore_refused_in_place",
      `expected refusal for ${target}`,
    );
  }
});

test("restore detects tampered context.db SHA-256 and fails closed by name", (t) => {
  const fixture = createRunFixture(t);
  const store = join(fixture.root, "tamper-store");
  const saved = saveCheckpoint({ name: "day1-end", fromRun: fixture.runDir, store });
  const storedDb = join(saved.checkpointDir, ...saved.manifest.db.relPath.split("/"));
  writeFileSync(storedDb, Buffer.from("tampered-context-db", "utf8"));
  const target = join(fixture.root, "tamper-target");
  assert.throws(
    () => restoreCheckpoint({ name: "day1-end", toDir: target, store }),
    (error) => error.code === "checkpoint_db_sha256_mismatch" && /context\.db/u.test(String(error.detail?.relPath)),
  );
  assert.equal(existsSync(target), false, "restore verifies integrity before writing the target");

  const second = saveCheckpoint({
    name: "day1-save-tamper",
    fromRun: fixture.runDir,
    saveDir: fixture.saveDir,
    store,
  });
  const saveFile = join(second.checkpointDir, "save", "GameBuddyFixturePaired_447088730", "SaveGameInfo");
  writeFileSync(saveFile, "changed-save", "utf8");
  const target2 = join(fixture.root, "tamper-target-2");
  assert.throws(
    () => restoreCheckpoint({ name: "day1-save-tamper", toDir: target2, store }),
    (error) => error.code === "checkpoint_save_digest_mismatch",
  );
  assert.equal(existsSync(target2), false);
});

test("save without a context.db or save dir marks both absent instead of inventing counts", (t) => {
  const fixture = createRunFixture(t, { withDb: false });
  const store = join(fixture.root, "absent-store");
  const target = join(fixture.root, "absent-target");
  const saved = saveCheckpoint({ name: "sidecars-only", fromRun: fixture.runDir, store });
  assert.equal(saved.manifest.db, null);
  assert.equal(saved.manifest.saveDir, null);
  assert.equal(saved.manifest.continuityId, "continuity_from_report");
  assert.ok(saved.manifest.companionStateFiles.length >= 3);
  const inspected = inspectCheckpoint({ name: "sidecars-only", store });
  assert.equal(inspected.notes, null);
  const restored = restoreCheckpoint({ name: "sidecars-only", toDir: target, store });
  assert.equal(restored.saveDir, null);
  assert.equal(restored.verified.dbSha256, null);
  assert.equal(existsSync(join(target, "runtime-root", "settings", "player-preference.json")), true);
  assert.equal(existsSync(join(target, "save")), false);
});

test("checkpoint store resolution honors flag, env override, LOCALAPPDATA, and home fallback", () => {
  const explicit = join(tmpdir(), "gb-explicit-store");
  assert.equal(resolveCheckpointStore(explicit, {}), resolve(explicit));
  assert.equal(resolveCheckpointStore(undefined, { GAMEBUDDY_LIVE_CHECKPOINT_STORE: explicit }), resolve(explicit));
  const localAppData = join(tmpdir(), "gb-localappdata");
  assert.equal(
    resolveCheckpointStore(undefined, { LOCALAPPDATA: localAppData }),
    join(localAppData, "GameBuddy", "live-checkpoints"),
  );
  assert.match(resolveCheckpointStore(undefined, {}), /GameBuddy[\\/]live-checkpoints$/u);
});

test("CLI save/list/inspect/restore works via spawnSync and empty stores exit 0", (t) => {
  const fixture = createRunFixture(t);
  const store = join(fixture.root, "cli-store");
  const target = join(fixture.root, "cli-target");
  const missingStore = join(fixture.root, "missing-store");

  const emptyJson = spawnCli(["list", "--store", missingStore, "--json"]);
  assert.equal(emptyJson.status, 0, emptyJson.stderr);
  const emptyParsed = JSON.parse(emptyJson.stdout);
  assert.equal(emptyParsed.examined, 0);
  assert.deepEqual(emptyParsed.checkpoints, []);
  assert.equal(emptyParsed.storeExists, false);
  assert.equal(existsSync(missingStore), false);

  const emptyHuman = spawnCli(["list", "--store", missingStore]);
  assert.equal(emptyHuman.status, 0, emptyHuman.stderr);
  assert.match(emptyHuman.stdout, /examined 0/u);
  assert.match(emptyHuman.stdout, /empty store/u);

  const saveResult = spawnCli([
    "save",
    "--name",
    "cli-day1",
    "--from-run",
    fixture.runDir,
    "--save-dir",
    fixture.saveDir,
    "--store",
    store,
    "--notes",
    "from cli",
    "--json",
  ]);
  assert.equal(saveResult.status, 0, saveResult.stderr);
  const savedParsed = JSON.parse(saveResult.stdout);
  assert.equal(savedParsed.action, "save");
  assert.equal(savedParsed.manifest.name, "cli-day1");
  assert.equal(savedParsed.manifest.notes, "from cli");

  const duplicate = spawnCli(["save", "--name", "cli-day1", "--from-run", fixture.runDir, "--store", store, "--json"]);
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /checkpoint_exists/u);

  const overwrite = spawnCli([
    "save",
    "--name",
    "cli-day1",
    "--from-run",
    fixture.runDir,
    "--store",
    store,
    "--notes",
    "overwritten from cli",
    "--overwrite",
    "--json",
  ]);
  assert.equal(overwrite.status, 0, overwrite.stderr);
  assert.equal(JSON.parse(overwrite.stdout).manifest.notes, "overwritten from cli");

  const listResult = spawnCli(["list", "--store", store, "--json"]);
  assert.equal(listResult.status, 0, listResult.stderr);
  const listParsed = JSON.parse(listResult.stdout);
  assert.equal(listParsed.examined, 1);
  assert.equal(listParsed.checkpoints[0].name, "cli-day1");

  const inspectResult = spawnCli(["inspect", "--name", "cli-day1", "--store", store, "--json"]);
  assert.equal(inspectResult.status, 0, inspectResult.stderr);
  const inspectParsed = JSON.parse(inspectResult.stdout);
  assert.equal(inspectParsed.action, "inspect");
  assert.equal(inspectParsed.notes.rowCount, 4);

  const restoreResult = spawnCli(["restore", "--name", "cli-day1", "--to-dir", target, "--store", store, "--json"]);
  assert.equal(restoreResult.status, 0, restoreResult.stderr);
  const restoreParsed = JSON.parse(restoreResult.stdout);
  assert.equal(restoreParsed.action, "restore");
  assert.deepEqual(restoreParsed.warnings, []);
  assert.match(restoreParsed.launchCommand, /^node tools\/run-stardew-multiplayer-live-loop\.mjs /u);
  assert.equal(existsSync(join(target, "runtime-root")), true);

  const storedDb = join(store, "cli-day1", ...restoreParsed.manifest.db.relPath.split("/"));
  writeFileSync(storedDb, Buffer.from("tampered-via-cli", "utf8"));
  const tampered = spawnCli([
    "restore",
    "--name",
    "cli-day1",
    "--to-dir",
    join(fixture.root, "cli-tampered-target"),
    "--store",
    store,
    "--json",
  ]);
  assert.notEqual(tampered.status, 0);
  assert.match(tampered.stderr, /checkpoint_db_sha256_mismatch/u);
});

test("printed loop launch command uses exact flags accepted by run-stardew-multiplayer-live-loop.mjs", () => {
  const command = buildLoopLaunchCommand({
    manifest: {
      saveName: "GameBuddyFixturePaired_447088730",
      expectedFarmhandId: "123456",
      totalDays: 4,
    },
    toDir: join(tmpdir(), "gb-loop-restore-target"),
  });
  const loopSource = readFileSync(LOOP_PATH, "utf8");
  const flags = [...command.matchAll(/ --([a-z0-9-]+)/gu)].map((match) => `--${match[1]}`);
  assert.deepEqual(flags, [
    "--game-path",
    "--save-name",
    "--run-root",
    "--days",
    "--start-day",
    "--expected-farmhand-id",
  ]);
  for (const flag of flags) {
    assert.ok(
      loopSource.includes(`"${flag}"`),
      `${flag} must be a declared flag in run-stardew-multiplayer-live-loop.mjs`,
    );
  }
  assert.match(command, /^node tools\/run-stardew-multiplayer-live-loop\.mjs /u);
  assert.ok(command.includes(`--run-root "${join(tmpdir(), "gb-loop-restore-target")}"`));
});

test("readDatabaseSummary reports honest nulls when tables are absent", (t) => {
  const root = makeTempDir(t, "gb-checkpoint-empty-db-");
  const dbPath = join(root, "context.db");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE unrelated (id INTEGER)");
  db.close();
  const summary = readDatabaseSummary(dbPath);
  assert.equal(summary.maxForkMigrationVersion, null);
  assert.deepEqual(summary.counts, {
    memories: null,
    notes: null,
    activeAftermath: null,
    activeThoughts: null,
  });
});

test("restore warns with rekey hint only when the checkpoint still holds legacy dir:/git: project_path keys", (t) => {
  const root = makeTempDir(t, "gb-checkpoint-legacy-warn-");
  const runtimeRoot = join(root, "source", "runtime-root");
  const store = join(root, "store");
  const target = join(root, "restored");
  const dbPath = join(runtimeRoot, "contexts", "ctx_legacy", "data", "cortexkit", "magic-context", "context.db");
  mkdirSync(join(dbPath, ".."), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE memories (id INTEGER PRIMARY KEY, project_path TEXT, content TEXT);
    CREATE TABLE notes (id INTEGER PRIMARY KEY, project_path TEXT, status TEXT, ongoing_kind TEXT, invalid_at_day INTEGER, stance_state TEXT, content TEXT);
  `);
  db.prepare("INSERT INTO memories VALUES (1, 'gamebuddy:git:018708db:continuity:c_1', 'mem')").run();
  db.close();
  saveCheckpoint({ name: "legacy-day1", fromRun: join(root, "source"), store });
  const restored = restoreCheckpoint({ name: "legacy-day1", toDir: target, store });
  assert.equal(restored.warnings.length, 1);
  assert.match(restored.warnings[0], /rekey-gamebuddy-project-path\.mjs/u);
});
