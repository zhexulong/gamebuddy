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
    turns: sum("turns"),
    initialInputChars: sum("initialInputChars"),
    inputChars: sum("inputChars"),
    toolCalls: sum("toolCalls"),
    argumentRejections: sum("rejected"),
    argumentRejectionRate: sum("toolCalls") ? sum("rejected") / sum("toolCalls") : null,
    schema: "ajv_surface_not_pi",
  };
}

function coordinates(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith("图例："));
  if (start < 0) return text;
  const xs = lines[start + 1].trim().split(/\s+/);
  if (!xs.every((x) => /^-?\d+$/.test(x))) throw new Error("invalid_grid_columns");
  const grouped = new Map();
  let end = start + 2;
  for (; end < lines.length; end++) {
    const row = /^\s*(-?\d+):\s+(.+)$/.exec(lines[end]);
    if (!row) break;
    const cells = row[2].trim().split(/\s+/);
    if (cells.length !== xs.length) throw new Error("invalid_grid_row");
    for (const [i, symbol] of cells.entries()) {
      if (!grouped.has(symbol)) grouped.set(symbol, []);
      grouped.get(symbol).push("(" + xs[i] + "," + row[1] + ")");
    }
  }
  if (!grouped.size) throw new Error("flat_rectangle_not_measured");
  lines.splice(
    start,
    end - start,
    lines[start].replace("图例：", "符号："),
    ...[...grouped].map(([symbol, positions]) => symbol + " " + positions.join(" ")),
  );
  return lines.join("\n").replace("网格逐格给出位置", "列表逐格给出位置");
}

async function sample({ scenario, completeTurn, history, arm }) {
  const surface = await buildBlindEvalToolSurface({ scenario });
  const { x, y, w, h } = scenario.ground.rect;
  const observed = await surface.executeTool("stardew_observe", {
    select: [{ x: { from: x, to: x + w - 1 }, y: { from: y, to: y + h - 1 } }],
  });
  const grid = observed.content.map((part) => part.text).join("");
  if (!grid.includes("图例：") || observed.details?.selectionRefusal) throw new Error("rectangle_not_measured");
  const initialWorldStateText = [
    history,
    surface.initialWorldStateText,
    arm === "flat" ? coordinates(grid) : grid,
  ].join("\n");
  let turns = 0,
    initialInputChars = 0,
    inputChars = 0,
    rejected = 0;
  const diagnose = argumentCheck(surface.tools);
  const executeTool = async (name, args) => {
    if (diagnose(name, args)) {
      rejected++;
      return {
        content: [{ type: "text", text: "schema_mismatch" }],
        details: { reasonCode: "schema_mismatch", accepted: false },
      };
    }
    const answer = await surface.executeTool(name, args);
    if (arm === "flat" && name === "stardew_observe")
      return {
        ...answer,
        content: answer.content.map((part) =>
          typeof part.text === "string" ? { ...part, text: coordinates(part.text) } : part,
        ),
      };
    return answer;
  };
  const result = await runBlindEvalLoop({
    scenario,
    surface: { ...surface, initialWorldStateText, executeTool },
    completeTurn: (turn) => {
      const chars = JSON.stringify(turn.messages).length;
      if (turns === 0) initialInputChars = chars;
      turns++;
      inputChars += chars;
      return completeTurn(turn);
    },
  });
  const plans = result.compiledPlans;
  const first = plans[0]?.planStatus === "compiled" && scenario.judge({ compiledPlans: plans.slice(0, 1) }).passed;
  return {
    first: Number(first),
    turns,
    initialInputChars,
    rejected,
    inputChars,
    planCalls: plans.length,
    toolCalls: result.toolCalls.length,
    emptyPlans: plans.filter((plan) => plan.reasonCode?.startsWith("plan_script_empty")).length,
  };
}

export async function pairedGroundEval({
  scenario,
  pairs,
  completeTurn,
  createCompleter = () => completeTurn,
  history = "",
}) {
  if (!Number.isSafeInteger(pairs) || pairs < 1) throw new Error("positive_pairs_required");
  if (!scenario.ground || !scenario.rectangleRows.length) throw new Error("ground_scenario_required");
  const results = { flat: [], current: [] };
  let currentOnly = 0,
    flatOnly = 0;
  for (let i = 0; i < pairs; i++) {
    for (const arm of i % 2 === 0 ? ["flat", "current"] : ["current", "flat"]) {
      results[arm].push(await sample({ scenario, completeTurn: createCompleter(), history, arm }));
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
