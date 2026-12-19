import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { readHistorianSemanticMemoryEvidence } from "./historian-semantic-memory-evidence.mjs";

const HABIT_GROUPS = [["草莓"], ["小桶", "酿", "果酒"]];
const SPATIAL_GROUPS = [
  ["蓝箱子", "蓝色箱子", "蓝箱"],
  ["铜矿", "铜矿石", "蓝莓区", "牌子"],
];

function store(rows) {
  const dir = mkdtempSync(join(tmpdir(), "historian-memory-evidence-"));
  const path = join(dir, "context.db");
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_path TEXT NOT NULL,
        category TEXT NOT NULL,
        content TEXT NOT NULL,
        source_type TEXT,
        status TEXT
      );
      CREATE TABLE historian_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        failure_reason TEXT,
        facts_emitted INTEGER NOT NULL DEFAULT 0,
        facts_by_category_json TEXT
      );
      CREATE TABLE session_projects (
        session_id TEXT NOT NULL, harness TEXT NOT NULL, project_path TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE session_meta (
        session_id TEXT PRIMARY KEY,
        memory_block_ids TEXT
      );
    `);
    db.prepare("INSERT INTO session_projects VALUES ('session-4', 'pi', 'gamebuddy:runtime:continuity:c1', 1)").run();
    for (const row of rows) {
      db.prepare(
        "INSERT INTO memories (id, project_path, category, content, source_type, status) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(
        row.id,
        "gamebuddy:runtime:continuity:c1",
        row.category,
        row.content,
        row.sourceType,
        row.status ?? "active",
      );
    }
  } finally {
    db.close();
  }
  return { dir, path };
}

test("historian evidence returns only active Historian SEMANTIC_MEMORY rows with promoted facts", () => {
  const { dir, path } = store([
    {
      id: 11,
      category: "SEMANTIC_MEMORY",
      sourceType: "historian",
      content: "草莓收下来放进小桶酿果酒，不要扔进出货箱。",
    },
    {
      id: 12,
      category: "SEMANTIC_MEMORY",
      sourceType: "historian",
      content: "蓝箱子里面的铜矿要取出来，红箱子和蓝莓区牌子旁边的石头别动。",
    },
    {
      id: 13,
      category: "SEMANTIC_MEMORY",
      sourceType: "dreamer",
      content: "草莓熟了都留在小桶旁边，蓝箱子里的铜矿也记着。",
    },
    {
      id: 14,
      category: "INTERACTION_EPISODE",
      sourceType: "historian",
      content: "草莓和小桶的约定被提起过。",
    },
  ]);
  const db = new DatabaseSync(path);
  try {
    db.prepare(
      "INSERT INTO historian_runs (session_id, status, failure_reason, facts_emitted, facts_by_category_json) VALUES (?, 'success', NULL, 2, ?)",
    ).run("session-4", JSON.stringify({ SEMANTIC_MEMORY: 2, facts_promoted: 2 }));
    db.prepare(
      "INSERT INTO historian_runs (session_id, status, failure_reason, facts_emitted, facts_by_category_json) VALUES (?, 'failed', 'provider_error', 0, ?)",
    ).run("session-3", JSON.stringify({ facts_promoted: 0 }));
  } finally {
    db.close();
  }
  try {
    const reading = readHistorianSemanticMemoryEvidence({
      contextDbPath: path,
      sessionId: "session-4",
      sessionIds: ["session-3", "session-4"],
      habitGroups: HABIT_GROUPS,
      spatialGroups: SPATIAL_GROUPS,
    });
    assert.equal(reading.state, "measured");
    assert.equal(reading.historianRuns, 2);
    assert.equal(reading.historianSuccessRuns, 1);
    assert.equal(reading.historianFailedRuns, 1);
    assert.equal(reading.factsPromoted, 2);
    assert.equal(reading.historianSemanticRows, 2);
    assert.deepEqual([...reading.habitMemoryIds], [11]);
    assert.deepEqual([...reading.spatialMemoryIds], [12]);
    assert.equal(JSON.stringify(reading).includes("草莓"), false, "memory content is not published");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("historian evidence fails closed on a dreamer-only store or missing database", () => {
  const { dir, path } = store([
    {
      id: 21,
      category: "SEMANTIC_MEMORY",
      sourceType: "dreamer",
      content: "草莓放小桶，蓝箱子里的铜矿取出。",
    },
  ]);
  try {
    const reading = readHistorianSemanticMemoryEvidence({
      contextDbPath: path,
      sessionId: "session-4",
      habitGroups: HABIT_GROUPS,
      spatialGroups: SPATIAL_GROUPS,
    });
    assert.equal(reading.state, "measured");
    assert.equal(reading.historianSemanticRows, 0);
    assert.deepEqual([...reading.habitMemoryIds], []);
    assert.deepEqual([...reading.spatialMemoryIds], []);
    assert.equal(reading.factsPromoted, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const absent = readHistorianSemanticMemoryEvidence({ contextDbPath: "" });
  assert.equal(absent.state, "not_measured");
  assert.equal(absent.reason, "context_db_absent");
});

test("durable evidence includes agent-written agreements and reports m0 visible ids", () => {
  const { dir, path } = store([
    {
      id: 31,
      category: "SEMANTIC_MEMORY",
      sourceType: "agent",
      content: "你明确说过以后草莓只放进小桶，不往出货箱扔；蓝箱子里的铜矿要取出来。",
    },
    {
      id: 32,
      category: "SEMANTIC_MEMORY",
      sourceType: "dreamer",
      content: "草莓和小桶的约定还在心里。",
    },
  ]);
  const db = new DatabaseSync(path);
  try {
    db.prepare("INSERT INTO session_meta VALUES ('session-4', ?)").run(JSON.stringify([31, 32]));
  } finally {
    db.close();
  }
  try {
    const reading = readHistorianSemanticMemoryEvidence({
      contextDbPath: path,
      sessionId: "session-4",
      sessionIds: ["session-4"],
      habitGroups: HABIT_GROUPS,
      spatialGroups: SPATIAL_GROUPS,
    });
    assert.equal(reading.state, "measured");
    assert.equal(reading.historianSemanticRows, 0);
    assert.equal(reading.agentSemanticRows, 1);
    assert.deepEqual([...reading.agentHabitMemoryIds], [31]);
    assert.deepEqual([...reading.agentSpatialMemoryIds], [31]);
    assert.deepEqual([...reading.habitMemoryIds], [31]);
    assert.deepEqual([...reading.visibleMemoryIds], ["31", "32"]);
    assert.equal(reading.m0DeliveredHabit, true);
    assert.equal(reading.m0DeliveredSpatial, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
