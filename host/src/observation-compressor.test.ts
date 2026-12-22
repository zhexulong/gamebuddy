import assert from "node:assert/strict";
import test from "node:test";

import { CompanionEventPump, FACT_PRODUCER, type PendingBatch, type WorldFact } from "./event-pump.js";
import type { Snapshot } from "./games/stardew/bridge/protocol.js";
import {
  createObservationCompressor,
  MAX_OBSERVATION_DIGEST_BYTES,
  MAX_OBSERVATION_SPANS,
  simplifyWaypointsSquish,
} from "./observation-compressor.js";
import { readInFlightProgrammes } from "./program-status-wait.js";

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
          farmerRow({
            x: 52 + dx,
            facing: "down",
            heldQualifiedItemId: "(T)Hoe",
            heldDisplayName: "Hoe",
            doing: "using_tool",
          }),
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
        farmerRow({
          location: i % 2 === 0 ? "Farm" : "SeedShop",
          x: 10 + i,
          facing: "down",
        }),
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
        farmerRow({
          x: 53,
          y: 13,
          name: "MockPlayer",
          facing: "down",
          heldQualifiedItemId: heldItems[i]!,
          heldDisplayName: heldItems[i]!,
        }),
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
  // A new revision IS a new observation, and the span grows by exactly that gap (90 s -> "2m" at this rounding).
  compressor.observeSnapshot(farmerSnapshot(8, [row], 900), baseMs + 90_000);
  const grew = compressor.formatDigest(baseMs + 90_000);
  assert.ok(grew.includes("using_tool 2m"), `a new revision must extend the span: ${grew}`);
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
