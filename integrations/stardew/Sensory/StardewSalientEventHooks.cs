using System;
using System.Collections.Generic;
using System.Text.Json;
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
        this.noticedCritters = new NoticedCritters(filter);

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
    private int lastEmittedCropLedgerTotalDays;

    /// <summary>The field's own account of the night, read as the day passes and published when the next one starts.</summary>
    private readonly CropFieldLedger cropFieldLedger = new();

    /// <summary>The critter channel: one fact per game day per species and map, and none at all for today's second frog.</summary>
    private readonly NoticedCritters noticedCritters;
    private readonly PartnerPresenceObserver partnerPresenceObserver = new();

    /// <summary>
    /// Publishes `night_ended_pass_out` when the clock reaches the engine's pass-out threshold, and backfills
    /// `day_started` and `crop_field_ledger` once per calendar day if the session was not attached yet on SMAPI's DayStarted (or skipped on a client crossing).
    /// </summary>
    public void OnUpdateTicked(int totalDays, int timeOfDay, long observedTick, string gameTime, bool? dayReady = null)
    {
        bool settled = dayReady ?? (!Game1.newDay && !(Game1.newDaySync?.hasInstance() ?? false));
        this.partnerPresenceObserver.Advance(observedTick, timeOfDay, this.sessionProvider(), this.monitor);
        if (totalDays > 0 && totalDays != this.lastEmittedTotalDays && this.sessionProvider() is not null)
        {
            this.lastEmittedTotalDays = totalDays;
            this.TryEmitDayStarted(totalDays, observedTick, gameTime);
        }
        if (settled && totalDays > 0 && totalDays != this.lastEmittedCropLedgerTotalDays && this.sessionProvider() is not null)
        {
            this.lastEmittedCropLedgerTotalDays = totalDays;
            this.TryEmitCropFieldLedger(totalDays, observedTick, gameTime);
            this.ObserveCropField(totalDays);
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
        this.TryEmitCropFieldLedger(totalDays, observedTick, gameTime);
    }

    public void OnTimeChanged(object? sender, TimeChangedEventArgs e)
    {
        int totalDays = Game1.Date?.TotalDays ?? 1;
        long observedTick = Game1.ticks;
        // THE LAST READING BEFORE THE NIGHT IS THE FIELD THE NIGHT STARTS FROM, so the census is taken while the day
        // passes rather than reconstructed at dawn: crops sown after the last reading would otherwise be invisible to the
        // account, and the day that sowed them is exactly the day whose shortfall matters.
        this.ObserveCropField(totalDays);
        this.TryEmitTimeMilestone(totalDays, e.NewTime, observedTick, CompanionAsleep());
    }

    /// <summary>The wire kind of the field's account: ONE per day, keyed on the day it belongs to.</summary>
    internal const string CropFieldLedgerKind = "crop_field_ledger";

    /// <summary>The event id carries the day the account belongs to, so a replay of the same day start is the same fact.</summary>
    internal static string CropFieldLedgerEventId(int endedDay) => $"crop_field_ledger_day_{endedDay}";

    /// <summary>
    /// Publishes the night's account of the field: how many crops it took, how many of those the engine's own crow is
    /// standing on, and how many it cannot name.
    ///
    /// <para>
    /// OWNER APPROVAL, recorded here because this is the fact's own declaration: approved 2026-12-06 for
    /// `design/tasks/active/stardew-engine-projection-and-field-coherence-plan.md` Task 3, one per-day deduplicated fact,
    /// no snapshot key, no `Critters` layer, nothing over `SendMessage`. The snapshot is a CLOSED key set on the Host
    /// (`SNAPSHOT_KEYS` + `hasOnlyKeys`, `host/src/protocol.ts:4879`), so a new reading of the world that no Host member
    /// knows belongs on this channel or not at all - and a bounded per-day fact is what the day it describes needs.
    /// </para>
    ///
    /// <para>
    /// NOTHING IS READ FROM HER ACTIONS HERE. The numbers are the location's own tile counts (<see cref="CropFieldLedger"/>),
    /// never a count of what she did, which is the Host's half of the comparison and stays there.
    /// </para>
    /// </summary>
    internal bool TryEmitCropFieldLedger(int totalDays, long observedTick, string gameTime)
    {
        BridgeSession? session = this.sessionProvider();
        if (session is null)
        {
            this.monitor?.Log("GameBuddy salient event CropFieldLedger skipped: bridge session unavailable.", LogLevel.Trace);
            return false;
        }

        if (Game1.getFarm() is not { } farm)
        {
            this.monitor?.Log("GameBuddy salient event CropFieldLedger skipped: the farm is not loaded.", LogLevel.Trace);
            return false;
        }

        // ONE ACCOUNT PER DAY: the ledger answers null for a day whose night it already accounted for, so a second day
        // start (a reconnect, a repeated hook) cannot publish the same loss twice.
        if (this.cropFieldLedger.Reckon(farm, totalDays) is not { } reckoning) return false;
        string eventId = CropFieldLedgerEventId(reckoning.Day);
        var fact = new BridgeWorldFact(
            eventId,
            eventId,
            CropFieldLedgerKind,
            observedTick,
            gameTime,
            session.CurrentRevision,
            reckoning.PayloadJson,
            eventId);

        if (!session.TryCreateWorldFactEvent(fact))
        {
            this.monitor?.Log($"GameBuddy salient event CropFieldLedger delivery unavailable: eventId={eventId}.", LogLevel.Trace);
            return false;
        }

        this.monitor?.Log(
            $"GameBuddy salient event CropFieldLedger emitted: eventId={eventId};day={reckoning.Day};before={reckoning.CensusBefore?.ToString() ?? "none"};after={reckoning.CensusAfter};lost={reckoning.Lost?.ToString() ?? "none"};crow={reckoning.LostToCrow?.ToString() ?? "none"}.",
            LogLevel.Info);
        return true;
    }

    private void ObserveCropField(int totalDays)
    {
        if (Game1.getFarm() is { } farm) this.cropFieldLedger.Observe(farm, totalDays);
    }

    /// <summary>
    /// A critter the engine has just put into the world (<see cref="CritterArrivalProbe"/> postfixes the frog spawner), read
    /// on the game thread so the day, the clock and where she is standing are the world it happened in.
    ///
    /// <para>
    /// OWNER APPROVAL, recorded here because this is the fact's own declaration: approved 2026-12-07 for
    /// `design/tasks/active/stardew-engine-projection-and-field-coherence-plan.md` Task 3 (Unit 5), one per-day deduplicated
    /// `noticed_critter` fact, no snapshot key, no `Critters` layer, nothing over `SendMessage`.
    /// </para>
    ///
    /// <para>
    /// THREE THINGS ARE DECIDED, in this order, and each is a refusal that is NOT a zero: the critter has to be in the
    /// location she is standing in (a frog in somebody else's farmhouse is not something she saw), it has to be within the
    /// radius her own observation publishes (an animal on the far side of the map is not visible from here), and today must
    /// not already have told her about this species on this map (<see cref="ISalientEventFilter.IsNoticedCritterSalient"/>).
    /// Only then does one fact leave, over the authenticated bridge - never over the Mod-to-Mod game-world channel.
    /// </para>
    /// </summary>
    public bool OnCritterArrived(GameLocation location, int tileX, int tileY, string species, string disturbedBy)
    {
        if (Game1.player is null || Game1.Date is null) return false;
        if (NoticedCritters.Noticed(
                Game1.player, location, tileX, tileY, species, disturbedBy, (int)Game1.Date.TotalDays) is not { } critter)
            return false;

        BridgeSession? session = this.sessionProvider();
        if (session is null)
        {
            this.monitor?.Log("GameBuddy salient event NoticedCritter skipped: bridge session unavailable.", LogLevel.Trace);
            return false;
        }

        int timeOfDay = Game1.timeOfDay >= 0 ? Game1.timeOfDay : 600;
        string? scopeId = this.scopeProvider?.Invoke()?.SaveId ?? session.Scope?.SaveId;
        return this.noticedCritters.TryPublish(session, critter, Game1.ticks, timeOfDay.ToString("D4"), scopeId);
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

        string payloadJson = BuildDayStartedPayloadJson(totalDays);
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

    internal static string FormatDayStartedPayloadJson(
        int totalDays,
        string? season,
        int dayOfMonth,
        bool festival,
        string? birthdayNpc)
    {
        var payload = new Dictionary<string, object>(StringComparer.Ordinal) { ["day"] = totalDays };
        if (!string.IsNullOrWhiteSpace(season)) payload["season"] = season.Trim();
        if (dayOfMonth >= 1 && dayOfMonth <= 28) payload["dayOfMonth"] = dayOfMonth;
        if (festival) payload["festival"] = true;
        if (!string.IsNullOrWhiteSpace(birthdayNpc)) payload["birthdayNpc"] = birthdayNpc.Trim();
        return JsonSerializer.Serialize(payload);
    }

    internal static string BuildDayStartedPayloadJson(int totalDays)
    {
        string? season = null;
        int dayOfMonth = 0;
        bool festival = false;
        string? birthdayNpc = null;
        try
        {
            season = Game1.currentSeason;
            dayOfMonth = Game1.dayOfMonth;
            if (!string.IsNullOrWhiteSpace(season) && dayOfMonth >= 1 && dayOfMonth <= 28 && Game1.content is not null)
                festival = Game1.content.DoesAssetExist<Dictionary<string, string>>($"Data/Festivals/{season}{dayOfMonth}");
            birthdayNpc = Utility.getTodaysBirthdayNPC()?.displayName ?? Utility.getTodaysBirthdayNPC()?.Name;
        }
        catch
        {
            // Headless unit test harnesses without full Game1 content remain cleanly structured.
        }
        return FormatDayStartedPayloadJson(totalDays, season, dayOfMonth, festival, birthdayNpc);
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
