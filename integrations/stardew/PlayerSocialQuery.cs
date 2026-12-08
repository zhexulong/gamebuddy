using System;
using System.Collections.Generic;
using System.Linq;
using GameBuddy.Stardew.Core.Models;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// Another human player's relationship ledger, answered as a READ - the only channel that shows those numbers.
///
/// <para>
/// WHY IT IS NOT ON THE SNAPSHOT. `otherFarmers` publishes what the scene shows: where a person stands, what they wear, what
/// they hold, which band their stamina is in, and the social moments this map watched happen. Another player's friendship
/// points, gift history and spouse are none of those - they are background facts from someone else's save, and a companion
/// that received them every turn would be reading over that player's shoulder. `PLAYER_STATE_POLICY` files them
/// `on_demand_only`, so the companion asks when it has a reason to and the answer stays in the conversation that asked.
/// </para>
/// <para>
/// READ-ONLY, BY CONSTRUCTION. Every lookup is `TryGetValue`, and the overview walks the pairs the dictionary already holds.
/// No branch creates an entry: a villager this player has never met answers `hasRecord: false`, and the save is untouched -
/// the invariant the defect family this file belongs to keeps losing (a query that "fills in" a zero row changes the save it
/// was asked to describe).
/// </para>
/// <para>
/// WHOSE LEDGER: the players IN THE SCENE. Every other farmer whose `currentLocation` is the actor's own map, because that is
/// who "your teammate" can mean in a conversation; a farmhand on another map is not in this scene and this answer does not
/// reach into their save. When nobody else is on the map the answer is `no_other_player` rather than an empty ledger, so
/// "alone" and "nobody has any friends" cannot read the same.
/// </para>
/// </summary>
internal static class PlayerSocialQuery
{
    internal const string StatusAnswered = "answered";
    internal const string StatusNoOtherPlayer = "no_other_player";
    internal const string StatusWorldUnavailable = "world_unavailable";

    /// <summary>The wire's word for the engine's measured answer that this player has no spouse.</summary>
    internal const string NoSpouse = "none";

    /// <summary>
    /// How many relationships the OVERVIEW lists, highest points first.
    ///
    /// <para>
    /// The bound exists because the answer is prose-sized context, not a data export: a player married into a village of
    /// thirty would otherwise push thirty rows into one turn. `Omitted` states what the bound dropped, so a short list never
    /// reads as a short social life. A NAMED question is not bounded at all - it asks about one villager and answers about
    /// that one.
    /// </para>
    /// </summary>
    internal const int OverviewRelationshipLimit = 8;

    /// <summary>
    /// One answer, from the live save on the game thread.
    ///
    /// <paramref name="npcName"/> null or blank asks the overview; a name asks about that villager only.
    /// </summary>
    internal static BridgePlayerSocialQueryResult Answer(Farmer actor, string? npcName, int revision)
    {
        GameLocation? location = actor.currentLocation;
        if (location is null)
            return new BridgePlayerSocialQueryResult(
                StatusWorldUnavailable,
                "player_social_query_world_unavailable",
                revision,
                Array.Empty<BridgePlayerSocialAnswer>());

        List<BridgePlayerSocialAnswer> players = new();
        foreach (Farmer other in Game1.otherFarmers.Values
            .Where(candidate => candidate is not null
                && !ReferenceEquals(candidate, actor)
                && candidate.UniqueMultiplayerID != actor.UniqueMultiplayerID
                && ReferenceEquals(candidate.currentLocation, location))
            .OrderBy(candidate => candidate.UniqueMultiplayerID))
        {
            players.Add(AnswerFor(other, location, npcName));
        }

        if (players.Count == 0)
            return new BridgePlayerSocialQueryResult(
                StatusNoOtherPlayer,
                null,
                revision,
                Array.Empty<BridgePlayerSocialAnswer>());
        return new BridgePlayerSocialQueryResult(StatusAnswered, null, revision, players);
    }

    private static BridgePlayerSocialAnswer AnswerFor(Farmer other, GameLocation location, string? npcName)
    {
        string? spouse = other.spouse;
        string publicSpouse = string.IsNullOrWhiteSpace(spouse) ? NoSpouse : spouse;
        if (!string.IsNullOrWhiteSpace(npcName))
        {
            bool hasRecord = other.friendshipData.TryGetValue(npcName, out Friendship? record);
            return new BridgePlayerSocialAnswer(
                other.Name,
                location.NameOrUniqueName,
                publicSpouse,
                new[] { DescribeRelationship(npcName, hasRecord, record) },
                0);
        }

        List<BridgePlayerNpcRelationship> rows = new();
        foreach (KeyValuePair<string, Friendship> entry in other.friendshipData.Pairs)
            rows.Add(DescribeRelationship(entry.Key, hasRecord: true, entry.Value));
        List<BridgePlayerNpcRelationship> ordered = rows
            .OrderByDescending(row => row.FriendshipPoints)
            .ThenBy(row => row.NpcName, StringComparer.Ordinal)
            .ToList();
        return new BridgePlayerSocialAnswer(
            other.Name,
            location.NameOrUniqueName,
            publicSpouse,
            ordered.Take(OverviewRelationshipLimit).ToArray(),
            Math.Max(0, ordered.Count - OverviewRelationshipLimit));
    }

    /// <summary>
    /// One relationship row: the ledger's own fields when the save holds an entry, and a measured absence when it does not.
    ///
    /// <para>
    /// `not_recorded` is the status word for the no-record case, and it is deliberately not the engine's `Friendly`: a
    /// villager this player has never spoken to has no status at all, and reporting one would invent a friendship.
    /// </para>
    /// </summary>
    private static BridgePlayerNpcRelationship DescribeRelationship(string npcName, bool hasRecord, Friendship? record)
    {
        if (!hasRecord || record is null)
            return new BridgePlayerNpcRelationship(npcName, false, "not_recorded", 0, false, 0, 0);
        return new BridgePlayerNpcRelationship(
            npcName,
            true,
            record.Status.ToString(),
            record.Points,
            record.TalkedToToday,
            record.GiftsToday,
            record.GiftsThisWeek);
    }
}
