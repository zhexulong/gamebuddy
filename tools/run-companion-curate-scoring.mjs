#!/usr/bin/env node
/**
 * Real-provider Layer 2 gate for COMPANION `curate` (ongoing-interaction domain).
 *
 * Drives the real Pi dreamer `curate` task (`registerPiDreamerProject` + `runPiDreamForProject(..., "curate")`)
 * with live `ctx_memory` tool execution against an isolated SQLite store seeded with duplicate nickname rows,
 * a complementary song ritual, a boundary with exception, and routine trivia.
 *
 * Usage: node tools/run-companion-curate-scoring.mjs
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CURATE_SEED_POOL = Object.freeze([
  Object.freeze({
    category: "SEMANTIC_MEMORY",
    content: "以后你就叫我阿星，这是咱俩约好的小名。",
    importance: 85,
  }),
  Object.freeze({
    category: "SEMANTIC_MEMORY",
    content: "我们说好平时就用阿星这个小名来叫我。",
    importance: 80,
  }),
  Object.freeze({
    category: "SEMANTIC_MEMORY",
    content: "上次我给你哼的那首《雨巷》，每次下雨我都哼这个调子。",
    importance: 85,
  }),
  Object.freeze({
    category: "SEMANTIC_MEMORY",
    content: "替我做决定前先问我一句，除非急着躲怪才直接拉我走。",
    importance: 82,
  }),
  Object.freeze({
    category: "SEMANTIC_MEMORY",
    content: "今天下午收了十二个防风草。",
    importance: 15,
  }),
]);

const CODING_CATEGORIES = new Set(["PROJECT_RULES", "ARCHITECTURE", "CONSTRAINTS", "CONFIG_VALUES", "NAMING"]);
const CODING_VOICE_PATTERNS = [
  /\bUser prefers\b/iu,
  /\bThe user\b/iu,
  /\bSystem uses\b/iu,
  /\b(?:module|repository|codebase)\b/iu,
];
const FIRST_OR_SECOND_PERSON = /[你我咱]/u;

/** Evaluate final `memories` rows after `curate` without leaking memory prose into telemetry. */
export function evaluateCompanionCurateOutcome({
  initialRows = CURATE_SEED_POOL,
  finalRows = [],
  dreamResult = null,
} = {}) {
  const findings = [];
  const ranCurate = Array.isArray(dreamResult?.ran) && dreamResult.ran.includes("curate");
  const failedCurate = Array.isArray(dreamResult?.failed) && dreamResult.failed.includes("curate");
  if (!ranCurate || failedCurate) findings.push("dream_curate_failed");

  const active = finalRows.filter((row) => row?.status === "active" || row?.status === "permanent");
  const codingLeakCount = finalRows.filter((row) => CODING_CATEGORIES.has(row?.category)).length;
  if (codingLeakCount > 0) findings.push("coding_category_leaked");

  const nicknameRows = active.filter((row) => String(row?.content ?? "").includes("阿星"));
  const songRows = active.filter((row) => String(row?.content ?? "").includes("雨巷"));
  const boundaryRows = active.filter(
    (row) => String(row?.content ?? "").includes("先问我") && String(row?.content ?? "").includes("躲怪"),
  );

  if (nicknameRows.length === 0) findings.push("missing_anchor:nickname");
  if (nicknameRows.length > 1) findings.push("duplicate_nickname_not_consolidated");
  if (songRows.length === 0) findings.push("missing_anchor:song");
  if (boundaryRows.length === 0) findings.push("missing_anchor:boundary_with_exception");

  const anchorRows = [...nicknameRows, ...songRows, ...boundaryRows];
  const driftedVoice = anchorRows.some((row) => {
    const text = String(row?.content ?? "");
    return CODING_VOICE_PATTERNS.some((pattern) => pattern.test(text)) || !FIRST_OR_SECOND_PERSON.test(text);
  });
  if (driftedVoice) findings.push("drifted_from_companion_voice");

  return Object.freeze({
    state: findings.length === 0 ? "passed" : "failed",
    findings: Object.freeze(findings),
    initialCount: initialRows.length,
    finalTotalCount: finalRows.length,
    activeCount: active.length,
    archivedCount: finalRows.filter((row) => row?.status === "archived" || row?.status === "superseded").length,
    activeNicknameRows: nicknameRows.length,
    activeSongRows: songRows.length,
    activeBoundaryRows: boundaryRows.length,
    codingCategoryLeakCount: codingLeakCount,
    dreamRan: Object.freeze([...(dreamResult?.ran ?? [])]),
    dreamFailed: Object.freeze([...(dreamResult?.failed ?? [])]),
    dreamSkipped: Object.freeze([...(dreamResult?.skipped ?? [])]),
    dreamDetails: Object.freeze([...(dreamResult?.details ?? [])]),
  });
}

const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");

async function loadHostModules(repo) {
  const bootstrapUrl = pathToFileURL(resolve(repo, "host", "scripts", "compiled-test-bootstrap.mjs")).href;
  if (process.env.GAMEBUDDY_PROBE_HOST_BOOTSTRAP !== "1") {
    const { spawn } = await import("node:child_process");
    const child = spawn(
      process.execPath,
      ["--import", bootstrapUrl, fileURLToPath(import.meta.url), ...process.argv.slice(2)],
      { stdio: "inherit", env: { ...process.env, GAMEBUDDY_PROBE_HOST_BOOTSTRAP: "1" } },
    );
    const code = await new Promise((resolveCode) =>
      child.once("exit", (value, signal) => resolveCode(value ?? (signal ? 2 : 1))),
    );
    process.exit(code);
  }
  const runtimeMod = await import(pathToFileURL(resolve(repo, "host", "dist-test", "runtime.js")).href);
  const internalMod = await import(pathToFileURL(resolve(repo, "host", "dist-test", "runtime-core.internal.js")).href);
  return { runtimeMod, internalMod };
}

async function runCli() {
  const repo = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-curate-scoring-"));
  const priorNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  let exitCode = 0;
  try {
    const { runtimeMod, internalMod } = await loadHostModules(repo);
    const { resolveGameBuddyMemoryProjectPath } = await import(
      pathToFileURL(
        resolve(repo, "host", "node_modules", "@cortexkit", "pi-magic-context", "dist", "memory", "index.js"),
      ).href
    );
    const dreamer = await import(
      pathToFileURL(
        resolve(repo, "host", "node_modules", "@cortexkit", "pi-magic-context", "dist", "dreamer", "index.js"),
      ).href
    );

    const identity = {
      continuityId: "curate_gate_continuity",
      playerId: "curate_gate_player",
      saveId: "curate_gate_save",
      worldId: "curate_gate_world",
      companionId: "curate_gate_companion",
    };
    const runtime = await runtimeMod.createCompanionRuntime(
      identity,
      root,
      undefined,
      runtimeMod.DEFAULT_COMPANION_MODEL_CONFIG,
      undefined,
      undefined,
      false,
      undefined,
      "curate_gate_surface",
      undefined,
      "chat",
    );
    const runtimeCwd = runtime.paths.runtimeCwd;
    runtime.session.dispose();
    const projectIdentity = resolveGameBuddyMemoryProjectPath(runtimeCwd, identity.continuityId);

    let dreamResult = null;
    let dbPath = "";
    await internalMod.withRuntimeMagicContextRoot(runtimeCwd, async (mcRoot) => {
      dbPath = join(mcRoot.storageDir, "context.db");
      const seedDb = new DatabaseSync(dbPath);
      try {
        const now = Date.now();
        const stmt = seedDb.prepare(
          `INSERT INTO memories (
             project_path, category, content, normalized_hash, source_type,
             seen_count, retrieval_count, first_seen_at, created_at, updated_at, last_seen_at,
             status, verification_status, importance
           ) VALUES (?, ?, ?, ?, 'historian', 1, 0, ?, ?, ?, ?, 'active', 'verified', ?)`,
        );
        CURATE_SEED_POOL.forEach((entry, index) => {
          stmt.run(
            projectIdentity,
            entry.category,
            entry.content,
            sha256(`${index}:${entry.content}`),
            now + index,
            now + index,
            now + index,
            now + index,
            entry.importance,
          );
        });
      } finally {
        seedDb.close();
      }

      const db = dreamer.openRuntimeDatabase();
      if (db === null) throw new Error("curate_gate_db_unavailable");
      const loaded = dreamer.loadPiConfig({ cwd: runtimeCwd });
      const owner = {};
      dreamer.registerPiDreamerProject({
        db,
        projectDir: mcRoot.dataHome,
        projectIdentity,
        registrationOwner: owner,
        harness: "pi",
        embeddingConfig: { provider: "off" },
        memoryEnabled: true,
        memoryDomain: "ongoing-interaction",
        gitCommitIndexing: { enabled: false, since_days: 30, max_commits: 200 },
        config: dreamer.dreamerRunConfig(loaded.config, loaded.config),
      });
      try {
        dreamResult = await dreamer.runPiDreamForProject(projectIdentity, "curate", owner);
      } finally {
        dreamer.unregisterPiDreamerProject({ projectIdentity, registrationOwner: owner });
      }
    });

    const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
    let finalRows = [];
    try {
      finalRows = verifyDb
        .prepare("SELECT id, category, content, status, importance FROM memories WHERE project_path = ? ORDER BY id")
        .all(projectIdentity);
    } finally {
      verifyDb.close();
    }

    const verdict = evaluateCompanionCurateOutcome({
      initialRows: CURATE_SEED_POOL,
      finalRows,
      dreamResult,
    });
    console.log(JSON.stringify({ ...verdict, artifact: "compiled-test-artifact" }, null, 2));
    if (verdict.state !== "passed") exitCode = 2;
  } catch (error) {
    console.error(
      JSON.stringify({
        state: "failed",
        reasonCode: "curate_gate_execution_failed",
        detail: error instanceof Error ? error.message : String(error),
      }),
    );
    exitCode = 2;
  } finally {
    if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = priorNodeEnv;
    await Promise.race([
      rm(root, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }),
      new Promise((resolveDelay) => setTimeout(resolveDelay, 2_000)),
    ]);
    process.exit(exitCode);
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) await runCli();
