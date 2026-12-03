import assert from "node:assert/strict";
import test from "node:test";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { runBaitCrabPotSmoke } from "./run-stardew-native-local-player-bait-crab-pot-smoke.mjs";

const target = {
  targetId: "crab_pot_0123456789abcdef",
  x: 2,
  y: 1,
  location: "Farm",
  qualifiedItemId: "(O)710",
  displayName: "Crab Pot",
  ownerId: "owner",
  readyToCollect: false,
  needsBait: true,
};

/** The bait's pack slot: PACK state, which the pot row no longer claims. */
const bait = { slot: 4, qualifiedItemId: "(O)685", displayName: "Bait", stack: 1 };

const config = {
  DeniedActions: [],
  DeniedActionFamilies: [],
  ExperimentalActions: [],
  NativeLocalPlayerFixture: {
    Enable: true,
    Bootstrap: { Enable: false },
    FixtureScenario: "native_bait_crab_pot_v1",
  },
  SaveId: "save",
  WorldId: "world",
  PlayerId: "player",
  CompanionId: "companion",
  PipeName: "pipe",
  BridgeToken: "token",
};

test("bait-crab-pot runner uses shared dispatch and fresh result reread", async () => {
  let snapshot = {
    revision: 1,
    location: "Farm",
    tile: { x: 1, y: 1 },
    actionable: true,
    activeExecution: null,
    capabilities: ["cancel_active_execution", "bait_crab_pot"],
    inventoryItemFacts: [bait],
    crabPotTargets: [target],
    baitCrabPotResultTargets: [],
  };
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot },
    observe: async () => snapshot,
    execute: async (request) => {
      assert.equal(request.action, "bait_crab_pot");
      if (snapshot.revision !== 1) {
        // The stale re-send: the one Bait was spent, so the same target is no longer bailable.
        return {
          requestId: request.requestId,
          executionId: "bait-execution-stale",
          state: "rejected",
          reasonCode: "bait_crab_pot_target_unavailable",
          revision: snapshot.revision,
        };
      }
      assert.equal(request.expectedRevision, 1);
      assert.deepEqual(request.args, {
        slot: 4,
        x: 2,
        y: 1,
        expectedQualifiedItemId: "(O)685",
        expectedTargetId: target.targetId,
      });
      snapshot = {
        ...snapshot,
        revision: 2,
        crabPotTargets: [{ ...target, needsBait: false }],
        baitCrabPotResultTargets: [
          {
            targetId: target.targetId,
            location: target.location,
            slot: bait.slot,
            x: target.x,
            y: target.y,
            qualifiedItemId: "(O)710",
            displayName: "Crab Pot",
            baitQualifiedItemId: "(O)685",
            ownerId: "owner",
            baitStack: 1,
          },
        ],
      };
      client.state.snapshot = snapshot;
      return {
        requestId: request.requestId,
        executionId: "bait-execution",
        state: "succeeded",
        reasonCode: "crab_pot_baited",
        revision: 2,
        evidence: {
          detail:
            "source=(O)685;pot=(O)710;bait_before=none;bait_after=(O)685;x=2;y=1;target=crab_pot_0123456789abcdef;slot=4;inventory_before=1;inventory_after=0;owner=owner",
        },
      };
    },
  };

  const result = await runBaitCrabPotSmoke(client, [], config, { terminalTimeoutMs: 1_000 });
  assert.equal(result.state, "passed");
  assert.equal(result.receipt.reasonCode, "crab_pot_baited");
  assert.equal(result.result.targetId, "crab_pot_0123456789abcdef");
});
