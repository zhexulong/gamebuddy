import test from "node:test";
import assert from "node:assert/strict";
import { runWarmEquip, checkWarmPlan } from "./warm-equip.mjs";
const plan = {
  action: "equip_tool",
  fixtureTopology: "native-local",
  held: null,
  heldItem: null,
  actions: ["equip_tool"],
  scenario: "",
  saveName: "fixture",
};
function session(fault) {
  let revision = 1,
    slot = 0;
  const calls = [];
  const observe = async () => ({
    revision,
    location: "Farm",
    dayOfMonth: 1,
    timeOfDay: 600,
    stamina: fault === "dirty" && revision > 2 ? 10 : 100,
    tile: { x: 1, y: 2 },
    activeExecution: null,
    actionable: true,
    inventoryItemFacts: [],
    currentToolSlot: slot,
    currentTool: slot ? "Axe" : "Hoe",
    toolSlots: [
      { slot: 0, category: "hoe", label: "Hoe" },
      { slot: 1, category: "axe", label: "Axe" },
    ],
  });
  const equip = async (tool) => {
    calls.push(tool);
    slot = Number(tool === "axe");
    revision++;
    const id = fault === "repeat" ? "same" : String(revision);
    return {
      state: fault === "failed" ? "blocked" : "passed",
      reasonCode: "tool_equipped",
      terminal: { revision, state: "succeeded", executionId: id, requestId: id },
      postcondition: { currentTool: slot ? "Axe" : "Hoe" },
    };
  };
  return { calls, run: () => runWarmEquip({ observe, equip, plan }) };
}
test("warm worker admits only the isolated single-player equip fixture", () => {
  for (const bad of [
    { fixtureTopology: "paired" },
    { action: "other" },
    { held: "hoe" },
    { heldItem: "item" },
    { scenario: "overnight" },
    { actions: ["equip_tool", "other"] },
  ])
    assert.throws(() => checkWarmPlan({ ...plan, ...bad }), /warm_/);
});
test("cold sample and warm sample both restore the original hand", async () => {
  const s = session();
  const results = await s.run();
  assert.deepEqual(s.calls, ["axe", "hoe", "axe", "hoe"]);
  assert.equal(results.length, 2);
});
test("a changed world, duplicate execution or blocked result cannot start a warm sample", async () => {
  for (const fault of ["dirty", "repeat", "failed"]) {
    const s = session(fault);
    await assert.rejects(s.run(), /warm_/);
    assert.equal(s.calls.length, fault === "failed" ? 1 : 2);
  }
});

test("warm cli demands explicit isolated save and cannot enter recovery", async () => {
  const { parseLiveActionArguments: parse } = await import("../live-action.mjs");
  const args = ["--warm-equip", "--action", "equip_tool"];
  assert.throws(() => parse(args), /warm_/);
  assert.throws(() => parse(["--recover", "--warm-equip"]), /warm_/);
  assert.equal(parse([...args, "--save-name", "fixture"]).warmEquip, true);
});
