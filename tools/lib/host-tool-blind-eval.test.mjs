import assert from "node:assert/strict";
import test from "node:test";

import { BLIND_EVAL_SCENARIOS, buildBlindEvalToolSurface, runBlindEvalLoop } from "./host-tool-blind-eval.mjs";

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
