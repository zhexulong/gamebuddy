/**
 * THE COMPANION'S OWN PLACEMENT, read from the fixture's record stream.
 *
 * WHY IT IS A RECORD AND NOT A TILE IN THE PROMPT. Her body is hers: a Farmhand joining a LAN world is placed by its own
 * client (`Client.setUpGame` -> `BedFurniture.ApplyWakeUpPosition`, Client.cs:208; `NetWorldState.ResetFarmhandState`
 * puts it in its Cabin, NetWorldState.cs:756-775), and `Farmer.warpFarmer` warps `Game1.player` of the process that
 * calls it (Farmer.cs:5753 -> Game1.cs:10019-10032). So the Host builds the world and publishes the tile, and HER process
 * stands there and reports the tile it reached.
 *
 * THE WORLD'S TWO ANCHORS TRAVEL WITH THAT PUBLICATION (`anchors`, below) because they are the tiles the fixture BUILT,
 * and the companion's own observation cannot carry them: `cropTargets` and `chests` are published within
 * `ExecutionManager.TargetDiscoveryRadius` (six tiles) of HER, and S1 places her outside that window by construction. A
 * harness that derived the Host player's walking destination from her rows could therefore either find nothing or walk
 * to a DIFFERENT subject, which is exactly the pair of readings the paired run must not be able to produce.
 *
 * WHY IT IS ITS OWN MODULE. Both records travel the fixture's existing record stream - the same file the Host player's
 * steps are written to - and the GENERATION is what binds a report to this publication rather than to whichever launch
 * wrote a line first. Both sides of that handshake are read here, so the runner's S1 gate and any future harness read one
 * implementation of "was she placed".
 *
 * AN ACT, NOT AN ASSUMPTION: S1 refuses to start without a matching `placed` record.
 */
import { readFileSync } from "node:fs";

/** The action name every placement record carries, so one reader can pick them out of a stream of steps. */
export const PLACEMENT_RECORD_ACTION = "placement";

/** A tile as the one spelling every reason code uses: `<x>,<y>`, or `null` for a tile that was never named. */
export const tileKey = (tile) => (tile === null || tile === undefined ? null : `${tile.x},${tile.y}`);

/** A published tile as an integer pair, or `null` when the record does not carry one. */
const readTile = (x, y) => (Number.isSafeInteger(x) && Number.isSafeInteger(y) ? Object.freeze({ x, y }) : null);

const readText = (value) => (typeof value === "string" && value.length > 0 ? value : null);

const readColor = (value) => {
  if (typeof value !== "string") return null;
  const parts = value.split(",");
  if (parts.length !== 3) return null;
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part) || Number(part) > 255) return null;
  }
  return value;
};

const readSpatialChest = (record, prefix) => {
  const tile = readTile(record?.[`${prefix}X`], record?.[`${prefix}Y`]);
  const address = readText(record?.[`${prefix}Id`]);
  const itemId = readText(record?.[`${prefix}Item`]);
  const displayName = readText(record?.[`${prefix}ItemName`]);
  const color = readColor(record?.[`${prefix}Color`]);
  if (tile === null || address === null || itemId === null || displayName === null || color === null) return null;
  return Object.freeze({ tile, address, itemId, displayName, color });
};

/**
 * The spatial-reference props and anchors, OR ABSENT WHEN THE RECORD CARRIES NO COMPLETE SET.
 *
 * A record without them keeps `placementAnchorsOf`'s original shape (no `spatial` key), so every existing reader and
 * assertion sees the publication it already understood; a partial spatial set is not assembled out of the fields that
 * happened to parse.
 */
const readSpatialAnchors = (record) => {
  const blueChest = readSpatialChest(record, "blueChest");
  const otherChest = readSpatialChest(record, "otherChest");
  const signTile = readTile(record?.signX, record?.signY);
  const signLabel = readText(record?.signLabel);
  const targetTile = readTile(record?.spatialTargetX, record?.spatialTargetY);
  const targetItemId = readText(record?.spatialTargetItem);
  const targetDisplayName = readText(record?.spatialTargetItemName);
  const away = readTile(record?.awayX, record?.awayY);
  if (
    blueChest === null ||
    otherChest === null ||
    signTile === null ||
    signLabel === null ||
    targetTile === null ||
    targetItemId === null ||
    targetDisplayName === null ||
    away === null
  )
    return null;
  return Object.freeze({
    blueChest,
    otherChest,
    sign: Object.freeze({ tile: signTile, label: signLabel }),
    target: Object.freeze({ tile: targetTile, itemId: targetItemId, displayName: targetDisplayName }),
    away,
  });
};

/**
 * The world's two anchors and the staging window the fixture placed her in, or `null` when this line carries none.
 *
 * ONE PARTIAL ANCHOR SET IS NOT AN ANCHOR SET. A record missing a tile, a container address, the item to take or either
 * end of the window is `null` here rather than a subject half assembled out of the fields that happened to parse: the
 * runner's refusal then names the record (`paired_companion_anchors_unpublished`) instead of a tile nobody published.
 */
export function placementAnchorsOf(record) {
  const crop = readTile(record?.cropX, record?.cropY);
  const chest = readTile(record?.chestX, record?.chestY);
  const separationMinimum = Number.isSafeInteger(record?.separationMin) ? record.separationMin : null;
  const separationMaximum = Number.isSafeInteger(record?.separationMax) ? record.separationMax : null;
  const location = readText(record?.location);
  if (crop === null || chest === null || location === null) return null;
  if (separationMinimum === null || separationMaximum === null) return null;
  const machineTile = readTile(record?.machineX, record?.machineY);
  const controlCropTile = readTile(record?.controlCropX, record?.controlCropY);
  const treeTile = readTile(record?.treeX, record?.treeY);
  const spatial = readSpatialAnchors(record);
  const anchors = {
    location,
    crop: Object.freeze({ tile: crop, itemId: readText(record.cropItem), displayName: readText(record.cropItemName) }),
    chest: Object.freeze({
      tile: chest,
      address: readText(record.chestId),
      itemId: readText(record.chestItem),
      displayName: readText(record.chestItemName),
    }),
    machine:
      machineTile === null
        ? null
        : Object.freeze({
            tile: machineTile,
            itemId: readText(record.machineItem),
            displayName: readText(record.machineItemName),
          }),
    controlCrop:
      controlCropTile === null
        ? null
        : Object.freeze({
            tile: controlCropTile,
            itemId: readText(record.controlCropItem),
            displayName: readText(record.controlCropItemName),
          }),
    tree: treeTile,
    separationMinimum,
    separationMaximum,
  };
  return Object.freeze(spatial === null ? anchors : { ...anchors, spatial });
}

/** Every placement record on the stream, in file order. A line that does not parse is skipped (another process appends). */
export function readPlacementRecords(path) {
  if (typeof path !== "string" || path.length === 0) return [];
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const records = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (parsed?.action !== PLACEMENT_RECORD_ACTION) continue;
    if (!(Number.isInteger(parsed?.x) && Number.isInteger(parsed?.y))) continue;
    records.push(
      Object.freeze({
        state: typeof parsed.state === "string" ? parsed.state : "unknown",
        reasonCode: typeof parsed.reasonCode === "string" ? parsed.reasonCode : null,
        location: typeof parsed.location === "string" ? parsed.location : null,
        tile: Object.freeze({ x: parsed.x, y: parsed.y }),
        requestedTile: Object.freeze({
          x: Number.isInteger(parsed.requestedX) ? parsed.requestedX : parsed.x,
          y: Number.isInteger(parsed.requestedY) ? parsed.requestedY : parsed.y,
        }),
        generation: generationOf(parsed.detail),
        anchors: placementAnchorsOf(parsed),
      }),
    );
  }
  return records;
}

/** The generation a record carries, out of the `;`-separated `key=value` detail both sides write. Never assumed. */
export function generationOf(detail) {
  if (typeof detail !== "string") return null;
  for (const part of detail.split(";")) {
    const at = part.indexOf("=");
    if (at <= 0) continue;
    if (part.slice(0, at).trim() === "generation") return part.slice(at + 1).trim();
  }
  return null;
}

/**
 * The newest publication, and the newest report made against THAT publication, from one read of the stream.
 *
 * `placed` is matched on the generation, so a report from an earlier launch of the same save cannot confirm this one.
 */
export function readPlacementHandshake(path) {
  const records = readPlacementRecords(path);
  const published =
    records.filter((record) => record.state === "published" && record.generation !== null).pop() ?? null;
  // A REFUSAL BEFORE ANY PUBLICATION IS STILL THE HOST'S ANSWER. The Host writes its own refusal onto the same stream
  // when it cannot build the world or resolve her, and it carries no generation because there was nothing to publish -
  // so it is surfaced here rather than left for a wait that could only report its own clock.
  if (published === null)
    return Object.freeze({
      published: null,
      placed: null,
      rejected: records.filter((record) => record.state === "rejected").pop() ?? null,
    });
  const answered = records.filter((record) => record.generation === published.generation);
  return Object.freeze({
    published,
    placed: answered.filter((record) => record.state === "placed").pop() ?? null,
    rejected: answered.filter((record) => record.state === "rejected").pop() ?? null,
  });
}

/**
 * Wait for her placement, or report by name that it never happened.
 *
 * A REFUSAL ENDS THE WAIT, under HER process's own code: a tile she could not stand on is a named fact, and reporting it
 * as a timeout would replace it with this run's clock. A TIMEOUT IS A REFUSAL TOO -
 * `paired_companion_placement_unconfirmed` with the tile that was published and the wall time spent - because a slice
 * that ran with her still in her Cabin would find no subject and blame the world for a handshake this run never
 * completed.
 *
 * `anchors` is the published world's own two subjects, or `null` when the publication carried none. It is returned rather
 * than looked up a second time: the run stages and walks from THESE, and the record that named the tile she stands on is
 * the same record that must name the world around it.
 */
export async function awaitCompanionPlacement({ path, timeoutMs, now = () => Date.now(), pollMs = 250 }) {
  const startedAtMs = now();
  const deadline = startedAtMs + timeoutMs;
  while (true) {
    const handshake = readPlacementHandshake(path);
    const elapsedMs = now() - startedAtMs;
    if (handshake.rejected !== null)
      return Object.freeze({
        confirmed: false,
        reasonCode: handshake.rejected.reasonCode ?? "paired_companion_placement_rejected",
        publishedTile: handshake.published?.tile ?? null,
        placedTile: handshake.rejected.tile,
        generation: handshake.published?.generation ?? null,
        anchors: handshake.published?.anchors ?? null,
        elapsedMs,
      });
    if (handshake.placed !== null)
      return Object.freeze({
        confirmed: true,
        reasonCode: null,
        publishedTile: handshake.published.tile,
        placedTile: handshake.placed.tile,
        generation: handshake.published.generation,
        anchors: handshake.published.anchors,
        elapsedMs,
      });
    if (now() >= deadline) {
      const where = handshake.published === null ? "unpublished" : tileKey(handshake.published.tile);
      return Object.freeze({
        confirmed: false,
        reasonCode: `paired_companion_placement_unconfirmed:${where}:${Math.max(0, Math.round(elapsedMs))}`,
        publishedTile: handshake.published?.tile ?? null,
        placedTile: null,
        generation: handshake.published?.generation ?? null,
        anchors: handshake.published?.anchors ?? null,
        elapsedMs,
      });
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, pollMs));
  }
}

/**
 * The observation that agrees with a placement the companion has just completed.
 *
 * <p>
 * MEASURED 2026-12-05 (`ef5e33f2`): the placement handshake confirmed her at `(45,9)` — seven tiles from the crop anchor, the
 * window the fixture promises — and the very next `observe` answered `(50,12)`, two tiles away, so `s1_attention` refused with
 * `paired_s1_companion_inside_the_old_radius:50,12:d=2:need=7`. The two readings are about different moments of an engine warp
 * that completes on its own frame, and the slice judged the earlier one. This polls until the world says what the handshake
 * already proved, and names the disagreement when it never does, instead of measuring a slice the world has not caught up to.
 * </p>
 */
/**
 * The window in which the world is expected to catch up with a warp.
 *
 * <p>
 * A warp completes on the engine's own frame; her body is hers and she may walk to work at any moment after that. Waiting the
 * slice's whole budget for agreement measured the second of those - measured 2026-12-06 (`97dd39a8`): the handshake confirmed
 * `(45,9)`, the check polled for minutes, and by the time it gave up she was tilling at `(63,31)`, so her own work was filed as a
 * disagreement with the placement.
 * </p>
 */
export const WORLD_CATCH_UP_MS = 3_000;

export async function awaitPlacedObservation({ observe, placedTile, timeoutMs, now = () => Date.now(), pollMs = 250 }) {
  const startedAtMs = now();
  const deadline = startedAtMs + Math.min(timeoutMs, WORLD_CATCH_UP_MS);
  let observed = null;
  let attempts = 0;
  // THE FIRST FRAME IS THE ONE THAT JUDGES THE PLACEMENT. She is autonomous and refusing to move is not her obligation, so a
  // disagreement found a moment later is her day starting rather than the handshake being wrong. Measured
  // `multiplayer-loop-40154cce`: the record confirmed `45,9` and nine polls over 3087 ms found `53,10` every time - eight
  // tiles she cannot have walked inside the first quarter second - and the one code could not tell that from "she strolled
  // off", which is a different owner and a different repair.
  let firstObserved = null;
  let firstElapsedMs = null;
  while (attempts === 0 || now() < deadline) {
    attempts += 1;
    observed = await observe();
    const tile = observed?.tile ?? null;
    if (firstObserved === null) {
      firstObserved = tile;
      firstElapsedMs = now() - startedAtMs;
    }
    if (
      tile !== null &&
      placedTile !== null &&
      Number(tile.x) === Number(placedTile.x) &&
      Number(tile.y) === Number(placedTile.y)
    )
      return Object.freeze({
        agreed: true,
        reasonCode: null,
        snapshot: observed,
        placedTile,
        observedTile: tile,
        firstObservedTile: firstObserved,
        firstObservedElapsedMs: firstElapsedMs,
        attempts,
        elapsedMs: now() - startedAtMs,
      });
    if (now() >= deadline) break;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, pollMs));
  }
  const first = `${String(firstObserved?.x ?? "?")},${String(firstObserved?.y ?? "?")}`;
  const placed = `${String(placedTile?.x ?? "?")},${String(placedTile?.y ?? "?")}`;
  // HER BODY IS HERS. A companion who is already a stride into her day is not a failed placement: the handshake that says
  // where she was put is the Mod's own post-warp read (`placedTile` against the published tile), and re-observing the world
  // later can only say where she has got to. `ece3acc28` split this by the runner's clock and `cf5a22e4` disproved that
  // reading: `first=91ms` at `44,10` against a record of `45,9` is ONE diagonal tile, i.e. a walk, not a record that never
  // took effect. The code now says what the reading is - she moved - and the caller decides what that is worth.
  return Object.freeze({
    agreed: false,
    reasonCode:
      `s1_placement_reported_but_she_moved:${first}:placed=${placed}` +
      `:attempts=${String(attempts)}:first=${String(firstElapsedMs ?? 0)}ms:within=${String(now() - startedAtMs)}ms`,
    snapshot: observed,
    placedTile,
    observedTile: observed?.tile ?? null,
    firstObservedTile: firstObserved,
    firstObservedElapsedMs: firstElapsedMs,
    attempts,
    elapsedMs: now() - startedAtMs,
  });
}
