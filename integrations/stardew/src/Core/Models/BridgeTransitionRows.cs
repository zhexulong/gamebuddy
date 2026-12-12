using System.Text.Json.Serialization;

namespace GameBuddy.Stardew.Core.Models;

/// <summary>
/// The two transition rows this wire publishes - a map's <c>warps</c> and its <c>doorTargets</c> - together, because
/// they are one shape and one question ("where does this tile take me") asked of two tables.
///
/// They live here rather than beside the rest of the protocol models because each now carries a fact of its own: the
/// accessibility verdict on a warp, and on a door the trading window the map declares, the readable name and kind of the
/// building it belongs to, and whether it opens right now. All of them are optional and LAST, and the Mod's serializer
/// omits a null member (WhenWritingNull), so ABSENT is a measurement (<c>BridgeWarp.Accessible</c>: not measured, never
/// <c>false</c>) and never a default.
///

/// <summary>
/// One exit the CURRENT location declares, published so the Agent can choose a real hop
/// instead of probing. <see cref="Accessible"/> is the leg's own survival of the engine's
/// accessibility gate (<c>Game1.isLocationAccessible(targetLocation)</c>, the same gate
/// <c>TryCreateCurrentOrdinaryWarpTopology</c> applies at
/// <c>game1navigationworldsource.cs:135</c>). Optional and LAST: the Mod's serializer omits
/// a null member (WhenWritingNull), so ABSENT means NOT MEASURED and must never be read as
/// <c>false</c>.
/// </summary>
public sealed record BridgeWarp(
    int SourceX,
    int SourceY,
    string TargetLocation,
    int TargetX,
    int TargetY,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? Accessible = null
);

/// <summary>
/// One doorway of this map: the tile it is clicked on, and where it leads.
///
/// <para>
/// <c>OpensAt</c>/<c>ClosesAt</c> are the trading window the MAP declares for this tile, in the engine's own 24h minutes -
/// <c>LockedDoorWarp &lt;x&gt; &lt;y&gt; &lt;location&gt; &lt;openTime&gt; &lt;closeTime&gt;</c> (GameLocation.cs:9537-9544 reads the same two
/// tokens, and <c>lockedDoorWarp</c> :10362-10368 quotes them back to the player as
/// <c>Strings\\Locations:LockedDoor_OpenRange</c>). Published so the hour arrives with the door instead of only after a
/// refusal: measured round96, a companion walked to Pierre's at 08:00 twice and the only place the 9:00~21:00 sign
/// existed was inside the <c>door_gate_refused</c> receipt. See <see cref="BridgeShopTarget"/> for the same pair on a
/// counter.
/// </para>
/// <para>
/// <c>HoursUnknown</c> is the not-measured half: present ONLY when the tile declares a window this reader could not
/// state, so ABSENT means "this doorway declares no hours at all" (a plain warp has none) and is never read as a window.
/// A wrong hour is worse than none.
/// </para>
/// <para>
/// WHAT IS DELIBERATELY NOT RESTATED. The engine's gate is wider than the window: <c>lockedDoorWarp</c> also honours the
/// town key, the SeedShop Wednesday rule, <c>willyHours</c>' 800 opening and year-1 green rain
/// (GameLocation.cs:10321-10366). Those are engine CODE, not map data, and the Mod does not transcribe them - the door's
/// own dialogue stays the verdict, and this row only states the number the sign would quote.
/// </para>
/// <para>
/// <c>DisplayName</c>/<c>BuildingType</c>/<c>Enterable</c>/<c>NotEnterableReason</c> are WHOSE DOOR IT IS and WHETHER IT
/// CAN BE ENTERED. Measured `multiplayer-loop-460e2549` frame 562: the four rows of one snapshot were a ruined
/// greenhouse's door, the farmhouse's, a cabin's and a barn's, and nothing on any of them said which was which - the
/// cabin's row read <c>FarmHouse9efb61e8-…</c>, and the greenhouse's row (listed FIRST, at <c>28,15</c>) said nothing
/// about being ruined. At 21:50 she matched <c>sourceX === 52 || sourceY === 15</c>, landed on the greenhouse's row,
/// walked there and took a <c>door_gate_refused</c>.
/// </para>
/// </summary>
public sealed record BridgeDoor(
    int SourceX,
    int SourceY,
    string TargetLocation,
    int TargetX,
    int TargetY,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? OpensAt = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? ClosesAt = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? HoursUnknown = null,
    // THE READABLE NAME OF WHERE THIS DOOR LEADS, when the identity it is addressed by is not one a reader can use: a
    // standing building's own `Data/Buildings` name (`Cabin`, `Barn`, `Greenhouse` - the value `farmBuildingTargets`
    // publishes for that same building, which is why the two families can never name one building differently), or the
    // destination location's own display name. ABSENT when the target identity is already a name (`Town`, `Farm`) or
    // when no readable one could be read - never a second spelling of the identity, and never a GUID.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? DisplayName = null,
    // THE KIND OF BUILDING THIS DOOR BELONGS TO (`Building.buildingType`, the key of its `Data/Buildings` row). Present
    // only when the door is a standing building's human door, because a doorway drawn on a map belongs to no building.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? BuildingType = null,
    // WHETHER THE DOOR ITSELF OPENS RIGHT NOW, from the gate its own owner declares: a building being built
    // (`Building.doAction`'s `daysOfConstructionLeft`, Building.cs:937-940), a greenhouse whose pantry is not restored
    // (`GreenhouseBuilding.OnUseHumanDoor`, GreenhouseBuilding.cs:45-53, and the `WarpGreenhouse` tile case,
    // GameLocation.cs:9415-9441), or a doorway the clock has not opened yet (`lockedDoorWarp`, :10348). ABSENT means NOT
    // MEASURED - a gate this row cannot read (the engine's own `ccDoorUnlock` / Caroline-hearts / locker-gender arms, and
    // the festival and friendship clauses of a window that admits the clock) - and must never be read as `false`.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? Enterable = null,
    // WHY NOT, in one token, present exactly when `Enterable` is `false`. The door still exists and is still the tile a
    // request has to name; the word says what would have to change for it to open.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? NotEnterableReason = null
);
