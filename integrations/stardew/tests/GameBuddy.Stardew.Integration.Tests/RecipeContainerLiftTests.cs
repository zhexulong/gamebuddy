using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using Netcode;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Network;
using StardewValley.Objects;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The lifted fridge/mini-fridge (cook_recipe) and Workbench-neighbor (craft_item) material containers,
/// the shared multi-container NetMutex helper, and discovery/execution parity.
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class RecipeContainerLiftTests
{
    private const long OtherPlayerId = 2002;

    [Fact]
    public void KitchenResolution_UsesUnlockedFridgeAndPlacedMiniFridges_AndExcludesOrdinaryChests()
    {
        using var context = RecipeTestContext.Create(withContent: false);
        RecipeProbeLocation location = context.Location;
        Chest fridge = NewChest();
        Chest miniFridge = NewChest(fridgeFlag: true);
        Chest ordinary = NewChest();
        location.SetFridge(fridge, 8, 8);
        context.PlaceChest(3, 2, miniFridge);
        context.PlaceChest(4, 2, ordinary);

        IReadOnlyList<RecipeMaterialContainer> containers = RecipeContainerAccess.ResolveKitchenMaterialContainers(location);

        containers.Select(container => container.Kind).Should().Equal("fridge", "mini_fridge");
        containers[0].Chest.Should().BeSameAs(fridge);
        containers[1].Chest.Should().BeSameAs(miniFridge);
        containers.Should().NotContain(container => ReferenceEquals(container.Chest, ordinary));

        location.LockFridge();
        RecipeContainerAccess.ResolveKitchenMaterialContainers(location)
            .Select(container => container.Kind)
            .Should().Equal(new[] { "mini_fridge" }, "the locked map fridge is excluded while placed mini-fridges remain available");
    }

    [Fact]
    public void WorkbenchResolution_UsesEightNeighbors_NoneOrBigChest_AndFridgeOnlyWhenItsTileIsANeighbor()
    {
        using var context = RecipeTestContext.Create(withContent: false);
        RecipeProbeLocation location = context.Location;
        context.StandAt(3, 4);
        context.PlaceWorkbench(3, 3);

        Chest neighborChest = NewChest();
        Chest bigChest = NewChest(special: Chest.SpecialChestTypes.BigChest);
        Chest shippingBin = NewChest(special: Chest.SpecialChestTypes.MiniShippingBin);
        Chest remoteChest = NewChest();
        Chest fridge = NewChest();
        context.PlaceChest(2, 4, neighborChest);
        context.PlaceChest(4, 4, bigChest);
        context.PlaceChest(2, 3, shippingBin);
        context.PlaceChest(10, 10, remoteChest);
        location.SetFridge(fridge, 4, 2);

        IReadOnlyList<RecipeMaterialContainer> containers = RecipeContainerAccess.ResolveWorkbenchMaterialContainers(location, 3, 3);

        containers.Select(container => container.Kind).Should().Equal("chest", "chest", "fridge");
        containers.Select(container => container.Chest).Should().Equal(neighborChest, bigChest, fridge);
        containers.Should().NotContain(container => ReferenceEquals(container.Chest, shippingBin));
        containers.Should().NotContain(container => ReferenceEquals(container.Chest, remoteChest));

        location.SetFridge(fridge, 8, 8);
        RecipeContainerAccess.ResolveWorkbenchMaterialContainers(location, 3, 3)
            .Select(container => container.Kind)
            .Should().Equal("chest", "chest");
    }

    [Fact]
    public void MultiContainerLock_ContentionReleasesLocallyHeldLock_AndLeavesOtherPlayersLockUntouched()
    {
        using var context = RecipeTestContext.Create(withContent: false);
        Chest first = context.PlaceChest(2, 2, NewChest());
        Chest second = context.PlaceChest(3, 2, NewChest());
        MutexOwner(first).Value = Game1.player.UniqueMultiplayerID;
        MutexOwner(second).Value = OtherPlayerId;

        BodySlot<LocalContainerLockSpec> slot = new();
        bool completed = false;
        LocalExecutionReceipt? remembered = null;
        LocalExecutionReceipt? outcome = ContainerLockOperations.AcquireAllOrWait(
            slot,
            "cook_recipe",
            "req_partial_contention",
            "exec_partial_contention",
            currentTick: 0,
            deadlineMs: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000,
            live => ContainerLockResolution.Ok(
                new[]
                {
                    new ContainerLockTarget("first", "chest", 2, 2, first),
                    new ContainerLockTarget("second", "chest", 3, 2, second),
                }),
            "first",
            "2,2",
            (_, _) =>
            {
                completed = true;
                return new LocalExecutionReceipt("exec_partial_contention", "req_partial_contention", ExecutionState.Succeeded, "done", 0, null);
            },
            (requestId, executionId, state, reasonCode, evidence) =>
                remembered = new LocalExecutionReceipt(executionId, requestId, state, reasonCode, 0, evidence),
            out ContainerLockLease? lease);
        using (lease)
        {
            lease.Should().BeNull();
            outcome!.State.Should().Be(ExecutionState.Rejected);
            outcome.ReasonCode.Should().Be("container_in_use");
            outcome.Evidence.Should().Contain("lock=held_by_other_player");
            completed.Should().BeFalse();
            slot.Peek().Should().BeNull();
            first.GetMutex().IsLocked().Should().BeFalse("a partial lock held by this actor must not leak on contention");
            MutexOwner(second).Value.Should().Be(OtherPlayerId, "the other player's lock must be left where it was");
            remembered!.State.Should().Be(ExecutionState.Rejected);
        }
    }

    [Fact]
    public void MultiContainerLock_AcquiresAllImmediately_AndReleasesAllOnDispose()
    {
        using var context = RecipeTestContext.Create(withContent: false);
        Chest first = context.PlaceChest(2, 2, NewChest());
        Chest second = context.PlaceChest(3, 2, NewChest());
        BodySlot<LocalContainerLockSpec> slot = new();

        LocalExecutionReceipt? outcome = ContainerLockOperations.AcquireAllOrWait(
            slot,
            "craft_item",
            "req_all_immediate",
            "exec_all_immediate",
            currentTick: 0,
            deadlineMs: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000,
            live => ContainerLockResolution.Ok(
                new[]
                {
                    new ContainerLockTarget("first", "chest", 2, 2, first),
                    new ContainerLockTarget("second", "chest", 3, 2, second),
                }),
            "first",
            "2,2",
            (_, _) => throw new InvalidOperationException("immediate acquisition must not queue a pending completion"),
            (requestId, executionId, state, reasonCode, evidence) =>
                new LocalExecutionReceipt(executionId, requestId, state, reasonCode, 0, evidence),
            out ContainerLockLease? lease);

        outcome.Should().BeNull();
        lease.Should().NotBeNull();
        first.GetMutex().IsLockHeld().Should().BeTrue();
        second.GetMutex().IsLockHeld().Should().BeTrue();
        slot.Peek().Should().BeNull();
        lease!.Dispose();
        first.GetMutex().IsLocked().Should().BeFalse();
        second.GetMutex().IsLocked().Should().BeFalse();
    }

    [Fact]
    public void MultiContainerLock_PendingGrantAcrossTicks_CompletesUnderAllLocks_AndReleasesAll()
    {
        using var context = RecipeTestContext.Create(withContent: false);
        Chest first = context.PlaceChest(2, 2, NewChest());
        Chest second = context.PlaceChest(3, 2, NewChest());
        BodySlot<LocalContainerLockSpec> slot = new();
        bool completedUnderBothLocks = false;
        LocalExecutionReceipt? remembered = null;

        context.JoinAsFarmhand();
        LocalExecutionReceipt? pending = ContainerLockOperations.AcquireAllOrWait(
            slot,
            "cook_recipe",
            "req_async_tick",
            "exec_async_tick",
            currentTick: 0,
            deadlineMs: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000,
            live => ContainerLockResolution.Ok(
                new[]
                {
                    new ContainerLockTarget("first", "chest", 2, 2, first),
                    new ContainerLockTarget("second", "chest", 3, 2, second),
                }),
            "first",
            "2,2",
            (_, _) =>
            {
                completedUnderBothLocks = first.GetMutex().IsLockHeld() && second.GetMutex().IsLockHeld();
                return new LocalExecutionReceipt("exec_async_tick", "req_async_tick", ExecutionState.Succeeded, "done", 0, null);
            },
            (requestId, executionId, state, reasonCode, evidence) =>
                remembered = new LocalExecutionReceipt(executionId, requestId, state, reasonCode, 0, evidence),
            out ContainerLockLease? pendingLease);
        using (pendingLease)
        {
            pendingLease.Should().BeNull();
            pending!.State.Should().Be(ExecutionState.Accepted);
            pending.Evidence.Should().Contain("phase=pending_native_mutex");
            slot.Peek().Should().NotBeNull();
        }

        MutexOwner(first).Value = Game1.player.UniqueMultiplayerID;
        MutexOwner(second).Value = Game1.player.UniqueMultiplayerID;
        ContainerLockOperations.Advance(
            slot,
            currentTick: 1,
            nowMs: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            advanceRevision: () => { },
            rememberTerminal: (requestId, executionId, state, reasonCode, evidence) =>
                remembered = new LocalExecutionReceipt(executionId, requestId, state, reasonCode, 1, evidence));

        completedUnderBothLocks.Should().BeTrue("the transaction runs only after every container lock is granted");
        slot.Peek().Should().BeNull();
        first.GetMutex().IsLocked().Should().BeFalse("the completion path releases every acquired lock");
        second.GetMutex().IsLocked().Should().BeFalse();
    }

    [Fact]
    public void MultiContainerLock_CancelReleasesHeldAndPendingLocks_AndLateGrantCannotLeak()
    {
        using var context = RecipeTestContext.Create(withContent: false);
        Chest held = context.PlaceChest(2, 2, NewChest());
        Chest pending = context.PlaceChest(3, 2, NewChest());
        MutexOwner(held).Value = Game1.player.UniqueMultiplayerID;
        BodySlot<LocalContainerLockSpec> slot = new();
        LocalExecutionReceipt? remembered = null;

        context.JoinAsFarmhand();
        LocalExecutionReceipt? outcome = ContainerLockOperations.AcquireAllOrWait(
            slot,
            "craft_item",
            "req_cancel_multi",
            "exec_cancel_multi",
            currentTick: 0,
            deadlineMs: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000,
            live => ContainerLockResolution.Ok(
                new[]
                {
                    new ContainerLockTarget("held", "chest", 2, 2, held),
                    new ContainerLockTarget("pending", "chest", 3, 2, pending),
                }),
            "held",
            "2,2",
            (_, _) => new LocalExecutionReceipt("exec_cancel_multi", "req_cancel_multi", ExecutionState.Succeeded, "done", 0, null),
            (requestId, executionId, state, reasonCode, evidence) =>
                remembered = new LocalExecutionReceipt(executionId, requestId, state, reasonCode, 0, evidence),
            out _);

        outcome!.State.Should().Be(ExecutionState.Accepted);
        held.GetMutex().IsLockHeld().Should().BeTrue();
        slot.Peek().Should().NotBeNull();

        ContainerLockOperations.AbortActive(
            slot,
            ExecutionState.Cancelled,
            "player_redirect",
            advanceRevision: () => { },
            rememberTerminal: (requestId, executionId, state, reasonCode, evidence) =>
                remembered = new LocalExecutionReceipt(executionId, requestId, state, reasonCode, 1, evidence));

        slot.Peek().Should().BeNull();
        remembered!.State.Should().Be(ExecutionState.Cancelled);
        held.GetMutex().IsLocked().Should().BeFalse("cancellation releases a lock already granted");
        pending.GetMutex().IsLocked().Should().BeFalse();

        MutexOwner(pending).Value = Game1.player.UniqueMultiplayerID;
        pending.GetMutex().Update(context.Location);
        pending.GetMutex().IsLocked().Should().BeFalse("a late grant after cancellation is released, never leaked");
    }

    [Fact]
    public void Cooking_KitchenFridgeMiniFridgeAndSeasoning_AreConsumedUnderReleasedLocks()
    {
        using var context = RecipeTestContext.Create(withContent: true);
        RecipeProbeLocation location = context.Location;
        context.SetKitchenTile(2, 2);
        context.StandAt(1, 2);
        (string recipeKey, CraftingRecipe recipe) = context.FindCookingRecipe();
        string ingredientKey = recipe.recipeList.Keys.Single();
        int ingredientCount = recipe.recipeList[ingredientKey];
        string ingredientQualified = QualifyIngredient(ingredientKey);

        Chest fridge = NewChest();
        Chest miniFridge = NewChest(fridgeFlag: true);
        location.SetFridge(fridge, 8, 8);
        context.PlaceChest(4, 2, miniFridge);
        context.AddToChest(miniFridge, ingredientQualified, ingredientCount + 1);
        context.AddToChest(fridge, "(O)917", 1);
        context.LearnCooking(recipeKey);
        ExecutionManager manager = context.NewManager("cook_recipe");
        string wireId = ExecutionManager.TryBuildWireRecipeIdentity(CraftingRecipe.cookingRecipes.Keys, recipeKey)!;

        LocalExecutionReceipt receipt = manager.RequestLocalCookRecipe(
            "req_cook_kitchen",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);

        receipt.State.Should().Be(ExecutionState.Succeeded, receipt.Evidence);
        receipt.ReasonCode.Should().Be("dish_cooked");
        receipt.Evidence.Should().Contain("quality=2");
        receipt.Evidence.Should().Contain("seasoning_used=True");
        context.ChestCount(fridge, "(O)917").Should().Be(0, "Qi Seasoning was read and consumed from the kitchen fridge");
        context.ChestCount(miniFridge, ingredientQualified).Should().Be(1,
            "the recipe ingredient was consumed from the mini-fridge, leaving the extra stack");
        context.PackCount(recipe.createItem().QualifiedItemId).Should().Be(recipe.numberProducedPerCraft);
        fridge.GetMutex().IsLocked().Should().BeFalse();
        miniFridge.GetMutex().IsLocked().Should().BeFalse();
    }

    [Fact]
    public void Cooking_CookoutKit_StaysBackpackOnly_AndNeverTouchesFridgeOrMiniFridge()
    {
        using var context = RecipeTestContext.Create(withContent: true);
        RecipeProbeLocation location = context.Location;
        context.PlaceCookoutKit(2, 2);
        context.StandAt(1, 2);
        (string recipeKey, CraftingRecipe recipe) = context.FindCookingRecipe();
        string ingredientKey = recipe.recipeList.Keys.Single();
        int ingredientCount = recipe.recipeList[ingredientKey];
        string ingredientQualified = QualifyIngredient(ingredientKey);

        Chest fridge = NewChest();
        Chest miniFridge = NewChest(fridgeFlag: true);
        location.SetFridge(fridge, 8, 8);
        context.PlaceChest(4, 2, miniFridge);
        context.AddToChest(miniFridge, ingredientQualified, ingredientCount);
        context.AddToChest(fridge, "(O)917", 1);
        context.LearnCooking(recipeKey);
        ExecutionManager manager = context.NewManager("cook_recipe");
        string wireId = ExecutionManager.TryBuildWireRecipeIdentity(CraftingRecipe.cookingRecipes.Keys, recipeKey)!;

        LocalExecutionReceipt unavailable = manager.RequestLocalCookRecipe(
            "req_cook_cookout_missing",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
        unavailable.State.Should().Be(ExecutionState.Rejected);
        unavailable.ReasonCode.Should().Be("recipe_ingredients_unavailable",
            "a cookout kit has no fridge or mini-fridge material containers");
        context.ChestCount(miniFridge, ingredientQualified).Should().Be(ingredientCount);
        context.ChestCount(fridge, "(O)917").Should().Be(1);

        context.PutInPack(ingredientQualified, ingredientCount, slot: 0);
        context.EmptyHands();
        LocalExecutionReceipt cooked = manager.RequestLocalCookRecipe(
            "req_cook_cookout_backpack",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);

        cooked.State.Should().Be(ExecutionState.Succeeded, cooked.Evidence);
        cooked.ReasonCode.Should().Be("dish_cooked");
        cooked.Evidence.Should().Contain("quality=0");
        cooked.Evidence.Should().Contain("seasoning_used=False");
        context.ChestCount(miniFridge, ingredientQualified).Should().Be(ingredientCount);
        context.ChestCount(fridge, "(O)917").Should().Be(1);
    }

    [Fact]
    public void Crafting_WorkbenchNeighborContainers_ConsumeAcrossSources_AndReleaseEveryLock()
    {
        using var context = RecipeTestContext.Create(withContent: true);
        RecipeProbeLocation location = context.Location;
        context.StandAt(3, 4);
        context.PlaceWorkbench(3, 3);
        (string recipeKey, CraftingRecipe recipe) = context.FindCraftingRecipe();
        string ingredientKey = recipe.recipeList.Keys.Single();
        int ingredientCount = recipe.recipeList[ingredientKey];
        string ingredientQualified = QualifyIngredient(ingredientKey);

        List<Chest> containers = new();
        Chest fridge = NewChest();
        location.SetFridge(fridge, 4, 2);
        containers.Add(fridge);
        foreach ((int x, int y) in new[] { (2, 4), (4, 4), (2, 3), (4, 3), (2, 2), (3, 2) })
            containers.Add(context.PlaceChest(x, y, NewChest()));
        context.AddToChest(fridge, ingredientQualified, ingredientCount);
        foreach (Chest container in containers.Skip(1))
            context.AddToChest(container, "(O)390", 1);
        context.LearnCrafting(recipeKey);
        ExecutionManager manager = context.NewManager("craft_item");
        string wireId = ExecutionManager.TryBuildWireRecipeIdentity(CraftingRecipe.craftingRecipes.Keys, recipeKey)!;

        LocalExecutionReceipt receipt = manager.RequestLocalCraftItem(
            "req_craft_workbench",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);

        receipt.State.Should().Be(ExecutionState.Succeeded, receipt.Evidence);
        receipt.ReasonCode.Should().Be("crafted_item_created");
        receipt.Evidence.Should().Contain("materials_consumed_exactly=true");
        receipt.Evidence.Should().Contain($"ingredients={ingredientKey}:{ingredientCount}>0");
        context.ChestCount(fridge, ingredientQualified).Should().Be(0);
        context.PackCount(recipe.createItem().QualifiedItemId).Should().BeGreaterThanOrEqualTo(recipe.numberProducedPerCraft);
        containers.Should().OnlyContain(container => !container.GetMutex().IsLocked(), "every Workbench material lock is released");
    }

    [Fact]
    public void Crafting_WorkbenchContention_RefusesByName_AndConsumesNothing()
    {
        using var context = RecipeTestContext.Create(withContent: true);
        RecipeProbeLocation location = context.Location;
        context.StandAt(3, 4);
        context.PlaceWorkbench(3, 3);
        (string recipeKey, CraftingRecipe recipe) = context.FindCraftingRecipe();
        string ingredientKey = recipe.recipeList.Keys.Single();
        int ingredientCount = recipe.recipeList[ingredientKey];
        string ingredientQualified = QualifyIngredient(ingredientKey);

        Chest freeChest = context.PlaceChest(2, 4, NewChest());
        Chest busyChest = context.PlaceChest(4, 4, NewChest());
        context.AddToChest(busyChest, ingredientQualified, ingredientCount);
        MutexOwner(busyChest).Value = OtherPlayerId;
        context.LearnCrafting(recipeKey);
        ExecutionManager manager = context.NewManager("craft_item");
        string wireId = ExecutionManager.TryBuildWireRecipeIdentity(CraftingRecipe.craftingRecipes.Keys, recipeKey)!;

        LocalExecutionReceipt receipt = manager.RequestLocalCraftItem(
            "req_craft_contention",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("container_in_use");
        receipt.Evidence.Should().Contain("lock=held_by_other_player");
        context.ChestCount(busyChest, ingredientQualified).Should().Be(ingredientCount);
        freeChest.GetMutex().IsLocked().Should().BeFalse("no partial lock leaks on a multi-container refusal");
        MutexOwner(busyChest).Value.Should().Be(OtherPlayerId);
        context.PackCount(recipe.createItem().QualifiedItemId).Should().Be(0);
    }

    [Fact]
    public void Crafting_WorkbenchPendingLocks_CompleteAcrossTicks_AndReleaseEveryLock()
    {
        using var context = RecipeTestContext.Create(withContent: true);
        RecipeProbeLocation location = context.Location;
        context.StandAt(3, 4);
        context.PlaceWorkbench(3, 3);
        (string recipeKey, CraftingRecipe recipe) = context.FindCraftingRecipe();
        string ingredientKey = recipe.recipeList.Keys.Single();
        int ingredientCount = recipe.recipeList[ingredientKey];
        string ingredientQualified = QualifyIngredient(ingredientKey);

        Chest first = context.PlaceChest(2, 4, NewChest());
        Chest second = context.PlaceChest(4, 4, NewChest());
        context.AddToChest(first, ingredientQualified, ingredientCount);
        context.LearnCrafting(recipeKey);
        context.JoinAsFarmhand();
        ExecutionManager manager = context.NewManager("craft_item");
        string wireId = ExecutionManager.TryBuildWireRecipeIdentity(CraftingRecipe.craftingRecipes.Keys, recipeKey)!;

        LocalExecutionReceipt accepted = manager.RequestLocalCraftItem(
            "req_craft_pending",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
        accepted.State.Should().Be(ExecutionState.Accepted);
        accepted.Evidence.Should().Contain("phase=pending_native_mutex");

        MutexOwner(first).Value = Game1.player.UniqueMultiplayerID;
        MutexOwner(second).Value = Game1.player.UniqueMultiplayerID;
        context.TickManager(manager);

        manager.TryGetReceipt("req_craft_pending", out LocalExecutionReceipt terminal).Should().BeTrue();
        terminal.State.Should().Be(ExecutionState.Succeeded, terminal.Evidence);
        terminal.ReasonCode.Should().Be("crafted_item_created");
        context.ChestCount(first, ingredientQualified).Should().Be(0);
        context.PackCount(recipe.createItem().QualifiedItemId).Should().BeGreaterThanOrEqualTo(recipe.numberProducedPerCraft);
        first.GetMutex().IsLocked().Should().BeFalse();
        second.GetMutex().IsLocked().Should().BeFalse();
    }

    [Fact]
    public void Crafting_NoWorkbench_KeepsSynchronousBackpackOnlyPath()
    {
        using var context = RecipeTestContext.Create(withContent: true);
        (string recipeKey, CraftingRecipe recipe) = context.FindCraftingRecipe();
        string ingredientKey = recipe.recipeList.Keys.Single();
        int ingredientCount = recipe.recipeList[ingredientKey];
        string ingredientQualified = QualifyIngredient(ingredientKey);

        Chest nearChest = context.PlaceChest(2, 2, NewChest());
        context.AddToChest(nearChest, ingredientQualified, ingredientCount);
        context.LearnCrafting(recipeKey);
        context.JoinAsFarmhand();
        ExecutionManager manager = context.NewManager("craft_item");
        string wireId = ExecutionManager.TryBuildWireRecipeIdentity(CraftingRecipe.craftingRecipes.Keys, recipeKey)!;

        LocalExecutionReceipt missing = manager.RequestLocalCraftItem(
            "req_craft_no_workbench_missing",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
        missing.State.Should().Be(ExecutionState.Rejected, "no Workbench means the nearby chest is not a material source");
        missing.ReasonCode.Should().Be("craft_ingredients_missing");
        context.ChestCount(nearChest, ingredientQualified).Should().Be(ingredientCount);

        context.PutInPack(ingredientQualified, ingredientCount, slot: 0);
        LocalExecutionReceipt crafted = manager.RequestLocalCraftItem(
            "req_craft_no_workbench_backpack",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
        crafted.State.Should().Be(ExecutionState.Succeeded, crafted.Evidence);
        crafted.ReasonCode.Should().Be("crafted_item_created");
        crafted.Evidence.Should().Contain("materials_consumed_exactly=true");
    }

    [Fact]
    public void Cooking_CancelPendingLocks_ReleasesPartialAndDoesNotCook()
    {
        using var context = RecipeTestContext.Create(withContent: true);
        RecipeProbeLocation location = context.Location;
        context.SetKitchenTile(2, 2);
        context.StandAt(1, 2);
        (string recipeKey, CraftingRecipe recipe) = context.FindCookingRecipe();
        string ingredientKey = recipe.recipeList.Keys.Single();
        int ingredientCount = recipe.recipeList[ingredientKey];
        string ingredientQualified = QualifyIngredient(ingredientKey);

        Chest fridge = NewChest();
        Chest miniFridge = NewChest(fridgeFlag: true);
        location.SetFridge(fridge, 8, 8);
        context.PlaceChest(4, 2, miniFridge);
        context.AddToChest(miniFridge, ingredientQualified, ingredientCount);
        MutexOwner(fridge).Value = Game1.player.UniqueMultiplayerID;
        context.LearnCooking(recipeKey);
        context.JoinAsFarmhand();
        ExecutionManager manager = context.NewManager("cook_recipe");
        string wireId = ExecutionManager.TryBuildWireRecipeIdentity(CraftingRecipe.cookingRecipes.Keys, recipeKey)!;

        LocalExecutionReceipt accepted = manager.RequestLocalCookRecipe(
            "req_cook_cancel",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
        accepted.State.Should().Be(ExecutionState.Accepted);
        fridge.GetMutex().IsLockHeld().Should().BeTrue();

        LocalExecutionReceipt cancelled = manager.Cancel("req_cook_cancel", accepted.ExecutionId, "player_redirect");

        cancelled.State.Should().Be(ExecutionState.Cancelled);
        fridge.GetMutex().IsLocked().Should().BeFalse("cancel releases every acquired container lock");
        miniFridge.GetMutex().IsLocked().Should().BeFalse();
        context.ChestCount(miniFridge, ingredientQualified).Should().Be(ingredientCount, "cancellation consumed no ingredient");
        context.PackCount(recipe.createItem().QualifiedItemId).Should().Be(0);
    }

    [Fact]
    public void Discovery_AndExecution_AgreeForKitchenFridgeAndCookoutKit()
    {
        using var context = RecipeTestContext.Create(withContent: true);
        RecipeProbeLocation location = context.Location;
        context.SetKitchenTile(2, 2);
        context.StandAt(1, 2);
        (string recipeKey, CraftingRecipe recipe) = context.FindCookingRecipe();
        string ingredientKey = recipe.recipeList.Keys.Single();
        int ingredientCount = recipe.recipeList[ingredientKey];
        string ingredientQualified = QualifyIngredient(ingredientKey);

        Chest fridge = NewChest();
        location.SetFridge(fridge, 8, 8);
        context.AddToChest(fridge, ingredientQualified, ingredientCount);
        context.LearnCooking(recipeKey);
        string wireId = ExecutionManager.TryBuildWireRecipeIdentity(CraftingRecipe.cookingRecipes.Keys, recipeKey)!;

        BridgeRecipeTarget kitchenRow = FarmhandTargetDiscovery.DiscoverCookingRecipeTargets(context.Actor)
            .Should().ContainSingle(target => target.TargetId == wireId).Subject;
        kitchenRow.IngredientsAvailable.Should().BeTrue("the kitchen fridge satisfies the recipe");
        kitchenRow.MissingIngredients.Should().BeEmpty();

        ExecutionManager manager = context.NewManager("cook_recipe");
        LocalExecutionReceipt cooked = manager.RequestLocalCookRecipe(
            "req_cook_discovery_kitchen",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
        cooked.State.Should().Be(ExecutionState.Succeeded, cooked.Evidence);

        location.ClearActionTile(2, 2);
        context.PlaceCookoutKit(2, 2);
        context.EmptyHands();
        context.AddToChest(fridge, ingredientQualified, ingredientCount);
        BridgeRecipeTarget cookoutRow = FarmhandTargetDiscovery.DiscoverCookingRecipeTargets(context.Actor)
            .Should().ContainSingle(target => target.TargetId == wireId).Subject;
        cookoutRow.IngredientsAvailable.Should().BeFalse("a cookout kit ignores the fridge");
        cookoutRow.MissingIngredients.Should().ContainSingle(missing => missing.Held == 0 && missing.Needed == ingredientCount);

        LocalExecutionReceipt refused = manager.RequestLocalCookRecipe(
            "req_cook_discovery_cookout",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
        refused.State.Should().Be(ExecutionState.Rejected);
        refused.ReasonCode.Should().Be("recipe_ingredients_unavailable");
    }

    [Fact]
    public void Discovery_AndExecution_AgreeForWorkbenchAndNoWorkbench()
    {
        using var context = RecipeTestContext.Create(withContent: true);
        RecipeProbeLocation location = context.Location;
        context.StandAt(3, 4);
        context.PlaceWorkbench(3, 3);
        (string recipeKey, CraftingRecipe recipe) = context.FindCraftingRecipe();
        string ingredientKey = recipe.recipeList.Keys.Single();
        int ingredientCount = recipe.recipeList[ingredientKey];
        string ingredientQualified = QualifyIngredient(ingredientKey);

        Chest chest = context.PlaceChest(2, 4, NewChest());
        context.AddToChest(chest, ingredientQualified, ingredientCount);
        context.LearnCrafting(recipeKey);
        string wireId = ExecutionManager.TryBuildWireRecipeIdentity(CraftingRecipe.craftingRecipes.Keys, recipeKey)!;

        BridgeRecipeTarget workbenchRow = FarmhandTargetDiscovery.DiscoverCraftingRecipeTargets(context.Actor)
            .Should().ContainSingle(target => target.TargetId == wireId).Subject;
        workbenchRow.IngredientsAvailable.Should().BeTrue("the adjacent Workbench chest satisfies the recipe");
        workbenchRow.MissingIngredients.Should().BeEmpty();

        ExecutionManager manager = context.NewManager("craft_item");
        LocalExecutionReceipt crafted = manager.RequestLocalCraftItem(
            "req_craft_discovery_workbench",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
        crafted.State.Should().Be(ExecutionState.Succeeded, crafted.Evidence);

        location.objects.Remove(new Vector2(3, 3));
        context.AddToChest(chest, ingredientQualified, ingredientCount);
        BridgeRecipeTarget backpackRow = FarmhandTargetDiscovery.DiscoverCraftingRecipeTargets(context.Actor)
            .Should().ContainSingle(target => target.TargetId == wireId).Subject;
        backpackRow.IngredientsAvailable.Should().BeFalse("without a Workbench the chest is not an ingredient source");
        backpackRow.MissingIngredients.Should().ContainSingle(missing => missing.Held == 0 && missing.Needed == ingredientCount);

        LocalExecutionReceipt refused = manager.RequestLocalCraftItem(
            "req_craft_discovery_no_workbench",
            wireId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
        refused.State.Should().Be(ExecutionState.Rejected);
        refused.ReasonCode.Should().Be("craft_ingredients_missing");
    }

    private static string QualifyIngredient(string ingredientKey) =>
        ingredientKey.StartsWith("(", StringComparison.Ordinal) ? ingredientKey : $"(O){ingredientKey}";

    private static Chest NewChest(bool fridgeFlag = false, Chest.SpecialChestTypes special = Chest.SpecialChestTypes.None)
    {
        var chest = new Chest();
        chest.playerChest.Value = true;
        chest.globalInventoryId.Value = null;
        chest.ItemId = fridgeFlag ? "216" : "130";
        chest.bigCraftable.Value = fridgeFlag;
        chest.fridge.Value = fridgeFlag;
        chest.SpecialChestType = special;
        return chest;
    }

    private static NetLong MutexOwner(Chest chest) =>
        (NetLong)typeof(NetMutex).GetField("owner", BindingFlags.Instance | BindingFlags.NonPublic)!
            .GetValue(chest.GetMutex())!;

    private sealed class RecipeProbeLocation : GameLocation
    {
        private Chest? fridge;
        private Point? fridgePosition;

        internal void SetFridge(Chest chest, int x, int y)
        {
            this.fridge = chest;
            this.fridgePosition = new Point(x, y);
            chest.TileLocation = new Vector2(x, y);
        }

        internal void LockFridge() => this.fridgePosition = null;

        internal void ClearActionTile(int x, int y) => this.map.GetLayer("Buildings")!.Tiles[x, y] = null!;

        public override Chest? GetFridge(bool onlyUnlocked = true) =>
            !onlyUnlocked || this.fridgePosition is not null ? this.fridge : null;

        public override Point? GetFridgePosition() => this.fridgePosition;
    }

    private sealed class RecipeTestContext : IDisposable
    {
        private readonly ActionRunnerHarness harness;
        private readonly byte multiplayerModeBefore;
        private readonly xTile.Tiles.TileSheet tileSheet;

        private RecipeTestContext(bool withContent)
        {
            this.multiplayerModeBefore = Game1.multiplayerMode;
            this.harness = ActionRunnerHarness.Create(withContent: withContent);
            this.Location = new RecipeProbeLocation();
            var map = new xTile.Map();
            var layerSize = new xTile.Dimensions.Size(16, 16);
            var tileSize = new xTile.Dimensions.Size(64, 64);
            map.AddLayer(new xTile.Layers.Layer("Back", map, layerSize, tileSize));
            map.AddLayer(new xTile.Layers.Layer("Buildings", map, layerSize, tileSize));
            map.AddLayer(new xTile.Layers.Layer("Front", map, layerSize, tileSize));
            this.Location.map = map;
            this.tileSheet = new xTile.Tiles.TileSheet("probe", map, "Maps/spring_outdoorsTileSheet", tileSize, tileSize);
            map.AddTileSheet(this.tileSheet);
            typeof(GameLocation)
                .GetField("name", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(this.Location, new NetString("ProbeKitchen"));
            Game1._locationLookup ??= new Dictionary<string, GameLocation>(StringComparer.OrdinalIgnoreCase);
            Game1._locationLookup["ProbeKitchen"] = this.Location;
            typeof(Game1)
                .GetField("instanceGameLocation", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(Game1.game1, this.Location);
            this.Actor.currentLocation = this.Location;
            foreach (string fieldName in new[] { "cookingRecipes", "craftingRecipes", "recipesCooked" })
            {
                FieldInfo field = typeof(Farmer)
                    .GetField(fieldName, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!;
                if (field.GetValue(this.Actor) is null)
                    field.SetValue(this.Actor, new NetStringDictionary<int, NetInt>());
            }
            this.ResetActor();
        }

        internal RecipeProbeLocation Location { get; }

        internal Farmer Actor => this.harness.Actor;

        internal static RecipeTestContext Create(bool withContent) => new(withContent);

        internal void JoinAsFarmhand() => Game1.multiplayerMode = 1;

        internal ExecutionManager NewManager(params string[] actionIds) =>
            this.harness.World.NewExecutionManager(actionIds);

        internal void TickManager(ExecutionManager manager) => this.harness.Tick(manager);

        internal void StandAt(int x, int y) => this.harness.World.StandAt(x, y);

        internal void EmptyHands()
        {
            for (int slot = 0; slot < this.Actor.Items.Count; slot++)
            {
                if (this.Actor.Items[slot] is null)
                {
                    this.Actor.CurrentToolIndex = slot;
                    return;
                }
            }
            this.Actor.CurrentToolIndex = 0;
        }

        internal Chest PlaceChest(int x, int y, Chest chest)
        {
            chest.TileLocation = new Vector2(x, y);
            this.Location.objects[new Vector2(x, y)] = chest;
            return chest;
        }

        internal void PlaceWorkbench(int x, int y)
        {
            var workbench = new Workbench();
            workbench.Name = "Workbench";
            workbench.Category = -9;
            workbench.ItemId = "208";
            workbench.bigCraftable.Value = true;
            workbench.TileLocation = new Vector2(x, y);
            typeof(Item).GetField("_qualifiedItemId", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!
                .SetValue(workbench, "(BC)208");
            this.Location.objects[new Vector2(x, y)] = workbench;
        }

        internal void PlaceCookoutKit(int x, int y)
        {
            var kit = new StardewValley.Object();
            kit.Name = "Cookout Kit";
            kit.Category = -9;
            kit.ItemId = "278";
            kit.bigCraftable.Value = true;
            kit.TileLocation = new Vector2(x, y);
            typeof(Item).GetField("_qualifiedItemId", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!
                .SetValue(kit, "(BC)278");
            this.Location.objects[new Vector2(x, y)] = kit;
        }

        internal void SetKitchenTile(int x, int y)
        {
            xTile.Layers.Layer layer = this.Location.map.GetLayer("Buildings")!;
            var tile = new xTile.Tiles.StaticTile(layer, this.tileSheet, xTile.Tiles.BlendMode.Alpha, 0);
            tile.Properties["Action"] = "kitchen";
            layer.Tiles[x, y] = tile;
        }

        internal void AddToChest(Chest chest, string qualifiedItemId, int stack) =>
            chest.Items.Add(ItemRegistry.Create(qualifiedItemId, stack));

        internal void PutInPack(string qualifiedItemId, int stack, int slot)
        {
            while (this.Actor.Items.Count <= slot) this.Actor.Items.Add(null!);
            this.Actor.Items[slot] = ItemRegistry.Create(qualifiedItemId, stack);
        }

        internal int PackCount(string qualifiedItemId)
        {
            int total = 0;
            for (int slot = 0; slot < this.Actor.Items.Count; slot++)
            {
                Item? item = this.Actor.Items[slot];
                if (item is not null && string.Equals(item.QualifiedItemId, qualifiedItemId, StringComparison.Ordinal))
                    total += item.Stack;
            }
            return total;
        }

        internal int ChestCount(Chest chest, string qualifiedItemId)
        {
            int total = 0;
            for (int slot = 0; slot < chest.Items.Count; slot++)
            {
                Item? item = chest.Items[slot];
                if (item is not null && string.Equals(item.QualifiedItemId, qualifiedItemId, StringComparison.Ordinal))
                    total += item.Stack;
            }
            return total;
        }

        internal void LearnCooking(string recipeKey)
        {
            this.Actor.cookingRecipes.Clear();
            this.Actor.cookingRecipes.Add(recipeKey, 0);
        }

        internal void LearnCrafting(string recipeKey)
        {
            this.Actor.craftingRecipes.Clear();
            this.Actor.craftingRecipes.Add(recipeKey, 0);
        }

        internal (string Key, CraftingRecipe Recipe) FindCookingRecipe()
        {
            foreach (string key in CraftingRecipe.cookingRecipes!.Keys.OrderBy(key => key, StringComparer.Ordinal))
            {
                if (key == "Moss Soup") continue;
                CraftingRecipe recipe = new(key, isCookingRecipe: true);
                if (!IsSimpleSingleIngredient(recipe)) continue;
                return (key, recipe);
            }
            throw new InvalidOperationException("no single-ingredient positive-id cooking recipe is loaded");
        }

        internal (string Key, CraftingRecipe Recipe) FindCraftingRecipe()
        {
            foreach (string key in CraftingRecipe.craftingRecipes!.Keys.OrderBy(key => key, StringComparer.Ordinal))
            {
                CraftingRecipe recipe = new(key, isCookingRecipe: false);
                if (!string.Equals(recipe.name, key, StringComparison.Ordinal) || !IsSimpleSingleIngredient(recipe)) continue;
                return (key, recipe);
            }
            throw new InvalidOperationException("no single-ingredient positive-id crafting recipe is loaded");
        }

        private static bool IsSimpleSingleIngredient(CraftingRecipe recipe)
        {
            if (recipe.recipeList.Count != 1 || recipe.numberProducedPerCraft < 1) return false;
            KeyValuePair<string, int> line = recipe.recipeList.First();
            return line.Value >= 1
                && !line.Key.StartsWith("-", StringComparison.Ordinal)
                && int.TryParse(line.Key, NumberStyles.None, CultureInfo.InvariantCulture, out int id)
                && id > 0;
        }

        private void ResetActor()
        {
            this.Actor.cookingRecipes.Clear();
            this.Actor.craftingRecipes.Clear();
            this.Actor.recipesCooked.Clear();
            for (int slot = 0; slot < this.Actor.Items.Count; slot++)
                this.Actor.Items[slot] = null!;
            this.Actor.CurrentToolIndex = 0;
        }

        public void Dispose()
        {
            Game1.multiplayerMode = this.multiplayerModeBefore;
            this.harness.Dispose();
        }
    }
}
