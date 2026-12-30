import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  type ActionRegistration,
  type Snapshot,
  type TileAreaResult,
  type TileAreaRow,
  validateBodyProgramCandidateRequest,
} from "./extensions/stardew/bridge/protocol.js";
import { isFixedInteractionPointFact } from "./extensions/stardew/bridge/protocol-target-facts.js";
import { SLEEP_DAY_END_TEXT } from "./extensions/stardew/bridge/snapshot-projection.js";
import { EXPRESSION_ONLY_ACTION_IDS } from "./extensions/stardew/tools/action-registry.js";
import {
  BODY_YIELDING_PLAN_ACTION_IDS,
  type CompiledPlan,
  compilePlanScript,
  describeEmptyPlanHint,
  FIXED_INTERACTION_POINT_ACTION_IDS,
  GAME_PROSE_PAIR_BUDGET_CHARS,
  MAX_PLAN_NODES,
  MAX_REPORTED_PLAN_READINGS,
  MODAL_CLEARING_PLAN_ACTION_IDS,
  PLAN_FORM_ACTION_IDS,
  PLAN_ITERATION_CONDITIONS,
  PLAN_MATH,
  PLAN_PLACE_READINGS,
  PLAN_SCRIPT_BUDGET_MS,
  PLAN_SELF_WAIT_HOLD_MS,
  PLAN_SNAPSHOT_DISCOVERY_RADIUS,
  PLAN_SNAPSHOT_READINGS,
  type PlanIterationCondition,
  type PublishedPlanAction,
  planActionsFromRegistrations,
  planProgramId,
  planResourceConflictCodes,
  planSettlementNote,
  planShape,
  planWorkDescription,
  TRANSITION_SOURCE_PLAN_ACTION_IDS,
} from "./extensions/stardew/tools/body-program-script.js";
import { retainTileRead, retainTileReads, type StardewTileRead, type StardewTileWorkspace } from "./game-connection.js";
import { GAME_SURFACE_INPUT_HEADER } from "./game-surface-prompt-floor.js";
import { GAME_SURFACE_PROMPT_FLOOR as READING } from "./game-surface-prompt-floor.test-support.js";
import { nearbyTargetFamilies } from "./game-world-vocabulary.js";

/**
 * The published surface is the authority for the builder's vocabulary, so this suite feeds the generator from
 * the Mod-owned artifact instead of hand-writing the actions it expects.
 */
const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const readHostSource = (relPath: string): string => readFileSync(resolve(hostRoot, relPath), "utf8");
const SURFACE_PATH = resolve(
  hostRoot,
  "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);

type SurfaceAction = Readonly<{
  actionId: string;
  lifecycle: string;
  kind: string;
  argumentSchema?: Readonly<
    Record<string, { type: string; enum?: readonly string[]; description?: string; resolvedAtExecution?: boolean }>
  >;
  outputFacts?: Readonly<Record<string, string>>;
  resourceTemplate?: Readonly<{ claims: readonly Readonly<{ key: string; value: string }>[] }>;
  /** The snapshot family the action's targets come from, or the surface's silence - the plan compiler reads it too. */
  targetFamily?: string;
  postcondition?: Readonly<{ name?: string }>;
  /**
   * Where the actor must stand before this action can happen, as the surface declares it.
   *
   * Carried because the compiler reads it: how close the previous step already is to a transition's source decides
   * whether a walk is needed at all (`enter_exit` declares `adjacent` one tile; `travel` declares nothing, so it walks
   * itself). A fixture that drops it would publish `approach_requirement_undeclared` for an action the Mod declares.
   */
  approach?: Readonly<{ relation: string; withinTiles?: number }>;
  /**
   * What the action requires of the world and what it changes, as the surface declares it.
   *
   * Carried because the compiler reads it: `requires_place` is what a step written after a move is waiting for, and
   * `moves_actor` is the step it waits on. A fixture that dropped it would make the whole rule below unreachable.
   */
  effects?: Readonly<{
    declared: readonly Readonly<{
      class: "moves_actor" | "requires_place" | "produces" | "consumes";
      subject: string;
      observedBy: string;
    }>[];
    none?: string;
  }>;
}>;

const SURFACE = (
  JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as { schema: unknown; actions: readonly SurfaceAction[] }
).actions;

/** The same registrations the Mod publishes on hello_ack, rebuilt from the surface artifact. */
const REGISTRATIONS: readonly ActionRegistration[] = SURFACE.map((action) =>
  Object.freeze({
    actionId: action.actionId,
    familyId: "fixture_family",
    identityVersion: 1,
    lifecycle: action.lifecycle as ActionRegistration["lifecycle"],
    kind: action.kind as ActionRegistration["kind"],
    ...(action.argumentSchema === undefined
      ? {}
      : {
          descriptor: {
            argumentSchema: action.argumentSchema,
            outputFacts: action.outputFacts ?? {},
            ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
            // Carried because it is a declaration the compiler reads, not project decoration: which family a step's
            // targets come from is what tells a piece of world (`soilTiles`, `machineTargets`) from a place to stand
            // (`move_to_tile` declares none), and the consumer rule in `body-program-script.ts` is built on it.
            ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
            ...(action.approach === undefined ? {} : { approach: action.approach }),
            ...(action.effects === undefined ? {} : { effects: action.effects }),
          },
        }),
  }),
);

/**
 * The surface's own declaration of one action's arguments, in the order the artifact lists them.
 *
 * `required` is the MOD's declaration, published as `resolvedAtExecution`: an argument the body answers for at execution
 * is not the caller's to supply, and every other argument must be present or the call is refused. That is the compiler's
 * rule, and the gate at "every declared argument, omitted, is refused" is what keeps these lines honest: it compiles an
 * omission of every argument of every action.
 */
function surfaceArguments(actionId: string): readonly Readonly<{
  name: string;
  type: string;
  required: boolean;
  enum?: readonly string[];
  description?: string;
}>[] {
  const action = SURFACE.find((candidate) => candidate.actionId === actionId);
  assert.ok(action, `${actionId} is on the published surface`);
  return Object.entries(action.argumentSchema ?? {}).map(([name, declared]) => ({
    name,
    type: declared.type,
    required: declared.resolvedAtExecution !== true,
    ...(declared.enum === undefined ? {} : { enum: declared.enum }),
    ...(declared.description === undefined ? {} : { description: declared.description }),
  }));
}

const ACTIONS = planActionsFromRegistrations(REGISTRATIONS);

const BASE_SNAPSHOT: Snapshot = {
  revision: 11,
  location: "Farm",
  tile: { x: 10, y: 10 },
  discoveryRadius: 6,
  stamina: 100,
  health: 100,
  actionable: true,
  exhausted: false,
  capabilities: [],
  catalogRevision: 1,
  enabledActionIds: [],
  presentationLocale: "en-US",
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
};

function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return { ...BASE_SNAPSHOT, ...overrides } as Snapshot;
}

/**
 * One `cropTargets` row: the fields the wire publishes for it, including the tile's own water state.
 *
 * `watered` IS NOT DECORATION. `DiscoverCropTargets` publishes every crop tile in its window and carries
 * `HoeDirt.isWatered()` as `watered`, so a fixture without the flag is a row the product no longer keeps - and it is the
 * field the recipe's own crop loop guards on, which is why the default here is the dry tile a watering batch is for.
 */
const crop = (targetId: string, x: number, y: number, watered = false) => ({
  targetId,
  x,
  y,
  cropId: "spring_onion",
  displayName: "Parsnip",
  watered,
});

/**
 * One row of an EXIT table - `warps` or `doorTargets` - as the Mod publishes it: the SOURCE tile on the map the actor
 * stands on, and where the transition leads. Both families accept this shape (`isWarp` in `protocol.ts`).
 */
const exitRow = (sourceX: number, sourceY: number, targetLocation: string) => ({
  sourceX,
  sourceY,
  targetLocation,
  targetX: 40,
  targetY: 12,
});

function compile(
  script: string,
  overrides: Partial<Snapshot> = {},
  tileWorkspace?: StardewTileWorkspace | null,
): CompiledPlan {
  return compilePlanScript(
    { script },
    {
      snapshot: snapshot(overrides),
      actions: ACTIONS,
      ...(tileWorkspace === undefined ? {} : { tileWorkspace }),
    },
  );
}

/**
 * The compile windows the compiler declares, read from it rather than restated, and the code that names them.
 *
 * A refusal that outlives a window has to say WHICH measurement it is: the total wall clock it spent and how many
 * windows made it up. Both halves are derived from `PLAN_SCRIPT_BUDGET_MS`, so a change there cannot leave this suite
 * asserting yesterday's arithmetic.
 */
const BUDGET_TOTAL_MS = PLAN_SCRIPT_BUDGET_MS.reduce((total, windowMs) => total + windowMs, 0);
const TIMEOUT_CODE = `plan_script_timeout:${BUDGET_TOTAL_MS}ms:attempts=${PLAN_SCRIPT_BUDGET_MS.length}`;

function refusalOf(result: CompiledPlan): string {
  if (result.status !== "refused") assert.fail(`expected a refusal, received ${result.status}`);
  return result.reasonCode;
}

/**
 * The compiler's own code for the FIRST refused call, in the two states that can carry one.
 *
 * A plan whose every call was refused is `refused` and a plan with some refused is `partial`; both state the same code at
 * the same position, and what differs between them is whether anything RUNS - which is `status`, not the code. So a test
 * about the REFUSAL reads it here, and a test about whether the plan ran reads `status`. Asking `refusalOf` for a plan
 * with one bad call and five good ones would demand the whole-batch void this contract no longer has.
 */
function firstRefusalOf(result: CompiledPlan): string {
  if (result.status === "compiled") assert.fail("expected a refused call, received a plan that compiled every call");
  return result.reasonCode;
}

/**
 * The calls a compile refused, read from the answer that carries them. A plan with ANY refused call is `partial` or
 * `refused` - never `compiled` - so there is nothing to read from a `compiled` answer.
 */
function rejectionsOf(result: CompiledPlan): readonly Readonly<{
  call: number;
  actionId: string | null;
  reasonCode: string;
  missingArguments?: readonly string[];
  tile?: string;
}>[] {
  if (result.status === "compiled")
    assert.fail("expected refused calls: a plan that compiled every call has no refusals to read");
  return result.rejected;
}

/**
 * What became of every call the script wrote, on either answer. The three lists partition her calls, so their counts sum
 * to the calls the script made - the invariant `gates/product/check-plan-legal-fixpoint.mjs` asserts over the published
 * vocabulary, and the reason an `ok` answer can no longer hide a step that was thrown away.
 */
function accountOf(result: CompiledPlan) {
  return {
    acceptedSteps: result.acceptedSteps,
    noStepNeeded: result.noStepNeeded,
    dropped: result.dropped,
  };
}

/** The action shape a refused builder call answered with, read from the result the materializer publishes. */
function requirementOf(result: CompiledPlan) {
  if (result.status === "compiled") assert.fail("expected refused calls, received a plan that compiled every call");
  return result.requirement;
}

/** The resource claims the surface publishes for one action: the other half of a refusal's teaching payload. */
function surfaceClaims(actionId: string): readonly Readonly<{ key: string; value: string }>[] {
  const action = SURFACE.find((candidate) => candidate.actionId === actionId);
  assert.ok(action, `${actionId} is on the published surface`);
  return (action.resourceTemplate?.claims ?? []).map((claim) => ({ key: claim.key, value: claim.value }));
}

type PlanNode = Extract<CompiledPlan, { status: "compiled" }>["program"]["nodes"][number];

/** The program a plan that RUNS carries. `refused` is the one state with nothing to run, so it is the one state this
 *  helper fails on - a `partial` answer has a real program and a real program id. */
function programOf(result: CompiledPlan) {
  if (result.status === "refused") assert.fail(`expected a plan, received ${result.reasonCode}`);
  return result.program;
}

function nodesOf(result: CompiledPlan): readonly PlanNode[] {
  return programOf(result).nodes;
}

/**
 * The nodes the compiler wrote into the program, and their population.
 *
 * Read through the plan they stand beside, so a test cannot assert an insertion on a compile that produced no program:
 * without a plan nothing runs and no insertion means anything.
 */
function insertionsOf(result: CompiledPlan): Readonly<{ inserted: readonly string[]; count: number }> {
  if (result.status === "refused") assert.fail(`expected a plan beside the insertions, received ${result.reasonCode}`);
  return { inserted: result.inserted, count: result.insertedCount };
}

/**
 * The walks this compiler could NOT write, one per transition, spelled `auto_walk_refused:<code>:<x>:<y>`.
 *
 * Read beside the program for the same reason `inserted` is: the program that runs is not the plan the author wrote, and
 * a transition whose walk is missing has to say so rather than leave her reading a node list that disagrees with her
 * script for no stated reason.
 */
function walkRefusalsOf(result: CompiledPlan): readonly string[] {
  if (result.status === "refused")
    assert.fail(`expected a plan beside its walk refusals, received ${result.reasonCode}`);
  return result.autoWalkRefused;
}

/** The node ids the compiler MINTED, which is the population a run's inserted-node reading joins on. */
function insertedNodeIdsOf(result: CompiledPlan): readonly string[] {
  if (result.status === "refused")
    assert.fail(`expected a plan beside its inserted node ids, received ${result.reasonCode}`);
  return result.insertedNodeIds;
}

/**
 * One builder call for an action, carrying exactly the arguments the surface declares.
 *
 * The VALUES are deliberately plain: the tests that use this are about the SHAPE of the program (which nodes exist, in
 * what order), never about a target, and every argument's kind is the surface's own declaration - so a filler of the
 * right kind keeps this helper from becoming a table of actions, which is the thing a gate must not be.
 */
function builderCall(actionId: string): string {
  const supplied = surfaceArguments(actionId).map((argument) => `${argument.name}: ${probeValue(argument)}`);
  return supplied.length === 0 ? `builder.${actionId}();` : `builder.${actionId}({ ${supplied.join(", ")} });`;
}

function probeValue(argument: Readonly<{ type: string; enum?: readonly string[] }>): string {
  switch (argument.type) {
    case "integer":
      return "12";
    case "boolean":
      return "true";
    case "destination_selector":
      return '{ kind: "label", label: "probe" }';
    default:
      return JSON.stringify(argument.enum?.[0] ?? "probe");
  }
}

const WATER_BY_DOOR = `
for (const crop of snapshot.cropTargets ?? []) {
  if (builder.isFull()) break;
  builder.move_to_tile({ x: crop.x, y: crop.y });
  builder.water_crop({ x: crop.x, y: crop.y, expectedTargetId: crop.targetId, charge: 0 });
}
`;

test("a script's calls become one ordered program, ordered in the order it wrote them", () => {
  const nodes = nodesOf(
    compile(WATER_BY_DOOR, {
      enabledActionIds: ["move_to_tile", "water_crop"],
      cropTargets: [crop("crop_01", 11, 10), crop("crop_02", 12, 11)],
    }),
  );
  // Nothing here consumes anything: a walk is a position (`move_to_tile` declares no target family) and each watering
  // is aimed at a different row, so the plan is four steps of one body in the order the script wrote them.
  assert.deepEqual(
    nodes.map((node) => [node.nodeId, node.actionId, node.dependsOn]),
    [
      ["n01", "move_to_tile", []],
      ["n02", "water_crop", []],
      ["n03", "move_to_tile", []],
      ["n04", "water_crop", []],
    ],
  );
  assert.deepEqual(
    nodes.map((node) => node.orderedAfter ?? []),
    [[], ["n01"], ["n02"], ["n03"]],
    "one at a time, in the order the script wrote them",
  );
  assert.deepEqual(nodes[1]!.arguments, {
    x: { type: "integer", canonicalValue: "11" },
    y: { type: "integer", canonicalValue: "10" },
    expectedTargetId: { type: "string", canonicalValue: "crop_01" },
    // The water can's charge, which the surface declares and the compiler carries: charge 0 is the one-tile tap, and a
    // plan that omitted it would be a watering the Mod has to guess the power of.
    charge: { type: "integer", canonicalValue: "0" },
  });
  assert.equal(nodes[1]!.bindings !== undefined && Object.keys(nodes[1]!.bindings).length, 0);
});

/**
 * The nodes the Mod's failure closure would skip when `failedNodeId` fails, read off the edge it reads.
 *
 * `FailedDependents.Compute` (`OpenBodyProgramJournalAuthority.cs`) walks `dependsOn` and nothing else, so this is that
 * closure over the graph the compiler emitted - the same graph `BodyProgramOrderedAfterTests.A3` drives through the real
 * authority, where a failed `till_soil` skips its consuming neighbour and its ordering-only successor still runs. It is
 * here because the Host's half of that fact is the EDGE: a skip count this file cannot produce is a count it must not
 * claim, and the edges are what it does produce.
 */
function skipsOf(nodes: readonly PlanNode[], failedNodeId: string): readonly string[] {
  const skipped = new Set<string>();
  let added = true;
  while (added) {
    added = false;
    for (const node of nodes)
      if (!skipped.has(node.nodeId) && node.dependsOn.some((edge) => edge === failedNodeId || skipped.has(edge))) {
        skipped.add(node.nodeId);
        added = true;
      }
  }
  return [...skipped];
}

/**
 * C3: A BATCH OF INDEPENDENT STEPS IS ORDERED, NOT CHAINED.
 *
 * <p>
 * Measured on the finished 293-node run: `succeeded 197, failed 26, skipped_dependency 58`, and `till_soil` alone was 64
 * nodes - 30 succeeded, 5 failed, **29 skipped**. The tiles of a strip are independent, so one tile that failed has
 * nothing to say about the next, and a fifth of that work died for the shape of the graph rather than for the world.
 * </p>
 * <p>
 * The two edges and what each says (`BodyProgramOrderedAfterTests` A2/A3, written against the wire): `orderedAfter` -
 * "it must be terminal first", the successor is never skipped; `dependsOn` - "I consume its fact", so its failure skips
 * me and names it. This compiler spent `dependsOn` on ordering because it was the only relation there was.
 * </p>
 */
test("a strip of independent steps is ordered, not chained, so one failed tile skips no other tile", () => {
  const nodes = nodesOf(
    compile(
      "for (const tile of snapshot.soilTiles ?? []) { builder.till_soil({ x: tile.x, y: tile.y, charge: 0 }); }",
      {
        enabledActionIds: ["till_soil"],
        soilTiles: [
          { x: 60, y: 18, blockX: 60, blockY: 18, blockW: 4, blockH: 1 },
          { x: 61, y: 18, blockX: 60, blockY: 18, blockW: 4, blockH: 1 },
          { x: 62, y: 18, blockX: 60, blockY: 18, blockW: 4, blockH: 1 },
          { x: 63, y: 18, blockX: 60, blockY: 18, blockW: 4, blockH: 1 },
        ],
      },
    ),
  );
  assert.deepEqual(
    nodes.map((node) => node.actionId),
    ["till_soil", "till_soil", "till_soil", "till_soil"],
  );
  // Four tiles, four holes: no step reads a fact another one produces, so nothing is a consumer.
  assert.deepEqual(
    nodes.map((node) => node.dependsOn),
    [[], [], [], []],
  );
  // One at a time, in the order the script wrote them - every published action claims `embodied_actor`, and one body
  // performs one native mutation at a time.
  assert.deepEqual(
    nodes.map((node) => node.orderedAfter ?? []),
    [[], ["n01"], ["n02"], ["n03"]],
  );
  assert.deepEqual(skipsOf(nodes, "n01"), [], "a tile that failed skips no other tile");
  assert.deepEqual(skipsOf(nodes, "n03"), [], "and neither does one in the middle of the strip");
});

/**
 * C3, in the shape that made the measurement: each tile of a strip is tilled and then planted, interleaved.
 *
 * The planting of a tile CONSUMES the tilling of that tile - there is no soil for a seed where tilling failed - while the
 * next tile's tilling consumes nothing. One failure then costs exactly its own tile's second step.
 */
test("each tile's planting consumes that tile's tilling, and only that tile's", () => {
  const nodes = nodesOf(
    compile(
      "for (const tile of snapshot.soilTiles ?? []) {\n" +
        "  builder.till_soil({ x: tile.x, y: tile.y, charge: 0 });\n" +
        '  builder.plant_seed({ x: tile.x, y: tile.y, slot: 4, expectedQualifiedItemId: "472", expectedTargetId: `seed_${tile.x}` });\n' +
        "}",
      {
        enabledActionIds: ["till_soil", "plant_seed"],
        soilTiles: [
          { x: 60, y: 18, blockX: 60, blockY: 18, blockW: 3, blockH: 1 },
          { x: 61, y: 18, blockX: 60, blockY: 18, blockW: 3, blockH: 1 },
          { x: 62, y: 18, blockX: 60, blockY: 18, blockW: 3, blockH: 1 },
        ],
      },
    ),
  );
  assert.deepEqual(
    nodes.map((node) => [node.nodeId, node.actionId, node.dependsOn]),
    [
      ["n01", "till_soil", []],
      ["n02", "plant_seed", ["n01"]],
      ["n03", "till_soil", []],
      ["n04", "plant_seed", ["n03"]],
      ["n05", "till_soil", []],
      ["n06", "plant_seed", ["n05"]],
    ],
  );
  // The tiles are separated by an ordering edge and by nothing else, so the chain of consumption is broken between them.
  assert.deepEqual(
    nodes.map((node) => node.orderedAfter ?? []),
    [[], [], ["n02"], [], ["n04"], []],
  );
  assert.deepEqual(
    skipsOf(nodes, "n01"),
    ["n02"],
    "the seed had no soil to go in; the other tiles are not its business",
  );
  assert.deepEqual(skipsOf(nodes, "n05"), ["n06"], "the last tile's failure costs the last tile's planting");
});

/**
 * ROUND89, `plan_96`: fifteen seeds in the pack and SEVENTEEN planting nodes.
 *
 * <p>
 * `inventory_after` went 15 -> 0, the plan carried seventeen `plant_seed` nodes, and `n16` and `n17` answered
 * `seed_not_owned_in_pack` - two dispatches bought from a count the plan could read for free. The count and the program
 * are one reading (`inventoryItemFacts`, summed over the slots that hold the seed, which is the pack the Mod re-resolves
 * `slot` from at execution), so a plan that asks for more is a fact about the PLAN - and the compiler is where it is
 * answered, before a node is written.
 * </p>
 */
test("a plan that plants more seed than the pack holds is refused, naming what it plans and what it holds", () => {
  const pack = [{ slot: 11, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds", stack: 15 }];
  const over = compile(plantingSteps(17), { enabledActionIds: ["plant_seed"], inventoryItemFacts: pack });
  assert.equal(over.status, "refused", "seventeen plantings against fifteen seeds is not a program");
  assert.equal(refusalOf(over), "plan_script_exceeds_the_seeds_held:(O)472:planned=17:held=15");
  // AND NOTHING WAS WRITTEN: the program that would have carried the two surplus steps does not exist, which is the
  // difference between this refusal and two nodes the world has to answer `seed_not_owned_in_pack` one at a time.
  assert.equal(
    over.status === "refused" ? over.acceptedStepsCount : -1,
    17,
    "every call is still accounted for, by the position she wrote it",
  );
  // The same pack and a plan that fits it compiles clean - the bound is the count, not a margin under it.
  const fits = compile(plantingSteps(15), { enabledActionIds: ["plant_seed"], inventoryItemFacts: pack });
  assert.equal(fits.status, "compiled");
  assert.equal(nodesOf(fits).length, 15);
});

/**
 * THE OTHER TWO ANSWERS, because "the pack was not published" and "the pack holds none of this seed" are different
 * facts and only one of them may bound a plan.
 */
test("an unpublished pack bounds nothing and is named, and a measured empty one is a real zero", () => {
  const absent = compile(plantingSteps(17), { enabledActionIds: ["plant_seed"] });
  assert.equal(absent.status, "compiled", "no count was published, so no count is invented");
  assert.equal(nodesOf(absent).length, 17);
  assert.deepEqual(
    absent.heldSeedsUnmeasured,
    ["unmeasured=plant_seed.(O)472;family_not_published=inventoryItemFacts"],
    "the plan says which count it could not read instead of guessing one",
  );
  // MEASURED, AND HOLDING NONE: the snapshot says she holds no such seed, so one planting is already one too many.
  const empty = compile('builder.plant_seed({ x: 60, y: 18, expectedQualifiedItemId: "(O)472" });', {
    enabledActionIds: ["plant_seed"],
    inventoryItemFacts: [],
  });
  assert.equal(refusalOf(empty), "plan_script_exceeds_the_seeds_held:(O)472:planned=1:held=0");
});

/**
 * THE PLAN ANSWERS FOR WHAT IT BUYS ITSELF: buying fifteen seeds and planting fifteen is executable with nothing in the
 * pack, and it is the shape `seedSupplyTargets` exists to teach.
 */
test("a plan that buys its own seed is bounded by what it will hold, not by what the pack shows", () => {
  const buyFifteen =
    'builder.shop_purchase({ expectedTargetId: "shop_pierre", expectedQualifiedItemId: "(O)472", quantity: 15 });\n';
  const buys = compile(buyFifteen + plantingSteps(15), {
    enabledActionIds: ["plant_seed", "shop_purchase"],
    inventoryItemFacts: [],
  });
  assert.equal(buys.status, "compiled");
  assert.equal(nodesOf(buys).length, 16, "the purchase and the fifteen plantings are all in the program");
  // One planting past what it buys is still refused, and `held` is what the plan will have rather than `0`.
  const short = compile(buyFifteen + plantingSteps(16), {
    enabledActionIds: ["plant_seed", "shop_purchase"],
    inventoryItemFacts: [],
  });
  assert.equal(refusalOf(short), "plan_script_exceeds_the_seeds_held:(O)472:planned=16:held=15");
});

/** `tiles` planting steps, at consecutive columns of one row: round89's plan in the shape the compiler reads. */
function plantingSteps(tiles: number): string {
  return `for (let x = 60; x < ${String(60 + tiles)}; x += 1) builder.plant_seed({ x, y: 18, expectedQualifiedItemId: "(O)472" });`;
}

/**
 * The can one plan's water belongs to, and the pack row that says the Mod would swing it.
 *
 * TWO FAMILIES, TWO FACTS: `toolSlots` is the pack's own list, which is where a slot is resolved (the compiler ranks it
 * exactly as the Mod's selection does), and `wateringCanFacts` is that can's `water`/`max` - the same reading the Mod's
 * `watering_can_empty` guard compares against zero.
 */
const WATERING_CAN = Object.freeze({
  slot: 4,
  qualifiedItemId: "(T)WateringCan",
  displayName: "Watering Can",
  label: "Watering Can",
  water: 20,
  max: 40,
});
const WATERING_CAN_PACK = [{ slot: 4, label: "Watering Can", category: "watering_can", upgradeLevel: 0 }];

/** `tiles` unwatered crops in one row of the farm: the family a watering plan iterates. */
function cropRows(tiles: number): readonly ReturnType<typeof crop>[] {
  return Array.from({ length: tiles }, (_, index) => crop(`crop_${String(60 + index)}`, 60 + index, 18));
}

/** One `water_crop` call per published crop, charging 0: the loop round92 wrote, whose every node spends one unit. */
const WATERING_STEPS =
  "for (const tile of snapshot.cropTargets ?? []) builder.water_crop({ x: tile.x, y: tile.y, expectedTargetId: tile.targetId, charge: 0 });";

/**
 * ROUND92, `plan_534`: a can holding TWENTY water and a plan carrying THIRTY `water_crop` nodes.
 *
 * <p>
 * The can ran dry at `n21`, and `n22`..`n30` each WALKED to their tile and were then refused `watering_can_empty` - nine
 * walks bought to learn one fact the plan held in its own hand. A can's water is spent by the node that swings it
 * (`WateringCan.cs:189-191`, one unit per charge level the request itself names) and `wateringCanFacts` publishes what the
 * can holds, so the two are one reading taken at submit: a plan that asks for more is a fact about the PLAN.
 * </p>
 */
test("a plan that waters more than its can holds is refused, naming what it plans and what it holds", () => {
  const can = { toolSlots: WATERING_CAN_PACK, wateringCanFacts: [WATERING_CAN], cropTargets: cropRows(30) };
  const over = compile(WATERING_STEPS, can);
  assert.equal(over.status, "refused", "thirty waterings against a can of twenty is not a program");
  // THE CEILING IS PART OF THE ANSWER NOW: `can_max=40` is what one refill puts back, so the refusal says both what she
  // holds (20) and what a refill would restore, instead of leaving the second half to be guessed (`plan-water-budget.ts`).
  assert.equal(refusalOf(over), "plan_script_not_enough_water:planned=30:held=20:can_max=40");
  // AND NOTHING WAS WRITTEN: the nine nodes that could only have been refused are not dispatched, which is the whole
  // difference between this refusal and nine walks to nine tiles.
  assert.equal(
    over.status === "refused" ? over.acceptedStepsCount : -1,
    30,
    "every call is still accounted for, by the position she wrote it",
  );
  // The same can and a plan that fits it compiles clean - the bound is the water held, not a margin under it.
  const fits = compile(WATERING_STEPS, { ...can, cropTargets: cropRows(20) });
  assert.equal(fits.status, "compiled");
  assert.equal(nodesOf(fits).length, 20);
});

/**
 * THE PLAN ANSWERS FOR WHAT IT REFILLS ITSELF, the same way it answers for the seed it buys.
 *
 * A `refill_watering_can` node sets the can back to its maximum, so the count runs in PROGRAM ORDER: with the refill FIRST
 * a plan of forty waterings against a can of twenty is executable, and with the refill written after the dry point it is
 * refused at the same node it would have died at - and `held` says twenty, which is the water that ran out.
 */
test("a refill in the plan tops the can up, and one written after the dry point does not", () => {
  // FORTY WATERINGS, WHICH IS WHAT THIS CASE IS ABOUT: forty steps against a can of twenty, refilled once. The fixture
  // was cut to thirty while the receiver refused a program above 32 edges (`too_many_edges`), which is 33 steps - a
  // disguised action-count budget, not a fact about forty waterings. The plan bound is the node count now, so the
  // fixture states the plan its own sentence describes.
  const rows = cropRows(40);
  const refill = 'builder.refill_watering_can({ x: 60, y: 20, slot: 4, expectedTargetId: "refill_1" });\n';
  const can = {
    toolSlots: WATERING_CAN_PACK,
    wateringCanFacts: [WATERING_CAN],
    cropTargets: rows,
    refillWateringCanTargets: [{ targetId: "refill_1", x: 60, y: 20 }],
  };
  const refillsFirst = compile(refill + WATERING_STEPS, can);
  assert.equal(refillsFirst.status, "compiled", "a refill before the work is a plan of forty waterings");
  assert.equal(nodesOf(refillsFirst).length, 41, "the refill and the forty waterings are all in the program");
  const refillsLate = compile(
    "for (const tile of (snapshot.cropTargets ?? []).slice(0, 21)) builder.water_crop({ x: tile.x, y: tile.y, expectedTargetId: tile.targetId, charge: 0 });\n" +
      refill +
      "for (const tile of (snapshot.cropTargets ?? []).slice(21)) builder.water_crop({ x: tile.x, y: tile.y, expectedTargetId: tile.targetId, charge: 0 });",
    can,
  );
  assert.equal(
    refusalOf(refillsLate),
    "plan_script_not_enough_water:planned=40:held=20:can_max=40",
    "the twenty-first watering is already past a can that is only refilled afterwards",
  );
});

/**
 * THE OTHER ANSWERS, because "the can's water was not published", "the snapshot holds no row for the can" and "no slot
 * carries a can" are three different facts and none of them may bound a plan.
 */
test("an unpublished can bounds nothing and is named, and so is a can with no row and a pack with no can slot", () => {
  const absent = compile(WATERING_STEPS, { toolSlots: WATERING_CAN_PACK, cropTargets: cropRows(30) });
  assert.equal(absent.status, "compiled", "no can was published, so no count is invented");
  assert.equal(nodesOf(absent).length, 30);
  assert.deepEqual(
    absent.heldWaterUnmeasured,
    ["unmeasured=water_crop.watering_can;family_not_published=wateringCanFacts"],
    "the plan says which reading it could not make instead of guessing one",
  );
  // MEASURED, AND HOLDING NO ROW FOR THE SLOT the Mod would swing: the can this plan is about is not on the wire.
  const noRow = compile(WATERING_STEPS, {
    toolSlots: WATERING_CAN_PACK,
    wateringCanFacts: [],
    cropTargets: cropRows(30),
  });
  assert.equal(noRow.status, "compiled");
  assert.deepEqual(noRow.heldWaterUnmeasured, ["unmeasured=water_crop.watering_can;slot_not_published=4"]);
  // A PACK THAT NAMES NO CAN AT ALL (an older Mod, whose slots carry no category) resolves no slot, so there is no can to
  // look up - and the plan is not refused for a reading nobody took.
  const noPack = compile(WATERING_STEPS, { cropTargets: cropRows(30) });
  assert.equal(noPack.status, "compiled");
  assert.deepEqual(noPack.heldWaterUnmeasured, ["unmeasured=water_crop.watering_can;slot_unresolved=watering_can"]);
});

/**
 * A door is entered from BESIDE it: the Mod refuses a transition whose source tile is more than one tile from the actor
 * (`door_out_of_range` / `warp_out_of_range`, `farmhandexecutioncontroller.movementactions.cs:478`). A plan that names
 * only the door is therefore refused one submit later, so the compiler writes the walk itself - with the door's own
 * coordinates, which `move_to_tile` accepts as an adjacency target instead of a tile to stand on.
 */
test("a transition gets a walk to its own tile prepended, and its own node is otherwise unchanged", () => {
  const result = compile("builder.enter_exit({ x: 3, y: 12 });", { warps: [exitRow(3, 12, "Town")] });
  const nodes = nodesOf(result);
  assert.deepEqual(
    nodes.map((node) => [node.nodeId, node.actionId, node.dependsOn]),
    [
      ["auto_walk_01", "move_to_tile", []],
      ["n02", "enter_exit", []],
    ],
  );
  // The walk is what makes the door reachable, and it is still only an ORDER: where the body stands is not a fact the
  // door consumes (`move_to_tile` declares no target family), so a walk that failed lets the door run and be refused by
  // name - `door_out_of_range` names what is wrong, where a skip names nothing.
  assert.deepEqual(
    nodes.map((node) => node.orderedAfter ?? []),
    [[], ["auto_walk_01"]],
  );
  assert.deepEqual(nodes[0]!.arguments, {
    x: { type: "integer", canonicalValue: "3" },
    y: { type: "integer", canonicalValue: "12" },
  });
  assert.deepEqual(nodes[1]!.arguments, {
    x: { type: "integer", canonicalValue: "3" },
    y: { type: "integer", canonicalValue: "12" },
  });
  // The prepended step is the compiler's, not the author's: the id says which one it is, and the program it produced is
  // still one the Mod's own request validator accepts.
  assert.equal(nodes[0]!.nodeId.startsWith("auto_walk_"), true);
  assert.equal(validateBodyProgramCandidateRequest({ programId: planProgramId("session_a", 11, nodes), nodes }), null);
});

test("a transition the script already walked to gets no second walk", () => {
  const nodes = nodesOf(
    compile("builder.move_to_tile({ x: 3, y: 12 });\nbuilder.enter_exit({ x: 3, y: 12 });", {
      warps: [exitRow(3, 12, "Town")],
    }),
  );
  assert.deepEqual(
    nodes.map((node) => [node.nodeId, node.actionId, node.dependsOn]),
    [
      ["n01", "move_to_tile", []],
      ["n02", "enter_exit", []],
    ],
  );
  assert.deepEqual(
    nodes.map((node) => node.orderedAfter ?? []),
    [[], ["n01"]],
  );
});

/**
 * A WALK TO ANOTHER TILE IS NOT THE WALK THIS TRANSITION NEEDS, and "another tile" means one its own DECLARED
 * approach does not already reach.
 *
 * <p>
 * The distance is the SURFACE's (`approachRequirement.withinTiles`, read by `approachTilesOf`) because the Mod's own
 * gate is: `RequestLocalDoorTransition` refuses a source more than one tile from the actor for `travel` and
 * `enter_exit` alike (`Utility.tileWithinRadiusOfPlayer(sourceX, sourceY, 1, ...)`,
 * `farmhandexecutioncontroller.movementactions.cs:842`, answered `warp_out_of_range` / `door_out_of_range`). So a plan
 * step that already stands BESIDE the source has done the walk, and the case that must still get one is a step that
 * does not - which is what this example is, two tiles away, exactly as its `enter_exit` sibling pins.
 * </p>
 * <p>
 * THE EXAMPLE IS DELIBERATELY OUTSIDE BOTH DISTANCES: it is two tiles from the source in Chebyshev, so it holds
 * whether or not the surface publishes an `approach` for `travel` at all. Pinning the neighbouring case here would
 * make this test a second copy of the surface's declaration instead of a test of the compiler's rule.
 * </p>
 */
test("a walk to another tile does not stand in for the transition's own tile", () => {
  const nodes = nodesOf(
    compile("builder.move_to_tile({ x: 4, y: 14 });\nbuilder.enter_exit({ x: 3, y: 12 });", {
      warps: [exitRow(3, 12, "Town")],
    }),
  );
  assert.deepEqual(
    nodes.map((node) => [node.nodeId, node.actionId]),
    [
      ["n01", "move_to_tile"],
      ["auto_walk_02", "move_to_tile"],
      ["n03", "enter_exit"],
    ],
  );
});

/**
 * THE WALK WRITTEN BEFORE A DOOR IS NEITHER INVENTED NOR WRITTEN TWICE, AND BOTH FAULTS WERE MEASURED.
 *
 * <p>
 * `round89` (`.live-runs/game-ladder/2026-11-21T20-38-52-354Z-multiday_routine`) failed the one node whose whole purpose
 * is to hand the body back, twice, for two different reasons - and both were the compiler's:
 * </p>
 * <ul>
 * <li>`plan_12`: `enter_exit(40,-1)` on the Farm, an edge exit one tile OUTSIDE the grid (`snapshot.warps[]` publishes
 * that source, so the coordinate was the author's copy of a real row). The walk was written to `(40,0)` - the off-map
 * axis clamped to the map's first index - and the map answered
 * `target_not_addressable;target_on_map=true;approaches=north:off_map,east:buildings_tile:blocked@41,0,south:buildings_tile:blocked@40,1,west:buildings_tile:blocked@39,0`.
 * A clamped INDEX is not a cell a body can stand on, and this compiler holds no map geometry to ask which cell is.</li>
 * <li>`plan_75`: `move_to_tile(3,11)` then `enter_exit(3,12)`. The author's own walk already stood beside the door -
 * `enter_exit` declares `adjacent`, one tile - and the compiler wrote a SECOND walk, to the door's own tile, which was
 * dispatched, never settled, and abandoned twelve minutes later by the journal heal (`journal_open_stale_dispatch`).</li>
 * </ul>
 * <p>
 * So the two rules these cases pin: a source outside the grid gets NO walk and a named refusal beside the program
 * (`auto_walk_refused:<code>:<x>:<y>`), and a step that already satisfies the transition's DECLARED approach distance
 * gets no walk at all.
 * </p>
 */
test("round89 plan_12: an edge exit's source is outside the grid, so no walk is invented and the refusal is named", () => {
  const edgeWarps = [
    { sourceX: 40, sourceY: -1, targetLocation: "Backwoods", targetX: 40, targetY: 64, accessible: true },
  ];
  for (const actionId of ["enter_exit"] as const) {
    const result = compile(`builder.${actionId}({ x: 40, y: -1 });`, { warps: edgeWarps } as Partial<Snapshot>);
    const nodes = nodesOf(result);
    // Her transition, alone: the ring of wall the clamp used to send the body to was not a step anybody wrote.
    assert.deepEqual(
      nodes.map((node) => [node.nodeId, node.actionId]),
      [["n01", actionId]],
    );
    assert.deepEqual(walkRefusalsOf(result), ["auto_walk_refused:target_off_map:40:-1"]);
    assert.deepEqual(insertedNodeIdsOf(result), [], "nothing was inserted, so nothing can be refused in the program");
    // The transition's own coordinate is the warp's real source, so the program is still one the Mod's validator accepts.
    assert.equal(
      validateBodyProgramCandidateRequest({ programId: planProgramId("session_a", 11, nodes), nodes }),
      null,
    );
  }
});

test("round89 plan_75: the step before the door already stands beside it, so no second walk is written", () => {
  const result = compile("builder.move_to_tile({ x: 3, y: 11 });\nbuilder.enter_exit({ x: 3, y: 12 });", {
    warps: [exitRow(3, 12, "Town")],
  });
  const nodes = nodesOf(result);
  assert.deepEqual(
    nodes.map((node) => [node.nodeId, node.actionId]),
    [
      ["n01", "move_to_tile"],
      ["n02", "enter_exit"],
    ],
  );
  assert.deepEqual(walkRefusalsOf(result), [], "the walk was not refused - it was not needed");
  assert.deepEqual(insertedNodeIdsOf(result), []);
});

/**
 * The other side of the same rule, because "no walk" must be the DECLARED distance and not "any earlier walk will do".
 *
 * `enter_exit` declares `adjacent` - one tile - so a step two tiles from the door leaves the door's own `door_out_of_range`
 * to say what is wrong, exactly as before.
 */
test("a step two tiles from the door is not beside it, and the walk is still written", () => {
  const result = compile("builder.move_to_tile({ x: 3, y: 10 });\nbuilder.enter_exit({ x: 3, y: 12 });", {
    warps: [exitRow(3, 12, "Town")],
  });
  assert.deepEqual(
    nodesOf(result).map((node) => [node.nodeId, node.actionId]),
    [
      ["n01", "move_to_tile"],
      ["auto_walk_02", "move_to_tile"],
      ["n03", "enter_exit"],
    ],
  );
  assert.deepEqual(nodesOf(result)[1]!.arguments, {
    x: { type: "integer", canonicalValue: "3" },
    y: { type: "integer", canonicalValue: "12" },
  });
});

/**
 * A DOOR TILE IS A COORDINATE THAT MUST BELONG TO THE MAP SHE IS ON, and `round91` paid twenty seconds to learn it.
 *
 * <p>
 * Measured 2026-11-21 (`round91`, day 7, `plan_481`): she stood on `Farm 64,15`, the snapshot published `location:
 * "Farm"` with the farm's own exits and nothing at `3,12`, and the plan walked via `(42,16)` and `(15,10)` to `(7,18)`
 * before `n02 enter_exit(3,12)` answered `door_not_available`. `3,12` is the FarmHouse's own exit tile - the door of
 * ANOTHER map - and every layer had accepted it: `enter_exit` names no reading, so `a5f5355b`'s family check (which
 * guards arguments the surface marks as readings) never looked at the coordinate, and `protocol.ts` validates a door
 * tile only as `x >= -1 && y >= -1`.
 * </p>
 *
 * <p>
 * The two readings are the same fact from both sides. A tile the snapshot does not publish as a way out of this map is
 * refused BY NAME at compile with zero nodes dispatched - and the script above is the case that matters, because the
 * walk to that tile was a legal node: answering it `partial` would have dispatched exactly the twenty-second approach
 * the refusal exists to save. A tile the map DOES publish compiles untouched (the next case).
 * </p>
 */
test("round91 plan_481: a door tile of another map is refused at compile, naming the map and what it published", () => {
  const result = compile("builder.move_to_tile({ x: 3, y: 12 });\nbuilder.enter_exit({ x: 3, y: 12 });", {
    location: "Farm",
    warps: [exitRow(64, 15, "FarmHouse")],
    doorTargets: [exitRow(64, 14, "FarmHouse")],
  });

  assert.equal(
    refusalOf(result),
    "plan_script_door_not_on_this_map:3:12:map=Farm:warps=1:doors=1",
    "the line names the tile she wrote, the map it was measured against, and what each exit table published",
  );
  assert.equal("program" in result, false, "nothing is dispatched - neither the walk nor the door");
  assert.deepEqual(
    rejectionsOf(result).map((call) => [call.call, call.actionId]),
    [[2, "enter_exit"]],
    "the transition is the refused call, by the position she wrote it",
  );
});

/**
 * The green reading, from BOTH tables: `warps` is the map's own `Warp` property and `doorTargets` is where a building's
 * human door appears, so a check against either table alone would refuse a door the Mod enters.
 */
test("a door this map publishes compiles, whichever table holds it", () => {
  for (const exits of [
    { warps: [exitRow(3, 12, "Town")], doorTargets: [] },
    { warps: [exitRow(64, 15, "FarmHouse")], doorTargets: [exitRow(3, 12, "Farm")] },
  ]) {
    const result = compile("builder.enter_exit({ x: 3, y: 12 });", { location: "Farm", ...exits });
    assert.deepEqual(
      nodesOf(result).map((node) => [node.nodeId, node.actionId]),
      [
        ["auto_walk_01", "move_to_tile"],
        ["n02", "enter_exit"],
      ],
      `exits published as ${JSON.stringify(exits)}`,
    );
  }
});

/**
 * A walk to a tile NO call leaves through is still a walk: the pairing rule refuses the mistake, not the coordinate.
 * This is the boundary the case above must not swallow, and it is why the walk cannot be refused where it is written.
 */
test("a walk to a tile nothing tries to leave through still compiles", () => {
  const nodes = nodesOf(
    compile("builder.move_to_tile({ x: 3, y: 12 });", {
      location: "Farm",
      warps: [exitRow(64, 15, "FarmHouse")],
      doorTargets: [],
    }),
  );
  assert.deepEqual(
    nodes.map((node) => [node.nodeId, node.actionId]),
    [["n01", "move_to_tile"]],
  );
});

/**
 * A snapshot that publishes no exit table cannot answer, and the three zeroes are told apart: an ABSENT table is
 * `unmeasured`, a published empty one is a count, and neither is accepted - a tile nothing measured is not a door this
 * compiler may send her to.
 */
test("a snapshot with no exit table says unmeasured, and a published empty one says zero", () => {
  assert.equal(
    refusalOf(compile("builder.enter_exit({ x: 3, y: 12 });", { location: "Farm" })),
    "plan_script_door_not_on_this_map:3:12:map=Farm:warps=unmeasured:doors=unmeasured",
  );
  assert.equal(
    refusalOf(compile("builder.enter_exit({ x: 3, y: 12 });", { location: "Farm", warps: [], doorTargets: [] })),
    "plan_script_door_not_on_this_map:3:12:map=Farm:warps=0:doors=0",
  );
});

/**
 * A MINE FLOOR'S WAY OUT IS A LADDER TILE, and a refusal that claimed the map had no exits at all was false.
 *
 * <p>
 * Measured round99 (2026-11-24, plan written against snapshot revision 441): she stood in `UndergroundMine1`, the snapshot
 * published `warps: []` and `doorTargets: []` - both TRUE - and also `mineEntranceTargets` at `(10,3)` and `(8,9)` with
 * `fixedInteractionPoints` kind `mine_ladder_up` at `(10,3)` and `mine_ladder_down` at `(8,9)`. Her
 * `builder.enter_exit({ x: 10, y: 3 });` was answered
 * `plan_script_door_not_on_this_map:10:3:map=UndergroundMine1:warps=0:doors=0`, which reads as "this map publishes no
 * exits" and sent her looking for a door that was never the mechanism. `exit_mine` compiled at that tile the whole
 * time - the next case is that measurement.
 * </p>
 *
 * <p>
 * THE REFUSAL STAYS: `enter_exit` resolves doors and warps, and a ladder is neither (tile 115 is dispatched by
 * `MineShaft.checkAction` and its owner is `exit_mine`). What changes is that it stops claiming the map has no
 * exits and names the one it has, in the map's own word for the mechanism, beside the action that takes it.
 * </p>
 */
test("round99: a mine floor's ladder tile is refused as another action's exit, not as a map with none", () => {
  const result = compile("builder.enter_exit({ x: 10, y: 3 });", mineFloor());

  assert.equal(
    refusalOf(result),
    "plan_script_exit_belongs_to_another_action:10:3:map=UndergroundMine1:exit=mine_ladder_up:use_action=exit_mine",
    "the tile IS a way out of this map, and the line has to say which mechanism and which action owns it",
  );
  assert.equal(
    "program" in result,
    false,
    "the step still does not compile: a ladder is not a door enter_exit may take",
  );
  assert.deepEqual(
    rejectionsOf(result).map((call) => [call.call, call.actionId]),
    [[1, "enter_exit"]],
    "the transition is the refused call, and no walk was written to a tile it cannot leave through",
  );

  assert.equal(
    refusalOf(compile("builder.enter_exit({ x: 8, y: 9 });", mineFloor())),
    "plan_script_exit_belongs_to_another_action:8:9:map=UndergroundMine1:exit=mine_ladder_down:use_action=enter_mine",
    "the OTHER ladder kind is the other action's: the two rows travel in one family and are indistinguishable there, so " +
      "the map's own kind has to be what picks the owner",
  );

  // A snapshot whose two families carry no ladder kind for this tile: the owner is STATED AS UNSTATED rather than
  // guessed, because naming one would send her to the action the other one refuses.
  assert.equal(
    refusalOf(
      compile("builder.enter_exit({ x: 10, y: 3 });", {
        ...mineFloor(),
        fixedInteractionPoints: [],
        mineEntranceTargets: [{ targetId: "mine_entrance_0000000000000010", x: 10, y: 3, kind: "entrance" }],
      } as Partial<Snapshot>),
    ),
    "plan_script_exit_belongs_to_another_action:10:3:map=UndergroundMine1:exit=mineEntranceTargets:use_action=unstated",
    "with no ladder kind the exit is named by the family that publishes it, and the owner says it was not stated",
  );
});

/**
 * THE EVIDENCE THAT MAKES THE LINE TRUE: the exit the refusal names is a step that compiles on the same snapshot.
 *
 * Without this, the new message would be a nicer-sounding claim about an action nobody checked - the shape of the defect
 * it replaces. The identity is copied off the family row, exactly as the observation carries it.
 */
test("the mine floor's own exit compiles as the step that owns it, on the same snapshot", () => {
  const nodes = nodesOf(
    compile('builder.exit_mine({ x: 10, y: 3, expectedTargetId: "mine_entrance_0000000000000010" });', mineFloor()),
  );

  assert.deepEqual(
    nodes.map((node) => [node.nodeId, node.actionId]),
    [["n01", "exit_mine"]],
    "the ladder action walks itself (`self_walked`), so the plan is her one step and no compiler-written walk",
  );
});

/**
 * THE THIRD ANSWER KEEPS THE OLD WORDS, and the boundary is a map with no exit in ANY family: `warps` and `doorTargets`
 * empty AND nothing another moving action publishes at the tile. There the counts are a true statement about the map.
 */
test("a tile no family publishes as an exit still refuses in the old words", () => {
  assert.equal(
    refusalOf(compile("builder.enter_exit({ x: 2, y: 2 });", mineFloor())),
    "plan_script_door_not_on_this_map:2:2:map=UndergroundMine1:warps=0:doors=0",
    "`(2,2)` is a tile of the mine like any other: the floor publishes exits, and none of them is this",
  );
});

/**
 * THE POPULATION IS WHAT THE SNAPSHOT PUBLISHES, NOT A TABLE IN THIS FILE.
 *
 * The two mine ladder kinds are paired with their actions because the family they travel in is shared; a mechanism whose
 * kind nobody paired still has to be answered by name. A minecart tile is exactly that case - `minecartTargets` is
 * `ride_minecart`'s family, the tile's own `Action` property publishes it as an `action_tile`, and one owner needs no
 * pairing at all. A kind nobody has seen yet reaches the same line with `exit=<kind>`.
 */
test("an exit mechanism with no pairing is answered with the action the snapshot shows it belongs to", () => {
  const cartTile = {
    location: "Mine",
    warps: [],
    doorTargets: [],
    minecartTargets: [{ targetId: "minecart_0000000000000001", x: 12, y: 4, networkId: "Default" }],
    fixedInteractionPoints: [{ x: 12, y: 4, kind: "action_tile", actionWord: "MinecartTransport" }],
  } as unknown as Partial<Snapshot>;

  assert.equal(
    refusalOf(compile("builder.enter_exit({ x: 12, y: 4 });", cartTile)),
    "plan_script_exit_belongs_to_another_action:12:4:map=Mine:exit=action_tile:use_action=ride_minecart",
    "the owner comes from the family row the snapshot published, so a mechanism no table in this compiler knows is " +
      "still answered instead of being reported as a map with no exits",
  );
});

/**
 * THE PAIRING IS READ AGAINST BOTH AUTHORITIES, so it cannot drift into a pointer at nothing.
 *
 * Each key is a word the WIRE accepts (`isFixedInteractionPointFact`, whose vocabulary the schema owns and the Mod
 * mirrors), and each value is an action the SURFACE publishes with the target family its ladder rows travel in. A
 * renamed kind or a retired action fails here by name instead of turning a refusal into a suggestion nobody can follow.
 */
test("every kind the ladder refusal pairs with an action is a wire kind whose owner is published", () => {
  const pairs = Object.entries(FIXED_INTERACTION_POINT_ACTION_IDS);
  assert.ok(
    pairs.length > 0,
    "a pairing with no members answers nothing, so this test would measure an empty population",
  );

  for (const [kind, actionId] of pairs) {
    assert.equal(
      isFixedInteractionPointFact({ x: 0, y: 0, kind, actionWord: null }),
      true,
      `${kind} must be a kind the wire publishes, or the refusal would quote a word no snapshot can carry`,
    );
    const owner = ACTIONS.find((action) => action.actionId === actionId);
    assert.ok(
      owner,
      `${actionId} must be a published plan action, or the refusal would name an action nobody can call`,
    );
    assert.notEqual(
      owner.targetFamily,
      null,
      `${actionId} must declare the family its ladder rows travel in, or no snapshot row could ever name it`,
    );
  }
});

/**
 * THE OTHER SIDE OF THAT DERIVATION: an action that moves her WITHIN the map does not make its tile an exit.
 *
 * `use_raft` publishes `raftTargets` at every adjacent water tile and moves her by `actor_position`, not
 * `actor_location` - so answering `enter_exit` at a water tile with "this is a way out, ask `use_raft`" would put a new
 * false statement where the old one was. The tile falls through to the old words, which are then true about it.
 */
test("a tile a movement action publishes within the map is not called an exit", () => {
  const waterTile = {
    location: "Farm",
    warps: [],
    doorTargets: [],
    raftTargets: [{ targetId: "raft_0000000000000001", x: 12, y: 4 }],
  } as unknown as Partial<Snapshot>;

  assert.equal(
    refusalOf(compile("builder.enter_exit({ x: 12, y: 4 });", waterTile)),
    "plan_script_door_not_on_this_map:12:4:map=Farm:warps=0:doors=0",
    "the raft's water tile is where `use_raft` ends, not where the map ends, so `enter_exit` still refuses and does " +
      "not name another action's tile as an exit",
  );
});

/**
 * The snapshot round99 actually stood in: `warps` and `doorTargets` measured empty, the two ladder rows in
 * `mineEntranceTargets`, and the map's own kind for each of them in `fixedInteractionPoints`.
 */
function mineFloor(): Partial<Snapshot> {
  return {
    location: "UndergroundMine1",
    warps: [],
    doorTargets: [],
    mineEntranceTargets: [
      { targetId: "mine_entrance_0000000000000010", x: 10, y: 3, kind: "exit" },
      { targetId: "mine_entrance_0000000000000008", x: 8, y: 9, kind: "descent" },
    ],
    fixedInteractionPoints: [
      { x: 10, y: 3, kind: "mine_ladder_up", actionWord: null },
      { x: 8, y: 9, kind: "mine_ladder_down", actionWord: null },
    ],
  } as Partial<Snapshot>;
}

/**
 * A REFUSED TRANSITION DOES NOT LEAVE THE REST OF HER SCRIPT STANDING, and `round93` paid a night to learn it.
 *
 * <p>
 * Measured 2026-11-22 (`round93`, `plan_463`): she stood in Town and wrote `enter_exit({x:64,y:14}); sleep();`. The
 * transition was refused by name - `(64,14)` is the FARMHOUSE's human door, spelled in the town's frame - and the `sleep`
 * was KEPT, because one refused call stops only itself. The plan that ran was `sleep()` ALONE, from Town: the night
 * answered `not_home` for 308 s and the engine's 2:00 AM pass-out ended the run. The compiler had submitted a plan nobody
 * wrote - hers had the walk home in it - which is the shape this rule exists to make impossible: a plan that loses its
 * precondition must not become a SMALLER plan.
 * </p>
 *
 * <p>
 * The premise is the MAP: `enter_exit` and `travel` move the actor to another one (`TRANSITION_SOURCE_PLAN_ACTION_IDS`),
 * so every call written after a refused one was written for a world this compile never read. The orphan is refused BY
 * NAME, in the same answer, with the call that orphaned it - and the calls written BEFORE the transition still run, which
 * is the falsifier beside this case.
 * </p>
 */
test("round93 plan_463: the sleep written after a refused enter_exit is refused with it, never kept alone", () => {
  const result = compile("builder.enter_exit({ x: 64, y: 14 });\nbuilder.sleep();", {
    location: "Town",
    warps: [],
    doorTargets: [],
  });

  assert.equal(
    refusalOf(result),
    "plan_script_door_not_on_this_map:64:14:map=Town:warps=0:doors=0",
    "the transition's own refusal is the first one, and it is what has to be corrected",
  );
  assert.equal(
    "program" in result,
    false,
    "nothing is dispatched: `sleep()` from Town is the step the refusal exists to stop, and it is not hers to run",
  );
  assert.deepEqual(
    rejectionsOf(result).map((call) => [call.call, call.actionId, call.reasonCode]),
    [
      [1, "enter_exit", "plan_script_door_not_on_this_map:64:14:map=Town:warps=0:doors=0"],
      [2, "sleep", "plan_script_orphaned_by_a_refused_predecessor:n02:sleep:n01:enter_exit"],
    ],
    "the orphan is refused with its predecessor by name and position, so the answer says which of her calls went",
  );
});

/**
 * THE OTHER READING: the orphan rule costs the orphan and no more, so a batch with good work in front of a bad transition
 * still runs that work. Without this, "refuse every later call" would be indistinguishable from "void the batch", and the
 * partial doctrine would have been traded away for the fix rather than kept beside it.
 */
test("the steps written BEFORE a refused transition still run, and only the orphan is dropped", () => {
  const result = compile(
    "builder.move_to_tile({ x: 3, y: 11 });\nbuilder.enter_exit({ x: 64, y: 14 });\nbuilder.sleep();",
    { location: "Town", warps: [], doorTargets: [] },
  );

  assert.equal(result.status, "partial", "the walk was her own step on this map and it compiled");
  assert.deepEqual(
    nodesOf(result).map((node) => node.actionId),
    ["move_to_tile"],
    "the walk runs; the transition and the sleep after it do not",
  );
  assert.deepEqual(accountOf(result).acceptedSteps, ["n01:move_to_tile@3,11"]);
  assert.deepEqual(accountOf(result).dropped, [
    "n02:enter_exit@64,14:plan_script_door_not_on_this_map:64:14:map=Town:warps=0:doors=0",
    "n03:sleep:plan_script_orphaned_by_a_refused_predecessor:n03:sleep:n02:enter_exit",
  ]);
});

/**
 * ROUND93'S SUBMITTED PROGRAMME, which is the one that ran: `sleep()` ALONE, from Town.
 *
 * <p>
 * The orphan rule above answers her SCRIPT - a call written after a refused transition went with it - and it cannot answer
 * this one at all, because there is nothing before the `sleep` to have been refused: her plan, as submitted, was one step
 * that the world had already said no to. Measured 2026-11-22 (`round93`, `plan_463`): that plan dispatched, the night
 * answered `not_home` for 308 s, and the engine's 2:00 AM pass-out ended the run.
 * </p>
 * <p>
 * The place is not this file's opinion: `sleep` declares `requires_place: home_indoors`, the predicate that decides it is
 * `SleepAndAdvanceDayLifecycle.HomeOf`, and the Mod publishes its verdict on the snapshot (`sleepAdmitsHere`). A plan that
 * never moves the body home is therefore refused before dispatch, and the refusal names the place and the predicate so the
 * correction is "write the walk home", not "try again".
 * </p>
 */
test("a bare `sleep()` from Town is refused, naming the place the plan never reaches", () => {
  const away = { location: "Town", sleepAdmitsHere: false };
  const result = compile("builder.sleep();", away);

  assert.equal(
    refusalOf(result),
    "plan_script_requires_a_place_the_plan_never_reaches:n01:home_indoors:expected_by=SleepAndAdvanceDayLifecycle.HomeOf",
    "the place and the predicate that would have answered for it, in the Mod's own words",
  );
  assert.equal(accountOf(result).dropped.length, 1, "her one call is dropped, not the plan silently kept");
  // THE OTHER SIDE OF THE SAME READING, which is what keeps this from being "refuse sleep": at home the call compiles
  // with no edge at all, because the place already holds and no step has to reach it.
  const home = compile("builder.sleep();", { location: "FarmHouse", sleepAdmitsHere: true });
  assert.equal(home.status, "compiled", "a place that already holds needs no step in the plan");
  assert.deepEqual(
    nodesOf(home).map((node) => node.dependsOn),
    [[]],
    "and nothing is consumed to reach it",
  );
  // AND THE THIRD ANSWER: no verdict published is the world NOT HAVING SPOKEN. Older Mod snapshots omit the field, and an
  // unread place must not become a refusal - the difference between "nobody said" and "the world said no".
  const unmeasured = compile("builder.sleep();", { location: "Town" });
  assert.equal(unmeasured.status, "compiled", "an unread place is silence, which is never a refusal");
});

/**
 * ROUND93'S OWN TWO CALLS, with the world's verdict published: either the door step is kept, or the `sleep` is refused
 * for the place it never reaches - and here the door is not on this map, so the refusal is the place.
 *
 * <p>
 * WHY THE PLACE ANSWERS BEFORE THE ORPHAN RULE. The orphan code names the predecessor, which here would send her to the
 * transition she already knows is wrong; what she has to fix is that nothing in her plan walks her home. The orphan rule
 * still answers every step whose dependency is the MAP the refused transition led to (see the tests above), and the pair of
 * this test with that one is the difference between a predecessor and a place: without a published verdict the same script
 * answers `plan_script_orphaned_by_a_refused_predecessor`, because silence is not a "no".
 * </p>
 */
test("round93 plan_463: with the place read as unmet, the sleep is refused for home_indoors, not for its predecessor", () => {
  const result = compile("builder.enter_exit({ x: 64, y: 14 });\nbuilder.sleep();", {
    location: "Town",
    warps: [],
    doorTargets: [],
    sleepAdmitsHere: false,
  });

  assert.deepEqual(
    rejectionsOf(result).map((call) => [call.call, call.actionId, call.reasonCode]),
    [
      [1, "enter_exit", "plan_script_door_not_on_this_map:64:14:map=Town:warps=0:doors=0"],
      [
        2,
        "sleep",
        "plan_script_requires_a_place_the_plan_never_reaches:n02:home_indoors:expected_by=SleepAndAdvanceDayLifecycle.HomeOf",
      ],
    ],
    "the door is refused for the tile it named and the sleep for the place her plan never reached",
  );
  assert.equal("program" in result, false, "nothing dispatches: the plan that ran at round93 was this one step");
});

/**
 * THE SUCCESS SIDE OF THE SAME EDGE: a door this map publishes compiles, and the `sleep` after it CONSUMES the door step
 * rather than merely following it.
 *
 * <p>
 * `dependsOn` is the difference between "wait for it" and "I cannot happen without it": a transition that fails at
 * runtime leaves the body on the map it started on, so the step written home-of-that-transition must be SKIPPED, not run
 * from where it is. `orderedAfter` would wait for the failure and run anyway - the 308 s again, in about two seconds.
 * </p>
 */
test("a sleep written after a transition that compiled depends on the transition's success", () => {
  const result = compile("builder.enter_exit({ x: 3, y: 12 });\nbuilder.sleep();", {
    location: "Farm",
    warps: [exitRow(3, 12, "FarmHouse")],
    sleepAdmitsHere: false,
  });

  assert.equal(result.status, "compiled", "the door is on this map, so nothing is refused");
  assert.deepEqual(
    nodesOf(result).map((node) => [node.actionId, node.dependsOn, node.orderedAfter ?? []]),
    [
      ["move_to_tile", [], []],
      ["enter_exit", [], ["auto_walk_01"]],
      ["sleep", ["n02"], []],
    ],
    "the walk, the door she wrote, and a sleep that cannot run if the door did not",
  );
});

/**
 * THE BOUNDARY, WHICH IS THE HALF THAT KEEPS THIS FROM BEING A CHAIN OF EVERYTHING: an action that does not consume the
 * moved actor stays independent and still runs.
 *
 * <p>
 * `chest_store` declares one `consumes` effect (the pack item it moves) and nothing about the body's place, so a plan that
 * walks home, stores something and sleeps is three sentences and the middle one owes nothing to the walk. The classes come
 * from the surface (`PublishedPlanAction.effects`), never from a list of ids here, so the next published action that
 * declares no `requires_place` is outside this rule without an edit - and `express_emote`, whose effect is
 * `actor_body_only`, is not a plan step at all (`EXPRESSION_ONLY_ACTION_IDS`).
 * </p>
 */
test("an action that consumes no moved actor keeps its independence beside the sleep that does", () => {
  const result = compile(
    "builder.enter_exit({ x: 3, y: 12 });\nbuilder.chest_store({ chestId: 'chest_01', expectedQualifiedItemId: '(O)24' });\nbuilder.sleep();",
    { location: "Farm", warps: [exitRow(3, 12, "FarmHouse")], sleepAdmitsHere: false },
  );

  assert.equal(result.status, "compiled");
  assert.deepEqual(
    nodesOf(result).map((node) => [node.actionId, node.dependsOn]),
    [
      ["move_to_tile", []],
      ["enter_exit", []],
      ["chest_store", []],
      ["sleep", ["n02"]],
    ],
    "the store owes nothing to the walk and is written with no edge; the sleep owes the door its success",
  );
  assert.deepEqual(
    accountOf(result).acceptedSteps,
    ["n01:enter_exit@3,12", "n02:chest_store", "n03:sleep"],
    "all three of her calls are steps of the plan, so nothing was dropped to keep the sleep honest",
  );
});

/**
 * THE COST OF THE RULE BEING DECLARATION-SHAPED RATHER THAN PRECISE: one dispatch, not a night.
 *
 * <p>
 * `moves_actor` says the body is put somewhere and never says where, so a walk WITHIN the map she stands on is a provider
 * like any other. Written in Town, `move_to_tile(5,5); sleep()` compiles with `sleep` depending on the walk, and when the
 * walk succeeds she is still in Town: the night answers `not_home` **in about two seconds** (that refusal was measured at
 * 308 s before the Mod began releasing it, which is the difference this test is named for). The alternative - deciding
 * which moves can reach which places - would be a second spelling of `HomeOf` in this file, and that predicate is the
 * Mod's.
 * </p>
 */
test("a walk within the map is a provider too, so the cost is one dispatch and an answer, not 308 s", () => {
  const result = compile("builder.move_to_tile({ x: 5, y: 5 });\nbuilder.sleep();", {
    location: "Town",
    sleepAdmitsHere: false,
  });

  assert.equal(
    result.status,
    "compiled",
    "a step that moves the body exists, so the place rule has a provider to name",
  );
  assert.deepEqual(
    nodesOf(result).map((node) => [node.actionId, node.dependsOn]),
    [
      ["move_to_tile", []],
      ["sleep", ["n01"]],
    ],
    "the sleep is written on the walk's success: if the walk failed it is skipped rather than run from Town",
  );
});

/**
 * The same rule over every published action, with its population DERIVED FROM THE SURFACE rather than written here.
 *
 * <p>
 * Two halves, from one reading of `action-surface.v1.json`: an action that declares a place THIS COMPILER CAN READ is
 * refused by that place's name when it is written alone in a world where the place does not hold, and an action that
 * declares none - or a place whose verdict nobody publishes - is never refused for a place at all. A hand-written list of
 * "the place actions" would agree with the artifact today and stop being true in the change that publishes the next one;
 * the print line says how many actions each half examined, and zero blocks.
 * </p>
 */
test("every step that declares a place this compiler can read is answered by that reading, and no other step is", () => {
  const planning = ACTIONS.filter((action) => !PLAN_FORM_ACTION_IDS.includes(action.actionId));
  // One reading of the compiler's own table rather than a second list of "the place actions" here: the population is
  // "declares `requires_place` AND the place has a published verdict", both read from declarations.
  const refusalOfAlone = (actionId: string): string | null => {
    const result = compile(builderCall(actionId), { location: "Town", sleepAdmitsHere: false });
    if (result.status === "compiled") return null;
    const placeRefusal = result.rejected.find((call) => call.reasonCode.startsWith("plan_script_requires_a_place_"));
    return placeRefusal === undefined ? null : placeRefusal.reasonCode;
  };
  const placeActions = planning.filter((action) =>
    action.effects.some((effect) => effect.class === "requires_place" && PLAN_PLACE_READINGS.has(effect.subject)),
  );
  const otherActions = planning.filter((action) => !placeActions.includes(action));
  const namedRefusal = (action: PublishedPlanAction): Readonly<{ place: string; expectedBy: string }> => {
    const declared = action.effects.find(
      (effect) => effect.class === "requires_place" && PLAN_PLACE_READINGS.has(effect.subject),
    );
    return Object.freeze({ place: declared!.subject, expectedBy: declared!.observedBy });
  };
  const unanswered = placeActions
    .map((action) => {
      const expected = namedRefusal(action);
      const reasonCode = refusalOfAlone(action.actionId);
      const code = `plan_script_requires_a_place_the_plan_never_reaches:n01:${expected.place}:expected_by=${expected.expectedBy}`;
      return reasonCode === code ? null : `${action.actionId}: ${String(reasonCode)} (expected ${code})`;
    })
    .filter((finding): finding is string => finding !== null);
  const refusedWithoutAPlace = otherActions
    .map((action) => [action.actionId, refusalOfAlone(action.actionId)] as const)
    .filter(([, reasonCode]) => reasonCode !== null)
    .map(([actionId, reasonCode]) => `${actionId}: ${String(reasonCode)}`);

  console.log(
    `place_rule: actions examined ${String(planning.length)} · declaring a readable place ${String(placeActions.length)} ` +
      `(${placeActions.map((action) => action.actionId).join(",")}) · declaring none ${String(otherActions.length)} · ` +
      `unanswered ${String(unanswered.length)} · refused without a place ${String(refusedWithoutAPlace.length)}`,
  );
  assert.ok(placeActions.length > 0, "blocked: no published action declares a place this compiler can read");
  assert.deepEqual(
    unanswered,
    [],
    "an action whose place is unmet and whose plan cannot reach it must be refused, by name",
  );
  assert.deepEqual(
    refusedWithoutAPlace,
    [],
    "a step that declares no readable place must stay independent: the rule is about the place, not about the plan",
  );
});

/**
 * The same rule from the success side, which is what keeps it about the REFUSAL and not about transitions in general: a
 * door this map publishes compiles, and the step after it is the step she wrote.
 */
test("a step written after a transition that COMPILED is untouched", () => {
  const result = compile("builder.enter_exit({ x: 3, y: 12 });\nbuilder.sleep();", {
    location: "Farm",
    warps: [exitRow(3, 12, "FarmHouse")],
  });

  assert.equal(result.status, "compiled", "nothing was refused, so nothing is orphaned");
  assert.deepEqual(
    nodesOf(result).map((node) => node.actionId),
    ["move_to_tile", "enter_exit", "sleep"],
    "the door she published, the walk the compiler wrote, and her own step after it",
  );
});

/**
 * THE PROPERTY `plan_463` IS ONE INSTANCE OF, MEASURED OVER A GENERATED POPULATION.
 *
 * <p>
 * A HAND-WRITTEN CASE FOR `[enter_exit, sleep]` MISSES THE ELEVENTH COMBINATION. The compiler's whole job is composition,
 * so what is asserted here is the rule and not three examples of it: for every prerequisite this compiler recognises, made
 * refused by every poison this gate can write, with EVERY published action written on either side of it, no step that was
 * written to need what the refused prerequisite would have produced may be SUBMITTED - it is refused with its
 * predecessor and named (`plan_script_orphaned_by_a_refused_predecessor:`), or the whole script is refused and nothing
 * dispatches. Never a smaller plan.
 * </p>
 *
 * <p>
 * TWO DEPENDENCIES, BOTH DERIVED FROM THE COMPILER'S OWN DECLARATIONS rather than from a table of action pairs here:
 * the MAP (`TRANSITION_SOURCE_PLAN_ACTION_IDS` - a step written after a transition was written for the map it leads to)
 * and the TILE (the `planWorldTileOf` consumer relation `dependsOn` is built from - a step on the tile a refused step was
 * to prepare). The map half is enumerated over the whole vocabulary; the tie half is enumerated over the families this
 * suite can publish a row for, and the population line says how many that was.
 * </p>
 *
 * <p>
 * WHAT A PAIRING HAS TO SURVIVE TO BE MEASURED, printed rather than assumed: the dependant must compile ALONE in the same
 * world, or the pairing cannot tell "refused because it was orphaned" from "refused anyway"; and each poison must really
 * refuse its prerequisite on this tree. Both exclusions are counted in the line, so a shrinking population is visible
 * instead of reading as a green run.
 * </p>
 */
test("a refused prerequisite never leaves its dependants in the plan: every generated pairing", () => {
  type Pairing = Readonly<{
    label: string;
    script: string;
    snapshot?: Partial<Snapshot>;
    /** The call written as the prerequisite. */
    pivotCall: number;
    /** The calls written to need what that prerequisite would have produced: none of them may be submitted. */
    dependantCalls: readonly number[];
    /** The calls written BEFORE the prerequisite, which must still run: the rule does not reach backwards. */
    mustRunCalls: readonly number[];
  }>;
  /** The walk every script opens with: a legal step on this map, at a tile no poison below names. */
  const earlier = "builder.move_to_tile({ x: 5, y: 5 });";
  const pairings: Pairing[] = [];
  const poisons: string[] = [];
  const unmeasured = new Set<string>();

  // THE MAP. Every transition the compiler declares, refused by every poison, against every published action.
  for (const pivotActionId of TRANSITION_SOURCE_PLAN_ACTION_IDS) {
    for (const poison of REFUSAL_POISONS) {
      const pivotCall = poison.call(pivotActionId);
      if (compile(pivotCall).status === "compiled") {
        unmeasured.add(`poison_does_not_refuse:${poison.name}:${pivotActionId}`);
        continue;
      }
      poisons.push(`${pivotActionId}.${poison.name}`);
      for (const dependant of ACTIONS) {
        const dependantCall = builderCall(dependant.actionId);
        if (compile(dependantCall).status !== "compiled") {
          unmeasured.add(`dependant_not_writable_alone:${dependant.actionId}`);
          continue;
        }
        for (const pivotPosition of ["first", "last"] as const)
          pairings.push({
            label: `map:${pivotActionId}:${poison.name}:${dependant.actionId}:pivot_${pivotPosition}`,
            script:
              pivotPosition === "first"
                ? [earlier, pivotCall, dependantCall].join("\n")
                : [earlier, dependantCall, pivotCall].join("\n"),
            pivotCall: pivotPosition === "first" ? 2 : 3,
            // WRITTEN AFTER THE PREREQUISITE MEANS IT NEEDS IT; WRITTEN BEFORE MEANS IT DOES NOT. The second ordering is
            // the falsifier that keeps the rule from reaching backwards, so its step must still run.
            dependantCalls: pivotPosition === "first" ? [3] : [],
            mustRunCalls: pivotPosition === "first" ? [1] : [1, 2],
          });
      }
    }
  }

  // THE TILE, over the family whose rows this suite can publish: `cropTargets` carries both readings of a crop tile (the
  // water state and the harvest state are one row), so ONE row on the tile is enough for a step to be writable alone while
  // the refused step names the same address. A second row on that tile was the split's shape and is not needed now.
  const TILE = Object.freeze({ x: 12, y: 12 });
  const tileWorld: Partial<Snapshot> = {
    cropTargets: [crop("crop_01", TILE.x, TILE.y)],
  };
  // THE PREREQUISITE IS REFUSED BY A NON-READING ARGUMENT on the SAME tile: `charge` is hers, not the snapshot's, so the
  // refusal happens with `x`/`y` already canonical - which is what makes the tile readable and the dependency real. (An
  // `expectedTargetId` could not do it: it is a READING, so a wrong one is replaced by the row's own before any check,
  // which is how the first version of this half measured nothing and printed `pairing_compiled`.)
  const tillHere = `builder.till_soil({ x: ${TILE.x}, y: ${TILE.y}, charge: "not_an_integer" });`;
  const waterHere = `builder.water_crop({ x: ${TILE.x}, y: ${TILE.y}, expectedTargetId: "crop_01", charge: 0 });`;
  pairings.push(
    {
      label: "tile:pivot_first",
      script: [earlier, tillHere, waterHere].join("\n"),
      snapshot: tileWorld,
      pivotCall: 2,
      dependantCalls: [3],
      mustRunCalls: [1],
    },
    {
      label: "tile:pivot_last",
      script: [earlier, waterHere, tillHere].join("\n"),
      snapshot: tileWorld,
      pivotCall: 3,
      dependantCalls: [],
      mustRunCalls: [1, 2],
    },
  );

  // ONE ASSERTION FOR ALL OF THEM.
  const submittedAnyway: string[] = [];
  let pivotsRefused = 0;
  for (const pairing of pairings) {
    const result = compile(pairing.script, pairing.snapshot);
    if (result.status === "compiled") {
      unmeasured.add(`pairing_compiled:${pairing.label}`);
      continue;
    }
    const dropped = new Set(result.dropped.map(accountPosition));
    // THIS PAIRING IS ONLY ABOUT A REFUSED PREREQUISITE. A script whose pivot COMPILED is a hole in the population - the
    // poison did not survive the rest of the script - so it is named rather than silently skipped.
    if (!dropped.has(pairing.pivotCall)) {
      unmeasured.add(`prerequisite_not_refused:${pairing.label}`);
      continue;
    }
    pivotsRefused += 1;
    const accepted = new Set(result.acceptedSteps.map(accountPosition));
    for (const call of pairing.dependantCalls)
      if (accepted.has(call))
        submittedAnyway.push(
          `${pairing.label}: n0${call} WAS SUBMITTED while its prerequisite n0${pairing.pivotCall} was refused - script ${JSON.stringify(pairing.script)}`,
        );
      else if (!dropped.has(call))
        submittedAnyway.push(
          `${pairing.label}: n0${call} depends on n0${pairing.pivotCall} and is neither run nor named: ${JSON.stringify(result.status === "refused" ? result.dropped : result.dropped)}`,
        );
    for (const call of pairing.mustRunCalls)
      if (!accepted.has(call))
        submittedAnyway.push(`${pairing.label}: n0${call} was written BEFORE the refused step and must still run`);
  }

  // THE POPULATION, PRINTED AND REFUSED AT ZERO: a property test that cannot say how many cases it examined is a test.
  console.log(
    `a_refused_prerequisite_takes_its_dependants: scripts generated ${String(pairings.length)} · ` +
      `prerequisites refused ${String(pivotsRefused)} · poisons ${poisons.join(",")} · ` +
      `unmeasured pairings ${String(unmeasured.size)}` +
      `${unmeasured.size === 0 ? "" : ` (${[...unmeasured].slice(0, 6).join(" | ")}${unmeasured.size > 6 ? " | ..." : ""})`} · ` +
      `orphans that would have been submitted ${String(submittedAnyway.length)}`,
  );
  assert.ok(pairings.length > 0, "blocked: this gate generated no script, so it agrees with itself");
  assert.ok(
    pivotsRefused > 0,
    "blocked: not one generated script refused its prerequisite, so the rule was never measured",
  );
  assert.ok(
    poisons.length >= TRANSITION_SOURCE_PLAN_ACTION_IDS.length,
    `blocked: every declared transition must be refused at least once, and poisons=${String(poisons.length)}`,
  );
  assert.deepEqual(submittedAnyway, [], "a plan that loses its precondition must not become a smaller plan");
});

/**
 * The ways this gate can make a call refused, each derived from the surface's OWN declaration of the arguments: a call
 * missing every argument it declares, and one whose first non-string argument carries a value its type refuses. A
 * transition is the pivot here, so a third poison is the ordinary call on a map that publishes no door - which the door
 * rule refuses without this gate writing it.
 */
const REFUSAL_POISONS: readonly Readonly<{ name: string; call: (actionId: string) => string }>[] = Object.freeze([
  Object.freeze({ name: "missing_every_argument", call: (actionId: string) => `builder.${actionId}({});` }),
  Object.freeze({
    name: "wrong_typed_argument",
    call: (actionId: string) => {
      const declared = surfaceArguments(actionId);
      const target = declared.find((argument) => argument.type !== "string") ?? declared[0];
      if (target === undefined) return `builder.${actionId}({});`;
      const supplied = declared.map(
        (argument) =>
          `${argument.name}: ${argument.name === target.name ? (argument.type === "integer" ? '"not_an_integer"' : "true") : probeValue(argument)}`,
      );
      return `builder.${actionId}({ ${supplied.join(", ")} });`;
    },
  }),
  Object.freeze({ name: "door_not_on_this_map", call: (actionId: string) => `builder.${actionId}({ x: 12, y: 12 });` }),
]);

/** The call position an account entry names: `n03` or `n03:<reasonCode>`. */
function accountPosition(entry: string): number {
  return Number(entry.slice(1, 3));
}

test("a plan with no transition is exactly the plan the script wrote", () => {
  const nodes = nodesOf(
    compile(WATER_BY_DOOR, {
      enabledActionIds: ["move_to_tile", "water_crop"],
      cropTargets: [crop("crop_01", 11, 10)],
    }),
  );
  assert.deepEqual(nodes, [
    {
      nodeId: "n01",
      actionId: "move_to_tile",
      arguments: { x: { type: "integer", canonicalValue: "11" }, y: { type: "integer", canonicalValue: "10" } },
      dependsOn: [],
      bindings: {},
    },
    {
      nodeId: "n02",
      actionId: "water_crop",
      arguments: {
        x: { type: "integer", canonicalValue: "11" },
        y: { type: "integer", canonicalValue: "10" },
        expectedTargetId: { type: "string", canonicalValue: "crop_01" },
        // The can's charge, declared by the surface: 0 is the one-tile tap.
        charge: { type: "integer", canonicalValue: "0" },
      },
      dependsOn: [],
      // The walk is not a producer: the watering waits for the body to be there, and a walk that failed is answered by
      // the watering's own refusal rather than by a skip.
      orderedAfter: ["n01"],
      bindings: {},
    },
  ]);
});

/**
 * ONE RULE, TWO READERS: the ordering requirement the Mod enforces, read on the Host side.
 *
 * `BodyProgramGraphRules.UnorderedClaimPairs` (`OpenBodyProgramJournalAuthority.cs` refuses a candidate that cannot be
 * ordered) refuses any candidate holding two nodes whose actions share a resource-claim key and which are not
 * transitively ordered by EITHER relation. The claims below are the Mod's own, read out of the published surface
 * artifact rather than written here, and the code asserted is the one the Mod's diagnostic carries:
 * `GameBuddy.Stardew.Core.Tests.BodyProgramControllerPumpTests.
 * AStepThatSharesTheActorWithANeighbourItDoesNotDependOnIsRefusedByTheModelItself` drives the real verifier with the
 * same three-step candidate and reads two `resource_conflict:` codes off it.
 */
test("the Host reads the ordering conflict the Mod refuses, in the Mod's own code", () => {
  const claimed = (actionId: string) => {
    const action = ACTIONS.find((candidate) => candidate.actionId === actionId);
    assert.ok(action, `${actionId} is on the published surface`);
    return action;
  };
  const walk = claimed("move_to_tile");
  const harvest = claimed("harvest_crop");
  // The claim that makes two steps of one actor an ordering question at all, taken from the surface and not assumed.
  assert.deepEqual(
    walk.resourceClaims
      .map((claim) => claim.key)
      .filter((key) => harvest.resourceClaims.some((other) => other.key === key)),
    ["embodied_actor"],
    "two steps share the actor claim, so the Mod requires one of them to be ordered against the other",
  );
  const step = (
    nodeId: string,
    actionId: string,
    dependsOn: readonly string[] = [],
    orderedAfter: readonly string[] = [],
  ) => ({ nodeId, actionId, dependsOn, orderedAfter });

  assert.deepEqual(
    planResourceConflictCodes([step("n001", walk.actionId), step("n002", harvest.actionId)], ACTIONS),
    [`resource_conflict:${harvest.actionId}`],
    "unordered, it is the code the Mod would answer",
  );
  // The inverse, in both directions: ONE edge is all the Mod asks for, whichever relation carries it.
  assert.deepEqual(
    planResourceConflictCodes([step("n001", walk.actionId), step("n002", harvest.actionId, ["n001"])], ACTIONS),
    [],
  );
  assert.deepEqual(
    planResourceConflictCodes([step("n001", walk.actionId, ["n002"]), step("n002", harvest.actionId)], ACTIONS),
    [],
  );
  // The ordering edge orders a pair exactly as the consumption edge does - which is what makes it legal to emit for two
  // steps that do not consume each other. Without it in this reader, every plan of a strip would be refused by the
  // compiler itself (`plan_resource_conflict:`) for the shape that stops the strip dying together.
  assert.deepEqual(
    planResourceConflictCodes([step("n001", walk.actionId), step("n002", harvest.actionId, [], ["n001"])], ACTIONS),
    [],
  );
  assert.deepEqual(
    planResourceConflictCodes([step("n001", walk.actionId, [], ["n002"]), step("n002", harvest.actionId)], ACTIONS),
    [],
  );
  // TRANSITIVE, not direct, and through BOTH relations: the Mod walks the edge closure, so a third step that reaches the
  // first through a consumption edge and an ordering edge is ordered without naming it.
  assert.deepEqual(
    planResourceConflictCodes(
      [
        step("n001", walk.actionId),
        step("n002", harvest.actionId, ["n001"]),
        step("n003", walk.actionId, [], ["n002"]),
      ],
      ACTIONS,
    ),
    [],
  );
  // And the shape the Mod was driven with, node for node: one step that consumes another, and a THIRD step that is
  // independent of both. The ordered pair is accepted and the two pairs the third one cannot be placed against are
  // refused - two codes, both naming that third step, which is what the real verifier answered.
  assert.deepEqual(
    planResourceConflictCodes(
      [step("n001", walk.actionId), step("n002", harvest.actionId, ["n001"]), step("n003", harvest.actionId)],
      ACTIONS,
    ),
    [`resource_conflict:${harvest.actionId}`, `resource_conflict:${harvest.actionId}`],
  );
});

test("the program a script produced passes the real Body Program validator", () => {
  const result = compile(WATER_BY_DOOR, {
    enabledActionIds: ["move_to_tile", "water_crop"],
    cropTargets: [crop("crop_01", 11, 10)],
  });
  const nodes = nodesOf(result);
  assert.equal(
    validateBodyProgramCandidateRequest({ programId: planProgramId("session_a", 11, nodes), nodes }),
    null,
    "the compiled program must be one the Mod accepts",
  );
});

test("the same script and snapshot compile to a byte-identical program and program id", () => {
  const overrides = { enabledActionIds: ["move_to_tile", "water_crop"], cropTargets: [crop("crop_01", 11, 10)] };
  const first = compile(WATER_BY_DOOR, overrides);
  const second = compile(WATER_BY_DOOR, overrides);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  if (first.status !== "compiled" || second.status !== "compiled") assert.fail("both compiles must produce a plan");
  assert.equal(
    planProgramId("session_a", 11, first.program.nodes),
    planProgramId("session_a", 11, second.program.nodes),
  );
  // A different plan over the same world is a DIFFERENT program: the id is content-addressed, so the second
  // plan cannot be answered as the first one's duplicate.
  assert.notEqual(
    planProgramId("session_a", 11, first.program.nodes),
    planProgramId(
      "session_a",
      11,
      nodesOf(compile(WATER_BY_DOOR, { ...overrides, cropTargets: [crop("crop_02", 13, 10)] })),
    ),
  );
});

test("a script that reaches outside its sandbox is refused by name, and nothing is compiled", () => {
  for (const [script, name] of [
    ["await builder.move_to_tile({ x: 1, y: 1 });", "await"],
    ['const fs = require("node:fs");', "require"],
    ["const now = Date.now();", "Date"],
    ["const pick = Math.random();", "Math.random"],
    ["setTimeout(() => {}, 10);", "setTimeout"],
    ['return fetch("http://127.0.0.1");', "fetch"],
    ["return process.env;", "process"],
  ] as const)
    assert.equal(refusalOf(compile(script)), `plan_script_uses_forbidden:${name}`);
});

/**
 * `Math` IS THE TEN PURE MEMBERS, AND EVERY OTHER `Math` IS STILL REFUSED BY NAME.
 *
 * <p>
 * THE RED CASE THIS ANSWERS, from one session's own record: a plan that compared two distances was refused as
 * `plan_script_uses_forbidden:Math`, her thinking read "Math is forbidden. Rewrite without Math", and the turn went on
 * subtraction and multiplication instead of on the work. A blanket refusal of an object whose ten members are total
 * functions of their arguments bought nothing the sandbox does not already give away.
 * </p>
 *
 * <p>
 * WHAT MAY NOT LOOSEN WITH IT is the other half: `Math.random` is the one member that would make a plan non-deterministic,
 * and a member the object does not carry must not be reachable by spelling it. The scan reads the SOURCE, so the refusal
 * arrives before anything runs and names the member the author wrote - `Math.random`, `Math.imul`, a bare `Math` or a
 * computed `Math[...]` - rather than the object it was reached from.
 * </p>
 */
test("a plan computes with Math's pure members, and every other member is still refused by name", () => {
  // THE POSITIVE, and it is the shape that was refused: a distance, used to order a published family.
  const sorted = compile(
    `
const here = snapshot.tile;
const byDistance = snapshot.cropTargets
  .map((row) => Math.sqrt(Math.pow(row.x - here.x, 2) + Math.pow(row.y - here.y, 2)))
  .sort((left, right) => left - right);
const nearest = Math.trunc(byDistance[0] ?? 0);
const usable = Math.max(1, Math.ceil(nearest));
const gap = Math.abs(usable - Math.round(byDistance.length));
const smaller = Math.min(usable, gap);
if (Math.sign(smaller) >= 0 && Math.floor(usable) >= 0)
  builder.water_crop({ x: 11, y: 10, expectedTargetId: "crop_01", charge: 0 });
`,
    { cropTargets: [crop("crop_01", 11, 10), crop("crop_02", 14, 12)], tile: { x: 10, y: 10 } },
  );
  assert.equal(
    sorted.status,
    "compiled",
    `a plan doing arithmetic is not refused: ${sorted.status === "refused" ? sorted.reasonCode : sorted.status}`,
  );
  assert.equal(nodesOf(sorted).length, 1, "and the work it planned is in the program");
  // THE NEGATIVE, one member at a time: the object the sandbox carries is the whole allow-list.
  for (const [script, name] of [
    ["const pick = Math.random();", "Math.random"],
    ["const seed = Math.imul(3, 4);", "Math.imul"],
    ["const now = Math.now();", "Math.now"],
    ["const shorthand = Math;", "Math"],
    ['const computed = Math["random"]();', "Math[...]"],
  ] as const)
    assert.equal(
      refusalOf(compile(script)),
      `plan_script_uses_forbidden:${name}`,
      `the refusal names the member the script reached: ${script}`,
    );
  // And the curated object is not the engine's: a fence that shipped `Math.random` inside it would pass the scan above.
  assert.deepEqual(Object.keys(PLAN_MATH).sort(), [
    "abs",
    "ceil",
    "floor",
    "max",
    "min",
    "pow",
    "round",
    "sign",
    "sqrt",
    "trunc",
  ]);
  assert.equal(
    "random" in PLAN_MATH,
    false,
    "the object the sandbox carries must not contain the one member the sandbox refuses",
  );
});

test("a plan is refused by name past the corruption bound, never truncated", () => {
  // The bound is 256, not 16. It is the READ-BACK corruption bound on a journal this product could have written, and it
  // was 16 - which is not a corruption bound at all: a 16-node plan is ordinary, so the writer's policy was being enforced
  // by the reader. A plan past this bound is refused by name rather than silently truncated, because a truncated plan would
  // be a companion that believes it did everything it wrote.
  const result = compile(
    `
for (let index = 0; index < ${MAX_PLAN_NODES + 1}; index++) builder.move_to_tile({ x: 10 + (index % 50), y: 10 });
`,
  );
  assert.equal(refusalOf(result), `plan_cap_exceeded:${MAX_PLAN_NODES + 1}`);
});

test("isFull() stops the script at the plan's node bound instead of being refused", () => {
  // `isFull` still exists - a script may legitimately want to stop - but it answers the node bound the receiver itself
  // enforces (256, the read-back corruption bound pinned by `plan-node-bound-agreement.test.ts`), so a batch that stops
  // here stops one node before a program the Mod would throw away. It answered 33 for one revision, the step count the
  // receiver's `too_many_edges` bound worked out to; that clause is gone, and this fixture states the bound that remains.
  // The tool description no longer shows the guard, so a model writing a batch does not learn to police itself: measured
  // 2026-10-31, 31 of 117 historical `plan_work` calls used it, because the only worked example in the description did.
  const nodes = nodesOf(
    compile(
      `
for (let index = 0; index < ${MAX_PLAN_NODES + 40}; index++) {
  if (builder.isFull()) break;
  builder.move_to_tile({ x: 10 + (index % 50), y: 10 });
}
`,
    ),
  );
  assert.equal(nodes.length, MAX_PLAN_NODES);
});

/**
 * `sleep` rebuilds the world, so it is the LAST node a plan can carry.
 *
 * It walks the actor to its own bed and then runs the save/warp/day-start lifecycle, which discards the world every
 * later node was compiled against. A node written after it is a step aimed at a snapshot that no longer describes the
 * farm, so the Mod could only refuse it at runtime - the builder refuses it at the call that wrote it instead, and
 * names both actions so the author sees which line was wrong.
 */
test("a node compiled after sleep is refused by name, at the call that wrote it", () => {
  const result = compile(`
builder.move_to_tile({ x: 12, y: 8 });
builder.sleep();
builder.cut_weeds({ x: 12, y: 8, slot: 0, expectedTargetId: "debris_01" });
`);
  // The refused step cannot exist in the plan - a node after `sleep` aims at a world that is gone - so it is the one
  // call that does not become a node, and the answer names it beside the two that compiled.
  assert.equal(result.status, "partial", "the walk and the sleep ran; the step after the reset could not");
  assert.equal(firstRefusalOf(result), "plan_script_action_after_world_reset:cut_weeds:sleep");
  assert.deepEqual(
    nodesOf(result).map((node) => node.actionId),
    ["move_to_tile", "sleep"],
    "the step written after the world reset is the one absent, and it is the last one she wrote",
  );
  assert.deepEqual(
    rejectionsOf(result).map((r) => [r.call, r.actionId, r.tile]),
    [[3, "cut_weeds", "12,8"]],
  );
  const dropped = accountOf(result).dropped;
  assert.deepEqual(dropped, ["n03:cut_weeds@12,8:plan_script_action_after_world_reset:cut_weeds:sleep"]);
  assert.deepEqual(
    accountOf(result).acceptedSteps,
    ["n01:move_to_tile@12,8", "n02:sleep"],
    "the walk and the sleep compiled",
  );
});

/**
 * ROUND42, the shape that cost the day: the rule is real, and the remedy is mechanical, so the compiler writes it.
 *
 * Measured live on day 6: four separate programs were refused
 * `plan_script_action_after_body_yield:shop_purchase:talk_to_npc:dismiss_first=dismiss_modal` - one per attempt at "talk
 * to the shopkeeper, then buy seeds" - and not one of them reached the purchase, so no seed was bought in any of those
 * turns. One published node, in one position nothing else competes for, is not a judgement call the author should have to
 * remember: it is a step of the program, and this compiler writes the program.
 */
test("a step after talk_to_npc gets the dismissal inserted, and the answer says where", () => {
  const result = compile(`
  builder.move_to_tile({ x: 12, y: 8 });
  builder.talk_to_npc({ x: 13, y: 8, expectedTargetId: "npc_pierre" });
  builder.shop_purchase({ expectedTargetId: "shop_pierre", expectedQualifiedItemId: "(O)472", quantity: 1 });
  `);
  const nodes = nodesOf(result);
  // Her steps, in her order, with nothing moved: the dismissal goes immediately after the dialogue that held the body and
  // immediately before the step that needs it.
  assert.deepEqual(
    nodes.map((node) => [node.nodeId, node.actionId]),
    [
      ["n01", "move_to_tile"],
      ["n02", "talk_to_npc"],
      ["auto_dismiss_03", "dismiss_modal"],
      ["n04", "shop_purchase"],
    ],
  );
  // The body was held, nothing was consumed: the dismissal waits for the dialogue and the purchase waits for the
  // dismissal - which is also what makes the pair legal for the Mod's ordering rule (every action claims `embodied_actor`).
  assert.deepEqual(
    nodes.map((node) => node.dependsOn),
    [[], [], [], []],
  );
  assert.deepEqual(
    nodes.map((node) => node.orderedAfter ?? []),
    [[], ["n01"], ["n02"], ["auto_dismiss_03"]],
  );
  assert.deepEqual(nodes[2]!.arguments, {}, "the compiler invents no argument the author did not choose");
  // The answer states that the program is not exactly the script, and where.
  assert.deepEqual(insertionsOf(result).inserted, ["inserted=dismiss_modal;before=n04"]);
  assert.equal(insertionsOf(result).count, 1);
  assert.deepEqual(
    insertedNodeIdsOf(result),
    ["auto_dismiss_03"],
    "the node id the compiler minted is published in full: a run's inserted-node reading joins node outcomes on it",
  );
  assert.deepEqual(accountOf(result).dropped, [], "nothing of hers was thrown away");
  assert.deepEqual(
    accountOf(result).acceptedSteps,
    ["n01:move_to_tile@12,8", "n02:talk_to_npc@13,8", "n03:shop_purchase"],
    "both of her steps are in the program - the third node is the purchase she wrote at call 3",
  );
  // And what the Mod receives is a request its own validator accepts.
  assert.equal(validateBodyProgramCandidateRequest({ programId: planProgramId("session_a", 11, nodes), nodes }), null);
});

test("a plan whose steps never hold the body gets no dismissal inserted", () => {
  const result = compile(`
  builder.move_to_tile({ x: 12, y: 8 });
  builder.water_crop({ x: 12, y: 8, expectedTargetId: "crop_01", charge: 0 });
  `);
  assert.deepEqual(
    nodesOf(result).map((node) => node.actionId),
    ["move_to_tile", "water_crop"],
  );
  assert.deepEqual(insertionsOf(result).inserted, []);
  assert.equal(insertionsOf(result).count, 0);
  assert.deepEqual(
    insertedNodeIdsOf(result),
    [],
    "an empty population is stated, not left to be inferred from an absent field",
  );
});

/**
 * THE PLAN `round44`'S SHAPE COMPILES TO, and the node id it carries.
 *
 * The live measurement this unit answers was `talk_to_npc` then a body action - the plan the compiler now repairs - and the
 * repair is a `dismiss_modal` node whose world may already have closed the box. The Host half of that fix is that the plan
 * compiles and that the inserted node is named exactly (see `round-verdict.mjs` `measureInsertedNodes`, which prices it,
 * and `ModalDismissActionTests.EveryModalFamilyMember_WithoutItsPrecondition_IsANoOpOrANamedRefusal_NeverAFailure`, which
 * requires the absent-modal world to resolve as the no-op).
 */
test("the talk-then-chop plan carries the compiler's dismissal, named by the node id a run can price", () => {
  const result = compile(`
  builder.talk_to_npc({ x: 13, y: 8, expectedTargetId: "npc_pierre" });
  builder.chop_tree({ x: 13, y: 8, slot: 0, expectedTargetId: "tree_01" });
  `);
  assert.deepEqual(
    nodesOf(result).map((node) => [node.nodeId, node.actionId]),
    [
      ["n01", "talk_to_npc"],
      ["auto_dismiss_02", "dismiss_modal"],
      ["n03", "chop_tree"],
    ],
    "her two steps, with the dismissal between them and nothing else moved",
  );
  assert.deepEqual(insertedNodeIdsOf(result), ["auto_dismiss_02"]);
  assert.deepEqual(insertionsOf(result).inserted, ["inserted=dismiss_modal;before=n03"]);
  assert.equal(
    validateBodyProgramCandidateRequest({
      programId: planProgramId("session_a", 11, nodesOf(result)),
      nodes: nodesOf(result),
    }),
    null,
    "the repaired program is still one the Mod's own validator accepts",
  );
});

/**
 * The author who already wrote the step keeps HER program: an insertion is a repair, never a policy.
 *
 * Both body-clearing actions, read from the declaration instead of re-listed here: whichever one she wrote, the compiler
 * must see that the body is already free and leave the node list alone.
 */
test("a body-clearing step the author wrote herself is not inserted twice", () => {
  assert.ok(MODAL_CLEARING_PLAN_ACTION_IDS.length > 0, "the clearing declaration names at least one action");
  for (const clearingActionId of MODAL_CLEARING_PLAN_ACTION_IDS) {
    const result = compile(`
    builder.talk_to_npc({ x: 13, y: 8, expectedTargetId: "npc_pierre" });
    ${builderCall(clearingActionId)}
    builder.move_to_tile({ x: 12, y: 8 });
    `);
    assert.deepEqual(
      nodesOf(result).map((node) => node.actionId),
      ["talk_to_npc", clearingActionId, "move_to_tile"],
      `${clearingActionId} already gives the body back, so no second dismissal is written after it`,
    );
    assert.deepEqual(insertionsOf(result).inserted, [], `${clearingActionId}: nothing was inserted`);
  }
});

/**
 * THE INSERTION IS A PROPERTY OF THE DECLARATION, NOT OF TWO ACTION IDS.
 *
 * Both halves read the product's own declarations and neither re-lists them: the yielding set is the exported declaration
 * `emitPlanNode` itself checks, and the population is every action the builder generates. The property is the pair rule -
 * a dismissal appears if and only if the step before it is in the yielding set - so an action that starts holding the body,
 * or stops, moves this gate instead of escaping it.
 *
 * The population is printed in every failure message and a zero population FAILS, because a check that examines nothing
 * agrees with itself.
 */
test("the dismissal is inserted for exactly the actions the declaration calls body-yielding", () => {
  assert.ok(BODY_YIELDING_PLAN_ACTION_IDS.length > 0, "the yielding declaration names at least one action");
  assert.ok(ACTIONS.length > 20, `the vocabulary is a real population, not ${ACTIONS.length} actions`);
  // The pair is written for every action, so the population stays whole. An action that rebuilds the world cannot be
  // followed by ANY step - that is the other rule, and it is measured as its own named refusal rather than skipped here,
  // because a skipped member would be a hole exactly where the two rules meet.
  const worldResetting = SURFACE.filter((action) => action.postcondition?.name === "day_advanced").map(
    (action) => action.actionId,
  );
  assert.ok(
    worldResetting.length > 0,
    "the surface still declares the day_advanced postcondition, so the pair has a hole to name",
  );
  const insertedFor: string[] = [];
  let refusedAsWorldReset = 0;
  for (const action of ACTIONS) {
    // THE MAP PUBLISHES THE DOOR A TRANSITION NAMES, because each action's own step has to COMPILE for this pair to be
    // about the dismissal at all. `enter_exit`/`travel` name (12,12), and a snapshot carrying no exit table refuses it by
    // name (`plan_script_door_not_on_this_map`) - after which the step after it is an orphan and the compile has no
    // program. Before this fixture published one, those two members were silently READ AS THEIR `move_to_tile`: the
    // answer was `partial` and its insertions were empty, so the gate agreed with itself about the two actions it never
    // measured.
    const result = compile(`${builderCall(action.actionId)}\nbuilder.move_to_tile({ x: 11, y: 10 });`, {
      warps: [exitRow(12, 12, "Town")],
    });
    if (worldResetting.includes(action.actionId)) {
      assert.equal(
        firstRefusalOf(result),
        `plan_script_action_after_world_reset:move_to_tile:${action.actionId}`,
        `${action.actionId} rebuilds the world, so no step may follow it - named here rather than dropped from the population`,
      );
      refusedAsWorldReset += 1;
      continue;
    }
    const insertions = insertionsOf(result).inserted;
    const dismissals = insertions.filter((entry) => entry.includes(`=${MODAL_CLEARING_PLAN_ACTION_IDS[0]};`));
    const yielding = BODY_YIELDING_PLAN_ACTION_IDS.includes(action.actionId);
    assert.equal(
      dismissals.length,
      yielding ? 1 : 0,
      `${action.actionId}: yielding=${yielding}, insertions=${JSON.stringify(insertions)} ` +
        `(examined ${insertedFor.length + 1} of ${ACTIONS.length} actions; ${insertedFor.length} of the ones before it inserted)`,
    );
    // THE POPULATION A RUN'S READING JOINS ON: exactly the nodes the compiler wrote, and only those - read from the
    // program the answer published, not from a list of insertion kinds. An author's node carries its own 1-based
    // position as its id (`planNodeId`), so any other id belongs to a node the compiler wrote: `talk_to_npc` writes a
    // dismissal and `travel` writes a walk. A transition yields no body and still has a node written for it, so "nothing
    // was inserted" is NOT what a non-yielding action means, and asserting it would have made the walk an author's node.
    const program = nodesOf(result);
    const claimed = insertedNodeIdsOf(result);
    assert.deepEqual(
      claimed,
      program.map((node) => node.nodeId).filter((nodeId, index) => nodeId !== `n${String(index + 1).padStart(2, "0")}`),
      `${action.actionId}: the ids the compiler claims are exactly the nodes it wrote`,
    );
    assert.equal(
      claimed.length,
      insertionsOf(result).count,
      `${action.actionId}: every insertion the answer states is one node id it names`,
    );
    if (!yielding) continue;
    insertedFor.push(action.actionId);
    assert.deepEqual(
      program.map((node) => node.actionId).slice(0, 2),
      [action.actionId, MODAL_CLEARING_PLAN_ACTION_IDS[0]],
      `${action.actionId} holds the body, so the dismissal stands between it and the next step`,
    );
    assert.equal(claimed.length, 1, `${action.actionId}: one dismissal, one inserted node id`);
    assert.equal(
      program.find((node) => node.nodeId === claimed[0])?.actionId,
      MODAL_CLEARING_PLAN_ACTION_IDS[0],
      `${action.actionId}: the id the compiler claims is the node the compiler wrote`,
    );
  }
  assert.ok(insertedFor.length > 0, "the population of insertions was not empty");
  assert.equal(
    refusedAsWorldReset,
    worldResetting.length,
    `every world-resetting action was measured by its own refusal (${refusedAsWorldReset} of ${worldResetting.length})`,
  );
});

/**
 * THE REFUSAL SURVIVES FOR THE ONE THING THIS COMPILER CANNOT FIX, and keeps its name.
 *
 * When the vocabulary it was handed publishes no body-clearing action, there is nothing to insert: a node naming an id the
 * attached Mod does not advertise would be refused by the wire with a code that names nothing the author can add. Then she
 * is told exactly what she was told before.
 */
test("with no published dismissal to write, the refusal keeps its name", () => {
  const withoutDismissal = ACTIONS.filter((action) => action.actionId !== MODAL_CLEARING_PLAN_ACTION_IDS[0]);
  const result = compilePlanScript(
    {
      script:
        'builder.talk_to_npc({ x: 13, y: 8, expectedTargetId: "npc_pierre" });\n' +
        "builder.move_to_tile({ x: 12, y: 8 });",
    },
    { snapshot: snapshot(), actions: withoutDismissal },
  );
  assert.deepEqual(
    rejectionsOf(result).map((r) => [r.call, r.actionId, r.tile]),
    [[2, "move_to_tile", "12,8"]],
  );
  assert.equal(
    firstRefusalOf(result),
    `plan_script_action_after_body_yield:move_to_tile:talk_to_npc:dismiss_first=${MODAL_CLEARING_PLAN_ACTION_IDS[0]}`,
    "the code is the refusal's own, unchanged: the compiler cannot write a dismissal the surface does not publish",
  );
  assert.deepEqual(
    accountOf(result).acceptedSteps,
    ["n01:talk_to_npc@13,8"],
    "the dialogue she wrote compiled; the step after it broke",
  );
});

/**
 * NO PAIR IS A DEAD END: every body-yielding action followed by every other action either compiles, or is refused with a
 * remedy that this same compiler accepts when the remedy is applied mechanically.
 *
 * <p>
 * This is the assertion the round42 run paid for. A refusal is a PROMISE - "write this step and the program runs" - and a
 * promise the compiler does not honour costs a turn in which nothing happens, which is how four programs died on
 * `talk_to_npc` + `shop_purchase` without buying a seed. The remedy is applied the only mechanical way it can be: the
 * action id the refusal names, inserted between the two steps. A pair whose remedy does not compile is a dead end and is
 * listed by name.
 * </p>
 * <p>
 * A PAIR THE COMPILER COULD NOT MEASURE FAILS HERE, BY NAME. This gate used to retry a `plan_script_timeout` itself and
 * file the pair as "not measured", which is how a 50 ms wall-clock window turned machine load into a green gate with a
 * quiet bucket beside it. The re-measurement belongs to the compiler now (`PLAN_SCRIPT_BUDGET_MS`: a measurement window
 * and a larger re-measurement), so an expiry that survives it is a finding about the compiler rather than about the box
 * this ran on - and it is reported as the pairs it stopped, not as a count nobody reads.
 * </p>
 */
test("every body-yielding pair either compiles or names a remedy that fixes it", () => {
  assert.ok(BODY_YIELDING_PLAN_ACTION_IDS.length > 0, "the yielding declaration names at least one action");
  const pairs = BODY_YIELDING_PLAN_ACTION_IDS.flatMap((yieldingId) =>
    ACTIONS.filter((action) => action.actionId !== yieldingId).map((action) => [yieldingId, action.actionId] as const),
  );
  assert.ok(pairs.length > 20, `the pair population is a real population, not ${pairs.length} pairs`);
  const expiredCode = (result: CompiledPlan): string | null =>
    result.status === "refused" && result.reasonCode.startsWith("plan_script_timeout") ? result.reasonCode : null;
  // THE WORLD THESE PLAIN VALUES NEED. `probeValue` writes `12` for every integer argument, so a pair that names a door
  // names `(12,12)`; a snapshot that publishes no exit there would make every `*->enter_exit` pair a dead end for a
  // reason that is about this fixture rather than about the pair. One published exit, and nothing else.
  const pairWorld = { warps: [exitRow(12, 12, "Town")], doorTargets: [] };
  const deadEnds: string[] = [];
  const notMeasured: string[] = [];
  let asWritten = 0;
  let repaired = 0;
  for (const [yieldingId, dependentId] of pairs) {
    const pair = compile(`${builderCall(yieldingId)}\n${builderCall(dependentId)}`, pairWorld);
    const pairExpired = expiredCode(pair);
    if (pairExpired !== null) {
      notMeasured.push(`${yieldingId}->${dependentId}: ${pairExpired}`);
      continue;
    }
    if (pair.status === "compiled") {
      asWritten += 1;
      continue;
    }
    const named = /dismiss_first=([a-z0-9_]+)/u.exec(pair.reasonCode)?.[1];
    if (named === undefined) {
      deadEnds.push(`${yieldingId}->${dependentId}: refused with no remedy (${pair.reasonCode})`);
      continue;
    }
    const remedy = compile(`${builderCall(yieldingId)}\n${builderCall(named)}\n${builderCall(dependentId)}`, pairWorld);
    const remedyExpired = expiredCode(remedy);
    if (remedyExpired !== null) {
      notMeasured.push(`${yieldingId}->${dependentId}:${named}: ${remedyExpired}`);
      continue;
    }
    if (remedy.status !== "compiled") {
      deadEnds.push(`${yieldingId}->${dependentId}: remedy ${named} does not compile (${remedy.reasonCode})`);
      continue;
    }
    repaired += 1;
  }
  const population = `${pairs.length} pairs (${asWritten} compiled as written, ${repaired} only after the named remedy)`;
  assert.deepEqual(
    notMeasured,
    [],
    `${notMeasured.length} pairs outlived every compile window of ${population}:\n${notMeasured.join("\n")}`,
  );
  assert.deepEqual(deadEnds, [], `${deadEnds.length} dead ends of ${population}:\n${deadEnds.join("\n")}`);
});

/**
 * THE HOST'S MODAL SET IS A PROJECTION OF A MOD DECLARATION THAT IS NOT ON THE WIRE, so the two are compared here.
 *
 * A projection narrower than its authority is a plan that needs the missing member and is refused with no legal remedy; a
 * projection wider is a plan that skips a dismissal the body needed. Neither is visible from inside the Host, and the wire
 * carries no handler group (`ActionRegistrationDescriptor`), so the Mod's side is read from its own source:
 * `FarmhandActionCatalog.ModalResolvingActionIds` is `Registrations.Where(r => r.HandlerGroup ==
 * FarmhandActionHandlerGroup.Modal)` (`FarmhandActionDefinitions.cs:746-762`), and a member is one `E(<id>, <family>,
 * FarmhandActionHandlerGroup.Modal, ...)` registration. A member present on one side only is drift, named with the side it
 * is on. The regex spells its quotation marks as `\x22` so this block needs no escaping of its own.
 *
 * Both populations are asserted non-empty BEFORE the comparison: two empty sets agree with themselves. The first member is
 * also asserted to declare no argument, because that member is the one the compiler WRITES on the author's behalf.
 */
test(`the host's modal-clearing projection does not drift from the Mod's declaration`, () => {
  const modMembers = [
    ...MOD_LIFECYCLE_WIRE.matchAll(
      /\bE\(\s*\x22([a-z][a-z0-9_]+)\x22\s*,\s*\x22[a-z][a-z0-9_]+\x22\s*,\s*FarmhandActionHandlerGroup\.Modal\s*,/gu,
    ),
  ].map((match) => match[1]!);
  assert.ok(modMembers.length > 0, `the Mod's Modal handler group names at least one registration`);
  const hostMembers = [...MODAL_CLEARING_PLAN_ACTION_IDS];
  assert.ok(hostMembers.length > 0, `the Host projection names at least one action`);
  const drift: string[] = [];
  for (const actionId of modMembers)
    if (!hostMembers.includes(actionId)) drift.push(`modal_clearing_set_drift:${actionId}:mod`);
  for (const actionId of hostMembers)
    if (!modMembers.includes(actionId)) drift.push(`modal_clearing_set_drift:${actionId}:host`);
  assert.deepEqual(
    drift,
    [],
    `${drift.length} drifting member(s) between the Mod's declaration (${modMembers.join(`,`)}) and the Host projection ` +
      `(${hostMembers.join(`, `)}):\n${drift.join(`\n`)}`,
  );
  // The member the compiler writes is the FIRST one, so its declaration must be one the compiler can write: no argument.
  assert.deepEqual(
    surfaceArguments(MODAL_CLEARING_PLAN_ACTION_IDS[0]!),
    [],
    `${MODAL_CLEARING_PLAN_ACTION_IDS[0]} is the member the compiler writes, so it must declare no argument`,
  );
});

test("a modal-clearing step is what makes a continuation legal after talk_to_npc", () => {
  // The primitive was never missing: `dismiss_modal` closes an informational DialogueBox
  // (`farmhandexecutioncontroller.modalactions.cs:129-131`). So "talk, then carry on" has a correct shape, and the plan rule
  // must admit it while still refusing a plan that would silently fail.
  const ending = nodesOf(
    compile(`
  builder.move_to_tile({ x: 12, y: 8 });
  builder.talk_to_npc({ x: 13, y: 8, expectedTargetId: "npc_abigail" });
  builder.dismiss_modal();
  builder.move_to_tile({ x: 14, y: 8 });
  `),
  );
  assert.deepEqual(
    ending.map((node) => node.actionId),
    ["move_to_tile", "talk_to_npc", "dismiss_modal", "move_to_tile"],
  );
});

test("talk_to_npc as the last node still compiles", () => {
  const ending = nodesOf(
    compile(`
  builder.move_to_tile({ x: 12, y: 8 });
  builder.talk_to_npc({ x: 13, y: 8, expectedTargetId: "npc_abigail" });
  `),
  );
  assert.deepEqual(
    ending.map((node) => node.actionId),
    ["move_to_tile", "talk_to_npc"],
  );
});

test("sleep as the last node still compiles, and a menu-closing step is not terminal", () => {
  const ending = nodesOf(
    compile(`
builder.move_to_tile({ x: 12, y: 8 });
builder.sleep();
`),
  );
  assert.deepEqual(
    ending.map((node) => node.actionId),
    ["move_to_tile", "sleep"],
  );
  // Closing a menu changes nothing about the world, so watering a crop afterwards is a legal sequence and stays one.
  const afterMenu = nodesOf(
    compile(`
builder.dismiss_modal();
builder.water_crop({ x: 12, y: 8, expectedTargetId: "crop_01", charge: 0 });
`),
  );
  assert.deepEqual(
    afterMenu.map((node) => node.actionId),
    ["dismiss_modal", "water_crop"],
  );
});

/**
 * The terminal set is hand-declared because the surface publishes no "this rebuilds the world" property, so this test
 * keeps the rule honest against the one catalog fact that does exist: the `day_advanced` postcondition.
 *
 * It asks the compiler, not the list, so the assertion survives the set becoming derived: every surface action
 * declaring `day_advanced` must be refused as the step before another one, by the same named code. A second such
 * action fails HERE by name instead of silently escaping the rule.
 */
test("every action the surface declares day_advanced refuses a step written after it", () => {
  const dayAdvanced = SURFACE.filter((action) => action.postcondition?.name === "day_advanced").map(
    (action) => action.actionId,
  );
  assert.ok(dayAdvanced.length > 0, "the surface still declares the day_advanced postcondition");
  for (const actionId of dayAdvanced) {
    const result = compile(`builder.${actionId}();\nbuilder.move_to_tile({ x: 11, y: 10 });`);
    assert.equal(
      firstRefusalOf(result),
      `plan_script_action_after_world_reset:move_to_tile:${actionId}`,
      `${actionId} declares day_advanced, so a plan may not write a node after it`,
    );
    assert.deepEqual(
      accountOf(result).acceptedSteps,
      [`n01:${actionId}`],
      `${actionId} is the step that compiled, and the walk after it is the one that did not`,
    );
  }
});

test("a builder method generated from the published surface rejects a wrong, missing or non-canonical argument", () => {
  // `move_to_tile` declares x, y and the two optional clearance arguments the walk carries since the Task-4 wiring. Every
  // one of these is the mistake a script actually makes, and every answer names the argument, what it must be and where the
  // value is published - see the argument-surface gates below.
  assert.equal(
    refusalOf(compile("builder.move_to_tile({ x: 10, y: 10, expectedTargetId: 'nope' });")),
    "plan_script_unknown_argument:move_to_tile.expectedTargetId:allowed:x,y,clearPathWeeds,maxPathClears,clearPathKinds:declared_by:ride_minecart,select_mine_elevator_floor,mount_transport:resend_without:expectedTargetId",
  );
  assert.equal(
    refusalOf(compile("builder.move_to_tile({ x: 10 });")),
    "plan_script_missing_argument:move_to_tile.y:integer[whole]:snapshot.tile.y",
  );
  assert.equal(
    refusalOf(compile("builder.move_to_tile({ x: '10', y: 10 });")),
    "plan_script_argument_not_canonical:move_to_tile.x:integer[whole]:snapshot.tile.x:got:string(10)",
  );
  // A real action that the Mod declares read-only has no method at all, and the refusal names it: a plan is made of
  // executions, and an observation is not a step the Mod can run.
  assert.equal(refusalOf(compile("builder.observe_scene({});")), "plan_script_unknown_action:observe_scene");
});

/**

/**
 * The snapshot the argument-surface gates hand the compiler: one live row per family, carrying the field names each
 * family really publishes (`cropTargets` carries `qualifiedHarvestItemId` on a harvest row, not `qualifiedItemId`).
 */
const SOURCE_SNAPSHOT: Partial<Snapshot> = {
  currentTool: "(T)WateringCan",
  currentToolSlot: 0,
  currentToolSlotItem: "(T)WateringCan",
  toolSlots: [{ slot: 0, label: "(T)WateringCan", upgradeLevel: 0, category: "watering_can" }],
  cropTargets: [
    // The FIRST row is the one `snapshotPublishes` resolves a provenance path against, so it carries every field the plan
    // builder may name as a source - the water row and the harvest row are the same record now, and a fixture whose head
    // row lacked `qualifiedHarvestItemId` would make a real provenance path look unresolvable.
    {
      targetId: "crop_01",
      x: 11,
      y: 10,
      cropId: "spring_onion",
      qualifiedHarvestItemId: "(O)24",
      displayName: "Parsnip",
      regrowsAfterHarvest: false,
    },
    {
      targetId: "harvest_01",
      x: 14,
      y: 10,
      cropId: "spring_onion",
      qualifiedHarvestItemId: "(O)24",
      displayName: "Parsnip",
      regrowsAfterHarvest: false,
    },
  ],
  itemTargets: [
    {
      targetId: "forage_01",
      x: 12,
      y: 10,
      kind: "forage",
      qualifiedItemId: "(O)22",
      displayName: "Daffodil",
      stack: 1,
    },
    { targetId: "item_01", x: 13, y: 10, kind: "item", qualifiedItemId: "(O)390", displayName: "Stone", stack: 1 },
  ],
  seedTargets: [
    { targetId: "seed_01", slot: 2, x: 15, y: 10, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds" },
  ],
  debrisTargets: [debris("debris_01", 3, "pickaxe")],
  chests: [
    {
      chestId: "chest_0123456789abcdef",
      x: 9,
      y: 10,
      displayName: "Chest",
      isFridge: false,
      items: [{ slot: 0, qualifiedItemId: "(O)388", displayName: "Wood", stack: 40 }],
    },
  ],
  pendingLevelUpChoices: [
    {
      skill: 0,
      level: 5,
      leftId: 20,
      leftTitle: "Rancher",
      leftDescription: "ranch",
      rightId: 21,
      rightTitle: "Tiller",
      rightDescription: "crops",
    },
  ],
  warps: [{ sourceX: 3, sourceY: 12, targetLocation: "Town", targetX: 40, targetY: 12, accessible: true }],
};

type DeclaredArgument = Readonly<{ name: string; type: string; enum?: readonly string[] }>;

/** A literal of the declared KIND, so a call reaches the check under test instead of failing earlier. */
function sampleLiteral(declaration: DeclaredArgument): string {
  if (declaration.type === "integer") return "1";
  if (declaration.type === "boolean") return "true";
  if (declaration.type === "destination_selector") return "{ kind: 'label', label: 'Mine' }";
  return `'${declaration.enum?.[0] ?? "sample_text"}'`;
}

/** A value of a DIFFERENT kind than the declaration asks for: what a wrong-typed script passes, and what the answer says. */
function wrongKindLiteral(declaration: DeclaredArgument): Readonly<{ literal: string; received: string }> {
  if (declaration.type === "integer") return { literal: "'not_a_number'", received: "string(not_a_number)" };
  if (declaration.type === "boolean") return { literal: "'yes'", received: "string(yes)" };
  if (declaration.type === "destination_selector") return { literal: "'Bus Stop'", received: "string(Bus Stop)" };
  return { literal: "42", received: "number(42)" };
}

/**
 * `builder.<actionId>({ ... })` for one published action, with what this test chooses to omit, override or add - and the
 * binding the surface demands, with one sampled value per property it lists.
 */
function callScript(
  action: PublishedPlanAction,
  options: Readonly<{
    omit?: readonly string[];
    values?: Readonly<Record<string, string>>;
    add?: Readonly<Record<string, string>>;
  }> = {},
): string {
  const omit = options.omit ?? [];
  const parts: string[] = [];
  for (const argument of action.arguments)
    if (!omit.includes(argument.name))
      parts.push(`${argument.name}: ${options.values?.[argument.name] ?? sampleLiteral(argument)}`);
  for (const [name, literal] of Object.entries(options.add ?? {})) parts.push(`${name}: ${literal}`);
  return `builder.${action.actionId}({ ${parts.join(", ")} });`;
}

/** Whether a `snapshot.<family>[].<field>` path an answer names really resolves in the snapshot the script was handed. */
function snapshotPublishes(source: unknown, path: string): boolean {
  const segments = path.split(".");
  if (segments[0] !== "snapshot") return false;
  let current: unknown = source;
  for (const segment of segments.slice(1)) {
    const rows = segment.endsWith("[]");
    const key = rows ? segment.slice(0, -2) : segment;
    if (typeof current !== "object" || current === null) return false;
    const holder = current as Record<string, unknown>;
    if (!Object.hasOwn(holder, key)) return false;
    current = holder[key];
    if (!rows) continue;
    if (!Array.isArray(current)) return false;
    const first = current.find((entry) => typeof entry === "object" && entry !== null);
    if (first === undefined) return false;
    current = first;
  }
  return true;
}

/** The two halves of an answer that are not the reason code's family or its argument: what, and where from. */
function answerOf(code: string, prefix: string): Readonly<{ expects: string; from: string }> {
  if (!code.startsWith(prefix)) throw new Error(`expected ${prefix}..., received ${code}`);
  const rest = code.slice(prefix.length);
  const at = rest.lastIndexOf(":");
  if (at <= 0) throw new Error(`${code} carries no "what it must be" and "where from" pair`);
  return { expects: rest.slice(0, at), from: rest.slice(at + 1) };
}

/** The three source kinds an answer may name when the value is not a path into the snapshot. */
const NAMED_SOURCES = Object.freeze(["observe_scene", "find_destination", "not_in_snapshot"]);

/**
 * THE TILE CLAIMS A READING'S OMISSION MAY BE ANSWERED WITH, one name per claim, because they are different facts:
 *
 *   `..._target_not_in_the_submitted_snapshot` - INSIDE the window, the family measured her tile and lists nothing;
 *   `..._target_outside_the_read` - OUTSIDE it, and nothing this session read names the tile;
 *   `..._reading_outside_the_submitted_snapshot` - the read names the tile, but this action's value has to be copied
 *     out of a snapshot that does not reach it and the Mod does not mint it at execution.
 *
 * A call naming a tile the snapshot cannot speak about is answered about the TILE rather than about the argument she
 * omitted - the order the snapshot claim has always had here - so every gate below that asks "what did her omission
 * earn" has to recognise all three, and none of them may be folded into another.
 */
const TARGET_TILE_CLAIM =
  /^plan_script_(?:target_not_in_the_submitted_snapshot|target_outside_the_read|reading_outside_the_submitted_snapshot):[A-Za-z._]+:[^:]+/u;

/**
 * The gate the measured refusals asked for: for EVERY action whose surface declares an argument, omitting that argument
 * must answer with the argument, what it must be, and where the value is published - and that source must be a path the
 * snapshot really resolves, or one of the two read-only answers / the explicit "the snapshot does not carry it".
 */
test("every declared argument, omitted, is refused with what it must be and where the value is published", () => {
  const withArguments = ACTIONS.filter((action) => action.arguments.length > 0);
  assert.ok(withArguments.length > 50, "the surface declares arguments on most of its actions");
  const faults: string[] = [];
  for (const action of withArguments)
    for (const argument of action.arguments) {
      const subject = `${action.actionId}.${argument.name}`;
      const result = compile(callScript(action, { omit: [argument.name] }), { ...SOURCE_SNAPSHOT });
      const code = result.status === "compiled" ? "accepted" : result.reasonCode;
      const prefix = `plan_script_missing_argument:${subject}:`;
      // AN ARGUMENT THE BODY ANSWERS IS NOT THE CALLER'S. `resolvedAtExecution` is the Mod's own declaration that the
      // execution body reads this value off the live target, so a plan that omits it is complete - and a plan that is
      // REFUSED for it is the regression (the scythe merge made `harvest_crop.expectedQualifiedItemId` resolved, and the
      // refusal it used to earn is what these cases pinned).
      if (!argument.required) {
        if (code !== "accepted")
          faults.push(`${subject}: the body resolves this at execution, so an omission is complete, received ${code}`);
        continue;
      }
      // A READING IS NOT HERS TO WRITE, so an omission of one has three legal answers and the first is the best: the row
      // answered it (`accepted`), the family is published and holds no such row (the refusal that names both), or the
      // family is not published at all and the snapshot cannot answer - which is the missing-argument answer below.
      if (!code.startsWith(prefix)) {
        if (PLAN_SNAPSHOT_READINGS.has(argument.name) && (code === "accepted" || TARGET_TILE_CLAIM.test(code)))
          continue;
        faults.push(`${subject}: expected ${prefix}..., received ${code}`);
        continue;
      }
      const answer = answerOf(code, prefix);
      // (b) what was expected: the declared type, and every value of a declared closed set.
      if (!answer.expects.includes(argument.type) && argument.type !== "destination_selector")
        faults.push(`${subject}: ${answer.expects} does not name the declared type ${argument.type}`);
      if (argument.type === "destination_selector" && !answer.expects.includes("destination_selector"))
        faults.push(`${subject}: ${answer.expects} does not name the destination selector`);
      for (const value of argument.enum ?? [])
        if (!answer.expects.includes(value))
          faults.push(`${subject}: ${answer.expects} does not name the declared value ${value}`);
      // (c) where the value comes from: a path the snapshot resolves, or the explicit non-snapshot answer.
      if (!(NAMED_SOURCES.includes(answer.from) || snapshotPublishes(snapshot(SOURCE_SNAPSHOT), answer.from)))
        faults.push(`${subject}: ${answer.from} is neither a resolvable snapshot path nor a named source`);
    }
  assert.deepEqual(faults, [], faults.join("\n"));
});

/**
 * The same population against a snapshot that publishes almost nothing: the answer must still say where the value is,
 * and a path it names must still resolve. A refusal that invents `snapshot.something` on a sparse world would be worse
 * than one that says nothing, because it is the answer a model acts on.
 */
test("a sparse snapshot changes the source, never the shape of the answer", () => {
  const sparse = snapshot();
  const faults: string[] = [];
  for (const action of ACTIONS.filter((candidate) => candidate.arguments.length > 0))
    for (const argument of action.arguments) {
      const result = compilePlanScript(
        { script: callScript(action, { omit: [argument.name] }) },
        { snapshot: sparse, actions: ACTIONS },
      );
      const code = result.status === "compiled" ? "accepted" : result.reasonCode;
      const prefix = `plan_script_missing_argument:${action.actionId}.${argument.name}:`;
      if (!argument.required) {
        if (code !== "accepted")
          faults.push(
            `${action.actionId}.${argument.name}: resolved at execution, so an omission is complete, received ${code}`,
          );
        continue;
      }
      if (!code.startsWith(prefix)) {
        if (PLAN_SNAPSHOT_READINGS.has(argument.name) && (code === "accepted" || TARGET_TILE_CLAIM.test(code)))
          continue;
        faults.push(`${action.actionId}.${argument.name}: ${code}`);
        continue;
      }
      const { from } = answerOf(code, prefix);
      if (!(NAMED_SOURCES.includes(from) || snapshotPublishes(sparse, from)))
        faults.push(`${action.actionId}.${argument.name}: ${from} does not resolve on a sparse snapshot`);
    }
  assert.deepEqual(faults, [], faults.join("\n"));
});

/**
 * The two measured item-id refusals, asserted exactly: `pickup_item`'s row publishes `qualifiedItemId`, and
 * `harvest_crop`'s publishes `qualifiedHarvestItemId`. The second is why the field is DERIVED rather than looked up by
 * name - a refusal that could only repeat the argument would leave the model to guess a name it cannot see.
 */
test("the measured item-id refusals point at the row field that actually carries the value", () => {
  assert.equal(
    refusalOf(compile("builder.pickup_item({ x: 13, y: 10, expectedTargetId: 'item_01' });", { ...SOURCE_SNAPSHOT })),
    "plan_script_missing_argument:pickup_item.expectedQualifiedItemId:string:snapshot.itemTargets[].qualifiedItemId",
  );
  // AND THE HALF THAT MOVED: a crop's item id is resolved at execution since `scythe_crop` retired into `harvest_crop`
  // (a dead crop yields nothing to name), so the same call now compiles - and a compiler that refused it would break the
  // merged action's own contract.
  const merged = compile("builder.harvest_crop({ x: 14, y: 10, expectedTargetId: 'harvest_01' });", {
    ...SOURCE_SNAPSHOT,
  });
  assert.equal(
    merged.status === "compiled" ? "compiled" : merged.reasonCode,
    "compiled",
    "the item a crop yields is read off the live crop, so a plan that omits it is complete",
  );
});

/**
 * The `water_crop` + `slot` refusal: an argument this action does not take must answer with the set it does take,
 * with the actions that really declare it - because an invented argument is nearly always a name carried over from
 * another action - AND with the edit that fixes this call.
 *
 * <p>
 * MEASURED in one real paired session (`.tmp/mp-loop-verify-rerun`, 2026-12-09, 92 turns / 84 tool calls): `planWork` was
 * called 42 times and 32 authored steps were dropped, 11 of them on this one code. The script was a loop
 * (`for (const c of snapshot.cropTargets)`, `builder.equipFor('water_crop', c)` then
 * `water_crop({ x, y, slot: s, expectedTargetId, charge: 0 })`) over a vocabulary where the sibling tool actions
 * (`cut_weeds`, `break_rock`, `chop_tree`) DO declare `slot`, so threading the slot `equipFor` had just answered was the
 * habit the surface taught. The answer named the legal set and the actions that declare `slot`; what it never said was
 * that the call is corrected by deleting the name, which is the one edit that loop needed.
 * </p>
 */
test("an unknown argument names the allowed set, the actions that do declare it, and the edit that fixes the call", () => {
  const faults: string[] = [];
  for (const action of ACTIONS) {
    // A CLOSED SHAPE IS PRINTED AS THE VALUE A CALLER WRITES, mirrored here rather than imported: this is the text a
    // caller reads, and a gate that asked the implementation what it should have said would agree with any spelling,
    // including `allowed:destination` - the one that let a nested argument be written flat.
    const allowed =
      action.arguments.length === 0
        ? "none"
        : action.arguments
            .map((entry) =>
              entry.type === "destination_selector"
                ? `${entry.name}={"kind":"label","label":"Mine"}|{"kind":"ref","ref":"dr1_AAAAAAAAAAAAAAAAAAAAAA"}`
                : entry.name,
            )
            .join(",");
    const code = refusalOf(compile(callScript(action, { add: { notAnArgument: "1" } })));
    const expected = `plan_script_unknown_argument:${action.actionId}.notAnArgument:allowed:${allowed}:declared_by:none:resend_without:notAnArgument`;
    if (code !== expected) faults.push(`${action.actionId}: expected ${expected}, received ${code}`);
  }
  assert.deepEqual(faults, [], faults.join("\n"));

  const waterCrop = ACTIONS.find((action) => action.actionId === "water_crop");
  assert.ok(waterCrop, "water_crop is plannable");
  const slot = refusalOf(compile(callScript(waterCrop, { add: { slot: "0" } })));
  assert.equal(
    slot,
    "plan_script_unknown_argument:water_crop.slot:allowed:x,y,expectedTargetId,charge:declared_by:use_raft,plant_seed,fertilize_tile:resend_without:slot",
  );
  // Every action the answer names really declares a `slot`, so the correction is a fact the caller can check.
  for (const owner of slot.split(":declared_by:")[1]!.split(":")[0]!.split(","))
    assert.ok(
      ACTIONS.find((action) => action.actionId === owner)?.arguments.some((argument) => argument.name === "slot"),
      `${owner} declares a slot`,
    );
});

/**
 * THE NESTED ARGUMENT WRITTEN FLAT, replayed from the recorded call.
 *
 * <p>
 * MEASURED, three times across the aggregated 47 runs: the model wrote
 * `builder.navigate_to_destination({ kind: 'label', label: 'Mine' })` - the destination object's own keys at the top
 * level - and read back `plan_script_unknown_argument:navigate_to_destination.kind:allowed:destination`. Every word of
 * that is true and none of it says that `destination` is ONE argument holding `kind` and `label`. The model then has a
 * legal set of one name and no reason to think an object goes inside it.
 * </p>
 * <p>
 * THE SPELLING IS THE ONE THE KIND REFUSAL ALREADY USES (`planArgumentExpectation`), because an author who reads both
 * refusals in one session is reading about one shape. `destination_selector` is the surface's own type, so this case is
 * derived from what `navigate_to_destination` declares rather than written from the ideal answer.
 * </p>
 */
test("a closed-shape argument's allowed entry names the keys it is written with, so a flat call is answered with the shape", () => {
  const navigate = ACTIONS.find((action) => action.actionId === "navigate_to_destination");
  assert.ok(navigate, "navigate_to_destination is plannable");
  const selector = navigate.arguments.filter((argument) => argument.type === "destination_selector");
  assert.equal(selector.length, 1, "the action declares exactly one nested argument, so the answer is unambiguous");

  const flat = refusalOf(compile("builder.navigate_to_destination({ kind: 'label', label: 'Mine' });"));
  assert.equal(
    flat,
    'plan_script_unknown_argument:navigate_to_destination.kind:allowed:destination={"kind":"label","label":"Mine"}:declared_by:none:write_inside:destination',
    "the allowed entry is the argument as a caller writes it, and the edit says which argument holds the keys",
  );
  // THE RECORDED CALL, TWICE IN ONE RUN (`multiplayer-loop-b7aa8017`, round 24, day 1 at 60/60 accepted steps):
  // `builder.navigate_to_destination({ kind: 'ref', ref: 'dr1_puejSq6iGUkGXMOX7wFe3Q' })` - the object's own keys at the top
  // level - answered `...:resend_without:kind`, which names an edit that does not fix the call: deleting `kind` leaves `ref`,
  // and the next submission is refused for that name instead. The arm the caller's own values spell out is the one the
  // answer has to move them into.
  assert.equal(
    refusalOf(compile("builder.navigate_to_destination({ kind: 'ref', ref: 'dr1_puejSq6iGUkGXMOX7wFe3Q' });")),
    'plan_script_unknown_argument:navigate_to_destination.kind:allowed:destination={"kind":"ref","ref":"dr1_puejSq6iGUkGXMOX7wFe3Q"}:declared_by:none:write_inside:destination',
  );
  // A CALLER WHO SUPPLIED ONLY THE SHARED KEY SPELLS NO ARM, so the answer shows both objects the shape takes rather
  // than inventing one of them - and it still names the argument that holds the keys.
  assert.equal(
    refusalOf(compile("builder.navigate_to_destination({ kind: 'ref' });")),
    'plan_script_unknown_argument:navigate_to_destination.kind:allowed:destination={"kind":"label","label":"Mine"}|{"kind":"ref","ref":"dr1_AAAAAAAAAAAAAAAAAAAAAA"}:declared_by:none:write_inside:destination',
  );
  // The keys in the answer are the keys of the arm the reader really admits, so the correction it teaches compiles.
  for (const key of ["kind", "label"])
    assert.ok(flat.includes(key), `the refusal names the key \`${key}\` the flat call dropped: ${flat}`);
  assert.doesNotMatch(
    flat,
    /one_of:/u,
    `a notation is not an instruction: the answer shows the object a caller writes instead: ${flat}`,
  );
  const nested = nodesOf(
    compile("builder.navigate_to_destination({ destination: { kind: 'label', label: 'Mine' } });"),
  );
  assert.deepEqual(nested[0]!.arguments.destination, {
    type: "destination_selector",
    destination: { kind: "label", label: "Mine" },
  });
});

/**
 * The facts the sentence owes, read out of the description the caller holds: the code, and the argument that replaces a
 * running plan. The consequence ("nothing of it runs") is stated on the PARAMETER, where the choice is made - see
 * "the plan tool and its stopActive parameter state one rule" below, which holds the two texts to the facts they share.
 */
function onePlanAtATimeFindings(description: string): readonly string[] {
  return ["active_plan_in_flight", "stopActive: true"]
    .filter((token) => !description.includes(token))
    .map((token) => `one_plan_at_a_time_missing:${token}`);
}

test("the plan description says a second plan is refused, runs none of itself, and which argument replaces the running one", () => {
  assert.deepEqual(
    onePlanAtATimeFindings(planWorkDescription(CATALOG_ACTIONS)),
    [],
    "a caller learns the code only by colliding with it, and a refusal it reads as an error in its plan rather than as a missing argument is what 26 of 45 refusals cost",
  );
});

/**
 * The falsifier: the sentence is taken back out, and the gate must name every fact it lost.
 *
 * The removal reproduces the shipped pre-unit text ("not a progress bar. Keep composing;"), so this case replays the state
 * the aggregated runs were measured in rather than a synthetic edit.
 */
test("the one-plan-at-a-time gate names the lost facts when the sentence comes out of the description", () => {
  const shipped = planWorkDescription(CATALOG_ACTIONS);
  const without = shipped.replace(/ ONE plan at a time:[\s\S]*?(?= Keep composing;)/u, "");
  assert.notEqual(without, shipped, "the sentence is in the text, so removing it is a real removal");
  assert.ok(
    without.includes("arrives later as a new message. Keep composing;"),
    "and what is left is the text that shipped before this unit",
  );
  assert.deepEqual(
    onePlanAtATimeFindings(without),
    ["one_plan_at_a_time_missing:active_plan_in_flight", "one_plan_at_a_time_missing:stopActive: true"],
    "every fact the sentence owes is named when it goes missing, not only the first one",
  );
});

/**
 * The `stopActive` parameter's own description, read out of the schema that declares it.
 *
 * `planToolParameters` is module-private inside a materialized session's factory, so the declaration is the only door to
 * the text a caller reads beside the argument. It is a DECLARATION read, not a behaviour read.
 */
function stopActiveParameterDescription(): string {
  const source = readHostSource(
    "src/extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
  );
  const declared = /stopActive: Type\.Optional\(\s*Type\.Boolean\(\{\s*description:\s*"([^"]*)"/u.exec(source);
  assert.ok(declared?.[1], "blocked: the plan tool declares no `stopActive` description, so there is no text to hold");
  return declared[1];
}

/**
 * ONE RULE, TWO DESCRIPTIONS, AND THEY HAVE TO AGREE.
 *
 * <p>
 * One-plan-at-a-time is stated twice: in the tool's own description (`planWorkDescription`, where a plan is written) and
 * on the `stopActive` parameter (where the argument is chosen). The parameter was the half that LIED - "instead of
 * queueing beside them", while `activePlanInFlightRefusal` refuses the submission and nothing queues - and a reader that
 * believes a queue waits for a plan that was never submitted. It is the same failure as a refusal that names the wrong
 * remedy: the text is the only thing between a caller and the wrong next move.
 * </p>
 * <p>
 * THE ASSERTIONS ARE THE FACTS, NOT THE PROSE: the refusal code in both, that nothing of the refused plan runs on the
 * parameter (where the choice between replacing and waiting is made), and that the removed clause has not come back. A
 * rewording that keeps those facts passes, which is what a description is allowed to do - and the behaviour half is
 * already pinned where the decision lives (`active-plan-in-flight-refusal.test.ts`, `activePlanInFlightRefusal({}, …)`
 * refused and `{ stopActive: true }` not), so nothing is asserted about it here.
 * </p>
 *
 * `// source-invariant:` the `stopActive` description string, read here and nowhere else.
 * `// source-expiry:` delete when the plan tool's parameters stop being declared in that file.
 */
test("the plan tool and its stopActive parameter state one rule: the refusal code, nothing runs, and no queue", () => {
  const parameter = stopActiveParameterDescription();
  const description = planWorkDescription(CATALOG_ACTIONS);
  for (const [where, text] of [
    ["the `stopActive` parameter", parameter],
    ["`stardew_plan_work`'s description", description],
  ] as const)
    assert.ok(text.includes("active_plan_in_flight"), `${where} does not name the refusal it is about: ${text}`);
  assert.match(
    parameter,
    /nothing of it runs/iu,
    `the parameter states the consequence where the choice is made, and that is what stops a caller waiting for a plan that was never submitted: ${parameter}`,
  );
  assert.equal(
    /instead of queueing beside/iu.test(parameter),
    false,
    "the clause that taught the model to expect a queue is back, and queueing is what it will do if it believes it",
  );
});

/**
 * THE EDIT REACHES THE LIST THE AUTHOR READS, and the rest of her plan still runs.
 *
 * The measured shape of the loss (`.tmp/mp-loop-verify-rerun`, 2026-12-09: 11 dropped steps on
 * `plan_script_unknown_argument:water_crop.slot`, inside a plan whose other steps ran) is reproduced here: a good step,
 * the refused one, and a good step after it. Deleting the name is the whole correction, so the answer has to say so on
 * the entry the tool result publishes - `dropped`, which is where the author reads what became of each call.
 */
test("the unknown-argument refusal carries the edit into the dropped list, and one refused step still leaves the rest running", () => {
  const code =
    "plan_script_unknown_argument:water_crop.slot:allowed:x,y,expectedTargetId,charge:declared_by:use_raft,plant_seed,fertilize_tile:resend_without:slot";
  const result = compile(`
builder.move_to_tile({ x: 10, y: 10 });
builder.water_crop({ x: 12, y: 10, charge: 0, slot: 0 });
builder.move_to_tile({ x: 11, y: 10 });
`);
  assert.equal(
    result.status === "compiled" ? "compiled" : result.reasonCode,
    code,
    "the first refused call's code is the one the answer leads with",
  );
  assert.deepEqual(
    result.status === "compiled" ? [] : result.dropped,
    [`n02:water_crop@12,10:${code}`],
    "the same sentence, naming the edit, on the call it corrects",
  );
  assert.deepEqual(
    result.status === "compiled" ? [] : result.acceptedSteps,
    ["n01:move_to_tile@10,10", "n03:move_to_tile@11,10"],
    "and the two calls she got right are the steps that run",
  );
});

/**
 * A wrong KIND is refused with the four facts a guess needs: which argument, what it must be, where the right value is,
 * and what the script actually passed. `travel({ x: 12.5 })` was refused `argument_not_canonical:travel.x` and the model
 * could not tell a rounding slip from the wrong field from the wrong action.
 *
 * THE FORM IS NOT ALWAYS A LITERAL, and the two are asserted apart over the whole published vocabulary: an argument the
 * caller supplies names its kind and the place that kind of value lives, and an argument the BODY mints
 * (`resolvedAtExecution`) names the omission - because the compiling call leaves it out (`planArgumentRefusal`).
 */
test("a value of the wrong kind names the argument, its expectation, its source and what was passed", () => {
  const faults: string[] = [];
  let bodyMinted = 0;
  for (const action of ACTIONS.filter((candidate) => candidate.arguments.length > 0))
    for (const argument of action.arguments) {
      const subject = `${action.actionId}.${argument.name}`;
      const wrong = wrongKindLiteral(argument);
      const result = compile(callScript(action, { values: { [argument.name]: wrong.literal } }), {
        ...SOURCE_SNAPSHOT,
      });
      const code = result.status === "compiled" ? "accepted" : result.reasonCode;
      const prefix = `plan_script_argument_not_canonical:${subject}:`;
      if (!code.startsWith(prefix)) {
        faults.push(`${subject}: expected ${prefix}..., received ${code}`);
        continue;
      }
      const { expects, from } = answerOf(code.slice(0, code.lastIndexOf(":got:")), prefix);
      // THE TWO FORMS, and neither may answer with the other's sentence: a body-minted argument that named a literal
      // would send her to supply a value the body computes, and a literal that named an omission would send her to drop
      // an intention nobody else can answer for.
      if (argument.required) {
        if (!expects.includes(argument.type) && argument.type !== "destination_selector")
          faults.push(`${subject}: ${expects} does not name the declared type ${argument.type}`);
        if (!(NAMED_SOURCES.includes(from) || snapshotPublishes(snapshot(SOURCE_SNAPSHOT), from)))
          faults.push(`${subject}: ${from} is neither a resolvable snapshot path nor a named source`);
      } else {
        bodyMinted += 1;
        if (`${expects}:${from}` !== "resolvedAtExecution:omit_this_argument")
          faults.push(
            `${subject}: the body mints this at execution, so the answer must be ` +
              `resolvedAtExecution:omit_this_argument, received ${expects}:${from}`,
          );
      }
      const got = code.slice(code.lastIndexOf(":got:") + ":got:".length);
      if (got !== wrong.received) faults.push(`${subject}: expected got:${wrong.received}, received got:${got}`);
    }
  assert.ok(
    bodyMinted > 0,
    "the published vocabulary declares arguments the body mints, so this gate measured both forms",
  );
  assert.deepEqual(faults, [], faults.join("\n"));
});

/**
 * THE TWO ROUND-28 REFUSALS, with a value of the shape each declaration refuses.
 *
 * The refusal gate's own output for `multiplayer-loop-8c2aa04d` names two of that day's four `plan_script_*` refusals as
 * `plan_script_argument_not_canonical:break_rock.slot` and one on `remove_placed_item.expectedTargetId`; the run root is
 * not in this checkout, so the value each call carried is the shape the declaration rejects (a string for the integer
 * `slot`, a number for the string `expectedTargetId`) rather than her literal. What is pinned is the pair the run needed:
 * the refused call says the form is `resolvedAtExecution` and the edit is to omit it, and the SAME call written without
 * the argument compiles - the value stays omittable, the property `868da5b24` established, held here for both actions.
 *
 * The declaration itself is read from the surface artifact rather than restated: the `resolvedAtExecution` that makes an
 * omission legal is the artifact's own, so an action that stopped minting one of these values would fail here by name
 * instead of leaving a test asserting yesterday's rule.
 */
test("the round-28 clearing refusals answer with the omission, and the same call without it compiles", () => {
  const cases = [
    {
      actionId: "break_rock",
      argument: "slot",
      supplied: "'mine'",
      received: "string(mine)",
      tiles: "x: 12, y: 10",
    },
    {
      actionId: "remove_placed_item",
      argument: "expectedTargetId",
      supplied: "42",
      received: "number(42)",
      tiles: "x: 11, y: 10",
    },
  ] as const;
  for (const measured of cases) {
    const declared = surfaceArguments(measured.actionId).find((argument) => argument.name === measured.argument);
    assert.equal(
      declared?.required,
      false,
      `${measured.actionId}.${measured.argument} is the Mod's own resolvedAtExecution, so its omission is complete`,
    );
    const subject = `${measured.actionId}.${measured.argument}`;
    const refused = compile(
      `builder.${measured.actionId}({ ${measured.tiles}, ${measured.argument}: ${measured.supplied} });`,
      { ...SOURCE_SNAPSHOT },
    );
    assert.equal(
      firstRefusalOf(refused),
      `plan_script_argument_not_canonical:${subject}:resolvedAtExecution:omit_this_argument:got:${measured.received}`,
      `${subject} is answered with the form the declaration has and the edit that compiles`,
    );
    // THE SAME CALL, WRITTEN THE WAY THE SURFACE ASKS: nothing is dropped and the step is a node.
    const omitted = compile(`builder.${measured.actionId}({ ${measured.tiles} });`, { ...SOURCE_SNAPSHOT });
    assert.equal(
      omitted.status === "compiled" ? "compiled" : firstRefusalOf(omitted),
      "compiled",
      `${subject} omitted is the call the surface asks for, so the omission must compile`,
    );
  }
});

/**
 * The read-only name a refusal sends the caller to must be a name the surface publishes.
 *
 * `find_destination` is not a plan step - it is read-only, so the builder generates no method for it - which is why the
 * refusal has to spell it. Read from the artifact, so a rename fails here instead of in a refusal that points at
 * nothing.
 */
test("the refusal's named source is a published read-only action", () => {
  assert.equal(
    SURFACE.find((action) => action.actionId === "find_destination")?.kind,
    "read_only",
    "find_destination is a published read-only action, so a refusal may name it",
  );
});

test("a builder method is generated for exactly the lifecycles the Mod's Body Program catalog admits", () => {
  const generated = ACTIONS.map((action) => action.actionId);
  for (const actionId of ["move_to_tile", "water_crop", "harvest_crop", "pickup_item"])
    assert.ok(generated.includes(actionId), `${actionId} must be callable from a plan`);
  // `live_verified` is an admission, not a draft: the action really ran on the target game version and produced a
  // native receipt, so the Mod accepts it as a node. A Host gate that dropped it refused plans the Mod accepts, and
  // the companion then had no way to name those actions except one flat tool call per step.
  for (const actionId of ["break_resource_clump", "cut_weeds", "talk_to_npc"])
    assert.ok(generated.includes(actionId), `${actionId} is live-verified and must be callable from a plan`);
  // The one lifecycle-admitted action that is NOT here, and the reason is its kind rather than its rung: the registry
  // declares `express_emote` (and `face_direction`) expression-only, so a gesture reaches the actor through its own
  // mounted tool and this vocabulary excludes it - one route per action, never two (`action-route-gate.test.ts`).
  for (const actionId of EXPRESSION_ONLY_ACTION_IDS) {
    assert.ok(
      !generated.includes(actionId),
      `${actionId} is declared expression-only, so it must not also be a plan step the model can write`,
    );
    assert.ok(
      SURFACE.some((action) => action.actionId === actionId),
      `${actionId} is declared expression-only but the Mod publishes no such action, so the exception exempts nothing`,
    );
  }
  // Every generated method's argument list is the surface's own declaration, name for name.
  const declared = new Map(
    SURFACE.map((action) => [action.actionId, Object.keys(action.argumentSchema ?? {})] as const),
  );
  for (const action of ACTIONS)
    assert.deepEqual(
      action.arguments.map((argument) => argument.name),
      declared.get(action.actionId),
    );
});

/**
 * The Mod's own Body Program catalog is the authority for what a node may name, so this test reads it rather than
 * restating it: whatever lifecycles the C# projection admits, the builder must generate, and whatever it refuses,
 * the builder must refuse. A future divergence between the two fails here instead of in a live run.
 */
const MOD_PROJECTION = readFileSync(
  resolve(hostRoot, "../integrations/stardew/src/Core/BodyPrograms/FarmhandBodyProgramCatalogProjection.cs"),
  "utf8",
);
const MOD_LIFECYCLE_WIRE = readFileSync(
  resolve(hostRoot, "../integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs"),
  "utf8",
);

/** The enum-to-wire map the Mod publishes with, straight from its own source. */
const MOD_LIFECYCLE_VALUES: readonly string[] = [
  ...MOD_LIFECYCLE_WIRE.matchAll(/FarmhandActionLifecycle\.([A-Za-z]+) => "([a-z_]+)"/gu),
].map((match) => match[2] as string);

/** The lifecycles `FarmhandBodyProgramCatalogProjection.TryProject` admits, read from its own condition. */
function modAdmittedLifecycles(): readonly string[] {
  const at = MOD_PROJECTION.indexOf("if (source.Lifecycle != ");
  assert.notEqual(at, -1, "the Mod's lifecycle admission condition is in the source");
  const condition = MOD_PROJECTION.slice(at, MOD_PROJECTION.indexOf("{", at));
  const wire = new Map(
    [...MOD_LIFECYCLE_WIRE.matchAll(/FarmhandActionLifecycle\.([A-Za-z]+) => "([a-z_]+)"/gu)].map(
      (match) => [match[1], match[2]] as const,
    ),
  );
  return [...condition.matchAll(/FarmhandActionLifecycle\.([A-Za-z]+)\.ToWireValue\(\)/gu)].map((match) => {
    const lifecycle = wire.get(match[1] as string);
    assert.ok(lifecycle !== undefined, `${match[1]} has a wire value in the Mod's own map`);
    return lifecycle;
  });
}

const registrationWith = (lifecycle: string, actionId = "move_to_tile"): ActionRegistration => ({
  actionId,
  familyId: "movement_navigation",
  identityVersion: 1,
  lifecycle: lifecycle as ActionRegistration["lifecycle"],
  kind: "execution",
  descriptor: { argumentSchema: { x: { type: "integer" }, y: { type: "integer" } } },
});

test("the builder admits and refuses exactly the lifecycles the Mod's catalog does", () => {
  const admitted = modAdmittedLifecycles();
  assert.ok(admitted.length > 0, "the Mod's admission condition was read, not assumed");
  for (const lifecycle of admitted)
    assert.deepEqual(
      planActionsFromRegistrations([registrationWith(lifecycle)]).map((action) => action.actionId),
      ["move_to_tile"],
      `${lifecycle} is admitted by the Mod's Body Program catalog, so the builder must generate it`,
    );
  const refused = MOD_LIFECYCLE_VALUES.filter((lifecycle) => !admitted.includes(lifecycle));
  assert.ok(refused.length > 0, "the Mod refuses at least one lifecycle, so the refusal side is exercised");
  for (const lifecycle of refused)
    assert.deepEqual(
      planActionsFromRegistrations([registrationWith(lifecycle)]),
      [],
      `${lifecycle} is not a Body Program node the Mod accepts, so the builder must not generate it`,
    );
});

test("a refused call is reported instead of swallowed, and a clock or a throw is named", () => {
  // A try/catch around the builder cannot turn a refused step into a silently shorter plan: the refusal is answered at
  // the call boundary and never thrown into the script, so the script's own catch sees nothing - and when the script is
  // done the plan is refused, with the call named and the walk beside it accounted for as one that compiled. Silently
  // shorter was the danger; named and refused is the point.
  const swallowed = compile(`
try { builder.move_to_tile({ x: 10, y: 10, unexpected: 1 }); } catch (error) {}
builder.move_to_tile({ x: 11, y: 10 });
`);
  assert.deepEqual(rejectionsOf(swallowed), [
    {
      call: 1,
      actionId: "move_to_tile",
      reasonCode:
        "plan_script_unknown_argument:move_to_tile.unexpected:allowed:x,y,clearPathWeeds,maxPathClears,clearPathKinds:declared_by:none:resend_without:unexpected",
      tile: "10,10",
    },
  ]);
  assert.deepEqual(accountOf(swallowed).dropped, [
    "n01:move_to_tile@10,10:plan_script_unknown_argument:move_to_tile.unexpected:allowed:x,y,clearPathWeeds,maxPathClears,clearPathKinds:declared_by:none:resend_without:unexpected",
  ]);
  assert.deepEqual(accountOf(swallowed).acceptedSteps, ["n02:move_to_tile@11,10"], "the second walk did compile");
  assert.equal(refusalOf(compile("throw new TypeError('nope');")), "plan_script_threw:TypeError");
  // A script that never returns is still stopped by the bound - the bound was never the thing to remove - and the answer
  // names the whole measurement instead of one window of it. The elapsed reading is the point: two windows were spent,
  // which is the fact that separates "this script did not return" from "one window was taken from it".
  const runawayStartedAt = performance.now();
  assert.equal(refusalOf(compile("while (true) {}")), TIMEOUT_CODE);
  const runawayMs = performance.now() - runawayStartedAt;
  assert.ok(
    runawayMs >= BUDGET_TOTAL_MS - 10,
    `the runaway was stopped after ${runawayMs.toFixed(0)} ms, short of the ${BUDGET_TOTAL_MS} ms both windows must spend`,
  );
  assert.equal(refusalOf(compile("   ")), "plan_script_invalid");
  assert.equal(refusalOf(compile("const nothing = 1;")), "plan_script_empty_no_builder_call");
});

/**
 * WALL CLOCK MEASURES THE MACHINE, SO A COMPILE THAT OUTLIVES A WINDOW IS RE-MEASURED, NOT ACCUSED.
 *
 * <p>
 * The 50 ms window this replaces answered `plan_script_timeout:50` for a script that does 56 ms of arithmetic and then
 * returns a plan: no loop that cannot terminate, nothing to fix, and a refusal that told the companion her plan was
 * slow. That exact shape is the first half of this test, and it must come back with the plan.
 * </p>
 * <p>
 * The second half reaches the same condition with work whose size depends on the machine: the burn is grown HERE, by
 * 1.5x steps, until one compile really outlives the first window - so this test does not pin an iteration count that is
 * a pause on one box and a program on another. Whichever count outlives it must come back with a PLAN from the second
 * window, and never with `plan_script_timeout`: that code is reserved for a script that outlived every window, which is
 * the only reading wall clock can support.
 * </p>
 */
test("a compile slowed past a window is re-measured rather than refused as a plan defect", () => {
  const burn = (iterations: number) =>
    `let carried = 0;\n` +
    `for (let index = 0; index < ${iterations}; index += 1) carried = (carried + index) % 997;\n` +
    `builder.move_to_tile({ x: 12, y: 8 });\n`;

  // 20M iterations of that loop measured ~56 ms on the machine this was written on: the burn the old window refused.
  const slowedStartedAt = performance.now();
  const slowed = compile(burn(20_000_000));
  const slowedMs = performance.now() - slowedStartedAt;
  assert.ok(
    slowed.status === "compiled",
    `a ${slowedMs.toFixed(0)} ms compile of a finite script answered ${slowed.status === "compiled" ? "" : slowed.reasonCode}`,
  );
  assert.equal(slowed.program.nodes.length, 1, "the step written after the burn is the program that compiled");

  const firstWindowMs = PLAN_SCRIPT_BUDGET_MS[0]!;
  // The target is 1.5x the first window rather than the window itself: a compile that expired reads as `window + work`,
  // so reaching this reading is what proves the first window really went, not a work time that happened to fit.
  const outlivesMs = Math.ceil(firstWindowMs * 1.5);
  let iterations = 500_000;
  let elapsedMs = 0;
  do {
    const startedAt = performance.now();
    const measured = compile(burn(iterations));
    elapsedMs = performance.now() - startedAt;
    if (measured.status !== "compiled")
      assert.fail(`${iterations} iterations in ${elapsedMs.toFixed(0)} ms answered ${measured.reasonCode}`);
    assert.equal(measured.program.nodes.length, 1, `the step after a ${iterations}-iteration burn is the program`);
    iterations = Math.ceil(iterations * 1.5);
  } while (elapsedMs < outlivesMs);
  assert.ok(
    elapsedMs >= outlivesMs,
    `no compile outlived the ${firstWindowMs} ms first window, so the re-measurement was never exercised`,
  );
  assert.ok(
    elapsedMs < BUDGET_TOTAL_MS,
    `the burn reached ${elapsedMs.toFixed(0)} ms, past both windows (${BUDGET_TOTAL_MS} ms), so it was not a fit test`,
  );
});

/**
 * A script that does not compile is the one refusal no builder call can explain: `plan_script_threw:SyntaxError`
 * alone says something is wrong somewhere in eight kilobytes of script, which is the state a weak model cannot leave
 * in one turn. So the answer carries the engine's own words and the line they point at, in the script's own numbering.
 */
test("a script that throws answers with the engine's own message and the line it named", () => {
  const threwOf = (result: CompiledPlan) => {
    if (result.status !== "refused") assert.fail(`expected a refusal, received ${result.status}`);
    return result.threw;
  };
  const unparsed = compile("const steps = 2;\nbuilder.move_to_tile({ x: 10, y: 10 );");
  assert.equal(refusalOf(unparsed), "plan_script_threw:SyntaxError");
  assert.equal(threwOf(unparsed)?.line, 2, "the line is the script's own, not the wrapper's");
  assert.ok((threwOf(unparsed)?.message.length ?? 0) > 0, "the parser's own message reaches the caller");
  assert.notEqual(threwOf(unparsed)?.message, "SyntaxError", "the error's name is not an account of it");

  // A runtime throw is the same seam, and its message is the script's own text.
  const raised = compile("const steps = 2;\nthrow new TypeError('bad loop');");
  assert.equal(refusalOf(raised), "plan_script_threw:TypeError");
  assert.deepEqual(threwOf(raised), { message: "bad loop", line: 2 });

  // An unclosed group is reported at the wrapper's closing line, which is not a line of the script: the answer
  // says it has no line instead of naming one the companion would search for and not find.
  assert.equal(threwOf(compile("const steps = 2;\n}"))?.line, null);
  // A script that never ran has no account to give.
  assert.equal(threwOf(compile("   ")), undefined);
});

test("an empty plan says whether the script never asked for a step or asked and added none", () => {
  // A filter that matched nothing is the measured case: six plans in one run answered `plan_script_empty`, which
  // told the companion neither that its loop body never ran nor that its calls were refused. Zero builder calls is
  // the first of those, said by name.
  assert.equal(
    refusalOf(compile("const rows = snapshot.cropTargets ?? [];\nconst count = rows.length;")),
    "plan_script_empty_no_builder_call:rows=cropTargets:0",
  );
  // The other shape: the builder WAS called and added no node (`equipFor` answered a slot). The
  // count is the point - `no_builder_call` and `no_node_added:1` are different mistakes with different repairs.
  assert.equal(
    refusalOf(
      compile("builder.equipFor('cut_weeds');", {
        currentToolSlot: 3,
        toolSlots: [{ slot: 3, label: "(W)47", upgradeLevel: 0, category: "scythe" }],
      }),
    ),
    "plan_script_empty_no_node_added:1",
  );
  // A swallowed refusal is still the refusal, and it names more than the count would: the call, the argument and
  // where a legal value comes from. The split must not hide it behind `no_node_added`. The argument is
  // `remove_fence`'s and not one the Mod mints at execution: a reading the MOD answers for
  // (`ResolvedAtExecution`) is no longer a refusal at all, and pinning this rule on one would pin the product's
  // declaration instead of the compiler's.
  assert.match(
    refusalOf(
      compile(
        "try { builder.remove_fence({ x: 5, y: 6, slot: 0 }); } catch (error) {}\nbuilder.equipFor('cut_weeds');",
        {
          currentToolSlot: 3,
          toolSlots: [{ slot: 3, label: "(W)47", upgradeLevel: 0, category: "scythe" }],
        },
      ),
    ),
    /^plan_script_missing_argument:remove_fence\.expectedTargetId:/u,
  );
  // And the split does not touch the happy path: one added node is a plan.
  assert.equal(nodesOf(compile("builder.move_to_tile({ x: 4, y: 9 });")).length, 1);
});

test("a plan with no snapshot refuses rather than compiling from nothing", () => {
  const result = compilePlanScript(
    { script: "builder.move_to_tile({ x: 1, y: 1 });" },
    { snapshot: null, actions: ACTIONS },
  );
  assert.equal(refusalOf(result), "plan_snapshot_unavailable");
});

test("the script cannot mutate the snapshot the Host handed it", () => {
  assert.equal(
    refusalOf(
      compile(
        `
snapshot.revision = 999;
builder.move_to_tile({ x: 10, y: 10 });
`,
      ),
    ),
    "plan_script_threw:TypeError",
  );
  assert.equal(snapshot().revision, 11, "the live snapshot object is untouched");
});

test("a destination selector argument is compiled in the typed shape the wire declares", () => {
  const nodes = nodesOf(compile("builder.navigate_to_destination({ destination: { kind: 'label', label: 'Mine' } });"));
  assert.deepEqual(nodes[0]!.arguments.destination, {
    type: "destination_selector",
    destination: { kind: "label", label: "Mine" },
  });
});

/**
 * The refusal is the teaching surface now that no per-action tool carries a schema: a builder call that names the wrong
 * argument, drops one, or supplies the wrong kind must answer with the action's OWN declared arguments - read back here
 * from the artifact, so a hand-written list cannot drift from what the Mod enforces.
 */
test("a refused builder call answers with the action id, its required argument names and their kinds", () => {
  const required = surfaceArguments("cut_weeds");
  assert.ok(required.length >= 2, "cut_weeds declares more than one argument");
  for (const script of [
    // A GENUINELY REQUIRED ARGUMENT, because the two the tile could answer are not required any more: `cut_weeds`
    // declares both `slot` and `expectedTargetId` resolved at execution, so omitting either is the plan doing what the
    // Mod's own row allows (`body-program-script.test.ts`, "the same strip of clear nodes compiles"). The tile itself is
    // what a swing cannot be written without, and this is the refusal that still has to carry the whole shape.
    "builder.cut_weeds({ y: 10 });",
    "builder.cut_weeds({ x: 10, y: 10, slot: 3, expectedTargetId: 'weed_01', targetId: 'weed_01' });",
    "builder.cut_weeds({ x: 10, y: 10, slot: 'first', expectedTargetId: 'weed_01' });",
  ])
    assert.deepEqual(requirementOf(compile(script)), {
      actionId: "cut_weeds",
      requiredArguments: required,
      resourceClaims: surfaceClaims("cut_weeds"),
      // Which family its targets come from travels with the refusal, because the plan compiler reads it: it is the
      // surface's statement that this step addresses a piece of world at its tile (`targetFamily` -> `weedTargets`).
      targetFamily: "weedTargets",
    });

  // A closed set travels with the argument that declares it, so the refusal can name the values a guess must be one of.
  const choice = requirementOf(compile("builder.respond_level_up({ choice: 'left' });"));
  assert.equal(choice?.actionId, "respond_level_up");
  assert.deepEqual(choice?.resourceClaims, surfaceClaims("respond_level_up"));
  assert.equal(choice?.targetFamily, "pendingLevelUpChoices");
  const surfaceChoice = surfaceArguments("respond_level_up");
  assert.deepEqual(
    choice?.requiredArguments.map((argument) => ({ ...argument, description: undefined })),
    surfaceChoice.map((argument) => ({ ...argument, description: undefined })),
  );
  for (const name of ["expectedSkill", "expectedLevel"]) {
    assert.match(
      choice?.requiredArguments.find((argument) => argument.name === name)?.description ?? "",
      /pendingLevelUps\[0\][\s\S]*expectedSkill[\s\S]*expectedLevel/u,
      `${name} carries the planShape pair hint so a level-up pair can be parsed from pendingLevelUps`,
    );
  }
  assert.deepEqual(choice?.requiredArguments.find((argument) => argument.name === "choice")?.enum, [
    "confirm",
    "branch_a",
    "branch_b",
  ]);
});

/** `stardew_plan_shape` answers from this function, so its answer is the surface's own vocabulary, not a second copy. */
test("plan_shape names the surface's own arguments, output facts and resource claims for one action", () => {
  const cutWeeds = planShape(ACTIONS, { actionIds: ["cut_weeds"] });
  assert.ok(cutWeeds.ok, "cut_weeds is a plannable action");
  assert.deepEqual(
    cutWeeds.actions.map((action) => action.actionId),
    ["cut_weeds"],
  );
  assert.deepEqual(
    cutWeeds.actions[0]!.arguments.map((argument) => argument.name),
    Object.keys(SURFACE.find((action) => action.actionId === "cut_weeds")!.argumentSchema ?? {}),
  );
  assert.deepEqual(cutWeeds.actions[0]!.arguments, surfaceArguments("cut_weeds"));

  const inspect = planShape(ACTIONS, { actionIds: ["machine_inspect"] });
  assert.ok(inspect.ok);
  assert.deepEqual(inspect.actions[0]!.outputFacts, [{ name: "machine_target_id", type: "string" }]);
  assert.deepEqual(
    inspect.actions[0]!.resourceClaims,
    SURFACE.find((action) => action.actionId === "machine_inspect")!.resourceTemplate!.claims.map((claim) => ({
      key: claim.key,
      value: claim.value,
    })),
  );
});

test("plan_shape answers a whole family, and a selector that names nothing with what does exist", () => {
  const family = planShape(ACTIONS, { family: "fixture_family" });
  assert.ok(family.ok);
  assert.deepEqual(
    family.actions.map((action) => action.actionId),
    ACTIONS.map((action) => action.actionId),
  );

  assert.deepEqual(planShape(ACTIONS, {}), {
    ok: false,
    reasonCode: "plan_shape_selector_invalid",
    legalFamilies: ["fixture_family"],
  });
  assert.deepEqual(planShape(ACTIONS, { actionIds: ["cut_weeds"], family: "fixture_family" }), {
    ok: false,
    reasonCode: "plan_shape_selector_invalid",
    legalFamilies: ["fixture_family"],
  });
  const unknown = planShape(ACTIONS, { actionIds: ["brew_potion"] });
  assert.ok(!unknown.ok);
  assert.equal(unknown.reasonCode, "plan_shape_unknown_action:brew_potion");
  // The ids it offers are the vocabulary's own head, bounded: a wrong name teaches without spending the turn on all of it.
  assert.deepEqual(
    unknown.legalActionIds,
    ACTIONS.slice(0, 20).map((action) => action.actionId),
  );
  const unknownFamily = planShape(ACTIONS, { family: "brewing" });
  assert.ok(!unknownFamily.ok);
  assert.equal(unknownFamily.reasonCode, "plan_shape_unknown_family:brewing");
  assert.deepEqual(unknownFamily.legalFamilies, ["fixture_family"]);
});

/**
 * The companion used to guess the tool (`scythe` for weeds, `pickaxe` for rocks) and the slot from tool order, and got
 * ``cut_weeds`` right by luck and ``break_rock_source`` wrong. So the shape answer carries the tool the surface itself
 * declares - for every action, never omitted - and never invents one for an action whose surface is silent.
 */
test("plan_shape reports the tool the surface declares, and tool_requirement_undeclared when it declares none", () => {
  const withClaims = (actionId: string, claims: readonly Readonly<{ key: string; value: string }>[]) =>
    Object.freeze({
      actionId,
      familyId: "resource_gathering",
      identityVersion: 1,
      lifecycle: "live_verified" as const,
      kind: "execution" as const,
      descriptor: Object.freeze({
        argumentSchema: {
          x: { type: "integer" },
          y: { type: "integer" },
          slot: { type: "integer" },
          expectedTargetId: { type: "string" },
        },
        resourceTemplate: Object.freeze({ claims: Object.freeze(claims.map((claim) => Object.freeze(claim))) }),
      }),
    });
  const actions = planActionsFromRegistrations([
    // The Mod's own two words for the level half of a `tool:<category>` claim, verbatim from its claim value.
    withClaims("cut_weeds", [
      { key: "embodied_actor", value: "ScopePlayer" },
      { key: "tool:scythe", value: "AnyUpgrade" },
    ]),
    withClaims("break_rock", [
      { key: "embodied_actor", value: "ScopePlayer" },
      { key: "tool:pickaxe", value: "BasicOnly" },
    ]),
    // Declares its embodied actor and nothing about a tool: the surface is silent, and the answer says so by name.
    withClaims("chop_tree", [{ key: "embodied_actor", value: "ScopePlayer" }]),
    // A word the Host cannot translate is passed through as declared rather than dropped or guessed at.
    withClaims("dig_artifact_spot", [{ key: "tool:hoe", value: "SomeFutureWord" }]),
  ]);

  const shapeOf = (actionId: string) => {
    const shape = planShape(actions, { actionIds: [actionId] });
    assert.ok(shape.ok, `${actionId} is plannable`);
    return shape.actions[0]!.toolRequirement;
  };
  assert.deepEqual(shapeOf("cut_weeds"), {
    declared: true,
    category: "scythe",
    upgradeRequirement: "AnyUpgrade",
    minimumUpgradeLevel: 0,
    maximumUpgradeLevel: null,
  });
  // "the basic one": the Mod refuses an upgraded pickaxe by name, so a bare `minimumUpgradeLevel` would be a lie.
  assert.deepEqual(shapeOf("break_rock"), {
    declared: true,
    category: "pickaxe",
    upgradeRequirement: "BasicOnly",
    minimumUpgradeLevel: 0,
    maximumUpgradeLevel: 0,
  });
  assert.deepEqual(shapeOf("chop_tree"), { declared: false, reasonCode: "tool_requirement_undeclared" });
  assert.deepEqual(shapeOf("dig_artifact_spot"), {
    declared: true,
    category: "hoe",
    upgradeRequirement: "SomeFutureWord",
    minimumUpgradeLevel: null,
    maximumUpgradeLevel: null,
  });

  // The tool is read off claims only: no category is ever fabricated from an action id. On the artifact's own
  // vocabulary each action answers with the `tool:<category>` claim it publishes, and the one that publishes none
  // answers `tool_requirement_undeclared` - the requirement is read from the surface, never invented from an action id.
  assert.ok(
    ACTIONS.some((action) => action.toolRequirement.declared),
    "the surface declares a tool on some action",
  );
  assert.ok(
    ACTIONS.some((action) => !action.toolRequirement.declared),
    "the surface is silent about a tool on some action",
  );
  for (const action of ACTIONS) {
    assert.ok("toolRequirement" in action, `${action.actionId} carries the field rather than omitting it`);
    const claim = surfaceClaims(action.actionId).find((candidate) => candidate.key.startsWith("tool:"));
    if (claim === undefined) {
      assert.deepEqual(
        action.toolRequirement,
        { declared: false, reasonCode: "tool_requirement_undeclared" },
        `${action.actionId} publishes no tool claim, so the answer is the surface's silence`,
      );
      continue;
    }
    const requirement = action.toolRequirement;
    assert.ok(requirement.declared, `${action.actionId} publishes ${claim.key}`);
    assert.equal(requirement.category, claim.key.slice("tool:".length));
    assert.equal(requirement.upgradeRequirement, claim.value);
  }
});

/**
 * "Is the scythe equipped" cannot be judged statically and the slot index cannot be guessed: the Mod publishes the held
 * tool and the pack's tool slots, so a script reads both from the snapshot it was handed instead of inventing a slot.
 */
test("a script reads the held tool and its slot from the snapshot instead of guessing a slot index", () => {
  // The surface's claim says WHICH tool (`tool:scythe`); the slot stays the actor's own state, read here from the
  // snapshot. Nothing is emitted on the plan for the requirement: the builder writes the call the script wrote.
  const nodes = nodesOf(
    compile(
      `
const held = snapshot.currentTool;
const slot = (snapshot.toolSlots ?? []).find((entry) => entry.label === held);
if (slot === undefined) throw new Error("held_tool_has_no_slot");
builder.cut_weeds({ x: snapshot.tile.x, y: snapshot.tile.y, slot: slot.slot, expectedTargetId: "weed_01" });
`,
      { currentTool: "(T)Scythe", toolSlots: [{ slot: 3, label: "(T)Scythe" }] },
    ),
  );
  assert.deepEqual(nodes[0]!.arguments.slot, { type: "integer", canonicalValue: "3" });
  // One node for one call: declaring the tool is what the surface does, and it is not a step of its own.
  assert.deepEqual(
    nodes.map((node) => node.actionId),
    ["cut_weeds"],
  );
});

/** A live ResourceClump target: where the surface lets the TARGET itself name the tool a hit needs. */
function debris(targetId: string, slot: number, toolKind: string) {
  return { targetId, slot, toolKind, requiredUpgradeLevel: 0, x: 11, y: 12, parentSheetIndex: 600, health: 2 };
}

const TOOL_PACK = [
  { slot: 0, label: "(T)Axe", upgradeLevel: 0 },
  { slot: 3, label: "(T)Pickaxe", upgradeLevel: 0 },
] as const;

test("a plan names a chest and one of the items inside it, out of the container's own state", () => {
  // The round trip the ruling is about: `chests` is entity state, and the two actions take their own safe slice out
  // of it - the container's published id and the item id. Nothing here flattens: the plan reads the container, then
  // decides.
  //
  // These arguments were `slot`, `x`, `y` and `expectedTargetId` until the container became an entity. The compiler
  // refused the old shape with `plan_script_unknown_argument:chest_retrieve.slot`, which is the correct answer and the
  // reason this assertion is worth keeping: it reads the catalog instead of restating a shape by hand.
  const nodes = nodesOf(
    compile(
      `
for (const chest of (snapshot.chests ?? []).slice(0, 1)) {
  if (builder.isFull()) break;
  for (const item of chest.items) {
    if (item.qualifiedItemId !== "(O)388") continue;
    builder.chest_retrieve({ chestId: chest.chestId, expectedQualifiedItemId: item.qualifiedItemId });
  }
}
`,
      {
        enabledActionIds: ["chest_retrieve"],
        chests: [
          {
            chestId: "chest_0123456789abcdef",
            x: 9,
            y: 10,
            displayName: "Chest",
            isFridge: false,
            items: [
              { slot: 0, qualifiedItemId: "(O)388", displayName: "Wood", stack: 40 },
              { slot: 1, qualifiedItemId: "(O)390", displayName: "Stone", stack: 7 },
            ],
          },
        ],
      },
    ),
  );
  assert.deepEqual(
    nodes.map((node) => node.actionId),
    ["chest_retrieve"],
  );
  // The node carries the container id and the item id, and nothing else: a tile and a pack slot were the flattened
  // shape's arguments, and the container is now the entity those two facts belong to.
  assert.deepEqual(nodes[0]!.arguments, {
    chestId: { type: "string", canonicalValue: "chest_0123456789abcdef" },
    expectedQualifiedItemId: { type: "string", canonicalValue: "(O)388" },
  });
  // The plan is one the Mod accepts, so the chest’s own id is a legal target id and not a shape only this compiler
  // would produce.
  assert.equal(
    validateBodyProgramCandidateRequest({ programId: planProgramId("session_a", 11, nodes), nodes }),
    null,
    "the compiled plan must be one the Mod accepts",
  );
  // A script may see EVERY item a container holds: the mirror is not shortened on the way in, so a loop over
  // `chest.items` reaches the last one exactly as the Mod published it.
  const everyItem = nodesOf(
    compile(
      `
for (const chest of (snapshot.chests ?? []).slice(0, 1)) {
  for (const item of chest.items) {
    builder.move_to_tile({ x: chest.x + item.slot, y: chest.y });
  }
}
`,
      {
        enabledActionIds: ["move_to_tile"],
        chests: [
          {
            chestId: "chest_0123456789abcdef",
            x: 9,
            y: 10,
            displayName: "Chest",
            isFridge: false,
            // THE WHOLE CONTAINER, UP TO THE PLAN'S OWN NODE BOUND. This was 33 - the step count the receiver's
            // `too_many_edges` bound worked out to - because a 256-item fixture could not be a program. That clause is
            // gone, so the fixture reads `MAX_PLAN_NODES` again and this case is about the mirror, not about a bound.
            items: Array.from({ length: MAX_PLAN_NODES }, (_, slot) => ({
              slot,
              qualifiedItemId: `(O)${100 + slot}`,
              displayName: `Item ${slot}`,
              stack: 1,
            })),
          },
        ],
      },
    ),
  );
  assert.equal(
    everyItem.length,
    MAX_PLAN_NODES,
    "every item of a container is visible to the script up to the plan's node bound",
  );
  assert.equal(
    JSON.stringify(everyItem[MAX_PLAN_NODES - 1]!.arguments.x),
    JSON.stringify({ type: "integer", canonicalValue: String(9 + MAX_PLAN_NODES - 1) }),
    "the last item of the container is reachable, so the mirror was not shortened",
  );
});

/**
 * AN ACTION THAT DECLARES NO `slot` HAS NOTHING FOR `equipFor` TO ANSWER, AND IS TOLD SO BY NAME.
 *
 * <p>
 * MEASURED in one real paired session (`.tmp/mp-loop-verify-rerun`, 2026-12-09, 92 turns, 84 tool calls): the plan looped
 * over `snapshot.cropTargets` and wrote
 * `const s = (builder.equipFor('water_crop', c) || {}).slot; water_crop({ x: c.x, y: c.y, slot: s, ... });`. `water_crop`
 * declares `x, y, expectedTargetId, charge` - no `slot` - so all 16 calls in that loop were refused
 * `plan_script_unknown_argument:water_crop.slot`, 11 of the run's 32 dropped steps. The habit was this helper's own: it
 * ANSWERED the can's slot for an action whose call cannot carry one, and the answer travelled into the call.
 * </p>
 *
 * <p>
 * THE POPULATION IS THE VOCABULARY, not a list of actions: every plannable action is judged by its OWN declarations, and a
 * zero on either side FAILS - a check that examined only one side agrees with itself.
 * </p>
 */
test("equipFor refuses an action that declares no slot, by name, over the whole vocabulary", () => {
  const faults: string[] = [];
  const withoutSlot: string[] = [];
  let withSlot = 0;
  for (const action of ACTIONS) {
    const carriesSlot = action.arguments.some((argument) => argument.name === "slot");
    const result = compile(`builder.equipFor('${action.actionId}');`);
    const code = result.status === "compiled" ? "compiled" : result.reasonCode;
    const naming = `plan_script_equip_for_action_takes_no_slot:${action.actionId}`;
    if (carriesSlot) {
      withSlot += 1;
      if (code === naming) faults.push(`${action.actionId} declares a slot and was refused as if it did not`);
      continue;
    }
    withoutSlot.push(action.actionId);
    if (code !== naming) faults.push(`${action.actionId} declares no slot, answered ${code} instead of ${naming}`);
  }
  assert.ok(
    withSlot > 0 && withoutSlot.length > 0,
    `blocked: the vocabulary must carry both kinds (${String(withSlot)} with a slot, ${String(withoutSlot.length)} without): examined ${String(ACTIONS.length)}`,
  );
  assert.deepEqual(
    faults,
    [],
    `${faults.join("\n")}\nexamined ${String(ACTIONS.length)} actions, ${String(withoutSlot.length)} of them without a slot`,
  );
  // The measured member, by name, so a vocabulary that gained a `slot` on `water_crop` would be a fact this test reports
  // rather than a silent loss of the case it exists for.
  assert.ok(withoutSlot.includes("water_crop"), `water_crop is one of them: ${withoutSlot.join(", ")}`);
});

/**
 * THE SESSION'S OWN LOOP, AND THE ONE EDIT THAT FIXES IT.
 *
 * `equipFor` writes no step for ANY action - a tool handler selects its own declared tool when it runs - so the call is
 * not a step the author would lose: it is a number. For an action that declares no `slot` there is no number to answer, so
 * the call is refused by name and the action's own call is told to be written again without the key. What the author
 * reads back is both halves, in the order she wrote them.
 */
test("the loop that threaded equipFor's answer is named twice, and the loop written without the key waters", () => {
  const can = {
    toolSlots: WATERING_CAN_PACK,
    wateringCanFacts: [WATERING_CAN],
    cropTargets: [crop("crop_01", 11, 10), crop("crop_02", 12, 11)],
  };
  const threaded = compile(
    `for (const c of snapshot.cropTargets ?? []) {
  const s = (builder.equipFor('water_crop', c) || {}).slot;
  builder.water_crop({ x: c.x, y: c.y, slot: s, expectedTargetId: c.targetId, charge: 0 });
}`,
    can,
  );
  assert.deepEqual(
    rejectionsOf(threaded).map(({ call, actionId, reasonCode }) => [call, actionId, reasonCode]),
    [
      [1, "water_crop", "plan_script_equip_for_action_takes_no_slot:water_crop"],
      [
        2,
        "water_crop",
        "plan_script_unknown_argument:water_crop.slot:allowed:x,y,expectedTargetId,charge:declared_by:use_raft,plant_seed,fertilize_tile:resend_without:slot",
      ],
      [3, "water_crop", "plan_script_equip_for_action_takes_no_slot:water_crop"],
      [
        4,
        "water_crop",
        "plan_script_unknown_argument:water_crop.slot:allowed:x,y,expectedTargetId,charge:declared_by:use_raft,plant_seed,fertilize_tile:resend_without:slot",
      ],
    ],
    "the equip call has nothing to answer and the step beside it names a key the action does not take",
  );
  assert.deepEqual(
    accountOf(threaded).acceptedSteps,
    [],
    "no step of that loop was a step: the refusal is the whole of it",
  );
  // THE EDIT IS DELETING BOTH: the equip call, which had nothing to answer, and the key, which the action does not take.
  const corrected = compile(WATERING_STEPS, can);
  assert.equal(corrected.status, "compiled", "the same loop written without the equip call is a program");
  const nodes = nodesOf(corrected);
  assert.deepEqual(
    nodes.map((node) => node.actionId),
    ["water_crop", "water_crop"],
    "two waterings and no equip step: dropping the call lost nothing, because it wrote nothing",
  );
  // THE CAN IS STILL THE ONE SHE SWINGS: no argument of the node carries a slot, and the surface's own claim is what puts
  // the can in her hand - the handler selects its declared tool itself, which is why the removed call owed no step.
  assert.deepEqual(Object.keys(nodes[0]!.arguments).sort(), ["charge", "expectedTargetId", "x", "y"]);
  assert.ok(
    surfaceClaims("water_crop").some((claim) => claim.key === "tool:watering_can"),
    "the surface declares the can for water_crop, so the action itself is where the tool is selected",
  );
  assert.equal(
    validateBodyProgramCandidateRequest({ programId: planProgramId("session_a", 11, nodes), nodes }),
    null,
    "the Mod accepts the program without any equip step in it",
  );
});

/**
 * THE REFUSAL CARRIES WHAT THE ACTION DOES DECLARE, so the answer is a correction and not only a prohibition.
 *
 * It is raised before the tool requirement is read, because the reason is the missing `slot` - not the surface's silence
 * about a tool, which is a different defect with a different remedy and would invite a guessed slot.
 */
test("the no-slot refusal names the arguments and claims the action really declares", () => {
  const result = compile("builder.equipFor('water_crop');", { toolSlots: WATERING_CAN_PACK });
  assert.equal(refusalOf(result), "plan_script_equip_for_action_takes_no_slot:water_crop");
  assert.deepEqual(
    requirementOf(result)?.requiredArguments.map((argument) => argument.name),
    ["x", "y", "expectedTargetId", "charge"],
    "the arguments the action really takes, so the call is rewritten in one edit",
  );
  assert.ok(
    requirementOf(result)?.resourceClaims.some((claim) => claim.key === "tool:watering_can"),
    "the refusal says the surface claims the can for this action, which is where the equipping happens",
  );
  assert.equal(requirementOf(result)?.targetFamily, "cropTargets");
  // NO TOOL CLAIM AND NO `slot` EITHER: the reason is the missing slot, and it is said the same way for a plain walk.
  assert.equal(
    refusalOf(compile("builder.equipFor('move_to_tile');")),
    "plan_script_equip_for_action_takes_no_slot:move_to_tile",
  );
});
test("equipFor answers the slot the target declares and writes no step before the action", () => {
  const result = compile(
    `const slot = builder.equipFor('break_rock');
builder.break_rock({ slot, x: 11, y: 12, expectedTargetId: 'rock_01' });`,
    {
      currentTool: "(T)Axe",
      currentToolSlot: 0,
      toolSlots: [
        { slot: 0, label: "(T)Axe", upgradeLevel: 0, category: "axe" },
        { slot: 3, label: "(T)Pickaxe", upgradeLevel: 0, category: "pickaxe" },
      ],
    },
  );
  // NO PRELUDE: the action takes the pickaxe its own claim declares when it runs and puts the axe back afterwards, so a
  // step written before it would be undone by it. The plan is the action alone.
  assert.deepEqual(
    nodesOf(result).map((node) => [node.nodeId, node.actionId, node.dependsOn]),
    [["n01", "break_rock", []]],
  );
  // The action names the target's OWN slot, which is the value equipFor answered.
  assert.deepEqual(nodesOf(result)[0]!.arguments.slot, { type: "integer", canonicalValue: "3" });
  assert.deepEqual(
    accountOf(result).noStepNeeded,
    ["n01:equip_for:answered_the_slot"],
    "the call is named as one that answered a slot rather than dropped",
  );
  assert.equal(
    validateBodyProgramCandidateRequest({
      programId: planProgramId("session_a", 11, nodesOf(result)),
      nodes: nodesOf(result),
    }),
    null,
    "the compiled plan must be one the Mod accepts",
  );
});

test("equipFor answers a slot a surface claim cannot resolve, and still writes no step", () => {
  const result = compile(
    `
for (const animal of snapshot.animalProductTargets ?? []) {
  const slot = builder.equipFor('collect_animal_product', animal);
  builder.collect_animal_product({ slot, x: animal.x, y: animal.y, expectedTargetId: animal.targetId });
}
`,
    {
      currentTool: "(T)MilkPail",
      currentToolSlot: 3,
      toolSlots: TOOL_PACK,
      animalProductTargets: [
        {
          targetId: "animal_product_01",
          slot: 3,
          x: 12,
          y: 9,
          animalType: "White Cow",
          qualifiedProduceItemId: "(O)184",
          displayName: "Cow Milk",
          toolKind: "milk_pail",
          produceStack: 1,
        },
      ],
    },
  );
  // The family that publishes its tool on the TARGET rather than in a claim answers through the target's own slot, and
  // the action is still the only node.
  assert.deepEqual(
    nodesOf(result).map((node) => [node.nodeId, node.actionId, node.dependsOn]),
    [["n01", "collect_animal_product", []]],
  );
  assert.deepEqual(nodesOf(result)[0]!.arguments.slot, { type: "integer", canonicalValue: "3" });
  assert.deepEqual(accountOf(result).noStepNeeded, ["n01:equip_for:answered_the_slot"]);
});

/**
 * A CALL THAT ANSWERED A SLOT IS NAMED, NOT COUNTED AS A STEP.
 *
 * `equipFor` answers the slot the action must name and writes nothing, because the action equips its own declared tool
 * when it runs. That is the compiler thinking about her call - which is a different fact from "the compiler ignored my
 * step", and the only way she can tell them apart is being told which one happened.
 */
test("a call that answered a slot is named as such, and the step beside it is not", () => {
  const result = compile(
    "const slot = builder.equipFor('cut_weeds');\nbuilder.cut_weeds({ x: 5, y: 6, slot, expectedTargetId: 'weed_01' });",
    { currentToolSlot: 3, toolSlots: [{ slot: 3, label: "(W)47", upgradeLevel: 0, category: "scythe" }] },
  );
  assert.deepEqual(
    nodesOf(result).map((node) => node.actionId),
    ["cut_weeds"],
    "the plan is the cut alone: an equip step written before it would be undone by it",
  );
  assert.deepEqual(accountOf(result).noStepNeeded, ["n01:equip_for:answered_the_slot"]);
  assert.deepEqual(accountOf(result).acceptedSteps, ["n02:cut_weeds@5,6"], "the cut itself is the step that compiled");
  assert.deepEqual(accountOf(result).dropped, []);
});

/**
 * NO EQUIP STEP, HOWEVER MANY TIMES THE PROGRAMME ASKS.
 *
 * Measured 2026-11-20 (`round83`): a 32-node weed programme carried 12 `equip_tool` nodes and every one of them answered
 * `already_equipped` - the scythe went into the hand at the programme's first equip and stayed there, because each work
 * node restores the selection it found. `round99` spent sixteen of them in one plan, each a dispatched turn the world
 * advanced through, and not one of them changed which tool any following step used.
 *
 * The count is the property: N calls for one tool, ZERO steps and N named slot answers.
 */
test("no equip step per programme: asking for the same tool at every work node writes no equip step at all", () => {
  const result = compile(
    `
for (const weed of snapshot.weedTargets ?? []) {
  const slot = builder.equipFor('cut_weeds');
  builder.cut_weeds({ x: weed.x, y: weed.y, slot, expectedTargetId: weed.targetId });
}
`,
    {
      currentToolSlot: 0,
      toolSlots: [
        { slot: 0, label: "(T)Axe", upgradeLevel: 0, category: "axe" },
        { slot: 3, label: "(W)47", upgradeLevel: 0, category: "scythe" },
      ],
      weedTargets: [
        { targetId: "weed_01", location: "Farm", x: 5, y: 6, health: 1 },
        { targetId: "weed_02", location: "Farm", x: 6, y: 6, health: 1 },
        { targetId: "weed_03", location: "Farm", x: 7, y: 6, health: 1 },
        { targetId: "weed_04", location: "Farm", x: 8, y: 6, health: 1 },
      ],
    },
  );
  assert.deepEqual(
    nodesOf(result).map((node) => node.actionId),
    ["cut_weeds", "cut_weeds", "cut_weeds", "cut_weeds"],
    "four cuts and not one equip step, even though the axe was in hand when the plan was written",
  );
  assert.deepEqual(accountOf(result).noStepNeeded, [
    "n01:equip_for:answered_the_slot",
    "n03:equip_for:answered_the_slot",
    "n05:equip_for:answered_the_slot",
    "n07:equip_for:answered_the_slot",
  ]);
  // Every cut still names the slot its own call answered: writing no step must not lose the half the plan uses.
  for (const node of nodesOf(result)) assert.deepEqual(node.arguments.slot, { type: "integer", canonicalValue: "3" });
});

/**
 * Two tools in one programme are still two slot answers and no steps.
 *
 * The half that USED to matter - a second tool owed a second equip - is gone with the step itself: each action takes its
 * own declared tool at execution, so the programme never has to move her hand at all.
 */
test("two tools in one programme are two slot answers, and neither writes a step", () => {
  const result = compile(
    `const scythe = builder.equipFor('cut_weeds');
builder.cut_weeds({ x: 5, y: 6, slot: scythe, expectedTargetId: 'weed_01' });
const hoe = builder.equipFor('dig_artifact_spot');
builder.dig_artifact_spot({ x: 7, y: 6, slot: hoe, expectedTargetId: 'artifact_spot_01' });`,
    {
      currentToolSlot: 0,
      toolSlots: [
        { slot: 0, label: "(T)Axe", upgradeLevel: 0, category: "axe" },
        { slot: 3, label: "(W)47", upgradeLevel: 0, category: "scythe" },
        { slot: 5, label: "(T)Hoe", upgradeLevel: 0, category: "hoe" },
      ],
    },
  );
  assert.deepEqual(
    nodesOf(result).map((node) => [
      node.actionId,
      (node.arguments.slot as unknown as { canonicalValue?: string } | undefined)?.canonicalValue ?? null,
    ]),
    [
      ["cut_weeds", "3"],
      ["dig_artifact_spot", "5"],
    ],
    "each action names the slot its own tool sits in, and no step precedes either",
  );
  assert.deepEqual(accountOf(result).noStepNeeded, [
    "n01:equip_for:answered_the_slot",
    "n03:equip_for:answered_the_slot",
  ]);
});

/**
 * `cut_weeds` declares `tool:scythe` on the surface, so the helper must honour that claim: the slot it answers is the
 * scythe's, and when the pack publishes no categories the refusal names the CATEGORY it could not resolve - never
 * "requirement undeclared", which would be a false statement about a claim the surface makes.
 */
test("equipFor resolves the declared category from the pack, and names the category when no slot publishes it", () => {
  // The scythe is in slot 3 whichever tool is in her hand, and the plan is the action alone either way.
  const declared = compile(
    "const slot = builder.equipFor('cut_weeds'); builder.cut_weeds({ x: 5, y: 6, slot, expectedTargetId: 'weed_01' });",
    {
      currentToolSlot: 3,
      toolSlots: [
        { slot: 0, label: "(T)Axe", upgradeLevel: 0, category: "axe" },
        { slot: 3, label: "(W)47", upgradeLevel: 0, category: "scythe" },
      ],
    },
  );
  assert.deepEqual(
    nodesOf(declared).map((node) => node.actionId),
    ["cut_weeds"],
  );

  // The axe is held instead: the answer is the scythe's slot, and still no step is written before the cut.
  const notHeld = compile(
    "const slot = builder.equipFor('cut_weeds'); builder.cut_weeds({ x: 5, y: 6, slot, expectedTargetId: 'weed_01' });",
    {
      currentToolSlot: 0,
      toolSlots: [
        { slot: 0, label: "(T)Axe", upgradeLevel: 0, category: "axe" },
        { slot: 3, label: "(W)47", upgradeLevel: 0, category: "scythe" },
      ],
    },
  );
  assert.deepEqual(
    nodesOf(notHeld).map((node) => node.actionId),
    ["cut_weeds"],
  );
  assert.deepEqual(nodesOf(notHeld)[0]!.arguments.slot, { type: "integer", canonicalValue: "3" });

  // The pack is older than the claim: no slot says `scythe`, so the refusal names that, not the requirement.
  const packWithoutCategories = compile("builder.equipFor('cut_weeds');", {
    currentToolSlot: 0,
    toolSlots: TOOL_PACK,
  });
  assert.equal(refusalOf(packWithoutCategories), "plan_script_tool_slot_unresolved:cut_weeds:scythe");

  // A weed target declares no tool, so passing one cannot stand in for the claim either.
  assert.equal(
    refusalOf(
      compile("builder.equipFor('cut_weeds', snapshot.weedTargets[0]);", {
        weedTargets: [{ targetId: "weed_01", location: "Farm", x: 5, y: 6, health: 1 }],
      }),
    ),
    "plan_script_tool_slot_unresolved:cut_weeds:scythe",
  );
  // An id the vocabulary does not have answers with that name, and the host adds the ids it DOES have.
  assert.equal(refusalOf(compile("builder.equipFor('brew_potion');")), "plan_script_unknown_action:brew_potion");
});

/**
 * THE VOCABULARY HAS NO `equip_tool` STEP, AND REFUSES IT BY NAME.
 *
 * A step that equips is undone by the step it precedes: every tool handler selects the tool its own `tool:<category>`
 * claim declares when it runs and puts the previous hand back in its `finally`, so an equip node written before
 * `cut_weeds`, `break_rock`, `chop_tree`, `till_soil` or `water_crop` changes nothing about it while spending a dispatched
 * turn (`round99`: sixteen of them in one plan). The action is still mounted - the surface below still publishes it, a
 * gesture the player can ask for on its own - and what is gone is only the step.
 */
test("a plan cannot write an equip_tool step, and the refusal names the reason", () => {
  assert.equal(
    refusalOf(compile("builder.equip_tool({ tool: 'scythe' });")),
    "plan_script_equip_undone_by_the_step_it_precedes:equip_tool",
  );
  // Refused as ONE CALL, not as the whole script: the steps beside it are still enumerated, so the correction is one
  // deletion and one resubmission rather than a plan she has to rewrite blind.
  const besideIt = compile(
    "builder.equip_tool({ tool: 'scythe' });\nbuilder.cut_weeds({ x: 5, y: 6, expectedTargetId: 'weed_01' });",
    { toolSlots: [{ slot: 3, label: "(W)47", upgradeLevel: 0, category: "scythe" }] },
  );
  assert.equal(besideIt.status, "partial");
  assert.deepEqual(
    nodesOf(besideIt).map((node) => node.actionId),
    ["cut_weeds"],
  );
  const droppedBesideIt = accountOf(besideIt).dropped;
  assert.deepEqual(droppedBesideIt, ["n01:equip_tool:plan_script_equip_undone_by_the_step_it_precedes:equip_tool"]);
  // The action itself is not withdrawn: it is still a published action of the Mod, reachable outside a plan.
  assert.ok(
    SURFACE.some((action) => action.actionId === "equip_tool"),
    "equip_tool stays a mounted gesture: the plan vocabulary is what refuses it, not the surface",
  );
});

test("a published argument description reaches the plan shape, because the Mod owns the meaning", () => {
  // Measured 2026-10-29: `PLAN_TOOL_SLOT_MEANING` said a `slot` is "never a backpack index". All thirteen actions that
  // take a `slot` read `Game1.player.Items[slot]` - it IS a backpack index - and three of them additionally require it
  // to equal `Farmer.CurrentToolIndex`. One Host-side sentence could not be true for both families, so the meaning now
  // travels per argument, from the handler that enforces it.
  const withDescription: readonly ActionRegistration[] = [
    Object.freeze({
      actionId: "cut_weeds",
      familyId: "resource_gathering",
      identityVersion: 1,
      lifecycle: "live_verified" as ActionRegistration["lifecycle"],
      kind: "execution" as ActionRegistration["kind"],
      descriptor: {
        arguments: [
          { name: "x", type: "integer" },
          { name: "y", type: "integer" },
          { name: "slot", type: "integer", description: "The TOOL's backpack slot, which must also be the held one." },
        ],
      },
    }),
  ];
  const [action] = planActionsFromRegistrations(withDescription);
  assert.ok(action, "the action is plannable");
  assert.deepEqual(
    action.arguments.map((argument) => argument.name),
    ["x", "y", "slot"],
  );
  assert.equal(
    action.arguments[2]?.description,
    "The TOOL's backpack slot, which must also be the held one.",
    "the Mod's own words for the argument survive into what a plan shape answers",
  );
  // An argument the surface does not describe stays UNDESCRIBED rather than becoming an empty string: absent is how a
  // surface says "the name is the whole story", and an empty description would be a label that says nothing.
  assert.equal(action.arguments[0]?.description, undefined);
  assert.equal("description" in (action.arguments[0] ?? {}), false);
});

test("the surface artifact carries a slot description for every action whose slot has a rule", () => {
  // The artifact is what the Mod publishes and the Host reads, so this is the one place the two sides are compared.
  // It fails by NAME when a `slot` argument loses its description, which is the drift the previous design could not
  // detect: a Host paragraph is not compared against anything.
  const slotActions = SURFACE.filter((action) => action.argumentSchema?.slot !== undefined);
  assert.ok(slotActions.length > 0, "the surface declares actions with a slot argument");
  const described = slotActions.filter((action) => (action.argumentSchema?.slot?.description ?? "").length > 0);
  assert.deepEqual(
    slotActions
      .filter((action) => (action.argumentSchema?.slot?.description ?? "").length === 0)
      .map((action) => action.actionId),
    [],
    "every action whose `slot` has a rule states that rule in its own words; an undescribed one is a guess the model makes",
  );
  assert.ok(described.length === slotActions.length);
});

/**
 * The plan tool's description must name exactly the actions this session publishes - and both directions of that
 * comparison are DERIVED, never hand-maintained.
 *
 * The defect the gate exists for is a description that says "every action you can take is a builder method" and names
 * none. Measured 2026-10-28 (`round6`): the companion reached 22:00 without dispatching `advance_day`, wrote goodnight
 * dialogue instead, and its own thinking recorded that it did not know the action was called and would not guess; the
 * engine passed it out at 02:00 onto a standing ShippingMenu. A name it can read costs nothing; a name one tool call
 * away is a round-trip it may decline to pay, and declining it degenerates to single steps or to dialogue.
 *
 * The published side is the Mod catalog: the surface artifact for ids, lifecycles, kinds and arguments, and the Mod's
 * own registration list for the family each action belongs to. The described side is read back out of the description
 * string production hands the model. A published action the description omits, a described id the catalog does not
 * publish, and an action listed under the wrong family each fail here, by name.
 */
const MOD_REGISTRATIONS = readFileSync(
  resolve(hostRoot, "../integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs"),
  "utf8",
);

/** actionId -> familyId exactly as the Mod declares them, from its one registration list. */
function modFamiliesOfActions(): ReadonlyMap<string, string> {
  const body = MOD_REGISTRATIONS.match(/\bRegistrations\b\s*=\s*Array\.AsReadOnly\(new\[\]\s*\{([\s\S]*?)\}\);/u)?.[1];
  assert.ok(body !== undefined, "the Mod's registration list must be readable from its own source");
  const families = new Map<string, string>();
  for (const entry of body.split(/(?=\b(?:E|R|Registration)\()/u)) {
    const match = entry.match(/\b(?:E|R|Registration)\(\s*"([a-z][a-z0-9_]{1,127})",\s*"([a-z][a-z0-9_]{1,127})"/u);
    if (match?.[1] !== undefined && match[2] !== undefined) families.set(match[1], match[2]);
  }
  return families;
}

const MOD_FAMILY_OF_ACTION = modFamiliesOfActions();

/** The surface artifact's registrations, each carrying the family the Mod really declares for it. */
const CATALOG_REGISTRATIONS: readonly ActionRegistration[] = SURFACE.map((action) => {
  const familyId = MOD_FAMILY_OF_ACTION.get(action.actionId);
  assert.ok(
    familyId !== undefined,
    `${action.actionId} is on the published surface but the Mod's registration list declares no family for it`,
  );
  return Object.freeze({
    actionId: action.actionId,
    familyId,
    identityVersion: 1,
    lifecycle: action.lifecycle as ActionRegistration["lifecycle"],
    kind: action.kind as ActionRegistration["kind"],
    ...(action.argumentSchema === undefined
      ? {}
      : {
          descriptor: {
            argumentSchema: action.argumentSchema,
            outputFacts: action.outputFacts ?? {},
            ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
          },
        }),
  });
});

const CATALOG_ACTIONS = planActionsFromRegistrations(CATALOG_REGISTRATIONS);

/**
 * One row of the vocabulary block: the action id and the argument names printed beside it, or `undefined` when the row
 * carries no argument list at all.
 */
type DescribedRow = Readonly<{ actionId: string; arguments: readonly string[] | undefined }>;

/**
 * The vocabulary block read back out of the description: `family: id(args), id(args)` per line, in the order it prints.
 *
 * Only a line that starts with one family id and a colon is a vocabulary line, so neither the prose nor the script
 * example - both of which end a sentence and then a colon - can be mistaken for one. A row WITHOUT parentheses is parsed
 * rather than skipped: that shape is the defect the argument gate is written for, and a parser that demanded parentheses
 * would report it as a missing action instead of a row that says nothing about what it takes.
 */
function describedVocabulary(description: string): ReadonlyMap<string, readonly DescribedRow[]> {
  const vocabulary = new Map<string, readonly DescribedRow[]>();
  for (const line of description.split("\n")) {
    const match = /^([a-z][a-z0-9_]*): (.+)$/u.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) continue;
    assert.equal(vocabulary.has(match[1]), false, `the description lists the family ${match[1]} twice`);
    const rows: DescribedRow[] = [];
    for (const row of match[2].matchAll(/([a-z][a-z0-9_]*)(?:\(([^)]*)\))?/gu))
      rows.push(
        Object.freeze({
          actionId: row[1]!,
          arguments: row[2] === undefined ? undefined : Object.freeze(row[2] === "" ? [] : row[2].split(",")),
        }),
      );
    // A row this reader cannot put back together is a row it would silently stop covering, so the whole line must be the
    // list of calls it was read as - the same `id(a,b), id2()` the renderer prints.
    assert.equal(
      rows
        .map((row) => (row.arguments === undefined ? row.actionId : `${row.actionId}(${row.arguments.join(",")})`))
        .join(", "),
      match[2],
      `${match[1]}'s vocabulary line is not the list of builder calls this gate reads`,
    );
    vocabulary.set(match[1], Object.freeze(rows));
  }
  return vocabulary;
}

test("the plan description names every action this session publishes, under the family the Mod declares, and no other", () => {
  assert.ok(CATALOG_ACTIONS.length > 0, "the catalog publishes plannable actions");
  const described = describedVocabulary(planWorkDescription(CATALOG_ACTIONS));
  assert.ok(described.size > 0, "the description carries the action vocabulary at all");

  const published = new Set(CATALOG_ACTIONS.map((action) => action.actionId));
  const describedIds = new Set([...described.values()].flat().map((row) => row.actionId));

  // Direction 1: a published action the description never names. This is the `advance_day` defect - the companion held
  // a description that claimed the whole surface and could not read a single name out of it.
  assert.deepEqual(
    [...published].filter((actionId) => !describedIds.has(actionId)).sort(),
    [],
    "every action the session publishes is named in the plan tool's description",
  );
  // Direction 2: a name in the description that this session does not publish. A stale id is worse than a missing one:
  // the companion writes `builder.<thatName>` and is only refused after paying for the call.
  assert.deepEqual(
    [...describedIds].filter((actionId) => !published.has(actionId)).sort(),
    [],
    "the plan tool's description names no action this session does not publish",
  );
  // The grouping is the Mod's own, not a Host invention: each family lists exactly the actions declared in it, so an
  // action filed under the wrong family fails by name instead of merely appearing somewhere.
  assert.deepEqual(
    [...described.keys()].sort(),
    [...new Set(CATALOG_ACTIONS.map((action) => action.familyId))].sort(),
    "the description's families are exactly the families the Mod declares for its plannable actions",
  );
  for (const [familyId, members] of described)
    assert.deepEqual(
      members.map((row) => row.actionId).sort(),
      CATALOG_ACTIONS.filter((action) => action.familyId === familyId)
        .map((action) => action.actionId)
        .sort(),
      `${familyId} lists exactly its own actions`,
    );
});

/**
 * Why one vocabulary row does not say what its action takes: `[]` when it does.
 *
 * THE POPULATION IS THE DECLARATION and the reading is the RENDERED TEXT, which is what makes this a gate rather than a
 * registration step: `planActionVocabularyText` and `stardew_plan_shape` answer from the same `PublishedPlanAction`, so a
 * row that prints fewer arguments than its action declares means the two routes to one fact have drifted apart - and the
 * companion spends a turn on `plan_shape` to find out what the row did not say.
 *
 * Measured `round54`: her own thinking held "Sleep action is world_lifecycle builder.sleep - args? Probably x,y? ... that
 * costs a turn ... Simpler: speak", and twelve turns of speech plus a 02:00 pass-out followed. Earlier rounds did sleep
 * when they asked (`round41` executed `sleep` 43 times, `pass_out 0`), so the fact was in the declaration all along and
 * only the turn was missing.
 */
function vocabularyRowsMissingArguments(
  rendered: readonly PublishedPlanAction[],
  declaration: readonly PublishedPlanAction[],
): readonly string[] {
  const described = describedVocabulary(planWorkDescription(rendered));
  const rows = new Map([...described.values()].flat().map((row) => [row.actionId, row] as const));
  const findings: string[] = [];
  for (const action of declaration) {
    const row = rows.get(action.actionId);
    const declared = action.arguments.map((argument) => argument.name);
    if (row === undefined) {
      findings.push(`action_row_missing:${action.actionId}`);
      continue;
    }
    // An action that takes nothing still prints empty parentheses, so a bare id is a row that never said so.
    if (row.arguments === undefined) {
      findings.push(`action_row_omits_argument_list:${action.actionId}`);
      continue;
    }
    for (const argument of declared)
      if (!row.arguments.includes(argument))
        findings.push(`action_row_omits_declared_arguments:${action.actionId}:${argument}`);
    for (const argument of row.arguments)
      if (!declared.includes(argument))
        findings.push(`action_row_names_undeclared_argument:${action.actionId}:${argument}`);
    if (
      row.arguments.some((argument, index) => argument !== declared[index]) &&
      row.arguments.length === declared.length
    )
      findings.push(
        `action_row_reorders_declared_arguments:${action.actionId}:declared=[${declared.join(",")}]:row=[${row.arguments.join(",")}]`,
      );
  }
  return findings;
}

test("every vocabulary row carries the arguments its own declaration gives it", () => {
  const described = describedVocabulary(planWorkDescription(CATALOG_ACTIONS));
  const rows = [...described.values()].flat();
  const withArguments = CATALOG_ACTIONS.filter((action) => action.arguments.length > 0);
  const withoutArguments = CATALOG_ACTIONS.filter((action) => action.arguments.length === 0);
  // Zero population is BLOCKED rather than green: both shapes have to be in the population, or a renderer that printed
  // `()` for everything would pass this gate by agreeing with an empty set.
  assert.ok(rows.length > 0, "blocked: the description carries no vocabulary row, so this gate examined nothing");
  assert.ok(
    withArguments.length > 0,
    "blocked: no plannable action declares an argument, so a row that omits one could not be named here",
  );
  assert.ok(
    withoutArguments.length > 0,
    "blocked: no plannable action takes nothing, so the empty-parentheses case is not in this population",
  );
  assert.deepEqual(
    vocabularyRowsMissingArguments(CATALOG_ACTIONS, CATALOG_ACTIONS),
    [],
    `these rows do not print the arguments their declaration carries (${String(rows.length)} rows examined, ` +
      `${String(withArguments.length)} actions with arguments, ${String(withoutArguments.length)} with none)`,
  );
});

/**
 * A DECLARATION THAT DECLARES AN ARGUMENT THE ROW DOES NOT PRINT is what this gate exists to name - so the falsifier feeds
 * it one: a synthetic action is added to the declaration carrying an argument, and its row is rendered from a vocabulary
 * whose copy of that action lost the argument. The gate must name that action and that argument, and nothing else.
 */
test("the argument-row gate names a declaration whose row drops the argument it declares", () => {
  const patched: PublishedPlanAction = Object.freeze({
    ...CATALOG_ACTIONS[0]!,
    actionId: "patch_soil",
    arguments: Object.freeze([{ name: "patchWidth", type: "integer", required: true as const }]),
  });
  const declared = Object.freeze([...CATALOG_ACTIONS, patched]);
  const lossy = declared.map((action) =>
    action.actionId === "patch_soil" ? Object.freeze({ ...action, arguments: Object.freeze([]) }) : action,
  );
  const findings = vocabularyRowsMissingArguments(lossy, declared);
  assert.deepEqual(
    findings,
    ["action_row_omits_declared_arguments:patch_soil:patchWidth"],
    "the gate reads the DECLARATION's arguments against the RENDERED row, so an argument only the declaration carries is named",
  );
});

/**
 * The fields `stardew_plan_shape`'s answer carries, and what a caller can DO with each.
 *
 * THE POPULATION IS THE ANSWER, NOT THIS TABLE: the gate below enumerates the keys of the actions `planShape` really
 * returns, so a field added anywhere in `PublishedPlanAction` reaches it without an edit - and lands here as
 * `agent_visible_field_is_our_bookkeeping:<field>` unless this table says what she can do with it. The reasons are the only
 * place a field may be kept, and every entry expires: a reason naming a field the answer no longer carries is red, so this
 * cannot become a list of excuses that outlived their fields.
 *
 * WHY THIS IS A GATE AND NOT A STYLE NOTE. `lifecycle` rode along in every shape answer until it was removed: the Mod's
 * release maturity (`published`, `live_verified`, `experimental`) printed per action, which decides nothing she can act on -
 * the vocabulary she is handed already contains exactly the plannable actions, and the Mod refuses the rest by name. A field
 * of ours in an answer she reads costs her a guess about what to do with it, and it is invisible in any test that only
 * asserts the answer's size.
 */
const PLAN_SHAPE_FIELDS_A_CALLER_CAN_ACT_ON: Readonly<Record<string, string>> = Object.freeze({
  actionId: "the name the script writes",
  familyId: "the family `stardew_plan_shape` and the vocabulary grouping select by",
  arguments: "the arguments the call must pass",
  outputFacts: "the facts a later node can bind from this one",
  resourceClaims: "the claims an admission refusal names",
  toolRequirement: "the tool, upgrade level and range a step needs before it can run",
  approachRequirement: "where the actor must stand first",
  targetFamily: "the snapshot family whose rows carry this action's targets",
  effects: "what this step requires of the world and what it changes - the fact a later step's dependency is made of",
});

/**
 * The fields of a shape answer that are our bookkeeping: `agent_visible_field_is_our_bookkeeping:<field>`.
 *
 * The answer is asked for every action in the vocabulary, so the population is the whole answer rather than one sampled
 * action: a field carried by one family and not another is still a field she meets.
 */
function bookkeepingFieldsInPlanShape(actions: readonly PublishedPlanAction[]): readonly string[] {
  const answer = planShape(actions, { actionIds: actions.map((action) => action.actionId) });
  if (!answer.ok) return Object.freeze([`plan_shape_answer_refused:${answer.reasonCode}`]);
  return Object.freeze(
    [...new Set(answer.actions.flatMap((action) => Object.keys(action)))]
      .filter((field) => PLAN_SHAPE_FIELDS_A_CALLER_CAN_ACT_ON[field] === undefined)
      .sort()
      .map((field) => `agent_visible_field_is_our_bookkeeping:${field}`),
  );
}

test("every field the shape answer carries is one a caller can act on", () => {
  assert.ok(CATALOG_ACTIONS.length > 0, "blocked: the vocabulary is empty, so a shape answer could not carry a field");
  const answer = planShape(CATALOG_ACTIONS, { actionIds: CATALOG_ACTIONS.map((action) => action.actionId) });
  assert.equal(answer.ok, true, "blocked: the shape answer refused the vocabulary it was handed");
  const carried = new Set(answer.ok ? answer.actions.flatMap((action) => Object.keys(action)) : []);
  // An exemption must expire: a reason for a field the answer no longer carries is a rule nobody reads, and it would let a
  // future field of the same name be silently excused.
  assert.deepEqual(
    Object.keys(PLAN_SHAPE_FIELDS_A_CALLER_CAN_ACT_ON)
      .filter((field) => !carried.has(field))
      .sort(),
    [],
    "the reasons table names a field the shape answer does not carry, so its exemption outlived its field",
  );
  assert.deepEqual(
    bookkeepingFieldsInPlanShape(CATALOG_ACTIONS),
    [],
    `the shape answer carries fields she can do nothing with (${String(carried.size)} fields examined: ` +
      `${[...carried].sort().join(", ")})`,
  );
});

/**
 * The falsifier: the field this gate removed is put back, and the gate must name it.
 *
 * It is the shape a future change takes - a field of ours rides along because it was convenient in the code that builds the
 * answer - so the gate is driven through the SAME reading the test above uses, not through a second one.
 */
test("the shape-answer gate names our bookkeeping when it rides along again", () => {
  // A distinct id on purpose: `planShape` answers one row per id, so a field added to an action whose id the vocabulary
  // already carries would never reach the answer and this falsifier would pass by looking at the wrong row.
  const withLifecycle = Object.freeze({
    ...CATALOG_ACTIONS[0]!,
    actionId: "patch_scythe",
    lifecycle: "published",
  }) as unknown as PublishedPlanAction;
  assert.deepEqual(
    bookkeepingFieldsInPlanShape(Object.freeze([...CATALOG_ACTIONS, withLifecycle])),
    ["agent_visible_field_is_our_bookkeeping:lifecycle"],
    "a field that is our release maturity rather than a fact she can act on is named, once, by its own name",
  );
});

test("the description's example uses a published action and that action's own declared argument names", () => {
  const description = planWorkDescription(CATALOG_ACTIONS);
  const call = /builder\.([a-z0-9_]+)\(\{ (.*) \}\);/u.exec(description);
  assert.ok(call, "the description carries one builder call as an example");
  const action = SURFACE.find((entry) => entry.actionId === call[1]);
  assert.ok(action, `${String(call[1])} in the example is an action the surface publishes`);
  assert.deepEqual(
    [...(call[2] as string).matchAll(/([A-Za-z0-9_]+):/gu)].map((match) => match[1]),
    Object.keys(action.argumentSchema ?? {}),
    "the example's argument names are that action's declared ones, in order",
  );
});

/**
 * The one reading of the prose budget, so the gate and its falsifiers take the same predicate: the description and the Game
 * floor's own size, counted TOGETHER.
 *
 * The budget is `GAME_PROSE_PAIR_BUDGET_CHARS` - a declared constant in the product, not a number written here - and the
 * answer names the pair, the budget and BOTH sides, because a reader who saw only one side would think prose had been added
 * when a sentence had only moved between the two.
 */
function prosePairOverBudget(description: string, floorChars: number): string | undefined {
  const pair = description.length + floorChars;
  return pair <= GAME_PROSE_PAIR_BUDGET_CHARS
    ? undefined
    : `game_prose_pair_exceeds_budget:${String(pair)}:${String(GAME_PROSE_PAIR_BUDGET_CHARS)}:plan_${String(description.length)}:floor_${String(floorChars)}`;
}

/**
 * The Game floor's size, READ FROM THE FLOOR'S OWN RECORDED READING rather than from the module that composes it.
 *
 * The floor block is the pair's other half, and the floor's suite already holds its recorded size against the prompt the
 * product builds (`GAME_SURFACE_PROMPT_FLOOR.conductBlock.chars`), so reading it there keeps this gate from carrying a second
 * measurement of the same text. The reading is required to be a SIZE: `undefined` here is a blocked reading, never a zero,
 * because a side that silently became 0 would turn the pair into the description alone and pass.
 */
function floorCharsOf(reading: unknown): number | undefined {
  const conduct = (reading as { conductBlock?: { readonly chars?: unknown } }).conductBlock;
  const chars = conduct?.chars;
  return typeof chars === "number" && chars > 0 ? chars : undefined;
}

/**
 * THE PARTIAL CONTRACT REACHES THE ONE PLACE THE COMPANION LEARNS IT.
 *
 * `planStatus` is the field that stops an answer from claiming the whole plan ran, and a field nobody is told about is a
 * field she will not read: the description is handed to her every Game turn and is the only place the answer's contract
 * is stated. The rule it replaced - "one call the compiler refuses voids the whole plan" - was true until this contract
 * and is false now, so it may not survive in the text that teaches the rule.
 */
test("the description teaches that a refused call costs its own call, and names the field that says so", () => {
  const description = planWorkDescription(CATALOG_ACTIONS);
  assert.match(
    description,
    /planStatus: partial/u,
    "the answer's own field has to be named where the contract is taught",
  );
  assert.doesNotMatch(
    description,
    /voids the whole plan/u,
    "a rule no longer in force may not be taught: it is the sentence that made one typo cost the batch",
  );
});

/**
 * THE ONE PLAN CALL WITH A PRECONDITION, AND THE DESCRIPTION IS NOW ITS ONLY HOME.
 *
 * <p>
 * `sleep()` is not like the other rows: it takes no arguments and it is refused outdoors. The Game prompt floor carried
 * that fact as `SLEEPING_IS_AN_ACTION` until 2026-11-19 - "in stardew_plan_work, call builder.sleep() (with no arguments)
 * after entering the farmhouse" - written because a run spent a whole night announcing goodnight beside a body that never
 * moved. It moved here, because this is where the call is declared: a precondition a caller needs AT THE MOMENT OF THE
 * CALL belongs beside the call, and the floor is the last thing she reads rather than the place she writes the script.
 * The floor stating it too was a second spelling; `game-surface-prompt-floor.test.ts` now holds that half of the move.
 * </p>
 *
 * <p>
 * THE WORDS COME FROM THE PROJECTION, NOT FROM THIS FILE. The answer an outdoor attempt gets is published by the Mod and
 * worded once, in `SLEEP_DAY_END_TEXT.refusesHere`, so the refusal code and the room are EXTRACTED from that line and
 * required here - a description that stops naming them leaves the day's end refused with nothing having said so, and the
 * finding names `sleep` and the token it lost.
 * </p>
 */
function sleepPreconditionTokens(): readonly string[] {
  const line = SLEEP_DAY_END_TEXT.refusesHere;
  const codes = [...line.matchAll(/`([a-z][a-z0-9_]*)`/gu)].map((match) => match[1]!);
  const room = /inside your own [a-z]+ or [a-z]+/u.exec(line)?.[0];
  return Object.freeze(room === undefined ? codes : [...codes, room]);
}

function sleepPreconditionFindings(description: string): readonly string[] {
  return sleepPreconditionTokens()
    .filter((token) => !description.includes(token))
    .map((token) => `sleep_precondition_missing:${token}`);
}

test("the plan description states `sleep()`'s precondition, which is now the only place it is stated", () => {
  const tokens = sleepPreconditionTokens();
  // Zero (or half) population is BLOCKED rather than green: a projection that stopped naming the refusal would make a
  // description naming nothing agree with it.
  assert.ok(
    tokens.length >= 2,
    `blocked: SLEEP_DAY_END_TEXT.refusesHere named ${String(tokens.length)} of the two facts this gate reads (the ` +
      "refusal code and the room the day ends in), so its silence about the description would mean nothing",
  );
  assert.deepEqual(
    sleepPreconditionFindings(planWorkDescription(CATALOG_ACTIONS)),
    [],
    `the description stopped stating what \`sleep()\` needs (${tokens.join(", ")}): the Game prompt floor no longer ` +
      "carries it either - `SLEEPING_IS_AN_ACTION` moved into this description - so nothing would tell her the day's end " +
      "is refused outdoors",
  );
});

/**
 * The falsifier: the moved sentence is taken back out of the description, and the gate must name `sleep` and what it lost.
 *
 * The removal is the old rendering (`\`sleep()\` takes none`), so the case is the regression the sentence was moved to
 * prevent rather than a synthetic edit. A description rewritten around the sentence leaves this falsifier BLOCKED by its
 * own `notEqual`, which is the loud shape a rotted falsifier has to take.
 */
test("the precondition gate names `sleep` and the lost precondition when the moved sentence comes out", () => {
  const description = planWorkDescription(CATALOG_ACTIONS);
  const without = description.replace(
    /`sleep\(\)` takes none, and ends the day only from inside your own farmhouse or cabin \(`not_home` outdoors\)/u,
    "`sleep()` takes none",
  );
  assert.notEqual(
    without,
    description,
    "blocked: the sentence this gate protects is not in the description as this falsifier removes it, so nothing below " +
      "was examined",
  );
  assert.deepEqual(
    sleepPreconditionFindings(without),
    ["sleep_precondition_missing:not_home", "sleep_precondition_missing:inside your own farmhouse or cabin"],
    "a description that drops the moved sentence is named by the precondition it lost, so the sentence is load-bearing " +
      "where it now lives",
  );
});

test("the pair's floor side is a size or it is blocked, never a zero that quietly halves the budget", () => {
  assert.equal(floorCharsOf(READING), READING.conductBlock.chars, "the gate reads the floor's own recorded size");
  // The three shapes a missing reading takes: renamed away, never stated, and stated as zero. All three are BLOCKED by the
  // gate (`pair_budget_not_measured:...`), and none of them may be read as "the floor contributes nothing".
  assert.equal(floorCharsOf({}), undefined, "a renamed reading is not a size");
  assert.equal(floorCharsOf({ conductBlock: {} }), undefined, "a reading that states no characters is not a size");
  assert.equal(floorCharsOf({ conductBlock: { chars: 0 } }), undefined, "zero is the one value that must never pass");
});

test("the plan description and the Game floor fit the pair budget their own constant declares", () => {
  assert.ok(GAME_PROSE_PAIR_BUDGET_CHARS > 0, "the budget must be a size, not a placeholder");
  const description = planWorkDescription(CATALOG_ACTIONS);
  const floor = floorCharsOf(READING);
  // BLOCKED, never green and never zero: the floor's size is the pair's other half, and a reading that went missing would
  // make "the pair fits" agree with a pair that is the description alone.
  assert.ok(
    floor !== undefined,
    "pair_budget_not_measured:game-surface-prompt-floor.test-support.ts:GAME_SURFACE_PROMPT_FLOOR.conductBlock.chars - " +
      "the Game floor's own recorded size is the other half of this budget, so a missing reading cannot be read as zero",
  );
  // Printed on every run: the pair is what has to fit, and each side is printed with where its number came from, so a change
  // that MOVED a sentence is not read as prose nobody paid for.
  process.stdout.write(
    `\ngame prose: plan description ${String(description.length)} (live) · game floor ${String(floor)} (recorded ` +
      `reading) · pair ${String(description.length + floor)} · budget ${String(GAME_PROSE_PAIR_BUDGET_CHARS)}\n`,
  );
  assert.equal(
    prosePairOverBudget(description, floor),
    undefined,
    "both halves are handed to the model on every Game turn, so what they carry together is what has to fit: a sentence " +
      "may move between them, and nothing may be added to the pair",
  );
});

/**
 * THE PAIR'S RED, IN THE TWO SHAPES IT EXISTS TO TELL APART: prose that was ADDED, and a sentence that MOVED without
 * leaving its old home. The first has no old home to pay for it; the second is the move done halfway, which reads as a
 * deduction on one side and an increase on the other - and nothing but the pair notices that the increase had no payer.
 *
 * <p>
 * WHAT THE PAIR CANNOT SEE, SAID HERE RATHER THAN LEFT TO BE DISCOVERED: its floor side is a recorded NUMBER
 * (`READING.conductBlock.chars`), not the floor's text, so the pair can only read a move that changes the floor's SIZE.
 * A sentence carried back into the floor while another sentence left it - the same size, two writers - is invisible to
 * this arithmetic, and so is a recorded reading that was re-recorded to match. The second reading below is therefore the
 * floor's own TEXT, where a sentence that came back has nowhere to hide, and the `a_rule_the_prompt_states_has_an_owner`
 * gate in `game-surface-prompt-floor.test.ts` is what refuses any behaviour sentence the header has no owner for.
 * </p>
 *
 * Both directions are driven through the SAME predicate the gate uses, and both name the pair with each side's size, so a
 * red says which side grew rather than only that the total did. `GAME_PROSE_PAIR_BUDGET_CHARS` was re-recorded on
 * 2026-11-24 with the floor's own shrink: against the older ceiling BOTH directions passed, because the pair had fallen
 * 3,226 characters below a budget nothing lowered - a gate that could not fail.
 */
test("the pair gate turns red on added prose, and on a sentence that moved without leaving its old home", () => {
  const description = planWorkDescription(CATALOG_ACTIONS);
  const floor = floorCharsOf(READING);
  assert.ok(
    floor !== undefined,
    "pair_budget_not_measured:game-surface-prompt-floor.test-support.ts:GAME_SURFACE_PROMPT_FLOOR.conductBlock.chars - " +
      "this falsifier reads the same recorded size the gate does, and a zero would make both reds unreachable",
  );

  // THE PADDING IS DERIVED FROM THE BUDGET, one character past it, because a fixed hundred assumed the pair had no
  // headroom - true from `remeasured_2026_11_24_b` to `_c` (7,514 of 7,517) and false since `_d`, where the floor lost the
  // machine-vocabulary line and the pair fell to 7,396. A falsifier that assumed a full budget would have stopped being a
  // falsifier without saying so.
  const pastBudget = (text: string, floorChars: number): string =>
    `${text}${"x".repeat(Math.max(0, GAME_PROSE_PAIR_BUDGET_CHARS + 1 - (text.length + floorChars)))}`;

  // Direction one: prose nobody removed from anywhere else.
  const planned = pastBudget(description, floor);
  assert.equal(
    prosePairOverBudget(planned, floor),
    `game_prose_pair_exceeds_budget:${String(planned.length + floor)}:${String(GAME_PROSE_PAIR_BUDGET_CHARS)}:plan_${String(planned.length)}:floor_${String(floor)}`,
    "a description that grew by prose nothing paid for is refused by name, with the pair and both sides",
  );

  // Direction two: the sentence is here AND still in the floor. The halfway state is the floor's own size PLUS the clause it
  // did not give up, read from the real description rather than from a copy of the deleted rule.
  const movedClause = /`sleep\(\)` takes none, and ends the day only[^;]*?outdoors\)/u.exec(description)?.[0];
  assert.ok(
    movedClause !== undefined,
    "blocked: the moved clause is not in the description as this falsifier copies it back to its old home",
  );
  const halfway = floor + 1 + movedClause.length;
  const duplicated = pastBudget(description, halfway);
  assert.equal(
    prosePairOverBudget(duplicated, halfway),
    `game_prose_pair_exceeds_budget:${String(duplicated.length + halfway)}:${String(GAME_PROSE_PAIR_BUDGET_CHARS)}:plan_${String(duplicated.length)}:floor_${String(halfway)}`,
    "the same sentence in both places is refused by the pair - the `floor_` side is what counts the duplicate - because a " +
      "floor keeping it makes this a duplicated fact rather than a move, and the floor's own claim reader names it there too",
  );
  // The control: the pair as the tree really composes it fits, so the two reds above are the shapes and not the reading.
  assert.equal(prosePairOverBudget(description, floor), undefined);

  // THE SECOND READING, AND IT IS THE ONE THAT CAN SEE A SENTENCE IN BOTH HOMES: the floor's own text. The clause moved
  // into the description on 2026-11-19, so its return is a red here whether or not the recorded size moved with it.
  assert.doesNotMatch(
    GAME_SURFACE_INPUT_HEADER,
    /ends the day only from inside your own/u,
    "the moved sentence is back in the floor's own text: one fact, two writers, and the description is the one that owns it",
  );
});

/**
 * The three program tools' descriptions as the model is handed them: `stardew_plan_work` is compiled here, and the two
 * readers are written inline beside the tools that mount them, so they are read off that source.
 *
 * One reader for all three, because the defect this pins is a CONVERSATION between them: `plan_work` holds the turn for
 * every plan it submits, so a description that advertises watching the plan is the instruction that fills the gap -
 * whichever of the three states it.
 */
function programToolDescriptions(): Readonly<Record<"planWork" | "programStatus" | "programEvents", string>> {
  const source = readHostSource(
    "src/extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
  );
  return Object.freeze({
    planWork: planWorkDescription(CATALOG_ACTIONS),
    programStatus: descriptionOfToolAfter(source, 'name: "stardew_action_program_status"'),
    programEvents: descriptionOfToolAfter(source, 'name: "stardew_action_program_events"'),
  });
}

/**
 * The description literal of the tool declared at `marker`, quoted either way.
 *
 * The status tool's description is SINGLE-quoted (its own sentences are full of apostrophes) and the events tool's is
 * double-quoted, so a reader that understood only one quoting silently read the NEXT tool's description instead: this
 * gate asserted the status contract against the events text from the commit that wrote it, and could not have passed.
 */
function descriptionOfToolAfter(source: string, marker: string): string {
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, `${marker} is gone, so where its description is written is no longer checkable`);
  const literal = /description:\s*\n?\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/u.exec(source.slice(at));
  const body = literal?.[1] ?? literal?.[2];
  assert.ok(body !== undefined, `${marker} still carries its description as one string literal`);
  return body.replace(/\\([\s\S])/gu, "$1");
}

test("stardew_plan_work says when it returns, for which plan, and that the turn keeps composing", () => {
  // EVERY PLAN IS HELD, SO WHAT THE DESCRIPTION STATES IS THE TWO BOUNDS, from the product's own constants rather than
  // numbers written here: a description that said "two nodes" while the rule held every plan would be a second spelling
  // of the same fact, and the model would plan against the wrong one. `round84` is why a hold exists at all - 33 of 59
  // programmes were 1-3 nodes and a plan runs in 1-4 s, so for most of her work the turn boundary cost more than the
  // work (`1,265.2 s` of the run's `1,702.7 s` between programmes) - while a description that said nothing about a wake
  // produced 48 `stardew_action_program_status` calls and 248 s blocked (`round29`).
  const { planWork } = programToolDescriptions();
  assert.match(
    planWork,
    new RegExp(
      `A plan is held until it settles, so its outcome is in this answer; a finished step renews it, up to ${String(PLAN_SELF_WAIT_HOLD_MS / 1_000)} s`,
      "u",
    ),
    "the hold, what renews it and the TOTAL it is capped at are all stated from the rule's own numbers",
  );
  assert.match(
    planWork,
    /so its outcome is in this answer/u,
    "and what that buys: the outcome is in the answer, so the same turn carries on",
  );
  assert.match(
    planWork,
    /one still running then names the step it is on/u,
    "a hold cut at the total says what it carries, so a cut plan is not left guessing either",
  );
  // THE ARM THAT IS GONE, asserted rather than left to a reader: a longer plan answered on acceptance was the node-count
  // rule, and a description that still said it would teach a wait the tool no longer performs.
  assert.doesNotMatch(
    planWork,
    /a longer plan returns as soon as it is accepted/u,
    "the sentence that answered a long plan on acceptance is gone, because no plan is answered that way now",
  );
  assert.match(planWork, /do NOT poll/u, "and forbids polling it");
  assert.match(
    planWork,
    /each step's receipt arrives later as a new message/u,
    "naming the fact that wakes the companion instead of a tool it would have to call",
  );
  assert.match(
    planWork,
    /Keep composing/u,
    "and what the turn is for is stated: composing work, not one call and a wait",
  );
  assert.match(
    planWork,
    /end the turn only when you have nothing more to plan/u,
    'so "end the turn" means "no more to plan", never "I submitted something"',
  );
  // The sentence this replaces said "...so END YOUR TURN", which made one script a turn: measured `round66`, 40 turns
  // bought 16 world-changing actions (2.2 requests a turn) while `round42` - whose description said nothing of the kind -
  // bought 13.8 actions a turn. The anti-polling fact stays; the instruction to stop is the defect.
  // Whether she says anything with that turn is the preset's (`说清就停`), not the tool's: a description says how to
  // call the tool. Removed 2026-11-15 - "...so end your turn and speak to the player" made every settled plan owe a
  // bubble, and `conversational-stance-gate.test.ts` is what keeps it out.
  assert.doesNotMatch(planWork, /speak to the player/u, "and the description leaves speaking to the preset");
  assert.doesNotMatch(
    planWork,
    /stardew_action_program_status is for a plan that is not moving/u,
    "the status pointer is owned by stardew_action_program_status's own description, not repeated here",
  );
});

test("stardew_action_program_status is described as a diagnostic with a rare opt-in wait", () => {
  const { programStatus } = programToolDescriptions();
  assert.match(programStatus, /DIAGNOSTIC, not a progress bar/u, "the tool says what it is not");
  assert.match(
    programStatus,
    /not after every submission/u,
    "and when it is not to be read, which is the instruction the old text got wrong",
  );
  assert.match(programStatus, /`waitMs` is a rare opt-in/u, "waitMs is documented as the exception, not the default");
  assert.match(
    programStatus,
    /while it holds the turn you cannot stop, append or steer/iu,
    "with the cost that makes it rare: a held turn cannot be interrupted",
  );
});

/**
 * No program tool description may tell the model to poll.
 *
 * <p>
 * The failure is measurable: `stardew_action_program_status` was called 48-89 times per run for 248-452 s of blocked
 * turns (`round29`, `round7`), because one description said "Use it after submitting a plan to see which node ran" and the
 * other said "Pass waitMs to wait for the plan to finish". The same invitation sat in the event log's description, which
 * sold the page as the way "a running plan can be followed". All three are read here sentence by sentence, since that is
 * the unit a model acts on, and a sentence that carries a prohibition ("do NOT poll", "not after every submission") is
 * the contract rather than the defect.
 * </p>
 */
test("no program tool description tells the model to poll", () => {
  const descriptions = programToolDescriptions();
  for (const [tool, text] of Object.entries(descriptions))
    assert.match(
      text,
      /(?:do NOT poll|not a progress bar)/u,
      `${tool} no longer states that it is not to be polled, which is the whole contract after plan_work stopped waiting`,
    );

  const prescription = /\b(?:use|read|call|ask|pass|choose|keep|poll)\w*/iu;
  const progressNoun = /\b(?:wait\w*|progress\w*|again|poll\w*)\b/iu;
  const prohibition = /\b(?:not|never|no|unless|instead|rather than)\b/iu;
  for (const [tool, text] of Object.entries(descriptions)) {
    const offending = text
      .split(/(?<=[.;:])\s+/u)
      .filter((sentence) => prescription.test(sentence) && progressNoun.test(sentence) && !prohibition.test(sentence));
    assert.deepEqual(offending, [], `${tool} tells the model to poll for progress: ${offending.join(" | ")}`);
  }
});

/**
 * THE ACCEPTED PLAN'S OWN ANSWER, IN THE REGISTER PI-AFT'S RECEIPTS USE.
 *
 * The product owner's words: *"body-program receipts should follow pi-aft - ideally almost exactly the same, only a few
 * words swapped."* `edit` answers `Applied 1 edit to src/foo.ts` or `Error: oldString not found in x.ts`: one line, what
 * happened, to what, and how much. What this answer said instead was a paragraph about a MESSAGE - "the settlement
 * arrives as its own message - a fact - once the last node reaches a terminal state, the same answer comes back until
 * then, and `stardew_action_program_status` `waitMs` only holds a turn until that moment."
 *
 * The measurement it was written for was real (`round43`: 29 of 96 turns were `stardew_action_program_status` calls), but
 * the sentence answered with the delivery of a future message, with "the same answer comes back", and with the purpose of
 * a bound on a tool she had not called. A receipt states the outcome of the call it belongs to; whether a later delivery
 * arrives is the description's business, and `game-surface-receipt.test.ts` is what keeps it out of every answer.
 */
test("an accepted plan's answer is one line: what was accepted, how many, and as which program", () => {
  const note = planSettlementNote(3, "plan_2f9c41ab");
  assert.match(note, /^Accepted /u, "what happened comes first, as `Applied 1 edit` opens the harness's own receipt");
  assert.match(note, /\b3 nodes\b/u, "how much it was");
  assert.match(note, /plan_2f9c41ab/u, "and what it happened to: the program she has to name to stop it");
  // One line: no second sentence, no dash-appended explanation, and nothing about a message, a turn or a wait. The
  // register is checked word for word in `game-surface-receipt.test.ts`; here it is the shape a reader sees.
  assert.equal(note.match(/\.\s/u), null, "it is ONE sentence, not a paragraph");
  assert.equal(note.endsWith("."), true, "and it ends");
  assert.equal(
    /\b(?:message|fact|turn|turns|wait|waitMs|until|later|arrives?)\b/iu.test(note),
    false,
    `a receipt states what happened, never what will arrive: ${note}`,
  );
  // A one-node plan is not "1 nodes": the count is read by a model that notices.
  assert.match(planSettlementNote(1, "plan_2f9c41ab"), /^Accepted 1 node as /u);
});

/**
 * ONE `plan_shape` CALL ANSWERS THE ARGUMENT TABLE FOR EVERY ACTION THE COMPANION ASKED ABOUT.
 *
 * Measured in `.tmp/fork-why-slow.jsonl` (73 `stardew_plan_work` calls, 6 `stardew_plan_shape` calls): every one of the
 * six named a SINGLE action id, so a companion writing a batch over several families had to spend one round trip per
 * action before it could write the script - and the companion's own account is that it kept the batch small instead.
 * The table it reads has to carry the one fact whose absence produced 7 of the 14 voided batches: every argument listed
 * is REQUIRED. `harvest_crop` publishes four, the measured script passed `x`, `y` and `expectedTargetId`, and the whole
 * batch of six calls died on the fourth.
 */
test("one plan_shape call answers three actions whose argument tables differ, each argument marked required", () => {
  const requested = ["cut_weeds", "move_to_tile", "respond_level_up"];
  const shape = planShape(ACTIONS, { actionIds: requested });
  assert.ok(shape.ok, "three published actions are plannable");
  assert.deepEqual(
    shape.actions.map((action) => action.actionId),
    requested,
    "the answer keeps the order the caller asked in, so it can be read positionally against the script",
  );
  for (const action of shape.actions) {
    const expected = surfaceArguments(action.actionId);
    if (action.actionId !== "respond_level_up") {
      assert.deepEqual(action.arguments, expected);
      continue;
    }
    assert.deepEqual(
      action.arguments.map((argument) => ({ ...argument, description: undefined })),
      expected.map((argument) => ({ ...argument, description: undefined })),
    );
    assert.ok(action.arguments.some((argument) => argument.description?.includes("pendingLevelUps[0]")));
  }
  const tables = shape.actions.map((action) => action.arguments.map((argument) => argument.name).join(","));
  assert.equal(new Set(tables).size, 3, "three genuinely different tables, not one repeated");
  // A closed set travels with the argument that declares it, and a `description` with the argument the Mod explains.
  const choice = shape.actions
    .find((action) => action.actionId === "respond_level_up")!
    .arguments.find((argument) => argument.name === "choice");
  assert.deepEqual(choice?.enum, ["confirm", "branch_a", "branch_b"]);
  assert.equal(choice?.required, true, "a bounded argument is no more optional than an unbounded one");
  const slot = shape.actions
    .find((action) => action.actionId === "cut_weeds")!
    .arguments.find((argument) => argument.name === "slot");
  assert.ok(
    (slot?.description?.length ?? 0) > 0,
    "the Mod's own words for `slot` travel with the action that takes it",
  );
  // The two fields that used to be one call away per action: which family supplies targets, and where the body must stand.
  for (const action of shape.actions) {
    assert.ok("targetFamily" in action, `${action.actionId} answers its target family, null included`);
    assert.ok("approachRequirement" in action, `${action.actionId} answers its approach requirement`);
    const approach = action.approachRequirement;
    if (approach.declared) assert.equal(typeof approach.relation, "string", `${action.actionId} names its relation`);
    else assert.equal(approach.reasonCode, "approach_requirement_undeclared");
  }
});

/**
 * The `required` flag is not a constant this file added: it is the compiler's own rule, and this gate ties the two
 * together over the published surface. Every argument the shape marks required must be one whose omission the builder
 * refuses by name - and an argument the shape would mark optional has to be one an omission survives, which is the
 * case that does not exist today and the reason the Mod's protocol has no optional arguments.
 */
test("every argument plan_shape marks required is one whose omission the builder refuses", () => {
  const faults: string[] = [];
  let optional = 0;
  for (const action of ACTIONS.filter((candidate) => candidate.arguments.length > 0)) {
    const shape = planShape(ACTIONS, { actionIds: [action.actionId] });
    if (!shape.ok) {
      faults.push(`${action.actionId}: a published action answered ${shape.reasonCode}`);
      continue;
    }
    for (const argument of shape.actions[0]!.arguments) {
      const omitted = compilePlanScript(
        { script: callScript(action, { omit: [argument.name] }) },
        { snapshot: snapshot(SOURCE_SNAPSHOT), actions: ACTIONS },
      );
      const code = omitted.status === "compiled" ? "accepted" : omitted.reasonCode;
      const refuses = code.startsWith(`plan_script_missing_argument:${action.actionId}.${argument.name}:`);
      // THE SAME THREE ANSWERS ONE LEVEL UP: `required` is the MOD's requirement, and this compiler satisfies it either
      // by refusing the omission or by reading the row - `boundFromSnapshot` names which, per call. A TILE refusal is a
      // different argument's business, so it is neither answer to this question.
      const reads = PLAN_SNAPSHOT_READINGS.has(argument.name) && (code === "accepted" || TARGET_TILE_CLAIM.test(code));
      if (argument.required === true && !refuses && !reads)
        faults.push(`${action.actionId}.${argument.name}: marked required, but an omission answered ${code}`);
      // AN ARGUMENT THE BODY ANSWERS FOR IS NEVER THE REASON A REFUSAL NAMES: the Mod resolves it at execution, so an
      // omission is either compiled (the node leaves it out, `resolvedAfter` says so) or refused for something else.
      if (argument.required !== true) {
        optional += 1;
        if (refuses)
          faults.push(
            `${action.actionId}.${argument.name}: marked resolved-at-execution, but an omission is refused by ${code}`,
          );
      }
    }
  }
  console.log(
    `every argument plan_shape marks required is one whose omission the builder refuses: optional ${String(optional)}`,
  );
  assert.ok(optional > 0, "examined no argument the body answers for, so the second half of this gate could not run");
  assert.deepEqual(faults, [], faults.join("\n"));
});

/**
 * A wrong id inside a batch must not void the read: the companion asks about nine actions at once and ONE typo must not
 * cost the round trip. It is named, and the rest of the table still arrives. Only a read that found nothing is the
 * refusal, and that one carries the vocabulary that does exist.
 */
test("a shape call for several actions answers the ones that exist and names the ones that do not", () => {
  const partial = planShape(ACTIONS, { actionIds: ["cut_weeds", "brew_potion", "move_to_tile"] });
  assert.ok(partial.ok, "one unknown id must not void a shape read of three actions");
  assert.deepEqual(
    partial.actions.map((action) => action.actionId),
    ["cut_weeds", "move_to_tile"],
  );
  assert.deepEqual(partial.unknownActionIds, ["brew_potion"]);

  const repeated = planShape(ACTIONS, { actionIds: ["cut_weeds", "cut_weeds"] });
  assert.ok(repeated.ok);
  assert.deepEqual(
    repeated.actions.map((action) => action.actionId),
    ["cut_weeds"],
    "the same action asked twice is answered once",
  );

  const nothing = planShape(ACTIONS, { actionIds: ["brew_potion", "mend_fence"] });
  assert.ok(!nothing.ok, "a read that found nothing is the refusal");
  assert.equal(nothing.reasonCode, "plan_shape_unknown_action:brew_potion");
  assert.deepEqual(
    nothing.legalActionIds,
    ACTIONS.slice(0, 20).map((action) => action.actionId),
  );
});

/**
 * ONE REFUSED CALL COSTS THE CALL IT NAMES, AND THE REST OF THE BATCH RUNS.
 *
 * The first of the fourteen voided batches measured in `.tmp/fork-why-slow.jsonl`, replayed verbatim: six calls, two of
 * which pass every argument and four of which omit `expectedQualifiedItemId` on a `harvest_crop` that declares it. The
 * companion's own words - "write 30 nodes and any one miss zeroes the batch" - are why it kept its bets at 2.8 nodes per
 * plan. `partial` keeps the honesty the old whole-plan refusal bought and drops its cost: the five correct calls run under
 * a real program id, the answer says `partial`, and `dropped` names the one call that did not.
 */
test("a refused call costs the call it names and no others, and the batch runs as partial", () => {
  const measured = `
builder.move_to_tile({ x: 60, y: 11 });
builder.harvest_crop({ x: 60, expectedTargetId: "crop_72f6ce55311cf7c3" });
builder.move_to_tile({ x: 60, y: 8 });
builder.harvest_crop({ x: 60, y: 9, expectedQualifiedItemId: "(O)24", expectedTargetId: "crop_2a7e1fd59d0206a0" });
builder.move_to_tile({ x: 59, y: 14 });
builder.harvest_crop({ x: 58, y: 14, expectedQualifiedItemId: "(O)24", expectedTargetId: "crop_5481d34df6f60c18" });
`;
  const result = compile(measured, {
    ...SOURCE_SNAPSHOT,
    // THE SNAPSHOT THE SESSION WAS IN, for the three tiles it harvested: a plan naming a tile the world does not hold is
    // now refused at submit (`body-program-snapshot-readings.test.ts`), and this replay is about the ONE refusal that is
    // an omitted argument - so the two steps that were CORRECT must name rows this world really publishes.
    cropTargets: [
      ...SOURCE_SNAPSHOT.cropTargets!,
      { ...SOURCE_SNAPSHOT.cropTargets![1]!, targetId: "harvest_measured_6010", x: 60, y: 10 },
      { ...SOURCE_SNAPSHOT.cropTargets![1]!, targetId: "harvest_measured_609", x: 60, y: 9 },
      { ...SOURCE_SNAPSHOT.cropTargets![1]!, targetId: "harvest_measured_5814", x: 58, y: 14 },
    ],
  });
  // Calls 2, 4 and 6 were the same mistake in the measured session; this replay supplies the argument on 4 and 6 so the
  // reading is "one refused call, five that were fine", which is the property, not the session's arithmetic.
  assert.equal(result.status, "partial", "one call did not become a step, so the answer may not say `compiled`");
  assert.equal(
    result.status === "partial" ? result.reasonCode : "compiled",
    "plan_script_missing_argument:harvest_crop.y:integer[whole]:snapshot.cropTargets[].y",
    "the first refused call's own code, unchanged, is the reason to fix first",
  );
  // THE FIVE THAT WERE CORRECT RUN. This is the assertion the whole state exists for: before it, one refused call voided
  // the batch and these five had no program to be part of.
  assert.deepEqual(
    nodesOf(result).map((node) => node.actionId),
    ["move_to_tile", "move_to_tile", "harvest_crop", "move_to_tile", "harvest_crop"],
    "the refused call is the one absent, in its own position, and nothing else moved",
  );
  // AND WHAT RUNS IS A CANDIDATE THE MOD ACCEPTS: a partial plan is submitted like any other, so it must satisfy the
  // wire's own shape check and the compiler's claim-rule self-check - running is not a licence to emit garbage.
  const nodes = nodesOf(result);
  assert.equal(
    result.snapshotRevision,
    snapshot(SOURCE_SNAPSHOT).revision,
    "a partial plan carries the revision it was built against, because it is submitted against one",
  );
  assert.equal(validateBodyProgramCandidateRequest({ programId: planProgramId("session_a", 11, nodes), nodes }), null);
  assert.deepEqual(planResourceConflictCodes(nodes, ACTIONS), []);
  assert.deepEqual(rejectionsOf(result), [
    {
      call: 2,
      actionId: "harvest_crop",
      reasonCode: "plan_script_missing_argument:harvest_crop.y:integer[whole]:snapshot.cropTargets[].y",
      missingArguments: ["y"],
    },
  ]);
  assert.deepEqual(accountOf(result).dropped, [
    "n02:harvest_crop:plan_script_missing_argument:harvest_crop.y:integer[whole]:snapshot.cropTargets[].y",
  ]);
  // THE OTHER FIVE ARE NOT LOST EITHER WAY: named as the calls that compiled, in the order she wrote them.
  assert.deepEqual(
    accountOf(result).acceptedSteps.map((s) => s.slice(0, 3)),
    ["n01", "n03", "n04", "n05", "n06"],
  );
  assert.equal(result.acceptedStepsCount, 5);
  assert.equal(result.droppedCount, 1);
  assert.equal(result.noStepNeededCount, 0, "every call is in exactly one of the lists");
});

/**
 * The property above, at the boundary that decides how far a refusal reaches: its POSITION in the batch. A rule that
 * dropped the calls written AFTER the refusal would still pass a test whose bad call came last, so the same three-call
 * batch is compiled with the refused call first, in the middle and last - and each arrangement must keep the two calls
 * that were written correctly.
 */
test("a refused call costs only itself wherever the author wrote it", () => {
  const first = "builder.move_to_tile({ x: 12, y: 8 });";
  const second = "builder.move_to_tile({ x: 13, y: 8 });";
  // `till_soil` declares `x`, `y` and `charge`, so a call with none of them is refused by the surface's own declaration.
  const refused = "builder.till_soil({});";
  const arrangements = [
    ["first", `${refused}\n${first}\n${second}`],
    ["middle", `${first}\n${refused}\n${second}`],
    ["last", `${first}\n${second}\n${refused}`],
  ] as const;
  for (const [position, script] of arrangements) {
    const result = compile(script);
    assert.equal(result.status, "partial", `a refusal written ${position} leaves two calls that compiled`);
    assert.equal(
      nodesOf(result).length,
      2,
      `a refusal written ${position} must cost one call, not the batch: ${JSON.stringify(accountOf(result))}`,
    );
    assert.equal(result.droppedCount, 1, `a refusal written ${position} is named exactly once`);
  }
});

/**
 * THE BOUNDARY OF `partial`: A BATCH WITH NO STEP IS STILL A REFUSAL, and the code says which kind of empty it is.
 *
 * `partial` exists because a program with SOME of the author's steps can run. With NONE of them there is no program, so
 * there is nothing to submit and nothing to name - and a state that ran an empty program would be the mirror image of the
 * forgery this contract was built to stop. The three ways a script produces no step are different mistakes and are named
 * differently: it never called a builder at all, it called one and nothing was added, or it called a method the builder
 * does not have - which cannot be interpreted past, because the runtime cannot know what that call would have added.
 */
test("a script that produced no step is refused, never an empty partial plan", () => {
  // A well-formed loop whose body calls no builder: the shape round60 sent three times, and the one that must still
  // void - `plan_script_empty_no_builder_call` is a diagnosis of the script, not a refusal of any call it made.
  const askedNothing = compile("for (let index = 0; index < 3; index += 1) { const tile = index; }");
  assert.equal(askedNothing.status, "refused", "zero steps is zero program");
  assert.equal(refusalOf(askedNothing), "plan_script_empty_no_builder_call");
  // Every call refused: there is a count to name, and it is not the same mistake as asking for nothing.
  const allRefused = compile("builder.till_soil({});\nbuilder.move_to_tile({});");
  assert.equal(allRefused.status, "refused");
  assert.equal(allRefused.droppedCount, 2);
  assert.equal(allRefused.acceptedStepsCount, 0);
  // A method the builder does not publish ends the SCRIPT: nothing after it can be interpreted.
  const unknownMethod = compile("builder.for_each({ source: 'cropTargets' });");
  assert.equal(unknownMethod.status, "refused");
  assert.equal(refusalOf(unknownMethod), "plan_script_unknown_action:for_each");
});

/**
 * The dependent case, with the one dependency a script can actually express: `equipFor` ANSWERS a slot, and the call
 * after it consumes that answer. When the equip step is refused there is no slot, so the action that would have named it
 * must not become a node - it is refused too, not silently written with a missing argument the Mod would hit at runtime.
 * Both refusals are named against the call that caused them, and the walk they followed still runs: a dependent refusal
 * costs its own call, never the calls before it.
 */
test("a call that consumes a refused call's answer does not run, and both are named", () => {
  const result = compile(
    `
builder.move_to_tile({ x: 12, y: 8 });
const slot = builder.equipFor('cut_weeds');
builder.cut_weeds({ x: 10, y: 10, slot: slot, expectedTargetId: 'weed_01' });
`,
    // No pack slot publishes a category at all, so the scythe cannot be resolved and the equip step is refused by name.
    {},
  );
  assert.deepEqual(
    rejectionsOf(result).map(({ call, actionId }) => ({ call, actionId })),
    [
      { call: 2, actionId: "cut_weeds" },
      { call: 3, actionId: "cut_weeds" },
    ],
  );
  assert.equal(
    result.status === "compiled" ? null : rejectionsOf(result)[0]?.reasonCode,
    "plan_script_tool_slot_unresolved:cut_weeds:scythe",
  );
  assert.match(
    result.status === "compiled" ? "" : (rejectionsOf(result)[1]?.reasonCode ?? ""),
    /^plan_script_argument_not_canonical:cut_weeds\.slot:/u,
  );
  assert.match(result.status === "compiled" ? "" : (rejectionsOf(result)[1]?.reasonCode ?? ""), /:got:missing$/u);
  assert.deepEqual(accountOf(result).acceptedSteps, ["n01:move_to_tile@12,8"], "the walk before it compiled");
  assert.equal(result.droppedCount, 2);
  // THE WALK STILL RUNS. Two refused calls in a three-call script used to mean nothing ran at all.
  assert.equal(nodesOf(result).length, 1, "the one step that compiled is the program");
});

/**
 * `accepted: false` survives for the one case it was always true of: a script whose every call was refused has no plan.
 * The teaching payload is still there, and it now names EVERY missing argument - the measured refusal 12
 * (`claim_mail_attachment({ expectedTargetId })`) named `x` alone, so fixing `x` bought a second refusal for `y`.
 */
test("a batch in which nothing was accepted is still a refusal, and it names every missing argument", () => {
  const result = compile(`
builder.claim_mail_attachment({ expectedTargetId: 'mailbox_a21663c33741df54' });
builder.move_to_tile({ x: 10 });
`);
  assert.equal(result.status, "refused", "no accepted node is not a plan");
  assert.match(result.reasonCode, /^plan_script_missing_argument:claim_mail_attachment\.x:/u);
  assert.deepEqual(result.missingArguments, ["x", "y"]);
  assert.equal(result.requirement?.actionId, "claim_mail_attachment");
  assert.deepEqual(
    result.rejected.map(({ call, actionId, missingArguments }) => ({ call, actionId, missingArguments })),
    [
      { call: 1, actionId: "claim_mail_attachment", missingArguments: ["x", "y"] },
      { call: 2, actionId: "move_to_tile", missingArguments: ["y"] },
    ],
  );
});
/**
 * EVERY CALL SHE WROTE IS ACCOUNTED FOR EXACTLY ONCE, over the whole published vocabulary.
 *
 * This is the compiler's half of `tools/check-plan-legal-fixpoint.mjs`: that gate drives the same property across the
 * pairs its own reading builds, and this one over every action the surface publishes, alone. The population is the
 * vocabulary itself - never a list written here - and a zero population FAILS, because a check that examined nothing
 * agrees with itself.
 *
 * A call in NONE of the lists is the defect the whole account exists for (an `ok` answer carrying a step that was
 * quietly thrown away); a call in TWO of them is a bookkeeping bug that would hide the first. Both are named with the
 * entry that broke, so the next reader knows which action and which list.
 */
test("every authored call is accounted for exactly once, across the whole published vocabulary", () => {
  assert.ok(ACTIONS.length > 20, `the vocabulary is a real population, not ${ACTIONS.length} actions`);
  const faults: string[] = [];
  let examined = 0;
  const accountOfScript = (script: string, calls: number, label: string) => {
    const result = compile(script, { ...SOURCE_SNAPSHOT });
    examined += 1;
    const lists = {
      acceptedSteps: result.acceptedSteps,
      noStepNeeded: result.noStepNeeded,
      dropped: result.dropped,
    };
    const counted = result.acceptedStepsCount + result.noStepNeededCount + result.droppedCount;
    if (counted !== calls)
      faults.push(
        `${label}: ${calls} call(s) written, ${counted} accounted for (${JSON.stringify(lists)}) examined ${examined}`,
      );
    const seen = new Map<string, string>();
    for (const [list, entries] of Object.entries(lists))
      for (const entry of entries) {
        // The call's own position is the first field of every entry, whatever the list: `n07`, `n07:into=n03:...`.
        const step = entry.split(":")[0]!;
        const previous = seen.get(step);
        if (previous !== undefined)
          faults.push(`${label}: ${step} is in both ${previous} and ${list} (examined ${examined})`);
        seen.set(step, list);
      }
  };
  for (const action of ACTIONS) accountOfScript(builderCall(action.actionId), 1, action.actionId);
  // The shapes that put more than one disposition in one script: a body-yielding step (an insertion, both calls accepted),
  // and a script whose second call cannot be written at all (one accepted, one dropped).
  accountOfScript(
    'builder.talk_to_npc({ x: 13, y: 8, expectedTargetId: "npc_pierre" });\nbuilder.move_to_tile({ x: 12, y: 8 });',
    2,
    "talk_to_npc->move_to_tile",
  );
  accountOfScript("builder.move_to_tile({ x: 12, y: 8 });\nbuilder.move_to_tile({ x: 12 });", 2, "second call refused");
  assert.ok(examined > 20, `the account was measured over ${examined} answers`);
  assert.deepEqual(faults, [], faults.join("\n"));
});

/**
 * THE LOOP SHAPES THIS TOOL COULD TEACH, each named with the property it breaks.
 *
 * The first four are the only batch constructs the description could carry, and exactly one of them is the shape a plan
 * is written in: `for`. The rest are the vocabulary of the form that was removed - a second way to write a loop in a
 * script that is already JavaScript, written in our row model rather than in hers - so their return is the defect this
 * gate exists for, whatever spelling it comes back under.
 */
const LOOP_SHAPES: readonly Readonly<{ name: string; pattern: RegExp }>[] = Object.freeze([
  Object.freeze({ name: "for", pattern: /for \(/u }),
  Object.freeze({ name: "while", pattern: /while \(/u }),
  Object.freeze({ name: "do", pattern: /do \{/u }),
  Object.freeze({ name: "forEach", pattern: /\.forEach\(/u }),
  Object.freeze({ name: "for_each", pattern: /\bfor_each\b/u }),
  Object.freeze({ name: "where", pattern: /\bwhere\b/u }),
  Object.freeze({ name: "occupant", pattern: /\boccupant\b/u }),
  Object.freeze({ name: "row", pattern: /\brow\b/u }),
  Object.freeze({ name: "source", pattern: /\bsource\b/u }),
]);

function taughtLoopShapes(description: string): readonly string[] {
  return LOOP_SHAPES.filter((shape) => shape.pattern.test(description)).map((shape) => shape.name);
}

/**
 * `two_ways_to_write_a_loop`, as one reading both the gate and its falsifier take.
 *
 * THE POPULATION IS THE TWO AUTHORITIES, not a list of wishes: the plan grammar's own form list (`PLAN_FORM_ACTION_IDS`,
 * the ids the compiler can emit that are not published actions) and the loop vocabulary the description actually carries.
 * The property is that there is exactly one loop shape - `for` - and no form beside it.
 */
function twoWaysToWriteALoopFinding(description: string, forms: readonly string[]): string | undefined {
  const taught = taughtLoopShapes(description);
  const verdict = `forms examined ${String(LOOP_SHAPES.length + forms.length)} · loops ${String(taught.length)} · other ${String(forms.length)}`;
  if (forms.length > 0)
    return `two_ways_to_write_a_loop:${forms.join(",")}: a plan form is a second way to write a loop this script can already write - ${verdict}`;
  const other = taught.filter((shape) => shape !== "for");
  if (taught.length !== 1 || other.length > 0)
    return `two_ways_to_write_a_loop:${other.length === 0 ? "none" : other.join(",")}: the script is JavaScript and the batch is one \`for\` loop - ${verdict}`;
  return undefined;
}

/**
 * `a_script_form_is_reachable_from_the_description`, as one reading both the gate and its falsifier take.
 *
 * The absence of this gate is why a form can live while nobody uses it: the grammar accepted `for_each` and the
 * description taught it, and when the teaching was withdrawn the form stayed - accepted by the grammar, named nowhere a
 * model reads. A form the compiler accepts and the description does not teach is a call nothing can learn, so it is red
 * BY NAME here, and the day the list stops being empty it must be taught in the same edit.
 */
function scriptFormReachabilityFinding(description: string, forms: readonly string[]): string | undefined {
  for (const form of forms)
    if (!description.includes(form))
      return `a_script_form_is_reachable_from_the_description:${form}: the grammar accepts it and the description never teaches it`;
  return undefined;
}

test("two_ways_to_write_a_loop: exactly one loop shape is taught and accepted", () => {
  assert.equal(
    twoWaysToWriteALoopFinding(planWorkDescription(CATALOG_ACTIONS), PLAN_FORM_ACTION_IDS),
    undefined,
    "the description teaches one loop shape over a snapshot family, and the grammar accepts no form beside it",
  );
  assert.deepEqual(
    taughtLoopShapes(planWorkDescription(CATALOG_ACTIONS)),
    ["for"],
    "and the shape it teaches is `for`, this time read back from the rendered text rather than assumed",
  );
});

test("two_ways_to_write_a_loop is red on a second loop shape, and names it", () => {
  const description = planWorkDescription(CATALOG_ACTIONS);
  // A second way to write the same batch, in the spelling a model most plausibly reaches for.
  const second =
    description + "\nfor (const tile of snapshot.soilTiles) snapshot.soilTiles.forEach((t) => void t); // .forEach(\n";
  assert.match(
    twoWaysToWriteALoopFinding(second, []) ?? "",
    /^two_ways_to_write_a_loop:forEach: .*forms examined \d+ · loops \d+ · other 0$/u,
    "a description that teaches two loop shapes is refused by name, with the population it examined",
  );
  assert.match(
    twoWaysToWriteALoopFinding(description, ["for_each"]) ?? "",
    /^two_ways_to_write_a_loop:for_each: /u,
    "and a grammar that accepts a form beside the language is refused by the form's own name",
  );
});

test("a_script_form_is_reachable_from_the_description: every accepted form is taught", () => {
  assert.equal(
    scriptFormReachabilityFinding(planWorkDescription(CATALOG_ACTIONS), PLAN_FORM_ACTION_IDS),
    undefined,
    "no plan form exists, so every node the compiler writes is an action the description already names",
  );
  // ZERO POPULATION IS STATED, NOT SILENT: the list is empty by decision, and a form added to it without teaching it is
  // the defect this gate catches - which the next case proves it still does.
  assert.deepEqual(PLAN_FORM_ACTION_IDS, [], "the declared form list is empty: a batch is a `for` loop");
});

test("a_script_form_is_reachable_from_the_description is red on a form the description never names", () => {
  const message = scriptFormReachabilityFinding(planWorkDescription(CATALOG_ACTIONS), ["for_each"]);
  assert.match(
    message ?? "",
    /^a_script_form_is_reachable_from_the_description:for_each: /u,
    "a form the grammar accepts and the description does not teach is refused by name",
  );
});

/**
 * THE EXAMPLE IN THE DESCRIPTION IS A SCRIPT, AND A SCRIPT IS EITHER ONE THE COMPILER ACCEPTS OR A LESSON IN NOT
 * COPYING IT.
 *
 * <p>
 * MEASURED WHILE READING `round81`: the till loop printed `charge: charge: 0`. The `charge` pair is composed by
 * `planExampleCharge` (name and value, read from the wire's own integer bound) and one call site wrote `charge: ` beside
 * it, so the example was a `SyntaxError` - `plan_script_threw:SyntaxError`, which is not even a refusal the author can act
 * on, because it names the parser and not the call. Every companion that copied the taught batch therefore had to write
 * her own loop, and a loop written from a sentence about a family is a loop without the family's condition.
 * </p>
 *
 * <p>
 * THE POPULATION IS THE RENDERED EXAMPLE, taken from the description's own `// In order:` block to its end and compiled
 * VERBATIM - comments included, because a companion copying the block copies them. Two calls were unreadable there: the
 * till loop printed `charge: charge: 0` (a `SyntaxError`, so the example taught a loop nobody could run), and the sentence
 * naming the refused words (`timers`, eval, the network) sat INSIDE the block, where a verbatim copy was refused
 * `plan_script_uses_forbidden:eval` and lost the whole script with it. That sentence now sits above the block: it is prose
 * about the language, not a line of the example.
 *
 * `round81`'s patch is bare on purpose - a plan that composes nothing would answer `plan_script_empty_no_builder_call`,
 * which is a different defect and would hide a syntax error behind itself.
 * </p>
 */
test("the recipe's door example checks both exit tables so a farmhouse door is not read from warps alone", () => {
  const description = planWorkDescription(CATALOG_ACTIONS);
  const example = description.slice(description.indexOf("// In order:"));
  assert.match(example, /snapshot\.doorTargets/u);
  const compiled = compile(example, {
    enabledActionIds: ["till_soil", "water_crop", "enter_exit"],
    location: "Farm",
    warps: [exitRow(80, 15, "BusStop")],
    doorTargets: [exitRow(64, 14, "FarmHouse")],
    soilTiles: [
      { x: 60, y: 18, hoeDirt: false, blockX: 60, blockY: 18, blockW: 2, blockH: 1 },
      { x: 61, y: 18, hoeDirt: false, blockX: 60, blockY: 18, blockW: 2, blockH: 1 },
    ],
    cropTargets: [crop("crop_01", 11, 10)],
  });
  const enterExit = nodesOf(compiled).find((node) => node.actionId === "enter_exit");
  assert.ok(enterExit, "the example composes the building door from doorTargets");
  assert.deepEqual(enterExit.arguments, {
    x: { type: "integer", canonicalValue: "64" },
    y: { type: "integer", canonicalValue: "14" },
  });
});

test("the recipe's examples are a script the compiler accepts", () => {
  const description = planWorkDescription(CATALOG_ACTIONS);
  const example = description.slice(description.indexOf("// In order:"));
  assert.ok(example.length > 0, "blocked: the description carries no example block to compile");
  const compiled = compile(example, {
    enabledActionIds: ["till_soil", "water_crop"],
    soilTiles: [
      { x: 60, y: 18, hoeDirt: false, blockX: 60, blockY: 18, blockW: 2, blockH: 1 },
      { x: 61, y: 18, hoeDirt: false, blockX: 60, blockY: 18, blockW: 2, blockH: 1 },
    ],
    cropTargets: [crop("crop_01", 11, 10)],
  });
  if (compiled.status !== "compiled")
    assert.doesNotMatch(
      compiled.reasonCode,
      /^plan_script_(?:threw|unknown_action):/u,
      `a call the description teaches is a call the compiler refuses (${compiled.reasonCode}): ${example}`,
    );
  const written = compiled.status === "refused" ? [] : nodesOf(compiled).map((node) => node.actionId);
  for (const taught of ["till_soil", "water_crop"])
    assert.ok(
      written.includes(taught),
      `${taught}'s loop in the example composes its step, so the example is a shape she can copy: ${written.join(", ")}`,
    );
});

type IteratedFamilyReading = Readonly<{
  families: readonly string[];
  conditioned: number;
  bare: readonly string[];
  expired: readonly string[];
}>;

/**
 * The loops the recipe writes, as family -> the variable it binds that family's row to.
 *
 * The pattern is the one loop shape the description teaches (`for (const row of snapshot.<family>)`), so the population
 * is the recipe's own iterated families: a family mentioned in prose is not iterated by a plan and is not judged here.
 */
function iteratedLoops(description: string): ReadonlyMap<string, string> {
  const loops = new Map<string, string>();
  for (const match of description.matchAll(/for \(const ([a-z][A-Za-z0-9_]*) of snapshot\.([a-z][A-Za-z0-9_]*)/gu))
    loops.set(match[2] as string, match[1] as string);
  return loops;
}

/**
 * The recipe text from one family's mention to the end of the loop it is named in, or `undefined` when the recipe never
 * names it.
 *
 * The end is the closing brace of the first block after the mention, so the slice covers the `if` a guard is written as
 * and stops before the next family's loop - which is what makes a guard count for the family it is written under.
 */
function loopBodyOf(description: string, family: string): string | undefined {
  const at = description.indexOf(`snapshot.${family}`);
  if (at < 0) return undefined;
  const rest = description.slice(at);
  const end = rest.search(/\n\}/u);
  return end < 0 ? rest : rest.slice(0, end);
}

function iteratedFamilyReading(
  description: string,
  declared: Readonly<Record<string, PlanIterationCondition>> = PLAN_ITERATION_CONDITIONS,
): IteratedFamilyReading {
  const loops = iteratedLoops(description);
  const families = [...loops.keys()].sort();
  const bare: string[] = [];
  let conditioned = 0;
  for (const family of families) {
    const entry = declared[family];
    if (entry === undefined) {
      bare.push(family);
      continue;
    }
    if ("rowField" in entry) {
      const body = loopBodyOf(description, family) ?? "";
      const guard = new RegExp(
        `if \\(${loops.get(family) as string}\\.${entry.rowField} === ${String(entry.workWhen)}\\b`,
        "u",
      );
      if (!guard.test(body)) {
        bare.push(family);
        continue;
      }
    }
    conditioned += 1;
  }
  const expired = Object.keys(declared)
    .filter((family) => !families.includes(family))
    .sort();
  return Object.freeze({
    families: Object.freeze(families),
    conditioned,
    bare: Object.freeze(bare),
    expired: Object.freeze(expired),
  });
}

/**
 * The wire's own declaration of one family's row fields, read from the document rather than restated here.
 *
 * A `rowField` a condition names has to be a property the Mod really publishes on that family's rows: without this the
 * table could declare a guard the example also writes and the two would agree about a field nothing publishes.
 */
function wireRowFieldNames(family: string): readonly string[] {
  const schema = JSON.parse(readFileSync(resolve(hostRoot, "../protocol/bridge-v1.schema.json"), "utf8")) as {
    $defs?: Record<string, { properties?: Record<string, { items?: { $ref?: string } }> }>;
  };
  const reference = schema.$defs?.snapshot?.properties?.[family]?.items?.$ref;
  if (typeof reference !== "string") return [];
  const properties = schema.$defs?.[reference.slice(reference.lastIndexOf("/") + 1)]?.properties;
  return properties === undefined ? [] : Object.keys(properties).sort();
}

/**
 * Whether one family's own row line prints a field's state: the same row with the field `true` and with it `false`,
 * rendered through `nearbyTargetFamilies` - the composer the per-turn block is built from.
 *
 * MEASURED ON THE RENDERER, NOT ON A DECLARATION. `ROW_STATE_FIELDS` declares the one `field`/`label` pair a family told
 * apart by one state carries, and a family that prints several (`cropTargets`' 已浇水 / 已熟 / 枯萎, `cropTargetSuffix`) is
 * worded by its own suffix function and sits in no such table - so a table read called `watered` unprintable while the
 * crop row had been printing 已浇水 for it all along.
 */
function rowPrintsState(family: string, field: string): boolean {
  const rendered = (value: boolean): string | undefined =>
    nearbyTargetFamilies({
      tile: { x: 90, y: 92 },
      [family]: [{ x: 91, y: 92, [field]: value }],
    } as unknown as Snapshot).find((entry) => entry.family === family)?.rendered;
  const whenTrue = rendered(true);
  return whenTrue !== undefined && whenTrue !== rendered(false);
}

/**
 * The row-prints-the-guarded-state crossing: a guard on a field no row of that family prints is not a condition she can
 * read.
 *
 * THE REPLAY IS `e7fd043f` (`round80`): the recipe already wrote `if (soil.hoeDirt !== true)` over `snapshot.soilTiles`,
 * and the soil family's row printed its tile and nothing about the Hoe - the block called a worked block 「可锄的地块」,
 * and 54 tills were dispatched at ground already under it. This reading names the family and the field, on a tree where
 * both halves of `PLAN_ITERATION_CONDITIONS` would have said the condition was declared.
 */
function unprintedGuardFindings(
  reading: IteratedFamilyReading,
  conditions: Readonly<Record<string, PlanIterationCondition>> = PLAN_ITERATION_CONDITIONS,
): readonly string[] {
  return reading.families.flatMap((family) => {
    const entry = conditions[family];
    if (entry === undefined || !("rowField" in entry)) return [];
    if (rowPrintsState(family, entry.rowField)) return [];
    return [
      `a_row_a_plan_iterates_says_when_iterating_it_is_work:${family}:${entry.rowField} ` +
        "(the recipe guards on it and no row of that family prints it)",
    ];
  });
}

/**
 * The Mod source a `publishedAsWork` reason cites, in the one spelling a citation may take: `<file>.cs:<symbol>`.
 *
 * A RANGE IS NOT A CITATION: this reason cited `farmhandtargetdiscovery.cs` by a line range while it claimed
 * `DiscoverCropTargets` publishes only rows that need water, the file grew to 2,843 lines, the function moved out of the
 * range, and nothing about the reason changed - so it kept claiming an anchor that had silently moved. A symbol is looked
 * up wherever it went, which is what makes the anchor checkable.
 */
const PUBLICATION_CITATION = /`([A-Za-z][A-Za-z0-9_.]*)\.cs:([A-Za-z_][A-Za-z0-9_]*)`/u;

/**
 * The anchor a `publishedAsWork` reason owes: a citation of the Mod code, in the one spelling that can be resolved.
 *
 * WITHOUT THIS, `publishedAsWork` IS A FREE-TEXT EXCUSE: the exemption would be prose a lane could write about any family
 * - the list of reasons that outlive their reason, which is what every other table in this tree avoids by deriving its
 * population. THIS TEST OWNS THE SHAPE AND NOT THE RESOLUTION: whether the file really carries the symbol is
 * `gates/stardew/check-stardew-source-citations.mjs`, which resolves every citation in the tree through
 * `tools/lib/source-citation.mjs` - a host test cannot import that module (it is outside this program's root directory),
 * and a second resolver here would be a second answer to the same question.
 *
 * WHAT THAT GATE DOES NOT SAY either, and no gate can: finding the symbol proves the reason points at code that exists,
 * and it does NOT prove that code still publishes only rows needing the work - that second question is a reading of the
 * C# predicate, owed by whoever changes it.
 */
function publicationAnchorFindings(family: string, reason: string): readonly string[] {
  const prefix = `a_row_a_plan_iterates_says_when_iterating_it_is_work:${family}:published-as-work`;
  if (PUBLICATION_CITATION.test(reason)) return [];
  return [`${prefix} (the reason cites no \`<file>.cs:<symbol>\`, so nothing in the Mod anchors it)`];
}

test("a_row_a_plan_iterates_says_when_iterating_it_is_work: every family the recipe iterates states its condition", () => {
  const reading = iteratedFamilyReading(planWorkDescription(CATALOG_ACTIONS));
  console.log(
    `a_row_a_plan_iterates_says_when_iterating_it_is_work: families ${String(reading.families.length)} · ` +
      `with-a-condition ${String(reading.conditioned)} · bare ${String(reading.bare.length)} ` +
      `(${reading.families.join(", ")})`,
  );
  // Refuse to pass on nothing: a recipe that iterates no family agrees with every assertion below.
  assert.ok(
    reading.families.length > 0,
    "blocked: the recipe iterates no snapshot family, so this gate examined nothing",
  );
  assert.deepEqual(
    reading.bare,
    [],
    `these families are iterated by a recipe that never says when iterating them is work: ${reading.bare.join(", ")}`,
  );
  assert.deepEqual(
    reading.expired,
    [],
    `these conditions outlived the loops that named them: ${reading.expired.join(", ")}`,
  );
  assert.deepEqual(
    unprintedGuardFindings(reading),
    [],
    "a loop guards on a state no row of its family prints, which is `round80`'s tree",
  );
  // A condition may only name a field the wire publishes for that family's rows, and a `publishedAsWork` reason may only
  // claim a publication the Mod's own source really holds.
  const unanchored = reading.families.flatMap((family) => {
    const entry = PLAN_ITERATION_CONDITIONS[family];
    if (entry === undefined) return [];
    if ("publishedAsWork" in entry) return publicationAnchorFindings(family, entry.publishedAsWork);
    const fields = wireRowFieldNames(family);
    return fields.includes(entry.rowField)
      ? []
      : [
          `a_row_a_plan_iterates_says_when_iterating_it_is_work:${family}:${entry.rowField} ` +
            `(the wire publishes ${fields.length === 0 ? "no row record for this family" : fields.join(", ")})`,
        ];
  });
  assert.deepEqual(unanchored, [], `a condition rests on something nothing publishes: ${unanchored.join(" | ")}`);
});

/**
 * AN EMPTY READ OF A FAMILY THAT PUBLISHES ONLY WORK SAYS SO, IN THE ANSWER THAT REFUSED IT.
 *
 * THE WORDS BELONG TO THE TABLE, not to this test and not to the description: `PLAN_ITERATION_CONDITIONS` already owns the
 * claim that every published row of the family needs the work, and `callerWords` is that claim as the caller reads it. The
 * description cannot carry it - the plan description and the Game floor share `GAME_PROSE_PAIR_BUDGET_CHARS`, and adding a
 * sentence to the pair is the thing that gate refuses - so the fact stands where the refusal is answered.
 *
 * THE FAMILY IT IS MEASURED ON IS THE SOIL ONE, because it is the only family left whose publication is the condition.
 * The crop family carried words like these until `multiplayer-loop-c0483a92` showed what they cost: see the case below.
 */
test("an_empty_read_of_a_family_that_publishes_only_work_says_what_its_rows_are", () => {
  // THE POPULATION, so a family added later arrives with its words or fails here by name.
  const workOnly = Object.entries(PLAN_ITERATION_CONDITIONS).filter(([, condition]) => "publishedAsWork" in condition);
  assert.ok(workOnly.length > 0, "blocked: no family publishes only work, so the words this gate reads have no owner");
  for (const [family, condition] of workOnly)
    assert.ok(
      "publishedAsWork" in condition && condition.callerWords.includes(`\`${family}\``),
      `${family} publishes only work, so it declares the words an empty read of it is answered with`,
    );
  // THE MEASURED LOOP: the recipe's own soil loop over a patch already under the Hoe, which publishes no row at all.
  const refused = compile(
    "for (const soil of snapshot.soilTiles) {\n  builder.till_soil({ x: soil.x, y: soil.y, charge: 0 });\n}",
    {
      enabledActionIds: ["till_soil"],
      soilTiles: [],
      weedTargets: [{ targetId: "weed_12_10", location: "Farm", x: 12, y: 10, health: 0, isWeeds: true }] as never,
    },
  );
  assert.equal(refusalOf(refused), "plan_script_empty_no_builder_call:rows=soilTiles:0");
  const hint = describeEmptyPlanHint(refused.status === "refused" ? refused.snapshotReads : undefined) ?? "";
  assert.match(
    hint,
    /soilTiles had 0 entries/u,
    "the count is named, because a count with no meaning is what she retries",
  );
  const soilCondition = PLAN_ITERATION_CONDITIONS.soilTiles as { readonly callerWords: string };
  assert.ok(
    hint.includes(soilCondition.callerWords),
    `what an empty \`soilTiles\` means is said, in the table's own words: ${hint}`,
  );
});

/**
 * A FAMILY THAT PUBLISHES EVERY ROW OWES THE CALLER NO MEANING FOR ITS EMPTINESS, AND THE ONE IT USED TO OWE WAS FALSE.
 *
 * <p>
 * MEASURED (`multiplayer-loop-c0483a92`). At the pond she read `cropTargets: 0` and the answer said the family
 * "publishes only crops that still need water, so an empty read means there is none here to water". Back in the field the
 * same family published `cropTargets[0]={…"watered":true}`, and the plan she wrote from that sentence was a full
 * `water_crop` batch: 19 `crop_already_watered` refusals and two `plan_script_not_enough_water`, plus the turns.
 * </p>
 *
 * <p>
 * BOTH READINGS WERE OF THE SAME FAMILY: `DiscoverCropTargets` publishes every crop tile in its window whatever state it
 * is in (`farmhandtargetdiscovery.cs:DiscoverCropTargets`). An empty `cropTargets` says there is no crop tile in reach -
 * not that the work is done - and a whole-map count of what needs water is `wateringWhereabouts`' answer, not this
 * family's.
 * </p>
 */
test("an_empty_cropTargets_read_names_its_count_and_not_a_meaning_the_family_does_not_carry", () => {
  const refused = compile(
    "for (const c of snapshot.cropTargets) {\n  if (c.watered === false) builder.water_crop({ x: c.x, y: c.y, charge: 0 });\n}",
    {
      enabledActionIds: ["water_crop"],
      cropTargets: [],
      weedTargets: [{ targetId: "weed_12_10", location: "Farm", x: 12, y: 10, health: 0, isWeeds: true }] as never,
    },
  );
  assert.equal(refusalOf(refused), "plan_script_empty_no_builder_call:rows=cropTargets:0");
  const hint = describeEmptyPlanHint(refused.status === "refused" ? refused.snapshotReads : undefined) ?? "";
  assert.match(hint, /cropTargets had 0 entries/u, "the count is named, as it was when she paid for it");
  assert.doesNotMatch(
    hint,
    /there is none here to water/u,
    "an empty `cropTargets` is not an empty field: the family publishes the watered tiles too, and reading its emptiness " +
      "as the work being done is what made a full `water_crop` batch look worth writing",
  );
});

/**
 * The loop the recipe writes over one family, taken out of the rendered description: from its `for (` to its closing
 * brace.
 *
 * The script a test compiles below is the product's own sentence, not a second copy of it - which is what makes the
 * reading a statement about what the recipe composes rather than about what this file would have written.
 */
function loopSourceOf(description: string, family: string): string {
  const start = description.search(new RegExp(`for \\(const [a-z][A-Za-z0-9_]* of snapshot\\.${family}\\)`, "u"));
  if (start < 0) assert.fail(`the recipe writes no loop over \`${family}\``);
  const end = description.indexOf("\n}", start);
  assert.notEqual(end, -1, `the \`${family}\` loop is closed`);
  return description.slice(start, end + 2);
}

/**
 * ROUND81, MEASURED WITHOUT A LIVE RUN: the recipe's own soil loop, compiled against the patch `plan_35` was written for.
 *
 * <p>
 * The live reading is the measurement this stands in for and it cannot be re-taken here (one run is in progress): `plan_35`
 * composed 25 `till_soil` nodes over x 58..70, y 18..20, every one answered `soil_already_tilled` with
 * `before=HoeDirt;settled_by=engine_flag:hoedirt=present`, and the run carries no `soil_tilled` receipt at all - so the
 * field was under the Hoe from the first observation, which is what the save template copies. What is measurable without
 * the game is what the RECIPE does with those rows, because the loop is a script and the compiler is in this tree.
 * </p>
 *
 * <p>
 * The two halves are the same sentence: over a patch whose rows say `hoeDirt: true` the loop writes NO call at all (the
 * compiler answers `plan_script_empty_no_builder_call`, which is the count of a plan that composed nothing), and over the
 * same patch with `hoeDirt: false` it writes the tills. That is the property the row's word has to carry: her reading said
 * `可种植 true`, and nothing in that word is the `hoeDirt` the guard tests.
 * </p>
 */
test("round81_composition: the recipe's own soil loop writes no till node over a patch already under the Hoe", () => {
  const loop = loopSourceOf(planWorkDescription(CATALOG_ACTIONS), "soilTiles");
  // THE PATCH `plan_35` WAS WRITTEN FOR: 39 tiles, 13 by 3. It was cut to ten while the receiver refused a program above
  // 32 edges (`too_many_edges`), and ten short rows kept the fixture under a bound that has nothing to do with how much
  // ground a plan may work. The patch is the measurement's own size again.
  // THE TWO READINGS THE SPLIT MAKES POSSIBLE, instead of one family claiming both states: a site family that names
  // the worked patch (nothing to do) and one that names the bare patch (39 tills).
  const patch = () =>
    Array.from({ length: 39 }, (_, index) => ({
      x: 58 + (index % 13),
      y: 18 + Math.floor(index / 13),
      blockX: 58,
      blockY: 18,
      blockW: 13,
      blockH: 3,
    }));
  const worked = compile(loop, { enabledActionIds: ["till_soil"], soilTiles: [] });
  assert.equal(worked.status, "refused", "a patch already under the Hoe is a loop with nothing to do");
  assert.equal(
    refusalOf(worked),
    "plan_script_empty_no_builder_call:rows=soilTiles:0",
    "and the answer says so by name rather than submitting an empty programme",
  );
  const bare = compile(loop, { enabledActionIds: ["till_soil"], soilTiles: patch() });
  assert.notEqual(
    bare.status,
    "refused",
    `the same loop over ground the Hoe admits composes work: ${String(bare.status)}`,
  );
  assert.ok(
    nodesOf(bare).every((node) => node.actionId === "till_soil"),
    "and every node it writes is the till the rows asked for",
  );
});

/**
 * THE CROP FAMILY PUBLISHES WATERED AND UNWATERED CROPS ALIKE, SO THE RECIPE'S OWN LOOP HAS TO GUARD ON THAT.
 *
 * <p>
 * MEASURED (`multiplayer-loop-c0483a92`). In the field `cropTargets` published `cropTargets[0]={…"watered":true}` beside
 * the dry rows, and the crop loop the description teaches wrote one `water_crop` per row: the Mod answered 19
 * `crop_already_watered`, and the plan's water was priced against rows nothing could water
 * (`plan_script_not_enough_water:planned=38:held=14`, then `planned=21:held=10`). The loop is a shape she copies, so the
 * guard belongs in the text rather than in a sentence beside it.
 * </p>
 *
 * <p>
 * THE ROWS BELOW ARE THE MEASURED SHAPE: one tile the family publishes WITH `watered: true` and one without. Over them the
 * loop composes a step for the dry tile alone, and the sentence above it names the flag - a caller who reads a loop that
 * filters has to know which field did it.
 * </p>
 */
test("the recipe's crop loop stands aside for a tile the family publishes as already watered", () => {
  const description = planWorkDescription(CATALOG_ACTIONS);
  const loop = loopSourceOf(description, "cropTargets");
  assert.match(
    description,
    /`cropTargets` carries the crop's own `watered` flag/u,
    "the sentence above the loop says the row carries the crop's own water state, which is what the guard reads",
  );
  assert.match(loop, /if \(crop\.watered === false\)/u, "and the loop itself guards on that flag");
  const compiled = compile(loop, {
    enabledActionIds: ["water_crop"],
    cropTargets: [crop("crop_01", 11, 10, true), crop("crop_02", 12, 10, false)],
  });
  assert.equal(
    compiled.status,
    "compiled",
    `the measured rows are a plan the compiler accepts: ${String(compiled.status)}`,
  );
  assert.deepEqual(
    nodesOf(compiled)
      .filter((node) => node.actionId === "water_crop")
      .map((node) =>
        [node.arguments.x, node.arguments.y].map((value) =>
          value !== undefined && "canonicalValue" in value ? String(value.canonicalValue) : "?",
        ),
      ),
    [["12", "10"]],
    "the tile the family published as already watered buys no step; the dry one beside it buys the water",
  );
});

test("a_row_a_plan_iterates_says_when_iterating_it_is_work is red on a bare family, and names it", () => {
  const description = planWorkDescription(CATALOG_ACTIONS);
  // No declaration at all: every family the recipe iterates is named, which is the state a new family arrives in.
  assert.deepEqual(
    iteratedFamilyReading(description, {}).bare,
    ["cropTargets", "soilTiles"],
    "a family iterated by the recipe with no declared condition is named by the gate",
  );
  // A DECLARED `rowField` CONDITION THE TEXT DOES NOT CARRY IS THE OTHER HALF: this is what a family that demands a
  // guard would look like beside the one the recipe writes unguarded - the reading names the family, and it is the text
  // that decides, not the table. THE FIELD IS `hoeDirt` ON THE SOIL FAMILY, which is `e7fd043f`'s own replay: a declared
  // guard on a state the soil row has never printed.
  assert.deepEqual(
    unprintedGuardFindings(iteratedFamilyReading(description), {
      ...PLAN_ITERATION_CONDITIONS,
      soilTiles: { rowField: "hoeDirt", workWhen: true },
    }),
    [
      "a_row_a_plan_iterates_says_when_iterating_it_is_work:soilTiles:hoeDirt (the recipe guards on it and no row of that family prints it)",
    ],
    "a declared guard no row of the family prints is named by family and field",
  );
  // THE SAME READING, ON THE FAMILY THE RECIPE GUARDS ON TODAY: `tileBlockedNow` is a field the crop row PUBLISHES and a
  // state its line never prints - so a guard written on it would be one she could not read either.
  assert.deepEqual(
    unprintedGuardFindings(iteratedFamilyReading(description), {
      ...PLAN_ITERATION_CONDITIONS,
      cropTargets: { rowField: "tileBlockedNow", workWhen: true },
    }),
    [
      "a_row_a_plan_iterates_says_when_iterating_it_is_work:cropTargets:tileBlockedNow (the recipe guards on it and no row of that family prints it)",
    ],
    "a guard on a state the row carries but never states is refused by name too",
  );
  // An entry cannot outlive its loop.
  assert.deepEqual(
    iteratedFamilyReading(description, {
      ...PLAN_ITERATION_CONDITIONS,
      machineTargets: { rowField: "machineType", workWhen: true },
    }).expired,
    ["machineTargets"],
    "a condition for a family the recipe no longer iterates is red by that family's own name",
  );
  // A GUARD THE ROW DOES PRINT IS PASSED: this is the crossing read back from the renderer, and the crop family's row has
  // been printing 已浇水 for `watered` since the two crop families were merged into one.
  assert.deepEqual(
    unprintedGuardFindings(iteratedFamilyReading(description)),
    [],
    "every family the recipe guards on prints that state on its own row",
  );
  // And a `publishedAsWork` reason has to cite Mod source in the one spelling that can be resolved.
  assert.match(
    publicationAnchorFindings("soilTiles", "every row needs tilling")[0] ?? "",
    /^a_row_a_plan_iterates_says_when_iterating_it_is_work:soilTiles:published-as-work \(the reason cites no /u,
    "an excuse with no citation is a reason and not an anchor",
  );
  // A RANGE IS NOT A CITATION: the shipped reason cited `farmhandtargetdiscovery.cs` by the line range this builds, until
  // that file grew to 2,843 lines and the range stopped containing `DiscoverCropTargets` - which no test could see, and
  // which is why the citation form is a symbol now. The old spelling is CONSTRUCTED rather than written here, because a
  // line-range citation in this tree's text is exactly what `gates/stardew/check-stardew-source-citations.mjs` refuses.
  const oldRange = `farmhandtargetdiscovery.cs:${String(2217)}-${String(2238)}`;
  assert.match(
    publicationAnchorFindings(
      "cropTargets",
      `\`DiscoverCropTargets\` answers only \`CropNeedsWater\` rows (\`${oldRange}\`)`,
    )[0] ?? "",
    /the reason cites no `<file>\.cs:<symbol>`/u,
    "a line range expires silently and is not the anchor the reason can be checked against",
  );
  // A SYMBOL THAT IS NOT THERE IS THE OTHER GATE'S READING, and this case says where: the tree-wide citation gate resolves
  // every `<file>.cs:<symbol>` against the declaration it names, so a renamed `DiscoverCropTargets` is red there by file,
  // symbol and claim. The name is CONSTRUCTED here for the same reason the range is - a symbol citation of this Mod that
  // nothing declares must not sit in the tree's text, or the gate would be red on its own falsifier.
  const renamed = `${`${String("DiscoverCropTargets")}EveryCrop`}`;
  assert.doesNotMatch(
    `farmhandtargetdiscovery.cs:${renamed}`,
    PUBLICATION_CITATION,
    "a symbol this Mod does not declare is still a citation by shape, and only the resolving gate can refuse it",
  );
  assert.deepEqual(
    publicationAnchorFindings(
      "soilTiles",
      (PLAN_ITERATION_CONDITIONS.soilTiles as { publishedAsWork: string }).publishedAsWork,
    ),
    [],
    "the shipped reason cites the Mod code in the one spelling the resolving gate can follow",
  );
});

/**
 * A TILE OUTSIDE THE SNAPSHOT'S WINDOW IS NOT A TILE THE SNAPSHOT MEASURED EMPTY.
 *
 * <p>
 * Every displaced family is published through the Mod's Chebyshev discovery radius
 * (`ExecutionManager.TargetDiscoveryRadius`, six tiles), so past it the submit-moment snapshot holds no row for ANY
 * tile - not "no target", but "not asked". The compiler folded the two and refused a 3x20 strip the session had just
 * read tile by tile: `patch-3x20` dropped 30 of 30 clear nodes with
 * `plan_script_target_not_in_the_submitted_snapshot:weedTargets:51,7` for a strip that was genuinely full of weeds.
 * </p>
 *
 * <p>
 * THE ONE READING THAT REACHES SUCH A TILE is the rectangle query, and its rows reached only the model's answer. This
 * suite drives that reading into the compile the way the bridge now records it, and asserts the answers apart:
 * (1) INSIDE the window a family listing nothing is a measurement, and it refuses the step whose value has to be COPIED
 * (`remove_placed_item`'s id, `plan_script_target_not_in_the_submitted_snapshot`) while the same silence is no refusal at
 * all for a reading the body MINTS; (2) OUTSIDE it, a tile nothing on this side named is refused as
 * `plan_script_target_outside_the_read`, which states how many tiles the surviving read covers - or `replaced`, because
 * only the last read survives; (3) OUTSIDE it, a tile this session DID read is admitted when the action's reading is the
 * body's to mint at execution, and refused by name when it is not.
 * </p>
 *
 * <p>
 * WHY THE MINTS DECIDE WHICH SILENCE REFUSES: a value the executor answers for is answered from the LIVE tile at the
 * moment it acts, so a row this side never read is not a proof that the step cannot run - it is the reason the step is
 * written with a tile and no id. Only a reading that has to be COPIED can be refused for a missing row, which is the one
 * distinction every case below turns on.
 * </p>
 *
 * <p>
 * WHY ADMITTED AT ALL: the read is a PERMISSION, not a promise. It says what stood on the tile when she looked; the
 * promise is kept by the Mod, which mints the target at the moment it acts and refuses `*_target_changed` when the world
 * moved. That is why no revision equality is asserted anywhere below - a stale read that names the right tile and kind
 * is still good enough to let the node exist.
 * </p>
 */
const STRIP = Object.freeze({ x: 30, y: 4, w: 3, h: 20 });

/**
 * One row of an answered rectangle, in every field the wire publishes for a tile.
 *
 * The row is the SHAPE THE MOD SENDS (`isTileAreaRow`'s closed set), not a projection of it: the plan loops this answer
 * now, so a fixture narrowed to the two facts the single-tile proof needed would be a fixture of a row the product no
 * longer keeps - and the suite would pass over a binding that drops what she chooses between.
 */
function tileAreaRow(x: number, y: number, occupantKind: string, revision = 11): TileAreaRow {
  const clear = occupantKind === "none";
  return Object.freeze({
    x,
    y,
    tillable: clear,
    occupant: clear ? "none" : "object",
    occupantKind,
    hoed: false,
    watered: false,
    crop: false,
    passable: clear,
    surface: "soil",
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    detail: null,
    observedAtRevision: revision,
  });
}

/** The rows of one rectangle, what the Mod's classifier found on every tile of it. */
function readRows(
  rectangle: Readonly<{ x: number; y: number; w: number; h: number }>,
  occupantKind: string,
  revision = 11,
): readonly TileAreaRow[] {
  const rows: TileAreaRow[] = [];
  for (let offsetY = 0; offsetY < rectangle.h; offsetY += 1)
    for (let offsetX = 0; offsetX < rectangle.w; offsetX += 1)
      rows.push(tileAreaRow(rectangle.x + offsetX, rectangle.y + offsetY, occupantKind, revision));
  return Object.freeze(rows);
}

const RETAINED_AT_MS = 1_700_000_000_000;

/**
 * The answer the Mod gives for a rectangle that just covers these rows, through the wire's own validator.
 *
 * VALIDATED WHERE IT IS BUILT, so no case below can be written against an answer the wire would have refused:
 * `rows.length + omitted === w * h` is the answer's own accounting, and it is the composition that keeps a fixture honest
 * as the row gains fields.
 */
function answeredRectangle(rows: readonly TileAreaRow[], overrides: Partial<TileAreaResult> = {}): TileAreaResult {
  const xs = rows.map((row) => row.x);
  const ys = rows.map((row) => row.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const w = Math.max(...xs) - x + 1;
  const h = Math.max(...ys) - y + 1;
  const answer: TileAreaResult = Object.freeze({
    status: "answered" as const,
    detail: null,
    x,
    y,
    w,
    h,
    location: "Farm",
    revision: 11,
    areaLimit: 100,
    rows: Object.freeze([...rows]),
    omitted: w * h - rows.length,
    ...overrides,
  });
  assert.equal(
    (answer.rows?.length ?? 0) + answer.omitted,
    answer.w * answer.h,
    "an ASSEMBLED answer accounts for its own box: rows + omitted === w * h",
  );
  return answer;
}

/**
 * One answered rectangle as this session keeps it, through the PRODUCTION retention.
 *
 * `readOf` builds the Mod's answer and lets `retainTileRead` decide what a session keeps, so every case below drives the
 * same function `LocalStardewBridge.tileArea` drives, and no test can hand-write a retention the product would not. The
 * rectangle is then folded into a WORKSPACE (`retainTileReads`), which is what a compile is handed: the rectangles a
 * session has read, per map, not one slot.
 */
function readOf(
  rows: readonly TileAreaRow[],
  overrides: Readonly<{ reads?: number; atMs?: number } & Partial<TileAreaResult>> = {},
): StardewTileWorkspace {
  const { reads = 1, atMs = RETAINED_AT_MS, ...answer } = overrides;
  const retained: StardewTileRead | null = retainTileRead(answeredRectangle(rows, answer), reads, atMs);
  assert.ok(retained !== null, "an answered rectangle is what the retention keeps");
  return retainTileReads(null, retained);
}

/** The one rectangle a single-read workspace holds, so a case can fold a second one beside it. */
function rectangleOf(workspace: StardewTileWorkspace): StardewTileRead {
  const rectangle = workspace.maps[0]?.rectangles[0];
  assert.ok(rectangle !== undefined, "the workspace holds the rectangle it was built from");
  return rectangle;
}

/** The strip's first thirty tiles, written as the loop a plan would carry - the measured 30-node shape. */
function stripCalls(actionId: string, extra: string, tiles = 30): string {
  const body = tiles === 30 ? "y <= 13" : "y <= 23";
  return `for (let y = 4; ${body}; y += 1) for (let x = 30; x <= 32; x += 1) builder.${actionId}({ x, y${extra} });`;
}

test("inside the window a family that lists nothing for her tile measures it, and refuses only the reading that must be copied", () => {
  // (8,8) is Chebyshev 2 from her tile at (10,10): the published families reach it, so `worldObjectTargets: []` is the
  // snapshot MEASURING the tile. `remove_fence`'s identity has to be COPIED - `worldObjectTargets` has no arm in
  // `TileTargetMint` - so the measurement refuses the step, with the code and the words it always had.
  const copying = `builder.remove_fence({ x: 8, y: 8, slot: 0, expectedTargetId: "fence_named_by_hand" });`;
  assert.equal(
    firstRefusalOf(compile(copying, { worldObjectTargets: [] })),
    "plan_script_target_not_in_the_submitted_snapshot:worldObjectTargets:8,8",
  );
  // AND A READ THAT NAMES THE TILE DOES NOT OVERRULE IT. Inside the radius the family's silence is a measurement; if a
  // session read contradicts one, the compile answers with the snapshot's own claim rather than quietly preferring the
  // reading nobody re-checked.
  assert.equal(
    firstRefusalOf(compile(copying, { worldObjectTargets: [] }, readOf(readRows({ x: 8, y: 8, w: 1, h: 1 }, "twig")))),
    "plan_script_target_not_in_the_submitted_snapshot:worldObjectTargets:8,8",
  );
  // THE SAME SILENCE IS NOT A REFUSAL FOR A READING THE BODY MINTS: `cut_weeds` names `weedTargets` and its identity is
  // the executor's, so the tile is answered at the swing instead of the plan losing a step over a row nobody had to copy.
  const minted = compile(`builder.cut_weeds({ x: 8, y: 8 });`, { weedTargets: [] });
  assert.equal(minted.status, "compiled", JSON.stringify(minted.status === "refused" ? minted.reasonCode : null));
  assert.deepEqual(
    Object.keys(nodesOf(minted)[0]!.arguments).sort(),
    ["x", "y"],
    "the tile is the whole step - the executor names the weed",
  );
});

test("outside the window the refusal names the read, and says no reading was made", () => {
  const result = compile(`builder.remove_fence({ x: 30, y: 4, slot: 0, expectedTargetId: "world_named_by_hand" });`, {
    worldObjectTargets: [],
  });
  assert.equal(firstRefusalOf(result), "plan_script_target_outside_the_read:worldObjectTargets:30,4:read_covers=0");
});

test("outside the window a read that does not name the tile covers a stated number of tiles, not hers", () => {
  const elsewhere = readOf(readRows({ x: 40, y: 40, w: 3, h: 3 }, "twig"));
  assert.equal(
    firstRefusalOf(
      compile(
        `builder.remove_fence({ x: 30, y: 4, slot: 0, expectedTargetId: "world_named_by_hand" });`,
        { worldObjectTargets: [] },
        elsewhere,
      ),
    ),
    "plan_script_target_outside_the_read:worldObjectTargets:30,4:read_covers=9",
  );
});

test("outside the window a session that read twice keeps BOTH readings, and says what the merged one covers", () => {
  // THE SINGLE SLOT, GONE: the second rectangle used to replace the first, so this side could only say `replaced` - "I
  // cannot tell you which of your readings the plan was written from". Both rectangles are kept now, per map, so the
  // count is a fact about the merged reading and the first rectangle's tile is still proved by it.
  const second = readOf(readRows({ x: 40, y: 40, w: 3, h: 3 }, "twig"), { reads: 2 });
  assert.equal(
    firstRefusalOf(
      compile(
        `builder.remove_fence({ x: 30, y: 4, slot: 0, expectedTargetId: "world_named_by_hand" });`,
        { worldObjectTargets: [] },
        second,
      ),
    ),
    "plan_script_target_outside_the_read:worldObjectTargets:30,4:read_covers=9",
    "the merged reading covers the tiles of the rectangle that was read, and neither of them is the tile she named",
  );
});

test("a strip this session read compiles its plantings, and every node says where the proof came from", () => {
  // `patch-3x20`'s shape, on the reading that reaches the tiles: thirty plantings down a 3-wide strip the session read as
  // ONE rectangle. `seedTargets` is published and holds nothing, because the strip is twenty tiles outside the window -
  // which is exactly the fold this test exists to keep apart.
  const result = compile(
    stripCalls("plant_seed", `, expectedQualifiedItemId: "(O)472"`),
    { seedTargets: [] },
    readOf(readRows(STRIP, "none")),
  );
  assert.equal(
    result.status,
    "compiled",
    JSON.stringify(result.status === "refused" ? result.reasonCode : result.dropped),
  );
  const nodes = result.status === "compiled" ? result.program.nodes : [];
  assert.equal(nodes.length, 30, "thirty tiles, thirty nodes");
  for (const node of nodes) {
    assert.equal(Object.hasOwn(node.arguments, "expectedTargetId"), false, "the body mints the id at execution");
    assert.equal(Object.hasOwn(node.arguments, "slot"), false, "the body resolves the pack slot at execution");
  }
  // TWO READINGS PER NODE (the id and the slot), each naming the family, the tile it was proved on and the kind the read
  // found there - so a reader can tell "she read it" from "it is assumed".
  assert.equal(result.status === "compiled" ? result.resolvedFromObservationCount : 0, 60);
  const lines = result.status === "compiled" ? result.resolvedFromObservation : [];
  assert.equal(lines.length, MAX_REPORTED_PLAN_READINGS, "the list is bounded and the count is the population");
  for (const line of lines) {
    assert.match(
      line,
      /^n\d+:resolved_from_observation=plant_seed\.(expectedTargetId|slot);family=seedTargets;tile=3[0-2],\d+;kind=none$/u,
      "the proof names the node that carries it, the reading it answered, and the tile the session read",
    );
  }
  assert.equal(
    result.status === "compiled" ? result.resolvedAfterCount : -1,
    0,
    "no step of this plan made those tiles, so nothing is reported as a producer",
  );
});

test("the same strip of clear nodes compiles now that the body answers for its own tool slot", () => {
  // THE SAME STRIP, THE SAME READ, AND THE STEP EXISTS. `cut_weeds` declares TWO readings - the weed's opaque id and the
  // scythe's backpack slot - and the Mod's own row now says the body answers for both (`ResolvesToolSlotAtExecution`,
  // `try_select_declared_tool` in the handler), so nothing is left for this side to copy: the weed is minted from the
  // live tile when she swings and the tool is the one the row's `tool:scythe` claim selects. The rectangle read is the
  // whole proof, and the answer says so per node.
  const result = compile(stripCalls("cut_weeds", ""), { weedTargets: [] }, readOf(readRows(STRIP, "weed")));
  assert.equal(
    result.status,
    "compiled",
    JSON.stringify(result.status === "refused" ? result.reasonCode : result.dropped),
  );
  assert.equal(result.status === "compiled" ? result.program.nodes.length : -1, 30, "thirty tiles, thirty swings");
  for (const node of result.status === "compiled" ? result.program.nodes : [])
    assert.deepEqual(
      Object.keys(node.arguments).sort(),
      ["x", "y"],
      "every reading of this swing is the body's: no target id and no slot travel in the node",
    );
  assert.equal(
    result.status === "compiled" ? result.resolvedFromObservationCount : -1,
    60,
    "two readings per node, one for the weed and one for the scythe's slot",
  );
});

test("a fifteen-node clear program over a three-wide strip compiles, each node proved by the read", () => {
  // THE MEASURED SHAPE: nine weeds and six stones down a three-wide strip twenty tiles from her, read as ONE rectangle.
  // `weedTargets` and `rockSourceTargets` are published and hold nothing for those tiles, so each family's silence is
  // "not asked" rather than "measured empty" - and every node resolves BOTH of its readings from the tile it names: the
  // occupant's opaque id and the tool's backpack slot.
  const rows = [
    ...readRows({ x: STRIP.x, y: 4, w: 3, h: 3 }, "weed"),
    ...readRows({ x: STRIP.x, y: 7, w: 3, h: 2 }, "stone"),
  ];
  const script = [
    "for (let y = 4; y <= 6; y += 1) for (let x = 30; x <= 32; x += 1) builder.cut_weeds({ x, y });",
    "for (let y = 7; y <= 8; y += 1) for (let x = 30; x <= 32; x += 1) builder.break_rock({ x, y });",
  ].join("\n");
  const result = compile(script, { weedTargets: [], rockSourceTargets: [] }, readOf(rows));
  assert.equal(
    result.status,
    "compiled",
    JSON.stringify(result.status === "refused" ? result.reasonCode : result.dropped),
  );
  assert.equal(result.status === "compiled" ? result.program.nodes.length : -1, 15, "nine weeds and six stones");
  assert.deepEqual(
    result.status === "compiled" ? [...new Set(result.program.nodes.map((node) => node.actionId))].sort() : [],
    ["break_rock", "cut_weeds"],
  );
  // THIRTY READINGS: fifteen targets and fifteen tool slots, every one of them the body's to mint. The count is the
  // population, so a reading that quietly stopped being resolved fails here instead of passing on a shorter list.
  assert.equal(result.status === "compiled" ? result.resolvedFromObservationCount : -1, 30);
});

/**
 * THE THIRD ACTION OF THE MEASURED PROGRAM NOW COMPILES OUTSIDE THE WINDOW TOO.
 *
 * `remove_placed_item` now resolves both its `slot` (`ResolvesToolSlotAtExecution`) and its `expectedTargetId`
 * (`ResolvesTargetAtExecution`) on the game thread from the live `location.objects` tile, so an observed `twig` outside
 * the 6-tile snapshot radius compiles like `cut_weeds` and `break_rock` instead of refusing.
 */
test("the third action of the measured program resolves its target at execution over an observed twig", () => {
  const result = compile(
    `builder.remove_placed_item({ x: 30, y: 9 });`,
    { worldObjectTargets: [] },
    readOf([...readRows({ x: 30, y: 9, w: 1, h: 1 }, "twig")]),
  );
  assert.equal(result.status, "compiled", JSON.stringify(result.status === "refused" ? result.reasonCode : null));
  assert.equal(result.status === "compiled" ? result.resolvedFromObservationCount : -1, 2);
});

test("a read of another map proves nothing about this one", () => {
  const town = readOf(readRows(STRIP, "none"), { location: "Town" });
  const result = compile(stripCalls("plant_seed", `, expectedQualifiedItemId: "(O)472"`), { seedTargets: [] }, town);
  // THE STEPS EXIST BECAUSE THE BODY MINTS THEIR IDS, NOT BECAUSE SHE LOOKED. `plant_seed`'s slot and identity are
  // declared resolved at execution, so a strip past the snapshot's window is writable without a single row - and the
  // read she DID make named another map, so not one node claims a proof. A read is a permission this side records, never
  // the condition of the step existing.
  assert.equal(result.status, "compiled", JSON.stringify(result.status === "refused" ? result.reasonCode : null));
  assert.equal(result.status === "compiled" ? result.program.nodes.length : -1, 30, "thirty tiles, thirty plantings");
  assert.equal(
    result.status === "compiled" ? result.resolvedFromObservationCount : -1,
    0,
    "a read of another map proved nothing about these tiles, and nothing may report it as if it had",
  );
  assert.deepEqual(result.status === "compiled" ? result.resolvedFromObservation : [], []);
});

/**
 * THE TILE IS THE ADDRESS, AND NOTHING ELSE HAS TO BE: `round99`'s plan, written as the plan it should have been.
 *
 * <p>
 * Twenty `move_to_tile` steps to a crop nine to thirty-five tiles away, then the swing. `cropTargets` publishes nothing
 * for that tile - its family reaches six tiles, so the tile is past the window - and this session made no rectangle read,
 * so there is no row and no proof to copy. The plan compiles anyway: `harvest_crop`'s own row declares `expectedTargetId`
 * resolved at execution, so the executor mints the crop's identity from the LIVE tile when it swings.
 * </p>
 *
 * <p>
 * WHAT IS ASSERTED IS THE OMISSION AND ITS HONESTY. Not one node carries an id, so a caller can write the plan from the
 * block she is standing on; and nothing reports a reading that was never made (`resolvedFromObservation` empty), because
 * an omission the executor answers for is not a measurement this side took.
 * </p>
 */
test("a plan that walks twenty tiles and then harvests compiles with no id anywhere in it", () => {
  const result = compile(
    [
      "for (let step = 1; step <= 20; step += 1) builder.move_to_tile({ x: 10, y: 10 + step });",
      `builder.harvest_crop({ x: 10, y: 30, expectedQualifiedItemId: "(O)24" });`,
    ].join("\n"),
    { cropTargets: [] },
  );
  assert.equal(result.status, "compiled", JSON.stringify(result.status === "refused" ? result.reasonCode : null));
  const nodes = nodesOf(result);
  assert.equal(nodes.length, 21, "twenty walks and the swing");
  assert.equal(nodes.at(-1)!.actionId, "harvest_crop");
  assert.deepEqual(
    Object.keys(nodes.at(-1)!.arguments).sort(),
    ["expectedQualifiedItemId", "x", "y"],
    "the crop she means and the tile she names - the identity is the executor's",
  );
  assert.equal(
    JSON.stringify(nodes).includes("expectedTargetId"),
    false,
    "no node of the plan carries an id, so the whole script can be written from the blocks she was handed",
  );
  assert.equal(
    result.status === "compiled" ? result.resolvedFromObservationCount : -1,
    0,
    "nobody read this tile, so no proof is reported - the omission is the executor's answer, not this side's measurement",
  );
  assert.equal(
    validateBodyProgramCandidateRequest({ programId: planProgramId("session_a", 11, nodes), nodes }),
    null,
    "the plan is one the real Body Program validator accepts",
  );
});

/**
 * THE WINDOW THIS COMPILER REFUSES OUTSIDE IS THE MOD'S OWN RADIUS, read from the Mod's declaration.
 *
 * // source-invariant: the Host carries one number that only the Mod can decide - how far a published family reaches -
 * //   and no compiler can hold a C# const to a TypeScript const.
 * // source-expiry: when `TargetDiscoveryRadius` stops being a `const int` on `ExecutionManager` (a wire field, a config
 * //   value, a per-family radius), this read answers nothing and must be replaced by the publication that states it.
 */
test("the window the compiler splits the silence on is the Mod's TargetDiscoveryRadius", () => {
  const source = readFileSync(resolve(hostRoot, "../integrations/stardew/farmhandexecutioncontroller.cs"), "utf8");
  const declared = /internal const int TargetDiscoveryRadius = (\d+);/u.exec(source);
  assert.ok(declared, "the Mod still declares TargetDiscoveryRadius as a constant this gate can read");
  assert.equal(
    PLAN_SNAPSHOT_DISCOVERY_RADIUS,
    Number(declared[1]),
    `the compiler's window (${String(PLAN_SNAPSHOT_DISCOVERY_RADIUS)}) must be the Mod's published radius (${declared[1]})`,
  );
});

/**
 * A PROGRAM IS BOUNDED BY ITS NODES, NEVER BY A DISGUISED STEP COUNT.
 *
 * <p>
 * The receiver summed every node's `dependsOn` and `orderedAfter` and refused a candidate above 32 edges
 * (`too_many_edges` at `BodyProgramVerifier.Verify`), and `planPathOrderedProgram` writes ONE ordering edge per step -
 * so 32 edges is 33 steps, an action-count budget wearing a graph's clothes. Measured 2026-11-30 (`paired-verify-50`):
 * two programs of 57 and 58 steps were compiled, sent, and refused whole with
 * `too_many_edges: expected <=32_edges, actual 56_edges`, after which the day drifted from a planned strip to
 * scattered tilling. A 3x20 field is sixty tiles, so no plan could hold the work that patch was written for.
 * </p>
 * <p>
 * The bound is now a NODE count, declared once on each side - the read-back corruption bound 256, which is not a
 * budget either. This is the program the old number made impossible: sixty tills down a 3x20 strip, one `orderedAfter`
 * per step, fifty-nine edges.
 * </p>
 */
test("a sixty-node program over a 3x20 field compiles, so a plan is bounded by its nodes and not by its edges", () => {
  const field = Array.from({ length: 60 }, (_, index) => ({
    x: 58 + (index % 3),
    y: 18 + Math.floor(index / 3),
    hoeDirt: false,
    blockX: 58,
    blockY: 18,
    blockW: 3,
    blockH: 20,
  }));
  const result = compile(
    "for (const soil of snapshot.soilTiles ?? []) builder.till_soil({ x: soil.x, y: soil.y, charge: 0 });",
    { enabledActionIds: ["till_soil"], soilTiles: field },
  );
  assert.equal(
    result.status,
    "compiled",
    JSON.stringify(result.status === "refused" ? result.reasonCode : result.dropped),
  );
  const nodes = nodesOf(result);
  assert.equal(nodes.length, 60, "sixty tiles of the field, sixty swings");
  assert.equal(
    nodes.slice(1).filter((node) => (node.orderedAfter ?? []).length === 1).length,
    59,
    "every step after the first carries the one ordering edge that made the old 32-edge bound a 33-step budget",
  );
  // AND IT IS A PROGRAM THE WIRE ADMITS: sixty nodes is under the 256-node bound on both sides, which is the only bound
  // left, so nothing but the deleted edge count was ever refusing this field.
  assert.equal(
    validateBodyProgramCandidateRequest({ programId: planProgramId("session_a", 11, nodes), nodes }),
    null,
    "the sixty-node program is one the real Body Program validator accepts",
  );
});

/**
 * THE STRIP SHE NAMES IS THE STRIP SHE CAN LOOP.
 *
 * <p>
 * MEASURED, paired live run 75 (day 1): the judgement was `tiles_do_not_form_the_declared_patch` - 49 of 60 tiles inside
 * the best 3x20 window - and her own plan carried the rectangle verbatim:
 * `const inStrip = (t) => t.x >= 62 && t.x <= 64 && t.y >= 18 && t.y <= 37;` over `snapshot.soilTiles`. The only per-tile
 * soil family a program can iterate is published through the Mod's Chebyshev discovery radius
 * (`DiscoverSoilTiles`, radius 6, at most 64 rows), so a 20-tile-long strip never fits one window: the tiles inside her
 * own strip were never dispatched and never refused, and the day ended on a third of the patch she named.
 * </p>
 * <p>
 * SHE DID HAVE THE ANSWER. The same run recorded twelve rectangle calls, one of which named all 60 tiles - but
 * `TileAreaQuery.Answer` reached her CONTEXT as text and nothing else, so no script could loop it. The retention
 * (`StardewTileRead`) existed for the single-tile proof and dropped every fact a loop chooses between.
 * </p>
 * <p>
 * WHAT IS PINNED HERE: `snapshot.observed` is the last rectangle this session read - one entry per tile, carrying the
 * answer's own facts and the revision and time it was read at - and a plan that loops it produces one node per tile.
 * The empty case is a refusal by name rather than a loop that silently runs zero times, and the ambient radius families
 * are never a substitute for it.
 * </p>
 */
const OBSERVED_STRIP_LOOP =
  "for (const tile of snapshot.observed) builder.till_soil({ x: tile.x, y: tile.y, charge: 0 });";

/** The same loop over EVERY rectangle this map keeps - the other population, spelled by the field that carries it. */
const MOW = "for (const t of snapshot.observedOnThisMap) builder.till_soil({ x: t.x, y: t.y, charge: 0 });";

/** One `soilTiles` row as the ambient family publishes it - the whole shape, so the negative is the real family. */
type SoilTile = NonNullable<Snapshot["soilTiles"]>[number];

/** The strip's own tiles as the ambient `soilTiles` family would publish them: the family that stops at the radius. */
function soilPatch(): readonly SoilTile[] {
  return Array.from({ length: 60 }, (_, index) => ({
    x: STRIP.x + (index % 3),
    y: STRIP.y + Math.floor(index / 3),
    hoeDirt: false,
    blockX: STRIP.x,
    blockY: STRIP.y,
    blockW: STRIP.w,
    blockH: STRIP.h,
  }));
}

test("a plan looping `snapshot.observed` before this session read a rectangle is refused, and the refusal names the read", () => {
  // THE NEGATIVE FIRST, WITH THE AMBIENT FAMILY PUBLISHED AND FULL: sixty `soilTiles` rows inside her own strip are what
  // the radius families can say, and they are not the answer - the observation the script loops is the rectangle she
  // asked for, or it is nothing. A loop over nothing that produced no node would read as a plan with nothing to do.
  assert.equal(
    firstRefusalOf(compile(OBSERVED_STRIP_LOOP, { enabledActionIds: ["till_soil"], soilTiles: soilPatch() })),
    "plan_reads_an_empty_observation",
  );
});

test("the last rectangle this session read is `snapshot.observed`, and one loop is one node per tile", () => {
  const result = compile(OBSERVED_STRIP_LOOP, { enabledActionIds: ["till_soil"] }, readOf(readRows(STRIP, "none")));
  assert.equal(
    result.status,
    "compiled",
    JSON.stringify(result.status === "refused" ? result.reasonCode : result.dropped),
  );
  const nodes = nodesOf(result);
  assert.equal(nodes.length, 60, "twenty tiles down each of three columns, sixty swings - the strip she named");
  const tiles = new Set(
    nodes.map((node) => {
      const x = node.arguments.x;
      const y = node.arguments.y;
      return `${x !== undefined && "canonicalValue" in x ? String(x.canonicalValue) : "?"},${y !== undefined && "canonicalValue" in y ? String(y.canonicalValue) : "?"}`;
    }),
  );
  assert.deepEqual(
    [...tiles].sort(),
    readRows(STRIP, "none")
      .map((tile) => `${String(tile.x)},${String(tile.y)}`)
      .sort(),
    "every tile of the rectangle, and nothing outside it",
  );
});

/**
 * The wire's own field list for one TILE of a rectangle, read from the declaration that admits it.
 *
 * // source-invariant: `TILE_AREA_CELL_KEYS` declares the tile's closed field set as a literal (the grid's cell), and no
 * //   compiler can hold a TypeScript type's members to the validator that admits the values.
 * // source-expiry: when the tile's fields become a generated artifact, or the validator stops listing them by name.
 */
function wireTileAreaCellFields(): readonly string[] {
  const source = readHostSource("src/extensions/stardew/bridge/protocol-observe-navigation.ts");
  const at = source.indexOf("const TILE_AREA_CELL_KEYS");
  assert.ok(at >= 0, "the wire's tile-area cell field list is still the declaration this gate reads");
  const list = /const TILE_AREA_CELL_KEYS = \[([\s\S]*?)\]/u.exec(source.slice(at));
  assert.ok(list !== null, "the tile's field list is a literal this gate can read");
  return Object.freeze([...list[1]!.matchAll(/"([A-Za-z0-9_]+)"/gu)].map((match) => match[1]!));
}

test("an `observed` entry carries the answer's own facts for its tile, plus `hoeDirt` and the read it came from", () => {
  const wireFields = wireTileAreaCellFields();
  // PRINTED, so "the binding carries every field the wire publishes" is not a claim about a list nobody looked at. The
  // row the bridge decodes is the cell plus the two facts the grid does not repeat per tile (`x`/`y` come from the
  // rectangle's own order) and the two the ANSWER states for it (`detail`, `observedAtRevision`).
  console.log(`the wire publishes ${String(wireFields.length)} tile cell facts: ${wireFields.join(", ")}`);
  assert.ok(wireFields.length >= 13, `examined ${String(wireFields.length)} published tile facts`);
  const keys = (script: string): string => {
    const result = compile(script, {}, readOf(readRows(STRIP, "none")));
    assert.equal(result.status, "refused", "the probe does not plan anything, so the compile refuses its throw");
    return result.status === "refused" ? (result.threw?.message ?? "") : "";
  };
  assert.equal(
    keys("throw new Error(Object.keys(snapshot.observed[0]).sort().join(','));"),
    [...wireFields, "x", "y", "detail", "observedAtRevision", "hoeDirt", "observedAtMs"].sort().join(","),
    "every fact the rectangle answer publishes is loopable beside the read's own revision and time",
  );
  // ONE FACT, TWO SPELLINGS THE WIRE ALREADY HAS: `hoed` is the rectangle's name and `hoeDirt` is the one
  // `snapshot.soilTiles` uses - the guard her own measured loop writes (`s.hoeDirt !== true`) - so the two may never
  // disagree, and the one that is derived is asserted to be the one that is published.
  assert.equal(
    keys("throw new Error(`mismatched=${snapshot.observed.filter((tile) => tile.hoeDirt !== tile.hoed).length}`);"),
    "mismatched=0",
    "a tile cannot be hoed in one spelling and bare in the other",
  );
});

test("a SECOND rectangle joins the first: the count of reads travels with the workspace", () => {
  // THE DEFECT THIS SUITE'S WORKSPACE ENDED: the second rectangle used to REPLACE the strip, so a loop over the session's
  // reading covered the doorway and nothing of the sixty tiles she had just read.
  const strip = readOf(readRows(STRIP, "none"), { reads: 1 });
  const doorway = readOf(readRows({ x: 40, y: 40, w: 3, h: 1 }, "none"), { reads: 2 });
  const both = retainTileReads(strip, rectangleOf(doorway));
  const result = compile(MOW, { enabledActionIds: ["till_soil"] }, both);
  assert.equal(result.status, "compiled", "the map's reading still proves both rectangles' tiles");
  assert.equal(nodesOf(result).length, 63, "the strip's sixty tiles and the doorway's three, all still proved");
  assert.equal(
    result.status === "compiled" ? result.observation.reads : -1,
    2,
    "the answer names how many rectangles the session has read, and which bounds they live inside",
  );
});

test("a reading older than the submit-moment snapshot still compiles, because staleness is the Mod's at dispatch", () => {
  // THE REVISION IS PUBLISHED AND NEVER COMPARED. The Mod revalidates every action at dispatch, so a stale-but-right
  // reading is a permission this side records; refusing it here would refuse a plan whose steps the game would run.
  const stale = readOf(readRows(STRIP, "none", 3), { revision: 3 });
  const result = compile(OBSERVED_STRIP_LOOP, { enabledActionIds: ["till_soil"] }, stale);
  assert.equal(
    result.status,
    "compiled",
    JSON.stringify(result.status === "refused" ? result.reasonCode : result.dropped),
  );
  assert.equal(nodesOf(result).length, 60, "the plan is not refused for the age of the read it was written from");
  assert.equal(
    result.status === "compiled" ? result.snapshotRevision : null,
    11,
    "the plan names the revision it is for",
  );
  const probe = compile(
    "throw new Error(`${snapshot.observed[0].observedAtRevision}/${snapshot.observed[0].observedAtMs}`);",
    {},
    stale,
  );
  assert.equal(probe.status, "refused");
  assert.equal(
    probe.status === "refused" ? probe.threw?.message : "",
    "3/1700000000000",
    "the age of the reading is readable from the entry, so a plan can be written knowing what it was read at",
  );
});

/**
 * A TILE CAN HOLD SEVERAL CHUNKS OF ONE ITEM, AND THAT IS NOT AN AMBIGUITY.
 *
 * <p>
 * MEASURED `multiplayer-loop-f55e9d21` (day 1, `not_accepted 25/60`): `plan_script_target_is_ambiguous_in_the_submitted_snapshot:
 * itemTargets:20,13` answered TWENTY times, 13 steps dropped and two plans left partial. `itemTargets` publishes one row
 * per CHUNK, and a broken rock lands several stone chunks on one tile - so the plan the model wrote had twenty calls at
 * that tile, and every one of them was refused for a choice this side never had to make.
 * </p>
 * <p>
 * `pickup_item.expectedTargetId` IS `resolvedAtExecution`: the body mints it from the LIVE tile by tile + item
 * (`ExecutionManager.FindChunkOnTile`), which is why the surface says to omit it. Several candidate rows therefore leave
 * nothing to copy and nothing to choose - and refusing them is the compiler inventing a decision.
 * </p>
 */
test("a tile holding several chunks of one item is not an ambiguous pickup", () => {
  const chunks = [
    {
      targetId: "item_20_13_a",
      x: 20,
      y: 13,
      kind: "item" as const,
      qualifiedItemId: "(O)390",
      displayName: "Stone",
      stack: 1,
    },
    {
      targetId: "item_20_13_b",
      x: 20,
      y: 13,
      kind: "item" as const,
      qualifiedItemId: "(O)390",
      displayName: "Stone",
      stack: 1,
    },
  ];
  const result = compile(`builder.pickup_item({ x: 20, y: 13, expectedQualifiedItemId: "(O)390" });`, {
    itemTargets: chunks,
  });
  assert.equal(
    result.status,
    "compiled",
    result.status === "refused" ? result.reasonCode : JSON.stringify(result.dropped),
  );
  const [node] = nodesOf(result);
  assert.deepEqual(
    Object.keys(node?.arguments ?? {}).sort(),
    ["expectedQualifiedItemId", "x", "y"],
    "the item she MEANT is copied, and the id the body mints at execution is not: the two chunks leave nothing to choose",
  );
  assert.deepEqual(
    result.status === "compiled" ? result.resolvedAtExecution : [],
    ["resolved_at_execution=pickup_item.expectedTargetId;family=itemTargets;tile=20,13;candidates=2"],
    "and the answer says which argument the harness dropped, and how many rows left it to the body",
  );
});

/**
 * THE PROTECTION THAT REFUSAL EXISTS FOR, KEPT: a value she must COPY cannot be picked from two of them.
 *
 * `remove_fence.expectedTargetId` is not `resolvedAtExecution` - the id is the fence, and `worldObjectTargets` publishes
 * one row per placed object - so a tile holding two fences leaves this side no way to know which one she meant. That is
 * the ambiguity the code names, and it stays a refusal.
 */
test("a value that must be COPIED is still refused when the tile holds two of them", () => {
  const objects = [
    {
      targetId: "fence_a",
      x: 20,
      y: 13,
      kind: "wood_fence",
      location: "Farm",
      slot: 0,
      qualifiedItemId: "(O)322",
      displayName: "Wood Fence",
      rotation: null,
      rotations: null,
    },
    {
      targetId: "fence_b",
      x: 20,
      y: 13,
      kind: "wood_fence",
      location: "Farm",
      slot: 0,
      qualifiedItemId: "(O)322",
      displayName: "Wood Fence",
      rotation: null,
      rotations: null,
    },
  ];
  const result = compile(`builder.remove_fence({ x: 20, y: 13, slot: 0 });`, { worldObjectTargets: objects });
  assert.equal(
    result.status === "refused" ? result.reasonCode : result.status,
    "plan_script_target_is_ambiguous_in_the_submitted_snapshot:worldObjectTargets:20,13",
    "the id has to be copied and two rows offer two of them, so the refusal is the answer - never a guess",
  );
});

test("the description names the family the compiler binds, and the read that fills it", () => {
  const description = planWorkDescription(ACTIONS);
  assert.match(
    description,
    /snapshot\.observed/u,
    "a family a program may loop has to be named where the plan is taught, or it is a field only a refusal mentions",
  );
  assert.match(
    description,
    /stardew_observe[^;]*select:/u,
    "the read that fills it is the rectangle query, named in the same breath as the family it fills",
  );
  assert.match(description, /sowing costs 0 stamina/u);
});

test("1cc3c8ca: a clearing action on a tile whose observed occupant belongs to another clearing action refuses at compile time", () => {
  // Measured `1cc3c8ca`: the tile (49,20) was observed tile-by-tile as `occupantKind: "tree_stump"`. The plan called
  // `break_resource_clump` against (49,20) instead of `chop_tree`; omitting `expectedTargetId` via
  // `resolvedFromObservation` shipped the doomed step into the game.
  const wrong = compile(
    `builder.break_resource_clump({ x: 49, y: 20 });`,
    { debrisTargets: [], treeChopSourceTargets: [] },
    readOf(readRows({ x: 49, y: 20, w: 1, h: 1 }, "tree_stump")),
  );
  assert.equal(
    firstRefusalOf(wrong),
    "plan_script_wrong_clearing_action:break_resource_clump:tree_stump:49,20:use_action=chop_tree",
    "when the observed occupant is owned by another clearing action, compilePlanScript must name the owner instead of deferring failure to execution",
  );
  assert.equal("program" in wrong, false);

  const right = compile(
    `builder.chop_tree({ x: 49, y: 20 });`,
    { debrisTargets: [], treeChopSourceTargets: [] },
    readOf(readRows({ x: 49, y: 20, w: 1, h: 1 }, "tree_stump")),
  );
  assert.equal(right.status, "compiled", JSON.stringify(right.status === "refused" ? right.reasonCode : right.dropped));
});
