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
} from "./games/stardew/bridge/protocol.js";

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
   * THE LAST RECTANGLE THIS SESSION READ, beside the snapshot it read it against.
   *
   * <p>
   * A family row is only published inside the Mod's discovery radius (`ExecutionManager.TargetDiscoveryRadius`), so a
   * target outside it is in NO family - and the plan compiler read that silence as "measured, and empty". The one
   * reader that reaches such a tile is the rectangle query, and until this field existed its answer went to the model
   * and nowhere else: `TileAreaQuery.Answer` is stateless on the Mod side, and on this side `readRectangle` composed a
   * sentence with the rows. So a session could read a sixty-tile strip and then be refused for planning on a tile of
   * it.
   * </p>
   * <p>
   * OPTIONAL, because the state is built by every connection fixture in this repository and absent means this session
   * never asked. Only an ANSWERED rectangle is recorded, only the latest one is kept, and `reads` says how many this
   * session has made - which is what lets a refusal tell "the read you wrote this from" from "a read that replaced it".
   * </p>
   */
  tileRead?: StardewTileRead;
}>;

/**
 * One answered rectangle read, as the session keeps it: which tiles, what stood on them, and how many reads came
 * before.
 *
 * The rows are the Mod's own `TileAreaRow`s, kept whole rather than narrowed to the coordinate and the occupant kind: the
 * same answer is what a plan LOOPS (`snapshot.observed`), and a loop chooses between tiles on `tillable`, `hoed`,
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
  /** How many rectangle reads this session has made, this one included. Two means an earlier read's rows are gone. */
  reads: number;
  rows: readonly TileAreaRow[];
}>;

/**
 * ONE ANSWERED RECTANGLE, KEPT: the retention `LocalStardewBridge.tileArea` applies and `snapshot.observed` is bound
 * from, in the one place both halves can be read together.
 *
 * `null` is a refusal rather than an empty read: `area_too_large` proves nothing about any tile, and a record that kept
 * it would answer "this session read a rectangle" about a reading nobody made. `reads` is passed in because it is the
 * session's own count - the loss of the earlier reads is carried forward by the number, not by the rows.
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
