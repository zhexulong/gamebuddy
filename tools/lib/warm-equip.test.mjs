import test from "node:test";
import assert from "node:assert/strict";
import { runWarmEquip, checkWarmPlan, summarizeWarmSamples } from "./warm-equip.mjs";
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
  assert.equal(parse([...args, "--save-name", "fixture", "--warm-cycles", "4", "--warm-seed", "7"]).warmCycles, 4);
  assert.throws(() => parse([...args, "--save-name", "fixture", "--warm-cycles", "1"]), /warm_invalid_cycles/);
  assert.throws(() => parse(["--action", "equip_tool", "--save-name", "fixture", "--warm-cycles", "3"]), /warm_/);
});

test("multi-cycle seeded warm schedule rotates reversible tools, detects cycle-2 drift, and summarizes speedup", async () => {
  const makeSession = (warmSeed, driftAtCall = null) => {
    let revision = 1;
    let slot = 0;
    const calls = [];
    const labels = ["Hoe", "Axe", "Scythe", "Pickaxe"];
    const categories = ["hoe", "axe", "scythe", "pickaxe"];
    const observe = async () => ({
      revision,
      location: "Farm",
      dayOfMonth: 1,
      timeOfDay: 600,
      stamina: driftAtCall !== null && calls.length >= driftAtCall ? 42 : 100,
      tile: { x: 1, y: 2 },
      activeExecution: null,
      actionable: true,
      inventoryItemFacts: [],
      currentToolSlot: slot,
      currentTool: labels[slot],
      toolSlots: categories.map((category, index) => ({ slot: index, category, label: labels[index] })),
    });
    const equip = async (category) => {
      calls.push(category);
      slot = categories.indexOf(category);
      revision++;
      return {
        state: "passed",
        reasonCode: "tool_equipped",
        terminal: { revision, state: "succeeded", executionId: `exec_${revision}`, requestId: `req_${revision}` },
        postcondition: { currentTool: labels[slot] },
      };
    };
    return {
      calls,
      run: () => runWarmEquip({ observe, equip, plan: { ...plan, warmCycles: 4, warmSeed } }),
    };
  };

  const s1 = makeSession(7);
  const s2 = makeSession(42);
  const r1 = await s1.run();
  const r2 = await s2.run();
  assert.equal(r1.length, 4);
  assert.equal(r2.length, 4);
  assert.deepEqual(
    r1.map((row) => row.phase),
    ["cold", "warm", "warm", "warm"],
  );
  assert.notDeepEqual(s1.calls, s2.calls);
  assert.deepEqual(
    s1.calls.filter((_, idx) => idx % 2 === 1),
    ["hoe", "hoe", "hoe", "hoe"],
  );
  assert.deepEqual(
    s2.calls.filter((_, idx) => idx % 2 === 1),
    ["hoe", "hoe", "hoe", "hoe"],
  );
  const summary = summarizeWarmSamples([{ ms: 120 }, { ms: 20 }, { ms: 25 }, { ms: 30 }]);
  assert.deepEqual(summary, { cycles: 4, coldMs: 120, warmMsMedian: 25, speedupRatio: 4.8 });

  const drifting = makeSession(7, 3);
  await assert.rejects(drifting.run(), /warm_reset_mismatch/);
  assert.equal(drifting.calls.length, 4);
});
