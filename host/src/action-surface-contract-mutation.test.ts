import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { isModDescriptorComplete, MOD_DESCRIPTOR_REQUIREMENTS } from "./extensions/stardew/tools/action-registry.js";
import { isValidActionDescriptor, type ActionRegistrationDescriptor } from "./extensions/stardew/bridge/protocol.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SURFACE = resolve(
  hostRoot,
  "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);

type SurfaceAction = Readonly<{
  actionId: string;
  identityVersion: number;
  lifecycle: string;
  kind: string;
  argumentSchema?: Readonly<Record<string, Readonly<{ type: string; enum?: readonly string[] }>>>;
  outputFacts?: Readonly<Record<string, string>>;
  resourceTemplate?: Readonly<{ claims?: readonly Readonly<{ key: string; value: string }>[] }>;
  effect?: "read" | "write";
  postcondition?: Readonly<{ name?: string }>;
  nativeBinding?: string;
  approach?: Readonly<{ relation: string; withinTiles?: number }>;
  targetFamily?: string;
  targetKinds?: readonly string[];
  label?: string;
  synthetic?: boolean;
  effects?: Readonly<{
    declared: readonly Readonly<{ class: string; subject: string; observedBy: string }>[];
    none?: string;
  }>;
  clears?: readonly string[];
}>;

const ARTIFACT_METADATA_KEYS = new Set(["actionId", "identityVersion", "lifecycle", "kind"]);

function builtDescriptor(action: SurfaceAction): ActionRegistrationDescriptor {
  const descriptor = {
    ...(action.argumentSchema === undefined ? {} : { argumentSchema: action.argumentSchema }),
    ...(action.outputFacts === undefined ? {} : { outputFacts: action.outputFacts }),
    ...(action.resourceTemplate === undefined
      ? {}
      : { resourceTemplate: { claims: action.resourceTemplate.claims ?? [] } }),
    ...(action.effect === undefined ? {} : { effect: action.effect }),
    ...(action.postcondition?.name === undefined ? {} : { postcondition: { name: action.postcondition.name } }),
    ...(action.nativeBinding === undefined ? {} : { nativeBinding: action.nativeBinding }),
    ...(action.approach === undefined ? {} : { approach: action.approach }),
    ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
    ...(action.targetKinds === undefined ? {} : { targetKinds: action.targetKinds }),
    ...(action.label === undefined ? {} : { label: action.label }),
    ...(action.synthetic === undefined ? {} : { synthetic: action.synthetic }),
    ...(action.effects === undefined
      ? {}
      : {
          effects: {
            declared: action.effects.declared,
            ...(action.effects.none === undefined ? {} : { none: action.effects.none }),
          },
        }),
    ...(action.clears === undefined ? {} : { clears: action.clears }),
  };
  return descriptor as unknown as ActionRegistrationDescriptor;
}

function loadSurface(): readonly SurfaceAction[] {
  return (JSON.parse(readFileSync(SURFACE, "utf8")) as { actions: SurfaceAction[] }).actions;
}

test("every Mod action-surface field is explicitly consumed and valid in the Host descriptor contract", () => {
  const actions = loadSurface();
  assert.ok(actions.length > 0, "the action surface population must not be empty");
  const findings: string[] = [];
  for (const action of actions) {
    const keys = Object.keys(action).filter((key) => !ARTIFACT_METADATA_KEYS.has(key));
    const descriptor = builtDescriptor(action);
    const projectedKeys = new Set(
      Object.entries(descriptor)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key),
    );
    for (const key of keys) {
      if (!projectedKeys.has(key))
        findings.push(`${action.actionId}: artifact field '${key}' is not consumed by the Host descriptor projection`);
    }
    if (!isValidActionDescriptor(descriptor))
      findings.push(`${action.actionId}: the Host descriptor validator refuses the Mod descriptor`);
  }
  assert.equal(findings.length, 0, findings.join("\n"));
});

test("mutating any action's exported contract is refused by the Host validator", () => {
  const actions = loadSurface();
  assert.ok(actions.length > 0, "the mutation population must not be empty");
  for (const action of actions) {
    const descriptor = builtDescriptor(action);
    assert.equal(
      isValidActionDescriptor(descriptor),
      true,
      `${action.actionId}: the unmutated descriptor must be valid before the mutation probe means anything`,
    );
    assert.equal(
      isValidActionDescriptor({ ...descriptor, undeclaredModContractField: true }),
      false,
      `${action.actionId}: a new field in the Mod contract export must be refused until the Host names it`,
    );
    assert.equal(
      isValidActionDescriptor({ ...descriptor, effect: "execute" }),
      false,
      `${action.actionId}: mutating the exported effect must be refused`,
    );
  }
});

test("mutating a descriptor-derived action's required contract goes red", () => {
  const actions = loadSurface();
  const derived = actions.filter((action) => isModDescriptorComplete(action.actionId, builtDescriptor(action)));
  assert.ok(derived.length > 0, "the descriptor-derived population must be measured, not empty");
  const findings: string[] = [];
  for (const action of derived) {
    const descriptor = builtDescriptor(action);
    const requirements = MOD_DESCRIPTOR_REQUIREMENTS[action.actionId as keyof typeof MOD_DESCRIPTOR_REQUIREMENTS];
    assert.ok(
      requirements && requirements.length > 0,
      `${action.actionId}: a derived action must declare requirements`,
    );
    for (const requirement of requirements) {
      if (!requirement.isMet(descriptor))
        findings.push(`${action.actionId}: requirement '${requirement.field}' is not met by the Mod contract export`);
      const mutated = requirement.violated(descriptor);
      if (requirement.isMet(mutated))
        findings.push(`${action.actionId}: requirement '${requirement.field}' accepts its own violation`);
      if (isModDescriptorComplete(action.actionId, mutated))
        findings.push(`${action.actionId}: isModDescriptorComplete accepts a mutation of '${requirement.field}'`);
    }
  }
  assert.equal(findings.length, 0, findings.join("\n"));
});
