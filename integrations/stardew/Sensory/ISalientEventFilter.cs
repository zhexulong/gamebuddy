using System;
using System.Collections.Generic;

namespace GameBuddy.Stardew.Sensory;

/// <summary>
/// Deterministic sensory event filter and deduplicator for salient events.
/// Enforces that only frozen milestones and DayStarted emit, deduplicates within loaded scope,
/// and stays quiet between milestones.
/// </summary>
public interface ISalientEventFilter
{
    /// <summary>
    /// Checks if a DayStarted event is salient and has not yet been emitted for this day in the current loaded scope.
    /// Deduplication key format: day_started_day_&lt;TotalDays&gt;
    /// </summary>
    bool IsDayStartedSalient(int totalDays, out string deduplicationKey, string? scope = null);

    /// <summary>
    /// Checks if a TimeChanged event is salient - 0600, 1200, 1800, 2200 or 2400, and only while her day is still
    /// hers - and has not yet been emitted for this day and milestone in the current loaded scope.
    /// <paramref name="companionAsleep"/> is whether she has ENDED HER DAY (the engine's own `Farmer.timeWentToBed`,
    /// which it clears every morning); no state of the host player is an input.
    /// Deduplication key format: time_milestone_day_&lt;TotalDays&gt;_&lt;HHmm&gt;
    /// </summary>
    bool IsTimeMilestoneSalient(int totalDays, int timeOfDay, bool companionAsleep, out string deduplicationKey, out string formattedTime, string? scope = null);

    /// <summary>
    /// Checks if a critter the engine has just put into her own world is news, and has not yet been told for this species
    /// on this map today.
    /// Deduplication key format: noticed_critter_day_&lt;TotalDays&gt;_&lt;species&gt;_&lt;location&gt;
    /// </summary>
    bool IsNoticedCritterSalient(int totalDays, string species, string location, out string deduplicationKey, string? scope = null);

    /// <summary>
    /// Convenience alias for IsDayStartedSalient.
    /// </summary>
    bool TryFilterDayStarted(int totalDays, out string deduplicationKey, string? scope = null);

    /// <summary>
    /// Convenience alias for IsTimeMilestoneSalient.
    /// </summary>
    bool TryFilterTimeMilestone(int totalDays, int timeOfDay, bool companionAsleep, out string deduplicationKey, out string formattedTime, string? scope = null);

    /// <summary>
    /// Resets all recorded deduplication state (e.g. on world unload/reload).
    /// </summary>
    void Reset();
}

/// <summary>
/// Default thread-safe implementation of <see cref="ISalientEventFilter"/>.
/// </summary>
public sealed class SalientEventFilter : ISalientEventFilter
{
    /// <summary>
    /// The hours a person notices on their own: morning, noon, evening, ten, and midnight.
    ///
    /// <para>
    /// Midnight is here because the night does not end at 22:00. A companion who chose to stay up at ten heard NOTHING
    /// until the engine passed her out at 26:00 - 175 s of silence, run
    /// `.live-runs/game-ladder/2026-11-05T11-37-35-764Z-multiday_routine`, judged `companion_did_not_sleep` - so she was
    /// never given the fact that the night she was staying up in had moved on.
    /// </para>
    /// <para>
    /// 2600 is deliberately absent: the engine's own pass-out is published as `night_ended_pass_out` at exactly that
    /// threshold (`StardewSalientEventHooks.OnUpdateTicked`), so a milestone there would tell the same moment twice.
    /// </para>
    /// </summary>
    private static readonly HashSet<int> AllowedMilestones = new() { 600, 1200, 1800, 2200, 2400 };
    private readonly object syncLock = new();
    private readonly HashSet<(string Scope, string Key)> emittedEvents = new();

    public bool IsDayStartedSalient(int totalDays, out string deduplicationKey, string? scope = null)
    {
        if (totalDays < 0)
        {
            deduplicationKey = string.Empty;
            return false;
        }

        string key = $"day_started_day_{totalDays}";
        deduplicationKey = key;
        string resolvedScope = scope ?? string.Empty;

        lock (this.syncLock)
        {
            return this.emittedEvents.Add((resolvedScope, key));
        }
    }

    /// <summary>
    /// Whether this hour is a fact about the world the companion is actually in.
    ///
    /// <para>
    /// INVARIANT: a clock fact is emitted only while her day is still hers; having gone to bed is the reason to stay silent,
    /// not the hour. The hour alone cannot decide it - a companion who has already gone to bed must not be
    /// woken with news about a night she is not standing in, and one who is still up must hear that the night is
    /// advancing.
    /// </para>
    /// <para>
    /// `companionAsleep` is HER day having ended, never the host player's. In a shared save her sleeping does not cut
    /// the host's day, so the host lying down or still playing is not the question and must not silence her clock.
    /// </para>
    /// <para>
    /// It must be a fact the engine RESETS: `Farmer.timeWentToBed` is written by `GameLocation.startSleep` and cleared
    /// by `Farmer.dayupdate` at the start of each day. `Farmer.isInBed` was fed here once and is not that fact - the
    /// assembly sets it true when the sleep prompt is answered and never sets it false, so it stayed true from her
    /// first night on and silenced every milestone of an awake day (measured 2026-11-22, `round53`: ten game hours,
    /// `BRIDGE_FACT 0`).
    /// </para>
    /// </summary>
    public bool IsTimeMilestoneSalient(int totalDays, int timeOfDay, bool companionAsleep, out string deduplicationKey, out string formattedTime, string? scope = null)
    {
        if (totalDays < 0 || companionAsleep || !AllowedMilestones.Contains(timeOfDay))
        {
            deduplicationKey = string.Empty;
            formattedTime = string.Empty;
            return false;
        }

        formattedTime = timeOfDay.ToString("D4");
        string key = $"time_milestone_day_{totalDays}_{formattedTime}";
        deduplicationKey = key;
        string resolvedScope = scope ?? string.Empty;

        lock (this.syncLock)
        {
            return this.emittedEvents.Add((resolvedScope, key));
        }
    }

    /// <summary>
    /// AT MOST ONE PER GAME DAY, PER SPECIES, PER MAP.
    ///
    /// <para>
    /// `Object.cutWeed` puts a `Frog` into the cutting client's own `critters` on two percent of the weeds it clears
    /// (`Object.cs:1574-1577`), so a weeding afternoon is an unbounded supply of the same small event. The species and the
    /// map are part of the key because they are part of the news: a frog indoors is not the frog she saw in the yard, and a
    /// squirrel in that yard is another animal. A day key alone would silence the second and repeat the first.
    /// </para>
    /// <para>
    /// THE KEY IS THE WIRE'S OPAQUE ID while it is built (<see cref="OpaqueKeyPart"/>): `deduplicationKey` is validated by
    /// `isOpaqueId` on the Host, so a modded map called `Custom Farm.2` would otherwise have the whole world fact refused.
    /// </para>
    /// </summary>
    public bool IsNoticedCritterSalient(int totalDays, string species, string location, out string deduplicationKey, string? scope = null)
    {
        deduplicationKey = string.Empty;
        if (totalDays < 0 || string.IsNullOrEmpty(species) || string.IsNullOrEmpty(location)) return false;

        string key = $"noticed_critter_day_{totalDays}_{OpaqueKeyPart(species)}_{OpaqueKeyPart(location)}";
        deduplicationKey = key;
        string resolvedScope = scope ?? string.Empty;

        lock (this.syncLock)
        {
            return this.emittedEvents.Add((resolvedScope, key));
        }
    }

    /// <summary>
    /// One part of a key, spelled the only way the wire's opaque id can carry it: `A-Z a-z 0-9 _ -` and nothing else, with
    /// every other character replaced by the one separator the vocabulary already has.
    ///
    /// <para>
    /// AND CUT TO <see cref="OpaqueKeyPartMaximum"/>: a key the wire refuses is not a fact that loses a word, it is a whole
    /// world-fact frame refused (`isOpaqueId`, `host/src/protocol-target-facts.ts:2373` bounds it at 128 characters), so the
    /// two variable parts share what the fixed part leaves. Two modded map names agreeing in their first 48 characters would
    /// collide, and a collision can only ever SUPPRESS today's second fact - never invent one.
    /// </para>
    /// </summary>
    private static string OpaqueKeyPart(string value)
    {
        int length = Math.Min(value.Length, OpaqueKeyPartMaximum);
        System.Text.StringBuilder opaque = new(length);
        for (int index = 0; index < length; index += 1)
        {
            char character = value[index];
            opaque.Append(
                (character >= 'A' && character <= 'Z') || (character >= 'a' && character <= 'z')
                || (character >= '0' && character <= '9') || character is '_' or '-'
                    ? character
                    : '_');
        }

        return opaque.ToString();
    }

    /// <summary>Two of these plus `noticed_critter_day_` and a day sit inside the wire's 128-character opaque id.</summary>
    private const int OpaqueKeyPartMaximum = 48;

    public bool TryFilterDayStarted(int totalDays, out string deduplicationKey, string? scope = null)
        => this.IsDayStartedSalient(totalDays, out deduplicationKey, scope);

    public bool TryFilterTimeMilestone(int totalDays, int timeOfDay, bool companionAsleep, out string deduplicationKey, out string formattedTime, string? scope = null)
        => this.IsTimeMilestoneSalient(totalDays, timeOfDay, companionAsleep, out deduplicationKey, out formattedTime, scope);

    public void Reset()
    {
        lock (this.syncLock)
        {
            this.emittedEvents.Clear();
        }
    }
}
