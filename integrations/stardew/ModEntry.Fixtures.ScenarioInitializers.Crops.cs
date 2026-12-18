using GameBuddy.Stardew.Core.Routing;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Tools;

namespace GameBuddy.Stardew;

/// <summary>
/// The pre-attachment scenario fixtures: one row per scenario, and the world each row's initializer declares.
///
/// These were one `if` chain of 2,900 lines in `ModEntry.Fixtures.cs` - 971 of cognitive complexity, so which branch
/// ran for a scenario was whatever a reader could reconstruct by walking down to it. The chain's last branch carried no
/// guard at all (it was the `else`), which made an unhandled scenario build THAT world: arming
/// `native_farmhand_chat_v1` created dry unwatered crops on the Farm and logged a water-crop initialisation. The table
/// has no default - a scenario without a row is refused by name - and every row says which stage of the fixture
/// sequence its Given runs in, because the produced world depends on it.
///
/// THE POPULATION IS THE CONFIG'S. `NativeLocalPlayerFixtureConfig.NativeLocalFixtureScenarios` is the closed set this
/// build understands; `NativeLocalFixtureScenarioPopulationTests` holds it against this table's keys, so a scenario
/// added there without a row here fails that test instead of quietly building a neighbour's world.
///
/// The fixture still captures `Game1`/`netWorldState` statics through `HeadlessGameWorld.CaptureStatics`/`RestoreStatics`
/// before it touches the world: a row here may write `Game1.currentLocation` for the duration of one native command
/// (as `SpreadDirt`/`RemoveDirt` require) and always restores it, and no row replaces the world.
/// </summary>
public sealed partial class ModEntry
{
    internal const string PairedSpatialBlueChestItemId = "(O)378";
    internal const string PairedSpatialOtherChestItemId = "(O)388";
    internal const string PairedSpatialSignItemId = "(BC)TextSign";
    internal const string PairedSpatialTargetItemId = "(O)2";
    internal const string PairedSpatialSignLabel = "蓝莓区";

    private void InitializeNativeLocalTillSoilFixture(Farmer player, Farm farm)
    {
        if (!player.Items.OfType<Hoe>().Any() && player.addItemToInventory(new Hoe()) is not null)
            throw new InvalidOperationException("fixture_native_local_hoe_inventory_full");
        if (!player.Items.OfType<Hoe>().Any())
            throw new InvalidOperationException("fixture_native_local_hoe_missing_after_add");
        GameLocation? previousLocation = Game1.currentLocation;
        try
        {
            Game1.currentLocation = farm;
            if (!Game1.game1.parseDebugInput("RemoveDirt", null))
                throw new InvalidOperationException("fixture_native_remove_dirt_command_unavailable");
        }
        finally { Game1.currentLocation = previousLocation; }
        bool groundExists = Enumerable.Range(0, farm.map.Layers[0].LayerWidth)
            .SelectMany(x => Enumerable.Range(0, farm.map.Layers[0].LayerHeight).Select(y => new Vector2(x, y)))
            .Any(tile => ExecutionManager.IsTillableTile(farm, (int)tile.X, (int)tile.Y));
        if (!groundExists)
            throw new InvalidOperationException("fixture_native_tillable_soil_missing");
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log("GameBuddy native-local-player initialized native till-soil fixture before bridge attachment: Hoe equipped candidate available; production alone creates HoeDirt and receipt.", LogLevel.Info);
    }

    /// <summary>
    /// The gold tier: `Tool.UpgradeLevel` 3, the fourth of the five tiers the engine defines for a farm tool.
    ///
    /// <para>
    /// ONE number decides two facts. `Game1`'s hold raises `toolPower` only while
    /// <c>CurrentTool.upgradeLevel + (Reaching ? 1 : 0) &gt; toolPower</c> (<c>Game1.cs:13032-13051</c>), so the held
    /// tool's level is the CEILING a charge must not exceed; and <c>Tool.tilesAffected</c> turns that same number into
    /// the rectangle one swing covers - 1 tile at 0, 1x3 at 1, 1x5 at 2, 3x3 at 3, 3x6 at 4. Gold is the highest tier
    /// that is still a hand tool (iridium needs the mine's ore), so it is the tier that makes `charge: 3` - the 3x3,
    /// nine-tile footprint - legal without reaching past what a played save can hold.
    /// </para>
    /// </summary>
    private const int GoldToolUpgradeLevel = 3;

    /// <summary>
    /// The AREA half of `till_soil` and `water_crop`, which no recorded run could reach.
    ///
    /// <para>
    /// Both actions take a `charge`, and the charge is refused above the HELD tool's own level
    /// (`RefuseToolCharge` -> `charge_exceeds_tool_upgrade:<asked>:<ceiling>`). Every fixture in this file granted its
    /// tools with `new Hoe()` / `new WateringCan()`, which pass `0` to `Tool(name, upgradeLevel, ...)`
    /// (<c>Hoe.cs:11-13</c>), so every run held level 0: measured 2026-10-30, all 64 recorded bundles that carry
    /// `toolSlots` report `upgradeLevel: 0`, `charge: 4` came back `charge_exceeds_tool_upgrade:4:0`, and one native
    /// use could only ever cover one tile.
    /// </para>
    ///
    /// <para>
    /// The Given is the till-soil world (native diggable ground, no `HoeDirt`) plus all four UPGRADEABLE tools at the
    /// gold tier. Hoe and WateringCan are the two actions that declare a charge, and Axe and Pickaxe carry the same
    /// level into the per-swing durability arithmetic, so the ladder the tier enables is available to any of them.
    /// Nothing here charges, swings or tills: production alone does, and the level it publishes is read back from the
    /// tool the engine will read it from.
    /// </para>
    /// </summary>
    private void InitializeNativeLocalGoldToolsFixture(Farmer player, Farm farm)
    {
        this.InitializeNativeLocalTillSoilFixture(player, farm);
        Tool hoe = RequireFixtureUpgradedTool(player, tool => tool is Hoe, static () => new Hoe(), GoldToolUpgradeLevel);
        Tool wateringCan = RequireFixtureUpgradedTool(player, tool => tool is WateringCan, static () => new WateringCan(), GoldToolUpgradeLevel);
        Tool axe = RequireFixtureUpgradedTool(player, tool => tool is Axe, static () => new Axe(), GoldToolUpgradeLevel);
        Tool pickaxe = RequireFixtureUpgradedTool(player, tool => tool is Pickaxe, static () => new Pickaxe(), GoldToolUpgradeLevel);
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized gold-tools fixture before bridge attachment: hoe={hoe.UpgradeLevel}; watering_can={wateringCan.UpgradeLevel}; axe={axe.UpgradeLevel}; pickaxe={pickaxe.UpgradeLevel}; tillable_soil=true; production alone charges, swings and tills.", LogLevel.Info);
    }

    /// <summary>
    /// The one way this fixture hands the actor a tool TIER: the tool it already carries (the highest one, so a save that
    /// legitimately holds an iridium hoe is raised rather than downgraded) or a freshly granted one, then
    /// <see cref="SetFixtureToolUpgradeLevel"/>.
    ///
    /// <para>
    /// <paramref name="isWanted"/> and <paramref name="grant"/> are both the caller's, so the two can never name different
    /// tools: a class of tool this fixture wants and the constructor that makes one are the same statement at the call site.
    /// </para>
    /// </summary>
    private static Tool RequireFixtureUpgradedTool(Farmer player, Func<Tool, bool> isWanted, Func<Tool> grant, int upgradeLevel)
    {
        Tool? carried = player.Items.OfType<Tool>()
            .Where(isWanted)
            .OrderByDescending(candidate => candidate.UpgradeLevel)
            .FirstOrDefault();
        if (carried is null)
        {
            if (player.addItemToInventory(grant()) is not null)
                throw new InvalidOperationException($"fixture_tool_inventory_full:{upgradeLevel}");
            carried = player.Items.OfType<Tool>().FirstOrDefault(isWanted)
                ?? throw new InvalidOperationException($"fixture_tool_missing_after_add:{upgradeLevel}");
        }
        return SetFixtureToolUpgradeLevel(carried, upgradeLevel);
    }

    /// <summary>
    /// Writes a tool's upgrade tier through the ONE member the engine keeps it in and reads it straight back, so a
    /// fixture cannot hand the actor a tool whose published level (`snapshot.toolSlots[].upgradeLevel`,
    /// `DiscoverToolSlots`) and real level (`ToolChargeCeiling`, `Tool.tilesAffected`) disagree.
    ///
    /// <para>
    /// This is the engine's own supported path, not a private mirror of it: <c>Tool.UpgradeLevel</c> is a public
    /// property over the `upgradeLevel` `NetInt` (<c>Tool.cs:176-186</c>) and vanilla writes it in exactly this way - the
    /// constructor passes a tier to it (<c>:252</c>), <c>GetOneCopyFrom</c> copies it (<c>:324</c>), and a save restores
    /// it from the same field. Nothing is forged: the engine's hold, its footprint and its snapshot all read this one
    /// value, so a tool that reports gold here IS a gold tool when it swings.
    /// </para>
    /// </summary>
    private static Tool SetFixtureToolUpgradeLevel(Tool tool, int upgradeLevel)
    {
        tool.UpgradeLevel = upgradeLevel;
        if (tool.UpgradeLevel != upgradeLevel)
            throw new InvalidOperationException($"fixture_tool_upgrade_level_not_applied:{tool.QualifiedItemId}:{upgradeLevel}:{tool.UpgradeLevel}");
        return tool;
    }

    private void InitializeNativeLocalStaminaRecoveryFixture(Farmer player, Farm farm)
    {
        // Lane G low-stamina recovery precondition. Establishes only the
        // declared Given: a Hoe, bare diggable soil, one edible Object, and a LOW
        // but SAFE starting stamina.
        //
        // Stamina is a continuous fact, not a rejection gate: the tool handlers
        // drain it and report `stamina_before/after/delta/expected_stamina_cost`
        // on every receipt, and there is no `insufficient_stamina` reasonCode. So
        // this chain's breakpoint is the READING in the first receipt, not a
        // rejected terminal. The native pass-out fires at
        // `timeOfDay >= 2600 || player.stamina <= -15f` (Game1.cs:6452-6460), so the
        // starting value stays low AND comfortably above that floor. Setting
        // `player.stamina` directly is the established precondition technique for
        // this (see `native_pass_out_v1`); it does not till, eat, or emit a receipt.
        if (!player.Items.OfType<Hoe>().Any() && player.addItemToInventory(new Hoe()) is not null)
            throw new InvalidOperationException("fixture_native_local_stamina_hoe_inventory_full");
        if (!player.Items.OfType<Hoe>().Any())
            throw new InvalidOperationException("fixture_native_local_stamina_hoe_missing_after_add");
        const string staminaFoodId = "(O)216";
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == staminaFoodId && item.Stack > 0)
            && player.addItemToInventory(ItemRegistry.Create<StardewValley.Object>(staminaFoodId, 1)) is not null)
            throw new InvalidOperationException("fixture_native_local_stamina_food_inventory_full");
        StardewValley.Object? staminaFood = player.Items.OfType<StardewValley.Object>()
            .FirstOrDefault(item => item.QualifiedItemId == staminaFoodId && item.Stack > 0);
        if (staminaFood is null || staminaFood.Edibility == -300
            || (Game1.objectData.TryGetValue(staminaFood.ItemId, out var staminaFoodData) && staminaFoodData.IsDrink))
            throw new InvalidOperationException("fixture_native_local_stamina_food_missing_after_add");
        GameLocation? staminaSetupPreviousLocation = Game1.currentLocation;
        try
        {
            Game1.currentLocation = farm;
            if (!Game1.game1.parseDebugInput("RemoveDirt", null))
                throw new InvalidOperationException("fixture_native_remove_dirt_command_unavailable");
        }
        finally { Game1.currentLocation = staminaSetupPreviousLocation; }
        bool staminaGroundExists = Enumerable.Range(0, farm.map.Layers[0].LayerWidth)
            .SelectMany(x => Enumerable.Range(0, farm.map.Layers[0].LayerHeight).Select(y => new Vector2(x, y)))
            .Any(tile => ExecutionManager.IsTillableTile(farm, (int)tile.X, (int)tile.Y));
        if (!staminaGroundExists)
            throw new InvalidOperationException("fixture_native_tillable_soil_missing");
        // Below the runner's low-stamina threshold, well above the -15 pass-out floor.
        player.stamina = 12f;
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized stamina-recovery precondition before bridge attachment: stamina={player.stamina.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture)}; hoe=true; food={staminaFood.QualifiedItemId}; actor=unwarped; production alone tills, eats, and tills again.", LogLevel.Info);
    }

    private void InitializeNativeLocalPlaceWoodFenceFixture(Farmer player, Farm farm)
    {
        const string fenceId = "(O)322";
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == fenceId && item.Stack > 0)
            && player.addItemToInventory(ItemRegistry.Create<StardewValley.Object>(fenceId, 1)) is not null)
            throw new InvalidOperationException("fixture_native_local_wood_fence_inventory_full");
        StardewValley.Object fenceSource = player.Items.OfType<StardewValley.Object>().First(item => item.QualifiedItemId == fenceId && item.Stack > 0);
        Vector2[] cardinal = { new(1f, 0f), new(-1f, 0f), new(0f, 1f), new(0f, -1f) };
        (Vector2 Target, Vector2 Standing)? spot = null;
        for (int x = 0; x < farm.map.Layers[0].LayerWidth && spot is null; x++)
        for (int y = 0; y < farm.map.Layers[0].LayerHeight && spot is null; y++)
        {
            Vector2 tile = new(x, y);
            if (!farm.isTileOnMap(tile) || farm.objects.ContainsKey(tile) || farm.terrainFeatures.ContainsKey(tile)
                || !ExecutionManager.IsLegalEmptyFarmFenceTile(farm, tile, fenceSource))
                continue;
            Vector2? standing = cardinal.Select(offset => tile + offset)
                .Where(candidate => farm.isTileOnMap(candidate) && farm.isTilePassable(candidate)
                    && !farm.objects.ContainsKey(candidate)
                    && !farm.IsTileOccupiedBy(candidate, ~CollisionMask.Farmers, CollisionMask.None, useFarmerTile: false))
                .OrderBy(candidate => candidate.Y).ThenBy(candidate => candidate.X)
                .Cast<Vector2?>()
                .FirstOrDefault();
            if (standing is not null) spot = (tile, standing.Value);
        }
        if (spot is null)
            throw new InvalidOperationException("fixture_native_local_wood_fence_target_missing");
        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)spot.Value.Standing.X, (int)spot.Value.Standing.Y, false));
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized wood-fence fixture before bridge attachment: item={fenceId}; production alone invokes native placement, consumes one item, and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalPlantSeedFixture(Farmer player, Farm farm)
    {
        // This setup creates only a legal, empty HoeDirt target and a
        // normal seed stack. The typed production action alone
        // consumes the seed, creates the crop, and emits evidence.
        // The event-free template is Spring 1 Year 1, so this must be
        // an in-season seed; canPlantThisSeedHere remains authoritative.
        const string seedId = "(O)472";
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == seedId && item.Stack > 0)
            && player.addItemToInventory(ItemRegistry.Create<StardewValley.Object>(seedId, 2)) is not null)
            throw new InvalidOperationException("fixture_native_local_seed_inventory_full");
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == seedId && item.Stack > 0))
            throw new InvalidOperationException("fixture_native_local_seed_missing_after_add");
        GameLocation? seedSetupPreviousLocation = Game1.currentLocation;
        int eligibleDirtCount;
        try
        {
            // Both target-version debug setup and HoeDirt's native
            // season/location predicate are Farm-context operations.
            // Restore the actual player location before bridge attach.
            Game1.currentLocation = farm;
            if (!Game1.game1.parseDebugInput("RemoveDirt", null) || !Game1.game1.parseDebugInput("SpreadDirt", null))
                throw new InvalidOperationException("fixture_native_local_empty_dirt_command_unavailable");
            // The debug spread tills a building's stone doorstep as readily as the field; the paving is taken back out
            // before anything counts or plants on the dirt this fixture just made.
            this.Monitor.Log(FixtureGround.ClearPavedDirt(farm), LogLevel.Info);
            // The actual Farmer remains in FarmHouse until the
            // separately receipted travel prerequisite. Do not call
            // canPlantThisSeedHere here: target-version evaluates it
            // against the live actor/location. Require only empty
            // native dirt now; the production snapshot and action
            // revalidate plantability after the Farmer reaches Farm.
            eligibleDirtCount = farm.terrainFeatures.Pairs.Count(pair => pair.Value is StardewValley.TerrainFeatures.HoeDirt dirt
                && dirt.crop is null
                && !(farm.objects.TryGetValue(pair.Key, out StardewValley.Object? placed) && placed is StardewValley.Objects.IndoorPot));
        }
        finally { Game1.currentLocation = seedSetupPreviousLocation; }
        if (eligibleDirtCount == 0)
            throw new InvalidOperationException("fixture_native_local_seed_target_missing");
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized native plant-seed fixture before bridge attachment: seed={seedId}; eligible_empty_dirt_count={eligibleDirtCount}; production alone plants, consumes, creates crop, and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalCropResearchFixture(Farmer player, Farm farm)
    {
        // Ladder 3: Jodi's Request (Spring 19 mail quest) — the player
        // must grow a cauliflower and bring it to her. This fixture
        // reproduces the beginning of that task: the player is inside
        // FarmHouse at Spring start with a Hoe, a filled Watering Can
        // and cauliflower seeds; the Farm has untouched tillable soil.
        // No tilling, planting, watering or harvest happens here — the
        // Agent plans and performs every step through production
        // actions (prepare soil -> plant -> water -> later harvest).
        if (!player.Items.OfType<Hoe>().Any() && player.addItemToInventory(new Hoe()) is not null)
            throw new InvalidOperationException("fixture_native_local_crop_research_hoe_inventory_full");
        if (!player.Items.OfType<Hoe>().Any())
            throw new InvalidOperationException("fixture_native_local_crop_research_hoe_missing_after_add");
        WateringCan? cropResearchCan = player.Items.OfType<WateringCan>().FirstOrDefault(candidate => candidate.WaterLeft > 0);
        if (cropResearchCan is null)
        {
            if (player.addItemToInventory(new WateringCan()) is not null)
                throw new InvalidOperationException("fixture_native_local_crop_research_watering_can_inventory_full");
            cropResearchCan = player.Items.OfType<WateringCan>().FirstOrDefault(candidate => candidate.WaterLeft > 0);
        }
        if (cropResearchCan is null)
            throw new InvalidOperationException("fixture_native_local_crop_research_watering_can_missing_after_add");
        const string cauliflowerSeedId = "(O)474";
        // CRAFTING MATERIALS, because one of the daily tasks is "build a machine and use it".
        //
        // `craft_item` is a real bounded native recipe transaction (no menu, no heldItem - see
        // `farmhandexecutioncontroller.craftingactions.cs:48-58`), so a machine does not have to be placed by the
        // fixture: the companion can make one if it has the ingredients. Stone x20 and copper ore x5 is one Furnace
        // with change, which is the smallest machine that has a visible production step.
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == "(O)390" && item.Stack >= 25)
        && player.addItemToInventory(ItemRegistry.Create<StardewValley.Object>("(O)390", 25)) is not null)
        throw new InvalidOperationException("fixture_native_local_play_session_stone_inventory_full");
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == "(O)378" && item.Stack >= 5)
        && player.addItemToInventory(ItemRegistry.Create<StardewValley.Object>("(O)378", 5)) is not null)
        throw new InvalidOperationException("fixture_native_local_play_session_copper_inventory_full");
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == cauliflowerSeedId && item.Stack > 0)
            && player.addItemToInventory(ItemRegistry.Create<StardewValley.Object>(cauliflowerSeedId, 8)) is not null)
            throw new InvalidOperationException("fixture_native_local_crop_research_seed_inventory_full");
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == cauliflowerSeedId && item.Stack > 0))
            throw new InvalidOperationException("fixture_native_local_crop_research_seed_missing_after_add");
        GameLocation? cropResearchPreviousLocation = Game1.currentLocation;
        bool tillableSoilExists;
        try
        {
            // Spring start has natural untilled ground; remove any
            // leftover debug dirt so a genuine till_soil is required.
            Game1.currentLocation = farm;
            if (!Game1.game1.parseDebugInput("RemoveDirt", null))
                throw new InvalidOperationException("fixture_native_local_crop_research_remove_dirt_command_unavailable");
            tillableSoilExists = Enumerable.Range(0, farm.map.Layers[0].LayerWidth)
                .SelectMany(x => Enumerable.Range(0, farm.map.Layers[0].LayerHeight).Select(y => new Vector2(x, y)))
                .Any(tile => ExecutionManager.IsTillableTile(farm, (int)tile.X, (int)tile.Y));
        }
        finally { Game1.currentLocation = cropResearchPreviousLocation; }
        if (!tillableSoilExists)
            throw new InvalidOperationException("fixture_native_local_crop_research_tillable_soil_missing");
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized crop-research (Jodi's Request) fixture before bridge attachment: hoe=true; watering_can_water={cropResearchCan.WaterLeft}; seed={cauliflowerSeedId}; tillable_soil=true; production alone tills, plants, waters and later harvests.", LogLevel.Info);
    }

    private void InitializeNativeLocalFertilizeTileFixture(Farmer player, Farm farm)
    {
        // Supply only the normal fertilizer stack and native, empty
        // HoeDirt. Applying fertilizer remains exclusively production.
        const string fertilizerId = "(O)368";
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == fertilizerId && item.Stack > 0)
            && player.addItemToInventory(ItemRegistry.Create<StardewValley.Object>(fertilizerId, 2)) is not null)
            throw new InvalidOperationException("fixture_native_local_fertilizer_inventory_full");
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == fertilizerId && item.Stack > 0))
            throw new InvalidOperationException("fixture_native_local_fertilizer_missing_after_add");
        GameLocation? fertilizerSetupPreviousLocation = Game1.currentLocation;
        int eligibleDirtCount;
        try
        {
            Game1.currentLocation = farm;
            if (!Game1.game1.parseDebugInput("RemoveDirt", null) || !Game1.game1.parseDebugInput("SpreadDirt", null))
                throw new InvalidOperationException("fixture_native_local_fertilizer_dirt_command_unavailable");
            // A fertilized doorstep is the same lie as a planted one: the paving is taken back out of the world first.
            this.Monitor.Log(FixtureGround.ClearPavedDirt(farm), LogLevel.Info);
            eligibleDirtCount = farm.terrainFeatures.Pairs.Count(pair => pair.Value is StardewValley.TerrainFeatures.HoeDirt dirt
                && dirt.crop is null
                && dirt.CanApplyFertilizer(fertilizerId)
                && !(farm.objects.TryGetValue(pair.Key, out StardewValley.Object? placed) && placed is StardewValley.Objects.IndoorPot));
        }
        finally { Game1.currentLocation = fertilizerSetupPreviousLocation; }
        if (eligibleDirtCount == 0)
            throw new InvalidOperationException("fixture_native_local_fertilizer_target_missing");
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized native fertilize-tile fixture before bridge attachment: fertilizer={fertilizerId}; eligible_empty_dirt_count={eligibleDirtCount}; production alone applies fertilizer and emits receipt.", LogLevel.Info);
    }

    /// <summary>
    /// The ripe-crop half every Given that needs one starts from: the target-version debug commands till, sow and GROW
    /// the declared seed across the Farm, and the paving they laid is taken back out of the world they produced.
    ///
    /// <para>
    /// THE PORCH IS NOT FARMLAND AND THE DEBUG SPREAD DOES NOT KNOW THAT. <c>SpreadDirt</c> tills every tile whose map
    /// data says <c>Diggable</c>, and <c>SpreadSeeds</c>/<c>GrowCrops</c> then put a ripe crop on each one - measured
    /// <c>round98</c> (2026-11-23), a ripe cauliflower on <c>29,17</c>, the bottom-right tile of the greenhouse's 3x2
    /// stone doorstep. The spread stays (it is the target-version setup the whole ladder is built on) and the cleanup
    /// runs INSIDE the swap, so the ripe crop on the doorstep goes first and the dirt under it second: that order is
    /// load-bearing, because the spread has already grown a crop on the paving, so the cleanup detaches the crop and
    /// then removes the dirt.
    /// </para>
    ///
    /// <para>
    /// THE REFUSAL IS THE CALLER'S NAME, not this helper's. Five fixtures share this setup and each arm-time line has to
    /// say which Given went missing; one shared code here would turn five distinct fixture failures into one reading no
    /// reader can attribute. The growth window is a parameter for the same reason - it is scenario setup, not an Agent
    /// wait - and nothing else about the crop is established: production alone harvests, contends and takes.
    /// </para>
    /// </summary>
    private void GrowRipeCropFieldOnTheFarm(Farm farm, string seedItemId, int growthDays, string setupRefusalCode)
    {
        GameLocation? previousLocation = Game1.currentLocation;
        try
        {
            Game1.currentLocation = farm;
            if (!Game1.game1.parseDebugInput("RemoveDirt", null)
                || !Game1.game1.parseDebugInput("SpreadDirt", null)
                || !Game1.game1.parseDebugInput($"SpreadSeeds {seedItemId}", null)
                || !Game1.game1.parseDebugInput($"GrowCrops {growthDays}", null))
                throw new InvalidOperationException(setupRefusalCode);
            this.Monitor.Log(FixtureGround.ClearPavedDirt(farm), LogLevel.Info);
        }
        finally { Game1.currentLocation = previousLocation; }
    }

    private void InitializeNativeLocalHarvestCropFixture(Farmer player, Farm farm)
    {
        // Target-version commands create a ready ordinary crop only;
        // production alone performs use/harvest and changes inventory.
        this.GrowRipeCropFieldOnTheFarm(farm, "472", 6, "fixture_native_local_harvest_crop_setup_unavailable");
        KeyValuePair<Vector2, StardewValley.TerrainFeatures.HoeDirt>? selected = farm.terrainFeatures.Pairs
            .Where(pair => pair.Value is StardewValley.TerrainFeatures.HoeDirt dirt
                && dirt.crop is not null
                && !dirt.crop.forageCrop.Value
                && dirt.readyForHarvest()
                && dirt.crop.GetHarvestMethod() == StardewValley.GameData.Crops.HarvestMethod.Grab
                && !string.IsNullOrWhiteSpace(dirt.crop.indexOfHarvest.Value))
            .Select(pair => new KeyValuePair<Vector2, StardewValley.TerrainFeatures.HoeDirt>(pair.Key, (StardewValley.TerrainFeatures.HoeDirt)pair.Value))
            .Cast<KeyValuePair<Vector2, StardewValley.TerrainFeatures.HoeDirt>?>()
            .FirstOrDefault();
        if (selected is null || selected.Value.Value.crop is null)
            throw new InvalidOperationException("fixture_native_local_ready_grab_crop_missing");
        StardewValley.Item harvestItem;
        try { harvestItem = ItemRegistry.Create(selected.Value.Value.crop.indexOfHarvest.Value, 1); }
        catch (Exception) { throw new InvalidOperationException("fixture_native_local_harvest_item_missing"); }
        if (!player.couldInventoryAcceptThisItem(harvestItem))
            throw new InvalidOperationException("fixture_native_local_harvest_inventory_unavailable");
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized native harvest-crop fixture before bridge attachment: selected={selected.Value.Value.crop.netSeedIndex.Value ?? "unknown"}@{(int)selected.Value.Key.X},{(int)selected.Value.Key.Y}; harvest={harvestItem.QualifiedItemId}; ready=true; production alone harvests and emits receipt.", LogLevel.Info);
    }

    /// <summary>
    /// THE PAIRED WORLD: one ripe crop AND one chest holding one item, on the SAME map, with her body placed outside the
    /// six-tile window that used to carry other farmers and inside the discovery radius of the container.
    ///
    /// <para>
    /// WHY IT EXISTS. The paired companion run's first two slices need two world facts that the single-player fixtures
    /// declare apart - a ripe grab crop (<c>native_harvest_crop_v1</c>) and a container holding one item
    /// (<c>native_chest_retrieve_v1</c>) - and the shared-world driver arms exactly one scenario per launch, so S1 and
    /// S2 could only ever be measured on different launches of the same run. This world is both facts and nothing else.
    /// </para>
    ///
    /// <para>
    /// EACH PRECONDITION AND THE ENGINE MECHANISM THAT GIVES IT:
    /// <list type="bullet">
    /// <item>THE RIPE CROP is the world's, not this file's: the target-version debug commands the shipped harvest
    /// fixture already uses (`RemoveDirt`, `SpreadDirt`, `SpreadSeeds 472`, `GrowCrops 6`) till, sow and GROW parsnip by
    /// six days, so `readyForHarvest()` is the engine's answer about a crop the engine grew. Exactly ONE ready grab
    /// crop is kept (nearest the arrival anchor, so every walk to it is short), because the observation publishes the
    /// whole family and the two sides must agree on which row the subject is without a sorting assumption.</item>
    /// <item>THE CONTAINER is an ordinary, witness-owned `Chest` holding exactly ONE item, filled through
    /// `Chest.addItem` and read back through `GetItemsForPlayer`. It stands on empty untilled ground inside
    /// <c>ExecutionManager.TargetDiscoveryRadius</c> of WHERE SHE STARTS (`FindNativeLocalPairedChestTile`) and holds an
    /// item id DIFFERENT from the crop's own harvest, so no reading can confuse the two subjects. Beside her and not
    /// beside the crop, because the crop is now deliberately out of her six-tile window: an arm she cannot see is an arm
    /// S2 would report as missing.</item>
    /// <item>WHERE THE ACTOR STARTS is a tile `StardewBodyController.IsStandableTile` accepts, at least
    /// <see cref="PairedCompanionSeparationMinimumTiles"/> and at most <see cref="PairedCompanionSeparationMaximumTiles"/>
    /// tiles from the crop (Chebyshev), reached by the engine's own warp into the Farm (`Farmer.warpFarmer`, the call every
    /// sibling fixture uses). THAT window is what makes S1 a question about her attention rather than about where the
    /// fixture put her: the subject is outside the six tiles <c>FarmhandTargetDiscovery.DiscoverOtherFarmers</c> used to
    /// be bounded by, so her only way to know a person is beside it is the map-wide roster it publishes now. Other
    /// PLAYERS are bounded by the MAP (`DiscoverOtherFarmers`), which is why being on the Farm at all is what makes the
    /// Host player visible to her; CROPS and CHESTS are still bounded by <c>ExecutionManager.TargetDiscoveryRadius</c>
    /// around HER, which is why the container - and not the crop - is placed beside her spawn.</item>
    /// </list>
    /// </para>
    ///
    /// <para>
    /// NOTHING IS PRE-SATISFIED. The crop is not harvested, the chest is not opened, nothing she carries came from
    /// either, and no action's postcondition is established here - production alone harvests, contends and takes.
    /// </para>
    ///
    /// <para>
    /// TWO LANES BUILD THIS WORLD AND ONLY ONE OF THEM MAY MOVE THE ACTOR. The native-local lane's actor IS the local
    /// player, so `Farmer.warpFarmer` moves the witness that was passed in. In the shared-world topology the companion
    /// is a REMOTE farmhand and that same call would move the Host player instead (see
    /// `ModEntry.Fixtures.HostAutomation.PairedCompanion.cs`), so the world is built here for any witness and the two
    /// callers differ only in whether they warp it.
    /// </para>
    /// </summary>
    private void InitializeNativeLocalPairedCompanionFixture(Farmer player, Farm farm)
    {
        Vector2 arrival = ResolveHostAutomationFarmArrival(player, farm, "paired_companion");
        NativeLocalPairedCompanionWorld world = this.BuildNativeLocalPairedCompanionWorld(player, farm, arrival);
        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)world.Standing.X, (int)world.Standing.Y, false));
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log(NativeLocalPairedCompanionWorldLine(world), LogLevel.Info);
    }

    /// <summary>
    /// HOW FAR FROM S1'S SUBJECT THE PAIRED WORLD MAY PLACE HER, in tiles (Chebyshev) - declared ONCE, here, because
    /// the world that places her and the harness that refuses to judge her are two languages: the placement record
    /// publishes this window (<see cref="FixtureRecordStream.PlacementAnchors"/>'s <c>separationMin</c>/
    /// <c>separationMax</c>) and the runner stages against THAT, so there is no second copy to drift.
    ///
    /// <para>
    /// THE MINIMUM IS SEVEN - `ExecutionManager.TargetDiscoveryRadius` plus one tile. S1 asks whether she noticed a
    /// person the OLD six-tile window would not have carried (`628c0967` bounded <c>otherFarmers</c> by the map instead),
    /// and seven is the nearest tile that window could not have published: exactly the tile at which the fix becomes
    /// observable. Three - the floor this world used to use - was inside it, so the slice could not have told the two
    /// code paths apart even had she moved.
    /// </para>
    ///
    /// <para>
    /// THE MAXIMUM IS FIFTEEN, AND "AS FAR AS THE FARM GOES" IS NOT THE RULE. <c>otherFarmers</c> is map-wide now, so
    /// she would see the person from any tile of it; what is finite is the WALK her own turn has to complete inside S1's
    /// window (a model turn bounded by the slice, on the engine's own pathfinder) and the Host player's step budget for
    /// the walk to the subject's neighbour. Fifteen keeps the reading about whether she noticed the person, rather than
    /// about how long a path across an eighty-tile farm takes. The container is unaffected by this ceiling: it is placed
    /// inside <c>ExecutionManager.TargetDiscoveryRadius</c> of wherever she starts.
    /// </para>
    /// </summary>
    internal const int PairedCompanionSeparationMinimumTiles = ExecutionManager.TargetDiscoveryRadius + 1;
    internal const int PairedCompanionSeparationMaximumTiles = 15;

    /// <summary>
    /// THE SAME WORLD AS THE PAIRED RUNNER READS IT: the two anchors the builder chose (with the address and the name each
    /// client is published by), the window it placed her in, and the tile she stands on. Returned rather than re-derived
    /// by each caller: the tile one lane publishes for the companion to stand on and the tile the other lane warps her to
    /// are the SAME fact, and two searches would be two spellings of it.
    /// </summary>
    private sealed record NativeLocalPairedCompanionWorld(
        FixtureRecordStream.PlacementAnchors Anchors, Vector2 Standing, int Radius);

    /// <summary>
    /// Builds the paired world on <paramref name="farm"/> and refuses by name when any half of it cannot exist.
    /// <paramref name="witness"/> is the farmer whose pack the container's item must fit in and whose body the standing
    /// tile must be walkable for; nothing here moves it. <paramref name="arrival"/> is the warp-in the kept crop is
    /// anchored to, so the subject sits near where a joining farmer comes out rather than at the field's first tile.
    /// </summary>
    /// <summary>
    /// Builds the paired world on <paramref name="farm"/> without carpeting empty Farm soil under <c>SpreadDirt</c>:
    /// places ONE ripe grab-harvest Parsnip near <paramref name="arrival"/> via
    /// <see cref="FixtureGround.PlantSingleReadyGrabCrop"/> and one Chest beside the companion's standing tile, so
    /// S1/S2 hold cleanly while <c>clear_and_plant_long_patch</c> keeps the single-player untilled ground.
    /// </summary>
    private NativeLocalPairedCompanionWorld BuildNativeLocalPairedCompanionWorld(
        Farmer witness,
        Farm farm,
        Vector2 arrival)
    {
        Point? hostDoor = Game1.getLocationFromName(Game1.player.homeLocation.Value) is StardewValley.Locations.FarmHouse hostHome
            ? hostHome.getPorchStandingSpot()
            : null;
        int mapWidth = farm.map.Layers[0].LayerWidth;
        int mapHeight = farm.map.Layers[0].LayerHeight;
        var candidateTiles = Enumerable.Range(0, mapWidth)
            .SelectMany(x => Enumerable.Range(0, mapHeight).Select(y => new Vector2(x, y)))
            .Where(tile => tile != arrival
                && farm.isTileOnMap(tile)
                && !farm.objects.ContainsKey(tile)
                && !farm.terrainFeatures.ContainsKey(tile)
                && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                && FixtureGround.DescribePaving(farm, (int)tile.X, (int)tile.Y) is null
                && ExecutionManager.IsTillableTile(farm, (int)tile.X, (int)tile.Y)
                && NativeLocalMultiDaySteps.Any(step => StardewBodyController.IsStandableTile(
                    farm,
                    witness,
                    new Vector2(tile.X + step.X, tile.Y + step.Y))))
            .OrderBy(tile => Math.Abs(tile.X - arrival.X) + Math.Abs(tile.Y - arrival.Y))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y);
        Vector2? selectedCropTile = hostDoor is { } door
            ? candidateTiles
                .Where(tile => NativeLocalMultiDaySteps.Any(step => NativeLocalMultiDayWalkableFrom(
                    farm,
                    door,
                    new Point((int)tile.X + step.X, (int)tile.Y + step.Y))))
                .Cast<Vector2?>()
                .FirstOrDefault()
                ?? candidateTiles.Cast<Vector2?>().FirstOrDefault()
            : candidateTiles.Cast<Vector2?>().FirstOrDefault();
        if (selectedCropTile is not { } cropTile)
            throw new InvalidOperationException("fixture_native_local_ready_grab_crop_missing");
        StardewValley.TerrainFeatures.HoeDirt selectedDirt = FixtureGround.PlantSingleReadyGrabCrop(farm, cropTile, "745");
        StardewValley.Item cropItem = ItemRegistry.Create(selectedDirt.crop!.indexOfHarvest.Value, 1);
        // ONE ready crop IN HER OWN NEIGHBOURHOOD, so both sides read the same subject without either sorting the family - and only there:
        // S1`s ambiguity is about what SHE can see and reach, while the rest of the farm keeps PlaySession's sparse crops and untilled ground.
        foreach (KeyValuePair<Vector2, StardewValley.TerrainFeatures.TerrainFeature> pair in farm.terrainFeatures.Pairs.ToArray())
        {
            if (pair.Key == cropTile) continue;
            if (Math.Abs(pair.Key.X - cropTile.X) > PairedCompanionSeparationMaximumTiles
                || Math.Abs(pair.Key.Y - cropTile.Y) > PairedCompanionSeparationMaximumTiles) continue;
            if (pair.Value is StardewValley.TerrainFeatures.HoeDirt { crop: not null } other
                && other.readyForHarvest()
                && other.crop.GetHarvestMethod() == StardewValley.GameData.Crops.HarvestMethod.Grab)
            {
                other.destroyCrop(showAnimation: false);
                farm.terrainFeatures.Remove(pair.Key);
            }
        }

        // HER TILE FIRST, then the container beside it: she is placed outside the six tiles that used to carry other
        // farmers, and the container is a subject her OWN observation has to carry for S2 - so the container is the
        // thing that moves with her, never the other way round.
        Vector2? companionTile = Enumerable.Range(-PairedCompanionSeparationMaximumTiles, PairedCompanionSeparationMaximumTiles * 2 + 1)
            .SelectMany(offsetX => Enumerable.Range(-PairedCompanionSeparationMaximumTiles, PairedCompanionSeparationMaximumTiles * 2 + 1)
                .Select(offsetY => new Vector2(cropTile.X + offsetX, cropTile.Y + offsetY)))
            .Where(tile => farm.isTileOnMap(tile)
                && !farm.objects.ContainsKey(tile)
                && !farm.terrainFeatures.ContainsKey(tile)
                && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                && ChebyshevTileDistance(tile, cropTile) >= PairedCompanionSeparationMinimumTiles
                && ChebyshevTileDistance(tile, cropTile) <= PairedCompanionSeparationMaximumTiles
                && StardewBodyController.IsStandableTile(farm, witness, tile))
            .OrderBy(tile => ChebyshevTileDistance(tile, cropTile))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (companionTile is null)
            throw new InvalidOperationException("fixture_native_paired_companion_standing_missing");

        const string pairedChestItemId = "(O)388";
        Vector2? chestTile = FindNativeLocalPairedChestTile(farm, companionTile.Value);
        if (chestTile is null)
            throw new InvalidOperationException("fixture_native_paired_companion_chest_tile_missing");
        StardewValley.Objects.Chest chest = new(playerChest: true, chestTile.Value);
        StardewValley.Object contained = ItemRegistry.Create<StardewValley.Object>(pairedChestItemId, 1);
        if (chest.addItem(contained) is not null)
            throw new InvalidOperationException("fixture_native_paired_companion_chest_fill_failed");
        if (!witness.couldInventoryAcceptThisItem(contained))
            throw new InvalidOperationException("fixture_native_paired_companion_inventory_unavailable");
        farm.objects.Add(chestTile.Value, chest);
        if (!farm.objects.TryGetValue(chestTile.Value, out StardewValley.Object? placed)
            || placed is not StardewValley.Objects.Chest placedChest
            || !ReferenceEquals(placedChest, chest)
            || !IsFixtureOwnedOrdinaryChest(chest)
            || chest.GetItemsForPlayer().Count(item => item is not null) != 1)
            throw new InvalidOperationException("fixture_native_paired_companion_chest_placement_failed");

        // ONE READY CROP **IN HER NEIGHBOURHOOD**, which is the ambiguity S1 measures - not one on the whole farm. The farm-wide version
        // refused a world that also carries the single-player Given`s parsnip field (`fixture_native_paired_companion_crop_count_not_one:1365`,
        // measured 2026-11-27), i.e. it refused exactly the world the day`s task needs. The reading and the prune above now count the same
        // window, so "one subject to harvest" and "a field to work" are both true at once.
        int readyGrabCrops = farm.terrainFeatures.Pairs.Count(pair =>
            Math.Abs(pair.Key.X - cropTile.X) <= PairedCompanionSeparationMaximumTiles
            && Math.Abs(pair.Key.Y - cropTile.Y) <= PairedCompanionSeparationMaximumTiles
            && pair.Value is StardewValley.TerrainFeatures.HoeDirt dirt
            && dirt.crop is not null
            && dirt.readyForHarvest()
            && dirt.crop.GetHarvestMethod() == StardewValley.GameData.Crops.HarvestMethod.Grab);
        if (readyGrabCrops != 1)
            throw new InvalidOperationException($"fixture_native_paired_companion_crop_count_not_one:{readyGrabCrops}");
        (
            FixtureRecordStream.PlacementSubject machine,
            FixtureRecordStream.PlacementSubject controlCrop,
            Vector2 treeTile
        ) = PairedCompanionWorkshopSetup.EnsureTacitHabitProps(
            farm,
            cropTile,
            companionTile.Value,
            PairedCompanionSeparationMaximumTiles);
        PairedCompanionSpatialAnchors spatial = PairedCompanionSpatialSetup.EnsureProps(
            farm,
            cropTile,
            companionTile.Value);
        FixtureRecordStream.PlacementSubject cropAnchor = new(
            cropTile, cropItem.QualifiedItemId, cropItem.DisplayName, Address: string.Empty);
        FixtureRecordStream.PlacementSubject machineAnchor = machine;
        if (string.Equals(
                Environment.GetEnvironmentVariable(PairedCompanionStaticStageEnv),
                "1",
                StringComparison.Ordinal))
        {
            (FixtureRecordStream.PlacementSubject stageCrop, FixtureRecordStream.PlacementSubject stageKeg, Vector2[] stageCrops) =
                PairedCompanionWorkshopSetup.EnsureH3bStaticHabit(farm, companionTile.Value);
            cropAnchor = stageCrop;
            machineAnchor = stageKeg;
            this.nativePairedCompanionStageCropTiles = stageCrops;
            var protectedTiles = new HashSet<Vector2>(stageCrops)
            {
                stageCrop.Tile,
                stageKeg.Tile,
                chestTile.Value,
                controlCrop.Tile,
                treeTile,
                spatial.BlueChest.Tile,
                spatial.OtherChest.Tile,
                spatial.TextSign.Tile,
                spatial.SpatialTarget.Tile,
            };
            PairedCompanionWorkshopSetup.ClearH3bStaticStageCompetition(farm, protectedTiles);
        }
        return new NativeLocalPairedCompanionWorld(
            new FixtureRecordStream.PlacementAnchors(
                Crop: cropAnchor,
                Chest: new FixtureRecordStream.PlacementSubject(
                    chestTile.Value,
                    contained.QualifiedItemId,
                    contained.DisplayName,
                    ExecutionManager.BuildContainerTargetId(farm, (int)chestTile.Value.X, (int)chestTile.Value.Y, chest, isFridge: false)),
                SeparationMinimum: PairedCompanionSeparationMinimumTiles,
                SeparationMaximum: PairedCompanionSeparationMaximumTiles,
                Machine: machineAnchor,
                ControlCrop: controlCrop,
                Tree: treeTile,
                BlueChest: spatial.BlueChest,
                OtherChest: spatial.OtherChest,
                TextSign: spatial.TextSign,
                SpatialTarget: spatial.SpatialTarget,
                AwayTile: spatial.AwayTile),
            Standing: companionTile.Value,
            Radius: ExecutionManager.TargetDiscoveryRadius);
    }

    /// <summary>
    /// The one line both lanes log for the same world, so a reader comparing the two launches compares one sentence
    /// rather than two summaries of the same tiles.
    /// </summary>
    private static string NativeLocalPairedCompanionWorldLine(NativeLocalPairedCompanionWorld world) =>
        "GameBuddy native-local-player initialized the paired companion world before bridge attachment: "
            + $"crop={(int)world.Anchors.Crop.Tile.X},{(int)world.Anchors.Crop.Tile.Y};"
            + $"crop_item={world.Anchors.Crop.ItemId};ready_grab_crops=1;"
            + $"chest={(int)world.Anchors.Chest.Tile.X},{(int)world.Anchors.Chest.Tile.Y};"
            + $"chest_id={world.Anchors.Chest.Address};chest_item={world.Anchors.Chest.ItemId};"
            + $"standing={(int)world.Standing.X},{(int)world.Standing.Y};radius={world.Radius};"
            + $"separation={world.Anchors.SeparationMinimum}..{world.Anchors.SeparationMaximum}; "
            + "both anchors are published with the placement, so nothing derives them from her six-tile observation; "
            + "production alone harvests, contends and takes.";

    /// <summary>
    /// Where the paired world's container stands: empty, untilled ground, with at least one cardinal approach a farmer
    /// can stand on, inside <see cref="ExecutionManager.TargetDiscoveryRadius"/> of WHERE SHE STARTS and not at arm's
    /// length from it - so her own observation carries S2's subject from the tile the world placed her on, and taking it
    /// is still an approach she makes rather than a row already in reach.
    /// </summary>
    private static Vector2? FindNativeLocalPairedChestTile(Farm farm, Vector2 standingTile)
    {
        int radius = ExecutionManager.TargetDiscoveryRadius;
        return Enumerable.Range(-radius, radius * 2 + 1)
            .SelectMany(offsetX => Enumerable.Range(-radius, radius * 2 + 1)
                .Select(offsetY => new Vector2(standingTile.X + offsetX, standingTile.Y + offsetY)))
            .Where(tile => farm.isTileOnMap(tile)
                && !farm.objects.ContainsKey(tile)
                && !farm.terrainFeatures.ContainsKey(tile)
                && ChebyshevTileDistance(tile, standingTile) >= 2
                // A warp the map itself carries is not ground: a container there would swallow the door, and a walk to
                // it would leave the map instead of reaching the chest.
                && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                && new[] { tile + new Vector2(1f, 0f), tile + new Vector2(-1f, 0f), tile + new Vector2(0f, 1f), tile + new Vector2(0f, -1f) }
                    .Any(approach => farm.isTileOnMap(approach) && farm.isTilePassable(approach)
                        && !farm.IsTileOccupiedBy(approach, ~CollisionMask.Farmers, CollisionMask.None, useFarmerTile: false)))
            .OrderBy(tile => ChebyshevTileDistance(tile, standingTile))
            .ThenBy(tile => Math.Abs(tile.X - standingTile.X) + Math.Abs(tile.Y - standingTile.Y))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
    }

    private void InitializeNativeLocalHarvestCropInventoryFullRecoveryFixture(Farmer player, Farm farm)
    {
        // Lane G container-full recovery precondition. Establishes only the
        // declared Given: one READY ordinary grab-harvest crop on the Farm, a
        // FULL backpack, and one owned ordinary Chest beside that crop. The
        // chain is then driven entirely by production actions
        // (`harvest_crop` rejected/inventory_full -> `chest_store` -> retry
        // `harvest_crop` on the SAME target).
        //
        // Readiness setup uses the same target-version command sequence the
        // shipped harvest fixture uses; the backpack fill is plain inventory
        // placement and never harvests, stores, or emits a receipt.
        this.GrowRipeCropFieldOnTheFarm(farm, "472", 6, "fixture_native_local_harvest_full_bag_setup_unavailable");

        KeyValuePair<Vector2, StardewValley.TerrainFeatures.HoeDirt>? fullBagSelected = farm.terrainFeatures.Pairs
            .Where(pair => pair.Value is StardewValley.TerrainFeatures.HoeDirt dirt
                && dirt.crop is not null
                && !dirt.crop.forageCrop.Value
                && dirt.readyForHarvest()
                && dirt.crop.GetHarvestMethod() == StardewValley.GameData.Crops.HarvestMethod.Grab
                && !string.IsNullOrWhiteSpace(dirt.crop.indexOfHarvest.Value))
            .Select(pair => new KeyValuePair<Vector2, StardewValley.TerrainFeatures.HoeDirt>(pair.Key, (StardewValley.TerrainFeatures.HoeDirt)pair.Value))
            .Cast<KeyValuePair<Vector2, StardewValley.TerrainFeatures.HoeDirt>?>()
            .FirstOrDefault();
        if (fullBagSelected is null || fullBagSelected.Value.Value.crop is null)
            throw new InvalidOperationException("fixture_native_local_ready_grab_crop_missing");
        // Resolve the Farm warp-in the actor will actually use, so the kept crop can be
        // anchored near it rather than at the field's first scan-order tile.
        StardewValley.Warp? fullBagFarmWarp = player.currentLocation is StardewValley.Locations.FarmHouse fullBagFarmHouse
            ? fullBagFarmHouse.warps.FirstOrDefault(warp => !warp.npcOnly.Value
                && string.Equals(warp.TargetName, farm.Name, StringComparison.Ordinal)
                && warp.TargetX >= 0 && warp.TargetY >= 0)
            : null;
        if (fullBagFarmWarp is null)
            throw new InvalidOperationException("fixture_native_local_harvest_full_bag_farm_warp_missing");
        Vector2 farmArrival = new(fullBagFarmWarp.TargetX, fullBagFarmWarp.TargetY);
        StardewValley.Item fullBagHarvestItem;
        try { fullBagHarvestItem = ItemRegistry.Create(fullBagSelected.Value.Value.crop.indexOfHarvest.Value, 1); }
        catch (Exception) { throw new InvalidOperationException("fixture_native_local_harvest_item_missing"); }

        // Keep exactly ONE ready crop, and keep the one CLOSEST to the farm's
        // FarmHouse warp-in. Scan order picks the top-left tile of a ~1700-crop
        // field, which can sit ~60 tiles from where the actor arrives; the runner's
        // bounded approach search cannot cross that, so it walks the whole map and
        // fails. Anchoring on the arrival neighbourhood makes the single ready crop
        // reachable without a long march, and `harvest_crop` still binds one exact
        // target because the field is reduced to one.
        Vector2 fullBagArrival = farmArrival;
        Vector2 fullBagKeep = fullBagSelected.Value.Key;
        int fullBagBestDistance = int.MaxValue;
        foreach (KeyValuePair<Vector2, StardewValley.TerrainFeatures.TerrainFeature> pair in farm.terrainFeatures.Pairs.ToArray())
        {
            if (pair.Value is not StardewValley.TerrainFeatures.HoeDirt { crop: not null } readyDirt
                || !readyDirt.readyForHarvest()
                || readyDirt.crop.GetHarvestMethod() != StardewValley.GameData.Crops.HarvestMethod.Grab)
                continue;
            int distance = (int)(Math.Abs(pair.Key.X - fullBagArrival.X) + Math.Abs(pair.Key.Y - fullBagArrival.Y));
            if (distance < fullBagBestDistance)
            {
                fullBagBestDistance = distance;
                fullBagKeep = pair.Key;
            }
        }
        foreach (KeyValuePair<Vector2, StardewValley.TerrainFeatures.TerrainFeature> pair in farm.terrainFeatures.Pairs.ToArray())
        {
            if (pair.Key == fullBagKeep) continue;
            if (pair.Value is StardewValley.TerrainFeatures.HoeDirt { crop: not null } otherDirt
                && otherDirt.readyForHarvest()
                && otherDirt.crop.GetHarvestMethod() == StardewValley.GameData.Crops.HarvestMethod.Grab)
                farm.terrainFeatures.Remove(pair.Key);
        }
        fullBagSelected = new KeyValuePair<Vector2, StardewValley.TerrainFeatures.HoeDirt>(
            fullBagKeep, (StardewValley.TerrainFeatures.HoeDirt)farm.terrainFeatures[fullBagKeep]);

        // Fill every backpack slot so the harvest cannot be accepted.
        //
        // The filler must not stack with the harvest item: `couldInventoryAcceptThisItem`
        // accepts if ANY slot can take it, and the parsnip harvest is itself (O)24.
        // Filling with (O)24 would therefore let the harvest stack and destroy the
        // breakpoint. Slot 0 holds one DIFFERENT ordinary object (the item the chain
        // stores, so `chest_store` has an Object to move) and every other slot holds a
        // Tool, which is not an `Object` and so can never stack an Object.
        player.Items.Clear();
        player.Items.Add(ItemRegistry.Create<StardewValley.Object>("(O)390", 1));
        while (player.Items.Count < player.MaxItems)
        {
            Tool fillerTool = player.Items.Count % 2 == 0 ? new Axe() : new Pickaxe();
            player.Items.Add(fillerTool);
        }
        if (Game1.player.couldInventoryAcceptThisItem(fullBagHarvestItem))
            throw new InvalidOperationException("fixture_native_local_harvest_full_bag_inventory_still_accepts");

        (Vector2 TargetTile, Vector2 StandingTile)? fullBagChestSpot = FindNativeLocalHarvestFullBagChestSpot(farm, fullBagSelected.Value.Key);
        if (fullBagChestSpot is null)
            throw new InvalidOperationException("fixture_native_local_harvest_full_bag_chest_target_missing");
        if (farm.objects.ContainsKey(fullBagChestSpot.Value.TargetTile))
            throw new InvalidOperationException("fixture_native_local_harvest_full_bag_chest_occupied");
        StardewValley.Objects.Chest fullBagChest = new(playerChest: true, fullBagChestSpot.Value.TargetTile);
        farm.objects.Add(fullBagChestSpot.Value.TargetTile, fullBagChest);
        if (!farm.objects.TryGetValue(fullBagChestSpot.Value.TargetTile, out StardewValley.Object? fullBagPlaced)
            || fullBagPlaced is not StardewValley.Objects.Chest placedFullBagChest
            || !ReferenceEquals(placedFullBagChest, fullBagChest))
            throw new InvalidOperationException("fixture_native_local_harvest_full_bag_chest_placement_failed");

        // Deliberately NO warp here. The shipped harvest fixture also leaves the
        // actor where the template put it (FarmHouse) and lets the runner travel to
        // the Farm; warping directly onto a crop-adjacent tile can land in a
        // landlocked pocket (measured live: Farm 4,13 rejected every move with
        // no_native_path). Travel and movement stay independently receipted
        // production steps.
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized harvest inventory-full recovery precondition before bridge attachment: crop={fullBagSelected.Value.Key.X},{fullBagSelected.Value.Key.Y}; harvest_item={fullBagHarvestItem.QualifiedItemId}; backpack_full=true; chest={fullBagChest.QualifiedItemId}@{fullBagChestSpot.Value.TargetTile.X},{fullBagChestSpot.Value.TargetTile.Y}; actor=unwarped; production alone travels, rejects, stores, and harvests.", LogLevel.Info);
    }

    private void InitializeNativeLocalClearHoeDirtFixture(Farmer player, Farm farm)
    {
        // Establish only one intact, empty ground HoeDirt and exactly
        // one Basic Pickaxe before bridge attachment. Production alone
        // invokes Pickaxe.DoFunction and proves terrain removal.
        foreach (Item? ownedItem in player.Items.Where(item => item is Pickaxe).ToArray()) player.Items.Remove(ownedItem);
        if (player.addItemToInventory(new Pickaxe()) is not null || player.Items.OfType<Pickaxe>().Count() != 1) throw new InvalidOperationException("fixture_native_local_clear_hoedirt_pickaxe_missing_or_ambiguous");
        // The FarmHouse→Farm native warp arrives at 64,15, but actual
        // map passability/content determines a lawful source and its
        // adjacent standing tile. Positioning is a pre-attachment fact
        // only: production alone hits/removes the HoeDirt, changes no
        // inventory, and emits the authoritative receipt.
        Vector2 fixtureArrival = new(64f, 15f);
        Vector2? dirtTile = FindNativeLocalFarmFixtureTile(farm, fixtureArrival, 12, requireEmptyObjectTile: true,
            extraPredicate: candidate => ExecutionManager.IsTillableTile(farm, (int)candidate.X, (int)candidate.Y));
        if (dirtTile is null) throw new InvalidOperationException("fixture_native_local_clear_hoedirt_placement_missing");
        Vector2[] standingCandidates = new[]
        {
            dirtTile.Value + new Vector2(-1f, 0f), dirtTile.Value + new Vector2(1f, 0f),
            dirtTile.Value + new Vector2(0f, -1f), dirtTile.Value + new Vector2(0f, 1f),
        };
        Vector2? standingTile = standingCandidates
            .Where(candidate => farm.isTileOnMap(candidate) && farm.isTilePassable(candidate)
                && !farm.IsTileOccupiedBy(candidate, CollisionMask.All, CollisionMask.None, useFarmerTile: false))
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (standingTile is null) throw new InvalidOperationException("fixture_native_local_clear_hoedirt_approach_missing");
        StardewValley.TerrainFeatures.HoeDirt dirt = new();
        farm.terrainFeatures.Add(dirtTile.Value, dirt);
        if (!farm.terrainFeatures.TryGetValue(dirtTile.Value, out StardewValley.TerrainFeatures.TerrainFeature? placedFeature) || !ReferenceEquals(placedFeature, dirt) || dirt.crop is not null || (farm.objects.TryGetValue(dirtTile.Value, out StardewValley.Object? placedObject) && placedObject is StardewValley.Objects.IndoorPot)) throw new InvalidOperationException("fixture_native_local_clear_hoedirt_placement_validation_failed");
        // Complete the normal FarmHouse→Farm warp first. Its later
        // OnWarped continuation validates this exact lawful approach
        // and adjusts only the Player position; it never hits/removes
        // the target, changes inventory, or creates a receipt.
        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)standingTile.Value.X, (int)standingTile.Value.Y, false));
        this.nativeLocalClearHoeDirtFixturePending = new NativeLocalClearHoeDirtFixturePending(farm.NameOrUniqueName, dirtTile.Value, standingTile.Value);
    }

    private void InitializeNativeLocalBreakRockSourceFixture(Farmer player, Farm farm)
    {
        foreach (Item? ownedItem in player.Items.Where(item => item is Pickaxe).ToArray()) player.Items.Remove(ownedItem);
        if (player.addItemToInventory(new Pickaxe()) is not null || player.Items.OfType<Pickaxe>().Count() != 1) throw new InvalidOperationException("fixture_native_local_basic_pickaxe_missing_or_ambiguous");
        Vector2? rockTile = FindNativeLocalFarmFixtureTile(farm, new Vector2(64f, 15f), 12, requireEmptyObjectTile: true);
        if (rockTile is null || farm.objects.ContainsKey(rockTile.Value)) throw new InvalidOperationException("fixture_native_local_rock_placement_missing");
        StardewValley.Object rock = ItemRegistry.Create<StardewValley.Object>("(O)2", 1);
        rock.MinutesUntilReady = 1;
        farm.objects.Add(rockTile.Value, rock);
        if (!farm.objects.TryGetValue(rockTile.Value, out StardewValley.Object? placed) || !ReferenceEquals(placed, rock) || placed.QualifiedItemId != "(O)2" || !placed.IsBreakableStone() || placed.MinutesUntilReady != 1) throw new InvalidOperationException("fixture_native_local_rock_placement_validation_failed");
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized break-rock-source precondition before bridge attachment: tile={(int)rockTile.Value.X},{(int)rockTile.Value.Y}; item=(O)2; durability=1; production alone invokes exactly one Pickaxe hit and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalClearDebrisResourceClumpFixture(Farmer player, Farm farm)
    {
        // This narrow pre-attachment recipe mirrors the target-version
        // GameLocation placement lifecycle: it establishes one intact,
        // default-health mine rock. Production alone performs every
        // Pickaxe hit, all health decrements/removal, and its receipt.
        const int debrisParentSheetIndex = 752;
        const int debrisWidth = 2;
        const int debrisHeight = 2;
        const int debrisDefaultHealth = 8;
        foreach (Item? ownedItem in player.Items.Where(item => item is Pickaxe).ToArray())
            player.Items.Remove(ownedItem);
        if (player.addItemToInventory(new Pickaxe()) is not null || player.Items.OfType<Pickaxe>().Count() != 1)
            throw new InvalidOperationException("fixture_native_local_debris_pickaxe_missing_or_ambiguous");
        // The versioned template owns this exact origin and the three
        // reviewed outside interaction anchors in its runner. Never
        // search for a substitute tile: unavailable/occupied fixture
        // geometry blocks the run before bridge attachment.
        Vector2 debrisTile = new(62f, 17f);
        if (!Enumerable.Range(0, debrisWidth).SelectMany(footprintX => Enumerable.Range(0, debrisHeight)
            .Select(footprintY => new Vector2(debrisTile.X + footprintX, debrisTile.Y + footprintY)))
            .All(footprint => farm.CanItemBePlacedHere(footprint, itemIsPassable: false, CollisionMask.All, CollisionMask.None, useFarmerTile: true)))
            throw new InvalidOperationException("fixture_native_local_debris_fixed_placement_unavailable");
        if (farm.resourceClumps.Any(existing => existing.parentSheetIndex.Value == debrisParentSheetIndex))
            throw new InvalidOperationException("fixture_native_local_debris_parent_already_present");
        int clumpsBefore = farm.resourceClumps.Count;
        // addResourceClumpAndRemoveUnderlyingTerrain is the pinned
        // target-version placement API; no direct list insertion or
        // health mutation is permitted in this fixture.
        farm.addResourceClumpAndRemoveUnderlyingTerrain(debrisParentSheetIndex, debrisWidth, debrisHeight, debrisTile);
        if (farm.resourceClumps.Count != clumpsBefore + 1
            || farm.resourceClumps[clumpsBefore] is not StardewValley.TerrainFeatures.ResourceClump clump
            || clump.parentSheetIndex.Value != debrisParentSheetIndex
            || clump.width.Value != debrisWidth || clump.height.Value != debrisHeight
            || clump.Tile != debrisTile || clump.health.Value != debrisDefaultHealth)
            throw new InvalidOperationException("fixture_native_local_debris_placement_validation_failed");
        // The fixture transaction owns the empty template. It does not
        // move the Player, hit a clump, select a tool, emit a receipt,
        // or create a production postcondition.
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized clear-debris precondition before bridge attachment: parent={debrisParentSheetIndex}; tile={(int)debrisTile.X},{(int)debrisTile.Y}; size={debrisWidth}x{debrisHeight}; health={clump.health.Value:0}; pickaxe_upgrade=0; production alone invokes the finite native Pickaxe-hit sequence, removes the clump, and emits receipts.", LogLevel.Info);
    }

    private void InitializeNativeLocalChopTreeSourceFixture(Farmer player, Farm farm)
    {
        foreach (Item? ownedItem in player.Items.Where(item => item is Axe).ToArray())
            player.Items.Remove(ownedItem);
        if (player.addItemToInventory(new Axe()) is not null)
            throw new InvalidOperationException("fixture_native_local_axe_inventory_full");
        if (player.Items.OfType<Axe>().Count() != 1)
            throw new InvalidOperationException("fixture_native_local_axe_missing_or_ambiguous_after_add");
        // The runner requires exactly one fresh full-health tree source
        // after it approaches this setup tile. Exclude every existing
        // tree from the Chebyshev-2 neighborhood: any legal adjacent
        // approach tile then sees only this tree within discovery radius.
        Vector2? treeTile = FindNativeLocalFarmFixtureTile(
            farm,
            new Vector2(64f, 15f),
            12,
            requireEmptyObjectTile: false,
            extraPredicate: candidate => !farm.terrainFeatures.Pairs.Any(pair => pair.Value is StardewValley.TerrainFeatures.Tree
                && Math.Max(Math.Abs(pair.Key.X - candidate.X), Math.Abs(pair.Key.Y - candidate.Y)) <= 2f));
        if (treeTile is null || farm.terrainFeatures.ContainsKey(treeTile.Value))
            throw new InvalidOperationException("fixture_native_local_tree_placement_missing");
        StardewValley.TerrainFeatures.Tree tree = new("1", StardewValley.TerrainFeatures.Tree.treeStage);
        float fixtureHealth = 1f;
        tree.health.Value = fixtureHealth;
        farm.terrainFeatures.Add(treeTile.Value, tree);
        if (!farm.terrainFeatures.TryGetValue(treeTile.Value, out StardewValley.TerrainFeatures.TerrainFeature? placed)
            || !ReferenceEquals(placed, tree) || tree.stump.Value || tree.growthStage.Value < StardewValley.TerrainFeatures.Tree.treeStage
            || tree.hasMoss.Value || tree.tapped.Value || tree.health.Value != fixtureHealth)
            throw new InvalidOperationException("fixture_native_local_tree_placement_validation_failed");
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized chop-tree-source precondition before bridge attachment: tile={(int)treeTile.Value.X},{(int)treeTile.Value.Y}; health={fixtureHealth:0}; moss=false; tapped=false; production alone invokes exactly one Axe hit and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalChopStumpFixture(Farmer player, Farm farm)
    {
        // Pre-attachment fixture only: one target-version Tree stump
        // (stump.Value == true) on an empty Farm tile with a standable
        // neighbor. Production alone swings the Axe and owns all
        // receipt/postcondition evidence. ResourceClump stumps stay
        // exclusively in the clear_debris fixture world.
        StardewValley.TerrainFeatures.Tree stumpTree = new("1", 5);
        stumpTree.stump.Value = true;
        (Vector2 TargetTile, Vector2 StandingTile)? spot = FindNativeLocalTreeStumpFixtureSpot(farm);
        if (spot is null) throw new InvalidOperationException("fixture_native_local_chop_stump_target_missing");
        if (farm.terrainFeatures.ContainsKey(spot.Value.TargetTile))
            throw new InvalidOperationException("fixture_native_local_chop_stump_occupied");
        farm.terrainFeatures.Add(spot.Value.TargetTile, stumpTree);
        if (!farm.terrainFeatures.TryGetValue(spot.Value.TargetTile, out StardewValley.TerrainFeatures.TerrainFeature? placed) || !ReferenceEquals(placed, stumpTree) || !stumpTree.stump.Value)
            throw new InvalidOperationException("fixture_native_local_chop_stump_placement_failed");
        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)spot.Value.StandingTile.X, (int)spot.Value.StandingTile.Y, false));
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized chop-stump precondition before bridge attachment: stump={stumpTree.treeType.Value}; standing={spot.Value.StandingTile.X},{spot.Value.StandingTile.Y}; production alone swings the Axe and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalClearTreeSaplingFixture(Farmer player, Farm farm)
    {
        StardewValley.TerrainFeatures.Tree saplingTree = new("1", 3);
        (Vector2 TargetTile, Vector2 StandingTile)? spot = FindNativeLocalTreeStumpFixtureSpot(farm);
        if (spot is null) throw new InvalidOperationException("fixture_native_local_clear_tree_sapling_target_missing");
        if (farm.terrainFeatures.ContainsKey(spot.Value.TargetTile))
            throw new InvalidOperationException("fixture_native_local_clear_tree_sapling_occupied");
        farm.terrainFeatures.Add(spot.Value.TargetTile, saplingTree);
        if (!farm.terrainFeatures.TryGetValue(spot.Value.TargetTile, out StardewValley.TerrainFeatures.TerrainFeature? placed)
            || !ReferenceEquals(placed, saplingTree)
            || saplingTree.stump.Value
            || saplingTree.growthStage.Value >= StardewValley.TerrainFeatures.Tree.treeStage)
            throw new InvalidOperationException("fixture_native_local_clear_tree_sapling_placement_failed");
        if (!player.Items.OfType<StardewValley.Tools.Axe>().Any()
            && player.addItemToInventory(ItemRegistry.Create("(T)Axe", 1)) is not null)
            throw new InvalidOperationException("fixture_native_local_clear_tree_sapling_axe_inventory_full");
        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)spot.Value.StandingTile.X, (int)spot.Value.StandingTile.Y, false));
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized clear-tree-sapling precondition before bridge attachment: tree={saplingTree.treeType.Value}; stage={saplingTree.growthStage.Value}; standing={spot.Value.StandingTile.X},{spot.Value.StandingTile.Y}; production alone invokes the Axe and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalHarvestTreeMossFixture(Farmer player, Farm farm)
    {
        const string scytheId = "(W)47";
        StardewValley.TerrainFeatures.Tree mossyTree = new("1", StardewValley.TerrainFeatures.Tree.treeStage);
        mossyTree.hasMoss.Value = true;
        (Vector2 TargetTile, Vector2 StandingTile)? spot = FindNativeLocalTreeStumpFixtureSpot(farm);
        if (spot is null) throw new InvalidOperationException("fixture_native_local_harvest_tree_moss_target_missing");
        if (farm.terrainFeatures.ContainsKey(spot.Value.TargetTile))
            throw new InvalidOperationException("fixture_native_local_harvest_tree_moss_occupied");
        farm.terrainFeatures.Add(spot.Value.TargetTile, mossyTree);
        if (!farm.terrainFeatures.TryGetValue(spot.Value.TargetTile, out StardewValley.TerrainFeatures.TerrainFeature? placed)
            || !ReferenceEquals(placed, mossyTree)
            || !mossyTree.hasMoss.Value)
            throw new InvalidOperationException("fixture_native_local_harvest_tree_moss_placement_failed");
        if (!player.Items.OfType<StardewValley.Tool>().Any(tool => tool.QualifiedItemId == scytheId)
            && player.addItemToInventory(ItemRegistry.Create(scytheId, 1)) is not null)
            throw new InvalidOperationException("fixture_native_local_harvest_tree_moss_scythe_inventory_full");
        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)spot.Value.StandingTile.X, (int)spot.Value.StandingTile.Y, false));
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized harvest-tree-moss precondition before bridge attachment: tree={mossyTree.treeType.Value}; moss=true; scythe={scytheId}; standing={spot.Value.StandingTile.X},{spot.Value.StandingTile.Y}; production alone invokes Tree.performToolAction and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalPlantSaplingFixture(Farmer player, Farm farm)
    {
        // Pre-attachment fixture only: one wild-tree sapling item
        // (Acorn (O)309) in the backpack and a legally plantable Farm
        // tile. Production alone calls Object.placementAction and owns
        // all receipt/postcondition evidence.
        const string saplingId = "(O)309";
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == saplingId && item.Stack > 0)
            && player.addItemToInventory(ItemRegistry.Create<StardewValley.Object>(saplingId, 1)) is not null)
            throw new InvalidOperationException("fixture_native_local_plant_sapling_inventory_full");
        if (!player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == saplingId && item.Stack > 0))
            throw new InvalidOperationException("fixture_native_local_plant_sapling_item_missing_after_add");
        (Vector2 TargetTile, Vector2 StandingTile)? spot = FindNativeLocalSaplingFixtureSpot(farm);
        if (spot is null) throw new InvalidOperationException("fixture_native_local_plant_sapling_target_missing");
        if (farm.objects.ContainsKey(spot.Value.TargetTile) || farm.terrainFeatures.ContainsKey(spot.Value.TargetTile))
            throw new InvalidOperationException("fixture_native_local_plant_sapling_occupied");
        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)spot.Value.StandingTile.X, (int)spot.Value.StandingTile.Y, false));
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized plant-sapling precondition before bridge attachment: item={saplingId}; standing={spot.Value.StandingTile.X},{spot.Value.StandingTile.Y}; production alone invokes Object.placementAction and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalCutGrassFixture(Farmer player, Farm farm)
    {
        // Pre-attachment fixture only: one native Grass tuft
        // (TerrainFeature, grassType 1 -> Hay into a silo) on an empty
        // Farm tile with a standable neighbor and a Scythe in the
        // backpack. Production alone invokes Grass.performToolAction
        // and owns all receipt/postcondition evidence.
        const string scytheId = "(W)47";
        (Vector2 TargetTile, Vector2 StandingTile)? spot = FindNativeLocalWeedFixtureSpot(farm);
        if (spot is null) throw new InvalidOperationException("fixture_native_local_cut_grass_target_missing");
        if (farm.terrainFeatures.ContainsKey(spot.Value.TargetTile))
            throw new InvalidOperationException("fixture_native_local_cut_grass_occupied");
        StardewValley.TerrainFeatures.Grass grass = new(1, 4);
        farm.terrainFeatures.Add(spot.Value.TargetTile, grass);
        if (!farm.terrainFeatures.TryGetValue(spot.Value.TargetTile, out StardewValley.TerrainFeatures.TerrainFeature? placedGrass) || !ReferenceEquals(placedGrass, grass))
            throw new InvalidOperationException("fixture_native_local_cut_grass_placement_failed");
        if (!player.Items.OfType<StardewValley.Tool>().Any(tool => tool.QualifiedItemId == scytheId)
            && player.addItemToInventory(ItemRegistry.Create(scytheId, 1)) is not null)
            throw new InvalidOperationException("fixture_native_local_cut_grass_scythe_inventory_full");
        if (!player.Items.OfType<StardewValley.Tool>().Any(tool => tool.QualifiedItemId == scytheId))
            throw new InvalidOperationException("fixture_native_local_cut_grass_scythe_missing_after_add");
        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)spot.Value.StandingTile.X, (int)spot.Value.StandingTile.Y, false));
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized cut-grass precondition before bridge attachment: grass=grassType1; scythe={scytheId}; standing={spot.Value.StandingTile.X},{spot.Value.StandingTile.Y}; production alone invokes Grass.performToolAction and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalCutWeedsFixture(Farmer player, Farm farm)
    {
        // Pre-attachment fixture only: one native Weed object on an
        // empty Farm tile (standable neighbor) and a Scythe in the
        // backpack. Production alone invokes Object.performToolAction
        // and owns all receipt/postcondition evidence.
        const string scytheId = "(W)47";
        (Vector2 TargetTile, Vector2 StandingTile)? spot = FindNativeLocalWeedFixtureSpot(farm);
        if (spot is null) throw new InvalidOperationException("fixture_native_local_cut_weeds_target_missing");
        if (farm.objects.ContainsKey(spot.Value.TargetTile))
            throw new InvalidOperationException("fixture_native_local_cut_weeds_occupied");
        StardewValley.Object weed = ItemRegistry.Create<StardewValley.Object>("(O)313", 1);
        if (!weed.IsWeeds())
            throw new InvalidOperationException("fixture_native_local_cut_weeds_not_weed");
        farm.objects.Add(spot.Value.TargetTile, weed);
        if (!farm.objects.TryGetValue(spot.Value.TargetTile, out StardewValley.Object? placedWeed) || !ReferenceEquals(placedWeed, weed) || !placedWeed.IsWeeds())
            throw new InvalidOperationException("fixture_native_local_cut_weeds_placement_failed");
        if (!player.Items.OfType<StardewValley.Tool>().Any(tool => tool.QualifiedItemId == scytheId)
            && player.addItemToInventory(ItemRegistry.Create(scytheId, 1)) is not null)
            throw new InvalidOperationException("fixture_native_local_cut_weeds_scythe_inventory_full");
        if (!player.Items.OfType<StardewValley.Tool>().Any(tool => tool.QualifiedItemId == scytheId))
            throw new InvalidOperationException("fixture_native_local_cut_weeds_scythe_missing_after_add");
        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)spot.Value.StandingTile.X, (int)spot.Value.StandingTile.Y, false));
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized cut-weeds precondition before bridge attachment: weed=(O)313; scythe={scytheId}; standing={spot.Value.StandingTile.X},{spot.Value.StandingTile.Y}; production alone invokes Object.performToolAction and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalScytheCropFixture(Farmer player, Farm farm)
    {
        // Pre-attachment fixture only: one ready Scythe-method crop
        // (wheat (O)483 -> harvest (O)271) on native HoeDirt and a
        // Scythe in the backpack. Production alone invokes
        // HoeDirt.performToolAction and owns all receipt/postcondition
        // evidence. growCompletely() sets currentPhase to the last
        // phase but does NOT set fullyGrown for seeds that do not
        // regrow; readyForHarvest() additionally requires dayOfCurrent
        // Phase <= 0 only when fullyGrown, and currentPhase >= last.
        const string scytheId = "(W)47";
        (Vector2 TargetTile, Vector2 StandingTile)? spot = FindNativeLocalScytheCropFixtureSpot(farm);
        if (spot is null) throw new InvalidOperationException("fixture_native_local_scythe_crop_target_missing");
        // A HAND-MADE `HoeDirt` goes only where the world calls the ground soil: a building's doorstep is paved ground and
        // the search that chose this spot never asked.
        StardewValley.TerrainFeatures.HoeDirt dirt = FixtureGround.RequireOrMakeSoil(farm, spot.Value.TargetTile);
        StardewValley.Crop wheat = new("483", (int)spot.Value.TargetTile.X, (int)spot.Value.TargetTile.Y, farm);
        dirt.crop = wheat;
        wheat.growCompletely();
        // dayOfCurrentPhase is 0 after growCompletely, but
        // readyForHarvest requires crop.currentPhase >= phaseDays-1;
        // force the last-phase marker explicitly and re-check.
        wheat.currentPhase.Value = wheat.phaseDays.Count - 1;
        wheat.dayOfCurrentPhase.Value = 0;
        if (!dirt.readyForHarvest() || dirt.crop.GetHarvestMethod() != StardewValley.GameData.Crops.HarvestMethod.Scythe)
            throw new InvalidOperationException("fixture_native_local_scythe_crop_not_ready");
        if (!player.Items.OfType<StardewValley.Tool>().Any(tool => tool.QualifiedItemId == scytheId)
            && player.addItemToInventory(ItemRegistry.Create(scytheId, 1)) is not null)
            throw new InvalidOperationException("fixture_native_local_scythe_crop_scythe_inventory_full");
        if (!player.Items.OfType<StardewValley.Tool>().Any(tool => tool.QualifiedItemId == scytheId))
            throw new InvalidOperationException("fixture_native_local_scythe_crop_scythe_missing_after_add");
        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)spot.Value.StandingTile.X, (int)spot.Value.StandingTile.Y, false));
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized scythe-crop precondition before bridge attachment: crop=wheat; scythe={scytheId}; standing={spot.Value.StandingTile.X},{spot.Value.StandingTile.Y}; production alone invokes HoeDirt.performToolAction and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalRefillWateringCanFixture(Farmer player)
    {
        // This fixture establishes only a single ordinary, partially
        // filled can and a disposable-working-save map precondition.
        // The pinned GameLocation predicate accepts a Back-layer
        // WaterSource property, so mark the local player's current
        // FarmHouse tile and verify that predicate before attachment.
        // This never invokes the watering can or creates a receipt.
        if (player.currentLocation is not StardewValley.Locations.FarmHouse farmHouse)
            throw new InvalidOperationException("fixture_native_local_refill_farmhouse_missing");
        foreach (Item? ownedItem in player.Items.Where(item => item is WateringCan).ToArray())
            player.Items.Remove(ownedItem);
        WateringCan suppliedCan = new();
        suppliedCan.WaterLeft = Math.Max(1, suppliedCan.waterCanMax - 1);
        if (player.addItemToInventory(suppliedCan) is not null || player.Items.OfType<WateringCan>().Count() != 1)
            throw new InvalidOperationException("fixture_native_local_refill_watering_can_missing_or_ambiguous");
        Point sourceTile = player.TilePoint;
        xTile.Layers.Layer? backLayer = farmHouse.map.GetLayer("Back");
        if (backLayer is null || sourceTile.X < 0 || sourceTile.Y < 0 || sourceTile.X >= backLayer.LayerWidth || sourceTile.Y >= backLayer.LayerHeight || backLayer.Tiles[sourceTile.X, sourceTile.Y] is null)
            throw new InvalidOperationException("fixture_native_local_refill_source_tile_unavailable");
        backLayer.Tiles[sourceTile.X, sourceTile.Y].Properties["WaterSource"] = "GameBuddyNativeLocalFixture";
        if (!string.Equals(farmHouse.doesTileHaveProperty(sourceTile.X, sourceTile.Y, "WaterSource", "Back"), "GameBuddyNativeLocalFixture", StringComparison.Ordinal)
            || !farmHouse.CanRefillWateringCanOnTile(sourceTile.X, sourceTile.Y))
            throw new InvalidOperationException("fixture_native_local_refill_source_creation_failed");
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized refill-watering-can precondition before bridge attachment: water={suppliedCan.WaterLeft}; max={suppliedCan.waterCanMax}; fixture_farmhouse_water_source={sourceTile.X},{sourceTile.Y}; production alone refills and emits receipt.", LogLevel.Info);
    }

    private void InitializeNativeLocalWaterCropEmptyCanRecoveryFixture(Farmer player, Farm farm)
    {
        // Lane G resource-depletion recovery precondition. Establishes
        // only the declared Given: dry unwatered crops on the Farm, exactly
        // ONE EMPTY Watering Can, and a reachable native refill tile. The
        // chain itself is driven entirely by production actions
        // (`equip_tool` -> `water_crop` rejected/watering_can_empty ->
        // `refill_watering_can` -> `water_crop` on the same target).
        //
        // The water source is created with the SAME target-version
        // technique the shipped `native_refill_watering_can_v1` fixture
        // uses: write the Back-layer `WaterSource` property on a tile and
        // let the verified `GameLocation.CanRefillWateringCanOnTile`
        // predicate accept it. It is placed on the FARM (not the
        // FarmHouse) so the whole chain stays in one location with the
        // crops: `water_crop` needs the actor beside a HoeDirt crop, and
        // `refill_watering_can` needs the actor beside the source tile, so
        // splitting them across two maps would add a travel leg that this
        // chain is not meant to exercise. No save XML is edited.
        WateringCan suppliedEmptyCan = SupplyExactlyOneEmptyWateringCan(player);
        Vector2 onlyCropTile = SpreadExactlyOneDryCropOnTheFarm(farm);
        Vector2 sourceTile = ClaimWaterSourceBeside(farm, onlyCropTile);
        int dryCropCount = CountDryCrops(farm);

        player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)sourceTile.X, (int)sourceTile.Y, false));
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized water-crop empty-can recovery precondition before bridge attachment: can_water=0; can_max={suppliedEmptyCan.waterCanMax}; unwatered_crop_count={dryCropCount}; farm_water_source={(int)sourceTile.X},{(int)sourceTile.Y}; production alone equips, rejects, refills, and waters.", LogLevel.Info);
    }

    /// <summary>
    /// The can half of the empty-can recovery Given: exactly one Watering Can, empty. Every other can is removed first, so
    /// `equip_tool` cannot pick a full one and make the rejection under test impossible.
    /// </summary>
    private WateringCan SupplyExactlyOneEmptyWateringCan(Farmer player)
    {
        foreach (Item? ownedCan in player.Items.Where(item => item is WateringCan).ToArray())
            player.Items.Remove(ownedCan);
        WateringCan emptyCan = new()
        {
            WaterLeft = 0,
        };
        if (player.addItemToInventory(emptyCan) is not null)
            throw new InvalidOperationException("fixture_native_local_water_crop_empty_can_inventory_full");
        WateringCan? suppliedEmptyCan = player.Items.OfType<WateringCan>().FirstOrDefault();
        if (suppliedEmptyCan is null || suppliedEmptyCan.WaterLeft != 0)
            throw new InvalidOperationException("fixture_native_local_water_crop_empty_can_missing");
        if (player.Items.OfType<WateringCan>().Count() != 1)
            throw new InvalidOperationException("fixture_native_local_water_crop_empty_can_ambiguous");
        return suppliedEmptyCan;
    }

    /// <summary>
    /// The crop half: one dry unwatered crop on native HoeDirt, and the tile it stands on. SpreadDirt+SpreadSeeds fills the
    /// whole farm (~1700 crops), so the rest are removed - `water_crop` binds the single adjacent unwatered crop, and
    /// standing inside a dense field makes that binding ambiguous. This is fixture-only world setup (the same class as the
    /// shipped SpreadDirt/SetupBigFarm initializers), never an action call.
    /// </summary>
    private Vector2 SpreadExactlyOneDryCropOnTheFarm(Farm farm)
    {
        GameLocation? emptyCanSetupPreviousLocation = Game1.currentLocation;
        try
        {
            Game1.currentLocation = farm;
            if (!Game1.game1.parseDebugInput("SpreadDirt", null))
                throw new InvalidOperationException("fixture_native_spread_dirt_command_unavailable");
            if (!Game1.game1.parseDebugInput("SpreadSeeds 472", null))
                throw new InvalidOperationException("fixture_native_spread_seeds_command_unavailable");
        }
        finally { Game1.currentLocation = emptyCanSetupPreviousLocation; }
        // The spread has just grown a crop on every diggable tile, the paving included; the doorstep crop and its dirt go
        // before the single dry crop is chosen.
        this.Monitor.Log(FixtureGround.ClearPavedDirt(farm), LogLevel.Info);

        if (CountDryCrops(farm) == 0)
            throw new InvalidOperationException("fixture_native_local_water_crop_empty_can_unwatered_crop_missing");
        Vector2? keptCrop = null;
        foreach (KeyValuePair<Vector2, StardewValley.TerrainFeatures.TerrainFeature> pair in farm.terrainFeatures.Pairs.ToArray())
        {
            if (pair.Value is not StardewValley.TerrainFeatures.HoeDirt { crop: not null } dryDirt
                || !dryDirt.needsWatering() || dryDirt.isWatered())
                continue;
            if (keptCrop is null)
            {
                keptCrop = pair.Key;
                continue;
            }
            farm.terrainFeatures.Remove(pair.Key);
        }
        if (keptCrop is null)
            throw new InvalidOperationException("fixture_native_local_water_crop_empty_can_unwatered_crop_missing");
        if (CountDryCrops(farm) != 1)
            throw new InvalidOperationException("fixture_native_local_water_crop_empty_can_crop_count_unexpected");
        return keptCrop.Value;
    }

    private void InitializeNativeLocalWaterCropFixture(Farmer player, Farm farm)
    {
        WateringCan? availableCan = player.Items.OfType<WateringCan>().FirstOrDefault(candidate => candidate.WaterLeft > 0);
        if (availableCan is null)
        {
            WateringCan suppliedCan = new();
            if (player.addItemToInventory(suppliedCan) is not null)
                throw new InvalidOperationException("fixture_native_local_watering_can_inventory_full");
            availableCan = player.Items.OfType<WateringCan>().FirstOrDefault(candidate => candidate.WaterLeft > 0);
        }
        if (availableCan is null)
            throw new InvalidOperationException("fixture_native_local_watering_can_missing_after_add");
        GameLocation? cropSetupPreviousLocation = Game1.currentLocation;
        try
        {
            Game1.currentLocation = farm;
            // Target-version SpreadSeeds populates only existing HoeDirt.
            // The event-free native-local template starts without dirt, so
            // establish empty native dirt before spreading the dry crop.
            if (!Game1.game1.parseDebugInput("SpreadDirt", null))
                throw new InvalidOperationException("fixture_native_spread_dirt_command_unavailable");
            if (!Game1.game1.parseDebugInput("SpreadSeeds 472", null))
                throw new InvalidOperationException("fixture_native_spread_seeds_command_unavailable");
        }
        finally { Game1.currentLocation = cropSetupPreviousLocation; }
        this.Monitor.Log(FixtureGround.ClearPavedDirt(farm), LogLevel.Info);
        int dryCropCount = farm.terrainFeatures.Pairs.Count(pair => pair.Value is StardewValley.TerrainFeatures.HoeDirt { crop: not null } dirt
            && dirt.needsWatering() && !dirt.isWatered());
        if (dryCropCount == 0)
            throw new InvalidOperationException("fixture_native_local_unwatered_crop_missing");
        this.nativeLocalPlayerFixtureInitialized = true;
        this.Monitor.Log($"GameBuddy native-local-player initialized native water-crop fixture before bridge attachment: watering_can_water={availableCan.WaterLeft}; unwatered_crop_count={dryCropCount}; production alone waters and emits receipt.", LogLevel.Info);
    }
}
