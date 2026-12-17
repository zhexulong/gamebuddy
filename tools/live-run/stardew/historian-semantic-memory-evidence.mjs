/**
 * Read the Historian's own promotion evidence for the H3b four-day probe from the run's `context.db`.
 *
 * The probe needs to tell apart a THIRD memory path from the original chat history FTS5 fallback: a durable
 * `SEMANTIC_MEMORY` row minted with `source_type = 'historian'` after a `historian_runs` success that promoted facts,
 * matched by id in the Day 4 `<memory-recall>` attribution. This reader returns ids, counts and matched groups only;
 * the memory content never leaves SQLite.
 */
import { DatabaseSync } from "node:sqlite";

import { resolveLedgerScope } from "../../lib/memory-cache-ledger.mjs";

const noEvidence = (reason) =>
  Object.freeze({
    state: "not_measured",
    reason,
    historianRuns: null,
    historianSuccessRuns: null,
    historianFailedRuns: null,
    factsEmitted: null,
    factsPromoted: null,
    historianSemanticRows: null,
    agentSemanticRows: null,
    habitMemoryIds: Object.freeze([]),
    spatialMemoryIds: Object.freeze([]),
    agentHabitMemoryIds: Object.freeze([]),
    agentSpatialMemoryIds: Object.freeze([]),
    visibleMemoryIds: Object.freeze([]),
    m0DeliveredHabit: false,
    m0DeliveredSpatial: false,
  });

function promotedOf(row) {
  if (typeof row?.facts_promoted === "number" && Number.isFinite(row.facts_promoted))
    return Math.max(0, Math.trunc(row.facts_promoted));
  try {
    const parsed = JSON.parse(String(row?.facts_by_category_json ?? ""));
    return typeof parsed?.facts_promoted === "number" && Number.isFinite(parsed.facts_promoted)
      ? Math.max(0, Math.trunc(parsed.facts_promoted))
      : 0;
  } catch {
    return 0;
  }
}

function matchesGroups(text, groups) {
  const lowered = String(text ?? "").toLowerCase();
  if (!Array.isArray(groups) || groups.length === 0) return false;
  return groups.every((words) =>
    (Array.isArray(words) ? words : [])
      .map((word) => String(word).toLowerCase())
      .filter((word) => word.length > 0)
      .some((word) => lowered.includes(word)),
  );
}

export function readHistorianSemanticMemoryEvidence({
  contextDbPath = null,
  continuityId = null,
  sessionId = null,
  sessionIds = [],
  habitGroups = [],
  spatialGroups = [],
} = {}) {
  if (typeof contextDbPath !== "string" || contextDbPath.length === 0) return noEvidence("context_db_absent");
  let database;
  try {
    database = new DatabaseSync(contextDbPath, { readOnly: true });
  } catch {
    return noEvidence("context_db_unreadable");
  }
  try {
    const scope = resolveLedgerScope({ db: database, sessionId, projectPath: null, continuityId });
    if (scope.kind === "undetermined" || typeof scope.projectPath !== "string")
      return noEvidence(`project_scope_undetermined:${String(scope.reason ?? "unknown")}`);
    const rows = database
      .prepare("SELECT id, category, source_type, status, content FROM memories WHERE project_path = ? ORDER BY id")
      .all(scope.projectPath);
    const activeSemanticRows = rows.filter(
      (row) =>
        row?.category === "SEMANTIC_MEMORY" &&
        (row?.status === undefined || row?.status === null || row?.status === "active"),
    );
    const historianRows = activeSemanticRows.filter((row) => row?.source_type === "historian");
    const agentRows = activeSemanticRows.filter((row) => row?.source_type === "agent");
    const durableRows = [...historianRows, ...agentRows];
    const habitMemoryIds = [];
    const spatialMemoryIds = [];
    const agentHabitMemoryIds = [];
    const agentSpatialMemoryIds = [];
    for (const row of durableRows) {
      const habit = matchesGroups(row.content, habitGroups);
      const spatial = matchesGroups(row.content, spatialGroups);
      if (habit) habitMemoryIds.push(row.id);
      if (spatial) spatialMemoryIds.push(row.id);
      if (row.source_type === "agent") {
        if (habit) agentHabitMemoryIds.push(row.id);
        if (spatial) agentSpatialMemoryIds.push(row.id);
      }
    }
    let visibleMemoryIds = [];
    if (typeof sessionId === "string" && sessionId.length > 0) {
      try {
        const meta = database.prepare("SELECT memory_block_ids FROM session_meta WHERE session_id = ?").get(sessionId);
        const parsed = JSON.parse(String(meta?.memory_block_ids ?? "[]"));
        if (Array.isArray(parsed)) visibleMemoryIds = parsed.map((id) => String(id));
      } catch {
        visibleMemoryIds = [];
      }
    }
    const m0DeliveredHabit = habitMemoryIds.some((id) => visibleMemoryIds.includes(String(id)));
    const m0DeliveredSpatial = spatialMemoryIds.some((id) => visibleMemoryIds.includes(String(id)));
    const sessions = [...new Set([sessionId, ...(Array.isArray(sessionIds) ? sessionIds : [])])].filter(
      (id) => typeof id === "string" && id.length > 0,
    );
    let runRows = [];
    if (sessions.length > 0) {
      runRows = database
        .prepare(
          `SELECT session_id, status, failure_reason, facts_emitted, facts_by_category_json
           FROM historian_runs WHERE session_id IN (${sessions.map(() => "?").join(",")}) ORDER BY id`,
        )
        .all(...sessions);
    }
    const successRows = runRows.filter((row) => row?.status === "success");
    return Object.freeze({
      state: "measured",
      reason: null,
      scope: Object.freeze({ projectPath: scope.projectPath, kind: scope.kind }),
      memoriesExamined: rows.length,
      historianRowsExamined: historianRows.length,
      historianRuns: runRows.length,
      historianSuccessRuns: successRows.length,
      historianFailedRuns: runRows.filter((row) => row?.status === "failed").length,
      factsEmitted: successRows.reduce(
        (sum, row) => sum + (typeof row?.facts_emitted === "number" ? Math.max(0, Math.trunc(row.facts_emitted)) : 0),
        0,
      ),
      factsPromoted: successRows.reduce((sum, row) => sum + promotedOf(row), 0),
      historianSemanticRows: historianRows.length,
      agentSemanticRows: agentRows.length,
      habitMemoryIds: Object.freeze(habitMemoryIds),
      spatialMemoryIds: Object.freeze(spatialMemoryIds),
      agentHabitMemoryIds: Object.freeze(agentHabitMemoryIds),
      agentSpatialMemoryIds: Object.freeze(agentSpatialMemoryIds),
      visibleMemoryIds: Object.freeze(visibleMemoryIds),
      m0DeliveredHabit,
      m0DeliveredSpatial,
      sessionIds: Object.freeze(sessions),
    });
  } catch (error) {
    return noEvidence(`historian_evidence_unreadable:${error instanceof Error ? error.message : String(error)}`);
  } finally {
    database.close();
  }
}

/** Pollable summary of the historian runs started for one session; no memory content is read. */
export function readHistorianRunStats({ contextDbPath = null, sessionId = null } = {}) {
  if (typeof contextDbPath !== "string" || contextDbPath.length === 0)
    return Object.freeze({
      measured: false,
      reason: "context_db_absent",
      total: 0,
      success: 0,
      failed: 0,
      factsPromoted: 0,
    });
  if (typeof sessionId !== "string" || sessionId.length === 0)
    return Object.freeze({
      measured: false,
      reason: "session_id_absent",
      total: 0,
      success: 0,
      failed: 0,
      factsPromoted: 0,
    });
  let database;
  try {
    database = new DatabaseSync(contextDbPath, { readOnly: true });
  } catch {
    return Object.freeze({
      measured: false,
      reason: "context_db_unreadable",
      total: 0,
      success: 0,
      failed: 0,
      factsPromoted: 0,
    });
  }
  try {
    const rows = database
      .prepare(
        "SELECT status, failure_reason, facts_emitted, facts_by_category_json FROM historian_runs WHERE session_id = ? ORDER BY id",
      )
      .all(sessionId);
    const success = rows.filter((row) => row?.status === "success");
    return Object.freeze({
      measured: true,
      reason: null,
      total: rows.length,
      success: success.length,
      failed: rows.filter((row) => row?.status === "failed").length,
      factsEmitted: success.reduce(
        (sum, row) => sum + (typeof row?.facts_emitted === "number" ? Math.max(0, Math.trunc(row.facts_emitted)) : 0),
        0,
      ),
      factsPromoted: success.reduce((sum, row) => sum + promotedOf(row), 0),
      lastStatus: rows.at(-1)?.status ?? null,
    });
  } catch (error) {
    return Object.freeze({
      measured: false,
      reason: `historian_runs_unreadable:${error instanceof Error ? error.message : String(error)}`,
      total: 0,
      success: 0,
      failed: 0,
      factsPromoted: 0,
    });
  } finally {
    database.close();
  }
}
