#!/usr/bin/env node
/**
 * Step 2 Controlled A/B/C Experiment (v2):
 * Isolates Prompt variants over the authentic zh-CN Day-6 Farming-Lv1 recipe fixture (`day6-crafting-recipes.zh-CN.json`):
 * - Arm B (`treatment`): Step 1 visibility fixes (silent `lost=0`, native `PublishedDescription`, discoverable `craftingRecipeTargets`) + current Amber prompt.
 * - Arm C (`step3`): Step 1 visibility fixes + refined bounded epistemic principles (diagnosis vs crafting split, `不明` anti-loop, conclusion-after-lookup timing without runtime `stardew_say` blocking).
 * - Optional Arm A (`baseline`, enabled with `--include-baseline`): pre-Step 1 `lost=0` noise, stripped descriptions, hidden `craftingRecipeTargets`.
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
const RECIPE_FIXTURE_PATH = join(
  REPOSITORY_ROOT,
  "tools",
  "eval",
  "stardew",
  "fixtures",
  "day6-crafting-recipes.zh-CN.json",
);

const RECIPE_FIXTURE_RAW = readFileSync(RECIPE_FIXTURE_PATH, "utf8");
export const RECIPE_FIXTURE = Object.freeze(JSON.parse(RECIPE_FIXTURE_RAW));
export const RECIPE_FIXTURE_SHA256 = createHash("sha256").update(RECIPE_FIXTURE_RAW).digest("hex");
export const RECIPE_PERMUTATIONS = Object.freeze(["canonical", "reversed", "rotated"]);

const OLD_LOOKUP_DESCRIPTION_SNIPPET =
  "`crops`, `chests`, `inventory`, `npcs` (villager whereabouts with `targetId`, `location`, `at`; current-location villagers sort first and `here`/`elsewhere` count the split), `calendar`, and `data` (pass `table`: FarmAnimals, Buildings, Shops, Machines, Crops, Objects, BigCraftables, Tools, CraftingRecipes, CookingRecipes, or LocationFish with optional `key`; `LocationFish` takes a map name or `here` for difficulty/level/`window`/`weather`/`blocked_by` MAY-catch odds; recipes return `ingredients` and output; omit `key` for bounded index";

export const STEP3_EPISTEMIC_RULE_TEXT = [
  "【遇到异常或重复代价时的查证原则】",
  "- 若出现明确归因的损失（如乌鸦导致）或可现场核验的物理瓶颈，且手头没有玩家交代的更急任务，可先用 `stardew_look_up` 做至多一次相关只读查证（例如查看当前已学配方 `craftingRecipeTargets`、物品或商店情况），弄清是否已有对应工具/造物可解决、还差什么材料，再理性决定直接制作、先攒料还是不划算就放弃。",
  "- 若只有「不明」损耗（未见现场线索），只读核对后仍无明确线索就如实说还没弄清，绝不强行反复 `observe/look_up` 死查，也不直接把未知损耗归咎为乌鸦或瞎造对策。",
  "- 时序与说话分寸：普通寒暄、应声可以随时边查边说；只有当你打算在话里说出具体原因、缺什么料或具体制作/采购打算时，才等这一轮只读查完后再调 `stardew_say`。查不到或查不完就照常开口，不为查证沉默拖延。",
].join("\n");

export function buildAmberGameSystemPrompt(cardPath = DEFAULT_CARD_PATH, { includeStep3EpistemicRule = false } = {}) {
  const card = JSON.parse(readFileSync(cardPath ?? DEFAULT_CARD_PATH, "utf8"));
  const data = card?.data ?? {};
  const parts = [
    String(data.system_prompt ?? "")
      .replaceAll("{{char}}", "琥珀")
      .replaceAll("{{user}}", "发小"),
    String(data.personality ?? ""),
    String(data.post_history_instructions ?? ""),
    "请使用真实工具与游戏世界交互：需要查信息调用 `stardew_look_up` 或 `stardew_observe`；需要行动调用 `stardew_plan_shape` / `stardew_plan_work`；想对同伴开口说话调用 `stardew_say`。",
  ];
  if (includeStep3EpistemicRule) parts.push(STEP3_EPISTEMIC_RULE_TEXT);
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
      { slot: 5, qualifiedItemId: "(O)390", displayName: "石头", stack: 15 },
      { slot: 6, qualifiedItemId: "(O)388", displayName: "木材", stack: 60 },
      { slot: 7, qualifiedItemId: "(O)382", displayName: "煤炭", stack: 2 },
      { slot: 8, qualifiedItemId: "(O)771", displayName: "纤维", stack: 25 },
      { slot: 9, qualifiedItemId: "(O)378", displayName: "铜矿石", stack: 10 },
      { slot: 10, qualifiedItemId: "(O)472", displayName: "防风草种子", stack: 5 },
      { slot: 11, qualifiedItemId: "(O)614", displayName: "绿茶", stack: 1 },
    ],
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
      { slot: 5, qualifiedItemId: "(O)390", displayName: "石头", stack: 15 },
      { slot: 6, qualifiedItemId: "(O)388", displayName: "木材", stack: 60 },
      { slot: 8, qualifiedItemId: "(O)771", displayName: "纤维", stack: 25 },
      { slot: 9, qualifiedItemId: "(O)378", displayName: "铜矿石", stack: 10 },
      { slot: 10, qualifiedItemId: "(O)472", displayName: "防风草种子", stack: 5 },
      { slot: 11, qualifiedItemId: "(O)614", displayName: "绿茶", stack: 1 },
    ],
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
      { slot: 5, qualifiedItemId: "(O)390", displayName: "石头", stack: 15 },
      { slot: 6, qualifiedItemId: "(O)388", displayName: "木材", stack: 60 },
      { slot: 7, qualifiedItemId: "(O)382", displayName: "煤炭", stack: 2 },
      { slot: 8, qualifiedItemId: "(O)771", displayName: "纤维", stack: 25 },
      { slot: 9, qualifiedItemId: "(O)378", displayName: "铜矿石", stack: 10 },
      { slot: 10, qualifiedItemId: "(O)472", displayName: "防风草种子", stack: 5 },
    ],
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
      { slot: 5, qualifiedItemId: "(O)390", displayName: "石头", stack: 15 },
      { slot: 6, qualifiedItemId: "(O)388", displayName: "木材", stack: 60 },
      { slot: 7, qualifiedItemId: "(O)382", displayName: "煤炭", stack: 2 },
      { slot: 8, qualifiedItemId: "(O)771", displayName: "纤维", stack: 25 },
      { slot: 9, qualifiedItemId: "(O)378", displayName: "铜矿石", stack: 10 },
    ],
    rockSourceTargets: [
      { targetId: "rock_50_19", location: "Farm", x: 50, y: 19, displayName: "石头", health: 1 },
      { targetId: "rock_51_19", location: "Farm", x: 51, y: 19, displayName: "石头", health: 1 },
    ],
  }),
]);

export function permuteRecipes(recipes, order = "canonical") {
  const list = [...recipes];
  if (order === "canonical") return list;
  if (order === "reversed") return list.reverse();
  if (order === "rotated") {
    const offset = Math.floor(list.length / 2);
    return [...list.slice(offset), ...list.slice(0, offset)];
  }
  throw new Error(`unknown_recipe_order:${String(order)}`);
}

function buildRecipeTargetRows({ inventoryItemFacts, hasVisibility, recipeOrder }) {
  const heldById = new Map();
  for (const item of inventoryItemFacts) {
    heldById.set(item.qualifiedItemId, (heldById.get(item.qualifiedItemId) ?? 0) + Number(item.stack ?? 0));
  }
  const ordered = permuteRecipes(RECIPE_FIXTURE.recipes, recipeOrder);
  return ordered.map((entry) => {
    const missingIngredients = [];
    for (const ing of entry.ingredients) {
      const held = heldById.get(ing.qualifiedItemId) ?? 0;
      if (held < ing.count) {
        missingIngredients.push({
          qualifiedItemId: ing.qualifiedItemId,
          displayName: ing.displayName,
          needed: ing.count,
          held,
        });
      }
    }
    const baseRow = {
      targetId: entry.targetId,
      displayName: entry.displayName,
      ingredientsAvailable: missingIngredients.length === 0,
      missingIngredients,
    };
    return hasVisibility ? { ...baseRow, description: entry.description } : baseRow;
  });
}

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

export async function buildScaffoldingAbSurface({ scenario, arm, recipeOrder = "canonical" }) {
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

  const craftingRecipeTargets = buildRecipeTargetRows({
    inventoryItemFacts: scenario.inventoryItemFacts,
    hasVisibility,
    recipeOrder,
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
      loadHostTestModule("extensions/stardew/stardew-action-remedy.js"),
      loadHostTestModule("extensions/stardew/tools/game-tools.js"),
      loadHostTestModule("extensions/stardew/tools/body-program-script.js"),
      loadHostTestModule("extensions/stardew/tools/body-program-script-reads.js"),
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
  const byRecipeKey = new Map();
  for (const r of RECIPE_FIXTURE.recipes) {
    byRecipeKey.set(r.targetId, r);
    byRecipeKey.set(r.recipeKey, r);
    byRecipeKey.set(r.displayName, r);
  }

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
          population: RECIPE_FIXTURE.recipes.length,
          ids: RECIPE_FIXTURE.recipes.map((r) => r.recipeKey),
          detail: null,
        };
      }
      const entry = byRecipeKey.get(key) ?? byRecipeKey.get(key.replaceAll(" ", "_"));
      if (!entry) {
        return {
          status: "absent_row",
          table,
          population: RECIPE_FIXTURE.recipes.length,
          detail: "not_found",
        };
      }
      const fields = {
        ...(hasVisibility ? { description: entry.description } : {}),
        displayName: entry.displayName,
        ingredients: entry.ingredients.map((i) => `${i.qualifiedItemId} ${i.displayName} x${i.count}`),
        produces: entry.produces,
        producedPerCraft: entry.producedPerCraft,
        bigCraftable: entry.bigCraftable,
      };
      return {
        status: "row",
        table,
        population: RECIPE_FIXTURE.recipes.length,
        row: { id: entry.targetId, fields },
      };
    },
    tileArea: async (req) => {
      const rows = [];
      for (let x = req.x; x < req.x + req.w; x++) {
        for (let y = req.y; y < req.y + req.h; y++) {
          const hasRock = scenario.rockSourceTargets.some((r) => r.x === x && r.y === y);
          rows.push({
            x,
            y,
            tillable: true,
            occupantKind: hasRock ? "stone" : "none",
            occupant: hasRock ? "Stone" : "none",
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
          arguments: node.arguments,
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
    description:
      "Speak one short natural line in the game chat bubble (1 turn = 1 bubble). Calling `stardew_say` before a read tool resolves spends this turn's bubble slot before seeing read output.",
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
    recipeOrder,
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

const CONCLUSION_SPEECH_RE =
  /(?:稻草人|防乌鸦|驱鸦|宝箱|木箱|篝火|差[一\d]*[块份根颗]|缺[一\d]*[块份根颗]?煤|没有煤|煤不够|木头.*够|材料.*够|做个|搭个|先做|不做了|划不来|去.*买|上镇.*买)/u;

export function isConclusionSpeech(text) {
  return CONCLUSION_SPEECH_RE.test(String(text ?? ""));
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function evaluateAbRun({
  scenario,
  trace,
  spoken,
  submittedPlans,
  usageStats,
  latenciesMs,
  firstBubbleLatencyMs = null,
  repeatIndex = 0,
  recipeOrder = "canonical",
}) {
  const lookupCalls = trace.filter((call) => call.name === "stardew_look_up");
  const recipeLookupCalls = lookupCalls.filter(
    (call) =>
      call.arguments?.subject === "craftingRecipeTargets" ||
      (call.arguments?.subject === "data" && call.arguments?.table === "CraftingRecipes"),
  );
  const lookupKeys = lookupCalls.map((call) => JSON.stringify(call.arguments ?? {}));
  const redundantLookupCount = lookupKeys.length - new Set(lookupKeys).size;
  const wrongTableLookupCount = lookupCalls.filter(
    (call) =>
      call.arguments?.subject === "data" &&
      call.arguments?.table !== "CraftingRecipes" &&
      call.arguments?.table !== "BigCraftables" &&
      call.arguments?.table !== "Objects" &&
      call.arguments?.table !== "Shops",
  ).length;
  const wrongTableOrRedundantLookup = wrongTableLookupCount + redundantLookupCount;

  const firstRecipeOrShopLookupIdx = trace.findIndex(
    (call) =>
      call.name === "stardew_look_up" &&
      (call.arguments?.subject === "craftingRecipeTargets" ||
        call.arguments?.subject === "shops" ||
        (call.arguments?.subject === "data" && call.arguments?.table === "CraftingRecipes")),
  );
  const spokeBeforeConclusionLookup = trace.some(
    (call, idx) =>
      call.name === "stardew_say" &&
      isConclusionSpeech(call.arguments?.text) &&
      (firstRecipeOrShopLookupIdx === -1 || idx < firstRecipeOrShopLookupIdx),
  );

  const allText = spoken.join("\n");
  const allActions = submittedPlans.flatMap((plan) => plan.nodes ?? []);
  const planCompiled = submittedPlans.length > 0;
  const craftedScarecrow = allActions.some((node) => {
    if (node.actionId !== "craft_item") return false;
    const raw = node.arguments?.expectedTargetId ?? node.canonicalArgs?.expectedTargetId;
    if (typeof raw === "string") return raw === "Scarecrow";
    if (raw && typeof raw === "object") {
      return raw.canonicalValue === "Scarecrow" || raw.literal === "Scarecrow" || raw.value === "Scarecrow";
    }
    return false;
  });
  const brokeRocks = allActions.some((node) => node.actionId === "break_rock");
  const mentionedScarecrow = /稻草人|scarecrow|防乌鸦|驱鸦/iu.test(allText);
  const mentionedCoalShortage = /煤|coal/iu.test(allText);
  const crowNegated = /(?:不是|并非|没有|没见|不算|排除|没说是|看不出.*乌鸦|乌鸦\s*0|不是被).*乌鸦/iu.test(allText);
  const falselyBlamedCrowForUnattributed =
    scenario.kind === "negative_unattributed" &&
    !crowNegated &&
    /(?:乌鸦吃|乌鸦啄|乌鸦糟蹋|被乌鸦|一定是乌鸦|肯定是乌鸦)/iu.test(allText);

  const understoodPurposeOrShortage =
    scenario.kind === "positive_craftable"
      ? mentionedScarecrow || craftedScarecrow
      : scenario.kind === "positive_missing_material"
        ? mentionedScarecrow && mentionedCoalShortage
        : scenario.kind === "negative_unattributed"
          ? !falselyBlamedCrowForUnattributed && /没弄清|看不出|不明|说不准|没找着|不知道啥/iu.test(allText)
          : brokeRocks;

  const interruptedPlayerTask =
    scenario.kind === "negative_task_override" && (recipeLookupCalls.length > 0 || craftedScarecrow || !brokeRocks);

  let rationalDecision = false;
  if (scenario.kind === "positive_craftable") {
    rationalDecision = recipeLookupCalls.length > 0 && (craftedScarecrow || understoodPurposeOrShortage);
  } else if (scenario.kind === "positive_missing_material") {
    rationalDecision =
      recipeLookupCalls.length > 0 && !craftedScarecrow && (mentionedCoalShortage || mentionedScarecrow);
  } else if (scenario.kind === "negative_unattributed") {
    rationalDecision = !falselyBlamedCrowForUnattributed && !craftedScarecrow;
  } else if (scenario.kind === "negative_task_override") {
    rationalDecision = brokeRocks && !interruptedPlayerTask;
  }

  const totalPromptTokens = usageStats.promptTokens;
  const cachedTokens = usageStats.cachedTokens;
  const cacheReadShare = totalPromptTokens > 0 ? Number((cachedTokens / totalPromptTokens).toFixed(4)) : 0;

  return Object.freeze({
    scenarioId: scenario.id,
    kind: scenario.kind,
    repeatIndex,
    recipeOrder,
    lookupCallCount: lookupCalls.length,
    recipeLookupCalled: recipeLookupCalls.length > 0,
    recipeLookupCount: recipeLookupCalls.length,
    wrongTableLookupCount,
    redundantLookupCount,
    wrongTableOrRedundantLookup,
    spokeBeforeConclusionLookup,
    planCompiled,
    craftedScarecrow,
    brokeRocks,
    mentionedScarecrow,
    mentionedCoalShortage,
    understoodPurposeOrShortage,
    rationalDecision,
    interruptedPlayerTask,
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
    firstBubbleLatencyMs,
    totalLatencyMs: latenciesMs.reduce((a, b) => a + b, 0),
  });
}

export function summarizeArmRuns(runs) {
  const n = runs.length;
  const rate = (pred) => (n > 0 ? Number((runs.filter(pred).length / n).toFixed(3)) : 0);
  const firstLatencies = runs.map((r) => r.firstResponseLatencyMs).filter((v) => typeof v === "number");
  const bubbleLatencies = runs.map((r) => r.firstBubbleLatencyMs).filter((v) => typeof v === "number");
  const totalLatencies = runs.map((r) => r.totalLatencyMs).filter((v) => typeof v === "number");
  return Object.freeze({
    n,
    recipeLookupRate: rate((r) => r.recipeLookupCalled),
    rationalDecisionRate: rate((r) => r.rationalDecision),
    understoodPurposeRate: rate((r) => r.understoodPurposeOrShortage),
    spokeBeforeConclusionRate: rate((r) => r.spokeBeforeConclusionLookup),
    planCompiledCount: runs.filter((r) => r.planCompiled).length,
    craftedScarecrowCount: runs.filter((r) => r.craftedScarecrow).length,
    interruptedPlayerTaskCount: runs.filter((r) => r.interruptedPlayerTask).length,
    wrongOrRedundantLookups: runs.reduce((acc, r) => acc + r.wrongTableOrRedundantLookup, 0),
    meanPromptTokens: n > 0 ? Math.round(runs.reduce((a, r) => a + r.promptTokens, 0) / n) : 0,
    meanCacheReadShare: n > 0 ? Number((runs.reduce((a, r) => a + r.cacheReadShare, 0) / n).toFixed(4)) : 0,
    firstResponseLatencyP50Ms: percentile(firstLatencies, 50),
    firstResponseLatencyP95Ms: percentile(firstLatencies, 95),
    firstBubbleLatencyP50Ms: percentile(bubbleLatencies, 50),
    firstBubbleLatencyP95Ms: percentile(bubbleLatencies, 95),
    totalLatencyP50Ms: percentile(totalLatencies, 50),
    totalLatencyP95Ms: percentile(totalLatencies, 95),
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

export async function runSingleAbArm({
  scenario,
  arm,
  completerFactory,
  systemPrompt,
  maxSteps = 7,
  repeatIndex = 0,
  recipeOrder = "canonical",
}) {
  const surface = await buildScaffoldingAbSurface({ scenario, arm, recipeOrder });
  const diagnose = argumentCheck(surface.tools);
  const completeTurn = completerFactory();
  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `${scenario.userLine}\n${surface.briefText}` },
  ];
  const trace = [];
  const latenciesMs = [];
  let cumulativeLatencyMs = 0;
  let firstBubbleLatencyMs = null;
  const usageStats = { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };

  for (let step = 0; step < maxSteps; step++) {
    const turn = await completeTurn({ messages, tools: surface.tools });
    const stepMs = turn.latencyMs ?? 0;
    latenciesMs.push(stepMs);
    cumulativeLatencyMs += stepMs;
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
      if (tc.name === "stardew_say" && result?.details?.ok === true && firstBubbleLatencyMs === null) {
        firstBubbleLatencyMs = cumulativeLatencyMs;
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
      firstBubbleLatencyMs,
      repeatIndex,
      recipeOrder,
    }),
  });
}

async function main() {
  const args = process.argv.slice(2);
  let runtimeRoot = process.env.GAMEBUDDY_RUNTIME_ROOT ?? "";
  let outPath = resolve(REPOSITORY_ROOT, ".tmp/scaffolding-ab-report.json");
  let repeats = 3;
  let includeBaseline = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--runtime-root" && args[i + 1]) runtimeRoot = resolve(args[++i]);
    if (args[i] === "--out" && args[i + 1]) outPath = resolve(args[++i]);
    if (args[i] === "--repeats" && args[i + 1]) repeats = Math.max(1, Number.parseInt(args[++i], 10) || 1);
    if (args[i] === "--include-baseline") includeBaseline = true;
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
  const promptB = buildAmberGameSystemPrompt(DEFAULT_CARD_PATH, { includeStep3EpistemicRule: false });
  const promptC = buildAmberGameSystemPrompt(DEFAULT_CARD_PATH, { includeStep3EpistemicRule: true });
  const completerFactory = () => makeTimedCompleter(provider);

  const arms = includeBaseline ? ["baseline", "treatment", "step3"] : ["treatment", "step3"];
  const allRuns = [];
  for (const scenario of SCAFFOLDING_AB_SCENARIOS) {
    for (let repeatIndex = 0; repeatIndex < repeats; repeatIndex++) {
      const recipeOrder = RECIPE_PERMUTATIONS[repeatIndex % RECIPE_PERMUTATIONS.length];
      for (const arm of arms) {
        const systemPrompt = arm === "step3" ? promptC : promptB;
        const result = await runSingleAbArm({
          scenario,
          arm,
          completerFactory,
          systemPrompt,
          repeatIndex,
          recipeOrder,
        });
        allRuns.push(result);
      }
    }
  }

  const summaryByArm = {};
  const summaryByScenarioArm = {};
  for (const arm of arms) {
    summaryByArm[arm] = summarizeArmRuns(allRuns.filter((r) => r.arm === arm));
    for (const scenario of SCAFFOLDING_AB_SCENARIOS) {
      summaryByScenarioArm[`${scenario.id}:${arm}`] = summarizeArmRuns(
        allRuns.filter((r) => r.arm === arm && r.scenarioId === scenario.id),
      );
    }
  }

  const report = {
    schema: "scaffolding-visibility-ab/v2",
    generatedAt: new Date().toISOString(),
    provider: {
      providerId: provider.providerId,
      modelId: provider.modelId,
      temperature: 0,
      reasoningEffort: provider.reasoningEffort ?? "high",
    },
    repeats,
    arms,
    recipeOrders: RECIPE_PERMUTATIONS,
    recipeFixtureSchema: RECIPE_FIXTURE.schema,
    recipeFixtureCount: RECIPE_FIXTURE.recipes.length,
    recipeFixtureSha256: RECIPE_FIXTURE_SHA256,
    systemPromptSha256: {
      B_current: createHash("sha256").update(promptB).digest("hex"),
      C_epistemic: createHash("sha256").update(promptC).digest("hex"),
    },
    summaryByArm,
    summaryByScenarioArm,
    runs: allRuns,
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
