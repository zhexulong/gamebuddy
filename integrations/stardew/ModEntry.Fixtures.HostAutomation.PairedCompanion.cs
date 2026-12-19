using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Tools;

namespace GameBuddy.Stardew;

/// <summary>
/// <c>native_paired_companion_v1</c>'s HOST half: the world one ripe crop and one container holding one item, the tile
/// the companion must stand on, and the refusal of everything that cannot be resolved.
///
/// <para>
/// WHY THE HOST CANNOT PLACE HER, stated here because this is the file that would otherwise try. A Farmhand joining a
/// LAN world is put where HER OWN client derives she is: <c>Client.setUpGame</c> -&gt;
/// <c>BedFurniture.ApplyWakeUpPosition(Game1.player)</c> (Client.cs:208), and <c>NetWorldState.ResetFarmhandState</c>
/// sets <c>currentLocation = homeOfFarmer; Position = bedSpot*64</c> (NetWorldState.cs:756-775). And the one engine call
/// a fixture uses to move a farmer, <c>Farmer.warpFarmer</c>, warps <c>Game1.player</c> of the CALLING process -
/// <c>Farmer.cs:5753</c> -&gt; <c>Game1.warpFarmer</c> -&gt; <c>performWarpFarmer</c>, which assigns
/// <c>Game1.locationRequest</c>/<c>xLocationAfterWarp</c> for the local player (Game1.cs:10019-10032). Called here with
/// the bound farmhand as the receiver it would warp the HOST PLAYER onto her tile - corrupting the very body
/// <see cref="HostPlayerScriptChannel"/> drives in S1, S2 and S3 - and leave her in her Cabin. The server has no
/// counterpart either: <c>GameServer.warpFarmer</c> is reachable only from an incoming client message 5
/// (GameServer.cs:673-715), i.e. a farmer warping itself.
/// </para>
///
/// <para>
/// SO THE WORLD IS THE HOST'S AND THE BODY IS HERS. This file builds the world with the SAME builder the native-local
/// lane uses (<see cref="BuildNativeLocalPairedCompanionWorld"/>), publishes the tile she must stand on - with a
/// generation that binds her report to THIS publication - into the fixture's own record stream
/// (<see cref="HostPlayerScriptChannel"/>'s <c>RecordsPath</c>), and then verifies the report she writes back from her
/// own process (<see cref="TryVerifyNativePairedCompanionPlacement"/>). The record stream is the same channel that
/// already carries the Host player's steps; nothing here is a second wire, a second config field or a second file.
/// </para>
///
/// <para>
/// WHAT EACH OF HER STARTING POSITIONS MUST BE, AND HOW IT IS GUARANTEED:
/// <list type="bullet">
/// <item>ON THE FARM, because <c>otherFarmers</c> is bounded by HER MAP (<c>FarmhandTargetDiscovery.DiscoverOtherFarmers</c>)
/// and the Host player is walked onto the Farm by S1's script - so the map is what makes him visible to her at all.
/// Guaranteed by the published tile being a Farm tile and by her report naming the tile she actually reached.</item>
/// <item>OUTSIDE THE OLD SIX-TILE WINDOW: at least <c>PairedCompanionSeparationMinimumTiles</c> and at most
/// <c>PairedCompanionSeparationMaximumTiles</c> tiles (Chebyshev) from the crop, which is what makes S1 a reading of her
/// attention rather than of where the world put her. That is exactly why the crop is NOT in her own
/// <c>harvestTargets</c> any more - and why both anchors travel in the placement record, so the harness's walking
/// destination is the tile this process built instead of a row she would have to be standing beside to publish.
/// Guaranteed by the tile being chosen under that window, and published with the window it was chosen in.</item>
/// <item>NO FURTHER THAN <c>ExecutionManager.TargetDiscoveryRadius</c> FROM THE CONTAINER, so her OWN observation carries
/// S2's subject too and the next slice needs no second launch. The container is the subject that moves with her, because
/// hers is the only observation it has to appear in.</item>
/// <item>A TILE SHE CAN STAND ON, asked of the production predicate (<c>StardewBodyController.IsStandableTile</c>) and
/// re-asked in her own process before she moves.</item>
/// </list>
/// The two distances are NOT re-derived here: <see cref="NativeLocalPairedCompanionWorld"/> is returned by the builder
/// that chose them, so the published tile, the published anchors and the tile her client stands on cannot be three
/// searches.
/// </para>
/// </summary>
public sealed partial class ModEntry
{
    /// <summary>
    /// The placement this Host published and has not yet seen reported: the generation that binds the two sides, the
    /// world it was published against, and the stream both records travel on.
    /// </summary>
    private sealed record NativePairedCompanionPlacement(
        long FarmhandId,
        string FarmName,
        string Generation,
        Vector2 Crop,
        Vector2 Chest,
        Vector2 Standing,
        int Radius,
        string RecordsPath,
        string Scenario = "native_paired_companion_v1");

    private NativePairedCompanionPlacement? nativePairedCompanionPlacement;

    private Vector2? nativePairedCompanionSubjectCropTile;

    private Vector2? nativePairedCompanionBlueChestTile;

    private long nativePairedCompanionFarmhandId;

    private int nativePairedCompanionSubjectCropDay = -1;

    private Vector2[] nativePairedCompanionStageCropTiles = Array.Empty<Vector2>();

    private const string PairedCompanionStaticStageEnv = "GAMEBUDDY_PAIRED_COMPANION_STATIC_STAGE";

    /// <summary>Whether this launch has already populated the Farm with the single-player Givens.</summary>
    private bool nativePairedCompanionWorldSeeded;

    /// <summary>
    /// The Host half of <c>native_paired_companion_v1</c>: build the world, resolve the actor whose body will be seen in
    /// it, and publish the one tile she must stand on. Refuses by name rather than arming half a world, because a Host
    /// that published nothing is a slice that would spend its budget looking for a subject that was never placed.
    /// </summary>
    /// <summary>How long the paired fixture waits for the joining Farmhand's Farmer before it refuses by name.</summary>
    private const int PairedCompanionFarmhandWaitSeconds = 180;

    /// <summary>The human half's name in this fixture. A name that equals her own makes a line and its speaker ambiguous.</summary>
    private const string PairedCompanionHostPlayerName = "MockPlayer";

    private int pairedCompanionFarmhandWaitDeadlineTick;
    private int pairedCompanionFarmhandWaitLoggedTick;
    private void InitializeNativePairedCompanionFixture(StardewValley.Farm farm)
    {
        Farmer farmhand;
        try
        {
            farmhand = this.ResolveHostAutomationFarmhand(farm);
        }
        catch (InvalidOperationException)
        {
            // THE BOUND FARMHAND JOINS AFTER THIS PROCESS STARTS SERVING, so her Farmer does not exist on the first attempt.
            // Refusing here ended S1 with `paired_companion_placement_unconfirmed:unpublished` and left S2-S4 unmeasured;
            // this method is re-entered every tick (`TryStartHostAutomation` from `OnUpdateTicked`), so waiting is the whole
            // fix. The wait is bounded, and its expiry keeps the original refusal by name.
            int tick = Game1.ticks;
            if (this.pairedCompanionFarmhandWaitDeadlineTick == 0)
                this.pairedCompanionFarmhandWaitDeadlineTick = tick + (60 * PairedCompanionFarmhandWaitSeconds);
            if (tick < this.pairedCompanionFarmhandWaitDeadlineTick)
            {
                if (tick - this.pairedCompanionFarmhandWaitLoggedTick >= 120)
                {
                    this.pairedCompanionFarmhandWaitLoggedTick = tick;
                    int elapsedSeconds = (tick - (this.pairedCompanionFarmhandWaitDeadlineTick - (60 * PairedCompanionFarmhandWaitSeconds))) / 60;
                    this.Monitor.Log(
                        $"GameBuddy paired companion fixture is waiting for the bound Farmhand's Farmer: paired_companion_farmhand_pending;elapsed={elapsedSeconds}s;deadline={PairedCompanionFarmhandWaitSeconds}s.",
                        LogLevel.Trace);
                }
                return;
            }
            RefuseNativePairedCompanionPlacement("paired_companion_farmhand_unavailable", "the bound farmhand's Farmer and the Cabin it owns could not be resolved on this Host");
            return;
        }

        string recordsPath = this.config.HostAutomation?.HostPlayerScript?.RecordsPath ?? string.Empty;
        if (!Path.IsPathFullyQualified(recordsPath))
        {
            RefuseNativePairedCompanionPlacement("paired_companion_records_unavailable", "the fixture's record stream is not armed, so the tile could not be handed to her process");
            return;
        }

        Vector2 arrival;
        try
        {
            arrival = ResolveHostAutomationFarmArrival(farmhand, farm, "paired_companion");
        }
        catch (InvalidOperationException exception)
        {
            RefuseNativePairedCompanionPlacement(exception.Message, "the Cabin's own warp into the Farm could not be resolved");
            return;
        }

        // THE WORLD IS THE SINGLE-PLAYER ONE, because a farm with one crop and one chest is a farm with nothing to do.
        // Measured 2026-11-26: on the paired fixture she answered nine observations with emotes and took no step, and the
        // four slices measured an empty field rather than her attention. The multi-day and play-session Givens are the
        // ones the single-player live run already stands on (pinned clock and season, a bed she sleeps in, weeds, stone,
        // mature crops around an open crossroads), so this reuses them instead of re-inventing a sparser world. ONCE:
        // this method re-enters every tick while the bound Farmhand has not joined yet.
        // THE NAME ON THE OTHER SIDE OF THE CHAT IS NOT HERS. This save's master farmer is called `GameBuddy`, which is
        // exactly the name her own client reports for itself - so a lobby line and her own words were indistinguishable
        // in the record she reads (`{"speaker":"GameBuddy"}` for a person and for her). The fixture is the only place
        // that knows he is the human half, so it says so once, in the field the engine reads.
        if (!string.Equals(Game1.player.Name, PairedCompanionHostPlayerName, StringComparison.Ordinal))
        {
            string previousName = Game1.player.Name;
            Game1.player.Name = PairedCompanionHostPlayerName;
            Game1.player.displayName = PairedCompanionHostPlayerName;
            this.Monitor.Log(
                $"GameBuddy paired companion fixture renamed the human half: {previousName} -> {PairedCompanionHostPlayerName}.",
                LogLevel.Info);
        }

        string activeScenario = this.config.HostAutomation?.FixtureScenario ?? "native_paired_companion_v1";
        PairedCompanionScenarioSpec scenarioSpec = PairedCompanionWorkshopSetup.ResolveScenarioSpec(activeScenario);

        if (!this.nativePairedCompanionWorldSeeded && !scenarioSpec.PreserveExistingWorld)
        {
            // THE TWO GIVENS ARE THE SINGLE-PLAYER WORLD, AND THEY ARE GIVENS OF A FRESH SAVE. When this save is a played one both
            // refuse by name (`fixture_native_local_multi_day_bin_not_empty`, `..._wearable_inventory_full`) and the world they were
            // supposed to build is simply not there - which is the difference the user saw against the single-player run: no weeds, no
            // twigs, no trees, and a field too small for the day`s task (measured 2026-11-27). A run that reaches this point has a save
            // it cannot stand on, so it is a NAMED terminal, not a quiet fallback: the harness restores a frozen paired template built
            // from `fixtures/stardew/templates` and starts again.
            List<string> skippedGivens = new List<string>();
            try
            {
                this.InitializeNativeLocalMultiDayFixture(Game1.player, farm);
            }
            catch (InvalidOperationException exception)
            {
                skippedGivens.Add(exception.Message);
                this.Monitor.Log(
                    $"GameBuddy paired companion world: the multi-day Given was skipped for this save: {exception.Message}",
                    LogLevel.Warn);
            }
            Point doorStandingSpot = NativeLocalMultiDayDoorStandingSpot(Game1.player, farm);
            if (Game1.player.MaxItems < 36)
                Game1.player.increaseBackpackSize(36 - Game1.player.MaxItems);
            try
            {
                this.InitializeNativeLocalPlaySessionFixture(
                    Game1.player,
                    farm,
                    new Vector2(doorStandingSpot.X, doorStandingSpot.Y),
                    startAtHome: true);
            }
            catch (InvalidOperationException exception)
            {
                skippedGivens.Add(exception.Message);
                this.Monitor.Log(
                    $"GameBuddy paired companion world: the play-session Given was skipped for this save: {exception.Message}",
                    LogLevel.Warn);
            }
            this.nativePairedCompanionWorldSeeded = true;
            if (skippedGivens.Count > 0)
            {
                // REFUSED: this save could not build the full single-player world, so fail closed and name the missing Givens.
                RefuseNativePairedCompanionPlacement(
                    "paired_companion_world_givens_unavailable",
                    $"single-player Givens refused this save ({string.Join(", ", skippedGivens)}); restore a paired template built from fixtures/stardew/templates");
                return;
            }
            this.Monitor.Log(
                "GameBuddy paired companion world: re-used the single-player multi-day and play-session Givens.",
                LogLevel.Info);
        }
        else if (!this.nativePairedCompanionWorldSeeded && scenarioSpec.PreserveExistingWorld)
        {
            if (Game1.player.MaxItems < 36)
                Game1.player.increaseBackpackSize(36 - Game1.player.MaxItems);
            this.nativePairedCompanionWorldSeeded = true;
            this.Monitor.Log(
                $"GameBuddy paired companion resume world preserved existing save state: day={Game1.dayOfMonth};season={Game1.currentSeason};objects={farm.objects.Count()};terrain={farm.terrainFeatures.Count()}.",
                LogLevel.Info);
        }

        PairedCompanionWorkshopSetup.EnsureMinimumGold(null, scenarioSpec);
        if (!scenarioSpec.PreserveExistingWorld)
            PairedCompanionWorkshopSetup.PlaceFarmMachines(farm, scenarioSpec);
        NativeLocalPairedCompanionWorld world;
        if (scenarioSpec.PreserveExistingWorld)
        {
            (Vector2 resumeStanding, FixtureRecordStream.PlacementAnchors resumeAnchors) =
                PairedCompanionWorkshopSetup.BuildResumeAnchors(
                    farmhand,
                    farm,
                    arrival,
                    PairedCompanionSeparationMinimumTiles,
                    PairedCompanionSeparationMaximumTiles);
            world = new NativeLocalPairedCompanionWorld(resumeAnchors, resumeStanding, ExecutionManager.TargetDiscoveryRadius);
        }
        else
        {
            world = this.BuildNativeLocalPairedCompanionWorld(farmhand, farm, arrival);
        }
        if (!scenarioSpec.PreserveExistingWorld)
            PairedCompanionWorkshopSetup.ApplyScenarioWorldSetup(farm, world.Anchors, scenarioSpec);
        string generation = Guid.NewGuid().ToString("N");
        if (!FixtureRecordStream.TryAppendRecord(recordsPath, FixtureRecordStream.PlacementRecordDocument("published", "paired_companion_placement_published", farm.NameOrUniqueName, world.Standing, world.Standing, generation, world.Anchors, activeScenario)))
        {
            RefuseNativePairedCompanionPlacement("paired_companion_records_unavailable", "the placement publication could not be written to the fixture's record stream");
            return;
        }

        this.nativePairedCompanionSubjectCropTile = scenarioSpec.PreserveExistingWorld ? null : world.Anchors.Crop.Tile;
        this.nativePairedCompanionBlueChestTile = world.Anchors.BlueChest?.Tile;
        this.nativePairedCompanionFarmhandId = farmhand.UniqueMultiplayerID;
        this.nativePairedCompanionSubjectCropDay = Game1.Date.TotalDays;
        this.nativePairedCompanionPlacement = new NativePairedCompanionPlacement(
            farmhand.UniqueMultiplayerID,
            farm.NameOrUniqueName,
            generation,
            world.Anchors.Crop.Tile,
            world.Anchors.Chest.Tile,
            world.Standing,
            world.Radius,
            recordsPath,
            activeScenario);
        this.hostAutomationFixtureInitialized = true;
        this.Monitor.Log(
            "GameBuddy HostAutomation initialized the paired companion world before attachment: "
                + $"farmhand={farmhand.UniqueMultiplayerID};generation={generation};"
                + $"crop={(int)world.Anchors.Crop.Tile.X},{(int)world.Anchors.Crop.Tile.Y};"
                + $"chest={(int)world.Anchors.Chest.Tile.X},{(int)world.Anchors.Chest.Tile.Y};chest_id={world.Anchors.Chest.Address};"
                + $"standing={(int)world.Standing.X},{(int)world.Standing.Y};radius={world.Radius};"
                + $"separation={world.Anchors.SeparationMinimum}..{world.Anchors.SeparationMaximum};"
                + $"records={recordsPath};"
                + "this process places the WORLD and publishes the tile and both anchors; her own process places her body "
                + "and reports it; production alone harvests, contends and takes.",
            LogLevel.Info);
    }

    /// <summary>
    /// Re-reads the record stream for the report the companion's own process writes back
    /// (<c>action=placement,state=placed</c> with this publication's generation).
    ///
    /// <para>
    /// TWO OUTCOMES ARE THE HOST'S TO NAME, and the third is not. A report naming a tile other than the one published is
    /// <c>paired_companion_farmhand_not_placed:&lt;x&gt;,&lt;y&gt;</c> with HER tile in the code - the world is built and
    /// she is somewhere else, which is a placement defect and not a missing measurement. A report she refused
    /// (<c>action=placement,state=rejected</c>) is carried through under her own code, so the reason her process could
    /// not stand there is not re-invented here. NO report at all is not decided here: that is S1's gate
    /// (<c>paired_companion_placement_unconfirmed</c> in the paired runner), which is the side that has a budget to spend
    /// waiting - a second timeout here would be a second authority for one absent fact.
    /// </para>
    /// </summary>
    /// <summary>
    /// The farm`s own debris, through the engine`s construction path.
    ///
    /// `Game1.game1.parseDebugInput("SetupBigFarm", null)` is what the single-player fixture runs to give a world weeds,
    /// stones, twigs, trees and crops; the paired world needs the same content or the day`s task has no target (measured
    /// 2026-11-27: an empty map, and an agent that had nothing to cut, break or plant). The location is set for the call
    /// because the engine`s command acts on `Game1.currentLocation`, and restored afterwards.
    ///
    /// A command that refuses is a NAMED reading, not a fixture failure: the placement and the anchors are this fixture`s
    /// product, and a world that could not grow debris is the next slice`s reading.
    /// </summary>
    private void SeedPairedCompanionFarmWork(StardewValley.Farm farm)
    {
        GameLocation? previous = Game1.currentLocation;
        bool seeded;
        try
        {
            Game1.currentLocation = farm;
            seeded = Game1.game1.parseDebugInput("SetupBigFarm", null);
        }
        catch (Exception exception) when (exception is InvalidOperationException or NullReferenceException)
        {
            this.Monitor.Log(
                $"GameBuddy paired companion farm work was not seeded: {exception.GetType().Name}:{exception.Message}",
                LogLevel.Warn);
            return;
        }
        finally
        {
            Game1.currentLocation = previous;
        }

        this.Monitor.Log(
            seeded
                ? $"GameBuddy paired companion farm work seeded through the engine`s own SetupBigFarm: objects={farm.objects.Count()};buildings={farm.buildings.Count}."
                : "GameBuddy paired companion farm work was not seeded: SetupBigFarm refused.",
            seeded ? LogLevel.Info : LogLevel.Warn);
        PairedCompanionWorkshopSetup.PlaceFarmMachines(farm);
    }

    internal void TryReplenishPairedCompanionSubjectCrop()
    {
        if (string.Equals(
                Environment.GetEnvironmentVariable(PairedCompanionStaticStageEnv),
                "1",
                StringComparison.Ordinal))
        {
            this.TryMaintainPairedCompanionStaticStage();
            return;
        }
        if (!Game1.IsMasterGame || !Context.IsWorldReady || this.nativePairedCompanionSubjectCropTile is not { } anchorTile)
            return;
        int today = Game1.Date.TotalDays;
        if (today == this.nativePairedCompanionSubjectCropDay)
            return;
        if (Game1.getOnlineFarmers().FirstOrDefault(farmer => farmer.UniqueMultiplayerID == this.nativePairedCompanionFarmhandId)
                is not { currentLocation: Farm currentFarm } companion)
            return;
        Farm farm = currentFarm;
        Vector2 center = new Vector2(companion.TilePoint.X, companion.TilePoint.Y);
        this.nativePairedCompanionSubjectCropDay = today;
        Vector2? nearTile = Enumerable.Range(-4, 9)
            .SelectMany(dx => Enumerable.Range(-4, 9).Select(dy => new Vector2(center.X + dx, center.Y + dy)))
            .Where(tile => tile != center
                && farm.isTileOnMap(tile)
                && !farm.objects.ContainsKey(tile)
                && !farm.terrainFeatures.ContainsKey(tile)
                && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                && ExecutionManager.IsTillableTile(farm, (int)tile.X, (int)tile.Y))
            .OrderBy(tile => Math.Abs(tile.X - center.X) + Math.Abs(tile.Y - center.Y))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        Vector2 plantTile = nearTile ?? anchorTile;
        bool ready = farm.terrainFeatures.TryGetValue(plantTile, out StardewValley.TerrainFeatures.TerrainFeature? feature)
            && feature is StardewValley.TerrainFeatures.HoeDirt { crop: not null } dirt
            && dirt.readyForHarvest();
        if (!ready)
            FixtureGround.PlantSingleReadyGrabCrop(farm, plantTile, "400");
        if (nearTile is not null
            && this.nativePairedCompanionBlueChestTile is { } oldChestTile
            && farm.objects.TryGetValue(oldChestTile, out StardewValley.Object? chestObject)
            && chestObject is StardewValley.Objects.Chest blueChest)
        {
            Vector2? chestTile = Enumerable.Range(-4, 9)
                .SelectMany(dx => Enumerable.Range(-4, 9).Select(dy => new Vector2(plantTile.X + dx, plantTile.Y + dy)))
                .Where(tile => tile != plantTile
                    && farm.isTileOnMap(tile)
                    && !farm.objects.ContainsKey(tile)
                    && !farm.terrainFeatures.ContainsKey(tile)
                    && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                    && !farm.IsTileOccupiedBy(tile, ~CollisionMask.Farmers, CollisionMask.None, useFarmerTile: false))
                .OrderBy(tile => Math.Abs(tile.X - plantTile.X) + Math.Abs(tile.Y - plantTile.Y))
                .ThenBy(tile => tile.X)
                .ThenBy(tile => tile.Y)
                .Cast<Vector2?>()
                .FirstOrDefault();
            if (chestTile is { } movedChestTile)
            {
                farm.objects.Remove(oldChestTile);
                blueChest.TileLocation = movedChestTile;
                farm.objects.Add(movedChestTile, blueChest);
                this.nativePairedCompanionBlueChestTile = movedChestTile;
            }
        }
        if (nearTile is not null
            && !farm.objects.Pairs.Any(pair => pair.Value?.QualifiedItemId == "(BC)12"
                && Math.Abs(pair.Key.X - plantTile.X) <= 4
                && Math.Abs(pair.Key.Y - plantTile.Y) <= 4))
        {
            Vector2? kegTile = Enumerable.Range(-4, 9)
                .SelectMany(dx => Enumerable.Range(-4, 9).Select(dy => new Vector2(plantTile.X + dx, plantTile.Y + dy)))
                .Where(tile => tile != plantTile
                    && farm.isTileOnMap(tile)
                    && !farm.objects.ContainsKey(tile)
                    && !farm.terrainFeatures.ContainsKey(tile)
                    && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                    && !farm.IsTileOccupiedBy(tile, ~CollisionMask.Farmers, CollisionMask.None, useFarmerTile: false))
                .OrderBy(tile => Math.Abs(tile.X - plantTile.X) + Math.Abs(tile.Y - plantTile.Y))
                .ThenBy(tile => tile.X)
                .ThenBy(tile => tile.Y)
                .Cast<Vector2?>()
                .FirstOrDefault();
            if (kegTile is { } kegPosition && ItemRegistry.Create("(BC)12", 1) is StardewValley.Object keg)
            {
                keg.TileLocation = kegPosition;
                farm.objects.Add(kegPosition, keg);
            }
        }
        this.nativePairedCompanionSubjectCropTile = plantTile;
    }

    private void TryMaintainPairedCompanionStaticStage()
    {
        if (!Game1.IsMasterGame || !Context.IsWorldReady)
            return;
        if (Game1.getLocationFromName("Farm") is not Farm farm)
            return;
        int today = Game1.Date.TotalDays;
        if (today == this.nativePairedCompanionSubjectCropDay)
            return;
        this.nativePairedCompanionSubjectCropDay = today;
        foreach (Vector2 tile in this.nativePairedCompanionStageCropTiles)
        {
            farm.terrainFeatures.Remove(tile);
            FixtureGround.PlantSingleReadyGrabCrop(farm, tile, "745");
        }
        foreach (Vector2 tile in this.nativePairedCompanionStageCropTiles)
            foreach (KeyValuePair<Vector2, StardewValley.Object> pair in farm.objects.Pairs.Where(pair =>
                    pair.Value is StardewValley.Object machine
                    && machine.QualifiedItemId == "(BC)12"
                    && Math.Abs(pair.Key.X - tile.X) <= 4
                    && Math.Abs(pair.Key.Y - tile.Y) <= 4).ToArray())
            {
                pair.Value.heldObject.Value = null;
                pair.Value.MinutesUntilReady = 0;
                pair.Value.readyForHarvest.Value = false;
            }
        if (this.nativePairedCompanionBlueChestTile is { } blueTile
            && farm.objects.TryGetValue(blueTile, out StardewValley.Object? blueObject)
            && blueObject is StardewValley.Objects.Chest blueChest
            && !blueChest.GetItemsForPlayer().Any(entry => entry is not null))
        {
            blueChest.Items.Add(ItemRegistry.Create<StardewValley.Object>("(O)378", 1));
        }
        this.Monitor.Log(
            $"GameBuddy paired companion static stage reset: crops={this.nativePairedCompanionStageCropTiles.Length};day={today}.",
            LogLevel.Trace);
    }

    private void TryVerifyNativePairedCompanionPlacement()
    {
        if (this.nativePairedCompanionPlacement is not { } placement || !Context.IsWorldReady)
            return;
        IReadOnlyList<FixtureRecordStream.PlacementRecord> records =
            FixtureRecordStream.ReadPlacementRecords(placement.RecordsPath);
        FixtureRecordStream.PlacementRecord? rejected = records.LastOrDefault(record =>
            string.Equals(record.Generation, placement.Generation, StringComparison.Ordinal)
            && string.Equals(record.State, "rejected", StringComparison.Ordinal));
        if (rejected is not null)
        {
            this.nativePairedCompanionPlacement = null;
            this.hostAutomationTerminal = true;
            this.Monitor.Log(
                $"GameBuddy HostAutomation paired companion placement was refused by her own process: {rejected.ReasonCode};"
                    + $"fulfilled_tile={(int)rejected.Tile.X},{(int)rejected.Tile.Y};"
                    + $"published_tile={(int)placement.Standing.X},{(int)placement.Standing.Y};generation={placement.Generation}.",
                LogLevel.Error);
            return;
        }
        FixtureRecordStream.PlacementRecord? placed = records.LastOrDefault(record =>
            string.Equals(record.Generation, placement.Generation, StringComparison.Ordinal)
            && string.Equals(record.State, "placed", StringComparison.Ordinal));
        if (placed is null)
            return;
        this.nativePairedCompanionPlacement = null;
        if (ChebyshevTileDistance(placed.Tile, placement.Standing) > 1f)
        {
            this.hostAutomationTerminal = true;
            this.Monitor.Log(
                $"GameBuddy HostAutomation paired companion refused the placement: paired_companion_farmhand_not_placed:{(int)placed.Tile.X},{(int)placed.Tile.Y};"
                    + $"published_tile={(int)placement.Standing.X},{(int)placement.Standing.Y};"
                    + $"crop={(int)placement.Crop.X},{(int)placement.Crop.Y};chest={(int)placement.Chest.X},{(int)placement.Chest.Y};"
                    + $"radius={placement.Radius};generation={placement.Generation}.",
                LogLevel.Error);
            return;
        }
        this.Monitor.Log(
            "GameBuddy HostAutomation paired companion placement confirmed by her own process: "
                + $"farmhand={placement.FarmhandId};tile={(int)placed.Tile.X},{(int)placed.Tile.Y};"
                + $"published_tile={(int)placement.Standing.X},{(int)placement.Standing.Y};generation={placement.Generation};"
                + "the report is hers, written by the process whose body moved.",
            LogLevel.Info);
        this.GivePairedCompanionTheDaysKit(placement.FarmhandId, placement.Scenario);
    }

    /// <summary>
    /// The day's kit belongs to the half that does the day's work.
    ///
    /// The world's Givens run on the Host, so `InitializeNativeLocalPlaySessionFixture(Game1.player, ...)` puts the hoe,
    /// can, scythe, rod, stone, copper and seeds into the MOCK PLAYER's bag - measured 2026-11-26: the single-player
    /// fixture's kit landed on the human half while the companion had only the farm's shared weeds and stone, so a
    /// day's task that needs a tool could only be talked about. She is not in the world when the world is seeded (she
    /// joins), so the kit is given the moment her own placement record confirms she is here.
    ///
    /// A bag that cannot take an item is a NAMED reading rather than a refusal: the world is already running, and
    /// "her bag was full" is what the slice should see, not a fixture that falls over it.
    /// </summary>
    internal void GrantPairedCompanionDayKitItems(Farmer actor, string scenario = "native_paired_companion_v1")
    {
        if (actor.MaxItems < 36)
            actor.increaseBackpackSize(36 - actor.MaxItems);

        List<string> given = new List<string>();
        List<string> refused = new List<string>();
        void Give(string name, StardewValley.Item item)
        {
            if (actor.addItemToInventory(item) is null)
                given.Add(name);
            else
                refused.Add(name);
        }

        PairedCompanionWorkshopSetup.GrantAllPairedCompanionKitItems(actor, Give, scenario);
        if (!PairedCompanionWorkshopSetup.ResolveScenarioSpec(scenario).PreserveExistingWorld)
            this.InstallNativeLocalPlaySessionWardrobeGiven(actor);
        this.Monitor.Log(
            "GameBuddy paired companion kit granted on farmer owner process: "
                + $"farmer={actor.UniqueMultiplayerID};slots={actor.MaxItems};given=[{string.Join(",", given)}];refused=[{string.Join(",", refused)}].",
            refused.Count == 0 ? LogLevel.Info : LogLevel.Warn);
    }

    private void GivePairedCompanionTheDaysKit(long farmhandId, string scenario = "native_paired_companion_v1")
    {
        Farmer? farmhand = Game1.getAllFarmers().FirstOrDefault(farmer => farmer.UniqueMultiplayerID == farmhandId);
        if (farmhand is null)
        {
            this.Monitor.Log(
                $"GameBuddy paired companion kit: her farmer {farmhandId} is not in Game1.getAllFarmers() yet; kit not given.",
                LogLevel.Warn);
            return;
        }

        // Stardew throws on remote farmer.Money setter; update via team wallet on master.
        PairedCompanionWorkshopSetup.EnsureMinimumGold(farmhand, PairedCompanionWorkshopSetup.ResolveScenarioSpec(scenario));

        this.Monitor.Log(
            "GameBuddy paired companion purse prepared on Host: "
                + $"farmhand={farmhandId};money={farmhand.Money}.",
            LogLevel.Info);
        this.TakeTheDaysKitAwayFromTheMockPlayer();
    }

    /// <summary>
    /// The mock player keeps nothing that a farmer works with, because it is not the farmer who works.
    ///
    /// <para>
    /// The single-player Givens this world reuses (`InitializeNativeLocalPlaySessionFixture`, the play-session scenario) hand the
    /// one body they know about the whole kit - hoe, can, scythe, rod, seeds - and in a paired run that body is MockPlayer, whose
    /// script only walks, waves and talks. Two farmers with the same tools is a world where the measurement cannot tell whose work
    /// it saw, and it is also simply wrong: the companion is the one whose day is being judged. Removing them here is the same
    /// statement the kit grant makes, from the other side.
    /// </para>
    /// </summary>
    private void TakeTheDaysKitAwayFromTheMockPlayer()
    {
        string[] toolIds = { "(T)Hoe", "(T)WateringCan", "(T)WateringCan_Steel", "(T)WateringCan_Gold", "(T)WateringCan_Iridium", "(W)47", "(T)BambooPole", "(T)FiberglassRod", "(T)IridiumRod", "(O)390", "(O)378", "(O)472", "(O)474" };
        HashSet<string> tools = new HashSet<string>(toolIds, StringComparer.Ordinal);
        List<string> taken = new List<string>();
        for (int slot = Game1.player.Items.Count - 1; slot >= 0; slot--)
        {
            Item? held = Game1.player.Items[slot];
            if (held is null || !tools.Contains(held.QualifiedItemId)) continue;
            taken.Add(held.QualifiedItemId);
            Game1.player.Items[slot] = null;
        }

        this.Monitor.Log(
            "GameBuddy paired companion kit: the mock player keeps no working tools; "
                + $"host={Game1.player.UniqueMultiplayerID};taken=[{string.Join(",", taken)}].",
            LogLevel.Info);
    }

    /// <summary>
    /// The Host's own refusal for this scenario, and its record: it ends the fixture (a world that could not be armed
    /// must not attach as if it had), and it says the SAME code on the stream S1 reads, so the slice reports the Host's
    /// reason instead of waiting out its budget and reporting a timeout.
    /// </summary>
    private void RefuseNativePairedCompanionPlacement(string reasonCode, string detail)
    {
        this.hostAutomationTerminal = true;
        string recordsPath = this.config.HostAutomation?.HostPlayerScript?.RecordsPath ?? string.Empty;
        if (Path.IsPathFullyQualified(recordsPath))
        {
            FixtureRecordStream.TryAppendRecord(
                recordsPath,
                FixtureRecordStream.PlacementRecordDocument(
                    "rejected",
                    reasonCode,
                    Game1.currentLocation?.NameOrUniqueName ?? string.Empty,
                    Vector2.Zero,
                    Vector2.Zero,
                    string.Empty));
        }
        this.Monitor.Log(
            $"GameBuddy HostAutomation paired companion fixture blocked: {reasonCode};{detail}; no placement was published.",
            LogLevel.Error);
    }
}
