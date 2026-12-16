using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class ChestColorAndTextSignDiscoveryTests
{
    [Fact]
    public void ADyedChestPublishesOneColorAcrossChestsAndColorTargetsAndUndyedStaysQuiet()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.FreeOnePackSlot();
        world.PlaceOrdinaryChest(x: 2, y: 2, items: new[] { new TargetFamilyCompletenessTests.ChestItem("(O)472", 1) });
        var chest = (StardewValley.Objects.Chest)world.Farm.objects[new Vector2(2, 2)];
        chest.playerChoiceColor.Value = new Color(119, 191, 255);
        world.StandAt(1, 2);

        BridgeChestState chestRow = world.ChestStates().Single(row => row.X == 2 && row.Y == 2);
        BridgeColorTarget colorRow = ((IReadOnlyList<BridgeColorTarget>)world.DiscoverFamily("DiscoverColorTargets"))
            .Single(row => row.X == 2 && row.Y == 2);

        chestRow.Color.Should().Be("119,191,255");
        colorRow.Color.Should().Be(chestRow.Color, "the two reading families share one colour producer");

        chest.playerChoiceColor.Value = Color.Black;
        world.ChestStates().Single(row => row.X == 2 && row.Y == 2).Color.Should().BeNull("an undyed chest keeps the old silence");
    }

    [Fact]
    public void ATextSignPublishesItsVisibleTextAndLegacySignKeepsDisplayItemSemantics()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        var textSign = new StardewValley.Object { Name = "Text Sign", Category = 0, ItemId = "TextSign" };
        typeof(Item).GetField("_qualifiedItemId", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public)!
            .SetValue(textSign, "(BC)TextSign");
        typeof(StardewValley.Object).GetProperty("SignText")!.SetValue(textSign, "门口蓝莓箱");
        world.Farm.objects[new Vector2(3, 2)] = textSign;
        world.StandAt(2, 2);

        IReadOnlyList<BridgeSignTarget> rows = FarmhandTargetDiscovery.DiscoverSignTargets(world.Actor);

        BridgeSignTarget row = rows.Should().ContainSingle(entry => entry.X == 3 && entry.Y == 2).Subject;
        row.SignText.Should().Be("门口蓝莓箱");
        row.HasDisplayItem.Should().BeFalse("a text sign is not the display-item sign action's target");
    }
}
