using StardewModdingAPI;
using StardewValley;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

/// <summary>
/// The Mod's tick-side ownership of the Host player's script channel: one handle, armed at most once per process, one
/// frame of the channel per tick, and no frame while the cross-day lifecycle owns the body - both drive the same actor,
/// and one actor cannot be walked to a bed and to a crop in the same tick.
///
/// <para>
/// THE ARMED FLAG IS THE WHOLE OF IT. A finished channel is dropped, and a FRESH one reads the document from its first
/// step, so re-arming onto a document this process has already performed would walk, wave and speak every step a second
/// time. Arming also waits for the fixture's own world and LAN server, because the script itself may not exist yet: the
/// harness writes it after the world is live.
/// </para>
/// </summary>
internal sealed class HostPlayerScriptPump
{
    private HostPlayerScriptChannel? channel;
    private bool armed;
    // ONE LINE, ONCE, WHEN THE CHANNEL DOES NOT ARM. Three conditions decide it (the server, the master game, the config), and
    // without this reading a run reports nothing at all: `multiplayer-loop-56b0e9a9` wrote a 13-step document and not one
    // record, with the host log silent from the save menu onward, so the arm decision was the only fact nobody published.
    private bool reportedWhyNotArmed;
    private bool reportedSuspend;
    private int pumpCalls;

    /// <summary>Slow enough to be free, fast enough that a four-minute run holds a reading.</summary>
    private const int StateIntervalFrames = 60;

    /// <summary>Written one call at a time, so the tick at which the pump stops is a reading rather than an inference.</summary>
    private const int EarlyCallWrites = 500;

    /// <summary>
    /// Whether the PUMP is running at all, beside the document: its own call count and the three facts its guard reads. The
    /// channel has its own file; when both exist, a frozen pair names the pump as the owner and a live pump beside a frozen channel
    /// names the guard.
    /// </summary>
    internal static void PublishPumpState(
        HostPlayerScriptConfig? config,
        int calls,
        long tick,
        bool armed,
        bool channelPresent,
        bool lifecyclePresent,
        IMonitor monitor)
    {
        string path = ArmDecisionPath(config);
        if (path.Length == 0)
            return;
        try
        {
            File.WriteAllText(
                Path.Combine(Path.GetDirectoryName(path) ?? string.Empty, "host-player-script-pump." + Environment.ProcessId + ".json"),
                $"{{\n  \"schema\": \"gamebuddy-host-player-script-pump/v1\",\n  \"calls\": {calls},\n  \"tick\": {tick},\n  \"armed\": {(armed ? "true" : "false")},\n  \"channelPresent\": {(channelPresent ? "true" : "false")},\n  \"lifecyclePresent\": {(lifecyclePresent ? "true" : "false")},\n  \"paused\": {(Game1.paused ? "true" : "false")},\n  \"menu\": {(Game1.activeClickableMenu is null ? "null" : System.Text.Json.JsonSerializer.Serialize(Game1.activeClickableMenu.GetType().Name))}\n}}\n");
        }
        catch (Exception error)
        {
            monitor.Log($"GameBuddy HostPlayerScript could not publish its pump state: {error.GetType().Name}.", LogLevel.Trace);
        }
    }
    private int settlementMenuStandingFrames;
    private ShippingMenu? committedSettlementMenu;

    /// <summary>One tick: arm on the first tick the server is up, then pump unless a lifecycle owns the body.</summary>
    internal void Update(
        IMonitor monitor,
        HostPlayerScriptConfig? config,
        bool hostAutomationServerStarted,
        SleepAndAdvanceDayLifecycle? crossDayLifecycle,
        long tick)
    {
        // THE PUMP'S OWN CALL COUNT GOES TO A FILE, because the channel's state froze at `frames: 61` in `multiplayer-loop-5dd9c1ee`
        // WITH the starvation fix deployed: either the pump stopped being called or the channel stopped advancing, and those are
        // different owners. One counter separates them without another guessed reading.
        // EVERY CALL EARLY, THEN SPARSELY. `multiplayer-loop-8384a9c9` wrote `calls: 61, tick: 61` for the host and `16021/16021` for
        // the client: the pair froze together, which means the WRITES stopped, and a cadence of 60 cannot say whether the pump stopped
        // being called at 61 or just stopped writing. The first 500 calls are written one by one, which pins the transition exactly.
        if (this.pumpCalls++ <= EarlyCallWrites || this.pumpCalls % StateIntervalFrames == 0)
            PublishPumpState(config, this.pumpCalls, tick, this.armed, this.channel is not null, crossDayLifecycle is not null, monitor);
        // THE LAN MASTER'S BODY ONLY. `hostAutomationServerStarted` is false in every other process today, so this
        // guard changes nothing about how the channel arms - but the same config field is now also written into the
        // companion's profile (the paired world's placement handshake travels its record stream), and a fixture field
        // that could drive the COMPANION's body through the HOST player's steps must be refused where it is armed
        // rather than where it is read.
        if (!this.armed && hostAutomationServerStarted && Game1.IsMasterGame)
        {
            this.channel = HostPlayerScriptChannel.TryStart(monitor, config);
            this.armed = this.channel is not null;
            if (!this.reportedWhyNotArmed)
            {
                this.reportedWhyNotArmed = true;
                PublishArmDecision(config, this.armed, this.armed ? "armed" : DescribeScriptConfig(config), monitor);
            }
        }
        // THE ENGINE'S SETTLEMENT MENU IS FORWARDED EVEN WHEN A LIFECYCLE OWNS THE BODY, and even when there is none: this process
        // is the LAN master, nobody is at its keyboard, and a settlement sheet left standing keeps `Game1.NewDay` half-finished so the
        // next day's clock never leaves 06:00 (measured 2026-11-27: the Host process printed `sleep lifecycle` zero times while its own
        // body had passed out at 2:00 and the run's day two armed no clock threshold).
        //
        // THE CHANNEL'S FRAME DOES NOT DEPEND ON THAT ANSWER. It used to: this call returned early whenever it forwarded the menu, and
        // the channel's `Update` sat behind that return. `multiplayer-loop-16dfef3e` measured the consequence - `frames: 61` frozen for
        // minutes with `worldReady: true`, `playerPresent: true` and `stepsAdopted: 0`, i.e. a channel that armed, took one second of
        // frames and then starved for the rest of the run while a settlement sheet stood. Two concerns, two answers.
        SleepAndAdvanceDayLifecycle.TryForwardStandingSettlementMenu(
            monitor,
            ref this.settlementMenuStandingFrames,
            ref this.committedSettlementMenu);
        if (this.channel is not null && crossDayLifecycle is not null && !this.reportedSuspend)
        {
            // THE CHANNEL EXISTS AND GETS NO FRAMES. This gate is invisible otherwise: an armed channel that is never updated
            // writes no record and logs no adoption, which reads exactly like a channel that never started. Measured
            // `multiplayer-loop-01605b4c`: `armed: true` in the decision file, zero records, and not one `adopted` line in
            // either process's flushed SMAPI log.
            this.reportedSuspend = true;
            PublishArmDecision(config, armed: true, reason: "suspended_by_cross_day_lifecycle", monitor: monitor);
        }
        if (this.channel is not null && crossDayLifecycle is null && this.channel.Update())
            this.channel = null;
    }

    /// <summary>
    /// The three shapes a config can have at the arm point, said once: absent, disabled, or enabled-but-invalid. `IsValid` is
    /// the same predicate `TryStart` applies, so this line cannot disagree with the decision it explains.
    /// </summary>
    internal static string DescribeScriptConfig(HostPlayerScriptConfig? config) =>
        config is null ? "absent" : !config.Enable ? "disabled" : config.IsValid ? "valid_but_not_started" : "invalid";

    /// <summary>The file the arm decision is published to, beside the document the decision is about.</summary>
    internal static string ArmDecisionPath(HostPlayerScriptConfig? config) =>
        config is null || string.IsNullOrWhiteSpace(config.ScriptPath)
            ? string.Empty
            : Path.Combine(Path.GetDirectoryName(config.ScriptPath) ?? string.Empty, "host-player-script-arm.json");

    /// <summary>
    /// THE DECISION GOES TO A FILE, because the host's stdout is block-buffered: a run whose last log line is the provisioning
    /// save can be a run that is ticking and talking, and three investigations were spent reading that silence as a freeze. The
    /// file is written once, is valid JSON, and names the shape `TryStart` saw, so `armed: false` is a reading rather than an
    /// absence.
    /// </summary>
    internal static void PublishArmDecision(
        HostPlayerScriptConfig? config,
        bool armed,
        string reason,
        IMonitor monitor)
    {
        string path = ArmDecisionPath(config);
        if (path.Length == 0)
            return;
        try
        {
            File.WriteAllText(
                path,
                $"{{\n  \"schema\": \"gamebuddy-host-player-script-arm/v1\",\n  \"armed\": {(armed ? "true" : "false")},\n  \"reason\": \"{reason}\",\n  \"scriptPath\": {System.Text.Json.JsonSerializer.Serialize(config!.ScriptPath)}\n}}\n");
        }
        catch (Exception error)
        {
            monitor.Log(
                $"GameBuddy HostPlayerScript could not publish its arm decision to '{path}': {error.GetType().Name}.",
                LogLevel.Warn);
        }
    }
}
