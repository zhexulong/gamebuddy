using FluentAssertions;
using GameBuddy.Stardew;
using GameBuddy.Stardew.Core.Models;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The Host-human-to-Farmhand control message, and the replay guard in front of it. A line the bound Host player typed
/// crosses one SMAPI ModMessage and becomes player input on the Farmhand's side, so each of these decides whether a
/// frame is that message at all: a foreign scope, a wordless or oversized line, a STOP carrying words, or a control
/// identity the session already spent would otherwise be believed a second time.
/// </summary>
public sealed class PlayerControlProtocolTests
{
    private static readonly BridgeScope BoundScope = new("stardew", "save", "world", "farmhand", "companion");

    private static PlayerControlModMessage Message(string kind, string? text) =>
        new("message_1", "host", BoundScope, kind, "control_1", "source_1", text, "en-US");

    [Fact]
    public void BoundedPlayerInputIsTheOnlyAcceptedInputMessage()
    {
        PlayerControlProtocol.IsValid(Message(PlayerControlProtocol.PlayerInput, "Head to the mine."), out string accepted)
            .Should().BeTrue(accepted);
        PlayerControlProtocol.IsValid(Message(PlayerControlProtocol.PlayerInput, ""), out _)
            .Should().BeFalse("a wordless line is not player input");
        PlayerControlProtocol.IsValid(Message(PlayerControlProtocol.PlayerInput, " \t"), out _)
            .Should().BeFalse("a whitespace line is not player input");
        PlayerControlProtocol.IsValid(
                Message(PlayerControlProtocol.PlayerInput, "Head to the mine.") with
                {
                    Scope = BoundScope with { IntegrationId = "other" },
                },
                out _)
            .Should().BeFalse("a scope that names another integration must fail closed");
    }

    [Fact]
    public void ATextFreeStopAllIsTheOnlyAcceptedStopMessage()
    {
        PlayerControlProtocol.IsValid(Message(PlayerControlProtocol.StopAll, null), out string accepted)
            .Should().BeTrue(accepted, "a text-free stop_all is the STOP transport");
        PlayerControlProtocol.IsValid(Message(PlayerControlProtocol.StopAll, "unexpected"), out _)
            .Should().BeFalse("STOP never carries player words");
    }

    [Fact]
    public void AConsumedControlIdentityStaysRefusedForTheWholeSession()
    {
        var replay = new PlayerControlReplayGuard();
        replay.TryConsume("message_1").Should().BeTrue("the first arrival is the one this identity admits");
        replay.TryConsume("message_1").Should().BeFalse("a duplicate must be refused");

        for (int index = 0; index < 2_000; index++)
        {
            replay.TryConsume($"message_{index + 3}")
                .Should().BeTrue($"a live session's distinct control identity message_{index + 3} must be consumable");
        }

        replay.Contains("message_1")
            .Should().BeTrue("eviction would let an old authenticated STOP or player input regain authority later in the session");
    }
}
