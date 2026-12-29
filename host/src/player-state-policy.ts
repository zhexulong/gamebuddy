/**
 * The one table that says what may be known about ANOTHER HUMAN PLAYER, and through which channel.
 *
 * WHY ONE TABLE. `otherFarmers` is the only snapshot family whose subject is a person, and the three ways it can go
 * wrong are the same three every time a field is added to it:
 *
 *   1. a fact that belongs to a moment (a hat, a stamina band, a gift just handed to a villager) is flattened into the
 *      per-turn `<world-state>` block, so the companion praises the same straw hat every morning and the prompt stops
 *      being cacheable;
 *   2. a fact that is nobody else's business (the other player's pack, purse, private chests, exact stamina, private
 *      quest log, private social ledger) is published because it happened to be readable on the game thread;
 *   3. a fact that is visible on the whole map (a person waving from across the farm, a gift handed over twenty tiles
 *      away) is cut by the six-tile action radius, so a co-op session reads as an empty farm.
 *
 * Each of those is a CLASS, not an instance: the next field (`shoes`, `mood`, `carrying a gift`) arrives next month and
 * lands in one of the four slots below or it does not reach the wire at all. The table is the declaration; three gates
 * read it and compare it against the two real producers:
 *
 *   - `gates/product/check-player-state-scope-policy.mjs` - every `otherFarmers` wire field is classified here, no
 *     restricted member is read by the passive renderers, and no private family is published as a row member;
 *   - `gates/product/check-observation-edge-contract.mjs` - every `edge_diff_only` member has a real detector in
 *     `observation-compressor.ts`, proved by driving the compressor;
 *   - `gates/stardew/check-player-social-privacy-boundary.mjs` - the on-demand social query is the only channel that
 *     reads another player's friendship ledger, and the witness scan is the whole map rather than the action radius.
 *
 * WHAT THIS FILE IS NOT. It is not a switch: nothing here enables or disables a channel at runtime, and no product
 * configuration reads it. It is the classified list a gate can hold two source trees against, which is why it carries no
 * import - a data module a gate can load without dragging the Host graph behind it.
 *
 * SOURCE-INVARIANT for the three gates below: this table classifies FIELD NAMES and the closed VALUE vocabularies of two
 * of them. The field names are declared on the wire in `integrations/stardew/src/Core/Models/BridgeProtocolModels.cs`
 * (`BridgeOtherFarmerTarget`) and in `host/src/extensions/stardew/bridge/protocol.ts` (`isOtherFarmerFact`), and a field the Mod publishes is
 * exactly the kind of declaration a source read may compare. The values (`staminaBand`, `witnessedNpcEvents[].kind`) are
 * closed sets on both sides of the bridge - `BridgeOtherFarmerTarget`'s own switch arms and the schema's `enum`s - which
 * is the same kind of declaration.
 * SOURCE-EXPIRY: when the bridge publishes per-family field declarations as data (a manifest both languages generate
 * from), these three gates read the manifest instead of two source files; the policy table itself stays, because the
 * CLASSIFICATION is a product decision no generator can derive.
 */

/** The four slots. Every member of the policy is in exactly one of them, and no field may be in none. */
export const PLAYER_STATE_SLOTS = Object.freeze([
  /** The current physical scene a companion cannot speak or act without. Rendered every turn. */
  "world_state_precondition",
  /** A fact whose whole value is the moment it changed. Only a Track C edge, never the passive block. */
  "edge_diff_only",
  /** A fact answered only when the companion chooses to ask, through its own read-only tool. */
  "on_demand_only",
  /** A private background fact with no channel at all: not on the wire, not in a row, not in a renderer. */
  "forbidden_passive",
] as const);

export type PlayerStateSlot = (typeof PLAYER_STATE_SLOTS)[number];

/**
 * One classified member.
 *
 * `id` is the wire field name for a `world_state_precondition` / `edge_diff_only` member, the tool identity for an
 * `on_demand_only` member, and a stable family name for a `forbidden_passive` member.
 *
 * `bannedNames` is the half a gate can check: the concrete identifiers this member must never be published under. For an
 * `edge_diff_only` member the id is its own banned name (there is nothing else to spell it with), which is why the field
 * is optional - a member with no `bannedNames` is restricted under its own `id`.
 */
export type PlayerStatePolicyMember = Readonly<{
  id: string;
  slot: PlayerStateSlot;
  bannedNames?: readonly string[];
  /**
   * The closed value vocabulary of a member whose wire values are a fixed set, in declaration order.
   *
   * Declared here rather than in each reader because three readers must agree on it: the Host's validator admits exactly
   * these words, the wire schema's `enum` lists exactly these words, and the edge-contract gate drives the compressor over
   * every one of them so a value the compressor silently ignores is a red run rather than a lost edge.
   */
  vocabulary?: readonly string[];
}>;

/**
 * The `staminaBand` values, closed.
 *
 * `exhausted` is the engine's own `Farmer.exhausted` flag; `low` is the discrete band the Mod derives from
 * `Stamina / MaxStamina` before the flag is set; `not_measured` is a body whose stamina the engine will not answer (a
 * farmhand the engine holds no `Farmer` for). The CONTINUOUS value the ratio is computed from is `forbidden_passive` -
 * only the band crosses the wire, because only the band is a fact a companion can act on.
 */
export const PLAYER_STAMINA_BANDS = Object.freeze(["normal", "low", "exhausted", "not_measured"] as const);

/**
 * The witnessed social moments, closed.
 *
 * `gift` is `Friendship.GiftsToday` increasing for a villager the other player is next to on this map; `talk` is
 * `Friendship.TalkedToToday` flipping false to true. Both are INCREMENTS rather than states, which is what makes them
 * reportable once: the Mod publishes the increment on the frame it happened, and the edge queue clears when the turn that
 * read it is delivered.
 */
export const WITNESSED_NPC_EVENT_KINDS = Object.freeze(["gift", "talk"] as const);

/**
 * What the other player is doing right now, closed; every value is the current-frame predicate that holds.
 *
 * `fishing_caught` is the frame a rod is pulling a fish out or holding a caught one; the richer `fishing_catch` edge
 * carries the fish's display name, so the `doing` edge skips that word rather than announcing the same moment twice.
 */
export const PLAYER_DOING_VALUES = Object.freeze([
  "fishing",
  "fishing_reeling",
  "fishing_caught",
  "watering",
  "hoeing",
  "chopping",
  "mining",
  "scything",
  "fighting",
  "shooting",
  "milking",
  "shearing",
  "panning",
  "using_wand",
  "using_tool",
  "emoting",
  "sitting",
  "walking",
  "idle",
  "not_measured",
] as const);

/**
 * How many witnessed moments one `otherFarmers` row may carry, agreed with the Mod's `OtherFarmerWitnessLimit` and the wire
 * schema's `maxItems`.
 *
 * A bound nobody can reach in one observation interval - every event costs a real interaction - declared because the wire has
 * to be bounded, and stated here because the Mod's own limit and the Host's validator must be the same number.
 */
export const WITNESSED_NPC_EVENT_LIMIT = 8;

/**
 * The other player's body, as the scene shows it: the nine members the family shipped with.
 *
 * These are the facts a companion needs to say "你在浇水吗" or to plan a walk that ends beside someone, so they stay in
 * the per-turn block. They are NOT edge-only: an omitted `facing` would make "she turned to look at me" unsayable, and a
 * row the block does not print is a person the companion cannot see standing next to her.
 */
const WORLD_STATE_PRECONDITION_MEMBERS: readonly PlayerStatePolicyMember[] = Object.freeze([
  { id: "location", slot: "world_state_precondition" },
  { id: "x", slot: "world_state_precondition" },
  { id: "y", slot: "world_state_precondition" },
  { id: "name", slot: "world_state_precondition" },
  // THE ADDRESS OF A GIFT. `otherFarmers[].playerId` is the only id that family publishes, and `offer_gift_to_player`'s
  // `expectedPlayerId` copies it - so a companion cannot address a teammate without it, which is the definition of the
  // `world_state_precondition` slot. It is an opaque handle, not another player's private business, so it is not
  // `forbidden_passive`.
  { id: "playerId", slot: "world_state_precondition" },
  { id: "facing", slot: "world_state_precondition" },
  { id: "heldQualifiedItemId", slot: "world_state_precondition" },
  { id: "heldDisplayName", slot: "world_state_precondition" },
  { id: "doing", slot: "world_state_precondition", vocabulary: PLAYER_DOING_VALUES },
  { id: "emote", slot: "world_state_precondition" },
]);

/**
 * The facts whose value is the MOMENT, in three groups.
 *
 * A worn outfit is the same for game-weeks and says nothing until it changes; a stamina band matters when it crosses into
 * "she is about to pass out"; a gift handed to a villager is an event with a timestamp, not a state. All three are Track C
 * edges and none of them may be flattened into the block - that is the "夸同一顶帽子" defect and the reason this list is
 * separate from the nine above rather than appended to them.
 */
const EDGE_DIFF_ONLY_MEMBERS: readonly PlayerStatePolicyMember[] = Object.freeze([
  { id: "hatDisplayName", slot: "edge_diff_only" },
  { id: "shirtDisplayName", slot: "edge_diff_only" },
  { id: "pantsDisplayName", slot: "edge_diff_only" },
  { id: "bootsDisplayName", slot: "edge_diff_only" },
  { id: "staminaBand", slot: "edge_diff_only", vocabulary: PLAYER_STAMINA_BANDS },
  { id: "caughtDisplayName", slot: "edge_diff_only" },
  { id: "witnessedNpcEvents", slot: "edge_diff_only" },
]);

/**
 * The on-demand channel's identity, spelled once.
 *
 * The tool the model calls (`stardew_${PLAYER_RELATIONSHIP_CHANNEL}`), the policy member that classifies it
 * (`on_demand_only`), the Mod's own query file and the gate that holds them against each other all read this word, so a
 * rename cannot leave one of them behind.
 */
export const PLAYER_RELATIONSHIP_CHANNEL = "inspect_player_npc_relationship";

/**
 * The one channel for another player's social ledger.
 *
 * Read-only by construction: it answers the ledger the game already holds and creates no record for a villager nobody has
 * met. It is not reachable from the passive block, from `composeFactBrief` or from `stardew_observe` - the companion asks
 * when its persona and the conversation make it care, and the answer is the only place those numbers appear.
 */
const ON_DEMAND_ONLY_MEMBERS: readonly PlayerStatePolicyMember[] = Object.freeze([
  {
    id: PLAYER_RELATIONSHIP_CHANNEL,
    slot: "on_demand_only",
    // The numbers this channel may answer and the passive block may not print. They are the SOCIAL LEDGER's own
    // spellings - the words the `npcRelationshipTargets` rows already use for the companion's own friendships - so a row
    // member, a renderer or a projection that grew one of them is named by the identifier it would print.
    bannedNames: Object.freeze([
      "friendshipPoints",
      "friendshipStatus",
      "talkedToToday",
      "giftsToday",
      "giftsThisWeek",
    ]),
  },
]);

/**
 * The private background facts the policy refuses outright, each with the spellings a leak would use.
 *
 * These are the client-side-wallhack facts: an exact purse, a per-slot pack, a private chest's contents, the continuous
 * stamina value, an unfinished private quest log, and another player's relationship ledger. Every name here is one the LOCAL
 * player's own snapshot already uses for her own facts - which is the point: a row that prints `stamina` is the local
 * player's family mirrored onto somebody who never agreed to share it.
 */
const FORBIDDEN_PASSIVE_MEMBERS: readonly PlayerStatePolicyMember[] = Object.freeze([
  {
    id: "private_inventory",
    slot: "forbidden_passive",
    bannedNames: Object.freeze(["inventoryItemFacts", "items", "inventory"]),
  },
  { id: "private_containers", slot: "forbidden_passive", bannedNames: Object.freeze(["chests", "chestContents"]) },
  { id: "private_money", slot: "forbidden_passive", bannedNames: Object.freeze(["money"]) },
  {
    id: "continuous_stamina",
    slot: "forbidden_passive",
    bannedNames: Object.freeze(["stamina", "maxStamina", "staminaRatio"]),
  },
  {
    id: "private_quest_log",
    slot: "forbidden_passive",
    bannedNames: Object.freeze(["quests", "questLog", "dailyQuestTargets"]),
  },
  {
    id: "private_social_ledger",
    slot: "forbidden_passive",
    bannedNames: Object.freeze([
      "friendshipData",
      "friendshipPoints",
      "friendshipStatus",
      "talkedToToday",
      "giftsToday",
      "giftsThisWeek",
      "spouse",
    ]),
  },
]);

/** Every classified member, in slot order. The gates derive their populations from this list and nothing else. */
export const PLAYER_STATE_POLICY: readonly PlayerStatePolicyMember[] = Object.freeze([
  ...WORLD_STATE_PRECONDITION_MEMBERS,
  ...EDGE_DIFF_ONLY_MEMBERS,
  ...ON_DEMAND_ONLY_MEMBERS,
  ...FORBIDDEN_PASSIVE_MEMBERS,
]);

/**
 * The identifiers a member is restricted under: its own id plus every spelling it declares.
 *
 * One function rather than `member.bannedNames ?? [member.id]` at each call site, because a gate that derived the set two
 * ways would report two different answers about the same member.
 */
export function restrictedNamesOf(member: PlayerStatePolicyMember): readonly string[] {
  const names = new Set<string>([member.id]);
  for (const name of member.bannedNames ?? []) names.add(name);
  return Object.freeze([...names]);
}

/** Every member in one slot, in declaration order. */
export function membersInSlot(slot: PlayerStateSlot): readonly PlayerStatePolicyMember[] {
  return Object.freeze(PLAYER_STATE_POLICY.filter((member) => member.slot === slot));
}
