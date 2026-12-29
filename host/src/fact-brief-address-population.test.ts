import assert from "node:assert/strict";
import test from "node:test";

import type { WorldFact } from "./event-pump.js";
import { ADDRESSABLE_FACTS_HEAD, composeFactBrief } from "./fact-brief.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";

/**
 * THE ADDRESS LINE'S POPULATION, NOT ITS ENTRIES.
 *
 * <p>
 * MEASURED (`paired-verify-24`): one `<world-facts>` block carried a 4,987-character「可指代的字段」line. Every entry had
 * already been cut to its own ceiling (`EVIDENCE_CEILING_CHARS` 376, `model-field-budget.ts:104` - the `…[dropped:
 * stamina_after,stamina_delta+5]` in the run is that cut), so the cost was not one long entry: it was THIRTEEN entries of
 * the same family, each reprinting the Mod's whole water_crop evidence - `window=`, `stamina_before=`, `water_before=`,
 * `changed=` - for a step that had already succeeded.
 * </p>
 * <p>
 * THE FIELD BUDGET HAS NO POPULATION BUDGET, and that is the defect family this gate names: a bounded collection with no
 * drain (AGENTS.md, "Bounded collections have a drain"). The fixture is the run's own shape - thirteen watered tiles
 * carrying the Mod's real eighteen-field detail - fed through the real composer, so what is measured is what the model
 * reads.
 * </p>
 * <p>
 * WHAT MUST NOT BE LOST: every tile (a later step names one), the field vocabulary verbatim at least once (so the reader
 * still learns `slot=`/`target=` from a real entry), and every refused receipt VERBATIM - a refusal's address is what a
 * retry must copy, so it is never aggregated.
 * </p>
 */

const WATERED_TILES: readonly string[] = [
  "57,24",
  "57,25",
  "58,25",
  "58,24",
  "55,25",
  "56,26",
  "56,24",
  "59,24",
  "59,25",
  "60,25",
  "60,24",
  "61,24",
  "61,25",
];

/** One watered tile's evidence, in the Mod's own spelling and length (18 fields, under the 376-character ceiling). */
const waterEvidence = (tile: string): string => {
  const [x, y] = tile.split(",");
  return (
    `target=crop_${x}${y}ab12cd34;tile=${tile};location=Farm;tool_selected=watering_can;slot=2;` +
    `tool_before=axe;slot_before=0;before_watered=false;after_watered=true;water_before=40;water_after=39;` +
    `water_consumed=true;water_expected_cost=1;charge_requested=0;charge_applied=0;window=52,19:62,29;` +
    `tiles_changed=1;changed=${x}:${y};stamina_before=190;stamina_after=185;stamina_delta=-5`
  );
};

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
  timeOfDay: 620,
  dayOfMonth: 3,
  seasonIndex: 0,
  year: 1,
  weather: "rain",
  currentTool: "(T)WateringCan",
  currentToolSlot: 2,
  toolSlots: [],
  inventoryItemFacts: [],
  cropTargets: [],
  weedTargets: [],
  debrisTargets: [],
  rockSourceTargets: [],
} as unknown as Snapshot;

const batch = (): WorldFact[] => [
  ...WATERED_TILES.map((tile, index) =>
    fact({
      kind: "execution_receipt",
      eventId: `receipt_water_${String(index)}`,
      executionId: `exec_water_${String(index)}`,
      payload: {
        actionId: "water_crop",
        state: "succeeded",
        reasonCode: "crop_watered",
        evidence: { detail: waterEvidence(tile) },
      },
      gameTime: "1240",
    }),
  ),
  // Two refusals of the family that cost the run its task. Their addresses must survive verbatim.
  fact({
    kind: "execution_receipt",
    eventId: "receipt_soil_object",
    executionId: "exec_soil_object",
    payload: {
      actionId: "till_soil",
      state: "rejected",
      reasonCode: "soil_not_diggable:occupied:object",
      evidence: { detail: "target=42,17;occupant=chest" },
    },
    gameTime: "1240",
  }),
  fact({
    kind: "execution_receipt",
    eventId: "receipt_soil_map",
    executionId: "exec_soil_map",
    payload: {
      actionId: "till_soil",
      state: "rejected",
      reasonCode: "soil_not_diggable:not_map_diggable",
      evidence: { detail: "target=58,17" },
    },
    gameTime: "1240",
  }),
];

function composed(): string {
  return composeFactBrief({
    inputs: [],
    snapshot: { snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events: batch(),
    locale: "zh-CN",
  });
}

/** The `<world-facts>` block's address line, which is the population this gate measures. */
function addressLine(text: string): string {
  const head = text.indexOf(ADDRESSABLE_FACTS_HEAD);
  assert.ok(head >= 0, `no address line in the block: ${text.slice(0, 400)}`);
  return text.slice(head);
}

test("the address line states a repeated family once per family, not once per receipt", () => {
  const line = addressLine(composed());
  // THE LENGTH IS THE CLAIM, pinned as the number it is. Thirteen entries at their own 376-character ceiling is ~4,900
  // characters; the same thirteen tiles plus the vocabulary stated once is a fraction of that, and `<= 1_500` passed for
  // every length below the ceiling without ever saying which one the aggregation actually produced.
  assert.equal(
    line.length,
    680,
    `the address line is ${String(line.length)} characters for ${String(WATERED_TILES.length)} watered tiles; ` +
      `entries are bounded at 376 each but the population is not, so one family can spend the whole line: ${line.slice(0, 600)}`,
  );
});

test("every watered tile is still addressable after aggregation", () => {
  const text = composed();
  // Every tile that left the delivery, in one reading: the per-tile `ok` this replaces stopped at the first one.
  const lost = WATERED_TILES.filter((tile) => !text.includes(tile));
  assert.deepEqual(lost, [], `watered tiles left the delivery, so no later step can name them: ${lost.join(", ")}`);
});

test("the Mod's field vocabulary is still stated verbatim, at least once per family", () => {
  // The reader learns which fields a receipt carries from the delivery itself; an aggregation that printed only tiles
  // would leave `slot=`, `target=` and the rest undocumented for a family she has never seen before.
  const line = addressLine(composed());
  // The whole vocabulary at once: the per-field `ok` this replaces named the first field that went missing and stopped.
  const lost = ["target=crop_", "slot=2", "location=Farm", "tool_selected=watering_can"].filter(
    (field) => !line.includes(field),
  );
  assert.deepEqual(lost, [], `these fields are no longer spelled anywhere on the address line: ${lost.join(", ")}`);
});

test("a refused receipt's address stays verbatim, entry by entry", () => {
  // A refusal is what a retry copies. Aggregating two different refusal codes into one line would make the two
  // countermeasures (different, in both cases) share one address, so refusals are never aggregated.
  const line = addressLine(composed());
  // The four verbatim facts one refusal must keep, read as one set: each is what a retry copies.
  const lost = [
    "soil_not_diggable:occupied:object",
    "soil_not_diggable:not_map_diggable",
    "target=42,17",
    "target=58,17",
  ].filter((fact) => !line.includes(fact));
  assert.deepEqual(lost, [], `a refused receipt's address is no longer verbatim: ${lost.join(", ")}`);
});

test("the settlement count is exact, so a reader can tell thirteen from 'the first few'", () => {
  const line = addressLine(composed());
  assert.match(
    line,
    /13/u,
    `the family's own count must survive aggregation: a line of tiles with no count cannot say how much of the field ` +
      `the pass finished: ${line.slice(0, 600)}`,
  );
});
