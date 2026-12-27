using System.Globalization;
using GameBuddy.Stardew.Core;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Tools;
using StardewValley.Characters;

namespace GameBuddy.Stardew;

internal sealed partial class ExecutionManager
{
    /// <summary>
    /// WHICH CLAUSE OF A TARGET REFUSAL BROKE, as one closed vocabulary, printed as <c>reason=&lt;clause&gt;</c>.
    ///
    /// <para>
    /// A code that covers one fact names that fact. These codes cover several, so the code alone cannot say which one
    /// refused the request - and a caller reading <c>seed_target_unavailable</c> twenty-one times learned nothing about
    /// the tile. MEASURED <c>round84</c>: twenty-one <c>plant_seed</c> requests, zero successes, every one
    /// <c>seed_target_unavailable</c>. The pack half was never the answer (the pack is asked first and has its own code),
    /// so all twenty-one were one of the five tile clauses and the receipt could not say which.
    /// </para>
    ///
    /// <para>
    /// TWO CLAUSES ARE ONE FACT IN MORE THAN ONE ACTION: <c>soil_not_tilled</c> is "this tile carries no hoe dirt" for
    /// every crop action, and <c>target_id_changed</c> is "the tile is not the one this request named". They are spelled
    /// once, here, so a reader can compare across actions; the rest are each action's own question and stay in its own
    /// words rather than being filed under one umbrella.
    /// </para>
    /// </summary>
    private static class TileTargetRefusalClause
    {
        /// <summary>The evidence field every clause is printed in.</summary>
        internal const string Field = "reason=";

        internal const string SoilNotTilled = "soil_not_tilled";
        internal const string SoilIsIndoorPot = "soil_is_indoor_pot";
        internal const string SoilHasCrop = "soil_has_crop";
        internal const string SeedRejectedBySoil = "seed_rejected_by_soil";
        internal const string NoCrop = "no_crop";
        internal const string CropNeedsNoWater = "crop_needs_no_water";
        internal const string CropAlreadyWatered = "crop_already_watered";
        internal const string CropIsForage = "crop_is_forage";
        internal const string CropNotReady = "crop_not_ready";
        internal const string HarvestMethodNotGrab = "harvest_method_not_grab";
        internal const string FertilizerRejectedBySoil = "fertilizer_rejected_by_soil";
        internal const string PotNotPresent = "pot_not_present";
        internal const string NotACrabPot = "not_a_crab_pot";
        internal const string PotNotOwned = "pot_not_owned";
        internal const string PotAlreadyBaited = "pot_already_baited";
        internal const string MachineNotPresent = "machine_not_present";
        internal const string NotAMachine = "not_a_machine";
        internal const string ItemIsNotSeed = "item_is_not_seed";
        internal const string ItemIsNotSapling = "item_is_not_sapling";
        internal const string ItemIsNotFence = "item_is_not_fence";
        internal const string ItemIsNotBait = "item_is_not_bait";
        internal const string ItemIsNotFertilizer = "item_is_not_fertilizer";
        internal const string TargetIdChanged = "target_id_changed";

        /// <summary>
        /// The request sent NO target identity and named no item, so there was nothing an identity could be computed
        /// from. Named apart from <see cref="TargetIdChanged"/> on purpose: "I could not compute one" and "the one you
        /// named has changed" send a caller to two different corrections, and folding them into one code is the defect
        /// the clause vocabulary exists to refuse.
        /// </summary>
        internal const string TargetIdUnresolved = "target_id_unresolved";
    }

    public LocalExecutionReceipt RequestLocalRefillWateringCan(string requestId, int slot, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        if (this.AdmitLocalExecution(requestId, requestedDeadlineMs, AdmissionActionabilityProfile.General, out string executionId, out long nowMs) is LocalExecutionReceipt admissionRejection)
            return admissionRejection;
        DeclaredToolResolution can = ResolveDeclaredTool(Game1.player.Items, "refill_watering_can");
        if (can.RefusalCode is { } toolRefusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, toolRefusal, DescribeDeclaredToolRefusal(Game1.player.Items, "refill_watering_can", toolRefusal, slot));
        if (Game1.player.Items[can.Slot] is not WateringCan ownedCan || ownedCan.IsBottomless || ownedCan.WaterLeft >= ownedCan.waterCanMax)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "watering_can_not_refillable", $"slot={can.Slot}");
        GameLocation location = Game1.player.currentLocation;
        if (!location.CanRefillWateringCanOnTile(targetX, targetY) || !string.Equals(BuildRefillWateringCanTargetId(location, targetX, targetY), expectedTargetId, StringComparison.Ordinal))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "refill_target_changed", $"target={targetX},{targetY}");
        if (!IsTileWithinChebyshevRadius(Game1.player, targetX, targetY, 1))
        {
            return this.TryBeginToolApproach(
                requestId,
                executionId,
                "refill_watering_can",
                location,
                targetX,
                targetY,
                expectedTargetId,
                (arrivalExecutionId, arrivalRequestId) => this.ExecuteRefillWateringCan(arrivalExecutionId, arrivalRequestId, slot, targetX, targetY, expectedTargetId, requestedDeadlineMs),
                nowMs,
                requestedDeadlineMs);
        }

        return this.ExecuteRefillWateringCan(executionId, requestId, slot, targetX, targetY, expectedTargetId, requestedDeadlineMs);
    }

    private LocalExecutionReceipt ExecuteRefillWateringCan(string executionId, string requestId, int slot, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        if (!TrySelectDeclaredTool(Game1.player, "refill_watering_can", out DeclaredToolSelection selection, out string toolRefusalCode))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, toolRefusalCode, DescribeDeclaredToolRefusal(Game1.player.Items, "refill_watering_can", toolRefusalCode, slot));
        ExecutionState state;
        string reasonCode;
        string evidence;
        bool swingStarted = false;
        try
        {
            if (selection.Tool is not WateringCan wateringCan)
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, $"tool_not_selected:{selection.Category}", $"slot={selection.Slot}");
            if (wateringCan.IsBottomless || wateringCan.WaterLeft >= wateringCan.waterCanMax)
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "watering_can_not_refillable", $"slot={selection.Slot}");
            GameLocation location = Game1.player.currentLocation;
            if (!location.CanRefillWateringCanOnTile(targetX, targetY) || !string.Equals(BuildRefillWateringCanTargetId(location, targetX, targetY), expectedTargetId, StringComparison.Ordinal))
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "refill_target_changed", $"target={targetX},{targetY}");
            int before = wateringCan.WaterLeft;
            int max = wateringCan.waterCanMax;
            float staminaBefore = Game1.player.Stamina;
            // PRICED AS ZERO because the engine's refill branch writes only `WaterLeft` (`WateringCan.cs:155`); no stamina is spent.
            float expectedStaminaCost = 0f;
            // THE FILL RUNS IN `Farmer.useTool`, one frame later, and it dispatches through the actor's CURRENT tool
            // (`Farmer.cs:6804-6809` -> `WateringCan.cs:152-155`). So the can has to STAY in the hand until the swing lands; restoring
            // here would hand the engine the previous tool and it would refill with that. The restore belongs to the settle.
            // The carried suffix names the RESTORE target because the Host requires `tool_restored == tool_before`
            // (`host/src/stardew-completion-contracts.ts:1458-1494`, `:2588-2603`).
            string selectionSuffix = ToolActionEvidence.SelectionSuffix(selection, DescribeToolCategory(selection.PreviousTool));
            LocalManagedSwingSpec swing = new(
                executionId,
                requestId,
                location.NameOrUniqueName,
                targetX,
                targetY,
                expectedTargetId,
                this.revision,
                requestedDeadlineMs,
                "refill_watering_can",
                selection.Slot,
                0,
                staminaBefore,
                expectedStaminaCost,
                before.ToString(CultureInfo.InvariantCulture),
                selectionSuffix,
                new HashSet<Vector2>(),
                selection.PreviousSlot,
                null,
                null,
                SettleRefillWateringCan);
            if (!StartManagedToolSwing(targetX, targetY, 0))
            {
                RestoreToolSelection(Game1.player, selection);
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "tool_swing_did_not_start",
                    $"target={expectedTargetId};can={wateringCan.QualifiedItemId};water_before={before.ToString(CultureInfo.InvariantCulture)};water_max={max.ToString(CultureInfo.InvariantCulture)}");
            }

            swingStarted = true;
            this.slots.ToolSwing.Assign(swing);
            evidence = $"target={expectedTargetId};can={wateringCan.QualifiedItemId};water_before={before};water_max={max};stamina_before={staminaBefore.ToString("0.####", CultureInfo.InvariantCulture)};expected_stamina_cost={expectedStaminaCost.ToString("0.####", CultureInfo.InvariantCulture)}";
            (state, reasonCode) = (ExecutionState.Accepted, "tool_swing_started");
        }
        finally
        {
            // ONLY THE PATH WHERE NO SWING STARTED PUTS THE PREVIOUS HAND BACK; the landed swing restores in its own settle.
            if (!swingStarted) RestoreToolSelection(Game1.player, selection);
        }
        evidence += $";{SelectionSuffix(selection)}";
        return this.RememberTerminal(requestId, executionId, state, reasonCode, evidence);
    }

    /// <summary>
    /// What a landed refill did: the can came back full, in the hand the request filled. Read HERE, after <c>UsingTool</c> cleared,
    /// because the fill itself runs in the engine's own <c>useTool</c> frame.
    /// </summary>
    private ManagedSwingSettlement SettleRefillWateringCan(ExecutionManager manager, LocalManagedSwingSpec swing)
    {
        GameLocation? location = Game1.getLocationFromName(swing.Location);
        WateringCan? can = swing.PreviousSlot >= 0 && swing.PreviousSlot < Game1.player.Items.Count
            ? Game1.player.Items[swing.PreviousSlot] as WateringCan
            : null;
        bool canStillInHand = can is not null;
        int before = int.TryParse(swing.Before, NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsed) ? parsed : -1;
        int max = can?.waterCanMax ?? -1;
        int after = can?.WaterLeft ?? -1;
        (ExecutionState state, string reason) = RefillSettlement.Verdict(before, after, max, canStillInHand);
        float staminaAfter = Game1.player.Stamina;
        float staminaDelta = staminaAfter - swing.StaminaBefore;
        string evidence = $"target={swing.Target};can={can?.QualifiedItemId ?? "none"};water_before={before.ToString(CultureInfo.InvariantCulture)};water_after={after.ToString(CultureInfo.InvariantCulture)};water_max={max.ToString(CultureInfo.InvariantCulture)};stamina_before={swing.StaminaBefore.ToString("0.####", CultureInfo.InvariantCulture)};stamina_after={staminaAfter.ToString("0.####", CultureInfo.InvariantCulture)};stamina_delta={staminaDelta.ToString("0.####", CultureInfo.InvariantCulture)};expected_stamina_cost={swing.ExpectedStaminaCost.ToString("0.####", CultureInfo.InvariantCulture)};{swing.Detail}";
        return new ManagedSwingSettlement(state, reason, evidence, new List<Vector2>());
    }

    /// <summary>
    /// Water one crop, walking to it first - and ANSWER THE CAN BEFORE THAT WALK.
    ///
    /// <para>
    /// The can's water is spent by the swing, so a can that is already empty cannot water ANY of the tiles a plan has
    /// left. The seam asks a gate before the approach leg is armed, so the empty can is answered there and no walk is
    /// bought for it. MEASURED `round92`, `plan_534` (30 nodes): the can ran dry at `n21` and `n22`..`n30` each walked to
    /// their tile and were refused `watering_can_empty` - nine walks for one fact the plan knew when it was written. The
    /// body keeps its own check, because a request admitted before the walk may have waited through one.
    /// <para>
    /// SHE NAMES THE TILE, THE EXECUTOR NAMES THE CROP. `round99` (`game-1795514126213`): the block she read said `可收的
    /// 作物 (33,16)` while `cropTargets` published no row for that tile, so the only way to water it was to retype an
    /// identity nothing on the page carried. The intent - THIS tile - is hers and stays in the request; the identity is
    /// read from the LIVE tile when the gate opens, because that is the only reading that can be true when she swings.
    /// </para>
    /// </summary>
    public LocalExecutionReceipt RequestLocalWaterCrop(string requestId, int targetX, int targetY, string expectedTargetId, int charge, long requestedDeadlineMs)
    {
        // Read ONCE, before the gate can mint: it is the receipt's `targetId_source`, and an absent request must not start
        // reporting itself as the caller's after the body answered for it.
        bool resolvedAtExecution = string.IsNullOrWhiteSpace(expectedTargetId);
        // THE SETTLING OVERLOAD, because this gate may answer "this tile already holds the outcome" - the simple
        // refusal-returning overload can only say yes or no, and the settlement it read had nowhere to go but the walk.
        return this.RequestLocalTileTarget(
            "water_crop", requestId, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            gate: location =>
            {
                if (resolvedAtExecution)
                {
                    if (!TryMintTileTargetAtExecution("water_crop", location, targetX, targetY, out string minted, out TileTargetRefusal unnamed))
                        return TileTargetGate.Refused(unnamed);
                    expectedTargetId = minted;
                }
                if (DescribeWaterCropRefusal(location, targetX, targetY, expectedTargetId, out _, out string? settledBy) is { } refusal)
                    return TileTargetGate.Refused(refusal);
                // THE TILE THAT ALREADY HOLDS THE OUTCOME IS ANSWERED HERE, BEFORE SHE WALKS TO IT. MEASURED
                // `multiplayer-loop-e8cadd54` day 6: 81 waterings, fourteen of them tiles she had watered herself minutes
                // earlier - the row said `watered: true`, this gate agreed there was nothing to do, and it still sent her
                // over to learn it (the settlement was read into `out _, out _` and thrown away). A settlement answered at
                // admission never walks, which is the whole difference between "nothing to do" and "walk and hear it".
                if (settledBy is not null)
                    // THE DECLARATION MINTS THE WARRANT, and the helper is the one place that asks it: it answers the
                    // settlement only while `water_crop`'s row still claims its work takes the addressed row out of the
                    // world. If that claim is ever withdrawn the site REFUSES by name instead of settling on a warrant the
                    // catalogue no longer backs.
                    return TileTargetGate.SettledIfConsumed(
                        "water_crop",
                        ExecutionState.Succeeded,
                        settledBy == "engine_flag:hoedirt=iswatered"
                            ? TileTargetRefusalClause.CropAlreadyWatered
                            : TileTargetRefusalClause.CropNeedsNoWater,
                        // TWO FACTS, TWO FIELDS: the settlement prints the declaration's warrant (`settled_by=consumes:…`,
                        // appended by the helper) and beside it the engine read that made this tile the answer, so a reader
                        // of the receipt can still see the reading rather than only the claim.
                        $"location={location.NameOrUniqueName};target={targetX},{targetY};before_watered=true;engine_read={settledBy}",
                        new TileTargetRefusal("water_crop_settlement_undeclared", $"tile={targetX},{targetY}"));
                return DescribeEmptyWateringCanRefusal() is { } emptyCan
                    ? TileTargetGate.Refused(emptyCan)
                    : TileTargetGate.Resolved(targetX, targetY);
            },
            authorize: this.AuthorizeActorOnReadyWorld,
            inReach: IsCropTargetInRange,
            charge: charge,
            execute: (executionId, admittedRequestId) => this.ExecuteWaterCrop(executionId, admittedRequestId, targetX, targetY, expectedTargetId, charge, requestedDeadlineMs, resolvedAtExecution));
    }

    /// <summary>
    /// What makes the can this action will swing unable to water, asked WITHOUT selecting it - the selection belongs to the
    /// body, which runs after the walk.
    ///
    /// <para>
    /// The resolution is <see cref="ResolveDeclaredTool"/>, which mutates nothing and ranks the pack exactly as the
    /// selection does, so the can answered about here is the can the swing will use. A pack that resolves no can at all is
    /// left to the body: its refusal is `tool_not_owned:watering_can` and only the selection holds the facts it publishes.
    /// </para>
    /// </summary>
    private static TileTargetRefusal? DescribeEmptyWateringCanRefusal()
    {
        DeclaredToolResolution resolution = ResolveDeclaredTool(Game1.player.Items, "water_crop");
        return resolution.RefusalCode is null
            && Game1.player.Items[resolution.Slot] is WateringCan can
            && DescribeEmptyWateringCan(can, resolution.Slot) is { } evidence
                ? new TileTargetRefusal("watering_can_empty", evidence)
                : null;
    }

    /// <summary>
    /// The empty-can evidence when the can cannot water - its water is spent and nothing the actor carries waters for free -
    /// or null when it can.
    ///
    /// ONE SPELLING FOR THE TWO READERS, the gate that answers before the walk and the body that answers after one, so a
    /// refusal cannot say the can is empty in the place the body says it is full.
    /// </summary>
    private static string? DescribeEmptyWateringCan(WateringCan wateringCan, int slot) =>
        wateringCan.WaterLeft <= 0 && !Game1.player.hasWateringCanEnchantment
            ? $"water_left={wateringCan.WaterLeft.ToString(CultureInfo.InvariantCulture)};slot={slot.ToString(CultureInfo.InvariantCulture)}"
            : null;

    /// <summary>
    /// What makes this tile a place the actor can water: the crop is there, it is the one the request named, and it is dry.
    /// The gate asks it before the walk and the body asks it again after one.
    /// </summary>
    /// <param name="settledBy">
    /// The engine read that says the tile ALREADY holds the outcome, or null when there is watering to do. It is an
    /// out-parameter rather than a refusal because the gate must let an already-watered tile THROUGH: measured
    /// `multiplayer-loop-4b46f215`, twenty-three `crop_target_unavailable` refusals in a row, and a settlement answered at
    /// admission never reaches the body that mints the receipt.
    /// </param>
    private static TileTargetRefusal? DescribeWaterCropRefusal(
        GameLocation location, int targetX, int targetY, string expectedTargetId, out StardewValley.TerrainFeatures.HoeDirt? dirt, out string? settledBy)
    {
        dirt = null;
        settledBy = null;
        string tile = $"target={targetX},{targetY}";
        if (!location.terrainFeatures.TryGetValue(new Vector2(targetX, targetY), out StardewValley.TerrainFeatures.TerrainFeature? feature)
            || feature is not StardewValley.TerrainFeatures.HoeDirt soil)
            return new TileTargetRefusal("crop_target_unavailable", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.SoilNotTilled}");
        dirt = soil;
        if (dirt.crop is null)
            return new TileTargetRefusal("crop_target_unavailable", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.NoCrop}");
        // A CALLER'S ID IS COMPARED, AND BOTH SIDES ARE PRINTED. An id she sent is a claim about which crop is on this
        // tile, and a tile that now holds a different one is `water_crop_target_changed:<expected>:<found>` - the reading a
        // caller acts on by re-observing, rather than a code that says only that something was wrong (`round99`'s scope:
        // intent from her, identity from the executor, and the receipt states which half answered).
        string liveTargetId = BuildCropTargetId(location, targetX, targetY, dirt.crop.netSeedIndex.Value, dirt.crop.indexOfHarvest.Value);
        if (!string.Equals(liveTargetId, expectedTargetId, StringComparison.Ordinal))
            return new TileTargetRefusal(
                $"water_crop_target_changed:{expectedTargetId}:{liveTargetId}",
                $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.TargetIdChanged};expected={expectedTargetId};found={liveTargetId}");
        // THE TILE THAT ALREADY HOLDS THE OUTCOME is not a refusal here: the body turns this into a succeeded receipt.
        settledBy = SettledWateringEngineFlag(dirt);
        return null;
    }

    /// <summary>
    /// The engine read that says this crop wants no water today, or null when it does.
    ///
    /// <para>
    /// TWO CLAUSES, ONE QUESTION: `isWatered` is the flag this action sets, and `needsWatering` is the engine's own
    /// "would watering do anything" - a fully grown crop answers false to the second, so a settlement that read only the
    /// flag would report work for a crop that is finished.
    /// </para>
    /// </summary>
    private static string? SettledWateringEngineFlag(StardewValley.TerrainFeatures.HoeDirt dirt)
    {
        if (dirt.isWatered()) return "engine_flag:hoedirt=iswatered";
        if (!dirt.needsWatering()) return "engine_flag:hoedirt.needsWatering=false";
        return null;
    }


    private LocalExecutionReceipt ExecuteWaterCrop(string executionId, string requestId, int targetX, int targetY, string expectedTargetId, int charge, long requestedDeadlineMs, bool resolvedAtExecution)
    {
        StardewValley.GameLocation location = Game1.player.currentLocation;
        // THE SAME PREDICATE THE GATE ASKED. This body runs after a walk the request was admitted for, so the world has
        // had the whole walk to move - and the reading is taken again from the one function, never trusted from the
        // gate that answered before it.
        if (DescribeWaterCropRefusal(location, targetX, targetY, expectedTargetId, out StardewValley.TerrainFeatures.HoeDirt? resolved, out string? settledBy) is { } refusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, refusal.ReasonCode, refusal.Evidence);
        StardewValley.TerrainFeatures.HoeDirt dirt = resolved!;
        // WORK THAT IS ALREADY DONE IS THE OUTCOME. MEASURED `multiplayer-loop-4b46f215`: twenty-three `crop_target_unavailable`
        // refusals in a row, and twenty-three of the twenty-four in that run came 45-50 seconds after her OWN success on the
        // same tile - the row published `watered: true` and she re-watered the field anyway. The postcondition already holds,
        // so the receipt says `succeeded` with the engine read that proves it, in the same shape `soil_already_tilled` uses.
        if (settledBy is not null)
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Succeeded,
                settledBy == "engine_flag:hoedirt=iswatered" ? TileTargetRefusalClause.CropAlreadyWatered : TileTargetRefusalClause.CropNeedsNoWater,
                $"location={location.NameOrUniqueName};target={targetX.ToString(CultureInfo.InvariantCulture)},{targetY.ToString(CultureInfo.InvariantCulture)};before_watered=true;{TileTargetSettledBy.EvidenceField}{TileTargetSettledBy.ConsumesFor("water_crop")}");
        if (!TrySelectDeclaredTool(Game1.player, "water_crop", out DeclaredToolSelection selection, out string toolRefusalCode))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, toolRefusalCode, DescribeDeclaredToolRefusal(Game1.player.Items, "water_crop", toolRefusalCode));
        Dictionary<string, string> evidence = ToolActionEvidence.SelectionFacts(selection);
        ExecutionState state;
        // Whether this use actually did its work, decided where the verdict is decided: the `finally` cannot read
        // `state` (it may never have been assigned) and "did the tool work" is the one fact the hand depends on.
        bool worked = false;
        string reasonCode;
        try
        {
            if (selection.Tool is not WateringCan wateringCan)
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, $"tool_not_selected:{selection.Category}", $"slot={selection.Slot}");
            if (DescribeEmptyWateringCan(wateringCan, selection.Slot) is { } empty)
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "watering_can_empty", empty);
            if (RefuseToolCharge(charge, wateringCan, Game1.player, targetX, targetY) is { } chargeRefusal)
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, chargeRefusal, $"target={targetX},{targetY};charge={charge};max={ToolChargeCeiling(wateringCan)}");

            LocalCropWateringSpec specification = new(executionId, requestId, location.NameOrUniqueName, targetX, targetY, expectedTargetId, dirt.crop.netSeedIndex.Value ?? dirt.crop.indexOfHarvest.Value ?? "unknown", this.revision, requestedDeadlineMs);
            bool beforeWatered = dirt.isWatered();
            int beforeWater = wateringCan.WaterLeft;
            // The one charged native use, bracketed by the same reading: `WateringCan.DoFunction` walks the engine's own
            // rectangle (`WateringCan.cs:152,154`), so the watered tiles are measured over the scan box rather than
            // derived from the charge. The named crop's own read below stays the COMPLETION condition.
            HashSet<Vector2> wateredBefore = AreaToolFootprint.Observe(targetX, targetY, tile => location.GetHoeDirtAtTile(tile) is { } scanDirt && scanDirt.isWatered());
            float staminaBefore = Game1.player.Stamina;
            // PRICED BEFORE THE NATIVE CALL, like every tool family: a swing can grant the level this formula reads,
            // and the engine charges the level the actor held when it swung. See `ExecuteBreakRock` for the measured
            // case (`round73`: 270 -> 268 charged 2.0 against a printed 1.9).
            float expectedStaminaCost = wateringCan.IsEfficient ? 0f : 2f * (charge + 1) - (Game1.player.FarmingLevel * 0.1f);
            // THE SWING IS THE ENGINE'S: the use is lit here and answered on a later frame, because `WateringCan.DoFunction` runs
            // from the engine's own swing frames. Everything the terminal needs is taken NOW - the frame after the landing
            // describes the tick after the use rather than the use that landed - and the verdict itself is
            // `CropWaterSettlement.Verdict`, which is pure so it can be tested where the engine's sprite cannot load.
            int waterExpectedCost = wateringCan.IsBottomless ? 0 : charge + 1;
            LocalManagedSwingSpec swing = new(
                executionId,
                requestId,
                specification.Location,
                targetX,
                targetY,
                expectedTargetId,
                this.revision,
                requestedDeadlineMs,
                "water_crop",
                Game1.player.CurrentToolIndex,
                charge,
                staminaBefore,
                expectedStaminaCost,
                beforeWatered ? CropWaterSettlement.Watered : "dry",
                beforeWater.ToString(CultureInfo.InvariantCulture),
                wateredBefore,
                Game1.player.CurrentToolIndex,
                null,
                null,
                SettleWaterCrop,
                ToolActionEvidence.SettlementSelection(selection, restored: false));
            if (!StartManagedToolSwing(targetX, targetY, charge))
            {
                reasonCode = "tool_swing_did_not_start";
                evidence["target"] = expectedTargetId;
                evidence["tile"] = $"{targetX.ToString(CultureInfo.InvariantCulture)},{targetY.ToString(CultureInfo.InvariantCulture)}";
                evidence["charge_requested"] = charge.ToString(CultureInfo.InvariantCulture);
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, reasonCode,
                    ToolActionEvidence.Compose(ToolActionEvidence.WaterCrop, evidence));
            }

            worked = true;
            this.slots.ToolSwing.Assign(swing);
            evidence["targetId_source"] = TargetIdSource(resolvedAtExecution);
            evidence["targetId_kind"] = TargetIdKind("water_crop");
            evidence["target"] = expectedTargetId;
            evidence["tile"] = $"{targetX.ToString(CultureInfo.InvariantCulture)},{targetY.ToString(CultureInfo.InvariantCulture)}";
            evidence["before_watered"] = beforeWatered.ToString().ToLowerInvariant();
            evidence["water_before"] = beforeWater.ToString(CultureInfo.InvariantCulture);
            evidence["water_expected_cost"] = waterExpectedCost.ToString(CultureInfo.InvariantCulture);
            evidence["stamina_before"] = staminaBefore.ToString("0.####", CultureInfo.InvariantCulture);
            evidence["expected_stamina_cost"] = expectedStaminaCost.ToString("0.####", CultureInfo.InvariantCulture);
            evidence["charge_requested"] = charge.ToString(CultureInfo.InvariantCulture);
            evidence["window"] = AreaToolFootprint.Window(targetX, targetY);
            state = ExecutionState.Accepted;
            reasonCode = "tool_swing_started";
        }
        finally
        {
            // THE CAN STAYS IN HER HAND WHEN THE TILE TOOK THE WATER. A refused use puts back what she was holding, and
            // only that path writes `tool_restored`, so the field says what actually happened.
            if (RestoreRefusedTool(worked, selection) is { } handAfterRefusal) evidence["tool_restored"] = handAfterRefusal;
        }
        return this.RememberTerminal(requestId, executionId, state, reasonCode,
            ToolActionEvidence.Compose(ToolActionEvidence.WaterCrop, evidence));
    }

    /// <summary>
    /// What a landed watering swing did: the crop tile the engine wrote, the tiles around it that turned watered since the scan
    /// taken when the swing was lit, the can's own water and the stamina the swing cost. Read HERE, after <c>UsingTool</c> cleared.
    /// </summary>
    private static ManagedSwingSettlement SettleWaterCrop(ExecutionManager manager, LocalManagedSwingSpec swing)
    {
        StardewValley.GameLocation? location = Game1.getLocationFromName(swing.Location);
        StardewValley.TerrainFeatures.HoeDirt? dirt = location?.GetHoeDirtAtTile(new Vector2(swing.TargetX, swing.TargetY));
        bool beforeWatered = string.Equals(swing.Before, CropWaterSettlement.Watered, StringComparison.Ordinal);
        bool afterWatered = dirt?.isWatered() ?? false;
        HashSet<Vector2> wateredAfter = AreaToolFootprint.Observe(
            swing.TargetX,
            swing.TargetY,
            scanTile => location?.GetHoeDirtAtTile(scanTile) is { } scanDirt && scanDirt.isWatered());
        List<Vector2> changed = AreaToolFootprint.Changed(swing.ScanBefore, wateredAfter);
        WateringCan? can = swing.PreviousSlot >= 0 && swing.PreviousSlot < Game1.player.Items.Count
            ? Game1.player.Items[swing.PreviousSlot] as WateringCan
            : null;
        int waterBefore = int.TryParse(swing.Detail, NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsed) ? parsed : -1;
        int waterAfter = can?.WaterLeft ?? -1;
        bool waterConsumed = can is not null && (can.IsBottomless || waterAfter < waterBefore || Game1.player.hasWateringCanEnchantment);
        (ExecutionState state, string reason) = CropWaterSettlement.Verdict(beforeWatered, afterWatered, TileTargetRefusalClause.CropAlreadyWatered);
        string evidence = ToolActionEvidence.FormatWaterCropSettlement(
            swing, beforeWatered, afterWatered, waterBefore, waterAfter, waterConsumed,
            can?.IsBottomless == true ? 0 : swing.Charge + 1, changed);
        return new ManagedSwingSettlement(state, reason, evidence, changed);
    }

    /// <summary>
    /// ONE CROP TILE, ONE HARVEST REQUEST: the crop's own <c>harvestMethod</c> decides which native path answers it.
    ///
    /// <para>
    /// WHY ONE ID AND TWO BODIES. `cropTargets` publishes ONE row per `HoeDirt`+`Crop`, and that row's
    /// <c>harvestMethod</c> is a fact about the crop standing there: `Grab` means the engine answers a hand pick
    /// (`HoeDirt.performUseAction`) and `Scythe` means a `MeleeWeapon` sweep takes it (`HoeDirt.performToolAction`). A
    /// CALLER THAT HAS TO READ THAT FIELD AND THEN PICK BETWEEN TWO ACTION NAMES has been handed the engine's class
    /// hierarchy to reverse-engineer - measured 2026-12-04, one crop was `harvest_crop` or `scythe_crop` depending on a
    /// word the action list did not publish. So the id stays one and the dispatch is here, on the LIVE tile.
    /// </para>
    /// <para>
    /// EVERY REFUSAL THE TWO NAMES KNEW SURVIVES ITS OWN HALF. A scythe-method crop with no scythe in the pack is still
    /// `tool_not_owned:scythe`, a dead crop still settles as `dead_crop_cleared` and promises no item, an immature crop is
    /// still refused BY NAME instead of being cut, and the two bodies keep their own reason codes - the words are facts
    /// about which native path answered, and renaming them would break every receipt a run was graded on.
    /// </para>
    /// <para>
    /// BOTH HALVES GO THROUGH THE ONE TILE-TARGET SEAM, and that is why this is one body rather than a dispatcher above
    /// two: the walk, the ring, the in-reach test and the re-ask after the walk are the seam's, and a second funnel would
    /// be a second order of refusals for the same act. The route picks the GATE (which refusals this tile owes) and the
    /// EXECUTION body (which native call answers it); the seam picks everything else.
    /// </para>
    /// </summary>
    public LocalExecutionReceipt RequestLocalHarvestCrop(string requestId, int targetX, int targetY, string expectedQualifiedHarvestItemId, string expectedTargetId, long requestedDeadlineMs)
    {
        // THE SAME SWAP AS `water_crop`'s: the tile is her intent, the identity is the executor's answer. Measured
        // `round99`: `harvestTargets` was `[]` while the block named a ripe crop nine to thirty-five tiles away, so a
        // plan that walked there first then harvested had no id to carry and could not be written at all.
        bool resolvedAtExecution = string.IsNullOrWhiteSpace(expectedTargetId);
        HarvestCropRoute route = HarvestCropRouteAt(targetX, targetY);
        return this.RequestLocalTileTarget(
            "harvest_crop", requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            authorize: this.AuthorizeActorOnReadyWorld,
            // THE GATE IS TWO GATES BECAUSE THE TWO HALVES OWE DIFFERENT REFUSALS, and the seam asks whichever one the
            // route names before it walks: the hand pick its tile state, the scythe its own tool and its own admission.
            gate: location =>
            {
                if (route == HarvestCropRoute.Scythe)
                {
                    // THE TOOL FIRST, as this half has always asked it: a pack with no scythe answers
                    // `tool_not_owned:scythe` before the tile is even read, so the caller learns the repair rather than
                    // a statement about a crop it could not have taken anyway.
                    if (ResolveDeclaredTool(Game1.player.Items, "harvest_crop").RefusalCode is { } toolRefusal)
                        return new TileTargetRefusal(toolRefusal, DescribeDeclaredToolRefusal(Game1.player.Items, "harvest_crop", toolRefusal));
                    if (!resolvedAtExecution) return null;
                    if (!TryMintTileTargetAtExecution("harvest_crop", location, targetX, targetY, out string scytheTargetId, out TileTargetRefusal unminted))
                        return unminted;
                    if (location.terrainFeatures.TryGetValue(new Vector2(targetX, targetY), out StardewValley.TerrainFeatures.TerrainFeature? scytheFeature)
                        && scytheFeature is StardewValley.TerrainFeatures.HoeDirt scytheDirt
                        && scytheDirt.crop is { } scytheCrop
                        && !ScytheCropTarget(
                            hasCrop: true,
                            forageCrop: scytheCrop.forageCrop.Value,
                            readyForHarvest: scytheDirt.readyForHarvest(),
                            harvestMethod: scytheCrop.GetHarvestMethod(),
                            dead: scytheCrop.dead.Value,
                            out _))
                    {
                        return new TileTargetRefusal(
                            $"scythe_crop_target_not_ready:{TileOccupantKind.Crop}:{TileTargetMint.RefusedByAdmission}",
                            $"found={TileOccupantKind.Crop};reason={TileTargetMint.RefusedByAdmission}");
                    }
                    expectedTargetId = scytheTargetId;
                    return null;
                }
                if (resolvedAtExecution)
                {
                    if (!TryMintTileTargetAtExecution("harvest_crop", location, targetX, targetY, out string handTargetId, out TileTargetRefusal unnamed))
                        return unnamed;
                    expectedTargetId = handTargetId;
                }
                return DescribeHarvestCropRefusal(location, targetX, targetY, expectedTargetId, out _, out _);
            },
            inReach: IsCropTargetInRange,
            execute: (executionId, admittedRequestId) => route == HarvestCropRoute.Scythe
                ? this.ExecuteScytheCrop(executionId, admittedRequestId, targetX, targetY, expectedTargetId, requestedDeadlineMs)
                : this.ExecuteHarvestCrop(executionId, admittedRequestId, targetX, targetY, expectedQualifiedHarvestItemId, expectedTargetId, requestedDeadlineMs, resolvedAtExecution));
    }

    /// <summary>
    /// WHICH NATIVE PATH ONE CROP ROW OWES, as ONE decision read before the seam and asserted by the boundary gate.
    ///
    /// <para>
    /// A DEAD CROP IS THE SCYTHE'S even when its data says `Grab`: `HoeDirt.performToolAction`'s second branch
    /// (HoeDirt.cs:732-735) fires on <c>crop.dead</c> alone, any method, no readiness test, and it is the ONLY way a tile
    /// that went out of season can be cleared (`Crop.newDay` kills it, Crop.cs:835-839). Nothing else on the surface can.
    /// </para>
    /// </summary>
    internal static HarvestCropRoute HarvestCropRouteOf(StardewValley.GameData.Crops.HarvestMethod harvestMethod, bool dead) =>
        dead || harvestMethod == StardewValley.GameData.Crops.HarvestMethod.Scythe
            ? HarvestCropRoute.Scythe
            : HarvestCropRoute.Grab;

    /// <summary>
    /// The route the tile names RIGHT NOW, read before the request is admitted. Nothing standing there - an untilled tile,
    /// an empty one, a world that is not ready - answers the hand pick, because that half owns the refusals for every
    /// state that is not a crop (`harvest_target_unavailable`, `world_not_ready`) and this read must not invent one.
    /// </summary>
    private static HarvestCropRoute HarvestCropRouteAt(int targetX, int targetY) =>
        Game1.player?.currentLocation is { } location
        && location.terrainFeatures.TryGetValue(new Vector2(targetX, targetY), out StardewValley.TerrainFeatures.TerrainFeature? feature)
        && feature is StardewValley.TerrainFeatures.HoeDirt { crop: { } crop }
            ? HarvestCropRouteOf(crop.GetHarvestMethod(), crop.dead.Value)
            : HarvestCropRoute.Grab;
    /// <summary>
    /// What makes this tile a place the actor can harvest: a living crop, ready, that the engine harvests by hand, and
    /// the one the request named. One predicate for the gate and the body.
    /// </summary>
    private static TileTargetRefusal? DescribeHarvestCropRefusal(
        GameLocation location, int targetX, int targetY, string expectedTargetId,
        out StardewValley.TerrainFeatures.HoeDirt? dirt, out StardewValley.Crop? crop)
    {
        dirt = null;
        crop = null;
        string tile = $"target={targetX},{targetY}";
        if (!location.terrainFeatures.TryGetValue(new Vector2(targetX, targetY), out StardewValley.TerrainFeatures.TerrainFeature? feature)
            || feature is not StardewValley.TerrainFeatures.HoeDirt soil)
            return new TileTargetRefusal("harvest_target_unavailable", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.SoilNotTilled}");
        dirt = soil;
        crop = soil.crop;
        if (crop is null)
            return new TileTargetRefusal("harvest_target_unavailable", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.NoCrop}");
        if (crop.forageCrop.Value)
            return new TileTargetRefusal("harvest_target_unavailable", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.CropIsForage}");
        if (!dirt.readyForHarvest())
            return new TileTargetRefusal("harvest_target_unavailable", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.CropNotReady}");
        if (crop.GetHarvestMethod() != StardewValley.GameData.Crops.HarvestMethod.Grab)
            return new TileTargetRefusal("harvest_target_unavailable", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.HarvestMethodNotGrab}");
        // THE SAME TWO SIDES AS `water_crop`: a stated id names a particular crop, and a tile that now holds another one is
        // `harvest_crop_target_changed:<expected>:<found>` - the repair is to look again, not to retry this address.
        string liveTargetId = BuildCropTargetId(location, targetX, targetY, crop.netSeedIndex.Value, crop.indexOfHarvest.Value);
        return string.Equals(liveTargetId, expectedTargetId, StringComparison.Ordinal)
            ? null
            : new TileTargetRefusal($"harvest_crop_target_changed:{expectedTargetId}:{liveTargetId}", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.TargetIdChanged};expected={expectedTargetId};found={liveTargetId}");
    }

    internal static bool MatchesExpectedHarvestItem(string? expectedQualifiedHarvestItemId, string actualQualifiedHarvestItemId) =>
        string.IsNullOrWhiteSpace(expectedQualifiedHarvestItemId)
        || string.Equals(actualQualifiedHarvestItemId, expectedQualifiedHarvestItemId, StringComparison.Ordinal);

    private LocalExecutionReceipt ExecuteHarvestCrop(string executionId, string requestId, int targetX, int targetY, string expectedQualifiedHarvestItemId, string expectedTargetId, long requestedDeadlineMs, bool resolvedAtExecution)
    {
        StardewValley.GameLocation location = Game1.player.currentLocation;
        Vector2 tile = new(targetX, targetY);
        // THE SAME PREDICATE THE GATE ASKED, after the walk.
        if (DescribeHarvestCropRefusal(location, targetX, targetY, expectedTargetId, out StardewValley.TerrainFeatures.HoeDirt? resolvedDirt, out StardewValley.Crop? resolvedCrop) is { } refusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, refusal.ReasonCode, refusal.Evidence);
        StardewValley.TerrainFeatures.HoeDirt dirt = resolvedDirt!;
        StardewValley.Crop crop = resolvedCrop!;
    // HoeDirt.performUseAction promotes the `(W)66` scythe to a scythe
    // harvest even for a crop whose data says Grab (HoeDirt.cs:484-487). This
    // narrow action exposes only the ordinary native Grab path, so reject that
    // override.
    if (Game1.player.CurrentTool is StardewValley.Tool selectedTool
        && selectedTool.isScythe()
        && string.Equals(selectedTool.ItemId, "66", StringComparison.Ordinal))
        return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "golden_scythe_grab_override",
            $"tool={selectedTool.QualifiedItemId};slot={Game1.player.CurrentToolIndex}");

    StardewValley.Item harvestItem;
    try
    {
        harvestItem = StardewValley.ItemRegistry.Create(crop.indexOfHarvest.Value, 1);
    }
    catch (Exception)
    {
        return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "harvest_item_unavailable", $"target={targetX},{targetY}");
    }
    if (!MatchesExpectedHarvestItem(expectedQualifiedHarvestItemId, harvestItem.QualifiedItemId))
        return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "harvest_target_changed", $"target={targetX},{targetY}");
    string resolvedQualifiedHarvestItemId = harvestItem.QualifiedItemId;
    // THE PACK MUST TAKE EVERY QUALITY THE ROLL CAN LAND ON, not the one quality this placeholder item
    // happens to carry. `harvestItem` comes from `ItemRegistry.Create(id, 1)` and is therefore always
    // normal, while `Crop.harvest` rolls quality from farming level and fertilizer (Crop.cs:562-578) and
    // `Item.canStackWith` refuses a different quality (Item.cs:738). Asking about quality 0 admitted a
    // harvest whose gold roll had no stack to land in; the native add then answered false (Crop.cs:623),
    // showed the red "Inventory Full" message (Crop.cs:673-676), and the postcondition below graded the
    // untouched crop as `crop_harvest_postcondition_unavailable`/Uncertain. The refusal is deterministic
    // and precedes the native call, so it is `Rejected`, and it names the qualities that have nowhere to go.
    StardewValley.GameData.Crops.CropData? cropData = crop.GetData();
    HarvestCapacityVerdict capacity = HarvestQualityCapacity.Evaluate(
        resolvedQualifiedHarvestItemId,
        harvestItem.Stack,
        Game1.player.MaxItems,
        HarvestQualityCapacity.ReachableQualities(cropData?.HarvestMinQuality, cropData?.HarvestMaxQuality),
        ReadHarvestPack(Game1.player));
    if (!capacity.Admitted)
    {
        return this.RememberTerminal(
            requestId,
            executionId,
            ExecutionState.Rejected,
            "inventory_full",
            $"item={resolvedQualifiedHarvestItemId};refused_qualities={QualityList(capacity.RefusedQualities)};admitted_qualities={QualityList(capacity.AdmittedQualities)}");
    }

    bool regrowsAfterHarvest = crop.RegrowsAfterHarvest();
    string cropId = crop.netSeedIndex.Value ?? crop.indexOfHarvest.Value ?? "unknown";
    int inventoryBefore = Game1.player.Items.Sum(item => item?.QualifiedItemId == resolvedQualifiedHarvestItemId ? item.Stack : 0);
    int phaseBefore = crop.currentPhase.Value;
    int dayOfPhaseBefore = crop.dayOfCurrentPhase.Value;
    LocalCropHarvestingSpec specification = new(executionId, requestId, location.NameOrUniqueName, targetX, targetY, expectedTargetId, cropId, resolvedQualifiedHarvestItemId, regrowsAfterHarvest, this.revision, requestedDeadlineMs);
    // HoeDirt.performUseAction is the target-version native grab-harvest
    // route. It dispatches Crop.harvest and, only when that native method
    // says the crop is non-regrowing, invokes native destroyCrop itself.
    // Do not reproduce either inventory or terrain mutation here.
    // This outer native wrapper returns true only when it destroyed a
    // non-regrowing crop. A successful regrow harvest deliberately falls
    // through to its pre-harvest readiness result (normally false), so its
    // receipt must rely on the separate inventory and phase postconditions.
    // WHAT QUALITY the harvest produced.
    //
    // The engine tracks quality per item (`Object.Quality`: 0 normal, 1 silver, 2 gold, 4 iridium) and it decides the
    // shipping value and whether an item is worth keeping - but this receipt reported only the crop id, so the
    // companion could not tell a gold cauliflower from a plain one (asked directly on 2026-10-18: "do items have
    // quality differences, and can the agent know?"). Counting per quality before and after names exactly what THIS
    // harvest added, without assuming the inventory was empty.
    Dictionary<int, int> CountQualities()
    {
        var counts = new Dictionary<int, int>();
        foreach (StardewValley.Item? item in Game1.player.Items)
        {
            if (item is not StardewValley.Object produced
                || !string.Equals(produced.QualifiedItemId, resolvedQualifiedHarvestItemId, StringComparison.Ordinal))
                continue;
            counts[produced.Quality] = (counts.TryGetValue(produced.Quality, out int held) ? held : 0) + produced.Stack;
        }
        return counts;
    }
    Dictionary<int, int> qualityBefore = CountQualities();
    bool nativePathReturn = dirt.performUseAction(tile);

    int inventoryAfter = Game1.player.Items.Sum(item => item?.QualifiedItemId == resolvedQualifiedHarvestItemId ? item.Stack : 0);
    bool inventoryGained = inventoryAfter > inventoryBefore;
    bool cropStillPresent = location.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature? afterFeature)
        && afterFeature is StardewValley.TerrainFeatures.HoeDirt afterDirt
        && afterDirt.crop is not null;
    StardewValley.Crop? cropAfter = cropStillPresent
        ? ((StardewValley.TerrainFeatures.HoeDirt)afterFeature!).crop
        : null;
    bool regrowAdvanced = regrowsAfterHarvest && cropAfter is not null
        && cropAfter.dayOfCurrentPhase.Value > dayOfPhaseBefore
        && cropAfter.currentPhase.Value >= phaseBefore;
    bool cropPostcondition = regrowsAfterHarvest ? cropStillPresent && regrowAdvanced : !cropStillPresent;
    bool nativeAccepted = inventoryGained && cropPostcondition && (regrowsAfterHarvest || nativePathReturn);
    Dictionary<int, int> qualityAfter = CountQualities();
    int[] gainedQualities = qualityAfter
        .Where(pair => pair.Value > (qualityBefore.TryGetValue(pair.Key, out int heldBefore) ? heldBefore : 0))
        .Select(pair => pair.Key)
        .OrderBy(quality => quality)
        .ToArray();
    string harvestedQuality = gainedQualities.Length == 0
        ? "unknown"
        : string.Join(",", gainedQualities);
    string qualityCountsBefore = QualityCensus(qualityBefore);
    string qualityCountsAfter = QualityCensus(qualityAfter);
    ExecutionState state = nativeAccepted ? ExecutionState.Succeeded : ExecutionState.Uncertain;
    string reasonCode = state == ExecutionState.Succeeded ? "crop_harvested" : "crop_harvest_postcondition_unavailable";
    return this.RememberTerminal(requestId, executionId, state, reasonCode,
        $"location={specification.Location};target={expectedTargetId};{DescribeTargetIdentity("harvest_crop", resolvedAtExecution)};tile={targetX},{targetY};crop={cropId};item={resolvedQualifiedHarvestItemId};native_path_return={nativePathReturn.ToString().ToLowerInvariant()};native_accepted={nativeAccepted.ToString().ToLowerInvariant()};regrows={regrowsAfterHarvest.ToString().ToLowerInvariant()};phase_before={phaseBefore};phase_after={cropAfter?.currentPhase.Value.ToString() ?? "none"};day_of_phase_before={dayOfPhaseBefore};day_of_phase_after={cropAfter?.dayOfCurrentPhase.Value.ToString() ?? "none"};regrow_advanced={regrowAdvanced.ToString().ToLowerInvariant()};inventory_before={inventoryBefore};inventory_after={inventoryAfter};inventory_gained={inventoryGained.ToString().ToLowerInvariant()};crop_present_after={cropStillPresent.ToString().ToLowerInvariant()};harvest_quality={harvestedQuality};quality_counts_before={qualityCountsBefore};quality_counts_after={qualityCountsAfter}");
    }

    /// <summary>
    /// A quality census as one field value, or `none` when the pack holds none of the item.
    ///
    /// THE EMPTY STRING IS NOT THIS MOD'S SPELLING FOR ABSENT. Every other absent reading on a receipt says `none`
    /// (`phase_after=none`, `held_after=none`, `owner=none`, `drops` in the furniture family), and the receipts' own
    /// parser refuses an empty value because that is how it rejects junk. `quality_counts_before=` therefore made every
    /// harvest from an empty pack unreadable, while the same harvest from a non-empty pack read fine - the shape that is
    /// hardest to notice, because the ordinary case passes.
    /// </summary>
    private static string QualityCensus(Dictionary<int, int> counts) =>
        counts.Count == 0
            ? "none"
            : string.Join(",", counts.OrderBy(pair => pair.Key).Select(pair => $"{pair.Key}:{pair.Value}"));

    /// <summary>The same spelling for a quality list: `none` rather than nothing.</summary>
    private static string QualityList(IReadOnlyList<int> qualities) =>
        qualities.Count == 0 ? "none" : string.Join(",", qualities);

    /// <summary>
    /// The live pack, in the shape the native capacity predicate reads it (<c>Farmer.cs:4763-4765</c>).
    ///
    /// Only slots that EXIST are returned: the native loop is guarded by <c>Items.Count > i</c>, so a slot
    /// past the end of the list is not headroom. A null entry inside the list is an empty slot and does
    /// accept anything, which is why it is carried as an <see cref="InventorySlot"/> with no item id
    /// rather than dropped.
    /// </summary>
    private static IReadOnlyList<InventorySlot> ReadHarvestPack(Farmer player)
    {
        var slots = new List<InventorySlot>(player.Items.Count);
        foreach (StardewValley.Item? item in player.Items)
        {
            slots.Add(item is null
                ? new InventorySlot(null, 0, 0, 0)
                : new InventorySlot(item.QualifiedItemId, item.Quality, item.Stack, item.maximumStackSize()));
        }
        return slots;
    }

    public LocalExecutionReceipt RequestLocalPlantSeed(string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs) =>
        this.RequestLocalTileTarget(
            "plant_seed", requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            authorize: this.AuthorizeActorOnReadyWorld,
            gate: location => DescribePlantSeedRefusal(location, targetX, targetY, expectedTargetId, expectedQualifiedItemId, slot, out _, out _),
            inReach: IsCropTargetInRange,
            execute: (executionId, admittedRequestId) => this.ExecutePlantSeed(executionId, admittedRequestId, slot, targetX, targetY, expectedQualifiedItemId, expectedTargetId, requestedDeadlineMs));

    /// <summary>
    /// WHAT MAKES A TILE A PLACE THIS REQUEST'S SEED CAN GO: the seed's own presence in the live pack (L1), then the
    /// soil (L2). The gate asks it before the walk and the body asks it again after one, so a request the world has
    /// answered with a NO is refused without walking there.
    ///
    /// <para>
    /// THE PACK HALF IS A PRE-WALK ANSWER TOO, not just an item check: `canPlantThisSeedHere` takes the seed's own
    /// <c>ItemId</c> - a seed the pack no longer holds cannot be asked about any tile - and a walk toward a tile that
    /// could not be asked about is the round84 shape exactly. The pack is read through <see cref="ResolveLiveSlot"/>, so
    /// the slot the plan observed is never the identity (that is <c>seed_not_owned_in_pack</c> when the pack holds the
    /// item nowhere, and <c>slot=</c>/<c>named_slot=</c> in the evidence when it moved).
    /// </para>
    ///
    /// <para>
    /// THE TILE HALF NAMES ITS CLAUSE. MEASURED <c>round84</c>: twenty-one requests, zero successes, every one
    /// <c>seed_target_unavailable</c> - a code covering five different facts, so the receipt could not say whether the
    /// tile was untilled, held a crop, held a garden pot, rejected the seed, or was not the tile the request named. The
    /// pack half was never the answer: it is asked first and has its own code.
    /// </para>
    /// </summary>
    private static TileTargetRefusal? DescribePlantSeedRefusal(
        GameLocation location, int targetX, int targetY, string expectedTargetId, string expectedQualifiedItemId, int namedSlot,
        out int liveSlot, out StardewValley.Object? seed)
    {
        liveSlot = -1;
        seed = null;
        // NOTHING TO COMPUTE AN IDENTITY FROM, which is its own clause and not a changed one: no id was sent and no
        // item was named, so this request names no target at all. It is asked before the pack half because the pack's
        // answer (`seed_not_owned_in_pack`) is about an item somebody named.
        if (string.IsNullOrWhiteSpace(expectedTargetId) && string.IsNullOrWhiteSpace(expectedQualifiedItemId))
            return new TileTargetRefusal("seed_target_unavailable", $"target={targetX},{targetY};named_slot={namedSlot};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.TargetIdUnresolved}");
        LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, IsPlantableSeed);
        if (held.Missing)
            return new TileTargetRefusal("seed_not_owned_in_pack", $"item={expectedQualifiedItemId};named_slot={namedSlot}");
        if (held.PresentButUnsupported || held.Item is not StardewValley.Object heldSeed)
            return new TileTargetRefusal("seed_target_unavailable", $"slot={held.Slot};named_slot={namedSlot};item={held.Item?.QualifiedItemId ?? expectedQualifiedItemId};type={(held.Item is StardewValley.Object typedHeld ? typedHeld.Type ?? "none" : "none")};item_type={held.Item?.GetType().Name ?? "none"};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.ItemIsNotSeed}");
        liveSlot = held.Slot;
        seed = heldSeed;
        string soil = $"target={targetX},{targetY};item={expectedQualifiedItemId};slot={liveSlot};named_slot={namedSlot}";
        Vector2 tile = new(targetX, targetY);
        if (!location.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature? feature)
            || feature is not StardewValley.TerrainFeatures.HoeDirt dirt)
            return new TileTargetRefusal("seed_target_unavailable", $"{soil};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.SoilNotTilled}");
        if (location.objects.TryGetValue(tile, out StardewValley.Object? placed) && placed is StardewValley.Objects.IndoorPot)
            return new TileTargetRefusal("seed_target_unavailable", $"{soil};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.SoilIsIndoorPot}");
        if (dirt.crop is not null)
            return new TileTargetRefusal("seed_target_unavailable", $"{soil};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.SoilHasCrop}");
        if (!dirt.canPlantThisSeedHere(seed.ItemId, isFertilizer: false))
            return new TileTargetRefusal("seed_target_unavailable", $"{soil};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.SeedRejectedBySoil}");
        // AN ID NOBODY SENT IS NOT AN ID THAT CHANGED. The identity is computed either way - that is what lets a plan
        // leave it out for a tile its own earlier node creates (`FarmhandActionArgument.ResolvedAtExecution`) - and it is
        // COMPARED only when the caller presented one, so `target_id_changed` keeps meaning exactly what it always meant.
        if (string.IsNullOrWhiteSpace(expectedTargetId))
            return null;
        return string.Equals(BuildSeedTargetId(location, targetX, targetY, expectedQualifiedItemId), expectedTargetId, StringComparison.Ordinal)
            ? null
            : new TileTargetRefusal("seed_target_unavailable", $"{soil};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.TargetIdChanged}");
    }

    private LocalExecutionReceipt ExecutePlantSeed(string executionId, string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs)
    {
        // THE SAME PREDICATE THE GATE ASKED, after the walk: the pack and the soil have had the whole walk to move, and
        // a request that named a slot has to see the slot the pack answers NOW rather than the one the plan observed.
        if (DescribePlantSeedRefusal(Game1.player.currentLocation, targetX, targetY, expectedTargetId, expectedQualifiedItemId, slot, out int liveSlot, out StardewValley.Object? resolved) is { } refusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, refusal.ReasonCode, refusal.Evidence);
        StardewValley.Object seed = resolved!;

        StardewValley.GameLocation location = Game1.player.currentLocation;
        Vector2 tile = new(targetX, targetY);

        int beforeCount = Game1.player.Items.Sum(item => item?.QualifiedItemId == expectedQualifiedItemId ? item.Stack : 0);
        int previousSlot = Game1.player.CurrentToolIndex;
        // THE IDENTITY THIS PLANTING USED, resolved here when the caller left it out - the gate above accepted that
        // absence precisely because this builder needs nothing the request does not already carry. The spec and the
        // receipt name the resolved id, so `target=` never reads as an empty field.
        string plantedTargetId = string.IsNullOrWhiteSpace(expectedTargetId)
            ? BuildSeedTargetId(location, targetX, targetY, expectedQualifiedItemId)
            : expectedTargetId;
        LocalSeedPlantingSpec specification = new(executionId, requestId, location.NameOrUniqueName, liveSlot, targetX, targetY, plantedTargetId, expectedQualifiedItemId, this.revision, requestedDeadlineMs);
        bool placementHandled;
        try
        {
            Game1.player.CurrentToolIndex = liveSlot;
            placementHandled = seed.placementAction(location, targetX * 64 + 32, targetY * 64 + 32, Game1.player);
            if (placementHandled)
                Game1.player.reduceActiveItemByOne();
        }
        finally
        {
            Game1.player.CurrentToolIndex = previousSlot;
        }

        StardewValley.TerrainFeatures.HoeDirt? plantedDirt = location.GetHoeDirtAtTile(tile);
        string? plantedCropId = plantedDirt?.crop?.netSeedIndex.Value ?? plantedDirt?.crop?.indexOfHarvest.Value;
        int afterCount = Game1.player.Items.Sum(item => item?.QualifiedItemId == expectedQualifiedItemId ? item.Stack : 0);
        bool cropCreated = plantedDirt?.crop is not null && !string.IsNullOrWhiteSpace(plantedCropId);
        bool inventoryDecremented = afterCount == beforeCount - 1;
        ExecutionState state = placementHandled && cropCreated && inventoryDecremented ? ExecutionState.Succeeded : ExecutionState.Uncertain;
        string reasonCode = state == ExecutionState.Succeeded ? "seed_planted" : "seed_plant_postcondition_unavailable";
        // THE SLOT PAIR IS A REFUSAL'S EVIDENCE, NOT A SUCCESS'S. `slot`/`named_slot` are the two readings the
        // stale-index story is made of, and both refusals above print them; on THIS terminal nothing reads them - not the
        // Host's completion row, not `factBrief.provedPackCounts` (which reads `item`/`inventory_after`), and not this
        // file's own `PlantSeedStaleSlotTests`. Printed here anyway they were fields no reader declared, and a Host rule
        // refuses a receipt carrying one, so every real `seed_planted` was unreadable: round80 minted two of them
        // (`timeline.jsonl` 50/51, both carrying `slot=8;named_slot=8`), the day recorded `succeeded/seed_planted`, and
        // `plant_seed` never appeared in its `admittedActionIds`.
        return this.RememberTerminal(requestId, executionId, state, reasonCode,
            $"location={specification.Location};target={plantedTargetId};tile={targetX},{targetY};item={expectedQualifiedItemId};crop={plantedCropId ?? "none"};inventory_before={beforeCount};inventory_after={afterCount}");
    }

    /// <summary>The kind `Object.placementAction`'s seed branch plants: a stack in the engine's own seeds category.</summary>
    private static bool IsPlantableSeed(Item candidate) =>
        candidate is StardewValley.Object seed && seed.Category == StardewValley.Object.SeedsCategory;

    /// <summary>The kind the wild-tree branch plants: a seed `Data/WildTrees` knows (<see cref="StardewValley.Object.isWildTreeSeed"/>).</summary>
    private static bool IsWildTreeSeedItem(Item candidate) =>
        candidate is StardewValley.Object seed && StardewValley.Object.isWildTreeSeed(seed.ItemId);

    /// <summary>The kind the fence branch places: a stack the engine itself calls a fence (<c>Object.IsFenceItem</c>).</summary>
    private static bool IsWoodFenceItem(Item candidate) => candidate is StardewValley.Object fence && fence.IsFenceItem();

    /// <summary>The kind <c>fertilize_tile</c> applies: a stack in the engine's own fertilizer category.</summary>
    private static bool IsFertilizerItem(Item candidate) =>
        candidate is StardewValley.Object fertilizer && fertilizer.Category == StardewValley.Object.fertilizerCategory;

    /// <summary>
    /// NO KIND TEST, deliberately, for the two big craftables and for bait. The kind of a crab pot is its own item id,
    /// which <see cref="ResolveLiveSlot"/> already pins to the caller's name, and whether a stack is BAIT belongs to the
    /// pot: <c>CrabPot.performObjectDropInAction</c> takes whatever it accepts while it still needs bait
    /// (CrabPot.cs:232-255) - Wild Bait, Magnet Bait, and any other row the pot recognises - so the pot's own probe IS
    /// that test, and a category or item-id test here would be the second, narrower answer that once refused a vanilla
    /// bait.
    /// </summary>
    private static bool AnyObject(Item candidate) => candidate is StardewValley.Object;

    /// <summary>
    /// Plant exactly one wild-tree sapling item (Acorn/Maple Seed/Pine Cone or
    /// other Data/WildTrees seed) onto one open, plantable tile through the
    /// target-version Object.placementAction wild-tree sapling branch. The
    /// sapling object must be the requested qualified item; the inventory is
    /// decremented only when the native placement returns true. A fresh
    /// postcondition requires a new TerrainFeature Tree on the tile.
    /// </summary>
    public LocalExecutionReceipt RequestLocalPlantSapling(string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs)
    {
        if (this.AdmitLocalExecution(requestId, requestedDeadlineMs, AdmissionActionabilityProfile.General, out string executionId, out long nowMs) is LocalExecutionReceipt admissionRejection)
            return admissionRejection;
        if (!IsTreeSaplingTargetInRange(Game1.player, targetX, targetY))
        {
            return this.TryBeginToolApproach(
                requestId,
                executionId,
                "plant_sapling",
                Game1.player.currentLocation,
                targetX,
                targetY,
                expectedTargetId,
                (arrivalExecutionId, arrivalRequestId) => this.ExecutePlantSapling(arrivalExecutionId, arrivalRequestId, slot, targetX, targetY, expectedQualifiedItemId, expectedTargetId),
                nowMs,
                requestedDeadlineMs);
        }

        return this.ExecutePlantSapling(executionId, requestId, slot, targetX, targetY, expectedQualifiedItemId, expectedTargetId);
    }

    private LocalExecutionReceipt ExecutePlantSapling(string executionId, string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId)
    {
        LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, IsWildTreeSeedItem);
        if (held.Missing)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "sapling_not_owned_in_pack", $"item={expectedQualifiedItemId};named_slot={slot}");
        if (held.PresentButUnsupported || held.Item is not StardewValley.Object sapling)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "sapling_target_unavailable", $"target={targetX},{targetY};item={expectedQualifiedItemId};slot={held.Slot};named_slot={slot};slot_item={held.Item?.QualifiedItemId ?? "none"};type={(held.Item is StardewValley.Object typedHeld ? typedHeld.Type ?? "none" : "none")};item_type={held.Item?.GetType().Name ?? "none"};reason={TileTargetRefusalClause.ItemIsNotSapling}");
        int liveSlot = held.Slot;

        StardewValley.GameLocation location = Game1.player.currentLocation;
        // AN ID NOBODY SENT IS NOT AN ID THAT CHANGED - `plant_seed`'s rule, for the same reason: the identity below is
        // a pure function of the tile and the item the request names, so an absent value is the body's own reading and
        // only a PRESENTED one can disagree.
        if (!CanPlantWildTreeSeedAt(location, sapling.QualifiedItemId, targetX, targetY)
            || (!string.IsNullOrWhiteSpace(expectedTargetId)
                && !string.Equals(BuildTreeSaplingTargetId(location, targetX, targetY, expectedQualifiedItemId), expectedTargetId, StringComparison.Ordinal)))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "sapling_target_unavailable", $"target={targetX},{targetY};item={expectedQualifiedItemId};slot={liveSlot};named_slot={slot}");
        if (!IsTreeSaplingTargetInRange(Game1.player, targetX, targetY))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "target_out_of_reach", $"target={targetX},{targetY};reach=1;approach=did_not_arrive");

        int beforeCount = Game1.player.Items.Sum(item => item?.QualifiedItemId == expectedQualifiedItemId ? item.Stack : 0);
        int previousSlot = Game1.player.CurrentToolIndex;
        bool placementHandled;
        try
        {
            Game1.player.CurrentToolIndex = liveSlot;
            placementHandled = sapling.placementAction(location, targetX * 64 + 32, targetY * 64 + 32, Game1.player);
            if (placementHandled)
                Game1.player.reduceActiveItemByOne();
        }
        finally
        {
            Game1.player.CurrentToolIndex = previousSlot;
        }

        bool treeCreated = location.terrainFeatures.TryGetValue(new Vector2(targetX, targetY), out StardewValley.TerrainFeatures.TerrainFeature? plantedFeature)
            && plantedFeature is StardewValley.TerrainFeatures.Tree plantedTree;
        int afterCount = Game1.player.Items.Sum(item => item?.QualifiedItemId == expectedQualifiedItemId ? item.Stack : 0);
        bool inventoryDecremented = afterCount == beforeCount - 1;
        ExecutionState state = placementHandled && treeCreated && inventoryDecremented ? ExecutionState.Succeeded : ExecutionState.Uncertain;
        string reasonCode = state == ExecutionState.Succeeded ? "sapling_planted" : "sapling_plant_postcondition_unavailable";
        string treeType = plantedFeature is StardewValley.TerrainFeatures.Tree pt ? pt.treeType.Value : "none";
        string evidence = $"location={location.NameOrUniqueName};target={(string.IsNullOrWhiteSpace(expectedTargetId) ? BuildTreeSaplingTargetId(location, targetX, targetY, expectedQualifiedItemId) : expectedTargetId)};tile={targetX},{targetY};item={expectedQualifiedItemId};slot={liveSlot};named_slot={slot};tree_type={treeType};inventory_before={beforeCount};inventory_after={afterCount};native_placement={placementHandled.ToString().ToLowerInvariant()}";
        return this.RememberTerminal(requestId, executionId, state, reasonCode, evidence);
    }

    public LocalExecutionReceipt RequestLocalPlaceWoodFence(string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs) =>
        this.RequestLocalTileTarget(
            "place_wood_fence", requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            authorize: this.AuthorizeActorOnFarmstead,
            // The item the request names is a fact about the REQUEST, so it is refused before a walk; the pack slot is
            // not, and asking it here would refuse a fence that only moved.
            gate: _ => expectedQualifiedItemId != "(O)322"
                ? new TileTargetRefusal("unsupported_fence_item", $"item={expectedQualifiedItemId}")
                : null,
            inReach: IsTileWithinNativeReach,
            execute: (executionId, admittedRequestId) => this.ExecutePlaceWoodFence(executionId, admittedRequestId, slot, targetX, targetY, expectedQualifiedItemId, expectedTargetId, requestedDeadlineMs));

    private LocalExecutionReceipt ExecutePlaceWoodFence(string executionId, string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs)
    {
        if (expectedQualifiedItemId != "(O)322")
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "unsupported_fence_item", $"item={expectedQualifiedItemId}");
        LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, IsWoodFenceItem);
        if (held.Missing)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "wood_fence_not_owned_in_slot", $"item={expectedQualifiedItemId};named_slot={slot}");
        if (held.PresentButUnsupported || held.Item is not StardewValley.Object source)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "wood_fence_target_unavailable", $"target={targetX},{targetY};item={expectedQualifiedItemId};slot={held.Slot};named_slot={slot};slot_item={held.Item?.QualifiedItemId ?? "none"};type={(held.Item is StardewValley.Object typedHeld ? typedHeld.Type ?? "none" : "none")};item_type={held.Item?.GetType().Name ?? "none"};reason={TileTargetRefusalClause.ItemIsNotFence}");
        int liveSlot = held.Slot;
        GameLocation fenceLocation = Game1.player.currentLocation;
        if (fenceLocation is not Farm farm)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "farm_required",
                $"location={fenceLocation.NameOrUniqueName}");
        Vector2 tile = new(targetX, targetY);
        if (!string.Equals(BuildWoodFenceTargetId(farm, slot, targetX, targetY), expectedTargetId, StringComparison.Ordinal)
            || farm.objects.ContainsKey(tile)
            || !Utility.playerCanPlaceItemHere(farm, source, targetX * 64 + 32, targetY * 64 + 32, Game1.player)
            || !source.canBePlacedHere(farm, tile))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "wood_fence_target_unavailable", $"target={targetX},{targetY};item={expectedQualifiedItemId};slot={liveSlot};named_slot={slot}");
        int beforeCount = CountQualifiedItem(Game1.player, "(O)322");
        bool sourceEmptyBefore = !farm.objects.ContainsKey(tile);
        int previousSlot = Game1.player.CurrentToolIndex;
        LocalWoodFencePlacementSpec specification = new(executionId, requestId, farm.NameOrUniqueName, liveSlot, targetX, targetY, expectedTargetId, "(O)322", beforeCount, this.revision, requestedDeadlineMs);
        bool placementHandled;
        try
        {
            Game1.player.CurrentToolIndex = liveSlot;
            // Target 1.6.15's Object.placementAction has the closed IsFenceItem branch
            // that constructs Fence for this exact source. This private wrapper is not a
            // generic item-action surface: it rechecks the finite (O)322 Fence source.
            placementHandled = PlaceQualifiedWoodFenceNative(farm, targetX, targetY, source, Game1.player);
            if (placementHandled)
                Game1.player.reduceActiveItemByOne();
        }
        finally
        {
            Game1.player.CurrentToolIndex = previousSlot;
        }

        bool isFence = farm.objects.TryGetValue(tile, out StardewValley.Object? placed) && placed is StardewValley.Fence;
        StardewValley.Fence? fence = placed as StardewValley.Fence;
        bool isGate = fence?.isGate.Value ?? true;
        float health = fence?.health.Value ?? 0f;
        float maxHealth = fence?.maxHealth.Value ?? 0f;
        int afterCount = CountQualifiedItem(Game1.player, "(O)322");
        bool inventoryDecremented = afterCount == beforeCount - 1;
        bool validFenceHealth = float.IsFinite(health) && float.IsFinite(maxHealth) && health > 0f && maxHealth >= health;
        bool succeeded = placementHandled && sourceEmptyBefore && isFence && !isGate && validFenceHealth && inventoryDecremented;
        if (succeeded)
        {
            this.woodFenceResultTarget = new BridgeWoodFenceResultTarget(expectedTargetId, specification.Location, liveSlot, targetX, targetY, "(O)322", RequireDisplayName("(O)322"), IsFence: true, IsGate: false, health, maxHealth);
            this.woodFenceResultExecutionId = executionId;
            this.woodFenceResultRequestId = requestId;
            this.woodFenceResultRevision = this.revision;
            this.woodFenceResultDay = Game1.Date.TotalDays;
        }
        string evidence = $"source=(O)322;location={specification.Location};x={targetX};y={targetY};target={expectedTargetId};item=(O)322;slot={liveSlot};named_slot={slot};source_empty_before={sourceEmptyBefore.ToString().ToLowerInvariant()};is_fence={isFence.ToString().ToLowerInvariant()};is_gate={isGate.ToString().ToLowerInvariant()};health={health.ToString(CultureInfo.InvariantCulture)};max_health={maxHealth.ToString(CultureInfo.InvariantCulture)};inventory_before={beforeCount};inventory_after={afterCount}";
        return this.SettlePostcondition(requestId, executionId, succeeded, "wood_fence_placed", "wood_fence_postcondition_unavailable", evidence);
    }

    public LocalExecutionReceipt RequestLocalPlaceCrabPot(string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs) =>
        this.RequestLocalTileTarget(
            "place_crab_pot", requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            authorize: this.AuthorizeActorOnFarmstead,
            // As for the fence: the item id is a fact about the REQUEST and the pack slot is not.
            gate: _ => expectedQualifiedItemId != "(O)710"
                ? new TileTargetRefusal("unsupported_crab_pot_item", $"item={expectedQualifiedItemId}")
                : null,
            inReach: IsTileWithinNativeReach,
            execute: (executionId, admittedRequestId) => this.ExecutePlaceCrabPot(executionId, admittedRequestId, slot, targetX, targetY, expectedQualifiedItemId, expectedTargetId, requestedDeadlineMs));

    private LocalExecutionReceipt ExecutePlaceCrabPot(string executionId, string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs)
    {
        if (expectedQualifiedItemId != "(O)710")
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "unsupported_crab_pot_item", $"item={expectedQualifiedItemId}");
        LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, AnyObject);
        if (held.Missing)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "crab_pot_not_owned_in_slot", $"item={expectedQualifiedItemId};named_slot={slot}");
        if (held.PresentButUnsupported || held.Item is not StardewValley.Object source)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "unsupported_crab_pot_item", $"item={expectedQualifiedItemId};slot={held.Slot};slot_item={held.Item?.QualifiedItemId ?? "none"};item_type={held.Item?.GetType().Name ?? "none"};named_slot={slot}");
        int liveSlot = held.Slot;
        GameLocation crabPotLocation = Game1.player.currentLocation;
        if (crabPotLocation is not Farm farm)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "farm_required",
                $"location={crabPotLocation.NameOrUniqueName}");
        Vector2 tile = new(targetX, targetY);
        if (!string.Equals(BuildCrabPotPlacementTargetId(farm, slot, targetX, targetY), expectedTargetId, StringComparison.Ordinal)
            || !StardewValley.Objects.CrabPot.IsValidCrabPotLocationTile(farm, targetX, targetY)
            || farm.objects.ContainsKey(tile))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "crab_pot_target_unavailable", $"target={targetX},{targetY};item={expectedQualifiedItemId};slot={liveSlot};named_slot={slot}");

        int beforeCount = CountQualifiedItem(Game1.player, "(O)710");
        int previousSlot = Game1.player.CurrentToolIndex;
        LocalCrabPotPlacementSpec specification = new(executionId, requestId, farm.NameOrUniqueName, liveSlot, targetX, targetY, expectedTargetId, "(O)710", beforeCount, this.revision, requestedDeadlineMs);
        bool placementHandled;
        try
        {
            Game1.player.CurrentToolIndex = liveSlot;
            placementHandled = source.placementAction(farm, targetX * 64 + 32, targetY * 64 + 32, Game1.player);
            if (placementHandled)
                Game1.player.reduceActiveItemByOne();
        }
        finally
        {
            Game1.player.CurrentToolIndex = previousSlot;
        }

        StardewValley.Object? placed = farm.objects.TryGetValue(tile, out StardewValley.Object? candidate) ? candidate : null;
        StardewValley.Objects.CrabPot? crabPot = placed as StardewValley.Objects.CrabPot;
        int afterCount = CountQualifiedItem(Game1.player, "(O)710");
        bool validOffset = crabPot is not null && float.IsFinite(crabPot.directionOffset.Value.X) && float.IsFinite(crabPot.directionOffset.Value.Y);
        IReadOnlyList<BridgeCrabPotOverlayTile> overlayTiles = crabPot is null
            ? Array.Empty<BridgeCrabPotOverlayTile>()
            : BuildCrabPotOverlayFacts(crabPot);
        bool succeeded = placementHandled && crabPot is not null && crabPot.QualifiedItemId == "(O)710"
            && crabPot.owner.Value == Game1.player.UniqueMultiplayerID && validOffset && afterCount == beforeCount - 1;
        if (succeeded)
        {
            this.crabPotResultTarget = new BridgeCrabPotResultTarget(expectedTargetId, specification.Location, liveSlot, targetX, targetY, "(O)710", RequireDisplayName("(O)710"), crabPot!.owner.Value.ToString(CultureInfo.InvariantCulture), crabPot.directionOffset.Value.X, crabPot.directionOffset.Value.Y, overlayTiles);
            this.crabPotResultExecutionId = executionId;
            this.crabPotResultRequestId = requestId;
            this.crabPotResultRevision = this.revision;
            this.crabPotResultDay = Game1.Date.TotalDays;
        }
        string evidence = $"source=(O)710;location={specification.Location};x={targetX};y={targetY};target={expectedTargetId};item=(O)710;slot={liveSlot};named_slot={slot};source_empty_before=true;is_crab_pot={(crabPot is not null).ToString().ToLowerInvariant()};owner={crabPot?.owner.Value ?? 0};offset_x={crabPot?.directionOffset.Value.X.ToString(CultureInfo.InvariantCulture) ?? "none"};offset_y={crabPot?.directionOffset.Value.Y.ToString(CultureInfo.InvariantCulture) ?? "none"};overlay_tiles={string.Join("|", overlayTiles.Select(tile => $"{tile.X},{tile.Y}:{tile.Count}").DefaultIfEmpty("none"))};inventory_before={beforeCount};inventory_after={afterCount}";
        return this.SettlePostcondition(requestId, executionId, succeeded, "crab_pot_placed", "crab_pot_postcondition_unavailable", evidence);
    }

    public LocalExecutionReceipt RequestLocalBaitCrabPot(string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs) =>
        this.RequestLocalTileTarget(
            "bait_crab_pot", requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            authorize: this.AuthorizeActorOnReadyWorld,
            // The pack half and the pot's state are BOTH pre-walk answers: a bait the pack does not hold cannot be asked
            // about this pot, and a pot that is not there cannot be baited. Whether the pot ACCEPTS the bait stays in
            // the body - that is the pot's own probe, which asks what the pot does with the item rather than where the
            // tile is. The pack is read through `ResolveLiveSlot`, so a bait that only moved still answers.
            gate: location => DescribeBaitCrabPotRefusal(location, targetX, targetY, expectedTargetId, slot, expectedQualifiedItemId, out _, out _, out _),
            inReach: IsTileWithinNativeReach,
            execute: (executionId, admittedRequestId) => this.ExecuteBaitCrabPot(executionId, admittedRequestId, slot, targetX, targetY, expectedQualifiedItemId, expectedTargetId));

    /// <summary>
    /// What makes this a pot this request can bait: the bait is in the live pack, the pot stands on the named tile, it
    /// is this actor's own empty standard pot, and it is the one the request named. The gate asks it before the walk and
    /// the body asks it again after one.
    /// </summary>
    private static TileTargetRefusal? DescribeBaitCrabPotRefusal(
        GameLocation location, int targetX, int targetY, string expectedTargetId, int namedSlot, string expectedQualifiedItemId,
        out StardewValley.Objects.CrabPot? crabPot, out StardewValley.Object? bait, out int liveSlot)
    {
        crabPot = null;
        bait = null;
        liveSlot = -1;
        // THE ITEM IS THE CALLER'S, RESOLVED LIVE. `bait_crab_pot` takes a slot and the item it must hold; a bait that
        // only moved in the pack still answers (`ResolveLiveSlot`), and WHICH baits the pot accepts is the pot's own probe
        // (`CrabPot.performObjectDropInAction`), not an allowlist here - wild bait (O)774 and magnet bait (O)703 are baits
        // the engine takes and a constant would refuse them.
        LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, AnyObject);
        if (held.Missing)
            return new TileTargetRefusal("bait_not_owned_in_slot", $"item={expectedQualifiedItemId};named_slot={namedSlot}");
        if (held.PresentButUnsupported || held.Item is not StardewValley.Object heldBait)
            return new TileTargetRefusal("bait_crab_pot_target_unavailable", $"slot={held.Slot};named_slot={namedSlot};item={held.Item?.QualifiedItemId ?? expectedQualifiedItemId};type={(held.Item is StardewValley.Object typedHeld ? typedHeld.Type ?? "none" : "none")};item_type={held.Item?.GetType().Name ?? "none"};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.ItemIsNotBait}");
        bait = heldBait;
        liveSlot = held.Slot;
        string evidence = $"target={targetX},{targetY};item={expectedQualifiedItemId};slot={liveSlot};named_slot={namedSlot}";
        if (!string.Equals(heldBait.QualifiedItemId, expectedQualifiedItemId, StringComparison.Ordinal))
            return new TileTargetRefusal("bait_not_owned_in_slot", $"{evidence};held={heldBait.QualifiedItemId}");
        Vector2 tile = new(targetX, targetY);
        if (!location.objects.TryGetValue(tile, out StardewValley.Object? placed))
            return new TileTargetRefusal("bait_crab_pot_target_unavailable", $"{evidence};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.PotNotPresent}");
        if (placed is not StardewValley.Objects.CrabPot pot || pot.QualifiedItemId != "(O)710")
            return new TileTargetRefusal("bait_crab_pot_target_unavailable", $"{evidence};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.NotACrabPot}");
        crabPot = pot;
        if (crabPot.owner.Value != Game1.player.UniqueMultiplayerID)
            return new TileTargetRefusal("bait_crab_pot_target_unavailable", $"{evidence};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.PotNotOwned}");
        if (crabPot.bait.Value is not null)
            return new TileTargetRefusal("bait_crab_pot_target_unavailable", $"{evidence};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.PotAlreadyBaited}");
        return string.Equals(BuildCrabPotTargetId(location, targetX, targetY), expectedTargetId, StringComparison.Ordinal)
            ? null
            : new TileTargetRefusal("bait_crab_pot_target_unavailable", $"{evidence};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.TargetIdChanged}");
    }

    private LocalExecutionReceipt ExecuteBaitCrabPot(string executionId, string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId)
    {
        Farmer player = Game1.player;
        GameLocation location = player.currentLocation;
        // THE SAME PREDICATE THE GATE ASKED, after the walk.
        if (DescribeBaitCrabPotRefusal(location, targetX, targetY, expectedTargetId, slot, expectedQualifiedItemId, out StardewValley.Objects.CrabPot? resolvedPot, out StardewValley.Object? resolvedBait, out int liveSlot) is { } refusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, refusal.ReasonCode, refusal.Evidence);
        StardewValley.Objects.CrabPot crabPot = resolvedPot!;
        StardewValley.Object bait = resolvedBait!;
        if (!crabPot.performObjectDropInAction(bait, probe: true, player))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "bait_not_accepted_by_pot", $"target={targetX},{targetY};item={expectedQualifiedItemId};pot=(O)710;bait_present={(crabPot.bait.Value is not null).ToString().ToLowerInvariant()}");
        int beforeCount = CountQualifiedItem(player, expectedQualifiedItemId);
        int previousSlot = player.CurrentToolIndex;
        bool handled;
        try { player.CurrentToolIndex = liveSlot; handled = location.checkAction(new xTile.Dimensions.Location(targetX, targetY), Game1.viewport, player); }
        finally { player.CurrentToolIndex = previousSlot; }
        int afterCount = CountQualifiedItem(player, expectedQualifiedItemId);
        bool succeeded = handled && crabPot.bait.Value?.QualifiedItemId == expectedQualifiedItemId && crabPot.owner.Value == player.UniqueMultiplayerID && afterCount == beforeCount - 1;
        if (succeeded) { this.baitCrabPotResultTarget = new BridgeBaitCrabPotResultTarget(expectedTargetId, location.NameOrUniqueName, liveSlot, targetX, targetY, "(O)710", RequireDisplayName("(O)710"), "(O)685", crabPot.owner.Value.ToString(System.Globalization.CultureInfo.InvariantCulture), 1); this.baitCrabPotResultExecutionId = executionId; this.baitCrabPotResultRequestId = requestId; this.baitCrabPotResultRevision = this.revision; this.baitCrabPotResultDay = Game1.Date.TotalDays; }
        string evidence = $"source={expectedQualifiedItemId};location={location.NameOrUniqueName};x={targetX};y={targetY};target={expectedTargetId};pot=(O)710;slot={liveSlot};named_slot={slot};owner={crabPot.owner.Value};bait_before=none;bait_after={crabPot.bait.Value?.QualifiedItemId ?? "none"};inventory_before={beforeCount};inventory_after={afterCount};actionable={(player.CanMove && Game1.activeClickableMenu is null && !Game1.eventUp).ToString().ToLowerInvariant()};active_execution=null";
        return this.SettlePostcondition(requestId, executionId, succeeded, "crab_pot_baited", "bait_crab_pot_postcondition_unavailable", evidence);
    }

    public LocalExecutionReceipt RequestLocalFertilizeTile(string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs) =>
        this.RequestLocalTileTarget(
            "fertilize_tile", requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            authorize: this.AuthorizeActorOnReadyWorld,
            gate: location => DescribeFertilizeTileRefusal(location, targetX, targetY, expectedTargetId, slot, expectedQualifiedItemId, out _, out _, out _),
            inReach: IsCropTargetInRange,
            execute: (executionId, admittedRequestId) => this.ExecuteFertilizeTile(executionId, admittedRequestId, slot, targetX, targetY, expectedQualifiedItemId, expectedTargetId, requestedDeadlineMs));

    /// <summary>
    /// What makes this a tile this request can fertilize: the fertilizer is in the live pack, the tile carries hoe dirt
    /// that takes it, and it is the tile the request named. The gate asks it before the walk and the body asks it again
    /// after one.
    /// </summary>
    private static TileTargetRefusal? DescribeFertilizeTileRefusal(
        GameLocation location, int targetX, int targetY, string expectedTargetId, int namedSlot, string expectedQualifiedItemId,
        out StardewValley.Object? fertilizer, out int liveSlot, out StardewValley.TerrainFeatures.HoeDirt? dirt)
    {
        fertilizer = null;
        liveSlot = -1;
        dirt = null;
        LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, IsFertilizerItem);
        if (held.Missing)
            return new TileTargetRefusal("fertilizer_not_owned_in_slot", $"item={expectedQualifiedItemId};named_slot={namedSlot}");
        if (held.PresentButUnsupported || held.Item is not StardewValley.Object heldFertilizer)
            return new TileTargetRefusal("fertilizer_target_unavailable", $"slot={held.Slot};named_slot={namedSlot};item={held.Item?.QualifiedItemId ?? expectedQualifiedItemId};type={(held.Item is StardewValley.Object typedHeld ? typedHeld.Type ?? "none" : "none")};item_type={held.Item?.GetType().Name ?? "none"};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.ItemIsNotFertilizer}");
        fertilizer = heldFertilizer;
        liveSlot = held.Slot;
        string evidence = $"target={targetX},{targetY};item={expectedQualifiedItemId};slot={liveSlot};named_slot={namedSlot}";
        Vector2 tile = new(targetX, targetY);
        if (!location.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature? feature)
            || feature is not StardewValley.TerrainFeatures.HoeDirt soil)
            return new TileTargetRefusal("fertilizer_target_unavailable", $"{evidence};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.SoilNotTilled}");
        dirt = soil;
        if (location.objects.TryGetValue(tile, out StardewValley.Object? placed) && placed is StardewValley.Objects.IndoorPot)
            return new TileTargetRefusal("fertilizer_target_unavailable", $"{evidence};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.SoilIsIndoorPot}");
        if (!dirt.CanApplyFertilizer(fertilizer.QualifiedItemId))
            return new TileTargetRefusal("fertilizer_target_unavailable", $"{evidence};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.FertilizerRejectedBySoil}");
        return string.Equals(BuildFertilizerTargetId(location, namedSlot, targetX, targetY, fertilizer.QualifiedItemId), expectedTargetId, StringComparison.Ordinal)
            ? null
            : new TileTargetRefusal("fertilizer_target_unavailable", $"{evidence};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.TargetIdChanged}");
    }

    private LocalExecutionReceipt ExecuteFertilizeTile(string executionId, string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs)
    {
        StardewValley.GameLocation location = Game1.player.currentLocation;
        Vector2 tile = new(targetX, targetY);
        // THE SAME PREDICATE THE GATE ASKED, after the walk.
        if (DescribeFertilizeTileRefusal(location, targetX, targetY, expectedTargetId, slot, expectedQualifiedItemId, out StardewValley.Object? resolvedFertilizer, out int liveSlot, out StardewValley.TerrainFeatures.HoeDirt? resolvedDirt) is { } refusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, refusal.ReasonCode, refusal.Evidence);
        StardewValley.Object fertilizer = resolvedFertilizer!;
        StardewValley.TerrainFeatures.HoeDirt dirt = resolvedDirt!;

        int beforeCount = Game1.player.Items.Sum(item => item?.QualifiedItemId == expectedQualifiedItemId ? item.Stack : 0);
        string? beforeFertilizer = dirt.fertilizer.Value;
        int previousSlot = Game1.player.CurrentToolIndex;
        LocalFertilizerApplicationSpec specification = new(executionId, requestId, location.NameOrUniqueName, liveSlot, targetX, targetY, expectedTargetId, expectedQualifiedItemId, this.revision, requestedDeadlineMs);
        bool placementHandled;
        try
        {
            Game1.player.CurrentToolIndex = liveSlot;
            placementHandled = fertilizer.placementAction(location, targetX * 64 + 32, targetY * 64 + 32, Game1.player);
            if (placementHandled)
                Game1.player.reduceActiveItemByOne();
        }
        finally
        {
            Game1.player.CurrentToolIndex = previousSlot;
        }

        StardewValley.TerrainFeatures.HoeDirt? appliedDirt = location.GetHoeDirtAtTile(tile);
        string? afterFertilizer = appliedDirt?.fertilizer.Value;
        int afterCount = Game1.player.Items.Sum(item => item?.QualifiedItemId == expectedQualifiedItemId ? item.Stack : 0);
        bool fertilizerApplied = string.Equals(afterFertilizer, expectedQualifiedItemId, StringComparison.Ordinal);
        bool inventoryDecremented = afterCount == beforeCount - 1;
        ExecutionState state = placementHandled && fertilizerApplied && inventoryDecremented ? ExecutionState.Succeeded : ExecutionState.Uncertain;
        string reasonCode = state == ExecutionState.Succeeded ? "fertilizer_applied" : "fertilizer_postcondition_unavailable";
        return this.RememberTerminal(requestId, executionId, state, reasonCode,
            $"location={specification.Location};target={expectedTargetId};tile={targetX},{targetY};item={expectedQualifiedItemId};slot={liveSlot};named_slot={slot};fertilizer_before={beforeFertilizer ?? "none"};fertilizer_after={afterFertilizer ?? "none"};inventory_before={beforeCount};inventory_after={afterCount}");
    }

    /// <summary>
    /// Break exactly one large stump, hollow log, boulder or meteorite through the native
    /// `ResourceClump.performToolAction` seam (ResourceClump.cs:140).
    ///
    /// <para>
    /// The clump's own `parentSheetIndex` decides WHICH tool it accepts and the minimum upgrade that branch demands
    /// (ResourceClump.cs:150-234), so the requirement travels with the TARGET, not with the action row: the request
    /// carries no `slot`, the actor need not be holding anything, and the tool the clump demands is resolved, selected
    /// and restored by this handler. That is the shape every tool action moved to in 4a4012db.
    /// </para>
    /// <para>
    /// ONE CALL SETTLES ONE CLUMP. A hit removes `Math.Max(1f, (upgradeLevel + 1) * 0.75f)` from `health`
    /// (ResourceClump.cs:147) and only the hit that reaches zero runs `destroy` and takes the clump out of
    /// `location.resourceClumps` (GameLocation.cs:16263-16270). A clump that needs more than one hit is therefore
    /// swung at until it falls inside this one request - the repeated native seam a holding player executes - and both
    /// the removal and the drop are read back from the location afterwards rather than assumed.
    /// </para>
    /// </summary>
    public LocalExecutionReceipt RequestLocalBreakResourceClump(string requestId, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        if (this.AdmitLocalExecution(requestId, requestedDeadlineMs, AdmissionActionabilityProfile.Physical, out string executionId, out long nowMs) is LocalExecutionReceipt admissionRejection)
            return admissionRejection;
        StardewValley.GameLocation location = Game1.player.currentLocation;
        if (string.IsNullOrWhiteSpace(expectedTargetId))
        {
            if (!TryMintTileTargetAtExecution("break_resource_clump", location, targetX, targetY, out string minted, out TileTargetRefusal unnamed))
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, unnamed.ReasonCode, unnamed.Evidence);
            expectedTargetId = minted;
        }
        if (!TryFindBreakableClump(location, targetX, targetY, expectedTargetId, out StardewValley.TerrainFeatures.ResourceClump? clump, out string toolKind, out int requiredUpgrade))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "clump_target_moved", DescribeClumpTargetRefusal(targetX, targetY));
        DeclaredToolResolution packTool = ResolveOwnedTool(Game1.player.Items, toolKind, requiredUpgrade);
        if (packTool.RefusalCode is { } toolRefusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, ClumpToolRefusalCode(toolRefusal), DescribeClumpToolRefusal(expectedTargetId, targetX, targetY, clump!.parentSheetIndex.Value, toolKind, requiredUpgrade, packTool));
        // A ResourceClump spans multiple tiles and is impassable, so the reach test is the one the native swing needs -
        // one Chebyshev step from ANY footprint tile (GameLocation.cs:16265 matches the clump by bounding box) - while
        // the opaque clump-origin identity stays the freshness binding. Out of reach is walked to, not refused.
        if (!IsDebrisFootprintWithinChebyshev(Game1.player, clump!, 1))
        {
            return this.TryBeginToolApproach(
                requestId,
                executionId,
                "break_resource_clump",
                location,
                ((int)clump!.Tile.X, (int)clump.Tile.Y),
                DebrisFootprint(clump),
                expectedTargetId,
                (arrivalExecutionId, arrivalRequestId) => this.ExecuteBreakResourceClump(arrivalExecutionId, arrivalRequestId, targetX, targetY, expectedTargetId),
                nowMs,
                requestedDeadlineMs);
        }

        return this.ExecuteBreakResourceClump(executionId, requestId, targetX, targetY, expectedTargetId);
    }

    private LocalExecutionReceipt ExecuteBreakResourceClump(string executionId, string requestId, int targetX, int targetY, string expectedTargetId)
    {
        StardewValley.GameLocation location = Game1.player.currentLocation;
        if (!TryFindBreakableClump(location, targetX, targetY, expectedTargetId, out StardewValley.TerrainFeatures.ResourceClump? clump, out string toolKind, out int requiredUpgrade))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "clump_target_moved", DescribeClumpTargetRefusal(targetX, targetY));
        if (!IsDebrisFootprintWithinChebyshev(Game1.player, clump!, 1))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "clump_out_of_range", $"target={targetX},{targetY};reach=1;approach=did_not_arrive;blocked_by={new RefusalLayerToken(RefusalLayerKind.Range, $"adjacent:{FootprintChebyshevDistance(Game1.player, clump!)}").Format()}");
        if (!TrySelectRequiredTool(Game1.player, toolKind, requiredUpgrade, out DeclaredToolSelection selection, out DeclaredToolResolution packTool, out string toolRefusalCode))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, ClumpToolRefusalCode(toolRefusalCode), DescribeClumpToolRefusal(expectedTargetId, targetX, targetY, clump!.parentSheetIndex.Value, toolKind, requiredUpgrade, packTool));
        Dictionary<string, string> evidence = ToolActionEvidence.SelectionFacts(selection);
        ExecutionState state;
        string reasonCode;
        try
        {
            int parent = clump!.parentSheetIndex.Value;
            float healthBefore = clump.health.Value;
            float staminaBefore = Game1.player.Stamina;
            float damagePerSwing = Math.Max(1f, (selection.Tool.UpgradeLevel + 1) * 0.75f);
            int swingsRequired = Math.Max(1, (int)Math.Ceiling(healthBefore / damagePerSwing));
            int swingCap = swingsRequired + 4;
            // The stamina red line, priced against the swings this clump actually needs. The engine does not refuse a
            // swing for lack of stamina; it lets it run negative and then faints the actor (Game1.cs:6452), which halves
            // next day's stamina and ends a multi-day routine. Same guard, same refusal code as `chop_tree`.
            int skillLevel = selection.Tool is Axe ? Game1.player.ForagingLevel : Game1.player.MiningLevel;
            ToolStaminaVerdict stamina = ToolStaminaGuard.Check(
                staminaBefore,
                ToolStaminaGuard.EstimatedCost(swingsRequired, skillLevel, selection.Tool.IsEfficient));
            if (!stamina.Allowed)
                return this.RememberTerminal(
                    requestId,
                    executionId,
                    ExecutionState.Rejected,
                    stamina.ReasonCode,
                    $"target={expectedTargetId};parent={parent};swings_required={swingsRequired};{stamina.Evidence};blocked_by={new RefusalLayerToken(RefusalLayerKind.Stamina, toolKind).Format()}");

            (int X, int Y) swingTile = NearestFootprintTile(Game1.player, clump);
            int swingCount = 0;
            int droppedBefore = CountDroppedItemDebris(location);
            StardewValley.TerrainFeatures.ResourceClump? standing = clump;
            while (standing is not null && standing.health.Value > 0f && swingCount < swingCap)
            {
                droppedBefore = CountDroppedItemDebris(location);
                UseNativeToolOnTile(selection.Tool, location, swingTile.X, swingTile.Y, Game1.player, staminaBefore);
                // ResourceClump.performToolAction ignores a second hit from a swing identity it has already seen
                // (`lastToolHitTicker == t.swingTicker`, ResourceClump.cs:142-146); vanilla advances the ticker in
                // Tool.endUsing after the animation. This direct game-thread adapter advances it after each bounded
                // native hit so every swing is a distinct one.
                selection.Tool.swingTicker++;
                swingCount++;
                standing = FindDebrisTarget(location, targetX, targetY, expectedTargetId, out _);
            }

            float staminaAfter = Game1.player.Stamina;
            float staminaDelta = staminaAfter - staminaBefore;
            float perSwingStaminaCost = ToolStaminaGuard.PerSwingCharge(skillLevel, selection.Tool.IsEfficient);
            StardewValley.TerrainFeatures.ResourceClump? remaining = FindDebrisTarget(location, targetX, targetY, expectedTargetId, out _);
            bool clumpRemoved = remaining is null;
            float healthAfter = remaining?.health.Value ?? 0f;
            bool dropObserved = CountDroppedItemDebris(location) > droppedBefore;
            // Both halves are required, and both are read from the location the swings just changed: the clump left the
            // collection (GameLocation.cs:16267 removes it when `performToolAction` returns true) AND the destroying
            // swing left an item drop behind. A clump that survived the cap is `Uncertain`, never a claimed success, and
            // the receipt says which half failed.
            bool succeeded = clumpRemoved && dropObserved;
            evidence["location"] = location.NameOrUniqueName;
            evidence["target"] = expectedTargetId;
            evidence["tile"] = $"{targetX},{targetY}";
            evidence["parent"] = parent.ToString(CultureInfo.InvariantCulture);
            evidence["required_upgrade"] = requiredUpgrade.ToString(CultureInfo.InvariantCulture);
            evidence["tool"] = toolKind;
            evidence["health_before"] = healthBefore.ToString("0.##", CultureInfo.InvariantCulture);
            evidence["health_after"] = healthAfter.ToString("0.##", CultureInfo.InvariantCulture);
            evidence["swings"] = swingCount.ToString(CultureInfo.InvariantCulture);
            evidence["clump_removed"] = clumpRemoved.ToString().ToLowerInvariant();
            evidence["drop_observed"] = dropObserved.ToString().ToLowerInvariant();
            evidence["stamina_before"] = staminaBefore.ToString("0.####", CultureInfo.InvariantCulture);
            evidence["stamina_after"] = staminaAfter.ToString("0.####", CultureInfo.InvariantCulture);
            evidence["stamina_delta"] = staminaDelta.ToString("0.####", CultureInfo.InvariantCulture);
            evidence["expected_stamina_cost"] = (perSwingStaminaCost * swingCount).ToString("0.####", CultureInfo.InvariantCulture);
            (state, reasonCode) = PostconditionVerdict(succeeded, "clump_broken", "postcondition_not_observed");
        }
        finally
        {
            RestoreToolSelection(Game1.player, selection);
            evidence["tool_restored"] = DescribeToolCategory(Game1.player.CurrentTool);
        }
        return this.RememberTerminal(requestId, executionId, state, reasonCode, ToolActionEvidence.Compose(ToolActionEvidence.BreakResourceClump, evidence));
    }

    private static string DescribeClumpTargetRefusal(int targetX, int targetY)
    {
        string token = new RefusalLayerToken(RefusalLayerKind.Clump, $"absent@{targetX},{targetY}").Format();
        return $"target={targetX},{targetY};blocked_by={token}";
    }

    /// <summary>
    /// How many Chebyshev steps the actor is from the NEAREST tile of a multi-tile clump's footprint - the number the
    /// reach test compares, reported so an out-of-range refusal says how far rather than only "not in reach".
    /// </summary>
    internal static int FootprintChebyshevDistance(Farmer actor, StardewValley.TerrainFeatures.ResourceClump clump) =>
        DebrisFootprint(clump).Min(tile => Math.Max(Math.Abs(tile.X - (int)actor.Tile.X), Math.Abs(tile.Y - (int)actor.Tile.Y)));

    /// <summary>
    /// The clump one opaque target id names, together with the tool requirement its own native switch states.
    ///
    /// <para>
    /// It answers false both for a clump that is no longer there and for one this action does not own - a green rain
    /// bush lives in the same `resourceClumps` collection (`ResourceClump.IsGreenRainBush`, ResourceClump.cs:131-138)
    /// but takes no tool at all and is another family's target. Both are target-identity failures for this action, so
    /// the caller refuses them with one word instead of swinging at a bush.
    /// </para>
    /// </summary>
    private static bool TryFindBreakableClump(
        StardewValley.GameLocation location,
        int targetX,
        int targetY,
        string expectedTargetId,
        out StardewValley.TerrainFeatures.ResourceClump? clump,
        out string toolKind,
        out int requiredUpgrade)
    {
        clump = FindDebrisTarget(location, targetX, targetY, expectedTargetId, out _);
        toolKind = string.Empty;
        requiredUpgrade = 0;
        return clump is not null && TryGetDebrisToolRequirement(clump, out toolKind, out requiredUpgrade);
    }

    /// <summary>
    /// The footprint tile to swing at: the one nearest the actor, ties to the lowest row then the lowest column.
    ///
    /// <para>
    /// Any footprint tile hits the clump, because `GameLocation.performToolAction` matches it by bounding box
    /// (GameLocation.cs:16265) - but the swing and the reach test must name the SAME tile. The reach test asks whether
    /// the actor is one step from ANY footprint tile, so an actor beside the far corner of a 2x2 boulder is in reach
    /// while the anchor is two tiles away; swinging at the anchor from there would pass the admission and hit nothing.
    /// </para>
    /// </summary>
    internal static (int X, int Y) NearestFootprintTile(Farmer actor, StardewValley.TerrainFeatures.ResourceClump clump)
    {
        int actorX = (int)actor.Tile.X;
        int actorY = (int)actor.Tile.Y;
        (int X, int Y) best = ((int)clump.Tile.X, (int)clump.Tile.Y);
        int bestDistance = int.MaxValue;
        foreach ((int X, int Y) tile in DebrisFootprint(clump))
        {
            int distance = Math.Max(Math.Abs(tile.X - actorX), Math.Abs(tile.Y - actorY));
            if (distance < bestDistance || (distance == bestDistance && (tile.Y, tile.X).CompareTo((best.Y, best.X)) < 0))
            {
                bestDistance = distance;
                best = tile;
            }
        }
        return best;
    }

    /// <summary>
    /// How many DROPPED ITEMS the location is currently carrying as loose debris.
    ///
    /// <para>
    /// Counting `location.debris` entries would not answer this: every swing at a clump also spawns four texture chunks
    /// (`Game1.createRadialDebris(location, debrisType, ..., resource: false)`, ResourceClump.cs:243), so the collection
    /// grows by four whether or not anything was dropped. The drops this action waits for are the ones that carry an
    /// Item - `createItemDebris` (Game1.cs:10736-10745) and the `item: true` radial path (:10767-10782), which is what
    /// `destroy` reaches for every clump index it publishes (:299-307, :337-341, :374-390) - and the dust carries none,
    /// so the item-carrying subset is exactly the native drop. An axe carrying ShavingEnchantment also ejects a 709 on
    /// its own (:236-242), which is why the sample is taken immediately before the destroying swing rather than once at
    /// the start.
    /// </para>
    /// </summary>
    private static int CountDroppedItemDebris(StardewValley.GameLocation location) =>
        location.debris.Count(entry => entry?.item is not null);

    /// <summary>
    /// The reason word for a pack that cannot satisfy one clump's native tool requirement.
    ///
    /// <para>
    /// `ResolveOwnedTool` is the ONE place that compares an owned level against a required one, and its word for the miss
    /// is `tool_upgrade_insufficient:&lt;category&gt;:&lt;need&gt;:&lt;have&gt;` - right for an action row that declares a
    /// tier, and misleading here: the caller cannot satisfy it by re-reading the observation, because the CLUMP needs a
    /// better axe and every clump this action publishes carries its own `required_upgrade`. So the action names the miss
    /// in its own vocabulary and keeps the resolver's exact numbers in the detail.
    /// </para>
    /// </summary>
    internal static string ClumpToolRefusalCode(string resolutionRefusal) =>
        resolutionRefusal.StartsWith("tool_upgrade_insufficient:", StringComparison.Ordinal)
            ? "clump_tool_too_weak"
            : resolutionRefusal;

    private static string DescribeClumpToolRefusal(string expectedTargetId, int targetX, int targetY, int parent, string toolKind, int requiredUpgrade, DeclaredToolResolution resolution)
    {
        string token = new RefusalLayerToken(RefusalLayerKind.Tool, toolKind).Format();
        string refusedBy = resolution.RefusalCode ?? $"tool_not_selected:{resolution.Category}";
        return $"target={expectedTargetId};tile={targetX},{targetY};parent={parent};tool={toolKind};required_upgrade={requiredUpgrade};best_owned_upgrade={resolution.OwnedUpgrade};tool_refusal={refusedBy};blocked_by={token}";
    }

    private static StardewValley.TerrainFeatures.ResourceClump? FindDebrisTarget(StardewValley.GameLocation location, int targetX, int targetY, string expectedTargetId, out int clumpIndex)
    {
        clumpIndex = -1;
        for (int index = 0; index < location.resourceClumps.Count; index++)
        {
            StardewValley.TerrainFeatures.ResourceClump clump = location.resourceClumps[index];
            Point tile = new((int)clump.Tile.X, (int)clump.Tile.Y);
            string targetId = BuildDebrisTargetId(location, index, clump);
            // Identity matching is deliberately independent from player range.
            // The caller applies the footprint-aware reach predicate after it
            // resolves this exact source-bound object, so discovery and
            // execution cannot disagree for multi-tile ResourceClumps.
            if (tile.X == targetX && tile.Y == targetY && string.Equals(targetId, expectedTargetId, StringComparison.Ordinal))
            {
                clumpIndex = index;
                return clump;
            }
        }
        return null;
    }

    /// <summary>
    /// The identity `debrisTargets` publishes for the resource clump ANCHORED on one tile, or null when no clump starts
    /// there.
    ///
    /// The family's row is per clump, and a clump is named by its position in `location.resourceClumps` and its anchor
    /// tile (`<see cref="FindDebrisTarget"/>` resolves a request the same way), so a tile inside a footprint but not on its
    /// anchor has no row of this family - which is a different fact from a tile nothing stands on.
    /// </summary>
    internal static string? DebrisTargetIdAt(StardewValley.GameLocation location, int x, int y)
    {
        for (int index = 0; index < location.resourceClumps.Count; index++)
        {
            StardewValley.TerrainFeatures.ResourceClump clump = location.resourceClumps[index];
            if ((int)clump.Tile.X == x && (int)clump.Tile.Y == y) return BuildDebrisTargetId(location, index, clump);
        }
        return null;
    }

    internal static string BuildDebrisTargetId(StardewValley.GameLocation location, int index, StardewValley.TerrainFeatures.ResourceClump clump)
    {
        string raw = $"{location.NameOrUniqueName}:{index}:{(int)clump.Tile.X},{(int)clump.Tile.Y}:{clump.parentSheetIndex.Value}:{clump.width.Value}x{clump.height.Value}";
        return $"debris_{Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(raw))).ToLowerInvariant()[..16]}";
    }

    /// <summary>
    /// Every tile a ResourceClump occupies, from the same origin-plus-extent reading the target identity and the
    /// discovery radius already use (<c>clump.Tile</c> plus <c>width</c>/<c>height</c>): a 2x2 big rock or stump is four
    /// tiles, not the one its anchor names.
    /// </summary>
    internal static System.Collections.Generic.IReadOnlyList<(int X, int Y)> DebrisFootprint(StardewValley.TerrainFeatures.ResourceClump clump)
    {
        int left = (int)clump.Tile.X;
        int top = (int)clump.Tile.Y;
        int width = clump.width.Value;
        int height = clump.height.Value;
        var tiles = new (int X, int Y)[width * height];
        int index = 0;
        for (int offsetX = 0; offsetX < width; offsetX++)
            for (int offsetY = 0; offsetY < height; offsetY++)
                tiles[index++] = (left + offsetX, top + offsetY);
        return tiles;
    }

    internal static bool IsDebrisFootprintWithinChebyshev(Farmer player, StardewValley.TerrainFeatures.ResourceClump clump, int radius) =>
        DebrisFootprint(clump).Any(tile =>
            Math.Abs(tile.X - (int)player.Tile.X) <= radius
            && Math.Abs(tile.Y - (int)player.Tile.Y) <= radius);

    /// <summary>
    /// The SCYTHE half of the one harvest request: exactly one ready Scythe-method crop (wheat, amaranth) - or a dead
    /// crop, which only this branch can clear - through the native `HoeDirt.performToolAction` scythe branch (target
    /// version 1.6).
    ///
    /// <para>
    /// IT TAKES THE SCYTHE ITS OWN ROW CLAIMS (`tool:scythe`), so the caller names no slot and owns no held tool: the
    /// engine's own `MeleeWeapon.IsScythe` decides which scythes that branch accepts (MeleeWeapon.cs:504-516), and the
    /// `(W)66` scythe only WIDENS the branch (`t.ItemId == "66"`, HoeDirt.cs:714), which is not a reason to refuse a
    /// target this branch owns. A pack with no scythe at all is `tool_not_owned:scythe` before the tile is even read.
    /// </para>
    /// <para>
    /// WHAT IT NEVER TOUCHES: an immature crop. `ScytheCropTarget` is the one admission for the branch and it demands
    /// either <c>dead</c> or <c>readyForHarvest()</c> with `GetHarvestMethod() == Scythe`, so a growing crop is refused by
    /// name (`scythe_crop_target_not_ready` / `scythe_crop_target_unavailable`) rather than cut - the refusal that keeps
    /// this branch from leveling a field she is waiting on.
    /// </para>
    /// </summary>
    private LocalExecutionReceipt RequestHarvestCropWithScythe(string requestId, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        if (this.AdmitLocalExecution(requestId, requestedDeadlineMs, AdmissionActionabilityProfile.Physical, out string executionId, out long nowMs) is LocalExecutionReceipt admissionRejection)
            return admissionRejection;
        if (ResolveDeclaredTool(Game1.player.Items, "harvest_crop").RefusalCode is { } toolRefusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, toolRefusal, DescribeDeclaredToolRefusal(Game1.player.Items, "harvest_crop", toolRefusal));
        if (string.IsNullOrWhiteSpace(expectedTargetId))
        {
            if (!TryMintTileTargetAtExecution("harvest_crop", Game1.player.currentLocation, targetX, targetY, out string minted, out TileTargetRefusal unnamed))
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, unnamed.ReasonCode, unnamed.Evidence);
            if (Game1.player.currentLocation.terrainFeatures.TryGetValue(new Vector2(targetX, targetY), out StardewValley.TerrainFeatures.TerrainFeature? precheckFeature)
                && precheckFeature is StardewValley.TerrainFeatures.HoeDirt precheckDirt
                && precheckDirt.crop is { } precheckCrop
                && !ScytheCropTarget(
                    hasCrop: true,
                    forageCrop: precheckCrop.forageCrop.Value,
                    readyForHarvest: precheckDirt.readyForHarvest(),
                    harvestMethod: precheckCrop.GetHarvestMethod(),
                    dead: precheckCrop.dead.Value,
                    out _))
            {
                return this.RememberTerminal(
                    requestId,
                    executionId,
                    ExecutionState.Rejected,
                    $"scythe_crop_target_not_ready:{TileOccupantKind.Crop}:{TileTargetMint.RefusedByAdmission}",
                    $"found={TileOccupantKind.Crop};reason={TileTargetMint.RefusedByAdmission}");
            }
            expectedTargetId = minted;
        }
        if (!IsCropTargetInRange(Game1.player, targetX, targetY))
        {
            return this.TryBeginToolApproach(
                requestId,
                executionId,
                "harvest_crop",
                Game1.player.currentLocation,
                targetX,
                targetY,
                expectedTargetId,
                (arrivalExecutionId, arrivalRequestId) => this.ExecuteScytheCrop(arrivalExecutionId, arrivalRequestId, targetX, targetY, expectedTargetId, requestedDeadlineMs),
                nowMs,
                requestedDeadlineMs);
        }

        return this.ExecuteScytheCrop(executionId, requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs);
    }

    /// <summary>
    /// One harvest-method word for the wire: the engine's own <c>HarvestMethod</c> member, lower-cased.
    ///
    /// <para>
    /// The row publishes the METHOD rather than the engine call name, because the method is the fact the ONE crop action
    /// dispatches on: <c>grab</c> is answered by the hand pick and <c>scythe</c> by the scythe branch - and a dead crop,
    /// which neither may promise a harvest for, ignores the method entirely. The target version declares exactly
    /// <c>Grab</c> and <c>Scythe</c>, read from the shipped assembly rather than restated here, so an added member reaches
    /// the Host as a named refusal instead of a silently wrong word.
    /// </para>
    /// </summary>
    internal static string HarvestMethodName(StardewValley.GameData.Crops.HarvestMethod method) =>
        method.ToString().ToLowerInvariant();

    /// <summary>
    /// Which crop tiles the scythe owns, as ONE decision read by both the discovery radar and the
    /// execution admission.
    ///
    /// <para>
    /// The engine gives a scythe exactly two ways to finish a crop tile, and they are different
    /// terminals: the harvest branch (<c>HoeDirt.performToolAction</c>, HoeDirt.cs:713-731) fires only for
    /// <c>GetHarvestMethod() == Scythe</c> and only when <c>readyForHarvest()</c>, and the dead branch
    /// (HoeDirt.cs:732-735) fires for <c>crop.dead.Value</c> alone — any crop, any harvest method, no
    /// readiness test. A crop goes dead when the season turns over (<c>Crop.newDay</c> calls <c>Kill()</c>
    /// for an outdoor crop that is out of season, Crop.cs:835-839).
    /// </para>
    /// <para>
    /// <paramref name="deadCrop"/> is the discriminator for the caller: true means this tile can only be
    /// CLEARED, and nothing will drop.
    /// </para>
    /// </summary>
    internal static bool ScytheCropTarget(
        bool hasCrop,
        bool forageCrop,
        bool readyForHarvest,
        StardewValley.GameData.Crops.HarvestMethod harvestMethod,
        bool dead,
        out bool deadCrop)
    {
        deadCrop = hasCrop && dead;
        if (deadCrop) return true;
        return hasCrop
            && !forageCrop
            && readyForHarvest
            && harvestMethod == StardewValley.GameData.Crops.HarvestMethod.Scythe;
    }

    private LocalExecutionReceipt ExecuteScytheCrop(string executionId, string requestId, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        if (!TrySelectDeclaredTool(Game1.player, "harvest_crop", out DeclaredToolSelection selection, out string toolRefusalCode))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, toolRefusalCode, DescribeDeclaredToolRefusal(Game1.player.Items, "harvest_crop", toolRefusalCode));
        ExecutionState state;
        string reasonCode;
        string evidence;
        try
        {
            if (selection.Tool is not MeleeWeapon weapon || !weapon.isScythe())
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, $"tool_not_selected:{selection.Category}", $"slot={selection.Slot}");
            GameLocation location = Game1.player.currentLocation;
            Vector2 tile = new(targetX, targetY);
            if (!location.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature? feature)
                || feature is not StardewValley.TerrainFeatures.HoeDirt dirt
                || dirt.crop is null
                || !ScytheCropTarget(
                    hasCrop: true,
                    forageCrop: dirt.crop.forageCrop.Value,
                    readyForHarvest: dirt.readyForHarvest(),
                    harvestMethod: dirt.crop.GetHarvestMethod(),
                    dead: dirt.crop.dead.Value,
                    out bool deadCrop)
                || !string.Equals(BuildCropTargetId(location, targetX, targetY, dirt.crop.netSeedIndex.Value, dirt.crop.indexOfHarvest.Value), expectedTargetId, StringComparison.Ordinal))
                return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "scythe_crop_target_unavailable", $"target={targetX},{targetY}");

            StardewValley.Crop crop = dirt.crop;
            string? harvestId = crop.indexOfHarvest.Value;
            string? cropSeedId = crop.netSeedIndex.Value ?? harvestId;
            string? harvestQualifiedItemId = harvestId is null ? null : StardewValley.ItemRegistry.Create(harvestId, 1).QualifiedItemId;
            // Native scythe harvest drops the crop as ground debris
            // (Crop.harvest Scythe branch calls Game1.createItemDebris), never
            // into the player inventory, and HoeDirt.performToolAction always
            // returns false for this path. The real postcondition is therefore
            // crop-gone + a matching ground drop, not inventory growth.
            //
            // A DEAD crop takes the engine's other branch (HoeDirt.cs:732-735): destroyCrop and no drop at all,
            // because Crop.harvest refuses a dead crop outright (Crop.cs:484-491). Its postcondition is the one
            // thing that branch guarantees - the crop is gone - and it promises nothing to the pack.
            int debrisBefore = harvestQualifiedItemId is null ? 0 : location.debris.Count(entry => entry?.item?.QualifiedItemId == harvestQualifiedItemId);
            float staminaBefore = Game1.player.Stamina;
            dirt.performToolAction(weapon, 0, tile);

            int debrisAfter = harvestQualifiedItemId is null ? 0 : location.debris.Count(entry => entry?.item?.QualifiedItemId == harvestQualifiedItemId);
            bool debrisGained = debrisAfter > debrisBefore;
            // native HoeDirt.destroyCrop() clears crop but keeps the HoeDirt
            // terrainFeature, so the postcondition is crop-gone (crop is null or
            // the HoeDirt itself was removed), not HoeDirt-gone.
            bool cropGone = !location.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature? afterFeature)
                || !ReferenceEquals(afterFeature, dirt)
                || ((StardewValley.TerrainFeatures.HoeDirt)afterFeature).crop is null;
            float staminaAfter = Game1.player.Stamina;
            float staminaDelta = staminaAfter - staminaBefore;
            // Scythe harvest goes through HoeDirt.performToolAction with a MeleeWeapon;
            // no native path deducts stamina for a melee swing, so the expected
            // embodied cost is exactly zero.
            float expectedStaminaCost = 0f;
            bool succeeded = cropGone && (deadCrop || debrisGained);
            evidence = $"target={expectedTargetId};crop={cropSeedId ?? "unknown"};harvested_item={harvestQualifiedItemId ?? "none"};crop_dead={deadCrop.ToString().ToLowerInvariant()};debris_before={debrisBefore};debris_after={debrisAfter};crop_removed={cropGone.ToString().ToLowerInvariant()};stamina_before={staminaBefore.ToString("0.####", CultureInfo.InvariantCulture)};stamina_after={staminaAfter.ToString("0.####", CultureInfo.InvariantCulture)};stamina_delta={staminaDelta.ToString("0.####", CultureInfo.InvariantCulture)};expected_stamina_cost={expectedStaminaCost.ToString("0.####", CultureInfo.InvariantCulture)};native_scythe={debrisGained.ToString().ToLowerInvariant()}";
            state = succeeded ? ExecutionState.Succeeded : ExecutionState.Uncertain;
            reasonCode = !succeeded
                ? "scythe_crop_harvest_postcondition_unavailable"
                : deadCrop ? "dead_crop_cleared" : "scythe_crops_harvested";
        }
        finally
        {
            RestoreToolSelection(Game1.player, selection);
        }
        evidence += $";{SelectionSuffix(selection)}";
        return this.RememberTerminal(requestId, executionId, state, reasonCode, evidence);
    }

    /// <summary>
    /// The native per-clump tool requirement, from ResourceClump.performToolAction's
    /// own switch on parentSheetIndex (ResourceClump.cs:150-234): clump 600 needs an
    /// Axe at upgrade 1, 602 an Axe at 2, 148/622 a Pickaxe at 3, 672 a Pickaxe at 2,
    /// and 752/754/756/758 any Pickaxe. ONE table, so the discovery projection and
    /// the execution admission cannot drift apart, and a future target-version
    /// change to the native switch has exactly one place to land. Returns false for a
    /// clump the native switch does not own.
    /// </summary>
    internal static bool TryGetDebrisToolRequirement(StardewValley.TerrainFeatures.ResourceClump clump, out string toolKind, out int requiredUpgrade)
    {
        toolKind = clump.parentSheetIndex.Value switch
        {
            600 or 602 => "axe",
            148 or 622 or 672 or 752 or 754 or 756 or 758 => "pickaxe",
            _ => "unsupported",
        };
        requiredUpgrade = clump.parentSheetIndex.Value switch
        {
            600 => 1,
            602 => 2,
            148 or 622 => 3,
            672 => 2,
            _ => 0,
        };
        return toolKind != "unsupported";
    }

    internal static bool IsValidDebrisTool(StardewValley.TerrainFeatures.ResourceClump clump, Tool tool, out string toolKind, out int requiredUpgrade)
    {
        if (!TryGetDebrisToolRequirement(clump, out toolKind, out requiredUpgrade))
            return false;
        return (toolKind == "axe" && tool is Axe && tool.UpgradeLevel >= requiredUpgrade)
            || (toolKind == "pickaxe" && tool is Pickaxe && tool.UpgradeLevel >= requiredUpgrade);
    }

    /// <summary>
    /// Load exactly five Coffee Beans into one idle, empty Keg through the
    /// version-locked normal GameLocation.checkAction ingress. The bridge
    /// never invokes PlaceInMachine or Object.performObjectDropInAction: those
    /// are downstream helpers; checkAction owns target routing, probe, commit,
    /// and the native active-item consumption boundary.
    /// </summary>
}

/// <summary>
/// THE TWO NATIVE PATHS ONE CROP ROW CAN OWE, chosen by the crop's own data rather than by the caller.
///
/// <para>
/// It is an enum and not two booleans because the row has exactly these answers: `Grab` is the hand pick a farmer makes at
/// a ripe crop and `Scythe` is the `MeleeWeapon` swing at a scythe-method crop or at a dead one. A third would mean a third
/// native entry, and `harvest_crop` would have to publish a third way to reach it - which is why the pair lives on the
/// dispatcher (`HarvestCropRouteOf`) instead of on the wire.
/// </para>
/// </summary>
internal enum HarvestCropRoute
{
    /// <summary>The engine's own hand pick: `HoeDirt.performUseAction`, the terminal of a player's `checkAction`.</summary>
    Grab,

    /// <summary>The scythe branch: `HoeDirt.performToolAction` with a `MeleeWeapon` the engine accepts as a scythe.</summary>
    Scythe,
}
