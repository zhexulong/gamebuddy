import assert from "node:assert/strict";
import test from "node:test";

import { CompanionLoop } from "./companion-loop.js";
import { type CompanionEventPump, FACT_PRODUCER } from "./event-pump.js";
import { CompanionHostService } from "./host-service.js";
import {
  PARTNER_PRESENCE_COOLDOWN_MS,
  PARTNER_PRESENCE_EDGE_SEMANTIC_KIND,
  PARTNER_PRESENCE_SETTLE_MS,
} from "./partner-presence-wake.js";

const BASE_MS = 1_700_000_000_000;

async function settle(): Promise<void> {
  for (let index = 0; index < 16; index += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

function eventHarness() {
  let factListener: ((fact: Parameters<CompanionEventPump["enqueueFact"]>[0]) => void) | undefined;
  return {
    events: {
      onFact(next: (fact: never) => void) {
        factListener = next as unknown as (fact: Parameters<CompanionEventPump["enqueueFact"]>[0]) => void;
        return () => {
          factListener = undefined;
        };
      },
      onLifecycle() {
        return () => undefined;
      },
    },
    emit(fact: Parameters<CompanionEventPump["enqueueFact"]>[0]) {
      factListener?.(fact);
    },
  };
}

function scriptedSession() {
  const listeners = new Set<(event: unknown) => void>();
  const prompts: string[] = [];
  const emit = (event: unknown): void => {
    for (const listener of [...listeners]) listener(event);
  };
  return {
    prompts,
    session: {
      subscribe(listener: (event: unknown) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      async sendUserMessage(batch: string) {
        prompts.push(batch);
        emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: batch }] } });
        emit({ type: "message_start", message: { role: "assistant", content: [], provider: "cpa-oai" } });
        emit({
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "哟，换顶新草帽？" }], stopReason: "stop" },
        });
        emit({ type: "agent_settled", aborted: false });
      },
      async abort() {},
      clearQueue() {},
      async waitForIdle() {},
    },
  };
}

function snapshotWithFarmer(
  revision: number,
  overrides: Readonly<Record<string, unknown>> = {},
  topOverrides: Readonly<Record<string, unknown>> = {},
) {
  return {
    source: "stardew_mod",
    kind: "snapshot" as const,
    eventId: `snapshot_${String(revision)}`,
    occurredAtMs: BASE_MS,
    correlationId: `snapshot_${String(revision)}`,
    revision,
    payload: {
      revision,
      presentationLocale: "zh-CN",
      timeOfDay: 1000,
      dayOfMonth: 4,
      seasonIndex: 0,
      year: 1,
      weather: "sunny",
      location: "Farm",
      actorDispositionKind: "idle",
      otherFarmers: [
        {
          playerId: "p1",
          name: "MockPlayer",
          location: "Farm",
          x: 64,
          y: 17,
          facing: "down",
          heldQualifiedItemId: "none",
          heldDisplayName: "none",
          doing: "idle",
          emote: "none",
          hatDisplayName: "none",
          shirtDisplayName: "经典背带衫",
          pantsDisplayName: "农夫裤",
          bootsDisplayName: "none",
          staminaBand: "normal",
          caughtDisplayName: "none",
          witnessedNpcEvents: [],
          ...overrides,
        },
      ],
      ...topOverrides,
    },
  };
}

function host() {
  const adapter = eventHarness();
  const scripted = scriptedSession();
  const loop = new CompanionLoop(scripted.session as never);
  const service = new CompanionHostService(loop, adapter.events as never);
  service.acceptInitialFacts([]);
  return { adapter, scripted, loop, service };
}

test("partner_presence_wake: baseline and spatial churn stay silent, while outfit/exertion/social_witness wake calmly after settle delay", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();

  // First arrival snapshot establishes baseline without waking on outfit/stamina/witness.
  adapter.emit(snapshotWithFarmer(1));
  await settle();
  const initialCount = scripted.prompts.length;
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS * 2);
  await settle();
  assert.equal(scripted.prompts.length, initialCount, "baseline snapshot never triggers outfit/presence wake");

  // Pure walking in the yard produces no living-person salience wake.
  adapter.emit(snapshotWithFarmer(2, { x: 67, y: 18 }));
  await settle();
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS * 2);
  await settle();
  assert.equal(scripted.prompts.length, initialCount, "pure coordinate drift stays quiet");

  // Swapping garments in two steps coalesces into ONE turn after PARTNER_PRESENCE_SETTLE_MS.
  adapter.emit(snapshotWithFarmer(3, { hatDisplayName: "草帽" }));
  await settle();
  assert.equal(loop.pump.partnerPresenceWake.deferred, undefined);
  assert.equal(loop.pump.partnerPresenceWake.dueInMs, PARTNER_PRESENCE_SETTLE_MS);
  t.mock.timers.tick(500);
  adapter.emit(snapshotWithFarmer(4, { hatDisplayName: "草帽", shirtDisplayName: "条纹衬衫" }));
  await settle();
  assert.equal(scripted.prompts.length, initialCount, "coalesces before full settle window passes");
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();

  assert.equal(scripted.prompts.length, initialCount + 1, "composite outfit change opens ONE unprompted turn");
  assert.match(scripted.prompts.at(-1) ?? "", /草帽/u);
  assert.match(scripted.prompts.at(-1) ?? "", /条纹衬衫/u);
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge],
    1,
    "turn is attributed to partnerPresenceEdge producer",
  );
  assert.equal(
    loop.pump.partnerPresenceWake.deferred,
    "no_edge",
    "markTurnDelivered consumed pendingEdges so the edge cannot repeat",
  );

  // Cooldown prevents flooding, then exertion crisis wakes after cooldown passes.
  adapter.emit(
    snapshotWithFarmer(5, { hatDisplayName: "草帽", shirtDisplayName: "条纹衬衫", staminaBand: "exhausted" }),
  );
  await settle();
  assert.equal(loop.pump.partnerPresenceWake.deferred, "cooldown");
  t.mock.timers.tick(PARTNER_PRESENCE_COOLDOWN_MS);
  await settle();
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge],
    2,
    "exhausted stamina edge opens second partner_presence_edge turn after cooldown",
  );
  assert.ok(scripted.prompts.some((prompt) => /exhausted/u.test(prompt)));

  service.close();
});

test("partner_presence_wake: defers cleanly during menus, night curfew, or active work without dropping the edge", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();

  adapter.emit(snapshotWithFarmer(1));
  await settle();
  const initialCount = scripted.prompts.length;

  // Busy in NPC dialogue modal defers wake.
  adapter.emit(
    snapshotWithFarmer(
      2,
      { witnessedNpcEvents: [{ kind: "GiftsToday", npcName: "Penny" }] },
      { actorDispositionKind: "modal" },
    ),
  );
  await settle();
  assert.equal(loop.pump.partnerPresenceWake.deferred, "actor_busy");
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS * 3);
  await settle();
  assert.equal(scripted.prompts.length, initialCount, "does not interrupt while in dialogue modal");

  // Once returning to idle, the preserved social_witness edge wakes after settle delay.
  adapter.emit(
    snapshotWithFarmer(
      3,
      { witnessedNpcEvents: [{ kind: "GiftsToday", npcName: "Penny" }] },
      { actorDispositionKind: "idle" },
    ),
  );
  await settle();
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(scripted.prompts.length, initialCount + 1, "social_witness wakes once free");
  assert.match(scripted.prompts.at(-1) ?? "", /Penny/u);
  assert.equal(PARTNER_PRESENCE_EDGE_SEMANTIC_KIND, "partner_presence_edge");

  service.close();
});

test("partner_presence_wake: partner_presence semantic_event triggers a light observe and wakes at same action revision", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();

  const observedCalls: Array<{ look: string; asker: string }> = [];
  loop.pump.attachWorldStateRefresh({
    observe: async (look, asker) => {
      observedCalls.push({ look, asker });
      adapter.emit(snapshotWithFarmer(1, { hatDisplayName: "草帽" }));
      return snapshotWithFarmer(1, { hatDisplayName: "草帽" }).payload;
    },
    publish: (fact) => {
      loop.pump.enqueueFact(fact, FACT_PRODUCER.worldStateStale);
    },
  });

  adapter.emit(snapshotWithFarmer(1, { hatDisplayName: "none" }));
  await settle();
  const initialCount = scripted.prompts.length;

  adapter.emit({
    source: "stardew_mod",
    kind: "semantic_event",
    revision: 1,
    occurredAtMs: BASE_MS + 1_000,
    eventId: "snapshot_changed_partner_presence_1",
    sourceEventId: "snapshot_changed_partner_presence_1",
    correlationId: "snapshot_changed_partner_presence_1",
    payload: { kind: "snapshot_changed", reasonCode: "partner_presence" },
  });
  await settle();

  assert.deepEqual(observedCalls, [{ look: "light", asker: "pump_aged" }]);
  assert.equal(loop.pump.partnerPresenceWake.dueInMs, PARTNER_PRESENCE_SETTLE_MS);
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();

  assert.equal(
    scripted.prompts.length,
    initialCount + 1,
    "partner_presence wakes without waiting for a clock milestone",
  );
  assert.match(scripted.prompts.at(-1) ?? "", /帽子 未戴->草帽/u);

  service.close();
});

test("partner_presence_wake: late evening presence (22:40) still wakes until midnight 24:00 curfew", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();

  adapter.emit(snapshotWithFarmer(1, { hatDisplayName: "none" }, { timeOfDay: 2240 }));
  await settle();
  const initialCount = scripted.prompts.length;

  adapter.emit(snapshotWithFarmer(1, { hatDisplayName: "草帽" }, { timeOfDay: 2240 }));
  await settle();
  assert.equal(loop.pump.partnerPresenceWake.dueInMs, PARTNER_PRESENCE_SETTLE_MS);
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(scripted.prompts.length, initialCount + 1, "wakes at 22:40 evening hangout");

  service.close();
});

test("partner_presence_wake: everyday arrival to companion's map and sitting breather wake while off-map walks and tool swings stay quiet", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();

  // Baseline: companion at Farm, teammate in Town doing idle work.
  adapter.emit(snapshotWithFarmer(1, { location: "Town", doing: "idle" }, { location: "Farm" }));
  await settle();
  const initialCount = scripted.prompts.length;

  // Off-map move (Town -> Beach) while companion is at Farm must NOT wake.
  adapter.emit(snapshotWithFarmer(2, { location: "Beach", doing: "idle" }, { location: "Farm" }));
  await settle();
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(scripted.prompts.length, initialCount, "off-map move stays quiet");

  // Everyday arrival into companion's current map (Beach -> Farm) MUST wake.
  adapter.emit(snapshotWithFarmer(3, { location: "Farm", doing: "idle" }, { location: "Farm" }));
  await settle();
  assert.equal(loop.pump.partnerPresenceWake.dueInMs, PARTNER_PRESENCE_SETTLE_MS);
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
    1,
    "arriving at companion's map wakes once via partnerPresenceEdge",
  );

  t.mock.timers.tick(PARTNER_PRESENCE_COOLDOWN_MS);
  await settle();

  // Ordinary tool swings stay quiet.
  adapter.emit(snapshotWithFarmer(4, { location: "Farm", doing: "using_tool" }, { location: "Farm" }));
  await settle();
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
    1,
    "ordinary tool swings stay quiet",
  );

  // Sitting down for a breather wakes calmly.
  adapter.emit(snapshotWithFarmer(5, { location: "Farm", doing: "sitting" }, { location: "Farm" }));
  await settle();
  assert.equal(loop.pump.partnerPresenceWake.dueInMs, PARTNER_PRESENCE_SETTLE_MS);
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
    2,
    "sitting down for a breather wakes via partnerPresenceEdge",
  );

  service.close();
});

test("partner_presence_wake: weather shifts stay in world-state while low stamina caps once daily at Farm/indoors and exhausted wakes immediately", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, loop, service } = host();

  // Baseline at Farm, sunny, normal stamina.
  adapter.emit(snapshotWithFarmer(1, { staminaBand: "normal" }, { location: "Farm", weather: "sunny" }));
  await settle();

  // Weather shift is already owned by <world-state> and must not mint a duplicate partner_presence_edge fact.
  adapter.emit(snapshotWithFarmer(2, { staminaBand: "normal" }, { location: "Farm", weather: "rain" }));
  await settle();
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
    0,
    "weather shift alone does not mint a duplicate partner_presence_edge",
  );

  // First low stamina drop at Farm wakes once, repeated same-day low drops stay suppressed.
  adapter.emit(snapshotWithFarmer(3, { staminaBand: "low" }, { location: "Farm", weather: "rain" }));
  await settle();
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
    1,
    "first low stamina drop at Farm wakes once",
  );

  t.mock.timers.tick(PARTNER_PRESENCE_COOLDOWN_MS);
  await settle();
  adapter.emit(snapshotWithFarmer(4, { staminaBand: "normal" }, { location: "Farm", weather: "rain" }));
  await settle();
  adapter.emit(snapshotWithFarmer(5, { staminaBand: "low" }, { location: "Farm", weather: "rain" }));
  await settle();
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
    1,
    "second low stamina drop on same day stays quiet",
  );

  t.mock.timers.tick(PARTNER_PRESENCE_COOLDOWN_MS);
  await settle();
  adapter.emit(snapshotWithFarmer(6, { staminaBand: "exhausted" }, { location: "Farm", weather: "rain" }));
  await settle();
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
    2,
    "exhausted stamina crisis still wakes regardless of daily low-stamina cap",
  );

  service.close();
});

test("partner_presence_wake is not starved by non-waking receipts held in carried backlog", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, loop, service } = host();

  adapter.emit(snapshotWithFarmer(1, { location: "Farm" }, { location: "Farm" }));
  await settle();

  // Companion completes a non-waking action; the receipt stays in #carryHeld waiting for CARRIED_BACKLOG_BOUND_MS.
  adapter.emit({
    source: "stardew_mod",
    kind: "execution_receipt",
    eventId: "receipt_break_rock_settled",
    correlationId: "receipt_break_rock_settled",
    revision: 2,
    executionId: "exec_break_rock_settled",
    payload: {
      state: "succeeded",
      actionId: "break_rock",
      reasonCode: "rock_source_broken",
    },
  } as never);
  await settle();
  assert.equal(loop.pump.carriedBacklog.held > 0, true, "completed non-waking receipt sits in #carryHeld");

  // Partner equips a hat shortly after: partner_presence_edge must still wake in PARTNER_PRESENCE_SETTLE_MS
  // instead of being blocked by #carryHeld for 42s and swallowed by carried_backlog.
  adapter.emit(snapshotWithFarmer(3, { location: "Farm", hatDisplayName: "草帽" }, { location: "Farm" }));
  await settle();
  assert.equal(loop.pump.partnerPresenceWake.deferred, undefined);
  assert.equal(loop.pump.partnerPresenceWake.dueInMs, PARTNER_PRESENCE_SETTLE_MS);

  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
    1,
    "hat edge wakes cleanly even when non-waking receipts are in #carryHeld",
  );

  service.close();
});

test("partner_presence_wake allows low stamina drops on canonical farm/indoor locationId beside localized display names while suppressing towns", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });

  for (const [location, locationId] of [
    ["GameBuddyFixtureNavigation农场", "Farm"],
    ["农舍", "FarmHouse"],
    ["联机小屋", "Cabin"],
    ["温室", "Greenhouse"],
  ] as const) {
    const { adapter, loop, service } = host();
    adapter.emit(snapshotWithFarmer(1, { staminaBand: "normal", location }, { location, locationId }));
    await settle();
    adapter.emit(snapshotWithFarmer(2, { staminaBand: "low", location }, { location, locationId }));
    await settle();
    assert.equal(
      loop.pump.partnerPresenceWake.deferred,
      undefined,
      `canonical farm/indoor locationId '${locationId}' beside localized '${location}' must not defer low stamina edge`,
    );
    t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
    await settle();
    assert.equal(
      loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
      1,
      `canonical farm/indoor locationId '${locationId}' beside localized '${location}' must wake on ->low stamina`,
    );
    service.close();
  }

  const { adapter, loop, service } = host();
  adapter.emit(
    snapshotWithFarmer(1, { staminaBand: "normal", location: "鹈鹕镇" }, { location: "鹈鹕镇", locationId: "Town" }),
  );
  await settle();
  adapter.emit(
    snapshotWithFarmer(2, { staminaBand: "low", location: "鹈鹕镇" }, { location: "鹈鹕镇", locationId: "Town" }),
  );
  await settle();
  assert.equal(
    loop.pump.partnerPresenceWake.deferred,
    "no_edge",
    "canonical town locationId must still suppress non-crisis ->low stamina drop",
  );
  service.close();
});

test("partner_presence_wake: localized zh-CN location without locationId does not match farm/indoor regex", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, loop, service } = host();
  adapter.emit(
    snapshotWithFarmer(
      1,
      { staminaBand: "normal", location: "GameBuddyFixtureNavigation农场" },
      { location: "GameBuddyFixtureNavigation农场" },
    ),
  );
  await settle();
  adapter.emit(
    snapshotWithFarmer(
      2,
      { staminaBand: "low", location: "GameBuddyFixtureNavigation农场" },
      { location: "GameBuddyFixtureNavigation农场" },
    ),
  );
  await settle();
  assert.equal(
    loop.pump.partnerPresenceWake.deferred,
    "no_edge",
    "localized-only location without canonical locationId must fail closed rather than rely on a zh-CN suffix regex",
  );
  service.close();
});

test("partner_presence_wake: zh-CN localized location with canonical locationId wakes on ->Farm( arrival edge", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();
  const topOverrides = { location: "GameBuddyFixtureNavigation农场", locationId: "Farm" };
  adapter.emit(snapshotWithFarmer(1, { location: "Town", doing: "idle" }, topOverrides));
  await settle();
  const initialCount = scripted.prompts.length;
  adapter.emit(snapshotWithFarmer(2, { location: "Farm", doing: "idle" }, topOverrides));
  await settle();
  assert.notEqual(
    loop.pump.partnerPresenceWake.deferred,
    "no_edge",
    "arrival edge ->Farm( must be recognized through canonical locationId",
  );
  assert.equal(loop.pump.partnerPresenceWake.dueInMs, PARTNER_PRESENCE_SETTLE_MS);
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();
  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
    1,
    "zh-CN arrival onto the companion's canonical map wakes partnerPresenceEdge",
  );
  const arrivalPrompt = scripted.prompts.slice(initialCount).join("\n");
  assert.match(arrivalPrompt, /->Farm\(/u, "wake prompt names the canonical ->Farm( arrival edge");
  service.close();
});

test("partner_presence_wake preserves deferred appearance/exertion edges across busy work turns and wakes once idle", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });
  const { adapter, scripted, loop, service } = host();

  adapter.emit(snapshotWithFarmer(1, { staminaBand: "normal", hatDisplayName: "none" }));
  await settle();
  const initialCount = scripted.prompts.length;

  // Player drops to low stamina & puts on a hat while companion is busy in a chore.
  adapter.emit(
    snapshotWithFarmer(2, { staminaBand: "low", hatDisplayName: "草帽" }, { actorDispositionKind: "executing" }),
  );
  await settle();
  assert.equal(loop.pump.partnerPresenceWake.deferred, "actor_busy");

  // Mid-chore turn flushes (e.g. a native_notice / world notice opens while still busy executing).
  adapter.emit({
    source: "stardew_mod",
    kind: "world_fact",
    eventId: "fact_busy_mid_chore",
    sourceEventId: "fact_busy_mid_chore",
    correlationId: "fact_busy_mid_chore",
    occurredAtMs: BASE_MS + 200,
    revision: 2,
    semanticKind: "native_notice",
    payload: { message: "Inventory is getting full." },
  });
  await settle();
  assert.equal(scripted.prompts.length, initialCount + 1, "busy chore receipt opened its own turn");
  assert.doesNotMatch(
    scripted.prompts.at(-1) ?? "",
    /草帽|体力/u,
    "busy mid-chore turn must not prematurely burn deferred appearance/exertion edges",
  );

  // Companion finishes chore and returns to idle: deferred edges must still wake calmly.
  adapter.emit(snapshotWithFarmer(3, { staminaBand: "low", hatDisplayName: "草帽" }, { actorDispositionKind: "idle" }));
  await settle();
  assert.equal(loop.pump.partnerPresenceWake.deferred, undefined);
  t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
  await settle();

  assert.equal(
    loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0,
    1,
    "preserved outfit/exertion edges must wake partnerPresenceEdge once idle",
  );
  const presencePrompt = scripted.prompts.slice(initialCount + 1).find((prompt) => /同伴动态变化/u.test(prompt)) ?? "";
  assert.match(presencePrompt, /草帽/u);
  assert.match(presencePrompt, /体力/u);

  service.close();
});

test("partner_presence_wake reacts to nearby held-item switches, ignores distant switches, and puts outfit ahead of movement", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BASE_MS });

  // 1) Nearby held-item switch ("none" -> "斧头") opens calm wake.
  {
    const { adapter, scripted, loop, service } = host();
    adapter.emit(
      snapshotWithFarmer(
        1,
        { x: 64, y: 17, heldQualifiedItemId: "none", heldDisplayName: "none" },
        { tile: { x: 63, y: 17 } },
      ),
    );
    await settle();
    const initialCount = scripted.prompts.length;

    // Distant switch should not wake.
    adapter.emit(
      snapshotWithFarmer(
        2,
        { x: 90, y: 40, heldQualifiedItemId: "(T)Hoe", heldDisplayName: "锄头" },
        { tile: { x: 63, y: 17 } },
      ),
    );
    await settle();
    t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
    await settle();
    assert.equal(loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0, 0);

    // Nearby switch beside companion wakes calmly with 斧头.
    adapter.emit(
      snapshotWithFarmer(
        3,
        { x: 64, y: 17, heldQualifiedItemId: "(T)Axe", heldDisplayName: "斧头" },
        { tile: { x: 63, y: 17 } },
      ),
    );
    await settle();
    assert.equal(loop.pump.partnerPresenceWake.deferred, undefined);
    t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
    await settle();

    assert.equal(loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0, 1);
    const heldPrompt = scripted.prompts.slice(initialCount).find((p) => /斧头/u.test(p)) ?? "";
    assert.match(heldPrompt, /拿起\s*斧头/u);
    service.close();
  }

  // 2) Mixed location/movement + outfit puts outfit before movement in 同伴动态变化.
  {
    const { adapter, scripted, loop, service } = host();
    adapter.emit(snapshotWithFarmer(1, { location: "FarmHouse", hatDisplayName: "none" }));
    await settle();
    const initialCount = scripted.prompts.length;

    adapter.emit(snapshotWithFarmer(2, { location: "Farm", hatDisplayName: "草帽" }));
    await settle();
    t.mock.timers.tick(PARTNER_PRESENCE_SETTLE_MS);
    await settle();

    assert.equal(loop.pump.turnAccount.openedByProducer.due?.[FACT_PRODUCER.partnerPresenceEdge] ?? 0, 1);
    const mixedPrompt = scripted.prompts.slice(initialCount).find((p) => /同伴动态变化：/u.test(p)) ?? "";
    const edgeLine = mixedPrompt.match(/同伴动态变化：[^\n]+/u)?.[0] ?? "";
    const hatIndex = edgeLine.indexOf("草帽");
    const moveIndex = edgeLine.indexOf("->Farm");
    assert.ok(hatIndex !== -1 && moveIndex !== -1 && hatIndex < moveIndex, `expected hat before movement: ${edgeLine}`);
    service.close();
  }
});
