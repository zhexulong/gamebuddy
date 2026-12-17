using System;
using FluentAssertions;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Monsters;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class CombatFeasibilityTests
{
    [Fact]
    public void ARealGreenSlimeCanBeConstructedAndTickedInTheHeadlessWorld()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(2, 2);
        GreenSlime slime = harness.SpawnGreenSlime(3, 2);

        Action act = () => harness.TickMonsters();

        act.Should().NotThrow("the real Monster.update path must be drivable headless");
        slime.DamageToFarmer.Should().BeGreaterThan(0, "the shipped Data/Monsters row gave it real damage");
        slime.Health.Should().BeGreaterThan(0, "the shipped Data/Monsters row gave it a real health pool");
    }

    [Fact]
    public void ARealGreenSlimeOverlapRunsTheRealFarmerDamagePath()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(2, 2);
        harness.PrepareActorForDamage(100);
        GreenSlime slime = harness.SpawnGreenSlime(2, 2);
        slime.Position = Game1.player.Position;

        int damage = 0;
        Action act = () => damage = harness.ApplyContactDamage();

        act.Should().NotThrow("the engine's own contact-damage branch must be drivable headless");
        damage.Should().BeGreaterThan(0, "the real Farmer.checkDamage path paid real HP");
        Game1.player.health.Should().Be(100 - damage);
        Game1.player.temporarilyInvincible.Should().BeTrue("the engine's own invulnerability window opened after the hit");
    }

    [Fact]
    public void TheSameMonsterScenarioIsDeterministicUnderAFixedSeed()
    {
        string Run(int seed)
        {
            using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
            harness.SetRandomSeed(seed);
            harness.World.StandAt(2, 2);
            harness.PrepareActorForDamage(100);
            GreenSlime slime = harness.SpawnGreenSlime(5, 2);
            for (int frame = 0; frame < 12; frame++)
            {
                harness.TickMonsters();
                harness.ApplyContactDamage();
            }
            return $"{slime.Position}:{Game1.player.health}";
        }

        Run(7).Should().Be(Run(7), "a fixed seed and fixed ticks must reproduce the combat state");
    }
}
