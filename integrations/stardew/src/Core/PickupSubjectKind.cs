using System;

namespace GameBuddy.Stardew.Core;

/// <summary>
/// The two kinds of loose thing the published action `pickup_item` takes off the ground, as the row's own `kind` word, and
/// the two id prefixes those kinds are addressed by.
///
/// <para>
/// WHY THIS TYPE EXISTS. The act was two actions (`pickup_item`, `pickup_forage`) over two target families
/// (`itemTargets`, `forageTargets`), so the caller had to answer a question only the world can: whether the thing on the
/// tile it means to take is an engine `Object` standing in `location.objects` or a `Debris` chunk lying in
/// `location.debris`. The two are one act to the player - a daffodil on the grass and a chunk of copper are both "pick it
/// up" - and the engine's two seams only decide how it is done: <c>Game1.tryToCheckAt</c>'s forage branch fills the pack
/// and removes the object inside one call, while the ground chunk is dragged to the body by the magnet
/// (<c>Debris.updateChunks</c>) and collected on the engine's own update. So ONE action needs the row to say which seam
/// answers it. That is what <see cref="Forage"/> and <see cref="Item"/> are.
/// </para>
/// </summary>
public static class PickupSubjectKind
{
    /// <summary>A forageable `Object` on a map tile, taken through `Game1.tryToCheckAt`'s own forage branch.</summary>
    public const string Forage = "forage";

    /// <summary>A ground `Debris` chunk, delivered by the engine's magnet once the body is inside its reach.</summary>
    public const string Item = "item";

    /// <summary>The two words, in the order `itemTargets` publishes them: the object layer first, then the ground chunks.</summary>
    public static readonly string[] Published = { Forage, Item };

    /// <summary>
    /// The prefix every forage target id carries, shared by the builder and the reader - the reader being
    /// <see cref="IsForageTarget"/> - so the two cannot disagree about which seam an id names.
    /// </summary>
    public const string ForageTargetIdPrefix = "forage_";

    /// <summary>The prefix every ground-chunk target id carries, for the same reason.</summary>
    public const string ItemTargetIdPrefix = "item_";

    /// <summary>
    /// Which of the two seams a published id names. A published id is the only way in - the Mod re-derives the subject
    /// from the live world by re-building the id - so the prefix is the collection the caller read the row from, not free
    /// text the caller may choose. An id naming neither prefix routes to the ground-chunk seam, which refuses it
    /// `item_target_gone`: there is no third kind to guess at.
    /// </summary>
    public static bool IsForageTarget(string? expectedTargetId) =>
        expectedTargetId is not null
        && expectedTargetId.StartsWith(ForageTargetIdPrefix, StringComparison.Ordinal);
}
