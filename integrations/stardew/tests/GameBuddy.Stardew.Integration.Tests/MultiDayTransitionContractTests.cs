using System;
using System.Collections.Generic;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Sensory;
using Netcode;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class MultiDayTransitionContractTests
{
    private const string Token = "multiday_contract_token_0123456789";

    [Fact]
    public void TryEmitDayStarted_PublishesOncePerCalendarDayAcrossDayOneAndDayTwo()
    {
        List<string> sentFrames = new();
        (BridgeSession session, _) = CreateAuthenticatedSession(sentFrames);
        using var hooks = CreateHooks(() => session);

        hooks.TryEmitDayStarted(totalDays: 1, observedTick: 100, gameTime: "0600").Should().BeTrue();
        hooks.TryEmitDayStarted(totalDays: 1, observedTick: 120, gameTime: "0610").Should().BeFalse();
        hooks.TryEmitDayStarted(totalDays: 2, observedTick: 200, gameTime: "0600").Should().BeTrue();
        hooks.TryEmitDayStarted(totalDays: 2, observedTick: 220, gameTime: "0610").Should().BeFalse();

        sentFrames.Should().HaveCount(2);
        sentFrames[0].Should().Contain("\"kind\":\"day_started\"");
        sentFrames[0].Should().Contain("day_started_day_1");
        sentFrames[1].Should().Contain("\"kind\":\"day_started\"");
        sentFrames[1].Should().Contain("day_started_day_2");
    }

    [Fact]
    public void FormatDayStartedPayloadJson_IncludesOptionalSeasonFestivalAndBirthdayFields()
    {
        string plain = StardewSalientEventHooks.FormatDayStartedPayloadJson(4, null, 0, false, null);
        plain.Should().Be("{\"day\":4}");

        string rich = StardewSalientEventHooks.FormatDayStartedPayloadJson(29, "summer", 1, true, "Haley");
        rich.Should().Contain("\"day\":29");
        rich.Should().Contain("\"season\":\"summer\"");
        rich.Should().Contain("\"dayOfMonth\":1");
        rich.Should().Contain("\"festival\":true");
        rich.Should().Contain("\"birthdayNpc\":\"Haley\"");
    }

    [Fact]
    public void TryEmitCropFieldLedger_PublishesOncePerCalendarDayAcrossDayOneAndDayTwo()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        var lookup = HeadlessGameWorld.Static("_locationLookup").Get() as Dictionary<string, GameLocation>
            ?? new Dictionary<string, GameLocation>(StringComparer.OrdinalIgnoreCase);
        HeadlessGameWorld.Static("_locationLookup").Set(lookup);
        var farm = new Farm();
        farm.map = world.Farm.map;
        farm.IsFarm = true;
        farm.IsOutdoors = true;
        typeof(GameLocation).GetField("name", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(farm, new NetString("Farm"));
        lookup["Farm"] = farm;
        Game1.locations.Add(farm);
        try
        {
            List<string> sentFrames = new();
            (BridgeSession session, _) = CreateAuthenticatedSession(sentFrames);
            using var hooks = CreateHooks(() => session);

            hooks.TryEmitCropFieldLedger(totalDays: 1, observedTick: 100, gameTime: "0600").Should().BeFalse();
            hooks.TryEmitCropFieldLedger(totalDays: 2, observedTick: 200, gameTime: "0600").Should().BeTrue();
            hooks.TryEmitCropFieldLedger(totalDays: 2, observedTick: 220, gameTime: "0610").Should().BeFalse();
            hooks.TryEmitCropFieldLedger(totalDays: 3, observedTick: 300, gameTime: "0600").Should().BeTrue();
            hooks.TryEmitCropFieldLedger(totalDays: 3, observedTick: 320, gameTime: "0610").Should().BeFalse();

            sentFrames.Should().HaveCount(2);
            sentFrames[0].Should().Contain(StardewSalientEventHooks.CropFieldLedgerEventId(1));
            sentFrames[1].Should().Contain(StardewSalientEventHooks.CropFieldLedgerEventId(2));
        }
        finally
        {
            Game1.locations.Remove(farm);
            lookup.Remove("Farm");
        }
    }

    [Fact]
    public void OnUpdateTicked_BackfillsCropFieldLedgerWhenDayStartedWasSkippedOnClientCrossing()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        var lookup = HeadlessGameWorld.Static("_locationLookup").Get() as Dictionary<string, GameLocation>
            ?? new Dictionary<string, GameLocation>(StringComparer.OrdinalIgnoreCase);
        HeadlessGameWorld.Static("_locationLookup").Set(lookup);
        var farm = new Farm();
        farm.map = world.Farm.map;
        farm.IsFarm = true;
        farm.IsOutdoors = true;
        typeof(GameLocation).GetField("name", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(farm, new NetString("Farm"));
        lookup["Farm"] = farm;
        Game1.locations.Add(farm);
        try
        {
            List<string> sentFrames = new();
            (BridgeSession session, _) = CreateAuthenticatedSession(sentFrames);
            using var hooks = CreateHooks(() => session);

            // Simulate multiplayer client crossing where OnDayStarted never fires: OnUpdateTicked sees day 1 -> day 2.
            hooks.OnUpdateTicked(totalDays: 1, timeOfDay: 1800, observedTick: 100, gameTime: "1800");
            hooks.OnUpdateTicked(totalDays: 2, timeOfDay: 600, observedTick: 200, gameTime: "0600");

            sentFrames.Should().Contain(frame => frame.Contains("crop_field_ledger_day_1", StringComparison.Ordinal),
                "multiplayer client day crossings skip SMAPI DayStarted, so OnUpdateTicked must backfill crop_field_ledger alongside day_started");
            // While Game1.newDay is still in flight (`dayReady: false`), OnUpdateTicked must defer crop_field_ledger until the day settles.
            hooks.OnUpdateTicked(totalDays: 3, timeOfDay: 600, observedTick: 300, gameTime: "0600", dayReady: false);
            sentFrames.Should().NotContain(frame => frame.Contains("crop_field_ledger_day_2", StringComparison.Ordinal));
            hooks.OnUpdateTicked(totalDays: 3, timeOfDay: 600, observedTick: 305, gameTime: "0600", dayReady: true);
            sentFrames.Should().Contain(frame => frame.Contains("crop_field_ledger_day_2", StringComparison.Ordinal));
        }
        finally
        {
            Game1.locations.Remove(farm);
            lookup.Remove("Farm");
        }
    }

    [Fact]
    public void ExecutionManager_DayBoundaryLifecycleAndInvalidationWorkAcrossConsecutiveDays()
    {
        List<string> sentFrames = new();
        (_, ExecutionManager executions) = CreateAuthenticatedSession(sentFrames);

        long revBefore = executions.Revision;
        executions.ObserveDayAdvanceDayStarted();
        executions.SettleDayAdvanceBeforeLifecycleInvalidation();
        executions.InvalidateForLifecycle("day_started");

        executions.ObserveDayAdvanceDayStarted();
        executions.SettleDayAdvanceBeforeLifecycleInvalidation();
        executions.InvalidateForLifecycle("day_started");

        executions.Revision.Should().BeGreaterThanOrEqualTo(revBefore);
        executions.IsBodySettled.Should().BeTrue();
    }

    private static (BridgeSession Session, ExecutionManager Executions) CreateAuthenticatedSession(List<string> sentFrames)
    {
        FarmhandCapabilityPublication publication = FarmhandCapabilityPublication.Initial(
            new HashSet<string>(StringComparer.Ordinal) { "move_to_tile" });
        var scope = new BridgeScope("stardew", "save_01", "world_01", "player_01", "companion_01");
        var executions = new ExecutionManager(new DummyMonitor(), () => publication);
        var session = new BridgeSession(
            executions,
            new FarmhandActionRouter(),
            scope,
            Token,
            () => publication,
            () => "en-US");
        var hello = new BridgeEnvelope<BridgeHello>(
            BridgeProtocol.Version,
            "multiday_hello_01",
            "multiday_hello_01",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            scope,
            "hello",
            new BridgeHello(Token));
        session.TryAuthenticate(1, hello, out _, out string reason).Should().BeTrue(reason);
        session.SetOutboundSink((_, json) =>
        {
            sentFrames.Add(json);
            return true;
        });
        return (session, executions);
    }

    private static StardewSalientEventHooks CreateHooks(Func<BridgeSession?> sessionProvider)
    {
        IModEvents events = ModEventsStubProxy.Create();
        return new StardewSalientEventHooks(
            events,
            new SalientEventFilter(),
            sessionProvider,
            monitor: new DummyMonitor());
    }

    private class ModEventsStubProxy : DispatchProxy
    {
        private readonly IGameLoopEvents gameLoop = GameLoopEventsStubProxy.Create();

        internal static IModEvents Create() => DispatchProxy.Create<IModEvents, ModEventsStubProxy>();

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            targetMethod?.Name == "get_GameLoop" ? this.gameLoop : null;
    }

    private class GameLoopEventsStubProxy : DispatchProxy
    {
        internal static IGameLoopEvents Create() => DispatchProxy.Create<IGameLoopEvents, GameLoopEventsStubProxy>();

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) => null;
    }
}
