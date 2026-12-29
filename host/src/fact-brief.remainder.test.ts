import assert from "node:assert/strict";
import test from "node:test";

import type { WorldFact } from "./event-pump.js";
import { composeFactBrief } from "./fact-brief.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";

/**
 * `a_settlement_states_what_it_proved_where_it_cannot_measure:<program>` - the remainder answer's third value, with the
 * coordinates the settlement itself proved.
 *
 * <p>
 * THE DEFECT, MEASURED. `multiplayer-loop-dd3a784b` cleared six weeds two tiles outside the six-tile radius the ambient
 * observation reaches, and the answer it got was `剩下的：未测（这一回合的观察里没有杂草）` - honest about what it could not
 * count, and a dead end: the six tiles the settlement had just cleared were dropped because the REMAINDER could not be
 * measured. The next plan was then written from a world nobody had described.
 * </p>
 *
 * <p>
 * WHAT THIS FILE PINS. The cannot-measure word stays (it is a different fact from "none left"), and the settlement's own
 * proof travels beside it: which tiles it worked, nearest first. Nothing here knows what a weed or a farm is - the family
 * comes from the node's own `chore` field and the tiles from the node's own `tile`, so a family added tomorrow is answered
 * the same way.
 * </p>
 */

function fact(overrides: Partial<WorldFact> & Pick<WorldFact, "kind">): WorldFact {
  return Object.freeze({
    source: "stardew_mod",
    correlationId: overrides.kind,
    revision: 1205,
    payload: {},
    ...overrides,
  }) as WorldFact;
}

/** The world as this turn observed it: the actor at the house, and NO weeds inside the radius it carried. */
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
  weather: "sunny",
  toolSlots: [],
  inventoryItemFacts: [],
  // The family the plan worked is NOT in this reading: the weeds it cut were past the radius, so the observation carries
  // no `weedTargets` at all - which is the shape that produced `未测`.
} as unknown as Snapshot;

/** Six weeds cut two screens away from where she stands, every one of them proved by its own node row. */
const FAR_TILES: readonly Readonly<{ x: number; y: number }>[] = Object.freeze([
  { x: 46, y: 17 },
  { x: 47, y: 17 },
  { x: 48, y: 17 },
  { x: 49, y: 17 },
  { x: 50, y: 17 },
  { x: 51, y: 17 },
]);

function settlement(): WorldFact {
  return fact({
    kind: "world_fact",
    eventId: "program_settled_plan_far",
    semanticKind: "program_settled",
    payload: {
      total: FAR_TILES.length,
      counts: { succeeded: FAR_TILES.length },
      nodes: FAR_TILES.map((tile, index) => ({
        nodeId: `n${String(index + 1).padStart(2, "0")}`,
        actionId: "cut_weeds",
        state: "succeeded",
        tile,
        evidence: `weeds_cut;tile=${String(tile.x)},${String(tile.y)};count=1;chore=weedTargets`,
        chore: "weedTargets",
      })),
    },
    gameTime: "850",
  });
}

function composed(events: readonly WorldFact[], snapshot: Snapshot | undefined): string {
  return composeFactBrief({
    inputs: [],
    snapshot: snapshot === undefined ? undefined : { snapshot, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events,
    locale: "zh-CN",
  });
}

function remainderOf(text: string): string {
  const at = text.indexOf("剩下的：");
  assert.ok(at >= 0, `no remainder sentence in the answer: ${text.slice(0, 400)}`);
  return text.slice(at);
}

test("a_settlement_states_what_it_proved_where_it_cannot_measure: an unmeasurable family names the tiles it cleared", () => {
  const remainder = remainderOf(composed([settlement()], world));
  assert.match(remainder, /未测/u, "the remainder could not be counted, and that word is what says so");
  assert.match(
    remainder,
    /杂草/u,
    "the family it could not measure is named, in the one vocabulary the world block uses",
  );
  assert.match(
    remainder,
    /\(46,17\)/u,
    `the tiles the settlement PROVED it worked must survive the unmeasurable remainder, got ${JSON.stringify(remainder)}`,
  );
  assert.match(remainder, /\(51,17\)/u, "and every one of them, up to the family's own bound");
  assert.doesNotMatch(
    remainder,
    /没剩/u,
    "a family this reading does not carry is not a family with nothing left - those are different facts",
  );
});

test("a_settlement_states_what_it_proved_where_it_cannot_measure: no reading at all still says why, and claims nothing", () => {
  const remainder = remainderOf(composed([settlement()], undefined));
  assert.match(remainder, /未测/u);
  assert.match(
    remainder,
    /这一回合没有世界观察/u,
    "the reason is the missing observation, not a guess about the field",
  );
  assert.doesNotMatch(remainder, /没剩/u);
});

test("a_settlement_states_what_it_proved_where_it_cannot_measure: steps a bail-out cancelled read as not started", () => {
  // The same-cause bail-out stops the plan and the Mod settles everything behind it `cancelled` with no code at all. Those
  // steps were never attempted, so the delivery may not report them as steps that failed.
  const cancelled = fact({
    kind: "world_fact",
    eventId: "program_settled_plan_bailed",
    semanticKind: "program_settled",
    payload: {
      total: 3,
      counts: { succeeded: 1, cancelled: 2 },
      nodes: [
        {
          nodeId: "n01",
          actionId: "cut_weeds",
          state: "succeeded",
          tile: { x: 46, y: 17 },
          chore: "weedTargets",
          evidence: "weeds_cut;chore=weedTargets",
        },
        { nodeId: "n02", actionId: "cut_weeds", state: "cancelled", tile: { x: 47, y: 17 } },
        { nodeId: "n03", actionId: "cut_weeds", state: "cancelled", tile: { x: 48, y: 17 } },
      ],
    },
    gameTime: "850",
  });
  const text = composed([cancelled], world);
  const line = text.slice(text.indexOf("<execution-result>"));
  assert.match(line, /没开始/u, "cancelled-before-running steps are named as not started");
  assert.match(line, /\(47,17\)/u, "with their own coordinates, which is what the next plan is written from");
  assert.doesNotMatch(line, /没做成/u, "a step that never ran did not fail, and the delivery may not say it did");
});
