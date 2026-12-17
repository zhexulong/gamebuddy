using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using FluentAssertions;
using Microsoft.Xna.Framework;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class PairedCompanionSpatialSetupTests
{
    [Fact]
    public void PlacementRecordCarriesSpatialAnchorsOnlyWhenPresentAndReadsThemBack()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        string directory = Path.Combine(Path.GetTempPath(), "gb-spatial-record-" + Guid.NewGuid().ToString("N"));
        string recordsPath = Path.Combine(directory, "records.jsonl");
        try
        {
            FixtureRecordStream.PlacementAnchors anchors = new(
                Crop: new FixtureRecordStream.PlacementSubject(new Vector2(40, 18), "(O)400", "Strawberry", string.Empty),
                Chest: new FixtureRecordStream.PlacementSubject(new Vector2(35, 15), "(O)388", "Wood", "chest_35_15"),
                SeparationMinimum: 8,
                SeparationMaximum: 24,
                BlueChest: new FixtureRecordStream.PlacementSubject(
                    new Vector2(33, 15), "(O)378", "Copper Ore", "chest_33_15", "119,191,255"),
                OtherChest: new FixtureRecordStream.PlacementSubject(
                    new Vector2(34, 15), "(O)388", "Wood", "chest_34_15", "255,0,0"),
                TextSign: new FixtureRecordStream.PlacementSubject(
                    new Vector2(35, 16), "TextSign", "蓝莓区", string.Empty),
                SpatialTarget: new FixtureRecordStream.PlacementSubject(
                    new Vector2(36, 16), "(O)2", "Stone", string.Empty),
                AwayTile: new Vector2(44, 23));

            Dictionary<string, object?> spatialDocument = FixtureRecordStream.PlacementRecordDocument(
                "published", "paired_companion_placement_published", "Farm", new Vector2(32, 16), new Vector2(32, 16), "gen-spatial", anchors);
            spatialDocument.Should().ContainKeys(
                "blueChestX", "blueChestY", "blueChestId", "blueChestItem", "blueChestItemName", "blueChestColor",
                "otherChestX", "otherChestY", "otherChestId", "otherChestItem", "otherChestItemName", "otherChestColor",
                "signX", "signY", "signLabel",
                "spatialTargetX", "spatialTargetY", "spatialTargetItem", "spatialTargetItemName",
                "awayX", "awayY");
            spatialDocument["blueChestColor"].Should().Be("119,191,255");
            spatialDocument["otherChestColor"].Should().Be("255,0,0");
            spatialDocument["signLabel"].Should().Be("蓝莓区");

            FixtureRecordStream.PlacementAnchors legacyAnchors = anchors with
            {
                BlueChest = null,
                OtherChest = null,
                TextSign = null,
                SpatialTarget = null,
                AwayTile = null,
            };
            Dictionary<string, object?> legacyDocument = FixtureRecordStream.PlacementRecordDocument(
                "published", "paired_companion_placement_published", "Farm", new Vector2(32, 16), new Vector2(32, 16), "gen-legacy", legacyAnchors);
            legacyDocument.Keys.Should().NotContain(key => key.StartsWith("blueChest", StringComparison.Ordinal)
                || key.StartsWith("otherChest", StringComparison.Ordinal)
                || key.StartsWith("sign", StringComparison.Ordinal)
                || key.StartsWith("spatialTarget", StringComparison.Ordinal)
                || key.StartsWith("away", StringComparison.Ordinal));

            Dictionary<string, object?> incompleteDocument = FixtureRecordStream.PlacementRecordDocument(
                "published", "paired_companion_placement_published", "Farm", new Vector2(32, 16), new Vector2(32, 16), "gen-incomplete", anchors);
            incompleteDocument.Remove("signLabel");
            incompleteDocument.Remove("awayY");
            incompleteDocument["blueChestColor"] = "119,191";

            FixtureRecordStream.TryAppendRecord(recordsPath, spatialDocument).Should().BeTrue();
            FixtureRecordStream.TryAppendRecord(recordsPath, legacyDocument).Should().BeTrue();
            FixtureRecordStream.TryAppendRecord(recordsPath, incompleteDocument).Should().BeTrue();

            IReadOnlyList<FixtureRecordStream.PlacementRecord> records = FixtureRecordStream.ReadPlacementRecords(recordsPath);
            records.Should().HaveCount(3);

            FixtureRecordStream.PlacementAnchors? readSpatial = records[0].Anchors;
            readSpatial.Should().NotBeNull();
            readSpatial!.BlueChest.Should().Be(anchors.BlueChest);
            readSpatial.OtherChest.Should().Be(anchors.OtherChest);
            readSpatial.TextSign.Should().Be(anchors.TextSign);
            readSpatial.SpatialTarget.Should().Be(anchors.SpatialTarget);
            readSpatial.AwayTile.Should().Be(anchors.AwayTile);

            FixtureRecordStream.PlacementAnchors? readLegacy = records[1].Anchors;
            readLegacy.Should().NotBeNull();
            readLegacy!.BlueChest.Should().BeNull();
            readLegacy.OtherChest.Should().BeNull();
            readLegacy.TextSign.Should().BeNull();
            readLegacy.SpatialTarget.Should().BeNull();
            readLegacy.AwayTile.Should().BeNull();

            FixtureRecordStream.PlacementAnchors? readIncomplete = records[2].Anchors;
            readIncomplete.Should().NotBeNull();
            readIncomplete!.BlueChest.Should().BeNull("an invalid colour leaves the blue chest anchor unassembled");
            readIncomplete.OtherChest.Should().Be(anchors.OtherChest, "the other chest's own fields are complete");
            readIncomplete.TextSign.Should().BeNull("a missing label is never invented");
            readIncomplete.SpatialTarget.Should().Be(anchors.SpatialTarget);
            readIncomplete.AwayTile.Should().BeNull("a missing away coordinate is never invented");
        }
        finally
        {
            if (Directory.Exists(directory))
                Directory.Delete(directory, recursive: true);
        }
    }

    [Fact]
    public void EnsurePropsPlacesColoredChestsSignStoneAndAwayTileWithinDiscoveryRadius()
    {
        using CropDataRestore cropData = new();
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        TargetFamilyCompletenessTests.TargetFamilyWorld world = harness.World;
        for (int y = 0; y < 16; y++)
        {
            for (int x = 0; x < 16; x++)
                world.MakeDiggable(x, y);
        }
        Vector2 existingChestTile = new(7, 8);
        world.PlaceOrdinaryChest(x: 7, y: 8, items: Array.Empty<TargetFamilyCompletenessTests.ChestItem>());
        Vector2 cropTile = new(5, 8);
        Vector2 companionTile = new(8, 8);

        PairedCompanionSpatialAnchors spatial = PairedCompanionSpatialSetup.EnsureProps(world.Farm, cropTile, companionTile);

        int radius = ExecutionManager.TargetDiscoveryRadius;
        Vector2[] propTiles = { spatial.BlueChest.Tile, spatial.OtherChest.Tile, spatial.TextSign.Tile, spatial.SpatialTarget.Tile };
        propTiles.Should().OnlyHaveUniqueItems();
        propTiles.Should().OnlyContain(tile => Chebyshev(tile, companionTile) <= radius);
        propTiles.Should().NotContain(existingChestTile, "the existing chest is never overwritten");
        propTiles.Should().NotContain(cropTile);
        propTiles.Should().NotContain(companionTile);

        StardewValley.Objects.Chest blueChest = (StardewValley.Objects.Chest)world.Farm.objects[spatial.BlueChest.Tile];
        blueChest.playerChest.Value.Should().BeTrue();
        blueChest.SpecialChestType.Should().Be(StardewValley.Objects.Chest.SpecialChestTypes.None);
        ExecutionManager.DescribeChestColor(blueChest).Should().Be("119,191,255");
        blueChest.GetItemsForPlayer().OfType<Item>().Should().ContainSingle()
            .Which.QualifiedItemId.Should().Be("(O)378");
        spatial.BlueChest.ItemId.Should().Be("(O)378");
        spatial.BlueChest.Color.Should().Be("119,191,255");
        spatial.BlueChest.Address.Should().Be(ExecutionManager.BuildContainerTargetId(
            world.Farm, (int)spatial.BlueChest.Tile.X, (int)spatial.BlueChest.Tile.Y, blueChest, isFridge: false));

        StardewValley.Objects.Chest otherChest = (StardewValley.Objects.Chest)world.Farm.objects[spatial.OtherChest.Tile];
        otherChest.playerChest.Value.Should().BeTrue();
        otherChest.SpecialChestType.Should().Be(StardewValley.Objects.Chest.SpecialChestTypes.None);
        ExecutionManager.DescribeChestColor(otherChest).Should().Be("255,0,0");
        otherChest.GetItemsForPlayer().OfType<Item>().Should().ContainSingle()
            .Which.QualifiedItemId.Should().Be("(O)388");
        spatial.OtherChest.ItemId.Should().Be("(O)388");
        spatial.OtherChest.Color.Should().Be("255,0,0");
        spatial.OtherChest.Address.Should().Be(ExecutionManager.BuildContainerTargetId(
            world.Farm, (int)spatial.OtherChest.Tile.X, (int)spatial.OtherChest.Tile.Y, otherChest, isFridge: false));

        StardewValley.Object sign = world.Farm.objects[spatial.TextSign.Tile];
        sign.IsTextSign().Should().BeTrue();
        sign.SignText.Should().Be("蓝莓区");
        spatial.TextSign.ItemId.Should().Be("TextSign");
        spatial.TextSign.DisplayName.Should().Be("蓝莓区");

        StardewValley.Object target = world.Farm.objects[spatial.SpatialTarget.Tile];
        target.QualifiedItemId.Should().Be("(O)2");
        target.IsBreakableStone().Should().BeTrue();
        target.MinutesUntilReady.Should().Be(1);
        spatial.SpatialTarget.ItemId.Should().Be("(O)2");
        int cardinalDistance = (int)(Math.Abs(spatial.SpatialTarget.Tile.X - spatial.TextSign.Tile.X)
            + Math.Abs(spatial.SpatialTarget.Tile.Y - spatial.TextSign.Tile.Y));
        cardinalDistance.Should().Be(1, "the stone stands on a free tile cardinally adjacent to the sign when one exists");
        Vector2[] targetNeighbors =
        {
            spatial.SpatialTarget.Tile + new Vector2(0f, -1f),
            spatial.SpatialTarget.Tile + new Vector2(1f, 0f),
            spatial.SpatialTarget.Tile + new Vector2(0f, 1f),
            spatial.SpatialTarget.Tile + new Vector2(-1f, 0f),
        };
        targetNeighbors.Any(neighbor => StardewBodyController.IsStandableTile(world.Farm, world.Actor, neighbor)).Should().BeTrue(
            "the spatial target has a standable cardinal neighbour");

        Chebyshev(spatial.AwayTile, spatial.SpatialTarget.Tile).Should().Be(8);
        world.Farm.objects.ContainsKey(spatial.AwayTile).Should().BeFalse();
        world.Farm.terrainFeatures.ContainsKey(spatial.AwayTile).Should().BeFalse();
        ExecutionManager.IsTillableTile(world.Farm, (int)spatial.AwayTile.X, (int)spatial.AwayTile.Y).Should().BeTrue();
        StardewBodyController.IsStandableTile(world.Farm, world.Actor, spatial.AwayTile).Should().BeTrue();
    }

    private static int Chebyshev(Vector2 left, Vector2 right) =>
        Math.Max((int)Math.Abs(left.X - right.X), (int)Math.Abs(left.Y - right.Y));

    private sealed class CropDataRestore : IDisposable
    {
        private static readonly System.Reflection.FieldInfo CropDataField = typeof(Game1).GetField(
            "cropData",
            System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static)!;

        private readonly object? previous = CropDataField.GetValue(null);

        public void Dispose() => CropDataField.SetValue(null, this.previous);
    }
}
