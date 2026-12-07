using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// GATE - the wire never carries a floor that does not exist.
///
/// <para>
/// MEASURED <c>multiplayer-loop-5216d7f2</c> (2026-12-07): a fresh save's farmhand has <c>deepestMineLevel = 0</c>, the
/// Mod published <c>0</c>, and the Host - reading the field the way the engine does, where level 0 does not exist and
/// absence is the surface - refused the whole snapshot (<c>invalid_snapshot:deepestMineLevel</c>) and closed the bridge
/// three seconds after the join. The check lives on the producer's projection rather than on a snapshot constructed
/// inside the game, because the number that broke it needs no game to reproduce: it is what the engine reports before
/// anyone has been underground.
/// </para>
/// </summary>
public sealed class MineDepthWireTests
{
    [Fact]
    public void Surface_publishes_no_floor_rather_than_zero()
    {
        // RED BEFORE THE FIX: the controller forwarded `player.deepestMineLevel`, so this read 0 and the Host refused
        // the frame that carried it.
        MineDepthWire.DeepestFloor(0).Should().BeNull("level 0 does not exist; absence is the surface");
    }

    [Fact]
    public void A_reached_floor_is_published_unchanged()
    {
        MineDepthWire.DeepestFloor(1).Should().Be(1);
        MineDepthWire.DeepestFloor(15).Should().Be(15);
        MineDepthWire.DeepestFloor(245).Should().Be(245);
    }

    [Fact]
    public void A_negative_reading_is_not_a_floor_either()
    {
        // The engine reports no negative depth today. If it ever did, forwarding the number would hit the same refusal,
        // so the projection answers "no floor" rather than publishing a value no reader can interpret.
        MineDepthWire.DeepestFloor(-1).Should().BeNull();
    }
}
