import assert from "node:assert/strict";
import test from "node:test";

import {
  buildHostFollowStep,
  HOST_FOLLOW_CADENCE_GAME_MINUTES,
  hostFollowCadenceKey,
  normalizeFollowLocation,
} from "./paired-host-follow.mjs";
import { deliverPairedDayTimeline } from "./paired-companion-scenarios.mjs";

test("normalizeFollowLocation accepts only canonical ASCII location ids", () => {
  assert.equal(normalizeFollowLocation("Farm"), "Farm");
  assert.equal(normalizeFollowLocation("  FarmHouse "), "FarmHouse");
  assert.equal(normalizeFollowLocation("GameBuddyFixtureNavigation农场"), null);
  assert.equal(normalizeFollowLocation("农场"), null);
  assert.equal(normalizeFollowLocation(""), null);
  assert.equal(normalizeFollowLocation(null), null);
});

test("buildHostFollowStep reads canonical locationId before localized location", () => {
  const previous = process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW;
  process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW = "1";
  try {
    const canonical = buildHostFollowStep(
      { location: "GameBuddyFixtureNavigation农场", locationId: "Farm", tile: { x: 52, y: 12 } },
      930,
    );
    assert.deepEqual(canonical, {
      stepId: "host_follow_930",
      action: "walk_to_tile",
      location: "Farm",
      x: 54,
      y: 12,
      nearby: true,
      optional: true,
    });

    const fallbackCanonical = buildHostFollowStep({ location: "FarmHouse", tile: { x: 8, y: 4 } }, 1000);
    assert.equal(fallbackCanonical?.location, "FarmHouse");

    assert.equal(
      buildHostFollowStep({ location: "GameBuddyFixtureNavigation农场", tile: { x: 52, y: 12 } }, 930),
      null,
      "localized-only location without canonical locationId must fail closed",
    );
    assert.equal(
      buildHostFollowStep(
        { location: "Farm", locationId: "GameBuddyFixtureNavigation农场", tile: { x: 52, y: 12 } },
        930,
      ),
      null,
      "non-canonical locationId must fail closed even beside a canonical location",
    );
    assert.equal(
      buildHostFollowStep(
        { location: "GameBuddyFixtureNavigation农场", locationId: "农场", tile: { x: 52, y: 12 } },
        930,
      ),
      null,
      "localized locationId must fail closed",
    );
    assert.equal(
      buildHostFollowStep(
        { location: "GameBuddyFixtureNavigation农场", locationId: "Farm", tile: { x: Number.NaN, y: 12 } },
        930,
      ),
      null,
      "missing finite tile coordinates must fail closed",
    );
  } finally {
    if (previous === undefined) delete process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW;
    else process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW = previous;
  }
});

test("buildHostFollowStep stays disabled unless GAMEBUDDY_PAIRED_HOST_FOLLOW is exactly 1", () => {
  const previous = process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW;
  delete process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW;
  try {
    assert.equal(buildHostFollowStep({ locationId: "Farm", tile: { x: 52, y: 12 } }, 930), null);
  } finally {
    if (previous !== undefined) process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW = previous;
  }
});

test("hostFollowCadenceKey groups clocks into bounded 5 game-minute follow buckets", () => {
  assert.equal(HOST_FOLLOW_CADENCE_GAME_MINUTES, 5);
  assert.equal(hostFollowCadenceKey(600), hostFollowCadenceKey(604));
  assert.notEqual(hostFollowCadenceKey(604), hostFollowCadenceKey(605));
  assert.notEqual(hostFollowCadenceKey(604), hostFollowCadenceKey(610));
  assert.equal(hostFollowCadenceKey(0), null);
  assert.equal(hostFollowCadenceKey(1260), null);
  assert.equal(hostFollowCadenceKey("not-a-clock"), null);
});

test("deliverPairedDayTimeline follows every 5 game-minute bucket when host follow is enabled", () => {
  const previous = process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW;
  process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW = "1";
  try {
    const armed = new Set();
    const appended = [];
    const timeline = [];
    const base = {
      dayOf: 1,
      scenarioConfig: { allowDefaultDayTimeline: true },
      armed,
      hostWalkTile: { x: 52, y: 16 },
      chestTile: null,
      dayTimelineOf: () => [{ atHhmm: 1_000, steps: [{ stepId: "field", action: "clear_tile" }] }],
      hostPlayerScript: "host-player-script.json",
      appendHostPlayerScript: (_path, steps) => {
        appended.push(...steps);
        return { ok: true, reason: null, seqs: steps.map((_, index) => appended.length - index) };
      },
      milestoneStepPayload: ({ atHhmm, hhmm, armed: ok }) => ({ atHhmm, hhmm, armed: ok }),
      timeline: (entry) => timeline.push(entry),
      now: () => 1_000,
      startedAtMs: 0,
      reading: { locationId: "Farm", location: "GameBuddyFixtureNavigation农场", tile: { x: 60, y: 20 } },
    };

    deliverPairedDayTimeline({ ...base, hhmm: 603 });
    assert.equal(appended.length, 1, "first tick in a bucket arms one follow step");
    assert.equal(appended[0].stepId, "host_follow_603");
    deliverPairedDayTimeline({ ...base, hhmm: 604 });
    assert.equal(appended.length, 1, "same 5-minute bucket does not arm another follow step");
    deliverPairedDayTimeline({ ...base, hhmm: 606 });
    assert.equal(appended.length, 2, "next 5-minute bucket arms the next follow step");
    assert.equal(appended[1].stepId, "host_follow_606");
    deliverPairedDayTimeline({ ...base, hhmm: 1_000 });
    assert.equal(appended.length, 3, "a scheduled milestone in follow mode still arms a follow step");
    assert.match(appended[2].stepId, /^host_follow_1/u);
    deliverPairedDayTimeline({ ...base, hhmm: 1_001 });
    assert.equal(appended.length, 3, "the same bucket served by the scheduled milestone does not duplicate");
  } finally {
    if (previous === undefined) delete process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW;
    else process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW = previous;
  }
});
