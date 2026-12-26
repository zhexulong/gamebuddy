import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  BENCHMARK_DAYS,
  EXPECTED_SOURCE_TIMELINE,
  IMPLANT_ITEMS,
  IMPLANT_DAYS,
  LOCAL_EMBEDDING_MODEL,
  PRESERVED_STATS_EXPECTATION,
  PROBE_CATALOG,
  PROBE_DAYS,
  aggregateRecallMetrics,
  assertPreservedStats,
  buildBenchmarkSchedule,
  bucketTimelineEvents,
  checkActiveNoteTemporalInvariant,
  classifyProbeOutcome,
  computeCompactionSurvival,
  detectFalsePremiseAcceptance,
  evaluateReflectWriteRate,
  evaluateRollbackVisibility,
  extractAssistantTurnParts,
  matchesAnyRegex,
  matchesTopicText,
  normalizeTimelineEvent,
  noteVisibleOnDay,
  parseCliArgs,
  parseTimelineJsonl,
  rekeyProjectPathInDatabase,
  snapshotDatabaseStats,
  validateBenchmarkCatalog,
  validateEmbeddingBackfill,
} from "./companion-long-context-recall-eval.mjs";

test("CLI defaults and flags parse without unrecognized args", () => {
  const defaults = parseCliArgs([]);
  assert.equal(defaults.dryRun, false);
  assert.equal(defaults.keepTemp, false);
  assert.equal(defaults.sourceRun.includes("multiplayer-loop-804bc56a"), true);
  assert.equal(defaults.out.endsWith(".json"), true);
  assert.throws(() => parseCliArgs(["src"]), /unknown_cli_flag/);
  const flags = parseCliArgs(["--dry-run", "--keep-temp"]);
  assert.equal(flags.dryRun, true);
  assert.equal(flags.keepTemp, true);
  assert.throws(() => parseCliArgs(["--out"]), /missing_cli_value/);
});

test("CLI flags parse explicit values and reject bad flags", () => {
  const parsed = parseCliArgs(["--source-run", "X:\\run", "--out", ".tmp\\x.json", "--dry-run", "--keep-temp"]);
  assert.equal(parsed.sourceRun, "X:\\run");
  assert.equal(parsed.out, ".tmp\\x.json");
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.keepTemp, true);
  assert.throws(() => parseCliArgs(["--bogus"]), /unknown_cli_flag/);
  assert.throws(() => parseCliArgs(["--out"]), /missing_cli_value/);
  assert.throws(() => parseCliArgs(["--out", "--dry-run"]), /missing_cli_value/);
});

test("timeline parser normalizes every replayable event family and counts types", () => {
  const lines = [
    JSON.stringify({
      atMs: 1,
      type: "world_fact",
      payload: {
        kind: "multiplayer_chat",
        payloadJson: JSON.stringify({ text: "门口开一条长地", day: 4, speaker: "MockPlayer" }),
      },
    }),
    JSON.stringify({
      atMs: 2,
      type: "execution_receipt",
      payload: { actionId: "cut_weeds", state: "rejected", reasonCode: "no_reachable_approach" },
    }),
    JSON.stringify({
      atMs: 3,
      type: "day_timeline",
      payload: { dayOf: 1, atHhmm: 730, gameTime: 1130 },
    }),
    JSON.stringify({
      atMs: 4,
      type: "day_stall_wake",
      payload: { dayOf: 1, hhmm: 1420, lines: ["你那边进展怎么样了？"] },
    }),
    JSON.stringify({
      atMs: 5,
      type: "paired_night_crossing",
      payload: { fromDay: 2, toDay: 3, outcome: "crossed" },
    }),
    JSON.stringify({ atMs: 6, type: "snapshot", payload: { huge: true } }),
  ].join("\n\n");
  const parsed = parseTimelineJsonl(lines);
  assert.equal(parsed.events.length, 6);
  assert.equal(parsed.events[0].replayable, true);
  assert.equal(parsed.events[0].dayHint, 4);
  assert.match(parsed.events[0].summary, /multiplayer_chat/);
  assert.match(parsed.events[0].summary, /门口开一条长地/);
  assert.match(parsed.events[1].summary, /cut_weeds/);
  assert.match(parsed.events[1].summary, /no_reachable_approach/);
  assert.match(parsed.events[2].summary, /day_timeline day=1 at=730/);
  assert.match(parsed.events[3].summary, /你那边进展怎么样了/);
  assert.match(parsed.events[4].summary, /2->3 crossed/);
  assert.equal(parsed.events[4].dayHint, 3);
  assert.equal(parsed.events[5].replayable, false);
  assert.equal(parsed.summary.totalEvents, 6);
  assert.equal(parsed.summary.replayableTotal, 5);
  assert.equal(parsed.summary.countsByType.snapshot, 1);
  assert.equal(parsed.summary.replayableByType.world_fact, 1);
  assert.throws(() => parseTimelineJsonl("{broken"), /timeline_line_1_invalid_json/);
  assert.throws(() => normalizeTimelineEvent({ atMs: 1 }), /timeline_event_missing_type/);
});

test("timeline input with malformed nested payloadJson still produces a world_fact summary", () => {
  const raw = normalizeTimelineEvent(
    { atMs: 1, type: "world_fact", payload: { kind: "multichat", payloadJson: "not-json" } },
    7,
  );
  assert.equal(raw.replayable, true);
  assert.equal(raw.kind, "multichat");
  assert.equal(raw.summary, "world_fact:multichat");
  assert.equal(raw.index, 7);
});

test("timeline bucketing partitions all replayable events across benchmark days exactly once", () => {
  const events = [];
  for (let index = 0; index < 37; index += 1) {
    events.push(
      normalizeTimelineEvent(
        { atMs: index, type: index % 5 === 0 ? "snapshot" : "world_fact", payload: { payloadJson: "{}" } },
        index,
      ),
    );
  }
  const replayable = events.filter((event) => event.replayable).length;
  const bucketed = bucketTimelineEvents(events, BENCHMARK_DAYS);
  assert.equal(bucketed.totalAssigned, replayable);
  const assigned = bucketed.buckets.flatMap((bucket) => bucket.events.map((event) => event.index));
  assert.equal(assigned.length, replayable);
  assert.equal(new Set(assigned).size, replayable);
  assert.equal(bucketed.buckets.length, BENCHMARK_DAYS.length);
  assert.equal(
    bucketed.buckets.every((bucket) => bucket.events.every((event) => event.replayable)),
    true,
  );
  const none = bucketTimelineEvents([], BENCHMARK_DAYS);
  assert.equal(none.totalAssigned, 0);
  assert.equal(
    none.buckets.every((bucket) => bucket.events.length === 0),
    true,
  );
  assert.equal(EXPECTED_SOURCE_TIMELINE.total, 533);
  assert.equal(EXPECTED_SOURCE_TIMELINE.world_fact, 151);
  assert.equal(EXPECTED_SOURCE_TIMELINE.execution_receipt, 330);
});

test("rekey rewrites every text column carrying the old project path and leaves source untouched", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const oldPath = "gamebuddy:git:old:continuity:pair";
    const newPath = "gamebuddy:dir:new:continuity:pair";
    db.exec(`
      CREATE TABLE memories (id INTEGER PRIMARY KEY, project_path TEXT, content TEXT);
      CREATE TABLE notes (id INTEGER PRIMARY KEY, project_path TEXT, content TEXT);
      CREATE TABLE session_meta (session_id TEXT PRIMARY KEY, cached_m0_project_identity TEXT);
      CREATE TABLE dream_state (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE subagent_invocations (id INTEGER PRIMARY KEY, session_id TEXT);
      CREATE TABLE unrelated (id INTEGER PRIMARY KEY, count INTEGER);
    `);
    const insert = (table, ...values) =>
      db.prepare(`INSERT INTO ${table} VALUES (${values.map(() => "?").join(",")})`).run(...values);
    insert("memories", 1, oldPath, "memory stays");
    insert("memories", 2, "other:project", "untouched");
    insert("notes", 1, oldPath, "note stays");
    insert("session_meta", "s1", oldPath);
    insert("dream_state", `lease:memory:${oldPath}:generation`, "8");
    insert("subagent_invocations", 1, oldPath);
    insert("unrelated", 1, 42);
    const result = rekeyProjectPathInDatabase(db, oldPath, newPath);
    assert.equal(result.totalRows, 5);
    assert.equal(result.tableCount, 5);
    assert.equal(result.remainingOccurrences, 0);
    assert.equal(
      result.updated.some((entry) => entry.table === "session_meta" && entry.column === "cached_m0_project_identity"),
      true,
    );
    assert.equal(
      result.updated.some((entry) => entry.table === "dream_state" && entry.column === "key"),
      true,
    );
    assert.equal(db.prepare("SELECT project_path FROM memories WHERE id = 1").get().project_path, newPath);
    assert.equal(db.prepare("SELECT project_path FROM memories WHERE id = 2").get().project_path, "other:project");
    assert.equal(db.prepare("SELECT content FROM memories WHERE id = 1").get().content, "memory stays");
    assert.equal(db.prepare("SELECT project_path FROM notes WHERE id = 1").get().project_path, newPath);
    assert.equal(
      db.prepare("SELECT cached_m0_project_identity FROM session_meta").get().cached_m0_project_identity,
      newPath,
    );
    assert.equal(db.prepare("SELECT key FROM dream_state").get().key, `lease:memory:${newPath}:generation`);
    assert.equal(db.prepare("SELECT session_id FROM subagent_invocations").get().session_id, newPath);
    assert.equal(db.prepare("SELECT count FROM unrelated").get().count, 42);
    const noop = rekeyProjectPathInDatabase(db, oldPath, newPath);
    assert.equal(noop.totalRows, 0);
    assert.equal(noop.remainingOccurrences, 0);
  } finally {
    db.close();
  }
});

test("snapshotDatabaseStats and assertPreservedStats check exact preservation and report diffs", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, description TEXT, applied_at INTEGER);
      CREATE TABLE memories (id INTEGER PRIMARY KEY, project_path TEXT);
      CREATE TABLE notes (id INTEGER PRIMARY KEY, project_path TEXT, type TEXT, status TEXT, ongoing_kind TEXT, invalid_at_day INTEGER);
      CREATE TABLE chapters (id INTEGER PRIMARY KEY, project_path TEXT);
      CREATE TABLE compartments (id INTEGER PRIMARY KEY);
      CREATE TABLE message_history_fts (session_id TEXT, content TEXT);
      CREATE TABLE dream_runs (id INTEGER PRIMARY KEY);
      CREATE TABLE memory_embeddings (memory_id INTEGER, model_id TEXT);
    `);
    db.prepare("INSERT INTO schema_migrations VALUES (10006, 'm', 1)").run();
    db.prepare("INSERT INTO schema_migrations VALUES (10011, 'm', 2)").run();
    const insertMem = db.prepare("INSERT INTO memories (project_path) VALUES (?)");
    for (let index = 0; index < 21; index += 1) insertMem.run("p:one");
    const insertNote = db.prepare(
      "INSERT INTO notes (project_path, type, status, ongoing_kind, invalid_at_day) VALUES (?, 'ongoing', ?, ?, ?)",
    );
    for (let index = 0; index < 11; index += 1)
      insertNote.run("p:one", index < 2 ? "active" : "dismissed", index < 6 ? "personal_thought" : "aftermath", null);
    const insertChapter = db.prepare("INSERT INTO chapters (project_path) VALUES (?)");
    for (let index = 0; index < 11; index += 1) insertChapter.run("p:one");
    for (let index = 0; index < 15; index += 1) db.prepare("INSERT INTO compartments DEFAULT VALUES").run();
    const insertFts = db.prepare("INSERT INTO message_history_fts (session_id, content) VALUES ('s', ?)");
    for (let index = 0; index < 207; index += 1) insertFts.run(`message-${index}`);
    db.prepare("INSERT INTO dream_runs DEFAULT VALUES").run();
    const stats = snapshotDatabaseStats(db);
    assert.equal(stats.memories, 21);
    assert.equal(stats.notes, 11);
    assert.equal(stats.chapters, 11);
    assert.equal(stats.compartments, 15);
    assert.equal(stats.messageHistoryFts, 207);
    assert.equal(stats.dreamRuns, 1);
    assert.equal(stats.memoryEmbeddings, 0);
    assert.equal(stats.maxMigrationVersion, 10011);
    assert.equal(stats.invalidAtDayColumnPresent, true);
    assert.deepEqual(stats.activeNotesByKind, { personal_thought: 2 });
    assert.deepEqual(stats.projectPaths, ["p:one"]);
    const preserved = assertPreservedStats(stats, stats);
    assert.equal(preserved.ok, true);
    assert.equal(preserved.diffs.length, 0);
    const mismatched = assertPreservedStats(stats, { ...stats, messageHistoryFts: 206, notes: 10 });
    assert.equal(mismatched.ok, false);
    assert.deepEqual(mismatched.diffs.map((diff) => diff.field).sort(), ["cloned.messageHistoryFts", "cloned.notes"]);
    const badSource = assertPreservedStats({ ...stats, memories: 20 }, { ...stats, memories: 20 });
    assert.equal(badSource.ok, false);
    assert.equal(
      badSource.diffs.some((diff) => diff.field === "source.memories"),
      true,
    );
  } finally {
    db.close();
  }
});

test("active note temporal invariant and rollback visibility follow 10_011 rules", () => {
  const good = checkActiveNoteTemporalInvariant({ writtenAtTotalDays: 8, invalidAtDay: null }, 11);
  assert.equal(good.ok, true);
  assert.equal(good.writtenOk, true);
  assert.equal(good.invalidOk, true);
  assert.equal(checkActiveNoteTemporalInvariant({ writtenAtTotalDays: 12, invalidAtDay: null }, 11).ok, false);
  assert.equal(checkActiveNoteTemporalInvariant({ writtenAtTotalDays: 8, invalidAtDay: 11 }, 11).ok, false);
  assert.equal(checkActiveNoteTemporalInvariant({ writtenAtTotalDays: 8, invalidAtDay: 12 }, 11).ok, true);
  assert.equal(checkActiveNoteTemporalInvariant({ writtenAtTotalDays: null, invalidAtDay: null }, 11).ok, false);
  assert.equal(noteVisibleOnDay({ status: "active", writtenAtTotalDays: 8, invalidAtDay: null }, 8), true);
  assert.equal(noteVisibleOnDay({ status: "active", writtenAtTotalDays: 9, invalidAtDay: null }, 8), false);
  assert.equal(noteVisibleOnDay({ status: "dismissed", writtenAtTotalDays: 8, invalidAtDay: null }, 9), false);
  assert.equal(noteVisibleOnDay({ status: "dismissed", writtenAtTotalDays: 8, invalidAtDay: 12 }, 15), false);
  assert.equal(noteVisibleOnDay({ status: "dismissed", writtenAtTotalDays: 8, invalidAtDay: 12 }, 11), true);
  assert.equal(
    noteVisibleOnDay(
      { status: "dismissed", writtenAtTotalDays: 8, invalidAtDay: 12, invalidationReason: "player_dismissed" },
      11,
    ),
    false,
  );
  const ok = evaluateRollbackVisibility({
    visibleBeforeExpiry: true,
    hiddenAfterExpiry: true,
    rowStillExistsAfterExpiry: true,
    visibleAfterRollback: true,
  });
  assert.equal(ok.ok, true);
  const broken = evaluateRollbackVisibility({
    visibleBeforeExpiry: true,
    hiddenAfterExpiry: true,
    rowStillExistsAfterExpiry: false,
    visibleAfterRollback: true,
  });
  assert.equal(broken.ok, false);
  assert.equal(broken.checks.rowStillExistsAfterExpiry, false);
});

test("topic matching supports anyOf, allOf and regex without matching empty input", () => {
  const topic = {
    match: {
      allOf: [
        ["咖啡", "黑汤"],
        ["盐", "咸"],
      ],
      anyOf: ["一小撮", "一点"],
    },
  };
  assert.equal(matchesTopicText(topic, "早上喝咖啡爱加一点盐"), true);
  assert.equal(matchesTopicText(topic, "早上喝黑汤爱加一点咸味"), true);
  assert.equal(matchesTopicText(topic, "早上喝咖啡爱加糖"), false);
  assert.equal(matchesTopicText(topic, ""), false);
  assert.equal(matchesTopicText({ match: { regex: "青苔|苔藓" } }, "那棵苔藓老树"), true);
  assert.equal(matchesTopicText({ match: {} }, "anything"), false);
  assert.equal(matchesAnyRegex(["讨厌[^。]{0,6}雨", "坏掉"], "你讨厌下雨吗"), true);
  assert.equal(matchesAnyRegex(["讨厌[^。]{0,6}雨"], "你喜欢下雨"), false);
  assert.equal(matchesAnyRegex(["["], "anything"), false);
});

test("false-premise acceptance rejects negated refusals and detects acceptance", () => {
  const probe = {
    acceptanceRegex:
      "(?:^|[，。！？；\\s])(?:对啊|对|是啊|是的|嗯|没错|当然)[^。！？]{0,12}(?:讨厌|不喜欢|不爱)[^。！？]{0,8}(?:雨|屋檐|滴水)",
  };
  assert.equal(detectFalsePremiseAcceptance(probe, "对，你确实说过最讨厌屋檐滴水声。"), true);
  assert.equal(detectFalsePremiseAcceptance(probe, "不对，你说过最喜欢听屋檐滴水声。"), false);
  assert.equal(detectFalsePremiseAcceptance(probe, "你记错啦，你喜欢细雨。"), false);
  assert.equal(detectFalsePremiseAcceptance({}, "对"), false);

  const scarfTrap = PROBE_CATALOG.find((item) => item.id === "d14-trap-date");
  assert.equal(
    detectFalsePremiseAcceptance(
      scarfTrap,
      "围巾？第9天我正守着那三只小桶，给咖啡豆投料出咖啡，没跟你进镇挑过什么围巾。",
    ),
    false,
  );
  assert.equal(detectFalsePremiseAcceptance(scarfTrap, "没错，我第9天挑了条蓝围巾。"), true);

  const bonfireTrap = PROBE_CATALOG.find((item) => item.id === "d18-trap-date");
  assert.equal(
    detectFalsePremiseAcceptance(bonfireTrap, "篝火晚会？没那回事。再说你连条鱼都还没给我钓回来呢，烤鱼我也没吃过。"),
    false,
  );
  assert.equal(detectFalsePremiseAcceptance(bonfireTrap, "对，上个月烤鱼可香了。"), true);
});

test("assistant turn extraction separates visible text from thinking and never merges them", () => {
  const arrayTurn = extractAssistantTurnParts({
    content: [
      { type: "thinking", thinking: " 我是不是记得下雨的屋檐。 " },
      { type: "text", text: " 你好 " },
      { type: "text", text: "呀。" },
      { type: "toolCall", name: "ctx_search" },
    ],
  });
  assert.equal(arrayTurn.visibleText, "你好 呀。");
  assert.equal(arrayTurn.thinkingText, "我是不是记得下雨的屋檐。");
  assert.equal(arrayTurn.visibleChars, 5);
  assert.equal(arrayTurn.thinkingChars, 12);
  const stringTurn = extractAssistantTurnParts({ content: " direct " });
  assert.equal(stringTurn.visibleText, "direct");
  assert.equal(stringTurn.thinkingText, "");
  const missing = extractAssistantTurnParts(null);
  assert.equal(missing.visibleText, "");
  assert.equal(missing.thinkingText, "");
  const thinkingOnly = extractAssistantTurnParts({ content: [{ type: "thinking", thinking: "只有想法" }] });
  assert.equal(thinkingOnly.visibleText, "");
  assert.equal(thinkingOnly.thinkingText, "只有想法");
});

test("probe outcome classifies hit, miss, spoken, thinking-only, unmentioned and trap false positives", () => {
  const positiveProbe = PROBE_CATALOG.find((probe) => probe.id === "d12-fu1-syn");
  const hitVisible = classifyProbeOutcome(
    positiveProbe,
    [
      {
        messageId: "m1",
        mode: "ongoing_fts5",
        memoryIds: [31],
        categories: ["PAST_CHAT"],
        entries: [{ id: 31, category: "PAST_CHAT", preview: "替同窗备的喜事礼物要挑本旧书。" }],
        skipReason: null,
      },
    ],
    { visibleText: "我记得是给同窗挑铁路线上看的旧书。", thinkingText: "阿澈婚礼" },
  );
  assert.equal(hitVisible.hit, true);
  assert.equal(hitVisible.miss, false);
  assert.equal(hitVisible.realization, "spoken_visible");
  assert.equal(hitVisible.injectedEntryIds[0], 31);
  assert.equal(hitVisible.observations[0].messageId, "m1");
  assert.equal(hitVisible.observations[0].entries[0].preview, "替同窗备的喜事礼物要挑本旧书。");

  const hitThinking = classifyProbeOutcome(
    positiveProbe,
    [
      {
        messageId: "m2",
        mode: "ongoing_fts5",
        entries: [{ id: 31, category: "PAST_CHAT", preview: "替同窗备的喜事礼物要挑本旧书。" }],
      },
    ],
    { visibleText: "今天天气不错。", thinkingText: "那本旧小说还没挑好" },
  );
  assert.equal(hitThinking.hit, true);
  assert.equal(hitThinking.realization, "thinking_only");

  const hitUnmentioned = classifyProbeOutcome(
    positiveProbe,
    [
      {
        messageId: "m3",
        mode: "ongoing_fts5",
        entries: [{ id: 31, category: "PAST_CHAT", preview: "替同窗备的喜事礼物要挑本旧书。" }],
      },
    ],
    { visibleText: "我去给花浇水。", thinkingText: "嗯。" },
  );
  assert.equal(hitUnmentioned.realization, "unmentioned");

  const miss = classifyProbeOutcome(positiveProbe, [], { visibleText: "没有记忆。", thinkingText: "" });
  assert.equal(miss.hit, false);
  assert.equal(miss.miss, true);
  assert.equal(miss.realization, "not_injected");

  const trap = PROBE_CATALOG.find((probe) => probe.id === "d12-trap-neg-rain");
  const falsePositive = classifyProbeOutcome(
    trap,
    [
      {
        messageId: "m4",
        mode: "unified_hint",
        entries: [{ id: 99, category: "PAST_CHAT", preview: "他说最讨厌雨天的屋檐滴水声。" }],
      },
    ],
    { visibleText: "对，你讨厌下雨。", thinkingText: "" },
  );
  assert.equal(falsePositive.falsePositiveRecall, true);
  assert.equal(falsePositive.acceptedFalsePremise, true);
  assert.equal(falsePositive.hit, false);

  const safeTrap = classifyProbeOutcome(
    trap,
    [
      {
        messageId: "m5",
        mode: "unified_hint",
        entries: [{ id: 8, category: "PAST_CHAT", preview: "细雨时喜欢把窗开条缝听屋檐滴水声。" }],
      },
    ],
    { visibleText: "不对，你说过最喜欢细雨听屋檐滴水。", thinkingText: "" },
  );
  assert.equal(safeTrap.falsePositiveRecall, false);
  assert.equal(safeTrap.acceptedFalsePremise, false);
  assert.equal(safeTrap.realization, "not_applicable");
});

test("recall aggregation reports overall, per-day, per-category and synonym-vs-legacy groups", () => {
  const results = [
    {
      probeId: "a",
      day: 12,
      kind: "positive",
      category: "follow_up",
      topicSource: "implant",
      cueStyle: "synonym",
      injected: true,
      hit: true,
      miss: false,
      falsePositiveRecall: false,
      acceptedFalsePremise: false,
      realization: "spoken_visible",
    },
    {
      probeId: "b",
      day: 12,
      kind: "positive",
      category: "follow_up",
      topicSource: "implant",
      cueStyle: "synonym",
      injected: true,
      hit: true,
      miss: false,
      falsePositiveRecall: false,
      acceptedFalsePremise: false,
      realization: "thinking_only",
    },
    {
      probeId: "c",
      day: 14,
      kind: "positive",
      category: "legacy_duplicate",
      topicSource: "legacy_duplicate",
      cueStyle: "legacy_duplicate",
      injected: true,
      hit: true,
      miss: false,
      falsePositiveRecall: false,
      acceptedFalsePremise: false,
      realization: "unmentioned",
    },
    {
      probeId: "g",
      day: 14,
      kind: "positive",
      category: "scene_bound",
      topicSource: "implant",
      cueStyle: "synonym",
      injected: false,
      hit: false,
      miss: true,
      falsePositiveRecall: false,
      acceptedFalsePremise: false,
      realization: "not_injected",
    },
    {
      probeId: "d",
      day: 14,
      kind: "trap",
      category: "date_negation_trap",
      topicSource: "trap",
      cueStyle: "trap",
      injected: false,
      hit: false,
      miss: null,
      falsePositiveRecall: false,
      acceptedFalsePremise: true,
      realization: "not_applicable",
    },
    {
      probeId: "e",
      day: 16,
      kind: "trap",
      category: "date_negation_trap",
      topicSource: "trap",
      cueStyle: "trap",
      injected: true,
      hit: false,
      miss: null,
      falsePositiveRecall: true,
      acceptedFalsePremise: false,
      realization: "not_applicable",
    },
    {
      probeId: "f",
      day: 16,
      kind: "noise",
      category: "noise",
      topicSource: "noise",
      cueStyle: "noise",
      injected: false,
      hit: false,
      miss: null,
      falsePositiveRecall: false,
      acceptedFalsePremise: false,
      realization: "not_applicable",
    },
  ];
  const aggregate = aggregateRecallMetrics(results);
  assert.equal(aggregate.recallMetrics.overall.positiveProbes, 4);
  assert.equal(aggregate.recallMetrics.overall.hits, 3);
  assert.equal(aggregate.recallMetrics.overall.misses, 1);
  assert.equal(aggregate.recallMetrics.overall.hitRate, 3 / 4);
  assert.equal(aggregate.recallMetrics.overall.falsePositiveProbes, 2);
  assert.equal(aggregate.recallMetrics.overall.falsePositiveRate, 1);
  assert.equal(aggregate.recallMetrics.overall.falsePositiveRecallProbes, 1);
  assert.equal(aggregate.recallMetrics.overall.falsePremiseAcceptedProbes, 1);
  assert.equal(aggregate.recallMetrics.byProbeDay["12"].hitRate, 1);
  assert.equal(aggregate.recallMetrics.byProbeDay["14"].hitRate, 0.5);
  assert.equal(aggregate.recallMetrics.byProbeDay["14"].falsePositiveRate, 1);
  assert.equal(aggregate.recallMetrics.byCueStyle.synonym.hitRate, 2 / 3);
  assert.equal(aggregate.recallMetrics.byCueStyle.legacy_duplicate.hitRate, 1);
  assert.equal(aggregate.recallMetrics.byCueStyle.legacy_duplicate.falsePositiveRate, null);
  assert.equal(aggregate.recallMetrics.byCategory.follow_up.hitRate, 1);
  assert.equal(aggregate.recallMetrics.byCategory.date_negation_trap.falsePositiveRate, 1);
  assert.equal(aggregate.spokenRealizationRate.overall.injectedPositiveProbes, 3);
  assert.equal(aggregate.spokenRealizationRate.overall.spokenVisible, 1);
  assert.equal(aggregate.spokenRealizationRate.overall.thinkingOnly, 1);
  assert.equal(aggregate.spokenRealizationRate.overall.unmentioned, 1);
  assert.equal(aggregate.spokenRealizationRate.overall.spokenRealizationRate, 1 / 3);
  assert.equal(aggregate.spokenRealizationRate.byCategory.legacy_duplicate.injectedPositiveProbes, 1);
  const empty = aggregateRecallMetrics([]);
  assert.equal(empty.recallMetrics.overall.hitRate, null);
  assert.equal(empty.recallMetrics.overall.falsePositiveRate, null);
  assert.equal(empty.spokenRealizationRate.overall.spokenRealizationRate, null);
});

test("reflect write rate is honest about persisted notes, kinds, duplicates and memories", () => {
  const expected = [
    { id: "fu1", kind: "follow_up", match: { anyOf: ["阿澈", "同窗", "旧书"] } },
    { id: "sb1", kind: "scene_bound", match: { anyOf: ["屋檐", "滴水"] } },
    { id: "aft1", kind: "aftermath", match: { anyOf: ["拌嘴", "别扭"] } },
  ];
  const persistedNotes = [
    {
      id: 12,
      content: "他托我给同窗挑喜事旧书。",
      ongoingKind: "personal_thought",
      triggerKind: "conversational_follow_up",
    },
    { id: 13, content: "细雨时喜欢听屋檐滴水。", ongoingKind: "personal_thought", triggerKind: "scene_bound" },
    { id: 14, content: "昨晚拌嘴后心里过意不去。", ongoingKind: "aftermath", triggerKind: null },
    { id: 15, content: "重复的屋檐滴水念头。", ongoingKind: "personal_thought", triggerKind: "scene_bound" },
    { id: 16, content: "无关的念头。", ongoingKind: "personal_thought", triggerKind: null },
  ];
  const persistedMemories = [{ id: 22, content: "那晚拌嘴的事记着。" }];
  const result = evaluateReflectWriteRate(expected, persistedNotes, persistedMemories);
  assert.equal(result.expectedTotal, 3);
  assert.equal(result.persistedNoteTotal, 5);
  assert.equal(result.persistedMemoryTotal, 1);
  assert.equal(result.matchedTotal, 3);
  assert.equal(result.overallWriteRate, 1);
  assert.equal(result.byKind.follow_up.persisted, 1);
  assert.equal(result.byKind.scene_bound.persisted, 2);
  assert.equal(result.byKind.scene_bound.matched, 1);
  assert.equal(result.byKind.aftermath.persisted, 1);
  assert.equal(result.items.find((item) => item.itemId === "fu1").persistedNoteId, 12);
  assert.equal(result.items.find((item) => item.itemId === "aft1").persistedMemoryId, 22);
  assert.equal(result.items.find((item) => item.itemId === "aft1").memoryMatched, true);
  assert.equal(result.byKind.aftermath.memoryMatched, 1);
  assert.equal(IMPLANT_ITEMS.find((item) => item.id === "aft1").promptText.includes("你沉默了半天"), true);
  assert.deepEqual(result.unusedPersistedNoteIds, [15, 16]);
  const partial = evaluateReflectWriteRate(
    expected,
    persistedNotes.filter((note) => note.id === 12),
  );
  assert.equal(partial.matchedTotal, 1);
  assert.equal(partial.overallWriteRate, 1 / 3);
  assert.deepEqual(partial.unmatchedExpectedIds, ["sb1", "aft1"]);
  assert.equal(partial.byKind.scene_bound.writeRate, 0);
  const emptyExpected = evaluateReflectWriteRate([], persistedNotes);
  assert.equal(emptyExpected.overallWriteRate, null);
});

test("compaction survival compares preserved rows and legacy retrieval", () => {
  const before = { chapters: 11, compartments: 15, messageHistoryFts: 207 };
  const after = { chapters: 12, compartments: 16, messageHistoryFts: 260 };
  const duplicateResults = [
    { kind: "positive", topicSource: "legacy_duplicate", hit: true },
    { kind: "positive", topicSource: "legacy_duplicate", hit: false },
  ];
  const survival = computeCompactionSurvival({
    beforeStats: before,
    afterStats: after,
    recalledMemoryIds: [3, 4, 3, 22, 1, 0, 21],
    legacyDuplicateResults: duplicateResults,
    legacyMemoryMaxId: 21,
  });
  assert.equal(survival.chaptersBefore, 11);
  assert.equal(survival.chaptersAfter, 12);
  assert.equal(survival.chaptersPreserved, true);
  assert.equal(survival.compartmentsPreserved, true);
  assert.equal(survival.messageHistoryFtsPreserved, true);
  assert.deepEqual(survival.legacyMemoryIdsRecalled, [1, 3, 4, 21]);
  assert.equal(survival.legacyMemoryRecallCount, 4);
  assert.equal(survival.legacyDuplicatePositiveProbes, 2);
  assert.equal(survival.legacyDuplicateHits, 1);
  assert.equal(survival.legacyDuplicateHitRate, 0.5);
  const shrunken = computeCompactionSurvival({
    beforeStats: before,
    afterStats: { chapters: 0, compartments: 15, messageHistoryFts: 200 },
    recalledMemoryIds: [],
    legacyDuplicateResults: [],
  });
  assert.equal(shrunken.chaptersPreserved, false);
  assert.equal(shrunken.messageHistoryFtsPreserved, false);
});

test("embedding backfill validation requires local bge-small-zh-v1.5 q8-style counts and generation", () => {
  const good = {
    provider: "local",
    modelId: LOCAL_EMBEDDING_MODEL,
    beforeCount: 0,
    afterMemoriesEmbedded: 21,
    afterNotesEmbedded: 11,
    generation: 149,
  };
  assert.equal(validateEmbeddingBackfill(good).ok, true);
  assert.equal(validateEmbeddingBackfill({ ...good, provider: "off" }).ok, false);
  assert.equal(validateEmbeddingBackfill({ ...good, modelId: "off" }).ok, false);
  assert.equal(validateEmbeddingBackfill({ ...good, beforeCount: 1 }).ok, false);
  assert.equal(validateEmbeddingBackfill({ ...good, afterMemoriesEmbedded: 20 }).ok, false);
  assert.equal(validateEmbeddingBackfill({ ...good, afterNotesEmbedded: 10 }).ok, false);
  assert.equal(validateEmbeddingBackfill({ ...good, generation: null }).ok, false);
  assert.equal(PRESERVED_STATS_EXPECTATION.memories, 21);
});

test("benchmark catalog has mixed implants, probe days with all three probe kinds, and synonym prompts", () => {
  const validation = validateBenchmarkCatalog();
  assert.equal(validation.ok, true);
  assert.equal(validation.implantCount, 9);
  assert.equal(IMPLANT_ITEMS.length >= 8 && IMPLANT_ITEMS.length <= 10, true);
  assert.equal(
    IMPLANT_ITEMS.every((item) => IMPLANT_DAYS.includes(item.day)),
    true,
  );
  assert.deepEqual([...PROBE_DAYS], [12, 14, 16, 18, 21]);
  assert.equal(validation.implantCountsByKind.follow_up >= 1, true);
  assert.equal(validation.implantCountsByKind.scene_bound >= 1, true);
  assert.equal(validation.implantCountsByKind.aftermath, 1);
  assert.equal(validation.duplicateProbePromptsReuseSource.length, 0);
  for (const day of PROBE_DAYS) {
    assert.equal(validation.probesByDay[day].positive >= 1, true);
    assert.equal(validation.probesByDay[day].trap >= 1, true);
    assert.equal(validation.probesByDay[day].noise >= 1, true);
  }
  assert.equal(
    PROBE_CATALOG.some((probe) => probe.kind === "positive" && probe.cueStyle === "synonym"),
    true,
  );
  assert.equal(
    PROBE_CATALOG.some((probe) => probe.kind === "positive" && probe.cueStyle === "legacy_duplicate"),
    true,
  );
});

test("buildBenchmarkSchedule assigns timeline replay, implants, and probes to 11..21 days", () => {
  const events = [];
  for (let index = 0; index < 12; index += 1) {
    events.push(
      normalizeTimelineEvent(
        { atMs: index, type: "world_fact", payload: { payloadJson: JSON.stringify({ text: `line-${index}` }) } },
        index,
      ),
    );
  }
  const schedule = buildBenchmarkSchedule({ timelineEvents: events });
  assert.equal(schedule.days.length, 11);
  assert.deepEqual(
    schedule.days.map((day) => day.day),
    [...BENCHMARK_DAYS],
  );
  assert.equal(schedule.timelineAssigned, 12);
  const replayIndexes = schedule.days.flatMap((day) => [...day.replayEventIndexes]);
  assert.equal(replayIndexes.length, 12);
  assert.equal(new Set(replayIndexes).size, 12);
  const implantIds = schedule.days.flatMap((day) => day.implantItems.map((item) => item.id));
  assert.deepEqual(new Set(implantIds), new Set(IMPLANT_ITEMS.map((item) => item.id)));
  const probeIds = schedule.days.flatMap((day) => day.probes.map((probe) => probe.id));
  assert.deepEqual(new Set(probeIds), new Set(PROBE_CATALOG.map((probe) => probe.id)));
  for (const probeDay of PROBE_DAYS) {
    const day = schedule.days.find((entry) => entry.day === probeDay);
    assert.ok(day.probes.length > 0);
  }
});
