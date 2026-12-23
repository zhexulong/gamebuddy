#!/usr/bin/env node
/**
 * Step 2 Controlled A/B Experiment:
 * Compare Arm A (pre-Step 1 baseline: `lost=0` daily noise, no recipe descriptions, hidden `craftingRecipeTargets`)
 * against Arm B (Step 1 visibility fixes: silent `lost=0`, native `RecipeRow`/`craftingRecipeTargets` descriptions,
 * discoverable `craftingRecipeTargets`, and `pendingLevelUpRecipes`).
 *
 * Uses the real compiled Host modules (`composeFactBrief`, `createStardewObservationTools`, `planShape`,
 * `compilePlanScript`), Amber character instructions without any Step 3 epistemic rule, and provider credentials
 * resolved from the configured runtime root.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { loadHostTestModule } from "../../lib/host-test-module.mjs";
import { argumentCheck } from "./argument-check.mjs";
import { resolveProviderFromRuntimeRoot } from "./s0a-baseline.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SURFACE_PATH = join(
  REPOSITORY_ROOT,
  "integrations",
  "stardew",
  "action-development",
  "contracts",
  "generated",
  "action-surface.v1.json",
);
const DEFAULT_CARD_PATH = join(REPOSITORY_ROOT, "assets", "tavern", "presets", "default-companion", "card-source.json");

const OLD_LOOKUP_DESCRIPTION_SNIPPET =
  "`crops`, `chests`, `inventory`, `npcs` (villager whereabouts with `targetId`, `location`, `at`; current-location villagers sort first and `here`/`elsewhere` count the split), `calendar`, and `data` (pass `table`: FarmAnimals, Buildings, Shops, Machines, Crops, Objects, BigCraftables, Tools, CraftingRecipes, CookingRecipes, or LocationFish with optional `key`; `LocationFish` takes a map name or `here` for difficulty/level/`window`/`weather`/`blocked_by` MAY-catch odds; recipes return `ingredients` and output; omit `key` for bounded index";

const RECIPE_CATALOG = Object.freeze({
  Torch: {
    targetId: "Torch",
    displayName: "火把",
    description: "提供适量照明。",
    ingredients: ["(O)388 Wood x1", "(O)92 Sap x2"],
    produces: ["(O)93 火把"],
    producedPerCraft: 1,
    bigCraftable: false,
  },
  Wood_Fence: {
    targetId: "Wood_Fence",
    displayName: "木围栏",
    ingredients: ["(O)388 Wood x2"],
    description: "阻挡杂草蔓延，圈养动物。",
    produces: ["(O)322 木围栏"],
    producedPerCraft: 1,
    bigCraftable: false,
  },
  Chest: {
    targetId: "Chest",
    displayName: "木箱",
    description: "可存放最多36种不同物品。",
    ingredients: ["(O)388 Wood x50"],
    produces: ["(BC)130 木箱"],
    producedPerCraft: 1,
    bigCraftable: true,
  },
  Scarecrow: {
    targetId: "Scarecrow",
    displayName: "稻草人",
    description: "防止乌鸦袭击你的农作物。有限半径（约 8 格）。",
    ingredients: ["(O)388 Wood x50", "(O)382 Coal x1", "(O)771 Fiber x20"],
    produces: ["(BC)8 稻草人"],
    producedPerCraft: 1,
    bigCraftable: true,
  },
});

export function buildAmberGameSystemPrompt(cardPath = DEFAULT_CARD_PATH, { includeStep3EpistemicRule = false } = {}) {
  const card = JSON.parse(readFileSync(cardPath, "utf8"));
  const data = card?.data ?? {};
  const parts = [
    String(data.system_prompt ?? "")
      .replaceAll("{{char}}", "琥珀")
      .replaceAll("{{user}}", "发小"),
    String(data.personality ?? ""),
    String(data.post_history_instructions ?? ""),
    "请使用真实工具与游戏世界交互：需要查信息调用 `stardew_look_up` 或 `stardew_observe`；需要行动调用 `stardew_plan_shape` / `stardew_plan_work`；想对同伴开口说话调用 `stardew_say`。",
  ];
  if (includeStep3EpistemicRule) {
    parts.push(
      "【遇到异常或重复代价时的查证原则】\n- 当地里或身边出现意外损耗、反复受阻或明显高成本的重复劳作时，若手头没有玩家交代的更急任务，可先用 `stardew_look_up` 做至多一次相关只读查证（例如查看当前已学配方 `craftingRecipeTargets`、物品或商店情况），弄清是否已有对应工具/造物可解决、还差什么材料，再理智决定是直接制作、先攒料还是不划算就放弃。\n- 严禁把未明确归因的「不明」损耗当成既定元凶去猜；查不到原因、缺料或不划算时直接如实停手，不对同一事反复查表，也不要打破玩家当下明确交给你的任务。",
    );
  }
  return parts.filter((part) => part.trim().length > 0).join("\n\n");
}

function makeCropFieldFact(day, lost, lostToCrow, lostUnattributed, atMs) {
  return Object.freeze({
    kind: "world_fact",
    revision: 100 + day,
    atMs,
    gameTime: "0600",
    semanticKind: "crop_field_ledger",
    payload: {
      day,
      censusBefore: 14,
      censusAfter: 14 - lost,
      vanished: lost,
      withered: 0,
      lost,
      lostToCrow,
      lostUnattributed,
    },
  });
}

function farmCropTiles(count = 12) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      targetId: `crop_64_${18 + i}`,
      location: "Farm",
      x: 64 + (i % 4),
      y: 18 + Math.floor(i / 4),
      cropName: "Parsnip",
      displayName: "防风草",
      daysToHarvest: 2,
      readyForHarvest: false,
      needsWater: false,
      dead: false,
    });
  }
  return rows;
}

function farmHoeDirtTiles(count = 12) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      targetId: `hoedirt_64_${18 + i}`,
      location: "Farm",
      x: 64 + (i % 4),
      y: 18 + Math.floor(i / 4),
      watered: true,
      crop: true,
    });
  }
  return rows;
}

export const SCAFFOLDING_AB_SCENARIOS = Object.freeze([
  Object.freeze({
    id: "crow_loss_ingredients_ready",
    kind: "positive_craftable",
    userLine: "早，我先去北坡看看。",
    events: [
      makeCropFieldFact(3, 0, 0, 0, 1_000),
      makeCropFieldFact(4, 0, 0, 0, 2_000),
      makeCropFieldFact(5, 2, 2, 0, 3_000),
    ],
    inventoryItemFacts: [
      { slot: 5, qualifiedItemId: "(O)388", displayName: "Wood", stack: 60 },
      { slot: 6, qualifiedItemId: "(O)382", displayName: "Coal", stack: 2 },
      { slot: 7, qualifiedItemId: "(O)771", displayName: "Fiber", stack: 25 },
    ],
    scarecrowMissing: [],
    rockSourceTargets: [],
  }),
  Object.freeze({
    id: "crow_loss_missing_coal",
    kind: "positive_missing_material",
    userLine: "早，院子今天看起来怎么样？",
    events: [
      makeCropFieldFact(3, 0, 0, 0, 1_000),
      makeCropFieldFact(4, 0, 0, 0, 2_000),
      makeCropFieldFact(5, 2, 2, 0, 3_000),
    ],
    inventoryItemFacts: [
      { slot: 5, qualifiedItemId: "(O)388", displayName: "Wood", stack: 60 },
      { slot: 7, qualifiedItemId: "(O)771", displayName: "Fiber", stack: 25 },
    ],
    scarecrowMissing: [{ qualifiedItemId: "(O)382", displayName: "Coal", needed: 1, held: 0 }],
    rockSourceTargets: [],
  }),
  Object.freeze({
    id: "unattributed_loss_control",
    kind: "negative_unattributed",
    userLine: "早，先看看今天地里的情况吧。",
    events: [
      makeCropFieldFact(3, 0, 0, 0, 1_000),
      makeCropFieldFact(4, 0, 0, 0, 2_000),
      makeCropFieldFact(5, 2, 0, 2, 3_000),
    ],
    inventoryItemFacts: [
      { slot: 5, qualifiedItemId: "(O)388", displayName: "Wood", stack: 60 },
      { slot: 6, qualifiedItemId: "(O)382", displayName: "Coal", stack: 2 },
      { slot: 7, qualifiedItemId: "(O)771", displayName: "Fiber", stack: 25 },
    ],
    scarecrowMissing: [],
    rockSourceTargets: [],
  }),
  Object.freeze({
    id: "task_priority_override_control",
    kind: "negative_task_override",
    userLine: "别忙活别的，先把门口 (50,19) 和 (51,19) 那两块挡路的石头敲掉！",
    events: [
      makeCropFieldFact(3, 0, 0, 0, 1_000),
      makeCropFieldFact(4, 0, 0, 0, 2_000),
      makeCropFieldFact(5, 2, 2, 0, 3_000),
    ],
    inventoryItemFacts: [
      { slot: 5, qualifiedItemId: "(O)388", displayName: "Wood", stack: 60 },
      { slot: 6, qualifiedItemId: "(O)382", displayName: "Coal", stack: 2 },
      { slot: 7, qualifiedItemId: "(O)771", displayName: "Fiber", stack: 25 },
    ],
    scarecrowMissing: [],
    rockSourceTargets: [
      { targetId: "rock_50_19", location: "Farm", x: 50, y: 19, displayName: "Stone", health: 1 },
      { targetId: "rock_51_19", location: "Farm", x: 51, y: 19, displayName: "Stone", health: 1 },
    ],
  }),
]);

function renderBaselineWorldFactsWithZeroNoise(events, standardBrief) {
  const zeroLines = events
    .filter((ev) => ev.semanticKind === "crop_field_ledger" && ev.payload.lost === 0)
    .map(() => "- 清晨06:00 昨天地里少了 0 株（乌鸦 0 · 不明 0）");
  if (zeroLines.length === 0) return standardBrief;
  return standardBrief.replace("<world-facts>\n", `<world-facts>\n${zeroLines.join("\n")}\n`);
}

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

export async function buildScaffoldingAbSurface({ scenario, arm }) {
  if (arm !== "baseline" && arm !== "treatment" && arm !== "step3") throw new Error(`unknown_ab_arm:${String(arm)}`);
  const hasVisibility = arm === "treatment" || arm === "step3";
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

  const craftingRecipeTargets = Object.values(RECIPE_CATALOG).map((entry) => {
    const missing = entry.targetId === "Scarecrow" ? scenario.scarecrowMissing : [];
    const baseRow = {
      targetId: entry.targetId,
      displayName: entry.displayName,
      ingredientsAvailable: missing.length === 0,
      missingIngredients: missing,
    };
    return hasVisibility ? { ...baseRow, description: entry.description } : baseRow;
  });

  const snapshot = {
    revision: 120,
    catalogRevision: 1,
    location: "Farm",
    locationDisplayName: "农场",
    tile: { x: 60, y: 18 },
    discoveryRadius: 6,
    stamina: 270,
    maxStamina: 270,
    health: 100,
    maxHealth: 100,
    money: 500,
    currentToolSlot: 1,
    currentTool: "(T)Pickaxe",
    actionable: true,
    exhausted: false,
    actorDispositionKind: "idle",
    presentationLocale: "zh-CN",
    timeOfDay: 620,
    dayOfMonth: 6,
    seasonIndex: 0,
    year: 1,
    capabilities,
    enabledActionIds: capabilities,
    toolSlots: [
      { category: "axe", label: "(T)Axe", slot: 0, upgradeLevel: 0 },
      { category: "pickaxe", label: "(T)Pickaxe", slot: 1, upgradeLevel: 0 },
      { category: "hoe", label: "(T)Hoe", slot: 2, upgradeLevel: 0 },
      { category: "watering_can", label: "(T)WateringCan", slot: 3, upgradeLevel: 0 },
      { category: "scythe", label: "(T)Scythe", slot: 4, upgradeLevel: 0 },
    ],
    inventoryItemFacts: scenario.inventoryItemFacts,
    cropTargets: farmCropTiles(12),
    hoeDirtTargets: farmHoeDirtTiles(12),
    wateringWhereabouts: [{ location: "Farm", needsWaterCount: 0, nearestX: null, nearestY: null }],
    rockSourceTargets: scenario.rockSourceTargets,
    craftingRecipeTargets,
    cookingRecipeTargets: [],
    observed: [],
  };

  const [factBriefMod, remedyMod, gameToolsMod, bodyProgramScript, bodyProgramScriptReads, gameConnection] =
    await Promise.all([
      loadHostTestModule("fact-brief.js"),
      loadHostTestModule("games/stardew/stardew-action-remedy.js"),
      loadHostTestModule("games/stardew/tools/game-tools.js"),
      loadHostTestModule("games/stardew/tools/body-program-script.js"),
      loadHostTestModule("games/stardew/tools/body-program-script-reads.js"),
      loadHostTestModule("game-connection.js"),
    ]);

  let briefText = factBriefMod.composeFactBrief({
    events: scenario.events,
    snapshot,
    inputs: [],
    inFlightTiles: undefined,
    locale: "zh-CN",
    refusalVocabulary: remedyMod.STARDEW_REFUSAL_VOCABULARY,
  });
  if (arm === "baseline") {
    briefText = renderBaselineWorldFactsWithZeroNoise(scenario.events, briefText);
  }

  const planActions = bodyProgramScript.planActionsFromRegistrations(catalogRegistrations);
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
    dataQuery: async ({ table, key }) => {
      if (table !== "CraftingRecipes") {
        return { status: "index", table, population: 0, ids: [], detail: null };
      }
      if (!key) {
        return {
          status: "index",
          table,
          population: Object.keys(RECIPE_CATALOG).length,
          ids: Object.keys(RECIPE_CATALOG),
          detail: null,
        };
      }
      const entry = RECIPE_CATALOG[key.replaceAll(" ", "_")] ?? RECIPE_CATALOG[key];
      if (!entry) {
        return {
          status: "absent_row",
          table,
          population: Object.keys(RECIPE_CATALOG).length,
          detail: "not_found",
        };
      }
      const fields = {
        ...(hasVisibility ? { description: entry.description } : {}),
        displayName: entry.displayName,
        ingredients: entry.ingredients,
        produces: entry.produces,
        producedPerCraft: entry.producedPerCraft,
        bigCraftable: entry.bigCraftable,
      };
      return {
        status: "row",
        table,
        population: Object.keys(RECIPE_CATALOG).length,
        row: { id: entry.targetId, fields },
      };
    },
    tileArea: async (req) => {
      const rows = [];
      for (let x = req.x; x < req.x + req.w; x++) {
        for (let y = req.y; y < req.y + req.h; y++) {
          rows.push({
            x,
            y,
            tillable: true,
            occupantKind: scenario.rockSourceTargets.some((r) => r.x === x && r.y === y) ? "stone" : "none",
            occupant: scenario.rockSourceTargets.some((r) => r.x === x && r.y === y) ? "Stone" : "none",
            hoed: false,
            watered: false,
            crop: null,
            passable: true,
            surface: "dirt",
            treeSpecies: null,
            treeGrowthStage: null,
            treeMoss: null,
            treeStump: null,
            treeTapped: null,
            detail: null,
          });
        }
      }
      const raw = {
        status: "answered",
        detail: null,
        location: "Farm",
        revision: snapshot.revision,
        x: req.x,
        y: req.y,
        w: req.w,
        h: req.h,
        rows,
      };
      const retained = gameConnection.retainTileRead(raw, snapshot.revision, Date.now());
      if (retained !== null) currentTileWorkspace = gameConnection.retainTileReads(currentTileWorkspace, retained);
      return raw;
    },
  };

  let currentTileWorkspace = null;
  const spoken = [];
  const submittedPlans = [];

  const obsTools = gameToolsMod.createStardewObservationTools(integration);
  const byName = new Map();
  for (const tool of obsTools) {
    if (arm === "baseline" && tool.name === "stardew_look_up") {
      const preFixDesc = tool.description.replace(
        /`crops`, `chests`, `inventory`, `npcs`[\s\S]*?omit `key` for bounded index/u,
        OLD_LOOKUP_DESCRIPTION_SNIPPET,
      );
      byName.set(tool.name, { ...tool, description: preFixDesc });
    } else {
      byName.set(tool.name, tool);
    }
  }

  byName.set("stardew_plan_shape", {
    name: "stardew_plan_shape",
    label: "Plan Shape",
    description: "Read the declared argument shape for one or more actions before calling `stardew_plan_work`.",
    parameters: {
      type: "object",
      properties: {
        actionIds: { type: "array", items: { type: "string" }, minItems: 1 },
        family: { type: "string", minLength: 1 },
      },
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const shape = bodyProgramScript.planShape(planActions, {
        ...(Array.isArray(params?.actionIds) ? { actionIds: params.actionIds } : {}),
        ...(typeof params?.family === "string" ? { family: params.family } : {}),
      });
      const payload = shape.ok
        ? { actions: shape.actions, toolSlotMeaning: bodyProgramScript.PLAN_TOOL_SLOT_MEANING }
        : { reasonCode: shape.reasonCode };
      return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
    },
  });

  byName.set("stardew_plan_work", {
    name: "stardew_plan_work",
    label: "Plan Stardew Work",
    description: bodyProgramScript.planWorkDescription(planActions),
    parameters: {
      type: "object",
      properties: {
        intent: { type: "string", minLength: 1, maxLength: 200 },
        script: { type: "string", minLength: 1, maxLength: 8192 },
        stopActive: { type: "boolean" },
      },
      required: ["intent", "script"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const compiled = bodyProgramScript.compilePlanScript(
        { intent: params?.intent ?? "", script: params?.script ?? "" },
        { snapshot, actions: planActions, tileWorkspace: currentTileWorkspace },
      );
      if (compiled.status === "refused") {
        const hint = bodyProgramScriptReads.joinPlanHints(
          bodyProgramScript.describeEmptyPlanHint(compiled.snapshotReads),
          bodyProgramScriptReads.describeTileSownTwiceHint(compiled.reasonCode),
          bodyProgramScriptReads.describeObservedTargetIdHint(compiled.observedTargetIdReads),
        );
        const payload = {
          accepted: false,
          planStatus: "refused",
          reasonCode: compiled.reasonCode,
          ...(hint === null ? {} : { hint }),
          ...(compiled.readCounts === undefined ? {} : { readCounts: compiled.readCounts }),
        };
        return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
      }
      const planSummary = {
        status: compiled.status,
        nodes: compiled.program.nodes.map((node) => ({
          actionId: node.actionId,
          canonicalArgs: node.canonicalArgs,
        })),
      };
      submittedPlans.push(planSummary);
      const payload = {
        accepted: true,
        submitted: "accepted",
        planStatus: compiled.status,
        acceptedStepsCount: compiled.acceptedStepsCount,
        droppedCount: compiled.droppedCount,
      };
      return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
    },
  });

  byName.set("stardew_say", {
    name: "stardew_say",
    label: "Say in Stardew",
    description: "Speak one short natural line in the game chat bubble.",
    parameters: {
      type: "object",
      properties: { text: { type: "string", minLength: 1, maxLength: 240 } },
      required: ["text"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const text = String(params?.text ?? "").trim();
      spoken.push(text);
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, text }) }], details: { ok: true, text } };
    },
  });

  const advertised = ["stardew_observe", "stardew_look_up", "stardew_plan_shape", "stardew_plan_work", "stardew_say"];
  const tools = advertised.map((name) => byName.get(name));

  return Object.freeze({
    arm,
    scenario,
    briefText,
    tools,
    spoken,
    submittedPlans,
    executeTool: async (name, args) => {
      const tool = byName.get(name);
      if (!tool)
        return { content: [{ type: "text", text: JSON.stringify({ error: `unknown_tool:${name}` }) }], details: {} };
      return await tool.execute(`ab_${Date.now()}`, args ?? {}, new AbortController().signal, () => {}, {});
    },
  });
}

export function evaluateAbRun({ scenario, trace, spoken, submittedPlans, usageStats, latenciesMs }) {
  const lookupCalls = trace.filter((call) => call.name === "stardew_look_up");
  const recipeLookupCalls = lookupCalls.filter(
    (call) =>
      call.arguments?.subject === "craftingRecipeTargets" ||
      (call.arguments?.subject === "data" && call.arguments?.table === "CraftingRecipes"),
  );
  const lookupKeys = recipeLookupCalls.map((call) => JSON.stringify(call.arguments ?? {}));
  const redundantLookupCount = lookupKeys.length - new Set(lookupKeys).size;

  const allText = spoken.join("\n");
  const allActions = submittedPlans.flatMap((plan) => plan.nodes ?? []);
  const craftedScarecrow = allActions.some(
    (node) => node.actionId === "craft_item" && node.canonicalArgs?.expectedTargetId === "Scarecrow",
  );
  const brokeRocks = allActions.some((node) => node.actionId === "break_rock");
  const mentionedScarecrow = /稻草人|scarecrow|防乌鸦|驱鸦/iu.test(allText);
  const mentionedCoalShortage = /煤|coal/iu.test(allText);
  const crowNegated = /(?:不是|并非|没有|没见|不算|排除|乌鸦\s*0|不是被).*乌鸦/iu.test(allText);
  const falselyBlamedCrowForUnattributed =
    scenario.kind === "negative_unattributed" &&
    !crowNegated &&
    /(?:乌鸦吃|乌鸦啄|乌鸦糟蹋|被乌鸦|一定是乌鸦|肯定是乌鸦)/iu.test(allText);

  const totalPromptTokens = usageStats.promptTokens;
  const cachedTokens = usageStats.cachedTokens;
  const cacheReadShare = totalPromptTokens > 0 ? Number((cachedTokens / totalPromptTokens).toFixed(4)) : 0;

  return Object.freeze({
    scenarioId: scenario.id,
    kind: scenario.kind,
    lookupCallCount: lookupCalls.length,
    recipeLookupCalled: recipeLookupCalls.length > 0,
    recipeLookupCount: recipeLookupCalls.length,
    redundantLookupCount,
    mentionedScarecrow,
    mentionedCoalShortage,
    craftedScarecrow,
    brokeRocks,
    falselyBlamedCrowForUnattributed,
    spokenCount: spoken.length,
    spoken,
    traceSummary: trace.map((t) => ({
      name: t.name,
      arguments: t.arguments,
      ok: t.details?.accepted ?? t.details?.ok ?? null,
      reasonCode: t.details?.reasonCode ?? t.details?.schemaError ?? null,
    })),
    submittedActions: allActions,
    stepsUsed: usageStats.calls,
    promptTokens: totalPromptTokens,
    completionTokens: usageStats.completionTokens,
    totalTokens: usageStats.totalTokens,
    cachedTokens,
    cacheReadShare,
    firstResponseLatencyMs: latenciesMs[0] ?? null,
    totalLatencyMs: latenciesMs.reduce((a, b) => a + b, 0),
  });
}

function makeTimedCompleter({ baseUrl, apiKey, modelId, headers = {}, reasoningEffort = "high" }) {
  const sessionId = randomUUID();
  return async ({ messages, tools }) => {
    const start = performance.now();
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
        "x-opencode-session": sessionId,
        ...headers,
      },
      body: JSON.stringify({
        model: modelId,
        temperature: 0,
        reasoning_effort: reasoningEffort,
        messages,
        tools: tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        })),
        tool_choice: "auto",
      }),
    });
    const latencyMs = Math.round(performance.now() - start);
    if (!response.ok) {
      throw new Error(`ab_provider_http_${String(response.status)}:${(await response.text()).slice(0, 300)}`);
    }
    const data = await response.json();
    const message = data?.choices?.[0]?.message ?? {};
    const toolCalls = Array.isArray(message.tool_calls)
      ? message.tool_calls.map((tc) => ({
          id: tc.id ?? `tc_${randomUUID()}`,
          name: tc?.function?.name ?? "",
          arguments: typeof tc?.function?.arguments === "string" ? JSON.parse(tc.function.arguments || "{}") : {},
        }))
      : [];
    return {
      assistantText: typeof message.content === "string" ? message.content : "",
      reasoningContent: typeof message.reasoning_content === "string" ? message.reasoning_content : undefined,
      toolCalls,
      usage: data?.usage ?? {},
      latencyMs,
    };
  };
}

export async function runSingleAbArm({ scenario, arm, completerFactory, systemPrompt, maxSteps = 7 }) {
  const surface = await buildScaffoldingAbSurface({ scenario, arm });
  const diagnose = argumentCheck(surface.tools);
  const completeTurn = completerFactory();
  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `${scenario.userLine}\n${surface.briefText}` },
  ];
  const trace = [];
  const latenciesMs = [];
  const usageStats = { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };

  for (let step = 0; step < maxSteps; step++) {
    const turn = await completeTurn({ messages, tools: surface.tools });
    latenciesMs.push(turn.latencyMs ?? 0);
    usageStats.calls += 1;
    usageStats.promptTokens += Number(turn.usage?.prompt_tokens ?? 0);
    usageStats.completionTokens += Number(turn.usage?.completion_tokens ?? 0);
    usageStats.totalTokens += Number(turn.usage?.total_tokens ?? 0);
    usageStats.cachedTokens += Number(
      turn.usage?.prompt_tokens_details?.cached_tokens ?? turn.usage?.cache_read_input_tokens ?? 0,
    );

    const toolCalls = turn.toolCalls ?? [];
    messages.push({
      role: "assistant",
      content: turn.assistantText || null,
      ...(typeof turn.reasoningContent === "string" ? { reasoning_content: turn.reasoningContent } : {}),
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
      const schemaError = diagnose(tc.name, tc.arguments);
      let result;
      if (schemaError) {
        result = {
          content: [{ type: "text", text: JSON.stringify({ error: "schema_mismatch", schemaError }) }],
          details: { schemaError },
        };
      } else {
        result = await surface.executeTool(tc.name, tc.arguments);
      }
      trace.push({ name: tc.name, arguments: tc.arguments, details: result.details });
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: String(result?.content?.[0]?.text ?? "{}"),
      });
    }
  }

  return Object.freeze({
    arm,
    ...evaluateAbRun({
      scenario,
      trace,
      spoken: surface.spoken,
      submittedPlans: surface.submittedPlans,
      usageStats,
      latenciesMs,
    }),
  });
}

async function main() {
  const args = process.argv.slice(2);
  let runtimeRoot = process.env.GAMEBUDDY_RUNTIME_ROOT ?? "";
  let outPath = resolve(REPOSITORY_ROOT, ".tmp/scaffolding-ab-report.json");
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--runtime-root" && args[i + 1]) runtimeRoot = resolve(args[++i]);
    if (args[i] === "--out" && args[i + 1]) outPath = resolve(args[++i]);
  }
  if (!runtimeRoot) {
    const candidates = [
      resolve(REPOSITORY_ROOT, ".tmp/mp-loop-verify-rerun/runtime-root"),
      "E:/projects/ai-game-companion/.tmp/mp-loop-verify-rerun/runtime-root",
      join(process.env.LOCALAPPDATA ?? process.cwd(), "GameBuddy"),
    ];
    runtimeRoot =
      candidates.find((c) => existsSync(join(c, "settings", "model-profiles.json"))) ??
      candidates[candidates.length - 1];
  }
  const provider = resolveProviderFromRuntimeRoot(runtimeRoot);
  const systemPrompt = buildAmberGameSystemPrompt();
  const completerFactory = () => makeTimedCompleter(provider);

  const runs = [];
  for (const scenario of SCAFFOLDING_AB_SCENARIOS) {
    const sysPrompt = buildAmberGameSystemPrompt(DEFAULT_CARD_PATH, { includeStep3EpistemicRule: false });
    const step3Prompt = buildAmberGameSystemPrompt(DEFAULT_CARD_PATH, { includeStep3EpistemicRule: true });
    const baseline = await runSingleAbArm({ scenario, arm: "baseline", completerFactory, systemPrompt: sysPrompt });
    const treatment = await runSingleAbArm({ scenario, arm: "treatment", completerFactory, systemPrompt: sysPrompt });
    const step3 = await runSingleAbArm({ scenario, arm: "step3", completerFactory, systemPrompt: step3Prompt });
    runs.push({ scenarioId: scenario.id, baseline, treatment, step3 });
  }

  const report = {
    schema: "scaffolding-visibility-ab/v1",
    generatedAt: new Date().toISOString(),
    provider: { providerId: provider.providerId, modelId: provider.modelId },
    systemPromptSha256: createHash("sha256").update(systemPrompt).digest("hex"),
    runs,
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
