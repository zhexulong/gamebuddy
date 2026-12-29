import assert from "node:assert/strict";
import test from "node:test";
import {
  diagnoseBridgeMessage,
  newEnvelope,
  type Scope,
  validateBridgeMessage,
} from "./extensions/stardew/bridge/protocol.js";

const SCOPE: Scope = Object.freeze({
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
});

test("diagnoseBridgeMessage names the failing clause for world_fact while validateBridgeMessage keeps wire code", () => {
  const now = 1_700_000_000_000;
  const badWorldFact = newEnvelope(
    "world_fact",
    SCOPE,
    {
      eventId: "ev_1",
      sourceEventId: "src_1",
      kind: "day_started",
      observedTick: 10,
      revision: -1,
      payload: { day: 1 },
    },
    "wf_1",
    now,
  );
  assert.equal(validateBridgeMessage(badWorldFact, SCOPE, now), "invalid_world_fact");
  assert.equal(diagnoseBridgeMessage(badWorldFact, SCOPE, now), "invalid_world_fact:revision");
});

test("diagnoseBridgeMessage names the nested failing clause for semantic_event and execution_receipt", () => {
  const now = 1_700_000_000_000;
  const badSemantic = newEnvelope(
    "semantic_event",
    SCOPE,
    {
      kind: "execution_started",
      revision: 1,
      activeExecution: null,
      reasonCode: "ok",
      bodyTrace: {
        category: "execution_started",
        executionId: "exec_1",
        requestId: "req_1",
        tick: -5,
        revision: 1,
        origin: { kind: "standalone" },
      },
    },
    "se_1",
    now,
  );
  assert.equal(validateBridgeMessage(badSemantic, SCOPE, now), "invalid_semantic_event");
  assert.equal(diagnoseBridgeMessage(badSemantic, SCOPE, now), "invalid_semantic_event:bodyTrace:tick");

  const badReceipt = newEnvelope(
    "execution_receipt",
    SCOPE,
    {
      executionId: "exec_1",
      requestId: "req_1",
      actionId: "move_to_tile",
      state: "succeeded",
      reasonCode: "ok",
      origin: { kind: "standalone" },
      revision: 1,
      evidence: null,
      chore: 123,
    },
    "rc_1",
    now,
  );
  assert.equal(validateBridgeMessage(badReceipt, SCOPE, now), "invalid_receipt");
  assert.equal(diagnoseBridgeMessage(badReceipt, SCOPE, now), "invalid_receipt:keys_unexpected:chore");
});
