import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { resolveGameBuddyMemoryProjectPath, setDeclaredProjectIdentity } from "@cortexkit/pi-magic-context/memory";
import { registerMemoryRecallObserver } from "@cortexkit/pi-magic-context/tavern";
import type { Snapshot } from "../../games/stardew/bridge/protocol.js";
import { bindWindowsStaleLockReclaimer } from "../../path-lock.js";
import { createCompanionRuntime } from "../../runtime.js";
import { SharedPremisesStore, sharedPremisesStorePath } from "../../shared-premises-store.js";
import { canonicalTestRoot } from "../../test-support/canonical-test-root.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "../../windows-stale-lock-reclaimer/index.js";
import {
  buildMorningValleyDigest,
  createMaterializerExperienceBridge,
  createStardewExperienceSummaryTracker,
  summarizeRecentRhythm,
} from "./stardew-experience-summary.js";

function sampleSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    revision: 1,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 50, y: 12 },
    stamina: 240,
    health: 100,
    actionable: true,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [],
    presentationLocale: "zh-CN",
    exhausted: false,
    timeOfDay: 1920,
    dayOfMonth: 5,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    currentTool: "(T)Scythe",
    currentToolSlot: 0,
    toolSlots: [],
    inventoryItemFacts: [],
    cropTargets: [],
    ...overrides,
  } as unknown as Snapshot;
}

test("createStardewExperienceSummaryTracker records neutral factual activities, flushes on day change, and stays idempotent", async () => {
  const written: Array<{ continuityId: string; runtimeCwd: string; content: string; sourceSessionId?: string }> = [];
  const tracker = createStardewExperienceSummaryTracker({
    continuityId: "cont_1",
    runtimeCwd: "C:/tmp/runtime-1",
    sourceSessionId: "game-1",
    locale: "zh-CN",
    recorder: async (entry) => {
      written.push(entry);
      return { recorded: true, stateToken: `tok_${written.length}`, archivedCount: 0 };
    },
  });

  // Empty session records nothing.
  assert.equal(await tracker.flush(), false);
  assert.equal(written.length, 0);

  const day5 = sampleSnapshot({ dayOfMonth: 5, seasonIndex: 0, weather: "sunny" });
  tracker.observeProgramNodes(
    [
      { actionId: "cut_weeds", state: "succeeded" },
      { actionId: "harvest_crop", state: "succeeded" },
      { actionId: "machine_load", state: "succeeded" },
    ],
    day5,
  );
  tracker.observeActionOutcome("sit_seat", "succeeded", undefined, day5);

  // Day advances to day 6: flushes day 5 automatically and resets counters for day 6.
  const day6 = sampleSnapshot({ dayOfMonth: 6, seasonIndex: 0, weather: "rain" });
  await tracker.observeWorldFact(
    {
      source: "stardew_mod",
      kind: "world_fact",
      semanticKind: "day_started",
      eventId: "day_6",
      sourceEventId: "day_6",
      correlationId: "day_6",
      revision: 10,
      observedTick: 10,
      occurredAtMs: 1000,
      payload: { kind: "day_started" },
    },
    day6,
  );

  assert.equal(written.length, 1);
  assert.match(written[0]!.content, /第1年春第5天/u);
  assert.match(written[0]!.content, /晴/u);
  assert.match(written[0]!.content, /清理地里杂草与石块/u);
  assert.match(written[0]!.content, /照料并收种作物/u);
  assert.match(written[0]!.content, /使用小桶或加工机器/u);
  assert.match(written[0]!.content, /坐在椅凳旁歇脚/u);
  assert.doesNotMatch(
    written[0]!.content,
    /开心|难过|生气|亲近|喜欢/u,
    "must emit purely neutral facts without emotion bias",
  );

  // Flushing again with no new day-6 work emits nothing.
  assert.equal(await tracker.flush(), false);
  assert.equal(written.length, 1);

  // Day-6 rain pass-out records neutrally and flushes once on teardown.
  await tracker.observeWorldFact(
    {
      source: "stardew_mod",
      kind: "world_fact",
      semanticKind: "night_ended_pass_out",
      eventId: "pass_out_6",
      sourceEventId: "pass_out_6",
      correlationId: "pass_out_6",
      revision: 20,
      observedTick: 20,
      occurredAtMs: 2000,
      payload: { kind: "night_ended_pass_out" },
    },
    day6,
  );
  assert.equal(await tracker.flush(), true);
  assert.equal(await tracker.flush(), false, "duplicate close flush must be idempotent");
  assert.equal(written.length, 2);
  assert.match(written[1]!.content, /第1年春第6天（雨）/u);
  assert.match(written[1]!.content, /熬太晚在野外晕倒/u);
});

test("flushed game experience episode is recalled in Chat <memory-recall> via CJK FTS5 and observed by recall tracer", async () => {
  const root = await canonicalTestRoot("stardew-exp-recall-");
  const continuityId = "continuity_exp_recall_01";
  const identity = Object.freeze({
    continuityId,
    playerId: "player_exp_01",
    saveId: "save_exp_01",
    worldId: "world_exp_01",
    companionId: "companion_exp_01",
  });
  let gameRuntime: Awaited<ReturnType<typeof createCompanionRuntime>> | undefined;
  let chatRuntime: Awaited<ReturnType<typeof createCompanionRuntime>> | undefined;
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  try {
    gameRuntime = await createCompanionRuntime(
      identity,
      root,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      "game_exp_01",
      undefined,
      "game",
    );
    const savedRuntimeCwd = gameRuntime.paths.runtimeCwd;
    const tracker = createStardewExperienceSummaryTracker({
      continuityId,
      runtimeCwd: savedRuntimeCwd,
      sourceSessionId: "game_exp_01",
      locale: "zh-CN",
    });
    const day5 = sampleSnapshot({ dayOfMonth: 5, seasonIndex: 0, weather: "sunny" });
    tracker.observeProgramNodes(
      [
        { actionId: "cut_weeds", state: "succeeded" },
        { actionId: "machine_load", state: "succeeded" },
      ],
      day5,
    );
    tracker.observeActionOutcome("sit_seat", "succeeded", undefined, day5);
    assert.equal(await tracker.flush(), true);
    gameRuntime.session.dispose();
    gameRuntime = undefined;

    chatRuntime = await createCompanionRuntime(
      identity,
      root,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      "chat_exp_01",
      undefined,
      "chat",
    );
    const observed: Array<{ mode: string; memoryIds: readonly number[]; previewText: string }> = [];
    const unregister = registerMemoryRecallObserver(chatRuntime.piSessionId, (obs) => {
      observed.push({
        mode: obs.mode,
        memoryIds: obs.memoryIds,
        previewText: obs.entries.map((entry) => entry.preview).join(" | "),
      });
    });
    try {
      const prompt = "今天白天我们在农场照看小桶、清杂草和坐下歇脚的事，你还记得吗？";
      chatRuntime.sessionManager.appendMessage({
        role: "user",
        content: [{ type: "text", text: prompt }],
        timestamp: 1_700_030_001_000,
      });
      const out = await chatRuntime.session.extensionRunner.emitContext(
        chatRuntime.sessionManager.buildSessionContext().messages,
      );
      const textOfMsg = (msg: unknown): string => {
        const content = (msg as { content?: unknown } | undefined)?.content;
        if (typeof content === "string") return content;
        if (!Array.isArray(content)) return "";
        return content
          .filter(
            (p: unknown): p is { type: "text"; text: string } =>
              typeof p === "object" &&
              p !== null &&
              (p as { type?: unknown }).type === "text" &&
              typeof (p as { text?: unknown }).text === "string",
          )
          .map((p) => p.text)
          .join("\n");
      };
      // 1) When <= m[0] budget, the flushed Game episode is directly mounted inside Chat's <project-memory> prefix!
      const headText = textOfMsg(out[0]);
      assert.match(headText, /<project-memory>/u);
      assert.match(headText, /使用小桶或加工机器/u);
    } finally {
      unregister();
      chatRuntime.session.dispose();
      chatRuntime = undefined;
    }

    // 2) Push the flushed Game episode out of m[0]'s top-importance prefix budget with higher-importance semantic entries,
    // then verify a fresh Chat session recalls the long-tail episode via CJK FTS5 (<memory-recall>) and reports it via registerMemoryRecallObserver.
    const findContextDbPath = (dir: string): string => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          const hit = findContextDbPath(fullPath);
          if (hit) return hit;
        } else if (entry.name === "context.db") {
          return fullPath;
        }
      }
      return "";
    };
    const contextDbPath = findContextDbPath(savedRuntimeCwd);
    assert.ok(contextDbPath.length > 0, "expected context.db inside runtime root");
    const db = new DatabaseSync(contextDbPath);
    try {
      const projectPath = resolveGameBuddyMemoryProjectPath(savedRuntimeCwd, continuityId);
      const now = Date.now() + 10_000;
      const insertStmt = db.prepare(
        `INSERT INTO memories (
          project_path, category, content, normalized_hash, source_type,
          seen_count, retrieval_count, first_seen_at, created_at, updated_at, last_seen_at,
          status, verification_status, importance
        ) VALUES (?, 'SEMANTIC_MEMORY', ?, ?, 'historian', 1, 0, ?, ?, ?, ?, 'active', 'verified', 95)`,
      );
      // Insert 700 tiny high-importance memories (~12 tokens each) so greedy packing leaves <15 tokens,
      // guaranteeing a small (~40-token) long-tail episode is genuinely evicted from m[0] <project-memory>.
      db.exec("BEGIN IMMEDIATE");
      try {
        for (let i = 0; i < 700; i += 1) {
          const content = `Sprinkler #${i}: ok.`;
          const hash = createHash("sha256").update(`${i}:${content}`).digest("hex");
          insertStmt.run(projectPath, content, hash, now + i, now + i, now + i, now + i);
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        assert.ok(err instanceof Error, `seed transaction failed: ${String(err)}`);
        throw err;
      }
    } finally {
      db.close();
    }

    chatRuntime = await createCompanionRuntime(
      identity,
      root,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      "chat_exp_02",
      undefined,
      "chat",
    );
    const tailObserved: Array<{ mode: string; memoryIds: readonly number[]; previewText: string }> = [];
    const unregisterTail = registerMemoryRecallObserver(chatRuntime.piSessionId, (obs) => {
      tailObserved.push({
        mode: obs.mode,
        memoryIds: obs.memoryIds,
        previewText: obs.entries.map((entry) => entry.preview).join(" | "),
      });
    });
    try {
      const prompt = "今天白天我们在农场照看小桶、清杂草和坐下歇脚的事，你还记得吗？";
      chatRuntime.sessionManager.appendMessage({
        role: "user",
        content: [{ type: "text", text: prompt }],
        timestamp: 1_700_030_100_000,
      });
      const out2 = await chatRuntime.session.extensionRunner.emitContext(
        chatRuntime.sessionManager.buildSessionContext().messages,
      );
      const textOfMsg2 = (msg: unknown): string => {
        const content = (msg as { content?: unknown } | undefined)?.content;
        if (typeof content === "string") return content;
        if (!Array.isArray(content)) return "";
        return content
          .filter(
            (p: unknown): p is { type: "text"; text: string } =>
              typeof p === "object" &&
              p !== null &&
              (p as { type?: unknown }).type === "text" &&
              typeof (p as { text?: unknown }).text === "string",
          )
          .map((p) => p.text)
          .join("\n");
      };
      const headText2 = textOfMsg2(out2[0]);
      const tailText2 = textOfMsg2(out2[out2.length - 1]);
      assert.doesNotMatch(headText2, /使用小桶或加工机器/u, "long-tail episode should be evicted from m[0]");
      assert.match(tailText2, /<memory-recall>/u, "Chat turn should receive <memory-recall>");
      assert.match(tailText2, /使用小桶或加工机器/u, "CJK FTS5 should recall the long-tail Game experience episode");
      assert.ok(
        tailObserved.some((obs) => obs.mode === "ongoing_fts5" && /使用小桶或加工机器/u.test(obs.previewText)),
        `expected ongoing_fts5 recall observation referencing episode, got ${JSON.stringify(tailObserved)}`,
      );
    } finally {
      unregisterTail();
    }
  } finally {
    gameRuntime?.session.dispose();
    chatRuntime?.session.dispose();
    setDeclaredProjectIdentity(undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

test("createMaterializerExperienceBridge does not steal buffered launch facts before primary onFact subscriber registers", async () => {
  const bufferedFacts = [
    {
      source: "stardew_mod" as const,
      kind: "world_fact" as const,
      semanticKind: "multiplayer_chat",
      eventId: "multiplayer_chat_321_4",
      sourceEventId: "multiplayer_chat_321_4",
      correlationId: "multiplayer_chat_321_4",
      revision: 0,
      observedTick: 321,
      occurredAtMs: 1000,
      payload: { speaker: "MockPlayer", text: "记住我们说好的：地里那棵长了青苔的树先别动。" },
    },
  ];
  const listeners = new Set<(fact: (typeof bufferedFacts)[number]) => void>();
  const onFact = (listener: (fact: (typeof bufferedFacts)[number]) => void) => {
    listeners.add(listener);
    for (const fact of bufferedFacts.splice(0)) {
      for (const l of [...listeners]) l(fact);
    }
    return () => {
      listeners.delete(listener);
    };
  };

  const bridge = createMaterializerExperienceBridge({
    continuityId: "cont_boot",
    runtimeCwd: "C:/tmp/runtime-boot",
    sourceSessionId: "game-boot",
    locale: "zh-CN",
    readSnapshot: () => null,
    settledDigestKind: "program_settled_digest",
  });
  const primarySeen: string[] = [];
  onFact((fact) => {
    primarySeen.push(fact.eventId);
  });
  assert.deepEqual(
    primarySeen,
    ["multiplayer_chat_321_4"],
    "primary consumer (CompanionHostService) must receive buffered opening multiplayer_chat facts",
  );
  const detach = (bridge as unknown as { attachFactSource?: (fn: typeof onFact) => () => void }).attachFactSource?.(
    onFact,
  );
  assert.equal(typeof detach, "function", "bridge exposes attachFactSource for post-host attachment");
  await bridge.flushAndDispose();
});

test("createStardewExperienceSummaryTracker writes canonical-evidence SharedPremises at day boundary and respects player lock", async () => {
  const root = await canonicalTestRoot("gb-exp-premises-");
  const tracker = createStardewExperienceSummaryTracker({
    continuityId: "cont_prem",
    runtimeCwd: root,
    sourceSessionId: "game-prem",
    locale: "zh-CN",
    recorder: async () => ({ recorded: false, stateToken: "", archivedCount: 0 }),
  });

  // Boot without any canonical activity must NOT fabricate a shared premise.
  const emptySynced = await (
    tracker as unknown as {
      syncSharedPremisesForDayBoundary: (input: { saveId: string; totalDays: number | null }) => Promise<boolean>;
    }
  ).syncSharedPremisesForDayBoundary({ saveId: "save_prem", totalDays: 4 });
  assert.equal(emptySynced, false);

  const day4 = sampleSnapshot({ dayOfMonth: 4, seasonIndex: 0, weather: "sunny" });
  tracker.observeProgramNodes([{ actionId: "harvest_crop", state: "succeeded" }], day4);
  (
    tracker as unknown as {
      observeActionOutcome: (
        actionId: string,
        state: string,
        reasonCode?: string,
        snapshot?: Snapshot | null,
        executionId?: string,
      ) => void;
    }
  ).observeActionOutcome("sit_seat", "succeeded", undefined, day4, "exec_sit_1");

  const day5 = sampleSnapshot({ dayOfMonth: 5, seasonIndex: 0, weather: "rain" });
  await tracker.observeWorldFact(
    {
      source: "stardew_mod",
      kind: "world_fact",
      semanticKind: "day_started",
      eventId: "day_started_5",
      sourceEventId: "day_started_5",
      correlationId: "day_started_5",
      revision: 11,
      observedTick: 11,
      occurredAtMs: 2000,
      payload: { kind: "day_started" },
    },
    day5,
  );

  const synced = await (
    tracker as unknown as {
      syncSharedPremisesForDayBoundary: (input: { saveId: string; totalDays: number | null }) => Promise<boolean>;
    }
  ).syncSharedPremisesForDayBoundary({ saveId: "save_prem", totalDays: 5 });
  assert.equal(synced, true);

  const store = new SharedPremisesStore(sharedPremisesStorePath(root));
  const record = await store.read("save_prem", { currentTotalDays: 5 });
  assert.equal(record.origin, "historian");
  assert.equal(record.writtenAtTotalDays, 4);
  assert.match(record.premisesText ?? "", /在地里照看收种庄稼/u);
  assert.match(record.premisesText ?? "", /椅凳旁歇着/u);
  assert.ok(record.canonicalEvidenceIds.includes("receipt:exec_sit_1"));

  // Player-edited lock must prevent overwrite on subsequent days.
  await store.applyPlayerEdit("save_prem", "玩家亲自写下的约定：下雨天一起去钓鱼。");
  tracker.observeProgramNodes([{ actionId: "fish_here", state: "succeeded" }], day5);
  await (
    tracker as unknown as {
      syncSharedPremisesForDayBoundary: (input: { saveId: string; totalDays: number | null }) => Promise<boolean>;
    }
  ).syncSharedPremisesForDayBoundary({ saveId: "save_prem", totalDays: 6 });
  const afterPlayerLock = await store.read("save_prem", { currentTotalDays: 6 });
  assert.equal(afterPlayerLock.premisesText, "玩家亲自写下的约定：下雨天一起去钓鱼。");
  assert.equal(afterPlayerLock.playerLocked, true);
  await rm(root, { recursive: true, force: true });
});

test("experience episodes keep bounded concrete places, fish, and items without wire ids", async () => {
  const written: Array<{ content: string }> = [];
  const tracker = createStardewExperienceSummaryTracker({
    continuityId: "cont_concrete",
    runtimeCwd: "C:/tmp/runtime-concrete",
    sourceSessionId: "game-concrete",
    locale: "zh-CN",
    recorder: async (entry) => {
      written.push(entry);
      return { recorded: true, stateToken: "tok_concrete", archivedCount: 0 };
    },
  });
  const town = sampleSnapshot({
    dayOfMonth: 2,
    location: "Town",
    locationDisplayName: "鹈鹕镇",
    cropTargets: [{ targetId: "crop_1", x: 50, y: 12, cropId: "1", displayName: "防风草" }] as unknown as NonNullable<
      Snapshot["cropTargets"]
    >,
    seedSupplyTargets: [{ qualifiedItemId: "(O)472", displayName: "防风草种子" }] as unknown as NonNullable<
      Snapshot["seedSupplyTargets"]
    >,
  });
  tracker.observeActionOutcome("fish_here", "succeeded", undefined, town, "exec_fish", {
    detail: "location=Town;target=water_1;tile=12,20;caught_qualified_item_id=(O)136;display_name=太阳鱼;fish_size=12",
  });
  tracker.observeActionOutcome("shop_purchase", "succeeded", undefined, town, "exec_shop", {
    detail: "shop=SeedShop;location=Town;item=(O)472;purchased=1;gained=1",
  });
  tracker.observeActionOutcome("harvest_crop", "succeeded", undefined, town, "exec_harvest", {
    detail: "location=Town;tile=50,12;item=(O)400;crop=1",
  });
  assert.equal(await tracker.flush(), true);
  const content = written[0]?.content ?? "";
  assert.match(content, /鹈鹕镇/u);
  assert.match(content, /太阳鱼/u);
  assert.match(content, /防风草种子/u);
  assert.match(content, /防风草/u);
  assert.doesNotMatch(content, /\(O\)\d+/u);
});

test("experience episodes keep localized live location names in concrete place nouns", async () => {
  const written: Array<{ content: string }> = [];
  const tracker = createStardewExperienceSummaryTracker({
    continuityId: "cont_localized",
    runtimeCwd: "C:/tmp/runtime-localized",
    sourceSessionId: "game-localized",
    locale: "zh-CN",
    recorder: async (entry) => {
      written.push(entry);
      return { recorded: true, stateToken: "tok_localized", archivedCount: 0 };
    },
  });
  const town = sampleSnapshot({
    dayOfMonth: 6,
    location: "鹈鹕镇",
    locationDisplayName: "鹈鹕镇",
    seedSupplyTargets: [{ qualifiedItemId: "(O)472", displayName: "防风草种子" }],
  }) as unknown as Snapshot;
  tracker.observeActionOutcome("shop_purchase", "succeeded", undefined, town, "exec_town", {
    detail: "location=鹈鹕镇;item=(O)472;purchased=1;gained=1",
  });
  tracker.observeActionOutcome("water_crop", "succeeded", undefined, town, "exec_water");
  assert.equal(await tracker.flush(), true);
  const content = written[0]?.content ?? "";
  assert.match(content, /去过地点：鹈鹕镇/u);
  assert.match(content, /具体见闻：防风草种子/u);
});
test("summarizeRecentRhythm reports measured visited vs unvisited places and marks missing history honestly", () => {
  const days = [
    { year: 1, seasonIndex: 0, dayOfMonth: 3, visitedLocations: ["Town", "Beach"] },
    { year: 1, seasonIndex: 0, dayOfMonth: 4, visitedLocations: ["鹈鹕镇"] },
    { year: 1, seasonIndex: 0, dayOfMonth: 5, visitedLocations: [] },
  ];
  const measured = summarizeRecentRhythm({ days, knownLocations: ["Town", "Beach", "Mine"], locale: "zh-CN" });
  assert.match(measured, /最近3天地点/u);
  assert.match(measured, /鹈鹕镇|Town/u);
  assert.match(measured, /未到访.*Mine/u);
  assert.doesNotMatch(measured, /应该|建议|必须|可以/u, "rhythm summary must stay purely factual");

  const missingDay = summarizeRecentRhythm({
    days: [{ year: 1, seasonIndex: 0, dayOfMonth: 5, visitedLocations: null }],
    knownLocations: ["Town", "Mine"],
    locale: "zh-CN",
  });
  assert.match(missingDay, /未测量/u);
  assert.doesNotMatch(missingDay, /未到访\s*Mine/u, "must not claim unvisited when the day was not measured");

  const partial = summarizeRecentRhythm({
    days: [
      { year: 1, seasonIndex: 0, dayOfMonth: 4, visitedLocations: ["Town"] },
      { year: 1, seasonIndex: 0, dayOfMonth: 5, visitedLocations: null },
    ],
    knownLocations: ["Town", "Mine"],
  });
  assert.match(partial, /未测量/u);
  assert.match(partial, /未到访：未测量/u);

  const none = summarizeRecentRhythm({ days: [], locale: "en-US" });
  assert.match(none, /not measured/u);
});

test("buildMorningValleyDigest renders only present Snapshot facts and zero coaching or imperatives", () => {
  const full = sampleSnapshot({
    dayOfMonth: 5,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    money: 350,
    stamina: 240,
    deepestMineLevel: 12,
    mailboxTargets: [
      { targetId: "mailbox_1", location: "Farm", x: 1, y: 1, pendingCount: 2 },
      { targetId: "mailbox_2", location: "Farm", x: 2, y: 1, pendingCount: 1 },
    ] as unknown as NonNullable<Snapshot["mailboxTargets"]>,
    shopTargets: [
      {
        targetId: "shop_1",
        shopId: "SeedShop",
        ownerName: "Pierre",
        location: "Town",
        ownerTileX: 1,
        ownerTileY: 1,
        ownerInReach: true,
        stockCount: 2,
        stockItemIds: [],
      },
    ] as unknown as NonNullable<Snapshot["shopTargets"]>,
  });
  const rhythm = summarizeRecentRhythm({
    days: [
      { year: 1, seasonIndex: 0, dayOfMonth: 4, visitedLocations: ["Town"] },
      { year: 1, seasonIndex: 0, dayOfMonth: 5, visitedLocations: [] },
    ],
    knownLocations: ["Town", "Mine"],
  });
  const digest = buildMorningValleyDigest(full, rhythm);
  assert.ok(digest);
  assert.match(digest, /第1年春第5天/u);
  assert.match(digest, /晴/u);
  assert.match(digest, /邮箱待取邮件：3 封/u);
  assert.match(digest, /可见商店：1 家（Pierre）/u);
  assert.match(digest, /金币 350/u);
  assert.match(digest, /体力 240/u);
  assert.match(digest, /矿洞最深第 12 层/u);
  assert.match(digest, /最近2天地点/u);
  assert.doesNotMatch(digest, /应该|建议|必须|记得|别忘|可以|去/u, "morning digest must stay purely factual");

  const sparse = sampleSnapshot({ dayOfMonth: 6, seasonIndex: 0, year: 1, weather: "rain" });
  const sparseDigest = buildMorningValleyDigest(sparse);
  assert.ok(sparseDigest);
  assert.match(sparseDigest, /第1年春第6天/u);
  assert.doesNotMatch(
    sparseDigest,
    /邮箱|商店|金币|矿洞|最近2天/u,
    "missing Snapshot fields must be omitted, not invented",
  );
  assert.equal(buildMorningValleyDigest(null), null);
});

test("formatLivedExperienceForReflection returns null when empty and summarizes receipts, places, off-farm activity, and obstacles", async () => {
  const tracker = createStardewExperienceSummaryTracker({
    continuityId: "cont_lived",
    runtimeCwd: "C:/tmp/runtime-lived",
    sourceSessionId: "game-lived",
    locale: "zh-CN",
    recorder: async () => ({ recorded: true, stateToken: "tok_lived", archivedCount: 0 }),
  });
  assert.equal(tracker.formatLivedExperienceForReflection(), null);

  const town = sampleSnapshot({
    dayOfMonth: 5,
    location: "Town",
    locationDisplayName: "鹈鹕镇",
    deepestMineLevel: 8,
    mailboxTargets: [
      { targetId: "mailbox_1", location: "Farm", x: 1, y: 1, pendingCount: 2 },
    ] as unknown as NonNullable<Snapshot["mailboxTargets"]>,
    shopTargets: [
      {
        targetId: "shop_1",
        shopId: "SeedShop",
        ownerName: "Pierre",
        location: "Town",
        ownerTileX: 1,
        ownerTileY: 1,
        ownerInReach: true,
        stockCount: 2,
        stockItemIds: [],
      },
    ] as unknown as NonNullable<Snapshot["shopTargets"]>,
  });
  tracker.observeActionOutcome("talk_to_npc", "succeeded", undefined, town, "exec_npc", {
    detail: "location=Town;npc=Pierre;tile=12,20",
  });
  tracker.observeActionOutcome("shop_purchase", "succeeded", undefined, town, "exec_shop", {
    detail: "location=Town;item=(O)472;display_name=防风草种子;gained=1",
  });
  tracker.observeActionOutcome("claim_mail_attachment", "succeeded", undefined, town, "exec_mail", {
    detail: "location=Farm;mail_id=spring_2;pending_before=1;pending_after=0",
  });
  tracker.observeActionOutcome("enter_mine", "succeeded", undefined, town, "exec_mine");
  tracker.observeActionOutcome("break_rock", "refused", "stone_requires_upgrade", town, "exec_refused");
  tracker.observeActionOutcome("cut_weeds", "failed", "clear_step_blocked", town, "exec_blocked");

  // A successful day flush must not erase the lived-experience ledger.
  tracker.observeProgramNodes([{ actionId: "harvest_crop", state: "succeeded" }], town);
  assert.equal(await tracker.flush(), true);

  const summary = tracker.formatLivedExperienceForReflection();
  assert.ok(summary);
  assert.match(summary, /实况回执：成功 \d+ 次，受阻 \d+ 次/u);
  assert.match(summary, /去过地点：鹈鹕镇/u);
  assert.match(summary, /非农场活动：/u);
  assert.match(summary, /与村民打交道/u);
  assert.match(summary, /接触的村民：Pierre/u);
  assert.match(summary, /邮件：/u);
  assert.match(summary, /商店：/u);
  assert.match(summary, /矿洞：最深到达第 8 层/u);
  assert.match(summary, /受阻记录：/u);
  assert.match(summary, /stone_requires_upgrade/u);
  assert.match(summary, /最近1天地点/u);
  assert.doesNotMatch(summary, /应该|建议|必须|记得|别忘|可以/u, "lived experience summary must stay purely factual");
});
