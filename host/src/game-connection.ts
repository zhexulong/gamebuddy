import type { GameIntegrationAdapter } from "./game-integration-adapter.js";
import type { KnowledgeBundle } from "./knowledge.js";
import type {
  ActionRegistration,
  DataQueryRequest,
  DataQueryResult,
  ExecutionReceipt,
  FarmhandPolicyIdentity,
  NavigationReadRequest,
  NavigationReadResult,
  ObserveSceneRequest,
  ObserveSceneResult,
  ObservationLook,
  ObserveAsker,
  Snapshot,
  PlayerSocialQueryRequest,
  PlayerSocialQueryResult,
  Scope as StardewScope,
  TileAreaQuery,
  TileAreaResult,
  TileAreaRow,
} from "./extensions/stardew/bridge/protocol.js";

/**
 * Compatibility state exposed by the first Stardew bridge adapter. Other
 * integrations may keep a different opaque state behind their adapter port.
 */
export type StardewBridgeConnectionState = Readonly<{
  connected: boolean;
  sessionId: string | null;
  capabilities: readonly string[];
  /**
   * Authenticated Mod registration projection for this connection generation.
   * Production bridge clients populate it from hello_ack; absence is treated as
   * an empty catalog so a partial or stale adapter never materializes an action.
   */
  catalogRegistrations?: readonly ActionRegistration[];
  /** Current authenticated Mod availability projection; absent means no action may materialize. */
  catalogRevision?: number;
  policyIdentity?: FarmhandPolicyIdentity;
  enabledActionIds?: readonly string[];
  /**
   * Why this Mod cannot honour an ActionProgram, when it says so on hello_ack. Published so the Host can project
   * the capability honestly: mounting the program tools while every submission is refused advertises something the
   * Mod cannot do (measured 2026-10-18: real submissions, every one refused `body_program_journal_unavailable`).
   * Absent means the Mod did not say, which is treated as available - the pre-existing behaviour.
   */
  bodyProgramUnavailableReason?: string | null;
  snapshot: Snapshot | null;
  latestReceipt: ExecutionReceipt | null;
  latestReasonCode: string | null;
  /**
   * THE RECTANGLES THIS SESSION HAS READ, kept PER MAP and merged by revision - not only the last one.
   *
   * <p>
   * A family row is only published inside the Mod's discovery radius (`ExecutionManager.TargetDiscoveryRadius`), so a
   * target outside it is in NO family - and the plan compiler read that silence as "measured, and empty". The one
   * reader that reaches such a tile is the rectangle query, and until this field existed its answer went to the model
   * and nowhere else: `TileAreaQuery.Answer` is stateless on the Mod side, and on this side the answer was kept as ONE
   * slot. So a plan that read a strip and then read the doorway lost the strip: the second rectangle replaced the first,
   * and a tile she had named a minute earlier could no longer be planned on.
   * </p>
   * <p>
   * OPTIONAL, because the state is built by every connection fixture in this repository and absent means this session
   * never asked. Only an ANSWERED rectangle is recorded, and the retention's bounds are `RETAINED_TILE_READS_PER_MAP`
   * rectangles per map and `RETAINED_TILE_READ_MAPS` maps; what either bound dropped travels with the record
   * (`droppedRectangles`, `droppedMaps`) so a reading is never silently short.
   * </p>
   */
  tileWorkspace?: StardewTileWorkspace;
}>;

/**
 * One answered rectangle read, as the session keeps it: which tiles, what stood on them, and how many reads came
 * before.
 *
 * The rows are the Mod's own `TileAreaRow`s, kept whole rather than narrowed to the coordinate and the occupant kind: the
 * same answer is what a plan LOOPS (`snapshot.observed` for the rectangle just read, `snapshot.observedOnThisMap` for
 * every read of that map), and a loop chooses between tiles on `tillable`, `hoed`,
 * `passable` and the occupant - so a row narrowed to what the single-tile proof needed is an answer the plan cannot use.
 * The id and the slot are still not the reader's to mint: the Mod mints them at the moment it acts, or refuses.
 */
export type StardewTileRead = Readonly<{
  /** The map the rectangle was read on, or null when the Mod's answer did not state it. */
  location: string | null;
  /** The world revision it was read at. RECORDED, never compared: a stale read is a permission, not a promise. */
  revision: number;
  /** Host wall clock when the answer arrived. Published so the age of a reading is readable; never a bound on it. */
  atMs: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /**
   * This rectangle's position in the session's own count of answered rectangles, this one included.
   *
   * It IDENTIFIES the reading - the count only ever grows, so two rectangles of one session never share a number - and
   * it no longer means "an earlier read's rows are gone": earlier rectangles are kept beside this one, per map
   * (`StardewTileWorkspace`).
   */
  reads: number;
  rows: readonly TileAreaRow[];
}>;

/**
 * How many rectangles ONE MAP keeps, while the session stays attached.
 *
 * THE BOUND IS ON RECTANGLES rather than on tiles because a rectangle is what she asked for and what its answer proves;
 * each one is already bounded by the Mod's own `areaLimit`, so `RETAINED_TILE_READS_PER_MAP` rectangles carry at most
 * that many tiles each. Four is sized from the reading the plan tool teaches - one strip plus the doorways and patches
 * of the same errand - and it is published in every plan answer (`observation.rectanglesBound`), so a reader learns that
 * an old rectangle can be dropped instead of discovering it as a missing tile.
 */
export const RETAINED_TILE_READS_PER_MAP = 4;

/**
 * How many MAPS one session keeps, most recently read first.
 *
 * A session that walks the farm, the mine and the town keeps the readings it needs; a session that tours a hundred maps
 * drops the least recently read one rather than growing without bound. `droppedMaps` carries the loss.
 */
export const RETAINED_TILE_READ_MAPS = 8;

/**
 * One tile the workspace kept, beside the reading it came from.
 *
 * The REVISION IS THE TILE'S OWN (`TileAreaRow.observedAtRevision`), because a rectangle larger than one message arrives
 * as several pages and pages are decoded at different instants: two tiles of one answer can be minutes apart, so a
 * consumer that had one revision for the merge could not say which part of it it was looking at.
 */
export type StardewTileReading = Readonly<{
  row: TileAreaRow;
  /** Host wall clock when the rectangle this tile came from arrived. */
  atMs: number;
  /** The `reads` number of the rectangle this tile came from: which of the session's readings it is. */
  reads: number;
}>;

/**
 * One tile an entry snapshot RE-MEASURED, so the reading kept for it is withdrawn rather than served.
 *
 * Withdrawal, not an update: what stood on the tile now is a game fact, and the only source of game facts on this side
 * is a reading of it. A retained row is dropped when the snapshot that compiled the plan provably looked at that tile
 * (it is inside the snapshot's own `discoveryRadius`) at a NEWER revision than the rectangle was read at - and the plan
 * answer names every tile withdrawn, so the loss of a reading is a statement rather than a hole.
 */
export type StardewTileSupersession = Readonly<{
  x: number;
  y: number;
  /**
   * The row's own revision (`TileAreaRow.observedAtRevision`): what the plan is no longer allowed to assume.
   */
  revision: number;
}>;

/** The rectangles ONE MAP keeps, most recently read first, and what the retention's bound already dropped. */
export type StardewMapTileReads = Readonly<{
  location: string | null;
  rectangles: readonly StardewTileRead[];
  droppedRectangles: number;
}>;

/**
 * THE WORKSPACE: what this session has read, per map, inside the retention's two bounds.
 *
 * <p>
 * A MAP IS THE JOIN KEY because an observation belongs to the map it was read on - a Farm rectangle proves nothing about
 * a mine tile - and because a read of another area must never erase this one. Reading the doorway after the strip adds a
 * rectangle; it does not replace the strip.
 * </p>
 * <p>
 * `reads` is the session's own count of ANSWERED rectangles, the same number each rectangle carries, so a reading can be
 * named ("the third read") in a refusal without keeping the first two.
 * </p>
 */
export type StardewTileWorkspace = Readonly<{
  /** How many rectangles this session has answered, all maps. */
  reads: number;
  /** The maps this session has read, the map with the newest reading first. At most `RETAINED_TILE_READ_MAPS`. */
  maps: readonly StardewMapTileReads[];
  /** How many maps the retention's bound already dropped. */
  droppedMaps: number;
}>;

/**
 * The fresh snapshot the merge is judged against: which map, at which revision, and how far its families reach.
 *
 * Every field is the snapshot's own published fact (`Snapshot.location`, `.revision`, `.discoveryRadius`, `.tile`), so
 * the rule below never has to guess a window: the Mod states it, and `validateSnapshot` refuses a frame without it.
 */
export type StardewTileObservationWindow = Readonly<{
  location: string;
  revision: number;
  discoveryRadius: number;
  actorTile: Readonly<{ x: number; y: number }> | null;
}>;

/** One map's reading as the plan compiler consumes it: the tiles that survived, and the ones this snapshot replaced. */
export type StardewTileObservation = Readonly<{
  /** The map these tiles were read on. */
  location: string;
  /**
   * EVERY rectangle this map keeps, merged: one entry per tile, the newest reading of a tile winning, superseded tiles
   * not here. The map is the population - a consumer that means the ONE rectangle read last wants `newestRead`.
   */
  tiles: readonly StardewTileReading[];
  /**
   * The tiles of the ONE rectangle this map answered LAST, after the same withdrawal `tiles` gets.
   *
   * <p>
   * THE TWO POPULATIONS ARE DIFFERENT FACTS and both are owed: `tiles` is what this map has been read for, which a
   * region plan means; this is the area the caller just asked for, which a plan written straight after one read means.
   * A tile the newest rectangle read cannot be overridden by an older one, so these are exactly its surviving rows, in
   * the order the answer published them.
   * </p>
   */
  newestRead: readonly StardewTileReading[];
  /**
   * The tiles of that rectangle this entry snapshot re-measured, so an empty `newestRead` beside a kept rectangle is a
   * named loss rather than a reading nobody made.
   */
  newestReadWithdrawn: readonly StardewTileSupersession[];
  /** The tiles an entry snapshot re-measured, so their kept reading is withdrawn (bounded by the read, not dropped). */
  superseded: readonly StardewTileSupersession[];
  /** How many rectangles this session has answered, all maps. */
  reads: number;
  /** The maps this session has read, most recently read first - what a refusal names when this map has none. */
  readLocations: readonly (string | null)[];
  /** The rectangles this map keeps, and the bound they live inside. */
  keptRectangles: number;
  rectangleBound: number;
  /** How many of this map's rectangles the bound already dropped. */
  droppedRectangles: number;
  /** How many maps the retention's bound already dropped. */
  droppedMaps: number;
  /** The newest and oldest revision among the SURVIVING tiles, or null when none survived. */
  newestRevision: number | null;
  oldestRevision: number | null;
}>;

/**
 * ONE ANSWERED RECTANGLE, KEPT: the record `retainTileReads` folds into the workspace, in the one place both halves can
 * be read together.
 *
 * `null` is a refusal rather than an empty read: `area_too_large` proves nothing about any tile, and a record that kept
 * it would answer "this session read a rectangle" about a reading nobody made. `reads` is passed in because it is the
 * session's own count, and it is what identifies this rectangle among the ones the workspace keeps.
 */
export function retainTileRead(result: Readonly<TileAreaResult>, reads: number, atMs: number): StardewTileRead | null {
  if (result.status !== "answered" || result.rows === null) return null;
  return Object.freeze({
    location: result.location,
    revision: result.revision,
    atMs,
    x: result.x,
    y: result.y,
    w: result.w,
    h: result.h,
    reads,
    rows: Object.freeze(result.rows.map((row) => Object.freeze({ ...row }))),
  });
}

const NO_TILE_WORKSPACE: StardewTileWorkspace = Object.freeze({
  reads: 0,
  maps: Object.freeze([]),
  droppedMaps: 0,
});

/**
 * KEEP ONE MORE RECTANGLE, beside the ones this map already holds - the whole point of the workspace.
 *
 * <p>
 * The rectangle becomes the map's newest reading and every older rectangle of that map stays beside it, so a tile read
 * before the doorway was read survives the doorway. Both bounds are applied here and nowhere else: the oldest rectangle
 * of the map and the least recently read map are dropped, each counted in the record it belonged to, so the workspace
 * never has to say "there used to be more" without a number.
 * </p>
 * <p>
 * NO MERGE HAPPENS HERE, and that is deliberate: what a tile currently IS depends on the snapshot the consumer is
 * looking through (`tileObservationOf`), so merging at retention time would freeze one window's answer into the record.
 * </p>
 */
export function retainTileReads(
  workspace: StardewTileWorkspace | null | undefined,
  rectangle: StardewTileRead,
): StardewTileWorkspace {
  const kept = workspace ?? NO_TILE_WORKSPACE;
  const existing = kept.maps.find((map) => map.location === rectangle.location);
  const rectangles = [rectangle, ...(existing?.rectangles ?? [])];
  let droppedRectangles = existing?.droppedRectangles ?? 0;
  while (rectangles.length > RETAINED_TILE_READS_PER_MAP) {
    rectangles.pop();
    droppedRectangles += 1;
  }
  const maps: StardewMapTileReads[] = [
    Object.freeze({ location: rectangle.location, rectangles: Object.freeze(rectangles), droppedRectangles }),
    ...kept.maps.filter((map) => map.location !== rectangle.location),
  ];
  let droppedMaps = kept.droppedMaps;
  while (maps.length > RETAINED_TILE_READ_MAPS) {
    maps.pop();
    droppedMaps += 1;
  }
  return Object.freeze({ reads: rectangle.reads, maps: Object.freeze(maps), droppedMaps });
}

/**
 * WHAT ONE MAP'S KEPT RECTANGLES PROVE, merged for the snapshot a plan is compiled against.
 *
 * <p>
 * A NEWER READING OF A TILE WINS, and a rectangle that does not name the tile never erases it: that pair is the whole
 * of the merge, and it is why two rectangles of one map compose instead of replacing each other. Per tile the entry
 * says WHICH revision it came from, so a merged reading whose parts disagree is readable as such rather than silently
 * reconciled - `Snapshot.revision` says how old the world is, never how old a tile's facts are.
 * </p>
 * <p>
 * A TILE THE SUBMIT-MOMENT SNAPSHOT RE-MEASURED IS WITHDRAWN, not served. Inside `discoveryRadius` the snapshot's own
 * families looked at every tile, so a rectangle read at an OLDER revision is strictly staler than what the plan can
 * already see - and serving it is the zombie view that made a cleared tile still read as a tree (`2a38ff31`). It is
 * withdrawn rather than updated because what stands on a tile now is a game fact: this side may drop a reading it no
 * longer trusts, never mint one it did not read. The withdrawal is named (`superseded`), so nothing is lost in silence.
 * </p>
 * <p>
 * WHAT IS NOT DROPPED: a tile OUTSIDE the snapshot's radius, however old its reading is. The snapshot never looked at
 * it, so it is still the only evidence this side has, and `StardewTileRead.revision`'s recorded decision holds - a stale
 * read is a permission, not a promise, and the age of the reading travels to the answer instead of vetoing the plan.
 * </p>
 * <p>
 * THE MERGE ALSO ANSWERS THE NEWEST RECTANGLE ON ITS OWN (`newestRead`), because "every rectangle this map has been read
 * for" and "the area just asked about" are two facts a consumer has to be able to tell apart by name. It is the same walk
 * and the same withdrawal, not a second predicate: the newest rectangle is visited first, so nothing older can override
 * its rows.
 * </p>
 */
export function tileObservationOf(
  workspace: StardewTileWorkspace | null | undefined,
  window: StardewTileObservationWindow,
): StardewTileObservation {
  const kept = workspace ?? NO_TILE_WORKSPACE;
  const readLocations = Object.freeze(kept.maps.map((map) => map.location));
  const map = kept.maps.find((candidate) => candidate.location === window.location);
  const merged = new Map<string, StardewTileReading>();
  const newest = map?.rectangles[0] ?? null;
  const newestRead: StardewTileReading[] = [];
  const newestReadWithdrawn: StardewTileSupersession[] = [];
  const superseded: StardewTileSupersession[] = [];
  const seen = new Set<string>();
  for (const rectangle of map?.rectangles ?? []) {
    for (const row of rectangle.rows) {
      const key = `${String(row.x)},${String(row.y)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (window.actorTile !== null) {
        const distance = Math.max(Math.abs(row.x - window.actorTile.x), Math.abs(row.y - window.actorTile.y));
        if (distance <= window.discoveryRadius && row.observedAtRevision < window.revision) {
          const withdrawal = Object.freeze({ x: row.x, y: row.y, revision: row.observedAtRevision });
          superseded.push(withdrawal);
          if (rectangle === newest) newestReadWithdrawn.push(withdrawal);
          continue;
        }
      }
      const reading = Object.freeze({ row, atMs: rectangle.atMs, reads: rectangle.reads });
      merged.set(key, reading);
      if (rectangle === newest) newestRead.push(reading);
    }
  }
  const tiles = Object.freeze([...merged.values()]);
  const revisions = tiles.map((tile) => tile.row.observedAtRevision);
  return Object.freeze({
    location: window.location,
    tiles,
    newestRead: Object.freeze(newestRead),
    newestReadWithdrawn: Object.freeze(newestReadWithdrawn),
    superseded: Object.freeze(superseded),
    reads: kept.reads,
    readLocations,
    keptRectangles: map?.rectangles.length ?? 0,
    rectangleBound: RETAINED_TILE_READS_PER_MAP,
    droppedRectangles: map?.droppedRectangles ?? 0,
    droppedMaps: kept.droppedMaps,
    newestRevision: revisions.length === 0 ? null : Math.max(...revisions),
    oldestRevision: revisions.length === 0 ? null : Math.min(...revisions),
  });
}

/**
 * Host-neutral integration identity. Any save/world/player binding remains
 * adapter-owned and is verified through GameIntegrationAdapter.
 */
type IntegrationScope = Readonly<{
  integrationId: string;
}>;

export interface GameConnection {
  readonly scope: IntegrationScope;
  /**
   * Host-owned liveness fence. Launchers set this false before closing on a
   * lifecycle loss; every adapter-owned action path must reject while false.
   * It prevents a stale tool closure from treating a former connection as live.
   */
  readonly executionGate?: Readonly<{ executable: boolean }>;
  readonly module: GameIntegrationAdapter;
  /** Adapter-owned opaque facts; Host core passes them back to the adapter. */
  readonly state: unknown;
  /** Optional adapter-owned advisory data mounted by the Host. */
  readonly knowledge?: unknown;
  /** Optional version binding owned by the selected integration. */
  readonly gameVersion?: string | undefined;
}

/**
 * Compatibility execution/state port used by the Stardew bridge adapter and
 * its existing tools. Generic Host code uses GameIntegrationAdapter methods
 * instead of importing Stardew registries or tool factories.
 */
export interface StardewBridgeConnection extends GameConnection {
  /** Stardew bridge-v1 compatibility scope; generic Host code uses IntegrationScope only. */
  readonly scope: StardewScope;
  readonly state: StardewBridgeConnectionState;
  /** Stardew compatibility data; generic Host code only sees opaque knowledge. */
  readonly knowledge?: KnowledgeBundle | undefined;
  /** Target integration version owned by Host configuration, never Agent input. */
  readonly gameVersion?: string | undefined;
  /** Compatibility execution methods remain adapter-owned and optional. */
  readonly execute?: (...args: any[]) => any;
  readonly cancel?: (...args: any[]) => any;
  /** Mod-owned fresh snapshot observation; the tool refreshes before reading so
   * cached state can never present a world the Agent already left. `look` says WHICH observation - the census the tool
   * asks for, or the body sync the Host's pump asks for - and `asker` says WHO asked, because a bill that cannot name its
   * payer turns every attribution into a guess. Neither argument has a default: `observe()` used to mean "the census", and
   * that is exactly how a facade which swallowed its caller's look and a loop that only read a clock each bought a full
   * `Discover*` walk without anyone writing it down. */
  readonly observe?: (look: ObservationLook, asker: ObserveAsker) => Promise<Snapshot>;
  /** Mod-owned read-only Navigation discovery; never a game action. */
  readonly navigationRead?: (request: NavigationReadRequest) => Promise<NavigationReadResult>;
  /** Mod-owned read-only content-table query; static game data, never a game action. */
  readonly dataQuery?: (request: DataQueryRequest) => Promise<DataQueryResult>;
  /** Mod-owned read-only tile query over the live world - a rectangle, or the points named outright; a reading, never a
   * game action. */
  readonly tileArea?: (request: TileAreaQuery) => Promise<TileAreaResult>;
  /** Mod-owned read-only query of another human player's public relationship ledger; a reading, never a game action,
   * and the only channel those numbers have (`PLAYER_STATE_POLICY`: `on_demand_only`). */
  readonly playerSocial?: (request: PlayerSocialQueryRequest) => Promise<PlayerSocialQueryResult>;
  /** Mod-owned read-only live scene observation; scene refs never authorize mutation. */
  readonly observeScene?: (request: ObserveSceneRequest) => Promise<ObserveSceneResult>;
}
