import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ONE_CROP_PER_TILE_TARGET_FAMILIES } from "./extensions/stardew/tools/body-program-planting.js";
import {
  type CompiledPlan,
  compilePlanScript,
  type PublishedPlanAction,
  planActionsFromRegistrations,
} from "./extensions/stardew/tools/body-program-script.js";
import { retainTileRead, retainTileReads, type StardewTileWorkspace } from "./game-connection.js";
import type { ActionRegistration, Snapshot, TileAreaRow } from "./extensions/stardew/bridge/protocol.js";

/**
 * ONE CROP PER TILE: a plan that sows a tile twice buys a dispatch the engine can only refuse.
 *
 * <p>
 * MEASURED `round97` (2026-11-23, ninth minute): 44 sow calls over 36 tiles, every duplication answered
 * `seed_target_unavailable;reason=soil_has_crop` - the receipt naming the item and the slot of a tile a node of the SAME
 * plan had just sown. `round84` (2026-11-20) is the same shape inside one program: of 54 `plant_seed` nodes, the tiles
 * `(59,18)` and `(59,12)` were each submitted twice, and 22 of the 54 answered `seed_target_unavailable`.
 * </p>
 *
 * <p>
 * THE FIELD THAT DOES NOT ANSWER IT IS `hoeDirt`, and that is the confusion this file pins: `soilTiles` publishes both soil
 * states, `hoeDirt: true` means "a HoeDirt is here" - the record of work already done - and a crop does not change it. So
 * "tilled" and "sowable" are two states under one word, and the guard that reads it is a TILL guard. The family that does
 * answer it is `seedTargets`, whose publication predicate is `dirt.crop is null && canPlantThisSeedHere`
 * (`DiscoverSeedTargets`), and a `HoeDirt` holds ONE crop.
 * </p>
 *
 * <p>
 * AND THE SNAPSHOT CANNOT ANSWER IT FOR TILE A PLAN HAS SOWN ITSELF: it was read before the plan ran, so the row is still
 * there saying the tile is empty. The program's own nodes are the only exact record, which is why the rule is asked there
 * (`planSecondSowRefusal`) and why the cost it pays - a tile an EARLIER PROGRAM sowed stays invisible - is stated in that
 * module rather than hidden.
 * </p>
 */

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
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
  targetFamily?: string;
  approach?: Readonly<{ relation: string; withinTiles?: number }>;
}>;

const SURFACE = (JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as { actions: readonly SurfaceAction[] }).actions;

/** The registrations the Mod publishes on hello_ack, rebuilt from the surface artifact the product ships. */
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
            ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
            ...(action.approach === undefined ? {} : { approach: action.approach }),
          },
        }),
  }),
);

const ACTIONS: readonly PublishedPlanAction[] = planActionsFromRegistrations(REGISTRATIONS);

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

function compile(
  script: string,
  overrides: Partial<Snapshot> = {},
  tileWorkspace?: StardewTileWorkspace,
): CompiledPlan {
  return compilePlanScript(
    { script },
    {
      snapshot: { ...BASE_SNAPSHOT, ...overrides } as Snapshot,
      actions: ACTIONS,
      ...(tileWorkspace === undefined ? {} : { tileWorkspace }),
    },
  );
}

/** One `seedTargets` row per tile of a rectangle, in the shape the Mod publishes: empty HoeDirt and a live seed slot. */
function seedRows(
  rectangle: Readonly<{ x: number; y: number; w: number; h: number }>,
  stack: Readonly<{ slot: number; qualifiedItemId: string; displayName: string }> = {
    slot: 19,
    qualifiedItemId: "(O)472",
    displayName: "Parsnip Seeds",
  },
) {
  const rows: {
    targetId: string;
    slot: number;
    x: number;
    y: number;
    qualifiedItemId: string;
    displayName: string;
    canPlantThisSeedHere: boolean;
    crop: boolean;
  }[] = [];
  for (let offsetY = 0; offsetY < rectangle.h; offsetY += 1)
    for (let offsetX = 0; offsetX < rectangle.w; offsetX += 1)
      rows.push({
        // The id carries the seed and the slot, which is the Mod's own key: `BuildSeedTargetId` is
        // `(location, x, y, qualifiedItemId)`, so two held stacks publishing one tile are two rows and two ids.
        targetId: `seed_${String(rectangle.x + offsetX)}_${String(rectangle.y + offsetY)}_${String(stack.slot)}`,
        slot: stack.slot,
        x: rectangle.x + offsetX,
        y: rectangle.y + offsetY,
        qualifiedItemId: stack.qualifiedItemId,
        displayName: stack.displayName,
        canPlantThisSeedHere: true,
        crop: false,
      });
  return rows;
}

/**
 * One answered rectangle as this session keeps it: the strip's tiles, in the wire's own row shape, kept by the
 * PRODUCTION retention (`retainTileRead`) so no test can hand-write a retention the product would not.
 */
function readOf(rectangle: Readonly<{ x: number; y: number; w: number; h: number }>): StardewTileWorkspace {
  const rows: TileAreaRow[] = [];
  for (let offsetY = 0; offsetY < rectangle.h; offsetY += 1)
    for (let offsetX = 0; offsetX < rectangle.w; offsetX += 1)
      rows.push(
        Object.freeze({
          x: rectangle.x + offsetX,
          y: rectangle.y + offsetY,
          tillable: true,
          occupant: "none",
          occupantKind: "none",
          hoed: false,
          watered: false,
          crop: false,
          passable: true,
          surface: "soil",
          treeSpecies: null,
          treeGrowthStage: null,
          treeMoss: null,
          treeStump: null,
          treeTapped: null,
          detail: null,
          observedAtRevision: 11,
        }),
      );
  const retained = retainTileRead(
    {
      status: "answered",
      detail: null,
      x: rectangle.x,
      y: rectangle.y,
      w: rectangle.w,
      h: rectangle.h,
      location: "Farm",
      revision: 11,
      areaLimit: 100,
      rows: Object.freeze(rows),
      omitted: 0,
    },
    1,
    1_700_000_000_000,
  );
  assert.ok(retained !== null, "an answered rectangle is what the retention keeps");
  return retainTileReads(null, retained);
}

/** The tile one node addresses, in the spelling every receipt uses. */
function tileOfNode(node: CompiledPlanNodes[number]): string {
  const text = (name: string): string => {
    const argument = node.arguments[name];
    return argument !== undefined && "canonicalValue" in argument ? String(argument.canonicalValue) : "?";
  };
  return `${text("x")},${text("y")}`;
}

type CompiledPlanNodes = Extract<CompiledPlan, { status: "compiled" }>["program"]["nodes"];

/** The nodes a plan that runs carries, in either state that runs. */
function nodesOf(result: CompiledPlan): readonly CompiledPlanNodes[number][] {
  return result.status === "refused" ? [] : result.program.nodes;
}

/** The calls a compile refused, in the two states that can carry one. */
function rejectionsOf(result: CompiledPlan): CompiledPlanRejections {
  return result.status === "compiled" ? [] : result.rejected;
}

type CompiledPlanRejections = Extract<CompiledPlan, { status: "partial" }>["rejected"];

/** The tiles the guard refused, read out of the refusals themselves rather than counted. */
function refusedTilesOf(result: CompiledPlan): readonly string[] {
  return rejectionsOf(result).map((rejection) => {
    const named =
      /^plan_script_tile_sown_twice:seedTargets:(\d+,\d+):sown_by=n\d+(?::rows_for_tile=(?:\d+|not_published))?$/u.exec(
        rejection.reasonCode,
      );
    assert.ok(named, `a refusal that does not carry the tile and the node that took it: ${rejection.reasonCode}`);
    return named[1] as string;
  });
}

test("round97_composition: a plan that sows a tile twice writes that sow once, and names the step that took it", () => {
  // THE MEASURED SHAPE, on the run's own numbers: 36 rows of sowable ground, and a rectangle loop over 20 tiles of which
  // 8 are tiles the first loop has already sown. The rectangle is twenty tiles from her, so the twelve calls that do NOT
  // duplicate a row are admitted by the session's own rectangle read - which is the other half of the evidence: what the
  // guard refuses is the duplicate, not the strip.
  const SOWN = Object.freeze({ x: 5, y: 5, w: 7, h: 4 });
  const DUPLICATED = Object.freeze({ x: 30, y: 4, w: 2, h: 4 });
  const RECTANGLE = Object.freeze({ x: 30, y: 4, w: 5, h: 4 });
  const script = [
    "for (const seed of snapshot.seedTargets ?? []) builder.plant_seed({ x: seed.x, y: seed.y, expectedQualifiedItemId: seed.qualifiedItemId });",
    "for (let y = 4; y <= 7; y += 1) for (let x = 30; x <= 34; x += 1) builder.plant_seed({ x, y, expectedQualifiedItemId: '(O)472' });",
  ].join("\n");
  const result = compile(script, { seedTargets: [...seedRows(SOWN), ...seedRows(DUPLICATED)] }, readOf(RECTANGLE));
  assert.equal(
    result.status,
    "partial",
    JSON.stringify(result.status === "refused" ? result.reasonCode : result.dropped),
  );
  const nodes = nodesOf(result);
  assert.equal(nodes.length, 48, "36 rows plus the 12 rectangle tiles no row had taken: one node per tile");
  // EVERY CALL IS ACCOUNTED FOR, and the eight the guard refused are the eight rectangle tiles the first loop sowed - the
  // tiles are read out of the refusals, not counted, so a refusal that named the wrong tile fails here.
  assert.deepEqual([...refusedTilesOf(result)].sort(), [
    "30,4",
    "30,5",
    "30,6",
    "30,7",
    "31,4",
    "31,5",
    "31,6",
    "31,7",
  ]);
  assert.equal(
    result.status === "partial" ? result.droppedCount : -1,
    8,
    "and the count is the population, not the bounded list",
  );
  // NO TILE APPEARS TWICE IN THE PROGRAM, which is the property the engine cannot be asked to hold: `HoeDirt.crop` is one
  // slot, so two sows on one tile can only end in `soil_has_crop`.
  const tiles = nodes.map(tileOfNode);
  assert.equal(new Set(tiles).size, tiles.length, `a tile is sown twice: ${tiles.join(" ")}`);
  // AND THE REFUSAL IS NOT SILENT: the author is told which of her own steps took the tile, because that is the step to
  // move or delete - and how many rows the family published for that tile, which is the half that says whose duplicate
  // this is. Here the family published ONE row and her second loop wrote the same tile again.
  const refusals = rejectionsOf(result);
  assert.match(
    refusals[0]!.reasonCode,
    /^plan_script_tile_sown_twice:seedTargets:30,4:sown_by=n\d+:rows_for_tile=1$/u,
    "the refusal names the family, the tile, the node of her own program that already sowed it, and the family's row count",
  );
});

/**
 * THE SAME TILE REACHES A LOOP TWICE BECAUSE THE FAMILY PUBLISHES ONE ROW PER HELD SEED STACK.
 *
 * <p>
 * MEASURED in one real paired session (`.tmp/mp-loop-verify-rerun`, 2026-12-09, 42 `planWork` calls): `droppedReasonCounts`
 * held `plan_script_tile_sown_twice:seedTargets` 14 times, from a plan whose whole script was
 * `for (const s of snapshot.seedTargets) plant_seed({ x: s.x, y: s.y, … })`. The loop is written against ROWS and the
 * author read them as TILES.
 * </p>
 * <p>
 * THE ROWS ARE THE PRODUCER'S OWN SHAPE, not a duplicate: `DiscoverSeedTargets` walks the held seed stacks on the OUTSIDE
 * and the tiles inside (`farmhandtargetdiscovery.cs:DiscoverSeedTargets`), with `TargetRowBudget` budgeting a window PER HELD STACK -
 * so a companion carrying parsnips in one slot and cauliflowers in another can see the cauliflower tiles at all. Deduping
 * the rows by tile would delete that capability, and the row that survived would be the one whose stack happened to come
 * first. So the guard is right to refuse the second sow (a `HoeDirt` holds ONE crop) and the refusal has to say what the
 * loop could not: the family published two rows for this tile.
 * </p>
 */
test("a loop over seedTargets repeats a tile only because the family publishes one row per held seed stack", () => {
  const RECTANGLE = Object.freeze({ x: 30, y: 4, w: 2, h: 1 });
  const PARSNIPS = Object.freeze({ slot: 7, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds" });
  const CAULIFLOWERS = Object.freeze({ slot: 8, qualifiedItemId: "(O)474", displayName: "Cauliflower Seeds" });
  // THE MEASURED SCRIPT, verbatim in shape: one sow per ROW, with the seed she meant to plant named on every call.
  const script =
    "for (const s of (snapshot.seedTargets || [])) builder.plant_seed({ x: s.x, y: s.y, slot: 7, expectedQualifiedItemId: '(O)472', expectedTargetId: s.targetId });";
  const result = compile(script, {
    seedTargets: [...seedRows(RECTANGLE, PARSNIPS), ...seedRows(RECTANGLE, CAULIFLOWERS)],
  });
  assert.equal(
    result.status,
    "partial",
    JSON.stringify(result.status === "refused" ? result.reasonCode : result.dropped),
  );
  // TWO ROWS PER TILE, SO TWO OF THE FOUR CALLS ARE THE SAME TILE'S SECOND ROW.
  assert.deepEqual([...refusedTilesOf(result)].sort(), ["30,4", "31,4"]);
  assert.equal(result.status === "partial" ? result.droppedCount : -1, 2);
  // AND THE REFUSAL SAYS WHERE THE DUPLICATE CAME FROM: two rows for this tile, in a plan whose author wrote it once.
  assert.equal(
    rejectionsOf(result)[0]!.reasonCode,
    "plan_script_tile_sown_twice:seedTargets:30,4:sown_by=n01:rows_for_tile=2",
  );
  // THE PROGRAM IS ONE SOW PER TILE, which is all the engine can honour, and the guard does not touch the rest.
  const tiles = nodesOf(result).map(tileOfNode);
  assert.deepEqual([...tiles].sort(), ["30,4", "31,4"]);
});

/**
 * The row count is the whole difference between "the family published this tile twice" and "you wrote it twice", so it
 * has to be worn on the refusal - and, where the snapshot published no such family at all, it has to say that instead of
 * a zero nobody measured.
 */
test("the duplicate-sow refusal says whether the family published the tile twice or the author wrote it twice", () => {
  // (a) THE AUTHOR'S OWN DUPLICATE: one row for the tile, and a second call she wrote by hand.
  const repeated = compile(
    [
      "for (const seed of (snapshot.seedTargets ?? [])) builder.plant_seed({ x: seed.x, y: seed.y, slot: seed.slot, expectedQualifiedItemId: seed.qualifiedItemId });",
      "builder.plant_seed({ x: 30, y: 4, slot: 19, expectedQualifiedItemId: '(O)472' });",
    ].join("\n"),
    { seedTargets: seedRows({ x: 30, y: 4, w: 1, h: 1 }) },
  );
  assert.equal(
    rejectionsOf(repeated)[0]!.reasonCode,
    "plan_script_tile_sown_twice:seedTargets:30,4:sown_by=n01:rows_for_tile=1",
  );
  // (b) THE FAMILY'S OWN CROSS PRODUCT: the same tile, two held stacks.
  const crossed = compile(
    "for (const seed of (snapshot.seedTargets ?? [])) builder.plant_seed({ x: seed.x, y: seed.y, slot: seed.slot, expectedQualifiedItemId: seed.qualifiedItemId });",
    {
      seedTargets: [
        ...seedRows({ x: 30, y: 4, w: 1, h: 1 }, { slot: 7, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds" }),
        ...seedRows({ x: 30, y: 4, w: 1, h: 1 }, { slot: 8, qualifiedItemId: "(O)474", displayName: "Cauliflower" }),
      ],
    },
  );
  assert.equal(
    rejectionsOf(crossed)[0]!.reasonCode,
    "plan_script_tile_sown_twice:seedTargets:30,4:sown_by=n01:rows_for_tile=2",
  );
  // (c) NO SUCH FAMILY IN THE SNAPSHOT: the count was never measured, and the refusal says so rather than reading `0`.
  const unmeasured = compile(
    "builder.plant_seed({ x: 30, y: 4, slot: 19, expectedQualifiedItemId: '(O)472' });\nbuilder.plant_seed({ x: 30, y: 4, slot: 19, expectedQualifiedItemId: '(O)472' });",
  );
  assert.equal(
    rejectionsOf(unmeasured)[0]!.reasonCode,
    "plan_script_tile_sown_twice:seedTargets:30,4:sown_by=n01:rows_for_tile=not_published",
  );
});

test("a sow into a tile this plan has not taken still dispatches, and keeps its own step", () => {
  // THE OTHER DIRECTION, without which the guard would be indistinguishable from a blanket ban on plantings: two rows on
  // two distinct tiles, both sowable - two nodes, nothing dropped.
  const result = compile(
    "for (const seed of snapshot.seedTargets ?? []) builder.plant_seed({ x: seed.x, y: seed.y, expectedQualifiedItemId: seed.qualifiedItemId });",
    { seedTargets: seedRows({ x: 8, y: 9, w: 2, h: 1 }) },
  );
  assert.equal(
    result.status,
    "compiled",
    JSON.stringify(result.status === "refused" ? result.reasonCode : result.dropped),
  );
  const nodes = nodesOf(result);
  assert.deepEqual(nodes.map(tileOfNode).sort(), ["8,9", "9,9"]);
});

test("one_crop_per_tile:<family> names a family a published action addresses by its tile", () => {
  // THE SET'S OWN PREMISE, crossed with the one fact the surface publishes: the rule reads the tile a step names, so a
  // member no published action addresses by `x`/`y` would be a refusal nobody can reach. Derived from the members
  // themselves, so a family added to `ONE_CROP_PER_TILE_TARGET_FAMILIES` joins this gate by being declared.
  assert.ok(ONE_CROP_PER_TILE_TARGET_FAMILIES.length > 0, "blocked: the set is empty, so this gate examined nothing");
  const unreachable = ONE_CROP_PER_TILE_TARGET_FAMILIES.flatMap((family) => {
    const addressing = ACTIONS.filter((action) => action.targetFamily === family);
    const declared = new Set(addressing.flatMap((action) => action.arguments.map((argument) => argument.name)));
    return addressing.length > 0 && declared.has("x") && declared.has("y")
      ? []
      : [
          `one_crop_per_tile:${family} (${addressing.length === 0 ? "no published action addresses it" : "no action addressing it declares x and y"})`,
        ];
  });
  assert.deepEqual(unreachable, [], `a family whose tiles no step can name: ${unreachable.join(" | ")}`);
});
