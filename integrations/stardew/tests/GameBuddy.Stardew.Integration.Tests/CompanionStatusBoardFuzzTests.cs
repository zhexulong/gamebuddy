using System;
using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A seeded sequence fuzzer over the capsule's state machine.
///
/// <p>
/// WHY THIS EXISTS. Every defect this lane has paid for was an INTERLEAVING nobody wrote a test for: the debounce that
/// could not elapse because nothing ticked, the generation floor that refused a restarted client's first frame, the
/// terminal state that expired into silence, the provider failure whose second occurrence left a green dot. Hand-written
/// happy paths never meet those orders, and a live run meets one of them per night. A thousand seeded steps meet them all
/// in milliseconds, deterministically, and assert the properties instead of the scenarios.
/// </p>
///
/// <p>
/// THE PROPERTIES ARE ABSOLUTE, so they survive any change to the fold, the debounce or the wire:
/// </p>
/// <list type="number">
/// <item>a disconnected board never claims she is idle or busy;</item>
/// <item>an idle conclusion never expires into `stale_heartbeat` however long the clock runs;</item>
/// <item>an in-progress claim with no refresh reaches attention on the clock alone;</item>
/// <item>a frame of the accepted generation lifts a stale conclusion;</item>
/// <item>no frame this fuzzer builds is EVER refused for its shape - and a frame from the generation a reconnect left
/// behind is refused as stale, not silently taken.</item>
/// </list>
///
/// <p>
/// THE FIFTH PROPERTY IS THE ONE THAT WAS MISSING. The first version of this file fed `provider_error` and `terminated` an
/// empty reason key, and \`IsWellFormed\` refuses those by name - so two of the six states were silently dropped at the
/// board's door for the whole run and the fuzzer never exercised them (measured by review 2026-12-06). A frame this file
/// builds is now asserted to be well formed and, when the board is connected, to be taken.
/// </p>
public sealed class CompanionStatusBoardFuzzTests
{
    private const long StepMs = 40;

    /// <summary>The primitives the machine actually accepts, and nothing invented beyond them.</summary>
    private enum Primitive
    {
        PeerConnected,
        PeerDisconnected,
        AwaitFarmhand,
        SemanticWaitingModel,
        SemanticThinking,
        SemanticActing,
        SemanticIdle,
        SemanticProviderError,
        SemanticTerminated,
        AdvanceMs,
        RestartClient,
        LateOldGeneration,
    }

    private static readonly Primitive[] Primitives = Enum.GetValues<Primitive>();

    [Theory]
    [InlineData(1)]
    [InlineData(7)]
    [InlineData(20261206)]
    [InlineData(99991)]
    public void EveryInterleavingOfTheCapsulesPrimitivesKeepsItsProperties(int seed)
    {
        Random random = new(seed);
        // The generation a restarted client stamps: a clock-seeded base, as `LocalPipeBridge` now numbers its connections.
        long generation = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        long previousGeneration = -1;
        long sequence = 0;
        long previousSequence = -1;
        long now = 1_000_000;
        CompanionConnection connection = CompanionConnection.AwaitingFarmhand;
        CompanionStatusBoard board = new();
        board.SetConnection(connection, now);

        for (int step = 0; step < 1_000; step++)
        {
            Primitive primitive = Primitives[random.Next(Primitives.Length)];
            string? reasonCode = null;
            bool applied = false;
            switch (primitive)
            {
                case Primitive.PeerConnected:
                    connection = CompanionConnection.Connected;
                    board.SetConnection(connection, now);
                    break;
                case Primitive.PeerDisconnected:
                    connection = CompanionConnection.Disconnected;
                    previousGeneration = -1;
                    board.SetConnection(connection, now);
                    break;
                case Primitive.AwaitFarmhand:
                    connection = CompanionConnection.AwaitingFarmhand;
                    previousGeneration = -1;
                    board.SetConnection(connection, now);
                    break;
                case Primitive.RestartClient:
                    ApplyRestartClient(
                        board,
                        random,
                        now,
                        connection,
                        ref generation,
                        ref previousGeneration,
                        ref previousSequence,
                        ref sequence);
                    break;
                case Primitive.LateOldGeneration:
                    if (previousGeneration < 0) break;
                    applied = board.TryApplySemantic(
                        Message(previousGeneration, Math.Max(previousSequence, 1), Primitive.SemanticThinking),
                        now,
                        out reasonCode);
                    break;
                case Primitive.SemanticWaitingModel:
                case Primitive.SemanticThinking:
                case Primitive.SemanticActing:
                case Primitive.SemanticIdle:
                case Primitive.SemanticProviderError:
                case Primitive.SemanticTerminated:
                    sequence++;
                    applied = board.TryApplySemantic(Message(generation, sequence, primitive), now, out reasonCode);
                    break;
                case Primitive.AdvanceMs:
                    now += StepMs * (1 + random.Next(90));
                    board.Tick(now);
                    break;
            }

            string where = $"seed={seed};step={step};primitive={primitive};generation={generation};sequence={sequence}";
            AssertStepInvariants(
                board,
                primitive,
                reasonCode,
                applied,
                generation,
                connection,
                ref sequence,
                ref now,
                where);
        }
    }

    /// <summary>
    /// A SUB-TTL BURST: the six states arrive in quick succession, each inside the last one's lifetime, and the capsule must
    /// follow them without ever claiming a silence that did not happen.
    ///
    /// <p>
    /// MEASURED BY REVIEW 2026-12-06: the fuzzer sampled time in big steps, which covers "the clock ran past a lifetime" but not
    /// the race that actually happens - a turn that goes `waiting_model` -> `thinking` -> `acting` -> `idle` inside one
    /// lifetime, where a board that expired on arrival order would draw `stale_heartbeat` over a companion who never paused.
    /// </p>
    /// </summary>
    [Theory]
    [InlineData(3)]
    [InlineData(11)]
    public void ABurstOfStatesInsideOneLifetimeNeverReadsAsSilence(int seed)
    {
        Random random = new(seed);
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, 0);
        long now = 0;
        long sequence = 0;
        long generation = 7;

        // Ten bursts; each state arrives a few milliseconds after the last, far inside the lifetime it inherits.
        for (int burst = 0; burst < 10; burst++)
        {
            foreach (Primitive state in new[]
                     {
                         Primitive.SemanticWaitingModel,
                         Primitive.SemanticThinking,
                         Primitive.SemanticActing,
                         Primitive.SemanticIdle,
                     })
            {
                now += 1 + random.Next(20);
                sequence++;
                board.TryApplySemantic(Message(generation, sequence, state), now, out string reason).Should().BeTrue(
                    $"a state inside the previous one's lifetime is still a fact ({state}: {reason})");
                board.Tick(now);
                board.DisplayedReason.Should().NotBe(
                    CompanionStatusProtocol.StaleHeartbeatReason,
                    $"nothing was silent, so nothing may read as silence (burst={burst}; state={state})");
            }
        }
    }

    /// <summary>
    /// AND THE OTHER HALF, SAMPLED SEPARATELY: with no refresh at all, the same machine must expire on the clock alone. Keeping
    /// the two in one property is what let the first version pass without ever reaching the expiry path.
    /// </summary>
    [Fact]
    public void ASingleInProgressClaimExpiresWhenNothingRefreshesIt()
    {
        CompanionStatusBoard board = new();
        board.SetConnection(CompanionConnection.Connected, 0);
        board.TryApplySemantic(Message(7, 1, Primitive.SemanticThinking), 0, out _).Should().BeTrue();
        board.Tick(CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.Thinking);

        board.Tick(CompanionStatusProtocol.MaximumTtlMs + CompanionStatusProtocol.StateDebounceMs);
        board.Displayed.Should().Be(CompanionDisplay.Attention, "an unrefreshed claim is not work, it is silence");
        board.DisplayedReason.Should().Be(CompanionStatusProtocol.StaleHeartbeatReason);
    }

    private static void ApplyRestartClient(
        CompanionStatusBoard board,
        Random random,
        long now,
        CompanionConnection connection,
        ref long generation,
        ref long previousGeneration,
        ref long previousSequence,
        ref long sequence)
    {
        if (connection == CompanionConnection.Connected && random.Next(2) == 1)
        {
            // SAME-EPOCH PIPE RECONNECT: the SMAPI peer stays in the lobby and `LocalPipeBridge` advances its generation.
            previousGeneration = sequence > 0 ? generation : -1;
            previousSequence = sequence;
            generation = Math.Max(generation + 1, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            sequence = 0;
            return;
        }
        // CROSS-EPOCH PEER RESTART: the lobby drops and rejoins (`connectionEpoch++`), so a smaller counter (1) is accepted.
        previousGeneration = -1;
        previousSequence = -1;
        generation = 1;
        sequence = 0;
        if (connection == CompanionConnection.Connected)
        {
            board.SetConnection(CompanionConnection.Disconnected, now);
            board.SetConnection(CompanionConnection.Connected, now);
        }
    }

    private static void AssertStepInvariants(
        CompanionStatusBoard board,
        Primitive primitive,
        string? reasonCode,
        bool applied,
        long generation,
        CompanionConnection connection,
        ref long sequence,
        ref long now,
        string where)
    {
        reasonCode.Should().NotBe(
            "companion_status_reason_mismatch",
            $"a frame this fuzzer built must carry the reason its state requires ({where})");
        if (applied) reasonCode.Should().Be("accepted");
        if (primitive == Primitive.LateOldGeneration && connection == CompanionConnection.Connected && reasonCode is not null)
            reasonCode.Should().Be("companion_status_stale",
                $"a same-epoch frame from an older generation must be refused as stale ({where})");
        if (connection == CompanionConnection.Disconnected)
            board.Displayed.Should().Be(CompanionDisplay.Attention, $"a dropped peer cannot read as idle or busy ({where})");
        if (connection != CompanionConnection.Connected) return;
        if (board.SemanticState == CompanionStatusProtocol.Idle)
        {
            long farFuture = now + CompanionStatusProtocol.MaximumTtlMs * 4;
            board.Tick(farFuture);
            board.DisplayedReason.Should().NotBe(CompanionStatusProtocol.StaleHeartbeatReason, $"idle is a conclusion, not a heartbeat ({where})");
            now = farFuture;
        }
        if (IsInProgress(board.SemanticState))
        {
            long expired = now + CompanionStatusProtocol.MaximumTtlMs + CompanionStatusProtocol.StateDebounceMs;
            board.Tick(expired);
            board.Displayed.Should().Be(CompanionDisplay.Attention, $"a silent in-progress claim must expire into attention, not stay busy ({where})");
            now = expired;
        }
        if (board.DisplayedReason == CompanionStatusProtocol.StaleHeartbeatReason)
        {
            sequence++;
            board.TryApplySemantic(Message(generation, sequence, Primitive.SemanticThinking), now, out _)
                .Should().BeTrue($"a frame newer than anything taken is accepted ({where})");
            board.Tick(now + CompanionStatusProtocol.StateDebounceMs);
            board.DisplayedReason.Should().NotBe(CompanionStatusProtocol.StaleHeartbeatReason,
                $"and it lifts the stale conclusion instead of leaving the capsule locked ({where})");
            now += CompanionStatusProtocol.StateDebounceMs;
        }
    }

    private static bool IsInProgress(string? claim) =>
        claim is CompanionStatusProtocol.WaitingModel or CompanionStatusProtocol.Thinking or CompanionStatusProtocol.Acting;

    /// <summary>
    /// The exact frame the Host sends for one primitive, with the reason key its state REQUIRES.
    ///
    /// `provider_error` and `terminated` carry a non-empty `ReasonKey` because `IsWellFormed` refuses them without it - the
    /// omission that let the first version of this fuzzer skip both states entirely.
    /// </summary>
    private static CompanionStatusMessage Message(long generation, long sequence, Primitive primitive) => primitive switch
    {
        Primitive.SemanticWaitingModel => new(generation, sequence, CompanionStatusProtocol.WaitingModel, string.Empty, CompanionStatusProtocol.MaximumTtlMs),
        Primitive.SemanticThinking => new(generation, sequence, CompanionStatusProtocol.Thinking, string.Empty, CompanionStatusProtocol.MaximumTtlMs),
        Primitive.SemanticActing => new(generation, sequence, CompanionStatusProtocol.Acting, string.Empty, CompanionStatusProtocol.MaximumTtlMs),
        Primitive.SemanticIdle => new(generation, sequence, CompanionStatusProtocol.Idle, string.Empty, CompanionStatusProtocol.MaximumTtlMs),
        Primitive.SemanticProviderError => new(generation, sequence, CompanionStatusProtocol.ProviderError, CompanionStatusProtocol.ProviderErrorReason, CompanionStatusProtocol.MaximumTtlMs),
        _ => new(generation, sequence, CompanionStatusProtocol.Terminated, CompanionStatusProtocol.TerminatedReason, CompanionStatusProtocol.MaximumTtlMs),
    };
}
