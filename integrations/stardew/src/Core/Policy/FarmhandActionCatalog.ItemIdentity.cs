using System;
using System.Linq;

namespace GameBuddy.Stardew.Core.Policy;

/// <summary>
/// THE ITEM HALF OF "declared by the caller, answered by the body": `harvest_crop` is one row for every crop tile, and only
/// the hand-picked half has an item to promise - a scythe-method crop's produce lands as ground debris and a dead crop drops
/// nothing, which is why `cropTargets` publishes `qualifiedHarvestItemId` for neither. A required argument would make those
/// two states unwritable; a sent one is still checked against the live crop (`harvest_target_changed`).
///
/// <para>
/// It lives in its own partial for the same reason the caller-intent declarations do: the declarations file has a size
/// ratchet, and one argument's meaning is not what that file is for.
/// </para>
/// </summary>
public static partial class FarmhandActionCatalog
{
        /// <summary>
        /// An item identity the caller omits and the body reads off the live crop. Only the hand-picked half of `harvest_crop`
        /// has an item to name - a scythe-method crop's produce lands as ground debris and a dead crop drops nothing, which is
        /// why `cropTargets` publishes `qualifiedHarvestItemId` for neither - so a required argument would make those two states
        /// unwritable. Sent anyway it is still checked against the live crop (`harvest_target_changed`). Declared one action at
        /// a time: the omission promises the body can derive it, and only a handler that reads the crop can keep that.
        /// </summary>
        private static FarmhandActionDescriptor ResolvesItemAtExecution(FarmhandActionDescriptor descriptor, string? meaning = null) =>
            descriptor.Arguments.Any(argument => string.Equals(argument.Name, ExpectedQualifiedItemIdArgument, StringComparison.Ordinal))
                ? descriptor with
                {
                    Arguments = descriptor.Arguments
                        .Select(argument => string.Equals(argument.Name, ExpectedQualifiedItemIdArgument, StringComparison.Ordinal)
                            ? argument with { ResolvedAtExecution = true, Description = meaning ?? ResolvedHarvestItemMeaning }
                            : argument)
                        .ToArray(),
                }
                : throw new InvalidOperationException($"an action declaring its item identity resolved at execution must declare {ExpectedQualifiedItemIdArgument}");

        /// <summary>
        /// What the item argument means once the body answers for it, for the one row that takes a crop off its tile.
        ///
        /// <para>
        /// TWO PATHS, ONE ARGUMENT. The hand pick puts the produce in the pack and the scythe drops it on the ground, so the
        /// argument can only ever be a promise about the FIRST of those - a request that names it is asking for a hand-picked
        /// crop, and a scythe-method crop refuses rather than quietly scything what the caller expected in her pack.
        /// </para>
        /// </summary>
        private const string ResolvedHarvestItemMeaning =
            "The item this crop would put in the pack. OMIT IT: the body reads the item off the LIVE crop (`resolvedAtExecution`) and the receipt states it as `item=`. Sent, it is compared against the item the crop standing there would produce and a different one answers `harvest_target_changed`.";
}
