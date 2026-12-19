using System.Globalization;
using System.Text;
using System.Text.Json;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.Locations;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

/// <summary>
/// Env-gated diagnostic probe for the player-launched Stardew experiment. It is not a product
/// configuration field and is unreachable from config.json; the environment variables are a
/// test harness contract only. It exists to falsify/confirm P0 (no side effects without an
/// invite) and P1 (runtime arm after a normal save load can host the native LAN server and
/// provision a Cabin) without touching the launcher-owned Player Host path.
/// </summary>
public sealed partial class ModEntry
{
    private const string PlayerLaunchProbeEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE";
    private const string PlayerLaunchProbeSaveEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_SAVE";
    private const string PlayerLaunchProbeEvidenceEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_EVIDENCE";
    private const string PlayerLaunchProbeSessionDirEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_SESSION_DIR";
    private const string PlayerLaunchProbeTokenEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_TOKEN";
    private const string PlayerLaunchProbeCompanionEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_COMPANION";
    private const string PlayerLaunchProbeDelayEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_DELAY_MS";
    private const string PlayerLaunchProbeAfterArmDelayEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_AFTER_ARM_DELAY_MS";
    private const string PlayerLaunchProbeEndAfterMsEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_END_AFTER_MS";
    private const string PlayerLaunchProbeJoinTimeoutEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_JOIN_TIMEOUT_MS";
    private const string PlayerLaunchProbeDiscoveryEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_DISCOVERY";
    private const string PlayerLaunchProbeServiceHoldEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_SERVICE_HOLD_MS";
    private const string PlayerLaunchProbeOpenMenuEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_OPEN_MENU";
    private const string PlayerLaunchProbeAutoSleepEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_AUTO_SLEEP";
    private const string PlayerLaunchProbeInviteHoldEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_INVITE_HOLD_MS";
    private const string PlayerLaunchProbeStopAfterEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_STOP_AFTER_MS";
    private const string PlayerLaunchProbeDisarmAfterEnv = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_DISARM_AFTER_MS";

    private string? playerLaunchProbeMode;
    private string? playerLaunchProbeSave;
    private string? playerLaunchProbeEvidence;
    private string? playerLaunchProbeSessionDir;
    private string? playerLaunchProbeToken;
    private string? playerLaunchProbeCompanionId;
    private string? playerLaunchProbeDiscovery;
    private long playerLaunchProbeServiceHoldMs = 20_000;
    private bool playerLaunchProbeServiceStarted;
    private bool playerLaunchProbeServiceEnding;
    private bool playerLaunchProbeOpenMenu;
    private bool playerLaunchProbeAutoSleep;
    private bool playerLaunchProbeSleepRequested;
    private int playerLaunchProbeSleepStartDay;
    private long playerLaunchProbeSleepRequestedAtMs;
    private bool playerLaunchProbeMenuShown;
    private string? playerLaunchProbeServiceSessionId;
    private long playerLaunchProbeDelayMs = 6_000;
    private long playerLaunchProbeAfterArmDelayMs = 8_000;
    private long playerLaunchProbeEndAfterMs;
    private long playerLaunchProbeJoinTimeoutMs = 60_000;
    private long playerLaunchProbeStartedAtMs;
    private long playerLaunchProbeWorldReadyAtMs;
    private long playerLaunchProbeArmedAtMs;
    private long playerLaunchProbeEndedAtMs;
    private bool playerLaunchProbeLoadRequested;
    private bool playerLaunchProbeArmed;
    private bool playerLaunchProbeServerDetected;
    private bool playerLaunchProbeEnded;
    private bool playerLaunchProbePeerSeen;
    private long playerLaunchProbePeerSeenAtMs;
    private bool playerLaunchProbeDone;
    private bool playerLaunchProbeArmDoneWritten;
    private long playerLaunchProbeDisarmAfterMs;
    private long playerLaunchProbeInviteHoldMs = 20_000;
    private long playerLaunchProbeStopAfterMs;
    private bool playerLaunchProbeStopInvoked;
    private int playerLaunchProbeInviteStage;
    private long playerLaunchProbeInviteStageAtMs;
    private string? playerLaunchProbeInviteSessionId;

    private void InitPlayerLaunchProbe()
    {
        string? mode = Environment.GetEnvironmentVariable(PlayerLaunchProbeEnv);
        if (string.IsNullOrWhiteSpace(mode))
            return;
        this.playerLaunchProbeMode = mode.Trim().ToLowerInvariant();
        this.playerLaunchProbeSave = NonEmpty(Environment.GetEnvironmentVariable(PlayerLaunchProbeSaveEnv));
        this.playerLaunchProbeEvidence = NonEmpty(Environment.GetEnvironmentVariable(PlayerLaunchProbeEvidenceEnv));
        this.playerLaunchProbeSessionDir = NonEmpty(Environment.GetEnvironmentVariable(PlayerLaunchProbeSessionDirEnv));
        this.playerLaunchProbeToken = NonEmpty(Environment.GetEnvironmentVariable(PlayerLaunchProbeTokenEnv));
        this.playerLaunchProbeCompanionId = NonEmpty(Environment.GetEnvironmentVariable(PlayerLaunchProbeCompanionEnv)) ?? "player-launch-probe-companion";
        this.playerLaunchProbeDelayMs = PositiveLong(Environment.GetEnvironmentVariable(PlayerLaunchProbeDelayEnv), 6_000);
        this.playerLaunchProbeAfterArmDelayMs = PositiveLong(Environment.GetEnvironmentVariable(PlayerLaunchProbeAfterArmDelayEnv), 8_000);
        this.playerLaunchProbeEndAfterMs = PositiveLong(Environment.GetEnvironmentVariable(PlayerLaunchProbeEndAfterMsEnv), 0);
        this.playerLaunchProbeJoinTimeoutMs = PositiveLong(Environment.GetEnvironmentVariable(PlayerLaunchProbeJoinTimeoutEnv), 60_000);
        this.playerLaunchProbeDiscovery = NonEmpty(Environment.GetEnvironmentVariable(PlayerLaunchProbeDiscoveryEnv));
        this.playerLaunchProbeServiceHoldMs = PositiveLong(Environment.GetEnvironmentVariable(PlayerLaunchProbeServiceHoldEnv), 20_000);
        this.playerLaunchProbeInviteHoldMs = PositiveLong(Environment.GetEnvironmentVariable(PlayerLaunchProbeInviteHoldEnv), 20_000);
        this.playerLaunchProbeStopAfterMs = PositiveLong(Environment.GetEnvironmentVariable(PlayerLaunchProbeStopAfterEnv), 0);
        this.playerLaunchProbeDisarmAfterMs = PositiveLong(Environment.GetEnvironmentVariable(PlayerLaunchProbeDisarmAfterEnv), 0);
        this.playerLaunchProbeOpenMenu = Environment.GetEnvironmentVariable(PlayerLaunchProbeOpenMenuEnv) == "1";
        this.playerLaunchProbeAutoSleep = Environment.GetEnvironmentVariable(PlayerLaunchProbeAutoSleepEnv) == "1";
        this.playerLaunchProbeStartedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (this.playerLaunchProbeSave is null || this.playerLaunchProbeEvidence is null)
        {
            this.Monitor.Log("GameBuddy player-launch probe disabled: save/evidence path is missing.", LogLevel.Error);
            this.playerLaunchProbeMode = null;
            return;
        }
        this.Monitor.Log($"GameBuddy player-launch probe active: mode={this.playerLaunchProbeMode}; save={this.playerLaunchProbeSave}.", LogLevel.Info);
    }

    private static string? NonEmpty(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static long PositiveLong(string? value, long fallback) =>
        long.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out long parsed) && parsed > 0 ? parsed : fallback;

    private void PlayerLaunchProbeTick()
    {
        if (this.playerLaunchProbeMode is null || this.playerLaunchProbeDone)
            return;
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (!Context.IsWorldReady)
        {
            if (!this.playerLaunchProbeLoadRequested && Game1.activeClickableMenu is TitleMenu)
            {
                try
                {
                    this.playerLaunchProbeLoadRequested = true;
                    SaveGame.Load(this.playerLaunchProbeSave!);
                    Game1.exitActiveMenu();
                    this.Monitor.Log($"GameBuddy player-launch probe requested native SaveGame.Load('{this.playerLaunchProbeSave}').", LogLevel.Info);
                    this.PlayerLaunchProbeWrite(new { stage = "load_requested", atUnixMs = now, save = this.playerLaunchProbeSave });
                }
                catch (Exception exception)
                {
                    this.playerLaunchProbeDone = true;
                    this.Monitor.Log($"GameBuddy player-launch probe SaveGame.Load failed: {exception.GetType().Name}/{exception.Message}.", LogLevel.Error);
                    this.PlayerLaunchProbeWrite(new { stage = "load_failed", atUnixMs = now, error = exception.GetType().Name });
                }
            }
            else if (now - this.playerLaunchProbeStartedAtMs > 120_000)
            {
                this.playerLaunchProbeDone = true;
                this.Monitor.Log("GameBuddy player-launch probe timed out waiting for the title menu.", LogLevel.Error);
                this.PlayerLaunchProbeWrite(new { stage = "title_timeout", atUnixMs = now });
            }
            return;
        }
        if (!this.playerLaunchProbeLoadRequested)
        {
            this.playerLaunchProbeLoadRequested = true;
            this.Monitor.Log("GameBuddy player-launch probe observed a world loaded without its title request.", LogLevel.Warn);
        }
        if (this.playerLaunchProbeWorldReadyAtMs == 0)
        {
            this.playerLaunchProbeWorldReadyAtMs = now;
            this.PlayerLaunchProbeSnapshot("world_ready");
        }
        if (this.playerLaunchProbeMode == "observe")
        {
            if (now - this.playerLaunchProbeWorldReadyAtMs < this.playerLaunchProbeDelayMs)
                return;
            this.PlayerLaunchProbeSnapshot("observe_done");
            this.playerLaunchProbeDone = true;
            return;
        }
        if (this.playerLaunchProbeMode != "arm" && this.playerLaunchProbeMode != "arm_end" && this.playerLaunchProbeMode != "join" && this.playerLaunchProbeMode != "service" && this.playerLaunchProbeMode != "invite" && this.playerLaunchProbeMode != "button")
        {
            this.playerLaunchProbeDone = true;
            this.Monitor.Log($"GameBuddy player-launch probe refused unknown mode '{this.playerLaunchProbeMode}'.", LogLevel.Error);
            return;
        }
        if (this.playerLaunchProbeMode == "invite" || this.playerLaunchProbeMode == "button")
        {
            if (now - this.playerLaunchProbeWorldReadyAtMs < this.playerLaunchProbeDelayMs)
                return;
            this.PlayerLaunchProbeInviteTick(now);
            return;
        }
        if (this.playerLaunchProbeMode == "service" && !this.playerLaunchProbeServiceStarted)
        {
            if (now - this.playerLaunchProbeWorldReadyAtMs < this.playerLaunchProbeDelayMs)
                return;
            this.PlayerLaunchProbeStartServiceSession(now);
            return;
        }
        if (this.playerLaunchProbeMode == "service" && !this.playerLaunchProbeArmed)
            return;
        if (!this.playerLaunchProbeArmed)
        {
            if (now - this.playerLaunchProbeWorldReadyAtMs < this.playerLaunchProbeDelayMs)
                return;
            if (!this.PlayerLaunchProbeArm())
            {
                this.playerLaunchProbeDone = true;
                return;
            }
            this.playerLaunchProbeArmed = true;
            this.playerLaunchProbeArmedAtMs = now;
            this.PlayerLaunchProbeSnapshot("armed");
        }
        if (!this.playerLaunchProbeServerDetected && Game1.server is not null)
        {
            this.playerLaunchProbeServerDetected = true;
            this.PlayerLaunchProbeSnapshot("server_detected");
        }
        if (this.playerLaunchProbeMode == "arm_end" && this.playerLaunchProbeServerDetected && !this.playerLaunchProbeEnded && this.playerLaunchProbeEndAfterMs > 0 && now - this.playerLaunchProbeArmedAtMs >= this.playerLaunchProbeEndAfterMs)
        {
            this.DisarmPlayerLaunchedHosting(out _);
            this.playerLaunchProbeEnded = true;
            this.playerLaunchProbeEndedAtMs = now;
            this.PlayerLaunchProbeSnapshot("session_end_called");
        }
        if (this.playerLaunchProbeEnded)
        {
            if (this.playerLaunchProbeAutoSleep)
            {
                if (!this.playerLaunchProbeSleepRequested)
                {
                    if (Game1.Date is null || Game1.player is null || Game1.currentLocation is null)
                        return;
                    this.playerLaunchProbeSleepRequested = true;
                    this.playerLaunchProbeSleepStartDay = Game1.Date.TotalDays;
                    this.playerLaunchProbeSleepRequestedAtMs = now;
                    this.PlayerLaunchProbeWrite(new
                    {
                        stage = "overnight_sleep_requested",
                        atUnixMs = now,
                        day = this.playerLaunchProbeSleepStartDay,
                        timeOfDay = Game1.timeOfDay,
                        multiplayerMode = Game1.multiplayerMode,
                        serverPresent = Game1.server is not null,
                    });
                    this.PlayerLaunchProbeSnapshot("overnight_sleep_requested");
                    Game1.currentLocation.answerDialogueAction("Sleep_Yes", new[] { "Sleep", "Sleep_Yes" });
                    return;
                }
                if (Game1.Date is not null && Game1.Date.TotalDays > this.playerLaunchProbeSleepStartDay)
                {
                    this.PlayerLaunchProbeWrite(new
                    {
                        stage = "overnight_done",
                        atUnixMs = now,
                        beforeDay = this.playerLaunchProbeSleepStartDay,
                        afterDay = Game1.Date.TotalDays,
                        timeOfDay = Game1.timeOfDay,
                        multiplayerMode = Game1.multiplayerMode,
                        serverPresent = Game1.server is not null,
                        otherFarmers = Game1.otherFarmers.Count,
                    });
                    this.PlayerLaunchProbeSnapshot("overnight_done");
                    this.playerLaunchProbeDone = true;
                    return;
                }
                if (now - this.playerLaunchProbeSleepRequestedAtMs > 45_000)
                {
                    this.PlayerLaunchProbeWrite(new
                    {
                        stage = "overnight_timeout",
                        atUnixMs = now,
                        day = Game1.Date?.TotalDays ?? -1,
                        timeOfDay = Game1.timeOfDay,
                        menu = Game1.activeClickableMenu?.GetType().Name ?? "none",
                    });
                    this.PlayerLaunchProbeSnapshot("overnight_timeout");
                    this.playerLaunchProbeDone = true;
                }
                return;
            }
            if (now - this.playerLaunchProbeEndedAtMs < 4_000)
                return;
            this.PlayerLaunchProbeSnapshot("end_done");
            this.playerLaunchProbeDone = true;
            return;
        }
        if (this.playerLaunchProbeMode == "join" || this.playerLaunchProbeMode == "service")
        {
            if (!this.playerLaunchProbePeerSeen && Game1.otherFarmers.Count > 0)
            {
                this.playerLaunchProbePeerSeen = true;
                this.playerLaunchProbePeerSeenAtMs = now;
                this.PlayerLaunchProbeSnapshot("peer_connected");
            }
            if (this.playerLaunchProbePeerSeen)
            {
                if (this.playerLaunchProbeMode == "join")
                {
                    if (now - this.playerLaunchProbePeerSeenAtMs < 5_000)
                        return;
                    this.PlayerLaunchProbeSnapshot("join_done");
                    this.playerLaunchProbeDone = true;
                    return;
                }
                if (this.playerLaunchProbeOpenMenu && !this.playerLaunchProbeMenuShown && now - this.playerLaunchProbePeerSeenAtMs >= 2_000)
                {
                    this.playerLaunchProbeMenuShown = true;
                    Game1.activeClickableMenu = new GameMenu();
                    this.PlayerLaunchProbeSnapshot("menu_open");
                }
                if (this.playerLaunchProbeStopAfterMs > 0 && !this.playerLaunchProbeStopInvoked && now - this.playerLaunchProbePeerSeenAtMs >= this.playerLaunchProbeStopAfterMs)
                {
                    this.playerLaunchProbeStopInvoked = true;
                    if (Game1.chatBox is ChatBox chatBox)
                    {
                        this.StopChatCommand(new[] { "stop" }, chatBox);
                        this.PlayerLaunchProbeWrite(new { stage = "native_stop_invoked", atUnixMs = now, kind = "host_chat_stop" });
                        this.PlayerLaunchProbeSnapshot("native_stop_invoked");
                    }
                    else
                    {
                        this.PlayerLaunchProbeWrite(new { stage = "native_stop_unavailable", atUnixMs = now });
                    }
                }
                if (now - this.playerLaunchProbePeerSeenAtMs < this.playerLaunchProbeServiceHoldMs)
                    return;
                if (!this.playerLaunchProbeServiceEnding)
                {
                    this.playerLaunchProbeServiceEnding = true;
                    this.PlayerLaunchProbeEndServiceSession();
                }
                if (this.playerLaunchProbeEnded)
                {
                    if (now - this.playerLaunchProbeEndedAtMs < 4_000)
                        return;
                    this.PlayerLaunchProbeSnapshot("service_done");
                    this.playerLaunchProbeDone = true;
                }
                return;
            }
            if (now - this.playerLaunchProbeArmedAtMs >= this.playerLaunchProbeJoinTimeoutMs)
            {
                this.PlayerLaunchProbeSnapshot("join_timeout");
                this.playerLaunchProbeDone = true;
            }
            return;
        }
        if (now - this.playerLaunchProbeArmedAtMs < this.playerLaunchProbeAfterArmDelayMs)
            return;
        if (!this.playerLaunchProbeArmDoneWritten)
        {
            this.playerLaunchProbeArmDoneWritten = true;
            this.PlayerLaunchProbeSnapshot("arm_done");
        }
        if (this.playerLaunchProbeDisarmAfterMs > 0 && now - this.playerLaunchProbeArmedAtMs < this.playerLaunchProbeAfterArmDelayMs + this.playerLaunchProbeDisarmAfterMs)
            return;
        if (this.playerLaunchProbeDisarmAfterMs > 0)
        {
            this.DisarmPlayerLaunchedHosting(out _);
            this.PlayerLaunchProbeSnapshot("cancel_disarm_done");
        }
        this.playerLaunchProbeDone = true;
    }

    private void PlayerLaunchProbeInviteTick(long now)
    {
        switch (this.playerLaunchProbeInviteStage)
        {
            case 0:
                this.playerLaunchProbeInviteStage = 1;
                this.playerLaunchProbeInviteStageAtMs = now;
                if (this.playerLaunchProbeMode == "button")
                {
                    Rectangle bounds = this.PlayerLaunchInviteButtonBounds();
                    bool activated = this.TryActivatePlayerLaunchInviteButtonAt(new Vector2(bounds.Center.X, bounds.Center.Y));
                    this.PlayerLaunchProbeWrite(new { stage = "invite_button_clicked", atUnixMs = now, activated, button = this.PlayerLaunchInviteButtonLabel(), bounds = new { bounds.X, bounds.Y, bounds.Width, bounds.Height } });
                    this.PlayerLaunchProbeSnapshot("invite_button_clicked");
                    if (!activated)
                        this.playerLaunchProbeDone = true;
                }
                else
                {
                    this.Helper.Input.Press(this.PlayerLaunchInviteButton);
                    this.PlayerLaunchProbeWrite(new { stage = "invite_key_pressed", atUnixMs = now, key = this.PlayerLaunchInviteButton.ToString(), button = this.PlayerLaunchInviteButtonLabel() });
                    this.PlayerLaunchProbeSnapshot("invite_key_pressed");
                }
                return;
            case 1:
                if (!this.playerLaunchInviteBusy && Game1.activeClickableMenu is DialogueBox { isQuestion: true })
                {
                    this.playerLaunchProbeInviteStage = 2;
                    this.playerLaunchProbeInviteStageAtMs = now;
                    this.PlayerLaunchProbeWrite(new { stage = "invite_question_shown", atUnixMs = now, button = this.PlayerLaunchInviteButtonLabel() });
                }
                return;
            case 2:
                if (!this.playerLaunchInviteBusy && now - this.playerLaunchProbeInviteStageAtMs >= 500)
                {
                    this.playerLaunchProbeInviteStage = 3;
                    this.playerLaunchProbeInviteStageAtMs = now;
                    this.PlayerLaunchProbeWrite(new { stage = "invite_confirm_answered", atUnixMs = now });
                    this.OnPlayerLaunchConfirmAnswer(Game1.player!, "yes");
                }
                return;
            case 3:
                if (this.playerLaunchInviteBusy)
                    return;
                if (this.playerLaunchActiveSessionId is not null && this.playerLaunchProbeInviteSessionId != this.playerLaunchActiveSessionId)
                {
                    this.playerLaunchProbeInviteSessionId = this.playerLaunchActiveSessionId;
                    this.playerLaunchProbeInviteStage = 4;
                    this.playerLaunchProbeInviteStageAtMs = now;
                    this.PlayerLaunchProbeWrite(new
                    {
                        stage = "invite_session_requested",
                        atUnixMs = now,
                        sessionId = this.playerLaunchActiveSessionId,
                        armed = this.playerLaunchedHostingArmed,
                        button = this.PlayerLaunchInviteButtonLabel(),
                    });
                }
                return;
            case 4:
                if (Game1.otherFarmers.Count > 0)
                {
                    this.playerLaunchProbeInviteStage = 5;
                    this.playerLaunchProbeInviteStageAtMs = now;
                    this.PlayerLaunchProbeWrite(new
                    {
                        stage = "invite_peer_connected",
                        atUnixMs = now,
                        sessionId = this.playerLaunchProbeInviteSessionId,
                        button = this.PlayerLaunchInviteButtonLabel(),
                        otherFarmers = Game1.otherFarmers.Count,
                        cabinsWithOwner = CountPlayerLaunchProbeOwnedCabins(),
                    });
                    this.PlayerLaunchProbeSnapshot("invite_peer_connected");
                }
                return;
            case 5:
                if (now - this.playerLaunchProbeInviteStageAtMs < this.playerLaunchProbeInviteHoldMs)
                    return;
                this.playerLaunchProbeInviteStage = 6;
                this.playerLaunchProbeInviteStageAtMs = now;
                this.PlayerLaunchProbeWrite(new { stage = "disarm_question_requested", atUnixMs = now, button = this.PlayerLaunchInviteButtonLabel() });
                this.ShowPlayerLaunchDisarmQuestion();
                return;
            case 6:
                if (Game1.activeClickableMenu is not DialogueBox { isQuestion: true })
                    return;
                this.playerLaunchProbeInviteStage = 7;
                this.playerLaunchProbeInviteStageAtMs = now;
                this.PlayerLaunchProbeWrite(new { stage = "disarm_question_shown", atUnixMs = now });
                return;
            case 7:
                if (now - this.playerLaunchProbeInviteStageAtMs < 500)
                    return;
                this.playerLaunchProbeInviteStage = 8;
                this.playerLaunchProbeInviteStageAtMs = now;
                this.PlayerLaunchProbeWrite(new { stage = "disarm_confirm_answered", atUnixMs = now });
                this.OnPlayerLaunchDisarmAnswer("yes");
                return;
            case 8:
                if (this.playerLaunchedHostingArmed || Game1.otherFarmers.Count > 0 || Game1.server is not null)
                    return;
                if (now - this.playerLaunchProbeInviteStageAtMs < 1_000)
                    return;
                this.playerLaunchProbeInviteStage = 9;
                this.PlayerLaunchProbeWrite(new
                {
                    stage = "end_done",
                    atUnixMs = now,
                    sessionId = this.playerLaunchProbeInviteSessionId,
                    armed = this.playerLaunchedHostingArmed,
                    activeSession = this.playerLaunchActiveSessionId,
                    button = this.PlayerLaunchInviteButtonLabel(),
                });
                this.PlayerLaunchProbeSnapshot("end_done");
                this.playerLaunchProbeDone = true;
                return;
        }
    }

    private static int CountPlayerLaunchProbeOwnedCabins()
    {
        int owned = 0;
        Farm? farm = Game1.getFarm();
        if (farm is null)
            return 0;
        foreach (Building building in farm.buildings)
        {
            if (building?.GetIndoors() is Cabin { owner: not null })
                owned++;
        }
        return owned;
    }

    private bool PlayerLaunchProbeArm()
    {
        if (this.playerLaunchProbeSessionDir is null || this.playerLaunchProbeToken is null)
        {
            this.Monitor.Log("GameBuddy player-launch probe cannot arm: session directory/token were not supplied.", LogLevel.Error);
            return false;
        }
        PlayerLaunchedHostingMaterial material = new()
        {
            SessionDirectory = this.playerLaunchProbeSessionDir,
            SessionToken = this.playerLaunchProbeToken!,
            IntegrationVersion = "0.1.0",
            FarmhandName = "Probe",
            ManifestLifetimeSeconds = 120,
            CompanionId = this.playerLaunchProbeCompanionId!,
            LaunchGeneration = "player-launch-probe",
        };
        return this.PlayerLaunchProbeArmMaterial(material);
    }

    private bool PlayerLaunchProbeArmMaterial(PlayerLaunchedHostingMaterial material)
    {
        if (!this.TryArmPlayerLaunchedHosting(material, out string reasonCode))
        {
            this.Monitor.Log($"GameBuddy player-launch probe refused runtime arm: {reasonCode}.", LogLevel.Error);
            return false;
        }
        return true;
    }

    private void PlayerLaunchProbeStartServiceSession(long now)
    {
        this.playerLaunchProbeServiceStarted = true;
        if (this.playerLaunchProbeDiscovery is null)
        {
            this.playerLaunchProbeDone = true;
            this.Monitor.Log("GameBuddy player-launch probe service mode requires a discovery path.", LogLevel.Error);
            this.PlayerLaunchProbeSnapshot("service_failed");
            return;
        }
        string saveId = Game1.uniqueIDForThisGame.ToString(CultureInfo.InvariantCulture);
        string worldId = Game1.MasterPlayer.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture);
        string playerId = Game1.player.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture);
        string modVersion = this.ModManifest.Version.ToString();
        string discoveryPath = this.playerLaunchProbeDiscovery;
        PlayerLaunchServiceClient client = new();
        _ = Task.Run(async () =>
        {
            PlayerLaunchRequestResult result;
            try
            {
                using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(20));
                PlayerLaunchProbeResult probe = await client.ProbeAsync(modVersion, timeout.Token, discoveryPath).ConfigureAwait(false);
                if (probe.State != PlayerLaunchProbeState.Ready)
                    result = new(false, null, probe.Setup, probe.ReasonCode);
                else
                    result = await client.RequestSessionAsync(saveId, worldId, playerId, modVersion, timeout.Token, discoveryPath).ConfigureAwait(false);
            }
            catch
            {
                result = new(false, null, null, "service_request_failed");
            }
            this.playerLaunchUiActions.Enqueue(() => this.OnPlayerLaunchProbeServiceResult(result, now));
        });
    }

    private void OnPlayerLaunchProbeServiceResult(PlayerLaunchRequestResult result, long requestedAtMs)
    {
        if (!result.Ok || result.Material is null)
        {
            this.playerLaunchProbeDone = true;
            this.Monitor.Log($"GameBuddy player-launch probe service request refused: {result.ReasonCode}.", LogLevel.Error);
            this.PlayerLaunchProbeWrite(new
            {
                stage = "service_failed",
                atUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                reasonCode = result.ReasonCode,
                missing = result.Setup?.Missing ?? Array.Empty<string>(),
            });
            return;
        }
        PlayerLaunchSessionMaterial material = result.Material;
        this.playerLaunchProbeServiceSessionId = material.SessionId;
        PlayerLaunchedHostingMaterial hostingMaterial = new()
        {
            SessionDirectory = material.SessionDirectory,
            SessionToken = material.SessionToken,
            IntegrationVersion = material.IntegrationVersion,
            FarmhandName = material.FarmhandName,
            ManifestLifetimeSeconds = 120,
            CompanionId = material.CompanionId,
            LaunchGeneration = material.LaunchGeneration,
        };
        if (!this.PlayerLaunchProbeArmMaterial(hostingMaterial))
        {
            this.playerLaunchProbeDone = true;
            return;
        }
        this.playerLaunchProbeArmed = true;
        this.playerLaunchProbeArmedAtMs = requestedAtMs;
        this.PlayerLaunchProbeWrite(new
        {
            stage = "service_session_armed",
            atUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            sessionId = material.SessionId,
            companionId = material.CompanionId,
            farmhandName = material.FarmhandName,
            launchGeneration = material.LaunchGeneration,
            expiresAtUnixMs = material.ExpiresAtUnixMs,
            sessionDirectory = material.SessionDirectory,
            sessionTokenLength = material.SessionToken.Length,
        });
        this.PlayerLaunchProbeSnapshot("armed");
    }

    private void PlayerLaunchProbeEndServiceSession()
    {
        string? sessionId = this.playerLaunchProbeServiceSessionId;
        string? discoveryPath = this.playerLaunchProbeDiscovery;
        if (sessionId is null || discoveryPath is null)
        {
            this.DisarmPlayerLaunchedHosting(out _);
            this.playerLaunchProbeEnded = true;
            this.playerLaunchProbeEndedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            return;
        }
        string modVersion = this.ModManifest.Version.ToString();
        PlayerLaunchServiceClient client = new();
        _ = Task.Run(async () =>
        {
            bool ended;
            try
            {
                using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(15));
                ended = await client.EndSessionAsync(sessionId, "player_disarmed", modVersion, timeout.Token, discoveryPath).ConfigureAwait(false);
            }
            catch
            {
                ended = false;
            }
            this.playerLaunchUiActions.Enqueue(() =>
            {
                this.DisarmPlayerLaunchedHosting(out _);
                this.playerLaunchProbeEnded = true;
                this.playerLaunchProbeEndedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                this.PlayerLaunchProbeWrite(new
                {
                    stage = "after_disarm_menu_state",
                    atUnixMs = this.playerLaunchProbeEndedAtMs,
                    paused = Game1.paused,
                    shouldTimePass = Game1.shouldTimePass(),
                    multiplayerMode = Game1.multiplayerMode,
                    serverPresent = Game1.server is not null,
                    menu = Game1.activeClickableMenu?.GetType().Name ?? "none",
                });
                if (Game1.activeClickableMenu is not null)
                    Game1.exitActiveMenu();
                this.PlayerLaunchProbeWrite(new
                {
                    stage = "after_menu_closed_state",
                    atUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    paused = Game1.paused,
                    shouldTimePass = Game1.shouldTimePass(),
                    multiplayerMode = Game1.multiplayerMode,
                    serverPresent = Game1.server is not null,
                    menu = Game1.activeClickableMenu?.GetType().Name ?? "none",
                });
                this.PlayerLaunchProbeWrite(new
                {
                    stage = "service_end_called",
                    atUnixMs = this.playerLaunchProbeEndedAtMs,
                    sessionId,
                    ended,
                });
                this.PlayerLaunchProbeSnapshot("session_end_called");
            });
        });
    }

    private void PlayerLaunchProbeSnapshot(string stage)
    {
        int cabins = 0;
        int cabinsWithOwner = 0;
        Farm? farm = Game1.getFarm();
        if (farm is not null)
        {
            foreach (Building building in farm.buildings)
            {
                if (building?.GetIndoors() is not Cabin cabin)
                    continue;
                cabins++;
                if (cabin.owner is not null)
                    cabinsWithOwner++;
            }
        }
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var payload = new
        {
            stage,
            atUnixMs = now,
            elapsedSinceStartMs = now - this.playerLaunchProbeStartedAtMs,
            elapsedSinceArmMs = this.playerLaunchProbeArmedAtMs == 0 ? 0 : now - this.playerLaunchProbeArmedAtMs,
            worldReady = Context.IsWorldReady,
            hasLoadedGame = Game1.hasLoadedGame,
            isMasterGame = Game1.IsMasterGame,
            multiplayerMode = Game1.multiplayerMode,
            enableServer = Game1.options?.enableServer,
            serverPresent = Game1.server is not null,
            otherFarmers = Game1.otherFarmers.Count,
            cabins,
            cabinsWithOwner,
            playerLocation = Game1.player?.currentLocation?.NameOrUniqueName ?? "(none)",
            playerId = Game1.player?.UniqueMultiplayerID ?? 0,
            playerName = Game1.player?.Name ?? string.Empty,
            paused = Game1.paused,
            shouldTimePass = Game1.shouldTimePass(),
            menu = Game1.activeClickableMenu?.GetType().Name ?? "none",
        };
        this.PlayerLaunchProbeWrite(payload);
        this.Monitor.Log(
            $"GameBuddy player-launch probe snapshot: stage={stage}; master={payload.isMasterGame}; multiplayerMode={payload.multiplayerMode}; enableServer={payload.enableServer}; serverPresent={payload.serverPresent}; cabins={cabins}; owners={cabinsWithOwner}; location={payload.playerLocation}.",
            LogLevel.Info);
    }

    private void PlayerLaunchProbeWrite(object payload)
    {
        if (this.playerLaunchProbeEvidence is null)
            return;
        try
        {
            File.AppendAllText(this.playerLaunchProbeEvidence, JsonSerializer.Serialize(payload) + "\n", Encoding.UTF8);
        }
        catch (Exception exception)
        {
            this.Monitor.Log($"GameBuddy player-launch probe could not append evidence: {exception.GetType().Name}.", LogLevel.Error);
        }
    }
}
