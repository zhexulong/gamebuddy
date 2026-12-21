import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ActionRegistration, Snapshot } from "./games/stardew/bridge/protocol.js";
import {
  compilePlanScript,
  planActionsFromRegistrations,
  type CompiledPlan,
} from "./games/stardew/tools/body-program-script.js";

const hostRoot = join(fileURLToPath(new URL("..", import.meta.url)));
const surface = JSON.parse(
  readFileSync(
    join(hostRoot, "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json"),
    "utf8",
  ),
) as {
  actions: readonly {
    actionId: string;
    lifecycle: string;
    kind: string;
    argumentSchema?: Record<string, unknown>;
    targetFamily?: string;
    effects?: unknown;
  }[];
};
const actions = planActionsFromRegistrations(
  surface.actions.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: action.actionId,
      identityVersion: 1,
      lifecycle: action.lifecycle as ActionRegistration["lifecycle"],
      kind: action.kind as ActionRegistration["kind"],
      descriptor: {
        argumentSchema: action.argumentSchema ?? {},
        outputFacts: {},
        ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
        ...(action.effects === undefined ? {} : { effects: action.effects }),
      },
    }),
  ) as unknown as readonly ActionRegistration[],
);
const base: Snapshot = {
  revision: 11,
  location: "UndergroundMine1",
  tile: { x: 10, y: 3 },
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
const mineFloor = {
  ...base,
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
} as Snapshot;
function compile(script: string): CompiledPlan {
  return compilePlanScript({ script }, { snapshot: mineFloor, actions });
}
test("a mine ladder action is refused at compile time when the live ladder kind belongs to the other action", () => {
  const result = compile("builder.use_mine_ladder({ x: 8, y: 9 });");
  assert.equal(result.status, "refused");
  assert.equal(
    result.reasonCode,
    "plan_script_exit_belongs_to_another_action:8:9:map=UndergroundMine1:exit=mine_ladder_down:use_action=enter_mine",
  );
});

test("a mine ladder refusal reads mineEntranceTargets.kind when fixedInteractionPoints omits the tile", () => {
  const withoutFixed = { ...mineFloor, fixedInteractionPoints: [] } as Snapshot;
  const descent = compilePlanScript(
    { script: "builder.use_mine_ladder({ x: 8, y: 9 });" },
    { snapshot: withoutFixed, actions },
  );
  assert.equal(descent.status, "refused");
  assert.equal(
    descent.reasonCode,
    "plan_script_exit_belongs_to_another_action:8:9:map=UndergroundMine1:exit=mine_ladder_down:use_action=enter_mine",
  );
  const exit = compilePlanScript(
    { script: "builder.enter_mine({ x: 10, y: 3 });" },
    { snapshot: withoutFixed, actions },
  );
  assert.equal(exit.status, "refused");
  assert.equal(
    exit.reasonCode,
    "plan_script_exit_belongs_to_another_action:10:3:map=UndergroundMine1:exit=mine_ladder_up:use_action=use_mine_ladder",
  );
});

test("a mine ladder refusal names the owning action as its remedy", () => {
  const down = compile("builder.use_mine_ladder({ x: 8, y: 9 });");
  assert.equal(down.status, "refused");
  assert.deepEqual(down.status === "refused" ? down.refusal.remedy : null, {
    token: "use_a_different_action",
    data: "enter_mine",
  });
  const up = compile("builder.enter_mine({ x: 10, y: 3 });");
  assert.equal(up.status, "refused");
  assert.deepEqual(up.status === "refused" ? up.refusal.remedy : null, {
    token: "use_a_different_action",
    data: "use_mine_ladder",
  });
});
