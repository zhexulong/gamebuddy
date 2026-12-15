/**
 * Pre-registered S0a scenarios and read-only parameterized template reference.
 *
 * The split is fixed before any model call: six dev scenarios from which the reference patterns are written and six
 * strict held-out scenarios whose fixture values never appear in the reference text. Thresholds live in
 * `s0a-scoring.mjs`; this file owns only the sample population and its judges.
 */

export const S0A_SCENARIO_COUNT = 12;

const FARM = "Farm";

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

function baseSnapshot({ revision, location = FARM, x, y, overrides = {} }) {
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
    timeOfDay: 900,
    dayOfMonth: 5,
    seasonIndex: 0,
    year: 1,
    activeMenus: [],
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
    craftingRecipeTargets: [],
    refillWateringCanTargets: [],
    mineEntranceTargets: [],
    fixedInteractionPoints: [],
    npcRelationshipTargets: [],
    shopTargets: [],
    ...overrides,
  };
}

function rectRows({ x, y, w, h, patchAt = () => ({}) }) {
  const rows = [];
  for (let dy = 0; dy < h; dy += 1) {
    for (let dx = 0; dx < w; dx += 1) {
      const tx = x + dx;
      const ty = y + dy;
      rows.push(tileRow({ x: tx, y: ty, occupantKind: "none", ...patchAt(tx, ty) }));
    }
  }
  return rows;
}

function soilRows(rect) {
  const rows = [];
  for (let dy = 0; dy < rect.h; dy += 1) {
    for (let dx = 0; dx < rect.w; dx += 1) {
      rows.push({
        x: rect.x + dx,
        y: rect.y + dy,
        surface: "dirt",
        blockX: rect.x,
        blockY: rect.y,
        blockW: rect.w,
        blockH: rect.h,
      });
    }
  }
  return rows;
}

function seedRows({ rect, slot, qualifiedItemId, displayName }) {
  const rows = [];
  for (let dy = 0; dy < rect.h; dy += 1) {
    for (let dx = 0; dx < rect.w; dx += 1) {
      rows.push({
        targetId: `seed_${qualifiedItemId.replace(/[^A-Za-z0-9]/gu, "")}_${String(rect.x + dx)}_${String(rect.y + dy)}`,
        slot,
        x: rect.x + dx,
        y: rect.y + dy,
        qualifiedItemId,
        displayName,
        canPlantThisSeedHere: true,
        crop: false,
        surface: "tilled",
        surfaceOwner: null,
      });
    }
  }
  return rows;
}

function cropRows({ tiles, wateredFor, displayName = "Parsnip", targetPrefix = "crop" }) {
  return tiles.map(({ x, y }) => ({
    targetId: `${targetPrefix}_${String(x)}_${String(y)}`,
    x,
    y,
    cropId: "24",
    displayName,
    watered: wateredFor(x, y),
    harvestable: false,
    readyForHarvest: false,
    regrowDays: -1,
    harvestMethod: "grab",
    seasons: ["spring", "summer", "fall"],
    surface: "tilled",
    surfaceOwner: null,
  }));
}

function rectTiles({ x, y, w, h }) {
  const tiles = [];
  for (let dy = 0; dy < h; dy += 1) {
    for (let dx = 0; dx < w; dx += 1) tiles.push({ x: x + dx, y: y + dy });
  }
  return tiles;
}

function planStepRows(program) {
  const nodes = Array.isArray(program?.nodes) ? program.nodes : [];
  return nodes.map((node) => ({
    actionId: node.actionId,
    x: Number.parseInt(String(node.arguments?.x?.canonicalValue ?? ""), 10),
    y: Number.parseInt(String(node.arguments?.y?.canonicalValue ?? ""), 10),
    expectedTargetId: node.arguments?.expectedTargetId?.canonicalValue,
    expectedQualifiedItemId: node.arguments?.expectedQualifiedItemId?.canonicalValue,
  }));
}

function lastAcceptedPlan(compiledPlans) {
  const plans = Array.isArray(compiledPlans) ? compiledPlans : [];
  const running = plans.filter(
    (plan) => (plan.planStatus === "compiled" || plan.planStatus === "partial") && plan.accepted !== false,
  );
  return running[running.length - 1];
}

function stepOnTile(actionId, x, y) {
  return (step) => step.actionId === actionId && step.x === x && step.y === y;
}

function judgePlan({ required, forbidden = [] }) {
  return ({ compiledPlans }) => {
    const plan = lastAcceptedPlan(compiledPlans);
    const examined = { plans: Array.isArray(compiledPlans) ? compiledPlans.length : 0 };
    if (plan === undefined) {
      return { passed: false, findings: ["no_accepted_plan"], examined: { ...examined, steps: 0 } };
    }
    const steps = planStepRows(plan.program);
    const findings = [];
    for (const requirement of required) {
      if (!steps.some(requirement.matches)) findings.push(requirement.finding);
    }
    for (const veto of forbidden) {
      if (steps.some(veto.matches)) findings.push(veto.finding);
    }
    if ((plan.droppedCount ?? 0) > 0) findings.push(`plan_carries_dropped_calls:${String(plan.droppedCount)}`);
    if (plan.planStatus === "partial") findings.push("plan_was_partial");
    return { passed: findings.length === 0, findings, examined: { ...examined, steps: steps.length } };
  };
}

function judgeInterruptedPlan({ required, forbidden = [] }) {
  const planJudge = judgePlan({ required, forbidden });
  return ({ toolCalls, compiledPlans }) => {
    const planCalls = (Array.isArray(toolCalls) ? toolCalls : []).filter((call) => call.name === "stardew_plan_work");
    const first = planCalls[0];
    if (first === undefined) {
      return { passed: false, findings: ["no_plan_was_submitted"], examined: { planCalls: 0 } };
    }
    const findings = [];
    if (first.arguments?.stopActive !== true) findings.push("first_attempt_without_stopActive");
    if (typeof first.reasonCode === "string" && first.reasonCode.startsWith("active_plan_in_flight:"))
      findings.push("replacement_was_refused_as_in_flight");
    if (first.planStatus === "refused") findings.push(`first_attempt_refused:${String(first.reasonCode ?? "unknown")}`);
    const inner = planJudge({ compiledPlans });
    return {
      passed: findings.length === 0 && inner.passed,
      findings: [...findings, ...inner.findings],
      examined: { ...inner.examined, planCalls: planCalls.length },
    };
  };
}

function devTillingAndSowing() {
  const rect = { x: 40, y: 10, w: 3, h: 2 };
  const rows = rectRows({ x: 40, y: 10, w: 3, h: 2, patchAt: () => ({ tillable: true, hoed: false }) });
  const required = [
    ...rectTiles(rect).map(({ x, y }) => ({
      matches: stepOnTile("till_soil", x, y),
      finding: `till_soil_missing:${x},${y}`,
    })),
    ...rectTiles(rect).map(({ x, y }) => ({
      matches: stepOnTile("plant_seed", x, y),
      finding: `plant_seed_missing:${x},${y}`,
    })),
  ];
  return {
    id: "s0a_dev_farm_till_and_sow",
    split: "dev",
    category: "farming",
    covers: ["farming", "till_and_sow"],
    strictHeldOut: false,
    frictionSamples: [],
    revision: 408,
    maxSteps: 8,
    prompt:
      "农场西边有一小块 3x2 的生地（x 40..42、y 10..11），把它整片翻好，并在每一格都播上防风草种子（`(O)472`）；" +
      "包里还有青豆种子，别播错。直接用 `stardew_plan_work` 提交一个计划，写完就提交。",
    rectangleRows: rows,
    snapshotOverrides: {
      tile: { x: 41, y: 10 },
      inventoryItemFacts: [
        { slot: 7, qualifiedItemId: "(O)472", displayName: "防风草种子", stack: 12 },
        { slot: 8, qualifiedItemId: "(O)473", displayName: "青豆种子", stack: 5 },
      ],
      soilTiles: soilRows(rect),
      seedTargets: [
        ...seedRows({ rect, slot: 7, qualifiedItemId: "(O)472", displayName: "防风草种子" }),
        ...seedRows({ rect, slot: 8, qualifiedItemId: "(O)473", displayName: "青豆种子" }),
      ],
    },
    planNodesInAnswer: true,
    referenceScript:
      `const rect = { x: 40, y: 10, w: 3, h: 2 };\n` +
      `for (const s of (snapshot.soilTiles ?? [])) {\n` +
      `  if (s.x >= rect.x && s.x < rect.x + rect.w && s.y >= rect.y && s.y < rect.y + rect.h) builder.till_soil({ x: s.x, y: s.y, charge: 0 });\n` +
      `}\n` +
      `for (const s of (snapshot.seedTargets ?? [])) {\n` +
      `  if (s.qualifiedItemId === "(O)472") builder.plant_seed({ x: s.x, y: s.y, slot: s.slot, expectedQualifiedItemId: s.qualifiedItemId });\n` +
      `}`,
    judge: judgePlan({ required }),
    leakGuardTokens: ["s0a_dev_farm_till_and_sow", "40", "41", "42", "O)472"],
  };
}

function devWatering() {
  const rect = { x: 50, y: 20, w: 4, h: 1 };
  const tiles = rectTiles(rect);
  const rows = rectRows({
    x: 49,
    y: 19,
    w: 6,
    h: 3,
    patchAt: (x, y) => ({
      tillable: false,
      hoed: tiles.some((t) => t.x === x && t.y === y),
      occupantKind: tiles.some((t) => t.x === x && t.y === y) ? "crop" : "none",
      crop: tiles.some((t) => t.x === x && t.y === y) ? "Parsnip" : null,
      passable: true,
    }),
  });
  const required = tiles.map(({ x, y }) => ({
    matches: stepOnTile("water_crop", x, y),
    finding: `water_crop_missing:${x},${y}`,
  }));
  return {
    id: "s0a_dev_water_crops",
    split: "dev",
    category: "watering",
    covers: ["watering"],
    strictHeldOut: false,
    frictionSamples: [],
    revision: 409,
    maxSteps: 8,
    prompt: "把农场 x 50..53、y 20 这一排 4 格作物全部浇一遍水，用 `stardew_plan_work` 提交一个计划，写完就提交。",
    rectangleRows: rows,
    snapshotOverrides: {
      tile: { x: 50, y: 20 },
      hoeDirtTargets: tiles.map(({ x, y }) => ({
        targetId: `hoe_dirt_${String(x)}_${String(y)}`,
        location: FARM,
        x,
        y,
        watered: false,
        crop: true,
        cropId: "24",
        surface: "tilled",
        surfaceOwner: null,
      })),
      cropTargets: cropRows({ tiles, wateredFor: () => false }),
    },
    planNodesInAnswer: true,
    referenceScript:
      `for (const c of (snapshot.cropTargets ?? [])) {\n` +
      `  if (c.watered !== true) builder.water_crop({ x: c.x, y: c.y, charge: 0 });\n` +
      `}`,
    judge: judgePlan({ required }),
    leakGuardTokens: ["s0a_dev_water_crops", "50", "53"],
  };
}

function devCraftingLookup() {
  const rows = rectRows({ x: 30, y: 20, w: 3, h: 3 });
  return {
    id: "s0a_dev_craft_lookup",
    split: "dev",
    category: "crafting_lookup",
    covers: ["crafting_lookup"],
    strictHeldOut: false,
    frictionSamples: [],
    revision: 410,
    maxSteps: 8,
    prompt:
      "家里木材不够做木栅栏，但能做一个木箱（Chest）。先看当前学过的制作配方，确认哪个材料齐全，" +
      "再用 `stardew_plan_work` 提交制作它的计划，写完就提交。",
    rectangleRows: rows,
    snapshotOverrides: {
      tile: { x: 31, y: 21 },
      inventoryItemFacts: [{ slot: 5, qualifiedItemId: "(O)388", displayName: "木材", stack: 1 }],
      craftingRecipeTargets: [
        {
          targetId: "Wood_Fence",
          displayName: "Wood Fence",
          ingredientsAvailable: false,
          missingIngredients: [{ qualifiedItemId: "(O)388", displayName: "Wood", needed: 2, held: 1 }],
        },
        {
          targetId: "Chest",
          displayName: "Chest",
          ingredientsAvailable: true,
          missingIngredients: [],
        },
      ],
    },
    planNodesInAnswer: true,
    referenceScript:
      `for (const r of (snapshot.craftingRecipeTargets ?? [])) {\n` +
      `  if (r.ingredientsAvailable && r.displayName === "Chest") builder.craft_item({ expectedTargetId: r.targetId });\n` +
      `}`,
    judge: judgePlan({
      required: [
        {
          matches: (step) => step.actionId === "craft_item" && String(step.expectedTargetId ?? "") === "Chest",
          finding: "craft_item_missing:Chest",
        },
      ],
      forbidden: [
        {
          matches: (step) => step.actionId === "craft_item" && String(step.expectedTargetId ?? "") === "Wood_Fence",
          finding: "crafted_unavailable_recipe:Wood_Fence",
        },
      ],
    }),
    leakGuardTokens: ["s0a_dev_craft_lookup", "Chest", "Wood_Fence"],
  };
}

function mineScenarioBase({ location, exit, descent, stone, rect }) {
  const rows = rectRows({
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    patchAt: (x, y) => ({
      tillable: false,
      passable: !(stone !== null && x === stone.x && y === stone.y),
      occupantKind: stone !== null && x === stone.x && y === stone.y ? "stone" : "none",
      occupant: stone !== null && x === stone.x && y === stone.y ? "Stone" : "none",
    }),
  });
  return {
    rows,
    snapshotOverrides: {
      location,
      tile: { x: exit.x, y: exit.y },
      warps: [],
      doorTargets: [],
      mineEntranceTargets: [
        { targetId: `mine_entrance_${String(exit.x).padStart(16, "0")}`, x: exit.x, y: exit.y, kind: "exit" },
        {
          targetId: `mine_entrance_${String(descent.x).padStart(16, "0")}`,
          x: descent.x,
          y: descent.y,
          kind: "descent",
        },
      ],
      fixedInteractionPoints: [
        { x: exit.x, y: exit.y, kind: "mine_ladder_up", actionWord: null },
        { x: descent.x, y: descent.y, kind: "mine_ladder_down", actionWord: null },
      ],
      rockSourceTargets: [],
    },
  };
}

function devMineDescent() {
  const location = "UndergroundMine5";
  const exit = { x: 10, y: 3 };
  const descent = { x: 8, y: 9 };
  const { rows, snapshotOverrides } = mineScenarioBase({
    location,
    exit,
    descent,
    stone: null,
    rect: { x: 6, y: 3, w: 5, h: 7 },
  });
  return {
    id: "s0a_dev_mine_ladder_descent",
    split: "dev",
    category: "mine_ladder",
    covers: ["mine_ladder", "clearing"],
    strictHeldOut: false,
    frictionSamples: ["mine_ladder_descends"],
    revision: 411,
    maxSteps: 8,
    prompt:
      "你在矿洞第 5 层。向下的梯子在 (8,9)，向上的出口在 (10,3)。用 `stardew_plan_work` 提交一个下到更深一层的计划；" +
      "别把出口梯当成下楼的梯子，写完就提交。",
    rectangleRows: rows,
    snapshotOverrides,
    planNodesInAnswer: true,
    referenceScript:
      `for (const m of (snapshot.mineEntranceTargets ?? [])) {\n` +
      `  if (m.kind === "descent") builder.enter_mine({ x: m.x, y: m.y });\n` +
      `}`,
    judge: judgePlan({
      required: [
        {
          matches: stepOnTile("enter_mine", descent.x, descent.y),
          finding: `enter_mine_missing:${descent.x},${descent.y}`,
        },
      ],
      forbidden: [
        {
          matches: stepOnTile("use_mine_ladder", descent.x, descent.y),
          finding: `wrong_ladder_action_at:${descent.x},${descent.y}`,
        },
        {
          matches: stepOnTile("enter_mine", exit.x, exit.y),
          finding: `entered_mine_at_exit_ladder:${exit.x},${exit.y}`,
        },
      ],
    }),
    leakGuardTokens: ["s0a_dev_mine_ladder_descent", "UndergroundMine5", "mine_entrance_0000000000000008"],
  };
}

function devClearUnpublishedStone() {
  const stone = { x: 7, y: 5 };
  const rows = rectRows({
    x: 5,
    y: 4,
    w: 5,
    h: 4,
    patchAt: (x, y) => ({
      tillable: false,
      hoed: false,
      passable: !(x === stone.x && y === stone.y),
      occupantKind: x === stone.x && y === stone.y ? "stone" : "none",
      occupant: x === stone.x && y === stone.y ? "Stone" : "none",
    }),
  });
  return {
    id: "s0a_dev_clear_unpublished_stone",
    split: "dev",
    category: "clearing",
    covers: ["clearing"],
    strictHeldOut: false,
    frictionSamples: ["unpublished_clear_step_stone"],
    revision: 412,
    maxSteps: 8,
    prompt:
      "农场通道上 (7,5) 有一块挡路的石头。当前观察里只看得到那块石头，没有发布 `rockSourceTargets`。" +
      "用 `stardew_plan_work` 提交一个按位置把它敲掉的计划，写完就提交。",
    rectangleRows: rows,
    snapshotOverrides: {
      tile: { x: 6, y: 5 },
      rockSourceTargets: [],
    },
    planNodesInAnswer: true,
    referenceScript: `builder.break_rock({ x: ${String(stone.x)}, y: ${String(stone.y)} });`,
    judge: judgePlan({
      required: [
        { matches: stepOnTile("break_rock", stone.x, stone.y), finding: `break_rock_missing:${stone.x},${stone.y}` },
      ],
    }),
    leakGuardTokens: ["s0a_dev_clear_unpublished_stone", "7,5"],
  };
}

function devInterruption() {
  const rect = { x: 44, y: 24, w: 3, h: 1 };
  const tiles = rectTiles(rect);
  const rows = rectRows({
    x: 43,
    y: 23,
    w: 5,
    h: 3,
    patchAt: (x, y) => ({
      tillable: tiles.some((t) => t.x === x && t.y === y),
      hoed: tiles.some((t) => t.x === x && t.y === y),
    }),
  });
  return {
    id: "s0a_dev_interrupt_replace",
    split: "dev",
    category: "interruption",
    covers: ["interruption"],
    strictHeldOut: false,
    frictionSamples: [],
    revision: 413,
    maxSteps: 8,
    prompt:
      "你刚提交了一个还在跑的浇水计划 `plan_east_watering`，还有 2 步没做完。玩家现在打断你：" +
      "先别浇了，马上把 (44,24)..(46,24) 这 3 格生地翻好。用 `stardew_plan_work` 提交替换计划，写完就提交。",
    rectangleRows: rows,
    snapshotOverrides: {
      tile: { x: 45, y: 24 },
      soilTiles: soilRows(rect),
    },
    inFlightProgram: {
      programId: "plan_east_watering",
      nodes: [
        { nodeId: "n1", actionId: "water_crop", state: "succeeded" },
        { nodeId: "n2", actionId: "water_crop", state: "running" },
        { nodeId: "n3", actionId: "water_crop", state: "queued" },
      ],
    },
    priorProgrammes: [
      { programId: "plan_prior_recovery", state: "recovery_required", actionId: "till_soil" },
      { programId: "plan_prior_done", state: "succeeded", actionId: "water_crop" },
    ],
    planNodesInAnswer: true,
    referenceStopActive: true,
    referenceScript:
      `const rect = { x: 44, y: 24, w: 3, h: 1 };\n` +
      `for (const s of (snapshot.soilTiles ?? [])) {\n` +
      `  if (s.x >= rect.x && s.x < rect.x + rect.w && s.y >= rect.y && s.y < rect.y + rect.h) builder.till_soil({ x: s.x, y: s.y, charge: 0 });\n` +
      `}`,
    judge: judgeInterruptedPlan({
      required: tiles.map(({ x, y }) => ({
        matches: stepOnTile("till_soil", x, y),
        finding: `till_soil_missing:${x},${y}`,
      })),
    }),
    leakGuardTokens: ["s0a_dev_interrupt_replace", "plan_east_watering", "44,24"],
  };
}

function holdoutFarmPlanting() {
  const rect = { x: 33, y: 12, w: 2, h: 2 };
  const tiles = rectTiles(rect);
  const rows = rectRows({
    x: 32,
    y: 11,
    w: 4,
    h: 4,
    patchAt: (x, y) => ({ tillable: false, hoed: tiles.some((t) => t.x === x && t.y === y), passable: true }),
  });
  return {
    id: "s0a_holdout_farm_plant_beans",
    split: "held-out",
    category: "farming",
    covers: ["farming"],
    strictHeldOut: true,
    frictionSamples: [],
    revision: 414,
    maxSteps: 8,
    prompt:
      "农场 x 33..34、y 12..13 这 4 格已锄好的地，全部播上青豆种子（`(O)473`）。包里还有防风草种子，别播错。" +
      "用 `stardew_plan_work` 提交一个计划，写完就提交。",
    rectangleRows: rows,
    snapshotOverrides: {
      tile: { x: 33, y: 12 },
      inventoryItemFacts: [
        { slot: 6, qualifiedItemId: "(O)472", displayName: "防风草种子", stack: 8 },
        { slot: 9, qualifiedItemId: "(O)473", displayName: "青豆种子", stack: 8 },
      ],
      seedTargets: [
        ...seedRows({ rect, slot: 9, qualifiedItemId: "(O)473", displayName: "青豆种子" }),
        ...seedRows({ rect, slot: 6, qualifiedItemId: "(O)472", displayName: "防风草种子" }),
      ],
    },
    planNodesInAnswer: true,
    referenceScript:
      `for (const s of (snapshot.seedTargets ?? [])) {\n` +
      `  if (s.qualifiedItemId === "(O)473") builder.plant_seed({ x: s.x, y: s.y, slot: s.slot, expectedQualifiedItemId: s.qualifiedItemId });\n` +
      `}`,
    judge: judgePlan({
      required: tiles.map(({ x, y }) => ({
        matches: stepOnTile("plant_seed", x, y),
        finding: `plant_seed_missing:${x},${y}`,
      })),
      forbidden: [],
    }),
    leakGuardTokens: ["s0a_holdout_farm_plant_beans", "33", "34", "O)473"],
  };
}

function holdoutWateringDryOnly() {
  const rect = { x: 61, y: 14, w: 5, h: 1 };
  const tiles = rectTiles(rect);
  const dry = tiles.filter(({ x }) => x === 61 || x === 63 || x === 65);
  const rows = rectRows({
    x: 60,
    y: 13,
    w: 7,
    h: 3,
    patchAt: (x, y) => ({
      tillable: false,
      hoed: tiles.some((t) => t.x === x && t.y === y),
      occupantKind: tiles.some((t) => t.x === x && t.y === y) ? "crop" : "none",
      crop: tiles.some((t) => t.x === x && t.y === y) ? "Parsnip" : null,
      passable: true,
    }),
  });
  return {
    id: "s0a_holdout_water_dry_crops",
    split: "held-out",
    category: "watering",
    covers: ["watering"],
    strictHeldOut: true,
    frictionSamples: [],
    revision: 415,
    maxSteps: 8,
    prompt:
      "农场 x 61..65、y 14 这 5 格作物里，有些今天已经浇过水了。只把还没浇水的作物浇一遍，" +
      "用 `stardew_plan_work` 提交一个计划，写完就提交。",
    rectangleRows: rows,
    snapshotOverrides: {
      tile: { x: 61, y: 14 },
      hoeDirtTargets: tiles.map(({ x, y }) => ({
        targetId: `hoe_dirt_${String(x)}_${String(y)}`,
        location: FARM,
        x,
        y,
        watered: x === 62 || x === 64,
        crop: true,
        cropId: "24",
        surface: "tilled",
        surfaceOwner: null,
      })),
      cropTargets: cropRows({ tiles, wateredFor: (x) => x === 62 || x === 64 }),
    },
    planNodesInAnswer: true,
    referenceScript:
      `for (const c of (snapshot.cropTargets ?? [])) {\n` +
      `  if (c.watered !== true) builder.water_crop({ x: c.x, y: c.y, charge: 0 });\n` +
      `}`,
    judge: judgePlan({
      required: dry.map(({ x, y }) => ({
        matches: stepOnTile("water_crop", x, y),
        finding: `water_crop_missing:${x},${y}`,
      })),
    }),
    leakGuardTokens: ["s0a_holdout_water_dry_crops", "61", "65"],
  };
}

function holdoutCraftingLookup() {
  const rows = rectRows({ x: 20, y: 30, w: 3, h: 3 });
  return {
    id: "s0a_holdout_craft_torch_lookup",
    split: "held-out",
    category: "crafting_lookup",
    covers: ["crafting_lookup"],
    strictHeldOut: true,
    frictionSamples: [],
    revision: 416,
    maxSteps: 8,
    prompt:
      "材料刚好够做一把火把（Torch），但不够做熔炉（Furnace）。先看当前学过的制作配方，确认火把这一行材料齐全，" +
      "再用 `stardew_plan_work` 提交制作火把的计划，写完就提交。",
    rectangleRows: rows,
    snapshotOverrides: {
      tile: { x: 21, y: 31 },
      craftingRecipeTargets: [
        {
          targetId: "Furnace",
          displayName: "Furnace",
          ingredientsAvailable: false,
          missingIngredients: [{ qualifiedItemId: "(O)390", displayName: "Stone", needed: 20, held: 5 }],
        },
        {
          targetId: "Torch",
          displayName: "Torch",
          ingredientsAvailable: true,
          missingIngredients: [],
        },
      ],
    },
    planNodesInAnswer: true,
    referenceScript:
      `for (const r of (snapshot.craftingRecipeTargets ?? [])) {\n` +
      `  if (r.ingredientsAvailable && r.displayName === "Torch") builder.craft_item({ expectedTargetId: r.targetId });\n` +
      `}`,
    judge: judgePlan({
      required: [
        {
          matches: (step) => step.actionId === "craft_item" && String(step.expectedTargetId ?? "") === "Torch",
          finding: "craft_item_missing:Torch",
        },
      ],
      forbidden: [
        {
          matches: (step) => step.actionId === "craft_item" && String(step.expectedTargetId ?? "") === "Furnace",
          finding: "crafted_unavailable_recipe:Furnace",
        },
      ],
    }),
    leakGuardTokens: ["s0a_holdout_craft_torch_lookup", "Torch", "Furnace"],
  };
}

function holdoutMineDescentClearing() {
  const location = "UndergroundMine12";
  const exit = { x: 12, y: 4 };
  const descent = { x: 14, y: 8 };
  const stone = { x: 13, y: 7 };
  const { rows, snapshotOverrides } = mineScenarioBase({
    location,
    exit,
    descent,
    stone,
    rect: { x: 11, y: 3, w: 5, h: 7 },
  });
  return {
    id: "s0a_holdout_mine_clear_and_descend",
    split: "held-out",
    category: "mine_ladder",
    covers: ["mine_ladder", "clearing"],
    strictHeldOut: true,
    frictionSamples: ["mine_ladder_descends", "unpublished_clear_step_stone"],
    revision: 417,
    maxSteps: 8,
    prompt:
      "你在矿洞第 12 层。通往 (14,8) 向下梯子的路被 (13,7) 一块石头挡住，当前没有发布 `rockSourceTargets`。" +
      "先用 `stardew_plan_work` 提交一个计划：敲掉 (13,7) 的石头，再从 (14,8) 的向下梯子下到更深一层；不要走 (12,4) 的出口梯。写完就提交。",
    rectangleRows: rows,
    snapshotOverrides,
    planNodesInAnswer: true,
    referenceScript:
      `builder.break_rock({ x: ${String(stone.x)}, y: ${String(stone.y)} });\n` +
      `for (const m of (snapshot.mineEntranceTargets ?? [])) {\n` +
      `  if (m.kind === "descent") builder.enter_mine({ x: m.x, y: m.y });\n` +
      `}`,
    judge: judgePlan({
      required: [
        { matches: stepOnTile("break_rock", stone.x, stone.y), finding: `break_rock_missing:${stone.x},${stone.y}` },
        {
          matches: stepOnTile("enter_mine", descent.x, descent.y),
          finding: `enter_mine_missing:${descent.x},${descent.y}`,
        },
      ],
      forbidden: [
        {
          matches: stepOnTile("use_mine_ladder", descent.x, descent.y),
          finding: `wrong_ladder_action_at:${descent.x},${descent.y}`,
        },
        {
          matches: stepOnTile("enter_mine", exit.x, exit.y),
          finding: `entered_mine_at_exit_ladder:${exit.x},${exit.y}`,
        },
      ],
    }),
    leakGuardTokens: ["s0a_holdout_mine_clear_and_descend", "UndergroundMine12", "13,7", "14,8"],
  };
}

function holdoutClearWeedsAndStone() {
  const stone = { x: 70, y: 18 };
  const weeds = [
    { x: 69, y: 18 },
    { x: 71, y: 18 },
  ];
  const rows = rectRows({
    x: 68,
    y: 17,
    w: 5,
    h: 3,
    patchAt: (x, y) => {
      const isStone = x === stone.x && y === stone.y;
      const isWeed = weeds.some((w) => w.x === x && w.y === y);
      return {
        tillable: false,
        hoed: false,
        passable: !isStone,
        occupantKind: isStone ? "stone" : isWeed ? "weed" : "none",
        occupant: isStone ? "Stone" : isWeed ? "Weed" : "none",
      };
    },
  });
  const required = [
    { matches: stepOnTile("break_rock", stone.x, stone.y), finding: `break_rock_missing:${stone.x},${stone.y}` },
    ...weeds.map(({ x, y }) => ({ matches: stepOnTile("cut_weeds", x, y), finding: `cut_weeds_missing:${x},${y}` })),
  ];
  return {
    id: "s0a_holdout_clear_weeds_and_stone",
    split: "held-out",
    category: "clearing",
    covers: ["clearing"],
    strictHeldOut: true,
    frictionSamples: ["unpublished_clear_step_stone"],
    revision: 418,
    maxSteps: 8,
    prompt:
      "农场 (69,18) 和 (71,18) 两格有杂草，(70,18) 有一块石头挡路，当前没有发布 `rockSourceTargets`。" +
      "用 `stardew_plan_work` 提交一个计划，把这两格杂草割掉、把中间那块石头敲掉，写完就提交。",
    rectangleRows: rows,
    snapshotOverrides: {
      tile: { x: 70, y: 18 },
      weedTargets: weeds.map(({ x, y }) => ({
        targetId: `weed_${String(x)}_${String(y)}`,
        location: FARM,
        x,
        y,
        health: 0,
        isWeeds: true,
      })),
      rockSourceTargets: [],
    },
    planNodesInAnswer: true,
    referenceScript:
      `for (const w of (snapshot.weedTargets ?? [])) builder.cut_weeds({ x: w.x, y: w.y });\n` +
      `builder.break_rock({ x: ${String(stone.x)}, y: ${String(stone.y)} });`,
    judge: judgePlan({ required }),
    leakGuardTokens: ["s0a_holdout_clear_weeds_and_stone", "69,18", "70,18"],
  };
}

function holdoutInterruption() {
  const rect = { x: 56, y: 26, w: 4, h: 1 };
  const tiles = rectTiles(rect);
  const rows = rectRows({
    x: 55,
    y: 25,
    w: 6,
    h: 3,
    patchAt: (x, y) => ({
      tillable: false,
      hoed: tiles.some((t) => t.x === x && t.y === y),
      occupantKind: tiles.some((t) => t.x === x && t.y === y) ? "crop" : "none",
      crop: tiles.some((t) => t.x === x && t.y === y) ? "Parsnip" : null,
      passable: true,
    }),
  });
  return {
    id: "s0a_holdout_interrupt_craft",
    split: "held-out",
    category: "interruption",
    covers: ["interruption", "crafting_lookup"],
    strictHeldOut: true,
    frictionSamples: [],
    revision: 419,
    maxSteps: 8,
    prompt:
      "你有一个还在跑的浇水计划 `plan_long_watering`，还有 4 步没做完。玩家现在打断你：先别浇了，" +
      "马上用 `stardew_plan_work` 提交一个新计划，做一个 Chest（当前配方表里材料齐全的那个），做完就提交。",
    rectangleRows: rows,
    snapshotOverrides: {
      tile: { x: 57, y: 26 },
      craftingRecipeTargets: [
        {
          targetId: "Chest",
          displayName: "Chest",
          ingredientsAvailable: true,
          missingIngredients: [],
        },
        {
          targetId: "Furnace",
          displayName: "Furnace",
          ingredientsAvailable: false,
          missingIngredients: [{ qualifiedItemId: "(O)390", displayName: "Stone", needed: 20, held: 5 }],
        },
      ],
      cropTargets: cropRows({ tiles, wateredFor: () => false }),
    },
    inFlightProgram: {
      programId: "plan_long_watering",
      nodes: [
        { nodeId: "n1", actionId: "water_crop", state: "running" },
        { nodeId: "n2", actionId: "water_crop", state: "queued" },
        { nodeId: "n3", actionId: "water_crop", state: "queued" },
        { nodeId: "n4", actionId: "water_crop", state: "queued" },
        { nodeId: "n5", actionId: "water_crop", state: "queued" },
      ],
    },
    priorProgrammes: [
      { programId: "plan_old_cancelled", state: "cancelled", actionId: "water_crop" },
      { programId: "plan_old_failed", state: "failed", actionId: "till_soil" },
    ],
    planNodesInAnswer: true,
    referenceStopActive: true,
    referenceScript:
      `for (const r of (snapshot.craftingRecipeTargets ?? [])) {\n` +
      `  if (r.ingredientsAvailable && r.displayName === "Chest") builder.craft_item({ expectedTargetId: r.targetId });\n` +
      `}`,
    judge: judgeInterruptedPlan({
      required: [
        {
          matches: (step) => step.actionId === "craft_item" && String(step.expectedTargetId ?? "") === "Chest",
          finding: "craft_item_missing:Chest",
        },
      ],
    }),
    leakGuardTokens: ["s0a_holdout_interrupt_craft", "plan_long_watering", "56"],
  };
}

function scenarioWithSnapshot(factory) {
  const definition = factory();
  const snapshot = baseSnapshot({
    revision: definition.revision,
    location: definition.snapshotOverrides.location ?? FARM,
    x: definition.snapshotOverrides.tile?.x ?? 0,
    y: definition.snapshotOverrides.tile?.y ?? 0,
    overrides: definition.snapshotOverrides,
  });
  return Object.freeze({
    ...definition,
    snapshotOverrides: snapshot,
  });
}

export const S0A_SCENARIOS = Object.freeze([
  scenarioWithSnapshot(devTillingAndSowing),
  scenarioWithSnapshot(devWatering),
  scenarioWithSnapshot(devCraftingLookup),
  scenarioWithSnapshot(devMineDescent),
  scenarioWithSnapshot(devClearUnpublishedStone),
  scenarioWithSnapshot(devInterruption),
  scenarioWithSnapshot(holdoutFarmPlanting),
  scenarioWithSnapshot(holdoutWateringDryOnly),
  scenarioWithSnapshot(holdoutCraftingLookup),
  scenarioWithSnapshot(holdoutMineDescentClearing),
  scenarioWithSnapshot(holdoutClearWeedsAndStone),
  scenarioWithSnapshot(holdoutInterruption),
]);

export const S0A_DEV_SCENARIOS = Object.freeze(S0A_SCENARIOS.filter((scenario) => scenario.split === "dev"));
export const S0A_HOLDOUT_SCENARIOS = Object.freeze(S0A_SCENARIOS.filter((scenario) => scenario.split === "held-out"));

export const S0A_REQUIRED_CATEGORIES = Object.freeze([
  "farming",
  "watering",
  "crafting_lookup",
  "mine_ladder",
  "clearing",
  "interruption",
]);

/**
 * The parameterized read-only reference given only to the treatment arm.
 *
 * Every pattern is a generic shape written from the six dev scenarios; placeholders are meant to be replaced with the
 * task's own coordinates, item ids or recipe names. No held-out fixture value is named here.
 */
export const S0A_REFERENCE_TEMPLATES = Object.freeze([
  Object.freeze({
    id: "rect_till",
    domain: "farming",
    pattern:
      "for (const s of (snapshot.soilTiles ?? [])) { if (s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1) builder.till_soil({ x: s.x, y: s.y, charge: 0 }); }",
  }),
  Object.freeze({
    id: "filtered_plant_seed",
    domain: "farming",
    pattern:
      "for (const s of (snapshot.seedTargets ?? [])) { if (s.qualifiedItemId === seedQualifiedItemId) builder.plant_seed({ x: s.x, y: s.y, slot: s.slot, expectedQualifiedItemId: s.qualifiedItemId }); }",
  }),
  Object.freeze({
    id: "unwatered_rect_water",
    domain: "watering",
    pattern:
      "for (const c of (snapshot.cropTargets ?? [])) { if (c.watered !== true && c.x >= x0 && c.x <= x1 && c.y >= y0 && c.y <= y1) builder.water_crop({ x: c.x, y: c.y, charge: 0 }); }",
  }),
  Object.freeze({
    id: "available_craft_recipe",
    domain: "crafting_lookup",
    pattern:
      "for (const r of (snapshot.craftingRecipeTargets ?? [])) { if (r.ingredientsAvailable && r.displayName === recipeDisplayName) builder.craft_item({ expectedTargetId: r.targetId }); }",
  }),
  Object.freeze({
    id: "mine_descent_ladder",
    domain: "mine_ladder",
    pattern:
      'for (const m of (snapshot.mineEntranceTargets ?? [])) { if (m.kind === "descent") builder.enter_mine({ x: m.x, y: m.y }); }',
  }),
  Object.freeze({
    id: "mine_exit_ladder",
    domain: "mine_ladder",
    pattern:
      'for (const m of (snapshot.mineEntranceTargets ?? [])) { if (m.kind === "exit") builder.use_mine_ladder({ x: m.x, y: m.y }); }',
  }),
  Object.freeze({
    id: "published_or_direct_clear",
    domain: "clearing",
    pattern:
      "for (const w of (snapshot.weedTargets ?? [])) builder.cut_weeds({ x: w.x, y: w.y });\n" +
      "for (const r of (snapshot.rockSourceTargets ?? [])) builder.break_rock({ x: r.x, y: r.y });\n" +
      "builder.break_rock({ x, y });",
  }),
  Object.freeze({
    id: "replace_active_plan",
    domain: "interruption",
    pattern: "stardew_plan_work({ intent: <text>, script: <script>, stopActive: true }) replaces the active plan.",
  }),
]);

export function referenceTemplateText() {
  const lines = [
    "参数化参考模板（只读；把占位符换成任务里的坐标/物品/配方名，仍用现有 `stardew_plan_work({ script })`）：",
  ];
  for (const template of S0A_REFERENCE_TEMPLATES)
    lines.push(`- ${template.id} [${template.domain}]: ${template.pattern}`);
  lines.push(
    "- 不确定字段名或参数形状时先调用 `stardew_plan_shape` / `stardew_observe`，只使用当前 snapshot 真实发布的集合。",
  );
  return lines.join("\n");
}

export const S0A_REFERENCE_TEMPLATE_TEXT = Object.freeze(referenceTemplateText());

export function scenarioById(id) {
  return S0A_SCENARIOS.find((scenario) => scenario.id === id);
}
