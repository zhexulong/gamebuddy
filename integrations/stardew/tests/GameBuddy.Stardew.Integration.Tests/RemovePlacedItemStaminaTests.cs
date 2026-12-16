using System;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using StardewValley;
using StardewValley.Tools;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class RemovePlacedItemStaminaTests
{
    private const string TwigQualifiedItemId = "(O)294";

    [Fact]
    public void AConcreteTwigIsNotRefusedAsIfItWereATwelveSwingSupplyCrate()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(8, 8);
        harness.World.PutToolInPackSlot(0, typeof(Axe), "(T)Axe", upgradeLevel: 0);
        StardewValley.Object twig = harness.World.PlaceObjectAt(8, 7, TwigQualifiedItemId, "Twig", category: -999);
        string targetId = ExecutionManager.BuildPlacedItemTargetId(harness.Farm, 8, 7, twig);
        Game1.player.Stamina = 16f;

        LocalExecutionReceipt receipt = harness.Manager("remove_placed_item")
            .RequestLocalRemovePlacedItem("twig_at_sixteen_stamina", 0, 8, 7, targetId,
                harness.Deadline());

        receipt.ReasonCode.Should().NotBe("insufficient_stamina", "a 16-stamina twig is one swing, not a twelve-swing crate");
        receipt.State.Should().NotBe(ExecutionState.Rejected, receipt.Evidence);
        receipt.Evidence.Should().NotContain("swings_worst_case=12");
    }

    [Fact]
    public void ASupplyCrateStillKeepsItsTwelveSwingWorstCase()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(8, 8);
        harness.World.PutToolInPackSlot(0, typeof(Axe), "(T)Axe", upgradeLevel: 0);
        StardewValley.Object crate = harness.World.PlaceObjectAt(8, 7, "(BC)250", "SupplyCrate", category: 0);
        string targetId = ExecutionManager.BuildPlacedItemTargetId(harness.Farm, 8, 7, crate);
        Game1.player.Stamina = 16f;

        LocalExecutionReceipt receipt = harness.Manager("remove_placed_item")
            .RequestLocalRemovePlacedItem("crate_at_sixteen_stamina", 0, 8, 7, targetId,
                harness.Deadline());

        receipt.State.Should().Be(ExecutionState.Rejected, receipt.Evidence);
        receipt.ReasonCode.Should().Be("insufficient_stamina");
        receipt.Evidence.Should().Contain("swings_worst_case=12");
    }
}
