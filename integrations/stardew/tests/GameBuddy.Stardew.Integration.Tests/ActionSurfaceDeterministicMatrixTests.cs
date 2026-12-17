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
        string surfacePath = Path.Combine(
            TestRepositoryPaths.FindRepositoryRoot(),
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
            (LocalExecutionReceipt? successReceipt, string successFailure) = RunSuccessCase(actionId);
            if (successFailure.Length > 0 || (successReceipt is null && SuccessCaseIds.Contains(actionId)))
            {
                examined++;
                findings.Add(successFailure.Length > 0 ? successFailure : $"{actionId}: success scenario produced no receipt");
                continue;
            }
            if (successReceipt is not null)
            {
                examined++;
                if (successReceipt.ReasonCode == "unsupported_action" || successReceipt.ReasonCode == "handler_exception")
                    findings.Add($"{actionId}: success scenario ended without a handler ({successReceipt.State}/{successReceipt.ReasonCode})");
                RecordTerminal(actionId, successReceipt);
                continue;
            }
            FarmhandActionRegistration registration = FarmhandActionCatalog.Registrations.Single(r => r.ActionId == actionId);
            FarmhandActionDescriptor descriptor = registration.Descriptor!;
            try
            {
                BridgeExecutionArgs args = BuildArgs(descriptor);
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
                examined++;
                if (!routed)
                {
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
                    states["unsettled"] = states.TryGetValue("unsettled", out int u) ? u + 1 : 1;
                    findings.Add($"{actionId}: did not settle within 60 ticks from {receipt.State}/{receipt.ReasonCode}");
                    continue;
                }
                if (terminal.ReasonCode == "unsupported_action" || terminal.ReasonCode == "handler_exception")
                    findings.Add($"{actionId}: terminal did not dispatch a handler ({terminal.State}/{terminal.ReasonCode})");
                RecordTerminal(actionId, terminal);
            }
            catch (Exception exception)
            {
                findings.Add($"{actionId}: threw {exception.GetType().Name}: {exception.Message}");
            }
        }
        string? receiptOutput = Environment.GetEnvironmentVariable("GAMEBUDDY_ACTION_SURFACE_MATRIX_OUT");
        if (!string.IsNullOrEmpty(receiptOutput))
            File.WriteAllLines(receiptOutput, receiptLines, new System.Text.UTF8Encoding(false));
        string report = $"examined {examined} · surface {surfaceActions.Length} · catalog {catalogActions.Length} · "
            + string.Join(", ", states.Select(pair => $"{pair.Key}={pair.Value}"));
        this.output.WriteLine(report);
        foreach (string finding in findings) this.output.WriteLine("FINDING " + finding);
        examined.Should().Be(surfaceActions.Length, "the matrix must not skip a surface action");
        findings.Should().BeEmpty(report + "\n" + string.Join("\n", findings));
    }

    private static readonly HashSet<string> SuccessCaseIds = new(StringComparer.Ordinal)
    {
        "equip_tool", "till_soil", "harvest_crop", "place_owned_object",
        "chest_store", "chest_retrieve", "machine_collect_output", "cut_grass",
    };

    private static (LocalExecutionReceipt? Receipt, string Failure) RunSuccessCase(string actionId)
    {
        if (!SuccessCaseIds.Contains(actionId)) return (null, string.Empty);
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(8, 8);
        typeof(Farmer).GetField("stats", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(harness.Actor, new StardewValley.Stats());
        Game1.player.FacingDirection = 2;
        return actionId switch
        {
            "equip_tool" => RunEquipToolSuccess(harness),
            "till_soil" => RunTillSoilSuccess(harness),
            "harvest_crop" => RunHarvestCropSuccess(harness),
            "place_owned_object" => RunPlaceOwnedObjectSuccess(harness),
            "chest_store" => RunChestStoreSuccess(harness),
            "chest_retrieve" => RunChestRetrieveSuccess(harness),
            "machine_collect_output" => RunMachineCollectOutputSuccess(harness),
            "cut_grass" => RunCutGrassSuccess(harness),
            _ => (null, string.Empty),
        };
    }

    private static (LocalExecutionReceipt? Receipt, string Failure) RunEquipToolSuccess(ActionRunnerHarness harness)
    {
        harness.World.PutToolInPackSlot(0, typeof(StardewValley.Tools.Hoe), "(T)Hoe", upgradeLevel: 0);
        return RouteToTerminal(harness, "equip_tool", new BridgeExecutionArgs { Tool = "hoe" });
    }

    private static (LocalExecutionReceipt? Receipt, string Failure) RunTillSoilSuccess(ActionRunnerHarness harness)
    {
        harness.World.PutToolInPackSlot(0, typeof(StardewValley.Tools.Hoe), "(T)Hoe", upgradeLevel: 0);
        harness.World.MakeDiggable(8, 9);
        harness.World.StandAt(8, 8);
        Game1.netWorldState.Value!.LocationWeather["Default"] = new StardewValley.Network.LocationWeather();
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = 2;
        using (ToolSwingProcessScope.Create())
            return RouteToTerminal(harness, "till_soil", new BridgeExecutionArgs { X = 8, Y = 9, Charge = 0 });
    }

    private static (LocalExecutionReceipt? Receipt, string Failure) RunHarvestCropSuccess(ActionRunnerHarness harness)
    {
        harness.World.StandAt(4, 4);
        StardewValley.TerrainFeatures.HoeDirt dirt = harness.World.PlaceCropWithData(
            5, 4, "472", raised: false, fullyGrown: true, dayOfCurrentPhase: 0);
        typeof(StardewValley.Crop).GetField("programColored")!.SetValue(dirt.crop, new Netcode.NetBool(false));
        ItemRegistry.Create("24", 1).QualifiedItemId.Should().Be("(O)24");
        string targetId = ExecutionManager.BuildCropTargetId(
            harness.Farm, 5, 4, dirt.crop.netSeedIndex.Value, dirt.crop.indexOfHarvest.Value);
        using (ToolSwingProcessScope.Create())
            return RouteToTerminal(harness, "harvest_crop", new BridgeExecutionArgs
            {
                X = 5,
                Y = 4,
                ExpectedQualifiedItemId = "(O)24",
                ExpectedTargetId = targetId,
            });
    }

    private static (LocalExecutionReceipt? Receipt, string Failure) RunPlaceOwnedObjectSuccess(ActionRunnerHarness harness)
    {
        harness.World.StandAt(4, 4);
        harness.World.MakeDiggable(5, 4);
        harness.PutInPackSlot(2, "(BC)13", 1);
        var furnace = (StardewValley.Object)harness.Actor.Items[2]!;
        furnace.bigCraftable.Value = true;
        furnace.Type = "Crafting";
        furnace.ParentSheetIndex = 13;
        furnace.Category = -9;
        furnace.Edibility = -300;
        furnace.ItemId = "13";
        typeof(Item).GetField("_qualifiedItemId", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!
            .SetValue(furnace, "(BC)13");
        return RouteToTerminal(harness, "place_owned_object", new BridgeExecutionArgs
        {
            X = 5,
            Y = 4,
            Slot = 2,
            ExpectedQualifiedItemId = "(BC)13",
        });
    }

    private static (LocalExecutionReceipt? Receipt, string Failure) RunChestStoreSuccess(ActionRunnerHarness harness)
    {
        harness.World.StandAt(2, 3);
        StardewValley.Objects.Chest chest = harness.World.PlaceChestOfKind(
            StardewValley.Objects.Chest.SpecialChestTypes.None,
            playerChest: true,
            giftbox: false,
            x: 2,
            y: 2,
            items: Array.Empty<TargetFamilyCompletenessTests.ChestItem>());
        harness.PutInPackSlot(0, "(O)24", 3);
        string chestId = ExecutionManager.BuildContainerTargetId(harness.Farm, 2, 2, chest, isFridge: false);
        return RouteToTerminal(harness, "chest_store", new BridgeExecutionArgs
        {
            ChestId = chestId,
            ExpectedQualifiedItemId = "(O)24",
        });
    }

    private static (LocalExecutionReceipt? Receipt, string Failure) RunChestRetrieveSuccess(ActionRunnerHarness harness)
    {
        harness.World.StandAt(2, 3);
        StardewValley.Objects.Chest chest = harness.World.PlaceChestOfKind(
            StardewValley.Objects.Chest.SpecialChestTypes.None,
            playerChest: true,
            giftbox: false,
            x: 2,
            y: 2,
            items: new[] { new TargetFamilyCompletenessTests.ChestItem("(O)24", 2) });
        harness.World.FreeOnePackSlot();
        string chestId = ExecutionManager.BuildContainerTargetId(harness.Farm, 2, 2, chest, isFridge: false);
        return RouteToTerminal(harness, "chest_retrieve", new BridgeExecutionArgs
        {
            ChestId = chestId,
            ExpectedQualifiedItemId = "(O)24",
        });
    }

    private static (LocalExecutionReceipt? Receipt, string Failure) RunMachineCollectOutputSuccess(ActionRunnerHarness harness)
    {
        harness.World.StandAt(2, 2);
        StardewValley.Object keg = TargetFamilyCompletenessTests.TargetFamilyWorld.PlacedObject("(BC)12", name: null, category: -9);
        keg.bigCraftable.Value = true;
        keg.Type = "Crafting";
        keg.ParentSheetIndex = 12;
        keg.ItemId = "12";
        StardewValley.Object wine = TargetFamilyCompletenessTests.TargetFamilyWorld.PlacedObject("(O)348", name: null, category: 0);
        wine.Stack = 1;
        keg.heldObject.Value = wine;
        keg.readyForHarvest.Value = true;
        keg.MinutesUntilReady = 0;
        harness.Farm.objects[new Vector2(3, 2)] = keg;
        return RouteToTerminal(harness, "machine_collect_output", new BridgeExecutionArgs { X = 3, Y = 2 });
    }

    private static (LocalExecutionReceipt? Receipt, string Failure) RunCutGrassSuccess(ActionRunnerHarness harness)
    {
        harness.World.StandAt(8, 8);
        harness.World.PutToolInPackSlot(0, typeof(StardewValley.Tools.MeleeWeapon), "(W)47", upgradeLevel: 0);
        harness.World.PlaceGrass(8, 9);
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = 2;
        using (ToolSwingProcessScope.Create())
            return RouteToTerminal(harness, "cut_grass", new BridgeExecutionArgs { X = 8, Y = 9, Slot = 0 });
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

    private static BridgeExecutionArgs BuildArgs(FarmhandActionDescriptor descriptor)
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
