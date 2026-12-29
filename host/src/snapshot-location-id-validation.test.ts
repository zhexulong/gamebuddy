import assert from "node:assert/strict";
import test from "node:test";

import {
  diagnoseBridgeMessage,
  newEnvelope,
  type Scope,
  type Snapshot,
  validateBridgeMessage,
} from "./extensions/stardew/bridge/protocol.js";

const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
};

const snapshot: Snapshot = {
  revision: 4,
  location: "Farm",
  tile: { x: 10, y: 11 },
  discoveryRadius: 6,
  stamina: 270,
  exhausted: false,
  health: 100,
  actionable: true,
  capabilities: ["move_to_tile"],
  catalogRevision: 1,
  enabledActionIds: ["move_to_tile"],
  presentationLocale: "en-US",
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
  activeExecution: null,
};

const now = 1_700_000_000_000;

test("snapshot and snapshot_delta accept optional canonical locationId and reject non-string values", () => {
  const accepted = newEnvelope("snapshot", scope, { ...snapshot, locationId: "Farm" }, "snapshot_location_id_01", now);
  assert.equal(validateBridgeMessage(accepted, scope, now), null);
  const nullable = newEnvelope("snapshot", scope, { ...snapshot, locationId: null }, "snapshot_location_id_02", now);
  assert.equal(validateBridgeMessage(nullable, scope, now), null);
  for (const locationId of [1, true, { name: "Farm" }]) {
    const envelope = newEnvelope("snapshot", scope, { ...snapshot, locationId }, "snapshot_location_id_bad", now);
    assert.equal(validateBridgeMessage(envelope, scope, now), "invalid_snapshot");
  }

  const delta = newEnvelope(
    "snapshot_delta",
    scope,
    { ...snapshot, spatialRevision: 4, locationId: "Farm", locationDisplayName: "农场" },
    "snapshot_delta_location_id_01",
    now,
  );
  assert.equal(validateBridgeMessage(delta, scope, now), null);
  const badDelta = newEnvelope(
    "snapshot_delta",
    scope,
    { ...snapshot, spatialRevision: 4, locationId: 3 },
    "snapshot_delta_location_id_bad",
    now,
  );
  assert.equal(validateBridgeMessage(badDelta, scope, now), "invalid_snapshot_delta");
  assert.equal(diagnoseBridgeMessage(badDelta, scope, now), "invalid_snapshot_delta:locationId");
});
