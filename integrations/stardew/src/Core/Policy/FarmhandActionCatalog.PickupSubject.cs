namespace GameBuddy.Stardew.Core.Policy;

/// <summary>
/// The argument set of the ONE picking id, kept out of the declarations file for the same reason
/// <c>FarmhandActionCatalog.ItemIdentity</c> is: that file carries a size ratchet, and one action's arguments are not what it is
/// for.
/// </summary>
public static partial class FarmhandActionCatalog
{
        /// <summary>
        /// ONE loose thing, picked up: a forageable `Object` and a ground `Debris` chunk are the same act over two engine
        /// collections, so the row publishes one argument set for both and states the kind the Mod runs (`PickupSubjectKind`).
        /// The item is REQUIRED here while `harvest_crop` resolves it at execution: a picking names what it means in the reading it
        /// came from, and both halves refuse by name when the live subject is something else (`forage_target_unavailable` /
        /// `item_target_changed`).
        /// </summary>
        private static FarmhandActionDescriptor PickupSubject() => new(
            new[]
            {
                new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
                new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
                new FarmhandActionArgument("expectedQualifiedItemId", "string"),
                new FarmhandActionArgument("expectedTargetId", "string"),
            },
            new Dictionary<string, string>(),
            EmbodiedActorResource,
            "write",
            "item_picked_up",
            null,
            new FarmhandActionObservationBindingDescriptor("ObservationBinding", 1, true, new[] { "observationId", "ref" }));
}
