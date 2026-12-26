import {
  assertRequiredCapabilities,
  classifyTopology,
  connectNativeLocalClient,
  executeFresh,
  observeTopologySnapshot,
  readNativeClientConfig,
  summarizeReceipt,
  validateNativeLocalFixturePolicy,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";
import { loadHostTestModule } from "./lib/host-test-module.mjs";
import { awaitCompanionPlacement } from "./lib/paired-companion-placement.mjs";
import { appendHostPlayerScript, awaitHostPlayerRecords } from "./lib/stardew-host-player-script.mjs";

const ACTION = "accompany_player";
const REQUIRED_CAPABILITIES = [ACTION];

/**
 * `accompany_player` live contract, and it can ONLY be measured in a two-player world.
 *
 * <p>
 * WHY THE SINGLE-PLAYER LANE CANNOT PROVE IT. The request names ANOTHER player's tile and the Mod resolves it to a farmer
 * on the same map, other than the body it drives. In a one-player world there is no such farmer, so the honest answer is
 * the named refusal `accompany_player_no_farmer_at_tile` - and the version this gate replaces measured adjacency against
 * `Game1.player` (the body itself, on the client this Mod runs on), which accepted any tile at all. A receipt that
 * cannot fail is not a proof, which is why this gate drives the shared world.
 * </p>
 *
 * <p>
 * THE HOST PLAYER HAS TO BE IN THE SAME PLACE, and nothing here assumes it: the paired fixture publishes the tile her
 * body must reach (in the same record stream that carries the Host player's steps), so this runner waits for that
 * placement, walks the HOST PLAYER onto that map through the same script channel every paired run uses, and only then
 * asks her to follow. Every one of those steps is the existing authority - no tile is derived here and no body is
 * warped by this script.
 * </p>
 *
 * <p>
 * The checks:
 *   1. the topology is the shared-world farmhand (this runner refuses any other);
 *   2. the live surface advertises `accompany_player`;
 *   3. the snapshot publishes an `otherFarmers` row - the player, whose tile the request names;
 *   4. the terminal is `succeeded` / `beside_player`, with `beside_player_after=true` and a measured `distance_after`
 *      of exactly 1 from the Mod's own receipt;
 *   5. a fresh observe shows her tile orthogonally adjacent to that player's CURRENT tile, on the same map.
 * </p>
 */
export async function runAccompanyPlayerSmoke(
  client,
  receipts,
  config,
  { terminalTimeoutMs = 60_000, placementTimeoutMs = 180_000, playerVisibleTimeoutMs = 120_000 } = {},
) {
  const topology = classifyTopology(config);
  if (topology !== "shared_world_farmhand")
    throw new Error(`accompany_player_smoke_requires_farmhand_topology:${topology}`);
  validateNativeLocalFixturePolicy(config, { requiredActions: [] });

  const trace = [];
  let opening = null;
  const openingDeadline = Date.now() + 30_000;
  while (Date.now() < openingDeadline) {
    try {
      opening = await observeTopologySnapshot(client, topology, { actionable: true });
      break;
    } catch (error) {
      if (error?.code !== "native_snapshot_not_actionable") throw error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
    }
  }
  if (opening === null) opening = await observeTopologySnapshot(client, topology, { actionable: true });
  assertRequiredCapabilities(opening, REQUIRED_CAPABILITIES);
  trace.push({ step: "capability", topology, action: ACTION });

  const player = await awaitVisiblePlayer(client, topology, trace, playerVisibleTimeoutMs);
  trace.push({ step: "player", player: { x: player.x, y: player.y } });

  const requestId = `native_local_accompany_player_${Date.now()}`;
  const receipt = await executeFresh(client, {
    requestId,
    idempotencyKey: `${requestId}_idem`,
    action: ACTION,
    args: { x: player.x, y: player.y },
    snapshot: await observeTopologySnapshot(client, topology, { actionable: true }),
    timeoutMs: 60_000,
  });
  trace.push({ step: "dispatch", receipt: summarizeReceipt(receipt) });

  const terminal = await waitForTerminal(receipts, receipt, terminalTimeoutMs);
  trace.push({ step: "terminal", state: terminal.state, reasonCode: terminal.reasonCode, evidence: terminal.evidence });

  const checks = [];
  const fail = (check, detail) => checks.push({ check, ok: false, detail });

  if (terminal.state !== "succeeded" || terminal.reasonCode !== "beside_player")
    fail("terminal_is_beside_player", `${terminal.state}/${terminal.reasonCode}`);

  const evidence = parseEvidence(terminal.evidence);
  if (evidence.beside_player_after !== "true")
    fail("evidence_beside_player_after", evidence.beside_player_after ?? "missing");
  if (Number(evidence.distance_after) !== 1)
    fail("evidence_distance_after_is_one", evidence.distance_after ?? "missing");

  const after = await observeTopologySnapshot(client, topology, { actionable: true });
  const playerAfter = playerRowOf(after);
  const bodyX = Number(after.tile?.x ?? after.player?.x);
  const bodyY = Number(after.tile?.y ?? after.player?.y);
  if (Math.abs(bodyX - playerAfter.x) + Math.abs(bodyY - playerAfter.y) !== 1)
    fail("snapshot_adjacency", `body=${bodyX},${bodyY};player=${playerAfter.x},${playerAfter.y}`);

  trace.push({ step: "after", body: { x: bodyX, y: bodyY }, player: { x: playerAfter.x, y: playerAfter.y } });

  // Dynamic runtime target resolution proof (commit 897a3b084): move Host 3 tiles away and send the OLD tile + live expectedPlayerId.
  const scriptPath = argument("--host-player-script");
  const recordsPath = argument("--host-player-script-records");
  if (
    typeof scriptPath === "string" &&
    typeof recordsPath === "string" &&
    typeof playerAfter.playerId === "string" &&
    playerAfter.playerId.length > 0
  ) {
    const staleTile = { x: playerAfter.x, y: playerAfter.y };
    const moveAway = appendHostPlayerScript(scriptPath, [
      {
        stepId: "accompany_dynamic_move_away",
        action: "walk_to_tile",
        location: playerAfter.location,
        x: staleTile.x + 3,
        y: staleTile.y,
        nearby: true,
      },
    ]);
    if (moveAway.ok === true) {
      await awaitHostPlayerRecords({ path: recordsPath, seqs: moveAway.seqs, timeoutMs: placementTimeoutMs });
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 2_500));
    }
    const movedSnap = await observeTopologySnapshot(client, topology, { actionable: true });
    const movedPlayer = playerRowOf(movedSnap);
    const dynamicRequestId = `native_local_accompany_player_dyn_${Date.now()}`;
    const dynamicReceipt = await executeFresh(client, {
      requestId: dynamicRequestId,
      idempotencyKey: `${dynamicRequestId}_idem`,
      action: ACTION,
      args: { x: staleTile.x, y: staleTile.y, expectedPlayerId: movedPlayer.playerId },
      snapshot: movedSnap,
      timeoutMs: 60_000,
    });
    const dynamicTerminal = await waitForTerminal(receipts, dynamicReceipt, terminalTimeoutMs);
    const dynamicEvidence = parseEvidence(dynamicTerminal.evidence);
    const afterDynamic = await observeTopologySnapshot(client, topology, { actionable: true });
    const playerAfterDynamic = playerRowOf(afterDynamic);
    const dynBodyX = Number(afterDynamic.tile?.x ?? afterDynamic.player?.x);
    const dynBodyY = Number(afterDynamic.tile?.y ?? afterDynamic.player?.y);
    trace.push({
      step: "dynamic_expected_player_id",
      staleTile,
      movedTo: { x: movedPlayer.x, y: movedPlayer.y },
      state: dynamicTerminal.state,
      reasonCode: dynamicTerminal.reasonCode,
      evidence: dynamicTerminal.evidence,
      bodyAfter: { x: dynBodyX, y: dynBodyY },
      playerAfter: { x: playerAfterDynamic.x, y: playerAfterDynamic.y },
    });
    if (dynamicTerminal.state !== "succeeded" || dynamicTerminal.reasonCode !== "beside_player")
      fail("dynamic_terminal_is_beside_player", `${dynamicTerminal.state}/${dynamicTerminal.reasonCode}`);
    if (dynamicEvidence.beside_player_after !== "true" || Number(dynamicEvidence.distance_after) !== 1)
      fail("dynamic_evidence_adjacency", dynamicTerminal.evidence?.detail ?? "missing");
    if (Math.abs(dynBodyX - playerAfterDynamic.x) + Math.abs(dynBodyY - playerAfterDynamic.y) !== 1)
      fail(
        "dynamic_snapshot_adjacency",
        `body=${dynBodyX},${dynBodyY};player=${playerAfterDynamic.x},${playerAfterDynamic.y}`,
      );
  }

  if (checks.length > 0) return { state: "failed", reasonCode: checks[0].check, trace, checks };
  return { state: "passed", reasonCode: "beside_player", trace, checks };
}

/**
 * Wait for the Host player to be visible to her, walking them onto her map first when the run armed a script channel.
 *
 * The map is the fixture's own publication: `native_paired_companion_v1` puts her on the Farm and publishes the crop tile
 * she must stand near, so the Host player is walked to that anchor and nothing here invents a destination.
 */
async function awaitVisiblePlayer(client, topology, trace, timeoutMs) {
  const immediate = await observeTopologySnapshot(client, topology, { actionable: true });
  if (otherFarmersOf(immediate).length > 0) return playerRowOf(immediate);

  const scriptPath = argument("--host-player-script");
  const recordsPath = argument("--host-player-script-records");
  if (typeof scriptPath !== "string" || typeof recordsPath !== "string")
    throw new Error("accompany_player_smoke_no_host_player_script");

  const placement = await awaitCompanionPlacement({ path: recordsPath, timeoutMs });
  if (placement.confirmed !== true || placement.anchors === null)
    throw new Error(`accompany_player_smoke_placement_unconfirmed:${placement.reasonCode ?? "unknown"}`);
  trace.push({ step: "placement", tile: placement.placedTile, location: placement.anchors.location });

  const appended = appendHostPlayerScript(scriptPath, [
    {
      stepId: "accompany_walk_in",
      action: "walk_to_tile",
      // BESIDE HER OWN PLACED TILE, not at the crop: the crop anchor is a dozen tiles away, and a walk that long is a
      // different measurement (it is the walk leg's business, not this action's). The requirement is only that the other
      // player is on her map and visible, so the shortest honest arrangement is used.
      location: placement.anchors.location,
      x: placement.placedTile.x,
      y: placement.placedTile.y,
      nearby: true,
    },
  ]);
  if (appended.ok !== true) throw new Error(`accompany_player_smoke_walk_in:${appended.reason}`);
  const records = await awaitHostPlayerRecords({ path: recordsPath, seqs: appended.seqs, timeoutMs });
  trace.push({ step: "walk_in", timedOut: records.timedOut, records: records.records.length });

  // THEN WALK HIM AWAY, so the request cannot be answered by the "already beside you" shortcut: the receipt has to prove
  // the WALK and the re-read, and those are different evidence keys (`beside_player_after`, `distance_after`). Three tiles
  // is far enough that no fold can call it adjacent, and near enough that one walk leg reaches it.
  const away = appendHostPlayerScript(scriptPath, [
    {
      stepId: "accompany_stand_away",
      action: "walk_to_tile",
      location: placement.anchors.location,
      x: placement.placedTile.x + 3,
      y: placement.placedTile.y,
      nearby: true,
    },
  ]);
  if (away.ok !== true) throw new Error(`accompany_player_smoke_stand_away:${away.reason}`);
  const awayRecords = await awaitHostPlayerRecords({ path: recordsPath, seqs: away.seqs, timeoutMs });
  trace.push({ step: "stand_away", timedOut: awayRecords.timedOut, records: awayRecords.records.length });

  // The walk record says the step is finished; the body finishes moving a frame or two later. A dispatch that names a
  // tile the player is still stepping off is a measurement of the player's walk, not of hers.
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 2_500));
  let lastSeen = null;
  const deadline = Date.now() + Math.min(timeoutMs, 30_000);
  while (Date.now() < deadline) {
    const snapshot = await observeTopologySnapshot(client, topology, { actionable: true });
    const farmers = otherFarmersOf(snapshot);
    lastSeen = { location: snapshot?.location ?? null, tile: snapshot?.tile ?? null, otherFarmers: farmers };
    if (farmers.some((row) => row.location === placement.anchors.location)) return playerRowOf(snapshot);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }

  throw new Error(`accompany_player_smoke_player_never_visible:${JSON.stringify(lastSeen)}`);
}

function otherFarmersOf(snapshot) {
  return Array.isArray(snapshot?.otherFarmers) ? snapshot.otherFarmers.filter((row) => row !== null) : [];
}

/** The other player on this map, with their live tile. */
function playerRowOf(snapshot) {
  const rows = otherFarmersOf(snapshot);
  if (rows.length === 0) throw new Error("accompany_player_smoke_no_other_player");
  const row = rows[0];
  const x = Number(row.x);
  const y = Number(row.y);
  if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error("accompany_player_smoke_player_tile_not_measured");
  return {
    x,
    y,
    location: row.location,
    name: row.name,
    playerId: typeof row.playerId === "string" && row.playerId.length > 0 ? row.playerId : null,
  };
}

/** `key=value;key=value` - the Mod's evidence shape (`{"detail": "..."}` on the wire). */
function parseEvidence(evidence) {
  const detail = typeof evidence?.detail === "string" ? evidence.detail : "";
  if (detail.length === 0) throw new Error("accompany_player_evidence_empty");
  const values = {};
  for (const field of detail.split(";")) {
    const at = field.indexOf("=");
    if (at <= 0) throw new Error("invalid_accompany_player_evidence");
    values[field.slice(0, at)] = field.slice(at + 1);
  }
  return values;
}

function argument(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (import.meta.main) {
  const config = await readNativeClientConfig();
  let session = null;
  const connectDeadline = Date.now() + 60_000;
  while (Date.now() < connectDeadline) {
    try {
      session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
      break;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
    }
  }
  if (session === null) session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
  try {
    const result = await runAccompanyPlayerSmoke(session.client, session.receipts, config);
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 2;
  } finally {
    session.close();
  }
}
