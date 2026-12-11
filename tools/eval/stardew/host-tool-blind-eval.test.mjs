import assert from "node:assert/strict";
import test from "node:test";

import {
  ADVERTISED_TOOL_NAMES,
  BLIND_EVAL_BLOCKED_FAMILIES,
  BLIND_EVAL_SCENARIOS,
  buildBlindEvalToolSurface,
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
    "active_plan_in_flight:plan_watering_the_east_four:pass_stopActive_true_to_replace",
    "the code names the running programme and the argument that replaces it",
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
  assert.equal(preFixRun.friction.planWork.refusalReasonCounts.plan_script_empty_no_builder_call, 1);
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
