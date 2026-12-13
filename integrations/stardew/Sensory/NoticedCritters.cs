using System;
using GameBuddy.Stardew.Core.Models;
using StardewValley;

namespace GameBuddy.Stardew.Sensory;

/// <summary>
/// One critter the engine put into HER OWN world, where it appeared, and what disturbed it.
///
/// <para>
/// WHY THIS IS A FACT AND NOT A LAYER. `GameLocation.critters` is decorative and the snapshot keeps it closed on purpose
/// (`integrations/stardew/navigation/scenecontracts.cs:70`, `:401`), so nothing the companion reads could tell her a frog
/// had jumped out of the weeds she just cut - the player had to ask whether she could see them at all. A per-day fact is the
/// channel that surface has room for: one small thing that happened, not a list of everything alive within sixty-four tiles.
/// </para>
///
/// <para>
/// THE TILE IS THE ENGINE'S ARGUMENT, not a guess. `GameLocation.addJumperFrog(Vector2 tile)` builds the `Frog` from that
/// tile - the constructor multiplies it by 64 to reach pixels - and its only caller in the shipped 1.6 assembly is
/// `Object.cutWeed`, which is the action this fact names as the disturbance.
/// </para>
/// </summary>
internal sealed record NoticedCritter(
    int Day,
    string Species,
    string Location,
    int TileX,
    int TileY,
    string DisturbedBy)
{
    /// <summary>
    /// The fact's payload: the animal, the map it appeared on, the tile, and the action that disturbed it. `day` is here
    /// because `gameTime` states the hour but never which day it belonged to, the same gap every sibling fact fills.
    ///
    /// <para>
    /// THE THREE NAMES ARE QUOTED BY THE SERIALIZER, not spelled between two literal quotation marks: a modded map name is
    /// not required to be free of `"` or `\\`, and one of either would make the whole `payloadJson` unparseable - which the
    /// Host refuses as `payloadJson_parse`. The numbers need no such treatment.
    /// </para>
    /// </summary>
    internal string PayloadJson =>
        $"{{\"day\":{this.Day},\"species\":{Quote(this.Species)},\"location\":{Quote(this.Location)},\"x\":{this.TileX},\"y\":{this.TileY},\"disturbedBy\":{Quote(this.DisturbedBy)}}}";

    private static string Quote(string value) => System.Text.Json.JsonSerializer.Serialize(value);
}

/// <summary>
/// The critter channel: whether an arrival is one she could have noticed, and the ONE fact it becomes per game day.
///
/// <para>
/// NO SNAPSHOT KEY AND NO MOD MESSAGING. The snapshot is a closed key set the Host validates (`SNAPSHOT_KEYS` plus
/// `hasOnlyKeys`, `host/src/protocol.ts`), so a new reading of the world belongs on this channel or nowhere - and a world
/// fact travels on the authenticated bridge (`BridgeSession.TryCreateWorldFactEvent`), never on the Mod-to-Mod game-world
/// message channel, which carries game entities rather than statements about them.
/// </para>
/// </summary>
internal sealed class NoticedCritters
{
    /// <summary>The wire kind of a critter the engine put into her world. ONE per game day per species and map.</summary>
    internal const string Kind = "noticed_critter";

    private readonly ISalientEventFilter filter;

    internal NoticedCritters(ISalientEventFilter filter)
    {
        this.filter = filter ?? throw new ArgumentNullException(nameof(filter));
    }

    /// <summary>
    /// Whether this arrival is one she could have noticed: it happened in the location she is standing in, and within the
    /// radius her own observation publishes. Anything else is either not her world or not visible from where she is, and a
    /// fact about it would be her claiming to have seen something she could not.
    /// </summary>
    internal static NoticedCritter? Noticed(
        Farmer actor, GameLocation location, int tileX, int tileY, string species, string disturbedBy, int day)
    {
        if (!ReferenceEquals(actor.currentLocation, location)) return null;
        if (!ExecutionManager.IsTileWithinChebyshevRadius(actor, tileX, tileY, ExecutionManager.TargetDiscoveryRadius)) return null;
        // The place WORD, for the same reason the snapshot carries it: this string is spoken to her (`（农舍 3,4）`) and
        // the Host reads it as the map the fact happened on, so an instanced interior's GUID would be both a leaked
        // identity and a place the reading cannot match. The day's one-fact rule narrows to that word with it.
        return new NoticedCritter(day, species, ExecutionManager.LocationLabel(location), tileX, tileY, disturbedBy);
    }

    /// <summary>
    /// Publishes this arrival as the one fact its day allows, and answers whether anything left. A second frog of the same
    /// day on the same map answers false and publishes nothing at all - the filter owns that decision, so this method and the
    /// fact it mints cannot disagree about what today has already said.
    /// </summary>
    internal bool TryPublish(BridgeSession? session, NoticedCritter critter, long observedTick, string gameTime, string? scopeId = null)
    {
        if (session is null) return false;
        if (!this.filter.IsNoticedCritterSalient(critter.Day, critter.Species, critter.Location, out string eventId, scopeId))
            return false;

        var fact = new BridgeWorldFact(
            eventId,
            eventId,
            Kind,
            observedTick,
            gameTime,
            session.CurrentRevision,
            critter.PayloadJson,
            eventId);

        return session.TryCreateWorldFactEvent(fact);
    }
}
