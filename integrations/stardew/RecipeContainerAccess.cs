using System;
using System.Collections.Generic;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Inventories;
using StardewValley.Objects;

namespace GameBuddy.Stardew;

internal sealed record RecipeMaterialContainer(
    Chest Chest,
    string Kind,
    int X,
    int Y,
    string TargetId);

internal sealed record RecipeDiscoveryMaterials(
    IReadOnlyList<RecipeMaterialContainer>? ContainerSources,
    List<Item>? ExtraItems);

internal static class RecipeContainerAccess
{
    private static readonly (int Dx, int Dy)[] WorkbenchNeighborOffsets =
    {
        (-1, 1), (0, 1), (1, 1), (-1, 0), (1, 0), (-1, -1), (0, -1), (1, -1),
    };

    internal static bool TryFindAdjacentCookingStation(
        GameLocation location,
        Farmer player,
        out int stationX,
        out int stationY,
        out string stationKind)
    {
        stationX = -1;
        stationY = -1;
        stationKind = string.Empty;
        int playerX = (int)player.Tile.X;
        int playerY = (int)player.Tile.Y;
        int cookoutKitX = -1;
        int cookoutKitY = -1;
        for (int deltaY = -1; deltaY <= 1; deltaY++)
        {
            for (int deltaX = -1; deltaX <= 1; deltaX++)
            {
                if (deltaX == 0 && deltaY == 0)
                    continue;
                int x = playerX + deltaX;
                int y = playerY + deltaY;
                string? action = location.doesTileHaveProperty(x, y, "Action", "Buildings");
                string actionToken = action is null ? string.Empty : action.Split(' ')[0];
                if (string.Equals(actionToken, "kitchen", StringComparison.Ordinal)
                    || string.Equals(actionToken, "Kitchen", StringComparison.Ordinal))
                {
                    stationX = x;
                    stationY = y;
                    stationKind = "kitchen";
                    return true;
                }
                if (cookoutKitX < 0
                    && location.objects.TryGetValue(new Vector2(x, y), out StardewValley.Object? placed)
                    && ExecutionManager.IsCookoutKit(placed))
                {
                    cookoutKitX = x;
                    cookoutKitY = y;
                }
            }
        }

        if (cookoutKitX >= 0)
        {
            stationX = cookoutKitX;
            stationY = cookoutKitY;
            stationKind = "cookout_kit";
            return true;
        }

        return false;
    }

    internal static bool TryFindAdjacentWorkbench(
        GameLocation location,
        Farmer player,
        out int workbenchX,
        out int workbenchY)
    {
        workbenchX = -1;
        workbenchY = -1;
        int playerX = (int)player.Tile.X;
        int playerY = (int)player.Tile.Y;
        for (int deltaY = -1; deltaY <= 1; deltaY++)
        {
            for (int deltaX = -1; deltaX <= 1; deltaX++)
            {
                int x = playerX + deltaX;
                int y = playerY + deltaY;
                if (!location.objects.TryGetValue(new Vector2(x, y), out StardewValley.Object? placed) || !IsPlacedWorkbench(placed))
                    continue;
                workbenchX = x;
                workbenchY = y;
                return true;
            }
        }

        return false;
    }

    internal static bool IsPlacedWorkbench(StardewValley.Object placed) =>
        placed is Workbench
        || string.Equals(placed.QualifiedItemId, "(BC)208", StringComparison.Ordinal)
        || (string.Equals(placed.ItemId, "208", StringComparison.Ordinal) && placed.bigCraftable.Value);

    internal static IReadOnlyList<RecipeMaterialContainer> ResolveCookingMaterialContainers(
        GameLocation location,
        Farmer player)
    {
        if (!TryFindAdjacentCookingStation(location, player, out _, out _, out string stationKind)
            || !string.Equals(stationKind, "kitchen", StringComparison.Ordinal))
            return Array.Empty<RecipeMaterialContainer>();
        return ResolveKitchenMaterialContainers(location);
    }

    internal static IReadOnlyList<RecipeMaterialContainer> ResolveKitchenMaterialContainers(GameLocation location)
    {
        List<RecipeMaterialContainer> containers = new();
        Point? fridgePosition = location.GetFridgePosition();
        Chest? fridge = location.GetFridge();
        if (fridge is not null)
        {
            int fridgeX = fridgePosition?.X ?? (int)fridge.TileLocation.X;
            int fridgeY = fridgePosition?.Y ?? (int)fridge.TileLocation.Y;
            containers.Add(new RecipeMaterialContainer(
                fridge,
                "fridge",
                fridgeX,
                fridgeY,
                ExecutionManager.BuildContainerTargetId(location, fridgeX, fridgeY, fridge, isFridge: true)));
        }

        List<RecipeMaterialContainer> miniFridges = new();
        foreach (KeyValuePair<Vector2, StardewValley.Object> pair in location.objects.Pairs)
        {
            if (pair.Value is not Chest chest || !chest.fridge.Value || ReferenceEquals(chest, fridge))
                continue;
            int x = (int)pair.Key.X;
            int y = (int)pair.Key.Y;
            if (miniFridges.Exists(existing => ReferenceEquals(existing.Chest, chest)))
                continue;
            miniFridges.Add(new RecipeMaterialContainer(
                chest,
                "mini_fridge",
                x,
                y,
                ExecutionManager.BuildContainerTargetId(location, x, y, chest, isFridge: false)));
        }
        miniFridges.Sort((left, right) => left.Y != right.Y ? left.Y.CompareTo(right.Y) : left.X.CompareTo(right.X));
        containers.AddRange(miniFridges);
        return containers;
    }

    internal static RecipeDiscoveryMaterials ResolveDiscoveryMaterials(Farmer player, bool cooking)
    {
        IReadOnlyList<RecipeMaterialContainer> containers = player.currentLocation is { } location
            ? (cooking ? ResolveCookingMaterialContainers(location, player) : ResolveCraftingMaterialContainers(location, player))
            : Array.Empty<RecipeMaterialContainer>();
        return new RecipeDiscoveryMaterials(containers.Count == 0 ? null : containers, FlattenContainerItems(containers));
    }

    internal static IReadOnlyList<RecipeMaterialContainer> ResolveCraftingMaterialContainers(
        GameLocation location,
        Farmer player)
    {
        if (!TryFindAdjacentWorkbench(location, player, out int workbenchX, out int workbenchY))
            return Array.Empty<RecipeMaterialContainer>();
        return ResolveWorkbenchMaterialContainers(location, workbenchX, workbenchY);
    }

    internal static IReadOnlyList<RecipeMaterialContainer> ResolveWorkbenchMaterialContainers(
        GameLocation location,
        int workbenchX,
        int workbenchY)
    {
        List<RecipeMaterialContainer> containers = new();
        Point? fridgePosition = location.GetFridgePosition();
        foreach ((int dx, int dy) in WorkbenchNeighborOffsets)
        {
            int x = workbenchX + dx;
            int y = workbenchY + dy;
            if (fridgePosition is { } fridgeTile && fridgeTile.X == x && fridgeTile.Y == y)
            {
                Chest? fridge = location.GetFridge();
                if (fridge is not null && !containers.Exists(existing => ReferenceEquals(existing.Chest, fridge)))
                {
                    containers.Add(new RecipeMaterialContainer(
                        fridge,
                        "fridge",
                        x,
                        y,
                        ExecutionManager.BuildContainerTargetId(location, x, y, fridge, isFridge: true)));
                }
            }
            if (location.objects.TryGetValue(new Vector2(x, y), out StardewValley.Object? placed)
                && placed is Chest chest
                && chest.SpecialChestType is Chest.SpecialChestTypes.None or Chest.SpecialChestTypes.BigChest
                && !containers.Exists(existing => ReferenceEquals(existing.Chest, chest)))
            {
                containers.Add(new RecipeMaterialContainer(
                    chest,
                    "chest",
                    x,
                    y,
                    ExecutionManager.BuildContainerTargetId(location, x, y, chest, isFridge: false)));
            }
        }
        return containers;
    }

    internal static IReadOnlyList<ContainerLockTarget> ToLockTargets(
        IReadOnlyList<RecipeMaterialContainer> containers)
    {
        if (containers.Count == 0)
            return Array.Empty<ContainerLockTarget>();
        List<ContainerLockTarget> targets = new(containers.Count);
        foreach (RecipeMaterialContainer container in containers)
            targets.Add(new ContainerLockTarget(container.TargetId, container.Kind, container.X, container.Y, container.Chest));
        return targets;
    }

    internal static ContainerLockResolution ResolveCookingLockTargets(
        GameLocation? location,
        Farmer? player,
        int stationX,
        int stationY,
        string recipeId)
    {
        if (location is null || player is null)
            return ContainerLockResolution.Refused("cooking_station_not_adjacent", $"recipe={recipeId};tile=unknown");
        if (!TryFindAdjacentCookingStation(location, player, out int liveX, out int liveY, out string stationKind)
            || !string.Equals(stationKind, "kitchen", StringComparison.Ordinal)
            || liveX != stationX
            || liveY != stationY)
        {
            return ContainerLockResolution.Refused(
                "cooking_station_not_adjacent",
                $"recipe={recipeId};tile={(int)player.Tile.X},{(int)player.Tile.Y}");
        }
        return ContainerLockResolution.Ok(ToLockTargets(ResolveKitchenMaterialContainers(location)));
    }

    internal static ContainerLockResolution ResolveWorkbenchLockTargets(
        GameLocation? location,
        Farmer? player,
        int workbenchX,
        int workbenchY)
    {
        if (location is null || player is null)
            return ContainerLockResolution.Refused("chest_target_changed", $"workbench={workbenchX},{workbenchY};tile=unknown");
        if (!TryFindAdjacentWorkbench(location, player, out int liveX, out int liveY)
            || liveX != workbenchX
            || liveY != workbenchY)
        {
            return ContainerLockResolution.Refused(
                "chest_target_changed",
                $"workbench={workbenchX},{workbenchY};tile={(int)player.Tile.X},{(int)player.Tile.Y}");
        }
        return ContainerLockResolution.Ok(ToLockTargets(ResolveWorkbenchMaterialContainers(location, liveX, liveY)));
    }

    internal static List<Item>? FlattenContainerItems(IReadOnlyList<RecipeMaterialContainer> containers)
    {
        if (containers.Count == 0)
            return null;
        List<Item> items = new();
        foreach (RecipeMaterialContainer container in containers)
        {
            for (int slot = 0; slot < container.Chest.Items.Count; slot++)
            {
                if (container.Chest.Items[slot] is Item item)
                    items.Add(item);
            }
        }
        return items;
    }

    internal static List<IInventory>? ContainerInventories(
        IReadOnlyList<RecipeMaterialContainer> containers)
    {
        if (containers.Count == 0)
            return null;
        List<IInventory> inventories = new(containers.Count);
        foreach (RecipeMaterialContainer container in containers)
            inventories.Add(container.Chest.Items);
        return inventories;
    }

    internal static int CountCraftingIngredient(
        Farmer player,
        string ingredientKey,
        IReadOnlyList<RecipeMaterialContainer>? containers = null)
    {
        int total = 0;
        for (int slot = 0; slot < player.Items.Count; slot++)
        {
            Item? item = player.Items[slot];
            if (item is not null && CraftingRecipe.ItemMatchesForCrafting(item, ingredientKey))
                total += item.Stack;
        }
        if (containers is null)
            return total;
        foreach (RecipeMaterialContainer container in containers)
        {
            for (int slot = 0; slot < container.Chest.Items.Count; slot++)
            {
                Item? item = container.Chest.Items[slot];
                if (item is not null && CraftingRecipe.ItemMatchesForCrafting(item, ingredientKey))
                    total += item.Stack;
            }
        }
        return total;
    }
}
