using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using Microsoft.Xna.Framework;
using Netcode;
using StardewValley;
using StardewValley.Network;
using StardewValley.Objects;
using Xunit;
using Xunit.Abstractions;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// STAGE C SPIKE C1 VERDICT: the stock headless second Farmer does not run the engine's native update without
/// reconstructing private base-class Character NetFields. Under the plan's own stop rule (heavy reflection or a
/// pseudo-lock means degrade), the dual-actor headless lane is not claimed: deterministic single-actor interleaving
/// stays in the headless runner and real multiplayer contention belongs to the existing paired runner. The NetMutex
/// half is still measured so the verdict has evidence, not assumption.
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class HeadlessDualActorSpikeTests
{
    private static readonly GameTime Frame = new(TimeSpan.Zero, TimeSpan.FromMilliseconds(16));
    private readonly ITestOutputHelper output;

    public HeadlessDualActorSpikeTests(ITestOutputHelper output)
    {
        this.output = output;
    }

    [Fact]
    public void SpikeC1_SecondFarmerNativeUpdateIsUnavailableWithoutPrivateBaseClassShims()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer("Mika", x: 3, y: 2, id: 1002, facing: 1);
        FieldInfo movementField = typeof(Farmer)
            .GetField("movementDirections", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!;
        var movement = movementField.GetValue(other) as List<int>;
        if (movement is null)
        {
            movement = new List<int>();
            movementField.SetValue(other, movement);
        }
        movement.Add(1);
        Exception? failure = Record.Exception(() => other.update(Frame, world.Farm));
        this.output.WriteLine(
            "spike_c1_verdict=downgrade_to_deterministic_single_actor_and_real_paired_runner;" +
            $"second_farmer_update={(failure is null ? "ran" : failure.GetType().Name)}");
        failure.Should().BeOfType<NullReferenceException>(
            "the stock second Farmer lacks private base Character net state; patching that would be the reflective pseudo-actor the Stage C stop rule rejects");
        other.Position.X.Should().Be(3 * 64 + 8, "no native movement may be claimed from a failed update");
    }

    [Fact]
    public void SpikeC1_ChestNetMutexEnforcesOwnerExclusionWhenItsEngineFieldsExist()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer actor = world.Actor;
        Farmer other = world.PlaceOtherFarmer("Mika", x: 3, y: 2, id: 1002, facing: 3);
        var chest = (Chest)FormatterServices.GetUninitializedObject(typeof(Chest));
        typeof(Chest).GetField("mutex", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(chest, new NetMutex());
        typeof(Chest).GetField("specialChestType", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(chest, new NetEnum<Chest.SpecialChestTypes>());
        typeof(Chest).GetField("globalInventoryId", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(chest, new NetString());
        typeof(Game1).GetField("_player", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, actor);
        NetMutex mutex = chest.GetMutex();

        int acquiredA = 0;
        int failedB = 0;
        mutex.RequestLock(() => acquiredA += 1, () => { });
        mutex.Update(world.Farm.farmers);
        mutex.IsLocked().Should().BeTrue("player A's lock request is applied by the real NetMutex.Update when IsMasterGame");
        mutex.IsLockHeld().Should().BeTrue();

        typeof(Game1).GetField("_player", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, other);
        mutex.RequestLock(() => { }, () => failedB += 1);
        mutex.Update(world.Farm.farmers);
        failedB.Should().Be(1, "player B's RequestLock must fail synchronously while player A owns the real mutex");
        mutex.IsLockHeld().Should().BeFalse();

        typeof(Game1).GetField("_player", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, actor);
        mutex.ReleaseLock();
        mutex.Update(world.Farm.farmers);
        mutex.IsLocked().Should().BeFalse();
        mutex.RequestLock(() => acquiredA += 1, () => { });
        mutex.Update(world.Farm.farmers);
        acquiredA.Should().Be(2, "a released mutex can be acquired again");
    }
}
