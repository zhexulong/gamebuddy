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

test("snapshot maxStamina and maxHealth are optional positive finite numbers and flow through deltas", () => {
  const snapshotEnvelope = (overrides: Record<string, unknown>, id: string) =>
    newEnvelope("snapshot", scope, { ...snapshot, ...overrides }, id, now);

  for (const field of ["maxStamina", "maxHealth"] as const) {
    for (const valid of [45, 270.5]) {
      const accepted = snapshotEnvelope({ [field]: valid }, `snapshot_${field}_valid`);
      assert.equal(validateBridgeMessage(accepted, scope, now), null);
      assert.equal(diagnoseBridgeMessage(accepted, scope, now), "accepted");
    }
    const nullable = snapshotEnvelope({ [field]: null }, `snapshot_${field}_null`);
    assert.equal(validateBridgeMessage(nullable, scope, now), null);

    for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "270", {}, true]) {
      const refused = snapshotEnvelope({ [field]: invalid }, `snapshot_${field}_invalid`);
      assert.equal(
        validateBridgeMessage(refused, scope, now),
        "invalid_snapshot",
        `${field} must reject ${String(invalid)}`,
      );
      assert.equal(
        diagnoseBridgeMessage(refused, scope, now),
        `invalid_snapshot:${field}`,
        `the diagnostic must name ${field} for ${String(invalid)}`,
      );
    }

    const deltaAccepted = newEnvelope(
      "snapshot_delta",
      scope,
      { ...snapshot, spatialRevision: 4, [field]: 270 },
      `snapshot_delta_${field}_valid`,
      now,
    );
    assert.equal(validateBridgeMessage(deltaAccepted, scope, now), null);
    const deltaRefused = newEnvelope(
      "snapshot_delta",
      scope,
      { ...snapshot, spatialRevision: 4, [field]: 0 },
      `snapshot_delta_${field}_invalid`,
      now,
    );
    assert.equal(validateBridgeMessage(deltaRefused, scope, now), "invalid_snapshot_delta");
    assert.equal(diagnoseBridgeMessage(deltaRefused, scope, now), `invalid_snapshot_delta:${field}`);
  }
});
