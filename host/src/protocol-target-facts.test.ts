import assert from "node:assert/strict";
import test from "node:test";

import { diagnoseBridgeMessage, newEnvelope, type Scope, type Snapshot } from "./extensions/stardew/bridge/protocol.js";
import {
  isMineEntranceTargetFact,
  isToolSlotFact,
  isWorldObjectTargetFact,
} from "./extensions/stardew/bridge/protocol-target-facts.js";

/** One world-object row, spelled the way the Mod's `BridgeWorldObjectTarget` writes it. */
function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    targetId: "placed_furniture_0123456789abcdef",
    kind: "placed_furniture",
    location: "FarmHouse",
    x: 4,
    y: 5,
    slot: -1,
    qualifiedItemId: "(F)1396",
    displayName: "Oak Chair",
    rotation: 1,
    rotations: 4,
    ...overrides,
  };
}

test("a placed furniture row carries its live rotation and its own cycle", () => {
  assert.equal(isWorldObjectTargetFact(row()), true);
  assert.equal(isWorldObjectTargetFact(row({ rotation: 0, rotations: 2 })), true);
  assert.equal(isWorldObjectTargetFact(row({ rotation: 3, rotations: 4 })), true);
});

test("a non-furniture row carries null, not a sentinel that reads as a value", () => {
  for (const kind of [
    "placement_candidate",
    "removable_object",
    "non_removable_object",
    "breakable_container",
    "empty_pedestal",
  ]) {
    assert.equal(
      isWorldObjectTargetFact(row({ kind, rotation: null, rotations: null })),
      true,
      `${kind} with explicit null is the absence this row is allowed to publish`,
    );
    // The falsifier: 0 is a LEGAL rotation, so a 0 or -1 sentinel would be read as a real value by any
    // caller. Only the explicit null is accepted for a kind that has no rotation at all.
    assert.equal(
      isWorldObjectTargetFact(row({ kind, rotation: 0, rotations: 0 })),
      false,
      `${kind} rotation sentinel 0`,
    );
    assert.equal(isWorldObjectTargetFact(row({ kind, rotation: -1, rotations: -1 })), false, `${kind} sentinel -1`);
  }
});

test("a furniture row without the rotation fact is refused rather than published without it", () => {
  assert.equal(isWorldObjectTargetFact(row({ rotation: null })), false);
  assert.equal(isWorldObjectTargetFact(row({ rotations: null })), false);
  const { rotation: _rotation, ...withoutRotation } = row();
  assert.equal(isWorldObjectTargetFact(withoutRotation), false);
});

test("the rotation values are the engine's own, not any integer", () => {
  assert.equal(isWorldObjectTargetFact(row({ rotation: 4 })), false, "currentRotation is 0..3");
  assert.equal(isWorldObjectTargetFact(row({ rotation: -1 })), false);
  assert.equal(isWorldObjectTargetFact(row({ rotations: 5 })), false, "cycles are Data/Furniture's 0, 2 or 4");
  assert.equal(isWorldObjectTargetFact(row({ rotation: 1.5 })), false);
  assert.equal(isWorldObjectTargetFact(row({ rotation: "1" })), false);
});

/** One tool slot, spelled the way the Mod's `BridgeToolSlot` writes it. */
function toolSlot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { slot: 2, label: "(T)Hoe", upgradeLevel: 0, category: "hoe", ...overrides };
}

test("a tool slot carries the ceiling it reaches and refuses a number the ladder cannot produce", () => {
  assert.equal(isToolSlotFact(toolSlot()), true, "the four fields every Mod has always sent");
  assert.equal(isToolSlotFact(toolSlot({ chargeCeiling: 1, reaching: true })), true, "an enchanted basic hoe");
  assert.equal(isToolSlotFact(toolSlot({ chargeCeiling: 4, reaching: false })), true, "an iridium tool");
  assert.equal(isToolSlotFact(toolSlot({ chargeCeiling: 5 })), false, "the engine's ladder stops at 4");
  assert.equal(isToolSlotFact(toolSlot({ chargeCeiling: -1 })), false);
  assert.equal(isToolSlotFact(toolSlot({ chargeCeiling: 1.5 })), false);
  assert.equal(isToolSlotFact(toolSlot({ chargeCeiling: "1" })), false);
  assert.equal(isToolSlotFact(toolSlot({ reaching: "yes" })), false, "a flag is a boolean, not a word");
  assert.equal(isToolSlotFact(toolSlot({ chargeTiles: 3 })), false, "an undeclared key is still refused by name");
});

/** One mine ladder row, spelled the way the Mod's `BridgeMineEntranceTarget` writes it. */
function ladderRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    targetId: "mine_entrance_0123456789abcdef",
    x: 10,
    y: 3,
    kind: "exit",
    ...overrides,
  };
}

test("a mine ladder row states which way it goes, or it is not a row", () => {
  // MEASURED round f4c1fc76 (2026-12-08): a floor published its way out (tile 115) and its way down (tile 173) in ONE family
  // with no way to tell them apart, so the companion pressed the exit ladder with `exit_mine` and the engine's own
  // `ExitMine` question took her to the surface. `deepestMineAtLeast: 2` was unreachable for that reason alone - the two
  // actions that consume these rows are mutually exclusive, so a row that does not name its kind cannot be chosen from.
  assert.equal(isMineEntranceTargetFact(ladderRow()), true);
  assert.equal(isMineEntranceTargetFact(ladderRow({ kind: "descent" })), true);
  assert.equal(isMineEntranceTargetFact(ladderRow({ kind: "entrance" })), true);
  assert.equal(
    isMineEntranceTargetFact(ladderRow({ kind: undefined })),
    false,
    "the id alone does not say which ladder this is",
  );
  assert.equal(
    isMineEntranceTargetFact(ladderRow({ kind: "mine_ladder_up" })),
    false,
    "the map's own fixedInteractionPoints word is not this family's vocabulary",
  );
  assert.equal(isMineEntranceTargetFact(ladderRow({ kind: "Exit" })), false, "the vocabulary is closed and lowercase");
  assert.equal(isMineEntranceTargetFact(ladderRow({ kind: 115 })), false, "a kind is a word, not the tile index");
});

test("an invalid worldObjectTargets row names the entry index and keys instead of bare family only", () => {
  const scope: Scope = {
    integrationId: "stardew",
    saveId: "save_01",
    worldId: "world_01",
    playerId: "player_01",
    companionId: "companion_01",
  };
  const now = 1_700_000_000_000;
  const snapshot: Snapshot = {
    revision: 12,
    location: "FarmHouse",
    tile: { x: 10, y: 11 },
    discoveryRadius: 6,
    stamina: 270,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: ["move_to_tile"],
    catalogRevision: 3,
    enabledActionIds: ["move_to_tile"],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    activeExecution: null,
  };
  const frame = newEnvelope(
    "snapshot",
    scope,
    { ...snapshot, worldObjectTargets: [row({ rotation: 4 })] } as unknown as Snapshot,
    "snapshot_world_object_01",
    now,
  );
  assert.match(diagnoseBridgeMessage(frame, scope, now) ?? "", /^invalid_snapshot:worldObjectTargets:entry0:keys=/u);
});
