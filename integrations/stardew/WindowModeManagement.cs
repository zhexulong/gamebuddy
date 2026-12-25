using System.Reflection;
using System.Runtime.InteropServices;
using GameBuddy.Stardew.Core.Generated;
using HarmonyLib;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Audio;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

public sealed partial class ModEntry
{
    private WindowModeController? windowModeController;

    private WindowModeController EnsureWindowModeController() =>
        this.windowModeController ??= new WindowModeController(
            this.Monitor,
            this.ModManifest.UniqueID,
            () => this.config.WindowMode);

    private void ApplyWindowModeInitial() => this.EnsureWindowModeController().ApplyInitial();

    private void ApplyWindowModeTick() => this.EnsureWindowModeController().ApplyTick();
}

/// <summary>
/// Owns window presentation mode (`visible`, `foreground`, `minimized`, `background`),
/// silent-audio category enforcement, Win32 window selection/raising, and headless render-skip Harmony patches.
/// </summary>
internal sealed class WindowModeController
{
    private readonly IMonitor monitor;
    private readonly string modUniqueId;
    private readonly Func<string?> readConfigWindowMode;
    private int windowModeAppliedTicks;
    // Reported once, so a re-assertion is visible instead of silent: this is the fact that used to cost a whole
    // 300-second pipe timeout with no diagnostic.
    private bool windowOptionsReassertedLogged;
    private bool engineOptionsReassertFailedLogged;
    // Same rule for the audio half: "applying hidden window mode (silent...)" was a claim the operator could
    // falsify by ear on 2026-10-16, because nothing reported whether the audible path was actually reached.
    private bool audioSilenceAppliedLogged;
    private bool headlessRenderAppliedLogged;
    private string? windowActivationReport;
    private bool windowRaiseSettled;
    private bool windowSourceReported;

    private static WindowModeController? activeRenderOwner;
    private static Harmony? headlessRenderHarmony;

    public WindowModeController(IMonitor monitor, string modUniqueId, Func<string?> readConfigWindowMode)
    {
        this.monitor = monitor;
        this.modUniqueId = modUniqueId;
        this.readConfigWindowMode = readConfigWindowMode;
    }

    internal string GetEffectiveWindowMode()
    {
        string? envMode = Environment.GetEnvironmentVariable("GAMEBUDDY_WINDOW_MODE");
        if (!string.IsNullOrWhiteSpace(envMode))
        {
            return NormalizeMode(envMode);
        }
        string? configured = this.readConfigWindowMode();
        if (!string.IsNullOrWhiteSpace(configured))
        {
            return NormalizeMode(configured);
        }
        return "visible";
    }

    internal static string NormalizeMode(string mode)
    {
        string trimmed = mode.Trim().ToLowerInvariant();
        // An unrecognised value must never hide a real player's game.
        return LiveRunWindowModes.Contains(trimmed) ? trimmed : "visible";
    }

    /// <summary>
    /// True when the selected window mode skips GPU rendering (`background` only).
    /// It is also the only mode that hides the window, so hiding and skipping render cannot disagree.
    /// </summary>
    internal static bool ShouldSkipRender(string mode)
    {
        return NormalizeMode(mode) == "background";
    }

    /// <summary>
    /// True when this instance is the human player's own window inside a shared process.
    ///
    /// Split-screen is the only case where one process owns more than one local player: the main
    /// instance belongs to the human who launched the game, and nothing the companion asked for may
    /// hide it or stop drawing it. A dedicated AI client process has a single local player - the
    /// companion - so it is NOT protected here, which is what makes `background` work at all.
    /// </summary>
    internal static bool IsHumanPlayerInstance(int gameInstanceCount, bool isMainInstance)
    {
        return gameInstanceCount > 1 && isMainInstance;
    }

    /// <summary>
    /// Guarded render-skip decision for a specific instance: `background` skips rendering on a
    /// dedicated AI client, and the human player's main split-screen instance always keeps drawing.
    /// </summary>
    internal static bool ShouldSkipRenderForInstance(string mode, int gameInstanceCount, bool isMainInstance)
    {
        return ShouldSkipRender(mode) && !IsHumanPlayerInstance(gameInstanceCount, isMainInstance);
    }

    /// <summary>
    /// Window command for a mode. Pure so the mapping is unit-testable without a
    /// live window; `contracts/live-run-window-modes.v1.json` stays the vocabulary
    /// authority (this is the game-side half of that contract).
    /// </summary>
    internal static int ResolveWindowCommand(string mode)
    {
        return NormalizeMode(mode) switch
        {
            "background" => Win32WindowInterop.SW_HIDE,
            "minimized" => Win32WindowInterop.SW_SHOWMINIMIZED,
            "foreground" => Win32WindowInterop.SW_SHOW,
            _ => Win32WindowInterop.SW_SHOWNOACTIVATE
        };
    }

    /// <summary>
    /// The command to send for a specific instance: the human player's main split-screen window is
    /// never hidden by a mode meant for the companion's own window, and an unrecognised value keeps
    /// resolving to `SW_SHOWNOACTIVATE` rather than disappearing.
    /// </summary>
    internal static int ResolveWindowCommandForInstance(string mode, int gameInstanceCount, bool isMainInstance)
    {
        int command = ResolveWindowCommand(mode);
        return command == Win32WindowInterop.SW_HIDE && IsHumanPlayerInstance(gameInstanceCount, isMainInstance)
            ? Win32WindowInterop.SW_SHOWNOACTIVATE
            : command;
    }

    /// <summary>True when the mode asks the OS to bring the window to the front.</summary>
    internal static bool RequiresActivation(string mode)
    {
        return NormalizeMode(mode) == "foreground";
    }

    /// <summary>How a `foreground` request actually resolved on the OS.</summary>
    internal enum WindowRaiseOutcome
    {
        /// <summary>SetForegroundWindow was accepted; the window is active.</summary>
        Activated,

        /// <summary>Focus theft was refused; the window was raised to the top of the z-order instead.</summary>
        Raised,

        /// <summary>
        /// Focus and z-order were both refused (Windows reserves them for the
        /// foreground process). The taskbar entry was flashed instead - the one
        /// attention mechanism a background process is allowed.
        /// </summary>
        Signalled,

        /// <summary>No usable window handle yet; the caller should try again.</summary>
        NoWindow,
    }

    /// <summary>The reported outcome of a foreground request (testable without a window).</summary>
    internal static string DescribeRaiseOutcome(WindowRaiseOutcome outcome)
    {
        return outcome switch
        {
            WindowRaiseOutcome.Activated => "SetForegroundWindow=accepted",
            WindowRaiseOutcome.Raised => "SetForegroundWindow=refused; raised to the top of the z-order",
            WindowRaiseOutcome.Signalled => "focus and raise both refused; taskbar entry flashed",
            WindowRaiseOutcome.NoWindow => "window handle not usable yet"
        };
    }

    /// <summary>
    /// Bring the window to the user's attention.
    ///
    /// Measured on Windows (2026-10-05, twice, the second time with the session
    /// UNLOCKED): a background process is refused the foreground
    /// (<c>SetForegroundWindow</c>) AND refused a z-order raise
    /// (<c>SetWindowPos(HWND_TOPMOST)</c> also fails); an independent probe kept
    /// reporting the other application as the foreground window and the game at
    /// z-rank 12. Windows reserves both operations for the foreground process, so
    /// "watch the run" cannot be solved by asking harder.
    ///
    /// <c>FlashWindowEx</c> IS permitted to a background process and is the
    /// documented way to say "look here", so it is the honest final fallback -
    /// and the outcome says which of the three actually happened instead of
    /// claiming the mode was honoured.
    /// </summary>
    private static WindowRaiseOutcome RaiseWindow(IntPtr hWnd)
    {
        if (!Win32WindowInterop.IsWindow(hWnd))
        {
            return WindowRaiseOutcome.NoWindow;
        }

        if (Win32WindowInterop.SetForegroundWindow(hWnd))
        {
            return WindowRaiseOutcome.Activated;
        }

        const uint flags = Win32WindowInterop.SWP_NOMOVE | Win32WindowInterop.SWP_NOSIZE | Win32WindowInterop.SWP_NOACTIVATE;
        bool raised = Win32WindowInterop.SetWindowPos(hWnd, Win32WindowInterop.HWND_TOPMOST, 0, 0, 0, 0, flags);
        if (raised)
        {
            // Drop the topmost flag so the window then behaves like any other.
            Win32WindowInterop.SetWindowPos(hWnd, Win32WindowInterop.HWND_NOTOPMOST, 0, 0, 0, 0, flags);
            return WindowRaiseOutcome.Raised;
        }

        Win32WindowInterop.FLASHWINFO flash = new()
        {
            cbSize = (uint)Marshal.SizeOf<Win32WindowInterop.FLASHWINFO>(),
            hwnd = hWnd,
            dwFlags = Win32WindowInterop.FLASHW_TRAY | Win32WindowInterop.FLASHW_TIMERNOFG,
            uCount = 3,
            dwTimeout = 0
        };
        Win32WindowInterop.FlashWindowEx(ref flash);
        return WindowRaiseOutcome.Signalled;
    }

    public void ApplyInitial()
    {
        string mode = this.GetEffectiveWindowMode();
        string renderLabel = ShouldSkipRender(mode) ? "headless no-render, " : string.Empty;
        this.monitor.Log($"GameBuddy applying {mode} window mode (silent, {renderLabel}60Hz background loop).", LogLevel.Info);

        this.InstallHeadlessRenderPatches();
        this.DisableThrottling();

        try
        {
            if (GameRunner.instance is not null)
            {
                GameRunner.instance.InactiveSleepTime = TimeSpan.Zero;
            }
            if (Game1.options is not null)
            {
                Game1.options.pauseWhenOutOfFocus = false;
            }

            this.ApplySilenceToEngine();
        }
        catch (Exception ex)
        {
            this.monitor.Log($"GameBuddy failed to apply engine options/mute: {ex.Message}", LogLevel.Trace);
        }

        int cmd = ResolveWindowCommandForCurrentInstance(mode);
        this.EnforceWindowAsync(mode, cmd);
    }

    private static int ResolveWindowCommandForCurrentInstance(string mode)
    {
        int instanceCount = GameRunner.instance?.gameInstances?.Count ?? 1;
        bool isMainInstance = Game1.game1?.IsMainInstance ?? true;
        return ResolveWindowCommandForInstance(mode, instanceCount, isMainInstance);
    }

    /// <summary>Whether this instance is the one the process is currently rendering under.</summary>
    internal bool HoldsRenderOwnership => ReferenceEquals(activeRenderOwner, this);

    /// <summary>
    /// Give back what this controller took from the process.
    /// </summary>
    /// <remarks>
    /// THE TWO STATICS ABOVE ARE PROCESS-WIDE AND, UNTIL NOW, NOBODY RELEASED THEM. MEASURED 2026-12-08: an Integration
    /// assembly that constructs one controller leaves the headless render patches installed and `activeRenderOwner` pointing at
    /// that instance for every later test in the same process - the shape that reads as "the whole class is red and each case
    /// is green on its own". A process-global owner with no release is the defect; the fix belongs here, not in the tests.
    ///
    /// Releasing is idempotent and scoped: only the instance that holds the ownership clears it, and the patches are removed
    /// with the same Harmony id they were installed under.
    /// </remarks>
    public void Release()
    {
        // SCOPED: a controller that does not hold the ownership must not clear somebody else's, which is the difference
        // between releasing a resource and resetting a process.
        if (!this.HoldsRenderOwnership)
            return;
        if (headlessRenderHarmony is not null)
        {
            try
            {
                headlessRenderHarmony.UnpatchAll(this.modUniqueId + ".window-mode-headless");
            }
            catch (Exception ex)
            {
                this.monitor.Log($"GameBuddy failed to remove the headless background render patches: {ex.Message}", LogLevel.Warn);
            }
            headlessRenderHarmony = null;
        }
        activeRenderOwner = null;
    }

    private void InstallHeadlessRenderPatches()
    {
        activeRenderOwner = this;
        if (headlessRenderHarmony is not null)
            return;

        try
        {
            Harmony harmony = new(this.modUniqueId + ".window-mode-headless");
            MethodInfo? drawMethod = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.Draw);
            MethodInfo? internalDrawMethod = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.DrawInternal);
            MethodInfo? renderScreenBufferMethod = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.DrawScreenBuffer);
            MethodInfo? splitDrawMethod = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.DrawSplitScreen);

            if (drawMethod is null || internalDrawMethod is null || renderScreenBufferMethod is null || splitDrawMethod is null)
            {
                this.monitor.Log("GameBuddy headless background mode could not resolve all target Game1 draw methods; continuing with full rendering.", LogLevel.Warn);
                return;
            }

            HarmonyMethod skipDrawPrefix = new(AccessTools.Method(typeof(WindowModeController), nameof(SkipRenderForHeadlessPrefix)));
            HarmonyMethod skipBufferPrefix = new(AccessTools.Method(typeof(WindowModeController), nameof(SkipRenderScreenBufferPrefix)));
            HarmonyMethod skipSplitPrefix = new(AccessTools.Method(typeof(WindowModeController), nameof(SkipSplitScreenDrawPrefix)));

            harmony.Patch(drawMethod, prefix: skipDrawPrefix);
            harmony.Patch(internalDrawMethod, prefix: skipDrawPrefix);
            harmony.Patch(renderScreenBufferMethod, prefix: skipBufferPrefix);
            harmony.Patch(splitDrawMethod, prefix: skipSplitPrefix);
            headlessRenderHarmony = harmony;
        }
        catch (Exception ex)
        {
            this.monitor.Log($"GameBuddy failed to install headless background render patches: {ex.Message}; continuing with full rendering.", LogLevel.Warn);
        }
    }

    private bool ShouldSkipRenderForCurrentInstance()
    {
        int instanceCount = GameRunner.instance?.gameInstances?.Count ?? 1;
        bool isMainInstance = Game1.game1?.IsMainInstance ?? true;
        return ShouldSkipRenderForInstance(this.GetEffectiveWindowMode(), instanceCount, isMainInstance);
    }

    private void RecordHeadlessRenderSkippedOnce()
    {
        if (this.headlessRenderAppliedLogged)
            return;
        this.headlessRenderAppliedLogged = true;
        this.monitor.Log("GameBuddy headless background mode skipped GPU rendering on this instance.", LogLevel.Info);
    }

    private static void MarkActiveLoadMenuDrawn()
    {
        // LoadGameMenu / FarmhandMenu wait for `drawn == true` before connecting (`FarmhandMenu.cs:252`).
        if (Game1.activeClickableMenu is LoadGameMenu loadMenu)
        {
            loadMenu.drawn = true;
        }
        else if (Game1.activeClickableMenu is TitleMenu && TitleMenu.subMenu is LoadGameMenu subLoadMenu)
        {
            subLoadMenu.drawn = true;
        }
        else if (Game1.activeClickableMenu is SaveGameMenu saveMenu)
        {
            // SaveGameMenu.update starts SaveGame.Save() only after draw has set `hasDrawn` (`SaveGameMenu.cs:98,228`),
            // and this mode never draws the menu.
            saveMenu.hasDrawn = true;
        }
    }

    private static bool SkipRenderForHeadlessPrefix()
    {
        WindowModeController? owner = activeRenderOwner;
        if (owner is null || !owner.ShouldSkipRenderForCurrentInstance())
            return true;

        MarkActiveLoadMenuDrawn();
        owner.RecordHeadlessRenderSkippedOnce();
        return false;
    }

    private static bool SkipRenderScreenBufferPrefix()
    {
        WindowModeController? owner = activeRenderOwner;
        if (owner is null || !owner.ShouldSkipRenderForCurrentInstance())
            return true;

        Game1.graphics?.GraphicsDevice?.SetRenderTarget(null);
        return false;
    }

    private static bool SkipSplitScreenDrawPrefix()
    {
        WindowModeController? owner = activeRenderOwner;
        return owner is null || !owner.ShouldSkipRenderForCurrentInstance();
    }

    /// <summary>
    /// The audio half of the silent-background contract.
    ///
    /// `Game1.options.musicVolumeLevel`/`soundVolumeLevel` are only FIELDS; the engine's audible volume lives
    /// in its audio categories (`Game1.initializeVolumeLevels()` and `Options.changeSliderOption` are the two
    /// places that apply them: `Game1.cs:7040-7048`, `Options.cs:955-971`), plus `Game1.musicPlayerVolume` /
    /// `Game1.ambientPlayerVolume` for the music and ambient players. Zeroing only the fields left a hidden run
    /// audible - observed live: the Mod logged "applying hidden window mode (silent...)" while the operator heard
    /// the title music, because nothing ever called `SetVolume(0)`. Pure and injectable so the mapping is testable
    /// without a game, and re-asserted every tick because the engine re-applies its own options after startup.
    /// </summary>
    internal static void SilenceAudioVolumes(
        Options options,
        IAudioCategory music,
        IAudioCategory sound,
        IAudioCategory ambient,
        IAudioCategory footstep,
        Action<float> setMusicPlayerVolume,
        Action<float> setAmbientPlayerVolume)
    {
        options.musicVolumeLevel = 0f;
        options.soundVolumeLevel = 0f;
        options.ambientVolumeLevel = 0f;
        options.footstepVolumeLevel = 0f;
        music.SetVolume(0f);
        sound.SetVolume(0f);
        ambient.SetVolume(0f);
        footstep.SetVolume(0f);
        setMusicPlayerVolume(0f);
        setAmbientPlayerVolume(0f);
    }

    /// <summary>
    /// Apply the silence to the LIVE engine objects. Touching the categories is skipped until the audio engine
    /// has created them (`Game1.cs:2748-2751`), which is later than the first ticks: a null category is not a
    /// result, so the caller keeps re-asserting rather than latching a failure.
    /// </summary>
    private void ApplySilenceToEngine()
    {
        if (Game1.options is null)
            return;
        Options options = Game1.options;
        IAudioCategory music = Game1.musicCategory;
        IAudioCategory sound = Game1.soundCategory;
        IAudioCategory ambient = Game1.ambientCategory;
        IAudioCategory footstep = Game1.footstepCategory;
        if (music is null || sound is null || ambient is null || footstep is null)
        {
            options.musicVolumeLevel = 0f;
            options.soundVolumeLevel = 0f;
            options.ambientVolumeLevel = 0f;
            options.footstepVolumeLevel = 0f;
            return;
        }

        SilenceAudioVolumes(
            options,
            music,
            sound,
            ambient,
            footstep,
            static volume => Game1.musicPlayerVolume = volume,
            static volume => Game1.ambientPlayerVolume = volume);

        if (!this.audioSilenceAppliedLogged)
        {
            this.audioSilenceAppliedLogged = true;
            this.monitor.Log(
                "GameBuddy silent-background contract applied to the audio categories (music/sound/ambient/footstep = 0), not only to the option fields.",
                LogLevel.Info);
        }
    }

    private void DisableThrottling()
    {
        if (!OperatingSystem.IsWindows())
            return;

        try
        {
            Win32WindowInterop.timeBeginPeriod(1);

            Win32WindowInterop.PROCESS_POWER_THROTTLING_STATE throttling = new()
            {
                Version = Win32WindowInterop.PROCESS_POWER_THROTTLING_CURRENT_VERSION,
                ControlMask = Win32WindowInterop.PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                    | Win32WindowInterop.PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
                StateMask = 0
            };

            bool success = Win32WindowInterop.SetProcessInformation(
                Win32WindowInterop.GetCurrentProcess(),
                Win32WindowInterop.ProcessPowerThrottling,
                ref throttling,
                (uint)Marshal.SizeOf<Win32WindowInterop.PROCESS_POWER_THROTTLING_STATE>());

            if (success)
            {
                this.monitor.Log("GameBuddy disabled Windows EcoQoS power throttling and anchored 1ms timer period.", LogLevel.Trace);
            }
        }
        catch (Exception ex)
        {
            this.monitor.Log($"GameBuddy failed to disable power throttling: {ex.Message}", LogLevel.Trace);
        }
    }

    public void ApplyTick()
    {
        // THE RUN'S WINDOW/AUDIO INVARIANTS ARE RE-ASSERTED EVERY TICK, not for the first ten seconds.
        //
        // The engine applies its own `clientOptions` when the title screen initializes, which is LATER than the
        // bounded burst below - so `pauseWhenOutOfFocus` came back TRUE after the burst had stopped, and a game
        // whose window sits behind the operator's terminal then simply stopped advancing at the title screen.
        // The fixture's title-screen work never ran, so no save was ever requested and the harness reported a
        // 300-second `bridge_never_ready` with no Mod line between "armed" and the timeout. Observed live.
        this.EnforceEngineOptionsEveryTick();

        // The window HANDLE genuinely needs a bounded burst: Windows creates the game window after the first
        // ticks, so a one-tick attempt is not enough. This part stays bounded.
        if (this.windowModeAppliedTicks >= 600)
            return;

        this.windowModeAppliedTicks++;

        string mode = this.GetEffectiveWindowMode();
        int cmd = ResolveWindowCommandForCurrentInstance(mode);
        this.EnforceWindowAsync(mode, cmd);
        // A `NoWindow` attempt means nothing was applied yet; do not let the
        // dedupe suppress the eventual real outcome.
        if (RequiresActivation(mode) && this.windowRaiseSettled)
        {
            this.windowModeAppliedTicks = 600;
        }
    }

    /// <summary>
    /// The part of the window contract that must hold for as long as this Mod owns a session: the actor must
    /// keep ticking while the window is unfocused, and the run must stay silent. Re-applied every tick because
    /// the engine re-reads its own options after startup.
    /// </summary>
    private void EnforceEngineOptionsEveryTick()
    {
        try
        {
            if (GameRunner.instance is not null && GameRunner.instance.InactiveSleepTime != TimeSpan.Zero)
                GameRunner.instance.InactiveSleepTime = TimeSpan.Zero;
            if (Game1.options is null)
                return;
            if (Game1.options.pauseWhenOutOfFocus)
            {
                Game1.options.pauseWhenOutOfFocus = false;
                if (!this.windowOptionsReassertedLogged)
                {
                    this.windowOptionsReassertedLogged = true;
                    this.monitor.Log(
                        "GameBuddy re-disabled pause-when-out-of-focus after the engine applied its own window options.",
                        LogLevel.Info);
                }
            }
            if (Game1.options.musicVolumeLevel != 0f)
                Game1.options.musicVolumeLevel = 0f;
            if (Game1.options.soundVolumeLevel != 0f)
                Game1.options.soundVolumeLevel = 0f;

            // The categories are the audible path (see SilenceAudioVolumes): a run that zeroes only the option
            // fields is still audible, so the engine objects are re-asserted on the same every-tick cadence.
            this.ApplySilenceToEngine();
        }
        catch (Exception ex)
        {
            if (!this.engineOptionsReassertFailedLogged)
            {
                this.engineOptionsReassertFailedLogged = true;
                this.monitor.Log(
                    $"GameBuddy failed to re-assert engine options/mute: {ex.Message}",
                    LogLevel.Warn);
            }
        }
    }

    private void EnforceWindowAsync(string mode, int nCmdShow)
    {
        if (!OperatingSystem.IsWindows())
            return;

        try
        {
            if (!this.TryFindGameWindow(out IntPtr hWnd, out string windowClass))
            {
                // Windows creates the game window after the mod's first ticks; not
                // finding it yet is not a result, so keep retrying.
                return;
            }
            if (RequiresActivation(mode) && !this.windowSourceReported)
            {
                // Say WHICH window was found: the open question (why the previous
                // handle was never usable) is only answerable with this fact.
                this.windowSourceReported = true;
                this.monitor.Log($"GameBuddy window mode {mode}: game window class={windowClass}.", LogLevel.Info);
            }
            Win32WindowInterop.ShowWindowAsync(hWnd, nCmdShow);
            if (RequiresActivation(mode))
            {
                WindowRaiseOutcome outcome = RaiseWindow(hWnd);
                // The window may not exist yet on the first ticks; that is not a
                // result, so it must not settle the dedupe and end the retries.
                if (outcome == WindowRaiseOutcome.NoWindow)
                {
                    return;
                }
                this.windowRaiseSettled = true;
                this.ReportActivation(mode, outcome);
            }
        }
        catch (Exception ex)
        {
            this.monitor.Log($"GameBuddy failed to apply window mode {mode}: {ex.Message}", LogLevel.Trace);
        }
    }

    /// <summary>One top-level window offered to the game-window selector.</summary>
    internal readonly struct WindowCandidate
    {
        public WindowCandidate(IntPtr handle, uint processId, string className, string title, bool visible, int area)
        {
            this.Handle = handle;
            this.ProcessId = processId;
            this.ClassName = className;
            this.Title = title;
            this.Visible = visible;
            this.Area = area;
        }

        public IntPtr Handle { get; }

        public uint ProcessId { get; }

        public string ClassName { get; }

        public string Title { get; }

        public bool Visible { get; }

        public int Area { get; }
    }

    /// <summary>The window class SDL2 - the game's windowing layer - creates.</summary>
    private const string GameWindowClassName = "SDL_app";

    internal static bool IsGameWindowClass(string className)
    {
        return string.Equals(className, GameWindowClassName, StringComparison.Ordinal);
    }

    /// <summary>
    /// Pick the game's top-level window from this process's windows.
    ///
    /// The previous source was <c>GameRunner.instance?.Window?.Handle</c>, and a real
    /// run showed it is NOT a usable window handle: over ten seconds of retries the
    /// Mod never obtained one (adding <c>IsWindow</c> turned that silent failure into
    /// a visible one). Rather than guess at SMAPI/MonoGame internals, ask Windows
    /// directly: the game's window is the SDL2-class window owned by this process,
    /// with the largest visible window as a fallback so an unexpected class still
    /// yields something raiseable.
    /// </summary>
    internal static IntPtr SelectGameWindow(IReadOnlyList<WindowCandidate> candidates, uint currentProcessId)
    {
        IntPtr largest = IntPtr.Zero;
        int largestArea = -1;
        foreach (WindowCandidate candidate in candidates)
        {
            if (!candidate.Visible || candidate.ProcessId != currentProcessId)
                continue;
            if (IsGameWindowClass(candidate.ClassName))
                return candidate.Handle;
            if (candidate.Area > largestArea)
            {
                largestArea = candidate.Area;
                largest = candidate.Handle;
            }
        }
        return largest;
    }

    private bool TryFindGameWindow(out IntPtr handle, out string className)
    {
        handle = IntPtr.Zero;
        className = "";
        if (!OperatingSystem.IsWindows())
            return false;

        uint self = (uint)Environment.ProcessId;
        List<WindowCandidate> candidates = new();
        string selectedClass = "";
        try
        {
            Win32WindowInterop.EnumWindows(
                (hWnd, _) =>
                {
                    if (!Win32WindowInterop.IsWindowVisible(hWnd))
                        return true;
                    Win32WindowInterop.GetWindowThreadProcessId(hWnd, out uint owner);
                    if (owner != self)
                        return true;
                    char[] classBuffer = new char[64];
                    int classLength = Win32WindowInterop.GetClassName(hWnd, classBuffer, classBuffer.Length);
                    char[] titleBuffer = new char[256];
                    int titleLength = Win32WindowInterop.GetWindowText(hWnd, titleBuffer, titleBuffer.Length);
                    int area = 0;
                    if (Win32WindowInterop.GetWindowRect(hWnd, out Win32WindowInterop.RECT rect))
                    {
                        area = Math.Max(0, rect.Right - rect.Left) * Math.Max(0, rect.Bottom - rect.Top);
                    }
                    string candidateClass = classLength > 0 ? new string(classBuffer, 0, classLength) : "";
                    string candidateTitle = titleLength > 0 ? new string(titleBuffer, 0, titleLength) : "";
                    if (IsGameWindowClass(candidateClass))
                        selectedClass = candidateClass;
                    candidates.Add(new WindowCandidate(hWnd, owner, candidateClass, candidateTitle, true, area));
                    return true;
                },
                IntPtr.Zero);
        }
        catch (Exception ex)
        {
            this.monitor.Log($"GameBuddy failed to enumerate game windows: {ex.Message}", LogLevel.Trace);
            return false;
        }

        handle = SelectGameWindow(candidates, self);
        className = selectedClass.Length > 0 ? selectedClass : (handle == IntPtr.Zero ? "" : "fallback");
        return handle != IntPtr.Zero;
    }

    private void ReportActivation(string mode, WindowRaiseOutcome outcome)
    {
        // Record the transition, not every tick: at startup the window handle may
        // not exist yet, so early attempts can legitimately fail and a later tick
        // succeed. Keying on the RESULT means a later success is still reported
        // rather than hidden behind an earlier attempt.
        string report = $"{mode}:{outcome}";
        if (this.windowActivationReport == report)
            return;
        this.windowActivationReport = report;
        this.monitor.Log($"GameBuddy window mode {mode}: {DescribeRaiseOutcome(outcome)}.", LogLevel.Info);
    }

    private static class Win32WindowInterop
    {
        public const int SW_HIDE = 0;
        public const int SW_SHOWNORMAL = 1;
        public const int SW_SHOWMINIMIZED = 2;
        public const int SW_SHOWMAXIMIZED = 3;
        public const int SW_SHOWNOACTIVATE = 4;
        public const int SW_SHOW = 5;
        public const int SW_MINIMIZE = 6;
        public const int SW_SHOWMINNOACTIVE = 7;
        public const int SW_SHOWNA = 8;
        public const int SW_RESTORE = 9;

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        public static readonly IntPtr HWND_TOPMOST = new(-1);
        public static readonly IntPtr HWND_NOTOPMOST = new(-2);
        public const uint SWP_NOSIZE = 0x0001;
        public const uint SWP_NOMOVE = 0x0002;
        public const uint SWP_NOACTIVATE = 0x0010;

        public const uint FLASHW_TRAY = 0x00000002;
        public const uint FLASHW_TIMERNOFG = 0x0000000C;

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern int GetClassName(IntPtr hWnd, [Out] char[] className, int maxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern int GetWindowText(IntPtr hWnd, [Out] char[] text, int maxCount);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        [StructLayout(LayoutKind.Sequential)]
        public struct FLASHWINFO
        {
            public uint cbSize;
            public IntPtr hwnd;
            public uint dwFlags;
            public uint uCount;
            public uint dwTimeout;
        }

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool FlashWindowEx(ref FLASHWINFO pwfi);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetWindowPos(
            IntPtr hWnd,
            IntPtr hWndInsertAfter,
            int x,
            int y,
            int cx,
            int cy,
            uint flags);

        public const int ProcessPowerThrottling = 4;
        public const uint PROCESS_POWER_THROTTLING_CURRENT_VERSION = 1;
        public const uint PROCESS_POWER_THROTTLING_EXECUTION_SPEED = 0x1;
        public const uint PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION = 0x4;

        [StructLayout(LayoutKind.Sequential)]
        public struct PROCESS_POWER_THROTTLING_STATE
        {
            public uint Version;
            public uint ControlMask;
            public uint StateMask;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetProcessInformation(
            IntPtr hProcess,
            int processInformationClass,
            ref PROCESS_POWER_THROTTLING_STATE processInformation,
            uint processInformationSize);

        [DllImport("kernel32.dll")]
        public static extern IntPtr GetCurrentProcess();

        [DllImport("winmm.dll", EntryPoint = "timeBeginPeriod", SetLastError = true)]
        public static extern uint timeBeginPeriod(uint uMilliseconds);
    }
}
