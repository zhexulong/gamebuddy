// Stardew-local use-bomb smoke: production native client, bounded scope, revision-bound requests, exact receipt
// identity, terminal wait, and owned teardown all come from the shared harness. Action-specific logic (which bomb,
// which tile, what the receipt must have observed, and the negative cases) stays here.
//
// WHY THIS RUNNER EXISTS. `677d995f3` + `2f6243531` gave `use_bomb` a Mod handler and a Host route, and `6822384`
// froze its boundary - but the row stays `experimental` because a `published` row needs a recorded live run, and no
// run has detonated one. This is that run: it lights a real fuse through `Object.placementAction` on the game's own
// thread and waits for the engine's sprite to run out, which is the only evidence that counts as
// `bomb_detonated` (BombBlastPolicy.cs:Settle).

import { loadHostTestModule } from "./lib/host-test-module.mjs";
import { parseEvidence } from "./lib/native-local-runner-primitives.mjs";
import {
  assertRequiredCapabilities,
  connectNativeLocalClient,
  executeFresh,
  observeFresh,
  readNativeClientConfig,
  summarizeReceipt,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";

const ACTION = "use_bomb";
const REQUIRED_CAPABILITIES = ["cancel_active_execution", "inspect_self", ACTION];

/** The three ids the engine dispatches in `Object.placementAction` (286/287/288). */
const BOMB_ITEM_IDS = ["(O)286", "(O)287", "(O)288"];

/**
 * The square each explosive's blast covers, from the sheet index `TemporaryAnimatedSprite` reads (286 -> 3, 287 -> 5,
 * 288 -> 7; `TemporaryAnimatedSprite.cs:804-815`). The Mod keeps no table - it constructs the engine's own sprite and
 * takes `bombRadius` off it - so this copy exists only to CHOOSE a tile: a wrong number here costs a refused run with
 * the Mod's own code, never a pass the world did not perform.
 */
const BLAST_RADIUS_TILES = Object.freeze({ "(O)286": 3, "(O)287": 5, "(O)288": 7 });

/**
 * The settlement evidence keys are owned by the Host completion contract (`USE_BOMB_EVIDENCE_KEYS`): the live run reads
 * them from the compiled contract instead of keeping a second literal list that can drift from `BombBlastPolicy.Settle`.
 */
export async function useBombEvidenceKeys(loadModule = loadHostTestModule) {
  const contracts = await loadModule("games/stardew/stardew-completion-contracts.js");
  if (!Array.isArray(contracts.USE_BOMB_EVIDENCE_KEYS) || contracts.USE_BOMB_EVIDENCE_KEYS.length === 0)
    throw new Error("use_bomb_smoke_evidence_contract_missing");
  return contracts.USE_BOMB_EVIDENCE_KEYS;
}

/**
 * use_bomb live contract.
 *
 * Four things are observed, because the receipt's return value cannot be the proof: the engine's placement branch
 * answers `true` for a LIT fuse, and the explosion happens later on the game's own tick.
 *   1. the bomb comes from the Mod's own inventory projection (a real slot, a real id);
 *   2. the tile she lights it on holds no other farmer, no building and no placed thing, so the blast the Mod refuses
 *      to place cannot be one the run asked for;
 *   3. the receipt settles `succeeded` with `bomb_detonated` and all fourteen evidence keys, and `fuse_ms` is a positive
 *      reading rather than a placeholder;
 *   4. a slot holding something that is not a bomb is refused BY NAME, so the lane cannot silently place a parsnip
 *      and report an explosion.
 */
export async function runUseBombSmoke(
  client,
  receipts,
  _config,
  { terminalTimeoutMs = 12_000, evidenceKeys = null } = {},
) {
  const trace = [];
  try {
    const first = await observeFresh(client, { actionable: true });
    assertRequiredCapabilities(first, REQUIRED_CAPABILITIES);
    const { bomb, tile, radius } = chooseCharge(first);

    const requestId = `native_local_use_bomb_${Date.now()}`;
    const accepted = await executeFresh(client, {
      requestId,
      idempotencyKey: `${requestId}_idem`,
      action: ACTION,
      args: { x: tile.x, y: tile.y, slot: bomb.slot, expectedQualifiedItemId: bomb.qualifiedItemId },
      snapshot: first,
      timeoutMs: 30_000,
    });
    trace.push({ step: "light", action: ACTION, tile, blastRadiusTiles: radius, receipt: summarizeReceipt(accepted) });

    const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    trace.push({ step: "settle", receipt: summarizeReceipt(terminal) });
    if (terminal.state !== "succeeded")
      throw new Error(`use_bomb_smoke_not_detonated:${terminal.state}:${terminal.reasonCode ?? "no_code"}`);
    if (terminal.reasonCode !== "bomb_detonated")
      throw new Error(`use_bomb_smoke_wrong_postcondition:${terminal.reasonCode ?? "none"}`);

    const evidence = parseEvidence(terminal.evidence);
    const requiredKeys = evidenceKeys ?? (await useBombEvidenceKeys());
    for (const key of requiredKeys)
      if (evidence[key] === undefined || evidence[key] === "")
        throw new Error(`use_bomb_smoke_evidence_missing:${key}`);
    if (evidence.qualified_item_id !== bomb.qualifiedItemId)
      throw new Error(`use_bomb_smoke_wrong_item:${evidence.qualified_item_id ?? "none"}:${bomb.qualifiedItemId}`);
    const fuseMs = Number(evidence.fuse_ms);
    if (!Number.isFinite(fuseMs) || fuseMs <= 0)
      throw new Error(`use_bomb_smoke_fuse_never_burned:${evidence.fuse_ms ?? "missing"}`);
    const destroyed = Number(evidence.destroyed_objects);
    if (!Number.isInteger(destroyed) || destroyed < 0)
      throw new Error(`use_bomb_smoke_destroyed_objects_unreadable:${evidence.destroyed_objects ?? "missing"}`);
    const healthBefore = Number(evidence.health_before);
    const healthAfter = Number(evidence.health_after);
    if (!(Number.isFinite(healthBefore) && Number.isFinite(healthAfter)))
      throw new Error(
        `use_bomb_smoke_health_unreadable:${evidence.health_before ?? "missing"}:${evidence.health_after ?? "missing"}`,
      );
    if (healthAfter < healthBefore) throw new Error(`use_bomb_smoke_escape_damaged:${healthBefore}->${healthAfter}`);

    // The world's own answer: the bomb is gone from the tile it was lit on.
    const after = await observeFresh(client, { actionable: true });
    const stillThere = (after.worldObjectTargets ?? []).some(
      (entry) => entry?.x === tile.x && entry?.y === tile.y && BOMB_ITEM_IDS.includes(entry?.qualifiedItemId),
    );
    trace.push({ step: "after", bombStillOnTile: stillThere });
    if (stillThere) throw new Error(`use_bomb_smoke_bomb_still_on_tile:${tile.x},${tile.y}`);

    // The negative case: the request names an item that is not an explosive, so the Mod's own admission refuses it by
    // name (`TryResolveBombSlot` -> `bomb_not_held`) rather than placing whatever the slot holds.
    const notABomb = first.inventoryItemFacts?.find?.(
      (entry) => typeof entry?.qualifiedItemId === "string" && !BOMB_ITEM_IDS.includes(entry.qualifiedItemId),
    );
    let notABombCode = null;
    if (notABomb !== undefined && Number.isSafeInteger(notABomb.slot)) {
      const refusedId = `native_local_use_bomb_not_a_bomb_${Date.now()}`;
      const refusedAccepted = await executeFresh(client, {
        requestId: refusedId,
        idempotencyKey: `${refusedId}_idem`,
        action: ACTION,
        args: {
          x: tile.x,
          y: tile.y,
          slot: notABomb.slot,
          expectedQualifiedItemId: notABomb.qualifiedItemId,
        },
        snapshot: after,
        timeoutMs: 30_000,
      });
      const refused = await waitForTerminal(receipts, refusedAccepted, terminalTimeoutMs);
      trace.push({ step: "not-a-bomb", slot: notABomb.slot, receipt: summarizeReceipt(refused) });
      if (refused.state !== "rejected" || refused.reasonCode !== "bomb_not_held")
        throw new Error(
          `use_bomb_smoke_non_bomb_slot_not_refused:${refused.state}/${refused.reasonCode ?? "none"};slot=${notABomb.slot};item=${notABomb.qualifiedItemId}`,
        );
      notABombCode = refused.reasonCode;
    }

    return {
      state: "passed",
      topology: "native_local_player_fixture",
      action: ACTION,
      reasonCode: terminal.reasonCode,
      item: bomb.qualifiedItemId,
      tile,
      blastRadiusTiles: radius,
      destroyedObjects: destroyed,
      fuseMs,
      negative: { nonBombSlot: notABombCode },
      evidence,
      receipt: summarizeReceipt(terminal),
      trace,
    };
  } catch (error) {
    return {
      state: "blocked",
      topology: "native_local_player_fixture",
      reasonCode: String(error instanceof Error ? error.message : error).slice(0, 256),
      latestReceipt: summarizeReceipt(client.state?.latestReceipt),
      trace,
    };
  }
}

/**
 * The charge to light and the tile to light it on.
 *
 * The bomb comes from the Mod's own inventory projection rather than a guess, and its blast square decides the tile:
 * a Mega Bomb needs 15 empty tiles where a Cherry Bomb needs 7, so one carried bomb may fit where another does not and
 * the pack is tried in its own order.
 */
function chooseCharge(snapshot) {
  const bombs = bombsCarried(snapshot);
  if (bombs.length === 0)
    throw new Error("use_bomb_smoke_no_bomb_carried:this run needs a Cherry Bomb, Bomb or Mega Bomb");
  for (const bomb of bombs) {
    const radius = BLAST_RADIUS_TILES[bomb.qualifiedItemId];
    const tile = chooseLightableTile(snapshot, radius);
    if (tile !== null) return { bomb, tile, radius };
  }
  throw new Error(
    `use_bomb_smoke_no_clear_tile:every neighbouring tile's blast would catch a farmer, a building or a placed thing;bombs=${bombs.map((bomb) => bomb.qualifiedItemId).join("|")}`,
  );
}

/** Every carried bomb, in the Mod's own slot order, from the projection rather than a guess. */
function bombsCarried(snapshot) {
  const rows = Array.isArray(snapshot.inventoryItemFacts) ? snapshot.inventoryItemFacts : [];
  return rows
    .filter(
      (row) =>
        BOMB_ITEM_IDS.includes(row?.qualifiedItemId) &&
        Number.isSafeInteger(row?.slot) &&
        (!Number.isSafeInteger(row?.stack) || row.stack > 0),
    )
    .map((row) => ({ slot: row.slot, qualifiedItemId: row.qualifiedItemId }));
}

/**
 * A neighbouring tile whose blast is clear, or null when no neighbour is.
 *
 * The neighbours are the eight the engine's own placement reach admits (`Utility.withinRadiusOfPlayer(x, y, 1, f)`,
 * Utility.cs:5720, which the Mod's approach leg walks into), because a tile further away is one the engine will not
 * place on at all. The bomber's own tile is NOT one of the occupants checked: the engine admits only tiles she stands
 * beside while a Cherry Bomb reaches three tiles, so counting her would refuse every bomb the pack ever held
 * (`BombBlastPolicy.cs:CheckTarget` is the same rule, stated for the Mod's own refusal).
 */
function chooseLightableTile(snapshot, radius) {
  const here = snapshot.tile;
  if (here == null || !Number.isFinite(here.x) || !Number.isFinite(here.y))
    throw new Error("use_bomb_smoke_no_standing_tile");
  for (const [dx, dy] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ]) {
    const x = here.x + dx;
    const y = here.y + dy;
    if (x < 0 || y < 0) continue;
    if (!isBlastClear(snapshot, x, y, radius)) continue;
    return { x, y };
  }
  return null;
}

/**
 * True when nothing the boundary card refuses stands inside this tile's blast square.
 *
 * The engine's bound is Chebyshev and inclusive (`BombBlastPolicy.Covers`), and the three occupant classes are the
 * card's: another farmer, a building's footprint, and a placed thing a blast would take. A rock, a weed or a twig is
 * the bomb's business and stays legal. The Mod re-asks all of this on the game thread, so a row this reader misses
 * reaches a named refusal rather than a pass.
 */
function isBlastClear(snapshot, x, y, radius) {
  const inside = (cx, cy) =>
    Number.isFinite(cx) && Number.isFinite(cy) && Math.abs(cx - x) <= radius && Math.abs(cy - y) <= radius;
  for (const farmer of snapshot.otherFarmers ?? []) if (inside(farmer?.x, farmer?.y)) return false;
  for (const building of snapshot.farmBuildingTargets ?? []) {
    if (!(Number.isFinite(building?.x) && Number.isFinite(building?.y))) continue;
    const width = Number.isSafeInteger(building.w) ? building.w : 1;
    const height = Number.isSafeInteger(building.h) ? building.h : 1;
    for (let bx = building.x; bx < building.x + width; bx += 1)
      for (let by = building.y; by < building.y + height; by += 1) if (inside(bx, by)) return false;
  }
  for (const machine of snapshot.machineTargets ?? []) if (inside(machine?.x, machine?.y)) return false;
  for (const row of snapshot.worldObjectTargets ?? []) {
    if (row?.kind !== "placed_furniture" && row?.kind !== "empty_pedestal") continue;
    if (inside(row?.x, row?.y)) return false;
  }
  return true;
}

if (import.meta.main) {
  const config = await readNativeClientConfig();
  const session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
  try {
    const result = await runUseBombSmoke(session.client, session.receipts, config);
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 2;
  } finally {
    session.close();
  }
}
