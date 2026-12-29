import assert from "node:assert/strict";
import test from "node:test";

import type { WorldFact } from "./event-pump.js";
import { composeFactBrief } from "./fact-brief.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";
import { STARDEW_REFUSAL_VOCABULARY } from "./extensions/stardew/stardew-action-remedy.js";

/**
 * A SETTLEMENT'S PROOFS, BOUNDED BY POPULATION RATHER THAN BY ENTRY - the same defect the address line had
 * (`fact-brief-address-population.test.ts`), one block over.
 *
 * <p>
 * MEASURED (`paired-verify-24`, the 08:50 batch): one `<execution-result>` block was 10,721 characters, and 17 of its
 * pieces were `till_soil` proofs of ~600 characters each - every one printing the Mod's whole evidence
 * (`location=Farm;target=55,18;tool_selected=hoe;slot=1;...;stamina_before=260;stamina_after=258;window=50,13:60,23;
 * changed=55:18;...`) inside the SETTLEMENT'S SENTENCE. A `for_each` of twenty tiles therefore reaches the model as
 * twenty paragraphs, and the model pays for it on every turn the block is carried.
 * </p>
 * <p>
 * WHAT MUST SURVIVE: the settlement's own counts (`17/23 步做成了`), every tile the pass worked (a later step names one),
 * the verdict vocabulary verbatim once so a reader still learns what a proof looks like, and every FAILED node verbatim
 * with its hint and its remedy - a failure is what the next plan is written against.
 * </p>
 */

const WORKED_TILES: readonly string[] = Array.from({ length: 17 }, (_, index) => {
  const x = 54 + (index % 8);
  const y = 17 + Math.floor(index / 8);
  return `${String(x)},${String(y)}`;
});

/** One tilled tile's proof, in the Mod's own spelling and length (measured 598 characters in the run). */
const proofEvidence = (tile: string, index: number): string =>
  `location=Farm;target=${tile};tool_selected=hoe;slot=1;tool_before=axe;slot_before=0;before=none;after=HoeDirt;` +
  `charge_requested=0;charge_applied=0;window=50,13:60,23;tiles_changed=1;changed=${tile.replace(",", ":")};` +
  `stamina_before=${String(260 - index * 2)};stamina_after=${String(258 - index * 2)};stamina_delta=-2;` +
  `expected_stamina_cost=2;tool_restored=axe;steps=2`;

function fact(overrides: Partial<WorldFact> & Pick<WorldFact, "kind">): WorldFact {
  return Object.freeze({
    source: "stardew_mod",
    correlationId: overrides.kind,
    revision: 1205,
    payload: {},
    ...overrides,
  }) as WorldFact;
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
  timeOfDay: 850,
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

/** The run's own shape: 17 tilled tiles, 5 refusals, 1 more not listed. */
const settlement = (): WorldFact =>
  fact({
    kind: "world_fact",
    eventId: "program_settled_plan_1",
    semanticKind: "program_settled",
    payload: {
      total: 23,
      counts: { succeeded: 17 },
      nodes: [
        ...WORKED_TILES.map((tile, index) => ({
          actionId: "till_soil",
          state: "succeeded",
          postconditionVerification: `route_reentrant_terminal:state=Succeeded:request=0c355e43345c4c66adc068ffe6faf48${String(index)}:revision=51`,
          evidence: proofEvidence(tile, index),
        })),
        {
          actionId: "till_soil",
          state: "rejected",
          reasonCode: "soil_not_diggable:occupied:grass",
          hint: "草挡着，先割掉再锄",
        },
      ],
    },
    gameTime: "850",
  });

function composed(): string {
  return composeFactBrief({
    inputs: [],
    snapshot: { snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events: [settlement()],
    locale: "zh-CN",
    // THE GAME'S OWN TABLE, because that is what the composition hands the pump
    // (`attachRefusalVocabulary(STARDEW_REFUSAL_VOCABULARY)`). Without it the failed node reached this fixture as a
    // code and a hint with no countermeasure - 673 characters instead of 902 - and the test named "keeps its own hint
    // and its own remedy" was measuring a delivery that carried no remedy at all.
    refusalVocabulary: STARDEW_REFUSAL_VOCABULARY,
  });
}

function executionResult(text: string): string {
  const open = text.indexOf("<execution-result>");
  assert.ok(open >= 0, `no execution-result block: ${text.slice(0, 400)}`);
  return text.slice(open);
}

test("one settlement states a repeated proof family once, not once per worked tile", () => {
  const block = executionResult(composed());
  // The length IS the claim, pinned as the number it is: seventeen proofs at their measured ~600 characters is ~10,200,
  // and a bound of `<= 2_500` said nothing about which length below it the aggregation produced.
  assert.equal(
    block.length,
    902,
    `the execution-result block is ${String(block.length)} characters for ${String(WORKED_TILES.length)} worked tiles; ` +
      `the proof evidence is bounded per node nowhere and the node population is unbounded: ${block.slice(0, 500)}`,
  );
});

test("the settlement still says how much of it worked", () => {
  assert.match(executionResult(composed()), /17\/23 步做成了/u);
});

test("every worked tile is still named", () => {
  const block = executionResult(composed());
  const lost = WORKED_TILES.filter((tile) => !block.includes(tile));
  assert.deepEqual(
    lost,
    [],
    `worked tiles left the settlement, so no later step can be aimed at them: ${lost.join(", ")}`,
  );
});

test("the Mod's proof vocabulary is still stated verbatim once", () => {
  const block = executionResult(composed());
  const lost = [
    "location=Farm",
    "tool_selected=hoe",
    "after=HoeDirt",
    "route_reentrant_terminal:state=Succeeded",
  ].filter((field) => !block.includes(field));
  assert.deepEqual(lost, [], `these proof fields are no longer spelled anywhere in the settlement: ${lost.join(", ")}`);
});

test("a failed node keeps its own hint and its own remedy", () => {
  const block = executionResult(composed());
  assert.ok(block.includes("草挡着，先割掉再锄"), "the Mod's hint for the failed node left the settlement");
  assert.match(block, /soil_not_diggable:occupied:grass/u, "the failed node's code left the settlement");
  // THE COUNTERMEASURE IS THE HALF THE HINT DOES NOT SAY: the hint is the Mod's note about this tile, and the remedy is
  // the instruction `stardew-action-remedy.ts` owes the code. Asserting only the hint let the sentence leave the fixture's
  // delivery in silence when the vocabulary stopped being handed over.
  assert.match(
    block,
    /A grass stands on the tile the request named, and the hoe does not go through it\./u,
    `the remedy the code owes left the settlement: ${block}`,
  );
});
