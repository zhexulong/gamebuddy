import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ActionRegistration, Snapshot } from "./extensions/stardew/bridge/protocol.js";
import { compilePlanScript, planActionsFromRegistrations } from "./extensions/stardew/tools/body-program-script.js";

const SURFACE_PATH = resolve(
  fileURLToPath(new URL("..", import.meta.url)),
  "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);
const SURFACE = (JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as { actions: readonly Record<string, any>[] }).actions;
const ACTIONS = planActionsFromRegistrations(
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
              argumentSchema: action.argumentSchema,
              outputFacts: action.outputFacts ?? {},
              ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
              ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
              ...(action.approach === undefined ? {} : { approach: action.approach }),
              ...(action.effects === undefined ? {} : { effects: action.effects }),
            },
          }),
    } as unknown as ActionRegistration),
  ),
);
const SNAPSHOT = {
  revision: 11,
  location: "Farm",
  tile: { x: 64, y: 20 },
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
  worldObjectTargets: [],
} as unknown as Snapshot;

test("place_owned_object compiles when its target and slot are resolved at execution and no placement row exists", () => {
  const result = compilePlanScript(
    { script: "builder.place_owned_object({ x: 66, y: 19, slot: 9, expectedQualifiedItemId: '(BC)13' });" },
    { snapshot: SNAPSHOT, actions: ACTIONS },
  );

  assert.equal(
    result.status,
    "compiled",
    result.status === "refused" ? result.reasonCode : JSON.stringify(result.dropped),
  );
  const node = result.program.nodes.find((candidate) => candidate.actionId === "place_owned_object");
  assert.ok(node, "the placement node was compiled");
  const arguments_ = node.arguments as Record<string, unknown>;
  assert.equal(arguments_.expectedTargetId, undefined, "the Mod resolves the source identity at execution");
  assert.equal(arguments_.slot, undefined, "the Mod resolves the live pack slot from expectedQualifiedItemId");
});
