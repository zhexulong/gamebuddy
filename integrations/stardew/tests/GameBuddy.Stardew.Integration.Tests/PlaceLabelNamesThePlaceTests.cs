using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using Netcode;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.Network;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// WHERE SHE IS STANDING MUST REACH HER AS A WORD, NOT AS THE ENGINE'S HANDLE ON THE INSTANCE - and the word must still
/// tell two of them apart.
///
/// <para>
/// MEASURED `multiplayer-loop-80299603`, a green run whose state passed and whose two days were achieved: the world-state
/// line she read on every turn said <c>位置: FarmHouse17ffe2be-8ef4-447a-a63a-e1ad6b60308c</c>, and
/// `gates/product/check-agent-input-hygiene --run` named it three times as `internal_uuid_suffix`. The renderer
/// (`host/src/game-world-vocabulary.ts:91`) prints what the wire publishes; the wire published
/// <c>GameLocation.NameOrUniqueName</c>, and an instanced interior's <c>uniqueName</c> is the building's
/// <c>IndoorMap</c> plus the GUID `Building.createIndoors` mints (Building.cs:1916). A cabin's own <c>Name</c> is
/// <c>Cabin</c> - <c>Cabin(string map) : base(map, "Cabin")</c> (Cabin.cs:35-37) - so the two halves of the measured
/// string are the identity and the type, and only the first one was published.
/// </para>
///
/// <para>
/// THE FIRST REPAIR WAS NOT ENOUGH, and the case below is why: one word for every cabin makes cabin A and cabin B the
/// SAME MAP on the Host, whose map merge and whose cross-map plan refusal both key on that string
/// (`body-program-script.observed-map.test.ts`: `<c>plan_observed_is_from_another_map:…</c>`). A wrong ground fact is
/// worse than a leaked GUID, so the word carries an ordinal when the save holds more than one instance of the type, and
/// no ordinal otherwise - `位置: FarmHouse` and `位置: 农场` read exactly as they did.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class PlaceLabelNamesThePlaceTests
{
    /// <summary>The cabin interior `multiplayer-loop-80299603` published, verbatim.</summary>
    private const string MeasuredCabinInterior = "FarmHouse17ffe2be-8ef4-447a-a63a-e1ad6b60308c";

    /// <summary>The GUID inside it, as the hygiene gate searched for it: a token no label may carry.</summary>
    private const string MeasuredGuid = "17ffe2be-8ef4-447a-a63a-e1ad6b60308c";

    /// <summary>
    /// THE MEASURED CASE. She lives in ONE cabin, so the word is the cabin's own; the identity stays what the engine
    /// minted - every address resolves the place by it - and no GUID is in the label.
    /// </summary>
    [Fact]
    public void TheOnlyInteriorOfItsTypeIsNamedByItsTypeAndNotByTheGuidInsideItsIdentity()
    {
        using PlaceWorld world = PlaceWorld.Create();

        GameLocation cabin = world.AddCabin(typeWord: "Cabin", uniqueName: MeasuredCabinInterior);

        cabin.NameOrUniqueName.Should().Be(
            MeasuredCabinInterior,
            "the identity is what `Building.createIndoors` minted and what every warp, target id and executor comparison uses");
        ExecutionManager.LocationLabel(cabin).Should().Be(
            "Cabin",
            "one instance of the type needs no ordinal, and content declares no row for it in this process");
        ExecutionManager.LocationLabel(cabin).Should().NotContain(
            MeasuredGuid,
            "the machine's handle on one instance is what reached her as the place's name in `multiplayer-loop-80299603`");
    }

    /// <summary>
    /// TWO OF ONE TYPE ARE TWO MAPS, so they must be two words: the Host keys a map by the string it publishes, and the
    /// plan compiler refuses a loop over rows read on another map by comparing those same strings.
    /// </summary>
    [Fact]
    public void TwoInteriorsOfOneTypeAreNamedApart()
    {
        using PlaceWorld world = PlaceWorld.Create();

        GameLocation first = world.AddCabin(typeWord: "Cabin", uniqueName: MeasuredCabinInterior);
        GameLocation second = world.AddCabin(typeWord: "Cabin", uniqueName: "FarmHouse0e4c9d71-3f2a-4b16-9c1e-5d7a2b8f1c34");

        ExecutionManager.LocationLabel(first).Should().Be("Cabin 1", "the save's own order names the first cabin it holds");
        ExecutionManager.LocationLabel(second).Should().Be("Cabin 2", "and the second, by the same walk");
        ExecutionManager.LocationLabel(first).Should().NotBe(
            ExecutionManager.LocationLabel(second),
            "one word for both would merge their tiles into one map on the Host, which is a wrong ground fact");
        ExecutionManager.LocationLabel(second).Should().NotContain(
            "0e4c9d71",
            "an ordinal is a property of the save's layout, and the GUID stays the engine's own handle");
    }

    /// <summary>
    /// THE ENGINE'S OWN RESOLVER WINS WHEN CONTENT DECLARES ONE: the label is the row's `DisplayName`, parsed - the same
    /// route a `Data/Buildings` name takes on a door row - so the place is named the way the game names it. The word here
    /// is plain rather than markup because a renderer token needs a content manager, which this process does not load;
    /// the markup half of the same parse is `DoorRowNamesItsBuildingTests`'.
    /// </summary>
    [Fact]
    public void ADeclaredDisplayNameIsPreferredOverTheTypeWord()
    {
        using PlaceWorld world = PlaceWorld.Create(declared: new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["Cabin"] = "木屋",
        });

        ExecutionManager.LocationLabel(world.AddCabin(typeWord: "Cabin", uniqueName: MeasuredCabinInterior)).Should().Be(
            "木屋",
            "`Data/Locations` names this kind of place, so the row's own word is what she reads - not the engine's key for it");
    }

    /// <summary>
    /// A PLACE WITH NO SECOND INSTANCE KEEPS THE NAME IT ALWAYS HAD: the farm she works and the farmhouse she sleeps in
    /// are one of each, and `位置: FarmHouse` is what she read before this lane existed.
    /// </summary>
    [Fact]
    public void AnOrdinaryMapKeepsTheNameItAlwaysHad()
    {
        using PlaceWorld world = PlaceWorld.Create();

        world.Farm.LocationLabel().Should().Be("Farm", "a map whose name IS its identity was never the defect");
        world.VanillaFarmHouse.LocationLabel().Should().Be(
            "FarmHouse",
            "the engine's own farmhouse was named in `Name` with no `uniqueName` minted, so it has no ordinal to grow");
    }

    /// <summary>
    /// THE REUSE PREDICATE IS KEYED ON THAT IDENTITY, and this is the case that would otherwise fail silently: with the
    /// label published as the place's word, comparing the CACHED LABEL against the live identity refuses every ask inside
    /// an instanced interior - `full_fallback:location_changed` on the cheap path, for exactly the places she sleeps in.
    /// </summary>
    [Fact]
    public void ReuseIsDecidedByTheIdentityOfThePlaceAndNotByTheWordSheReads()
    {
        ExecutionManager.SpatialLocationRefusal(MeasuredCabinInterior, MeasuredCabinInterior).Should().BeNull(
            "the same interior twice admits the reuse, whatever word the snapshot published for it");
        ExecutionManager.SpatialLocationRefusal(
                MeasuredCabinInterior,
                "FarmHouse0e4c9d71-3f2a-4b16-9c1e-5d7a2b8f1c34")
            .Should().Be(
                "location_changed",
                "two cabins share the word `Cabin` and are different maps, so their identities are what may differ");
    }

    [Fact]
    public void BridgeObservationServedCarriesSnapshotRevisionAndLocationOnFallback()
    {
        var served = new ExecutionManager.BridgeObservationServed("full_fallback", "location_changed", 17, "FarmHouse");
        served.SpatialRevision.Should().Be(17);
        served.UniqueLocation.Should().Be("FarmHouse");
    }
}

/// <summary>
/// The world a label is read in: the engine's own data tables installed the way a loaded game has them, with no content
/// behind them (the honest state of a test process - <see cref="ToolSwingProcessScope"/> installs the same empty
/// `Data/Locations` for the same reason), and one farm whose buildings hold the interiors.
/// </summary>
internal sealed class PlaceWorld : IDisposable
{
    private static readonly FieldInfo LocationDataField =
        typeof(Game1).GetField("locationData", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)!;

    private readonly Dictionary<string, object?> statics;
    private readonly object? locationDataBefore;

    private PlaceWorld(Dictionary<string, object?> statics, object? locationDataBefore)
    {
        this.statics = statics;
        this.locationDataBefore = locationDataBefore;
    }

    /// <summary>The farm the buildings stand on, and the engine's own farmhouse, which carries no instance identity.</summary>
    internal GameLocation Farm { get; private set; } = null!;

    internal GameLocation VanillaFarmHouse { get; private set; } = null!;

    internal static PlaceWorld Create(IReadOnlyDictionary<string, string>? declared = null)
    {
        var world = new PlaceWorld(HeadlessGameWorld.CaptureStatics(), LocationDataField.GetValue(null));

        Game1.game1 = (Game1)FormatterServices.GetUninitializedObject(typeof(Game1));
        var root = (NetRoot<NetWorldState>)FormatterServices.GetUninitializedObject(typeof(NetRoot<NetWorldState>));
        root.Value = new NetWorldState();
        typeof(Game1).GetField("netWorldState", BindingFlags.Public | BindingFlags.Static)!.SetValue(null, root);
        var rows = new Dictionary<string, StardewValley.GameData.Locations.LocationData>(StringComparer.Ordinal);
        foreach (KeyValuePair<string, string> row in declared ?? new Dictionary<string, string>())
            rows[row.Key] = new StardewValley.GameData.Locations.LocationData { DisplayName = row.Value };
        LocationDataField.SetValue(null, rows);

        world.Farm = Named("Farm");
        world.VanillaFarmHouse = Named("FarmHouse");
        Game1.game1._locations = new List<GameLocation> { world.Farm, world.VanillaFarmHouse };
        return world;
    }

    /// <summary>
    /// One cabin whose interior is named the way `Building.createIndoors` names an instanced interior: the ctor's own
    /// type word in <c>Name</c>, the minted <c>IndoorMap</c> plus a GUID in <c>uniqueName</c> (Building.cs:1899-1916),
    /// hanging off a building on the farm.
    /// </summary>
    internal GameLocation AddCabin(string typeWord, string uniqueName)
    {
        GameLocation interior = Named(typeWord);
        typeof(GameLocation)
            .GetField("uniqueName", BindingFlags.Instance | BindingFlags.Public)!
            .SetValue(interior, new NetString(uniqueName));
        var building = (Building)FormatterServices.GetUninitializedObject(typeof(Building));
        // THE FARM OWNS THE BUILDING'S NET FIELDS the moment it is added (`GameLocation.initNetFields`'s added-callback),
        // so the uninitialized instance is given the ones it would have been constructed with - the same seeding
        // `DoorRowNamesItsBuildingTests` does for the same reason.
        SeedMissingNetFields(building);
        typeof(Building)
            .GetField("indoors", BindingFlags.Instance | BindingFlags.Public)!
            .SetValue(building, new NetRef<GameLocation> { Value = interior });
        this.Farm.buildings.Add(building);
        return interior;
    }

    private static void SeedMissingNetFields(object instance)
    {
        foreach (FieldInfo field in instance.GetType().GetFields(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance))
        {
            if (field.FieldType.Namespace is null || !field.FieldType.Namespace.StartsWith("Netcode", StringComparison.Ordinal))
                continue;
            if (field.GetValue(instance) is not null)
                continue;
            if (field.FieldType == typeof(NetFields))
            {
                field.SetValue(instance, new NetFields(instance.GetType().Name));
                continue;
            }
            if (field.FieldType.GetConstructor(Type.EmptyTypes) is null)
                continue;
            field.SetValue(instance, Activator.CreateInstance(field.FieldType)!);
        }
    }

    private static GameLocation Named(string name)
    {
        var location = new GameLocation();
        typeof(GameLocation)
            .GetField("name", BindingFlags.Instance | BindingFlags.Public)!
            .SetValue(location, new NetString(name));
        return location;
    }

    public void Dispose()
    {
        HeadlessGameWorld.RestoreStatics(this.statics);
        LocationDataField.SetValue(null, this.locationDataBefore);
    }
}

/// <summary>One label, read off a location: the test's own call into the production reader.</summary>
internal static class LocationLabelAssertions
{
    internal static string LocationLabel(this GameLocation location) => ExecutionManager.LocationLabel(location);
}
