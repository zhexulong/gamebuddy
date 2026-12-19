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
    /// <summary>
    /// Which PHASE of the ONE `treeChopSourceTargets` row stands on a tile: the growing wild sapling below the mature
    /// stage, the standing mature tree, or the felled trunk a mature one leaves. `stump` and `growthStage` are the row's own
    /// published fields, so `chop_tree` dispatches on them rather than the caller choosing between three ids.
    /// </summary>
    internal enum TreeRowPhase
    {
        Growing,
        Standing,
        Felled,
    }

    /// <summary>The phase one live `Tree` stands in, read from the two row fields the snapshot publishes.</summary>
    internal static TreeRowPhase TreeRowPhaseOf(StardewValley.TerrainFeatures.Tree tree) =>
        tree.stump.Value
            ? TreeRowPhase.Felled
            : tree.growthStage.Value < StardewValley.TerrainFeatures.Tree.treeStage ? TreeRowPhase.Growing : TreeRowPhase.Standing;

    /// <summary>Why ONE tree action cannot use this row, in the vocabulary DiscoveryExclusionReasons publishes: the one
    /// clause the engine itself refuses a felling for (Tree.cs:1116 tapped). Neither a felled trunk nor a growing sapling is
    /// one of them - `stump` and `growthStage` are PHASES of the same row and the same `chop_tree` request, so whether that
    /// phase is usable is that action's business rather than a reason to withhold the row. Everything else is that
    /// action's own precondition rather than a second admission table.</summary>
    internal static string? TreeRowRefusalFor(string? actionId, StardewValley.TerrainFeatures.Tree tree)
    {
        if (!string.Equals(actionId, "chop_tree", StringComparison.Ordinal)) return null;
        if (TreeRowPhaseOf(tree) != TreeRowPhase.Standing) return null;
        if (tree.tapped.Value) return DiscoveryExclusionReasons.AlreadyTapped;
        return null;
    }

    /// <summary>
    /// The seam the tree row's own request bodies share: refuse when the tool the caller took is not the subclass this
    /// action swings, answer the target the request named, and hand the caller's body the tile's tree. The SELECTION and
    /// the RESTORE stay with the caller - each action names its own `tool:` claim at its own call site and hands the restore
    /// to <see cref="WithRestoredTool"/> - so this method is only ever called inside that seam, and a refusal it mints is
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

    /// <summary>
    /// THE GROWING PHASE OF THE ONE TREE ROW: clear the wild sapling standing on the tile with the axe the row's own claim
    /// selects, and answer the shape the felled phase answers.
    ///
    /// <para>
    /// WHY IT IS A BODY AND NOT AN ACTION. A wild `Tree` below `Tree.treeStage` is the same `treeChopSourceTargets` row a
    /// felling publishes, with `growthStage` the only field that differs - so `clear_tree_sapling` was that row's third
    /// phase under a second id, and the caller had to read the engine's growth stage to name one swing. Measured
    /// `multiplayer-loop-daac2b6a`: `clear_tree_sapling succeeded tree=1; growth_stage=0; tool=axe` - one axe, one row.
    /// </para>
    /// <para>
    /// ONE SWING SETTLES A SAPLING, and the loop is bounded by the cap rather than by a budget: a sapling below growth stage
    /// three needs at most one point of damage, and the +4 is the same headroom `ClearFelledTreeStump` carries. The
    /// postcondition is the WORLD, not the loop: a `Tree` that is no longer the one at that tile was cleared.
    /// </para>
    /// </summary>
    private static (ExecutionState State, string ReasonCode, string Evidence) ClearGrowingSapling(
        Axe axe, GameLocation location, Vector2 tile, StardewValley.TerrainFeatures.Tree tree, int targetX, int targetY, string expectedTargetId)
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
    }

    public LocalExecutionReceipt RequestLocalHarvestTreeMoss(string requestId, int slot, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs) =>
        this.RequestLocalTileTarget(
            "harvest_tree_moss", requestId, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            gate: location =>
            {
                if (ResolveDeclaredTool(Game1.player.Items, "harvest_tree_moss").RefusalCode is { } toolRefusal)
                    return TileTargetGate.Refused(new TileTargetRefusal(toolRefusal, $"slot={slot}"));
                if (string.IsNullOrWhiteSpace(expectedTargetId))
                {
                    if (!TryMintTileTargetAtExecution("harvest_tree_moss", location, targetX, targetY, out string minted, out TileTargetRefusal unnamed))
                        return TileTargetGate.Refused(unnamed);
                    expectedTargetId = minted;
                }
                return AnswerMossyTree(location, targetX, targetY, expectedTargetId);
            },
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
