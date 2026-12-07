using System;
using FluentAssertions;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Tools;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE HEADLESS WORLD RUNS THE ENGINE'S OWN TOOL SWING, from `BeginUsingTool` through the sprite's animation frames to
/// the frame that calls `Farmer.useTool` and the frame that clears `Farmer.UsingTool`.
///
/// <para>
/// WHY THIS IS A TEST AND NOT A FIXTURE DETAIL. Every action that drives a tool through the engine's multi-tick state
/// machine - `till_soil` first, then the rest of the families - settles from a LATER tick, so "the swing finished" is a
/// claim only this suite can falsify. The three things an uninitialized probe process is missing are all state the ENGINE
/// installs on a real save, and each of them is supplied by <see cref="TargetFamilyWorld"/> rather than by this case:
/// </para>
/// <list type="number">
/// <item><c>Farmer.beginUsingToolEvent</c>/<c>endUsingToolEvent</c> and their handlers, which
/// <c>Farmer.initNetFields</c> (Farmer.cs:2226-2227) subscribes and a `FormatterServices` farmer never did;</item>
/// <item>the sprite's own declarations - `FarmerSprite.currentAnimation`, its frame counters and `owner` - which its
/// constructor assigns and an uninitialized instance skips;</item>
/// <item><c>Game1.wasMouseVisibleThisFrame</c>, which a headless process has no cursor to make true, and which
/// `Character.GetToolLocation` reads to decide whether to swing at the click or at the facing tile.</item>
/// </list>
///
/// <para>
/// WHAT IS ASSERTED IS THE ENGINE'S OWN READING, not this Mod's: the soil feature after the animation, and the stamina
/// the engine's `Hoe.DoFunction` charged (`Hoe.cs:58`: `2 * power - FarmingLevel * 0.1`, so 2.0 at level 0). A pump loop
/// is what stands in for the game loop here, and it drives the engine's own <c>checkForSingleAnimation</c> rather than
/// advancing any frame counter itself.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class EngineToolSwingTests
{
    private const int TargetX = 8;
    private const int TargetY = 8;

    /// <summary>One engine frame. The sprite's own per-frame intervals decide how many of these a frame lasts.</summary>
    private static readonly GameTime Frame = new(TimeSpan.Zero, TimeSpan.FromMilliseconds(16));

    [Fact]
    public void TheEngineRunsAnUnchargedHoeSwingFromBeginUsingToolToTheTilledTile()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(Hoe), "(T)Hoe", upgradeLevel: 0);
        world.MakeDiggable(TargetX, TargetY);
        // A CARDINAL NEIGHBOUR, because that is the only tile the engine's own swing geometry names: `GetToolLocation`
        // steps one tile in `FacingDirection` (Character.cs:1243), and `SwingFacing.For` answers null for a diagonal.
        world.StandAt(TargetX, TargetY - 1);
        // DRY WEATHER: `Hoe.DoFunction` -> `makeHoeDirt` -> `IsRainingHere()` reads a weather row this process would
        // otherwise have to generate from `Data/Festivals`.
        Game1.netWorldState.Value!.LocationWeather["Default"] = new StardewValley.Network.LocationWeather();
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = SwingDown;
        Game1.player.lastClick = new Vector2(TargetX * 64 + 32, TargetY * 64 + 32);
        float staminaBefore = Game1.player.Stamina;

        int frames;
        using (ToolSwingProcessScope.Create())
        {
            // THE ENGINE'S OWN INPUT PATH: `BeginUsingTool` fires the Farmer-owned event that arms
            // `Tool.beginUsing`, and the release is what starts the four-frame swing
            // (`Tool.endUsing` -> `animateOnce(160/168/176/184)`, Tool.cs:605-622).
            Game1.player.BeginUsingTool();
            Game1.player.EndUsingTool();
            Game1.player.UsingTool.Should().BeTrue(
                "a tool that has begun and been released is inside the engine's own swing, and `UsingTool` is the flag the engine keeps for it");

            for (frames = 0; frames < 500 && Game1.player.UsingTool; frames++)
                Game1.player.FarmerSprite.checkForSingleAnimation(Frame);

            Game1.player.UsingTool.Should().BeFalse(
                $"the swing's last frame calls `Farmer.canMoveNow`, which clears `UsingTool` - pumped {frames} engine frames and it never ran");
        }

        world.Farm.GetHoeDirtAtTile(new Vector2(TargetX, TargetY)).Should().NotBeNull(
            "the frame that carries `Farmer.useTool` is where `Hoe.DoFunction` tills, so a completed swing leaves the tile tilled");
        Game1.player.Stamina.Should().Be(
            staminaBefore - 2f,
            "`Hoe.cs:58` charges `2 * power - FarmingLevel * 0.1` at the argument's power of 1, and level 0 is what this hoe carries");
    }

    /// <summary>`SwingFacing.Down` - the one word this file needs from the Mod's own facing table.</summary>
    private const int SwingDown = GameBuddy.Stardew.Core.SwingFacing.Down;
}
