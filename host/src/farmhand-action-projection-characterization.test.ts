import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionReceipt, ExecutionRequest, Scope } from "./extensions/stardew/bridge/protocol.js";
import { EXECUTION_REQUEST_ARGUMENT_RULES } from "./extensions/stardew/bridge/protocol.js";
import { STARDEW_GAME_INTEGRATION_ADAPTER } from "./extensions/stardew/stardew-game-integration-adapter.js";
import { TEST_MOD_REGISTRATIONS } from "./extensions/stardew/stardew-test-fixtures.js";
import { DEFAULT_ACTION_POLICY, STARDEW_ACTION_TOOL_NAMES } from "./extensions/stardew/tools/action-registry.js";
import {
  createStardewActionTools,
  createStardewObservationTools,
  type MoveCapableIntegration,
} from "./extensions/stardew/tools/game-tools.js";

const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_projection_01",
  worldId: "world_projection_01",
  playerId: "player_projection_01",
  companionId: "companion_projection_01",
};

// Static characterization only. This fixture intentionally is not returned by
// TEST_MOD_REGISTRATIONS and therefore cannot grant capability membership.
//
// It records the contract as RATIFIED (before publication), which is why it
// still says `lifecycle: "ratified"`, `publicationStatus: "live-ineligible"` and
// `agentVisible: false`. Those are historical ratification facts, not the live
// state: observe_scene has since been published as an Agent-facing read-only
// capability. The budget numbers below are the ratified-at-the-time values for
// the same reason, and they have since been re-derived (the byte ceiling is now
// 4096, derived from the item ceiling and measured worst-case cost; see
// SceneObservationProjection.MaximumPayloadUtf8Bytes in the Mod, which is the
// only source of truth for the live values). Do NOT treat this fixture as the
// current budget authority, and do not expect it to match the Mod forever.
const OBSERVE_SCENE_RATIFIED_CHARACTERIZATION = Object.freeze({
  actionId: "observe_scene",
  familyId: "world_perception",
  identityVersion: 1,
  kind: "read_only" as const,
  lifecycle: "ratified" as const,
  publicationStatus: "live-ineligible" as const,
  agentVisible: false,
  request: Object.freeze({ radius: Object.freeze({ minimum: 0, maximum: 30, default: 15 }) }),
  result: Object.freeze({
    properties: Object.freeze([
      "observationId",
      "currentLocation",
      "currentRegion",
      "affordances",
      "summary",
      "partial",
      "truncatedReason",
    ]),
    maxAffordances: 20,
    maxUtf8Bytes: 2048,
  }),
});

test("observe_scene ratified characterization does not enter the Mod membership fixture", () => {
  assert.equal(OBSERVE_SCENE_RATIFIED_CHARACTERIZATION.lifecycle, "ratified");
  assert.equal(OBSERVE_SCENE_RATIFIED_CHARACTERIZATION.publicationStatus, "live-ineligible");
  assert.equal(OBSERVE_SCENE_RATIFIED_CHARACTERIZATION.agentVisible, false);
  assert.deepEqual(OBSERVE_SCENE_RATIFIED_CHARACTERIZATION.request.radius, { minimum: 0, maximum: 30, default: 15 });
  assert.deepEqual(OBSERVE_SCENE_RATIFIED_CHARACTERIZATION.result.properties, [
    "observationId",
    "currentLocation",
    "currentRegion",
    "affordances",
    "summary",
    "partial",
    "truncatedReason",
  ]);
  assert.equal(OBSERVE_SCENE_RATIFIED_CHARACTERIZATION.result.maxAffordances, 20);
  // The ratified-at-the-time byte ceiling. It is deliberately NOT updated when
  // the live ceiling changes (it is now 4096; see
  // SceneObservationProjection.MaximumPayloadUtf8Bytes): this fixture records
  // what was ratified, and the Mod constant is the live authority. Pinning the
  // historical value here is what keeps the two roles from being confused.
  assert.equal(OBSERVE_SCENE_RATIFIED_CHARACTERIZATION.result.maxUtf8Bytes, 2048);
  assert.equal(
    TEST_MOD_REGISTRATIONS.some(({ actionId }) => actionId === "observe_scene"),
    false,
  );
});

function integrationWithCapabilities(
  capabilities: readonly string[],
  execute: MoveCapableIntegration["execute"] = async () => {
    throw new Error("unexpected_execute");
  },
): MoveCapableIntegration {
  return {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_projection_01",
        capabilities,
        catalogRevision: 1,
        enabledActionIds: capabilities,
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities,
          catalogRevision: 1,
          enabledActionIds: capabilities,
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
          // The row a load must copy: `machine_load` is dispatched against the machine the snapshot published, so this
          // fixture names one furnace and its own accepted input.
          machineTargets: [
            {
              targetId: "machine_load_target_01",
              x: 39,
              y: 40,
              qualifiedItemId: "(BC)13",
              displayName: "Furnace",
              readyForHarvest: false,
              minutesUntilReady: 0,
              loadInputSlot: 8,
              loadInputQualifiedItemId: "(O)378",
              loadInputStack: 1,
            },
          ],
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    execute,
    async cancel() {
      throw new Error("unexpected_cancel");
    },
  };
}

function integrationWithReadiness(
  stateCapabilities: readonly string[],
  snapshotCapabilities: readonly string[] | null,
  connected: boolean,
  execute: MoveCapableIntegration["execute"],
): MoveCapableIntegration {
  return {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected,
        sessionId: connected ? "session_projection_01" : null,
        capabilities: stateCapabilities,
        catalogRevision: 1,
        enabledActionIds: stateCapabilities,
        snapshot:
          snapshotCapabilities === null
            ? null
            : {
                revision: 3,
                location: "Farm",
                tile: { x: 1, y: 2 },
                discoveryRadius: 6,
                stamina: 100,
                exhausted: false,
                health: 100,
                actionable: true,
                capabilities: snapshotCapabilities,
                catalogRevision: 1,
                enabledActionIds: snapshotCapabilities,
                presentationLocale: "en-US",
                timeOfDay: 600,
                dayOfMonth: 1,
                seasonIndex: 0,
                year: 1,
                weather: "sunny",
                activeExecution: null,
              },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    execute,
    async cancel() {
      throw new Error("unexpected_cancel");
    },
  };
}

function admission() {
  return {
    owner: { ownerId: "projection_test", epoch: 1 },
    observer: {
      beforeWrite: () => undefined,
      bindReceipt: () => undefined,
      markUncertain: () => undefined,
      markAuthoritativelyRejected: () => undefined,
    },
    async cancelExact() {
      throw new Error("unexpected_cancel");
    },
  };
}

function actionToolNames(integration: MoveCapableIntegration, policy = DEFAULT_ACTION_POLICY): string[] {
  return createStardewActionTools(integration, policy, () => admission()).map((tool) => tool.name);
}

/**
 * One observation tool, selected by NAME.
 *
 * These used to be destructured by position - `const [, , catalog] = createStardewObservationTools(...)` - and the
 * mount order is not a contract: when `stardew_inspect_tiles` was inserted ahead of the catalog, the third slot became
 * a different tool whose `details` carry no `actions`, and every catalog assertion in this file failed with
 * `Cannot read properties of undefined`. An identity taken from a list position reports a change that did not happen and
 * hides one that did, so the name is the handle.
 */
function observationTool(
  integration: MoveCapableIntegration,
  name: "stardew_interaction_catalog" | "stardew_search_interactions",
  policy = DEFAULT_ACTION_POLICY,
) {
  const tool = createStardewObservationTools(integration, policy).find((candidate) => candidate.name === name);
  assert.ok(tool !== undefined, `the observation mount must include ${name}`);
  return tool;
}

async function catalogActionIds(
  integration: MoveCapableIntegration,
  policy = DEFAULT_ACTION_POLICY,
): Promise<string[]> {
  const result = await observationTool(integration, "stardew_interaction_catalog", policy).execute(
    "projection",
    {},
    new AbortController().signal,
    () => undefined,
    {} as never,
  );
  return (result.details as { actions: Array<{ actionId: string }> }).actions.map((entry) => entry.actionId);
}

async function searchActionIds(integration: MoveCapableIntegration, query: string): Promise<string[]> {
  const result = await observationTool(integration, "stardew_search_interactions").execute(
    "projection",
    { query },
    new AbortController().signal,
    () => undefined,
    {} as never,
  );
  return (result.details as { actions: Array<{ actionId: string }> }).actions.map((entry) => entry.actionId);
}

/**
 * The Game Action tool NAME set is constant for the life of a connected session (`b94dfd7a`, "constant
 * Game Action tool name set preserves the provider prefix cache"). `createStardewActionTools` mounts
 * every tool it can build whenever the bridge is connected with a fresh snapshot; per-action eligibility
 * and Host policy are decided at execution time, which returns a structured rejected receipt
 * (`capability_not_declared` / `action_policy_denied`) instead of withdrawing the tool. The set therefore
 * does not depend on the live capability list, the snapshot's capabilities, or the policy.
 *
 * The mount surface is larger than TEST_MOD_REGISTRATIONS because the fixture is the Mod catalog the
 * catalog/search tools are filtered against, while this is the fixed Host tool build. Every published
 * fixture action has a mount; the remaining names are the other Host adapters this build carries.
 */
//
// THE POPULATION IS THE FIXTURE'S OWN PUBLISHED SET. This was a hand list of 56 names and `TEST_MOD_REGISTRATIONS`
// publishes 25: 31 entries named actions the fixture no longer advertises, so the assertion below could only fail, and
// the names it still held proved nothing about the mount. Derived, the expected set cannot drift from the Mod the
// fixture stands for - and the property the case is about (the mounted set does not follow the live CAPABILITY set) is
// asserted where it belongs, by the same tools mounting for a connection whose capabilities are empty.
const CONSTANT_MOUNTED_TOOL_NAMES: readonly string[] = Object.freeze(
  [
    ...TEST_MOD_REGISTRATIONS.map(
      (registration) => STARDEW_ACTION_TOOL_NAMES[registration.actionId as keyof typeof STARDEW_ACTION_TOOL_NAMES],
    ),
    // The two action tools the mount hand-writes beside the projection: navigation and STOP are not projections of a
    // published registration, and the surface has always carried them.
    "stardew_navigate_to_destination",
    "stardew_stop_action",
  ].sort(),
);

test("every published Mod registration is mounted, and the catalog lists exactly the live published set", async () => {
  const publishedActionIds = TEST_MOD_REGISTRATIONS.map((entry) => entry.actionId);
  const integration = integrationWithCapabilities(publishedActionIds);

  assert.equal(new Set(publishedActionIds).size, publishedActionIds.length, "published action IDs must be unique");
  assert.deepEqual(
    [...actionToolNames(integration)].sort(),
    [...CONSTANT_MOUNTED_TOOL_NAMES].sort(),
    "the mounted tool name set is the constant Host surface, not the live capability set",
  );
  for (const actionId of publishedActionIds)
    assert.ok(
      actionToolNames(integration).includes(`stardew_${actionId}`),
      `published action ${actionId} must have a mounted tool`,
    );
  assert.deepEqual(await catalogActionIds(integration), publishedActionIds);
});

/**
 * The exact argument names the dispatch validator pins for one action.
 *
 * `EXECUTION_REQUEST_ARGUMENT_RULES` is the layer whose key-set row refuses a dispatch, and `protocol-catalog-agreement.test.ts`
 * holds it equal to the Mod's published `argumentSchema`, so a fixture checked here is checked against the declaration the
 * refusal itself reads.
 */
function wireArgumentNames(actionId: ExecutionRequest["action"]): readonly string[] {
  const declared = EXECUTION_REQUEST_ARGUMENT_RULES[actionId].find(
    (row) => row.argumentNames !== undefined,
  )?.argumentNames;
  if (declared === undefined) throw new Error(`${actionId} declares no exact argument set on the wire`);
  return declared;
}

test("every materialized published Farmhand tool routes its exact action-specific fixture through executeAction", async () => {
  const fixtures: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    move_to_tile: { x: 11, y: 12, clearPathWeeds: true, maxPathClears: 2, clearPathKinds: "weed,stone" },
    equip_tool: { tool: "axe" },
    enter_exit: { x: 15, y: 16 },
    // The wire pins the hoe as `{x, y, charge}`: no target id, and the protocol has no optional argument.
    till_soil: { x: 17, y: 18, charge: 2 },
    pickup_item: {
      x: 21,
      y: 22,
      expectedQualifiedItemId: "(O)390",
      expectedTargetId: "item_target_01",
    },
    refill_watering_can: {
      slot: 2,
      x: 23,
      y: 24,
      expectedTargetId: "water_source_01",
    },
    water_crop: { x: 25, y: 26, expectedTargetId: "crop_target_01", charge: 1 },
    plant_seed: {
      slot: 3,
      x: 27,
      y: 28,
      expectedQualifiedItemId: "(O)472",
      expectedTargetId: "seed_target_01",
    },
    fertilize_tile: {
      slot: 4,
      x: 29,
      y: 30,
      expectedQualifiedItemId: "(O)368",
      expectedTargetId: "fertilizer_target_01",
    },
    place_wood_fence: {
      slot: 5,
      x: 31,
      y: 32,
      expectedQualifiedItemId: "(O)322",
      expectedTargetId: "fence_target_01",
    },
    place_crab_pot: {
      slot: 6,
      x: 33,
      y: 34,
      expectedQualifiedItemId: "(O)710",
      expectedTargetId: "crab_pot_target_01",
    },
    bait_crab_pot: {
      slot: 7,
      x: 35,
      y: 36,
      expectedQualifiedItemId: "(O)685",
      expectedTargetId: "bait_crab_pot_target_01",
    },
    machine_inspect: { x: 37, y: 38, expectedTargetId: "machine_target_01" },
    machine_load: {
      slot: 8,
      x: 39,
      y: 40,
      expectedQualifiedItemId: "(O)378",
      expectedTargetId: "machine_load_target_01",
    },
    machine_collect_output: {
      x: 41,
      y: 42,
      expectedTargetId: "machine_output_target_01",
    },
    collect_animal_product: {
      slot: 9,
      x: 43,
      y: 44,
      expectedTargetId: "animal_target_01",
    },
    feed_animal: {
      slot: 10,
      x: 45,
      y: 46,
      expectedTargetId: "trough_target_01",
    },
    use_item: { slot: 11, expectedQualifiedItemId: "(O)194" },
    harvest_crop: {
      x: 47,
      y: 48,
      expectedQualifiedItemId: "(O)24",
      expectedTargetId: "harvest_target_01",
    },
    chop_tree: {
      slot: 12,
      x: 49,
      y: 50,
      expectedTargetId: "tree_target_01",
    },
    dig_artifact_spot: {
      slot: 13,
      x: 51,
      y: 52,
      expectedTargetId: "artifact_spot_target_01",
    },
    clear_hoedirt: {
      slot: 14,
      x: 53,
      y: 54,
      expectedTargetId: "hoedirt_target_01",
    },
    break_rock: {
      slot: 15,
      x: 55,
      y: 56,
      expectedTargetId: "rock_target_01",
    },
  };
  const requests: ExecutionRequest[] = [];
  const integration = integrationWithCapabilities(
    TEST_MOD_REGISTRATIONS.map((entry) => entry.actionId),
    async (request) => {
      requests.push(request);
      return {
        executionId: `execution_${request.action}`,
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "completed",
        revision: 3,
        evidence: { route: request.action },
      } satisfies ExecutionReceipt;
    },
  );
  const tools = new Map(
    createStardewActionTools(integration, DEFAULT_ACTION_POLICY, () => admission()).map((tool) => [tool.name, tool]),
  );
  const expectedToolNames = TEST_MOD_REGISTRATIONS.map((entry) => `stardew_${entry.actionId}`).sort();

  assert.deepEqual(Object.keys(fixtures).sort(), TEST_MOD_REGISTRATIONS.map((entry) => entry.actionId).sort());
  // The fixture IS the wire payload, so its key set has to be the action's own. An argument set spelled by hand beside
  // the declaration that owns it drifts the moment an argument is added: `till_soil` and `water_crop` gained `charge`,
  // and both fixtures here still dispatched the old set, which the adapter refused `invalid_args` before `execute` - so
  // the loop below read the PREVIOUS action's request and reported a tool that routed nothing.
  for (const [actionId, args] of Object.entries(fixtures))
    assert.deepEqual(
      Object.keys(args).sort(),
      [...wireArgumentNames(actionId as ExecutionRequest["action"])].sort(),
      `the ${actionId} fixture must be exactly the action's own wire argument set`,
    );
  assert.deepEqual(
    [...tools.keys()].sort(),
    [...CONSTANT_MOUNTED_TOOL_NAMES].sort(),
    "materialized tool names are the constant Host surface",
  );
  for (const toolName of expectedToolNames)
    assert.ok(tools.has(toolName), `published action must be mounted: ${toolName}`);
  for (const [toolName, tool] of tools) {
    assert.ok(toolName.startsWith("stardew_"));
    assert.ok(tool.label.trim().length > 0, `${toolName} must expose a nonempty label`);
    assert.ok(tool.description.trim().length > 0, `${toolName} must expose a nonempty description`);
    assert.equal(typeof tool.parameters, "object", `${toolName} must expose an object parameter schema`);
    assert.notEqual(tool.parameters, null, `${toolName} must expose a parameter schema`);
  }
  for (const { actionId } of TEST_MOD_REGISTRATIONS) {
    const args = fixtures[actionId];
    assert.ok(args, `missing explicit fixture for ${actionId}`);
    const tool = tools.get(`stardew_${actionId}`);
    assert.ok(tool, `missing materialized tool for ${actionId}`);
    const result = await tool.execute(
      `tool_call_${actionId}`,
      {
        ...args,
        requestId: `request_${actionId}`,
        idempotencyKey: `idempotency_${actionId}`,
      },
      new AbortController().signal,
      () => undefined,
      {} as never,
    );
    const request = requests.at(-1);
    assert.ok(request, `missing execute request for ${actionId}`);
    assert.equal(request.action, actionId);
    assert.deepEqual(request.args, args);
    assert.equal((result.details as { reasonCode: string | null }).reasonCode, null);
    assert.equal(JSON.parse((result.details as { receiptJson: string }).receiptJson).state, "succeeded");
  }
  assert.deepEqual(
    [...new Set(requests.map((request) => request.action))].sort(),
    TEST_MOD_REGISTRATIONS.map((entry) => entry.actionId).sort(),
  );
});

test("the mounted tool surface is constant while the catalog stays filtered to the live Mod capability set", async () => {
  const unknownOnly = integrationWithCapabilities(["unknown_mod_capability"]);
  assert.deepEqual([...actionToolNames(unknownOnly)].sort(), [...CONSTANT_MOUNTED_TOOL_NAMES].sort());
  assert.deepEqual(await catalogActionIds(unknownOnly), []);

  const stableButNotLive = integrationWithCapabilities(["move_to_tile"]);
  assert.deepEqual([...actionToolNames(stableButNotLive)].sort(), [...CONSTANT_MOUNTED_TOOL_NAMES].sort());
  assert.deepEqual(await catalogActionIds(stableButNotLive), ["move_to_tile"]);
  assert.equal((await catalogActionIds(stableButNotLive)).includes("till_soil"), false);
});

test("hello-only capabilities absent from the fresh snapshot are not listed or searchable, while the mount stays constant", async () => {
  const integration = integrationWithReadiness(["move_to_tile", "till_soil"], ["move_to_tile"], true, async () => {
    throw new Error("must_not_execute");
  });
  assert.deepEqual([...actionToolNames(integration)].sort(), [...CONSTANT_MOUNTED_TOOL_NAMES].sort());
  assert.deepEqual(await catalogActionIds(integration), ["move_to_tile"]);
  assert.deepEqual(await searchActionIds(integration, "soil"), []);
});

test("Farmhand projection does not list legacy or experimental Mod capabilities, and retires their tool names", async () => {
  const integration = integrationWithCapabilities(["npc_relationship", "end_day", "collect_resource"]);

  assert.deepEqual(await catalogActionIds(integration), []);
  assert.deepEqual(await searchActionIds(integration, "resource"), []);
  assert.deepEqual([...actionToolNames(integration)].sort(), [...CONSTANT_MOUNTED_TOOL_NAMES].sort());
  // `end_day` and `collect_resource` are retired policy identifiers: they have no Host adapter, so no
  // capability list can conjure a mounted tool for them.
  for (const retired of ["end_day", "collect_resource"])
    assert.equal(
      actionToolNames(integration).includes(`stardew_${retired}`),
      false,
      `${retired} is retired and must have no tool`,
    );
});

test("one omitted live capability leaves its published registry action unlisted and unsearchable, while its mounted tool fails closed at execution", async () => {
  const omitted = TEST_MOD_REGISTRATIONS.find((entry) => entry.actionId === "till_soil");
  assert.ok(omitted, "characterization requires a Mod-published action when omitted live");
  let executeCalls = 0;
  const integration = integrationWithCapabilities(
    TEST_MOD_REGISTRATIONS.map((entry) => entry.actionId).filter((actionId) => actionId !== omitted.actionId),
    async () => {
      executeCalls++;
      throw new Error("must_not_execute");
    },
  );

  assert.ok(
    actionToolNames(integration).includes(`stardew_${omitted.actionId}`),
    "the mount surface is constant, so the tool stays mounted",
  );
  assert.equal((await catalogActionIds(integration)).includes(omitted.actionId), false);
  assert.deepEqual(await searchActionIds(integration, "till"), []);
  const tool = createStardewActionTools(integration, DEFAULT_ACTION_POLICY, () => admission()).find(
    (candidate) => candidate.name === `stardew_${omitted.actionId}`,
  );
  assert.ok(tool, "the omitted action's tool must be mounted");
  const result = await tool.execute(
    "projection",
    { x: 3, y: 4 },
    new AbortController().signal,
    () => undefined,
    {} as never,
  );
  assert.equal(executeCalls, 0);
  assert.equal((result.details as { reasonCode: string }).reasonCode, "capability_not_declared");
  assert.ok(TEST_MOD_REGISTRATIONS.includes(omitted));
});

test("Host v1 denied farming family narrows the catalog surface without withdrawing tools", async () => {
  const allCapabilities = TEST_MOD_REGISTRATIONS.map((entry) => entry.actionId);
  const integration = integrationWithCapabilities(allCapabilities);
  const denyFarming = {
    policyVersion: 1 as const,
    deniedActions: [],
    deniedFamilies: ["farming_crops"],
  };
  const deniedFarming = TEST_MOD_REGISTRATIONS.filter((entry) => entry.familyId === "farming_crops");
  const remaining = TEST_MOD_REGISTRATIONS.filter((entry) => entry.familyId !== "farming_crops");

  assert.ok(deniedFarming.length > 1, "farming characterization requires a multi-action family");
  assert.ok(
    remaining.some((entry) => entry.actionId === "move_to_tile"),
    "unrelated action must remain published",
  );
  assert.deepEqual(
    [...actionToolNames(integration, denyFarming)].sort(),
    [...CONSTANT_MOUNTED_TOOL_NAMES].sort(),
    "policy is decided at execution time, so it does not withdraw tools",
  );
  assert.deepEqual(
    await catalogActionIds(integration, denyFarming),
    remaining.map((entry) => entry.actionId),
  );
  for (const action of deniedFarming) {
    assert.equal(
      actionToolNames(integration, denyFarming).includes(`stardew_${action.actionId}`),
      true,
      "a policy-denied action stays mounted",
    );
    assert.equal((await catalogActionIds(integration, denyFarming)).includes(action.actionId), false);
  }
  assert.equal(actionToolNames(integration, denyFarming).includes("stardew_move_to_tile"), true);
  assert.equal((await catalogActionIds(integration, denyFarming)).includes("move_to_tile"), true);
});

test("Farmhand materialization requires a connected fresh snapshot, not a nonempty capability list", () => {
  for (const [connected, snapshotCapabilities] of [
    [false, ["move_to_tile"]],
    [true, null],
  ] as const) {
    const integration = integrationWithReadiness(["move_to_tile"], snapshotCapabilities, connected, async () => {
      throw new Error("must_not_execute");
    });
    assert.deepEqual(
      createStardewActionTools(integration, DEFAULT_ACTION_POLICY, () => admission()),
      [],
    );
  }
  // An empty live capability list does NOT withdraw the mount: per-action admission, not the mount, is
  // what turns a capability change into a refusal.
  const emptyCapabilities = integrationWithReadiness(["move_to_tile"], [], true, async () => {
    throw new Error("must_not_execute");
  });
  assert.deepEqual([...actionToolNames(emptyCapabilities)].sort(), [...CONSTANT_MOUNTED_TOOL_NAMES].sort());
});

test("a materialized Farmhand tool rereads the latest live revision at invocation", async () => {
  let revision = 3;
  const capabilities = ["move_to_tile"];
  const requests: ExecutionRequest[] = [];
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_projection_01",
        capabilities,
        catalogRevision: 1,
        enabledActionIds: capabilities,
        snapshot: {
          revision,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities,
          catalogRevision: 1,
          enabledActionIds: capabilities,
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      requests.push(request);
      return {
        executionId: "execution_move_to_tile",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "completed",
        revision,
        evidence: { route: request.action },
      };
    },
    async cancel() {
      throw new Error("unexpected_cancel");
    },
  };

  const move = createStardewActionTools(integration, DEFAULT_ACTION_POLICY, () => admission()).find(
    (candidate) => candidate.name === "stardew_move_to_tile",
  );
  assert.ok(move);
  revision = 4;
  await move.execute(
    "projection",
    {
      x: 3,
      y: 4,
      requestId: "request_revision_04",
      idempotencyKey: "idempotency_revision_04",
    },
    new AbortController().signal,
    () => undefined,
    {} as never,
  );

  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.action, "move_to_tile");
  // WHAT THE WIRE CARRIES: the mount names its two authorisation switches as literals (`undefined` when the caller set
  // neither) so the surface stays readable to `check-action-surface-parity`, and `undefined` is dropped by the envelope.
  // Comparing the raw object would pin that placeholder as if the Mod could read it.
  const wireArgs = Object.fromEntries(Object.entries(request.args).filter(([, value]) => value !== undefined));
  assert.deepEqual(wireArgs, { x: 3, y: 4 });
  assert.equal(request.requestId, "request_revision_04");
  assert.equal(request.idempotencyKey, "idempotency_revision_04");
  assert.equal(request.expectedRevision, 4);
});

test("a materialized session A tool cannot pre-write after session B withdraws its capability", async () => {
  let session = "session_generation_a";
  let revision = 3;
  let capabilities: readonly string[] = ["move_to_tile"];
  let executeCalls = 0;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: session,
        capabilities,
        catalogRevision: 1,
        enabledActionIds: capabilities,
        snapshot: {
          revision,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities,
          catalogRevision: 1,
          enabledActionIds: capabilities,
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute() {
      executeCalls++;
      throw new Error("must_not_execute");
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const oldMove = createStardewActionTools(integration, DEFAULT_ACTION_POLICY, () => admission()).find(
    (candidate) => candidate.name === "stardew_move_to_tile",
  );
  assert.ok(oldMove);
  session = "session_generation_b";
  revision = 4;
  capabilities = [];
  const result = await oldMove.execute(
    "projection",
    { x: 3, y: 4 },
    new AbortController().signal,
    () => undefined,
    {} as never,
  );
  assert.equal(executeCalls, 0);
  assert.equal((result.details as { reasonCode: string }).reasonCode, "capability_not_declared");
  assert.deepEqual([...actionToolNames(integration)].sort(), [...CONSTANT_MOUNTED_TOOL_NAMES].sort());
  assert.deepEqual(await catalogActionIds(integration), []);
  assert.deepEqual(await searchActionIds(integration, "move"), []);
});

test("a mounted Farmhand action fails closed when its live Mod capability is withdrawn", async () => {
  let enabled = true;
  let executeCalls = 0;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      const capabilities = enabled ? ["move_to_tile"] : [];
      return {
        connected: true,
        sessionId: "session_projection_01",
        capabilities,
        catalogRevision: 1,
        enabledActionIds: capabilities,
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities,
          catalogRevision: 1,
          enabledActionIds: capabilities,
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute() {
      executeCalls++;
      throw new Error("must_not_execute");
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };

  const move = createStardewActionTools(integration, DEFAULT_ACTION_POLICY, () => admission()).find(
    (candidate) => candidate.name === "stardew_move_to_tile",
  );
  assert.ok(move);
  enabled = false;
  const result = await move.execute(
    "projection",
    { x: 3, y: 4 },
    new AbortController().signal,
    () => undefined,
    {} as never,
  );

  assert.equal(executeCalls, 0);
  assert.equal((result.details as { reasonCode: string }).reasonCode, "capability_not_declared");
});
