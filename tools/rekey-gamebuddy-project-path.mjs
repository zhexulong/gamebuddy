#!/usr/bin/env node
/**
 * One-shot offline rekey tool migrating legacy path-derived GameBuddy Magic Context
 * project_path keys (`gamebuddy:(git|dir):<hash>:continuity:<id>`) to the stable
 * path-independent key (`gamebuddy:continuity:<id>`).
 *
 * Reuses `rekeyProjectPathInDatabase` from `tools/eval/companion-long-context-recall-lib.mjs`
 * so every non-virtual text column (including `project_path`, `session_meta`, `dream_state`)
 * is rewritten atomically in one transaction.
 *
 * Usage:
 *   node tools/rekey-gamebuddy-project-path.mjs --db <context.db> [--apply] [--backup <file>]
 *   node tools/rekey-gamebuddy-project-path.mjs --checkpoint <checkpoint-dir> [--apply] [--backup <file>]
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { rekeyProjectPathInDatabase } from "./eval/companion-long-context-recall-lib.mjs";

const LEGACY_PROJECT_PATH_RE = /^gamebuddy:(?:git|dir):[^:\s]+:continuity:([^:\s]+)$/;

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

const FTS_SHADOW_SUFFIXES = Object.freeze(["_data", "_idx", "_docsize", "_config", "_content"]);

function listVirtualTableNames(db) {
  return db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .filter((row) => typeof row.sql === "string" && /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql))
    .map((row) => String(row.name));
}

function listNonVirtualTables(db) {
  const virtualNames = listVirtualTableNames(db);
  const shadowTables = new Set();
  for (const name of virtualNames) {
    for (const suffix of FTS_SHADOW_SUFFIXES) shadowTables.add(`${name}${suffix}`);
  }
  return db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .filter(
      (row) =>
        typeof row.sql === "string" &&
        !/^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql) &&
        !shadowTables.has(String(row.name)),
    )
    .map((row) => String(row.name));
}

export function discoverLegacyProjectPaths(db) {
  const discovered = new Set();
  for (const table of listNonVirtualTables(db)) {
    const quotedTable = `"${table.replaceAll('"', '""')}"`;
    const columns = db.prepare(`PRAGMA table_info(${quotedTable})`).all();
    if (!columns.some((col) => col.name === "project_path")) continue;
    const rows = db
      .prepare(`SELECT DISTINCT project_path FROM ${quotedTable} WHERE typeof(project_path) = 'text'`)
      .all();
    for (const row of rows) {
      const value = String(row.project_path ?? "");
      if (LEGACY_PROJECT_PATH_RE.test(value)) discovered.add(value);
    }
  }
  const mappings = [];
  const targets = new Map();
  for (const oldPath of [...discovered].sort()) {
    const match = LEGACY_PROJECT_PATH_RE.exec(oldPath);
    const continuityId = match[1];
    const newPath = `gamebuddy:continuity:${continuityId}`;
    const existing = targets.get(newPath);
    if (existing !== undefined && existing !== oldPath) {
      throw new Error(`legacy_project_path_collision:${existing},${oldPath}->${newPath}`);
    }
    targets.set(newPath, oldPath);
    mappings.push(Object.freeze({ oldPath, newPath, continuityId }));
  }
  return Object.freeze(mappings);
}

function snapshotRowCounts(db) {
  const counts = {};
  for (const table of listNonVirtualTables(db)) {
    const quotedTable = `"${table.replaceAll('"', '""')}"`;
    counts[table] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quotedTable}`).get().n);
  }
  return counts;
}

function copyDatabaseWithSidecars(sourceDb, targetDb) {
  copyFileSync(sourceDb, targetDb);
  for (const suffix of ["-wal", "-shm"]) {
    const srcSidecar = `${sourceDb}${suffix}`;
    if (existsSync(srcSidecar)) copyFileSync(srcSidecar, `${targetDb}${suffix}`);
  }
}

export function rekeyLegacyProjectPathsInFile({ dbPath, apply = false, backupPath = null }) {
  const resolvedDb = resolve(dbPath);
  if (!existsSync(resolvedDb)) throw new Error(`db_not_found:${resolvedDb}`);
  const db = new DatabaseSync(resolvedDb, { readOnly: !apply });
  try {
    const mappings = discoverLegacyProjectPaths(db);
    if (mappings.length === 0) {
      return Object.freeze({
        dbPath: resolvedDb,
        apply,
        mappings: Object.freeze([]),
        updated: Object.freeze([]),
        backupPath: null,
      });
    }
    if (!apply) {
      return Object.freeze({
        dbPath: resolvedDb,
        apply: false,
        mappings,
        updated: Object.freeze([]),
        backupPath: null,
      });
    }
    const beforeCounts = snapshotRowCounts(db);
    const chosenBackup =
      backupPath !== null && backupPath.length > 0
        ? resolve(backupPath)
        : join(dirname(resolvedDb), `${basename(resolvedDb)}.pre-rekey.bak`);
    if (!existsSync(chosenBackup)) copyDatabaseWithSidecars(resolvedDb, chosenBackup);
    const updated = [];
    for (const mapping of mappings) {
      const result = rekeyProjectPathInDatabase(db, mapping.oldPath, mapping.newPath);
      if (result.remainingOccurrences !== 0) {
        throw new Error(`rekey_incomplete:${mapping.oldPath}:remaining=${result.remainingOccurrences}`);
      }
      updated.push(Object.freeze({ ...mapping, ...result }));
    }
    const afterCounts = snapshotRowCounts(db);
    for (const [table, count] of Object.entries(beforeCounts)) {
      if (afterCounts[table] !== count) {
        throw new Error(`rekey_row_count_changed:${table}:${count}->${afterCounts[table]}`);
      }
    }
    const journalMode = String(db.prepare("PRAGMA journal_mode").get()?.journal_mode ?? "").toLowerCase();
    if (journalMode === "wal") {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    }
    return Object.freeze({
      dbPath: resolvedDb,
      apply: true,
      mappings,
      updated: Object.freeze(updated),
      backupPath: chosenBackup,
    });
  } finally {
    db.close();
  }
}

export function rekeyCheckpointProjectPaths({ checkpointDir, apply = false, backupPath = null }) {
  const resolvedDir = resolve(checkpointDir);
  const manifestPath = join(resolvedDir, "checkpoint.json");
  if (!existsSync(manifestPath)) throw new Error(`checkpoint_manifest_missing:${manifestPath}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!manifest?.db?.relPath) throw new Error(`checkpoint_db_relpath_missing:${manifestPath}`);
  const dbPath = join(resolvedDir, manifest.db.relPath);
  const chosenBackup =
    apply && backupPath === null
      ? join(dirname(resolvedDir), `${basename(resolvedDir)}.context.db.pre-rekey.bak`)
      : backupPath;
  const result = rekeyLegacyProjectPathsInFile({ dbPath, apply, backupPath: chosenBackup });
  if (!apply || result.mappings.length === 0) {
    return Object.freeze({ ...result, checkpointDir: resolvedDir, manifestUpdated: false, sha256: null });
  }
  const nextSha = sha256File(dbPath);
  const nextManifest = {
    ...manifest,
    db: { ...manifest.db, sha256: nextSha },
  };
  writeFileSync(manifestPath, `${JSON.stringify(nextManifest, null, 2)}\n`, "utf8");
  return Object.freeze({ ...result, checkpointDir: resolvedDir, manifestUpdated: true, sha256: nextSha });
}

function parseArg(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= argv.length) return null;
  return argv[idx + 1];
}

function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const checkpointDir = parseArg(argv, "--checkpoint");
  const dbPath = parseArg(argv, "--db");
  const backupPath = parseArg(argv, "--backup");
  if ((checkpointDir === null) === (dbPath === null)) {
    throw new Error("Usage: --db <context.db> | --checkpoint <dir> [--apply] [--backup <file>]");
  }
  const report =
    checkpointDir !== null
      ? rekeyCheckpointProjectPaths({ checkpointDir, apply, backupPath })
      : rekeyLegacyProjectPathsInFile({ dbPath, apply, backupPath });
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
