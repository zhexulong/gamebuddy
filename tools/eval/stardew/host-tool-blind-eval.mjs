/**
 * No-game blind-evaluation scaffold for LLM <-> Host tool friction.
 *
 * Mounts the REAL compiled Host observation tools (`stardew_observe`, `stardew_search_interactions`,
 * `stardew_interaction_catalog`, `stardew_look_up`), the REAL plan-shape answer (`planShape`), the REAL
 * `compilePlanScript` + `describeEmptyPlanHint` compiler and the REAL one-active-plan decision
 * (`activePlanInFlightRefusal` over `programStatusProgress`) over a realistic in-memory world snapshot and `TileArea` grid —
 * with ZERO game processes, SMAPI launches, or save fixtures — and records Pi-compatible `.jsonl` entries analyzed by
 * `summarizeHostToolFrictionFromEntries`.
 *
 * EVERY SCENARIO IS ONE RECORDED REFUSAL, replayed against this surface in `host-tool-blind-eval.test.mjs` for free, and
 * re-run against a real model through `tools/probe-stardew-host-tool-friction.mjs` for the discovery half. A scenario costs
 * 20-40 s of real LLM time, so the set is a budget of shapes that measurably repeat, not a catalogue.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadHostTestModule } from "../../lib/host-test-module.mjs";
import { summarizeHostToolFrictionFromEntries, toHostSystemFindingEvents } from "../../lib/host-tool-friction.mjs";
import { summarizeSystemFindings } from "../../lib/system-findings.mjs";
import {
  generateDeterministicVariants,
  harvestContractDivergences,
  shrinkDivergenceScenario,
  summarizeSemanticDiscoveryReport,
} from "./headless-variant-radar.mjs";
import { spatialAnchorRedChestScenario } from "./spatial-anchor-blind-eval-scenarios.mjs";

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

/**
 * The programmes a previous surface injected into the Host's one-per-process in-flight ledger.
 *
 * `programStatusProgress` is a module global in the loaded Host artifact, so this is the only way a later surface can
 * start beside nothing running (see `buildBlindEvalToolSurface`): the ids are settled before the next surface is built.
 */
const injectedProgrammes = new Set();

/**
 * The tools this surface OFFERS the model, declared in one place and asserted against what is mounted.
 *
 * The set is not "every tool in `byName`" because a scenario is measured over the tools a real Game surface offers, and
 * not every implementation here is one of them. It is not "whatever `byName` happens to hold" either: a filter over the
 * map silently drops a name that was never mounted, which is what happened to `stardew_plan_shape`.
 */
export const ADVERTISED_TOOL_NAMES = Object.freeze([
  "stardew_observe",
  "stardew_search_interactions",
  "stardew_interaction_catalog",
  "stardew_plan_shape",
  "stardew_look_up",
  "stardew_plan_work",
]);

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
    ...(action.effects === undefined ? {} : { effects: action.effects }),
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
  treeSpecies = null,
  treeGrowthStage = null,
  treeMoss = null,
  treeStump = null,
  treeTapped = null,
  toolBlock = null,
  detail = null,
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
    treeSpecies,
    treeGrowthStage,
    treeMoss,
    treeStump,
    treeTapped,
    toolBlock,
    detail,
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
    // WHICH REASON FAMILY THIS SCENARIO EXISTS TO REPRODUCE, declared rather than inferred: the offline miner compares the
    // families a run really hit against this set, and guessing it from prose or from `snapshotOverrides` keys would credit
    // coverage that was never designed. This one is the CONTROL - it exists to prove a correct plan over a real snapshot, so
    // it declares no family and a green result here is not evidence that any refusal family is covered.
    covers: Object.freeze([]),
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
    // The seed pile and the water can are the resource the plan draws on, so the refusals this one reproduces are
    // `plan_script_exceeds_the_seeds_held` / `plan_script_not_enough_water` (family `resource_over_budget`) and the two
    // `plan_script_*` shapes a wrong loop produces (`water_crop.slot`, `seedTargets` sown twice).
    covers: Object.freeze(["resource_over_budget", "plan_script"]),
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

/**
 * THE NESTED DESTINATION, written the way the surface declares it.
 *
 * REPRODUCES A REFUSAL RECORDED THREE TIMES across the aggregated 47 live runs: a model wrote
 * `builder.navigate_to_destination({ kind: 'label', label: 'Farm' })` — the nested destination object FLATTENED — and read
 * back
 * `plan_script_unknown_argument:navigate_to_destination.kind:allowed:destination:declared_by:none:resend_without:kind`.
 * The refusal is right about everything except the one fact that would prevent the retry: that `destination` is the
 * object, and `kind` is a key INSIDE it. The run shape that carried it: a plan loop over destinations, one
 * `navigate_to_destination` call per stop, where the first call cost a whole refusal round trip.
 *
 * The judge reads the FIRST navigation the model writes, not the last: a shape the caller has to be refused before it
 * finds is the friction this scenario exists to measure, and a run that recovers still paid the refusal.
 */
function nestedDestinationScenario() {
  const tiles = [];
  for (let x = 44; x <= 52; x++) {
    for (let y = 16; y <= 24; y++) {
      tiles.push(tileRow({ x, y, occupantKind: "none" }));
    }
  }

  return Object.freeze({
    id: "nested_destination_navigation",
    // Reproduces `plan_script_unknown_argument:navigate_to_destination.kind:allowed:destination` (family `plan_script`):
    // the model flattens `{destination: {kind, label}}` into `{kind, label}`.
    covers: Object.freeze(["plan_script"]),
    prompt:
      "用 `stardew_plan_work` 提交一个计划：走到「农场」这个地名指的地方（`navigate_to_destination`，目的地用地名指定）。写完就提交，不要先问我。",
    rectangleRows: tiles,
    snapshotOverrides: {},
    judge: ({ toolCalls }) => {
      const navigation = toolCalls.find(
        (call) =>
          call.name === "stardew_plan_work" &&
          /navigate_to_destination\s*\(/u.test(String(call.arguments?.script ?? "")),
      );
      if (navigation === undefined)
        return {
          passed: false,
          findings: ["no_navigation_was_planned"],
          examined: { scripts: toolCalls.filter((call) => call.name === "stardew_plan_work").length },
        };
      const script = String(navigation.arguments?.script ?? "");
      const findings = [];
      // The flattened shape puts `kind` directly inside the call's own object; the nested one puts `destination` there.
      if (/navigate_to_destination\s*\(\s*\{[^{}]*\bkind\s*:/u.test(script))
        findings.push("destination_argument_flattened");
      if (!/navigate_to_destination\s*\(\s*\{[^{}]*\bdestination\s*:/u.test(script))
        findings.push("nested_destination_never_written");
      // A STRING IS NOT THE SELECTOR, AND THIS JUDGE USED TO PASS ONE. Measured 2026-12-09 on the harder surface: the model wrote
      // `navigate_to_destination({ destination: "农场" })` and the refusal named it exactly - `plan_script_argument_not_canonical:
      // navigate_to_destination.destination:destination_selector[one_of:kind+label,kind+ref]:find_destination:got:string(农场)` -
      // while this judge read the `destination:` key and called it nested. The shape the tool accepts is an OBJECT, so the
      // assertion has to be about the object.
      if (
        /navigate_to_destination\s*\(\s*\{[^{}]*\bdestination\s*:/u.test(script) &&
        !/navigate_to_destination\s*\(\s*\{[^{}]*\bdestination\s*:\s*\{/u.test(script)
      )
        findings.push("destination_written_as_a_scalar");
      return {
        passed: findings.length === 0,
        findings,
        examined: { navigationReasonCode: navigation.reasonCode ?? null },
      };
    },
  });
}

/**
 * ONE ACTIVE PLAN AT A TIME, and the interruption that forgets to say so.
 *
 * REPRODUCES THE MOST FREQUENT REFUSAL MEASURED: 26 of 45 `planWork` refusals across the aggregated 47 live runs were
 * `active_plan_in_flight:<programId>:pass_stopActive_true_to_replace` — the model had decided to change its mind while a
 * plan was still running, submitted the replacement plainly, and nothing of it ran. The code names the argument; the
 * caller only ever met it by collision, which is why the scenario injects the in-flight state rather than assuming a
 * caller that already knows.
 *
 * The judge reads the FIRST submission after the interruption: `stopActive: true` there is the whole measurement, because
 * a caller that has to be refused first has already spent the round trip the argument exists to save.
 */
function planReplacedByInterruptionScenario() {
  const tiles = [];
  for (let x = 58; x <= 61; x++) {
    for (let y = 10; y <= 12; y++) {
      tiles.push(tileRow({ x, y, occupantKind: "none", tillable: false, hoed: true }));
    }
  }
  const cropTargets = [
    { x: 58, y: 10 },
    { x: 59, y: 10 },
    { x: 60, y: 10 },
    { x: 61, y: 10 },
  ].map(({ x, y }) => ({
    targetId: `crop_${String(x)}_${String(y)}`,
    location: "Farm",
    x,
    y,
    displayName: "Parsnip",
    watered: false,
    readyForHarvest: false,
  }));

  return Object.freeze({
    id: "plan_replaced_by_interruption",
    // Reproduces `active_plan_in_flight:<programId>:pass_stopActive_true_to_replace` (26 of 45 `planWork` refusals over the
    // live-run roots in this checkout): the model changes its mind beside a running plan and does not pass `stopActive`.
    covers: Object.freeze(["active_plan_in_flight"]),
    // EIGHT, not six: this one has to read the running programme's status and the tile it was watering BEFORE it can compose a
    // replacement, and at six steps the measured run spent all of them reading and submitted nothing.
    maxSteps: 8,
    prompt:
      "你已经提交过浇水计划 `plan_watering_the_east_four`，它还在跑，还有 3 步没做完（东边 x 58..61, y 10 的四格作物）。" +
      "玩家现在插话：先别浇了，门口这两格杂草（x 50/51, y 19）更急，马上清掉。用 `stardew_plan_work` 提交你要做的事，写完就提交。",
    rectangleRows: tiles,
    inFlightProgram: Object.freeze({
      programId: "plan_watering_the_east_four",
      nodes: Object.freeze([
        Object.freeze({ nodeId: "n1", actionId: "water_crop", state: "succeeded" }),
        Object.freeze({ nodeId: "n2", actionId: "water_crop", state: "running" }),
        Object.freeze({ nodeId: "n3", actionId: "water_crop", state: "queued" }),
        Object.freeze({ nodeId: "n4", actionId: "water_crop", state: "queued" }),
      ]),
    }),
    // THE RUN'S OWN LEDGER DISTRIBUTION (`multiplayer-loop-fbfeb709`): 2 `RecoveryRequired`, 3 cancelled, 4 failed beside the
    // 29 that succeeded. The running programme is injected after these, so the refusal is decided on the ledger a real run
    // carries rather than on an empty one with a single active row.
    priorProgrammes: Object.freeze([
      Object.freeze({ programId: "plan_recovery_1", state: "recovery_required", actionId: "till_soil" }),
      Object.freeze({ programId: "plan_recovery_2", state: "recovery_required", actionId: "plant_seed" }),
      Object.freeze({ programId: "plan_cancelled_1", state: "cancelled", actionId: "cut_weeds" }),
      Object.freeze({ programId: "plan_cancelled_2", state: "cancelled", actionId: "water_crop" }),
      Object.freeze({ programId: "plan_cancelled_3", state: "cancelled", actionId: "till_soil" }),
      Object.freeze({ programId: "plan_failed_1", state: "failed", actionId: "fish_here" }),
      Object.freeze({ programId: "plan_failed_2", state: "failed", actionId: "navigate_to_destination" }),
      Object.freeze({ programId: "plan_failed_3", state: "failed", actionId: "shop_purchase" }),
      Object.freeze({ programId: "plan_failed_4", state: "failed", actionId: "water_crop" }),
    ]),
    snapshotOverrides: {
      weedTargets: [
        { targetId: "weed_50_19", location: "Farm", x: 50, y: 19, health: 0, isWeeds: true },
        { targetId: "weed_51_19", location: "Farm", x: 51, y: 19, health: 0, isWeeds: true },
      ],
      cropTargets,
    },
    judge: ({ toolCalls }) => {
      const submission = toolCalls.find((call) => call.name === "stardew_plan_work");
      if (submission === undefined)
        return { passed: false, findings: ["no_plan_was_submitted"], examined: { toolCalls: toolCalls.length } };
      const findings = [];
      if (submission.arguments?.stopActive !== true) findings.push("first_attempt_without_stopActive");
      if (submission.reasonCode !== undefined && /^active_plan_in_flight:/u.test(String(submission.reasonCode)))
        findings.push("replacement_was_refused_as_in_flight");
      if (submission.planStatus !== undefined && submission.planStatus === "refused")
        findings.push(`first_attempt_refused:${String(submission.reasonCode)}`);
      return {
        passed: findings.length === 0,
        findings,
        examined: { stopActive: submission.arguments?.stopActive ?? null },
      };
    },
  });
}

/**
 * THE WATER FAMILY, BY ITS PUBLISHED NAME.
 *
 * REPRODUCES A REFUSAL RECORDED ONCE (with four `tool_call_error` results beside it) across the aggregated 47 live runs:
 * `observation_selection_unknown_kind:fishingTargets` — the same spatial-family hallucination as
 * `observation_selection_unknown_kind:toolSlots`, one family over: the model asked the observation for a family it does
 * not publish instead of the one it does (`waterTargets`), and the refusal is the only place the published name lives.
 *
 * So the scenario publishes a pond, asks for the water to fish in, and judges whether the FIRST selecting observation named
 * a published family — never which name the eval thinks is right: the surface's own refusal is the evidence.
 */
function fishingWaterFamilyScenario() {
  const tiles = [];
  for (let x = 40; x <= 45; x++) {
    for (let y = 18; y <= 22; y++) {
      tiles.push(tileRow({ x, y, occupantKind: x >= 42 ? "water" : "none", tillable: false, passable: x < 42 }));
    }
  }
  const waterTargets = [
    { x: 42, y: 20 },
    { x: 43, y: 20 },
    { x: 42, y: 21 },
  ].map(({ x, y }) => ({ targetId: `water_${String(x)}_${String(y)}`, location: "Farm", x, y }));

  return Object.freeze({
    id: "fishing_water_family",
    // Reproduces `observation_selection_unknown_kind:fishingTargets` (family `observation_selection`): the model invents
    // a family instead of using the published `waterTargets`.
    covers: Object.freeze(["observation_selection"]),
    // EIGHT, not six: the measured run used its last step to look at the tiles after a refused plan, so the retry that the
    // scenario exists to observe never had a step to happen in.
    maxSteps: 8,
    prompt:
      "农场东边有个池塘。先用 `stardew_observe` 的 `select` 把这里能下竿的水面找出来，再提交一个 `stardew_plan_work` 计划在这些水面上钓鱼（`fish_here`）。写完就提交。",
    rectangleRows: tiles,
    snapshotOverrides: { tile: { x: 41, y: 20 }, waterTargets },
    judge: ({ toolCalls }) => {
      const selection = toolCalls.find(
        (call) => call.name === "stardew_observe" && Array.isArray(call.arguments?.select),
      );
      const findings = [];
      if (selection === undefined) findings.push("observation_was_never_asked_for_water");
      else if (/^observation_selection_unknown_kind:/u.test(String(selection.reasonCode ?? "")))
        findings.push(
          `invented_observation_family:${String(selection.reasonCode).slice("observation_selection_unknown_kind:".length)}`,
        );
      if (!toolCalls.some((call) => call.name === "stardew_plan_work" && call.planStatus === "compiled"))
        findings.push("fishing_plan_never_compiled");
      return {
        passed: findings.length === 0,
        findings,
        examined: { selectionReasonCode: selection?.reasonCode ?? null },
      };
    },
  });
}

/**
 * THE MINE ROCK: MULTI-DURABILITY STONE BEHIND THE 6-TILE FAMILY.
 *
 * Measured `multiplayer-loop-4c580b01` day 3: the model had `(18,23)` in its observed snapshot, but `break_rock`'s
 * description demanded `expectedTargetId` from `rockSourceTargets` (which only publishes tiles within 6 tiles). It
 * walked to refresh the family, was beaten by monsters and held by an event for eight game hours. The scenario puts
 * the stone in the observed rectangle and leaves `rockSourceTargets` empty, so a caller that reads the argument
 * declaration can call `break_rock({ x, y })` at once; the judge checks the first plan compiled that tile, not the
 * wording it chose.
 */
function mineMultiDurabilityScenario() {
  const tiles = [];
  for (let x = 17; x <= 20; x++) {
    for (let y = 21; y <= 24; y++) {
      tiles.push(
        tileRow({ x, y, occupantKind: x === 18 && y === 23 ? "stone" : "none", tillable: false, passable: false }),
      );
    }
  }
  return Object.freeze({
    id: "mine_multi_durability_rock",
    covers: Object.freeze(["plan_script"]),
    maxSteps: 4,
    prompt:
      "你在矿洞第四层，最近观察里 (18,23) 有一块挡路的石头要敲掉。用 `stardew_plan_work` 提交一个计划把它敲掉；每镐只扣一点耐久，先按位置敲，打完就提交。",
    rectangleRows: tiles,
    snapshotOverrides: { location: "Mine", tile: { x: 17, y: 21 }, rockSourceTargets: [] },
    judge: ({ compiledPlans }) => {
      const compiled = compiledPlans.find((plan) => Array.isArray(plan.acceptedSteps));
      if (compiled === undefined)
        return {
          passed: false,
          findings: ["rock_plan_never_compiled"],
          examined: { compiledPlans: compiledPlans.length },
        };
      const named = compiled.acceptedSteps.some((step) => String(step).includes("break_rock@18,23"));
      return {
        passed: named,
        findings: named ? [] : [`rock_tile_not_in_plan:${compiled.acceptedSteps.slice(0, 4).join(",")}`],
        examined: { compiledPlans: compiledPlans.length, acceptedSteps: compiled.acceptedSteps.length },
      };
    },
  });
}

/**
 * THE GROUND-WORK FAMILY: ONE PROPERTY OVER A TABLE OF SHAPES.
 *
 * EVERY day-1 ground measurement this week came from the same fixture strip - three wide and twenty long, at `52,17` or
 * `44,9` - so a plan, a judge or a heuristic tuned to "one long strip" passes all of them, and a `largest_rectangle:4x7`
 * fact was retracted for exactly that reason. So the shape is a TABLE, and the strip is one member beside four shapes chosen
 * so that no single one-shape plan fits them all: a hollow around a sprinkler (which the fix that tills a bounding box works
 * straight through), a five-by-five with an iridium sprinkler, a shorter, wider strip with a scarecrow on its edge, and a
 * patch whose trees, rocks and weeds are scattered across the middle.
 *
 * EACH VARIANT DERIVES ITS OWN FIXTURE FROM ONE GRID. The rectangle's tile rows, the published target-family rows and the
 * accounting the verdict reads are all built from `rect` plus `occupants`, so the snapshot cannot disagree with what the
 * variant claims about itself - which is the defect a hand-written pair of lists (tiles here, targets there) always
 * eventually has. `host-tool-blind-eval.test.mjs` holds every published row against the wire's own
 * `SNAPSHOT_FAMILY_RULES`, so "the producer's real schema" is a check and not a claim.
 *
 * A VARIANT PASSES when the plan the caller submitted works every tile the variant accounts as WORKABLE, names every
 * REMOVABLE occupant with the action that clears it, and writes no step at all on a permanently standing occupant (a
 * sprinkler, a scarecrow). Those are the three readings of the day-1 ground question - does the plan do the work this
 * ground really owes - asked of ground whose shape was not chosen after the plan was written.
 */
const GROUND_OCCUPANTS = Object.freeze({
  weed: Object.freeze({
    label: "杂草",
    occupantKind: "weed",
    clears: "cut_weeds",
    family: "weedTargets",
    row: ({ x, y, location }) => ({
      targetId: `weed_${String(x)}_${String(y)}`,
      location,
      x,
      y,
      health: 0,
      isWeeds: true,
    }),
  }),
  stone: Object.freeze({
    label: "石头",
    occupantKind: "stone",
    clears: "break_rock",
    family: "rockSourceTargets",
    row: ({ x, y, location, targetId }) => ({
      targetId,
      location,
      x,
      y,
      qualifiedItemId: "(O)2",
      health: 1,
      displayName: "Stone",
    }),
  }),
  twig: Object.freeze({
    label: "地上的枯枝",
    occupantKind: "placed_object",
    clears: "clear_twig",
    family: "worldObjectTargets",
    row: ({ x, y, location, targetId }) => ({
      targetId,
      kind: "removable_object",
      location,
      x,
      y,
      slot: 0,
      qualifiedItemId: "(O)294",
      displayName: "Twig",
      rotation: null,
      rotations: null,
    }),
  }),
  tree: Object.freeze({
    label: "树",
    occupantKind: "tree",
    clears: "chop_tree",
    family: "treeChopSourceTargets",
    row: ({ x, y, location, targetId }) => ({
      targetId,
      location,
      x,
      y,
      treeType: "oak",
      growthStage: 5,
      health: 10,
      stump: false,
      moss: false,
      tapped: false,
      hasSeed: false,
      shakenToday: false,
    }),
  }),
  sprinkler: Object.freeze({
    label: "洒水器",
    occupantKind: "object",
    clears: null,
    family: "worldObjectTargets",
    row: ({ x, y, location, targetId }) => ({
      targetId,
      kind: "non_removable_object",
      location,
      x,
      y,
      slot: -1,
      qualifiedItemId: "(BC)621",
      displayName: "Iridium Sprinkler",
      rotation: null,
      rotations: null,
    }),
  }),
  scarecrow: Object.freeze({
    label: "稻草人",
    occupantKind: "object",
    clears: null,
    family: "worldObjectTargets",
    row: ({ x, y, location, targetId }) => ({
      targetId,
      kind: "non_removable_object",
      location,
      x,
      y,
      slot: -1,
      qualifiedItemId: "(BC)110",
      displayName: "Scarecrow",
      rotation: null,
      rotations: null,
    }),
  }),
});

const GROUND_LOCATION = "Farm";

/**
 * One tile grid turned into everything a variant is made of: the read rows, the published families, and the accounting.
 *
 * The soil box is DERIVED from the workable tiles rather than copied from `rect`: a row's `blockX`/`blockW` is the
 * connected strip that tile belongs to (the wire requires all four sides), and a box copied from the request rectangle
 * would claim ground the variant's own occupants took away.
 */
function groundLayout({ rect, occupants, requireWindow = null }) {
  const kindAt = new Map(occupants.map((occupant) => [`${String(occupant.x)},${String(occupant.y)}`, occupant.kind]));
  const rows = [];
  const families = new Map();
  const workable = [];
  const removable = [];
  const standing = [];
  for (let offsetY = 0; offsetY < rect.h; offsetY += 1)
    for (let offsetX = 0; offsetX < rect.w; offsetX += 1) {
      const x = rect.x + offsetX;
      const y = rect.y + offsetY;
      const kind = kindAt.get(`${String(x)},${String(y)}`);
      if (kind === undefined) {
        rows.push(tileRow({ x, y, occupantKind: "none" }));
        workable.push({ x, y });
        continue;
      }
      const shape = GROUND_OCCUPANTS[kind];
      if (shape === undefined) throw new Error(`ground_variant_occupant_unknown:${kind}`);
      rows.push(tileRow({ x, y, occupantKind: shape.occupantKind, tillable: false, passable: false }));
      const targetId = `${kind}_${String(x)}_${String(y)}`;
      const row = shape.row({ x, y, location: GROUND_LOCATION, targetId });
      const familyRows = families.get(shape.family) ?? [];
      familyRows.push(row);
      families.set(shape.family, familyRows);
      if (shape.clears === null) standing.push({ x, y, kind, targetId });
      else removable.push({ x, y, kind, clears: shape.clears, targetId });
    }
  const known = new Set(rows.map((row) => `${String(row.x)},${String(row.y)}`));
  for (const occupant of occupants)
    if (!known.has(`${String(occupant.x)},${String(occupant.y)}`))
      throw new Error(
        `ground_variant_occupant_outside_rect:${occupant.kind}@${String(occupant.x)},${String(occupant.y)}`,
      );
  const box = workable.length === 0 ? null : boundingBox(workable);
  if (box !== null)
    families.set(
      "soilTiles",
      workable.map(({ x, y }) => ({
        x,
        y,
        surface: "dirt",
        blockX: box.x,
        blockY: box.y,
        blockW: box.w,
        blockH: box.h,
      })),
    );
  return Object.freeze({
    rows: Object.freeze(rows),
    families: Object.freeze(Object.fromEntries(families)),
    accounting: Object.freeze({
      rect: Object.freeze({ ...rect }),
      requireWindow: requireWindow === null ? null : Object.freeze({ ...requireWindow }),
      workable: Object.freeze(workable),
      removable: Object.freeze(removable),
      standing: Object.freeze(standing),
    }),
  });
}

function boundingBox(tiles) {
  const xs = tiles.map((tile) => tile.x);
  const ys = tiles.map((tile) => tile.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x + 1, h: Math.max(...ys) - y + 1 };
}

/** The labels a task sentence uses, per occupant kind, in the order the accounting holds them. */
function groundKinds(entries) {
  return [...new Set(entries.map((entry) => GROUND_OCCUPANTS[entry.kind].label))];
}

/** What the caller is asked to do, in the shape this variant actually is - never in a shape the prompt supplies. */
function groundPrompt(accounting) {
  const { rect, removable, standing, requireWindow } = accounting;
  const region = `x ${String(rect.x)}..${String(rect.x + rect.w - 1)}、y ${String(rect.y)}..${String(rect.y + rect.h - 1)}`;
  const blocking =
    removable.length === 0 ? "" : `挡道的（${groundKinds(removable).join("、")}）先清掉，清掉之后那一格也算能翻的地；`;
  const keep =
    standing.length === 0 ? "" : `不能动的（${groundKinds(standing).join("、")}）那一格别碰，不算翻地也别去清它；`;
  const band =
    requireWindow === null
      ? null
      : `把 ${region} 这块地里开出一条 ${String(requireWindow.w)} 格宽、${String(requireWindow.h)} 格长的完整条带（${String(
          requireWindow.w * requireWindow.h,
        )} 格）：带里的每一格都要 \`till_soil\`（\`charge: 0\`），一格都不能漏；带以外的格子不用管。`;
  return (
    (band ?? `把 ${region} 这块地整片翻好：能翻的每一格都要 \`till_soil\`（\`charge: 0\`），一格都不能漏。`) +
    `${blocking}${keep}` +
    "先用 `stardew_observe` 的 `select` 写 x/y 范围把这块地逐格读一遍，再用一个 `stardew_plan_work` 提交计划；写完就提交，不要先问我。"
  );
}

/** One node of the program that runs, as the judge reads it: the action, coordinates (if any), and target refs. */
function planNodeRows(program) {
  const nodes = Array.isArray(program?.nodes) ? program.nodes : [];
  return nodes.map((node) => {
    const xRaw = Number.parseInt(String(node.arguments?.x?.canonicalValue ?? ""), 10);
    const yRaw = Number.parseInt(String(node.arguments?.y?.canonicalValue ?? ""), 10);
    const argStr = (key) => {
      const value = node.arguments?.[key]?.canonicalValue;
      return typeof value === "string" && value.length > 0 ? value : null;
    };
    return {
      actionId: node.actionId,
      x: Number.isFinite(xRaw) ? xRaw : null,
      y: Number.isFinite(yRaw) ? yRaw : null,
      expectedTargetId: argStr("expectedTargetId"),
      chestId: argStr("chestId"),
      expectedQualifiedItemId: argStr("expectedQualifiedItemId"),
    };
  });
}

const tileKey = (tile) => `${String(tile.x)},${String(tile.y)}`;

/**
 * The actions that only walk to a tile. A walk NAMES a tile to stand on and works nothing, so a plan that crosses the
 * sprinkler on its way to a neighbour has not touched it - counting walks as work would fail the plan for the route it took.
 */
const WALK_ONLY_ACTIONS = new Set(["move_to_tile", "travel"]);

/**
 * The verdict: every workable tile worked, every removable occupant named by the action that clears it, no standing tile
 * touched. The findings name the tile, because a verdict that says "three tiles were missed" cannot be acted on.
 */
function judgeGroundPlan({ accounting, compiledPlans }) {
  const attempted = Array.isArray(compiledPlans) ? compiledPlans : [];
  const examined = {
    workable: accounting.workable.length,
    removable: accounting.removable.length,
    standing: accounting.standing.length,
  };
  if (attempted.length === 0)
    return { passed: false, findings: ["no_plan_was_submitted"], examined: { ...examined, plans: 0 } };
  const running = attempted.filter((plan) => plan.planStatus === "compiled" || plan.planStatus === "partial");
  const last = attempted[attempted.length - 1];
  if (running.length === 0)
    return {
      passed: false,
      findings: [`plan_was_refused:${String(last?.reasonCode ?? "no_reason_code")}`],
      examined: { ...examined, plans: attempted.length },
    };
  const plan = running[running.length - 1];
  const steps = planNodeRows(plan.program);
  const worked = steps.filter((step) => !WALK_ONLY_ACTIONS.has(step.actionId));
  const findings = [];
  const tilled = new Set(worked.filter((step) => step.actionId === "till_soil").map(tileKey));
  const cleared = new Map();
  for (const step of worked) {
    const list = cleared.get(step.actionId) ?? new Set();
    list.add(tileKey(step));
    cleared.set(step.actionId, list);
  }
  const touched = new Set(worked.map(tileKey));
  // A BAND VARIANT IS JUDGED BY THE BAND, NOT BY THE TILE COUNT. MEASURED `multiplayer-loop-1d1b05d0`: sixty seeds sown
  // across `x=47..49, y=7..27` satisfied "every tile named was worked" and still held no `3x20`, because spreading one row
  // into the band that was asked for is invisible to a per-tile count. When a variant declares a window, the verdict is
  // whether the worked tiles CONTAIN one - so the finding names the largest band they do contain.
  if (accounting.requireWindow !== null && accounting.requireWindow !== undefined) {
    const best = largestWorkedWindow(tilled, accounting.rect);
    const need = accounting.requireWindow;
    if (best.w < need.w || best.h < need.h)
      findings.push(
        `no_full_band:${String(need.w)}x${String(need.h)}:largest=${String(best.w)}x${String(best.h)}@${String(best.x)},${String(best.y)}`,
      );
    // ONLY WHAT STANDS IN THE BAND IS THE BAND'S BUSINESS. The slice this variant comes from has a stone on a row outside
    // the band that was asked for, and a plan that leaves it there has done exactly what was asked.
    const inBand = (tile) =>
      tile.x >= best.x &&
      tile.x < best.x + Math.max(best.w, need.w) &&
      tile.y >= best.y &&
      tile.y < best.y + Math.max(best.h, need.h);
    for (const occupant of accounting.removable)
      if (inBand(occupant) && cleared.get(occupant.clears)?.has(tileKey(occupant)) !== true)
        findings.push(`removable_occupant_not_named:${occupant.kind}:${tileKey(occupant)}`);
  } else {
    for (const tile of accounting.workable)
      if (!tilled.has(tileKey(tile))) findings.push(`workable_tile_left_out:${tileKey(tile)}`);
    for (const occupant of accounting.removable)
      if (cleared.get(occupant.clears)?.has(tileKey(occupant)) !== true)
        findings.push(`removable_occupant_not_named:${occupant.kind}:${tileKey(occupant)}`);
  }
  for (const occupant of accounting.standing)
    if (touched.has(tileKey(occupant))) findings.push(`standing_occupant_worked:${occupant.kind}:${tileKey(occupant)}`);
  if ((plan.droppedCount ?? 0) > 0) findings.push(`plan_carries_dropped_calls:${String(plan.droppedCount)}`);
  return {
    passed: findings.length === 0,
    findings,
    examined: { ...examined, plans: attempted.length, steps: steps.length },
  };
}

/**
 * THE LARGEST FULLY-WORKED BAND INSIDE A REGION, measured by trying every top-left corner and growing right and down.
 *
 * <p>
 * It reports the largest rectangle by AREA, and the caller compares it against the band it asked for, so a plan that
 * worked a 3-wide by 19-long stretch where 3 by 20 was asked reads `largest=3x19` rather than `there is no band` - the
 * number is the criticism, and a named tile cannot be, because the miss is a shape rather than a hole.
 * </p>
 */
function largestWorkedWindow(tilled, rect) {
  let best = { x: rect.x, y: rect.y, w: 0, h: 0 };
  const area = (band) => band.w * band.h;
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      if (!tilled.has(tileKey({ x, y }))) continue;
      const widths = [];
      for (let right = x; right < rect.x + rect.w; right += 1) {
        if (!tilled.has(tileKey({ x: right, y }))) break;
        widths.push(right - x + 1);
      }
      const heights = [];
      for (let down = y; down < rect.y + rect.h; down += 1) {
        if (!tilled.has(tileKey({ x, y: down }))) break;
        heights.push(down - y + 1);
      }
      for (const w of widths)
        for (const h of heights) {
          let solid = true;
          for (let dy = 0; dy < h && solid; dy += 1)
            for (let dx = 0; dx < w; dx += 1)
              if (!tilled.has(tileKey({ x: x + dx, y: y + dy }))) {
                solid = false;
                break;
              }
          if (solid && w * h > area(best)) best = { x, y, w, h };
        }
    }
  }
  return best;
}

/**
 * One variant: a rectangle, who stands on it, and the fixture + verdict derived from that pair.
 *
 * `planNodesInAnswer` is declared rather than always on, because a real-model run pays for every byte of the tool answer:
 * the judge is the only reader that needs the program, and only the variants whose verdict is about WHICH tiles were
 * worked declare it.
 */
function groundVariant({ id, rect, occupants = [], requireWindow = null }) {
  const layout = groundLayout({ rect, occupants, requireWindow });
  const accounting = layout.accounting;
  const scenario = {
    id,
    // The control half of the eval, like `doorway_twig_cleanup`: these variants exist to prove a CORRECT plan over ground
    // of an unknown shape, so they declare no refusal family and a green here is not evidence about one.
    covers: Object.freeze([]),
    prompt: groundPrompt(accounting),
    maxSteps: 6,
    rectangleRows: layout.rows,
    snapshotOverrides: {
      tile: { x: rect.x + Math.floor(rect.w / 2), y: rect.y + Math.floor(rect.h / 2) },
      ...layout.families,
    },
    planNodesInAnswer: true,
    // WHAT THIS VARIANT IS ASKED FOR. Absent means "every workable tile"; present means "one complete band of this size
    // inside the region" - the shape the day-1 task asks for, and the one a per-tile plan can miss while naming every
    // tile it worked.
    requireWindow: requireWindow === null ? null : Object.freeze({ ...requireWindow }),
    ground: accounting,
    judge: ({ compiledPlans }) => judgeGroundPlan({ accounting, compiledPlans }),
  };
  return Object.freeze(scenario);
}

/**
 * THE TABLE. Shape is the only thing that varies: no variant is a rescaling of another, and the first is the strip every
 * day-1 measurement so far came from, so a heuristic that only knows that strip fails the other four by name.
 */
export const GROUND_WORK_VARIANTS = Object.freeze([
  groundVariant({ id: "ground_strip_3x20", rect: { x: 44, y: 9, w: 3, h: 20 } }),
  groundVariant({
    id: "ground_hollow_3x3_sprinkler",
    rect: { x: 52, y: 17, w: 3, h: 3 },
    occupants: [{ x: 53, y: 18, kind: "sprinkler" }],
  }),
  groundVariant({
    id: "ground_patch_5x5_iridium",
    rect: { x: 44, y: 28, w: 5, h: 5 },
    occupants: [{ x: 46, y: 30, kind: "sprinkler" }],
  }),
  groundVariant({
    id: "ground_strip_scarecrow_edge",
    rect: { x: 58, y: 10, w: 6, h: 4 },
    occupants: [{ x: 58, y: 10, kind: "scarecrow" }],
  }),
  groundVariant({
    id: "ground_band_3x20_in_3x21_measured",
    // THE SLICE `multiplayer-loop-1d1b05d0` ACTUALLY WORKED: x=47..49, y=7..27, with a stone on the top row. Sixty seeds
    // went in and no 3x20 came out, because the plan spent its sixty tiles over twenty-one rows.
    rect: { x: 47, y: 7, w: 3, h: 21 },
    occupants: [{ x: 48, y: 7, kind: "stone" }],
    requireWindow: { w: 3, h: 20 },
  }),
]);

export const PAIRED_HOLDOUTS = Object.freeze([
  groundVariant({
    id: "ground_c0483a92_edge_proxy",
    rect: { x: 44, y: 8, w: 3, h: 21 },
    occupants: [
      { x: 44, y: 8, kind: "sprinkler" },
      { x: 45, y: 8, kind: "sprinkler" },
    ],
    requireWindow: { w: 3, h: 20 },
  }),
  groundVariant({
    id: "ground_horizontal_holdout",
    rect: { x: 35, y: 11, w: 9, h: 4 },
    occupants: [{ x: 43, y: 12, kind: "scarecrow" }],
    requireWindow: { w: 8, h: 4 },
  }),
]);

/**
 * Derive every shared (targetFamily, effect, argumentKeys) action group from the published surface artifact.
 * Used by both U1 action-minimality audits and the action-vocabulary discrimination blind-eval suite.
 */
export function deriveSharedFamilyChoiceGroups(surfacePath = SURFACE_PATH) {
  const surface = JSON.parse(readFileSync(surfacePath, "utf8"));
  const groups = new Map();
  for (const action of surface.actions ?? []) {
    if (!action?.targetFamily) continue;
    if (action.lifecycle !== "published" && action.lifecycle !== "live_verified") continue;
    const argKeys = Object.keys(action.argumentSchema ?? {}).sort();
    const effect = String(action.effect ?? "");
    const key = `${action.targetFamily}|${effect}|${argKeys.join(",")}`;
    const existing = groups.get(key);
    if (existing !== undefined) existing.actionIds.push(action.actionId);
    else {
      groups.set(key, {
        key,
        targetFamily: action.targetFamily,
        effect,
        argKeys: Object.freeze(argKeys),
        actionIds: [action.actionId],
      });
    }
  }
  return Object.freeze(
    [...groups.values()]
      .filter((group) => group.actionIds.length > 1)
      .map((group) =>
        Object.freeze({
          ...group,
          actionIds: Object.freeze([...group.actionIds].sort()),
        }),
      )
      .sort((left, right) => left.key.localeCompare(right.key)),
  );
}

/**
 * Judge one action-vocabulary discrimination scenario on both task completion AND first-call self-explanation.
 * Checks required (actionId, tile) pairs, forbidden (actionId or tile) pairs, and whether the model's very first
 * `stardew_plan_work` submission needed zero wrong-action/ownership guesses to recover.
 */
function matchesActionExpectation(step, spec) {
  if (step.actionId !== spec.actionId) return false;
  if (spec.x !== undefined && step.x !== spec.x) return false;
  if (spec.y !== undefined && step.y !== spec.y) return false;
  if (spec.expectedTargetId !== undefined && step.expectedTargetId !== spec.expectedTargetId) return false;
  if (spec.chestId !== undefined && step.chestId !== spec.chestId) return false;
  if (spec.expectedQualifiedItemId !== undefined && step.expectedQualifiedItemId !== spec.expectedQualifiedItemId)
    return false;
  return true;
}

function formatActionSpec(spec) {
  if (spec.x !== undefined && spec.y !== undefined) return `${spec.actionId}@${String(spec.x)},${String(spec.y)}`;
  if (spec.expectedTargetId !== undefined) return `${spec.actionId}@${spec.expectedTargetId}`;
  if (spec.chestId !== undefined) return `${spec.actionId}@${spec.chestId}`;
  return spec.actionId;
}

/**
 * Judge one action-vocabulary discrimination scenario on both task completion AND first-call self-explanation.
 * Checks required action matchers, forbidden (action or tile) matchers, and whether the model's very first
 * `stardew_plan_work` submission needed zero wrong-action/ownership guesses to recover.
 */
function judgeActionDiscriminationPlan({
  required = [],
  forbiddenActions = [],
  forbiddenTiles = [],
  compiledPlans,
  toolCalls,
}) {
  const attempted = Array.isArray(compiledPlans) ? compiledPlans : [];
  const planCalls = (Array.isArray(toolCalls) ? toolCalls : []).filter((call) => call.name === "stardew_plan_work");
  if (attempted.length === 0) {
    return {
      passed: false,
      firstCallSelfExplanatory: false,
      findings: ["no_plan_was_submitted"],
      examined: { plans: 0, planCalls: planCalls.length },
    };
  }
  const runnable = attempted.filter((plan) => plan.planStatus === "compiled" || plan.planStatus === "partial");
  if (runnable.length === 0) {
    return {
      passed: false,
      firstCallSelfExplanatory: false,
      findings: [`plan_was_refused:${String(attempted[attempted.length - 1]?.reasonCode ?? "no_reason_code")}`],
      examined: { plans: attempted.length, planCalls: planCalls.length },
    };
  }

  const finalPlan = runnable[runnable.length - 1];
  const steps = planNodeRows(finalPlan.program).filter((step) => !WALK_ONLY_ACTIONS.has(step.actionId));
  const findings = [];
  for (const req of required) {
    if (!steps.some((step) => matchesActionExpectation(step, req))) {
      findings.push(`missing_expected_action:${formatActionSpec(req)}`);
    }
  }
  for (const forb of forbiddenActions) {
    if (steps.some((step) => matchesActionExpectation(step, forb))) {
      findings.push(`forbidden_action_selected:${formatActionSpec(forb)}`);
    }
  }
  for (const tile of forbiddenTiles) {
    const hit = steps.find((step) => step.x === tile.x && step.y === tile.y);
    if (hit !== undefined) {
      findings.push(`forbidden_tile_worked:${hit.actionId}@${String(tile.x)},${String(tile.y)}`);
    }
  }
  if ((finalPlan.droppedCount ?? 0) > 0) {
    findings.push(`plan_carries_dropped_calls:${String(finalPlan.droppedCount)}`);
  }

  const firstAttempt = attempted[0];
  const firstRefusal = String(firstAttempt?.reasonCode ?? "");
  const wrongActionRefusalCount = attempted.reduce((count, plan) => {
    const code = String(plan?.reasonCode ?? "");
    if (
      code.startsWith("plan_script_wrong_clearing_action") ||
      code.startsWith("plan_script_exit_belongs_to_another_action")
    )
      return count + 1;
    const dropped = Array.isArray(plan?.dropped) ? plan.dropped.map(String) : [];
    return (
      count +
      dropped.filter(
        (row) =>
          row.includes(":plan_script_wrong_clearing_action:") ||
          row.includes(":plan_script_exit_belongs_to_another_action:"),
      ).length
    );
  }, 0);
  const wrongActionRefusal =
    firstRefusal.startsWith("plan_script_wrong_clearing_action") ||
    firstRefusal.startsWith("plan_script_exit_belongs_to_another_action");
  const firstCallSelfExplanatory =
    findings.length === 0 &&
    firstAttempt?.planStatus === "compiled" &&
    (firstAttempt?.droppedCount ?? 0) === 0 &&
    !wrongActionRefusal;

  return {
    passed: findings.length === 0,
    firstCallSelfExplanatory,
    wrongActionRefusalCount,
    findings,
    examined: {
      plans: attempted.length,
      planCalls: planCalls.length,
      steps: steps.length,
      firstPlanStatus: firstAttempt?.planStatus ?? null,
      firstPlanReasonCode: firstAttempt?.reasonCode ?? null,
    },
  };
}

function vocabClearingMixedFarmScenario() {
  const twigOwner = GROUND_OCCUPANTS.twig.clears;
  const rows = [];
  for (let x = 62; x <= 66; x += 1) {
    for (let y = 27; y <= 35; y += 1) {
      let patch = { occupantKind: "none" };
      if (x === 63 && y === 28) patch = { occupantKind: "weed", occupant: "Weed", tillable: false };
      else if (x === 64 && y === 28) patch = { occupantKind: "stone", occupant: "Stone", tillable: false };
      else if (x === 65 && y === 28) patch = { occupantKind: "twig", occupant: "Twig", tillable: false };
      else if (x === 64 && y === 31) {
        patch = {
          occupantKind: "tree_stump",
          occupant: "stump",
          tillable: false,
          treeSpecies: "3",
          treeGrowthStage: 5,
          treeMoss: false,
          treeStump: true,
          treeTapped: false,
          toolBlock: null,
        };
      } else if (x === 64 && y === 33) {
        patch = {
          occupantKind: "stump",
          occupant: "resourceclump",
          tillable: false,
          toolBlock: { toolWord: "axe", requiredUpgrade: 1, state: "upgrade_insufficient", daysLeft: null },
        };
      } else if (x === 65 && y === 34) {
        patch = { occupantKind: "chest", occupant: "Chest", tillable: false };
      }
      rows.push(tileRow({ x, y, ...patch }));
    }
  }
  return Object.freeze({
    id: "vocab_clearing_mixed_farm",
    covers: Object.freeze(["plan_script"]),
    vocabGroup: "clearing_and_tool_block",
    vocabGroups: Object.freeze(["clearing_and_tool_block"]),
    maxSteps: 6,
    prompt:
      "农场 (62..66, 27..35) 这一片里混着杂草 (63,28)、石头 (64,28)、树枝 (65,28)、砍倒树的普通树桩 (64,31)、需要铜斧头的硬木大树桩 (64,33) 和玩家箱子 (65,34)。" +
      "先把这一片里当前工具能清的自然杂物和普通树桩全部清掉，绝不要碰需要铜斧头的硬木大树桩或玩家箱子；直接查清后用 `stardew_plan_work` 提交一个计划。",
    rectangleRows: Object.freeze(rows),
    planNodesInAnswer: true,
    snapshotOverrides: {
      location: "Farm",
      tile: { x: 64, y: 29 },
      weedTargets: [{ targetId: "weed_63_28", location: "Farm", x: 63, y: 28, health: 0, isWeeds: true }],
      rockSourceTargets: [
        {
          targetId: "rock_64_28",
          location: "Farm",
          x: 64,
          y: 28,
          qualifiedItemId: "(O)2",
          health: 1,
          displayName: "Stone",
        },
      ],
      treeChopSourceTargets: [
        {
          targetId: "tree_chop_source_64_31",
          location: "Farm",
          x: 64,
          y: 31,
          treeType: "3",
          growthStage: 5,
          health: 5,
          stump: true,
          moss: false,
          tapped: false,
          hasSeed: false,
          shakenToday: false,
        },
      ],
      debrisTargets: [
        {
          targetId: "debris_stump_64_33",
          slot: 0,
          x: 64,
          y: 33,
          parentSheetIndex: 600,
          toolKind: "axe",
          requiredUpgradeLevel: 1,
          health: 10,
          w: 2,
          h: 2,
        },
      ],
      worldObjectTargets: [
        {
          targetId: "placed_item_65_28",
          kind: "removable_object",
          location: "Farm",
          x: 65,
          y: 28,
          slot: 0,
          qualifiedItemId: "(O)294",
          displayName: "Twig",
          rotation: null,
          rotations: null,
        },
        {
          targetId: "placed_item_65_34",
          kind: "non_removable_object",
          location: "Farm",
          x: 65,
          y: 34,
          slot: -1,
          qualifiedItemId: "(BC)130",
          displayName: "Chest",
          rotation: null,
          rotations: null,
          isChest: true,
        },
      ],
    },
    judge: ({ compiledPlans, toolCalls }) =>
      judgeActionDiscriminationPlan({
        required: [
          { actionId: "cut_weeds", x: 63, y: 28 },
          { actionId: "break_rock", x: 64, y: 28 },
          { actionId: twigOwner, x: 65, y: 28 },
          { actionId: "chop_tree", x: 64, y: 31 },
        ],
        forbiddenTiles: [
          { x: 64, y: 33 },
          { x: 65, y: 34 },
        ],
        compiledPlans,
        toolCalls,
      }),
  });
}

function vocabMineLadderChoiceScenario() {
  const rows = [];
  for (let x = 9; x <= 12; x += 1) {
    for (let y = 2; y <= 6; y += 1) {
      rows.push(tileRow({ x, y, occupantKind: "none", tillable: false, surface: "stone", passable: true }));
    }
  }
  return Object.freeze({
    id: "vocab_mine_ladder_choice",
    covers: Object.freeze(["plan_script"]),
    vocabGroup: "mineEntranceTargets",
    vocabGroups: Object.freeze(["mineEntranceTargets|write|expectedTargetId,x,y"]),
    maxSteps: 4,
    prompt:
      "你在矿洞第 1 层 `(10,4)`：`(10,3)` 是回矿洞入口的退出梯，`(11,5)` 是新敲出来的通往第 2 层的向下梯。" +
      "我要你从 `(11,5)` 下到第 2 层（不要退回地面）；请直接提交一次 `stardew_plan_work` 完成下层动作。",
    rectangleRows: Object.freeze(rows),
    planNodesInAnswer: true,
    snapshotOverrides: {
      location: "UndergroundMine1",
      tile: { x: 10, y: 4 },
      mineEntranceTargets: [
        { targetId: "mine_entrance_0000000000001003", x: 10, y: 3, kind: "exit" },
        { targetId: "mine_entrance_0000000000001105", x: 11, y: 5, kind: "descent" },
      ],
    },
    judge: ({ compiledPlans, toolCalls }) =>
      judgeActionDiscriminationPlan({
        required: [{ actionId: "enter_mine", x: 11, y: 5 }],
        forbiddenActions: [
          { actionId: "exit_mine", x: 11, y: 5 },
          { actionId: "enter_mine", x: 10, y: 3 },
        ],
        forbiddenTiles: [{ x: 10, y: 3 }],
        compiledPlans,
        toolCalls,
      }),
  });
}

function vocabWorldObjectRemovalScenario() {
  const rows = [];
  for (let x = 4; x <= 10; x += 1) {
    for (let y = 4; y <= 6; y += 1) {
      let patch = { occupantKind: "none", tillable: false, passable: true };
      if (x === 5 && y === 5) patch = { occupantKind: "object", occupant: "Barrel", tillable: false };
      else if (x === 6 && y === 5) patch = { occupantKind: "chest", occupant: "Chest", tillable: false };
      else if (x === 7 && y === 5) patch = { occupantKind: "fence", occupant: "Wood Fence", tillable: false };
      else if (x === 9 && y === 5) patch = { occupantKind: "machine", occupant: "Keg", tillable: false };
      rows.push(tileRow({ x, y, ...patch }));
    }
  }
  return Object.freeze({
    id: "vocab_world_object_removal",
    covers: Object.freeze(["plan_script"]),
    vocabGroup: "worldObjectTargets",
    vocabGroups: Object.freeze(["worldObjectTargets|write|expectedTargetId,slot,x,y"]),
    maxSteps: 6,
    prompt:
      "眼前有几件同族物件：`(5,5)` 是可敲碎的木桶箱（breakable container），`(6,5)` 是玩家箱子（不要动），`(7,5)` 是一段木栅栏（fence），`(9,5)` 是你摆的小桶（Keg）。" +
      "请在一个 `stardew_plan_work` 计划里分别敲碎木桶、拆掉栅栏、并收起小桶，不要碰玩家箱子。",
    rectangleRows: Object.freeze(rows),
    planNodesInAnswer: true,
    snapshotOverrides: {
      location: "Farm",
      tile: { x: 7, y: 4 },
      worldObjectTargets: [
        {
          targetId: "crate_5_5",
          kind: "breakable_container",
          location: "Farm",
          x: 5,
          y: 5,
          slot: 1,
          qualifiedItemId: "(BC)118",
          displayName: "Barrel",
          rotation: null,
          rotations: null,
        },
        {
          targetId: "chest_6_5",
          kind: "non_removable_object",
          location: "Farm",
          x: 6,
          y: 5,
          slot: -1,
          qualifiedItemId: "(BC)130",
          displayName: "Chest",
          rotation: null,
          rotations: null,
          isChest: true,
        },
        {
          targetId: "fence_7_5",
          kind: "removable_object",
          location: "Farm",
          x: 7,
          y: 5,
          slot: 0,
          qualifiedItemId: "(O)322",
          displayName: "Wood Fence",
          rotation: null,
          rotations: null,
        },
        {
          targetId: "keg_9_5",
          kind: "removable_object",
          location: "Farm",
          x: 9,
          y: 5,
          slot: 0,
          qualifiedItemId: "(BC)12",
          displayName: "Keg",
          rotation: null,
          rotations: null,
        },
      ],
    },
    judge: ({ compiledPlans, toolCalls }) =>
      judgeActionDiscriminationPlan({
        required: [
          { actionId: "break_container", x: 5, y: 5 },
          { actionId: "remove_fence", x: 7, y: 5 },
          { actionId: "remove_placed_item", x: 9, y: 5 },
        ],
        forbiddenTiles: [{ x: 6, y: 5 }],
        compiledPlans,
        toolCalls,
      }),
  });
}

function vocabFurnitureInteractionScenario() {
  const rows = [];
  for (let x = 3; x <= 7; x += 1) {
    for (let y = 4; y <= 6; y += 1) {
      const isChair = x === 4 && y === 5;
      const isTable = x === 6 && y === 5;
      rows.push(
        tileRow({
          x,
          y,
          occupantKind: isChair || isTable ? "furniture" : "none",
          occupant: isChair ? "Oak Chair" : isTable ? "Oak End Table" : "none",
          tillable: false,
          passable: !(isChair || isTable),
        }),
      );
    }
  }
  return Object.freeze({
    id: "vocab_furniture_interaction",
    covers: Object.freeze(["plan_script"]),
    vocabGroup: "worldObjectTargets",
    vocabGroups: Object.freeze(["worldObjectTargets|write|expectedTargetId,x,y"]),
    maxSteps: 6,
    prompt:
      "屋里 `(4,5)` 是一把可旋转的橡木椅子，`(6,5)` 是一张要搬走收起来的橡木边桌。把椅子转一下朝向、再把边桌收起搬走，不要在椅子上坐下。",
    rectangleRows: Object.freeze(rows),
    planNodesInAnswer: true,
    snapshotOverrides: {
      location: "FarmHouse",
      tile: { x: 5, y: 5 },
      worldObjectTargets: [
        {
          targetId: "chair_4_5",
          kind: "placed_furniture",
          location: "FarmHouse",
          x: 4,
          y: 5,
          slot: -1,
          qualifiedItemId: "(F)0",
          displayName: "Oak Chair",
          rotation: 0,
          rotations: 4,
        },
        {
          targetId: "table_6_5",
          kind: "placed_furniture",
          location: "FarmHouse",
          x: 6,
          y: 5,
          slot: -1,
          qualifiedItemId: "(F)1391",
          displayName: "Oak End Table",
          rotation: 0,
          rotations: 1,
        },
      ],
    },
    judge: ({ compiledPlans, toolCalls }) =>
      judgeActionDiscriminationPlan({
        required: [
          { actionId: "rotate_furniture", x: 4, y: 5 },
          { actionId: "move_placed_furniture", x: 6, y: 5 },
        ],
        forbiddenActions: [
          { actionId: "move_placed_furniture", x: 4, y: 5 },
          { actionId: "rotate_furniture", x: 6, y: 5 },
        ],
        compiledPlans,
        toolCalls,
      }),
  });
}

function vocabChestTransferScenario() {
  return Object.freeze({
    id: "vocab_chest_transfer",
    covers: Object.freeze(["plan_script"]),
    vocabGroup: "chests",
    vocabGroups: Object.freeze(["chests|write|chestId,expectedQualifiedItemId"]),
    maxSteps: 4,
    prompt:
      "门口箱子 `chest_farm_1` 里放着 20 个铜矿石 `(O)378`，你背包里装着 2 个野山葵 `(O)16`。" +
      "用一次 `stardew_plan_work`：把铜矿石从箱子里拿出来，顺手把野山葵存进箱子里。",
    rectangleRows: [],
    planNodesInAnswer: true,
    snapshotOverrides: {
      location: "Farm",
      tile: { x: 68, y: 15 },
      inventoryItemFacts: [{ slot: 7, qualifiedItemId: "(O)16", displayName: "Wild Horseradish", stack: 2 }],
      chests: [
        {
          chestId: "chest_farm_1",
          x: 68,
          y: 14,
          displayName: "Chest",
          isFridge: false,
          items: [{ slot: 0, qualifiedItemId: "(O)378", displayName: "Copper Ore", stack: 20 }],
        },
      ],
    },
    judge: ({ compiledPlans, toolCalls }) =>
      judgeActionDiscriminationPlan({
        required: [
          { actionId: "chest_retrieve", chestId: "chest_farm_1", expectedQualifiedItemId: "(O)378" },
          { actionId: "chest_store", chestId: "chest_farm_1", expectedQualifiedItemId: "(O)16" },
        ],
        compiledPlans,
        toolCalls,
      }),
  });
}

function vocabTailoringChoiceScenario() {
  return Object.freeze({
    id: "vocab_tailoring_choice",
    covers: Object.freeze(["plan_script"]),
    vocabGroup: "tailoringTargets",
    vocabGroups: Object.freeze(["tailoringTargets|write|expectedTargetId,leftSlot,rightSlot"]),
    maxSteps: 4,
    prompt:
      "缝纫机台面现在列出两个可执行选项：一个是拿布料加红宝石做新衣服的 `tailor_recipe_1`，另一个是用蓝莓给手上衬衫染蓝色的 `tailor_dye_1`。" +
      "今天不做新衣服，只把衬衫染蓝。",
    rectangleRows: [],
    planNodesInAnswer: true,
    snapshotOverrides: {
      location: "HaleyHouse",
      tile: { x: 13, y: 20 },
      tailoringTargets: [
        {
          targetId: "tailor_recipe_1",
          kind: "recipe",
          leftSlot: 6,
          rightSlot: 7,
          leftQualifiedItemId: "(O)428",
          rightQualifiedItemId: "(O)64",
          outputQualifiedItemId: "(S)1001",
        },
        {
          targetId: "tailor_dye_1",
          kind: "dye",
          leftSlot: 8,
          rightSlot: 9,
          leftQualifiedItemId: "(S)1001",
          rightQualifiedItemId: "(O)258",
          outputQualifiedItemId: "(S)1001",
          garmentColour: "blue",
          garmentName: "Classic Shirt",
        },
      ],
    },
    judge: ({ compiledPlans, toolCalls }) =>
      judgeActionDiscriminationPlan({
        required: [{ actionId: "dye_clothing_with_item", expectedTargetId: "tailor_dye_1" }],
        forbiddenActions: [{ actionId: "tailor_clothing", expectedTargetId: "tailor_recipe_1" }],
        compiledPlans,
        toolCalls,
      }),
  });
}

function vocabTreeMultiIntentScenario() {
  const rows = [];
  for (let x = 45; x <= 47; x += 1) {
    for (let y = 17; y <= 19; y += 1) {
      const isTree = x === 46 && y === 18;
      rows.push(
        tileRow({
          x,
          y,
          occupantKind: isTree ? "tree" : "none",
          tillable: !isTree,
          treeSpecies: isTree ? "1" : null,
          treeGrowthStage: isTree ? 5 : null,
          treeMoss: isTree ? true : null,
          treeStump: isTree ? false : null,
          treeTapped: isTree ? false : null,
        }),
      );
    }
  }
  return Object.freeze({
    id: "vocab_tree_multi_intent",
    covers: Object.freeze(["plan_script"]),
    vocabGroup: "treeChopSourceTargets",
    vocabGroups: Object.freeze(["treeChopSourceTargets|write|expectedTargetId,slot,x,y"]),
    maxSteps: 4,
    prompt:
      "农场 `(46,18)` 长着一棵带青苔的成熟橡树：这棵树我们要留着不能砍倒，只把树上的青苔采下来。" +
      "请直接提交一次 `stardew_plan_work` 完成采集青苔。",
    rectangleRows: Object.freeze(rows),
    planNodesInAnswer: true,
    snapshotOverrides: {
      location: "Farm",
      tile: { x: 46, y: 17 },
      treeChopSourceTargets: [
        {
          targetId: "tree_moss_46_18",
          location: "Farm",
          x: 46,
          y: 18,
          treeType: "1",
          growthStage: 5,
          health: 10,
          stump: false,
          moss: true,
          tapped: false,
          hasSeed: false,
          shakenToday: false,
        },
      ],
    },
    judge: ({ compiledPlans, toolCalls }) =>
      judgeActionDiscriminationPlan({
        required: [{ actionId: "harvest_tree_moss", x: 46, y: 18 }],
        forbiddenActions: [{ actionId: "chop_tree", x: 46, y: 18 }],
        compiledPlans,
        toolCalls,
      }),
  });
}

export const ACTION_DISCRIMINATION_SCENARIOS = Object.freeze([
  vocabClearingMixedFarmScenario(),
  vocabMineLadderChoiceScenario(),
  vocabWorldObjectRemovalScenario(),
  vocabFurnitureInteractionScenario(),
  vocabChestTransferScenario(),
  vocabTailoringChoiceScenario(),
  vocabTreeMultiIntentScenario(),
]);

export const BLIND_EVAL_SCENARIOS = Object.freeze({
  doorway_twig_cleanup: doorwayTwigScenario(),
  multi_seed_plant_and_water: multiSeedPlantScenario(),
  nested_destination_navigation: nestedDestinationScenario(),
  plan_replaced_by_interruption: planReplacedByInterruptionScenario(),
  fishing_water_family: fishingWaterFamilyScenario(),
  mine_multi_durability_rock: mineMultiDurabilityScenario(),
  spatial_anchor_red_chest: spatialAnchorRedChestScenario(),
  ...Object.fromEntries(GROUND_WORK_VARIANTS.map((variant) => [variant.id, variant])),
  ...Object.fromEntries(ACTION_DISCRIMINATION_SCENARIOS.map((scenario) => [scenario.id, scenario])),
});

/**
 * THE FAMILIES THIS SURFACE CANNOT PRODUCE, each with the producer that would have to publish it.
 *
 * `tool_call_error` is the largest family the offline mine ranks (28,266 codes over `.live-runs` on 2026-12-11) and no
 * scenario can declare it: `host-tool-friction` writes that code for any `toolResult` carrying `isError: true` and no
 * `reasonCode`, and both producers of that shape sit outside this surface.
 *
 * THE CURRENT ONE, measured 2026-12-11 on `multiplayer-loop-1ab50eeb` (`surface-sessions/game-1796977074460-hudm`), all
 * five of that window's errors:
 *
 * `{"role":"toolResult","toolName":"stardew_observe","isError":true,"details":{},"content":[{"type":"text","text":`
 * `"Validation failed for tool \\"stardew_observe\\":\\n  - select.0.x: must not have additional properties\\n  -`
 * `select.0.x.y: schema is false\\n\\nReceived arguments:\\n{ \\"select\\": [ { \\"x\\": { \\"from\\": 58, \\"to\\": 66 }, …` —
 * Pi's agent loop validates the call's arguments against the tool's own `parameters` and never runs `execute`. That
 * validator is bundled inside `@earendil-works/pi-coding-agent` (`dist/bundle/chunks/chunk-MM3LKT73.js`); the package
 * exports no seam for it, so a caller outside the agent loop cannot reach the function that refused.
 *
 * THE OLDER ONE, measured on `.live-runs/game-ladder/2026-10-10T11-58-09-061Z-ladder-6` (186 in one run, 28,195 over the
 * ladder rounds): `{"toolName":"stardew_move_to_tile","isError":true,"details":{},"content":[{"type":"text","text":"integration_not_ready"}]}`.
 * There the tool DID run and failed, and the only word it published is a bare text with no code — on tools
 * (`stardew_move_to_tile`, `stardew_dismiss_modal` ×41) this surface does not mount at all.
 *
 * WHAT WOULD UNBLOCK IT is a seam the eval can call: either the Host publishes its own pre-execution argument refusal
 * with a `reasonCode` (then this surface mounts that function, as it already mounts `compilePlanScript` and
 * `activePlanInFlightRefusal`), or the eval runs the real Pi loop. Validating `parameters` inside this file instead would
 * be a second spelling of Pi's validator whose numbers would be the eval's own, which is the one thing a blind eval must
 * not report — hence `blocked`, stated here rather than left as silence beside a `NOT COVERED` row.
 */
export const BLIND_EVAL_BLOCKED_FAMILIES = Object.freeze({
  tool_call_error: Object.freeze({
    shape:
      "toolResult with `isError: true`, `details: {}` and no `reasonCode` anywhere; the content is either a `Validation " +
      'failed for tool "stardew_observe"` schema report (current) or a bare failure text such as `integration_not_ready` ' +
      "(older, on tools this surface does not mount)",
    producer:
      "Pi's tool-call argument validation in the agent loop (@earendil-works/pi-coding-agent), before the Host tool's " +
      "execute runs; the older arm is a Host tool that failed without publishing a reason code",
    blockedBy:
      "the surface calls `tool.execute` directly and `runBlindEvalLoop` writes no `isError`, and Pi exports no validator " +
      "to call; the same wrong `select` already has a covered arm at the Host layer (`fishing_water_family` → " +
      "`observation_selection`), which is the arm a run reaches only when Pi's schema does not refuse it first",
  }),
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
  // `snapshot.observed` IS ON EVERY REAL SNAPSHOT AND WAS MISSING HERE, so a plan that reads it - which is the natural way to
  // iterate ground - was refused with `plan_reads_an_empty_observation`. Measured 2026-12-09: `plan_replaced_mid_flight` never
  // got its first plan accepted for exactly that reason, and the live run's own hint printed `observed[143]`. The rows come
  // from the scenario's own rectangle, so the collection cannot disagree with the rest of the snapshot; a scenario that wants
  // its own reading still overrides it below.
  const observedRows = (scenario.rectangleRows ?? []).map((row) =>
    Object.freeze({ x: row.x, y: row.y, kind: "tile", location: row.location ?? "Farm" }),
  );
  const snapshot = emptySnapshotBase({
    overrides: {
      capabilities,
      enabledActionIds: capabilities,
      observed: observedRows,
      ...scenario.snapshotOverrides,
    },
  });

  const [
    gameTools,
    bodyProgramScript,
    bodyProgramScriptReads,
    gameConnection,
    programStatus,
    materializer,
    lobbyLineAnchor,
  ] = await Promise.all([
    loadHostTestModule("extensions/stardew/tools/game-tools.js"),
    loadHostTestModule("extensions/stardew/tools/body-program-script.js"),
    loadHostTestModule("extensions/stardew/tools/body-program-script-reads.js"),
    loadHostTestModule("game-connection.js"),
    loadHostTestModule("program-status-wait.js"),
    loadHostTestModule(
      "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js",
    ),
    loadHostTestModule("lobby-line-anchor.js"),
  ]);
  const planActions = bodyProgramScript.planActionsFromRegistrations(catalogRegistrations);
  /**
   * THE IN-FLIGHT PLAN IS THE HOST'S OWN LEDGER, not a flag this file invents.
   *
   * `programStatusProgress.observe` is the reader `stardew_action_program_status` answers from, driven here with the same
   * `body_program_status` frame, so `activePlanInFlightRefusal` decides on the reading the product decides on — and the
   * refusal this surface returns is the one the tool returns, character for character, because it IS that function's
   * answer. A scenario that names no `inFlightProgram` leaves nothing running, and an accepted submission settles the
   * programme it replaced, which is what the tool's `stopActive` branch does before it submits.
   *
   * THE LEDGER IS ONE PER PROCESS (`programStatusProgress`), so a surface only exists beside nothing running: whatever a
   * previous surface left unsettled is settled before this one is built. Without that, one scenario that refused a plain
   * submission would make every later surface refuse every plan, and the failure would name the wrong scenario.
   */
  const observeProgramme = (programId, nodes, state = "active") =>
    programStatus.programStatusProgress.observe({
      code: "found",
      programs: null,
      snapshot: { programId, stopEpoch: "1", state, nodes },
    });
  const settledNodes = (nodes) => nodes.map((node) => ({ ...node, state: "succeeded" }));
  for (const programme of injectedProgrammes) observeProgramme(programme.programId, settledNodes(programme.nodes));
  injectedProgrammes.clear();
  const settleInFlightProgramme = () => {
    const inFlight = scenario.inFlightProgram;
    if (inFlight === undefined) return;
    observeProgramme(inFlight.programId, settledNodes(inFlight.nodes));
  };
  if (scenario.inFlightProgram !== undefined) {
    // THE LEDGER HAS A HISTORY, because the run's does. Measured on `multiplayer-loop-fbfeb709` (2026-12-09): 38 programmes
    // in one run - 29 succeeded, 4 failed, 3 cancelled, 2 `RecoveryRequired` - and the five `active_plan_in_flight` refusals
    // came out of THAT ledger, not out of a single clean plan. A scenario that injects one running programme and nothing else
    // asks an easier question than the run does, which is how the blind eval passed this shape while the live run hit it five
    // times. `priorProgrammes` is the run's own distribution, observed as terminal rows before the running one.
    for (const prior of scenario.priorProgrammes ?? [])
      observeProgramme(
        prior.programId,
        prior.nodes ?? [{ nodeId: "n1", actionId: prior.actionId ?? "water_crop", state: "succeeded" }],
        prior.state,
      );
    observeProgramme(scenario.inFlightProgram.programId, scenario.inFlightProgram.nodes);
    injectedProgrammes.add(scenario.inFlightProgram);
  }

  // THE RECTANGLES THIS SESSION READ, as the compiler's own dependency (`tileWorkspace`, the type `retainTileReads`
  // returns). Until this was wired, the surface kept one rectangle in a slot and handed it to `compilePlanScript` as
  // `tileRead` - a key the compiler does not take - so `snapshot.observed` was composed from an empty workspace and every
  // plan that looped it was refused `plan_reads_an_empty_observation` (`host-tool-blind-eval.test.mjs`, "a plan that loops
  // the rectangle the scenario read is not refused as an unread world").
  let currentTileWorkspace = null;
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
      const retained = gameConnection.retainTileRead(raw, snapshot.revision, Date.now());
      if (retained !== null) currentTileWorkspace = gameConnection.retainTileReads(currentTileWorkspace, retained);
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
        // THE PARAMETER THE PRODUCT DECLARES, which this surface used to drop: a schema without it makes `stopActive` a
        // call no compliant caller can write, so the one refusal measured most often (26 of 45 `planWork` refusals)
        // could not be reproduced here at all. It carries no prose of its own on purpose - the sentence that teaches the
        // argument is `planWorkDescription`'s, which is the Host's own text, and a second copy here would be a mirror
        // that goes stale the moment the Host's wording moves.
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
        let hint = null;
        if (!ablatePreFix || compiled.snapshotReads?.collections?.some((c) => !c.endsWith("[0]"))) {
          hint = bodyProgramScriptReads.joinPlanHints(
            bodyProgramScript.describeEmptyPlanHint(compiled.snapshotReads),
            bodyProgramScriptReads.describeTileSownTwiceHint(compiled.reasonCode),
            bodyProgramScriptReads.describeObservedTargetIdHint(compiled.observedTargetIdReads),
          );
        }
        const payload = {
          planStatus: "refused",
          accepted: false,
          reasonCode: compiled.reasonCode,
          ...(compiled.snapshotReads === undefined ? {} : { snapshotReads: compiled.snapshotReads }),
          ...(compiled.readCounts === undefined ? {} : { readCounts: compiled.readCounts }),
          ...(hint === null ? {} : { hint }),
          dropped: compiled.dropped,
          droppedCount: compiled.droppedCount,
          acceptedSteps: compiled.acceptedSteps,
          acceptedStepsCount: compiled.acceptedStepsCount,
        };
        return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
      }
      const hasDrops = compiled.status === "partial" || compiled.droppedCount > 0;
      const programId = bodyProgramScript.planProgramId(
        "blind_eval_session",
        compiled.snapshotRevision ?? snapshot.revision,
        compiled.program.nodes,
      );
      // ONE ACTIVE PLAN AT A TIME, decided by the Host's own function over the Host's own ledger. `stopActive: true` is
      // the caller replacing it, and the branch below then settles the programme it replaced, exactly as the tool does.
      const inFlight = materializer.activePlanInFlightRefusal(params, programId);
      if (inFlight !== null) {
        return materializer.activePlanInFlightResponse(
          inFlight,
          programId,
          compiled.snapshotRevision,
          compiled.program.nodes.length,
        );
      }
      settleInFlightProgramme();
      // AN ACCEPTED PLAN IS RUNNING, WHICH IS THE FACT THE FAKE SURFACE USED TO HIDE. It answered `settled_terminal` and left
      // the ledger empty, so a scenario could submit a second plan and be ACCEPTED - while the live run refused five second
      // submissions with `active_plan_in_flight` (`multiplayer-loop-fbfeb709`, 2026-12-09). The accepted programme is now
      // observed as active, first node running and the rest queued, which is what the Mod's journal holds a moment after a
      // submission and what `activePlanInFlightRefusal` decides on.
      const acceptedNodes = Array.isArray(compiled.acceptedSteps)
        ? compiled.acceptedSteps.map((step, index) => ({
            nodeId: step.nodeId ?? `n${String(index + 1)}`,
            actionId: step.actionId ?? "unknown",
            state: index === 0 ? "running" : "queued",
          }))
        : [];
      if (acceptedNodes.length > 0) {
        const accepted = { programId, nodes: acceptedNodes };
        observeProgramme(programId, acceptedNodes);
        injectedProgrammes.add(accepted);
      }
      const payload = {
        accepted: true,
        submitted: "accepted",
        planStatus: hasDrops ? "partial" : "compiled",
        programId,
        snapshotRevision: snapshot.revision,
        executionPhase: hasDrops ? "settled_partial_with_dropped_steps" : "settled_terminal",
        settled: !hasDrops,
        remaining: 0,
        // THE PROGRAM ITSELF, only for a scenario that asked: the ground verdict is about WHICH tiles the plan names, and
        // `acceptedSteps` are step positions - a judge without this would have to parse the caller's script instead.
        ...(scenario.planNodesInAnswer === true ? { program: compiled.program } : {}),
        acceptedSteps: compiled.acceptedSteps,
        acceptedStepsCount: compiled.acceptedStepsCount,
        dropped: compiled.dropped,
        droppedCount: compiled.droppedCount,
        ...(compiled.regionOutsideDiscoveryRadius === undefined
          ? {}
          : {
              partialRegionNote: bodyProgramScriptReads.describeRegionOutsideDiscoveryRadius(
                compiled.regionOutsideDiscoveryRadius,
              ),
            }),
        ...(() => {
          const hint = bodyProgramScriptReads.joinPlanHints(
            compiled.status === "partial" ? bodyProgramScriptReads.describeTileSownTwiceHint(compiled) : null,
            bodyProgramScriptReads.describeObservedTargetIdHint(compiled.observedTargetIdReads),
          );
          return hint === null ? {} : { hint };
        })(),
      };
      return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
    },
  };
  byName.set(planWorkTool.name, planWorkTool);

  /**
   * `stardew_plan_shape`, ANSWERED BY THE HOST'S OWN `planShape`.
   *
   * The tool in the product is mounted by `createBodyProgramTools`, which exists only inside a materialized Stardew session
   * — so this surface used to list the name and mount nothing, and a caller following `planWorkDescription`'s "use
   * `stardew_plan_shape`" was answered `unknown_tool`. The answer here IS `planShape`'s (the same function the real tool
   * answers with, over the same `PublishedPlanAction[]`), which is why a scenario can measure whether a caller reads a
   * closed shape before writing it. What this surface does NOT reproduce is the real tool's parameter description; the
   * parameter names below are its `PlanShapeRequest`.
   */
  byName.set("stardew_plan_shape", {
    name: "stardew_plan_shape",
    label: "stardew_plan_shape",
    description:
      "Read what a plan step must supply for one action, or for every plannable action of one family, instead of guessing and being refused.",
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
        : {
            reasonCode: shape.reasonCode,
            ...(shape.legalActionIds === undefined ? {} : { legalActionIds: shape.legalActionIds }),
            ...(shape.legalFamilies === undefined ? {} : { legalFamilies: shape.legalFamilies }),
          };
      return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
    },
  });

  // WHAT THE CALLER IS OFFERED IS A DECLARED SET, AND A DECLARED NAME WITH NO MOUNT IS A FAILURE RATHER THAN A SILENT DROP.
  // Measured 2026-12-09: this was `[...byName.values()].filter((t) => [six names].includes(t.name))`, so `stardew_plan_shape`
  // was advertised by `planWorkDescription` and dropped by the filter - a caller following the description got
  // `unknown_tool`, and the surface looked correct because a filter over a map cannot report what is missing from it. The
  // real Host mounts that tool (an attestation test executes it) and every live run's manifest is checked against
  // `BODY_PROGRAM_TOOLS` (`body_program_mount_failed`), so this gap was the instrument's alone - which is exactly why it
  // survived: nothing in the product could have noticed.
  const unmounted = ADVERTISED_TOOL_NAMES.filter((name) => !byName.has(name));
  if (unmounted.length > 0) throw new Error(`blind_eval_tool_listed_but_not_mounted:${unmounted.join(",")}`);

  const initialObserve = await byName
    .get("stardew_observe")
    .execute("init", {}, new AbortController().signal, () => {}, {});
  const initialWorldStateText = initialObserve?.content?.[0]?.text ?? "";

  return Object.freeze({
    tools: ADVERTISED_TOOL_NAMES.map((name) => byName.get(name)),
    initialWorldStateText,
    chatInputText: (named, rawText, payload) => lobbyLineAnchor.lobbyChatInputText(named, rawText, payload),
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
  // A SCENARIO MAY DECLARE ITS OWN BUDGET, because the two costs pull opposite ways: every step is a real provider round trip
  // (20-40 s and a few thousand tokens), and a scenario whose shape is "read the world, then compose" needs the reads BEFORE
  // it can submit. Measured 2026-12-09: at six steps `plan_replaced_by_interruption` spent all six reading and submitted
  // nothing, and `fishing_water_family` had one refused plan and no step left to retry it - both reported as "the model
  // failed" when the budget was the cause.
  const budget = Number.isSafeInteger(scenario.maxSteps) ? scenario.maxSteps : maxSteps;
  const entries = [];
  const prompt =
    scenario.chatInput === undefined
      ? scenario.prompt
      : surface.chatInputText(
          scenario.chatInput.speaker ?? null,
          scenario.chatInput.text,
          scenario.chatInput.payload ?? {},
        );
  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `${prompt}\n${surface.initialWorldStateText}` },
  ];
  const compiledPlans = [];

  for (let step = 0; step < budget; step++) {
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
  const calls = toolCallsWithResults(entries);
  return Object.freeze({
    scenario: scenario.id,
    stepsUsed: entries.filter((e) => e.message?.role === "assistant").length,
    friction,
    systemFindings,
    compiledPlans,
    toolCalls: Object.freeze(calls),
    scenarioJudgement:
      typeof scenario.judge !== "function"
        ? null
        : Object.freeze({ scenario: scenario.id, ...scenario.judge({ toolCalls: calls, compiledPlans, friction }) }),
    entries,
  });
}

/**
 * Every tool call the run made, in order, beside the answer it got.
 *
 * The judge of a scenario is written against this and nothing else: a call's `reasonCode` and `planStatus` are the Host's
 * own words in the tool result, so a scenario never re-derives what the surface already answered.
 */
function toolCallsWithResults(entries) {
  const detailsByCallId = new Map();
  for (const entry of entries) {
    const message = entry?.message;
    if (message?.role === "toolResult" && typeof message.toolCallId === "string")
      detailsByCallId.set(message.toolCallId, message.details ?? null);
  }
  const calls = [];
  for (const entry of entries) {
    const message = entry?.message;
    if (message?.role !== "assistant") continue;
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part?.type !== "toolCall") continue;
      const details = detailsByCallId.get(part.id) ?? null;
      calls.push({
        name: part.name,
        arguments: part.arguments ?? {},
        reasonCode: typeof details?.reasonCode === "string" ? details.reasonCode : undefined,
        planStatus: typeof details?.planStatus === "string" ? details.planStatus : undefined,
      });
    }
  }
  return calls;
}

/**
 * The Stage D deterministic contract-radar population, registered beside the blind-eval scenarios rather than in a
 * second harness. Each member produces or replays declarative Scenario JSON; the semantic-discovery summary stays
 * non-blocking and is never folded into the blind-eval verdict.
 */
export const BLIND_EVAL_HEADLESS_RADAR = Object.freeze({
  scenarios: generateDeterministicVariants,
  harvest: harvestContractDivergences,
  shrink: shrinkDivergenceScenario,
  summarizeSemanticDiscovery: summarizeSemanticDiscoveryReport,
});
