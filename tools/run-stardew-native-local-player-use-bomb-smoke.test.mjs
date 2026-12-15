import assert from "node:assert/strict";
import test from "node:test";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { EVIDENCE_KEYS, runUseBombSmoke } from "./run-stardew-native-local-player-use-bomb-smoke.mjs";

const ACTION = "use_bomb";
const CHERRY_BOMB = "(O)286";
const PARSNIP = "(O)24";
const HERE = { x: 20, y: 21 };

/** `BombBlastPolicy.Settle`'s own key list, in its own order (`integrations/stardew/src/Core/BombBlastPolicy.cs:Settle`). */
const SETTLE_KEYS = [
  "location",
  "tile",
  "qualified_item_id",
  "fuse_ms",
  "blast_radius_tiles",
  "destroyed_objects",
  "stamina_before",
  "stamina_after",
  "health_before",
  "health_after",
  "escape_blocked",
  "stop_requested_during_fuse",
  "other_farmer_entered_during_fuse",
  "settled_by",
];

const CARRIED = [
  { slot: 2, qualifiedItemId: CHERRY_BOMB, displayName: "Cherry Bomb", stack: 5 },
  { slot: 3, qualifiedItemId: PARSNIP, displayName: "Parsnip", stack: 1 },
];

function snapshotWith({ revision, inventoryItemFacts = CARRIED, otherFarmers = [], farmBuildingTargets = [] }) {
  return {
    revision,
    location: "Farm",
    tile: HERE,
    stamina: 270,
    actionable: true,
    activeExecution: null,
    inventorySlots: 12,
    capabilities: ["cancel_active_execution", "inspect_self", ACTION],
    inventoryItemFacts,
    otherFarmers,
    farmBuildingTargets,
    worldObjectTargets: [],
    machineTargets: [],
  };
}

/**
 * The runner is the thing under test, so the client answers the calls the harness makes and applies the rule the seam
 * applies: a request naming one of the engine's three explosives lights a fuse whose settlement arrives on a later
 * tick, and a request naming anything else is refused `bomb_not_held` before any placement.
 *
 * `settle` rewrites the settlement receipt on its way into the buffer, which is how each case below states the one
 * fact it is about (a fuse that went out, a key the producer would have written and this settlement did not).
 */
function makeClient({ otherFarmers = [], farmBuildingTargets = [], settle = (receipt) => receipt } = {}) {
  const receipts = [];
  const requests = [];
  const client = {
    state: {
      catalogRegistrations: publishedActionRegistrations(),
      snapshot: snapshotWith({ revision: 1, otherFarmers, farmBuildingTargets }),
    },
    observe: async () => client.state.snapshot,
    execute: async (request) => {
      requests.push(request);
      const state = client.state.snapshot;
      const { x, y, slot, expectedQualifiedItemId } = request.args;
      const nextRevision = state.revision + 1;
      if (expectedQualifiedItemId !== CHERRY_BOMB) {
        return {
          requestId: request.requestId,
          executionId: "use-bomb-refused",
          state: "rejected",
          reasonCode: "bomb_not_held",
          revision: nextRevision,
          evidence: { detail: `slot=${slot};expected_item=${expectedQualifiedItemId};bomb_items=(O)286|(O)287|(O)288` },
        };
      }
      const executionId = "use-bomb-fuse";
      receipts.push(
        settle({
          requestId: request.requestId,
          executionId,
          state: "succeeded",
          reasonCode: "bomb_detonated",
          revision: nextRevision,
          evidence: {
            detail:
              `location=Farm;tile=${x},${y};qualified_item_id=${CHERRY_BOMB};fuse_ms=2413;blast_radius_tiles=3` +
              `;destroyed_objects=2;stamina_before=270;stamina_after=270;health_before=100;health_after=100` +
              `;escape_blocked=false;stop_requested_during_fuse=false;other_farmer_entered_during_fuse=false` +
              `;settled_by=engine_flag:bomb_sprite_fuse_completed`,
          },
        }),
      );
      client.state.snapshot = snapshotWith({ revision: nextRevision, otherFarmers, farmBuildingTargets });
      return {
        requestId: request.requestId,
        executionId,
        state: "accepted",
        reasonCode: "accepted",
        revision: state.revision,
        evidence: { detail: `tile=${x},${y};blast_radius_tiles=3;fuse=lit` },
      };
    },
  };
  return { client, receipts, requests };
}

const run = (options = {}) => {
  const session = makeClient(options);
  return {
    ...session,
    result: () => runUseBombSmoke(session.client, session.receipts, {}, { terminalTimeoutMs: 1_000 }),
  };
};

/** The settlement with one field dropped, the way a producer that stopped writing it would arrive. */
function withoutKey(key) {
  return (receipt) => {
    const pairs = receipt.evidence.detail.split(";").filter((pair) => !pair.startsWith(`${key}=`));
    return { ...receipt, evidence: { detail: pairs.join(";") } };
  };
}

/** The same blast caught in a snapshot: one occupant per candidate tile's square. */
const RING = [
  { x: HERE.x + 2, y: HERE.y + 2 },
  { x: HERE.x - 2, y: HERE.y + 2 },
  { x: HERE.x + 2, y: HERE.y - 2 },
  { x: HERE.x - 2, y: HERE.y - 2 },
];

test("use_bomb: the receipt settles bomb_detonated with the evidence a completed fuse carries", async () => {
  const result = await run().result();
  assert.equal(result.state, "passed");
  assert.equal(result.reasonCode, "bomb_detonated");
  assert.equal(result.item, CHERRY_BOMB);
  assert.ok(result.fuseMs > 0, "a detonation is a fuse that burned, so the reading has to be positive");
  assert.deepEqual(result.tile, { x: HERE.x + 1, y: HERE.y });
});

test("use_bomb: the keys this runner demands are exactly the fourteen BombBlastPolicy.Settle writes", () => {
  assert.deepEqual([...EVIDENCE_KEYS], SETTLE_KEYS);
});

test("use_bomb: a fuse that never ran out fails the run rather than passing on the receipt's word", async () => {
  const result = await run({
    settle: (receipt) => ({ ...receipt, state: "rejected", reasonCode: "bomb_fuse_interrupted" }),
  }).result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /use_bomb_smoke_not_detonated/);
});

test("use_bomb: succeeded on a postcondition that is not bomb_detonated fails the run", async () => {
  const result = await run({
    settle: (receipt) => ({ ...receipt, reasonCode: "bomb_fuse_interrupted" }),
  }).result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /use_bomb_smoke_wrong_postcondition/);
});

test("use_bomb: every evidence key the producer writes is required, and a missing one fails by name", async () => {
  for (const key of SETTLE_KEYS) {
    const result = await run({ settle: withoutKey(key) }).result();
    assert.equal(result.state, "blocked", `a settlement without ${key} must not pass`);
    assert.match(result.reasonCode, new RegExp(`use_bomb_smoke_evidence_missing:${key}`), `missing key ${key}`);
  }
});

test("use_bomb: a fuse that damaged the bomber fails the run", async () => {
  const result = await run({
    settle: (receipt) => ({
      ...receipt,
      evidence: { detail: receipt.evidence.detail.replace("health_after=100", "health_after=92") },
    }),
  }).result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /use_bomb_smoke_escape_damaged:100->92/);
});

test("use_bomb: a fuse reading of zero is a fuse that never burned", async () => {
  const result = await run({
    settle: (receipt) => ({
      ...receipt,
      evidence: { detail: receipt.evidence.detail.replace("fuse_ms=2413", "fuse_ms=0") },
    }),
  }).result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /use_bomb_smoke_fuse_never_burned/);
});

test("use_bomb: a settlement naming another item than the one lit fails the run", async () => {
  const result = await run({
    settle: (receipt) => ({
      ...receipt,
      evidence: {
        detail: receipt.evidence.detail.replace(`qualified_item_id=${CHERRY_BOMB}`, "qualified_item_id=(O)287"),
      },
    }),
  }).result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /use_bomb_smoke_wrong_item/);
});

test("use_bomb: a slot holding something that is not a bomb is refused by name", async () => {
  const session = run();
  const result = await session.result();
  assert.equal(result.state, "passed");
  assert.equal(result.negative.nonBombSlot, "bomb_not_held");
  const probe = session.requests.find((request) => request.args.expectedQualifiedItemId === PARSNIP);
  assert.ok(probe !== undefined, "the non-bomb probe never reached the Mod");
  assert.equal(probe.args.slot, 3);
});

test("use_bomb: a non-bomb request that detonated anyway fails the run", async () => {
  // The refusal is the Mod's admission; a settlement claiming an explosion for the same request is a fabricated one.
  const session = makeClient();
  const inner = session.client.execute;
  session.client.execute = async (request) => {
    const receipt = await inner(request);
    if (receipt.reasonCode !== "bomb_not_held") return receipt;
    const forged = { ...receipt, state: "succeeded", reasonCode: "bomb_detonated" };
    session.receipts.push(forged);
    return forged;
  };
  const result = await runUseBombSmoke(session.client, session.receipts, {}, { terminalTimeoutMs: 1_000 });
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /use_bomb_smoke_non_bomb_slot_not_refused/);
});

test("use_bomb: a neighbourhood whose blast would catch another farmer is refused", async () => {
  const result = await run({
    otherFarmers: RING.map((tile) => ({
      location: "Farm",
      x: tile.x,
      y: tile.y,
      name: "Robin",
      facing: "down",
      heldQualifiedItemId: "none",
      heldDisplayName: "none",
      doing: "idle",
      emote: "none",
    })),
  }).result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /use_bomb_smoke_no_clear_tile/);
});

test("use_bomb: a neighbourhood whose blast would catch a building is refused", async () => {
  const result = await run({
    farmBuildingTargets: RING.map((tile, index) => ({
      targetId: `farm_building_silo_${index}`,
      kind: "built",
      location: "Farm",
      x: tile.x,
      y: tile.y,
      buildingType: "Silo",
      displayName: "Silo",
      buildCost: 100,
      buildDays: 0,
      buildingId: `building-${index}`,
      daysOfConstructionLeft: 0,
    })),
  }).result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /use_bomb_smoke_no_clear_tile/);
});

test("use_bomb: a pack holding no explosive blocks the run", async () => {
  const session = makeClient();
  session.client.state.snapshot = snapshotWith({
    revision: 1,
    inventoryItemFacts: [{ slot: 0, qualifiedItemId: PARSNIP, displayName: "Parsnip", stack: 3 }],
  });
  const result = await runUseBombSmoke(session.client, session.receipts, {}, { terminalTimeoutMs: 1_000 });
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /use_bomb_smoke_no_bomb_carried/);
});
