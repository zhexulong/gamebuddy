using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;

namespace GameBuddy.Stardew.Integration.Tests;

internal sealed record HeadlessSuccessPlan(string ActionId, BridgeExecutionArgs Args, bool UsesToolSwingScope = false);

internal sealed record HeadlessActionOutcome(string ActionId, string Family, bool HasPlan, bool Succeeded);

internal sealed record HeadlessUnavailableEntry(string ReasonCode, string Owner);

internal sealed record HeadlessCoverageReport(string Summary, IReadOnlyList<string> Findings, int Covered, int Unowned);

internal sealed class HeadlessSuccessLedger
{
    private HeadlessSuccessLedger(
        IReadOnlyDictionary<string, HeadlessUnavailableEntry> unavailableFamilies,
        IReadOnlyDictionary<string, HeadlessUnavailableEntry> unavailableActions)
    {
        this.UnavailableFamilies = unavailableFamilies;
        this.UnavailableActions = unavailableActions;
    }

    internal IReadOnlyDictionary<string, HeadlessUnavailableEntry> UnavailableFamilies { get; }

    internal IReadOnlyDictionary<string, HeadlessUnavailableEntry> UnavailableActions { get; }

    internal static HeadlessSuccessLedger Read(string repositoryRoot)
    {
        string path = Path.Combine(
            repositoryRoot,
            "integrations", "stardew", "tests", "GameBuddy.Stardew.Integration.Tests",
            "action-headless-success-coverage.v1.json");
        using JsonDocument document = JsonDocument.Parse(File.ReadAllText(path));
        JsonElement root = document.RootElement;
        if (root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("schema", out JsonElement schema)
            || schema.GetString() != "gamebuddy-stardew-action-headless-success-coverage/v1")
        {
            throw new InvalidOperationException("headless_success_ledger_schema_invalid");
        }
        return new HeadlessSuccessLedger(
            ReadEntries(root, "unavailableFamilies", "family"),
            ReadEntries(root, "unavailableActions", "action"));
    }

    private static IReadOnlyDictionary<string, HeadlessUnavailableEntry> ReadEntries(
        JsonElement root, string propertyName, string kind)
    {
        if (!root.TryGetProperty(propertyName, out JsonElement entries) || entries.ValueKind != JsonValueKind.Object)
            throw new InvalidOperationException($"headless_success_ledger_mapping_missing:{propertyName}");
        var result = new Dictionary<string, HeadlessUnavailableEntry>(StringComparer.Ordinal);
        foreach (JsonProperty property in entries.EnumerateObject())
        {
            if (property.Value.ValueKind != JsonValueKind.Object
                || !property.Value.TryGetProperty("reasonCode", out JsonElement reason)
                || reason.ValueKind != JsonValueKind.String
                || string.IsNullOrWhiteSpace(reason.GetString())
                || !property.Value.TryGetProperty("owner", out JsonElement owner)
                || owner.ValueKind != JsonValueKind.String
                || string.IsNullOrWhiteSpace(owner.GetString()))
            {
                throw new InvalidOperationException($"headless_success_ledger_entry_invalid:{kind}:{property.Name}");
            }
            if (!result.TryAdd(property.Name, new HeadlessUnavailableEntry(reason.GetString()!, owner.GetString()!)))
                throw new InvalidOperationException($"headless_success_ledger_duplicate:{kind}:{property.Name}");
        }
        return result;
    }
}

internal static class ActionHeadlessSuccessFixtures
{
    internal const string NoTargetFamily = "none";

    internal static bool HasScenario(string actionId) => HeadlessSuccessScenarios.Contains(actionId);

    internal static HeadlessSuccessPlan? TryBuildPlan(
        ActionRunnerHarness harness,
        string actionId,
        FarmhandActionDescriptor descriptor) =>
        HeadlessSuccessScenarios.TryGet(actionId, out HeadlessSuccessScenario scenario)
            ? HeadlessSuccessScenarios.BuildPlan(harness, actionId, descriptor, scenario)
            : null;

    internal static HeadlessCoverageReport ValidateCoverage(
        IReadOnlyList<HeadlessActionOutcome> outcomes,
        string repositoryRoot)
    {
        HeadlessSuccessLedger ledger = HeadlessSuccessLedger.Read(repositoryRoot);
        var findings = new List<string>();
        var registeredFamilies = HeadlessSuccessScenarios.All.Keys
            .Select(actionId => FarmhandActionCatalog.Registrations.SingleOrDefault(registration => registration.ActionId == actionId))
            .Where(registration => registration is not null)
            .Select(registration => registration!.Descriptor?.TargetFamily ?? NoTargetFamily)
            .ToHashSet(StringComparer.Ordinal);
        var surfaceActions = outcomes.Select(outcome => outcome.ActionId).ToHashSet(StringComparer.Ordinal);
        var surfaceFamilies = outcomes.Select(outcome => outcome.Family).ToHashSet(StringComparer.Ordinal);
        var byFamily = outcomes.GroupBy(outcome => outcome.Family, StringComparer.Ordinal)
            .ToDictionary(group => group.Key, group => group.ToArray(), StringComparer.Ordinal);
        var coveredActions = outcomes
            .Where(outcome => outcome.HasPlan && outcome.Succeeded)
            .Select(outcome => outcome.ActionId)
            .ToHashSet(StringComparer.Ordinal);

        foreach (string registered in registeredFamilies.OrderBy(name => name, StringComparer.Ordinal))
        {
            if (!surfaceFamilies.Contains(registered))
                findings.Add($"stale_fixture_family:{registered}");
        }

        int unowned = 0;
        foreach ((string family, HeadlessActionOutcome[] actions) in byFamily.OrderBy(pair => pair.Key, StringComparer.Ordinal))
        {
            bool registered = registeredFamilies.Contains(family);
            if (!registered)
            {
                if (!ledger.UnavailableFamilies.ContainsKey(family))
                {
                    unowned += actions.Length;
                    findings.Add(
                        $"unowned_target_family:{family}:actions={string.Join(",", actions.Select(action => action.ActionId).OrderBy(id => id, StringComparer.Ordinal))}");
                }
            }
            else if (ledger.UnavailableFamilies.ContainsKey(family))
            {
                findings.Add($"fixture_family_marked_unavailable:{family}");
            }

            foreach (HeadlessActionOutcome action in actions)
            {
                if (registered && action.HasPlan)
                {
                    if (!action.Succeeded)
                        findings.Add($"fixture_plan_not_succeeded:{action.ActionId}:family={family}");
                    if (ledger.UnavailableActions.ContainsKey(action.ActionId))
                        findings.Add($"covered_action_marked_unavailable:{action.ActionId}");
                }
                else if (registered)
                {
                    if (!ledger.UnavailableActions.ContainsKey(action.ActionId))
                    {
                        unowned++;
                        findings.Add($"unowned_fixture_action:{action.ActionId}:family={family}");
                    }
                }
                else if (ledger.UnavailableActions.ContainsKey(action.ActionId))
                {
                    findings.Add($"redundant_unavailable_action:{action.ActionId}:family={family}");
                }
            }
        }

        foreach (string actionId in HeadlessSuccessScenarios.All.Keys.OrderBy(id => id, StringComparer.Ordinal))
        {
            if (!surfaceActions.Contains(actionId))
                findings.Add($"stale_success_scenario:{actionId}");
        }
        foreach (string family in ledger.UnavailableFamilies.Keys.OrderBy(name => name, StringComparer.Ordinal))
        {
            if (!surfaceFamilies.Contains(family)) findings.Add($"stale_unavailable_family:{family}");
            if (registeredFamilies.Contains(family)) findings.Add($"fixture_family_marked_unavailable:{family}");
        }
        foreach (string actionId in ledger.UnavailableActions.Keys.OrderBy(id => id, StringComparer.Ordinal))
        {
            if (!surfaceActions.Contains(actionId))
            {
                findings.Add($"stale_unavailable_action:{actionId}");
                continue;
            }
            HeadlessActionOutcome outcome = outcomes.Single(entry => entry.ActionId == actionId);
            if (!registeredFamilies.Contains(outcome.Family))
                findings.Add($"redundant_unavailable_action:{actionId}:family={outcome.Family}");
            else if (coveredActions.Contains(actionId))
                findings.Add($"covered_action_marked_unavailable:{actionId}");
        }

        int covered = coveredActions.Count;
        int unavailableFamilyActions = outcomes.Count(outcome => !registeredFamilies.Contains(outcome.Family));
        int unavailableFixtureActions = outcomes.Count(outcome =>
            registeredFamilies.Contains(outcome.Family) && !outcome.HasPlan);
        int fixtureFamiliesUsed = outcomes
            .Where(outcome => outcome.HasPlan && outcome.Succeeded)
            .Select(outcome => outcome.Family)
            .Distinct(StringComparer.Ordinal)
            .Count();
        string summary =
            $"action_success_coverage examined {outcomes.Count} · covered {covered} actions across {fixtureFamiliesUsed} fixture families · "
            + $"unavailable_family_actions {unavailableFamilyActions} in {ledger.UnavailableFamilies.Count} families · "
            + $"unavailable_fixture_actions {unavailableFixtureActions} in registered families · ledger_action_entries {ledger.UnavailableActions.Count} · unowned {unowned}";
        return new HeadlessCoverageReport(summary, findings, covered, unowned);
    }
}
