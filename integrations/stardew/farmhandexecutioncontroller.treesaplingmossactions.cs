using System.Globalization;
using GameBuddy.Stardew.Core;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Tools;

namespace GameBuddy.Stardew;

internal sealed partial class ExecutionManager
{
    private static void FaceTileForToolSwing(Farmer who, int tileX, int tileY)
    {
        int? facing = SwingFacing.For(((int)who.Tile.X, (int)who.Tile.Y), (tileX, tileY));
        if (facing is { } direction)
            who.FacingDirection = direction;
    }

    private static string BuildTreeActionTargetId(GameLocation location, int x, int y, string kindToken, string idPrefix, StardewValley.TerrainFeatures.Tree tree)
    {
        string raw = $"{location.NameOrUniqueName}:{x},{y}:{kindToken}:{tree.treeType.Value}";
        return $"{idPrefix}_{Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(raw))).ToLowerInvariant()[..16]}";
    }

    internal static string BuildWildTreeSaplingTargetId(GameLocation location, int x, int y, StardewValley.TerrainFeatures.Tree tree) =>
        BuildTreeActionTargetId(location, x, y, "wild-tree-sapling", "wild_tree_sapling", tree);

    internal static string BuildMossyTreeTargetId(GameLocation location, int x, int y, StardewValley.TerrainFeatures.Tree tree) =>
        BuildTreeActionTargetId(location, x, y, "mossy-tree", "mossy_tree", tree);

    public LocalExecutionReceipt RequestLocalClearTreeSapling(string requestId, int slot, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs) =>
        this.RequestLocalTileTarget(
            "clear_tree_sapling", requestId, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            gate: location =>
            {
                if (ResolveDeclaredTool(Game1.player.Items, "clear_tree_sapling").RefusalCode is { } toolRefusal)
                    return TileTargetGate.Refused(new TileTargetRefusal(toolRefusal, $"slot={slot}"));
                if (string.IsNullOrWhiteSpace(expectedTargetId))
                {
                    if (!TryMintTileTargetAtExecution("clear_tree_sapling", location, targetX, targetY, out string minted, out TileTargetRefusal unnamed))
                        return TileTargetGate.Refused(unnamed);
                    expectedTargetId = minted;
                    return TileTargetGate.Resolved(targetX, targetY);
                }
                return AnswerWildTreeSapling(location, targetX, targetY, expectedTargetId);
            },
            execute: (executionId, admittedRequestId) => this.ExecuteClearTreeSapling(executionId, admittedRequestId, slot, targetX, targetY, expectedTargetId),
            authorize: null,
            inReach: IsTileWithinToolReach);

    private static TileTargetGate AnswerWildTreeSapling(GameLocation location, int targetX, int targetY, string expectedTargetId)
    {
        Vector2 tile = new(targetX, targetY);
        if (!location.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature? feature))
        {
            return TileTargetGate.SettledIfConsumed(
                "clear_tree_sapling", ExecutionState.Succeeded, "wild_tree_sapling_target_gone",
                $"target={expectedTargetId};named_tile={targetX},{targetY};tile=none",
                new TileTargetRefusal("wild_tree_sapling_target_changed", $"target={expectedTargetId};named_tile={targetX},{targetY};actual=none"));
        }
        if (feature is not StardewValley.TerrainFeatures.Tree tree || tree.stump.Value || tree.growthStage.Value >= StardewValley.TerrainFeatures.Tree.treeStage)
            return TileTargetGate.Refused(new TileTargetRefusal("wild_tree_sapling_target_changed", $"target={expectedTargetId};named_tile={targetX},{targetY};actual={feature.GetType().Name}"));
        string liveTargetId = BuildWildTreeSaplingTargetId(location, targetX, targetY, tree);
        return string.Equals(liveTargetId, expectedTargetId, StringComparison.Ordinal)
            ? TileTargetGate.Resolved(targetX, targetY)
            : TileTargetGate.Refused(new TileTargetRefusal("wild_tree_sapling_target_changed", $"target={expectedTargetId};named_tile={targetX},{targetY};actual={liveTargetId}"));
    }

    private LocalExecutionReceipt ExecuteDeclaredTreeToolAction<TTool>(
        string actionId,
        string executionId,
        string requestId,
        int slot,
        int targetX,
        int targetY,
        string expectedTargetId,
        IReadOnlyList<string> evidenceSchema,
        Func<GameLocation, int, int, string, TileTargetGate> answerTarget,
        Func<TTool, GameLocation, Vector2, StardewValley.TerrainFeatures.Tree, Dictionary<string, string>, (ExecutionState State, string ReasonCode)> performAction)
        where TTool : Tool
    {
        if (!TrySelectDeclaredTool(Game1.player, actionId, out DeclaredToolSelection selection, out string toolRefusalCode))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, toolRefusalCode, DescribeDeclaredToolRefusal(Game1.player.Items, actionId, toolRefusalCode, slot));
        Dictionary<string, string> evidence = ToolActionEvidence.SelectionFacts(selection);
        ExecutionState state;
        string reasonCode;
        try
        {
            if (selection.Tool is not TTool tool)
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, $"tool_not_selected:{selection.Category}", $"slot={selection.Slot}");
            GameLocation location = Game1.player.currentLocation;
            Vector2 tile = new(targetX, targetY);
            TileTargetGate live = answerTarget(location, targetX, targetY, expectedTargetId);
            if (live.Refusal is not null || live.Settlement is not null)
                return this.RememberTileTargetAnswer(requestId, executionId, live);
            if (live.Settlement is null && live.Refusal is null && location.terrainFeatures[tile] is StardewValley.TerrainFeatures.Tree tree)
                (state, reasonCode) = performAction(tool, location, tile, tree, evidence);
            else
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, $"{actionId}_target_changed", $"target={targetX},{targetY}");
        }
        finally
        {
            RestoreToolSelection(Game1.player, selection);
            evidence["tool_restored"] = DescribeToolCategory(Game1.player.CurrentTool);
        }
        return this.RememberComposedTreeAction(requestId, executionId, state, reasonCode, evidenceSchema, evidence);
    }

    private LocalExecutionReceipt RememberComposedTreeAction(
        string requestId,
        string executionId,
        ExecutionState state,
        string reasonCode,
        IReadOnlyList<string> evidenceSchema,
        IReadOnlyDictionary<string, string> evidence) =>
        this.RememberTerminal(requestId, executionId, state, reasonCode, ToolActionEvidence.Compose(evidenceSchema, evidence));

    private LocalExecutionReceipt ExecuteClearTreeSapling(string executionId, string requestId, int slot, int targetX, int targetY, string expectedTargetId) =>
        this.ExecuteDeclaredTreeToolAction<Axe>(
            "clear_tree_sapling", executionId, requestId, slot, targetX, targetY, expectedTargetId,
            ToolActionEvidence.ClearTreeSapling, AnswerWildTreeSapling,
            (axe, location, tile, tree, evidence) =>
            {
                float healthBefore = tree.health.Value;
                int growthStage = tree.growthStage.Value;
                string treeType = tree.treeType.Value;
                int swingsWorstCase = growthStage < 3 ? 1 : Math.Max(1, (int)Math.Ceiling(healthBefore));
                ToolStaminaVerdict stamina = ToolStaminaGuard.Check(Game1.player.Stamina, ToolStaminaGuard.EstimatedCost(swingsWorstCase, Game1.player.ForagingLevel, axe.IsEfficient));
                if (!stamina.Allowed)
                    return (ExecutionState.Rejected, stamina.ReasonCode);

                float staminaBefore = Game1.player.Stamina;
                float perSwingStaminaCost = ToolStaminaGuard.PerSwingCharge(Game1.player.ForagingLevel, axe.IsEfficient);
                int swingCount = 0;
                int swingCap = swingsWorstCase + 4;
                while (swingCount < swingCap
                    && location.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature? standing) && ReferenceEquals(standing, tree)
                    && !tree.stump.Value && tree.growthStage.Value < StardewValley.TerrainFeatures.Tree.treeStage
                    && Game1.player.CurrentTool is Axe held && ReferenceEquals(held, axe)
                    && Game1.player.Stamina > WorldModel.PassOutStaminaFloor)
                {
                    UseNativeToolOnTile(axe, location, targetX, targetY, Game1.player, staminaBefore);
                    swingCount++;
                }
                float staminaAfter = Game1.player.Stamina;
                bool removed = !location.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature? afterFeature) || !ReferenceEquals(afterFeature, tree);
                evidence["target"] = expectedTargetId;
                evidence["type"] = TileOccupantKind.TreeSapling;
                evidence["tree"] = treeType;
                evidence["growth_stage"] = growthStage.ToString(CultureInfo.InvariantCulture);
                evidence["tool"] = "axe";
                evidence["tool_level"] = axe.UpgradeLevel.ToString(CultureInfo.InvariantCulture);
                evidence["health_before"] = healthBefore.ToString("0.##", CultureInfo.InvariantCulture);
                evidence["health_after"] = removed ? "destroyed" : afterFeature is StardewValley.TerrainFeatures.Tree afterTree ? afterTree.health.Value.ToString("0.##", CultureInfo.InvariantCulture) : "missing";
                evidence["swings"] = swingCount.ToString(CultureInfo.InvariantCulture);
                evidence["sapling_removed"] = removed.ToString().ToLowerInvariant();
                RecordStaminaEvidence(evidence, staminaBefore, staminaAfter, perSwingStaminaCost * swingCount);
                return PostconditionVerdict(removed, "tree_sapling_cleared", "tree_sapling_clear_postcondition_unavailable");
            });

    public LocalExecutionReceipt RequestLocalHarvestTreeMoss(string requestId, int slot, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs) =>
        this.RequestLocalTileTarget(
            "harvest_tree_moss", requestId, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            gate: location => ResolveDeclaredTool(Game1.player.Items, "harvest_tree_moss").RefusalCode is { } toolRefusal
                ? TileTargetGate.Refused(new TileTargetRefusal(toolRefusal, $"slot={slot}"))
                : AnswerMossyTree(location, targetX, targetY, expectedTargetId),
            execute: (executionId, admittedRequestId) => this.ExecuteHarvestTreeMoss(executionId, admittedRequestId, slot, targetX, targetY, expectedTargetId),
            authorize: null,
            inReach: IsTileWithinToolReach);

    private static TileTargetGate AnswerMossyTree(GameLocation location, int targetX, int targetY, string expectedTargetId)
    {
        Vector2 tile = new(targetX, targetY);
        if (!location.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature? feature)
            || feature is not StardewValley.TerrainFeatures.Tree tree
            || tree.stump.Value || tree.growthStage.Value < StardewValley.TerrainFeatures.Tree.treeStage || !tree.hasMoss.Value || tree.health.Value <= 0f)
        {
            return TileTargetGate.Refused(new TileTargetRefusal("mossy_tree_target_gone", $"target={expectedTargetId};named_tile={targetX},{targetY}"));
        }
        string liveTargetId = BuildMossyTreeTargetId(location, targetX, targetY, tree);
        return string.Equals(liveTargetId, expectedTargetId, StringComparison.Ordinal)
            ? TileTargetGate.Resolved(targetX, targetY)
            : TileTargetGate.Refused(new TileTargetRefusal("mossy_tree_target_changed", $"target={expectedTargetId};named_tile={targetX},{targetY};actual={liveTargetId}"));
    }

    private LocalExecutionReceipt ExecuteHarvestTreeMoss(string executionId, string requestId, int slot, int targetX, int targetY, string expectedTargetId) =>
        this.ExecuteDeclaredTreeToolAction<MeleeWeapon>(
            "harvest_tree_moss", executionId, requestId, slot, targetX, targetY, expectedTargetId,
            ToolActionEvidence.HarvestTreeMoss, AnswerMossyTree,
            (weapon, _, tile, tree, evidence) =>
            {
                bool mossBefore = tree.hasMoss.Value;
                int growthStageBefore = tree.growthStage.Value;
                string treeType = tree.treeType.Value;
                float staminaBefore = Game1.player.Stamina;
                FaceTileForToolSwing(Game1.player, targetX, targetY);
                tree.performToolAction(weapon, 0, tile);
                float staminaAfter = Game1.player.Stamina;
                bool mossAfter = tree.hasMoss.Value;
                bool harvested = mossBefore && !mossAfter;
                evidence["target"] = expectedTargetId;
                evidence["type"] = "mossy_tree";
                evidence["tree"] = treeType;
                evidence["growth_stage_before"] = growthStageBefore.ToString(CultureInfo.InvariantCulture);
                evidence["growth_stage_after"] = tree.growthStage.Value.ToString(CultureInfo.InvariantCulture);
                evidence["moss_before"] = mossBefore.ToString().ToLowerInvariant();
                evidence["moss_after"] = mossAfter.ToString().ToLowerInvariant();
                evidence["moss_harvested"] = harvested.ToString().ToLowerInvariant();
                evidence["tool"] = "scythe";
                RecordStaminaEvidence(evidence, staminaBefore, staminaAfter, 0f);
                return PostconditionVerdict(harvested, "tree_moss_harvested", "tree_moss_harvest_postcondition_unavailable");
            });

    private static void RecordStaminaEvidence(Dictionary<string, string> evidence, float before, float after, float expectedCost)
    {
        evidence["stamina_before"] = before.ToString("0.####", CultureInfo.InvariantCulture);
        evidence["stamina_after"] = after.ToString("0.####", CultureInfo.InvariantCulture);
        evidence["stamina_delta"] = (after - before).ToString("0.####", CultureInfo.InvariantCulture);
        evidence["expected_stamina_cost"] = expectedCost.ToString("0.####", CultureInfo.InvariantCulture);
    }
}

internal static partial class ToolActionEvidence
{
    internal static readonly IReadOnlyList<string> ClearTreeSapling = Array.AsReadOnly(new[]
    {
        "target", "type", "tree", "growth_stage", "tool", "tool_level", "tool_selected", "slot", "tool_before", "slot_before",
        "health_before", "health_after", "swings", "sapling_removed", "stamina_before", "stamina_after",
        "stamina_delta", "expected_stamina_cost", "tool_restored",
    });

    internal static readonly IReadOnlyList<string> HarvestTreeMoss = Array.AsReadOnly(new[]
    {
        "target", "type", "tree", "growth_stage_before", "growth_stage_after", "moss_before", "moss_after",
        "moss_harvested", "tool", "tool_selected", "slot", "tool_before", "slot_before",
        "stamina_before", "stamina_after", "stamina_delta", "expected_stamina_cost", "tool_restored",
    });
}
