using System;
using System.Collections.Generic;
using System.Globalization;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.Objects;
using StardewValley.Pathfinding;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew;

// THE EXPLOSIVE LANE: the one action that puts an engine-lit bomb into the world.
//
//   use_bomb   Object.placementAction's (O)286/(O)287/(O)288 branch, then the engine's own fuse.
//
// WHY. Measured `multiplayer-loop-73b4a9ec` day 4: she crafted a Cherry Bomb (`craft_item` receipt
// `recipe=Cherry Bomb; output=(O)286`) for 4 copper and 1 coal - the copper she was short of that day - and the product
// published no action that can put one into the world. The engine has the verb: `Object.placementAction` dispatches
// those three ids at `Object.cs:6353`, `:6388` and `:6423`. The fabric could be made and never used.
//
// THE SEAM IS TWO HALVES AND THE SECOND ONE IS LATER. `placementAction` for a bomb does NOT detonate: it broadcasts a
// lit sprite (`Game1.multiplayer.broadcastSprites`, Multiplayer.cs:460-479, which adds it to
// `location.temporarySprites` locally at :462) whose animation is 24 loops and whose endFunction removes only the fuse
// sparks. The detonation is `TemporaryAnimatedSprite.update` reaching `currentNumberOfLoops >= totalNumberOfLoops`
// (:1937-1969): it flashes the screen on every client whose current location is the bomb's, and on the MASTER it plays
// the explosion and calls `location.explode(tile, bombRadius, owner, damageFarmers: true, ...)` (:1967). So the receipt
// this action owes cannot be minted on the frame of the native call - it is minted when the fuse resolves, which is
// what `LocalBombFuseSpec` and `UpdateBombFuse` are for.
//
// THE RADIUS IS THE ENGINE'S, NEVER A TABLE. `TemporaryAnimatedSprite`'s bomb constructor assigns `bombRadius` from the
// sheet index alone: 286 -> 3, 287 -> 5, 288 -> 7 (`:804-815`). It is read here by constructing the same sprite the
// engine will construct (`BombBlastRadiusTiles`, before the call, so the safety refusal can happen at all), and then
// re-read from the sprite the engine actually created, which is what the receipt publishes. There is no radius constant
// in this file for a reader to trust.
//
// THE SAFETY REFUSALS ARE ADMISSION, NOT ADVICE. `bomb_would_catch_a_farmer` and `bomb_would_catch_a_building` are the
// product's rule that another player's save cannot be un-destroyed, and the decision itself lives in
// `BombBlastPolicy` (Core) so the six placement/fuse codes and the postcondition are pinned without a game instance, and
// the seventh - the escape precheck's `bomb_no_escape_path` - beside the engine clock in `BombEscapePolicy`. This file only
// fills that decision in - who stands where, what the blast would take - and then performs the engine's own call.
//
// NOTHING HERE IMPLEMENTS AN EXPLOSION. The blast, its damage, its drops and its terrain changes are `GameLocation.explode`
// reached through the engine's sprite. This lane's only writes are the native placement, the engine's own item decrement
// (`Utility.tryToPlaceItem`'s third step, Utility.cs:6955) and the receipt.
internal sealed partial class ExecutionManager
{
    /// <summary>The catalogue's id for this action, spelled once: the request names it, the catalogue publishes it.</summary>
    internal const string UseBombActionId = "use_bomb";

    /// <summary>
    /// How long this lane watches one fuse before it stops claiming to know what happened.
    ///
    /// <para>
    /// A lookout bound, not an engine fact: the engine's fuse is the sprite the placement branch builds with
    /// `(286/287/288, 100f, 1, 24)` (`Object.cs:6364`, `:6399`, `:6434`) accumulated at
    /// `TemporaryAnimatedSprite.cs:1730-1760` and shortened for the last five loops at `:2064-2067`, i.e. a bit over two
    /// seconds. Fifteen seconds is six times that, and the outcome when it expires is `Uncertain` rather than either
    /// verdict - a lookout that gave up measured nothing.
    /// </para>
    /// </summary>
    internal const long FuseLookoutCeilingMs = 15_000;

    /// <summary>
    /// How many ticks a still-burning escape may stand on the same tile before the route is planned again. Six frames
    /// is a tenth of a second at the engine's 60 FPS, which is short enough to notice a character in the way and long
    /// enough not to re-plan on the first frame of every step.
    /// </summary>
    private const int BombEscapeStallTicks = 6;

    /// <summary>The fuse this lane lit and has not settled, or null.</summary>
    private LocalBombFuseSpec? activeBombFuse => this.slots.BombFuse.Peek();

    /// <summary>
    /// Places one owned explosive through the engine's own placement branch. See the file header for the seam, the two
    /// halves and the refusals.
    ///
    /// <para>
    /// IT HANDS THE SEAM THE IDENTITY, THE GATE, THE REACH AND THE BODY, like every other tile-target request: the reach
    /// this action walks into is the engine's own placement reach (`Utility.withinRadiusOfPlayer(x, y, 1, f)`,
    /// Utility.cs:5720), and a request from further away walks in and writes on arrival rather than refusing.
    /// </para>
    /// </summary>
    public LocalExecutionReceipt RequestLocalUseBomb(
        string requestId,
        int slot,
        int targetX,
        int targetY,
        string expectedQualifiedItemId,
        long requestedDeadlineMs)
    {
        string expectedTargetId = BuildingBombTargetId(Game1.player.currentLocation, targetX, targetY);
        return this.RequestLocalTileTarget(
            UseBombActionId,
            requestId,
            targetX,
            targetY,
            expectedTargetId,
            requestedDeadlineMs,
            AdmissionActionabilityProfile.General,
            authorize: this.AuthorizeActorOnReadyWorld,
            gate: location => this.DescribeBombAdmission(location, targetX, targetY, expectedTargetId, slot, expectedQualifiedItemId),
            inReach: IsTileWithinNativeReach,
            execute: (executionId, admittedRequestId) => this.ExecuteUseBomb(executionId, admittedRequestId, slot, targetX, targetY, expectedQualifiedItemId, requestedDeadlineMs));
    }

    private LocalExecutionReceipt ExecuteUseBomb(
        string executionId,
        string requestId,
        int slot,
        int targetX,
        int targetY,
        string expectedQualifiedItemId,
        long requestedDeadlineMs)
    {
        GameLocation location = Game1.player.currentLocation;
        // THE ADMISSION IS RE-ASKED HERE, not carried over from the request half: the body has walked since, and both
        // questions ("would the engine place it", "who is standing in the blast") are read off a world the walk changed.
        TileTargetGate answer = this.DescribeBombAdmission(location, targetX, targetY, BuildingBombTargetId(location, targetX, targetY), slot, expectedQualifiedItemId) is { } refused
            ? TileTargetGate.Refused(refused)
            : TileTargetGate.Resolved(targetX, targetY);
        if (answer.Refusal is not null)
            return this.RememberTileTargetAnswer(requestId, executionId, answer);
        // The admission above just proved the pack holds one, so this is the same resolution one tick later: a pack that
        // changed in between is a pack that no longer holds the explosive, and that is the card's own refusal.
        LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, item => BombBlastPolicy.IsBomb(item.QualifiedItemId));
        if (held.Missing)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, BombBlastPolicy.NotHeldRefusal, $"slot={slot};expected_item={expectedQualifiedItemId};pack_changed_after_admission=true");
        if (held.PresentButUnsupported || held.Item is not StardewValley.Object bomb)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "bomb_not_supported_item", $"slot={held.Slot};expected_item={expectedQualifiedItemId};slot_item={held.Item?.QualifiedItemId ?? "none"};item_type={held.Item?.GetType().Name ?? "none"};named_slot={slot}");

        int liveSlot = held.Slot;
        Vector2 tile = new(targetX, targetY);
        int radius = BombBlastRadiusTiles(bomb);
        Dictionary<Vector2, string> before = SnapshotBlastOccupants(location, targetX, targetY, radius);
        int staminaBefore = (int)Game1.player.Stamina;
        int healthBefore = Game1.player.health;
        int previousSlot = Game1.player.CurrentToolIndex;
        bool placed;
        try
        {
            // The native ingress's own three steps (`Utility.tryToPlaceItem`, Utility.cs:6947-6955): the held slot, the
            // placement call, and the decrement. The placement is the ENGINE's - it is what lights the fuse.
            Game1.player.CurrentToolIndex = liveSlot;
            placed = bomb.placementAction(location, targetX * 64 + 32, targetY * 64 + 32, Game1.player);
            if (placed)
                Game1.player.reduceActiveItemByOne();
        }
        catch (Exception nativeException)
        {
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Uncertain,
                BombBlastPolicy.FuseInterruptedRefusal,
                $"tile={targetX},{targetY};location={location.NameOrUniqueName};slot={liveSlot};item={bomb.QualifiedItemId};native_exception={nativeException.GetType().Name};native_call_ran_unknown=true");
        }
        finally
        {
            Game1.player.CurrentToolIndex = previousSlot;
        }

        if (!placed)
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Rejected,
                BombBlastPolicy.TargetNotStandableRefusal,
                $"tile={targetX},{targetY};location={location.NameOrUniqueName};slot={liveSlot};item={bomb.QualifiedItemId};native_placement=false");

        TemporaryAnimatedSprite? lit = FindLitBombSprite(location, tile);
        if (lit is null)
        {
            // The engine answered "placed" and no fuse is in the location's sprite list: the one state this lane cannot
            // read. Reported as uncertain with the native fact named, never as a detonation.
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Uncertain,
                BombBlastPolicy.FuseInterruptedRefusal,
                $"tile={targetX},{targetY};location={location.NameOrUniqueName};item={bomb.QualifiedItemId};fuse_sprite=none;native_placement=true;settled_by=engine_flag:bomb_sprite_absent");
        }

        this.slots.BombFuse.Assign(new LocalBombFuseSpec(
            ExecutionId: executionId,
            RequestId: requestId,
            Location: location.NameOrUniqueName,
            TileX: targetX,
            TileY: targetY,
            QualifiedItemId: bomb.QualifiedItemId,
            Sprite: lit,
            BlastRadiusTiles: lit.bombRadius,
            LitAtMs: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            DeadlineMs: requestedDeadlineMs,
            ObjectsBefore: before,
            StaminaBefore: staminaBefore)
        {
            HealthBefore = healthBefore,
            FuseIntervalMs = lit.interval,
            FuseTotalLoops = lit.totalNumberOfLoops,
            MovementTilesPerSecond = BombMovementTilesPerSecond(Game1.player),
        });
        return this.RememberTerminal(
            requestId,
            executionId,
            ExecutionState.Accepted,
            "accepted",
            $"tile={targetX},{targetY};blast_radius_tiles={lit.bombRadius.ToString(CultureInfo.InvariantCulture)};fuse=lit");
    }

    /// <summary>
    /// Settles one burning fuse, once per tick, from what the world shows. The three facts it decides between are the
    /// engine's own: the sprite is still in the location's list (still burning), the sprite's loop counter reached its
    /// total (the branch that detonates, TemporaryAnimatedSprite.cs:1937-1969), or the sprite left early / the map did.
    ///
    /// <para>
    /// NOTHING HERE BLOCKS. The Mod cannot wait out a fuse on the game thread, and this lane does not try: the request is
    /// answered `accepted` when the fuse is lit and settled from a later tick exactly as a tool approach is.
    /// </para>
    /// </summary>
    private void UpdateBombFuse()
    {
        if (this.activeBombFuse is not { } fuse)
            return;

        long elapsedMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - fuse.LitAtMs;
        GameLocation? location = Game1.player.currentLocation;
        BombFuseOutcome? outcome = null;
        string? interruptionCause = null;
        ActorDisposition disposition = WorldModel.Classify(WorldModel.ReadFacts(Game1.player));
        if (location is null || !string.Equals(location.NameOrUniqueName, fuse.Location, StringComparison.Ordinal))
            outcome = BombFuseOutcome.LocationLost;
        else if (disposition.Kind == ActorDispositionKind.Event)
        {
            outcome = BombFuseOutcome.LocationLost;
            interruptionCause = "event_started";
        }
        else if (disposition.Kind == ActorDispositionKind.PassOut)
        {
            outcome = BombFuseOutcome.LocationLost;
            interruptionCause = "actor_passed_out";
        }
        else if (location.temporarySprites.Contains(fuse.Sprite))
            outcome = elapsedMs > Math.Min(FuseLookoutCeilingMs, fuse.DeadlineMs - fuse.LitAtMs)
                ? BombFuseOutcome.LookoutExpired
                : null;
        else
            outcome = fuse.Sprite.currentNumberOfLoops >= fuse.Sprite.totalNumberOfLoops
                ? BombFuseOutcome.FuseCompleted
                : BombFuseOutcome.SpriteRemovedEarly;

        if (outcome is not { } settled)
        {
            if (location is not null)
                this.AdvanceBombEscape(fuse, location);
            return;
        }

        this.slots.BombFuse.Clear();
        this.StopBombEscapeMovement(fuse);
        BombFuseSettlement settlement = BombBlastPolicy.Settle(new BombFuseObservation(
            Outcome: settled,
            Location: fuse.Location,
            TileX: fuse.TileX,
            TileY: fuse.TileY,
            QualifiedItemId: fuse.QualifiedItemId,
            FuseElapsedMs: elapsedMs,
            BlastRadiusTiles: fuse.BlastRadiusTiles,
            DestroyedObjects: settled == BombFuseOutcome.FuseCompleted && location is not null
                ? CountBlastDestroyed(location, fuse)
                : 0,
            StaminaBefore: fuse.StaminaBefore,
            StaminaAfter: (int)Game1.player.Stamina)
        {
            HealthBefore = fuse.HealthBefore,
            HealthAfter = Game1.player.health,
            EscapeBlocked = fuse.EscapeBlocked,
            StopRequestedDuringFuse = fuse.StopRequestedDuringFuse,
            OtherFarmerEnteredDuringFuse = fuse.OtherFarmerEnteredDuringFuse,
            InterruptionCause = interruptionCause,
        });
        this.revision++;
        this.RememberTerminal(fuse.RequestId, fuse.ExecutionId, settlement.State, settlement.ReasonCode, settlement.Evidence);
    }

    /// <summary>
    /// Moves the body one tick along the escape it planned, or plans one when the old route is gone. The engine's sprite
    /// is the clock: the plan is judged against what is LEFT of the fuse, so a replan cannot promise a walk the engine
    /// will interrupt. A route that no longer exists marks the fuse blocked and stops the body where it is; the
    /// explosion still settles the one terminal with that fact.
    /// </summary>
    private void AdvanceBombEscape(LocalBombFuseSpec fuse, GameLocation location)
    {
        if (!Game1.shouldTimePass())
            return;

        if (OtherFarmerInBlast(location, fuse) is { } risked)
        {
            fuse = risked;
            this.slots.BombFuse.Assign(fuse);
        }

        Farmer actor = Game1.player;
        int tileX = actor.TilePoint.X;
        int tileY = actor.TilePoint.Y;
        if (!ActorInsideBlast(fuse))
        {
            if (!fuse.EscapeReached)
            {
                this.StopBombEscapeMovement(fuse);
                this.slots.BombFuse.Assign(fuse with
                {
                    EscapeReached = true,
                    EscapePath = Array.Empty<TilePoint>(),
                    EscapeController = null,
                    EscapeStalledTicks = 0,
                });
            }

            return;
        }

        if (fuse.EscapeBlocked)
        {
            this.StopBombEscapeMovement(fuse);
            return;
        }

        int stalledTicks = tileX == fuse.EscapeLastTileX && tileY == fuse.EscapeLastTileY
            ? fuse.EscapeStalledTicks + 1
            : 0;
        bool replan = fuse.EscapePath.Count == 0
            || actor.controller is null
            || stalledTicks >= BombEscapeStallTicks;
        if (replan)
        {
            BombEscapeVerdict plan = BombEscapePolicy.Plan(BuildBombEscapeRequest(
                location,
                fuse.Sprite,
                fuse.TileX,
                fuse.TileY,
                fuse.MovementTilesPerSecond));
            if (!plan.Admitted)
            {
                this.StopBombEscapeMovement(fuse);
                this.slots.BombFuse.Assign(fuse with
                {
                    EscapePath = Array.Empty<TilePoint>(),
                    EscapeController = null,
                    EscapeBlocked = true,
                    EscapeStalledTicks = 0,
                    EscapeLastTileX = tileX,
                    EscapeLastTileY = tileY,
                });
                return;
            }

            PathFindController? controller = InstallBombEscapePath(location, actor, plan.Path);
            this.slots.BombFuse.Assign(fuse with
            {
                EscapePath = plan.Path,
                EscapeBudgetSteps = plan.EscapeBudgetSteps,
                EscapeController = controller,
                EscapeBlocked = false,
                EscapeReached = false,
                EscapeStalledTicks = 0,
                EscapeLastTileX = tileX,
                EscapeLastTileY = tileY,
            });
            return;
        }

        this.slots.BombFuse.Assign(fuse with
        {
            EscapeStalledTicks = stalledTicks,
            EscapeLastTileX = tileX,
            EscapeLastTileY = tileY,
        });
    }

    /// <summary>
    /// Whether the actor's real bounding box still overlaps the blast's pixel damage square. Tile membership is not
    /// enough: while walking off the edge, a body whose tile index is already outside can still be clipped by the
    /// square, so stopping on the tile boundary let a live fuse take health after `EscapeReached`.
    /// </summary>
    private static bool ActorInsideBlast(LocalBombFuseSpec fuse)
    {
        Rectangle box = Game1.player.GetBoundingBox();
        return BombBlastPolicy.CoversBox(fuse.TileX, fuse.TileY, fuse.BlastRadiusTiles, box.X, box.Y, box.Width, box.Height);
    }

    /// <summary>Another farmer who walked into the square while the fuse burns is a residual risk the receipt records.</summary>
    private static LocalBombFuseSpec? OtherFarmerInBlast(GameLocation location, LocalBombFuseSpec fuse)
    {
        if (fuse.OtherFarmerEnteredDuringFuse)
            return null;
        foreach (Farmer farmer in location.farmers)
        {
            if (farmer is null
                || ReferenceEquals(farmer, Game1.player)
                || !BombBlastPolicy.Covers(fuse.TileX, fuse.TileY, fuse.BlastRadiusTiles, farmer.TilePoint.X, farmer.TilePoint.Y))
                continue;
            return fuse with { OtherFarmerEnteredDuringFuse = true };
        }

        return null;
    }

    /// <summary>
    /// Installs the planned cardinal route on the engine's own path controller, so the walk itself uses the engine's
    /// collision handling. The controller is retained on the spec because only the one this lane installed may be
    /// cleared: a controller somebody else armed is not this fuse's to drop.
    /// </summary>
    private static PathFindController? InstallBombEscapePath(GameLocation location, Farmer actor, IReadOnlyList<TilePoint> path)
    {
        if (path.Count == 0)
            return null;
        var steps = new Stack<Point>();
        for (int index = path.Count - 1; index >= 0; index--)
            steps.Push(new Point(path[index].X, path[index].Y));
        TilePoint goal = path[^1];
        var controller = new PathFindController(steps, location, actor, new Point(goal.X, goal.Y));
        actor.controller = controller;
        return controller;
    }

    /// <summary>Stops only the walk this fuse installed, and only while it is still the actor's controller.</summary>
    private void StopBombEscapeMovement(LocalBombFuseSpec fuse)
    {
        if (fuse.EscapeController is not null && ReferenceEquals(Game1.player.controller, fuse.EscapeController))
            Game1.player.controller = null;
        Game1.player.Halt();
    }

    /// <summary>
    /// One request's admission, in the card's own order - the pack, the map, the engine's own placement predicate, then
    /// what the blast would take - with every fact the decision needs read off the world this half is about to change.
    ///
    /// <para>
    /// THE OCCUPANTS ARE READ, NOT GUESSED. A farmer is every <c>location.farmers</c> entry but the actor: the bomb's own
    /// damage is computed on each player's own client (`GameLocation.damagePlayers`, :13357-13370, which reads
    /// <c>Game1.player</c>), so a farmer this client did not place is exactly the harm this refusal exists to prevent. A
    /// building is any footprint tile of a <c>Building</c>. An object counts when the engine's own markers say it is a
    /// PLACED THING rather than the scenery a bomb is for: a big craftable (machines, chests, kegs), anything holding an
    /// object, or a piece of furniture - the objects a blast would take irreversibly. Rocks, weeds and twigs are the
    /// bomb's business and are not refused.
    /// </para>
    /// </summary>
    private TileTargetRefusal? DescribeBombAdmission(GameLocation location, int targetX, int targetY, string expectedTargetId, int slot, string expectedQualifiedItemId)
    {
        // THE IDENTITY IS THE TILE'S, AND IT IS RE-READ WHERE IT IS USED. The request's identity is minted from the map it
        // was accepted on; a walk that ended on another map means the bomb would land somewhere the caller never named, so
        // that is a named refusal rather than a placement.
        if (!string.Equals(BuildingBombTargetId(location, targetX, targetY), expectedTargetId, StringComparison.Ordinal))
            return new TileTargetRefusal("use_bomb_target_changed", $"target={targetX},{targetY};published={expectedTargetId};live={BuildingBombTargetId(location, targetX, targetY)}");
        if (!TryResolveBombSlot(slot, expectedQualifiedItemId, out StardewValley.Object? bomb, out string refusalCode, out string refusalEvidence))
            return new TileTargetRefusal(refusalCode, refusalEvidence);

        int radius = BombBlastRadiusTiles(bomb!);
        List<BombBlastOccupant> occupants = new();
        foreach (Farmer farmer in location.farmers)
        {
            if (farmer is null
                || ReferenceEquals(farmer, Game1.player)
                || !BombBlastPolicy.Covers(targetX, targetY, radius, farmer.TilePoint.X, farmer.TilePoint.Y))
                continue;
            occupants.Add(new BombBlastOccupant(BombBlastOccupantKind.Farmer, farmer.Name, farmer.TilePoint.X, farmer.TilePoint.Y));
        }

        foreach (Building building in location.buildings)
        {
            if (building is null)
                continue;
            bool caught = false;
            for (int x = targetX - radius; x <= targetX + radius && !caught; x++)
            {
                for (int y = targetY - radius; y <= targetY + radius && !caught; y++)
                    caught = building.occupiesTile(new Vector2(x, y));
            }

            if (caught)
                occupants.Add(new BombBlastOccupant(BombBlastOccupantKind.Building, building.buildingType.Value, building.tileX.Value, building.tileY.Value));
        }

        foreach (KeyValuePair<Vector2, StardewValley.Object> entry in BlastObjectTiles(location, targetX, targetY, radius))
        {
            if (entry.Value is Furniture || entry.Value.bigCraftable.Value || entry.Value.heldObject.Value is not null)
                occupants.Add(new BombBlastOccupant(BombBlastOccupantKind.DestructibleObject, entry.Value.QualifiedItemId, (int)entry.Key.X, (int)entry.Key.Y));
        }

        foreach (Furniture piece in location.furniture)
        {
            if (piece is null || !BombBlastPolicy.Covers(targetX, targetY, radius, (int)piece.TileLocation.X, (int)piece.TileLocation.Y))
                continue;
            occupants.Add(new BombBlastOccupant(BombBlastOccupantKind.DestructibleObject, piece.QualifiedItemId, (int)piece.TileLocation.X, (int)piece.TileLocation.Y));
        }

        Vector2 tile = new(targetX, targetY);
        bool engineAdmits = Utility.playerCanPlaceItemHere(location, bomb!, targetX * 64 + 32, targetY * 64 + 32, Game1.player)
            && bomb!.canBePlacedHere(location, tile);
        BombPlacementVerdict verdict = BombBlastPolicy.CheckTarget(new BombPlacementRequest(
            Slot: slot,
            SlotQualifiedItemId: bomb!.QualifiedItemId,
            MapWidth: location.map.Layers[0].LayerWidth,
            MapHeight: location.map.Layers[0].LayerHeight,
            TileX: targetX,
            TileY: targetY,
            EngineAdmitsPlacement: engineAdmits,
            BlastRadiusTiles: radius,
            Occupants: occupants));
        if (!verdict.Admitted)
            return new TileTargetRefusal(verdict.ReasonCode!, verdict.Evidence);

        // THE ESCAPE PRECHECK IS THE ENGINE'S CLOCK. `FuseLookoutCeilingMs` is only the lookout's wall-clock bound; the
        // budget here is the sprite the placement branch will build, minus a named jitter margin, over the actor's live
        // movement speed. No route (or a route the fuse cannot pay for) refuses the placement before anything is lit.
        BombEscapeVerdict escape = BombEscapePolicy.Plan(BuildBombEscapeRequest(
            location,
            BombFuseProbe(bomb),
            targetX,
            targetY,
            BombMovementTilesPerSecond(Game1.player)));
        return escape.Admitted
            ? null
            : new TileTargetRefusal(BombEscapePolicy.NoEscapePathRefusal, escape.Evidence);
    }

    /// <summary>
    /// The radius the engine will use for this item, read from the engine's own sprite constructor rather than from a
    /// table here: `TemporaryAnimatedSprite(int, float, int, int, Vector2, bool, bool, GameLocation, Farmer)` assigns
    /// `bombRadius` from the sheet index alone (`TemporaryAnimatedSprite.cs:804-815`), so the four animation numbers this
    /// probe passes are inert and are not a claim about the fuse. The sprite the engine actually creates is re-read after
    /// the call, and ITS radius is the one the receipt publishes.
    /// </summary>
    internal static int BombBlastRadiusTiles(StardewValley.Object bomb) => BombFuseProbe(bomb).bombRadius;

    /// <summary>
    /// The sprite the engine's placement branch will build, constructed WITHOUT broadcasting it: `Object.placementAction`
    /// dispatches the three explosives to `new TemporaryAnimatedSprite(sheet, 100f, 1, 24, position, ...)`
    /// (`Object.cs:6364`, `:6399`, `:6434`), so the interval, the loop count and the radius come from the engine's own
    /// constructor rather than from a table here. Nothing is lit by constructing it: the sprite is only read.
    /// </summary>
    internal static TemporaryAnimatedSprite BombFuseProbe(StardewValley.Object bomb) =>
        new(
            bomb.ParentSheetIndex,
            animationInterval: 100f,
            animationLength: 1,
            numberOfLoops: 24,
            Vector2.Zero,
            flicker: false,
            flipped: false,
            Game1.currentLocation,
            Game1.player);

    /// <summary>
    /// The actor's real walking rate in tiles per second, from the engine's own `getMovementSpeed()` (pixels per frame):
    /// the frame length is the live game's elapsed time, and one tile is 64 pixels.
    /// </summary>
    private static double BombMovementTilesPerSecond(Farmer actor)
    {
        double frameMs = Game1.currentGameTime.ElapsedGameTime.TotalMilliseconds;
        return frameMs <= 0 ? 0 : actor.getMovementSpeed() * (1000.0 / frameMs) / 64.0;
    }

    /// <summary>The placement or replan question for one sprite, with the terrain read from the actor's own map.</summary>
    private static BombEscapeRequest BuildBombEscapeRequest(
        GameLocation location,
        TemporaryAnimatedSprite sprite,
        int targetX,
        int targetY,
        double movementTilesPerSecond) =>
        new(
            Actor: new TilePoint(Game1.player.TilePoint.X, Game1.player.TilePoint.Y),
            TargetX: targetX,
            TargetY: targetY,
            BlastRadiusTiles: sprite.bombRadius,
            Fuse: new BombFuseTiming(sprite.interval, sprite.totalNumberOfLoops, sprite.currentNumberOfLoops, sprite.timer),
            MovementTilesPerSecond: movementTilesPerSecond,
            CanStand: tile => StardewBodyController.IsStandableTile(location, Game1.player, new Vector2(tile.X, tile.Y)));

    /// <summary>
    /// The objects standing on the blast's square, read the way the engine reads them (`GameLocation.explode` asks
    /// <c>objects.TryGetValue</c> per tile, :13420 and :13454), so the occupants and the destroyed count come from the same
    /// question and the same collection.
    /// </summary>
    private static List<KeyValuePair<Vector2, StardewValley.Object>> BlastObjectTiles(GameLocation location, int targetX, int targetY, int radius)
    {
        List<KeyValuePair<Vector2, StardewValley.Object>> found = new();
        for (int x = targetX - radius; x <= targetX + radius; x++)
        {
            for (int y = targetY - radius; y <= targetY + radius; y++)
            {
                Vector2 tile = new(x, y);
                if (!BombBlastPolicy.Covers(targetX, targetY, radius, x, y))
                    continue;
                if (location.objects.TryGetValue(tile, out StardewValley.Object? standing) && standing is not null)
                    found.Add(new KeyValuePair<Vector2, StardewValley.Object>(tile, standing));
            }
        }

        return found;
    }

    /// <summary>The qualified id of every object on a blast tile before the explosion, so the receipt can count what the blast took.</summary>
    private static Dictionary<Vector2, string> SnapshotBlastOccupants(GameLocation location, int targetX, int targetY, int radius)
    {
        Dictionary<Vector2, string> before = new();
        foreach (KeyValuePair<Vector2, StardewValley.Object> entry in BlastObjectTiles(location, targetX, targetY, radius))
            before[entry.Key] = entry.Value.QualifiedItemId;
        return before;
    }

    /// <summary>
    /// How many of those objects the engine's blast actually took: gone from the location, or replaced by something else
    /// on the same tile. A count of what moved is the card's `destroyed_objects`, and it is read off the world rather than
    /// derived from the radius - an empty floor is a count of zero, not a missing measurement.
    /// </summary>
    private static int CountBlastDestroyed(GameLocation location, LocalBombFuseSpec fuse)
    {
        int destroyed = 0;
        foreach (KeyValuePair<Vector2, string> entry in fuse.ObjectsBefore)
        {
            if (!location.objects.TryGetValue(entry.Key, out StardewValley.Object? now)
                || now is null
                || !string.Equals(now.QualifiedItemId, entry.Value, StringComparison.Ordinal))
                destroyed++;
        }

        return destroyed;
    }

    /// <summary>The sprite the engine lit at this tile: the bomb branch's own duplicate guard keys it by position (`Object.cs:6357`).</summary>
    private static TemporaryAnimatedSprite? FindLitBombSprite(GameLocation location, Vector2 tile)
    {
        foreach (TemporaryAnimatedSprite sprite in location.temporarySprites)
        {
            if (sprite is null || sprite.bombRadius <= 0)
                continue;
            if (sprite.position.Equals(tile * 64f))
                return sprite;
        }

        return null;
    }

    /// <summary>
    /// The pack's answer, or the card's <c>bomb_not_held</c>: the named slot must exist, hold a live stack, hold the item
    /// the request named, and hold one of the three explosives the engine's placement branch dispatches.
    ///
    /// <para>
    /// THE SLOT IS READ THROUGH <c>ResolveLiveSlot</c> ON THE WAY IN, because a plan's `slot` is where the item was when the
    /// snapshot was taken and a sibling node may have re-packed the bag since; the item id is the fact that survives, and
    /// the write uses the slot the live pack answers with. This resolution answers "does the pack hold this explosive",
    /// while the caller's own index is still what the refusal names.
    /// </para>
    /// </summary>
    private static bool TryResolveBombSlot(int slot, string expectedQualifiedItemId, out StardewValley.Object? bomb, out string reasonCode, out string evidence)
    {
        bomb = null;
        reasonCode = "accepted";
        evidence = string.Empty;
        if (!BombBlastPolicy.IsBomb(expectedQualifiedItemId))
        {
            reasonCode = "bomb_not_held";
            evidence = $"slot={slot};expected_item={expectedQualifiedItemId};bomb_items={string.Join("|", BombBlastPolicy.BombItemIds)}";
            return false;
        }

        LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, item => BombBlastPolicy.IsBomb(item.QualifiedItemId));
        if (held.PresentButUnsupported)
        {
            reasonCode = "bomb_not_supported_item";
            evidence = $"slot={held.Slot};expected_item={expectedQualifiedItemId};slot_item={held.Item?.QualifiedItemId ?? "none"};item_type={held.Item?.GetType().Name ?? "none"};named_slot={slot}";
            return false;
        }
        if (held.Missing || held.Item is not StardewValley.Object candidate || candidate.Stack <= 0)
        {
            reasonCode = "bomb_not_held";
            evidence = $"slot={slot};expected_item={expectedQualifiedItemId};slot_item={(slot >= 0 && slot < Game1.player.Items.Count ? Game1.player.Items[slot]?.QualifiedItemId ?? "empty" : "out_of_range")}";
            return false;
        }

        bomb = candidate;
        return true;
    }

    /// <summary>
    /// The identity an approach leg echoes back. The action's own arguments are the item and the tile, so the tile is the
    /// whole subject: a bomb has no published target row to copy an id from, and inventing a discovery family for it is a
    /// different unit.
    /// </summary>
    private static string BuildingBombTargetId(GameLocation location, int targetX, int targetY) =>
        $"bomb_tile_{location.NameOrUniqueName}_{targetX}_{targetY}";
}

/// <summary>
/// One lit fuse this Mod is watching: the sprite the engine created, where it burns, and the world that must be compared
/// afterwards. It is the only state <c>use_bomb</c> keeps between ticks.
/// </summary>
internal sealed record LocalBombFuseSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TileX,
    int TileY,
    string QualifiedItemId,
    TemporaryAnimatedSprite Sprite,
    int BlastRadiusTiles,
    long LitAtMs,
    long DeadlineMs,
    IReadOnlyDictionary<Vector2, string> ObjectsBefore,
    int StaminaBefore)
{
    /// <summary>The actor's health when the fuse was lit, so the terminal reports the blast's real self-damage.</summary>
    internal int HealthBefore { get; init; }

    /// <summary>The fuse interval the engine's own sprite carries, not the lookout's wall-clock ceiling.</summary>
    internal double FuseIntervalMs { get; init; } = 100;

    /// <summary>The sprite's own loop count, read from the sprite the engine created.</summary>
    internal int FuseTotalLoops { get; init; } = 24;

    /// <summary>The actor's live walking rate at ignition, in tiles per second.</summary>
    internal double MovementTilesPerSecond { get; init; }

    /// <summary>The route this fuse's escape is walking this tick.</summary>
    internal IReadOnlyList<TilePoint> EscapePath { get; init; } = Array.Empty<TilePoint>();

    /// <summary>The number of cardinal steps the remaining engine fuse could pay for.</summary>
    internal int EscapeBudgetSteps { get; init; }

    /// <summary>The controller this fuse installed, so only the one it owns is ever cleared.</summary>
    internal PathFindController? EscapeController { get; init; }

    /// <summary>Whether the actor is already on ground outside the blast square.</summary>
    internal bool EscapeReached { get; init; }

    /// <summary>Whether a replan found no route the fuse can pay for.</summary>
    internal bool EscapeBlocked { get; init; }

    /// <summary>Whether a player STOP arrived while the escape was still moving.</summary>
    internal bool StopRequestedDuringFuse { get; init; }

    /// <summary>Whether another farmer walked into the square while the fuse burned.</summary>
    internal bool OtherFarmerEnteredDuringFuse { get; init; }

    /// <summary>The tile the last escape tick observed, for stall detection.</summary>
    internal int EscapeLastTileX { get; init; } = int.MinValue;

    /// <summary>The tile the last escape tick observed, for stall detection.</summary>
    internal int EscapeLastTileY { get; init; } = int.MinValue;

    /// <summary>How many consecutive ticks the actor has not left the observed tile.</summary>
    internal int EscapeStalledTicks { get; init; }
}
