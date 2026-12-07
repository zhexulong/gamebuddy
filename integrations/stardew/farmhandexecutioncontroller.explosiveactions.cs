using System;
using System.Collections.Generic;
using System.Globalization;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.Objects;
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
// `BombBlastPolicy` (Core) so the six codes and the postcondition are pinned without a game instance. This file only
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
        if (ResolveLiveSlot(Game1.player, expectedQualifiedItemId, item => BombBlastPolicy.IsBomb(item.QualifiedItemId)) is not { Item: StardewValley.Object bomb })
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "bomb_not_held", $"slot={slot};expected_item={expectedQualifiedItemId};pack_changed_after_admission=true");

        int liveSlot = ResolveLiveSlot(Game1.player, bomb.QualifiedItemId, item => BombBlastPolicy.IsBomb(item.QualifiedItemId))?.Slot ?? slot;
        Vector2 tile = new(targetX, targetY);
        int radius = BombBlastRadiusTiles(bomb);
        Dictionary<Vector2, string> before = SnapshotBlastOccupants(location, targetX, targetY, radius);
        int staminaBefore = (int)Game1.player.Stamina;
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
            StaminaBefore: staminaBefore));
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
        if (location is null || !string.Equals(location.NameOrUniqueName, fuse.Location, StringComparison.Ordinal))
            outcome = BombFuseOutcome.LocationLost;
        else if (location.temporarySprites.Contains(fuse.Sprite))
            outcome = elapsedMs > Math.Min(FuseLookoutCeilingMs, fuse.DeadlineMs - fuse.LitAtMs)
                ? BombFuseOutcome.LookoutExpired
                : null;
        else
            outcome = fuse.Sprite.currentNumberOfLoops >= fuse.Sprite.totalNumberOfLoops
                ? BombFuseOutcome.FuseCompleted
                : BombFuseOutcome.SpriteRemovedEarly;

        if (outcome is not { } settled)
            return;

        this.slots.BombFuse.Clear();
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
            StaminaAfter: (int)Game1.player.Stamina));
        this.revision++;
        this.RememberTerminal(fuse.RequestId, fuse.ExecutionId, settlement.State, settlement.ReasonCode, settlement.Evidence);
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
        return verdict.Admitted
            ? null
            : new TileTargetRefusal(verdict.ReasonCode!, verdict.Evidence);
    }

    /// <summary>
    /// The radius the engine will use for this item, read from the engine's own sprite constructor rather than from a
    /// table here: `TemporaryAnimatedSprite(int, float, int, int, Vector2, bool, bool, GameLocation, Farmer)` assigns
    /// `bombRadius` from the sheet index alone (`TemporaryAnimatedSprite.cs:804-815`), so the four animation numbers this
    /// probe passes are inert and are not a claim about the fuse. The sprite the engine actually creates is re-read after
    /// the call, and ITS radius is the one the receipt publishes.
    /// </summary>
    internal static int BombBlastRadiusTiles(StardewValley.Object bomb) =>
        new TemporaryAnimatedSprite(
            bomb.ParentSheetIndex,
            animationInterval: 0f,
            animationLength: 1,
            numberOfLoops: 1,
            Vector2.Zero,
            flicker: false,
            flipped: false,
            Game1.currentLocation,
            Game1.player).bombRadius;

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

        if (ResolveLiveSlot(Game1.player, expectedQualifiedItemId, item => BombBlastPolicy.IsBomb(item.QualifiedItemId)) is not { } held
            || held.Item is not StardewValley.Object candidate
            || candidate.Stack <= 0)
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
    int StaminaBefore);
