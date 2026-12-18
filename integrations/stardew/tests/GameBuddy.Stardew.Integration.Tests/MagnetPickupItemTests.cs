using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using Microsoft.Xna.Framework;
using Netcode;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Network;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The drop the engine's magnet owns.
///
/// <para>
/// The engine magnetizes ground debris to a nearby Farmer and collects it into that Farmer's backpack with no bridge
/// request involved (<c>Debris.updateChunks</c> → <c>Debris.collect</c>). Two facts follow from that, and this action
/// got both wrong:
/// </para>
///
/// <para>
/// THE REACH IS A PIXEL RECTANGLE, NOT THE CHUNK'S TILE. <c>Debris.playerInRange</c> (Debris.cs:582-595) asks, per
/// axis, whether the chunk's centre is within <c>farmer.GetAppliedMagneticRadius()</c> of the body's standing pixel.
/// A chunk therefore collects from BESIDE it, including a chunk on a tile no farmer can stand on - and the old
/// handler walked onto that tile anyway, which is where <c>no_native_path</c> and <c>no_reachable_approach</c> came
/// from. The cases below drive both geometries: the chunk inside the rectangle from where the body already stands (no
/// step at all), and the chunk outside it on an unstandable tile (a step to the nearest tile that is inside).
/// </para>
///
/// <para>
/// A CHUNK THAT LEFT THE GROUND IS NOT ALWAYS THIS FARMER'S PICKUP. Another magnet-bearing Farmer, a chest or a
/// shipping bin produces exactly the vanished chunk while leaving THIS farmer's backpack untouched. So the settled
/// fact is not "the item vanished" but "the chunk left the ground AND this actor's own count of that item rose from
/// the number it held when the target was last published with the chunk still there".
/// </para>
///
/// <para>
/// AND A REFUSAL HAS TO SAY WHAT ACTUALLY CHANGED: a target whose tile did not move may not be reported as moved.
/// </para>
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the cases that drive a real ExecutionManager against a headless farm and a real Debris
// are behaviour tests; the rule cases pin the engine's own geometry without a world; the two pins at the end read the
// Mod's source to prove the recording discovery is the one the snapshot publishes through and that pickup_forage does
// not share this predicate.
[Collection(HeadlessGameWorld.Collection)] public sealed class MagnetPickupItemTests
{
    private const long ActorId = 1001;
    private const string DroppedItemId = "(O)24";

    private readonly ITestOutputHelper output;

    public MagnetPickupItemTests(ITestOutputHelper output) => this.output = output;

    // ---- the magnet's rectangle, not the chunk's tile -------------------------------

    /// <summary>
    /// The reported defect, as one location: the drop lies on a tile no farmer can stand on, three tiles east of the
    /// body - outside a 128-pixel magnet. Walking onto that tile is what refused, so before this rule the request came
    /// back unreachable; the body now stops on the nearest standable tile INSIDE the rectangle and the engine's own
    /// update delivers the chunk from there.
    /// </summary>
    [Fact]
    public void AChunkOnATileNoBodyCanStandOn_IsCollectedFromBesideIt()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 5, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.StandAt(2, 2);
        harness.OccupyTile(5, 2);
        StardewBodyController.IsStandableTile(harness.Farm, harness.Actor, new Vector2(5, 2))
            .Should().BeFalse("the drop's own tile holds an object, which is the geometry the action refused on");
        harness.EngineCollectsFrom(2, 2).Should().BeFalse(
            "three tiles is 192 pixels, outside the engine's own magnet, so this case still needs a step");

        LocalExecutionReceipt receipt = manager.RequestLocalPickupItem(
            "req_rockpool", 5, 2, DroppedItemId, targetId, harness.DeadlineMs);

        receipt.State.Should().Be(
            ExecutionState.Accepted,
            "the chunk is collectable from beside it, so a tile nobody can stand on is not a refusal");
        receipt.ReasonCode.Should().Be("accepted");

        Dictionary<string, string> evidence = ParseEvidence(receipt.Evidence!);
        evidence["within_magnet"].Should().Be("true", "the walk is dispatched to a tile inside the engine's rectangle");
        evidence["radius"].Should().Be(
            harness.MagnetRadius.ToString(),
            "the reach published is the engine's own GetAppliedMagneticRadius, not a tile count of ours");
        (int standX, int standY) = ParseTile(evidence["stand_at"]);
        (standX, standY).Should().NotBe((5, 2), "the chunk's tile cannot be stood on, so the body stops beside it");
        StardewBodyController.IsStandableTile(harness.Farm, harness.Actor, new Vector2(standX, standY))
            .Should().BeTrue("the chosen tile is one the planner would actually stand on");
        harness.EngineCollectsFrom(standX, standY).Should().BeTrue(
            "standing there puts the body inside the rectangle Debris.playerInRange reads");

        // The engine's own delivery, and nothing of ours: the chunk leaves the ground into this actor's backpack.
        harness.StandAt(standX, standY);
        harness.MagnetCollects();
        LocalExecutionReceipt settled = harness.Settle(manager, "req_rockpool", "settled_a_b", "settled_a_a");

        settled.State.Should().Be(ExecutionState.Succeeded, $"evidence={settled.Evidence}");
        settled.ReasonCode.Should().Be("item_picked_up");
        harness.Actor.Items.Sum(item => item?.QualifiedItemId == DroppedItemId ? item.Stack : 0)
            .Should().Be(1, "the drop arrived in this actor's own backpack");
    }

    /// <summary>
    /// The other half of the same rule: inside the rectangle there is nothing to walk to, so nothing is walked. The
    /// action must succeed without standing on the chunk's tile, and without dispatching a path at all.
    /// </summary>
    [Fact]
    public void AChunkAlreadyInsideTheMagnet_IsCollectedWithoutAStep()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 4, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.StandAt(3, 2);
        harness.OccupyTile(4, 2);
        harness.EngineCollectsFrom(3, 2).Should().BeTrue("one tile is 64 pixels, inside the engine's own magnet");

        LocalExecutionReceipt receipt = manager.RequestLocalPickupItem(
            "req_in_range", 4, 2, DroppedItemId, targetId, harness.DeadlineMs);

        receipt.State.Should().Be(ExecutionState.Accepted);
        Dictionary<string, string> evidence = ParseEvidence(receipt.Evidence!);
        evidence["within_magnet"].Should().Be("true");
        evidence["stand_at"].Should().Be("3,2", "the body is already inside the rectangle, so it stays where it is");
        harness.ArmedMove(manager).Should().BeNull("a body already in reach is not walked anywhere");

        harness.MagnetCollects();
        LocalExecutionReceipt settled = harness.Settle(manager, "req_in_range", "settled_in_a");

        settled.State.Should().Be(ExecutionState.Succeeded, $"evidence={settled.Evidence}");
        settled.ReasonCode.Should().Be("item_picked_up");
    }

    /// <summary>
    /// The first-frame bounce race: a body whose current standing pixel is inside the rectangle but whose tile's span
    /// crosses the boundary was admitted as "already in reach" without a walk, then one pixel of drift or chunk bounce
    /// settled the accepted pickup as <c>pickup_precondition_broken:player_in_range</c>. The tile span decides, exactly
    /// as it does for the search, so a boundary tile arms the walk to a safe tile and no first frame can break it.
    /// </summary>
    [Fact]
    public void ATileOnlyPartlyInsideTheMagnet_ArmsTheWalkBeforeTheBounceCanBreakReach()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 5, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.StandAt(3, 2);
        harness.OccupyTile(5, 2);
        Vector2 subject = MagneticPickupReach.Subject(harness.Farm.debris[0]);
        harness.EngineSeesTheChunk().Should().BeTrue(
            "the standing pixel is on the rectangle boundary, which is the point check that skipped the walk");
        MagneticPickupReach.MagnetCoversTile(subject, (3, 2), harness.MagnetRadius).Should().BeFalse(
            "one pixel of drift or a bouncing chunk leaves this tile, so it is not a tile a walk can promise");

        LocalExecutionReceipt receipt = manager.RequestLocalPickupItem(
            "req_bounce_boundary", 5, 2, DroppedItemId, targetId, harness.DeadlineMs);

        receipt.State.Should().Be(ExecutionState.Accepted, receipt.Evidence);
        Dictionary<string, string> evidence = ParseEvidence(receipt.Evidence!);
        evidence["stand_at"].Should().Be("4,2", "a tile whose whole standing span is inside the rectangle is where the walk goes");
        harness.ArmedMove(manager).Should().NotBeNull("the body walks to the safe tile instead of standing on a boundary");

        harness.StandOnePixelBeyondTheMagnet();
        LocalExecutionReceipt waiting = harness.Ticks(manager, "req_bounce_boundary", 1);
        waiting.State.Should().Be(ExecutionState.Accepted, waiting.Evidence);
        waiting.ReasonCode.Should().NotBe("pickup_precondition_broken:player_in_range");

        harness.StandAt(4, 2);
        harness.MagnetCollects();
        LocalExecutionReceipt settled = harness.Settle(manager, "req_bounce_boundary", "settled_bounce_a", "settled_bounce_b");
        settled.State.Should().Be(ExecutionState.Succeeded, settled.Evidence);
        settled.ReasonCode.Should().Be("item_picked_up");
    }

    // ---- the refusal keeps the facts the walk was for -------------------------------

    /// <summary>
    /// A refused approach used to DROP the magnet facts. They were attached with `??`, so they travelled only when the
    /// body controller produced no evidence at all: every refusal that named its own cause - here the engine's
    /// pathfinder holding the body - lost `radius` and `stand_at`, the two facts that say whether stepping closer
    /// would help or the drop is out of this body's reach.
    ///
    /// <para>
    /// ADDITIVE: the controller's own `tile=2,2` is untouched beside them, and `within_magnet` still states that the
    /// walk existed to put the body in the engine's rectangle. The three keys are the magnet's; the fourth is the
    /// refusal's.
    /// </para>
    /// </summary>
    [Fact]
    public void ARefusedApproachKeepsTheMagnetFactsBesideItsOwnCause()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 5, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.StandAt(2, 2);
        harness.OccupyTile(5, 2);
        int radius = harness.MagnetRadius;
        // The engine's own pathfinder holds this body. That is the one hold that passes admission and is then refused
        // by the walk WITH evidence of its own, which is the branch the magnet facts used to be dropped from.
        harness.EngineOwnsTheBody();

        LocalExecutionReceipt receipt = manager.RequestLocalPickupItem(
            "req_owned", 5, 2, DroppedItemId, targetId, harness.DeadlineMs);

        receipt.State.Should().Be(ExecutionState.Rejected, receipt.Evidence);
        receipt.ReasonCode.Should().Be("native_controller_owned", $"the walk is refused for its own reason: {receipt.Evidence}");
        Dictionary<string, string> evidence = ParseEvidence(receipt.Evidence!);
        evidence["tile"].Should().Be("2,2", "the controller's evidence is carried untouched");
        evidence["within_magnet"].Should().Be("true", "the walk existed to put the body inside the engine's rectangle");
        evidence["radius"].Should().Be(
            radius.ToString(), "without the reach beside the refusal a reader cannot tell whether stepping closer helps");
        (int standX, int standY) = ParseTile(evidence["stand_at"]);
        StardewBodyController.IsStandableTile(harness.Farm, harness.Actor, new Vector2(standX, standY))
            .Should().BeTrue("the stand tile the refusal names is one the planner would actually stand on");
        harness.EngineCollectsFrom(standX, standY).Should().BeTrue(
            "standing there puts the body inside the rectangle Debris.playerInRange reads");
    }

    // ---- the engine's gate, asked again on every tick ---------------------------------

    /// <summary>
    /// THE CONDITION THE WAIT DEPENDS ON, ASKED MORE THAN ONCE. The request path asks the engine's rectangle when the
    /// request arrives and nothing ever asked it again, so a body that finished its walk a pixel outside the rectangle,
    /// or a chunk that slid while she walked, left the action waiting out its deadline with nothing left that could
    /// happen: measured nine <c>pickup_item</c> executions at 59.8-60.0 s, their receipts reporting an unchanged
    /// backpack.
    ///
    /// <para>
    /// The settlement now follows the engine's own answer on the next tick, and it carries the four numbers a caller
    /// needs to act instead of retrying blind: the tile the body stood on, the chunk's tile, the per-axis pixel distance
    /// <c>Debris.playerInRange</c> compares, and the reach it compares against.
    /// </para>
    /// </summary>
    [Fact]
    public void ABodyThatLeftTheMagnetSettlesOnTheNextTickAndNamesThePrecondition()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 4, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.StandAt(3, 2);
        harness.OccupyTile(4, 2);
        LocalExecutionReceipt accepted = manager.RequestLocalPickupItem(
            "req_drift", 4, 2, DroppedItemId, targetId, harness.DeadlineMs);
        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);

        // The body stops exactly one pixel short of the rectangle - the sub-pixel drift a tile-based check cannot see,
        // on the edge `playerInRange` compares with `<=`. The fixture is only useful if the engine agrees it is out.
        int radius = harness.MagnetRadius;
        harness.StandOnePixelBeyondTheMagnet();
        harness.EngineSeesTheChunk().Should().BeFalse(
            "the fixture must be a body the engine itself says is out of reach, not a guess about one");

        long startedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        LocalExecutionReceipt settled = harness.Settle(manager, "req_drift", "settled_drift");
        long settleAfterMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - startedAtMs;

        settled.State.Should().Be(ExecutionState.Uncertain, settled.Evidence);
        settled.ReasonCode.Should().Be(
            "pickup_precondition_broken:player_in_range", "the settlement names the precondition that stopped holding");
        settleAfterMs.Should().BeLessThan(
            2_000,
            $"the engine's answer settles the wait on the next tick, and the request's deadline is {harness.DeadlineMs - startedAtMs} ms away");

        Dictionary<string, string> evidence = ParseEvidence(settled.Evidence!);
        evidence["precondition"].Should().Be("player_in_range");
        evidence["target"].Should().Be(targetId);
        evidence["item"].Should().Be(DroppedItemId);
        evidence["chunk_tile"].Should().Be("4,2", "the caller has to be able to walk toward the chunk it could not collect");
        (int actorX, int actorY) = ParseTile(evidence["actor_tile"]);
        (actorX, actorY).Should().Be(((int)harness.Actor.Tile.X, (int)harness.Actor.Tile.Y));
        (float distanceX, float distanceY) = ParsePixels(evidence["axis_distance_px"]);
        Math.Abs(distanceX).Should().Be(
            radius + 1, "the distance published is the engine's own per-axis measurement, one pixel past the reach");
        Math.Abs(distanceY).Should().BeLessThan(radius, "the other axis was never the reason this body was out of reach");
        evidence["radius"].Should().Be(radius.ToString(), "the reach published is the engine's GetAppliedMagneticRadius");
        evidence["inventory_before"].Should().Be("0");
        evidence["inventory_after"].Should().Be(
            "0", "nothing was collected, so no settlement may suggest that something was");
    }

    /// <summary>
    /// A pack that cannot take the drop is the other way this wait is fruitless, and it is the engine's own
    /// acceptance test (<c>Debris.updateChunks</c> asks it every update, Debris.cs:732-744) rather than an inference of
    /// ours. The request was accepted while there was room, so the packing happened during the wait - which only a
    /// re-test can catch.
    /// </summary>
    [Fact]
    public void APackThatCannotTakeTheDropSettlesAndNamesTheAcceptanceTest()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 4, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.StandAt(3, 2);
        harness.OccupyTile(4, 2);
        LocalExecutionReceipt accepted = manager.RequestLocalPickupItem(
            "req_full", 4, 2, DroppedItemId, targetId, harness.DeadlineMs);
        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
        harness.EngineSeesTheChunk().Should().BeTrue("the body is inside the rectangle, so the reach is not the answer here");

        harness.FillPack();
        LocalExecutionReceipt settled = harness.Settle(manager, "req_full", "settled_full");

        settled.State.Should().Be(ExecutionState.Uncertain, settled.Evidence);
        settled.ReasonCode.Should().Be("pickup_precondition_broken:inventory_full");
        Dictionary<string, string> evidence = ParseEvidence(settled.Evidence!);
        evidence["precondition"].Should().Be("inventory_full");
        evidence["chunk_tile"].Should().Be("4,2", "the numbers travel with every broken precondition, not only the geometric one");
        evidence["radius"].Should().Be(harness.MagnetRadius.ToString());
        evidence["inventory_after"].Should().Be("0", "the drop never arrived");
    }

    /// <summary>
    /// THE OTHER THING <c>playerInRange</c> READS, and it is not a distance at all: for a drop the player may not lose
    /// it answers TRUE before it measures anything (Debris.cs:584-587, <c>(O)73</c> or any item <c>canBeTrashed</c>
    /// refuses), and the drag path skips such a drop entirely (:676 <c>if (!isEssentialItem())</c>). A guard that asked
    /// only the rectangle therefore names a precondition the engine does not have, which is the second half of the
    /// `round81` question - the receipt read `pickup_precondition_broken:player_in_range` about a drop the engine was
    /// still prepared to pull in.
    /// </summary>
    [Fact]
    public void AnEssentialDropIsNotBrokenByADistanceTheEngineDoesNotCheck()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 4, debrisTileY: 2, heldAtPublication: 0);
        harness.MakeTheDropEssential();
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.StandAt(3, 2);
        harness.OccupyTile(4, 2);
        LocalExecutionReceipt accepted = manager.RequestLocalPickupItem(
            "req_essential", 4, 2, DroppedItemId, targetId, harness.DeadlineMs);
        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);

        harness.StandOnePixelBeyondTheMagnet();
        harness.EngineSeesTheChunk().Should().BeFalse(
            "the rectangle says out, and that is the whole reading a radius-only guard has");
        harness.Farm.debris[0].isEssentialItem().Should().BeTrue(
            "the fixture's drop must be one the engine itself says it will not let anyone lose");

        LocalExecutionReceipt settled = harness.Ticks(manager, "req_essential", 1);

        settled.State.Should().Be(
            ExecutionState.Accepted,
            "`Debris.playerInRange` is true for an essential drop wherever the body stands, so no distance ends this wait");
        settled.ReasonCode.Should().NotBe(
            "pickup_precondition_broken:player_in_range",
            "and the guard may not name a condition the engine never measured");
    }

    // ---- the bound the engine's own magnet justifies -----------------------------------

    /// <summary>
    /// The number, with its derivation, so a later change has to restate why it moved: 600 ms of settling is 36 updates
    /// at the game's 60 per second, the velocity ramp needs 13 more to close the last 64 px inside a 128 px reach, and
    /// 120 doubles that with margin.
    /// </summary>
    [Fact]
    public void TheMagnetWindowIsDerivedFromTheEnginesOwnPickupPath()
    {
        ExecutionManager.ItemPickupMagnetWindowTicks.Should().Be(
            120,
            "36 updates of settling (Debris.cs:636-637) plus 13 of ramp (Debris.cs:760-783) is about 50; the window is that doubled");
    }

    /// <summary>
    /// THE WAIT ENDS ON THE ENGINE'S OWN CLOCK, NOT ON THE REQUEST'S DEADLINE. Nothing happens here - the chunk stays on
    /// the ground and the backpack stays empty - so the old behaviour was 60 s of silence followed by an `uncertain`
    /// receipt that named a postcondition instead of the wait. The boundary is asserted on both sides: the magnet keeps
    /// its whole window, and the tick after it settles with the numbers the caller needs.
    /// </summary>
    [Fact]
    public void APickupTheMagnetNeverDeliversSettlesAtTheEndOfItsWindow()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 4, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.StandAt(3, 2);
        harness.OccupyTile(4, 2);
        LocalExecutionReceipt accepted = manager.RequestLocalPickupItem(
            "req_window", 4, 2, DroppedItemId, targetId, harness.DeadlineMs);
        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);

        int window = ExecutionManager.ItemPickupMagnetWindowTicks;
        // The tick that first sees the walk finished is the magnet's tick zero, so the window's end is one tick after it.
        LocalExecutionReceipt waiting = harness.Ticks(manager, "req_window", window);
        waiting.State.Should().Be(ExecutionState.Accepted, "the magnet gets its whole window before anything is settled");

        LocalExecutionReceipt settled = harness.Ticks(manager, "req_window", 1);
        settled.State.Should().Be(ExecutionState.Uncertain, settled.Evidence);
        settled.ReasonCode.Should().Be("item_pickup_magnet_window_expired");
        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().Should().BeLessThan(
            harness.DeadlineMs, "the request's own deadline is still in the future; the window is what settled this");

        Dictionary<string, string> evidence = ParseEvidence(settled.Evidence!);
        evidence["magnet_ticks"].Should().Be(window.ToString());
        evidence["magnet_window_ticks"].Should().Be(window.ToString());
        evidence["target_gone"].Should().Be("false", "the chunk never left the ground, and the receipt says so");
        evidence["chunk_tile"].Should().Be("4,2", "a caller that has to try again has to know where the chunk is");
        evidence["radius"].Should().Be(harness.MagnetRadius.ToString());
        evidence["inventory_before"].Should().Be("0");
        evidence["inventory_after"].Should().Be("0");
    }

    /// <summary>
    /// THE OTHER HALF OF THE SAME WINDOW, and the half that was also 60 s of silence: the engine delivered the drop but a
    /// chunk of the same identity is still lying there (deferred or shared cleanup), so the chunk-based success could
    /// never fire. The count is the authority for the pickup, so the window settles it as this action's success - the
    /// same nine keys, the same `chunk_removed=false` / `reason=chunk_still_present` shape the Host admits.
    /// </summary>
    [Fact]
    public void ADeliveryWhoseChunkSurvivedSettlesAtTheWindowInsteadOfTheDeadline()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 4, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.StandAt(3, 2);
        harness.OccupyTile(4, 2);
        LocalExecutionReceipt accepted = manager.RequestLocalPickupItem(
            "req_delivered", 4, 2, DroppedItemId, targetId, harness.DeadlineMs);
        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
        harness.DeliversWithoutRemovingTheChunk();

        LocalExecutionReceipt settled = harness.Ticks(manager, "req_delivered", ExecutionManager.ItemPickupMagnetWindowTicks + 1);

        settled.State.Should().Be(ExecutionState.Succeeded, settled.Evidence);
        settled.ReasonCode.Should().Be("item_picked_up");
        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().Should().BeLessThan(
            harness.DeadlineMs, "the count settled this well before the request's deadline");
        Dictionary<string, string> evidence = ParseEvidence(settled.Evidence!);
        evidence["chunk_removed"].Should().Be("false");
        evidence["reason"].Should().Be("chunk_still_present");
        evidence["inventory_before"].Should().Be("0");
        evidence["inventory_after"].Should().Be("1");
    }

    // ---- the gate: the magnet's delivery IS this action's success -----------------
    /// <summary>
    /// Before this change the preflight refused with <c>item_target_changed</c> because it asked only "is the chunk on
    /// the tile" - which is false for a drop the actor has in their bag. The receipt must now be the action's own
    /// success, carrying the evidence the Host parses for that success.
    ///
    /// <para>
    /// AND IT MUST BE THE SAME SUCCESS THE WAIT PUBLISHES. This request arrives after the engine already collected the
    /// chunk, so it settles on the arrival path instead of on a tick of the magnet window - but the two are one outcome
    /// read from the same two facts (no chunk of that identity is left in the location, and this actor's count rose by
    /// at least the stack that was on the tile when the target was published with the chunk still there), so a reader
    /// comparing two <c>item_picked_up</c> receipts may not find two shapes. The movement pair is therefore here too:
    /// the whole published stack left the ground (<c>object_consumed</c>) and nothing of that identity remains
    /// (<c>object_after=0</c>) - which is also the property this case protects, because a receipt that says the chunk
    /// is gone must prove it and one that says it was consumed must name what consumed it.
    /// </para>
    /// </summary>
    [Fact]
    public void TheMagnetDeliveredDrop_SettlesAsTheActionsSuccess()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 2, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        // The engine collects the drop during the walk: it leaves the ground and lands in this actor's backpack.
        harness.MagnetCollects();

        LocalExecutionReceipt receipt = manager.RequestLocalPickupItem(
            "req_magnet", 2, 2, DroppedItemId, targetId, harness.DeadlineMs);

        receipt.State.Should().Be(
            ExecutionState.Succeeded,
            "the drop the companion is already carrying satisfies this action's postcondition");
        receipt.ReasonCode.Should().Be("item_picked_up");
        receipt.ReasonCode.Should().NotBe("item_target_changed");

        // ADR-006: a success is proved by action-specific evidence, and the Host admits this one by requiring the nine
        // keys below (host/src/stardew-completion-contracts.ts, hasPickupItemCompletionEvidence) with stack >= 1, both
        // flags true and after >= before + stack; `reason` and the movement pair are the keys it declares and then
        // checks WHEN PRESENT (`stack - object_consumed = object_after`). So the pair is not what admits this receipt -
        // it is what lets a reader check the drop's own movement, and the arrival path has to state it because the wait
        // path does.
        Dictionary<string, string> evidence = ParseEvidence(receipt.Evidence!);
        evidence.Keys.Should().BeEquivalentTo(new[]
        {
            "location", "target", "tile", "item", "stack", "object_consumed", "object_after",
            "native_auto_collect", "chunk_removed", "inventory_before", "inventory_after",
        });
        evidence["location"].Should().Be("Farm");
        evidence["target"].Should().Be(targetId, "the evidence names the opaque target the request named");
        evidence["tile"].Should().Be("2,2");
        evidence["item"].Should().Be(DroppedItemId);
        evidence["stack"].Should().Be("1");
        evidence["object_consumed"].Should().Be(
            "1", "the whole published stack left the ground, and the pack that gained it is the actor the magnet delivered to");
        evidence["object_after"].Should().Be(
            "0", "the whole identity is gone from the location, which the missing chunk already proves - so this is a number, not `none`");
        evidence["native_auto_collect"].Should().Be("true", "the magnet, not a click, delivered this chunk");
        evidence["chunk_removed"].Should().Be("true", "no chunk of this identity is left anywhere in the location");
        evidence["inventory_before"].Should().Be(
            "0", "the baseline is the count measured while the chunk was still on the ground");
        evidence["inventory_after"].Should().Be("1");
    }

    /// <summary>
    /// The receipt must report the removal the pass OBSERVED, not the one the Host wanted to read. Measured
    /// 2026-10-25: the backpack grew by exactly the stack while `FindItemTarget` still found a chunk of the same
    /// identity on the ground, and the receipt said `chunk_removed=true` anyway - a success resting on a statement the
    /// same pass had just disproved. The inventory is the authority for the pickup and the location is the authority
    /// for the removal, so this is still the action's success, and the surviving chunk is named.
    /// </summary>
    [Fact]
    public void ADeliveryWhoseChunkIsStillOnTheGround_SaysTheChunkSurvived()
    {
        // A deadline the completion pass can outlast, because the fallback branch is the one a slow walk reaches.
        using var harness = MagnetPickupHarness.Create(
            debrisTileX: 4, debrisTileY: 2, heldAtPublication: 0, deadlineOffsetMs: 100);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.StandAt(3, 2);
        harness.OccupyTile(4, 2);
        LocalExecutionReceipt accepted = manager.RequestLocalPickupItem(
            "req_deferred", 4, 2, DroppedItemId, targetId, harness.DeadlineMs);
        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);

        // The backpack gains the drop and the chunk stays exactly where it was.
        harness.DeliversWithoutRemovingTheChunk();
        harness.WaitForPickupDeadline();
        LocalExecutionReceipt settled = harness.Settle(manager, "req_deferred", "settled_deferred");

        settled.State.Should().Be(ExecutionState.Succeeded, settled.Evidence);
        settled.ReasonCode.Should().Be("item_picked_up");
        Dictionary<string, string> evidence = ParseEvidence(settled.Evidence!);
        evidence["chunk_removed"].Should().Be(
            "false", "a chunk of this identity is still lying in the location, which is the fact this field claims");
        evidence["reason"].Should().Be(
            "chunk_still_present", "a surviving chunk names itself instead of the receipt claiming a removal");
        evidence["object_consumed"].Should().Be("1", "the pack took the published stack");
        evidence["object_after"].Should().Be(
            "none", "the location still holds a chunk of this identity, so the remainder of the published stack is not a number this pass can state");
        evidence["inventory_before"].Should().Be("0");
        evidence["inventory_after"].Should().Be("1");
    }

    // ---- the three ways a vanished chunk is NOT this farmer's pickup --------------

    /// <summary>
    /// Another magnet-bearing Farmer in a shared world, a chest, or a shipping bin all take the chunk and leave this
    /// farmer's backpack alone. "Gone" on its own therefore proves nothing, and the refusal has to survive - as
    /// <c>item_target_gone</c>, which is not a target that MOVED (retrying that is right) and not one whose identity
    /// changed (re-observing that is right).
    /// </summary>
    [Fact]
    public void AVanishedChunkThatNeverEnteredThisBackpack_IsStillRefused()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 2, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.SomeoneElseTakesIt();

        LocalExecutionReceipt receipt = manager.RequestLocalPickupItem(
            "req_elsewhere", 2, 2, DroppedItemId, targetId, harness.DeadlineMs);

        receipt.State.Should().Be(ExecutionState.Rejected, "the actor's own backpack is the evidence, and it is untouched");
        receipt.ReasonCode.Should().Be("item_target_gone");
        receipt.ReasonCode.Should().NotBe("item_target_moved", "the tile never moved, and a retry would collect nothing");
        receipt.Evidence.Should().Contain($"expected={targetId}", "the refusal names the identity the caller asked for");
        receipt.Evidence.Should().Contain($"item={DroppedItemId}");
        receipt.Evidence.Should().Contain("tile=2,2", "and the tile it was asked about");
    }

    /// <summary>
    /// The trap the naive check falls into: the actor's backpack DOES hold this item id - it held it before the drop
    /// ever existed. Possession is not collection, so the comparison is against the count measured at publication and
    /// not against "holds it at all".
    /// </summary>
    [Fact]
    public void AHeldStackIsNotProofThatThisDropWasDelivered()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 2, debrisTileY: 2, heldAtPublication: 1);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;

        harness.SomeoneElseTakesIt();
        harness.Actor.Items.Count(item => item is StardewValley.Object).Should().Be(
            1, "the actor is holding one of these and holding it proves nothing about the chunk that vanished");

        LocalExecutionReceipt receipt = manager.RequestLocalPickupItem(
            "req_already_held", 2, 2, DroppedItemId, targetId, harness.DeadlineMs);

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("item_target_gone");
    }

    // ---- the tile is the executor's to resolve, and only the identity can go stale --

    /// <summary>
    /// The identity a request names is not only its tile: the same address on the same tile can hold a different chunk
    /// - a stack that lost half its count to another farmer's magnet is the common one. That is a CHANGED target, and
    /// saying "moved" for it is the lie the reported run measured (`expected=55,13;actual=55,13`). The refusal names
    /// both identities and the one tile they share.
    /// </summary>
    [Fact]
    public void AChunkThatChangedIdentityOnTheSameTile_IsNotReportedAsMoved()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 3, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;
        harness.StandAt(2, 2);

        // The chunk is still on that tile and still the same item; only its stack - and so its opaque identity changed.
        harness.SetObservedStack(2);

        LocalExecutionReceipt receipt = manager.RequestLocalPickupItem(
            "req_changed", 3, 2, DroppedItemId, targetId, harness.DeadlineMs);

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("item_target_changed");
        receipt.ReasonCode.Should().NotBe("item_target_moved", "the tile never moved, so no row may say it did");
        receipt.Evidence.Should().NotContain("moved");
        receipt.Evidence.Should().Contain($"expected={targetId}", "the identity the caller named is named back");
        receipt.Evidence.Should().Contain("actual=item_");
        receipt.Evidence.Should().Contain("tile=3,2", "the tile both chunks share is the whole point");
    }

    /// <summary>
    /// THE REPORTED DEFECT, REPLAYED. round77's <c>item_target_moved</c> was a drop the engine's own debris update had
    /// dragged away from the tile the plan named (<c>Debris.updateChunks</c> keeps a chunk inside the rectangle of any
    /// Farmer whose magnet holds it). The chunk is still the same chunk - its opaque identity carries no coordinate - so
    /// a request naming the old tile is answered by collecting the drop where it IS; the caller never learns it happened
    /// and never spends a turn re-observing a drop the body is already standing beside.
    /// </summary>
    [Fact]
    public void AChunkThatLeftTheNamedTile_IsCollectedWhereItIsNow()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 7, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        ExecutionManager manager = harness.Manager;
        harness.StandAt(2, 2);

        // The same chunk, dragged four tiles off the tile the caller named - past the deleted three-tile tolerance - and
        // now one tile east of the body.
        harness.MoveChunkTo(3, 2);

        LocalExecutionReceipt receipt = manager.RequestLocalPickupItem(
            "req_moved", 7, 2, DroppedItemId, targetId, harness.DeadlineMs);

        receipt.State.Should().Be(ExecutionState.Accepted, receipt.Evidence);
        receipt.ReasonCode.Should().Be("accepted", "a drop that moved is this action's normal case, not a refusal");
        receipt.ReasonCode.Should().NotBe("item_target_moved");
        Dictionary<string, string> evidence = ParseEvidence(receipt.Evidence!);
        evidence["tile"].Should().Be("3,2", "the receipt names the tile the chunk reports NOW");
        evidence["named_tile"].Should().Be("7,2", "and the tile the caller saw, so the re-resolution is readable");
        evidence["stand_at"].Should().Be("2,2", "the body is already inside the magnet from where it stands");

        // The drop really arrives, so the acceptance is not a claim about an item nobody collected.
        harness.MagnetCollects();
        LocalExecutionReceipt settled = harness.Settle(manager, "req_moved", "settled_moved");

        settled.State.Should().Be(ExecutionState.Succeeded, settled.Evidence);
        settled.ReasonCode.Should().Be("item_picked_up");
        harness.Actor.Items.Sum(item => item?.QualifiedItemId == DroppedItemId ? item.Stack : 0)
            .Should().Be(1, "the drop the plan named at 7,2 is in the pack");
    }

    // ---- the live refusal, asked of the engine's own predicates ---------------------

    /// <summary>
    /// THE QUESTION `round80` LEFT OPEN, answered from the world rather than from arithmetic. Seven `pickup_item`
    /// requests were refused `tile=4,38;actor=7,39;radius=128;stand_at=none` - the drop Chebyshev-3 away behind a
    /// 2-tile reach - and the two answers that refusal can stand for need different repairs: nothing standable inside
    /// the engine's rectangle (the world's answer, and the caller should stop), or a search that never asked the tiles
    /// the rectangle holds (a defect).
    ///
    /// <para>
    /// The table below is the answer, printed per ring tile so a reader can check it: for the SAME actor tile, the
    /// SAME drop tile and the SAME radius the refusal reported, which tiles the engine's rectangle covers, which of
    /// them this body may stand on and walk to, and which tile the one owner of that geometry chooses. The reach model
    /// does find one - so on this geometry a `stand_at=none` is a statement about the WORLD, never about the search,
    /// and the receipt has to carry the tiles it examined for that statement to be checkable at all
    /// (<c>in_reach=</c>, <c>nearest=</c>).
    /// </para>
    ///
    /// <para>
    /// It also records the asymmetry the radius does not show: the reach is a PIXEL rectangle measured from the body's
    /// own standing pixel, so a tile two tiles away has its span partly inside and partly outside it, while the span of
    /// the tile on the other side is wholly inside. "Two tiles away" is therefore not a promise that any particular
    /// two-tile ring tile works - which is exactly why the refusal may not answer with a radius alone.
    /// </para>
    /// </summary>
    [Fact]
    public void TheLiveRefusalGeometryHoldsTilesTheSearchCanFind()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 4, debrisTileY: 38, heldAtPublication: 0);
        harness.StandAt(7, 39);
        Vector2 subject = MagneticPickupReach.Subject(harness.Farm.debris[0]);
        int reach = harness.MagnetRadius;
        Func<Vector2, bool>? walkable = StardewBodyController.BuildWalkableComponent(harness.Farm, harness.Actor);

        var table = new List<string>();
        var inside = new List<(int X, int Y)>();
        for (int y = 37; y <= 39; y++)
        {
            for (int x = 2; x <= 6; x++)
            {
                bool inReach = MagneticPickupReach.MagnetCoversTile(subject, (x, y), reach);
                bool standable = StardewBodyController.IsStandableTile(harness.Farm, harness.Actor, new Vector2(x, y));
                bool reachable = walkable is not null && walkable(new Vector2(x, y));
                table.Add($"({x},{y}) whole_tile_in_reach={inReach} standable={standable} reachable={reachable}");
                if (inReach && standable && reachable)
                    inside.Add((x, y));
            }
        }

        this.output.WriteLine($"actor={harness.Actor.Tile.X},{harness.Actor.Tile.Y};drop=4,38;reach={reach}");
        foreach (string line in table)
            this.output.WriteLine($"  {line}");

        inside.Should().Contain(
            (5, 39),
            "the tile beside the drop and one step west of the body is inside the engine's own rectangle, and the body may "
                + "stand on it and walk to it - so `stand_at=none` on this geometry is not the search's answer");

        MagneticStandSearch search = MagneticPickupReach.SelectStandTile(
            subject,
            ((int)harness.Actor.Tile.X, (int)harness.Actor.Tile.Y),
            reach,
            tile => StardewBodyController.IsStandableTile(harness.Farm, harness.Actor, new Vector2(tile.X, tile.Y))
                && !ExecutionManager.IsWarpBufferTile(harness.Farm, tile),
            walkable is null ? _ => true : tile => walkable(new Vector2(tile.X, tile.Y)));

        search.Tile.Should().Be((5, 39), "the nearest standable tile inside the rectangle, which is the shortest walk");
        search.InReach.Should().BeGreaterThan(1, "the rectangle covers a ring of tiles, not the one the drop lies on");
        search.Describe().Should().Be("stand_at=5,39");
    }

    /// <summary>
    /// `round81`'s refusal, replayed from its own numbers, and the table the receipt could not print.
    ///
    /// <para>
    /// The live refusal was <c>item_target_out_of_reach</c> with
    /// <c>tile=76,39;actor=74,39;radius=128;subject_px=4886,2468;stand_at=none;in_reach=16;nearest=75,39;
    /// blocked_by=range:standability</c> - a population of sixteen, an answer about ONE of them, and a reader who
    /// subtracts 4886 from her standing pixel, gets 118, and concludes the body was inside its own 128-pixel magnet.
    /// This case fixes the geometry from those numbers alone: the sixteen are DERIVED here rather than listed, so the
    /// <c>in_reach=16</c> the live run printed is checked against the arithmetic, and each tile is printed with the one
    /// thing the live receipt said about it.
    /// </para>
    ///
    /// <para>
    /// The three answers it pins: the sixteen ARE the whole population under the POINT model that printed them (the
    /// search asked the right place - the window is not the defect the round suspected); her own tile is not one of them
    /// (4886 + 32 against 4768 is 150 px on the x axis, past the 128 px reach, which is why a walk was needed at all); and
    /// the nearest of the sixteen is (75,39) at one tile, exactly the tile the live receipt named as refused. What no
    /// number in that receipt says is how many of the sixteen could be STOOD on, which is the field the search now
    /// carries.
    /// </para>
    ///
    /// <para>
    /// `round82` THEN SHOWED WHAT THAT SIXTEEN WAS WORTH: sixteen tiles admitted by a PREDICTED pixel, and four of them
    /// refused <c>pickup_precondition_broken:player_in_range</c> once she stood on them. So this case keeps both readings
    /// of the same rectangle - the point model that printed the live <c>16</c>, and the span model the search now decides
    /// on, where a tile is admitted only if the rectangle covers all of it - and prints the difference. The count falls
    /// 16 to 9, and that is the price rather than a hidden fact: the far column (x=78) is admitted by one pixel of the
    /// tile and refused by the rest, and so is the far row (y=37), so no walk could promise either.
    /// </para>
    /// </summary>
    [Fact]
    public void TheRound81RefusalCoversSixteenTilesAndHerOwnIsNotOneOfThem()
    {
        var subject = new Vector2(4886, 2468);
        var actorTile = (X: 74, Y: 39);
        var standing = new Point(74 * 64 + 32, 39 * 64 + 32);
        const int reach = 128;
        // The two facts the live receipt stated about its population: the tile it named, and the predicate that refused
        // it. Everything else it published was about the population's SIZE, not about its members.
        (int X, int Y) refused = (75, 39);
        const string refusedBy = "standability";

        var pointModel = new List<(int X, int Y, int Distance)>();
        var spanModel = new List<(int X, int Y, int Distance)>();
        for (int x = 70; x <= 82; x++)
        {
            for (int y = 35; y <= 43; y++)
            {
                int distance = Math.Abs(x - actorTile.X) + Math.Abs(y - actorTile.Y);
                if (MagneticPickupReach.WithinMagnet(subject, new Point(x * 64 + 32, y * 64 + 32), reach))
                    pointModel.Add((x, y, distance));
                if (MagneticPickupReach.MagnetCoversTile(subject, (x, y), reach))
                    spanModel.Add((x, y, distance));
            }
        }

        this.output.WriteLine(
            $"round81: actor={actorTile.X},{actorTile.Y};subject_px={(int)subject.X},{(int)subject.Y};reach={reach};"
                + $"point_model={pointModel.Count};span_model={spanModel.Count}");
        foreach ((int x, int y, int distance) in pointModel.OrderBy(tile => tile.Distance).ThenBy(tile => tile.Y).ThenBy(tile => tile.X))
        {
            string standable = (x, y) == refused && refusedBy == "standability" ? "no" : "unrecorded";
            string span = spanModel.Any(tile => tile.X == x && tile.Y == y) ? "whole" : "part";
            this.output.WriteLine($"  ({x},{y}) distance={distance} span_in_reach={span} standable={standable}");
        }

        pointModel.Should().HaveCount(16, "the live receipt counted `in_reach=16`, and this rectangle has to account for every one");
        pointModel.Select(tile => tile.X).Distinct().OrderBy(x => x).Should().Equal(75, 76, 77, 78);
        pointModel.Select(tile => tile.Y).Distinct().OrderBy(y => y).Should().Equal(37, 38, 39, 40);
        pointModel.OrderBy(tile => tile.Distance).First().Should().Be(
            (refused.X, refused.Y, 1), "the live receipt named `nearest=75,39`, and one tile is the nearest anything can be");

        // The seven the point model admitted on a pixel and the span model refuses: one pixel of such a tile is inside
        // the rectangle and another is outside, and a tile-granular walk can leave her on the outside one.
        List<(int X, int Y, int Distance)> pixelsOnly = pointModel.Where(tile => !spanModel.Contains(tile)).ToList();
        pixelsOnly.Should().HaveCount(7, "the far column and the far row are the whole difference between the two readings");
        foreach ((int x, int y, _) in pixelsOnly)
        {
            Rectangle span = MagneticPickupReach.StandingSpanOf((x, y));
            var corners = new[]
            {
                new Point(span.Left, span.Top), new Point(span.Right - 1, span.Top),
                new Point(span.Left, span.Bottom - 1), new Point(span.Right - 1, span.Bottom - 1),
            };
            bool centreInside = MagneticPickupReach.WithinMagnet(subject, MagneticPickupReach.StandingPixelOf((x, y)), reach);
            List<Point> outside = corners.Where(corner => !MagneticPickupReach.WithinMagnet(subject, corner, reach)).ToList();
            centreInside.Should().BeTrue($"({x},{y}) was admitted by the point model, so its centre pixel is inside the rectangle");
            outside.Should().NotBeEmpty($"({x},{y}) is refused by the span model only because a pixel she can halt on is outside");
            this.output.WriteLine(
                $"  lost ({x},{y}): outside at "
                    + string.Join(", ", outside.Select(corner => $"{corner.X},{corner.Y}")));
        }

        spanModel.Should().HaveCount(9);
        spanModel.Select(tile => tile.X).Distinct().OrderBy(x => x).Should().Equal(75, 76, 77);
        spanModel.Select(tile => tile.Y).Distinct().OrderBy(y => y).Should().Equal(38, 39, 40);

        Math.Abs(subject.X - standing.X).Should().Be(
            118,
            "the distance a reader computes from `subject_px`, which is NOT the number the engine compares");
        MagneticPickupReach.WithinMagnet(subject, standing, reach).Should().BeFalse(
            "4886 + 32 against her standing 4768 is 150 px on the x axis, past the 128 px reach - her own tile is not in "
                + "the rectangle, which is why this request needed a walk instead of an immediate collection");

        MagneticStandSearch free = MagneticPickupReach.SelectStandTile(
            subject, actorTile, reach, isStandable: _ => true, isReachable: _ => true);
        free.InReach.Should().Be(9, "the window the search walks is this rectangle, so nine tiles are its whole population");
        free.Standable.Should().Be(9);
        free.Reachable.Should().Be(9);
        free.Tile.Should().Be(
            refused, "in a world where all nine are free the search settles on the tile the live receipt called `nearest`");

        // The two worlds `blocked_by=range:standability` used to collapse into one word, told apart by the two counts.
        MagneticStandSearch occupied = MagneticPickupReach.SelectStandTile(
            subject, actorTile, reach, isStandable: _ => false, isReachable: _ => true);
        occupied.Tile.Should().BeNull();
        occupied.Standable.Should().Be(0, "nine occupied tiles is the WORLD's answer: the caller should stop");
        occupied.Reachable.Should().Be(0);
        occupied.RefusalDetail.Should().Be("standability");

        MagneticStandSearch walledOff = MagneticPickupReach.SelectStandTile(
            subject, actorTile, reach, isStandable: _ => true, isReachable: _ => false);
        walledOff.Tile.Should().BeNull();
        walledOff.Standable.Should().Be(9, "nine free tiles walled off from her is a WALK problem, not the world's answer");
        walledOff.Reachable.Should().Be(0);
        walledOff.RefusalDetail.Should().Be("reachability");
    }

    /// <summary>
    /// THE SHAPE THE REACH MODEL HAD: a candidate window centred on the tile the REQUEST NAMES, while the rectangle is
    /// built on the debris' own mean. For a single chunk the two are the same tile and nothing shows; for a pile - the
    /// normal case, since a drop scatters and a magnet drags - the named chunk's tile can sit several tiles from the
    /// centre, and a window narrowed to it answers `none` without asking about a single tile the rectangle holds.
    /// Proved here with the arithmetic alone: the rectangle around (0,2) holds standable tiles, the body is four tiles
    /// east of it, and a search narrowed to a tile six tiles away from the centre finds nothing.
    /// </summary>
    [Fact]
    public void ASpreadPileIsSearchedFromItsOwnCentreNotTheChunkTheRequestNames()
    {
        var subject = new Vector2(0, 2 * 64);
        var actor = (X: 4, Y: 2);

        MagneticStandSearch search = MagneticPickupReach.SelectStandTile(
            subject, actor, 128, isStandable: _ => true, isReachable: _ => true);

        search.Tile.Should().Be(
            (1, 2),
            "the rectangle is built on the debris' mean, so the nearest standable tile inside it is found from there - "
                + "a window centred on a chunk six tiles away from that mean would have examined nothing in the rectangle");
        search.InReach.Should().BeGreaterThan(1, "the tiles the rectangle covers are the population, and it is not one");
    }

    /// <summary>
    /// A `none` that says what it looked at. Every tile the rectangle covers is occupied here, which is the world's
    /// answer rather than the search's - and the receipt has to publish the population and the tile that came closest,
    /// because "nothing works" without "these are the tiles" cannot be told from a search that asked the wrong place.
    /// </summary>
    [Fact]
    public void AReachRefusalNamesTheNearestTileItCouldNotUse()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 4, debrisTileY: 2, heldAtPublication: 0);
        string targetId = harness.PublishTargetId();
        harness.StandAt(0, 2);
        for (int x = 1; x <= 7; x++)
        {
            for (int y = 0; y <= 4; y++)
                harness.OccupyTile(x, y);
        }

        LocalExecutionReceipt receipt = harness.Manager.RequestLocalPickupItem(
            "req_walled", 4, 2, DroppedItemId, targetId, harness.DeadlineMs);

        receipt.State.Should().Be(ExecutionState.Rejected, receipt.Evidence);
        receipt.ReasonCode.Should().Be("item_target_out_of_reach");
        Dictionary<string, string> evidence = ParseEvidence(receipt.Evidence!);
        evidence["stand_at"].Should().Be("none", "the geometry refused every tile the rectangle covers");
        int.Parse(evidence["in_reach"], System.Globalization.CultureInfo.InvariantCulture).Should().BeGreaterThan(
            1, "the refusal says how many tiles it examined, so `none` is a measured answer about a population");
        (int nearestX, int nearestY) = ParseTile(evidence["nearest"]);
        MagneticPickupReach.MagnetCoversTile(
            MagneticPickupReach.Subject(harness.Farm.debris[0]), (nearestX, nearestY), harness.MagnetRadius)
            .Should().BeTrue("the tile it offers is one whose whole standing span the engine's own rectangle covers");
        evidence["blocked_by"].Should().Be("range:standability", "and the layer names which predicate refused it");
        evidence["standable"].Should().Be(
            "0",
            "every tile the rectangle covers holds a chest, so the refusal is the WORLD's answer and the caller can stop "
                + "instead of re-aiming at another tile");
        evidence["reachable"].Should().Be("0", "nothing free was reached either, so the two counts agree about this farm");
        evidence["nearest_why"].Should().Be(
            $"object:(BC)130@{nearestX},{nearestY}",
            "the tile it could not use is refused by a named layer, through the one vocabulary `blocked_by` uses");

        Vector2 subject = MagneticPickupReach.Subject(harness.Farm.debris[0]);
        evidence["subject_px"].Should().Be($"{(int)subject.X},{(int)subject.Y}", "the debris' mean, as the engine reads it");
        Vector2 compared = MagneticPickupReach.SubjectCentre(subject);
        evidence["subject_centre_px"].Should().Be(
            $"{(int)compared.X},{(int)compared.Y}",
            "and the point `Debris.playerInRange` actually compares, so no reader has to add the half tile themselves");
    }

    /// <summary>
    /// The sentences a stand-tile search can answer with, as one table: the tile, and - when there is none - the
    /// population it covered, how much of that population each predicate admitted, and the tile that came closest. A
    /// `none` with no population is the shape this closes; `standable`/`reachable` are what tell "the world is full"
    /// from "the world is walled off", which one `blocked_by=range:standability` about a single tile cannot.
    /// </summary>
    [Fact]
    public void AStandSearchSaysWhatItExaminedAndWhyItRefused()
    {
        MagneticStandSearch.AlreadyInReach((7, 39)).Describe().Should().Be("stand_at=7,39");

        var walled = new MagneticStandSearch(null, InReach: 12, Standable: 0, Reachable: 0, (6, 39), "standability");
        walled.Describe().Should().Be("stand_at=none;in_reach=12;standable=0;reachable=0;nearest=6,39");
        walled.RefusalDetail.Should().Be("standability", "the layer word is the measurement, not a claim beside it");

        var walledOff = new MagneticStandSearch(null, InReach: 4, Standable: 4, Reachable: 0, (3, 2), "reachability");
        walledOff.Describe().Should().Be("stand_at=none;in_reach=4;standable=4;reachable=0;nearest=3,2");
        walledOff.RefusalDetail.Should().Be("reachability");

        // A rectangle that holds no tile at all (a reach narrower than half a tile, or a centre that falls between two
        // candidate pixels) is a measured zero rather than a silence, and it must not borrow a predicate's name.
        var empty = new MagneticStandSearch(null, InReach: 0, Standable: 0, Reachable: 0, null, null);
        empty.Describe().Should().Be("stand_at=none;in_reach=0;standable=0;reachable=0;nearest=none");
        empty.RefusalDetail.Should().Be("in_reach_none");
    }

    // ---- the rule itself ----------------------------------------------------------

    /// <summary>
    /// Not "always succeed": the rule is the engine's rectangle, and a chunk one pixel outside it is not collectable
    /// from where the body stands, while one exactly on the boundary is (the engine compares with <c>&lt;=</c>).
    /// </summary>
    [Fact]
    public void TheRuleIsTheEnginesOwnMagnetRectangle()
    {
        using var harness = MagnetPickupHarness.Create(debrisTileX: 2, debrisTileY: 2, heldAtPublication: 0);
        int reach = harness.MagnetRadius;
        Point standing = harness.Actor.StandingPixel;
        Vector2 centred = harness.ChunkPositionAt(standing);

        reach.Should().BeGreaterThan(0, "the engine states a reach, or nothing below measures anything");
        MagneticPickupReach.WithinMagnet(centred, standing, reach).Should().BeTrue("a chunk under the body is in reach");

        Vector2 atBoundary = centred + new Vector2(reach, 0);
        MagneticPickupReach.WithinMagnet(atBoundary, standing, reach).Should().BeTrue(
            "Debris.playerInRange compares with <=, so the boundary belongs to the rectangle");

        Vector2 pastBoundary = centred + new Vector2(reach + 1, 0);
        MagneticPickupReach.WithinMagnet(pastBoundary, standing, reach).Should().BeFalse(
            "one pixel beyond the reach is outside, and an out-of-reach chunk is never collectable from here");

        MagneticPickupReach.WithinMagnet(centred + new Vector2(0, reach + 1), standing, reach).Should().BeFalse(
            "the engine tests each axis, so being inside on x does not put a chunk in reach");
    }

    /// <summary>
    /// The choice of where to stand: the nearest tile to the body whose whole standing span is inside the rectangle AND
    /// that the body can stand on and walk to, and null when the rectangle holds no such tile. The predicates are
    /// supplied, the way <see cref="GameBuddy.Stardew.Core.ApproachTileSelector"/> takes them, so this is arithmetic
    /// rather than a world.
    /// </summary>
    [Fact]
    public void TheStandTileIsTheNearestStandableTileInsideTheRectangle()
    {
        var subject = new Vector2(5 * 64, 2 * 64);
        var actor = (X: 2, Y: 2);
        int reach = 128;

        // The tile that used to win: its CENTRE pixel is inside the rectangle, its far one is not. A walk onto it can
        // leave her on either, so the span rule refuses it - which is the `round82` shape in one tile.
        MagneticPickupReach.WithinMagnet(subject, MagneticPickupReach.StandingPixelOf((3, 2)), reach).Should().BeTrue();
        MagneticPickupReach.MagnetCoversTile(subject, (3, 2), reach).Should().BeFalse();

        MagneticPickupReach.SelectStandTile(
                subject, actor, reach,
                isStandable: tile => tile != (5, 2),
                isReachable: _ => true)
            .Tile.Should().Be((4, 2), "the nearest standable tile whose whole span is inside the rectangle wins, and the chunk's own tile is not standable");

        MagneticPickupReach.SelectStandTile(
                subject, actor, reach,
                isStandable: _ => false,
                isReachable: _ => true)
            .Tile.Should().BeNull("nowhere to stand inside the rectangle is a refusal, not a guess");

        MagneticPickupReach.SelectStandTile(
                subject, actor, reach,
                isStandable: _ => true,
                isReachable: _ => false)
            .Tile.Should().BeNull("a tile the body cannot walk to is the walk that comes back no_native_path");

        // A reach that does not span the gap leaves nothing: the rule cannot be satisfied by wishing.
        // A reach narrower than one tile leaves only the chunk's own tile in range, so refusing it is the whole answer.
        MagneticPickupReach.SelectStandTile(subject, actor, 32, isStandable: tile => tile != (5, 2), isReachable: _ => true)
            .Tile.Should().BeNull("one tile of reach covers only the chunk's own tile here, and that tile cannot be stood on");
    }

    [Fact]
    public void TheMagnetRuleRequiresTheWholeStackToHaveArrived()
    {
        var publication = new GroundItemPublication("item_0123456789abcdef", "Farm", 2, 2, DroppedItemId, Stack: 3, InventoryAtPublication: 4, PublishedTick: 10);

        publication.MagnetDeliveredIt(7).Should().BeTrue("three arrived on top of the four already held");
        publication.MagnetDeliveredIt(6).Should().BeFalse("one short of the stack that was on that tile");
        publication.MagnetDeliveredIt(4).Should().BeFalse("an unchanged backpack is not a delivery");

        // A stack below one cannot be measured - `before + 0` is satisfied by nothing at all - so it never proves a
        // delivery, however large the backpack count is.
        new GroundItemPublication("item_0123456789abcdef", "Farm", 2, 2, DroppedItemId, Stack: 0, InventoryAtPublication: 4, PublishedTick: 10)
            .MagnetDeliveredIt(400).Should().BeFalse();
    }

    [Fact]
    public void TheLedgerIsBoundedAndKeepsTheLatestBaselineForATarget()
    {
        var ledger = new GroundItemPickupLedger();
        for (int index = 0; index < GroundItemPickupLedger.MaximumRememberedTargets + 5; index++)
            ledger.Record(new GroundItemPublication($"item_{index:x16}", "Farm", 2, 2, DroppedItemId, 1, 0, index));

        ledger.Count.Should().Be(GroundItemPickupLedger.MaximumRememberedTargets, "the ledger is bounded like the receipt ledger");
        ledger.Recall("item_0000000000000000").Should().BeNull("the oldest publication is evicted first");
        ledger.Recall($"item_{GroundItemPickupLedger.MaximumRememberedTargets + 4:x16}").Should().NotBeNull();

        // Re-publication of the SAME chunk refreshes the baseline: the last publication that still saw the chunk on
        // the ground is the only count that can prove anything about the moment after it left.
        ledger.Record(new GroundItemPublication("item_stable", "Farm", 2, 2, DroppedItemId, 1, 0, 10));
        ledger.Record(new GroundItemPublication("item_stable", "Farm", 2, 2, DroppedItemId, 1, 3, 40));
        ledger.Recall("item_stable")!.InventoryAtPublication.Should().Be(3, "the latest measurement wins");
        ledger.Recall("item_stable")!.PublishedTick.Should().Be(40);
    }

    // ---- the sibling, and the publication the baseline comes from ------------------

    /// <summary>
    /// <c>pickup_forage</c> is the other half of the gathering family and it does NOT share this predicate, because it
    /// cannot: its subject is a foraged <c>Object</c> in <c>location.objects</c>, and the engine magnetizes only
    /// <c>Debris</c> chunks. Pinned rather than asserted in prose, so a future change that made the forage path
    /// answer a debris question has to say so here.
    /// </summary>
    [Fact]
    public void PickupForageDoesNotShareTheMagnetPredicate()
    {
        string source = Read("farmhandexecutioncontroller.gatheringactions.cs");
        // BOTH HALVES of one execution: `pickup_forage` walks in when the item is outside the native click radius, so
        // its request half now hands the geometry to the shared approach leg and the same terminal half runs on arrival.
        // Reading only the request half would miss every fact that moved into the half both paths share. The VERDICT
        // lives in `ForagePickupPostcondition` beside it - the three native facts of one attempt and the sentence they
        // are said in - so that is read too, for the same reason.
        // THE FORAGE HALF IS `ExecutePickupForage` now: `pickup_forage` retired into `pickup_item`, whose one request
        // method dispatches on the row's `kind`, so the half's own body is the only place its facts live.
        string forage = MethodBody(source, "private LocalExecutionReceipt RequestLocalForagePickup(")
            + MethodBody(source, "private LocalExecutionReceipt ExecutePickupForage(")
            + MethodBody(source, "internal readonly record struct ForagePickupPostcondition(");
        string item = MethodBody(source, "private LocalExecutionReceipt ExecuteGroundItemPickup(");

        forage.Should().NotContain("FindItemTarget(", "forage targets are location objects, not debris chunks");
        forage.Should().NotContain("item_target_changed", "the forage path never answered with this action's code");
        forage.Should().NotContain("MagneticPickupReach", "the magnet is a debris fact and the forage path has no debris");
        forage.Should().NotContain("TrySettleMagnetCollectedItem");
        forage.Should().Contain("\"forage_picked_up\"", "the forage success is unchanged");

        item.Should().Contain("this.TrySettleMagnetCollectedItem(", "the one action whose subject IS magnetizable asks the rule");
        item.Should().Contain("MagneticPickupReach.SelectStandTile(", "the reach is the engine's rectangle, not the chunk's tile");
    }

    /// <summary>
    /// The baseline exists only if the recording happens in the publication the Agent reads targets from: the number
    /// must be measured at the moment the chunk is published, never after its delivery.
    /// </summary>
    [Fact]
    public void TheSnapshotPublishesThroughTheRecordingDiscovery()
    {
        string controller = Read("farmhandexecutioncontroller.cs");
        string discovery = MethodBody(ControllerPartials.Declaring("DiscoverItemTargets"), "internal IReadOnlyList<BridgeItemTarget> DiscoverItemTargets(");

        controller.Should().Contain(
            "advertisedCapabilities.Contains(\"pickup_item\", StringComparer.Ordinal) ? this.TargetDiscovery.DiscoverItemTargets(player) : null",
            "the snapshot's item channel must be this discovery, or no published target id is ever recorded");
        discovery.Should().Contain("this.groundItemTargets.Record(", "the discovery records what it published");
        discovery.Should().Contain(
            "CountQualifiedItem(player, qualifiedItemId)",
            "the baseline is this actor's own count, measured while the chunk is still on the ground");
    }

    // -------------------------------------------------------------------------

    private static Dictionary<string, string> ParseEvidence(string evidence) =>
        evidence.Split(';', StringSplitOptions.RemoveEmptyEntries)
            .Select(pair => pair.Split('=', 2))
            .ToDictionary(parts => parts[0], parts => parts.Length > 1 ? parts[1] : string.Empty);

    private static (int X, int Y) ParseTile(string tile)
    {
        string[] parts = tile.Split(',');
        return (int.Parse(parts[0]), int.Parse(parts[1]));
    }

    private static (float X, float Y) ParsePixels(string pair)
    {
        string[] parts = pair.Split(',');
        return (
            float.Parse(parts[0], System.Globalization.CultureInfo.InvariantCulture),
            float.Parse(parts[1], System.Globalization.CultureInfo.InvariantCulture));
    }

    private static string Read(string fileName) => File.ReadAllText(RepositorySourcePath(
        Path.Combine("integrations", "stardew", fileName)));

    private static string RepositorySourcePath(string relative)
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            DirectoryInfo? directory = new(start);
            for (int depth = 0; directory is not null && depth < 12; depth++, directory = directory.Parent)
            {
                string candidate = Path.Combine(directory.FullName, relative);
                if (File.Exists(candidate)) return candidate;
            }
        }

        throw new FileNotFoundException($"repository path not found: {relative}");
    }

    /// <summary>Extracts a brace-balanced body starting at the first <c>{</c> after the signature.</summary>
    private static string MethodBody(string source, string signature)
    {
        int index = source.IndexOf(signature, StringComparison.Ordinal);
        index.Should().BeGreaterThanOrEqualTo(0, $"{signature} must exist");
        int opening = source.IndexOf('{', index + signature.Length);
        opening.Should().BeGreaterThanOrEqualTo(0, $"{signature} must have a body");

        int depth = 0;
        for (int cursor = opening; cursor < source.Length; cursor++)
        {
            if (source[cursor] == '{') depth++;
            else if (source[cursor] == '}' && --depth == 0) return source[opening..(cursor + 1)];
        }

        throw new InvalidOperationException($"unbalanced body for {signature}");
    }

    /// <summary>
    /// A headless farm with the layers the planner and the collision test read, one real <see cref="Debris"/> chunk on a
    /// tile, a probe farmer whose backpack and position the cases move, and the <c>Game1</c> statics the admission,
    /// the discovery, the walk and the completion pass dereference. The assembly runs without parallelization, so
    /// restoring the statics on dispose is sufficient.
    /// </summary>
    private sealed class MagnetPickupHarness : IDisposable
    {
        private const BindingFlags Any =
            BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static;

        /// <summary>The pack the probe carries: a farmer's own size, so the inventory question answers.</summary>
        private const int PackCapacity = 36;

        /// <summary>
        /// Every `Game1` static this fixture writes, captured before and restored on dispose. The list is
        /// <see cref="HeadlessGameWorld.GameStatics"/> rather than a local copy because a fixture that leaves the
        /// location book, the context data or the random source in its own shape makes LATER test classes fail in ways
        /// that have nothing to do with them - and one declaration is what the statics gate compares against.
        /// </summary>
        private static readonly string[] GameStatics = HeadlessGameWorld.GameStatics;

        /// <summary>`Game1`'s own per-instance book, which a later test class reads through the same statics.</summary>
        private static readonly string[] GameInstanceFields = HeadlessGameWorld.GameInstanceFields;

        private readonly Game1? gameBefore;
        private readonly Dictionary<string, object?> instanceFieldsBefore = new();
        private readonly Dictionary<string, object?> gameStaticsBefore = new();
        private readonly bool worldReadyBefore;
        private readonly Debris debris;
        private readonly int debrisTileX;
        private readonly int debrisTileY;
        private readonly long deadlineOffsetMs;

        private MagnetPickupHarness(int debrisTileX, int debrisTileY, int heldAtPublication, long deadlineOffsetMs)
        {
            this.debrisTileX = debrisTileX;
            this.debrisTileY = debrisTileY;
            this.deadlineOffsetMs = deadlineOffsetMs;
            this.gameBefore = Game1.game1;
            if (this.gameBefore is not null)
            {
                foreach (string name in GameInstanceFields)
                    this.instanceFieldsBefore[name] = Field(typeof(Game1), name).GetValue(this.gameBefore);
            }

            foreach (string name in GameStatics)
                this.gameStaticsBefore[name] = Field(typeof(Game1), name).GetValue(null);
            this.worldReadyBefore = Context.IsWorldReady;

            // `Context.IsWorldReady` gates the request path before anything else, and the module has no public setter;
            // its generated one is reachable here and the assembly disables parallelization.
            typeof(Context).GetProperty("IsWorldReady", Any)!.GetSetMethod(nonPublic: true)!
                .Invoke(null, new object[] { true });

            var root = (NetRoot<NetWorldState>)FormatterServices.GetUninitializedObject(typeof(NetRoot<NetWorldState>));
            root.Value = new NetWorldState();
            Field(typeof(Game1), "netWorldState").SetValue(null, root);
            var lookup = new Dictionary<string, GameLocation>(StringComparer.OrdinalIgnoreCase);
            Field(typeof(Game1), "_locationLookup").SetValue(null, lookup);
            if (Game1.game1 is null)
                Game1.game1 = (Game1)FormatterServices.GetUninitializedObject(typeof(Game1));
            Game1.random ??= new Random(1);
            Game1.otherFarmers ??= new NetRootDictionary<long, Farmer>();
            Game1.hudMessages ??= new List<HUDMessage>();
            var options = (Options)FormatterServices.GetUninitializedObject(typeof(Options));
            Set(options, "gamepadControls", false);
            Set(options, "rumble", false);
            Game1.options ??= options;
            Game1.game1._locations ??= new List<GameLocation>();
            // The location-context book a save normally has: the engine reads it for weather and event data, and a
            // process without it answers the world in half-initialized ways.
            Game1.locationContextData = new Dictionary<string, StardewValley.GameData.LocationContexts.LocationContextData>(StringComparer.Ordinal);
            Game1.netWorldState.Value.GetWeatherForLocation("Default");
            Game1.locationContextData["Default"] = new StardewValley.GameData.LocationContexts.LocationContextData();
            // `Object.canBeTrashed` reads the object data table (Object.cs:2793-2804) and `Debris.isEssentialItem` asks
            // it about the waiting chunk on every update, so the fixture has to answer with the table a save carries
            // instead of throwing on a null one.
            Game1.objectData = new Dictionary<string, StardewValley.GameData.Objects.ObjectData>(StringComparer.Ordinal);

            var farm = new Farm();
            var map = new xTile.Map();
            map.AddLayer(new xTile.Layers.Layer("Back", map, new xTile.Dimensions.Size(80, 40), new xTile.Dimensions.Size(64, 64)));
            map.AddLayer(new xTile.Layers.Layer("Buildings", map, new xTile.Dimensions.Size(80, 40), new xTile.Dimensions.Size(64, 64)));
            map.AddLayer(new xTile.Layers.Layer("Front", map, new xTile.Dimensions.Size(80, 40), new xTile.Dimensions.Size(64, 64)));
            PaintBackLayer(map);
            farm.map = map;
            Set(farm, "name", new NetString("Farm"));
            lookup["Farm"] = farm;
            Game1.game1._locations.Add(farm);
            Game1.game1.instanceGameLocation = farm;
            this.Farm = farm;

            var inventory = new StardewValley.Inventories.Inventory();

            var sprite = (FarmerSprite)FormatterServices.GetUninitializedObject(typeof(FarmerSprite));
            Set(sprite, "spriteWidth", new NetInt(16));
            Set(sprite, "spriteHeight", new NetInt(32));
            Set(sprite, "tempSpriteHeight", -1);
            var actor = (Farmer)FormatterServices.GetUninitializedObject(typeof(Farmer));
            Set(actor, "uniqueMultiplayerID", new NetLong(ActorId));
            Set(actor, "position", new NetPosition());
            Set(actor, "currentLocationRef", new NetLocationRef());
            Set(actor, "netMount", new NetRef<StardewValley.Characters.Horse>());
            Set(actor, "sprite", new NetRef<AnimatedSprite> { Value = sprite });
            Set(actor, "usingTool", new NetBool(false));
            Set(actor, "netStamina", new NetFloat(270f));
            Set(actor, "toolPower", new NetInt(0));
            // The body-hold readers and the refusal probe ask the actor what it holds: `CurrentTool` walks
            // `temporaryItem` and `currentToolIndex`, which an uninitialized farmer never initialized.
            Set(actor, "currentToolIndex", new NetInt(0));
            Set(actor, "temporaryItem", new NetRef<Item>());
            Set(actor, "cursorSlotItem", new NetRef<Item>());
            Set(actor, "netItemStowed", new NetBool(false));
            Set(actor, "facingDirection", new NetDirection(2));
            Set(actor, "isSitting", new NetBool(false));
            Set(actor, "movementDirections", new List<int>());
            Set(actor, "friendshipData", new NetStringDictionary<Friendship, NetRef<Friendship>>());
            Set(actor, "mailReceived", new NetStringHashSet());
            Set(actor, "temporaryPassableTiles", new StardewValley.Util.BoundingBoxGroup());
            Set(actor, "miningLevel", new NetInt(0));
            Set(actor, "foragingLevel", new NetInt(0));
            Set(actor, "farmingLevel", new NetInt(0));
            var team = (FarmerTeam)FormatterServices.GetUninitializedObject(typeof(FarmerTeam));
            Set(team, "useLegacyRandom", new NetBool(true));
            Set(actor, "teamRoot", new NetRoot<FarmerTeam> { Value = team });
            Set(actor, "netItems", new NetRef<StardewValley.Inventories.Inventory> { Value = inventory });
            // `couldInventoryAcceptThisItem` walks `maxItems.Value`, which an uninitialized farmer never initialized.
            Set(actor, "maxItems", new NetInt(PackCapacity));
            Set(actor, "stats", new Stats());
            // `Farmer.MagneticRadius` (Farmer.cs:1650) adds the buff manager's contribution, and an uninitialized
            // farmer never ran that field's initializer - without this the engine's own `GetAppliedMagneticRadius`
            // (Farmer.cs:4139) has nothing to read, which is a fixture fact rather than a rule the action may skip.
            var buffs = new StardewValley.Buffs.BuffManager();
            Field(typeof(StardewValley.Buffs.BuffManager), "CombinedEffects")
                .SetValue(buffs, new StardewValley.Buffs.BuffEffects());
            buffs.Dirty = false;
            Set(actor, "buffs", buffs);
            actor.CanMove = true;
            actor.freezePause = 0;
            actor.currentLocation = farm;
            Field(typeof(Game1), "_player").SetValue(null, actor);
            // The pack is filled after the body exists: the empty slots are the null entries a real save's inventory
            // holds, and `couldInventoryAcceptThisItem` only answers "there is room" by finding one.
            for (int slot = 0; slot < PackCapacity; slot++)
                inventory.Add(slot < heldAtPublication ? NewItem(stack: 1) : null!);
            this.Actor = actor;

            this.debris = NewDebris(debrisTileX, debrisTileY);
            farm.debris.Add(this.debris);

            // Standing on the tile the drop was published at: the request is the arrival, not the walk.
            this.StandAt(debrisTileX, debrisTileY);
            this.DeadlineMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + this.deadlineOffsetMs;
            this.Manager = new ExecutionManager(
                new DummyMonitor(),
                () => FarmhandCapabilityPublication.Initial(new HashSet<string>(StringComparer.Ordinal) { "pickup_item" }));
            this.Manager.SetTestActorResolver(() => this.Actor);
        }

        internal ExecutionManager Manager { get; }

        internal Farm Farm { get; }

        internal Farmer Actor { get; }

        internal long DeadlineMs { get; }

        /// <summary>The reach the engine itself reports for this body (Farmer.cs:4139-4142).</summary>
        internal int MagnetRadius => this.Actor.GetAppliedMagneticRadius();

        internal static MagnetPickupHarness Create(
            int debrisTileX,
            int debrisTileY,
            int heldAtPublication,
            long deadlineOffsetMs = 30_000) =>
            new(debrisTileX, debrisTileY, heldAtPublication, deadlineOffsetMs);

        /// <summary>The target id the snapshot publishes for the drop, through the production discovery.</summary>
        internal string PublishTargetId()
        {
            MethodInfo discovery = DiscoveryMembers.Method("DiscoverItemTargets");
            IReadOnlyList<BridgeItemTarget> targets = (IReadOnlyList<BridgeItemTarget>)discovery
                .Invoke(DiscoveryMembers.Target(discovery, this.Manager), new object[] { this.Actor })!;
            if (targets.Count == 0)
                throw new InvalidOperationException(
                    $"the discovery published nothing: debris={this.Farm.debris.Count};"
                    + $"chunks={(this.Farm.debris.Count > 0 ? this.Farm.debris[0].Chunks.Count : -1)};"
                    + $"type={(this.Farm.debris.Count > 0 ? this.Farm.debris[0].debrisType.Value.ToString() : "<none>")};"
                    + $"item={(this.Farm.debris.Count > 0 ? (this.Farm.debris[0].item?.QualifiedItemId ?? "<null>") : "<none>")};"
                    + $"actor_tile={this.Actor.Tile.X},{this.Actor.Tile.Y}");
            return targets.Single(target => target.X == this.debrisTileX && target.Y == this.debrisTileY).TargetId;
        }

        /// <summary>
        /// The engine's own debris update, as this case needs it: the chunk leaves the ground and the actor's backpack
        /// gains it. Nothing here calls a production pickup path - that is the whole point of the defect.
        /// </summary>
        internal void MagnetCollects()
        {
            this.Farm.debris.Remove(this.debris);
            this.Actor.Items.Add(NewItem(stack: 1));
        }

        /// <summary>The chunk leaves the ground for a bag that is not this actor's.</summary>
        internal void SomeoneElseTakesIt() => this.Farm.debris.Remove(this.debris);

        /// <summary>
        /// The engine's delivery with the chunk STILL on the ground: the deferred / shared-debris cleanup that leaves
        /// the backpack one drop richer while a chunk of the same identity is still lying there. Production is not
        /// allowed to call this - the receipt used to say `chunk_removed=true` over it.
        /// </summary>
        internal void DeliversWithoutRemovingTheChunk() => this.Actor.Items.Add(NewItem(stack: 1));

        /// <summary>
        /// Lets the pickup's own deadline pass, so the completion pass takes the branch a slow walk reaches. Bounded:
        /// the deadline is in the past by the time this returns, whatever the machine's clock resolution is.
        /// </summary>
        internal void WaitForPickupDeadline()
        {
            for (int attempt = 0; attempt < 200 && DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() <= this.DeadlineMs; attempt++)
                Thread.Sleep(5);
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().Should().BeGreaterThan(
                this.DeadlineMs, "the deadline must have passed before the completion pass runs");
        }

        /// <summary>The same chunk, reported from a different tile: its opaque id carries no position.</summary>
        internal void MoveChunkTo(int tileX, int tileY) =>
            this.debris.Chunks[0].position.Set(new Vector2(tileX * 64, tileY * 64));

        /// <summary>The same tile, a different stack - and so a different opaque identity for the chunk on it.</summary>
        internal void SetObservedStack(int stack) => this.debris.item!.Stack = stack;

        /// <summary>
        /// The drop nobody may lose: <see cref="Debris.isEssentialItem"/> answers for `(O)73` and for any item whose
        /// `canBeTrashed` refuses, and <c>Debris.playerInRange</c> returns TRUE for one before it measures a distance.
        /// </summary>
        internal void MakeTheDropEssential() => this.debris.itemId.Set("(O)73");

        /// <summary>
        /// The engine's OWN pathfinder holding the body, which is the one hold admission does not answer: it is not a
        /// disposition hold and the body controller owns no execution, so the request reaches the walk and the walk
        /// refuses it with evidence of its own.
        /// </summary>
        internal void EngineOwnsTheBody() =>
            this.Actor.controller = (StardewValley.Pathfinding.PathFindController)FormatterServices
                .GetUninitializedObject(typeof(StardewValley.Pathfinding.PathFindController));

        /// <summary>An object on the tile, which is the geometry no farmer can stand on.</summary>
        internal void OccupyTile(int tileX, int tileY)
        {
            var blocker = (StardewValley.Object)FormatterServices.GetUninitializedObject(typeof(StardewValley.Object));
            SeedMissingNetFields(blocker);
            Set(blocker, "itemId", new NetString("130"));
            Set(blocker, "netName", new NetString("Chest"));
            Set(blocker, "stack", new NetInt(1));
            Set(blocker, "parentSheetIndex", new NetInt(130));
            Set(blocker, "tileLocation", new NetVector2 { Value = new Vector2(tileX, tileY) });
            Set(blocker, "boundingBox", new NetRectangle { Value = new Rectangle(tileX * 64, tileY * 64, 64, 64) });
            Set(blocker, "heldObject", new NetRef<StardewValley.Object>());
            Set(blocker, "fragility", new NetInt(0));
            Set(blocker, "bigCraftable", new NetBool(true));
            typeof(Item).GetField("_qualifiedItemId", Any)!.SetValue(blocker, "(BC)130");
            this.Farm.objects[new Vector2(tileX, tileY)] = blocker;
        }

        /// <summary>
        /// The engine's own answer to "would the body standing HERE pull this debris's chunk in": the body is moved to
        /// the tile, the engine's rule is asked, and the body is put back.
        /// </summary>
        internal bool EngineCollectsFrom(int tileX, int tileY)
        {
            Vector2 before = this.Actor.position.Value;
            this.StandAt(tileX, tileY);
            bool inside = MagneticPickupReach.WithinMagnet(
                MagneticPickupReach.Subject(this.debris), this.Actor.StandingPixel, this.MagnetRadius);
            this.Actor.position.Set(before);
            return inside;
        }

        /// <summary>The debris position whose cell centre is the given pixel, so the rectangle can be asked exactly.</summary>
        internal Vector2 ChunkPositionAt(Point standingPixel) =>
            new(standingPixel.X - MagneticPickupReach.ChunkCentreOffset, standingPixel.Y - MagneticPickupReach.ChunkCentreOffset);

        /// <summary>
        /// The engine's own answer to "does the body standing where it stands pull this chunk in": the rectangle
        /// <c>Debris.playerInRange</c> reads, asked of this body's current position.
        /// </summary>
        internal bool EngineSeesTheChunk() => MagneticPickupReach.WithinMagnet(
            MagneticPickupReach.Subject(this.debris), this.Actor.StandingPixel, this.MagnetRadius);

        /// <summary>
        /// Puts the body one pixel past the rectangle on the axis that decides this fixture, the way a walk that stopped
        /// short of its stand tile does: the reach comparison is `<=`, so one pixel is the whole difference between a
        /// chunk the magnet can take and one it never will.
        /// </summary>
        internal void StandOnePixelBeyondTheMagnet()
        {
            Point standing = this.Actor.StandingPixel;
            Vector2 subject = MagneticPickupReach.Subject(this.debris);
            int targetX = (int)(subject.X + MagneticPickupReach.ChunkCentreOffset) - (this.MagnetRadius + 1);
            this.Actor.position.Set(new Vector2(
                this.Actor.position.Value.X + (targetX - standing.X),
                this.Actor.position.Value.Y));
        }

        /// <summary>The walk the request armed, read from the one slot the body is owned through.</summary>
        internal LocalMoveSpec? ArmedMove(ExecutionManager manager) =>
            (LocalMoveSpec?)BodySlotSeeding.Peek(manager, "active");

        /// <summary>
        /// Runs the completion pass for a number of ticks, returning the receipt read after the last one - the shape a
        /// bounded wait is measured in.
        /// </summary>
        internal LocalExecutionReceipt Ticks(ExecutionManager manager, string requestId, int ticks)
        {
            LocalExecutionReceipt? receipt = null;
            for (int index = 0; index < ticks; index++)
            {
                manager.Update();
                receipt = manager.TryGetReceipt(requestId, out LocalExecutionReceipt read) ? read : null;
            }

            return receipt ?? throw new InvalidOperationException($"no receipt for {requestId}");
        }

        /// <summary>
        /// A pack with no room in it: every slot holds a full stack of a DIFFERENT item, so the engine's acceptance
        /// test starts answering no while this actor's own count of the drop stays where it was.
        /// </summary>
        internal void FillPack()
        {
            for (int slot = 0; slot < PackCapacity; slot++)
                this.Actor.Items[slot] = NewItem(stack: 999, itemId: "388");
            // The engine's refusal path shows a red message through Game1.content, which a process without a save does
            // not have; one pending message is the state it checks before it reaches for it.
            Game1.hudMessages.Add((HUDMessage)FormatterServices.GetUninitializedObject(typeof(HUDMessage)));
        }

        /// <summary>
        /// The completion pass, run as production runs it: one <see cref="ExecutionManager.Update"/> per tick, with the
        /// receipt the request is known by read back afterwards. Two ticks, because an armed approach settles its
        /// arrival on the first and the postcondition reads the world on the next.
        /// </summary>
        internal LocalExecutionReceipt Settle(ExecutionManager manager, string requestId, params string[] ticks)
        {
            LocalExecutionReceipt? receipt = null;
            int pass = Math.Max(1, ticks.Length);
            for (int index = 0; index < pass; index++)
            {
                manager.Update();
                receipt = manager.TryGetReceipt(requestId, out LocalExecutionReceipt read) ? read : null;
            }

            return receipt ?? throw new InvalidOperationException($"no receipt for {requestId}");
        }

        /// <summary>
        /// Sets the actor's tile through the engine's own position, as a warp would - and puts the FEET where a finished walk
        /// now leaves them.
        ///
        /// <p>
        /// MEASURED 2026-12-07: `position = (tile * 64 + 8, tile * 64)` leaves the standing pixel about twenty-four pixels from
        /// the tile's centre, which is outside <see cref="TileStopWindow"/>. While arrival was "the tile fields are equal" that
        /// was enough; now that a stop means "inside the inner eighth", a fixture that only moved the body to the tile never
        /// tells the controller it arrived, and the pickup settles as `Accepted` forever - which is exactly what this case did.
        /// </p>
        /// </summary>
        internal void StandAt(int tileX, int tileY)
        {
            this.Actor.position.Set(new Vector2(tileX * 64 + 8, tileY * 64));
            Vector2 delta = TileStopWindow.Centre(new Vector2(tileX, tileY)) - this.Actor.StandingPixel.ToVector2();
            this.Actor.position.Set(this.Actor.position.Value + delta);
            TileStopWindow.HasArrivedFor(this.Actor, new Vector2(tileX, tileY), controllerFinished: false)
                .Should().BeTrue("a body placed on a tile is placed where a finished walk would have stopped");
        }

        public void Dispose()
        {
            typeof(Context).GetProperty("IsWorldReady", Any)!.GetSetMethod(nonPublic: true)!
                .Invoke(null, new object[] { this.worldReadyBefore });
            foreach (KeyValuePair<string, object?> entry in this.gameStaticsBefore)
                Field(typeof(Game1), entry.Key).SetValue(null, entry.Value);
            if (this.gameBefore is not null)
            {
                foreach (KeyValuePair<string, object?> entry in this.instanceFieldsBefore)
                    Field(typeof(Game1), entry.Key).SetValue(this.gameBefore, entry.Value);
            }
        }

        /// <summary>
        /// A real <c>(O)24</c> stack. The net fields are supplied because a process without a save never ran their
        /// initializers, and <c>QualifiedItemId</c>/<c>Stack</c> are the two facts this action's count reads.
        /// </summary>
        private static StardewValley.Object NewItem(int stack, string itemId = "24")
        {
            var item = (StardewValley.Object)FormatterServices.GetUninitializedObject(typeof(StardewValley.Object));
            SeedMissingNetFields(item);
            Set(item, "itemId", new NetString(itemId));
            Set(item, "stack", new NetInt(stack));
            Set(item, "quality", new NetInt(0));
            Set(item, "bigCraftable", new NetBool(false));
            Set(item, "type", new NetString("Basic"));
            Set(item, "questItem", new NetBool(false));
            Set(item, "isRecipe", new NetBool(false));
            return item;
        }

        /// <summary>
        /// One OBJECT-type debris chunk on a tile, built the way the engine's own <c>Game1.createItemDebris</c> leaves
        /// it: the same fields the discovery, the identity hash and the postcondition read.
        /// </summary>
        private Debris NewDebris(int tileX, int tileY)
        {
            var chunks = new NetObjectShrinkList<Chunk>();
            // The tile a chunk reports is `GetChunkTile`: `(position + 32) / 64`, integer division. A chunk whose
            // position is `tile * 64` therefore reports exactly that tile in both the discovery and the preflight.
            chunks.Add(new Chunk(new Vector2(tileX * 64, tileY * 64), 0f, 0f, 0));
            var created = (Debris)FormatterServices.GetUninitializedObject(typeof(Debris));
            Set(created, "chunks", chunks);
            Set(created, "debrisType", new NetEnum<Debris.DebrisType>(Debris.DebrisType.OBJECT));
            Set(created, "itemId", new NetString("24"));
            Set(created, "netItem", new NetRef<Item> { Value = NewItem(stack: 1) });
            Set(created, "netItemQuality", new NetInt(0));
            Set(created, "DroppedByPlayerID", new NetLong(ActorId));
            return created;
        }

        /// <summary>
        /// Paints one ordinary ground tile on every Back-layer cell, the way a loaded farm map already has them: the
        /// planner's admission test reads the map, and an empty layer would refuse a walk for a fixture reason.
        /// </summary>
        private static void PaintBackLayer(xTile.Map map)
        {
            var sheet = new xTile.Tiles.TileSheet(
                "probe", map, "Maps/probe", new xTile.Dimensions.Size(64, 64), new xTile.Dimensions.Size(16, 16));
            map.AddTileSheet(sheet);
            xTile.Layers.Layer back = map.GetLayer("Back");
            for (int x = 0; x < back.LayerWidth; x++)
            {
                for (int y = 0; y < back.LayerHeight; y++)
                    back.Tiles[x, y] = new xTile.Tiles.StaticTile(back, sheet, xTile.Tiles.BlendMode.Alpha, 0);
            }
        }

        private static void SeedMissingNetFields(object instance)
        {
            foreach (FieldInfo field in instance.GetType().GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
            {
                if (field.FieldType.Namespace is null || !field.FieldType.Namespace.StartsWith("Netcode", StringComparison.Ordinal)) continue;
                if (field.GetValue(instance) is not null) continue;
                if (field.FieldType.GetConstructor(Type.EmptyTypes) is null) continue;
                field.SetValue(instance, Activator.CreateInstance(field.FieldType)!);
            }

            // An item carries its own NetFields root, and a NetRef that hooks it into a list dereferences that root:
            // an uninitialized item has none, so the inventory's own resize would fail on the item rather than on null.
            if (instance is Item item
                && typeof(Item).GetField("<NetFields>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic) is { } backing
                && backing.GetValue(item) is null)
                backing.SetValue(item, new NetFields("Item"));
        }

        private static FieldInfo Field(Type type, string name) =>
            type.GetField(name, Any) ?? throw new InvalidOperationException($"{type.Name}.{name} is missing");

        private static void Set(object target, string name, object value) =>
            Field(target.GetType(), name).SetValue(target, value);
    }
}
