using System;
using System.Collections.Generic;
using System.Linq;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.ItemTypeDefinitions;
using StardewValley.TokenizableStrings;

namespace GameBuddy.Stardew;

internal static class LevelUpRecipeDiscovery
{
    internal static IReadOnlyList<BridgeLevelUpRecipe> DescribePending(IReadOnlyList<Point> pairs) =>
        DescribePending(
            pairs,
            CraftingRecipe.craftingRecipes,
            CraftingRecipe.cookingRecipes);

    internal static IReadOnlyList<BridgeLevelUpRecipe> DescribePending(
        IReadOnlyList<Point> pairs,
        IReadOnlyDictionary<string, string>? craftingRecipes,
        IReadOnlyDictionary<string, string>? cookingRecipes,
        Func<string, bool, (string TargetId, string DisplayName, string? Description)>? recipeReader = null)
    {
        if (pairs.Count == 0)
            return Array.Empty<BridgeLevelUpRecipe>();

        List<BridgeLevelUpRecipe> unlocked = new();
        bool canReadItems =
            ItemRegistry.GetTypeDefinition("(O)") is not null
            && ItemRegistry.GetTypeDefinition("(BC)") is not null;

        void Collect(IReadOnlyDictionary<string, string>? table, bool isCooking)
        {
            if (table is null || table.Count == 0)
                return;
            foreach (string key in table.Keys.OrderBy(static k => k, StringComparer.Ordinal))
            {
                if (!table.TryGetValue(key, out string? rawData))
                    continue;
                if (!CraftingRecipe.TryParseLevelRequirement(key, rawData, isCooking, out int skillNumber, out int minLevel))
                    continue;
                if (!pairs.Any(pair => pair.X == skillNumber && pair.Y == minLevel))
                    continue;

                if (recipeReader is not null)
                {
                    (string targetId, string displayName, string? description) = recipeReader(key, isCooking);
                    unlocked.Add(new BridgeLevelUpRecipe(
                        skillNumber,
                        minLevel,
                        targetId,
                        displayName,
                        isCooking,
                        ContentDataQuery.PublishedDescription(description)));
                    continue;
                }

                string target = ExecutionManager.TryBuildWireRecipeIdentity(table.Keys, key) ?? key;
                (string resolvedDisplayName, string? resolvedDescription) = ReadRecipePresentation(key, rawData, isCooking, canReadItems);
                unlocked.Add(new BridgeLevelUpRecipe(
                    skillNumber,
                    minLevel,
                    target,
                    resolvedDisplayName,
                    isCooking,
                    resolvedDescription));
            }
        }

        Collect(craftingRecipes, isCooking: false);
        Collect(cookingRecipes, isCooking: true);
        return unlocked.Count == 0 ? Array.Empty<BridgeLevelUpRecipe>() : unlocked.Take(16).ToArray();
    }

    private static (string DisplayName, string? Description) ReadRecipePresentation(
        string key,
        string rawData,
        bool isCooking,
        bool canReadItems)
    {
        string[] fields = rawData.Split('/');
        bool bigCraftable = !isCooking && ArgUtility.GetBool(fields, CraftingRecipe.index_craftingBigCraftable);
        int displayIndex = isCooking ? CraftingRecipe.index_cookingDisplayName : CraftingRecipe.index_craftingDisplayName;
        string displayToken = ArgUtility.Get(fields, displayIndex, string.Empty);
        string rawOutput = ArgUtility.Get(fields, CraftingRecipe.index_output, string.Empty);
        string? outputId = ArgUtility.SplitBySpace(rawOutput).FirstOrDefault();

        ParsedItemData? itemData = null;
        if (canReadItems && !string.IsNullOrWhiteSpace(outputId))
        {
            string qualifiedId = ItemRegistry.ManuallyQualifyItemId(outputId, bigCraftable ? "(BC)" : "(O)");
            itemData = ItemRegistry.GetData(qualifiedId);
        }

        string displayName = !string.IsNullOrWhiteSpace(displayToken)
            ? (Game1.content is not null ? TokenParser.ParseText(displayToken) : displayToken.Trim())
            : (itemData?.DisplayName ?? key);
        if (string.IsNullOrWhiteSpace(displayName))
            displayName = key;
        string? description = Game1.content is not null
            ? ContentDataQuery.PublishedDescription(itemData?.Description)
            : null;
        return (displayName, description);
    }
}
