using System.Collections.Generic;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.BellsAndWhistles;
using StardewValley.TerrainFeatures;

namespace GameBuddy.Stardew.Sensory;

/// <summary>
/// The field's own account of what a night took from it: one census of the location's crop tiles, kept for the day, and
/// compared with the census taken when the next day starts.
///
/// <para>
/// WHY THIS EXISTS. MEASURED `59547c67`: day one reported `sown 60 · tilled 60 · tillable 60 · refusedReceipts []` and
/// `plant_seed` answered sixty times with no refusal, while twenty-three of those sixty tiles carried no crop in the
/// farm's own snapshot. The day's accounting had only the receipts to count, so it reported sixty sowings over a field
/// that held thirty-seven, and the run could not tell the two apart. `Farm.addCrows()` (`Farm.cs:625-680`) is one engine
/// path that empties tiles overnight, but it is not the only one: a season change, a lightning strike, a player's own
/// pick or a bomb all leave a tile the receipts still count. This ledger is the field's side of that comparison, so a
/// verdict can say "the receipts said N, the field says M".
/// </para>
///
/// <para>
/// EVERY NUMBER IS A TILE COUNT FROM THE ENGINE'S TERRAIN FEATURES, never a restatement of an action. A tile counts as a
/// living crop when the location holds a <see cref="HoeDirt"/> carrying a crop the engine has not flagged
/// <see cref="StardewValley.Crop.dead"/>; a crop is LOST when a tile that held one no longer does, and it is WITHERED when
/// the plant is still there and spent. The one cause this surface can attribute is the one the engine leaves standing: a
/// <see cref="Crow"/> in the location's own `critters`, on the tile it emptied (`Farm.doSpawnCrow`, `Farm.cs:682-689`,
/// from `Farm.addCrows`'s own `spawnCrowEvent.Fire(key)` at `:675`). Anything else is reported as unattributed - by name,
/// never by folding it into the crow's count and never by reporting a zero.
/// </para>
///
/// <para>
/// BOUNDED AND DEDUPLICATED PER DAY. One reading is held at a time, it is the size of that location's terrain features,
/// and each day that ends is accounted exactly once (<see cref="Reckon"/> answers null for a day it already answered).
/// The pool is the whole location rather than the published `cropTargets` window, which is radius-six discovery and would
/// have made a field read as a loss whenever she walked away from it.
/// </para>
/// </summary>
internal sealed class CropFieldLedger
{
    /// <summary>The last reading of the day, and the day it belongs to.</summary>
    private CropFieldReading? reading;

    /// <summary>The day whose night this ledger has already accounted for.</summary>
    private int reckonedDay;

    /// <summary>
    /// Takes this reading of the field. Called as the day passes, so the last reading before a night is the field the night
    /// started from.
    ///
    /// <para>
    /// THREE READINGS ARE NOT TAKEN, and each refusal is a fact the account needs: a reading for the day before the
    /// current one is the half the coming day start will compare against, so it is KEPT rather than refreshed away; a
    /// reading from a later day than the one asked about is a clock that went backwards, and the day it already holds is
    /// the one an account is owed for.
    /// </para>
    /// </summary>
    internal void Observe(GameLocation location, int day)
    {
        if (this.reading is { } reading && (reading.Day == day - 1 || reading.Day > day)) return;
        this.reading = new CropFieldReading(day, CropFieldCensus.Of(location));
    }

    /// <summary>
    /// The account for the night that closed <paramref name="day"/> - one per day, and null when this day has already been
    /// accounted for or there is no night behind it (the first day of a save).
    ///
    /// <para>
    /// A night nobody read the field before is NOT a night nothing was lost: <see cref="CropFieldReckoning.CensusBefore"/>
    /// is null and the payload names the missing half, which is the only honest answer this ledger can give for a day it
    /// attached in the middle of.
    /// </para>
    /// </summary>
    internal CropFieldReckoning? Reckon(GameLocation location, int day)
    {
        int endedDay = day - 1;
        if (endedDay < 1 || endedDay <= this.reckonedDay) return null;
        CropFieldCensus now = CropFieldCensus.Of(location);
        CropFieldCensus? before = this.reading is { } reading && reading.Day == endedDay ? reading.Census : null;
        this.reckonedDay = endedDay;
        this.reading = new CropFieldReading(day, now);
        return before is null
            ? new CropFieldReckoning(endedDay, now.Living.Count, null, null, null, null, null)
            : Account(endedDay, before, now, CrowTiles(location));
    }

    /// <summary>
    /// What the night did to the field, in the four numbers that add up: a tile the field held a living crop on and no
    /// longer does is either VANISHED (no crop on it now) or WITHERED (the plant is there and spent), and the lost tiles
    /// are split by whether the engine left its crow standing on them.
    /// </summary>
    private static CropFieldReckoning Account(
        int endedDay,
        CropFieldCensus before,
        CropFieldCensus after,
        HashSet<(int X, int Y)> crowTiles)
    {
        int vanished = 0;
        int withered = 0;
        int underACrow = 0;
        foreach ((int X, int Y) tile in before.Living)
        {
            if (after.Living.Contains(tile)) continue;
            if (after.Withered.Contains(tile)) withered += 1;
            else vanished += 1;
            if (crowTiles.Contains(tile)) underACrow += 1;
        }

        return new CropFieldReckoning(
            endedDay,
            after.Living.Count,
            before.Living.Count,
            vanished,
            withered,
            underACrow,
            vanished + withered - underACrow);
    }

    /// <summary>
    /// The tiles the engine left a crow on. `Farm.doSpawnCrow` builds it from the tile it emptied - `new Crow((int)v.X,
    /// (int)v.Y)`, whose own constructor records `startingPosition` at that tile's centre (`Crow.cs:21-28`) - and it stays
    /// in the location's `critters` until it flies off the map (`GameLocation.cs:4072`), so the tile is read from the
    /// engine's own record rather than guessed at from wherever the bird has hopped to.
    /// </summary>
    private static HashSet<(int X, int Y)> CrowTiles(GameLocation location)
    {
        HashSet<(int X, int Y)> tiles = new();
        if (location.critters is not { } critters) return tiles;
        foreach (Critter critter in critters)
        {
            if (critter is not Crow) continue;
            tiles.Add(((int)(critter.startingPosition.X / 64f), (int)(critter.startingPosition.Y / 64f)));
        }

        return tiles;
    }

    /// <summary>One reading of a location's crop tiles, split into the living and the spent.</summary>
    private sealed record CropFieldCensus(IReadOnlySet<(int X, int Y)> Living, IReadOnlySet<(int X, int Y)> Withered)
    {
        internal static CropFieldCensus Of(GameLocation location)
        {
            HashSet<(int X, int Y)> living = new();
            HashSet<(int X, int Y)> withered = new();
            foreach (KeyValuePair<Vector2, TerrainFeature> pair in location.terrainFeatures.Pairs)
            {
                if (pair.Value is not HoeDirt dirt || dirt.crop is not { } crop) continue;
                (int X, int Y) tile = ((int)pair.Key.X, (int)pair.Key.Y);
                if (crop.dead.Value) withered.Add(tile);
                else living.Add(tile);
            }

            return new CropFieldCensus(living, withered);
        }
    }

    private sealed record CropFieldReading(int Day, CropFieldCensus Census);
}

/// <summary>
/// One night's account of one location's field, in the shape the day start publishes.
///
/// <para>
/// THE TWO HALVES ARE ONE LEDGER. <see cref="CensusBefore"/> and <see cref="CensusAfter"/> are the field's living crop
/// count at its last reading of the day and at the day start; <see cref="Vanished"/> and <see cref="Withered"/> are how
/// that count fell, and they add up to <see cref="Lost"/>. <see cref="LostToCrow"/> is the part of the loss the engine's
/// own crow is standing on, and <see cref="LostUnattributed"/> is the rest - a player's pick, a season change, a bomb, or
/// anything else this Mod cannot name from the world it can read.
/// </para>
///
/// <para>
/// AN UNMEASURED NIGHT PUBLISHES NONE OF THE LOSS MEMBERS. When there was no reading before the night, the payload carries
/// <see cref="CensusAfter"/> and the word <see cref="CensusBeforeNone"/> and nothing else: a `lost: 0` there would be
/// indistinguishable from a field the night left alone, which is the exact lie this surface exists to stop.
/// </para>
/// </summary>
internal sealed record CropFieldReckoning(
    int Day,
    int CensusAfter,
    int? CensusBefore,
    int? Vanished,
    int? Withered,
    int? LostToCrow,
    int? LostUnattributed) : IReadsAWorldStateBeforeAndAfter
{
    /// <summary>
    /// The read point is a fact about the TYPE, so the gate answers it on a default instance - a positional record has no
    /// parameterless constructor, and without this one the type is reported as "cannot be default-constructed to answer
    /// its read point" rather than as declaring one.
    /// </summary>
    public CropFieldReckoning()
        : this(0, 0, null, null, null, null, null)
    {
    }

    /// <summary>
    /// The action this ledger settles, named the way the catalogue would: there is no ACTION here - the fact is published
    /// at the day start - so it answers with the fact's own kind, which is what a failure has to name. The pair is
    /// `CensusBefore`/`CensusAfter`, and both halves are read after the night settled: `CensusBefore` is the last reading of
    /// the day that just ended and `CensusAfter` is the day start's own, so no half is sampled on the mutating tick.
    /// </summary>
    public string ActionId => "crop_field_ledger";

    /// <inheritdoc />
    public PostconditionReadPoint ReadPoint => PostconditionReadPoint.AfterTheSettle;

    /// <summary>The name an unmeasured night publishes for the half that was never read.</summary>
    internal const string CensusBeforeNone = "census_before_none";

    /// <summary>The fact's own payload: the field's numbers, and the name of the half that was never read.</summary>
    internal string PayloadJson =>
        this.CensusBefore is int before
            ? $"{{\"day\":{this.Day},\"censusBefore\":{before},\"censusAfter\":{this.CensusAfter},\"vanished\":{this.Vanished},\"withered\":{this.Withered},\"lost\":{this.Lost},\"lostToCrow\":{this.LostToCrow},\"lostUnattributed\":{this.LostUnattributed}}}"
            : $"{{\"day\":{this.Day},\"censusAfter\":{this.CensusAfter},\"unmeasured\":\"{CensusBeforeNone}\"}}";

    /// <summary>The whole shortfall, derived here so the payload cannot publish two counts that disagree.</summary>
    internal int? Lost => this.Vanished is int vanished && this.Withered is int withered ? vanished + withered : null;
}
