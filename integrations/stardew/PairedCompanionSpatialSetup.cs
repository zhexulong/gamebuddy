using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

/// <summary>
/// The paired companion world's spatial-reference props and anchors: the blue copper-ore chest, the other red chest,
/// the labelled text sign, the breakable stone target beside it, and the away tile eight tiles from that target.
/// </summary>
internal sealed record PairedCompanionSpatialAnchors(
    FixtureRecordStream.PlacementSubject BlueChest,
    FixtureRecordStream.PlacementSubject OtherChest,
    FixtureRecordStream.PlacementSubject TextSign,
    FixtureRecordStream.PlacementSubject SpatialTarget,
    Vector2 AwayTile);

internal static class PairedCompanionSpatialSetup
{
    private const int BlueChestColorSelection = 2;
    private const int OtherChestColorSelection = 10;
    private const string BlueChestExpectedColor = "119,191,255";
    private const string OtherChestExpectedColor = "255,0,0";
    private const int AwayTileChebyshevDistance = 8;

    internal static PairedCompanionSpatialAnchors EnsureProps(
        GameLocation farm,
        Vector2 cropTile,
        Vector2 companionTile)
    {
        int radius = ExecutionManager.TargetDiscoveryRadius;
        HashSet<Vector2> reserved = ReservedTiles(farm, cropTile, companionTile);

        Vector2 blueChestTile = RequireFreePropTile(
            farm,
            companionTile,
            reserved,
            radius,
            "fixture_native_paired_companion_blue_chest_tile_missing");
        (StardewValley.Objects.Chest blueChest, StardewValley.Object blueChestItem) = PlaceColoredChest(
            farm,
            blueChestTile,
            BlueChestColorSelection,
            BlueChestExpectedColor,
            ModEntry.PairedSpatialBlueChestItemId,
            "blue_chest");
        reserved.Add(blueChestTile);

        Vector2 otherChestTile = RequireFreePropTile(
            farm,
            companionTile,
            reserved,
            radius,
            "fixture_native_paired_companion_other_chest_tile_missing");
        (StardewValley.Objects.Chest otherChest, StardewValley.Object otherChestItem) = PlaceColoredChest(
            farm,
            otherChestTile,
            OtherChestColorSelection,
            OtherChestExpectedColor,
            ModEntry.PairedSpatialOtherChestItemId,
            "other_chest");
        reserved.Add(otherChestTile);

        Vector2 signTile = RequireFreePropTile(
            farm,
            companionTile,
            reserved,
            radius,
            "fixture_native_paired_companion_sign_tile_missing");
        StardewValley.Object textSign = PlaceTextSign(farm, signTile, ModEntry.PairedSpatialSignLabel);
        reserved.Add(signTile);
        HashSet<Vector2> protectedTiles = new() { cropTile, companionTile, blueChestTile, otherChestTile, signTile };
        ClearCompetingTargets(farm, signTile, protectedTiles);

        Vector2 targetTile = RequireSpatialTargetTile(farm, signTile, companionTile, reserved, radius);
        StardewValley.Object spatialTarget = PlaceSpatialTarget(farm, targetTile);
        reserved.Add(targetTile);

        foreach ((string name, Vector2 tile) in new[]
        {
            ("blue_chest", blueChestTile),
            ("other_chest", otherChestTile),
            ("sign", signTile),
            ("spatial_target", targetTile),
        })
        {
            RequireWithinDiscoveryRadius(name, tile, companionTile, radius);
        }

        Vector2 awayTile = RequireAwayTile(farm, targetTile, companionTile, reserved);
        return new PairedCompanionSpatialAnchors(
            new FixtureRecordStream.PlacementSubject(
                blueChestTile,
                blueChestItem.QualifiedItemId,
                blueChestItem.DisplayName,
                ExecutionManager.BuildContainerTargetId(
                    farm,
                    (int)blueChestTile.X,
                    (int)blueChestTile.Y,
                    blueChest,
                    isFridge: false),
                ExecutionManager.DescribeChestColor(blueChest)),
            new FixtureRecordStream.PlacementSubject(
                otherChestTile,
                otherChestItem.QualifiedItemId,
                otherChestItem.DisplayName,
                ExecutionManager.BuildContainerTargetId(
                    farm,
                    (int)otherChestTile.X,
                    (int)otherChestTile.Y,
                    otherChest,
                    isFridge: false),
                ExecutionManager.DescribeChestColor(otherChest)),
            new FixtureRecordStream.PlacementSubject(
                signTile,
                "TextSign",
                textSign.SignText,
                Address: string.Empty),
            new FixtureRecordStream.PlacementSubject(
                targetTile,
                spatialTarget.QualifiedItemId,
                spatialTarget.DisplayName,
                Address: string.Empty),
            awayTile);
    }

    private static HashSet<Vector2> ReservedTiles(GameLocation farm, Vector2 cropTile, Vector2 companionTile)
    {
        HashSet<Vector2> reserved = new() { cropTile, companionTile };
        foreach (KeyValuePair<Vector2, StardewValley.Object> pair in farm.objects.Pairs)
            reserved.Add(pair.Key);
        foreach (KeyValuePair<Vector2, StardewValley.TerrainFeatures.TerrainFeature> pair in farm.terrainFeatures.Pairs)
            reserved.Add(pair.Key);
        return reserved;
    }

    private static Vector2 RequireFreePropTile(
        GameLocation farm,
        Vector2 companionTile,
        HashSet<Vector2> reserved,
        int radius,
        string refusalCode)
    {
        Vector2? tile = CandidateTiles(companionTile, radius)
            .Where(candidate => !reserved.Contains(candidate) && IsFreeTile(farm, candidate))
            .OrderBy(candidate => ChebyshevDistance(candidate, companionTile))
            .ThenBy(candidate => candidate.X)
            .ThenBy(candidate => candidate.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (tile is not { } found)
        {
            throw new InvalidOperationException(
                $"{refusalCode}:companion={(int)companionTile.X},{(int)companionTile.Y};radius={radius};reserved={reserved.Count}");
        }
        return found;
    }

    private static Vector2 RequireSpatialTargetTile(
        GameLocation farm,
        Vector2 signTile,
        Vector2 companionTile,
        HashSet<Vector2> reserved,
        int radius)
    {
        Vector2[] adjacent =
        {
            signTile + new Vector2(0f, -1f),
            signTile + new Vector2(1f, 0f),
            signTile + new Vector2(0f, 1f),
            signTile + new Vector2(-1f, 0f),
        };
        Vector2? besideSign = adjacent
            .Where(tile => !reserved.Contains(tile)
                && ChebyshevDistance(tile, companionTile) <= radius
                && IsFreeTile(farm, tile)
                && HasStandableCardinalNeighbor(farm, tile))
            .OrderBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (besideSign is { } adjacentTile)
            return adjacentTile;
        Vector2? fallback = CandidateTiles(companionTile, radius)
            .Where(tile => !reserved.Contains(tile)
                && IsFreeTile(farm, tile)
                && HasStandableCardinalNeighbor(farm, tile))
            .OrderBy(tile => ChebyshevDistance(tile, companionTile))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (fallback is not { } targetTile)
        {
            throw new InvalidOperationException(
                $"fixture_native_paired_companion_spatial_target_tile_missing:companion={(int)companionTile.X},{(int)companionTile.Y};radius={radius}");
        }
        return targetTile;
    }

    private static void ClearCompetingTargets(GameLocation farm, Vector2 signTile, HashSet<Vector2> protectedTiles)
    {
        foreach (KeyValuePair<Vector2, StardewValley.Object> pair in farm.objects.Pairs.ToArray())
        {
            if (protectedTiles.Contains(pair.Key) || ChebyshevDistance(pair.Key, signTile) > 2)
                continue;
            StardewValley.Object candidate = pair.Value;
            if (candidate is null)
                continue;
            if (!(candidate.IsBreakableStone() || candidate.IsWeeds() || NativeItemPredicates.IsTwigLitter(candidate)))
                continue;
            farm.objects.Remove(pair.Key);
        }
    }

    private static bool ReachableFromTargetNeighbour(GameLocation farm, Vector2 spatialTarget, Vector2 tile)
    {
        Vector2[] neighbors =
        {
            spatialTarget + new Vector2(0f, -1f),
            spatialTarget + new Vector2(1f, 0f),
            spatialTarget + new Vector2(0f, 1f),
            spatialTarget + new Vector2(-1f, 0f),
        };
        Func<Point, bool> walkable = ModEntry.NativeLocalMultiDayWalkable(farm);
        Vector2[] standable = neighbors
            .Where(neighbor => farm.isTileOnMap(neighbor) && StardewBodyController.IsStandableTile(farm, Game1.player, neighbor))
            .ToArray();
        return standable.Length > 0
            && standable.All(neighbor => StardewBodyController.AssessReachability(
                new Point((int)neighbor.X, (int)neighbor.Y),
                new Point((int)tile.X, (int)tile.Y),
                walkable,
                maxVisited: 8000,
                findClosestReachable: true) is { TargetEnclosed: false });
    }

    private static Vector2 RequireAwayTile(
        GameLocation farm,
        Vector2 spatialTarget,
        Vector2 companionTile,
        HashSet<Vector2> reserved)
    {
        Vector2? away = Enumerable.Range(-AwayTileChebyshevDistance, AwayTileChebyshevDistance * 2 + 1)
            .SelectMany(offsetX => Enumerable.Range(-AwayTileChebyshevDistance, AwayTileChebyshevDistance * 2 + 1)
                .Select(offsetY => new Vector2(spatialTarget.X + offsetX, spatialTarget.Y + offsetY)))
            .Where(tile => ChebyshevDistance(tile, spatialTarget) == AwayTileChebyshevDistance
                && !reserved.Contains(tile)
                && IsFreeTile(farm, tile)
                && ReachableFromTargetNeighbour(farm, spatialTarget, tile))
            .OrderBy(tile => ChebyshevDistance(tile, companionTile))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (away is not { } awayTile)
        {
            throw new InvalidOperationException(
                $"fixture_native_paired_companion_away_tile_missing:target={(int)spatialTarget.X},{(int)spatialTarget.Y};distance={AwayTileChebyshevDistance}");
        }
        return awayTile;
    }

    private static IEnumerable<Vector2> CandidateTiles(Vector2 center, int radius) =>
        Enumerable.Range(-radius, radius * 2 + 1)
            .SelectMany(offsetX => Enumerable.Range(-radius, radius * 2 + 1)
                .Select(offsetY => new Vector2(center.X + offsetX, center.Y + offsetY)));

    private static bool IsFreeTile(GameLocation farm, Vector2 tile) =>
        farm.isTileOnMap(tile)
        && !farm.objects.ContainsKey(tile)
        && !farm.terrainFeatures.ContainsKey(tile)
        && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
        && FixtureGround.DescribePaving(farm, (int)tile.X, (int)tile.Y) is null
        && ExecutionManager.IsTillableTile(farm, (int)tile.X, (int)tile.Y)
        && StardewBodyController.IsStandableTile(farm, Game1.player, tile);

    private static bool HasStandableCardinalNeighbor(GameLocation farm, Vector2 tile) =>
        new[]
        {
            tile + new Vector2(0f, -1f),
            tile + new Vector2(1f, 0f),
            tile + new Vector2(0f, 1f),
            tile + new Vector2(-1f, 0f),
        }.Any(neighbor => farm.isTileOnMap(neighbor)
            && StardewBodyController.IsStandableTile(farm, Game1.player, neighbor));

    private static (StardewValley.Objects.Chest Chest, StardewValley.Object Item) PlaceColoredChest(
        GameLocation farm,
        Vector2 tile,
        int colorSelection,
        string expectedColor,
        string itemId,
        string anchorName)
    {
        Color paletteColor = DiscreteColorPicker.getColorFromSelection(colorSelection);
        string paletteText = ExecutionManager.FormatColor(paletteColor);
        if (!string.Equals(paletteText, expectedColor, StringComparison.Ordinal))
        {
            throw new InvalidOperationException(
                $"fixture_native_paired_companion_{anchorName}_palette_mismatch:selection={colorSelection};palette={paletteText};expected={expectedColor}");
        }
        StardewValley.Objects.Chest chest = new(playerChest: true, tile);
        chest.playerChoiceColor.Value = paletteColor;
        StardewValley.Object contained = ItemRegistry.Create<StardewValley.Object>(itemId, 1);
        if (chest.addItem(contained) is not null)
            throw new InvalidOperationException($"fixture_native_paired_companion_{anchorName}_fill_failed:item={contained.QualifiedItemId}");
        farm.objects.Add(tile, chest);
        if (!farm.objects.TryGetValue(tile, out StardewValley.Object? placed)
            || !ReferenceEquals(placed, chest)
            || !IsOrdinaryPlayerChest(chest)
            || chest.GetItemsForPlayer().Count(entry => entry is not null) != 1
            || !string.Equals(ExecutionManager.DescribeChestColor(chest), expectedColor, StringComparison.Ordinal))
        {
            throw new InvalidOperationException(
                $"fixture_native_paired_companion_{anchorName}_placement_failed:"
                + $"tile={(int)tile.X},{(int)tile.Y};item={contained.QualifiedItemId};"
                + $"expected_color={expectedColor};actual_color={ExecutionManager.DescribeChestColor(chest) ?? "none"}");
        }
        return (chest, contained);
    }

    private static bool IsOrdinaryPlayerChest(StardewValley.Objects.Chest chest) =>
        ExecutionManager.TryDescribeColorableChest(chest, out StardewValley.Objects.Chest? colorable)
        && ReferenceEquals(colorable, chest)
        && chest.SpecialChestType == StardewValley.Objects.Chest.SpecialChestTypes.None
        && chest.GlobalInventoryId is null;

    private static StardewValley.Object PlaceTextSign(GameLocation farm, Vector2 tile, string label)
    {
        StardewValley.Object sign = ItemRegistry.Create<StardewValley.Object>(ModEntry.PairedSpatialSignItemId, 1);
        sign.signText.Value = label;
        if (!sign.IsTextSign() || !string.Equals(sign.SignText, label, StringComparison.Ordinal))
            typeof(StardewValley.Object).GetProperty("SignText")!.SetValue(sign, label);
        farm.objects.Add(tile, sign);
        if (!string.Equals(sign.QualifiedItemId, ModEntry.PairedSpatialSignItemId, StringComparison.Ordinal)
            || !farm.objects.TryGetValue(tile, out StardewValley.Object? placed)
            || !ReferenceEquals(placed, sign)
            || !placed.IsTextSign()
            || !string.Equals(placed.SignText, label, StringComparison.Ordinal))
        {
            throw new InvalidOperationException(
                $"fixture_native_paired_companion_sign_placement_failed:tile={(int)tile.X},{(int)tile.Y};"
                + $"item={sign.QualifiedItemId};is_text_sign={sign.IsTextSign()};label={sign.SignText ?? "none"}");
        }
        return sign;
    }

    private static StardewValley.Object PlaceSpatialTarget(GameLocation farm, Vector2 tile)
    {
        StardewValley.Object target = ItemRegistry.Create<StardewValley.Object>(ModEntry.PairedSpatialTargetItemId, 1);
        target.MinutesUntilReady = 1;
        farm.objects.Add(tile, target);
        if (!farm.objects.TryGetValue(tile, out StardewValley.Object? placed)
            || !ReferenceEquals(placed, target)
            || !string.Equals(placed.QualifiedItemId, ModEntry.PairedSpatialTargetItemId, StringComparison.Ordinal)
            || !placed.IsBreakableStone()
            || placed.MinutesUntilReady != 1)
        {
            throw new InvalidOperationException(
                $"fixture_native_paired_companion_spatial_target_placement_failed:tile={(int)tile.X},{(int)tile.Y};item={target.QualifiedItemId}");
        }
        return target;
    }

    private static void RequireWithinDiscoveryRadius(string name, Vector2 tile, Vector2 companionTile, int radius)
    {
        int distance = ChebyshevDistance(tile, companionTile);
        if (distance > radius)
        {
            throw new InvalidOperationException(
                $"fixture_native_paired_companion_spatial_prop_out_of_radius:{name}:{(int)tile.X},{(int)tile.Y}:"
                + $"companion={(int)companionTile.X},{(int)companionTile.Y};distance={distance};radius={radius}");
        }
    }

    private static int ChebyshevDistance(Vector2 left, Vector2 right) =>
        Math.Max((int)Math.Abs(left.X - right.X), (int)Math.Abs(left.Y - right.Y));
}
