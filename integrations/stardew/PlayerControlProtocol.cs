namespace GameBuddy.Stardew;

/// <summary>
/// Narrow Host-human-to-bound-Farmhand chat ingress message. It is carried only by SMAPI
/// ModMessage and becomes a bridge fact only after the receiving Farmhand has
/// revalidated the live native scope and its authenticated bridge generation.
/// </summary>
internal static class PlayerControlProtocol
{
    internal const string MessageType = "gamebuddy.player_control.v1";
    internal const string PlayerInput = "player_input";
    internal const string StopAll = "stop_all";
    internal const int MaximumTextLength = 4_000;

    /// <summary>
    /// The OTHER DIRECTION, and the reason it exists: a player line the AI client cannot hand to its Host.
    ///
    /// <para>
    /// MEASURED BY REVIEW 2026-12-06: while the capsule showed amber ("已连上，等待模型…") the Player Host had already
    /// accepted the line - the peer was in the lobby and had SMAPI - so `PublishNativeChat` returned "sent". The AI client
    /// then found no authenticated bridge yet and dropped the message with a log line nobody at the keyboard reads. The
    /// player's first sentence of the session disappeared with no notice and no draft, which is the same silent loss this
    /// lane exists to remove, one hop further along.
    /// </para>
    /// <para>
    /// So the receiving half answers when it cannot deliver. The reason codes are closed: a rejection says which of the two
    /// transports was missing, and the sender's copy is registered - no wire code reaches the screen.
    /// </para>
    /// </summary>
    internal const string RejectionMessageType = "gamebuddy.player_control_rejection.v1";

    internal const string RejectBridgeUnavailable = "bridge_unavailable";
    internal const string RejectPipeUnavailable = "pipe_unavailable";
    /// <summary>
    /// The line arrived while this client had no world (a reload, a loading screen). The transport was fine; the screen was not
    /// listening yet - a different thing for the player to do (wait a second versus reconnect).
    /// </summary>
    internal const string RejectNotReady = "not_ready";

    internal static bool IsValid(PlayerControlModMessage? message, out string reasonCode)
    {
        if (message is null
            || !BridgeProtocol.IsOpaqueId(message.MessageId)
            || !BridgeProtocol.IsOpaqueId(message.IssuerPlayerId)
            || message.Scope is null
            || !message.Scope.IsValid
            || message.Scope.IntegrationId != "stardew"
            || !BridgeProtocol.IsOpaqueId(message.ControlId)
            || !BridgeProtocol.IsOpaqueId(message.SourceEventId)
            || message.Locale is null
            || !IsLocale(message.Locale))
        {
            reasonCode = "player_control_invalid";
            return false;
        }
        if (message.Kind == PlayerInput)
        {
            if (string.IsNullOrWhiteSpace(message.Text) || message.Text.Length > MaximumTextLength)
            {
                reasonCode = "player_control_invalid";
                return false;
            }
        }
        else if (message.Kind == StopAll)
        {
            if (message.Text is not null)
            {
                reasonCode = "player_control_invalid";
                return false;
            }
        }
        else
        {
            reasonCode = "player_control_unknown";
            return false;
        }
        reasonCode = "accepted";
        return true;
    }

    internal static bool IsValidRejection(PlayerControlRejectionModMessage? message, out string reasonCode)
    {
        if (message is null
            || !BridgeProtocol.IsOpaqueId(message.MessageId)
            || !BridgeProtocol.IsOpaqueId(message.RejecterPlayerId)
            || !BridgeProtocol.IsOpaqueId(message.IssuerPlayerId)
            || !BridgeProtocol.IsOpaqueId(message.ControlId)
            || !BridgeProtocol.IsOpaqueId(message.SourceEventId)
            || message.ReasonCode is not (RejectBridgeUnavailable or RejectPipeUnavailable or RejectNotReady))
        {
            reasonCode = "player_control_rejection_invalid";
            return false;
        }
        reasonCode = "accepted";
        return true;
    }

    private static bool IsLocale(string value) => value.Length is >= 2 and <= 64
        && System.Text.RegularExpressions.Regex.IsMatch(value, "^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,16}){0,3}$");
}

/// <summary>
/// One line the companion's client could not deliver, named back to the player who sent it.
///
/// <para>
/// It carries the ORIGINAL identities (control and source event) and none of the text: the player's words stay on the
/// player's machine, and the sender already has the sentence it needs to restore.
/// </para>
/// </summary>
internal sealed record PlayerControlRejectionModMessage(
    string MessageId,
    string RejecterPlayerId,
    string IssuerPlayerId,
    string ControlId,
    string SourceEventId,
    string ReasonCode);

internal sealed record PlayerControlModMessage(
    string MessageId,
    string IssuerPlayerId,
    BridgeScope Scope,
    string Kind,
    string ControlId,
    string SourceEventId,
    string? Text,
    string Locale);

/// <summary>
/// Exact replay rejection for the authenticated Farmhand bridge session. Control
/// messages are sparse and originate only from the bound Host player; eviction
/// would allow an old STOP or player input to regain authority later in the session.
/// </summary>
internal sealed class PlayerControlReplayGuard
{
    private readonly HashSet<string> consumed = new(StringComparer.Ordinal);

    /// <summary>
    /// Atomically consumes one command identity for this authenticated bridge
    /// session. A pipe write can be interrupted after queue admission without
    /// yielding a reliable end-to-end acknowledgement; fail closed rather than
    /// allowing an old authenticated STOP/player-input to gain authority again.
    /// The player can issue a new native command, which mints a new identity.
    /// </summary>
    internal bool TryConsume(string messageId)
    {
        lock (this)
            return this.consumed.Add(messageId);
    }

    internal bool Contains(string messageId)
    {
        lock (this)
            return this.consumed.Contains(messageId);
    }
}
