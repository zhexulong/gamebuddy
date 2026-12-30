using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Routing;
using StardewValley;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class ActionSurfaceDeterministicMatrixTests
{
    private readonly ITestOutputHelper output;

    public ActionSurfaceDeterministicMatrixTests(ITestOutputHelper output) => this.output = output;

    [Fact]
    public void EveryActionSurfaceExecutionActionSettlesToADeterministicTerminal()
    {
        string repositoryRoot = TestRepositoryPaths.FindRepositoryRoot();
        string surfacePath = Path.Combine(
            repositoryRoot,
            "integrations", "stardew", "action-development", "contracts", "generated", "action-surface.v1.json");
        string committedSurface = File.ReadAllText(surfacePath);
        committedSurface.Should().Be(
            FarmhandActionSurfaceExport.SerializeToJson(),
            "the committed Mod contract export must be the producer's current bytes; a stale export is the drift this gate exists to refuse");
        using JsonDocument surface = JsonDocument.Parse(committedSurface);
        string[] surfaceActions = surface.RootElement.GetProperty("actions").EnumerateArray()
            .Where(action => action.GetProperty("kind").GetString() == "execution")
            .Select(action => action.GetProperty("actionId").GetString()!)
            .OrderBy(id => id, StringComparer.Ordinal)
            .ToArray();
        surfaceActions.Should().NotBeEmpty("the surface export must name the execution actions this gate examines");
        string[] catalogActions = FarmhandActionCatalog.Registrations
            .Where(registration => registration.Kind == FarmhandOperationKind.Execution)
            .Select(registration => registration.ActionId)
            .OrderBy(id => id, StringComparer.Ordinal)
            .ToArray();
        surfaceActions.Should().Equal(catalogActions, "the Host gate population and the Mod catalog must be the same execution actions");

        var findings = new List<string>();
        var states = new SortedDictionary<string, int>(StringComparer.Ordinal);
        var receiptLines = new List<string>();
        int examined = 0;
        foreach (string actionId in catalogActions)
        {
            examined++;
            (LocalExecutionReceipt? terminal, string? finding) = ProbeAction(actionId);
            if (finding is not null) findings.Add(finding);
            if (terminal is null)
            {
                states["unsettled"] = states.TryGetValue("unsettled", out int unsettled) ? unsettled + 1 : 1;
                continue;
            }
            string key = terminal.State + "/" + terminal.ReasonCode;
            states[key] = states.TryGetValue(key, out int seen) ? seen + 1 : 1;
            receiptLines.Add(JsonSerializer.Serialize(new
            {
                actionId,
                state = terminal.State.ToString(),
                reasonCode = terminal.ReasonCode,
                evidence = terminal.Evidence ?? string.Empty,
            }));
        }
        string? receiptOutput = Environment.GetEnvironmentVariable("GAMEBUDDY_ACTION_SURFACE_MATRIX_OUT");
        if (!string.IsNullOrEmpty(receiptOutput))
            File.WriteAllLines(receiptOutput, receiptLines, new System.Text.UTF8Encoding(false));
        string report = $"examined {examined} · surface {surfaceActions.Length} · catalog {catalogActions.Length} · terminal "
            + string.Join(", ", states.Select(pair => $"{pair.Key}={pair.Value}"));
        this.output.WriteLine(report);
        foreach (string finding in findings) this.output.WriteLine("FINDING " + finding);
        examined.Should().Be(surfaceActions.Length, "the gate must not skip a surface action");
        findings.Should().BeEmpty(report + "\n" + string.Join("\n", findings));
    }

    private static (LocalExecutionReceipt? Terminal, string? Finding) ProbeAction(string actionId)
    {
        try
        {
            using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
            harness.World.StandAt(8, 8);
            typeof(Farmer).GetField("stats", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(harness.Actor, new StardewValley.Stats());
            Game1.player.FacingDirection = 2;
            harness.SetRandomSeed(1);
            FarmhandActionRegistration registration = FarmhandActionCatalog.Registrations.Single(r => r.ActionId == actionId);
            FarmhandActionDescriptor descriptor = registration.Descriptor!;
            BridgeExecutionArgs args = BuildTerminalProbeArgs(descriptor);
            ExecutionManager manager = harness.Manager(actionId);
            FarmhandActionRouter router = ModEntry.CreateFarmhandActionRouter(manager);
            BridgeExecutionRequest request = WireExecutionRequest.From(
                "matrix_" + actionId,
                actionId,
                args,
                idempotencyKey: "matrix_idem_" + actionId,
                expectedRevision: 1,
                deadlineMs: harness.Deadline());
            bool routed = router.TryRoute(request, manager, out LocalExecutionReceipt receipt, out string reasonCode);
            if (!routed) return (null, $"{actionId}: route refused by router with {reasonCode}");
            if (receipt.ActionId != actionId)
                return (null, $"{actionId}: receipt names action '{receipt.ActionId}'");
            if (receipt.RequestId != request.RequestId)
                return (null, $"{actionId}: receipt names request '{receipt.RequestId}'");
            if (receipt.State == ExecutionState.Blocked && (receipt.ReasonCode == "unsupported_action" || receipt.ReasonCode == "handler_exception"))
                return (null, $"{actionId}: reached no handler arm ({receipt.ReasonCode})");
            ActionRunnerRun run = receipt.State == ExecutionState.Accepted
                ? harness.RunUntilSettled(manager, request.RequestId, limit: 600)
                : new ActionRunnerRun(0, receipt, Array.Empty<ActionRunnerTick>());
            LocalExecutionReceipt? terminal = run.Terminal;
            if (terminal is null)
                return (null, $"{actionId}: did not settle within 60 ticks from {receipt.State}/{receipt.ReasonCode}");
            if (terminal.ActionId != actionId)
                return (null, $"{actionId}: terminal receipt names action '{terminal.ActionId}'");
            if (terminal.RequestId != request.RequestId)
                return (null, $"{actionId}: terminal receipt names request '{terminal.RequestId}'");
            if (terminal.ReasonCode == "unsupported_action" || terminal.ReasonCode == "handler_exception")
                return (null, $"{actionId}: terminal did not dispatch a handler ({terminal.State}/{terminal.ReasonCode})");
            return (terminal, null);
        }
        catch (Exception exception)
        {
            return (null, $"{actionId}: threw {exception.GetType().Name}: {exception.Message}");
        }
    }

    private static BridgeExecutionArgs BuildTerminalProbeArgs(FarmhandActionDescriptor descriptor)
    {
        var values = new Dictionary<string, object?>(StringComparer.Ordinal);
        foreach (FarmhandActionArgument argument in descriptor.Arguments)
        {
            object? value = SampleValue(argument);
            if (value is not null) values[argument.Name] = value;
        }
        var args = new BridgeExecutionArgs();
        foreach (PropertyInfo property in typeof(BridgeExecutionArgs).GetProperties(BindingFlags.Public | BindingFlags.Instance))
        {
            string camel = char.ToLowerInvariant(property.Name[0]) + property.Name[1..];
            if (!values.TryGetValue(camel, out object? value) || value is null) continue;
            Type target = Nullable.GetUnderlyingType(property.PropertyType) ?? property.PropertyType;
            object converted = target.IsInstanceOfType(value) ? value : Convert.ChangeType(value, target);
            property.SetValue(args, converted);
        }
        return args;
    }

    private static object? SampleValue(FarmhandActionArgument argument)
    {
        if (argument.Enum is { Count: > 0 }) return argument.Enum[0];
        return argument.Name switch
        {
            "x" => 8,
            "y" => 9,
            "slot" or "leftSlot" or "rightSlot" => 0,
            "charge" or "quantity" or "colorSelection" or "maxPathClears" => 0,
            "expectedQualifiedItemId" => "(O)378",
            "expectedTargetId" => "matrix_target",
            "expectedPlayerId" => "1",
            "chestId" => "chest_matrix",
            "buildingType" => "Coop",
            "text" => "matrix",
            "responseKey" => "matrix",
            "choice" => "confirm",
            "expectedSkill" or "expectedLevel" => 1,
            "clearPathWeeds" => false,
            "clearPathKinds" => "weed",
            "destination" => new BridgeNavigationDestinationSelector("label", "Farm", null),
            _ => argument.Type switch
            {
                "integer" => 0,
                "boolean" => false,
                "string" => "matrix",
                _ => null,
            },
        };
    }
}
