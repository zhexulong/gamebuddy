using System;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Every cross-connection frame-ordering receiver in this assembly, discovered by REFLECTION and exercised through one
/// shared behavioural contract (restart after drop with a lower generation, same-epoch stale refusal, and closed reasons).
/// </summary>
public sealed class EpochOrderedReceiverContractTests
{
    private static readonly Type[] ReceiverTypes = typeof(IEpochOrderedReceiver).Assembly.GetTypes()
        .Where(type => typeof(IEpochOrderedReceiver).IsAssignableFrom(type) && type is { IsAbstract: false, IsInterface: false })
        .OrderBy(type => type.Name, StringComparer.Ordinal)
        .ToArray();

    [Fact]
    public void TheAssemblyDeclaresAtLeastOneEpochOrderedReceiverAndThisOneIsAmongThem()
    {
        ReceiverTypes.Should().NotBeEmpty("a population of zero receivers would satisfy every contract property");
        ReceiverTypes.Select(type => type.Name).Should().Contain(nameof(CompanionStatusBoard));
    }

    [Fact]
    public void EveryEpochOrderedReceiverAcceptsARestartedLowerGenerationAndRejectsMalformedOrStaleFrames()
    {
        foreach (Type type in ReceiverTypes)
        {
            var receiver = (IEpochOrderedReceiver)Activator.CreateInstance(type, nonPublic: true)!;
            AssertReceiverContract(receiver, type.Name);
        }
    }

    private static void AssertReceiverContract(IEpochOrderedReceiver receiver, string name)
    {
        long now = 10_000;
        receiver.TryApplySemantic(
                new CompanionStatusMessage(1, 1, CompanionStatusProtocol.ProviderError, string.Empty, CompanionStatusProtocol.MaximumTtlMs),
                now,
                out string mismatchReason)
            .Should().BeFalse($"{name} must reject provider_error without its required reason key");
        mismatchReason.Should().Be("companion_status_reason_mismatch");

        long highGeneration = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        receiver.TryApplySemantic(
                new CompanionStatusMessage(highGeneration, 1, CompanionStatusProtocol.Thinking, string.Empty, CompanionStatusProtocol.MaximumTtlMs),
                now,
                out string absentReason)
            .Should().BeFalse($"{name} must reject semantic frames before Connected");
        absentReason.Should().Be("companion_status_peer_absent");

        receiver.SetConnection(CompanionConnection.Connected, now);
        receiver.TryApplySemantic(
                new CompanionStatusMessage(highGeneration, 1, CompanionStatusProtocol.Thinking, string.Empty, CompanionStatusProtocol.MaximumTtlMs),
                now,
                out string firstReason)
            .Should().BeTrue($"{name} should accept the first frame of epoch 1 ({firstReason})");

        receiver.TryApplySemantic(
                new CompanionStatusMessage(1, 1, CompanionStatusProtocol.Thinking, string.Empty, CompanionStatusProtocol.MaximumTtlMs),
                now + 10,
                out string staleReason)
            .Should().BeFalse($"{name} must reject a lower generation inside the same connection epoch");
        staleReason.Should().Be("companion_status_stale");

        receiver.SetConnection(CompanionConnection.Disconnected, now + 20);
        receiver.SetConnection(CompanionConnection.Connected, now + 30);
        receiver.TryApplySemantic(
                new CompanionStatusMessage(1, 1, CompanionStatusProtocol.Thinking, string.Empty, CompanionStatusProtocol.MaximumTtlMs),
                now + 30,
                out string restartedReason)
            .Should().BeTrue($"{name} must accept generation 1 as the first frame of a new physical connection epoch ({restartedReason})");

        receiver.TryApplySemantic(
                new CompanionStatusMessage(1, 1, CompanionStatusProtocol.Idle, string.Empty, CompanionStatusProtocol.MaximumTtlMs),
                now + 40,
                out string replayReason)
            .Should().BeFalse($"{name} must refuse duplicate sequence inside the new connection epoch");
        replayReason.Should().Be("companion_status_stale");
    }
}
