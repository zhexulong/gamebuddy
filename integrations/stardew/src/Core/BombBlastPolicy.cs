using System;
using System.Collections.Generic;
using System.Globalization;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew.Core;

/// <summary>What kind of thing stands on one tile of the blast, in the engine's own terms.</summary>
public enum BombBlastOccupantKind
{
    /// <summary>A <c>Farmer</c> - the player, the companion, or another farmhand.</summary>
    Farmer,

    /// <summary>A <c>Building</c> on the location's own building list.</summary>
    Building,

    /// <summary>An object on the tile whose own <c>onExplosion</c> says the blast destroys it.</summary>
    DestructibleObject,
}

/// <summary>One thing standing in the blast's square, placed by its own tile.</summary>
public readonly record struct BombBlastOccupant(BombBlastOccupantKind Kind, string Label, int X, int Y);

/// <summary>
/// One <c>use_bomb</c> admission request, as the Mod can read it off the game thread.
///
/// <para>
/// EVERY FIELD IS A FACT SOMEONE ELSE DECIDED. <see cref="Slot"/>/<see cref="SlotQualifiedItemId"/> are the pack's
/// own answer, <see cref="EngineAdmitsPlacement"/> is
/// <c>Utility.playerCanPlaceItemHere</c> &amp;&amp; <c>Object.canBePlacedHere</c> (Utility.cs:5727-5750) - the same
/// pair <c>Utility.tryToPlaceItem</c> requires at :6947 - and
/// <see cref="BlastRadiusTiles"/> is read from the engine's own <c>TemporaryAnimatedSprite.bombRadius</c>
/// (TemporaryAnimatedSprite.cs:806-815), never from a table here.
/// </para>
/// </summary>
public readonly record struct BombPlacementRequest(
    int Slot,
    string SlotQualifiedItemId,
    int MapWidth,
    int MapHeight,
    int TileX,
    int TileY,
    bool EngineAdmitsPlacement,
    int BlastRadiusTiles,
    IReadOnlyList<BombBlastOccupant> Occupants)
{
    /// <summary>A request whose slot holds <paramref name="qualifiedItemId"/>, on a map that covers the tile, with nothing in the blast.</summary>
    public static BombPlacementRequest Held(
        string qualifiedItemId,
        int slot,
        int mapWidth,
        int mapHeight,
        int tileX,
        int tileY) =>
        new(
            slot,
            qualifiedItemId,
            mapWidth,
            mapHeight,
            tileX,
            tileY,
            EngineAdmitsPlacement: true,
            BlastRadiusTiles: 0,
            Occupants: Array.Empty<BombBlastOccupant>());
}

/// <summary>The admission answer: the refusal code, or null when the request may be placed.</summary>
public readonly record struct BombPlacementVerdict(string? ReasonCode, string Evidence)
{
    public bool Admitted => this.ReasonCode is null;
}

/// <summary>What the lookout saw happen to the fuse.</summary>
public enum BombFuseOutcome
{
    /// <summary>The engine's sprite ran its whole fuse out - the branch that detonates (TemporaryAnimatedSprite.cs:1955-1969).</summary>
    FuseCompleted,

    /// <summary>The sprite left the location's sprite list before its fuse ran out.</summary>
    SpriteRemovedEarly,

    /// <summary>The bomber is no longer standing on the map the bomb was placed on.</summary>
    LocationLost,

    /// <summary>The lookout's own bound expired with the sprite still burning, so the outcome was not observed.</summary>
    LookoutExpired,
}

/// <summary>The settled outcome of one fuse, in the wire's own state and the card's own reason code.</summary>
public readonly record struct BombFuseSettlement(ExecutionState State, string ReasonCode, string Evidence);

/// <summary>
/// Everything one fuse settlement is allowed to say, gathered where the Mod read it.
///
/// <para>
/// THE FIELD SET IS THE ACTION'S KEY SET, exactly - <c>location</c>, <c>tile</c>, <c>qualified_item_id</c>,
/// <c>fuse_ms</c>, <c>blast_radius_tiles</c>, <c>destroyed_objects</c>, <c>stamina_before</c>, <c>stamina_after</c>,
/// <c>health_before</c>, <c>health_after</c>, the three survival flags (<c>escape_blocked</c>,
/// <c>stop_requested_during_fuse</c>, <c>other_farmer_entered_during_fuse</c>), and <c>settled_by</c> - and it is a
/// record instead of a string so a caller cannot invent a key on the way past. The virtue the set protects is that a
/// completion receipt carries COMPLETION facts: this action must not report how far she walked to place the bomb,
/// because that is a sentence about a different question.
/// </para>
/// </summary>
public readonly record struct BombFuseObservation(
    BombFuseOutcome Outcome,
    string Location,
    int TileX,
    int TileY,
    string QualifiedItemId,
    long FuseElapsedMs,
    int BlastRadiusTiles,
    int DestroyedObjects,
    int StaminaBefore,
    int StaminaAfter)
{
    /// <summary>The actor's health when the fuse was lit, so a real self-damage is reported rather than inferred.</summary>
    public int HealthBefore { get; init; }

    /// <summary>The actor's health when the fuse settled. The pair is the blast's real cost to this body.</summary>
    public int HealthAfter { get; init; }

    /// <summary>Whether the escape replan found no safe route and the body stopped where it was.</summary>
    public bool EscapeBlocked { get; init; }

    /// <summary>Whether a player STOP arrived while the fuse was still moving the body out of the square.</summary>
    public bool StopRequestedDuringFuse { get; init; }

    /// <summary>Whether another farmer walked into the blast square while the fuse burned.</summary>
    public bool OtherFarmerEnteredDuringFuse { get; init; }

    /// <summary>
    /// The named cause when the actor lost the world the sprite burns in (`actor_passed_out`, `event_started`), or null
    /// for the map change the outcome already names.
    /// </summary>
    public string? InterruptionCause { get; init; }

    /// <summary>One observation with the facts no case below varies, so a case states only what it is about.</summary>
    public static BombFuseObservation At(BombFuseOutcome outcome, long fuseElapsedMs, int destroyedObjects) =>
        new(outcome, Location: "Farm", TileX: 12, TileY: 10, QualifiedItemId: "(O)286", FuseElapsedMs: fuseElapsedMs,
            BlastRadiusTiles: 3, DestroyedObjects: destroyedObjects, StaminaBefore: 270, StaminaAfter: 270)
        {
            HealthBefore = 270,
            HealthAfter = 270,
        };
}

/// <summary>
/// `use_bomb`'s two decisions, in ONE place: may this request put an explosive into the world, and what did the fuse do.
///
/// <para>
/// WHY THE DECISIONS ARE HERE AND NOT IN THE HANDLER. The engine's placement branch for `(O)286`/`(O)287`/`(O)288`
/// (`Object.cs:6353-6457`) does NOT detonate: it broadcasts a lit sprite whose <c>endFunction</c> removes the fuse
/// sparks and whose own loop counter runs out about 2.4 s later, at which point <c>TemporaryAnimatedSprite.update</c>
/// calls <c>location.explode(...)</c> (TemporaryAnimatedSprite.cs:1967) - on the master only, and only for that one
/// branch. So "the bomb went off" is a fact that arrives frames after the native call that started it, and both halves
/// ("may I", "did it") are pure questions over world facts the Mod reads. Keeping them pure is what lets the six
/// refusal codes and the postcondition be pinned without a game instance, and lets the escape precheck's seventh
/// (`bomb_no_escape_path`) live beside the engine-clock budget in `BombEscapePolicy` instead of in a game-thread test.
/// handler only fills it in.
/// </para>
///
/// <para>
/// THE SAFETY RULE IS THE PRODUCT'S, THE FOOTPRINT IS THE ENGINE'S. A bomb destroys whatever the engine's
/// <c>onExplosion</c> takes, and it damages every farmer whose own client puts them in the rectangle
/// (<c>GameLocation.damagePlayers</c>, :13347-13370). In someone else's save that is irreversible, so a blast that would
/// catch another farmer, a building or a machine is refused rather than warned about. The square this type tests is the
/// engine's own bound - <c>explode</c> never leaves `tile ± radius` (:13377, :13405-13482) and carves its circle
/// inside that - so the refusal is never narrower than the blast it is protecting against.
/// </para>
///
/// <para>
/// THE BOMBER IS NOT ONE OF THE FARMERS THIS REFUSES, and that is a measured engine fact rather than an omission: the
/// engine admits a placement only within <c>Utility.withinRadiusOfPlayer(x, y, 1, f)</c> (:5720) while a Cherry Bomb's
/// blast is 3 tiles and a Mega Bomb's is 7 (TemporaryAnimatedSprite.cs:806-815), so the farmer who places a bomb is
/// ALWAYS inside its square. Counting her would refuse every bomb the pack has ever held, which is the
/// zero-forward-path defect this action exists to close. What the refusal protects is every OTHER farmer, whose damage
/// this client cannot prevent.
/// </para>
/// </summary>
public static class BombBlastPolicy
{
    /// <summary>
    /// The three ids the engine's own placement branch dispatches (`Object.cs:6353`, `:6388`, `:6423`). These are
    /// item IDS and not names: the branch switches on `QualifiedItemId`, and a renamed item is still this id.
    /// </summary>
    public static IReadOnlyList<string> BombItemIds { get; } = Array.AsReadOnly(new[] { "(O)286", "(O)287", "(O)288" });

    /// <summary>The pack does not hold the explosive the request named.</summary>
    public const string NotHeldRefusal = "bomb_not_held";

    /// <summary>The named tile is not on the map the actor stands on.</summary>
    public const string TargetOutOfMapRefusal = "bomb_target_out_of_map";

    /// <summary>The engine's own placement predicate refuses this item on this tile.</summary>
    public const string TargetNotStandableRefusal = "bomb_target_not_standable";

    /// <summary>The blast's square holds another farmer.</summary>
    public const string WouldCatchAFarmerRefusal = "bomb_would_catch_a_farmer";

    /// <summary>The blast's square holds a building, or an object the engine's <c>onExplosion</c> destroys.</summary>
    public const string WouldCatchABuildingRefusal = "bomb_would_catch_a_building";

    /// <summary>The fuse did not run out: the bomb never went off.</summary>
    public const string FuseInterruptedRefusal = "bomb_fuse_interrupted";

    /// <summary>The postcondition the registered action declares.</summary>
    public const string DetonatedPostcondition = "bomb_detonated";

    /// <summary>Whether this qualified item id is one of the engine's three explosives.</summary>
    public static bool IsBomb(string? qualifiedItemId)
    {
        if (string.IsNullOrEmpty(qualifiedItemId)) return false;
        foreach (string id in BombItemIds)
            if (string.Equals(id, qualifiedItemId, StringComparison.Ordinal))
                return true;
        return false;
    }

    /// <summary>
    /// Whether a blast centred on (<paramref name="targetX"/>, <paramref name="targetY"/>) with this radius reaches a
    /// tile: the engine's own bound, Chebyshev, inclusive of the radius' edge.
    /// </summary>
    public static bool Covers(int targetX, int targetY, int blastRadiusTiles, int tileX, int tileY) =>
        Math.Abs(tileX - targetX) <= blastRadiusTiles && Math.Abs(tileY - targetY) <= blastRadiusTiles;

    /// <summary>
    /// Whether a pixel box intersects the blast's own damage rectangle. The engine damages a farmer by
    /// <c>GetBoundingBox().Intersects(area)</c> (<c>GameLocation.damagePlayers</c>), not by tile index: a body whose
    /// tile is just outside the square can still be clipped while its box crosses the edge.
    /// </summary>
    public static bool CoversBox(int targetX, int targetY, int blastRadiusTiles, int left, int top, int width, int height)
    {
        int blastLeft = (targetX - blastRadiusTiles) * 64;
        int blastTop = (targetY - blastRadiusTiles) * 64;
        int side = ((blastRadiusTiles * 2) + 1) * 64;
        return left < blastLeft + side && left + width > blastLeft && top < blastTop + side && top + height > blastTop;
    }

    /// <summary>
    /// The whole admission, in the card's own order: what the pack holds, whether the tile is on this map, whether the
    /// engine would place the item there, then what the blast would take.
    /// </summary>
    public static BombPlacementVerdict CheckTarget(BombPlacementRequest request)
    {
        string tile = $"{request.TileX},{request.TileY}";
        if (!IsBomb(request.SlotQualifiedItemId))
            return new BombPlacementVerdict(
                NotHeldRefusal,
                $"slot={request.Slot};slot_item={(request.SlotQualifiedItemId.Length == 0 ? "empty" : request.SlotQualifiedItemId)};bomb_items={string.Join("|", BombItemIds)}");

        bool onMap = request.TileX >= 0
            && request.TileY >= 0
            && request.TileX < request.MapWidth
            && request.TileY < request.MapHeight;
        if (!onMap)
            return new BombPlacementVerdict(
                TargetOutOfMapRefusal,
                $"tile={tile};map={request.MapWidth.ToString(CultureInfo.InvariantCulture)}x{request.MapHeight.ToString(CultureInfo.InvariantCulture)}");

        if (!request.EngineAdmitsPlacement)
            return new BombPlacementVerdict(
                TargetNotStandableRefusal,
                $"tile={tile};map={request.MapWidth.ToString(CultureInfo.InvariantCulture)}x{request.MapHeight.ToString(CultureInfo.InvariantCulture)};engine_placement_admitted=false;slot_item={request.SlotQualifiedItemId}");

        BombBlastOccupant? farmer = FirstOccupant(request, BombBlastOccupantKind.Farmer);
        if (farmer is { } caught)
            return new BombPlacementVerdict(
                WouldCatchAFarmerRefusal,
                $"tile={tile};blast_radius_tiles={request.BlastRadiusTiles.ToString(CultureInfo.InvariantCulture)};farmer={caught.Label}@{caught.X},{caught.Y}");

        BombBlastOccupant? structure = FirstOccupant(request, BombBlastOccupantKind.Building)
            ?? FirstOccupant(request, BombBlastOccupantKind.DestructibleObject);
        if (structure is { } destroyed)
        {
            string kind = destroyed.Kind == BombBlastOccupantKind.Building ? "building" : "object";
            return new BombPlacementVerdict(
                WouldCatchABuildingRefusal,
                $"tile={tile};blast_radius_tiles={request.BlastRadiusTiles.ToString(CultureInfo.InvariantCulture)};{kind}={destroyed.Label}@{destroyed.X},{destroyed.Y}");
        }

        return new BombPlacementVerdict(null, $"tile={tile};blast_radius_tiles={request.BlastRadiusTiles.ToString(CultureInfo.InvariantCulture)}");
    }

    /// <summary>
    /// The one settlement of a fuse, from what the lookout saw. <c>bomb_detonated</c> requires the engine's sprite to
    /// have RUN ITS FUSE OUT, because `TemporaryAnimatedSprite` leaves the sprite list on the detonating branch and on
    /// every other route alike (TemporaryAnimatedSprite.cs:2061) - "gone" alone would report an explosion the world
    /// never performed.
    ///
    /// <para>
    /// THE EVIDENCE IS BUILT HERE AND NOWHERE ELSE, so the key order and the key set cannot drift between the success,
    /// the interruption and the unobserved outcome: all four say the same fourteen things about the same bomb.
    /// </para>
    /// </summary>
    public static BombFuseSettlement Settle(BombFuseObservation observation)
    {
        string evidence =
            $"location={observation.Location};tile={observation.TileX},{observation.TileY};qualified_item_id={observation.QualifiedItemId};"
            + $"fuse_ms={observation.FuseElapsedMs.ToString(CultureInfo.InvariantCulture)};blast_radius_tiles={observation.BlastRadiusTiles.ToString(CultureInfo.InvariantCulture)};"
            + $"destroyed_objects={observation.DestroyedObjects.ToString(CultureInfo.InvariantCulture)};"
            + $"stamina_before={observation.StaminaBefore.ToString(CultureInfo.InvariantCulture)};stamina_after={observation.StaminaAfter.ToString(CultureInfo.InvariantCulture)};"
            + $"health_before={observation.HealthBefore.ToString(CultureInfo.InvariantCulture)};health_after={observation.HealthAfter.ToString(CultureInfo.InvariantCulture)};"
            + $"{BombEscapePolicy.EscapeBlockedField}={FormatBoolean(observation.EscapeBlocked)};"
            + $"{BombEscapePolicy.StopRequestedDuringFuseField}={FormatBoolean(observation.StopRequestedDuringFuse)};"
            + $"{BombEscapePolicy.OtherFarmerEnteredDuringFuseField}={FormatBoolean(observation.OtherFarmerEnteredDuringFuse)}";
        return observation.Outcome switch
        {
            BombFuseOutcome.FuseCompleted => new BombFuseSettlement(
                ExecutionState.Succeeded,
                DetonatedPostcondition,
                $"{evidence};settled_by=engine_flag:bomb_sprite_fuse_completed"),
            BombFuseOutcome.SpriteRemovedEarly => new BombFuseSettlement(
                ExecutionState.Rejected,
                FuseInterruptedRefusal,
                $"{evidence};settled_by=engine_flag:bomb_sprite_removed_before_fuse_completed"),
            BombFuseOutcome.LocationLost => new BombFuseSettlement(
                ExecutionState.Rejected,
                FuseInterruptedRefusal,
                $"{evidence};settled_by=engine_flag:{InterruptionFlag(observation.InterruptionCause)}"),
            BombFuseOutcome.LookoutExpired => new BombFuseSettlement(
                ExecutionState.Uncertain,
                FuseInterruptedRefusal,
                $"{evidence};settled_by=engine_flag:lookout_expired"),
            _ => throw new ArgumentOutOfRangeException(nameof(observation)),
        };
    }

    /// <summary>The engine flag a lost world is settled by: the map left, the body fainted, or a cutscene took it.</summary>
    private static string InterruptionFlag(string? cause) =>
        string.IsNullOrEmpty(cause) ? "location_left_while_burning" : cause;

    /// <summary>The lowercase spelling every boolean evidence value is written with.</summary>
    private static string FormatBoolean(bool value) => value ? "true" : "false";

    private static BombBlastOccupant? FirstOccupant(BombPlacementRequest request, BombBlastOccupantKind kind)
    {
        foreach (BombBlastOccupant occupant in request.Occupants)
            if (occupant.Kind == kind && Covers(request.TileX, request.TileY, request.BlastRadiusTiles, occupant.X, occupant.Y))
                return occupant;
        return null;
    }
}
