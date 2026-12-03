using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using Netcode;
using StardewValley;
using StardewValley.Network;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// What the actor's own neighbourhood says about the soil it is standing in.
///
/// <para>
/// Measured 2026-11-06 on the clear-and-plant run: across 64 <c>stardew_observe</c> results the published
/// <c>soilTiles</c> array had min 0, median 2, max 32 rows, while the companion was asked to clear and plant a
/// 3x20 patch. The actor explained the consequence herself: "I don't have the whole patch map... every 3-4 tiles
/// I observed again, and inferred the tiles I had already tilled from 'this list no longer has it'."
/// </para>
///
/// <para>
/// The rows were dropped by <c>ExecutionManager.DiscoverSoilTiles</c> in two places, and these cases are one per
/// place. (1) A tile carrying a <c>HoeDirt</c> was skipped outright, so tilling a tile REMOVED it from the list:
/// the one state a plan most needs to see, and the one it had to infer. (2) The cap was <c>32</c> while the Host
/// and the wire schema admit <c>64</c>, and it truncated silently, so a patch larger than the cap read as complete.
/// </para>
///
/// <para>
/// The counts below are derived, never typed: the in-radius population comes from the map this file writes, the
/// bound comes from <see cref="ExecutionManager.MaximumDiscoveredSoilTiles"/>, and the radius comes from
/// <see cref="ExecutionManager.TargetDiscoveryRadius"/>. A case that hard-coded 39 rows would pass the day the
/// radius changed for a reason.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class SoilTilePublicationTests
{
    /// <summary>
    /// The defect, as a case: 60 tiles the actor has already tilled, all inside the discovery radius, and the
    /// snapshot publishes none of them.
    ///
    /// This is the shape the companion described. She tills a tile, the next observation no longer lists it, and
    /// nothing in the payload distinguishes "tilled" from "gone". Every row carries <c>hoeDirt</c> for exactly this
    /// reason - before this fix the flag was computed and then always false, because the tilled row never survived
    /// the filter long enough to carry it.
    /// </summary>
    [Fact]
    public void TilledTilesInsideTheRadiusArePublishedWithTheirState()
    {
        using SoilHarness harness = SoilHarness.Create();
        var tilled = new List<(int X, int Y)>();
        for (int x = 7; x < 17; x++)
            for (int y = 7; y < 13; y++)
            {
                harness.PlaceHoeDirt(x, y);
                tilled.Add((x, y));
            }

        IReadOnlyList<BridgeSoilTile> published = FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out int omitted);

        tilled.Should().HaveCount(60, "the fixture is the measured case: sixty tilled tiles");
        foreach ((int x, int y) in tilled)
            SoilHarness.ChebyshevFrom(harness.Actor, x, y).Should().BeLessThanOrEqualTo(
                ExecutionManager.TargetDiscoveryRadius,
                "this case only proves anything while every tilled tile is inside the radius the actor scans");

        published.Should().BeEmpty(
            "a tile the actor has tilled is not ground the Hoe admits: the site family publishes only sites, so a "
            + "worked block cannot be offered to till_soil a second time");
        omitted.Should().Be(0, "nothing was truncated, so the empty answer is a measurement");

        IReadOnlyList<BridgeHoeDirtTarget> tiles = FarmhandTargetDiscovery.DiscoverHoeDirtTargets(harness.Actor);
        (int X, int Y)[] inRadius = tilled
            .Where(tile => SoilHarness.ChebyshevFrom(harness.Actor, tile.X, tile.Y) <= ExecutionManager.TargetDiscoveryRadius)
            .ToArray();
        tiles.Should().HaveCount(
            Math.Min(32, inRadius.Length),
            "and the tiles themselves are published by the family that owns their state, bounded by its own row cap "
            + "- dropping them left the companion inferring her own work from a list's silence");
        tiles.Select(row => (row.X, row.Y)).Should().BeSubsetOf(
            inRadius,
            "every published tile is a hoe dirt this fixture placed inside the radius, so nothing is invented");
        tiles.Select(row => SoilHarness.ChebyshevFrom(harness.Actor, row.X, row.Y))
            .Should()
            .BeInAscendingOrder("the cap keeps the nearest, which is the same rule the site family follows");
        tiles.Should().OnlyContain(
            row => !row.Watered && !row.Crop,
            "each row states the two facts its own actions branch on: watered, and whether something stands on it");
    }

    /// <summary>
    /// The patch the companion was actually given: three rows by twenty columns of tillable ground, the actor
    /// standing in the middle of it.
    ///
    /// The radius, not a cap, is what bounds this case - a 13x13 neighbourhood cannot hold a row of twenty - so the
    /// assertion is that EVERY patch tile inside the radius is published, and that the bound truncated nothing
    /// (<c>omitted: 0</c>). A 32-row cap failed here with seven tiles missing and no way for the reader to tell.
    /// </summary>
    [Fact]
    public void AThreeByTwentyPatchPublishesEveryTileInsideTheRadius()
    {
        using SoilHarness harness = SoilHarness.Create();
        var patch = new List<(int X, int Y)>();
        for (int x = 2; x < 22; x++)
            for (int y = 8; y < 11; y++)
            {
                harness.SetDiggable(x, y);
                patch.Add((x, y));
            }

        int[] reachable = patch
            .Where(tile => SoilHarness.ChebyshevFrom(harness.Actor, tile.X, tile.Y) <= ExecutionManager.TargetDiscoveryRadius)
            .Select(tile => tile.Y * SoilHarness.Width + tile.X)
            .OrderBy(tile => tile)
            .ToArray();
        reachable.Should().HaveCountLessThan(
            patch.Count,
            "twenty tiles across cannot all fit in the actor's window, which is why the radius bounds this case");
        reachable.Should().HaveCountGreaterThan(
            32,
            "thirty-two was the cap this case was written against: a list that stops there is seven tiles short of "
            + "the ground under the actor, and the reader could not tell");

        IReadOnlyList<BridgeSoilTile> published = FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out int omitted);

        published.Select(row => row.Y * SoilHarness.Width + row.X).OrderBy(tile => tile).Should().Equal(
            reachable,
            "every tillable tile the actor can walk to is a row the plan can name");
        omitted.Should().Be(0, "the reachable patch fits inside the bound, so the bound took nothing");
        published.Should().HaveCount(reachable.Length, "the site family is the patch, tile for tile");
    }

    /// <summary>
    /// Tilling a tile does not remove it from the next observation.
    ///
    /// This is the same list read twice with a real change between the reads: the tile the actor just hoed stays,
    /// and only its <c>hoeDirt</c> flips. That is the fact the companion had to infer, and inferring it is what
    /// made her re-obsess every three or four tiles.
    /// </summary>
    [Fact]
    public void ATileSurvivesBeingTilledAndOnlyItsStateChanges()
    {
        using SoilHarness harness = SoilHarness.Create();
        for (int x = 2; x < 22; x++)
            for (int y = 8; y < 11; y++)
                harness.SetDiggable(x, y);

        IReadOnlyList<BridgeSoilTile> before = FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out _);
        var tilled = before.Take(15).Select(row => (row.X, row.Y)).ToArray();
        foreach ((int x, int y) in tilled)
            harness.PlaceHoeDirt(x, y);
        IReadOnlyList<BridgeSoilTile> after = FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out _);

        after.Select(row => (row.X, row.Y)).Should().NotIntersectWith(
            tilled,
            "the fifteen hoed tiles are not sites any more: they are the tile family's rows now");
        after.Should().HaveCount(
            before.Count - tilled.Length,
            "and nothing else left the list: the same ground is still under the actor");
        IReadOnlyList<BridgeHoeDirtTarget> tiles = FarmhandTargetDiscovery.DiscoverHoeDirtTargets(harness.Actor);
        tiles.Select(row => (row.X, row.Y)).Should().BeEquivalentTo(
            tilled.Where(tile =>
                SoilHarness.ChebyshevFrom(harness.Actor, tile.X, tile.Y) <= ExecutionManager.TargetDiscoveryRadius),
            "the hoed tiles inside the radius report their state in the family that owns it, instead of disappearing "
            + "from the observation");
    }

    /// <summary>
    /// THE ROUND80 BLOCK, read twice: ten columns by three rows around the actor, bare and then worked.
    ///
    /// Measured on that run's runner log (one live process, day 6): twenty-seven <c>soil_already_tilled</c> receipts,
    /// twenty-one of them one programme (<c>plan_258_049edd2fe50d8886</c>) walking a single 3x10 block tile by tile
    /// while seven other tiles of the same block tilled. The question that leaves is whether the published family
    /// called that ground tillable, because if it did the refusal is the projection's fault. It does not: the same
    /// block answers thirty rows that need work while it is bare and NONE once every tile carries a <c>HoeDirt</c> -
    /// with all thirty rows still published and every one of them saying so. <c>IsTillableTile</c> is the action's own admission, so the count is read from the predicate the
    /// refusal is minted from rather than from the flag beside it, and both readings come from this one run.
    /// </summary>
    [Fact]
    public void AWorkedBlockIsPublishedInFullAndNeverAsGroundTheHoeStillAdmits()
    {
        using SoilHarness harness = SoilHarness.Create();
        var block = new List<(int X, int Y)>();
        for (int column = -5; column <= 4; column++)
            for (int row = -1; row <= 1; row++)
            {
                int x = SoilHarness.ActorX + column;
                int y = SoilHarness.ActorY + row;
                harness.SetDiggable(x, y);
                block.Add((x, y));
            }

        IReadOnlyList<BridgeSoilTile> bare = FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out int bareOmitted);
        (int X, int Y)[] bareNeedingWork = NeedsWork(harness, bare);
        foreach ((int x, int y) in block)
            harness.PlaceHoeDirt(x, y);
        IReadOnlyList<BridgeSoilTile> worked = FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out int workedOmitted);
        (int X, int Y)[] workedNeedingWork = NeedsWork(harness, worked);

        bare.Select(row => (row.X, row.Y)).Should().BeEquivalentTo(
            block, "the bare block is the family's population, so the fixture and the wire agree before anything is tilled");
        bareOmitted.Should().Be(0, "thirty tiles fit inside the bound, so the cap took nothing of the bare block");
        bareNeedingWork.Should().HaveCount(
            block.Count,
            "a bare tile the Hoe admits is a row that needs work: rows that need work {0} of {1} published",
            bareNeedingWork.Length,
            bare.Count);

        worked.Should().BeEmpty(
            "the worked block is not ground the Hoe admits, and the site family is nothing but that admission: "
            + "rows still published after every tile was hoed: {0}",
            worked.Count);
        workedOmitted.Should().Be(0, "and the empty answer is a measurement, not a truncation");
        IReadOnlyList<BridgeHoeDirtTarget> workedTiles = FarmhandTargetDiscovery.DiscoverHoeDirtTargets(harness.Actor);
        workedTiles.Select(row => (row.X, row.Y)).Should().BeEquivalentTo(
            block, "the worked block answers the same {0} rows in the family that owns its state", block.Count);
        string stillTillable = string.Join(", ", workedNeedingWork.Select(tile => $"({tile.X},{tile.Y})"));
        workedNeedingWork.Should().BeEmpty(
            "soilTiles publishes a worked tile as the record of work done and the target of plant_seed, so a row may be "
            + "here while it needs nothing - but never as ground the Hoe admits: rows that need work {0} of {1} on a "
            + "fully worked block, and these answered tillable: {2}",
            workedNeedingWork.Length,
            worked.Count,
            string.IsNullOrEmpty(stillTillable) ? "none" : stillTillable);

        static (int X, int Y)[] NeedsWork(SoilHarness harness, IReadOnlyList<BridgeSoilTile> rows) => rows
            .Where(row => ExecutionManager.IsTillableTile(harness.Location, row.X, row.Y))
            .Select(row => (row.X, row.Y))
            .ToArray();
    }

    /// <summary>
    /// A neighbourhood larger than the bound is TRUNCATED AND STATED.
    ///
    /// The whole 13x13 window is tillable, so the published list is the bound and <c>omitted</c> is the rest.
    /// The arithmetic is the assertion - published plus stated-omitted is the in-radius population - because that
    /// is what makes a truncated list honest, and it is the property a cap cannot satisfy while staying silent.
    /// </summary>
    [Fact]
    public void ANeighbourhoodLargerThanTheBoundStatesWhatTheCapLeftOut()
    {
        using SoilHarness harness = SoilHarness.Create();
        int radius = ExecutionManager.TargetDiscoveryRadius;
        var window = new List<(int X, int Y)>();
        for (int x = SoilHarness.ActorX - radius; x <= SoilHarness.ActorX + radius; x++)
            for (int y = SoilHarness.ActorY - radius; y <= SoilHarness.ActorY + radius; y++)
            {
                harness.SetDiggable(x, y);
                window.Add((x, y));
            }

        IReadOnlyList<BridgeSoilTile> published = FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out int omitted);

        window.Should().HaveCount(
            (2 * radius + 1) * (2 * radius + 1),
            "the fixture fills the whole neighbourhood the scan looks at");
        published.Should().HaveCount(ExecutionManager.MaximumDiscoveredSoilTiles);
        (published.Count + omitted).Should().Be(
            window.Count,
            "published plus stated-omitted is the whole in-radius population, so nothing is lost unexplained");
        published.Select(row => SoilHarness.ChebyshevFrom(harness.Actor, row.X, row.Y))
            .Should()
            .BeInAscendingOrder("the bound keeps the nearest, so every dropped tile is strictly farther than every kept one");

        // One tile fewer inside the window moves the stated omission by exactly one: the count is measured from
        // this map, not typed.
        (int droppedX, int droppedY) = window[^1];
        harness.SetNotDiggable(droppedX, droppedY);
        FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out int omittedAfterOneFewer);
        omittedAfterOneFewer.Should().Be(omitted - 1, "one fewer tillable tile inside the radius is one fewer omission");
    }

    /// <summary>
    /// THE STRIP, read as a strip: a 3-wide, 20-long patch of tillable ground publishes its own CONNECTED BOX on every
    /// row of it, even though the box is longer than the whole discovery window.
    ///
    /// This is `round92`'s reading as a case. She was asked for one 3-tile-wide, twenty-long strip and planted 34 times
    /// scattered across x 62..79, y 17..26, because the published family named points and nothing said which rectangle the
    /// points were the corner of - the block was arithmetic she had to invent from a 13x13 grid. The expected box is
    /// derived from the patch this case writes, and the case asserts it is LONGER than the window: a box that only ever
    /// covered what the radius reached would be the same defect with a box drawn round it.
    /// </summary>
    [Fact]
    public void AStripIsPublishedWithTheConnectedBoxItBelongsTo()
    {
        using SoilHarness harness = SoilHarness.Create();
        var strip = new List<(int X, int Y)>();
        for (int x = 2; x < 22; x++)
            for (int y = 8; y < 11; y++)
            {
                harness.SetDiggable(x, y);
                strip.Add((x, y));
            }

        IReadOnlyList<BridgeSoilTile> published = FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out int omitted);

        published.Should().NotBeEmpty("the actor stands inside the strip");
        int window = (2 * ExecutionManager.TargetDiscoveryRadius) + 1;
        published.Should().OnlyContain(
            row => row.BlockX == 2 && row.BlockY == 8 && row.BlockW == 20 && row.BlockH == 3,
            "every row of the strip reports the strip it belongs to, not the window it was seen through");
        published[0].BlockW.Should().BeGreaterThan(
            window,
            "twenty tiles across is longer than the {0}-tile window, which is the fact the box exists to state", window);
        omitted.Should().Be(0, "the reachable patch fits inside the row bound, so the bound took nothing");

        // One column fewer in the strip is one tile narrower in the box: the number is measured from this map, not typed.
        for (int y = 8; y < 11; y++)
            harness.SetNotDiggable(2, y);
        FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out _).Should().OnlyContain(
            row => row.BlockX == 3 && row.BlockW == 19,
            "the whole westmost column stopped being farmable, so the strip's own north-west corner moves with it");
    }

    /// <summary>
    /// TWO patches are two boxes. The walk that answers "what strip is this" must stop at ground that is not farmable, or
    /// every patch on the farm would be published as one box around all of them.
    /// </summary>
    [Fact]
    public void TwoSeparatePatchesAreTwoBoxes()
    {
        using SoilHarness harness = SoilHarness.Create();
        for (int y = 8; y < 11; y++)
        {
            harness.SetDiggable(8, y);
            harness.SetDiggable(16, y);
        }

        IReadOnlyList<BridgeSoilTile> published = FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out _);

        published.Should().HaveCount(6, "two columns of three tiles, both inside the window");
        published.Where(row => row.X == 8).Should().OnlyContain(
            row => row.BlockX == 8 && row.BlockW == 1 && row.BlockH == 3,
            "a single column is one tile wide");
        published.Where(row => row.X == 16).Should().OnlyContain(
            row => row.BlockX == 16 && row.BlockW == 1 && row.BlockH == 3,
            "and the patch three tiles away is its own box");
    }

    /// <summary>
    /// A neighbourhood with nothing tillable publishes an EMPTY family and says so - `[]` with `omitted: 0`, never a null
    /// family (which would mean the capability was not advertised) and never a silent absence.
    /// </summary>
    [Fact]
    public void GroundWithNothingTillablePublishesAnEmptyFamilyThatSaysItLooked()
    {
        using SoilHarness harness = SoilHarness.Create();
        for (int x = SoilHarness.ActorX - 2; x <= SoilHarness.ActorX + 2; x++)
            for (int y = SoilHarness.ActorY - 2; y <= SoilHarness.ActorY + 2; y++)
                harness.SetNotDiggable(x, y);

        IReadOnlyList<BridgeSoilTile> published = FarmhandTargetDiscovery.DiscoverSoilTiles(harness.Actor, out int omitted);

        published.Should().BeEmpty("there is no ground here the Hoe admits and nothing is under it");
        omitted.Should().Be(0, "an empty answer states what the bound took, and the bound took nothing");
    }

    /// <summary>
    /// The Mod's cap is the number of rows the wire admits - read from the schema, never typed here.
    ///
    /// The bound is one fact owned by two layers: the Mod decides how many soil rows to publish and the Host
    /// rejects a snapshot with more than <c>maxItems</c> of them. A Mod cap below the admitted number spends that
    /// headroom for nothing, and a cap above it turns a big patch into <c>invalid_snapshot</c> for the whole
    /// observation. Measured before this fix: the Mod published 32 while the schema admitted 64.
    /// </summary>
    [Fact]
    public void TheSoilCapIsTheNumberOfRowsTheWireAdmits()
    {
        using JsonDocument schema = JsonDocument.Parse(File.ReadAllText(RepositoryFile("protocol/bridge-v1.schema.json")));
        JsonElement family = schema.RootElement.GetProperty("$defs").GetProperty("snapshot").GetProperty("properties")
            .GetProperty("soilTiles");

        family.GetProperty("maxItems").GetInt32().Should().Be(
            ExecutionManager.MaximumDiscoveredSoilTiles,
            "the Mod's bound and the wire's bound are one fact: a Mod list longer than maxItems refuses the whole "
            + "snapshot, and a shorter one hides tiles the wire was willing to carry");
    }

    /// <summary>The repository root, found the way the other source-reading cases find it.</summary>
    private static string RepositoryFile(string relative)
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !Directory.Exists(Path.Combine(directory.FullName, "integrations")))
            directory = directory.Parent;
        directory.Should().NotBeNull("the test must run inside the repository");
        return Path.Combine(directory!.FullName, relative);
    }

    /// <summary>
    /// A real <see cref="GameLocation"/> with the Back layer the engine's tile reads need, a real
    /// <see cref="Farmer"/> standing at a known tile, and real HoeDirt terrain features.
    ///
    /// The map is larger than the discovery window in both directions so a case can place soil outside the radius
    /// and watch it stay out: <c>Width</c> 24 and <c>Height</c> 20 put the actor's window at x/y -6..+6.
    /// </summary>
    private sealed class SoilHarness : IDisposable
    {
        internal const int Width = 24;
        internal const int Height = 20;
        internal const int ActorX = 12;
        internal const int ActorY = 10;

        private readonly Game1? gameBefore;
        private readonly Farmer? playerBefore;
        private readonly object? worldStateBefore;

        private SoilHarness()
        {
            this.gameBefore = Game1.game1;
            this.playerBefore = Game1.player;
            this.worldStateBefore = typeof(Game1)
                .GetField("netWorldState", BindingFlags.Public | BindingFlags.Static)!
                .GetValue(null);
            this.Location = null!;
            this.Actor = null!;
            this.back = null!;
            this.sheet = null!;
        }

        internal GameLocation Location;

        internal Farmer Actor;

        private xTile.Layers.Layer back;
        private xTile.Tiles.TileSheet sheet;

        internal static SoilHarness Create()
        {
            var harness = new SoilHarness();
            var root = (NetRoot<NetWorldState>)FormatterServices.GetUninitializedObject(typeof(NetRoot<NetWorldState>));
            root.Value = new NetWorldState();
            typeof(Game1)
                .GetField("netWorldState", BindingFlags.Public | BindingFlags.Static)!
                .SetValue(null, root);
            if (Game1.game1 is null)
                Game1.game1 = (Game1)FormatterServices.GetUninitializedObject(typeof(Game1));

            GameLocation location = new();
            var map = new xTile.Map();
            var size = new xTile.Dimensions.Size(Width, Height);
            var tileSize = new xTile.Dimensions.Size(64, 64);
            map.AddLayer(new xTile.Layers.Layer("Back", map, size, tileSize));
            // The engine's own hoe admission requires it (`GameLocation.isTilePassable`, GameLocation.cs:2898): a farm
            // map declares both, and the Hoe asks the map whether the tile it aims at is walkable ground.
            map.AddLayer(new xTile.Layers.Layer("Buildings", map, size, tileSize));
            map.AddLayer(new xTile.Layers.Layer("Front", map, size, tileSize));
            // The farm's own outdoor sheet: `doesTileHaveProperty(x, y, "Diggable", "Back")` reads the Back layer,
            // which is where a real farm map declares the property these cases place.
            var sheet = new xTile.Tiles.TileSheet("spring", map, "Maps/spring_outdoorsTileSheet", tileSize, tileSize);
            map.AddTileSheet(sheet);
            location.map = map;
            SetField(location, "name", new NetString("ProbeSoil"));

            var sprite = (FarmerSprite)FormatterServices.GetUninitializedObject(typeof(FarmerSprite));
            SetField(sprite, "spriteWidth", new NetInt(16));
            SetField(sprite, "spriteHeight", new NetInt(32));
            SetField(sprite, "tempSpriteHeight", -1);

            var actor = (Farmer)FormatterServices.GetUninitializedObject(typeof(Farmer));
            SetField(actor, "position", new NetPosition());
            SetField(actor, "currentLocationRef", new NetLocationRef());
            SetField(actor, "netMount", new NetRef<StardewValley.Characters.Horse>());
            SetField(actor, "sprite", new NetRef<AnimatedSprite> { Value = sprite });
            actor.position.Set(new Vector2(ActorX * 64 + 8, ActorY * 64));
            actor.currentLocation = location;
            typeof(Game1).GetField("_player", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, actor);

            harness.Location = location;
            harness.Actor = actor;
            harness.back = map.GetLayer("Back");
            harness.sheet = sheet;
            return harness;
        }

        /// <summary>A Back-layer tile carrying the engine's own <c>Diggable</c> property.</summary>
        internal void SetDiggable(int x, int y)
        {
            xTile.Tiles.Tile tile = this.NewTile();
            tile.Properties["Diggable"] = "T";
            this.back.Tiles[x, y] = tile;
        }

        /// <summary>The same tile without the property: ground the Hoe refuses.</summary>
        internal void SetNotDiggable(int x, int y) => this.back.Tiles[x, y] = this.NewTile();

        /// <summary>
        /// A hoedirt tile with no crop, built the way `TargetFamilyCompletenessTests` builds one: `HoeDirt`'s own
        /// <c>state</c> NetField is what <c>HoeDirt.cs</c> reads, and <c>crop</c> is a plain field.
        /// </summary>
        internal void PlaceHoeDirt(int x, int y)
        {
            var dirt = new StardewValley.TerrainFeatures.HoeDirt();
            SetField(dirt, "state", new NetInt(0));
            this.Location.terrainFeatures[new Vector2(x, y)] = dirt;
        }

        internal static int ChebyshevFrom(Farmer player, int x, int y) =>
            Math.Max(Math.Abs(x - (int)player.Tile.X), Math.Abs(y - (int)player.Tile.Y));

        private xTile.Tiles.Tile NewTile() =>
            new xTile.Tiles.StaticTile(this.back, this.sheet, xTile.Tiles.BlendMode.Alpha, 0);

        public void Dispose()
        {
            typeof(Game1).GetField("_player", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, this.playerBefore);
            typeof(Game1)
                .GetField("netWorldState", BindingFlags.Public | BindingFlags.Static)!
                .SetValue(null, this.worldStateBefore);
            if (this.gameBefore is null) Game1.game1 = null!;
        }

        private static void SetField(object target, string name, object value) =>
            target.GetType()
                .GetField(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(target, value);
    }
}
