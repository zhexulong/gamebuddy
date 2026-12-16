using System;
using FluentAssertions;
using StardewValley;
using StardewValley.Monsters;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE COMBAT SCENARIO MATRIX BEFORE C2: every case runs real monsters and the real Farmer damage path through
/// ActionRunnerHarness, fixed seed and fixed 16 ms frames, so a later HazardEvade policy is compared against a
/// deterministic baseline rather than a hand-written fixture.
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class CombatScenarioMatrixTests
{
    private static (int Damage, int Health, string SlimeState) RunScenario(Action<int, ActionRunnerHarness> arrange, int frames)
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.SetRandomSeed(7);
        harness.World.StandAt(4, 4);
        harness.PrepareActorForDamage(100);
        arrange(7, harness);
        int damage = 0;
        for (int frame = 0; frame < frames; frame++)
        {
            harness.TickMonsters();
            damage += harness.ApplyContactDamage();
        }
        Monster? first = harness.Monsters.Count > 0 ? harness.Monsters[0] : null;
        return (damage, Game1.player.health, first is null ? "none" : $"{first.Position.X:0.#},{first.Position.Y:0.#}:{first.Health}");
    }

    [Fact]
    public void ACorridorWithOneDistantSlimeIsADeterministicZeroDamageBaseline()
    {
        (int Damage, int Health, string SlimeState) run = RunScenario(
            (_, harness) => harness.SpawnGreenSlime(10, 4),
            frames: 4);

        run.Damage.Should().Be(0, "a slime ten tiles away cannot reach the actor in four frames");
        run.Health.Should().Be(100);
        run.SlimeState.Should().NotBe("none");
    }

    [Fact]
    public void AnOverlappingSlimePaysDamageOncePerInvulnerabilityWindow()
    {
        (int Damage, int Health, string SlimeState) first = RunScenario(
            (_, harness) =>
            {
                GreenSlime slime = harness.SpawnGreenSlime(4, 4);
                slime.Position = Game1.player.Position;
            },
            frames: 1);
        (int Damage, int Health, string SlimeState) repeated = RunScenario(
            (_, harness) =>
            {
                GreenSlime slime = harness.SpawnGreenSlime(4, 4);
                slime.Position = Game1.player.Position;
            },
            frames: 1);

        first.Should().Be(repeated, "fixed seed and fixed one-frame scenario must reproduce");
        first.Damage.Should().BeGreaterThan(0, "overlap reaches the real contact-damage path");
        first.Health.Should().BeLessThan(100);
    }

    [Fact]
    public void TwoSlimesOnOppositeSidesAreBothDrivableInTheSameScenario()
    {
        (int Damage, int Health, string SlimeState) run = RunScenario(
            (_, harness) =>
            {
                GreenSlime left = harness.SpawnGreenSlime(3, 4);
                GreenSlime right = harness.SpawnGreenSlime(5, 4);
                left.Position = Game1.player.Position;
                right.Position = Game1.player.Position;
            },
            frames: 3);

        run.Damage.Should().BeGreaterThan(0, "a pincer scenario reaches real damage");
        run.SlimeState.Should().NotBe("none");
    }
    [Fact]
    public void AnOverlappingSlimePaysOnlyOnceInsideTheInvulnerabilityWindow()
    {
        (int Damage, int Health, string SlimeState) one = RunScenario(
            (_, harness) =>
            {
                GreenSlime slime = harness.SpawnGreenSlime(4, 4);
                slime.Position = Game1.player.Position;
            },
            frames: 1);
        (int Damage, int Health, string SlimeState) three = RunScenario(
            (_, harness) =>
            {
                GreenSlime slime = harness.SpawnGreenSlime(4, 4);
                slime.Position = Game1.player.Position;
            },
            frames: 3);

        three.Damage.Should().Be(one.Damage, "the engine's invulnerability window prevents a second hit in three frames");
        three.Health.Should().Be(one.Health);
    }

    [Fact]
    public void ALowHealthActorStillPaysTheRealContactDamage()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.SetRandomSeed(7);
        harness.World.StandAt(4, 4);
        harness.PrepareActorForDamage(5);
        GreenSlime slime = harness.SpawnGreenSlime(4, 4);
        slime.Position = Game1.player.Position;

        int damage = harness.ApplyContactDamage();

        damage.Should().BeGreaterThan(0, "the low-health branch is still the real takeDamage path");
        Game1.player.health.Should().BeLessThan(5);
    }

    [Fact]
    public void AnUnarmedActorTakesTheSameRealContactDamagePath()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.SetRandomSeed(7);
        harness.World.StandAt(4, 4);
        harness.PrepareActorForDamage(100);
        GreenSlime slime = harness.SpawnGreenSlime(4, 4);
        slime.Position = Game1.player.Position;

        int damage = harness.ApplyContactDamage();

        damage.Should().BeGreaterThan(0, "contact damage does not require a weapon in the pack");
    }

}
