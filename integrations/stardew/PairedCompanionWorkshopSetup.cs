using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Tools;

namespace GameBuddy.Stardew;

/// <summary>
/// Stages the companion's full multi-pillar starter kit (mine pickaxe/weapon + keg coffee brewing + furnace smelting)
/// and places farm Kegs &amp; Furnace near the FarmHouse outside the Day-1 farming strip.
/// </summary>
internal static class PairedCompanionWorkshopSetup
{
    internal static void GrantAdditionalDayKitItems(Farmer actor, Action<string, Item> give)
    {
        if (!actor.Items.OfType<Pickaxe>().Any())
            give("pickaxe", new Pickaxe());
        if (!actor.Items.OfType<Axe>().Any())
            give("axe", new Axe());
        if (!actor.Items.OfType<MeleeWeapon>().Any(weapon => !weapon.isScythe()))
            give("rusty_sword", ItemRegistry.Create("(W)1", 1));
        if (!HasObjectStack(actor, "(O)388", 30))
            give("wood", ItemRegistry.Create<StardewValley.Object>("(O)388", 30));
        if (!HasObjectStack(actor, "(O)378", 25))
            give("copper", ItemRegistry.Create<StardewValley.Object>("(O)378", 25));
        if (!HasObjectStack(actor, "(O)382", 5))
            give("coal", ItemRegistry.Create<StardewValley.Object>("(O)382", 5));
        if (!HasObjectStack(actor, "(O)433", 10))
            give("coffee_bean", ItemRegistry.Create<StardewValley.Object>("(O)433", 10));
    }

    internal static void PlaceFarmMachines(StardewValley.Farm farm)
    {
        int existingKegs = farm.objects.Values.Count(item => item?.QualifiedItemId == "(BC)12");
        int existingFurnaces = farm.objects.Values.Count(item => item?.QualifiedItemId == "(BC)13");
        int neededKegs = Math.Max(0, 2 - existingKegs);
        int neededFurnaces = Math.Max(0, 1 - existingFurnaces);
        if (neededKegs == 0 && neededFurnaces == 0)
            return;

        List<string> queue = new();
        for (int i = 0; i < neededKegs; i++) queue.Add("(BC)12");
        for (int i = 0; i < neededFurnaces; i++) queue.Add("(BC)13");

        Point door = farm.GetMainFarmHouseEntry();
        HashSet<Point> reserved = ReservedDayOneStrip(door);
        int placedIndex = 0;
        for (int radius = 2; radius <= 10 && placedIndex < queue.Count; radius++)
        {
            for (int dy = -3; dy <= 5 && placedIndex < queue.Count; dy++)
            {
                for (int dx = -radius; dx <= radius && placedIndex < queue.Count; dx++)
                {
                    Point candidate = new(door.X + dx, door.Y + dy);
                    if (reserved.Contains(candidate))
                        continue;
                    Vector2 tile = new(candidate.X, candidate.Y);
                    if (!CanPlaceMachineAt(farm, tile))
                        continue;
                    StardewValley.Object machine = ItemRegistry.Create<StardewValley.Object>(queue[placedIndex], 1);
                    farm.objects.Add(tile, machine);
                    placedIndex++;
                }
            }
        }
    }

    private static bool HasObjectStack(Farmer actor, string qualifiedId, int minimumStack) =>
        actor.Items
            .OfType<StardewValley.Object>()
            .Any(item => string.Equals(item.QualifiedItemId, qualifiedId, StringComparison.Ordinal) && item.Stack >= minimumStack);

    private static HashSet<Point> ReservedDayOneStrip(Point door)
    {
        HashSet<Point> reserved = new() { door, new(door.X - 1, door.Y), new(door.X + 1, door.Y) };
        for (int x = -10; x <= 10; x++)
            for (int y = 0; y <= 3; y++)
                reserved.Add(new Point(door.X + x, door.Y + y));
        return reserved;
    }

    private static bool CanPlaceMachineAt(StardewValley.Farm farm, Vector2 tile) =>
        farm.isTileOnMap(tile)
        && !farm.isWaterTile((int)tile.X, (int)tile.Y)
        && !farm.objects.ContainsKey(tile)
        && !farm.terrainFeatures.ContainsKey(tile)
        && farm.isTilePassable(tile)
        && farm.CanItemBePlacedHere(tile, itemIsPassable: false, CollisionMask.All, CollisionMask.None, useFarmerTile: false);
}
