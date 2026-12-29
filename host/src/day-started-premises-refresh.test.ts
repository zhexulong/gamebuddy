import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";

import { DEFAULT_IDENTITY_PROFILE, writeIdentityProfile } from "./identity-profile.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { type CompanionIdentity, createRuntimeWithFixedToolsCore } from "./runtime-core.internal.js";
import { SharedPremisesStore, sharedPremisesStorePath } from "./shared-premises-store.js";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const roots: string[] = [];
process.once("exit", () => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Disposable test root.
    }
  }
});

test("day_started keeps systemPrompt byte-identical for KV prefix cache and delivers premise updates as a trailing turn message once settled", async () => {
  const root = await canonicalTestRoot("gb-day-refresh-");
  roots.push(root);
  const identity: CompanionIdentity = Object.freeze({
    continuityId: "continuity_day_refresh",
    playerId: "player_day_refresh",
    saveId: "save_day_refresh",
    worldId: "world_day_refresh",
    companionId: "companion_day_refresh",
  });

  const runtime = await createRuntimeWithFixedToolsCore(
    identity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "game_day_refresh",
    undefined,
    "game",
  );

  try {
    const initialSystemPrompt = runtime.session.systemPrompt;
    await writeIdentityProfile(runtime.paths.identityProfilePath, DEFAULT_IDENTITY_PROFILE);
    const store = new SharedPremisesStore(sharedPremisesStorePath(runtime.paths.runtimeCwd));
    await store.applyHistorianUpdate(identity.saveId!, {
      premisesText: "刚搬来那两天各自忙各自的，昨晚一起吃过防风草汤。",
      canonicalEvidenceIds: ["world_fact:wf_soup"],
      latestEvidenceAtMs: 1_000,
      writtenAtTotalDays: 2,
    });

    const emitTurnStart = () =>
      runtime.session.extensionRunner.emitBeforeAgentStart(
        { messageType: "user", prompt: "早安", images: [] },
        { cwd: runtime.paths.runtimeCwd, customPrompt: runtime.session.systemPrompt },
      );

    // Unsettled reflect must defer cleanly without altering prompt or queueing an update message.
    const deferred = await runtime.refreshSharedPremisesAtDayBoundary({
      currentTotalDays: 3,
      reflectSettled: false,
    });
    assert.deepEqual(deferred, { refreshed: false, reason: "deferred_reflect_unsettled" });
    assert.equal(runtime.session.systemPrompt, initialSystemPrompt);
    assert.equal(
      (await emitTurnStart()).messages.some((m) => m.customType === "gamebuddy_shared_premises_update"),
      false,
    );

    // Settled reflect with changed premises keeps systemPrompt byte-identical and queues one trailing turn update.
    const refreshed = await runtime.refreshSharedPremisesAtDayBoundary({
      currentTotalDays: 3,
      reflectSettled: true,
    });
    assert.deepEqual(refreshed, { refreshed: true, reason: "day_started_updated" });
    assert.equal(runtime.session.systemPrompt, initialSystemPrompt);
    const updatedStart = await emitTurnStart();
    const updateMsg = updatedStart.messages.find((m) => m.customType === "gamebuddy_shared_premises_update");
    assert.ok(updateMsg, "updated shared premises must arrive as a trailing turn message");
    assert.match(
      String(updateMsg.content),
      /<<<SHARED PREMISES[\s\S]*刚搬来那两天各自忙各自的[\s\S]*SHARED PREMISES>>>/u,
    );

    // One-shot delivery + intra-day check with no change preserves prefix byte-identically and sends no repeat.
    const unchanged = await runtime.refreshSharedPremisesAtDayBoundary({
      currentTotalDays: 3,
      reflectSettled: true,
    });
    assert.deepEqual(unchanged, { refreshed: false, reason: "unchanged" });
    assert.equal(
      (await emitTurnStart()).messages.some((m) => m.customType === "gamebuddy_shared_premises_update"),
      false,
    );
    assert.equal(runtime.session.systemPrompt, initialSystemPrompt);

    // Rolling back save totalDays filters out future day-2 premise via trailing withdrawal notice, never mutating systemPrompt.
    const rolledBack = await runtime.refreshSharedPremisesAtDayBoundary({
      currentTotalDays: 1,
      reflectSettled: true,
    });
    assert.deepEqual(rolledBack, { refreshed: true, reason: "day_started_updated" });
    assert.equal(runtime.session.systemPrompt, initialSystemPrompt);
    const rollbackStart = await emitTurnStart();
    const rollbackMsg = rollbackStart.messages.find((m) => m.customType === "gamebuddy_shared_premises_update");
    assert.ok(rollbackMsg, "rolled-back premises must emit an explicit withdrawal update at the turn tail");
    assert.equal(String(rollbackMsg.content).includes("刚搬来那两天各自忙各自的"), false);
    assert.match(String(rollbackMsg.content), /已撤回/u);
  } finally {
    runtime.session.dispose();
  }
});

test("createGameDayStartedHandler triggers background reflect per day boundary and defers refresh while in flight", async () => {
  const mod = await import(
    "./extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js"
  );
  const factory = (mod as Record<string, unknown>).createGameDayStartedHandler as
    | ((
        continuityId: string,
        saveId: string,
        runtime: Readonly<{
          paths: Readonly<{ runtimeCwd: string }>;
          refreshSharedPremisesAtDayBoundary: (
            args: Readonly<{ currentTotalDays?: number; reflectSettled: boolean }>,
          ) => Promise<unknown>;
        }>,
        deps?: Readonly<{
          pruneOngoingNotes?: (
            args: Readonly<{ continuityId: string; runtimeCwd: string; saveId: string; currentTotalDays: number }>,
          ) => Promise<number>;
          runBackgroundReflect?: (runtimeCwd: string) => Promise<unknown>;
          syncSharedPremisesForDayBoundary?: (totalDays: number | null) => Promise<void>;
        }>,
      ) => (args: Readonly<{ totalDays: number | null }>) => Promise<void>)
    | undefined;
  assert.equal(typeof factory, "function", "createGameDayStartedHandler must be exported for day-boundary tests");
  const root = await canonicalTestRoot("gb-day-reflect-");
  roots.push(root);
  const refreshCalls: Array<Readonly<{ currentTotalDays?: number; reflectSettled: boolean }>> = [];
  let releaseReflect!: () => void;
  let reflectStarts = 0;
  const handler = factory!(
    "cont_day_reflect",
    "save_day_reflect",
    {
      paths: { runtimeCwd: root },
      refreshSharedPremisesAtDayBoundary: async (args) => {
        refreshCalls.push(args);
        return { refreshed: false, reason: "unchanged" };
      },
    },
    {
      pruneOngoingNotes: async () => 0,
      runBackgroundReflect: async () => {
        reflectStarts += 1;
        await new Promise<void>((resolve) => {
          releaseReflect = resolve;
        });
      },
    },
  );
  await handler({ totalDays: 5 });
  assert.equal(reflectStarts, 1, "first day_started triggers overnight background reflect once");
  assert.equal(refreshCalls[0]?.reflectSettled, true);

  // Next day arrives while reflect from day 5 is still in flight: must defer refresh and not spawn second reflect.
  await handler({ totalDays: 6 });
  assert.equal(reflectStarts, 1, "in-flight reflect must not double-spawn");
  assert.equal(refreshCalls[1]?.reflectSettled, false);

  releaseReflect();
  await new Promise((r) => setTimeout(r, 20));

  await handler({ totalDays: 7 });
  assert.equal(reflectStarts, 2, "settled day boundary resumes background reflect on next day");
  assert.equal(refreshCalls[2]?.reflectSettled, true);
});

test("createGameDayStartedHandler runs syncSharedPremisesForDayBoundary before refreshSharedPremisesAtDayBoundary when settled", async () => {
  const mod = await import(
    "./extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js"
  );
  const factory = (mod as Record<string, unknown>).createGameDayStartedHandler as (
    continuityId: string,
    saveId: string,
    runtime: Readonly<{
      paths: Readonly<{ runtimeCwd: string }>;
      refreshSharedPremisesAtDayBoundary: (
        args: Readonly<{ currentTotalDays?: number; reflectSettled: boolean }>,
      ) => Promise<unknown>;
    }>,
    deps?: Readonly<{
      pruneOngoingNotes?: () => Promise<number>;
      runBackgroundReflect?: () => Promise<unknown>;
      syncSharedPremisesForDayBoundary?: (totalDays: number | null) => Promise<void>;
    }>,
  ) => (args: Readonly<{ totalDays: number | null }>) => Promise<void>;

  const root = await canonicalTestRoot("gb-day-sync-order-");
  roots.push(root);
  const order: string[] = [];
  const handler = factory(
    "cont_sync",
    "save_sync",
    {
      paths: { runtimeCwd: root },
      refreshSharedPremisesAtDayBoundary: async (args) => {
        order.push(`refresh:${String(args.currentTotalDays)}:${String(args.reflectSettled)}`);
        return { refreshed: true, reason: "day_started_updated" };
      },
    },
    {
      pruneOngoingNotes: async () => 0,
      runBackgroundReflect: async () => undefined,
      syncSharedPremisesForDayBoundary: async (totalDays) => {
        order.push(`sync:${String(totalDays)}`);
      },
    },
  );
  await handler({ totalDays: 5 });
  assert.deepEqual(order, ["sync:5", "refresh:5:true"]);
});

test("createGameDayStartedHandler awaits Dreamer reflection before the next-day turn opens when settleReflectBeforeTurnMs is set", async () => {
  const mod = await import(
    "./extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js"
  );
  const factory = (mod as Record<string, unknown>).createGameDayStartedHandler as (
    continuityId: string,
    saveId: string,
    runtime: {
      paths: { runtimeCwd: string };
      refreshSharedPremisesAtDayBoundary: (
        args: Readonly<{ currentTotalDays?: number; reflectSettled: boolean }>,
      ) => Promise<unknown>;
    },
    deps: Readonly<{
      pruneOngoingNotes?: () => Promise<number>;
      runBackgroundReflect?: () => Promise<unknown>;
      syncSharedPremisesForDayBoundary?: (totalDays: number | null) => Promise<void>;
      settleReflectBeforeTurnMs?: number;
    }>,
  ) => (args: Readonly<{ totalDays: number | null }>) => Promise<void>;

  const root = await canonicalTestRoot("gb-day-settle-reflect-");
  roots.push(root);
  const timeline: string[] = [];
  let reflectDone = false;
  const handler = factory(
    "cont_settle",
    "save_settle",
    {
      paths: { runtimeCwd: root },
      refreshSharedPremisesAtDayBoundary: async (args) => {
        timeline.push(`refresh:${String(args.currentTotalDays)}:${String(args.reflectSettled)}`);
        return { refreshed: true, reason: "day_started_updated" };
      },
    },
    {
      pruneOngoingNotes: async () => 0,
      settleReflectBeforeTurnMs: 500,
      runBackgroundReflect: async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        reflectDone = true;
        timeline.push("reflect_finished");
        return { reflected: true };
      },
      syncSharedPremisesForDayBoundary: async (totalDays) => {
        timeline.push(`sync:${String(totalDays)}:reflectDone=${String(reflectDone)}`);
      },
    },
  );
  await handler({ totalDays: 2 });
  assert.equal(reflectDone, true, "next-day turn must not open before Dreamer reflect settles within budget");
  assert.equal(timeline.includes("reflect_finished"), true);
  assert.equal(timeline[timeline.length - 1], "refresh:2:true");
  assert.ok(
    timeline.includes("sync:2:reflectDone=true"),
    `expected post-reflect premise sync after Dreamer finished, got ${JSON.stringify(timeline)}`,
  );
});
