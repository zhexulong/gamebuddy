using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;

namespace GameBuddy.Stardew;

// Lane C: cook_recipe.
//
// Seam decision record. Anchors are the locked target-version decompiled source
// under ref/external/StardewValleyDecompiled/Stardew Valley/StardewValley{
// .Menus, .Objects}; this record lives in the lane-owned partial because no
// Lane C decision-document path exists (same placement as the Lane D record).
//
// seam_decision=(a): native material containers with the kitchen station.
//   (a) [ticked] kitchen tile: GameLocation.ActivateKitchen
//       (GameLocation.cs:8185-8218) includes unlocked GetFridge() plus placed
//       mini-fridges (Chest with fridge.Value) as material containers, and Qi
//       Seasoning checks/consumes against the same containers. All acquired
//       NetMutex locks are held atomically through the shared multi-container
//       helper and released in finally/cancel/abort paths.
//   (b) cookout_kit (BC)278 stays backpack-only: Torch.cs:86-90 mounts a
//       CraftingPage with no material containers.
//   (c) The menu-only ActivateKitchen entry is never invoked; the transaction
//       runs through public data-layer methods.
//
// 1. Native seam (public data-layer transaction, no UI):
//    - CraftingRecipe.doesFarmerHaveIngredientsInInventory (CraftingRecipe.cs:159)
//      ingredient gate over the backpack when extraToCheck is empty;
//    - CraftingRecipe.createItem (CraftingRecipe.cs:196) output construction
//      (numberProducedPerCraft, and the QI_COOKING order tag);
//    - CraftingRecipe.consumeIngredients (CraftingRecipe.cs:216) consumption,
//      scanning Game1.player.Items first and only then the passed containers -
//      passing no containers therefore narrows it to the backpack;
//    - Farmer.cookedRecipe (Farmer.cs:2911) recipesCooked increment;
//    - Farmer.NotifyQuests(quest => quest.OnRecipeCrafted(recipe, crafted)) and
//      Game1.stats.checkForCookingAchievements - the vanilla recipe/quest/
//      achievement bookkeeping CraftingPage performs, which
//      fixtures/stardew/RUNBOOK.md requires an adapter to preserve;
//    - Farmer.addItemToInventory (Farmer.cs:4196) delivery.
//    The menu-only entry (GameLocation.checkAction "kitchen"/"Kitchen"
//    -> ActivateKitchen, GameLocation.cs:8730-8732 -> :7984) is never invoked:
//    ActivateKitchen has no side effect other than mounting the cooking menu.
//    target_version_note: the installed target 1.6.15.24356 (the assembly the
//    Mod compiles against) performs that bookkeeping at CraftingPage.cs:485 as
//    `NotifyQuests(quest => quest.OnRecipeCrafted(recipe, crafted))` and at
//    CraftingPage.cs:492 as cookedRecipe. The older `ref/external` 1.6 decompile
//    still shows the superseded `checkForQuestComplete(..., questType: 2)` line
//    (CraftingPage.cs:480 there) and its Farmer has no NotifyQuests at all, so
//    that file's quest-layer line numbers are indicative, not authority. This
//    record and body follow the installed target version; the integration test
//    pins the target-version members by reflection and the absence of the
//    superseded member so a rebaseline fails closed.
//
// 2. W-rule station derivation (no client-supplied coordinate):
//    the request carries only the recipe identity, so the station is derived
//    Mod-side from the live world within the vanilla interaction radius
//    (Utility.tileWithinRadiusOfPlayer(..., 1, who), GameLocation.cs:14043):
//    - a non-player tile whose Buildings "Action" property is exactly
//      "Kitchen"/"kitchen" - the vanilla kitchen-stove selector
//      (GameLocation.cs:8730-8732); or
//    - a tile holding the cookout kit (BC)278, the vanilla campfire cooking
//      trigger (Torch.checkForAction, Torch.cs:86-89).
//    No station in range -> rejected/cooking_station_not_adjacent. The kitchen
//    action tile is preferred when both are adjacent. The actor is oriented to
//    the resolved station (W-rule "face the target entity") before the
//    transaction. Vanilla entry parity: a carried object blocks the cookout kit
//    (GameLocation.cs:7569 requires who.ActiveObject == null before
//    obj.checkForAction) but not the kitchen action tile, which performAction
//    reaches independently of the carried item.
//
// 3. Rule gates (all Mod-side, game thread, fail closed):
//    - live data: the recipe must exist in CraftingRecipe.cookingRecipes. The
//      vanilla CraftingRecipe(name) constructor silently falls back to "Torch"
//      for an unknown name (CraftingRecipe.cs:93-105), so the table is checked
//      before the recipe object is built;
//    - learned: Game1.player.cookingRecipes.ContainsKey(recipe) - the same gate
//      CraftingPage uses to ghost an unlearned cooking recipe
//      (CraftingPage.cs:233);
//    - ingredients: the backpack ingredient gate above, evaluated before any
//      consumption, so no consumed-material path exists without a produced dish.
//    wire_identity=recipe_key_or_unique_space_alias: the Host/Mod opaque-arg
//    alphabet cannot carry the spaces of vanilla cooking keys ("Fried Egg"), so
//    the exact recipe key wins first, and otherwise the key with spaces replaced
//    by underscores is accepted only when it resolves to exactly one live
//    cooking recipe; zero matches is recipe_unknown and several is
//    recipe_identity_ambiguous. Both fail closed. (Lane B needs the same bridge
//    for craft_item keys.)
//
// 4. seasoning=included: CraftingPage.cs:431-448 gives a quality-0 cooked dish
//    Quality 2 and consumes one Qi Seasoning "917" when the extra ingredient is
//    available (DoesFarmerHaveAdditionalIngredientsInInventory
//    CraftingRecipe.cs:278 / ConsumeAdditionalIngredients :323 - both public
//    statics that scan player inventory first then the same material containers
//    the kitchen station supplied). The cookout kit has no material containers,
//    so its seasoning source stays the backpack.
//
// 5. Conservation (plan Global Constraint, source-corrected):
//    addItemToInventoryBool=false. Its success is
//    `remainder == null || remainder.Stack != item.Stack || item is SpecialItem`
//    (Farmer.cs:4317-4340), so a partial accept reports true and the remainder
//    evaporates. This body uses Farmer.addItemToInventory (Farmer.cs:4196) and
//    conveyor=Farmer.addItemToInventory+Game1.createItemDebris: a non-null
//    remainder is dropped through Game1.createItemDebris (Game1.cs:10245) at the
//    actor's standing position.
//    space_precheck=retained_but_non_aborting: the plan retains the
//    who.couldInventoryAcceptThisItem(crafted) space pre-check (Farmer.cs:4644)
//    immediately before consumption, but it must not refuse the cook. An
//    insufficient-space cook still happens in vanilla (the dish goes to the
//    menu's heldItem and Utility.CollectOrDrop drops it when the menu closes),
//    and the card's accepted conservation outcome for "backpack full and the
//    consumption frees no slot" is the dish landing on the ground, not a refusal.
//    The pre-check is therefore evidence only - it never decides the terminal,
//    because it cannot see the slots the consumption itself frees. (This is the
//    one deliberate difference from the sibling inventory_full adapters, which
//    refuse instead of producing a ground drop.)
//    disposition=inventory | dropped_on_ground | partially_dropped (always
//    present in the evidence, never a silent loss).
//
// 6. Receipt: dish_cooked on a delivery fully into the backpack, and
//    dish_cooked_dropped_on_ground on a fully dropped delivery (the plan's
//    "mark disposition: dropped_on_ground" outcome - the dish is produced,
//    counted and recoverable on the ground). A split delivery
//    (0 < delivered < crafted), where the card's "产物入包" postcondition is only
//    partially met, is PartiallySucceeded/dish_cooked_output_dropped. Every
//    other terminal is honest: recipe_unknown, recipe_not_learned,
//    recipe_identity_ambiguous, cooking_station_not_adjacent,
//    recipe_ingredients_unavailable, cooking_recipes_unavailable,
//    cook_recipe_postcondition_unavailable.
//
// 7. live evidence: pending_native_local_fixture (fixture scenario
//    native_cook_recipe_v1). Static review and unit tests are not live proof.
internal sealed partial class ExecutionManager
{
    /// <summary>
    /// Cook one learned cooking recipe while it stands next to a live cooking
    /// station. At a kitchen tile the unlocked kitchen fridge and placed
    /// mini-fridges join the backpack as material containers; the cookout kit
    /// stays backpack-only.
    ///
    /// The request carries only the opaque recipe identity, so the Mod derives
    /// and revalidates the station from the live world on the game thread, then
    /// runs the vanilla data transaction in the vanilla order while every
    /// material container's native NetMutex is held. A lock that arrives across
    /// ticks leaves the execution in phase=pending_native_mutex through the
    /// shared multi-container lock helper.
    /// </summary>
    public LocalExecutionReceipt RequestLocalCookRecipe(string requestId, string expectedRecipeId, long requestedDeadlineMs)
    {
        if (this.AdmitLocalExecution(requestId, requestedDeadlineMs, AdmissionActionabilityProfile.General, out string executionId, out long nowMs) is LocalExecutionReceipt admissionRejection)
            return admissionRejection;
        return this.ExecuteLocalCookRecipe(requestId, executionId, expectedRecipeId, requestedDeadlineMs);
    }

    private LocalExecutionReceipt ExecuteLocalCookRecipe(
        string requestId,
        string executionId,
        string expectedRecipeId,
        long requestedDeadlineMs)
    {
        Farmer player = Game1.player;
        GameLocation location = player.currentLocation;

        if (!TryResolveCookingRecipeId(expectedRecipeId, out string recipeId, out string recipeReason))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, recipeReason, $"recipe={expectedRecipeId}");
        if (!player.cookingRecipes.ContainsKey(recipeId))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "recipe_not_learned", $"recipe={recipeId}");

        if (!RecipeContainerAccess.TryFindAdjacentCookingStation(location, player, out int stationX, out int stationY, out string stationKind))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "cooking_station_not_adjacent", $"recipe={recipeId};tile={(int)player.Tile.X},{(int)player.Tile.Y}");
        // Vanilla entry parity: the cookout kit is reached through
        // GameLocation.checkAction's `who.ActiveObject == null &&
        // obj.checkForAction(who)` branch (GameLocation.cs:7569), so a carried
        // object blocks that station. The kitchen Buildings-action tile is
        // reached through performAction independently of the carried item and
        // stays available with an empty or filled hand.
        if (string.Equals(stationKind, "cookout_kit", StringComparison.Ordinal) && player.ActiveObject is not null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "player_not_actionable", "active_object_held;station=cookout_kit");

        IReadOnlyList<RecipeMaterialContainer> containers = string.Equals(stationKind, "kitchen", StringComparison.Ordinal)
            ? RecipeContainerAccess.ResolveKitchenMaterialContainers(location)
            : Array.Empty<RecipeMaterialContainer>();
        ContainerLockLease? lease = null;
        try
        {
            if (containers.Count > 0
                && ContainerLockOperations.AcquireAllOrWait(
                    this.slots.ContainerLock,
                    "cook_recipe",
                    requestId,
                    executionId,
                    this.tick,
                    requestedDeadlineMs,
                    live => RecipeContainerAccess.ResolveCookingLockTargets(live, Game1.player, stationX, stationY, recipeId),
                    recipeId,
                    $"{stationX},{stationY}",
                    (execId, reqId) => this.ExecuteLocalCookRecipe(reqId, execId, expectedRecipeId, requestedDeadlineMs),
                    (reqId, execId, state, rc, ev) => this.RememberTerminal(reqId, execId, state, rc, ev),
                    out lease) is { } lockOutcome)
                return lockOutcome;

            CraftingRecipe recipe = new(recipeId, isCookingRecipe: true);
            List<Item>? extraItems = RecipeContainerAccess.FlattenContainerItems(containers);
            List<StardewValley.Inventories.IInventory>? additionalInventories = RecipeContainerAccess.ContainerInventories(containers);
            if (!recipe.doesFarmerHaveIngredientsInInventory(extraItems))
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "recipe_ingredients_unavailable", $"recipe={recipeId};station={stationKind}@{stationX},{stationY}");

            Item crafted = recipe.createItem();
            bool spacePrechecked = player.couldInventoryAcceptThisItem(crafted);

            // Vanilla seasoning gate (CraftingPage.cs:431-448): a quality-0 cooked dish
            // becomes quality 2 and consumes one Qi Seasoning from the backpack or the
            // same material containers the kitchen station supplied.
            List<KeyValuePair<string, int>>? seasoning = null;
            if (crafted.Quality == 0)
            {
                List<KeyValuePair<string, int>> candidate = new() { new KeyValuePair<string, int>("917", 1) };
                if (CraftingRecipe.DoesFarmerHaveAdditionalIngredientsInInventory(candidate, extraItems))
                {
                    crafted.Quality = 2;
                    seasoning = candidate;
                }
            }

            int craftedStack = crafted.Stack;
            int inventoryBefore = CountQualifiedItem(player, crafted.QualifiedItemId);
            int cookedBefore = player.recipesCooked.TryGetValue(crafted.ItemId, out int recipeCookedCount) ? recipeCookedCount : 0;
            bool menuBefore = Game1.activeClickableMenu is not null;
            player.FacingDirection = GetCardinalFacingDirectionToTile(player, stationX, stationY);

            recipe.consumeIngredients(additionalInventories);
            if (seasoning is not null)
                CraftingRecipe.ConsumeAdditionalIngredients(seasoning, additionalInventories);
            player.NotifyQuests(quest => quest.OnRecipeCrafted(recipe, crafted));
            player.cookedRecipe(crafted.ItemId);
            Game1.stats.checkForCookingAchievements();
            Item? remainder = player.addItemToInventory(crafted);
            if (remainder is not null && remainder.Stack > 0)
                Game1.createItemDebris(remainder, player.getStandingPosition(), player.FacingDirection);
            bool menuAfter = Game1.activeClickableMenu is not null;

            int inventoryAfter = CountQualifiedItem(player, crafted.QualifiedItemId);
            int cookedAfter = player.recipesCooked.TryGetValue(crafted.ItemId, out int cookedCountAfter) ? cookedCountAfter : 0;
            int dropped = remainder?.Stack ?? 0;
            int delivered = craftedStack - dropped;
            bool countIncremented = cookedAfter == cookedBefore + 1;
            bool deliveryObserved = inventoryAfter == inventoryBefore + delivered;
            string disposition = dropped == 0 ? "inventory" : delivered == 0 ? "dropped_on_ground" : "partially_dropped";
            ExecutionState state;
            string reasonCode;
            if (!countIncremented || !deliveryObserved || menuAfter)
            {
                state = ExecutionState.Uncertain;
                reasonCode = "cook_recipe_postcondition_unavailable";
            }
            else if (dropped == 0)
            {
                state = ExecutionState.Succeeded;
                reasonCode = "dish_cooked";
            }
            else if (delivered == 0)
            {
                state = ExecutionState.Succeeded;
                reasonCode = "dish_cooked_dropped_on_ground";
            }
            else
            {
                state = ExecutionState.PartiallySucceeded;
                reasonCode = "dish_cooked_output_dropped";
            }

            string evidence = $"location={location.NameOrUniqueName};recipe={recipeId};station={stationKind}@{stationX},{stationY};crafted={crafted.QualifiedItemId};crafted_stack={craftedStack};quality={crafted.Quality};seasoning_used={seasoning is not null};space_prechecked={spacePrechecked.ToString().ToLowerInvariant()};inventory_before={inventoryBefore};inventory_after={inventoryAfter};delivered={delivered};dropped={dropped};disposition={disposition};recipes_cooked_before={cookedBefore};recipes_cooked_after={cookedAfter};count_incremented={countIncremented.ToString().ToLowerInvariant()};native_menu_opened={(menuAfter && !menuBefore).ToString().ToLowerInvariant()};native_entry=CraftingRecipe.consumeIngredients,CraftingRecipe.ConsumeAdditionalIngredients,Farmer.NotifyQuests,Farmer.cookedRecipe,Game1.stats.checkForCookingAchievements,Farmer.addItemToInventory,Game1.createItemDebris";
            return this.RememberTerminal(requestId, executionId, state, reasonCode, evidence);
        }
        finally
        {
            lease?.Dispose();
        }
    }

    private static bool TryResolveCookingRecipeId(string expectedRecipeId, out string recipeId, out string reasonCode)
    {
        if (CraftingRecipe.cookingRecipes is null)
        {
            recipeId = string.Empty;
            reasonCode = "cooking_recipes_unavailable";
            return false;
        }

        return TryResolveRecipeIdentity(CraftingRecipe.cookingRecipes.Keys, expectedRecipeId, out recipeId, out reasonCode);
    }

    /// <summary>
    /// Which lines of a recipe the bag is short of, as `(O)334x5/1` (wanted x required / held) joined by commas.
    ///
    /// <para>
    /// The engine's own <see cref="CraftingRecipe.recipeList"/> is the authority for what the recipe needs, and the
    /// farmer's inventory is the authority for what she holds; nothing here restates either. Measured
    /// `multiplayer-loop-59547c67`: seven `craft_item:craft_ingredients_missing` refusals whose detail carried only
    /// `ingredient_count=4`, so the answer said how many lines the recipe has and never which one she lacked - there was no
    /// step to take between two identical refusals.
    /// </para>
    /// </summary>
    internal static string DescribeMissingIngredients(
        CraftingRecipe recipe,
        IReadOnlyList<RecipeMaterialContainer>? containers = null)
    {
        Dictionary<string, int> held = new(StringComparer.Ordinal);
        foreach (KeyValuePair<string, int> line in recipe.recipeList)
            held[line.Key] = RecipeContainerAccess.CountCraftingIngredient(Game1.player, line.Key, containers);
        return DescribeMissing(recipe.recipeList, held);
    }

    /// <summary>
    /// The rule itself, over any requirement and any bag, so the words are provable without loading game content - the
    /// same split <see cref="TryResolveRecipeIdentity"/> uses for the identity rule.
    /// </summary>
    internal static string DescribeMissing(
        IReadOnlyDictionary<string, int> required,
        IReadOnlyDictionary<string, int> held)
    {
        List<string> missing = new();
        foreach (KeyValuePair<string, int> line in required)
        {
            held.TryGetValue(line.Key, out int inBag);
            if (inBag >= line.Value) continue;
            missing.Add($"{line.Key}x{line.Value}/{inBag}");
        }
        // Every line held and the recipe still refused would be a contradiction in the engine, not a shortfall; saying
        // `none` keeps that visible instead of printing an empty field that reads like a formatting bug.
        return missing.Count == 0 ? "none" : string.Join(",", missing);
    }

    /// <summary>
    /// The identity rule itself, over any live recipe-key set. Split out so the
    /// exact/alias/ambiguous/unknown semantics are provable without loading game
    /// content or mutating the static recipe table.
    /// </summary>
    internal static bool TryResolveRecipeIdentity(IEnumerable<string> liveRecipeKeys, string expectedRecipeId, out string recipeId, out string reasonCode)
    {
        recipeId = string.Empty;
        if (string.IsNullOrWhiteSpace(expectedRecipeId))
        {
            reasonCode = "recipe_unknown";
            return false;
        }
        if (liveRecipeKeys.Contains(expectedRecipeId, StringComparer.Ordinal))
        {
            recipeId = expectedRecipeId;
            reasonCode = "accepted";
            return true;
        }

        int matches = 0;
        foreach (string key in liveRecipeKeys)
        {
            if (!string.Equals(key.Replace(' ', '_'), expectedRecipeId, StringComparison.Ordinal))
                continue;
            matches++;
            recipeId = key;
        }
        if (matches == 1)
        {
            reasonCode = "accepted";
            return true;
        }
        recipeId = string.Empty;
        reasonCode = matches == 0 ? "recipe_unknown" : "recipe_identity_ambiguous";
        return false;
    }

    internal static string BuildCookingStationTargetId(GameLocation location, int x, int y, string stationKind)
    {
        string raw = $"{location.NameOrUniqueName}:{x},{y}:{stationKind}";
        return $"cooking_station_{Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(raw))).ToLowerInvariant()[..16]}";
    }

    /// <summary>
    /// The sendable identity for one live recipe key, or null when the key has
    /// none. The opaque-arg alphabet carries no spaces while many vanilla keys
    /// have them ("Fried Egg"), so the key's underscore form is offered only when
    /// TryResolveRecipeIdentity maps it back to this exact key - the rule the
    /// handler applies at dispatch, proved by the handler's own parser rather than
    /// a second copy of it. A key whose underscore form is still not wire-legal
    /// ("Wild Seeds (Sp)") has no sendable identity at all and is not published.
    /// </summary>
    internal static string? TryBuildWireRecipeIdentity(IEnumerable<string> liveRecipeKeys, string recipeKey)
    {
        string candidate = recipeKey.Replace(' ', '_');
        if (!BridgeProtocol.IsOpaqueId(candidate))
            return null;
        return TryResolveRecipeIdentity(liveRecipeKeys, candidate, out string resolved, out _)
            && string.Equals(resolved, recipeKey, StringComparison.Ordinal)
            ? candidate
            : null;
    }

}
