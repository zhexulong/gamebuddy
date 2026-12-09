import assert from "node:assert/strict";
import test from "node:test";
import { runPickupForageSmoke } from "./run-stardew-native-local-player-pickup-forage-smoke.mjs";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";

const CAPABILITIES = [
  "cancel_active_execution",
  "inspect_self",
  "move_to_tile",
  "observe_scene",
  "pickup_forage",
  "enter_exit",
];

/**
 * A well-formed uniform ground summary: 13 scanned tiles, all grass, so the
 * dominant kind is the whole scan and there are no exceptions. Ground assertions
 * in these tests fail on shape or arithmetic, never on map contents.
 */
const UNIFORM_GRASS = {
  dominantKind: "grass",
  dominantTileCount: 13,
  scannedTileCount: 13,
  exceptions: [],
  omittedExceptionTileCount: 0,
};

function fixtureConfig(overrides = {}) {
  return {
    NativeLocalPlayerFixture: { Enable: true },
    Portfolio: { Enable: false },
    HostAutomation: { Enable: false },
    HostFarmhandProvisioning: { Enable: false },
    FarmhandProvisioner: { Enable: false },
    ...overrides,
  };
}

function createFake({
  location = "Farm",
  tile = { x: 3, y: 4 },
  capabilities = CAPABILITIES,
  forageTargets = [],
  warps = [],
  includeStaleReceipt = false,
  evidenceDetail,
  ground = UNIFORM_GRASS,
} = {}) {
  const listeners = new Set();
  let revision = 3;
  let currentLocation = location;
  let currentTile = { ...tile };
  let targets = forageTargets.map((target) => ({ ...target }));
  let sceneObservationSequence = 0;
  let latestScene = null;
  const state = { catalogRegistrations: publishedActionRegistrations(), latestReceipt: null };
  const snapshotOf = () => ({
    revision,
    location: currentLocation,
    tile: { ...currentTile },
    actionable: true,
    activeExecution: null,
    capabilities: [...capabilities],
    forageTargets: targets.map((target) => ({ ...target })),
    warps: warps.map((warp) => ({ ...warp })),
  });
  const observeScene = async () => {
    sceneObservationSequence += 1;
    latestScene = {
      observationId: `so1_observation_${sceneObservationSequence}`,
      currentLocation,
      currentRegion: "outdoor",
      affordances: targets.map((target) => {
        const dx = target.x - currentTile.x;
        const dy = target.y - currentTile.y;
        return {
          ref: "sr1_AAAAAAAAAAAAAAAA",
          kind: "forage",
          name: target.qualifiedItemId,
          distance: Math.abs(dx) + Math.abs(dy),
          direction:
            dx === 0 && dy === 0
              ? "CurrentTile"
              : Math.abs(dx) >= Math.abs(dy)
                ? dx < 0
                  ? "West"
                  : "East"
                : dy < 0
                  ? "North"
                  : "South",
          actionHint: "pickup_forage",
        };
      }),
      summary: "A forage is nearby.",
      partial: false,
      truncatedReason: null,
      ground: ground === null ? null : { ...ground },
    };
    return latestScene;
  };
  state.snapshot = snapshotOf();
  const publish = (payload) => {
    state.latestReceipt = payload;
    for (const listener of listeners) listener({ type: "execution_receipt", payload });
  };
  const client = {
    state,
    observe: async () => {
      state.snapshot = snapshotOf();
      return state.snapshot;
    },
    execute: async ({ requestId, action, args }) => {
      const accepted = {
        requestId,
        executionId: `execution-${action}-${revision + 1}`,
        state: "accepted",
        reasonCode: "accepted",
        revision: revision + 1,
      };
      if (action === "move_to_tile") {
        revision += 1;
        publish(accepted);
        currentTile = { x: args.x, y: args.y };
        publish({ ...accepted, state: "succeeded", reasonCode: "target_reached", revision });
        return accepted;
      }
      if (action === "enter_exit") {
        revision += 1;
        publish(accepted);
        currentLocation = "Farm";
        currentTile = { x: warps[0]?.targetX ?? args.x, y: warps[0]?.targetY ?? args.y };
        publish({ ...accepted, state: "succeeded", reasonCode: "travel_completed", revision });
        return accepted;
      }
      if (action === "pickup_forage") {
        revision += 1;
        publish(accepted);
        if (
          !args.sceneTarget ||
          args.sceneTarget.observationId !== latestScene?.observationId ||
          args.sceneTarget.ref !== latestScene?.affordances[0]?.ref
        )
          throw new Error("invalid_scene_target");
        const picked = targets.find((entry) => entry.targetId === args.expectedTargetId);
        if (!picked) throw new Error(`unknown_forage_target:${args.expectedTargetId}`);
        targets = targets.filter((entry) => entry.targetId !== picked.targetId);
        if (includeStaleReceipt)
          // A stale receipt for a different execution must never satisfy the wait.
          publish({ ...accepted, executionId: "execution-stale", state: "succeeded", reasonCode: "forage_picked_up" });
        publish({
          ...accepted,
          state: "succeeded",
          reasonCode: "forage_picked_up",
          revision,
          evidence: {
            detail:
              evidenceDetail ??
              `location=${currentLocation};targetIdentity=${picked.targetId};tile=${picked.x},${picked.y};item=${picked.qualifiedItemId};removed=True;inventory_before=0;inventory_after=${picked.stack}`,
          },
        });
        return accepted;
      }
      throw new Error(`unexpected_action:${action}`);
    },
    observeScene,
    onFact: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return client;
}

const OPTIONS = { moveTimeoutMs: 2_000, travelTimeoutMs: 2_000, forageTimeoutMs: 2_000, postconditionTimeoutMs: 2_000 };

/** A fake client plus the receipt sink the runner needs, wired as the other tests do. */
function fakeSession(options) {
  const client = createFake(options);
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });
  return { client, receipts };
}

test("pickup-forage runner passes with exact terminal correlation and fresh reread", async () => {
  const target = { targetId: "forage_target_1", x: 3, y: 4, qualifiedItemId: "(O)16", stack: 1 };
  const client = createFake({ forageTargets: [target], includeStaleReceipt: true });
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });

  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "passed");
  assert.equal(result.reasonCode, "forage_picked_up");
  assert.equal(result.receipt.reasonCode, "forage_picked_up");
  assert.deepEqual(result.trace[0].args.sceneTarget, {
    observationId: "so1_observation_1",
    ref: "sr1_AAAAAAAAAAAAAAAA",
  });
  // The binding travels as action args and must stay exactly {observationId, ref};
  // the Agent's ground facts ride alongside it, not inside it.
  assert.deepEqual(result.observedGround, UNIFORM_GRASS, "the live result must record the observed ground");
  assert.equal(result.evidence.item, "(O)16");
  assert.equal(result.evidence.removed, "True");
  assert.equal(result.targetGone, true);
  assert.equal(result.inventoryDeltaProven, true);
  assert.deepEqual(
    result.trace.map((entry) => entry.action),
    ["pickup_forage"],
  );
  assert.deepEqual(result.after.forageTargets, []);
  assert.equal(result.after.hasLocation, true);
});

test("pickup-forage runner blocks on mismatched evidence", async () => {
  const target = { targetId: "forage_target_1", x: 3, y: 4, qualifiedItemId: "(O)16", stack: 1 };
  const client = createFake({
    forageTargets: [target],
    evidenceDetail:
      "location=Farm;targetIdentity=forage_target_1;tile=5,5;item=(O)16;removed=True;inventory_before=0;inventory_after=1",
  });
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });

  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "forage_postcondition_mismatch");
});

test("pickup-forage runner blocks on invalid evidence format", async () => {
  const target = { targetId: "forage_target_1", x: 3, y: 4, qualifiedItemId: "(O)16", stack: 1 };
  const client = createFake({ forageTargets: [target], evidenceDetail: "location=Farm;broken" });
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });

  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "invalid_forage_evidence");
});

test("pickup-forage runner blocks on a non-isolated capability surface", async () => {
  const client = createFake({
    capabilities: ["cancel_active_execution", "pickup_forage", "inspect_self", "move_to_tile"],
  });
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });

  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /native_required_capability_missing/);
  assert.equal(result.trace.length, 0);
});

test("pickup-forage runner moves to the forage target before picking up", async () => {
  const target = { targetId: "forage_target_1", x: 10, y: 10, qualifiedItemId: "(O)16", stack: 1 };
  const client = createFake({ tile: { x: 6, y: 6 }, forageTargets: [target] });
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });

  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "passed");
  assert.equal(result.reasonCode, "forage_picked_up");
  const actions = result.trace.map((entry) => entry.action);
  assert.equal(actions[0], "move_to_tile");
  assert.equal(actions[actions.length - 1], "pickup_forage");
  assert.ok(actions.length > 2, "expected bounded movement search before pickup");
});

test("pickup-forage runner travels to Farm before picking up forage", async () => {
  const target = { targetId: "forage_target_1", x: 3, y: 4, qualifiedItemId: "(O)16", stack: 1 };
  const client = createFake({
    location: "FarmHouse",
    tile: { x: 2, y: 2 },
    warps: [{ sourceX: 1, sourceY: 2, targetLocation: "Farm", targetX: 3, targetY: 4 }],
    forageTargets: [target],
  });
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });

  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "passed");
  assert.equal(result.reasonCode, "forage_picked_up");
  assert.deepEqual(
    result.trace.map((entry) => entry.action),
    ["enter_exit", "pickup_forage"],
  );
  assert.equal(result.before.hasLocation, true);
  assert.equal(result.after.hasLocation, true);
});

test("pickup-forage runner rejects an observation without ground", async () => {
  const { client, receipts } = fakeSession({
    location: "Farm",
    tile: { x: 8, y: 8 },
    forageTargets: [{ x: 9, y: 8, qualifiedItemId: "(O)18", targetId: "forage_b1c2", stack: 1 }],
    ground: null,
  });
  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /scene_ground_missing/);
});

test("pickup-forage runner rejects ground whose counts do not reconcile", async () => {
  const { client, receipts } = fakeSession({
    location: "Farm",
    tile: { x: 8, y: 8 },
    forageTargets: [{ x: 9, y: 8, qualifiedItemId: "(O)18", targetId: "forage_b1c2", stack: 1 }],
    // 6 dominant + 1 exception + 0 omitted != 13 scanned.
    ground: {
      dominantKind: "grass",
      dominantTileCount: 6,
      scannedTileCount: 13,
      exceptions: [{ tileX: 8, tileY: 7, kind: "stone" }],
      omittedExceptionTileCount: 0,
    },
  });
  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /scene_ground_counts_do_not_reconcile/);
});

test("pickup-forage runner rejects a dominant kind that is not the most frequent", async () => {
  const { client, receipts } = fakeSession({
    location: "Farm",
    tile: { x: 8, y: 8 },
    forageTargets: [{ x: 9, y: 8, qualifiedItemId: "(O)18", targetId: "forage_b1c2", stack: 1 }],
    // Nothing omitted, so the full multiset is on the wire: grass claims 3 but
    // stone is listed 4 times, so "dominant = grass" would be a lie.
    ground: {
      dominantKind: "grass",
      dominantTileCount: 3,
      scannedTileCount: 13,
      exceptions: [
        { tileX: 1, tileY: 1, kind: "stone" },
        { tileX: 2, tileY: 1, kind: "stone" },
        { tileX: 3, tileY: 1, kind: "stone" },
        { tileX: 4, tileY: 1, kind: "stone" },
        { tileX: 5, tileY: 1, kind: "dirt" },
        { tileX: 6, tileY: 1, kind: "dirt" },
        { tileX: 7, tileY: 1, kind: "dirt" },
        { tileX: 8, tileY: 1, kind: "wood" },
        { tileX: 9, tileY: 1, kind: "wood" },
        { tileX: 1, tileY: 2, kind: "other" },
      ],
      omittedExceptionTileCount: 0,
    },
  });
  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /scene_ground_dominant_not_most_frequent/);
});

// Regression: "dominant" is the most frequent kind OTHER THAN `other`, not a
// strict majority of the scan. A ground that is mostly unrecognised but has a
// clear named surface must still be reported, not rejected.
test("pickup-forage runner accepts a dominant kind that is not a majority", async () => {
  const { client, receipts } = fakeSession({
    location: "Farm",
    tile: { x: 8, y: 8 },
    forageTargets: [{ x: 9, y: 8, qualifiedItemId: "(O)18", targetId: "forage_b1c2", stack: 1 }],
    // 4 grass + 3 stone + 6 other: grass is dominant with 4 of 13.
    ground: {
      dominantKind: "grass",
      dominantTileCount: 4,
      scannedTileCount: 13,
      exceptions: [
        { tileX: 1, tileY: 1, kind: "stone" },
        { tileX: 2, tileY: 1, kind: "stone" },
        { tileX: 3, tileY: 1, kind: "stone" },
        { tileX: 1, tileY: 2, kind: "other" },
        { tileX: 2, tileY: 2, kind: "other" },
        { tileX: 3, tileY: 2, kind: "other" },
        { tileX: 4, tileY: 2, kind: "other" },
        { tileX: 5, tileY: 2, kind: "other" },
        { tileX: 6, tileY: 2, kind: "other" },
      ],
      omittedExceptionTileCount: 0,
    },
  });
  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "passed");
});

test("pickup-forage runner rejects ground with an unknown kind", async () => {
  const { client, receipts } = fakeSession({
    location: "Farm",
    tile: { x: 8, y: 8 },
    forageTargets: [{ x: 9, y: 8, qualifiedItemId: "(O)18", targetId: "forage_b1c2", stack: 1 }],
    ground: { ...UNIFORM_GRASS, dominantKind: "sand" },
  });
  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /scene_ground_kind_unknown/);
});

test("pickup-forage runner rejects an exception that repeats the dominant kind", async () => {
  const { client, receipts } = fakeSession({
    location: "Farm",
    tile: { x: 8, y: 8 },
    forageTargets: [{ x: 9, y: 8, qualifiedItemId: "(O)18", targetId: "forage_b1c2", stack: 1 }],
    ground: {
      dominantKind: "grass",
      dominantTileCount: 12,
      scannedTileCount: 13,
      exceptions: [{ tileX: 8, tileY: 7, kind: "grass" }],
      omittedExceptionTileCount: 0,
    },
  });
  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /scene_ground_exception_repeats_dominant/);
});

test("pickup-forage runner accepts a mixed ground summary with exceptions", async () => {
  const { client, receipts } = fakeSession({
    location: "Farm",
    tile: { x: 8, y: 8 },
    forageTargets: [{ x: 9, y: 8, qualifiedItemId: "(O)18", targetId: "forage_b1c2", stack: 1 }],
    ground: {
      dominantKind: "dirt",
      dominantTileCount: 10,
      scannedTileCount: 13,
      exceptions: [
        { tileX: 8, tileY: 7, kind: "stone" },
        { tileX: 9, tileY: 9, kind: "grass" },
      ],
      omittedExceptionTileCount: 1,
    },
  });
  const result = await runPickupForageSmoke(client, receipts, fixtureConfig(), OPTIONS);
  assert.equal(result.state, "passed");
});

test("pickup-forage runner rejects a non-isolated topology", async () => {
  const client = createFake();
  await assert.rejects(
    runPickupForageSmoke(client, [], fixtureConfig({ Portfolio: { Enable: true } })),
    (error) => error?.message === "native_local_pickup_forage_action_policy_invalid",
  );
});

test("pickup-forage runner rejects a disabled fixture", async () => {
  const client = createFake();
  await assert.rejects(
    runPickupForageSmoke(client, [], {}),
    (error) => error?.message === "native_local_pickup_forage_fixture_config_invalid",
  );
});
