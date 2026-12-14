namespace GameBuddy.Stardew;

/// <summary>
/// The narrow companion-status frame the Host's semantic half travels on, and its closed vocabularies.
///
/// <para>
/// WHAT IT DELIBERATELY CANNOT SAY. A bound of <see cref="MaximumTtlMs"/>, one of six activity states, and one of
/// three reasons - no action name, no tile, no coordinate, no error text. The capsule is drawn inside the game on top
/// of a player's farm, so the frame is the smallest set of words a status dot needs, not a projection of the Host's
/// internals. A frame that carries anything else is refused by <see cref="CompanionStatusProtocol.IsWellFormed"/> before
/// the board sees it.
/// </para>
/// <para>
/// THE PHYSICAL HALF IS NOT ON THIS WIRE. `connecting` and `disconnected` are the Player Host's own readings of the
/// lobby, and they are the one part of the picture a pipe cannot carry: when the AI client process dies the pipe reports
/// EOF and nothing further arrives, so a dropped-peer state could only ever be the last frame before a silence. It is a
/// `CompanionDisplay` the board derives, never a state a sender may claim.
/// </para>
/// <para>
/// THE STATE AND THE REASON ARE ONE FACT, CHECKED. `provider_error` and `terminated` are the only states with a reason,
/// and each names its own; every other state must carry the empty reason. Accepting `idle` with `terminated` attached
/// would let two spellings of one fact disagree, and the capsule would have to pick one.
/// </para>
/// </summary>
internal sealed record CompanionStatusMessage(long Generation, long Sequence, string State, string ReasonKey, int TtlMs);

internal static class CompanionStatusProtocol
{
    /// <summary>The ModMessage type the companion's activity state travels on, host client to companion screen.</summary>
    internal const string MessageType = "gamebuddy.companion_status.v1";

    /// <summary>The world is attached and the first model answer has not arrived.</summary>
    internal const string WaitingModel = "waiting_model";

    /// <summary>Online with nothing outstanding.</summary>
    internal const string Idle = "idle";

    /// <summary>A turn is being produced.</summary>
    internal const string Thinking = "thinking";

    /// <summary>A turn is running native actions.</summary>
    internal const string Acting = "acting";

    /// <summary>The provider refused; the run continues but is not answering.</summary>
    internal const string ProviderError = "provider_error";

    /// <summary>The run named its ending and takes no further turns.</summary>
    internal const string Terminated = "terminated";

    /// <summary>The reason attached to <see cref="ProviderError"/>.</summary>
    internal const string ProviderErrorReason = "provider_error";

    /// <summary>The reason attached to <see cref="Terminated"/>.</summary>
    internal const string TerminatedReason = "run_terminated";

    /// <summary>Said by the Player Host when the bound Farmhand's connection drops; never sent over the bridge.</summary>
    internal const string PeerDisconnectedReason = "peer_disconnected";

    /// <summary>Said by the Player Host when a connected companion stops refreshing its state.</summary>
    internal const string StaleHeartbeatReason = "stale_heartbeat";

    /// <summary>
    /// A bound companion who never joined the lobby, named after a budget rather than waited on forever.
    ///
    /// <para>
    /// MEASURED BY REVIEW 2026-12-06: a client that dies or times out BEFORE `PeerConnected` leaves this half with nothing -
    /// it never saw her, so it cannot say she left, and the capsule sat on yellow "正在接入农场…" indefinitely. The other half
    /// of the product (the panel) knows the attachment failed; this screen can only know that a bound companion has not
    /// arrived inside a budget a player would call reasonable. That is a weaker fact and it is SAID as one: the sentence
    /// points at the panel instead of claiming to know why.
    /// </para>
    /// </summary>
    internal const string JoinTimedOutReason = "join_timed_out";

    /// <summary>How long a bound companion may be absent before this half stops calling it "arriving".</summary>
    internal const long JoinWaitBudgetMs = 90_000;

    /// <summary>
    /// How long a semantic state stays a fact when the frame that carried it names no lifetime.
    ///
    /// <para>
    /// The sender's own `ttlMs` is used whenever it is present - the Host publishes it, so the two layers cannot disagree
    /// about when a state has expired. This number is only the fallback for a frame that omits it, and it matches the
    /// Host's published default so an omission cannot make the capsule trust a stale dot for longer.
    /// </para>
    /// </summary>
    internal const int DefaultStateLifetimeMs = 20_000;

    /// <summary>How long a requested state must hold before it is drawn, so a fast flip never reaches the screen.</summary>
    internal const int StateDebounceMs = 150;

    /// <summary>
    /// The shortest time a drawn busy state stays drawn. Thinking and acting alternate many times inside one turn, and a
    /// dot that changes glyph twelve times a second is worse than the silence it replaces.
    /// </summary>
    internal const int MinimumBusyDwellMs = 600;

    /// <summary>The frame's own ceiling: a state older than two minutes is not a fact about now.</summary>
    internal const int MaximumTtlMs = 120_000;

    /// <summary>
    /// Whether this frame is one the board may apply, naming the field that drifted when it is not.
    ///
    /// The checks are the frame's whole grammar: a generation and sequence a receiver can order, one registered state,
    /// the one reason that state requires (or none), and a lifetime inside its own bound.
    /// </summary>
    internal static bool IsWellFormed(CompanionStatusMessage? message, out string reasonCode)
    {
        if (message is null || message.Generation < 0 || message.Sequence < 0)
        {
            reasonCode = "companion_status_malformed";
            return false;
        }
        if (message.TtlMs < 0 || message.TtlMs > MaximumTtlMs)
        {
            reasonCode = "companion_status_ttl_out_of_range";
            return false;
        }
        if (!IsState(message.State))
        {
            reasonCode = "companion_status_unknown_state";
            return false;
        }
        string requiredReason = message.State switch
        {
            ProviderError => ProviderErrorReason,
            Terminated => TerminatedReason,
            _ => string.Empty,
        };
        if (!string.Equals(requiredReason, message.ReasonKey, StringComparison.Ordinal))
        {
            reasonCode = "companion_status_reason_mismatch";
            return false;
        }
        reasonCode = "accepted";
        return true;
    }

    /// <summary>Whether a wire state name is one this frame's closed set carries.</summary>
    internal static bool IsState(string state) =>
        state is WaitingModel or Idle or Thinking or Acting or ProviderError or Terminated;
}

/// <summary>
/// A state that advances on a clock somebody else owns.
///
/// <para>
/// WHY AN INTERFACE. The defect that started this (2026-12-06) was a machine whose `Tick` nobody called: the code compiled,
/// every unit test passed, and the product froze. A regex over call sites can only guess which `Tick(` belongs to which
/// machine. Declaring the members of this population makes it a fact the compiler states - every type in the assembly that
/// implements this interface IS a clocked machine - and the reflection probe beside it can ask, for each one, whether the
/// production tree drives it.
/// </para>
/// </summary>
internal interface IClockedGameState
{
    /// <summary>Advance to this moment. Called by the frame's tick, never by the state's own data path alone.</summary>
    void Tick(long nowMs);
}

/// <summary>
/// A receiver that orders semantic frames across physical connections rather than across wall clocks.
///
/// Implementing this interface enrols the type in <c>EpochOrderedReceiverContractTests</c>, so the assembly reflection suite
/// automatically verifies restart-after-drop acceptance, same-epoch stale refusal, and closed-reason validation.
/// </summary>
internal interface IEpochOrderedReceiver
{
    void SetConnection(CompanionConnection next, long nowMs);
    bool TryApplySemantic(CompanionStatusMessage? message, long nowMs, out string reasonCode);
}

/// <summary>What the Player Host can prove about the bound Farmhand's connection without asking any process.</summary>
internal enum CompanionConnection
{
    /// <summary>No bound Farmhand is in the lobby.</summary>
    AwaitingFarmhand,

    /// <summary>The bound Farmhand is connected to this lobby.</summary>
    Connected,

    /// <summary>The bound Farmhand was connected and is not any more.</summary>
    Disconnected,
}

/// <summary>The six states a player is ever shown; every wire state folds into one of them.</summary>
internal enum CompanionDisplay
{
    /// <summary>Yellow: joining, or waiting for a bound Farmhand.</summary>
    Connecting,

    /// <summary>Amber: connected, no first answer yet.</summary>
    WaitingModel,

    /// <summary>Green: online and ready.</summary>
    Idle,

    /// <summary>Blue: waiting on the model to think/compose a turn.</summary>
    Thinking,

    /// <summary>Teal: actively executing a movement or world action.</summary>
    Acting,

    /// <summary>Red: offline, refused, ended, or no longer answering.</summary>
    Attention,
}

/// <summary>
/// The companion capsule's whole brain: two halves of authority, merged into five drawable states.
///
/// <para>
/// WHY TWO HALVES. A status surface fed only by the Host process is wrong at exactly the moment it matters. The Host's
/// semantic state reaches this screen through the authenticated bridge, which is a pipe owned by the AI client process:
/// when that process dies, the pipe reports EOF, and nothing further arrives - so a single-authority capsule would hold
/// its last frame and show a green dot over a companion who is gone. The physical half is therefore the Player Host's
/// own: SMAPI's peer events, the binding store, and <c>Context.IsWorldReady</c> are all readable here, with no other
/// process involved, and they are the only authority that can say `disconnected`.
/// </para>
/// <para>
/// THE MERGE, IN PRECEDENCE ORDER. A dropped peer overrides everything, unconditionally: whatever the last semantic
/// frame said, she is not connected. No bound Farmhand in the lobby is `connecting` and any semantic frame left over
/// from an earlier attachment is refused, because its generation names a connection that no longer exists. Otherwise
/// the semantic half wins, ordered by a generation the Mod's own bridge increments per connection and a sequence the
/// Host increments per frame - a receiver that accepted a lower pair would draw the past.
/// </para>
/// <para>
/// THE BOARD IS PURE. It reads no clock, no font and no engine: every entry point takes the moment it is deciding at, so
/// the debounce, the dwell and the idle fold are testable without a running game.
/// </para>
/// </summary>
internal sealed class CompanionStatusBoard : IClockedGameState, IEpochOrderedReceiver
{
    private CompanionConnection connection = CompanionConnection.AwaitingFarmhand;
    private string? semanticState;
    private string semanticReason = string.Empty;
    private long semanticExpiresAtMs;
    private long acceptedGeneration;
    private long acceptedSequence;
    // WHICH PHYSICAL CONNECTION A FRAME BELONGS TO. Bumped once per transition into `Connected`, so the frames of a NEW
    // connection are ordered against that connection rather than against a number another process chose.
    private long connectionEpoch;
    private long acceptedEpoch;

    private CompanionDisplay displayed = CompanionDisplay.Connecting;
    private string displayedReason = string.Empty;
    private CompanionDisplay requested = CompanionDisplay.Connecting;
    private string requestedReason = string.Empty;
    private long requestedSinceMs;
    // When this half started waiting for a BOUND companion who has not appeared, or 0 when there is nobody to wait for.
    private long boundWaitingSinceMs;
    private long displayedSinceMs;
    private int version;

    /// <summary>What the capsule draws right now.</summary>
    internal CompanionDisplay Displayed => this.displayed;

    /// <summary>The closed reason attached to <see cref="Displayed"/>, or empty when it has none.</summary>
    internal string DisplayedReason => this.displayedReason;

    /// <summary>
    /// The semantic claim currently held, or null when there is none.
    ///
    /// <see cref="Displayed"/> is that claim FOLDED and delayed by a debounce, so a reader that needs the claim itself - a
    /// test asserting what expires and what does not - must ask here rather than infer it from the drawing.
    /// </summary>
    internal string? SemanticState => this.semanticState;

    /// <summary>
    /// The number of times what the capsule draws has changed. The draw path caches its measured string against this, so
    /// a frame with no state change measures nothing.
    /// </summary>
    internal int Version => this.version;

    /// <summary>Whether the capsule is currently asking a player to do something.</summary>
    internal bool IsAttention => this.displayed == CompanionDisplay.Attention;

    /// <summary>
    /// Records what the Player Host can prove about the bound Farmhand.
    ///
    /// Leaving <see cref="CompanionConnection.Connected"/> retires the semantic half: its generation becomes a floor no
    /// later frame may sit at or below, and its sequence restarts. Without that, a frame that arrived just before the
    /// drop and got delivered just after it would be re-applied as current.
    /// </summary>
    /// <summary>
    /// Whether this world's binding store names a companion to wait for.
    ///
    /// <para>
    /// The distinction the join budget turns on: with NO binding there is nothing to arrive (the player has to bind one, which
    /// is a different instruction), while a bound companion who never appears is an attachment that failed somewhere this
    /// screen cannot see. Set by the caller from the same store every delivery reads.
    /// </para>
    /// </summary>
    internal bool BoundCompanionKnown { get; set; }

    public void SetConnection(CompanionConnection next, long nowMs)
    {
        // THE WAIT IS ARMED EVEN WHEN THE CONNECTION DOES NOT CHANGE: a binding written after this half first looked would
        // otherwise never arm the budget, because the state it would move to is the one it is already in.
        if (next == CompanionConnection.AwaitingFarmhand && BoundCompanionKnown) this.boundWaitingSinceMs = this.boundWaitingSinceMs == 0 ? nowMs : this.boundWaitingSinceMs;
        else if (next != CompanionConnection.AwaitingFarmhand) this.boundWaitingSinceMs = 0;
        if (next == this.connection) return;
        // ENTERING `Connected` OPENS A NEW EPOCH: the frames that follow belong to the connection that just arrived, and the
        // ordering between two connections is PHYSICAL rather than numeric - the very point of this field (measured by review
        // 2026-12-06: ordering two processes by a wall clock is a bet on the clock, ordering them by the lobby event is a fact).
        if (next == CompanionConnection.Connected) this.connectionEpoch++;
        this.connection = next;
        if (next != CompanionConnection.Connected)
        {
            // NO FLOOR IS RAISED HERE ANY MORE. It used to be, so the old rule could refuse the dropped connection's numbers by
            // a magnitude; the ordering now lives in the connection epoch, and a floor that nothing read was dead state that
            // looked exactly like a bound that worked (`check-state-machine-clocks` now refuses that shape).
            this.semanticState = null;
            this.semanticReason = string.Empty;
            this.acceptedSequence = 0;
        }
        this.Tick(nowMs);
    }

    /// <summary>
    /// Applies one semantic frame, or names why it is not a fact about this connection.
    ///
    /// A frame is applied only while the physical half says a peer is connected: the two halves are one picture, and the
    /// half that can be checked locally wins.
    /// </summary>
    public bool TryApplySemantic(CompanionStatusMessage? message, long nowMs, out string reasonCode)
    {
        if (!CompanionStatusProtocol.IsWellFormed(message, out reasonCode)) return false;
        if (this.connection != CompanionConnection.Connected)
        {
            reasonCode = "companion_status_peer_absent";
            return false;
        }
        // WITHIN one connection, a frame is stale if it is older than what this connection already took. ACROSS connections
        // only the physical event decides, so a restarted client whose counter happens to be lower is the new epoch's first
        // frame rather than a stale one - and a frame from the connection that dropped can never arrive here, because that
        // connection's pipe died with it.
        CompanionStatusMessage accepted = message!;
        bool sameEpoch = this.acceptedEpoch == this.connectionEpoch;
        bool stale = sameEpoch
            && (accepted.Generation < this.acceptedGeneration
                || (accepted.Generation == this.acceptedGeneration && accepted.Sequence <= this.acceptedSequence));
        if (stale)
        {
            reasonCode = "companion_status_stale";
            return false;
        }
        this.acceptedEpoch = this.connectionEpoch;
        this.acceptedGeneration = accepted.Generation;
        this.acceptedSequence = accepted.Sequence;
        this.semanticState = accepted.State;
        this.semanticReason = accepted.ReasonKey;
        this.semanticExpiresAtMs = nowMs
            + (accepted.TtlMs > 0 ? accepted.TtlMs : CompanionStatusProtocol.DefaultStateLifetimeMs);
        this.Tick(nowMs);
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// Advances the two timers the board owns: the settle window a state needs before it is drawn, and the time it has
    /// already been drawn.
    ///
    /// Called from the frame's own tick, so a state that arrives and leaves inside one frame is never drawn at all.
    /// </summary>
    public void Tick(long nowMs)
    {
        (CompanionDisplay target, string reason) = this.Target(nowMs);
        if (target != this.requested || !string.Equals(reason, this.requestedReason, StringComparison.Ordinal))
        {
            this.requested = target;
            this.requestedReason = reason;
            this.requestedSinceMs = nowMs;
        }
        if (target == this.displayed && string.Equals(reason, this.displayedReason, StringComparison.Ordinal)) return;
        // The two states a player must see immediately: a red dot that waited 150 ms would be a dot that lied for 150 ms,
        // and `connecting` is what a freshly loaded farm shows before any timer has had a chance to run.
        bool immediate = target is CompanionDisplay.Attention or CompanionDisplay.Connecting;
        if (!immediate)
        {
            if (nowMs - this.requestedSinceMs < CompanionStatusProtocol.StateDebounceMs) return;
            if ((this.displayed is CompanionDisplay.Thinking or CompanionDisplay.Acting)
                && target == CompanionDisplay.Idle
                && nowMs - this.displayedSinceMs < CompanionStatusProtocol.MinimumBusyDwellMs) return;
        }
        this.displayed = target;
        this.displayedReason = reason;
        this.displayedSinceMs = nowMs;
        this.version++;
    }

    private (CompanionDisplay Target, string Reason) Target(long nowMs)
    {
        if (this.connection == CompanionConnection.Disconnected)
            return (CompanionDisplay.Attention, CompanionStatusProtocol.PeerDisconnectedReason);
        if (this.connection == CompanionConnection.AwaitingFarmhand)
        {
            // A companion this farm has a binding for, who has not appeared inside the budget, is not "arriving" any more.
            if (this.boundWaitingSinceMs != 0 && nowMs - this.boundWaitingSinceMs > CompanionStatusProtocol.JoinWaitBudgetMs)
                return (CompanionDisplay.Attention, CompanionStatusProtocol.JoinTimedOutReason);
            return (CompanionDisplay.Connecting, string.Empty);
        }
        // Connected, and she has not said anything yet. That is amber, not yellow: the join already happened (this half can
        // see the lobby), and what is outstanding is the model's first answer - the exact gap the capsule exists to make
        // visible instead of leaving a player waiting on a companion who looks like she is still arriving.
        if (this.semanticState is null) return (CompanionDisplay.WaitingModel, string.Empty);
        switch (this.semanticState)
        {
            // THE TWO CONCLUSIONS DO NOT EXPIRE. `provider_error` and `terminated` are what the Host decided, not a
            // heartbeat it owes: they stay true until a later frame replaces them, and the half that can see a dead
            // process is the physical one. Expiring them would relabel `the model refused` as `she is not answering` after
            // two minutes, which is a different fact about a different owner.
            case CompanionStatusProtocol.ProviderError:
                return (CompanionDisplay.Attention, CompanionStatusProtocol.ProviderErrorReason);
            case CompanionStatusProtocol.Terminated:
                return (CompanionDisplay.Attention, CompanionStatusProtocol.TerminatedReason);
            // An idle companion is not being waited on, so silence is not evidence against her: she is between turns and
            // the next turn is the world's to ask for.
            case CompanionStatusProtocol.Idle:
                return (CompanionDisplay.Idle, string.Empty);
        }
        // Everything left describes something HAPPENING NOW, and that claim has a lifetime the sender set. MEASURED
        // 2026-12-06 in a real paired run: a turn is silent for minutes, so a receiver that used one short bound for every
        // state drew `attention / stale_heartbeat` over a companion who was still thinking.
        if (nowMs > this.semanticExpiresAtMs)
            return (CompanionDisplay.Attention, CompanionStatusProtocol.StaleHeartbeatReason);
        return this.semanticState switch
        {
            CompanionStatusProtocol.WaitingModel => (CompanionDisplay.WaitingModel, string.Empty),
            CompanionStatusProtocol.Acting => (CompanionDisplay.Acting, string.Empty),
            _ => (CompanionDisplay.Thinking, string.Empty),
        };
    }
}

/// <summary>
/// The capsule's whole vocabulary: five folded states and four reasons, in the two locales this product ships.
///
/// <para>
/// WHY A TABLE AND NOT A FORMAT STRING. The wire carries `provider_error`, `terminated` and `stale_heartbeat`; a player
/// reading a farm overlay must never see one. Every sentence below is a whole sentence a person wrote, chosen by the
/// same pair the capsule draws from, so no field name, error code or identifier can reach the screen by accident.
/// </para>
/// </summary>
internal static class CompanionStatusCopy
{
    /// <summary>
    /// The five folded names, as the plan and the run artifacts spell them.
    ///
    /// <para>
    /// A recorded state has to be greppable against the design and the wire, so the folded vocabulary is spelled ONCE, here,
    /// rather than derived from a C# enum whose own spelling (`WaitingModel`) is a third one. A run line that said
    /// `waitingmodel` would be the same fact in a second shape, which is exactly what a reader cannot compare.
    /// </para>
    /// </summary>
    internal static string FoldName(CompanionDisplay display) => display switch
    {
        CompanionDisplay.Connecting => "connecting",
        CompanionDisplay.WaitingModel => "waiting_model",
        CompanionDisplay.Idle => "idle",
        CompanionDisplay.Thinking => "thinking",
        CompanionDisplay.Acting => "acting",
        CompanionDisplay.Attention => "attention",
        _ => throw new ArgumentOutOfRangeException(nameof(display), display, null),
    };
    /// <summary>
    /// The one line the capsule shows.
    ///
    /// <paramref name="companionName"/> names her in the states that say what she is doing; it is never the whole line,
    /// because a bare name would not say whether she is reachable.
    /// </summary>
    internal static string Resolve(
        CompanionDisplay display,
        string reason,
        string companionName,
        string? locale)
    {
        bool zh = string.Equals(locale, "zh-CN", StringComparison.Ordinal);
        string name = string.IsNullOrWhiteSpace(companionName) ? (zh ? "搭档" : "Companion") : companionName;
        // A TABLE, not a switch: every sentence is one row keyed by the pair it belongs to, so a new state or reason is a row
        // and never another branch inside a method that has to stay readable at a glance.
        (string Zh, string En) row = (display, reason) switch
        {
            (CompanionDisplay.Connecting, _) => ("正在接入农场…", "Joining the farm…"),
            (CompanionDisplay.WaitingModel, _) => ("已连上，等待模型…", "Connected. Waiting for the model…"),
            (CompanionDisplay.Idle, _) => ($"{name} · 在线", $"{name} · online"),
            (CompanionDisplay.Thinking, _) => ($"{name} · 思考中…", $"{name} · thinking…"),
            (CompanionDisplay.Acting, _) => ($"{name} · 行动中…", $"{name} · acting…"),
            (CompanionDisplay.Attention, _) => AttentionRow(reason, zh, name),
            _ => throw new ArgumentOutOfRangeException(nameof(display), display, null),
        };
        return zh ? row.Zh : row.En;
    }

    /// <summary>
    /// The red family: one sentence per reason, in both locales.
    ///
    /// <para>
    /// It does NOT claim to know why she is absent for `join_timed_out`: this half only knows that a bound companion has not
    /// arrived, and the one action that can fix it lives in the panel.
    /// </para>
    /// </summary>
    private static (string Zh, string En) AttentionRow(string reason, bool zh, string name) => reason switch
    {
        CompanionStatusProtocol.PeerDisconnectedReason => ("已离线，请回面板重连", "Offline. Reconnect from the panel"),
        CompanionStatusProtocol.ProviderErrorReason => ("模型暂时不可用", "The model is unavailable"),
        CompanionStatusProtocol.TerminatedReason => ("这一轮已经结束", "This run has ended"),
        CompanionStatusProtocol.StaleHeartbeatReason => ("连接响应异常", "Not answering"),
        CompanionStatusProtocol.JoinTimedOutReason => ("搭档还没进来，回面板看看", "She hasn't joined yet. Check the panel"),
        _ => (zh ? $"{name} · 状态未知" : $"{name} · state unknown", zh ? $"{name} · 状态未知" : $"{name} · state unknown"),
    };

    /// <summary>The dot's colour, as the folded state's own promise rather than a per-state table of its own.</summary>
    internal static Microsoft.Xna.Framework.Color DotColor(CompanionDisplay display) => display switch
    {
        CompanionDisplay.Connecting => new Microsoft.Xna.Framework.Color(226, 198, 92),
        CompanionDisplay.WaitingModel => new Microsoft.Xna.Framework.Color(226, 168, 52),
        CompanionDisplay.Idle => new Microsoft.Xna.Framework.Color(104, 190, 96),
        CompanionDisplay.Thinking => new Microsoft.Xna.Framework.Color(120, 190, 235),
        CompanionDisplay.Acting => new Microsoft.Xna.Framework.Color(92, 196, 172),
        CompanionDisplay.Attention => new Microsoft.Xna.Framework.Color(214, 88, 78),
        _ => throw new ArgumentOutOfRangeException(nameof(display), display, null),
    };
}
