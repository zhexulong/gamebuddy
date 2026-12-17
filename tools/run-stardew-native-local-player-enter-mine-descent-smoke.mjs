// Stardew-local enter_mine DESCENT smoke: descending the in-shaft ladder (MineShaft.checkAction case 173 ->
// Game1.enterMine(shaft.mineLevel + 1)) from floor 1 to floor 2 without blocking non-elevator floors on unpublished combat.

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
const TERMINAL_REASON = "mine_entered";
/** Movement plus the descent, and nothing else: `fixtureActions` arms exactly these two. */
const REQUIRED_CAPABILITIES = ["cancel_active_execution", ACTION, "inspect_self", "move_to_tile"];

/** Execute the enter_mine DESCENT contract against a connected session. */
export async function runEnterMineDescentSmoke(
  client,
  receipts,
  config,
  { settleTimeoutMs = 15_000, moveTimeoutMs = 55_000, terminalTimeoutMs = 20_000, rereadTimeoutMs = 10_000 } = {},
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
    const terminal = TERMINAL_STATES.has(dispatched.state)
      ? dispatched
      : await waitForTerminal(receipts, dispatched, terminalTimeoutMs);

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

    const after = await waitForFreshSnapshot(client, {
      minRevision: Number.isSafeInteger(terminal.revision) ? terminal.revision : 0,
      timeoutMs: rereadTimeoutMs,
    });
    const detail = {
      terminalState: terminal.state,
      reasonCode: terminal.reasonCode,
      originLevel,
      targetFloor: Number.parseInt(evidence.level ?? "", 10),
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
      reasonCode: TERMINAL_REASON,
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

/** Asserts that `enter_mine` descended to `originLevel + 1` and the arrival floor still publishes a retreat ladder. */
export function assertEnterMineDescentPostconditions(detail) {
  if (detail.terminalState !== "succeeded" || detail.reasonCode !== TERMINAL_REASON)
    throw new Error(`enter_mine_descent_failed:${detail.terminalState}/${detail.reasonCode}`);
  if (!Number.isSafeInteger(detail.targetFloor)) throw new Error("enter_mine_descent_target_floor_missing");
  if (detail.targetFloor !== detail.originLevel + 1)
    throw new Error(`enter_mine_descent_target_floor_not_native:${detail.targetFloor}!=${detail.originLevel}+1`);
  if (detail.afterLevel !== detail.originLevel + 1)
    throw new Error(`enter_mine_descent_floor_did_not_advance:${detail.beforeLocation}->${detail.afterLocation}`);
  if (detail.retreatLadderPresent !== true)
    throw new Error(
      "enter_mine_descent_no_way_out: the arrival floor published no exit ladder, so the descent is a dead end",
    );
  if (!detail.trace?.some((entry) => entry.action === ACTION)) throw new Error("enter_mine_descent_trace");
  return detail;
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

/** Whether the floor still publishes the way OUT. */
function hasRetreatLadder(snapshot) {
  return ladderRows(snapshot).some(
    (row) => row?.kind === "exit" && typeof row?.targetId === "string" && row.targetId.length > 0,
  );
}

function ladderRows(snapshot) {
  return Array.isArray(snapshot?.mineEntranceTargets) ? snapshot.mineEntranceTargets : [];
}

function requireActorTile(snapshot) {
  if (!(Number.isInteger(snapshot?.tile?.x) && Number.isInteger(snapshot?.tile?.y)))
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
