/**
 * The wire contract of the ONE channel that answers another human player's relationship ledger.
 *
 * WHY A FRAME AND NOT AN ACTION. The action surface is for verbs that change the world: every action carries a receipt, a
 * postcondition and an admission gate, because the point of an action is that something happened. This asks a question whose
 * answer is already in the other player's save, so the honest shape is the one `data_query_request` and
 * `tile_area_request` already use - a read-only, receipt-free query the Mod answers on the game thread.
 *
 * WHY IT IS ON DEMAND AT ALL. `PLAYER_STATE_POLICY` files these numbers `on_demand_only`: they are background facts from
 * somebody else's save, and a companion that received them in `<world-state>` every turn would be reading over that player's
 * shoulder. The companion asks when its persona and the conversation give it a reason, and the answer stays in the
 * conversation that asked.
 *
 * TWO SHAPES, ONE MEMBER: `{}` asks for the bounded overview, `{ npcName }` asks about one villager. The Mod's parser admits
 * exactly one of them and refuses a frame with an unknown key, a blank name or a non-string name
 * (`invalid_player_social_query_request`), because a frame that named two questions would get one answer nobody could
 * attribute - the rule `tile_area_request` states for its own two shapes.
 *
 * Read-only discipline, spelled out because it is the invariant this file exists for: `hasRecord: false` is an ANSWER. A
 * villager the other player has never met has no entry in the engine's dictionary, and the query must not create one - a
 * read that writes a zero row has changed the save it was asked to describe.
 */

/** The name members the Mod's own `IsTableName` bound: printable, non-empty, at most 64 characters. */
const PLAYER_SOCIAL_NAME_MAX_LENGTH = 64;

/** The bound the Mod's `PlayerSocialQuery.OverviewRelationshipLimit` applies, mirrored here so the wire can check it. */
export const PLAYER_SOCIAL_OVERVIEW_LIMIT = 8;

/**
 * The refusals one answer may name, and the ONE declaration of that vocabulary on this side.
 *
 * `no_other_player` is a MEASUREMENT rather than a refusal: nobody else is on this actor's map, which is a different fact
 * from "the player has no friends". `world_unavailable` is the Mod saying it has no world to read.
 */
export const PLAYER_SOCIAL_QUERY_REFUSAL_STATUSES = Object.freeze(["no_other_player", "world_unavailable"] as const);

/** Every status one answer may carry: the answered case, then the Mod's own two. */
export type PlayerSocialQueryResultStatus = "answered" | (typeof PLAYER_SOCIAL_QUERY_REFUSAL_STATUSES)[number];

/**
 * One social question: `{}` for the overview, or `{ npcName }` for one villager.
 *
 * `npcName` carries the engine's own name (`NPC.Name`), the spelling `npcRelationshipTargets` publishes, so a caller copies
 * a name it already read rather than inventing one.
 */
export type PlayerSocialQueryRequest = Readonly<{ npcName?: string }>;

/**
 * One (other player, villager) relationship as the save holds it, or the measured absence of a record.
 *
 * EVERY MEMBER IS ALWAYS ON THE WIRE, and `hasRecord` is what tells the two readings apart: the counters carry `0`/`false`
 * beside `hasRecord: false` and `friendshipStatus: "not_recorded"`, which is a measured "nothing is recorded" rather than
 * "strangers with zero points". Dropping the counters for an absent record would make the frame's key set depend on the
 * save's contents, and the Host validates the exact key set.
 */
export type PlayerNpcRelationshipRow = Readonly<{
  npcName: string;
  hasRecord: boolean;
  friendshipStatus: string;
  friendshipPoints: number;
  talkedToToday: boolean;
  giftsToday: number;
  giftsThisWeek: number;
}>;

/** One other player's public social face: the engine's public spouse and the relationships that were asked for. */
export type PlayerSocialAnswerRow = Readonly<{
  playerName: string;
  location: string;
  /** The engine's public `Farmer.spouse`, or `none`. Never a private relationship value. */
  spouse: string;
  relationships: readonly PlayerNpcRelationshipRow[];
  /** The rows the overview's bound dropped, so a short list never reads as a short social life. */
  omitted: number;
}>;

/** The answer to one social question. */
export type PlayerSocialQueryResult = Readonly<{
  status: PlayerSocialQueryResultStatus;
  detail: string | null;
  revision: number;
  players: readonly PlayerSocialAnswerRow[];
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
};

const isBoundedName = (value: unknown): boolean =>
  typeof value === "string" && value.length > 0 && value.length <= PLAYER_SOCIAL_NAME_MAX_LENGTH;

/** One refusal code for a malformed question, or null when it is one of the two admitted shapes. */
export function validatePlayerSocialQueryRequest(value: Record<string, unknown>): string | null {
  if (Object.keys(value).length === 0) return null;
  if (!hasExactKeys(value, ["npcName"])) return "invalid_player_social_query_request";
  if (!isBoundedName(value.npcName)) return "invalid_player_social_query_request";
  return null;
}

function isPlayerNpcRelationshipRow(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "npcName",
      "hasRecord",
      "friendshipStatus",
      "friendshipPoints",
      "talkedToToday",
      "giftsToday",
      "giftsThisWeek",
    ]) &&
    isBoundedName(value.npcName) &&
    typeof value.hasRecord === "boolean" &&
    typeof value.friendshipStatus === "string" &&
    value.friendshipStatus.length > 0 &&
    value.friendshipStatus.length <= 32 &&
    typeof value.friendshipPoints === "number" &&
    Number.isSafeInteger(value.friendshipPoints) &&
    value.friendshipPoints >= 0 &&
    value.friendshipPoints <= 10000 &&
    typeof value.talkedToToday === "boolean" &&
    typeof value.giftsToday === "number" &&
    Number.isSafeInteger(value.giftsToday) &&
    value.giftsToday >= 0 &&
    value.giftsToday <= 10 &&
    typeof value.giftsThisWeek === "number" &&
    Number.isSafeInteger(value.giftsThisWeek) &&
    value.giftsThisWeek >= 0 &&
    value.giftsThisWeek <= 20
  );
}

function isPlayerSocialAnswerRow(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["playerName", "location", "spouse", "relationships", "omitted"]) &&
    isBoundedName(value.playerName) &&
    typeof value.location === "string" &&
    value.location.length > 0 &&
    value.location.length <= 256 &&
    // `none` is the engine's own public answer for an unmarried player, so it is a name like any other here.
    typeof value.spouse === "string" &&
    value.spouse.length > 0 &&
    value.spouse.length <= 128 &&
    Array.isArray(value.relationships) &&
    value.relationships.length <= PLAYER_SOCIAL_OVERVIEW_LIMIT &&
    value.relationships.every(isPlayerNpcRelationshipRow) &&
    typeof value.omitted === "number" &&
    Number.isSafeInteger(value.omitted) &&
    value.omitted >= 0 &&
    value.omitted <= 1000
  );
}

/** One refusal code for a malformed answer, or null when the answer is well-formed. */
export function validatePlayerSocialQueryResult(value: Record<string, unknown>): string | null {
  const status = value.status;
  const answered = status === "answered";
  if (
    !answered &&
    (typeof status !== "string" || !(PLAYER_SOCIAL_QUERY_REFUSAL_STATUSES as readonly string[]).includes(status))
  )
    return "invalid_player_social_query_result:status";
  if (!hasExactKeys(value, ["status", "detail", "revision", "players"])) return "invalid_player_social_query_result";
  if (value.detail !== null && (typeof value.detail !== "string" || value.detail.length > 512))
    return "invalid_player_social_query_result:detail";
  if (typeof value.revision !== "number" || !Number.isSafeInteger(value.revision) || value.revision < 0)
    return "invalid_player_social_query_result:revision";
  if (!Array.isArray(value.players) || !value.players.every(isPlayerSocialAnswerRow))
    return "invalid_player_social_query_result:players.entry";
  // AN ANSWERED FRAME NAMES AT LEAST ONE PLAYER, and the two refusals name none: an `answered` body with no rows is a
  // measurement nobody made, and a refusal carrying rows is an answer pretending to be a refusal.
  if (answered && value.players.length === 0) return "invalid_player_social_query_result:players.empty_answer";
  if (!answered && value.players.length > 0) return "invalid_player_social_query_result:players.rows_on_an_absence";
  return null;
}
