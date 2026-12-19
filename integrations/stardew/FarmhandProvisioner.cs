using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text.Json;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Menus;
using StardewValley.Network;

namespace GameBuddy.Stardew;

/// <summary>The live scope the Host authenticated for this session, once the native client verified it.</summary>
internal readonly record struct FarmhandVerifiedScope(string SaveId, string WorldId, string PlayerId);

/// <summary>
/// AI-client-side native Farmhand attachment. It consumes one signed,
/// user-confirmed manifest and never accepts endpoint, ID, scope, or action
/// policy from model text or a separate client setting.
/// </summary>
internal sealed class FarmhandProvisioner
{
    private readonly IMonitor monitor;
    private readonly FarmhandProvisionerConfig config;
    private FarmhandJoinManifest manifest;
    private readonly DateTimeOffset deadline;
    private VersionGuard versionGuard;
    private bool waitingForManifest;

    // Set the first time a wait reason is reported, so a tick that runs sixty times a second says it once.
    private string? manifestWaitReported;
    private bool clientStartedStatusWritten;
    private string? statusStage;
    private string? statusReason;
    private LidgrenClient? client;
    private bool activationRequested;
    private bool finished;
    private FarmhandProvisioningResult result = new("starting", "not_started");

    private FarmhandProvisioner(IMonitor monitor, FarmhandProvisionerConfig config, FarmhandJoinManifest manifest, VersionGuard versionGuard)
    {
        this.monitor = monitor;
        this.config = config;
        this.manifest = manifest;
        this.versionGuard = versionGuard;
        this.waitingForManifest = versionGuard.ReasonCode == "manifest_pending";
        this.deadline = DateTimeOffset.UtcNow.AddSeconds(config.TimeoutSeconds);
    }

    internal bool IsReady => this.result.IsReady && this.client?.readyToPlay == true;
    internal FarmhandProvisioningResult Result => this.result;
    internal FarmhandJoinManifest Manifest => this.manifest;
    internal string? FailureReason => this.result.IsReady ? null : this.result.ReasonCode;

    /// <summary>
    /// Invoked ONCE with the live scope after the native client verified the manifest's scope and identity.
    ///
    /// WHY THE OWNER NEEDS THIS: a bridge client must declare the scope it is connecting to
    /// (`createNativeScope` reads `SaveId`/`WorldId`/`PlayerId` from the profile config), and the only place
    /// that wrote the LIVE values into a config was the NATIVE-LOCAL bootstrap
    /// (`ModEntry.Fixtures.cs:194-206`). In the shared-world topology nothing did, so a runner kept declaring
    /// whatever the profile happened to contain and the Mod correctly refused it with
    /// `scope_mismatch:saveId` - observed live. The three values are read from the SAME expressions
    /// `ScopeMatchesWorld` just verified, so what gets persisted is the authenticated scope, not a guess.
    /// </summary>
    internal Action<FarmhandVerifiedScope>? OnScopeVerified { get; set; }

    internal static FarmhandProvisioner? TryStart(IMonitor monitor, FarmhandProvisionerConfig? config)
    {
        if (config is not { IsValid: true })
            return null;
        if (Game1.client is not null || Game1.multiplayerMode != 0)
        {
            monitor.Log("GameBuddy FarmhandProvisioner failed closed: a native Stardew client is already active.", LogLevel.Error);
            return new FarmhandProvisioner(monitor, config, new FarmhandJoinManifest(), new VersionGuard(false, "native_client_conflict"))
            {
                finished = true,
                result = new("failed", "native_client_conflict"),
            };
        }

        // The client may be launched before the Host has received the signed
        // attachment request. Keep the native client in a bounded pending state
        // instead of treating a missing manifest as a permanent configuration
        // failure; validation still happens before any endpoint or identity is
        // consumed.
        return new FarmhandProvisioner(
            monitor,
            config,
            new FarmhandJoinManifest(),
            new VersionGuard(false, "manifest_pending"))
        {
            result = new("waiting", "manifest_pending"),
        };
    }

    internal bool Update()
    {
        if (this.finished)
            return true;

        if (!this.clientStartedStatusWritten)
        {
            this.clientStartedStatusWritten = true;
            this.WriteStatus("client_started");
        }

        if (this.waitingForManifest)
        {
            if (DateTimeOffset.UtcNow >= this.deadline)
                return this.Fail("manifest_timeout");
            if (!this.TryLoadManifest())
                return false;
            if (this.finished)
                return true;
        }

        if (this.client is null)
            return this.Fail("native_client_unavailable");
        if (!this.activationRequested && Game1.client is not null && !ReferenceEquals(Game1.client, this.client))
            return this.Fail("native_client_conflict");

        try
        {
            if (this.client.connectionMessage is not null)
                return this.Fail(MapConnectionFailure(this.client.connectionMessage));
            if (this.client.timedOut)
                return this.Fail("native_client_timeout");
            if (!this.activationRequested && this.client.readyToPlay)
                return this.Fail("unexpected_native_activation");

            // Client.receiveAvailableFarmhands has a target-version fallback which
            // selects the first entry outside TitleMenu/FarmhandMenu. Only pump the
            // native client in those menus, and wait elsewhere until the menu owns
            // the handoff. Once the list exists, exact-ID activation is local and
            // does not need another receive call.
            if (!this.activationRequested && this.client.availableFarmhands is null)
            {
                if (Game1.activeClickableMenu is not (TitleMenu or FarmhandMenu))
                {
                    if (DateTimeOffset.UtcNow >= this.deadline)
                        return this.Fail("available_farmhands_timeout");
                    return false;
                }
                this.client.receiveMessages();
            }
            else if (this.activationRequested && !this.client.readyToPlay)
            {
                if (Game1.client is not null && !ReferenceEquals(Game1.client, this.client))
                    return this.Fail("native_client_conflict");
                // Before setUpGame, this adapter owns the pump. After the native
                // client is registered, Multiplayer.UpdateEarly owns it; calling
                // receiveMessages again here could consume packets twice.
                if (Game1.client is null)
                    this.client.receiveMessages();
            }
        }
        catch (Exception exception)
        {
            this.monitor.Log($"GameBuddy native Farmhand client failed inside the target-version adapter: {exception.GetType().Name}.", LogLevel.Error);
            return this.Fail("protocol_mismatch");
        }

        if (this.client.connectionMessage is not null)
            return this.Fail(MapConnectionFailure(this.client.connectionMessage));
        if (this.client.timedOut)
            return this.Fail("native_client_timeout");

        if (this.activationRequested)
        {
            if (this.client.readyToPlay)
            {
                if (Game1.player?.UniqueMultiplayerID != this.ManifestFarmhandId)
                    return this.Fail("ready_identity_mismatch");
                if (!this.ScopeMatchesWorld())
                    return this.Fail("ready_scope_mismatch");
                this.result = new("ready", "native_ready_identity_scope_match", this.ManifestFarmhandId);
                this.monitor.Log("GameBuddy FarmhandProvisioner reached readyToPlay with the expected native Farmhand identity and save/world scope.", LogLevel.Info);
                // Hand the authenticated scope to the owner so it can persist it; the manifest already proved these
                // are the live values, and a bridge client that declares anything else would be refused.
                this.OnScopeVerified?.Invoke(
                    new FarmhandVerifiedScope(
                        Game1.uniqueIDForThisGame.ToString(CultureInfo.InvariantCulture),
                        Game1.MasterPlayer.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture),
                        Game1.player.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture)));
                this.WriteStatus("ready");
                this.finished = true;
                return true;
            }
        }
        else if (this.client.availableFarmhands is not null)
        {
            this.TryActivateExpectedFarmhand();
            if (this.finished)
                return true;
        }

        if (DateTimeOffset.UtcNow >= this.deadline)
            return this.Fail(this.activationRequested ? "native_client_timeout" : "available_farmhands_timeout");
        return false;
    }

    internal void Cancel(string reasonCode)
    {
        if (this.finished)
            return;
        this.Fail(reasonCode);
    }

    internal void Disconnect()
    {
        if (this.client is not null)
        {
            this.client.disconnect();
            if (ReferenceEquals(Game1.client, this.client))
            {
                Game1.client = null;
                Game1.multiplayerMode = 0;
            }
        }
        this.finished = true;
    }

    private void TryActivateExpectedFarmhand()
    {
        List<Farmer> available = this.client!.availableFarmhands!;
        List<Farmer> matches = available.Where(farmer => farmer.UniqueMultiplayerID == this.ManifestFarmhandId).ToList();
        if (matches.Count != 1)
        {
            this.Fail(matches.Count == 0 ? "target_farmhand_missing" : "target_farmhand_ambiguous");
            return;
        }
        Farmer selected = matches[0];
        // The Host initializes the profile before it issues a manifest (`HostFarmhandProvisioner.PrepareTargetFarmhand`),
        // and the Farmer the server publishes IS that initialized instance, so a Farmhand arriving here uncustomized
        // names a Host-authority inconsistency. This client cannot attempt the initialization itself: the profile lives in
        // the Host's save, and activating an uncustomized copy would open the native CharacterCustomization screen.
        if (!selected.isCustomized.Value)
        {
            this.Fail("target_farmhand_not_initialized");
            return;
        }

        // This is the target-version native FarmhandSlot identity handoff. The
        // formal client never opens Farmhand/CharacterCustomization UI; the
        // receive gate above prevents Client.receiveAvailableFarmhands from
        // taking the first list entry implicitly.
        Game1.game1.loadForNewGame();
        if (!TrySetNativePlayer(selected))
        {
            this.Fail("native_player_setter_unavailable");
            return;
        }
        this.client.availableFarmhands = null;
        this.client.sendPlayerIntroduction();
        this.activationRequested = true;
        this.result = new("activating", "exact_farmhand_selected", this.ManifestFarmhandId);
    }

    private bool ScopeMatchesWorld() => Game1.uniqueIDForThisGame.ToString(CultureInfo.InvariantCulture) == this.manifest.SaveId
        && Game1.MasterPlayer.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture) == this.manifest.WorldId
        && Game1.player?.UniqueMultiplayerID == this.ManifestFarmhandId;

    private long ManifestFarmhandId => long.Parse(this.manifest.FarmhandId, CultureInfo.InvariantCulture);

    private static string MapConnectionFailure(string message) => message.Contains("protocol", StringComparison.OrdinalIgnoreCase)
        ? "protocol_mismatch"
        : "native_server_rejected";

    private bool TrySetNativePlayer(Farmer selected)
    {
        try
        {
            PropertyInfo? property = HarmonyEngineTargetCatalog.ResolveProperty(HarmonyEngineTargetCatalog.Game1PlayerProperty);
            MethodInfo? setter = property?.GetSetMethod(nonPublic: true);
            if (setter is null)
                return false;
            setter.Invoke(null, new object[] { selected });
            return Game1.player?.UniqueMultiplayerID == selected.UniqueMultiplayerID;
        }
        catch (Exception exception)
        {
            this.monitor.Log($"GameBuddy could not activate the native Farmhand through the target-version adapter: {exception.GetType().Name}.", LogLevel.Error);
            return false;
        }
    }

    private bool TryLoadManifest()
    {
        FarmhandJoinManifest? loadedManifest;
        try
        {
            if (!File.Exists(this.config.ManifestPath))
                return this.StillWaiting("absent", $"path={this.config.ManifestPath}");
            loadedManifest = JsonSerializer.Deserialize<FarmhandJoinManifest>(File.ReadAllText(this.config.ManifestPath), FarmhandProvisioningProtocol.JsonOptions);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException)
        {
            // Host writes the manifest on the game thread. A partially observed
            // file is retried within the provisioning deadline and never used.
            return this.StillWaiting("unreadable", $"raised={exception.GetType().Name};path={this.config.ManifestPath}");
        }

        if (loadedManifest is null)
            return this.StillWaiting("unparsed", $"path={this.config.ManifestPath}");

        VersionGuard guard;
        try
        {
            guard = ValidateManifest(this.config, loadedManifest);
        }
        catch (Exception exception)
        {
            this.monitor.Log($"GameBuddy FarmhandProvisioner failed closed: manifest validation raised {exception.GetType().Name}.", LogLevel.Error);
            this.Fail("manifest_invalid");
            return true;
        }
        if (!guard.IsCompatible)
        {
            // AN EXPIRED HEARTBEAT IS NOT A DISAGREEMENT. The session advertisement is republished every few seconds
            // (`HostFarmhandProvisioner.cs:320` answers `now + 3_000`), so a reader that arrives between beats sees an expired file and
            // the next tick finds a fresh one. Failing here failed a healthy world closed twice - MEASURED 2026-12-08, with the
            // advertisement 5.1 s past its beat. The provisioning deadline still bounds how long this can wait.
            if (guard.ReasonCode.StartsWith("session_advertisement_not_current", StringComparison.Ordinal))
                return false;
            this.Fail(guard.ReasonCode);
            return true;
        }

        this.manifest = loadedManifest;
        this.versionGuard = guard;
        this.waitingForManifest = false;
        this.monitor.Log("GameBuddy FarmhandProvisioner accepted a signed, version-matched manifest; native LAN connection is starting.", LogLevel.Info);
        // The target game's native join path always gives a new client to the
        // current Multiplayer implementation before it connects. At runtime
        // SMAPI overrides that implementation to install its client hooks,
        // including the context exchange that makes the remote Farmhand a
        // ModMessage-capable peer. A direct LidgrenClient.connect() bypasses
        // those hooks and is therefore unsafe even when native joining works.
        if (!TryCreateInitializedNativeClient(loadedManifest.Endpoint, out LidgrenClient? initializedClient))
        {
            this.Fail("native_client_initialization_failed");
            return true;
        }
        this.client = initializedClient;
        this.WriteStatus("joining");
        initializedClient.connect();
        return true;
    }

    /// <summary>
    /// Still waiting, and it says why ONCE. A timeout that cannot name the reason it never loaded is the shape that cost eight
    /// rounds today: every wait returned the same false and only the budget could speak.
    /// </summary>
    private bool StillWaiting(string reason, string detail)
    {
        if (this.manifestWaitReported != reason)
        {
            this.manifestWaitReported = reason;
            this.monitor.Log($"GameBuddy FarmhandProvisioner is still waiting for a join manifest: {reason}; {detail}.", LogLevel.Info);
        }

        return false;
    }

    private bool Fail(string reasonCode)
    {
        this.result = new("failed", reasonCode);
        this.finished = true;
        this.WriteStatus("failed", reasonCode);
        this.client?.disconnect();
        if (this.client is not null && ReferenceEquals(Game1.client, this.client))
        {
            Game1.client = null;
            Game1.multiplayerMode = 0;
        }
        this.monitor.Log($"GameBuddy FarmhandProvisioner failed closed: {reasonCode}.", LogLevel.Warn);
        return true;
    }

    private void WriteStatus(string stage, string? reasonCode = null)
    {
        if (this.statusStage == stage && this.statusReason == reasonCode)
            return;
        this.statusStage = stage;
        this.statusReason = reasonCode;
        try
        {
            string? directory = Path.GetDirectoryName(this.config.ManifestPath);
            if (string.IsNullOrEmpty(directory) || !Directory.Exists(directory))
                return;
            string path = Path.Combine(directory, "stardew-ai-client-status.json");
            string temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            string payload = JsonSerializer.Serialize(new
            {
                stage,
                reasonCode = reasonCode ?? string.Empty,
                updatedAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            });
            File.WriteAllText(temporary, payload + "\n");
            File.Move(temporary, path, overwrite: true);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or NotSupportedException or ArgumentException)
        {
            this.monitor.Log($"GameBuddy FarmhandProvisioner status write skipped: {exception.GetType().Name}.", LogLevel.Trace);
        }
    }

    private static VersionGuard ValidateManifest(FarmhandProvisionerConfig config, FarmhandJoinManifest manifest)
    {
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (manifest.SchemaVersion != FarmhandProvisioningProtocol.Version || manifest.IntegrationId != FarmhandProvisioningProtocol.IntegrationId)
            return new(false, "protocol_mismatch");
        if (!FarmhandProvisioningProtocol.HasValidSignature(manifest, manifest.Signature, config.SessionToken))
            return new(false, "manifest_authentication_failed");
        if (manifest.ExpiresAtUnixMs <= now || manifest.IssuedAtUnixMs > now + 30_000 || manifest.ExpiresAtUnixMs <= manifest.IssuedAtUnixMs)
        {
            // NAMED, FOR THE SAME REASON THE ADVERTISEMENT IS: three clauses answer one code, and a manifest is the only thing
            // that can make a healthy client fail closed. MEASURED 2026-12-08: a run answered `manifest_expired` with nothing
            // else to read, and the three possibilities (stale, issued in the future by a skewed clock, or a zero lifetime)
            // are indistinguishable from the code alone.
            string facts = manifest.ExpiresAtUnixMs <= manifest.IssuedAtUnixMs
                ? $"expires_not_after_issued:issued={manifest.IssuedAtUnixMs};expires={manifest.ExpiresAtUnixMs}"
                : manifest.IssuedAtUnixMs > now + 30_000
                    ? $"issued_in_the_future:issued={manifest.IssuedAtUnixMs};now={now}"
                    : $"stale:age_ms={(now - manifest.ExpiresAtUnixMs).ToString(System.Globalization.CultureInfo.InvariantCulture)}";
            return new(false, $"manifest_expired:{facts}");
        }
        if (!FarmhandProvisioningProtocol.IsValidOpaque(manifest.RequestId) || !FarmhandProvisioningProtocol.IsValidOpaque(manifest.CompanionId) || !FarmhandProvisioningProtocol.TryParseNativeId(manifest.FarmhandId, out _))
            return new(false, "manifest_identity_mismatch");
        if (!FarmhandProvisioningProtocol.IsValidEndpoint(manifest.Endpoint) || !FarmhandProvisioningProtocol.IsValidOpaque(manifest.SaveId) || !FarmhandProvisioningProtocol.IsValidOpaque(manifest.WorldId) || !FarmhandProvisioningProtocol.IsValidOpaque(manifest.CabinId) || !FarmhandProvisioningProtocol.IsValidOpaque(manifest.SessionNonce))
            return new(false, "manifest_scope_invalid");
        if (manifest.IntegrationVersion != config.IntegrationVersion)
            return new(false, "integration_version_mismatch");
        if (!Path.GetFileName(config.ManifestPath).Equals(FarmhandProvisioningProtocol.ManifestFileName, StringComparison.Ordinal))
            return new(false, "manifest_path_invalid");
        if (manifest.GameVersion != Game1.version || manifest.GameBuildNumber != Game1.versionBuildNumber || manifest.SmapiVersion != Constants.ApiVersion.ToString() || manifest.MultiplayerProtocol != Multiplayer.protocolVersion)
            return new(false, "protocol_mismatch");

        string advertisementPath = Path.Combine(Path.GetDirectoryName(config.ManifestPath)!, FarmhandProvisioningProtocol.AdvertisementFileName);
        FarmhandSessionAdvertisement? advertisement;
        try
        {
            advertisement = JsonSerializer.Deserialize<FarmhandSessionAdvertisement>(File.ReadAllText(advertisementPath), FarmhandProvisioningProtocol.JsonOptions);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException)
        {
            return new(false, "session_advertisement_unavailable");
        }
            // AN EXPIRED ADVERTISEMENT IS NOT A MANIFEST PROBLEM. The advertisement is a 3-second heartbeat
            // (`HostFarmhandProvisioner.cs:320`) republished on the host's own tick (`:151`, every second) - and that tick stops while the
            // host is inside the native SaveGameMenu it opens to persist a binding, which is exactly the window the client waits in.
            // MEASURED 2026-12-08: with the binding already saved, every tick answered `not_current` and the wait ended in
            // `manifest_timeout` against a host that had signed and published everything. The clauses that ACTUALLY protect against a
            // withdrawn or foreign host are still here and still blocking: State must be "ready", the signature must verify, and nonce,
            // save id, world id, versions and endpoint must all agree with this manifest.
            if (AdvertisementMismatch(advertisement, config, manifest) is { } advertisementRefusal)
                return new(false, advertisementRefusal);
        FarmhandCabinFact[] cabinMatches = advertisement!.Cabins!
            .Where(cabin => cabin.CabinId == manifest.CabinId)
            .ToArray();
        if (cabinMatches.Length != 1
            || cabinMatches[0].OwnerFarmhandId != manifest.FarmhandId
            || (cabinMatches[0].BoundCompanionId.Length > 0 && cabinMatches[0].BoundCompanionId != manifest.CompanionId))
            return new(false, "session_cabin_binding_mismatch");
        return new(true, "accepted");
    }

    /// <summary>
    /// Null when the advertisement agrees with this manifest, otherwise the refusal that names every fact that did not.
    /// Every clause here is an agreement between two signed artefacts; an expired heartbeat is deliberately not one of them.
    /// </summary>
    private static string? AdvertisementMismatch(FarmhandSessionAdvertisement? advertisement, FarmhandProvisionerConfig config, FarmhandJoinManifest manifest)
    {
        if (advertisement is null)
            return "session_advertisement_mismatch:advertisement_unreadable";

        List<string> mismatched = new();
        if (advertisement.Cabins is null) mismatched.Add("cabins");
        if (advertisement.SchemaVersion != FarmhandProvisioningProtocol.Version) mismatched.Add("schema_version");
        if (advertisement.IntegrationId != FarmhandProvisioningProtocol.IntegrationId) mismatched.Add("integration_id");
        if (advertisement.State != "ready") mismatched.Add("state");
        if (!FarmhandProvisioningProtocol.HasValidSignature(advertisement, advertisement.Signature, config.SessionToken)) mismatched.Add("signature");
        if (advertisement.IntegrationVersion != manifest.IntegrationVersion) mismatched.Add("integration_version");
        if (advertisement.Endpoint != manifest.Endpoint) mismatched.Add("endpoint");
        if (advertisement.Nonce != manifest.SessionNonce) mismatched.Add("nonce");
        if (advertisement.SaveId != manifest.SaveId) mismatched.Add("save_id");
        if (advertisement.WorldId != manifest.WorldId) mismatched.Add("world_id");
        if (advertisement.GameVersion != manifest.GameVersion) mismatched.Add("game_version");
        if (advertisement.GameBuildNumber != manifest.GameBuildNumber) mismatched.Add("game_build_number");
        if (advertisement.SmapiVersion != manifest.SmapiVersion) mismatched.Add("smapi_version");
        if (advertisement.MultiplayerProtocol != manifest.MultiplayerProtocol) mismatched.Add("multiplayer_protocol");
        return mismatched.Count == 0 ? null : $"session_advertisement_mismatch:{string.Join(",", mismatched)}";
    }

    /// <summary>
    /// Constructs a native client through the current target-version multiplayer
    /// seam. Game1.multiplayer is private in the game API, so reflect only the
    /// exact static Multiplayer field and never fall back to direct connection.
    /// </summary>
    internal static bool TryCreateInitializedNativeClient(string endpoint, out LidgrenClient client)
    {
        client = null!;
        FieldInfo? field = HarmonyEngineTargetCatalog.ResolveField(HarmonyEngineTargetCatalog.Game1MultiplayerField);
        if (field is null || !field.IsStatic || field.FieldType != typeof(Multiplayer) || field.GetValue(null) is not Multiplayer multiplayer)
            return false;
        return TryInitializeNativeClient(multiplayer, endpoint, out client);
    }

    /// <summary>Pure injection seam for target-version initialization characterization.</summary>
    internal static bool TryInitializeNativeClient(Multiplayer multiplayer, string endpoint, out LidgrenClient client)
    {
        client = null!;
        if (multiplayer is null || string.IsNullOrWhiteSpace(endpoint))
            return false;
        try
        {
            if (multiplayer.InitClient(new LidgrenClient(endpoint)) is not LidgrenClient initializedClient)
                return false;
            client = initializedClient;
            return true;
        }
        catch
        {
            return false;
        }
    }

    private sealed record VersionGuard(bool IsCompatible, string ReasonCode);

}
