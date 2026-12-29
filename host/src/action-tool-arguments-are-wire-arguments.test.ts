import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createStardewActionTools, createStardewObservationTools } from "./extensions/stardew/tools/game-tools.js";
import type {
  ActionRegistration,
  Scope,
  Snapshot,
  isValidNavigationReadRequest as NavigationReadValidator,
  isValidObserveSceneRequest as ObserveSceneValidator,
} from "./extensions/stardew/bridge/protocol.js";
import { isValidNavigationReadRequest, isValidObserveSceneRequest } from "./extensions/stardew/bridge/protocol.js";
import { validatePlayerSocialQueryRequest } from "./extensions/stardew/bridge/protocol-player-social.js";
import type { StardewBridgeConnection } from "./game-connection.js";

/**
 * `a_tool_argument_is_a_wire_argument` — every argument a mounted tool's schema accepts is an argument the wire it
 * reaches actually validates, and every argument that wire validates can be passed.
 *
 * <p>
 * THE DEFECT THIS EXISTS FOR. `observe_scene`'s payload has carried `{radius?: 0..30}` since it was written, the Mod scans
 * with it (`BridgeSession.TryObserveScene` -> `SceneObservationProjection.Observe`, default 15, maximum 30), and the tool
 * was mounted as `Type.Object({}, { additionalProperties: false })` - so the agent could not pass an argument the wire
 * accepted, and nothing failed: an argument nobody can pass is a dead argument, and a schema that accepts an argument the
 * wire refuses is a call that cannot succeed. Measured 2026-11-25: `radius` reached the wire and no tool could set it.
 * </p>
 *
 * <p>
 * THE POPULATION IS THE PRODUCT'S OWN MOUNT. Every tool `createStardewActionTools` and `createStardewObservationTools`
 * return over registrations built from the artifact, with each tool resolved to the wire it forwards to:
 * </p>
 *
 * <ul>
 *   <li>an action the artifact publishes - its argument schema, plus the two caller fields the dispatch envelope carries
 *       (`requestId`, `idempotencyKey`, required by `ExecutionRequest`);</li>
 *   <li>`observe_scene`, `inspect_world_map`, `find_destination` - their own wire payloads, whose key sets are checked
 *       against the REAL validators rather than restated: every name is fed to `isValidObserveSceneRequest` /
 *       `isValidNavigationReadRequest` with a sample, and a name outside the declared set is fed to the same function and
 *       must be refused;</li>
 *   <li>the tools whose arguments shape a HOST-SIDE projection and never reach a payload (`stardew_observe`'s selection,
 *       `stardew_look_up`'s filters, the local catalogue and search). Those are declared with the reason per row, and a
 *       mounted tool in none of the three groups fails by name - so a new tool has to say which wire it reaches.</li>
 * </ul>
 *
 * <p>
 * BOTH DIRECTIONS ARE ASSERTED, because the two halves are one defect: accepted-but-unvalidated (a call that cannot
 * succeed) and validated-but-unpassable (the dead argument that started this).
 * </p>
 *
 * red-proof: mount `stardew_read_scene` as `Type.Object({}, ...)` again -> the scene route's `radius` has no tool to pass
 *   it, and the gate names the tool and the argument.
 * red-proof: add `cursorRadius: Type.Optional(Type.Integer())` to the scene mount -> the schema accepts a name
 *   `isValidObserveSceneRequest` refuses, and the gate names the argument and the validator.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function repositoryRoot(start: string): string {
  let directory = start;
  for (;;) {
    if (existsSync(join(directory, "integrations", "stardew", "action-development"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`repository_root_not_found:${start}`);
    directory = parent;
  }
}

const SURFACE_PATH = join(
  repositoryRoot(HERE),
  "integrations",
  "stardew",
  "action-development",
  "contracts",
  "generated",
  "action-surface.v1.json",
);

/** The two fields the dispatch envelope carries beside the action's own arguments. */
const CALLER_ENVELOPE_FIELDS = Object.freeze(["requestId", "idempotencyKey"]);

/**
 * A route whose payload is not an action descriptor: the name, the sample the real validator is fed, and the validator.
 *
 * `sample` is a value the payload accepts, so a name that the validator refuses is a name the tool may not accept either.
 */
// Keyed by the TOOL's own action id, which is not the wire action id where the two differ: `stardew_read_scene` was
// renamed from `stardew_observe_scene` and its wire action is still `observe_scene`.
const PAYLOAD_ROUTES: Readonly<
  Record<string, Readonly<{ wireAction: string; names: readonly string[]; sample: Readonly<Record<string, string>> }>>
> = Object.freeze({
  read_scene: { wireAction: "observe_scene", names: ["radius"], sample: { radius: "1" } },
  inspect_world_map: {
    wireAction: "inspect_world_map",
    names: ["nodeRef", "cursor"],
    sample: { nodeRef: "node_ref_sample", cursor: "cursor_sample" },
  },
  find_destination: { wireAction: "find_destination", names: ["query"], sample: { query: "Farm" } },
});

/**
 * The read-only QUERY routes, reconciled against their own frame's validator.
 *
 * A separate table from `PAYLOAD_ROUTES` because these are not navigation reads: `isValidNavigationReadRequest` does not
 * know `player_social_query_request`, so driving them through it would be a test of the wrong validator. Each entry names
 * the payload's own validator, so the two directions are checked here exactly as they are for the navigation routes -
 * every declared name accepted with the sample, a member outside the set refused.
 */
const QUERY_ROUTES: Readonly<
  Record<
    string,
    Readonly<{
      wireAction: string;
      names: readonly string[];
      sample: Readonly<Record<string, string>>;
      accepts: (payload: Readonly<Record<string, unknown>>) => boolean;
    }>
  >
> = Object.freeze({
  inspect_player_npc_relationship: {
    wireAction: "player_social_query_request",
    names: ["npcName"],
    sample: { npcName: "Penny" },
    accepts: (payload) => validatePlayerSocialQueryRequest(payload) === null,
  },
});

/**
 * Tools whose arguments are consumed by a Host-side projection and never cross the wire, each with the reason.
 *
 * They are DECLARED rather than excluded: the gate asserts every mounted tool resolves to one of the three groups, so a
 * new tool whose arguments reach nothing fails until someone writes down what they reach.
 */
const HOST_SIDE_ONLY: ReadonlyMap<string, string> = new Map([
  [
    "observe",
    "`select`/`tiles`/`limit` shape a projection of the snapshot the Host already holds, not a request field",
  ],
  ["look_up", "`subject`/`query`/`since`/`table`/`key` select among content rows the Host answers from a data query"],
  ["search_interactions", "the query is matched against the Host's own adapter table"],
  ["interaction_catalog", "takes no arguments; it lists the Host's adapter table"],
  ["execution_status", "takes no arguments; it reads the Host's own execution state"],
  ["stop_action", "takes no arguments; the STOP frame carries its own envelope"],
  [
    "yield_turn",
    "takes no arguments; it reads the turn's opener on the Host and answers its own name, so nothing reaches a payload",
  ],
]);

type MountedTool = Readonly<{
  name: string;
  // `additionalProperties` is part of the parameter object a tool declares, and it is what says "this call refuses every
  // argument" - the shape `stardew_yield_turn` answers with.
  parameters?: Readonly<{ properties?: Record<string, unknown>; additionalProperties?: unknown }>;
}>;

type SurfaceAction = Readonly<{
  actionId: string;
  identityVersion: number;
  lifecycle: string;
  kind: string;
  effect?: "read" | "write";
  postcondition?: Readonly<{ name?: string }>;
  nativeBinding?: string;
  argumentSchema?: Readonly<Record<string, Readonly<{ type: string; enum?: readonly string[] }>>>;
  label?: string;
  targetKinds?: readonly string[];
}>;

function artifactActions(): readonly SurfaceAction[] {
  const parsed = JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as Readonly<{
    schema?: unknown;
    actions?: readonly SurfaceAction[];
  }>;
  if (parsed.schema !== "gamebuddy-action-descriptors/v1" || !Array.isArray(parsed.actions))
    throw new Error("stardew_action_surface_artifact_invalid_shape");
  return parsed.actions;
}

function argumentsByAction(published: readonly SurfaceAction[]): ReadonlyMap<string, readonly string[]> {
  return new Map(published.map((action) => [action.actionId, Object.keys(action.argumentSchema ?? {})]));
}

const SCOPE: Scope = Object.freeze({
  integrationId: "stardew",
  saveId: "save_tool_arguments",
  worldId: "world_tool_arguments",
  playerId: "player_tool_arguments",
  companionId: "companion_tool_arguments",
});

function mountedTools(published: readonly SurfaceAction[]): readonly MountedTool[] {
  // The registrations are the artifact's own actions projected into the hello_ack shape: a descriptor that omits the
  // effect or the postcondition is one the mount loop refuses (`isModDescriptorComplete`), and a gate whose population
  // stopped at the hand-written mounts would not be measuring the descriptor-derived ones at all.
  const registrations: readonly ActionRegistration[] = published.map(
    (action): ActionRegistration =>
      Object.freeze({
        actionId: action.actionId,
        familyId: action.actionId,
        identityVersion: action.identityVersion,
        lifecycle: action.lifecycle as ActionRegistration["lifecycle"],
        kind: action.kind as ActionRegistration["kind"],
        descriptor: Object.freeze({
          arguments: Object.entries(action.argumentSchema ?? {}).map(([name, schema]) =>
            Object.freeze({
              name,
              type: schema.type,
              ...(schema.enum === undefined ? {} : { enum: schema.enum }),
            }),
          ),
          ...(action.effect === undefined ? {} : { effect: action.effect }),
          ...(action.postcondition?.name === undefined ? {} : { postcondition: { name: action.postcondition.name } }),
          ...(action.nativeBinding === undefined ? {} : { nativeBinding: action.nativeBinding }),
          ...(action.label === undefined ? {} : { label: action.label }),
          ...(action.targetKinds === undefined ? {} : { targetKinds: action.targetKinds }),
        }),
      }),
  );
  const capabilities = registrations.map((registration) => registration.actionId);
  const snapshot: Snapshot = {
    revision: 1,
    location: "Farm",
    tile: { x: 10, y: 15 },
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
  };
  const state = {
    connected: true,
    sessionId: "session_tool_arguments",
    capabilities,
    catalogRevision: 1,
    enabledActionIds: capabilities,
    snapshot,
    latestReceipt: null,
    latestReasonCode: null,
    catalogRegistrations: registrations,
  };
  const integration = {
    scope: SCOPE,
    module: {},
    state,
    async execute() {
      throw new Error("tool_arguments_gate_never_executes");
    },
    async cancel() {
      throw new Error("tool_arguments_gate_never_cancels");
    },
    async observeScene() {
      throw new Error("tool_arguments_gate_never_observes");
    },
    async navigationRead() {
      throw new Error("tool_arguments_gate_never_reads");
    },
  } as unknown as StardewBridgeConnection;
  return [
    ...createStardewActionTools(integration, undefined, () => {
      throw new Error("tool_arguments_gate_never_dispatches");
    }),
    ...createStardewObservationTools(integration),
  ] as unknown as readonly MountedTool[];
}

type ArgumentsReading = Readonly<{
  examined: number;
  byRoute: Readonly<Record<"descriptor" | "payload" | "query" | "host_side" | "no_arguments", number>>;
  findings: readonly string[];
}>;

/** The judgment as one function over the mounted tools, so the falsifier can drive it on purpose. */
function argumentsReading(
  tools: readonly MountedTool[],
  argumentsByAction: ReadonlyMap<string, readonly string[]>,
  hostSideOnly: ReadonlyMap<string, string> = HOST_SIDE_ONLY,
): ArgumentsReading {
  const findings: string[] = [];
  const byRoute = { descriptor: 0, payload: 0, query: 0, host_side: 0, no_arguments: 0 };
  const mountedActionIds = new Set<string>();
  for (const tool of tools) {
    if (!tool.name.startsWith("stardew_")) continue;
    const actionId = tool.name.slice("stardew_".length);
    mountedActionIds.add(actionId);
    const accepted = Object.keys(tool.parameters?.properties ?? {});
    const payloadRoute = PAYLOAD_ROUTES[actionId];
    if (payloadRoute !== undefined) {
      byRoute.payload += 1;
      const wire = new Set(payloadRoute.names);
      for (const name of accepted)
        if (!wire.has(name))
          findings.push(
            `${tool.name}: accepts \`${name}\`, which the ${payloadRoute.wireAction} payload does not carry - the call ` +
              `this schema admits cannot succeed`,
          );
      for (const name of wire)
        if (!accepted.includes(name))
          findings.push(
            `${tool.name}: the ${payloadRoute.wireAction} payload validates \`${name}\` and no mounted tool can pass it ` +
              `- a dead argument`,
          );
      continue;
    }
    const declared = argumentsByAction.get(actionId);
    if (declared !== undefined) {
      byRoute.descriptor += 1;
      const wire = new Set([...declared, ...CALLER_ENVELOPE_FIELDS]);
      for (const name of accepted)
        if (!wire.has(name))
          findings.push(
            `${tool.name}: accepts \`${name}\`, which is neither a declared argument of \`${actionId}\` nor a caller ` +
              `envelope field - the Mod would refuse the dispatch`,
          );
      for (const name of declared)
        if (!accepted.includes(name))
          findings.push(
            `${tool.name}: \`${actionId}\` declares \`${name}\` and the tool cannot pass it - a dead argument`,
          );
      continue;
    }
    const reason = hostSideOnly.get(actionId);
    if (reason !== undefined) {
      byRoute.host_side += 1;
      if (reason.trim().length === 0)
        findings.push(`${tool.name}: declared host-side with no reason for why its arguments reach no wire`);
      continue;
    }
    // A READ-ONLY QUERY ROUTE: its arguments reach a wire frame rather than an action descriptor, and the frame's own
    // payload admits exactly the names this table declares.
    const queryRoute = QUERY_ROUTES[actionId];
    if (queryRoute !== undefined) {
      byRoute.query += 1;
      const wire = new Set(queryRoute.names);
      for (const name of accepted)
        if (!wire.has(name))
          findings.push(
            `${tool.name}: accepts \`${name}\`, which the ${queryRoute.wireAction} frame does not carry - the call this ` +
              `schema admits cannot succeed`,
          );
      for (const name of wire)
        if (!accepted.includes(name))
          findings.push(
            `${tool.name}: the ${queryRoute.wireAction} frame carries \`${name}\` and no mounted tool can pass it - a ` +
              `dead argument`,
          );
      continue;
    }
    // A TOOL WHOSE ARGUMENTS ARE DECLARED TO BE NONE IS DECLARED, and the declaration is the tool's own parameter object:
    // `Type.Object({}, { additionalProperties: false })` says "this call accepts no argument and refuses every one", which is
    // the whole answer to "what does this tool take". MEASURED 2026-12-08: `stardew_yield_turn` was the one finding left, and
    // it is exactly that shape - a turn-ending tool with zero game side effects and zero arguments. Requiring a descriptor or
    // a payload route for it would have demanded a wire declaration for a call that never reaches the wire.
    //
    // It is checked LAST and counted, not skipped: a tool that grows an argument falls out of this branch by construction, and
    // the reading prints how many are in it.
    if (accepted.length === 0 && tool.parameters?.additionalProperties === false) {
      byRoute.no_arguments += 1;
      continue;
    }
    findings.push(
      `${tool.name}: reaches neither a published action descriptor nor a declared payload route nor a host-side ` +
        `projection, so nothing says what its arguments reach`,
    );
  }
  for (const actionId of hostSideOnly.keys())
    if (!mountedActionIds.has(actionId))
      findings.push(
        `\`${actionId}\` is declared host-side and no mounted tool answers to it - a declaration that outlived its tool`,
      );
  return Object.freeze({ examined: tools.length, byRoute: Object.freeze(byRoute), findings: Object.freeze(findings) });
}

function summaryLine(reading: ArgumentsReading): string {
  return (
    `tools examined ${String(reading.examined)} · descriptor route ${String(reading.byRoute.descriptor)} · ` +
    `payload route ${String(reading.byRoute.payload)} · query route ${String(reading.byRoute.query)} · ` +
    `host-side ${String(reading.byRoute.host_side)} · ` +
    `declares no arguments ${String(reading.byRoute.no_arguments)} · ` +
    `findings ${String(reading.findings.length)}`
  );
}

test("a_tool_argument_is_a_wire_argument: every accepted argument reaches its wire, and every wire argument is accepted", (t) => {
  const published = artifactActions();
  const tools = mountedTools(published);
  const declaredArguments = argumentsByAction(published);
  const reading = argumentsReading(tools, declaredArguments);

  t.diagnostic(summaryLine(reading));

  assert.ok(tools.length > 100, `blocked: the product mounted only ${String(tools.length)} tools`);
  assert.ok(
    reading.byRoute.descriptor > 50,
    `blocked: only ${String(reading.byRoute.descriptor)} tools reached a descriptor`,
  );
  assert.ok(
    reading.byRoute.payload >= 3,
    `blocked: only ${String(reading.byRoute.payload)} payload routes were resolved`,
  );
  assert.deepEqual(reading.findings, [], reading.findings.join("\n"));

  const scene = tools.find((tool) => tool.name === "stardew_read_scene");
  assert.ok(scene !== undefined, "blocked: stardew_read_scene is not mounted at all");
  assert.deepEqual(
    Object.keys(scene.parameters?.properties ?? {}),
    [...PAYLOAD_ROUTES.read_scene!.names],
    "stardew_read_scene's schema must accept exactly the arguments its payload validates, or the radius the wire " +
      "carries is an argument nobody can pass",
  );
  t.diagnostic(`stardew_read_scene accepts: ${Object.keys(scene.parameters?.properties ?? {}).join(", ")}`);
});

test("a_tool_argument_is_a_wire_argument: the payload key sets are the validators' own", (t) => {
  // The route table is a declaration, so each entry is CHECKED against the real validator rather than believed: every
  // declared name is accepted with a sample, and a name outside the set is refused. A wire that grows or loses a member
  // fails here by name instead of leaving the table quietly wrong.
  const observeScene = isValidObserveSceneRequest as typeof ObserveSceneValidator;
  const navigationRead = isValidNavigationReadRequest as typeof NavigationReadValidator;

  const sceneAccepts = (payload: Readonly<Record<string, unknown>>): boolean => observeScene(payload);
  const sceneSamples: readonly Readonly<Record<string, unknown>>[] = [
    {},
    { radius: 0 },
    { radius: 30 },
    { radius: 15 },
  ];
  for (const payload of sceneSamples)
    assert.equal(
      sceneAccepts(payload),
      true,
      `observe_scene refuses ${JSON.stringify(payload)}, which the route table declares admissible`,
    );
  for (const payload of [{ radius: 31 }, { radius: -1 }, { radius: 1.5 }, { radius: "5" }, { notDeclared: 1 }])
    assert.equal(
      sceneAccepts(payload),
      false,
      `observe_scene accepts ${JSON.stringify(payload)}: the mount's bound is no longer the wire's`,
    );

  for (const route of Object.values(PAYLOAD_ROUTES)) {
    if (route.wireAction === "observe_scene") continue;
    for (const name of route.names)
      assert.equal(
        navigationRead({ operation: route.wireAction, args: { [name]: route.sample[name] } }),
        true,
        `${route.wireAction} refuses its own \`${name}\`, which the route table declares admissible`,
      );
    assert.equal(
      navigationRead({ operation: route.wireAction, args: { notDeclared: route.sample.query ?? "Farm" } }),
      false,
      `${route.wireAction} accepts a member the route table does not declare`,
    );
  }
  for (const route of Object.values(QUERY_ROUTES)) {
    for (const name of route.names)
      assert.equal(
        route.accepts({ [name]: route.sample[name] }),
        true,
        `${route.wireAction} refuses its own \`${name}\`, which the route table declares admissible`,
      );
    assert.equal(
      route.accepts({ notDeclared: "Penny" }),
      false,
      `${route.wireAction} accepts a member the route table does not declare`,
    );
    assert.equal(route.accepts({}), true, `${route.wireAction} refuses its empty form, which is the overview question`);
  }
  t.diagnostic(
    `validators checked: observe_scene radius 0..30 accepted, outside refused · ` +
      `${Object.values(PAYLOAD_ROUTES)
        .map((route) => route.wireAction)
        .filter((actionId) => actionId !== "observe_scene")
        .join(", ")}: each declared name accepted, an undeclared one refused · ` +
      `${Object.values(QUERY_ROUTES)
        .map((route) => route.wireAction)
        .join(", ")}: same, against the query frame's own validator`,
  );
});

test("a_tool_argument_is_a_wire_argument: falsifier — a mounted radius nobody can pass, an argument the wire refuses", () => {
  const published = artifactActions();
  const tools = mountedTools(published);
  const declaredArguments = argumentsByAction(published);
  const control = argumentsReading(tools, declaredArguments);
  assert.deepEqual(control.findings, [], summaryLine(control));

  // The defect this gate exists for: the scene mount with an empty schema.
  const emptied = tools.map((tool) =>
    tool.name === "stardew_read_scene" ? { name: tool.name, parameters: { properties: {} } } : tool,
  );
  const emptiedReading = argumentsReading(emptied, declaredArguments);
  assert.equal(emptiedReading.findings.length, 1, emptiedReading.findings.join("\n"));
  assert.match(emptiedReading.findings[0] ?? "", /payload validates `radius` and no mounted tool can pass it/u);

  // The other half: a schema accepting a name the payload does not carry.
  const overreaching = tools.map((tool) =>
    tool.name === "stardew_read_scene"
      ? { name: tool.name, parameters: { properties: { radius: {}, cursorRadius: {} } } }
      : tool,
  );
  const overreachingReading = argumentsReading(overreaching, declaredArguments);
  assert.equal(overreachingReading.findings.length, 1, overreachingReading.findings.join("\n"));
  assert.match(
    overreachingReading.findings[0] ?? "",
    /accepts `cursorRadius`, which the observe_scene payload does not carry/u,
  );

  // A tool that declares what it reaches nowhere.
  const undeclared = tools.map((tool) =>
    tool.name === "stardew_observe" ? { name: tool.name, parameters: { properties: { select: {} } } } : tool,
  );
  const withoutReason = new Map(HOST_SIDE_ONLY);
  withoutReason.delete("observe");
  const undeclaredReading = argumentsReading(undeclared, declaredArguments, withoutReason);
  assert.equal(undeclaredReading.findings.length, 1, undeclaredReading.findings.join("\n"));
  assert.match(undeclaredReading.findings[0] ?? "", /stardew_observe: reaches neither a published action descriptor/u);

  // A host-side row that outlived its tool.
  const stale = new Map(HOST_SIDE_ONLY);
  stale.set("a_tool_that_was_deleted", "nothing mounts it any more");
  const staleReading = argumentsReading(tools, declaredArguments, stale);
  assert.equal(staleReading.findings.length, 1, staleReading.findings.join("\n"));
  assert.match(staleReading.findings[0] ?? "", /declared host-side and no mounted tool answers to it/u);
});
