using System.Reflection;
using System.Runtime.Serialization;
using System.Text.RegularExpressions;
using FluentAssertions;
using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Handlers;
using Netcode;
using StardewValley;
using StardewValley.Network;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Pins the admission contract that replaced the single-player fixture guard.
///
/// The retired guard (<c>Context.IsMultiplayer || !Game1.IsMasterGame || ...</c>)
/// structurally refused the AI Farmhand client: <c>Game1.IsMasterGame</c> is false
/// on a farmhand client, so every one of these actions returned
/// <c>native_local_player_required</c> in the topology the companion is meant to run in.
///
/// Admission is now proven from the scope-bound actor: a resolver-supplied actor whose
/// <c>UniqueMultiplayerID</c> matches <c>executionScope.PlayerId</c> is admitted; a
/// mismatched identity fails closed with <c>execution_scope_mismatch</c>; an absent
/// actor fails closed with <c>world_not_ready</c>.
///
/// The first case is the discriminating one. It proves the request passed the scope
/// check and went on to game-state validation (<c>player_not_actionable</c>), which the
/// retired guard could never reach in a shared world.
///
/// Coverage is not sampled: the parameterised set is compared against the set derived
/// from the Mod source (<see cref="CoveredActionSet_EqualsTheSourceDerivedGuardedActionSet"/>),
/// so a guard added to, removed from, or re-dispatched within these partials fails here.
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the pins here assert on repository source text because the native seam they cover cannot load in a headless runner, while the rest of the class constructs and calls product code for real; keeping both in one file keeps each pin beside the behaviour it protects.
public sealed class ScopeBoundActorAdmissionTests
{
    private const string ScopePlayerId = "1001";

    /// <summary>
    /// The controller partials whose shared-world admission guard commit
    /// <c>98fe750</c> replaced with the scope-bound actor proof; together they hold
    /// every <c>TryGetBoundActor</c> admission site that commit migrated. Movement and
    /// Expression keep their own raw-actor guards (different reason codes, no
    /// <c>player_not_actionable</c> stage) and are deliberately outside this probe.
    /// </summary>
    private static readonly string[] MigratedControllerPartials =
    {
        "farmhandexecutioncontroller.containeractions.cs",
        "farmhandexecutioncontroller.cookingactions.cs",
        "farmhandexecutioncontroller.crabpotactions.cs",
        "farmhandexecutioncontroller.craftingactions.cs",
        "farmhandexecutioncontroller.farmingconstructionactions.cs",
        "farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
        "farmhandexecutioncontroller.resourcetoolactions.cs",
        "farmhandexecutioncontroller.treesaplingmossactions.cs",
        "farmhandexecutioncontroller.gatheringactions.cs",
        "farmhandexecutioncontroller.movementactions.cs",
        "farmhandexecutioncontroller.shippingactions.cs",
    };

    [Theory]
    [InlineData("break_resource_clump")]
    [InlineData("break_rock")]
    [InlineData("chest_retrieve")]
    [InlineData("chest_store")]
    [InlineData("chop_stump")]
    [InlineData("chop_tree")]
    [InlineData("clear_tree_sapling")]
    [InlineData("harvest_tree_moss")]
    [InlineData("clear_hoedirt")]
    [InlineData("collect_crab_pot_output")]
    [InlineData("cook_recipe")]
    [InlineData("craft_item")]
    [InlineData("cut_weeds")]
    [InlineData("cut_grass")]
    [InlineData("dig_artifact_spot")]
    [InlineData("machine_collect_output")]
    [InlineData("machine_load")]
    [InlineData("plant_sapling")]
    [InlineData("refill_watering_can")]
    [InlineData("scythe_crop")]
    [InlineData("sweep_scythe")]
    public void MatchingActorIdentity_IsAdmitted_AndRejectedOnlyByGameState(string action)
        => Run(action, actorId: long.Parse(ScopePlayerId))
            .Should().Be("cutscene_active",
                "a scope-matching actor clears admission and is refused BY GAME STATE, which this probe makes"
                + " inert with eventUp=true - and that hold is now NAMED rather than reported as the"
                + " anonymous player_not_actionable that once covered five different holds");

    /// <summary>
    /// The same discriminating case for the admissions that carry a world/location
    /// readiness check after the identity proof. A scope-matching actor clears the
    /// guard and is then refused by that readiness check, so the observable code is
    /// the readiness code rather than <c>player_not_actionable</c>. Most admissions
    /// report <c>world_not_ready</c>; a few report a more specific location code
    /// (<c>farm_required</c>, <c>animal_house_not_available</c>), which is why the
    /// expected code is a parameter rather than hard-coded.
    /// </summary>
    [Theory]
    [InlineData("bait_crab_pot", "world_not_ready")]
    [InlineData("clear_debris", "world_not_ready")]
    [InlineData("collect_animal_product", "world_not_ready")]
    [InlineData("equip_tool", "world_not_ready")]
    [InlineData("feed_animal", "animal_house_not_available")]
    [InlineData("fertilize_tile", "world_not_ready")]
    [InlineData("harvest_crop", "world_not_ready")]
    [InlineData("interact_npc_with_item", "world_not_ready")]
    [InlineData("machine_inspect", "world_not_ready")]
    [InlineData("npc_relationship", "world_not_ready")]
    [InlineData("pet_animal", "world_not_ready")]
    [InlineData("pet_farm_animal", "world_not_ready")]
    [InlineData("place_crab_pot", "farm_required")]
    [InlineData("place_wood_fence", "farm_required")]
    [InlineData("plant_seed", "world_not_ready")]
    [InlineData("till_soil", "world_not_ready")]
    [InlineData("use_item", "world_not_ready")]
    [InlineData("water_crop", "world_not_ready")]
    [InlineData("enter_exit", "world_not_ready")]
    [InlineData("move_to_tile", "world_not_ready")]
    [InlineData("pickup_forage", "world_not_ready")]
    [InlineData("pickup_item", "world_not_ready")]
    [InlineData("ship_item", "farm_required")]
    [InlineData("travel", "world_not_ready")]
    [InlineData("ride_minecart", "world_not_ready")]
    public void MatchingActorIdentity_ClearsTheGuard_AndIsRefusedByReadiness(string action, string expectedReasonCode)
        => Run(action, actorId: long.Parse(ScopePlayerId))
            .Should().Be(expectedReasonCode,
                "a scope-matching actor must clear the identity guard and reach the readiness check");

    [Theory]
    [InlineData("bait_crab_pot")]
    [InlineData("break_resource_clump")]
    [InlineData("break_rock")]
    [InlineData("chest_retrieve")]
    [InlineData("chest_store")]
    [InlineData("chop_stump")]
    [InlineData("chop_tree")]
    [InlineData("clear_tree_sapling")]
    [InlineData("harvest_tree_moss")]
    [InlineData("clear_debris")]
    [InlineData("clear_hoedirt")]
    [InlineData("collect_animal_product")]
    [InlineData("collect_crab_pot_output")]
    [InlineData("cook_recipe")]
    [InlineData("craft_item")]
    [InlineData("cut_weeds")]
    [InlineData("cut_grass")]
    [InlineData("dig_artifact_spot")]
    [InlineData("equip_tool")]
    [InlineData("feed_animal")]
    [InlineData("fertilize_tile")]
    [InlineData("harvest_crop")]
    [InlineData("interact_npc_with_item")]
    [InlineData("machine_collect_output")]
    [InlineData("machine_inspect")]
    [InlineData("machine_load")]
    [InlineData("npc_relationship")]
    [InlineData("pet_animal")]
    [InlineData("pet_farm_animal")]
    [InlineData("place_crab_pot")]
    [InlineData("place_wood_fence")]
    [InlineData("plant_sapling")]
    [InlineData("plant_seed")]
    [InlineData("refill_watering_can")]
    [InlineData("scythe_crop")]
    [InlineData("sweep_scythe")]
    [InlineData("till_soil")]
    [InlineData("use_item")]
    [InlineData("water_crop")]
    [InlineData("enter_exit")]
    [InlineData("move_to_tile")]
    [InlineData("pickup_forage")]
    [InlineData("pickup_item")]
    [InlineData("ship_item")]
    [InlineData("travel")]
    [InlineData("ride_minecart")]
    public void MismatchedActorIdentity_FailsClosed(string action)
        => Run(action, actorId: 2002L)
            .Should().Be("execution_scope_mismatch",
                "an actor outside the execution scope must never act");

    [Theory]
    [InlineData("bait_crab_pot")]
    [InlineData("break_resource_clump")]
    [InlineData("break_rock")]
    [InlineData("chest_retrieve")]
    [InlineData("chest_store")]
    [InlineData("chop_stump")]
    [InlineData("chop_tree")]
    [InlineData("clear_tree_sapling")]
    [InlineData("harvest_tree_moss")]
    [InlineData("clear_debris")]
    [InlineData("clear_hoedirt")]
    [InlineData("collect_animal_product")]
    [InlineData("collect_crab_pot_output")]
    [InlineData("cook_recipe")]
    [InlineData("craft_item")]
    [InlineData("cut_weeds")]
    [InlineData("cut_grass")]
    [InlineData("dig_artifact_spot")]
    [InlineData("equip_tool")]
    [InlineData("feed_animal")]
    [InlineData("fertilize_tile")]
    [InlineData("harvest_crop")]
    [InlineData("interact_npc_with_item")]
    [InlineData("machine_collect_output")]
    [InlineData("machine_inspect")]
    [InlineData("machine_load")]
    [InlineData("npc_relationship")]
    [InlineData("pet_animal")]
    [InlineData("pet_farm_animal")]
    [InlineData("place_crab_pot")]
    [InlineData("place_wood_fence")]
    [InlineData("plant_sapling")]
    [InlineData("plant_seed")]
    [InlineData("refill_watering_can")]
    [InlineData("scythe_crop")]
    [InlineData("sweep_scythe")]
    [InlineData("till_soil")]
    [InlineData("use_item")]
    [InlineData("water_crop")]
    [InlineData("enter_exit")]
    [InlineData("move_to_tile")]
    [InlineData("pickup_forage")]
    [InlineData("pickup_item")]
    [InlineData("ship_item")]
    [InlineData("travel")]
    [InlineData("ride_minecart")]
    public void AbsentActor_FailsClosed(string action)
        => Run(action, actorId: null)
            .Should().Be("world_not_ready",
                "admission never proceeds without a resolved actor");

    [Fact]
    public void Admission_DoesNotConsultTheRetiredSinglePlayerTopologyGuard()
    {
        MigratedControllerPartials.Should().HaveCount(11,
            "the retired-token scan must keep covering every controller partial that carries a scope-bound admission site");

        foreach (string partial in MigratedControllerPartials)
        {
            string controller = File.ReadAllText(ControllerRelative(partial));

            controller.Should().NotContain("native_local_player_required",
                $"{partial} must not resurrect the retired single-player guard in any action admission path");
            controller.Should().NotContain("!Game1.IsMasterGame",
                $"Game1.IsMasterGame is false on the AI Farmhand client, so {partial} cannot gate companion admission on it");
        }
    }

    /// <summary>
    /// The seam's authorization members ARE the proof the derivation follows. Each proves the scope-bound actor before
    /// it reads the world, and each names the readiness its callers are expected to observe - so the seven request
    /// halves that delegate to them cannot lose the guard without a line of their own changing.
    /// </summary>
    [Fact]
    public void TheTileTargetSeamAuthorizesTheActorBeforeItReadsTheWorld()
    {
        string seam = File.ReadAllText(ControllerRelative("farmhandexecutioncontroller.tiletargetrequest.cs"));

        foreach ((string declaration, string readiness) in new[]
                 {
                     ("private TileTargetRefusal? AuthorizeActorOnReadyWorld()", "\"world_not_ready\""),
                     ("private TileTargetRefusal? AuthorizeActorOnFarmstead()", "\"farm_required\""),
                 })
        {
            string body = MemberBody(seam, declaration);
            int proof = body.IndexOf("this.TryGetBoundActor(", StringComparison.Ordinal);
            int world = body.IndexOf(readiness, StringComparison.Ordinal);

            proof.Should().BeGreaterThanOrEqualTo(0, $"{declaration} must prove the scope-bound actor");
            world.Should().BeGreaterThanOrEqualTo(0, $"{declaration} must name the readiness it refuses for");
            proof.Should().BeLessThan(
                world,
                "authorization precedes the world read: a caller outside the execution scope is refused for that reason, "
                    + "not for where it happens to be standing");
            body.Should().Contain(
                "new TileTargetRefusal(",
                $"{declaration} answers a refusal value, so the terminal stays the seam's to publish");
            body.Should().NotContain(
                "RememberTerminal(",
                $"{declaration} must not publish a terminal of its own: one seam owns that step for every caller");
        }
    }

    /// <summary>
    /// The parameterised actions are exactly the actions whose handler dispatch
    /// reaches a <c>RequestLocal*</c> body that proves the scope-bound actor. Both
    /// sides are derived from source (and from the theory attributes themselves), so a
    /// new guard, a removed guard, or a re-dispatched action cannot pass unnoticed.
    ///
    /// The matching-actor case splits in two because the observable reason code
    /// depends on whether the admission carries a readiness gate after the identity
    /// proof; together the two halves must still equal the full derived set.
    /// </summary>
    [Fact]
    public void CoveredActionSet_EqualsTheSourceDerivedGuardedActionSet()
    {
        IReadOnlySet<string> expected = GuardedDispatchedActions();
        string rendered = string.Join(", ", expected.OrderBy(id => id, StringComparer.Ordinal));

        expected.Should().NotBeEmpty("the Mod source must still hold scope-bound admission sites");

        IReadOnlySet<string> reachesGameState =
            TheoryInlineDataActions(nameof(MatchingActorIdentity_IsAdmitted_AndRejectedOnlyByGameState));
        IReadOnlySet<string> refusedByReadiness =
            TheoryInlineDataActions(nameof(MatchingActorIdentity_ClearsTheGuard_AndIsRefusedByReadiness));

        reachesGameState.Should().NotIntersectWith(refusedByReadiness,
            "a matching actor can only observe one reason code per action");
        reachesGameState.Union(refusedByReadiness).Should().BeEquivalentTo(expected,
            $"the two matching-actor theories together must parameterise every action whose handler dispatch reaches a guarded RequestLocal* body (derived set: {rendered})");

        foreach (string theory in new[]
                 {
                     nameof(MismatchedActorIdentity_FailsClosed),
                     nameof(AbsentActor_FailsClosed),
                 })
        {
            TheoryInlineDataActions(theory).Should().BeEquivalentTo(expected,
                $"{theory} must parameterise every action whose handler dispatch reaches a guarded RequestLocal* body (derived set: {rendered})");
        }
    }

    private static string Run(string action, long? actorId)
    {
        bool eventUpBefore = Game1.eventUp;
        try
        {
            // Keep the game state inert so the only variable under test is admission.
            Game1.eventUp = true;
            ExecutionManager executions = Create(action, actorId);
            IFarmhandActionHandler handler = CreateHandler(executions, action);
            long deadline = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;
            LocalExecutionReceipt receipt = handler.Execute(
                new BridgeExecutionRequest($"probe_{action}", $"probe_{action}", action, Args(action), 1, deadline),
                executions);
            return receipt.ReasonCode;
        }
        finally
        {
            Game1.eventUp = eventUpBefore;
        }
    }

    /// <summary>
    /// Selects the handler from the registration catalog's dispatch group — the same
    /// group ModEntry composes the production router from — instead of a second,
    /// hand-maintained action-to-handler table.
    /// </summary>
    private static IFarmhandActionHandler CreateHandler(ExecutionManager executions, string action)
    {
        FarmhandActionHandlerGroup? group = FarmhandActionCatalog.Registrations
            .Single(registration => registration.ActionId == action)
            .HandlerGroup;

        return group switch
        {
            FarmhandActionHandlerGroup.Farming => new FarmingActionHandler(executions),
            FarmhandActionHandlerGroup.MachinesAndAnimals => new MachineAndAnimalActionHandler(executions),
            FarmhandActionHandlerGroup.ResourceTools => new ResourceToolActionHandler(executions),
            FarmhandActionHandlerGroup.Gathering => new GatheringActionHandler(executions),
            FarmhandActionHandlerGroup.Movement => new MovementActionHandler(executions),
            _ => throw new InvalidOperationException(
                $"{action} is not dispatched through a handler group covered by this admission probe (group: {group?.ToString() ?? "none"})."),
        };
    }

    private static ExecutionManager Create(string action, long? actorId)
    {
        var scope = new BridgeScope("stardew", "save_probe", "world_probe", ScopePlayerId, "companion_probe");
        var publication = FarmhandCapabilityPublication.Initial(
            new HashSet<string>(StringComparer.Ordinal) { action });
        var executions = new ExecutionManager(
            new DummyMonitor(),
            () => publication,
            executionJournal: new FarmhandExecutionJournal(new ProbePersistence()),
            executionScope: scope);

        Farmer? actor = null;
        if (actorId is not null)
        {
            actor = (Farmer)FormatterServices.GetUninitializedObject(typeof(Farmer));
            typeof(Farmer)
                .GetField("uniqueMultiplayerID", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(actor, new NetLong(actorId.Value));
            // WIA admission reads the per-tick disposition (WorldModel.ReadFacts),
            // so a probe Farmer must supply every NetField it touches.
            typeof(Farmer)
                .GetField("netStamina", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(actor, new NetFloat(270f));
            typeof(Farmer)
                .GetField("usingTool", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(actor, new NetBool(false));
            typeof(Farmer)
                .GetField("toolPower", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(actor, new NetInt(0));
            ProbeFarmerSprite.Attach(actor);
        }

        executions.SetTestActorResolver(() => actor);
        return executions;
    }

    /// <summary>
    /// One entry per action, in the exact argument shape its handler dispatch passes
    /// to the <c>RequestLocal*</c> body. There is no catch-all: an action added to a
    /// theory without its dispatch shape fails loudly instead of probing a guess.
    /// </summary>
    private static BridgeExecutionArgs Args(string action) => action switch
    {
            // farmhandexecutioncontroller.containeractions.cs: chestId, expectedQualifiedItemId.
            "chest_store" => new BridgeExecutionArgs { ChestId = "chest_0123456789abcdef", ExpectedQualifiedItemId = "(O)24" },
            "chest_retrieve" => new BridgeExecutionArgs { ChestId = "chest_0123456789abcdef", ExpectedQualifiedItemId = "(O)24" },
        // recipe-only: expectedTargetId.
        "cook_recipe" => new BridgeExecutionArgs { ExpectedTargetId = "Fried_Egg" },
        "craft_item" => new BridgeExecutionArgs { ExpectedTargetId = "Torch" },
        // x, y, expectedTargetId.
        "collect_crab_pot_output" => new BridgeExecutionArgs { X = 12, Y = 9, ExpectedTargetId = "collect_crab_pot_0123456789abcdef" },
        "machine_collect_output" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedTargetId = "machine_target_1" },
        // slot, x, y, expectedTargetId.
        "refill_watering_can" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "refill_target_1" },
        "scythe_crop" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "scythe_target_1" },
        "chop_tree" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "target_1" },
        "break_rock" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "rock_target_1" },
        "dig_artifact_spot" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "artifact_target_1" },
        "clear_hoedirt" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "hoedirt_target_1" },
        "chop_stump" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "stump_target_1" },
        "clear_tree_sapling" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "wild_tree_sapling_target_1" },
        "harvest_tree_moss" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "mossy_tree_target_1" },
        "cut_weeds" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "weed_target_1" },
        "cut_grass" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "grass_target_1" },
        // No `slot` and no target id: the scythe comes from the action's own claim, and the arc covers a SET of
        // occupants, so one occupant's opaque id could not describe it.
        "sweep_scythe" => new BridgeExecutionArgs { X = 5, Y = 5 },
        // slot, x, y, expectedQualifiedItemId, expectedTargetId.
        "plant_sapling" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 2, ExpectedQualifiedItemId = "(O)309", ExpectedTargetId = "sapling_target_1" },
        "machine_load" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedQualifiedItemId = "(O)433", ExpectedTargetId = "machine_target_1" },
        // B-class admissions, in their own dispatch argument shapes.
        "till_soil" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedTargetId = "soil_target_1" },
        "water_crop" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedTargetId = "crop_target_1" },
        "plant_seed" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 2, ExpectedQualifiedItemId = "(O)472", ExpectedTargetId = "seed_target_1" },
        "fertilize_tile" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 2, ExpectedQualifiedItemId = "(O)368", ExpectedTargetId = "fertilizer_target_1" },
        "harvest_crop" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedQualifiedItemId = "(O)24", ExpectedTargetId = "harvest_target_1" },
        "clear_debris" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "debris_target_1" },
        // No `slot`: the clump's own native switch decides which tool the handler selects.
        "break_resource_clump" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedTargetId = "debris_target_1" },
        "place_wood_fence" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedQualifiedItemId = "(O)322", ExpectedTargetId = "fence_target_1" },
        "place_crab_pot" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedQualifiedItemId = "(O)710", ExpectedTargetId = "crab_pot_target_1" },
        "bait_crab_pot" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedQualifiedItemId = "(O)685", ExpectedTargetId = "bait_target_1" },
        "machine_inspect" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedTargetId = "machine_target_1" },
        "npc_relationship" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedTargetId = "npc_relationship_1" },
        "pet_animal" => new BridgeExecutionArgs { X = 9, Y = 10, ExpectedTargetId = "pet_target_1" },
        "pet_farm_animal" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedTargetId = "farm_animal_target_1" },
        "collect_animal_product" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "animal_product_target_1" },
        "feed_animal" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "feed_trough_target_1" },
        "use_item" => new BridgeExecutionArgs { Slot = 2, ExpectedQualifiedItemId = "(O)24" },
        "equip_tool" => new BridgeExecutionArgs { Tool = "axe" },
        "interact_npc_with_item" => new BridgeExecutionArgs { X = 5, Y = 5, Slot = 2, ExpectedQualifiedItemId = "(O)128", ExpectedTargetId = "npc_relationship_1" },
        "pickup_forage" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedQualifiedItemId = "(O)18", ExpectedTargetId = "forage_target_1" },
        "pickup_item" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedQualifiedItemId = "(O)24", ExpectedTargetId = "item_target_1" },
        "ship_item" => new BridgeExecutionArgs { X = 71, Y = 14, ExpectedQualifiedItemId = "(O)24", ExpectedTargetId = "shipping_bin_0123456789abcdef" },
        // Movement: source tile + destination tile.
        "move_to_tile" => new BridgeExecutionArgs { X = 5, Y = 5 },
        "enter_exit" => new BridgeExecutionArgs { X = 5, Y = 5 },
        "travel" => new BridgeExecutionArgs { X = 5, Y = 5 },
        // ride_minecart names the STATION tile plus one advertised ride; the raw
        // shape is what matters here, not the published identity.
        "ride_minecart" => new BridgeExecutionArgs { X = 5, Y = 5, ExpectedTargetId = "minecart_0123456789abcdef" },
        _ => throw new ArgumentOutOfRangeException(nameof(action), action, "no dispatch argument shape is recorded for this action"),
    };

    /// <summary>
    /// Actions whose handler dispatch reaches a <c>RequestLocal*</c> method declared in
    /// one of the migrated partials with a <c>TryGetBoundActor</c> call in its body.
    /// </summary>
    private static IReadOnlySet<string> GuardedDispatchedActions()
    {
        HashSet<string> guardedMethods = new(StringComparer.Ordinal);
        foreach (string partial in MigratedControllerPartials)
        {
            List<(string Method, string Body)> declared = DeclaredRequestMethods(File.ReadAllText(ControllerRelative(partial))).ToList();
            foreach ((string method, string body) in declared)
            {
                // Two admissible forms during convergence. A body is guarded when it
                // still carries the inline scope-bound actor proof, or when it delegates
                // the whole mechanical admission to a shared helper (which performs that
                // same proof): `AdmitExecution` for a body that proves its scope first,
                // `AdmitLocalExecution` for the identity-preamble form that admits at
                // the top. Without those forms the derivation would report a converged
                // family as unguarded and the completeness assertion below would silently
                // shrink.
                if (body.Contains("TryGetBoundActor(", StringComparison.Ordinal)
                    || body.Contains("AdmitExecution(", StringComparison.Ordinal)
                    || body.Contains("AdmitLocalExecution(", StringComparison.Ordinal)
                    || TileTargetSeamAuthorization.IsMatch(body)
                    // The seam IS the mechanical admission in every form it takes, so a site that hands it its gate, its
                    // reach and its body delegates the identity preamble and the admission together. That includes the
                    // form that hands `authorize: null` - it admits at the top, exactly like `AdmitLocalExecution`, and
                    // a matching actor therefore reaches the game state. Reading only the forms that name a proof
                    // reported a converged family as unguarded and made the completeness assertion below shrink
                    // silently.
                    || body.Contains("this.RequestLocalTileTarget(", StringComparison.Ordinal))
                    guardedMethods.Add(method);
            }

            // A one-line wrapper delegates to a shared admission site instead of
            // repeating the proof: enter_exit, travel and ride_minecart all front
            // a shared guarded body. Resolving that delegation is what keeps this
            // derivation honest — reading only the wrapper's own body would report an
            // inherited proof as absent and silently shrink the guarded set.
            foreach ((string method, string body) in declared)
            {
                if (guardedMethods.Contains(method))
                    continue;

                foreach (Match call in DelegatedRequestCall.Matches(body))
                {
                    if (guardedMethods.Contains(call.Groups[1].Value))
                    {
                        guardedMethods.Add(method);
                        break;
                    }
                }
            }
        }

        HashSet<string> actions = new(StringComparer.Ordinal);
        foreach (string handlerFile in Directory.GetFiles(HandlersDirectoryRelative(), "*.cs"))
        {
            foreach (Match dispatch in DispatchEntry.Matches(File.ReadAllText(handlerFile)))
            {
                // Argument-validated-first actions prove the actor only after validating
                // their own arguments, so a matching actor observes a validation code
                // rather than a state code, and even a mismatched actor never reaches the
                // proof. They are a different admission shape with their own coverage and
                // are deliberately outside this identity-then-state probe.
                if (ArgumentValidatedFirstActions.Contains(dispatch.Groups[1].Value))
                    continue;

                if (guardedMethods.Contains(dispatch.Groups[2].Value))
                    actions.Add(dispatch.Groups[1].Value);
            }
        }

        return actions;
    }

    /// <summary>The brace-balanced body of one member, found by its exact declaration text.</summary>
    private static string MemberBody(string source, string declaration)
    {
        int start = source.IndexOf(declaration, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"{declaration} must exist");
        int opening = source.IndexOf('{', start);
        int depth = 0;
        for (int cursor = opening; cursor < source.Length; cursor++)
        {
            if (source[cursor] == '{') depth++;
            else if (source[cursor] == '}' && --depth == 0) return source[opening..(cursor + 1)];
        }

        throw new InvalidOperationException($"{declaration} has unbalanced braces");
    }

    /// <summary>Splits a controller partial into its indent-4 members and keeps the ones declaring a <c>RequestLocal*</c> method.</summary>
    private static IEnumerable<(string Method, string Body)> DeclaredRequestMethods(string source)
    {
        MatchCollection memberStarts = MemberStart.Matches(source);
        for (int index = 0; index < memberStarts.Count; index++)
        {
            int start = memberStarts[index].Index;
            int end = index + 1 < memberStarts.Count ? memberStarts[index + 1].Index : source.Length;
            string member = source[start..end];
            Match name = RequestMethodName.Match(member);
            if (name.Success)
                yield return (name.Groups[1].Value, member);
        }
    }

    /// <summary>The <c>[InlineData]</c> action ids carried by one theory method.</summary>
    private static IReadOnlySet<string> TheoryInlineDataActions(string theory)
    {
        MethodInfo? method = typeof(ScopeBoundActorAdmissionTests).GetMethod(theory);
        method.Should().NotBeNull($"the admission theory {theory} must exist");

        return method!.GetCustomAttributesData()
            .Where(attribute => attribute.AttributeType == typeof(InlineDataAttribute))
            .Select(attribute => InlineDataAction(attribute))
            .ToHashSet(StringComparer.Ordinal);
    }

    /// <summary>
    /// <c>InlineData</c> is <c>params object[]</c>, so the action id arrives inside the
    /// argument array. Some theories carry a second parameter (e.g. the expected
    /// reason code), so only the first element is the action id.
    /// </summary>
    private static string InlineDataAction(CustomAttributeData attribute)
    {
        object? value = attribute.ConstructorArguments[0].Value;
        return value is IReadOnlyCollection<CustomAttributeTypedArgument> array
            ? (string)array.First().Value!
            : (string)value!;
    }

    private static string ControllerRelative(string fileName) => RepositoryRelative("integrations/stardew", fileName);

    private static string HandlersDirectoryRelative() => SearchUpward(Path.Combine("integrations/stardew", "Handlers"), Directory.Exists);

    /// <summary>Tests run from either the project or the bin output directory; walk up until the source file is found.</summary>
    private static string RepositoryRelative(params string[] parts) => SearchUpward(Path.Combine(parts), File.Exists);

    private static string SearchUpward(string relative, Func<string, bool> exists)
    {
        string[] starts = { AppContext.BaseDirectory, Environment.CurrentDirectory };
        foreach (string start in starts)
        {
            DirectoryInfo? dir = new(start);
            for (int depth = 0; dir is not null && depth < 12; depth++, dir = dir.Parent)
            {
                string candidate = Path.Combine(dir.FullName, relative);
                if (exists(candidate))
                {
                    return candidate;
                }
            }
        }

        throw new FileNotFoundException($"repository path not found: {relative}");
    }

    /// <summary>C# member declaration at class-body indentation.</summary>
    private static readonly Regex MemberStart = new(
        @"(?m)^    (?:public|private|internal|protected)\s",
        RegexOptions.CultureInvariant);

    private static readonly Regex RequestMethodName = new(
        @"\b(RequestLocal\w+)\s*\(",
        RegexOptions.CultureInvariant);

    /// <summary>
    /// Actions that validate their own arguments before authorizing the actor. Their
    /// reason codes carry no admission stage, so they are outside the
    /// identity-then-state shape this probe pins.
    /// </summary>
    private static readonly HashSet<string> ArgumentValidatedFirstActions = new(StringComparer.Ordinal)
    {
        "face_direction",
        "express_emote",
    };

    /// <summary>
    /// The tile-target seam's authorization argument. A request half that hands the seam one of these has not given up
    /// the scope-bound actor proof - it has moved it one hop away, into the seam - so the derivation follows the
    /// delegate the same way it follows a wrapper, and <see cref="TheTileTargetSeamAuthorizesTheActorBeforeItReadsTheWorld"/>
    /// holds the members themselves to the proof.
    /// </summary>
    private static readonly Regex TileTargetSeamAuthorization = new(
        @"this[.]RequestLocalTileTarget((?s:.*?))authorize:\s*this[.](AuthorizeActorOn\w+)",
        RegexOptions.CultureInvariant);

    /// <summary>A delegation to another <c>Request*</c> admission site.</summary>
    private static readonly Regex DelegatedRequestCall = new(
        @"this[.](Request\w+)\s*\(",
        RegexOptions.CultureInvariant);

    /// <summary>Handler dispatch entry: <c>"action_id" =&gt; this.executions.RequestLocalBody(</c>.</summary>
    private static readonly Regex DispatchEntry = new(
        @"""([a-z0-9_]+)""\s*=>\s*this\.executions\.(RequestLocal\w+)",
        RegexOptions.CultureInvariant);

    private sealed class ProbePersistence : IModGlobalDataPersistence
    {
        private FarmhandExecutionJournalState? state;
        public FarmhandExecutionJournalState? Read(string key) => this.state;
        public bool TryWrite(string key, FarmhandExecutionJournalState value)
        {
            this.state = value;
            return true;
        }
    }
}
