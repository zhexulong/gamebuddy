import assert from "node:assert/strict";
import test from "node:test";
import { composeWorldState } from "./fact-brief.js";
import {
  NAMED_ENTITY_ROW_FAMILIES,
  OBSERVATION_SELECTION_ROWS_LIMIT_MAX,
  PER_TURN_OMITTED_TARGET_FAMILIES,
  selectObservedRows,
  TARGET_FAMILY_LABELS,
  WORLD_STATE_EMPTY_SUMMARY_FAMILIES,
} from "./game-world-vocabulary.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";

const BASE_SNAPSHOT = {
  schema: "gamebuddy-bridge/v1",
  revision: 901,
  location: "Farm",
  tile: { x: 40, y: 12 },
  discoveryRadius: 6,
  stamina: 200,
  exhausted: false,
  health: 100,
  actionable: true,
  capabilities: ["harvest_crop"],
  catalogRevision: 1,
  enabledActionIds: ["harvest_crop"],
  presentationLocale: "zh-CN",
  timeOfDay: 900,
  dayOfMonth: 5,
  seasonIndex: 0,
  year: 1,
} as const;

test("omitted result, non-spatial, and overlay families stay silent in per-turn <world-state>", () => {
  const world = {
    ...BASE_SNAPSHOT,
    woodFenceResultTargets: [{ targetId: "wf_1", x: 41, y: 12 }],
    crabPotResultTargets: [{ targetId: "cp_1", x: 41, y: 12 }],
    artifactSpotResultTargets: [{ targetId: "as_1", x: 41, y: 12 }],
    treeChopResultTargets: [{ targetId: "tc_1", x: 41, y: 12 }],
    craftingRecipeTargets: [{ targetId: "Chest", displayName: "木箱", ingredientsAvailable: true }],
    cookingRecipeTargets: [{ targetId: "FriedEgg", displayName: "煎蛋", ingredientsAvailable: false }],
    wearableTargets: [{ targetId: "w1", bodySlot: "hat" }],
    dailyQuestTargets: [{ targetId: "q1", questType: "delivery", title: "Deliver" }],
    colorTargets: [{ targetId: "col_1", location: "Farm", x: 41, y: 12, color: "255,0,0" }],
    chests: [{ chestId: "c1", displayName: "石箱", x: 41, y: 12, isFridge: false, items: [] }],
  } as unknown as Snapshot;

  const text = composeWorldState({ snapshot: world, revision: 901, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  for (const family of Object.keys(PER_TURN_OMITTED_TARGET_FAMILIES)) {
    const label = TARGET_FAMILY_LABELS[family];
    assert.ok(label !== undefined);
    assert.equal(
      text.includes(label),
      false,
      `omitted family ${family} (${label}) leaked into <world-state>:\n${text}`,
    );
  }
  assert.doesNotMatch(text, /这些行没有坐标/u);
  assert.match(text, /箱子 石箱 \(41,12\)/u);
});

test("empty summary line emits only high-signal ambient families instead of 50+ long-tail categories", () => {
  const emptyAll = Object.fromEntries(Object.keys(TARGET_FAMILY_LABELS).map((family) => [family, []]));
  const text = composeWorldState({
    snapshot: { ...BASE_SNAPSHOT, ...emptyAll } as unknown as Snapshot,
    revision: 902,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
  });
  const emptyLine = text.split("\n").find((line) => line.startsWith("这一带没有：")) ?? "";
  assert.ok(emptyLine.length > 0, `expected core empty summary line in:\n${text}`);
  for (const family of Object.keys(TARGET_FAMILY_LABELS)) {
    if (WORLD_STATE_EMPTY_SUMMARY_FAMILIES.has(family)) continue;
    const label = TARGET_FAMILY_LABELS[family];
    if (!label) continue;
    assert.equal(
      emptyLine.includes(label),
      false,
      `low-signal empty family ${family} (${label}) polluted 这一带没有: ${emptyLine}`,
    );
  }
});

test("named entity rows preserve concrete displayName across <world-state> and selection without duplicating label", () => {
  const snapshot = {
    ...BASE_SNAPSHOT,
    cropTargets: [
      { targetId: "cr1", cropId: "24", displayName: "防风草", watered: false, x: 41, y: 12 },
      { targetId: "hv1", cropId: "190", displayName: "花椰菜", readyForHarvest: true, x: 42, y: 12 },
      { targetId: "sc1", cropId: "262", displayName: "小麦", dead: true, readyForHarvest: false, x: 43, y: 12 },
    ],
    itemTargets: [{ targetId: "fg1", displayName: "水仙花", x: 44, y: 12, kind: "forage" }],
    rockSourceTargets: [{ targetId: "rk1", displayName: "石头", x: 45, y: 12 }],
    animalProductTargets: [{ targetId: "ap1", displayName: "大瓶牛奶", x: 46, y: 12 }],
  } as unknown as Snapshot;

  const worldText = composeWorldState({ snapshot, revision: 903, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  assert.match(worldText, /作物 防风草 \(41,12\)/u);
  // ONE CROP FAMILY: the ripe and the dead rows print together, each carrying its own state word.
  assert.match(worldText, /作物 防风草 \(41,12\) 花椰菜 \(42,12\) 小麦 \(43,12\) 枯萎/u);
  // The family label says what the rows are (`可捡的东西`) and the row's own `kind` word rides with its tile (`野物`) - the
  // kind belongs to the row, not to the family, because one family publishes both a forageable object and ground debris.
  assert.match(worldText, /可捡的东西 水仙花 \(野物 44,12\)/u);
  assert.match(worldText, /石头 \(45,12\)/u);
  assert.doesNotMatch(worldText, /石头 石头/u);
  assert.match(worldText, /可收的畜产品 大瓶牛奶 \(46,12\)/u);

  const selected = selectObservedRows(
    snapshot,
    { predicates: [{ kinds: [...NAMED_ENTITY_ROW_FAMILIES] }], tiles: [] },
    OBSERVATION_SELECTION_ROWS_LIMIT_MAX,
  );
  assert.match(selected.text, /防风草 \(41,12\)/u);
  assert.match(selected.text, /小麦 \(43,12\) 枯萎/u);
  assert.match(selected.text, /大瓶牛奶 \(46,12\)/u);
  assert.doesNotMatch(selected.text, /石头 石头/u);
});
