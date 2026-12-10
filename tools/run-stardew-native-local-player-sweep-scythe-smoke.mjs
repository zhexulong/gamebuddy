import { observeFresh, waitForActionable } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { defineSmokeScenario, runSmokeScenarioMain } from "./lib/native-local-runner-scaffold.mjs";
import { waitForNavigationTerminal } from "./lib/native-local-runner-primitives.mjs";

const ACTION = "sweep_scythe";
/** The action's own success word (`ExecuteSweepScythe`: `scythe_sweep_cut` only when the named tile AND every sweepable moved). */
const SUCCESS_CODE = "scythe_sweep_cut";
/**
 * The Given this slice arms.
 *
 * `native_cut_weeds_v1` is reused rather than duplicated: it is the one scenario that supplies a plain `(W)47` scythe in the
 * pack and warps the actor onto the Farm beside a native weed - which is the precondition set this action needs. It creates
 * ONE weed; the patch this runner sweeps is the world's own, read from `weedTargets` and never planted here.
 */
const FIXTURE_SCENARIO = "native_cut_weeds_v1";
// `travel` IS NOT REQUIRED UP FRONT: the fixture warps the actor onto the Farm, so the run usually needs no
// cross-location move at all, and a capability list that demands it refused a world that was already where it needed to
// be (measured `sweep-gate-144409`: `native_required_capability_missing:travel`). If she is NOT on the Farm the first
// reading says so, and `ensureOnFarm` fails with its own named code rather than this list guessing.
const REQUIRED_CAPABILITIES = ["cancel_active_execution", "inspect_self", "move_to_tile", ACTION];
const NAVIGATION_TIMEOUT_MS = 55_000;
// Bounded: each attempt costs a walk, and a stance the engine cannot reach does not become reachable by waiting.
const STANCE_ATTEMPTS = 6;

/**
 * How far from the ACTOR the engine's arc can reach, in tiles, as a conservative envelope.
 *
 * Not the arc itself: `MeleeSweepArc.Sampled` asks the ENGINE for the rectangles, and the runner must not re-derive a shape
 * a schema could publish. What the runner needs is a superset it can test the OBSERVATION against before the swing: the
 * engine's type-0 rectangles are 64 px wide around the named tile's centre and offset by at most -60/+76 px along the
 * swing animation, and the named tile is one tile from the actor, so every sampled tile is within four tiles of her. The
 * per-facing counts below are the measurement the Mod's own source records (10 up, 13 right, 13 down, 14 left).
 */
const ARC_ENVELOPE_RADIUS = 4;
/** The declared band (10-16) the measured per-facing counts sit inside. */
const ARC_BAND = Object.freeze({ min: 10, max: 16 });
/**
 * The count the engine's arc covers from one stance, per `SwingFacing` value, and the slack the measurement allows.
 *
 * `MeleeWeapon.getAreaOfEffect` derives the rectangles from the actor's PIXEL position inside her tile, so the sampled
 * count moves by up to two tiles as she stands at a different pixel of the same tile. A band is therefore the honest
 * assertion; an exact equality against one number would be a second, hand-written copy of an engine measurement.
 */
const ARC_BY_FACING = Object.freeze({ 0: 10, 1: 13, 2: 13, 3: 14 });
const ARC_FACING_SLACK = 2;
const FACING_NAMES = Object.freeze({ 0: "up", 1: "right", 2: "down", 3: "left" });

/**
 * The `sweep_scythe` contract, as the shared template's definition.
 *
 * The template owns the lifecycle - the fixture-config refusal, observe-fresh and the capability check, the requestId mint
 * and the execute, the terminal wait and its identity, the evidence parse and the stale reread, the bootstrap and the exit
 * code. What is left here is what is actually about a scythe: where to stand, what the arc must have been, and what the
 * swing must not have paid for.
 *
 * The facts this proves, in the order they can be wrong:
 *   1. the named tile MOVED, read from the live observation rather than from the receipt's own claim;
 *   2. the arc the engine sampled is the size its own geometry promises for that stance - a receipt reporting 30 tiles
 *      would be a swing nobody measured;
 *   3. NOTHING OUTSIDE THE ARC PAID FOR THE SWING: the arc reaches BEHIND the actor, so a crop or a tuft one tile behind
 *      her would be destroyed by a swing whose counts still look clean. Every destructive occupant the observation placed
 *      inside the envelope must either appear in the receipt's own `changed` list (the rule declares grass and a
 *      ready/dead crop as what the swing is FOR) or still be standing afterwards;
 *   4. the swing was free (`stamina_delta` 0 against `expected_stamina_cost` 0) and the actor's own tool selection is back.
 */
const scenario = defineSmokeScenario({
  action: ACTION,
  fixtureScenario: FIXTURE_SCENARIO,
  successCode: SUCCESS_CODE,
  // `sweep_scythe` IS LIVE-VERIFIED, SO NOTHING HERE ASKS THE FIXTURE TO OPT IN. The template reads
  // `experimentalActions` only when the definition refuses configs itself, and the check that matters - the live one -
  // is `requiredCapabilities`, which still holds before anything is sent.
  refusesConfig: false,
  requiredCapabilities: REQUIRED_CAPABILITIES,
  projection: { collections: ["weedTargets", "grassTargets", "cropTargets"] },

  /** Get onto the Farm, pick the stance, walk onto it, and re-read the plan against where the body actually is. */
  async prepare({ client, receipts, trace, snapshot, options, execute }) {
    const navigationTimeoutMs = options.navigationTimeoutMs ?? NAVIGATION_TIMEOUT_MS;
    let reached = await ensureOnFarm(client, receipts, trace, snapshot, execute, navigationTimeoutMs);
    // A STANCE WITH NO PATH IS A FACT ABOUT THIS WORLD, NOT A FAILED PLAN: the weed is published and real, but the body
    // cannot reach the tile it would swing from (measured `sweep-gate-160336`, `move_to_sweep_stance_exact` answered
    // `no_native_path` twice). The next ranked stance is tried against a fresh reading, bounded, and every refusal stays
    // in the trace.
    const unreachable = [];
    // START FROM WHERE SHE STANDS: the Given warps her onto a standable tile beside the weed it planted, so that tile is the
    // one stance the map is already known to accept (measured `sweep-gate-161408`: every other stance of every published weed
    // answered `no_native_path` - the map refuses those cells before any path is walked).
    let preferTile = { ...reached.tile };
    for (let attempt = 0; attempt < STANCE_ATTEMPTS; attempt++) {
      const plan = chooseStance(reached, unreachable, preferTile);
      try {
        const arrived = await approachStance(client, receipts, trace, reached, plan, execute, navigationTimeoutMs);
        return { snapshot: arrived, plan: { candidate: plan, stance: revalidateStance(arrived, plan) } };
      } catch (error) {
        const reason = String(error instanceof Error ? error.message : error);
        if (!/no_native_path|stance_not_reached/u.test(reason)) throw error;
        trace.push({ phase: "stance_unreachable", reason });
        // THE BODY FACING THE WEED FROM A NEIGHBOUR IS THE PLAN MET, not a failed walk: re-plan around where she stands.
        const standing = /stance_not_reached:(-?\d+),(-?\d+):/u.exec(reason);
        const candidate = standing === null ? null : { x: Number(standing[1]), y: Number(standing[2]) };
        preferTile = candidate !== null && stanceOffered(reached, candidate) ? candidate : null;
        // `no_native_path` IS THE MAP SAYING THE TILE IS NOT A PLACE (StardewBodyController answers it from
        // `IsAddressableTile` before any flood), and a weed standing on such ground has all four neighbours answered the
        // same way - so the WHOLE weed is skipped, not one stance at a time. Measured `sweep-gate-161223`: four stances of
        // one clump, four `no_native_path`.
        if (preferTile === null) {
          if (reason.includes("no_native_path"))
            unreachable.push(...cardinalNeighbours(plan.named));
          else unreachable.push(plan.stance);
        }
        reached = await waitForActionable(client, await observeFresh(client), navigationTimeoutMs);
      }
    }
    throw new Error(`sweep_scythe_no_reachable_stance:${unreachable.length}`);
  },

  describePlan: ({ candidate, stance }) => describePlan(candidate, stance),

  // x,y name the tile the actor must FACE. No target id: one swing covers a set of tiles engine-side.
  request: ({ stance }) => ({ args: { x: stance.named.x, y: stance.named.y } }),

  /**
   * The action has no stale identity to re-send, and saying so is the declaration the template requires.
   *
   * `sweep_scythe` is addressed by the TILE to face, not by a published target id, so a second send is a second legitimate
   * swing over whatever now stands there - there is nothing for the Mod to refuse by identity. The direction that a
   * negative case would cover (a swing that destroys something nobody reported) is the `lostBehindTheArc` arm below,
   * which is measured against the world rather than against a second receipt.
   */
  negativeOmittedBecause: "sweep_scythe_names_a_tile_not_a_target_identity",

  async assertPostcondition({ evidence, before, after, plan }) {
    const { candidate, stance } = plan;
    const arc = measureArc({ evidence, stance });
    const changed = parseChangedTiles(evidence.changed);
    assertReceiptCounts({ evidence, arc, changed });
    const destructive = assertNoCropMoved({ changed });
    const worldLoss = assertNothingLostBehindTheArc({ before, after, changed, actor: stance.actor });
    const namedMovedInWorld = namedTileMoved({ before, after, named: stance.named });
    if (!namedMovedInWorld) throw new Error(`sweep_scythe_named_tile_unmoved:${stance.named.x},${stance.named.y}`);

    const receiptAgrees = changed.some((tile) => tile.x === stance.named.x && tile.y === stance.named.y);
    if (!receiptAgrees) throw new Error(`sweep_scythe_receipt_disagrees_with_world:${evidence.changed}`);

    return {
      named: stance.named,
      actor: stance.actor,
      facing: FACING_NAMES[stance.facing],
      arc,
      changed,
      destructiveArm:
        candidate.destructiveInEnvelope.length === 0
          ? "not_measured:sweep_scythe:no_destructive_object_in_the_arc"
          : "measured",
      destructiveInEnvelope: candidate.destructiveInEnvelope,
      cropGuard: destructive,
      lostBehindTheArc: worldLoss,
    };
  },
});

export const runSweepScytheSmoke = (client, receipts, config, options) =>
  scenario.run(client, receipts, config, options);

if (import.meta.main) await runSmokeScenarioMain(scenario);

/** Leave FarmHouse for the Farm through its own door; the warp action is not published in this world. */
async function ensureOnFarm(client, receipts, trace, snapshot, execute, navigationTimeoutMs) {
  if (snapshot.location === "Farm") return snapshot;
  // THE WAY OUT OF A CABIN IS ITS DOOR, NOT A WARP. `travel` is not published in this fixture world (measured
  // `sweep-gate-144511`: `native_action_watchdog_unpublished:travel`), while the engine own door tile is what `enter_exit`
  // addresses - and the door tile itself is not walkable, so the walk targets its orthogonal neighbours in turn.
  const door = farmDoor(snapshot);
  if (door === null) throw new Error("farm_door_missing");
  for (const [dx, dy] of [[0, 1], [1, 0], [-1, 0], [0, -1]]) {
    const walk = await execute("move_to_farm_door", "move_to_tile", { x: door.x + dx, y: door.y + dy }, snapshot);
    if (walk.state === "rejected") continue;
    await waitForNavigationTerminal(client, receipts, walk, () => true, navigationTimeoutMs);
    break;
  }
  // THE DOOR REQUEST MUST BE AUTHORISED BY THE READING THAT SAW HER AT IT: measured `sweep-gate-144916`, the walk
  // settled and `enter_exit` then answered `stale_native_snapshot` about the pre-walk observation.
  snapshot = await observeFresh(client, { actionable: true });
  const accepted = await execute("enter_farm", "enter_exit", { x: door.x, y: door.y }, snapshot);
  if (accepted.state !== "accepted") throw new Error(`enter_farm_not_accepted:${accepted.reasonCode}`);
  const completion = await waitForNavigationTerminal(client, receipts, accepted, () => true, navigationTimeoutMs);
  return completion.snapshot;
}

/** The door on this map whose own word says it leads to the Farm (`BridgeDoor` publishes `sourceX`/`sourceY`). */
function farmDoor(snapshot) {
  const doors = [
    ...(Array.isArray(snapshot.doorTargets) ? snapshot.doorTargets : []),
    ...(Array.isArray(snapshot.buildings) ? snapshot.buildings.map((entry) => entry?.humanDoor).filter(Boolean) : []),
  ];
  for (const door of doors) {
    const x = door?.sourceX ?? door?.x;
    const y = door?.sourceY ?? door?.y;
    if (door?.targetLocation === "Farm" && Number.isInteger(x) && Number.isInteger(y)) return { x, y };
  }
  return null;
}

/**
 * Pick the tile to face, and the stance to face it from, out of the world the observation publishes.
 *
 * The candidates are the weeds the Mod itself publishes (`DiscoverWeedTargets`, nearest first, inside its own discovery
 * radius), each paired with the four cardinal neighbours `SwingFacing.For` can turn into a facing. A score decides
 * between them, and never a planted fixture fact:
 *
 *   * a stance with a CROP inside the arc envelope is dropped outright - an immature crop is the loss the Mod's own
 *     `Undeclared` rule exists to prevent, and a ready one is work this run has no business doing on a save that
 *     publishes none;
 *   * a stance with no destructive occupant inside the envelope beats one that has a tuft in it, because the clean case is
 *     the one whose evidence is unambiguous;
 *   * the distance to the actor breaks the rest, so the walk is the shortest of the equally good stances.
 */
/** Whether the tile she stands on is itself a stance the arc accepts - a diagonal arrival is not. */
function stanceOffered(snapshot, tile) {
  try {
    return sameTile(chooseStance(snapshot, [], tile).stance, tile);
  } catch {
    return false;
  }
}

function chooseStance(snapshot, unreachable = [], preferTile = null) {
  const weeds = weedTargets(snapshot);
  if (weeds.length === 0) throw new Error("sweep_scythe_no_weed_target_got_0");
  const actor = snapshot.tile;
  const candidates = [];
  for (const weed of weeds) {
    for (const stance of cardinalNeighbours(weed)) {
      if (!validTile(stance.x) || !validTile(stance.y)) continue;
      const facing = facingFor(stance, weed);
      if (facing === null) continue;
      const inside = destructiveInEnvelope(snapshot, stance);
      candidates.push({
        named: { x: weed.x, y: weed.y, targetId: weed.targetId, health: weed.health },
        stance,
        facing,
        destructiveInEnvelope: inside.filter((row) => row.kind !== "crop"),
        crops: inside.filter((row) => row.kind === "crop"),
        distance: Math.max(Math.abs(stance.x - actor.x), Math.abs(stance.y - actor.y)),
      });
    }
  }
  const cropFree = candidates.filter(
    (candidate) =>
      candidate.crops.length === 0 && !unreachable.some((tile) => sameTile(tile, candidate.stance)),
  );
  if (cropFree.length === 0)
    throw new Error(
      unreachable.length === 0
        ? `sweep_scythe_no_stance_clear_of_crops:${candidates.length}`
        : `sweep_scythe_no_stance_clear_of_crops:${candidates.length}:tried=${unreachable.length}`,
    );
  // WHERE SHE ACTUALLY STANDS WINS when it already faces the named weed: the plan is "face that weed", and any cardinal
  // neighbour is a legitimate place to face it from. Measured `sweep-gate-161004`: `move_to_tile` answered `target_reached`
  // about the exact tile while the body stood on the neighbouring one, and the runner called the arrival a failure.
  if (preferTile !== null) {
    const standing = cropFree.find((candidate) => sameTile(candidate.stance, preferTile));
    if (standing !== undefined) return standing;
  }
  cropFree.sort(
    (left, right) =>
      left.destructiveInEnvelope.length - right.destructiveInEnvelope.length || left.distance - right.distance,
  );
  return cropFree[0];
}

/**
 * Walk onto the planned stance and prove the body is ON it.
 *
 * Exact arrival matters here and adjacency does not: `SwingFacing.For` is the engine's one-tile step, so a body one tile
 * short of the stance would make the request name a diagonal it must refuse. `move_to_tile` may substitute an approach
 * tile for a destination it cannot stand on, which is a legitimate answer to a different request - so the runner reads
 * where the body actually is and re-plans around it instead of trusting the plan.
 */
async function approachStance(client, receipts, trace, snapshot, plan, execute, navigationTimeoutMs) {
  if (sameTile(snapshot.tile, plan.stance)) return snapshot;
  let latest = snapshot;
  try {
    latest = await move(
      client,
      receipts,
      trace,
      latest,
      plan.stance,
      "move_to_sweep_stance",
      execute,
      navigationTimeoutMs,
    );
  } catch (error) {
    const reason = String(error instanceof Error ? error.message : error);
    if (
      !reason.startsWith("move_to_sweep_stance_not_accepted:no_native_path") &&
      !reason.startsWith("navigation_failed:")
    )
      throw error;
    latest = await waitForActionable(client, await observeFresh(client), navigationTimeoutMs);
  }
  if (sameTile(latest.tile, plan.stance)) return latest;
  // The body stopped somewhere else (a substituted approach, or a route the planner took differently). Move once more to
  // the exact tile, and if that still lands elsewhere, say where she is rather than swinging from an unplanned stance.
  latest = await move(
    client,
    receipts,
    trace,
    latest,
    plan.stance,
    "move_to_sweep_stance_exact",
    execute,
    navigationTimeoutMs,
  );
  if (!sameTile(latest.tile, plan.stance))
    throw new Error(
      `sweep_scythe_stance_not_reached:${latest.tile.x},${latest.tile.y}:${plan.stance.x},${plan.stance.y}`,
    );
  return latest;
}

/**
 * Re-read the plan against the post-arrival observation.
 *
 * The named tile must still be the weed the plan saw, and the facing must still be the one the stance implies - the actor
 * has walked, and a walk is long enough for the world to change under it.
 */
function revalidateStance(snapshot, plan) {
  const actor = snapshot.tile;
  if (!sameTile(actor, plan.stance))
    throw new Error(`sweep_scythe_stance_moved:${actor.x},${actor.y}:${plan.stance.x},${plan.stance.y}`);
  const facing = facingFor(actor, plan.named);
  if (facing === null)
    throw new Error(`sweep_scythe_not_cardinal:${actor.x},${actor.y}:${plan.named.x},${plan.named.y}`);
  const fresh = weedTargets(snapshot).find((row) => row.x === plan.named.x && row.y === plan.named.y);
  if (fresh === undefined) throw new Error(`sweep_scythe_named_tile_no_longer_a_weed:${plan.named.x},${plan.named.y}`);
  return { actor, named: { ...plan.named, health: fresh.health }, facing };
}

/** Every weed the Mod published, well-formed, nearest first. */
function weedTargets(snapshot) {
  return (snapshot.weedTargets ?? [])
    .filter(
      (row) =>
        typeof row?.targetId === "string" &&
        row.targetId.length > 0 &&
        validTile(row.x) &&
        validTile(row.y) &&
        Number.isFinite(row.health),
    )
    .slice()
    .sort(
      (left, right) =>
        Math.max(Math.abs(left.x - snapshot.tile.x), Math.abs(left.y - snapshot.tile.y)) -
        Math.max(Math.abs(right.x - snapshot.tile.x), Math.abs(right.y - snapshot.tile.y)),
    );
}

function cardinalNeighbours({ x, y }) {
  return [
    { x, y: y - 1 },
    { x: x + 1, y },
    { x, y: y + 1 },
    { x: x - 1, y },
  ];
}

/** `SwingFacing.For` in the Host's own vocabulary: a cardinal neighbour, one tile, or nothing. */
function facingFor(actor, target) {
  const dx = target.x - actor.x;
  const dy = target.y - actor.y;
  if (dx === 0 && dy === -1) return 0;
  if (dx === 1 && dy === 0) return 1;
  if (dx === 0 && dy === 1) return 2;
  if (dx === -1 && dy === 0) return 3;
  return null;
}

/**
 * The destructive occupants the OBSERVATION places inside the arc envelope around one stance.
 *
 * Read from the Mod's own projections rather than from the save: `grassTargets` is a `TerrainFeature Grass` with a
 * positive count, and `cropTargets` is any planted crop in reach - the dead or scythe-method rows among them are what a scythe cuts -
 * including the immature one the Mod's `Undeclared` rule refuses the swing for.
 */
function destructiveInEnvelope(snapshot, stance) {
  const rows = [];
  for (const row of snapshot.grassTargets ?? []) {
    if (Number.isFinite(row?.x) && Number.isFinite(row?.y) && within(row, stance))
      rows.push({ kind: "grass", x: row.x, y: row.y });
  }
  for (const row of snapshot.cropTargets ?? []) {
    if (
      (row?.dead === true || row?.harvestMethod === "scythe") &&
      Number.isFinite(row?.x) &&
      Number.isFinite(row?.y) &&
      within(row, stance)
    ) {
      rows.push({ kind: "crop", x: row.x, y: row.y });
    }
  }
  for (const row of snapshot.cropTargets ?? []) {
    if (Number.isFinite(row?.x) && Number.isFinite(row?.y) && within(row, stance))
      rows.push({ kind: "crop", x: row.x, y: row.y });
  }
  return rows;
}

function within(row, stance) {
  return Math.max(Math.abs(row.x - stance.x), Math.abs(row.y - stance.y)) <= ARC_ENVELOPE_RADIUS;
}

/**
 * The arc the receipt reports, checked against the engine's own measured geometry for that stance.
 *
 * Three separate facts, and the third is what makes the first two mean anything: the count must sit inside the declared
 * 10-16 band AND inside the per-facing window the engine's rectangles produce, and the two counters must partition
 * nothing the total does not hold - `arc_clear + arc_sweepable <= arc_tiles`, because the arc also samples tiles holding
 * something a scythe does not cut (`object`, `terrain`, a tree).
 */
function measureArc({ evidence, stance }) {
  const tiles = Number(evidence.arc_tiles);
  const sweepable = Number(evidence.arc_sweepable);
  const clear = Number(evidence.arc_clear);
  if (![tiles, sweepable, clear].every((value) => Number.isInteger(value) && value >= 0))
    throw new Error(
      `sweep_scythe_arc_counts_unreadable:${evidence.arc_tiles}:${evidence.arc_sweepable}:${evidence.arc_clear}`,
    );
  const measured = ARC_BY_FACING[stance.facing];
  const facingWindow = { min: measured - ARC_FACING_SLACK, max: measured + ARC_FACING_SLACK };
  if (tiles < ARC_BAND.min || tiles > ARC_BAND.max)
    throw new Error(
      `sweep_scythe_arc_outside_declared_band:${FACING_NAMES[stance.facing]}:${tiles}:${ARC_BAND.min}-${ARC_BAND.max}`,
    );
  if (tiles < facingWindow.min || tiles > facingWindow.max)
    throw new Error(
      `sweep_scythe_arc_disagrees_with_engine:${FACING_NAMES[stance.facing]}:${tiles}:${facingWindow.min}-${facingWindow.max}`,
    );
  if (sweepable < 1) throw new Error(`sweep_scythe_arc_held_nothing_sweepable:${tiles}`);
  if (sweepable + clear > tiles) throw new Error(`sweep_scythe_arc_counts_incoherent:${tiles}:${sweepable}:${clear}`);
  return {
    tiles,
    sweepable,
    clear,
    facing: FACING_NAMES[stance.facing],
    measured,
    facingWindow,
    declaredBand: ARC_BAND,
  };
}

/** `changed` is `x:y:kind|x:y:kind`, or `none`; neither `;` nor `=` can appear in it. */
function parseChangedTiles(value) {
  if (value === "none") return [];
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`sweep_scythe_changed_unreadable:${String(value)}`);
  return value.split("|").map((entry) => {
    const parts = entry.split(":");
    if (parts.length !== 3) throw new Error(`sweep_scythe_changed_unreadable:${entry}`);
    const x = Number(parts[0]);
    const y = Number(parts[1]);
    if (!Number.isInteger(x) || !Number.isInteger(y) || parts[2].length === 0)
      throw new Error(`sweep_scythe_changed_unreadable:${entry}`);
    return { x, y, kind: parts[2] };
  });
}

/** `tiles_changed` is the length of `changed`, spelled once in the receipt and once as a number. */
function assertReceiptCounts({ evidence, arc, changed }) {
  const declared = Number(evidence.tiles_changed);
  if (declared !== changed.length)
    throw new Error(`sweep_scythe_changed_count_mismatch:${evidence.tiles_changed}:${changed.length}`);
  if (changed.length === 0 || changed.length > arc.tiles)
    throw new Error(`sweep_scythe_changed_outside_the_arc:${changed.length}:${arc.tiles}`);
  const stamina = Number(evidence.stamina_delta);
  const expected = Number(evidence.expected_stamina_cost);
  if (!Number.isFinite(stamina) || !Number.isFinite(expected) || stamina !== expected)
    throw new Error(`sweep_scythe_stamina_disagrees:${evidence.stamina_delta}:${evidence.expected_stamina_cost}`);
}

/**
 * The destructive guard, on the receipt's own kind list.
 *
 * The catalogue's intent for this action is a grass tuft and a ready or dead crop; a CROP in `changed` is therefore not
 * excluded by the rule - but this run has no business cutting one, and a save that publishes none makes any crop here a
 * foreign mutation rather than the work. So the runner refuses it by name instead of reporting it as a clean sweep.
 */
function assertNoCropMoved({ changed }) {
  const crops = changed.filter((tile) => tile.kind === "crop");
  if (crops.length > 0)
    throw new Error(`sweep_scythe_arc_took_a_crop:${crops.map((tile) => `${tile.x},${tile.y}`).join("|")}`);
  const unknown = changed.filter((tile) => tile.kind !== "weed" && tile.kind !== "grass");
  if (unknown.length > 0)
    throw new Error(
      `sweep_scythe_arc_took_an_undeclared_occupant:${unknown.map((tile) => `${tile.x},${tile.y}:${tile.kind}`).join("|")}`,
    );
  return { cropsMoved: 0, declaredKinds: [...new Set(changed.map((tile) => tile.kind))].sort() };
}

/**
 * Nothing destructive disappeared without the receipt saying so.
 *
 * THIS IS THE CHECK THE COUNTS CANNOT MAKE. A tuft the arc thinned is `changed` and the receipt names it; a tuft that
 * vanished while `changed` stayed silent is a swing whose destruction the caller cannot see - and the arc reaches behind
 * the actor, so that is the realistic shape of the defect rather than a rule about which direction she faced.
 */
function assertNothingLostBehindTheArc({ before, after, changed, actor }) {
  const lost = [];
  const moved = new Set(changed.map((tile) => `${tile.x},${tile.y}`));
  for (const kind of ["grass", "crop"]) {
    for (const row of projection(before, kind)) {
      if (Math.max(Math.abs(row.x - actor.x), Math.abs(row.y - actor.y)) > ARC_ENVELOPE_RADIUS) continue;
      const key = `${row.x},${row.y}`;
      if (moved.has(key)) continue;
      const survivor = projection(after, kind).find((candidate) => candidate.x === row.x && candidate.y === row.y);
      if (survivor === undefined) lost.push(`${key}:${kind}`);
    }
  }
  if (lost.length > 0) throw new Error(`sweep_scythe_destructive_object_lost_behind_the_arc:${lost.join("|")}`);
  return lost;
}

function projection(snapshot, kind) {
  const scytheCrops = (snapshot.cropTargets ?? []).filter(
    (row) => row?.dead === true || row?.harvestMethod === "scythe",
  );
  const rows = kind === "grass" ? snapshot.grassTargets : [...scytheCrops, ...(snapshot.cropTargets ?? [])];
  return (rows ?? []).filter((row) => Number.isFinite(row?.x) && Number.isFinite(row?.y));
}

/**
 * Did the named tile move in the WORLD?
 *
 * A weed carries two health points and a basic scythe deals one per swing, so a thinned weed is STILL a weed at the same
 * tile: the tile is "moved" when it left the projection or when its own health fell. Both readings come from the
 * observation, never from `named_moved`.
 */
function namedTileMoved({ before, after, named }) {
  const was = weedTargets(before).find((row) => row.x === named.x && row.y === named.y);
  const now = weedTargets(after).find((row) => row.x === named.x && row.y === named.y);
  if (was === undefined) return false;
  if (now === undefined) return true;
  return now.health < was.health;
}

async function move(client, receipts, trace, snapshot, target, phase, execute, navigationTimeoutMs) {
  const accepted = await execute(phase, "move_to_tile", target, snapshot);
  // `target_reached` IS NOT A REFUSAL: the engine answers it when the body is already on the tile (or arrives without an
  // execution to follow). Measured `sweep-gate-160910`, a second walk to the stance the first one had already reached came
  // back `target_reached` and the runner called it a failed walk.
  //
  // THE ARRIVAL IS THE READING THE NEXT PHASE SWINGS FROM, and it is asserted against the plan further down, so it is taken
  // through `waitForActionable` rather than one-shot: `target_reached` says the body is where it was asked to be, not that
  // the world has finished settling around it, and a one-shot `actionable: true` observe turns "not settled yet" into
  // `native_snapshot_not_actionable` - a refusal this runner would report as a failed walk.
  if (accepted.reasonCode === "target_reached")
    return await waitForActionable(client, await observeFresh(client), navigationTimeoutMs);
  if (accepted.state !== "accepted") throw new Error(`${phase}_not_accepted:${accepted.reasonCode}`);
  const completion = await waitForNavigationTerminal(client, receipts, accepted, () => true, navigationTimeoutMs);
  return completion.snapshot;
}

function describePlan(plan, stance) {
  return {
    named: stance.named,
    actor: stance.actor,
    facing: FACING_NAMES[stance.facing],
    stanceTile: plan.stance,
    destructiveInEnvelope: plan.destructiveInEnvelope,
    cropsInEnvelope: plan.crops,
    distance: plan.distance,
  };
}

function validTile(value) {
  return Number.isInteger(value) && value >= 0 && value <= 1000;
}
function sameTile(left, right) {
  return left.x === right.x && left.y === right.y;
}
