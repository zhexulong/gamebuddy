import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  loadSmokeContractFile,
  readActionSurface,
  readProtocolControls,
  SMOKE_CONTRACT_SCHEMA,
  validateSmokeContract,
} from "./lib/stardew-action-smoke-contract.mjs";
import {
  runContractPrerequisites,
  SIT_ON_SEAT_SELECTION,
  WALK_ADJACENT_TO_WARP_SELECTION,
} from "./lib/stardew-contract-prerequisites.mjs";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { runActionSlice, runProgramActionSlice } from "./run-native-action-slice.mjs";

/**
 * THE PREREQUISITE PRELUDE, DRIVEN THROUGH REAL PRODUCTION FRAMES OVER A FAKE SESSION.
 *
 * The fixture worlds for the multi-step/travel contract-route actions start the actor in the FarmHouse while their
 * target families live on the Farm. A `travel_to_farm` prerequisite must dispatch the same production frames the
 * hand-written preludes did (`move_to_tile` adjacent to the Farm warp, then `enter_exit`) through `executeFresh`,
 * read a fresh actionable Farm observation, and only then let discovery/row bindings run. These tests use a fake
 * bridge session - the boundary this tree does not own - and assert the request sequence, the post-travel
 * observation the judged request was bound to, and the named refusals.
 */
function prerequisiteDirectContract() {
  return validateSmokeContract(
    {
      schema: SMOKE_CONTRACT_SCHEMA,
      action: "till_soil",
      expectedReasonCode: "soil_tilled",
      prerequisites: [{ kind: "travel_to_farm" }],
      discovery: { cardinality: "at_least_one", select: "first", requiredFields: ["x", "y"] },
      args: { x: "$target.x", y: "$target.y", charge: 0 },
    },
    { surface: readActionSurface(), protocolControls: readProtocolControls() },
  );
}

function makeTravelWorld({
  capabilities = ["cancel_active_execution", "inspect_self", "move_to_tile", "enter_exit", "till_soil"],
  includeWarp = true,
  alreadyOnFarm = false,
} = {}) {
  const receipts = [];
  const requests = [];
  const farmHouse = {
    revision: 1,
    location: "FarmHouse",
    tile: { x: 5, y: 10 },
    actionable: true,
    activeExecution: null,
    capabilities,
    warps: includeWarp ? [{ targetLocation: "Farm", sourceX: 3, sourceY: 11, targetX: 64, targetY: 15 }] : [],
    soilTiles: [],
  };
  const farm = {
    revision: 3,
    location: "Farm",
    tile: { x: 64, y: 15 },
    actionable: true,
    activeExecution: null,
    capabilities,
    warps: [],
    soilTiles: [{ x: 65, y: 15 }],
  };
  let revision = alreadyOnFarm ? 1 : 3;
  const client = {
    state: {
      sessionId: "prerequisite_direct_test",
      connected: true,
      catalogRegistrations: publishedActionRegistrations(),
      snapshot: alreadyOnFarm ? { ...farm, revision: 1 } : farmHouse,
    },
    observe: async () => client.state.snapshot,
    execute: async (request) => {
      requests.push({ action: request.action, args: request.args });
      const executionId = `${request.action}_exec_${requests.length}`;
      if (request.action === "move_to_tile") {
        revision += 1;
        client.state.snapshot = { ...client.state.snapshot, revision, tile: { x: 3, y: 10 } };
      } else if (request.action === "enter_exit") {
        revision = Math.max(revision + 1, 3);
        client.state.snapshot = { ...farm, revision };
      } else if (request.action === "till_soil") {
        revision += 1;
        client.state.snapshot = { ...client.state.snapshot, revision, soilTiles: [] };
      } else {
        throw new Error(`unexpected action ${request.action}`);
      }
      const accepted = {
        requestId: request.requestId,
        executionId,
        state: "accepted",
        reasonCode: "accepted",
        revision,
      };
      const terminalReason = {
        move_to_tile: "target_reached",
        enter_exit: "enter_exit_completed",
        till_soil: "soil_tilled",
      }[request.action];
      receipts.push({
        requestId: request.requestId,
        executionId,
        actionId: request.action,
        state: "succeeded",
        reasonCode: terminalReason,
        revision,
        evidence: {
          detail:
            request.action === "till_soil"
              ? `location=Farm;target=${request.args.x},${request.args.y};before=none;after=HoeDirt`
              : `requested=${request.args.x},${request.args.y}`,
        },
      });
      return accepted;
    },
  };
  return { client, receipts, requests };
}

test("a direct contract's travel_to_farm prerequisite dispatches production travel frames before binding the Farm target", async () => {
  const world = makeTravelWorld();
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: prerequisiteDirectContract(),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 },
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["move_to_tile", "enter_exit", "till_soil"],
  );
  assert.deepEqual(world.requests[0].args, { x: 3, y: 11 });
  assert.deepEqual(world.requests[1].args, { x: 3, y: 11 });
  assert.deepEqual(
    world.requests[2].args,
    { x: 65, y: 15, charge: 0 },
    "the judged request is bound to the target discovered on the post-travel Farm observation",
  );
  assert.deepEqual(result.target, { x: 65, y: 15 });
  assert.equal(result.trace.filter((entry) => entry.step === "prerequisite_dispatch").length, 2);
  assert.equal(result.trace.findLast((entry) => entry.step === "prerequisite_complete")?.travelled, true);
});

test("a travel_to_farm prerequisite on the Farm dispatches no frame and binds from the fresh observation", async () => {
  const world = makeTravelWorld({ alreadyOnFarm: true });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: prerequisiteDirectContract(),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 },
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["till_soil"],
  );
  assert.equal(result.trace.findLast((entry) => entry.step === "prerequisite_complete")?.travelled, false);
});

test("a prerequisite missing a required travel capability is refused by name before any travel frame", async () => {
  const world = makeTravelWorld({
    capabilities: ["cancel_active_execution", "inspect_self", "move_to_tile", "till_soil"],
  });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: prerequisiteDirectContract(),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 },
  });
  assert.equal(result.state, "blocked");
  assert.equal(
    result.reasonCode,
    "slice_prerequisite_failed:travel_to_farm:native_required_capability_missing:enter_exit",
  );
  assert.equal(world.requests.length, 0, "a capability refusal must not dispatch a travel frame");
});

test("a FarmHouse with no Farm warp is refused by name and dispatches nothing", async () => {
  const world = makeTravelWorld({ includeWarp: false });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: prerequisiteDirectContract(),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 },
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "slice_prerequisite_failed:travel_to_farm:farm_warp_missing");
  assert.equal(world.requests.length, 0);
});

test("the prerequisite engine refuses an unsupported kind by name before observing", async () => {
  await assert.rejects(
    runContractPrerequisites({
      client: {
        observe: async () => {
          throw new Error("must not observe");
        },
      },
      receipts: [],
      contract: { prerequisites: [{ kind: "travel_to_moon" }] },
      snapshot: { revision: 1, location: "Farm", capabilities: [] },
      requestIdPrefix: "probe",
    }),
    /slice_prerequisite_kind_unsupported:travel_to_moon/u,
  );
});

function snapshotBoundContract({ program = false } = {}) {
  return validateSmokeContract(
    {
      schema: SMOKE_CONTRACT_SCHEMA,
      action: "till_soil",
      expectedReasonCode: "soil_tilled",
      program,
      prerequisites: [{ kind: "travel_to_farm" }],
      discovery: { cardinality: "at_least_one", select: "first", requiredFields: ["x", "y"] },
      args: { x: "$snapshot.tile.x", y: "$snapshot.tile.y", charge: 0 },
    },
    { surface: readActionSurface(), protocolControls: readProtocolControls() },
  );
}

test("a direct snapshot-bound argument reads the post-travel observation, not the FarmHouse tile", async () => {
  const world = makeTravelWorld();
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: snapshotBoundContract(),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 },
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["move_to_tile", "enter_exit", "till_soil"],
  );
  assert.deepEqual(world.requests[2].args, { x: 64, y: 15, charge: 0 });
});

test("a program snapshot-bound argument compiles against the post-travel observation", async () => {
  const { farmHouse, farm } = farmTravelSnapshots();
  const harness = makePrerequisiteProgramHarness({
    farmHouse,
    farm,
    programReceipt: { reasonCode: "soil_tilled", detail: "location=Farm;target=64,15;before=none;after=HoeDirt" },
  });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session: harness.session,
    contract: snapshotBoundContract({ program: true }),
    modules: harness.modules,
    judgeCompletion: () => ({ accepted: true }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 },
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.deepEqual(harness.programRequests[0].nodes[0].arguments, { x: 64, y: 15, charge: 0 });
  const compile = harness.events.find((entry) => entry.type === "compile");
  assert.equal(compile.location, "Farm");
  assert.equal(compile.script, 'builder.till_soil({"x":64,"y":15,"charge":0});');
});

function prerequisiteProgramContract() {
  return validateSmokeContract(
    {
      schema: SMOKE_CONTRACT_SCHEMA,
      action: "till_soil",
      expectedReasonCode: "soil_tilled",
      program: true,
      prerequisites: [{ kind: "travel_to_farm" }],
      bindRow: "soilTiles",
      rowBindings: { x: "x", y: "y" },
      args: { charge: 0 },
      discovery: { cardinality: "at_least_one", select: "first", requiredFields: ["x", "y"] },
    },
    { surface: readActionSurface(), protocolControls: readProtocolControls() },
  );
}

function makePrerequisiteProgramHarness({ farmHouse, farm, action = "till_soil", programReceipt }) {
  const receipts = [];
  const executeRequests = [];
  const programRequests = [];
  const observed = [];
  const events = [];
  const nodes = [{ index: 0, actionId: action, state: "succeeded" }];
  const client = {
    state: {
      sessionId: "prerequisite_program_test",
      connected: true,
      catalogRegistrations: publishedActionRegistrations(),
      snapshot: farmHouse,
    },
    observe: async () => {
      observed.push({ revision: client.state.snapshot.revision, location: client.state.snapshot.location });
      return client.state.snapshot;
    },
    execute: async (request) => {
      executeRequests.push(request);
      events.push({ type: "execute", action: request.action });
      const executionId = `prerequisite_${request.action}_${executeRequests.length}`;
      let revision;
      if (request.action === "move_to_tile") {
        revision = client.state.snapshot.revision + 1;
        client.state.snapshot = { ...client.state.snapshot, revision, tile: { x: 3, y: 10 } };
      } else if (request.action === "enter_exit") {
        revision = Math.max(client.state.snapshot.revision + 1, farm.revision);
        client.state.snapshot = { ...farm, revision };
      } else {
        throw new Error(`unexpected program prerequisite execute: ${request.action}`);
      }
      const accepted = {
        requestId: request.requestId,
        executionId,
        state: "accepted",
        reasonCode: "accepted",
        revision,
      };
      receipts.push({
        requestId: request.requestId,
        executionId,
        actionId: request.action,
        state: "succeeded",
        reasonCode: request.action === "move_to_tile" ? "target_reached" : "travel_completed",
        revision,
        evidence: { detail: "location=Farm" },
      });
      return accepted;
    },
    programSubmit: async (request) => {
      programRequests.push(request);
      events.push({
        type: "programSubmit",
        snapshotLocation: client.state.snapshot.location,
        snapshotRevision: client.state.snapshot.revision,
      });
      const revision = client.state.snapshot.revision + 1;
      client.state.snapshot = { ...client.state.snapshot, revision, soilTiles: [] };
      receipts.push({
        requestId: `program_${request.programId}_n001`,
        executionId: `program_${request.programId}_n001_execution`,
        actionId: action,
        state: "succeeded",
        reasonCode: programReceipt.reasonCode,
        revision,
        evidence: { detail: programReceipt.detail },
      });
      return {
        code: "accepted",
        programId: request.programId,
        snapshot: { state: "succeeded", revision, nodes: [] },
      };
    },
    programStatus: async () => ({
      code: "found",
      snapshot: { state: "succeeded", revision: client.state.snapshot.revision, nodes: [] },
    }),
  };
  const modules = {
    script: {
      planActionsFromRegistrations: (registrations) => registrations.map((registration) => registration.actionId),
      compilePlanScript: ({ script }, { snapshot }) => {
        events.push({ type: "compile", script, location: snapshot.location, revision: snapshot.revision });
        const match = /^builder\.([a-z0-9_]+)\((\{.*\})\);$/u.exec(script);
        assert.ok(match, `unexpected program script: ${script}`);
        return {
          status: "compiled",
          reasonCode: "compiled",
          snapshotRevision: snapshot.revision,
          program: {
            nodes: [{ nodeId: "n001", actionId: match[1], arguments: JSON.parse(match[2]) }],
          },
          dropped: [],
          droppedCount: 0,
          rejected: [],
        };
      },
      planProgramId: (sessionId, snapshotRevision) => `program_${sessionId}_${snapshotRevision}`,
    },
    preflight: { bodyProgramPreflightRefusal: () => null, bodyProgramNodeAdmissionRefusal: () => null },
    adapter: {
      STARDEW_GAME_INTEGRATION_ADAPTER: {
        actionCatalog: {
          visibleActions: (registrations) => registrations.map((registration) => ({ actionId: registration.actionId })),
        },
      },
    },
    protocol: {
      validateBodyProgramCandidateRequest: () => null,
      validateBodyProgramSubmitResult: () => null,
    },
    bridge: { bindLocalStardewBridgeBodyNodeAdmission: () => {} },
    status: {
      isTerminalProgramStatus: () => true,
      waitForTerminalProgramStatus: async () => {
        throw new Error("unexpected program status wait");
      },
      planBatchAnswer: () => ({ nodes, settled: true, remaining: 0 }),
    },
  };
  return { session: { client, receipts }, modules, executeRequests, programRequests, observed, events };
}

function farmTravelSnapshots({ includeWarp = true } = {}) {
  const capabilities = ["cancel_active_execution", "inspect_self", "move_to_tile", "enter_exit", "till_soil"];
  const farmHouse = {
    revision: 1,
    location: "FarmHouse",
    tile: { x: 5, y: 10 },
    actionable: true,
    activeExecution: null,
    capabilities,
    warps: includeWarp ? [{ targetLocation: "Farm", sourceX: 3, sourceY: 11, targetX: 64, targetY: 15 }] : [],
    soilTiles: [],
  };
  const farm = {
    revision: 3,
    location: "Farm",
    tile: { x: 64, y: 15 },
    actionable: true,
    activeExecution: null,
    capabilities,
    warps: [],
    soilTiles: [{ x: 65, y: 15 }],
  };
  return { farmHouse, farm };
}

test("a program contract's travel_to_farm prerequisite runs before Host compile and binds the compiled program to the fresh Farm snapshot", async () => {
  const { farmHouse, farm } = farmTravelSnapshots();
  const harness = makePrerequisiteProgramHarness({
    farmHouse,
    farm,
    programReceipt: { reasonCode: "soil_tilled", detail: "location=Farm;target=65,15;before=none;after=HoeDirt" },
  });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session: harness.session,
    contract: prerequisiteProgramContract(),
    modules: harness.modules,
    judgeCompletion: (actionId) => ({ accepted: actionId === "till_soil" }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 },
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "soil_tilled");
  assert.deepEqual(
    harness.executeRequests.map((request) => request.action),
    ["move_to_tile", "enter_exit"],
  );
  assert.equal(harness.programRequests.length, 1, "the compiled program is submitted once");
  assert.deepEqual(harness.programRequests[0].nodes[0].arguments, { charge: 0, x: 65, y: 15 });
  const compile = harness.events.find((entry) => entry.type === "compile");
  assert.equal(compile.location, "Farm", "the program compiles against the post-travel snapshot");
  assert.equal(compile.revision, 3);
  assert.equal(compile.script, 'builder.till_soil({"charge":0,"x":65,"y":15});');
  const submit = harness.events.find((entry) => entry.type === "programSubmit");
  assert.equal(submit.snapshotLocation, "Farm");
  assert.equal(submit.snapshotRevision, 3);
  assert.ok(
    harness.events.findIndex((entry) => entry.type === "programSubmit") >
      harness.events.findIndex((entry) => entry.type === "execute" && entry.action === "enter_exit"),
    "the program is submitted only after the travel prerequisite finished",
  );
  assert.equal(result.checks.programSettled, true);
  assert.equal(result.checks.programNodeSucceeded, true);
  assert.equal(result.checks.completionContract, true);
  assert.equal(result.prerequisiteTrace.filter((entry) => entry.step === "prerequisite_dispatch").length, 2);
  assert.ok(harness.observed.some((entry) => entry.location === "Farm" && entry.revision === 3));
});

test("a program contract already on the Farm compiles with no prerequisite frame", async () => {
  const { farm } = farmTravelSnapshots();
  const onFarm = {
    ...farm,
    revision: 1,
    tile: { x: 64, y: 15 },
    warps: [{ targetLocation: "Farm", sourceX: 3, sourceY: 11, targetX: 64, targetY: 15 }],
  };
  const harness = makePrerequisiteProgramHarness({
    farmHouse: onFarm,
    farm: onFarm,
    programReceipt: { reasonCode: "soil_tilled", detail: "location=Farm;target=65,15;before=none;after=HoeDirt" },
  });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session: harness.session,
    contract: prerequisiteProgramContract(),
    modules: harness.modules,
    judgeCompletion: () => ({ accepted: true }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 },
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(harness.executeRequests.length, 0);
  assert.equal(harness.programRequests[0].nodes[0].arguments.x, 65);
  assert.equal(result.prerequisiteTrace.findLast((entry) => entry.step === "prerequisite_complete")?.travelled, false);
});

test("a program contract whose prerequisite fails is blocked by name without compiling or submitting", async () => {
  const { farmHouse, farm } = farmTravelSnapshots({ includeWarp: false });
  const harness = makePrerequisiteProgramHarness({
    farmHouse,
    farm,
    programReceipt: { reasonCode: "soil_tilled", detail: "location=Farm;target=65,15;before=none;after=HoeDirt" },
  });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session: harness.session,
    contract: prerequisiteProgramContract(),
    modules: harness.modules,
    judgeCompletion: () => ({ accepted: true }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 },
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "slice_prerequisite_failed:travel_to_farm:farm_warp_missing");
  assert.equal(result.prerequisiteTrace.length, 0);
  assert.equal(harness.executeRequests.length, 0);
  assert.equal(harness.programRequests.length, 0);
  assert.equal(
    harness.events.some((entry) => entry.type === "compile"),
    false,
  );
});

function standUpContractInput() {
  return {
    schema: SMOKE_CONTRACT_SCHEMA,
    action: "stand_up",
    program: false,
    prerequisites: [{ kind: "sit_on_seat" }],
    discovery: {
      none: "stand_up names only the actor's body; the prerequisite seats her on the fixture's own seat",
    },
    args: {},
    evidence: {
      stood_up_before: "false",
      stood_up_after: "true",
      native_dispatched: "true",
    },
  };
}

function standUpPrerequisiteContract() {
  return validateSmokeContract(standUpContractInput(), {
    surface: readActionSurface(),
    protocolControls: readProtocolControls(),
  });
}

test("a sit_on_seat prerequisite schema accepts stand_up only where the fixture arms sit_seat and stand_up", () => {
  const raw = standUpContractInput();
  const loaded = standUpPrerequisiteContract();
  assert.deepEqual(loaded.prerequisites, [{ kind: "sit_on_seat" }]);
  assert.equal(loaded.program, false);
  assert.equal(loaded.expectedReasonCode, "stood_up");
  assert.throws(
    () =>
      validateSmokeContract(
        { ...raw, prerequisites: [{ kind: "sit_on_seat", seat: "(F)0" }] },
        { surface: readActionSurface(), protocolControls: readProtocolControls() },
      ),
    /smoke_contract_unknown_key:prerequisites\[\]\.seat/u,
  );
  assert.throws(
    () =>
      validateSmokeContract(
        { ...raw, prerequisites: ["sit_on_seat"] },
        { surface: readActionSurface(), protocolControls: readProtocolControls() },
      ),
    /smoke_contract_prerequisites_invalid/u,
  );
  assert.throws(
    () =>
      validateSmokeContract(
        { ...raw, prerequisites: [{ kind: "sit_on_seat" }, { kind: "sit_on_seat" }] },
        { surface: readActionSurface(), protocolControls: readProtocolControls() },
      ),
    /smoke_contract_prerequisite_duplicate_kind:stand_up:sit_on_seat/u,
  );
  assert.throws(
    () =>
      validateSmokeContract(
        {
          ...raw,
          action: "till_soil",
          expectedReasonCode: "soil_tilled",
          discovery: { cardinality: "at_least_one", select: "first", requiredFields: ["x", "y"] },
          args: { x: 1, y: 1, charge: 0 },
          evidence: {},
        },
        { surface: readActionSurface(), protocolControls: readProtocolControls() },
      ),
    /smoke_contract_prerequisite_action_not_armed:till_soil:sit_on_seat:sit_seat,stand_up/u,
  );
  const sitSeat = loadSmokeContractFile(fileURLToPath(new URL("../contracts/smoke/sit_seat.json", import.meta.url)));
  assert.equal(SIT_ON_SEAT_SELECTION.source, sitSeat.discovery.source);
  assert.deepEqual(SIT_ON_SEAT_SELECTION.requiredFields, sitSeat.discovery.requiredFields);
  assert.deepEqual(SIT_ON_SEAT_SELECTION.require, sitSeat.discovery.require);
});

function makeSitWorld({
  capabilities = [...new Set([...readProtocolControls(), "sit_seat", "stand_up"])],
  worldObjectTargets = [
    {
      targetId: "placed_furniture_rug",
      kind: "placed_furniture",
      location: "FarmHouse",
      x: 3,
      y: 9,
      qualifiedItemId: "(F)1",
    },
    {
      targetId: "placed_furniture_seat",
      kind: "placed_furniture",
      location: "FarmHouse",
      x: 4,
      y: 10,
      qualifiedItemId: "(F)0",
    },
  ],
  sitTerminal = { state: "succeeded", reasonCode: "seated" },
  afterSit = (snapshot) => snapshot,
} = {}) {
  const requests = [];
  const receipts = [];
  let revision = 1;
  const initial = {
    revision,
    location: "FarmHouse",
    tile: { x: 6, y: 10 },
    actionable: true,
    activeExecution: null,
    capabilities,
    worldObjectTargets,
  };
  const client = {
    state: {
      sessionId: "prerequisite_sit_test",
      connected: true,
      catalogRegistrations: publishedActionRegistrations(),
      snapshot: initial,
    },
    observe: async () => client.state.snapshot,
    execute: async (request) => {
      requests.push({ action: request.action, args: request.args, expectedRevision: request.expectedRevision });
      const executionId = `${request.action}_exec_${requests.length}`;
      if (request.action === "sit_seat") {
        revision += 1;
        client.state.snapshot = afterSit({ ...client.state.snapshot, revision });
        const accepted = {
          requestId: request.requestId,
          executionId,
          state: "accepted",
          reasonCode: "accepted",
          revision,
        };
        receipts.push({
          requestId: request.requestId,
          executionId,
          actionId: "sit_seat",
          ...sitTerminal,
          revision,
          evidence: {
            detail:
              `target=${request.args.expectedTargetId};tile=${request.args.x},${request.args.y};` +
              "location=FarmHouse;seated_before=false;seated_after=true",
          },
        });
        return accepted;
      }
      if (request.action === "stand_up") {
        revision += 1;
        client.state.snapshot = { ...client.state.snapshot, revision };
        const accepted = {
          requestId: request.requestId,
          executionId,
          state: "accepted",
          reasonCode: "accepted",
          revision,
        };
        receipts.push({
          requestId: request.requestId,
          executionId,
          actionId: "stand_up",
          state: "succeeded",
          reasonCode: "stood_up",
          revision,
          evidence: { detail: "stood_up_before=false;stood_up_after=true;native_dispatched=true" },
        });
        return accepted;
      }
      throw new Error(`unexpected action ${request.action}`);
    },
  };
  return { client, receipts, requests };
}

const SIT_PREREQUISITE_TIMEOUTS = Object.freeze({ stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 });

test("a direct stand_up contract's sit_on_seat prerequisite sits on the fixture seat and binds stand_up to the fresh snapshot", async () => {
  const world = makeSitWorld();
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: standUpPrerequisiteContract(),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: SIT_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "stood_up");
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["sit_seat", "stand_up"],
  );
  assert.deepEqual(world.requests[0].args, {
    x: 4,
    y: 10,
    expectedTargetId: "placed_furniture_seat",
  });
  assert.deepEqual(world.requests[1].args, {});
  assert.equal(world.requests[0].expectedRevision, 1, "sit_seat binds to the initial observation");
  assert.equal(world.requests[1].expectedRevision, 2, "stand_up binds to the post-sit actionable snapshot");
  assert.equal(result.receipt.revision, 3);
  const dispatch = result.trace.find((entry) => entry.step === "prerequisite_dispatch");
  assert.equal(dispatch.action, "sit_seat");
  assert.equal(dispatch.kind, "sit_on_seat");
  const complete = result.trace.findLast((entry) => entry.step === "prerequisite_complete");
  assert.equal(complete.kind, "sit_on_seat");
  assert.equal(complete.seated, true);
  assert.equal(complete.revision, 2);
  assert.equal(complete.target.targetId, "placed_furniture_seat");
});

test("a sit_on_seat prerequisite refuses when no truthful seat row is published and dispatches no frame", async () => {
  const world = makeSitWorld({
    worldObjectTargets: [
      {
        targetId: "placed_furniture_rug",
        kind: "placed_furniture",
        location: "FarmHouse",
        x: 3,
        y: 9,
        qualifiedItemId: "(F)1",
      },
      {
        targetId: "placed_furniture_seat_without_location",
        kind: "placed_furniture",
        x: 4,
        y: 10,
        qualifiedItemId: "(F)0",
      },
    ],
  });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: standUpPrerequisiteContract(),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: SIT_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "slice_prerequisite_failed:sit_on_seat:seat_missing");
  assert.equal(world.requests.length, 0);
});

test("a refused sit_seat terminal blocks by name before stand_up is dispatched", async () => {
  const world = makeSitWorld({
    sitTerminal: { state: "rejected", reasonCode: "sit_seat_occupied" },
  });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: standUpPrerequisiteContract(),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: SIT_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "slice_prerequisite_failed:sit_on_seat:seat_refused:rejected/sit_seat_occupied");
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["sit_seat"],
  );
});

test("a non-activable snapshot is refused by name before any sit_seat frame", async () => {
  const world = makeSitWorld();
  world.client.state.snapshot = { ...world.client.state.snapshot, actionable: false };
  await assert.rejects(
    runContractPrerequisites({
      client: world.client,
      receipts: world.receipts,
      contract: { prerequisites: [{ kind: "sit_on_seat" }] },
      snapshot: world.client.state.snapshot,
      requestIdPrefix: "probe",
      prerequisiteTimeouts: SIT_PREREQUISITE_TIMEOUTS,
    }),
    /slice_prerequisite_failed:sit_on_seat:prerequisite_player_not_actionable:sit_on_seat/u,
  );
  assert.equal(world.requests.length, 0);
});

test("a seat whose post-sit snapshot still reports an active execution refuses stand_up by name", async () => {
  const world = makeSitWorld({
    afterSit: (snapshot) => ({
      ...snapshot,
      actionable: false,
      activeExecution: { state: "running", reasonCode: "accepted" },
    }),
  });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: standUpPrerequisiteContract(),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { stabilizeTimeoutMs: 1, terminalTimeoutMs: 1_000 },
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "slice_prerequisite_failed:sit_on_seat:native_fresh_snapshot_timeout");
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["sit_seat"],
  );
});

function enterExitDraftContractInput({ program = true } = {}) {
  return {
    schema: SMOKE_CONTRACT_SCHEMA,
    action: "enter_exit",
    program,
    expectedReasonCode: "enter_exit_completed",
    prerequisites: [{ kind: "walk_adjacent_to_warp" }],
    bindRow: "warps",
    rowBindings: {
      x: "sourceX",
      y: "sourceY",
    },
    discovery: {
      cardinality: "at_least_one",
      select: "first",
      requiredFields: ["sourceX", "sourceY", "targetLocation", "targetX", "targetY"],
    },
    args: {},
  };
}

function enterExitDraftContract({ program = true } = {}) {
  return validateSmokeContract(enterExitDraftContractInput({ program }), {
    surface: readActionSurface(),
    protocolControls: readProtocolControls(),
  });
}

const WALK_PREREQUISITE_TIMEOUTS = Object.freeze({ stabilizeTimeoutMs: 1_000, terminalTimeoutMs: 1_000 });
const TRANSITION_WARP = Object.freeze({
  sourceX: 3,
  sourceY: 11,
  targetLocation: "Farm",
  targetX: 64,
  targetY: 15,
  accessible: true,
});
const OTHER_WARP = Object.freeze({
  sourceX: 9,
  sourceY: 9,
  targetLocation: "Town",
  targetX: 10,
  targetY: 20,
  accessible: true,
});

test("a walk_adjacent_to_warp prerequisite schema accepts enter_exit only where its discovery targets warps and its fixture arms move_to_tile+enter_exit", () => {
  const raw = enterExitDraftContractInput();
  const loaded = enterExitDraftContract();
  assert.deepEqual(loaded.prerequisites, [{ kind: "walk_adjacent_to_warp" }]);
  assert.equal(loaded.program, true);
  assert.equal(loaded.expectedReasonCode, "enter_exit_completed");
  assert.equal(loaded.derived.targetFamily, "warps");
  assert.equal(loaded.derived.declaredPostcondition, "native_action_postcondition");
  assert.equal(loaded.derived.fixtureScenario, "");
  assert.equal(loaded.discovery.source, WALK_ADJACENT_TO_WARP_SELECTION.source);
  assert.equal(loaded.discovery.cardinality, WALK_ADJACENT_TO_WARP_SELECTION.cardinality);
  assert.equal(loaded.discovery.select, WALK_ADJACENT_TO_WARP_SELECTION.select);
  assert.deepEqual(loaded.discovery.requiredFields, WALK_ADJACENT_TO_WARP_SELECTION.requiredFields);
  assert.deepEqual(loaded.discovery.require, WALK_ADJACENT_TO_WARP_SELECTION.require);
  assert.equal(enterExitDraftContract({ program: false }).program, false);
  const surfaceRow = readActionSurface().get("enter_exit");
  assert.equal(surfaceRow.targetFamily, "warps");
  assert.deepEqual(surfaceRow.approach, { relation: "adjacent", withinTiles: 1 });
  assert.equal(surfaceRow.postcondition.name, "native_action_postcondition");
  assert.deepEqual(Object.keys(surfaceRow.argumentSchema).sort(), ["x", "y"]);
  assert.throws(
    () =>
      validateSmokeContract(
        { ...raw, prerequisites: [{ kind: "walk_adjacent_to_warp", targetLocation: "Farm" }] },
        { surface: readActionSurface(), protocolControls: readProtocolControls() },
      ),
    /smoke_contract_unknown_key:prerequisites\[\]\.targetLocation/u,
  );
  assert.throws(
    () =>
      validateSmokeContract(
        { ...raw, prerequisites: ["walk_adjacent_to_warp"] },
        { surface: readActionSurface(), protocolControls: readProtocolControls() },
      ),
    /smoke_contract_prerequisites_invalid/u,
  );
  assert.throws(
    () =>
      validateSmokeContract(
        { ...raw, prerequisites: [{ kind: "walk_adjacent_to_warp" }, { kind: "walk_adjacent_to_warp" }] },
        { surface: readActionSurface(), protocolControls: readProtocolControls() },
      ),
    /smoke_contract_prerequisite_duplicate_kind:enter_exit:walk_adjacent_to_warp/u,
  );
  assert.throws(
    () =>
      validateSmokeContract(
        {
          schema: SMOKE_CONTRACT_SCHEMA,
          action: "equip_tool",
          expectedReasonCode: "tool_equipped",
          prerequisites: [{ kind: "walk_adjacent_to_warp" }],
        },
        { surface: readActionSurface(), protocolControls: readProtocolControls() },
      ),
    /smoke_contract_prerequisite_action_not_armed:equip_tool:walk_adjacent_to_warp:move_to_tile,enter_exit/u,
  );
  assert.throws(
    () =>
      validateSmokeContract(
        {
          schema: SMOKE_CONTRACT_SCHEMA,
          action: "till_soil",
          expectedReasonCode: "soil_tilled",
          prerequisites: [{ kind: "walk_adjacent_to_warp" }],
        },
        { surface: readActionSurface(), protocolControls: readProtocolControls() },
      ),
    /smoke_contract_prerequisite_target_family_unsupported:till_soil:walk_adjacent_to_warp:soilTiles/u,
  );
});

function makeEnterExitWorld({
  tile: initialTile = { x: 1, y: 1 },
  warps = [TRANSITION_WARP, OTHER_WARP],
  moveTerminal = { state: "succeeded", reasonCode: "target_reached" },
  moveImmediate = false,
  afterMoveTile = null,
  afterMoveWarps = undefined,
  capabilities = [...new Set([...readProtocolControls(), "move_to_tile", "enter_exit"])],
} = {}) {
  const requests = [];
  const receipts = [];
  let revision = 1;
  let location = "FarmHouse";
  let tile = { ...initialTile };
  let currentWarps = warps;
  const snapshotOf = () => ({
    revision,
    location,
    tile: { ...tile },
    actionable: true,
    activeExecution: null,
    capabilities,
    warps: currentWarps,
  });
  const client = {
    state: {
      sessionId: "prerequisite_enter_exit_test",
      connected: true,
      catalogRegistrations: publishedActionRegistrations(),
      snapshot: snapshotOf(),
    },
    observe: async () => {
      const snapshot = snapshotOf();
      client.state.snapshot = snapshot;
      return snapshot;
    },
    execute: async (request) => {
      requests.push({
        action: request.action,
        args: request.args,
        expectedRevision: request.expectedRevision,
      });
      const executionId = `${request.action}_exec_${requests.length}`;
      if (request.action === "move_to_tile") {
        if (moveImmediate) {
          return {
            requestId: request.requestId,
            executionId,
            state: moveTerminal.state,
            reasonCode: moveTerminal.reasonCode,
            revision,
            evidence: { detail: `requested=${request.args.x},${request.args.y}` },
          };
        }
        revision += 1;
        if (moveTerminal.state === "succeeded") {
          tile = afterMoveTile ?? { x: Math.max(request.args.x - 1, 0), y: request.args.y };
          if (afterMoveWarps !== undefined) currentWarps = afterMoveWarps;
        }
        const accepted = {
          requestId: request.requestId,
          executionId,
          state: "accepted",
          reasonCode: "accepted",
          revision,
        };
        receipts.push({
          requestId: request.requestId,
          executionId,
          actionId: "move_to_tile",
          state: moveTerminal.state,
          reasonCode: moveTerminal.reasonCode,
          revision,
          evidence: { detail: `requested=${request.args.x},${request.args.y}` },
        });
        return accepted;
      }
      if (request.action === "enter_exit") {
        revision += 1;
        const resolved =
          currentWarps.find((row) => row.sourceX === request.args.x && row.sourceY === request.args.y) ?? null;
        const accepted = {
          requestId: request.requestId,
          executionId,
          state: "accepted",
          reasonCode: "accepted",
          revision,
        };
        if (resolved === null) {
          receipts.push({
            requestId: request.requestId,
            executionId,
            actionId: "enter_exit",
            state: "rejected",
            reasonCode: "door_not_available",
            revision,
            evidence: { detail: "warps=0" },
          });
          return accepted;
        }
        location = resolved.targetLocation;
        tile = { x: resolved.targetX, y: resolved.targetY };
        const destination = `${resolved.targetLocation}:${resolved.targetX},${resolved.targetY}`;
        receipts.push({
          requestId: request.requestId,
          executionId,
          actionId: "enter_exit",
          state: "succeeded",
          reasonCode: "enter_exit_completed",
          revision,
          evidence: { detail: `expected=${destination};actual=${destination}` },
        });

        return accepted;
      }
      throw new Error(`unexpected action ${request.action}`);
    },
  };
  return { client, receipts, requests };
}

test("a direct enter_exit contract walks adjacent to its discovered warps row and binds the request to that source", async () => {
  const world = makeEnterExitWorld();
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: enterExitDraftContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: WALK_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "enter_exit_completed");
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["move_to_tile", "enter_exit"],
  );
  assert.deepEqual(world.requests[0].args, { x: 3, y: 11 });
  assert.equal(world.requests[0].expectedRevision, 1, "the walk binds to the initial observation");
  assert.equal(world.requests[1].expectedRevision, 2, "enter_exit binds to the post-walk actionable snapshot");
  assert.deepEqual(world.requests[1].args, { x: 3, y: 11 });
  assert.deepEqual(result.target, TRANSITION_WARP);
  const dispatch = result.trace.find((entry) => entry.step === "prerequisite_dispatch");
  assert.equal(dispatch.kind, "walk_adjacent_to_warp");
  assert.equal(dispatch.action, "move_to_tile");
  const complete = result.trace.findLast((entry) => entry.step === "prerequisite_complete");
  assert.equal(complete.kind, "walk_adjacent_to_warp");
  assert.equal(complete.moved, true);
  assert.equal(complete.revision, 2);
  assert.deepEqual(complete.target, {
    sourceX: 3,
    sourceY: 11,
    targetLocation: "Farm",
    targetX: 64,
    targetY: 15,
  });
});

test("an actor already adjacent to the discovered warp dispatches no walk frame and binds from the fresh snapshot", async () => {
  const world = makeEnterExitWorld({ tile: { x: 2, y: 11 } });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: enterExitDraftContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: WALK_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["enter_exit"],
  );
  assert.equal(world.requests[0].expectedRevision, 1);
  assert.deepEqual(world.requests[0].args, { x: 3, y: 11 });
  assert.equal(result.trace.findLast((entry) => entry.step === "prerequisite_complete")?.moved, false);
});

test("an off-map edge warp walks to its in-map neighbour without rewriting the source coordinate", async () => {
  const edgeWarp = {
    sourceX: -1,
    sourceY: 5,
    targetLocation: "Farm",
    targetX: 64,
    targetY: 15,
    accessible: true,
  };
  const world = makeEnterExitWorld({ tile: { x: 4, y: 5 }, warps: [edgeWarp] });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: enterExitDraftContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: WALK_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["move_to_tile", "enter_exit"],
  );
  assert.deepEqual(world.requests[0].args, { x: 0, y: 5 });
  assert.deepEqual(world.requests[1].args, { x: -1, y: 5 });
});

test("a walk_adjacent_to_warp prerequisite with no usable warp row is refused by name and dispatches no frame", async () => {
  for (const warps of [[], [{ ...TRANSITION_WARP, accessible: false }]]) {
    const world = makeEnterExitWorld({ warps });
    const result = await runActionSlice({
      client: world.client,
      receipts: world.receipts,
      contract: enterExitDraftContract({ program: false }),
      terminalTimeoutMs: 1_000,
      actionableTimeoutMs: 1_000,
      prerequisiteTimeouts: WALK_PREREQUISITE_TIMEOUTS,
    });
    assert.equal(result.state, "blocked");
    assert.equal(result.reasonCode, "slice_prerequisite_failed:walk_adjacent_to_warp:warp_missing");
    assert.equal(world.requests.length, 0);
  }
});

test("an immediately refused move_to_tile blocks the walk prerequisite by name before enter_exit", async () => {
  const world = makeEnterExitWorld({
    moveImmediate: true,
    moveTerminal: { state: "rejected", reasonCode: "no_native_path" },
  });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: enterExitDraftContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: WALK_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "blocked");
  assert.equal(
    result.reasonCode,
    "slice_prerequisite_failed:walk_adjacent_to_warp:warp_move_not_accepted:no_native_path",
  );
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["move_to_tile"],
  );
});

test("a move_to_tile terminal other than target_reached blocks the walk prerequisite by name", async () => {
  const world = makeEnterExitWorld({
    moveTerminal: { state: "failed", reasonCode: "no_native_path" },
  });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: enterExitDraftContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: WALK_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "blocked");
  assert.equal(
    result.reasonCode,
    "slice_prerequisite_failed:walk_adjacent_to_warp:warp_move_failed:failed/no_native_path",
  );
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["move_to_tile"],
  );
});

test("a post-move snapshot whose warp selection no longer resolves the chosen warp blocks by name", async () => {
  const world = makeEnterExitWorld({ afterMoveWarps: [] });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: enterExitDraftContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: WALK_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "slice_prerequisite_failed:walk_adjacent_to_warp:warp_target_unavailable");
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["move_to_tile"],
  );
});

test("a non-activable snapshot is refused by name before any walk_adjacent_to_warp frame", async () => {
  const world = makeEnterExitWorld();
  const snapshot = { ...world.client.state.snapshot, actionable: false };
  await assert.rejects(
    runContractPrerequisites({
      client: world.client,
      receipts: world.receipts,
      contract: { prerequisites: [{ kind: "walk_adjacent_to_warp" }] },
      snapshot,
      requestIdPrefix: "probe",
      prerequisiteTimeouts: WALK_PREREQUISITE_TIMEOUTS,
    }),
    /slice_prerequisite_failed:walk_adjacent_to_warp:prerequisite_player_not_actionable:walk_adjacent_to_warp/u,
  );
  assert.equal(world.requests.length, 0);
});

test("a program enter_exit contract walks adjacent before Host compile and compiles against the post-walk snapshot", async () => {
  const { farmHouse, farm } = farmTravelSnapshots();
  const harness = makePrerequisiteProgramHarness({
    farmHouse,
    farm,
    action: "enter_exit",
    programReceipt: {
      reasonCode: "enter_exit_completed",
      detail: "expected=Farm:64,15;actual=Farm:64,15",
    },
  });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session: harness.session,
    contract: enterExitDraftContract(),
    modules: harness.modules,
    judgeCompletion: (actionId) => ({ accepted: actionId === "enter_exit" }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: WALK_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "enter_exit_completed");
  assert.deepEqual(
    harness.executeRequests.map((request) => request.action),
    ["move_to_tile"],
  );
  assert.equal(harness.programRequests.length, 1, "the compiled program is submitted once");
  assert.deepEqual(harness.programRequests[0].nodes[0].arguments, { x: 3, y: 11 });
  const compile = harness.events.find((entry) => entry.type === "compile");
  assert.equal(compile.location, "FarmHouse");
  assert.equal(compile.revision, 2, "the program compiles against the post-walk snapshot");
  assert.equal(compile.script, 'builder.enter_exit({"x":3,"y":11});');
  assert.ok(
    harness.events.findIndex((entry) => entry.type === "programSubmit") >
      harness.events.findIndex((entry) => entry.type === "execute"),
    "the program is submitted only after the walk prerequisite finished",
  );
  assert.equal(result.checks.programSettled, true);
  assert.equal(result.checks.programNodeSucceeded, true);
  assert.equal(result.checks.completionContract, true);
  const complete = result.prerequisiteTrace.findLast((entry) => entry.step === "prerequisite_complete");
  assert.equal(complete.kind, "walk_adjacent_to_warp");
  assert.equal(complete.moved, true);
  assert.equal(complete.revision, 2);
});
