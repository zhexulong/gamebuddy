import assert from "node:assert/strict";
import test from "node:test";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";
import {
  assertEnterMineDescentPostconditions,
  runEnterMineDescentSmoke,
} from "./run-stardew-native-local-player-enter-mine-descent-smoke.mjs";

const SCENARIO = "native_mine_enter_ladder_v1";
const CAPABILITIES = ["cancel_active_execution", "enter_mine", "inspect_self", "move_to_tile"];
const TERMINAL_REASON = "mine_entered";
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

const DESCENT_EVIDENCE = "expected=UndergroundMine2:6,6;actual=UndergroundMine2:4,5;level=2;from_level=1";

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

function makeClient({
  actorTile = { x: 10, y: 4 },
  targets = LADDER_ROWS,
  afterTargets = LADDER_ROWS,
  terminalState = "succeeded",
  terminalReason = TERMINAL_REASON,
  evidence = DESCENT_EVIDENCE,
  afterLocation = "UndergroundMine2",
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
      current = snapshot(3, { location: afterLocation, targets: afterTargets });
      return terminal;
    },
  };
  return { client, receipts };
}

test("passes when enter_mine descends from floor 1 to floor 2 and publishes an exit ladder", async () => {
  const { client, receipts } = makeClient();
  const result = await runEnterMineDescentSmoke(client, receipts, config, { terminalTimeoutMs: 500 });

  assert.equal(result.state, "passed");
  assert.equal(result.reasonCode, TERMINAL_REASON);
  assert.equal(result.originLevel, 1);
  assert.equal(result.targetFloor, 2);
  assert.equal(result.afterLevel, 2);
  assert.equal(result.retreatLadderPresent, true);
  assert.equal(result.descent.targetId, DESCENT_ID);
  assert.equal(result.trace.filter((entry) => entry.action === "enter_mine").length, 1);
});

test("walks into the ladder's radius first, then descends to floor 2", async () => {
  const { client, receipts } = makeClient({ actorTile: { x: 1, y: 1 } });
  const result = await runEnterMineDescentSmoke(client, receipts, config, {
    terminalTimeoutMs: 500,
    moveTimeoutMs: 500,
  });

  assert.equal(result.state, "passed");
  const move = result.trace.find((entry) => entry.phase === "reach_descent_ladder");
  assert.equal(move.action, "move_to_tile");
  assert.equal(Math.max(Math.abs(move.args.x - LADDER_TILE.x), Math.abs(move.args.y - LADDER_TILE.y)), 1);
  assert.equal(result.standing, `${move.args.x},${move.args.y}`);
});

test("blocks on pre-fix unpublished combat refusal so the regression cannot silently return", async () => {
  const { client, receipts } = makeClient({
    terminalState: "rejected",
    terminalReason: "mine_floor_requires_unpublished_capability:combat",
    evidence: "mine_floor_requires_unpublished_capability:combat;capability=combat;floor=2",
    afterLocation: "UndergroundMine1",
  });
  const result = await runEnterMineDescentSmoke(client, receipts, config, { terminalTimeoutMs: 500 });

  assert.equal(result.state, "blocked");
  assert.match(
    result.reasonCode,
    /enter_mine_descent_failed:rejected\/mine_floor_requires_unpublished_capability:combat/,
  );
});

test("blocks when the world did not advance to originLevel + 1", async () => {
  const { client, receipts } = makeClient({ afterLocation: "UndergroundMine1" });
  const result = await runEnterMineDescentSmoke(client, receipts, config, { terminalTimeoutMs: 500 });

  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /enter_mine_descent_floor_did_not_advance/);
});

test("blocks when the floor publishes no descent ladder", async () => {
  const { client } = makeClient({ targets: [{ targetId: EXIT_ID, x: 2, y: 3, kind: "exit" }] });
  const result = await runEnterMineDescentSmoke(client, [], config, { terminalTimeoutMs: 500 });

  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /enter_mine_descent_target_missing/);
});

test("blocks when the floor publishes its ladder but no way out", async () => {
  const { client } = makeClient({
    targets: [{ targetId: DESCENT_ID, x: LADDER_TILE.x, y: LADDER_TILE.y, kind: "descent" }],
  });
  const result = await runEnterMineDescentSmoke(client, [], config, { terminalTimeoutMs: 500 });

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
    terminalState: "succeeded",
    reasonCode: TERMINAL_REASON,
    originLevel: 1,
    targetFloor: 2,
    descent: { targetId: DESCENT_ID, x: LADDER_TILE.x, y: LADDER_TILE.y },
    standing: "10,4",
    beforeLocation: "UndergroundMine1",
    afterLocation: "UndergroundMine2",
    afterLevel: 2,
    retreatLadderPresent: true,
    trace: [{ action: "enter_mine" }],
  };
  assert.doesNotThrow(() => assertEnterMineDescentPostconditions({ ...detail }));

  assert.throws(
    () =>
      assertEnterMineDescentPostconditions({
        ...detail,
        terminalState: "rejected",
        reasonCode: "mine_floor_requires_unpublished_capability:combat",
      }),
    /enter_mine_descent_failed/,
  );
  assert.throws(
    () => assertEnterMineDescentPostconditions({ ...detail, targetFloor: 3 }),
    /enter_mine_descent_target_floor_not_native/,
  );
  assert.throws(
    () =>
      assertEnterMineDescentPostconditions({
        ...detail,
        afterLocation: "UndergroundMine1",
        afterLevel: 1,
      }),
    /enter_mine_descent_floor_did_not_advance/,
  );
  assert.throws(
    () => assertEnterMineDescentPostconditions({ ...detail, retreatLadderPresent: false }),
    /enter_mine_descent_no_way_out/,
  );
  assert.throws(() => assertEnterMineDescentPostconditions({ ...detail, trace: [] }), /enter_mine_descent_trace/);
});
