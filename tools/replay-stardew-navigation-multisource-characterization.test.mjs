import assert from "node:assert";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

import {
  COMPLETION_REASON,
  NAVIGATION_ACTION,
  replayNavigationOperation,
} from "./replay-stardew-navigation-operation.mjs";

/**
 * THE BRIDGE ENVELOPE THIS GATE BUILDS ITS FRAMES WITH IS A HOST ARTIFACT, so this file's own load does not depend on it.
 *
 * `newEnvelope` is compiled into `host/dist-test/extensions/stardew/bridge/protocol.js` by `pnpm --dir host build:test`, and a checkout that never
 * ran that build has no such module. Imported at module top level, its absence is `ERR_MODULE_NOT_FOUND` for the WHOLE
 * file - every test here leaves the suite as though it had been deleted rather than failing - and a stale artifact is
 * followed in silence. So the artifact is PROBED here and READ where a frame is built, and its absence is a skip WITH A
 * NAME on every test: the multi-source half is unmeasured, not green.
 */
const BRIDGE_PROTOCOL = "../host/dist-test/extensions/stardew/bridge/protocol.js";
const BRIDGE_PROTOCOL_ABSENT = existsSync(new URL(BRIDGE_PROTOCOL, import.meta.url))
  ? false
  : "host_dist_test_artifact_absent: run pnpm --dir host build:test (asked for the bridge envelope these multi-source frames are built with)";
const requireFromHere = createRequire(import.meta.url);

/** The compiled bridge protocol, read where a frame is built. */
const bridge = () => requireFromHere(BRIDGE_PROTOCOL);

/**
 * A test of this replay, SKIPPED BY NAME when the compiled bridge protocol was never built.
 *
 * Every frame below is built by `newEnvelope`, so without the artifact there is nothing to replay - and a green suite
 * that measured nothing is the reading this file must not publish.
 */
const replayTest = (name, body) => test(name, { skip: BRIDGE_PROTOCOL_ABSENT }, body);

/**
 * Combined multi-hop replay + multi-source characterization integration tests.
 *
 * These tests verify that a multi-hop replay that passes with a valid
 * multi-source characterization artifact is correctly accepted, while a
 * multi-hop replay that would fail its own constraints is blocked regardless
 * of any characterization artifact. Characterization artifact validation is
 * the responsibility of the topology preflight; this test ensures the replay
 * module's multi-hop mode is correctly wired to the broader composition.
 *
 * No Stardew/SMAPI is launched, no pipes are connected, no fixtures written.
 */

const scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
};

const completionDetail = () =>
  `destination=dr1_${"A".repeat(20)};location=lc1_${"B".repeat(20)};arrived=true;postcondition=true`;

function requestFrame({ now, requestId = "rq1_AAAAAAAAAAAAAAAAAAAAAAAAAA" } = {}) {
  return bridge().newEnvelope(
    "execution_request",
    scope,
    {
      requestId,
      idempotencyKey: "ik1_CCCCCCCCCCCCCCCCCCCCCCCC",
      action: NAVIGATION_ACTION,
      args: { destination: { kind: "ref", ref: `dr1_${"D".repeat(22)}` } },
      expectedRevision: 7,
      deadlineMs: now + 30_000,
    },
    "corr_1",
    now,
  );
}

function receiptFrame(entry) {
  return bridge().newEnvelope(
    "execution_receipt",
    scope,
    {
      executionId: entry.executionId ?? "ex1_EEEEEEEEEEEEEEEEEEEEEEEE",
      requestId: entry.requestId ?? "rq1_AAAAAAAAAAAAAAAAAAAAAAAAAA",
      actionId: entry.actionId ?? NAVIGATION_ACTION,
      state: entry.state,
      reasonCode: entry.reasonCode ?? "navigation_started",
      revision: entry.now ?? Date.now(),
      evidence: entry.evidence ?? null,
      origin: entry.origin ?? { kind: "standalone" },
    },
    "corr_1",
    entry.now ?? Date.now(),
  );
}

function multiHopFrames(overrides = {}) {
  const now = overrides.now ?? Date.now();
  return [
    requestFrame({ now, requestId: overrides.requestId }),
    receiptFrame({ state: "accepted", reasonCode: "navigation_accepted", now, requestId: overrides.requestId }),
    receiptFrame({ state: "running", reasonCode: "navigation_started", now, requestId: overrides.requestId }),
    receiptFrame({ state: "running", reasonCode: "navigation_started", now, requestId: overrides.requestId }),
    receiptFrame({
      state: "succeeded",
      reasonCode: COMPLETION_REASON,
      evidence: { detail: completionDetail() },
      now,
      requestId: overrides.requestId,
    }),
  ];
}

// ====== Multi-hop replay acceptance ======

replayTest("multisource-replay: a valid multi-hop-shaped lineage passes multi-hop replay", () => {
  const frames = multiHopFrames();
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  assert.equal(report.ok, true);
  assert.equal(report.valid, true);
  assert.equal(report.success, true);
  assert.equal(report.state, "navigation_replay_completed");
  assert.equal(report.blocker, null);
  assert.equal(report.mode, "multi_hop_ordinary_warp");
});

replayTest("multisource-replay: a multi-hop replay with valid characterization does not expose route/hop facts", () => {
  const frames = multiHopFrames();
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  const { mode: _mode, ...publicReport } = report;
  const serialized = JSON.stringify(publicReport);
  assert.equal(serialized.includes("route"), false);
  assert.equal(serialized.includes("hop"), false);
  assert.equal(serialized.includes("tile"), false);
  assert.equal(serialized.includes("warp"), false);
  assert.equal(serialized.includes("leg"), false);
  assert.equal(serialized.includes("source"), false);
});

// ====== Multi-hop replay rejection ======

replayTest("multisource-replay: one-running receipt is rejected in multi-hop mode", () => {
  const now = Date.now();
  const frames = [
    requestFrame({ now }),
    receiptFrame({ state: "accepted", reasonCode: "navigation_accepted", now }),
    receiptFrame({ state: "running", reasonCode: "navigation_started", now }),
    receiptFrame({
      state: "succeeded",
      reasonCode: COMPLETION_REASON,
      evidence: { detail: completionDetail() },
      now,
    }),
  ];
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  assert.equal(report.ok, false);
  assert.equal(report.blocker.code, "multi_hop_running_count");
});

replayTest("multisource-replay: duplicate accepted receipts are rejected in multi-hop mode", () => {
  const now = Date.now();
  const frames = [
    requestFrame({ now }),
    receiptFrame({ state: "accepted", reasonCode: "navigation_accepted", now }),
    receiptFrame({ state: "accepted", reasonCode: "navigation_accepted", now }),
    receiptFrame({ state: "running", reasonCode: "navigation_started", now }),
    receiptFrame({ state: "running", reasonCode: "navigation_started", now }),
    receiptFrame({
      state: "succeeded",
      reasonCode: COMPLETION_REASON,
      evidence: { detail: completionDetail() },
      now,
    }),
  ];
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  assert.equal(report.ok, false);
  assert.equal(report.blocker.code, "multi_hop_accepted_count");
});

replayTest("multisource-replay: terminal before running receipts is rejected in multi-hop mode", () => {
  const now = Date.now();
  const frames = [
    requestFrame({ now }),
    receiptFrame({ state: "accepted", reasonCode: "navigation_accepted", now }),
    receiptFrame({
      state: "succeeded",
      reasonCode: COMPLETION_REASON,
      evidence: { detail: completionDetail() },
      now,
    }),
    receiptFrame({ state: "running", reasonCode: "navigation_started", now }),
    receiptFrame({ state: "running", reasonCode: "navigation_started", now }),
  ];
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  assert.equal(report.ok, false);
  assert.equal(report.blocker.code, "multi_hop_ordering");
});

replayTest(
  "multisource-replay: a non-final terminal (failed) among lifecycle receipts is rejected in multi-hop mode",
  () => {
    const now = Date.now();
    const frames = [
      requestFrame({ now }),
      receiptFrame({ state: "accepted", reasonCode: "navigation_accepted", now }),
      receiptFrame({ state: "running", reasonCode: "navigation_started", now }),
      receiptFrame({ state: "running", reasonCode: "navigation_started", now }),
      receiptFrame({ state: "failed", reasonCode: "native_transition_uncertain", now }),
    ];
    const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
    assert.equal(report.ok, false);
    assert.equal(report.blocker.code, "terminal_not_succeeded");
  },
);

replayTest("multisource-replay: a forbidden primitive in a running receipt is rejected in multi-hop mode", () => {
  const now = Date.now();
  const frames = multiHopFrames({ now });
  frames[2] = receiptFrame({
    state: "running",
    reasonCode: "navigation_started",
    now,
    evidence: { detail: "route=Farm_to_Mountain;destination=dr1_XXXXXXXXXXXXXXXXXXXXXX" },
  });
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  assert.equal(report.ok, false);
  assert.equal(report.blocker.code, "forbidden_primitive_leak");
});

replayTest("multisource-replay: a forbidden primitive in nested object evidence is rejected in multi-hop mode", () => {
  const now = Date.now();
  const frames = multiHopFrames({ now });
  frames[1] = receiptFrame({
    state: "accepted",
    reasonCode: "navigation_accepted",
    now,
    evidence: { detail: "destination=dr1_XXXX", nested: { route: { from: "Farm", to: "Mountain" } } },
  });
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  assert.equal(report.ok, false);
  assert.equal(report.blocker.code, "forbidden_primitive_leak");
});

// ====== Direct mode compatibility ======

replayTest("multisource-replay: direct replay mode with multi-hop-shaped frames still works", () => {
  const frames = multiHopFrames();
  const report = replayNavigationOperation(frames, { scope });
  assert.equal(report.ok, true);
  assert.equal(report.state, "navigation_replay_completed");
  assert.equal(report.mode, "direct");
});

replayTest("multisource-replay: direct replay mode does not require multi-hop receipt count", () => {
  const now = Date.now();
  const frames = [
    requestFrame({ now }),
    receiptFrame({ state: "accepted", reasonCode: "navigation_accepted", now }),
    receiptFrame({ state: "running", reasonCode: "navigation_started", now }),
    receiptFrame({
      state: "succeeded",
      reasonCode: COMPLETION_REASON,
      evidence: { detail: completionDetail() },
      now,
    }),
  ];
  const report = replayNavigationOperation(frames, { scope });
  assert.equal(report.ok, true);
  assert.equal(report.state, "navigation_replay_completed");
});

// ====== International action identity ======

replayTest("multisource-replay: a non-navigation action is rejected even with multi-hop frames", () => {
  const now = Date.now();
  const frames = multiHopFrames({ now });
  frames[3] = receiptFrame({
    actionId: "enter_mine",
    state: "running",
    reasonCode: "navigation_started",
    now,
  });
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  assert.equal(report.ok, false);
  assert.equal(report.blocker.code, "receipt_not_navigation_action");
});

// ====== Lifecycle ordering violations ======

replayTest("multisource-replay: running before accepted is rejected in multi-hop mode", () => {
  const now = Date.now();
  const frames = [
    requestFrame({ now }),
    receiptFrame({ state: "running", reasonCode: "navigation_started", now }),
    receiptFrame({ state: "accepted", reasonCode: "navigation_accepted", now }),
    receiptFrame({ state: "running", reasonCode: "navigation_started", now }),
    receiptFrame({
      state: "succeeded",
      reasonCode: COMPLETION_REASON,
      evidence: { detail: completionDetail() },
      now,
    }),
  ];
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  assert.equal(report.ok, false);
  assert.equal(report.blocker.code, "multi_hop_ordering");
});

replayTest("multisource-replay: meaningful_progress before accepted is rejected in multi-hop mode", () => {
  const now = Date.now();
  const frames = multiHopFrames({ now });
  frames.splice(1, 0, receiptFrame({ state: "meaningful_progress", reasonCode: "navigation_progress", now }));
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  assert.equal(report.ok, false);
  assert.equal(report.blocker.code, "multi_hop_ordering");
  assert.equal(report.blocker.detail, "accepted_not_first_receipt");
});

replayTest("multisource-replay: correlation mismatch is rejected in multi-hop mode", () => {
  const now = Date.now();
  const frames = multiHopFrames({ now });
  frames.push(
    receiptFrame({
      state: "running",
      reasonCode: "navigation_started",
      now,
      executionId: "ex1_OTHER_EXECUTION_ID_0000000000",
    }),
  );
  const report = replayNavigationOperation(frames, { scope, mode: "multi_hop_ordinary_warp" });
  assert.equal(report.ok, false);
  assert.equal(report.blocker.code, "correlation_mismatch");
});
