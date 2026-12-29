import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";
import {
  type CompiledPlan,
  compilePlanScript,
  planActionsFromRegistrations,
} from "./extensions/stardew/tools/body-program-script.js";

/**
 * WHAT BECAME OF EVERY CALL SHE WROTE, ADDRESSED THE WAY A RECEIPT ADDRESSES A STEP.
 *
 * <p>
 * MEASURED (`multiplayer-loop-cf23f2ae`, round 27): ten steps were dropped across plans that otherwise settled clean, and
 * the answer named each of them as a POSITION (`n02`) beside a code - while every receipt in the session named steps by
 * action and tile. "One of my ten steps did not run" was therefore a number she had to reconstruct from her own script.
 * Both lists now say which call it was AND what it was going to do: `n01:cut_weeds@52,20` for a step that ran,
 * `n02:harvest_crop@60,9:plan_script_...` for one that did not.
 * </p>
 * <p>
 * TWO PROPERTIES, IN BOTH DIRECTIONS. `n01` must be the author's OWN call position whatever else the entry carries, so a
 * companion can point at the line it wrote; and the lists must deliver that position exactly once - the counts summing to
 * the calls written (nothing vanished) and no position in two lists (nothing counted twice). Both are asserted on the
 * labels, not on the whole string, so a later change to what an entry says cannot quietly move a call between lists.
 * </p>
 */
const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SURFACE_PATH = resolve(
  hostRoot,
  "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);

const SURFACE = (
  JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as {
    actions: readonly Readonly<{
      actionId: string;
      lifecycle: string;
      kind: string;
      argumentSchema?: Readonly<Record<string, { type: string; enum?: readonly string[] }>>;
      outputFacts?: Readonly<Record<string, string>>;
      resourceTemplate?: Readonly<{ claims: readonly Readonly<{ key: string; value: string }>[] }>;
    }>[];
  }
).actions;

const ACTIONS = planActionsFromRegistrations(
  SURFACE.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: "fixture_family",
      identityVersion: 1,
      lifecycle: action.lifecycle as Parameters<typeof planActionsFromRegistrations>[0][number]["lifecycle"],
      kind: action.kind as Parameters<typeof planActionsFromRegistrations>[0][number]["kind"],
      ...(action.argumentSchema === undefined
        ? {}
        : {
            descriptor: {
              argumentSchema: action.argumentSchema,
              outputFacts: action.outputFacts ?? {},
              ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
            },
          }),
    }),
  ),
);

const SNAPSHOT = {
  revision: 11,
  location: "Farm",
  tile: { x: 60, y: 11 },
  discoveryRadius: 6,
  stamina: 200,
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
} as unknown as Snapshot;

/** The account's three lists, read from the answer, whatever state the compile is in. */
function accountOf(result: CompiledPlan): readonly string[] {
  return [...result.acceptedSteps, ...result.noStepNeeded, ...result.dropped];
}

test("a dropped step is addressed like the steps that ran, and the lists partition her calls", () => {
  const result = compilePlanScript(
    {
      script:
        "const slot = builder.equipFor('cut_weeds');\n" +
        "builder.move_to_tile({ x: 60, y: 11 });\n" +
        "builder.harvest_crop({ x: 60 });\n" +
        "builder.move_to_tile({ x: 60, y: 8 });\n",
    },
    {
      snapshot: {
        ...SNAPSHOT,
        currentToolSlot: 3,
        toolSlots: [{ slot: 3, label: "(W)47", upgradeLevel: 0, category: "scythe" }],
      } as Snapshot,
      actions: ACTIONS,
    },
  );
  assert.equal(result.status, "partial", "one call was refused, so the answer may not say `compiled`");
  // WHAT IT DID: an action and the tile it named, which is how a receipt and her own script both address that step.
  assert.deepEqual(result.acceptedSteps, ["n02:move_to_tile@60,11", "n04:move_to_tile@60,8"]);
  // WHAT IT DID NOT: the same two parts, plus the call's OWN refusal code - never a Host paraphrase of why. The tile is
  // absent because the call named one coordinate and not the other, which is the argument it was refused for.
  assert.deepEqual(result.dropped, [
    "n03:harvest_crop:plan_script_missing_argument:harvest_crop.y:integer[whole]:snapshot.tile.y",
  ]);
  // The third list, unchanged, for the call that had nothing to do: still one entry, still addressed by position.
  assert.deepEqual(result.noStepNeeded, ["n01:equip_for:answered_the_slot"]);
  const positions = accountOf(result).map((entry) => entry.split(":")[0]!);
  assert.deepEqual(positions.slice().sort(), ["n01", "n02", "n03", "n04"], "each call lands in exactly one list");
  assert.equal(
    result.acceptedStepsCount + result.noStepNeededCount + result.droppedCount,
    4,
    `four calls were written and every one is accounted for: ${JSON.stringify(accountOf(result))}`,
  );
  // A call that names NO tile carries the two parts it has and nothing invented.
  assert.ok(
    result.dropped.every((entry) => !entry.includes("@")),
    "the refused call named one coordinate, so no tile is claimed for it",
  );
});

test("a call that named no action is still addressed, and every list spells out what it counts", () => {
  const result = compilePlanScript(
    { script: "builder.move_to_tile({ x: 12, y: 8 });\nbuilder.move_to_tile({ x: 13, y: 8 });" },
    { snapshot: SNAPSHOT, actions: ACTIONS },
  );
  assert.equal(result.status, "compiled");
  // The counts and the lists agree on a plan that dropped nothing: a bounded list must never read as the population.
  assert.equal(result.acceptedSteps.length, result.acceptedStepsCount);
  assert.equal(result.dropped.length, result.droppedCount);
  assert.equal(result.noStepNeeded.length, result.noStepNeededCount);
  assert.deepEqual(result.acceptedSteps, ["n01:move_to_tile@12,8", "n02:move_to_tile@13,8"]);
});
