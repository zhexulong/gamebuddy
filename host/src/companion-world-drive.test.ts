import assert from "node:assert/strict";
import test from "node:test";
import { createCompanionWorldDriveTracker, WORLD_DRIVE_REFRACTORY_MS } from "./companion-world-drive.js";
import { CompanionEventPump, FACT_PRODUCER, IDLE_INTENTION_GAP_MS, type PendingBatch } from "./event-pump.js";
import {
  IDLE_INTENTION_SEMANTIC_KIND,
  PARTNER_PRESENCE_EDGE_SEMANTIC_KIND,
  type WorldFact,
} from "./event-pump-contracts.js";
import type { InFlightProgrammeReading } from "./program-status-wait.js";

function receiptFact(seq: number, actionId: string, state: string, reasonCode: string, nowMs: number): WorldFact {
  return {
    source: "stardew_mod",
    kind: "execution_receipt",
    eventId: `rcp_${String(seq)}`,
    sourceEventId: `rcp_${String(seq)}`,
    correlationId: `rcp_${String(seq)}`,
    revision: seq,
    occurredAtMs: nowMs,
    payload: { actionId, state, reasonCode },
  };
}

function snapFact(seq: number, payload: Readonly<Record<string, unknown>>, nowMs: number): WorldFact {
  return {
    source: "stardew_mod",
    kind: "snapshot",
    eventId: `snap_${String(seq)}`,
    sourceEventId: `snap_${String(seq)}`,
    correlationId: `snap_${String(seq)}`,
    revision: seq,
    occurredAtMs: nowMs,
    payload: {
      revision: seq,
      location: "Farm",
      stamina: 250,
      timeOfDay: 1400,
      weather: "sunny",
      dayOfMonth: 5,
      ...payload,
    },
  };
}

test("companion-world-drive stays bounded [0,1], decays over calm periods, and resets exertion/friction on day_started", () => {
  const drive = createCompanionWorldDriveTracker({ diligence: 1.5, sociability: 1.4 });
  let now = 1_700_000_000_000;

  for (let i = 1; i <= 25; i += 1) {
    drive.observeFact(receiptFact(i, "water_crop", "succeeded", "watered", now), now);
    drive.observeFact(receiptFact(100 + i, "move_to_tile", "rejected", "clear_step_blocked", now), now);
    now += 1_000;
  }
  const peak = drive.reading(now);
  assert.ok(peak.exertion > 0.7 && peak.exertion <= 1, `exertion bounded [0,1], got ${String(peak.exertion)}`);
  assert.ok(peak.friction > 0.7 && peak.friction <= 1, `friction bounded [0,1], got ${String(peak.friction)}`);
  assert.ok(peak.recentCauses.includes("blocker_encountered"));
  assert.ok(peak.recentCauses.includes("physical_work_settled"));

  now += 10 * 60_000;
  const decayed = drive.reading(now);
  assert.ok(decayed.exertion < peak.exertion, "exertion should decay during calm period");
  assert.ok(decayed.friction < peak.friction, "friction should decay faster than exertion");

  drive.observeFact(
    {
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "day_2",
      sourceEventId: "day_2",
      correlationId: "day_2",
      revision: 30,
      occurredAtMs: now,
      semanticKind: "day_started",
      payload: { kind: "day_started" },
    },
    now,
  );
  const reset = drive.reading(now);
  assert.equal(reset.exertion, 0);
  assert.equal(reset.friction, 0);
  assert.equal(reset.pendingDelta, "none");
});

test("information-increment gate suppresses repeated zero-delta chatter and enforces refractory cooldown", () => {
  const drive = createCompanionWorldDriveTracker();
  let now = 1_700_000_000_000;

  // Baseline calm check with no world delta -> suppressed, quiet cue
  const calm = drive.consumeIdleCue(now);
  assert.equal(calm.deltaKind, "none");
  assert.equal(calm.hasInformationIncrement, false);
  assert.doesNotMatch(calm.cueTextZh, /\d+(?:\.\d+)?%|好感度|KPI/u);

  // Partner presence wakes once
  drive.observeFact(
    {
      source: "host_service",
      kind: "world_fact",
      eventId: "ppe_1",
      sourceEventId: "ppe_1",
      correlationId: "ppe_1",
      revision: 1,
      occurredAtMs: now,
      semanticKind: PARTNER_PRESENCE_EDGE_SEMANTIC_KIND,
      payload: { kind: PARTNER_PRESENCE_EDGE_SEMANTIC_KIND },
    },
    now,
  );
  const firstCompany = drive.consumeIdleCue(now + 1000);
  assert.equal(firstCompany.deltaKind, "quiet_company");
  assert.equal(firstCompany.hasInformationIncrement, true);

  // Repeating partner edge inside refractory window must NOT re-trigger identical chatter
  now += 30_000;
  drive.observeFact(
    {
      source: "host_service",
      kind: "world_fact",
      eventId: "ppe_2",
      sourceEventId: "ppe_2",
      correlationId: "ppe_2",
      revision: 2,
      occurredAtMs: now,
      semanticKind: PARTNER_PRESENCE_EDGE_SEMANTIC_KIND,
      payload: { kind: PARTNER_PRESENCE_EDGE_SEMANTIC_KIND },
    },
    now,
  );
  const insideRefractory = drive.consumeIdleCue(now + 500);
  assert.equal(insideRefractory.deltaKind, "none");
  assert.equal(insideRefractory.hasInformationIncrement, false);

  // Genuine new dusk transition breaks through once (even after prior company cue)
  now += WORLD_DRIVE_REFRACTORY_MS;
  drive.observeFact(snapFact(3, { timeOfDay: 1830 }, now), now);
  const dusk = drive.consumeIdleCue(now + 500);
  assert.equal(dusk.deltaKind, "dusk_settling");
  assert.equal(dusk.hasInformationIncrement, true);
  assert.match(dusk.cueTextZh, /天色/u);
});

test("CompanionEventPump idle_intention surfaces world-touched cue on dusk/blocker and stays quiet when zero delta", async () => {
  let clock = 1_700_010_000_000;
  const noPlan: InFlightProgrammeReading = Object.freeze({ programmes: Object.freeze([]), omittedProgrammes: 0 });
  const pump = new CompanionEventPump(
    () => noPlan,
    () => clock,
  );

  // Dusk arrival triggers a single world-touched cue inside idle_intention and renders without numeric KPIs.
  pump.enqueueFact(snapFact(1, { timeOfDay: 1820, dayOfMonth: 5 }, clock), FACT_PRODUCER.adapterIngress);
  clock += IDLE_INTENTION_GAP_MS;
  const duskIdle = pump.takeIdleIntentionFact();
  assert.ok(duskIdle !== undefined);
  assert.equal(duskIdle.semanticKind, IDLE_INTENTION_SEMANTIC_KIND);
  assert.equal(duskIdle.payload.worldDelta, "dusk_settling");

  pump.enqueueFact(duskIdle, FACT_PRODUCER.idleIntention);
  const delivered: string[] = [];
  await pump.flush({
    async deliver(batch: PendingBatch) {
      delivered.push(batch.text);
    },
  });
  assert.match(delivered[0] ?? "", /天色渐渐沉下来/u);
  assert.doesNotMatch(delivered[0] ?? "", /好感度|exertion|friction|\d+\/\d+/u);

  // Next hour with zero new world change suppresses chatter explicitly
  clock += IDLE_INTENTION_GAP_MS;
  pump.enqueueFact(snapFact(2, { timeOfDay: 1920, dayOfMonth: 5, x: 50, y: 12 }, clock), FACT_PRODUCER.adapterIngress);
  clock += IDLE_INTENTION_GAP_MS;
  const flatIdle = pump.takeIdleIntentionFact();
  assert.ok(flatIdle !== undefined);
  assert.equal(flatIdle.payload.worldDelta, "none");
  assert.match(String(flatIdle.payload.worldDriveCue ?? ""), /保持安静歇着就好/u);
});

test("socialFriction rises on blockers/refusals, recovers on warm company or chat, cools overnight, and stays KPI-free", () => {
  const drive = createCompanionWorldDriveTracker({ sociability: 1.2, sensitivity: 1.2 });
  let now = 1_700_020_000_000;

  // Repeated blockers raise socialFriction above zero and keep bounded [0, 1]
  for (let i = 1; i <= 5; i += 1) {
    drive.observeFact(receiptFact(200 + i, "move_to_tile", "rejected", "clear_step_blocked", now), now);
    now += 2_000;
  }
  const tense = drive.reading(now);
  assert.ok(
    tense.socialFriction > 0.3 && tense.socialFriction <= 1,
    `expected socialFriction > 0.3, got ${String(tense.socialFriction)}`,
  );

  // Warm multiplayer chat / shared sit eases socialFriction and grows warmth
  now += WORLD_DRIVE_REFRACTORY_MS;
  drive.observeFact(
    {
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "mc_1",
      sourceEventId: "mc_1",
      correlationId: "mc_1",
      revision: 40,
      occurredAtMs: now,
      semanticKind: "multiplayer_chat",
      payload: { speaker: "HostPlayer", text: "忙半天了，来喝口茶歇会儿吧", addressedToThisPlayer: true, day: 5 },
    },
    now,
  );
  drive.observeFact(receiptFact(210, "sit_seat", "succeeded", "settled", now + 1000), now + 1000);
  const eased = drive.reading(now + 2000);
  assert.ok(eased.socialFriction < tense.socialFriction, "expected warm chat + sit_seat to ease socialFriction");
  assert.ok(eased.warmth > 0 && eased.warmth <= 1, `expected warmth > 0, got ${String(eased.warmth)}`);
  const cue = drive.consumeIdleCue(now + 2000);
  assert.equal(cue.hasInformationIncrement, true);
  assert.doesNotMatch(cue.cueTextZh, /\d|好感度|KPI/u);

  // Overnight day_started cools lingering socialFriction partially rather than hard-locking or erasing warm history abruptly
  drive.observeFact(
    {
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "day_next",
      sourceEventId: "day_next",
      correlationId: "day_next",
      revision: 41,
      occurredAtMs: now + 5000,
      semanticKind: "day_started",
      payload: { kind: "day_started" },
    },
    now + 5000,
  );
  const nextDay = drive.reading(now + 5000);
  assert.ok(nextDay.socialFriction < eased.socialFriction, "expected day_started to cool overnight socialFriction");
  assert.ok(nextDay.warmth >= 0 && nextDay.warmth < eased.warmth, "expected day_started to decay warmth gently");
});

test("bidirectional weather changes and first-visit non-Farm locations mark bounded deltas", () => {
  const drive = createCompanionWorldDriveTracker();
  let now = 1_700_030_000_000;

  // Baseline snapshot at Farm sunny produces no weather transition or first-visit delta.
  drive.observeFact(snapFact(1, { location: "Farm", weather: "sunny" }, now), now);
  assert.equal(drive.peekWeatherTransitionCue(), undefined);

  // Mid-session shift to rain marks rain_started & exposes weather transition cue.
  now += 5_000;
  drive.observeFact(snapFact(2, { location: "Farm", weather: "rain" }, now), now);
  assert.equal(drive.peekWeatherTransitionCue(), "sunny->rain");
  assert.equal(drive.consumeWeatherTransitionCue(), "sunny->rain");
  assert.equal(drive.consumeIdleCue(now + 1_000).deltaKind, "rain_started");

  // Clearing back to sunny marks weather_clearing.
  now += WORLD_DRIVE_REFRACTORY_MS;
  drive.observeFact(snapFact(3, { location: "Farm", weather: "sunny" }, now), now);
  assert.equal(drive.consumeWeatherTransitionCue(), "rain->sunny");
  assert.equal(drive.consumeIdleCue(now + 1_000).deltaKind, "weather_clearing");

  // Entering Beach for the first time marks new_location_entered; revisiting does not repeat.
  now += WORLD_DRIVE_REFRACTORY_MS;
  drive.observeFact(snapFact(4, { location: "Beach", weather: "sunny" }, now), now);
  assert.equal(drive.consumeIdleCue(now + 1_000).deltaKind, "new_location_entered");
  now += WORLD_DRIVE_REFRACTORY_MS;
  drive.observeFact(snapFact(5, { location: "Beach", weather: "sunny" }, now), now);
  assert.equal(drive.consumeIdleCue(now + 1_000).deltaKind, "none");
});

test("overnight rain transition arriving before day_started is preserved instead of wiped by day_reset", () => {
  const drive = createCompanionWorldDriveTracker();
  let now = 1_700_040_000_000;

  drive.observeFact(snapFact(1, { dayOfMonth: 11, weather: "sunny" }, now), now);
  now += 5_000;
  drive.observeFact(snapFact(2, { dayOfMonth: 12, weather: "rain", timeOfDay: 600 }, now), now);
  drive.observeFact(
    {
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "day_12",
      sourceEventId: "day_12",
      correlationId: "day_12",
      revision: 30,
      occurredAtMs: now,
      semanticKind: "day_started",
      payload: { kind: "day_started", totalDays: 12 },
    },
    now,
  );
  assert.equal(drive.peekWeatherTransitionCue(), "sunny->rain");
  assert.equal(drive.reading(now).pendingDelta, "rain_started");
  assert.equal(drive.consumeIdleCue(now + 1_000).deltaKind, "rain_started");
});

test("late-night curfew at 23:30+ raises exertion_resting drive so the companion winds down before 02:00 pass-out", () => {
  const drive = createCompanionWorldDriveTracker();
  let now = 1_700_050_000_000;

  drive.observeFact(snapFact(1, { dayOfMonth: 6, timeOfDay: 1800, stamina: 240 }, now), now);
  drive.consumeIdleCue(now + 1_000);
  now += WORLD_DRIVE_REFRACTORY_MS;
  drive.observeFact(snapFact(2, { dayOfMonth: 6, timeOfDay: 2330, stamina: 220 }, now), now);
  const reading = drive.reading(now + 1_000);
  assert.equal(reading.pendingDelta, "exertion_resting");
  assert.ok(reading.recentCauses.includes("late_night_curfew"));
  assert.ok(reading.exertion >= 0.6);
});
