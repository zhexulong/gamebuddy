import assert from "node:assert/strict";
import test from "node:test";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { runMachineCollectOutputSmoke } from "./run-stardew-native-local-player-machine-collect-output-smoke.mjs";

const CAPABILITIES = ["cancel_active_execution", "inspect_self", "machine_load", "machine_collect_output"];

const COLLECT_EVIDENCE =
  "location=Farm;target=machine-1;tile=5,6;machine=(BC)12;output=(O)395;output_stack=1;input=(O)433;ready_before=true;minutes_until_ready_before=0;inventory_output_before=0;inventory_output_after=1;held_after=none;ready_after=false;native_check_action=true";

function fixtureConfig(overrides = {}) {
  return {
    NativeLocalPlayerFixture: { Enable: true, FixtureScenario: "native_machine_coffee_load_v1" },
    DeniedActions: [],
    DeniedActionFamilies: [],
    ExperimentalActions: [],
    ...overrides,
  };
}

function liveTarget(phase) {
  const base = {
    targetId: "machine-1",
    x: 5,
    y: 6,
    qualifiedItemId: "(BC)12",
    loadInputSlot: 10,
    loadInputQualifiedItemId: "(O)433",
    loadInputStack: 5,
  };
  if (phase === "before")
    return {
      ...base,
      readyForHarvest: false,
      minutesUntilReady: 0,
      heldObjectQualifiedItemId: null,
      lastInputQualifiedItemId: null,
    };
  if (phase === "loaded")
    return {
      ...base,
      readyForHarvest: false,
      minutesUntilReady: 120,
      heldObjectQualifiedItemId: "(O)395",
      lastInputQualifiedItemId: "(O)433",
    };
  if (phase === "ready")
    return {
      ...base,
      readyForHarvest: true,
      minutesUntilReady: 0,
      heldObjectQualifiedItemId: "(O)395",
      lastInputQualifiedItemId: "(O)433",
      collectOutputReady: true,
    };
  return {
    ...base,
    readyForHarvest: false,
    minutesUntilReady: 0,
    heldObjectQualifiedItemId: null,
    lastInputQualifiedItemId: null,
    collectOutputReady: false,
  };
}

function createFake() {
  const listeners = new Set();
  let revision = 10;
  let phase = "before";
  let loadedReads = 0;
  const snapshotOf = () => ({
    revision,
    location: "Farm",
    tile: { x: 5, y: 5 },
    actionable: true,
    activeExecution: null,
    capabilities: CAPABILITIES,
    machineTargets: [liveTarget(phase)],
  });
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot: snapshotOf() },
    observe: async () => {
      // Real game time advances the processing keg to ready after the
      // loaded postcondition is read.
      if (phase === "loaded") {
        loadedReads += 1;
        if (loadedReads >= 2) phase = "ready";
      }
      const snapshot = snapshotOf();
      client.state.snapshot = snapshot;
      return snapshot;
    },
    execute: async ({ requestId, action }) => {
      const executionId = `execution-${action}`;
      revision += 1;
      const receipt = { requestId, executionId, state: "accepted", reasonCode: "accepted", revision };
      publish(receipt);
      if (action === "machine_load") {
        phase = "loaded";
        publish({ ...receipt, state: "succeeded", reasonCode: "machine_coffee_loaded", revision });
      } else if (action === "machine_collect_output" && phase === "after") {
        // The stale re-send: the keg was emptied, so the same target has nothing to collect.
        const refused = {
          requestId,
          executionId: "execution-machine_collect_output-stale",
          state: "rejected",
          reasonCode: "machine_collect_target_not_ready",
          revision,
        };
        publish(refused);
        return refused;
      } else if (action === "machine_collect_output") {
        phase = "after";
        publish({
          ...receipt,
          state: "succeeded",
          reasonCode: "machine_coffee_collected",
          revision,
          evidence: { detail: COLLECT_EVIDENCE },
        });
      } else {
        throw new Error(`unexpected_action:${action}`);
      }
      return receipt;
    },
    onFact: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const publish = (payload) => {
    for (const listener of listeners) listener({ type: "execution_receipt", payload });
  };
  return client;
}

test("machine-collect runner passes the load-to-collect lifecycle", async () => {
  const client = createFake();
  const receipts = [];
  client.onFact((fact) => {
    if (fact.type === "execution_receipt") receipts.push(fact.payload);
  });
  const result = await runMachineCollectOutputSmoke(client, receipts, fixtureConfig(), { readyTimeoutMs: 5_000 });
  assert.equal(result.state, "passed");
  assert.equal(result.reasonCode, "machine_coffee_collected");
  assert.equal(result.loadReceipt.reasonCode, "machine_coffee_loaded");
  assert.equal(result.collectReceipt.state, "succeeded");
  assert.equal(result.evidence.machine, "(BC)12");
  assert.equal(result.evidence.held_after, "none");
  assert.equal(result.reread.heldObjectQualifiedItemId, null);
  assert.equal(result.reread.readyForHarvest, false);
  assert.equal(result.reread.collectOutputReady, false);
  assert.ok(result.durationMs >= 0);
});

test("machine-collect runner rejects a mismatched fixture scenario", async () => {
  const client = createFake();
  // The template refuses the wrong scenario before a request, and it returns that refusal rather than throwing: a
  // block is what the batch reads as a failed run, and a throw would escape the result line it is judged on.
  const result = await runMachineCollectOutputSmoke(
    client,
    [],
    fixtureConfig({ NativeLocalPlayerFixture: { Enable: true, FixtureScenario: "native_machine_inspect_v1" } }),
  );
  assert.equal(result.state, "blocked");
  // `validateNativeLocalFixtureConfig` splits the two causes: a malformed fixture section is
  // `native_local_<action>_fixture_config_invalid`, and a WELL-FORMED fixture armed with another scenario is the
  // narrower `native_local_<action>_fixture_scenario_mismatch:<found>` (native-local-runner-primitives.mjs:251-253).
  // This config is the second: the shape holds, the scenario is not the one this gate arms.
  assert.equal(
    result.reasonCode,
    "native_local_machine_collect_output_fixture_scenario_mismatch:native_machine_inspect_v1",
  );
});
