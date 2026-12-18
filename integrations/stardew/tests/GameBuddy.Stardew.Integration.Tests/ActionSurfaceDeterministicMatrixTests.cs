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
using Microsoft.Xna.Framework;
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
    public void EveryActionSurfaceExecutionActionHasADeterministicCompileExecuteTerminalCase()
    {
        string repositoryRoot = TestRepositoryPaths.FindRepositoryRoot();
        string surfacePath = Path.Combine(
            repositoryRoot,
            "integrations", "stardew", "action-development", "contracts", "generated", "action-surface.v1.json");
        using JsonDocument surface = JsonDocument.Parse(File.ReadAllText(surfacePath));
        string[] surfaceActions = surface.RootElement.GetProperty("actions").EnumerateArray()
            .Where(action => action.GetProperty("kind").GetString() == "execution")
            .Select(action => action.GetProperty("actionId").GetString()!)
            .OrderBy(id => id, StringComparer.Ordinal)
            .ToArray();
        File.ReadAllText(surfacePath).Should().Be(
            FarmhandActionSurfaceExport.SerializeToJson(),
            "the committed Mod contract export must be the producer's current bytes; a stale export is the drift this matrix exists to refuse");
        string[] catalogActions = FarmhandActionCatalog.Registrations
            .Where(registration => registration.Kind == FarmhandOperationKind.Execution)
            .Select(registration => registration.ActionId)
            .OrderBy(id => id, StringComparer.Ordinal)
            .ToArray();
        surfaceActions.Should().Equal(catalogActions, "the Host matrix population and the Mod catalog must be the same execution actions");

        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(8, 8);
        typeof(Farmer).GetField("stats", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(harness.Actor, new StardewValley.Stats());
        Game1.player.FacingDirection = 2;
        var findings = new List<string>();
        var states = new SortedDictionary<string, int>(StringComparer.Ordinal);
        var outcomes = new List<HeadlessActionOutcome>();
        int examined = 0;
        var receiptLines = new List<string>();
        void RecordTerminal(string actionId, LocalExecutionReceipt terminal)
        {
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
        foreach (string actionId in catalogActions)
        {
            examined++;
            FarmhandActionRegistration registration = FarmhandActionCatalog.Registrations.Single(r => r.ActionId == actionId);
            FarmhandActionDescriptor descriptor = registration.Descriptor!;
            string family = descriptor.TargetFamily ?? ActionHeadlessSuccessFixtures.NoTargetFamily;
            if (ActionHeadlessSuccessFixtures.IsActionSupported(family, actionId))
            {
                (bool planned, HeadlessActionOutcome? outcome, LocalExecutionReceipt? successReceipt, string successFailure) =
                    RunRegisteredFixture(actionId, family, descriptor);
                if (planned && outcome is not null)
                {
                    outcomes.Add(outcome);
                    if (successFailure.Length > 0 || successReceipt is null)
                    {
                        findings.Add(successFailure.Length > 0
                            ? successFailure
                            : $"{actionId}: success fixture produced no receipt");
                        continue;
                    }
                    if (successReceipt.ReasonCode == "unsupported_action" || successReceipt.ReasonCode == "handler_exception")
                        findings.Add($"{actionId}: success fixture ended without a handler ({successReceipt.State}/{successReceipt.ReasonCode})");
                    RecordTerminal(actionId, successReceipt);
                    continue;
                }
            }
            try
            {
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
                if (!routed)
                {
                    outcomes.Add(new HeadlessActionOutcome(actionId, family, HasPlan: false, Succeeded: false));
                    findings.Add($"{actionId}: route refused by router with {reasonCode}");
                    continue;
                }
                if (receipt.ActionId != actionId)
                    findings.Add($"{actionId}: receipt names action '{receipt.ActionId}'");
                if (receipt.State == ExecutionState.Blocked && (receipt.ReasonCode == "unsupported_action" || receipt.ReasonCode == "handler_exception"))
                    findings.Add($"{actionId}: reached no handler arm ({receipt.ReasonCode})");
                ActionRunnerRun run = receipt.State == ExecutionState.Accepted
                    ? harness.RunUntilSettled(manager, request.RequestId, limit: 600)
                    : new ActionRunnerRun(0, receipt, Array.Empty<ActionRunnerTick>());
                LocalExecutionReceipt? terminal = run.Terminal;
                if (terminal is null)
                {
                    outcomes.Add(new HeadlessActionOutcome(actionId, family, HasPlan: false, Succeeded: false));
                    states["unsettled"] = states.TryGetValue("unsettled", out int u) ? u + 1 : 1;
                    findings.Add($"{actionId}: did not settle within 60 ticks from {receipt.State}/{receipt.ReasonCode}");
                    continue;
                }
                if (terminal.ReasonCode == "unsupported_action" || terminal.ReasonCode == "handler_exception")
                    findings.Add($"{actionId}: terminal did not dispatch a handler ({terminal.State}/{terminal.ReasonCode})");
                if (terminal.State == ExecutionState.Succeeded)
                    findings.Add($"{actionId}: generic probe succeeded in family '{family}' without a registered success fixture");
                outcomes.Add(new HeadlessActionOutcome(
                    actionId, family, HasPlan: false, Succeeded: terminal.State == ExecutionState.Succeeded));
                RecordTerminal(actionId, terminal);
            }
            catch (Exception exception)
            {
                outcomes.Add(new HeadlessActionOutcome(actionId, family, HasPlan: false, Succeeded: false));
                findings.Add($"{actionId}: threw {exception.GetType().Name}: {exception.Message}");
            }
        }
        HeadlessCoverageReport coverage;
        try
        {
            coverage = ActionHeadlessSuccessFixtures.ValidateCoverage(outcomes, repositoryRoot);
        }
        catch (Exception exception)
        {
            coverage = new HeadlessCoverageReport(
                "action_success_coverage ledger_unreadable",
                new[] { $"headless_success_ledger_unreadable:{exception.GetType().Name}:{exception.Message}" },
                Covered: 0,
                Unowned: outcomes.Count);
        }
        findings.AddRange(coverage.Findings);
        string? receiptOutput = Environment.GetEnvironmentVariable("GAMEBUDDY_ACTION_SURFACE_MATRIX_OUT");
        if (!string.IsNullOrEmpty(receiptOutput))
            File.WriteAllLines(receiptOutput, receiptLines, new System.Text.UTF8Encoding(false));
        string report = $"examined {examined} · surface {surfaceActions.Length} · catalog {catalogActions.Length} · "
            + coverage.Summary + " · "
            + string.Join(", ", states.Select(pair => $"{pair.Key}={pair.Value}"));
        this.output.WriteLine(report);
        foreach (string finding in findings) this.output.WriteLine("FINDING " + finding);
        examined.Should().Be(surfaceActions.Length, "the matrix must not skip a surface action");
        findings.Should().BeEmpty(report + "\n" + string.Join("\n", findings));
    }

    private static (bool Planned, HeadlessActionOutcome? Outcome, LocalExecutionReceipt? Receipt, string Failure) RunRegisteredFixture(
        string actionId,
        string family,
        FarmhandActionDescriptor descriptor)
    {
        try
        {
            using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
            HeadlessSuccessPlan? plan = ActionHeadlessSuccessFixtures.TryBuildPlan(harness, actionId, descriptor);
            if (plan is null) return (false, null, null, string.Empty);
            (LocalExecutionReceipt? receipt, string failure) = RunSuccessPlan(harness, plan);
            return (true, new HeadlessActionOutcome(actionId, family, HasPlan: true, Succeeded: receipt is not null), receipt, failure);
        }
        catch (Exception exception)
        {
            return (true, new HeadlessActionOutcome(actionId, family, HasPlan: true, Succeeded: false), null,
                $"{actionId}: success fixture threw {exception.GetType().Name}: {exception.Message}");
        }
    }

    private static (LocalExecutionReceipt? Receipt, string Failure) RunSuccessPlan(
        ActionRunnerHarness harness,
        HeadlessSuccessPlan plan)
    {
        if (!plan.UsesToolSwingScope) return RouteToTerminal(harness, plan.ActionId, plan.Args);
        using (ToolSwingProcessScope.Create(preserveContent: true))
            return RouteToTerminal(harness, plan.ActionId, plan.Args);
    }

    private static (LocalExecutionReceipt? Receipt, string Failure) RouteToTerminal(
        ActionRunnerHarness harness,
        string actionId,
        BridgeExecutionArgs args)
    {
        try
        {
            ExecutionManager manager = harness.Manager(actionId);
            FarmhandActionRouter router = ModEntry.CreateFarmhandActionRouter(manager);
            BridgeExecutionRequest request = WireExecutionRequest.From(
                "matrix_success_" + actionId,
                actionId,
                args,
                idempotencyKey: "matrix_success_idem_" + actionId,
                expectedRevision: 1,
                deadlineMs: harness.Deadline());
            if (!router.TryRoute(request, manager, out LocalExecutionReceipt receipt, out string reasonCode))
                return (null, $"{actionId}: success scenario route refused: {reasonCode}");
            ActionRunnerRun run = receipt.State == ExecutionState.Accepted
                ? harness.RunUntilSettled(manager, request.RequestId, limit: 600)
                : new ActionRunnerRun(0, receipt, Array.Empty<ActionRunnerTick>());
            if (run.Terminal is null)
                return (null, $"{actionId}: success scenario did not settle from {receipt.State}/{receipt.ReasonCode}");
            return run.Terminal.State == ExecutionState.Succeeded
                ? (run.Terminal, string.Empty)
                : (null, $"{actionId}: success scenario ended {run.Terminal.State}/{run.Terminal.ReasonCode}: {run.Terminal.Evidence}");
        }
        catch (Exception exception)
        {
            return (null, $"{actionId}: success scenario threw {exception.GetType().Name}: {exception.Message}");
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
