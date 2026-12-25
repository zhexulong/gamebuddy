using System;
using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using GameBuddy.Stardew;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Menus;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The game-side half of the window-mode contract (`contracts/live-run-window-modes.v1.json`,
/// generated into `GameBuddy.Stardew.Core.Generated.LiveRunWindowModes`).
///
/// Regression this pins down (2026-10-05): the Mod collapsed the contract modes into
/// two - and EVERY value other than the hidden ones, including `foreground` and
/// `minimized`, was shown with SW_SHOWNOACTIVATE. So a run asking for `foreground`
/// produced a window that was never activated and stayed behind whatever the user had
/// in front, which made "watch the live run" impossible and the mode meaningless.
///
/// Regression this also pins down (2026-12-07): the window COMMAND was resolved from the
/// mode alone, so a `background` config in a split-screen process hid the human player's
/// own window. Only the render half was instance-guarded; the hide half was not.
///
/// The Win32 command values are asserted as literals on purpose: they are the
/// Windows contract this file is about, not implementation detail.
/// </summary>
/// <summary>
/// A collection that runs ALONE, because its members mutate this process's environment.
///
/// <para>
/// `GAMEBUDDY_WINDOW_MODE` is read by the Mod at start-up, so a test that sets it is asserting against process-wide state.
/// xUnit runs test classes in parallel by default, and the mode test then sees whichever value a neighbour happened to set - measured 2026-12-07: it passed alone and failed once in a full-suite run. The collection is the runner's own way of saying
/// "one at a time", and `DisableParallelization` is what makes it hold.
/// </para>
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the file pins the window mode contract source while its behaviour tests drive real window mode environment groups, so both readings of the contract stay together
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class WindowModeEnvironmentGroup
{
    public const string Name = "window-mode-environment";
}

[Collection(WindowModeEnvironmentGroup.Name)]
public sealed class WindowModeContractTests
{
    private const int SW_HIDE = 0;
    private const int SW_SHOWMINIMIZED = 2;
    private const int SW_SHOWNOACTIVATE = 4;
    private const int SW_SHOW = 5;

    [Fact]
    public void HeadlessBackgroundModeMarksAStandingSaveGameMenuDrawn()
    {
        var mark = typeof(WindowModeController).GetMethod(
            "MarkActiveLoadMenuDrawn",
            BindingFlags.NonPublic | BindingFlags.Static
        )!;
        var activeMenu = typeof(Game1).GetField(
            "_activeClickableMenu",
            BindingFlags.NonPublic | BindingFlags.Static
        )!;
        IClickableMenu? previousMenu = (IClickableMenu?)activeMenu.GetValue(null);
        try
        {
            var menu = (SaveGameMenu)FormatterServices.GetUninitializedObject(typeof(SaveGameMenu));
            menu.hasDrawn = false;
            activeMenu.SetValue(null, menu);
            mark.Invoke(null, null);
            menu.hasDrawn.Should().BeTrue(
                "SaveGameMenu.update never calls SaveGame.Save() when the headless mode skipped the draw that sets hasDrawn"
            );
        }
        finally
        {
            activeMenu.SetValue(null, previousMenu);
        }
    }

    [Theory]
    [InlineData("visible", SW_SHOWNOACTIVATE)]
    [InlineData("foreground", SW_SHOW)]
    [InlineData("minimized", SW_SHOWMINIMIZED)]
    [InlineData("background", SW_HIDE)]
    public void EveryContractModeMapsToItsOwnWindowCommand(string mode, int expected)
    {
        WindowModeController.ResolveWindowCommand(mode).Should().Be(expected);
    }

    [Fact]
    public void AHiddenModeNeverHidesTheHumanPlayersOwnSplitScreenWindow()
    {
        // A dedicated AI client process: one local player, the companion - hiding is the whole point.
        WindowModeController.ResolveWindowCommandForInstance("background", gameInstanceCount: 1, isMainInstance: true)
            .Should().Be(SW_HIDE);
        // Split-screen: the second instance is the companion, so it may hide.
        WindowModeController.ResolveWindowCommandForInstance("background", gameInstanceCount: 2, isMainInstance: false)
            .Should().Be(SW_HIDE);
        // Split-screen main instance: the human's own window, never hidden by a companion mode.
        WindowModeController.ResolveWindowCommandForInstance("background", gameInstanceCount: 2, isMainInstance: true)
            .Should().Be(SW_SHOWNOACTIVATE);
        // A mode that does not hide is unaffected by the guard.
        WindowModeController.ResolveWindowCommandForInstance("visible", gameInstanceCount: 2, isMainInstance: true)
            .Should().Be(SW_SHOWNOACTIVATE);
        WindowModeController.ResolveWindowCommandForInstance("foreground", gameInstanceCount: 2, isMainInstance: true)
            .Should().Be(SW_SHOW);
    }

    [Fact]
    public void TheGameWindowIsSelectedByClassNotByGuessingAtRunnerInternals()
    {
        // The previous source (GameRunner.instance.Window.Handle) never produced a
        // usable window in a real run; selection asks Windows instead. SDL_app is
        // the class SDL2 - the game's windowing layer - creates.
        WindowModeController.IsGameWindowClass("SDL_app").Should().BeTrue();
        WindowModeController.IsGameWindowClass("SDL_app2").Should().BeFalse();
        WindowModeController.IsGameWindowClass("ConsoleWindowClass").Should().BeFalse();

        const uint self = 4242;
        var console = new WindowModeController.WindowCandidate(new IntPtr(1), self, "ConsoleWindowClass", "SMAPI console", true, 900_000);
        var game = new WindowModeController.WindowCandidate(new IntPtr(2), self, "SDL_app", "Stardew Valley", true, 640_000);
        var hidden = new WindowModeController.WindowCandidate(new IntPtr(3), self, "SDL_app", "minimized", false, 100);
        var foreign = new WindowModeController.WindowCandidate(new IntPtr(4), 9999, "SDL_app", "other app", true, 800_000);

        // The SDL window wins even though the console window is larger: size is only
        // a fallback, never a reason to raise the wrong window.
        WindowModeController.SelectGameWindow(new[] { console, game }, self).Should().Be(new IntPtr(2));
        // A hidden or foreign SDL window is not the game's window.
        WindowModeController.SelectGameWindow(new[] { hidden, foreign, console }, self).Should().Be(new IntPtr(1));
        // No SDL window at all: fall back to this process's largest visible window
        // so an unexpected class still yields something raiseable.
        WindowModeController.SelectGameWindow(new[] { console }, self).Should().Be(new IntPtr(1));
        // Another process's window is never returned.
        WindowModeController.SelectGameWindow(new[] { foreign }, self).Should().Be(IntPtr.Zero);
        WindowModeController.SelectGameWindow(Array.Empty<WindowModeController.WindowCandidate>(), self).Should().Be(IntPtr.Zero);
    }

    [Fact]
    public void EveryRaiseOutcomeIsReportedInItsOwnWords()
    {
        // The three real outcomes must be distinguishable in the log: claiming
        // "foreground applied" while Windows refused both focus and z-order is
        // exactly the silent lie this reporting exists to prevent.
        string activated = WindowModeController.DescribeRaiseOutcome(WindowModeController.WindowRaiseOutcome.Activated);
        string raised = WindowModeController.DescribeRaiseOutcome(WindowModeController.WindowRaiseOutcome.Raised);
        string signalled = WindowModeController.DescribeRaiseOutcome(WindowModeController.WindowRaiseOutcome.Signalled);
        string noWindow = WindowModeController.DescribeRaiseOutcome(WindowModeController.WindowRaiseOutcome.NoWindow);

        new[] { activated, raised, signalled, noWindow }.Distinct().Should().HaveCount(4);
        activated.Should().Contain("accepted");
        raised.Should().Contain("z-order");
        signalled.Should().Contain("flashed");
        noWindow.Should().Contain("not usable");
    }

    [Fact]
    public void TheModesAreNotCollapsed()
    {
        int[] commands =
        {
            WindowModeController.ResolveWindowCommand("visible"),
            WindowModeController.ResolveWindowCommand("foreground"),
            WindowModeController.ResolveWindowCommand("minimized"),
            WindowModeController.ResolveWindowCommand("background"),
        };

        // `foreground` in particular must differ from `visible`; when they were the
        // same value, asking to watch a run silently produced an unactivated window.
        commands.Distinct().Should().HaveCount(4);
        WindowModeController.ResolveWindowCommand("foreground").Should().NotBe(WindowModeController.ResolveWindowCommand("visible"));
    }

    [Fact]
    public void OnlyForegroundAsksForActivation()
    {
        WindowModeController.RequiresActivation("foreground").Should().BeTrue();
        foreach (string mode in new[] { "visible", "minimized", "background" })
        {
            WindowModeController.RequiresActivation(mode).Should().BeFalse();
            WindowModeController.RequiresActivation(mode.ToUpperInvariant()).Should().BeFalse();
        }
        WindowModeController.RequiresActivation("FOREGROUND").Should().BeTrue();
    }

    [Fact]
    public void OnlyBackgroundSkipsRenderingAndNeverSkipsMainSplitScreenInstance()
    {
        WindowModeController.ShouldSkipRender("background").Should().BeTrue();
        WindowModeController.ShouldSkipRender("  BACKGROUND  ").Should().BeTrue();
        foreach (string mode in new[] { "visible", "foreground", "minimized", "", "nonsense" })
        {
            WindowModeController.ShouldSkipRender(mode).Should().BeFalse();
        }

        WindowModeController.ShouldSkipRenderForInstance("background", gameInstanceCount: 1, isMainInstance: true).Should().BeTrue();
        WindowModeController.ShouldSkipRenderForInstance("background", gameInstanceCount: 2, isMainInstance: false).Should().BeTrue();
        WindowModeController.ShouldSkipRenderForInstance("background", gameInstanceCount: 2, isMainInstance: true).Should().BeFalse();
        WindowModeController.ShouldSkipRenderForInstance("visible", gameInstanceCount: 1, isMainInstance: true).Should().BeFalse();
    }

    [Theory]
    [InlineData("  background  ")]
    [InlineData("Background")]
    public void ModesAreNormalisedCaseInsensitively(string mode)
    {
        WindowModeController.ResolveWindowCommand(mode).Should().Be(SW_HIDE);
    }

    [Theory]
    [InlineData("")]
    [InlineData("nonsense")]
    [InlineData("visible ")]
    [InlineData("hidden")]
    public void AnUnrecognisedModeNeverHidesTheGame(string mode)
    {
        // A typo in configuration must not make a real player's game invisible - and `hidden`,
        // which the contract no longer has, is now exactly such an unrecognised value: it used to
        // hide the window while still paying for every GPU frame.
        WindowModeController.ResolveWindowCommand(mode).Should().NotBe(SW_HIDE);
        WindowModeController.ResolveWindowCommand(mode).Should().Be(SW_SHOWNOACTIVATE);
        WindowModeController.ResolveWindowCommandForInstance(mode, gameInstanceCount: 1, isMainInstance: true)
            .Should().Be(SW_SHOWNOACTIVATE);
    }

    [Fact]
    public void ControllerPrefersEnvironmentOverConfigAndAppliesHeadlessBanner()
    {
        string? prior = Environment.GetEnvironmentVariable("GAMEBUDDY_WINDOW_MODE");
        WindowModeController? fromConfig = null;
        try
        {
            Environment.SetEnvironmentVariable("GAMEBUDDY_WINDOW_MODE", null);
            RecordingMonitor monitor = new();
            fromConfig = new(monitor, "gamebuddy.test", () => "background");
            fromConfig.GetEffectiveWindowMode().Should().Be("background");

            Environment.SetEnvironmentVariable("GAMEBUDDY_WINDOW_MODE", "foreground");
            fromConfig.GetEffectiveWindowMode().Should().Be("foreground");

            // A mode the contract no longer declares is not passed through: the Mod falls back to the
            // mode that can never hide or freeze a real player's game.
            Environment.SetEnvironmentVariable("GAMEBUDDY_WINDOW_MODE", "hidden");
            fromConfig.GetEffectiveWindowMode().Should().Be("visible");

            WindowModeController fallback = new(monitor, "gamebuddy.test", () => null);
            Environment.SetEnvironmentVariable("GAMEBUDDY_WINDOW_MODE", null);
            fallback.GetEffectiveWindowMode().Should().Be("visible");

            fromConfig.ApplyInitial();
            monitor.Messages.Should().Contain(
                "GameBuddy applying background window mode (silent, headless no-render, 60Hz background loop).");
        }
        finally
        {
            // `ApplyInitial` on a `background` controller takes the PROCESS-WIDE render ownership (a static) and the Harmony
            // instance beside it. Without this the ownership outlives the case, and the next case that asks "is anyone
            // rendering headless" hears this one's answer - measured as this test failing in a full run and passing alone.
            fromConfig?.Release();
            Environment.SetEnvironmentVariable("GAMEBUDDY_WINDOW_MODE", prior);
        }
    }

    /// <summary>
    /// The render suppression patches BOTH halves of the engine's draw, the buffer present, and the split-screen entry -
    /// named here, because a silently-missing patch is "background mode quietly renders at full cost", not an error.
    ///
    /// <p>
    // source-invariant: `Game1.Draw`, `Game1._draw` and `Game1.renderScreenBuffer` are the engine entry points
    // `WindowModeController.InstallHeadlessRenderPatches` attaches to; nothing can observe a Harmony prefix without a game.
    // source-expiry: delete when a harness drives a real background instance and measures its frames.
    /// </p>
    /// </summary>
    [Fact]
    public void BothHalvesOfTheEnginesDrawArePatchedForABackgroundInstance()
    {
        // FOUR ENTRIES, RESOLVED AGAINST THE SHIPPED ASSEMBLY: the public draw, the internal one, the buffer present and the
        // split-screen entry. A silent miss here is "background mode quietly renders at full cost", which is why these are
        // catalogue entries with a real-assembly contract test rather than strings in this file.
        HarmonyEngineTarget[] draw = new[]
        {
            HarmonyEngineTargetCatalog.Draw,
            HarmonyEngineTargetCatalog.DrawInternal,
            HarmonyEngineTargetCatalog.DrawScreenBuffer,
            HarmonyEngineTargetCatalog.DrawSplitScreen,
        };
        draw.Select(target => target.Member).Should().BeEquivalentTo(
            new[] { "Draw", "_draw", "renderScreenBuffer", "DrawSplitScreenWindow" });
        foreach (HarmonyEngineTarget target in draw)
            HarmonyEngineTargetCatalog.Resolve(target).Should().NotBeNull($"background mode patches {target.Id}");

        string source = RepositorySource("WindowModeManagement.cs");
        source.Should().Contain("SkipSplitScreenDrawPrefix", "a split-screen instance draws through its own entry");
        source.Should().Contain("continuing with full rendering",
            "and a patch that cannot be resolved says so instead of pretending the suppression is on");
    }

    /// <summary>The production file, found from the test binary's own location by CONTENT rather than by counting parents.</summary>
    private static string RepositorySource(string fileName)
    {
        for (DirectoryInfo? directory = new(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            string candidate = Path.Combine(directory.FullName, "integrations", "stardew", fileName);
            if (File.Exists(candidate)) return File.ReadAllText(candidate);
        }

        throw new DirectoryNotFoundException($"no integrations/stardew/{fileName} above {AppContext.BaseDirectory}");
    }

    private sealed class RecordingMonitor : IMonitor
    {
        public List<string> Messages { get; } = new();
        public bool IsVerbose => false;
        public void Log(string message, LogLevel level = LogLevel.Trace) => this.Messages.Add(message);
        public void LogOnce(string message, LogLevel level = LogLevel.Trace) => this.Messages.Add(message);
        public void VerboseLog(string message) => this.Messages.Add(message);
        public void VerboseLog(ref StardewModdingAPI.Framework.Logging.VerboseLogStringHandler message) { }
    }
}
