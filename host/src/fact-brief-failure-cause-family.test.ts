import assert from "node:assert/strict";
import test from "node:test";

import type { WorldFact } from "./event-pump.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";
import { STARDEW_REFUSAL_VOCABULARY } from "./extensions/stardew/stardew-action-remedy.js";
import { ADDRESSABLE_FACTS_HEAD, composeFactBrief } from "./fact-brief.js";

/**
 * A BATCH STATES ONE FAILURE CAUSE ONCE, KEEPING EVERY TILE AND THE REMEDY VERBATIM.
 *
 * <p>
 * MEASURED (`multiplayer-loop-main-paired-verify-01` L57): `<world-facts>` reached 15,969 characters because twelve
 * `no_reachable_approach` receipts blocked by the same `stone@46,9` repeated twelve identical remedy paragraphs and twelve
 * copies of the same address fields, and seven succeeded `cut_weeds` receipts carrying `qualified_item_id=(O)784` (the
 * target weed kind) were mistaken for moved items and listed one by one.
 * </p>
 */
const REFUSAL_TILES_CUT_WEEDS = ["63,24", "63,31", "65,31", "63,32", "63,34", "64,35", "64,37"] as const;
const REFUSAL_TILES_CUT_GRASS = ["65,25", "65,24", "64,24", "64,23", "65,23"] as const;
const SUCCESS_TILES_CUT_WEEDS = ["63,20", "63,24", "63,31", "65,31", "63,32", "63,34", "64,35"] as const;

function fact(overrides: Partial<WorldFact> & Pick<WorldFact, "kind">): WorldFact {
  return Object.freeze({
    source: "stardew_mod",
    correlationId: `${overrides.kind}_${overrides.eventId ?? "0"}`,
    revision: 90,
    payload: {},
    ...overrides,
  }) as WorldFact;
}

function receipt(
  actionId: string,
  state: string,
  detail: string,
  index: number,
  reasonCode?: string,
  revision = 90,
): WorldFact {
  return fact({
    kind: "execution_receipt",
    eventId: `receipt_${actionId}_${String(index)}`,
    executionId: `exec_${actionId}_${String(index)}`,
    revision,
    payload: {
      actionId,
      state,
      ...(reasonCode === undefined ? {} : { reasonCode }),
      evidence: { detail },
    },
  });
}

function blockedApproachEvidence(tile: string, chore: string, blocker = "stone@46,9"): string {
  const [x, y] = tile.split(",");
  const standable = 1 + ((Number(x) + Number(y)) % 6);
  return (
    `target=${tile};actor=45,9;reach=1;approach=none;standable_neighbour=unreachable;` +
    `standable_tiles=${String(standable)};stance=cardinal;standable_outside_stance=${String(standable + 3)};` +
    `footprint=1;clear_step=${blocker};stand_at=45,9;remaining_clears=1;blocker_occupant=${blocker};` +
    `clears_with=break_rock(stamina:4,tool:pickaxe,turns:1);blocker_target=rock_source_7f1cc108ef0e1ff6;` +
    `candidates=2;described=2;chore=${chore}`
  );
}

function cutWeedsSuccessEvidence(index: number): string {
  const hash = (0xd4866dc3e3dedc1e + index * 0x0101_0101).toString(16).padStart(16, "0");
  const weedKinds = ["784", "675", "784", "674", "675", "675", "674"];
  return (
    `target=weed_${hash};type=weed;tool=scythe;tool_selected=scythe;slot=4;tool_before=pickaxe;slot_before=3;` +
    `qualified_item_id=(O)${weedKinds[index % weedKinds.length]};health_before=0;health_after=removed;swings=1;` +
    `removed=true;stamina_before=268;stamina_after=268;stamina_delta=0;expected_stamina_cost=0;` +
    `tool_restored=pickaxe;chore=weedTargets;steps=3`
  );
}

function l57Batch(): readonly WorldFact[] {
  const receipts: WorldFact[] = [];
  REFUSAL_TILES_CUT_WEEDS.forEach((tile, index) => {
    receipts.push(
      receipt(
        "cut_weeds",
        "rejected",
        blockedApproachEvidence(tile, "weedTargets"),
        receipts.length,
        `no_reachable_approach:${tile.replace(",", ":")}`,
        2 + index,
      ),
    );
  });
  REFUSAL_TILES_CUT_GRASS.forEach((tile, index) => {
    receipts.push(
      receipt(
        "cut_grass",
        "rejected",
        blockedApproachEvidence(tile, "grassTargets"),
        receipts.length,
        `no_reachable_approach:${tile.replace(",", ":")}`,
        10 + index,
      ),
    );
  });
  SUCCESS_TILES_CUT_WEEDS.forEach((_tile, index) => {
    receipts.push(
      receipt("cut_weeds", "succeeded", cutWeedsSuccessEvidence(index), receipts.length, "weeds_cut", 19 + index),
    );
  });
  receipts.push(
    receipt(
      "cut_grass",
      "rejected",
      "action=cut_grass;named_tile=63,23;expected=grass;occupant=none;remedy=reobserve_the_target_family;chore=grassTargets",
      receipts.length,
      "tile_target_absent",
      59,
    ),
  );
  return receipts;
}

const world = {
  revision: 90,
  location: "Farm",
  discoveryRadius: 6,
  tile: { x: 64, y: 20 },
  stamina: 218.4,
  health: 100,
  actionable: true,
  capabilities: [],
  catalogRevision: 3,
  enabledActionIds: [],
  presentationLocale: "zh-CN",
  exhausted: false,
  timeOfDay: 670,
  dayOfMonth: 5,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
  currentTool: "(T)Pickaxe",
  currentToolSlot: 3,
  toolSlots: [],
  inventoryItemFacts: [],
  cropTargets: [],
  weedTargets: [],
  debrisTargets: [],
  rockSourceTargets: [],
} as unknown as Snapshot;

function composed(events: readonly WorldFact[]): string {
  return composeFactBrief({
    inputs: [],
    snapshot: { snapshot: world, revision: 90, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events,
    locale: "zh-CN",
    refusalVocabulary: STARDEW_REFUSAL_VOCABULARY,
  });
}

function blockOf(text: string, name: string): string {
  const open = text.indexOf(`<${name}>`);
  const close = text.indexOf(`</${name}>`);
  assert.ok(open >= 0 && close > open, `no <${name}> block in the delivery: ${text.slice(0, 600)}`);
  return text.slice(open, close + `</${name}>`.length);
}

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

test("L57: twelve same-blocker refusals fold by cause and seven qualified_item_id successes fold by family", () => {
  const block = blockOf(composed(l57Batch()), "world-facts");
  const prose = proseLines(block);
  const address = addressLine(block);

  assert.equal(
    prose.length,
    4,
    `the batch is four statements: cut_weeds rejection family, cut_grass rejection family, cut_weeds success family ` +
      `and the one unique tile_target_absent anomaly: ${prose.join("\n")}`,
  );

  const cutWeedsBlocked = prose.filter((line) => line.startsWith("- cut_weeds 没做成 ×7。"));
  assert.equal(cutWeedsBlocked.length, 1, `the seven cut_weeds refusals are one statement: ${prose.join("\n")}`);
  assert.match(
    cutWeedsBlocked[0] ?? "",
    /^- cut_weeds 没做成 ×7。There is nowhere to stand beside \(63,24\): stone@46,9 holds the only free side/u,
    `the folded statement keeps the remedy once: ${String(cutWeedsBlocked[0])}`,
  );
  const cutGrassBlocked = prose.filter((line) => line.startsWith("- cut_grass 没做成 ×5。"));
  assert.equal(cutGrassBlocked.length, 1, `the five cut_grass refusals are one statement: ${prose.join("\n")}`);

  const successes = prose.filter((line) => line.startsWith("- cut_weeds 做成了 ×7"));
  assert.equal(
    successes.length,
    1,
    `qualified_item_id=(O)784 is the target weed kind, not a moved item, so seven cut_weeds successes fold: ${prose.join("\n")}`,
  );
  assert.equal(
    prose.some((line) => line.startsWith("- cut_weeds 做成了 ") && !line.includes("×7")),
    false,
    "no per-node succeeded cut_weeds line remains",
  );

  assert.ok(
    address.includes(
      `cut_weeds reasonCode=no_reachable_approach:63:24 ×7；tiles=${REFUSAL_TILES_CUT_WEEDS.join(" ")}` +
        "；target=63,24;actor=45,9;",
    ),
    `the folded refusal family keeps its code, count, every tile and one verbatim detail: ${address}`,
  );
  assert.ok(
    address.includes(
      `cut_grass reasonCode=no_reachable_approach:65:25 ×5；tiles=${REFUSAL_TILES_CUT_GRASS.join(" ")}` +
        "；target=65,25;actor=45,9;",
    ),
    `the other action's refusal family is separate and keeps its tiles: ${address}`,
  );
  assert.match(
    address,
    /cut_weeds reasonCode=weeds_cut ×7；[^；]*qualified_item_id=\(O\)784/u,
    `the folded success family keeps its code, count and one evidence line: ${address}`,
  );
  assert.ok(
    address.includes("cut_grass reasonCode=tile_target_absent；action=cut_grass;named_tile=63,23"),
    `a unique anomaly keeps its own verbatim address: ${address}`,
  );
  assert.ok(
    block.length < 4_500,
    `the L57 <world-facts> block shrinks from 15,969 characters after same-cause folding: measured ${String(block.length)}`,
  );
});

test("different refusal codes, blockers and non-tile details never share a folded statement", () => {
  const events: WorldFact[] = [];
  for (const tile of ["10,10", "10,11"])
    events.push(
      receipt(
        "till_soil",
        "rejected",
        `target=${tile};occupant=stone`,
        events.length,
        "soil_not_diggable:occupied:object",
      ),
    );
  for (const tile of ["10,12", "10,13"])
    events.push(
      receipt(
        "till_soil",
        "rejected",
        `target=${tile};occupant=water`,
        events.length,
        "soil_not_diggable:not_map_diggable",
      ),
    );
  for (const tile of ["46,9", "46,10"])
    events.push(
      receipt(
        "break_rock",
        "rejected",
        blockedApproachEvidence(tile, "rockSourceTargets", "stone@46,9"),
        events.length,
        `no_reachable_approach:${tile.replace(",", ":")}`,
      ),
    );
  for (const tile of ["55,15", "55,16"])
    events.push(
      receipt(
        "break_rock",
        "rejected",
        blockedApproachEvidence(tile, "rockSourceTargets", "weed@55,15"),
        events.length,
        `no_reachable_approach:${tile.replace(",", ":")}`,
      ),
    );
  for (const tile of ["20,10", "20,11"])
    events.push(
      receipt(
        "till_soil",
        "rejected",
        `target=${tile};occupant=chest`,
        events.length,
        "soil_not_diggable:occupied:object",
      ),
    );
  for (const tile of ["21,10", "21,11"])
    events.push(
      receipt(
        "till_soil",
        "rejected",
        `target=${tile};occupant=fence`,
        events.length,
        "soil_not_diggable:occupied:object",
      ),
    );

  const block = blockOf(composed(events), "world-facts");
  const prose = proseLines(block);
  const address = addressLine(block);

  assert.equal(
    prose.length,
    6,
    `six distinct causes stay six statements, never merged across code, blocker or non-tile detail: ${prose.join("\n")}`,
  );
  assert.equal(
    (prose.join("\n").match(/×2/gu) ?? []).length,
    6,
    `each distinct cause states its own exact count: ${prose.join("\n")}`,
  );
  assert.equal(
    prose.some((line) => line.includes("×4")),
    false,
    "no two distinct causes were folded into one ×4 statement",
  );
  assert.ok(address.includes("tiles=10,10 10,11"), `the occupied-object cause keeps its tiles: ${address}`);
  assert.ok(address.includes("tiles=10,12 10,13"), `the not-map-diggable cause keeps its tiles: ${address}`);
  assert.ok(address.includes("tiles=46,9 46,10"), `the stone blocker cause keeps its tiles: ${address}`);
  assert.ok(address.includes("tiles=55,15 55,16"), `the weed blocker cause keeps its tiles: ${address}`);
  assert.ok(address.includes("tiles=20,10 20,11"), `the chest occupant cause keeps its tiles: ${address}`);
  assert.ok(address.includes("tiles=21,10 21,11"), `the fence occupant cause keeps its tiles: ${address}`);
});

test("a non-succeeded family without a tile keeps each receipt on its own line", () => {
  const events = [
    receipt("till_soil", "rejected", "occupant=stone", 0, "soil_not_diggable:occupied:object"),
    receipt("till_soil", "rejected", "occupant=stone", 1, "soil_not_diggable:occupied:object"),
  ];
  const prose = proseLines(blockOf(composed(events), "world-facts"));
  assert.equal(prose.length, 2, `a refusal naming no tile has no tile list to fold into: ${prose.join("\n")}`);
  assert.equal(
    prose.some((line) => line.includes("×2")),
    false,
  );
});

test("named_tile coordinate receipts fold by cause while preserving the named tiles", () => {
  const events = [
    receipt(
      "cut_grass",
      "rejected",
      "action=cut_grass;named_tile=63,23;expected=grass;occupant=none;remedy=reobserve_the_target_family;chore=grassTargets",
      0,
      "tile_target_absent",
    ),
    receipt(
      "cut_grass",
      "rejected",
      "action=cut_grass;named_tile=64,23;expected=grass;occupant=none;remedy=reobserve_the_target_family;chore=grassTargets",
      1,
      "tile_target_absent",
    ),
  ];
  const block = blockOf(composed(events), "world-facts");
  const prose = proseLines(block);
  const address = addressLine(block);
  assert.equal(prose.length, 1, `two named_tile receipts of one cause are one statement: ${prose.join("\n")}`);
  assert.ok(
    (prose[0] ?? "").includes("×2"),
    `the folded named_tile family states its exact count: ${prose.join("\n")}`,
  );
  assert.ok(address.includes("tiles=63,23 64,23"), `both named tiles survive the fold: ${address}`);
});

test("a failed receipt that moved an item is never folded into a cause family", () => {
  const events = [
    receipt("pickup_item", "failed", "target=10,10;item=(O)472;slot=2", 0, "inventory_full"),
    receipt("pickup_item", "failed", "target=10,11;item=(O)472;slot=2", 1, "inventory_full"),
  ];
  const prose = proseLines(blockOf(composed(events), "world-facts"));
  assert.equal(prose.length, 2, `a moved item is a fact of its own even on a failure: ${prose.join("\n")}`);
  assert.equal(
    prose.some((line) => line.includes("×2")),
    false,
  );
});
