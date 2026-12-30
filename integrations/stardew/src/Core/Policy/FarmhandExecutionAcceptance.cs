using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;

namespace GameBuddy.Stardew.Core.Policy;

/// <summary>
/// The tool charge ladder's own ends, stated once.
///
/// <para>
/// <c>Tool.tilesAffected</c> increments the argument and then compares it against 1..6, its last case being
/// <c>power &gt;= 6</c> (<c>Tool.cs:915,1062</c>), so the integer a caller may ask for is 0..5. The ceiling that
/// applies to one act is lower than this on most packs: <c>Game1</c> raises <c>toolPower</c> only up to the held
/// tool's <c>upgradeLevel</c> plus the Reaching enchantment (<c>Game1.cs:13032-13051</c>), which lives in the game
/// assembly and is refused by name on the game thread.
/// </para>
/// </summary>
public static class ToolCharge
{
    public const int Minimum = 0;
    public const int Maximum = 5;
}

/// <summary>
/// Registry-owned execution-acceptance facts for one registered Farmhand
/// action. Wire value bounds and product facts (for example the exact (O)322
/// wood fence of place_wood_fence) are declared here, on the registration
/// descriptor, so execution acceptance always derives from the single registry
/// instead of a parallel consumer-side chain.
/// </summary>
public sealed record FarmhandExecutionAcceptanceFacts(
    int MinimumTileCoordinate = 0,
    int MaximumTileCoordinate = 1000,
    int MinimumInventorySlot = 0,
    int MaximumInventorySlot = 36,
    int MaximumQualifiedItemIdLength = 128,
    string? ExactExpectedQualifiedItemId = null,
    // The tool charge ladder's own ends, shared with the wire bound below rather than restated per action.
    int MinimumToolCharge = ToolCharge.Minimum,
    int MaximumToolCharge = ToolCharge.Maximum);

/// <summary>
/// One whole-number argument's declared range. <see cref="Maximum"/> is null for an argument whose ceiling is not the
/// Mod's to state (`colorSelection` indexes a palette the game sizes).
/// </summary>
public readonly record struct FarmhandIntegerArgumentBound(int Minimum, int? Maximum);

/// <summary>One string argument's declared length range, on the same terms as the whole-number bound.</summary>
public readonly record struct FarmhandStringArgumentBound(int Minimum, int Maximum);

/// <summary>
/// WHICH value an argument admits, declared once - the numbers `FarmhandExecutionAcceptance` refuses on and the range the
/// published descriptor carries.
///
/// <para>
/// WHY THIS EXISTS. The bounds already lived here, in the validator's own switch, and the descriptor published none of
/// them: `{type: "integer"}` was the whole of what a consumer outside the game could read for `x`, `y`, `slot` and
/// `charge`. The Host therefore GUESSED - `host/src/game-tools.ts` read its own wire predicates by probing them
/// (`largestAcceptedWholeNumber` doubling and bisecting `isTileCoordinate`), which is a second authority for a number
/// this record already decides, and a wrong one wherever the two disagreed: `travel`/`enter_exit` take a warp SOURCE
/// tile, whose floor is `FarmhandWarpCoordinateRange.MinimumSourceCoordinate` (-1) and not the walk-target 0, so the
/// tool schema refused the one tile an edge exit names while the Mod and the Host's own `warpSourceRow` both accepted it.
/// </para>
///
/// <para>
/// ONE SPELLING. The switch in <see cref="FarmhandExecutionAcceptance.IsValidArgumentValue"/> reads these bounds rather
/// than writing the comparisons again, and both published argument shapes are projected through
/// <see cref="FarmhandActionArgumentPublication"/>, so a number that moves moves in one edit and the refusal, the wire
/// and the artifact cannot disagree.
/// </para>
/// </summary>
public static class FarmhandArgumentBounds
{
    /// <summary>Which skills `Farmer.newLevels` can name: 0..5, luck included (its level can be lost and regained).</summary>
    private const int MinimumExpectedSkill = 0;
    private const int MaximumExpectedSkill = 5;

    /// <summary>The engine's level range for the menu `respond_level_up` is holding.</summary>
    private const int MinimumExpectedLevel = 1;
    private const int MaximumExpectedLevel = 10;

    /// <summary>A declared quantity is a positive count. Mirroring Object.cs: no action may ask for zero or a negative
    /// amount, and the ceiling keeps a single request from being absurd.</summary>
    private const int MinimumQuantity = 1;
    private const int MaximumQuantity = 9999;

    /// <summary>The palette's floor. Its SIZE is the game's own (`DiscreteColorPicker.totalColors`), which lives in the
    /// game assembly and not in this policy layer, so the handler names `invalid_color_selection` for anything past it.
    /// </summary>
    private const int MinimumColorSelection = 0;

    /// <summary>The smallest number of tiles an authorised walk can be told to clear: one, i.e. the permission itself.</summary>
    private const int MinimumPathClears = 1;

    /// <summary>The whole-number range this argument accepts, or null when it is not a bounded whole number.</summary>
    public static FarmhandIntegerArgumentBound? IntegerBound(
        FarmhandActionArgument argument,
        FarmhandExecutionAcceptanceFacts facts) => argument.Name switch
    {
        // A transition's x/y is the warp SOURCE tile and may lie one tile outside the map (`enter_exit` declares the
        // producer's own floor), which is why this range is the descriptor's and not a constant of the argument name.
        "x" or "y" => new(facts.MinimumTileCoordinate, facts.MaximumTileCoordinate),
        "slot" or "leftSlot" or "rightSlot" => new(facts.MinimumInventorySlot, facts.MaximumInventorySlot),
        "charge" => new(facts.MinimumToolCharge, facts.MaximumToolCharge),
        "quantity" => new(MinimumQuantity, MaximumQuantity),
        "expectedSkill" => new(MinimumExpectedSkill, MaximumExpectedSkill),
        "expectedLevel" => new(MinimumExpectedLevel, MaximumExpectedLevel),
        "colorSelection" => new(MinimumColorSelection, null),
        // How many tiles ONE authorised walk may cut. The floor is one rather than zero: a ceiling of zero is what an
        // absent authorisation already means, and a caller that asked for room to clear and then asked for none is two
        // statements about one request. The ceiling is the policy's own, so the refusal and the walk cannot disagree.
        "maxPathClears" => new(MinimumPathClears, PathClearancePolicy.MaximumClears),
        _ => null,
    };

    /// <summary>The length range this argument accepts, or null when its value is not bounded by length.</summary>
    public static FarmhandStringArgumentBound? LengthBound(
        FarmhandActionArgument argument,
        FarmhandExecutionAcceptanceFacts facts) => argument.Name switch
    {
        // The opacity grammar is a length AND a character set; the descriptor states the length half and
        // `BridgeProtocol.IsOpaqueId` stays the whole rule.
        "chestId" or "expectedTargetId" or "expectedPlayerId" => new(BridgeProtocol.OpaqueIdMinimumLength, BridgeProtocol.OpaqueIdMaximumLength),
        // An exact id is one value, not a range: there is no length to state, and the validator compares the id itself.
        "expectedQualifiedItemId" when facts.ExactExpectedQualifiedItemId is null
            => new(1, facts.MaximumQualifiedItemIdLength),
        _ => null,
    };
}

/// <summary>
/// Registry-derived execution-acceptance projection for Farmhand execution
/// requests. It validates a request against the registered descriptor: exact
/// argument presence, argument value bounds and product facts, enum membership,
/// scene binding shape, and wire destination shape. It fails closed for
/// unknown arguments, unknown shapes, and any value that violates the
/// registry-declared facts, and it precedes (never replaces) the native
/// world/local-player, deadline, ownership, range, and target gates.
/// </summary>
public static class FarmhandExecutionAcceptance
{
    /// <summary>Default bounds for an action that does not declare its own facts.</summary>
    public static FarmhandExecutionAcceptanceFacts Default { get; } = new();

    public static bool TryValidate(
        FarmhandActionDescriptor descriptor,
        BridgeExecutionArgs args,
        out string reasonCode,
        Func<BridgeNavigationDestinationSelector?, bool>? destinationValidator = null)
    {
        reasonCode = "accepted";
        if (args.AdditionalProperties is { Count: > 0 })
        { reasonCode = "invalid_execution_request"; return false; }
        if (!HasExactArgumentShape(descriptor, args))
        { reasonCode = "invalid_execution_request"; return false; }
        FarmhandExecutionAcceptanceFacts facts = descriptor.Acceptance ?? Default;
        foreach (FarmhandActionArgument argument in descriptor.Arguments)
        {
            // AN ARGUMENT THE ROW DECLARES THE BODY RESOLVES IS NOT THE CALLER'S TO SUPPLY, so an absent one is skipped
            // rather than judged: `args.Slot is { }` is false for a slot nobody sent, and the answer to that is not
            // `invalid_execution_request` but nothing at all (the handler's own `tool_not_owned:<word>` is what an
            // unsatisfiable claim answers). A value that IS present is judged exactly as it always was - the omission is
            // legal, a wrong number is not.
            if (argument.ResolvedAtExecution && !CarriesArgument(argument.Name, args))
                continue;
            if (!IsValidArgumentValue(argument, facts, args, destinationValidator))
            { reasonCode = "invalid_execution_request"; return false; }
        }
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// THE ARGUMENT VOCABULARY, DECLARED ONCE: for every wire argument name, whether the request carries it and whether
    /// its value is legal.
    ///
    /// <para>
    /// WHY ONE TABLE. This layer used to enumerate names in four places - a presence switch, a 22-term conjunction of
    /// `Presents(...)`, a validity switch whose default is `false`, and the published length bounds - and a name had to be
    /// added to every one of them. `expectedPlayerId` was added to none: the gift row renamed its address, the wire
    /// carried it, and every `offer_gift_to_player` request was refused `invalid_execution_request` before any handler ran,
    /// silently, for as long as the rename stood. One row per name is what makes that state unrepresentable: a name this
    /// table lacks is a name <see cref="TryValidate"/> refuses, and <see cref="FarmhandActionCatalog"/> refuses to
    /// initialise over a row that declares one.
    /// </para>
    /// </summary>
    private static readonly IReadOnlyDictionary<string, ArgumentRule> ArgumentRules =
        new Dictionary<string, ArgumentRule>(StringComparer.Ordinal)
        {
            ["x"] = new(args => args.X.HasValue, (argument, facts, args, _) => IsIntegralInRange(args.X, Bound(argument, facts))),
            ["y"] = new(args => args.Y.HasValue, (argument, facts, args, _) => IsIntegralInRange(args.Y, Bound(argument, facts))),
            ["slot"] = new(args => args.Slot.HasValue, (argument, facts, args, _) => IsWholeInRange(args.Slot, Bound(argument, facts))),
            ["leftSlot"] = new(args => args.LeftSlot.HasValue, (argument, facts, args, _) => IsWholeInRange(args.LeftSlot, Bound(argument, facts))),
            ["rightSlot"] = new(args => args.RightSlot.HasValue, (argument, facts, args, _) => IsWholeInRange(args.RightSlot, Bound(argument, facts))),
            // The ladder's own range; the per-act ceiling (the held tool's upgrade level) is decided on the game thread,
            // where the tool exists, and refused by name there rather than clamped here.
            ["charge"] = new(args => args.Charge.HasValue, (argument, facts, args, _) => IsWholeInRange(args.Charge, Bound(argument, facts))),
            ["colorSelection"] = new(args => args.ColorSelection.HasValue, (argument, facts, args, _) => IsWholeInRange(args.ColorSelection, Bound(argument, facts))),
            ["expectedSkill"] = new(args => args.ExpectedSkill.HasValue, (argument, facts, args, _) => IsWholeInRange(args.ExpectedSkill, Bound(argument, facts))),
            ["expectedLevel"] = new(args => args.ExpectedLevel.HasValue, (argument, facts, args, _) => IsWholeInRange(args.ExpectedLevel, Bound(argument, facts))),
            ["quantity"] = new(args => args.Quantity.HasValue, (argument, facts, args, _) => IsWholeInRange(args.Quantity, Bound(argument, facts))),
            ["maxPathClears"] = new(args => args.MaxPathClears.HasValue, (argument, facts, args, _) => IsWholeInRange(args.MaxPathClears, Bound(argument, facts))),
            // A boolean admits both of its values: what the caller decided is `true` or `false`, and neither is out of
            // range. Presence - not value - is the fact this argument carries, which `Carries` states above.
            ["clearPathWeeds"] = new(args => args.ClearPathWeeds.HasValue, (_, _, _, _) => true),
            // The runtime allowlist override. The token grammar and supported set live on `PathClearancePolicy`, so the
            // action surface, the wire validator and the session policy cannot disagree about what may be auto-cleared.
            ["clearPathKinds"] = new(
                args => args.ClearPathKinds is not null,
                (_, _, args, _) => PathClearancePolicy.TryParseAllowedOccupants(args.ClearPathKinds, out _, out _)),
            // A container id is the published opaque identity `BuildContainerTargetId` mints. It is checked
            // with the same grammar as every other opaque id: a caller cannot address a container by naming a
            // tile instead, and the live re-resolution is what decides whether that id still names one.
            ["chestId"] = new(args => args.ChestId is not null, (_, _, args, _) => BridgeProtocol.IsOpaqueId(args.ChestId)),
            ["expectedTargetId"] = new(args => args.ExpectedTargetId is not null, (_, _, args, _) => BridgeProtocol.IsOpaqueId(args.ExpectedTargetId)),
            ["expectedPlayerId"] = new(args => args.ExpectedPlayerId is not null, (_, _, args, _) => BridgeProtocol.IsOpaqueId(args.ExpectedPlayerId)),
            // The gift's address is a multiplayer player id - the only id `otherFarmers` publishes - and it is an opaque
            // id on the same terms as every other published identity.
            ["expectedQualifiedItemId"] = new(
                args => args.ExpectedQualifiedItemId is not null,
                (argument, facts, args, _) => facts.ExactExpectedQualifiedItemId is { } exact
                    ? string.Equals(args.ExpectedQualifiedItemId, exact, StringComparison.Ordinal)
                    : IsLengthInRange(args.ExpectedQualifiedItemId, Length(argument, facts))),
            ["buildingType"] = new(
                args => args.BuildingType is not null,
                (_, _, args, _) => args.BuildingType is { Length: > 0 } buildingTypeId
                    && buildingTypeId.Length <= 128), // mirrors the Host wire validator (>128 is rejected the same way)
            // One chat line: non-blank, and no longer than the native ingress can carry. The bound is the Mod's own
            // constant (the one the handler enforces), so the two cannot disagree about what a chat line is.
            ["text"] = new(
                args => args.Text is not null,
                (_, _, args, _) => !string.IsNullOrWhiteSpace(args.Text)
                    && args.Text.Length <= FarmhandActionCatalog.ChatMessageMaximumLength),
            ["responseKey"] = new(
                args => args.ResponseKey is not null,
                (_, _, args, _) => !string.IsNullOrWhiteSpace(args.ResponseKey) && args.ResponseKey.Length <= 128),
            ["destination"] = new(
                args => args.Destination is not null,
                (_, _, args, destinationValidator) => destinationValidator is { } validator && validator(args.Destination)),
            ["emote"] = new(
                args => args.Emote is not null,
                (argument, _, args, _) => !string.IsNullOrWhiteSpace(args.Emote) && argument.Enum is { } emoteEnum
                    && emoteEnum.Any(value => string.Equals(value, args.Emote, StringComparison.Ordinal))),
            ["direction"] = new(
                args => args.Direction is not null,
                (argument, _, args, _) => !string.IsNullOrWhiteSpace(args.Direction) && argument.Enum is { } directionEnum
                    && directionEnum.Any(value => string.Equals(value, args.Direction, StringComparison.Ordinal))),
            ["tool"] = new(
                args => args.Tool is not null,
                (argument, _, args, _) => !string.IsNullOrWhiteSpace(args.Tool) && argument.Enum is { } toolEnum
                    && toolEnum.Any(value => string.Equals(value, args.Tool, StringComparison.Ordinal))),
            // The level-up response. `choice` is the game's own closed set (the descriptor carries it as an Enum, the
            // same shape emote/direction/tool use); the pair is the BINDING whose range `FarmhandArgumentBounds` states.
            ["choice"] = new(
                args => args.Choice is not null,
                (argument, _, args, _) => !string.IsNullOrWhiteSpace(args.Choice) && argument.Enum is { } choiceEnum
                    && choiceEnum.Any(value => string.Equals(value, args.Choice, StringComparison.Ordinal))),
        };

    /// <summary>Whether this layer has a rule for <paramref name="name"/> at all - the question a declared argument the
    /// wire carries must never answer `false`. <see cref="FarmhandActionCatalog"/> asks it at initialisation.</summary>
    public static bool KnowsArgument(string name) => ArgumentRules.ContainsKey(name);

    /// <summary>
    /// Whether the request carries this argument AT ALL - the question an omission is answered with.
    ///
    /// <para>
    /// SEPARATE FROM <see cref="IsValidArgumentValue"/> ON PURPOSE. That rule answers "is this value legal", and a
    /// missing slot is not an illegal slot: it is an absence, which only <see cref="FarmhandActionArgument.ResolvedAtExecution"/>
    /// may excuse. Reading presence here keeps the two questions apart so a declared omission cannot widen into "any
    /// argument may be absent", and a name absent from <see cref="ArgumentRules"/> answers `false` at both ends.
    /// </para>
    /// </summary>
    private static bool CarriesArgument(string name, BridgeExecutionArgs args) =>
        ArgumentRules.TryGetValue(name, out ArgumentRule? rule) && rule.Carries(args);

    /// <summary>
    /// The request must carry exactly the arguments declared by the registered descriptor and nothing else. A declared
    /// argument missing, or an undeclared argument present, fails closed - except for a declared argument the row says
    /// the BODY resolves (<see cref="FarmhandActionArgument.ResolvedAtExecution"/>): that one may be absent, and
    /// `<see langword="false"/> == <see cref="Presents"/>` would refuse exactly the omission the declaration grants.
    ///
    /// <para>
    /// THE NAMES ARE THE TABLE'S, not a conjunction written here. The chain this replaced listed twenty-two arguments and
    /// a name added to a row but not to the chain was simply not required - the same drift that left the gift's address
    /// unjudged while every request for it was refused.
    /// </para>
    /// </summary>
    private static bool HasExactArgumentShape(FarmhandActionDescriptor descriptor, BridgeExecutionArgs args) =>
        ArgumentRules.All(rule => Presents(descriptor, rule.Key, rule.Value.Carries(args)));

    /// <summary>
    /// Whether the request's presence of <paramref name="name"/> matches what the row asks of it: a declared argument is
    /// present, an undeclared one is absent, and an argument the row declares the body resolves is present ONLY if the
    /// caller sent it.
    /// </summary>
    private static bool Presents(FarmhandActionDescriptor descriptor, string name, bool present)
    {
        FarmhandActionArgument? declared = descriptor.Arguments
            .FirstOrDefault(argument => string.Equals(argument.Name, name, StringComparison.Ordinal));
        if (declared is null) return !present;
        return declared.ResolvedAtExecution || present;
    }

    private static bool IsValidArgumentValue(
        FarmhandActionArgument argument,
        FarmhandExecutionAcceptanceFacts facts,
        BridgeExecutionArgs args,
        Func<BridgeNavigationDestinationSelector?, bool>? destinationValidator) =>
        ArgumentRules.TryGetValue(argument.Name, out ArgumentRule? rule)
        && rule.Valid(argument, facts, args, destinationValidator);

    /// <summary>Presence of one argument and the legality of its value, as one declaration.</summary>
    private sealed record ArgumentRule(Func<BridgeExecutionArgs, bool> Carries, ArgumentValueRule Valid);

    /// <summary>Whether one argument's value is legal, given the row's facts and the destination the caller resolves.</summary>
    private delegate bool ArgumentValueRule(
        FarmhandActionArgument argument,
        FarmhandExecutionAcceptanceFacts facts,
        BridgeExecutionArgs args,
        Func<BridgeNavigationDestinationSelector?, bool>? destinationValidator);

    /// <summary>This argument's declared whole-number range. An arm above that reads it is one the declaration bounds.</summary>
    private static FarmhandIntegerArgumentBound Bound(
        FarmhandActionArgument argument,
        FarmhandExecutionAcceptanceFacts facts) => FarmhandArgumentBounds.IntegerBound(argument, facts)
        ?? throw new InvalidOperationException($"farmhand_argument_bound_missing:{argument.Name}");

    /// <summary>This argument's declared length range, on the same terms as <see cref="Bound"/>.</summary>
    private static FarmhandStringArgumentBound Length(
        FarmhandActionArgument argument,
        FarmhandExecutionAcceptanceFacts facts) => FarmhandArgumentBounds.LengthBound(argument, facts)
        ?? throw new InvalidOperationException($"farmhand_argument_length_bound_missing:{argument.Name}");

    private static bool IsIntegralInRange(float? value, FarmhandIntegerArgumentBound bound) =>
        value is { } coordinate
        && float.IsFinite(coordinate)
        && coordinate == MathF.Floor(coordinate)
        && coordinate >= bound.Minimum
        && (bound.Maximum is not { } maximum || coordinate <= maximum);

    private static bool IsWholeInRange(int? value, FarmhandIntegerArgumentBound bound) =>
        value is { } whole
        && whole >= bound.Minimum
        && (bound.Maximum is not { } maximum || whole <= maximum);

    private static bool IsLengthInRange(string? value, FarmhandStringArgumentBound bound) =>
        value is { } text && text.Length >= bound.Minimum && text.Length <= bound.Maximum;
}