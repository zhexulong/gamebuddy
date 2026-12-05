namespace GameBuddy.Stardew;

/// <summary>
/// The Mod's own copy of every Host-authored line it is willing to draw, in the two locales this product ships.
///
/// <para>
/// WHY THE MOD HOLDS A SECOND COPY AT ALL. The Host mints the sentence; the game thread decides whether to draw it, and
/// it decides by comparing the arriving text with the exact words it knows for that key. That comparison is the whole
/// safety property: a Host that invented a sentence, or a build whose two tables drifted, must produce a refused frame
/// rather than arbitrary text in a chat every farmhand reads.
/// </para>
/// <para>
/// WHY IT IS A TABLE AND NOT A SWITCH IN THE VALIDATOR. The key set is the language-neutral schema's
/// (`protocol/bridge-v1.schema.json`, `systemNoticeRequest.key.enum`), and a test crosses the two - so a key the schema
/// declares and this file forgot is named by the test rather than discovered by a player reading nothing.
/// </para>
/// <para>
/// THE ONE KEY WITHOUT FIXED COPY is `system.provider.unavailable`: its tail is the provider's own words, which cannot be
/// translated. It is accepted only behind the registered sentence for the locale, with no control character after it - so
/// a "line" can never become two lines or a terminal escape in a chat every farmhand reads.
/// </para>
/// </summary>
internal static class SystemNoticeCopy
{
    internal const string ProviderUnavailable = "system.provider.unavailable";

    /// <summary>The registered sentence in front of a provider's own words.</summary>
    internal static string ProviderUnavailablePrefix(string locale) =>
        string.Equals(locale, "zh-CN", StringComparison.Ordinal)
            ? "模型服务暂时用不了："
            : "The provider can't answer: ";

    /// <summary>
    /// The exact words this build draws under one key, or false when the key is not one this build registered.
    /// </summary>
    internal static bool TryResolve(string key, string locale, out string text)
    {
        bool simplifiedChinese = string.Equals(locale, "zh-CN", StringComparison.Ordinal);
        switch (key)
        {
            case "system.stop.active_turn_cancelled":
            case "system.stop.queued_turn_cancelled":
                text = simplifiedChinese ? "已停止生成。" : "Generation stopped.";
                return true;
            case "system.stop.no_active_turn":
                text = simplifiedChinese ? "当前没有正在生成的回复。" : "No reply is currently being generated.";
                return true;
            case "system.player_input.not_delivered":
                text = simplifiedChinese
                    ? "这条消息没有送到：搭档还不在农场里。"
                    : "That message didn't reach her: she isn't on the farm yet.";
                return true;
            case "system.player_input.run_ended":
                text = simplifiedChinese
                    ? "这条消息没有送到：这一轮已经结束了。"
                    : "That message didn't reach her: this run has ended.";
                return true;
            case "system.player_input.session_closed":
                text = simplifiedChinese
                    ? "这条消息没有送到：这次会话已经关闭。"
                    : "That message didn't reach her: this session is closed.";
                return true;
            case "system.provider.waiting":
                text = simplifiedChinese ? "已连上游戏，正在等待模型服务…" : "Connected. Waiting for the provider…";
                return true;
            case "system.provider.terminated":
                text = simplifiedChinese
                    ? "模型连续没有回应，这一轮已经结束。回 GameBuddy 面板检查模型设置后重新连接。"
                    : "The model stopped answering, so this run has ended. Check the model settings in the GameBuddy panel and reconnect.";
                return true;
            default:
                text = string.Empty;
                return false;
        }
    }

    /// <summary>
    /// Whether a line is the registered sentence followed by the provider's own words - and nothing else.
    ///
    /// An empty tail is refused: the sentence alone would claim a refusal without quoting one, and the Host never sends
    /// one. A control character anywhere after the prefix is refused, which is what keeps a "line" a line.
    /// </summary>
    internal static bool IsRegisteredProviderLine(string text, string prefix)
    {
        if (!text.StartsWith(prefix, StringComparison.Ordinal) || text.Length == prefix.Length) return false;
        for (int index = prefix.Length; index < text.Length; index++)
            if (char.IsControl(text[index])) return false;
        return true;
    }
}
