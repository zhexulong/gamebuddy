using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using HarmonyLib;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

/// <summary>
/// Every engine member this Mod reaches into, declared once.
///
/// <para>
/// WHY A CATALOGUE. A Harmony target is resolved by reflection at runtime, so a rename in Stardew disables a feature inside a
/// <c>try</c> and never crashes - the failure mode is "the feature is quietly absent". Before this table the members were
/// string literals scattered across four files, and the gate that guarded them could only search test text for those strings
/// (measured 2026-12-06: a comment naming a member satisfied it, and a word like <c>Draw</c> collided with every test in the
/// tree).
/// </para>
/// <para>
/// ONE ENTRY, THREE CONSEQUENCES. <see cref="All"/> is the population the real-assembly contract test resolves against the
/// shipped Stardew DLL; <see cref="Resolve"/> is the only way production code obtains a target; and
/// <see cref="InvariantTest"/> names the test that says what the patch is for, so a member cannot enter the table unnamed.
/// </para>
/// </summary>
/// <summary>How the engine exposes the member: most are methods, and `Farmer.CanMove` is a property setter.</summary>
internal enum HarmonyEngineTargetKind
{
    Method,
    PropertySetter,
}

internal sealed record HarmonyEngineTarget(
    string Id,
    Type Owner,
    string Member,
    Type[] Parameters,
    string InvariantTest)
{
    internal HarmonyEngineTargetKind Kind { get; init; } = HarmonyEngineTargetKind.Method;
}

internal static class HarmonyEngineTargetCatalog
{
    /// <summary>An overload with no parameters: stated once so the entries below read as members, not as arrays.</summary>
    private static readonly Type[] NoParameters = Array.Empty<Type>();

    internal static readonly HarmonyEngineTarget ChatSubmit =
        new("chat.submit", typeof(ChatBox), "textBoxEnter", new[] { typeof(string) }, "BothTheArrivalAndTheDispatchOfALobbyLineArePatched");

    internal static readonly HarmonyEngineTarget ChatSubmitFromBox =
        new("chat.submit_from_box", typeof(ChatBox), "textBoxEnter", new[] { typeof(TextBox) }, "BothTheArrivalAndTheDispatchOfALobbyLineArePatched");

    internal static readonly HarmonyEngineTarget ChatActivate =
        new("chat.activate", typeof(ChatBox), "activate", NoParameters, "ARefusedDraftIsRestoredWhenThePlayerOpensTheBoxAgain");

    internal static readonly HarmonyEngineTarget LobbyLineReceived =
        new(
            "multiplayer.receive_chat",
            typeof(Multiplayer),
            "receiveChatMessage",
            new[] { typeof(Farmer), typeof(long), typeof(LocalizedContentManager.LanguageCode), typeof(string) },
            "BothTheArrivalAndTheDispatchOfALobbyLineArePatched");

    internal static readonly HarmonyEngineTarget LobbyPacketDispatched =
        new("multiplayer.dispatch", typeof(Multiplayer), "processIncomingMessage", NoParameters, "BothTheArrivalAndTheDispatchOfALobbyLineArePatched");

    internal static readonly HarmonyEngineTarget Draw =
        new("draw.frame", typeof(Game1), "Draw", new[] { typeof(GameTime) }, "BothHalvesOfTheEnginesDrawArePatchedForABackgroundInstance");

    internal static readonly HarmonyEngineTarget DrawInternal =
        new(
            "draw.internal",
            typeof(Game1),
            "_draw",
            new[] { typeof(GameTime), typeof(Microsoft.Xna.Framework.Graphics.RenderTarget2D) },
            "BothHalvesOfTheEnginesDrawArePatchedForABackgroundInstance");

    internal static readonly HarmonyEngineTarget DrawScreenBuffer =
        new("draw.screen_buffer", typeof(Game1), "renderScreenBuffer", new[] { typeof(Microsoft.Xna.Framework.Graphics.RenderTarget2D) },
            "BothHalvesOfTheEnginesDrawArePatchedForABackgroundInstance");

    internal static readonly HarmonyEngineTarget DrawSplitScreen =
        new("draw.split_screen", typeof(Game1), "DrawSplitScreenWindow", NoParameters, "BothHalvesOfTheEnginesDrawArePatchedForABackgroundInstance");

    internal static readonly HarmonyEngineTarget LoopUpdate =
        new("loop.update", typeof(Game1), "Update", new[] { typeof(GameTime) }, "TheEngineLoopProbeCountsTheFramesTheGameActuallyRuns");

    internal static readonly HarmonyEngineTarget EmotePerformed =
        new("body.emote", typeof(Farmer), "performPlayerEmote", new[] { typeof(string) }, "EveryBodyHoldSiteNamesAnEngineMemberThatExists");

    internal static readonly HarmonyEngineTarget TouchActionPerformed =
        new(
            "body.touch_action",
            typeof(GameLocation),
            "performTouchAction",
            new[] { typeof(string[]), typeof(Vector2) },
            "EveryBodyHoldSiteNamesAnEngineMemberThatExists");

    internal static readonly HarmonyEngineTarget EmoteSelectorCleanup =
        new("body.emote_cleanup", typeof(StardewValley.Menus.EmoteSelector), "cleanupBeforeExit", NoParameters, "EveryBodyHoldSiteNamesAnEngineMemberThatExists");

    /// <summary>`Farmer.CanMove` is a PROPERTY, and the probe holds the body by its setter.</summary>
    internal static readonly HarmonyEngineTarget CanMoveSetter =
        new("body.can_move", typeof(Farmer), "CanMove", NoParameters, "EveryBodyHoldSiteNamesAnEngineMemberThatExists")
        {
            Kind = HarmonyEngineTargetKind.PropertySetter,
        };

    internal static readonly IReadOnlyList<HarmonyEngineTarget> All = new[]
    {
        ChatSubmit,
        ChatSubmitFromBox,
        ChatActivate,
        LobbyLineReceived,
        LobbyPacketDispatched,
        Draw,
        DrawInternal,
        DrawScreenBuffer,
        DrawSplitScreen,
        LoopUpdate,
        EmotePerformed,
        TouchActionPerformed,
        EmoteSelectorCleanup,
        CanMoveSetter,
    };

    /// <summary>The engine method an entry names, or <c>null</c> when this build of Stardew does not have it.</summary>
    internal static MethodInfo? Resolve(HarmonyEngineTarget target) => target.Kind switch
    {
        HarmonyEngineTargetKind.PropertySetter => AccessTools.PropertySetter(target.Owner, target.Member),
        _ => target.Parameters.Length == 0
            ? AccessTools.Method(target.Owner, target.Member)
            : AccessTools.Method(target.Owner, target.Member, target.Parameters),
    };

    /// <summary>
    /// The resolved methods as one sequence, for a caller that must install only when EVERY target exists: a half-installed
    /// patch set is a feature that works sometimes.
    /// </summary>
    internal static bool TryResolveAll(
        IEnumerable<HarmonyEngineTarget> targets,
        out Dictionary<string, MethodInfo> resolved,
        out string missingId)
    {
        resolved = new Dictionary<string, MethodInfo>(StringComparer.Ordinal);
        foreach (HarmonyEngineTarget target in targets)
        {
            MethodInfo? method = Resolve(target);
            if (method is null)
            {
                missingId = target.Id;
                return false;
            }
            resolved[target.Id] = method;
        }
        missingId = string.Empty;
        return true;
    }

    /// <summary>Every parameter name the engine declares for an entry, in order: what a Harmony prefix binds by.</summary>
    internal static string[] ParameterNames(HarmonyEngineTarget target) =>
        Resolve(target)?.GetParameters().Select(parameter => parameter.Name ?? string.Empty).ToArray() ?? Array.Empty<string>();
}
