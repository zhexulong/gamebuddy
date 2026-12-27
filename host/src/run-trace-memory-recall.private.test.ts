import assert from "node:assert/strict";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  createGameBuddyPlayerMemoryCrudFacade,
  resolveGameBuddyMemoryProjectPath,
} from "@cortexkit/pi-magic-context/memory";
import { setTurnRecallContext } from "@cortexkit/pi-magic-context/tavern";
import { companionArrivalFact } from "./companion-arrival-fact.js";
import { CompanionLoop } from "./companion-loop.js";
import { FACT_PRODUCER } from "./event-pump.js";
import { DEFAULT_IDENTITY_PROFILE } from "./identity-profile.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { createRunTrace, RUN_SPAN_NAMES } from "./run-trace.js";
import {
  type CompanionIdentity,
  createRuntimeWithFixedToolsCore,
  resolveRuntimePaths,
} from "./runtime-core.internal.js";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";
import { recallDiagnostics } from "./test-support/memory-recall-diagnostics.test-support.js";
import { openRunTraceMemoryDatabase } from "./run-trace-memory-recall.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const rootsToClean: string[] = [];
process.once("exit", () => {
  for (const root of rootsToClean) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup after Magic Context closes sqlite handles at exit.
    }
  }
});

function findContextDbPath(runtimeCwd: string): string {
  const base = join(runtimeCwd, ".cortexkit", "magic-context");
  throw new Error(`unused_placeholder:${base}`);
}

async function resolveContextDb(runtimeCwd: string): Promise<string> {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "context.db") found.push(full);
    }
  };
  walk(runtimeCwd);
  assert.equal(found.length, 1, `expected one context.db under ${runtimeCwd}, found ${found.length}`);
  return found[0]!;
}

test("memory.recall spans record injected <memory-recall> entries into RunTrace", async () => {
  const root = await canonicalTestRoot("mc-recall-trace-");
  rootsToClean.push(root);
  const continuityId = "continuity_recall_trace_01";
  const identity: CompanionIdentity = Object.freeze({
    continuityId,
    playerId: "player_recall_trace_01",
    saveId: "save_recall_trace_01",
    worldId: "world_recall_trace_01",
    companionId: "companion_recall_trace_01",
  });
  const trace = createRunTrace("trace-recall-test");
  const runtime = await createRuntimeWithFixedToolsCore(
    identity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "game_day_2_trace",
    undefined,
    "game",
    undefined,
    undefined,
    undefined,
    undefined,
    { trace },
  );
  try {
    const facade = createGameBuddyPlayerMemoryCrudFacade({
      continuityId,
      runtimeCwd: runtime.paths.runtimeCwd,
      profileId: DEFAULT_IDENTITY_PROFILE.profileId,
      profileRevision: DEFAULT_IDENTITY_PROFILE.revision,
    });
    const anecdote = await facade.create({
      continuityId,
      profileId: DEFAULT_IDENTITY_PROFILE.profileId,
      profileRevision: DEFAULT_IDENTITY_PROFILE.revision,
      content: `玩家喝咖啡最怕酸味，绝对不放酸浆果，只爱烤得微苦的原味咖啡。${"日常咖啡冲泡口味记录细节补充备忘。".repeat(25)}`,
    });
    const dbPath = await resolveContextDb(runtime.paths.runtimeCwd);
    const projectPath = resolveGameBuddyMemoryProjectPath(runtime.paths.runtimeCwd, continuityId);
    const db = openRunTraceMemoryDatabase(dbPath);
    try {
      db.prepare("UPDATE memories SET importance = 1, verification_status = 'unverified' WHERE content = ?").run(
        anecdote.content,
      );
      const now = 1_700_050_000_000;
      const stmt = db.prepare(
        `INSERT INTO memories (
          project_path, category, content, normalized_hash, source_type,
          seen_count, retrieval_count, first_seen_at, created_at, updated_at, last_seen_at,
          status, verification_status, importance
        ) VALUES (?, 'SEMANTIC_MEMORY', ?, ?, 'historian', 1, 0, ?, ?, ?, ?, 'active', 'verified', 95)`,
      );
      for (let i = 0; i < 80; i += 1) {
        const text = `Routine filler farm note #${i}: inspect fences and shipping bin every morning. `.repeat(15);
        stmt.run(projectPath, text, `hash-${i}-${text.length}`, now + i, now + i, now + i, now + i);
      }
    } finally {
      db.close();
    }

    runtime.sessionManager.appendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: "<world-state>07:00；第2天；农场</world-state>\n我们喝咖啡的时候最怕酸味和酸浆果，只喜欢烤得微苦的原味咖啡吗？",
        },
      ],
      timestamp: 1_700_050_010_000,
    });
    const out = await runtime.session.extensionRunner.emitContext(
      runtime.sessionManager.buildSessionContext().messages,
    );
    const tailText = JSON.stringify(out.at(-1));
    if (!tailText.includes("<memory-recall>"))
      assert.fail(
        `expected <memory-recall> in tail: ${tailText} diagnostics=${recallDiagnostics(runtime.paths.runtimeCwd, continuityId, "咖啡")}`,
      );
    const recallSpans = trace.spans().filter((span) => span.name === RUN_SPAN_NAMES.memoryRecall);
    assert.equal(recallSpans.length >= 1, true, "expected memory.recall span to be recorded in RunTrace");
    const hitSpan = recallSpans[0]!;
    assert.notEqual(hitSpan.endMs, null);
    assert.equal(hitSpan.attributes.mode, "ongoing_fts5");
    assert.ok(Number(hitSpan.attributes.fragments) >= 1);
    assert.match(String(hitSpan.attributes.entriesJson ?? ""), /酸|咖啡/u);
    void resolveRuntimePaths;
    void findContextDbPath;
  } finally {
    runtime.session.dispose();
  }
});

test("companion_arrival batch triggers reunion_greeting memory recall once via real host pump and built magic-context", async () => {
  const root = await canonicalTestRoot("mc-arrival-reunion-");
  rootsToClean.push(root);
  const continuityId = "continuity_arrival_reunion_01";
  const identity: CompanionIdentity = Object.freeze({
    continuityId,
    playerId: "player_arrival_reunion_01",
    saveId: "save_arrival_reunion_01",
    worldId: "world_arrival_reunion_01",
    companionId: "companion_arrival_reunion_01",
  });
  const trace = createRunTrace("trace-arrival-reunion");
  const runtime = await createRuntimeWithFixedToolsCore(
    identity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "game_day_5_reunion",
    undefined,
    "game",
    undefined,
    undefined,
    undefined,
    undefined,
    { trace },
  );
  try {
    const dbPath = await resolveContextDb(runtime.paths.runtimeCwd);
    const projectPath = resolveGameBuddyMemoryProjectPath(runtime.paths.runtimeCwd, continuityId);
    const db = openRunTraceMemoryDatabase(dbPath);
    const anchorCore = "你给我起的小名叫阿星，雨夜咱俩还在屋里分吃热乎土豆饼。";
    const anchor = `${anchorCore}${"记得那晚灶火暖融融的，咱俩约好不管多忙都要留一份热乎吃食。".repeat(6)}`;
    try {
      const now = 1_700_060_000_000;
      const stmt = db.prepare(
        `INSERT INTO memories (
          project_path, category, content, normalized_hash, source_type,
          seen_count, retrieval_count, first_seen_at, created_at, updated_at, last_seen_at,
          status, verification_status, importance
        ) VALUES (?, ?, ?, ?, 'historian', 1, 0, ?, ?, ?, ?, 'active', 'verified', ?)`,
      );
      stmt.run(
        projectPath,
        "SEMANTIC_MEMORY",
        anchor,
        `hash-arrival-anchor-${anchor.length}`,
        now + 66_500,
        now + 66_500,
        now + 66_500,
        now + 66_500,
        99,
      );
      for (let i = 0; i < 80; i += 1) {
        const filler = `Routine pinned farm guideline #${i}: keep tools tidy and lock coop door before dark. `.repeat(
          15,
        );
        const ts = now + i * 1000;
        stmt.run(
          projectPath,
          "SEMANTIC_MEMORY",
          filler,
          `hash-arrival-filler-${i}-${filler.length}`,
          ts,
          ts,
          ts,
          ts,
          99,
        );
      }
    } finally {
      db.close();
    }

    const delivered: string[] = [];
    const loop = new CompanionLoop({
      async sendUserMessage(text: string) {
        delivered.push(text);
      },
      async abort() {},
      clearQueue() {},
      async waitForIdle() {},
    } as never);
    const snapshot = Object.freeze({
      revision: 1,
      presentationLocale: "zh-CN",
      timeOfDay: 610,
      dayOfMonth: 5,
      seasonIndex: 0,
      year: 1,
      weather: "sunny",
      location: "FarmHouse",
    });
    loop.pump.enqueueFact(
      {
        source: "stardew_mod",
        kind: "snapshot",
        eventId: "snap_arrival_1",
        occurredAtMs: 1_700_060_001_000,
        correlationId: "snap_arrival_1",
        revision: 1,
        payload: snapshot,
      },
      FACT_PRODUCER.adapterIngress,
    );
    const arrival = companionArrivalFact(snapshot);
    assert.ok(arrival !== undefined);
    loop.pump.enqueueFact(arrival, FACT_PRODUCER.companionArrival);
    await loop.flush();
    assert.equal(delivered.length, 1);

    runtime.sessionManager.appendMessage({
      role: "user",
      content: [{ type: "text", text: delivered[0]! }],
      timestamp: 1_700_060_002_000,
    });
    const out = await runtime.session.extensionRunner.emitContext(
      runtime.sessionManager.buildSessionContext().messages,
    );
    const tailText = JSON.stringify(out.at(-1));
    if (!tailText.includes("<memory-recall>"))
      assert.fail(
        `expected <memory-recall> in arrival batch: ${tailText} diagnostics=${recallDiagnostics(runtime.paths.runtimeCwd, continuityId, "土豆饼")}`,
      );
    assert.ok(tailText.includes(anchorCore), `expected reunion anchor in arrival batch: ${tailText}`);
    const recallSpans = trace.spans().filter((span) => span.name === RUN_SPAN_NAMES.memoryRecall);
    assert.ok(recallSpans.some((span) => span.attributes.mode === "reunion_greeting"));
  } finally {
    runtime.session.dispose();
  }
});

test("Host Pump -> CompanionLoop -> Pi pushes structured partner/villager/post-outfit cues without touching removed items", async () => {
  const root = await canonicalTestRoot("mc-recall-structured-");
  rootsToClean.push(root);
  const continuityId = "continuity_recall_structured_01";
  const identity: CompanionIdentity = Object.freeze({
    continuityId,
    playerId: "player_recall_struct_01",
    saveId: "save_recall_struct_01",
    worldId: "world_recall_struct_01",
    companionId: "companion_recall_struct_01",
  });
  const trace = createRunTrace("trace-recall-structured");
  const runtime = await createRuntimeWithFixedToolsCore(
    identity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "game_structured_recall",
    undefined,
    "game",
    undefined,
    undefined,
    undefined,
    undefined,
    { trace },
  );
  try {
    const dbPath = await resolveContextDb(runtime.paths.runtimeCwd);
    const projectPath = resolveGameBuddyMemoryProjectPath(runtime.paths.runtimeCwd, continuityId);
    const db = openRunTraceMemoryDatabase(dbPath);
    const removedHat = "晴雨帽";
    const removedHatNote = `${"那顶旧晴雨帽早就收进箱底了。".repeat(16)}`;
    const episodeCore = "上周戴着草帽在鹈鹕镇碰见潘妮，你端着热咖啡笑了一路。";
    const episodeNote = `${episodeCore}${"风吹得路口树影晃悠，你还说下回想顺路带份热点心。".repeat(12)}`;
    try {
      const now = 1_700_070_000_000;
      const stmt = db.prepare(
        `INSERT INTO memories (
          project_path, category, content, normalized_hash, source_type,
          seen_count, retrieval_count, first_seen_at, created_at, updated_at, last_seen_at,
          status, verification_status, importance
        ) VALUES (?, ?, ?, ?, 'historian', 1, 0, ?, ?, ?, ?, 'active', 'verified', ?)`,
      );
      stmt.run(
        projectPath,
        "INTERACTION_EPISODE",
        removedHatNote,
        `hash-removed-hat-${now}`,
        now - 10_000,
        now - 10_000,
        now - 10_000,
        now - 10_000,
        90,
      );
      stmt.run(projectPath, "INTERACTION_EPISODE", episodeNote, `hash-episode-${now}`, now, now, now, now, 50);
      for (let i = 0; i < 80; i += 1) {
        const filler = `Routine pinned farm guideline #${i}: keep tools tidy and lock coop door before dark. `.repeat(
          15,
        );
        const ts = now + 10_000 + i;
        stmt.run(
          projectPath,
          "INTERACTION_EPISODE",
          filler,
          `hash-struct-filler-${i}-${filler.length}`,
          ts,
          ts,
          ts,
          ts,
          95,
        );
      }
    } finally {
      db.close();
    }

    const delivered: Array<{ text: string }> = [];
    const loop = new CompanionLoop({
      async sendUserMessage(text: string) {
        delivered.push({ text });
      },
      async abort() {},
      clearQueue() {},
      async waitForIdle() {},
    } as never);
    const sessionId = runtime.session.sessionManager.getSessionId();
    loop.attachTurnRecallContextSink((context) => setTurnRecallContext(sessionId, context));

    const snap1 = {
      revision: 1,
      presentationLocale: "zh-CN",
      timeOfDay: 1000,
      dayOfMonth: 8,
      seasonIndex: 0,
      year: 1,
      weather: "sunny",
      location: "Town",
      actionable: true,
      tile: { x: 20, y: 30 },
      otherFarmers: [
        {
          playerId: "2002",
          location: "Town",
          x: 21,
          y: 30,
          name: "MockPlayer",
          facing: "west",
          heldQualifiedItemId: "none",
          heldDisplayName: "none",
          doing: "idle",
          emote: "none",
          hatDisplayName: "晴雨帽",
          shirtDisplayName: "none",
          pantsDisplayName: "none",
          bootsDisplayName: "none",
          staminaBand: "normal",
          caughtDisplayName: "none",
          witnessedNpcEvents: [],
        },
      ],
    };
    const snap2 = {
      ...snap1,
      revision: 2,
      timeOfDay: 1010,
      otherFarmers: [
        {
          ...snap1.otherFarmers[0]!,
          heldQualifiedItemId: "(O)395",
          heldDisplayName: "咖啡",
          hatDisplayName: "草帽",
        },
      ],
      villagerWhereabouts: [
        {
          targetId: "v_penny",
          npcName: "Penny",
          displayName: "潘妮",
          location: "Town",
          x: 22,
          y: 30,
          inCurrentLocation: true,
        },
      ],
    };
    loop.pump.enqueueFact(
      {
        source: "stardew_mod",
        kind: "snapshot",
        eventId: "snap_1",
        occurredAtMs: 1_700_070_001_000,
        correlationId: "snap_1",
        revision: 1,
        payload: snap1,
      },
      FACT_PRODUCER.adapterIngress,
    );
    loop.pump.enqueueFact(
      {
        source: "stardew_mod",
        kind: "snapshot",
        eventId: "snap_2",
        occurredAtMs: 1_700_070_002_000,
        correlationId: "snap_2",
        revision: 2,
        payload: snap2,
      },
      FACT_PRODUCER.adapterIngress,
    );
    loop.pump.enqueuePlayerInput({
      source: "player_text",
      inputId: "in_chat_1",
      text: "我回来啦，你今天怎么样",
      locale: "zh-CN",
      timestampMs: 1_700_070_003_000,
    });
    await loop.flush();
    assert.equal(delivered.length, 1);

    runtime.sessionManager.appendMessage({
      role: "user",
      content: [{ type: "text", text: delivered[0]!.text }],
      timestamp: 1_700_070_004_000,
    });
    const out = await runtime.session.extensionRunner.emitContext(
      runtime.sessionManager.buildSessionContext().messages,
    );
    const tailText = JSON.stringify(out.at(-1));
    assert.ok(tailText.includes("<memory-recall>"), `expected <memory-recall>: ${tailText}`);
    const recallSection = tailText.slice(tailText.indexOf("<memory-recall>"));
    assert.ok(recallSection.includes(episodeCore), `expected structured episode hit: ${recallSection}`);
    assert.ok(!recallSection.includes(removedHat), `must not match removed hat: ${recallSection}`);
  } finally {
    runtime.session.dispose();
  }
});
