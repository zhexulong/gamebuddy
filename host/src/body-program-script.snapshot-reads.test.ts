import assert from "node:assert/strict";
import test from "node:test";

import {
  type CompiledPlan,
  compilePlanScript,
  describeEmptyPlanHint,
  MAX_REPORTED_PLAN_SAMPLE_CHARS,
  planActionsFromRegistrations,
  type PublishedPlanAction,
} from "./extensions/stardew/tools/body-program-script.js";
import { retainTileRead, retainTileReads, type StardewTileRead, type StardewTileWorkspace } from "./game-connection.js";
import type { ActionRegistration, Snapshot, TileAreaRow } from "./extensions/stardew/bridge/protocol.js";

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
  /** One entry per name the script read, and what the snapshot published for it. */
  families?: readonly Readonly<{
    family: string;
    published: boolean;
    rows: number;
    inside?: number;
    outside?: number;
    extent?: string;
  }>[];
  /** The tile region the script's own comparisons name, spelled `x<low>..<high>,y<low>..<high>`. */
  region?: string;
  /** The names the script read that no snapshot publishes at all: a typo, refused by name. */
  unpublishedFamilies?: readonly string[];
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
    { itemTargets: [] },
  );
  assert.equal(
    refusalOf(guarded),
    "plan_script_empty_no_builder_call:rows=itemTargets:0",
    "no call was made, so nothing was composed - and the code says the family she read had no rows",
  );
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
    },
  );
  assert.equal(refusalOf(emptyWithOtherTargets), "plan_script_empty_no_builder_call:rows=debrisTargets:0");
  const hintWithOtherTargets = describeEmptyPlanHint(readsOf(emptyWithOtherTargets));
  assert.ok(hintWithOtherTargets !== null, "empty reads alongside populated snapshot collections must emit a hint");
  assert.match(hintWithOtherTargets, /0 is the count, not index 0/u);
  assert.match(hintWithOtherTargets, /worldObjectTargets\[1\]/u);
  assert.equal(describeEmptyPlanHint(undefined), null, "no reads at all is not a reading about a guard");
});

/**
 * THE ROUND-27 SCRIPT, VERBATIM, AND WHAT AN EMPTY PLAN OWES IT.
 *
 * <p>
 * MEASURED (`multiplayer-loop-cf23f2ae`, round 27): every slice of that run passed, so what follows is friction and
 * nothing else. She wrote one guard and six loops over the families her own map drawing needed, and every loop ran zero
 * times. The answer was `planStatus refused · acceptedSteps [] · dropped [] · rejected []` plus ONE sample row -
 * `weedTargets[0]={x:45,y:8}` - which is OUTSIDE the box her own predicate names (`x51..53, y17..36`). So the answer was
 * silent about five of the six names, and its one piece of evidence was beside the point.
 * </p>
 * <p>
 * Two facts were unknowable from that answer and both are the script's own words:
 * </p>
 * <ul>
 * <li>WHICH NAMES THE SNAPSHOT PUBLISHES AT ALL. A family the wire never publishes answers `undefined`, so
 * `snapshot.<name> ?? []` is a silent zero-iteration loop - and a family the wire publishes but this snapshot omitted is
 * a real "there is none here". The two corrections differ, so the names do too.</li>
 * <li>HOW MANY ROWS FALL INSIDE THE BOX HER SCRIPT NAMES, versus outside it. "How many rows were there" is not that
 * fact: four rows, none in the box, is a different repair from four rows, four on the wrong side of the map.</li>
 * </ul>
 */
const HER_ROUND_27_SCRIPT = `function inBox(t){return t.x>=51&&t.x<=53&&t.y>=17&&t.y<=36;}
for (const t of (snapshot.weedTargets??[]))        { if(inBox(t)) builder.cut_weeds({x:t.x,y:t.y}); }
for (const t of (snapshot.grassTargets??[]))       { if(inBox(t)) builder.cut_grass({x:t.x,y:t.y}); }
for (const t of (snapshot.debrisTargets??[]))      { if(inBox(t)) builder.break_resource_clump({x:t.x,y:t.y}); }
for (const t of (snapshot.rockSourceTargets??[]))  { if(inBox(t)) builder.break_rock({x:t.x,y:t.y}); }
for (const t of (snapshot.treeChopSourceTargets??[])) { if(inBox(t)) builder.chop_tree({x:t.x,y:t.y}); }
for (const t of (snapshot.treeSaplingTargets??[])) { if(inBox(t)) builder.chop_tree({x:t.x,y:t.y}); }`;

/**
 * The six actions her script names, each declaring the two arguments her calls supply.
 *
 * The fixture is the declaration her calls were written against, not the whole surface: `cut_weeds` on the real surface
 * also demands `slot` and `expectedTargetId`, and pinning this case to those would make it a case about arguments rather
 * than about the six loops that ran zero times.
 */
const HER_ACTIONS: readonly PublishedPlanAction[] = planActionsFromRegistrations(
  ["cut_weeds", "cut_grass", "break_resource_clump", "break_rock", "chop_tree"].map((actionId) =>
    Object.freeze({
      actionId,
      familyId: "fixture_family",
      identityVersion: 1,
      lifecycle: "published" as const,
      kind: "execution" as const,
      descriptor: Object.freeze({
        arguments: Object.freeze([
          Object.freeze({ name: "x", type: "integer" }),
          Object.freeze({ name: "y", type: "integer" }),
        ]),
        outputFacts: Object.freeze({}),
      }),
    }),
  ),
);

/** One target row of a tile family: the tile, plus any extra field the case reads. */
function familyRow(x: number, y: number, extra: Readonly<Record<string, unknown>> = {}) {
  return Object.freeze({ targetId: `target_${String(x)}_${String(y)}`, location: "Farm", x, y, ...extra });
}

function compileHerScript(
  script: string,
  overrides: Readonly<Record<string, unknown>>,
  tileWorkspace: StardewTileWorkspace | null = null,
): CompiledPlan {
  return compilePlanScript(
    { script },
    { snapshot: { ...BASE_SNAPSHOT, ...overrides } as unknown as Snapshot, actions: HER_ACTIONS, tileWorkspace },
  );
}

/** The reading a family entry carries, by the name her script used, or a failure naming the names that were read. */
function familyOf(reads: PlanSnapshotReads, family: string) {
  const entry = (reads.families ?? []).find((candidate) => candidate.family === family);
  assert.ok(
    entry !== undefined,
    `${family} was read by her script, so the answer names it: ${JSON.stringify(reads.families ?? [])}`,
  );
  return entry;
}

test("a_family_name_no_snapshot_publishes_is_named_rather_than_looped_over_silently", () => {
  // THE NAME IS THE DEFECT: `debrisTarget` is not a key the wire publishes, so `?? []` turned a typo into six silent
  // no-iterations. The published name beside it is the control - the same shape, one character apart, a real family.
  const typo = compileHerScript(
    "for (const d of (snapshot.debrisTarget ?? [])) { builder.break_resource_clump({ x: d.x, y: d.y }); }",
    { debrisTargets: [] },
  );
  assert.equal(
    refusalOf(typo),
    "plan_script_unknown_family:debrisTarget",
    "an unpublished family name is its own named refusal, never an empty loop",
  );
  const reads = readsOf(typo);
  assert.ok(reads !== undefined, "the refusal still says what the script read");
  assert.deepEqual(reads.unpublishedFamilies, ["debrisTarget"], "and names the name it could not find");
  assert.deepEqual(
    familyOf(reads, "debrisTarget"),
    { family: "debrisTarget", published: false, rows: 0 },
    "a name no snapshot publishes has no rows to count, and the entry says `published: false` rather than zero rows",
  );

  // THE SAME SCRIPT WITH THE PUBLISHED NAME is the other answer: the family exists and this snapshot published no rows
  // for it, which is a fact about the world rather than a name to correct.
  const published = compileHerScript(
    "for (const d of (snapshot.debrisTargets ?? [])) { builder.break_resource_clump({ x: d.x, y: d.y }); }",
    { debrisTargets: [] },
  );
  assert.equal(
    refusalOf(published),
    "plan_script_empty_no_builder_call:rows=debrisTargets:0",
    "the published name keeps the empty-plan code, and the code says the family had no rows",
  );
  const publishedReads = readsOf(published);
  assert.equal(publishedReads?.unpublishedFamilies, undefined, "nothing unpublished was read, so nothing is named");
  assert.deepEqual(
    familyOf(publishedReads!, "debrisTargets"),
    { family: "debrisTargets", published: true, rows: 0 },
    "the family is published, and the snapshot answered it with no rows",
  );
  // AND A FAMILY THE SNAPSHOT SIMPLY OMITTED IS STILL PUBLISHED: the wire's key set is the authority, not the keys this
  // one frame happens to carry - an omitted family is a zero, not a typo.
  const omitted = compileHerScript(
    "for (const t of (snapshot.rockSourceTargets ?? [])) { builder.break_rock({ x: t.x, y: t.y }); }",
    {},
  );
  assert.equal(refusalOf(omitted), "plan_script_empty_no_builder_call:rows=rockSourceTargets:0");
  assert.deepEqual(familyOf(readsOf(omitted)!, "rockSourceTargets"), {
    family: "rockSourceTargets",
    published: true,
    rows: 0,
  });
});

test("her_round_27_script_is_told_which_of_its_six_families_had_rows_outside_its_own_box", () => {
  // HER MAP DRAWING, AS THE SNAPSHOT ANSWERED IT: one weed at `(45,8)` and nothing else this frame published.
  const measured = compileHerScript(
    HER_ROUND_27_SCRIPT,
    {
      weedTargets: [familyRow(45, 8, { health: 1 })],
      grassTargets: [] as Snapshot["grassTargets"],
    },
    readOfStrip(),
  );
  assert.equal(
    refusalOf(measured),
    "plan_script_empty_no_builder_call:rows=weedTargets:1,grassTargets:0,debrisTargets:0,rockSourceTargets:0,treeChopSourceTargets:0,treeSaplingTargets:0",
    "six loops ran, and none of them called",
  );
  const reads = readsOf(measured);
  assert.ok(reads !== undefined);
  // THE SIX NAMES SHE WROTE, each with the only fact that decides what to do next: did the name exist, and did any of its
  // rows fall in the region her own predicate names.
  assert.equal(reads.region, "x51..53,y17..36", "the box is read from her own comparisons, and it is printed");
  const weed = familyOf(reads, "weedTargets");
  assert.deepEqual(weed, {
    family: "weedTargets",
    published: true,
    rows: 1,
    inside: 0,
    outside: 1,
    extent: "x45..45,y8..8",
  });
  assert.deepEqual(
    familyOf(reads, "grassTargets"),
    { family: "grassTargets", published: true, rows: 0 },
    "a published family with no rows says zero rather than being left out",
  );
  // EVERY ONE OF THE SIX IS NAMED, not only the one that had a row: five silent no-iterations is the defect's own shape.
  assert.deepEqual(
    (reads.families ?? []).map((entry) => entry.family),
    [
      "weedTargets",
      "grassTargets",
      "debrisTargets",
      "rockSourceTargets",
      "treeChopSourceTargets",
      "treeSaplingTargets",
    ],
  );
  // THE SAMPLE ROW WAS THE ROUND-27 DEFECT: `weedTargets[0]={x:45,y:8}` is outside her box, so it answered a question she
  // did not ask. The aid is kept only when it is inside the region the script selected.
  assert.equal(reads.sample, undefined, "no row of any family fell inside her box, so no sample row is offered");
  const hint = describeEmptyPlanHint(reads);
  assert.ok(hint !== null, "an empty plan still owes her the sentence that says why");
  assert.match(hint, /x51\.\.53,y17\.\.36/u, "the sentence names the region her own predicate named");
  assert.match(
    hint,
    /weedTargets 1 row, 0 inside, 1 outside/u,
    `the sentence states the in/out split rather than a bare count: ${hint}`,
  );
  assert.match(hint, /grassTargets no rows/u, "and a family that published none is named as such");
});

/**
 * A FAMILY THAT NEVER REACHED THE BOX IS NOT A BOX WITH NOTHING IN IT.
 *
 * <p>
 * MEASURED (`multiplayer-loop-1d1b05d0`, 12 refusals, and `multiplayer-loop-c0483a92`, 16): she wrapped a six-radius
 * family - `weedTargets`, `debrisTargets`, the clump and tree families - in a rectangle drawn past that radius, so every
 * loop ran over rows that were real and none of them inside her box. The refusal named `rows=<family>:<n>` and the hint
 * named the in/out split, and neither said the thing that decides the next move: a target family is published only for
 * the tiles its own discovery radius reaches, so it does not COVER a box beyond that radius. "This family has nothing" and
 * "this family was never about this box" are different facts, and the second one's repair is not to re-read the family or
 * to widen a filter - it is to iterate the rectangle read, which is the only reading that holds a tile outside every
 * family's radius.
 * </p>
 * <p>
 * WHAT THE TWO READINGS MUST STAY APART ON, both from this one answer: `weedTargets` published a row and it fell outside
 * the box (so the family does not reach the box), and `grassTargets` published none at all (so the family has nothing) -
 * and the same sentence names `snapshot.observed`, with its own tile count, as what a box plan iterates. The step each
 * tile admits is read from its `occupantKind`, so the relation is one clause and not a list of verbs.
 * </p>
 */
test("a_box_past_a_family's_radius_is_told_which_family_never_covered_it_and_to_iterate_the_rectangle", () => {
  // The same six-family loop and the same single weed at `(45,8)` the round-27 answer measured, plus the ONE thing that
  // answer was missing: a rectangle this session had read (`compile` retains a 3x1 strip at `30,4`), so `snapshot.observed`
  // exists and can be named.
  const measured = compileHerScript(
    HER_ROUND_27_SCRIPT,
    {
      weedTargets: [familyRow(45, 8, { health: 1 })],
      grassTargets: [] as Snapshot["grassTargets"],
    },
    readOfStrip(),
  );
  assert.equal(
    refusalOf(measured),
    "plan_script_empty_no_builder_call:rows=weedTargets:1,grassTargets:0,debrisTargets:0,rockSourceTargets:0,treeChopSourceTargets:0,treeSaplingTargets:0",
  );
  const hint = describeEmptyPlanHint(readsOf(measured)) ?? "";
  assert.notEqual(hint, "", "an empty plan owes her the sentence that says why");
  // THE FAMILY THAT NEVER REACHED THE BOX, named as such - not as a count she has to interpret.
  assert.match(
    hint,
    /weedTargets[^.]*none inside x51\.\.53,y17\.\.36[^.]*does not cover/u,
    `the family whose only row fell outside her box is named as a family that does not reach it: ${hint}`,
  );
  // AND A FAMILY WITH NOTHING IS STILL ITS OWN FACT: the two must not be folded into one sentence.
  assert.match(hint, /grassTargets no rows/u, `a family that published nothing still says so: ${hint}`);
  // THE REPAIR: the rectangle read, with the count this session really holds (3 tiles, and no family covers them).
  assert.match(
    hint,
    /`snapshot\.observed` \(3 tiles/u,
    `and the repair is the rectangle read, named with its own tile count: ${hint}`,
  );
  // THE STEP EACH TILE ADMITS, from the tile's own `occupantKind`, written once rather than as a list of verbs.
  assert.match(hint, /twig -> clear_twig/u, `the relation between an occupant and its verb is stated: ${hint}`);
  assert.match(hint, /weed -> cut_weeds/u, `and it is the relation, not one worked example: ${hint}`);
  // NOT A SENTENCE PER FAMILY: five of her six loops had no rows at all, and the hint names the box's families ONCE.
  assert.equal(
    hint.match(/does not cover/gu)?.length,
    1,
    `the relation is one sentence about the families, not one clause per family: ${hint}`,
  );
});

/**
 * ROUND 28, THE BAREST ANSWER OF ALL: EVERY NAME SHE READ WAS PUBLISHED, SO THE CODE SAID NOTHING AT ALL.
 *
 * <p>
 * MEASURED (`multiplayer-loop-8c2aa04d`, round 28, day 1 - 58 of 60 and every slice otherwise fine): she submitted a plan
 * whose script read six families and composed nothing, and the refusal she read was the code and nothing else:
 * `plan_script_empty_no_builder_call`. The unknown-family spelling named the names a snapshot does not publish, and all
 * six of hers existed, so the answer was silent about every one of them - and "the world was empty" is exactly what a
 * bare code looks like from her side of it.
 * </p>
 * <p>
 * THE THREE SITUATIONS NEED THREE DIFFERENT FIXES, so the code states which one each name she read is in: a name no
 * snapshot publishes is still its own refusal (`plan_script_unknown_family:<name>`); a published family the snapshot
 * answered with zero rows says `=0`, which is the world (there is none here); and a published family that HAD rows says
 * how many, which is her own predicate, box or field test excluding them. The counts are the snapshot's - the same arrays
 * the compiler handed her script - so a name the snapshot does not publish is never counted as `=0`, which would be the
 * first situation spelled as the second.
 * </p>
 * <p>
 * AND THE BARE CODE IS STILL THE WHOLE ANSWER WHEN EVERY NAME SHE READ HAD ROWS: the emptiness is then her predicate's
 * and not the world's, and a count there would answer a question she did not ask.
 * </p>
 */
test("an_empty_plan_names_the_row_count_of_every_family_its_script_read", () => {
  // HER SIX LOOPS AS THE SNAPSHOT ANSWERED THEM: one weed, no grass, and four families this frame published nothing for.
  const measured = compileHerScript(
    HER_ROUND_27_SCRIPT,
    {
      weedTargets: [familyRow(45, 8, { health: 1 })],
      grassTargets: [] as Snapshot["grassTargets"],
    },
    readOfStrip(),
  );
  const code = refusalOf(measured);
  assert.equal(
    code,
    "plan_script_empty_no_builder_call:" +
      "rows=weedTargets:1,grassTargets:0,debrisTargets:0,rockSourceTargets:0,treeChopSourceTargets:0,treeSaplingTargets:0",
    "the code names every family she read, with the rows the snapshot answered each of them",
  );
  // THE NUMBERS ARE THE SNAPSHOT'S OWN, cross-checked against the family list the same answer carries: one reading of one
  // fact, so the code cannot count rows the answer beside it reports differently.
  const reads = readsOf(measured);
  assert.ok(reads !== undefined);
  for (const family of reads.families ?? [])
    assert.ok(
      code.includes(`${family.family}:${String(family.rows)}`),
      `${family.family} is named with the ${String(family.rows)} rows the snapshot answered: ${code}`,
    );

  // EVERY NAME SHE READ HAD ROWS, and her own box excluded both families: the bare code, because the world was not empty
  // and saying otherwise would send her looking for rows that are right there.
  const rowsEverywhere = compileHerScript(
    `function inBox(t){return t.x>=51&&t.x<=53&&t.y>=17&&t.y<=36;}
for (const t of (snapshot.weedTargets??[]))  { if(inBox(t)) builder.cut_weeds({x:t.x,y:t.y}); }
for (const t of (snapshot.grassTargets??[])) { if(inBox(t)) builder.cut_grass({x:t.x,y:t.y}); }`,
    {
      weedTargets: [familyRow(45, 8, { health: 1 }), familyRow(44, 9, { health: 1 })],
      grassTargets: [familyRow(46, 8)],
    },
  );
  assert.equal(
    refusalOf(rowsEverywhere),
    "plan_script_empty_no_builder_call",
    "every name she read had rows, so the emptiness is her predicate's and the answer stays bare",
  );

  // THE COUNT IS A READING OF THIS SNAPSHOT, not a constant: the same two loops over a frame where one family publishes
  // two rows and the other none - and the numbers follow the frame.
  const twoAndNone = compileHerScript(
    `function inBox(t){return t.x>=51&&t.x<=53&&t.y>=17&&t.y<=36;}
for (const t of (snapshot.weedTargets??[]))  { if(inBox(t)) builder.cut_weeds({x:t.x,y:t.y}); }
for (const t of (snapshot.grassTargets??[])) { if(inBox(t)) builder.cut_grass({x:t.x,y:t.y}); }`,
    { weedTargets: [familyRow(45, 8, { health: 1 }), familyRow(44, 9, { health: 1 })], grassTargets: [] },
  );
  assert.equal(
    refusalOf(twoAndNone),
    "plan_script_empty_no_builder_call:rows=weedTargets:2,grassTargets:0",
    "two rows in one family and none in the other is the answer, in the numbers the snapshot gave",
  );

  // A NAME NO SNAPSHOT PUBLISHES IS STILL ITS OWN REFUSAL, and a published family with no rows beside it does not turn
  // the typo into a zero: the two repairs are different (fix the name, look somewhere else), so the answers are too.
  const typoBesideAPublishedFamily = compileHerScript(
    "for (const d of (snapshot.debrisTarget ?? [])) { builder.break_resource_clump({ x: d.x, y: d.y }); }\n" +
      "for (const t of (snapshot.debrisTargets ?? [])) { builder.break_resource_clump({ x: t.x, y: t.y }); }",
    { debrisTargets: [] },
  );
  assert.equal(
    refusalOf(typoBesideAPublishedFamily),
    "plan_script_unknown_family:debrisTarget",
    "the name that exists nowhere is named, and never reported as a family with zero rows",
  );
});

test("the_sample_entry_is_kept_when_it_is_inside_the_region_the_script_selected", () => {
  // THE OTHER HALF OF THE RULE: a sample row is evidence only where her guard looked. Here one weed is outside the box and
  // one is inside it, and the inside one is what the answer must show - her guard failed on a FIELD of that row.
  const twoRows = compileHerScript(
    `function inBox(t){return t.x>=51&&t.x<=53&&t.y>=17&&t.y<=36;}
for (const t of (snapshot.weedTargets??[])) { if(inBox(t) && t.ready === true) builder.cut_weeds({x:t.x,y:t.y}); }`,
    {
      weedTargets: [familyRow(45, 8, { health: 1 }), familyRow(52, 20, { health: 1 })],
    },
  );
  assert.equal(refusalOf(twoRows), "plan_script_empty_no_builder_call");
  const reads = readsOf(twoRows);
  assert.ok(reads !== undefined);
  assert.deepEqual(familyOf(reads, "weedTargets"), {
    family: "weedTargets",
    published: true,
    rows: 2,
    inside: 1,
    outside: 1,
    extent: "x45..52,y8..20",
  });
  const sample = sampleOf(reads);
  assert.equal(sample.entry, "weedTargets[0]", "the sample names the entry and its family");
  assert.equal(sample.value.x, 52, "and it is the row INSIDE her box, not the first row of the array");
  assert.equal(sample.value.y, 20);
});

test("a_region_no_comparison_names_is_not_invented", () => {
  // A guard that is not a tile predicate (`t.ready === true`) names no box, so no inside/outside claim is made: the answer
  // says how many rows there were and stops, rather than deriving a region from numbers that are not one.
  const fieldOnly = compileHerScript(
    `for (const t of (snapshot.weedTargets??[])) { if(t.ready === true) builder.cut_weeds({x:t.x,y:t.y}); }`,
    { weedTargets: [familyRow(45, 8, { health: 1 })] },
  );
  assert.equal(refusalOf(fieldOnly), "plan_script_empty_no_builder_call");
  const reads = readsOf(fieldOnly);
  assert.ok(reads !== undefined);
  assert.equal(reads.region, undefined, "no comparison names a box, so no box is printed");
  assert.deepEqual(
    familyOf(reads, "weedTargets"),
    { family: "weedTargets", published: true, rows: 1, extent: "x45..45,y8..8" },
    "the rows' own span is a fact either way; the in/out split is not claimed",
  );
  // WITHOUT A REGION THE AID IS UNCHANGED: nothing was excluded, so the first real row is still the evidence a
  // correction is written from.
  assert.equal(sampleOf(reads).entry, "weedTargets[0]");
});

test("a_compiled_plan_whose_box_extends_past_discovery_radius_names_the_missed_coverage", () => {
  const rows: TileAreaRow[] = [];
  for (let y = 9; y <= 29; y += 1) for (let x = 47; x <= 49; x += 1) rows.push(tileAreaRow(x, y, "none"));
  const read = retainTileRead(
    Object.freeze({
      status: "answered" as const,
      detail: null,
      x: 47,
      y: 9,
      w: 3,
      h: 21,
      location: "Farm",
      revision: 11,
      areaLimit: 100,
      rows: Object.freeze(rows),
      omitted: 0,
    }),
    1,
    1_700_000_000_000,
  );
  assert.ok(read !== null);
  const workspace = retainTileReads(null, read);
  const baseSnapshot: Snapshot = {
    ...BASE_SNAPSHOT,
    tile: { x: 48, y: 18 },
    discoveryRadius: 6,
    enabledActionIds: ["cut_weeds"],
    toolSlots: [{ slot: 0, label: "Scythe", upgradeLevel: 0 }],
    weedTargets: [{ targetId: "weed_48_15", x: 48, y: 15, location: "Farm", health: 1, isWeeds: true }],
  };
  const compiledRadiusBox = compilePlanScript(
    {
      script:
        "const inR = t => t.x >= 47 && t.x <= 49 && t.y >= 9 && t.y <= 29;\n" +
        "for (const w of (snapshot.weedTargets || []).filter(inR)) builder.cut_weeds({ x: w.x, y: w.y, slot: 0 });",
    },
    { snapshot: baseSnapshot, actions: ACTIONS, tileWorkspace: workspace },
  );
  assert.equal(compiledRadiusBox.status, "compiled");
  assert.deepEqual((compiledRadiusBox as { regionOutsideDiscoveryRadius?: unknown }).regionOutsideDiscoveryRadius, {
    families: ["weedTargets"],
    region: "x47..49,y9..29",
    discoveryExtent: "x42..54,y12..24",
    discoveryRadius: 6,
    observedTiles: 63,
  });

  // Reading snapshot.observed covers the rectangle directly, so no warning is emitted.
  const observedRows: TileAreaRow[] = [];
  for (let y = 9; y <= 29; y += 1)
    for (let x = 47; x <= 49; x += 1) observedRows.push(tileAreaRow(x, y, x === 48 && y === 15 ? "weed" : "none"));
  const observedRead = retainTileRead(
    Object.freeze({
      status: "answered" as const,
      detail: null,
      x: 47,
      y: 9,
      w: 3,
      h: 21,
      location: "Farm",
      revision: 11,
      areaLimit: 100,
      rows: Object.freeze(observedRows),
      omitted: 0,
    }),
    1,
    1_700_000_000_000,
  );
  assert.ok(observedRead !== null);
  const compiledObserved = compilePlanScript(
    {
      script:
        "const inR = t => t.x >= 47 && t.x <= 49 && t.y >= 9 && t.y <= 29;\n" +
        "for (const t of (snapshot.observed || []).filter(inR)) if (t.occupantKind === 'weed') builder.cut_weeds({ x: t.x, y: t.y, slot: 0 });",
    },
    {
      snapshot: { ...baseSnapshot, toolSlots: [{ slot: 0, label: "Scythe", upgradeLevel: 0 }] },
      actions: ACTIONS,
      tileWorkspace: retainTileReads(null, observedRead),
    },
  );
  assert.equal(compiledObserved.status, "compiled");
  assert.equal(
    (compiledObserved as { regionOutsideDiscoveryRadius?: unknown }).regionOutsideDiscoveryRadius,
    undefined,
  );

  // A box completely inside the 6-tile radius around (48, 18) is already covered by weedTargets.
  const compiledInsideRadius = compilePlanScript(
    {
      script:
        "const inR = t => t.x >= 47 && t.x <= 49 && t.y >= 14 && t.y <= 20;\n" +
        "for (const w of (snapshot.weedTargets || []).filter(inR)) builder.cut_weeds({ x: w.x, y: w.y, slot: 0 });",
    },
    { snapshot: baseSnapshot, actions: ACTIONS, tileWorkspace: workspace },
  );
  assert.equal(compiledInsideRadius.status, "compiled");
  assert.equal(
    (compiledInsideRadius as { regionOutsideDiscoveryRadius?: unknown }).regionOutsideDiscoveryRadius,
    undefined,
  );
});

test("a script guarding on t.targetId over snapshot.observed records missing targetId reads on compiled and refused plans", () => {
  const rows: TileAreaRow[] = [tileAreaRow(48, 15, "weed"), tileAreaRow(48, 16, "none")];
  const read = retainTileRead(
    Object.freeze({
      status: "answered" as const,
      detail: null,
      x: 48,
      y: 15,
      w: 1,
      h: 2,
      location: "Farm",
      revision: 11,
      areaLimit: 100,
      rows: Object.freeze(rows),
      omitted: 0,
    }),
    1,
    1_700_000_000_000,
  );
  assert.ok(read !== null);
  const workspace = retainTileReads(null, read);
  const snapshot = {
    revision: 11,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 48, y: 15 },
    capabilities: ["cut_weeds", "till_soil"],
    enabledActionIds: ["cut_weeds", "till_soil"],
    toolSlots: [
      { slot: 0, label: "Scythe", upgradeLevel: 0 },
      { slot: 1, label: "Hoe", upgradeLevel: 0 },
    ],
  } as unknown as Snapshot;

  const actionsWithTill = planActionsFromRegistrations([
    ...REGISTRATIONS,
    Object.freeze({
      actionId: "till_soil",
      familyId: "fixture_family",
      identityVersion: 1,
      lifecycle: "published" as const,
      kind: "execution" as const,
      descriptor: Object.freeze({
        arguments: Object.freeze([
          Object.freeze({ name: "x", type: "integer" }),
          Object.freeze({ name: "y", type: "integer" }),
          Object.freeze({ name: "charge", type: "integer" }),
        ]),
        outputFacts: Object.freeze({}),
        resourceTemplate: Object.freeze({
          claims: Object.freeze([Object.freeze({ key: "tool:hoe", value: "AnyUpgrade" })]),
        }),
      }),
    }),
  ]);

  // Compiled shape (round 44 #9): obstacle branch gated by `t.targetId` silently skips every weed while empty tile still tills.
  const compiledSkipped = compilePlanScript(
    {
      script:
        "for (const t of (snapshot.observedOnThisMap || [])) {\n" +
        "  if (t.occupantKind === 'weed' && t.targetId) builder.cut_weeds({ x: t.x, y: t.y, slot: 0, expectedTargetId: t.targetId });\n" +
        "  if (t.occupantKind === 'none' && t.tillable && !t.hoed) builder.till_soil({ x: t.x, y: t.y, charge: 0 });\n" +
        "}",
    },
    { snapshot, actions: actionsWithTill, tileWorkspace: workspace },
  );
  assert.equal(compiledSkipped.status, "compiled");
  assert.equal(
    (compiledSkipped as { observedTargetIdReads?: number }).observedTargetIdReads,
    1,
    "reading t.targetId on observed rows must be recorded instead of silently letting the guard drop clearing steps",
  );

  // Refused shape: only clearing calls, every one skipped because t.targetId is undefined.
  const refusedSkipped = compilePlanScript(
    {
      script:
        "for (const t of (snapshot.observed || [])) if (t.occupantKind === 'weed' && t.targetId) builder.cut_weeds({ x: t.x, y: t.y, slot: 0 });",
    },
    { snapshot, actions: ACTIONS, tileWorkspace: workspace },
  );
  assert.equal(refusedSkipped.status, "refused");
  assert.equal((refusedSkipped as { observedTargetIdReads?: number }).observedTargetIdReads, 1);

  // Clean script without touching t.targetId records zero missing targetId reads.
  const clean = compilePlanScript(
    {
      script:
        "for (const t of (snapshot.observed || [])) if (t.occupantKind === 'weed') builder.cut_weeds({ x: t.x, y: t.y, slot: 0 });",
    },
    { snapshot, actions: ACTIONS, tileWorkspace: workspace },
  );
  assert.equal(clean.status, "compiled");
  assert.equal((clean as { observedTargetIdReads?: number }).observedTargetIdReads, 0);
});

test("an_empty_cropTargets_read_beside_farther_crops_names_discoveryRadius_whereabouts_and_observe", () => {
  const refused = compile(
    "for (const c of snapshot.cropTargets) {\n  if (c.watered === false) builder.water_crop({ x: c.x, y: c.y, charge: 0 });\n}",
    {
      enabledActionIds: ["water_crop", "harvest_crop"],
      tile: { x: 45, y: 9 },
      discoveryRadius: 6,
      cropTargets: [],
      harvestWhereabouts: [{ location: "Farm", readyForHarvestCount: 2, nearestX: 52, nearestY: 12 }],
    },
  );
  assert.equal(refusalOf(refused), "plan_script_empty_no_builder_call:rows=cropTargets:0");
  const hint = describeEmptyPlanHint(readsOf(refused)) ?? "";
  assert.match(hint, /cropTargets had 0 entries/u);
  assert.match(hint, /harvestWhereabouts\[1\]/u);
  assert.match(hint, /6 tiles/u);
  assert.match(hint, /stardew_observe/u);
});
