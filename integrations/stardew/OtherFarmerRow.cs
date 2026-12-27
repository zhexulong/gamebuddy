using System.Globalization;
using StardewValley;
using StardewValley.Tools;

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
            DescribeDoing(other),
            FarmhandTargetDiscovery.DescribeOtherFarmerEmote(other),
            hat,
            shirt,
            pants,
            boots,
            FarmhandTargetDiscovery.DescribeOtherFarmerStaminaBand(other),
            DescribeCaughtDisplayName(other),
            FarmhandTargetDiscovery.DescribeOtherFarmerNpcEvents(other, location));
    }

    internal static string DescribeDoing(Farmer farmer)
    {
        if (farmer.Sprite is not FarmerSprite) return FarmhandTargetDiscovery.OtherFarmerNotMeasured;
        if (farmer.UsingTool)
        {
            Tool? tool = FarmhandTargetDiscovery.DescribeOtherFarmerHeld(farmer) as Tool;
            return tool switch
            {
                FishingRod rod when rod.fishCaught || rod.pullingOutOfWater => "fishing_caught",
                FishingRod rod when rod.isReeling => "fishing_reeling",
                FishingRod => "fishing",
                WateringCan => "watering",
                Hoe => "hoeing",
                Axe => "chopping",
                Pickaxe => "mining",
                MeleeWeapon weapon => weapon.isScythe() ? "scything" : "fighting",
                Slingshot => "shooting",
                MilkPail => "milking",
                Shears => "shearing",
                Pan => "panning",
                Wand => "using_wand",
                _ => "using_tool",
            };
        }
        if (farmer.isEmoting) return "emoting";
        if (farmer.IsSitting()) return "sitting";
        if (farmer.isMoving()) return "walking";
        return "idle";
    }

    internal static string DescribeCaughtDisplayName(Farmer farmer)
    {
        if (farmer.Sprite is not FarmerSprite) return FarmhandTargetDiscovery.OtherFarmerNotMeasured;
        if (FarmhandTargetDiscovery.DescribeOtherFarmerHeld(farmer) is FishingRod rod && (rod.pullingOutOfWater || rod.fishCaught))
        {
            if (rod.whichFish is null) return FarmhandTargetDiscovery.OtherFarmerHeldNone;
            string qualifiedItemId = rod.whichFish.QualifiedItemId;
            if (string.IsNullOrWhiteSpace(qualifiedItemId)) return FarmhandTargetDiscovery.OtherFarmerNotMeasured;
            return ExecutionManager.RequireDisplayName(qualifiedItemId);
        }
        return FarmhandTargetDiscovery.OtherFarmerHeldNone;
    }
}
