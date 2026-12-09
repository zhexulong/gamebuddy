import assert from "node:assert/strict";
import test from "node:test";
import { runTillSoilSmoke } from "./run-stardew-native-local-player-till-soil-smoke.mjs";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";

const CAPABILITIES = [
  "cancel_active_execution",
  "equip_tool",
  "inspect_self",
  "move_to_tile",
  "enter_exit",
  "till_soil",
];

function fixtureConfig(overrides = {}) {
  return {
    NativeLocalPlayerFixture: {
      Enable: true,
      FixtureScenario: "native_till_soil_v1",
      LogicalSaveName: "GameBuddyFixture",
      ObservedSaveSlot: "GameBuddyFixture_445094166",
    },
    Portfolio: { Enable: false },
    HostAutomation: { Enable: false },
    HostFarmhandProvisioning: { Enable: false },
    FarmhandProvisioner: { Enable: false },
    DeniedActions: [],
    DeniedActionFamilies: [],
    ExperimentalActions: [],
    ...overrides,
  };
}

function createFake({ startTile = { x: 2, y: 2 }, stepToOnTill = null } = {}) {
  const listeners = new Set();
  let revision = 7;
  let tilled = false;
  let tile = startTile;
  const snapshotOf = () => ({
    revision,
    location: "Farm",
    tile,
    actionable: true,
    activeExecution: null,
    capabilities: CAPABILITIES,
    toolSlots: [{ label: "Hoe", slot: 0 }],
    currentTool: "Hoe",
    soilTiles: tilled ? [] : [{ x: 2, y: 1, hoed: false }],
  });
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot: snapshotOf() },
    observe: async () => {
      const snapshot = snapshotOf();
      client.state.snapshot = snapshot;
      return snapshot;
    },
    execute: async ({ requestId, action, args }) => {
      const executionId = `execution-${action}`;
      if (action === "equip_tool") {
        revision += 1;
        return { requestId, executionId, state: "succeeded", reasonCode: "tool_equipped", revision };
      }
      if (action === "till_soil") {
        assert.deepEqual(args, { x: 2, y: 1, charge: 0 });
        revision += 1;
        const receipt = { requestId, executionId, state: "accepted", reasonCode: "accepted", revision };
        publish(receipt);
        tilled = true;
        if (stepToOnTill) tile = stepToOnTill;
        publish({
          ...receipt,
          state: "succeeded",
          reasonCode: "soil_tilled",
          revision,
          evidence: {
            detail: `location=Farm;target=${args.x},${args.y};before=none;after=HoeDirt;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2`,
          },
        });
        return receipt;
      }
      throw new Error(`unexpected_action:${action}`);
    },
    onFact: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const publish = (payload) => {
    for (const listener of listeners) listener({ type: "execution_receipt", payload });
  };
  return client;
}

test("till-soil runner passes with a reachable bare soil tile", async () => {
  const client = createFake();
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });
  const result = await runTillSoilSmoke(client, receipts, fixtureConfig());
  assert.equal(result.state, "passed");
  assert.equal(result.reasonCode, "soil_tilled");
  assert.deepEqual(result.target, { x: 2, y: 1 });
  assert.equal(result.evidence.before, "none");
  assert.equal(result.evidence.after, "HoeDirt");
  assert.equal(result.freshTargetGone, true);
  assert.equal(result.after.revision, result.receipt.revision);
});

test("till-soil runner accepts a self_walked cardinal step from a diagonal starting tile", async () => {
  const client = createFake({ startTile: { x: 1, y: 2 }, stepToOnTill: { x: 2, y: 2 } });
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });
  const result = await runTillSoilSmoke(client, receipts, fixtureConfig());
  assert.equal(result.state, "passed");
});

test("till-soil runner accepts full managed-swing Mod settlement evidence with steps and folded facts", async () => {
  const client = createFake();
  const baseExecute = client.execute.bind(client);
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });
  client.execute = async (req) => {
    const res = await baseExecute(req);
    if (req.action === "till_soil") {
      receipts[receipts.length - 1] = {
        ...receipts[receipts.length - 1],
        evidence: {
          detail:
            "location=Farm;target=2,1;tool_selected=hoe;slot=1;tool_before=hoe;slot_before=1;before=none;after=HoeDirt;charge_requested=0;charge_applied=0;window=0,0:7,6;tiles_changed=1;changed=2:1;stamina_before=270;stamina_after=268;stamina_delta=-2;expected_stamina_cost=2;steps=1;folded=tool_swing_started@location=Farm,target=2,1",
        },
      };
    }
    return res;
  };
  const result = await runTillSoilSmoke(client, receipts, fixtureConfig());
  assert.equal(result.state, "passed");
});

test("till-soil runner rejects a non-isolated action policy", async () => {
  const client = createFake();
  await assert.rejects(runTillSoilSmoke(client, [], fixtureConfig({ DeniedActions: ["till_soil"] })), (error) =>
    error?.message?.startsWith("native_fixture_policy_denies_required"),
  );
});
