using System.Globalization;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// One <c>otherFarmers</c> row: the shapes a body standing on this map is described with, gathered from the discovery
/// helpers so that adding a field is one edit in one place.
///
/// <para>
/// The row carries the farmer's <c>playerId</c> as a decimal string. It is the ONLY name a published action can use for a
/// teammate - <c>offer_gift_to_player</c> copies it as <c>expectedPlayerId</c>, and before this field existed a companion could
/// see Sam standing beside her with nothing to put in that request.
/// </para>
/// </summary>
internal static class OtherFarmerRow
{
    internal static BridgeOtherFarmerTarget Describe(Farmer other, GameLocation location)
    {
        Item? held = FarmhandTargetDiscovery.DescribeOtherFarmerHeld(other);
        (string hat, string shirt, string pants, string boots) = FarmhandTargetDiscovery.DescribeOtherFarmerOutfit(other);
        return new BridgeOtherFarmerTarget(
            other.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture),
            location.NameOrUniqueName,
            (int)other.Tile.X,
            (int)other.Tile.Y,
            other.Name,
            FarmhandTargetDiscovery.DescribeOtherFarmerFacing(other),
            held?.QualifiedItemId ?? FarmhandTargetDiscovery.OtherFarmerHeldNone,
            // The held item's own display name through the seam every sibling family names an item with
            // (`ItemRegistry.GetData(...).DisplayName`, falling back to the id). `Item.DisplayName` is not that seam:
            // it resolves through the registry on every read and throws when the row is not loaded.
            held is null
                ? FarmhandTargetDiscovery.OtherFarmerHeldNone
                : ExecutionManager.RequireDisplayName(held.QualifiedItemId),
            FarmhandTargetDiscovery.DescribeOtherFarmerDoing(other),
            FarmhandTargetDiscovery.DescribeOtherFarmerEmote(other),
            hat,
            shirt,
            pants,
            boots,
            FarmhandTargetDiscovery.DescribeOtherFarmerStaminaBand(other),
            FarmhandTargetDiscovery.DescribeOtherFarmerNpcEvents(other, location));
    }
}
