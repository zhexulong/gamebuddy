using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using FluentAssertions;
using FsCheck;
using FsCheck.Xunit;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Sensory;
using StardewModdingAPI;
using StardewModdingAPI.Events;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE DAY BOUNDARY IS CROSSED ONCE PER DAY, ON THE READING THAT CROSSED IT.
///
/// <para>
/// <see cref="StardewSalientEventHooks.OnUpdateTicked"/> is the clocked machine: it is handed the moment somebody else
/// owns (<c>totalDays</c>, <c>timeOfDay</c>, <c>observedTick</c>) and decides which facts that moment produced — the day
/// boundary itself, and the engine's own 26:00 pass-out edge. Three separate guards stand between the machine and a
/// duplicate fact (the hook's <c>lastEmittedTotalDays</c>, <see cref="SalientEventFilter"/>'s per-scope key, and
/// <c>passOutPublished</c> per night), and the defect each exists for is the same one: a boundary that re-announces
/// itself teaches the companion that an hour she is standing in happened twice.
/// </para>
///
/// <para>
/// THE PROPERTY IS THE MODEL OF THAT MACHINE against the real hook, the real filter and the real authenticated
/// <see cref="BridgeSession"/>: over any non-decreasing sequence of ticks, each calendar day is announced exactly once —
/// on the tick that first read it — and each night's pass-out exactly once, however many ticks the night spends above the
/// threshold. The clock itself is asserted too: the frame's <c>observedTick</c> is the reading that produced it and the
/// readings never go backwards, so a boundary attributed to a later tick is a fact this test refuses.
/// </para>
/// </summary>
public sealed class DayBoundaryClockModelPropertyTests
{
    private const string Token = "day_boundary_clock_token_0123456789";

    /// <summary>Ticks one generated run reads: enough that every day is seen more than once.</summary>
    private const int Operations = 40;

    /// <summary>Where in the day a tick can be read, plus the engine's own pass-out threshold.</summary>
    private static readonly int[] ClockReadings = { 600, 1200, 1800, 2200, 2400, StardewSalientEventHooks.PassOutThreshold };

    [Property(MaxTest = 50)]
    public Property OnUpdateTicked_AnnouncesEachDayBoundaryOnce_OnTheTickThatCrossedIt(
        int[] dayIncrements,
        int[] clockChoices,
        int[] tickJitter)
    {
        var emitted = new List<EmittedFact>();
        using var hooks = CreateHooks(emitted);
        var model = new ClockModel();

        int totalDays = 0;
        long tick = 0;
        for (int step = 0; step < Operations; step++)
        {
            // THE CLOCK THE MACHINE IS HANDED: a day never goes backwards, and the tick reading strictly advances.
            totalDays += Math.Abs(At(dayIncrements, step, 0)) % 2;
            int timeOfDay = ClockReadings[Math.Abs(At(clockChoices, step, 0)) % ClockReadings.Length];
            tick += 1 + (Math.Abs(At(tickJitter, step, 0)) % 7);
            string gameTime = timeOfDay.ToString("D4", CultureInfo.InvariantCulture);

            model.Tick(totalDays, timeOfDay, tick);
            hooks.OnUpdateTicked(totalDays, timeOfDay, tick, gameTime);

            if (model.Emitted.Count != emitted.Count)
            {
                return false.ToProperty().Label(
                    $"op {step} (day {totalDays}, clock {gameTime}, tick {tick}) — the model emitted "
                    + $"[{Describe(model.Emitted)}] and the hook emitted [{Describe(emitted)}]");
            }

            string drift = model.FirstDrift(emitted);
            if (drift.Length > 0)
            {
                return false.ToProperty().Label($"op {step} (day {totalDays}, clock {gameTime}, tick {tick}) — {drift}");
            }
        }

        // THE RUN ITSELF IS A READING: a sequence that never left day 0 announced no boundary, and this says so rather
        // than counting it as a pass.
        return (totalDays == 0 || model.Emitted.Count > 0).ToProperty()
            .Label("a run that reached a real day announced no boundary at all");
    }

    /// <summary>One fact the machine published, as the wire carried it.</summary>
    /// <param name="TimeOfDay">The clock the payload states, or -1 when the fact carries no hour (<c>day_started</c>).</param>
    private sealed record EmittedFact(string Kind, string EventId, long ObservedTick, int Day, int TimeOfDay);

    /// <summary>
    /// The model of <see cref="StardewSalientEventHooks.OnUpdateTicked"/>, rule for rule: the day boundary fires on the
    /// first tick of a new positive day, and the pass-out edge fires on the first tick at or above the threshold after a
    /// tick below it.
    /// </summary>
    private sealed class ClockModel
    {
        private readonly List<EmittedFact> emitted = new();
        private readonly HashSet<int> announcedDays = new();
        private int lastEmittedDay;
        private bool passOutPublished;

        internal IReadOnlyList<EmittedFact> Emitted => this.emitted;

        internal void Tick(int totalDays, int timeOfDay, long tick)
        {
            if (totalDays > 0 && totalDays != this.lastEmittedDay)
            {
                this.lastEmittedDay = totalDays;
                if (this.announcedDays.Add(totalDays))
                {
                    this.emitted.Add(new EmittedFact("day_started", $"day_started_day_{totalDays}", tick, totalDays, TimeOfDay: -1));
                }
            }

            if (timeOfDay < StardewSalientEventHooks.PassOutThreshold)
            {
                this.passOutPublished = false;
                return;
            }

            if (this.passOutPublished) return;
            this.passOutPublished = true;
            this.emitted.Add(new EmittedFact("night_ended_pass_out", $"night_ended_pass_out_day_{totalDays}", tick, totalDays, timeOfDay));
        }

        /// <summary>The first way the published frames disagree with this model, or an empty string when they agree.</summary>
        internal string FirstDrift(IReadOnlyList<EmittedFact> published)
        {
            for (int index = 0; index < Math.Min(published.Count, this.emitted.Count); index++)
            {
                EmittedFact expected = this.emitted[index];
                EmittedFact actual = published[index];
                if (!string.Equals(expected.Kind, actual.Kind, StringComparison.Ordinal))
                {
                    return $"frame {index} is `{actual.Kind}` where the model's is `{expected.Kind}`";
                }

                if (!string.Equals(expected.EventId, actual.EventId, StringComparison.Ordinal))
                {
                    return $"frame {index} carries event `{actual.EventId}` where the model's is `{expected.EventId}`";
                }

                if (expected.ObservedTick != actual.ObservedTick)
                {
                    return $"`{actual.EventId}` was observed at tick {actual.ObservedTick} where the crossing was at {expected.ObservedTick}";
                }

                if (expected.Day != actual.Day || expected.TimeOfDay != actual.TimeOfDay)
                {
                    return $"`{actual.EventId}` carries day={actual.Day}/clock={actual.TimeOfDay} where the model's crossing carried day={expected.Day}/clock={expected.TimeOfDay}";
                }

                if (index > 0 && published[index - 1].ObservedTick > actual.ObservedTick)
                {
                    return $"`{actual.EventId}` was observed at tick {actual.ObservedTick} after frame {index - 1} was observed at {published[index - 1].ObservedTick}";
                }
            }

            return string.Empty;
        }
    }

    /// <summary>One generated sequence element, or the fallback when the generator produced no values at all.</summary>
    private static int At(int[] values, int index, int fallback) => values.Length == 0 ? fallback : values[index % values.Length];

    private static string Describe(IReadOnlyList<EmittedFact> facts) =>
        string.Join(" · ", facts.Select(fact => $"{fact.EventId}@{fact.ObservedTick}"));

    /// <summary>
    /// The real hook over the real filter and a real authenticated session, whose outbound sink is the wire: every frame
    /// counted here was serialized by the product's own encoder.
    /// </summary>
    private static StardewSalientEventHooks CreateHooks(List<EmittedFact> emitted)
    {
        FarmhandCapabilityPublication publication = FarmhandCapabilityPublication.Initial(
            new HashSet<string>(StringComparer.Ordinal) { "move_to_tile" });
        var scope = new BridgeScope("stardew", "save_day_clock", "world_day_clock", "player_day_clock", "companion_day_clock");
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
            "day_clock_hello",
            "day_clock_hello",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            scope,
            "hello",
            new BridgeHello(Token));
        session.TryAuthenticate(1, hello, out _, out string reason).Should().BeTrue(reason);
        session.SetOutboundSink((_, json) =>
        {
            emitted.Add(ReadFact(json));
            return true;
        });

        return new StardewSalientEventHooks(
            ModEventsStub.Create(),
            new SalientEventFilter(),
            () => session,
            monitor: new DummyMonitor());
    }

    /// <summary>
    /// One world-fact frame, read as the facts this test is about: the kind, the event id, the tick the fact was observed
    /// at, and the day the payload names — the number a re-announced boundary would get wrong.
    /// </summary>
    private static EmittedFact ReadFact(string json)
    {
        using JsonDocument document = JsonDocument.Parse(json);
        JsonElement payload = document.RootElement.GetProperty("payload");
        string kind = payload.GetProperty("kind").GetString()!;
        string eventId = payload.GetProperty("eventId").GetString()!;
        long observedTick = payload.GetProperty("observedTick").GetInt64();
        using JsonDocument inner = JsonDocument.Parse(payload.GetProperty("payloadJson").GetString()!);
        return new EmittedFact(
            kind,
            eventId,
            observedTick,
            inner.RootElement.GetProperty("day").GetInt32(),
            inner.RootElement.TryGetProperty("timeOfDay", out JsonElement timeOfDay) ? timeOfDay.GetInt32() : -1);
    }

    /// <summary>
    /// The SMAPI event surface the hook subscribes to. The game loop is a boundary this suite does not own, so the proxy
    /// answers with a second proxy whose subscriptions are no-ops: the hook is driven by <c>OnUpdateTicked</c> here.
    /// </summary>
    private class ModEventsStub : DispatchProxy
    {
        private readonly IGameLoopEvents gameLoop = GameLoopEventsStub.Create();

        internal static IModEvents Create() => DispatchProxy.Create<IModEvents, ModEventsStub>();

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            targetMethod?.Name == "get_GameLoop" ? this.gameLoop : null;
    }

    private class GameLoopEventsStub : DispatchProxy
    {
        internal static IGameLoopEvents Create() => DispatchProxy.Create<IGameLoopEvents, GameLoopEventsStub>();

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) => null;
    }
}
