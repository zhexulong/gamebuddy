import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

import { canonicalTestRoot, removeTestRoot } from "../lib/canonical-test-root.mjs";
import {
  loadHostProductionModule,
  loadSelectedHostProductionModule,
  selectHostProductionArtifact,
} from "../lib/host-production-module.mjs";
import { SOURCE_MODULE_RESOLUTION_SUFFIXES } from "../lib/module-resolution-suffixes.mjs";
import {
  DEFAULT_SOURCE_RUN,
  DEFAULT_OUT_PATH,
  BENCHMARK_DAYS,
  PROBE_DAYS,
  IMPLANT_DAYS,
  SOURCE_SAVE_ID,
  SOURCE_CONTEXT_DIR,
  SOURCE_PROJECT_PATH,
  LOCAL_EMBEDDING_MODEL,
  PRESERVED_STATS_EXPECTATION,
  EXPECTED_SOURCE_TIMELINE,
  parseCliArgs,
  normalizeTimelineEvent,
  summarizeTimeline,
  parseTimelineJsonl,
  bucketTimelineEvents,
  rekeyProjectPathInDatabase,
  serializeObservation,
  snapshotDatabaseStats,
  assertPreservedStats,
  checkActiveNoteTemporalInvariant,
  noteVisibleOnDay,
  evaluateRollbackVisibility,
  matchesTopicText,
  matchesAnyRegex,
  detectFalsePremiseAcceptance,
  extractAssistantTurnParts,
  classifyProbeOutcome,
  aggregateRecallMetrics,
  STORAGE_KIND_BY_EXPECTED_KIND,
  evaluateReflectWriteRate,
  computeCompactionSurvival,
  validateEmbeddingBackfill,
  IMPLANT_ITEMS,
  PROBE_CATALOG,
  buildBenchmarkSchedule,
  validateBenchmarkCatalog,
} from "./companion-long-context-recall-lib.mjs";

export {
  DEFAULT_SOURCE_RUN,
  DEFAULT_OUT_PATH,
  BENCHMARK_DAYS,
  PROBE_DAYS,
  IMPLANT_DAYS,
  SOURCE_SAVE_ID,
  SOURCE_CONTEXT_DIR,
  SOURCE_PROJECT_PATH,
  LOCAL_EMBEDDING_MODEL,
  PRESERVED_STATS_EXPECTATION,
  EXPECTED_SOURCE_TIMELINE,
  parseCliArgs,
  normalizeTimelineEvent,
  summarizeTimeline,
  parseTimelineJsonl,
  bucketTimelineEvents,
  rekeyProjectPathInDatabase,
  serializeObservation,
  snapshotDatabaseStats,
  assertPreservedStats,
  checkActiveNoteTemporalInvariant,
  noteVisibleOnDay,
  evaluateRollbackVisibility,
  matchesTopicText,
  matchesAnyRegex,
  detectFalsePremiseAcceptance,
  extractAssistantTurnParts,
  classifyProbeOutcome,
  aggregateRecallMetrics,
  STORAGE_KIND_BY_EXPECTED_KIND,
  evaluateReflectWriteRate,
  computeCompactionSurvival,
  validateEmbeddingBackfill,
  IMPLANT_ITEMS,
  PROBE_CATALOG,
  buildBenchmarkSchedule,
  validateBenchmarkCatalog,
};

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const SURFACE_SESSION_ID = "long-context-recall-game";

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readJsonFile(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function resolveSourceLayout(sourceRun) {
  const resolvedSource = resolve(sourceRun);
  const nestedRuntimeRoot = join(resolvedSource, "runtime-root");
  let runtimeRoot;
  if (await pathExists(join(nestedRuntimeRoot, "manifest.json"))) runtimeRoot = nestedRuntimeRoot;
  else if (await pathExists(join(resolvedSource, "manifest.json"))) runtimeRoot = resolvedSource;
  else throw new Error(`source_runtime_root_missing:${resolvedSource}`);

  const traceCandidates = [
    join(resolvedSource, "trace", "timeline.jsonl"),
    join(dirname(runtimeRoot), "trace", "timeline.jsonl"),
  ];
  let tracePath = null;
  for (const candidate of traceCandidates) {
    if (await pathExists(candidate)) {
      tracePath = candidate;
      break;
    }
  }
  if (tracePath === null) throw new Error(`source_timeline_missing:${resolvedSource}`);

  const ctxDir = join(runtimeRoot, "contexts", SOURCE_CONTEXT_DIR);
  const dbPath = join(ctxDir, "data", "cortexkit", "magic-context", "context.db");
  if (!(await pathExists(dbPath))) throw new Error(`source_context_db_missing:${dbPath}`);
  const manifest = await readJsonFile(join(runtimeRoot, "manifest.json"));
  const principal = manifest?.principal;
  if (
    principal === null ||
    typeof principal !== "object" ||
    typeof principal.continuityId !== "string" ||
    typeof principal.companionId !== "string" ||
    typeof principal.playerId !== "string"
  ) {
    throw new Error("source_manifest_principal_invalid");
  }
  const identityHash = createHash("sha256")
    .update([principal.playerId, principal.companionId, principal.continuityId].join("\u001f"))
    .digest("hex");
  if (identityHash !== SOURCE_CONTEXT_DIR) throw new Error(`source_identity_hash_mismatch:${identityHash}`);
  return Object.freeze({
    sourceRun: resolvedSource,
    runtimeRoot,
    tracePath,
    ctxDir,
    dbPath,
    manifest,
    identityHash,
  });
}

function openReadOnlyStats(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return snapshotDatabaseStats(db);
  } finally {
    db.close();
  }
}

function tableColumns(db, table) {
  return new Set(
    db
      .prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`)
      .all()
      .map((column) => column.name),
  );
}

function migrationVersionsSince(db, sinceVersion) {
  return db
    .prepare("SELECT version, description FROM schema_migrations WHERE version > ? ORDER BY version ASC")
    .all(sinceVersion)
    .map((row) => Object.freeze({ version: Number(row.version), description: row.description }));
}

async function patchClonedUserConfig(configPath) {
  if (!(await pathExists(configPath))) {
    return Object.freeze({ present: false, patched: false, beforeProvider: null, afterProvider: null });
  }
  let parsed;
  try {
    parsed = JSON.parse(await readFile(configPath, "utf8"));
  } catch {
    throw new Error(`cloned_user_config_unparseable:${configPath}`);
  }
  const beforeEmbedding =
    parsed.embedding !== null && typeof parsed.embedding === "object" && !Array.isArray(parsed.embedding)
      ? parsed.embedding
      : {};
  const beforeProvider = typeof beforeEmbedding.provider === "string" ? beforeEmbedding.provider : null;
  parsed.embedding = {
    ...beforeEmbedding,
    provider: "local",
    model: LOCAL_EMBEDDING_MODEL,
    local_dtype: "q8",
  };
  await writeFile(configPath, JSON.stringify(parsed, null, 2), "utf8");
  return Object.freeze({
    present: true,
    patched: true,
    beforeProvider,
    afterProvider: "local",
  });
}

async function cloneRuntimeFiles(layout, tempRoot) {
  const runtimeCwd = join(tempRoot, "contexts", SOURCE_CONTEXT_DIR);
  await mkdir(runtimeCwd, { recursive: true });
  const manifest = {
    ...layout.manifest,
    runtimeRoot: tempRoot,
  };
  await writeFile(join(tempRoot, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

  await mkdir(join(tempRoot, "settings"), { recursive: true });
  const modelProfilesSource = join(layout.runtimeRoot, "settings", "model-profiles.json");
  const preferenceSource = join(layout.runtimeRoot, "settings", "player-preference.json");
  if (await pathExists(modelProfilesSource))
    await copyFile(modelProfilesSource, join(tempRoot, "settings", "model-profiles.json"));
  const preferenceDestination = join(tempRoot, "settings", "player-preference.json");
  let preferencePatched = null;
  if (await pathExists(preferenceSource)) {
    const preference = await readJsonFile(preferenceSource);
    preference.localEmbeddingEnabled = true;
    await writeFile(preferenceDestination, JSON.stringify(preference, null, 2), "utf8");
    preferencePatched = Object.freeze({
      localEmbeddingEnabledBefore:
        typeof preference.localEmbeddingEnabled === "boolean" ? preference.localEmbeddingEnabled : null,
      localEmbeddingEnabledAfter: true,
    });
  }

  const copiedContextFiles = [];
  for (const name of ["card.json", "preset.json", "worldbook.json", "identity-profile.json"]) {
    const sourcePath = join(layout.ctxDir, name);
    if (await pathExists(sourcePath)) {
      await copyFile(sourcePath, join(runtimeCwd, name));
      copiedContextFiles.push(name);
    }
  }
  let configCopied = false;
  const sourceConfigDir = join(layout.ctxDir, "config");
  if (await pathExists(sourceConfigDir)) {
    await cp(sourceConfigDir, join(runtimeCwd, "config"), { recursive: true });
    configCopied = true;
  }
  const userConfigPatch = await patchClonedUserConfig(join(runtimeCwd, "config", "cortexkit", "magic-context.jsonc"));
  await mkdir(join(runtimeCwd, "data", "cortexkit", "magic-context"), { recursive: true });
  const clonedDbPath = join(runtimeCwd, "data", "cortexkit", "magic-context", "context.db");
  await copyFile(layout.dbPath, clonedDbPath);
  return Object.freeze({
    runtimeCwd,
    clonedDbPath,
    manifest,
    preferencePatched,
    copiedContextFiles: Object.freeze(copiedContextFiles),
    configCopied,
    userConfigPatch,
  });
}

async function prepareClone({ sourceRun }) {
  const layout = await resolveSourceLayout(sourceRun);
  const sourceStats = openReadOnlyStats(layout.dbPath);
  if (!sourceStats.projectPaths.includes(SOURCE_PROJECT_PATH))
    throw new Error(`source_project_path_mismatch:${JSON.stringify(sourceStats.projectPaths)}`);
  const tempRoot = canonicalTestRoot("gb-long-context-recall-");
  let files;
  try {
    files = await cloneRuntimeFiles(layout, tempRoot);
    const memoryModule = await import("../../vendor/magic-context/packages/pi-plugin/dist/memory/index.js");
    const newProjectPath = memoryModule.resolveGameBuddyMemoryProjectPath(
      files.runtimeCwd,
      layout.manifest.principal.continuityId,
    );
    const db = new DatabaseSync(files.clonedDbPath);
    let rekey;
    let preMigrationStats;
    let preMigrationVersions;
    try {
      rekey = rekeyProjectPathInDatabase(db, SOURCE_PROJECT_PATH, newProjectPath);
      preMigrationStats = snapshotDatabaseStats(db);
      preMigrationVersions = migrationVersionsSince(db, 10006);
    } finally {
      db.close();
    }
    return Object.freeze({
      layout,
      tempRoot,
      tempRuntimeRoot: tempRoot,
      runtimeCwd: files.runtimeCwd,
      dbPath: files.clonedDbPath,
      manifest: files.manifest,
      sourceStats,
      preMigrationStats,
      preMigrationVersions: Object.freeze(preMigrationVersions),
      oldProjectPath: SOURCE_PROJECT_PATH,
      newProjectPath,
      identity: Object.freeze({
        playerId: layout.manifest.principal.playerId,
        companionId: layout.manifest.principal.companionId,
        continuityId: layout.manifest.principal.continuityId,
        saveId: SOURCE_SAVE_ID,
      }),
      rekey,
      cloneDetails: Object.freeze({
        preferencePatched: files.preferencePatched,
        copiedContextFiles: files.copiedContextFiles,
        configCopied: files.configCopied,
        userConfigPatch: files.userConfigPatch,
        identityHashMatchesContextDir: layout.identityHash === SOURCE_CONTEXT_DIR,
      }),
    });
  } catch (error) {
    await removeTestRoot(tempRoot).catch(() => undefined);
    throw error;
  }
}

async function disposeRuntimeSession(runtime) {
  if (!runtime?.session?.dispose) return;
  try {
    const result = runtime.session.dispose();
    if (result && typeof result.then === "function") await result;
  } catch {
    // Disposal failures are represented by the cleanup result, not hidden.
  }
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
}

let lockReclaimerBound = false;
async function bindRuntimeLockReclaimer() {
  if (lockReclaimerBound) return;
  const selected = await selectHostProductionArtifact();
  const pathLock = await loadSelectedHostProductionModule(selected, "path-lock.js");
  const reclaimer = await loadSelectedHostProductionModule(selected, "windows-stale-lock-reclaimer/index.js");
  pathLock.bindWindowsStaleLockReclaimer(await reclaimer.createBuildWindowsStaleLockReclaimer());
  lockReclaimerBound = true;
}

async function loadRuntimeCore() {
  return await loadHostProductionModule("runtime-core.internal.js");
}

async function loadHostHelpers() {
  const selected = await selectHostProductionArtifact();
  const [embeddingConfig, pathLock, reclaimer, reflection] = await Promise.all([
    loadSelectedHostProductionModule(selected, "magic-context-embedding-config.js"),
    loadSelectedHostProductionModule(selected, "path-lock.js"),
    loadSelectedHostProductionModule(selected, "windows-stale-lock-reclaimer/index.js"),
    loadSelectedHostProductionModule(selected, "composition/companion-session-reflection.js"),
  ]);
  return Object.freeze({ embeddingConfig, pathLock, reclaimer, reflection });
}

async function readGameModelConfig(tempRoot, fallbackConfig) {
  const path = join(tempRoot, "settings", "model-profiles.json");
  if (!(await pathExists(path))) return fallbackConfig;
  const parsed = await readJsonFile(path);
  const game = parsed?.game;
  if (
    game === null ||
    typeof game !== "object" ||
    typeof game.providerId !== "string" ||
    typeof game.modelId !== "string"
  ) {
    return fallbackConfig;
  }
  return Object.freeze({
    provider: game.providerId,
    modelId: game.modelId,
    thinkingLevel: typeof game.thinkingLevel === "string" ? game.thinkingLevel : fallbackConfig.thinkingLevel,
  });
}

async function bootRuntimeSession(clone, embeddingConfigOverride, localEmbedding, sessionId = SURFACE_SESSION_ID) {
  await bindRuntimeLockReclaimer();
  const core = await loadRuntimeCore();
  const modelConfig = await readGameModelConfig(clone.tempRuntimeRoot, core.DEFAULT_COMPANION_MODEL_CONFIG);
  process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR = embeddingConfigOverride.cacheDir;
  const runtime = await core.createRuntimeWithFixedToolsCore(
    clone.identity,
    clone.tempRuntimeRoot,
    undefined,
    modelConfig,
    undefined,
    undefined,
    false,
    undefined,
    sessionId,
    undefined,
    "game",
    { localEmbedding },
  );
  return Object.freeze({ runtime, modelConfig });
}

async function waitForSchemaVersion(dbPath, targetVersion, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastVersion = null;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        lastVersion = Number(
          db.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get().version,
        );
        if (lastVersion >= targetVersion) return lastVersion;
      } finally {
        db.close();
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  throw new Error(
    `schema_migration_timeout:expected=${targetVersion}:last=${String(lastVersion)}${
      lastError ? `:${lastError.message}` : ""
    }`,
  );
}

function readReadonlyDbState(dbPath, projectPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const stats = snapshotDatabaseStats(db);
    const versions = migrationVersionsSince(db, 10006);
    const notesColumns = tableColumns(db, "notes");
    const registrationRow = (() => {
      try {
        return (
          db
            .prepare(
              "SELECT provider_identity, model_id, chunk_model_id, fingerprint, generation, updated_at FROM embedding_registrations WHERE project_path = ?",
            )
            .get(projectPath) ?? null
        );
      } catch {
        return null;
      }
    })();
    const memoryEmbeddingsForProject = (() => {
      try {
        return Number(
          db
            .prepare(
              "SELECT COUNT(*) AS rows FROM memory_embeddings e INNER JOIN memories m ON m.id = e.memory_id WHERE m.project_path = ?",
            )
            .get(projectPath).rows,
        );
      } catch {
        return null;
      }
    })();
    const notesEmbeddedForProject = (() => {
      try {
        if (!notesColumns.has("surface_condition_embedding")) return 0;
        return Number(
          db
            .prepare(
              "SELECT COUNT(*) AS rows FROM notes WHERE project_path = ? AND surface_condition_embedding IS NOT NULL AND length(surface_condition_embedding) > 2",
            )
            .get(projectPath).rows,
        );
      } catch {
        return null;
      }
    })();
    return Object.freeze({
      stats,
      versions: Object.freeze(
        versions.map((entry) => Object.freeze({ version: entry.version, description: entry.description })),
      ),
      notesHasInvalidAtDay: notesColumns.has("invalid_at_day"),
      hasGameTemporalIndex: Boolean(
        db
          .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'index' AND name = 'idx_notes_game_temporal'")
          .get(),
      ),
      registrationRow: registrationRow ? Object.freeze({ ...registrationRow }) : null,
      memoryEmbeddingsForProject,
      notesEmbeddedForProject,
    });
  } finally {
    db.close();
  }
}

let pluginSourceLoaderInstalled = false;
let pluginSourceModulesPromise;

function stripPluginTypes(source) {
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = function emitWarning(warning, ...args) {
    if (typeof warning === "string" && /stripTypeScriptTypes is an experimental feature/u.test(warning)) return;
    if (warning instanceof Error && /stripTypeScriptTypes is an experimental feature/u.test(warning.message)) return;
    return Reflect.apply(originalEmitWarning, this, [warning, ...args]);
  };
  try {
    return stripTypeScriptTypes(source, { mode: "transform" });
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

function installPluginSourceLoader() {
  if (pluginSourceLoaderInstalled) return;
  pluginSourceLoaderInstalled = true;
  const pluginSourceRoot = resolve(REPO_ROOT, "vendor/magic-context/packages/plugin/src");
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@magic-context/core/")) {
        const rest = specifier.slice("@magic-context/core/".length);
        for (const suffix of SOURCE_MODULE_RESOLUTION_SUFFIXES) {
          const candidate = resolve(pluginSourceRoot, rest + suffix);
          if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
        return nextResolve(specifier, context);
      }
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        !/\.(?:m?js|cjs|m?ts|json|node|wasm)$/u.test(specifier) &&
        context.parentURL?.startsWith("file:")
      ) {
        const base = dirname(fileURLToPath(context.parentURL));
        for (const suffix of SOURCE_MODULE_RESOLUTION_SUFFIXES) {
          const candidate = resolve(base, specifier + suffix);
          if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.startsWith("file:") && url.endsWith(".ts")) {
        return {
          format: "module",
          shortCircuit: true,
          source: stripPluginTypes(readFileSync(fileURLToPath(url), "utf8")),
        };
      }
      return nextLoad(url, context);
    },
  });
}

async function loadPluginSourceModules() {
  if (pluginSourceModulesPromise === undefined) {
    pluginSourceModulesPromise = (async () => {
      installPluginSourceLoader();
      const pluginBase = pathToFileURL(resolve(REPO_ROOT, "vendor/magic-context/packages/plugin/src")).href;
      const [sqliteModule, storageDbModule, sqliteHelpers, storageNotes, harnessModule, embeddingLocal, registry] =
        await Promise.all([
          import(`${pluginBase}/shared/sqlite.ts`),
          import(`${pluginBase}/features/magic-context/storage-db.ts`),
          import(`${pluginBase}/shared/sqlite-helpers.ts`),
          import(`${pluginBase}/features/magic-context/storage-notes.ts`),
          import(`${pluginBase}/shared/harness.ts`),
          import(`${pluginBase}/features/magic-context/memory/embedding-local.ts`),
          import(`${pluginBase}/features/magic-context/project-embedding-registry.ts`),
        ]);
      return Object.freeze({
        Database: sqliteModule.Database,
        initializeDatabase: storageDbModule.initializeDatabase,
        closeQuietly: sqliteHelpers.closeQuietly,
        addNote: storageNotes.addNote,
        getOngoingNotes: storageNotes.getOngoingNotes,
        pruneOngoingNotes: storageNotes.pruneOngoingNotes,
        updateOngoingNoteCueEmbedding: storageNotes.updateOngoingNoteCueEmbedding,
        setHarness: harnessModule.setHarness,
        __setLocalEmbeddingTestHooks: embeddingLocal.__setLocalEmbeddingTestHooks,
        __resetLocalEmbeddingForTests: embeddingLocal.__resetLocalEmbeddingForTests,
        registerProjectEmbedding: registry.registerProjectEmbedding,
        embedUnembeddedMemoriesForProjectOutcome: registry.embedUnembeddedMemoriesForProjectOutcome,
        embedTextForProject: registry.embedTextForProject,
        unregisterProjectEmbedding: registry.unregisterProjectEmbedding,
        awaitEmbeddingProviderDisposals: registry.awaitEmbeddingProviderDisposals,
        getProjectEmbeddingSnapshot: registry.getProjectEmbeddingSnapshot,
      });
    })();
  }
  return await pluginSourceModulesPromise;
}

function openPluginDatabase(plugin, dbPath) {
  const db = new plugin.Database(dbPath);
  plugin.initializeDatabase(db);
  return db;
}

async function runEmbeddingBackfill({ plugin, db, runtimeCwd, projectPath, modelCacheDir, embeddingConfig }) {
  const beforeMemoryEmbeddings = Number(
    db
      .prepare(
        "SELECT COUNT(*) AS rows FROM memory_embeddings e INNER JOIN memories m ON m.id = e.memory_id WHERE m.project_path = ?",
      )
      .get(projectPath).rows,
  );
  const beforeNotesEmbedded = Number(
    db
      .prepare(
        "SELECT COUNT(*) AS rows FROM notes WHERE project_path = ? AND surface_condition_embedding IS NOT NULL AND length(surface_condition_embedding) > 2",
      )
      .get(projectPath).rows,
  );
  process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR = modelCacheDir;
  plugin.__setLocalEmbeddingTestHooks({});
  let registration;
  try {
    registration = plugin.registerProjectEmbedding(
      db,
      projectPath,
      embeddingConfig,
      { memoryEnabled: true, gitCommitEnabled: false },
      runtimeCwd,
      { modelCacheDir },
    );
    let memoriesEmbeddedThisRun = 0;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const outcome = await plugin.embedUnembeddedMemoriesForProjectOutcome(db, projectPath, 10);
      if (outcome.kind === "embedded") {
        memoriesEmbeddedThisRun += outcome.count;
        if (outcome.count === 0) break;
        continue;
      }
      if (outcome.kind === "done") break;
      throw new Error(
        `memory_embedding_backfill_failed:${outcome.kind}:${outcome.reason ?? outcome.error?.message ?? ""}`,
      );
    }

    const noteRows = db
      .prepare(
        "SELECT id, content, surface_condition, surface_condition_embedding FROM notes WHERE project_path = ? ORDER BY id ASC",
      )
      .all(projectPath);
    let notesEmbeddedThisRun = 0;
    for (const note of noteRows) {
      const cueText =
        typeof note.surface_condition === "string" && note.surface_condition.trim().length > 0
          ? note.surface_condition
          : note.content;
      const text = String(cueText ?? "")
        .replace(/[,，;；]+/gu, " ")
        .trim();
      if (text.length === 0) continue;
      const embedded = await plugin.embedTextForProject(projectPath, text, undefined, "passage");
      if (!embedded || !embedded.vector || embedded.vector.length === 0)
        throw new Error(`note_embedding_backfill_failed:${note.id}`);
      plugin.updateOngoingNoteCueEmbedding(
        db,
        note.id,
        Array.from(embedded.vector),
        embedded.modelId ?? registration.modelId ?? null,
      );
      notesEmbeddedThisRun += 1;
    }

    const afterMemoriesEmbedded = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS rows FROM memory_embeddings e INNER JOIN memories m ON m.id = e.memory_id WHERE m.project_path = ?",
        )
        .get(projectPath).rows,
    );
    const afterNotesEmbedded = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS rows FROM notes WHERE project_path = ? AND surface_condition_embedding IS NOT NULL AND length(surface_condition_embedding) > 2",
        )
        .get(projectPath).rows,
    );
    const registrationRow =
      db
        .prepare(
          "SELECT provider_identity, model_id, chunk_model_id, generation FROM embedding_registrations WHERE project_path = ?",
        )
        .get(projectPath) ?? null;
    const snapshot = plugin.getProjectEmbeddingSnapshot(projectPath);
    const sampleVector = (() => {
      try {
        const row = db
          .prepare(
            "SELECT length(embedding) AS chars FROM memory_embeddings e INNER JOIN memories m ON m.id = e.memory_id WHERE m.project_path = ? LIMIT 1",
          )
          .get(projectPath);
        return row ? Number(row.chars) : null;
      } catch {
        return null;
      }
    })();
    return Object.freeze({
      provider: embeddingConfig.provider,
      modelId: embeddingConfig.model ?? null,
      providerIdentity: registration.modelId ?? null,
      registrationModelId: registrationRow?.model_id ?? null,
      beforeCount: beforeMemoryEmbeddings,
      beforeNotesEmbedded,
      afterMemoriesEmbedded,
      afterNotesEmbedded,
      generation: Number(registrationRow?.generation ?? registration.generation ?? snapshot?.generation ?? 0),
      snapshotGeneration: snapshot?.generation ?? null,
      memoriesEmbeddedThisRun,
      notesEmbeddedThisRun,
      sampleMemoryEmbeddingChars: sampleVector,
      registrationRow: registrationRow ? Object.freeze({ ...registrationRow }) : null,
    });
  } finally {
    await plugin.unregisterProjectEmbedding(projectPath);
    await plugin.awaitEmbeddingProviderDisposals();
    plugin.__resetLocalEmbeddingForTests();
  }
}

async function verifyTtlDecayAndRollback({ plugin, db, projectPath, saveId }) {
  const activeRowsBefore = db
    .prepare(
      "SELECT id, content, ongoing_kind, trigger_kind, save_id, written_at_total_days, invalid_at_day, invalidation_reason, status FROM notes WHERE project_path = ? AND type = 'ongoing' AND status = 'active' ORDER BY id ASC",
    )
    .all(projectPath)
    .map((row) =>
      Object.freeze({
        id: Number(row.id),
        status: row.status,
        ongoingKind: row.ongoing_kind,
        triggerKind: row.trigger_kind,
        saveId: row.save_id,
        writtenAtTotalDays: typeof row.written_at_total_days === "number" ? row.written_at_total_days : null,
        invalidAtDay: typeof row.invalid_at_day === "number" ? row.invalid_at_day : null,
        invalidationReason: row.invalidation_reason ?? null,
      }),
    );
  const invariantViolations = [];
  for (const day of BENCHMARK_DAYS) {
    for (const note of activeRowsBefore) {
      const invariant = checkActiveNoteTemporalInvariant(note, day);
      if (!invariant.ok) invariantViolations.push(Object.freeze({ noteId: note.id, ...invariant }));
    }
  }

  const created = plugin.addNote(db, "ongoing", {
    projectPath,
    content: "回滚检查专用的小念头：想等天晴去谷仓顶上晒晒旧草帽。",
    ongoingKind: "personal_thought",
    triggerKind: "scene_bound",
    saveId,
    writtenAtTotalDays: 11,
  });
  const beforeNoteCount = Number(
    db.prepare("SELECT COUNT(*) AS rows FROM notes WHERE project_path = ?").get(projectPath).rows,
  );
  const visibleOnDay = (day) =>
    plugin.getOngoingNotes(db, projectPath, { saveId, currentTotalDays: day }).some((note) => note.id === created.id);
  const visibleBeforeExpiry = visibleOnDay(13);
  const expiredAtDay = 15;
  plugin.pruneOngoingNotes(db, projectPath, { saveId, currentTotalDays: expiredAtDay });
  const hiddenAfterExpiry = !visibleOnDay(expiredAtDay);
  const rowAfterExpiry = db
    .prepare("SELECT id, status, invalid_at_day, invalidation_reason FROM notes WHERE id = ? AND project_path = ?")
    .get(created.id, projectPath);
  const rowStillExists = rowAfterExpiry !== undefined && rowAfterExpiry !== null;
  const invalidAtDay =
    rowStillExists && typeof rowAfterExpiry.invalid_at_day === "number" ? rowAfterExpiry.invalid_at_day : null;
  const visibleAfterRollback = visibleOnDay(expiredAtDay - 2);
  const afterNoteCount = Number(
    db.prepare("SELECT COUNT(*) AS rows FROM notes WHERE project_path = ?").get(projectPath).rows,
  );
  const evaluation = evaluateRollbackVisibility({
    visibleBeforeExpiry,
    hiddenAfterExpiry,
    rowStillExistsAfterExpiry: rowStillExists && afterNoteCount === beforeNoteCount,
    visibleAfterRollback,
  });
  const activeAfterPrune = db
    .prepare(
      "SELECT id, written_at_total_days, invalid_at_day FROM notes WHERE project_path = ? AND type = 'ongoing' AND status = 'active' ORDER BY id ASC",
    )
    .all(projectPath)
    .map((row) =>
      Object.freeze({
        id: Number(row.id),
        writtenAtTotalDays: typeof row.written_at_total_days === "number" ? row.written_at_total_days : null,
        invalidAtDay: typeof row.invalid_at_day === "number" ? row.invalid_at_day : null,
      }),
    );
  const postPruneViolations = activeAfterPrune
    .map((note) => {
      const invariant = checkActiveNoteTemporalInvariant(note, expiredAtDay);
      return invariant.ok ? null : Object.freeze({ noteId: note.id, ...invariant });
    })
    .filter(Boolean);
  return Object.freeze({
    noteColumnInvalidAtDayPresent: tableColumns(db, "notes").has("invalid_at_day"),
    gameTemporalIndexPresent: Boolean(
      db
        .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'index' AND name = 'idx_notes_game_temporal'")
        .get(),
    ),
    activeNotesChecked: activeRowsBefore.length,
    activeNoteInvariantCheckedDays: Object.freeze([...BENCHMARK_DAYS]),
    activeNoteInvariantViolations: Object.freeze(invariantViolations),
    activeNotesAfterPrune: activeAfterPrune.length,
    postPruneActiveNoteViolations: Object.freeze(postPruneViolations),
    dedicatedNoteId: Number(created.id),
    visibleBeforeExpiry,
    hiddenAfterExpiry,
    rowStillExistsAfterExpiry: rowStillExists,
    noteRowCountBefore: beforeNoteCount,
    noteRowCountAfter: afterNoteCount,
    noteRowNotDeleted: afterNoteCount === beforeNoteCount,
    invalidAtDay,
    statusAfterExpiry: rowStillExists ? rowAfterExpiry.status : null,
    invalidationReason: rowStillExists ? (rowAfterExpiry.invalidation_reason ?? null) : null,
    visibleAfterRollback,
    rollbackDay: expiredAtDay - 2,
    expiredAtDay,
    rollbackCheck: evaluation,
    ok:
      evaluation.ok &&
      invariantViolations.length === 0 &&
      postPruneViolations.length === 0 &&
      invalidAtDay === expiredAtDay &&
      rowAfterExpiry?.status === "dismissed" &&
      afterNoteCount === beforeNoteCount,
  });
}

async function loadTimelineSummary(tracePath) {
  const text = await readFile(tracePath, "utf8");
  const parsed = parseTimelineJsonl(text);
  const expectedReplayable = Object.fromEntries(
    Object.entries(EXPECTED_SOURCE_TIMELINE).filter(([key]) => key !== "total"),
  );
  const matchesExpected = Object.entries(expectedReplayable).every(
    ([type, count]) => parsed.summary.replayableByType[type] === count,
  );
  return Object.freeze({
    summary: parsed.summary,
    events: parsed.events,
    expectedReplayable,
    matchesExpected,
    eventCount: parsed.events.length,
  });
}

function buildReportBase({ mode, clone, startedAt }) {
  return {
    schema: "gamebuddy-long-context-recall-eval/v1",
    mode,
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt,
    sourceRun: clone.layout.sourceRun,
    sourceRuntimeRoot: clone.layout.runtimeRoot,
    tempRoot: clone.tempRoot,
    identity: {
      ...clone.identity,
      oldProjectPath: clone.oldProjectPath,
      newProjectPath: clone.newProjectPath,
      identityHashMatchesContextDir: clone.cloneDetails.identityHashMatchesContextDir,
    },
    clone: {
      manifestRuntimeRootUpdated: clone.manifest.runtimeRoot === clone.tempRoot,
      preferencePatch: clone.cloneDetails.preferencePatched,
      copiedContextFiles: clone.cloneDetails.copiedContextFiles,
      configCopied: clone.cloneDetails.configCopied,
      userConfigPatch: clone.cloneDetails.userConfigPatch,
      rekey: clone.rekey,
    },
    caveats: [
      "Legacy 804b history contains *...* beats so D4 style is NOT graded on legacy history.",
      "D10 latency is NOT graded (deferred).",
    ],
    discoveries: [],
    ok: false,
  };
}

async function writeReportAndSummary(report, outPath) {
  const absoluteOut = resolve(outPath);
  await mkdir(dirname(absoluteOut), { recursive: true });
  await writeFile(absoluteOut, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  const summary = {
    schema: report.schema,
    mode: report.mode,
    ok: report.ok,
    out: absoluteOut,
    sourceStats: report.sourceStats,
    clonedStats: report.clonedStats,
    preservation: report.preservation,
    migrationVersionBefore: report.migrationVersionBefore,
    migrationVersionAfter: report.migrationVersionAfter,
    embeddingBackfill: report.embeddingBackfill,
    timeline: report.timeline
      ? {
          totalEvents: report.timeline.totalEvents,
          replayableTotal: report.timeline.replayableTotal,
          replayableByType: report.timeline.replayableByType,
          matchesExpected: report.timeline.matchesExpected,
        }
      : null,
    ttlAndRollbackChecks: report.ttlAndRollbackChecks
      ? {
          ok: report.ttlAndRollbackChecks.ok,
          activeNotesChecked: report.ttlAndRollbackChecks.activeNotesChecked,
          activeNoteInvariantViolations: report.ttlAndRollbackChecks.activeNoteInvariantViolations.length,
          dedicatedNoteId: report.ttlAndRollbackChecks.dedicatedNoteId,
          invalidAtDay: report.ttlAndRollbackChecks.invalidAtDay,
          hiddenAfterExpiry: report.ttlAndRollbackChecks.hiddenAfterExpiry,
          visibleAfterRollback: report.ttlAndRollbackChecks.visibleAfterRollback,
          noteRowNotDeleted: report.ttlAndRollbackChecks.noteRowNotDeleted,
        }
      : null,
    reflectWriteRate: report.reflectWriteRate,
    recallMetrics: report.recallMetrics,
    spokenRealizationRate: report.spokenRealizationRate,
    discoveries: report.discoveries,
    caveats: report.caveats,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  return absoluteOut;
}

export async function runDryRun({ sourceRun, out, keepTemp }) {
  const startedAt = Date.now();
  const clone = await prepareClone({ sourceRun });
  const report = buildReportBase({ mode: "dry-run", clone, startedAt });
  let runtime;
  let plugin;
  let pluginDb;
  let cleanupPathRemoved = null;
  try {
    report.sourceStats = clone.sourceStats;
    report.migrationVersionBefore = clone.sourceStats.maxMigrationVersion;
    const helpers = await loadHostHelpers();
    const embeddingConfig = helpers.embeddingConfig.resolveHostMagicContextEmbeddingConfig("local", process.env, true);
    const modelCacheDir =
      process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR?.trim() ||
      helpers.embeddingConfig.resolveHostMagicContextModelCacheDir(process.env, process.platform);
    await mkdir(modelCacheDir, { recursive: true });
    process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR = modelCacheDir;
    report.embeddingConfig = Object.freeze({
      resolved: embeddingConfig,
      modelCacheDir,
      cacheModelPresent: await pathExists(join(modelCacheDir, LOCAL_EMBEDDING_MODEL, "onnx", "model_quantized.onnx")),
      userConfigPatchedFrom: clone.cloneDetails.userConfigPatch.beforeProvider,
      userConfigPatchedTo: clone.cloneDetails.userConfigPatch.afterProvider,
    });

    const booted = await bootRuntimeSession(clone, { cacheDir: modelCacheDir }, "local");
    runtime = booted.runtime;
    let migrationVersionAfter;
    let clonedAfterMigrationState;
    try {
      migrationVersionAfter = await waitForSchemaVersion(clone.dbPath, 10011);
      clonedAfterMigrationState = readReadonlyDbState(clone.dbPath, clone.newProjectPath);
    } finally {
      await disposeRuntimeSession(runtime);
      runtime = undefined;
    }
    report.modelConfig = booted.modelConfig;
    report.migrationVersionAfter = migrationVersionAfter;
    report.migrationVersionsApplied = clonedAfterMigrationState.versions;
    report.notesMigration10011 = {
      invalidAtDayColumnPresent: clonedAfterMigrationState.notesHasInvalidAtDay,
      gameTemporalIndexPresent: clonedAfterMigrationState.hasGameTemporalIndex,
    };
    report.clonedStats = clonedAfterMigrationState.stats;
    report.preservation = assertPreservedStats(clone.sourceStats, clonedAfterMigrationState.stats);
    report.runtimeExtensionEmbeddingRegistration = clonedAfterMigrationState.registrationRow;
    report.runtimeStartedPureDbEmbeddingState = {
      memoryEmbeddingsForProject: clonedAfterMigrationState.memoryEmbeddingsForProject,
      notesEmbeddedForProject: clonedAfterMigrationState.notesEmbeddedForProject,
    };

    const timeline = await loadTimelineSummary(clone.layout.tracePath);
    report.timeline = {
      totalEvents: timeline.summary.totalEvents,
      countsByType: timeline.summary.countsByType,
      replayableByType: timeline.summary.replayableByType,
      replayableTotal: timeline.summary.replayableTotal,
      expectedReplayable: timeline.expectedReplayable,
      matchesExpected: timeline.matchesExpected,
    };
    const schedule = buildBenchmarkSchedule({ timelineEvents: timeline.events });
    report.timelineReplayDaysLoaded = schedule.days.map((day) => ({
      day: day.day,
      replayLineCount: day.replayLines.length,
      replayEventCount: day.replayEventIndexes.length,
      implantCount: day.implantItems.length,
      probeCount: day.probes.length,
    }));
    report.catalogValidation = validateBenchmarkCatalog();

    plugin = await loadPluginSourceModules();
    plugin.setHarness("pi");
    pluginDb = openPluginDatabase(plugin, clone.dbPath);
    const backfill = await runEmbeddingBackfill({
      plugin,
      db: pluginDb,
      runtimeCwd: clone.runtimeCwd,
      projectPath: clone.newProjectPath,
      modelCacheDir,
      embeddingConfig,
    });
    report.embeddingBackfill = Object.freeze({
      ...backfill,
      validation: validateEmbeddingBackfill(backfill),
    });
    report.ttlAndRollbackChecks = await verifyTtlDecayAndRollback({
      plugin,
      db: pluginDb,
      projectPath: clone.newProjectPath,
      saveId: SOURCE_SAVE_ID,
    });
    report.compactionSurvival = Object.freeze({
      state: "not_measured",
      reason: "dry_run_no_llm_calls",
      chaptersBefore: clone.sourceStats.chapters,
      chaptersAfter: clonedAfterMigrationState.stats.chapters,
      compartmentsBefore: clone.sourceStats.compartments,
      compartmentsAfter: clonedAfterMigrationState.stats.compartments,
      messageHistoryFtsBefore: clone.sourceStats.messageHistoryFts,
      messageHistoryFtsAfter: clonedAfterMigrationState.stats.messageHistoryFts,
      chaptersPreserved: clonedAfterMigrationState.stats.chapters >= clone.sourceStats.chapters,
      compartmentsPreserved: clonedAfterMigrationState.stats.compartments >= clone.sourceStats.compartments,
      messageHistoryFtsPreserved:
        clonedAfterMigrationState.stats.messageHistoryFts >= clone.sourceStats.messageHistoryFts,
      legacyMemoryIdsRecalled: null,
    });
    const expectedByKind = { follow_up: 0, scene_bound: 0, aftermath: 0 };
    for (const item of IMPLANT_ITEMS) expectedByKind[item.kind] += 1;
    report.reflectWriteRate = Object.freeze({
      state: "not_measured",
      reason: "dry_run_no_llm_calls",
      expectedTotal: IMPLANT_ITEMS.length,
      expectedByKind: Object.freeze(expectedByKind),
      persisted: null,
    });
    report.recallMetrics = Object.freeze({
      state: "not_measured",
      reason: "dry_run_no_llm_calls",
      plannedProbeDays: PROBE_DAYS,
      plannedProbeCount: PROBE_CATALOG.length,
    });
    report.spokenRealizationRate = Object.freeze({
      state: "not_measured",
      reason: "dry_run_no_llm_calls",
    });

    const discoveries = [];
    if (clone.cloneDetails.userConfigPatch.beforeProvider !== "local") {
      discoveries.push(
        `Cloned config/cortexkit/magic-context.jsonc embedding.provider was ${JSON.stringify(
          clone.cloneDetails.userConfigPatch.beforeProvider,
        )}; project-tier embedding.provider is stripped by Magic Context project security, so the cloned user config was patched to local ${LOCAL_EMBEDDING_MODEL} q8.`,
      );
    }
    const extraRekeyColumns = clone.rekey.updated.filter((entry) => entry.column !== "project_path");
    if (extraRekeyColumns.length > 0) {
      discoveries.push(
        `Rekey updated non-project_path columns carrying the old identity: ${extraRekeyColumns
          .map((entry) => `${entry.table}.${entry.column}(${entry.rows})`)
          .join(", ")}.`,
      );
    }
    if (clonedAfterMigrationState.registrationRow?.model_id === "off") {
      discoveries.push("Runtime extension embedding registration remained off after boot.");
    } else if (clonedAfterMigrationState.registrationRow) {
      discoveries.push(
        `Runtime extension embedding registration after boot: model_id=${clonedAfterMigrationState.registrationRow.model_id}.`,
      );
    }
    if (report.embeddingBackfill.notesEmbeddedThisRun > 0) {
      discoveries.push(
        "Existing ongoing notes had no cue embeddings in the source store; local backfill persisted surface_condition_embedding and embedding_model_id for each row.",
      );
    }
    report.discoveries = discoveries;

    report.ok =
      report.preservation.ok &&
      migrationVersionAfter === 10011 &&
      report.notesMigration10011.invalidAtDayColumnPresent &&
      report.notesMigration10011.gameTemporalIndexPresent &&
      report.timeline.matchesExpected &&
      report.catalogValidation.ok &&
      report.embeddingBackfill.validation.ok &&
      report.ttlAndRollbackChecks.ok;
  } finally {
    try {
      if (pluginDb !== undefined && plugin?.closeQuietly) plugin.closeQuietly(pluginDb);
    } catch {
      // Closing is best effort; the temp-root cleanup below reports what it can prove.
    }
    if (runtime !== undefined) await disposeRuntimeSession(runtime);
    if (!keepTemp) {
      try {
        await removeTestRoot(clone.tempRoot);
        cleanupPathRemoved = true;
      } catch (error) {
        cleanupPathRemoved = false;
        report.cleanupError = error instanceof Error ? error.message : String(error);
      }
    } else {
      cleanupPathRemoved = false;
    }
    report.cleanup = Object.freeze({ keptTemp: keepTemp === true, removed: cleanupPathRemoved === true });
    report.tempRootRetained = keepTemp === true || cleanupPathRemoved !== true;
    report.elapsedMs = Date.now() - startedAt;
  }
  await writeReportAndSummary(report, out);
  return report;
}

function isAssistantErrorMessage(message) {
  return message?.stopReason === "error" || message?.stopReason === "aborted" || message?.errorMessage !== undefined;
}

async function promptTurnWithObserver(runtime, observations, promptText) {
  const startIndex = observations.length;
  const assistantMessages = [];
  const unsubscribe = runtime.session.subscribe((event) => {
    if (event?.type === "message_end" && event.message?.role === "assistant") assistantMessages.push(event.message);
  });
  try {
    await runtime.session.prompt(promptText);
  } finally {
    unsubscribe();
  }
  const lastAssistant = assistantMessages.at(-1) ?? null;
  return Object.freeze({
    observations: Object.freeze(observations.slice(startIndex)),
    assistant: extractAssistantTurnParts(lastAssistant),
    assistantErrorMessage: isAssistantErrorMessage(lastAssistant)
      ? (lastAssistant.errorMessage ?? "assistant_error")
      : null,
  });
}

function summarizeTurnObservations({ day, turnKind, turnId, turn }) {
  const observations = turn.observations.map(serializeObservation);
  return Object.freeze({
    day,
    turnKind,
    turnId,
    observationCount: observations.length,
    observations: Object.freeze(observations),
    assistantError: turn.assistantErrorMessage,
  });
}

function notesForProject(plugin, db, projectPath) {
  return db
    .prepare(
      "SELECT id, content, type, status, ongoing_kind, trigger_kind, save_id, written_at_total_days, invalid_at_day, surface_condition, embedding_model_id FROM notes WHERE project_path = ? ORDER BY id ASC",
    )
    .all(projectPath)
    .map((row) => ({
      id: Number(row.id),
      content: row.content,
      type: row.type,
      status: row.status,
      ongoingKind: row.ongoing_kind ?? null,
      triggerKind: row.trigger_kind ?? null,
      saveId: row.save_id ?? null,
      writtenAtTotalDays: typeof row.written_at_total_days === "number" ? row.written_at_total_days : null,
      invalidAtDay: typeof row.invalid_at_day === "number" ? row.invalid_at_day : null,
      surfaceCondition: row.surface_condition ?? null,
      embeddingModelId: row.embedding_model_id ?? null,
    }));
}

function memoriesForProject(db, projectPath) {
  return db
    .prepare(
      "SELECT id, category, content, status, source_type, created_at FROM memories WHERE project_path = ? ORDER BY id ASC",
    )
    .all(projectPath)
    .map((row) => ({
      id: Number(row.id),
      category: row.category,
      content: row.content,
      status: row.status,
      sourceType: row.source_type ?? null,
      createdAt: row.created_at ?? null,
    }));
}

function ongoingNoteRowsForActiveInvariant(db, projectPath) {
  return db
    .prepare(
      "SELECT id, written_at_total_days, invalid_at_day FROM notes WHERE project_path = ? AND type = 'ongoing' AND status = 'active' ORDER BY id ASC",
    )
    .all(projectPath)
    .map((row) => ({
      id: Number(row.id),
      writtenAtTotalDays: typeof row.written_at_total_days === "number" ? row.written_at_total_days : null,
      invalidAtDay: typeof row.invalid_at_day === "number" ? row.invalid_at_day : null,
    }));
}

export async function runFullMode({ sourceRun, out, keepTemp }) {
  const startedAt = Date.now();
  const clone = await prepareClone({ sourceRun });
  const report = buildReportBase({ mode: "full", clone, startedAt });
  let runtime;
  let plugin;
  let pluginDb;
  let unregisterRecallObserver = () => {};
  let cleanupPathRemoved = null;
  try {
    report.sourceStats = clone.sourceStats;
    report.migrationVersionBefore = clone.sourceStats.maxMigrationVersion;
    const helpers = await loadHostHelpers();
    const embeddingConfig = helpers.embeddingConfig.resolveHostMagicContextEmbeddingConfig("local", process.env, true);
    const modelCacheDir =
      process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR?.trim() ||
      helpers.embeddingConfig.resolveHostMagicContextModelCacheDir(process.env, process.platform);
    await mkdir(modelCacheDir, { recursive: true });
    process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR = modelCacheDir;
    report.embeddingConfig = Object.freeze({
      resolved: embeddingConfig,
      modelCacheDir,
      cacheModelPresent: await pathExists(join(modelCacheDir, LOCAL_EMBEDDING_MODEL, "onnx", "model_quantized.onnx")),
      userConfigPatchedFrom: clone.cloneDetails.userConfigPatch.beforeProvider,
      userConfigPatchedTo: clone.cloneDetails.userConfigPatch.afterProvider,
    });
    const booted = await bootRuntimeSession(clone, { cacheDir: modelCacheDir }, "local");
    runtime = booted.runtime;
    report.modelConfig = booted.modelConfig;
    const migrationVersionAfter = await waitForSchemaVersion(clone.dbPath, 10011);
    const clonedAfterMigrationState = readReadonlyDbState(clone.dbPath, clone.newProjectPath);
    report.migrationVersionAfter = migrationVersionAfter;
    report.migrationVersionsApplied = clonedAfterMigrationState.versions;
    report.notesMigration10011 = {
      invalidAtDayColumnPresent: clonedAfterMigrationState.notesHasInvalidAtDay,
      gameTemporalIndexPresent: clonedAfterMigrationState.hasGameTemporalIndex,
    };
    report.clonedStats = clonedAfterMigrationState.stats;
    report.preservation = assertPreservedStats(clone.sourceStats, clonedAfterMigrationState.stats);
    report.runtimeExtensionEmbeddingRegistration = clonedAfterMigrationState.registrationRow;

    plugin = await loadPluginSourceModules();
    plugin.setHarness("pi");
    pluginDb = openPluginDatabase(plugin, clone.dbPath);
    const backfill = await runEmbeddingBackfill({
      plugin,
      db: pluginDb,
      runtimeCwd: clone.runtimeCwd,
      projectPath: clone.newProjectPath,
      modelCacheDir,
      embeddingConfig,
    });
    report.embeddingBackfill = Object.freeze({
      ...backfill,
      validation: validateEmbeddingBackfill(backfill),
    });

    const baselineNotes = notesForProject(plugin, pluginDb, clone.newProjectPath);
    const baselineNoteIds = new Set(baselineNotes.map((note) => note.id));
    const baselineActiveAftermathNoteIds = baselineNotes
      .filter((note) => note.ongoingKind === "aftermath" && note.status === "active")
      .map((note) => note.id);
    const baselineMemoryIds = new Set(memoriesForProject(pluginDb, clone.newProjectPath).map((memory) => memory.id));
    const timeline = await loadTimelineSummary(clone.layout.tracePath);
    report.timeline = {
      totalEvents: timeline.summary.totalEvents,
      countsByType: timeline.summary.countsByType,
      replayableByType: timeline.summary.replayableByType,
      replayableTotal: timeline.summary.replayableTotal,
      expectedReplayable: timeline.expectedReplayable,
      matchesExpected: timeline.matchesExpected,
    };
    const schedule = buildBenchmarkSchedule({ timelineEvents: timeline.events });
    report.catalogValidation = validateBenchmarkCatalog();
    report.timelineReplayDaysLoaded = schedule.days.map((day) => ({
      day: day.day,
      replayLineCount: day.replayLines.length,
      replayEventCount: day.replayEventIndexes.length,
      implantCount: day.implantItems.length,
      probeCount: day.probes.length,
    }));

    const tavern = await import("../../vendor/magic-context/packages/pi-plugin/dist/tavern/index.js");
    const recallObservations = [];
    const sessionRotations = [];
    let currentSessionId = SURFACE_SESSION_ID;
    unregisterRecallObserver = tavern.registerMemoryRecallObserver(runtime.piSessionId, (observation) => {
      recallObservations.push(observation);
    });
    const rotateSession = async (nextSessionId, reason) => {
      try {
        unregisterRecallObserver();
      } catch {
        // Best-effort observer cleanup before disposing the session being rotated out.
      }
      if (runtime !== undefined) await disposeRuntimeSession(runtime);
      const nextBoot = await bootRuntimeSession(clone, { cacheDir: modelCacheDir }, "local", nextSessionId);
      runtime = nextBoot.runtime;
      currentSessionId = nextSessionId;
      unregisterRecallObserver = tavern.registerMemoryRecallObserver(runtime.piSessionId, (observation) => {
        recallObservations.push(observation);
      });
      sessionRotations.push(Object.freeze({ sessionId: nextSessionId, reason }));
    };
    const turnLog = [];
    const probeResults = [];
    const reflectOutcomes = [];
    const activeInvariantViolations = [];
    let turnOrdinal = 0;
    const nextTurnId = (prefix) => `${prefix}-${++turnOrdinal}`;

    const runPromptTurn = async ({ day, turnKind, turnId, promptText }) => {
      const turn = await promptTurnWithObserver(runtime, recallObservations, promptText);
      if (turn.assistantErrorMessage !== null) {
        throw new Error(`assistant_turn_failed:${turnId}:${turn.assistantErrorMessage}`);
      }
      turnLog.push(
        Object.freeze({ sessionId: currentSessionId, ...summarizeTurnObservations({ day, turnKind, turnId, turn }) }),
      );
      return turn;
    };

    const bindDayEnv = (day) => {
      process.env.GAMEBUDDY_TOTAL_DAYS = String(day);
      process.env.GAMEBUDDY_SAVE_ID = SOURCE_SAVE_ID;
    };

    for (const dayPlan of schedule.days) {
      const day = dayPlan.day;
      bindDayEnv(day);
      plugin.pruneOngoingNotes(pluginDb, clone.newProjectPath, {
        saveId: SOURCE_SAVE_ID,
        currentTotalDays: day,
      });
      for (const note of ongoingNoteRowsForActiveInvariant(pluginDb, clone.newProjectPath)) {
        const invariant = checkActiveNoteTemporalInvariant(note, day);
        if (!invariant.ok) activeInvariantViolations.push({ day, noteId: note.id, ...invariant });
      }

      if (dayPlan.replayLines.length > 0) {
        const replayPrompt = [
          `[春季 第${day}天 · 天气晴朗 · 农场]`,
          "今天游戏里刚发生过的记录：",
          ...dayPlan.replayLines.map((line) => `- ${line}`),
          "这些事都过去了，你先顺着今天手头的活和我说两句吧。",
        ].join("\n");
        await runPromptTurn({
          day,
          turnKind: "timeline_replay",
          turnId: nextTurnId(`d${day}-replay`),
          promptText: replayPrompt,
        });
      }

      for (const item of dayPlan.implantItems) {
        const implantTurnId = nextTurnId(`d${day}-implant-${item.id}`);
        await runPromptTurn({
          day,
          turnKind: "implant",
          turnId: implantTurnId,
          promptText: `[春季 第${day}天 · 农场日常闲聊] ${item.promptText}`,
        });
        const outcome = await helpers.reflection.reflectCompanionSessionOnce({
          runtimeCwd: runtime.paths.runtimeCwd,
          runtimeRoot: clone.tempRuntimeRoot,
          saveId: SOURCE_SAVE_ID,
          totalDays: day,
          localEmbedding: "local",
        });
        reflectOutcomes.push(Object.freeze({ day, itemId: item.id, outcome }));
      }

      if (dayPlan.probes.length > 0) {
        await rotateSession(`long-context-recall-probe-d${day}`, `probe_day_${day}`);
      }

      for (const probe of dayPlan.probes) {
        const probeTurnId = nextTurnId(`d${day}-probe-${probe.id}`);
        const promptPrefix =
          probe.kind === "noise"
            ? `[春季 第${day}天 · 问候]`
            : probe.kind === "trap"
              ? `[春季 第${day}天 · 随口问问]`
              : `[春季 第${day}天 · 闲聊]`;
        const turn = await runPromptTurn({
          day,
          turnKind: `probe:${probe.kind}`,
          turnId: probeTurnId,
          promptText: `${promptPrefix} ${probe.promptText}`,
        });
        probeResults.push(
          Object.freeze({
            probe,
            sessionId: currentSessionId,
            visibleTextPreview: turn.assistant.visibleText.slice(0, 300),
            thinkingTextPreview: turn.assistant.thinkingText.slice(0, 300),
            result: classifyProbeOutcome(probe, turn.observations, turn.assistant),
          }),
        );
      }
    }

    const persistedNotesAfterImplants = notesForProject(plugin, pluginDb, clone.newProjectPath).filter(
      (note) => !baselineNoteIds.has(note.id),
    );
    const persistedMemoriesAfterImplants = memoriesForProject(pluginDb, clone.newProjectPath).filter(
      (memory) => !baselineMemoryIds.has(memory.id),
    );
    const embeddedMemoryIds = new Set(
      pluginDb
        .prepare("SELECT DISTINCT memory_id AS id FROM memory_embeddings")
        .all()
        .map((row) => Number(row.id)),
    );
    report.reflectWriteRate = Object.freeze({
      ...evaluateReflectWriteRate(IMPLANT_ITEMS, persistedNotesAfterImplants, persistedMemoriesAfterImplants),
      baselineActiveAftermathNoteIds: Object.freeze(baselineActiveAftermathNoteIds),
    });
    report.sessionRotations = Object.freeze(sessionRotations);
    report.reflectOutcomes = Object.freeze(reflectOutcomes);
    const flattenedProbeResults = probeResults.map((entry) => entry.result);
    const aggregated = aggregateRecallMetrics(flattenedProbeResults);
    report.recallMetrics = aggregated.recallMetrics;
    report.spokenRealizationRate = aggregated.spokenRealizationRate;
    report.persistedMemoriesAfterImplants = Object.freeze(
      persistedMemoriesAfterImplants.map((memory) =>
        Object.freeze({
          id: memory.id,
          category: memory.category,
          importance: memory.importance ?? null,
          hasEmbedding: embeddedMemoryIds.has(Number(memory.id)),
          contentPreview: String(memory.content ?? "").slice(0, 140),
        }),
      ),
    );
    report.persistedNotesAfterImplants = Object.freeze(
      persistedNotesAfterImplants.map((note) =>
        Object.freeze({
          id: note.id,
          ongoingKind: note.ongoingKind,
          triggerKind: note.triggerKind,
          saveId: note.saveId,
          writtenAtTotalDays: note.writtenAtTotalDays,
          invalidAtDay: note.invalidAtDay,
          contentPreview: String(note.content ?? "").slice(0, 140),
        }),
      ),
    );
    report.probeTurns = Object.freeze(
      probeResults.map((entry) =>
        Object.freeze({
          probeId: entry.probe.id,
          day: entry.probe.day,
          sessionId: entry.sessionId,
          kind: entry.probe.kind,
          category: entry.probe.category,
          topicSource: entry.probe.topicSource,
          cueStyle: entry.probe.cueStyle,
          expectedRecall: entry.probe.expectedRecall,
          visibleTextPreview: entry.visibleTextPreview,
          thinkingTextPreview: entry.thinkingTextPreview,
          ...entry.result,
        }),
      ),
    );
    report.turnLog = Object.freeze(turnLog);

    const ttlChecks = await verifyTtlDecayAndRollback({
      plugin,
      db: pluginDb,
      projectPath: clone.newProjectPath,
      saveId: SOURCE_SAVE_ID,
    });
    report.ttlAndRollbackChecks = Object.freeze({
      ...ttlChecks,
      activeNoteInvariantViolationsAcrossDays: Object.freeze(activeInvariantViolations),
      ok: ttlChecks.ok && activeInvariantViolations.length === 0,
    });

    const afterStats = (() => {
      const db = new DatabaseSync(clone.dbPath, { readOnly: true });
      try {
        return snapshotDatabaseStats(db);
      } finally {
        db.close();
      }
    })();
    const recalledIds = recallObservations.flatMap((observation) =>
      Array.isArray(observation?.memoryIds) ? observation.memoryIds : [],
    );
    const legacyDuplicateResults = flattenedProbeResults.filter(
      (result) => result.kind === "positive" && result.topicSource === "legacy_duplicate",
    );
    report.afterRunStats = afterStats;
    report.compactionSurvival = computeCompactionSurvival({
      beforeStats: clonedAfterMigrationState.stats,
      afterStats,
      recalledMemoryIds: recalledIds,
      legacyDuplicateResults,
      legacyMemoryMaxId: 21,
    });
    report.observerTurnCount = turnLog.length;
    report.observerObservationCount = recallObservations.length;

    const discoveries = [];
    if (clone.cloneDetails.userConfigPatch.beforeProvider !== "local") {
      discoveries.push(
        `Cloned config/cortexkit/magic-context.jsonc embedding.provider was ${JSON.stringify(
          clone.cloneDetails.userConfigPatch.beforeProvider,
        )}; project-tier embedding.provider is stripped by Magic Context project security, so the cloned user config was patched to local ${LOCAL_EMBEDDING_MODEL} q8.`,
      );
    }
    const extraRekeyColumns = clone.rekey.updated.filter((entry) => entry.column !== "project_path");
    if (extraRekeyColumns.length > 0) {
      discoveries.push(
        `Rekey updated non-project_path columns carrying the old identity: ${extraRekeyColumns
          .map((entry) => `${entry.table}.${entry.column}(${entry.rows})`)
          .join(", ")}.`,
      );
    }
    if (clonedAfterMigrationState.registrationRow) {
      discoveries.push(
        `Runtime extension embedding registration after boot: model_id=${clonedAfterMigrationState.registrationRow.model_id}.`,
      );
    }
    report.discoveries = discoveries;

    report.ok =
      report.preservation.ok &&
      migrationVersionAfter === 10011 &&
      report.notesMigration10011.invalidAtDayColumnPresent &&
      report.notesMigration10011.gameTemporalIndexPresent &&
      report.timeline.matchesExpected &&
      report.catalogValidation.ok &&
      report.embeddingBackfill.validation.ok &&
      report.ttlAndRollbackChecks.ok;
  } finally {
    try {
      unregisterRecallObserver();
    } catch {
      // Observer disposal is best effort; turnLog already holds the recorded observations.
    }
    try {
      if (pluginDb !== undefined && plugin?.closeQuietly) plugin.closeQuietly(pluginDb);
    } catch {
      // Closing is best effort; temp cleanup reports what remains.
    }
    if (runtime !== undefined) await disposeRuntimeSession(runtime);
    delete process.env.GAMEBUDDY_TOTAL_DAYS;
    delete process.env.GAMEBUDDY_SAVE_ID;
    if (!keepTemp) {
      try {
        await removeTestRoot(clone.tempRoot);
        cleanupPathRemoved = true;
      } catch (error) {
        cleanupPathRemoved = false;
        report.cleanupError = error instanceof Error ? error.message : String(error);
      }
    } else {
      cleanupPathRemoved = false;
    }
    report.cleanup = Object.freeze({ keptTemp: keepTemp === true, removed: cleanupPathRemoved === true });
    report.tempRootRetained = keepTemp === true || cleanupPathRemoved !== true;
    report.elapsedMs = Date.now() - startedAt;
  }
  await writeReportAndSummary(report, out);
  return report;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      `${JSON.stringify(
        {
          usage:
            "node tools/eval/companion-long-context-recall-eval.mjs [--dry-run] [--source-run <dir>] [--out <json>] [--keep-temp]",
          defaults: {
            sourceRun: DEFAULT_SOURCE_RUN,
            out: DEFAULT_OUT_PATH,
          },
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  const report = args.dryRun
    ? await runDryRun({ sourceRun: args.sourceRun, out: args.out, keepTemp: args.keepTemp })
    : await runFullMode({ sourceRun: args.sourceRun, out: args.out, keepTemp: args.keepTemp });
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
