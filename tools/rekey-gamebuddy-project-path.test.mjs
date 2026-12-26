import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { canonicalTestRoot, removeTestRoot } from "./lib/canonical-test-root.mjs";
import {
  discoverLegacyProjectPaths,
  rekeyCheckpointProjectPaths,
  rekeyLegacyProjectPathsInFile,
} from "./rekey-gamebuddy-project-path.mjs";

function seedLegacyDb(dbPath, projectPath = "gamebuddy:git:018708db:continuity:c_1") {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE memories (id INTEGER PRIMARY KEY, project_path TEXT, content TEXT);
    CREATE TABLE notes (id INTEGER PRIMARY KEY, project_path TEXT, content TEXT);
    CREATE TABLE dream_state (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE session_meta (session_id TEXT PRIMARY KEY, cached_m0_project_identity TEXT);
  `);
  db.prepare("INSERT INTO memories VALUES (1, ?, 'kept')").run(projectPath);
  db.prepare("INSERT INTO notes VALUES (1, ?, 'note')").run(projectPath);
  db.prepare("INSERT INTO dream_state VALUES (?, '8')").run(`lease:memory:${projectPath}:generation`);
  db.prepare("INSERT INTO session_meta VALUES ('s1', ?)").run(projectPath);
  db.close();
}

test("dry-run discovers legacy git/dir paths without mutating the database", () => {
  const root = canonicalTestRoot("rekey-dryrun-");
  try {
    const dbPath = join(root, "context.db");
    seedLegacyDb(dbPath);
    const beforeHash = createHash("sha256").update(readFileSync(dbPath)).digest("hex");
    const report = rekeyLegacyProjectPathsInFile({ dbPath, apply: false });
    assert.equal(report.mappings.length, 1);
    assert.equal(report.mappings[0].newPath, "gamebuddy:continuity:c_1");
    assert.equal(report.backupPath, null);
    assert.equal(createHash("sha256").update(readFileSync(dbPath)).digest("hex"), beforeHash);
  } finally {
    removeTestRoot(root);
  }
});

test("checkpoint rekey backs up outside the checkpoint, rewrites every text table, and refreshes sha256", () => {
  const root = canonicalTestRoot("rekey-ckpt-");
  try {
    const ckptDir = join(root, "ckpt");
    const dbRelPath = "runtime-root/contexts/abc/data/cortexkit/magic-context/context.db";
    const dbPath = join(ckptDir, dbRelPath);
    mkdirSync(join(dbPath, ".."), { recursive: true });
    seedLegacyDb(dbPath, "gamebuddy:dir:deadbeef1234:continuity:pair_42");
    const oldHash = createHash("sha256").update(readFileSync(dbPath)).digest("hex");
    writeFileSync(
      join(ckptDir, "checkpoint.json"),
      JSON.stringify({ schema: "gamebuddy-live-checkpoint/v1", db: { relPath: dbRelPath, sha256: oldHash } }),
      "utf8",
    );

    const report = rekeyCheckpointProjectPaths({ checkpointDir: ckptDir, apply: true });
    assert.equal(report.manifestUpdated, true);
    assert.notEqual(report.sha256, oldHash);
    assert.equal(
      relative(ckptDir, report.backupPath).startsWith(".."),
      true,
      "backup must sit outside the checkpoint directory",
    );

    const manifest = JSON.parse(readFileSync(join(ckptDir, "checkpoint.json"), "utf8"));
    assert.equal(manifest.db.sha256, report.sha256);

    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.deepEqual(discoverLegacyProjectPaths(db), []);
      assert.equal(
        db.prepare("SELECT project_path FROM memories WHERE id = 1").get().project_path,
        "gamebuddy:continuity:pair_42",
      );
      assert.equal(
        db.prepare("SELECT cached_m0_project_identity FROM session_meta").get().cached_m0_project_identity,
        "gamebuddy:continuity:pair_42",
      );
      assert.equal(
        db.prepare("SELECT key FROM dream_state").get().key,
        "lease:memory:gamebuddy:continuity:pair_42:generation",
      );
    } finally {
      db.close();
    }
  } finally {
    removeTestRoot(root);
  }
});

test("WAL-mode rekey preserves uncheckpointed WAL rows in both backup and checkpointed output", () => {
  const root = canonicalTestRoot("rekey-wal-");
  try {
    const dbPath = join(root, "context.db");
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
    db.exec("CREATE TABLE memories (id INTEGER PRIMARY KEY, project_path TEXT, content TEXT);");
    db.exec("CREATE VIRTUAL TABLE memories_fts USING fts5(content, content='memories', content_rowid='id');");
    db.prepare("INSERT INTO memories VALUES (1, 'gamebuddy:git:aaa:continuity:wal_c', 'base')").run();
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    db.prepare("INSERT INTO memories VALUES (2, 'gamebuddy:git:aaa:continuity:wal_c', 'only-in-wal')").run();
    db.exec("PRAGMA wal_checkpoint(PASSIVE);");
    // Ensure a fresh uncheckpointed frame exists before closing (node:sqlite auto-checkpoints on clean close only when no reader holds it).
    const holder = new DatabaseSync(dbPath, { readOnly: true });
    holder.exec("BEGIN; SELECT COUNT(*) FROM memories;");
    db.prepare("INSERT INTO memories VALUES (3, 'gamebuddy:git:aaa:continuity:wal_c', 'pinned-in-wal')").run();
    db.close();
    holder.exec("COMMIT;");
    holder.close();

    const report = rekeyLegacyProjectPathsInFile({ dbPath, apply: true, backupPath: join(root, "bak.db") });
    assert.equal(report.updated[0].totalRows >= 3, true);
    assert.equal(existsSync(join(root, "bak.db")), true);

    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(`${dbPath}${suffix}`)) rmSync(`${dbPath}${suffix}`, { force: true });
    }
    const reopened = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = reopened.prepare("SELECT id, project_path, content FROM memories ORDER BY id").all();
      assert.equal(rows.length, 3, "every WAL row must be checkpointed into the single-file database");
      assert.equal(
        rows.every((r) => r.project_path === "gamebuddy:continuity:wal_c"),
        true,
      );
    } finally {
      reopened.close();
    }
  } finally {
    removeTestRoot(root);
  }
});

test("refuses to collapse two distinct legacy prefixes targeting the same continuityId", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE memories (id INTEGER PRIMARY KEY, project_path TEXT);");
    db.prepare("INSERT INTO memories VALUES (1, 'gamebuddy:git:aaa:continuity:same')").run();
    db.prepare("INSERT INTO memories VALUES (2, 'gamebuddy:dir:bbb:continuity:same')").run();
    assert.throws(() => discoverLegacyProjectPaths(db), /legacy_project_path_collision/);
  } finally {
    db.close();
  }
});
