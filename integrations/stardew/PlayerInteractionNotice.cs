namespace GameBuddy.Stardew;

/// <summary>
/// The reasons this Mod itself refuses a line the player typed into the native chat box, and the words it says instead.
///
/// <para>
/// WHY THIS EXISTS. <c>ObserveNativeChatText</c> used to publish ordinary player text with a <c>null</c> chat box, so
/// every refusal inside <c>PublishNativeChat</c> reached <c>chat?.addErrorMessage</c> and did nothing at all. The player
/// typed, the line left the chat box, and nothing happened - which from inside the farm is indistinguishable from a
/// companion that received the instruction and ignored it. The refusal was always there; what was missing is the
/// sentence.
/// </para>
/// <para>
/// THE COPY IS THE MOD'S OWN. Every reason below is decided on the Player Host before any authenticated bridge exists, so
/// no Host line can be fetched for it. The set is closed and the sentences are static per locale, which is also why no
/// reason token, wire code or field name can reach the screen: there is no branch that prints one.
/// </para>
/// </summary>
internal static class PlayerInteractionNotice
{
    /// <summary>No world is loaded, so no Farmhand can be addressed at all.</summary>
    internal const string WorldNotReady = "world_not_ready";

    /// <summary>This client is not the farm's host, so it owns no bound companion to address.</summary>
    internal const string HostRoleUnavailable = "host_role_unavailable";

    /// <summary>This world holds no single bound companion.</summary>
    internal const string BindingUnavailable = "binding_unavailable";

    /// <summary>The bound companion is not connected to this lobby.</summary>
    internal const string FarmhandNotConnected = "farmhand_not_connected";

    /// <summary>The bound companion is connected but cannot receive this Mod's messages right now.</summary>
    internal const string DeliveryUnavailable = "delivery_unavailable";

    /// <summary>The bound companion's connection was just lost; said by the host without asking the Host process.</summary>
    internal const string PeerDisconnected = "peer_disconnected";

    /// <summary>
    /// The one sentence for one reason, in one of the two release locales.
    ///
    /// A locale this Mod does not ship copy for reads as English rather than as a blank line: a refusal with no words is
    /// the silent drop this class exists to remove. The reason itself is not part of the sentence - it is matched above,
    /// and the caller has already decided it - so an unknown reason is a programming error and says so.
    /// </summary>
    internal static string Resolve(string reason, string? locale)
    {
        bool simplifiedChinese = string.Equals(locale, "zh-CN", StringComparison.Ordinal);
        return reason switch
        {
            WorldNotReady => simplifiedChinese
                ? "还没进农场，这句话没有送到搭档那里。"
                : "The farm isn't loaded yet, so that line didn't reach her.",
            HostRoleUnavailable => simplifiedChinese
                ? "这台客户端不是农场主，消息没有送到。"
                : "This client isn't hosting the farm, so that line didn't reach her.",
            BindingUnavailable => simplifiedChinese
                ? "还没有和搭档绑定，消息没有送到。"
                : "No companion is bound to this farm yet, so that line didn't reach her.",
            FarmhandNotConnected => simplifiedChinese
                ? "搭档还没连进农场，消息没有送到。"
                : "She hasn't joined the farm yet, so that line didn't reach her.",
            DeliveryUnavailable => simplifiedChinese
                ? "搭档的通道暂时不可用，消息没有送到。"
                : "Her line into this farm is unavailable right now, so that line didn't reach her.",
            PeerDisconnected => simplifiedChinese
                ? "搭档已断开连接，请回到 GameBuddy 面板重连。"
                : "She lost her connection. Reconnect her from the GameBuddy panel.",
            _ => throw new System.ArgumentOutOfRangeException(
                nameof(reason),
                reason,
                "Every player-interaction refusal has registered copy."),
        };
    }
}
