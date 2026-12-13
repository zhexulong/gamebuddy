import { argumentCheck } from "./argument-check.mjs";
import { buildBlindEvalToolSurface, runBlindEvalLoop } from "./host-tool-blind-eval.mjs";

function summarize(samples) {
  const sum = (field) => samples.reduce((total, sample) => total + sample[field], 0);
  const planCalls = sum("planCalls");
  const emptyPlans = sum("emptyPlans");
  return {
    firstPlanRate: sum("first") / samples.length,
    planCalls,
    emptyPlans,
    emptyRate: planCalls ? emptyPlans / planCalls : null,
    inputChars: sum("inputChars"),
    toolCalls: sum("toolCalls"),
    argumentRejections: sum("rejected"),
    argumentRejectionRate: sum("toolCalls") ? sum("rejected") / sum("toolCalls") : null,
    schema: "ajv_surface_not_pi",
  };
}

async function sample({ scenario, completeTurn, history, arm }) {
  const surface = await buildBlindEvalToolSurface({ scenario });
  const { x, y, w, h } = scenario.ground.rect;
  const observed = await surface.executeTool("stardew_observe", {
    select: [{ x: { from: x, to: x + w - 1 }, y: { from: y, to: y + h - 1 } }],
  });
  const grid = observed.content.map((part) => part.text).join("");
  if (!grid.includes("图例：") || observed.details?.selectionRefusal) throw new Error("rectangle_not_measured");
  const renderFlat = (rows) =>
    rows.map((row) => "(" + row.x + "," + row.y + ") " + (row.tillable ? "tillable" : row.occupantKind)).join(" ");
  const initialWorldStateText = [
    history,
    surface.initialWorldStateText,
    arm === "flat" ? renderFlat(scenario.rectangleRows) : grid,
  ].join("\n");
  let inputChars = 0,
    rejected = 0;
  const valid = argumentCheck(surface.tools);
  const executeTool = async (name, args) => {
    if (valid(name, args) === false) {
      rejected++;
      return {
        content: [{ type: "text", text: "schema_mismatch" }],
        details: { reasonCode: "schema_mismatch", accepted: false },
      };
    }
    const answer = await surface.executeTool(name, args);
    if (arm === "flat" && name === "stardew_observe" && answer.content.some((part) => part.text?.includes("图例："))) {
      const cells = args.select.flatMap(({ x, y }) =>
        scenario.rectangleRows.filter(
          (row) => row.x >= x?.from && row.x <= x?.to && row.y >= y?.from && row.y <= y?.to,
        ),
      );
      if (!cells.length) throw new Error("flat_rectangle_not_measured");
      return { ...answer, content: [{ type: "text", text: renderFlat(cells) }] };
    }
    return answer;
  };
  const result = await runBlindEvalLoop({
    scenario,
    surface: { ...surface, initialWorldStateText, executeTool },
    completeTurn: (turn) => {
      inputChars += JSON.stringify(turn.messages).length;
      return completeTurn(turn);
    },
  });
  const plans = result.compiledPlans;
  const first = plans[0]?.planStatus === "compiled" && scenario.judge({ compiledPlans: plans.slice(0, 1) }).passed;
  return {
    first: Number(first),
    rejected,
    inputChars,
    planCalls: plans.length,
    toolCalls: result.toolCalls.length,
    emptyPlans: plans.filter((plan) => plan.reasonCode?.startsWith("plan_script_empty")).length,
  };
}

export async function pairedGroundEval({ scenario, pairs, completeTurn, history = "" }) {
  if (!Number.isSafeInteger(pairs) || pairs < 1) throw new Error("positive_pairs_required");
  if (!scenario.ground || !scenario.rectangleRows.length) throw new Error("ground_scenario_required");
  const results = { flat: [], current: [] };
  let currentOnly = 0,
    flatOnly = 0;
  for (let i = 0; i < pairs; i++) {
    for (const arm of i % 2 === 0 ? ["flat", "current"] : ["current", "flat"]) {
      results[arm].push(await sample({ scenario, completeTurn, history, arm }));
    }
    const difference = results.current[i].first - results.flat[i].first;
    if (difference > 0) currentOnly++;
    if (difference < 0) flatOnly++;
  }
  return {
    scenario: scenario.id,
    pairs,
    flatOnly,
    currentOnly,
    flat: summarize(results.flat),
    current: summarize(results.current),
  };
}
