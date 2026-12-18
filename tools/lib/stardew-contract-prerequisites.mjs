/**
 * The prerequisites a contract may declare before its judged action.
 *
 * WHY THIS EXISTS. A fixture scenario is allowed to start the actor inside the FarmHouse while the action's own
 * targets live on the Farm, and the published target families are distance-gated - a crop, seed tile, rock or NPC
 * on the Farm is not discoverable from inside the house. The hand-written runners each opened with the same prelude:
 * observe, wait until actionable, travel to the Farm through production `move_to_tile`/`enter_exit`, then observe
 * again before choosing the target. A contract could not state that prelude, so every such action stayed on a
 * hand-written runner even though the judged action and its postcondition were already data.
 *
 * WHAT THIS OWNS. One table of supported prerequisite kinds and the execution of one prerequisite over a real
 * bridge session. The kind table is the single authority for:
 *   - which production bridge actions a kind dispatches (`requiredActions`), which the contract schema checks
 *     against the fixture's own action list;
 *   - the production helper that performs it.
 *
 * NO FAKE-WORLD PROBES. The prerequisite dispatches the class's real production helper
 * (`travelToFarmViaEnterExit`: resolve the unique Farm warp, walk adjacent through `move_to_tile`, exit through
 * `enter_exit`, wait for the terminal and a fresh actionable Farm snapshot). Nothing here invents target
 * coordinates or bypasses the Mod's admission: every frame goes through `executeFresh` against the observation it
 * was computed from, and the returned snapshot is what the contract's discovery/row bindings are evaluated
 * against.
 *
 * A `travel_to_farm` PREREQUISITE IS IDEMPOTENT. An actor already on the Farm dispatches no frame and keeps the
 * observed snapshot; the runner preludes all guarded their travel the same way.
 *
 * A `sit_on_seat` PREREQUISITE SEATS THE ACTOR FIRST. An action whose own postcondition needs the actor already
 * sitting (`stand_up`) names that kind; it selects the same `placed_furniture`/`(F)0` row the `sit_seat` contract
 * discovers from `worldObjectTargets`, dispatches production `sit_seat` through `executeFresh`, requires the
 * `seated` terminal, and waits for a fresh actionable snapshot with no active execution before the judged frame.
 *
 * A `walk_adjacent_to_warp` PREREQUISITE STANDS BESIDE A TRANSITION SOURCE FIRST. `enter_exit` takes the SOURCE
 * tile of the map's own door or warp (`targetFamily: "warps"`) and refuses a request more than one tile away, so a
 * contract starting the actor elsewhere declares this kind. It selects the first usable row from the fresh `warps`
 * snapshot under the same discovery fields the contract binds, walks adjacent through production `move_to_tile`
 * (dispatching no frame when already adjacent), waits for the terminal and a fresh actionable snapshot, and returns
 * that snapshot only while its discovery still resolves the chosen warp.
 *
 * A `load_machine_until_ready` PREREQUISITE LOADS ONE MACHINE AND WAITS FOR ITS OWN CLOCK. `machine_collect_output`
 * only collects a ready machine, while its fixture stages an idle machine and the input stack. This kind selects the
 * one loadable row from `machineTargets` through the `machine_load` discovery fields (x/y, loadInputSlot,
 * loadInputQualifiedItemId, loadInputStack, targetId), dispatches production `machine_load` through `executeFresh`,
 * requires its `machine_input_loaded` terminal, then polls fresh actionable observations until that same target row
 * reports ready (`readyForHarvest`, `minutesUntilReady == 0`, `collectOutputReady`) or the ready timeout refuses it. A
 * snapshot whose own discovery already binds a ready row dispatches no frame and is returned as it stands.
 */

import { fixtureActions } from "../../packages/stardew-tooling/src/stardew-native-local-player-fixture.mjs";
import { tilesAdjacent, travelToFarmViaEnterExit } from "./native-local-runner-primitives.mjs";
import {
  assertRequiredCapabilities,
  executeFresh,
  observeFresh,
  summarizeReceipt,
  waitForActionable,
  waitForFreshSnapshot,
  waitForTerminal,
} from "./stardew-native-smoke-harness-v1.mjs";

const PREREQUISITE_KEYS = Object.freeze(["kind"]);

/**
 * Validate a contract's prerequisite declarations against the supported kinds and the fixture's armed actions.
 *
 * Refusals are reported through the contract loader's own `fail`, so every refusal carries the schema's
 * `smoke_contract_` name and code rather than a second error vocabulary here.
 */
export function validatePrerequisiteDeclarations(prerequisites, facts, { assertKeys, fail }) {
  const { actionId } = facts;
  if (prerequisites === undefined) return Object.freeze([]);
  if (!Array.isArray(prerequisites) || prerequisites.length === 0) fail("prerequisites_invalid", actionId);
  const kinds = [];
  const seen = new Set();
  for (const entry of prerequisites) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) fail("prerequisites_invalid", actionId);
    assertKeys(entry, PREREQUISITE_KEYS, "prerequisites[]");
    if (typeof entry.kind !== "string" || entry.kind.trim().length === 0) fail("prerequisite_kind_missing", actionId);
    const kind = entry.kind;
    if (!Object.hasOwn(PREREQUISITE_KINDS, kind)) fail("prerequisite_kind_unsupported", `${actionId}:${kind}`);
    if (seen.has(kind)) fail("prerequisite_duplicate_kind", `${actionId}:${kind}`);
    seen.add(kind);
    kinds.push(kind);
  }
  const armedActions = facts.fixtureActions ?? fixtureActions(actionId);
  return Object.freeze(
    kinds.map((kind) => {
      const spec = PREREQUISITE_KINDS[kind];
      const missing = spec.requiredActions.filter((action) => !armedActions.includes(action));
      if (missing.length > 0) fail("prerequisite_action_not_armed", `${actionId}:${kind}:${missing.join(",")}`);
      if (spec.targetFamily !== undefined && facts.targetFamily !== spec.targetFamily)
        fail("prerequisite_target_family_unsupported", `${actionId}:${kind}:${String(facts.targetFamily ?? "none")}`);
      return Object.freeze({ kind });
    }),
  );
}

/** The timeouts the hand-written preludes used for the same helpers and waits. */
export const PREREQUISITE_TIMEOUTS = Object.freeze({
  stabilizeTimeoutMs: 10_000,
  terminalTimeoutMs: 15_000,
  readyTimeoutMs: 180_000,
  pollIntervalMs: 250,
});

async function travelToFarm({
  client,
  receipts,
  snapshot,
  trace,
  requestIdPrefix,
  stabilizeTimeoutMs,
  terminalTimeoutMs,
}) {
  if (snapshot.location === "Farm") {
    trace.push({
      step: "prerequisite_complete",
      kind: "travel_to_farm",
      location: snapshot.location,
      revision: snapshot.revision,
      travelled: false,
    });
    return snapshot;
  }
  const dispatch = async (phase, action, args, current) => {
    if (current.actionable !== true || current.activeExecution != null)
      throw new Error(`prerequisite_player_not_actionable:${phase}`);
    const requestId = `${requestIdPrefix}_travel_to_farm_${phase}_${Date.now()}_${trace.length}`;
    const accepted = await executeFresh(client, {
      requestId,
      idempotencyKey: `${requestId}_idem`,
      action,
      args,
      snapshot: current,
    });
    trace.push({
      step: "prerequisite_dispatch",
      kind: "travel_to_farm",
      phase,
      action,
      args,
      requestId,
      receipt: summarizeReceipt(accepted),
    });
    return accepted;
  };
  const arrived = await travelToFarmViaEnterExit({
    client,
    receipts,
    snapshot,
    dispatch,
    stabilizeTimeoutMs,
    terminalTimeoutMs,
    moveFailurePrefix: "prerequisite_move_to_farm_warp_failed",
    travelFailurePrefix: "prerequisite_travel_failed",
    checkArrival: (latest) =>
      latest.actionable === true && latest.activeExecution == null && latest.location !== snapshot.location,
  });
  trace.push({
    step: "prerequisite_complete",
    kind: "travel_to_farm",
    location: arrived.location,
    revision: arrived.revision,
    travelled: true,
  });
  return arrived;
}

/**
 * The seat row `sit_on_seat` selects, matching `contracts/smoke/sit_seat.json`'s discovery.
 */
export const SIT_ON_SEAT_SELECTION = Object.freeze({
  source: "worldObjectTargets",
  requiredFields: Object.freeze(["targetId", "kind", "location", "x", "y", "qualifiedItemId"]),
  require: Object.freeze({ kind: "placed_furniture", qualifiedItemId: "(F)0" }),
});

function selectSeatRow(snapshot) {
  const entries = snapshot?.[SIT_ON_SEAT_SELECTION.source];
  if (!Array.isArray(entries)) return null;
  return (
    entries.find((row) => {
      if (row === null || typeof row !== "object" || Array.isArray(row)) return false;
      for (const field of SIT_ON_SEAT_SELECTION.requiredFields) {
        const value = row[field];
        if (value === undefined || value === null || value === "") return false;
      }
      for (const [field, expected] of Object.entries(SIT_ON_SEAT_SELECTION.require)) {
        if (row[field] !== expected) return false;
      }
      return (
        typeof row.targetId === "string" &&
        row.targetId.length > 0 &&
        typeof row.location === "string" &&
        row.location.length > 0 &&
        Number.isSafeInteger(row.x) &&
        Number.isSafeInteger(row.y)
      );
    }) ?? null
  );
}

async function sitOnSeat({
  client,
  receipts,
  snapshot,
  trace,
  requestIdPrefix,
  stabilizeTimeoutMs,
  terminalTimeoutMs,
}) {
  if (snapshot?.actionable !== true || snapshot.activeExecution != null)
    throw new Error("prerequisite_player_not_actionable:sit_on_seat");
  const seat = selectSeatRow(snapshot);
  if (seat === null) throw new Error("seat_missing");
  const args = { x: seat.x, y: seat.y, expectedTargetId: seat.targetId };
  const requestId = `${requestIdPrefix}_sit_on_seat_${Date.now()}_${trace.length}`;
  const accepted = await executeFresh(client, {
    requestId,
    idempotencyKey: `${requestId}_idem`,
    action: "sit_seat",
    args,
    snapshot,
  });
  trace.push({
    step: "prerequisite_dispatch",
    kind: "sit_on_seat",
    phase: "sit_seat",
    action: "sit_seat",
    args,
    requestId,
    receipt: summarizeReceipt(accepted),
  });
  if (accepted.state !== "accepted") throw new Error(`seat_not_accepted:${accepted.reasonCode}`);
  const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
  if (terminal.state !== "succeeded" || terminal.reasonCode !== "seated")
    throw new Error(`seat_refused:${terminal.state}/${terminal.reasonCode}`);
  const after = await waitForFreshSnapshot(client, {
    minRevision: Number.isSafeInteger(terminal.revision) ? terminal.revision : 0,
    timeoutMs: stabilizeTimeoutMs,
    requireActionable: true,
    check: (latest) => latest.actionable === true && latest.activeExecution == null,
  });
  trace.push({
    step: "prerequisite_complete",
    kind: "sit_on_seat",
    target: {
      targetId: seat.targetId,
      x: seat.x,
      y: seat.y,
      location: seat.location,
      qualifiedItemId: seat.qualifiedItemId,
    },
    location: after.location,
    revision: after.revision,
    seated: true,
  });
  return after;
}

/**
 * The row selection `walk_adjacent_to_warp` performs from `snapshot.warps`, matching the discovery a truthful
 * `enter_exit` contract declares: the first row carrying the source and destination fields of a warp, which must
 * also be usable.
 */
export const WALK_ADJACENT_TO_WARP_SELECTION = Object.freeze({
  source: "warps",
  cardinality: "at_least_one",
  select: "first",
  requiredFields: Object.freeze(["sourceX", "sourceY", "targetLocation", "targetX", "targetY"]),
  require: Object.freeze({}),
});

/** Whether a row carries every required non-empty field and matches the contract discovery's `require` values. */
function rowMatchesDiscovery(row, { requiredFields, require: expected }) {
  if (row === null || typeof row !== "object" || Array.isArray(row)) return false;
  for (const field of requiredFields) {
    const value = row[field];
    if (value === undefined || value === null || value === "") return false;
    if (typeof value === "string" && value.length === 0) return false;
  }
  for (const [field, wanted] of Object.entries(expected)) if (row[field] !== wanted) return false;
  return true;
}

/**
 * A real usable warp row: publishable integer coordinates (an edge exit's SOURCE may be -1; its destination may
 * not), a destination name, and `accessible` not literally false - absent is unmeasured, never unusable.
 */
function usableWarpRow(row) {
  return (
    Number.isInteger(row?.sourceX) &&
    Number.isInteger(row?.sourceY) &&
    Number.isInteger(row?.targetX) &&
    Number.isInteger(row?.targetY) &&
    row.sourceX >= -1 &&
    row.sourceY >= -1 &&
    row.targetX >= 0 &&
    row.targetY >= 0 &&
    typeof row?.targetLocation === "string" &&
    row.targetLocation.length > 0 &&
    row.accessible !== false
  );
}

function selectWarpRow(snapshot, discovery) {
  const selection = discovery ?? WALK_ADJACENT_TO_WARP_SELECTION;
  if (selection.source !== WALK_ADJACENT_TO_WARP_SELECTION.source) return null;
  const entries = snapshot?.[selection.source];
  if (!Array.isArray(entries)) return null;
  const requiredFields = Array.isArray(selection.requiredFields)
    ? selection.requiredFields
    : WALK_ADJACENT_TO_WARP_SELECTION.requiredFields;
  const require = selection.require !== null && typeof selection.require === "object" ? selection.require : {};
  const first = entries.find((row) => rowMatchesDiscovery(row, { requiredFields, require })) ?? null;
  // The FIRST row the contract's own discovery would bind must be usable; skipping an unusable row here would make
  // the prerequisite walk to one warp while the contract binds another.
  return first !== null && usableWarpRow(first) ? first : null;
}

function sameWarp(left, right) {
  return (
    left !== null &&
    right !== null &&
    left.sourceX === right.sourceX &&
    left.sourceY === right.sourceY &&
    left.targetLocation === right.targetLocation &&
    left.targetX === right.targetX &&
    left.targetY === right.targetY
  );
}

/**
 * The row selection `load_machine_until_ready` performs on `machineTargets`, matching the `machine_load` contract
 * discovery's load fields and the producer's own readiness facts.
 */
export const LOAD_MACHINE_UNTIL_READY_SELECTION = Object.freeze({
  source: "machineTargets",
  requiredFields: Object.freeze(["x", "y", "loadInputSlot", "loadInputQualifiedItemId", "targetId"]),
  loadable: Object.freeze({
    readyForHarvest: false,
    minutesUntilReady: 0,
    heldObjectQualifiedItemId: null,
    lastInputQualifiedItemId: null,
  }),
  ready: Object.freeze({
    readyForHarvest: true,
    minutesUntilReady: 0,
    collectOutputReady: true,
  }),
});

function summarizeMachineTarget(row) {
  return {
    targetId: row.targetId,
    x: row.x,
    y: row.y,
    qualifiedItemId: row.qualifiedItemId,
    readyForHarvest: row.readyForHarvest,
    minutesUntilReady: row.minutesUntilReady,
    heldObjectQualifiedItemId: row.heldObjectQualifiedItemId ?? null,
    lastInputQualifiedItemId: row.lastInputQualifiedItemId ?? null,
    loadInputSlot: row.loadInputSlot ?? null,
    loadInputQualifiedItemId: row.loadInputQualifiedItemId ?? null,
    loadInputStack: row.loadInputStack ?? null,
    collectOutputReady: row.collectOutputReady ?? null,
  };
}

function isReadyMachineRow(row) {
  const ready = LOAD_MACHINE_UNTIL_READY_SELECTION.ready;
  return (
    row !== null &&
    typeof row === "object" &&
    !Array.isArray(row) &&
    row.readyForHarvest === ready.readyForHarvest &&
    row.minutesUntilReady === ready.minutesUntilReady &&
    row.collectOutputReady === ready.collectOutputReady
  );
}

function isLoadableMachineRow(row) {
  if (
    !rowMatchesDiscovery(row, {
      requiredFields: LOAD_MACHINE_UNTIL_READY_SELECTION.requiredFields,
      require: {},
    })
  )
    return false;
  const loadable = LOAD_MACHINE_UNTIL_READY_SELECTION.loadable;
  return (
    Number.isSafeInteger(row.x) &&
    row.x >= 0 &&
    Number.isSafeInteger(row.y) &&
    row.y >= 0 &&
    typeof row.qualifiedItemId === "string" &&
    row.qualifiedItemId.length > 0 &&
    Number.isSafeInteger(row.loadInputSlot) &&
    row.loadInputSlot >= 0 &&
    Number.isSafeInteger(row.loadInputStack) &&
    row.loadInputStack > 0 &&
    row.readyForHarvest === loadable.readyForHarvest &&
    row.minutesUntilReady === loadable.minutesUntilReady &&
    row.heldObjectQualifiedItemId == null &&
    row.lastInputQualifiedItemId == null
  );
}

function selectReadyMachineRow(snapshot, discovery) {
  const entries = snapshot?.[LOAD_MACHINE_UNTIL_READY_SELECTION.source];
  if (!Array.isArray(entries)) return null;
  if (
    discovery !== null &&
    typeof discovery === "object" &&
    discovery.source === LOAD_MACHINE_UNTIL_READY_SELECTION.source
  ) {
    const requiredFields = Array.isArray(discovery.requiredFields) ? discovery.requiredFields : [];
    const require = discovery.require !== null && typeof discovery.require === "object" ? discovery.require : {};
    const first = entries.find((row) => rowMatchesDiscovery(row, { requiredFields, require })) ?? null;
    return first !== null && isReadyMachineRow(first) ? first : null;
  }
  return entries.find((row) => isReadyMachineRow(row)) ?? null;
}

function selectLoadableMachineRows(snapshot) {
  const entries = snapshot?.[LOAD_MACHINE_UNTIL_READY_SELECTION.source];
  if (!Array.isArray(entries)) return null;
  return entries.filter((row) => isLoadableMachineRow(row));
}

async function loadMachineUntilReady({
  client,
  receipts,
  snapshot,
  trace,
  requestIdPrefix,
  terminalTimeoutMs,
  readyTimeoutMs,
  pollIntervalMs,
  discovery = null,
}) {
  if (snapshot?.actionable !== true || snapshot.activeExecution != null)
    throw new Error("prerequisite_player_not_actionable:load_machine_until_ready");
  const alreadyReady = selectReadyMachineRow(snapshot, discovery);
  if (alreadyReady !== null) {
    trace.push({
      step: "prerequisite_complete",
      kind: "load_machine_until_ready",
      loaded: false,
      target: summarizeMachineTarget(alreadyReady),
      location: snapshot.location,
      revision: snapshot.revision,
    });
    return snapshot;
  }
  const loadables = selectLoadableMachineRows(snapshot);
  if (loadables === null || loadables.length === 0) throw new Error("loadable_machine_missing");
  if (loadables.length > 1) throw new Error("loadable_machine_ambiguous");
  const loadTarget = loadables[0];
  const args = {
    slot: loadTarget.loadInputSlot,
    x: loadTarget.x,
    y: loadTarget.y,
    expectedQualifiedItemId: loadTarget.loadInputQualifiedItemId,
    expectedTargetId: loadTarget.targetId,
  };
  const requestId = `${requestIdPrefix}_load_machine_until_ready_machine_load_${Date.now()}_${trace.length}`;
  const accepted = await executeFresh(client, {
    requestId,
    idempotencyKey: `${requestId}_idem`,
    action: "machine_load",
    args,
    snapshot,
  });
  trace.push({
    step: "prerequisite_dispatch",
    kind: "load_machine_until_ready",
    phase: "machine_load",
    action: "machine_load",
    args,
    requestId,
    receipt: summarizeReceipt(accepted),
  });
  // A synchronous action answers with its own terminal receipt instead of an accepted first receipt.
  if (accepted.state !== "accepted" && accepted.state !== "succeeded")
    throw new Error(`machine_load_not_accepted:${accepted.reasonCode}`);
  const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
  if (terminal.state !== "succeeded" || terminal.reasonCode !== "machine_input_loaded")
    throw new Error(`machine_load_failed:${terminal.state}/${terminal.reasonCode}`);
  const minRevision = Number.isSafeInteger(terminal.revision) ? terminal.revision : 0;
  let readySnapshot;
  try {
    readySnapshot = await waitForFreshSnapshot(client, {
      minRevision,
      timeoutMs: readyTimeoutMs,
      requireActionable: true,
      pollIntervalMs,
      check: (latest) => {
        const entries = latest.machineTargets;
        const row = Array.isArray(entries)
          ? entries.find((candidate) => candidate?.targetId === loadTarget.targetId)
          : undefined;
        if (row === undefined) throw new Error(`machine_target_gone:${loadTarget.targetId}`);
        return isReadyMachineRow(row);
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "native_fresh_snapshot_timeout")
      throw new Error(`machine_ready_timeout:${loadTarget.targetId}`);
    throw error;
  }
  const readyTarget = readySnapshot.machineTargets.find((candidate) => candidate?.targetId === loadTarget.targetId);
  trace.push({
    step: "prerequisite_complete",
    kind: "load_machine_until_ready",
    loaded: true,
    target: summarizeMachineTarget(loadTarget),
    readyTarget: summarizeMachineTarget(readyTarget),
    loadReceipt: summarizeReceipt(terminal),
    location: readySnapshot.location,
    revision: readySnapshot.revision,
  });
  return readySnapshot;
}

async function walkAdjacentToWarp({
  client,
  receipts,
  snapshot,
  trace,
  requestIdPrefix,
  stabilizeTimeoutMs,
  terminalTimeoutMs,
  discovery = null,
}) {
  if (snapshot?.actionable !== true || snapshot.activeExecution != null)
    throw new Error("prerequisite_player_not_actionable:walk_adjacent_to_warp");
  const warp = selectWarpRow(snapshot, discovery);
  if (warp === null) throw new Error("warp_missing");
  const source = { x: warp.sourceX, y: warp.sourceY };
  let after = snapshot;
  let moved = false;
  if (!tilesAdjacent(snapshot.tile, source)) {
    const approach = { x: Math.max(warp.sourceX, 0), y: Math.max(warp.sourceY, 0) };
    const phase = "move_to_warp_source";
    const requestId = `${requestIdPrefix}_walk_adjacent_to_warp_${phase}_${Date.now()}_${trace.length}`;
    const accepted = await executeFresh(client, {
      requestId,
      idempotencyKey: `${requestId}_idem`,
      action: "move_to_tile",
      args: approach,
      snapshot,
    });
    trace.push({
      step: "prerequisite_dispatch",
      kind: "walk_adjacent_to_warp",
      phase,
      action: "move_to_tile",
      args: approach,
      requestId,
      receipt: summarizeReceipt(accepted),
    });
    if (accepted.state !== "accepted") throw new Error(`warp_move_not_accepted:${accepted.reasonCode}`);
    const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    if (terminal.state !== "succeeded" || terminal.reasonCode !== "target_reached")
      throw new Error(`warp_move_failed:${terminal.state}/${terminal.reasonCode}`);
    after = await waitForFreshSnapshot(client, {
      minRevision: Number.isSafeInteger(terminal.revision) ? terminal.revision : 0,
      timeoutMs: stabilizeTimeoutMs,
      requireActionable: true,
      check: (latest) => latest.actionable === true && latest.activeExecution == null,
    });
    if (!tilesAdjacent(after.tile, source))
      throw new Error(`warp_adjacency_missing:${source.x},${source.y}:${after.tile?.x},${after.tile?.y}`);
    moved = true;
  }
  const resolved = selectWarpRow(after, discovery);
  if (!sameWarp(resolved, warp)) throw new Error("warp_target_unavailable");
  trace.push({
    step: "prerequisite_complete",
    kind: "walk_adjacent_to_warp",
    target: {
      sourceX: warp.sourceX,
      sourceY: warp.sourceY,
      targetLocation: warp.targetLocation,
      targetX: warp.targetX,
      targetY: warp.targetY,
    },
    location: after.location,
    revision: after.revision,
    moved,
  });
  return after;
}

/**
 * The supported prerequisite kinds, and nothing else.
 *
 * `travel_to_farm` states the production travel prelude, `sit_on_seat` the seat prelude,
 * `walk_adjacent_to_warp` the transition-source approach, and `load_machine_until_ready` the machine load plus
 * readiness-clock wait. A generic action chain is still a program or a runner: a contract entry names a kind here,
 * never a script. `targetFamily` is the selection family a kind owns and is checked against the action's declaration,
 * so a kind can never stand in front of a discovery it does not read.
 */
export const PREREQUISITE_KINDS = Object.freeze({
  travel_to_farm: Object.freeze({
    requiredActions: Object.freeze(["move_to_tile", "enter_exit"]),
    run: travelToFarm,
  }),
  sit_on_seat: Object.freeze({
    requiredActions: Object.freeze(["sit_seat", "stand_up"]),
    run: sitOnSeat,
  }),
  walk_adjacent_to_warp: Object.freeze({
    requiredActions: Object.freeze(["move_to_tile", "enter_exit"]),
    targetFamily: "warps",
    run: walkAdjacentToWarp,
  }),
  load_machine_until_ready: Object.freeze({
    requiredActions: Object.freeze(["machine_load", "machine_collect_output"]),
    targetFamily: "machineTargets",
    run: loadMachineUntilReady,
  }),
});

/**
 * Run every prerequisite the contract declares, in order, over one connected session.
 *
 * `snapshot` is the observation the caller already took when it has one (the direct slice engine already waits for
 * an actionable world); when it is null - the compiled-program path runs before its own observation - this takes
 * the actionable observation itself. The returned snapshot is always the post-prerequisite observation the next
 * stage must bind against.
 */
export async function runContractPrerequisites({
  client,
  receipts,
  contract,
  snapshot = null,
  trace = [],
  requestIdPrefix,
  actionableTimeoutMs = 15_000,
  prerequisiteTimeouts = PREREQUISITE_TIMEOUTS,
}) {
  const prerequisites = contract?.prerequisites ?? [];
  if (prerequisites.length === 0) return Object.freeze({ snapshot, trace, applied: Object.freeze([]) });
  const { stabilizeTimeoutMs, terminalTimeoutMs, readyTimeoutMs, pollIntervalMs } = {
    ...PREREQUISITE_TIMEOUTS,
    ...(prerequisiteTimeouts ?? {}),
  };
  let current = snapshot;
  if (current === null) {
    const first = await observeFresh(client);
    current = await waitForActionable(client, first, actionableTimeoutMs);
  }
  const applied = [];
  for (const prerequisite of prerequisites) {
    if (!Object.hasOwn(PREREQUISITE_KINDS, prerequisite.kind))
      throw new Error(`slice_prerequisite_kind_unsupported:${String(prerequisite.kind)}`);
    const spec = PREREQUISITE_KINDS[prerequisite.kind];
    try {
      assertRequiredCapabilities(current, spec.requiredActions);
      current = await spec.run({
        client,
        receipts,
        snapshot: current,
        trace,
        requestIdPrefix,
        stabilizeTimeoutMs,
        terminalTimeoutMs,
        readyTimeoutMs,
        pollIntervalMs,
        discovery: contract?.discovery ?? null,
      });
    } catch (error) {
      const detail = String(error instanceof Error ? error.message : error);
      throw new Error(`slice_prerequisite_failed:${prerequisite.kind}:${detail}`);
    }
    applied.push(prerequisite.kind);
  }
  return Object.freeze({ snapshot: current, trace, applied: Object.freeze(applied) });
}
