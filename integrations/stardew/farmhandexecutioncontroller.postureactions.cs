using System;
using System.Collections.Generic;
using System.Linq;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Objects;

namespace GameBuddy.Stardew;

internal sealed partial class ExecutionManager
{
    /// <summary>
    /// Sits the actor down on one already-placed seat, through the engine's own <see cref="Farmer.BeginSitting"/>.
    ///
    /// <para>
    /// WHY THIS IS A POSTURE AND NOT A TELEPORT. `Farmer.BeginSitting` (Farmer.cs:4526-4554) refuses in its own words: null
    /// seat, bathing clothes, swimming, riding, `!CanMove`, `UsingTool`, emoting, and a seat whose `AddSittingFarmer` finds no
    /// free place within 96 px. It then writes `isSitting`, `sittingFurniture` and the seat's `sittingFarmers` - three
    /// `[XmlIgnore]` fields (Farmer.cs:819-822, Furniture.cs:89) - so the posture never outlives the session. Nothing here
    /// writes `canMove` or the position itself: the lerp onto the chair is the engine's (`LerpPosition`, called from inside
    /// `BeginSitting`), which is also why this action needs no `ActiveBodySlots` slot of its own - the seat is the owner, and
    /// `stand_up` is how it is released.
    /// </para>
    /// <para>
    /// THE TWO REFUSALS THAT ARE OURS, NOT THE ENGINE'S. `Furniture.GetSeatPositions` answers an empty list for anything that
    /// is not a seat (a table, a lamp), and `sittingFarmers` answers how many places are taken - both readable BEFORE the
    /// call, so "this is not a seat" and "the bench is full" are named facts rather than a native no-op that leaves the receipt
    /// guessing. `AddSittingFarmer` is the third guard and it is the engine's own reach test, so the walk is the shared
    /// `RequestLocalTileTarget` leg.
    /// </para>
    /// </summary>
    public LocalExecutionReceipt RequestLocalSitSeat(BridgeExecutionRequest request, IExecutionLedger ledger)
    {
        if (this.OpenPostureDispatch(request, ledger, out string dispatchExecutionId, out string staleReading) is DispatchEnvelope.Answered alreadyAnswered)
            return alreadyAnswered.Receipt;

        int targetX = request.Args.X is null ? -1 : (int)request.Args.X.Value;
        int targetY = request.Args.Y is null ? -1 : (int)request.Args.Y.Value;
        string expectedTargetId = request.Args.ExpectedTargetId ?? string.Empty;
        if (targetX < 0 || targetY < 0)
            return this.RememberTerminal(
                request.RequestId,
                dispatchExecutionId,
                ExecutionState.Rejected,
                "invalid_args",
                $"x={targetX};y={targetY};expectedTargetId={(expectedTargetId.Length == 0 ? "none" : "present")}{staleReading}");

        bool resolvedAtExecution = string.IsNullOrWhiteSpace(expectedTargetId);
        if (!this.TryDescribeSeat(
                Game1.player.currentLocation,
                targetX,
                targetY,
                expectedTargetId,
                out Furniture? seat,
                out string resolvedTargetId,
                out string refusalCode,
                out string refusalEvidence))
            return this.RememberTerminal(request.RequestId, dispatchExecutionId, ExecutionState.Rejected, refusalCode, refusalEvidence + ";" + TileContentsEvidence(Game1.player.currentLocation, targetX, targetY) + staleReading);

        // ALREADY SEATED ON THIS VERY SEAT IS THE OUTCOME, not a refusal: a repeat of a satisfied request answers the same
        // success, which keeps a retried request from reading as a new act (the shape `equip_wearable` uses).
        if (Game1.player.IsSitting() && ReferenceEquals(Game1.player.sittingFurniture, seat))
            return this.RememberTerminal(
                request.RequestId,
                dispatchExecutionId,
                ExecutionState.Succeeded,
                "seated",
                $"target={resolvedTargetId};{DescribeTargetIdentity("sit_seat", resolvedAtExecution)};already_seated=true" + staleReading,
                this.TryCreateLocalObservation(Game1.player));

        return this.RequestLocalTileTarget(
            "sit_seat",
            request.RequestId,
            resolvedTargetId,
            request.DeadlineMs,
            AdmissionActionabilityProfile.General,
            gate: location =>
            {
                if (!this.TryDescribeSeat(location, targetX, targetY, resolvedTargetId, out Furniture? resolved, out _, out string code, out string evidence))
                    return TileTargetGate.Refused(new TileTargetRefusal(code, evidence));
                seat = resolved;
                return TileTargetGate.Resolved(targetX, targetY, FurnitureFootprint(resolved!));
            },
            execute: (executionId, admittedRequestId) =>
                this.ExecuteSitSeat(executionId, admittedRequestId, targetX, targetY, resolvedTargetId, resolvedAtExecution, staleReading),
            authorize: this.AuthorizeActorOnReadyWorld,
            // THE ENGINE'S OWN REACH, not an invented radius: `AddSittingFarmer` only answers an unoccupied seat position
            // within 96 px Euclidean distance of `actor.getStandingPosition()` (Furniture.cs:731-756), whereas
            // `IsCloseEnoughToFarmer` checks an axis-aligned box inflated by 96 px (admitting diagonal corners up to 135 px).
            inReach: (actor, _, _) => seat?.IsCloseEnoughToFarmer(actor) == true && SitSeatResolution.HasFreeSeatWithinSitReach(seat, actor));
    }

    private LocalExecutionReceipt ExecuteSitSeat(
        string executionId,
        string requestId,
        int targetX,
        int targetY,
        string expectedTargetId,
        bool resolvedAtExecution,
        string staleReading)
    {
        GameLocation location = Game1.player.currentLocation;
        // THE WALK TAKES TICKS, so the seat is proved again from the location's own collection: the id is what says it is
        // still the piece the caller saw (or resolved at dispatch).
        if (!this.TryDescribeSeat(location, targetX, targetY, expectedTargetId, out Furniture? seat, out _, out string refusalCode, out string refusalEvidence))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, refusalCode, refusalEvidence + ";" + TileContentsEvidence(location, targetX, targetY) + staleReading);
        Furniture resolved = seat!;
        if (!resolved.IsCloseEnoughToFarmer(Game1.player) || !SitSeatResolution.HasFreeSeatWithinSitReach(resolved, Game1.player))
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Rejected,
                "sit_seat_out_of_reach",
                $"target={expectedTargetId};tile={targetX},{targetY};location={location.NameOrUniqueName};approach=arrived"
                + staleReading);

        // BOTH SIDES OF THE NATIVE CALL, because a postcondition is a CHANGE rather than an end state: `BeginSitting`
        // returns void and declines at five early returns, so `seated_after` alone cannot tell a seat that was taken from
        // one that was never offered. The pair is the same member read twice, the second read off the object graph.
        bool seatedBefore = Game1.player.IsSitting();
        try
        {
            Game1.player.BeginSitting(resolved);
        }
        catch (Exception nativeException)
        {
            // A THROW CAN LAND AFTER THE SEAT WAS TAKEN: `BeginSitting` writes `isSitting`/`sittingFarmers` and only then
            // returns, so the rollback asks the actor rather than assuming either way.
            bool seated = Game1.player.IsSitting() && ReferenceEquals(Game1.player.sittingFurniture, resolved);
            if (seated) Game1.player.StopSitting(animate: false);
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Uncertain,
                "sit_seat_native_exception",
                $"target={expectedTargetId};tile={targetX},{targetY};location={location.NameOrUniqueName};native_exception={nativeException.GetType().Name};"
                + $"seated_before={seatedBefore.ToString().ToLowerInvariant()}"
            + $";seated_after={Game1.player.IsSitting().ToString().ToLowerInvariant()}"
            + $";restored={seated.ToString().ToLowerInvariant()}" + staleReading);
        }

        // THE POSTCONDITION IS THE SEAT, READ BACK: `BeginSitting` returns void and has five early returns, so an actor that
        // is still standing means the native call declined rather than that the posture is unknown.
        if (Game1.player.IsSitting() && ReferenceEquals(Game1.player.sittingFurniture, resolved))
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Succeeded,
                "seated",
                $"target={expectedTargetId};{DescribeTargetIdentity("sit_seat", resolvedAtExecution)};tile={targetX},{targetY};location={location.NameOrUniqueName};"
                + $"seated_before={seatedBefore.ToString().ToLowerInvariant()}"
            + $";seated_after={Game1.player.IsSitting().ToString().ToLowerInvariant()}"
            + $";sitting_direction={resolved.GetSittingDirection()}" + staleReading,
                this.TryCreateLocalObservation(Game1.player));

        return this.RememberTerminal(
            requestId,
            executionId,
            ExecutionState.Rejected,
            "sit_seat_not_handled",
            $"target={expectedTargetId};tile={targetX},{targetY};location={location.NameOrUniqueName};"
            + $"seated_before={seatedBefore.ToString().ToLowerInvariant()}"
            + $";seated_after={Game1.player.IsSitting().ToString().ToLowerInvariant()};"
            + $"can_move={Game1.player.CanMove.ToString().ToLowerInvariant()};"
            + $"using_tool={Game1.player.UsingTool.ToString().ToLowerInvariant()};"
            + $"emoting={Game1.player.IsEmoting.ToString().ToLowerInvariant()}" + staleReading,
            this.TryCreateLocalObservation(Game1.player));
    }

    /// <summary>
    /// Stands the actor up through <see cref="Farmer.StopSitting"/>, and says so when it was not sitting.
    /// </summary>
    public LocalExecutionReceipt RequestLocalStandUp(BridgeExecutionRequest request, IExecutionLedger ledger)
    {
        // The helper answers a receipt unless it has proved a bound body, which it hands back.
        if (this.OpenPostureRequest(request, ledger, out string executionId, out string staleReading, out Farmer body)
            is LocalExecutionReceipt answered)
            return answered;

        // The helper answers a receipt unless the actor is bound, so this one is the body to act on.

        // NOT SEATED IS A NAMED REFUSAL, NOT AN EMPTY SUCCESS: `StopSitting` returns immediately when the body owns no seat
        // (Farmer.cs:4567-4570), so a success here would claim a posture change that did not happen.
        if (!body.IsSitting())
            return this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Rejected,
                "stand_up_not_sitting",
                "sitting=false;native_dispatched=false" + staleReading,
                this.TryCreateLocalObservation(body));

        // THE SAME MEMBER, BOTH SIDES, named for the fact the action DECLARES (`stood_up`) rather than for its inverse: the
        // `stand_up_not_sitting` refusal above already returned, so the before reading is the state this call changes.
        bool standingBefore = !body.IsSitting();
        try
        {
            // `animate: false` is the engine's own no-animation release (`Furniture.cs` never runs), which is what makes this
            // safe to call from a frame that is also handing the body to the next action: nothing is left mid-animation.
            body.StopSitting(animate: false);
        }
        catch (Exception nativeException)
        {
            return this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Uncertain,
                "stand_up_native_exception",
                $"native_exception={nativeException.GetType().Name};stood_up_before={standingBefore.ToString().ToLowerInvariant()}"
            + $";stood_up_after={(!body.IsSitting()).ToString().ToLowerInvariant()}"
                + staleReading,
                this.TryCreateLocalObservation(body));
        }

        // ONE READING, TAKEN OFF THE OBJECT GRAPH, and then the one the branches test: the same value cannot say two
        // different things about this call.
        bool standingAfter = !body.IsSitting();
        return !standingAfter
            ? this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Rejected,
                "stand_up_not_handled",
                $"stood_up_before={standingBefore.ToString().ToLowerInvariant()}"
            + $";stood_up_after={standingAfter.ToString().ToLowerInvariant()};native_dispatched=true" + staleReading,
                this.TryCreateLocalObservation(body))
            : this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Succeeded,
                "stood_up",
                $"stood_up_before={standingBefore.ToString().ToLowerInvariant()}"
            + $";stood_up_after={standingAfter.ToString().ToLowerInvariant()};native_dispatched=true" + staleReading,
                this.TryCreateLocalObservation(body));
    }

    internal static string TileContentsEvidence(GameLocation location, int x, int y)
    {
        List<Furniture> pieces = location.furniture.Where(piece => piece.TileLocation == new Vector2(x, y)).ToList();
        string ids = pieces.Count == 0 ? "none" : string.Join("|", pieces.Select(piece => piece.QualifiedItemId));
        return $"pieces_on_tile={pieces.Count};piece_ids={ids}";
    }

    /// <summary>
    /// The seat this request names, or the refusal that says why it is not one.
    ///
    /// The three refusals are all readable before the native call: the piece must still be the one addressed, the piece must
    /// be a seat at all, and the seat must have a free place. `TryResolvePlacedPiece` owns the identity half so this action's
    /// resolver and the furniture pick-up's cannot disagree about what `expectedTargetId` names.
    /// </summary>
    private bool TryDescribeSeat(
        GameLocation location,
        int x,
        int y,
        string expectedTargetId,
        out Furniture? seat,
        out string resolvedTargetId,
        out string reasonCode,
        out string evidence) =>
        SitSeatResolution.TryDescribeSeat(
            location,
            x,
            y,
            expectedTargetId,
            BuildPlacedFurnitureTargetId,
            (GameLocation loc, int tx, int ty, string exp, out Furniture? f, out string rc, out string ev) =>
                TryResolvePlacedPiece(loc, tx, ty, exp, "sit_seat_target_not_found", "sit_seat_target_changed", "sit_seat_target_identity_ambiguous", out f, out rc, out ev),
            (loc, tx, ty, exp) => FindPlacedFurniture(loc, tx, ty, exp).Standing.Count > 0 ? FindPlacedFurniture(loc, tx, ty, exp).Standing[0].TargetId : "none",
            DescribeTargetIdentity,
            out seat,
            out resolvedTargetId,
            out reasonCode,
            out evidence);

    /// <summary>
    /// Raises the item the body is holding over its head, through <see cref="Farmer.showCarrying"/>.
    ///
    /// <para>
    /// WHY THE GUARDS ARE OURS. `showCarrying` (Farmer.cs:3406-3434) returns EARLY and silently on `eventUp`, a horse, the
    /// kill screen, sitting, bathing clothes, a bridge and a mid-animation body, and it raises `mostRecentlyGrabbedItem` -
    /// which may be some earlier item - when nothing is held. A silent return here would be a receipt that says the item was
    /// shown when the sprite never moved, so every one of those conditions is read here and named, and the postcondition is
    /// the actor's own `mostRecentlyGrabbedItem`, never the call's return.
    /// </para>
    /// </summary>
    public LocalExecutionReceipt RequestLocalHoldUpItem(BridgeExecutionRequest request, IExecutionLedger ledger)
    {
        // The helper answers a receipt unless it has proved a bound body, which it hands back.
        if (this.OpenPostureRequest(request, ledger, out string executionId, out string staleReading, out Farmer body)
            is LocalExecutionReceipt answered)
            return answered;

        // The helper answers a receipt unless the actor is bound, so this one is the body to act on.

        Item? held = body.ActiveObject;
        if (held is null)
            return this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Rejected,
                "hold_up_item_nothing_held",
                "active_object=none;native_dispatched=false" + staleReading,
                this.TryCreateLocalObservation(body));

        string item = held.QualifiedItemId;
        string posture = $"item={item};sitting={body.IsSitting().ToString().ToLowerInvariant()};moving={body.isMoving().ToString().ToLowerInvariant()}";
        if (body.IsSitting())
            return this.RememberTerminal(request.RequestId, executionId, ExecutionState.Rejected, "hold_up_item_seated", posture + ";native_dispatched=false" + staleReading, this.TryCreateLocalObservation(body));
        if (body.isRidingHorse())
            return this.RememberTerminal(request.RequestId, executionId, ExecutionState.Rejected, "hold_up_item_riding", posture + ";native_dispatched=false" + staleReading, this.TryCreateLocalObservation(body));
        if (body.isMoving() || body.FarmerSprite.PauseForSingleAnimation)
            return this.RememberTerminal(request.RequestId, executionId, ExecutionState.Rejected, "actor_moving", posture + ";native_dispatched=false" + staleReading, this.TryCreateLocalObservation(body));
        if (body.bathingClothes.Value || body.onBridge.Value)
            return this.RememberTerminal(request.RequestId, executionId, ExecutionState.Rejected, "hold_up_item_not_carryable", posture + ";native_dispatched=false" + staleReading, this.TryCreateLocalObservation(body));

        // WHAT THE SPRITE IS RAISING, BEFORE AND AFTER: `showCarrying` writes `mostRecentlyGrabbedItem` and returns void, so
        // the pair is the only reading that can tell a raise from a no-op.
        string heldBefore = body.mostRecentlyGrabbedItem?.QualifiedItemId ?? "none";
        try
        {
            body.showCarrying();
        }
        catch (Exception nativeException)
        {
            return this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Uncertain,
                "hold_up_item_native_exception",
                posture + $";native_exception={nativeException.GetType().Name}" + staleReading,
                this.TryCreateLocalObservation(body));
        }

        // THE READ BACK IS THE SPRITE'S OWN MEMORY OF WHAT IT RAISED: `showCarrying` writes `mostRecentlyGrabbedItem`
        // (Farmer.cs:3435-3438), which is the one fact that separates "the item is up" from "the call returned".
        string raised = body.mostRecentlyGrabbedItem?.QualifiedItemId ?? "none";
        return raised == item
            ? this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Succeeded,
                "item_held_up",
                posture + $";held_item_before={heldBefore};held_item_after={raised}" + staleReading,
                this.TryCreateLocalObservation(body))
            : this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Rejected,
                "hold_up_item_not_handled",
                posture + $";held_item_before={heldBefore};held_item_after={raised};native_dispatched=true" + staleReading,
                this.TryCreateLocalObservation(body));
    }

    /// <summary>
    /// Walks the actor to a standable tile beside ANOTHER FARMER the caller names by tile, and stays there.
    ///
    /// <para>
    /// THE PLAYER IS SOMEONE ELSE, AND THAT IS THE WHOLE ACTION. The request carries the tile the caller observed that
    /// player standing on; the Mod resolves it to a body on this map. In a co-op session the body this Mod drives is the
    /// AI farmhand's own local player, so "walk beside yourself" is not a meaning - which is why the previous version,
    /// which measured against <c>Game1.player</c>, returned `beside_player` for ANY requested tile in a one-player world
    /// and proved nothing about following anybody.
    /// </para>
    ///
    /// <para>
    /// THE DESTINATION IS DERIVED, NOT NAMED: the nearest standable tile next to the player's tile, chosen by the
    /// engine's own `isTilePlaceable` rather than by a distance rule invented here. The postcondition is read against
    /// the LIVE player body after the walk, because a player who moved during it leaves the body beside a tile nobody is
    /// standing on.
    /// </para>
    /// </summary>
    public LocalExecutionReceipt RequestLocalAccompanyPlayer(BridgeExecutionRequest request, IExecutionLedger ledger)
    {
        // The helper answers a receipt unless it has proved a bound body, which it hands back.
        if (this.OpenPostureRequest(request, ledger, out string dispatchExecutionId, out string staleReading, out Farmer body)
            is LocalExecutionReceipt answered)
            return answered;

        // The helper answers a receipt unless the actor is bound, so this one is the body to act on.

        int playerX = request.Args.X is null ? -1 : (int)request.Args.X.Value;
        int playerY = request.Args.Y is null ? -1 : (int)request.Args.Y.Value;
        if (playerX < 0 || playerY < 0)
            return this.RememberTerminal(
                request.RequestId,
                dispatchExecutionId,
                ExecutionState.Rejected,
                "invalid_args",
                $"x={playerX};y={playerY}{staleReading}");

        // THE TARGET IS A FARMER STANDING ON THE OBSERVED TILE, resolved by the Core selection and then remembered by
        // id: the tile is exactly the thing that stops being true while she walks, so only the id survives the walk.
        List<AccompanyCandidate> candidates = new(body.currentLocation.farmers.Count);
        foreach (Farmer farmer in body.currentLocation.farmers)
            if (farmer is not null)
                candidates.Add(new AccompanyCandidate(farmer.UniqueMultiplayerID, (int)farmer.Tile.X, (int)farmer.Tile.Y));
        (long? resolved, string? refusalCode, bool dynamicTargetRef) = AccompanyTargetSelection.Resolve(
            candidates, body.UniqueMultiplayerID, request.Args.ExpectedPlayerId, playerX, playerY);
        if (resolved is null)
            return this.RememberTerminal(
                request.RequestId, dispatchExecutionId, ExecutionState.Rejected, refusalCode!,
                $"player_tile={playerX},{playerY};player_id={request.Args.ExpectedPlayerId};location={body.currentLocation.NameOrUniqueName};farmers_here={body.currentLocation.farmers.Count}" + staleReading);

        long playerId = resolved.Value;
        Farmer player = FindFarmerById(body.currentLocation.farmers, playerId)!;
        string expectedTargetId = AccompanyPlayerTargetId(player);
        int liveX = (int)player.Tile.X;
        int liveY = (int)player.Tile.Y;

        if (IsBeside(body, player))
            return this.RememberTerminal(
                request.RequestId, dispatchExecutionId, ExecutionState.Succeeded, "beside_player",
                $"player_tile={liveX},{liveY};actor_tile={(int)body.Tile.X},{(int)body.Tile.Y};distance_now={Vector2.Distance(body.Tile, player.Tile):0.00};already_beside=true" + staleReading,
                this.TryCreateLocalObservation(body));

        (int targetX, int targetY) = AccompanyPlayerResolution.TargetTile(dynamicTargetRef, liveX, liveY, playerX, playerY);
        bool besideBefore = IsBeside(body, player);
        Func<GameLocation, (int X, int Y)?>? resolveLiveTargetTile = dynamicTargetRef
            ? location => FindFarmerById(location.farmers, playerId) is { } livePlayer
                ? ((int)livePlayer.Tile.X, (int)livePlayer.Tile.Y)
                : null
            : null;
        return this.RequestLocalTileTarget(
            "accompany_player", request.RequestId, targetX, targetY, expectedTargetId, request.DeadlineMs,
            AdmissionActionabilityProfile.General, authorize: this.AuthorizeActorOnReadyWorld,
            gate: location => AccompanyPlayerResolution.CheckGate(location, dynamicTargetRef, targetX, targetY, expectedTargetId, static (c, d) => new TileTargetRefusal(c, d)),
            inReach: (candidate, _, _) => IsBeside(candidate, player),
            execute: (executionId, admittedRequestId) =>
                this.ExecuteAccompanyPlayer(executionId, admittedRequestId, playerX, playerY, playerId, besideBefore, staleReading, targetX, targetY),
            resolveLiveTargetTile: resolveLiveTargetTile);
    }

    /// <summary>
    /// Why the walk cannot end where it was sent, answered at gate time: the destination is a person, so the gate asks the two
    /// facts the walk depends on - that the body is still in this location, and that it is still standing on the tile it observed
    /// them on. The two answers differ in what they repair: a body that left the map cannot be followed at all, while one that
    /// stepped off the tile is a reading that moved and names the tile it moved to.
    /// </summary>
    private static TileTargetRefusal? DescribeAccompanyPlayerRefusal(GameLocation location, int targetX, int targetY, string expectedTargetId)
    {
        foreach (Farmer farmer in location.farmers)
        {
            if (farmer is null || !string.Equals(AccompanyPlayerTargetId(farmer), expectedTargetId, StringComparison.Ordinal))
                continue;
            return (int)farmer.Tile.X == targetX && (int)farmer.Tile.Y == targetY
                ? null
                : new TileTargetRefusal(
                    "accompany_player_target_moved",
                    $"player_id={expectedTargetId};observed_tile={targetX},{targetY};live_tile={(int)farmer.Tile.X},{(int)farmer.Tile.Y}");
        }

        return new TileTargetRefusal(
            "accompany_player_target_left",
            $"player_id={expectedTargetId};farmers_here={location.farmers.Count}");
    }

    /// <summary>
    /// The address this Mod gives one farmer body on the wire: the engine's own <c>UniqueMultiplayerID</c> in the same string
    /// shape every other target id travels in, spelled once so the request half and its gate cannot name two.
    /// </summary>
    private static string AccompanyPlayerTargetId(Farmer farmer) =>
        farmer.UniqueMultiplayerID.ToString(System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>
    /// The prologue and the actor guard, which every posture request needs before it reads its own
    /// and its staleness reading, or the receipt that already answers (a repeated request) or refuses (no body actor).
    ///
    /// <para>
    /// A NULL RETURN MEANS GO AHEAD, and `body` is then the bound actor to act on. Returning the receipt rather than a boolean
    /// keeps the two answers in one place: the caller cannot forget to word the refusal, and there is no third branch to
    /// get wrong.
    /// </para>
    /// </summary>
    private LocalExecutionReceipt? OpenPostureRequest(
        BridgeExecutionRequest request,
        IExecutionLedger ledger,
        out string executionId,
        out string staleReading,
        out Farmer body)
    {
        body = null!;
        if (this.OpenPostureDispatch(request, ledger, out executionId, out staleReading) is DispatchEnvelope.Answered alreadyAnswered)
            return alreadyAnswered.Receipt;
        if (!this.TryGetBoundActor(out Farmer? actor, out string guardReason) || actor is null)
            return this.RememberTerminal(request.RequestId, executionId, ExecutionState.Rejected, guardReason, null);
        body = actor;
        return null;
    }

    private DispatchEnvelope OpenPostureDispatch(
        BridgeExecutionRequest request,
        IExecutionLedger ledger,
        out string executionId,
        out string staleReading)
    {
        DispatchEnvelope opened = this.OpenDispatchEnvelope(request, ledger, out executionId);
        long staleReadingBy = this.revision - request.ExpectedRevision;
        staleReading = staleReadingBy > 0 ? $";stale_reading_accepted_by={staleReadingBy}" : string.Empty;
        this.revision++;
        return opened;
    }

    /// <summary>The four sides of a tile, which is what "beside" means to the engine's own adjacency tests.</summary>
    private static readonly Vector2[] BesideOffsets =
    {
        new(0f, 1f),
        new(1f, 0f),
        new(0f, -1f),
        new(-1f, 0f),
    };

    /// <summary>
    /// Adjacency against the player's LIVE tile, not the one the request named: the walk takes ticks and the player is free to
    /// move during them, so the arrival is judged where the player is now.
    /// </summary>
    /// <summary>The one farmer on this map with this id, or null when they left it.</summary>
    private static Farmer? FindFarmerById(IEnumerable<Farmer> farmers, long id)
    {
        foreach (Farmer candidate in farmers)
            if (candidate is not null && candidate.UniqueMultiplayerID == id) return candidate;
        return null;
    }
    private static bool IsBeside(Farmer actor, Farmer player)
    {
        if (actor.currentLocation != player.currentLocation) return false;
        foreach (Vector2 offset in BesideOffsets)
            if (actor.Tile == player.Tile + offset) return true;
        return false;
    }


    private LocalExecutionReceipt ExecuteAccompanyPlayer(
        string executionId,
        string requestId,
        int playerX,
        int playerY,
        long playerId,
        bool besideBefore,
        string staleReading,
        int targetX,
        int targetY)
    {
        if (!this.TryGetBoundActor(out Farmer? actor, out string guardReason) || actor is null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, guardReason, null);

        // THE PLAYER IS RE-READ BY ID, not by the tile the caller observed: the walk took time, and a farmer who stepped
        // away leaves the body standing beside an empty tile. A tile-keyed re-read would then find nobody (and the walk
        // would look like a failure of the walk) or, worse, a DIFFERENT farmer who happened to step onto that tile.
        Farmer? player = FindFarmerById(actor.currentLocation.farmers, playerId);
        if (player is null)
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Rejected,
                "accompany_player_player_gone",
                $"requested_player_tile={playerX},{playerY};location={actor.currentLocation.NameOrUniqueName}" + staleReading,
                this.TryCreateLocalObservation(actor));

        // THE POSTCONDITION IS THE LIVE PAIR, read on both sides of the walk: `beside_player_before` was measured
        // before the approach started (carried in as `besideBefore`) and `beside_player_after` is measured HERE, from the
        // same live tiles the distance is read from. A pair of literals would print the same words for a walk that arrived
        // and one that did not - the shape the postcondition-delta gate exists to catch.
        bool besideAfter = IsBeside(actor, player);
        string evidence =
            $"player_name={player.Name};player_tile={(int)player.Tile.X},{(int)player.Tile.Y};"
            + $"actor_tile={(int)actor.Tile.X},{(int)actor.Tile.Y};"
            + $"requested_tile={targetX},{targetY};requested_player_tile={playerX},{playerY};"
            + $"beside_player_before={besideBefore.ToString().ToLowerInvariant()}"
            + $";beside_player_after={besideAfter.ToString().ToLowerInvariant()}"
            + $";distance_now={Vector2.Distance(actor.Tile, player.Tile):0.00}" + staleReading;
        return besideAfter
            ? this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Succeeded,
                "beside_player",
                evidence + $";distance_after={Vector2.Distance(actor.Tile, player.Tile):0.00}",
                this.TryCreateLocalObservation(actor))
            : this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Rejected,
                "accompany_player_not_adjacent",
                evidence + $";distance_after={Vector2.Distance(actor.Tile, player.Tile):0.00}",
                this.TryCreateLocalObservation(actor));
    }
}

internal static class AccompanyPlayerResolution
{
    internal static (int X, int Y) TargetTile(bool dynamicTargetRef, int liveX, int liveY, int observedX, int observedY) =>
        dynamicTargetRef ? (liveX, liveY) : (observedX, observedY);

    internal static bool IsPresent(GameLocation location, string expectedTargetId)
    {
        foreach (Farmer farmer in location.farmers)
            if (farmer is not null && string.Equals(farmer.UniqueMultiplayerID.ToString(System.Globalization.CultureInfo.InvariantCulture), expectedTargetId, StringComparison.Ordinal))
                return true;
        return false;
    }

    internal static T? CheckGate<T>(GameLocation location, bool dynamicTargetRef, int targetX, int targetY, string expectedTargetId, Func<string, string, T> refusal) where T : struct
    {
        foreach (Farmer farmer in location.farmers)
        {
            if (farmer is null || !string.Equals(farmer.UniqueMultiplayerID.ToString(System.Globalization.CultureInfo.InvariantCulture), expectedTargetId, StringComparison.Ordinal))
                continue;
            if (!dynamicTargetRef && ((int)farmer.Tile.X != targetX || (int)farmer.Tile.Y != targetY))
                return refusal("accompany_player_target_moved", $"player_id={expectedTargetId};observed_tile={targetX},{targetY};live_tile={(int)farmer.Tile.X},{(int)farmer.Tile.Y}");
            return null;
        }
        return refusal("accompany_player_target_left", $"player_id={expectedTargetId};farmers_here={location.farmers.Count}");
    }
}

internal static class SitSeatResolution
{
    /// <summary>Matches <see cref="Furniture.AddSittingFarmer"/>'s 96 px Euclidean check over unoccupied seat positions.</summary>
    internal static bool HasFreeSeatWithinSitReach(Furniture seat, Farmer actor)
    {
        List<Vector2> seatPositions = seat.GetSeatPositions();
        Vector2 standingPosition = actor.getStandingPosition();
        for (int i = 0; i < seatPositions.Count; i++)
        {
            if (seat.sittingFarmers.Values.Contains(i))
                continue;
            float distance = ((seatPositions[i] + new Vector2(0.5f, 0.5f)) * 64f - standingPosition).Length();
            if (distance < 96f)
                return true;
        }
        return false;
    }

    internal delegate bool TryResolvePieceDelegate(
        GameLocation location,
        int x,
        int y,
        string expectedTargetId,
        out Furniture? piece,
        out string reasonCode,
        out string evidence);

    internal static bool TryDescribeSeat(
        GameLocation location,
        int x,
        int y,
        string expectedTargetId,
        Func<GameLocation, int, int, Furniture, string> buildPlacedFurnitureId,
        TryResolvePieceDelegate tryResolvePiece,
        Func<GameLocation, int, int, string, string> findFirstPlacedId,
        Func<string, bool, string> describeTargetIdentity,
        out Furniture? seat,
        out string resolvedTargetId,
        out string reasonCode,
        out string evidence)
    {
        seat = null;
        resolvedTargetId = expectedTargetId;
        Furniture? resolved;
        if (string.IsNullOrWhiteSpace(expectedTargetId))
        {
            if (!TryPickUnnamedSeat(location, x, y, describeTargetIdentity, out resolved, out reasonCode, out evidence))
                return false;
            resolvedTargetId = buildPlacedFurnitureId(location, x, y, resolved!);
        }
        else if (!tryResolvePiece(location, x, y, expectedTargetId, out resolved, out reasonCode, out evidence))
        {
            if (string.Equals(reasonCode, "sit_seat_target_changed", StringComparison.Ordinal))
            {
                string foundId = findFirstPlacedId(location, x, y, expectedTargetId);
                evidence = $"{evidence};expected={expectedTargetId};found={foundId}";
            }
            return false;
        }

        List<Vector2> places = resolved!.GetSeatPositions();
        int taken = resolved.GetSittingFarmerCount();
        string identity = $"target={resolvedTargetId};tile={x},{y};location={location.NameOrUniqueName};seat_positions={places.Count};taken={taken}";
        if (places.Count == 0)
        {
            reasonCode = "sit_seat_not_a_seat";
            evidence = identity;
            return false;
        }
        int takenExcludingSelf = resolved.IsSittingHere(Game1.player) ? taken - 1 : taken;
        if (takenExcludingSelf >= places.Count)
        {
            reasonCode = "sit_seat_occupied";
            evidence = identity;
            return false;
        }
        seat = resolved;
        reasonCode = "accepted";
        evidence = identity;
        return true;
    }

    private static bool TryPickUnnamedSeat(
        GameLocation location,
        int x,
        int y,
        Func<string, bool, string> describeTargetIdentity,
        out Furniture? resolved,
        out string reasonCode,
        out string evidence)
    {
        resolved = null;
        reasonCode = "accepted";
        evidence = string.Empty;
        Vector2 tile = new(x, y);
        List<Furniture> standing = location.furniture.Where(piece => piece is not null && piece.TileLocation == tile).ToList();
        if (standing.Count == 0)
        {
            reasonCode = "sit_seat_target_not_found";
            evidence = $"target={x},{y};location={location.NameOrUniqueName};published=omitted;{describeTargetIdentity("sit_seat", true)};furniture_in_location={location.furniture.Count};blocked_by={RefusalLayerToken.None.Format()}";
            return false;
        }
        if (standing.Count == 1)
        {
            resolved = standing[0];
            return true;
        }
        List<Furniture> seatsOnTile = standing.Where(piece => piece.GetSeatPositions().Count > 0).ToList();
        if (seatsOnTile.Count == 0)
        {
            reasonCode = "sit_seat_not_a_seat";
            evidence = $"target=omitted;tile={x},{y};location={location.NameOrUniqueName};{describeTargetIdentity("sit_seat", true)};pieces_on_tile={standing.Count};seat_positions=0";
            return false;
        }
        if (seatsOnTile.Count > 1)
        {
            reasonCode = "sit_seat_target_identity_ambiguous";
            evidence = $"target=omitted;tile={x},{y};location={location.NameOrUniqueName};{describeTargetIdentity("sit_seat", true)};seat_candidates={seatsOnTile.Count}";
            return false;
        }
        resolved = seatsOnTile[0];
        return true;
    }
}
