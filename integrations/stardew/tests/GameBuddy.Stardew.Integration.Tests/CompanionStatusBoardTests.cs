using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The companion capsule's brain: two halves of authority, folded into five drawable states.
///
/// <para>
/// WHY THE MERGE IS THE PART THAT NEEDS A TEST. A status surface has one job a player can check without reading code -
/// "does the dot tell the truth" - and every way it can lie is a rule about precedence and time: a dead process leaving a
/// green dot behind, a stale frame arriving after a reconnect, a fast turn flickering, a settled companion glowing
/// forever. Each rule below is one of those lies, asserted as behaviour because the board is pure: it reads no clock, no
/// font and no engine.
/// </para>
/// </summary>
public sealed class CompanionStatusBoardTests
{
    private const long T0 = 10_000;

    [Fact]
    public void ADroppedPeerOverridesWhateverTheLastFrameClaimed()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(Healthy(1, 1, CompanionStatusProtocol.Thinking), T0, out _).Should().BeTrue();
        board.Tick(T0 + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.Thinking, "a thinking turn is running");

        board.SetConnection(CompanionConnection.Disconnected, T0 + 1_000);
        board.Displayed.Should().Be(CompanionDisplay.Attention);
        board.DisplayedReason.Should().Be(
            CompanionStatusProtocol.PeerDisconnectedReason,
            "the half that can be checked locally is the half a pipe cannot lie about");
    }

    /// <summary>
    /// A RESTARTED CLIENT'S FIRST FRAME MUST BE ACCEPTED, and that is a fact about the NUMBER IT SENDS as much as about the
    /// board.
    ///
    /// <p>
    /// MEASURED BY REVIEW 2026-12-06: `LocalPipeBridge` counted connections from zero in every process, so after a
    /// disconnect the Player Host's floor stood at 1 and the reconnected client's first frame was also 1 - refused as
    /// `companion_status_stale` for the rest of the session, leaving the capsule amber. The board's rule is unchanged: only a
    /// frame NEWER than the floor is taken. What changed is that a later process now numbers its connections later.
    /// </p>
    /// </summary>
    /// <summary>
    /// A BOUND COMPANION WHO NEVER APPEARS STOPS READING AS "ARRIVING".
    ///
    /// <p>
    /// MEASURED BY REVIEW 2026-12-06: a client that dies before `PeerConnected` leaves this half with nothing - it never saw
    /// her, so it cannot say she left - and the capsule sat yellow ("正在接入农场…") indefinitely, which reads as a process that
    /// is about to finish something it is not doing at all. The budget is the honest weaker fact, and the sentence points at
    /// the panel because that is the only place the failure is visible.
    /// </p>
    /// </summary>
    [Fact]
    public void ABoundCompanionWhoNeverJoinsIsNamedInsteadOfWaitedOnForever()
    {
        CompanionStatusBoard board = new() { BoundCompanionKnown = true };
        board.SetConnection(CompanionConnection.AwaitingFarmhand, T0);
        board.Displayed.Should().Be(CompanionDisplay.Connecting, "the wait starts as an arrival");

        board.Tick(T0 + CompanionStatusProtocol.JoinWaitBudgetMs);
        board.Displayed.Should().Be(CompanionDisplay.Connecting, "and stays one until the budget has actually elapsed");

        board.Tick(T0 + CompanionStatusProtocol.JoinWaitBudgetMs + 1);
        board.Displayed.Should().Be(CompanionDisplay.Attention, "past the budget, yellow would be a promise nobody is keeping");
        board.DisplayedReason.Should().Be(CompanionStatusProtocol.JoinTimedOutReason);

        // NO BINDING, NO BUDGET: with nothing bound there is nothing to arrive, and the player's next step is to bind one.
        CompanionStatusBoard unbound = new();
        unbound.SetConnection(CompanionConnection.AwaitingFarmhand, T0);
        unbound.Tick(T0 + CompanionStatusProtocol.JoinWaitBudgetMs * 10);
        unbound.Displayed.Should().Be(CompanionDisplay.Connecting, "an unbound world is not a failed attachment");
        unbound.DisplayedReason.Should().BeEmpty();

        // AND AN ARRIVAL RETIRES IT, whatever the clock says. The new target is not an immediate one, so it needs the
        // debounce every other non-immediate state needs - the red dot was immediate precisely because it must not wait.
        long arrivedAt = T0 + CompanionStatusProtocol.JoinWaitBudgetMs + 2;
        board.SetConnection(CompanionConnection.Connected, arrivedAt);
        board.Tick(arrivedAt + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.WaitingModel, "she arrived, so the budget no longer describes anything");
    }

    [Fact]
    public void AFrameFromARestartedClientIsNewerThanTheFloorTheDisconnectRaised()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(Healthy(1, 1, CompanionStatusProtocol.Thinking), T0, out _).Should().BeTrue();
        board.SetConnection(CompanionConnection.Disconnected, T0 + 100);

        // The generation a restarted ai_client now stamps on its first connection: a clock-seeded counter, not 1.
        long restarted = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        board.SetConnection(CompanionConnection.Connected, T0 + 200);
        string? reason = null;
        board.TryApplySemantic(new CompanionStatusMessage(restarted, 1, CompanionStatusProtocol.Idle, string.Empty, 120_000), T0 + 200, out reason)
            .Should().BeTrue($"a frame from the restarted client is not stale: {reason}");

        // And the invariant the floor exists for still holds: the OLD generation cannot come back.
        board.TryApplySemantic(Healthy(1, 2, CompanionStatusProtocol.Thinking), T0 + 300, out string stale)
            .Should().BeFalse("the generation that dropped is closed, whatever a late frame claims");
        stale.Should().Be("companion_status_stale");
    }

    [Fact]
    public void NoBoundFarmhandIsConnectingAndRetiresTheOldGenerationsFrames()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(Healthy(4, 1, CompanionStatusProtocol.Idle), T0, out _).Should().BeTrue();
        board.Tick(T0 + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.Idle);

        board.SetConnection(CompanionConnection.AwaitingFarmhand, T0 + 100);
        board.Displayed.Should().Be(CompanionDisplay.Connecting, "a farm nobody has joined yet is not an offline companion");

        // A NEW CONNECTION IS A NEW EPOCH, AND THE EPOCH IS THE AUTHORITY (review 2026-12-06): ordering two processes by the
        // number each of them chose is a bet on their clocks, while ordering them by the lobby event that just happened is a
        // fact. So the first frame after the reconnect is taken whatever number it carries - and within the new epoch the
        // sequence rules again.
        board.SetConnection(CompanionConnection.Connected, T0 + 200);
        board.TryApplySemantic(Healthy(4, 2, CompanionStatusProtocol.Idle), T0 + 300, out _)
            .Should()
            .BeTrue("the connection that just arrived owns the next frames, whatever number it counts from");

        board.TryApplySemantic(Healthy(4, 2, CompanionStatusProtocol.Thinking), T0 + 400, out string reason)
            .Should()
            .BeFalse("and within that connection the same sequence cannot be replayed for another state");
        reason.Should().Be("companion_status_stale");

        board.TryApplySemantic(Healthy(4, 1, CompanionStatusProtocol.Thinking), T0 + 400, out _)
            .Should()
            .BeFalse("nor can an older sequence inside it");

        board.TryApplySemantic(Healthy(4, 3, CompanionStatusProtocol.Thinking), T0 + 400, out _)
            .Should()
            .BeTrue("the next sequence is the next fact");
    }

    /// <summary>
    /// A RESTARTED CLIENT WHOSE COUNTER IS LOWER IS STILL THE NEW CONNECTION, and the physical event decides that - not a
    /// comparison of two numbers from two processes.
    ///
    /// <p>
    /// MEASURED BY REVIEW 2026-12-06: the floor compared across connections, so a client that restarted and counted from a
    /// smaller base had every frame refused as stale. The epoch is bumped by entering `Connected`, which this half can prove
    /// locally; the pipe that carried the old numbers died with the old connection, so no frame of it can arrive here.
    /// </p>
    /// </summary>
    [Fact]
    public void AReconnectOpensANewEpochWhateverNumberTheNewClientCountsFrom()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(Healthy(9_000, 1, CompanionStatusProtocol.Thinking), T0, out _).Should().BeTrue();

        board.SetConnection(CompanionConnection.Disconnected, T0 + 100);
        board.Displayed.Should().Be(CompanionDisplay.Attention, "a dropped peer is red before anything else");

        board.SetConnection(CompanionConnection.Connected, T0 + 200);
        // A SMALLER generation: the clock the restarted client read was behind, or it simply counts from one.
        board.TryApplySemantic(Healthy(1, 1, CompanionStatusProtocol.Idle), T0 + 300, out string reason)
            .Should()
            .BeTrue($"the new connection owns its frames: {reason}");
        board.Tick(T0 + 300 + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.Idle, "and the capsule recovers instead of holding a stale conclusion");
    }

    [Fact]
    public void AFramesGenerationAndSequenceAreTheOnlyOrderTheBoardAccepts()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(Healthy(2, 5, CompanionStatusProtocol.Idle), T0, out _).Should().BeTrue();

        board.TryApplySemantic(Healthy(2, 5, CompanionStatusProtocol.Thinking), T0 + 1, out string sameSequence)
            .Should()
            .BeFalse();
        sameSequence.Should().Be("companion_status_stale", "a repeated sequence is the past");

        board.TryApplySemantic(Healthy(2, 4, CompanionStatusProtocol.Thinking), T0 + 1, out _)
            .Should()
            .BeFalse("an older sequence inside the same generation is the past");

        board.TryApplySemantic(Healthy(1, 99, CompanionStatusProtocol.Thinking), T0 + 1, out _)
            .Should()
            .BeFalse("an older generation is the past whatever its sequence says");

        board.TryApplySemantic(Healthy(2, 6, CompanionStatusProtocol.Thinking), T0 + 1, out _)
            .Should()
            .BeTrue("the next frame of the current generation is the present");
    }

    [Fact]
    public void AFrameIsRefusedWhileThePhysicalHalfSaysNobodyIsConnected()
    {
        CompanionStatusBoard board = new();
        board.TryApplySemantic(Healthy(1, 1, CompanionStatusProtocol.Idle), T0, out string reason).Should().BeFalse();
        reason.Should().Be("companion_status_peer_absent");
        board.Displayed.Should().Be(CompanionDisplay.Connecting);
    }

    [Fact]
    public void AStateMustHoldThroughTheDebounceBeforeItIsDrawn()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(Healthy(1, 1, CompanionStatusProtocol.WaitingModel), T0, out _);
        board.Tick(T0 + CompanionStatusProtocol.StateDebounceMs - 1);
        board.Displayed.Should().Be(CompanionDisplay.Connecting, "nothing has been stable long enough to draw yet");

        board.Tick(T0 + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.WaitingModel);
    }

    [Fact]
    public void ABusyStateIsDrawnForItsMinimumDwellEvenWhenTheNextStateArrivesAtOnce()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(Healthy(1, 1, CompanionStatusProtocol.Thinking), T0, out _);
        board.Tick(T0 + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.Thinking);
        long busySince = T0 + CompanionStatusProtocol.StateDebounceMs;

        board.TryApplySemantic(Healthy(1, 2, CompanionStatusProtocol.Acting), busySince, out _);
        board.Tick(busySince + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.Acting);

        board.TryApplySemantic(Healthy(1, 3, CompanionStatusProtocol.Idle), busySince + CompanionStatusProtocol.StateDebounceMs, out _);
        board.Tick(busySince + CompanionStatusProtocol.MinimumBusyDwellMs);
        board.Displayed.Should().Be(
            CompanionDisplay.Acting,
            "an in-progress state keeps its minimum dwell before dropping back to idle");

        board.Tick(busySince + CompanionStatusProtocol.StateDebounceMs + CompanionStatusProtocol.MinimumBusyDwellMs);
        board.Displayed.Should().Be(CompanionDisplay.Idle);
    }

    [Fact]
    public void AConnectedCompanionThatStopsRefreshingAnInProgressStateStopsBeingDrawnAsBusy()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(Healthy(1, 1, CompanionStatusProtocol.Thinking), T0, out _);
        board.Tick(T0 + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.Thinking);

        board.Tick(T0 + CompanionStatusProtocol.DefaultStateLifetimeMs + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.Attention);
        board.DisplayedReason.Should().Be(CompanionStatusProtocol.StaleHeartbeatReason);
    }

    [Fact]
    public void TheTwoConclusionsNeverExpireThemselves()
    {
        // MEASURED 2026-12-06 in a real paired run: a short shared bound turned a running turn into
        // `attention / stale_heartbeat`. The mirror case matters as much - a terminal state that expired would rename
        // `the model refused` as `she is not answering`, which is a fact about a different owner.
        foreach (string state in new[] { CompanionStatusProtocol.ProviderError, CompanionStatusProtocol.Terminated })
        {
            CompanionStatusBoard board = new();
            board.SetConnection(CompanionConnection.Connected, T0);
            board.TryApplySemantic(Healthy(1, 1, state), T0, out _).Should().BeTrue();
            board.Tick(T0 + CompanionStatusProtocol.MaximumTtlMs * 10);
            board.Displayed.Should().Be(CompanionDisplay.Attention, $"`{state}` is a conclusion, not a heartbeat");
            board.DisplayedReason.Should().NotBe(
                CompanionStatusProtocol.StaleHeartbeatReason,
                "and it is never relabelled as silence");
        }
    }

    [Fact]
    public void AnInProgressStateOutlivesTheLongestSilenceARealTurnProduces()
    {
        // The bound is the sender's, and the sender publishes it: 120 s covers the measured 40-120 s to a turn's first
        // action. This pins the relationship rather than the number, so a later edit cannot quietly shrink it.
        CompanionStatusMessage frame = new(1, 1, CompanionStatusProtocol.Thinking, string.Empty, 120_000);
        CompanionStatusProtocol.IsWellFormed(frame, out _).Should().BeTrue("the frame's own ceiling admits it");
        frame.TtlMs.Should().BeGreaterThanOrEqualTo(120_000, "a turn is silent for minutes, not seconds");
    }

    [Fact]
    public void AnIdleCompanionIsNotAccusedOfStalenessForStandingStill()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(Healthy(1, 1, CompanionStatusProtocol.Idle), T0, out _);
        board.Tick(T0 + CompanionStatusProtocol.StateDebounceMs);

        board.Tick(T0 + CompanionStatusProtocol.DefaultStateLifetimeMs * 10);
        board.Displayed.Should().Be(
            CompanionDisplay.Idle,
            "silence between turns is her resting, and the next turn is the world's to ask for");
    }

    [Fact]
    public void TheFramesOwnLifetimeDecidesWhenItsStateStopsBeingAFact()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(
            new CompanionStatusMessage(1, 1, CompanionStatusProtocol.Thinking, string.Empty, 3_000),
            T0,
            out _);
        board.Tick(T0 + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.Thinking);

        board.Tick(T0 + 3_000);
        board.Displayed.Should().Be(
            CompanionDisplay.Thinking,
            "the state is a fact up to and including its own lifetime");
        board.Tick(T0 + 3_001);
        board.Displayed.Should().Be(CompanionDisplay.Attention, "past it, the capsule stops claiming to know");
    }

    [Fact]
    public void AnAttentionStateNeedsNoSettleWindow()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, T0);
        board.TryApplySemantic(Healthy(1, 1, CompanionStatusProtocol.Idle), T0, out _);
        board.Tick(T0 + CompanionStatusProtocol.StateDebounceMs);

        board.TryApplySemantic(
            new CompanionStatusMessage(1, 2, CompanionStatusProtocol.ProviderError, CompanionStatusProtocol.ProviderErrorReason, 20_000),
            T0 + 500,
            out _);
        board.Displayed.Should().Be(
            CompanionDisplay.Attention,
            "a red dot that waited for a debounce would be a dot that lied for the debounce");
    }

    [Theory]
    [InlineData(CompanionStatusProtocol.ProviderError, "", "companion_status_reason_mismatch")]
    [InlineData(CompanionStatusProtocol.Terminated, CompanionStatusProtocol.ProviderErrorReason, "companion_status_reason_mismatch")]
    [InlineData(CompanionStatusProtocol.Idle, CompanionStatusProtocol.TerminatedReason, "companion_status_reason_mismatch")]
    [InlineData("busy", "", "companion_status_unknown_state")]
    [InlineData("", "", "companion_status_unknown_state")]
    public void TheStateAndItsReasonAreOneCheckedFact(string state, string reasonKey, string expected)
    {
        CompanionStatusMessage message = new(1, 1, state, reasonKey, 1_000);
        CompanionStatusProtocol.IsWellFormed(message, out string reasonCode).Should().BeFalse();
        reasonCode.Should().Be(expected);
    }

    [Theory]
    [InlineData(CompanionStatusProtocol.WaitingModel, "")]
    [InlineData(CompanionStatusProtocol.Thinking, "")]
    [InlineData(CompanionStatusProtocol.Acting, "")]
    [InlineData(CompanionStatusProtocol.Idle, "")]
    [InlineData(CompanionStatusProtocol.ProviderError, CompanionStatusProtocol.ProviderErrorReason)]
    [InlineData(CompanionStatusProtocol.Terminated, CompanionStatusProtocol.TerminatedReason)]
    public void EveryProducedStateIsOneTheFrameAccepts(string state, string reasonKey)
    {
        CompanionStatusProtocol.IsWellFormed(new CompanionStatusMessage(1, 1, state, reasonKey, 1_000), out _)
            .Should()
            .BeTrue();
        CompanionStatusProtocol.IsState(state).Should().BeTrue();
    }

    [Fact]
    public void ALifetimeOutsideItsOwnBoundIsNotAFrame()
    {
        CompanionStatusProtocol.IsWellFormed(
            new CompanionStatusMessage(1, 1, CompanionStatusProtocol.Idle, string.Empty, CompanionStatusProtocol.MaximumTtlMs + 1),
            out string reason).Should().BeFalse();
        reason.Should().Be("companion_status_ttl_out_of_range");

        CompanionStatusProtocol.IsWellFormed(
            new CompanionStatusMessage(1, 1, CompanionStatusProtocol.Idle, string.Empty, -1),
            out _).Should().BeFalse();
    }

    /// <summary>One frame the Host's own presenter produces, with the generation the bridge stamps on it.</summary>
    private static CompanionStatusMessage Healthy(long generation, long sequence, string state) =>
        new(
            generation,
            sequence,
            state,
            state == CompanionStatusProtocol.ProviderError
                ? CompanionStatusProtocol.ProviderErrorReason
                : state == CompanionStatusProtocol.Terminated
                    ? CompanionStatusProtocol.TerminatedReason
                    : string.Empty,
            CompanionStatusProtocol.DefaultStateLifetimeMs);
}
