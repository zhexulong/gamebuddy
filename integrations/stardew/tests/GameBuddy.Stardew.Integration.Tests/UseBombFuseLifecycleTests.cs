using System;
using System.Collections.Generic;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// `use_bomb`'s fuse lifecycle on a real headless Farm: one execution id owns the lit sprite, one escape walk, and one
/// terminal — including the STOP, map-loss and blocked-path exits the plan's table names.
///
/// <para>
/// THE FIXTURE SEEDS THE SLOT THE PRODUCTION BODY FILLS. Lighting a real bomb needs a live engine sprite broadcast, which
/// a headless process cannot perform; the slot's own spec, the sprite and the world it burns in are real, so the
/// functions called here are the shipped <see cref="ExecutionManager"/> ones and the receipt is the one it mints.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class UseBombFuseLifecycleTests
{
    private const string RequestId = "req_use_bomb_fuse";
    private const string ExecutionId = "exec_use_bomb_fuse";
    private const int TargetX = 5;
    private const int TargetY = 5;

    [Fact]
    public void AFuseSettlesOnceUnderTheSameExecutionId()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        ExecutionManager manager = world.NewExecutionManager("use_bomb");
        world.StandAt(TargetX + 4, TargetY + 1);
        TemporaryAnimatedSprite sprite = Light(world.Farm, TargetX, TargetY);
        SeedFuse(manager, sprite, world.Farm.NameOrUniqueName);

        // The engine removes the sprite when it detonates; the loop counter is the fact that says which branch ran.
        sprite.currentNumberOfLoops = sprite.totalNumberOfLoops;
        world.Farm.temporarySprites.Remove(sprite);
        UpdateFuse(manager);

        manager.TryGetReceipt(RequestId, out LocalExecutionReceipt first).Should().BeTrue();
        first.State.Should().Be(ExecutionState.Succeeded, first.Evidence);
        first.ReasonCode.Should().Be("bomb_detonated");
        first.Evidence.Should().Contain("settled_by=engine_flag:bomb_sprite_fuse_completed");
        BodySlotSeeding.Peek(manager, "activeBombFuse").Should().BeNull("the terminal releases the body");

        UpdateFuse(manager);

        manager.TryGetReceipt(RequestId, out LocalExecutionReceipt second).Should().BeTrue();
        second.Revision.Should().Be(first.Revision, "a cleared fuse owes no second terminal");
        second.Should().BeEquivalentTo(first);
    }

    [Fact]
    public void PlayerStopDuringFuseKeepsTheFuseAndReportsItOnTheOneSettlement()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        ExecutionManager manager = world.NewExecutionManager("use_bomb");
        world.StandAt(TargetX + 4, TargetY + 1);
        TemporaryAnimatedSprite sprite = Light(world.Farm, TargetX, TargetY);
        SeedFuse(manager, sprite, world.Farm.NameOrUniqueName);

        LocalExecutionReceipt stop = manager.Cancel(RequestId, ExecutionId, "player_stop_all");

        stop.State.Should().Be(ExecutionState.Accepted, "the lit fuse cannot be cancelled, only finished safely");
        LocalBombFuseSpec? stillBurning = BodySlotSeeding.Peek(manager, "activeBombFuse") as LocalBombFuseSpec;
        stillBurning.Should().NotBeNull("a STOP does not take the fuse away from the explosion it owes");
        stillBurning!.StopRequestedDuringFuse.Should().BeTrue();

        sprite.currentNumberOfLoops = sprite.totalNumberOfLoops;
        world.Farm.temporarySprites.Remove(sprite);
        UpdateFuse(manager);

        manager.TryGetReceipt(RequestId, out LocalExecutionReceipt terminal).Should().BeTrue();
        terminal.State.Should().Be(ExecutionState.Succeeded, terminal.Evidence);
        terminal.ReasonCode.Should().Be("bomb_detonated");
        terminal.Evidence.Should().Contain("stop_requested_during_fuse=true");
    }

    /// <summary>
    /// A warp, a pass-out or an overnight takes the actor out of the map the sprite burns on. The lookout cannot see the
    /// engine branch any more, so it settles the one named interruption rather than claiming a detonation it did not see.
    /// </summary>
    [Fact]
    public void AMapChangeSettlesTheOneLocationLostTerminal()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        ExecutionManager manager = world.NewExecutionManager("use_bomb");
        world.StandAt(TargetX + 4, TargetY + 1);
        TemporaryAnimatedSprite sprite = Light(world.Farm, TargetX, TargetY);
        SeedFuse(manager, sprite, "SomeOtherMap");

        UpdateFuse(manager);

        manager.TryGetReceipt(RequestId, out LocalExecutionReceipt terminal).Should().BeTrue();
        terminal.State.Should().Be(ExecutionState.Rejected);
        terminal.ReasonCode.Should().Be("bomb_fuse_interrupted");
        terminal.Evidence.Should().Contain("settled_by=engine_flag:location_left_while_burning");
        BodySlotSeeding.Peek(manager, "activeBombFuse").Should().BeNull();
    }

    /// <summary>The engine's own pass-out ends the lookout too: a body that cannot move is not a body that can escape.</summary>
    [Fact]
    public void APassOutSettlesTheOneLocationLostTerminal()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        ExecutionManager manager = world.NewExecutionManager("use_bomb");
        world.StandAt(TargetX + 4, TargetY + 1);
        TemporaryAnimatedSprite sprite = Light(world.Farm, TargetX, TargetY);
        SeedFuse(manager, sprite, world.Farm.NameOrUniqueName);
        float staminaBefore = Game1.player.Stamina;
        try
        {
            Game1.player.Stamina = -16f;

            UpdateFuse(manager);

            manager.TryGetReceipt(RequestId, out LocalExecutionReceipt terminal).Should().BeTrue();
            terminal.State.Should().Be(ExecutionState.Rejected);
            terminal.ReasonCode.Should().Be("bomb_fuse_interrupted");
            terminal.Evidence.Should().Contain("settled_by=engine_flag:actor_passed_out");
        }
        finally
        {
            Game1.player.Stamina = staminaBefore;
        }
    }

    /// <summary>
    /// THE PRECHECK HAS A PATH, THE WORLD TAKES IT AWAY. The first tick plans the cardinal escape; the actor is then
    /// walled in, so the replan finds no safe tile, marks the fuse blocked, and lets the engine's explosion settle the
    /// real outcome instead of pretending the escape kept working.
    /// </summary>
    [Fact]
    public void APathThatBecomesBlockedDuringTheFuseIsMarkedAndSettledByTheExplosion()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        ExecutionManager manager = world.NewExecutionManager("use_bomb");
        world.StandAt(TargetX + 1, TargetY + 1);
        TemporaryAnimatedSprite sprite = Light(world.Farm, TargetX, TargetY);
        SeedFuse(manager, sprite, world.Farm.NameOrUniqueName);

        UpdateFuse(manager);

        LocalBombFuseSpec? escaping = BodySlotSeeding.Peek(manager, "activeBombFuse") as LocalBombFuseSpec;
        escaping.Should().NotBeNull();
        escaping!.EscapePath.Should().NotBeEmpty("the open floor gives the engine's budget a route out");
        escaping.EscapeBlocked.Should().BeFalse();

        // The world closes the pocket after the plan was made: every cardinal neighbour of the actor is now a wall, and
        // the controller the plan installed is gone (the engine clears it when a path cannot reach its end).
        world.MakeWall(TargetX + 1, TargetY);
        world.MakeWall(TargetX + 2, TargetY + 1);
        world.MakeWall(TargetX + 1, TargetY + 2);
        world.MakeWall(TargetX, TargetY + 1);
        Game1.player.controller = null;
        BodySlotSeeding.Seed(manager, "activeBombFuse", escaping with
        {
            EscapePath = Array.Empty<TilePoint>(),
            EscapeController = null,
            EscapeStalledTicks = 0,
        });

        UpdateFuse(manager);

        LocalBombFuseSpec? blocked = BodySlotSeeding.Peek(manager, "activeBombFuse") as LocalBombFuseSpec;
        blocked.Should().NotBeNull("a blocked escape still owes the explosion its receipt");
        blocked!.EscapeBlocked.Should().BeTrue();
        manager.TryGetReceipt(RequestId, out _).Should().BeFalse("the fuse is still burning, so nothing has settled");

        sprite.currentNumberOfLoops = sprite.totalNumberOfLoops;
        world.Farm.temporarySprites.Remove(sprite);
        UpdateFuse(manager);

        manager.TryGetReceipt(RequestId, out LocalExecutionReceipt terminal).Should().BeTrue();
        terminal.State.Should().Be(ExecutionState.Succeeded, terminal.Evidence);
        terminal.Evidence.Should().Contain("escape_blocked=true");
    }

    // -----------------------------------------------------------------------------------------------------------------

    private static TemporaryAnimatedSprite Light(GameLocation location, int tileX, int tileY) =>
        new(
            286,
            animationInterval: 100f,
            animationLength: 1,
            numberOfLoops: 24,
            new Vector2(tileX * 64f, tileY * 64f),
            flicker: false,
            flipped: false,
            parent: location,
            owner: Game1.player);

    private static void SeedFuse(ExecutionManager manager, TemporaryAnimatedSprite sprite, string location)
    {
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var fuse = new LocalBombFuseSpec(
            ExecutionId: ExecutionId,
            RequestId: RequestId,
            Location: location,
            TileX: TargetX,
            TileY: TargetY,
            QualifiedItemId: "(O)286",
            Sprite: sprite,
            BlastRadiusTiles: sprite.bombRadius,
            LitAtMs: now,
            DeadlineMs: now + 30_000,
            ObjectsBefore: new Dictionary<Vector2, string>(),
            StaminaBefore: (int)Game1.player.Stamina)
        {
            HealthBefore = Game1.player.health,
            FuseIntervalMs = sprite.interval,
            FuseTotalLoops = sprite.totalNumberOfLoops,
            MovementTilesPerSecond = 2,
        };
        BodySlotSeeding.Seed(manager, "activeBombFuse", fuse);
        if (!Game1.currentLocation.temporarySprites.Contains(sprite))
            Game1.currentLocation.temporarySprites.Add(sprite);
    }

    private static void UpdateFuse(ExecutionManager manager) =>
        typeof(ExecutionManager)
            .GetMethod("UpdateBombFuse", BindingFlags.NonPublic | BindingFlags.Instance)!
            .Invoke(manager, null);
}
