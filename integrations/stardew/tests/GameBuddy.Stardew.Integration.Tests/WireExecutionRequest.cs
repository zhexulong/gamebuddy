using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;

namespace GameBuddy.Stardew.Tests;

/// <summary>
/// AN `execution_request` A CASE DISPATCHES, BUILT THE WAY THE MOD RECEIVES ONE: the frame is wire text and the parser is
/// the producer.
///
/// <para>
/// WHY. A case that spelled `new BridgeExecutionRequest(...)` proved its own idea of the request: the record has six
/// positional members and no validation, so a fixture could carry an argument the action does not accept on the wire and
/// still reach a handler. Measured on `collect_animal_product` (2026-12-08): the fixture passed
/// <c>expectedQualifiedItemId</c>, which that action's own declared argument list does not contain, so the case dispatched
/// a request no Host could ever send and a change to the declared list could not turn it red. Here the args and the scope
/// are the production serializer's text and the frame goes back through
/// <see cref="BridgeProtocol.TryDeserializeExecutionRequest"/>, so the parser's own exact-shape rule decides whether the
/// fixture is a request at all.
/// </para>
/// </summary>
internal static class WireExecutionRequest
{
    /// <summary>The scope a case uses when it drives a handler rather than a scope binding.</summary>
    private static readonly BridgeScope SampleScope = new("stardew", "save_01", "world_01", "player_01", "companion_01");

    /// <summary>The request <see cref="Envelope"/> carries, for a case that drives a handler or a router directly.</summary>
    public static BridgeExecutionRequest From(
        string requestId,
        string action,
        BridgeExecutionArgs args,
        string? idempotencyKey = null,
        long expectedRevision = 1,
        long? deadlineMs = null) =>
        Envelope(SampleScope, requestId, action, args, idempotencyKey, expectedRevision, deadlineMs).Payload;

    /// <summary>The envelope the Mod's inbound parser produces for this action, args and scope.</summary>
    public static BridgeEnvelope<BridgeExecutionRequest> Envelope(
        BridgeScope scope,
        string requestId,
        string action,
        BridgeExecutionArgs args,
        string? idempotencyKey = null,
        long expectedRevision = 1,
        long? deadlineMs = null)
    {
        string frame = Frame(scope, requestId, action, args, idempotencyKey, expectedRevision, deadlineMs);
        BridgeProtocol.TryDeserializeExecutionRequest(
                frame, out BridgeEnvelope<BridgeExecutionRequest>? envelope, out string reason)
            .Should().BeTrue(reason);
        return envelope!;
    }

    /// <summary>
    /// The frame text itself, for a case whose subject is the parser's OWN refusal: it hands the text to
    /// <see cref="BridgeProtocol.TryDeserializeExecutionRequest"/> and asserts the refusal it names, instead of asserting a
    /// request no wire could carry.
    /// </summary>
    public static string Frame(
        BridgeScope scope,
        string requestId,
        string action,
        BridgeExecutionArgs args,
        string? idempotencyKey = null,
        long expectedRevision = 1,
        long? deadlineMs = null)
    {
        BridgeProtocol.TrySerialize(args, out string argsJson, out string argsReason).Should().BeTrue(argsReason);
        BridgeProtocol.TrySerialize(scope, out string scopeJson, out string scopeReason).Should().BeTrue(scopeReason);
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        return $"{{\"protocolVersion\":{BridgeProtocol.Version},\"messageId\":\"msg_{requestId}\","
            + $"\"correlationId\":\"corr_{requestId}\",\"timestampMs\":{now},\"scope\":{scopeJson},"
            + "\"type\":\"execution_request\","
            + $"\"payload\":{{\"requestId\":\"{requestId}\",\"idempotencyKey\":\"{idempotencyKey ?? $"idem_{requestId}"}\","
            + $"\"action\":\"{action}\",\"args\":{argsJson},\"expectedRevision\":{expectedRevision},"
            + $"\"deadlineMs\":{deadlineMs ?? now + 30_000}}}}}";
    }
}
