using System.Globalization;
using System.Text;
using GameBuddy.Stardew.Core.Models;
using StardewModdingAPI;
using StardewValley;

namespace GameBuddy.Stardew;

// Lane B: craft_item. Loop-closure W0a froze this cross-lane signature and routed
// the action through MachineAndAnimalActionHandler; this partial owns the body.
//
// Seam decision (recorded here because Lane B's card owns no separate
// decision-record path; CraftItemActionTests pins this text and the anchors):
//
// seam_decision=backpack_or_workbench recipe transaction, no CraftingPage, no heldItem.
//   - learned gate: Game1.player.craftingRecipes.ContainsKey(name). The dictionary
//     value is the crafted count, so the key's presence is the learned fact
//     (CraftingPage.cs:112-118 builds its display list from exactly that key set).
//   - ingredient gate: CraftingRecipe.doesFarmerHaveIngredientsInInventory()
//     (CraftingRecipe.cs:159), and consumeIngredients (CraftingRecipe.cs:216).
//     With no adjacent Workbench the sources are Game1.player.Items only and
//     consumeIngredients(null) keeps the synchronous backpack-only path unchanged.
//     With an adjacent Workbench (BC)208, the 8 neighboring tiles' None/BigChest
//     Chests plus the fridge when its position is one of those tiles join the
//     sources; their native NetMutex locks are acquired atomically through the
//     shared multi-container helper before checking/consuming ingredients.
//   - product: CraftingRecipe.createItem() (CraftingRecipe.cs:196), native and pure.
//   - conservation: addItemToInventoryBool is BANNED here. Its success test is
//     `remainder == null || remainder.Stack != item.Stack || item is SpecialItem`
//     (Farmer.cs:4335), so a partial add returns true and the rest silently
//     vanishes. Instead: Item remainder = Game1.player.addItemToInventory(crafted)
//     (Farmer.cs:4196); a remainder goes to the ground through the native
//     Game1.createItemDebris(remainder, getStandingPosition(), FacingDirection)
//     (Game1.cs:10245) and the receipt reports disposition dropped_on_ground.
//   - count: Game1.player.craftingRecipes[name] += recipe.numberProducedPerCraft
//     (CraftingPage.cs:481-484).
//   - heldItem route excluded: CraftingPage.cs:449 parks the product on the page
//     field, which only returns to the player through the gamepad auto-add
//     (CraftingPage.cs:494-497) or emergencyShutDown -> Utility.CollectOrDrop, so
//     the product would leave this action's receipt governance.
//   - declared differences from the menu handler: CraftingPage also runs
//     checkForQuestComplete(..., questType: 2) (:480) and
//     checkForCraftingAchievements() (:492). Those are terminal settlement
//     callbacks outside this action's receipt, so craft_item performs neither; the
//     native count increment itself stays the stat source (Stats.cs:1018-1047
//     recomputes itemsCrafted from craftingRecipes).
//   - topology: the same native-local single-player gate as the sibling actions.
//     The product is created before ingredients are consumed, then the ingredients
//     are consumed, then the product enters the inventory, so no reachable path can
//     consume materials without a product in hand.
internal sealed partial class ExecutionManager
{
    /// <summary>
    /// One bounded native recipe transaction for a learned crafting recipe: the
    /// exact recipe's ingredients leave the backpack, the exact product enters it
    /// (or lands on the ground as native debris when it does not fit), and the
    /// crafted count increments. No menu, no dialogue, and no heldItem is used.
    /// </summary>
    public LocalExecutionReceipt RequestLocalCraftItem(string requestId, string expectedRecipeId, long requestedDeadlineMs)
    {
        if (this.AdmitLocalExecution(requestId, requestedDeadlineMs, AdmissionActionabilityProfile.Physical, out string executionId, out long nowMs) is LocalExecutionReceipt admissionRejection)
            return admissionRejection;
        return this.ExecuteLocalCraftItem(requestId, executionId, expectedRecipeId, requestedDeadlineMs);
    }

    private LocalExecutionReceipt ExecuteLocalCraftItem(
        string requestId,
        string executionId,
        string expectedRecipeId,
        long requestedDeadlineMs)
    {
        Dictionary<string, string>? craftingTable = CraftingRecipe.craftingRecipes;
        if (craftingTable is null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "craft_recipe_unknown", $"recipe={expectedRecipeId}");
        if (!TryResolveRecipeIdentity(craftingTable.Keys, expectedRecipeId, out string recipeId, out string recipeReason))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, recipeReason == "recipe_unknown" ? "craft_recipe_unknown" : recipeReason, $"recipe={expectedRecipeId}");
        if (!Game1.player.craftingRecipes.ContainsKey(recipeId))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "craft_recipe_not_learned", $"recipe={recipeId}");

        GameLocation location = Game1.player.currentLocation;
        IReadOnlyList<RecipeMaterialContainer> containers = Array.Empty<RecipeMaterialContainer>();
        ContainerLockLease? lease = null;
        try
        {
            if (RecipeContainerAccess.TryFindAdjacentWorkbench(location, Game1.player, out int workbenchX, out int workbenchY))
            {
                containers = RecipeContainerAccess.ResolveWorkbenchMaterialContainers(location, workbenchX, workbenchY);
                if (containers.Count > 0
                    && ContainerLockOperations.AcquireAllOrWait(
                        this.slots.ContainerLock,
                        "craft_item",
                        requestId,
                        executionId,
                        this.tick,
                        requestedDeadlineMs,
                        live => RecipeContainerAccess.ResolveWorkbenchLockTargets(live, Game1.player, workbenchX, workbenchY),
                        recipeId,
                        $"{workbenchX},{workbenchY}",
                        (execId, reqId) => this.ExecuteLocalCraftItem(reqId, execId, expectedRecipeId, requestedDeadlineMs),
                        (reqId, execId, state, rc, ev) => this.RememberTerminal(reqId, execId, state, rc, ev),
                        out lease) is { } lockOutcome)
                    return lockOutcome;
            }

            CraftingRecipe recipe = new(recipeId, isCookingRecipe: false);
            if (!string.Equals(recipe.name, recipeId, StringComparison.Ordinal))
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "craft_recipe_unknown", $"recipe={recipeId}");
            IReadOnlyList<RecipeMaterialContainer>? containerSources = containers.Count == 0 ? null : containers;
            List<Item>? extraItems = RecipeContainerAccess.FlattenContainerItems(containers);
            if (!recipe.doesFarmerHaveIngredientsInInventory(extraItems))
                // WHICH ONE, NOT HOW MANY. `ingredient_count=4` says the recipe has four lines and nothing about which of them
                // she is short of, so the answer could not be acted on: measured `multiplayer-loop-59547c67`, seven
                // `craft_item:craft_ingredients_missing` refusals with the same count in every answer, and no step she could
                // take between them. Each short line is named with what it wants and what the bag holds.
                return this.RememberTerminal(
                    requestId,
                    executionId,
                    ExecutionState.Rejected,
                    "craft_ingredients_missing",
                    $"recipe={recipeId};ingredient_count={recipe.recipeList.Count};missing={DescribeMissingIngredients(recipe, containerSources)}");

            Item crafted = recipe.createItem();
            if (crafted is null || crafted.Stack < 1 || string.IsNullOrWhiteSpace(crafted.QualifiedItemId))
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "craft_output_unavailable", $"recipe={recipeId}");

            location = Game1.player.currentLocation;
            int producedStack = crafted.Stack;
            int craftCountBefore = Game1.player.craftingRecipes[recipeId];
            int debrisBefore = CountCraftOutputDebris(location, crafted.QualifiedItemId);
            Dictionary<string, int> ingredientsBefore = recipe.recipeList.Keys
                .ToDictionary(key => key, key => RecipeContainerAccess.CountCraftingIngredient(Game1.player, key, containerSources), StringComparer.Ordinal);
            bool inventoryAcceptingBefore = Game1.player.couldInventoryAcceptThisItem(crafted);
            Game1.player.GetItemReceiveBehavior(crafted, out bool needsInventorySpace, out _);
            bool menuBefore = Game1.activeClickableMenu is not null;

            List<StardewValley.Inventories.IInventory>? additionalInventories = RecipeContainerAccess.ContainerInventories(containers);
            recipe.consumeIngredients(additionalInventories);
            Dictionary<string, int> ingredientsAfter = recipe.recipeList.Keys
                .ToDictionary(key => key, key => RecipeContainerAccess.CountCraftingIngredient(Game1.player, key, containerSources), StringComparer.Ordinal);
            int producedCountBeforeAdd = RecipeContainerAccess.CountCraftingIngredient(Game1.player, crafted.QualifiedItemId);

            Item? remainder = Game1.player.addItemToInventory(crafted);
            int remainingStack = needsInventorySpace ? remainder?.Stack ?? 0 : 0;
            if (remainder is not null && needsInventorySpace)
                Game1.createItemDebris(remainder, Game1.player.getStandingPosition(), Game1.player.FacingDirection);
            if (Game1.player.craftingRecipes.ContainsKey(recipe.name))
                Game1.player.craftingRecipes[recipe.name] += recipe.numberProducedPerCraft;

            int craftCountAfter = Game1.player.craftingRecipes.TryGetValue(recipeId, out int craftedCountAfter) ? craftedCountAfter : 0;
            int producedCountAfterAdd = RecipeContainerAccess.CountCraftingIngredient(Game1.player, crafted.QualifiedItemId);
            int inventoryGained = producedCountAfterAdd - producedCountBeforeAdd;
            int debrisAfter = CountCraftOutputDebris(location, crafted.QualifiedItemId);
            bool menuAfter = Game1.activeClickableMenu is not null;

            bool materialsConsumedExactly = ingredientsAfter.All(pair => pair.Value == ingredientsBefore[pair.Key] - recipe.recipeList[pair.Key]);
            // Independent expectations: Farmer.addItemToInventory reports what it left
            // out through its remainder, and the native receive behaviour says whether
            // the product was expected to occupy a backpack slot at all. Only then is
            // the measured backpack delta compared against them.
            bool inventoryPostcondition = needsInventorySpace
                ? inventoryGained == producedStack - remainingStack
                : inventoryGained == 0;
            bool countPostcondition = craftCountAfter == craftCountBefore + recipe.numberProducedPerCraft;
            bool droppedToGround = remainingStack == 0 || debrisAfter == debrisBefore + 1;
            string disposition = !needsInventorySpace
                ? "granted_without_inventory_space"
                : inventoryGained >= producedStack ? "added_to_inventory"
                : inventoryGained > 0 ? "partially_dropped_on_ground"
                : "dropped_on_ground";
            string evidence = string.Create(CultureInfo.InvariantCulture,
                $"location={location.NameOrUniqueName};recipe={recipeId};output={crafted.QualifiedItemId};produced_stack={producedStack};produced_per_craft={recipe.numberProducedPerCraft};disposition={disposition};inventory_gained_stack={inventoryGained};dropped_stack={remainingStack};inventory_accepting_before={inventoryAcceptingBefore.ToString().ToLowerInvariant()};materials_consumed_exactly={materialsConsumedExactly.ToString().ToLowerInvariant()};inventory_postcondition={inventoryPostcondition.ToString().ToLowerInvariant()};count_before={craftCountBefore};count_after={craftCountAfter};count_postcondition={countPostcondition.ToString().ToLowerInvariant()};ingredients={FormatIngredientDeltas(recipe, ingredientsBefore, ingredientsAfter)};dropped_debris={debrisAfter - debrisBefore};native_menu_opened={(menuAfter && !menuBefore).ToString().ToLowerInvariant()}");

            if (!materialsConsumedExactly || !inventoryPostcondition || !countPostcondition || !droppedToGround || menuAfter)
                return this.RememberTerminal(requestId, executionId, ExecutionState.Uncertain, "crafted_item_postcondition_unavailable", evidence);
            if (remainingStack == 0)
                return this.RememberTerminal(requestId, executionId, ExecutionState.Succeeded, "crafted_item_created", evidence);
            return this.RememberTerminal(requestId, executionId, ExecutionState.PartiallySucceeded, "crafted_item_created", evidence);
        }
        finally
        {
            lease?.Dispose();
        }
    }

    /// <summary>Short ingredients one row may carry; the `recipeTarget.missingIngredients` ceiling in the wire schema.</summary>
    private const int MaximumMissingRecipeIngredients = 16;

    /// <summary>
    /// The ingredients <paramref name="player"/> is short of, one row each, in the recipe's own declared order.
    ///
    /// <para>
    /// This is WHY <c>doesFarmerHaveIngredientsInInventory</c> is false, and it counts with the same predicate that gate
    /// ends in: the engine's gate walks <c>Farmer.getItemCount</c> (Farmer.cs:3250), which is
    /// <c>getItemCountInList(Items, key)</c> (Farmer.cs:3256), which sums every carried stack
    /// <c>CraftingRecipe.ItemMatchesForCrafting</c> matches - exactly `CountCraftingIngredient`, the walk this Mod
    /// already uses for its receipt's ingredient deltas. So the boolean and the array cannot disagree: an entry exists
    /// exactly when the amount is short, which is what makes the row's two spellings checkable rather than merely
    /// documented. (The engine's own <c>getItemCount</c> is marked obsolete in favour of <c>Items.CountId</c>, which does
    /// NOT understand category keys - and those are half of this method's job.)
    /// </para>
    /// </summary>
    internal static IReadOnlyList<BridgeRecipeMissingIngredient> MissingRecipeIngredients(
        Farmer player,
        CraftingRecipe recipe,
        IReadOnlyList<RecipeMaterialContainer>? containers = null)
    {
        List<BridgeRecipeMissingIngredient> missing = new();
        foreach (KeyValuePair<string, int> ingredient in recipe.recipeList)
        {
            if (missing.Count >= MaximumMissingRecipeIngredients) break;
            int held = RecipeContainerAccess.CountCraftingIngredient(player, ingredient.Key, containers);
            if (held >= ingredient.Value) continue;
            missing.Add(DescribeMissingIngredient(ingredient.Key, ingredient.Value, held));
        }
        return missing;
    }

    /// <summary>
    /// One short ingredient, addressed the way the content answer addresses it (`ContentDataQuery.DescribeRecipeIngredient`):
    /// the qualified item id when the recipe's key names an item, the engine's own category key when it names a category.
    /// One resolver, so the same ingredient cannot be named two ways in the cost answer and in this row.
    /// </summary>
    private static BridgeRecipeMissingIngredient DescribeMissingIngredient(string ingredientKey, int needed, int held)
    {
        (string qualifiedItemId, string displayName) = ContentDataQuery.DescribeRecipeIngredient(ingredientKey);
        return new BridgeRecipeMissingIngredient(qualifiedItemId, displayName, needed, held);
    }

    private static int CountCraftOutputDebris(GameLocation location, string qualifiedItemId)
    {
        int count = 0;
        for (int index = 0; index < location.debris.Count; index++)
        {
            Debris debris = location.debris[index];
            if (debris.item is not null && string.Equals(debris.item.QualifiedItemId, qualifiedItemId, StringComparison.Ordinal))
                count++;
        }
        return count;
    }

    private static string FormatIngredientDeltas(CraftingRecipe recipe, IReadOnlyDictionary<string, int> before, IReadOnlyDictionary<string, int> after)
    {
        StringBuilder builder = new();
        foreach (string key in recipe.recipeList.Keys.OrderBy(key => key, StringComparer.Ordinal))
        {
            if (builder.Length > 0)
                builder.Append('|');
            builder.Append(key).Append(':').Append(before[key]).Append('>').Append(after[key]);
        }
        return builder.Length == 0 ? "none" : builder.ToString();
    }
}
