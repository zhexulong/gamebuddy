using StardewModdingAPI;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// Session material issued by the local Host service after an authenticated
/// in-game invitation and player confirmation. It is a runtime argument only;
/// it is never read from config.json or written to the player's profile.
/// </summary>
internal sealed record PlayerLaunchedHostingMaterial
{
    public string SessionDirectory { get; init; } = string.Empty;
    public string SessionToken { get; init; } = string.Empty;
    public string IntegrationVersion { get; init; } = "0.1.0";
    public string FarmhandName { get; init; } = "GameBuddy";
    public string FavoriteThing { get; init; } = "GameBuddy";
    public int ManifestLifetimeSeconds { get; init; } = 120;
    public string CompanionId { get; init; } = string.Empty;
    public string LaunchGeneration { get; init; } = string.Empty;
}

public sealed partial class ModEntry
{
    private bool playerLaunchedHostingArmed;

    /// <summary>
    /// Arms the native LAN host and Cabin provisioning for a player-launched
    /// world. This is the target player-launched write path: it validates the
    /// live world and session material before touching any engine option, and
    /// leaves the profile unchanged when it refuses.
    /// </summary>
    internal bool TryArmPlayerLaunchedHosting(PlayerLaunchedHostingMaterial? material, out string reasonCode)
    {
        reasonCode = "invalid_session_material";
        if (material is null)
            return false;
        if (this.playerLaunchedHostingArmed || this.hostFarmhandProvisioner is not null || this.companionSessionHosting is not null)
        {
            reasonCode = "already_armed";
            return false;
        }
        if (this.config.HostFarmhandProvisioning?.Enable == true || this.config.FarmhandProvisioner?.Enable == true)
        {
            reasonCode = "legacy_role_profile";
            return false;
        }
        if (!Context.IsWorldReady || !Game1.hasLoadedGame || Game1.player is null || Game1.MasterPlayer is null || Game1.locations is null)
        {
            reasonCode = "world_not_ready";
            return false;
        }
        if (!Game1.IsMasterGame || Game1.multiplayerMode != 0 || Game1.server is not null)
        {
            reasonCode = "not_singleplayer_host";
            return false;
        }
        if (Game1.eventUp || Game1.isFestival() || Game1.CurrentEvent is not null)
        {
            reasonCode = "event_in_progress";
            return false;
        }
        if (Game1.game1?.IsSaving == true)
        {
            reasonCode = "save_in_progress";
            return false;
        }
        if (!BridgeProtocol.IsOpaqueId(material.CompanionId) || !BridgeProtocol.IsOpaqueId(material.LaunchGeneration))
            return false;

        HostFarmhandProvisioningConfig hostConfig = new()
        {
            Enable = true,
            SessionDirectory = material.SessionDirectory,
            SessionToken = material.SessionToken,
            IntegrationVersion = material.IntegrationVersion,
            FarmhandName = material.FarmhandName,
            FavoriteThing = material.FavoriteThing,
            ManifestLifetimeSeconds = material.ManifestLifetimeSeconds,
            AuthorizedCompanionIds = new List<string> { material.CompanionId },
            TriggerNativeSaveAfterBinding = true,
        };
        hostConfig.LaunchGeneration = material.LaunchGeneration;
        if (!hostConfig.IsValid)
            return false;

        SleepAndAdvanceDayLifecycle? previousSleepLifecycle = this.sleepLifecycle;
        bool previousSleepLifecycleRejected = this.sleepLifecycleRejected;
        if (!this.TryArmSleepLifecycle())
        {
            reasonCode = "sleep_lifecycle_unavailable";
            return false;
        }
        HostFarmhandProvisioner? provisioner = HostFarmhandProvisioner.TryStart(this.Helper, this.Monitor, hostConfig);
        if (provisioner is null)
        {
            this.sleepLifecycle = previousSleepLifecycle;
            this.sleepLifecycleRejected = previousSleepLifecycleRejected;
            reasonCode = "provisioner_unavailable";
            return false;
        }
        CompanionCabinOutcome cabin = this.EnsureCompanionCabin(provisioner);
        if (cabin is not (CompanionCabinOutcome.AlreadyUsable or CompanionCabinOutcome.UnlockedUnclaimedCabin or CompanionCabinOutcome.BuiltCabin))
        {
            provisioner.OnReturnedToTitle();
            this.sleepLifecycle = previousSleepLifecycle;
            this.sleepLifecycleRejected = previousSleepLifecycleRejected;
            reasonCode = cabin switch
            {
                CompanionCabinOutcome.NoCabinPadAvailable => "cabin_no_pad_available",
                CompanionCabinOutcome.PlacementRefused => "cabin_placement_refused",
                CompanionCabinOutcome.Failed => "cabin_provisioning_failed",
                CompanionCabinOutcome.WorldNotReady => "world_not_ready",
                CompanionCabinOutcome.AlreadyUsable or CompanionCabinOutcome.UnlockedUnclaimedCabin or CompanionCabinOutcome.BuiltCabin => "cabin_unavailable",
            };
            return false;
        }

        this.hostRoleConfigured = true;
        this.hostFarmhandProvisioner = provisioner;
        this.companionSessionHosting = new CompanionSessionHosting(this.Monitor);
        this.playerLaunchedHostingArmed = true;
        this.InstallNativeChatIngress(hostConfig);
        reasonCode = "armed";
        this.Monitor.Log("GameBuddy armed player-launched companion hosting after authenticated in-game confirmation.", LogLevel.Info);
        return true;
    }

    /// <summary>
    /// Ends a player-launched companion session without returning to the title
    /// screen. The engine server is stopped before the player's options are
    /// restored; no old session material is reused by the next activation.
    /// </summary>
    internal bool DisarmPlayerLaunchedHosting(out string reasonCode)
    {
        if (!this.playerLaunchedHostingArmed)
        {
            reasonCode = "not_armed";
            return false;
        }
        this.companionSessionHosting?.StopHosting();
        this.companionSessionHosting = null;
        this.hostFarmhandProvisioner?.OnReturnedToTitle();
        this.hostFarmhandProvisioner = null;
        this.hostRoleConfigured = false;
        this.playerLaunchedHostingArmed = false;
        reasonCode = "disarmed";
        this.Monitor.Log("GameBuddy ended player-launched companion hosting and restored the player's single-player engine options.", LogLevel.Info);
        return true;
    }

    private void ResetPlayerLaunchedHostingOnReturnedToTitle()
    {
        if (!this.playerLaunchedHostingArmed)
        {
            this.OnPlayerLaunchedHostingReset();
            return;
        }
        this.companionSessionHosting?.StopHosting();
        this.companionSessionHosting = null;
        this.hostFarmhandProvisioner?.OnReturnedToTitle();
        this.hostFarmhandProvisioner = null;
        this.hostRoleConfigured = false;
        this.playerLaunchedHostingArmed = false;
        this.OnPlayerLaunchedHostingReset();
    }
}
