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
/// <item>a connected board whose peer sends a fresh frame never stays on a stale conclusion;</item>
/// <item>an idle conclusion never expires into `stale_heartbeat` however long the clock runs;</item>
/// <item>an in-progress claim with no refresh reaches attention on the clock alone.</item>
/// </list>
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
        long sequence = 0;
        long now = 1_000_000;
        CompanionConnection connection = CompanionConnection.AwaitingFarmhand;

        CompanionStatusBoard board = new();
        board.SetConnection(connection, now);

        for (int step = 0; step < 1_000; step++)
        {
            Primitive primitive = Primitives[random.Next(Primitives.Length)];
            switch (primitive)
            {
                case Primitive.PeerConnected:
                    connection = CompanionConnection.Connected;
                    board.SetConnection(connection, now);
                    break;
                case Primitive.PeerDisconnected:
                    connection = CompanionConnection.Disconnected;
                    board.SetConnection(connection, now);
                    break;
                case Primitive.AwaitFarmhand:
                    connection = CompanionConnection.AwaitingFarmhand;
                    board.SetConnection(connection, now);
                    break;
                case Primitive.RestartClient:
                    // A NEW PROCESS: its own base generation and its own sequence, while the receiver keeps its floor.
                    generation = Math.Max(generation + 1, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    sequence = 0;
                    break;
                case Primitive.SemanticWaitingModel:
                case Primitive.SemanticThinking:
                case Primitive.SemanticActing:
                case Primitive.SemanticIdle:
                case Primitive.SemanticProviderError:
                case Primitive.SemanticTerminated:
                    sequence++;
                    board.TryApplySemantic(
                        new CompanionStatusMessage(
                            generation,
                            sequence,
                            StateOf(primitive),
                            string.Empty,
                            CompanionStatusProtocol.MaximumTtlMs),
                        now,
                        out _);
                    break;
                case Primitive.AdvanceMs:
                    now += StepMs * (1 + random.Next(90));
                    board.Tick(now);
                    break;
            }

            string where = $"seed={seed};step={step};primitive={primitive};generation={generation};sequence={sequence}";

            // 1. A DISCONNECTED BOARD NEVER CLAIMS SHE IS WORKING. The physical half is the one fact that cannot be argued
            // with, and a green dot over a dropped peer is the false picture this channel exists to remove.
            if (connection == CompanionConnection.Disconnected)
                board.Displayed.Should().Be(CompanionDisplay.Attention,
                    $"a dropped peer cannot read as idle or busy ({where})");

            // 2. AN IDLE CONCLUSION NEVER EXPIRES INTO SILENCE. Standing still is not evidence against her.
            if (connection == CompanionConnection.Connected && board.SemanticState == CompanionStatusProtocol.Idle)
            {
                long farFuture = now + CompanionStatusProtocol.MaximumTtlMs * 4;
                board.Tick(farFuture);
                board.DisplayedReason.Should().NotBe(CompanionStatusProtocol.StaleHeartbeatReason,
                    $"idle is a conclusion, not a heartbeat ({where})");
                now = farFuture;
            }

            // 3. AN IN-PROGRESS CLAIM WITH NO REFRESH REACHES ATTENTION ON THE CLOCK ALONE - the property that proves a
            // production tick exists at all, because nothing else moved this board.
            if (connection == CompanionConnection.Connected && IsInProgress(board.SemanticState))
            {
                long expired = now + CompanionStatusProtocol.MaximumTtlMs + CompanionStatusProtocol.StateDebounceMs;
                board.Tick(expired);
                board.Displayed.Should().Be(CompanionDisplay.Attention,
                    $"a silent in-progress claim must expire into attention, not stay busy ({where})");
                now = expired;
            }

            // 4. AND A FRESH FRAME OF THE ACCEPTED GENERATION LIFTS THAT CONCLUSION, so a reconnect or a new turn is never
            // locked out by a floor the receiver raised (the restarted-client defect, from the receiver's side).
            if (connection == CompanionConnection.Connected
                && board.DisplayedReason == CompanionStatusProtocol.StaleHeartbeatReason)
            {
                sequence++;
                board.TryApplySemantic(
                    new CompanionStatusMessage(
                        generation,
                        sequence,
                        CompanionStatusProtocol.Thinking,
                        string.Empty,
                        CompanionStatusProtocol.MaximumTtlMs),
                    now,
                    out _)
                    .Should().BeTrue($"a frame newer than anything taken is accepted ({where})");
                board.Tick(now + CompanionStatusProtocol.StateDebounceMs);
                board.DisplayedReason.Should().NotBe(CompanionStatusProtocol.StaleHeartbeatReason,
                    $"and it lifts the stale conclusion instead of leaving the capsule locked ({where})");
                now += CompanionStatusProtocol.StateDebounceMs;
            }
        }
    }

    private static bool IsInProgress(string? claim) =>
        claim is CompanionStatusProtocol.WaitingModel or CompanionStatusProtocol.Thinking or CompanionStatusProtocol.Acting;

    private static string StateOf(Primitive primitive) => primitive switch
    {
        Primitive.SemanticWaitingModel => CompanionStatusProtocol.WaitingModel,
        Primitive.SemanticThinking => CompanionStatusProtocol.Thinking,
        Primitive.SemanticActing => CompanionStatusProtocol.Acting,
        Primitive.SemanticIdle => CompanionStatusProtocol.Idle,
        Primitive.SemanticProviderError => CompanionStatusProtocol.ProviderError,
        _ => CompanionStatusProtocol.Terminated,
    };
}
