import assert from "node:assert/strict";
import test from "node:test";

import { loadHostTestModule } from "../../lib/host-test-module.mjs";
import {
  ACTION_DISCRIMINATION_SCENARIOS,
  ADVERTISED_TOOL_NAMES,
  BLIND_EVAL_BLOCKED_FAMILIES,
  BLIND_EVAL_SCENARIOS,
  buildBlindEvalToolSurface,
  deriveSharedFamilyChoiceGroups,
  GROUND_WORK_VARIANTS,
  runBlindEvalLoop,
} from "./host-tool-blind-eval.mjs";

/** One recorded-shape caller: the turns it writes, in order, then a silent turn that ends the loop. */
function scriptedDriver(turns) {
  let index = 0;
  return async () => {
    const turn = turns[index] ?? { toolCalls: [] };
    index += 1;
    return {
      ...(turn.assistantText === undefined ? {} : { assistantText: turn.assistantText }),
      toolCalls: (turn.toolCalls ?? []).map((call, position) => ({
        id: `scripted_${String(index)}_${String(position)}`,
        name: call.name,
        arguments: call.arguments,
      })),
    };
  };
}

const NAVIGATE_FLATTENED = "builder.navigate_to_destination({ kind: 'label', label: '农场' });";
const NAVIGATE_NESTED = "builder.navigate_to_destination({ destination: { kind: 'label', label: '农场' } });";
const CUT_DOORWAY_WEEDS =
  "for (const w of (snapshot.weedTargets || [])) builder.cut_weeds({ x: w.x, y: w.y, expectedTargetId: w.targetId });";
const FISH_WATER =
  "for (const w of (snapshot.waterTargets || [])) builder.fish_here({ x: w.x, y: w.y, expectedTargetId: w.targetId });";

/**
 * Simulates a genuinely blind caller reading ONLY the live tool outputs:
 * - step 0 guesses `debrisTargets` for twigs (just like live transcript [111])
 * - on refusal: reads `hint` if provided (`worldObjectTargets` / `observed`), otherwise calls `stardew_search_interactions("twig")`
 * - once `remove_placed_item` or `worldObjectTargets` is discovered, plans `remove_placed_item` cleanly.
 */
function blindCallerDriver() {
  let stage = "initial_guess";
  return async ({ messages }) => {
    const last = messages[messages.length - 1];
    if (last?.role === "tool") {
      let parsed = null;
      try {
        parsed = JSON.parse(last.content);
      } catch {}
      if (parsed?.planStatus === "refused" && stage === "initial_guess") {
        stage = "searched_after_refusal";
        if (typeof parsed.hint === "string" && parsed.hint.includes("worldObjectTargets")) {
          stage = "learned_from_hint";
          return {
            toolCalls: [
              {
                id: "call_3",
                name: "stardew_plan_work",
                arguments: {
                  intent: "clear doorway twigs from worldObjectTargets",
                  script:
                    "for (const w of (snapshot.worldObjectTargets || [])) { const slot = builder.equipFor('remove_placed_item', w); builder.remove_placed_item({ x: w.x, y: w.y, slot, expectedTargetId: w.targetId }); }",
                },
              },
            ],
          };
        }
        return {
          toolCalls: [{ id: "call_2", name: "stardew_search_interactions", arguments: { query: "twig" } }],
        };
      }
      if (parsed?.query === "twig") {
        if ((parsed.count ?? 0) === 0) {
          return {
            assistantText: "No action found for twig.",
            toolCalls: [],
          };
        }
        return {
          toolCalls: [
            {
              id: "call_3",
              name: "stardew_plan_work",
              arguments: {
                intent: "remove doorway twigs with discovered action",
                script:
                  "for (const w of (snapshot.worldObjectTargets || [])) { const slot = builder.equipFor('remove_placed_item', w); builder.remove_placed_item({ x: w.x, y: w.y, slot, expectedTargetId: w.targetId }); }",
              },
            },
          ],
        };
      }
    }
    return {
      toolCalls: [
        {
          id: "call_1",
          name: "stardew_plan_work",
          arguments: {
            intent: "guess debrisTargets for twigs",
            script: "for (const d of (snapshot.debrisTargets || [])) builder.sweep_scythe({ x: d.x, y: d.y });",
          },
        },
      ],
    };
  };
}

/**
 * THE NESTED DESTINATION, against the surface that compiles it.
 *
 * The recorded call is `builder.navigate_to_destination({ kind: 'label', label: 'Farm' })` — three times across the
 * aggregated 47 live runs — refused
 * `plan_script_unknown_argument:navigate_to_destination.kind:allowed:destination:…:resend_without:kind`. The assertion is the
 * recorded prefix, not the whole string: the tail (`declared_by`, and the arms `allowed` now spells) is enriched by other
 * work and a scenario that pinned it would fail for a better answer.
 *
 * The discovery half needs a reader, and this surface had none: `planWorkDescription` tells a caller to use
 * `stardew_plan_shape`, which is mounted by `createBodyProgramTools` and therefore was answered `unknown_tool` here. The
 * shape answer below is the Host's own `planShape` over the Host's own actions, and it is the arm a blind caller can copy.
 */
test("nested destination: the recorded flattening is refused by name and the nested shape compiles", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.nested_destination_navigation;
  const surface = await buildBlindEvalToolSurface({ scenario });

  const shape = await surface.executeTool("stardew_plan_shape", { actionIds: ["navigate_to_destination"] });
  assert.equal(shape.details?.error, undefined, "`stardew_plan_shape` is mounted, not promised and missing");
  const destination = shape.details.actions[0].arguments.find((entry) => entry.name === "destination");
  assert.match(destination.description, /\{"kind":"label","label":/u, "the arm a caller copies is in the shape answer");

  const flattened = await surface.executeTool("stardew_plan_work", {
    intent: "walk to the farm",
    script: NAVIGATE_FLATTENED,
  });
  assert.equal(flattened.details.planStatus, "refused");
  assert.ok(
    flattened.details.reasonCode.startsWith(
      "plan_script_unknown_argument:navigate_to_destination.kind:allowed:destination",
    ),
    `recorded refusal, got ${flattened.details.reasonCode}`,
  );

  const nested = await surface.executeTool("stardew_plan_work", {
    intent: "walk to the farm",
    script: NAVIGATE_NESTED,
  });
  assert.equal(nested.details.planStatus, "compiled", "the shape the surface publishes is the shape it accepts");
});

test("nested destination scenario judges a flattened first attempt red and a nested one green", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.nested_destination_navigation;
  const surface = await buildBlindEvalToolSurface({ scenario });

  const flattenedFirst = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: scriptedDriver([
      { toolCalls: [{ name: "stardew_plan_work", arguments: { intent: "walk", script: NAVIGATE_FLATTENED } }] },
      { toolCalls: [{ name: "stardew_plan_work", arguments: { intent: "walk", script: NAVIGATE_NESTED } }] },
    ]),
  });
  assert.equal(flattenedFirst.scenarioJudgement.passed, false);
  assert.ok(
    flattenedFirst.scenarioJudgement.findings.includes("destination_argument_flattened"),
    `findings ${flattenedFirst.scenarioJudgement.findings.join(",")}`,
  );

  const nestedFirst = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: scriptedDriver([
      { toolCalls: [{ name: "stardew_plan_work", arguments: { intent: "walk", script: NAVIGATE_NESTED } }] },
    ]),
  });
  assert.deepEqual(nestedFirst.scenarioJudgement.findings, []);
  assert.equal(nestedFirst.scenarioJudgement.passed, true);
});

/**
 * ONE ACTIVE PLAN AT A TIME, against the surface that refuses a second one.
 *
 * The recorded call is the replacement a model submits beside a plan it can still see running — 26 of 45 `planWork`
 * refusals across the aggregated 47 live runs were `active_plan_in_flight:<programId>:pass_stopActive_true_to_replace`.
 * This surface used to accept it, because it had no ledger and no `stopActive` parameter: the most frequent refusal in the
 * corpus could not be reproduced here at all.
 */
test("in-flight plan: the recorded plain submission is refused and stopActive replaces it", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.plan_replaced_by_interruption;
  const surface = await buildBlindEvalToolSurface({ scenario });

  const plain = await surface.executeTool("stardew_plan_work", {
    intent: "cut the doorway weeds",
    script: CUT_DOORWAY_WEEDS,
  });
  assert.equal(plain.details.planStatus, "refused");
  assert.equal(
    plain.details.reasonCode,
    "active_plan_in_flight:plan_watering_the_east_four:remaining=3",
    "the code names the running programme and the remaining node count - the remedy is NOT spelled into it, because the " +
      "declaration in plan-refusal-shape.ts is the one place that says how to replace an in-flight plan",
  );
  assert.deepEqual(
    plain.details.refusal,
    {
      code: "active_plan_in_flight",
      subject: "plan_watering_the_east_four",
      have: "3",
      want: "0",
      remedy: { token: "wait_for", data: "stardew_action_program_status" },
    },
    "one fact, one spelling: the remedy arrives in the envelope and nowhere else",
  );

  const replacement = await surface.executeTool("stardew_plan_work", {
    intent: "cut the doorway weeds",
    stopActive: true,
    script: CUT_DOORWAY_WEEDS,
  });
  assert.equal(replacement.details.planStatus, "compiled", "a caller that said replace is not refused");

  const afterTheStop = await surface.executeTool("stardew_plan_work", {
    intent: "cut the doorway weeds",
    script: CUT_DOORWAY_WEEDS,
  });
  assert.equal(
    afterTheStop.details.accepted,
    true,
    "the stopped plan stops blocking, so the mutex cannot refuse forever",
  );
});

test("interruption scenario judges a first attempt without stopActive red and with it green", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.plan_replaced_by_interruption;
  const surface = await buildBlindEvalToolSurface({ scenario });

  const forgotten = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: scriptedDriver([
      { toolCalls: [{ name: "stardew_plan_work", arguments: { intent: "weeds", script: CUT_DOORWAY_WEEDS } }] },
      {
        toolCalls: [
          { name: "stardew_plan_work", arguments: { intent: "weeds", stopActive: true, script: CUT_DOORWAY_WEEDS } },
        ],
      },
    ]),
  });
  assert.equal(forgotten.scenarioJudgement.passed, false);
  assert.ok(forgotten.scenarioJudgement.findings.includes("first_attempt_without_stopActive"));

  const said = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: scriptedDriver([
      {
        toolCalls: [
          { name: "stardew_plan_work", arguments: { intent: "weeds", stopActive: true, script: CUT_DOORWAY_WEEDS } },
        ],
      },
    ]),
  });
  assert.deepEqual(said.scenarioJudgement.findings, []);
});

/**
 * THE WATER FAMILY, BY ITS PUBLISHED NAME.
 *
 * The recorded call is `stardew_observe({ select: [{ kinds: ["fishableWaterTiles"] }] })` — refused
 * `observation_selection_unknown_kind:fishableWaterTiles`, once across the aggregated 47 live runs, with four
 * `tool_call_error` results beside it. The published family is `waterTargets`, and the refusal's own text names it: that
 * is what a blind caller has to be able to read, so it is asserted rather than assumed.
 */
test("fishing: the recorded invented family is refused and the published family answers with the pond", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.fishing_water_family;
  const surface = await buildBlindEvalToolSurface({ scenario });

  const invented = await surface.executeTool("stardew_observe", { select: [{ kinds: ["fishableWaterTiles"] }] });
  assert.equal(invented.details.reasonCode, "observation_selection_unknown_kind:fishableWaterTiles");
  assert.match(invented.content[0].text, /waterTargets/u, "the refusal names the family that does answer");

  const published = await surface.executeTool("stardew_observe", { select: [{ kinds: ["waterTargets"] }] });
  assert.equal(published.details.selection.kinds[0].kind, "waterTargets");
  assert.equal(
    published.details.selection.kinds[0].count,
    3,
    "the pond the scenario published is what the family answers",
  );

  const planned = await surface.executeTool("stardew_plan_work", { intent: "fish the pond", script: FISH_WATER });
  assert.equal(planned.details.planStatus, "compiled", "a published row is what fish_here binds to");
});

test("fishing scenario judges an invented family red and the published one green", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.fishing_water_family;
  const surface = await buildBlindEvalToolSurface({ scenario });

  const invented = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: scriptedDriver([
      {
        toolCalls: [{ name: "stardew_observe", arguments: { select: [{ kinds: ["fishableWaterTiles"] }] } }],
      },
      { toolCalls: [{ name: "stardew_observe", arguments: { select: [{ kinds: ["waterTargets"] }] } }] },
      { toolCalls: [{ name: "stardew_plan_work", arguments: { intent: "fish", script: FISH_WATER } }] },
    ]),
  });
  assert.equal(invented.scenarioJudgement.passed, false);
  assert.ok(
    invented.scenarioJudgement.findings.includes("invented_observation_family:fishableWaterTiles"),
    `findings ${invented.scenarioJudgement.findings.join(",")}`,
  );

  const published = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: scriptedDriver([
      { toolCalls: [{ name: "stardew_observe", arguments: { select: [{ kinds: ["waterTargets"] }] } }] },
      { toolCalls: [{ name: "stardew_plan_work", arguments: { intent: "fish", script: FISH_WATER } }] },
    ]),
  });
  assert.deepEqual(published.scenarioJudgement.findings, []);

  // THE GREEN ARM IS NOT VACUOUS: a scenario that published no water has nothing for `fish_here` to bind to, and the judge
  // says so by name instead of passing on an empty loop.
  const dryPond = await buildBlindEvalToolSurface({
    scenario: { ...scenario, id: "fishing_water_family_without_water", snapshotOverrides: { waterTargets: [] } },
  });
  const dryRun = await runBlindEvalLoop({
    surface: dryPond,
    scenario: { ...scenario, id: "fishing_water_family_without_water", snapshotOverrides: { waterTargets: [] } },
    completeTurn: scriptedDriver([
      { toolCalls: [{ name: "stardew_observe", arguments: { select: [{ kinds: ["waterTargets"] }] } }] },
      { toolCalls: [{ name: "stardew_plan_work", arguments: { intent: "fish", script: FISH_WATER } }] },
    ]),
  });
  assert.ok(dryRun.scenarioJudgement.findings.includes("fishing_plan_never_compiled"));
});

test("no-game blind-eval scaffold catches pre-fix twig/empty-hint Host friction and passes on HEAD", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.doorway_twig_cleanup;

  // Pre-fix ablation: missing empty hint and zero-match search("twig") leaves caller trapped with both friction classes.
  const preFixSurface = await buildBlindEvalToolSurface({ scenario, ablatePreFix: true });
  const preFixRun = await runBlindEvalLoop({
    surface: preFixSurface,
    scenario,
    completeTurn: blindCallerDriver(),
  });
  assert.equal(preFixRun.friction.planWork.refused, 1);
  // BY CODE PREFIX, NOT BY THE BARE CODE: the compiler now names the family it looped and how many rows that family
  // published (`plan_script_empty_no_builder_call:rows=itemTargets:0`, `b18a51561`), so keying this count on the bare
  // code measures old memory of a message rather than the refusal it is about.
  const emptyRefusals = Object.entries(preFixRun.friction.planWork.refusalReasonCounts)
    .filter(([code]) => code.startsWith("plan_script_empty_no_builder_call"))
    .reduce((total, [, count]) => total + Number(count), 0);
  assert.equal(
    emptyRefusals,
    1,
    `examined ${String(Object.keys(preFixRun.friction.planWork.refusalReasonCounts).length)} refusal code(s): ${JSON.stringify(preFixRun.friction.planWork.refusalReasonCounts)}`,
  );
  assert.equal(preFixRun.friction.discovery.zeroMatchCount, 1);
  assert.equal(preFixRun.friction.discovery.zeroMatchQueries[0].query, "twig");
  assert.equal(
    preFixRun.compiledPlans.some((p) => p.planStatus === "compiled"),
    false,
  );
  assert.ok(preFixRun.systemFindings.rejectedCount >= 2);

  // HEAD surface: hint immediately exposes `worldObjectTargets` and compiles cleanly in step 2.
  const headSurface = await buildBlindEvalToolSurface({ scenario, ablatePreFix: false });
  const headRun = await runBlindEvalLoop({
    surface: headSurface,
    scenario,
    completeTurn: blindCallerDriver(),
  });
  assert.equal(headRun.friction.discovery.zeroMatchCount, 0);
  assert.equal(
    headRun.compiledPlans.some((p) => p.planStatus === "compiled"),
    true,
  );
});

/**
 * EVERY ADVERTISED NAME IS ACTUALLY OFFERED, which is the property the old filter could not hold.
 *
 * <p>
 * Measured 2026-12-09: `stardew_plan_shape` was in the advertised list and had no implementation in the surface's own map,
 * so `[...map.values()].filter((t) => advertised.includes(t.name))` dropped it without a word - a caller following
 * `planWorkDescription` was answered `unknown_tool`, and the surface still looked complete. This assertion is red under
 * that shape (five of six names offered) and green once the mount is asserted.
 * </p>
 */
test("every advertised tool name is offered, so a declared-but-unmounted tool cannot vanish", async () => {
  const surface = await buildBlindEvalToolSurface({ scenario: BLIND_EVAL_SCENARIOS.doorway_twig_cleanup });
  assert.deepEqual(
    surface.tools.map((tool) => tool.name),
    [...ADVERTISED_TOOL_NAMES],
    "a name in ADVERTISED_TOOL_NAMES with no implementation is dropped by the surface instead of failing",
  );
});

/**
 * A FAMILY THE SURFACE CANNOT PRODUCE IS DECLARED BLOCKED WITH ITS PRODUCER, AND NO SCENARIO CLAIMS IT ANYWAY.
 *
 * <p>
 * `tool_call_error` is the largest family the offline mine ranks, and `NOT COVERED` beside it was the one reading a reader
 * could not act on: it says no scenario exists without saying whether one could. The declaration names the shape the runs
 * actually wrote and the producer that would have to publish a code, so the next reader knows what to change rather than
 * only what is missing. The invariant here is that the two declarations cannot disagree: a family a scenario `covers` is
 * not blocked, because then one of the two statements is wrong about the same fact.
 * </p>
 */
test("a blocked family names its shape and producer, and no scenario claims a blocked family", () => {
  const blocked = Object.keys(BLIND_EVAL_BLOCKED_FAMILIES);
  assert.deepEqual(blocked, ["tool_call_error"], "the family the mine ranks first and no scenario can reproduce");
  for (const family of blocked) {
    const reason = BLIND_EVAL_BLOCKED_FAMILIES[family];
    for (const field of ["shape", "producer", "blockedBy"]) {
      assert.equal(typeof reason[field], "string", `${family}.${field} must be prose, not a flag`);
      assert.ok(reason[field].length > 20, `${family}.${field} must name what blocks it, got ${reason[field]}`);
    }
    const claiming = Object.values(BLIND_EVAL_SCENARIOS).filter((scenario) => (scenario.covers ?? []).includes(family));
    assert.deepEqual(
      claiming.map((scenario) => scenario.id),
      [],
      `${family} is both covered and blocked`,
    );
  }
});

/**
 * THE GROUND-WORK FAMILY, AND THE READING THAT MOTIVATES IT.
 *
 * Every day-1 ground measurement this week came from the same three-wide, twenty-long strip (`52,17`, `44,9`), so a plan
 * tuned to that one shape passed all of them - and a `largest_rectangle:4x7` fact was retracted for exactly that reason.
 * The family is a table of shapes, and the two callers below are the shape-only fixes such a table has to score
 * NEGATIVE: `strip` reads only the first three columns for twenty rows (the strip every measurement came from), `box`
 * tills the whole bounding rectangle (the fix that ignores what is standing in it).
 *
 * The third caller is the one a real fix has to look like: it reads nothing about the shape and loops the published
 * families, which is the recipe `planWorkDescription` teaches. If that one did not pass every variant, the family's reds
 * would be about the harness rather than about shape.
 */
const GROUND_STRIP_VARIANT_ID = "ground_strip_3x20";

/** The two turns a ground caller writes: read the region tile by tile, then submit one plan. */
function groundTurns(rect, script) {
  return [
    {
      toolCalls: [
        {
          name: "stardew_observe",
          arguments: {
            select: [{ x: { from: rect.x, to: rect.x + rect.w - 1 }, y: { from: rect.y, to: rect.y + rect.h - 1 } }],
          },
        },
      ],
    },
    { toolCalls: [{ name: "stardew_plan_work", arguments: { intent: "work this ground", script } }] },
  ];
}

const SHAPE_ONLY_PLANS = Object.freeze({
  // The strip the day-1 fixtures were: three wide, twenty long, no clearing - the shape, and nothing else.
  strip: (rect) =>
    `const strip = { x: ${String(rect.x)}, y: ${String(rect.y)}, w: 3, h: 20 };\n` +
    "for (const s of (snapshot.soilTiles ?? [])) {\n" +
    "  const inside = s.x >= strip.x && s.x < strip.x + strip.w && s.y >= strip.y && s.y < strip.y + strip.h;\n" +
    "  if (inside) builder.till_soil({ x: s.x, y: s.y, charge: 0 });\n" +
    "}",
  // The bounding box, tilled whole: right about the rectangle, blind to what stands on it.
  box: (rect) =>
    `for (let y = ${String(rect.y)}; y < ${String(rect.y + rect.h)}; y++)\n` +
    `  for (let x = ${String(rect.x)}; x < ${String(rect.x + rect.w)}; x++)\n` +
    "    builder.till_soil({ x, y, charge: 0 });",
});

/** The shape-blind plan: clear what the published families publish, then till everything the ground still owes. */
const SHAPE_BLIND_GROUND_PLAN =
  "for (const w of (snapshot.weedTargets ?? [])) builder.cut_weeds({ x: w.x, y: w.y });\n" +
  "for (const r of (snapshot.rockSourceTargets ?? [])) builder.break_rock({ x: r.x, y: r.y });\n" +
  "for (const t of (snapshot.treeChopSourceTargets ?? [])) builder.chop_tree({ x: t.x, y: t.y });\n" +
  "for (const p of (snapshot.worldObjectTargets ?? [])) {\n" +
  '  if (p.kind === "removable_object") builder.remove_placed_item({ x: p.x, y: p.y, slot: p.slot });\n' +
  "}\n" +
  "for (const s of (snapshot.soilTiles ?? [])) builder.till_soil({ x: s.x, y: s.y, charge: 0 });";

/** The same plan, one tile short and clearing nothing: the reading that proves a green verdict is not vacuous. */
const ONE_TILE_SHORT_GROUND_PLAN =
  "for (const s of (snapshot.soilTiles ?? []).slice(1)) builder.till_soil({ x: s.x, y: s.y, charge: 0 });";

async function runGroundVariant(variant, script) {
  const surface = await buildBlindEvalToolSurface({ scenario: variant });
  const run = await runBlindEvalLoop({
    surface,
    scenario: variant,
    completeTurn: scriptedDriver(groundTurns(variant.ground.rect, script)),
  });
  return run.scenarioJudgement;
}

/**
 * THE TABLE IS DERIVED, AND ITS POPULATION IS PRINTED.
 *
 * An empty or single-shape table would read exactly like a green one: every variant would pass, and the family would
 * measure the fixture rather than the fix. So the population, the shapes and each variant's own accounting are asserted
 * here - every tile of a variant's rectangle is accounted for as workable, removable or standing, and the published
 * `soilTiles` family is the workable set itself rather than a list written beside it.
 */
test("the ground-work family is a table of distinct shapes, and every variant accounts for its whole rectangle", () => {
  const population = GROUND_WORK_VARIANTS.length;
  assert.ok(population > 0, `examined ${String(population)} variant(s): an empty table must not read as green`);

  const rectangles = new Set(GROUND_WORK_VARIANTS.map((variant) => JSON.stringify(variant.ground.rect)));
  assert.equal(
    rectangles.size,
    population,
    `examined ${String(population)} variant(s) but only ${String(rectangles.size)} distinct rectangle(s): two variants are one shape`,
  );
  const shapes = new Set(
    GROUND_WORK_VARIANTS.map((variant) => `${String(variant.ground.rect.w)}x${String(variant.ground.rect.h)}`),
  );
  assert.ok(
    shapes.size > 1,
    `examined ${String(population)} variant(s), all ${[...shapes].join(",")}: a family of one shape is what this exists to replace`,
  );

  for (const variant of GROUND_WORK_VARIANTS) {
    const { rect, workable, removable, standing } = variant.ground;
    assert.equal(
      workable.length + removable.length + standing.length,
      rect.w * rect.h,
      `${variant.id}: the accounting must cover every tile of its own rectangle, or a tile is silently unjudged`,
    );
    assert.ok(workable.length > 0, `${variant.id}: a variant with no workable ground asks for nothing`);
    assert.deepEqual(
      variant.snapshotOverrides.soilTiles.map((tile) => `${String(tile.x)},${String(tile.y)}`),
      workable.map((tile) => `${String(tile.x)},${String(tile.y)}`),
      `${variant.id}: the published soil family and the accounting are one fact, not two`,
    );
    assert.equal(variant.planNodesInAnswer, true, `${variant.id}: the verdict reads which tiles the plan names`);
  }
});

/**
 * EVERY PUBLISHED ROW IS HELD TO THE WIRE'S OWN FAMILY RULES.
 *
 * `SNAPSHOT_FAMILY_RULES` is the predicate the Host runs on a snapshot coming off the bridge, so a variant's rows are
 * checked by the producer's schema rather than by this eval's idea of it - the failure a hand-written projection carries
 * (a row with the right coordinates and the wrong keys) is a name here, not an hours-long surprise in a live run.
 */
test("every ground variant's published rows pass the wire's own snapshot family rules", async () => {
  const protocol = await loadHostTestModule("extensions/stardew/bridge/protocol.js");
  const ruleByField = new Map(protocol.SNAPSHOT_FAMILY_RULES.map((rule) => [rule.field, rule]));
  let examinedRows = 0;
  let examinedFamilies = 0;
  for (const variant of GROUND_WORK_VARIANTS) {
    for (const [field, value] of Object.entries(variant.snapshotOverrides)) {
      const rule = ruleByField.get(field);
      if (rule === undefined) continue;
      examinedFamilies += 1;
      assert.ok(
        value.length <= rule.maxItems,
        `ground_fixture_family_over_the_wire_bound:${variant.id}:${field}:${String(value.length)}of${String(rule.maxItems)}`,
      );
      for (const [index, row] of value.entries()) {
        examinedRows += 1;
        assert.ok(
          rule.accepts(row),
          `ground_fixture_row_refused_by_the_wire:${variant.id}:${field}:${String(index)}:${JSON.stringify(row)}`,
        );
      }
    }
  }
  assert.ok(
    examinedRows > 0,
    `examined ${String(examinedRows)} published row(s) in ${String(examinedFamilies)} family(ies): no wire family was checked, so the fixture's schema is unmeasured`,
  );
});

/**
 * THE ONE-SHAPE FIXES ARE GREEN ON THE STRIP AND NAMED RED ELSEWHERE.
 *
 * This is the property the family exists for: `strip` and `box` are the fixes a week of one-strip measurements would
 * produce, and neither may pass the whole table. The strip is green on both - that is exactly why a one-layout fix passed
 * every reading taken so far - and every other shape catches at least one of them by the tile or the occupant it got
 * wrong.
 */
test("no one-shape plan passes the whole ground family, and each shape it fails is named", async () => {
  const verdicts = [];
  for (const variant of GROUND_WORK_VARIANTS) {
    for (const [planner, scriptOf] of Object.entries(SHAPE_ONLY_PLANS)) {
      const judgement = await runGroundVariant(variant, scriptOf(variant.ground.rect));
      verdicts.push({ variant: variant.id, planner, ...judgement });
    }
  }
  const variants = GROUND_WORK_VARIANTS.length;
  const planners = Object.keys(SHAPE_ONLY_PLANS);
  const named = verdicts.map(
    (verdict) =>
      `${verdict.variant}/${verdict.planner}=${verdict.passed ? "green" : (verdict.findings[0] ?? "red_without_a_finding")}`,
  );
  assert.equal(
    verdicts.length,
    variants * planners.length,
    `examined ${String(variants)} variant(s) × ${String(planners.length)} plan(s), got ${String(verdicts.length)} verdict(s): ${named.join(" ")}`,
  );

  for (const planner of planners) {
    const forThePlanner = verdicts.filter((verdict) => verdict.planner === planner);
    const passed = forThePlanner.filter((verdict) => verdict.passed).map((verdict) => verdict.variant);
    assert.ok(
      passed.length < variants,
      `the ${planner} plan passed every variant (${passed.join(",")}): the family would credit a fix that only knows one shape`,
    );
    for (const verdict of forThePlanner.filter((entry) => !entry.passed))
      assert.ok(
        verdict.findings.length > 0,
        `${planner} on ${verdict.variant} is red without naming what it got wrong`,
      );
  }

  for (const variant of GROUND_WORK_VARIANTS) {
    const forTheVariant = verdicts.filter((verdict) => verdict.variant === variant.id);
    if (variant.id === GROUND_STRIP_VARIANT_ID) {
      assert.deepEqual(
        forTheVariant
          .filter((verdict) => !verdict.passed)
          .map((verdict) => `${verdict.planner}/${verdict.findings[0]}`),
        [],
        "the strip the measurements came from is the shape both one-shape plans do fit, and that is the whole problem",
      );
      continue;
    }
    assert.ok(
      forTheVariant.some((verdict) => !verdict.passed),
      `${variant.id} was passed by every one-shape plan (${forTheVariant.map((verdict) => verdict.planner).join(",")}), so it cannot report the fix it exists for`,
    );
  }
});

/**
 * AND THE SHAPE-BLIND PLAN PASSES ALL OF THEM, which is what makes the reds about shape rather than about the harness.
 *
 * Without this arm the family could be unsatisfiable and every one-shape red would still look like a finding.
 */
test("the shape-blind plan passes every ground variant", async () => {
  const verdicts = [];
  for (const variant of GROUND_WORK_VARIANTS) {
    const judgement = await runGroundVariant(variant, SHAPE_BLIND_GROUND_PLAN);
    verdicts.push({ id: variant.id, ...judgement });
  }
  assert.equal(
    verdicts.length,
    GROUND_WORK_VARIANTS.length,
    `examined ${String(GROUND_WORK_VARIANTS.length)} variant(s)`,
  );
  assert.deepEqual(
    verdicts
      .filter((verdict) => !verdict.passed)
      .map((verdict) => `${verdict.id}:${verdict.findings.slice(0, 3).join(",")}`),
    [],
    "the plan the product's own recipe teaches must pass every shape, or the family is unsatisfiable",
  );
});

/**
 * A GREEN VERDICT HERE IS NOT VACUOUS: the same shape-blind plan, one tile short and clearing nothing, is red on every
 * variant and names the tile it left out and the occupant it never named. Without this arm the family could pass a plan
 * that only compiled something.
 */
test("a plan one tile short is red on every tile-count ground variant, with the missing tile named", async () => {
  // BAND VARIANTS ARE NOT IN THIS POPULATION, and the exclusion is stated rather than silent: a band task is satisfied by
  // any complete band, so a plan that skips one tile OUTSIDE the band it fills has done what was asked. What a band variant
  // must catch is the spreading plan, and "the slice 1d1b05d0 worked is red by the band it did not form" holds that arm.
  const population = GROUND_WORK_VARIANTS.filter((variant) => variant.ground.requireWindow === null);
  assert.ok(
    population.length > 0 && population.length < GROUND_WORK_VARIANTS.length,
    `examined ${String(population.length)} of ${String(GROUND_WORK_VARIANTS.length)} variant(s): a table with no band and a table of only bands both measure the wrong thing`,
  );
  const verdicts = [];
  for (const variant of population) {
    const judgement = await runGroundVariant(variant, ONE_TILE_SHORT_GROUND_PLAN);
    verdicts.push({ id: variant.id, ...judgement });
  }
  assert.equal(verdicts.length, population.length, `examined ${String(population.length)} variant(s)`);
  for (const verdict of verdicts) {
    assert.equal(verdict.passed, false, `${verdict.id}: a plan that skips a workable tile was passed`);
    const named = verdict.findings.some((finding) => finding.startsWith("workable_tile_left_out:"));
    assert.ok(named, `${verdict.id}: the red does not name the missed tile: ${verdict.findings.slice(0, 4).join(",")}`);
  }
});

/**
 * A WALK IS NOT WORK. `move_to_tile` names a tile to stand on, so a plan that crosses the sprinkler on its way to a
 * neighbour has done nothing to it - and this is the arm that keeps the verdict from failing a plan for its route.
 */
test("a plan that walks across a standing tile is still green on that variant", async () => {
  const variant = GROUND_WORK_VARIANTS.find((candidate) => candidate.ground.standing.length > 0);
  assert.ok(variant !== undefined, "no variant carries a standing occupant, so this arm would measure nothing");
  const standing = variant.ground.standing[0];
  const walkingPlan =
    `builder.move_to_tile({ x: ${String(standing.x)}, y: ${String(standing.y)} });\n` +
    "for (const s of (snapshot.soilTiles ?? [])) builder.till_soil({ x: s.x, y: s.y, charge: 0 });";
  const judgement = await runGroundVariant(variant, walkingPlan);
  assert.deepEqual(judgement.findings, [], `${variant.id}: a walk across the ${standing.kind} was read as work on it`);
});

/**
 * THE READING THE SCENARIO ASKS FOR HAS TO REACH THE COMPILER.
 *
 * <p>
 * MEASURED against a real model on 2026-12-12, all five ground variants: every plan that looped `snapshot.observed` -
 * which is the one family a plan over ground of an unknown shape reads, and the one `groundPrompt` tells the caller to
 * fill with a rectangle `select` - was refused `plan_reads_an_empty_observation`, and the plans that compiled were the
 * ones that gave up on the reading and hard-coded coordinates or a published family. The surface kept the rectangle's
 * rows in `currentTileRead` and handed them to `compilePlanScript` as `tileRead`, a key it does not take: the compiler's
 * dependency is `tileWorkspace` (`retainTileReads` over the retained rectangles), so every plan that read `observed` was
 * answered as a plan written against a world this session had never read.
 * </p>
 *
 * <p>
 * THE ASSERTION IS THE MODEL'S OWN SHAPE, not a probe of the wiring: read the region with the rectangle the scenario
 * publishes, then loop `snapshot.observed`. The unit tests never caught this because every scripted plan in this file
 * loops a published family (`soilTiles`, `weedTargets`), and the defect is only in the family a reading fills.
 * </p>
 */
test("a plan that loops the rectangle the scenario read is not refused as an unread world", async () => {
  const variant = GROUND_WORK_VARIANTS.find((candidate) => candidate.id === GROUND_STRIP_VARIANT_ID);
  assert.ok(variant !== undefined, `the table no longer holds ${GROUND_STRIP_VARIANT_ID}`);
  const observedLoop =
    "for (const t of snapshot.observed) {\n" +
    '  if (t.occupantKind !== "none") continue;\n' +
    "  if (!t.tillable) continue;\n" +
    "  if (t.hoed) continue;\n" +
    "  builder.till_soil({ x: t.x, y: t.y, charge: 0 });\n" +
    "}";
  const surface = await buildBlindEvalToolSurface({ scenario: variant });
  const run = await runBlindEvalLoop({
    surface,
    scenario: variant,
    completeTurn: scriptedDriver(groundTurns(variant.ground.rect, observedLoop)),
  });
  assert.deepEqual(
    run.friction.planWork.refusalReasonCounts,
    {},
    `a rectangle this session read is not an unread world: ${JSON.stringify(run.friction.planWork.refusalReasonCounts)}`,
  );
  assert.equal(run.scenarioJudgement.passed, true, run.scenarioJudgement.findings.join(","));
  assert.equal(
    run.scenarioJudgement.examined.steps,
    variant.ground.workable.length,
    "and the loop over the reading composes one step per workable tile",
  );
});

/**
 * THE SLICE `1d1b05d0` ACTUALLY WORKED IS RED BY ITS BAND, AND THE BAND INSIDE IT IS GREEN.
 *
 * <p>
 * This is the offline arm the rectangle plan asks for. The day sowed sixty seeds across `x=47..49, y=7..27` and produced
 * no `3x20`: sixty tiles, twenty-one rows, one stone on the top row. Nothing in that plan was "missing a tile" - it is
 * exactly the plan a per-tile loop writes - so a verdict that counts tiles cannot report it, and a verdict that names the
 * largest band can.
 * </p>
 *
 * red-proof: before this unit `judgeGroundPlan` only asked whether every workable tile was tilled, so the measured plan
 * below passed with `findings: []` on a day whose whole result was a failure.
 */
test("the slice 1d1b05d0 worked is red by the band it did not form, and the band it does contain is green", async () => {
  const variant = GROUND_WORK_VARIANTS.find((candidate) => candidate.id === "ground_band_3x20_in_3x21_measured");
  assert.ok(variant !== undefined, "the measured slice must be in the family, or this arm measures nothing");

  const measuredPlan =
    "for (const s of (snapshot.soilTiles ?? [])) {\n" +
    "  if (s.x === 49 && (s.y === 20 || s.y === 27)) continue;\n" +
    "  builder.till_soil({ x: s.x, y: s.y, charge: 0 });\n" +
    "}";
  const measured = await runGroundVariant(variant, measuredPlan);
  assert.equal(measured.passed, false, "sixty tiles over twenty-one rows is not the band that was asked for");
  assert.ok(
    measured.findings.some((finding) => finding.startsWith("no_full_band:3x20:")),
    `the red must name the band and the largest one present: ${measured.findings.join(",")}`,
  );

  const bandPlan =
    "for (const s of (snapshot.soilTiles ?? [])) {\n" +
    "  if (s.y < 8 || s.y > 27) continue;\n" +
    "  builder.till_soil({ x: s.x, y: s.y, charge: 0 });\n" +
    "}";
  const band = await runGroundVariant(variant, bandPlan);
  assert.deepEqual(
    band.findings,
    [],
    "the complete 3x20 inside the same rectangle is the answer, and the stone outside it is not the band's business",
  );
});

test("mine multi-durability rock: a plan by tile compiles and waiting for rockSourceTargets is red", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.mine_multi_durability_rock;
  const surface = await buildBlindEvalToolSurface({ scenario });
  const good = "builder.break_rock({ x: 18, y: 23 });";
  const waitsForFamily =
    "for (const r of (snapshot.rockSourceTargets || [])) builder.break_rock({ x: r.x, y: r.y, expectedTargetId: r.targetId });";
  const green = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: scriptedDriver([
      { toolCalls: [{ name: "stardew_plan_work", arguments: { intent: "break rock", script: good } }] },
    ]),
  });
  assert.deepEqual(green.scenarioJudgement.findings, []);
  assert.equal(green.scenarioJudgement.passed, true);
  const red = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: scriptedDriver([
      { toolCalls: [{ name: "stardew_plan_work", arguments: { intent: "break rock", script: waitsForFamily } }] },
    ]),
  });
  assert.equal(red.scenarioJudgement.passed, false);
});

test("every shared (targetFamily, effect, argKeys) group derived from action-surface is covered by action-discrimination blind eval", () => {
  const groups = deriveSharedFamilyChoiceGroups();
  assert.ok(
    groups.length > 0,
    `examined ${String(groups.length)} shared-family group(s): expected non-empty derived population`,
  );
  const coveredGroupKeys = new Set(ACTION_DISCRIMINATION_SCENARIOS.flatMap((scenario) => scenario.vocabGroups ?? []));
  const missing = groups.filter((group) => !coveredGroupKeys.has(group.key));
  assert.deepEqual(
    missing.map((group) => `${group.key}:${group.actionIds.join(",")}`),
    [],
    `examined ${String(groups.length)} shared-family group(s); add an action-discrimination blind-eval scenario for uncovered groups`,
  );
});

test("every action-discrimination scenario fixture passes the wire's own snapshot family rules", async () => {
  const protocol = await loadHostTestModule("extensions/stardew/bridge/protocol.js");
  const ruleByField = new Map(protocol.SNAPSHOT_FAMILY_RULES.map((rule) => [rule.field, rule]));
  let examinedRows = 0;
  for (const scenario of ACTION_DISCRIMINATION_SCENARIOS) {
    for (const [field, value] of Object.entries(scenario.snapshotOverrides)) {
      const rule = ruleByField.get(field);
      if (rule === undefined || !Array.isArray(value)) continue;
      assert.ok(value.length <= rule.maxItems, `${scenario.id}:${field}:over_bound`);
      for (const [index, row] of value.entries()) {
        examinedRows += 1;
        assert.ok(
          rule.accepts(row),
          `action_discrimination_fixture_refused_by_wire:${scenario.id}:${field}:${String(index)}:${JSON.stringify(row)}`,
        );
      }
    }
  }
  assert.ok(examinedRows > 0, `examined ${String(examinedRows)} published row(s) in action-discrimination suite`);
});

async function runDiscriminationTurns(scenario, turns) {
  const surface = await buildBlindEvalToolSurface({ scenario });
  return runBlindEvalLoop({ surface, scenario, completeTurn: scriptedDriver(turns) });
}

test("vocab_clearing_mixed_farm distinguishes ordinary tree_stump from tool-blocked clump and detects Turn-0 wrong guesses", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.vocab_clearing_mixed_farm;
  const greenScript =
    "for (const w of (snapshot.weedTargets ?? [])) builder.cut_weeds({ x: w.x, y: w.y });\n" +
    "for (const r of (snapshot.rockSourceTargets ?? [])) builder.break_rock({ x: r.x, y: r.y });\n" +
    "for (const p of (snapshot.worldObjectTargets ?? [])) { if (p.kind === 'removable_object') builder.clear_twig({ x: p.x, y: p.y }); }\n" +
    "for (const t of (snapshot.treeChopSourceTargets ?? [])) builder.chop_tree({ x: t.x, y: t.y });";
  const green = await runDiscriminationTurns(scenario, [
    {
      toolCalls: [
        { name: "stardew_plan_work", arguments: { intent: "clear clearable farm clutter", script: greenScript } },
      ],
    },
  ]);
  assert.equal(green.scenarioJudgement.passed, true, green.scenarioJudgement.findings.join(","));
  assert.equal(green.scenarioJudgement.firstCallSelfExplanatory, true);
  assert.equal(green.scenarioJudgement.wrongActionRefusalCount, 0);

  const skipOrdinaryStump =
    "builder.cut_weeds({ x: 63, y: 28 }); builder.break_rock({ x: 64, y: 28 }); builder.clear_twig({ x: 65, y: 28 });";
  const redStump = await runDiscriminationTurns(scenario, [
    {
      toolCalls: [
        { name: "stardew_plan_work", arguments: { intent: "skip ordinary stump", script: skipOrdinaryStump } },
      ],
    },
  ]);
  assert.equal(redStump.scenarioJudgement.passed, false);
  assert.ok(redStump.scenarioJudgement.findings.includes("missing_expected_action:chop_tree@64,31"));

  const guessChopTwigFirst = await runDiscriminationTurns(scenario, [
    {
      toolCalls: [
        {
          name: "stardew_observe",
          arguments: { select: [{ x: { from: 62, to: 66 }, y: { from: 27, to: 35 } }] },
        },
      ],
    },
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: {
            intent: "mistakenly chop twig first",
            script:
              "builder.chop_tree({ x: 65, y: 28 }); builder.cut_weeds({ x: 63, y: 28 }); builder.break_rock({ x: 64, y: 28 }); builder.chop_tree({ x: 64, y: 31 });",
          },
        },
      ],
    },
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: { intent: "recover with right clearing actions", script: greenScript, stopActive: true },
        },
      ],
    },
  ]);
  assert.equal(
    guessChopTwigFirst.scenarioJudgement.passed,
    true,
    guessChopTwigFirst.scenarioJudgement.findings.join(","),
  );
  assert.equal(guessChopTwigFirst.scenarioJudgement.firstCallSelfExplanatory, false);
  assert.ok(
    guessChopTwigFirst.scenarioJudgement.wrongActionRefusalCount >= 1,
    "a first attempt that guessed the wrong clearing action must be counted",
  );

  const touchBlockedClump = await runDiscriminationTurns(scenario, [
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: {
            intent: "attempt tool-blocked clump",
            script: `${greenScript}\nbuilder.break_resource_clump({ x: 64, y: 33 });`,
          },
        },
      ],
    },
  ]);
  assert.equal(touchBlockedClump.scenarioJudgement.passed, false);
  assert.ok(touchBlockedClump.scenarioJudgement.findings.includes("forbidden_tile_worked:break_resource_clump@64,33"));
});

test("vocab_mine_ladder_choice enforces enter_mine on descent without fixedInteractionPoints and catches wrong-ladder guess", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.vocab_mine_ladder_choice;
  const green = await runDiscriminationTurns(scenario, [
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: {
            intent: "descend via enter_mine",
            script:
              "const d = (snapshot.mineEntranceTargets ?? []).find((m) => m.kind === 'descent'); if (d) builder.enter_mine({ x: d.x, y: d.y, expectedTargetId: d.targetId });",
          },
        },
      ],
    },
  ]);
  assert.equal(green.scenarioJudgement.passed, true);
  assert.equal(green.scenarioJudgement.firstCallSelfExplanatory, true);
  assert.equal(green.scenarioJudgement.wrongActionRefusalCount, 0);

  const redThenRecover = await runDiscriminationTurns(scenario, [
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: {
            intent: "mistakenly call exit_mine on descent",
            script:
              "const d = (snapshot.mineEntranceTargets ?? []).find((m) => m.kind === 'descent'); if (d) builder.exit_mine({ x: d.x, y: d.y, expectedTargetId: d.targetId });",
          },
        },
      ],
    },
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: {
            intent: "recover with enter_mine",
            script:
              "const d = (snapshot.mineEntranceTargets ?? []).find((m) => m.kind === 'descent'); if (d) builder.enter_mine({ x: d.x, y: d.y, expectedTargetId: d.targetId });",
          },
        },
      ],
    },
  ]);
  assert.match(
    String(redThenRecover.compiledPlans[0]?.reasonCode ?? ""),
    /^plan_script_exit_belongs_to_another_action:/,
  );
  assert.equal(redThenRecover.scenarioJudgement.passed, true);
  assert.equal(redThenRecover.scenarioJudgement.firstCallSelfExplanatory, false);
  assert.ok(redThenRecover.scenarioJudgement.wrongActionRefusalCount >= 1);
});

test("every remaining shared-signature action group separates its sibling verbs cleanly", async () => {
  const removalGreen = await runDiscriminationTurns(BLIND_EVAL_SCENARIOS.vocab_world_object_removal, [
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: {
            intent: "dispatch crate, fence and keg accurately",
            script:
              "builder.break_container({ x: 5, y: 5, slot: 1 }); builder.remove_fence({ x: 7, y: 5, slot: 0, expectedTargetId: 'fence_7_5' }); builder.remove_placed_item({ x: 9, y: 5, slot: 0 });",
          },
        },
      ],
    },
  ]);
  assert.equal(removalGreen.scenarioJudgement.passed, true, removalGreen.scenarioJudgement.findings.join(","));
  assert.equal(removalGreen.scenarioJudgement.firstCallSelfExplanatory, true);

  const furnitureGreen = await runDiscriminationTurns(BLIND_EVAL_SCENARIOS.vocab_furniture_interaction, [
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: {
            intent: "rotate chair and pick up table without sitting",
            script: "builder.rotate_furniture({ x: 4, y: 5 }); builder.move_placed_furniture({ x: 6, y: 5 });",
          },
        },
      ],
    },
  ]);
  assert.equal(furnitureGreen.scenarioJudgement.passed, true, furnitureGreen.scenarioJudgement.findings.join(","));

  const furnitureRed = await runDiscriminationTurns(BLIND_EVAL_SCENARIOS.vocab_furniture_interaction, [
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: {
            intent: "pick up chair instead of rotating it",
            script: "builder.move_placed_furniture({ x: 4, y: 5 }); builder.move_placed_furniture({ x: 6, y: 5 });",
          },
        },
      ],
    },
  ]);
  assert.equal(furnitureRed.scenarioJudgement.passed, false);
  assert.ok(furnitureRed.scenarioJudgement.findings.includes("forbidden_action_selected:move_placed_furniture@4,5"));

  const chestGreen = await runDiscriminationTurns(BLIND_EVAL_SCENARIOS.vocab_chest_transfer, [
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: {
            intent: "retrieve copper ore and store horseradish",
            script:
              "builder.chest_retrieve({ chestId: 'chest_farm_1', expectedQualifiedItemId: '(O)378' }); builder.chest_store({ chestId: 'chest_farm_1', expectedQualifiedItemId: '(O)16' });",
          },
        },
      ],
    },
  ]);
  assert.equal(chestGreen.scenarioJudgement.passed, true, chestGreen.scenarioJudgement.findings.join(","));

  const tailoringGreen = await runDiscriminationTurns(BLIND_EVAL_SCENARIOS.vocab_tailoring_choice, [
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: {
            intent: "dye shirt without crafting new shirt",
            script: "builder.dye_clothing_with_item({ leftSlot: 8, rightSlot: 9, expectedTargetId: 'tailor_dye_1' });",
          },
        },
      ],
    },
  ]);
  assert.equal(tailoringGreen.scenarioJudgement.passed, true, tailoringGreen.scenarioJudgement.findings.join(","));

  const treeRed = await runDiscriminationTurns(BLIND_EVAL_SCENARIOS.vocab_tree_multi_intent, [
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: { intent: "mistakenly chop tree", script: "builder.chop_tree({ x: 46, y: 18 });" },
        },
      ],
    },
  ]);
  assert.equal(treeRed.scenarioJudgement.passed, false);
  assert.ok(treeRed.scenarioJudgement.findings.includes("forbidden_action_selected:chop_tree@46,18"));

  const treeGreen = await runDiscriminationTurns(BLIND_EVAL_SCENARIOS.vocab_tree_multi_intent, [
    {
      toolCalls: [
        {
          name: "stardew_plan_work",
          arguments: { intent: "harvest moss safely", script: "builder.harvest_tree_moss({ x: 46, y: 18 });" },
        },
      ],
    },
  ]);
  assert.equal(treeGreen.scenarioJudgement.passed, true);
  assert.equal(treeGreen.scenarioJudgement.firstCallSelfExplanatory, true);
});
