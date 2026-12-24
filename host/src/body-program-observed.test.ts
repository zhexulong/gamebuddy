import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compilePlanScript,
  planActionsFromRegistrations,
  planWorkDescription,
  PLAN_READS_A_SNAPSHOT_THE_SCRIPT_CHANGES,
} from "./games/stardew/tools/body-program-script.js";
import { retainTileRead, retainTileReads, type StardewTileRead, type StardewTileWorkspace } from "./game-connection.js";
import type { ActionRegistration, Snapshot, TileAreaRow } from "./games/stardew/bridge/protocol.js";

type SurfaceArg = Readonly<{
  type: string;
  enum?: readonly string[];
  description?: string;
  resolvedAtExecution?: boolean;
}>;

type SurfaceEntry = Readonly<{
  actionId: string;
  lifecycle: ActionRegistration["lifecycle"];
  kind: ActionRegistration["kind"];
  argumentSchema?: Readonly<Record<string, SurfaceArg>>;
  outputFacts?: Record<string, string>;
  resourceTemplate?: ActionRegistration["descriptor"] extends infer D
    ? D extends { resourceTemplate?: infer R }
      ? R
      : never
    : never;
  targetFamily?: string;
  approach?: { relation: string; withinTiles?: number };
}>;

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SURFACE = (
  JSON.parse(
    readFileSync(
      resolve(hostRoot, "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json"),
      "utf8",
    ),
  ) as { actions: readonly SurfaceEntry[] }
).actions;

const WIRE_ACTIONS = planActionsFromRegistrations(
  SURFACE.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: "fixture_family",
      identityVersion: 1,
      lifecycle: action.lifecycle,
      kind: action.kind,
      ...(action.argumentSchema === undefined
        ? {}
        : {
            descriptor: {
              arguments: Object.entries(action.argumentSchema).map(([name, arg]) =>
                Object.freeze({
                  name,
                  type: arg.type,
                  ...(arg.enum === undefined ? {} : { enum: arg.enum }),
                  ...(arg.description === undefined ? {} : { description: arg.description }),
                  ...(arg.resolvedAtExecution === true ? { resolvedAtExecution: true } : {}),
                }),
              ),
              outputFacts: action.outputFacts ?? {},
              ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
              ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
              ...(action.approach === undefined ? {} : { approach: action.approach }),
            },
          }),
    }),
  ),
);

function rowsFor(y: number, occupantKind: TileAreaRow["occupantKind"]): TileAreaRow[] {
  const clear = occupantKind === "none";
  return [30, 31, 32].map((x) =>
    Object.freeze({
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
      observedAtRevision: 11,
    }),
  );
}

function tileWorkspaceOf(rows: readonly TileAreaRow[]): StardewTileWorkspace {
  const retained: StardewTileRead | null = retainTileRead(
    Object.freeze({
      status: "answered" as const,
      detail: null,
      x: 30,
      y: 4,
      w: 3,
      h: 20,
      location: "Farm",
      revision: 11,
      areaLimit: 100,
      rows: Object.freeze([...rows]),
      omitted: 60 - rows.length,
    }),
    1,
    1_700_000_000_000,
  );
  assert.ok(retained !== null);
  return retainTileReads(null, retained);
}

test("the description shows how to clear obstacles, till, and plant a strip over snapshot.observed", () => {
  const description = planWorkDescription(WIRE_ACTIONS);
  assert.match(
    description,
    /const\s+\w+\s*=\s*snapshot\.observed;\s*for\s*\(\s*const\s+\w+\s+of\s+\w+\s*\)/u,
    "a strip example must iterate the rectangle field rather than only radius-limited ambient families",
  );
  // THE TWO POPULATIONS, EACH NAMED AS ITSELF. One field that meant both is what a plan looped as "the strip I just read"
  // and submitted the whole farm from (`multiplayer-loop-f67a3061`), so the description says which population each field
  // carries, in the words it already used: the ONE rectangle read last, and EVERY rectangle read on this map.
  const populations = [
    "`snapshot.observed` is the ONE rectangle your last read selected",
    "`snapshot.observedOnThisMap` is EVERY rectangle you read on THIS map, merged per tile",
  ];
  const missing = populations.filter((claim) => !description.includes(claim));
  assert.deepEqual(missing, [], "the description no longer says which rectangle field is which population");
  for (const word of ["cut_weeds", "break_rock", "remove_placed_item", "chop_tree", "cut_grass", "occupantKind"]) {
    assert.ok(description.includes(word), `strip guidance must name ${word}`);
  }
  const mixedRows: TileAreaRow[] = [
    ...rowsFor(4, "weed"),
    ...rowsFor(5, "stone"),
    ...rowsFor(6, "twig"),
    ...rowsFor(7, "grass"),
    ...rowsFor(8, "tree"),
    ...rowsFor(9, "tree_sapling"),
    ...Array.from({ length: 14 }, (_, index) => rowsFor(10 + index, "none")).flat(),
  ];
  const script = [
    "const strip = snapshot.observed;",
    "for (const tile of strip) {",
    '  if (tile.occupantKind === "weed") builder.cut_weeds({ x: tile.x, y: tile.y });',
    '  else if (tile.occupantKind === "stone") builder.break_rock({ x: tile.x, y: tile.y });',
    '  else if (tile.occupantKind === "grass") builder.cut_grass({ x: tile.x, y: tile.y });',
    '  else if (tile.occupantKind === "twig") builder.remove_placed_item({ x: tile.x, y: tile.y });',
    '  else if (tile.occupantKind === "tree_sapling") builder.chop_tree({ x: tile.x, y: tile.y });',
    '  else if (tile.occupantKind === "tree") builder.chop_tree({ x: tile.x, y: tile.y });',
    '  if (tile.occupantKind !== "clump" && tile.hoeDirt !== true) {',
    "    builder.till_soil({ x: tile.x, y: tile.y, charge: 0 });",
    '    builder.plant_seed({ x: tile.x, y: tile.y, expectedQualifiedItemId: "(O)472" });',
    "  }",
    "}",
  ].join("\n");
  const snapshot: Snapshot = {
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
    enabledActionIds: [
      "cut_weeds",
      "break_rock",
      "cut_grass",
      "remove_placed_item",
      "chop_tree",
      "till_soil",
      "plant_seed",
    ],
    weedTargets: [],
    rockSourceTargets: [],
    grassTargets: [],
    worldObjectTargets: [],
    treeChopSourceTargets: [],
    soilTiles: [],
    seedTargets: [],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
  };
  const result = compilePlanScript(
    { script },
    { snapshot, actions: WIRE_ACTIONS, tileWorkspace: tileWorkspaceOf(mixedRows) },
  );
  assert.equal(
    result.status,
    "compiled",
    JSON.stringify(
      result.status === "refused" ? result.reasonCode : result.status === "partial" ? result.dropped : null,
    ),
  );
  const counts = new Map<string, number>();
  for (const node of result.status === "compiled" ? result.program.nodes : []) {
    counts.set(node.actionId, (counts.get(node.actionId) ?? 0) + 1);
  }
  assert.deepEqual(Object.fromEntries(counts), {
    cut_weeds: 3,
    break_rock: 3,
    remove_placed_item: 3,
    cut_grass: 3,
    chop_tree: 6,
    till_soil: 60,
    plant_seed: 60,
  });
});

test("equipFor resolves compound _or_ tool claims such as axe_or_pickaxe for remove_placed_item", () => {
  const twigTarget = {
    x: 11,
    y: 10,
    targetId: "world:11,10:(O)294",
    kind: "removable_object",
    location: "Farm",
    slot: 0,
    qualifiedItemId: "(O)294",
    displayName: "Twig",
    rotation: null,
    rotations: null,
  };
  const base: Snapshot = {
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
    enabledActionIds: ["remove_placed_item"],
    worldObjectTargets: [twigTarget],
    toolSlots: [
      { category: "axe", label: "(T)Axe", slot: 0, upgradeLevel: 0 },
      { category: "pickaxe", label: "(T)Pickaxe", slot: 3, upgradeLevel: 1 },
    ],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
  };
  const script = [
    "const twig = snapshot.worldObjectTargets[0];",
    'const slot = builder.equipFor("remove_placed_item", twig);',
    "builder.remove_placed_item({ x: twig.x, y: twig.y, slot, expectedTargetId: twig.targetId });",
  ].join("\n");
  const withTool = compilePlanScript({ script }, { snapshot: base, actions: WIRE_ACTIONS });
  assert.equal(withTool.status, "compiled", JSON.stringify(withTool.status === "compiled" ? null : withTool));
  assert.equal(withTool.status === "compiled" ? withTool.program.nodes.length : -1, 1);

  const withoutTool = compilePlanScript(
    { script },
    {
      snapshot: { ...base, toolSlots: [{ category: "scythe", label: "(W)47", slot: 4, upgradeLevel: 0 }] },
      actions: WIRE_ACTIONS,
    },
  );
  assert.equal(withoutTool.status, "refused");
  assert.equal(
    withoutTool.status === "refused" ? withoutTool.reasonCode : null,
    "plan_script_tool_not_owned:remove_placed_item:axe_or_pickaxe",
  );
});

/**
 * ONE SUBMISSION COMPILES AGAINST ONE FROZEN SNAPSHOT, and a step that clears a tile does not change that tile's row.
 *
 * <p>
 * THE DEFECT, MEASURED. `2a38ff31` cleared three trees and then, in a second pass over `snapshot.observed`, filtered for
 * `occupantKind === "none"` to pick the tiles to till: the rows still said `tree`, so it skipped exactly the three tiles
 * its own plan had emptied - and `7d0055b5` and `dfee20d0` are the same shape. The strip example the description teaches
 * has the same read in it, which is why the diagnostic may not be a banner: there the clear and the step on that tile
 * happen in ONE iteration, so the tile is never left out.
 * </p>
 *
 * <p>
 * WHAT IS ASSERTED HERE. The second-pass shape is named, tile by tile, in the code the answer carries; the loop the
 * description teaches is NOT named, because firing on the taught shape would teach the reader to skip the line; and the
 * description states the rule that makes either one readable - one frozen snapshot, the next batch as the way to see the
 * cleared world, and which half of `snapshot` refreshes itself and which needs her own call.
 * </p>
 */
function stripSnapshot(enabledActionIds: readonly string[]): Snapshot {
  return {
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
    enabledActionIds: [...enabledActionIds],
    treeChopSourceTargets: [],
    soilTiles: [],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
  };
}

test("a script that clears tiles and then reads them in a second pass is named, tile by tile", () => {
  const rows: TileAreaRow[] = [...rowsFor(8, "tree"), ...rowsFor(10, "none")];
  const script = [
    "const strip = snapshot.observed;",
    'for (const t of strip) { if (t.occupantKind === "tree") builder.chop_tree({ x: t.x, y: t.y }); }',
    "for (const t of strip) {",
    '  if (t.occupantKind === "none" && t.tillable) builder.till_soil({ x: t.x, y: t.y, charge: 0 });',
    "}",
  ].join("\n");
  const result = compilePlanScript(
    { script },
    {
      snapshot: stripSnapshot(["chop_tree", "till_soil"]),
      actions: WIRE_ACTIONS,
      tileWorkspace: tileWorkspaceOf(rows),
    },
  );
  assert.equal(
    result.status,
    "compiled",
    JSON.stringify(
      result.status === "refused" ? result.reasonCode : result.status === "partial" ? result.dropped : null,
    ),
  );
  assert.equal(
    result.status === "compiled" ? result.snapshotReadsAfterClearCount : -1,
    3,
    "three tree tiles were cleared and then read again with no step on them - the three the measured plan missed",
  );
  assert.deepEqual(
    result.status === "compiled" ? result.snapshotReadsAfterClear : [],
    [30, 31, 32].map(
      (x) => `${PLAN_READS_A_SNAPSHOT_THE_SCRIPT_CHANGES}:cleared=chop_tree;tile=${String(x)},8;no_step_after_the_read`,
    ),
    "each tile is named by the action that cleared it and the tile itself, so the next batch is written from the answer",
  );
});

test("the loop the description teaches is not named, because its tiles do get their step", () => {
  const rows: TileAreaRow[] = [...rowsFor(8, "tree"), ...rowsFor(10, "none")];
  const script = [
    "const strip = snapshot.observed;",
    "for (const tile of strip) {",
    '  if (tile.occupantKind === "tree") builder.chop_tree({ x: tile.x, y: tile.y });',
    "  if (tile.hoeDirt !== true) builder.till_soil({ x: tile.x, y: tile.y, charge: 0 });",
    "}",
  ].join("\n");
  const result = compilePlanScript(
    { script },
    {
      snapshot: stripSnapshot(["chop_tree", "till_soil"]),
      actions: WIRE_ACTIONS,
      tileWorkspace: tileWorkspaceOf(rows),
    },
  );
  assert.equal(result.status, "compiled", JSON.stringify(result.status === "refused" ? result.reasonCode : null));
  assert.deepEqual(
    result.status === "compiled" ? result.snapshotReadsAfterClear : ["unreadable"],
    [],
    "this loop reads a tile's occupancy after scheduling its clear and then writes that tile's own step: the frozen row is " +
      "not what decided to leave the tile out, so naming it would put a banner on the shape the description teaches",
  );
});

function planWorkFixedProseChars(description: string): number {
  const lines = description.split("\n");
  const first = lines[0] ?? "";
  let index = 1;
  while (index < lines.length && /^[A-Za-z0-9_]+: /u.test(lines[index] ?? "")) index += 1;
  return first.length + lines.slice(index).join("\n").length;
}

test("the plan description's fixed prose stays under 2000 chars and the moved rules live at their owners", () => {
  const description = planWorkDescription(WIRE_ACTIONS);
  const fixed = planWorkFixedProseChars(description);
  assert.ok(
    fixed <= 2000,
    `the plan description's fixed prose is ${String(fixed)} chars, over the 2000-char target measured by the ablation`,
  );
  assert.match(
    description,
    /ONE submission = ONE frozen snapshot; NEXT batch sees cleared\./u,
    "the short frozen-snapshot warning stays where the script is written",
  );
  assert.match(
    description,
    /Outputs: counts, failures, nextStep, settled, remaining\./u,
    "the output field names are still printed without markup",
  );
  assert.doesNotMatch(
    description,
    /stardew_action_program_status is for a plan that is not moving/u,
    "the duplicate status pointer is owned by stardew_action_program_status's own description",
  );
  assert.doesNotMatch(
    description,
    /per tile: `\{x,y,tillable/u,
    "the per-tile field list is owned by stardew_observe's description and its rows",
  );
  assert.doesNotMatch(
    description,
    /withdrawn rather than updated/u,
    "the detailed frozen-snapshot correction is owned by the accepted plan answer",
  );
  for (const moved of [
    "a clear you schedule does not change it later in that same script",
    "the NEXT batch is how you see the cleared world",
    PLAN_READS_A_SNAPSHOT_THE_SCRIPT_CHANGES,
  ]) {
    assert.equal(
      description.includes(moved),
      false,
      "the detailed correction sentence moved to the accepted plan answer's staleSnapshotNote",
    );
  }
});

/**
 * WHAT REFRESHES ITSELF AND WHAT NEEDS HER OWN CALL: the accepted plan answer's `staleSnapshotNote` now owns the
 * detailed half (`PLAN_SNAPSHOT_IS_REREAD_AND_OBSERVED_IS_NOT`, asserted in `plan-work-answer.test.ts`), so the static
 * description leaves it out while keeping the two rectangle populations it still needs.
 */
test("the description leaves the refresh detail to the answer and keeps the two rectangle populations", () => {
  const description = planWorkDescription(WIRE_ACTIONS);
  assert.ok(
    !description.includes("no re-observe"),
    `the description may not call a re-read unnecessary while \`snapshot.observed\` only moves on her own call`,
  );
  for (const moved of ["`snapshot` is read fresh for every plan", "withdrawn rather than updated"]) {
    assert.equal(
      description.includes(moved),
      false,
      "the refresh detail is owned by the accepted plan answer's staleSnapshotNote, not duplicated here",
    );
  }
  assert.match(
    description,
    /`snapshot\.observed` is the ONE rectangle your last read selected/u,
    "the description still says which rectangle field is the last read",
  );
  assert.match(
    description,
    /`snapshot\.observedOnThisMap` is EVERY rectangle you read on THIS map, merged per tile/u,
    "and which field is every rectangle read on this map",
  );
});

// THE FRAMING, NOT AN INCIDENT, AND NOT A LIST OF FAMILIES. The area is a question the observation surface already answers:
// one `select` rectangle with NO `kinds` comes back per TILE, because it is the only reading that covers tiles no family
// published. A plan over an area therefore reads `snapshot.observed` after that one call instead of enumerating families -
// which is exactly what a plan built from one family's loop could not do. Measured `multiplayer-loop-588aaa7b` (1,569
// snapshots, five session files): `soilTiles` published 71,783 rows, the strip's trees were published in their own family
// 5,035 times, her session named `chop_tree` 63 times, and no chop landed in the strip.
test("the description says an area is one rectangle read, not an enumeration of families", () => {
  const description = planWorkDescription(WIRE_ACTIONS);
  const claims = [
    "A BATCH IS A SELECTION OVER `snapshot`, AND AN AREA IS ONE READ",
    "per TILE - it is the only reading that covers tiles no family published",
    "`soilTiles` publishes only work: ground the Hoe admits",
  ];
  const missing = claims.filter((claim) => !description.includes(claim));
  assert.deepEqual(missing, [], "the description no longer says these rules");
  assert.equal(
    description.includes("A BATCH IS A LOOP"),
    false,
    "the framing that a batch is one family's loop is what taught a whole-strip plan to skip the tiles standing in it",
  );
});
