using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace GameBuddy.Stardew.Core.Models;

/// <summary>
/// One question about ANOTHER HUMAN PLAYER's relationship ledger - `{}` for the overview, or `{ npcName }` for one villager.
///
/// <para>
/// A READ, NOT AN ACTION. It creates no receipt, mutates nothing and touches no NPC: the answer is already in the other
/// player's save (`Farmer.friendshipData`), and asking is the whole operation. `PLAYER_STATE_POLICY` classifies this channel
/// `on_demand_only`, which is why none of these numbers is on a snapshot row and why the passive block cannot print them -
/// the companion asks when its persona and the conversation make it care, and the answer is the only place they appear.
/// </para>
/// <para>
/// TWO SHAPES, ONE MEMBER, refused together (`invalid_player_social_query_request`): a frame carrying `npcName` asks about
/// that villager only, and an EMPTY frame asks for the bounded overview. An optional field would let a caller send both
/// questions at once and receive one answer it cannot attribute.
/// </para>
/// <para>
/// THE NAME IS THE WIRE'S OWN (`NPC.Name`), the spelling `npcRelationshipTargets` publishes, so the caller copies a name it
/// already read instead of inventing one. A name nobody has a record with is ANSWERED, not refused: `hasRecord: false` is
/// the measured answer, and nothing is written for it.
/// </para>
/// </summary>
public sealed record BridgePlayerSocialQueryRequest(string? NpcName = null);

/// <summary>
/// One (other player, villager) relationship, as the save already holds it - or a measured "no record".
///
/// <para>
/// `HasRecord` is not decoration: the engine's dictionary has no entry for a villager this player has never spoken to, and a
/// row of zeros would read as "they are strangers with zero points" when the truth is "there is nothing recorded". The five
/// counters are the ledger's own fields (`Friendship.Points`, `Status`, `TalkedToToday`, `GiftsToday`, `GiftsThisWeek`) and
/// are present only when `HasRecord` is true.
/// </para>
/// </summary>
public sealed record BridgePlayerNpcRelationship(
    string NpcName,
    bool HasRecord,
    string FriendshipStatus,
    int FriendshipPoints,
    bool TalkedToToday,
    int GiftsToday,
    int GiftsThisWeek);

/// <summary>
/// One other player's public social face: who they married (the engine's own public field, `none` for nobody), and the
/// relationships that were asked for or the bounded summary.
///
/// <para>
/// `Omitted` is the count the overview's bound dropped, so a summary of eight rows never reads as a player who knows eight
/// villagers. It is zero for a named question, whose answer is exactly one row either way.
/// </para>
/// </summary>
public sealed record BridgePlayerSocialAnswer(
    string PlayerName,
    string Location,
    string Spouse,
    IReadOnlyList<BridgePlayerNpcRelationship> Relationships,
    int Omitted);

/// <summary>
/// The answer to one social query.
///
/// <para>
/// `status` is the Mod's own closed vocabulary: `answered` means at least one other player was in the scene and their ledger
/// was read; `no_other_player` is the measured answer that nobody else is on this map (NOT an empty ledger); and
/// `world_unavailable` says the Mod has no world to read. `detail` names a refusal in full, as every sibling query does.
/// </para>
/// </summary>
public sealed record BridgePlayerSocialQueryResult(
    string Status,
    // ALWAYS WRITTEN, even when null: the Host's validator compares the exact key set, and the serialiser's default
    // (`WhenWritingNull`) would turn "no refusal" into a missing member the Host refuses as malformed.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Detail,
    int Revision,
    IReadOnlyList<BridgePlayerSocialAnswer> Players);
