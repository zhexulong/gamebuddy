using System;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Tools;

namespace GameBuddy.Stardew.Integration.Tests;

internal static class HeadlessFixtureWorld
{
    internal static void EnsureDeclaredTools(ActionRunnerHarness harness, FarmhandActionDescriptor descriptor)
    {
        foreach (FarmhandActionResourceTemplateClaim claim in descriptor.ResourceTemplate)
        {
            if (!claim.Key.StartsWith("tool:", StringComparison.Ordinal)) continue;
            (Type toolType, string itemId) = ToolForClaim(claim.Key["tool:".Length..]);
            if (FindPackSlot(harness, itemId) is { } existing)
            {
                harness.World.PutToolInPackSlot(existing, toolType, itemId, upgradeLevel: 0);
                continue;
            }
            int slot = 0;
            for (int candidate = 0; candidate < harness.Actor.Items.Count; candidate++)
            {
                if (harness.Actor.Items[candidate] is not null) continue;
                slot = candidate;
                break;
            }
            harness.World.PutToolInPackSlot(slot, toolType, itemId, upgradeLevel: 0);
        }
    }

    private static int? FindPackSlot(ActionRunnerHarness harness, string itemId)
    {
        for (int slot = 0; slot < harness.Actor.Items.Count; slot++)
        {
            if (harness.Actor.Items[slot] is { } item
                && string.Equals(item.QualifiedItemId, itemId, StringComparison.Ordinal))
                return slot;
        }
        return null;
    }

    internal static StardewValley.Object PlaceCraftableAt(
        ActionRunnerHarness harness,
        int x,
        int y,
        string qualifiedItemId,
        int parentSheetIndex)
    {
        StardewValley.Object item = ConfigureCraftable(
            TargetFamilyCompletenessTests.TargetFamilyWorld.PlacedObject(qualifiedItemId, name: null, category: -9),
            qualifiedItemId,
            parentSheetIndex);
        harness.Farm.objects[new Vector2(x, y)] = item;
        return item;
    }

    internal static StardewValley.Object PrepareCraftableInPack(
        ActionRunnerHarness harness,
        int slot,
        string qualifiedItemId,
        int parentSheetIndex)
    {
        harness.PutInPackSlot(slot, qualifiedItemId, 1);
        return ConfigureCraftable((StardewValley.Object)harness.Actor.Items[slot]!, qualifiedItemId, parentSheetIndex);
    }

    private static StardewValley.Object ConfigureCraftable(
        StardewValley.Object item,
        string qualifiedItemId,
        int parentSheetIndex)
    {
        item.bigCraftable.Value = true;
        item.Type = "Crafting";
        item.ParentSheetIndex = parentSheetIndex;
        item.Category = -9;
        item.Edibility = -300;
        item.ItemId = parentSheetIndex.ToString(CultureInfo.InvariantCulture);
        typeof(Item).GetField("_qualifiedItemId", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!
            .SetValue(item, qualifiedItemId);
        return item;
    }

    private static (Type ToolType, string ItemId) ToolForClaim(string category) => category switch
    {
        "axe" or "axe_or_pickaxe" or "heavy_hitter" or "heavy_hitter_not_melee_weapon" => (typeof(Axe), "(T)Axe"),
        "fishing_rod" => (typeof(FishingRod), "(T)FishingRod"),
        "hoe" => (typeof(Hoe), "(T)Hoe"),
        "lantern" => (typeof(Lantern), "(T)Lantern"),
        "pan" => (typeof(Pan), "(T)Pan"),
        "pickaxe" => (typeof(Pickaxe), "(T)Pickaxe"),
        "raft" => (typeof(Raft), "(T)Raft"),
        "scythe" => (typeof(MeleeWeapon), "(W)47"),
        "watering_can" => (typeof(WateringCan), "(T)WateringCan"),
        _ => throw new InvalidOperationException($"headless_fixture_tool_claim_unmapped:{category}"),
    };
}

internal static class HeadlessFixtureBinder
{
    internal static BridgeExecutionArgs BindArgsFromRow(
        FarmhandActionDescriptor descriptor,
        object row,
        ActionRunnerHarness harness)
    {
        var rowValues = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
        foreach (PropertyInfo property in row.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
        {
            if (property.GetIndexParameters().Length == 0) rowValues[property.Name] = property.GetValue(row);
        }
        object? Read(string name) => rowValues.TryGetValue(name, out object? value) ? value : null;
        string? itemId = Read("QualifiedItemId") as string
            ?? Read("LoadInputQualifiedItemId") as string
            ?? Read("HeldQualifiedItemId") as string
            ?? Read("ItemId") as string;
        var args = new BridgeExecutionArgs();
        foreach (FarmhandActionArgument argument in descriptor.Arguments)
        {
            if (argument.ResolvedAtExecution) continue;
            object? value = argument.Name switch
            {
                "x" => Read("X"),
                "y" => Read("Y"),
                "expectedTargetId" => Read("TargetId"),
                "expectedQualifiedItemId" => itemId ?? Read("QualifiedItemId"),
                "chestId" => Read("ChestId") ?? Read("TargetId"),
                "slot" => FindPackSlot(harness.Actor, itemId),
                "charge" => 0,
                "expectedSkill" or "expectedLevel" => 1,
                _ when argument.Enum is { Count: > 0 } => argument.Enum[0],
                _ => null,
            };
            if (value is null) continue;
            PropertyInfo? property = typeof(BridgeExecutionArgs).GetProperties(BindingFlags.Public | BindingFlags.Instance)
                .FirstOrDefault(candidate =>
                    string.Equals(candidate.Name, argument.Name, StringComparison.OrdinalIgnoreCase));
            if (property is null) continue;
            Type target = Nullable.GetUnderlyingType(property.PropertyType) ?? property.PropertyType;
            property.SetValue(args, target.IsInstanceOfType(value) ? value : Convert.ChangeType(value, target));
        }
        return args;
    }

    private static int? FindPackSlot(Farmer actor, string? qualifiedItemId)
    {
        if (string.IsNullOrEmpty(qualifiedItemId)) return null;
        for (int slot = 0; slot < actor.Items.Count; slot++)
        {
            Item? item = actor.Items[slot];
            if (item is not null && string.Equals(item.QualifiedItemId, qualifiedItemId, StringComparison.Ordinal))
                return slot;
        }
        return null;
    }
}
