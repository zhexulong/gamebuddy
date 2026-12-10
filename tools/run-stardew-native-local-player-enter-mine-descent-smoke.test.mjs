import assert from "node:assert/strict";
import test from "node:test";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";
import {
  assertEnterMineDescentPostconditions,
  runEnterMineDescentSmoke,
} from "./run-stardew-native-local-player-enter-mine-descent-smoke.mjs";

const SCENARIO = "native_mine_enter_ladder_v1";
const CAPABILITIES = ["cancel_active_execution", "enter_mine", "inspect_self", "move_to_tile"];
const REFUSAL_REASON = "mine_floor_requires_unpublished_capability:combat";
const EXIT_ID = "mine_entrance_00000000000000e1";
const DESCENT_ID = "mine_entrance_00000000000000d5";
const LADDER_TILE = { x: 10, y: 5 };

const config = {
  SaveId: "save",
  WorldId: "world",
  PlayerId: "player",
  CompanionId: "companion",
  PipeName: "pipe",
  BridgeToken: "token",
  DeniedActions: [],
  DeniedActionFamilies: [],
  ExperimentalActions: [],
  NativeLocalPlayerFixture: { Enable: true, Bootstrap: { Enable: false }, FixtureScenario: SCENARIO },
};

/**
 * The refusal the floor guard mints for a descent from floor 1: `MineFloorCapability.DescribeRefusal(2)` followed by
 * the attempt and the live floor's own hostile count
 * (farmhandexecutioncontroller.transportactions.cs:RefuseDescentIntoMonsters and farmhandexecutioncontroller.transportactions.cs:DescribeHostilesOnCurrentFloor).
 */
const REFUSAL_EVIDENCE =
  "mine_floor_requires_unpublished_capability:combat;capability=combat;floor=2;" +
  "monster_free_levels=1,10,20,30,40,50,60,70,80,90,100,110,120;attempt=ladder_request;current_floor=1;hostiles=0";

/** The family a generated mine floor publishes: the way out (tile 115) and the way down (tile 173). */
const LADDER_ROWS = [
  { targetId: EXIT_ID, x: 2, y: 3, kind: "exit" },
  { targetId: DESCENT_ID, x: LADDER_TILE.x, y: LADDER_TILE.y, kind: "descent" },
];

function snapshot(revision, { location = "UndergroundMine1", tile = { x: 10, y: 4 }, targets = LADDER_ROWS } = {}) {
  return {
    revision,
    location,
    tile,
    actionable: true,
    activeExecution: null,
    capabilities: [...CAPABILITIES],
    mineEntranceTargets: targets,
  };
}

/**
 * The client shape the Mod really answers with: the floor guard asks at the REQUEST, so the refusal IS the immediate
 * terminal. A fake that answered `accepted` and then refused later would let the runner prove a contract the Mod does
 * not have.
 */
function makeClient({
  actorTile = { x: 10, y: 4 },
  targets = LADDER_ROWS,
  terminalState = "rejected",
  terminalReason = REFUSAL_REASON,
  evidence = REFUSAL_EVIDENCE,
  afterLocation = null,
} = {}) {
  let current = snapshot(1, { tile: actorTile, targets });
  const receipts = [];
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot: current },
    observe: async () => current,
    execute: async (request) => {
      if (request.action === "move_to_tile") {
        const receipt = {
          requestId: request.requestId,
          executionId: "exec_enter_mine_descent_move",
          state: "succeeded",
          reasonCode: "target_reached",
          revision: 2,
        };
        receipts.push(receipt);
        current = snapshot(2, { tile: { x: request.args.x, y: request.args.y }, targets });
        return receipt;
      }
      assert.equal(request.action, "enter_mine");
      assert.equal(request.args.expectedTargetId, DESCENT_ID);
      const terminal = {
        requestId: request.requestId,
        executionId: "exec_enter_mine_descent",
        state: terminalState,
        reasonCode: terminalReason,
        revision: 3,
        evidence: evidence === null ? null : { detail: evidence },
      };
      receipts.push(terminal);
      current = snapshot(3, { location: afterLocation ?? "UndergroundMine1", targets });
      return terminal;
    },
  };
  return { client, receipts };
}

test("passes when the armed world's descent is refused by the floor guard", async () => {
  const { client, receipts } = makeClient();
  const result = await runEnterMineDescentSmoke(client, receipts, config, { refusalTimeoutMs: 500 });

  assert.equal(result.state, "passed");
  assert.equal(result.reasonCode, REFUSAL_REASON);
  assert.equal(result.originLevel, 1);
  assert.equal(result.targetFloor, 2);
  assert.equal(result.capability, "combat");
  assert.equal(result.attempt, "ladder_request");
  assert.equal(result.reportedCurrentFloor, 1);
  assert.equal(result.afterLevel, 1);
  assert.equal(result.retreatLadderPresent, true);
  assert.equal(result.descent.targetId, DESCENT_ID);
  assert.equal(result.trace.filter((entry) => entry.action === "enter_mine").length, 1);
});

test("walks into the ladder's radius first, then asks, and still asserts the refusal", async () => {
  const { client, receipts } = makeClient({ actorTile: { x: 1, y: 1 } });
  const result = await runEnterMineDescentSmoke(client, receipts, config, {
    refusalTimeoutMs: 500,
    moveTimeoutMs: 500,
  });

  assert.equal(result.state, "passed");
  const move = result.trace.find((entry) => entry.phase === "reach_descent_ladder");
  assert.equal(move.action, "move_to_tile");
  // The standing tile is the ladder's nearest walkable neighbour, never the ladder itself: the native interaction
  // radius is Chebyshev 1 and the Mod re-checks it at the swing.
  assert.equal(Math.max(Math.abs(move.args.x - LADDER_TILE.x), Math.abs(move.args.y - LADDER_TILE.y)), 1);
  assert.equal(result.standing, `${move.args.x},${move.args.y}`);
});

test("blocks with instructions to assert the floor change when the descent now proceeds", async () => {
  // RED ON REAL HISTORY: `fixtures/stardew/RUNBOOK.md:2292-2296` records the retired descent gate's own pass, taken
  // before the floor guard existed - `succeeded/mine_entered` with the descent's level evidence. Replayed here, the
  // contract must refuse to call that a pass and must say what to assert instead.
  const { client, receipts } = makeClient({
    terminalState: "succeeded",
    terminalReason: "mine_entered",
    evidence: "expected=UndergroundMine2:6,6;actual=UndergroundMine2:4,5;level=2;from_level=1",
    afterLocation: "UndergroundMine2",
  });
  const result = await runEnterMineDescentSmoke(client, receipts, config, { refusalTimeoutMs: 500 });

  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /enter_mine_descent_refusal_gone/);
  assert.match(result.reasonCode, /assert the floor change instead of the refusal/);
  assert.match(result.reasonCode, /tools\/gate-falsifier-decisions\.md/);
});

test("blocks when a different refusal comes back", async () => {
  const { client, receipts } = makeClient({ terminalReason: "mine_ladder_out_of_range" });
  const result = await runEnterMineDescentSmoke(client, receipts, config, { refusalTimeoutMs: 500 });

  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /enter_mine_descent_refusal_changed:rejected\/mine_ladder_out_of_range/);
});

test("blocks when the world changed floor behind the refusal", async () => {
  const { client, receipts } = makeClient({ afterLocation: "UndergroundMine2" });
  const result = await runEnterMineDescentSmoke(client, receipts, config, { refusalTimeoutMs: 500 });

  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /enter_mine_descent_floor_changed_on_refusal/);
});

test("blocks when the floor publishes no descent ladder", async () => {
  const { client } = makeClient({ targets: [{ targetId: EXIT_ID, x: 2, y: 3, kind: "exit" }] });
  const result = await runEnterMineDescentSmoke(client, [], config, { refusalTimeoutMs: 500 });

  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /enter_mine_descent_target_missing/);
});

test("blocks when the floor publishes its ladder but no way out", async () => {
  const { client } = makeClient({
    targets: [{ targetId: DESCENT_ID, x: LADDER_TILE.x, y: LADDER_TILE.y, kind: "descent" }],
  });
  const result = await runEnterMineDescentSmoke(client, [], config, { refusalTimeoutMs: 500 });

  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /enter_mine_descent_no_way_out_before/);
});

test("refuses a config that is not this scenario or is not topology-isolated", async () => {
  const { client, receipts } = makeClient();

  const wrongScenario = await runEnterMineDescentSmoke(client, receipts, {
    ...config,
    NativeLocalPlayerFixture: { ...config.NativeLocalPlayerFixture, FixtureScenario: "native_enter_mine_v1" },
  });
  assert.equal(wrongScenario.state, "blocked");
  assert.match(wrongScenario.reasonCode, /native_local_enter_mine_fixture_scenario_mismatch/);

  const notIsolated = await runEnterMineDescentSmoke(client, receipts, { ...config, Portfolio: { Enable: true } });
  assert.equal(notIsolated.state, "blocked");
  assert.match(notIsolated.reasonCode, /native_local_enter_mine_action_policy_invalid/);
});

test("the pass contract rejects each clause it claims", () => {
  const detail = {
    terminalState: "rejected",
    reasonCode: REFUSAL_REASON,
    capability: "combat",
    originLevel: 1,
    targetFloor: 2,
    attempt: "ladder_request",
    reportedCurrentFloor: 1,
    monsterFreeLevels: "1,10,20,30",
    descent: { targetId: DESCENT_ID, x: LADDER_TILE.x, y: LADDER_TILE.y },
    standing: "10,4",
    beforeLocation: "UndergroundMine1",
    afterLocation: "UndergroundMine1",
    afterLevel: 1,
    retreatLadderPresent: true,
    trace: [{ action: "enter_mine" }],
  };
  assert.doesNotThrow(() => assertEnterMineDescentPostconditions({ ...detail }));

  assert.throws(
    () => assertEnterMineDescentPostconditions({ ...detail, terminalState: "succeeded", reasonCode: "mine_entered" }),
    /enter_mine_descent_refusal_gone/,
  );
  assert.throws(
    () => assertEnterMineDescentPostconditions({ ...detail, capability: "mount_transport" }),
    /enter_mine_descent_capability_not_named/,
  );
  assert.throws(
    () => assertEnterMineDescentPostconditions({ ...detail, targetFloor: 3 }),
    /enter_mine_descent_target_floor_not_native/,
  );
  assert.throws(
    () => assertEnterMineDescentPostconditions({ ...detail, attempt: "ladder" }),
    /enter_mine_descent_guard_not_at_request/,
  );
  assert.throws(
    () => assertEnterMineDescentPostconditions({ ...detail, reportedCurrentFloor: 2 }),
    /enter_mine_descent_current_floor_wrong/,
  );
  // The floor a descent from 9 would enter: answerable by the surface's own set, so a refusal there is a finding of
  // its own - and every legal descent target IS such a floor, which is why today's armed world cannot proceed.
  assert.throws(
    () =>
      assertEnterMineDescentPostconditions({
        ...detail,
        originLevel: 9,
        targetFloor: 10,
        reportedCurrentFloor: 9,
        afterLevel: 9,
        beforeLocation: "UndergroundMine9",
        afterLocation: "UndergroundMine9",
      }),
    /enter_mine_descent_refused_answerable_floor/,
  );
  assert.throws(
    () => assertEnterMineDescentPostconditions({ ...detail, monsterFreeLevels: "1,twenty" }),
    /enter_mine_descent_monster_free_levels_unreadable/,
  );
  assert.throws(
    () =>
      assertEnterMineDescentPostconditions({
        ...detail,
        afterLocation: "UndergroundMine2",
        afterLevel: 2,
      }),
    /enter_mine_descent_floor_changed_on_refusal/,
  );
  assert.throws(
    () => assertEnterMineDescentPostconditions({ ...detail, afterLocation: "Mine" }),
    /enter_mine_descent_floor_changed_on_refusal|enter_mine_descent_location_changed_on_refusal/,
  );
  assert.throws(
    () => assertEnterMineDescentPostconditions({ ...detail, retreatLadderPresent: false }),
    /enter_mine_descent_no_way_out/,
  );
  assert.throws(() => assertEnterMineDescentPostconditions({ ...detail, trace: [] }), /enter_mine_descent_trace/);
});
