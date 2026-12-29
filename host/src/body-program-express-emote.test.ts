import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  type ActionRegistration,
  type Snapshot,
  validateBodyProgramCandidateRequest,
} from "./extensions/stardew/bridge/protocol.js";
import {
  compilePlanScript,
  planActionsFromRegistrations,
  planProgramId,
  type PublishedPlanAction,
} from "./extensions/stardew/tools/body-program-script.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SURFACE_PATH = resolve(
  hostRoot,
  "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);

type SurfaceAction = Readonly<{
  actionId: string;
  lifecycle: string;
  kind: string;
  argumentSchema?: Readonly<Record<string, { type: string; enum?: readonly string[]; description?: string }>>;
  outputFacts?: Readonly<Record<string, string>>;
  resourceTemplate?: Readonly<{ claims: readonly Readonly<{ key: string; value: string }>[] }>;
  targetFamily?: string;
  approach?: Readonly<{ relation: string; withinTiles?: number }>;
  effects?: Readonly<{
    declared: readonly Readonly<{
      class: "moves_actor" | "requires_place" | "produces" | "consumes";
      subject: string;
      observedBy: string;
    }>[];
  }>;
}>;

const SURFACE = (JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as { actions: readonly SurfaceAction[] }).actions;
const EMOTE_ENUM = SURFACE.find((action) => action.actionId === "express_emote")?.argumentSchema?.emote?.enum ?? [];
assert.ok(EMOTE_ENUM.length > 0, "express_emote's published closed set must be readable from the surface artifact");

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
            ...(action.effects === undefined ? {} : { effects: action.effects }),
          },
        }),
  }),
);

const ACTIONS: readonly PublishedPlanAction[] = planActionsFromRegistrations(REGISTRATIONS);
const SNAPSHOT: Snapshot = {
  revision: 7,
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

function compileExpressEmote(script: string) {
  return compilePlanScript({ script }, { snapshot: SNAPSHOT, actions: ACTIONS });
}

test("compilePlanScript accepts the contract args shape as one atomic express_emote node", () => {
  const contractArgs = { emote: EMOTE_ENUM[0]! };
  const compiled = compileExpressEmote(`builder.express_emote(${JSON.stringify(contractArgs)});`);
  assert.equal(compiled.status, "compiled");
  assert.equal(compiled.program.nodes.length, 1);
  const node = compiled.program.nodes[0]!;
  assert.equal(node.nodeId, "n01");
  assert.equal(node.actionId, "express_emote");
  assert.deepEqual(node.arguments, { emote: { type: "string", canonicalValue: contractArgs.emote } });
  assert.deepEqual(node.dependsOn, []);
  assert.deepEqual(compiled.acceptedSteps, ["n01:express_emote"]);
  assert.equal(
    validateBodyProgramCandidateRequest({
      programId: planProgramId("express_emote_contract", SNAPSHOT.revision, compiled.program.nodes),
      nodes: compiled.program.nodes,
    }),
    null,
  );
});

test("the atomic express_emote builder method stays out of the advertised plan vocabulary", () => {
  assert.equal(
    ACTIONS.some((action) => action.actionId === "express_emote"),
    false,
    "express_emote keeps its own tool route and must not be advertised as a plan step",
  );
});

test("compilePlanScript rejects express_emote args outside the published contract by name", () => {
  const cases: readonly Readonly<{ name: string; script: string; expected: RegExp }>[] = [
    {
      name: "missing emote",
      script: "builder.express_emote({});",
      expected: /^plan_script_missing_argument:express_emote\.emote:string\[one_of:/u,
    },
    {
      name: "unknown extra argument",
      script: 'builder.express_emote({ emote: "happy", extra: true });',
      expected: /^plan_script_unknown_argument:express_emote\.extra:allowed:emote:.*:resend_without:extra$/u,
    },
    {
      name: "emote outside the closed set",
      script: 'builder.express_emote({ emote: "not_an_emote" });',
      expected:
        /^plan_script_argument_not_canonical:express_emote\.emote:string\[one_of:.*got:string\(not_an_emote\)$/u,
    },
    {
      name: "non-string emote",
      script: "builder.express_emote({ emote: 5 });",
      expected: /^plan_script_argument_not_canonical:express_emote\.emote:string\[one_of:.*got:number\(5\)$/u,
    },
    {
      name: "bare call without arguments object",
      script: "builder.express_emote();",
      expected: /^plan_script_argument_not_canonical:express_emote$/u,
    },
  ];
  for (const entry of cases) {
    const compiled = compileExpressEmote(entry.script);
    assert.equal(compiled.status, "refused", `${entry.name} must be refused`);
    assert.match(compiled.reasonCode, entry.expected, `${entry.name} must name the refused action argument`);
  }
});
