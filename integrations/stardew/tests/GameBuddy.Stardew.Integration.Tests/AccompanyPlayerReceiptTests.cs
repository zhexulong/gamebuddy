using System;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using Xunit;
using Xunit.Abstractions;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// `accompany_player`'s SUCCESS RECEIPT MEASURES THE PAIR, on both sides of the walk, and a finished accompany that is not
/// adjacent is not a success.
///
/// <para>
/// THE POSTCONDITION IS A CHANGE, not an end state. <c>beside_player_before</c> is read before the approach starts and
/// <c>beside_player_after</c> from the same live tiles the distances come from, so a walk that arrived and a walk that did
/// not cannot print the same words. A single <c>distance</c> says how far she is and never whether the request is
/// answered - and the answer is adjacency, which is what `BesideOffsets` (the four sides) makes it.
/// </para>
///
/// <para>
/// THE WALK IS THE REAL APPROACH LEG. A request whose player stands two tiles away begins the shared
/// <c>RequestLocalTileTarget</c> approach; the fixture then puts the body where that walk would end and releases the
/// native path controller the engine's own update would have removed - a headless process never runs that update, and
/// without the release the arrival is never ruled on.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class AccompanyPlayerReceiptTests
{
    private const int ActorX = 2;

    private const int ActorY = 2;

    private const int PlayerX = 4;

    private const int PlayerY = 2;

    /// <summary>The tile the approach leg walks to: the player's own west neighbour.</summary>
    private const int StandX = 3;

    private const long PlayerId = 4242;

    private readonly ITestOutputHelper output;

    public AccompanyPlayerReceiptTests(ITestOutputHelper output) => this.output = output;

    /// <summary>
    /// THE FINISHED ACCOMPANY, from a request that had to walk: the terminal is <c>beside_player</c>, and it carries the
    /// producer's own three fields - <c>beside_player_after</c>, <c>distance_now</c>, <c>distance_after</c> - with the
    /// `before` reading beside them, so the delta is measured rather than asserted.
    /// </summary>
    [Fact]
    public void AFinishedAccompanyIsAdjacentOnBothSidesOfTheWalk()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.StandAt(ActorX, ActorY);
        world.PlaceOtherFarmer("Mika", x: PlayerX, y: PlayerY, id: PlayerId);
        ExecutionManager manager = world.NewExecutionManager("accompany_player");
        BridgeExecutionRequest request = Request("accompany_finished");

        LocalExecutionReceipt started = manager.RequestLocalAccompanyPlayer(request, manager);
        this.output.WriteLine($"started: {started.State}/{started.ReasonCode} {started.Evidence}");
        started.State.Should().Be(ExecutionState.Accepted, "the player is two tiles away, so the walk is the answer to the request");

        // The arrival, then the settlement: the body stands where the walk ends and the engine's own path controller is
        // released, which is the state the next game tick would have reached.
        world.StandAt(StandX, PlayerY);
        world.Actor.controller = null;
        manager.Update();

        LocalExecutionReceipt settled = manager.RequestLocalAccompanyPlayer(request, manager);
        this.output.WriteLine($"settled: {settled.State}/{settled.ReasonCode} {settled.Evidence}");
        settled.State.Should().Be(ExecutionState.Succeeded, "the body arrived beside the player, which is what was asked for");
        settled.ReasonCode.Should().Be("beside_player");

        // The receipt's OWN words, before the folded earlier terminals: the walk this action performs, not the step that
        // asked for it.
        string evidence = settled.Evidence!.Split(";folded=")[0];
        evidence.Should().Contain("beside_player_before=false", "she was two tiles away when the request was admitted");
        evidence.Should().Contain("beside_player_after=true", "and one tile away - on a side - when it settled");
        evidence.Should().Contain("distance_now=1.00", "the live distance the adjacency is read beside");
        evidence.Should().Contain("distance_after=1.00", "and the same reading after the walk");
        evidence.Should().NotContain("already_beside=true", "this was a walk, so the fast path's word would be a claim about a different request");
        evidence.Should().NotContain(
            "distance=",
            "the pair and its delta are the postcondition; a lone `distance` says how far she is and not whether she arrived");
        evidence.Should().Contain($"actor_tile={StandX},{PlayerY}", "and where both bodies stood when it was measured");
        evidence.Should().Contain($"player_tile={PlayerX},{PlayerY}");
    }

    /// <summary>
    /// THE NEGATIVE: the player stepped away while the body walked, so the arrival is beside an empty tile. That is
    /// <c>accompany_player_not_adjacent</c> - a refusal - and the receipt says so in the same two-sided words, so a caller
    /// cannot read a failed walk as an answered request.
    /// </summary>
    [Fact]
    public void ANotAdjacentArrivalIsNotReportedAsSuccess()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.StandAt(ActorX, ActorY);
        Farmer player = world.PlaceOtherFarmer("Mika", x: PlayerX, y: PlayerY, id: PlayerId);
        ExecutionManager manager = world.NewExecutionManager("accompany_player");
        BridgeExecutionRequest request = Request("accompany_not_adjacent");

        manager.RequestLocalAccompanyPlayer(request, manager).State.Should().Be(
            ExecutionState.Accepted, "the walk begins while the player still stands on the observed tile");

        // The player walks off during the walk: the body arrives where the request was aimed and nobody is there.
        player.position.Set(new Vector2(9 * 64 + 8, PlayerY * 64));
        world.StandAt(StandX, PlayerY);
        world.Actor.controller = null;
        manager.Update();

        LocalExecutionReceipt settled = manager.RequestLocalAccompanyPlayer(request, manager);
        this.output.WriteLine($"settled: {settled.State}/{settled.ReasonCode} {settled.Evidence}");
        settled.State.Should().Be(ExecutionState.Rejected, "the request asked to be beside a person, and she is not");
        settled.ReasonCode.Should().Be("accompany_player_not_adjacent");
        string evidence = settled.Evidence!.Split(";folded=")[0];
        evidence.Should().Contain("beside_player_after=false", "the postcondition is read on the live pair and it does not hold");
        evidence.Should().Contain("distance_now=6.00", "and the distance says how far the walk ended up being from the person");
        evidence.Should().NotContain("beside_player_after=true", "nothing in a failed walk may claim adjacency");
    }

    /// <summary>The request as a plan compiles it, through the envelope parser the Mod receives it through.</summary>
    private static BridgeExecutionRequest Request(string requestId) => WireExecutionRequest.From(
        requestId,
        "accompany_player",
        new BridgeExecutionArgs { X = PlayerX, Y = PlayerY },
        idempotencyKey: $"{requestId}_idem",
        deadlineMs: DateTimeOffset.UtcNow.AddSeconds(30).ToUnixTimeMilliseconds());
}
