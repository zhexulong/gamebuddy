using System;
using System.Collections.Generic;
using System.Globalization;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using StardewValley;
using StardewValley.TerrainFeatures;
using StardewValley.Tools;

namespace GameBuddy.Stardew;

internal sealed partial class ExecutionManager
{
    /// <summary>
    /// The ONE generic answer to "which tools stop this tile from being cleared", in a language-neutral shape the Host
    /// renders.
    ///
    /// <para>
    /// It reads the same declarations the clearing actions themselves read: a resource clump through the native
    /// parentSheetIndex switch (<see cref="TryGetDebrisToolRequirement"/>), and every other occupant through
    /// <see cref="ClearingActionSurface.ClearersOf"/> plus the action's own `tool:` claim
    /// (<see cref="ResolveDeclaredTool"/>). A crop asks its own harvest route first: a hand-picked crop needs no tool,
    /// only the scythe half of <c>harvest_crop</c> does.
    /// </para>
    /// <para>
    /// BASELINE SILENCE: as soon as any applicable action can be executed from the pack this answers null. A non-null
    /// value means EVERY applicable action that declares a tool is blocked by a missing tool, an insufficient tier, or
    /// the tool being at Clint's.
    /// </para>
    /// </summary>
    internal static BridgeTileToolBlock? ToolBlockFor(
        GameLocation location,
        Farmer? actor,
        int x,
        int y,
        string occupantKind,
        Crop? crop)
    {
        if (actor?.Items is null) return null;
        foreach (ResourceClump clump in location.resourceClumps)
        {
            if (clump is null || !clump.occupiesTile(x, y)) continue;
            if (!TryGetDebrisToolRequirement(clump, out string clumpTool, out int requiredUpgrade)) return null;
            bool isAxe = clumpTool == "axe";
            DeclaredToolResolution clumpResolution = ResolveOwnedTool(
                actor.Items,
                clumpTool,
                tool => (isAxe && tool is Axe) || (!isAxe && tool is Pickaxe),
                requiredUpgrade,
                int.MaxValue);
            return clumpResolution.RefusalCode is null ? null : BlockOf(clumpTool, requiredUpgrade, clumpResolution.RefusalCode);
        }

        if (occupantKind == TileOccupantKind.Crop)
        {
            if (crop is null) return null;
            if (HarvestCropRouteOf(crop.GetHarvestMethod(), crop.dead.Value) != HarvestCropRoute.Scythe) return null;
        }

        IReadOnlyList<FarmhandClearingOffer> offers = ClearingActionSurface.ClearersOf(occupantKind, FarmhandActionCatalog.Registrations);
        if (offers.Count == 0) return null;
        string? firstRefusal = null;
        string firstTool = string.Empty;
        int firstRequired = 0;
        foreach (FarmhandClearingOffer offer in offers)
        {
            if (DeclaredToolClaim(offer.ActionId) is null) return null;
            DeclaredToolResolution resolution = ResolveDeclaredTool(actor.Items, offer.ActionId);
            if (resolution.RefusalCode is null) return null;
            if (resolution.RefusalCode.StartsWith("tool_requirement_undeclared:", StringComparison.Ordinal)) return null;
            if (firstRefusal is null)
            {
                firstRefusal = resolution.RefusalCode;
                firstTool = resolution.Category;
                firstRequired = 0;
            }
        }
        return firstRefusal is null ? null : BlockOf(firstTool, firstRequired, firstRefusal);
    }

    private static BridgeTileToolBlock BlockOf(string toolWord, int requiredUpgrade, string refusalCode)
    {
        if (refusalCode.StartsWith("tool_being_upgraded:", StringComparison.Ordinal))
        {
            string[] parts = refusalCode.Split(':');
            int? daysLeft = parts.Length >= 3 && int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out int days)
                ? days
                : 0;
            return new BridgeTileToolBlock(toolWord, requiredUpgrade, "being_upgraded", daysLeft);
        }
        if (refusalCode.StartsWith("tool_upgrade_insufficient:", StringComparison.Ordinal))
        {
            string[] parts = refusalCode.Split(':');
            int minimum = parts.Length >= 3 && int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsed)
                ? parsed
                : requiredUpgrade;
            return new BridgeTileToolBlock(toolWord, minimum, "upgrade_insufficient", null);
        }
        if (refusalCode.StartsWith("tool_not_owned:", StringComparison.Ordinal))
            return new BridgeTileToolBlock(toolWord, requiredUpgrade, "not_owned", null);
        return new BridgeTileToolBlock(toolWord, requiredUpgrade, "not_owned", null);
    }

    /// <summary>
    /// The portable cooking kit, by its data tag when the item data is loaded and by its engine id as the fallback for a
    /// fixture object with no content row. The Stardew 1.6 object data gives the kit no tag of its own in every content
    /// table a fixture loads, so `(BC)278` is the explicit engine exemption this one helper owns.
    /// </summary>
    internal static bool IsCookoutKit(StardewValley.Object placed) =>
        placed is not null && (placed.QualifiedItemId == "(BC)278" || placed.HasContextTag("cookout_kit"));
}
