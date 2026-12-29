using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using Netcode;
using StardewValley;
using StardewValley.Tools;
using Xunit;
using Xunit.Abstractions;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Every async <see cref="LocalManagedSwingSpec"/> settlement must publish the full Host completion-contract
/// selection keys (<c>tool_selected</c>, <c>slot</c>, <c>tool_before</c>, <c>slot_before</c>, and action-specific keys)
/// from the spec's settled frame, and honor <c>RestoreSlot</c> vs <c>tool_restored</c> consistently.
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class ToolSwingSettlementEvidenceTests
{
    private const string HostCompletionContracts = "host/src/extensions/stardew/stardew-completion-contracts.ts";
    private const string ModRoot = "integrations/stardew";
    private const int TargetX = 10;
    private const int TargetY = 8;
    private const int InitialSlot = 0;
    private const int TargetToolSlot = 2;

    private readonly ITestOutputHelper output;

    public ToolSwingSettlementEvidenceTests(ITestOutputHelper output) => this.output = output;

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;

    private static string RepoRoot()
    {
        DirectoryInfo? dir = new(AppContext.BaseDirectory);
        while (dir is not null)
        {
            if (File.Exists(Path.Combine(dir.FullName, HostCompletionContracts)))
                return dir.FullName;
            dir = dir.Parent;
        }

        throw new InvalidOperationException($"Repo root containing {HostCompletionContracts} was not found.");
    }

    private static string ReadRepoFile(string relativePath) =>
        File.ReadAllText(Path.Combine(RepoRoot(), relativePath.Replace('/', Path.DirectorySeparatorChar)));

    private static IReadOnlyList<string> DiscoverToolSwingAssignActions()
    {
        string modDir = Path.Combine(RepoRoot(), ModRoot.Replace('/', Path.DirectorySeparatorChar));
        List<string> actions = new();
        foreach (string file in Directory.EnumerateFiles(modDir, "*.cs", SearchOption.TopDirectoryOnly))
        {
            string source = File.ReadAllText(file);
            foreach (Match match in Regex.Matches(source, @"this\.slots\.ToolSwing\.Assign\("))
            {
                string before = source[..match.Index];
                int specStart = before.LastIndexOf("LocalManagedSwingSpec", StringComparison.Ordinal);
                specStart.Should().BeGreaterThanOrEqualTo(0, $"{Path.GetFileName(file)} must construct LocalManagedSwingSpec before ToolSwing.Assign");
                string slice = source[specStart..match.Index];
                Match actionMatch = Regex.Match(slice, @"""([a-z_]+)""");
                actionMatch.Success.Should().BeTrue($"expected action id string inside {Path.GetFileName(file)} LocalManagedSwingSpec");
                actions.Add(actionMatch.Groups[1].Value);
            }
        }

        return actions.Distinct(StringComparer.Ordinal).OrderBy(x => x, StringComparer.Ordinal).ToArray();
    }

    private static IReadOnlyList<string> HostArrayKeys(string contractSource, string marker)
    {
        int start = contractSource.IndexOf(marker, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"{marker} must exist in {HostCompletionContracts}");
        int arrayStart = contractSource.IndexOf('[', start);
        int arrayEnd = contractSource.IndexOf(']', arrayStart);
        arrayEnd.Should().BeGreaterThan(arrayStart, $"{marker} must have closing bracket");
        return Regex.Matches(contractSource[arrayStart..arrayEnd], "\"([A-Za-z0-9_]+)\"")
            .Select(m => m.Groups[1].Value)
            .ToArray();
    }

    private static IReadOnlyList<string> HostContractKeysFor(string contractSource, string actionId) => actionId switch
    {
        "till_soil" => HostArrayKeys(contractSource, "const TILL_SOIL_EVIDENCE_KEYS = Object.freeze(["),
        "water_crop" => HostArrayKeys(contractSource, "const WATER_CROP_EVIDENCE_KEYS = Object.freeze(["),
        "sweep_scythe" => HostArrayKeys(contractSource, "const SWEEP_SCYTHE_EVIDENCE_KEYS = Object.freeze(["),
        "dig_artifact_spot" => HostArrayKeys(contractSource, "function hasDigArtifactSpotCompletionEvidence("),
        "refill_watering_can" => HostArrayKeys(contractSource, "function hasRefillWateringCanCompletionEvidence("),
        "cut_weeds" => HostArrayKeys(contractSource, "  cut_weeds: (claim) => {"),
        _ => throw new InvalidOperationException($"No Host contract key extractor registered for ToolSwing action '{actionId}'."),
    };

    private static Dictionary<string, string> ParseEvidence(string evidence)
    {
        Dictionary<string, string> map = new(StringComparer.Ordinal);
        foreach (string part in evidence.Split(';', StringSplitOptions.RemoveEmptyEntries))
        {
            int eq = part.IndexOf('=');
            if (eq > 0)
                map[part[..eq]] = part[(eq + 1)..];
        }

        return map;
    }

    private static void SetField(object target, string name, object value) =>
        target.GetType().GetField(name, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!.SetValue(target, value);

    private static (LocalExecutionReceipt Terminal, string ExpectedCategory, bool ExpectRestored, int ExpectedEndSlot) RunSettledSwingAction(string actionId)
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(InitialSlot, typeof(Pickaxe), "(T)Pickaxe", upgradeLevel: 0);
        Game1.player.CurrentToolIndex = InitialSlot;
        Game1.netWorldState.Value!.LocationWeather["Default"] = new StardewValley.Network.LocationWeather();
        string requestId = $"req_{actionId}_settle";

        ExecutionManager manager = world.NewExecutionManager(actionId);
        using (ToolSwingProcessScope.Create())
        {
            LocalExecutionReceipt accepted;
            string expectedCategory;
            bool expectRestored;

            switch (actionId)
            {
                case "till_soil":
                    world.PutToolInPackSlot(TargetToolSlot, typeof(Hoe), "(T)Hoe", upgradeLevel: 0);
                    world.MakeDiggable(TargetX, TargetY);
                    world.StandAt(TargetX, TargetY - 1);
                    Game1.player.FacingDirection = GameBuddy.Stardew.Core.SwingFacing.Down;
                    accepted = manager.RequestLocalTillSoil(requestId, TargetX, TargetY, charge: 0, requestedDeadlineMs: Deadline());
                    accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
                    EngineSwingPump.UntilSettled(manager, requestId);
                    expectedCategory = "hoe";
                    expectRestored = false;
                    break;

                case "water_crop":
                    world.PutToolInPackSlot(TargetToolSlot, typeof(WateringCan), "(T)WateringCan", upgradeLevel: 0);
                    WateringCan waterCan = (WateringCan)Game1.player.Items[TargetToolSlot]!;
                    waterCan.waterCanMax = 40;
                    waterCan.WaterLeft = 40;
                    var dirt = world.PlaceWaterableCrop(TargetX, TargetY);
                    string cropId = ExecutionManager.BuildCropTargetId(world.Farm, TargetX, TargetY, dirt.crop.netSeedIndex.Value, dirt.crop.indexOfHarvest.Value);
                    world.StandAt(TargetX + 1, TargetY);
                    accepted = manager.RequestLocalWaterCrop(requestId, TargetX, TargetY, cropId, charge: 0, requestedDeadlineMs: Deadline());
                    accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
                    Game1.player.completelyStopAnimatingOrDoingAction();
                    manager.Update();
                    expectedCategory = "watering_can";
                    expectRestored = false;
                    break;

                case "dig_artifact_spot":
                    world.PutToolInPackSlot(TargetToolSlot, typeof(Hoe), "(T)Hoe", upgradeLevel: 0);
                    StardewValley.Object spot = new();
                    SetField(spot, "_qualifiedItemId", "(O)590");
                    SetField(spot, "stack", new NetInt(1));
                    world.Farm.objects[new Vector2(TargetX, TargetY)] = spot;
                    string spotId = ExecutionManager.BuildArtifactSpotTargetId(world.Farm, TargetX, TargetY, spot.QualifiedItemId);
                    world.StandAt(TargetX + 1, TargetY);
                    accepted = manager.RequestLocalDigArtifactSpot(requestId, 0, TargetX, TargetY, spotId, Deadline());
                    accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
                    Game1.player.completelyStopAnimatingOrDoingAction();
                    manager.Update();
                    expectedCategory = "hoe";
                    expectRestored = true;
                    break;

                case "refill_watering_can":
                    world.PutToolInPackSlot(TargetToolSlot, typeof(WateringCan), "(T)WateringCan", upgradeLevel: 0);
                    WateringCan refillCan = (WateringCan)Game1.player.Items[TargetToolSlot]!;
                    refillCan.waterCanMax = 40;
                    refillCan.WaterLeft = 1;
                    world.PlaceFishPond(TargetX, TargetY);
                    string pondId = ExecutionManager.BuildRefillWateringCanTargetId(world.Farm, TargetX, TargetY);
                    world.StandAt(TargetX + 1, TargetY);
                    accepted = manager.RequestLocalRefillWateringCan(requestId, 0, TargetX, TargetY, pondId, Deadline());
                    accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
                    Game1.player.completelyStopAnimatingOrDoingAction();
                    manager.Update();
                    expectedCategory = "watering_can";
                    expectRestored = true;
                    break;

                case "sweep_scythe":
                    world.PutToolInPackSlot(TargetToolSlot, typeof(MeleeWeapon), "(W)47", upgradeLevel: 0);
                    world.PlaceWeed(TargetX, TargetY);
                    world.StandAt(TargetX, TargetY - 1);
                    accepted = manager.RequestLocalSweepScythe(requestId, TargetX, TargetY, Deadline());
                    accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
                    Game1.player.completelyStopAnimatingOrDoingAction();
                    manager.Update();
                    expectedCategory = "scythe";
                    expectRestored = true;
                    break;

                case "cut_weeds":
                    world.PutToolInPackSlot(TargetToolSlot, typeof(MeleeWeapon), "(W)47", upgradeLevel: 0);
                    world.PlaceWeed(TargetX, TargetY);
                    world.Farm.objects[new Vector2(TargetX, TargetY)].MinutesUntilReady = 0;
                    world.StandAt(TargetX, TargetY - 1);
                    accepted = manager.RequestLocalCutWeeds(
                        requestId,
                        0,
                        TargetX,
                        TargetY,
                        ExecutionManager.BuildWeedTargetId(world.Farm, TargetX, TargetY, world.Farm.objects[new Vector2(TargetX, TargetY)]),
                        Deadline());
                    accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
                    Game1.player.completelyStopAnimatingOrDoingAction();
                    manager.Update();
                    expectedCategory = "scythe";
                    expectRestored = true;
                    break;

                default:
                    throw new InvalidOperationException($"Missing swing runner for action '{actionId}'.");
            }

            manager.TryGetReceipt(requestId, out LocalExecutionReceipt terminal).Should().BeTrue(
                $"{actionId} must publish a terminal receipt once settled");
            int endSlot = Game1.player.CurrentToolIndex;
            return (terminal, expectedCategory, expectRestored, endSlot);
        }
    }

    [Fact]
    public void EveryManagedToolSwingSettlementPublishesTheHostContractSelectionAndRestoreFacts()
    {
        IReadOnlyList<string> population = DiscoverToolSwingAssignActions();
        population.Should().NotBeEmpty("ToolSwing.Assign callers define the population under test");
        this.output.WriteLine($"examined {population.Count} ToolSwing actions: {string.Join(", ", population)}");

        string contractSource = ReadRepoFile(HostCompletionContracts);
        List<string> failures = new();

        foreach (string actionId in population)
            CheckAction(actionId, HostContractKeysFor(contractSource, actionId), failures);

        failures.Should().BeEmpty(string.Join(Environment.NewLine, failures));
    }

    private static void CheckAction(string actionId, IReadOnlyList<string> contractKeys, List<string> failures)
    {
        (LocalExecutionReceipt terminal, string expectedCategory, bool expectRestored, int endSlot) = RunSettledSwingAction(actionId);
        Dictionary<string, string> fields = ParseEvidence(terminal.Evidence ?? string.Empty);

        IReadOnlyList<string> requiredKeys = expectRestored
            ? contractKeys
            : contractKeys.Where(k => k != "tool_restored").ToArray();
        List<string> missing = requiredKeys.Where(k => !fields.ContainsKey(k)).ToList();
        if (missing.Count > 0)
            failures.Add($"{actionId} settled ({terminal.State}/{terminal.ReasonCode}) missing Host contract keys: {string.Join(", ", missing)} | evidence={terminal.Evidence}");

        CheckSelectionFields(actionId, fields, expectedCategory, expectRestored, endSlot, failures);
    }

    private static void CheckSelectionFields(
        string actionId,
        Dictionary<string, string> fields,
        string expectedCategory,
        bool expectRestored,
        int endSlot,
        List<string> failures)
    {
        if (!fields.TryGetValue("tool_selected", out string? selected) || selected != expectedCategory)
            failures.Add($"{actionId} tool_selected expected '{expectedCategory}' got '{selected ?? "<missing>"}'");
        if (!fields.TryGetValue("slot", out string? slot) || slot != TargetToolSlot.ToString())
            failures.Add($"{actionId} slot expected '{TargetToolSlot}' got '{slot ?? "<missing>"}'");
        if (!fields.TryGetValue("tool_before", out string? beforeTool) || beforeTool != "pickaxe")
            failures.Add($"{actionId} tool_before expected 'pickaxe' got '{beforeTool ?? "<missing>"}'");
        if (!fields.TryGetValue("slot_before", out string? beforeSlot) || beforeSlot != InitialSlot.ToString())
            failures.Add($"{actionId} slot_before expected '{InitialSlot}' got '{beforeSlot ?? "<missing>"}'");

        if (expectRestored)
        {
            if (!fields.TryGetValue("tool_restored", out string? restored) || restored != "pickaxe")
                failures.Add($"{actionId} expected tool_restored='pickaxe' got '{restored ?? "<missing>"}'");
            if (endSlot != InitialSlot)
                failures.Add($"{actionId} expected CurrentToolIndex restored to {InitialSlot} got {endSlot}");
        }
        else
        {
            if (fields.ContainsKey("tool_restored"))
                failures.Add($"{actionId} kept tool in hand so tool_restored must be omitted, got '{fields["tool_restored"]}'");
            if (endSlot != TargetToolSlot)
                failures.Add($"{actionId} expected CurrentToolIndex to stay on {TargetToolSlot} got {endSlot}");
        }
    }
}
