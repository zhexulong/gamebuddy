import assert from "node:assert/strict";
import test from "node:test";

import { CompanionEventPump, FACT_PRODUCER, type PendingBatch, type WorldFact } from "./event-pump.js";
import { composeFactBrief } from "./fact-brief.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";
import {
  createObservationCompressor,
  MAX_CROSS_MAP_WAYPOINTS,
  MAX_OBSERVATION_DIGEST_BYTES,
  MAX_OBSERVATION_EDGES,
  MAX_OBSERVATION_SPANS,
  MAX_SEGMENTS_PER_ACTOR,
  MAX_SELF_WAYPOINTS,
  MAX_SQUISH_WAYPOINTS,
  RECENCY_HALF_LIFE_MS,
  simplifyWaypointsSquish,
  TRACE_GAP_MS,
  TRACE_WINDOW_MS,
} from "./observation-compressor.js";
import { readInFlightProgrammes } from "./program-status-wait.js";
import { PLAYER_DOING_VALUES } from "./player-state-policy.js";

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

/**
 * One other-farmer row: the nine facts the family shipped with plus the six `edge_diff_only` members, all measured.
 *
 * A row is built by spreading this and overriding, so a member added to the wire lands in every case once rather than in
 * each literal - the fixture is a producer of the shape, not a second copy of it.
 */
const FARMER_ROW: NonNullable<Snapshot["otherFarmers"]>[number] = Object.freeze({
  playerId: "2002",
  location: "Farm",
  x: 52,
  y: 12,
  name: "HostPlayer",
  facing: "right",
  heldQualifiedItemId: "none",
  heldDisplayName: "none",
  doing: "idle",
  emote: "none",
  hatDisplayName: "none",
  shirtDisplayName: "none",
  pantsDisplayName: "none",
  bootsDisplayName: "none",
  staminaBand: "normal",
  caughtDisplayName: "none",
  witnessedNpcEvents: [],
});

/** One row of the family, with every member a case names overridden. */
function farmerRow(
  overrides: Partial<NonNullable<Snapshot["otherFarmers"]>[number]> = {},
): NonNullable<Snapshot["otherFarmers"]>[number] {
  return { ...FARMER_ROW, ...overrides };
}

test("single static snapshot emits empty observation digest (no bloat on one-frame reads)", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(
    farmerSnapshot(1, [
      {
        ...FARMER_ROW,
      },
    ]),
    10_000,
  );
  assert.equal(compressor.formatDigest(10_000), "");
});

test("State-Key RLE collapses frames within 2-minute window into 1 relative trace per actor without splitting on walking/idle", () => {
  const compressor = createObservationCompressor();
  const baseMs = 1_000_000;
  for (let i = 0; i < 12; i += 1) {
    const dx = i % 2;
    compressor.observeSnapshot(
      farmerSnapshot(
        i + 1,
        [
          farmerRow({
            x: 52 + dx,
            y: 12,
            facing: i % 2 === 0 ? "left" : "right",
            doing: i % 2 === 0 ? "walking" : "idle",
          }),
        ],
        900,
      ),
      baseMs + i * 5_000,
    );
  }
  assert.equal(compressor.spanCount, 1);
  const digest = compressor.formatDigest(baseMs + 11 * 5_000);
  assert.ok(digest.includes("HostPlayer@Farm 相对(+12,+0) 55s · 共12帧"), `unexpected digest: ${digest}`);
  assert.equal(digest.includes("你移"), false, "stationary self must omit self displacement tag");
  assert.equal(digest.includes("你("), false, "stationary self must omit self trajectory");
  assert.equal(digest.includes("观测"), false, "frame count uses 共N帧 phrasing");
  assert.equal(digest.includes("left"), false, "facing must not enter relative trace");
  assert.equal(digest.includes("right"), false, "facing must not enter relative trace");
  assert.equal(digest.includes("同行"), false);
  assert.equal(digest.includes("跟随"), false);
  assert.ok(Buffer.byteLength(digest, "utf8") <= MAX_OBSERVATION_DIGEST_BYTES);
});

test("recency-weighted SQUISH keeps recent waypoints denser than older ones over a 2-minute window", () => {
  const points = [
    { x: 0, y: 0, atMs: 0 },
    { x: 4, y: 3, atMs: 15_000 }, // old detour
    { x: 8, y: 0, atMs: 30_000 },
    { x: 12, y: 3, atMs: 45_000 }, // old detour
    { x: 16, y: 0, atMs: 60_000 },
    { x: 20, y: 2, atMs: 80_000 }, // recent detour
    { x: 24, y: 0, atMs: 95_000 },
    { x: 28, y: 2, atMs: 108_000 }, // most recent detour
    { x: 32, y: 0, atMs: 120_000 },
  ];
  const waypointBudget = 5;
  const simplified = simplifyWaypointsSquish(points, waypointBudget, RECENCY_HALF_LIFE_MS);
  assert.equal(simplified.length, waypointBudget);
  assert.deepEqual(simplified[0], points[0]);
  assert.deepEqual(simplified[simplified.length - 1], points[points.length - 1]);
  const recentKept = simplified.filter((p) => p.atMs >= 80_000 && p.atMs < 120_000).length;
  const oldKept = simplified.filter((p) => p.atMs > 0 && p.atMs < 60_000).length;
  assert.ok(recentKept > oldKept, `expected recent points (${recentKept}) > old points (${oldKept})`);
  const unweighted = simplifyWaypointsSquish(points, 5);
  assert.notDeepEqual(simplified, unweighted, "recency weighting must change which waypoints survive");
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
      farmerRow({
        x: 50,
        facing: "right",
        doing: "walking",
        ...other,
      }),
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
    firstBatch.text.includes("同伴动态(相对坐标 dx=对方x-你x,+x东,+y南):") &&
      firstBatch.text.includes("emote:heart@(52,12)"),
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

test("different-map to same-map retains both segments inside 2-minute window without cross-map subtraction", () => {
  const compressor = createObservationCompressor();
  const baseMs = 10_000;
  for (let i = 0; i < 6; i += 1) {
    compressor.observeSnapshot(
      farmerSnapshot(i + 1, [farmerRow({ name: "葡萄", location: "Town", x: 10 + i * 4, y: 20 })]),
      baseMs + i * 5_000,
    );
  }
  const crossDigest = compressor.formatDigest(baseMs + 25_000);
  assert.equal(crossDigest.includes("相对("), false, `cross-map must not emit relative coords: ${crossDigest}`);
  assert.equal(crossDigest.includes("观测"), false, `frame phrasing must be 共N帧: ${crossDigest}`);
  assert.ok(crossDigest.includes("共6帧"), `cross-map segment states its total frame count: ${crossDigest}`);
  const arrowCount = (crossDigest.match(/→/g) ?? []).length;
  assert.ok(
    arrowCount <= MAX_CROSS_MAP_WAYPOINTS - 1,
    `cross-map capped at ${MAX_CROSS_MAP_WAYPOINTS} pts: ${crossDigest}`,
  );

  compressor.observeSnapshot(
    farmerSnapshot(7, [farmerRow({ name: "葡萄", location: "Farm", x: 38, y: 13 })]),
    baseMs + 30_000,
  );
  const snap2 = {
    ...farmerSnapshot(8, [farmerRow({ name: "葡萄", location: "Farm", x: 43, y: 15 })]),
    tile: { x: 45, y: 14 },
  } as unknown as Snapshot;
  compressor.observeSnapshot(snap2, baseMs + 35_000);
  const snap3 = {
    ...farmerSnapshot(9, [farmerRow({ name: "葡萄", location: "Farm", x: 47, y: 16 })]),
    tile: { x: 45, y: 14 },
  } as unknown as Snapshot;
  compressor.observeSnapshot(snap3, baseMs + 40_000);
  const sameDigest = compressor.formatDigest(baseMs + 40_000);
  assert.ok(sameDigest.includes("->Farm(38,13)"), `location edge preserved: ${sameDigest}`);
  const segments = sameDigest.slice(sameDigest.indexOf("spans: ") + "spans: ".length).split(" | ");
  assert.equal(segments.length, 2, `both Town and Farm segments retained: ${sameDigest}`);
  assert.ok(segments[0]!.startsWith("葡萄@Town ("), `Town segment first (oldest): ${sameDigest}`);
  assert.equal(segments[0]!.includes("相对("), false, `no cross-map subtraction: ${sameDigest}`);
  assert.ok(segments[0]!.includes("25s · 共6帧"), `Town segment duration/frames intact: ${sameDigest}`);
  assert.equal(
    segments[1],
    "葡萄@Farm 相对(-2,+1)@0s→(+2,+2)@10s · 你(40,12)→(45,14) · 共3帧",
    `moving self relative segment: ${sameDigest}`,
  );
  assert.equal(sameDigest.includes("观测"), false, `frame phrasing must be 共N帧: ${sameDigest}`);
});

test("moving self emits compact 你(x,y)→... trajectory bounded to MAX_SELF_WAYPOINTS on detours", () => {
  const compressor = createObservationCompressor();
  const baseMs = 1_500_000;
  const tiles = [
    { x: 40, y: 12 },
    { x: 45, y: 12 },
    { x: 45, y: 17 },
    { x: 45, y: 22 },
  ];
  tiles.forEach((tile, index) => {
    compressor.observeSnapshot(
      {
        ...farmerSnapshot(index + 1, [farmerRow({ name: "葡萄", location: "Farm", x: tile.x + 2, y: tile.y + 1 })]),
        tile,
      } as unknown as Snapshot,
      baseMs + index * 5_000,
    );
  });
  const digest = compressor.formatDigest(baseMs + 15_000);
  assert.ok(
    digest.includes("葡萄@Farm 相对(+2,+1) 15s · 你(40,12)→(45,12)→(45,22) · 共4帧"),
    `unexpected detour digest: ${digest}`,
  );
  const selfPoints = digest.match(/\(\d+,\d+\)(?:→\(\d+,\d+\))*/g) ?? [];
  assert.ok(
    selfPoints.some((points) => (points.match(/\(/g) ?? []).length <= MAX_SELF_WAYPOINTS),
    digest,
  );
  assert.equal(digest.includes("你移"), false, `self displacement must be coordinate path: ${digest}`);
  assert.equal(digest.includes("观测"), false, `frame phrasing must be 共N帧: ${digest}`);
  assert.equal(digest.includes("同行"), false);
  assert.equal(digest.includes("跟随"), false);
});

test("rapid map flipping respects MAX_SEGMENTS_PER_ACTOR while retaining oldest-to-newest order", () => {
  const compressor = createObservationCompressor();
  const baseMs = 2_000_000;
  for (let i = 0; i < 8; i += 1) {
    compressor.observeSnapshot(
      farmerSnapshot(i + 1, [
        farmerRow({ name: "葡萄", location: i % 2 === 0 ? "Town" : "Farm", x: 10 + i * 4, y: 20 }),
      ]),
      baseMs + i * 5_000,
    );
  }
  const digest = compressor.formatDigest(baseMs + 7 * 5_000);
  assert.equal(compressor.spanCount, MAX_SEGMENTS_PER_ACTOR, `per-actor segment cap: ${String(compressor.spanCount)}`);
  assert.ok(compressor.spanCount <= MAX_OBSERVATION_SPANS, "global span cap still holds");
  const segments = digest.slice(digest.indexOf("spans: ") + "spans: ".length).split(" | ");
  assert.equal(segments.length, MAX_SEGMENTS_PER_ACTOR, `all retained segments rendered: ${digest}`);
  assert.ok(segments[0]!.startsWith("葡萄@Farm 相对("), `oldest retained segment first: ${digest}`);
  assert.ok(segments[1]!.startsWith("葡萄@Town ("), `middle retained segment absolute: ${digest}`);
  assert.ok(segments[2]!.startsWith("葡萄@Farm 相对("), `newest active segment last: ${digest}`);
  for (const segment of segments) assert.ok(segment.includes("共1帧"), `each segment has one frame: ${digest}`);
  assert.equal(digest.includes("观测"), false, `frame phrasing must be 共N帧: ${digest}`);
});

test("observation gap past TRACE_GAP_MS closes old segment and starts a fresh one while retaining the closed segment", () => {
  const compressor = createObservationCompressor();
  const baseMs = 1_000_000;
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow({ name: "葡萄", x: 42, y: 12 })]), baseMs);
  compressor.observeSnapshot(farmerSnapshot(2, [farmerRow({ name: "葡萄", x: 42, y: 12 })]), baseMs + 5_000);
  assert.ok(compressor.formatDigest(baseMs + 5_000).includes("共2帧"));

  compressor.observeSnapshot(
    farmerSnapshot(3, [farmerRow({ name: "葡萄", x: 45, y: 12 })]),
    baseMs + 5_000 + TRACE_GAP_MS + 10_000,
  );
  compressor.observeSnapshot(
    farmerSnapshot(4, [farmerRow({ name: "葡萄", x: 45, y: 12 })]),
    baseMs + 10_000 + TRACE_GAP_MS + 10_000,
  );
  const afterGap = compressor.formatDigest(baseMs + 10_000 + TRACE_GAP_MS + 10_000);
  const segments = afterGap.slice(afterGap.indexOf("spans: ") + "spans: ".length).split(" | ");
  assert.equal(segments.length, 2, `gap retains closed + fresh segments: ${afterGap}`);
  assert.equal(
    segments[0],
    "葡萄@Farm 相对(+2,+0) 5s · 共2帧",
    `closed segment duration/frames preserved: ${afterGap}`,
  );
  assert.equal(segments[1], "葡萄@Farm 相对(+5,+0) 5s · 共2帧", `fresh segment restarts duration/frames: ${afterGap}`);
  assert.equal(afterGap.includes("观测"), false, `frame phrasing must be 共N帧: ${afterGap}`);
});

test("observation gap equal to TRACE_GAP_MS does not close the current segment", () => {
  const compressor = createObservationCompressor();
  const baseMs = 2_000_000;
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow({ name: "葡萄", x: 42, y: 12 })]), baseMs);
  compressor.observeSnapshot(farmerSnapshot(2, [farmerRow({ name: "葡萄", x: 42, y: 12 })]), baseMs + TRACE_GAP_MS);
  assert.equal(compressor.spanCount, 1);
  assert.ok(compressor.formatDigest(baseMs + TRACE_GAP_MS).includes("共2帧"));
});

test("tight digest budget progressively shrinks closed segments, then active segments, then drops oldest closed segments without ellipsis", () => {
  const observeScenario = (maxDigestBytes: number): string => {
    const compressor = createObservationCompressor({ maxDigestBytes });
    const baseMs = 3_000_000;
    const phaseA = [
      { companion: { x: 40, y: 12 }, offset: { x: 2, y: 1 } },
      { companion: { x: 43, y: 15 }, offset: { x: 6, y: 5 } },
      { companion: { x: 46, y: 18 }, offset: { x: 10, y: 9 } },
      { companion: { x: 49, y: 21 }, offset: { x: 14, y: 13 } },
      { companion: { x: 52, y: 24 }, offset: { x: 18, y: 17 } },
    ];
    phaseA.forEach((step, index) => {
      compressor.observeSnapshot(
        {
          ...farmerSnapshot(index + 1, [
            farmerRow({
              name: "葡萄",
              location: "Farm",
              x: step.companion.x + step.offset.x,
              y: step.companion.y + step.offset.y,
            }),
          ]),
          tile: step.companion,
        } as unknown as Snapshot,
        baseMs + index * 5_000,
      );
    });
    for (let index = 0; index < 5; index += 1) {
      compressor.observeSnapshot(
        {
          ...farmerSnapshot(10 + index, [
            farmerRow({ name: "葡萄", location: "Town", x: 10 + index * 5, y: 20 + index * 3 }),
          ]),
          tile: { x: 52, y: 24 },
        } as unknown as Snapshot,
        baseMs + 25_000 + index * 5_000,
      );
    }
    const phaseC = [
      { companion: { x: 60, y: 20 }, offset: { x: 2, y: 1 } },
      { companion: { x: 64, y: 23 }, offset: { x: 6, y: 3 } },
      { companion: { x: 68, y: 26 }, offset: { x: 10, y: 5 } },
      { companion: { x: 72, y: 29 }, offset: { x: 14, y: 7 } },
      { companion: { x: 76, y: 32 }, offset: { x: 18, y: 9 } },
    ];
    phaseC.forEach((step, index) => {
      compressor.observeSnapshot(
        {
          ...farmerSnapshot(20 + index, [
            farmerRow({
              name: "葡萄",
              location: "Farm",
              x: step.companion.x + step.offset.x,
              y: step.companion.y + step.offset.y,
            }),
          ]),
          tile: step.companion,
        } as unknown as Snapshot,
        baseMs + 50_000 + index * 5_000,
      );
    });
    return compressor.formatDigest(baseMs + 70_000);
  };
  const baseDigest = observeScenario(100_000);
  const baseSegments = baseDigest.slice(baseDigest.indexOf("spans: ") + "spans: ".length).split(" | ");
  assert.equal(baseSegments.length, 3, `base digest has two closed + active segments: ${baseDigest}`);
  const baseEdges = baseDigest.slice(0, baseDigest.indexOf("; spans: "));
  assert.ok(baseEdges.startsWith("edges: "), `scenario carries edges: ${baseDigest}`);
  assert.ok(baseSegments[2]!.includes("共5帧"), `active frame count present: ${baseDigest}`);
  assert.ok(baseSegments[2]!.includes("你("), `active self path present: ${baseDigest}`);
  assert.ok(baseSegments[0]!.includes("你("), `closed A self path present in base: ${baseDigest}`);
  const baseActive = baseSegments[2]!;
  const baseBytes = Buffer.byteLength(baseDigest, "utf8");
  let sawClosedOnly = false;
  let sawActiveShrunk = false;
  let sawDroppedClosed = false;
  let lastClosedCount = baseSegments.slice(0, -1).length;
  let lastSegmentCount = baseSegments.length;
  for (let budget = baseBytes - 1; budget >= 80; budget -= 1) {
    const digest = observeScenario(budget);
    if (digest.includes("…")) continue;
    assert.ok(Buffer.byteLength(digest, "utf8") <= budget, `digest exceeds budget ${String(budget)}: ${digest}`);
    const edgePart = digest.includes("; spans: ") ? digest.slice(0, digest.indexOf("; spans: ")) : digest;
    assert.equal(edgePart, baseEdges, `edges unchanged at budget ${String(budget)}: ${digest}`);
    const segments = digest.slice(digest.indexOf("spans: ") + "spans: ".length).split(" | ");
    assert.ok(segments.length <= lastSegmentCount, `segment count monotonic: ${digest}`);
    lastSegmentCount = segments.length;
    const active = segments[segments.length - 1]!;
    assert.ok(active.includes("共5帧"), `active frame count intact at budget ${String(budget)}: ${digest}`);
    assert.ok(active.startsWith("葡萄@Farm 相对("), `active segment intact at budget ${String(budget)}: ${digest}`);
    const closedCount = segments.filter((segment) => segment !== active).length;
    assert.ok(closedCount <= lastClosedCount, `closed count monotonic: ${digest}`);
    lastClosedCount = closedCount;
    if (segments.length === 3 && active === baseActive && segments[0]!.includes("你(") === false) sawClosedOnly = true;
    if (segments.length === 3 && active !== baseActive && closedCount === 2) sawActiveShrunk = true;
    if (segments.length < 3 && active === segments[segments.length - 1]) {
      if (segments.length === 2) {
        assert.ok(segments[0]!.startsWith("葡萄@Town ("), `oldest closed A dropped first: ${digest}`);
      }
      assert.ok(active.includes("共5帧"), `active survives closed drops: ${digest}`);
      sawDroppedClosed = true;
    }
  }
  assert.ok(sawClosedOnly, "expected a budget where only closed segments shrink while active stays intact");
  assert.ok(sawActiveShrunk, "expected a budget where active segment shrinks while closed remain");
  assert.ok(sawDroppedClosed, "expected a budget where oldest closed segments are dropped while active remains");
});

test("tight digest budget drops oldest closed segments while keeping edges and active 共N帧 intact without ellipsis", () => {
  const compressor = createObservationCompressor({ maxDigestBytes: 150 });
  const baseMs = 1_000;
  for (let i = 0; i < MAX_SQUISH_WAYPOINTS + 6; i += 1) {
    compressor.observeSnapshot(
      farmerSnapshot(i + 1, [farmerRow({ name: "葡萄", x: 40 + i * 3, y: 12 + (i % 2) * 3 })]),
      baseMs + i * 5_000,
    );
  }
  const digest = compressor.formatDigest(baseMs + (MAX_SQUISH_WAYPOINTS + 5) * 5_000);
  assert.ok(Buffer.byteLength(digest, "utf8") <= 150, `digest exceeded cap: ${digest}`);
  assert.ok(digest.includes("共"), `must preserve active frame count: ${digest}`);
  assert.equal(digest.includes("观测"), false, `must not regress to 观测N帧: ${digest}`);
  assert.equal(digest.includes("…"), false, `should down-sample waypoints instead of tail ellipsis: ${digest}`);
});

test("trace expires cleanly after TRACE_WINDOW_MS without new snapshots", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow({ name: "葡萄", x: 42, y: 12 })]), 1_000);
  compressor.observeSnapshot(farmerSnapshot(2, [farmerRow({ name: "葡萄", x: 45, y: 12 })]), 6_000);
  const beforeExpiry = compressor.formatDigest(6_000);
  assert.notEqual(beforeExpiry, "");
  assert.ok(beforeExpiry.includes("共2帧"), `live segment states its frames: ${beforeExpiry}`);
  assert.equal(compressor.formatDigest(6_000 + TRACE_WINDOW_MS + 5_000), "");
  assert.equal(compressor.spanCount, 0, "segment past window is evicted");
});

test("switching held item while stationary idle does not fragment State-Key RLE span", () => {
  const compressor = createObservationCompressor();
  const baseMs = 10_000;
  const heldItems = ["none", "(T)Hoe", "(T)WateringCan", "(O)472"];
  for (let i = 0; i < heldItems.length; i += 1) {
    compressor.observeSnapshot(
      farmerSnapshot(i + 1, [
        farmerRow({
          x: 53,
          y: 13,
          name: "MockPlayer",
          facing: "down",
          heldQualifiedItemId: heldItems[i]!,
          heldDisplayName: heldItems[i]!,
        }),
      ]),
      baseMs + i * 10_000,
    );
  }
  assert.equal(compressor.spanCount, 1);
  const digest = compressor.formatDigest(baseMs + 30_000);
  assert.ok(digest.includes("MockPlayer@Farm 相对(+13,+1) 30s · 共4帧"), `unexpected digest: ${digest}`);
  assert.equal(digest.includes("观测"), false, `frame phrasing must be 共N帧: ${digest}`);
});

test("re-reading the same snapshot revision does not extend the span's measured duration", () => {
  // The digest prints a span's DURATION (`formatAgeShort(span.endMs - span.startMs)`), so a poll that hands back the
  // snapshot it already read used to measure the poll rate: five reads of ONE revision a minute apart printed "1m" for a
  // span in which nothing in the world had happened.
  const compressor = createObservationCompressor();
  const baseMs = 5_000_000;
  const row = farmerRow({
    x: 40,
    y: 9,
    facing: "down",
    heldQualifiedItemId: "(T)Hoe",
    heldDisplayName: "Hoe",
    doing: "using_tool",
  });
  compressor.observeSnapshot(farmerSnapshot(7, [row], 900), baseMs);
  compressor.observeSnapshot(farmerSnapshot(7, [row], 900), baseMs + 30_000);
  compressor.observeSnapshot(farmerSnapshot(7, [row], 900), baseMs + 60_000);
  // Nothing in the world changed between those three reads, so there is no multi-frame history to describe - and, the
  // point of the fix, no "1m" duration claim manufactured out of the poll rate.
  assert.equal(compressor.formatDigest(baseMs + 60_000), "", "three reads of one revision must not become a duration");
  // A new revision IS a new observation; past TRACE_GAP_MS it restarts cleanly as 1 frame rather than manufacturing 2m.
  compressor.observeSnapshot(farmerSnapshot(8, [row], 900), baseMs + 90_000);
  const grew = compressor.formatDigest(baseMs + 90_000);
  assert.ok(grew.includes("共1帧"), `a new revision past gap must restart frame count cleanly: ${grew}`);
  assert.equal(grew.includes("观测"), false, `frame phrasing must be 共N帧: ${grew}`);
});

/**
 * THE THREE FIELD GROUPS, one case each plus the two shared rules.
 *
 * These are the module's own cases; `gates/product/check-observation-edge-contract.mjs` drives the same properties over the
 * policy's whole `edge_diff_only` population, so a field added there is judged without an edit here. What this file pins is
 * the SHAPE of each group's detail and the aggregation that stops four garment changes from spending four edge slots.
 */
test("a worn hat is one outfit edge on the frame it changed, and nothing on the frame after", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow({ hatDisplayName: "Straw Hat" })]), 1_000);
  // First sight is a baseline: the hat was already on when the companion arrived.
  assert.equal(compressor.pendingEdgeCount, 0, "a first reading emits nothing");

  compressor.observeSnapshot(farmerSnapshot(2, [farmerRow({ hatDisplayName: "Knight's Helmet" })]), 2_000);
  const digest = compressor.formatDigest(2_000);
  assert.equal(compressor.pendingEdgeCount, 1, "one garment is one edge");
  assert.ok(digest.includes("帽子 Straw Hat->Knight's Helmet"), `the edge names the change: ${digest}`);
  assert.deepEqual(compressor.pendingEdges(2_000)[0]?.postValues, ["Knight's Helmet"]);

  compressor.markTurnDelivered(2_000);
  compressor.observeSnapshot(farmerSnapshot(3, [farmerRow({ hatDisplayName: "Knight's Helmet" })]), 3_000);
  assert.equal(compressor.pendingEdgeCount, 0, "the same hat on the next frame is not a new change");
});

test("changing every garment at once is ONE edge, so a full change of clothes cannot spend the whole queue", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow()]), 1_000);
  compressor.observeSnapshot(
    farmerSnapshot(
      2,
      [
        farmerRow({
          hatDisplayName: "Straw Hat",
          shirtDisplayName: "Green Shirt",
          pantsDisplayName: "Farmer Pants",
          bootsDisplayName: "Sneakers",
        }),
      ],
      2_000,
    ),
  );
  const digest = compressor.formatDigest(2_000);
  assert.equal(compressor.pendingEdgeCount, 1, `four garments are one act: ${digest}`);
  for (const label of ["帽子 ", "上衣 ", "裤子 ", "靴子 "]) assert.ok(digest.includes(label), digest);
});

test("an exertion band is an edge only where it crosses, never where a number drifts", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow({ staminaBand: "normal" })]), 1_000);
  // The band IS the discretisation: `normal -> normal` is what a stamina number drifting inside the band looks like.
  compressor.observeSnapshot(farmerSnapshot(2, [farmerRow({ staminaBand: "normal" })]), 2_000);
  assert.equal(compressor.pendingEdgeCount, 0, "a value inside the band is not a crossing");

  compressor.observeSnapshot(farmerSnapshot(3, [farmerRow({ staminaBand: "exhausted" })]), 3_000);
  assert.equal(compressor.pendingEdgeCount, 1, "crossing two band edges in one frame is still one edge");
  assert.ok(
    compressor.formatDigest(3_000).includes("体力 充足(normal)->透支(exhausted)"),
    compressor.formatDigest(3_000),
  );
});

test("a measured gap is not a crossing: not_measured on either side emits nothing", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow({ staminaBand: "not_measured" })]), 1_000);
  compressor.observeSnapshot(farmerSnapshot(2, [farmerRow({ staminaBand: "low" })]), 2_000);
  assert.equal(compressor.pendingEdgeCount, 0, "a body whose stamina was not measured did not become tired");
});

test("a witnessed gift is one edge, and the same counter held at one never re-reports it", () => {
  const compressor = createObservationCompressor();
  const gift = { npcName: "Penny", kind: "gift" as const };
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow()]), 1_000);
  compressor.observeSnapshot(farmerSnapshot(2, [farmerRow({ witnessedNpcEvents: [gift] })]), 2_000);
  assert.equal(compressor.pendingEdgeCount, 1, "one moment is one edge");
  assert.ok(compressor.formatDigest(2_000).includes("目击 gift->Penny"), compressor.formatDigest(2_000));

  compressor.markTurnDelivered(2_000);
  // The frame after the moment carries an empty list, and a frame that repeats it (a bridge that re-sent one) reports
  // nothing: the pair of name and kind is the event's identity.
  compressor.observeSnapshot(farmerSnapshot(3, [farmerRow({ witnessedNpcEvents: [gift] })]), 3_000);
  assert.equal(compressor.pendingEdgeCount, 0, "a repeated event list is not a second moment");
});

test("otherFarmers outfit/presence changes are observed even when action revision did not advance", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(farmerSnapshot(15, [farmerRow({ hatDisplayName: "none" })]), 1_000);
  assert.equal(compressor.pendingEdgeCount, 0);

  // Companion stood idle so action revision remained 15, while the partner put on a Straw Hat.
  compressor.observeSnapshot(farmerSnapshot(15, [farmerRow({ hatDisplayName: "草帽" })]), 3_000);
  assert.equal(compressor.pendingEdgeCount, 1, "partner outfit change at same action revision must not be dropped");
  assert.ok(compressor.formatDigest(3_000).includes("帽子 未戴->草帽"), compressor.formatDigest(3_000));
});

test("fact brief axis convention appears only when the digest carries relative coordinates", () => {
  const reading = {
    snapshot: farmerSnapshot(1, []),
    revision: 1,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
  };
  const withRelative = composeFactBrief({
    inputs: [],
    snapshot: reading,
    events: [],
    locale: "zh-CN",
    partnerObservationDigest: "spans: 葡萄@Farm 相对(-2,+1) 40s · 共12帧",
  });
  assert.ok(
    withRelative.includes("同伴动态(相对坐标 dx=对方x-你x,+x东,+y南): spans: 葡萄@Farm 相对(-2,+1) 40s · 共12帧"),
    `relative digest carries axis convention: ${withRelative}`,
  );
  const withoutRelative = composeFactBrief({
    inputs: [],
    snapshot: reading,
    events: [],
    locale: "zh-CN",
    partnerObservationDigest: "spans: 葡萄@Town (10,20) 40s · 共6帧",
  });
  assert.ok(withoutRelative.includes("同伴动态: spans: 葡萄@Town (10,20) 40s · 共6帧"), withoutRelative);
  assert.equal(
    withoutRelative.includes("相对坐标"),
    false,
    `axis convention omitted without 相对(: ${withoutRelative}`,
  );
});

test("localized zh-CN snapshot.location matches canonical otherFarmers[].location through locationId", () => {
  const compressor = createObservationCompressor();
  const baseMs = 50_000;
  const localizedFarm = (rev: number, otherX: number, otherY: number, selfX: number, selfY: number) =>
    ({
      ...farmerSnapshot(rev, [farmerRow({ name: "葡萄", location: "Farm", x: otherX, y: otherY })]),
      location: "GameBuddyFixtureNavigation农场",
      locationId: "Farm",
      locationDisplayName: "农场",
      tile: { x: selfX, y: selfY },
    }) as unknown as Snapshot;
  compressor.observeSnapshot(localizedFarm(1, 52, 12, 50, 12), baseMs);
  compressor.observeSnapshot(localizedFarm(2, 56, 14, 50, 12), baseMs + 5_000);
  const digest = compressor.formatDigest(baseMs + 5_000);
  assert.match(
    digest,
    /葡萄@Farm 相对\(\+2,\+0\)@0s→\(\+6,\+2\)@5s · 共2帧/u,
    `expected relative trace via canonical locationId, got: ${digest}`,
  );

  const townSnap = {
    ...farmerSnapshot(3, [farmerRow({ name: "葡萄", location: "Town", x: 10, y: 20 })]),
    location: "GameBuddyFixtureNavigation农场",
    locationId: "Farm",
    locationDisplayName: "农场",
    tile: { x: 50, y: 12 },
  } as unknown as Snapshot;
  compressor.observeSnapshot(townSnap, baseMs + 10_000);
  const afterTown = compressor.formatDigest(baseMs + 10_000);
  assert.match(afterTown, /葡萄@Town \(10,20\)/u, `cross-map must stay absolute: ${afterTown}`);
});

test("mismatched locationId or localized-only location without locationId does not fuzzy-match", () => {
  const crossMapDigest = (locationFields: Readonly<{ locationId?: string | null }>): string => {
    const compressor = createObservationCompressor();
    const baseMs = 75_000;
    const snap = (rev: number, otherX: number, otherY: number) =>
      ({
        ...farmerSnapshot(rev, [farmerRow({ name: "葡萄", location: "Farm", x: otherX, y: otherY })]),
        location: "GameBuddyFixtureNavigation农场",
        locationDisplayName: "农场",
        ...locationFields,
        tile: { x: 50, y: 12 },
      }) as unknown as Snapshot;
    compressor.observeSnapshot(snap(1, 52, 12), baseMs);
    compressor.observeSnapshot(snap(2, 56, 14), baseMs + 5_000);
    return compressor.formatDigest(baseMs + 5_000);
  };

  const mismatched = crossMapDigest({ locationId: "Town" });
  assert.equal(mismatched.includes("相对("), false, `mismatched locationId must not fuzzy-match Farm: ${mismatched}`);
  assert.ok(mismatched.includes("葡萄@Farm (52,12)→(56,14)"), `mismatched locationId stays cross-map: ${mismatched}`);

  const localizedOnly = crossMapDigest({});
  assert.equal(
    localizedOnly.includes("相对("),
    false,
    `localized snapshot.location without locationId must not fuzzy-match Farm: ${localizedOnly}`,
  );
  assert.ok(
    localizedOnly.includes("葡萄@Farm (52,12)→(56,14)"),
    `localized-only location stays cross-map: ${localizedOnly}`,
  );
});

test("doing edges cover every active tool-use doing and sitting, never the resting or catch-only words", () => {
  const excluded = new Set(["fishing_caught", "emoting", "walking", "idle", "not_measured"]);
  for (const doing of PLAYER_DOING_VALUES) {
    const compressor = createObservationCompressor();
    compressor.observeSnapshot(farmerSnapshot(1, [farmerRow()]), 1_000);
    compressor.observeSnapshot(
      farmerSnapshot(
        2,
        [
          farmerRow({
            doing,
            emote: doing === "emoting" ? "heart" : "none",
            caughtDisplayName: doing === "fishing_caught" ? "Carp" : "none",
          }),
        ],
        2_000,
      ),
    );
    const edges = compressor.pendingEdges(2_000);
    const doingEdges = edges.filter((edge) => edge.kind === "doing");
    const catchEdges = edges.filter((edge) => edge.kind === "fishing_catch");
    if (excluded.has(doing)) {
      assert.equal(doingEdges.length, 0, `${doing} must not emit a doing edge: ${JSON.stringify(edges)}`);
    } else {
      assert.equal(doingEdges.length, 1, `${doing} must emit one doing edge: ${JSON.stringify(edges)}`);
      assert.equal(doingEdges[0]?.detail, `${doing}@(52,12)`, `the edge names the active doing: ${doing}`);
    }
    assert.equal(
      catchEdges.length,
      doing === "fishing_caught" ? 1 : 0,
      `${doing}: only a real catch frame emits fishing_catch: ${JSON.stringify(edges)}`,
    );
  }
});

test("fishing_catch is an edge only when entering a real catch; none, not_measured and unchanged emit zero", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow({ caughtDisplayName: "none" })]), 1_000);
  assert.equal(compressor.pendingEdgeCount, 0, "first sight is a baseline");

  compressor.observeSnapshot(farmerSnapshot(2, [farmerRow({ caughtDisplayName: "Carp" })]), 2_000);
  const edge = compressor.pendingEdges(2_000)[0];
  assert.equal(compressor.pendingEdgeCount, 1, "entering a real catch is one edge");
  assert.equal(edge?.kind, "fishing_catch");
  assert.equal(edge?.to, "Carp");
  assert.deepEqual(edge?.postValues, ["Carp"]);
  assert.ok(compressor.formatDigest(2_000).includes("钓上 无->Carp"), compressor.formatDigest(2_000));

  compressor.markTurnDelivered(2_000);
  assert.equal(compressor.pendingEdgeCount, 0, "delivery clears the edge");
  compressor.observeSnapshot(farmerSnapshot(3, [farmerRow({ caughtDisplayName: "none" })]), 3_000);
  assert.equal(compressor.pendingEdgeCount, 0, "Carp -> none updates the baseline and emits 0 edges");
  compressor.observeSnapshot(farmerSnapshot(4, [farmerRow({ caughtDisplayName: "not_measured" })]), 4_000);
  assert.equal(compressor.pendingEdgeCount, 0, "a measurement gap emits 0 edges");
  compressor.observeSnapshot(farmerSnapshot(5, [farmerRow({ caughtDisplayName: "Carp" })]), 5_000);
  assert.equal(compressor.pendingEdgeCount, 0, "not_measured -> Carp is a gap, not a catch entry");
  compressor.observeSnapshot(farmerSnapshot(6, [farmerRow({ caughtDisplayName: "Carp" })]), 6_000);
  assert.equal(compressor.pendingEdgeCount, 0, "an unchanged value emits 0 edges");

  const first = createObservationCompressor();
  first.observeSnapshot(farmerSnapshot(1, [farmerRow({ caughtDisplayName: "Carp" })]), 1_000);
  assert.equal(first.pendingEdgeCount, 0, "a farmer already holding a fish on first sight is a baseline");
});

test("a catch frame sets live doing to fishing_caught and emits only the fishing_catch edge", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow({ doing: "fishing", caughtDisplayName: "none" })]), 1_000);
  compressor.observeSnapshot(
    farmerSnapshot(2, [farmerRow({ doing: "fishing_caught", caughtDisplayName: "Carp" })]),
    2_000,
  );
  const edges = compressor.pendingEdges(2_000);
  assert.equal(edges.length, 1, `a catch is one rich edge, not two: ${JSON.stringify(edges)}`);
  assert.equal(edges[0]?.kind, "fishing_catch");
  assert.equal(
    edges.some((edge) => edge.kind === "doing"),
    false,
    "doing still reads fishing_caught in the row without a duplicate doing edge",
  );

  compressor.markTurnDelivered(2_000);
  compressor.observeSnapshot(
    farmerSnapshot(3, [farmerRow({ doing: "fishing_caught", caughtDisplayName: "none" })]),
    3_000,
  );
  assert.equal(compressor.pendingEdgeCount, 0, "putting the fish away emits no catch edge and no doing edge");

  compressor.observeSnapshot(farmerSnapshot(4, [farmerRow({ doing: "fishing", caughtDisplayName: "none" })]), 4_000);
  const next = compressor.pendingEdges(4_000);
  assert.equal(next.length, 1, `leaving the catch frame for casting is one doing edge: ${JSON.stringify(next)}`);
  assert.equal(next[0]?.kind, "doing");
  assert.equal(next[0]?.detail, "fishing@(52,12)");
});

test("not_measured on either side of a doing change emits no doing edge", () => {
  const compressor = createObservationCompressor();
  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow({ doing: "not_measured" })]), 1_000);
  compressor.observeSnapshot(farmerSnapshot(2, [farmerRow({ doing: "watering" })]), 2_000);
  assert.equal(compressor.pendingEdgeCount, 0, "a body nobody measured did not start watering");

  compressor.observeSnapshot(farmerSnapshot(3, [farmerRow({ doing: "not_measured" })]), 3_000);
  assert.equal(compressor.pendingEdgeCount, 0, "a body that stopped being measured did not stop watering");
});

test("adversarial fan-out: 50 rapid tool, catch, emote and outfit transitions in 10s stay bounded and coalesce", () => {
  const compressor = createObservationCompressor();
  const baseMs = 10_000;
  const activeDoings = PLAYER_DOING_VALUES.filter(
    (value) => !["fishing_caught", "emoting", "walking", "idle", "not_measured"].includes(value),
  );
  const forbiddenDoingDetail = /^(?:fishing_caught|emoting|walking|idle|not_measured)@/u;
  const hats = ["none", "Straw Hat", "Cowboy Hat", "Top Hat"];

  compressor.observeSnapshot(farmerSnapshot(1, [farmerRow({ doing: "idle", caughtDisplayName: "none" })]), baseMs);

  for (let step = 0; step < 50; step += 1) {
    const revision = step + 2;
    const nowMs = baseMs + (step + 1) * 200;
    const phase = step % 6;
    let override: Partial<NonNullable<Snapshot["otherFarmers"]>[number]>;
    if (step === 49) {
      override = { doing: "idle", caughtDisplayName: "none", emote: "none", hatDisplayName: hats[step % hats.length]! };
    } else if (phase === 0) {
      override = {
        doing: "fishing_caught",
        caughtDisplayName: (step / 6) % 2 === 0 ? "Carp" : "Trout",
        emote: "none",
        hatDisplayName: hats[step % hats.length]!,
      };
    } else if (phase === 1) {
      override = { doing: "fishing_caught", caughtDisplayName: "none", emote: "none" };
    } else if (phase === 2) {
      override = {
        doing: "emoting",
        caughtDisplayName: "none",
        emote: step % 12 === 2 ? "heart" : "question",
        hatDisplayName: hats[step % hats.length]!,
      };
    } else if (phase === 3) {
      override = { doing: "walking", caughtDisplayName: "none", emote: "none" };
    } else if (phase === 4) {
      override = {
        doing: activeDoings[step % activeDoings.length]!,
        caughtDisplayName: "none",
        emote: "none",
        hatDisplayName: hats[step % hats.length]!,
      };
    } else {
      override = { doing: "not_measured", caughtDisplayName: "not_measured", emote: "none" };
    }

    compressor.observeSnapshot(farmerSnapshot(revision, [farmerRow(override)]), nowMs);
    const edges = compressor.pendingEdges(nowMs);
    const doingEdges = edges.filter((edge) => edge.kind === "doing");
    const catchEdges = edges.filter((edge) => edge.kind === "fishing_catch");
    assert.ok(doingEdges.length <= 1, `at most one unconsumed doing edge: ${JSON.stringify(edges)}`);
    assert.ok(catchEdges.length <= 1, `at most one unconsumed fishing_catch edge: ${JSON.stringify(edges)}`);
    for (const edge of doingEdges)
      assert.equal(
        forbiddenDoingDetail.test(edge.detail),
        false,
        `a resting or catch-only doing never becomes a doing edge: ${edge.detail}`,
      );
    for (const edge of catchEdges)
      assert.equal(edge.detail.includes("->none"), false, `returning to none never emits a catch edge: ${edge.detail}`);
  }

  const endMs = baseMs + 50 * 200;
  assert.ok(compressor.pendingEdgeCount <= MAX_OBSERVATION_EDGES, `edge count ${compressor.pendingEdgeCount}`);
  const digest = compressor.formatDigest(endMs);
  assert.ok(
    Buffer.byteLength(digest, "utf8") <= MAX_OBSERVATION_DIGEST_BYTES,
    `digest ${Buffer.byteLength(digest, "utf8")} bytes`,
  );
  const edges = compressor.pendingEdges(endMs);
  assert.ok(edges.filter((edge) => edge.kind === "doing").length <= 1, "one doing slot per actor");
  assert.ok(edges.filter((edge) => edge.kind === "fishing_catch").length <= 1, "one fishing_catch slot per actor");
  assert.equal(
    edges.some((edge) => edge.kind === "doing" && edge.detail.startsWith("idle@")),
    false,
    "a measured idle is not announced as an active change",
  );
  assert.equal(
    edges.some((edge) => edge.kind === "fishing_catch" && edge.detail.includes("->none")),
    false,
    "no catch edge survives as a stale none value",
  );

  compressor.markTurnDelivered(endMs);
  assert.equal(compressor.pendingEdgeCount, 0, "markTurnDelivered drains every pending edge");
  compressor.observeSnapshot(
    farmerSnapshot(52, [
      farmerRow({ doing: "idle", caughtDisplayName: "none", emote: "none", hatDisplayName: hats[49 % hats.length]! }),
    ]),
    endMs + 200,
  );
  assert.equal(
    compressor.pendingEdgeCount,
    0,
    "after delivery and while idle with no catch, no stale doing or caughtDisplayName edge returns",
  );
});
