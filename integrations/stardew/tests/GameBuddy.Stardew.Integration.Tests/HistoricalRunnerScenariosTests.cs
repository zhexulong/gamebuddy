using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Handlers;
using Netcode;
using StardewValley;
using StardewValley.Audio;
using StardewValley.Menus;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class HistoricalRunnerScenariosTests
{
    private const int EventCommandBeforeDialogue = 3;

    [Fact]
    public void ItemListMenuDismissalScenarioSettlesThroughTheRealRunner()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        var list = (ItemListMenu)FormatterServices.GetUninitializedObject(typeof(ItemListMenu));
        RunInCutsceneMenu(list, runningEvent =>
        {
            ExecutionManager manager = harness.Manager("dismiss_modal");
            var router = new FarmhandActionRouter();
            router.Register(
                FarmhandActionCatalog.Registrations.Single(registration => registration.ActionId == "dismiss_modal"),
                new ModalActionHandler(manager));
            BridgeExecutionRequest request = WireExecutionRequest.From(
                "replay_dismiss_itemlist",
                "dismiss_modal",
                new BridgeExecutionArgs(),
                "replay_dismiss_itemlist_idem",
                manager.Revision,
                harness.Deadline());
            router.TryRoute(request, manager, out LocalExecutionReceipt receipt, out string reasonCode)
                .Should().BeTrue(reasonCode);
            ActionRunnerRun run = harness.RunUntilSettled(manager, request.RequestId);
            run.Terminal.Should().NotBeNull();
            run.Terminal!.State.Should().Be(ExecutionState.Succeeded, run.Terminal.Evidence);
            run.Terminal.ReasonCode.Should().Be("modal_dismissed");
            run.Terminal.Evidence.Should().Contain("close_effect=event_advancing_menu_close");
            run.Terminal.Evidence.Should().Contain("next_modal_type=none");
            runningEvent.CurrentCommand.Should().Be(EventCommandBeforeDialogue + 1);
            Game1.activeClickableMenu.Should().BeNull();
        });
    }


    [Fact]
    public void FirstHarvestAfterPlantingSettlesThroughTheRealRunner()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(4, 4);
        StardewValley.TerrainFeatures.HoeDirt dirt = harness.World.PlaceCropWithData(5, 4, "472", raised: false, fullyGrown: true, dayOfCurrentPhase: 0);
        typeof(StardewValley.Crop).GetField("programColored")!.SetValue(dirt.crop, new Netcode.NetBool(false));
        string targetId = ExecutionManager.BuildCropTargetId(harness.Farm, 5, 4, dirt.crop.netSeedIndex.Value, dirt.crop.indexOfHarvest.Value);
        ExecutionManager manager = harness.Manager("harvest_crop");
        ItemRegistry.Create("24", 1).QualifiedItemId.Should().Be("(O)24");
        ActionRunnerRun run;
        using (ToolSwingProcessScope.Create())
        {
            LocalExecutionReceipt accepted = manager.RequestLocalHarvestCrop("replay_first_harvest", 5, 4, "(O)24", targetId, harness.Deadline());
            run = harness.RunUntilSettled(manager, accepted.RequestId);
        }
        run.Terminal.Should().NotBeNull();
        run.Terminal!.State.Should().Be(ExecutionState.Succeeded, $"{run.Terminal.ReasonCode}: {run.Terminal.Evidence}");
        run.Terminal.Evidence.Should().Contain("day_of_phase_before=0");
        run.Terminal.Evidence.Should().Contain("regrow_advanced=true");
    }


    [Fact]
    public void ABlockedNavigationNamesItsClearStepThroughTheRunner()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        for (int x = 0; x <= 10; x++)
        {
            harness.World.MakeWall(x, 3);
            harness.World.MakeWall(x, 5);
        }
        harness.World.MakeWall(0, 4);
        harness.World.MakeWall(10, 4);
        harness.World.PlaceResourceClump(5, 4, 148, 1, 1);
        harness.World.StandAt(2, 4);
        ExecutionManager manager = harness.Manager("move_to_tile");
        LocalExecutionReceipt receipt = manager.RequestLocalMove(
            "replay_clear_path",
            new Microsoft.Xna.Framework.Vector2(8f, 4f),
            harness.Deadline());
        receipt.State.Should().Be(ExecutionState.Accepted, receipt.Evidence);
        receipt.Evidence.Should().Contain("clear_step=rock@5,4");
        receipt.Evidence.Should().NotContain("blocker_target=no_clearing_action");
    }

    private static void RunInCutsceneMenu(IClickableMenu? box, Action<Event> action)
    {
        FieldInfo menuField = typeof(Game1).GetField("_activeClickableMenu", BindingFlags.NonPublic | BindingFlags.Static)!;
        object? menuBefore = menuField.GetValue(null);
        bool eventUpBefore = Game1.eventUp;
        bool dialogueUpBefore = Game1.dialogueUp;
        int timeOfDayBefore = Game1.timeOfDay;
        Game1? gameBefore = Game1.game1;
        GameLocation? locationBefore = gameBefore?.instanceGameLocation;
        ISoundsHelper? soundsBefore = Game1.sounds;
        Queue<string>? objectDialogueBefore = Game1.currentObjectDialogue;
        List<Response>? questionChoicesBefore = Game1.questionChoices;
        var runningEvent = (Event)FormatterServices.GetUninitializedObject(typeof(Event));
        runningEvent.currentCommand = EventCommandBeforeDialogue;
        var cutsceneLocation = new GameLocation();
        cutsceneLocation.currentEvent = runningEvent;
        Game1? game = gameBefore ?? (Game1)FormatterServices.GetUninitializedObject(typeof(Game1));
        try
        {
            Game1.game1 = game;
            game!.instanceGameLocation = cutsceneLocation;
            Game1.sounds = new SilentSoundsHelper();
            Game1.currentObjectDialogue ??= new Queue<string>();
            Game1.questionChoices ??= new List<Response>();
            menuField.SetValue(null, box);
            Game1.dialogueUp = false;
            Game1.eventUp = true;
            action(runningEvent);
        }
        finally
        {
            menuField.SetValue(null, menuBefore);
            Game1.eventUp = eventUpBefore;
            Game1.dialogueUp = dialogueUpBefore;
            Game1.timeOfDay = timeOfDayBefore;
            Game1.sounds = soundsBefore;
            Game1.currentObjectDialogue = objectDialogueBefore!;
            Game1.questionChoices = questionChoicesBefore!;
            if (gameBefore is null) Game1.game1 = null!;
            else
            {
                Game1.game1 = gameBefore;
                gameBefore.instanceGameLocation = locationBefore!;
            }
        }
    }

    private sealed class SilentSoundsHelper : SoundsHelper
    {
        public override bool PlayLocal(
            string cueName,
            GameLocation location,
            Microsoft.Xna.Framework.Vector2? position,
            int? pitch,
            SoundContext context,
            out ICue cue)
        {
            cue = null!;
            return false;
        }
    }
}
