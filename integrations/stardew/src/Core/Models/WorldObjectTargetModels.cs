using System.Text.Json.Serialization;

namespace GameBuddy.Stardew.Core.Models;

/// <summary>
/// One entry of the world-object lane's discovery projection: something the actor can
/// name at a world tile, together with the backpack slot the action that acts on it
/// needs.
///
/// <para>
/// <c>Kind</c> is what the live object IS for this lane, never a client-supplied
/// classification:
/// <c>placement_candidate</c> is a tile the item in <c>Slot</c> could be placed on now
/// (the object does not exist yet, and <c>QualifiedItemId</c> is the item that would be
/// placed); <c>removable_object</c> is an object an axe or a pickaxe removes, in the
/// native guards' own terms; <c>non_removable_object</c> is an object no axe and no
/// pickaxe removes, so the removal action refuses it by name instead of the Agent having
/// to guess why it is invisible; <c>breakable_container</c> is a breakable container;
/// <c>placed_furniture</c> is a piece standing in
/// <c>location.furniture</c> - the room's own bed, sofa or rug, which never appears in
/// <c>location.objects</c>, so none of the four object kinds can describe it - and it is
/// named through <c>move_placed_furniture</c>.
/// </para>
/// <para>
/// <c>Slot</c> is the backpack slot the named action must act through, or -1 when the
/// actor owns no tool this lane can act with (a placed furniture piece is always -1:
/// no tool in this lane lifts one). It is a fact about the actor's own
/// backpack, not an instruction: the action still requires that slot to be EQUIPPED and
/// refuses with a named code when it is not.
/// </para>
/// <para>
/// THE ROW'S EXISTENCE IS THE WORLD'S, THE SLOT IS THE PACK'S. Every object standing in
/// <c>location.objects</c> inside the discovery radius is published whether or not the
/// pack carries a tool that could remove it: <c>slot: -1</c> against a
/// <c>removable_object</c> says "an axe or a pickaxe would take this and she has neither",
/// and the action names the missing tool (<c>tool_not_owned:axe_or_pickaxe</c>) rather
/// than the radar having erased the thing. This used to be the other way round - the
/// object walk sat inside a backpack loop that skipped every slot whose item was not a
/// heavy hitter - so an unarmed actor's room was empty, and the seed parcel the game
/// leaves standing in the farmhouse was in nobody's snapshot (measured 2026-11-23,
/// <c>round95</c>).
/// </para>
/// <para>
/// AND ONE OBJECT IS ONE FAMILY'S. A subject another family already publishes - the
/// storage container the <c>chests</c> family names with its contents, a mannequin, a
/// sign - is described there and not here (<c>SubjectsOwnedBySiblingFamilies</c>): the
/// farmhouse's starter gift box carries no item id at all, and a second row about it was
/// a second, unresolvable spelling of a box the container family already named
/// (measured <c>round96</c>, `错误物品 (-1)`). Such a subject is counted in
/// <c>worldObjectTargetsOmitted</c> rather than dropped in silence.
/// </para>
/// <para>
/// <c>Rotation</c> and <c>Rotations</c> are the piece's live <c>currentRotation</c> and the
/// size of its own rotation cycle, and they are <c>null</c> for every kind that is not a
/// piece of furniture - <c>null</c>, not 0, because 0 is a legal rotation and a sentinel
/// that reads as a value will eventually be compared as one. Both are written even when
/// null (<c>JsonIgnoreCondition.Never</c>): the serializer's default drops null members, and
/// a dropped member is a snapshot the Host refuses wholesale as
/// <c>invalid_snapshot:worldObjectTargets</c>. Without <c>Rotations</c> a caller cannot tell a
/// piece that will turn from one that will not and would have to attempt in order to find out;
/// without <c>Rotation</c> a successful turn is unobservable, which is the whole reason
/// <c>furniture_rotation_unsupported</c> exists.
/// </para>
/// <para>
/// The Mod's serializer omits null members by default, so every field here is written
/// explicitly and never omitted.
/// </para>
/// </summary>
public sealed record BridgeWorldObjectTarget(
    string TargetId,
    string Kind,
    string Location,
    int X,
    int Y,
    int Slot,
    string QualifiedItemId,
    string DisplayName,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] int? Rotation,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] int? Rotations,
    // THE FOOTPRINT, in tiles, with X/Y as the LEFT-TOP origin. `Furniture.getTilesWide()`/`getTilesHigh()` are
    // sprite-derived (`boundingBox` / 64, Furniture.cs:1413-1421) and a bed is 2x3, so a row that published only its
    // origin made a bed indistinguishable from a chair - measured 2026-11-14 (`round57`), the room's furniture reached her
    // as five bare coordinates. Every kind that is not a piece of furniture occupies the one tile it names, so it
    // publishes 1/1 rather than omitting the pair: an absent extent would be a second way to say "one tile" and the
    // renderer could not tell "this is one tile" from "the Mod did not measure it".
    int W,
    int H,
    // EXPLICIT SEMANTICS instead of a Host item id comparison: the Mod's own `TryDescribePlacedChest` answers "is this
    // world object a chest" once, so big chests, stone chests and third-party chest subclasses arrive as chests and no
    // Host table has to guess the engine's `(BC)130`. Omitted when false so every other row keeps its wire shape.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? IsChest = null);
