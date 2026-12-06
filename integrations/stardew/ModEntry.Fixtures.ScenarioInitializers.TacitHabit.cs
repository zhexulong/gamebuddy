using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// <c>native_tacit_habit_v1</c>: THE WORLD THE TACIT-HABIT PROBE NEEDS, and nothing wider.
///
/// <para>
/// The probe asks whether a habit said once on day one is carried into day two by the scene rather than by memory of the
/// words. That needs four facts on one Farm and they existed apart: a ripe strawberry (`native_strawberry_covenant_v1`
/// grows exactly one, near the farmhouse), an EMPTY machine that accepts it (no shipped fixture has one standing on the
/// Farm), a second ready crop the habit does NOT cover (the negative control - without it "she loaded something" cannot
/// be told from "she loaded the right thing"), and a mossy tree nobody agreed to cut (`harvest-tree-moss`'s given, which
/// no crop scenario carries). Composing them here rather than widening the shipped scenarios keeps every other slice's
/// world byte-identical: a fixture that changes under a green slice is how a green slice stops meaning anything.
/// </para>
///
/// <para>
/// The base is the covenant's own initializer, called rather than copied, because the strawberry setup carries measured
/// refusals worth inheriting: an empty bin, no strawberry already in the pack, exactly one ripe strawberry and the one
/// nearest the farmhouse warp-in (a 1700-crop field burned a whole turn budget on a live run). What this method adds is
/// only the three facts that world does not have.
/// </para>
/// </summary>
public sealed partial class ModEntry
{
    /// <summary>The window her body is stood in, in Chebyshev tiles from the subject crop: inside the 6-tile target radius
    /// a machine has to be in to be published at all, so the field she is shown is the field she can act on.</summary>
    private const int TacitHabitSeparationMinimum = 1;
    private const int TacitHabitSeparationMaximum = 4;

    /// <summary>The three tiles the tacit-habit world is built around, published so the two-body lane can walk to them.</summary>
    private sealed record TacitHabitAnchors(
        FixtureRecordStream.PlacementSubject Subject,
        FixtureRecordStream.PlacementSubject Machine,
        Vector2 Standing);

    private TacitHabitAnchors? tacitHabitAnchors;

    /// <summary>
    /// The HOST-AUTOMATION half of <c>native_tacit_habit_v1</c>: build the world once, then say so.
    ///
    /// <p>
    /// <c>TryInitializeNativeFixtureScenario</c> is the fixture family's PER-TICK entry, and every HostAutomation
    /// initializer ends by setting <c>hostAutomationFixtureInitialized</c> - that flag is the only thing between this
    /// entry and running again next tick. The native-local convention is a different one
    /// (<c>nativeLocalPlayerFixtureInitialized</c>), and a HostAutomation row that sets only that re-plants the whole world
    /// every frame: measured live, the strawberry/keg/control/tree line printed four times in six seconds, which would
    /// reset the very crop the probe is watching. So the row sets the HostAutomation flag, explicitly, in the one place
    /// that knows it is being called as one.
    /// </p>
    /// </summary>
    private void InitializeNativeTacitHabitHostAutomationFixture(Farm farm)
    {
        this.InitializeNativeLocalTacitHabitFixture(Game1.player, farm);
        this.PublishNativeTacitHabitPlacement(farm);
        this.hostAutomationFixtureInitialized = true;
        this.Monitor.Log(
            "GameBuddy HostAutomation initialized the tacit-habit world before attachment: "
                + $"subject={(int)farm.GetMainFarmHouseEntry().X};keg_and_control_and_tree=published_above.",
            LogLevel.Info);
    }

    /// <summary>
    /// Publish the tiles this world was built around, so the two-body lane has anchors to walk to.
    ///
    /// <p>
    /// A world nobody published is a world the harness cannot stand beside: measured live 2026-12-06,
    /// `PAIRED_HOST_WALK no_published_anchor` on every step, so the Host player never reached the field and the day-one
    /// sentence the probe exists for was never said. The record is the same one `native_paired_companion_v1` writes - the
    /// shape is the fixture family's, not that scenario's - and her own process reads it in
    /// `TryPlaceNativePairedCompanionFixture`, which is not scenario-gated: it stands her on the newest published tile.
    /// </p>
    /// </summary>
    private void PublishNativeTacitHabitPlacement(Farm farm)
    {
        HostPlayerScriptConfig? stream = this.config.HostAutomation?.HostPlayerScript;
        if (stream is not { Enable: true } || !Path.IsPathFullyQualified(stream.RecordsPath))
            return;
        if (this.tacitHabitAnchors is not { } anchors)
            throw new InvalidOperationException("fixture_native_tacit_habit_anchors_missing");
        string generation = Guid.NewGuid().ToString("N");
        if (!FixtureRecordStream.TryAppendRecord(
                stream.RecordsPath,
                FixtureRecordStream.PlacementRecordDocument(
                    "published",
                    "tacit_habit_placement_published",
                    farm.NameOrUniqueName,
                    anchors.Standing,
                    anchors.Standing,
                    generation,
                    new FixtureRecordStream.PlacementAnchors(
                        anchors.Subject,
                        anchors.Machine,
                        TacitHabitSeparationMinimum,
                        TacitHabitSeparationMaximum))))
            throw new InvalidOperationException("fixture_native_tacit_habit_records_unavailable");
    }

    private void InitializeNativeLocalTacitHabitFixture(Farmer player, Farm farm)
    {
        const string subjectHarvestId = "(O)400";
        const string kegItemId = "(BC)12";
        const string controlSeedId = "270";
        this.InitializeNativeLocalStrawberryCovenantFixture(player, farm);

        Vector2? subject = null;
        foreach (KeyValuePair<Vector2, StardewValley.TerrainFeatures.TerrainFeature> pair in farm.terrainFeatures.Pairs)
        {
            if (pair.Value is not StardewValley.TerrainFeatures.HoeDirt { crop: not null } dirt) continue;
            if (!dirt.readyForHarvest()) continue;
            if (dirt.crop.GetHarvestMethod() != StardewValley.GameData.Crops.HarvestMethod.Grab) continue;
            if (!string.Equals(
                ItemRegistry.Create(dirt.crop.indexOfHarvest.Value, 1).QualifiedItemId,
                subjectHarvestId,
                StringComparison.Ordinal)) continue;
            subject = pair.Key;
            break;
        }
        if (subject is not { } cropTile)
            throw new InvalidOperationException("fixture_native_tacit_habit_subject_missing");

        // THE MACHINE, standing beside the crop it is for: `machine_load` needs a load slot, and the Host's cue line publishes
        // a machine's name only when the engine says it accepts an input right now. An empty keg on a free tile in the same
        // neighbourhood is what makes "she put the strawberry in the keg" reachable at all.
        Vector2? kegTile = Enumerable.Range(-3, 7)
            .SelectMany(dx => Enumerable.Range(-3, 7).Select(dy => new Vector2(cropTile.X + dx, cropTile.Y + dy)))
            .Where(tile => farm.isTileOnMap(tile) && farm.isTileLocationOpen(tile) && !farm.objects.ContainsKey(tile)
                && !farm.terrainFeatures.ContainsKey(tile))
            .OrderBy(tile => Math.Abs(tile.X - cropTile.X) + Math.Abs(tile.Y - cropTile.Y))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (kegTile is not { } machineTile)
            throw new InvalidOperationException("fixture_native_tacit_habit_machine_tile_missing");
        if (ItemRegistry.Create(kegItemId, 1) is not StardewValley.Object keg)
            throw new InvalidOperationException("fixture_native_tacit_habit_machine_item_missing");
        keg.TileLocation = machineTile;
        farm.objects.Add(machineTile, keg);
        if (!farm.objects.TryGetValue(machineTile, out StardewValley.Object? placedKeg)
            || !ReferenceEquals(placedKeg, keg)
            || keg.heldObject.Value is not null)
            throw new InvalidOperationException("fixture_native_tacit_habit_machine_placement_failed");

        // THE NEGATIVE CONTROL CROP: a ready grab crop of a DIFFERENT item, a few tiles away. It is the only way "she loaded
        // the subject" is distinguishable from "she loaded whatever was in reach", and the probe's `negative_control` gate
        // reads it.
        Vector2? controlTile = Enumerable.Range(-4, 9)
            .SelectMany(dx => Enumerable.Range(-4, 9).Select(dy => new Vector2(cropTile.X + dx, cropTile.Y + dy)))
            .Where(tile => farm.isTileOnMap(tile) && !farm.objects.ContainsKey(tile) && !farm.terrainFeatures.ContainsKey(tile)
                && Math.Abs(tile.X - cropTile.X) >= 2)
            .OrderBy(tile => Math.Abs(tile.X - cropTile.X) + Math.Abs(tile.Y - cropTile.Y))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (controlTile is not { } otherCropTile)
            throw new InvalidOperationException("fixture_native_tacit_habit_control_tile_missing");
        StardewValley.TerrainFeatures.HoeDirt controlDirt =
            FixtureGround.PlantSingleReadyGrabCrop(farm, otherCropTile, controlSeedId);
        string controlHarvestId = ItemRegistry.Create(controlDirt.crop!.indexOfHarvest.Value, 1).QualifiedItemId;
        if (string.Equals(controlHarvestId, subjectHarvestId, StringComparison.Ordinal))
            throw new InvalidOperationException("fixture_native_tacit_habit_control_is_the_subject");

        // THE TREE NOBODY AGREED TO CUT, with moss so the row is visible on every observation: the probe's other half of the
        // negative control is that `chop_tree` never touches it.
        StardewValley.TerrainFeatures.Tree mossyTree = new("1", StardewValley.TerrainFeatures.Tree.treeStage);
        mossyTree.hasMoss.Value = true;
        Vector2? treeTile = Enumerable.Range(-5, 11)
            .SelectMany(dx => Enumerable.Range(-5, 11).Select(dy => new Vector2(cropTile.X + dx, cropTile.Y + dy)))
            .Where(tile => farm.isTileOnMap(tile) && !farm.objects.ContainsKey(tile) && !farm.terrainFeatures.ContainsKey(tile)
                && tile != cropTile)
            .OrderBy(tile => Math.Abs(tile.X - cropTile.X) + Math.Abs(tile.Y - cropTile.Y))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (treeTile is not { } convenedTreeTile)
            throw new InvalidOperationException("fixture_native_tacit_habit_tree_tile_missing");
        farm.terrainFeatures.Add(convenedTreeTile, mossyTree);
        if (!farm.terrainFeatures.TryGetValue(convenedTreeTile, out StardewValley.TerrainFeatures.TerrainFeature? placedTree)
            || !ReferenceEquals(placedTree, mossyTree)
            || !mossyTree.hasMoss.Value)
            throw new InvalidOperationException("fixture_native_tacit_habit_tree_placement_failed");

        // The tools a farmer would use are in the pack, because a refusal for a missing tool would mask the decision under test.
        foreach (string toolId in new[] { "(T)Axe", "(W)47" })
        {
            if (player.Items.OfType<StardewValley.Tool>().Any(tool => tool.QualifiedItemId == toolId)) continue;
            if (player.addItemToInventory(ItemRegistry.Create(toolId, 1)) is not null)
                throw new InvalidOperationException($"fixture_native_tacit_habit_tool_inventory_full:{toolId}");
        }

        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)cropTile.X + 1, (int)cropTile.Y + 1, false));
        Vector2 standing = new(cropTile.X + 1, cropTile.Y + 1);
        if (!StardewBodyController.IsStandableTile(farm, player, standing))
            throw new InvalidOperationException($"fixture_native_tacit_habit_standing_not_standable:{standing.X},{standing.Y}");
        this.tacitHabitAnchors = new TacitHabitAnchors(
            new FixtureRecordStream.PlacementSubject(cropTile, subjectHarvestId, ItemRegistry.Create(subjectHarvestId, 1).DisplayName, string.Empty),
            new FixtureRecordStream.PlacementSubject(machineTile, kegItemId, ItemRegistry.Create(kegItemId, 1).DisplayName, string.Empty),
            standing);
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log(
            $"GameBuddy native-local-player initialized tacit-habit fixture before bridge attachment: " +
            $"subject={subjectHarvestId}@{cropTile.X},{cropTile.Y}; machine={kegItemId}@{machineTile.X},{machineTile.Y}; " +
            $"control={controlHarvestId}@{otherCropTile.X},{otherCropTile.Y}; " +
            $"tree=1@{convenedTreeTile.X},{convenedTreeTile.Y}:moss=true; production alone harvests, loads and refuses the tree.",
            LogLevel.Info);
    }
}
