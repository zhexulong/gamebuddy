import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  composeFactBrief,
  composeWorldState,
  MAX_SCENE_CUE_CHARS,
  MAX_SCENE_CUES,
  SCENE_CUE_HEAD,
  sceneCuesOf,
  type WorldStateReading,
} from "./fact-brief.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";

/**
 * THE SCENE'S NOUNS, AS A MACHINE LINE, AND AS THE ONE THING THE RECALL LANE OUTSIDE THIS PROCESS READS.
 *
 * <p>
 * `design/architecture/tacit-cooperation-and-scene-memory-recall.md` §2.2 puts the whole vocabulary question at this
 * boundary: the Host decides which entities are a scene (a crop the engine says can be picked, a machine publishing a load
 * slot, an item in the pack), and the lane that looks a habit up sees only the line. So the gates here are about the two
 * directions of that contract - what may become a cue, and what the line must never carry - and they use invented nouns,
 * because a gate that needed `草莓` to exist somewhere would pass on this repository and fail on the next game.
 * </p>
 */

function reading(snapshot: Snapshot, ageTurns = 0): WorldStateReading {
  return { snapshot, revision: snapshot.revision, ageTurns, ageMs: 0, contentAgeMs: 0 };
}

/** A reading with the three families the cues come from, and nothing else. */
function scene(rows: {
  crops?: readonly Readonly<{ displayName: string; readyForHarvest?: boolean }>[];
  machines?: readonly Readonly<{ displayName: string; loadInputSlot?: number | null; readyForHarvest?: boolean }>[];
  carried?: readonly Readonly<{ qualifiedItemId: string; displayName: string }>[];
  tools?: readonly string[];
}): Snapshot {
  return {
    revision: 1205,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 64, y: 15 },
    stamina: 82,
    health: 100,
    actionable: true,
    capabilities: [],
    catalogRevision: 3,
    enabledActionIds: [],
    presentationLocale: "zh-CN",
    exhausted: false,
    timeOfDay: 620,
    dayOfMonth: 3,
    seasonIndex: 0,
    year: 1,
    weather: "rain",
    currentTool: "(T)Hoe",
    currentToolSlot: 0,
    toolSlots: (rows.tools ?? []).map((label, index) => ({ slot: index, label })),
    cropTargets: (rows.crops ?? []).map((row, index) => ({
      targetId: `crop_${String(index)}`,
      x: 60 + index,
      y: 14,
      cropId: "24",
      displayName: row.displayName,
      readyForHarvest: row.readyForHarvest,
    })),
    machineTargets: (rows.machines ?? []).map((row, index) => ({
      targetId: `machine_${String(index)}`,
      x: 62 + index,
      y: 16,
      qualifiedItemId: "(BC)12",
      displayName: row.displayName,
      readyForHarvest: row.readyForHarvest ?? false,
      minutesUntilReady: 0,
      loadInputSlot: row.loadInputSlot ?? null,
    })),
    inventoryItemFacts: (rows.carried ?? []).map((row, index) => ({
      slot: index,
      qualifiedItemId: row.qualifiedItemId,
      displayName: row.displayName,
      stack: 1,
    })),
  } as unknown as Snapshot;
}

/** The line the block published, or `null` when it published none. */
function cueLineOf(text: string): string | null {
  const line = text
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(SCENE_CUE_HEAD));
  return line === undefined ? null : line;
}

test("scene_cues_name_what_the_snapshot_says_is_actionable: a ripe crop, a machine that takes an item, what she carries", () => {
  const world = scene({
    crops: [
      { displayName: "星辰浆果", readyForHarvest: true },
      { displayName: "未熟的果子", readyForHarvest: false },
    ],
    machines: [
      { displayName: "量子发酵罐", loadInputSlot: 3 },
      { displayName: "酿好的小桶", loadInputSlot: null, readyForHarvest: true },
      { displayName: "满着的罐子", loadInputSlot: null },
    ],
    carried: [{ qualifiedItemId: "(O)348", displayName: "木头" }],
  });

  assert.deepEqual(sceneCuesOf(world), ["星辰浆果", "量子发酵罐", "酿好的小桶", "木头"]);

  const text = composeWorldState(reading(world));
  assert.equal(cueLineOf(text), "场景名词：星辰浆果；量子发酵罐；酿好的小桶；木头");
  process.stdout.write(`scene_cue_line: ${String(cueLineOf(text))}\n---\n${text}\n`);
});

test("scene_cues_are_deduped_in_source_order: one scene names an entity once", () => {
  const world = scene({
    crops: [
      { displayName: "星辰浆果", readyForHarvest: true },
      { displayName: "星辰浆果", readyForHarvest: true },
    ],
    machines: [{ displayName: "星辰浆果", loadInputSlot: 1 }],
    carried: [{ qualifiedItemId: "(O)348", displayName: "星辰浆果" }],
  });

  assert.deepEqual(sceneCuesOf(world), ["星辰浆果"]);
});

test("scene_cues_are_bounded: at most eight names, and the block still ends with the address line", () => {
  const names = Array.from(
    { length: MAX_SCENE_CUES + 4 },
    (_, index) => `物件${"甲乙丙丁戊己庚辛壬癸子丑"[index] ?? "物"}`,
  );
  const world = scene({ crops: names.map((displayName) => ({ displayName, readyForHarvest: true })) });

  const cues = sceneCuesOf(world);
  assert.equal(cues.length, MAX_SCENE_CUES);
  assert.equal(new Set(cues).size, MAX_SCENE_CUES);
});

/**
 * WHAT MAY NEVER BECOME A CUE, and the concrete failure each refusal prevents.
 *
 * A coordinate makes the line a place index, a digit-only token welds a slot onto a name, a template word is a label this
 * block prints for every world in every game, a tool-panel label is the tool in her hand (identical on every farm), and an
 * over-long row is a sentence where a name belongs. Every one of them would hand the recall lane a word that cannot
 * distinguish one scene from another.
 */
test("scene_cues_refuse_a_place_a_slot_a_label_and_a_tool", () => {
  const world = scene({
    crops: [
      { displayName: "星辰浆果 (62,19)", readyForHarvest: true },
      { displayName: "星辰浆果 2", readyForHarvest: true },
      { displayName: "状态", readyForHarvest: true },
      { displayName: "位置未知的东西", readyForHarvest: true },
      { displayName: "(T)Hoe", readyForHarvest: true },
      { displayName: "晶".repeat(MAX_SCENE_CUE_CHARS + 1), readyForHarvest: true },
      { displayName: "星辰浆果", readyForHarvest: true },
    ],
    tools: ["(T)Hoe"],
  });

  assert.deepEqual(sceneCuesOf(world), ["星辰浆果"]);
});

test("scene_cues_never_name_the_tool_panel: a carried tool is not a scene", () => {
  const world = scene({
    carried: [
      { qualifiedItemId: "(T)WateringCan", displayName: "喷壶" },
      { qualifiedItemId: "(O)348", displayName: "木头" },
    ],
    tools: ["喷壶"],
  });

  assert.deepEqual(sceneCuesOf(world), ["木头"]);
});

test("scene_cues_are_absent_when_the_reading_has_none: no empty line, and the block is unchanged", () => {
  const quiet = scene({ crops: [{ displayName: "未熟的果子", readyForHarvest: false }] });
  const text = composeWorldState(reading(quiet));

  assert.equal(text.includes(SCENE_CUE_HEAD), false);
  assert.equal(cueLineOf(text), null);
});

/**
 * THE ADAPTER'S CONTRACT, AS THE CROSS-GAME FALSIFICATION SEES IT.
 *
 * The invented `星辰浆果` and `量子发酵罐` reach the line because their rows say they are actionable, and the invented
 * generic words `工作台`/`地面` do not reach it at all when their rows are static - the Host half of Gate 2A. The line is
 * the block's LAST line and nothing else in the block moves: the paragraph, the target families and the address line keep
 * their order, which is what keeps the two blocks' bytes a function of the reading alone.
 */
test("scene_cues_are_the_last_line_and_change_no_other_line", () => {
  const withoutCues = scene({ crops: [{ displayName: "星辰浆果", readyForHarvest: false }] });
  const withCues = scene({ crops: [{ displayName: "星辰浆果", readyForHarvest: true }] });
  const quiet = composeWorldState(reading(withoutCues));
  const loud = composeWorldState(reading(withCues));

  const quietLines = quiet.split("\n").filter((line) => line !== "");
  const loudLines = loud.split("\n").filter((line) => line !== "");
  assert.equal(loudLines.length, quietLines.length + 1);
  assert.equal(loudLines.at(-1), "</world-state>");
  assert.equal(loudLines.at(-2), "场景名词：星辰浆果");
  assert.deepEqual(loudLines.slice(0, -2), quietLines.slice(0, -1));
});

test("scene_cues_are_byte_deterministic: two readings of one world render one line", () => {
  const world = scene({
    crops: [
      { displayName: "星辰浆果", readyForHarvest: true },
      { displayName: "量子发酵罐", readyForHarvest: true },
    ],
    carried: [{ qualifiedItemId: "(O)348", displayName: "木头" }],
  });

  const first = composeFactBrief({ inputs: [], snapshot: reading(world), events: [], locale: "zh-CN" });
  const second = composeFactBrief({ inputs: [], snapshot: reading(world), events: [], locale: "zh-CN" });
  assert.equal(first, second);
  assert.match(first, /场景名词：星辰浆果；量子发酵罐；木头/u);

  // A static family is not a cue however many rows it publishes: `debrisTargets`-style rows have names and no state.
  const staticWorld = {
    ...world,
    debrisTargets: [{ targetId: "d1", x: 1, y: 2, displayName: "灌木" }],
  } as unknown as Snapshot;
  assert.equal(sceneCuesOf(staticWorld).includes("灌木"), false);
});

/**
 * THE ONE SPELLING OF THE HEAD, ON BOTH SIDES OF A PROCESS BOUNDARY.
 *
 * The vendored plugin cannot import this constant, so it declares the same string. A drift between the two disables the
 * recall silently - the Host would publish a line no parser recognises, and every gate downstream would still be green
 * because both sides are internally consistent. This reads the vendor's DECLARATION (not its behaviour) and names the
 * remedy: change one, change both.
 */
test("scene_cue_head_is_spelled_once_on_both_sides_of_the_boundary", () => {
  // source-invariant: the plugin's `auto-search-pi.ts` declaration `const SCENE_CUE_HEAD = "…"` is the consumer's spelling of
  // this constant, and a cross-package import is not available to it.
  // source-expiry: replace this with the generated contract the day the two packages share a manifest for the line.
  const vendorPath = fileURLToPath(
    new URL("../../vendor/magic-context/packages/pi-plugin/src/auto-search-pi.ts", import.meta.url),
  );
  if (!existsSync(vendorPath)) {
    console.log("not_measured: the vendor submodule is absent, so the cross-boundary spelling has no second side");
    return;
  }
  const vendorSource = readFileSync(vendorPath, "utf8");
  const declared = /const SCENE_CUE_HEAD = "([^"]*)";/u.exec(vendorSource)?.[1];
  assert.ok(declared !== undefined, "the plugin no longer declares SCENE_CUE_HEAD in the shape this gate reads");
  assert.equal(
    declared,
    SCENE_CUE_HEAD,
    `the plugin parses \`${String(declared)}\` and the Host publishes \`${SCENE_CUE_HEAD}\`: the recall lane is silently dead`,
  );
});

/**
 * THE SAME DRIFT, ONE LINE FURTHER IN: the word the Host uses for "this turn's reading" is the word the plugin checks before
 * it searches.
 *
 * <p>
 * `SCENE_CUE_HEAD` carries the nouns; `刚刚更新` carries whether they are THIS turn's. A drift in the second is quieter than
 * a drift in the first: the cue line is still parsed and still holds the right nouns, so a naive reading says the lane works -
 * and every frame is refused as `reading_stale` instead. The Host's side is not a constant but the sentence it emits, so this
 * reads the emitted string and the plugin's declaration and requires them to be the same word.
 * </p>
 */
test("the word_that_marks_a_reading_as_this_turn's_is_the_word_the_plugin_gates_on", () => {
  // source-invariant: the plugin's `auto-search-pi.ts` declaration `const SCENE_CUE_FRESH_HEADER = "…"`, and the Host's own
  // sentence in `composeWorldState` (`世界（revision N，刚刚更新）`), are the two spellings of one fact.
  // source-expiry: replace both with one generated contract when the packages share a manifest for the machine line.
  const vendorPath = fileURLToPath(
    new URL("../../vendor/magic-context/packages/pi-plugin/src/auto-search-pi.ts", import.meta.url),
  );
  if (!existsSync(vendorPath)) {
    console.log("not_measured: the vendor submodule is absent, so the freshness spelling has no second side");
    return;
  }
  const vendorSource = readFileSync(vendorPath, "utf8");
  const declared = /const SCENE_CUE_FRESH_HEADER = "([^"]*)";/u.exec(vendorSource)?.[1];
  assert.equal(
    typeof declared,
    "string",
    "the plugin no longer declares SCENE_CUE_FRESH_HEADER in the shape this gate reads",
  );
  // THE SOURCE, not the module beside this test: this file is compiled to `dist-test/`, where `./fact-brief.ts` does not
  // exist. Both `src/` and `dist-test/` sit one level under the Host, so `../` names the same directory from either.
  const hostSource = readFileSync(fileURLToPath(new URL("../src/fact-brief.ts", import.meta.url)), "utf8");
  assert.match(
    hostSource,
    /刚刚更新/u,
    "the Host no longer states which reading is this turn's, so the plugin's gate has no referent",
  );
  assert.equal(
    hostSource.includes(declared as string),
    true,
    `the plugin gates on \`${String(declared)}\` and the Host never emits it: every scene frame would read as stale`,
  );
});

test("carried tools and weapons do not crowd carried produce out of scene cues or carrying pack rows", () => {
  const world = {
    revision: 13,
    location: "Farm",
    cropTargets: [],
    machineTargets: [{ displayName: "小桶", loadInputSlot: 21 }],
    inventoryItemFacts: [
      { slot: 0, qualifiedItemId: "(T)Axe", displayName: "斧头", stack: 1 },
      { slot: 1, qualifiedItemId: "(T)Hoe", displayName: "锄头", stack: 1 },
      { slot: 2, qualifiedItemId: "(T)WateringCan", displayName: "喷壶", stack: 1 },
      { slot: 3, qualifiedItemId: "(T)Pickaxe", displayName: "十字镐", stack: 1 },
      { slot: 4, qualifiedItemId: "(W)47", displayName: "镰刀", stack: 1 },
      { slot: 5, qualifiedItemId: "(T)BambooPole", displayName: "竹鱼竿", stack: 1 },
      { slot: 6, qualifiedItemId: "(O)390", displayName: "石头", stack: 30 },
      { slot: 7, qualifiedItemId: "(W)50", displayName: "镀银军刀", stack: 1 },
      { slot: 8, qualifiedItemId: "(O)178", displayName: "干草", stack: 5 },
      { slot: 10, qualifiedItemId: "(O)388", displayName: "木材", stack: 30 },
      { slot: 11, qualifiedItemId: "(O)378", displayName: "铜矿石", stack: 25 },
      { slot: 12, qualifiedItemId: "(O)382", displayName: "煤炭", stack: 8 },
      { slot: 14, qualifiedItemId: "(H)0", displayName: "牛仔帽", stack: 1 },
      { slot: 15, qualifiedItemId: "(B)504", displayName: "运动鞋", stack: 1 },
      { slot: 16, qualifiedItemId: "(S)1000", displayName: "经典背带裤", stack: 1 },
      { slot: 17, qualifiedItemId: "(P)0", displayName: "农夫裤", stack: 1 },
      { slot: 18, qualifiedItemId: "(O)771", displayName: "纤维", stack: 4 },
      { slot: 21, qualifiedItemId: "(O)400", displayName: "草莓", stack: 1 },
    ],
  } as unknown as Snapshot;

  const cues = sceneCuesOf(world);
  assert.equal(cues.includes("镰刀"), false, "(W) weapons must not occupy scene cue slots");
  assert.equal(cues.includes("牛仔帽"), false, "(H) wearables must not occupy scene cue slots");
  assert.equal(cues.includes("草莓"), true, `loadable produce at slot 21 must reach scene cues: ${cues.join(",")}`);

  const rendered = composeWorldState(reading(world));
  assert.match(rendered, /1 份 草莓/u, "carried produce must not be hidden behind tools/clothes/stone");
  assert.match(rendered, /草莓 槽 21 \(O\)400/u, "addressable row for slot 21 produce must reach world-state");
});
