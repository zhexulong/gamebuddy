using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Json;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewValley;

namespace GameBuddy.Stardew;

public sealed partial class ModEntry
{
    private readonly ConcurrentQueue<Action> playerLaunchUiActions = new();
    private SButton PlayerLaunchInviteButton =>
        !string.IsNullOrWhiteSpace(this.config.InviteKey)
        && Enum.TryParse(this.config.InviteKey, true, out SButton configured)
        && configured != SButton.None
            ? configured
            : SButton.F8;
    private string PlayerLaunchKeyHint => $"GameBuddy: 按 {this.PlayerLaunchInviteButton} 邀请原生 Farmhand 伙伴加入当前存档。";
    private bool playerLaunchInviteBusy;
    private bool playerLaunchHintShown;
    private string? playerLaunchActiveSessionId;
    private long playerLaunchStatusWatchGeneration = Environment.TickCount64;

    private bool PlayerLaunchInviteAvailable() =>
        this.config.FarmhandProvisioner?.Enable != true
        && this.config.HostFarmhandProvisioning?.Enable != true
        && this.config.HostAutomation?.Enable != true
        && this.config.FarmhandProvisioningProbe?.Enable != true
        && this.config.WorldCreation?.Enable != true
        && this.config.NativeLocalPlayerFixture?.Enable != true;

    private CompanionCabinOutcome EnsureCompanionCabin(HostFarmhandProvisioner? provisioner = null)
    {
        HostFarmhandProvisioner? active = provisioner ?? this.hostFarmhandProvisioner;
        if (active is null)
            return CompanionCabinOutcome.WorldNotReady;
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
        return outcome;
    }

    private void OnButtonPressed(object? sender, ButtonPressedEventArgs e)
    {
        if (this.TryHandlePlayerLaunchInviteClick(e))
            return;
        SButton inviteButton = this.PlayerLaunchInviteButton;
        if (e.Button != inviteButton
            || !this.PlayerLaunchInviteAvailable()
            || !Context.IsWorldReady
            || Game1.player is null
            || Game1.activeClickableMenu is not null
            || Game1.eventUp
            || Game1.isFestival())
            return;
        this.Helper.Input.Suppress(inviteButton);
        if (this.playerLaunchInviteBusy)
            return;
        if (this.playerLaunchedHostingArmed)
        {
            this.ShowPlayerLaunchDisarmQuestion();
            return;
        }
        this.BeginPlayerLaunchInviteProbe();
    }

    private void DrainPlayerLaunchUiActions()
    {
        while (this.playerLaunchUiActions.TryDequeue(out Action? action))
            action();
    }

    private void AnnouncePlayerLaunchInviteHintOnce()
    {
        if (!this.PlayerLaunchInviteAvailable() || this.playerLaunchHintShown || !Context.IsWorldReady || this.playerLaunchedHostingArmed)
            return;
        this.playerLaunchHintShown = true;
        if (Game1.chatBox is StardewValley.Menus.ChatBox chat)
            chat.addInfoMessage(PlayerLaunchKeyHint);
        else
            Game1.addHUDMessage(new HUDMessage(PlayerLaunchKeyHint, 2));
    }

    private void BeginPlayerLaunchInviteProbe()
    {
        this.playerLaunchInviteBusy = true;
        string modVersion = this.ModManifest.Version.ToString();
        PlayerLaunchServiceClient client = new();
        _ = Task.Run(async () =>
        {
            PlayerLaunchProbeResult result;
            try
            {
                using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(15));
                result = await client.ProbeAsync(modVersion, timeout.Token).ConfigureAwait(false);
            }
            catch
            {
                result = new(PlayerLaunchProbeState.ServiceUnavailable, null, "service_probe_failed");
            }
            this.playerLaunchUiActions.Enqueue(() => this.OnPlayerLaunchProbeCompleted(result));
        });
    }

    private void OnPlayerLaunchProbeCompleted(PlayerLaunchProbeResult result)
    {
        this.playerLaunchInviteBusy = false;
        if (!Context.IsWorldReady || Game1.player is null)
            return;
        switch (result.State)
        {
            case PlayerLaunchProbeState.Ready:
                this.ShowPlayerLaunchConfirmQuestion();
                return;
            case PlayerLaunchProbeState.SetupRequired:
                this.ShowPlayerLaunchNotice(
                    $"伙伴服务已连接，但还缺少设置：{string.Join(", ", result.Setup?.Missing ?? Array.Empty<string>())}。正在打开 GameBuddy 设置；完成后回到游戏按 {this.PlayerLaunchInviteButton} 邀请。");
                this.TryOpenGameBuddySettings();
                return;
            case PlayerLaunchProbeState.VersionMismatch:
                this.ShowPlayerLaunchNotice("GameBuddy 服务版本不匹配，请更新 GameBuddy 后重试。");
                return;
            case PlayerLaunchProbeState.ServiceUnavailable:
            case PlayerLaunchProbeState.InvalidResponse:
                this.ShowPlayerLaunchNotice($"GameBuddy 服务未运行。请先启动 GameBuddy（托盘/开始菜单），再按 {this.PlayerLaunchInviteButton} 重试。");
                return;
            default:
                this.ShowPlayerLaunchNotice($"GameBuddy 服务未运行。请先启动 GameBuddy（托盘/开始菜单），再按 {this.PlayerLaunchInviteButton} 重试。");
                return;
        }
    }

    private void ShowPlayerLaunchConfirmQuestion()
    {
        Game1.currentLocation.createQuestionDialogue(
            "邀请伙伴作为原生 Farmhand 加入当前存档？\n联机期间：菜单与对话不暂停、时间在全员就寝后才推进、农场与资金共享；可能在存档里新建并保留一间 Cabin。",
            new[]
            {
                new Response("yes", "邀请"),
                new Response("no", "取消"),
            },
            (farmer, answer) => this.OnPlayerLaunchConfirmAnswer(farmer, answer),
            speaker: null);
    }

    private void OnPlayerLaunchConfirmAnswer(Farmer who, string answer)
    {
        if (!string.Equals(answer, "yes", StringComparison.Ordinal)
            || !Context.IsWorldReady
            || Game1.player is null
            || Game1.MasterPlayer is null
            || this.playerLaunchInviteBusy)
            return;
        string saveId = Game1.uniqueIDForThisGame.ToString(System.Globalization.CultureInfo.InvariantCulture);
        string worldId = Game1.MasterPlayer.UniqueMultiplayerID.ToString(System.Globalization.CultureInfo.InvariantCulture);
        string playerId = Game1.player.UniqueMultiplayerID.ToString(System.Globalization.CultureInfo.InvariantCulture);
        string modVersion = this.ModManifest.Version.ToString();
        this.playerLaunchInviteBusy = true;
        PlayerLaunchServiceClient client = new();
        _ = Task.Run(async () =>
        {
            PlayerLaunchRequestResult result;
            try
            {
                using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(20));
                result = await client.RequestSessionAsync(saveId, worldId, playerId, modVersion, timeout.Token).ConfigureAwait(false);
            }
            catch
            {
                result = new(false, null, null, "service_request_failed");
            }
            this.playerLaunchUiActions.Enqueue(() => this.OnPlayerLaunchSessionResult(result, modVersion));
        });
    }

    private void OnPlayerLaunchSessionResult(PlayerLaunchRequestResult result, string modVersion)
    {
        this.playerLaunchInviteBusy = false;
        if (!result.Ok || result.Material is null)
        {
            if (result.Setup is { Ready: false })
            {
                this.ShowPlayerLaunchNotice(
                    $"伙伴服务尚未配置完成：{string.Join(", ", result.Setup.Missing)}。正在打开 GameBuddy 设置；完成后回到游戏按 {this.PlayerLaunchInviteButton} 邀请。");
                this.TryOpenGameBuddySettings();
                return;
            }
            this.ShowPlayerLaunchNotice(
                $"无法取得伙伴会话：{DescribePlayerLaunchReason(result.ReasonCode)}。可按 {this.PlayerLaunchInviteButton} 重试。");
            return;
        }
        if (!Context.IsWorldReady || Game1.player is null)
        {
            this.EndPlayerLaunchSessionInBackground(result.Material.SessionId, modVersion);
            return;
        }
        PlayerLaunchedHostingMaterial material = new()
        {
            SessionDirectory = result.Material.SessionDirectory,
            SessionToken = result.Material.SessionToken,
            IntegrationVersion = result.Material.IntegrationVersion,
            FarmhandName = result.Material.FarmhandName,
            FavoriteThing = "Companion",
            ManifestLifetimeSeconds = 120,
            CompanionId = result.Material.CompanionId,
            LaunchGeneration = result.Material.LaunchGeneration,
        };
        if (!this.TryArmPlayerLaunchedHosting(material, out string reasonCode))
        {
            this.EndPlayerLaunchSessionInBackground(result.Material.SessionId, modVersion);
            this.ShowPlayerLaunchNotice(
                $"无法邀请伙伴：{DescribePlayerLaunchReason(reasonCode)}。可按 {this.PlayerLaunchInviteButton} 重试。");
            return;
        }
        this.playerLaunchActiveSessionId = result.Material.SessionId;
        this.StartPlayerLaunchStatusWatch(result.Material.SessionDirectory, result.Material.SessionId);
        this.ShowPlayerLaunchNotice("伙伴正在以原生 Farmhand 加入当前世界，请稍候…");
    }

    private void StartPlayerLaunchStatusWatch(string sessionDirectory, string sessionId)
    {
        long generation = Interlocked.Increment(ref this.playerLaunchStatusWatchGeneration);
        _ = Task.Run(async () =>
        {
            bool liveAnnounced = false;
            string? phaseAnnounced = null;
            while (generation == Volatile.Read(ref this.playerLaunchStatusWatchGeneration))
            {
                await Task.Delay(500).ConfigureAwait(false);
                if (generation != Volatile.Read(ref this.playerLaunchStatusWatchGeneration))
                    return;
                string path = Path.Combine(sessionDirectory, "stardew-player-launched-status.json");
                string? phase = null;
                string? reason = null;
                try
                {
                    if (!File.Exists(path))
                        continue;
                    using JsonDocument document = JsonDocument.Parse(await File.ReadAllTextAsync(path).ConfigureAwait(false));
                    JsonElement root = document.RootElement;
                    if (root.ValueKind != JsonValueKind.Object
                        || !root.TryGetProperty("sessionId", out JsonElement sessionElement)
                        || !string.Equals(sessionElement.GetString(), sessionId, StringComparison.Ordinal)
                        || !root.TryGetProperty("phase", out JsonElement phaseElement))
                        continue;
                    phase = phaseElement.GetString();
                    if (root.TryGetProperty("reasonCode", out JsonElement reasonElement))
                        reason = reasonElement.GetString();
                }
                catch (Exception exception) when (exception is IOException or JsonException or UnauthorizedAccessException)
                {
                    continue;
                }
                if ((phase == "staging" || phase == "bridging") && !string.Equals(phase, phaseAnnounced, StringComparison.Ordinal))
                {
                    phaseAnnounced = phase;
                    string phaseText = phase == "staging" ? "正在启动伙伴…" : "正在加入房间…";
                    this.playerLaunchUiActions.Enqueue(() => this.ShowPlayerLaunchNotice(phaseText));
                }
                if (phase == "live" && !liveAnnounced)
                {
                    liveAnnounced = true;
                    this.playerLaunchUiActions.Enqueue(() => this.OnPlayerLaunchStatusLive(sessionId));
                }
                else if (phase == "failed")
                {
                    this.playerLaunchUiActions.Enqueue(() => this.OnPlayerLaunchStatusFailed(sessionId, reason ?? "attach_failed"));
                    return;
                }
            }
        });
    }

    private void OnPlayerLaunchStatusLive(string sessionId)
    {
        if (!string.Equals(this.playerLaunchActiveSessionId, sessionId, StringComparison.Ordinal))
            return;
        this.ShowPlayerLaunchNotice($"伙伴已加入当前世界。输入聊天内容或 /stop 控制她，按 {this.PlayerLaunchInviteButton} 可让她退下。");
    }

    private void OnPlayerLaunchStatusFailed(string sessionId, string reason)
    {
        if (!string.Equals(this.playerLaunchActiveSessionId, sessionId, StringComparison.Ordinal))
            return;
        this.playerLaunchActiveSessionId = null;
        Interlocked.Increment(ref this.playerLaunchStatusWatchGeneration);
        this.DisarmPlayerLaunchedHosting(out _);
        this.EndPlayerLaunchSessionInBackground(sessionId, this.ModManifest.Version.ToString());
        this.ShowPlayerLaunchNotice($"伙伴未能加入：{DescribePlayerLaunchReason(reason)}。当前世界已恢复单人，可按 {this.PlayerLaunchInviteButton} 重试。");
    }

    private void StopPlayerLaunchStatusWatch()
    {
        Interlocked.Increment(ref this.playerLaunchStatusWatchGeneration);
    }

    private void ShowPlayerLaunchDisarmQuestion()
    {
        Game1.currentLocation.createQuestionDialogue(
            "让伙伴退下并结束这次伙伴会话？你的游戏仍会继续运行。",
            new[]
            {
                new Response("yes", "让伙伴退下"),
                new Response("no", "继续玩"),
            },
            (farmer, answer) => this.OnPlayerLaunchDisarmAnswer(answer),
            speaker: null);
    }

    private void OnPlayerLaunchDisarmAnswer(string answer)
    {
        if (!string.Equals(answer, "yes", StringComparison.Ordinal))
            return;
        string? sessionId = this.playerLaunchActiveSessionId;
        this.playerLaunchActiveSessionId = null;
        this.StopPlayerLaunchStatusWatch();
        if (!this.DisarmPlayerLaunchedHosting(out string reasonCode))
        {
            this.ShowPlayerLaunchNotice($"无法结束伙伴会话：{DescribePlayerLaunchReason(reasonCode)}。请稍后重试。");
            return;
        }
        if (sessionId is not null)
            this.EndPlayerLaunchSessionInBackground(sessionId, this.ModManifest.Version.ToString());
        this.ShowPlayerLaunchNotice("伙伴已退下，当前世界恢复为单人模式。");
    }

    private void OnPlayerLaunchedHostingReset()
    {
        string? sessionId = this.playerLaunchActiveSessionId;
        this.playerLaunchActiveSessionId = null;
        this.StopPlayerLaunchStatusWatch();
        if (sessionId is not null)
            this.EndPlayerLaunchSessionInBackground(sessionId, this.ModManifest.Version.ToString());
    }

    private void EndPlayerLaunchSessionInBackground(string sessionId, string modVersion)
    {
        PlayerLaunchServiceClient client = new();
        _ = Task.Run(async () =>
        {
            try
            {
                using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(10));
                await client.EndSessionAsync(sessionId, "player_disarmed", modVersion, timeout.Token).ConfigureAwait(false);
            }
            catch
            {
                // The Host service also expires the material on its own lifetime.
            }
        });
    }

    private void TryOpenGameBuddySettings()
    {
        try
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string executable = Path.Combine(local, "Programs", "GameBuddy", "GameBuddy.Desktop.exe");
            if (!File.Exists(executable))
            {
                this.ShowPlayerLaunchNotice("未找到已安装的 GameBuddy，请从开始菜单打开 GameBuddy 设置。");
                return;
            }
            Process.Start(new ProcessStartInfo(executable) { UseShellExecute = true });
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception)
        {
            this.ShowPlayerLaunchNotice("无法打开 GameBuddy 设置，请从开始菜单手动打开。");
        }
    }

    private void ShowPlayerLaunchNotice(string text)
    {
        if (Game1.chatBox is StardewValley.Menus.ChatBox chat)
        {
            chat.addInfoMessage(text);
            this.Monitor.Log($"[player-launch] notice={text}", LogLevel.Info);
            return;
        }
        Game1.addHUDMessage(new HUDMessage(text, 2));
        this.Monitor.Log($"[player-launch] notice={text}", LogLevel.Info);
    }

    private static string DescribePlayerLaunchReason(string reasonCode) =>
        reasonCode switch
        {
            "service_not_running" => "GameBuddy 服务未运行",
            "service_unavailable" => "GameBuddy 服务不可用",
            "service_discovery_unavailable" => "未找到 GameBuddy 服务",
            "setup_required" => "GameBuddy 设置尚未完成",
            "not_singleplayer_host" => "当前不是单人主机的存档",
            "event_in_progress" => "当前有节日或事件进行中",
            "save_in_progress" => "游戏正在保存",
            "world_not_ready" => "世界尚未准备好",
            "cabin_no_pad_available" => "农场没有空闲的 Cabin 位置",
            "cabin_placement_refused" => "游戏拒绝了 Cabin 放置",
            "cabin_provisioning_failed" => "Cabin 准备失败",
            "already_armed" => "伙伴已经加入",
            "legacy_role_profile" => "当前 Mod 配置仍是旧角色配置",
            "service_closed" => "GameBuddy 服务已关闭",
            "ai_client_stage_or_launch_failed" => "AI Farmhand 启动失败",
            "player_session_timeout" => "等待游戏内确认超时",
            "ai_client_start_timeout" => "启动伙伴超时，请检查 SMAPI 或系统负载",
            "ai_client_start_failed" => "启动伙伴失败",
            "lan_join_timeout" => "加入多人房间超时，请检查防火墙是否允许 StardewModdingAPI 和 Stardew Valley",
            "bridge_connect_timeout" => "伙伴连接超时，请检查本机服务状态后重试",
            "game_installation_not_found" => "未找到星露谷安装",
            "game_installation_choice_required" => "检测到多个星露谷安装，请先在 GameBuddy 设置中登记",
            "smapi_not_installed" => "星露谷未安装 SMAPI",
            _ => string.IsNullOrWhiteSpace(reasonCode) ? "未知原因" : reasonCode,
        };
}
