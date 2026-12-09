using System.Diagnostics;
using System.Reflection;
using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Navigation;
using GameBuddy.Stardew.Handlers;
using GameBuddy.Stardew.Sensory;
using HarmonyLib;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewModdingAPI.Utilities;
using StardewValley;
using StardewValley.Menus;
using StardewValley.Tools;

namespace GameBuddy.Stardew;

/// <summary>
/// Embodiment entry point. State is isolated per local split-screen player.
/// The configured PlayerId selects the one real local Farmhand GameBuddy may
/// control; no state is created for the human player's screen.
/// </summary>
public sealed partial class ModEntry : Mod
{

    /// <summary>
    /// Service the bridge while an exclusive body owner (a probe or the sleep lifecycle) holds the actor.
    ///
    /// The exclusive gates used to <c>return</c> before the drain, which DEADLOCKED the night: the sleep lifecycle
    /// waits for <c>DayStarted</c>, <c>DayStarted</c> needs the end-of-night menus closed, and the menu holding it
    /// (<c>LevelUpMenu</c>, pushed by the same call site as the settlement menu) can only be closed by a BRIDGE
    /// REQUEST. With the pipe undrained that request was never answered, so the lifecycle waited on a step only it
    /// could unblock - measured 2026-10-17 on run g17: the lifecycle repeated
    /// <c>still in AwaitingDayStart</c> while <c>menu=LevelUpMenu</c> stayed open and every <c>respond_level_up</c>
    /// (the harness's own, and the companion's) came back <c>bridge_connect_deadline_exceeded</c>.
    ///
    /// Ownership of the ACTOR is untouched: this pumps the connection and the execution state machine, so a request
    /// that wants the body is refused by the body owner exactly as before - as a receipt, never as silence.
    ///
    /// The execution state machine and its answered parks travel together here exactly as they do on a full tick: the
    /// pump resolves a parked wait, and the response it minted for that wait must reach the transport on the SAME tick
    /// or the answer waits for a tick this gate may never let through (the cross-day night is made of nothing else).
    /// </summary>
    private void PumpBridgeWhileBodyOwned()
    {
        ScreenEmbodimentState state = this.GetEmbodimentState();
        this.ObserveBridgeGeneration(state);
        this.ObserveNativeChatPipeDeliveries(state);
        this.ObserveNavigationPipeDeliveries(state);
        this.ObserveExecutionResponsePipeDeliveries(state);
        this.ObserveTerminalReceiptDeliveries(state);
        this.DrainLocalPipeBridge(state);
        this.LogNativeLocalPipelineHeartbeat();
        state.Executions?.Update();
        this.DeliverHeldExecutionResponses(state);
    }

    /// <summary>
    /// Launcher-injected per-launch generation for the formal AI Farmhand
    /// client role. Only valid for farmhand_client topology; absent or invalid
    /// for other roles. The value is an opaque 1-128 character string matching
    /// BridgeProtocol.IsOpaqueId. It is never read from config.json, operator
    /// config, or any persisted file.
    /// </summary>
    internal const string LaunchGenerationEnvironmentVariableName = "GAMEBUDDY_STARDEW_LAUNCH_GENERATION";

    /// <summary>
    /// Pure, stateless derivation of the bridge runtime attestation from
    /// the caller's topology booleans and a nullable environment variable.
    /// Returns null with a non-null reasonCode when the pair is invalid;
    /// returns the attestation and null reasonCode on success.
    /// The formal client role requires a valid opaque generation; native
    /// local fixture and unattested roles ignore the env value and always
    /// produce null generation. Contradictory booleans (both true) fail closed.
    /// </summary>
    internal static BridgeRuntimeAttestation? TryCreateRuntimeAttestation(
        bool formalClientConfigured,
        bool nativeLocalFixture,
        string? launchGenerationEnvironmentVariable,
        out string? reasonCode)
    {
        if (formalClientConfigured && nativeLocalFixture)
        {
            reasonCode = "contradictory_topology_booleans";
            return null;
        }

        if (formalClientConfigured)
        {
            if (string.IsNullOrEmpty(launchGenerationEnvironmentVariable) || !BridgeProtocol.IsOpaqueId(launchGenerationEnvironmentVariable))
            {
                reasonCode = "launch_generation_unavailable";
                return null;
            }
            reasonCode = null;
            return new BridgeRuntimeAttestation("farmhand_client", launchGenerationEnvironmentVariable);
        }

        if (nativeLocalFixture)
        {
            reasonCode = null;
            return new BridgeRuntimeAttestation("native_local_fixture", null);
        }

        reasonCode = null;
        return BridgeRuntimeAttestation.Default;
    }
    // Legacy split-screen fixture state. The formal AI client uses a single per-client state.
    private readonly PerScreen<ScreenEmbodimentState> screenStates = new(() => new ScreenEmbodimentState());
    private readonly ScreenEmbodimentState formalState = new();
    private ModConfig config = new();
    private HostFarmhandProvisioner? hostFarmhandProvisioner;
    private FarmhandProvisioner? farmhandProvisioner;
    private SleepAndAdvanceDayLifecycle? sleepLifecycle;
    private bool sleepLifecycleRejected;
    private readonly HostPlayerScriptPump hostPlayerScriptPump = new();
    private bool embodimentInitialized;
    private bool hostRoleConfigured;
    private bool provisioningConfigurationRejected;
    private bool farmhandProvisioningTerminal;
    private bool hostAutomationStarted;
    private bool hostAutomationServerStarted;
    private bool hostAutomationTerminal;
    private long hostAutomationDeadlineUnixMs;
    /// <summary>Counts `UpdateTicking` — the event BEFORE `UpdateTicked` — so a host whose update handler goes silent can be told apart from a host whose game loop stopped.</summary>
    private long tickingCounter;
    private LiveGameLocaleWait? hostAutomationLocaleWait;
    private long nextFarmhandProvisionerAttemptAtMs;
    private bool nativeSaveMenuOpened;
    private bool hostAutomationObservedAiClient;
    private bool hostAutomationObservedAiClientExit;
    private bool nativeLocalPlayerFixtureStarted;
    private bool nativeLocalPlayerFixtureInitialized;
    private bool nativeLocalPlayerFixtureTerminal;
    private long nativeLocalPlayerFixtureDeadlineUnixMs;
    private LiveGameLocaleWait? nativeLocalPlayerFixtureLocaleWait;

    private bool nativeLocalPlayerFixtureBootstrapInvoked;
    private bool nativeLocalPlayerFixtureBootstrapTerminal;
    private WorldCreationBootstrap? worldCreationBootstrap;
    private CompanionSessionHosting? companionSessionHosting;
    private NativeLocalFeedFixturePending? nativeLocalFeedFixturePending;
    private NativeLocalCollectAnimalProductFixturePending? nativeLocalCollectAnimalProductFixturePending;
    private NativeLocalClearHoeDirtFixturePending? nativeLocalClearHoeDirtFixturePending;
    private NativeLocalUseObeliskFixturePending? nativeLocalUseObeliskFixturePending;
    private NativeLocalDigArtifactSpotFixturePending? nativeLocalDigArtifactSpotFixturePending;
    private NativeLocalPlaceCrabPotFixturePending? nativeLocalPlaceCrabPotFixturePending;
    private NativeLocalBaitCrabPotFixturePending? nativeLocalBaitCrabPotFixturePending;
    private bool nativeChatObservationInstalled;
    private bool nativeChatStopCommandRegistered;
    private static ModEntry? nativeChatIngressOwner;
    /// <summary>
    /// The screen whose client observes the lobby's chat RECEPTION, set only by
    /// <see cref="InstallMultiplayerChatReception"/>. A static because Harmony's prefix is static and the engine hands it
    /// no context; the funnel re-checks that the screen it lands on is the configured AI Farmhand.
    /// </summary>
    private static ModEntry? multiplayerChatReceptionOwner;
    private static long multiplayerChatReceptionSourceId;

    /// <summary>The Harmony instance that owns the chat patches, kept alive for the process's life.</summary>
    private static Harmony? chatReceptionHarmony;

    // Presentation only: a client shows the companion's lines it has heard about, and forgets them on their own clock.
    private readonly CompanionBubbleBoard companionBubbles = new();
    /// <summary>
    /// The player's refused lines, oldest first, waiting for the key press that makes one visible again.
    ///
    /// <para>
    /// MEASURED BY REVIEW 2026-12-06: this was ONE string, so a player who sent two sentences into a broken channel kept only
    /// the second - the first refusal's sentence was overwritten before the box was ever reopened. A bounded queue hands back
    /// the FIRST sentence lost (the one they have been waiting longest to retype) and keeps the rest for the next press.
    /// </para>
    /// </summary>
    private readonly Queue<string> refusedNativeChatDrafts = new();

    /// <summary>How many refused sentences are worth keeping: more than a player types into one broken channel.</summary>
    private const int RefusedNativeChatDraftLimit = 8;

    /// <summary>
    /// The lines this half handed to the pipe, kept until the companion's client either takes them or refuses them.
    ///
    /// <para>
    /// MEASURED BY REVIEW 2026-12-06: this was ONE slot, replaced by every new line - so a player who typed twice while the
    /// bridge was reconnecting lost the first sentence and its notice when the first rejection arrived after the second
    /// submission. A rejection names its control id, so a small bounded ring keeps each sentence with its own identity.
    /// </para>
    /// </summary>
    private readonly Queue<PendingPlayerInput> pendingPlayerInputs = new();

    /// <summary>How many un-answered lines are worth keeping: more than a player types inside one reconnecting second.</summary>
    private const int PendingPlayerInputLimit = 8;
    private readonly CompanionStatusBoard companionStatus = new();
    private readonly CompanionStatusCapsule companionStatusCapsule = new();
    private bool companionPresentationFailureLogged;
    private int companionCapsuleLoggedVersion = -1;
    private CompanionConnection companionPeerConnection = CompanionConnection.AwaitingFarmhand;
    private long companionBoundFarmhandId;
    private bool companionPeerSeenConnected;
    private StardewSalientEventHooks? salientEventHooks;
    private NpcDialoguePager? npcDialoguePager;
    private ModalTransitionObserver? modalTransitionObserver;
    private readonly ISalientEventFilter salientEventFilter = new SalientEventFilter();

    /// <summary>The card's hook table for this world, and the debounce table that belongs to it. Empty until the Host
    /// pushes one, which is why a world whose card declares no hooks never scans.</summary>
    private readonly Sensory.CompanionHookScan behaviourHookScan = new();

    public override void Entry(IModHelper helper)
    {
        // The ONE config.json read. It is startup state and stays: a policy the player set while the
        // game was closed cannot arrive as a message, because there was no pipe to deliver it on, so
        // the file is the only path for it. After this line the document is never re-read - a live
        // change arrives as a `farmhand_action_policy_request` frame (`HandleFarmhandActionPolicy`),
        // which is the same payload the Host's own projection writes here. `config.json` remains the
        // Mod's own write target (`PersistVerifiedFarmhandScope`), which is why the pushed policy is
        // never copied into `this.config`: this field keeps describing what is on disk.
        this.config = helper.ReadConfig<ModConfig>();
        // One Perfetto trace per run, next to the SMAPI log. Created before anything else so the first span of a
        // run is not missing, and owned by a timer thread that keeps flushing even when the tick stops returning.
        this.traceRecorder = new ModTraceRecorder(
            Constants.LogDir,
            DateTime.Now.ToString("yyyyMMdd-HHmmss", System.Globalization.CultureInfo.InvariantCulture),
            this.Monitor);
        this.Monitor.Log($"GameBuddy is writing its span trace to {this.traceRecorder.FilePath}.", LogLevel.Info);
        // The engine-loop probe installs unconditionally and owns its own Harmony instance: it answers whether the
        // engine's own per-frame update still runs during a freeze, so it may not be gated behind the feature it is
        // helping to debug. Its first placement was inside the native-chat ingress block, which is guarded, and the
        // counter then honestly read zero because nothing had been patched.
        EngineLoopProbe.TryInstall(new Harmony(this.ModManifest.UniqueID + ".engine-loop"), this.Monitor);
        // The body-hold probe: a Harmony postfix on the engine's own `Farmer.CanMove` setter, so a write nobody declared
        // arrives with a frame on it instead of as an absence. MEASURED `round88`: five minutes of stopped game clock were
        // reported 29 times as `held_by=stalled_with_no_holder:CanMove`, and nothing in any artifact named the writer.
        string? bodyHoldFailure = BodyHoldProbe.TryInstall(
            new Harmony(this.ModManifest.UniqueID + ".body-hold"),
            line => this.Monitor.Log(line, LogLevel.Warn));
        if (bodyHoldFailure is not null)
            this.Monitor.Log($"GameBuddy body-hold probe not installed: {bodyHoldFailure}", LogLevel.Warn);
        this.salientEventHooks = new StardewSalientEventHooks(
            helper.Events,
            this.salientEventFilter,
            () => this.TryGetAiState(out ScreenEmbodimentState state) ? state.BridgeSession : null,
            () => this.TryGetAiState(out ScreenEmbodimentState state) ? state.BridgeSession?.Scope : null,
            this.Monitor);
        // The critter channel: a critter the engine puts into her own world is one world fact, observed where the engine
        // makes one (`GameLocation.addJumperFrog`) rather than by scanning `critters` every frame. A probe whose target
        // moved says so, because its silent absence is otherwise indistinguishable from a world with no frogs in it.
        string? critterArrivalFailure = CritterArrivalProbe.TryInstall(
            new Harmony(this.ModManifest.UniqueID + ".critter-arrival"),
            (location, tileX, tileY, species, disturbedBy) =>
            {
                this.salientEventHooks?.OnCritterArrived(location, tileX, tileY, species, disturbedBy);
                // The OTHER side's world gets the frog too: the fact above is a statement about this world and travels on
                // the bridge, this is the entity itself and travels on the mod-message channel.
                CritterPresentationSync.Broadcast(this.Helper.Multiplayer, this.ModManifest, location, tileX, tileY, species);
            },
            this.Monitor);
        if (critterArrivalFailure is not null)
            this.Monitor.Log($"GameBuddy critter-arrival observation not installed: {critterArrivalFailure}", LogLevel.Warn);
        // THE ONE PLACE THAT DECIDES WHICH TILE AN ANIMATED TOOL USE WORKS. A swing takes no tile argument: the engine asks
        // `GetToolLocation`, whose answer is the cursor's tile when the mouse was visible and the facing tile otherwise. Steering
        // that with `lastClick` only works on one of the two paths (measured `bdc21ca6`: 5 of 22 `till_soil` receipts spent
        // stamina and tilled nothing at the requested tile), so the managed swing answers the call itself while it is armed and
        // gives the engine's own answer back the moment the swing ends.
        string? managedSwingFailure = ManagedToolSwingProbe.TryInstall(
            new Harmony(this.ModManifest.UniqueID + ".managed-swing"),
            line => this.Monitor.Log(line, LogLevel.Info));
        if (managedSwingFailure is not null)
            this.Monitor.Log($"GameBuddy managed tool swing not installed: {managedSwingFailure}", LogLevel.Warn);
        this.npcDialoguePager = new NpcDialoguePager(this.Monitor);
        this.modalTransitionObserver = new ModalTransitionObserver(this.Monitor);
        helper.Events.GameLoop.GameLaunched += this.OnGameLaunched;
        helper.Events.GameLoop.SaveLoaded += this.OnSaveLoaded;
        helper.Events.GameLoop.UpdateTicked += this.OnUpdateTicked;
        // A SECOND EVENT'S COUNTER, so "the host stopped ticking" can be separated from "this handler stopped being raised".
        // `multiplayer-loop-e36222b1` measured the host's update handler entering 95 times in a run whose engine was neither paused
        // nor in a menu, while the client's identical code entered it 15 480 times; a second event that keeps counting names SMAPI's
        // handler removal, and one that also stops names the game loop itself.
        helper.Events.GameLoop.UpdateTicking += (_, _) =>
        {
            long ticking = Interlocked.Increment(ref this.tickingCounter);
            if (ticking <= 500 || ticking % 600 == 0)
                this.PublishTickHeartbeat(ticking);
        };
        helper.Events.GameLoop.DayStarted += this.OnDayStarted;
        helper.Events.Player.Warped += this.OnWarped;
        helper.Events.GameLoop.Saving += this.OnSaving;
        helper.Events.GameLoop.Saved += this.OnSaved;
        helper.Events.GameLoop.ReturnedToTitle += this.OnReturnedToTitle;
        helper.Events.Multiplayer.ModMessageReceived += this.OnModMessageReceived;
        helper.Events.Multiplayer.PeerConnected += this.OnPeerConnected;
        helper.Events.Multiplayer.PeerDisconnected += this.OnPeerDisconnected;
        helper.Events.Display.RenderedWorld += this.OnRenderedWorld;
        helper.Events.Display.RenderedHud += this.OnRenderedHud;
        // The declared slot travels into the Mod's own log: the draw site is an event subscription, so nothing in a live
        // run's log would otherwise say which engine passes a companion line is drawn over (see CompanionBubbleSlot).
        this.Monitor.Log($"[companion-bubble] slot={CompanionBubbleSlot}", LogLevel.Trace);
        // The capsule declares its own slot beside its own subscription; it is a different pass on purpose, and a run's log
        // has to be able to tell which of the two drew a frame.
        this.Monitor.Log(
            $"[companion-capsule] declared;slot={CompanionStatusCapsuleSlot}"
            + $";hostRole={this.hostRoleConfigured}"
            + $";provisioner={this.hostFarmhandProvisioner is not null}",
            LogLevel.Trace);

        helper.ConsoleCommands.Add("gamebuddy_farmhands", "List authoritative local-co-op player and Farmhand identities without changing game state.", this.FarmhandsCommand);
        helper.ConsoleCommands.Add("gamebuddy_status", "Print the configured AI Farmhand's authoritative snapshot on its local screen.", this.StatusCommand);
        // Fixture console mechanics are registered only under an explicit valid
        // NativeLocalPlayerFixture admission. Handlers additionally revalidate
        // the same admission on the game thread before executing, so a stale or
        // forged registration can never run outside the fixture.
        if (this.config.NativeLocalPlayerFixture is { IsValid: true })
        {
            helper.ConsoleCommands.Add("gamebuddy_move_fixture", "Phase 1 local-only movement fixture: gamebuddy_move_fixture <tile-x> <tile-y> <request-id>.", this.MoveFixtureCommand);
            helper.ConsoleCommands.Add("gamebuddy_equip_tool_fixture", "Phase 1 local-only native mechanic fixture: gamebuddy_equip_tool_fixture <inventory-slot> <request-id>.", this.EquipToolFixtureCommand);
            helper.ConsoleCommands.Add("gamebuddy_cancel", "Cancel the active local AI Farmhand GameBuddy execution.", this.CancelCommand);
        }

        this.Monitor.Log("GameBuddy Stardew Integration loaded; formal attachment requires a signed manifest and native Farmhand identity match.", LogLevel.Info);
    }

    private void InstallNativeChatIngress()
    {
        if (this.config.HostFarmhandProvisioning is not { IsValid: true } host
            || !NativeChatIngressPolicy.CanInstallForHostRole(this.hostRoleConfigured, this.hostFarmhandProvisioner is not null)
            || !NativeChatIngressPolicy.IsSupportedRuntime(
                Game1.version,
                Game1.versionBuildNumber,
                Constants.ApiVersion.ToString()))
        {
            this.nativeChatObservationInstalled = false;
            this.nativeChatStopCommandRegistered = false;
            nativeChatIngressOwner = null;
            this.Monitor.Log("GameBuddy disabled native chat ingress: target_game_or_smapi_version_mismatch.", LogLevel.Error);
            return;
        }
        MethodInfo? textSubmitTarget;
        MethodInfo? textSubmitPostfix;
        MethodInfo? textBoxDelegateTarget;
        MethodInfo? textBoxDelegatePostfix;
        MethodInfo? chatActivateTarget;
        MethodInfo? chatActivatePostfix;
        try
        {
            textSubmitTarget = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.ChatSubmit);
            textSubmitPostfix = AccessTools.Method(typeof(ModEntry), nameof(NativeChatTextBoxEnterPostfix));
            textBoxDelegateTarget = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.ChatSubmitFromBox);
            textBoxDelegatePostfix = AccessTools.Method(typeof(ModEntry), nameof(NativeChatTextBoxEnterDelegatePrefix));
            chatActivateTarget = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.ChatActivate);
            chatActivatePostfix = AccessTools.Method(typeof(ModEntry), nameof(NativeChatActivatePostfix));
            if (textSubmitTarget is null || textSubmitPostfix is null || textBoxDelegateTarget is null
                || textBoxDelegatePostfix is null
                || chatActivateTarget is null || chatActivatePostfix is null
                || !NativeChatIngressPolicy.IsTextSubmitPostfix(
                    textSubmitTarget.DeclaringType?.FullName,
                    textSubmitTarget.Name,
                    textSubmitTarget.GetParameters().Select(parameter => parameter.ParameterType).ToArray(),
                    textSubmitTarget.GetParameters().Select(parameter => parameter.Name).ToArray(),
                    isPostfix: true)
                || !NativeChatIngressPolicy.IsTextBoxDelegatePrefix(
                    textBoxDelegateTarget.DeclaringType?.FullName,
                    textBoxDelegateTarget.Name,
                    textBoxDelegateTarget.GetParameters().Select(parameter => parameter.ParameterType).ToArray(),
                    textBoxDelegateTarget.GetParameters().Select(parameter => parameter.Name).ToArray(),
                    isPrefix: true))
                throw new MissingMethodException("ChatBox.textBoxEnter(string/TextBox)");
        }
        catch (Exception exception)
        {
            this.nativeChatObservationInstalled = false;
            this.nativeChatStopCommandRegistered = false;
            nativeChatIngressOwner = null;
            this.Monitor.Log($"GameBuddy disabled native chat text observation: lookup_failed ({exception.GetType().Name}).", LogLevel.Error);
            return;
        }
        try
        {
            Harmony harmony = new(this.ModManifest.UniqueID + ".native-chat-ingress");
            harmony.Patch(textSubmitTarget, postfix: new HarmonyMethod(textSubmitPostfix));
            harmony.Patch(textBoxDelegateTarget, prefix: new HarmonyMethod(textBoxDelegatePostfix));
            // The player's own door onto a closed box: `activate` blanks the box before anything can draw, so a draft that
            // has to survive a press of T is written after it.
            harmony.Patch(chatActivateTarget, postfix: new HarmonyMethod(chatActivatePostfix));

            nativeChatIngressOwner = this;
            this.nativeChatObservationInstalled = true;
            this.Monitor.Log("GameBuddy enabled native chat text observation.", LogLevel.Info);
        }
        catch (Exception exception)
        {
            this.nativeChatObservationInstalled = false;
            this.nativeChatStopCommandRegistered = false;
            nativeChatIngressOwner = null;
            this.Monitor.Log($"GameBuddy disabled native chat text observation: patch_failed ({exception.GetType().Name}).", LogLevel.Error);
            return;
        }
        if (ChatCommands.Exists("stop"))
        {
            this.nativeChatStopCommandRegistered = false;
            this.Monitor.Log("GameBuddy disabled native /stop: command_registration_conflict (CommandNameConflict).", LogLevel.Error);
            return;
        }
        try
        {
            ChatCommands.Register("stop", this.StopChatCommand, _ => "Stop the bound GameBuddy Farmhand.", multiplayerOnly: true);
            this.nativeChatStopCommandRegistered = true;
            this.Monitor.Log("GameBuddy enabled native /stop control.", LogLevel.Info);
        }
        catch (Exception exception)
        {
            this.nativeChatStopCommandRegistered = false;
            this.Monitor.Log($"GameBuddy disabled native /stop: command_registration_failed ({exception.GetType().Name}).", LogLevel.Error);
        }
    }

    /// <summary>
    /// Install the AI Farmhand client's own chat RECEPTION hook. Installed only where a companion has a screen (the
    /// formal AI-client role): the Host's player reads their own lines on their own screen and needs no observation, and
    /// `hostRoleConfigured` builds no bridge at all (`ModEntry.cs` returns early for that role).
    ///
    /// <para>
    /// THE METHOD IS THE ENGINE'S <c>Multiplayer.receiveChatMessage</c> AND THE PATCH IS A PREFIX, both on purpose. That
    /// method is where a received chat message becomes a fact on this client (`Multiplayer.processIncomingMessage` case 10,
    /// <c>Multiplayer.cs:1649-1656</c>); the chat box is written only INSIDE its own <c>if (Game1.chatBox != null)</c>
    /// guard (<c>:1153</c>), and a client that joined a hosted world never ran <c>Game1.loadForNewGame</c>
    /// (<c>Game1.cs:3362</c>) - so hooking the box would be a second hook that never fires. A prefix also runs before the
    /// engine's word filter and its lobby-vs-private collapse, which is the raw line and the recipient this fact states.
    /// </para>
    ///
    /// <para>
    /// THE PARAMETER NAMES ARE CHECKED, NOT ASSUMED. Harmony binds a prefix's ordinary parameters by the TARGET's own
    /// parameter names, so the signature is verified here - type array and name order - and a build whose engine renamed
    /// them logs a named failure and installs nothing rather than binding a line to the wrong argument.
    /// </para>
    /// </summary>
    private void InstallMultiplayerChatReception()
    {
        MethodInfo? target;
        MethodInfo? prefix;
        try
        {
            target = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.LobbyLineReceived);
            prefix = AccessTools.Method(typeof(ModEntry), nameof(NativeMultiplayerReceiveChatPrefix));
            string[] names = HarmonyEngineTargetCatalog.ParameterNames(HarmonyEngineTargetCatalog.LobbyLineReceived);
            if (prefix is null
                || names.Length != 4
                || names[0] != "sourceFarmer"
                || names[1] != "recipientID"
                || names[2] != "language"
                || names[3] != "message")
                throw new MissingMethodException("Multiplayer.receiveChatMessage(Farmer sourceFarmer, long recipientID, LocalizedContentManager.LanguageCode language, string message)");
        }
        catch (Exception exception)
        {
            multiplayerChatReceptionOwner = null;
            this.Monitor.Log($"GameBuddy disabled multiplayer chat reception: lookup_failed ({exception.GetType().Name}).", LogLevel.Error);
            return;
        }
        try
        {
            Harmony harmony = chatReceptionHarmony ??= new(this.ModManifest.UniqueID + ".multiplayer-chat-reception");
            harmony.Patch(target, prefix: new HarmonyMethod(prefix));
            // EVERY OVERRIDE, NOT JUST THE BASE. `receiveChatMessage` is virtual because a subclass overrides it, and a prefix
            // on the base method is bypassed by a virtual call that lands on the override - measured 2026-11-26: the type-10
            // packet reached her client (the dispatcher prefix fired) and this prefix never ran. Patching each declaration on
            // every type that extends `Multiplayer` covers whichever one `Game1.multiplayer` actually is.
            int overrides = 0;
            foreach (MethodInfo declared in HarmonyEngineTargetCatalog.ResolveOverrides(HarmonyEngineTargetCatalog.LobbyLineReceived))
            {
                harmony.Patch(declared, prefix: new HarmonyMethod(prefix));
                overrides += 1;
            }
            if (overrides > 0)
                this.Monitor.Log($"GameBuddy multiplayer chat reception: also patched {overrides} override(s) of receiveChatMessage.", LogLevel.Info);
            // DID THE PACKET ARRIVE AT ALL? `Multiplayer.cs:1649-1655` dispatches a type-10 message to exactly the method the
            // prefix above watches, so "the prefix never ran" has one remaining meaning: the message never reached this
            // client. This second prefix sits on the dispatcher (`Multiplayer.processIncomingMessage`) and says whether a
            // type-10 packet was seen; without it, seventeen runs could not tell arrival from dispatch.
            MethodInfo? dispatch = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.LobbyPacketDispatched);
            MethodInfo? arrival = AccessTools.Method(typeof(ModEntry), nameof(NativeMultiplayerIncomingMessagePrefix));
            if (dispatch is not null && arrival is not null)
                harmony.Patch(
                    dispatch,
                    prefix: new HarmonyMethod(arrival),
                    postfix: new HarmonyMethod(AccessTools.Method(typeof(ModEntry), nameof(NativeMultiplayerIncomingMessagePostfix))));
            multiplayerChatReceptionOwner = this;
            this.Monitor.Log("GameBuddy enabled multiplayer chat reception: lobby lines other players send are published as multiplayer_chat facts.", LogLevel.Info);
        }
        catch (Exception exception)
        {
            multiplayerChatReceptionOwner = null;
            this.Monitor.Log($"GameBuddy disabled multiplayer chat reception: patch_failed ({exception.GetType().Name}).", LogLevel.Error);
        }
    }

    // Harmony binds ordinary prefix parameters by the TARGET's parameter name. The three this prefix asks for are the
    // engine's own names (`Multiplayer.cs:1151`), checked at install time by `InstallMultiplayerChatReception`, and the
    // message still travels to whatever presentation the engine gives it: a failure here costs the fact, never the chat.
    /// <summary>
    /// The chat reception, taken where the engine itself demonstrably arrives: message type 10 on this client.
    ///
    /// <para>
    /// WHY NOT <c>Multiplayer.receiveChatMessage</c>. It is patched (`enabled multiplayer chat reception` is logged) and the
    /// engine calls it from <c>case 10</c> (`Multiplayer.cs:1654`) - measured 2026-11-26 over nineteen runs, the prefix on it
    /// never ran while a prefix on the dispatcher did. So the fact is published from the point that fires, and the text is
    /// read from the engine's OWN sink (`ChatBox.messages` through its own <c>makeMessagePlaintext</c>) rather than by
    /// decoding the packet a second time in a second spelling.
    /// </para>
    /// </summary>
    private static void NativeMultiplayerIncomingMessagePrefix(object msg)
    {
        try
        {
            object? messageType = msg is null
                ? null
                : HarmonyEngineTargetCatalog.ResolveProperty(HarmonyEngineTargetCatalog.IncomingMessageTypeProperty)?.GetValue(msg);
            if (Convert.ToInt32(messageType ?? -1) != 10) return;
            // At prefix time the engine has not read the packet yet, so the sink still holds the PREVIOUS line; the postfix
            // below reads it once the engine has appended this one. THE COUNT IS THE HANDLE: "the last message" is not the same
            // message when the engine appends more than one inside the window, and reading the wrong one published `sourceId=0`
            // (run 76: `speaker unresolved;sourceId=0;known=241042845999473639,3191516598232555148`).
            // ONE LINE SAYS THE PACKET ARRIVED. Without it a run cannot tell "she never heard the human" from "her client never received it": runs 29-30 spoke three times
            // (`chat_sent` three times on the Host) and nothing on her side could confirm or deny arrival, because the only chat diagnostic was a state flag.
            multiplayerChatReceptionOwner?.Monitor.Log("GameBuddy chat packet arrived on this client (messageType=10).", LogLevel.Info);
            // The reception owns this dispatch's state; the Mod only tells it where the engine's sink stands right now.
            MultiplayerChatReception.BeginIncomingDispatch(Game1.chatBox?.messages?.Count ?? 0);
            // THE SENDER TRAVELS IN THE PACKET, and the sink line does not: measured 2026-11-26 (runs 76-77), every line read from
            // `ChatBox.messages` answered `sourceFarmerID=0` while two farmers were visible, so the speaker has to come from the
            // packet the engine is about to read - the presence layer's line is what a player sees, not what the wire said.
            object? packetSource = msg is null
                ? null
                : HarmonyEngineTargetCatalog.ResolveProperty(HarmonyEngineTargetCatalog.IncomingMessageSourceFarmerProperty)?.GetValue(msg);
            // THE ENGINE CARRIES THE FARMER, NOT AN ID: `IncomingMessage.SourceFarmer` (`Multiplayer.cs:638`), and the id it later
            // gives the chat line is that farmer's own `UniqueMultiplayerID` (`Multiplayer.cs:1161`). Measured 2026-11-26 (runs
            // 76-78): the reflected `sourceFarmerID` answered 0 on both the sink line and the packet, because no such member exists.
            multiplayerChatReceptionSourceId = packetSource is Farmer sender
                ? sender.UniqueMultiplayerID
                : Convert.ToInt64(packetSource ?? 0L);
        }
        catch
        {
            // A diagnostic never interrupts the engine's own dispatch.
        }
    }

    /// <summary>Read the line the engine just appended, and publish it.</summary>
    private static void NativeMultiplayerIncomingMessagePostfix()
    {
        if (!MultiplayerChatReception.TryConsumeIncomingFallback(out int sinkBaseline)) return;
        _ = sinkBaseline;
        try
        {
            System.Collections.IList? messages = Game1.chatBox?.messages;
            if (messages is null || messages.Count == 0) return;
            object last = messages[messages.Count - 1]!;
            FieldInfo? snippetsField = HarmonyEngineTargetCatalog.ResolveField(HarmonyEngineTargetCatalog.ChatMessageSnippetsField);
            string text = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.ChatMessageMakePlaintext) is null
                || snippetsField?.GetValue(last) is not List<ChatSnippet> snippets
                ? string.Empty
                : ChatMessage.makeMessagePlaintext(snippets, false);
            if (string.IsNullOrWhiteSpace(text)) return;
            long sourceId = multiplayerChatReceptionSourceId;
            // THE SPEAKER BY ID, over every farmer this screen can see: `GetPlayer(id, false)` answered null for the very
            // farmer who said the line (run 26 published it as `not_measured`).
            Farmer? source = sourceId == 0L
                ? null
                : Game1.getAllFarmers().FirstOrDefault(farmer => farmer.UniqueMultiplayerID == sourceId);
            multiplayerChatReceptionOwner?.PublishReceivedMultiplayerChat(source, Multiplayer.AllPlayers, text);
            // WHICH SIDE OF THE LOOKUP FAILED: a `sourceId` that read as 0 (the reflected field did not answer) and "no farmer has
            // this id" both publish `not_measured`, and only this line separates them (run 75).
            if (source is null)
                multiplayerChatReceptionOwner?.Monitor.Log(
                    $"GameBuddy multiplayer chat speaker unresolved;sourceId={sourceId};"
                    + $"known={string.Join(",", Game1.getAllFarmers().Select(farmer => farmer.UniqueMultiplayerID))}.",
                    LogLevel.Info);
        }
        catch
        {
            // Same containment: a fact is never worth the engine's chat.
        }
    }

    private static void NativeMultiplayerReceiveChatPrefix(Farmer sourceFarmer, long recipientID, string message)
    {
        try { multiplayerChatReceptionOwner?.PublishReceivedMultiplayerChat(sourceFarmer, recipientID, message); }
        catch
        {
            // Never interrupt native chat: the same containment the typing-path hook keeps.
        }
    }

    /// <summary>
    /// Publish one received lobby line as a world fact, on the one screen that is a companion. A screen that is not the
    /// configured AI Farmhand publishes nothing: on any other screen her session is not this fact's subject.
    /// </summary>
    private void PublishReceivedMultiplayerChat(Farmer? sourceFarmer, long recipientID, string? message)
    {
        // A LINE THAT REACHED THIS SCREEN IS NOT YET A FACT: measured 2026-11-26, her bridge carried no
        // `multiplayer_chat` at all while the Host said the line and both sides had the reception installed - so the
        // question is which of these two `return`s answered. One line per reception, naming the screen's role.
        if (!this.IsConfiguredAiScreen(out _, out _))
        {
            this.Monitor.Log(
                "GameBuddy multiplayer chat reception: this screen is not the configured AI Farmhand, so the line is not published.",
                LogLevel.Trace);
            return;
        }
        this.Monitor.Log(
            $"GameBuddy multiplayer chat reception: publishing a line from {(sourceFarmer is null ? "an unnamed farmer" : sourceFarmer.Name)} to the bridge.",
            LogLevel.Trace);
        MultiplayerChatReception.PublishReceived(this.GetEmbodimentState().BridgeSession, sourceFarmer, recipientID, message, this.Monitor);
    }

    private void OnGameLaunched(object? sender, GameLaunchedEventArgs e)
    {
        this.ApplyWindowModeInitial();
        this.Monitor.Log($"GameBuddy health: SMAPI lifecycle hooks are available for Stardew {Game1.version} / multiplayer {StardewValley.Multiplayer.protocolVersion}.", LogLevel.Trace);
        if (!this.config.HasValidActionPolicy)
        {
            this.provisioningConfigurationRejected = true;
            this.Monitor.Log("GameBuddy rejected Stardew Game Action policy: DeniedActions/DeniedActionFamilies must name registrations the Mod catalog defines, and ExperimentalActions may only name registrations whose lifecycle is experimental.", LogLevel.Error);
            return;
        }
        // Formal Player Host world creation is a production path and is armed
        // before (and independently of) any fixture branch: it is never gated by
        // the fixture-only GameBuddyFixture save-name checks.
        if (this.config.WorldCreation?.Enable == true)
        {
            if (this.config.WorldCreation is not { IsValid: true })
            {
                this.provisioningConfigurationRejected = true;
                this.Monitor.Log("GameBuddy rejected the formal Player Host WorldCreation configuration: a non-empty farm/player/favorite identity and CreateOnce are required.", LogLevel.Error);
                return;
            }
            this.worldCreationBootstrap = new WorldCreationBootstrap(
                this.config.WorldCreation,
                this.Monitor,
                // The player's single configured language, read through the same resolver the
                // companion presentation uses: the native entry waits until the live game locale
                // is that language instead of loading the world before Stardew applies it.
                liveLocaleWait: new LiveGameLocaleWait(
                    this.config.PresentationLocale,
                    WorldCreationBootstrap.LiveLocaleTimeoutSeconds * 1_000L,
                    live => NativeChatPresentationPolicy.IsSameLocale(this.config.PresentationLocale, live)));
            this.Monitor.Log("GameBuddy formal Player Host world creation armed: the Mod will drive the native new-game entry once at the main menu and observe the physical slot it assigns.", LogLevel.Info);
        }
        if (this.config.NativeLocalPlayerFixture?.Enable == true)
        {
            if ((!this.config.NativeLocalPlayerFixture.IsValid && !this.config.NativeLocalPlayerFixture.IsBootstrapValid)
                || this.config.HostFarmhandProvisioning?.Enable == true
                || this.config.FarmhandProvisioner?.Enable == true
                || this.config.HostAutomation?.Enable == true)
            {
                this.provisioningConfigurationRejected = true;
                this.Monitor.Log("GameBuddy rejected NativeLocalPlayerFixture configuration: it requires a GameBuddyFixture save and no HostAutomation, Farmhand provisioning, or LAN host"
                    + (this.config.NativeLocalPlayerFixture.HeldItemQualifiedIdRefusal is { } declaredHand ? $"; declared_hand_rejected={declaredHand}." : "."), LogLevel.Error);
                return;
            }
            this.hostRoleConfigured = false;
            this.Monitor.Log(this.config.NativeLocalPlayerFixture.Bootstrap is { Enable: true }
                ? "GameBuddy native-local-player fixture bootstrap armed: target-version new-game creation will run at title screen and bridge remains closed until native SaveLoaded records its slot/scope."
                : "GameBuddy native-local-player fixture armed for its explicit observed native save slot.", LogLevel.Info);
            if (this.config.SleepModalProbe?.Enable == true)
            {
                if (this.config.SleepModalProbe is not { IsValid: true })
                {
                    this.sleepModalProbeRejected = true;
                    this.Monitor.Log("GameBuddy rejected the M2 sleep-modal probe: an absolute evidence path and mode p1_readonly/p2_answer are required.", LogLevel.Error);
                    return;
                }
                this.sleepModalProbe = SleepModalProbe.TryStart(this.Monitor, this.config.SleepModalProbe);
            }
            if (this.config.SleepLifecycle?.Enable == true)
            {
                if (!this.TryArmSleepLifecycle())
                    return;
            }
            // Env-gated evidence probe, never a config surface. It measures the
            // native path finder's goal predicate and is kept for future
            // pathing-behaviour work, so it is activated the same way the xUnit
            // seam probes are (a GAMEBUDDY_STARDEW_* variable set by the external
            // harness) rather than by a field in a user profile.
            return;
        }
        bool hostConfigured = this.config.HostFarmhandProvisioning?.Enable == true;
        bool clientConfigured = this.config.FarmhandProvisioner?.Enable == true;
        if (hostConfigured)
        {
            string? launchGeneration = Environment.GetEnvironmentVariable(LaunchGenerationEnvironmentVariableName);
            if (launchGeneration is null || !BridgeProtocol.IsOpaqueId(launchGeneration))
            {
                this.provisioningConfigurationRejected = true;
                this.Monitor.Log("GameBuddy rejected Player Host provisioning: launcher launch generation is missing or invalid; no Host or fallback topology was started.", LogLevel.Error);
                return;
            }
            this.config.HostFarmhandProvisioning!.LaunchGeneration = launchGeneration;
        }
        this.hostRoleConfigured = hostConfigured;
        if (hostConfigured && clientConfigured)
        {
            this.provisioningConfigurationRejected = true;
            this.Monitor.Log("GameBuddy rejected Stardew provisioning configuration: host and AI-client roles cannot be enabled in one Mod profile.", LogLevel.Error);
            return;
        }
        if (hostConfigured)
        {
            // The Host is the *other* farmer in a co-op night: for the day to
            // roll over, its player must sleep too. Each process arms its own
            // lifecycle for its own farmer; neither marks the other ready.
            if (!this.TryArmSleepLifecycle())
                return;
            this.hostFarmhandProvisioner = HostFarmhandProvisioner.TryStart(
                this.Helper,
                this.Monitor,
                this.config.HostFarmhandProvisioning,
                this.config.HostAutomation?.Enable == true);
            if (this.hostFarmhandProvisioner is null)
                this.Monitor.Log("GameBuddy host provisioning is enabled but its configuration is invalid; no client or diagnostic fallback was started.", LogLevel.Error);
            else
            {
                this.InstallNativeChatIngress();
                // A Player Host profile exists only because the launcher spawned it
                // for one companion session, so this session is ours to host: the
                // native Farmhand joins over the engine's own LAN protocol, which
                // needs the engine in server mode with the LAN option on. The
                // ownership is bounded - the player's own values come back when the
                // session ends (see CompanionSessionHosting).
                this.companionSessionHosting = new CompanionSessionHosting(this.Monitor);
                this.Monitor.Log("GameBuddy companion session will host the engine's native LAN server for as long as this session runs.", LogLevel.Info);
            }
            if (this.config.HostAutomation is { Enable: true } automation && !automation.IsValid)
            {
                this.hostAutomationTerminal = true;
                this.PublishFixtureReadiness(automation, "fixture_blocked", "fixture_configuration_invalid");
                // WHICH FIELD, not only that something was refused: the run that sat at the title menu for half an hour carried a config
                // whose fields looked right except one (`HostPlayerScript.TimeoutSeconds = 4200` against a 10..3600 bound), and a bare
                // rejection left the harness to guess at it (measured 2026-11-27).
                string scriptFacts =
                    automation.HostPlayerScript is { Enable: true } script
                        ? $"script_enable=true;script_timeout={script.TimeoutSeconds};script_path_absolute={Path.IsPathFullyQualified(script.ScriptPath)};script_records_absolute={Path.IsPathFullyQualified(script.RecordsPath)}"
                        : "script_enable=false";
                this.Monitor.Log(
                    "GameBuddy rejected the HostAutomation fixture configuration; no UI or fallback loader was started;"
                        + $"save_name='{automation.SaveName}';scenario='{automation.FixtureScenario}';"
                        + $"locale='{automation.RequireFixtureLiveLocale}';{scriptFacts}.",
                    LogLevel.Error);
            }
            else if (this.config.HostAutomation?.Enable == true)
            {
                this.Monitor.Log($"GameBuddy HostAutomation fixture armed for native save '{this.config.HostAutomation.SaveName}'.", LogLevel.Info);
            }
            return;
        }
        if (clientConfigured)
        {
            if (this.config.FarmhandProvisioner is not { IsValid: true })
            {
                this.provisioningConfigurationRejected = true;
                this.Monitor.Log("GameBuddy rejected Stardew AI-client provisioning configuration; the formal client requires a valid controlled manifest path, token, and target version.", LogLevel.Error);
                return;
            }
            // The cross-day lifecycle is a coordinated capability, not a wire
            // action, so it is armed here rather than through the action policy.
            // It only starts once the world is ready (see OnUpdateTicked).
            if (!this.TryArmSleepLifecycle())
                return;
            // Chat reception is armed on this role and no other: it is the one screen
            // where a companion hears what another player says (see
            // InstallMultiplayerChatReception).
            this.InstallMultiplayerChatReception();
            // Start while the native title/farmhand menu owns available-Farmhand
            // reception; the manifest itself binds the later world scope.
            this.TryStartFarmhandProvisioner();
            return;
        }
        if (!this.TryArmSleepLifecycle())
            return;
        this.provisioningProbe = FarmhandProvisioningProbe.TryStart(this.Monitor, this.config.FarmhandProvisioningProbe);
    }

    /// <summary>
    /// Arm the opt-in cross-day lifecycle when its configuration asks for it.
    /// It is available on every topology the capability covers -- the native-local
    /// fixture lane and the formal AI-client/Farmhand lane -- because a co-op
    /// night is exactly the case the multiplayer ready barrier exists for.
    /// Returns false when the configuration is invalid, so the caller refuses the
    /// whole profile instead of running a half-configured lifecycle.
    /// </summary>
    private bool TryArmSleepLifecycle()
    {
        if (this.config.SleepLifecycle?.Enable != true)
            return true;
        if (this.config.SleepLifecycle is not { IsValid: true })
        {
            this.sleepLifecycleRejected = true;
            this.Monitor.Log("GameBuddy rejected the sleep lifecycle: an absolute evidence path and in-range budgets are required.", LogLevel.Error);
            return false;
        }
        this.sleepLifecycle = SleepAndAdvanceDayLifecycle.TryStart(this.Monitor, this.config.SleepLifecycle);
        return true;
    }

    private void StopChatCommand(string[] command, ChatBox chat)
    {
        if (!NativeChatIngressPolicy.CanPublishStopAll(this.nativeChatObservationInstalled, this.nativeChatStopCommandRegistered))
        {
            chat.addErrorMessage(PlayerInteractionNotice.Resolve(
                PlayerInteractionNotice.DeliveryUnavailable,
                NativeChatPresentationPolicy.CurrentBcp47Locale()));
            return;
        }
        if (!NativeChatIngressPolicy.IsBareStopCommand(command))
        {
            chat.addErrorMessage("Usage: /stop");
            return;
        }
        string? refusal = this.PublishNativeChat(PlayerControlProtocol.StopAll, null);
        if (refusal is not null) this.ShowInteractionNotice(refusal);
    }

    // Harmony binds ordinary postfix parameters by the target's parameter
    // name. Preserve the pinned ChatBox.textBoxEnter(string text_to_send)
    // name rather than relying on positional binding.
    private static void NativeChatTextBoxEnterPostfix(string text_to_send)
    {
        try { nativeChatIngressOwner?.ObserveNativeChatText(text_to_send); }
        catch
        {
            // Never interrupt native chat. This fixed redacted stage marker is
            // the sole visibility of an otherwise contained observer failure.
            nativeChatIngressOwner?.MonitorNativeChatIngress("postfix_exception");
        }
    }

    /// <summary>
    /// Writes the held draft back into the chat box, if the box is open enough for the player to see it.
    ///
    /// <para>
    /// TWO DOORS, ONE DRAFT. A submit closes the box (`clickAway`), so the postfix on `textBoxEnter(TextBox)` usually runs
    /// with nothing on screen: it must NOT consume the draft, because `ChatBox.activate()` - the player pressing T - clears
    /// the box itself (`setText("")`) and would erase a draft written there. So the draft survives to `activate`'s own
    /// postfix, which is the moment the player can actually read it. Measured by review 2026-12-06, after the first fix
    /// restored into a closed box and the press that was supposed to reveal it wiped it.
    /// </para>
    /// </summary>
    private sealed record PendingPlayerInput(string ControlId, string Text);

    private void RestoreRefusedNativeChatDraft()
    {
        if (this.refusedNativeChatDrafts.Count == 0 || Game1.chatBox?.chatBox is null) return;
        if (!Game1.chatBox.chatBox.Selected) return;
        string draft = this.refusedNativeChatDrafts.Dequeue();
        Game1.chatBox.chatBox.setText(draft);
        // THE ONE FACT A RUN CAN SEE, and no text: whether the sentence came back, through which door, and how long it was.
        // A player's words are not the artifact's business, and a length is enough to tell "restored" from "empty".
        this.MonitorNativeChatIngress($"refused_draft_restored;door=activate;chars={draft.Length}");
    }

    /// <summary>
    /// The player opened the box: `activate` has just blanked it, so this is the only moment a kept draft is visible.
    /// </summary>
    private static void NativeChatActivatePostfix()
    {
        try { nativeChatIngressOwner?.RestoreRefusedNativeChatDraft(); }
        catch
        {
            nativeChatIngressOwner?.MonitorNativeChatIngress("activate_postfix_exception");
        }
    }

    // This prefix follows the target's actual TextBoxEvent delegate before its
    // implementation clears the ChatTextBox. It must never inspect sender or
    // provide another way to obtain submitted text.
    private static void NativeChatTextBoxEnterDelegatePrefix(TextBox sender)
    {
        try { nativeChatIngressOwner?.MonitorNativeChatIngress("textbox_delegate_prefix_reached"); }
        catch
        {
            nativeChatIngressOwner?.MonitorNativeChatIngress("delegate_prefix_exception");
        }
    }

    private void ObserveNativeChatText(string text)
    {
        // A NEW SUBMISSION DOES NOT RETIRE THE OLDER REFUSALS: they are sentences the player still has not been given back, and
        // this queue is bounded and retired by the world exit. What DOES retire on a submission is the pending-line record a
        // rejection answers - and a line that never gets an answer simply ages out of that bounded ring.
        NativeChatIngressTextClassification classification = NativeChatIngressPolicy.ClassifySubmittedText(text);
        this.MonitorNativeChatIngress($"postfix_reached_{classification}");
        if (!NativeChatIngressPolicy.CanPublishPlayerInput(this.nativeChatObservationInstalled))
        {
            this.MonitorNativeChatIngress("player_input_observer_unavailable");
            return;
        }
        if (classification != NativeChatIngressTextClassification.Ordinary)
            return;
        // THE LINE THE PLAYER WROTE IS NOT A DELIVERY. This used to publish with a null chat box, so every refusal below
        // reached `chat?.addErrorMessage` and did nothing: the player typed, the chat box cleared the text, and the only
        // thing that came back was silence. The refusal is now returned, SAID, and the words are put back where the player
        // typed them - the engine clears its own box on Enter, so restoring it is the only way the sentence survives a
        // failure without inventing a second place to type.
        string? refusal = this.PublishNativeChat(PlayerControlProtocol.PlayerInput, text);
        if (refusal is not null)
        {
            this.ShowInteractionNotice(refusal);
            // REMEMBERED, NOT WRITTEN YET. This postfix runs INSIDE `ChatBox.textBoxEnter(TextBox)` - the engine's own
            // cleanup (`chatTextBox.reset()`, `sender.Text = ""`) runs two lines later and would erase anything written
            // here. Measured by review 2026-12-06: the first version of this restore wrote `TextBox.Text`, which the chat
            // box does not even draw (it renders `ChatTextBox.finalText`), and the engine then cleared it anyway.
            this.refusedNativeChatDrafts.Enqueue(text);
            while (this.refusedNativeChatDrafts.Count > RefusedNativeChatDraftLimit) this.refusedNativeChatDrafts.Dequeue();
        }
    }

    /// <summary>
    /// Addresses the bound companion's Farmhand screen with one control message, or names why this Mod refused to.
    ///
    /// <para>
    /// The return value is the whole point: every branch that could not address a peer used to have nowhere to say so.
    /// `null` means the message was handed to SMAPI's transport for the exact bound peer, and a member of
    /// <see cref="PlayerInteractionNotice"/> means it was not, and why - which the caller turns into one sentence the
    /// player reads.
    /// </para>
    /// </summary>
    private string? PublishNativeChat(string kind, string? text)
    {
        if (kind == PlayerControlProtocol.PlayerInput && (string.IsNullOrWhiteSpace(text) || text.Length > PlayerControlProtocol.MaximumTextLength))
        {
            this.MonitorNativeChatIngress("player_input_invalid_after_classification");
            return PlayerInteractionNotice.DeliveryUnavailable;
        }
        if (!Context.IsWorldReady || Game1.player is null || !Game1.IsMasterGame)
        {
            this.MonitorNativeChatIngress("dispatch_world_or_host_unavailable");
            return PlayerInteractionNotice.WorldNotReady;
        }
        if (this.hostFarmhandProvisioner is null)
        {
            this.MonitorNativeChatIngress("dispatch_host_role_unavailable");
            return PlayerInteractionNotice.HostRoleUnavailable;
        }
        if (!this.TryReadBoundCompanion(out FarmhandBinding binding))
        {
            this.MonitorNativeChatIngress("dispatch_bound_farmhand_unavailable");
            return PlayerInteractionNotice.BindingUnavailable;
        }
        long farmhandId = binding.FarmhandId;
        IMultiplayerPeer? peer = this.Helper.Multiplayer.GetConnectedPlayer(farmhandId);
        if (peer is null)
        {
            this.MonitorNativeChatIngress("dispatch_bound_farmhand_not_connected");
            return PlayerInteractionNotice.FarmhandNotConnected;
        }
        if (!NativeChatIngressPolicy.CanRoutePlayerControlToBoundFarmhand(
            peerExists: true,
            peer.HasSmapi,
            peer.HasSmapi ? peer.Mods.Select(mod => mod.ID) : null,
            this.ModManifest.UniqueID))
        {
            // SendMessage silently filters out vanilla or non-target-mod peers;
            // declare that fixed condition rather than recording an attempt that
            // no remote Farmhand can receive.
            this.MonitorNativeChatIngress("dispatch_bound_farmhand_modmessage_unavailable");
            return PlayerInteractionNotice.DeliveryUnavailable;
        }
        string saveId = Game1.uniqueIDForThisGame.ToString();
        string worldId = Game1.MasterPlayer.UniqueMultiplayerID.ToString();
        BridgeScope scope = new("stardew", saveId, worldId, farmhandId.ToString(), binding.CompanionId);
        if (!scope.IsValid)
        {
            this.MonitorNativeChatIngress("dispatch_scope_invalid");
            return PlayerInteractionNotice.DeliveryUnavailable;
        }
        string locale = NativeChatPresentationPolicy.CurrentBcp47Locale();
        if (!NativeChatPresentationPolicy.IsValidBcp47Locale(locale))
        {
            this.MonitorNativeChatIngress("dispatch_locale_invalid");
            return PlayerInteractionNotice.DeliveryUnavailable;
        }
        PlayerControlModMessage message = new(Guid.NewGuid().ToString("N"), Game1.player.UniqueMultiplayerID.ToString(), scope, kind,
            Guid.NewGuid().ToString("N"), Guid.NewGuid().ToString("N"), text, locale);
        // ONE SLOT, KEPT UNTIL THE OTHER SIDE ANSWERS: the companion's client may still refuse this line (no authenticated
        // bridge yet), and the only copy of what the player wrote is the one on this side. A rejection names the control id,
        // so a stale slot can never be restored for a different sentence.
        if (kind == PlayerControlProtocol.PlayerInput && text is not null)
        {
            this.pendingPlayerInputs.Enqueue(new PendingPlayerInput(message.ControlId, text));
            // A LINE NOBODY ANSWERED IS NOT A LINE TO KEEP FOREVER: the oldest is dropped, and a rejection for it will simply
            // match nothing, which is the honest outcome for a sentence two refusals behind.
            while (this.pendingPlayerInputs.Count > PendingPlayerInputLimit) this.pendingPlayerInputs.Dequeue();
        }
        this.Helper.Multiplayer.SendMessage(message, PlayerControlProtocol.MessageType, new[] { this.ModManifest.UniqueID }, new[] { farmhandId });
        this.MonitorNativeChatIngress("dispatch_modmessage_send_attempted");
        return null;
    }

    private void OnModMessageReceived(object? sender, ModMessageReceivedEventArgs e)
    {
        if (e.FromModID != this.ModManifest.UniqueID)
            return;
        if (e.Type == CompanionBubble.MessageType)
        {
            this.ShowReceivedCompanionBubble(e);
            return;
        }
        if (e.Type == CritterPresentationSync.MessageType)
        {
            CritterPresentationSync.Apply(
                e.ReadAs<CritterPresentationSync.Payload>(),
                line => this.Monitor.Log($"GameBuddy {line}", LogLevel.Trace));
            return;
        }
        if (e.Type == CompanionStatusProtocol.MessageType)
        {
            this.ShowReceivedCompanionStatus(e);
            return;
        }
        if (e.Type == PlayerControlProtocol.RejectionMessageType)
        {
            this.HandlePlayerControlRejection(e);
            return;
        }
        if (e.Type != PlayerControlProtocol.MessageType)
            return;
        // Record wire arrival before role/lifecycle admission so an early guard
        // cannot masquerade as a failed host-to-AI transport.
        this.MonitorNativeChatIngress("ai_modmessage_wire_received");
        if (!Context.IsWorldReady || !this.IsConfiguredAiScreen(out Farmer? localPlayer, out _))
        {
            this.MonitorNativeChatIngress("ai_modmessage_receiver_unavailable");
            // A RELOAD OR A LOADING SCREEN IS EXACTLY WHEN A PLAYER TYPES. The line reached this client and cannot be taken yet;
            // the sender has already returned "sent" (the peer is in the lobby and has SMAPI), so silence here is the same
            // silent loss this whole channel exists to remove, one window earlier than the bridge check.
            this.PublishPlayerControlRejectionSafely(e);
            return;
        }
        this.MonitorNativeChatIngress("ai_modmessage_received");
        PlayerControlModMessage message;
        try { message = e.ReadAs<PlayerControlModMessage>(); }
        catch
        {
            this.MonitorNativeChatIngress("ai_modmessage_malformed");
            this.Monitor.Log("GameBuddy rejected malformed player-control ModMessage.", LogLevel.Warn);
            return;
        }
        ScreenEmbodimentState state = this.GetEmbodimentState();
        PlayerControlReplayGuard? replayGuard = state.PlayerControlReplayGuard;
        if (!PlayerControlProtocol.IsValid(message, out string reasonCode)
            || e.FromPlayerID.ToString() != message.IssuerPlayerId
            || message.IssuerPlayerId != Game1.MasterPlayer.UniqueMultiplayerID.ToString()
            || message.Scope.IntegrationId != "stardew"
            || message.Scope.SaveId != Game1.uniqueIDForThisGame.ToString()
            || message.Scope.WorldId != Game1.MasterPlayer.UniqueMultiplayerID.ToString()
            || message.Scope.PlayerId != localPlayer!.UniqueMultiplayerID.ToString()
            || message.Scope.CompanionId != (this.config.FarmhandProvisioner?.Enable == true ? this.farmhandProvisioner?.Manifest.CompanionId : this.config.CompanionId)
            || replayGuard is null
            || !replayGuard.TryConsume(message.MessageId))
        {
            this.MonitorNativeChatIngress("ai_modmessage_rejected");
            this.Monitor.Log($"GameBuddy rejected player-control ModMessage: {reasonCode}.", LogLevel.Warn);
            return;
        }
        long generation = state.LocalPipeBridge?.CurrentGeneration ?? 0;
        BridgePlayerControlFact fact = new(message.Kind, message.ControlId, message.SourceEventId, message.Text, message.Locale, message.IssuerPlayerId);
        if (state.BridgeSession is null || generation == 0 || !state.BridgeSession.TryCreatePlayerControlEvent(generation, fact, message.MessageId, out string json))
        {
            this.MonitorNativeChatIngress("ai_bridge_unavailable");
            this.Monitor.Log("GameBuddy rejected player-control ModMessage because the authenticated bridge is unavailable.", LogLevel.Warn);
            // THE PLAYER IS TOLD. The Host player had every reason to believe this line was sent - the peer is in the lobby
            // and has SMAPI - so silence here costs the player their sentence (measured 2026-12-06).
            this.PublishPlayerControlRejection(message, PlayerControlProtocol.RejectBridgeUnavailable);
            return;
        }
        if (!state.LocalPipeBridge!.TryEnqueueOutbound(generation, json, out PipeOutboundCompletion completion))
        {
            // The frame never entered the authenticated bridge queue, so it
            // cannot have reached Host. Release only this exact reservation.
            state.BridgeSession.TryAbandonPlayerControl(generation, message.ControlId, message.SourceEventId);
            this.MonitorNativeChatIngress("ai_bridge_unavailable");
            this.Monitor.Log("GameBuddy rejected player-control ModMessage because the authenticated bridge is unavailable.", LogLevel.Warn);
            this.PublishPlayerControlRejection(message, PlayerControlProtocol.RejectPipeUnavailable);
            return;
        }
        this.MonitorNativeChatIngress("ai_player_control_pipe_enqueued");
        this.TrackNativeChatPipeDelivery(state, generation, completion, message);
        if (message.Kind == PlayerControlProtocol.StopAll)
        {
            // STOP is the Mod-side presentation authority: it invalidates any
            // request already queued on the pipe before that request is drained.
            state.BridgeSession.AdvancePresentationEpoch();
            state.StopObservationEpoch++;
            state.PendingStopObservation = new BridgeStopObservation("body_settled", message.ControlId, message.SourceEventId, state.StopObservationEpoch);
        }
    }

    /// <summary>
    /// Names one undelivered line back to the player who sent it, over the same ModMessage channel it came on.
    ///
    /// <para>
    /// Sent only when this client is the configured companion screen and the original sender is the MasterPlayer: a fact about
    /// transport is addressed to the one machine that can say it out loud, and this half can prove who that is.
    /// </para>
    /// </summary>
    /// <summary>
    /// Answers a frame this client could not even VALIDATE, naming the line by what the frame itself carries.
    ///
    /// <para>
    /// The receive path's own guards run before the scope is trusted, so this reads only the sender and the two identities -
    /// never the text - and only when the sender is this lobby's MasterPlayer. A frame too malformed to name is not answered:
    /// there is nothing to restore and nobody to address.
    /// </para>
    /// </summary>
    private void PublishPlayerControlRejectionSafely(ModMessageReceivedEventArgs e)
    {
        if (this.hostRoleConfigured || Game1.IsMasterGame || !Context.IsWorldReady || Game1.player is null || Game1.MasterPlayer is null) return;
        PlayerControlModMessage message;
        try { message = e.ReadAs<PlayerControlModMessage>(); }
        catch { return; }
        if (message is null
            || e.FromPlayerID.ToString() != message.IssuerPlayerId
            || message.IssuerPlayerId != Game1.MasterPlayer.UniqueMultiplayerID.ToString() || message.Scope.PlayerId != Game1.player.UniqueMultiplayerID.ToString())
            return;
        this.PublishPlayerControlRejection(message, PlayerControlProtocol.RejectNotReady);
    }

    private void PublishPlayerControlRejection(PlayerControlModMessage message, string reasonCode) =>
        this.PublishPlayerControlRejection(message.IssuerPlayerId, message.ControlId, message.SourceEventId, reasonCode);

    private void PublishPlayerControlRejection(NativeChatPipeDelivery delivery, string reasonCode) =>
        this.PublishPlayerControlRejection(delivery.IssuerPlayerId, delivery.ControlId, delivery.SourceEventId, reasonCode);

    private void PublishPlayerControlRejection(string issuerPlayerId, string controlId, string sourceEventId, string reasonCode)
    {
        if (!Context.IsWorldReady || Game1.player is null || Game1.MasterPlayer is null) return;
        PlayerControlRejectionModMessage rejection = new(
            Guid.NewGuid().ToString("N"),
            Game1.player.UniqueMultiplayerID.ToString(),
            issuerPlayerId,
            controlId,
            sourceEventId,
            reasonCode);
        this.Helper.Multiplayer.SendMessage(
            rejection,
            PlayerControlProtocol.RejectionMessageType,
            new[] { this.ModManifest.UniqueID },
            new[] { Game1.MasterPlayer.UniqueMultiplayerID });
        this.MonitorNativeChatIngress($"ai_player_control_rejection_sent;reason={reasonCode}");
    }

    /// <summary>
    /// The companion's client could not hand a line to its Host: say so, and put the sentence back where the player typed it.
    ///
    /// <para>
    /// This is the second hop of the silent-loss defect. The first half (the Host player refusing to send at all) was always
    /// answered; what nobody answered was the receiving client dropping the message after the sender had already returned
    /// "sent". The control id decides whether this rejection is about the line this machine still holds - a rejection for
    /// anything else is dropped, because restoring the wrong sentence would be worse than restoring none.
    /// </para>
    /// </summary>
    private void HandlePlayerControlRejection(ModMessageReceivedEventArgs e)
    {
        if (!Context.IsWorldReady || Game1.player is null || !Game1.IsMasterGame) return;
        PlayerControlRejectionModMessage rejection;
        try { rejection = e.ReadAs<PlayerControlRejectionModMessage>(); }
        catch
        {
            this.MonitorNativeChatIngress("dispatch_rejection_malformed");
            return;
        }
        if (!PlayerControlProtocol.IsValidRejection(rejection, out string reasonCode)
            || e.FromPlayerID.ToString() != rejection.RejecterPlayerId
            || rejection.IssuerPlayerId != Game1.player.UniqueMultiplayerID.ToString())
        {
            this.MonitorNativeChatIngress($"dispatch_rejection_rejected;reason={reasonCode}");
            return;
        }
        PendingPlayerInput? pending = null;
        foreach (PendingPlayerInput candidate in this.pendingPlayerInputs)
        {
            if (!string.Equals(candidate.ControlId, rejection.ControlId, StringComparison.Ordinal)) continue;
            pending = candidate;
            break;
        }
        if (pending is null) return;
        // Retire exactly the matched line, keeping the others and their order.
        int remaining = this.pendingPlayerInputs.Count;
        for (int index = 0; index < remaining; index++)
        {
            PendingPlayerInput entry = this.pendingPlayerInputs.Dequeue();
            if (ReferenceEquals(entry, pending)) continue;
            this.pendingPlayerInputs.Enqueue(entry);
        }
        this.refusedNativeChatDrafts.Enqueue(pending.Text);
        while (this.refusedNativeChatDrafts.Count > RefusedNativeChatDraftLimit) this.refusedNativeChatDrafts.Dequeue();
        this.ShowInteractionNotice(PlayerInteractionNotice.DeliveryUnavailable);
        this.MonitorNativeChatIngress($"dispatch_rejected_by_companion;reason={rejection.ReasonCode}");
    }

    private void FarmhandsCommand(string command, string[] args)
    {
        if (!Context.IsWorldReady)
        {
            this.Monitor.Log("GameBuddy cannot list Farmhands until a save is loaded.", LogLevel.Warn);
            return;
        }

        foreach (Farmer farmer in Game1.getAllFarmers().OrderBy(farmer => farmer.UniqueMultiplayerID))
        {
            string role = farmer.UniqueMultiplayerID == Game1.MasterPlayer.UniqueMultiplayerID ? "host" : "farmhand";
            string location = farmer.currentLocation?.NameOrUniqueName ?? "unknown";
            this.Monitor.Log(
                $"GameBuddy farmer: role={role}, player_id={farmer.UniqueMultiplayerID}, name={farmer.Name}, location={location}, tile={farmer.Tile}, current_screen_player={farmer.UniqueMultiplayerID == Game1.player.UniqueMultiplayerID}.",
                LogLevel.Info);
        }
    }

    private void OnSaveLoaded(object? sender, SaveLoadedEventArgs e)
    {
        // The engine's edge, recorded before anything below can refuse it: a run that declines this world must still
        // say that the engine loaded one (`ModTrace.NoteLifecycleEdge`).
        ModTrace.NoteLifecycleEdge(ModTrace.SaveLoadedSpanName);
        // Configuration rejection is terminal for this load.
        if (this.provisioningConfigurationRejected)
            return;
        // The world is loaded, and it has to be able to host the companion this
        // session exists for before anything reads it. This is the same
        // post-load wiring point every other world-derived fact uses, and it runs
        // ahead of the world-creation observation below: a Player Host world with
        // no usable cabin could only ever refuse, so making it able to host the
        // companion is the first post-load act, not a later repair.
        this.EnsureCompanionCabin();
        if (this.worldCreationBootstrap is not null && !this.worldCreationBootstrap.TryComplete())
        {
            // The staged creation request exists but this loaded world is not the
            // world it produced. Fail closed: never report an existing save as a
            // created one, and never begin host attachment on an unobserved world.
            this.Monitor.Log("GameBuddy refused the loaded world because formal Player Host world creation was not observed.", LogLevel.Error);
            return;
        }
        if (this.config.NativeLocalPlayerFixture?.Enable == true)
        {
            if (this.config.NativeLocalPlayerFixture.Bootstrap is { Enable: true })
            {
                this.TryCompleteNativeLocalPlayerFixtureBootstrap();
                return;
            }
            this.TryInitializeNativeLocalPlayerFixture();
            return;
        }
        // Fixture setup, when explicitly armed, runs on the Host game thread
        // before a LAN server/attachment exists. It never calls production actions.
        this.TryInitializeNativeFixtureScenario();
        // Start the diagnostic host only after SMAPI confirms the world is fully available.
        this.TryStartHostAutomation();
        this.TryStartFarmhandProvisioner();
        this.TryInitializeEmbodiment();
    }

    /// <summary>
    /// Ensure the loaded world can host this session's companion, through
    /// <see cref="CompanionCabinProvisioning"/> — the one place that answers
    /// "can this world host the companion" and makes the answer true by building
    /// a Cabin through the engine's own public construction path
    /// (<c>GameLocation.buildStructure</c> -> <c>Building.performActionOnConstruction</c>
    /// -> <c>Cabin.CreateFarmhand</c>). Only the Player Host role does this at all
    /// (the AI client hosts nothing), and the work itself is idempotent, so
    /// hosting twice never adds a second cabin.
    /// </summary>
    private void EnsureCompanionCabin()
    {
        if (this.hostFarmhandProvisioner is null)
            return;
        // THE FARMHAND THE COMPANION ALREADY PLAYS IS READ FROM THE SAME STORE THE ATTACHMENT USES, so a world whose
        // Cabin is already this companion's answers `AlreadyUsable` instead of building a second Cabin.
        long boundFarmhandId = 0;
        try
        {
            FarmhandBindingStore? bindings = this.Helper.Data.ReadSaveData<FarmhandBindingStore>(FarmhandProvisioningProtocol.SaveDataKey);
            boundFarmhandId = bindings?.Bindings?.FirstOrDefault()?.FarmhandId ?? 0;
        }
        catch (Exception exception)
        {
            this.Monitor.Log($"GameBuddy could not read the Farmhand binding before cabin provisioning: {exception.GetType().Name}", LogLevel.Warn);
        }
        CompanionCabinOutcome outcome = CompanionCabinProvisioning.EnsureCompanionCabin(this.Monitor, boundFarmhandId);
        this.Monitor.Log($"GameBuddy companion cabin provisioning outcome: {outcome}.", LogLevel.Info);
    }

    /// <summary>
    /// True when the exact-tile planner path from <paramref name="a"/> to
    /// <paramref name="c"/> exists and steps on the blocker tile
    /// <paramref name="b"/>. Uses the static native `findPath` with the same
    /// predicate shape `move_to_tile` builds (exact tile), so the fixture proves
    /// the arrangement the probe depends on before the action ever runs.
    /// </summary>
    private static bool PlannerRoutesThrough(GameLocation location, Vector2 a, Vector2 b, Vector2 c)
    {
        Character? walker = Game1.player is { } player ? player : location.farmers.FirstOrDefault();
        if (walker is null)
            return false;
        Point target = new((int)c.X, (int)c.Y);
        Point blocker = new((int)b.X, (int)b.Y);
        Stack<Point>? path;
        try
        {
            path = StardewValley.Pathfinding.PathFindController.findPath(
                new Point((int)a.X, (int)a.Y),
                target,
                (node, endPoint, _location, _character) => node.x == endPoint.X && node.y == endPoint.Y,
                location,
                walker,
                10000);
        }
        catch (Exception)
        {
            // findPath guards against reentrancy with a static counter and throws
            // when another search is running. That is "not verified here", not a
            // fixture failure, so the scan simply moves on to the next candidate.
            return false;
        }
        return path is not null && path.Count > 0 && path.Any(tile => tile.X == blocker.X && tile.Y == blocker.Y);
    }

    private static Vector2? FindNativeLocalArtifactSpotStandingTile(GameLocation farm, Vector2 artifactTile)
    {
        if (!farm.isTileOnMap(artifactTile)
            || farm.terrainFeatures.ContainsKey(artifactTile)
            || farm.GetHoeDirtAtTile(artifactTile) is not null
            || !farm.objects.TryGetValue(artifactTile, out StardewValley.Object? artifact)
            || !NativeItemPredicates.IsArtifactSpot(artifact)
            || artifact is StardewValley.Objects.IndoorPot)
            return null;
        // `IsStandableTile` is the one rule for "may the body stop here": it admits the actor's OWN tile without asking
        // the collision test (so a live target is not hidden because she already stands on its only action tile), and it
        // refuses a tile the map's Back layer calls open while a bush or a trellis crop holds it.
        return new[]
        {
            artifactTile + new Vector2(-1f, 0f), artifactTile + new Vector2(1f, 0f),
            artifactTile + new Vector2(0f, -1f), artifactTile + new Vector2(0f, 1f),
        }
        .Where(candidate => StardewBodyController.IsStandableTile(farm, Game1.player, candidate))
        .Cast<Vector2?>()
        .FirstOrDefault();
    }

    private static bool IsExcludedCrabPotLocation(GameLocation location) =>
        location is StardewValley.Locations.Caldera or StardewValley.Locations.VolcanoDungeon or StardewValley.Locations.MineShaft;

    /// <summary>
    /// Resolves the companion presentation locale: the frontend-set language
    /// preference (single configuration point) when present and valid, otherwise
    /// the live game locale. BridgeSession validates the result as a BCP-47
    /// locale on every presentation.
    /// </summary>
    private static string ResolvePresentationLocale(ModConfig config)
    {
        string configured = config.PresentationLocale ?? string.Empty;
        if (!string.IsNullOrWhiteSpace(configured)
            && NativeChatPresentationPolicy.IsValidBcp47Locale(configured))
            return configured;
        return NativeChatPresentationPolicy.CurrentBcp47Locale();
    }

    private static (Vector2 TargetTile, Vector2 StandingTile)? FindNativeLocalHarvestFullBagChestSpot(GameLocation farm, Vector2 cropTile)
    {
        // Keep the chest next to the crop so the whole recovery chain runs from one
        // standing tile: `harvest_crop` requires Chebyshev-1 to the crop and
        // `chest_store` requires Chebyshev-1 to the chest. Only a tile that satisfies
        // BOTH counts, so the retry needs no extra movement.
        Vector2[] candidates =
        {
            new(cropTile.X, cropTile.Y + 1), new(cropTile.X, cropTile.Y - 1),
            new(cropTile.X + 1, cropTile.Y), new(cropTile.X - 1, cropTile.Y),
            new(cropTile.X + 1, cropTile.Y + 1), new(cropTile.X - 1, cropTile.Y - 1),
            new(cropTile.X + 1, cropTile.Y - 1), new(cropTile.X - 1, cropTile.Y + 1),
        };
        foreach (Vector2 target in candidates)
        {
            if (!farm.isTileOnMap(target) || farm.objects.ContainsKey(target) || farm.terrainFeatures.ContainsKey(target))
                continue;
            Vector2[] cardinal =
            {
                target + new Vector2(-1f, 0f), target + new Vector2(1f, 0f),
                target + new Vector2(0f, -1f), target + new Vector2(0f, 1f),
            };
            Vector2[] validStanding = cardinal
                // The body's answer, not the map's: this tile becomes the one standing place the whole recovery chain
                // runs from, so a bush or a trellis crop on it is a refusal now rather than a stalled step later.
                .Where(standing => StardewBodyController.IsStandableTile(farm, Game1.player, standing)
                    && Math.Max(Math.Abs(standing.X - cropTile.X), Math.Abs(standing.Y - cropTile.Y)) <= 1)
                .ToArray();
            if (validStanding.Length == 1) return (target, validStanding[0]);
        }
        return null;
    }

    private static Vector2? FindNativeLocalShippingBinStandingTile(GameLocation farm, StardewValley.Buildings.ShippingBin bin)
    {
        List<Vector2> candidates = new();
        for (int x = bin.tileX.Value - 1; x <= bin.tileX.Value + bin.tilesWide.Value; x++)
        {
            for (int y = bin.tileY.Value - 1; y <= bin.tileY.Value + bin.tilesHigh.Value; y++)
            {
                Vector2 tile = new(x, y);
                // The bin's own footprint and the ring around it are asked of the body's rule; the map-only reading
                // called the bin's ground open because buildings are not on its Back layer.
                if (!StardewBodyController.IsStandableTile(farm, Game1.player, tile))
                    continue;
                candidates.Add(tile);
            }
        }
        return candidates
            .OrderBy(tile => Math.Max(Math.Abs(tile.X - bin.tileX.Value), Math.Abs(tile.Y - bin.tileY.Value)))
            .ThenBy(tile => Math.Abs(tile.X - bin.tileX.Value) + Math.Abs(tile.Y - bin.tileY.Value))
            .Cast<Vector2?>()
            .FirstOrDefault();
    }

    private void TryStartFarmhandProvisioner()
    {
        if (this.provisioningConfigurationRejected || this.farmhandProvisioningTerminal || this.farmhandProvisioner is not null || this.config.FarmhandProvisioner?.Enable != true)
            return;
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (now < this.nextFarmhandProvisionerAttemptAtMs)
            return;
        this.nextFarmhandProvisionerAttemptAtMs = now + 1_000;
        this.farmhandProvisioner = FarmhandProvisioner.TryStart(this.Monitor, this.config.FarmhandProvisioner);
        if (this.farmhandProvisioner is not null)
            this.farmhandProvisioner.OnScopeVerified = this.PersistVerifiedFarmhandScope;
    }

    private void TryInitializeEmbodiment()
    {
        if (this.embodimentInitialized || this.hostRoleConfigured || this.provisioningConfigurationRejected)
            return;
        bool nativeLocalFixture = this.config.NativeLocalPlayerFixture?.Enable == true;
        bool formalClientConfigured = this.config.FarmhandProvisioner?.Enable == true;
        if (formalClientConfigured && (this.farmhandProvisioner is null || !this.farmhandProvisioner.IsReady))
            return;
        if (this.farmhandProvisioner is not null && !this.farmhandProvisioner.IsReady)
            return;
        ScreenEmbodimentState state = this.GetEmbodimentState();
        if (!this.ClearState(state, "save_loaded"))
            return;
        bool actorConfigured = nativeLocalFixture
            ? this.IsConfiguredNativeLocalPlayer(out Farmer? localPlayer, out string reason)
            : this.IsConfiguredAiScreen(out localPlayer, out reason);
        if (!actorConfigured)
        {
            this.Monitor.Log($"GameBuddy ignored local screen {Context.ScreenId}: {reason}.", LogLevel.Trace);
            return;
        }

        state.CapabilityPublication = FarmhandCapabilityPublication.Initial(this.config.EnabledActionSet);
        string saveId = formalClientConfigured
            ? this.farmhandProvisioner!.Manifest.SaveId
            : this.config.SaveId;
        string worldId = formalClientConfigured
            ? this.farmhandProvisioner!.Manifest.WorldId
            : this.config.WorldId;
        string playerId = formalClientConfigured
            ? this.farmhandProvisioner!.Manifest.FarmhandId
            : this.config.PlayerId;
        string companionId = formalClientConfigured
            ? this.farmhandProvisioner!.Manifest.CompanionId
            : this.config.CompanionId;
        BridgeScope executionScope = new("stardew", saveId, worldId, playerId, companionId);
        FarmhandExecutionJournal executionJournal = new(
            new SmapiGlobalDataPersistence(this.Helper.Data),
            line => this.Monitor.Log(line, LogLevel.Info));
        state.Executions = new ExecutionManager(this.Monitor, () => state.CapabilityPublication ?? throw new InvalidOperationException("Farmhand capability publication is unavailable."),
            receipt => this.PublishReceipt(state, receipt),
            executionJournal,
            executionScope);
        // The profile's declared co-op night minimum governs the wire action too,
        // so a dispatched advance_day cannot quietly become a solo night when the
        // other player is not connected yet. This is deliberately a separate field
        // from SleepLifecycle: that one arms the evidence-file lifecycle, and
        // arming both would make the file lane own the actor while the dispatched
        // action bounces off `body_owned`.
        state.Executions.ConfigureLifecycleMinimumFarmers(this.config.AdvanceDayMinimumOnlineFarmers);
        bool saveScopeMatches = saveId == Game1.uniqueIDForThisGame.ToString();
        bool worldScopeMatches = worldId == Game1.MasterPlayer.UniqueMultiplayerID.ToString();
        bool playerScopeMatches = playerId == localPlayer!.UniqueMultiplayerID.ToString();
        bool scopeMatchesWorld = saveScopeMatches && worldScopeMatches && playerScopeMatches;
        bool bridgeConfigValid = this.config.EnableLocalBridge
            && BridgeProtocol.IsOpaqueId(this.config.PipeName)
            && this.config.BridgeToken.Length is >= 16 and <= 256
            && new BridgeScope("stardew", saveId, worldId, playerId, companionId).IsValid;
        FarmhandActionRouter router = CreateFarmhandActionRouter(state.Executions);

        string? launchGeneration = Environment.GetEnvironmentVariable(LaunchGenerationEnvironmentVariableName);
        BridgeRuntimeAttestation? runtimeAttestation = TryCreateRuntimeAttestation(
            formalClientConfigured,
            nativeLocalFixture,
            launchGeneration,
            out string? attestationReasonCode);
        if (runtimeAttestation is null)
            this.Monitor.Log($"GameBuddy bridge runtime attestation unavailable: {attestationReasonCode}.", LogLevel.Warn);

        // Body Program production authority: catalog projection, scope-fixed
        // journal store, opened journal authority, and controller are composed
        // on the owner's game thread only when the bridge scope binds and the
        // session exists. Any projection/store/open failure leaves them null
        // and the program routes fail closed with a reason code; a memory-only
        // authority is never created.
        FarmhandBodyProgramCatalogProjectionResult bodyProgramCatalogProjection;
        try
        {
            bodyProgramCatalogProjection = FarmhandBodyProgramCatalogProjection.Create();
        }
        catch
        {
            bodyProgramCatalogProjection = new FarmhandBodyProgramCatalogProjectionResult(FarmhandBodyProgramCatalogProjectionStatus.Blocked, null, Array.Empty<FarmhandBodyProgramCatalogProjectionRejection>());
        }
        BodyProgramActionCatalog? bodyProgramCatalog = bodyProgramCatalogProjection.IsPublished ? bodyProgramCatalogProjection.Catalog : null;
        WindowsBodyProgramJournalStore? bodyProgramJournalStore = null;
        OpenBodyProgramJournalAuthority? bodyProgramAuthority = null;
        FarmhandBodyProgramController? farmhandBodyProgramController = null;
        // NULL unless a branch below names a reason. It used to start as "body_program_unavailable", which made that
        // default the published answer even when the journal opened and the routes went live: the success path clears
        // `state.BodyProgramUnavailableReason` (line ~2902) and this local then STOMPED IT BACK when it assigned the
        // field, so hello_ack carried a reason and the Host - correctly, given what it was told - refused to mount the
        // three program tools. Measured 2026-10-18 with the diagnostic added for exactly this question:
        // `BODY_PROGRAM_MOUNT {"unavailableReason":"body_program_unavailable","mounted":false}` while the same run's
        // log said `program_submit/status/events routes are live`, and the manifests went from 107 tools (with the
        // trio) to 104 (without) the moment the mount gate landed.
        string? bodyProgramUnavailableReason = null;
        if (bridgeConfigValid && scopeMatchesWorld && runtimeAttestation is not null)
        {
            if (bodyProgramCatalog is null)
            {
                bodyProgramUnavailableReason = "body_program_catalog_blocked";
                this.Monitor.Log("GameBuddy body program catalog projection blocked; program routes fail closed with body_program_catalog_blocked.", LogLevel.Warn);
            }
            else
            {
                try
                {
                    bodyProgramJournalStore = new WindowsBodyProgramJournalStore(GetBodyProgramJournalRoot(), executionScope);
                }
                catch (Exception exception) when (exception is ArgumentException or NotSupportedException or PathTooLongException or UnauthorizedAccessException or IOException)
                {
                    bodyProgramUnavailableReason = "body_program_store_unavailable";
                    this.Monitor.Log($"GameBuddy body program journal store unavailable ({exception.GetType().Name}); program routes fail closed with body_program_store_unavailable.", LogLevel.Warn);
                }
                if (bodyProgramJournalStore is not null)
                {
                    try
                    {
                        bodyProgramAuthority = OpenBodyProgramJournalAuthority.Open(
                            bodyProgramJournalStore,
                            bodyProgramCatalog,
                            executionScope,
                            () => GetBodyProgramPolicyIdentity(state.CapabilityPublication!),
                            () => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    }
                    catch (ArgumentException)
                    {
                        bodyProgramAuthority = null;
                    }
                    if (bodyProgramAuthority is null)
                    {
                        bodyProgramUnavailableReason = "body_program_journal_unavailable";
                        bodyProgramJournalStore.Close();
                        bodyProgramJournalStore = null;
                        this.Monitor.Log("GameBuddy body program journal open rejected scope/policy identity; program routes fail closed with body_program_journal_unavailable.", LogLevel.Warn);
                    }
                    else if (bodyProgramAuthority.OpenStatus is BodyProgramJournalOpenStatus.Corrupt or BodyProgramJournalOpenStatus.PersistenceReadFailed or BodyProgramJournalOpenStatus.PersistenceWriteFailed)
                    {
                        BodyProgramJournalOpenStatus failedStatus = bodyProgramAuthority.OpenStatus;
                        bodyProgramAuthority.Close();
                        bodyProgramAuthority = null;
                        bodyProgramJournalStore.Close();
                        bodyProgramJournalStore = null;
                        bodyProgramUnavailableReason = "body_program_journal_unavailable";
                        this.Monitor.Log($"GameBuddy body program journal unavailable ({failedStatus}); program routes fail closed with body_program_journal_unavailable.", LogLevel.Warn);
                    }
                    else if (ShouldComposeBodyProgramController(bodyProgramAuthority.OpenStatus))
                    {
                        // The controller is composed after the authenticated bridge and
                        // its pipe are created below, so its admission transport is never
                        // accidentally left null in production.
                        //
                        // THE ONE OPERATIONAL FACT OF A SUPERSEDE, published at the open site: a journal written by an older
                        // shape was set aside intact and a fresh writable one started. Counts, never contents - nothing of
                        // the old payload was read, and nothing of it became an input to this session.
                        if (bodyProgramAuthority.Superseded is { } superseded)
                            this.Monitor.Log(
                                $"body_program_journal_superseded fromSchema={superseded.FromSchema};discardedPrograms={superseded.DiscardedPrograms};discardedNodes={superseded.DiscardedNodes}",
                                LogLevel.Warn);
                    }
                    else
                    {
                        BodyProgramJournalOpenStatus diagnosticStatus = bodyProgramAuthority.OpenStatus;
                        bodyProgramAuthority.Close();
                        bodyProgramAuthority = null;
                        bodyProgramJournalStore.Close();
                        bodyProgramJournalStore = null;
                        bodyProgramUnavailableReason = "body_program_journal_unavailable";
                        this.Monitor.Log($"GameBuddy body program journal is diagnostic-only ({diagnosticStatus}); no controller was composed.", LogLevel.Warn);
                    }
                }
            }
        }
        state.BodyProgramCatalog = bodyProgramCatalog;
        state.BodyProgramJournalStore = bodyProgramJournalStore;
        state.BodyProgramAuthority = bodyProgramAuthority;
        state.BodyProgramUnavailableReason = bodyProgramUnavailableReason;
        state.BridgeSession = bridgeConfigValid && scopeMatchesWorld && runtimeAttestation is not null
            ? new BridgeSession(
                state.Executions,
                router,
                executionScope,
                this.config.BridgeToken,
                () => state.CapabilityPublication ?? throw new InvalidOperationException("Farmhand capability publication is unavailable."),
                presentationLocale: () => ResolvePresentationLocale(this.config),
                navigationSetProvider: () => DerivedDestinationSet.TryCreateCurrent("stardew", out DerivedDestinationSet? set, out _) ? set : null,
                runtimeAttestation: runtimeAttestation,
                sceneObservationProvider: this.TryCreateSceneObservationInput,
                bodyProgramAuthority: bodyProgramAuthority,
                bodyProgramUnavailableReason: bodyProgramUnavailableReason)
            : null;
        state.PlayerControlReplayGuard = state.BridgeSession is null ? null : new PlayerControlReplayGuard();
        state.LocalPipeBridge = state.BridgeSession is null ? null : new LocalPipeBridge(this.config.PipeName);
        state.BridgeSession?.SetPipeBridge(state.LocalPipeBridge);
        // SMAPI is the only log anyone reads here; the admission decisions go to it rather than to a discarded console.
        if (state.BridgeSession is not null) state.BridgeSession.Diagnostics = detail => this.Monitor.Log(detail, LogLevel.Debug);
        if (bodyProgramAuthority is not null
            && ShouldComposeBodyProgramController(bodyProgramAuthority.OpenStatus)
            && state.BridgeSession is not null)
        {
            // The uniform executor re-enters the single Mod dispatch table
            // (same router + ledger as ordinary execution) instead of acting as
            // a second actionId→native mapping; it is construction-private and
            // introduces no new public capability.
            farmhandBodyProgramController = new FarmhandBodyProgramController(
                bodyProgramAuthority,
                state.BridgeSession,
                new RouteReenteringBodyProgramExecutor(
                    router,
                    state.Executions,
                    forEachWorld: programId => this.CreateFarmhandForEachWorld(state, programId)))
            {
                // The world decides when a node may start, and it answers PER ACTION: an open modal is the WORKING
                // PRECONDITION of the family that closes it, so a world-only answer would defer `dismiss_modal` until
                // the modal it exists to dismiss had timed out. The answer is the HOLD, named, because two decisions
                // read it: the start gate refuses to admit a node whose action a modal holds (waiting cannot clear
                // one), and the dispatch gate defers an admitted node through any hold it meets (a transient body lock
                // clears itself inside a bounded window).
                HoldOf = static actionId => BodyProgramDispatchGate.HoldOf(
                    actionId,
                    cutsceneUp: Game1.eventUp,
                    modal: WorldModel.MountedModal(Game1.activeClickableMenu, Game1.dialogueUp),
                    actorCanMove: Game1.player is { CanMove: true }),
                // One window, two waiters: the pump defers a node for exactly the number of ticks the flat
                // admission holds a parked action for, so the two cannot drift apart.
                MaxCadenceDeferrals = WorldModel.TransientRetryWindowTicks,
            };
            this.Monitor.Log("GameBuddy body program journal opened for this scope; program_submit/status/events routes are live.", LogLevel.Info);
        }
        state.BodyProgramController = farmhandBodyProgramController;
        // Guarded, not null-forgiven. The controller exists only when the journal is open AND the bridge session is
        // bound; with the bridge disabled or not yet attached the value is null, and `!` turned that into an
        // uncaught NullReferenceException during world setup - a fatal startup crash on exactly the configuration
        // (bridge off) that is supposed to do nothing at all.
        if (farmhandBodyProgramController is not null)
            farmhandBodyProgramController.Diagnostics = detail => this.Monitor.Log(detail, LogLevel.Debug);
        state.LastPublishedCatalogRevision = state.CapabilityPublication.CapabilityRevision;
        if (!scopeMatchesWorld && formalClientConfigured)
            this.Monitor.Log("GameBuddy formal attachment remains closed: manifest and local save/world/Farmhand scope do not match.", LogLevel.Warn);
        else if (!scopeMatchesWorld && nativeLocalFixture)
            this.Monitor.Log("GameBuddy native-local-player fixture remains closed: configured save/world/local-player scope does not match the loaded native world.", LogLevel.Warn);
        if (this.config.EnableLocalBridge && state.BridgeSession is null)
            this.Monitor.Log(bridgeConfigValid
                ? "GameBuddy local bridge remains disabled: configured save/world scope does not bind to this AI Farmhand world."
                : "GameBuddy local bridge remains disabled: configuration must use opaque scope IDs and a 16+ character token.", LogLevel.Warn);
        else if (state.LocalPipeBridge is not null)
            this.Monitor.Log(nativeLocalFixture
                ? $"GameBuddy local named-pipe bridge started for native local Player screen {Context.ScreenId}."
                : $"GameBuddy local named-pipe bridge started for AI Farmhand screen {Context.ScreenId};pipe={this.config.PipeName};"
            + $"token={this.config.BridgeToken?[..Math.Min(8, this.config.BridgeToken.Length)]}.", LogLevel.Info);

        this.embodimentInitialized = true;
        this.Monitor.Log(nativeLocalFixture
            ? $"GameBuddy bound native local Player fixture: screen_id={Context.ScreenId}, player_id={localPlayer!.UniqueMultiplayerID}, location={localPlayer.currentLocation?.NameOrUniqueName ?? "unknown"}."
            : $"GameBuddy bound native AI Farmhand only: screen_id={Context.ScreenId}, farmhand_id={localPlayer!.UniqueMultiplayerID}, formal_attachment={this.farmhandProvisioner is not null}, location={localPlayer.currentLocation?.NameOrUniqueName ?? "unknown"}.",
            LogLevel.Info);
    }

    internal static FarmhandActionRouter CreateFarmhandActionRouter(ExecutionManager executions)
    {
        ArgumentNullException.ThrowIfNull(executions);
        FarmingActionHandler farming = new(executions);
        GatheringActionHandler gathering = new(executions);
        MovementActionHandler movement = new(executions);
        MachineAndAnimalActionHandler machinesAndAnimals = new(executions);
        ResourceToolActionHandler resourceTools = new(executions);
        ExpressionActionHandler expression = new(executions);
        WorldLifecycleActionHandler lifecycle = new(executions);
    ModalActionHandler modal = new(executions);
        FarmhandActionRouter router = new();

        foreach (FarmhandActionRegistration registration in FarmhandActionCatalog.Registrations)
        {
            if (registration.Kind != FarmhandOperationKind.Execution)
                continue;
            IFarmhandActionHandler handler = registration.HandlerGroup switch
            {
                FarmhandActionHandlerGroup.Farming => farming,
                FarmhandActionHandlerGroup.Gathering => gathering,
                FarmhandActionHandlerGroup.Movement => movement,
                FarmhandActionHandlerGroup.MachinesAndAnimals => machinesAndAnimals,
                FarmhandActionHandlerGroup.ResourceTools => resourceTools,
                FarmhandActionHandlerGroup.Expression => expression,
                FarmhandActionHandlerGroup.WorldLifecycle => lifecycle,
        FarmhandActionHandlerGroup.Modal => modal,
                _ => throw new InvalidOperationException("Unknown Farmhand execution action handler group."),
            };
            router.Register(registration, handler);
        }

        return router;
    }

    /// <summary>
    /// The farm as one `for_each` pass reads it, or null when the actor is not standing on a farm.
    ///
    /// <para>
    /// Null is a REFUSAL the node reports (`for_each_world_unavailable`), never an empty pass: a pass over no rows would
    /// answer a table with nothing in it, which reads as a finished patch.
    /// </para>
    /// <para>
    /// STOP is read from the program's own journal state rather than from a captured flag: the authority is the one place
    /// that knows whether this program was cancelled, so a pass cannot stop on a STOP addressed to something else. The
    /// expansion consults it between two native effects and never during one, and on this thread a STOP cannot land
    /// mid-pass at all - which is why the fence is a read of the authority rather than a race it hopes to win.
    /// </para>
    /// </summary>
    private IFarmhandForEachWorld? CreateFarmhandForEachWorld(ScreenEmbodimentState state, string programId)
    {
        if (Game1.currentLocation is not Farm farm) return null;
        IReadOnlyList<string> enabled = state.CapabilityPublication?.EnabledActionIds ?? Array.Empty<string>();
        IReadOnlySet<string> enabledSet = enabled as IReadOnlySet<string> ?? new HashSet<string>(enabled, StringComparer.Ordinal);
        OpenBodyProgramJournalAuthority? authority = state.BodyProgramAuthority;
        return new FarmhandForEachFarmWorld(
            farm,
            enabledSet,
            () => authority is not null && authority.Snapshot.Programs.Any(program =>
                string.Equals(program.Program.ProgramId, programId, StringComparison.Ordinal)
                && program.State == BodyProgramState.Cancelled));
    }

    /// <summary>
    /// The two drivers of the HOST player's own body, pumped from BOTH tick lanes: the cross-day lifecycle (which walks that body
    /// to bed) and the fixture's script channel (which walks, waves and speaks it). One actor cannot be walked to a bed and to a
    /// crop in the same frame, so the pump owns the ordering and yields the script to the lifecycle.
    /// </summary>
    /// <summary>
    /// The two counters side by side, from the event that runs BEFORE the update handler: `ticking` climbing while `ticked` stands
    /// still means SMAPI stopped raising `UpdateTicked` in this process, and both stopping means the game loop itself did. Measured on
    /// `multiplayer-loop-e36222b1`: the host's update handler entered 95 times and the client's 15 480 times, with the engine neither
    /// paused nor in a menu, so this file is what separates the two owners.
    /// </summary>
    private void PublishTickHeartbeat(long ticking)
    {
        try
        {
            string directory = Path.Combine(this.Helper.DirectoryPath, "tick-heartbeat");
            string trace = Environment.GetEnvironmentVariable("GAMEBUDDY_LOOP_TRACE_DIR") ?? directory;
            Directory.CreateDirectory(trace);
            File.WriteAllText(
                Path.Combine(trace, $"gamebuddy-tick-heartbeat.{Environment.ProcessId}.json"),
                $"{{\n  \"ticking\": {ticking},\n  \"ticked\": {Interlocked.Read(ref this.tickCounter)}\n}}\n");
        }
        catch (Exception)
        {
            // A diagnostic must never be the reason a run stops.
        }
    }

    private void PumpHostBodyDrivers()
    {
        if (this.sleepLifecycle is not null && this.sleepLifecycle.Update())
            this.sleepLifecycle = null;
        this.hostPlayerScriptPump.Update(
            this.Monitor,
            this.config.HostAutomation?.HostPlayerScript,
            this.hostAutomationServerStarted,
            this.sleepLifecycle,
            this.tickCounter);
    }

    private void OnUpdateTicked(object? sender, UpdateTickedEventArgs e)
    {
        long tick = ++this.tickCounter;
        Interlocked.Exchange(ref this.tickWatchdogTickStartedAtMs, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        Interlocked.Exchange(ref this.tickWatchdogTick, tick);
        this.BeginTickWatchdog();
        this.MarkTickPhase("window_mode");
        Volatile.Write(ref this.tickWatchdogPhase, "window_mode");
        this.ApplyWindowModeTick();
        // This gate must precede bootstrap, binding, producer, and bridge work.
        if (this.provisioningConfigurationRejected)
        {
            this.LogBlockedTickReasonOnce("the configuration was rejected at launch (see the rejection line above)");
            this.PumpBridgeWhileBodyOwned();
            return;
        }
        // Before anything else this tick: the engine decides whether to start and
        // keep its native server on every loading and playing frame, from the
        // multiplayer mode and the player's LAN option (Multiplayer.cs:1777-1811),
        // so a companion session must present those two facts before that check
        // runs. Idempotent and bounded; a session that never hosted writes nothing.
        this.companionSessionHosting?.Observe();
        // THE HOST BODY IS PUMPED ON EVERY LANE OF THIS TICK, so it is pumped here, before any of the gates below can return. It used
        // to be pumped after them: the LAN master takes the "not the configured native-local player" branch, which returns before the
        // native-local lane's own pump, and the result was measured - `multiplayer-loop-68434961` left `pump.46728 {calls: 61, armed:
        // true}` beside `pump.25592 {calls: 16801, armed: false}`, i.e. the host pumped for one second and the client for the whole run,
        // so the host player never walked, spoke or slept.
        this.PumpHostBodyDrivers();
        // The capsule is presentation on this client only, and THIS is where it lives: the debounce, the staleness bound and
        // the periodic binding re-read all elapse on the world's tick, not on the draw. Read before this tick's
        // configuration gates return, so a companion whose session is half-configured still turns red instead of freezing
        // on her last colour (measured by review 2026-12-06: the three lines that did this went out with the deleted
        // drawer, and nothing else called Tick - a lone `idle` never became green and a dead provider never went red).
        this.UpdateCompanionStatus();
        // The card-s hook scan rides the same tick, at its own 5 Hz beat: the four boundaries it judges are world facts,
        // so this is the only place they can be read.
        this.AdvanceBehaviourHooks(this.GetEmbodimentState());
        // The engine's pass-out decision, published while it is still knowable. `NewDay` resets `player.passedOut` before
        // `DayStarted` runs (Game1.cs:7880), so reading it there always sees false - which is how round17's second night was
        // certified as a pass when it was a 02:00 pass-out. `timeOfDay >= 2600` is the engine's own condition
        // (Farmer.cs:3408) and nothing else in the day reaches it.
        if (Game1.player is not null && Game1.Date is not null)
        {
            int passOutTimeOfDay = Game1.timeOfDay >= 0 ? Game1.timeOfDay : 600;
            this.salientEventHooks?.OnUpdateTicked(
                (int)Game1.Date.TotalDays,
                passOutTimeOfDay,
                Game1.ticks,
                passOutTimeOfDay.ToString("D4"));
        }
        ScreenEmbodimentState pendingTeardownState = this.GetEmbodimentState();
        if (pendingTeardownState.BodyProgramTeardownPending)
        {
            this.LogBlockedTickReasonOnce("a body-program teardown is pending, so this tick clears state and yields");
            this.ClearState(pendingTeardownState, "body_program_teardown_drain");
            this.PumpBridgeWhileBodyOwned();
            return;
        }
        if (this.sleepModalProbeRejected || this.sleepLifecycleRejected)
        {
            this.LogBlockedTickReasonOnce("a sleep probe/lifecycle request was rejected at launch");
            this.PumpBridgeWhileBodyOwned();
            return;
        }
        if (this.worldCreationBootstrap is { IsArmed: true })
        {
            // Drive the one native creation request while the title menu owns the
            // screen, and start no host/provisioning work until the created world
            // has been observed (or the attempt failed closed).
            this.LogBlockedTickReasonOnce("a formal Player Host world creation is armed, which owns the title screen");
            this.worldCreationBootstrap.TryCreate();
            if (this.worldCreationBootstrap.IsArmed)
            {
                this.PumpBridgeWhileBodyOwned();
                return;
            }
        }
        // THIS TICK IS PAST EVERY GATE BOTH LANES HAVE, and this is the one point they share. A gate span is closed
        // here, before the work it was excluding: the formal Player Host lane never enters the fixture block below, so
        // a close placed only inside it left the span open for the whole life of a production role and kept the last
        // reason for a hold nobody observed (measured 2026-11-26, `.tmp/lane-whycrah.md` §4: one event,
        // `dur=11273932` µs, `inProgress=true`, on a lane that was serving a `ready` advertisement). A fixture gate
        // entered below re-opens the span itself, so this still measures the hold and not the passing tick.
        ModTrace.NoteTickGatePassed();
        if (this.config.NativeLocalPlayerFixture?.Enable == true)
        {
            Volatile.Write(ref this.tickWatchdogPhase, "fixture_init");
            this.TryInitializeNativeLocalPlayerFixture();
            if (this.nativeLocalPlayerFixtureTerminal || !Context.IsWorldReady)
            {
                // The cross-day transition is exactly when the engine reports the world as not ready (its fade and
                // save), and this gate used to yield SILENTLY - so the lane stopped draining the pipe for the whole
                // transition. That is the same deadlock as the probe gates had, one gate earlier and harder to see:
                // the day-end `LevelUpMenu` holds `DayStarted`, closing it needs a bridge request, and this return
                // meant no request was answered. Measured 2026-10-17 (run g21): the Mod's log stopped at
                // `sleep lifecycle AwaitingEligibility -> WalkingToBed` while the game process stayed at 100% CPU,
                // and neither side's log said why - because this return has no line either.
                this.LogBlockedTickReasonOnce(
                    this.nativeLocalPlayerFixtureTerminal
                        ? "the native-local player fixture reached its terminal state"
                        : "the engine reports the world as not ready (a transition is in flight)");
                this.PumpBridgeWhileBodyOwned();
                return;
            }
            if (!this.nativeLocalPlayerFixtureInitialized)
            {
                this.LogBlockedTickReasonOnce("the native-local player fixture has not initialized in this world yet");
                this.PumpBridgeWhileBodyOwned();
                return;
            }
            // The path-predicate probe is a one-tick read-only measurement that
            // needs only an idle actor and the post-scenario collision field, so
            // it is consulted before any body owner and never claims the actor.
            if (this.pathPredicateProbe is not null)
            {
                if (this.pathPredicateProbe.Update())
                    this.pathPredicateProbe = null;
                // Named, because this gate returns BEFORE the bridge drain and the heartbeat: an armed probe that
                // never completes stops processing every future request while the process stays alive, and silence
                // is indistinguishable from a frozen world (measured 2026-10-17: a run's Mod log simply stopped).
                this.LogBlockedTickReasonOnce("the path-predicate probe owns the actor and has not completed");
                this.PumpBridgeWhileBodyOwned();
                return;
            }
            // The M2 sleep-modal probe owns the actor's route and the (P2)
            // answer; once the fixture scope is established it must be the only
            // body owner, so it is consulted before any bridge work.
            if (this.sleepModalProbe is not null)
            {
                if (this.sleepModalProbe.Update())
                    this.sleepModalProbe = null;
                this.LogBlockedTickReasonOnce("the sleep-modal probe owns the actor and has not completed");
                this.PumpBridgeWhileBodyOwned();
                return;
            }
            // The single-player cross-day lifecycle is the other exclusive body
            // owner on this lane: it walks to the bed, answers the native prompt
            // and observes Saving/Saved/DayStarted.
            if (this.sleepLifecycle is not null)
            {
                Volatile.Write(ref this.tickWatchdogPhase, "sleep_lifecycle");
                if (this.sleepLifecycle.Update())
                    this.sleepLifecycle = null;
                this.LogBlockedTickReasonOnce("the cross-day sleep lifecycle owns the actor and has not completed");
                this.PumpBridgeWhileBodyOwned();
                return;
            }
            Volatile.Write(ref this.tickWatchdogPhase, "embodiment");
            this.TryInitializeEmbodiment();
            if (!this.IsConfiguredNativeLocalPlayer(out _, out _))
            {
                // The topology gate yields BEFORE the bridge drain and the heartbeat, so a world that stops satisfying
                // it (a stray server, a second farmer, a scope mismatch) would stop answering every request with no
                // line saying why. Named here for the same reason the probe gates are.
                this.LogBlockedTickReasonOnce("this world no longer satisfies the configured native-local player scope");
                this.PumpBridgeWhileBodyOwned();
                this.MarkTickPhase("idle_between_ticks");
                return;
            }
            this.LogNativeLocalPlayerReadinessIfBlocked();
            ScreenEmbodimentState nativeLocalState = this.GetEmbodimentState();
            string? stalledReport = Interlocked.Exchange(ref this.pendingStalledTickReport, null);
        if (stalledReport is not null) this.Monitor.Log(stalledReport, LogLevel.Warn);

            this.LogStageOnce("observe_bridge_generation");
        this.ObserveBridgeGeneration(nativeLocalState);
        this.LogStageOnce("observe_bridge_generation_done");
            this.LogStageOnce("observe_chat_pipe");
        this.ObserveNativeChatPipeDeliveries(nativeLocalState);
        this.LogStageOnce("observe_chat_pipe_done");
            this.LogStageOnce("observe_navigation_pipe");
        this.ObserveNavigationPipeDeliveries(nativeLocalState);
        this.LogStageOnce("observe_navigation_pipe_done");
            this.LogStageOnce("observe_execution_responses");
        this.ObserveExecutionResponsePipeDeliveries(nativeLocalState);
        this.LogStageOnce("observe_execution_responses_done");
        this.LogStageOnce("observe_terminal_receipts");
            this.ObserveTerminalReceiptDeliveries(nativeLocalState);
        this.LogStageOnce("observe_terminal_receipts_done");
            Volatile.Write(ref this.tickWatchdogPhase, "pipe_drain");
            this.LogStageOnce("bridge_drain");
        this.DrainLocalPipeBridge(nativeLocalState);
        this.LogStageOnce("bridge_drain_done");
            this.LogNativeLocalPipelineHeartbeat();
            this.LogStageOnce("executions_update");
            nativeLocalState.Executions?.Update();
            this.DeliverHeldExecutionResponses(nativeLocalState);
            this.LogStageOnce("executions_update_done");
            // The Body Program successor pump must run on the native-local player
            // lane exactly like the formal lane: it auto-starts dependency-free
            // sources and exact successors and parks when no authenticated
            // admission/native seams are wired. Without it, an accepted A→B
            // program stays pending on this fixture topology.
            // The program pump is the other half that runs on this lane, and one freeze followed a program submission:
        // its own markers make the difference visible.
        this.LogStageOnce("program_pump");
        nativeLocalState.BodyProgramController?.Update();
        this.LogStageOnce("program_pump_done");
            // Every Mod-side step of this lane now prints its own marker, so the LAST line of a frozen log names either the
        // step that never returned or `idle_between_ticks` - which means the Mod finished its tick and the hang is in
        // the engine own update, a different investigation entirely.
        this.LogStageOnce("npc_pager_observe");
        // The modal observer runs BEFORE the pager: a mount is the news, and the pager may drive the box it just saw
        // several pages forward inside this same tick.
        this.modalTransitionObserver?.Observe(nativeLocalState.BridgeSession);
        this.npcDialoguePager?.Observe(nativeLocalState.BridgeSession);
        this.LogStageOnce("stop_observation");
            this.PublishPendingStopObservation(nativeLocalState);
            this.MarkTickPhase("idle_between_ticks");
            return;
        }
        this.TryInitializeNativeFixtureScenario();
        this.TryStartHostAutomation();
        this.TryStartFarmhandProvisioner();
        this.hostFarmhandProvisioner?.Update();
        this.TryObserveNativeAutomationClientExit();
        this.TryTriggerNativeSave();
        this.VerifySharedWorldTalkToNpcJoin();
        this.TryInitializeNativeFixtureScenario();
        if (this.farmhandProvisioner is not null && this.farmhandProvisioner.Update())
        {
            if (!this.farmhandProvisioner.IsReady)
                this.farmhandProvisioningTerminal = true;
        }
        else if (this.provisioningProbe is not null && this.provisioningProbe.Update())
        {
            this.provisioningProbe = null;
        }

        this.TryInitializeEmbodiment();
        if (this.hostRoleConfigured || this.provisioningConfigurationRejected || this.hostFarmhandProvisioner is not null || !Context.IsWorldReady || !this.IsConfiguredAiScreen(out _, out _))
            return;

        ScreenEmbodimentState state = this.GetEmbodimentState();
        this.ObserveBridgeGeneration(state);
        this.ObserveNativeChatPipeDeliveries(state);
        this.ObserveNavigationPipeDeliveries(state);
        this.ObserveExecutionResponsePipeDeliveries(state);
        this.ObserveTerminalReceiptDeliveries(state);
        this.DrainLocalPipeBridge(state);
        state.Executions?.Update();
        this.DeliverHeldExecutionResponses(state);
        // The Body Program successor pump is a pure game-thread continuation
        // owner: it auto-starts dependency-free sources and exact successors and
        // parks when no authenticated admission/native seams are wired, so it
        // never waits for Host IPC or invents a challenge/grant while the
        // transport bridge route is still absent.
        state.BodyProgramController?.Update();
        this.ReleaseNativeWorkATerminalProgramLeftHeld(state);
        // WHY THE PUMP HAS NOTHING TO DISPATCH, ONCE A SECOND. Measured 2026-11-26 (run 111): ten submissions accepted and the client never dequeued a single
        // execution, so it planned, was admitted, and nothing started - and no line said which node it was waiting on.
        if (++state.BodyProgramPumpDiagnosticFrames % 300 == 0 && state.BodyProgramController is not null)
            this.Monitor.Log($"GameBuddy body program pump;{state.BodyProgramController.PumpSummary()}.", LogLevel.Info);
        this.modalTransitionObserver?.Observe(state.BridgeSession);
        this.npcDialoguePager?.Observe(state.BridgeSession);
        this.PublishPendingStopObservation(state);
    }

    /// <summary>
    /// Settle the native execution a program that is already over left behind.
    /// </summary>
    /// <remarks>
    /// MEASURED 2026-12-07 (`multiplayer-loop-2c047365`): the pump reported `nodes=18/18 terminal; open=true;
    /// states=Cancelled:1,RecoveryRequired:1` and the execution manager still published `activeExecution { action:
    /// move_to_tile, executionId 799650d2…, ownerKind: body_owned_by_movement }` for the next twelve minutes. The Host's stall
    /// wake refuses while an execution is set (`shouldSendPairedStallWake`), so ONE leftover record silently turned off the
    /// mechanism that exists to notice a body doing nothing - the run looked merely slow.
    ///
    /// A program with no node left cannot own that execution, so it is cancelled here with a reason code that says exactly
    /// what happened. The cancellation produces a receipt, which is what makes the fact visible to the Host instead of
    /// disappearing with the frame. It cannot cancel legitimate work: a live program always has a non-terminal node, and
    /// `HasNonTerminalProgram` is false only when every program in the journal is over.
    /// </remarks>
    private void ReleaseNativeWorkATerminalProgramLeftHeld(ScreenEmbodimentState state)
    {
        if (state.BodyProgramController is null || state.Executions is null) return;
        if (state.BodyProgramController.HasNonTerminalProgram) return;
        if (state.Executions.DescribeActiveExecution() is not { } active) return;
        // A BARE REQUEST IS NOT A PROGRAM'S LEFTOVER. The release exists for an execution a program that is already over left
        // behind; a request no node ever bound (the Host's own `execution_request`, which every shared-world gate runner and
        // every bare tool call uses) has no program to be left by, and cancelling it stops the walk it asked for. Measured
        // 2026-12-08: `approach=cancelled` one step into an `accompany_player` walk, reason `program_terminal_while_native_in_flight`.
        if (!state.BodyProgramController.BindsExecution(active.ExecutionId)) return;
        state.Executions.CancelActiveExecution("program_terminal_while_native_in_flight");
    }

    private bool TryStartNativeLanServer()
    {
        try
        {
            FieldInfo? multiplayerField = HarmonyEngineTargetCatalog.ResolveField(HarmonyEngineTargetCatalog.Game1MultiplayerField);
            object? multiplayer = multiplayerField?.GetValue(null);
            MethodInfo? startServer = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.MultiplayerStartServer);
            if (multiplayer is null || startServer is null || startServer.GetParameters().Length != 0)
            {
                this.Monitor.Log($"GameBuddy HostAutomation native LAN adapter lookup failed: field={(multiplayer is not null)}, method={(startServer is not null)}.", LogLevel.Error);
                return false;
            }
            this.Monitor.Log("GameBuddy HostAutomation invoking the target-version native Multiplayer.StartServer().", LogLevel.Info);
            startServer.Invoke(multiplayer, Array.Empty<object>());
            this.Monitor.Log($"GameBuddy HostAutomation native Multiplayer.StartServer() returned: server_present={Game1.server is not null}.", LogLevel.Info);
            return Game1.server is not null;
        }
        catch (Exception exception)
        {
            this.Monitor.Log($"GameBuddy HostAutomation native LAN server adapter failed: {exception.GetType().Name}/{exception.InnerException?.GetType().Name ?? "none"}.", LogLevel.Error);
            return false;
        }
    }

    private void OnDayStarted(object? sender, DayStartedEventArgs e)
    {
        // BEFORE THE GATE: a day start that reaches this screen and one that never arrives, and a day start that arrives while the AI state is
        // unavailable, all leave the night unsettled - and run 91's log carried only ONE settlement line (the load), so this names which.
        this.Monitor.Log(
            $"GameBuddy day_started observed on this screen;ai_state={this.TryGetAiState(out _).ToString().ToLowerInvariant()}.",
            LogLevel.Info);
        this.sleepLifecycle?.ObserveDayStarted();
        SleepAndAdvanceDayLifecycle.SettleStandingSettlementMenuNoLifecycleCanCommit(
            this.sleepLifecycle,
            Game1.activeClickableMenu);
        this.DismissQuestionTheEndedDayLeftStanding();
        if (!this.TryGetAiState(out ScreenEmbodimentState state))
            return;
        ExecutionManager executions = state.Executions!;
        executions.ObserveDayAdvanceDayStarted();
        // THE NIGHT'S OWN RECEIPT, BEFORE THE BOUNDARY RETIRES IT: its completion condition is this very event, and the sweep below clears
        // every in-flight execution (runs 83-87: crossed night, live bridge, `no_receipt`).
        executions.SettleDayAdvanceBeforeLifecycleInvalidation();
        executions.InvalidateForLifecycle("day_started");
        this.PublishLifecycle(state, "connected", "day_started");
    }

    /// <summary>
    /// A question still on screen when a new day begins belongs to the day that ended. The pager knows which day the
    /// box appeared on, because it is the only thing that watched it arrive.
    /// </summary>
    private void DismissQuestionTheEndedDayLeftStanding()
    {
        if (this.npcDialoguePager is not { } pager)
            return;
        SleepAndAdvanceDayLifecycle.StandingQuestionOutcome outcome =
            SleepAndAdvanceDayLifecycle.DismissQuestionLeftFromAnEndedDay(
                pager.StandingBox,
                pager.StandingBoxDay,
                pager.CurrentDay);
        if (outcome != SleepAndAdvanceDayLifecycle.StandingQuestionOutcome.Dismissed)
            return;
        this.Monitor.Log(
            "GameBuddy closed the question the ended day left standing; "
                + $"raised_on_day={pager.StandingBoxDay};now_day={pager.CurrentDay}.",
            LogLevel.Info);
    }

    private void OnWarped(object? sender, WarpedEventArgs e)
    {
        if (this.nativeLocalUseObeliskFixturePending is NativeLocalUseObeliskFixturePending obeliskPending && e.Player == Game1.player)
        {
            // The location is final here, so the structure can be placed once and survive.
            if (e.NewLocation is Farm obeliskFarm
                && string.Equals(obeliskFarm.NameOrUniqueName, obeliskPending.FarmName, StringComparison.Ordinal)
                && e.Player.Tile == obeliskPending.StandingTile)
            {
                StardewValley.Buildings.Building? placed = obeliskFarm.buildings.FirstOrDefault(candidate => candidate is not null
                    && candidate.buildingType.Value == obeliskPending.BuildingType
                    && candidate.tileX.Value == (int)obeliskPending.Origin.X
                    && candidate.tileY.Value == (int)obeliskPending.Origin.Y);
                if (placed is null)
                {
                    placed = new StardewValley.Buildings.Building(obeliskPending.BuildingType, obeliskPending.Origin);
                    placed.daysOfConstructionLeft.Value = 0;
                    obeliskFarm.buildings.Add(placed);
                    obeliskFarm.updateLayout();
                }
                placed.daysOfConstructionLeft.Value = 0;

                // Ask the questions the ACTION will ask, not the ones the fixture already knows the
                // answer to. Re-testing the chosen type and Contains() on the object just added proved
                // nothing: the first live run passed those and was still refused with
                // obelisk_out_of_reach, because the actor was outside the interaction ring while the
                // check compared against the building ORIGIN tile.
                e.Player.Position = obeliskPending.StandingTile * Game1.tileSize;
                string publishedId = ExecutionManager.BuildObeliskTargetId(
                    "building",
                    obeliskFarm.NameOrUniqueName,
                    placed.buildingType.Value,
                    placed.tileX.Value,
                    placed.tileY.Value);
                ExecutionManager.ObeliskFixtureProbe probe = ExecutionManager.ProbeObeliskFixture(
                    obeliskFarm,
                    (int)placed.tileX.Value,
                    (int)placed.tileY.Value,
                    (int)e.Player.TilePoint.X,
                    (int)e.Player.TilePoint.Y,
                    publishedId);
                if (probe.Resolvable)
                {
                    this.nativeLocalUseObeliskFixturePending = null;
                    this.nativeLocalPlayerFixtureInitialized = true;
                    this.Monitor.Log(
                        "GameBuddy native-local-player initialized use_obelisk precondition before bridge attachment: "
                            + $"building_type={placed.buildingType.Value};tile={placed.tileX.Value},{placed.tileY.Value};"
                            + $"size={placed.tilesWide.Value}x{placed.tilesHigh.Value};"
                            + $"standing={(int)obeliskPending.StandingTile.X},{(int)obeliskPending.StandingTile.Y};"
                            + $"placed_after_warp=true;building_count={obeliskFarm.buildings.Count};"
                            + $"probe_tile={probe.TileX},{probe.TileY};probe_route={probe.Route};probe_identity_matches=true;probe_in_ring=true",
                        LogLevel.Info);
                    return;
                }
                this.nativeLocalUseObeliskFixturePending = null;
                this.nativeLocalPlayerFixtureTerminal = true;
                this.Monitor.Log(
                    "GameBuddy native-local-player fixture setup failed: scenario=native_use_obelisk_v1; "
                        + "error=fixture_native_local_use_obelisk_building_not_resolvable_after_warp",
                    LogLevel.Error);
                return;
            }
            this.nativeLocalUseObeliskFixturePending = null;
            this.nativeLocalPlayerFixtureTerminal = true;
            this.Monitor.Log(
                "GameBuddy native-local-player fixture setup failed: scenario=native_use_obelisk_v1; "
                    + $"error=fixture_native_local_use_obelisk_warp_landed_elsewhere;location={e.NewLocation?.NameOrUniqueName};tile={(int)e.Player.Tile.X},{(int)e.Player.Tile.Y}",
                LogLevel.Error);
            return;
        }
        if (this.nativeLocalBaitCrabPotFixturePending is NativeLocalBaitCrabPotFixturePending baitPending && e.Player == Game1.player)
        {
            if (e.NewLocation is Farm farm && string.Equals(farm.NameOrUniqueName, baitPending.FarmName, StringComparison.Ordinal)
                && e.Player.Tile == baitPending.StandingTile
                && farm.objects.TryGetValue(baitPending.TargetTile, out StardewValley.Object? placed)
                && ReferenceEquals(placed, baitPending.Pot) && baitPending.Pot.QualifiedItemId == "(O)710"
                && baitPending.Pot.owner.Value == baitPending.OwnerId && baitPending.Pot.bait.Value is null
                && e.Player.Items.Any(item => ReferenceEquals(item, baitPending.Bait) && item.QualifiedItemId == "(O)685" && item.Stack == 1))
            {
                this.nativeLocalBaitCrabPotFixturePending = null;
                this.nativeLocalPlayerFixtureInitialized = true;
                this.Monitor.Log($"GameBuddy native-local-player initialized bait-crab-pot precondition before bridge attachment: pot={(int)baitPending.TargetTile.X},{(int)baitPending.TargetTile.Y}; bait=(O)685; production alone invokes GameLocation.checkAction probe+commit and emits receipt.", LogLevel.Info);
                return;
            }
            this.nativeLocalBaitCrabPotFixturePending = null;
            this.nativeLocalPlayerFixtureTerminal = true;
            this.Monitor.Log("GameBuddy native-local-player fixture setup failed: scenario=native_bait_crab_pot_v1; error=fixture_native_local_bait_crab_pot_approach_unreachable; exception_type=InvalidOperationException.", LogLevel.Error);
            return;
        }
        if (this.nativeLocalPlaceCrabPotFixturePending is NativeLocalPlaceCrabPotFixturePending crabPotPending && e.Player == Game1.player)
        {
            if (e.NewLocation is Farm farm
                && string.Equals(farm.NameOrUniqueName, crabPotPending.FarmName, StringComparison.Ordinal)
                && !IsExcludedCrabPotLocation(farm)
                && StardewValley.Objects.CrabPot.IsValidCrabPotLocationTile(farm, (int)crabPotPending.TargetTile.X, (int)crabPotPending.TargetTile.Y)
                // The tile she is placed on, answered by the rule that decides whether she may stand there at all.
                && StardewBodyController.IsStandableTile(farm, e.Player, crabPotPending.StandingTile)
                && e.Player.Items.Count(item => ReferenceEquals(item, crabPotPending.CrabPot)) == 1
                && crabPotPending.CrabPot.QualifiedItemId == "(O)710"
                && crabPotPending.CrabPot.Stack == crabPotPending.CrabPotStack
                && crabPotPending.CrabPot.Stack > 0
                && IsCrabPotFixtureInventoryUnchanged(e.Player, crabPotPending))
            {
                e.Player.Position = crabPotPending.StandingTile * Game1.tileSize;
                this.nativeLocalPlaceCrabPotFixturePending = null;
                this.nativeLocalPlayerFixtureInitialized = true;
                this.Monitor.Log($"GameBuddy native-local-player initialized place-crab-pot precondition before bridge attachment: item=(O)710; target={(int)crabPotPending.TargetTile.X},{(int)crabPotPending.TargetTile.Y}; standing_tile={(int)crabPotPending.StandingTile.X},{(int)crabPotPending.StandingTile.Y}; production alone invokes CrabPot placement and emits receipt.", LogLevel.Info);
                return;
            }
            this.nativeLocalPlaceCrabPotFixturePending = null;
            this.nativeLocalPlayerFixtureTerminal = true;
            this.Monitor.Log("GameBuddy native-local-player fixture setup failed: scenario=native_place_crab_pot_v1; error=fixture_native_local_crab_pot_approach_unreachable; exception_type=InvalidOperationException.", LogLevel.Error);
            return;
        }
        if (this.nativeLocalDigArtifactSpotFixturePending is NativeLocalDigArtifactSpotFixturePending artifactPending && e.Player == Game1.player)
        {
            if (e.NewLocation is Farm farm
                && string.Equals(farm.NameOrUniqueName, artifactPending.FarmName, StringComparison.Ordinal)
                && farm.objects.Pairs.Any(pair => NativeItemPredicates.IsArtifactSpot(pair.Value))
                && farm.objects.TryGetValue(artifactPending.ArtifactTile, out StardewValley.Object? artifact)
                && NativeItemPredicates.IsArtifactSpot(artifact)
                && farm.isTileOnMap(artifactPending.ArtifactTile)
                && farm.terrainFeatures.ContainsKey(artifactPending.ArtifactTile) == false
                && farm.GetHoeDirtAtTile(artifactPending.ArtifactTile) is null
                && artifact is not StardewValley.Objects.IndoorPot
                && StardewBodyController.IsStandableTile(farm, e.Player, artifactPending.StandingTile)
                && e.Player.Items.OfType<Hoe>().Count() == 1
                && e.Player.Items.OfType<Hoe>().Single().UpgradeLevel == 0)
            {
                e.Player.Position = artifactPending.StandingTile * Game1.tileSize;
                this.nativeLocalDigArtifactSpotFixturePending = null;
                this.nativeLocalPlayerFixtureInitialized = true;
                this.Monitor.Log($"GameBuddy native-local-player initialized dig-artifact-spot precondition before bridge attachment: item={artifact.QualifiedItemId}; tile={(int)artifactPending.ArtifactTile.X},{(int)artifactPending.ArtifactTile.Y}; standing_tile={(int)artifactPending.StandingTile.X},{(int)artifactPending.StandingTile.Y}; production alone performs the native hoe interaction and emits source-only receipt.", LogLevel.Info);
                return;
            }
            Farm? diagnosticFarm = e.NewLocation as Farm;
            StardewValley.Object? diagnosticArtifact = diagnosticFarm is not null
                && diagnosticFarm.objects.TryGetValue(artifactPending.ArtifactTile, out StardewValley.Object? artifactAtExpectedTile)
                ? artifactAtExpectedTile
                : null;
            int diagnosticHoeCount = e.Player.Items.OfType<Hoe>().Count();
            bool diagnosticBasicHoe = diagnosticHoeCount == 1
                && e.Player.Items.OfType<Hoe>().Single().UpgradeLevel == 0;
            this.Monitor.Log($"[DEBUG-artifact-fixture] player_is_game1_player={e.Player == Game1.player}; new_location_is_farm={diagnosticFarm is not null}; farm_name_equal={diagnosticFarm is not null && string.Equals(diagnosticFarm.NameOrUniqueName, artifactPending.FarmName, StringComparison.Ordinal)}; source_count={(diagnosticFarm?.objects.Pairs.Count(pair => pair.Value.QualifiedItemId == "(O)590") ?? 0)}; source_present_at_expected_tile={diagnosticArtifact is not null}; source_qid_is_590={diagnosticArtifact?.QualifiedItemId == "(O)590"}; source_on_map={diagnosticArtifact is not null && diagnosticFarm!.isTileOnMap(artifactPending.ArtifactTile)}; source_terrain_absent={diagnosticFarm is not null && !diagnosticFarm.terrainFeatures.ContainsKey(artifactPending.ArtifactTile)}; source_hoedirt_absent={diagnosticFarm is not null && diagnosticFarm.GetHoeDirtAtTile(artifactPending.ArtifactTile) is null}; source_indoor_pot={diagnosticArtifact is StardewValley.Objects.IndoorPot}; standing_on_map={diagnosticFarm is not null && diagnosticFarm.isTileOnMap(artifactPending.StandingTile)}; standing_standable={diagnosticFarm is not null && StardewBodyController.IsStandableTile(diagnosticFarm, e.Player, artifactPending.StandingTile)}; standing_occupied_use_farmer_tile_false={diagnosticFarm is not null && diagnosticFarm.IsTileOccupiedBy(artifactPending.StandingTile, ~CollisionMask.Farmers, CollisionMask.None, useFarmerTile: false)}; hoe_count={diagnosticHoeCount}; basic_hoe={diagnosticBasicHoe}; player_tile={(int)e.Player.Tile.X},{(int)e.Player.Tile.Y}; expected_standing_tile={(int)artifactPending.StandingTile.X},{(int)artifactPending.StandingTile.Y}.", LogLevel.Error);
            this.nativeLocalDigArtifactSpotFixturePending = null;
            this.nativeLocalPlayerFixtureTerminal = true;
            this.Monitor.Log("GameBuddy native-local-player fixture setup failed: scenario=native_dig_artifact_spot_v1; error=fixture_native_local_artifact_spot_approach_unreachable; exception_type=InvalidOperationException.", LogLevel.Error);
            return;
        }
        if (this.nativeLocalMoveStallProbePending is NativeLocalMoveStallProbePending stallPending && e.Player == Game1.player)
        {
            // The warp has settled; e.Player.Tile is now the ACTUAL post-warp
            // standing tile. Rebuild the three-collinear arrangement from it so
            // the runner's A+(0,2) target really crosses the blocker.
            if (e.NewLocation is not Farm location
                || !string.Equals(location.NameOrUniqueName, stallPending.FarmName, StringComparison.Ordinal))
            {
                this.nativeLocalMoveStallProbePending = null;
                this.nativeLocalPlayerFixtureTerminal = true;
                this.Monitor.Log("GameBuddy native-local-player fixture setup failed: scenario=native_move_stall_probe; error=fixture_native_move_stall_warp_wrong_location; exception_type=InvalidOperationException.", LogLevel.Error);
                return;
            }

            Vector2 actualA = e.Player.Tile;
            Vector2 blockB = new(actualA.X, actualA.Y + 1f);
            Vector2 targetC = new(actualA.X, actualA.Y + 2f);
            if (!IsMoveStallLineWalkable(location, actualA, blockB, targetC) || !PlannerRoutesThrough(location, actualA, blockB, targetC))
            {
                this.nativeLocalMoveStallProbePending = null;
                this.nativeLocalPlayerFixtureTerminal = true;
                this.Monitor.Log($"GameBuddy native-local-player fixture setup failed: scenario=native_move_stall_probe; error=fixture_native_move_stall_post_warp_geometry_failed; actor_tile={actualA.X},{actualA.Y}; blocker_tile={blockB.X},{blockB.Y}; target_tile={targetC.X},{targetC.Y}; exception_type=InvalidOperationException.", LogLevel.Error);
                return;
            }

            if (stallPending.UseHorseBlock)
            {
                // A parked Horse is the generic NPC-class blocker: no schedule,
                // base empty behaviorOnFarmerPushing (Horse.cs does not override
                // it), farmerPassesThrough=false while idle.
                StardewValley.Characters.Horse horse = new(Guid.NewGuid(), (int)blockB.X, (int)blockB.Y);
                horse.Name = "ProbeHorse";
                location.addCharacter(horse);
                horse.currentLocation = location;
                if (!location.characters.Contains(horse) || horse.currentLocation != location)
                {
                    this.nativeLocalMoveStallProbePending = null;
                    this.nativeLocalPlayerFixtureTerminal = true;
                    this.Monitor.Log("GameBuddy native-local-player fixture setup failed: scenario=native_move_stall_probe; error=fixture_native_move_stall_horse_placement_failed; exception_type=InvalidOperationException.", LogLevel.Error);
                    return;
                }
            }
            else
            {
                StardewValley.Characters.Pet pet = new((int)blockB.X, (int)blockB.Y, "0", "Dog");
                pet.Name = "Dog";
                pet.homeLocationName.Value = location.NameOrUniqueName;
                pet.grantedFriendshipForPet.Value = false;
                pet.friendshipTowardFarmer.Value = 0;
                location.addCharacter(pet);
                pet.currentLocation = location;
                if (!location.characters.Contains(pet) || pet.currentLocation != location || pet.petId.Value == Guid.Empty || pet.grantedFriendshipForPet.Value || pet.friendshipTowardFarmer.Value != 0)
                {
                    this.nativeLocalMoveStallProbePending = null;
                    this.nativeLocalPlayerFixtureTerminal = true;
                    this.Monitor.Log("GameBuddy native-local-player fixture setup failed: scenario=native_move_stall_probe; error=fixture_native_move_stall_pet_placement_failed; exception_type=InvalidOperationException.", LogLevel.Error);
                    return;
                }
            }

            this.nativeLocalMoveStallProbePending = null;
            this.nativeLocalPlayerFixtureInitialized = true;
            this.Monitor.Log($"GameBuddy native-local-player initialized move-stall probe precondition before bridge attachment: blocker={(stallPending.UseHorseBlock ? "horse" : "pet")}; actor_tile={actualA.X},{actualA.Y}; blocker_tile={blockB.X},{blockB.Y}; target_tile={targetC.X},{targetC.Y}; production alone plans, walks, collides and emits the receipt.", LogLevel.Info);
            return;
        }
        if (this.nativeLocalClearHoeDirtFixturePending is NativeLocalClearHoeDirtFixturePending hoeDirtPending && e.Player == Game1.player)
        {
            if (e.NewLocation is Farm farm
                && string.Equals(farm.NameOrUniqueName, hoeDirtPending.FarmName, StringComparison.Ordinal)
                && farm.terrainFeatures.TryGetValue(hoeDirtPending.DirtTile, out StardewValley.TerrainFeatures.TerrainFeature? feature)
                && feature is StardewValley.TerrainFeatures.HoeDirt { crop: null }
                // The just-warped Player now occupies this prevalidated tile. `IsStandableTile` admits the actor's own
                // tile without asking the collision test, so the arrival needs no exemption - and the tile's answer is
                // the planner's, not the map's.
                && StardewBodyController.IsStandableTile(farm, e.Player, hoeDirtPending.StandingTile))
            {
                e.Player.Position = hoeDirtPending.StandingTile * Game1.tileSize;
                this.nativeLocalClearHoeDirtFixturePending = null;
                this.nativeLocalPlayerFixtureInitialized = true;
                this.Monitor.Log($"GameBuddy native-local-player initialized clear-hoedirt precondition before bridge attachment: tile={(int)hoeDirtPending.DirtTile.X},{(int)hoeDirtPending.DirtTile.Y}; standing_tile={(int)hoeDirtPending.StandingTile.X},{(int)hoeDirtPending.StandingTile.Y}; crop=none; indoor_pot=false. Production alone invokes exactly one Pickaxe hit and emits receipt.", LogLevel.Info);
                return;
            }
            this.nativeLocalClearHoeDirtFixturePending = null;
            this.nativeLocalPlayerFixtureTerminal = true;
            this.Monitor.Log("GameBuddy native-local-player fixture setup failed: scenario=native_clear_hoedirt_v1; error=fixture_native_local_clear_hoedirt_approach_unreachable; exception_type=InvalidOperationException.", LogLevel.Error);
            return;
        }
        if (this.nativeLocalCollectAnimalProductFixturePending is NativeLocalCollectAnimalProductFixturePending productPending && e.Player == Game1.player)
        {
            if (e.NewLocation is StardewValley.AnimalHouse productHouse
                && string.Equals(productHouse.NameOrUniqueName, productPending.AnimalHouseName, StringComparison.Ordinal)
                && productHouse.animals.TryGetValue(productPending.AnimalId, out FarmAnimal? animal)
                && animal.isAdult() && animal.currentProduce.Value == productPending.ProduceId
                && e.Player.Items.OfType<Tool>().Any(tool => productPending.ToolKind == "milk_pail" ? tool is MilkPail : tool is Shears))
            {
                bool productInRange = Math.Abs((int)e.Player.Tile.X - (int)animal.Tile.X) <= 1
                    && Math.Abs((int)e.Player.Tile.Y - (int)animal.Tile.Y) <= 1;
                Vector2 productStandingTile = e.Player.Tile;
                bool approachAvailable = productInRange || TryFindNativeLocalAnimalProductApproach(productHouse, animal, out productStandingTile);
                if (approachAvailable)
                {
                    // The AnimalHouse may move an animal while rehydrating. This only
                    // establishes a freshly validated player position; no collection,
                    // output, inventory, tool-use, or receipt is produced by fixture setup.
                    if (!productInRange)
                        e.Player.Position = productStandingTile * Game1.tileSize;
                    this.nativeLocalCollectAnimalProductFixturePending = null;
                    this.nativeLocalPlayerFixtureInitialized = true;
                    this.Monitor.Log($"GameBuddy native-local-player initialized collect-animal-product precondition before bridge attachment: animal={animal.type.Value}; tile={(int)animal.Tile.X},{(int)animal.Tile.Y}; produce=(O){productPending.ProduceId}; tool={productPending.ToolKind}. Production alone invokes collection, clears product, adds inventory output, and emits receipt.", LogLevel.Info);
                    return;
                }
            }
            string productLocation = e.NewLocation?.NameOrUniqueName ?? "none";
            string productAnimal = e.NewLocation is StardewValley.AnimalHouse diagnosticHouse && diagnosticHouse.animals.TryGetValue(productPending.AnimalId, out FarmAnimal? diagnosticAnimal)
                ? $"type={diagnosticAnimal.type.Value};tile={(int)diagnosticAnimal.Tile.X},{(int)diagnosticAnimal.Tile.Y};adult={diagnosticAnimal.isAdult()};produce={diagnosticAnimal.currentProduce.Value ?? "none"}"
                : "missing";
            this.nativeLocalCollectAnimalProductFixturePending = null;
            this.nativeLocalPlayerFixtureTerminal = true;
            this.Monitor.Log($"GameBuddy native-local-player fixture setup failed: scenario=native_collect_animal_product_v1; error=fixture_native_collect_animal_product_approach_unreachable; expected_house={productPending.AnimalHouseName}; new_location={productLocation}; expected_animal={productPending.AnimalId}; animal={productAnimal}; player={(int)e.Player.Tile.X},{(int)e.Player.Tile.Y}; expected_produce={productPending.ProduceId}; tool={productPending.ToolKind}; exception_type=InvalidOperationException.", LogLevel.Error);
            return;
        }
        if (this.nativeLocalFeedFixturePending is NativeLocalFeedFixturePending pending && e.Player == Game1.player)
        {
            if (e.NewLocation is StardewValley.AnimalHouse location
                && string.Equals(location.NameOrUniqueName, pending.AnimalHouseName, StringComparison.Ordinal)
                && Math.Abs((int)e.Player.Tile.X - (int)pending.TroughTile.X) <= 1
                && Math.Abs((int)e.Player.Tile.Y - (int)pending.TroughTile.Y) <= 1
                && location.doesTileHaveProperty((int)pending.TroughTile.X, (int)pending.TroughTile.Y, "Trough", "Back") is not null
                && !location.objects.ContainsKey(pending.TroughTile)
                && !e.Player.Items.OfType<StardewValley.Object>().Any(item => item.QualifiedItemId == "(O)178" && item.Stack > 0)
                && e.Player.addItemToInventory(ItemRegistry.Create<StardewValley.Object>("(O)178", 2)) is null
                && e.Player.Items.OfType<StardewValley.Object>().Count(item => item.QualifiedItemId == "(O)178" && item.Stack == 2) == 1)
            {
                this.nativeLocalFeedFixturePending = null;
                this.nativeLocalPlayerFixtureInitialized = true;
                this.Monitor.Log($"GameBuddy native-local-player initialized feed-animal precondition before bridge attachment: animal_house={location.NameOrUniqueName}; trough={pending.TroughTile.X},{pending.TroughTile.Y}; standing_tile={e.Player.Tile.X},{e.Player.Tile.Y}; hay=2. Production alone performs native feed, consumes Hay, fills the trough, and emits receipt.", LogLevel.Info);
                return;
            }
            this.nativeLocalFeedFixturePending = null;
            this.nativeLocalPlayerFixtureTerminal = true;
            this.Monitor.Log("GameBuddy native-local-player fixture setup failed: scenario=native_feed_animal_v1; error=fixture_native_feed_animal_trough_approach_unreachable; exception_type=InvalidOperationException.", LogLevel.Error);
            return;
        }
        if (this.TryGetAiState(out ScreenEmbodimentState state) && e.Player.UniqueMultiplayerID == Game1.player.UniqueMultiplayerID)
        {
            ExecutionManager executions = state.Executions!;
            string? oldLocationName = e.OldLocation?.NameOrUniqueName;
            string? newLocationName = e.NewLocation?.NameOrUniqueName;
            if (NavigationWarpLifecycle.ShouldDeferClientWarp(
                    Game1.IsClient,
                    Game1.currentLocation?.NameOrUniqueName,
                    oldLocationName,
                    newLocationName,
                    executions.ExpectsSameMapWarp(newLocationName)))
            {
                this.Monitor.Log(
                    $"[nav-client-warp-deferred] old={oldLocationName ?? "none"};new={newLocationName ?? "none"};"
                        + $"game_loc={Game1.currentLocation?.NameOrUniqueName ?? "null"};tile={(int)e.Player.Tile.X},{(int)e.Player.Tile.Y}",
                    LogLevel.Info);
                return;
            }
            NavigationWarpLifecycle.Settle(
                executions,
                e.Player == Game1.player,
                oldLocationName,
                newLocationName,
                (int)e.Player.Tile.X,
                (int)e.Player.Tile.Y);
            this.PublishSemantic(state, "snapshot_changed", "warped");
        }

    }

    private void OnSaving(object? sender, SavingEventArgs e)
    {
        // The save's first edge. A game that ends inside its own save leaves this instant and no `Saved`, which is
        // the shape a save that never finished reads as - and the shape a dead Player Host could only be guessed at
        // before this edge existed (`.tmp/lane-whycrah.md` §3.3).
        ModTrace.NoteLifecycleEdge(ModTrace.SavingSpanName);
        this.hostFarmhandProvisioner?.OnSaving();
        if (!this.TryGetAiState(out ScreenEmbodimentState state))
            return;
        ExecutionManager executions = state.Executions!;
        executions.InvalidateForLifecycle("saving");
        this.PublishLifecycle(state, "world_unavailable", "saving");
    }

    private void OnSaved(object? sender, SavedEventArgs e)
    {
        ModTrace.NoteLifecycleEdge(ModTrace.SavedSpanName);
        this.sleepLifecycle?.ObserveSaved();
        if (this.TryGetAiState(out ScreenEmbodimentState savedState))
            savedState.Executions!.ObserveDayAdvanceSaved();
        // A request can arrive while the previous native SaveGameMenu cycle is
        // still settling. Release the latch at the authoritative Saved
        // edge so a newly pending attachment can request its own native save.
        this.nativeSaveMenuOpened = false;
    }

    private void OnReturnedToTitle(object? sender, ReturnedToTitleEventArgs e)
    {
        // The traverse out of a world: without it a trace cannot tell a session that was left from one that was
        // killed, which is the whole difference a crashed Player Host turns on.
        ModTrace.NoteLifecycleEdge(ModTrace.ReturnedToTitleSpanName);
        this.salientEventFilter.Reset();
        this.hostFarmhandProvisioner?.OnReturnedToTitle();
        this.companionStatus.SetConnection(CompanionConnection.AwaitingFarmhand, CompanionBubbleNowMs());
        this.companionPeerConnection = CompanionConnection.AwaitingFarmhand;
        this.companionPeerSeenConnected = false;
        this.companionBoundFarmhandId = 0;
        // A DRAFT NEVER CROSSES A WORLD. The sentence belongs to the farm it was typed for: a player who was refused, walked
        // away from the box, and loaded a different save would otherwise find the older farm's words waiting under their
        // next key press.
        this.refusedNativeChatDrafts.Clear();
        // AND THE LINES STILL WAITING FOR AN ANSWER: a rejection can arrive after this world is gone, and restoring one into
        // the NEXT world would be the same leak one hop later.
        this.pendingPlayerInputs.Clear();
        // A failure reported for the last world must not silence the first one in the next.
        this.companionPresentationFailureLogged = false;
        this.companionSessionHosting?.End();
        this.worldCreationBootstrap?.OnReturnedToTitle();
        this.nativeSaveMenuOpened = false;
        this.farmhandProvisioner?.Disconnect();
        this.farmhandProvisioner = null;
        this.nativeLocalPlayerFixtureStarted = false;
        this.nativeLocalPlayerFixtureInitialized = false;
        this.nativeLocalPlayerFixtureTerminal = false;
        this.nativeLocalPlayerFixtureDeadlineUnixMs = 0;
        // The locale wait is re-armed with the fixture, exactly as its load deadline is: a world
        // that ends while the engine had not yet applied the configured language must not carry
        // that attempt's spent deadline into the next one.
        this.nativeLocalPlayerFixtureLocaleWait = null;
        this.nativeLocalPlayerFixtureLastReadinessLogUnixMs = 0;
        this.nativeLocalPlayerFixtureBootstrapInvoked = false;
        this.nativeLocalPlayerFixtureBootstrapTerminal = false;
        this.nativeLocalFeedFixturePending = null;
        this.nativeLocalCollectAnimalProductFixturePending = null;
        this.nativeLocalClearHoeDirtFixturePending = null;
        this.nativeLocalDigArtifactSpotFixturePending = null;
        this.nativeLocalPlaceCrabPotFixturePending = null;
        this.nativeLocalBaitCrabPotFixturePending = null;
        this.farmhandProvisioningTerminal = false;
        this.nextFarmhandProvisionerAttemptAtMs = 0;
        ScreenEmbodimentState state = this.GetEmbodimentState();
        this.embodimentInitialized = false;
        if (state.Executions is not null)
        {
            state.Executions.InvalidateForLifecycle("returned_to_title");
            this.PublishLifecycle(state, "world_unavailable", "returned_to_title");
        }
        this.ClearState(state, "returned_to_title");
        this.embodimentInitialized = false;
        // THE PROCESS-GLOBAL RENDER OWNERSHIP GOES BACK WITH THE WORLD. The headless render patches and the active owner are
        // statics on `WindowModeController`, so leaving them installed across a world means the next world (and, in an
        // Integration assembly, the next test in the same process) renders under an owner that belongs to a world that is gone.
        // Releasing here is the owning layer's job: the controller is the thing that took it.
        this.windowModeController?.Release();
        this.windowModeController = null;
        this.Monitor.Log($"GameBuddy cleared local embodiment state for screen {Context.ScreenId}.", LogLevel.Trace);
    }

    private void StatusCommand(string command, string[] args)
    {
        if (!this.RequireAiWorld(out ScreenEmbodimentState state))
            return;
        this.Monitor.Log(System.Text.Json.JsonSerializer.Serialize(state.Executions!.CreateSnapshot(), BridgeProtocol.JsonOptions), LogLevel.Info);
    }

    private void CancelCommand(string command, string[] args)
    {
        if (!this.RequireNativeLocalPlayerFixture(out ScreenEmbodimentState state))
            return;
        LocalExecutionReceipt receipt = state.Executions!.CancelActiveExecution("local_console_cancel");
        this.Monitor.Log(System.Text.Json.JsonSerializer.Serialize(receipt), LogLevel.Info);
    }

    /// <summary>
    /// One pushed action policy. The Host sends the same two denial keys `config.json` carries, so a
    /// player's settings save reaches a RUNNING world as a message on the authenticated bridge rather
    /// than as a disk poll; <see cref="Entry"/> says why the file is still read once at startup.
    /// </summary>
    private string? HandleFarmhandActionPolicy(ScreenEmbodimentState state, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeInbound(json, "farmhand_action_policy_request", out BridgeEnvelope<FarmhandActionPolicy>? request, out string parseReason, "deniedActions", "deniedActionFamilies")
            || request is null)
        {
            this.Monitor.Log($"GameBuddy rejected a malformed Farmhand action policy push: {parseReason}.", LogLevel.Warn);
            return this.SerializeError(state, correlationId, parseReason);
        }
        // The pushed pair is laid OVER the startup-loaded config rather than replacing it. The file
        // owns everything the policy does not - the bridge credentials, the fixture fields and the
        // test-only ExperimentalActions opt-in - and a frame that carried those would be a second
        // config authority. The copy is local: `this.config` keeps matching config.json on disk, so
        // the scope persist below never writes a Host-pushed policy back as the player's own.
        ModConfig pushed = this.config with
        {
            DeniedActions = request.Payload.DeniedActions,
            DeniedActionFamilies = request.Payload.DeniedActionFamilies,
        };
        if (!this.ApplyFarmhandActionPolicy(state, pushed))
        {
            this.Monitor.Log("GameBuddy refused a pushed Farmhand action policy that names something the catalogue does not declare.", LogLevel.Warn);
            return this.SerializeError(state, correlationId, "invalid_farmhand_action_policy");
        }
        return null;
    }

        /// <summary>
        /// One pushed hook table. The Host judged the vocabulary before sending it (`host/src/behaviour-hooks.ts`), so this
        /// handler applies it verbatim and answers nothing: an empty list is a statement that the card has no hooks, not an
        /// absent frame, and the scan stops with it.
        /// </summary>
        /// <summary>
    /// The wire's edge word as the envelope's own type, or false when it is not one of the two crossings.
    ///
    /// <para>
    /// REFUSED RATHER THAN DEFAULTED: a rule whose edge the scan cannot name is a wire disagreement, and treating it as "either
    /// edge" would silently turn a card's `enter` back into "every scan" - which is the behaviour this field exists to remove.
    /// </para>
    /// </summary>
    private static bool TryParseHookEdge(string? word, out HookEdge edge)
    {
        switch (word)
        {
            case "enter":
                edge = HookEdge.Enter;
                return true;
            case "leave":
                edge = HookEdge.Leave;
                return true;
            default:
                edge = HookEdge.Enter;
                return false;
        }
    }

private string? HandleFarmhandBehaviourHooks(ScreenEmbodimentState state, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeInbound(json, "farmhand_behaviour_hooks_request", out BridgeEnvelope<FarmhandBehaviourHooks>? envelope, out string parseReason)
            || envelope?.Payload is null)
        {
            this.Monitor.Log($"GameBuddy rejected a malformed Farmhand behaviour-hooks push: {parseReason}.", LogLevel.Warn);
            return this.SerializeError(state, correlationId, parseReason);
        }

        List<HookRule> rules = new();
        foreach (FarmhandBehaviourHook hook in envelope.Payload.Hooks)
        {
            // THE MOD REFUSES BY NAME WHAT IT CANNOT ACT ON: an unknown point would never hold, and an action outside the
            // posture family would be a launch this scan has no way to describe. The Host's own validator already refuses
            // both, so reaching here with one is a wire disagreement rather than a card mistake - and it fails closed.
            if (!HookSafetyEnvelope.IsKnownPoint(hook.Point))
                return this.SerializeError(state, correlationId, "invalid_farmhand_behaviour_hook_point");
            if (!FarmhandActionCatalog.IsPostureAction(hook.ActionId))
                return this.SerializeError(state, correlationId, "invalid_farmhand_behaviour_hook_action");
            // THE EDGE TRAVELS WITH THE RULE. Dropping it here is what made every rule a level question, so a condition that stayed
            // true (rain, a player beside her, an idle tick) re-fired once per debounce window and opened a model turn each time. An
            // edge the scan cannot name is refused rather than defaulted to "either", because a default silently turns a card's
            // `enter` into "every scan" - the defect, spelled as leniency.
            if (!TryParseHookEdge(hook.Edge, out HookEdge edge))
                return this.SerializeError(state, correlationId, "invalid_farmhand_behaviour_hook_edge");
            rules.Add(new HookRule(hook.Point, hook.ActionId, hook.DebounceMs, edge));
        }

        this.behaviourHookScan.Apply(rules);
        this.Monitor.Log($"GameBuddy applied {rules.Count} behaviour hook(s) from the Host.", LogLevel.Trace);
        return null;
    }

    /// <summary>
    /// Game-thread only policy application. It can only re-publish the fixed catalog's enabled subset,
    /// so a pushed policy can never add an action the Mod does not register. Returns false when the
    /// policy itself is refused, before any publication is derived from it.
    /// </summary>
    private bool ApplyFarmhandActionPolicy(ScreenEmbodimentState state, ModConfig policy)
    {
        if (!policy.HasValidActionPolicy)
            return false;
        if (state.CapabilityPublication is null || state.BridgeSession is null || state.LocalPipeBridge is null)
            return true;
        FarmhandCapabilityPublication next = state.CapabilityPublication.WithEnabledActions(policy.EnabledActionSet);
        if (!ReferenceEquals(next, state.CapabilityPublication))
        {
            state.CapabilityPublication = next;
            long generation = state.LocalPipeBridge.CurrentGeneration;
            string correlationId = Guid.NewGuid().ToString("N");
            if (generation != 0 && state.BridgeSession.TryCreateCatalogUpdate(generation, state.LastPublishedCatalogRevision, correlationId, out string json)
                && state.LocalPipeBridge.TryEnqueueOutbound(generation, json))
                state.LastPublishedCatalogRevision = next.CapabilityRevision;
        }
        return true;
    }

    private void ObserveBridgeGeneration(ScreenEmbodimentState state)
    {
        if (state.LocalPipeBridge is null || state.Executions is null)
            return;

        if (state.LocalPipeBridge.TryConsumeWorkerTerminal(out PipeWorkerTerminal terminal))
            this.MonitorNativeChatIngress(terminal.Kind switch
            {
                PipeWorkerTerminalKind.ReaderEnded => $"ai_player_control_pipe_reader_ended:{terminal.Reason}",
                PipeWorkerTerminalKind.WriterEnded => $"ai_player_control_pipe_writer_ended:{terminal.Reason}",
                // Named, never folded into a reader/writer ending: a listener that never opened is the one state
                // in which the bridge has no half to report at all, and a mislabelled terminal fact would hide a
                // dead IPC for the rest of the session.
                PipeWorkerTerminalKind.ListenerUnavailable => $"ai_player_control_pipe_listener_unavailable:{terminal.Reason}",
                _ => throw new InvalidOperationException($"unhandled pipe worker terminal kind: {terminal.Kind}"),
            });

        long generation = state.LocalPipeBridge.CurrentGeneration;
        if (state.LastBridgeGeneration != generation)
        {
            // Scene refs are bound to the authenticated bridge generation. Clear
            // them on disconnect, reconnect, and any generation replacement so a
            // stale ref can never cross a transport lifecycle boundary.
            state.BridgeSession?.ClearSceneForBridgeLifecycle();
        }
        if (state.LastBridgeGeneration != 0 && generation == 0)
        {
            // A named-pipe disconnect is a local safety event. Do not wait for
            // the Host, model, TTS, or a reconnect before releasing movement.
            state.Executions.InvalidateForLifecycle("bridge_disconnected");
            // WHY THE PEER WENT AWAY. `LocalPipeBridge` already keeps that answer (`workerTerminal`, with the kind and the fault
            // description) and this line used to print only that the bridge disconnected - the same gap its own comment names
            // (`LocalPipeBridge.PeekWorkerTerminal`). Measured 2026-11-26: six runs of `bridge_not_authenticated` on the Host side and
            // nothing on this side saying whether the peer closed, the reader faulted, or a frame was refused.
            this.Monitor.Log(
                state.LocalPipeBridge.PeekWorkerTerminal is { } bridgeTerminal
                    ? $"GameBuddy invalidated the local execution because the bridge disconnected;kind={bridgeTerminal.Kind};generation={bridgeTerminal.Generation};reason={bridgeTerminal.Reason}."
                    : "GameBuddy invalidated the local execution because the bridge disconnected;terminal_record=absent.",
                LogLevel.Warn);
        }
        state.LastBridgeGeneration = generation;
    }

    /// <summary>
    /// Host→Mod solicited-answer mailbox frames. These are replies to the Mod's
    /// own outbound solicitations (body-node admission results and player-control
    /// receipts); the correlation that would answer them is already settled on
    /// the Host, so a Mod response would be a reply-to-a-reply leak. They are
    /// classified here, before the RPC dispatch, and only ever deposited or
    /// observability-logged — never turned into a wire response.
    /// </summary>
    private static readonly HashSet<string> LocalBridgeMailboxAnswerTypes = new(StringComparer.Ordinal)
    {
        "body_node_admission_result",
        "player_control_receipt",
    };

    private void DrainLocalPipeBridge(ScreenEmbodimentState state)
    {
        if (state.LocalPipeBridge is null || state.BridgeSession is null)
            return;
        this.PublishRefusedBridgeFrameFacts(state);
        for (int index = 0; index < 8 && state.LocalPipeBridge.TryDequeueInbound(out PipeInbound inbound); index++)
        {
            try
            {
                using System.Text.Json.JsonDocument document = System.Text.Json.JsonDocument.Parse(inbound.Json);
                if (document.RootElement.ValueKind != System.Text.Json.JsonValueKind.Object
                    || !document.RootElement.TryGetProperty("type", out System.Text.Json.JsonElement typeElement)
                    || typeElement.ValueKind != System.Text.Json.JsonValueKind.String)
                {
                    this.Monitor.Log("GameBuddy rejected malformed local bridge envelope.", LogLevel.Warn);
                    continue;
                }
                string? correlationId = document.RootElement.TryGetProperty("correlationId", out System.Text.Json.JsonElement correlationElement)
                    && correlationElement.ValueKind == System.Text.Json.JsonValueKind.String ? correlationElement.GetString() : null;
                string? requestType = typeElement.GetString();
                // The dispatch span wraps everything this frame does after it was classified: the type switch, the
                // handler call (and the execute/publish spans under it) and the response enqueue. It is created
                // before the mailbox answers as well, because those are dispatch outcomes too.
                using Activity? dispatchSpan = ModTrace.StartBridgeDispatch(requestType, correlationId);
                if (requestType == "observe_request")
                {
                    // THE MODE IS PART OF THE READING, not a detail of the handler: the Host's own acceptance for this
                    // work is `rebuildsPerLook` (a full census per look, ceiling 8), and a trace that labels every ask
                    // `observe_request` cannot tell a body sync from a spatial census. Measured 2026-12-07: run
                    // `b82c0ee2` answered 922 asks for 34 looks, and the reading could not say how many of the 922 were
                    // the cheap kind the light path exists to serve.
                    dispatchSpan?.SetTag("light", ObserveRequestsABodySync(inbound.Json) ? "true" : "false");
        // WHO ASKED, on the same span as the look: the bill has to name a payer, and MEASURED 2026-12-07 (multiplayer-loop-6fac3d76)
        // a run bought 760 censuses from six possible callers with nothing in the trace to say which one.
        dispatchSpan?.SetTag("asker", ObserveAsker(inbound.Json));
                    this.MonitorNativeChatIngress("navigation_observe_dequeued");
                }
                if (requestType == "observe_scene_request")
                    this.MonitorNativeChatIngress("scene_observe_dequeued");
                if (requestType == "execution_request")
                    this.MonitorNativeChatIngress("navigation_execution_dequeued");

                if (requestType is not null && LocalBridgeMailboxAnswerTypes.Contains(requestType))
                {
                    if (requestType == "body_node_admission_result")
                        this.HandleBodyNodeAdmissionResult(state, inbound.Generation, inbound.Json);
                    else
                        this.HandlePlayerControlReceipt(state, inbound.Generation, inbound.Json);
                    continue;
                }

                string? response;
                if (this.TryHandleLocalBridgeControlRequest(state, inbound.Generation, requestType, inbound.Json, correlationId, out string? programResponse))
                {
                    response = programResponse;
                }
                else
                {
                    response = requestType switch
                    {
                        "hello" => this.HandleHello(state, inbound.Generation, inbound.Json),
                        "observe_request" => this.HandleObserveAndPublishServed(state, inbound.Generation, inbound.Json, dispatchSpan),
                        "observe_scene_request" => this.HandleObserveScene(state, inbound.Generation, inbound.Json, correlationId),
                        "navigation_read_request" => this.HandleNavigationRead(state, inbound.Generation, inbound.Json, correlationId),
                        "destination_index_request" => this.HandleDestinationIndex(state, inbound.Generation, inbound.Json, correlationId),
                        "data_query_request" => this.HandleDataQuery(state, inbound.Generation, inbound.Json, correlationId),
                        "tile_area_request" => this.HandleTileAreaQuery(state, inbound.Generation, inbound.Json, correlationId),
                        "player_social_query_request" => this.HandlePlayerSocialQuery(state, inbound.Generation, inbound.Json, correlationId),
                        "execution_request" => this.HandleExecute(state, inbound.Generation, inbound.Json),
                        "cancel_request" => this.HandleCancel(state, inbound.Generation, inbound.Json),
                        "execution_receipt_query" => this.HandleExecutionReceiptQuery(state, inbound.Generation, inbound.Json, correlationId),
                        "companion_presentation_request" => this.HandleCompanionPresentation(state, inbound.Generation, inbound.Json),
                        "system_notice_request" => this.HandleSystemNotice(state, inbound.Generation, inbound.Json),
                        "companion_status_request" => this.HandleCompanionStatus(state, inbound.Generation, inbound.Json, correlationId),
                        "farmhand_action_policy_request" => this.HandleFarmhandActionPolicy(state, inbound.Json, correlationId),
            "farmhand_behaviour_hooks_request" => this.HandleFarmhandBehaviourHooks(state, inbound.Json, correlationId),
                        _ => this.SerializeError(state, correlationId, "unknown_message_type"),
                    };
                }

                if (response is null)
                {
                    if (requestType == "observe_request")
                        this.MonitorNativeChatIngress("navigation_observe_response_missing");
                    if (requestType == "observe_scene_request")
                        this.MonitorNativeChatIngress("scene_observe_response_missing");
                    if (requestType == "execution_request")
                        this.MonitorNativeChatIngress("navigation_execution_held_for_body");
                    continue;
                }

                if (requestType == "observe_request")
                {
                    this.MonitorNativeChatIngress("navigation_observe_response_created");
                    bool enqueued = state.LocalPipeBridge.TryEnqueueOutbound(inbound.Generation, response, out PipeOutboundCompletion completion);
                    if (enqueued)
                    {
                        this.MonitorNativeChatIngress("navigation_observe_response_queued");
                        this.TrackNavigationPipeDelivery(state, inbound.Generation, completion);
                    }
                    else
                    {
                        this.MonitorNativeChatIngress("navigation_observe_response_enqueue_failed");
                    }
                    continue;
                }

                if (requestType == "observe_scene_request")
                {
                    this.MonitorNativeChatIngress("scene_observe_response_created");
                    if (!state.LocalPipeBridge.TryEnqueueOutbound(inbound.Generation, response))
                        this.MonitorNativeChatIngress("scene_observe_response_enqueue_failed");
                    else
                        this.MonitorNativeChatIngress("scene_observe_response_queued");
                    continue;
                }

                if (requestType == "execution_request")
                {
                    this.MonitorNativeChatIngress("navigation_execution_response_created");
                    bool enqueued = state.LocalPipeBridge.TryEnqueueOutbound(inbound.Generation, response, out PipeOutboundCompletion completion);
                    if (enqueued)
                    {
                        this.MonitorNativeChatIngress("navigation_execution_response_queued");
                        this.TrackExecutionResponsePipeDelivery(state, inbound.Generation, completion);
                    }
                    else
                    {
                        this.MonitorNativeChatIngress("navigation_execution_response_enqueue_failed");
                    }
                    continue;
                }

                if (!state.LocalPipeBridge.TryEnqueueOutbound(inbound.Generation, response))
                    this.Monitor.Log("GameBuddy discarded local bridge response after connection closed or backpressure.", LogLevel.Warn);
            }
            catch (System.Text.Json.JsonException)
            {
                this.Monitor.Log("GameBuddy rejected malformed local bridge JSON.", LogLevel.Warn);
            }
            catch (Exception exception)
            {
                this.Monitor.Log($"GameBuddy rejected local bridge request: {exception.GetType().Name}: {exception.Message}.", LogLevel.Warn);
            }
        }
    }

    /// <summary>
    /// Delivers the answer to every execution request the Mod held for a transient body hold. The execution
    /// pump resolves them while it ticks, so this runs right after it: the answer is the dispatch's own
    /// receipt, or the named hold the bounded wait ended in - a refusal of the dispatch, never a receipt, because a
    /// request that was never started has no execution state to state. Either way it carries the correlation of the
    /// request it answers rather than a fresh one.
    /// </summary>
    private void DeliverHeldExecutionResponses(ScreenEmbodimentState state)
    {
        if (state.BridgeSession is null || state.LocalPipeBridge is null)
            return;
        while (state.BridgeSession.TryDequeueHeldExecutionResponse(out long generation, out string json))
        {
            if (!state.LocalPipeBridge.TryEnqueueOutbound(generation, json, out PipeOutboundCompletion completion))
            {
                this.Monitor.Log("GameBuddy discarded a held execution response after connection closed or backpressure.", LogLevel.Warn);
                continue;
            }
            this.TrackExecutionResponsePipeDelivery(state, generation, completion);
        }
    }

    /// <summary>
    /// Queue admission is not pipe delivery. Retain only the completion/generation
    /// for bounded redacted diagnosis; never retry or retain player content/IDs.
    /// </summary>
    private void TrackNativeChatPipeDelivery(
        ScreenEmbodimentState state,
        long generation,
        PipeOutboundCompletion completion,
        PlayerControlModMessage message)
    {
        if (state.NativeChatPipeDeliveries.Count >= 8)
        {
            // AN UNTRACKED FRAME IS NOT A DELIVERED FRAME: say so to the player instead of only to the log.
            this.MonitorNativeChatIngress("ai_player_control_pipe_delivery_untracked");
            this.PublishPlayerControlRejection(message, PlayerControlProtocol.RejectPipeUnavailable);
            return;
        }
        // THE CONTROL'S IDENTITY, NEVER ITS TEXT: a failure two seconds later still has to name the sentence it was about, and
        // the player already holds the words on their own machine.
        state.NativeChatPipeDeliveries.Enqueue(
            new NativeChatPipeDelivery(generation, completion, Environment.TickCount64, message.ControlId, message.SourceEventId, message.IssuerPlayerId));
    }

    private void ObserveNativeChatPipeDeliveries(ScreenEmbodimentState state)
    {
        while (state.NativeChatPipeDeliveries.TryPeek(out NativeChatPipeDelivery? pending))
        {
            if (pending.Completion.Result.IsCompleted)
            {
                state.NativeChatPipeDeliveries.Dequeue();
                bool flushed = pending.Completion.Result.GetAwaiter().GetResult();
                this.MonitorNativeChatIngress(flushed ? "ai_player_control_pipe_flushed" : "ai_player_control_pipe_write_failed");
                // QUEUE ADMISSION IS NOT DELIVERY. The frame entered the pipe's queue and the write failed (or never confirmed),
                // so the Host never saw this line - the player has to be told, which is the whole of this receipt.
                if (!flushed) this.PublishPlayerControlRejection(pending, PlayerControlProtocol.RejectPipeUnavailable);
                continue;
            }
            if (Environment.TickCount64 - pending.EnqueuedAtMs >= 2_000)
            {
                state.NativeChatPipeDeliveries.Dequeue();
                this.MonitorNativeChatIngress("ai_player_control_pipe_flush_unconfirmed");
                this.PublishPlayerControlRejection(pending, PlayerControlProtocol.RejectPipeUnavailable);
                continue;
            }
            break;
        }
    }

    private void TrackNavigationPipeDelivery(ScreenEmbodimentState state, long generation, PipeOutboundCompletion completion)
    {
        if (state.NavigationPipeDeliveries.Count >= 8)
        {
            this.MonitorNativeChatIngress("navigation_observe_response_delivery_untracked");
            return;
        }
        state.NavigationPipeDeliveries.Enqueue(new NavigationPipeDelivery(generation, completion, Environment.TickCount64));
    }

    private void ObserveNavigationPipeDeliveries(ScreenEmbodimentState state)
    {
        while (state.NavigationPipeDeliveries.TryPeek(out NavigationPipeDelivery? pending))
        {
            if (pending.Completion.Result.IsCompleted)
            {
                state.NavigationPipeDeliveries.Dequeue();
                if (pending.Completion.Result.GetAwaiter().GetResult())
                    this.MonitorNativeChatIngress("navigation_observe_response_flushed");
                else
                    this.MonitorNativeChatIngress("navigation_observe_response_write_failed");
                continue;
            }
            if (Environment.TickCount64 - pending.EnqueuedAtMs >= 2_000)
            {
                state.NavigationPipeDeliveries.Dequeue();
                this.MonitorNativeChatIngress("navigation_observe_response_flush_unconfirmed");
                continue;
            }
            break;
        }
    }

    private void TrackExecutionResponsePipeDelivery(ScreenEmbodimentState state, long generation, PipeOutboundCompletion completion)
    {
        if (state.ExecutionResponsePipeDeliveries.Count >= 8)
        {
            this.MonitorNativeChatIngress("navigation_execution_response_delivery_untracked");
            return;
        }
        state.ExecutionResponsePipeDeliveries.Enqueue(new ExecutionResponsePipeDelivery(generation, completion, Environment.TickCount64));
    }

    private void ObserveExecutionResponsePipeDeliveries(ScreenEmbodimentState state)
    {
        while (state.ExecutionResponsePipeDeliveries.TryPeek(out ExecutionResponsePipeDelivery? pending))
        {
            if (pending.Completion.Result.IsCompleted)
            {
                state.ExecutionResponsePipeDeliveries.Dequeue();
                if (pending.Completion.Result.GetAwaiter().GetResult())
                    this.MonitorNativeChatIngress("navigation_execution_response_flushed");
                else
                    this.MonitorNativeChatIngress("navigation_execution_response_write_failed");
                continue;
            }
            if (Environment.TickCount64 - pending.EnqueuedAtMs >= 2_000)
            {
                state.ExecutionResponsePipeDeliveries.Dequeue();
                this.MonitorNativeChatIngress("navigation_execution_response_flush_unconfirmed");
                continue;
            }
            break;
        }
    }

    private void PublishPendingStopObservation(ScreenEmbodimentState state)
    {
        BridgeStopObservation? observation = state.PendingStopObservation;
        if (observation is null || state.Executions is null || !state.Executions.IsBodySettled || state.LocalPipeBridge is null || state.BridgeSession is null)
            return;
        long generation = state.LocalPipeBridge.CurrentGeneration;
        string correlationId = Guid.NewGuid().ToString("N");
        if (generation != 0 && state.BridgeSession.TryCreateStopBodySettledEvent(generation, observation, correlationId, out string json)
            && state.LocalPipeBridge.TryEnqueueOutbound(generation, json))
            state.PendingStopObservation = null;
    }

    /// <summary>
    /// Publishes the one fact a refused outbound frame owes its reader.
    ///
    /// The bridge refuses a frame past its queue cap, hands the caller false, and used to say nothing anywhere: an
    /// execution receipt refused there is a terminal state the Host waits for and never receives, and no artifact
    /// recorded that the frame had ever existed. The bridge names the refusal itself, bounded to one line per second
    /// with the counts accumulating in between, so this is the one publication point every call site inherits instead
    /// of each carrying its own copy of the message.
    /// </summary>
    private void PublishRefusedBridgeFrameFacts(ScreenEmbodimentState state)
    {
        if (state.LocalPipeBridge is null)
            return;
        if (state.LocalPipeBridge.TryTakeRefusedFrameFact(Environment.TickCount64, out string kind, out long count))
            this.Monitor.Log($"bridge_frame_refused:{kind}:{count}", LogLevel.Warn);
    }

    private void PublishReceipt(ScreenEmbodimentState state, LocalExecutionReceipt receipt)
    {
        if (state.LocalPipeBridge is null || state.BridgeSession is null)
            return;
        // A PROGRAMME NODE'S TERMINAL IS ALREADY ON THE WIRE. Its programme reports the same outcome through
        // `program_status` / `program_settled`, so broadcasting the receipt as well sent one fact twice and made the Host
        // keep a filter (`alreadyAnsweredReceipt`) whose only job was to drop the second copy. Stopping it here is the same
        // fact stated once, at the layer that can tell which execution belongs to a programme.
        if (BridgeSession.ReceiptIsAnsweredByProgrammeStatus(receipt, state.BridgeSession.OriginOf(receipt.ExecutionId)))
        {
            this.MonitorNativeChatIngress("gamebuddy_programme_receipt_answered_by_program_status");
            return;
        }
        long generation = state.LocalPipeBridge.CurrentGeneration;
        if (generation != 0 && state.BridgeSession.TryCreateReceiptEvent(generation, receipt, out string json)
            && state.LocalPipeBridge.TryEnqueueOutbound(generation, json, out PipeOutboundCompletion completion))
        {
            // Queue admission is not pipe delivery. A terminal receipt must not
            // be silently claimed as delivered: its exact generation-bound
            // completion stays tracked until the bridge writer confirms the
            // flush (see ObserveTerminalReceiptDeliveries). Non-terminal receipt
            // events are observational and remain fire-and-forget.
            if (ModEntry.IsUnconfirmedTerminal(receipt.State)
                && !state.TerminalReceiptDeliveryTracker.TryTrack(receipt.RequestId, receipt.State, generation, completion, Environment.TickCount64))
            {
                // The bounded pending queue is full; fail closed: the receipt
                // can no longer be confirmed, so it is demoted to unconfirmed.
                this.MonitorNativeChatIngress("gamebuddy_terminal_receipt_delivery_untracked");
                state.TerminalReceiptDeliveryTracker.RetainUnconfirmed(receipt.RequestId, receipt.State, generation, Environment.TickCount64);
            }
            return;
        }
        // Terminal delivery failed (connection closed or outbound queue
        // saturated). Queue admission failure must never silently claim a
        // terminal receipt: retain a bounded, redacted unresolved diagnostic
        // for the exact request so the outcome stays recoverable (an exact
        // Host observe/idempotent replay can re-fetch the settled receipt)
        // and observably unconfirmed. Only requestId/state/generation/clock
        // are retained; they already exist in the exact execution ledger and
        // no player content or identity is added. Without a live connection
        // (generation 0) no peer can receive the frame; the settled receipt
        // stays in the execution ledger for an exact later observe.
        if (ModEntry.IsUnconfirmedTerminal(receipt.State) && generation != 0)
        {
            if (state.TerminalReceiptDeliveryTracker.RetainUnconfirmed(receipt.RequestId, receipt.State, generation, Environment.TickCount64))
                this.Monitor.Log($"GameBuddy terminal receipt for {receipt.RequestId} was not deliverable (closed/backpressured bridge); retained as an unconfirmed exact-receipt diagnostic.", LogLevel.Warn);
            else
                this.MonitorNativeChatIngress("gamebuddy_unconfirmed_terminal_receipt_untracked");
            return;
        }
        this.Monitor.Log("GameBuddy dropped a non-terminal receipt event due to closed/backpressured bridge.", LogLevel.Warn);
    }

    private void ObserveTerminalReceiptDeliveries(ScreenEmbodimentState state)
    {
        while (true)
        {
            TerminalReceiptDeliveryTracker.ObserveOutcome outcome = state.TerminalReceiptDeliveryTracker.Observe(Environment.TickCount64);
            if (outcome == TerminalReceiptDeliveryTracker.ObserveOutcome.Pending)
                return;
            this.MonitorNativeChatIngress(outcome switch
            {
                TerminalReceiptDeliveryTracker.ObserveOutcome.Flushed => "gamebuddy_terminal_receipt_flushed",
                TerminalReceiptDeliveryTracker.ObserveOutcome.WriteFailed => "gamebuddy_terminal_receipt_write_failed",
                _ => "gamebuddy_terminal_receipt_flush_unconfirmed",
            });
        }
    }

    // Unified with the wire/Host terminal-receipt classification
    // (host/src/execution-correlation-ledger.ts, gameplay-task-subagent.ts and
    // stardew-integration-launcher.ts classify blocked, invalidated, succeeded,
    // partially_succeeded, failed, cancelled, expired, rejected and uncertain as
    // terminal; accepted, running and meaningful_progress are progress states).
    internal static bool IsUnconfirmedTerminal(ExecutionState state) => state is
        ExecutionState.Succeeded or ExecutionState.PartiallySucceeded or ExecutionState.Failed
        or ExecutionState.Cancelled or ExecutionState.Invalidated or ExecutionState.Expired
        or ExecutionState.Rejected or ExecutionState.Blocked or ExecutionState.Uncertain;

    private void PublishSemantic(ScreenEmbodimentState state, string kind, string reasonCode)
    {
        if (state.LocalPipeBridge is null || state.BridgeSession is null)
            return;
        long generation = state.LocalPipeBridge.CurrentGeneration;
        string correlationId = Guid.NewGuid().ToString("N");
        if (generation != 0 && state.BridgeSession.TryCreateSemanticEvent(generation, kind, correlationId, reasonCode, out string json)
            && !state.LocalPipeBridge.TryEnqueueOutbound(generation, json))
            this.Monitor.Log("GameBuddy dropped semantic event due to closed/backpressured bridge.", LogLevel.Warn);
    }

    private void PublishLifecycle(ScreenEmbodimentState state, string lifecycleState, string reasonCode)
    {
        if (state.LocalPipeBridge is null || state.BridgeSession is null)
            return;
        long generation = state.LocalPipeBridge.CurrentGeneration;
        string correlationId = Guid.NewGuid().ToString("N");
        if (generation != 0 && state.BridgeSession.TryCreateLifecycleEvent(generation, lifecycleState, correlationId, reasonCode, out string json)
            && !state.LocalPipeBridge.TryEnqueueOutbound(generation, json))
            this.Monitor.Log("GameBuddy dropped lifecycle event due to closed/backpressured bridge.", LogLevel.Warn);
    }

    private string? SerializeError(ScreenEmbodimentState state, string? correlationId, string reasonCode) => state.BridgeSession is not null && BridgeProtocol.TrySerialize(state.BridgeSession.CreateError(correlationId, reasonCode), out string json, out _) ? json : null;

    private string? HandleHello(ScreenEmbodimentState state, long generation, string json)
    {
        // DID A HELLO EVER ARRIVE. The refusal log below only fires when this method runs, so an absent refusal has two meanings -
        // "the frame was refused" and "no frame came" - and six runs were read both ways. This line separates them.
        this.Monitor.Log($"GameBuddy bridge hello received;generation={generation};bytes={json.Length}.", LogLevel.Info);
        string? response = this.SerializeBridgeResponse<BridgeHello, BridgeHelloAck>(state,
            BridgeProtocol.TryDeserializeInbound(json, "hello", out BridgeEnvelope<BridgeHello>? request, out _, "token") ? request : null,
            (BridgeEnvelope<BridgeHello> request, out BridgeEnvelope<BridgeHelloAck>? acknowledgement, out string reason) => state.BridgeSession!.TryAuthenticate(generation, request, out acknowledgement, out reason), out string helloRefusal);
        // A REFUSED HELLO MUST SAY WHY. Measured 2026-11-26: six runs ended as `bridge_not_authenticated` on the Host side while both sides
        // printed the same pipe and token, and this call discarded its own reason code (`out _`) - so the one sentence that named the
        // cause was thrown away at the only place that knew it.
        if (response is null)
            this.Monitor.Log($"GameBuddy bridge hello refused;generation={generation};reason={helloRefusal}.", LogLevel.Warn);
        // A successful hello_ack is this generation's complete catalog
        // publication, including a policy change that occurred while the pipe
        // was disconnected. Do not emit the same revision as catalog_update.
        if (response is not null)
        {
            state.LastPublishedCatalogRevision = state.BridgeSession!.CurrentCatalogRevision;
        }
        return response;
    }

    /// <summary>
    /// Whether this observe frame asks for a body sync rather than a spatial census.
    /// </summary>
    /// <remarks>
    /// Read from the frame itself so the dispatch span can label the mode before the handler parses anything: the request
    /// writes `light` only when true, so an absent member IS a full census and must read as `false` rather than as unknown.
    /// A frame this cannot parse answers false, and the handler that follows reports the parse failure it always did.
    /// </remarks>
    /// <summary>
    /// The asker an observe frame names, or `undeclared` when it names none or names a word the contract does not have.
    /// </summary>
    /// <remarks>
    /// Read from the frame itself, for the same reason the look is: a frame this cannot parse has no asker to report, and
    /// `undeclared` is then a true reading rather than a missing one. An undeclared word is normalised, never refused -
    /// killing a run's bridge over a billing label would cost more than the label is worth, and the label still travels.
    /// </remarks>
    private static string ObserveAsker(string json)
    {
        try
        {
            using System.Text.Json.JsonDocument document = System.Text.Json.JsonDocument.Parse(json);
            if (!document.RootElement.TryGetProperty("payload", out System.Text.Json.JsonElement payload)
                || payload.ValueKind != System.Text.Json.JsonValueKind.Object
                || !payload.TryGetProperty("asker", out System.Text.Json.JsonElement asker)
                || asker.ValueKind != System.Text.Json.JsonValueKind.String)
                return "undeclared";
            return new BridgeObserveRequest(Asker: asker.GetString()).AskerOrUndeclared();
        }
        catch (System.Text.Json.JsonException)
        {
            return "undeclared";
        }
    }

    private static bool ObserveRequestsABodySync(string json)
    {
        try
        {
            using System.Text.Json.JsonDocument document = System.Text.Json.JsonDocument.Parse(json);
            return document.RootElement.TryGetProperty("payload", out System.Text.Json.JsonElement payload)
                && payload.ValueKind == System.Text.Json.JsonValueKind.Object
                && payload.TryGetProperty("light", out System.Text.Json.JsonElement light)
                && light.ValueKind == System.Text.Json.JsonValueKind.True;
        }
        catch (System.Text.Json.JsonException)
        {
            return false;
        }
    }

    /// <summary>
    /// Answer one observe request and publish WHAT WAS SERVED on the dispatch span.
    /// </summary>
    /// <remarks>
    /// The tags are set AFTER the handler, because the reason a body ask became a census is only known once the reuse gate
    /// has answered. MEASURED 2026-12-08: the trace carried `light` and nothing else, so 17 of 17 censuses exceeding one frame
    /// could be read as a caller asking for the world or as the gate refusing the body sync - two different defects with one
    /// reading.
    /// </remarks>
    private string? HandleObserveAndPublishServed(
        ScreenEmbodimentState state,
        long generation,
        string json,
        System.Diagnostics.Activity? dispatchSpan)
    {
        string? response = this.HandleObserve(state, generation, json);
        if (state.BridgeSession is not null)
        {
            ExecutionManager.BridgeObservationServed served = state.BridgeSession.LastObserveServed;
            dispatchSpan?.SetTag("requested", ObserveRequestsABodySync(json) ? "body" : "full");
            dispatchSpan?.SetTag("served", served.Served);
            dispatchSpan?.SetTag("spatial_revision", served.SpatialRevision.ToString(System.Globalization.CultureInfo.InvariantCulture));
            if (served.FallbackReason is not null) dispatchSpan?.SetTag("fallback_reason", served.FallbackReason);
        }
        return response;
    }

    private string? HandleObserve(ScreenEmbodimentState state, long generation, string json) => this.SerializeBridgeResponse<BridgeObserveRequest, BridgeSnapshot>(state,
        // EVERY MEMBER OF AN OBSERVE FRAME IS OPTIONAL, and both are named here: without this list the decoder requires an
      // EMPTY payload, which is how `{light:true}` was refused as `invalid_envelope` on every body ask since it was added,
      // and how `{asker}` killed a round on 2026-12-08 (multiplayer-loop-b7f5d9c5). Unnamed members still fail closed.
      BridgeProtocol.TryDeserializeInboundOptional(json, "observe_request", out BridgeEnvelope<BridgeObserveRequest>? request, out _, "light", "asker") ? request : null,
        (BridgeEnvelope<BridgeObserveRequest> request, out BridgeEnvelope<BridgeSnapshot>? response, out string reason) => state.BridgeSession!.TryObserve(generation, request, out response, out reason), out _);

    private string? HandleObserveScene(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeObserveSceneRequest(json, out BridgeEnvelope<ObserveSceneRequestPayload>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<ObserveSceneRequestPayload, ObserveSceneResultPayload>(state, request,
            (BridgeEnvelope<ObserveSceneRequestPayload> r, out BridgeEnvelope<ObserveSceneResultPayload>? response, out string reason) => state.BridgeSession!.TryObserveScene(generation, r, out response, out reason), out _);
    }

    private string? HandleNavigationRead(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeNavigationReadRequest(json, out BridgeEnvelope<BridgeNavigationReadRequest>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<BridgeNavigationReadRequest, BridgeNavigationReadResult>(state, request,
            (BridgeEnvelope<BridgeNavigationReadRequest> r, out BridgeEnvelope<BridgeNavigationReadResult>? response, out string reason) => state.BridgeSession!.TryNavigationRead(generation, r, out response, out reason), out _);
    }

    private string? HandleDestinationIndex(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeDestinationIndexRequest(json, out BridgeEnvelope<BridgeDestinationIndexRequest>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<BridgeDestinationIndexRequest, BridgeDestinationIndexResult>(state, request,
            (BridgeEnvelope<BridgeDestinationIndexRequest> r, out BridgeEnvelope<BridgeDestinationIndexResult>? response, out string reason) => state.BridgeSession!.TryDestinationIndex(generation, r, out response, out reason), out _);
    }

    private string? HandleDataQuery(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeDataQueryRequest(json, out BridgeEnvelope<BridgeDataQueryRequest>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<BridgeDataQueryRequest, BridgeDataQueryResult>(state, request,
            (BridgeEnvelope<BridgeDataQueryRequest> r, out BridgeEnvelope<BridgeDataQueryResult>? response, out string reason) => state.BridgeSession!.TryDataQuery(generation, r, out response, out reason), out _);
    }

    private string? HandleTileAreaQuery(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeTileAreaRequest(json, out BridgeEnvelope<BridgeTileAreaQueryRequest>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<BridgeTileAreaQueryRequest, BridgeTileAreaQueryResult>(state, request,
            (BridgeEnvelope<BridgeTileAreaQueryRequest> r, out BridgeEnvelope<BridgeTileAreaQueryResult>? response, out string reason) => state.BridgeSession!.TryTileAreaQuery(generation, r, out response, out reason), out _);
    }

    private string? HandlePlayerSocialQuery(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializePlayerSocialQueryRequest(json, out BridgeEnvelope<BridgePlayerSocialQueryRequest>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<BridgePlayerSocialQueryRequest, BridgePlayerSocialQueryResult>(state, request,
            (BridgeEnvelope<BridgePlayerSocialQueryRequest> r, out BridgeEnvelope<BridgePlayerSocialQueryResult>? response, out string reason) => state.BridgeSession!.TryPlayerSocialQuery(generation, r, out response, out reason), out _);
    }

    private string? HandleExecute(ScreenEmbodimentState state, long generation, string json)
    {
        if (!BridgeProtocol.TryDeserializeExecutionRequest(json, out BridgeEnvelope<BridgeExecutionRequest>? request, out _) || request is null)
        {
            this.MonitorNativeChatIngress("navigation_execution_parse_rejected");
            // Correlate the refusal even though the TYPED parse failed: without an id the Host cannot match this error
            // to the call that caused it, so the caller reports its own timer and the refusal is invisible
            // (measured 2026-10-17/18: `respond_level_up` was rejected here on every dispatch and the run reported a 45 s
            // timeout; the night's audit named this the one still-open instance of its dominant failure mode).
            return this.SerializeError(state, BridgeProtocol.TryReadCorrelationId(json), "invalid_envelope");
        }
        string? answer = this.SerializeBridgeResponse<BridgeExecutionRequest, BridgeReceipt>(state, request,
            (BridgeEnvelope<BridgeExecutionRequest> dispatch, out BridgeEnvelope<BridgeReceipt>? envelope, out string reason) => state.BridgeSession!.TryExecute(generation, dispatch, out envelope, out reason), out string dispatchReason);
        // A request the Mod is HOLDING for a transient body hold has no answer yet and must not be refused:
        // the execution pump answers it the moment the body frees, or with the named refusal once the window
        // passes. Every other outcome - including every failure - answers here, exactly as it always has.
        return dispatchReason == ExecutionManager.HeldRequestMarker ? null : answer;
    }

    private string? HandleCancel(ScreenEmbodimentState state, long generation, string json) => this.SerializeBridgeResponse<BridgeCancelRequest, BridgeReceipt>(state,
        BridgeProtocol.TryDeserializeInbound(json, "cancel_request", out BridgeEnvelope<BridgeCancelRequest>? request, out _, "requestId", "executionId", "cancelId", "cancelEpoch", "reasonCode") ? request : null,
        (BridgeEnvelope<BridgeCancelRequest> request, out BridgeEnvelope<BridgeReceipt>? response, out string reason) => state.BridgeSession!.TryCancel(generation, request, out response, out reason), out _);

    private string? HandleExecutionReceiptQuery(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeExecutionReceiptQuery(json, out BridgeEnvelope<BridgeExecutionReceiptQuery>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<BridgeExecutionReceiptQuery, BridgeReceipt>(state, request,
            (BridgeEnvelope<BridgeExecutionReceiptQuery> r, out BridgeEnvelope<BridgeReceipt>? response, out string reason) => state.BridgeSession!.TryQueryExecutionReceipt(generation, r, out response, out reason), out _);
    }

    private string? HandleBodyNodeAdmissionResult(ScreenEmbodimentState state, long generation, string json)
    {
        if (!BridgeProtocol.TryDeserializeBodyNodeAdmissionResult(json, out BridgeEnvelope<BodyNodeAdmissionResult>? result, out string parseReason)
            || result is null)
        {
            this.Monitor.Log($"GameBuddy rejected malformed body-node admission result: {parseReason}.", LogLevel.Warn);
            return null;
        }
        if (!state.BridgeSession!.TryDepositBodyNodeAdmissionResult(generation, result, out string reasonCode))
            this.Monitor.Log($"GameBuddy rejected body-node admission result: {reasonCode}.", LogLevel.Warn);
        return null;
    }

    private string? HandleCompanionPresentation(ScreenEmbodimentState state, long generation, string json) => this.SerializeBridgeResponse<BridgeCompanionPresentationRequest, BridgeCompanionPresentationReceipt>(state,
        BridgeProtocol.TryDeserializeInbound(json, "companion_presentation_request", out BridgeEnvelope<BridgeCompanionPresentationRequest>? request, out _, "expressionId", "sourceEventId", "text", "locale", "presentationEpoch") ? request : null,
        (BridgeEnvelope<BridgeCompanionPresentationRequest> request, out BridgeEnvelope<BridgeCompanionPresentationReceipt>? response, out string reason) =>
            state.BridgeSession!.TryPresentCompanionText(generation, request, this.TrySendCompanionPresentation, out response, out reason), out _);

    private string? HandleSystemNotice(ScreenEmbodimentState state, long generation, string json) => this.SerializeBridgeResponse<BridgeSystemNoticeRequest, BridgeSystemNoticeReceipt>(state,
        BridgeProtocol.TryDeserializeInbound(json, "system_notice_request", out BridgeEnvelope<BridgeSystemNoticeRequest>? request, out _, "noticeId", "key", "text", "locale") ? request : null,
        (BridgeEnvelope<BridgeSystemNoticeRequest> request, out BridgeEnvelope<BridgeSystemNoticeReceipt>? response, out string reason) =>
            state.BridgeSession!.TryPresentSystemNotice(generation, request, this.TrySendSystemNotice, out response, out reason), out _);

    private string? HandleCompanionStatus(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeInbound(json, "companion_status_request", out BridgeEnvelope<BridgeCompanionStatusRequest>? request, out string parseReason, "statusId", "sequence", "state", "reasonKey", "ttlMs")
            || request is null)
        {
            this.Monitor.Log($"GameBuddy rejected a malformed companion status push: {parseReason}.", LogLevel.Warn);
            return this.SerializeError(state, correlationId, parseReason);
        }
        if (!state.BridgeSession!.TryPresentCompanionStatus(generation, request, this.TryRelayCompanionStatus, out string reason))
        {
            this.Monitor.Log($"GameBuddy refused a companion status push: {reason}.", LogLevel.Trace);
            return this.SerializeError(state, correlationId, reason);
        }
        // One-way on purpose, exactly like the action-policy push: the frame is a state broadcast, not a request whose
        // answer anybody waits for, so a correlated receipt would be a second spelling of the same fact.
        return null;
    }

    /// <summary>
    /// Relays one Host status frame to the player who is watching her.
    ///
    /// <para>
    /// The companion's screen is not the one a player looks at, so the state has to reach the Player Host's game - and the
    /// only channel that exists between two ModMessaging clients is SMAPI's own point-to-point send. The generation
    /// stamped here is the AUTHENTICATED BRIDGE's, not the Host's: it names the connection this frame belongs to, which is
    /// exactly what the receiver needs to refuse a frame left over from a connection that has since ended.
    /// </para>
    /// </summary>
    private bool TryRelayCompanionStatus(BridgeCompanionStatusRequest request, long generation)
    {
        if (!Context.IsWorldReady || Game1.MasterPlayer is null) return false;
        long masterPlayerId = Game1.MasterPlayer.UniqueMultiplayerID;
        this.Helper.Multiplayer.SendMessage(
            new CompanionStatusMessage(generation, request.Sequence, request.State, request.ReasonKey, request.TtlMs),
            CompanionStatusProtocol.MessageType,
            new[] { this.ModManifest.UniqueID },
            new[] { masterPlayerId });
        this.Monitor.Log(
            $"[companion-status] relayed;state={request.State};generation={generation};sequence={request.Sequence}",
            LogLevel.Trace);
        return true;
    }

    private string? HandlePlayerControlReceipt(ScreenEmbodimentState state, long generation, string json)
    {
        if (!BridgeProtocol.TryDeserializeInbound(json, "player_control_receipt", out BridgeEnvelope<BridgePlayerControlReceipt>? receipt, out string parseReason, "controlId", "sourceEventId", "status"))
        {
            this.Monitor.Log($"GameBuddy rejected malformed player-control receipt: {parseReason}.", LogLevel.Warn);
            this.MonitorNativeChatIngress("ai_player_control_receipt_rejected_invalid_player_control_receipt");
            return null;
        }
        if (!state.BridgeSession!.TryAcceptPlayerControlReceipt(generation, receipt, out string reasonCode))
        {
            this.Monitor.Log($"GameBuddy rejected player-control receipt: {reasonCode}.", LogLevel.Warn);
            this.MonitorNativeChatIngress($"ai_player_control_receipt_rejected_{reasonCode}");
            return null;
        }
        this.MonitorNativeChatIngress("ai_player_control_host_accepted");
        return null;
    }

    /// <summary>Final game-thread presentation authority; no UI injection or envelope echo.</summary>
    private bool TrySendCompanionPresentation(BridgeCompanionPresentationRequest request)
    {
        // Embodied presentation: face the local player and play a light emote
        // before the native chat write. This is best-effort and never blocks
        // the text write (the presentation itself is the authority).
        if (this.IsConfiguredAiScreen(out Farmer? farmhand, out _) && farmhand is not null)
        {
            this.TryPerformPresentationEmbodiment(farmhand);
            this.TryShowCompanionBubble(farmhand, request.Text, request.Locale);
        }
        // The chat line is the authority for the receipt. The bubble rides beside
        // it: the world surface is what a player watching the farmer reads, and
        // the log is what survives scroll-back and reaches the rest of the lobby.
        return this.TrySendNativeChat(request.Text, request.Locale);
    }

    /// <summary>
    /// The in-world half of one companion line: the engine's own speech bubble over her head, where a player already
    /// looking at her reads it without looking away.
    ///
    /// <para>
    /// Two steps, one line. This client shows it locally and broadcasts it to the other clients, because SMAPI does not
    /// deliver a ModMessage to its own sender - and the local half is also what single-player draws, where there is no
    /// peer to send to. Every client that receives it draws it in its own above-always-front layer from the speaker's
    /// own standing pixel (<see cref="DrawCompanionBubbles"/>), which is why the human on the host client sees the line
    /// over the farmer they are watching.
    /// </para>
    /// <para>
    /// WHAT CROSSES THE WIRE IS THE LINE, NOT A DRAWING. The previous shape broadcast two sprites - glyphs and a panel
    /// assembled from the bubble's centre tile - because a broadcast sprite must be something the receiving client can
    /// reload from a content asset name. What arrived was a right-angled rectangle with no corners, no edges and no
    /// tail. Now the wire carries the speaker and the text, and the engine's own 9-slice box and pointer are drawn around
    /// it over her head (<see cref="CompanionBubble.Draw"/>) - the box the game's own speech bubbles use, with the glyphs
    /// in the dialogue face rather than the pet-name font, so the line is as readable as a villager's.
    /// </para>
    /// <para>
    /// Topology: only the AI screen reaches this method (the host role has no bridge). The message goes to the Mod's own
    /// UniqueID on every connected player; SMAPI filters the peers that cannot receive it.
    /// </para>
    /// </summary>
    private void TryShowCompanionBubble(Farmer farmhand, string text, string locale)
    {
        // Every path through this method reports WHY it did or did not draw, because the alternative shipped first:
        // five early returns and a bare `catch`, so the log could not distinguish "the bubble was drawn" from "a gate
        // refused it" from "the engine threw". A presentation surface with no observable outcome cannot be verified in a
        // live run, and the only evidence left is a screenshot nobody takes.
        if (!NativeChatPresentationPolicy.IsBoundHumanRecipient(farmhand))
        {
            this.Monitor.Log("[companion-bubble] skipped;reason=not_bound_human_recipient", LogLevel.Trace);
            return;
        }
        if (!NativeChatPresentationPolicy.IsCurrentLocale(locale))
        {
            this.Monitor.Log($"[companion-bubble] skipped;reason=locale_mismatch;locale={locale}", LogLevel.Trace);
            return;
        }
        if (Game1.currentLocation is not GameLocation location)
        {
            this.Monitor.Log("[companion-bubble] skipped;reason=no_current_location", LogLevel.Trace);
            return;
        }

        try
        {
            // THE LAST FACT THIS MOD OWNS ABOUT THE BROADCAST: whether the bubble it is about to queue can show all of the
            // text. The gate that judges her line length reads this instead of counting characters, and it travels with
            // the message so the Host never has to guess.
            // ONE CLIPPED BUBBLE BECOMES SEVERAL WHOLE ONES. The Mod knows the geometry, so the split happens here, at the
            // line boundaries it already computed: the player reads every sentence she said instead of a `…`
            // (`paired-verify-34`: a 108-character line was clamped). `truncated` stays on each piece as the fact it is.
            int spriteHeight = farmhand.Sprite.SpriteHeight;
            IReadOnlyList<string> pieces = CompanionBubble.SplitForBubbles(text, spriteHeight);
            Point standing = farmhand.StandingPixel;
            // ONE LINE PER BUBBLE DRAWN, because the bubble is the unit a client clamps. Logging the original text said
            // `truncated=True` for a 198-character line whose pieces were all drawn whole (measured `paired-verify-35`,
            // `chars=198;truncated=True;capacity=34`), which is an instrument describing something the player never saw.
            for (int index = 0; index < pieces.Count; index++)
            {
                string piece = pieces[index];
                bool pieceTruncated = CompanionBubble.Truncates(piece, spriteHeight);
                this.companionBubbles.Show(farmhand.UniqueMultiplayerID, piece, CompanionBubbleNowMs(), enqueueWhenActive: true);
                this.Helper.Multiplayer.SendMessage(
                    new CompanionBubbleMessage(farmhand.UniqueMultiplayerID, piece, pieceTruncated),
                    CompanionBubble.MessageType,
                    new[] { this.ModManifest.UniqueID },
                    playerIDs: null);
                // This line is the last fact the Mod owns about each bubble: SMAPI reports nothing about delivery, and
                // what each client does with it is that client's own draw. It names the tile and the text length rather
                // than the text - the line is already in the chat log, and repeating it here would log the companion's
                // speech twice.
                this.Monitor.Log(
                    $"[companion-bubble] broadcast;location={location.NameOrUniqueName};tile={standing.X},{standing.Y};piece={index + 1}/{pieces.Count};chars={piece.Length};truncated={pieceTruncated};capacity={CompanionBubble.CapacityChars()};duration_ms={CompanionBubble.DurationMs}",
                    LogLevel.Trace);
            }
        }
        catch (Exception exception)
        {
            // Presentation is best-effort - the chat line must still land - but "best-effort" is not "unreported".
            this.Monitor.Log($"[companion-bubble] failed;reason={exception.GetType().Name}", LogLevel.Trace);
        }
    }

    /// <summary>
    /// One companion line arriving from the client that owns her body. The receiving client does not trust it beyond
    /// what a line can be (a speaker and a bounded text), because everything else it needs - where she stands, what
    /// layer to draw in - is the receiving client's own world state.
    /// </summary>
    private void ShowReceivedCompanionBubble(ModMessageReceivedEventArgs e)
    {
        if (!Context.IsWorldReady)
            return;
        CompanionBubbleMessage? message;
        try { message = e.ReadAs<CompanionBubbleMessage>(); }
        catch
        {
            this.Monitor.Log("GameBuddy rejected malformed companion-bubble ModMessage.", LogLevel.Warn);
            return;
        }
        if (!CompanionBubble.IsValid(message, out string reasonCode))
        {
            this.Monitor.Log($"GameBuddy rejected companion-bubble ModMessage: {reasonCode}.", LogLevel.Warn);
            return;
        }
        this.companionBubbles.Show(message!.SpeakerPlayerId, message.Text, CompanionBubbleNowMs(), enqueueWhenActive: true);
        this.Monitor.Log(
            $"[companion-bubble] received;speaker={message.SpeakerPlayerId};chars={message.Text.Length}",
            LogLevel.Trace);
    }

    /// <summary>
    /// WHERE A COMPANION LINE SITS IN THE ENGINE'S FRAME - DECIDED HERE, IN CODE, BECAUSE THE DRAW SITE ALONE DOES NOT SAY IT.
    ///
    /// <para>
    /// SLOT: ABOVE THE WEATHER, OUTSIDE THE LIGHTMAP. The consequence, in the engine's own terms: rain and snow are
    /// painted before this slot (<c>Game1.cs:14123</c>, <c>drawWeather</c>), so weather never falls in front of a line she
    /// is saying; and the lightmap pass (<c>Game1.cs:14135</c>, <c>DrawLightmapOnScreen</c>) is painted before it too, so
    /// the <c>ReverseSubtract</c> blend it applies (<c>Game1.cs:1185</c>) never darkens her words - at 02:00 the bubble
    /// stays at full brightness while the world it hangs in is dimmed.
    /// </para>
    /// <para>
    /// THE GAME'S OWN WORLD-SPACE LABELS ARE NOT ON THIS LAYER, and the difference is written down rather than assumed: a
    /// character's words above their head (<c>NPC.cs:5223</c>, drawn from <c>NPC.draw</c>), a hovered sign's own text
    /// (<c>Object.cs:5494</c>) and a pet bowl's name (<c>PetBowl.cs:137</c>) are all drawn inside the map's own draw -
    /// below the weather and inside the lightmap - so the engine darkens them with the world. This slot is what an
    /// event-based draw reaches: <c>Game1.cs:14200</c>, <c>hooks.OnRendered(RenderSteps.World, ...)</c>, is the seam
    /// SMAPI raises as <c>Display.RenderedWorld</c>, and it runs after both of those passes. Reaching the engine's own
    /// layer again would mean reinstating the draw-layer postfix this file removed because one frame entered it once per
    /// declaration.
    /// </para>
    /// <para>
    /// THE VISUAL RESULT HAS NOT BEEN LOOKED AT: <c>live: not measured</c>. This declares the slot and its consequence,
    /// not what a player sees. If a companion line must be darkened with the world, THIS declaration is what changes -
    /// and <c>CompanionBubbleTests</c> fails the moment the draw site moves without it.
    /// </para>
    /// </summary>
    internal const string CompanionBubbleSlot = "above_weather_outside_lightmap";

    /// <summary>
    /// WHERE THE COMPANION CAPSULE SITS IN THE ENGINE'S FRAME, declared for the same reason the bubble's slot is.
    ///
    /// <para>
    /// SLOT: THE ENGINE'S HUD PASS. <c>Game1.drawHUD()</c> runs inside <c>hooks.OnRendering(RenderSteps.Hud, ...)</c>
    /// (<c>Game1.cs:13805</c>), whose batch is begun in raw viewport pixels with no camera transform (<c>:13804</c>) -
    /// which is why <c>drawHUD</c> itself asks <c>Viewport.GetTitleSafeArea()</c> for its own anchors (<c>:14502</c>)
    /// rather than converting a world position. The capsule asks the same rectangle for the same reason.
    /// </para>
    /// <para>
    /// WHY IT IS NOT THE WORLD PASS. The bubble is above the weather and outside the lightmap
    /// (<see cref="CompanionBubbleSlot"/>), and that is right for a line a character says. A status a player must be able
    /// to trust is not in the scene at all: it belongs above the scene, in the same pass as the clock, the stamina bar and
    /// the toolbar, so no weather, lightmap or location draw can cover it.
    /// </para>
    /// <para>
    /// THE VISUAL RESULT HAS NOT BEEN LOOKED AT: <c>live: not measured</c>. If the capsule must move to another pass,
    /// THIS declaration is what changes, and the capsule's own source gate fails the moment the subscription moves
    /// without it.
    /// </para>
    /// </summary>
    internal const string CompanionStatusCapsuleSlot = "engine_hud_pass_above_scene";

    /// <summary>
    /// Draws the live companion lines once per frame, from SMAPI's own world-draw event.
    ///
    /// <para>
    /// <c>Display.RenderedWorld</c> is raised once per frame at the end of the world's draw - <c>Game1.cs:14200</c>,
    /// <c>hooks.OnRendered(RenderSteps.World, spriteBatch, ...)</c> - before the UI is drawn: the place SMAPI documents
    /// for drawing in world space, and where content lands over the world and under menus, HUD and cursor. Its
    /// <c>e.SpriteBatch</c> is <c>Game1.spriteBatch</c> (<c>RenderedWorldEventArgs.SpriteBatch</c>), the batch the engine
    /// draws the world into, and SMAPI opens it for the event when the engine has already closed it
    /// (<c>SCore.cs:1315-1326</c>: <c>if (!spriteBatch.IsOpen(...)) Game1.spriteBatch.Begin(Deferred, AlphaBlend,
    /// PointClamp)</c>). So the draw needs no batch of its own and no <c>Begin</c>.
    /// </para>
    /// <para>
    /// This replaces a postfix installed on EVERY declaration of <c>GameLocation.drawAboveAlwaysFrontLayer</c> in the
    /// loaded assembly. That mechanism entered the postfix once per declaration - an override calling <c>base</c> reached
    /// the base declaration in the same frame - which is why a per-location-type cache had to decide which entry was the
    /// real one, and why two "unavailable" messages existed for the case where no declaration could be patched. An event
    /// fires once per frame and has no install to fail.
    /// </para>
    /// </summary>
    private void OnRenderedWorld(object? sender, RenderedWorldEventArgs e)
    {
        if (Game1.currentLocation is not { } location)
            return;
        this.DrawCompanionBubbles(location, e.SpriteBatch);
    }

    /// <summary>
    /// The per-frame half of every live companion line: where the speaker is NOW, and one bubble per line.
    ///
    /// <para>
    /// The position still has to be re-derived every frame: she walks. The bubble is drawn around the bottom-centre it
    /// is given, so it holds no reference to the speaker and has no place to re-anchor from - the per-frame work is one
    /// <c>StandingPixel</c> read (cached by the engine against her position), one camera conversion and the draw.
    /// Nothing is allocated per frame, and no sprite exists to be tracked: a line that is over is dropped by
    /// <see cref="CompanionBubbleBoard.Expire"/> before anything is drawn.
    /// </para>
    /// <para>
    /// The camera conversion is unchanged by the move off the patched layer: <c>Game1.GlobalToLocal</c> is the transform
    /// the batch is drawn in at both points, so the bubble lands on the same pixel it did before.
    /// </para>
    /// </summary>
    private void DrawCompanionBubbles(GameLocation location, SpriteBatch batch)
    {
        if (!Context.IsWorldReady)
            return;
        this.companionBubbles.Expire(CompanionBubbleNowMs());
        foreach (CompanionBubbleLine line in this.companionBubbles.Lines)
        {
            Farmer? speaker = FindFarmer(location, line.SpeakerPlayerId);
            if (speaker is null)
            {
                // She is not on this map - a scene change ends the line, because there is no head to hang it over.
                continue;
            }
            // Her own frame height bounds the bubble twice over: the anchor is lifted by it, and the box may not grow
            // taller than the space it lifts through, so a long line wraps and is cut instead of climbing the screen.
            int spriteHeight = speaker.Sprite.SpriteHeight;
            CompanionBubble.Draw(
                batch,
                line.Text,
                Game1.GlobalToLocal(CompanionBubble.BottomCenter(speaker.StandingPixel, spriteHeight)),
                spriteHeight);
        }
    }

    /// <summary>The farmer in this location with that multiplayer id, or null when she is somewhere else.</summary>
    private static Farmer? FindFarmer(GameLocation location, long playerId)
    {
        foreach (Farmer farmer in location.farmers)
        {
            if (farmer.UniqueMultiplayerID == playerId)
                return farmer;
        }
        return null;
    }

    /// <summary>
    /// The engine's elapsed game time in milliseconds: the clock a line's lifetime is measured on, so a paused game does
    /// not age a bubble that nobody could have read.
    /// </summary>
    private static long CompanionBubbleNowMs() =>
        (long)(Game1.currentGameTime?.TotalGameTime.TotalMilliseconds ?? 0d);

    /// <summary>
    /// Whether this client draws the capsule and can open the drawer at all.
    ///
    /// <para>
    /// ONE PREDICATE, THREE FACTS, AND THE SAME THREE THE PLAN NAMES: the Player Host role is configured, that role owns a
    /// provisioned companion, and a world is loaded. An AI client (a separate process on a screen nobody is watching) and
    /// an ordinary save with no companion fail all three, so neither ever draws a status about a companion it does not
    /// have. A future on/off switch belongs here, beside the facts it would narrow, rather than in the draw call.
    /// </para>
    /// </summary>
    private bool CompanionPresentationMounted =>
        this.hostRoleConfigured && this.hostFarmhandProvisioner is not null && Context.IsWorldReady;

    /// <summary>
    /// The capsule, once per frame, in the engine's HUD pass.
    ///
    /// <para>
    /// The three inputs are the game's own answers, read here and nowhere else: whether a cutscene or festival owns the
    /// screen (<c>gameUp/farmEvent</c>), and whether the player is inside a menu. Both are handed to the capsule so the
    /// yield rules stay pure and testable, and neither is inferred from anything this Mod did.
    /// </para>
    /// </summary>
    private void OnRenderedHud(object? sender, RenderedHudEventArgs e)
    {
        if (!this.CompanionPresentationMounted) return;
        try
        {
            this.companionStatusCapsule.Draw(
                e.SpriteBatch,
                this.companionStatus,
                this.CompanionDisplayName(),
                NativeChatPresentationPolicy.CurrentBcp47Locale(),
                sceneTransition: Game1.eventUp || Game1.farmEvent is not null,
                menuOpen: Game1.activeClickableMenu is not null,
                // THE MINE COUNTS ITS OWN DEPTH IN THIS CORNER: her status yields one line down there rather than stacking on it.
                avoidTopLeftHud: Game1.currentLocation is StardewValley.Locations.MineShaft);
            this.RecordCapsuleFrame();
        }
        catch (Exception exception)
        {
            // A draw that throws every frame must not fill the log with the same line: the failure is named ONCE per
            // presentation mount, and the flag is reset when the world is returned to the title (`OnReturnedToTitle`), so the
            // next world's first failure is reported instead of being swallowed by the last world's.
            // The capsule keeps being attempted: a transient draw fault clears on its own, and stopping for good would be a
            // silence that outlives the fault.
            if (this.companionPresentationFailureLogged) return;
            this.companionPresentationFailureLogged = true;
            this.Monitor.Log($"[companion-capsule] failed;reason={exception.GetType().Name}", LogLevel.Error);
        }
    }

    /// <summary>
    /// Writes one line for each state the capsule actually draws, and nothing for the frames between them.
    ///
    /// <para>
    /// THIS IS THE MEASUREMENT, AND IT HAD TO BE BOUNDED TO BE HONEST. The capsule is pixels; a run's artifacts contain no
    /// frame. What a run can see is the state the draw path produced and when - so the line is emitted against
    /// <see cref="CompanionStatusBoard.Version"/>, once per change, and carries the folded state, its closed reason and the
    /// two yield flags. It reads no gameplay fact and names no action, tile or coordinate: the same four fields the capsule
    /// itself shows, so observation cannot tell a reader more than the player was told.
    /// </para>
    /// </summary>
    private void RecordCapsuleFrame()
    {
        if (this.companionStatus.Version == this.companionCapsuleLoggedVersion) return;
        this.companionCapsuleLoggedVersion = this.companionStatus.Version;
        this.Monitor.Log(
            $"[companion-capsule] drawn;state={CompanionStatusCopy.FoldName(this.companionStatus.Displayed)}"
            + $";reason={this.companionStatus.DisplayedReason}"
            + $";scene={Game1.eventUp || Game1.farmEvent is not null}"
            + $";menu={Game1.activeClickableMenu is not null}",
            LogLevel.Trace);
    }

    /// <summary>The name the capsule and drawer put beside her dot: the Farmhand name this session provisioned.</summary>
    private string CompanionDisplayName()
    {
        string configured = this.config.HostFarmhandProvisioning?.FarmhandName ?? string.Empty;
        return string.IsNullOrWhiteSpace(configured) ? "GameBuddy" : configured;
    }

    /// <summary>
    /// What the Player Host can prove about the bound companion RIGHT NOW, without any other process.
    ///
    /// <para>
    /// THE PHYSICAL HALF OF THE TWO-HALF STATUS. The binding store names one Farmhand for this world, and SMAPI's own
    /// lobby answers whether that player is connected. Both are read here, on the game thread, so a status frame that
    /// stopped arriving because the AI client died is still contradicted by the one authority that cannot die with it:
    /// the lobby.
    /// </para>
    /// <para>
    /// A BOUND COMPANION WHO HAS NEVER JOINED IS `awaiting`, NOT `disconnected`. The difference is the colour a player
    /// sees on the first minute of a session: red means `she was here and is gone`, and nothing on a fresh farm was here
    /// yet.
    /// </para>
    /// </summary>
    /// <summary>
    /// Advances the capsule's own clock: the debounce, the staleness bound, and the periodic binding re-read.
    ///
    /// <para>
    /// One place, called from the tick, because these are three readings of the same board and a caller that did two of them
    /// would leave the third as a stale fact - which is exactly the defect this method was restored from (2026-12-06).
    /// </para>
    /// </summary>
    private void UpdateCompanionStatus()
    {
        if (!this.CompanionPresentationMounted) return;
        // The binding store is read once per session rather than once per tick: a present binding is stable for the world,
        // and the peer events already re-read it at the two moments the lobby can change who she is. This periodic pass is
        // the repair for the one case those events miss - a binding written AFTER the join event, which would otherwise
        // leave the capsule waiting for a peer that is already standing on the farm.
        if (this.companionBoundFarmhandId == 0 || this.tickCounter % 60 == 0) this.RefreshCompanionConnection();
        long nowMs = CompanionBubbleNowMs();
        // The binding is what makes an absent companion "not here yet" rather than "nothing to wait for", and it is the same
        // store every delivery reads.
        this.companionStatus.BoundCompanionKnown = this.companionBoundFarmhandId != 0;
        this.companionStatus.SetConnection(this.companionPeerConnection, nowMs);
        this.companionStatus.Tick(nowMs);
    }

    private void RefreshCompanionConnection()
    {
        if (!this.CompanionPresentationMounted)
        {
            this.companionPeerConnection = CompanionConnection.AwaitingFarmhand;
            this.companionBoundFarmhandId = 0;
            this.companionPeerSeenConnected = false;
            return;
        }
        if (!this.TryReadBoundFarmhandId(out long boundFarmhandId))
        {
            this.companionBoundFarmhandId = 0;
            this.companionPeerConnection = CompanionConnection.AwaitingFarmhand;
            return;
        }
        this.companionBoundFarmhandId = boundFarmhandId;
        bool connected = this.Helper.Multiplayer.GetConnectedPlayer(boundFarmhandId) is not null;
        if (connected) this.companionPeerSeenConnected = true;
        this.companionPeerConnection = connected
            ? CompanionConnection.Connected
            : this.companionPeerSeenConnected
                ? CompanionConnection.Disconnected
                : CompanionConnection.AwaitingFarmhand;
    }

    /// <summary>
    /// The single companion binding this world's store names, or false when the store names none or more than one.
    ///
    /// The same reading every delivery and every status makes, so the surfaces cannot disagree about who she is.
    /// </summary>
    private bool TryReadBoundCompanion(out FarmhandBinding binding)
    {
        binding = null!;
        FarmhandBindingStore bindings;
        try
        {
            bindings = this.Helper.Data.ReadSaveData<FarmhandBindingStore>(FarmhandProvisioningProtocol.SaveDataKey)
                ?? new FarmhandBindingStore();
        }
        catch
        {
            return false;
        }
        string saveId = Game1.uniqueIDForThisGame.ToString();
        string worldId = Game1.MasterPlayer.UniqueMultiplayerID.ToString();
        FarmhandBinding[] matches = bindings.Bindings
            .Where(candidate => candidate.SaveId == saveId && candidate.WorldId == worldId)
            .ToArray();
        if (matches.Length != 1 || matches[0].FarmhandId == 0) return false;
        binding = matches[0];
        return true;
    }

    private bool TryReadBoundFarmhandId(out long farmhandId)
    {
        farmhandId = 0;
        if (!this.TryReadBoundCompanion(out FarmhandBinding binding)) return false;
        farmhandId = binding.FarmhandId;
        return true;
    }

    /// <summary>
    /// A peer joined the lobby. Only the bound companion matters here, and only on the Player Host.
    /// </summary>
    private void OnPeerConnected(object? sender, PeerConnectedEventArgs e)
    {
        if (!this.CompanionPresentationMounted) return;
        bool wasAwaiting = this.companionPeerConnection != CompanionConnection.Connected;
        this.RefreshCompanionConnection();
        this.companionStatus.SetConnection(this.companionPeerConnection, CompanionBubbleNowMs());
        this.Monitor.Log($"[companion-status] peer_connected;player={e.Peer.PlayerID}", LogLevel.Trace);
        // THE ARRIVAL IS THE LOBBY's, AND IT IS ANNOUNCED WITHOUT WAITING FOR A MODEL TURN. Measured: the first spoken line
        // can be a minute away, and until it came the only sign she had joined was a name in the player list. The chime is
        // the engine's own sound (no asset of this Mod's), played once per join, and the capsule turns amber at the same
        // instant - both from this Mod's own reading, with no Host and no pipe in the path.
        if (wasAwaiting
            && this.companionPeerConnection == CompanionConnection.Connected
            && e.Peer.PlayerID == this.companionBoundFarmhandId)
        {
            try { Game1.playSound("crystal"); }
            catch { /* a missing sound never blocks a join */ }
        }
    }

    /// <summary>
    /// The moment this Mod stops needing the Host process to know she is gone.
    ///
    /// <para>
    /// MEASURED: every player-facing notice this Mod could draw travelled through the authenticated bridge, which is a
    /// pipe owned by the AI client process - so the one failure a player most needs to be told about (that process dying)
    /// was the one failure that also removed the channel that would have said so. The lobby announcement is delivered by
    /// SMAPI to this client directly, with no Host and no pipe in the path, so the line and the red dot below are said
    /// exactly when nothing else could be.
    /// </para>
    /// </summary>
    private void OnPeerDisconnected(object? sender, PeerDisconnectedEventArgs e)
    {
        if (!this.CompanionPresentationMounted) return;
        this.RefreshCompanionConnection();
        this.companionStatus.SetConnection(this.companionPeerConnection, CompanionBubbleNowMs());
        bool boundPeerLeft = this.companionBoundFarmhandId != 0 && e.Peer.PlayerID == this.companionBoundFarmhandId;
        this.Monitor.Log(
            $"[companion-status] peer_disconnected;player={e.Peer.PlayerID};bound={boundPeerLeft};state={this.companionPeerConnection}",
            LogLevel.Trace);
        if (boundPeerLeft && this.companionPeerConnection == CompanionConnection.Disconnected)
            this.ShowInteractionNotice(PlayerInteractionNotice.PeerDisconnected);
    }

    /// <summary>
    /// Says one refusal, in the game, on the channel that is actually available.
    ///
    /// <para>
    /// The chat box is preferred because it persists and the player is already looking at it. It is not always there -
    /// a refusal raised from the drawer has no native chat box at all - so the engine's own HUD message is the fallback.
    /// What must never happen is a refusal that draws nothing, which is the silent drop this whole path exists to remove.
    /// </para>
    /// </summary>
    private void ShowInteractionNotice(string reason)
    {
        string text = PlayerInteractionNotice.Resolve(reason, NativeChatPresentationPolicy.CurrentBcp47Locale());
        if (Game1.chatBox is ChatBox chat)
        {
            chat.addErrorMessage(text);
            this.Monitor.Log($"[player-notice] reason={reason};channel=chat", LogLevel.Trace);
            return;
        }
        // Type 3 is the engine's own error style (`Game1.cs:3510`, `:11454`): a red line in the HUD message stack.
        Game1.addHUDMessage(new HUDMessage(text, 3));
        this.Monitor.Log($"[player-notice] reason={reason};channel=hud", LogLevel.Trace);
    }

    /// <summary>
    /// One status frame from the companion's screen, applied through the generation/sequence order it carries.
    ///
    /// <para>
    /// The SENDER is checked against the binding store first. A status is a claim about the companion this world bound,
    /// so a frame from any other player in the lobby - including a second Farmhand, or a stale process reconnecting under
    /// an old id - is not a fact about her.
    /// </para>
    /// </summary>
    private void ShowReceivedCompanionStatus(ModMessageReceivedEventArgs e)
    {
        if (!this.CompanionPresentationMounted) return;
        CompanionStatusMessage? message;
        try { message = e.ReadAs<CompanionStatusMessage>(); }
        catch
        {
            this.Monitor.Log("GameBuddy rejected malformed companion-status ModMessage.", LogLevel.Warn);
            return;
        }
        // The binding is read on demand here as well as on the tick, because the first frame of a session can arrive before
        // the periodic refresh has seen the binding this world just wrote.
        if (this.companionBoundFarmhandId == 0) this.RefreshCompanionConnection();
        if (this.companionBoundFarmhandId == 0 || e.FromPlayerID != this.companionBoundFarmhandId)
        {
            this.Monitor.Log($"[companion-status] rejected;reason=companion_status_foreign_sender;sender={e.FromPlayerID}", LogLevel.Trace);
            return;
        }
        if (!this.companionStatus.TryApplySemantic(message, CompanionBubbleNowMs(), out string reasonCode))
        {
            this.Monitor.Log($"[companion-status] rejected;reason={reasonCode}", LogLevel.Trace);
            return;
        }
        this.Monitor.Log($"[companion-status] applied;state={message!.State};generation={message.Generation}", LogLevel.Trace);
    }

    /// <summary>
    /// Best-effort embodied companion presentation. Turns the companion to
    /// face the local player (choosing the dominant axis of the tile delta)
    /// and starts a light emote when idle. Failures are swallowed: a text
    /// write must still land even if the animation seam is unavailable.
    /// </summary>
    private void TryPerformPresentationEmbodiment(Farmer farmhand)
    {
        try
        {
            Farmer? player = Game1.player;
            if (player is null || player == farmhand) return;
            Vector2 delta = player.Tile - farmhand.Tile;
            int direction = Math.Abs(delta.X) > Math.Abs(delta.Y)
                ? (delta.X > 0 ? 1 : 3)
                : (delta.Y > 0 ? 2 : 0);
            farmhand.faceDirection(direction);
            // Companion emote index mirrored from the action catalog EmoteMap
            // (happy = 32); routed through ArmPlayerEmote so multiplayer clients see it too.
            if (!farmhand.isEmoting)
                ExecutionManager.ArmPlayerEmote(farmhand, "happy", 32);
        }
        catch
        {
            // Embodiment is best-effort; the presentation text must still land.
        }
    }

    private bool TrySendSystemNotice(BridgeSystemNoticeRequest request) => this.TrySendNativeChat(request.Text, request.Locale);

    private bool TrySendNativeChat(string text, string locale)
    {
        if (!this.IsConfiguredAiScreen(out Farmer? farmhand, out _)
            || !NativeChatPresentationPolicy.IsBoundHumanRecipient(farmhand)
            || !NativeChatPresentationPolicy.IsCurrentLocale(locale))
            return false;

        if (Game1.IsMultiplayer && Game1.MasterPlayer.UniqueMultiplayerID != farmhand?.UniqueMultiplayerID)
        {
            // This is the sole egress reflection: the exact static Game1 multiplayer
            // field with the exact native type. Visibility varies by target build;
            // identity and type are the authority boundary. Any drift fails closed.
            FieldInfo? field = HarmonyEngineTargetCatalog.ResolveField(HarmonyEngineTargetCatalog.Game1MultiplayerField);
            if (!NativeChatPresentationPolicy.IsExactMultiplayerField(field)
                || field!.GetValue(null) is not Multiplayer multiplayer)
                return false;
            multiplayer.sendChatMessage(LocalizedContentManager.CurrentLanguageCode, text, Game1.MasterPlayer.UniqueMultiplayerID);
            return true;
        }

        // Local or single-player fixture presentation: deliver directly to the native chat box.
        if (Game1.chatBox is not null)
        {
            Game1.chatBox.receiveChatMessage(farmhand?.UniqueMultiplayerID ?? Game1.player.UniqueMultiplayerID, 0, LocalizedContentManager.CurrentLanguageCode, text);
            return true;
        }

        Game1.showGlobalMessage(text);
        return true;
    }

    private string? SerializeBridgeResponse<TRequest, TResponse>(
        ScreenEmbodimentState state,
        BridgeEnvelope<TRequest>? request,
        TryBridgeRequest<TRequest, TResponse> handler,
        out string reasonCode)
    {
        reasonCode = "invalid_envelope";
        if (request is null)
            return this.SerializeError(state, null, reasonCode);
        if (!handler(request, out BridgeEnvelope<TResponse>? response, out reasonCode) || response is null)
            return this.SerializeError(state, request.CorrelationId, reasonCode);
        if (BridgeProtocol.TrySerialize(response, out string json, out string serializeReason))
            return json;
        // The reason is what makes a live failure diagnosable; discarding it made every
        // serialization fault look identical.
        this.Monitor?.Log($"GameBuddy bridge response serialization failed: reason={serializeReason}; type={response.Type}; frameBytes={BridgeProtocol.LastFrameSizeBytes}", LogLevel.Error);
        return this.SerializeError(state, request.CorrelationId, "response_serialization_failed");
    }

    private SceneObservationInput? TryCreateSceneObservationInput()
    {
        if (!Context.IsWorldReady || Game1.player is not Farmer player || player.currentLocation is not GameLocation location
            || string.IsNullOrWhiteSpace(location.NameOrUniqueName))
            return null;

        List<SceneAffordanceSource> candidates = new();
        // Tool instances exist only to ask the target-version native harvest-tool
        // question; no action state is touched.
        MilkPail milkPail = new();
        Shears shears = new();
        foreach ((Vector2 tile, StardewValley.Object item) in location.objects.Pairs)
        {
            if (!SceneObservationScope.IsBoundedText(item.Name, 128)
                || !SceneObservationScope.IsBoundedText(item.QualifiedItemId, 128))
                continue;
            // Only real chests may be published as `chest`: an object with no
            // supported affordance is skipped rather than defaulted to a kind
            // (see SceneAffordanceKindWire.ClassifyWorldObject).
            SceneAffordanceKind? kind = SceneAffordanceKindWire.ClassifyWorldObject(
                isForage: item.isForage(),
                hasMachineData: item.GetMachineData() is not null,
                isChest: item is StardewValley.Objects.Chest,
                isArtifactSpot: NativeItemPredicates.IsArtifactSpot(item),
                isWeeds: item.IsWeeds(),
                // The scanner must advertise exactly what break_rock_source can settle,
                // which is every rock the native category calls breakable. The
                // "one-hit" conjunction this used to ask published only the stones a
                // basic pickaxe finishes in one swing, so a durability-8 node was
                // invisible to both sides - and the two sides still agree, because
                // both now ask this one predicate.
                isBreakableStone: NativeItemPredicates.IsBreakableStone(item));
            if (kind is null)
                continue;
            SceneAffordanceKind resolvedKind = kind.Value;
            string? actionHint = resolvedKind switch
            {
                SceneAffordanceKind.Forage => "pickup_item",
                SceneAffordanceKind.ArtifactSpot => "dig_artifact_spot",
                SceneAffordanceKind.Weed => "cut_weeds",
                SceneAffordanceKind.Stone => "break_rock",
                _ => null,
            };
            // THE IDENTITY IS THE ID THE ACTION VALIDATES, for the kinds whose action takes one.
            //
            // This used to be `item.QualifiedItemId` for every kind - a DESCRIPTION of the entity, not its address. Two
            // daffodils share `(O)18`, and `pickup_item` compares `expectedTargetId` against `BuildForageTargetId`, so a
            // caller holding this affordance and the matching `itemTargets` row had no key to join them on and no way to
            // say which ref belonged to which flower. Measured: zero `pickup_forage` receipts.
            // fixed the same way (`BuildTreeChopSourceTargetId`); this is the other half of that one fact.
            string identity = resolvedKind == SceneAffordanceKind.Forage
                ? ExecutionManager.BuildForageTargetId(location, (int)tile.X, (int)tile.Y, item)
                : item.QualifiedItemId;
            candidates.Add(new SceneAffordanceSource(resolvedKind, item.Name, identity, location.NameOrUniqueName,
                (int)tile.X, (int)tile.Y, actionHint, SceneAffordanceKindWire.DefaultPriority(resolvedKind)));
        }
        foreach (StardewValley.NPC npc in location.characters)
        {
            if (!SceneObservationScope.IsBoundedText(npc.Name, 128))
                continue;
            candidates.Add(new SceneAffordanceSource(SceneAffordanceKind.Npc, npc.Name, npc.Name, location.NameOrUniqueName,
                (int)npc.Tile.X, (int)npc.Tile.Y, "npc_relationship", SceneAffordanceKindWire.DefaultPriority(SceneAffordanceKind.Npc)));
        }
        foreach (FarmAnimal animal in location.animals.Values)
        {
            if (!SceneObservationScope.IsBoundedText(animal.Name, 128))
                continue;
            // Only publish the action hint whose own native precondition this
            // animal already satisfies: an adult animal carrying produce its
            // harvest tool can take. `pet_animal`'s native consumer resolves
            // `Pet` characters (cat/dog/horse), not this dictionary, and
            // `feed_animal` targets an AnimalHouse trough, so neither is
            // claimed here. Every other live state leaves the hint null.
            bool partiallyCollectable = animal.isAdult()
                && animal.currentProduce.Value is not null
                && (animal.CanGetProduceWithTool(milkPail) || animal.CanGetProduceWithTool(shears));
            candidates.Add(new SceneAffordanceSource(SceneAffordanceKind.Animal, animal.Name,
                $"animal:{animal.myID.Value}:{animal.type.Value}", location.NameOrUniqueName,
                (int)animal.Tile.X, (int)animal.Tile.Y, partiallyCollectable ? "collect_animal_product" : null,
                SceneAffordanceKindWire.DefaultPriority(SceneAffordanceKind.Animal)));
        }
        foreach ((Vector2 tile, var feature) in location.terrainFeatures.Pairs)
        {
            if (feature is StardewValley.TerrainFeatures.HoeDirt { crop: not null } dirt
                && !string.IsNullOrWhiteSpace(dirt.crop.indexOfHarvest.Value))
            {
                candidates.Add(new SceneAffordanceSource(SceneAffordanceKind.Crop, "Crop", dirt.crop.indexOfHarvest.Value,
                    location.NameOrUniqueName, (int)tile.X, (int)tile.Y, "harvest_crop", SceneAffordanceKindWire.DefaultPriority(SceneAffordanceKind.Crop)));
            }
            // A cleared tree carries health <= 0 (the felled tree is marked
            // -100), so health > 0 selects the live ones. A stump keeps the
            // same kind and is distinguished only by its own existing action
            // hint. FruitTree is a separate TerrainFeature class with no
            // registered action, so it is deliberately not published here.
            else if (feature is StardewValley.TerrainFeatures.Tree tree && tree.health.Value > 0f)
            {
                bool stump = tree.stump.Value;
                // THE IDENTITY IS THE ID THE ACTION WILL CHECK, not a label.
                //
                // This used to be `tree:{location}:{x},{y}:{treeType}` - a readable description that matches NO action's
                // argument. `chop_tree_source` requires `expectedTargetId` built by
                // `BuildTreeChopSourceTargetId` (`farmhandexecutioncontroller.cs`), a hash over the location, the tile and the
                // species (never the durability, which the chop itself spends). A model reading this affordance therefore copied `ref` (or this
                // description) into `expectedTargetId` and every chop failed: measured 2026-10-31 (`round15`), six
                // `chop_tree_source` failures, every one carrying `sr1_...` where the hash belonged.
                //
                // The scene ref still says WHICH observation bound the target; the identity says WHAT the action calls it - and both phases of one row are one action, so a stump is named by the same `treeChopSourceTargets` id its own swing validates.
                candidates.Add(new SceneAffordanceSource(SceneAffordanceKind.Tree, stump ? "Stump" : "Tree",
                    ExecutionManager.BuildTreeChopSourceTargetId(location, (int)tile.X, (int)tile.Y, tree),
                    location.NameOrUniqueName, (int)tile.X, (int)tile.Y, "chop_tree",
                    SceneAffordanceKindWire.DefaultPriority(SceneAffordanceKind.Tree)));
            }
        }
        foreach (StardewValley.TerrainFeatures.ResourceClump clump in location.resourceClumps)
        {
            // Debris are the ResourceClumps `break_resource_clump` clears (600/602 axe;
            // 148/622/672/752/754/756/758 pickaxe). A boulder or log that no
            // registered action can clear must not become an Agent-visible affordance
            // with no way to act on it.
            // Clearable exactly when the native performToolAction switch would
            // make progress on it: 600/602 axe, 148/622/672/752/754/756/758 pickaxe,
            // plus the 44/46 green-rain clumps its default arm clears. The sheet
            // value stays a local read for the identity string below.
            int sheet = clump.parentSheetIndex.Value;
            if (!SceneAffordanceKindWire.IsClearableResourceClump(clump))
                continue;
            candidates.Add(new SceneAffordanceSource(
                SceneAffordanceKind.Debris,
                clump is StardewValley.TerrainFeatures.GiantCrop ? "GiantCrop" : "Debris",
                $"debris:{location.NameOrUniqueName}:{(int)clump.Tile.X},{(int)clump.Tile.Y}:{sheet}",
                location.NameOrUniqueName,
                (int)clump.Tile.X, (int)clump.Tile.Y, "break_resource_clump",
                SceneAffordanceKindWire.DefaultPriority(SceneAffordanceKind.Debris)));
        }
        // WaterSource affordance (A.2): project each refillable water tile's
        // standable neighbors within the player radius. The ref always binds
        // the standable neighbor tile (never the water tile, which is
        // impassable); empty sets contribute nothing. This scan collects every
        // live candidate instead of stopping at MaximumAffordances: the 20-item
        // budget belongs to the projection's ranking, and a scan-time cutoff
        // would let a dense kind suppress a sparse one before ranking ran.
        for (int x = Math.Max(0, (int)player.Tile.X - SceneObservationProjection.DefaultRadius);
             x <= (int)player.Tile.X + SceneObservationProjection.DefaultRadius;
             x++)
        {
            for (int y = Math.Max(0, (int)player.Tile.Y - SceneObservationProjection.DefaultRadius);
                 y <= (int)player.Tile.Y + SceneObservationProjection.DefaultRadius;
                 y++)
            {
                if (!location.CanRefillWateringCanOnTile(x, y))
                    continue;
                foreach ((int nx, int ny) in new[] { (x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1) })
                {
                    // The ref binds the neighbour she will stand on, so the body's rule decides it. The water tile
                    // itself needs no clause: `CanRefillWateringCanOnTile` already found it.
                    if (!StardewBodyController.IsStandableTile(location, player, new Vector2(nx, ny)))
                        continue;
                    candidates.Add(new SceneAffordanceSource(
                        SceneAffordanceKind.WaterSource,
                        "Water",
                        $"water_source:{x},{y}",
                        location.NameOrUniqueName,
                        nx, ny, "refill_watering_can",
                        SceneAffordanceKindWire.DefaultPriority(SceneAffordanceKind.WaterSource)));
                    break;
                }
            }
        }
        foreach (Warp warp in location.warps)
        {
            if (!warp.npcOnly.Value && !string.IsNullOrWhiteSpace(warp.TargetName))
                candidates.Add(new SceneAffordanceSource(SceneAffordanceKind.Door, warp.TargetName, $"{warp.TargetName}:{warp.X}:{warp.Y}",
                    location.NameOrUniqueName, warp.X, warp.Y, "enter_exit", SceneAffordanceKindWire.DefaultPriority(SceneAffordanceKind.Door)));
        }
        return new SceneObservationInput(
            location.NameOrUniqueName,
            (int)player.Tile.X,
            (int)player.Tile.Y,
            candidates,
            ReadGroundTiles(location, (int)player.Tile.X, (int)player.Tile.Y));
    }

    /// <summary>
    /// Scan the actor's surroundings for the Back-layer `Type` property.
    ///
    /// <para>
    /// This reads a native map property rather than inferring a surface from
    /// objects: the engine uses the same value to choose footstep sounds
    /// (<c>GameLocation.cs:7560</c>) and to weight pathfinding
    /// (<c>PathFindController.cs</c>). Values outside the four the engine names
    /// are classified as `other` rather than dropped, so the tile count still
    /// adds up and the Agent can tell 'mostly unknown' from 'mostly grass'.
    /// </para>
    /// </summary>
    private static IReadOnlyList<SceneGroundTile> ReadGroundTiles(GameLocation location, int actorTileX, int actorTileY)
    {
        var tiles = new List<SceneGroundTile>();
        int radius = SceneObservationProjection.DefaultRadius;
        for (int y = actorTileY - radius; y <= actorTileY + radius; y++)
        {
            for (int x = actorTileX - radius; x <= actorTileX + radius; x++)
            {
                if (!location.isTileOnMap(new Vector2(x, y)))
                    continue;
                // Outside the map the property is absent; inside it, an absent
                // property is a real answer (some interiors carry no Back Type),
                // so only the on-map check decides whether to skip.
                string? backType = location.doesTileHaveProperty(x, y, "Type", "Back");
                tiles.Add(new SceneGroundTile(x, y, SceneGroundKindWire.FromBackType(backType)));
            }
        }
        return tiles;
    }

    private bool TryGetAiState(out ScreenEmbodimentState state)
    {
        state = null!;
        if (this.hostFarmhandProvisioner is not null
            || (this.config.FarmhandProvisioner?.Enable == true && (this.farmhandProvisioner is null || !this.farmhandProvisioner.IsReady))
            || !Context.IsWorldReady
            || !this.IsConfiguredAiScreen(out _, out _))
            return false;
        ScreenEmbodimentState candidate = this.GetEmbodimentState();
        if (candidate.Executions is null)
            return false;
        state = candidate;
        return true;
    }

    private bool RequireAiWorld(out ScreenEmbodimentState state)
    {
        if (!this.TryGetAiState(out state))
        {
            this.Monitor.Log("GameBuddy diagnostics are available only on the configured AI Farmhand's local screen after its world is loaded.", LogLevel.Warn);
            return false;
        }
        return true;
    }

    private bool IsConfiguredNativeLocalPlayer(out Farmer? localPlayer, out string reasonCode)
    {
        localPlayer = null;
        reasonCode = "world_not_ready";
        if (this.config.NativeLocalPlayerFixture is not { IsValid: true } || !Context.IsWorldReady || Game1.player is null)
            return false;
        if (Context.IsMultiplayer || Game1.getAllFarmers().Count() != 1 || !Game1.IsMasterGame || Game1.server is not null || Game1.player.UniqueMultiplayerID != Game1.MasterPlayer.UniqueMultiplayerID)
        {
            reasonCode = "native_local_player_fixture_topology_mismatch";
            return false;
        }
        localPlayer = Game1.player;
        if (this.config.SaveId != Game1.uniqueIDForThisGame.ToString()
            || this.config.WorldId != Game1.MasterPlayer.UniqueMultiplayerID.ToString()
            || this.config.PlayerId != localPlayer.UniqueMultiplayerID.ToString())
        {
            reasonCode = "native_local_player_fixture_scope_mismatch";
            return false;
        }
        reasonCode = "native_local_player_fixture";
        return true;
    }

    private bool IsConfiguredAiScreen(out Farmer? localPlayer, out string reasonCode)
    {
        localPlayer = null;
        reasonCode = "world_not_ready";
        if (!Context.IsWorldReady || Game1.player is null)
            return false;
        if (this.config.FarmhandProvisioner?.Enable == true && (this.farmhandProvisioner is null || !this.farmhandProvisioner.IsReady))
        {
            reasonCode = "formal_attachment_not_ready";
            return false;
        }
        localPlayer = Game1.player;
        string expectedPlayerId = this.config.FarmhandProvisioner?.Enable == true
            ? this.farmhandProvisioner!.Manifest.FarmhandId
            : this.config.PlayerId;
        if (expectedPlayerId != localPlayer.UniqueMultiplayerID.ToString())
        {
            reasonCode = this.farmhandProvisioner is null
                ? "screen_player_id_does_not_match_configured_ai_farmhand"
                : "screen_player_id_does_not_match_manifest_farmhand";
            return false;
        }
        reasonCode = "configured_ai_farmhand";
        return true;
    }

    private ScreenEmbodimentState GetEmbodimentState() => this.config.FarmhandProvisioner?.Enable == true ? this.formalState : this.screenStates.Value;

    /// <summary>
    /// Documented SMAPI per-user Stardew data root for the scope-fixed
    /// BodyProgramJournal store. A missing or non-canonical root makes the store
    /// constructor fail closed in the caller; no reflection or guessed path is ever used.
    /// </summary>
    internal static string GetBodyProgramJournalRoot() => StardewModdingAPI.Constants.DataPath;

    /// <summary>
    /// Mod-minted opaque policy identity bound to this exact live capability
    /// publication. The journal authority observes it on the owner thread, so
    /// any capability/policy change quarantines stale submissions.
    /// </summary>
    /// <summary>
    /// Whether the program controller is composed for this open status.
    ///
    /// <para>
    /// `RecoveryRequired` is in the set. It used to be excluded, and that exclusion was the whole bug: a
    /// `RecoveryRequired` journal is exactly the one that needs the controller's `Update()` loop, because that loop is
    /// the only thing that runs the aged-out abandonment that clears the status. Refusing to compose it removed the
    /// only writer able to heal the state it was refusing to work in, so one expired node dispatch disabled the save's
    /// program routes until the game restarted - measured 2026-10-26, `move_to_tile` node n04 of
    /// `plan_285_35ecf38667989229`, 37 consecutive `quarantined` submissions and the companion unable to walk to bed.
    /// </para>
    /// <para>
    /// The statuses that stay out are the ones with no write to make: a corrupt or unreadable journal, and a write that
    /// already failed. Composing a controller for those would promise a mutation the store has just refused.
    /// </para>
    /// </summary>
    internal static bool ShouldComposeBodyProgramController(BodyProgramJournalOpenStatus openStatus) =>
        openStatus is BodyProgramJournalOpenStatus.Empty or BodyProgramJournalOpenStatus.Opened or BodyProgramJournalOpenStatus.RecoveryRequired;
    private static BodyProgramPolicyIdentity GetBodyProgramPolicyIdentity(FarmhandCapabilityPublication publication)
    {
        ArgumentNullException.ThrowIfNull(publication);
        return new BodyProgramPolicyIdentity(publication.PolicyIdentity.Value, publication.CapabilityRevision);
    }

    private bool ClearState(ScreenEmbodimentState state, string reasonCode)
    {
        // The box this observer is driving belongs to the world and bridge that
        // are going away; drop it rather than report it against the next one.
        this.npcDialoguePager?.Reset();
        state.Executions?.InvalidateForLifecycle(reasonCode);
        state.BridgeSession?.ClearNavigationForWorldUnload();
        state.BridgeSession?.ClearSceneForWorldUnload();
        state.LocalPipeBridge?.Dispose();
        state.LocalPipeBridge = null;
        state.BridgeSession = null;
        state.PlayerControlReplayGuard = null;
        state.Executions = null;

        BodyProgramAuthorityLifecycleState closeState = state.BodyProgramController?.Close()
            ?? state.BodyProgramAuthority?.Close()
            ?? BodyProgramAuthorityLifecycleState.Closed;
        if (closeState == BodyProgramAuthorityLifecycleState.Draining)
        {
            state.BodyProgramTeardownPending = true;
            return false;
        }

        state.BodyProgramJournalStore?.Close();
        state.BodyProgramController = null;
        state.BodyProgramAuthority = null;
        state.BodyProgramJournalStore = null;
        state.BodyProgramCatalog = null;
        state.BodyProgramUnavailableReason = null;
        state.BodyProgramTeardownPending = false;
        return true;
    }

    private static bool TryFindNativeLocalAnimalProductApproach(StardewValley.AnimalHouse house, FarmAnimal animal, out Vector2 standingTile)
    {
        foreach (Vector2 candidate in new[]
        {
            animal.Tile + new Vector2(0f, 1f), animal.Tile + new Vector2(-1f, 0f),
            animal.Tile + new Vector2(1f, 0f), animal.Tile + new Vector2(0f, -1f),
        })
        {
            if (!StardewBodyController.IsStandableTile(house, Game1.player, candidate))
                continue;
            standingTile = candidate;
            return true;
        }
        standingTile = default;
        return false;
    }

    private delegate bool TryBridgeRequest<TRequest, TResponse>(BridgeEnvelope<TRequest> request, out BridgeEnvelope<TResponse>? response, out string reasonCode);
    private static bool IsOpaqueRequestId(string value) => value.Length is >= 1 and <= 64 && value.All(character => (character >= 'A' && character <= 'Z') || (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9') || character is '_' or '-');

    private sealed class ScreenEmbodimentState
    {
        internal FarmhandCapabilityPublication? CapabilityPublication { get; set; }
        internal long LastPublishedCatalogRevision { get; set; }
        internal ExecutionManager? Executions { get; set; }
        internal BridgeSession? BridgeSession { get; set; }
        internal LocalPipeBridge? LocalPipeBridge { get; set; }
        internal PlayerControlReplayGuard? PlayerControlReplayGuard { get; set; }
        internal BodyProgramActionCatalog? BodyProgramCatalog { get; set; }
        internal int BodyProgramPumpDiagnosticFrames { get; set; }

        internal WindowsBodyProgramJournalStore? BodyProgramJournalStore { get; set; }
        internal OpenBodyProgramJournalAuthority? BodyProgramAuthority { get; set; }
        internal FarmhandBodyProgramController? BodyProgramController { get; set; }
        internal string? BodyProgramUnavailableReason { get; set; }
        internal bool BodyProgramTeardownPending { get; set; }
        internal long StopObservationEpoch { get; set; }
        internal BridgeStopObservation? PendingStopObservation { get; set; }
        internal long LastBridgeGeneration { get; set; }
        internal Queue<NativeChatPipeDelivery> NativeChatPipeDeliveries { get; } = new();
        internal Queue<NavigationPipeDelivery> NavigationPipeDeliveries { get; } = new();
        internal Queue<ExecutionResponsePipeDelivery> ExecutionResponsePipeDeliveries { get; } = new();
        internal TerminalReceiptDeliveryTracker TerminalReceiptDeliveryTracker { get; } = new();
    }

    private sealed record NativeChatPipeDelivery(
        long Generation,
        PipeOutboundCompletion Completion,
        long EnqueuedAtMs,
        string ControlId,
        string SourceEventId,
        string IssuerPlayerId);
    private sealed record NavigationPipeDelivery(long Generation, PipeOutboundCompletion Completion, long EnqueuedAtMs);
    private sealed record ExecutionResponsePipeDelivery(long Generation, PipeOutboundCompletion Completion, long EnqueuedAtMs);
    private sealed record TerminalReceiptDelivery(string RequestId, ExecutionState State, long Generation, PipeOutboundCompletion Completion, long EnqueuedAtMs);
    private sealed record UnconfirmedTerminalReceipt(string RequestId, ExecutionState State, long Generation, long EnqueuedAtMs);

    /// <summary>
    /// Bounded, fail-closed tracker for terminal receipt delivery. Queue
    /// admission is not pipe delivery: an admitted terminal receipt stays
    /// pending until its exact generation-bound outbound completion settles,
    /// and only a flushed completion confirms delivery. A write-failed or
    /// unconfirmed completion demotes the receipt to a bounded unconfirmed
    /// diagnostic so a terminal outcome is never silently claimed as
    /// delivered; the exact settled receipt remains recoverable from the
    /// execution ledger by an idempotent Host observe/replay.
    /// </summary>
    internal sealed class TerminalReceiptDeliveryTracker
    {
        private const int MaximumPendingDeliveries = 16;
        private const int MaximumUnconfirmedReceipts = 16;
        private const long UnconfirmedAfterMilliseconds = 2_000;

        private readonly Queue<TerminalReceiptDelivery> pending = new();
        private readonly Queue<UnconfirmedTerminalReceipt> unconfirmed = new();

        internal enum ObserveOutcome
        {
            /// <summary>No tracked delivery settled (queue empty or the head is still within its confirmation window).</summary>
            Pending,
            /// <summary>The exact frame was flushed to the live connection; that is the only delivery evidence.</summary>
            Flushed,
            /// <summary>The exact completion resolved false; the terminal receipt was not delivered.</summary>
            WriteFailed,
            /// <summary>The head stayed unresolved past the bounded window; delivery is not confirmed.</summary>
            FlushUnconfirmed,
        }

        /// <summary>
        /// Track an admitted terminal receipt until its exact completion
        /// settles. Returns false when the bounded pending queue is full; the
        /// caller then demotes the receipt to unconfirmed (fail closed).
        /// </summary>
        internal bool TryTrack(string requestId, ExecutionState state, long generation, PipeOutboundCompletion completion, long nowMs)
        {
            if (this.pending.Count >= MaximumPendingDeliveries)
                return false;
            this.pending.Enqueue(new TerminalReceiptDelivery(requestId, state, generation, completion, nowMs));
            return true;
        }

        /// <summary>
        /// Advance the head of the pending queue. Only Flushed is delivery
        /// evidence; WriteFailed and FlushUnconfirmed both demote the head to
        /// the bounded unconfirmed diagnostic exactly once, so a terminal
        /// receipt is never silently claimed as delivered. A still-unresolved
        /// head inside its confirmation window leaves the queue untouched
        /// (Pending).
        /// </summary>
        internal ObserveOutcome Observe(long nowMs)
        {
            if (!this.pending.TryPeek(out TerminalReceiptDelivery? delivery))
                return ObserveOutcome.Pending;
            if (delivery.Completion.Result.IsCompleted)
            {
                this.pending.Dequeue();
                if (delivery.Completion.Result.GetAwaiter().GetResult())
                    return ObserveOutcome.Flushed;
                this.RetainUnconfirmed(delivery.RequestId, delivery.State, delivery.Generation, nowMs);
                return ObserveOutcome.WriteFailed;
            }
            if (nowMs - delivery.EnqueuedAtMs >= UnconfirmedAfterMilliseconds)
            {
                this.pending.Dequeue();
                this.RetainUnconfirmed(delivery.RequestId, delivery.State, delivery.Generation, nowMs);
                return ObserveOutcome.FlushUnconfirmed;
            }
            return ObserveOutcome.Pending;
        }

        /// <summary>
        /// Retain an undeliverable or unconfirmable terminal receipt as a
        /// bounded redacted exact-request diagnostic (only requestId/state/
        /// generation/clock; those already exist in the exact execution ledger
        /// and no player content or identity is added). The new record is
        /// always retained; returns false only when the bounded queue was full
        /// and its oldest record had to be evicted to keep it.
        /// </summary>
        internal bool RetainUnconfirmed(string requestId, ExecutionState state, long generation, long nowMs)
        {
            bool overflowed = false;
            if (this.unconfirmed.Count >= MaximumUnconfirmedReceipts)
            {
                this.unconfirmed.Dequeue();
                overflowed = true;
            }
            this.unconfirmed.Enqueue(new UnconfirmedTerminalReceipt(requestId, state, generation, nowMs));
            return !overflowed;
        }
    }
}
