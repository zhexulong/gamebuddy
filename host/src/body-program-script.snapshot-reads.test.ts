import assert from "node:assert/strict";
import test from "node:test";

import {
  type CompiledPlan,
  compilePlanScript,
  describeEmptyPlanHint,
  MAX_REPORTED_PLAN_SAMPLE_CHARS,
  planActionsFromRegistrations,
} from "./games/stardew/tools/body-program-script.js";
import { retainTileRead, retainTileReads, type StardewTileRead, type StardewTileWorkspace } from "./game-connection.js";
import type { ActionRegistration, Snapshot, TileAreaRow } from "./games/stardew/bridge/protocol.js";

/**
 * A SCRIPT THAT READ THE WORLD AND COMPOSED NOTHING IS ANSWERED WITH WHAT IT READ.
 *
 * <p>
 * MEASURED (`d9en`, line 30-32): the companion looped `snapshot.observed` behind `if (!t.occupantKind)` and wrote no call
 * at all, because an empty-ground tile answers `occupantKind: "none"` - truthy - and the guard was therefore false on
 * every tile. The compile refused `plan_script_empty_no_builder_call`, which says only that nothing was composed: it did
 * not say the read had happened, how many tiles it covered, or what one of them looked like. With nothing to correct, the
 * plan fell back to hand-copied coordinates, which is the defect this file pins.
 * </p>
 * <p>
 * WHAT IS ASSERTED, on both refusal codes that mean "you composed nothing": the collections the SCRIPT read with their
 * sizes, and ONE real first entry of the first of them - cut at the product's own `MAX_REPORTED_PLAN_SAMPLE_CHARS`, so the
 * answer can never carry a whole rectangle. Nothing here is per-action: the reflection is read off the `snapshot` the
 * script was handed, so it holds for any script and any family the Mod publishes.
 * </p>
 */
const REGISTRATIONS: readonly ActionRegistration[] = Object.freeze([
  Object.freeze({
    actionId: "cut_weeds",
    familyId: "fixture_family",
    identityVersion: 1,
    lifecycle: "published" as const,
    kind: "execution" as const,
    descriptor: Object.freeze({
      arguments: Object.freeze([
        Object.freeze({ name: "x", type: "integer" }),
        Object.freeze({ name: "y", type: "integer" }),
        // THE SLOT IS PART OF THE REAL DECLARATION (`cut_weeds(x,y,slot,expectedTargetId)` in the surface artifact),
        // and this registration is a copy of it: a tool action WITHOUT the argument its call must name is the false
        // affordance `equipFor` used to answer for. See `equipFor`'s `plan_script_equip_for_action_takes_no_slot`.
        Object.freeze({ name: "slot", type: "integer" }),
      ]),
      outputFacts: Object.freeze({}),
      resourceTemplate: Object.freeze({
        claims: Object.freeze([Object.freeze({ key: "tool:scythe", value: "AnyUpgrade" })]),
      }),
    }),
  }),
]);

const ACTIONS = planActionsFromRegistrations(REGISTRATIONS);

const BASE_SNAPSHOT: Snapshot = {
  revision: 11,
  location: "Farm",
  tile: { x: 30, y: 10 },
  discoveryRadius: 6,
  stamina: 100,
  health: 100,
  actionable: true,
  exhausted: false,
  capabilities: [],
  catalogRevision: 1,
  enabledActionIds: ["cut_weeds"],
  presentationLocale: "en-US",
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
};

/**
 * One row of an answered rectangle, in the fifteen facts the wire publishes for a tile.
 *
 * The row is the SHAPE THE MOD SENDS rather than a projection of it (`isTileAreaRow`'s closed set), because an `observed`
 * entry is that row plus two fields: a fixture narrowed to the facts this case reads would pass over a binding that drops
 * the rest.
 */
function tileAreaRow(x: number, y: number, occupantKind: string): TileAreaRow {
  const clear = occupantKind === "none";
  return Object.freeze({
    x,
    y,
    tillable: clear,
    occupant: clear ? "none" : "object",
    occupantKind,
    hoed: false,
    watered: false,
    crop: false,
    passable: clear,
    surface: "soil",
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    detail: null,
    observedAtRevision: 11,
  });
}

const STRIP = Object.freeze({ x: 30, y: 4, w: 3, h: 1 });

/** The session's workspace after one rectangle: the strip's tiles, through the PRODUCTION retention. */
function readOfStrip(
  rows: readonly TileAreaRow[] = [0, 1, 2].map((offset) => tileAreaRow(STRIP.x + offset, STRIP.y, "none")),
): StardewTileWorkspace {
  const retained: StardewTileRead | null = retainTileRead(
    Object.freeze({
      status: "answered" as const,
      detail: null,
      x: STRIP.x,
      y: STRIP.y,
      w: STRIP.w,
      h: STRIP.h,
      location: "Farm",
      revision: 11,
      areaLimit: 100,
      rows: Object.freeze(rows),
      omitted: 0,
    }),
    1,
    1_700_000_000_000,
  );
  assert.ok(retained !== null, "an answered rectangle is what the retention keeps");
  return retainTileReads(null, retained);
}

function compile(script: string, overrides: Partial<Snapshot> = {}, rows?: readonly TileAreaRow[]): CompiledPlan {
  return compilePlanScript(
    { script },
    {
      snapshot: { ...BASE_SNAPSHOT, ...overrides } as Snapshot,
      actions: ACTIONS,
      tileWorkspace: readOfStrip(rows),
    },
  );
}

function refusalOf(result: CompiledPlan): string {
  if (result.status !== "refused") assert.fail(`expected a refusal, received ${result.status}`);
  return result.reasonCode;
}

/**
 * The reading a refusal carries of what the script actually read, or `undefined` when the answer carries none.
 *
 * READ THROUGH A WIDENED SHAPE, and that is the point of the RED this case exists to take: written against the field
 * itself, the compiler would refuse to build the failing answer, and the defect would be pinned by a compile error instead
 * of by the empty refusal it really is.
 */
type PlanSnapshotReads = Readonly<{
  collections: readonly string[];
  collectionsCount: number;
  emptyReadings?: readonly string[];
  sample?: string;
}>;

function readsOf(result: CompiledPlan): PlanSnapshotReads | undefined {
  return (result as Readonly<{ snapshotReads?: PlanSnapshotReads }>).snapshotReads;
}

/** The `sample` line split into the entry it names and the JSON it carries, so the reading can be checked as data. */
function sampleOf(reads: PlanSnapshotReads): Readonly<{ entry: string; value: Readonly<Record<string, unknown>> }> {
  const sample = reads.sample;
  assert.ok(sample !== undefined, "the refusal carries one real entry of a collection the script read");
  const separator = sample.indexOf("=");
  assert.notEqual(separator, -1, `the sample names the entry it came from: ${sample}`);
  return Object.freeze({
    entry: sample.slice(0, separator),
    value: JSON.parse(sample.slice(separator + 1)) as Readonly<Record<string, unknown>>,
  });
}

test("a loop whose guard matched no tile is answered with the collection it read and one real tile of it", () => {
  // THE MEASURED SCRIPT: `!t.occupantKind` is false on every tile of the strip, because empty ground answers the word
  // `none` rather than an absence - so the loop composes nothing and the whole plan is refused.
  const trap = compile(
    "const strip = snapshot.observed;\nfor (const t of strip) { if (!t.occupantKind) builder.cut_weeds({ x: t.x, y: t.y, slot: 0 }); }",
  );
  assert.equal(refusalOf(trap), "plan_script_empty_no_builder_call", "the guard matched no tile, so no call was made");
  const reads = readsOf(trap);
  assert.ok(reads !== undefined, "the refusal says what the script read, not only that it composed nothing");
  assert.deepEqual(reads.collections, ["observed[3]"], "the collection the loop read, and how many tiles it covered");
  assert.equal(reads.collectionsCount, 1, "the population, so a bounded list never reads as the whole of it");
  const sample = sampleOf(reads);
  assert.equal(sample.entry, "observed[0]", "the sample is the FIRST entry of the collection the script read");
  // A REAL READING, not a shape sketch: the fields are the answered rectangle's own, plus the two the binding adds.
  assert.equal(sample.value.x, STRIP.x, "the sample is a tile of the strip this session read");
  assert.equal(sample.value.y, STRIP.y, "the sample is the strip's first tile");
  assert.equal(sample.value.occupantKind, "none", "and it carries the word the trap tested wrongly");
  assert.equal(sample.value.hoeDirt, false, "the guard field the other soil family spells, derived on the entry");
  assert.equal(sample.value.observedAtRevision, 11, "and the revision the reading was taken at");
  assert.equal(sample.value.observedAtMs, 1_700_000_000_000, "with the clock it was recorded at");
  assert.ok(
    (reads.sample ?? "").length <= MAX_REPORTED_PLAN_SAMPLE_CHARS + "observed[0]=".length + 1,
    "the sample is cut at the product's own bound rather than trusted to stay small",
  );
});

test("a script whose calls added no step is answered with what it read as well", () => {
  // The other empty code: the builder WAS called and the call had nothing to do (`equipFor` answered a slot), so the
  // count alone already says something - and what the script read is the other half of the correction.
  const slotAnswered = compile(
    "const strip = snapshot.observed;\nconst tiles = strip.length;\nbuilder.equipFor('cut_weeds');",
    { toolSlots: [{ slot: 3, label: "(W)47", upgradeLevel: 0, category: "scythe" }] },
  );
  assert.equal(refusalOf(slotAnswered), "plan_script_empty_no_node_added:1", "one call, and no step came of it");
  const reads = readsOf(slotAnswered);
  assert.ok(reads !== undefined, "the second empty code answers with what the script read too");
  assert.deepEqual(reads.collections, ["observed[3]"]);
  assert.equal(sampleOf(reads).value.occupantKind, "none");
});

test("a script that read nothing says so, and a refusal that names a call carries no reading at all", () => {
  // THE THREE ZEROES, per refusal: a script that never touched `snapshot` composed nothing and READ nothing, which is a
  // different correction from a loop that ran over three tiles and matched none of them.
  const untouched = compile("const nothing = 1;");
  assert.equal(refusalOf(untouched), "plan_script_empty_no_builder_call");
  assert.deepEqual(
    readsOf(untouched),
    { collections: [], collectionsCount: 0 },
    "nothing was read, and the answer states that rather than staying silent",
  );
  // AND IT IS THOSE TWO CODES ONLY: a refusal that names a call, a throw or an unusable script is answered by that name,
  // so nothing has to read a reading that could not add anything to it.
  assert.equal(readsOf(compile("   ")), undefined, "an empty script was never run, so it read nothing");
  assert.equal(
    readsOf(compile("throw new Error('nope');")),
    undefined,
    "a throw carries the engine's own words instead",
  );
  assert.equal(
    readsOf(compile("builder.rmove_to_tile({ x: 30, y: 4 });")),
    undefined,
    "a misspelled action is named with the vocabulary that exists, not with a reading",
  );
});

test("a reading longer than the bound is cut rather than answered whole", () => {
  // A tile's `detail` is the Mod's prose and carries no bound, so the sample is bounded by this side: the shape still
  // reaches the reader, and the answer cannot be spent carrying one long detail instead of the correction.
  const long = Object.freeze({ ...tileAreaRow(STRIP.x, STRIP.y, "none"), detail: "x".repeat(600) });
  const reads = readsOf(compile("const strip = snapshot.observed;", {}, [long]));
  assert.ok(reads?.sample !== undefined, "the refusal still carries its one real reading");
  assert.equal(
    reads.sample.length,
    MAX_REPORTED_PLAN_SAMPLE_CHARS + "observed[0]=".length + 1,
    "the sample is the bound plus the entry it names and the mark that it was cut",
  );
  assert.ok(reads.sample.endsWith("…"), `a cut sample says so instead of ending mid-fact: ${reads.sample.slice(-8)}`);
  assert.ok(
    reads.sample.includes('"occupantKind":"none"'),
    "and the fields a correction is written from survive the cut",
  );
});

test("a_script_that_guarded_on_an_empty_list_is_told_the_list_was_empty", () => {
  // MEASURED `multiplayer-loop-cf5a22e4`: the script read `mineEntranceTargets` and `itemTargets`, both empty, so the `if`
  // guarding the only builder call never ran, and the refusal said `plan_script_empty_no_builder_call` - a symptom. She
  // re-submitted the same shape. The empty readings are the cause, and they are named now.
  const guarded = compile(
    "const targets = snapshot.itemTargets;\nif (targets.length > 0) builder.pickup_item({ x: targets[0].x, y: targets[0].y });",
    { itemTargets: [] } as Partial<Snapshot>,
  );
  assert.equal(refusalOf(guarded), "plan_script_empty_no_builder_call", "no call was made, so nothing was composed");
  const reads = readsOf(guarded);
  assert.ok(reads !== undefined, "and the refusal still says what the script read");
  assert.deepEqual(reads.collections, ["itemTargets[0]"], "the collection, with its count of zero");
  assert.deepEqual(
    reads.emptyReadings,
    ["itemTargets"],
    "and that the reading was empty, which is why the guard failed",
  );
  // A script whose reads were NOT empty must not carry the field: it would say "your guard was empty" about a guard that ran.
  const notEmpty = compile(
    "const strip = snapshot.observed;\nbuilder.cut_weeds({ x: strip[0].x, y: strip[0].y, slot: 0 });",
  );
  const readsOfNotEmpty = readsOf(notEmpty);
  assert.equal(readsOfNotEmpty?.emptyReadings, undefined, "no empty reading, no claim about one");
});

test("an_empty_plan_that_read_populated_collections_says_the_guard_was_false", () => {
  // `multiplayer-loop-73b4a9ec`: eight refusals for adding no node, every one after reading `weedTargets[16]` and friends -
  // so the loop ran and its guard said false. That is a different mistake from "the world had nothing", and both arrived as
  // one code. The sentence names the fields to compare; it does not guess which predicate failed, because the compiler does
  // not record that and a guess would be the same defect one layer up.
  const populated = describeEmptyPlanHint({
    collections: ["weedTargets[16]", "grassTargets[8]", "debrisTargets[0]"],
    collectionsCount: 3,
    emptyReadings: ["debrisTargets"],
    sample: 'weedTargets[0]={"x":47,"y":14,"kind":"weed"}',
  });
  assert.ok(populated !== null);
  assert.match(populated, /weedTargets\[16\], grassTargets\[8\]/u, "it names the collections that HAD entries");
  assert.doesNotMatch(populated, /debrisTargets\[0\]/u, "and not the empty one as if it were evidence");
  assert.match(populated, /\(debrisTargets really were empty\)/u, "it still says which ones were empty");
  assert.match(populated, /Compare the field names on the sample entry/u, "and what to do about it");
  // Every read empty and no alternative non-empty snapshot collections: the world really had nothing, so no hint is added.
  assert.equal(
    describeEmptyPlanHint({ collections: ["debrisTargets[0]"], collectionsCount: 1, emptyReadings: ["debrisTargets"] }),
    null,
  );
  // Every read collection was empty, WHILE the live snapshot had non-empty target collections elsewhere (measured on `twig` vs `debrisTargets`).
  const emptyWithOtherTargets = compile(
    "for (const d of (snapshot.debrisTargets || [])) { builder.sweep_scythe({ x: d.x, y: d.y }); }",
    {
      debrisTargets: [],
      worldObjectTargets: [
        {
          targetId: "placed_item_1",
          kind: "placed_object",
          location: "Farm",
          x: 52,
          y: 15,
          slot: 0,
          qualifiedItemId: "(O)294",
          displayName: "Twig",
          rotation: null,
          rotations: null,
        },
      ],
    } as Partial<Snapshot>,
  );
  assert.equal(refusalOf(emptyWithOtherTargets), "plan_script_empty_no_builder_call");
  const hintWithOtherTargets = describeEmptyPlanHint(readsOf(emptyWithOtherTargets));
  assert.ok(hintWithOtherTargets !== null, "empty reads alongside populated snapshot collections must emit a hint");
  assert.match(hintWithOtherTargets, /0 is the count, not index 0/u);
  assert.match(hintWithOtherTargets, /worldObjectTargets\[1\]/u);
  assert.equal(describeEmptyPlanHint(undefined), null, "no reads at all is not a reading about a guard");
});
