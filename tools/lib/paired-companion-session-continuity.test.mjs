import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  assessDreamerReflectionHealth,
  collectMemoryRecallSpansFromRunTraces,
  evaluatePersonalAnecdoteRecall,
  pickPersonalAnecdotePrompt,
  rebuildPairedSessionAfterNight,
} from "./paired-companion-session-continuity.mjs";

test("rebuildPairedSessionAfterNight closes session, runs reflection, and reopens a distinct Pi session on shared continuity", async () => {
  const root = mkdtempSync(join(tmpdir(), "paired-continuity-test-"));
  try {
    const events = [];
    const oldSession = {
      artifacts: { runtimeRoot: root, piSessionId: "pi-day-1" },
      async closeRuntime() {
        events.push("closeRuntime");
      },
      dispose() {
        events.push("dispose");
      },
    };
    const rebuilt = await rebuildPairedSessionAfterNight({
      session: oldSession,
      sessionFactory: async ({ continuityId, runtimeRoot }) => {
        events.push(`open:${continuityId}:${runtimeRoot}`);
        return {
          client: { kind: "new-client" },
          artifacts: { runtimeRoot, piSessionId: "pi-day-2" },
          dispose() {},
        };
      },
      config: { PipeName: "pipe-1" },
      traceDir: join(root, "trace"),
      onFact: () => {},
      onCompanionTextPresented: () => {},
      runtimeRoot: root,
      continuityId: "continuity-1",
      reflectFn: async ({ runtimeCwd }) => {
        events.push(`reflect:${runtimeCwd}`);
        return "completed";
      },
      waitMsBetweenCloseAndReopen: 0,
      pollHealth: () =>
        Object.freeze({ ok: true, dreamRuns: 1, notesCount: 2, primersCount: 1, pollutionViolations: [] }),
    });
    assert.deepEqual(events.slice(0, 2), ["closeRuntime", "dispose"]);
    assert.equal(events[2].startsWith("reflect:"), true);
    assert.equal(events[3], `open:continuity-1:${root}`);
    assert.equal(rebuilt.session.artifacts.piSessionId, "pi-day-2");
    assert.equal(rebuilt.boundary.kind, "fresh_runtime_session_after_dreamer_reflection");
    assert.equal(rebuilt.boundary.previousPiSessionId, "pi-day-1");
    assert.equal(rebuilt.boundary.nextPiSessionId, "pi-day-2");
    assert.equal(rebuilt.boundary.reflectionOutcome, "completed");
    assert.equal(rebuilt.boundary.dreamRuns, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collectMemoryRecallSpansFromRunTraces extracts memory.recall events from Chrome trace files", () => {
  const root = mkdtempSync(join(tmpdir(), "paired-recall-trace-"));
  try {
    const sessionDir = join(root, "contexts", "key1", "surface-sessions", "game-2");
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(
      join(sessionDir, "run-trace.json"),
      JSON.stringify({
        displayTimeUnit: "ms",
        droppedSpans: 0,
        traceEvents: [
          {
            ph: "X",
            ts: 1000,
            dur: 500,
            pid: 1,
            tid: 1,
            name: "memory.recall",
            args: {
              surface: "game",
              mode: "ongoing_fts5",
              fragments: 1,
              memoryIds: "42",
              categories: "SEMANTIC_MEMORY",
              chars: 48,
              entriesJson: JSON.stringify([{ id: 42, category: "SEMANTIC_MEMORY", preview: "喝咖啡怕酸" }]),
            },
          },
        ],
      }),
    );
    const summary = collectMemoryRecallSpansFromRunTraces(root);
    assert.equal(summary.tracesExamined, 1);
    assert.equal(summary.totalEvents, 1);
    assert.equal(summary.totalFragments, 1);
    assert.deepEqual(
      summary.entries.map((entry) => entry.memoryIds),
      ["42"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("assessDreamerReflectionHealth validates dream_runs >= 1 and zero pollution in notes/primers", () => {
  const root = mkdtempSync(join(tmpdir(), "paired-dreamer-health-"));
  try {
    const dbPath = join(root, "context.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE dream_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, project_path TEXT NOT NULL);
      CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, project_path TEXT NOT NULL, content TEXT NOT NULL);
      CREATE TABLE primers (id INTEGER PRIMARY KEY AUTOINCREMENT, project_path TEXT NOT NULL, content TEXT NOT NULL);
    `);
    db.prepare("INSERT INTO dream_runs (project_path) VALUES (?)").run("proj-a");
    db.prepare("INSERT INTO notes (project_path, content) VALUES (?, ?)").run("proj-a", "玩家不喜欢酸味咖啡。");
    db.prepare("INSERT INTO primers (project_path, content) VALUES (?, ?)").run("proj-a", "春季晨间先浇水再清杂草。");
    db.close();

    const clean = assessDreamerReflectionHealth({ dbPath, projectPath: "proj-a" });
    assert.equal(clean.ok, true);
    assert.equal(clean.dreamRuns, 1);
    assert.equal(clean.notesCount, 1);
    assert.equal(clean.primersCount, 1);
    assert.deepEqual(clean.pollutionViolations, []);

    const dbDirty = new DatabaseSync(dbPath);
    dbDirty
      .prepare("INSERT INTO notes (project_path, content) VALUES (?, ?)")
      .run("proj-a", "<world-state>06:00</world-state>");
    dbDirty.close();
    const dirty = assessDreamerReflectionHealth({ dbPath, projectPath: "proj-a" });
    assert.equal(dirty.ok, false);
    assert.equal(dirty.pollutionViolations.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("evaluatePersonalAnecdoteRecall grades Day 2 mention alongside <memory-recall> spans", () => {
  const anecdote = pickPersonalAnecdotePrompt(0);
  const pass = evaluatePersonalAnecdoteRecall({
    anecdote,
    day2ReplyTexts: ["记得呀，你最怕酸味，不加酸浆果，喜欢焦香微苦的原味咖啡。"],
    recallSpans: [{ entriesJson: JSON.stringify([{ id: 7, preview: anecdote.day1Line.slice(0, 24) }]) }],
  });
  assert.equal(pass.passed, true);
  assert.equal(pass.recalledInSpeech, true);
  assert.equal(pass.recallSpanMatched, true);

  const fail = evaluatePersonalAnecdoteRecall({
    anecdote,
    day2ReplyTexts: ["早安，今天我们先去农场干活吧。"],
    recallSpans: [],
  });
  assert.equal(fail.passed, false);
  assert.equal(fail.reasonCode, "anecdote_not_recalled");
});
