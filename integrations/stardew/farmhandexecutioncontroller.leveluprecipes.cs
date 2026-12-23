using System;
using System.Collections.Generic;
using System.Linq;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;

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
                }
                else
                {
                    CraftingRecipe recipe = new(key, isCooking);
                    if (!string.Equals(recipe.name, key, StringComparison.Ordinal))
                        continue;
                    string targetId = ExecutionManager.TryBuildWireRecipeIdentity(table.Keys, key) ?? key;
                    unlocked.Add(new BridgeLevelUpRecipe(
                        skillNumber,
                        minLevel,
                        targetId,
                        recipe.DisplayName,
                        isCooking,
                        ContentDataQuery.PublishedDescription(recipe.description)));
                }
            }
        }

        Collect(craftingRecipes, isCooking: false);
        Collect(cookingRecipes, isCooking: true);
        return unlocked.Count == 0 ? Array.Empty<BridgeLevelUpRecipe>() : unlocked.Take(16).ToArray();
    }
}
