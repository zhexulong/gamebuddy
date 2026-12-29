import assert from "node:assert/strict";
import test from "node:test";

import { diagnoseBridgeMessage, newEnvelope, type Scope, type Snapshot } from "./extensions/stardew/bridge/protocol.js";

/**
 * A DOOR ROW MAY CARRY WHOSE DOOR IT IS AND WHETHER IT OPENS - AND A WARP ROW MAY NOT.
 *
 * <p>
 * MEASURED `multiplayer-loop-460e2549` frame 562: one farm snapshot published four doorways - the ruined greenhouse's
 * (listed FIRST, at `28,15`), the farmhouse's, a cabin's (`FarmHouse9efb61e8-…`) and a barn's (`Barn57eb60f0-…`) - and
 * nothing on any row said which building it belonged to in words a model can use, whether it opened that day, or that
 * `FarmHouse<uuid>` and `FarmHouse` are the same kind of thing. She matched a row by coordinate, walked to the ruined
 * greenhouse's door and took a `door_gate_refused`.
 * </p>
 *
 * <p>
 * THE KEY LIST IS PER FAMILY, and that is the negative this file exists for. `warps` and `doorTargets` share a row SHAPE
 * (`isTransitionRowShape`), not a vocabulary: a warp is a map edge, has no building, no readable label and no entrance
 * gate. So a `warps` row that carries `displayName` is REFUSED - which keeps "the door row grew four facts" from becoming
 * "the shared row grew four facts", the shape the next producer would fill with whatever it had.
 * </p>
 *
 * <p>
 * AND A REASON IS OWED EXACTLY WHEN THE VERDICT IS `false`. `enterable` absent means NOT MEASURED (the engine's own
 * `ccDoorUnlock`, Caroline-hearts and locker arms are gates the Mod does not restate), so a lone reason would be a reason
 * for nothing and a `true` beside one would be two answers to one question.
 * </p>
 */
const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
};

const now = 1_700_000_000_000;

const snapshot: Snapshot = {
  revision: 11,
  location: "Farm",
  tile: { x: 52, y: 16 },
  discoveryRadius: 6,
  stamina: 270,
  exhausted: false,
  health: 100,
  actionable: true,
  capabilities: ["enter_exit"],
  catalogRevision: 1,
  enabledActionIds: ["enter_exit"],
  presentationLocale: "en-US",
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
  activeExecution: null,
};

const door = { sourceX: 28, sourceY: 15, targetLocation: "Greenhouse", targetX: 10, targetY: 23 };

const verdictOf = (overrides: Record<string, unknown>): string | null =>
  diagnoseBridgeMessage(
    newEnvelope("snapshot", scope, { ...snapshot, ...overrides } as Snapshot, "door_row_snapshot_01", now),
    scope,
    now,
  );

test("door rows carry their readable name and entrance verdict, and warp rows do not", () => {
  // THE MEASURED ROW: a ruined greenhouse's doorway, named and refused.
  assert.equal(
    verdictOf({
      doorTargets: [
        {
          ...door,
          displayName: "Greenhouse",
          buildingType: "Greenhouse",
          enterable: false,
          notEnterableReason: "greenhouse_ruined",
        },
      ],
    }),
    "accepted",
    "the fact that ends the walk is accepted on the row she reads it from",
  );
  // THE SHAPE THAT ALREADY SHIPPED still validates, so an older Mod is not refused by the newer list.
  assert.equal(verdictOf({ doorTargets: [door] }), "accepted");
  // THE LABEL AND THE KIND ARE SEPARATE FACTS, and each is optional: a localized label beside the type key.
  assert.equal(
    verdictOf({ doorTargets: [{ ...door, displayName: "温室", buildingType: "Greenhouse", enterable: true }] }),
    "accepted",
  );

  // ⛔ THE NEGATIVE: the same members on a `warps` row are refused, by family.
  assert.equal(
    verdictOf({ warps: [{ ...door, displayName: "Greenhouse" }] }),
    "invalid_snapshot:warps",
    "a warp is a map edge: it has no building to name and the door vocabulary must not leak into its key list",
  );
  assert.equal(
    verdictOf({ doorTargets: [{ ...door, enterable: false, notEnterableReason: "greenhouse_ruined" }], warps: [] }),
    "accepted",
    "and the door family still accepts what the warp family refuses - the lists are per family, not `wider now`",
  );

  // A REASON WITHOUT THE VERDICT IT EXPLAINS, and a verdict the wire cannot state.
  assert.equal(
    verdictOf({ doorTargets: [{ ...door, notEnterableReason: "greenhouse_ruined" }] }),
    "invalid_snapshot:doorTargets",
  );
  assert.equal(
    verdictOf({ doorTargets: [{ ...door, enterable: true, notEnterableReason: "greenhouse_ruined" }] }),
    "invalid_snapshot:doorTargets",
  );
  assert.equal(verdictOf({ doorTargets: [{ ...door, enterable: "yes" }] }), "invalid_snapshot:doorTargets");
  // A BLANK REASON IS NO REASON, and a name that is not a name is refused rather than printed.
  assert.equal(
    verdictOf({ doorTargets: [{ ...door, enterable: false, notEnterableReason: "" }] }),
    "invalid_snapshot:doorTargets",
  );
  assert.equal(verdictOf({ doorTargets: [{ ...door, displayName: "" }] }), "invalid_snapshot:doorTargets");
  // THE CLOSED LIST IS STILL CLOSED: a plausible member this wire has not declared is refused by name.
  assert.equal(
    verdictOf({ doorTargets: [{ ...door, enterableReason: "greenhouse_ruined" }] }),
    "invalid_snapshot:doorTargets",
  );
});
