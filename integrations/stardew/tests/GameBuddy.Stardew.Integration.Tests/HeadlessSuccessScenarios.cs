using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using Microsoft.Xna.Framework;
using Netcode;
using StardewValley;
using StardewValley.Network;
using StardewValley.Objects;
using StardewValley.TerrainFeatures;
using StardewValley.Tools;

namespace GameBuddy.Stardew.Integration.Tests;

internal sealed record HeadlessSuccessScenario(
    IReadOnlyList<HeadlessScenarioStep> Steps,
    string? BindRow,
    IReadOnlyDictionary<string, JsonElement> Args,
    bool UsesToolSwingScope);

internal sealed record HeadlessScenarioStep(string Op, IReadOnlyDictionary<string, JsonElement> Fields);

internal static class HeadlessSuccessScenarios
{
    private const string Schema = "gamebuddy-stardew-action-headless-success-scenarios/v1";

    private static readonly HashSet<string> ScenarioFields = new(StringComparer.Ordinal)
    {
        "steps", "bindRow", "args", "toolSwingScope",
    };

    private static readonly Lazy<IReadOnlyDictionary<string, HeadlessSuccessScenario>> Loaded = new(Load);

    internal static IReadOnlyDictionary<string, HeadlessSuccessScenario> All => Loaded.Value;

    internal static bool Contains(string actionId) => Loaded.Value.ContainsKey(actionId);

    internal static bool TryGet(string actionId, out HeadlessSuccessScenario scenario) =>
        Loaded.Value.TryGetValue(actionId, out scenario!);

    internal static HeadlessSuccessPlan BuildPlan(
        ActionRunnerHarness harness,
        string actionId,
        FarmhandActionDescriptor descriptor,
        HeadlessSuccessScenario scenario)
    {
        harness.World.StandAt(8, 8);
        typeof(Farmer).GetField("stats", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(harness.Actor, new StardewValley.Stats());
        Game1.player.FacingDirection = 2;

        var variables = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (HeadlessScenarioStep step in scenario.Steps)
            ExecuteStep(harness, step, variables);

        BridgeExecutionArgs args = scenario.BindRow is { } rowFamily
            ? BindRow(harness, descriptor, rowFamily, actionId)
            : new BridgeExecutionArgs();
        foreach ((string name, JsonElement value) in scenario.Args)
            ApplyArg(args, descriptor, name, value, variables);

        HeadlessFixtureWorld.EnsureDeclaredTools(harness, descriptor);
        return new HeadlessSuccessPlan(actionId, args, scenario.UsesToolSwingScope);
    }

    private static IReadOnlyDictionary<string, HeadlessSuccessScenario> Load()
    {
        string path = Path.Combine(
            TestRepositoryPaths.FindRepositoryRoot(),
            "integrations", "stardew", "tests", "GameBuddy.Stardew.Integration.Tests",
            "action-headless-success-scenarios.v1.json");
        using JsonDocument document = JsonDocument.Parse(File.ReadAllText(path));
        JsonElement root = document.RootElement;
        if (root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("schema", out JsonElement schema)
            || schema.GetString() != Schema
            || !root.TryGetProperty("scenarios", out JsonElement scenarios)
            || scenarios.ValueKind != JsonValueKind.Object)
        {
            throw new InvalidOperationException("headless_success_scenarios_schema_invalid");
        }

        var result = new Dictionary<string, HeadlessSuccessScenario>(StringComparer.Ordinal);
        foreach (JsonProperty scenarioProperty in scenarios.EnumerateObject())
        {
            JsonElement scenario = scenarioProperty.Value;
            if (scenario.ValueKind != JsonValueKind.Object)
                throw new InvalidOperationException($"headless_success_scenario_not_object:{scenarioProperty.Name}");
            foreach (JsonProperty field in scenario.EnumerateObject())
            {
                if (!ScenarioFields.Contains(field.Name))
                    throw new InvalidOperationException($"headless_success_scenario_field_unknown:{scenarioProperty.Name}:{field.Name}");
            }
            if (!scenario.TryGetProperty("steps", out JsonElement steps) || steps.ValueKind != JsonValueKind.Array)
                throw new InvalidOperationException($"headless_success_scenario_steps_missing:{scenarioProperty.Name}");
            string? bindRow = scenario.TryGetProperty("bindRow", out JsonElement bind) ? bind.GetString() : null;
            if (bindRow is not null && string.IsNullOrWhiteSpace(bindRow))
                throw new InvalidOperationException($"headless_success_scenario_bind_row_invalid:{scenarioProperty.Name}");
            if (scenario.TryGetProperty("toolSwingScope", out JsonElement toolSwing) && toolSwing.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                throw new InvalidOperationException($"headless_success_scenario_tool_scope_invalid:{scenarioProperty.Name}");
            bool usesToolSwingScope = scenario.TryGetProperty("toolSwingScope", out toolSwing) && toolSwing.GetBoolean();
            var readSteps = new List<HeadlessScenarioStep>();
            foreach (JsonElement step in steps.EnumerateArray())
            {
                if (step.ValueKind != JsonValueKind.Object
                    || !step.TryGetProperty("op", out JsonElement op)
                    || op.ValueKind != JsonValueKind.String
                    || string.IsNullOrWhiteSpace(op.GetString()))
                {
                    throw new InvalidOperationException($"headless_success_scenario_step_invalid:{scenarioProperty.Name}");
                }
                var fields = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
                foreach (JsonProperty field in step.EnumerateObject())
                {
                    if (field.Name == "op") continue;
                    fields[field.Name] = field.Value.Clone();
                }
                readSteps.Add(new HeadlessScenarioStep(op.GetString()!, fields));
            }
            var readArgs = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
            if (scenario.TryGetProperty("args", out JsonElement args) && args.ValueKind != JsonValueKind.Object)
                throw new InvalidOperationException($"headless_success_scenario_args_invalid:{scenarioProperty.Name}");
            if (scenario.TryGetProperty("args", out args))
            {
                foreach (JsonProperty arg in args.EnumerateObject()) readArgs[arg.Name] = arg.Value.Clone();
            }
            if (!result.TryAdd(
                scenarioProperty.Name,
                new HeadlessSuccessScenario(readSteps, bindRow, readArgs, usesToolSwingScope)))
                throw new InvalidOperationException($"headless_success_scenario_duplicate:{scenarioProperty.Name}");
        }
        return result;
    }

    private static BridgeExecutionArgs BindRow(
        ActionRunnerHarness harness,
        FarmhandActionDescriptor descriptor,
        string rowFamily,
        string actionId)
    {
        BridgeSnapshot snapshot = harness.Manager(actionId).CreateBridgeSnapshot();
        string propertyName = char.ToUpperInvariant(rowFamily[0]) + rowFamily[1..];
        PropertyInfo? property = typeof(BridgeSnapshot)
            .GetProperty(propertyName, BindingFlags.Public | BindingFlags.Instance);
        if (property is null)
            throw new InvalidOperationException($"success_fixture_snapshot_family_missing:{rowFamily}:{actionId}");
        var rows = (property.GetValue(snapshot) as System.Collections.IEnumerable)?.Cast<object>().ToList()
            ?? new List<object>();
        if (rows.Count == 0)
            throw new InvalidOperationException($"success_fixture_row_missing:{rowFamily}:{actionId}");
        return HeadlessFixtureBinder.BindArgsFromRow(descriptor, rows[0], harness);
    }

    private static void ApplyArg(
        BridgeExecutionArgs args,
        FarmhandActionDescriptor descriptor,
        string name,
        JsonElement value,
        IReadOnlyDictionary<string, string> variables)
    {
        PropertyInfo? property = typeof(BridgeExecutionArgs)
            .GetProperties(BindingFlags.Public | BindingFlags.Instance)
            .FirstOrDefault(candidate => string.Equals(candidate.Name, name, StringComparison.OrdinalIgnoreCase));
        if (property is null) throw new InvalidOperationException($"headless_success_scenario_arg_unknown:{name}");
        object? resolved = ResolveArg(descriptor, value, variables);
        if (resolved is null)
        {
            property.SetValue(args, null);
            return;
        }
        Type target = Nullable.GetUnderlyingType(property.PropertyType) ?? property.PropertyType;
        object converted = target.IsInstanceOfType(resolved)
            ? resolved
            : Convert.ChangeType(resolved, target, CultureInfo.InvariantCulture);
        property.SetValue(args, converted);
    }

    private static object? ResolveArg(
        FarmhandActionDescriptor descriptor,
        JsonElement value,
        IReadOnlyDictionary<string, string> variables)
    {
        switch (value.ValueKind)
        {
            case JsonValueKind.String:
                return value.GetString();
            case JsonValueKind.Number:
                if (value.TryGetInt32(out int integer)) return integer;
                return value.GetDouble();
            case JsonValueKind.True:
                return true;
            case JsonValueKind.False:
                return false;
            case JsonValueKind.Object:
                if (value.TryGetProperty("enum", out JsonElement enumName) && enumName.ValueKind == JsonValueKind.String)
                    return FirstEnum(descriptor, enumName.GetString()!);
                if (value.TryGetProperty("var", out JsonElement variable) && variable.ValueKind == JsonValueKind.String)
                {
                    string name = variable.GetString()!;
                    if (variables.TryGetValue(name, out string? variableValue)) return variableValue;
                    throw new InvalidOperationException($"headless_success_scenario_variable_missing:{name}");
                }
                break;
        }
        throw new InvalidOperationException($"headless_success_scenario_arg_invalid:{value.GetRawText()}");
    }

    private static void ExecuteStep(
        ActionRunnerHarness harness,
        HeadlessScenarioStep step,
        IDictionary<string, string> variables)
    {
        switch (step.Op)
        {
            case "populateFor":
                harness.World.PopulateFor(Text(step, "family"));
                break;
            case "standAt":
                harness.World.StandAt(Int(step, "x"), Int(step, "y"));
                break;
            case "makeDiggable":
                harness.World.MakeDiggable(Int(step, "x"), Int(step, "y"));
                break;
            case "ensureNativeFarmLookup":
                harness.World.EnsureNativeFarmLookup();
                break;
            case "placeGrass":
                harness.World.PlaceGrass(Int(step, "x"), Int(step, "y"));
                break;
            case "placeRock":
                harness.World.PlaceRock(Int(step, "x"), Int(step, "y"), Int(step, "durability"));
                break;
            case "placeMossyTree":
                harness.World.PlaceMossyTree(Int(step, "x"), Int(step, "y"));
                break;
            case "setTreeHasSeed":
            {
                var tile = new Vector2(Int(step, "x"), Int(step, "y"));
                ((Tree)harness.Farm.terrainFeatures[tile]).hasSeed.Value = true;
                break;
            }
            case "placeCraftableAt":
                HeadlessFixtureWorld.PlaceCraftableAt(
                    harness, Int(step, "x"), Int(step, "y"), Text(step, "itemId"), Int(step, "index"));
                break;
            case "setMachineOutput":
            {
                var machine = (StardewValley.Object)harness.Farm.objects[new Vector2(Int(step, "x"), Int(step, "y"))];
                StardewValley.Object output = TargetFamilyCompletenessTests.TargetFamilyWorld.PlacedObject(
                    Text(step, "itemId"), name: null, category: 0);
                output.Stack = Int(step, "stack");
                machine.heldObject.Value = output;
                machine.readyForHarvest.Value = Bool(step, "ready");
                machine.MinutesUntilReady = Int(step, "minutesUntilReady");
                break;
            }
            case "putInPackSlot":
                harness.PutInPackSlot(Int(step, "slot"), Text(step, "itemId"), Int(step, "stack"));
                break;
            case "prepareCraftableInPack":
                HeadlessFixtureWorld.PrepareCraftableInPack(
                    harness, Int(step, "slot"), Text(step, "itemId"), Int(step, "index"));
                break;
            case "putToolInPackSlot":
            {
                string toolTypeName = Text(step, "toolType");
                Type toolType = typeof(Farmer).Assembly.GetType("StardewValley.Tools." + toolTypeName)
                    ?? throw new InvalidOperationException($"headless_success_scenario_tool_type_unknown:{toolTypeName}");
                harness.World.PutToolInPackSlot(
                    Int(step, "slot"), toolType, Text(step, "itemId"), Int(step, "upgradeLevel"));
                break;
            }
            case "placeChest":
            {
                var items = new List<TargetFamilyCompletenessTests.ChestItem>();
                if (step.Fields.TryGetValue("items", out JsonElement itemArray) && itemArray.ValueKind == JsonValueKind.Array)
                {
                    foreach (JsonElement item in itemArray.EnumerateArray())
                    {
                        items.Add(new TargetFamilyCompletenessTests.ChestItem(
                            item.GetProperty("itemId").GetString()!,
                            item.GetProperty("stack").GetInt32()));
                    }
                }
                harness.World.PlaceChestOfKind(
                    Chest.SpecialChestTypes.None,
                    playerChest: Bool(step, "playerChest"),
                    giftbox: Bool(step, "giftbox"),
                    x: Int(step, "x"),
                    y: Int(step, "y"),
                    items: items);
                break;
            }
            case "freeOnePackSlot":
                harness.World.FreeOnePackSlot();
                break;
            case "mintTargetId":
                variables[Text(step, "key")] = MintTargetId(harness, Text(step, "kind"), Int(step, "x"), Int(step, "y"));
                break;
            case "setFriendship":
                harness.Actor.friendshipData[Text(step, "npc")] = new Friendship(Int(step, "points"));
                break;
            case "setDefaultLocationWeather":
                Game1.netWorldState.Value!.LocationWeather["Default"] = new LocationWeather();
                break;
            case "setCurrentToolIndex":
                Game1.player.CurrentToolIndex = Int(step, "slot");
                break;
            case "placeCropWithData":
            {
                HoeDirt dirt = harness.World.PlaceCropWithData(
                    Int(step, "x"),
                    Int(step, "y"),
                    Text(step, "seedId"),
                    raised: Bool(step, "raised"),
                    fullyGrown: Bool(step, "fullyGrown"),
                    dayOfCurrentPhase: Int(step, "dayOfCurrentPhase"));
                if (step.Fields.TryGetValue("programColored", out JsonElement programColored))
                {
                    typeof(StardewValley.Crop)
                        .GetField("programColored", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                        .SetValue(dirt.crop, new NetBool(programColored.GetBoolean()));
                }
                break;
            }
            default:
                throw new InvalidOperationException($"headless_success_scenario_step_unknown:{step.Op}");
        }
    }

    private static string MintTargetId(ActionRunnerHarness harness, string kind, int x, int y)
    {
        var tile = new Vector2(x, y);
        return kind switch
        {
            "container" => ExecutionManager.BuildContainerTargetId(
                harness.Farm, x, y, (Chest)harness.Farm.objects[tile], isFridge: false),
            "machine" => ExecutionManager.BuildMachineTargetId(
                harness.Farm, x, y, ((StardewValley.Object)harness.Farm.objects[tile]).QualifiedItemId),
            "crop" => ExecutionManager.BuildCropTargetId(
                harness.Farm,
                x,
                y,
                ((HoeDirt)harness.Farm.terrainFeatures[tile]).crop.netSeedIndex.Value,
                ((HoeDirt)harness.Farm.terrainFeatures[tile]).crop.indexOfHarvest.Value),
            _ => throw new InvalidOperationException($"headless_success_scenario_target_kind_unknown:{kind}"),
        };
    }

    private static JsonElement Field(HeadlessScenarioStep step, string name) =>
        step.Fields.TryGetValue(name, out JsonElement value)
            ? value
            : throw new InvalidOperationException($"headless_success_scenario_field_missing:{step.Op}:{name}");

    private static string Text(HeadlessScenarioStep step, string name) =>
        Field(step, name).GetString() ?? throw new InvalidOperationException($"headless_success_scenario_text_null:{step.Op}:{name}");

    private static int Int(HeadlessScenarioStep step, string name) =>
        Field(step, name).GetInt32();

    private static bool Bool(HeadlessScenarioStep step, string name) =>
        Field(step, name).GetBoolean();

    private static string FirstEnum(FarmhandActionDescriptor descriptor, string argumentName)
    {
        FarmhandActionArgument? argument = descriptor.Arguments.FirstOrDefault(
            candidate => string.Equals(candidate.Name, argumentName, StringComparison.Ordinal));
        if (argument?.Enum is not { Count: > 0 })
            throw new InvalidOperationException($"success_fixture_enum_missing:{argumentName}");
        return argument.Enum[0];
    }
}
