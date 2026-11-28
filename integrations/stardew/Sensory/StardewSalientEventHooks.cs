using System;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewValley;

namespace GameBuddy.Stardew.Sensory;

/// <summary>
/// Subscribes to native SMAPI game loop events (DayStarted, TimeChanged) on the game thread,
/// checks salience via <see cref="ISalientEventFilter"/>, constructs typed <see cref="BridgeWorldFact"/> records,
/// and emits them via <see cref="BridgeSession.TryCreateWorldFactEvent"/>.
/// </summary>
internal sealed class StardewSalientEventHooks : IDisposable
{
    private readonly IModEvents events;
    private readonly ISalientEventFilter filter;
    private readonly Func<BridgeSession?> sessionProvider;
    private readonly Func<BridgeScope?>? scopeProvider;
    private readonly IMonitor? monitor;

    internal StardewSalientEventHooks(
        IModEvents events,
        ISalientEventFilter filter,
        Func<BridgeSession?> sessionProvider,
        Func<BridgeScope?>? scopeProvider = null,
        IMonitor? monitor = null)
    {
        this.events = events ?? throw new ArgumentNullException(nameof(events));
        this.filter = filter ?? throw new ArgumentNullException(nameof(filter));
        this.sessionProvider = sessionProvider ?? throw new ArgumentNullException(nameof(sessionProvider));
        this.scopeProvider = scopeProvider;
        this.monitor = monitor;

        this.events.GameLoop.DayStarted += this.OnDayStarted;
        this.events.GameLoop.TimeChanged += this.OnTimeChanged;
    }

    /// <summary>
    /// True once this pass-out has been published, so the fact fires once per night rather than once per tick.
    ///
    /// <para>
    /// The engine's pass-out is not an event: `Farmers.cs:3408` checks `timeOfDay >= 2600` and calls
    /// `Game1.PassOutNewDay()`, and `NewDay` resets `player.passedOut = false` (`Game1.cs:7880`) BEFORE `DayStarted` runs.
    /// So reading `passedOut` in the day-started hook always sees false, and a night the engine took was indistinguishable
    /// from a night the companion slept - measured 2026-10-31 (`round17`): two nights crossed, neither recorded, and the
    /// harness certified the run while the second was a 02:00 pass-out.
    /// </para>
    /// </summary>
    private bool passOutPublished;
    private int lastEmittedTotalDays;

    /// <summary>
    /// Publishes `night_ended_pass_out` when the clock reaches the engine's pass-out threshold, and backfills
    /// `day_started` once per calendar day if the session was not attached yet on SMAPI's DayStarted (or skipped on a client crossing).
    /// </summary>
    public void OnUpdateTicked(int totalDays, int timeOfDay, long observedTick, string gameTime)
    {
        if (totalDays > 0 && totalDays != this.lastEmittedTotalDays && this.sessionProvider() is not null)
        {
            this.lastEmittedTotalDays = totalDays;
            this.TryEmitDayStarted(totalDays, observedTick, gameTime);
        }
        if (timeOfDay < PassOutThreshold) {
            this.passOutPublished = false;
            return;
        }
        if (this.passOutPublished)
            return;
        this.passOutPublished = true;
        this.TryEmitNightEndedPassOut(totalDays, observedTick, gameTime);
    }

    /// <summary>The engine's own pass-out threshold (`Farmer.cs:3408`: `timeOfDay >= 2600`).</summary>
    public const int PassOutThreshold = 2600;

    /// <summary>Publishes the one fact that says how this night ended. Returns false when there is no session to publish to.</summary>
    public bool TryEmitNightEndedPassOut(int totalDays, long observedTick, string gameTime)
    {
        BridgeSession? session = this.sessionProvider();
        if (session is null)
        {
            this.monitor?.Log("GameBuddy salient event NightEndedPassOut skipped: bridge session unavailable.", LogLevel.Trace);
            return false;
        }

        string? scopeId = this.scopeProvider?.Invoke()?.SaveId ?? session.Scope?.SaveId;
        string eventId = $"night_ended_pass_out_day_{totalDays}";
        // The day the pass-out ENDED, not the new one: the actor collapsed on `totalDays` and wakes on `totalDays + 1`.
        string payloadJson = $"{{\"day\":{totalDays},\"timeOfDay\":{timeOfDayForPayload(gameTime)}}}";

        var fact = new BridgeWorldFact(
            eventId,
            eventId,
            "night_ended_pass_out",
            observedTick,
            gameTime,
            session.CurrentRevision,
            payloadJson,
            eventId);

        if (!session.TryCreateWorldFactEvent(fact))
        {
            this.monitor?.Log($"GameBuddy salient event NightEndedPassOut delivery unavailable: eventId={eventId}.", LogLevel.Trace);
            return false;
        }

        return true;
    }

    private static int timeOfDayForPayload(string gameTime) =>
        int.TryParse(gameTime, out int parsed) ? parsed : 0;

    public void OnDayStarted(object? sender, DayStartedEventArgs e)
    {
        int totalDays = Game1.Date?.TotalDays ?? 1;
        long observedTick = Game1.ticks;
        string gameTime = (Game1.timeOfDay >= 0 ? Game1.timeOfDay : 600).ToString("D4");
        this.TryEmitDayStarted(totalDays, observedTick, gameTime);
    }

    public void OnTimeChanged(object? sender, TimeChangedEventArgs e)
    {
        int totalDays = Game1.Date?.TotalDays ?? 1;
        long observedTick = Game1.ticks;
        this.TryEmitTimeMilestone(totalDays, e.NewTime, observedTick, CompanionAsleep());
    }

    /// <summary>
    /// Whether the companion has ENDED HER DAY - the only reason an hour stops being news to her.
    ///
    /// <para>
    /// `Game1.player` is this client's own farmer, and these hooks publish only on the configured AI Farmhand's screen
    /// (`ModEntry.IsConfiguredAiScreen` refuses every screen whose `Game1.player.UniqueMultiplayerID` is not the
    /// configured farmhand), so the farmer read here is her. The host player is a DIFFERENT `Farmer`, reached through
    /// `Game1.MasterPlayer` or `Game1.otherFarmers`, and its bedtime answers a question nobody asked: in a shared save
    /// her going to bed leaves the host playing and the day unadvanced, so the host lying down or staying up says
    /// nothing about whether she is awake.
    /// </para>
    /// <para>
    /// `Farmer.timeWentToBed` is the engine's own record of WHEN she went to bed, and it is day-scoped at both ends:
    /// `GameLocation.startSleep` stores `Game1.timeOfDay` in it (`GameLocation.cs:11178`), and `Farmer.dayupdate`
    /// writes 0 into it at the start of the next day (`Farmer.cs:3574`) - read out of the shipped assembly, where
    /// `Farmer.dayupdate` contains `ldfld timeWentToBed; ldc.i4.0; callvirt NetInt.set_Value`. A fact the engine clears
    /// for her every morning is the only kind this gate may read.
    /// </para>
    /// <para>
    /// `Farmer.isInBed` is NOT that fact, although it reads like it. It is set true when the sleep prompt is answered
    /// (`GameLocation.answerDialogueAction`) and NOTHING in the assembly sets it back to false - not `startSleep`, not
    /// `Farmer.dayupdate`, not `Game1.NewDay`, all of which only read it - so after her first night it stays true for
    /// the rest of the process. Gating on it silenced an entire awake day: measured 2026-11-22 (`round53`), clock
    /// 06:10 -> 16:20 (610 game minutes, the 12:00 milestone crossed), `BRIDGE_FACT 0`, `time_milestone 0`, while she
    /// stood in the farmhouse and the Mod's own tick counter advanced (2,310 -> 19,630 in `round52`).
    /// </para>
    /// </summary>
    internal static bool CompanionAsleep() => Game1.player.timeWentToBed.Value != 0;

    public bool TryEmitDayStarted(int totalDays, long observedTick, string gameTime = "0600")
    {
        BridgeSession? session = this.sessionProvider();
        if (session is null)
        {
            this.monitor?.Log("GameBuddy salient event DayStarted skipped: bridge session unavailable.", LogLevel.Trace);
            return false;
        }

        string? scopeId = this.scopeProvider?.Invoke()?.SaveId ?? session.Scope?.SaveId;
        if (!this.filter.IsDayStartedSalient(totalDays, out string eventId, scopeId))
            return false;

        string payloadJson = $"{{\"day\":{totalDays}}}";
        int revision = session.CurrentRevision;

        var fact = new BridgeWorldFact(
            eventId,
            eventId,
            "day_started",
            observedTick,
            gameTime,
            revision,
            payloadJson,
            eventId);

        if (!session.TryCreateWorldFactEvent(fact))
        {
            this.monitor?.Log($"GameBuddy salient event delivery unavailable: eventId={eventId}.", LogLevel.Trace);
            return false;
        }

        return true;
    }

    public bool TryEmitTimeMilestone(int totalDays, int timeOfDay, long observedTick, bool companionAsleep)
    {
        BridgeSession? session = this.sessionProvider();
        if (session is null)
        {
            this.monitor?.Log("GameBuddy salient event TimeMilestone skipped: bridge session unavailable.", LogLevel.Trace);
            return false;
        }

        string? scopeId = this.scopeProvider?.Invoke()?.SaveId ?? session.Scope?.SaveId;
        if (!this.filter.IsTimeMilestoneSalient(totalDays, timeOfDay, companionAsleep, out string eventId, out string formattedTime, scopeId))
            return false;

        string payloadJson = $"{{\"milestone\":\"{formattedTime}\"}}";
        int revision = session.CurrentRevision;

        var fact = new BridgeWorldFact(
            eventId,
            eventId,
            "time_milestone",
            observedTick,
            formattedTime,
            revision,
            payloadJson,
            eventId);

        if (!session.TryCreateWorldFactEvent(fact))
        {
            this.monitor?.Log($"GameBuddy salient event delivery unavailable: eventId={eventId}.", LogLevel.Trace);
            return false;
        }

        return true;
    }

    public void Dispose()
    {
        this.events.GameLoop.DayStarted -= this.OnDayStarted;
        this.events.GameLoop.TimeChanged -= this.OnTimeChanged;
    }
}
