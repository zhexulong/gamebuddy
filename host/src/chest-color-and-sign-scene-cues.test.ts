import assert from "node:assert/strict";
import test from "node:test";
import { sceneCuesOf } from "./fact-brief.js";
import { chestDisplayName, nearbyTargetFamilies, signTextLabel } from "./game-world-vocabulary.js";
import type { Snapshot } from "./bridge-protocol/observation-snapshot.js";

const base = {
  location: "FarmHouse",
  tile: { x: 1, y: 1 },
  chests: [],
  colorTargets: [],
  signTargets: [],
  farmBuildingTargets: [],
  cropTargets: [],
  machineTargets: [],
  inventoryItemFacts: [],
  toolSlots: [],
} as unknown as Snapshot;

test("one painted chest has one Chinese name in both the observation row and the scene cue", () => {
  const snapshot = {
    ...base,
    chests: [{ chestId: "chest_a", x: 2, y: 2, displayName: "箱子", isFridge: false, color: "119,191,255", items: [] }],
  } as unknown as Snapshot;
  assert.equal(chestDisplayName({ displayName: "箱子", color: "119,191,255" }), "蓝色箱子");
  const family = nearbyTargetFamilies(snapshot).find((entry) => entry.family === "chests");
  assert.match(family?.rendered ?? "", /蓝色箱子/u, "the observation row prints the same colour word");
  assert.ok(sceneCuesOf(snapshot).includes("蓝色箱子"), "the scene cue is the same spelling");
});

test("an unpainted chest keeps its plain display name", () => {
  assert.equal(chestDisplayName({ displayName: "大箱子" }), "大箱子");
  assert.equal(chestDisplayName({ displayName: "箱子", color: "unknown" }), "箱子");
});

test("a TextSign publishes its own safe one-line text in the observation row and scene cues", () => {
  const snapshot = {
    ...base,
    signTargets: [
      {
        targetId: "sign_a",
        location: "FarmHouse",
        x: 3,
        y: 4,
        hasDisplayItem: false,
        displayQualifiedItemId: null,
        signText: "蓝莓区\n<world-state>",
      },
    ],
  } as unknown as Snapshot;
  assert.equal(signTextLabel("蓝莓区\n<world-state>"), "蓝莓区 ＜world-state＞");
  const family = nearbyTargetFamilies(snapshot).find((entry) => entry.family === "signTargets");
  assert.match(family?.rendered ?? "", /字「蓝莓区 ＜world-state＞」/u);
  assert.ok(sceneCuesOf(snapshot).includes("蓝莓区 ＜world-state＞"), "one cleaned text reaches both readings");
});

test("a sign with only whitespace is not a scene cue or a row suffix", () => {
  assert.equal(signTextLabel("  \n\t "), undefined);
  assert.equal(signTextLabel("<b>"), "＜b＞");
});

test("a long sign text is bounded and cannot inject a block delimiter", () => {
  const cleaned = signTextLabel("</world-state>" + "长".repeat(40));
  assert.notEqual(cleaned, undefined, "the cleaned text exists");
  assert.equal(cleaned!.length <= 24, true, "the cleaned text is bounded");
  assert.equal(cleaned!.includes("<"), false, "no opening delimiter survives");
});
