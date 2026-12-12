using System;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.GameData.Buildings;
using StardewValley.TokenizableStrings;

namespace GameBuddy.Stardew;

/// <summary>
/// WHOSE DOOR A `doorTargets` ROW IS, AND WHETHER IT CAN BE ENTERED RIGHT NOW.
///
/// <para>
/// MEASURED `multiplayer-loop-460e2549` frame 562. One snapshot published four doorways of the same farm:
/// <c>28,15 -&gt; Greenhouse</c> (the RUINED greenhouse, listed first), <c>64,14 -&gt; FarmHouse</c>,
/// <c>52,15 -&gt; FarmHouse9efb61e8-…</c> (a cabin) and <c>68,21 -&gt; Barn57eb60f0-…</c>. Nothing on a row said which
/// building it belonged to in words a model could use, whether it opened today, or that <c>FarmHouse&lt;uuid&gt;</c> and
/// <c>FarmHouse</c> are the same kind of thing. At 21:50 she wrote <c>d.sourceX === 52 || d.sourceY === 15</c>, matched the
/// FIRST row at y=15 - the greenhouse's - walked there, and took a <c>door_gate_refused</c>. The machine identity stays
/// (a request has to address the tile); the readable facts join it.
/// </para>
///
/// <para>
/// ONE AUTHORITY FOR THE NAME, AND IT IS THE ENGINE'S PARSE OF IT. A building's readable name is its <c>Data/Buildings</c>
/// row's <c>Name</c> in the current language, falling back to the type key - <see cref="BuildingDisplayName(string, BuildingData?)"/>,
/// which `farmBuildingTargets` publishes for the same building. A row's <c>Name</c> is tokenized text in most languages
/// (<c>[LocalizedText Strings\Buildings:Barn_Name]</c>), and the game never shows it raw: `CarpenterMenu` builds its own
/// <c>DisplayName</c> as <c>TokenParser.ParseText(Data.Name)</c> (CarpenterMenu.cs:140), and `GameLocation.GetDisplayName`
/// parses a place's name the same way (GameLocation.cs:648-656) - which is why the place half of this row was already a
/// label while the building half was markup (measured `multiplayer-loop-c0483a92`: three `doorTargets` rows published
/// <c>[LocalizedText …]</c> to her). A name the parse leaves as markup is not a label and is not published as one; see
/// <see cref="ReadableName"/>. No GUID is ever stripped here: a cabin's interior is named
/// <c>FarmHouse&lt;guid&gt;</c> because `Building.createIndoors` mints it that way (Building.cs:1916), and the door row
/// reaches the building by the interior name the engine itself answers (<c>Building.GetIndoorsName</c>,
/// Building.cs:1840-1843) rather than by cutting the identity apart.
/// </para>
///
/// <para>
/// ONE AUTHORITY FOR THE VERDICT, AND ITS ANSWERED HALVES ARE NAMED. The doors whose gate this row can READ are read:
/// a building still being built, a greenhouse whose pantry is not restored, and a doorway whose declared window the
/// clock has not reached. Every other gate stays the engine's own dialogue at the refusal (see
/// <see cref="DescribeDoorAtTile"/>), and those rows publish NOT MEASURED rather than a `true` nobody checked - an
/// "enterable" that contradicts the next <c>door_gate_refused</c> is the same defect as no word at all.
/// </para>
/// </summary>
internal sealed partial class ExecutionManager
{
    /// <summary>The readable facts one door row publishes about where it leads. Every half is absent-able: a doorway
    /// whose target is already a name owes no <see cref="DisplayName"/>, and a gate this row cannot read owes no
    /// <see cref="Enterable"/>.</summary>
    internal readonly record struct DoorTargetFacts(
        string? DisplayName,
        string? BuildingType,
        bool? Enterable,
        string? NotEnterableReason);

    /// <summary>
    /// The building's readable name: its <c>Data/Buildings</c> row's <c>Name</c> parsed by the engine, falling back to the
    /// type key.
    ///
    /// <para>
    /// The SAME value `farmBuildingTargets` publishes as its `DisplayName`, because both families name one building and
    /// two spellings would let the observation call it two things. `data` is null when the entry could not be read
    /// (`Data/Buildings` is a content asset), which is why the type key is the fallback rather than an empty string - the
    /// same fallback a row whose name the parse did not resolve takes.
    /// </para>
    /// </summary>
    internal static string BuildingDisplayName(string buildingType, BuildingData? data) =>
        ReadableName(data?.Name) ?? buildingType;

    /// <summary>
    /// The engine's own text for a declared name, or null when the row declares none or the parse left it as markup.
    ///
    /// <para>
    /// <c>TokenParser.ParseText</c> is the engine's parser for content text, and this file's place half reads its name
    /// through the same function (`GameLocation.GetDisplayName`), as does `ContentDataQuery.PublishedDescription` for an
    /// item's description - so this is the existing mechanism, not a second one. A TOKEN IT CANNOT RESOLVE IS LEFT IN
    /// PLACE (`TokenParser.ParseTagStartingAt` replaces only what it parsed, TokenParser.cs:506-528), and markup is the
    /// engine's own token text rather than a word: a leftover <c>[LocalizedText</c> is a FAILURE to publish a label, not a
    /// label, so the caller receives null and the type key stands in for it.
    /// </para>
    /// </summary>
    private static string? ReadableName(string? declared)
    {
        if (string.IsNullOrWhiteSpace(declared))
            return null;
        string text = TokenParser.ParseText(declared).Trim();
        return text.Length == 0 || text.Contains(LocalisationMarkup, StringComparison.Ordinal) ? null : text;
    }

    /// <summary>The markup the engine's token parser expands, named once for the one read that refuses a leftover.</summary>
    private const string LocalisationMarkup = "[LocalizedText";

    /// <summary>The same name, read off the standing building itself.</summary>
    internal static string BuildingDisplayName(Building building) =>
        BuildingDisplayName(
            building.buildingType.Value,
            // `Building.GetData()` dereferences `Game1.buildingData` (`Building.TryGetData`, Building.cs:464-472), which is
            // null until the content assets are loaded.
            Game1.buildingData is null ? null : building.GetData());

    /// <summary>
    /// The facts one doorway publishes about its destination and its own gate.
    internal static DoorTargetFacts DescribeDoorTarget(
        StardewValley.GameLocation? location,
        int sourceX,
        int sourceY,
        string targetLocation,
        (int OpensAt, int ClosesAt)? window)
    {
        Building? building = DoorOwningBuilding(location, targetLocation);
        string? buildingType = building?.buildingType.Value;
        // A BUILDING ROW ALWAYS NAMES ITS BUILDING, even when the interior's identity happens to read the same word
        // (`Greenhouse`): the label is the fact "this door is that structure's", and the row that withheld it is the row
        // she matched by coordinate. A PLACE row (`Farm`, `Town`) owes nothing the identity already says.
        string? displayName = building is not null
            ? BuildingDisplayName(building)
            : LocationDisplayName(targetLocation);
        (bool? Enterable, string? Reason) verdict = DoorEntryVerdict(location, sourceX, sourceY, building, window);
        return new DoorTargetFacts(
            string.IsNullOrWhiteSpace(displayName)
                || (building is null && string.Equals(displayName, targetLocation, StringComparison.Ordinal))
                    ? null
                    : displayName,
            string.IsNullOrWhiteSpace(buildingType) ? null : buildingType,
            verdict.Enterable,
            verdict.Reason);
    }

    /// <summary>
    /// The building standing in this location whose interior is <paramref name="targetLocation"/>, or null when the door
    /// leads to a place rather than into a structure.
    ///
    /// <para>
    /// THE INTERIOR NAME IS THE LINK THE ENGINE ITSELF KEEPS: `getWarpFromDoor` builds a building's doorway warp as
    /// <c>indoors.NameOrUniqueName</c> (GameLocation.cs:2196-2206), so asking the same name back is how a row finds the
    /// building it belongs to - one string, published and re-read, and no parsing of the <c>&lt;type&gt;&lt;guid&gt;</c>
    /// shape (<c>Building.createIndoors</c>, Building.cs:1916).
    /// </para>
    /// </summary>
    private static Building? DoorOwningBuilding(StardewValley.GameLocation? location, string targetLocation)
    {
        if (location is null)
            return null;
        foreach (Building building in location.buildings)
        {
            if (building is null || !building.HasIndoors())
                continue;
            if (string.Equals(building.GetIndoorsName(), targetLocation, StringComparison.Ordinal))
                return building;
        }
        return null;
    }

    /// <summary>The destination location's own readable name, or null when it declares none or is not loaded.</summary>
    private static string? LocationDisplayName(string targetLocation)
    {
        try
        {
            // Deliberately not `Data/Locations[name]`: a cabin's interior is named `FarmHouse<guid>` in NO data row, and
            // `GameLocation.GetData()` reads the location's plain `Name` (GameLocation.cs:14329-14344), which is what
            // strips the uniqueness without a regex over the identity. The lookup walks `Game1.locations` and its own
            // cache, both of which are null before a save is loaded - the reason this half may answer nothing while the
            // verdict below still does.
            string displayName = Game1.getLocationFromName(targetLocation)?.DisplayName ?? string.Empty;
            return string.IsNullOrWhiteSpace(displayName) ? null : displayName;
        }
        catch (Exception)
        {
            return null;
        }
    }

    /// <summary>
    /// Whether this doorway opens right now, and the token for why not when it does not.
    ///
    /// <para>
    /// A STANDING BUILDING'S HUMAN DOOR is the only door a building owns, and its gates are the building's own:
    /// <c>Building.doAction</c> answers an unfinished structure with `Strings\\Buildings:UnderConstruction` and performs
    /// nothing else (Building.cs:937-940), and the type's own hook - <c>Building.OnUseHumanDoor</c>, whose ONE engine
    /// override is <c>GreenhouseBuilding</c>'s - refuses a greenhouse whose pantry is not restored
    /// (GreenhouseBuilding.cs:45-53). The hook itself is not CALLED here: its refusal is a dialogue, and a read that
    /// mounted a `DialogueBox`, cleared `Farmer.CanMove` and shut down whatever menu stood
    /// (`Game1.drawObjectDialogue`, Game1.cs:9648-9654) would perturb the world it measures. The one field it branches on
    /// is read instead - <see cref="GreenhouseRestored"/> - and `EnterExitDoorGateTests` pins that field against the
    /// engine's own line, so a target-version that changes the gate reds there rather than here.
    /// </para>
    ///
    /// <para>
    /// A DRAWN DOORWAY belongs to no building, so its gate is whatever its Buildings-layer <c>Action</c> declares: a plain
    /// <c>Warp</c> has none (GameLocation.cs:9475-9490) and `WarpGreenhouse` has the same pantry gate the building door
    /// has (:9415-9441). A warp the map's warp LIST declares (and an interior's way out) carries no per-tile gate at all.
    /// </para>
    /// </summary>
    private static (bool? Enterable, string? Reason) DoorEntryVerdict(
        StardewValley.GameLocation? location,
        int sourceX,
        int sourceY,
        Building? building,
        (int OpensAt, int ClosesAt)? window)
    {
        if (building is not null)
        {
            if (building.daysOfConstructionLeft.Value > 0)
                return (false, UnderConstructionReason);
            if (building is GreenhouseBuilding && !GreenhouseRestored())
                return (false, GreenhouseRuinedReason);
            return (true, null);
        }

        if (window is { } hours)
        {
            // `now >= openTime && now < closeTime` is `lockedDoorWarp`'s own comparison (GameLocation.cs:10348). INSIDE the
            // window stays NOT MEASURED: the same function also honours the town key, the SeedShop Wednesday rule, the
            // festival closure and a friendship clause (:10319-10352), so the clock admitting her is not the gate passing.
            bool clockAdmits = Game1.timeOfDay >= hours.OpensAt && Game1.timeOfDay < hours.ClosesAt;
            return clockAdmits ? (null, null) : (false, OutsideOpenHoursReason);
        }

        if (location is null)
            return (null, null);

        if (ReadBuildingsLayerAction(location, new Point(sourceX, sourceY)) is not { } action)
            return (true, null);

        string[] tokens = action.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (tokens.Length == 0)
            return (null, null);
        if (string.Equals(tokens[0], WarpGreenhouseAction, StringComparison.Ordinal))
            return GreenhouseRestored() ? (true, null) : (false, GreenhouseRuinedReason);
        return string.Equals(tokens[0], PlainWarpAction, StringComparison.Ordinal) ? (true, null) : (null, null);
    }

    /// <summary>
    /// Whether the community centre's pantry is done - the one world fact the greenhouse's door gate branches on
    /// (`Game1.MasterPlayer.mailReceived.Contains("ccPantry")`, GreenhouseBuilding.cs:47 and GameLocation.cs:9416).
    /// </summary>
    private static bool GreenhouseRestored() =>
        Game1.MasterPlayer?.mailReceived?.Contains("ccPantry") == true;

    /// <summary>The engine's `WarpGreenhouse` action token (GameLocation.cs:9415), which is the drawn-door half of the same gate.</summary>
    private const string WarpGreenhouseAction = "WarpGreenhouse";

    /// <summary>The plain `Warp` action token - the one warp-family door with no gate of its own (GameLocation.cs:9475).</summary>
    private const string PlainWarpAction = "Warp";

    /// <summary>The structure exists and cannot be walked into yet: `Building.daysOfConstructionLeft` above zero.</summary>
    internal const string UnderConstructionReason = "under_construction";

    /// <summary>The greenhouse is a ruin: the pantry that restores it is not done, so its door says so instead of opening.</summary>
    internal const string GreenhouseRuinedReason = "greenhouse_ruined";

    /// <summary>The tile declares an opening window and the clock is outside it.</summary>
    internal const string OutsideOpenHoursReason = "outside_open_hours";
}
