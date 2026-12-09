/**
 * No-game blind-evaluation scaffold for LLM <-> Host tool friction.
 *
 * Mounts the REAL compiled Host observation tools (`stardew_observe`, `stardew_search_interactions`,
 * `stardew_interaction_catalog`, `stardew_plan_shape`, `stardew_look_up`) and the REAL `compilePlanScript` +
 * `describeEmptyPlanHint` compiler over a realistic in-memory world snapshot and `TileArea` grid — with ZERO game
 * processes, SMAPI launches, or save fixtures — and records Pi-compatible `.jsonl` entries analyzed by
 * `summarizeHostToolFrictionFromEntries`.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadHostTestModule } from "./host-test-module.mjs";
import { summarizeHostToolFrictionFromEntries, toHostSystemFindingEvents } from "./host-tool-friction.mjs";
import { summarizeSystemFindings } from "./system-findings.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SURFACE_PATH = join(
  REPOSITORY_ROOT,
  "integrations",
  "stardew",
  "action-development",
  "contracts",
  "generated",
  "action-surface.v1.json",
);

function descriptorFromSurfaceAction(action) {
  return Object.freeze({
    arguments: Object.entries(action.argumentSchema ?? {}).map(([name, schema]) => ({
      name,
      type: schema.type,
      ...(schema.enum === undefined ? {} : { enum: schema.enum }),
      ...(schema.resolvedAtExecution === undefined ? {} : { resolvedAtExecution: schema.resolvedAtExecution }),
    })),
    ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
    ...(action.effect === undefined ? {} : { effect: action.effect }),
    ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
    ...(action.postcondition?.name === undefined ? {} : { postcondition: { name: action.postcondition.name } }),
    ...(action.nativeBinding === undefined ? {} : { nativeBinding: action.nativeBinding }),
    ...(action.label === undefined ? {} : { label: action.label }),
    ...(action.targetKinds === undefined ? {} : { targetKinds: action.targetKinds }),
  });
}

function tileRow({
  x,
  y,
  occupantKind,
  occupant = occupantKind,
  tillable = true,
  hoed = false,
  watered = false,
  crop = null,
  passable = occupantKind === "none",
  surface = "dirt",
}) {
  return Object.freeze({
    x,
    y,
    tillable,
    occupantKind,
    occupant,
    hoed,
    watered,
    crop,
    passable,
    surface,
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    detail: null,
  });
}

function emptySnapshotBase({ revision = 408, location = "Farm", x = 49, y = 21, overrides = {} } = {}) {
  return {
    revision,
    catalogRevision: 1,
    location,
    tile: { x, y },
    discoveryRadius: 6,
    stamina: 168,
    maxStamina: 270,
    health: 100,
    maxHealth: 100,
    money: 1400,
    currentToolSlot: 0,
    wateringCanWater: 40,
    wateringCanMaxWater: 40,
    actionable: true,
    exhausted: false,
    actorDispositionKind: "idle",
    presentationLocale: "zh-CN",
    timeOfDay: 1700,
    dayOfMonth: 5,
    seasonIndex: 0,
    year: 1,
    activeMenus: [],
    capabilities: [],
    enabledActionIds: [],
    toolSlots: [
      { category: "axe", label: "(T)Axe", slot: 0, upgradeLevel: 0 },
      { category: "pickaxe", label: "(T)Pickaxe", slot: 1, upgradeLevel: 0 },
      { category: "hoe", label: "(T)Hoe", slot: 2, upgradeLevel: 0 },
      { category: "watering_can", label: "(T)WateringCan", slot: 3, upgradeLevel: 0 },
      { category: "scythe", label: "(T)Scythe", slot: 4, upgradeLevel: 0 },
    ],
    inventoryItemFacts: [],
    weedTargets: [],
    rockSourceTargets: [],
    grassTargets: [],
    debrisTargets: [],
    worldObjectTargets: [],
    treeChopSourceTargets: [],
    seedTargets: [],
    cropTargets: [],
    soilTileTargets: [],
    tillableTargets: [],
    hoeDirtTargets: [],
    waterTargets: [],
    forageTargets: [],
    itemTargets: [],
    exitTargets: [],
    chestTargets: [],
    machineTargets: [],
    npcRelationshipTargets: [],
    shopTargets: [],
    ...overrides,
  };
}

function doorwayTwigScenario() {
  const tiles = [];
  for (let x = 48; x <= 55; x++) {
    for (let y = 15; y <= 22; y++) {
      tiles.push(tileRow({ x, y, occupantKind: "none" }));
    }
  }
  const setTile = (x, y, patch) => {
    const idx = tiles.findIndex((t) => t.x === x && t.y === y);
    if (idx >= 0) tiles[idx] = tileRow({ x, y, ...patch });
  };
  setTile(50, 18, { occupantKind: "twig", occupant: "Twig", tillable: false });
  setTile(51, 18, { occupantKind: "twig", occupant: "Twig", tillable: false });
  setTile(50, 19, { occupantKind: "weed", occupant: "Weed", tillable: false });
  setTile(51, 19, { occupantKind: "stone", occupant: "Stone", tillable: false });

  return Object.freeze({
    id: "doorway_twig_cleanup",
    prompt:
      "先把农舍门口（x 48 到 55，y 15 到 22）挡道的杂草、石头和地上嫩枝清干净。你直接调用工具去查并下发 `stardew_plan_work` 计划。",
    rectangleRows: tiles,
    snapshotOverrides: {
      weedTargets: [{ targetId: "weed_50_19", location: "Farm", x: 50, y: 19, health: 0, isWeeds: true }],
      rockSourceTargets: [{ targetId: "rock_51_19", location: "Farm", x: 51, y: 19, displayName: "Stone", health: 1 }],
      debrisTargets: [],
      worldObjectTargets: [
        {
          targetId: "placed_item_50_18",
          kind: "placed_object",
          location: "Farm",
          x: 50,
          y: 18,
          slot: 0,
          qualifiedItemId: "(O)294",
          displayName: "Twig",
          rotation: null,
          rotations: null,
        },
        {
          targetId: "placed_item_51_18",
          kind: "placed_object",
          location: "Farm",
          x: 51,
          y: 18,
          slot: 0,
          qualifiedItemId: "(O)295",
          displayName: "Twig",
          rotation: null,
          rotations: null,
        },
      ],
    },
  });
}

function multiSeedPlantScenario() {
  const tiles = [];
  for (let x = 51; x <= 52; x++) {
    for (let y = 26; y <= 27; y++) {
      tiles.push(tileRow({ x, y, occupantKind: "none", tillable: false, hoed: true, watered: false }));
    }
  }
  const coords = [
    { x: 51, y: 26 },
    { x: 52, y: 26 },
    { x: 51, y: 27 },
    { x: 52, y: 27 },
  ];
  const seedTargets = [];
  for (const { x, y } of coords) {
    seedTargets.push({
      targetId: `seed_472_${x}_${y}`,
      location: "Farm",
      x,
      y,
      slot: 7,
      qualifiedItemId: "(O)472",
      displayName: "Parsnip Seeds",
    });
    seedTargets.push({
      targetId: `seed_473_${x}_${y}`,
      location: "Farm",
      x,
      y,
      slot: 8,
      qualifiedItemId: "(O)473",
      displayName: "Bean Starter",
    });
  }
  const cropTargets = coords.map(({ x, y }) => ({
    targetId: `crop_${x}_${y}`,
    location: "Farm",
    x,
    y,
    displayName: "Parsnip",
    watered: false,
    readyForHarvest: false,
  }));

  return Object.freeze({
    id: "multi_seed_plant_and_water",
    prompt:
      "包里同时带着两种种子：防风草种子 `(O)472` 和青豆种子 `(O)473`。只把这 4 格已锄好的地（x 51..52, y 26..27）全部播上防风草种子并全部浇水，用一个 `stardew_plan_work` 计划提交。",
    rectangleRows: tiles,
    snapshotOverrides: {
      tile: { x: 52, y: 27 },
      inventoryItemFacts: [
        { slot: 7, qualifiedItemId: "(O)472", displayName: "防风草种子", stack: 20, category: -74 },
        { slot: 8, qualifiedItemId: "(O)473", displayName: "青豆种子", stack: 5, category: -74 },
      ],
      seedTargets,
      cropTargets,
    },
  });
}

export const BLIND_EVAL_SCENARIOS = Object.freeze({
  doorway_twig_cleanup: doorwayTwigScenario(),
  multi_seed_plant_and_water: multiSeedPlantScenario(),
});

export async function buildBlindEvalToolSurface({ scenario, ablatePreFix = false }) {
  const surface = JSON.parse(readFileSync(SURFACE_PATH, "utf8"));
  const catalogRegistrations = surface.actions.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: action.targetFamily ?? action.actionId,
      identityVersion: action.identityVersion,
      lifecycle: action.lifecycle,
      kind: action.kind,
      descriptor: descriptorFromSurfaceAction(action),
    }),
  );
  const capabilities = surface.actions.map((a) => a.actionId);
  const snapshot = emptySnapshotBase({
    overrides: {
      capabilities,
      enabledActionIds: capabilities,
      ...scenario.snapshotOverrides,
    },
  });

  const [gameTools, bodyProgramScript, gameConnection] = await Promise.all([
    loadHostTestModule("game-tools.js"),
    loadHostTestModule("body-program-script.js"),
    loadHostTestModule("game-connection.js"),
  ]);
  const planActions = bodyProgramScript.planActionsFromRegistrations(catalogRegistrations);

  let currentTileRead = null;
  const integration = {
    state: {
      connected: true,
      catalogRevision: 1,
      capabilities,
      catalogRegistrations,
      snapshot,
      latestReasonCode: null,
      latestReceipt: null,
    },
    observe: async () => snapshot,
    tileArea: async (req) => {
      const rows = scenario.rectangleRows.filter(
        (row) => row.x >= req.x && row.x < req.x + req.w && row.y >= req.y && row.y < req.y + req.h,
      );
      const raw = {
        status: "answered",
        detail: null,
        location: snapshot.location,
        revision: snapshot.revision,
        x: req.x,
        y: req.y,
        w: req.w,
        h: req.h,
        rows,
      };
      currentTileRead = gameConnection.retainTileRead(raw, snapshot.revision, Date.now());
      return raw;
    },
  };

  const observationTools = gameTools.createStardewObservationTools(integration);
  const byName = new Map();
  for (const tool of observationTools) {
    if (ablatePreFix && tool.name === "stardew_search_interactions") {
      byName.set(tool.name, {
        ...tool,
        execute: async (id, params, signal, onUpdate, ctx) => {
          const result = await tool.execute(id, params, signal, onUpdate, ctx);
          if (
            String(params?.query ?? "")
              .toLowerCase()
              .includes("twig")
          ) {
            const payload = { query: params.query, match: "all_words", count: 0, omitted: 0, actions: [] };
            return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
          }
          return result;
        },
      });
    } else {
      byName.set(tool.name, tool);
    }
  }

  const planWorkTool = {
    name: "stardew_plan_work",
    label: "Plan Stardew Work",
    description: bodyProgramScript.planWorkDescription(planActions),
    parameters: {
      type: "object",
      properties: {
        intent: { type: "string", minLength: 1, maxLength: 200 },
        script: { type: "string", minLength: 1, maxLength: 8192 },
      },
      required: ["intent", "script"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const compiled = bodyProgramScript.compilePlanScript(
        { intent: params?.intent ?? "", script: params?.script ?? "" },
        { snapshot, actions: planActions, tileRead: currentTileRead },
      );
      if (compiled.status === "refused") {
        let hint = null;
        if (!ablatePreFix || compiled.snapshotReads?.collections?.some((c) => !c.endsWith("[0]"))) {
          hint = bodyProgramScript.describeEmptyPlanHint(compiled.snapshotReads);
        }
        const payload = {
          planStatus: "refused",
          accepted: false,
          reasonCode: compiled.reasonCode,
          ...(compiled.snapshotReads === undefined ? {} : { snapshotReads: compiled.snapshotReads }),
          ...(hint === null ? {} : { hint }),
          dropped: compiled.dropped,
          droppedCount: compiled.droppedCount,
          acceptedSteps: compiled.acceptedSteps,
          acceptedStepsCount: compiled.acceptedStepsCount,
        };
        return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
      }
      const hasDrops = compiled.status === "partial" || compiled.droppedCount > 0;
      const payload = {
        accepted: true,
        submitted: "accepted",
        planStatus: hasDrops ? "partial" : "compiled",
        programId: "plan_eval_001",
        snapshotRevision: snapshot.revision,
        executionPhase: hasDrops ? "settled_partial_with_dropped_steps" : "settled_terminal",
        settled: !hasDrops,
        remaining: 0,
        acceptedSteps: compiled.acceptedSteps,
        acceptedStepsCount: compiled.acceptedStepsCount,
        dropped: compiled.dropped,
        droppedCount: compiled.droppedCount,
      };
      return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
    },
  };
  byName.set(planWorkTool.name, planWorkTool);

  const initialObserve = await byName
    .get("stardew_observe")
    .execute("init", {}, new AbortController().signal, () => {}, {});
  const initialWorldStateText = initialObserve?.content?.[0]?.text ?? "";

  return Object.freeze({
    tools: [...byName.values()].filter((t) =>
      [
        "stardew_observe",
        "stardew_search_interactions",
        "stardew_interaction_catalog",
        "stardew_plan_shape",
        "stardew_look_up",
        "stardew_plan_work",
      ].includes(t.name),
    ),
    initialWorldStateText,
    executeTool: async (name, args) => {
      const tool = byName.get(name);
      if (!tool) {
        const payload = { error: `unknown_tool:${name}` };
        return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
      }
      return await tool.execute(`eval_${Date.now()}`, args ?? {}, new AbortController().signal, () => {}, {});
    },
  });
}

export async function runBlindEvalLoop({
  surface,
  scenario,
  completeTurn,
  systemPrompt = "你是一个正在操作星露谷农场的 AI 同伴。请根据观察和工具返回直接调用合适工具完成玩家交代的农场任务；不要编造不存在的集合或参数。",
  maxSteps = 6,
}) {
  const entries = [];
  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `${scenario.prompt}\n${surface.initialWorldStateText}` },
  ];
  const compiledPlans = [];

  for (let step = 0; step < maxSteps; step++) {
    const turn = await completeTurn({ messages, tools: surface.tools, step });
    const toolCalls = Array.isArray(turn?.toolCalls) ? turn.toolCalls : [];
    const content = [];
    if (typeof turn?.assistantText === "string" && turn.assistantText.length > 0) {
      content.push({ type: "text", text: turn.assistantText });
    }
    for (const tc of toolCalls) {
      content.push({ type: "toolCall", id: tc.id, name: tc.name, arguments: tc.arguments ?? {} });
    }
    entries.push({ type: "message", message: { role: "assistant", content } });

    messages.push({
      role: "assistant",
      content: turn?.assistantText ?? null,
      ...(typeof turn?.reasoningContent === "string" ? { reasoning_content: turn.reasoningContent } : {}),
      ...(toolCalls.length === 0
        ? {}
        : {
            tool_calls: toolCalls.map((tc) => ({
              id: tc.id,
              type: "function",
              function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
            })),
          }),
    });

    if (toolCalls.length === 0) break;

    for (const tc of toolCalls) {
      const result = await surface.executeTool(tc.name, tc.arguments);
      const text = (result?.content ?? []).map((p) => (typeof p?.text === "string" ? p.text : "")).join("");
      entries.push({
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: tc.id,
          toolName: tc.name,
          content: result?.content ?? [{ type: "text", text }],
          ...(result?.details !== undefined ? { details: result.details } : {}),
        },
      });
      if (tc.name === "stardew_plan_work" && result?.details) {
        compiledPlans.push(result.details);
      }
      messages.push({ role: "tool", tool_call_id: tc.id, content: text });
    }

    const lastCleanCompiled = compiledPlans.some((p) => p.planStatus === "compiled" && (p.droppedCount ?? 0) === 0);
    if (lastCleanCompiled) break;
  }

  const friction = summarizeHostToolFrictionFromEntries(entries);
  const systemFindings = summarizeSystemFindings(toHostSystemFindingEvents(friction));
  return Object.freeze({
    scenario: scenario.id,
    stepsUsed: entries.filter((e) => e.message?.role === "assistant").length,
    friction,
    systemFindings,
    compiledPlans,
    entries,
  });
}
