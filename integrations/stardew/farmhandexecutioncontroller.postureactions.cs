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
        if (this.OpenDispatchEnvelope(request, ledger, out string executionId) is DispatchEnvelope.Answered alreadyAnswered)
            return alreadyAnswered.Receipt;

        long staleReadingBy = this.revision - request.ExpectedRevision;
        string staleReading = staleReadingBy > 0 ? $";stale_reading_accepted_by={staleReadingBy}" : string.Empty;
        this.revision++;

        int targetX = request.Args.X is null ? -1 : (int)request.Args.X.Value;
        int targetY = request.Args.Y is null ? -1 : (int)request.Args.Y.Value;
        string expectedTargetId = request.Args.ExpectedTargetId ?? string.Empty;
        if (targetX < 0 || targetY < 0 || expectedTargetId.Length == 0)
            return this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Rejected,
                "invalid_args",
                $"x={targetX};y={targetY};expectedTargetId={(expectedTargetId.Length == 0 ? "none" : "present")}{staleReading}");

        if (!this.TryDescribeSeat(
                Game1.player.currentLocation,
                targetX,
                targetY,
                expectedTargetId,
                out Furniture? seat,
                out string refusalCode,
                out string refusalEvidence))
            return this.RememberTerminal(request.RequestId, executionId, ExecutionState.Rejected, refusalCode, refusalEvidence + ";" + TileContentsEvidence(Game1.player.currentLocation, targetX, targetY) + staleReading);

        // ALREADY SEATED ON THIS VERY SEAT IS THE OUTCOME, not a refusal: a repeat of a satisfied request answers the same
        // success, which keeps a retried request from reading as a new act (the shape `equip_wearable` uses).
        if (Game1.player.IsSitting() && ReferenceEquals(Game1.player.sittingFurniture, seat))
            return this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Succeeded,
                "seated",
                $"target={expectedTargetId};already_seated=true" + staleReading,
                this.TryCreateLocalObservation(Game1.player));

        return this.RequestLocalTileTarget(
            "sit_seat",
            request.RequestId,
            expectedTargetId,
            request.DeadlineMs,
            AdmissionActionabilityProfile.General,
            gate: location =>
            {
                if (!this.TryDescribeSeat(location, targetX, targetY, expectedTargetId, out Furniture? resolved, out string code, out string evidence))
                    return TileTargetGate.Refused(new TileTargetRefusal(code, evidence));
                seat = resolved;
                return TileTargetGate.Resolved(targetX, targetY, FurnitureFootprint(resolved!));
            },
            execute: (admittedExecutionId, admittedRequestId) =>
                this.ExecuteSitSeat(admittedExecutionId, admittedRequestId, targetX, targetY, expectedTargetId, staleReading),
            authorize: this.AuthorizeActorOnReadyWorld,
            // THE ENGINE'S OWN REACH, not an invented radius: `AddSittingFarmer` only answers a seat position within 96 px of
            // the standing position (Furniture.cs:736-747), so the walk ends where that test can pass.
            inReach: (actor, _, _) => seat?.IsCloseEnoughToFarmer(actor) == true);
    }

    private LocalExecutionReceipt ExecuteSitSeat(
        string executionId,
        string requestId,
        int targetX,
        int targetY,
        string expectedTargetId,
        string staleReading)
    {
        GameLocation location = Game1.player.currentLocation;
        // THE WALK TAKES TICKS, so the seat is proved again from the location's own collection: the id is what says it is
        // still the piece the caller saw.
        if (!this.TryDescribeSeat(location, targetX, targetY, expectedTargetId, out Furniture? seat, out string refusalCode, out string refusalEvidence))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, refusalCode, refusalEvidence + ";" + TileContentsEvidence(location, targetX, targetY) + staleReading);
        Furniture resolved = seat!;
        if (!resolved.IsCloseEnoughToFarmer(Game1.player))
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Rejected,
                "sit_seat_out_of_reach",
                $"target={expectedTargetId};tile={targetX},{targetY};location={location.NameOrUniqueName};approach=arrived"
                + staleReading);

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
                + $"seated={seated.ToString().ToLowerInvariant()};restored={seated.ToString().ToLowerInvariant()}" + staleReading);
        }

        // THE POSTCONDITION IS THE SEAT, READ BACK: `BeginSitting` returns void and has five early returns, so an actor that
        // is still standing means the native call declined rather than that the posture is unknown.
        if (Game1.player.IsSitting() && ReferenceEquals(Game1.player.sittingFurniture, resolved))
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Succeeded,
                "seated",
                $"target={expectedTargetId};tile={targetX},{targetY};location={location.NameOrUniqueName};"
                + $"sitting_direction={resolved.GetSittingDirection()}" + staleReading,
                this.TryCreateLocalObservation(Game1.player));

        return this.RememberTerminal(
            requestId,
            executionId,
            ExecutionState.Rejected,
            "sit_seat_not_handled",
            $"target={expectedTargetId};tile={targetX},{targetY};location={location.NameOrUniqueName};"
            + $"sitting={Game1.player.IsSitting().ToString().ToLowerInvariant()};can_move={Game1.player.CanMove.ToString().ToLowerInvariant()};"
            + $"emoting={Game1.player.IsEmoting.ToString().ToLowerInvariant()}" + staleReading,
            this.TryCreateLocalObservation(Game1.player));
    }

    /// <summary>
    /// Stands the actor up through <see cref="Farmer.StopSitting"/>, and says so when it was not sitting.
    /// </summary>
    public LocalExecutionReceipt RequestLocalStandUp(BridgeExecutionRequest request, IExecutionLedger ledger)
    {
        if (this.OpenDispatchEnvelope(request, ledger, out string executionId) is DispatchEnvelope.Answered alreadyAnswered)
            return alreadyAnswered.Receipt;

        long staleReadingBy = this.revision - request.ExpectedRevision;
        string staleReading = staleReadingBy > 0 ? $";stale_reading_accepted_by={staleReadingBy}" : string.Empty;
        this.revision++;

        if (!this.TryGetBoundActor(out Farmer? actor, out string guardReason) || actor is null)
            return this.RememberTerminal(request.RequestId, executionId, ExecutionState.Rejected, guardReason, null);

        // NOT SEATED IS A NAMED REFUSAL, NOT AN EMPTY SUCCESS: `StopSitting` returns immediately when the actor owns no seat
        // (Farmer.cs:4567-4570), so a success here would claim a posture change that did not happen.
        if (!actor.IsSitting())
            return this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Rejected,
                "stand_up_not_sitting",
                "sitting=false;native_dispatched=false" + staleReading,
                this.TryCreateLocalObservation(actor));

        try
        {
            // `animate: false` is the engine's own no-animation release (`Furniture.cs` never runs), which is what makes this
            // safe to call from a frame that is also handing the body to the next action: nothing is left mid-animation.
            actor.StopSitting(animate: false);
        }
        catch (Exception nativeException)
        {
            return this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Uncertain,
                "stand_up_native_exception",
                $"native_exception={nativeException.GetType().Name};sitting_after={actor.IsSitting().ToString().ToLowerInvariant()}"
                + staleReading,
                this.TryCreateLocalObservation(actor));
        }

        return actor.IsSitting()
            ? this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Rejected,
                "stand_up_not_handled",
                "sitting=true;native_dispatched=true" + staleReading,
                this.TryCreateLocalObservation(actor))
            : this.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Succeeded,
                "stood_up",
                "native_dispatched=true" + staleReading,
                this.TryCreateLocalObservation(actor));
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
        out string reasonCode,
        out string evidence)
    {
        seat = null;
        if (!TryResolvePlacedPiece(
                location,
                x,
                y,
                expectedTargetId,
                notFoundCode: "sit_seat_target_not_found",
                changedCode: "sit_seat_target_changed",
                ambiguousCode: "sit_seat_target_identity_ambiguous",
                out Furniture? resolved,
                out reasonCode,
                out evidence))
            return false;
        List<Vector2> places = resolved!.GetSeatPositions();
        int taken = resolved.GetSittingFarmerCount();
        string identity = $"target={expectedTargetId};tile={x},{y};location={location.NameOrUniqueName};seat_positions={places.Count};taken={taken}";
        if (places.Count == 0)
        {
            reasonCode = "sit_seat_not_a_seat";
            evidence = identity;
            return false;
        }
        // THE ACTOR'S OWN PLACE DOES NOT COUNT AS TAKEN: a companion already sitting on this bench must be able to be told to
        // sit on it again without the full-bench refusal.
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
}
