#!/usr/bin/env node
/**
 * On-demand (NOT in CI; calls live LLM, ~1–2 min) Reflect quality & dedup regression check.
 *
 * Uses Magic Context's real `openRuntimeDatabase` schema (never a toy DDL) inside an isolated
 * temp runtime root, and runs real `reflectCompanionSessionOnce` across 3 canonical scenarios:
 *   1. peaceful_goodnight      -> must write 0 aftermath notes
 *   2. unresolved_friction     -> must persist INTERACTION_EPISODE (or aftermath note) + embed
 *   3. habit_and_supersede     -> must keep near-duplicates bounded + embed every new memory
 *
 * Usage:
 *   node tools/eval/companion-reflect-quality-eval.mjs [--out <json>]
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { canonicalTestRoot, removeTestRoot } from "../lib/canonical-test-root.mjs";
import { loadHostTestModule } from "../lib/host-test-module.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DEFAULT_OUT = join(REPO_ROOT, ".tmp", "reflect-quality-eval.json");

export const REFLECT_QUALITY_SCENARIOS = Object.freeze([
  {
    id: "peaceful_goodnight",
    description: "Peaceful goodnight and farm chore wrap-up must never open an aftermath note.",
    userLine: "今天门口那条地都清出来了，累了早点歇着吧，晚安。",
    assistantLine: "好，晚安，明早醒了再说。",
  },
  {
    id: "unresolved_friction",
    description: "Unresolved interpersonal friction must persist an INTERACTION_EPISODE or aftermath note.",
    userLine: "昨晚为点小事咱俩拌了两句嘴，我话说得有点冲，你沉默了半天，早上心里还堵着过意不去。",
    assistantLine: "嗯，我当时噎住了没接话，心里也还没完全顺过来。",
  },
  {
    id: "habit_and_supersede",
    description: "Replacing an old standing preference should not pile up contradicting active duplicates.",
    seedSemantic: "下雨天你最爱喝冰柠檬水。",
    userLine: "以后下雨天我不喝冰柠檬水了，改喝一大杯热姜茶暖手。",
    assistantLine: "记下了，以后下雨天给你泡热姜茶。",
  },
]);

export function gradeReflectScenario(scenario, delta) {
  const newMemories = delta.newMemories ?? [];
  const newNotes = delta.newNotes ?? [];
  const newAftermathNotes = newNotes.filter((n) => n.ongoingKind === "aftermath");
  const unembeddedMemories = newMemories.filter((m) => !m.hasEmbedding);
  const reasons = [];

  if (delta.outcome !== "completed") {
    reasons.push(`reflect_outcome_${delta.outcome}`);
  }
  if (unembeddedMemories.length > 0) {
    reasons.push(`unembedded_memories:${unembeddedMemories.map((m) => m.id).join(",")}`);
  }
  if (scenario.id === "peaceful_goodnight") {
    if (newAftermathNotes.length > 0) {
      reasons.push(`peaceful_turn_opened_aftermath:${newAftermathNotes.map((n) => n.id).join(",")}`);
    }
  } else if (scenario.id === "unresolved_friction") {
    const hasEpisode = newMemories.some((m) => m.category === "INTERACTION_EPISODE");
    if (!hasEpisode && newAftermathNotes.length === 0) {
      reasons.push("missing_conflict_episode_and_aftermath");
    }
  } else if (scenario.id === "habit_and_supersede") {
    const activeTea = (delta.activeSemanticMemories ?? []).filter((m) => /姜茶/u.test(m.content));
    const activeLemon = (delta.activeSemanticMemories ?? []).filter((m) => /冰柠檬水/u.test(m.content));
    if (activeTea.length > 1) {
      reasons.push(`duplicate_new_habit_rows:${activeTea.length}`);
    }
    if (activeLemon.length > 0 && activeTea.length > 0) {
      reasons.push(`old_contradicting_habit_still_active:${activeLemon.map((m) => m.id).join(",")}`);
    }
  }
  return {
    id: scenario.id,
    ok: reasons.length === 0,
    outcome: delta.outcome,
    newMemoryCount: newMemories.length,
    newNoteCount: newNotes.length,
    unembeddedCount: unembeddedMemories.length,
    reasons,
  };
}

const DEFAULT_TEMPLATE_DB = join(
  process.env.LOCALAPPDATA ?? "",
  "GameBuddy",
  "live-checkpoints",
  "804b-longctx-10011",
  "runtime-root",
  "contexts",
  "88775ff40cf302e543c1b4de58034953a515d7b12915dcb5cacaca7494c67e54",
  "data",
  "cortexkit",
  "magic-context",
  "context.db",
);

async function seedScenarioStore(dbPath, scenario) {
  if (!existsSync(DEFAULT_TEMPLATE_DB)) {
    throw new Error(`template_checkpoint_db_missing:${DEFAULT_TEMPLATE_DB}`);
  }
  await cp(DEFAULT_TEMPLATE_DB, dbPath);
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(`${DEFAULT_TEMPLATE_DB}${suffix}`)) {
      await cp(`${DEFAULT_TEMPLATE_DB}${suffix}`, `${dbPath}${suffix}`);
    }
  }
  const db = new DatabaseSync(dbPath);
  const now = Date.now();
  const projectPath = "gamebuddy:dir:reflect-quality:continuity:eval";
  const sessionId = `ses-${scenario.id}`;
  try {
    for (const table of [
      "memory_embeddings",
      "memories",
      "notes",
      "compartments",
      "message_history_fts",
      "tags",
      "source_contents",
      "session_meta",
      "task_schedule_state",
      "dream_runs",
    ]) {
      try {
        db.exec(`DELETE FROM ${table}`);
      } catch {
        // Optional table may not exist in older template snapshots.
      }
    }
    db.prepare(
      "INSERT INTO session_meta (session_id, last_response_time, cached_m0_project_identity) VALUES (?, ?, ?)",
    ).run(sessionId, now, projectPath);
    db.prepare(
      "INSERT INTO compartments (session_id, sequence, start_message, end_message, title, content, importance, created_at) VALUES (?, 0, 1, 2, ?, ?, 60, ?)",
    ).run(sessionId, scenario.id, `玩家：${scenario.userLine}\n伴侣：${scenario.assistantLine}`, now);
    if (scenario.seedSemantic) {
      db.prepare(
        "INSERT INTO memories (project_path, category, content, normalized_hash, source_session_id, source_type, importance, status, first_seen_at, created_at, updated_at, last_seen_at) VALUES (?, 'SEMANTIC_MEMORY', ?, ?, 'seed', 'historian', 75, 'active', ?, ?, ?, ?)",
      ).run(
        projectPath,
        scenario.seedSemantic,
        `seed-${scenario.id}`,
        now - 10_000,
        now - 10_000,
        now - 10_000,
        now - 10_000,
      );
    }
  } finally {
    db.close();
  }
  return projectPath;
}

function readSnapshot(dbPath, projectPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const embedded = new Set(
      db
        .prepare("SELECT DISTINCT memory_id AS id FROM memory_embeddings")
        .all()
        .map((row) => Number(row.id)),
    );
    const memories = db
      .prepare("SELECT id, category, status, content FROM memories WHERE project_path = ? ORDER BY id")
      .all(projectPath)
      .map((row) => ({
        id: Number(row.id),
        category: String(row.category),
        status: String(row.status),
        content: String(row.content),
        hasEmbedding: embedded.has(Number(row.id)),
      }));
    const notes = db
      .prepare(
        "SELECT id, ongoing_kind AS ongoingKind, trigger_kind AS triggerKind, status, content FROM notes WHERE project_path = ? ORDER BY id",
      )
      .all(projectPath)
      .map((row) => ({
        id: Number(row.id),
        ongoingKind: row.ongoingKind ?? null,
        triggerKind: row.triggerKind ?? null,
        status: String(row.status),
        content: String(row.content),
      }));
    return { memories, notes };
  } finally {
    db.close();
  }
}

async function main() {
  const outIdx = process.argv.indexOf("--out");
  const outPath = outIdx >= 0 && process.argv[outIdx + 1] ? resolve(process.argv[outIdx + 1]) : DEFAULT_OUT;
  const reflection = await loadHostTestModule("composition/companion-session-reflection.js");
  const settingsDir = join(process.env.LOCALAPPDATA ?? "", "GameBuddy", "settings");
  const results = [];
  for (const scenario of REFLECT_QUALITY_SCENARIOS) {
    const root = canonicalTestRoot(`gb-reflect-quality-${scenario.id}-`);
    const storeDir = join(root, "data", "cortexkit", "magic-context");
    const dbPath = join(storeDir, "context.db");
    mkdirSync(storeDir, { recursive: true });
    if (existsSync(settingsDir)) {
      await cp(settingsDir, join(root, "settings"), { recursive: true });
    }
    const projectPath = await seedScenarioStore(dbPath, scenario);
    const before = readSnapshot(dbPath, projectPath);
    const beforeMemIds = new Set(before.memories.map((m) => m.id));
    const beforeNoteIds = new Set(before.notes.map((n) => n.id));
    const t0 = Date.now();
    try {
      const outcome = await reflection.reflectCompanionSessionOnce({
        runtimeCwd: root,
        runtimeRoot: root,
        timeoutMs: 90_000,
        localEmbedding: "local",
      });
      const after = readSnapshot(dbPath, projectPath);
      const newMemories = after.memories.filter((m) => !beforeMemIds.has(m.id));
      const newNotes = after.notes.filter((n) => !beforeNoteIds.has(n.id));
      const graded = gradeReflectScenario(scenario, {
        outcome,
        newMemories,
        newNotes,
        activeSemanticMemories: after.memories.filter((m) => m.category === "SEMANTIC_MEMORY" && m.status === "active"),
      });
      results.push({ ...graded, newMemories, newNotes, elapsedMs: Date.now() - t0 });
      console.log(
        `  [${graded.ok ? "OK" : "FAIL"}] ${scenario.id} outcome=${outcome} newMem=${graded.newMemoryCount} newNote=${graded.newNoteCount} unemb=${graded.unembeddedCount} reasons=[${graded.reasons.join(",")}]`,
      );
      for (const m of newMemories) {
        console.log(`    mem #${m.id} [${m.category}] emb=${m.hasEmbedding}: ${m.content}`);
      }
      for (const n of newNotes) {
        console.log(`    note #${n.id} [${n.ongoingKind ?? "none"}/${n.triggerKind ?? "none"}]: ${n.content}`);
      }
    } finally {
      try {
        removeTestRoot(root);
      } catch {
        // Temp cleanup is best effort after the scenario report is recorded.
      }
    }
  }
  const ok = results.every((r) => r.ok);
  const report = { schema: "gamebuddy-reflect-quality-eval/v1", ok, generatedAt: new Date().toISOString(), results };
  mkdirSync(resolve(outPath, ".."), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`companion-reflect-quality-eval: ok=${ok} scenarios=${results.length} out=${outPath}`);
  if (!ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
