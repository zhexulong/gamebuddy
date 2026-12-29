import assert from "node:assert/strict";
import test from "node:test";

import type { WorldFact } from "./event-pump.js";
import { ADDRESSABLE_FACTS_HEAD, composeFactBrief } from "./fact-brief.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";
import { STARDEW_REFUSAL_VOCABULARY } from "./extensions/stardew/stardew-action-remedy.js";

/**
 * A BATCH STATES EACH FAMILY OF SUCCESSFUL STEPS ONCE, AND EVERY ANOMALY VERBATIM.
 *
 * <p>
 * MEASURED (`multiplayer-loop-1d1b05d0`, on `HEAD` `eaf8b9380`): on a day whose `clear_and_plant_long_patch` covered
 * `x=47..49, y=7..27`, `<world-facts>` accumulated about 49,247 characters of repeated success receipts and one
 * `<execution-result>` reached 12,257. The real problem was three tiles of that strip - a stone on `(48,7)`, an
 * untiled `(49,20)`, an unsown `(49,27)` - and the three of them were drowned: the block's line population is bounded
 * (`MAX_WORLD_FACT_LINES`, 24) and it keeps the OLDEST lines, so on a 110-step batch the failure was not in the prose
 * and its address was not on the address line either.
 * </p>
 * <p>
 * THE FIXTURE IS THAT BATCH'S SHAPE, in the Mod's own evidence spellings taken from `ToolActionEvidence`
 * (`integrations/stardew/ToolActionEvidence.cs`: `CutGrass`, `TillSoil`, `WaterCrop` key lists, in each action's own
 * `Compose` order), 19 cut tufts + 54 tilled tiles + 36 watered crops + ONE single-tile refusal - the `(49,20)` the day
 * never tilled.
 * </p>
 * <p>
 * WHAT MUST HOLD, and the second half is the one that decides: every `rejected`/`failed`/`cancelled`/`uncertain` step
 * keeps its full coordinate, reason and remedy, verbatim; and same-batch purely-successful steps of one action and one
 * result class collapse into a count. A refusal is never counted: its code, its tile and its remedy are what a retry
 * copies.
 * </p>
 */

/** The strip the day meant to clear and plant: `x=47..49, y=7..27`, sixty-three tiles. */
const STRIP: readonly string[] = (() => {
  const tiles: string[] = [];
  for (let y = 7; y <= 27; y += 1) for (let x = 47; x <= 49; x += 1) tiles.push(`${String(x)},${String(y)}`);
  return tiles;
})();

/** The three tiles the run actually failed on; the strip is sixty-three and she worked sixty of them. */
const STONE_TILE = "48,7";
const UNTILLED_TILE = "49,20";
const UNSOWN_TILE = "49,27";

const TILLED_TILES: readonly string[] = STRIP.filter(
  (tile) => tile !== STONE_TILE && tile !== UNTILLED_TILE && tile !== UNSOWN_TILE,
).slice(0, 54);
const WATERED_TILES: readonly string[] = TILLED_TILES.slice(0, 36);
const CUT_TUFTS = 19;

/** `cut_grass`'s own evidence, in `ToolActionEvidence.CutGrass`'s order. The target is the Mod's opaque tuft id. */
const cutGrassEvidence = (index: number): string =>
  `target=grass_${(0x1f2e3d4c + index * 0x0123_4567).toString(16).padStart(16, "0")};type=grass;` +
  `tool=scythe;tool_selected=scythe;slot=4;tool_before=hoe;slot_before=1;grass_type=0;weeds_before=2;` +
  `weeds_after=removed;swings=1;removed=true;tuft_removed=true;stamina_before=270;stamina_after=270;` +
  `stamina_delta=0;expected_stamina_cost=0;tool_restored=hoe`;

/** `till_soil`'s own evidence, in `ToolActionEvidence.TillSoil`'s order: `target=` is the tile, and there is no `tile=`. */
const tillSoilEvidence = (tile: string, index: number): string => {
  const [x, y] = tile.split(",");
  return (
    `location=Farm;target=${tile};tool_selected=hoe;slot=1;tool_before=axe;slot_before=0;before=none;after=HoeDirt;` +
    `charge_requested=0;charge_applied=0;window=47,7:49,27;tiles_changed=1;changed=${x}:${y};` +
    `stamina_before=${String(268 - index * 2)};stamina_after=${String(266 - index * 2)};stamina_delta=-2;` +
    `expected_stamina_cost=2;tool_restored=axe`
  );
};

/** `water_crop`'s own evidence, in `ToolActionEvidence.WaterCrop`'s order: `target=` is the crop, `tile=` the ground. */
const waterCropEvidence = (tile: string, index: number): string => {
  const [x, y] = tile.split(",");
  const crop = (0x4a3b2c1d + index).toString(16).padStart(16, "0");
  return (
    `location=Farm;target=crop_${crop};tile=${tile};tool_selected=watering_can;slot=2;tool_before=hoe;slot_before=1;` +
    `before_watered=false;after_watered=true;water_before=${String(40 - index)};water_after=${String(39 - index)};` +
    `water_consumed=true;water_expected_cost=1;charge_requested=0;charge_applied=0;window=47,7:49,27;` +
    `tiles_changed=1;changed=${x}:${y};stamina_before=${String(266 - index)};stamina_after=${String(261 - index)};` +
    `stamina_delta=-5;expected_stamina_cost=5;tool_restored=hoe`
  );
};

function fact(overrides: Partial<WorldFact> & Pick<WorldFact, "kind">): WorldFact {
  return Object.freeze({
    source: "stardew_mod",
    correlationId: `${overrides.kind}_${overrides.eventId ?? "0"}`,
    revision: 1205,
    payload: {},
    ...overrides,
  }) as WorldFact;
}

/** One delivery's receipt, as the pump files the Mod's terminal. */
function receipt(actionId: string, state: string, detail: string, index: number, reasonCode?: string): WorldFact {
  return fact({
    kind: "execution_receipt",
    eventId: `receipt_${actionId}_${String(index)}`,
    executionId: `exec_${actionId}_${String(index)}`,
    payload: {
      actionId,
      state,
      ...(reasonCode === undefined ? {} : { reasonCode }),
      evidence: { detail },
    },
    gameTime: String(620 + index),
  });
}

/** The one failure inside the batch: the `(49,20)` the day never tilled, refused for the stone standing on it. */
const FAILED_TILE = UNTILLED_TILE;
const FAILED_REASON = "soil_not_diggable:occupied:stone";
const FAILED_DETAIL = `target=${FAILED_TILE};blocked_by=stone`;

/** The whole 110-step batch, in the order the Mod published it. */
function batch(): readonly WorldFact[] {
  const receipts: WorldFact[] = [];
  for (let index = 0; index < CUT_TUFTS; index += 1)
    receipts.push(receipt("cut_grass", "succeeded", cutGrassEvidence(index), index, "grass_cut"));
  TILLED_TILES.forEach((tile, index) => {
    receipts.push(receipt("till_soil", "succeeded", tillSoilEvidence(tile, index), CUT_TUFTS + index, "soil_tilled"));
  });
  WATERED_TILES.forEach((tile, index) => {
    receipts.push(
      receipt(
        "water_crop",
        "succeeded",
        waterCropEvidence(tile, index),
        CUT_TUFTS + TILLED_TILES.length + index,
        "crop_watered",
      ),
    );
  });
  // LAST, exactly as the run measured it: the failure is the newest fact in the batch, which is the one a block that
  // keeps its oldest 24 lines cannot state.
  receipts.push(receipt("till_soil", "rejected", FAILED_DETAIL, receipts.length, FAILED_REASON));
  return receipts;
}

const world = {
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
  timeOfDay: 700,
  dayOfMonth: 3,
  seasonIndex: 0,
  year: 1,
  weather: "rain",
  currentTool: "(T)Hoe",
  currentToolSlot: 1,
  toolSlots: [],
  inventoryItemFacts: [],
  cropTargets: [],
  weedTargets: [],
  debrisTargets: [],
  rockSourceTargets: [],
} as unknown as Snapshot;

function composed(events: readonly WorldFact[] = batch()): string {
  return composeFactBrief({
    inputs: [],
    snapshot: { snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events,
    locale: "zh-CN",
    refusalVocabulary: STARDEW_REFUSAL_VOCABULARY,
  });
}

/** The block's own bytes, tags included, so the number is what the model pays for. */
function blockOf(text: string, name: string): string {
  const open = text.indexOf(`<${name}>`);
  const close = text.indexOf(`</${name}>`);
  assert.ok(open >= 0 && close > open, `no <${name}> block in the delivery: ${text.slice(0, 600)}`);
  return text.slice(open, close + `</${name}>`.length);
}

/**
 * The block's two numbers, printed the way every gate in this repository prints them: what it cost and how many
 * statements it spent it on. A length alone cannot tell "counted" from "dropped".
 */
function report(label: string, block: string): void {
  const prose = proseLines(block);
  process.stdout.write(
    `${label}: bytes=${String(block.length)} lines=${String(prose.length)} ` +
      `address=${String(addressLine(block).length)}\n` +
      prose.map((line) => `  ${line}\n`).join(""),
  );
}

/** The lines a reader hears: the prose, and separately the block's one address line. */
function proseLines(block: string): readonly string[] {
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "));
}

function addressLine(block: string): string {
  const head = block.indexOf(ADDRESSABLE_FACTS_HEAD);
  return head < 0 ? "" : block.slice(head);
}

/** One settlement of the same batch, in `program-settlement-digest.ts`'s node shape. */
function settlement(): WorldFact {
  const tilled = TILLED_TILES.slice(0, 12);
  const watered = WATERED_TILES.slice(0, 7);
  const nodes = [
    ...tilled.map((tile, index) => ({
      nodeId: `n${String(index + 1).padStart(2, "0")}`,
      actionId: "till_soil",
      state: "succeeded",
      tile: { x: Number(tile.split(",")[0]), y: Number(tile.split(",")[1]) },
      postconditionVerification: `route_reentrant_terminal:state=Succeeded:request=0c355e43345c4c66adc068ffe6faf48${String(index)}`,
      evidence: tillSoilEvidence(tile, index),
    })),
    ...watered.map((tile, index) => ({
      nodeId: `n${String(13 + index)}`,
      actionId: "water_crop",
      state: "succeeded",
      tile: { x: Number(tile.split(",")[0]), y: Number(tile.split(",")[1]) },
      postconditionVerification: `postcondition_met:changed=${tile.replace(",", ":")}`,
      evidence: waterCropEvidence(tile, index),
    })),
    {
      nodeId: "n20",
      actionId: "till_soil",
      state: "rejected",
      reasonCode: FAILED_REASON,
      reasonDetail: FAILED_DETAIL,
    },
  ];
  return fact({
    kind: "world_fact",
    eventId: "program_settled_plan_1",
    semanticKind: "program_settled",
    payload: { total: nodes.length, counts: { succeeded: 19, rejected: 1 }, omitted: 0, nodes },
    gameTime: "720",
  });
}

test("a 110-step batch states each family of successes once, and keeps the one failure verbatim", () => {
  const text = composed();
  const facts = blockOf(text, "world-facts");
  const prose = proseLines(facts);
  report("world-facts", facts);

  // THE SHRINK IS BY POPULATION, and the failure is the reason for it: 110 receipts, four lines.
  assert.ok(
    facts.length < 3_000,
    `the <world-facts> block is ${String(facts.length)} characters for ${String(batch().length)} steps; ` +
      `every successful step spends its own line and its own address on a fact already counted: ${facts.slice(0, 800)}`,
  );
  assert.equal(prose.length, 4, `110 steps are four statements after aggregation: ${prose.join("\n")}`);

  // THE COUNT IS THE SUMMARY, and it is exact.
  for (const count of [`×${String(CUT_TUFTS)}`, `×${String(TILLED_TILES.length)}`, `×${String(WATERED_TILES.length)}`])
    assert.ok(
      prose.some((line) => line.includes(count)),
      `no line states \`${count}\`: ${prose.join("\n")}`,
    );

  // AND THE HALF THAT DECIDES: the failure is in the prose, with its coordinate, its reason and its remedy verbatim.
  const failed = prose.filter((line) => line.includes("till_soil 没做成"));
  assert.equal(failed.length, 1, `the batch's one failure is stated exactly once: ${prose.join("\n")}`);
  const [line = ""] = failed;
  assert.match(
    line,
    /A stone stands on the tile the request named, and the hoe does not go through it\./u,
    `the remedy the code owes left the line: ${line}`,
  );
  assert.ok(
    addressLine(facts).includes(`reasonCode=${FAILED_REASON}`),
    `the failure's own code left the address line: ${addressLine(facts)}`,
  );
  assert.ok(
    addressLine(facts).includes(`target=${FAILED_TILE}`),
    `the failure's own tile left the address line, so no later step can name it: ${addressLine(facts)}`,
  );
});

test("a counted family names its tiles, and counts the ones its list could not hold", () => {
  const facts = blockOf(composed(), "world-facts");
  // The list is bounded (`MAX_AGGREGATED_FAMILY_TILES`, 24) and the rest is COUNTED - `等 30 格` for 54 tilled tiles,
  // `等 12 格` for 36 watered ones. A tile that left without being counted is a tile no later step can be aimed at;
  // a tile the line counted is one the reader can ask for.
  assert.ok(facts.includes("tiles=47,7 49,7"), `the tilled family names the strip it worked: ${facts}`);
  assert.match(facts, /等 30 格/u, `the tilled family counts the tiles its list did not hold: ${facts}`);
  assert.match(facts, /等 12 格/u, `the watered family counts the tiles its list did not hold: ${facts}`);
  const stated = [...TILLED_TILES.slice(0, 24), ...WATERED_TILES.slice(0, 24)].filter((tile) => !facts.includes(tile));
  assert.deepEqual(stated, [], `a named tile left the delivery: ${stated.join(", ")}`);
});

test("the settlement of the same batch counts its successes and keeps the failed node verbatim", () => {
  const text = composed([settlement()]);
  const block = blockOf(text, "execution-result");
  report("execution-result", block);
  assert.ok(
    block.length < 2_500,
    `the <execution-result> block is ${String(block.length)} characters for 19 successful steps and 1 refusal; ` +
      `each worked tile reprints the Mod's whole evidence inside the settlement's sentence: ${block.slice(0, 800)}`,
  );
  assert.match(block, /19\/20 步做成了/u, "the settlement still says how much of it worked");
  const addresses = addressLine(block);
  assert.ok(addresses.includes(`reasonCode=${FAILED_REASON}`), `the failed node's code left the block: ${addresses}`);
  assert.ok(addresses.includes(`target=${FAILED_TILE}`), `the failed node's tile left the block: ${addresses}`);
  const lost = [...TILLED_TILES.slice(0, 12), ...WATERED_TILES.slice(0, 7)].filter((tile) => !block.includes(tile));
  assert.deepEqual(lost, [], `worked tiles left the settlement: ${lost.join(", ")}`);
});

/**
 * THE SHAPE IS DECLARED, NOT LISTED PER ACTION.
 *
 * The family is derived from the receipt's OWN action id and result class (`receiptFamilyOf` in `fact-brief.ts`), so an
 * action id this file has never mentioned aggregates without a second table - and so a result class that is not a pure
 * success stays expanded for the same reason, with no entry to add.
 */
test("an action id nothing here has ever named still aggregates, and a shortfall of it still does not", () => {
  const tiles = ["10,10", "10,11", "10,12"];
  const worked = tiles.map((tile, index) =>
    receipt(
      "break_rock",
      "succeeded",
      `location=Farm;target=${tile};tool=pickaxe;slot=5;removed=true`,
      index,
      "rock_broken",
    ),
  );
  const text = composed(worked);
  const prose = proseLines(blockOf(text, "world-facts"));
  assert.equal(
    prose.length,
    1,
    `three successes of one action are one line, and no table names break_rock: ${prose.join("\n")}`,
  );
  assert.ok(prose[0]?.includes("×3"), `the count is stated: ${String(prose[0])}`);

  // A `partially_succeeded` step of the SAME action is a shortfall, so it keeps its own line and its own address.
  const shortfall = receipt(
    "break_rock",
    "partially_succeeded",
    "location=Farm;target=10,13;tool=pickaxe;slot=5;removed=false;health_after=3",
    3,
    "postcondition_not_observed",
  );
  const withShortfall = composed([...worked, shortfall]);
  const lines = proseLines(blockOf(withShortfall, "world-facts"));
  assert.equal(lines.length, 2, `the shortfall is not counted into the family: ${lines.join("\n")}`);
  assert.ok(
    lines.some((line) => line.includes("break_rock 只做成了一部分")),
    `the shortfall keeps its own sentence, in the state table's own words: ${lines.join("\n")}`,
  );
  assert.equal(
    lines.some((line) => line.includes("×")),
    true,
    `the family it shares an action with is still counted once: ${lines.join("\n")}`,
  );
  assert.ok(
    addressLine(blockOf(withShortfall, "world-facts")).includes("reasonCode=postcondition_not_observed"),
    `and its own code: ${addressLine(blockOf(withShortfall, "world-facts"))}`,
  );
});

/**
 * A STEP THAT MOVED AN ITEM IS NOT A REPEAT OF ANOTHER STEP.
 *
 * `harvest_crop` takes a crop out of the ground and names what it got; the item id is a field a later argument copies, so
 * a family of harvests is never counted. The same guard covers every `pickup_item`: its address is the `slot=` the next
 * tool call takes.
 */
test("a success that moved an item keeps its own line, entry by entry", () => {
  const crops = [
    { tile: "60,18", item: "24" },
    { tile: "60,19", item: "24" },
    { tile: "61,18", item: "24" },
  ];
  const harvested = crops.map((crop, index) =>
    receipt(
      "harvest_crop",
      "succeeded",
      `location=Farm;target=crop_${String(index)}ab12;crop=(O)472;harvested_item=(O)${crop.item};` +
        `crop_removed=true;stamina_before=200;stamina_after=195;stamina_delta=-5`,
      index,
      "crop_harvested",
    ),
  );
  const text = composed(harvested);
  const prose = proseLines(blockOf(text, "world-facts"));
  assert.equal(prose.length, crops.length, `each harvest is its own fact and its own line: ${prose.join("\n")}`);
  assert.equal(
    prose.some((line) => line.includes("×")),
    false,
    `no harvest is counted into another: ${prose.join("\n")}`,
  );
  // The item id is the field a later argument copies, and it survives for EVERY harvest rather than for one of three.
  const addresses = addressLine(blockOf(text, "world-facts"));
  const stated = (addresses.match(/harvested_item=\(O\)24/gu) ?? []).length;
  assert.equal(stated, crops.length, `each harvest's own evidence is stated: ${addresses}`);
});

/**
 * THE LINE CAP IS STILL THE LINE CAP, and what it leaves out it counts in FACTS.
 *
 * The cap's own contract (`MAX_WORLD_FACT_LINES`) is one line per statement with the remainder counted, and the proviso
 * only made the population smaller. A block of thirty steps that each carry an item is thirty statements, so twenty-four
 * of them are named and the other six are counted - and `其余 6 条未列出` counts STEPS. A remainder that counted the
 * three lines it withheld instead would tell a reader six steps went missing when eighty-six had.
 */
test("a block that runs out of lines counts the facts it left out, not the lines", () => {
  const harvests = Array.from({ length: 30 }, (_, index) =>
    receipt(
      "harvest_crop",
      "succeeded",
      `location=Farm;target=crop_${String(index)}ab12;crop=(O)472;harvested_item=(O)24;crop_removed=true`,
      index,
      "crop_harvested",
    ),
  );
  const facts = blockOf(composed(harvests), "world-facts");
  assert.equal(proseLines(facts).length, 24, `the cap still bounds the statement count: ${facts}`);
  assert.match(facts, /其余 6 条未列出/u, `the remainder counts the steps it withheld: ${facts}`);
});
