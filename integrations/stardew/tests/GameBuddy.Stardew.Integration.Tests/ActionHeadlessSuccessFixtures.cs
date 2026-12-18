using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using StardewValley;
using Xunit;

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

    private delegate HeadlessSuccessPlan FamilyFixtureBuilder(
        ActionRunnerHarness harness,
        string actionId,
        FarmhandActionDescriptor descriptor);

    private sealed record FamilyFixture(IReadOnlySet<string> ActionIds, FamilyFixtureBuilder Build);

    private static readonly IReadOnlyDictionary<string, FamilyFixture> Fixtures =
        new Dictionary<string, FamilyFixture>(StringComparer.Ordinal)
        {
            [NoTargetFamily] = new(Set("express_emote", "face_direction", "dismiss_modal", "move_to_tile"), BuildNoTarget),
            ["pendingLevelUpChoices"] = new(Set("respond_level_up"), BuildPendingLevelUp),
            ["toolSlots"] = new(Set("equip_tool"), BuildToolSlots),
            ["soilTiles"] = new(Set("till_soil"), BuildSoilTiles),
            ["cropTargets"] = new(Set("harvest_crop", "water_crop"), BuildCropTargets),
            ["chests"] = new(Set("chest_store", "chest_retrieve"), BuildChests),
            ["machineTargets"] = new(Set("machine_collect_output", "machine_inspect", "machine_load"), BuildMachineTargets),
            ["worldObjectTargets"] = new(Set("place_owned_object"), BuildWorldObjectTargets),
            ["grassTargets"] = new(Set("cut_grass"), BuildGrassTargets),
            ["hoeDirtTargets"] = new(Set("clear_hoedirt"), (harness, actionId, descriptor) =>
                BuildFromPopulatedFamily(harness, actionId, descriptor, "hoeDirtTargets", usesToolSwingScope: true)),
            ["rockSourceTargets"] = new(Set("break_rock"), BuildRockTargets),
            ["npcRelationshipTargets"] = new(Set("npc_relationship", "talk_to_npc", "interact_npc_with_item"), BuildNpcRelationshipTargets),
            ["treeChopSourceTargets"] = new(Set("chop_tree", "harvest_tree_moss", "shake_tree"), BuildTreeChopTargets),
        };

    internal static IReadOnlyCollection<string> RegisteredFamilies => Fixtures.Keys.ToArray();

    internal static bool IsRegisteredFamily(string family) => Fixtures.ContainsKey(family);

    internal static bool IsActionSupported(string family, string actionId) =>
        Fixtures.TryGetValue(family, out FamilyFixture? fixture) && fixture.ActionIds.Contains(actionId);

    internal static HeadlessSuccessPlan? TryBuildPlan(
        ActionRunnerHarness harness,
        string actionId,
        FarmhandActionDescriptor descriptor)
    {
        string family = descriptor.TargetFamily ?? NoTargetFamily;
        if (!Fixtures.TryGetValue(family, out FamilyFixture? fixture) || !fixture.ActionIds.Contains(actionId)) return null;
        harness.World.StandAt(8, 8);
        typeof(Farmer).GetField("stats", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(harness.Actor, new StardewValley.Stats());
        Game1.player.FacingDirection = 2;
        HeadlessSuccessPlan plan = fixture.Build(harness, actionId, descriptor);
        HeadlessFixtureWorld.EnsureDeclaredTools(harness, descriptor);
        return plan;
    }

    private static IReadOnlySet<string> Set(params string[] actionIds) =>
        new HashSet<string>(actionIds, StringComparer.Ordinal);

    internal static HeadlessCoverageReport ValidateCoverage(
        IReadOnlyList<HeadlessActionOutcome> outcomes,
        string repositoryRoot)
    {
        HeadlessSuccessLedger ledger = HeadlessSuccessLedger.Read(repositoryRoot);
        var findings = new List<string>();
        var registeredFamilies = Fixtures.Keys.ToHashSet(StringComparer.Ordinal);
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

    private static HeadlessSuccessPlan BuildFromPopulatedFamily(
        ActionRunnerHarness harness,
        string actionId,
        FarmhandActionDescriptor descriptor,
        string family,
        bool usesToolSwingScope)
    {
        harness.World.PopulateFor(family);
        IReadOnlyList<object> rows = harness.World.Rows(family);
        if (rows.Count == 0)
            throw new InvalidOperationException($"success_fixture_row_missing:{family}:{actionId}");
        return new HeadlessSuccessPlan(
            actionId,
            HeadlessFixtureBinder.BindArgsFromRow(descriptor, rows[0], harness),
            UsesToolSwingScope: usesToolSwingScope);
    }

    private static HeadlessSuccessPlan BuildNpcRelationshipTargets(
        ActionRunnerHarness harness,
        string actionId,
        FarmhandActionDescriptor descriptor)
    {
        if (actionId != "interact_npc_with_item")
            return BuildFromPopulatedFamily(harness, actionId, descriptor, "npcRelationshipTargets", usesToolSwingScope: false);
        harness.World.PopulateFor("npcRelationshipTargets");
        harness.Actor.friendshipData["Abigail"] = new Friendship(0);
        const string itemId = "(O)72";
        harness.PutInPackSlot(0, itemId, 1);
        IReadOnlyList<object> rows = harness.World.Rows("npcRelationshipTargets");
        if (rows.Count == 0) throw new InvalidOperationException($"success_fixture_row_missing:npcRelationshipTargets:{actionId}");
        BridgeExecutionArgs bound = HeadlessFixtureBinder.BindArgsFromRow(descriptor, rows[0], harness);
        return new HeadlessSuccessPlan(
            actionId,
            new BridgeExecutionArgs
            {
                X = bound.X,
                Y = bound.Y,
                Slot = 0,
                ExpectedQualifiedItemId = itemId,
                ExpectedTargetId = bound.ExpectedTargetId,
            },
            UsesToolSwingScope: false);
    }

    private static HeadlessSuccessPlan BuildTreeChopTargets(
        ActionRunnerHarness harness,
        string actionId,
        FarmhandActionDescriptor descriptor)
    {
        harness.World.PopulateFor("treeChopSourceTargets");
        if (actionId == "harvest_tree_moss")
            harness.World.PlaceMossyTree(3, 2);
        else if (actionId == "shake_tree")
        {
            var tree = (StardewValley.TerrainFeatures.Tree)harness.Farm.terrainFeatures[new Microsoft.Xna.Framework.Vector2(3, 2)];
            tree.hasSeed.Value = true;
        }
        IReadOnlyList<object> rows = harness.World.Rows("treeChopSourceTargets");
        if (rows.Count == 0) throw new InvalidOperationException($"success_fixture_row_missing:treeChopSourceTargets:{actionId}");
        return new HeadlessSuccessPlan(
            actionId,
            HeadlessFixtureBinder.BindArgsFromRow(descriptor, rows[0], harness),
            UsesToolSwingScope: true);
    }

    private static HeadlessSuccessPlan BuildRockTargets(
        ActionRunnerHarness harness,
        string actionId,
        FarmhandActionDescriptor descriptor)
    {
        harness.World.PopulateFor("rockSourceTargets");
        harness.World.PlaceRock(3, 2, durability: 1);
        IReadOnlyList<object> rows = harness.World.Rows("rockSourceTargets");
        if (rows.Count == 0) throw new InvalidOperationException($"success_fixture_row_missing:rockSourceTargets:{actionId}");
        return new HeadlessSuccessPlan(
            actionId,
            HeadlessFixtureBinder.BindArgsFromRow(descriptor, rows[0], harness),
            UsesToolSwingScope: true);
    }

    private static HeadlessSuccessPlan BuildNoTarget(
        ActionRunnerHarness harness, string actionId, FarmhandActionDescriptor descriptor)
    {
        return actionId switch
        {
            "express_emote" => new HeadlessSuccessPlan(
                actionId, new BridgeExecutionArgs { Emote = FirstEnum(descriptor, "emote") }),
            "face_direction" => new HeadlessSuccessPlan(
                actionId, new BridgeExecutionArgs { Direction = FirstEnum(descriptor, "direction") }),
            "dismiss_modal" => new HeadlessSuccessPlan(actionId, new BridgeExecutionArgs()),
            "move_to_tile" => new HeadlessSuccessPlan(
                actionId,
                new BridgeExecutionArgs { X = 3, Y = 2, ClearPathWeeds = false, MaxPathClears = 0 }),
            _ => throw new InvalidOperationException($"unregistered_success_fixture_action:{actionId}"),
        };
    }

    private static HeadlessSuccessPlan BuildPendingLevelUp(
        ActionRunnerHarness harness, string actionId, FarmhandActionDescriptor descriptor)
    {
        return new HeadlessSuccessPlan(actionId, new BridgeExecutionArgs
        {
            Choice = FirstEnum(descriptor, "choice"),
            ExpectedSkill = 1,
            ExpectedLevel = 1,
        });
    }

    private static HeadlessSuccessPlan BuildToolSlots(
        ActionRunnerHarness harness, string actionId, FarmhandActionDescriptor descriptor)
    {
        harness.World.PutToolInPackSlot(0, typeof(StardewValley.Tools.Hoe), "(T)Hoe", upgradeLevel: 0);
        return new HeadlessSuccessPlan(actionId, new BridgeExecutionArgs { Tool = "hoe" });
    }

    private static HeadlessSuccessPlan BuildSoilTiles(
        ActionRunnerHarness harness, string actionId, FarmhandActionDescriptor descriptor)
    {
        harness.World.MakeDiggable(8, 9);
        harness.World.StandAt(8, 8);
        Game1.netWorldState.Value!.LocationWeather["Default"] = new StardewValley.Network.LocationWeather();
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = 2;
        return new HeadlessSuccessPlan(
            actionId,
            new BridgeExecutionArgs { X = 8, Y = 9, Charge = 0 },
            UsesToolSwingScope: true);
    }

    private static HeadlessSuccessPlan BuildCropTargets(
        ActionRunnerHarness harness, string actionId, FarmhandActionDescriptor descriptor)
    {
        if (actionId == "water_crop")
            return BuildFromPopulatedFamily(harness, actionId, descriptor, "cropTargets", usesToolSwingScope: true);
        harness.World.StandAt(4, 4);
        StardewValley.TerrainFeatures.HoeDirt dirt = harness.World.PlaceCropWithData(
            5, 4, "472", raised: false, fullyGrown: true, dayOfCurrentPhase: 0);
        typeof(StardewValley.Crop).GetField("programColored")!.SetValue(dirt.crop, new Netcode.NetBool(false));
        ItemRegistry.Create("24", 1).QualifiedItemId.Should().Be("(O)24");
        string targetId = ExecutionManager.BuildCropTargetId(
            harness.Farm, 5, 4, dirt.crop.netSeedIndex.Value, dirt.crop.indexOfHarvest.Value);
        return new HeadlessSuccessPlan(
            actionId,
            new BridgeExecutionArgs
            {
                X = 5,
                Y = 4,
                ExpectedQualifiedItemId = "(O)24",
                ExpectedTargetId = targetId,
            },
            UsesToolSwingScope: true);
    }

    private static HeadlessSuccessPlan BuildChests(
        ActionRunnerHarness harness, string actionId, FarmhandActionDescriptor descriptor)
    {
        harness.World.StandAt(2, 3);
        TargetFamilyCompletenessTests.ChestItem[] items = actionId == "chest_retrieve"
            ? new[] { new TargetFamilyCompletenessTests.ChestItem("(O)24", 2) }
            : Array.Empty<TargetFamilyCompletenessTests.ChestItem>();
        StardewValley.Objects.Chest chest = harness.World.PlaceChestOfKind(
            StardewValley.Objects.Chest.SpecialChestTypes.None,
            playerChest: true,
            giftbox: false,
            x: 2,
            y: 2,
            items: items);
        if (actionId == "chest_retrieve")
            harness.World.FreeOnePackSlot();
        else
            harness.PutInPackSlot(0, "(O)24", 3);
        string chestId = ExecutionManager.BuildContainerTargetId(harness.Farm, 2, 2, chest, isFridge: false);
        return new HeadlessSuccessPlan(
            actionId,
            new BridgeExecutionArgs
            {
                ChestId = chestId,
                ExpectedQualifiedItemId = "(O)24",
            });
    }

    private static HeadlessSuccessPlan BuildMachineTargets(
        ActionRunnerHarness harness, string actionId, FarmhandActionDescriptor descriptor)
    {
        if (actionId == "machine_load")
        {
            harness.World.StandAt(2, 2);
            HeadlessFixtureWorld.PlaceCraftableAt(harness, 3, 2, "(BC)13", 13);
            harness.PutInPackSlot(0, "(O)378", 5);
            harness.PutInPackSlot(1, "(O)382", 1);
            return new HeadlessSuccessPlan(
                actionId,
                new BridgeExecutionArgs
                {
                    X = 3,
                    Y = 2,
                    Slot = 0,
                    ExpectedQualifiedItemId = "(O)378",
                });
        }
        harness.World.StandAt(2, 2);
        StardewValley.Object keg = HeadlessFixtureWorld.PlaceCraftableAt(harness, 3, 2, "(BC)12", 12);
        StardewValley.Object wine = TargetFamilyCompletenessTests.TargetFamilyWorld.PlacedObject(
            "(O)348", name: null, category: 0);
        wine.Stack = 1;
        keg.heldObject.Value = wine;
        keg.readyForHarvest.Value = true;
        keg.MinutesUntilReady = 0;
        if (actionId == "machine_inspect")
        {
            string targetId = ExecutionManager.BuildMachineTargetId(harness.Farm, 3, 2, keg.QualifiedItemId);
            return new HeadlessSuccessPlan(
                actionId,
                new BridgeExecutionArgs { X = 3, Y = 2, ExpectedTargetId = targetId });
        }
        return new HeadlessSuccessPlan(actionId, new BridgeExecutionArgs { X = 3, Y = 2 });
    }

    private static HeadlessSuccessPlan BuildWorldObjectTargets(
        ActionRunnerHarness harness, string actionId, FarmhandActionDescriptor descriptor)
    {
        harness.World.StandAt(4, 4);
        harness.World.MakeDiggable(5, 4);
        HeadlessFixtureWorld.PrepareCraftableInPack(harness, 2, "(BC)13", 13);
        return new HeadlessSuccessPlan(
            actionId,
            new BridgeExecutionArgs
            {
                X = 5,
                Y = 4,
                Slot = 2,
                ExpectedQualifiedItemId = "(BC)13",
            });
    }

    private static HeadlessSuccessPlan BuildGrassTargets(
        ActionRunnerHarness harness, string actionId, FarmhandActionDescriptor descriptor)
    {
        harness.World.StandAt(8, 8);
        harness.World.EnsureNativeFarmLookup();
        harness.World.PlaceGrass(8, 9);
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = 2;
        return new HeadlessSuccessPlan(
            actionId,
            new BridgeExecutionArgs { X = 8, Y = 9, Slot = 0 },
            UsesToolSwingScope: true);
    }

    private static string FirstEnum(FarmhandActionDescriptor descriptor, string argumentName)
    {
        FarmhandActionArgument? argument = descriptor.Arguments.FirstOrDefault(
            candidate => string.Equals(candidate.Name, argumentName, StringComparison.Ordinal));
        if (argument?.Enum is not { Count: > 0 })
            throw new InvalidOperationException($"success_fixture_enum_missing:{argumentName}");
        return argument.Enum[0];
    }
}
