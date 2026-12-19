/**
 * The `load_machine_until_ready` prerequisite: schema probes and fake-session coverage for the contract-routed
 * `machine_collect_output` path.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  loadSmokeContractFile,
  readActionSurface,
  readProtocolControls,
  SMOKE_CONTRACT_SCHEMA,
  validateSmokeContract,
} from "./stardew-action-smoke-contract.mjs";
import {
  LOAD_MACHINE_UNTIL_READY_SELECTION,
  runContractPrerequisites,
  validatePrerequisiteDeclarations,
} from "./stardew-contract-prerequisites.mjs";
import { publishedActionRegistrations } from "./stardew-native-smoke-harness-v1.mjs";
import { runActionSlice, runProgramActionSlice } from "../run-native-action-slice.mjs";

function machineCollectContractInput({ program = true } = {}) {
  return {
    schema: SMOKE_CONTRACT_SCHEMA,
    action: "machine_collect_output",
    program,
    prerequisites: [{ kind: "load_machine_until_ready" }],
    expectedReasonCode: "machine_output_collected",
    bindRow: "machineTargets",
    rowBindings: {
      x: "x",
      y: "y",
      expectedTargetId: "targetId",
    },
    discovery: {
      cardinality: "at_least_one",
      select: "first",
      requiredFields: ["x", "y", "targetId"],
      require: {
        readyForHarvest: true,
        collectOutputReady: true,
      },
    },
    args: {},
    stale: {
      refusedWith: ["machine_collect_target_not_ready", "machine_collect_target_changed"],
    },
  };
}

function machineCollectContract({ program = true } = {}) {
  return validateSmokeContract(machineCollectContractInput({ program }), {
    surface: readActionSurface(),
    protocolControls: readProtocolControls(),
  });
}

const MACHINE_COLLECT_EVIDENCE =
  "location=FarmHouse;target=machine_keg_1;tile=5,6;machine=(BC)12;output=(O)395;output_stack=1;input=(O)433;ready_before=true;minutes_until_ready_before=0;inventory_output_before=0;inventory_output_after=1;held_after=none;ready_after=false;native_check_action=true";
const MACHINE_CAPABILITIES = Object.freeze([
  ...new Set([...readProtocolControls(), "machine_load", "machine_collect_output"]),
]);
const LOADABLE_KEG = Object.freeze({
  targetId: "machine_keg_1",
  x: 5,
  y: 6,
  qualifiedItemId: "(BC)12",
  displayName: "Keg",
  readyForHarvest: false,
  minutesUntilReady: 0,
  heldObjectQualifiedItemId: null,
  lastInputQualifiedItemId: null,
  loadInputSlot: 10,
  loadInputQualifiedItemId: "(O)433",
  loadInputStack: 5,
  collectOutputReady: false,
  machineData: true,
});
const LOADED_KEG = Object.freeze({
  ...LOADABLE_KEG,
  minutesUntilReady: 120,
  heldObjectQualifiedItemId: "(O)395",
  lastInputQualifiedItemId: "(O)433",
  loadInputSlot: null,
  loadInputQualifiedItemId: null,
  loadInputStack: null,
});
const READY_KEG = Object.freeze({
  ...LOADED_KEG,
  readyForHarvest: true,
  minutesUntilReady: 0,
  collectOutputReady: true,
});
const AFTER_COLLECT_KEG = Object.freeze({
  ...LOADABLE_KEG,
  lastInputQualifiedItemId: "(O)433",
  loadInputSlot: null,
  loadInputQualifiedItemId: null,
  loadInputStack: null,
  collectOutputReady: false,
});
const MACHINE_PREREQUISITE_TIMEOUTS = Object.freeze({
  stabilizeTimeoutMs: 1_000,
  terminalTimeoutMs: 1_000,
  readyTimeoutMs: 500,
  pollIntervalMs: 5,
});

test("a load_machine_until_ready prerequisite schema accepts machine_collect_output only where its discovery targets machineTargets and its fixture arms machine_load+machine_collect_output", () => {
  const options = { surface: readActionSurface(), protocolControls: readProtocolControls() };
  const raw = machineCollectContractInput();
  const loaded = machineCollectContract();
  assert.deepEqual(loaded.prerequisites, [{ kind: "load_machine_until_ready" }]);
  assert.equal(loaded.program, true);
  assert.equal(loaded.expectedReasonCode, "machine_output_collected");
  assert.equal(loaded.derived.targetFamily, "machineTargets");
  assert.equal(loaded.derived.declaredPostcondition, "native_action_postcondition");
  assert.equal(loaded.derived.fixtureScenario, "native_machine_coffee_load_v1");
  assert.equal(loaded.discovery.source, LOAD_MACHINE_UNTIL_READY_SELECTION.source);
  assert.deepEqual(loaded.discovery.require, { readyForHarvest: true, collectOutputReady: true });
  assert.equal(machineCollectContract({ program: false }).program, false);
  const surfaceRow = readActionSurface().get("machine_collect_output");
  assert.equal(surfaceRow.targetFamily, "machineTargets");
  assert.equal(surfaceRow.postcondition.name, "native_action_postcondition");
  assert.deepEqual(Object.keys(surfaceRow.argumentSchema).sort(), ["expectedTargetId", "x", "y"]);
  const machineLoad = loadSmokeContractFile(
    fileURLToPath(new URL("../../contracts/smoke/machine_load.json", import.meta.url)),
  );
  assert.equal(LOAD_MACHINE_UNTIL_READY_SELECTION.source, machineLoad.discovery.source);
  assert.deepEqual(LOAD_MACHINE_UNTIL_READY_SELECTION.requiredFields, machineLoad.discovery.requiredFields);
  assert.deepEqual(LOAD_MACHINE_UNTIL_READY_SELECTION.loadable, {
    readyForHarvest: false,
    minutesUntilReady: 0,
    heldObjectQualifiedItemId: null,
    lastInputQualifiedItemId: null,
  });
  assert.deepEqual(LOAD_MACHINE_UNTIL_READY_SELECTION.ready, {
    readyForHarvest: true,
    minutesUntilReady: 0,
    collectOutputReady: true,
  });
  assert.throws(
    () =>
      validateSmokeContract(
        { ...raw, prerequisites: [{ kind: "load_machine_until_ready", readyTimeoutMs: 1_000 }] },
        options,
      ),
    /smoke_contract_unknown_key:prerequisites\[\]\.readyTimeoutMs/u,
  );
  assert.throws(
    () => validateSmokeContract({ ...raw, prerequisites: ["load_machine_until_ready"] }, options),
    /smoke_contract_prerequisites_invalid/u,
  );
  assert.throws(
    () =>
      validateSmokeContract(
        {
          ...raw,
          prerequisites: [{ kind: "load_machine_until_ready" }, { kind: "load_machine_until_ready" }],
        },
        options,
      ),
    /smoke_contract_prerequisite_duplicate_kind:machine_collect_output:load_machine_until_ready/u,
  );
  assert.throws(
    () =>
      validateSmokeContract(
        {
          schema: SMOKE_CONTRACT_SCHEMA,
          action: "machine_load",
          program: true,
          expectedReasonCode: "machine_input_loaded",
          prerequisites: [{ kind: "load_machine_until_ready" }],
          bindRow: "machineTargets",
          rowBindings: {
            x: "x",
            y: "y",
            slot: "loadInputSlot",
            expectedQualifiedItemId: "loadInputQualifiedItemId",
            expectedTargetId: "targetId",
          },
          discovery: {
            cardinality: "at_least_one",
            select: "first",
            requiredFields: ["x", "y", "loadInputSlot", "loadInputQualifiedItemId", "targetId"],
          },
          args: {},
        },
        options,
      ),
    /smoke_contract_prerequisite_action_not_armed:machine_load:load_machine_until_ready:machine_collect_output/u,
  );
  assert.throws(
    () =>
      validatePrerequisiteDeclarations(
        [{ kind: "load_machine_until_ready" }],
        { actionId: "probe", fixtureActions: ["machine_load", "machine_collect_output"], targetFamily: "warps" },
        {
          assertKeys: () => {},
          fail: (code, detail) => {
            throw new Error(`smoke_contract_${code}:${detail}`);
          },
        },
      ),
    /smoke_contract_prerequisite_target_family_unsupported:probe:load_machine_until_ready:warps/u,
  );
});

function makeMachineWorld({
  initialPhase = "idle",
  capabilities = MACHINE_CAPABILITIES,
  loadTerminal = { state: "succeeded", reasonCode: "machine_input_loaded" },
  loadImmediateRefusal = null,
  loadResponse = "accepted",
  readyAfterObservations = 2,
  rowDisappearsAfterLoad = false,
  initialTargets = undefined,
} = {}) {
  const requests = [];
  const receipts = [];
  let revision = 1;
  let phase = initialPhase;
  let loadedObservations = 0;
  let collected = false;
  let currentTargets =
    initialTargets ?? (initialPhase === "ready" ? [READY_KEG] : initialPhase === "gone" ? [] : [LOADABLE_KEG]);
  const snapshotOf = () => ({
    revision,
    location: "FarmHouse",
    tile: { x: 4, y: 6 },
    actionable: true,
    activeExecution: null,
    capabilities,
    machineTargets: currentTargets,
  });
  const client = {
    state: {
      sessionId: "prerequisite_machine_collect_test",
      connected: true,
      catalogRegistrations: publishedActionRegistrations(),
      snapshot: snapshotOf(),
    },
    observe: async () => {
      if (phase === "loaded") {
        loadedObservations += 1;
        if (readyAfterObservations !== null && loadedObservations >= readyAfterObservations) {
          phase = "ready";
          revision += 1;
          currentTargets = [READY_KEG];
        }
      }
      const snapshot = snapshotOf();
      client.state.snapshot = snapshot;
      return snapshot;
    },
    execute: async (request) => {
      requests.push({ action: request.action, args: request.args, expectedRevision: request.expectedRevision });
      const executionId = `${request.action}_exec_${requests.length}`;
      if (request.action === "machine_load") {
        if (loadImmediateRefusal !== null) {
          return {
            requestId: request.requestId,
            executionId,
            state: loadImmediateRefusal.state,
            reasonCode: loadImmediateRefusal.reasonCode,
            revision,
          };
        }
        revision += 1;
        if (loadTerminal.state === "succeeded") {
          phase = rowDisappearsAfterLoad ? "gone" : "loaded";
          currentTargets = rowDisappearsAfterLoad ? [] : [LOADED_KEG];
        }
        client.state.snapshot = snapshotOf();
        const accepted = {
          requestId: request.requestId,
          executionId,
          state: "accepted",
          reasonCode: "accepted",
          revision,
        };
        const terminal = {
          requestId: request.requestId,
          executionId,
          actionId: "machine_load",
          state: loadTerminal.state,
          reasonCode: loadTerminal.reasonCode,
          revision,
          evidence: { detail: "target=machine_keg_1;ready_for_harvest=false;minutes_until_ready=120" },
        };
        receipts.push(terminal);
        return loadResponse === "terminal" ? terminal : accepted;
      }
      if (request.action === "machine_collect_output") {
        if (collected) {
          revision += 1;
          client.state.snapshot = snapshotOf();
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
            actionId: "machine_collect_output",
            state: "rejected",
            reasonCode: "machine_collect_target_not_ready",
            revision,
            evidence: { detail: "target=machine_keg_1;ready_for_harvest=false" },
          });
          return accepted;
        }
        if (phase !== "ready") throw new Error(`machine_collect_dispatch_before_ready:${phase}`);
        collected = true;
        phase = "after";
        revision += 1;
        currentTargets = [AFTER_COLLECT_KEG];
        client.state.snapshot = snapshotOf();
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
          actionId: "machine_collect_output",
          state: "succeeded",
          reasonCode: "machine_output_collected",
          revision,
          evidence: { detail: MACHINE_COLLECT_EVIDENCE },
        });
        return accepted;
      }
      throw new Error(`unexpected action ${request.action}`);
    },
  };
  const completeProgramCollection = ({ requestId, executionId }) => {
    if (phase !== "ready" || collected) throw new Error(`unexpected_program_collect_phase:${phase}`);
    collected = true;
    phase = "after";
    revision += 1;
    currentTargets = [AFTER_COLLECT_KEG];
    client.state.snapshot = snapshotOf();
    receipts.push({
      requestId,
      executionId,
      actionId: "machine_collect_output",
      state: "succeeded",
      reasonCode: "machine_output_collected",
      revision,
      evidence: { detail: MACHINE_COLLECT_EVIDENCE },
    });
    return { revision };
  };
  return { client, receipts, requests, completeProgramCollection };
}

function makeMachineProgramHarness(options = {}) {
  const world = makeMachineWorld(options);
  world.client.state.sessionId = "prerequisite_machine_program_test";
  const programRequests = [];
  const events = [];
  const nodes = [{ index: 0, actionId: "machine_collect_output", state: "succeeded" }];
  const baseExecute = world.client.execute;
  world.client.execute = async (request) => {
    events.push({ type: "execute", action: request.action });
    return baseExecute(request);
  };
  world.client.programSubmit = async (request) => {
    programRequests.push(request);
    events.push({
      type: "programSubmit",
      snapshotLocation: world.client.state.snapshot.location,
      snapshotRevision: world.client.state.snapshot.revision,
    });
    const terminal = world.completeProgramCollection({
      requestId: `program_${request.programId}_n001`,
      executionId: `program_${request.programId}_n001_execution`,
    });
    return {
      code: "accepted",
      programId: request.programId,
      snapshot: { state: "succeeded", revision: terminal.revision, nodes: [] },
    };
  };
  world.client.programStatus = async () => ({
    code: "found",
    snapshot: { state: "succeeded", revision: world.client.state.snapshot.revision, nodes: [] },
  });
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
  return { ...world, session: { client: world.client, receipts: world.receipts }, modules, programRequests, events };
}

test("an already ready machine_collect_output contract dispatches no machine_load and binds the ready row", async () => {
  const world = makeMachineWorld({ initialPhase: "ready" });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: machineCollectContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: MACHINE_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "machine_output_collected");
  assert.equal(
    world.requests.some((entry) => entry.action === "machine_load"),
    false,
    "an already ready machine must not receive machine_load",
  );
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["machine_collect_output", "machine_collect_output"],
  );
  assert.deepEqual(world.requests[0].args, { x: 5, y: 6, expectedTargetId: "machine_keg_1" });
  assert.equal(world.requests[0].expectedRevision, 1);
  const complete = result.trace.findLast((entry) => entry.step === "prerequisite_complete");
  assert.equal(complete.kind, "load_machine_until_ready");
  assert.equal(complete.loaded, false);
  assert.equal(complete.target.targetId, "machine_keg_1");
  assert.equal(complete.target.readyForHarvest, true);
  assert.equal(complete.target.collectOutputReady, true);
});

test("a machine_collect_output prerequisite loads the fixture machine through production machine_load and waits until the same target is ready", async () => {
  const world = makeMachineWorld({ initialPhase: "idle", readyAfterObservations: 2 });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: machineCollectContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: MACHINE_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "machine_output_collected");
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["machine_load", "machine_collect_output", "machine_collect_output"],
  );
  assert.deepEqual(world.requests[0].args, {
    slot: 10,
    x: 5,
    y: 6,
    expectedQualifiedItemId: "(O)433",
    expectedTargetId: "machine_keg_1",
  });
  assert.equal(world.requests[0].expectedRevision, 1, "machine_load binds to the initial observation");
  assert.equal(world.requests[1].expectedRevision, 3, "the judged collect binds to the ready observation");
  assert.deepEqual(world.requests[1].args, { x: 5, y: 6, expectedTargetId: "machine_keg_1" });
  const dispatch = result.trace.find((entry) => entry.step === "prerequisite_dispatch");
  assert.equal(dispatch.kind, "load_machine_until_ready");
  assert.equal(dispatch.action, "machine_load");
  assert.deepEqual(dispatch.args, world.requests[0].args);
  const complete = result.trace.findLast((entry) => entry.step === "prerequisite_complete");
  assert.equal(complete.kind, "load_machine_until_ready");
  assert.equal(complete.loaded, true);
  assert.equal(complete.revision, 3);
  assert.equal(complete.target.targetId, "machine_keg_1");
  assert.equal(complete.readyTarget.targetId, "machine_keg_1");
  assert.equal(complete.readyTarget.readyForHarvest, true);
  assert.equal(complete.readyTarget.minutesUntilReady, 0);
  assert.equal(complete.readyTarget.collectOutputReady, true);
  assert.equal(complete.loadReceipt.reasonCode, "machine_input_loaded");
  assert.equal(result.target.targetId, "machine_keg_1");
  assert.equal(result.target.readyForHarvest, true);
});

test("a synchronous machine_load terminal response satisfies the prerequisite without waiting for a second receipt", async () => {
  const world = makeMachineWorld({ initialPhase: "idle", loadResponse: "terminal", readyAfterObservations: 2 });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: machineCollectContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: MACHINE_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "machine_output_collected");
  const dispatch = result.trace.find((entry) => entry.step === "prerequisite_dispatch");
  assert.equal(dispatch.receipt.state, "succeeded");
  assert.equal(dispatch.receipt.reasonCode, "machine_input_loaded");
  const complete = result.trace.findLast((entry) => entry.step === "prerequisite_complete");
  assert.equal(complete.loaded, true);
  assert.equal(complete.readyTarget.readyForHarvest, true);
  assert.equal(complete.readyTarget.collectOutputReady, true);
});

test("a machine_load refusal blocks the prerequisite by name before the judged collect frame", async () => {
  const terminalWorld = makeMachineWorld({
    initialPhase: "idle",
    loadTerminal: { state: "rejected", reasonCode: "machine_load_unsupported_input" },
  });
  const terminalResult = await runActionSlice({
    client: terminalWorld.client,
    receipts: terminalWorld.receipts,
    contract: machineCollectContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: MACHINE_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(terminalResult.state, "blocked");
  assert.equal(
    terminalResult.reasonCode,
    "slice_prerequisite_failed:load_machine_until_ready:machine_load_failed:rejected/machine_load_unsupported_input",
  );
  assert.deepEqual(
    terminalWorld.requests.map((entry) => entry.action),
    ["machine_load"],
  );
  const immediateWorld = makeMachineWorld({
    initialPhase: "idle",
    loadImmediateRefusal: { state: "rejected", reasonCode: "bridge_rejected" },
  });
  const immediateResult = await runActionSlice({
    client: immediateWorld.client,
    receipts: immediateWorld.receipts,
    contract: machineCollectContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: MACHINE_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(immediateResult.state, "blocked");
  assert.equal(
    immediateResult.reasonCode,
    "slice_prerequisite_failed:load_machine_until_ready:machine_load_not_accepted:bridge_rejected",
  );
  assert.deepEqual(
    immediateWorld.requests.map((entry) => entry.action),
    ["machine_load"],
  );
});

test("a machine that never reports ready blocks the prerequisite with a named ready timeout", async () => {
  const world = makeMachineWorld({ initialPhase: "idle", readyAfterObservations: null });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: machineCollectContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: { ...MACHINE_PREREQUISITE_TIMEOUTS, readyTimeoutMs: 60, pollIntervalMs: 5 },
  });
  assert.equal(result.state, "blocked");
  assert.equal(
    result.reasonCode,
    "slice_prerequisite_failed:load_machine_until_ready:machine_ready_timeout:machine_keg_1",
  );
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["machine_load"],
  );
});

test("a non-activable snapshot is refused by name before any load_machine_until_ready frame", async () => {
  const world = makeMachineWorld({ initialPhase: "idle" });
  const base = world.client.state.snapshot;
  for (const snapshot of [
    { ...base, actionable: false },
    { ...base, activeExecution: { state: "running", reasonCode: "accepted" } },
  ]) {
    await assert.rejects(
      runContractPrerequisites({
        client: world.client,
        receipts: world.receipts,
        contract: { prerequisites: [{ kind: "load_machine_until_ready" }] },
        snapshot,
        requestIdPrefix: "probe",
        prerequisiteTimeouts: MACHINE_PREREQUISITE_TIMEOUTS,
      }),
      /slice_prerequisite_failed:load_machine_until_ready:prerequisite_player_not_actionable:load_machine_until_ready/u,
    );
  }
  assert.equal(world.requests.length, 0);
});

test("a machine target row that disappears while waiting for readiness blocks by name", async () => {
  const world = makeMachineWorld({ initialPhase: "idle", rowDisappearsAfterLoad: true });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract: machineCollectContract({ program: false }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: MACHINE_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "blocked");
  assert.equal(
    result.reasonCode,
    "slice_prerequisite_failed:load_machine_until_ready:machine_target_gone:machine_keg_1",
  );
  assert.deepEqual(
    world.requests.map((entry) => entry.action),
    ["machine_load"],
  );
});

test("a machine_collect_output prerequisite refuses missing or ambiguous loadable rows before any frame", async () => {
  for (const [initialTargets, reason] of [
    [[], "loadable_machine_missing"],
    [[LOADABLE_KEG, { ...LOADABLE_KEG, targetId: "machine_keg_2", x: 7, y: 6 }], "loadable_machine_ambiguous"],
  ]) {
    const world = makeMachineWorld({ initialPhase: "idle", initialTargets });
    const result = await runActionSlice({
      client: world.client,
      receipts: world.receipts,
      contract: machineCollectContract({ program: false }),
      terminalTimeoutMs: 1_000,
      actionableTimeoutMs: 1_000,
      prerequisiteTimeouts: MACHINE_PREREQUISITE_TIMEOUTS,
    });
    assert.equal(result.state, "blocked");
    assert.equal(result.reasonCode, `slice_prerequisite_failed:load_machine_until_ready:${reason}`);
    assert.equal(world.requests.length, 0);
  }
});

test("a machine_collect_output program contract loads and waits before Host compile, binds the ready row, and completes", async () => {
  const harness = makeMachineProgramHarness({ initialPhase: "idle", readyAfterObservations: 2 });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session: harness.session,
    contract: machineCollectContract(),
    modules: harness.modules,
    judgeCompletion: (actionId) => ({ accepted: actionId === "machine_collect_output" }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
    prerequisiteTimeouts: MACHINE_PREREQUISITE_TIMEOUTS,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "machine_output_collected");
  assert.deepEqual(
    harness.requests.map((entry) => entry.action),
    ["machine_load", "machine_collect_output"],
  );
  assert.equal(harness.programRequests.length, 1, "the compiled program is submitted once");
  assert.deepEqual(harness.programRequests[0].nodes[0].arguments, {
    x: 5,
    y: 6,
    expectedTargetId: "machine_keg_1",
  });
  const compile = harness.events.find((entry) => entry.type === "compile");
  assert.equal(compile.location, "FarmHouse");
  assert.equal(compile.revision, 3, "the program compiles against the post-ready snapshot");
  assert.equal(compile.script, 'builder.machine_collect_output({"x":5,"y":6,"expectedTargetId":"machine_keg_1"});');
  const submit = harness.events.find((entry) => entry.type === "programSubmit");
  assert.equal(submit.snapshotRevision, 3);
  assert.ok(
    harness.events.findIndex((entry) => entry.type === "programSubmit") >
      harness.events.findIndex((entry) => entry.type === "execute" && entry.action === "machine_load"),
    "the program is submitted only after the machine_load prerequisite finished",
  );
  assert.equal(result.checks.programSettled, true);
  assert.equal(result.checks.programNodeSucceeded, true);
  assert.equal(result.checks.completionContract, true);
  const complete = result.prerequisiteTrace.findLast((entry) => entry.step === "prerequisite_complete");
  assert.equal(complete.kind, "load_machine_until_ready");
  assert.equal(complete.loaded, true);
  assert.equal(complete.readyTarget.targetId, "machine_keg_1");
  assert.equal(complete.readyTarget.readyForHarvest, true);
  assert.equal(complete.readyTarget.collectOutputReady, true);
});
