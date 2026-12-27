import assert from "node:assert/strict";
import test from "node:test";

import {
  CompanionEventPump,
  FACT_PRODUCER,
  HOST_MINTED_FACT_SOURCE,
  type PendingBatch,
  type WorldFact,
} from "./event-pump.js";
import type { InFlightProgrammeReading } from "./program-status-wait.js";
import { PARTNER_PRESENCE_SETTLE_MS } from "./partner-presence-wake.js";

const BASE_MS = 1_700_000_000_000;

const NO_PLAN: InFlightProgrammeReading = Object.freeze({ programmes: Object.freeze([]), omittedProgrammes: 0 });

function runningPlan(remaining: number): InFlightProgrammeReading {
  return {
    programmes: [
      {
        programId: "plan_fish_row",
        total: 3,
        settled: 3 - remaining,
        remaining,
        readAgeMs: 400,
        nodes: [],
        omitted: 0,
        unsettledTiles: [],
      },
    ],
    omittedProgrammes: 0,
  };
}

function farmer(overrides: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> {
  return {
    playerId: "p1",
    name: "葡萄",
    location: "Town",
    x: 10,
    y: 20,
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
    witnessedNpcEvents: [],
    ...overrides,
  };
}

function snapshotFact(
  revision: number,
  rows: readonly Readonly<Record<string, unknown>>[],
  top: Readonly<Record<string, unknown>> = {},
): WorldFact {
  return {
    source: "stardew_mod",
    kind: "snapshot",
    eventId: `snapshot_${String(revision)}`,
    occurredAtMs: BASE_MS + revision * 100,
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
      location: "GameBuddyFixtureNavigation农场",
      locationId: "Farm",
      tile: { x: 52, y: 12 },
      stamina: 270,
      health: 100,
      actionable: true,
      capabilities: [],
      catalogRevision: 3,
      enabledActionIds: [],
      inventoryItemFacts: [],
      cropTargets: [],
      otherFarmers: rows,
      ...top,
    },
  };
}

function playerInput(inputId: string, text: string, timestampMs: number) {
  return { source: "player_text" as const, inputId, text, locale: "zh-CN", timestampMs };
}

function recorder(): Readonly<{ batches: PendingBatch[]; sink: { deliver(batch: PendingBatch): Promise<void> } }> {
  const batches: PendingBatch[] = [];
  return {
    batches,
    sink: {
      async deliver(batch) {
        batches.push(batch);
      },
    },
  };
}

function staleDueFact(revision: number): WorldFact {
  return {
    source: HOST_MINTED_FACT_SOURCE,
    kind: "world_fact",
    eventId: "world_state_stale_5",
    sourceEventId: "world_state_stale_5",
    correlationId: "world_state_stale_5",
    revision,
    occurredAtMs: BASE_MS + 900,
    semanticKind: "world_state_stale",
    payload: { kind: "world_state_stale", code: "world_state_stale:5;2;60000" },
  };
}

test("planRunning carry-over preserves deferred presence edges across a busy due turn and wakes once the plan answers", async () => {
  let now = BASE_MS;
  let reading = runningPlan(3);
  const pump = new CompanionEventPump(
    () => reading,
    () => now,
  );
  const { batches, sink } = recorder();

  pump.enqueueFact(snapshotFact(1, [farmer()]), FACT_PRODUCER.adapterIngress);
  now = BASE_MS + 200;
  pump.enqueueFact(
    snapshotFact(2, [farmer({ location: "Farm", x: 52, y: 12, hatDisplayName: "草帽" })]),
    FACT_PRODUCER.adapterIngress,
  );
  now = BASE_MS + 300;
  assert.equal(pump.partnerPresenceWake.deferred, "plan_running");
  assert.equal(pump.partnerPresenceWake.edges.length, 2, "both outfit and location edges are pending");

  pump.enqueueFact(staleDueFact(2), FACT_PRODUCER.worldStateStale);
  const busyTurn = await pump.flush(sink);
  assert.equal(busyTurn.kind, "opened", "a due wake opens its turn while the plan is still running");
  assert.equal(batches.length, 1, "one busy turn was delivered");
  const busyText = batches[0]?.text ?? "";
  assert.equal(/帽子 未戴->草帽/u.test(busyText), false, "deferred wake edge is excluded from the busy turn digest");
  assert.match(busyText, /->Farm\(52,12\)/u, "arrival location edge is delivered in the busy turn digest, not dropped");
  assert.equal(/同伴动态变化/u.test(busyText), false, "deferred presence edge fact is not minted mid-plan");
  assert.equal(
    pump.partnerPresenceWake.edges.length,
    1,
    "carry-over preserveKinds keeps the deferred wake edge pending after the busy turn",
  );
  assert.match(pump.partnerPresenceWake.edges[0]?.detail ?? "", /帽子 未戴->草帽/u);

  now = BASE_MS + PARTNER_PRESENCE_SETTLE_MS + 500;
  reading = NO_PLAN;
  assert.equal(pump.partnerPresenceWake.deferred, undefined);
  assert.equal(pump.partnerPresenceWake.dueInMs, 0, "once the plan answers the preserved edges are due");
  const fact = pump.takePartnerPresenceEdgeFact();
  assert.ok(fact !== undefined, "preserved presence edges mint a partner_presence_edge fact");
  const edges = Array.isArray(fact.payload.edges) ? fact.payload.edges.map(String) : [];
  assert.ok(
    edges.some((edge) => edge.includes("帽子 未戴->草帽")),
    `outfit edge preserved: ${edges.join(" | ")}`,
  );
  pump.enqueueFact(fact, FACT_PRODUCER.partnerPresenceEdge);
  const wakeTurn = await pump.flush(sink);
  assert.equal(wakeTurn.kind, "opened");
  const wakeText = batches.at(-1)?.text ?? "";
  const factsStart = wakeText.indexOf("<world-facts>");
  const factsEnd = wakeText.indexOf("</world-facts>");
  assert.ok(factsStart >= 0 && factsEnd > factsStart, `wake batch carries <world-facts>: ${wakeText}`);
  const factsBlock = wakeText.slice(factsStart, factsEnd);
  assert.match(factsBlock, /同伴动态变化：.*帽子 未戴->草帽/u);
});

test("Tier 0 playerInput alongside pending Tier 1 presence edges keeps them visible in the delivery without silent loss", async () => {
  let now = BASE_MS;
  const pump = new CompanionEventPump(
    () => NO_PLAN,
    () => now,
  );
  const { batches, sink } = recorder();

  pump.enqueueFact(snapshotFact(1, [farmer()]), FACT_PRODUCER.adapterIngress);
  now = BASE_MS + 200;
  pump.enqueueFact(
    snapshotFact(2, [farmer({ location: "Farm", x: 52, y: 12, hatDisplayName: "草帽" })]),
    FACT_PRODUCER.adapterIngress,
  );
  now = BASE_MS + 300;
  pump.enqueueFact(
    snapshotFact(3, [
      farmer({
        location: "Farm",
        x: 52,
        y: 12,
        hatDisplayName: "草帽",
        heldQualifiedItemId: "(T)Axe",
        heldDisplayName: "斧头",
      }),
    ]),
    FACT_PRODUCER.adapterIngress,
  );
  now = BASE_MS + 400;
  pump.enqueuePlayerInput(playerInput("p_visible", "葡萄你在干嘛？", BASE_MS + 450));
  const opened = await pump.flush(sink);
  assert.equal(opened.kind, "opened", "Tier 0 player input opens the turn immediately");

  const text = batches.at(-1)?.text ?? "";
  assert.ok(text.startsWith("葡萄你在干嘛？"), `player message leads the delivery: ${text}`);
  const digestLine = text.match(/同伴动态[^\n]*/u)?.[0] ?? "";
  assert.match(digestLine, /->Farm\(52,12\)/u, `pending arrival edge visible beside the player message: ${text}`);
  assert.match(digestLine, /帽子 未戴->草帽/u, `pending outfit edge visible beside the player message: ${text}`);
  assert.match(digestLine, /拿起 斧头/u, `pending held-item edge visible beside the player message: ${text}`);
  assert.equal(
    pump.partnerPresenceWake.edges.length,
    0,
    "the edges were delivered once with the player turn and consumed rather than silently dropped",
  );
});

test("Tier 0 playerInput alongside a minted Tier 1 partner_presence_edge fact renders it as a <world-facts> line after <world-state>", async () => {
  let now = BASE_MS;
  const pump = new CompanionEventPump(
    () => NO_PLAN,
    () => now,
  );
  const { batches, sink } = recorder();

  pump.enqueueFact(snapshotFact(1, [farmer()]), FACT_PRODUCER.adapterIngress);
  now = BASE_MS + 200;
  pump.enqueueFact(
    snapshotFact(2, [farmer({ location: "Farm", x: 52, y: 12, hatDisplayName: "草帽" })]),
    FACT_PRODUCER.adapterIngress,
  );
  now = BASE_MS + PARTNER_PRESENCE_SETTLE_MS + 300;
  const edgeFact = pump.takePartnerPresenceEdgeFact();
  assert.ok(edgeFact !== undefined, "presence edge fact is due before the player input arrives");
  pump.enqueueFact(edgeFact, FACT_PRODUCER.partnerPresenceEdge);
  pump.enqueuePlayerInput(playerInput("p_edge", "哎你换了新帽子？", BASE_MS + PARTNER_PRESENCE_SETTLE_MS + 400));
  const opened = await pump.flush(sink);
  assert.equal(opened.kind, "opened");

  const text = batches.at(-1)?.text ?? "";
  assert.ok(text.startsWith("哎你换了新帽子？"), `player message leads the delivery: ${text}`);
  const worldStateEnd = text.indexOf("</world-state>");
  const factsStart = text.indexOf("<world-facts>");
  const factsEnd = text.indexOf("</world-facts>");
  assert.ok(worldStateEnd >= 0 && factsStart > worldStateEnd && factsEnd > factsStart, text);
  const factsBlock = text.slice(factsStart, factsEnd);
  assert.match(factsBlock, /- 同伴动态变化：/u, `Tier 1 edge is its own <world-facts> line: ${text}`);
  assert.match(factsBlock, /帽子 未戴->草帽/u, `Tier 1 edge detail survives alongside player input: ${text}`);
  assert.match(factsBlock, /->Farm\(52,12\)/u);
});

test("Tier 3 continuous movement never produces a partner presence wake edge or fact", async () => {
  let now = BASE_MS;
  const pump = new CompanionEventPump(
    () => NO_PLAN,
    () => now,
  );
  const { batches, sink } = recorder();

  pump.enqueueFact(snapshotFact(1, [farmer({ location: "Farm", x: 50, y: 12 })]), FACT_PRODUCER.adapterIngress);
  for (let step = 1; step <= 8; step += 1) {
    now = BASE_MS + step * 250;
    pump.enqueueFact(
      snapshotFact(1 + step, [farmer({ location: "Farm", x: 50 + step, y: 12 + (step % 2) })]),
      FACT_PRODUCER.adapterIngress,
    );
    assert.equal(pump.partnerPresenceWake.edges.length, 0, `movement step ${String(step)} emits no wake edge`);
    assert.equal(pump.partnerPresenceWake.deferred, "no_edge");
    assert.equal(pump.takePartnerPresenceEdgeFact(), undefined, "movement never mints a partner_presence_edge fact");
  }
  now = BASE_MS + 4_000;
  pump.enqueuePlayerInput(playerInput("p_motion", "散步呢？", now));
  await pump.flush(sink);
  assert.equal(batches.length, 1);
  assert.equal(/同伴动态变化/u.test(batches[0]?.text ?? ""), false);
});
