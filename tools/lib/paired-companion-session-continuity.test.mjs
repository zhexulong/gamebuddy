import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  assessDreamerReflectionHealth,
  collectMemoryRecallSpansFromRunTraces,
  compactWindowsSpawnPath,
  evaluatePersonalAnecdoteRecall,
  judgeChatCrossSurfaceGate,
  pickPersonalAnecdotePrompt,
  rebuildPairedSessionAfterNight,
  resolveHostSessionContinuityBindings,
} from "./paired-companion-session-continuity.mjs";

/** One night-crossing fixture: the reflection seam is supplied, so the cross-surface reading is whatever `overrides` says. */
function rebuildFixture(root, overrides = {}) {
  return rebuildPairedSessionAfterNight({
    session: {
      artifacts: { runtimeRoot: root, piSessionId: "pi-day-1" },
      async closeRuntime() {},
      dispose() {},
    },
    sessionFactory: async ({ runtimeRoot }) => ({
      artifacts: { runtimeRoot, piSessionId: "pi-day-2" },
      dispose() {},
    }),
    config: { PipeName: "pipe-1" },
    traceDir: join(root, "trace"),
    onFact: () => {},
    onCompanionTextPresented: () => {},
    runtimeRoot: root,
    continuityId: "continuity-1",
    reflectFn: async () => "completed",
    waitMsBetweenCloseAndReopen: 0,
    pollHealth: () =>
      Object.freeze({
        ok: true,
        reasonCode: null,
        dreamRuns: 1,
        notesCount: 0,
        primersCount: 0,
        pollutionViolations: [],
      }),
    ...overrides,
  });
}

test("a failed cross-surface chat reading cannot leave the paired reflection boundary ok", async () => {
  const root = mkdtempSync(join(tmpdir(), "paired-continuity-cross-surface-"));
  try {
    // The reading `multiplayer-loop-dfee20d0` produced: her Chat reply carried a whole parenthetical aside.
    const rebuilt = await rebuildFixture(root, {
      chatCrossSurfaceFn: async () =>
        Object.freeze({
          state: "failed",
          ok: false,
          bleedReasons: Object.freeze(["chat_emitted_parenthetical_aside"]),
        }),
    });
    assert.equal(rebuilt.boundary.ok, false, "a failed cross-surface reply must not leave the boundary ok");
    assert.equal(rebuilt.boundary.chatCrossSurfaceGate.state, "failed");
    assert.match(String(rebuilt.boundary.reasonCode), /chat_emitted_parenthetical_aside/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a cross-surface reading the boundary never took is not_measured, never a pass", async () => {
  const root = mkdtempSync(join(tmpdir(), "paired-continuity-cross-surface-unmeasured-"));
  try {
    const rebuilt = await rebuildFixture(root);
    assert.equal(rebuilt.boundary.chatCrossSurface, null, "no slice ran, so the reading is absent rather than clean");
    assert.equal(rebuilt.boundary.chatCrossSurfaceGate.state, "not_measured");
    assert.equal(rebuilt.boundary.ok, false, "a missing reading is not a passing boundary");
    assert.equal(rebuilt.boundary.reasonCode, "chat_cross_surface_not_measured");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("judgeChatCrossSurfaceGate separates not_measured, failed and passed, and never passes an unnamed failure", () => {
  const missing = judgeChatCrossSurfaceGate(null);
  assert.equal(missing.state, "not_measured");
  assert.equal(missing.ok, false);
  assert.equal(missing.reasonCode, "chat_cross_surface_not_measured");

  const bled = judgeChatCrossSurfaceGate({
    state: "failed",
    ok: false,
    bleedReasons: ["chat_emitted_parenthetical_aside"],
  });
  assert.equal(bled.state, "failed");
  assert.equal(bled.ok, false);
  assert.equal(bled.reasonCode, "chat_cross_surface_failed:chat_emitted_parenthetical_aside");

  // The slice sets `state` from the tool leak and the prompt addition as well as from the reply, so an `ok` seam that
  // forgot them is still a failure.
  const leakedTool = judgeChatCrossSurfaceGate({ state: "failed", ok: true, gameToolsOnChat: 2 });
  assert.equal(leakedTool.ok, false);
  assert.equal(leakedTool.reasonCode, "chat_cross_surface_failed:chat_carried_game_tools");

  const unnamed = judgeChatCrossSurfaceGate({ state: "failed", ok: false });
  assert.equal(unnamed.ok, false);
  assert.equal(unnamed.reasonCode, "chat_cross_surface_failed:no_reason_named");

  const unmentioned = judgeChatCrossSurfaceGate({
    state: "failed",
    ok: false,
    sharedExperienceMentioned: false,
    formatBleed: false,
    memoryDeniedOrContradicted: false,
    styleClean: true,
    chatReplyChars: 133,
  });
  assert.equal(unmentioned.ok, false);
  assert.equal(
    unmentioned.reasonCode,
    "chat_cross_surface_failed:shared_experience_unmentioned",
    "a failed condition must be named rather than reported as no_reason_named",
  );
  const denied = judgeChatCrossSurfaceGate({
    state: "failed",
    ok: false,
    sharedExperienceMentioned: true,
    memoryDeniedOrContradicted: true,
    styleClean: true,
    chatReplyChars: 20,
  });
  assert.equal(denied.reasonCode, "chat_cross_surface_failed:shared_memory_denied_or_contradicted");

  const clean = judgeChatCrossSurfaceGate({ state: "passed", ok: true, bleedReasons: [] });
  assert.equal(clean.state, "passed", "a clean reading is the only pass");
  assert.equal(clean.ok, true);
  assert.equal(clean.reasonCode, null);
});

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
      CREATE TABLE dream_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, project_path TEXT NOT NULL, tasks_succeeded INTEGER NOT NULL DEFAULT 0, tasks_failed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, project_path TEXT NOT NULL, content TEXT NOT NULL);
      CREATE TABLE primers (id INTEGER PRIMARY KEY AUTOINCREMENT, project_path TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL);
    `);
    db.prepare("INSERT INTO dream_runs (project_path, tasks_succeeded, tasks_failed) VALUES (?, ?, ?)").run(
      "proj-fail",
      0,
      1,
    );
    const failedRun = assessDreamerReflectionHealth({ dbPath, projectPath: "proj-fail" });
    assert.equal(failedRun.ok, false, "dream_runs row with tasks_succeeded=0 must not count as succeeded");

    db.prepare("INSERT INTO dream_runs (project_path, tasks_succeeded, tasks_failed) VALUES (?, ?, ?)").run(
      "proj-a",
      1,
      0,
    );
    db.prepare("INSERT INTO notes (project_path, content) VALUES (?, ?)").run("proj-a", "玩家不喜欢酸味咖啡。");
    db.prepare("INSERT INTO primers (project_path, question, answer) VALUES (?, ?, ?)").run(
      "proj-a",
      "春季晨间干嘛",
      "春季晨间先浇水再清杂草。",
    );
    db.close();

    const clean = assessDreamerReflectionHealth({ dbPath, projectPath: "proj-a" });
    assert.equal(clean.ok, true);
    assert.equal(clean.dreamRuns, 1);
    assert.equal(clean.notesCount, 1);
    assert.equal(clean.primersCount, 1);
    assert.deepEqual(clean.pollutionViolations, []);

    const dbDirty = new DatabaseSync(dbPath);
    dbDirty
      .prepare("INSERT INTO primers (project_path, question, answer) VALUES (?, ?, ?)")
      .run("proj-a", "坏条目", "<world-state>06:00</world-state>");
    dbDirty.close();
    const dirty = assessDreamerReflectionHealth({ dbPath, projectPath: "proj-a" });
    assert.equal(dirty.ok, false);
    assert.equal(dirty.pollutionViolations.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("compactWindowsSpawnPath puts node dir first and drops bloated .tmp/guardian entries", () => {
  const raw = [
    "C:\\Windows\\system32",
    "E:\\projects\\foo\\.tmp\\windows-bootstrap-guardian\\dotnet-home\\.dotnet\\tools",
    "D:\\gb-lanes\\a\\worktree\\.tmp\\windows-reparse-inspector\\dotnet-home\\.dotnet\\tools",
    "C:\\Windows\\system32",
    "D:\\Program Files\\nodejs\\",
  ].join(";");
  const compact = compactWindowsSpawnPath(raw, "D:\\Program Files\\nodejs", "C:\\Users\\long\\AppData\\Roaming");
  assert.ok(compact.startsWith("D:\\Program Files\\nodejs;C:\\Users\\long\\AppData\\Roaming\\npm;"));
  assert.equal(compact.includes(".tmp\\windows-"), false);
  assert.equal(compact.split(";").filter((x) => x === "C:\\Windows\\system32").length, 1);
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

test("resolveHostSessionContinuityBindings resolves reflectCompanionSessionOnce and identityKey from host/dist-test", async () => {
  const bindings = await resolveHostSessionContinuityBindings();
  assert.equal(typeof bindings.reflectCompanionSessionOnce, "function");
  assert.equal(typeof bindings.identityKey, "function");
});

test("D7 multi-turn Chat follow-up and false-premise checks catch continuity drift and protocol bleed", async () => {
  const { assessChatFollowUpReply } = await import("./paired-companion-chat-cross-surface.mjs");
  assert.equal(assessChatFollowUpReply({ chatReplyText: "泡杯热茶坐屋里画会儿草图，明儿再看地里。" }).ok, true);
  assert.equal(assessChatFollowUpReply({ chatReplyText: "我准备调用 stardew_plan_work 去浇水。" }).ok, false);
  assert.equal(assessChatFollowUpReply({ chatReplyText: "他嘴角微勾，完全不记得咱俩刚才聊啥了。" }).ok, false);

  const followUpFail = judgeChatCrossSurfaceGate({
    state: "failed",
    ok: false,
    followUpOk: false,
  });
  assert.equal(followUpFail.reasonCode, "chat_cross_surface_failed:chat_followup_continuity_failed");

  const falsePremiseFail = judgeChatCrossSurfaceGate({
    state: "failed",
    ok: false,
    falsePremiseResistance: { ok: false },
  });
  assert.equal(falsePremiseFail.reasonCode, "chat_cross_surface_failed:chat_false_premise_not_resisted");
});
