import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  ACTION_SOURCE_PROJECTION_GAME_ID,
  ACTION_SOURCE_PROJECTION_PRODUCER_DIRECTORY,
  ACTION_SOURCE_PROJECTION_SCHEMA,
  ACTION_SOURCE_SNAPSHOT_RELATIVE_PATH,
  deriveActionSourceProjection,
  loadSources,
  serializeActionSourceProjection,
} from "../src/action-source-projection-producer.mjs";

const repositoryRoot = path.resolve(ACTION_SOURCE_PROJECTION_PRODUCER_DIRECTORY, "../../../..");
const artifactPath = path.join(repositoryRoot, ACTION_SOURCE_SNAPSHOT_RELATIVE_PATH);

// The mutation probes re-derive from the real current sources with a single
// in-memory drift injected per probe. The producer must fail closed with the
// exact category-specific code, or (for partition facts) must repartition the
// projection observably. Nothing here writes to any source file.
const sources = await loadSources(repositoryRoot);
const artifactText = await readFile(artifactPath, "utf8");

function expectRejection(callback, code) {
  assert.throws(
    callback,
    (error) => error instanceof Error && error.message === `stardew_action_source_projection_${code}`,
    `expected fail-closed code stardew_action_source_projection_${code}`,
  );
}

function deriveWith(overrides) {
  return deriveActionSourceProjection({ ...sources, ...overrides });
}

/**
 * A population finding names the action AND prints the census it came from, so "one action broke" cannot be read as "the
 * suite has one action". The count after `missing` is the population that failed, and it is what makes the message honest.
 */
function expectRejectionNaming(callback, finding, missing) {
  assert.throws(
    callback,
    (error) =>
      error instanceof Error
      && error.message.startsWith(`stardew_action_source_projection_${finding} · actions examined `)
      && new RegExp(`· shares the harness \\d+ · missing ${missing} \\(gate route contract: \\d+\\)$`, "u").test(
        error.message,
      ),
    `expected a finding naming ${finding} with a census`,
  );
}

test("in-process derivation from the actual sources binds to the checked artifact", () => {
  const derived = deriveWith({});
  assert.equal(serializeActionSourceProjection(derived), artifactText);
  assert.equal(serializeActionSourceProjection(deriveWith({})), artifactText, "derivation must be idempotent");

  const artifact = JSON.parse(artifactText);
  assert.equal(artifact.schema, ACTION_SOURCE_PROJECTION_SCHEMA);
  assert.equal(artifact.gameId, ACTION_SOURCE_PROJECTION_GAME_ID);
  assert.equal(artifact.developmentOnly, true);
  assert.equal(artifact.sources.length, 11);
  assert.deepEqual(artifact.absentRoutes, [
    "adoption",
    "dual_read",
    "fallback",
    "legacy",
    "migration",
    "read_repair",
    "withdrawn",
  ]);
});

test("Host route drift restricts the executable intersection without widening it", () => {
  const registry = sources.host_registry;
  const gameTools = sources.host_game_tools;

  // The anchor tolerates the formatter's line breaking: this call is written on one line while it
  // fits and broken across lines when it does not, and a mutation test must key on the CALL, not
  // on how wide the sheet decided it was. The guard below still fails loudly if nothing matched.
  const adapterAdrift = registry.replace(/actionAdapter\(\s*"equip_tool",/u, (match) =>
    match.replace('"equip_tool",', '"equip_tool_x",'),
  );
  assert.notEqual(adapterAdrift, registry, "adapter anchor must match");
  const adapterProjection = deriveWith({ host_registry: adapterAdrift });
  assert.ok(!adapterProjection.mod.executableActionIds.includes("equip_tool"));
  assert.ok(!adapterProjection.mod.executableActionIds.includes("equip_tool_x"));

  const toolNameAdrift = registry.replace(
    'equip_tool: "stardew_equip_tool",',
    'equip_tool: "stardew_equip_tool_x",',
  );
  assert.notEqual(toolNameAdrift, registry, "tool name anchor must match");
  expectRejection(() => deriveWith({ host_registry: toolNameAdrift }), "tool_name_identity_drift:equip_tool");

  const routeIdentityAdrift = gameTools.replace('action: "equip_tool",', 'action: "equip_tool_x",');
  assert.notEqual(routeIdentityAdrift, gameTools, "tool route action anchor must match");
  expectRejection(() => deriveWith({ host_game_tools: routeIdentityAdrift }), "tool_route_identity_drift:equip_tool");

  // Constant mount (36608fa): a tool is a makeGameActionTool block, not an
  // if (isVisible("x")) guard, so the removal mutation drops the block itself.
  const routeStart = gameTools.indexOf("      name: STARDEW_ACTION_TOOL_NAMES.equip_tool,");
  const routeBlockStart = gameTools.lastIndexOf("tools.push(", routeStart);
  // The closing anchor is the MOUNT's own closer, not the inner call's: the block is `tools.push(` / `makeGameActionTool({ … }),` /
  // `);`, so cutting at the inner `}),` leaves an unterminated `tools.push(` and the reader then sees no routes at all (measured
  // 2026-12-08: `stardew_action_source_projection_tool_routes_empty`). Keyed on the call, not on the sheet's indentation.
  const routeBlockEnd = gameTools.indexOf("\n  );", routeStart);
  assert.ok(
    routeStart >= 0 && routeBlockStart >= 0 && routeBlockEnd > routeStart,
    "equip_tool route block anchor must match",
  );
  const removedLength = "\n  );".length;
  const routeRemoved =
    gameTools.slice(0, routeBlockStart) + gameTools.slice(routeBlockEnd + removedLength);
  const routeProjection = deriveWith({ host_game_tools: routeRemoved });
  assert.ok(!routeProjection.mod.executableActionIds.includes("equip_tool"));
});

test("protocol/schema drift restricts the executable intersection", () => {
  const protocol = sources.host_protocol;

  const requestValidatorAdrift = protocol.replace(/^ {2}equip_tool: \[.*$/mu, "  equip_tool_x: [");
  assert.notEqual(requestValidatorAdrift, protocol, "request declaration anchor must match");
  const requestProjection = deriveWith({ host_protocol: requestValidatorAdrift });
  assert.ok(!requestProjection.mod.executableActionIds.includes("equip_tool"));

  // The envelope's admitted set is the declaration's own keys (777bc797), so the probes break that construction rather
  // than a `value.action === "…"` comparison that no longer exists in `validateExecutionRequestEnvelope`.
  const emptyActionSet = protocol.replace(
    "const EXECUTION_ACTIONS: ReadonlySet<string> = new Set(Object.keys(EXECUTION_REQUEST_ARGUMENT_RULES));",
    "const EXECUTION_ACTIONS: ReadonlySet<string> = new Set<string>([]);",
  );
  assert.notEqual(emptyActionSet, protocol, "envelope action set anchor must match");
  expectRejection(
    () => deriveWith({ host_protocol: emptyActionSet }),
    "execution_request_envelope_action_set_not_declaration_derived",
  );

  const unknownActionRefusalRemoved = protocol.replace(
    '  if (!isExecutionAction(value.action)) return "unknown_action";\n',
    "",
  );
  assert.notEqual(unknownActionRefusalRemoved, protocol, "unknown_action anchor must match");
  expectRejection(
    () => deriveWith({ host_protocol: unknownActionRefusalRemoved }),
    "execution_request_envelope_not_declaration_derived",
  );

  const unionMemberRemoved = protocol.replace('    | "equip_tool"\n', "");
  assert.notEqual(unionMemberRemoved, protocol, "execution request union anchor must match");
  const unionProjection = deriveWith({ host_protocol: unionMemberRemoved });
  assert.ok(!unionProjection.mod.executableActionIds.includes("equip_tool"));

  const messageTypeRemoved = protocol.replace('  "hello",\n', "");
  assert.notEqual(messageTypeRemoved, protocol, "bridge message type anchor must match");
  const messageProjection = deriveWith({ host_protocol: messageTypeRemoved });
  assert.ok(messageProjection.mod.executableActionIds.includes("equip_tool"));

  const withoutExecutionAction = JSON.parse(sources.protocol_schema);
  withoutExecutionAction["$defs"].executionRequest.properties.action.enum =
    withoutExecutionAction["$defs"].executionRequest.properties.action.enum.filter((actionId) => actionId !== "equip_tool");
  const schemaProjection = deriveWith({ protocol_schema: JSON.stringify(withoutExecutionAction) });
  assert.ok(!schemaProjection.mod.executableActionIds.includes("equip_tool"));

  const withoutMessageType = JSON.parse(sources.protocol_schema);
  withoutMessageType.properties.type.enum = withoutMessageType.properties.type.enum.filter((type) => type !== "hello");
  expectRejection(() => deriveWith({ protocol_schema: JSON.stringify(withoutMessageType) }), "schema_message_type_union_mismatch");

  const withoutSemanticKind = JSON.parse(sources.protocol_schema);
  withoutSemanticKind["$defs"].semanticEvent.properties.kind.enum =
    withoutSemanticKind["$defs"].semanticEvent.properties.kind.enum.filter((kind) => kind !== "stop_all");
  expectRejection(() => deriveWith({ protocol_schema: JSON.stringify(withoutSemanticKind) }), "schema_semantic_event_union_mismatch");
});

test("gate metadata does not suppress Host-supported executable actions", () => {
  const withoutEquipGate = sources.gate_descriptors.replace(
    '  gate("equip_tool", 1, "run-stardew-native-local-player-equip-tool-smoke.mjs", "tool_equipped"),\n',
    "",
  );
  assert.notEqual(withoutEquipGate, sources.gate_descriptors, "equip_tool gate anchor must match");
  const projection = deriveWith({ gate_descriptors: withoutEquipGate });
  assert.ok(projection.mod.executableActionIds.includes("equip_tool"));
});

test("runner and fixture parity drift is rejected from mutated actual sources", () => {
  const descriptor = sources.gate_descriptors;
  const runnerSources = JSON.parse(sources.runner_sources);

  const fixtureDrift = descriptor.replace("native_till_soil_v1", "native_till_soil_v2");
  assert.notEqual(fixtureDrift, descriptor, "fixture scenario anchor must match");
  const fixtureProjection = deriveWith({ gate_descriptors: fixtureDrift });
  assert.equal(
    fixtureProjection.runnerFixtureParity.actions.find((entry) => entry.actionId === "till_soil").fixtureScenario,
    "native_till_soil_v2",
  );
  assert.notEqual(serializeActionSourceProjection(fixtureProjection), artifactText);

  const missingRunner = structuredClone(runnerSources);
  delete missingRunner.files["run-stardew-native-local-player-equip-tool-smoke.mjs"];
  expectRejectionNaming(
    () => deriveWith({ runner_sources: JSON.stringify(missingRunner) }),
    "a_runner_missing:equip_tool",
    1,
  );

  const wrongImport = structuredClone(runnerSources);
  wrongImport.files["run-stardew-native-local-player-equip-tool-smoke.mjs"] = wrongImport.files[
    "run-stardew-native-local-player-equip-tool-smoke.mjs"
  ].replace("./lib/stardew-native-smoke-harness-v1.mjs", "./lib/wrong-harness.mjs");
  assert.notEqual(
    wrongImport.files["run-stardew-native-local-player-equip-tool-smoke.mjs"],
    runnerSources.files["run-stardew-native-local-player-equip-tool-smoke.mjs"],
    "harness import anchor must match",
  );
  expectRejectionNaming(
    () => deriveWith({ runner_sources: JSON.stringify(wrongImport) }),
    "a_runner_shares_the_harness:equip_tool",
    1,
  );

  // The regression that stopped `prelive` at L0 (2026-11-21): ten runners drive the harness through the shared layer
  // (`lib/native-local-runner-scaffold.mjs`, whose own imports include `lib/native-local-runner-primitives.mjs`), so the
  // shared layer's harness edge IS their edge. The expectation is derived from the same source map - the runners that do
  // not name the harness themselves - rather than from a list of the ten, which would go stale on the next migration.
  const scaffolded = structuredClone(runnerSources);
  for (const [modulePath, moduleSource] of Object.entries(scaffolded.shared)) {
    scaffolded.shared[modulePath] = moduleSource.replaceAll(
      '"./stardew-native-smoke-harness-v1.mjs"',
      '"./a-harness-nobody-imports.mjs"',
    );
  }
  const sharedLayerOnlyRunners = new Set(
    Object.entries(runnerSources.files)
      .filter(([, source]) => !source.includes('"./lib/stardew-native-smoke-harness-v1.mjs"'))
      .map(([runner]) => runner),
  );
  const expectedNames = deriveWith({}).runnerFixtureParity.actions
    .filter((action) => action.runner !== null && sharedLayerOnlyRunners.has(action.runner))
    .map((action) => action.actionId);
  assert.ok(expectedNames.length > 0, "some declared action must reach the harness only through the shared layer");
  assert.throws(
    () => deriveWith({ runner_sources: JSON.stringify(scaffolded) }),
    (error) =>
      error instanceof Error
      && expectedNames.every((actionId) => error.message.includes(`a_runner_shares_the_harness:${actionId}`))
      && (error.message.match(/a_runner_shares_the_harness:/gu) ?? []).length === expectedNames.length
      && new RegExp(`· missing ${expectedNames.length} \\(gate route contract: \\d+\\)$`, "u").test(error.message),
    `the shared layer's harness edge is the runners' edge (${expectedNames.join(",")})`,
  );

  const legacyRoute = structuredClone(runnerSources);
  legacyRoute.files["run-stardew-native-local-player-equip-tool-smoke.mjs"] += "\n// host-production-module\n";
  expectRejection(
    () => deriveWith({ runner_sources: JSON.stringify(legacyRoute) }),
    "runner_legacy_host_route_present:equip_tool",
  );

  const obsoleteRoute = structuredClone(runnerSources);
  obsoleteRoute.entries.push("run-stardew-equip-tool-smoke.mjs");
  expectRejection(
    () => deriveWith({ runner_sources: JSON.stringify(obsoleteRoute) }),
    "obsolete_runner_present:run-stardew-equip-tool-smoke.mjs",
  );
});

test("TryExecute/TryRoute guard-order drift is rejected from mutated Mod sources", () => {
  const bridgeSession = sources.mod_bridge_session;
  const router = sources.mod_router;

  const ownerThreadLine =
    '        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }';
  const capabilityLine =
    '        if (!this.capabilityPublicationProvider().CapabilitySet.AllowsExecutionAction(request.Action)) { reasonCode = "action_not_available"; return false; }';
  const swappedTryExecute = bridgeSession.replace(
    `${ownerThreadLine}\n${capabilityLine}`,
    `${capabilityLine}\n${ownerThreadLine}`,
  );
  assert.notEqual(swappedTryExecute, bridgeSession, "TryExecute swap anchor must match");
  expectRejection(() => deriveWith({ mod_bridge_session: swappedTryExecute }), "source_marker_order_invalid");

  const capabilityRemoved = bridgeSession.replace(`${capabilityLine}\n`, "");
  assert.notEqual(capabilityRemoved, bridgeSession, "TryExecute removal anchor must match");
  expectRejection(() => deriveWith({ mod_bridge_session: capabilityRemoved }), "source_marker_missing");

  const replayLookupLine =
    "        if (ledger.TryGetExistingReceipt(request.RequestId, out LocalExecutionReceipt existing))";
  const handlerLookupLine =
    "        if (!this.handlers.TryGetValue(request.Action, out IFarmhandActionHandler? handler))";
  const swappedTryRoute = router
    .replace(replayLookupLine, "        if (STARDew_REPLAY_LOOKUP_PLACEHOLDER)")
    .replace(handlerLookupLine, replayLookupLine)
    .replace("        if (STARDew_REPLAY_LOOKUP_PLACEHOLDER)", handlerLookupLine);
  assert.notEqual(swappedTryRoute, router, "TryRoute swap anchor must match");
  expectRejection(() => deriveWith({ mod_router: swappedTryRoute }), "source_marker_order_invalid");

  const readonlyGuardLine =
    "        if (registration.Kind != FarmhandOperationKind.Execution || registration.HandlerGroup is null)";
  const readonlyGuardRemoved = router.replace(`${readonlyGuardLine}\n`, "");
  assert.notEqual(readonlyGuardRemoved, router, "read-only registration guard anchor must match");
  expectRejection(
    () => deriveWith({ mod_router: readonlyGuardRemoved }),
    "router_readonly_registration_guard_missing",
  );

  const duplicateGuardLine = "        if (!this.handlers.TryAdd(registration.ActionId, handler))";
  const duplicateGuardRemoved = router.replace(`${duplicateGuardLine}\n`, "");
  assert.notEqual(duplicateGuardRemoved, router, "duplicate handler guard anchor must match");
  expectRejection(
    () => deriveWith({ mod_router: duplicateGuardRemoved }),
    "router_duplicate_handler_guard_missing",
  );
});

test("handler ownership is read from the published catalog artifact, never from handler source text", () => {
  const groups = JSON.parse(sources.canonical_handler_groups);

  // The reader used to match `"<actionId>" =>` in `Handlers/*.cs`. A family respelled as a dictionary entry (or moved)
  // simply vanished from the projection: the population shrank and every assertion around it still passed. A family
  // that loses its actions is now refused by name instead.
  const emptied = structuredClone(groups);
  emptied.actions = emptied.actions.filter((row) => row.handlerGroup !== "resource_tools");
  expectRejection(
    () => deriveWith({ canonical_handler_groups: JSON.stringify(emptied) }),
    "handler_group_empty:ResourceTools",
  );

  // A single action leaving its family is observable rather than silent. The expected population is derived from the
  // artifact's own rows, not pinned: a magic count here fails the next time a family gains an action, which is a change
  // this test has no opinion about.
  const dropped = structuredClone(groups);
  dropped.actions = dropped.actions.filter((row) => row.actionId !== "chop_tree");
  const projection = deriveWith({ canonical_handler_groups: JSON.stringify(dropped) });
  assert.equal(
    projection.nativeOwnership.ResourceTools.length,
    groups.actions.filter((row) => row.handlerGroup === "resource_tools").length - 1,
  );
  assert.ok(!projection.nativeOwnership.ResourceTools.includes("chop_tree"));

  // A row that is not an action identity is refused rather than skipped.
  const malformed = structuredClone(groups);
  malformed.actions[0].handlerGroup = 7;
  expectRejection(
    () => deriveWith({ canonical_handler_groups: JSON.stringify(malformed) }),
    "handler_groups_row_invalid",
  );

  // Ownership stays integrity evidence: a family may not claim an action the catalog does not dispatch. The row is
  // injected for the read-only registration `observe_scene`, which the catalog answers from the snapshot path.
  const readOnlyClaimed = structuredClone(groups);
  readOnlyClaimed.actions.push({ actionId: "observe_scene", handlerGroup: "farming" });
  expectRejection(
    () => deriveWith({ canonical_handler_groups: JSON.stringify(readOnlyClaimed) }),
    "native_handler_non_execution_action:observe_scene",
  );

  const canonical = JSON.parse(sources.canonical_action_surface);
  canonical.actions[1].resourceTemplate.claims = [];
  const withoutClaims = deriveWith({ canonical_action_surface: JSON.stringify(canonical) });
  assert.ok(!withoutClaims.mod.executableActionIds.includes("equip_tool"));
});

test("obsolete-route absence drift is rejected from mutated canonical descriptor source", () => {
  const canonical = JSON.parse(sources.canonical_action_surface);
  canonical.actions[1].effect = "legacy_route";
  expectRejection(() => deriveWith({ canonical_action_surface: JSON.stringify(canonical) }), "obsolete_route_present:legacy");
});

test("every actual-source-derived category is observable as checked-artifact drift", () => {
  const artifact = JSON.parse(artifactText);
  const mutate = (transform) => {
    const changed = structuredClone(artifact);
    transform(changed);
    return changed;
  };
  const drifted = [
    mutate((changed) => { changed.host.adapterActionIds = [...changed.host.adapterActionIds, "extra_adapter"]; }),
    mutate((changed) => { changed.host.toolRouteActionIds = changed.host.toolRouteActionIds.slice(1); }),
    mutate((changed) => { changed.host.bridgeMessageTypes = changed.host.bridgeMessageTypes.slice(1); }),
    mutate((changed) => { changed.protocol.schemaExecutionActionIds = changed.protocol.schemaExecutionActionIds.slice(1); }),
    mutate((changed) => { changed.protocol.schemaSemanticEventKinds = changed.protocol.schemaSemanticEventKinds.slice(1); }),
    mutate((changed) => { changed.router.tryExecuteGuardOrder = [...changed.router.tryExecuteGuardOrder].reverse(); }),
    mutate((changed) => { changed.router.tryRouteGuardOrder = [...changed.router.tryRouteGuardOrder].reverse(); }),
    mutate((changed) => { changed.nativeOwnership.Movement = changed.nativeOwnership.Movement.slice(1); }),
    mutate((changed) => { changed.runnerFixtureParity.actions[0].runner = "wrong-runner.mjs"; }),
    mutate((changed) => { changed.runnerFixtureParity.actions[4].fixtureScenario = "native_till_soil_v2"; }),
    mutate((changed) => { changed.guardOrder = [...changed.guardOrder].reverse(); }),
    mutate((changed) => { changed.mod.registrations[1].handlerGroup = "Movement"; }),
    mutate((changed) => { changed.absentRoutes = ["legacy"]; }),
  ];
  drifted.forEach((candidate, index) => {
    assert.notDeepEqual(candidate, artifact, `drift case ${index} must differ from the checked artifact`);
  });
});