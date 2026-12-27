using System.Globalization;
using GameBuddy.Stardew.Core;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.GameData.Machines;
using StardewValley.Tools;
using StardewValley.Characters;

namespace GameBuddy.Stardew;

internal sealed partial class ExecutionManager
{
    public LocalExecutionReceipt RequestLocalLoadMachineInput(string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs)
    {
        // SHE NAMES THE TILE, THE BODY NAMES THE MACHINE. Read ONCE, before the gate mints, so an absent request never
        // starts reporting itself as the caller's after the body answered for it (`water_crop`'s rule).
        bool resolvedAtExecution = string.IsNullOrWhiteSpace(expectedTargetId);
        return this.RequestLocalTileTarget(
            "machine_load", requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            authorize: null,
            gate: location =>
            {
                expectedTargetId = ResolveMachineTarget(location, targetX, targetY, expectedTargetId);
                LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, AnyObject);
                if (held.Missing)
                    return new TileTargetRefusal("machine_load_input_not_owned_in_pack", $"item={expectedQualifiedItemId};named_slot={slot}");
                if (held.PresentButUnsupported || held.Item is not StardewValley.Object input)
                    return new TileTargetRefusal("machine_load_unsupported_input", $"item={expectedQualifiedItemId};slot={held.Slot};slot_item={held.Item?.QualifiedItemId ?? "none"};item_type={held.Item?.GetType().Name ?? "none"};named_slot={slot};reason=item_not_object");
                return MachineLoadRefusal(targetX, targetY, expectedTargetId, slot, held.Slot, input, resolvedAtExecution) is { } machineRefusal
                    ? new TileTargetRefusal(machineRefusal.ReasonCode, machineRefusal.Detail)
                    : null;
            },
            inReach: IsTileWithinNativeReach,
            execute: (executionId, admittedRequestId) => this.ExecuteMachineLoad(executionId, admittedRequestId, slot, targetX, targetY, expectedQualifiedItemId, expectedTargetId, resolvedAtExecution));
    }

    /// <summary>
    /// The identity a machine request acts on: the caller's when it named one, the live tile's otherwise - minted by the
    /// function <c>DiscoverMachineTargets</c> publishes every <c>machineTargets</c> row with.
    ///
    /// <para>
    /// The tile, not the caller, says which machine stands there - so an id that was never sent is answered here rather
    /// than by a guard that skips its comparison. The empty string when the tile holds no object at all is not an
    /// identity: the action's own gate refuses that case first, and by name.
    /// </para>
    /// </summary>
    private static string ResolveMachineTarget(GameLocation location, int targetX, int targetY, string expectedTargetId) =>
        expectedTargetId.Length > 0 || !location.objects.TryGetValue(new Vector2(targetX, targetY), out StardewValley.Object? machine)
            ? expectedTargetId
            : BuildMachineTargetId(location, targetX, targetY, machine.QualifiedItemId);

    internal readonly record struct MachineLoadRequirement(int ConsumedCount, int? ProcessingMinutes);

    /// <summary>
    /// Why this machine cannot take this item as a load right now, or null when it can.
    ///
    /// <para>
    /// THE ADMISSION IS THE MACHINE'S OWN. <c>Object.performObjectDropInAction(probe: true)</c> is the exact call
    /// <c>GameLocation.checkAction</c> makes before it performs a drop-in (GameLocation.cs:7768-7772), so it walks the
    /// machine's live <c>Data/Machines</c> rules through <c>MachineDataUtility.CanApplyOutput</c>
    /// (MachineDataUtility.cs:65-102) instead of a copy of those rules kept in this source. <c>probe: true</c> returns
    /// before <c>OutputMachine</c> (Object.cs:2472-2475), so nothing is consumed and no output is rolled.
    /// </para>
    /// <para>
    /// What this method decides is only what the machine's data cannot: whether the object on the tile is a machine this
    /// interaction path reaches at all, whether it is idle, and whether it names the tile the caller addressed. A refusal
    /// for the INPUT comes from the probe, and it names the inputs the machine's data does accept.
    /// </para>
    /// </summary>
    private static (string ReasonCode, string Detail)? MachineLoadRefusal(int targetX, int targetY, string expectedTargetId, int namedSlot, int liveSlot, StardewValley.Object input, bool resolvedAtExecution) =>
        DescribeMachineLoadRefusal(targetX, targetY, expectedTargetId, namedSlot, liveSlot, input) is { } refusal
            ? (refusal.ReasonCode, refusal.Detail + MachineIdentityClause("machine_load", resolvedAtExecution))
            : null;

    /// <summary>
    /// THE IDENTITY THE RECEIPT ACTED ON, in the receipt's own words: which half answered for it and the family it
    /// belongs to, appended to every machine refusal by the two wrappers above so no branch can forget it.
    ///
    /// <para>
    /// The ID itself is printed by each branch under the same <c>target=</c> field the machine bodies use, because the
    /// branch that already names both sides prints the caller's claim as <c>expected=</c> and printing it a second time
    /// under a second name would read as two facts.
    /// </para>
    /// </summary>
    private static string MachineIdentityClause(string actionId, bool resolvedAtExecution) =>
        $";{DescribeTargetIdentity(actionId, resolvedAtExecution)}";

    /// <summary>The identity the machine actions name in their own words, or empty when there is none to name.</summary>
    private static string MachineIdentityField(string expectedTargetId) =>
        expectedTargetId.Length == 0 ? string.Empty : $"target={expectedTargetId};";

    private static (string ReasonCode, string Detail)? DescribeMachineLoadRefusal(int targetX, int targetY, string expectedTargetId, int namedSlot, int liveSlot, StardewValley.Object input)
    {
        string slots = $"slot={liveSlot};named_slot={namedSlot}";
        string identity = MachineIdentityField(expectedTargetId);
        GameLocation location = Game1.player.currentLocation;
        Vector2 tile = new(targetX, targetY);
        if (!location.objects.TryGetValue(tile, out StardewValley.Object? machine))
            return ("machine_load_target_changed", $"{identity}tile={targetX},{targetY};{slots}");
        // A CALLER'S ID IS COMPARED WHEN THERE IS ONE, AND AN ABSENT ONE IS THE BODY'S OWN (see
        // `ResolvesMachineTargetAtExecution`): the tile names the machine, and a supplied id that disagrees is still refused
        // with both sides printed rather than silently accepted.
        if (!MachineTargetAgrees(location, targetX, targetY, machine, expectedTargetId))
            return ("machine_load_target_changed", $"tile={targetX},{targetY};expected={expectedTargetId};found={BuildMachineTargetId(location, targetX, targetY, machine.QualifiedItemId)};{slots}");
        if (machine.GetMachineData() is null || !IsMachineInteractionObject(machine))
            return ("machine_load_unsupported_machine", $"{identity}machine={machine.QualifiedItemId};accepts={UnavailableAcceptedInputs};{slots}");
        if (machine.heldObject.Value is not null || machine.readyForHarvest.Value || machine.MinutesUntilReady > 0)
            return ("machine_load_target_changed", $"{identity}machine={machine.QualifiedItemId};held={(machine.heldObject.Value?.QualifiedItemId ?? "none")};ready_for_harvest={machine.readyForHarvest.Value.ToString().ToLowerInvariant()};minutes_until_ready={machine.MinutesUntilReady};tile={targetX},{targetY};{slots}");
        if (!machine.performObjectDropInAction(input, probe: true, Game1.player))
            return ("machine_load_unsupported_input", $"{identity}machine={machine.QualifiedItemId};expected={input.QualifiedItemId};accepts={DescribeAcceptedMachineInputs(machine)};{DescribeAdditionalMachineInputs(machine, Game1.player)}{slots}");
        return null;
    }

    /// <summary>
    /// The machine's own <c>AdditionalConsumedItems</c>, the second half of what
    /// <c>performObjectDropInAction(probe: true)</c> checks that the trigger rows do not print: a Furnace takes
    /// copper ore x5 AND coal x1, so with no coal the probe refuses copper ore that its own `accepts=` list
    /// names. The refusal names the extra requirement and what the pack is short of, instead of sending the reader
    /// back to the same item the list already said it takes.
    /// </summary>
    private static string DescribeAdditionalMachineInputs(StardewValley.Object machine, Farmer player)
    {
        MachineData? machineData = machine.GetMachineData();
        if (machineData?.AdditionalConsumedItems is not { Count: > 0 } extras) return string.Empty;
        List<string> required = new();
        List<string> missing = new();
        foreach (var extra in extras)
        {
            required.Add($"{extra.ItemId} x{extra.RequiredCount}");
            int held = 0;
            foreach (Item? carried in player.Items)
                if (carried is not null && (carried.ItemId == extra.ItemId || carried.QualifiedItemId == extra.ItemId))
                    held += carried.Stack;
            if (held < extra.RequiredCount) missing.Add($"{extra.ItemId} x{extra.RequiredCount - held}");
        }
        return $"additional={string.Join(",", required)};missing={(missing.Count == 0 ? "none" : string.Join(",", missing))};";
    }

    /// <summary>
    /// Whether the native player interaction path reaches this object as a machine at all: <c>GameLocation.checkAction</c>
    /// performs <c>checkForAction</c>/drop-in only on an object whose <c>Type</c> is <c>Crafting</c> or <c>interactive</c>
    /// (GameLocation.cs:7758), which is the one entry both machine actions use. A machine whose data accepts an item but
    /// which that branch never reaches is refused by name rather than reported as an uncertain postcondition after a
    /// native no-op.
    /// </summary>
    internal static bool IsMachineInteractionObject(StardewValley.Object machine) => machine.Type is "Crafting" or "interactive";

    private const string UnavailableAcceptedInputs = "unavailable_in_machine_data";

    private const string NoAcceptedMachineInputs = "none_in_machine_data";

    /// <summary>
    /// The machine's own <c>ItemPlacedInMachine</c> trigger rows, enumerated ONCE for both readers: the refusal prose
    /// below and the acceptance the machine's target row publishes (<see cref="BridgeMachineTarget.Accepts"/>).
    ///
    /// <para>
    /// This is the trigger set the engine's admission matcher walks (<c>MachineDataUtility.CanApplyOutput</c>, decompiled
    /// <c>MachineDataUtility.cs:65-102</c>), and the fields copied here are exactly the ones it consults per row:
    /// <c>RequiredItemId</c>, <c>RequiredTags</c>, <c>RequiredCount</c> and the row's <c>Condition</c>. Nothing is decided
    /// at this layer - the admission is the machine's own <c>performObjectDropInAction(probe: true)</c>.
    /// </para>
    /// <para>
    /// null means the engine data cannot answer (the object has no machine data). An empty list is a DIFFERENT fact: the
    /// data was read and declares no item-placed rule, which the matcher can never match, so the machine takes no load.
    /// </para>
    /// </summary>
    private static IReadOnlyList<MachineInputTriggerRule>? ReadMachineInputTriggerRules(StardewValley.Object machine)
    {
        if (machine.GetMachineData() is not MachineData machineData) return null;
        List<MachineInputTriggerRule> rules = new();
        if (machineData.OutputRules is null) return rules;
        foreach (MachineOutputRule rule in machineData.OutputRules)
        {
            if (rule.Triggers is null) continue;
            foreach (MachineOutputTriggerRule trigger in rule.Triggers)
            {
                if (!trigger.Trigger.HasFlag(MachineOutputTrigger.ItemPlacedInMachine)) continue;
                rules.Add(new MachineInputTriggerRule(trigger.RequiredItemId, trigger.RequiredTags, trigger.RequiredCount, trigger.Condition is not null));
            }
        }
        return rules;
    }

    internal static MachineInputAcceptance? ReadMachineInputAcceptance(StardewValley.Object machine)
    {
        return MachineInputAcceptance.Derive(ReadMachineInputTriggerRules(machine));
    }

    private static string DescribeAcceptedMachineInputs(StardewValley.Object machine)
    {
        MachineInputAcceptance? acceptance = ReadMachineInputAcceptance(machine);
        if (acceptance is null) return UnavailableAcceptedInputs;
        return acceptance.Inputs.Count == 0 ? NoAcceptedMachineInputs : string.Join(",", acceptance.Inputs);
    }

    private LocalExecutionReceipt ExecuteMachineLoad(string executionId, string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, bool resolvedAtExecution)
    {
        LiveSlotResolution liveInput = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, AnyObject);
        if (liveInput.Missing)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "machine_load_input_not_owned_in_pack", $"item={expectedQualifiedItemId};named_slot={slot}");
        if (liveInput.PresentButUnsupported || liveInput.Item is not StardewValley.Object input)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "machine_load_unsupported_input", $"item={expectedQualifiedItemId};slot={liveInput.Slot};slot_item={liveInput.Item?.QualifiedItemId ?? "none"};item_type={liveInput.Item?.GetType().Name ?? "none"};named_slot={slot};reason=item_not_object");
        int liveSlot = liveInput.Slot;
        if (MachineLoadRefusal(targetX, targetY, expectedTargetId, slot, liveSlot, input, resolvedAtExecution) is { } machineRefusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, machineRefusal.ReasonCode, machineRefusal.Detail);

        GameLocation location = Game1.player.currentLocation;
        if (!location.objects.TryGetValue(new Vector2(targetX, targetY), out StardewValley.Object? machine))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "machine_load_target_changed", $"tile={targetX},{targetY};slot={liveSlot};named_slot={slot}");
        if (!TryReadMachineLoadRequirement(machine, input, Game1.player, location, out MachineLoadRequirement requirement))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "machine_load_unsupported_input", $"{MachineIdentityField(expectedTargetId)}machine={machine.QualifiedItemId};expected={expectedQualifiedItemId};accepts={DescribeAcceptedMachineInputs(machine)};{DescribeTargetIdentity("machine_load", resolvedAtExecution)};slot={liveSlot};named_slot={slot}");

        int stackBefore = input.Stack;
        int previousSlot = Game1.player.CurrentToolIndex;
        bool nativeHandled;
        try
        {
            Game1.player.CurrentToolIndex = liveSlot;
            nativeHandled = location.checkAction(new xTile.Dimensions.Location(targetX, targetY), Game1.viewport, Game1.player);
        }
        finally
        {
            Game1.player.CurrentToolIndex = previousSlot;
        }

        int stackAfter = Game1.player.Items[liveSlot] is StardewValley.Object remainingStack ? remainingStack.Stack : 0;
        string? lastInput = machine.lastInputItem.Value?.QualifiedItemId;
        string? held = machine.heldObject.Value?.QualifiedItemId;
        bool consumedTheDeclaredCount = stackBefore - stackAfter == requirement.ConsumedCount;
        bool machineRecordedTheInput = string.Equals(lastInput, expectedQualifiedItemId, StringComparison.Ordinal);
        // Object.OutputMachine sets `readyForHarvest` exactly when the computed window is zero (Object.cs:2581-2585),
        // so readiness and the window are one fact; a receipt that disagrees is not describing a native load.
        bool windowAgrees = requirement.ProcessingMinutes is int expectedMinutes
            ? machine.MinutesUntilReady == expectedMinutes
            : machine.MinutesUntilReady >= 0;
        bool readinessAgrees = machine.readyForHarvest.Value == (machine.MinutesUntilReady == 0);
        bool succeeded = nativeHandled && consumedTheDeclaredCount && machineRecordedTheInput && held is not null && windowAgrees && readinessAgrees;
        string evidence = $"location={location.NameOrUniqueName};target={expectedTargetId};tile={targetX},{targetY};machine={machine.QualifiedItemId};{DescribeTargetIdentity("machine_load", resolvedAtExecution)};slot={liveSlot};named_slot={slot};input={expectedQualifiedItemId};input_stack_before={stackBefore};input_consumed={requirement.ConsumedCount};input_stack_after={stackAfter};last_input={lastInput ?? "none"};held={held ?? "none"};ready_for_harvest={machine.readyForHarvest.Value.ToString().ToLowerInvariant()};minutes_until_ready={machine.MinutesUntilReady};expected_minutes_until_ready={(requirement.ProcessingMinutes is int derivedMinutes ? derivedMinutes.ToString(CultureInfo.InvariantCulture) : "unavailable")};native_check_action={nativeHandled.ToString().ToLowerInvariant()}";
        return this.SettlePostcondition(requestId, executionId, succeeded, "machine_input_loaded", "machine_load_postcondition_unavailable", evidence);
    }

    /// <summary>
    /// The load which one input of this machine IS, read through the same lookup the engine's own admission performs
    /// (<c>MachineDataUtility.TryGetMachineOutputRule</c>, the call Object.cs:2450 makes when it places an item in a
    /// machine): which output rule and trigger rule match, how many items that trigger consumes, and the processing
    /// window.
    /// </summary>
    internal static bool TryReadMachineLoadRequirement(StardewValley.Object machine, StardewValley.Object input, Farmer who, GameLocation location, out MachineLoadRequirement requirement)
    {
        requirement = default;
        MachineData? machineData = machine.GetMachineData();
        if (machineData?.OutputRules is null)
            return false;
        if (!MachineDataUtility.TryGetMachineOutputRule(machine, machineData, MachineOutputTrigger.ItemPlacedInMachine, input, who, location,
                out MachineOutputRule outputRule, out MachineOutputTriggerRule triggerRule, out _, out _))
            return false;
        requirement = new MachineLoadRequirement(triggerRule.RequiredCount, TryDeriveProcessingMinutes(machineData, outputRule, machine, input, who, location));
        return true;
    }

    /// <summary>
    /// The processing window the matched rule declares, mirroring Object.OutputMachine's own derivation
    /// (Object.cs:2571-2581), or null when the duration is code-owned: an <c>OutputMethod</c> supplies its own minutes
    /// through <c>overrideMinutesUntilReady</c> (MachineDataUtility.GetOutputItem), and this derivation must not run it.
    /// </summary>
    private static int? TryDeriveProcessingMinutes(MachineData machineData, MachineOutputRule outputRule, StardewValley.Object machine, StardewValley.Object input, Farmer who, GameLocation location)
    {
        if (outputRule.OutputItem is not null
            && outputRule.OutputItem.Any(output => !string.IsNullOrEmpty(output.OutputMethod)))
            return null;
        int minutes = 0;
        if (outputRule.MinutesUntilReady >= 0 || outputRule.DaysUntilReady >= 0)
            minutes = outputRule.DaysUntilReady >= 0
                ? Utility.CalculateMinutesUntilMorning(Game1.timeOfDay, outputRule.DaysUntilReady)
                : outputRule.MinutesUntilReady;
        return (int)Utility.ApplyQuantityModifiers(minutes, machineData.ReadyTimeModifiers, machineData.ReadyTimeModifierMode, location, who, machine.heldObject.Value, input);
    }

    /// <summary>
    /// Collect a ready machine's output, when the native machine time lifecycle has already made it ready. Like loading,
    /// this enters through GameLocation.checkAction; it never clears held output or adds to the inventory itself.
    /// </summary>
    public LocalExecutionReceipt RequestLocalCollectMachineOutput(string requestId, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        // The same two halves as `machine_load`: the tile is the caller's, the machine's identity is the body's.
        bool resolvedAtExecution = string.IsNullOrWhiteSpace(expectedTargetId);
        return this.RequestLocalTileTarget(
            "machine_collect_output", requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.Physical,
            authorize: null,
            gate: location =>
            {
                expectedTargetId = ResolveMachineTarget(location, targetX, targetY, expectedTargetId);
                return MachineCollectRefusal(targetX, targetY, expectedTargetId, resolvedAtExecution) is { } refusal
                    ? new TileTargetRefusal(refusal.ReasonCode, refusal.Detail)
                    : null;
            },
            inReach: IsTileWithinNativeReach,
            execute: (executionId, admittedRequestId) => this.ExecuteMachineCollectOutput(executionId, admittedRequestId, targetX, targetY, expectedTargetId, resolvedAtExecution));
    }

    /// <summary>
    /// Why this machine's output cannot be collected right now, or null when it can. The ready state is the machine's own
    /// (<c>readyForHarvest</c> is set only when the processing window reaches zero, Object.cs:2581-2585), and the identity
    /// check is the same one loading uses, so both actions address the machine the same way.
    /// </summary>
    private static (string ReasonCode, string Detail)? MachineCollectRefusal(int targetX, int targetY, string expectedTargetId, bool resolvedAtExecution) =>
        DescribeMachineCollectRefusal(targetX, targetY, expectedTargetId) is { } refusal
            ? (refusal.ReasonCode, refusal.Detail + MachineIdentityClause("machine_collect_output", resolvedAtExecution))
            : null;

    private static (string ReasonCode, string Detail)? DescribeMachineCollectRefusal(int targetX, int targetY, string expectedTargetId)
    {
        string identity = MachineIdentityField(expectedTargetId);
        GameLocation location = Game1.player.currentLocation;
        Vector2 tile = new(targetX, targetY);
        if (!location.objects.TryGetValue(tile, out StardewValley.Object? machine)
            || !MachineTargetAgrees(location, targetX, targetY, machine, expectedTargetId))
            return ("machine_collect_target_changed", $"tile={targetX},{targetY};expected={expectedTargetId};found={(machine is null ? "none" : BuildMachineTargetId(location, targetX, targetY, machine.QualifiedItemId))}");
        if (machine.GetMachineData() is not MachineData machineData || !IsMachineInteractionObject(machine))
            return ("machine_collect_unsupported_machine", $"{identity}machine={machine.QualifiedItemId}");
        if (machine.heldObject.Value is not StardewValley.Object heldObject || !machine.readyForHarvest.Value || machine.MinutesUntilReady != 0)
            return ("machine_collect_target_not_ready", $"{identity}machine={machine.QualifiedItemId};held={(machine.heldObject.Value?.QualifiedItemId ?? "none")};ready_for_harvest={machine.readyForHarvest.Value.ToString().ToLowerInvariant()};minutes_until_ready={machine.MinutesUntilReady};tile={targetX},{targetY}");
        // A machine that accepts a load while full takes the ACTOR'S held item through the drop-in branch before the
        // collect branch can run (GameLocation.cs:7766-7787), so the hands must be free for exactly those machines.
        if (machineData.AllowLoadWhenFull && Game1.player.ActiveObject is not null)
            return ("machine_collect_hands_not_free", $"{identity}machine={machine.QualifiedItemId};carried={Game1.player.ActiveObject.QualifiedItemId};output={heldObject.QualifiedItemId}");
        return null;
    }

    private LocalExecutionReceipt ExecuteMachineCollectOutput(string executionId, string requestId, int targetX, int targetY, string expectedTargetId, bool resolvedAtExecution)
    {
        if (MachineCollectRefusal(targetX, targetY, expectedTargetId, resolvedAtExecution) is { } refusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, refusal.ReasonCode, refusal.Detail);

        GameLocation location = Game1.player.currentLocation;
        if (!location.objects.TryGetValue(new Vector2(targetX, targetY), out StardewValley.Object? machine))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "machine_collect_target_changed", $"tile={targetX},{targetY}");
        StardewValley.Object output = machine.heldObject.Value;
        if (!Game1.player.couldInventoryAcceptThisItem(output))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "machine_output_inventory_full", $"target={expectedTargetId};output={output.QualifiedItemId}");
        int outputBefore = CountCarried(Game1.player, output.QualifiedItemId);
        int outputStackBefore = output.Stack;
        bool nativeHandled = location.checkAction(new xTile.Dimensions.Location(targetX, targetY), Game1.viewport, Game1.player);
        int outputAfter = CountCarried(Game1.player, output.QualifiedItemId);
        bool succeeded = nativeHandled
            && machine.heldObject.Value is null
            && !machine.readyForHarvest.Value
            && machine.MinutesUntilReady <= 0
            && outputAfter == outputBefore + outputStackBefore;
        string evidence = $"location={location.NameOrUniqueName};target={expectedTargetId};tile={targetX},{targetY};machine={machine.QualifiedItemId};{DescribeTargetIdentity("machine_collect_output", resolvedAtExecution)};output={output.QualifiedItemId};output_stack={outputStackBefore};input={(machine.lastInputItem.Value?.QualifiedItemId ?? "none")};ready_before=true;minutes_until_ready_before=0;inventory_output_before={outputBefore};inventory_output_after={outputAfter};held_after={(machine.heldObject.Value?.QualifiedItemId ?? "none")};ready_after={machine.readyForHarvest.Value.ToString().ToLowerInvariant()};native_check_action={nativeHandled.ToString().ToLowerInvariant()}";
        return this.SettlePostcondition(requestId, executionId, succeeded, "machine_output_collected", "machine_collect_postcondition_unavailable", evidence);
    }

    private static int CountCarried(Farmer who, string qualifiedItemId) =>
        who.Items.OfType<StardewValley.Object>().Where(item => string.Equals(item.QualifiedItemId, qualifiedItemId, StringComparison.Ordinal)).Sum(item => item.Stack);

    /// <summary>Published read-only machine inspection. It reads only the live machine object and never invokes the interaction menu or mutates machine state.</summary>
    public LocalExecutionReceipt RequestLocalInspectMachine(string requestId, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs) =>
        this.RequestLocalTileTarget(
            "machine_inspect", requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs,
            AdmissionActionabilityProfile.General,
            authorize: this.AuthorizeActorOnReadyWorld,
            gate: location => DescribeMachineInspectRefusal(location, targetX, targetY, expectedTargetId, out _),
            inReach: IsMachineTargetInRange,
            execute: (executionId, admittedRequestId) => this.ExecuteMachineInspect(executionId, admittedRequestId, targetX, targetY, expectedTargetId, requestedDeadlineMs));

    /// <summary>
    /// What makes this tile an inspection this request can perform: a machine is placed there and it is the one the
    /// request named. The gate asks it before the walk and the body asks it again after one.
    /// </summary>
    private static TileTargetRefusal? DescribeMachineInspectRefusal(
        GameLocation location, int targetX, int targetY, string expectedTargetId, out StardewValley.Object? machine)
    {
        machine = null;
        string tile = $"target={targetX},{targetY}";
        if (!location.objects.TryGetValue(new Vector2(targetX, targetY), out StardewValley.Object? placed))
            return new TileTargetRefusal("machine_target_changed", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.MachineNotPresent}");
        machine = placed;
        if (machine.GetMachineData() is null)
            return new TileTargetRefusal("machine_target_changed", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.NotAMachine}");
        return MachineTargetAgrees(location, targetX, targetY, machine, expectedTargetId)
            ? null
            : new TileTargetRefusal("machine_target_changed", $"{tile};{TileTargetRefusalClause.Field}{TileTargetRefusalClause.TargetIdChanged}");
    }

    /// <summary>
    /// Whether the machine on this tile is the one a caller named - or whether there was no name to compare.
    ///
    /// <p>
    /// SHE NAMES THE TILE, THE EXECUTOR NAMES THE OBJECT. `machine_load`, `machine_collect_output` and `machine_inspect`
    /// declare `expectedTargetId` as `ResolvedAtExecution` (`FarmhandActionDefinitions.MachineLoad` and siblings), which
    /// makes the argument optional in a plan node: the identity is a pure function of `(location, x, y, qualifiedItemId)`
    /// (<see cref="BuildMachineTargetId"/>), so the body answers it on the game thread from the tile the request carried.
    /// An id that WAS sent is still a claim about which machine stands there, and a tile that now holds a different one
    /// stays refused - that refusal is the reading a caller acts on by re-observing.
    /// </p>
    /// <p>
    /// MEASURED `multiplayer-loop-de5fe8ed`: she read the tills with `stardew_observe({ tiles })`, which publishes
    /// `x`/`y` and no `machineTargets` id, so a script that had to carry the id compiled to nothing and the turn ended
    /// in `plan_script_empty_no_builder_call` after ninety seconds.
    /// </p>
    /// </summary>
    private static bool MachineTargetAgrees(GameLocation location, int targetX, int targetY, StardewValley.Object machine, string expectedTargetId) =>
        expectedTargetId.Length == 0 || string.Equals(BuildMachineTargetId(location, targetX, targetY, machine.QualifiedItemId), expectedTargetId, StringComparison.Ordinal);

    private LocalExecutionReceipt ExecuteMachineInspect(string executionId, string requestId, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        StardewValley.GameLocation location = Game1.player.currentLocation;
        // THE SAME PREDICATE THE GATE ASKED, after the walk.
        if (DescribeMachineInspectRefusal(location, targetX, targetY, expectedTargetId, out StardewValley.Object? resolved) is { } refusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, refusal.ReasonCode, refusal.Evidence);
        StardewValley.Object machine = resolved!;

        LocalMachineInspectionSpec specification = new(executionId, requestId, location.NameOrUniqueName, targetX, targetY, expectedTargetId, this.revision, requestedDeadlineMs);
        string? held = machine.heldObject.Value?.QualifiedItemId;
        string? input = machine.lastInputItem.Value?.QualifiedItemId;
        string evidence = $"location={specification.Location};target={expectedTargetId};tile={targetX},{targetY};machine={machine.QualifiedItemId};ready_for_harvest={machine.readyForHarvest.Value.ToString().ToLowerInvariant()};minutes_until_ready={machine.MinutesUntilReady};held={held ?? "none"};last_input={input ?? "none"}";
        return this.RememberTerminal(requestId, executionId, ExecutionState.Succeeded, "machine_inspected", evidence);
    }


    /// <summary>Experimental native item consumption. The Farmer owns animation, stat/buff changes, and inventory decrement.</summary>
    public LocalExecutionReceipt RequestLocalUseItem(string requestId, int slot, string expectedQualifiedItemId, long requestedDeadlineMs)
    {
        if (this.BeginLocalExecution(requestId, out string executionId, out long nowMs) is LocalExecutionReceipt replay) return replay;
        if (!this.TryGetBoundActor(out Farmer? boundActor, out string scopeReason) || boundActor is null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, scopeReason, null);

        if (!Context.IsWorldReady || Game1.player is null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "world_not_ready", null);
        if (this.AdmitExecution(requestId, executionId, requestedDeadlineMs, nowMs, AdmissionActionabilityProfile.General) is { } admissionRefusal)
            return admissionRefusal;
        LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, AnyObject);
        if (held.Missing)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "item_not_owned_in_pack", $"item={expectedQualifiedItemId};named_slot={slot}");
        if (held.PresentButUnsupported || held.Item is not StardewValley.Object food)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "item_not_consumable", $"item={expectedQualifiedItemId};slot={held.Slot};slot_item={held.Item?.QualifiedItemId ?? "none"};item_type={held.Item?.GetType().Name ?? "none"};named_slot={slot};edibility=unavailable;is_drink=false");
        int liveSlot = held.Slot;
        bool isDrink = Game1.objectData.TryGetValue(food.ItemId, out var objectData) && objectData.IsDrink;
        if (food.QualifiedItemId == "(O)434" || (!isDrink && food.Edibility == -300))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "item_not_consumable", $"item={expectedQualifiedItemId};slot={liveSlot};named_slot={slot}");

        int stackBefore = food.Stack;
        LocalItemUseSpec specification = new(executionId, requestId, liveSlot, expectedQualifiedItemId, stackBefore, food.Edibility, isDrink, Game1.player.Stamina, Game1.player.health, this.revision, requestedDeadlineMs);
        int previousSlot = Game1.player.CurrentToolIndex;
        try
        {
            Game1.player.CurrentToolIndex = liveSlot;
            Game1.player.mostRecentlyGrabbedItem = food;
            Game1.player.eatHeldObject();
        }
        finally
        {
            Game1.player.CurrentToolIndex = previousSlot;
        }

        StardewValley.Object? remaining = liveSlot < Game1.player.Items.Count ? Game1.player.Items[liveSlot] as StardewValley.Object : null;
        bool started = Game1.player.isEating;
        bool consumed = remaining is null || (string.Equals(remaining.QualifiedItemId, expectedQualifiedItemId, StringComparison.Ordinal) && remaining.Stack == stackBefore - 1);
        if (!started)
        {
            ExecutionState state = consumed ? ExecutionState.Uncertain : ExecutionState.Rejected;
            return this.RememberTerminal(requestId, executionId, state, consumed ? "item_use_started_without_animation" : "item_use_not_started", $"slot={liveSlot};named_slot={slot};started=false;consumed={consumed.ToString().ToLowerInvariant()}");
        }

        this.slots.ItemUse.Assign(specification);
        return this.RememberTerminal(requestId, executionId, ExecutionState.Accepted, "accepted",
            $"slot={liveSlot};named_slot={slot};item={expectedQualifiedItemId};stack_before={stackBefore};edibility={food.Edibility};drink={isDrink.ToString().ToLowerInvariant()}");
    }

    /// <summary>
    /// Experimental native feeding action, strictly limited to placing one owned Hay item into a live empty AnimalHouse Trough.
    /// This deliberately proves placement only: native AnimalHouse day update owns later animal fullness.
    /// </summary>
    public LocalExecutionReceipt RequestLocalFeedAnimal(string requestId, int slot, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        if (this.BeginLocalExecution(requestId, out string executionId, out long nowMs) is LocalExecutionReceipt replay) return replay;
        if (!this.TryGetBoundActor(out Farmer? boundActor, out string scopeReason) || boundActor is null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, scopeReason, null);

        if (!Context.IsWorldReady || Game1.player?.currentLocation is not AnimalHouse location)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "animal_house_not_available",
                $"location={Game1.player?.currentLocation?.NameOrUniqueName ?? "none"}");
        if (this.AdmitExecution(requestId, executionId, requestedDeadlineMs, nowMs, AdmissionActionabilityProfile.General) is { } admissionRefusal)
            return admissionRefusal;
        if (!IsFeedTroughTargetInRange(Game1.player, targetX, targetY))
        {
            return this.TryBeginToolApproach(
                requestId,
                executionId,
                "feed_animal",
                Game1.player.currentLocation,
                targetX,
                targetY,
                expectedTargetId,
                (arrivalExecutionId, arrivalRequestId) => this.ExecuteFeedAnimal(location, arrivalExecutionId, arrivalRequestId, slot, targetX, targetY, expectedTargetId, requestedDeadlineMs),
                nowMs,
                requestedDeadlineMs);
        }

        return this.ExecuteFeedAnimal(location, executionId, requestId, slot, targetX, targetY, expectedTargetId, requestedDeadlineMs);
    }

    private LocalExecutionReceipt ExecuteFeedAnimal(AnimalHouse location, string executionId, string requestId, int slot, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        if (slot < 0 || slot >= Game1.player.Items.Count || Game1.player.Items[slot] is not StardewValley.Object hay
            || !string.Equals(hay.QualifiedItemId, "(O)178", StringComparison.Ordinal) || hay.Stack < 1)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "hay_not_owned_in_slot", $"slot={slot}");

        Vector2 tile = new(targetX, targetY);
        if (location.doesTileHaveProperty(targetX, targetY, "Trough", "Back") is null || location.objects.ContainsKey(tile)
            || !string.Equals(BuildFeedTroughTargetId(location, slot, targetX, targetY, hay.Stack), expectedTargetId, StringComparison.Ordinal))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "feed_trough_target_changed", $"target={targetX},{targetY}");

        int hayBefore = CountQualifiedItem(Game1.player, "(O)178");
        int previousSlot = Game1.player.CurrentToolIndex;
        bool nativeHandled;
        try
        {
            Game1.player.CurrentToolIndex = slot;
            nativeHandled = location.checkAction(new xTile.Dimensions.Location(targetX, targetY), Game1.viewport, Game1.player);
        }
        finally
        {
            Game1.player.CurrentToolIndex = previousSlot;
        }
        int hayAfter = CountQualifiedItem(Game1.player, "(O)178");
        bool troughFilled = location.objects.TryGetValue(tile, out StardewValley.Object? placed)
            && string.Equals(placed.QualifiedItemId, "(O)178", StringComparison.Ordinal);
        bool hayConsumed = hayAfter == hayBefore - 1;
        bool succeeded = nativeHandled && troughFilled && hayConsumed;
        return this.SettlePostcondition(requestId, executionId, succeeded, "hay_placed_in_trough", "feed_trough_postcondition_unavailable",
            $"location={location.NameOrUniqueName};target={expectedTargetId};tile={targetX},{targetY};slot={slot};native_handled={nativeHandled.ToString().ToLowerInvariant()};trough_filled={troughFilled.ToString().ToLowerInvariant()};hay_before={hayBefore};hay_after={hayAfter};hay_consumed={hayConsumed.ToString().ToLowerInvariant()}");
    }

    /// <summary>Experimental native animal-product collection. Only MilkPail/Shears can start their version-locked animation and completion lifecycle.</summary>
    public LocalExecutionReceipt RequestLocalCollectAnimalProduct(string requestId, int slot, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        return this.RequestLocalTileTarget("collect_animal_product", requestId, expectedTargetId, requestedDeadlineMs, AdmissionActionabilityProfile.Physical,
            location =>
            {
                if (slot < 0 || slot >= Game1.player.Items.Count || Game1.player.Items[slot] is not Tool tool || tool is not MilkPail and not Shears)
                    return TileTargetGate.Refused(new TileTargetRefusal("animal_product_tool_not_owned", $"slot={slot}"));
                // Identity-bound admission, same reasoning as RequestLocalPetAnimal: a FarmAnimal wanders inside its
                // building, so matching its live tile to the coordinate captured at snapshot time makes the request a race.
                // BuildAnimalProductTargetId hashes location + myID + slot + tool + produce and takes no coordinate at
                // all, so the coordinate comparison was an extra binding that could only ever reject a legitimate request.
                FarmAnimal? animal = ResolveAnimalProductTarget(location, slot, tool, expectedTargetId);
                if (animal is null)
                    return TileTargetGate.Refused(new TileTargetRefusal("animal_product_target_gone", $"target={expectedTargetId}"));
                if (animal.currentProduce.Value is null || !animal.isAdult() || !animal.CanGetProduceWithTool(tool))
                    return TileTargetGate.Refused(new TileTargetRefusal("animal_product_target_changed", $"target={expectedTargetId}"));
                StardewValley.Object produce = ItemRegistry.Create<StardewValley.Object>("(O)" + animal.currentProduce.Value);
                int produceStack = animal.hasEatenAnimalCracker.Value ? 2 : 1;
                if (!Game1.player.couldInventoryAcceptThisItem(produce.QualifiedItemId, produceStack))
                    return TileTargetGate.Refused(new TileTargetRefusal("inventory_full", $"item={produce.QualifiedItemId};stack={produceStack};space=none"));
                return TileTargetGate.Resolved((int)animal.Tile.X, (int)animal.Tile.Y);
            },
            (executionId, admittedRequestId) => this.ExecuteCollectAnimalProduct(executionId, admittedRequestId, slot, expectedTargetId, requestedDeadlineMs),
            resolveLiveTargetTile: location =>
            {
                if (slot < 0 || slot >= Game1.player.Items.Count || Game1.player.Items[slot] is not Tool tool || tool is not MilkPail and not Shears)
                    return null;
                FarmAnimal? liveAnimal = ResolveAnimalProductTarget(location, slot, tool, expectedTargetId);
                return liveAnimal is null ? null : ((int)liveAnimal.Tile.X, (int)liveAnimal.Tile.Y);
            });
    }

    private LocalExecutionReceipt ExecuteCollectAnimalProduct(string executionId, string requestId, int slot, string expectedTargetId, long requestedDeadlineMs)
    {
        GameLocation location = Game1.player.currentLocation;
        if (slot < 0 || slot >= Game1.player.Items.Count || Game1.player.Items[slot] is not Tool tool || tool is not MilkPail and not Shears)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "animal_product_tool_not_owned", $"slot={slot}");
        FarmAnimal? animal = ResolveAnimalProductTarget(location, slot, tool, expectedTargetId);
        if (animal is null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "animal_product_target_gone", $"target={expectedTargetId}");
        int animalTileX = (int)animal.Tile.X;
        int animalTileY = (int)animal.Tile.Y;
        if (!IsAnimalProductTargetInRange(Game1.player, animalTileX, animalTileY))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "target_out_of_reach",
                $"target={expectedTargetId};animal={animalTileX},{animalTileY};actor_tile={Game1.player.TilePoint.X},{Game1.player.TilePoint.Y};reach=1;approach=target_moved");
        if (animal.currentProduce.Value is null || !animal.isAdult() || !animal.CanGetProduceWithTool(tool))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "animal_product_target_changed", $"target={expectedTargetId}");
        int produceStack = animal.hasEatenAnimalCracker.Value ? 2 : 1;
        StardewValley.Object produce = ItemRegistry.Create<StardewValley.Object>("(O)" + animal.currentProduce.Value);
        if (!Game1.player.couldInventoryAcceptThisItem(produce.QualifiedItemId, produceStack))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "inventory_full",
                $"item={produce.QualifiedItemId};stack={produceStack};space=none");

        int inventoryBefore = CountQualifiedItem(Game1.player, produce.QualifiedItemId);
        int previousSlot = Game1.player.CurrentToolIndex;
        int previousFacingDirection = Game1.player.FacingDirection;
        string toolKind = tool is MilkPail ? "milk_pail" : "shears";
        float staminaBefore = Game1.player.Stamina;
        LocalAnimalProductCollectionSpec specification = new(executionId, requestId, location.NameOrUniqueName, slot, animalTileX, animalTileY, expectedTargetId,
            animal.myID.Value, animal.type.Value, produce.QualifiedItemId, toolKind, produceStack, inventoryBefore, previousSlot, staminaBefore, this.revision, requestedDeadlineMs);
        Game1.player.CurrentToolIndex = slot;
        // THE SWING AND ITS AIM COME FROM ONE ENTRY, the same one `till_soil` uses: `MilkPail`/`Shears`/`Tool.beginUsing` select
        // from `GetToolLocation`, so the aim has to be the managed tile rather than a `lastClick` write that only steers the click
        // path (`Character.cs:1243-1250` forces `ignoreClick` when the cursor was not visible, which is every headless process).
        if (!StartManagedToolSwing(animalTileX, animalTileY, charge: 0))
        {
            Game1.player.CurrentToolIndex = previousSlot;
            Game1.player.FacingDirection = previousFacingDirection;
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "tool_swing_did_not_start",
                $"tool={toolKind};target={animalTileX},{animalTileY}");
        }
        FarmAnimal? boundAnimal = tool switch
        {
            Shears shears => shears.animal,
            MilkPail milkPail => milkPail.animal,
            _ => null,
        };
        Vector2 nativeToolLocation = Game1.player.GetToolLocation();
        if (!Game1.player.UsingTool || boundAnimal is null || boundAnimal.myID.Value != animal.myID.Value)
        {
            Game1.player.CurrentToolIndex = previousSlot;
            Game1.player.FacingDirection = previousFacingDirection;
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "animal_product_native_target_not_bound",
                $"tool={toolKind};expected_animal={animal.myID.Value};bound_animal={boundAnimal?.myID.Value.ToString() ?? "none"};tool_tile={(int)(nativeToolLocation.X / 64f)},{(int)(nativeToolLocation.Y / 64f)}");
        }
        this.slots.AnimalProduct.Assign(specification);
        return this.RememberTerminal(requestId, executionId, ExecutionState.Accepted, "accepted",
            $"location={specification.Location};target={expectedTargetId};animal={animal.myID.Value};bound_animal={boundAnimal.myID.Value};tool={toolKind};tool_tile={(int)(nativeToolLocation.X / 64f)},{(int)(nativeToolLocation.Y / 64f)};produce={produce.QualifiedItemId};produce_stack={produceStack}");
    }

    /// <summary>
    /// Re-derives the farm animal a published opaque id names, from the actor's
    /// CURRENT location. BuildAnimalProductTargetId is location + animal id + slot +
    /// tool + produce, so an animal that walked between the snapshot and this read
    /// resolves to the same subject.
    /// </summary>
    private static FarmAnimal? ResolveAnimalProductTarget(StardewValley.GameLocation location, int slot, Tool tool, string expectedTargetId) =>
        location.animals.Values.FirstOrDefault(candidate =>
            string.Equals(BuildAnimalProductTargetId(location, slot, candidate, tool), expectedTargetId, StringComparison.Ordinal));

    /// <summary>
    /// The held-item branches of `Pet.checkAction` (Pet.cs:619-664) whose effect is NOT the pet the caller asked
    /// for, as ONE predicate so the request path and the execution body cannot disagree about when `checkAction`
    /// really pets.
    ///
    /// <para>
    /// There used to be a blanket `if (Game1.player.CurrentItem is not null) hands_not_empty` here, and it was
    /// FALSE: `Pet.checkAction` refuses nothing. It reads `Items[CurrentToolIndex]` for exactly two branches - a
    /// `Hat` is taken out of the pack and moved onto the pet (Pet.cs:621-641) and `(O)ButterflyPowder` opens a
    /// question dialogue (:642-645) - and then falls through to the petting body (:646-664) either way. Measured
    /// 2026-11-08 with a `(O)72` in hand: the native seam petted the cat and returned true, while the Mod refused
    /// `hands_not_empty` with no evidence at all - telling the caller to empty a hand the game never required it to
    /// empty, and costing the companion a turn to comply.
    /// </para>
    /// <para>
    /// So the refusal names the two branches that DO exist, each for its own reason: a pet must never consume an
    /// item the caller did not name (the same ruling `farm_animal_cracker_would_be_consumed` follows one action
    /// over), and it must never open a modal it would then have to own and settle.
    /// </para>
    /// </summary>
    private static (string Code, string Detail)? PetHeldItemRefusal(Farmer who, string expectedTargetId)
    {
        string detail = $"target={expectedTargetId};hand_item={who.CurrentItem?.QualifiedItemId ?? "none"}";
        if (who.CurrentItem is StardewValley.Objects.Hat) return ("pet_held_hat_would_be_taken", detail);
        if (who.CurrentItem?.QualifiedItemId == "(O)ButterflyPowder") return ("pet_held_butterfly_powder_opens_dialogue", detail);
        return null;
    }

    /// <summary>
    /// Pets ONE creature on the row the caller named - the household <c>Pet</c> through <c>Pet.checkAction</c>, or a
    /// barn/coop <c>FarmAnimal</c> through <c>FarmAnimal.pet</c> - whichever kind that row published.
    ///
    /// <para>
    /// ONE ACTION, TWO NATIVE SEAMS, AND THE ROW DECIDES (<see cref="PetSubjectKind"/>). The two interactions share only
    /// the word: a pet is <c>location.characters</c> / <c>Pet.checkAction</c> / <c>lastPetDay</c> with a friendship cap, a
    /// farm animal is <c>location.animals</c> / <c>FarmAnimal.pet</c> / <c>wasPet</c> with happiness beside it and the
    /// animal's own day rules. So each half keeps its gates, its refusals and its terminal - nothing here re-implements
    /// either seam - and this method only routes to the half the row's kind names.
    /// </para>
    /// </summary>
    public LocalExecutionReceipt RequestLocalPetAnimal(string requestId, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs) =>
        PetSubjectKind.IsFarmAnimalTarget(expectedTargetId)
            ? this.RequestLocalFarmAnimalPet(requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs)
            : this.RequestLocalHouseholdPet(requestId, targetX, targetY, expectedTargetId, requestedDeadlineMs);

    /// <summary>The <c>kind: pet</c> half: `Pet.checkAction` owns daily petting and the friendship mutation.</summary>
    private LocalExecutionReceipt RequestLocalHouseholdPet(string requestId, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        return this.RequestLocalTileTarget("pet_animal", requestId, expectedTargetId, requestedDeadlineMs, AdmissionActionabilityProfile.General,
            location =>
            {
                if (ResolvePetTarget(location, expectedTargetId) is not Pet pet)
                    return TileTargetGate.Refused(new TileTargetRefusal("pet_target_gone", $"target={expectedTargetId}"));
                if (PetHeldItemRefusal(Game1.player, expectedTargetId) is { } heldRefusal)
                    return TileTargetGate.Refused(new TileTargetRefusal(heldRefusal.Code, heldRefusal.Detail));
                return TileTargetGate.Resolved((int)pet.Tile.X, (int)pet.Tile.Y);
            },
            (executionId, admittedRequestId) => this.ExecutePetAnimal(executionId, admittedRequestId, expectedTargetId, requestedDeadlineMs),
            resolveLiveTargetTile: location => ResolvePetTarget(location, expectedTargetId) is Pet livePet
                ? ((int)livePet.Tile.X, (int)livePet.Tile.Y)
                : null);
    }

    private LocalExecutionReceipt ExecutePetAnimal(string executionId, string requestId, string expectedTargetId, long requestedDeadlineMs)
    {
        GameLocation location = Game1.player.currentLocation;
        Pet? pet = ResolvePetTarget(location, expectedTargetId);
        if (pet is null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "pet_target_gone", $"target={expectedTargetId}");
        if (PetHeldItemRefusal(Game1.player, expectedTargetId) is { } heldRefusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, heldRefusal.Code, heldRefusal.Detail);
        int petTileX = (int)pet.Tile.X;
        int petTileY = (int)pet.Tile.Y;
        if (!IsTileWithinChebyshevRadius(Game1.player, petTileX, petTileY, 1))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "target_out_of_reach",
                $"target={expectedTargetId};pet={petTileX},{petTileY};actor_tile={Game1.player.TilePoint.X},{Game1.player.TilePoint.Y};reach=1;approach=target_moved");

        int friendshipBefore = pet.friendshipTowardFarmer.Value;
        LocalPettingSpec specification = new(executionId, requestId, location.NameOrUniqueName, petTileX, petTileY, expectedTargetId, pet.petId.Value.ToString("N"), friendshipBefore, Math.Min(1000, friendshipBefore + 12), Game1.Date.TotalDays, this.revision, requestedDeadlineMs);
        this.slots.Pet.Assign(specification);
        bool handled = pet.checkAction(Game1.player, location);
        if (!handled)
        {
            this.slots.Pet.Clear();
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "pet_action_not_handled", $"target={expectedTargetId}");
        }

        return this.RememberTerminal(requestId, executionId, ExecutionState.Accepted, "accepted", $"target={expectedTargetId};pet_day={specification.PetDay};friendship_before={friendshipBefore};expected_friendship_after={specification.ExpectedFriendshipAfter}");
    }

    private static Pet? ResolvePetTarget(StardewValley.GameLocation location, string expectedTargetId) =>
        location.characters.OfType<Pet>().FirstOrDefault(candidate =>
            string.Equals(BuildPetTargetId(location, (int)candidate.Tile.X, (int)candidate.Tile.Y, candidate), expectedTargetId, StringComparison.Ordinal)
            && (!candidate.lastPetDay.TryGetValue(Game1.player.UniqueMultiplayerID, out int lastDay) || lastDay != Game1.Date.TotalDays));

    /// <summary>
    /// The <c>kind: farm_animal</c> half: pets one FARM animal (barn/coop stock, `location.animals`) through
    /// `FarmAnimal.pet(who)` (FarmAnimal.cs:693) - the same native call the player's own click route makes, not a
    /// re-implementation of its effects.
    ///
    /// <para>
    /// Every no-op branch of the seam is refused BY NAME before it is called, because the seam itself reports nothing:
    /// it returns calmly after showing a dialogue, after consuming a held Golden Animal Cracker, or after opening
    /// `AnimalQueryMenu`, and a caller holding only a receipt would believe the animal had been petted. Branches read
    /// at FarmAnimal.cs:695-795 and carried by <see cref="FarmAnimalPetRefusal"/>.
    /// </para>
    ///
    /// <para>
    /// Everything this seam applies is synchronous (friendship, happiness, `wasPet`), so unlike the household pet
    /// (<c>Pet.checkAction</c>, which the frame loop settles through the Pet body slot) this half needs no pending
    /// activity: the postcondition is read in the same call that caused it.
    /// </para>
    /// </summary>
    private LocalExecutionReceipt RequestLocalFarmAnimalPet(string requestId, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        return this.RequestLocalTileTarget("pet_animal", requestId, expectedTargetId, requestedDeadlineMs, AdmissionActionabilityProfile.General,
            location =>
            {
                if (ResolveFarmAnimalPetTarget(location, expectedTargetId) is not FarmAnimal animal)
                    return TileTargetGate.Refused(new TileTargetRefusal("farm_animal_target_gone", $"target={expectedTargetId}"));
                if (FarmAnimalPetRefusal(Game1.player, animal) is { } refusal)
                    return TileTargetGate.Refused(new TileTargetRefusal(refusal, $"target={expectedTargetId};animal={animal.myID.Value};time_of_day={Game1.timeOfDay}"));
                return TileTargetGate.Resolved((int)animal.Tile.X, (int)animal.Tile.Y);
            },
            (executionId, admittedRequestId) => this.ExecutePetFarmAnimal(executionId, admittedRequestId, expectedTargetId),
            resolveLiveTargetTile: location => ResolveFarmAnimalPetTarget(location, expectedTargetId) is FarmAnimal liveAnimal
                ? ((int)liveAnimal.Tile.X, (int)liveAnimal.Tile.Y)
                : null);
    }

    /// <summary>
    /// The farm-animal pet's position-independent refusals as ONE predicate, so the admission path and the execution
    /// body cannot disagree about when `pet` will really pet. Each code names the branch of `FarmAnimal.pet` whose
    /// effect is not a pet.
    /// </summary>
    private static string? FarmAnimalPetRefusal(Farmer who, FarmAnimal animal)
    {
        // :745 `if (!wasPet.Value)` guards the entire mutation. When it is false the manual call runs :791-:794
        // instead, which mounts `AnimalQueryMenu` and changes no friendship at all. Refusing is deliberate rather than
        // taking the modal route: a modal this action opened would then be its to close, and the postcondition would
        // have to read the menu's outcome instead of the animal's.
        if (animal.wasPet.Value) return "farm_animal_already_petted_today";
        // :726 `if (!hasEatenAnimalCracker.Value && who.ActiveObject?.QualifiedItemId == "(O)GoldenAnimalCracker")`.
        // The seam spends the held cracker, returns BEFORE any friendship, and mutates the inventory instead of the
        // animal. A pet must never consume an item the caller did not name.
        if (!animal.hasEatenAnimalCracker.Value
            && who.ActiveObject?.QualifiedItemId == "(O)GoldenAnimalCracker"
            && animal.GetAnimalData()?.CanEatGoldenCrackers == true)
            return "farm_animal_cracker_would_be_consumed";
        // :703 `if (Game1.timeOfDay >= 1900 && !isMoving())` -- after 19:00 a STATIONARY animal only answers with the
        // `TryingToSleep` dialogue. A moving one is still petted, which is why this reads `isMoving()` and not the
        // clock alone.
        if (Game1.timeOfDay >= 1900 && !animal.isMoving()) return "farm_animal_pet_requires_movement_after_1900";
        return null;
    }

    private LocalExecutionReceipt ExecutePetFarmAnimal(string executionId, string requestId, string expectedTargetId)
    {
        GameLocation location = Game1.player.currentLocation;
        FarmAnimal? animal = ResolveFarmAnimalPetTarget(location, expectedTargetId);
        if (animal is null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "farm_animal_target_gone", $"target={expectedTargetId}");
        if (FarmAnimalPetRefusal(Game1.player, animal) is { } refusal)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, refusal, $"target={expectedTargetId};animal={animal.myID.Value};time_of_day={Game1.timeOfDay};after_approach=true");
        int animalTileX = (int)animal.Tile.X;
        int animalTileY = (int)animal.Tile.Y;
        if (!IsTileWithinChebyshevRadius(Game1.player, animalTileX, animalTileY, 1))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "target_out_of_reach",
                $"target={expectedTargetId};animal={animalTileX},{animalTileY};actor_tile={Game1.player.TilePoint.X},{Game1.player.TilePoint.Y};reach=1;approach=target_moved");

        long animalId = animal.myID.Value;
        string animalType = animal.type.Value;
        int friendshipBefore = animal.friendshipTowardFarmer.Value;
        int happinessBefore = animal.happiness.Value;
        bool autoPettedBefore = animal.wasAutoPet.Value;
        int friendshipFloor = Math.Min(1000, friendshipBefore + (autoPettedBefore ? 7 : 15));

        animal.pet(Game1.player);

        int friendshipAfter = animal.friendshipTowardFarmer.Value;
        bool marked = animal.wasPet.Value;
        bool friendshipApplied = friendshipAfter >= friendshipFloor;
        string evidence = $"location={location.NameOrUniqueName};target={expectedTargetId};animal={animalId};type={animalType};tile={animalTileX},{animalTileY};friendship_before={friendshipBefore};friendship_after={friendshipAfter};friendship_floor={friendshipFloor};happiness_before={happinessBefore};happiness_after={animal.happiness.Value};was_auto_pet_before={autoPettedBefore.ToString().ToLowerInvariant()};was_pet={marked.ToString().ToLowerInvariant()};time_of_day={Game1.timeOfDay}";
        if (!marked || !friendshipApplied)
        {
            return this.RememberTerminal(requestId, executionId, ExecutionState.Uncertain, "farm_animal_pet_postcondition_not_observed", evidence);
        }

        return this.RememberTerminal(requestId, executionId, ExecutionState.Succeeded, "farm_animal_petted", evidence);
    }

    /// <summary>
    /// Re-derives the farm animal a published opaque id names, from the actor's CURRENT location, WITHOUT the day
    /// filter: an animal this farmer petted after the snapshot was taken must still RESOLVE, so the refusal can name
    /// `farm_animal_already_petted_today` instead of claiming the animal is gone. BuildFarmAnimalPetTargetId is
    /// location + animal id only, so a wandering animal resolves to the same subject.
    /// </summary>
    private static FarmAnimal? ResolveFarmAnimalPetTarget(StardewValley.GameLocation location, string expectedTargetId) =>
        location.animals.Values.FirstOrDefault(candidate =>
            string.Equals(BuildFarmAnimalPetTargetId(location, candidate), expectedTargetId, StringComparison.Ordinal));

    /// <summary>Experimental read-only NPC relationship inspection. It never invokes NPC interaction or creates missing friendship records.</summary>
    public LocalExecutionReceipt RequestLocalInspectNpcRelationship(string requestId, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)
    {
        return this.RequestLocalTileTarget("inspect_npc_relationship", requestId, expectedTargetId, requestedDeadlineMs, AdmissionActionabilityProfile.General,
            location =>
            {
                if (FindVillagerByTargetId(location, expectedTargetId) is not StardewValley.NPC npc)
                    return TileTargetGate.Refused(new TileTargetRefusal("npc_relationship_target_gone", $"target={expectedTargetId}"));
                return TileTargetGate.Resolved((int)npc.Tile.X, (int)npc.Tile.Y);
            },
            (executionId, admittedRequestId) => this.ExecuteInspectNpcRelationship(executionId, admittedRequestId, expectedTargetId, requestedDeadlineMs),
            resolveLiveTargetTile: location => FindVillagerByTargetId(location, expectedTargetId) is StardewValley.NPC liveNpc
                ? ((int)liveNpc.Tile.X, (int)liveNpc.Tile.Y)
                : null);
    }

    private LocalExecutionReceipt ExecuteInspectNpcRelationship(string executionId, string requestId, string expectedTargetId, long requestedDeadlineMs)
    {
        StardewValley.GameLocation location = Game1.player.currentLocation;
        StardewValley.NPC? npc = FindVillagerByTargetId(location, expectedTargetId);
        if (npc is null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "npc_relationship_target_gone", $"target={expectedTargetId}");
        if (!IsTileWithinChebyshevRadius(Game1.player, (int)npc.Tile.X, (int)npc.Tile.Y, 1))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "npc_relationship_out_of_reach_after_approach", $"target={expectedTargetId};npc={(int)npc.Tile.X},{(int)npc.Tile.Y}");
        // A villager the player has never met has no record yet, and the discovery projection publishes that villager
        // with the zeroed relationship the engine's own first conversation creates (`NPC.checkAction`,
        // `friendshipData.Add(name, new Friendship(0))`). Refusing here would advertise a target the family's own
        // inspection cannot read, so the absent record is read as the zero it is rather than as missing data.
        Friendship friendship = Game1.player.friendshipData.TryGetValue(npc.Name, out Friendship? record)
            ? record
            : new Friendship();

        int npcTileX = (int)npc.Tile.X;
        int npcTileY = (int)npc.Tile.Y;
        LocalNpcRelationshipInspectionSpec specification = new(executionId, requestId, location.NameOrUniqueName, npcTileX, npcTileY, expectedTargetId, npc.Name, this.revision, requestedDeadlineMs);
        string evidence = $"location={specification.Location};target={expectedTargetId};tile={npcTileX},{npcTileY};npc={specification.NpcName};points={friendship.Points};status={friendship.Status};talked_to_today={friendship.TalkedToToday.ToString().ToLowerInvariant()};gifts_today={friendship.GiftsToday};gifts_this_week={friendship.GiftsThisWeek}";
        return this.RememberTerminal(requestId, executionId, ExecutionState.Succeeded, "npc_relationship_inspected", evidence);
    }


    /// <summary>
    /// Experimental native NPC gift interaction (seam decision (a), recorded in
    /// design/tasks/active/cards/loop-lane-a-gift.md). The Mod reproduces the
    /// tryToReceiveActiveObject gift gates (NPC.cs:1943/2209/2282/2297-2298/
    /// 2300-2310/2313/2315-2322/2323/2327-2329/2331-2336/2337-2341/2358-2364)
    /// and then calls NPC.receiveGift(..., showResponse: false) directly
    /// (NPC.cs:4766; response gated at :4844), so no DialogueBox or
    /// activeClickableMenu is ever mounted. Native-faithful reproductions:
    /// friendshipData dictionary protection (:2327-2329), farmer.completeQuest
    /// ("25") (:2313), and the spouse-jealousy branch (:2346-2356) with its
    /// content-driven SpouseGiftJealousyFriendshipChange and
    /// GameStateQuery.CheckConditions gate. A matching unsatisfied native
    /// ItemDeliveryQuest is delivered first, exactly where the native ingress
    /// runs its quest hook (before any gift handling); only an offer that no
    /// pending delivery quest claims reaches the gift path below.
    ///
    /// Task-delivery seam: NPC.tryToReceiveActiveObject (NPC.cs:1776) runs
    /// `who.NotifyQuests(quest => quest.OnItemOfferedToNpc(this, activeObj,
    /// probe), onlyOneQuest: true)` before its special-item switch (:1788) and
    /// before every gift gate, and NotifyQuests walks the quest log last-to-
    /// first (Farmer.decompiled.cs:8968). Only ItemDeliveryQuest overrides
    /// OnItemOfferedToNpc in the target version, so quest selection here
    /// reproduces the predicate at ItemDeliveryQuest.cs:497 in that order, then
    /// lets the native hook itself make the accept/decline decision through
    /// `probe: true` (:499/:517, side-effect free). The delivery mutations are
    /// the non-probe body (:503/:504/:507-515) minus its two UI-mounting lines:
    /// the NPC dialogue push at :505 and the dialogue-box draw at :506 are
    /// omitted, so the headless body never mounts a modal and never runs
    /// dialogue parsing/content loading.
    /// A pending delivery quest for the offered item therefore preempts the
    /// gift path exactly as it does natively, with `quest_item_delivered`
    /// proving `quest.completed.Value` plus the exact `number.Value`
    /// consumption.
    /// </summary>
    public LocalExecutionReceipt RequestLocalInteractNpcWithItem(string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs)
    {
        return this.RequestLocalTileTarget("interact_npc_with_item", requestId, expectedTargetId, requestedDeadlineMs, AdmissionActionabilityProfile.General,
            location =>
            {
                LiveSlotResolution offered = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, AnyObject);
                if (offered.Missing)
                    return TileTargetGate.Refused(new TileTargetRefusal("item_not_owned_in_pack", $"item={expectedQualifiedItemId};named_slot={slot}"));
                if (offered.PresentButUnsupported || offered.Item is not StardewValley.Object)
                    return TileTargetGate.Refused(new TileTargetRefusal("gift_rejected_not_giftable", $"item={expectedQualifiedItemId};slot={offered.Slot};slot_item={offered.Item?.QualifiedItemId ?? "none"};item_type={offered.Item?.GetType().Name ?? "none"};named_slot={slot}"));
                if (FindVillagerByTargetId(location, expectedTargetId) is not StardewValley.NPC npc)
                    return TileTargetGate.Refused(new TileTargetRefusal("npc_interaction_target_gone", $"target={expectedTargetId}"));
                return TileTargetGate.Resolved((int)npc.Tile.X, (int)npc.Tile.Y);
            },
            (executionId, admittedRequestId) => this.ExecuteInteractNpcWithItem(executionId, admittedRequestId, slot, targetX, targetY, expectedQualifiedItemId, expectedTargetId, requestedDeadlineMs),
            resolveLiveTargetTile: location => FindVillagerByTargetId(location, expectedTargetId) is StardewValley.NPC liveNpc
                ? ((int)liveNpc.Tile.X, (int)liveNpc.Tile.Y)
                : null);
    }

    private LocalExecutionReceipt ExecuteInteractNpcWithItem(string executionId, string requestId, int slot, int targetX, int targetY, string expectedQualifiedItemId, string expectedTargetId, long requestedDeadlineMs)
    {
        Farmer player = Game1.player;
        LiveSlotResolution held = ResolveLiveSlot(player, expectedQualifiedItemId, AnyObject);
        if (held.Missing)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "item_not_owned_in_pack", $"item={expectedQualifiedItemId};named_slot={slot}");
        if (held.PresentButUnsupported || held.Item is not StardewValley.Object offered)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_rejected_not_giftable", $"item={expectedQualifiedItemId};slot={held.Slot};slot_item={held.Item?.QualifiedItemId ?? "none"};item_type={held.Item?.GetType().Name ?? "none"};named_slot={slot}");
        int liveSlot = held.Slot;
        StardewValley.GameLocation location = player.currentLocation;
        StardewValley.NPC? npc = FindVillagerByTargetId(location, expectedTargetId);
        if (npc is null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "npc_interaction_target_gone", $"target={expectedTargetId}");
        if (!IsTileWithinChebyshevRadius(player, (int)npc.Tile.X, (int)npc.Tile.Y, 1))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "npc_interaction_out_of_reach_after_approach", $"target={expectedTargetId};npc={(int)npc.Tile.X},{(int)npc.Tile.Y}");

        // Mirrors NPC.tryToReceiveActiveObject `if (!probe) { who.Halt();
        // who.faceGeneralDirection(this.getStandingPosition(), 0, opposite:
        // false, useTileCalculations: false); }` (NPC.cs:1725-1728).
        player.Halt();
        player.faceGeneralDirection(npc.getStandingPosition(), 0, opposite: false, useTileCalculations: false);

        Friendship? friendship = player.friendshipData.TryGetValue(npc.Name, out Friendship? existingFriendship) ? existingFriendship : null;
        int pointsBefore = friendship?.Points ?? 0;
        int giftsTodayBefore = friendship?.GiftsToday ?? 0;
        int giftsThisWeekBefore = friendship?.GiftsThisWeek ?? 0;
        bool quest25CompletedBefore = player.questLog.Any(quest => quest.id.Value == "25" && quest.completed.Value);
        int stackBefore = offered.Stack;
        int completedQuestsBefore = player.questLog.Count(quest => quest.completed.Value);

        // Task delivery owns the offer exactly where the native ingress runs its
        // quest hook (NPC.cs:1776), i.e. before the special-item switch and
        // before every gift gate. Selection reproduces
        // `Farmer.NotifyQuests(quest => quest.OnItemOfferedToNpc(this,
        // activeObj, probe), onlyOneQuest: true)` walking the log last-to-first
        // (Farmer.decompiled.cs:8968-8984) and asks the target version's own
        // hook - ItemDeliveryQuest.OnItemOfferedToNpc, the only override in
        // 1.6.15 - whether it claims this offer through its side-effect-free
        // `probe: true` path (ItemDeliveryQuest.cs:499/:517). The hook decides;
        // this body never reimplements its predicate. A quest that matched the
        // villager/item but failed the hook's own stack gate is remembered only
        // so that offer settles as an explicit quantity refusal instead of
        // silently sliding into the gift path.
        StardewValley.Quests.ItemDeliveryQuest? deliveryQuest = null;
        StardewValley.Quests.ItemDeliveryQuest? undersuppliedQuest = null;
        for (int index = player.questLog.Count - 1; index >= 0; index--)
        {
            if (player.questLog[index] is not StardewValley.Quests.ItemDeliveryQuest candidate || candidate.completed.Value)
                continue;
            if (candidate.OnItemOfferedToNpc(npc, offered, probe: true))
            {
                deliveryQuest = candidate;
                break;
            }
            if (npc.IsVillager
                && string.Equals(npc.Name, candidate.target.Value, StringComparison.Ordinal)
                && string.Equals(offered.QualifiedItemId, candidate.ItemId.Value, StringComparison.Ordinal))
                undersuppliedQuest ??= candidate;
        }

        if (deliveryQuest is null && undersuppliedQuest is not null)
        {
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "quest_quantity_mismatch",
                GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore)
                + $";quest_id={undersuppliedQuest.id.Value};quest_target={undersuppliedQuest.target.Value};quest_item={undersuppliedQuest.ItemId.Value};quest_number={undersuppliedQuest.number.Value};quest_required_stack={undersuppliedQuest.number.Value};stack_after={stackBefore};completed_quests_before={completedQuestsBefore};completed_quests_after={completedQuestsBefore};quest_completed_after=false");
        }

        if (deliveryQuest is not null)
        {
            int requiredNumber = deliveryQuest.number.Value;
            int friendshipAmount = deliveryQuest.dailyQuest.Value ? 150 : 255;
            bool questCompletedBefore = deliveryQuest.completed.Value;
            bool deliveryCompleted = false;
            int previousToolIndex = player.CurrentToolIndex;
            try
            {
                // Native non-probe delivery body (ItemDeliveryQuest.cs:503-515)
                // minus its two UI-mounting lines (:505 dialogue push and :506
                // dialogue-box draw), which would mount a modal the headless
                // companion has no one to dismiss; the RNG-gated NPC emote the
                // caller adds for this branch (NPC.cs:1781-1784) is a cosmetic
                // animation with no observable product effect.
                player.CurrentToolIndex = liveSlot;
                player.Items.Reduce(offered, requiredNumber);
                deliveryQuest.reloadDescription();
                player.changeFriendship(friendshipAmount, npc);
                deliveryQuest.questComplete();
                player.completelyStopAnimatingOrDoingAction();
                deliveryCompleted = deliveryQuest.completed.Value;
            }
            catch (Exception)
            {
                return this.RememberTerminal(requestId, executionId, ExecutionState.Uncertain, "quest_delivery_postcondition_unavailable",
                    GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore)
                    + $";quest_id={deliveryQuest.id.Value};quest_target={deliveryQuest.target.Value};quest_item={deliveryQuest.ItemId.Value};quest_number={requiredNumber};completed_quests_before={completedQuestsBefore}");
            }
            finally
            {
                player.CurrentToolIndex = previousToolIndex;
            }

            int deliveryStackAfter = liveSlot < player.Items.Count
                && player.Items[liveSlot] is StardewValley.Object remainingDelivery
                && string.Equals(remainingDelivery.QualifiedItemId, expectedQualifiedItemId, StringComparison.Ordinal)
                ? remainingDelivery.Stack
                : 0;
            bool consumedRequiredNumber = deliveryStackAfter == stackBefore - requiredNumber;
            int pointsAfter = player.friendshipData.TryGetValue(npc.Name, out Friendship? deliveredFriendship) ? deliveredFriendship.Points : -1;
            int completedQuestsAfter = player.questLog.Count(quest => quest.completed.Value);
            // questComplete keeps a rewarded quest in the log and only flips its
            // completed flag (Quest.decompiled.cs:622-629), so the receipt proves
            // completion from the quest object itself, not from log membership.
            bool questStaysInLog = deliveryQuest.moneyReward.Value > 0
                || (deliveryQuest.rewardDescription.Value is not null && deliveryQuest.rewardDescription.Value.Length > 2);
            bool noModalMounted = Game1.activeClickableMenu is null && !Game1.dialogueUp;
            string deliveryEvidence = GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore)
                + $";quest_id={deliveryQuest.id.Value};quest_target={deliveryQuest.target.Value};quest_item={deliveryQuest.ItemId.Value};quest_number={requiredNumber};quest_daily={deliveryQuest.dailyQuest.Value.ToString().ToLowerInvariant()};quest_completed_before={questCompletedBefore.ToString().ToLowerInvariant()};quest_completed_after={deliveryCompleted.ToString().ToLowerInvariant()};quest_stays_in_log={questStaysInLog.ToString().ToLowerInvariant()};completed_quests_before={completedQuestsBefore};completed_quests_after={completedQuestsAfter};stack_after={deliveryStackAfter};points_after={pointsAfter};friendship_amount={friendshipAmount};quest_25_completed_after={player.questLog.Any(quest => quest.id.Value == "25" && quest.completed.Value).ToString().ToLowerInvariant()};showed_response=false;dialogue_open_after={Game1.dialogueUp.ToString().ToLowerInvariant()};menu_open_after={(Game1.activeClickableMenu is not null).ToString().ToLowerInvariant()}";

            if (deliveryCompleted && consumedRequiredNumber && noModalMounted)
                return this.RememberTerminal(requestId, executionId, ExecutionState.Succeeded, "quest_item_delivered", deliveryEvidence);
            return this.RememberTerminal(requestId, executionId, ExecutionState.Uncertain, "quest_delivery_postcondition_unavailable", deliveryEvidence);
        }

        // Gate 0: proposal items never enter the gift path. Mirrors the native
        // mermaid-pendant case (NPC.cs:2209) and the propose_roommate context tag
        // (NPC.cs:2282); both would mount dialogue/romance flows.
        if (string.Equals(offered.QualifiedItemId, "(O)460", StringComparison.Ordinal)
            || (npc.CanReceiveGifts() && offered.HasContextTag(ItemContextTagManager.SanitizeContextTag("propose_roommate_" + npc.Name))))
        {
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_rejected_proposal_item", GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore));
        }

        // Gates 1-3 (NPC.cs:1943/2297-2298): can-receive, can-be-given, not_giftable.
        if (!npc.CanReceiveGifts())
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_rejected_cannot_receive", GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore));
        if (!offered.canBeGivenAsGift() || ItemContextTagManager.HasBaseTag(offered.QualifiedItemId, "not_giftable"))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_rejected_not_giftable", GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore));

        // Dumped refusal (NPC.cs:2300-2310): native refuses with an emote and
        // never reaches the gift path; the Mod settles the same refusal as a
        // receipt without the emote.
        if (player.activeDialogueEvents.Keys.Any(activeKey => activeKey.Contains("dumped") && npc.Dialogue.ContainsKey(activeKey)))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_rejected_dumped", GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore));

        // Introduction quest (NPC.cs:2313): completed for any giftable offer,
        // before the limit gates -- exactly the native position.
        player.completeQuest("25");
        bool quest25CompletedAfter = player.questLog.Any(quest => quest.id.Value == "25" && quest.completed.Value);

        // Green-rain refusal (NPC.cs:2315-2322): native returns unhandled with a
        // red message; the Mod settles the same refusal without the message.
        if (Game1.IsGreenRainingHere() && Game1.year == 1 && !npc.isMarried())
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "npc_interaction_not_handled", GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore) + $";quest_25_completed_after={quest25CompletedAfter.ToString().ToLowerInvariant()}");

        // Weekly allowance gate (NPC.cs:2323).
        bool limitAllowsGift = (friendship != null && friendship.GiftsThisWeek < 2)
            || player.spouse == npc.Name
            || npc is Child
            || npc.isBirthday()
            || offered.QualifiedItemId == "(O)StardropTea";
        if (!limitAllowsGift)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_rejected_weekly_limit", GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore) + $";quest_25_completed_after={quest25CompletedAfter.ToString().ToLowerInvariant()}");

        // Dictionary protection (NPC.cs:2327-2329) exactly before any friendship
        // mutation: without it receiveGift's `giver.friendshipData[base.Name].
        // GiftsToday++` (NPC.cs:4796) throws KeyNotFoundException when the
        // companion never interacted with this NPC before.
        if (friendship is null)
            friendship = player.friendshipData[npc.Name] = new Friendship();
        if (friendship.IsDivorced())
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_rejected_divorced", GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore) + $";quest_25_completed_after={quest25CompletedAfter.ToString().ToLowerInvariant()}");
        if (friendship.GiftsToday == 1 && offered.QualifiedItemId != "(O)StardropTea")
            return this.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_rejected_daily_limit", GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore) + $";quest_25_completed_after={quest25CompletedAfter.ToString().ToLowerInvariant()}");

        // Native accept sequence (NPC.cs:2342-2345), showResponse: false so no
        // dialogue is mounted (NPC.cs:4766 signature, :4844 gate).
        bool updateGiftLimitInfo = offered.QualifiedItemId != "(O)StardropTea";
        bool giftGiven = false;
        bool spouseJealousy = false;
        int spousePointsBefore = -1;
        int spousePointsAfter = -1;
        int previousSlot = player.CurrentToolIndex;
        try
        {
            player.CurrentToolIndex = liveSlot;
            npc.receiveGift(offered, player, updateGiftLimitInfo, 1f, showResponse: false);
            player.reduceActiveItemByOne();
            player.completelyStopAnimatingOrDoingAction();
            npc.faceTowardFarmerForPeriod(4000, 3, faceAway: false, player);
            // Spouse jealousy (NPC.cs:2346-2356), reproduced verbatim: gated by
            // GameStateQuery.CheckConditions and content-driven
            // SpouseGiftJealousyFriendshipChange (no hardcoded value beyond the
            // native `?? -30` fallback); the native branch queues dialogue on the
            // spouse only, so no modal is mounted.
            if (npc.datable.Value
                && player.spouse != null && player.spouse != npc.Name
                && !player.hasCurrentOrPendingRoommate()
                && Utility.isMale(player.spouse) == Utility.isMale(npc.Name)
                && Game1.random.NextDouble() < 0.3 - (double)((float)player.LuckLevel / 100f) - player.DailyLuck
                && !npc.isBirthday()
                && friendship.IsDating())
            {
                StardewValley.NPC? spouse = Game1.getCharacterFromName(player.spouse);
                var spouseData = spouse?.GetData();
                if (spouse is not null && GameStateQuery.CheckConditions(spouseData?.SpouseGiftJealousy, null, player, offered))
                {
                    spousePointsBefore = player.friendshipData.TryGetValue(spouse.Name, out Friendship? spouseFriendshipBefore) ? spouseFriendshipBefore.Points : -1;
                    player.changeFriendship(spouseData?.SpouseGiftJealousyFriendshipChange ?? -30, spouse);
                    spousePointsAfter = player.friendshipData.TryGetValue(spouse.Name, out Friendship? spouseFriendshipAfter) ? spouseFriendshipAfter.Points : -1;
                    spouse.CurrentDialogue.Clear();
                    spouse.CurrentDialogue.Push(spouse.TryGetDialogue("SpouseGiftJealous", npc.displayName, offered.DisplayName) ?? Dialogue.FromTranslation(spouse, "Strings\\StringsFromCSFiles:NPC.cs.3985", npc.displayName));
                    spouseJealousy = true;
                }
            }
            giftGiven = true;
        }
        catch (Exception)
        {
            return this.RememberTerminal(requestId, executionId, ExecutionState.Uncertain, "gift_postcondition_unavailable", GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore));
        }
        finally
        {
            player.CurrentToolIndex = previousSlot;
        }

        int stackAfter = liveSlot < player.Items.Count && player.Items[liveSlot] is StardewValley.Object remaining && string.Equals(remaining.QualifiedItemId, expectedQualifiedItemId, StringComparison.Ordinal)
            ? remaining.Stack
            : 0;
        bool consumedExactlyOne = stackAfter == stackBefore - 1;
        Friendship friendshipAfter = player.friendshipData.TryGetValue(npc.Name, out Friendship? afterFriendship) ? afterFriendship : friendship;
        bool giftRecorded = friendshipAfter.GiftsToday > giftsTodayBefore || friendshipAfter.GiftsThisWeek > giftsThisWeekBefore;
        bool pointsChanged = friendshipAfter.Points != pointsBefore;
        string evidence = GiftEvidencePrefix(location, expectedTargetId, targetX, targetY, npc, expectedQualifiedItemId, liveSlot, slot, stackBefore, pointsBefore, giftsTodayBefore, giftsThisWeekBefore, quest25CompletedBefore)
            + $";stack_after={stackAfter};points_after={friendshipAfter.Points};gifts_today_after={friendshipAfter.GiftsToday};gifts_this_week_after={friendshipAfter.GiftsThisWeek};quest_25_completed_after={quest25CompletedAfter.ToString().ToLowerInvariant()};update_gift_limit={updateGiftLimitInfo.ToString().ToLowerInvariant()};showed_response=false;gift_recorded={giftRecorded.ToString().ToLowerInvariant()};points_changed={pointsChanged.ToString().ToLowerInvariant()};spouse_jealousy={spouseJealousy.ToString().ToLowerInvariant()};spouse_points_before={spousePointsBefore};spouse_points_after={spousePointsAfter};menu_open_after={(Game1.activeClickableMenu is not null).ToString().ToLowerInvariant()};dialogue_open_after={Game1.dialogueUp.ToString().ToLowerInvariant()}";

        if (giftGiven && consumedExactlyOne && (giftRecorded || pointsChanged))
            return this.RememberTerminal(requestId, executionId, ExecutionState.Succeeded, "gift_given", evidence);
        return this.RememberTerminal(requestId, executionId, ExecutionState.Uncertain, "gift_postcondition_unavailable", evidence);
    }

    private static string GiftEvidencePrefix(StardewValley.GameLocation location, string expectedTargetId, int targetX, int targetY, StardewValley.NPC npc, string expectedQualifiedItemId, int slot, int namedSlot, int stackBefore, int pointsBefore, int giftsTodayBefore, int giftsThisWeekBefore, bool quest25CompletedBefore)
        => $"location={location.NameOrUniqueName};target={expectedTargetId};tile={targetX},{targetY};npc={npc.Name};item={expectedQualifiedItemId};slot={slot};named_slot={namedSlot};stack_before={stackBefore};points_before={pointsBefore};gifts_today_before={giftsTodayBefore};gifts_this_week_before={giftsThisWeekBefore};quest_25_completed_before={quest25CompletedBefore.ToString().ToLowerInvariant()}";

    /// <summary>One native Axe strike which fells the exact mature health-one tree into its native stump state; drops remain separate pickup targets.</summary>
}
