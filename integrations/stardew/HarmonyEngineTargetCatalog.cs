using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using HarmonyLib;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Menus;
using StardewValley.Network;
using StardewValley.WorldMaps;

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
/// <summary>How the engine exposes the member: methods, property setters, fields, or properties.</summary>
internal enum HarmonyEngineTargetKind
{
    Method,
    PropertySetter,
    Field,
    Property,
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

    internal static readonly HarmonyEngineTarget Game1MultiplayerField =
        new("game1.multiplayer", typeof(Game1), "multiplayer", NoParameters, "DriftAnchors_MultiplayerChatSeam_StillMatchesTargetVersion")
        {
            Kind = HarmonyEngineTargetKind.Field,
        };

    internal static readonly HarmonyEngineTarget Game1PlayerProperty =
        new("game1.player", typeof(Game1), "player", NoParameters, "AnOwnedUncustomizedFarmhand_GetsTheProfileTheEngineCustomizationWrites")
        {
            Kind = HarmonyEngineTargetKind.Property,
        };

    internal static readonly HarmonyEngineTarget MultiplayerStartServer =
        new("multiplayer.start_server", typeof(Multiplayer), "StartServer", NoParameters, "TargetSurface_UsesExactGameServerListAndLidgrenMembers");

    internal static readonly HarmonyEngineTarget IncomingMessageTypeProperty =
        new("incoming_message.message_type", typeof(IncomingMessage), "MessageType", NoParameters, "IncomingDispatchPublishesOnceWhenReceiveChatMessageRunsAndOnlyFallsBackWhenItDidNot")
        {
            Kind = HarmonyEngineTargetKind.Property,
        };

    internal static readonly HarmonyEngineTarget IncomingMessageSourceFarmerProperty =
        new("incoming_message.source_farmer", typeof(IncomingMessage), "SourceFarmer", NoParameters, "AReceivedLineBecomesAFactNamingTheSpeakerTheWordsAndTheClock")
        {
            Kind = HarmonyEngineTargetKind.Property,
        };

    internal static readonly HarmonyEngineTarget ChatMessageMakePlaintext =
        new("chat_message.make_plaintext", typeof(ChatMessage), "makeMessagePlaintext", new[] { typeof(List<ChatSnippet>), typeof(bool) }, "AReceivedLineBecomesAFactNamingTheSpeakerTheWordsAndTheClock");

    internal static readonly HarmonyEngineTarget ChatMessageSnippetsField =
        new("chat_message.snippets", typeof(ChatMessage), "message", NoParameters, "AReceivedLineBecomesAFactNamingTheSpeakerTheWordsAndTheClock")
        {
            Kind = HarmonyEngineTargetKind.Field,
        };

    internal static readonly HarmonyEngineTarget ToolTilesAffected =
        new("tool.tiles_affected", typeof(Tool), "tilesAffected", new[] { typeof(Vector2), typeof(int), typeof(Farmer) }, "APrecheckedFootprintIsTheOneTheHandlerWalks");

    /// <summary>
    /// The ONE point both of the engine's aim paths share: `Tool.beginUsing`, the milk pail and shears, and `Farmer.useTool`
    /// all ask it, and it answers the cursor's tile while the mouse was visible that frame and the facing tile otherwise.
    /// A managed swing aims here rather than steering `lastClick`, which only works on one of those two paths.
    /// </summary>
    internal static readonly HarmonyEngineTarget CharacterGetToolLocation =
        new(
            "character.get_tool_location",
            typeof(Character),
            "GetToolLocation",
            new[] { typeof(Vector2), typeof(bool) },
            "TheAimedSwingWorksTheRequestedTileOnBothEnginePathsAndOnADiagonal");

    internal static readonly HarmonyEngineTarget ShippingMenuOkClicked =
        new("shipping_menu.ok_clicked", typeof(ShippingMenu), "okClicked", NoParameters, "TheNightThatCrossedBehindTheEngineSummaryIsNotReadAsAnUnsettledOne");

    internal static readonly HarmonyEngineTarget LevelUpMenuCurrentSkill =
        new("level_up.current_skill", typeof(LevelUpMenu), "currentSkill", NoParameters, "TheTwoPairReadings_MustAgree")
        {
            Kind = HarmonyEngineTargetKind.Field,
        };

    internal static readonly HarmonyEngineTarget LevelUpMenuCurrentLevel =
        new("level_up.current_level", typeof(LevelUpMenu), "currentLevel", NoParameters, "TheTwoPairReadings_MustAgree")
        {
            Kind = HarmonyEngineTargetKind.Field,
        };

    internal static readonly HarmonyEngineTarget GameLocationGetFish =
        new(
            "location.get_fish",
            typeof(GameLocation),
            "getFish",
            new[] { typeof(float), typeof(string), typeof(int), typeof(Farmer), typeof(double), typeof(Vector2), typeof(string) },
            "EveryLocationClassTheEngineShipsIsClassifiedByItsOwnMetadata");

    internal static readonly HarmonyEngineTarget GameLocationStartSleep =
        new("location.start_sleep", typeof(GameLocation), "startSleep", NoParameters, "TheAnswerIsTheEnginesOwnAcceptKeyOnce");

    /// <summary>
    /// The engine's frog spawner: the only method that adds a `Frog` to a location's own `critters`, whose only caller is
    /// `Object.cutWeed`. Observed so a critter that appears in her world can be one world fact
    /// (`Sensory/CritterArrivalProbe.cs`), not a snapshot layer.
    /// </summary>
    internal static readonly HarmonyEngineTarget GameLocationAddJumperFrog =
        new(
            "location.add_jumper_frog",
            typeof(GameLocation),
            "addJumperFrog",
            new[] { typeof(Vector2) },
            "TheFrogChannelIsTheEnginesOwnEntryPointAndItNeverRidesModMessaging");

    internal static readonly HarmonyEngineTarget FarmAddCrows =
        new(
            "farm.add_crows",
            typeof(Farm),
            "addCrows",
            NoParameters,
            "ACrowNightFixtureSpawnsARealCrowViaTheEnginesAddCrowsPath");

    internal static readonly HarmonyEngineTarget MapRegionGetLocationName =
        new("map_region.get_location_name", typeof(MapRegion), "GetLocationName", new[] { typeof(GameLocation) }, "Root_FlattensUnlabeledValleyAndGingerIslandContainers");

    internal static readonly HarmonyEngineTarget GameServerServersField =
        new("game_server.servers", typeof(GameServer), "servers", NoParameters, "TargetSurface_UsesExactGameServerListAndLidgrenMembers")
        {
            Kind = HarmonyEngineTargetKind.Field,
        };

    internal static readonly HarmonyEngineTarget LidgrenServerNativeField =
        new("lidgren_server.server", typeof(LidgrenServer), "server", NoParameters, "TargetSurface_UsesExactGameServerListAndLidgrenMembers")
        {
            Kind = HarmonyEngineTargetKind.Field,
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
        Game1MultiplayerField,
        Game1PlayerProperty,
        MultiplayerStartServer,
        IncomingMessageTypeProperty,
        IncomingMessageSourceFarmerProperty,
        ChatMessageMakePlaintext,
        ChatMessageSnippetsField,
        ToolTilesAffected,
        CharacterGetToolLocation,
        ShippingMenuOkClicked,
        LevelUpMenuCurrentSkill,
        LevelUpMenuCurrentLevel,
        GameLocationGetFish,
        GameLocationStartSleep,
        GameLocationAddJumperFrog,
        FarmAddCrows,
        MapRegionGetLocationName,
        GameServerServersField,
        LidgrenServerNativeField,
    };

    /// <summary>The engine method an entry names, or <c>null</c> when this build of Stardew does not have it.</summary>
    internal static MethodInfo? Resolve(HarmonyEngineTarget target) => target.Kind switch
    {
        HarmonyEngineTargetKind.PropertySetter => AccessTools.PropertySetter(target.Owner, target.Member),
        HarmonyEngineTargetKind.Method => target.Parameters.Length == 0
            ? AccessTools.Method(target.Owner, target.Member)
            : AccessTools.Method(target.Owner, target.Member, target.Parameters),
        _ => null,
    };

    /// <summary>The engine field an entry names, or <c>null</c> when this build of Stardew does not have it.</summary>
    internal static FieldInfo? ResolveField(HarmonyEngineTarget target) =>
        target.Kind == HarmonyEngineTargetKind.Field ? AccessTools.Field(target.Owner, target.Member) : null;

    /// <summary>The engine property an entry names, or <c>null</c> when this build of Stardew does not have it.</summary>
    internal static PropertyInfo? ResolveProperty(HarmonyEngineTarget target) =>
        target.Kind == HarmonyEngineTargetKind.Property ? AccessTools.Property(target.Owner, target.Member) : null;

    /// <summary>A property on the runtime type of a catalogued engine field (such as <c>LidgrenServer.server</c>).</summary>
    internal static PropertyInfo? ResolveFieldTypeProperty(HarmonyEngineTarget fieldTarget, string propertyName) =>
        ResolveField(fieldTarget)?.FieldType.GetProperty(propertyName, BindingFlags.Instance | BindingFlags.Public);

    /// <summary>Any catalogued engine member regardless of kind, used by contract tests verifying presence against Stardew.</summary>
    internal static MemberInfo? ResolveMember(HarmonyEngineTarget target) => target.Kind switch
    {
        HarmonyEngineTargetKind.Field => ResolveField(target),
        HarmonyEngineTargetKind.Property => ResolveProperty(target),
        _ => Resolve(target),
    };

    /// <summary>Resolves a catalogued method on a specific runtime derived type (or its base chain when private).</summary>
    internal static MethodInfo? ResolveHierarchyMethod(Type runtimeType, HarmonyEngineTarget target)
    {
        Type? current = runtimeType;
        while (current is not null)
        {
            MethodInfo? method = target.Parameters.Length == 0
                ? AccessTools.DeclaredMethod(current, target.Member)
                : AccessTools.DeclaredMethod(current, target.Member, target.Parameters);
            if (method is not null) return method;
            current = current.BaseType;
        }
        return null;
    }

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

    /// <summary>Every virtual override declared by subclasses of <paramref name="target"/>'s owner in the engine assembly.</summary>
    internal static IEnumerable<MethodInfo> ResolveOverrides(HarmonyEngineTarget target)
    {
        foreach (Type candidate in target.Owner.Assembly.GetTypes())
        {
            if (!target.Owner.IsAssignableFrom(candidate) || candidate == target.Owner) continue;
            MethodInfo? declared = AccessTools.DeclaredMethod(candidate, target.Member);
            if (declared is not null && declared.GetBaseDefinition() != declared) yield return declared;
        }
    }
}
