// Stardew-local enter_mine DESCENT smoke: the in-shaft ladder, and the floor guard that now stands in front of it.
//
// `enter_mine` owns two native branches. One is the `Mine` entrance map's own Action tile; the other is a shaft's
// descending ladder, `MineShaft.checkAction` case 173 -> `Game1.enterMine(shaft.mineLevel + 1)`
// (MineShaft.cs:3083-3086). `use_mine_ladder` is the way OUT (tile 115) and refuses 173 by name.
//
// WHY THIS ASSERTS A REFUSAL AND NOT A FLOOR CHANGE, read from the tree at this revision: since `695fa8d9d`
// (2026-11-10) the handler asks `MineFloorCapability` before every descent - `:184` at the request so no walk is spent
// on a ladder that will be refused, `:215` again at the swing (farmhandexecutioncontroller.transportactions.cs) - and
// that guard refuses a descent whose TARGET floor can spawn hostiles. The fixture world `native_mine_enter_ladder_v1`
// puts the ladder on floor 1 (`ModEntry.Fixtures.EnterMineLadder.cs:18`), so the target is floor 2 and the receipt is
// `rejected/mine_floor_requires_unpublished_capability:combat`. That is not a fixture accident: the surface's own
// answerable set (`monster_free_levels=1,10,20,...`, MineFloorCapability.cs:58,67-69) is the elevator floors, so every
// legal descent target is `mineLevel + 1 == 0 mod 10` and every descent that can PROCEED starts on a floor that may
// spawn hostiles. No armed world can prove the floor change today, which is why the retired gate's recorded pass
// (fixtures/stardew/RUNBOOK.md:2292-2296, `succeeded/mine_entered`, `level=2`) is pre-guard history.
//
// So the receipt is not the proof here either. What is asserted:
//   1. the terminal is the floor guard's refusal, naming `combat` and the target floor it counted from the live shaft;
//   2. the target floor is ABSENT from the refusal's own `monster_free_levels`, so both halves of one receipt agree and
//      a guard that refused a floor it advertises as answerable would be caught;
//   3. the world did not move: a FRESH snapshot past the terminal still reports the origin level, so no dispatch
//      happened behind the refusal;
//   4. the floor still offers a way out (an `exit` ladder row), because a refusal that also trapped the actor would be
//      the worse defect - `use_mine_ladder` is deliberately unguarded for exactly that reason
//      (MineFloorDescentGuardTests.LeavingIsNotGuarded_SoAMonsterFloorStillHasAWayOut).
//
// THE DAY `combat` IS PUBLISHED this refusal stops being true, and the run fails with the words to act on:
// `enter_mine_descent_refusal_gone` says which postcondition replaces this one and which gap ledger entry to delete.

import {
  NATIVE_LOCAL_TOPOLOGY,
  parseEvidence,
  submitFreshAction,
  tileChebyshevDistance,
  tilesAdjacent,
  validateNativeLocalFixtureConfig,
  withNativeLocalSession,
} from "./lib/native-local-runner-primitives.mjs";
import {
  assertRequiredCapabilities,
  observeFresh,
  summarizeReceipt,
  summarizeSnapshot,
  TERMINAL_STATES,
  waitForFreshSnapshot,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";

const ACTION = "enter_mine";
const SCENARIO = "native_mine_enter_ladder_v1";
/** The floor guard's one refusal; the capability it is missing is inside the code itself. */
const REFUSAL_REASON = "mine_floor_requires_unpublished_capability:combat";
const REFUSAL_CAPABILITY = "combat";
/** Movement plus the descent, and nothing else: `fixtureActions` arms exactly these two. */
const REQUIRED_CAPABILITIES = ["cancel_active_execution", ACTION, "inspect_self", "move_to_tile"];
/** The witness the run is about, named once so the failure message and the report cannot disagree. */
const WITNESS = "`enter_mine_descent`";

/** Execute the enter_mine DESCENT contract against a connected session. */
export async function runEnterMineDescentSmoke(
  client,
  receipts,
  config,
  { settleTimeoutMs = 15_000, moveTimeoutMs = 55_000, refusalTimeoutMs = 20_000, rereadTimeoutMs = 10_000 } = {},
) {
  const trace = [];
  const startedAt = Date.now();
  try {
    validateNativeLocalFixtureConfig(config, {
      action: ACTION,
      fixtureScenario: SCENARIO,
      requiredActions: [ACTION, "move_to_tile"],
    });
    const before = await waitForSettledWorld(client, settleTimeoutMs);
    assertRequiredCapabilities(before, REQUIRED_CAPABILITIES);
    const originLevel = requireMineLevel(before.location);
    // Two rows of the one opaque family: the way out (tile 115) and the way down (tile 173). The `kind` field is the
    // only thing that tells them apart on the wire (BridgeMineEntranceKinds), so a caller that guessed by tile would be
    // re-deriving what the Mod already published.
    const ladder = requireDescentLadder(before);
    if (!hasRetreatLadder(before))
      throw new Error(`enter_mine_descent_no_way_out_before:${before.location}: a mine floor must publish its exit`);

    let settled = before;
    if (!tilesAdjacent(requireActorTile(before), ladder)) {
      const standing = chooseStandingTile(requireActorTile(before), ladder);
      const move = await submitFreshAction({
        client,
        trace,
        requestIdPrefix: "native_local_enter_mine_descent",
        phase: "reach_descent_ladder",
        action: "move_to_tile",
        args: standing,
        snapshot: before,
      });
      const moveTerminal = TERMINAL_STATES.has(move.state)
        ? move
        : await waitForTerminal(receipts, move, moveTimeoutMs);
      if (moveTerminal.state !== "succeeded" || moveTerminal.reasonCode !== "target_reached")
        throw new Error(`enter_mine_descent_move_failed:${moveTerminal.state}/${moveTerminal.reasonCode}`);
      settled = await observeFresh(client, { actionable: true });
      assertRequiredCapabilities(settled, REQUIRED_CAPABILITIES);
    }

    // The target must still be the SAME live row and the same level: a reloaded level between the two observations would
    // make the request name a tile production no longer reads.
    const settledLadder = requireDescentLadder(settled);
    if (settledLadder.targetId !== ladder.targetId || settledLadder.x !== ladder.x || settledLadder.y !== ladder.y)
      throw new Error(`enter_mine_descent_target_drifted:${ladder.targetId}:${settledLadder.targetId}`);
    if (requireMineLevel(settled.location) !== originLevel)
      throw new Error(`enter_mine_descent_level_drifted:${settled.location}`);
    const settledActor = requireActorTile(settled);
    if (!tilesAdjacent(settledActor, ladder))
      throw new Error(
        `enter_mine_descent_actor_out_of_range:${settledActor.x},${settledActor.y}:${ladder.x},${ladder.y}`,
      );

    const dispatched = await submitFreshAction({
      client,
      trace,
      requestIdPrefix: "native_local_enter_mine_descent",
      phase: "enter_mine",
      action: ACTION,
      args: { x: ladder.x, y: ladder.y, expectedTargetId: ladder.targetId },
      snapshot: settled,
    });
    // The guard asks at the REQUEST, so the answer is usually the immediate terminal; `accepted`-then-terminal is
    // accepted too, because a request whose native work resolves synchronously legitimately answers either shape.
    const terminal = TERMINAL_STATES.has(dispatched.state)
      ? dispatched
      : await waitForTerminal(receipts, dispatched, refusalTimeoutMs);

    // THE EXPIRY IS CHECKED BEFORE THE EVIDENCE IS PARSED, and the order is the whole point: the day the descent
    // proceeds its receipt carries the descent's own evidence (`level=...;from_level=...`), not the refusal's keys, so a
    // parse refusal here would bury the instruction that says what to assert next.
    if (terminal.state === "succeeded" || terminal.reasonCode === "mine_entered")
      throw new Error(refusalGoneMessage({ terminalState: terminal.state, reasonCode: terminal.reasonCode }));

    // The evidence string is allowed to GROW, so nothing here demands an exact key set: each field the contract needs
    // has its own named clause below.
    const evidence = parseEvidence(
      { detail: evidenceDetail(terminal) },
      { emptyCode: "enter_mine_descent_evidence_missing" },
    );
    trace.push({
      phase: "terminal",
      state: terminal.state,
      reasonCode: terminal.reasonCode,
      revision: terminal.revision,
      evidence: evidenceDetail(terminal)?.slice(0, 240) ?? null,
    });

    // The world, not the receipt, says whether the refusal was also a move.
    const after = await waitForFreshSnapshot(client, {
      minRevision: Number.isSafeInteger(terminal.revision) ? terminal.revision : 0,
      timeoutMs: rereadTimeoutMs,
    });
    const detail = {
      terminalState: terminal.state,
      reasonCode: terminal.reasonCode,
      capability: evidence.capability ?? null,
      originLevel,
      targetFloor: Number.parseInt(evidence.floor ?? "", 10),
      attempt: evidence.attempt ?? null,
      reportedCurrentFloor: Number.parseInt(evidence.current_floor ?? "", 10),
      monsterFreeLevels: evidence.monster_free_levels ?? null,
      descent: { targetId: ladder.targetId, x: ladder.x, y: ladder.y },
      standing: `${settledActor.x},${settledActor.y}`,
      beforeLocation: settled.location,
      afterLocation: after.location,
      afterLevel: mineLevelFromLocation(after.location),
      retreatLadderPresent: hasRetreatLadder(after),
      trace,
    };
    assertEnterMineDescentPostconditions(detail);

    return {
      state: "passed",
      topology: NATIVE_LOCAL_TOPOLOGY,
      reasonCode: REFUSAL_REASON,
      executionId: terminal.executionId,
      requestId: terminal.requestId,
      receipt: summarizeReceipt(terminal),
      ...detail,
      before: summarizeSnapshot(settled),
      after: summarizeSnapshot(after),
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      state: "blocked",
      topology: NATIVE_LOCAL_TOPOLOGY,
      reasonCode: String(error instanceof Error ? error.message : error).slice(0, 256),
      latestReceipt: summarizeReceipt(client.state?.latestReceipt),
      trace,
      durationMs: Date.now() - startedAt,
    };
  }
}

/**
 * The pass contract, factored out so a test can prove each clause instead of trusting the happy path.
 *
 * The refusal is the SUBJECT, so the first clause is where this gate expires: the day the descent proceeds, the run
 * fails with instructions rather than with "expected rejected".
 */
export function assertEnterMineDescentPostconditions(detail) {
  if (detail.terminalState !== "rejected" || detail.reasonCode !== REFUSAL_REASON)
    throw new Error(refusalGoneMessage(detail));
  if (detail.capability !== REFUSAL_CAPABILITY)
    throw new Error(`enter_mine_descent_capability_not_named:${detail.capability ?? "(none)"}`);
  if (!Number.isSafeInteger(detail.targetFloor)) throw new Error("enter_mine_descent_target_floor_missing");
  // The floor the guard counted is the LIVE shaft's own next floor, never a client value.
  if (detail.targetFloor !== detail.originLevel + 1)
    throw new Error(`enter_mine_descent_target_floor_not_native:${detail.targetFloor}!=${detail.originLevel}+1`);
  if (detail.attempt !== "ladder_request")
    throw new Error(`enter_mine_descent_guard_not_at_request:${detail.attempt ?? "(none)"}`);
  if (detail.reportedCurrentFloor !== detail.originLevel)
    throw new Error(`enter_mine_descent_current_floor_wrong:${detail.reportedCurrentFloor}!=${detail.originLevel}`);
  // The surface's own published answerable set must exclude the floor it just named, so both halves of one receipt
  // agree; a floor inside it would mean the guard refused somewhere it says it can go.
  const monsterFree = parseLevelList(detail.monsterFreeLevels);
  if (monsterFree === null)
    throw new Error(`enter_mine_descent_monster_free_levels_unreadable:${detail.monsterFreeLevels ?? "(none)"}`);
  if (monsterFree.includes(detail.targetFloor))
    throw new Error(`enter_mine_descent_refused_answerable_floor:${detail.targetFloor}`);
  // Zero forward path: a refusal that also moved the actor, or that left the floor with no exit ladder, is a trap.
  if (detail.afterLevel !== detail.originLevel)
    throw new Error(`enter_mine_descent_floor_changed_on_refusal:${detail.beforeLocation}->${detail.afterLocation}`);
  if (detail.afterLocation !== detail.beforeLocation)
    throw new Error(`enter_mine_descent_location_changed_on_refusal:${detail.beforeLocation}->${detail.afterLocation}`);
  if (detail.retreatLadderPresent !== true)
    throw new Error(
      "enter_mine_descent_no_way_out: the refusal left the actor on a mine floor with no exit ladder published, so the descent is not merely refused but trapped",
    );
  if (!detail.trace?.some((entry) => entry.action === ACTION)) throw new Error("enter_mine_descent_trace");
  return detail;
}

/**
 * The message a world that CHANGED produces.
 *
 * A tripwire nobody can act on is not a gate: the day `combat` is published the descent proceeds and this refusal stops
 * being the branch's contract, so the failure has to name the postcondition that replaces it and the ledger entry that
 * excuses it today.
 */
function refusalGoneMessage(detail) {
  const observed = `${detail.terminalState}/${detail.reasonCode}`;
  if (detail.terminalState === "succeeded" || detail.reasonCode === "mine_entered")
    return (
      `enter_mine_descent_refusal_gone:${observed}: the descent now PROCEEDS - assert the floor change instead of ` +
      "the refusal (level=<target>;from_level=<origin>), and delete the " +
      `${WITNESS} gap from \`tools/gate-falsifier-decisions.md\``
    );
  return `enter_mine_descent_refusal_changed:${observed}`;
}

/** The live mine level of a location name, or null when the actor is not in a generated level. */
function mineLevelFromLocation(location) {
  if (typeof location !== "string") return null;
  const match = /^UndergroundMine(\d+)$/u.exec(location);
  return match === null ? null : Number.parseInt(match[1], 10);
}

function requireMineLevel(location) {
  const level = mineLevelFromLocation(location);
  if (level === null) throw new Error(`enter_mine_descent_not_in_mine_shaft:${location ?? "(none)"}`);
  return level;
}

/** The one advertised DESCENT row. The family carries the exit row too, so `kind` is what separates them. */
function requireDescentLadder(snapshot) {
  const rows = ladderRows(snapshot).filter((row) => row?.kind === "descent");
  if (rows.length === 0) throw new Error(`enter_mine_descent_target_missing:${snapshot?.location ?? "(none)"}`);
  if (rows.length > 1) throw new Error(`enter_mine_descent_target_ambiguous:${rows.length}`);
  const [row] = rows;
  if (
    typeof row.targetId !== "string" ||
    row.targetId.length === 0 ||
    !Number.isInteger(row.x) ||
    !Number.isInteger(row.y)
  )
    throw new Error("enter_mine_descent_target_malformed");
  return { targetId: row.targetId, x: row.x, y: row.y };
}

/** Whether the floor still publishes the way OUT, which is the half that keeps the refusal from being a trap. */
function hasRetreatLadder(snapshot) {
  return ladderRows(snapshot).some(
    (row) => row?.kind === "exit" && typeof row?.targetId === "string" && row.targetId.length > 0,
  );
}

function ladderRows(snapshot) {
  return Array.isArray(snapshot?.mineEntranceTargets) ? snapshot.mineEntranceTargets : [];
}

function requireActorTile(snapshot) {
  if (!(Number.isInteger(snapshot?.tile?.x) && Number.isInteger(snapshot.tile.y)))
    throw new Error(`enter_mine_descent_actor_tile_missing:${snapshot?.location}`);
  return { x: snapshot.tile.x, y: snapshot.tile.y };
}

/** The tile to stand on: where the actor already is, or the ladder's nearest cardinal neighbour. */
function chooseStandingTile(actor, ladder) {
  if (tilesAdjacent(actor, ladder)) return { x: actor.x, y: actor.y };
  const neighbours = [
    { x: ladder.x, y: ladder.y + 1 },
    { x: ladder.x, y: ladder.y - 1 },
    { x: ladder.x + 1, y: ladder.y },
    { x: ladder.x - 1, y: ladder.y },
  ].filter((tile) => tile.x >= 0 && tile.y >= 0);
  if (neighbours.length === 0) throw new Error("enter_mine_descent_standing_tile_missing");
  neighbours.sort(
    (left, right) =>
      tileChebyshevDistance(left, actor) - tileChebyshevDistance(right, actor) || left.x - right.x || left.y - right.y,
  );
  return neighbours[0];
}

/** The refusal's own list of floors the surface can answer (`monster_free_levels=1,10,20,...`), or null if unreadable. */
function parseLevelList(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  const levels = [];
  for (const element of value.split(",")) {
    if (!/^\d+$/u.test(element)) return null;
    levels.push(Number.parseInt(element, 10));
  }
  return levels;
}

/** The wire carries evidence as an object; the Mod's string form arrives as `{ detail }`. */
function evidenceDetail(receipt) {
  const evidence = receipt?.evidence;
  if (typeof evidence === "string") return evidence;
  return typeof evidence?.detail === "string" ? evidence.detail : null;
}

async function waitForSettledWorld(client, timeoutMs) {
  try {
    return await waitForFreshSnapshot(client, { timeoutMs, requireActionable: true });
  } catch (error) {
    throw new Error(`enter_mine_descent_world_not_settled:${String(error?.message ?? error)}`);
  }
}

if (import.meta.main) {
  const result = await withNativeLocalSession(runEnterMineDescentSmoke);
  console.log(JSON.stringify(result));
  if (result.state !== "passed") process.exitCode = 2;
}
