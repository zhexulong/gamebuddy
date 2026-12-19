import assert from "node:assert/strict";
import test from "node:test";
import {
  readActionSurface,
  readProtocolControls,
  SMOKE_CONTRACT_SCHEMA,
  validateSmokeContract,
} from "./lib/stardew-action-smoke-contract.mjs";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { buildProgramScript, buildRequestArgs, runActionSlice } from "./run-native-action-slice.mjs";

const surface = readActionSurface();
const protocolControls = readProtocolControls();

function toggleLightContract({ program = false, stale = undefined } = {}) {
  return validateSmokeContract(
    {
      schema: SMOKE_CONTRACT_SCHEMA,
      action: "toggle_tool_light",
      program,
      discovery: { cardinality: "at_least_one", select: "first", requiredFields: ["slot"] },
      args: { slot: "$target.slot", x: "$snapshot.tile.x", y: "$snapshot.tile.y" },
      ...(stale === undefined ? {} : { stale }),
    },
    { surface, protocolControls },
  );
}

function makeLightWorld() {
  const requests = [];
  let revision = 1;
  const snapshot = {
    revision,
    location: "Farm",
    tile: { x: 12, y: 34 },
    actionable: true,
    activeExecution: null,
    capabilities: ["cancel_active_execution", "inspect_self", "toggle_tool_light"],
    lanternSlots: [{ slot: 4, isOn: false, fuelLeft: 20 }],
  };
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot, latestReceipt: null },
    observe: async () => client.state.snapshot,
    execute: async (request) => {
      requests.push(request);
      revision += 1;
      const stale = request.requestId.includes("_stale_");
      const accepted = {
        requestId: request.requestId,
        executionId: `toggle_light_${requests.length}`,
        state: stale ? "rejected" : "succeeded",
        reasonCode: stale ? "tool_light_unavailable" : "tool_light_toggled",
        revision,
        evidence: { detail: `slot=${request.args.slot};was_on=false;is_on=${stale ? "false" : "true"}` },
      };
      if (!stale)
        client.state.snapshot = {
          ...client.state.snapshot,
          revision,
          lanternSlots: [{ slot: 4, isOn: true, fuelLeft: 20 }],
        };
      return accepted;
    },
  };
  return { client, requests };
}

test("a direct slice binds x and y from the snapshot tile it observed", async () => {
  const world = makeLightWorld();
  const result = await runActionSlice({
    client: world.client,
    receipts: [],
    contract: toggleLightContract(),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.deepEqual(world.requests[0].args, { slot: 4, x: 12, y: 34 });
  assert.deepEqual(result.args, { slot: 4, x: 12, y: 34 });
});

test("a slice's stale re-send resolves the same snapshot path, not a literal", async () => {
  const world = makeLightWorld();
  const contract = toggleLightContract({
    stale: {
      refusedWith: ["tool_light_unavailable"],
      args: { slot: "$target.slot", x: "$snapshot.tile.x", y: "$snapshot.tile.y" },
    },
  });
  const result = await runActionSlice({
    client: world.client,
    receipts: [],
    contract,
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(world.requests.length, 2, "the stale re-send was dispatched once");
  assert.deepEqual(world.requests[1].args, { slot: 4, x: 12, y: 34 });
  assert.equal(result.checks.staleRefused, true);
});

test("a program contract compiles the snapshot-bound integer arguments", () => {
  const built = buildProgramScript(toggleLightContract({ program: true }), {
    tile: { x: 7, y: 8 },
    lanternSlots: [{ slot: 2, isOn: false, fuelLeft: 10 }],
  });
  assert.deepEqual(built.args, { slot: 2, x: 7, y: 8 });
  assert.equal(built.script, 'builder.toggle_tool_light({"slot":2,"x":7,"y":8});');
});

test("snapshot bindings refuse an unlisted path, a missing tile and a non-integer value by name", () => {
  const contract = { args: { x: "$snapshot.tile.x" } };
  assert.throws(
    () => buildRequestArgs({ args: { x: "$snapshot.tile.z" } }, null, {}, { tile: { x: 1, y: 2 } }),
    /slice_snapshot_path_invalid:tile\.z/u,
  );
  assert.throws(() => buildRequestArgs(contract, null, {}, {}), /slice_snapshot_value_missing:tile\.x/u);
  assert.throws(
    () => buildRequestArgs(contract, null, {}, { tile: { y: 2 } }),
    /slice_snapshot_value_missing:tile\.x/u,
  );
  assert.throws(
    () => buildRequestArgs(contract, null, {}, { tile: { x: "1", y: 2 } }),
    /slice_snapshot_value_invalid:tile\.x:string/u,
  );
  // The control: the allowed path resolves and nothing else is read from the snapshot.
  assert.deepEqual(buildRequestArgs(contract, null, {}, { tile: { x: 5, y: 6 } }), { x: 5 });
});
