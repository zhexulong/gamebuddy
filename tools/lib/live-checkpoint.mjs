import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const CHECKPOINT_SCHEMA = "gamebuddy-live-checkpoint/v1";
export const CHECKPOINT_MANIFEST_FILE = "checkpoint.json";
export const CHECKPOINT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
export const FORK_MIGRATION_VERSION_FLOOR = 10_000;

function hasLegacyProjectPathKey(dbPath) {
  if (!existsSync(dbPath)) return false;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .filter((row) => typeof row.sql === "string" && !/^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql));
    for (const row of rows) {
      const quoted = `"${String(row.name).replaceAll('"', '""')}"`;
      const cols = db.prepare(`PRAGMA table_info(${quoted})`).all();
      if (!cols.some((col) => col.name === "project_path")) continue;
      const hit = db
        .prepare(
          `SELECT 1 FROM ${quoted} WHERE typeof(project_path) = 'text' AND (project_path LIKE 'gamebuddy:git:%' OR project_path LIKE 'gamebuddy:dir:%') LIMIT 1`,
        )
        .get();
      if (hit !== undefined) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors on read-only check
    }
  }
}

export const COMPANION_SIDECAR_FILES = Object.freeze([
  "shared-premises-by-save.json",
  "save-visit-store.json",
  "save-visits-by-save.json",
  "proactiveness-by-save.json",
]);

export const NOTES_TEMPORAL_COLUMNS = Object.freeze([
  "id",
  "ongoing_kind",
  "status",
  "player_locked",
  "written_at_total_days",
  "invalid_at_day",
  "invalidation_reason",
  "superseded_by_note_id",
  "stance_state",
]);

const SIDECAR_SET = new Set(COMPANION_SIDECAR_FILES);
const SKIPPED_RUNTIME_CACHE_DIRS = new Set(["pi-agent", "sessions", "surface-sessions"]);
const SKIPPED_MANIFEST_DIRS = new Set(["pi-agent", "sessions"]);
const REPORT_FILENAMES = new Set([
  "loop-entry-report.json",
  "paired-report.json",
  "loop-report.json",
  "driver-result.json",
]);
const DEFAULT_GAME_PATH = "D:/Steam/steamapps/common/Stardew Valley";

export function refusal(code, detail, cause) {
  const message = detail === undefined ? code : `${code}: ${JSON.stringify(detail)}`;
  const error = new Error(message, cause === undefined ? undefined : { cause });
  error.code = code;
  if (detail !== undefined) error.detail = detail;
  return error;
}

/** Resolve the checkpoint store from an explicit flag, env override, or LOCALAPPDATA default. */
export function resolveCheckpointStore(override, env = process.env) {
  const raw = override ?? (env.GAMEBUDDY_LIVE_CHECKPOINT_STORE?.trim() || undefined);
  if (typeof raw === "string" && raw.trim().length > 0) return resolve(raw);
  const localAppData = env.LOCALAPPDATA?.trim();
  const base = localAppData && localAppData.length > 0 ? localAppData : homedir();
  return join(base, "GameBuddy", "live-checkpoints");
}

export function validateCheckpointName(name) {
  if (typeof name !== "string" || !CHECKPOINT_NAME_PATTERN.test(name)) {
    throw refusal("checkpoint_invalid_name", { name: String(name) });
  }
  return name;
}

function normalizePathKey(value) {
  const resolved = resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function samePath(a, b) {
  return normalizePathKey(a) === normalizePathKey(b);
}

function pathWithin(root, target) {
  const relativePath = relative(normalizePathKey(root), normalizePathKey(target));
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function sortedDirectoryEntries(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    throw refusal("checkpoint_directory_unreadable", { path: dir, reason: error?.message ?? String(error) }, error);
  }
  return [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function sha256File(filePath) {
  const hash = createHash("sha256");
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead;
    while ((bytesRead = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function walkRegularFiles(root, relativeDir = "", options = {}) {
  const files = [];
  const skipTransient = options.skipTransient === true;
  for (const entry of sortedDirectoryEntries(join(root, ...relativeDir.split("/").filter(Boolean)))) {
    const relPath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    const absolute = join(root, ...relPath.split("/"));
    if (entry.isDirectory()) {
      files.push(...walkRegularFiles(root, relPath, options));
      continue;
    }
    if (!entry.isFile()) {
      if (entry.isSymbolicLink()) continue;
      throw refusal("checkpoint_unsupported_entry", { path: absolute });
    }
    if (skipTransient && (entry.name.endsWith(".lock") || /\.tmp$/iu.test(entry.name))) continue;
    files.push({ relPath, absolute });
  }
  return files;
}

export function digestDirectory(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw refusal("checkpoint_directory_missing", { path: dir });
  }
  const files = walkRegularFiles(dir).sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.relPath);
    hash.update("\0");
    hash.update(sha256File(file.absolute));
    hash.update("\n");
  }
  return Object.freeze({ fileCount: files.length, digestSha256: hash.digest("hex") });
}

function copyTreeContents(sourceDir, targetDir, options = {}) {
  mkdirSync(targetDir, { recursive: true });
  for (const file of walkRegularFiles(sourceDir, "", options)) {
    const destination = join(targetDir, ...file.relPath.split("/"));
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(file.absolute, destination);
  }
}

function removeDirectoryWithRetry(dir) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = error && typeof error === "object" ? error.code : undefined;
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY" && code !== "EACCES") throw error;
      if (typeof globalThis.Bun?.gc === "function") globalThis.Bun.gc(true);
      sleepSyncMs(100);
    }
  }
}

function withDatabaseCopy(dbPath, callback) {
  if (!existsSync(dbPath)) throw refusal("checkpoint_db_missing", { path: dbPath });
  const tempDir = mkdtempSync(join(tmpdir(), "gamebuddy-live-checkpoint-db-"));
  const copyPath = join(tempDir, basename(dbPath));
  try {
    copyFileSync(dbPath, copyPath);
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(`${dbPath}${suffix}`)) copyFileSync(`${dbPath}${suffix}`, `${copyPath}${suffix}`);
    }
    const db = new DatabaseSync(copyPath);
    try {
      return callback(db);
    } finally {
      db.close();
    }
  } finally {
    removeDirectoryWithRetry(tempDir);
  }
}

function tableExists(db, table) {
  const row = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  return row !== undefined && row !== null;
}

function tableColumns(db, table) {
  if (!tableExists(db, table)) return [];
  try {
    return db
      .prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`)
      .all()
      .map((row) => String(row.name));
  } catch {
    return [];
  }
}

function countRows(db, table) {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
  return Number(row.count);
}

export function readDatabaseSummary(dbPath) {
  return withDatabaseCopy(dbPath, (db) => {
    const notesColumns = tableColumns(db, "notes");
    const hasNotes = tableExists(db, "notes");
    const hasMemories = tableExists(db, "memories");
    const hasMigrationTable = tableExists(db, "schema_migrations");
    let maxForkMigrationVersion = null;
    if (hasMigrationTable) {
      const row = db
        .prepare("SELECT MAX(version) AS version FROM schema_migrations WHERE version >= ?")
        .get(FORK_MIGRATION_VERSION_FLOOR);
      if (row !== undefined && row !== null && row.version !== null && row.version !== undefined) {
        maxForkMigrationVersion = Number(row.version);
      }
    }
    const noteColumnSet = new Set(notesColumns);
    const countActive = (kind) =>
      hasNotes && noteColumnSet.has("ongoing_kind") && noteColumnSet.has("status")
        ? Number(
            db.prepare("SELECT COUNT(*) AS count FROM notes WHERE ongoing_kind = ? AND status = 'active'").get(kind)
              .count,
          )
        : null;
    return Object.freeze({
      maxForkMigrationVersion,
      counts: Object.freeze({
        memories: hasMemories ? countRows(db, "memories") : null,
        notes: hasNotes ? countRows(db, "notes") : null,
        activeAftermath: countActive("aftermath"),
        activeThoughts: countActive("personal_thought"),
      }),
    });
  });
}

export function readNotesTemporalSummary(dbPath) {
  return withDatabaseCopy(dbPath, (db) => {
    if (!tableExists(db, "notes")) {
      return Object.freeze({
        tableAvailable: false,
        columns: Object.freeze([...NOTES_TEMPORAL_COLUMNS]),
        missingColumns: Object.freeze([...NOTES_TEMPORAL_COLUMNS]),
        rowCount: null,
        rows: Object.freeze([]),
      });
    }
    const available = new Set(tableColumns(db, "notes"));
    const missingColumns = NOTES_TEMPORAL_COLUMNS.filter((column) => !available.has(column));
    const selections = NOTES_TEMPORAL_COLUMNS.map((column) =>
      available.has(column) ? `"${column}" AS "${column}"` : `NULL AS "${column}"`,
    ).join(", ");
    const orderClause = available.has("id") ? ' ORDER BY "id"' : "";
    const rows = db
      .prepare(`SELECT ${selections} FROM notes${orderClause}`)
      .all()
      .map((row) =>
        Object.freeze(Object.fromEntries(NOTES_TEMPORAL_COLUMNS.map((column) => [column, row[column] ?? null]))),
      );
    return Object.freeze({
      tableAvailable: true,
      columns: Object.freeze([...NOTES_TEMPORAL_COLUMNS]),
      missingColumns: Object.freeze(missingColumns),
      rowCount: rows.length,
      rows: Object.freeze(rows),
    });
  });
}

function readJsonFile(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8").replace(/^\uFEFF/u, ""));
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function collectReportFiles(runDir) {
  const files = [];
  const seen = new Set();
  const add = (candidate, label) => {
    if (!existsSync(candidate) || seen.has(candidate)) return;
    try {
      if (!statSync(candidate).isFile()) return;
    } catch {
      return;
    }
    seen.add(candidate);
    files.push({ path: candidate, label });
  };
  for (const relativePath of [
    "loop-entry-report.json",
    join("trace", "paired-report.json"),
    join("trace", "loop-report.json"),
    "paired-report.json",
    join("paired-trace", "paired-report.json"),
  ]) {
    add(join(runDir, relativePath), relativePath);
  }
  const walk = (dir, depth) => {
    if (depth < 0) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (entry.isDirectory()) {
        if (depth > 0 && entry.name !== "runtime-root" && entry.name !== "probe" && entry.name !== "session") {
          walk(join(dir, entry.name), depth - 1);
        }
      } else if (entry.isFile() && REPORT_FILENAMES.has(entry.name)) {
        add(join(dir, entry.name), entry.name);
      }
    }
  };
  walk(runDir, 2);
  return files;
}

function deepValuesByKeys(value, keys, output, budget) {
  if (budget.visited > 25_000 || output.length > 200) return;
  if (value === null || typeof value !== "object") return;
  budget.visited += 1;
  if (Array.isArray(value)) {
    for (const item of value) deepValuesByKeys(item, keys, output, budget);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (keys.has(key)) output.push(child);
    deepValuesByKeys(child, keys, output, budget);
  }
}

function findReportValue(documents, keys, accept) {
  const keySet = new Set(keys);
  for (const document of documents) {
    const values = [];
    deepValuesByKeys(document, keySet, values, { visited: 0 });
    for (const value of values) {
      const accepted = accept(value);
      if (accepted !== undefined) return accepted;
    }
  }
  return undefined;
}

function coerceWeather(value) {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === "string" && entry.trim())) {
    return value.map((entry) => entry.trim()).join(",");
  }
  return undefined;
}

function readRuntimeManifestMetadata(runtimeRoot) {
  const candidates = [];
  const walk = (dir, depth) => {
    if (depth < 0) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_MANIFEST_DIRS.has(entry.name)) walk(full, depth - 1);
      } else if (
        entry.isFile() &&
        [
          "companion-run-manifest.json",
          "identity-profile.json",
          "identity-profile-binding.json",
          "manifest.json",
        ].includes(entry.name)
      ) {
        candidates.push(full);
      }
    }
  };
  walk(runtimeRoot, 5);
  const documents = candidates.map(readJsonFile).filter(Boolean);
  const continuityId = findReportValue(documents, ["continuityId"], (value) =>
    typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined,
  );
  if (continuityId !== undefined) return { continuityId };
  const contextsDir = join(runtimeRoot, "contexts");
  if (existsSync(contextsDir)) {
    try {
      for (const entry of readdirSync(contextsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (/^[0-9a-f]{64}$/iu.test(entry.name)) continue;
        return { continuityId: entry.name };
      }
    } catch {
      // An unreadable contexts directory yields no path-derived continuity id.
    }
  }
  return {};
}

export function readRunReportMetadata(runDir) {
  const files = collectReportFiles(runDir);
  const documents = files.map((entry) => readJsonFile(entry.path)).filter(Boolean);
  const saveName = findReportValue(documents, ["saveName"], (value) =>
    typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined,
  );
  const expectedFarmhandId = findReportValue(documents, ["expectedFarmhandId", "farmhandId"], (value) => {
    if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
    return undefined;
  });
  const continuityId = findReportValue(documents, ["continuityId"], (value) =>
    typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined,
  );
  const totalDays = findReportValue(documents, ["totalDays", "daysRequested", "days"], (value) =>
    Number.isSafeInteger(value) && value >= 1 ? value : undefined,
  );
  const weather = findReportValue(documents, ["weather"], coerceWeather);
  const saveDir = findReportValue(documents, ["saveDir", "saveDirectory", "savePath"], (value) =>
    typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined,
  );
  return Object.freeze({
    saveName,
    expectedFarmhandId,
    continuityId,
    totalDays,
    weather,
    saveDir,
  });
}

function collectRuntimeRootEntries(runtimeRoot) {
  const dbFiles = [];
  const sidecars = [];
  const settingsFiles = [];
  const markDb = (relPath) => dbFiles.push(relPath);
  const walk = (dir, relDir) => {
    for (const entry of sortedDirectoryEntries(dir)) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_RUNTIME_CACHE_DIRS.has(entry.name)) continue;
        if (entry.name === "settings") {
          settingsFiles.push(
            ...walkRegularFiles(join(dir, entry.name), "", { skipTransient: true }).map(
              (file) => `${relPath}/${file.relPath}`,
            ),
          );
          continue;
        }
        walk(absolute, relPath);
        continue;
      }
      if (!entry.isFile()) {
        if (entry.isSymbolicLink()) continue;
        throw refusal("checkpoint_unsupported_entry", { path: absolute });
      }
      if (entry.name === "context.db" || entry.name === "context.db-wal" || entry.name === "context.db-shm") {
        markDb(relPath);
      } else if (SIDECAR_SET.has(entry.name)) {
        sidecars.push(relPath);
      }
    }
  };
  walk(runtimeRoot, "");
  const contextDbs = dbFiles.filter((relPath) => basename(relPath) === "context.db");
  if (contextDbs.length > 1) {
    throw refusal("checkpoint_multiple_context_dbs", { contextDbs });
  }
  const primaryDb = contextDbs[0] ?? null;
  const dbFileSet = new Set(
    primaryDb === null
      ? []
      : dbFiles.filter(
          (relPath) => relPath === primaryDb || relPath === `${primaryDb}-wal` || relPath === `${primaryDb}-shm`,
        ),
  );
  return Object.freeze({
    primaryDb,
    dbFiles: Object.freeze([...dbFileSet].sort()),
    sidecars: Object.freeze([...new Set(sidecars)].sort()),
    settingsFiles: Object.freeze([...new Set(settingsFiles)].sort()),
  });
}

function resolveStoredCheckpointPath(checkpointDir, relPath) {
  if (typeof relPath !== "string" || relPath.length === 0 || isAbsolute(relPath)) {
    throw refusal("checkpoint_invalid_manifest", { relPath });
  }
  const candidate = resolve(checkpointDir, ...relPath.split("/"));
  if (!pathWithin(checkpointDir, candidate)) {
    throw refusal("checkpoint_invalid_manifest", { relPath });
  }
  return candidate;
}

export function loadCheckpointManifest(store, name) {
  validateCheckpointName(name);
  const storeRoot = resolve(store);
  const checkpointDir = join(storeRoot, name);
  if (!pathWithin(storeRoot, checkpointDir)) {
    throw refusal("checkpoint_invalid_name", { name });
  }
  const manifestPath = join(checkpointDir, CHECKPOINT_MANIFEST_FILE);
  if (!existsSync(manifestPath)) {
    throw refusal("checkpoint_not_found", { name, store: storeRoot });
  }
  const parsed = readJsonFile(manifestPath);
  if (parsed === null || parsed.schema !== CHECKPOINT_SCHEMA || parsed.name !== name) {
    throw refusal("checkpoint_invalid_manifest", { name, path: manifestPath, schema: parsed?.schema ?? null });
  }
  return Object.freeze({ storeRoot, checkpointDir, manifest: parsed });
}

function sleepSyncMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameDirectoryWithRetry(from, to) {
  const delays = [50, 100, 200, 400, 800];
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = error && typeof error === "object" ? error.code : undefined;
      if (attempt >= delays.length || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) {
        throw error;
      }
      sleepSyncMs(delays[attempt]);
    }
  }
}

export function saveCheckpoint({
  name,
  fromRun,
  saveDir = null,
  store,
  saveName,
  expectedFarmhandId,
  totalDays,
  weather,
  notes,
  overwrite = false,
  env = process.env,
}) {
  validateCheckpointName(name);
  if (typeof fromRun !== "string" || fromRun.trim().length === 0) {
    throw refusal("checkpoint_missing_source_run");
  }
  const storeRoot = resolveCheckpointStore(store, env);
  const checkpointDir = join(storeRoot, name);
  if (!pathWithin(storeRoot, checkpointDir)) {
    throw refusal("checkpoint_invalid_name", { name });
  }
  if (existsSync(checkpointDir) && !overwrite) {
    throw refusal("checkpoint_exists", { name, path: checkpointDir });
  }
  const sourceRunDir = resolve(fromRun);
  if (!existsSync(sourceRunDir) || !statSync(sourceRunDir).isDirectory()) {
    throw refusal("checkpoint_source_run_missing", { path: sourceRunDir });
  }
  const nestedRuntimeRoot = join(sourceRunDir, "runtime-root");
  const runtimeRoot = existsSync(nestedRuntimeRoot)
    ? nestedRuntimeRoot
    : existsSync(join(sourceRunDir, "contexts"))
      ? sourceRunDir
      : nestedRuntimeRoot;
  if (!existsSync(runtimeRoot) || !statSync(runtimeRoot).isDirectory()) {
    throw refusal("checkpoint_source_runtime_root_missing", { path: runtimeRoot });
  }
  const reportMetadata = readRunReportMetadata(sourceRunDir);
  const runtimeMetadata = readRuntimeManifestMetadata(runtimeRoot);
  const resolvedTotalDays =
    totalDays === undefined || totalDays === null
      ? reportMetadata.totalDays
      : Number.isSafeInteger(totalDays) && totalDays >= 1
        ? totalDays
        : (() => {
            throw refusal("checkpoint_invalid_total_days", { value: totalDays });
          })();
  let sourceSaveDir = null;
  if (saveDir !== null && saveDir !== undefined) {
    sourceSaveDir = resolve(saveDir);
    if (!existsSync(sourceSaveDir) || !statSync(sourceSaveDir).isDirectory()) {
      throw refusal("checkpoint_save_dir_missing", { path: sourceSaveDir });
    }
  } else if (typeof reportMetadata.saveDir === "string") {
    const candidate = resolve(reportMetadata.saveDir);
    if (existsSync(candidate) && statSync(candidate).isDirectory()) sourceSaveDir = candidate;
  } else {
    const candidate = join(sourceRunDir, "save");
    if (existsSync(candidate) && statSync(candidate).isDirectory()) sourceSaveDir = candidate;
  }

  mkdirSync(storeRoot, { recursive: true });
  const stagingDir = join(storeRoot, `.staging-${name}-${randomUUID()}`);
  mkdirSync(stagingDir, { recursive: true });
  try {
    const entries = collectRuntimeRootEntries(runtimeRoot);
    const stagedRuntimeRoot = join(stagingDir, "runtime-root");
    const copiedRuntimeRelPaths = [...entries.dbFiles, ...entries.sidecars, ...entries.settingsFiles];
    const stagedByRelPath = new Map();
    for (const relPath of copiedRuntimeRelPaths) {
      const source = join(runtimeRoot, ...relPath.split("/"));
      const destination = join(stagedRuntimeRoot, ...relPath.split("/"));
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(source, destination);
      stagedByRelPath.set(relPath, destination);
    }

    let db = null;
    if (entries.primaryDb !== null) {
      const stagedDbPath = stagedByRelPath.get(entries.primaryDb);
      const summary = readDatabaseSummary(stagedDbPath);
      db = {
        relPath: `runtime-root/${entries.primaryDb}`,
        sha256: sha256File(stagedDbPath),
        maxForkMigrationVersion: summary.maxForkMigrationVersion,
        counts: summary.counts,
      };
    }

    let saveManifest = null;
    if (sourceSaveDir !== null) {
      const stagedSaveDir = join(stagingDir, "save");
      copyTreeContents(sourceSaveDir, stagedSaveDir);
      const digest = digestDirectory(stagedSaveDir);
      saveManifest = {
        relPath: "save",
        fileCount: digest.fileCount,
        digestSha256: digest.digestSha256,
      };
    }

    const companionStateFiles = [...entries.sidecars, ...entries.settingsFiles].sort().map((relPath) => ({
      relPath: `runtime-root/${relPath}`,
      sha256: sha256File(stagedByRelPath.get(relPath)),
    }));

    const manifest = {
      schema: CHECKPOINT_SCHEMA,
      name,
      createdAt: new Date().toISOString(),
      ...(typeof notes === "string" && notes.length > 0 ? { notes } : {}),
      sourceRunDir,
      sourceRuntimeRoot: resolve(runtimeRoot),
      ...((saveName ?? reportMetadata.saveName) ? { saveName: saveName ?? reportMetadata.saveName } : {}),
      ...((expectedFarmhandId ?? reportMetadata.expectedFarmhandId)
        ? { expectedFarmhandId: String(expectedFarmhandId ?? reportMetadata.expectedFarmhandId) }
        : {}),
      ...((reportMetadata.continuityId ?? runtimeMetadata.continuityId)
        ? { continuityId: reportMetadata.continuityId ?? runtimeMetadata.continuityId }
        : {}),
      ...(resolvedTotalDays !== undefined ? { totalDays: resolvedTotalDays } : {}),
      ...((weather ?? reportMetadata.weather) ? { weather: weather ?? reportMetadata.weather } : {}),
      db,
      saveDir: saveManifest,
      companionStateFiles,
    };
    writeFileSync(join(stagingDir, CHECKPOINT_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    if (existsSync(checkpointDir)) {
      if (!overwrite) throw refusal("checkpoint_exists", { name, path: checkpointDir });
      rmSync(checkpointDir, { recursive: true, force: true });
    }
    renameDirectoryWithRetry(stagingDir, checkpointDir);
    return Object.freeze({ checkpointDir, manifest });
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

export function listCheckpoints({ store, env = process.env } = {}) {
  const storeRoot = resolveCheckpointStore(store, env);
  const storeExists = existsSync(storeRoot) && statSync(storeRoot).isDirectory();
  const checkpoints = [];
  if (storeExists) {
    for (const entry of sortedDirectoryEntries(storeRoot)) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const manifestPath = join(storeRoot, entry.name, CHECKPOINT_MANIFEST_FILE);
      if (!existsSync(manifestPath)) continue;
      const manifest = readJsonFile(manifestPath);
      if (manifest === null || manifest.schema !== CHECKPOINT_SCHEMA) continue;
      checkpoints.push(manifest);
    }
  }
  checkpoints.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return Object.freeze({
    store: storeRoot,
    storeExists,
    examined: checkpoints.length,
    checkpoints: Object.freeze(checkpoints),
  });
}

export function inspectCheckpoint({ name, store, env = process.env }) {
  const { storeRoot, checkpointDir, manifest } = loadCheckpointManifest(resolveCheckpointStore(store, env), name);
  let notes = null;
  if (manifest.db !== null && manifest.db !== undefined) {
    const dbPath = resolveStoredCheckpointPath(checkpointDir, manifest.db.relPath);
    notes = readNotesTemporalSummary(dbPath);
  }
  return Object.freeze({
    store: storeRoot,
    checkpointDir,
    manifest,
    notes,
  });
}

export function buildLoopLaunchCommand({ manifest, toDir, env = process.env }) {
  const gamePath = env.GAMEBUDDY_STARDEW_GAME_DIR?.trim() || DEFAULT_GAME_PATH;
  const saveName = manifest.saveName ?? "<save-name>";
  const farmhandId = manifest.expectedFarmhandId ?? "<expected-farmhand-id>";
  const args = ["--game-path", `"${gamePath}"`, "--save-name", saveName, "--run-root", `"${resolve(toDir)}"`];
  if (Number.isSafeInteger(manifest.totalDays) && manifest.totalDays >= 1) {
    args.push("--days", String(manifest.totalDays));
    if (manifest.totalDays >= 2) args.push("--start-day", "2");
  } else {
    args.push("--start-day", "2");
  }
  args.push("--expected-farmhand-id", farmhandId);
  return `node tools/run-stardew-multiplayer-live-loop.mjs ${args.join(" ")}`;
}

function verifyCheckpointIntegrity(checkpointDir, manifest) {
  if (manifest.db !== null && manifest.db !== undefined) {
    const dbPath = resolveStoredCheckpointPath(checkpointDir, manifest.db.relPath);
    if (!existsSync(dbPath)) {
      throw refusal("checkpoint_db_sha256_mismatch", {
        relPath: manifest.db.relPath,
        expected: manifest.db.sha256,
        actual: null,
      });
    }
    const actual = sha256File(dbPath);
    if (actual !== manifest.db.sha256) {
      throw refusal("checkpoint_db_sha256_mismatch", {
        relPath: manifest.db.relPath,
        expected: manifest.db.sha256,
        actual,
      });
    }
  }
  if (manifest.saveDir !== null && manifest.saveDir !== undefined) {
    const saveDirPath = resolveStoredCheckpointPath(checkpointDir, manifest.saveDir.relPath);
    const savedExists = existsSync(saveDirPath) && statSync(saveDirPath).isDirectory();
    if (!savedExists) {
      throw refusal("checkpoint_save_digest_mismatch", {
        relPath: manifest.saveDir.relPath,
        expected: manifest.saveDir.digestSha256,
        actual: null,
      });
    }
    const digest = digestDirectory(saveDirPath);
    if (digest.digestSha256 !== manifest.saveDir.digestSha256 || digest.fileCount !== manifest.saveDir.fileCount) {
      throw refusal("checkpoint_save_digest_mismatch", {
        relPath: manifest.saveDir.relPath,
        expected: manifest.saveDir,
        actual: digest,
      });
    }
  }
  for (const entry of Array.isArray(manifest.companionStateFiles) ? manifest.companionStateFiles : []) {
    const storedPath = resolveStoredCheckpointPath(checkpointDir, entry.relPath);
    if (!existsSync(storedPath)) {
      throw refusal("checkpoint_companion_state_sha256_mismatch", {
        relPath: entry.relPath,
        expected: entry.sha256,
        actual: null,
      });
    }
    const actual = sha256File(storedPath);
    if (actual !== entry.sha256) {
      throw refusal("checkpoint_companion_state_sha256_mismatch", {
        relPath: entry.relPath,
        expected: entry.sha256,
        actual,
      });
    }
  }
}

function verifyRestoredTarget(targetDir, manifest) {
  if (manifest.db !== null && manifest.db !== undefined) {
    const dbPath = resolveStoredCheckpointPath(targetDir, manifest.db.relPath);
    const actual = sha256File(dbPath);
    if (actual !== manifest.db.sha256) {
      throw refusal("checkpoint_db_sha256_mismatch", {
        relPath: manifest.db.relPath,
        expected: manifest.db.sha256,
        actual,
      });
    }
  }
  if (manifest.saveDir !== null && manifest.saveDir !== undefined) {
    const saveDirPath = resolveStoredCheckpointPath(targetDir, manifest.saveDir.relPath);
    const digest = digestDirectory(saveDirPath);
    if (digest.digestSha256 !== manifest.saveDir.digestSha256 || digest.fileCount !== manifest.saveDir.fileCount) {
      throw refusal("checkpoint_save_digest_mismatch", {
        relPath: manifest.saveDir.relPath,
        expected: manifest.saveDir,
        actual: digest,
      });
    }
  }
  for (const entry of Array.isArray(manifest.companionStateFiles) ? manifest.companionStateFiles : []) {
    const restoredPath = resolveStoredCheckpointPath(targetDir, entry.relPath);
    const actual = sha256File(restoredPath);
    if (actual !== entry.sha256) {
      throw refusal("checkpoint_companion_state_sha256_mismatch", {
        relPath: entry.relPath,
        expected: entry.sha256,
        actual,
      });
    }
  }
}

export function restoreCheckpoint({ name, toDir, store, overwrite = false, env = process.env }) {
  validateCheckpointName(name);
  if (typeof toDir !== "string" || toDir.trim().length === 0) {
    throw refusal("checkpoint_missing_restore_target");
  }
  const storeRoot = resolveCheckpointStore(store, env);
  const { checkpointDir, manifest } = loadCheckpointManifest(storeRoot, name);
  const targetDir = resolve(toDir);
  const sourceRunDir = typeof manifest.sourceRunDir === "string" ? resolve(manifest.sourceRunDir) : null;
  const sourceRuntimeRoot = typeof manifest.sourceRuntimeRoot === "string" ? resolve(manifest.sourceRuntimeRoot) : null;
  if (
    pathWithin(storeRoot, targetDir) ||
    samePath(checkpointDir, targetDir) ||
    (sourceRunDir !== null && samePath(sourceRunDir, targetDir)) ||
    (sourceRuntimeRoot !== null && samePath(sourceRuntimeRoot, targetDir))
  ) {
    throw refusal("checkpoint_restore_refused_in_place", {
      targetDir,
      store: storeRoot,
      checkpointDir,
      sourceRunDir,
      sourceRuntimeRoot,
    });
  }
  verifyCheckpointIntegrity(checkpointDir, manifest);
  if (existsSync(targetDir)) {
    if (!statSync(targetDir).isDirectory()) {
      throw refusal("checkpoint_restore_target_not_directory", { targetDir });
    }
    const existingEntries = readdirSync(targetDir);
    if (existingEntries.length > 0 && !overwrite) {
      throw refusal("checkpoint_restore_target_not_empty", { targetDir, entries: existingEntries.length });
    }
    if (existingEntries.length > 0 && overwrite) {
      rmSync(join(targetDir, "runtime-root"), { recursive: true, force: true });
      rmSync(join(targetDir, "save"), { recursive: true, force: true });
    }
  }
  mkdirSync(targetDir, { recursive: true });
  const sourceRuntimeDir = join(checkpointDir, "runtime-root");
  if (existsSync(sourceRuntimeDir)) copyTreeContents(sourceRuntimeDir, join(targetDir, "runtime-root"));
  const sourceSaveDir = join(checkpointDir, "save");
  if (existsSync(sourceSaveDir)) copyTreeContents(sourceSaveDir, join(targetDir, "save"));
  verifyRestoredTarget(targetDir, manifest);

  const warnings = [];
  const targetRuntimeRoot = join(targetDir, "runtime-root");
  if (
    manifest.sourceRuntimeRoot &&
    !samePath(targetRuntimeRoot, manifest.sourceRuntimeRoot) &&
    manifest.db?.relPath &&
    hasLegacyProjectPathKey(join(targetDir, manifest.db.relPath))
  ) {
    warnings.push(
      `runtime_root_moved: restored runtime-root is ${targetRuntimeRoot} but sourceRuntimeRoot was ${manifest.sourceRuntimeRoot}; ` +
        "legacy Magic Context project_path keys (dir:/git:) detected — run `node tools/rekey-gamebuddy-project-path.mjs --checkpoint <dir> --apply` to migrate to gamebuddy:continuity:<id>.",
    );
  }
  return Object.freeze({
    store: storeRoot,
    checkpointDir,
    manifest,
    toDir: targetDir,
    runtimeRoot: targetRuntimeRoot,
    saveDir: manifest.saveDir ? join(targetDir, "save") : null,
    verified: Object.freeze({
      dbSha256: manifest.db?.sha256 ?? null,
      saveDigestSha256: manifest.saveDir?.digestSha256 ?? null,
    }),
    warnings: Object.freeze(warnings),
    launchCommand: buildLoopLaunchCommand({ manifest, toDir: targetDir, env }),
  });
}
