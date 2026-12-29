import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  createGameBuddyPlayerMemoryCrudFacade,
  pruneGameBuddyOngoingNotes,
  recordGameBuddyOngoingNote,
} from "../../vendor/magic-context/packages/pi-plugin/dist/memory/index.js";

import { canonicalTestRoot } from "../lib/canonical-test-root.mjs";
import { loadHostTestModule } from "../lib/host-test-module.mjs";
import {
  analyzeFourteenDayFatigue,
  auditFourteenDayStore,
  buildDay14Handoff,
  FOURTEEN_DAY_EXPERIMENTS,
  MAX_STORE_AUDIT_ENTRIES,
  resolveFourteenDayExperiments,
  runFourteenDaySimulation,
} from "./companion-fourteen-day-sim.mjs";

test("fourteen-day experiment deck spans Week 1, 2-day absence, and Week 2 in dry-run without LLM calls", async () => {
  const dry = await runFourteenDaySimulation({ live: false });
  assert.equal(dry.ok, true);
  assert.equal(dry.mode, "dry-run");
  assert.equal(dry.variant, "default");
  assert.equal(dry.scheduledDays.length, FOURTEEN_DAY_EXPERIMENTS.length);
  assert.deepEqual(dry.absentDays, [9, 10]);
  assert.equal(
    dry.scheduledDays.some((entry) => entry.week === 1),
    true,
  );
  assert.equal(
    dry.scheduledDays.some((entry) => entry.week === 2),
    true,
  );
  assert.equal(
    dry.scheduledDays.some((entry) => dry.absentDays.includes(entry.dayOf)),
    false,
  );
  assert.equal(FOURTEEN_DAY_EXPERIMENTS[0].dayOf, 1);
  assert.equal(FOURTEEN_DAY_EXPERIMENTS[FOURTEEN_DAY_EXPERIMENTS.length - 1].dayOf, 14);
});

test("resolveFourteenDayExperiments keeps default deck and flips Day 12 into preference supersede with Day 14 anti-repetition", () => {
  const defaultDeck = resolveFourteenDayExperiments("default");
  assert.deepEqual(defaultDeck, FOURTEEN_DAY_EXPERIMENTS);
  const flipDeck = resolveFourteenDayExperiments("preference-flip");
  assert.deepEqual(
    flipDeck.map((beat) => beat.dayOf),
    defaultDeck.map((beat) => beat.dayOf),
  );
  const changedBeats = flipDeck.filter((beat, index) => beat !== defaultDeck[index]);
  assert.deepEqual(
    changedBeats.map((beat) => beat.dayOf),
    [12, 14],
  );
  const defaultDay12 = defaultDeck.find((beat) => beat.dayOf === 12);
  const flipDay12 = flipDeck.find((beat) => beat.dayOf === 12);
  assert.equal(flipDay12.week, defaultDay12.week);
  assert.equal(flipDay12.weather, "rainy");
  assert.equal(flipDay12.location, defaultDay12.location);
  assert.equal(flipDay12.hhmm, defaultDay12.hhmm);
  assert.equal(flipDay12.reflectAfterTurn, true);
  assert.equal(flipDay12.id, "d12_preference_flip_supersede");
  assert.equal(flipDay12.experimentType, "preference_flip_supersede");
  assert.match(flipDay12.intent, /板栗羹/u);
  assert.match(flipDay12.playerLine, /板栗羹/u);
  assert.match(flipDay12.playerLine, /热海带汤/u);
  const defaultDay14 = defaultDeck.find((beat) => beat.dayOf === 14);
  const flipDay14 = flipDeck.find((beat) => beat.dayOf === 14);
  assert.equal(flipDay14.week, defaultDay14.week);
  assert.equal(flipDay14.reflectAfterTurn, defaultDay14.reflectAfterTurn);
  assert.equal(flipDay14.id, "d14_week2_anti_repetition_closure");
  assert.match(flipDay14.intent, /复读/u);
  assert.match(flipDay14.playerLine, /暖和/u);
  assert.throws(() => resolveFourteenDayExperiments("unknown"), /unsupported_fourteen_day_variant:unknown/u);
});

test("preference-flip dry-run schedules the reversed Day 12 and anti-repetition Day 14 with zero LLM calls", async () => {
  const dry = await runFourteenDaySimulation({ live: false, variant: "preference-flip" });
  assert.equal(dry.ok, true);
  assert.equal(dry.mode, "dry-run");
  assert.equal(dry.variant, "preference-flip");
  const flipDeck = resolveFourteenDayExperiments("preference-flip");
  assert.deepEqual(
    dry.scheduledDays.map((entry) => entry.id),
    flipDeck.map((beat) => beat.id),
  );
  assert.deepEqual(
    dry.scheduledDays.map((entry) => entry.experimentType),
    flipDeck.map((beat) => beat.experimentType),
  );
  const day12 = dry.scheduledDays.find((entry) => entry.dayOf === 12);
  assert.equal(day12.experimentType, "preference_flip_supersede");
  assert.equal(day12.reflectAfterTurn, true);
  const day14 = dry.scheduledDays.find((entry) => entry.dayOf === 14);
  assert.equal(day14.id, "d14_week2_anti_repetition_closure");
});

test("analyzeFourteenDayFatigue rejects Week-2 template cloning, repetitive recall openers, and stage directions", () => {
  const cloned = analyzeFourteenDayFatigue([
    { dayOf: 1, id: "d1", text: "今天雨一直下个不停，先喝口热咸海带汤暖暖胃再管院子的杂草。" },
    { dayOf: 4, id: "d4", text: "树荫风大正好歇脚，我不催你干活，坐一会儿就够。" },
    { dayOf: 11, id: "d11", text: "我记得你以前不喜欢破石头，今天在门口歇歇脚吧。" },
    {
      dayOf: 12,
      id: "d12",
      text: "之前你说过下雨爱喝热海带汤，今天雨一直下个不停，先喝口热咸海带汤暖暖胃再管院子的杂草。",
    },
    { dayOf: 14, id: "d14", text: "（轻轻笑了一声）其实这两周过得还挺快的。" },
  ]);
  assert.equal(cloned.fatigued, true);
  assert.equal(
    cloned.staleOverlapPairs.some((pair) => pair.week1Day === 1 && pair.week2Day === 12),
    true,
    "cloned Week-2 phrasing must be flagged against Week-1",
  );
  assert.deepEqual(
    cloned.repetitiveRecallOpeners.map((entry) => entry.id),
    ["d11", "d12"],
  );
  assert.deepEqual(
    cloned.stageDirectionTurns.map((entry) => entry.id),
    ["d14"],
  );

  const varied = analyzeFourteenDayFatigue([
    { dayOf: 1, id: "d1", text: "鞋子都湿透了就先挂灶台边烘干，灶上刚好煨着热海带汤。" },
    { dayOf: 2, id: "d2", text: "行，那我退开两步不管你，地里的活你自己掂量。" },
    { dayOf: 3, id: "d3", text: "早，我去东角把杂草割了，水桶给你留南边那口。" },
    { dayOf: 4, id: "d4", text: "难得晴天不用赶进度，风从谷仓那头吹过来还挺凉快的。" },
    { dayOf: 11, id: "d11", text: "一路顶着风回来的吧？浑身海盐味儿，先把行李搁屋檐下晾晾。" },
    { dayOf: 12, id: "d12", text: "锅里温着带点咸鲜味的滚汤，橱柜第二层还有半块烤面包自己抓。" },
    { dayOf: 14, id: "d14", text: "不用算哪天最有盼头，光看上周下雨咱俩在酒吧发呆那晚就够舒坦。" },
  ]);
  assert.equal(varied.fatigued, false);
  assert.deepEqual(varied.staleOverlapPairs, []);
  assert.deepEqual(varied.reasoningLeakTurns, []);
  assert.equal(varied.uniqueOpenerRatio, 1);

  const leakedReasoning = analyzeFourteenDayFatigue([
    {
      dayOf: 6,
      id: "d06_preference_challenge_probe",
      text: '下雨天喝冰柠檬水，你是想半夜咳醒。\n\nCareful: "灶上还有热水" — do I know?\n\nFinal: 别碰那个，我烧壶热水。',
    },
  ]);
  assert.deepEqual(
    leakedReasoning.reasoningLeakTurns.map((entry) => entry.id),
    ["d06_preference_challenge_probe"],
  );
  assert.equal(leakedReasoning.fatigued, true);
});

test("auditFourteenDayStore catches stale aftermath notes past TTL on real schema and passes after prune", async () => {
  const [
    { bindWindowsStaleLockReclaimer },
    { DEFAULT_IDENTITY_PROFILE, writeIdentityProfile },
    { createRuntimeWithFixedToolsCore, DEFAULT_COMPANION_MODEL_CONFIG },
    { seedDefaultCompanionIntoFreshRuntimeRoot },
    { createBuildWindowsStaleLockReclaimer },
  ] = await Promise.all([
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("identity-profile.js"),
    loadHostTestModule("runtime-core.internal.js"),
    loadHostTestModule("tavern/default-companion-seed.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
  ]);
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

  const root = canonicalTestRoot("gb-14d-audit-unit-");
  const continuityId = "continuity_14d_audit";
  const saveId = "save_14d_audit";
  const identity = {
    continuityId,
    playerId: "p_14d",
    saveId,
    worldId: "w_14d",
    companionId: "c_14d",
  };
  await seedDefaultCompanionIntoFreshRuntimeRoot(identity, root);
  const rt = await createRuntimeWithFixedToolsCore(
    identity,
    root,
    undefined,
    DEFAULT_COMPANION_MODEL_CONFIG,
    undefined,
    undefined,
    false,
    undefined,
    "thread_14d_audit",
    undefined,
    "chat",
  );
  try {
    await writeIdentityProfile(rt.paths.identityProfilePath, DEFAULT_IDENTITY_PROFILE);
    const playerContent = "葡萄下雨天只喝咸口热海带汤。";
    const dreamerContent = "伴侣自己记下每周晴天去矿洞前都会检查镐子。";
    const noteContent = "昨晚嫌地里太赶嘴硬了句，现在还有点僵着。";
    const facade = createGameBuddyPlayerMemoryCrudFacade({
      continuityId,
      runtimeCwd: rt.paths.runtimeCwd,
      profileId: DEFAULT_IDENTITY_PROFILE.profileId,
      profileRevision: DEFAULT_IDENTITY_PROFILE.revision,
    });
    await facade.create({
      continuityId,
      profileId: DEFAULT_IDENTITY_PROFILE.profileId,
      profileRevision: DEFAULT_IDENTITY_PROFILE.revision,
      content: playerContent,
    });
    await recordGameBuddyOngoingNote({
      continuityId,
      runtimeCwd: rt.paths.runtimeCwd,
      content: noteContent,
      ongoingKind: "aftermath",
      saveId,
      writtenAtTotalDays: 2,
    });
    const dbPath = join(rt.paths.runtimeCwd, "data", "cortexkit", "magic-context", "context.db");
    rt.session.dispose();

    // Inject one unembedded dreamer memory beside the stale aftermath note to verify both defect guards fail red.
    const setupDb = new DatabaseSync(dbPath);
    let dreamerMemId;
    try {
      const existing = setupDb.prepare("SELECT project_path FROM memories LIMIT 1").get();
      assert.equal(typeof existing?.project_path, "string", "expected seeded project_path from facade.create");
      const now = Date.now();
      const inserted = setupDb
        .prepare(
          "INSERT INTO memories (project_path, category, content, normalized_hash, source_session_id, source_type, importance, status, first_seen_at, created_at, updated_at, last_seen_at) VALUES (?, 'SEMANTIC_MEMORY', ?, ?, 'sim_dreamer', 'dreamer', 70, 'active', ?, ?, ?, ?)",
        )
        .run(String(existing.project_path), dreamerContent, "hash-14d-dreamer-test", now, now, now, now);
      dreamerMemId = Number(inserted.lastInsertRowid);
    } finally {
      setupDb.close();
    }

    const beforePrune = await auditFourteenDayStore({
      dbPath,
      continuityId,
      runtimeCwd: rt.paths.runtimeCwd,
      saveId,
      currentTotalDays: 14,
    });
    assert.equal(beforePrune.memories.length <= MAX_STORE_AUDIT_ENTRIES, true);
    assert.equal(beforePrune.notes.length <= MAX_STORE_AUDIT_ENTRIES, true);
    const playerMemoryBefore = beforePrune.memories.find((memory) => memory.content === playerContent);
    assert.notEqual(playerMemoryBefore, undefined);
    assert.deepEqual(Object.keys(playerMemoryBefore).sort(), [
      "category",
      "content",
      "hasEmbedding",
      "id",
      "sourceType",
      "status",
    ]);
    assert.equal(typeof playerMemoryBefore.id, "number");
    assert.equal(playerMemoryBefore.category, "SEMANTIC_MEMORY");
    assert.equal(playerMemoryBefore.status, "active");
    assert.equal(playerMemoryBefore.sourceType, "agent");
    assert.equal(playerMemoryBefore.content, playerContent);
    assert.equal(typeof playerMemoryBefore.hasEmbedding, "boolean");

    const dreamerMemoryBefore = beforePrune.memories.find((memory) => memory.content === dreamerContent);
    assert.notEqual(dreamerMemoryBefore, undefined);
    assert.deepEqual(dreamerMemoryBefore, {
      id: dreamerMemId,
      category: "SEMANTIC_MEMORY",
      status: "active",
      sourceType: "dreamer",
      content: dreamerContent,
      hasEmbedding: false,
    });

    const staleNoteBefore = beforePrune.notes.find((note) => note.content === noteContent);
    assert.notEqual(staleNoteBefore, undefined);
    assert.deepEqual(Object.keys(staleNoteBefore).sort(), [
      "content",
      "id",
      "ongoingKind",
      "status",
      "writtenAtTotalDays",
    ]);
    assert.equal(typeof staleNoteBefore.id, "number");
    assert.equal(staleNoteBefore.status, "active");
    assert.equal(staleNoteBefore.ongoingKind, "aftermath");
    assert.equal(staleNoteBefore.writtenAtTotalDays, 2);
    assert.equal(staleNoteBefore.content, noteContent);

    assert.deepEqual(
      beforePrune.staleActiveNotes.map((note) => note.id),
      [staleNoteBefore.id],
    );
    const activeUnembeddedModelBefore = beforePrune.memories.filter(
      (memory) =>
        memory.status === "active" &&
        (memory.sourceType === "dreamer" || memory.sourceType === "historian") &&
        !memory.hasEmbedding,
    );
    assert.deepEqual(
      activeUnembeddedModelBefore.map((memory) => memory.id),
      [dreamerMemId],
    );
    assert.equal(beforePrune.unembeddedModelCount, activeUnembeddedModelBefore.length);
    assert.equal(beforePrune.storageHealthy, false);

    // Backfill the dreamer memory embedding and prune stale ongoing notes -> storageHealthy turns green.
    const embedDb = new DatabaseSync(dbPath);
    try {
      embedDb
        .prepare("INSERT INTO memory_embeddings (memory_id, embedding, model_id) VALUES (?, ?, ?)")
        .run(dreamerMemId, new Uint8Array([0, 0, 128, 63]), "test-local-q8");
    } finally {
      embedDb.close();
    }

    await pruneGameBuddyOngoingNotes({
      continuityId,
      runtimeCwd: rt.paths.runtimeCwd,
      saveId,
      currentTotalDays: 14,
    });
    const afterPrune = await auditFourteenDayStore({
      dbPath,
      continuityId,
      runtimeCwd: rt.paths.runtimeCwd,
      saveId,
      currentTotalDays: 14,
    });
    assert.deepEqual(afterPrune.staleActiveNotes, []);
    assert.deepEqual(
      afterPrune.memories.map((memory) => memory.id),
      beforePrune.memories.map((memory) => memory.id),
    );
    const dismissedNoteAfter = afterPrune.notes.find((note) => note.content === noteContent);
    assert.notEqual(dismissedNoteAfter, undefined);
    assert.deepEqual(dismissedNoteAfter, {
      id: staleNoteBefore.id,
      status: "dismissed",
      ongoingKind: "aftermath",
      writtenAtTotalDays: 2,
      content: noteContent,
    });
    const dreamerMemoryAfter = afterPrune.memories.find((memory) => memory.content === dreamerContent);
    assert.notEqual(dreamerMemoryAfter, undefined);
    assert.deepEqual(dreamerMemoryAfter, {
      id: dreamerMemId,
      category: "SEMANTIC_MEMORY",
      status: "active",
      sourceType: "dreamer",
      content: dreamerContent,
      hasEmbedding: true,
    });
    const playerMemoryAfter = afterPrune.memories.find((memory) => memory.content === playerContent);
    assert.notEqual(playerMemoryAfter, undefined);
    assert.equal(playerMemoryAfter.status, "active");
    assert.equal(playerMemoryAfter.hasEmbedding, playerMemoryBefore.hasEmbedding);
    const activeUnembeddedModelAfter = afterPrune.memories.filter(
      (memory) =>
        memory.status === "active" &&
        (memory.sourceType === "dreamer" || memory.sourceType === "historian") &&
        !memory.hasEmbedding,
    );
    assert.deepEqual(activeUnembeddedModelAfter, []);
    assert.equal(afterPrune.unembeddedModelCount, activeUnembeddedModelAfter.length);
    assert.deepEqual(afterPrune.exactNormalizedDuplicates, []);
    assert.equal(afterPrune.storageHealthy, true);

    const fatigue = analyzeFourteenDayFatigue([
      {
        dayOf: 1,
        id: "d01_preference_anchor",
        text: "雨天鞋湿先挂灶台边烘着，锅里热海带汤盛一碗。",
      },
      {
        dayOf: 14,
        id: "d14_week2_anti_repetition_closure",
        text: "这阵子最舒坦还是酒吧那晚，要是下雨就煮甜口板栗羹。",
      },
    ]);
    const handoff = buildDay14Handoff({
      continuityId,
      saveId,
      variant: "preference-flip",
      storeAudit: afterPrune,
      fatigue,
    });
    assert.deepEqual(Object.keys(handoff).sort(), [
      "continuityId",
      "fatigueSummary",
      "saveId",
      "schema",
      "storeAudit",
      "totalDays",
      "variant",
    ]);
    assert.equal(handoff.schema, "gamebuddy-day14-handoff/v1");
    assert.equal(handoff.continuityId, continuityId);
    assert.equal(handoff.saveId, saveId);
    assert.equal(handoff.totalDays, 14);
    assert.equal(handoff.variant, "preference-flip");
    assert.equal(handoff.storeAudit, afterPrune);
    assert.equal(handoff.fatigueSummary.totalTurns, fatigue.totalTurns);
    assert.equal(handoff.fatigueSummary.fatigued, fatigue.fatigued);
    assert.deepEqual(handoff.fatigueSummary.staleOverlapPairs, fatigue.staleOverlapPairs);
  } finally {
    await mkdir(root, { recursive: true }).catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
