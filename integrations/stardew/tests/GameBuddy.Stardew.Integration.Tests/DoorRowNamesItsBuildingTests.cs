using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using Netcode;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.GameData.Buildings;
using StardewValley.Network;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A door row must say WHOSE door it is and WHETHER IT CAN BE ENTERED - in words, not in an identity.
///
/// <para>
/// MEASURED `multiplayer-loop-460e2549` frame 562. The four rows of one farm snapshot were
/// <c>28,15 -&gt; Greenhouse</c> (the RUINED greenhouse, listed first), <c>64,14 -&gt; FarmHouse</c>,
/// <c>52,15 -&gt; FarmHouse9efb61e8-5dd2-4a23-a6ed-e13b9e6d249d</c> (a cabin) and
/// <c>68,21 -&gt; Barn57eb60f0-…</c>. Nothing on a row said which building it belonged to, whether it opened that day, or
/// that <c>FarmHouse&lt;uuid&gt;</c> and <c>FarmHouse</c> are the same kind of thing. At 21:50 she wrote
/// <c>d.sourceX === 52 || d.sourceY === 15</c>, matched the first row at <c>y = 15</c> - the greenhouse's - walked there
/// and took a <c>door_gate_refused</c>.
/// </para>
///
/// <para>
/// The rows below are built the way the game builds them: a cabin, a greenhouse and a barn standing in one location, each
/// with a real interior location whose <c>NameOrUniqueName</c> is the identity the engine's own doorway warp carries
/// (`getWarpFromDoor`, GameLocation.cs:2196-2206), and each interior named the way `Building.createIndoors` names it -
/// the cabin's is <c>FarmHouse</c> plus a GUID (Building.cs:1916), which is exactly the identity a reader cannot use.
/// </para>
///
/// <para>
/// WHAT IS DELIBERATELY ABSENT IS ASSERTED TOO. A doorway that leads to a PLACE carries no label and no building kind
/// (its identity already says "Farm"), and a gate this row cannot read carries no verdict: a window the clock has opened
/// is not the same fact as the gate passing, because `lockedDoorWarp` also honours the town key, the SeedShop Wednesday
/// rule and a friendship clause (GameLocation.cs:10319-10352).
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class DoorRowNamesItsBuildingTests
{
    /// <summary>The cabin interior `multiplayer-loop-460e2549` published, verbatim: a <c>FarmHouse</c> name plus the GUID
    /// `Building.createIndoors` mints.</summary>
    private const string CabinInterior = "FarmHouse9efb61e8-5dd2-4a23-a6ed-e13b9e6d249d";

    /// <summary>The barn interior from the same frame.</summary>
    private const string BarnInterior = "Barn57eb60f0-4b1d-4188-962d-9a1efbb67069";

    /// <summary>
    /// THE ROW SHE NEEDED AND DID NOT HAVE: the cabin's door is named in words, keeps its machine identity, and says it
    /// opens. The identity is asserted first - it is the half that must NOT be given up - and then the three facts that
    /// are new.
    /// </summary>
    [Fact]
    public void ACabinDoorIsNamedInWordsItsReaderCanUseAndSaysItOpens()
    {
        using FarmWorld world = FarmWorld.Create();
        world.AddBuilding<Building>("Cabin", tileX: 50, tileY: 11, humanDoor: new Point(2, 4), interiorName: CabinInterior);

        BridgeDoor door = world.DoorAt(52, 15);

        door.TargetLocation.Should().Be(CabinInterior, "the machine identity stays - a request addresses this tile, and the destination is part of its identity");
        door.TargetLocation.Should().Contain("9efb61e8", "the measured identity carries the GUID the engine minted for the interior");
        door.DisplayName.Should().Be("Cabin", "the readable name is the building's own, which is the name `farmBuildingTargets` publishes for it");
        door.DisplayName.Should().NotContain("9efb61e8", "a label a model can read is never a GUID");
        door.BuildingType.Should().Be("Cabin", "and the row says what KIND of building it is");
        door.Enterable.Should().BeTrue("nothing on this door's own gate is shut");
        door.NotEnterableReason.Should().BeNull("a reason is owed only when the door does not open");
    }

    /// <summary>
    /// ⛔ THE MEASURED REFUSAL, AS A CASE. The ruined greenhouse's door - the FIRST row of that snapshot - says which
    /// building it is and that it cannot be entered today.
    /// </summary>
    [Fact]
    public void TheRuinedGreenhousesDoorSaysItCannotBeEntered()
    {
        using FarmWorld world = FarmWorld.Create();
        world.AddBuilding<GreenhouseBuilding>("Greenhouse", tileX: 25, tileY: 10, humanDoor: new Point(3, 5), interiorName: "Greenhouse");

        BridgeDoor door = world.DoorAt(28, 15);

        door.TargetLocation.Should().Be("Greenhouse", "the measured row's destination is the greenhouse interior");
        door.DisplayName.Should().Be("Greenhouse", "the row says whose door this is");
        door.BuildingType.Should().Be("Greenhouse");
        door.Enterable.Should().BeFalse(
            "the pantry that restores the greenhouse is not done, which is the gate GreenhouseBuilding.OnUseHumanDoor refuses on and the sentence she only read in the refusal");
        door.NotEnterableReason.Should().Be("greenhouse_ruined", "the row says WHY not, in one word a reader can plan around");
    }

    /// <summary>
    /// THE INVERSE, from the same door and the same world: restoring the pantry is the ONLY difference, so the verdict is
    /// the gate's own field and not a guess about the building type.
    /// </summary>
    [Fact]
    public void TheSameGreenhouseDoorOpensWhenThePantryIsRestored()
    {
        using FarmWorld world = FarmWorld.Create();
        world.AddBuilding<GreenhouseBuilding>("Greenhouse", tileX: 25, tileY: 10, humanDoor: new Point(3, 5), interiorName: "Greenhouse");
        world.DoorAt(28, 15).Enterable.Should().BeFalse("the fixture's world has no pantry mail yet");

        world.Actor.mailReceived.Add("ccPantry");
        BridgeDoor restored = world.DoorAt(28, 15);

        restored.TargetLocation.Should().Be("Greenhouse", "the same door, the same identity");
        restored.Enterable.Should().BeTrue("the world changed and the row says so");
        restored.NotEnterableReason.Should().BeNull("a door that opens owes no reason");
    }

    /// <summary>
    /// A BARN is not a greenhouse: the gate belongs to the building type that declares it, so this row says it opens.
    /// </summary>
    [Fact]
    public void ABarnsDoorSaysItOpens()
    {
        using FarmWorld world = FarmWorld.Create();
        world.AddBuilding<Building>("Barn", tileX: 60, tileY: 20, humanDoor: new Point(1, 3), interiorName: BarnInterior);

        BridgeDoor door = world.DoorAt(61, 23);

        door.DisplayName.Should().Be("Barn");
        door.BuildingType.Should().Be("Barn");
        door.Enterable.Should().BeTrue();
    }

    /// <summary>
    /// ⛔ THE MEASURED TOKEN, AS A CASE. The installed <c>Data/Buildings</c> row for a barn names it
    /// <c>[LocalizedText Strings\Buildings:Barn_Name]</c>, and `multiplayer-loop-c0483a92`'s `doorTargets` rows published
    /// that markup as the barn's, a cabin's and the greenhouse's `displayName` - the engine's own token text, read by her as
    /// a name. The label is now the text the game shows: the row's `Name` through the engine's own parser, which is the one
    /// <c>CarpenterMenu</c> builds its own `DisplayName` from (`CarpenterMenu.cs:140`, and `GameLocation.GetDisplayName`
    /// parses a place's name the same way, GameLocation.cs:648-656). The identity stays, the kind stays.
    /// </summary>
    [Fact]
    public void ABuildingRowThatNamesALocalisationTokenIsPublishedAsTheWordTheGameShows()
    {
        using FarmWorld world = FarmWorld.Create();
        world.UseInstalledBuildingData();
        world.AddBuilding<Building>("Barn", tileX: 60, tileY: 20, humanDoor: new Point(1, 3), interiorName: BarnInterior);

        BridgeDoor door = world.DoorAt(61, 23);

        string declared = Game1.buildingData!["Barn"].Name;
        declared.Should().Contain(
            "[LocalizedText",
            "the installed row names its building with the engine's markup - the measured shape, not one this case invented");
        door.DisplayName.Should().NotContain(
            "[LocalizedText",
            "a label is the word the game shows; markup that reached the parser and came back is a failure to publish, not a name");
        door.DisplayName.Should().Be(
            Game1.content!.LoadString(@"Strings\Buildings:Barn_Name"),
            "the label is the engine's own answer for the key the row names, read through a content manager rather than re-spelled here");
        door.TargetLocation.Should().Be(BarnInterior, "the machine identity stays - a request addresses this tile, and the destination is part of its identity");
        door.BuildingType.Should().Be("Barn", "and the row still says what KIND of building it is");
        door.Enterable.Should().BeTrue("the label's defect must not cost the row its verdict");
    }

    /// <summary>
    /// THE FAILURE SHAPE OF THE SAME FIELD. A name the engine's parse did NOT resolve still carries the markup, and markup
    /// is not a label: the row publishes the type key it can still stand behind instead of the token. (The parse leaves a
    /// token it cannot resolve in place - `TokenParser` replaces only what it parsed, TokenParser.cs:506-528.)
    /// </summary>
    [Fact]
    public void ABuildingNameTheEnginesParseLeftAsMarkupIsNotPublishedAsALabel()
    {
        // No world and no content manager: an unresolved token never reaches `LoadString` - the parser replaces only what
        // it parsed and leaves the rest, which is the shape this rule refuses.
        string label = ExecutionManager.BuildingDisplayName(
            "Barn",
            new BuildingData { Name = "[LocalizedText Strings\\Buildings:Barn_Name" });

        label.Should().NotContain("[LocalizedText", "markup is the engine's own token text, never a label");
        label.Should().Be("Barn", "the type key is the one name the row declares that needs no parsing");
    }

    /// <summary>
    /// AN UNFINISHED STRUCTURE IS NOT ENTERABLE, and that is the building's own state rather than its type:
    /// `Building.doAction` answers the countdown with `Strings\Buildings:UnderConstruction` and performs nothing else
    /// (Building.cs:937-940).
    /// </summary>
    [Fact]
    public void ADoorOfABuildingStillBeingBuiltSaysWhyItIsShut()
    {
        using FarmWorld world = FarmWorld.Create();
        Building barn = world.AddBuilding<Building>("Barn", tileX: 60, tileY: 20, humanDoor: new Point(1, 3), interiorName: BarnInterior);
        barn.daysOfConstructionLeft.Value = 2;

        BridgeDoor door = world.DoorAt(61, 23);

        door.Enterable.Should().BeFalse();
        door.NotEnterableReason.Should().Be("under_construction");
    }

    /// <summary>
    /// THE NEGATIVE HALF OF THE LABEL: a doorway out of the farm already names its destination, so the row carries no
    /// second spelling of it - and it opens, because a warp in the map's own list has no gate at all.
    /// </summary>
    [Fact]
    public void APlainExitCarriesNoLabelAndNoBuildingKind()
    {
        using FarmWorld world = FarmWorld.Create();
        world.Location.warps.Add(new Warp(6, 12, "Farm", 64, 15, flipFarmer: false));

        BridgeDoor door = world.DoorAt(6, 12);

        door.TargetLocation.Should().Be("Farm");
        door.DisplayName.Should().BeNull("the identity is already the word for where this door leads");
        door.BuildingType.Should().BeNull("a doorway drawn on a map belongs to no building");
        door.Enterable.Should().BeTrue("the engine's `Warp` family has no gate (GameLocation.cs:9475-9490)");
    }

    /// <summary>
    /// THE HOUR (round96's other half): a doorway the clock has not opened says so and says why. INSIDE the window the
    /// verdict is NOT MEASURED, because `lockedDoorWarp` can still refuse her on the town key, the SeedShop Wednesday
    /// rule, a festival day or a friendship clause (GameLocation.cs:10319-10352) - the clock admitting her is not the
    /// gate passing, and an "enterable" that contradicts the next refusal is the defect this field exists to end.
    /// </summary>
    [Fact]
    public void ADoorwayTheClockHasNotOpenedSaysWhyAndInsideTheWindowSaysNothing()
    {
        using FarmWorld world = FarmWorld.Create(locationName: "Town");
        world.SetDoorAction(9, 12, "LockedDoorWarp 9 12 SeedShop 900 2100");
        world.Location.warps.Add(new Warp(9, 12, "SeedShop", 3, 11, flipFarmer: false));

        Game1.timeOfDay = 800;
        BridgeDoor closed = world.DoorAt(9, 12);
        closed.Enterable.Should().BeFalse("08:00 is before the window the tile declares");
        closed.NotEnterableReason.Should().Be("outside_open_hours");

        Game1.timeOfDay = 930;
        BridgeDoor open = world.DoorAt(9, 12);
        open.OpensAt.Should().Be(900, "the window is published beside the verdict, so the two can be read together");
        open.Enterable.Should().BeNull(
            "09:30 is inside the window, and the window is not the whole gate - the festival, Wednesday and friendship clauses are not restated here");
        open.NotEnterableReason.Should().BeNull("a verdict that was not measured owes no reason either");
    }

    // ---------------------------------------------------------------------------------------------------------

    /// <summary>
    /// A real farm: a <see cref="GameLocation"/> with the two layers the door path reads, a real <see cref="Farmer"/>
    /// bound to it as <c>Game1.player</c> (the shape <c>DoorTargetsInteriorExitTests.DoorWorld</c> established), and the
    /// <c>Game1</c> statics the engine dereferences. The statics are captured before the world is built and restored on
    /// exit, so a later class never resolves its own location into this one.
    /// </summary>
    private sealed class FarmWorld : IDisposable
    {
        private readonly Dictionary<string, object?> statics;
        private readonly int timeOfDayBefore;
        private LocalizedContentManager? content;

        /// <summary>The MSBuild property the test project hands this assembly, so a fixture opens the installation the
        /// build used rather than a second literal that drifts.</summary>
        private const string GamePathMetadataKey = "StardewGamePath";

        private FarmWorld()
        {
            this.statics = HeadlessGameWorld.CaptureStatics();
            this.timeOfDayBefore = Game1.timeOfDay;
        }

        public GameLocation Location { get; private set; } = null!;

        public Farmer Actor { get; private set; } = null!;

        public static FarmWorld Create(string locationName = "ProbeFarm")
        {
            var world = new FarmWorld();

            Game1.game1 = (Game1)FormatterServices.GetUninitializedObject(typeof(Game1));
            var root = (NetRoot<NetWorldState>)FormatterServices.GetUninitializedObject(typeof(NetRoot<NetWorldState>));
            root.Value = new NetWorldState();
            typeof(Game1).GetField("netWorldState", BindingFlags.Public | BindingFlags.Static)!.SetValue(null, root);

            var location = new GameLocation();
            var map = new xTile.Map();
            map.AddLayer(new xTile.Layers.Layer("Back", map, new xTile.Dimensions.Size(80, 80), new xTile.Dimensions.Size(64, 64)));
            map.AddLayer(new xTile.Layers.Layer("Buildings", map, new xTile.Dimensions.Size(80, 80), new xTile.Dimensions.Size(64, 64)));
            location.map = map;
            location.IsFarm = true;
            SetField(location, "name", new NetString(locationName));
            world.Location = location;
            // `Game1.locations` is the book `getLocationFromName` answers from (Game1.cs:1326), and the engine's own building
            // bookkeeping resolves a building's parent by name while it is added - so the world is registered before any
            // building stands on it.
            Game1.game1._locations = new List<GameLocation> { location };

            var actor = (Farmer)FormatterServices.GetUninitializedObject(typeof(Farmer));
            SetField(actor, "position", new NetPosition());
            SetField(actor, "currentLocationRef", new NetLocationRef());
            SetField(actor, "netItems", new NetRef<StardewValley.Inventories.Inventory> { Value = new StardewValley.Inventories.Inventory() });
            // `Game1.MasterPlayer` is `Game1.player` on a master game (`multiplayerMode` 0 here), which is the player whose
            // mail carries `ccPantry` - the greenhouse door's own gate reads it (GreenhouseBuilding.cs:47).
            SetField(actor, "mailReceived", new NetStringHashSet());
            // `LocalizedContentManager.PreprocessString` reads `Game1.player.Gender` for every string it loads
            // (LocalizedContentManager.cs:583), and `Farmer.Gender` answers from this net field (Farmer.cs:1704) - one
            // `FormatterServices` skipped, so a label load in this world would throw instead of answering.
            SetField(actor, "netGender", new NetEnum<Gender> { Value = Gender.Male });
            actor.position.Set(new Vector2(7 * 64 + 8, 16 * 64));
            actor.currentLocation = location;
            typeof(Game1).GetField("_player", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, actor);
            HeadlessGameWorld.RequireBound(actor, location);
            world.Actor = actor;

            return world;
        }

        /// <summary>
        /// One standing building of the named type at the named tile, with its own interior location. The interior's
        /// <c>NameOrUniqueName</c> is what the engine's doorway warp carries, which is why it is the link a row resolves.
        /// </summary>
        public T AddBuilding<T>(string buildingType, int tileX, int tileY, Point humanDoor, string interiorName)
            where T : Building
        {
            var building = (T)FormatterServices.GetUninitializedObject(typeof(T));
            SeedMissingNetFields(building);
            SetField(building, "tileX", new NetInt(tileX));
            SetField(building, "tileY", new NetInt(tileY));
            SetField(building, "tilesWide", new NetInt(7));
            SetField(building, "tilesHigh", new NetInt(6));
            SetField(building, "humanDoor", new NetPoint(humanDoor));
            SetField(building, "buildingType", new NetString(buildingType));
            SetField(building, "daysOfConstructionLeft", new NetInt(0));
            SetField(building, "parentLocationName", new NetString(this.Location.NameOrUniqueName));
            SetField(building, "indoors", new NetRef<GameLocation> { Value = Interior(interiorName) });
            this.Location.buildings.Add(building);
            return building;
        }

        /// <summary>
        /// The interior the building leads into: a real location named the way `Building.createIndoors` names it
        /// (<c>IndoorMap</c> plus a GUID, Building.cs:1916) and carrying the one warp `getWarpFromDoor` reads
        /// (<c>indoors.warps[0]</c>, GameLocation.cs:2203) as the tile the entrance lands on.
        /// </summary>
        private GameLocation Interior(string interiorName)
        {
            var interior = new GameLocation();
            SetField(interior, "name", new NetString(interiorName.Split('-')[0]));
            SetField(interior, "uniqueName", new NetString(interiorName));
            interior.warps.Add(new Warp(9, 11, "Farm", 52, 16, flipFarmer: false));
            Game1.game1._locations.Add(interior);
            return interior;
        }

        /// <summary>One drawn doorway: the <c>Buildings</c> layer's <c>Action</c> property.</summary>
        public void SetDoorAction(int x, int y, string action)
        {
            xTile.Layers.Layer buildings = this.Location.map!.GetLayer("Buildings");
            if (buildings.Tiles[x, y] is null)
            {
                var sheet = new xTile.Tiles.TileSheet(this.Location.map, "door", new xTile.Dimensions.Size(64, 64), new xTile.Dimensions.Size(1, 1));
                this.Location.map.AddTileSheet(sheet);
                buildings.Tiles[x, y] = new xTile.Tiles.StaticTile(buildings, sheet, xTile.Tiles.BlendMode.Alpha, 0);
            }

            buildings.Tiles[x, y].Properties["Action"] = action;
        }

        /// <summary>The one row published for this source tile - the production discovery, not a re-derivation.</summary>
        public BridgeDoor DoorAt(int x, int y) =>
            FarmhandTargetDiscovery.DiscoverDoorTargets(this.Actor)
                .Single(door => door.SourceX == x && door.SourceY == y);

        /// <summary>The Netcode fields a <c>FormatterServices</c>-built instance never ran, in the shape the rest of this
        /// suite seeds them (the field initialisers are what make `indoors`, `humanDoor` and `isMoving` non-null on a
        /// building the game loaded).</summary>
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

        private static void SetField(object target, string name, object value)
        {
            FieldInfo? field = typeof(Building).GetField(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)
                ?? target.GetType().GetField(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)
                ?? throw new InvalidOperationException($"{target.GetType().Name} has no field {name}");
            field.SetValue(target, value);
        }

        /// <summary>
        /// THE <c>Game1</c> STATICS A REAL SAVE CARRIES. A door row's label is read off the building's own
        /// <c>Data/Buildings</c> row (`Building.GetData()`), and that table only exists once the engine has loaded it -
        /// <c>buildingData = DataLoader.Buildings(content)</c>, Game1.cs:2874. Without it <c>GetData()</c> answers nothing and
        /// the row falls back to the type key, which is a label by accident rather than the row's own text; with it, the row
        /// is the installed one, markup and all.
        /// </summary>
        public void UseInstalledBuildingData()
        {
            string contentRoot = Path.Combine(DeclaredGamePath(), "Content");
            Directory.Exists(contentRoot).Should().BeTrue(
                $"not_measured: the installation this project built against ({DeclaredGamePath()}) has no Content directory, "
                + "so no Data/Buildings row could be read");
            this.content = new LocalizedContentManager(new NoServices(), contentRoot);
            Game1.content = this.content;
            Game1.buildingData = DataLoader.Buildings(Game1.content);
        }

        private static string DeclaredGamePath()
        {
            string? declared = typeof(FarmWorld).Assembly
                .GetCustomAttributes<AssemblyMetadataAttribute>()
                .FirstOrDefault(attribute => string.Equals(attribute.Key, GamePathMetadataKey, StringComparison.Ordinal))
                ?.Value;
            declared.Should().NotBeNullOrWhiteSpace(
                $"the test project must declare {GamePathMetadataKey} metadata - the fixture reads the installed "
                + "Data/Buildings rows and cannot invent a path to them");
            return declared!;
        }

        /// <summary>The content manager's service provider. `Data/Buildings` is a data asset, so nothing here serves a
        /// graphics device; the engine's own loader reads the table through this shape.</summary>
        private sealed class NoServices : IServiceProvider
        {
            public object? GetService(Type serviceType) => null;
        }

        /// <summary>Restore what the world wrote, then close the content manager it opened - the statics go back first so
        /// nothing is left pointing at a disposed reader.</summary>
        public void Dispose()
        {
            Game1.timeOfDay = this.timeOfDayBefore;
            HeadlessGameWorld.RestoreStatics(this.statics);
            this.content?.Dispose();
        }
    }
}
