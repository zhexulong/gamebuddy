using System.Globalization;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>What one action's pack answers for its declared tool, before anything is switched.</summary>
internal readonly record struct DeclaredToolResolution(string Category, int Slot, string? RefusalCode, int OwnedUpgrade = -1)
{
    /// <summary>
    /// The layer detail a refusal of this claim carries on `blocked_by`: the tool CATEGORY the action's own row named.
    /// </summary>
    internal string? RefusalDetail => this.RefusalCode is null
        ? null
        : this.Category.Length > 0 ? this.Category : "undeclared";
}

/// <summary>
/// The actor's tool selection while one action runs: the tool taken, the category it satisfies, the index it
/// replaced, and the tool that index held - which is what every exit restores and what the receipt reports.
/// </summary>
internal readonly record struct DeclaredToolSelection(Tool Tool, string Category, int Slot, int PreviousSlot, Tool? PreviousTool);

/// <summary>What one <c>Pickaxe.DoFunction</c> call on a breakable stone achieved.</summary>
internal static class RockSourceSwing
{
    internal static bool MadeProgress(int durabilityBefore, int? durabilityAfter) =>
        durabilityAfter is null || durabilityAfter.Value < durabilityBefore;
}

/// <summary>
/// The receipt-detail key set of each tool action, stated ONCE per action.
/// </summary>
internal static partial class ToolActionEvidence
{
    internal static readonly IReadOnlyList<string> CutWeeds = Array.AsReadOnly(new[]
    {
        "target", "type", "tool", "tool_selected", "slot", "tool_before", "slot_before", "qualified_item_id",
        "health_before", "health_after", "swings", "removed", "stamina_before", "stamina_after", "stamina_delta",
        "expected_stamina_cost", "tool_restored",
    });

    internal static readonly IReadOnlyList<string> CutGrass = Array.AsReadOnly(new[]
    {
        "target", "type", "tool", "tool_selected", "slot", "tool_before", "slot_before", "grass_type",
        "weeds_before", "weeds_after", "swings", "removed", "tuft_removed", "stamina_before", "stamina_after",
        "stamina_delta", "expected_stamina_cost", "tool_restored",
    });

    internal static readonly IReadOnlyList<string> SweepScythe = Array.AsReadOnly(new[]
    {
        "location", "target", "before_occupant", "after_occupant", "named_moved", "arc_tiles", "arc_sweepable",
        "arc_clear", "changed", "tiles_changed", "tool_selected", "slot", "tool_before", "slot_before",
        "stamina_before", "stamina_after", "stamina_delta", "expected_stamina_cost", "tool_restored",
    });

    internal static readonly IReadOnlyList<string> BreakRockSource = Array.AsReadOnly(new[]
    {
        "target", "tool", "tool_selected", "slot", "tool_before", "slot_before", "qualified_item_id",
        "durability_before", "durability_after", "removed", "stamina_before", "stamina_after", "stamina_delta",
        "expected_stamina_cost", "tool_restored",
    });

    internal static readonly IReadOnlyList<string> WaterCrop = Array.AsReadOnly(new[]
    {
        "location", "target", "tile", "tool_selected", "slot", "tool_before", "slot_before", "before_watered",
        "after_watered", "water_before", "water_after", "water_consumed", "water_expected_cost",
        "charge_requested", "charge_applied", "window", "tiles_changed", "changed", "stamina_before", "stamina_after",
        "stamina_delta", "expected_stamina_cost", "tool_restored",
    });

    internal static readonly IReadOnlyList<string> BreakResourceClump = Array.AsReadOnly(new[]
    {
        "location", "target", "tile", "parent", "required_upgrade", "tool", "tool_selected", "slot",
        "tool_before", "slot_before", "health_before", "health_after", "swings", "clump_removed", "drop_observed",
        "stamina_before", "stamina_after", "stamina_delta", "expected_stamina_cost", "tool_restored",
    });

    internal static readonly IReadOnlyList<string> TillSoil = Array.AsReadOnly(new[]
    {
        "location", "target", "tool_selected", "slot", "tool_before", "slot_before", "before", "after",
        "charge_requested", "charge_applied", "window", "tiles_changed", "changed", "stamina_before",
        "stamina_after", "stamina_delta", "expected_stamina_cost", "tool_restored",
    });

    internal static readonly IReadOnlyList<string> DigArtifactSpot = Array.AsReadOnly(new[]
    {
        "location", "target", "result_target", "tile", "tool", "slot", "stamina_before", "stamina_after",
        "stamina_delta", "expected_stamina_cost", "qualified_item_id", "source_present_before",
        "source_present_after", "hoedirt_present_before", "hoedirt_present_after", "source_removed",
        "tool_selected", "tool_before", "slot_before", "tool_restored",
    });

    internal static readonly IReadOnlyList<string> FishingJunk = Array.AsReadOnly(new[]
    {
        "location", "target", "tile", "junk_qualified_item_id", "display_name", "cast_to_credit_ms",
        "bait_before", "bait_left", "bait_consumed", "stamina_before", "stamina_after", "stamina_delta",
        "inventory_before", "inventory_after", "phase",
    });

    internal static Dictionary<string, string> SelectionFacts(DeclaredToolSelection selection) => new()
    {
        ["tool_selected"] = selection.Category,
        ["slot"] = selection.Slot.ToString(CultureInfo.InvariantCulture),
        ["tool_before"] = ExecutionManager.DescribeToolCategory(selection.PreviousTool),
        ["slot_before"] = selection.PreviousSlot.ToString(CultureInfo.InvariantCulture),
    };

    internal static Dictionary<string, string> SettlementSelection(DeclaredToolSelection selection, bool restored)
    {
        Dictionary<string, string> values = SelectionFacts(selection);
        if (restored)
            values["tool_restored"] = ExecutionManager.DescribeToolCategory(selection.PreviousTool);
        return values;
    }

    internal static void CopyInto(IReadOnlyDictionary<string, string>? source, IDictionary<string, string> destination)
    {
        if (source is null) return;
        foreach (KeyValuePair<string, string> pair in source)
            destination[pair.Key] = pair.Value;
    }

    internal static string SelectionSuffix(DeclaredToolSelection selection, string restoredCategory) =>
        string.Join(";", SelectionFacts(selection).Select(fact => $"{fact.Key}={fact.Value}"))
        + $";tool_restored={restoredCategory}";

    internal static string Compose(IReadOnlyList<string> keys, IReadOnlyDictionary<string, string> values) =>
        string.Join(";", keys.Where(values.ContainsKey).Select(key => $"{key}={values[key]}"));

    internal static string FinishSettlement(
        IReadOnlyList<string> keys,
        LocalManagedSwingSpec swing,
        Dictionary<string, string> evidence,
        bool includeLocation = true)
    {
        if (includeLocation)
            evidence["location"] = swing.Location;
        evidence["target"] = swing.Target;
        float staminaAfter = Game1.player.Stamina;
        evidence["stamina_before"] = swing.StaminaBefore.ToString("0.####", CultureInfo.InvariantCulture);
        evidence["stamina_after"] = staminaAfter.ToString("0.####", CultureInfo.InvariantCulture);
        evidence["stamina_delta"] = (staminaAfter - swing.StaminaBefore).ToString("0.####", CultureInfo.InvariantCulture);
        evidence["expected_stamina_cost"] = swing.ExpectedStaminaCost.ToString("0.####", CultureInfo.InvariantCulture);
        CopyInto(swing.SelectionEvidence, evidence);
        return Compose(keys, evidence);
    }

    internal static string FormatSoilTillingSettlement(LocalManagedSwingSpec swing, bool hasDirt, List<Microsoft.Xna.Framework.Vector2> changed) =>
        FinishSettlement(
            TillSoil,
            swing,
            new()
            {
                ["before"] = swing.Before,
                ["after"] = hasDirt ? "HoeDirt" : "none",
                ["charge_requested"] = swing.Charge.ToString(CultureInfo.InvariantCulture),
                ["charge_applied"] = swing.Charge.ToString(CultureInfo.InvariantCulture),
                ["window"] = AreaToolFootprint.Window(swing.TargetX, swing.TargetY),
                ["tiles_changed"] = changed.Count.ToString(CultureInfo.InvariantCulture),
                ["changed"] = AreaToolFootprint.Format(changed),
            });

    internal static string FormatDigArtifactSpotSettlement(
        LocalManagedSwingSpec swing,
        string? resultTargetId,
        bool sourcePresentBefore,
        bool sourcePresentAfter,
        bool hoeDirtPresentBefore,
        bool hoeDirtPresentAfter) =>
        FinishSettlement(
            DigArtifactSpot,
            swing,
            new()
            {
                ["result_target"] = resultTargetId ?? "none",
                ["tile"] = $"{swing.TargetX},{swing.TargetY}",
                ["tool"] = "hoe",
                ["qualified_item_id"] = swing.Payload as string ?? "none",
                ["source_present_before"] = sourcePresentBefore.ToString().ToLowerInvariant(),
                ["source_present_after"] = sourcePresentAfter.ToString().ToLowerInvariant(),
                ["hoedirt_present_before"] = hoeDirtPresentBefore.ToString().ToLowerInvariant(),
                ["hoedirt_present_after"] = hoeDirtPresentAfter.ToString().ToLowerInvariant(),
                ["source_removed"] = (!sourcePresentAfter).ToString().ToLowerInvariant(),
            });

    internal static string FormatCutWeedsSettlement(LocalManagedSwingSpec swing, string healthAfter, bool removed) =>
        FinishSettlement(
            CutWeeds,
            swing,
            new()
            {
                ["type"] = "weed",
                ["tool"] = "scythe",
                ["qualified_item_id"] = swing.Before,
                ["health_before"] = swing.Detail,
                ["health_after"] = healthAfter,
                ["swings"] = swing.SwingsFolded.ToString(CultureInfo.InvariantCulture),
                ["removed"] = removed.ToString().ToLowerInvariant(),
            },
            includeLocation: false);

    internal static string FormatWaterCropSettlement(
        LocalManagedSwingSpec swing,
        bool beforeWatered,
        bool afterWatered,
        int waterBefore,
        int waterAfter,
        bool waterConsumed,
        int waterExpectedCost,
        List<Microsoft.Xna.Framework.Vector2> changed) =>
        FinishSettlement(
            WaterCrop,
            swing,
            new()
            {
                ["tile"] = $"{swing.TargetX.ToString(CultureInfo.InvariantCulture)},{swing.TargetY.ToString(CultureInfo.InvariantCulture)}",
                ["before_watered"] = beforeWatered.ToString().ToLowerInvariant(),
                ["after_watered"] = afterWatered.ToString().ToLowerInvariant(),
                ["water_before"] = waterBefore.ToString(CultureInfo.InvariantCulture),
                ["water_after"] = waterAfter.ToString(CultureInfo.InvariantCulture),
                ["water_consumed"] = waterConsumed.ToString().ToLowerInvariant(),
                ["water_expected_cost"] = waterExpectedCost.ToString(CultureInfo.InvariantCulture),
                ["charge_requested"] = swing.Charge.ToString(CultureInfo.InvariantCulture),
                ["charge_applied"] = swing.Charge.ToString(CultureInfo.InvariantCulture),
                ["window"] = AreaToolFootprint.Window(swing.TargetX, swing.TargetY),
                ["tiles_changed"] = changed.Count.ToString(CultureInfo.InvariantCulture),
                ["changed"] = AreaToolFootprint.Format(changed),
            });
}
