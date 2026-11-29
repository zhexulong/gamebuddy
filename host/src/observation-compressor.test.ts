import assert from "node:assert/strict";
import test from "node:test";

import { CompanionEventPump, FACT_PRODUCER, type PendingBatch, type WorldFact } from "./event-pump.js";
import {
  createObservationCompressor,
  MAX_OBSERVATION_DIGEST_BYTES,
  MAX_OBSERVATION_SPANS,
  simplifyWaypointsSquish,
} from "./observation-compressor.js";
import { readInFlightProgrammes } from "./program-status-wait.js";
import type { Snapshot } from "./protocol.js";

function farmerSnapshot(
  revision: number,
  otherFarmers: NonNullable<Snapshot["otherFarmers"]>,
  timeOfDay = 900,
): Snapshot {
  return {
    revision,
    location: "Farm",
    tile: { x: 40, y: 12 },
    stamina: 250,
    health: 100,
    actionable: true,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [],
    presentationLocale: "zh-CN",
    exhausted: false,
    timeOfDay,
    dayOfMonth: 2,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    otherFarmers,
    otherFarmersOmitted: 0,
  } as unknown as Snapshot;
}

test("single static snapshot emits empty observation digest (no bloat on one-frame reads)", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(
    farmerSnapshot(1, [
      {
        location: "Farm",
        x: 52,
        y: 12,
        name: "HostPlayer",
        facing: "right",
        heldQualifiedItemId: "none",
        heldDisplayName: "none",
        doing: "idle",
        emote: "none",
      },
    ]),
    10_000,
  );
  assert.equal(compressor.formatDigest(10_000), "");
});

test("State-Key RLE collapses 500 frames over 2 hours of unchanged farming into 1 bounded span", () => {
  const compressor = createObservationCompressor();
  const baseMs = 1_000_000;
  for (let i = 0; i < 500; i += 1) {
    // Minor 1-tile oscillation inside deadband (R=2) while continuously using hoe
    const dx = i % 2;
    compressor.observeSnapshot(
      farmerSnapshot(
        i + 1,
        [
          {
            location: "Farm",
            x: 52 + dx,
            y: 12,
            name: "HostPlayer",
            facing: "down",
            heldQualifiedItemId: "(T)Hoe",
            heldDisplayName: "Hoe",
            doing: "using_tool",
            emote: "none",
          },
        ],
        900 + Math.floor(i / 250) * 100,
      ),
      baseMs + i * 14_400, // ~2 hours across 500 frames
    );
  }
  assert.equal(compressor.spanCount, 1);
  const digest = compressor.formatDigest(baseMs + 499 * 14_400);
  assert.ok(digest.includes("HostPlayer@Farm(52,12) using_tool 2h"), `unexpected digest: ${digest}`);
  assert.ok(Buffer.byteLength(digest, "utf8") <= MAX_OBSERVATION_DIGEST_BYTES);
});

test("SQUISH keeps corner turning waypoints within capacity β and preserves path geometry", () => {
  const simplified = simplifyWaypointsSquish(
    [
      { x: 0, y: 0, atMs: 0 },
      { x: 3, y: 0, atMs: 1_000 },
      { x: 6, y: 0, atMs: 2_000 },
      { x: 10, y: 0, atMs: 3_000 }, // sharp corner
      { x: 10, y: 4, atMs: 4_000 },
      { x: 10, y: 8, atMs: 5_000 },
      { x: 10, y: 12, atMs: 6_000 },
    ],
    4,
  );
  assert.equal(simplified.length, 4);
  assert.deepEqual(simplified[0], { x: 0, y: 0, atMs: 0 });
  assert.deepEqual(simplified[simplified.length - 1], { x: 10, y: 12, atMs: 6_000 });
  assert.ok(
    simplified.some((p) => p.x === 10 && p.y === 0),
    `corner waypoint (10,0) should survive SQUISH eviction: ${JSON.stringify(simplified)}`,
  );
});

test("transient 2s emote during multi-frame movement survives Turn-Carry Edge Queue across observation_moved", async () => {
  let nowMs = 50_000;
  const pump = new CompanionEventPump(readInFlightProgrammes, () => nowMs);
  const pushSnap = (
    revision: number,
    other: Partial<NonNullable<Snapshot["otherFarmers"]>[number]>,
    stepMs: number,
  ) => {
    nowMs += stepMs;
    const payload = farmerSnapshot(revision, [
      {
        location: "Farm",
        x: 50,
        y: 12,
        name: "HostPlayer",
        facing: "right",
        heldQualifiedItemId: "none",
        heldDisplayName: "none",
        doing: "walking",
        emote: "none",
        ...other,
      },
    ]);
    pump.enqueueFact(
      {
        source: "stardew_mod",
        eventId: `snap_${revision}`,
        kind: "snapshot",
        revision,
        payload: payload as unknown as Record<string, unknown>,
      } as unknown as WorldFact,
      FACT_PRODUCER.adapterIngress,
    );
  };

  pushSnap(1, { x: 50, y: 12, doing: "walking", emote: "none" }, 1_000);
  pushSnap(2, { x: 52, y: 12, doing: "emoting", emote: "heart" }, 1_500);
  // 2s later, player resumes walking before companion's turn opens:
  pushSnap(3, { x: 56, y: 12, doing: "walking", emote: "none" }, 2_000);
  pushSnap(4, { x: 60, y: 12, doing: "walking", emote: "none" }, 5_000);

  pump.enqueuePlayerInput({
    source: "player_text",
    inputId: "in_1",
    eventId: "ev_1",
    text: "走了",
    locale: "zh-CN",
    timestampMs: nowMs,
  });
  const delivered: PendingBatch[] = [];
  await pump.flush({
    deliver: async (batch) => {
      delivered.push(batch);
    },
  });
  const firstBatch = delivered[0];
  assert.ok(firstBatch !== undefined);
  assert.ok(
    firstBatch.text.includes("同伴动态:") && firstBatch.text.includes("emote:heart@(52,12)"),
    `turn should carry transient heart emote edge even after it ended: ${firstBatch.text}`,
  );

  // Next turn sees consumed edges cleared while span memory stays bounded:
  pushSnap(5, { x: 65, y: 12, doing: "walking", emote: "none" }, 3_000);
  pump.enqueuePlayerInput({
    source: "player_text",
    inputId: "in_2",
    eventId: "ev_2",
    text: "到池塘了",
    locale: "zh-CN",
    timestampMs: nowMs,
  });
  await pump.flush({
    deliver: async (batch) => {
      delivered.push(batch);
    },
  });
  const secondBatch = delivered[1];
  assert.ok(secondBatch !== undefined);
  assert.equal(
    secondBatch.text.includes("emote:heart@(52,12)"),
    false,
    `already-delivered pending edge should not keep repeating: ${secondBatch.text}`,
  );
  assert.ok(secondBatch.text.includes("spans:"), `span history remains present: ${secondBatch.text}`);
});

test("span ring buffer obeys MAX_OBSERVATION_SPANS even across rapid state churn", () => {
  const compressor = createObservationCompressor();
  let nowMs = 1_000;
  for (let i = 0; i < MAX_OBSERVATION_SPANS + 10; i += 1) {
    nowMs += 5_000;
    compressor.observeSnapshot(
      farmerSnapshot(i + 1, [
        {
          location: i % 2 === 0 ? "Farm" : "SeedShop",
          x: 10 + i,
          y: 12,
          name: "HostPlayer",
          facing: "down",
          heldQualifiedItemId: "none",
          heldDisplayName: "none",
          doing: "idle",
          emote: "none",
        },
      ]),
      nowMs,
    );
  }
  assert.equal(compressor.spanCount, MAX_OBSERVATION_SPANS);
  assert.ok(Buffer.byteLength(compressor.formatDigest(nowMs), "utf8") <= MAX_OBSERVATION_DIGEST_BYTES);
});

test("switching held item while stationary idle does not fragment State-Key RLE span", () => {
  const compressor = createObservationCompressor();
  const baseMs = 10_000;
  const heldItems = ["none", "(T)Hoe", "(T)WateringCan", "(O)472"];
  for (let i = 0; i < heldItems.length; i += 1) {
    compressor.observeSnapshot(
      farmerSnapshot(i + 1, [
        {
          location: "Farm",
          x: 53,
          y: 13,
          name: "MockPlayer",
          facing: "down",
          heldQualifiedItemId: heldItems[i]!,
          heldDisplayName: heldItems[i]!,
          doing: "idle",
          emote: "none",
        },
      ]),
      baseMs + i * 30_000,
    );
  }
  assert.equal(compressor.spanCount, 1);
  const digest = compressor.formatDigest(baseMs + 90_000);
  assert.ok(digest.includes("MockPlayer@Farm(53,13) idle 2m"), `unexpected digest: ${digest}`);
});

test("re-reading the same snapshot revision does not extend the span's measured duration", () => {
  // The digest prints a span's DURATION (`formatAgeShort(span.endMs - span.startMs)`), so a poll that hands back the
  // snapshot it already read used to measure the poll rate: five reads of ONE revision a minute apart printed "1m" for a
  // span in which nothing in the world had happened.
  const compressor = createObservationCompressor();
  const baseMs = 5_000_000;
  const row = {
    location: "Farm",
    x: 40,
    y: 9,
    name: "HostPlayer",
    facing: "down",
    heldQualifiedItemId: "(T)Hoe",
    heldDisplayName: "Hoe",
    doing: "using_tool",
    emote: "none",
  } as const;
  compressor.observeSnapshot(farmerSnapshot(7, [row], 900), baseMs);
  compressor.observeSnapshot(farmerSnapshot(7, [row], 900), baseMs + 30_000);
  compressor.observeSnapshot(farmerSnapshot(7, [row], 900), baseMs + 60_000);
  // Nothing in the world changed between those three reads, so there is no multi-frame history to describe - and, the
  // point of the fix, no "1m" duration claim manufactured out of the poll rate.
  assert.equal(compressor.formatDigest(baseMs + 60_000), "", "three reads of one revision must not become a duration");
  // A new revision IS a new observation, and the span grows by exactly that gap (90 s -> "2m" at this rounding).
  compressor.observeSnapshot(farmerSnapshot(8, [row], 900), baseMs + 90_000);
  const grew = compressor.formatDigest(baseMs + 90_000);
  assert.ok(grew.includes("using_tool 2m"), `a new revision must extend the span: ${grew}`);
});
