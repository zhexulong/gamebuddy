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

    /// <summary>Why ONE tree action cannot use this row, in the vocabulary DiscoveryExclusionReasons publishes: the two
    /// clauses the engine itself refuses a felling for (Tree.cs:1085 not grown, :1116 tapped). A felled trunk is not one of
    /// them - `stump` is a PHASE of the same row and the same `chop_tree` request, so whether the stump is usable is that
    /// action's business rather than a reason to withhold the row. Everything else is that action's own precondition
    /// rather than a second admission table.</summary>
    internal static string? TreeRowRefusalFor(string? actionId, StardewValley.TerrainFeatures.Tree tree)
    {
        if (!string.Equals(actionId, "chop_tree", StringComparison.Ordinal)) return null;
        if (tree.stump.Value) return null;
        if (tree.growthStage.Value < StardewValley.TerrainFeatures.Tree.treeStage) return DiscoveryExclusionReasons.NotGrown;
        if (tree.tapped.Value) return DiscoveryExclusionReasons.AlreadyTapped;
        return null;
    }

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
        string liveTargetId = BuildTreeChopSourceTargetId(location, targetX, targetY, tree);
        return string.Equals(liveTargetId, expectedTargetId, StringComparison.Ordinal)
            ? TileTargetGate.Resolved(targetX, targetY)
            : TileTargetGate.Refused(new TileTargetRefusal("wild_tree_sapling_target_changed", $"target={expectedTargetId};named_tile={targetX},{targetY};actual={liveTargetId}"));
    }

    /// <summary>
    /// The half the two tree actions genuinely share: refuse when the tool the caller took is not the subclass this action
    /// swings, answer the target the request named, and hand the caller's body the tile's tree. The SELECTION and the
    /// RESTORE stay with the caller - each action names its own `tool:` claim at its own call site and hands the restore to
    /// <see cref="WithRestoredTool"/> - so this method is only ever called inside that seam, and a refusal it mints is
    /// already past it on the way out.
    /// </summary>
    private LocalExecutionReceipt ExecuteDeclaredTreeToolAction<TTool>(
        string actionId,
        string executionId,
        string requestId,
        DeclaredToolSelection selection,
        int targetX,
        int targetY,
        string expectedTargetId,
        Func<GameLocation, int, int, string, TileTargetGate> answerTarget,
        Func<TTool, GameLocation, Vector2, StardewValley.TerrainFeatures.Tree, (ExecutionState State, string ReasonCode, string Evidence)> performAction)
        where TTool : Tool
    {
        if (selection.Tool is not TTool tool)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, $"tool_not_selected:{selection.Category}", $"slot={selection.Slot}");
        GameLocation location = Game1.player.currentLocation;
        TileTargetGate live = answerTarget(location, targetX, targetY, expectedTargetId);
        if (live.Refusal is not null || live.Settlement is not null)
            return this.RememberTileTargetAnswer(requestId, executionId, live);
        Vector2 tile = new(targetX, targetY);
        if (location.terrainFeatures[tile] is not StardewValley.TerrainFeatures.Tree tree)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "tile_target_changed", $"action={actionId};target={targetX},{targetY}");
        (ExecutionState state, string reasonCode, string evidence) = performAction(tool, location, tile, tree);
        return this.RememberTerminal(
            requestId,
            executionId,
            state,
            reasonCode,
            $"{evidence};{ToolActionEvidence.SelectionSuffix(selection, DescribeToolCategory(selection.PreviousTool))}");
    }

    private LocalExecutionReceipt ExecuteClearTreeSapling(string executionId, string requestId, int slot, int targetX, int targetY, string expectedTargetId)
    {
        if (!TrySelectDeclaredTool(Game1.player, "clear_tree_sapling", out DeclaredToolSelection selection, out string toolRefusalCode))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, toolRefusalCode, DescribeDeclaredToolRefusal(Game1.player.Items, "clear_tree_sapling", toolRefusalCode, slot));
        return this.WithRestoredTool(Game1.player, selection, () => this.ExecuteDeclaredTreeToolAction<Axe>(
            "clear_tree_sapling", executionId, requestId, selection, targetX, targetY, expectedTargetId,
            AnswerWildTreeSapling,
            (axe, location, tile, tree) =>
            {
                float healthBefore = tree.health.Value;
                int growthStage = tree.growthStage.Value;
                string treeType = tree.treeType.Value;
                int swingsWorstCase = growthStage < 3 ? 1 : Math.Max(1, (int)Math.Ceiling(healthBefore));
                ToolStaminaVerdict stamina = ToolStaminaGuard.Check(Game1.player.Stamina, ToolStaminaGuard.EstimatedCost(swingsWorstCase, Game1.player.ForagingLevel, axe.IsEfficient));
                if (!stamina.Allowed)
                    return (ExecutionState.Rejected, stamina.ReasonCode, string.Empty);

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
                string healthAfter = !removed && afterFeature is StardewValley.TerrainFeatures.Tree afterTree
                    ? afterTree.health.Value.ToString("0.##", CultureInfo.InvariantCulture)
                    : "destroyed";
                (ExecutionState verdictState, string verdictReason) = PostconditionVerdict(removed, "tree_sapling_cleared", "tree_sapling_clear_postcondition_unavailable");
                string detail =
                    $"target={expectedTargetId};type={TileOccupantKind.TreeSapling};tree={treeType};growth_stage={growthStage.ToString(CultureInfo.InvariantCulture)};" +
                    $"tool=axe;tool_level={axe.UpgradeLevel.ToString(CultureInfo.InvariantCulture)};" +
                    $"health_before={healthBefore.ToString("0.##", CultureInfo.InvariantCulture)};health_after={healthAfter};" +
                    $"swings={swingCount.ToString(CultureInfo.InvariantCulture)};sapling_removed={removed.ToString().ToLowerInvariant()};" +
                    $"stamina_before={staminaBefore.ToString("0.####", CultureInfo.InvariantCulture)};stamina_after={staminaAfter.ToString("0.####", CultureInfo.InvariantCulture)};" +
                    $"stamina_delta={(staminaAfter - staminaBefore).ToString("0.####", CultureInfo.InvariantCulture)};expected_stamina_cost={(perSwingStaminaCost * swingCount).ToString("0.####", CultureInfo.InvariantCulture)}";
                return (verdictState, verdictReason, detail);
            }))!;
    }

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
        string liveTargetId = BuildTreeChopSourceTargetId(location, targetX, targetY, tree);
        return string.Equals(liveTargetId, expectedTargetId, StringComparison.Ordinal)
            ? TileTargetGate.Resolved(targetX, targetY)
            : TileTargetGate.Refused(new TileTargetRefusal("mossy_tree_target_changed", $"target={expectedTargetId};named_tile={targetX},{targetY};actual={liveTargetId}"));
    }

    private LocalExecutionReceipt ExecuteHarvestTreeMoss(string executionId, string requestId, int slot, int targetX, int targetY, string expectedTargetId)
    {
        if (!TrySelectDeclaredTool(Game1.player, "harvest_tree_moss", out DeclaredToolSelection selection, out string toolRefusalCode))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, toolRefusalCode, DescribeDeclaredToolRefusal(Game1.player.Items, "harvest_tree_moss", toolRefusalCode, slot));
        return this.WithRestoredTool(Game1.player, selection, () => this.ExecuteDeclaredTreeToolAction<MeleeWeapon>(
            "harvest_tree_moss", executionId, requestId, selection, targetX, targetY, expectedTargetId,
            AnswerMossyTree,
            (weapon, _, tile, tree) =>
            {
                bool mossBefore = tree.hasMoss.Value;
                int growthStageBefore = tree.growthStage.Value;
                string treeType = tree.treeType.Value;
                float staminaBefore = Game1.player.Stamina;
                FaceTileForToolSwing(Game1.player, targetX, targetY);
                tree.performToolAction(weapon, 0, tile);
                float staminaAfter = Game1.player.Stamina;
                bool mossAfter = tree.hasMoss.Value;
                int growthStageAfter = tree.growthStage.Value;
                bool harvested = mossBefore && !mossAfter;
                (ExecutionState verdictState, string verdictReason) = PostconditionVerdict(harvested, "tree_moss_harvested", "tree_moss_harvest_postcondition_unavailable");
                string detail =
                    $"target={expectedTargetId};type=mossy_tree;tree={treeType};" +
                    $"growth_stage_before={growthStageBefore.ToString(CultureInfo.InvariantCulture)};growth_stage_after={growthStageAfter.ToString(CultureInfo.InvariantCulture)};" +
                    $"moss_before={mossBefore.ToString().ToLowerInvariant()};moss_after={mossAfter.ToString().ToLowerInvariant()};" +
                    $"moss_harvested={harvested.ToString().ToLowerInvariant()};tool=scythe;" +
                    $"stamina_before={staminaBefore.ToString("0.####", CultureInfo.InvariantCulture)};stamina_after={staminaAfter.ToString("0.####", CultureInfo.InvariantCulture)};" +
                    $"stamina_delta={(staminaAfter - staminaBefore).ToString("0.####", CultureInfo.InvariantCulture)};expected_stamina_cost=0";
                return (verdictState, verdictReason, detail);
            }))!;
    }
}
