import assert from "node:assert/strict";
import test from "node:test";
import { runWaterCropSmoke } from "./run-stardew-native-local-player-water-crop-smoke.mjs";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";

const CROP_TARGET = {
  targetId: "crop_0000000000000001",
  x: 2,
  y: 1,
  cropId: "(O)472",
};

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
  NativeLocalPlayerFixture: {
    Enable: true,
    Bootstrap: { Enable: false },
    FixtureScenario: "native_water_crop_v1",
    LogicalSaveName: "GameBuddyFixtureWater",
    ObservedSaveSlot: "GameBuddyFixtureWater_1",
  },
};

const CAPABILITIES = [
  "cancel_active_execution",
  "equip_tool",
  "inspect_self",
  "move_to_tile",
  "enter_exit",
  "water_crop",
];

function baseSnapshot(revision, tile, extra) {
  return {
    revision,
    location: "Farm",
    tile,
    actionable: true,
    activeExecution: null,
    capabilities: [...CAPABILITIES],
    warps: [],
    toolSlots: [{ slot: 1, label: "Watering Can" }],
    currentTool: "Axe",
    cropTargets: [],
    ...extra,
  };
}

test("water-crop runner uses shared dispatch and stable fresh postcondition", async () => {
  let snapshot = baseSnapshot(5, { x: 1, y: 1 }, { cropTargets: [{ ...CROP_TARGET }] });
  let tool = "Axe";
  const calls = [];
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot },
    observe: async () => snapshot,
    execute: async (request) => {
      calls.push(request.action);
      if (request.action === "equip_tool") {
        tool = "Watering Can";
        snapshot = baseSnapshot(6, { x: 1, y: 1 }, { cropTargets: [{ ...CROP_TARGET }], currentTool: tool });
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "equip-execution",
          state: "succeeded",
          reasonCode: "tool_equipped",
          revision: 6,
          evidence: { detail: "tool=watering_can;before=Axe;expected=Watering Can;after=Watering Can" },
        };
      }
      if (request.action === "water_crop") {
        assert.deepEqual(request.args, { x: 2, y: 1, expectedTargetId: CROP_TARGET.targetId, charge: 0 });
        assert.equal(request.expectedRevision, 6);
        snapshot = baseSnapshot(7, { x: 1, y: 1 }, { cropTargets: [], currentTool: tool });
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "water-execution",
          state: "succeeded",
          reasonCode: "crop_watered",
          revision: 7,
          evidence: {
            detail:
              "after_watered=true;before_watered=false;location=Farm;target=crop_0000000000000001;tile=2,1;water_after=39;water_before=40;water_consumed=true;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_selected=Watering Can;slot=2;tool_before=Watering Can;slot_before=2;tool_restored=false",
          },
        };
      }
      throw new Error(`unexpected_action:${request.action}`);
    },
  };

  const result = await runWaterCropSmoke(client, [], config);
  assert.equal(result.state, "passed");
  assert.equal(result.reasonCode, "crop_watered");
  assert.equal(result.receipt.reasonCode, "crop_watered");
  assert.equal(result.preciseWaterDelta, true);
  assert.equal(result.sourceTargetGone, true);
  assert.deepEqual(calls, ["equip_tool", "water_crop"]);
});

test("water-crop runner fails closed on a stale post-terminal revision", async () => {
  let snapshot = baseSnapshot(5, { x: 1, y: 1 }, { cropTargets: [{ ...CROP_TARGET }] });
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot },
    observe: async () => snapshot,
    execute: async (request) => {
      if (request.action === "equip_tool") {
        snapshot = baseSnapshot(6, { x: 1, y: 1 }, { cropTargets: [{ ...CROP_TARGET }], currentTool: "Watering Can" });
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "equip-execution",
          state: "succeeded",
          reasonCode: "tool_equipped",
          revision: 6,
          evidence: { detail: "tool=watering_can;before=Axe;expected=Watering Can;after=Watering Can" },
        };
      }
      if (request.action === "water_crop") {
        // The observe immediately after this terminal advances past the
        // terminal revision, which must fail the stable reread closed.
        snapshot = baseSnapshot(8, { x: 1, y: 1 }, { cropTargets: [], currentTool: "Watering Can" });
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "water-execution",
          state: "succeeded",
          reasonCode: "crop_watered",
          revision: 7,
          evidence: {
            detail:
              "after_watered=true;before_watered=false;location=Farm;target=crop_0000000000000001;tile=2,1;water_after=39;water_before=40;water_consumed=true;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_selected=Watering Can;slot=2;tool_before=Watering Can;slot_before=2;tool_restored=false",
          },
        };
      }
      throw new Error(`unexpected_action:${request.action}`);
    },
  };

  const result = await runWaterCropSmoke(client, [], config);
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /native_post_terminal_revision_mismatch/);
});

test("water-crop runner passes when SpreadDirt/SpreadSeeds leaves multiple crops in Farm discovery", async () => {
  const otherCrop = { targetId: "crop_0000000000000002", x: 10, y: 10, cropId: "(O)472" };
  let snapshot = baseSnapshot(5, { x: 1, y: 1 }, { cropTargets: [{ ...CROP_TARGET }, otherCrop] });
  let tool = "Axe";
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot },
    observe: async () => snapshot,
    execute: async (request) => {
      if (request.action === "equip_tool") {
        tool = "Watering Can";
        snapshot = baseSnapshot(6, { x: 1, y: 1 }, { cropTargets: [{ ...CROP_TARGET }, otherCrop], currentTool: tool });
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "equip-execution",
          state: "succeeded",
          reasonCode: "tool_equipped",
          revision: 6,
          evidence: { detail: "tool=watering_can;before=Axe;expected=Watering Can;after=Watering Can" },
        };
      }
      if (request.action === "water_crop") {
        assert.deepEqual(request.args, { x: 2, y: 1, expectedTargetId: CROP_TARGET.targetId, charge: 0 });
        snapshot = baseSnapshot(7, { x: 1, y: 1 }, { cropTargets: [otherCrop], currentTool: tool });
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "water-execution",
          state: "succeeded",
          reasonCode: "crop_watered",
          revision: 7,
          evidence: {
            detail:
              "after_watered=true;before_watered=false;location=Farm;target=crop_0000000000000001;tile=2,1;water_after=39;water_before=40;water_consumed=true;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_selected=Watering Can;slot=2;tool_before=Watering Can;slot_before=2;tool_restored=false",
          },
        };
      }
      throw new Error(`unexpected_action:${request.action}`);
    },
  };
  const result = await runWaterCropSmoke(client, [], config);
  assert.equal(result.state, "passed", result.reasonCode);
});

test("water-crop runner accepts real Mod settlement evidence omitting tool_restored when same tool already selected", async () => {
  let snapshot = baseSnapshot(5, { x: 1, y: 1 }, { cropTargets: [{ ...CROP_TARGET }], currentTool: "Watering Can" });
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot },
    observe: async () => snapshot,
    execute: async (request) => {
      if (request.action === "equip_tool") {
        snapshot = baseSnapshot(6, { x: 1, y: 1 }, { cropTargets: [{ ...CROP_TARGET }], currentTool: "Watering Can" });
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "equip-execution",
          state: "succeeded",
          reasonCode: "already_equipped",
          revision: 6,
          evidence: { detail: "tool=watering_can;before=Watering Can;expected=Watering Can;after=Watering Can" },
        };
      }
      if (request.action === "water_crop") {
        snapshot = baseSnapshot(7, { x: 1, y: 1 }, { cropTargets: [], currentTool: "Watering Can" });
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "water-execution",
          state: "succeeded",
          reasonCode: "crop_watered",
          revision: 7,
          evidence: {
            detail:
              "location=Farm;target=crop_0000000000000001;tile=2,1;tool_selected=watering_can;slot=2;tool_before=watering_can;slot_before=2;before_watered=false;after_watered=true;water_before=40;water_after=39;water_consumed=true;water_expected_cost=1;charge_requested=0;charge_applied=0;window=0,0:7,6;tiles_changed=1;changed=2:1;stamina_before=270;stamina_after=268;stamina_delta=-2;expected_stamina_cost=2;chore=cropTargets;steps=1",
          },
        };
      }
      throw new Error(`unexpected_action:${request.action}`);
    },
  };
  const result = await runWaterCropSmoke(client, [], config);
  assert.equal(result.state, "passed", result.reasonCode);
});

test("water-crop runner accepts self_walked step onto a diagonally adjacent watering tile", async () => {
  let snapshot = baseSnapshot(5, { x: 2, y: 2 }, { cropTargets: [{ ...CROP_TARGET }], currentTool: "Watering Can" });
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot },
    observe: async () => snapshot,
    execute: async (request) => {
      if (request.action === "equip_tool") {
        snapshot = baseSnapshot(6, { x: 2, y: 2 }, { cropTargets: [{ ...CROP_TARGET }], currentTool: "Watering Can" });
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "equip-execution",
          state: "succeeded",
          reasonCode: "already_equipped",
          revision: 6,
          evidence: { detail: "tool=watering_can;before=Watering Can;expected=Watering Can;after=Watering Can" },
        };
      }
      if (request.action === "water_crop") {
        snapshot = baseSnapshot(7, { x: 1, y: 2 }, { cropTargets: [], currentTool: "Watering Can" });
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "water-execution",
          state: "succeeded",
          reasonCode: "crop_watered",
          revision: 7,
          evidence: {
            detail:
              "location=Farm;target=crop_0000000000000001;tile=2,1;tool_selected=watering_can;slot=2;tool_before=watering_can;slot_before=2;before_watered=false;after_watered=true;water_before=40;water_after=39;water_consumed=true;water_expected_cost=1;charge_requested=0;charge_applied=0;window=0,0:7,6;tiles_changed=1;changed=2:1;stamina_before=270;stamina_after=268;stamina_delta=-2;expected_stamina_cost=2;chore=cropTargets;steps=1",
          },
        };
      }
      throw new Error(`unexpected_action:${request.action}`);
    },
  };
  const result = await runWaterCropSmoke(client, [], config, { postconditionTimeoutMs: 120 });
  assert.equal(result.state, "passed", result.reasonCode);
});

test("water-crop runner accepts unified cropTargets row kept with watered:true after crop_watered", async () => {
  const otherCrop = { targetId: "crop_0000000000000002", x: 10, y: 10, cropId: "(O)472", watered: false };
  let snapshot = baseSnapshot(
    5,
    { x: 1, y: 1 },
    { cropTargets: [{ ...CROP_TARGET, watered: false }, otherCrop], currentTool: "Watering Can" },
  );
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot },
    observe: async () => snapshot,
    execute: async (request) => {
      if (request.action === "equip_tool") {
        snapshot = baseSnapshot(
          6,
          { x: 1, y: 1 },
          { cropTargets: [{ ...CROP_TARGET, watered: false }, otherCrop], currentTool: "Watering Can" },
        );
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "equip-execution",
          state: "succeeded",
          reasonCode: "already_equipped",
          revision: 6,
          evidence: { detail: "tool=watering_can;before=Watering Can;expected=Watering Can;after=Watering Can" },
        };
      }
      if (request.action === "water_crop") {
        // Unified DiscoverCropTargets keeps the watered row in cropTargets sorted after dry crops with watered: true.
        snapshot = baseSnapshot(
          7,
          { x: 1, y: 1 },
          { cropTargets: [otherCrop, { ...CROP_TARGET, watered: true }], currentTool: "Watering Can" },
        );
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "water-execution",
          state: "succeeded",
          reasonCode: "crop_watered",
          revision: 7,
          evidence: {
            detail:
              "location=Farm;target=crop_0000000000000001;tile=2,1;tool_selected=watering_can;slot=2;tool_before=watering_can;slot_before=2;before_watered=false;after_watered=true;water_before=40;water_after=39;water_consumed=true;stamina_before=270;stamina_after=268;stamina_delta=-2;expected_stamina_cost=2",
          },
        };
      }
      throw new Error(`unexpected_action:${request.action}`);
    },
  };
  const result = await runWaterCropSmoke(client, [], config, { postconditionTimeoutMs: 120 });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.sourceTargetGone, true);
});

test("water-crop runner blocks if watered crop row still reports watered:false after terminal", async () => {
  let snapshot = baseSnapshot(
    5,
    { x: 1, y: 1 },
    { cropTargets: [{ ...CROP_TARGET, watered: false }], currentTool: "Watering Can" },
  );
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot },
    observe: async () => snapshot,
    execute: async (request) => {
      if (request.action === "equip_tool") {
        snapshot = baseSnapshot(
          6,
          { x: 1, y: 1 },
          { cropTargets: [{ ...CROP_TARGET, watered: false }], currentTool: "Watering Can" },
        );
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "equip-execution",
          state: "succeeded",
          reasonCode: "already_equipped",
          revision: 6,
          evidence: { detail: "tool=watering_can;before=Watering Can;expected=Watering Can;after=Watering Can" },
        };
      }
      if (request.action === "water_crop") {
        snapshot = baseSnapshot(
          7,
          { x: 1, y: 1 },
          { cropTargets: [{ ...CROP_TARGET, watered: false }], currentTool: "Watering Can" },
        );
        client.state.snapshot = snapshot;
        return {
          requestId: request.requestId,
          executionId: "water-execution",
          state: "succeeded",
          reasonCode: "crop_watered",
          revision: 7,
          evidence: {
            detail:
              "location=Farm;target=crop_0000000000000001;tile=2,1;tool_selected=watering_can;slot=2;tool_before=watering_can;slot_before=2;before_watered=false;after_watered=true;water_before=40;water_after=39;water_consumed=true;stamina_before=270;stamina_after=268;stamina_delta=-2;expected_stamina_cost=2",
          },
        };
      }
      throw new Error(`unexpected_action:${request.action}`);
    },
  };
  const result = await runWaterCropSmoke(client, [], config, { postconditionTimeoutMs: 120 });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "native_stable_revision_timeout");
});
