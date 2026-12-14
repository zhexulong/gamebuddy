using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// An observe frame's members are all OPTIONAL, and these pin that: the defect they close is `observe_request` being decoded
/// with no payload names at all, which made every non-empty payload `invalid_envelope` - `{light:true}` on every body ask
/// since the light path was written, and `{asker}` in round `multiplayer-loop-b7f5d9c5`, which killed that run at its first
/// observe and then timed out waiting for a reply that could never come.
/// </summary>
public sealed class ObserveEnvelopeMembersTests
{
    private static readonly BridgeScope Scope = new("stardew", "save_1", "world_1", "player_1", "companion_1");

    private static string Serialize(BridgeObserveRequest payload)
    {
        var envelope = new BridgeEnvelope<BridgeObserveRequest>(
            1, "msg_1", "corr_1", 1000L, Scope, "observe_request", payload);
        Assert.True(BridgeProtocol.TrySerialize(envelope, out string json, out string reason), reason);
        return json;
    }

    [Fact]
    public void AnEmptyPayloadIsStillAWholeObserveRequest()
    {
        string json = Serialize(new BridgeObserveRequest());
        Assert.True(
            BridgeProtocol.TryDeserializeInboundOptional(
                json, "observe_request", out BridgeEnvelope<BridgeObserveRequest>? request, out string reason, "light", "asker"),
            reason);
        Assert.False(request!.Payload.Light);
        Assert.Null(request.Payload.Asker);
    }

    [Fact]
    public void ALightAskReachesTheGameAtAll()
    {
        // The one that never worked: the Mod refused `{light:true}` as `invalid_envelope` while the dispatch span kept
        // saying `light=true`, because that tag is written before validation.
        string json = Serialize(new BridgeObserveRequest(Light: true));
        Assert.True(
            BridgeProtocol.TryDeserializeInboundOptional(
                json, "observe_request", out BridgeEnvelope<BridgeObserveRequest>? request, out string reason, "light", "asker"),
            reason);
        Assert.True(request!.Payload.Light);
    }

    [Fact]
    public void BothMembersTravelTogether()
    {
        string json = Serialize(new BridgeObserveRequest(Light: true, Asker: "pump_aged"));
        Assert.True(
            BridgeProtocol.TryDeserializeInboundOptional(
                json, "observe_request", out BridgeEnvelope<BridgeObserveRequest>? request, out string reason, "light", "asker"),
            reason);
        Assert.True(request!.Payload.Light);
        Assert.Equal("pump_aged", request.Payload.Asker);
        Assert.Equal("pump_aged", request.Payload.AskerOrUndeclared());
    }

    [Fact]
    public void AMemberTheContractDoesNotNameIsRefusedByName()
    {
        string json = Serialize(new BridgeObserveRequest(Light: true)).Replace("\"light\"", "\"unexpectedMember\"", System.StringComparison.Ordinal);
        Assert.False(
            BridgeProtocol.TryDeserializeInboundOptional(
                json, "observe_request", out BridgeEnvelope<BridgeObserveRequest>? _, out string reason, "light", "asker"));
        Assert.Equal("invalid_envelope", reason);
    }

    [Fact]
    public void AnAskerTheContractDoesNotNameIsReportedRatherThanRefused()
    {
        // The vocabulary is closed by the schema, but a wrong word must never cost a run its bridge - the label is still
        // worth recording, so the frame is admitted and the asker reads `undeclared`.
        string json = Serialize(new BridgeObserveRequest(Asker: "not_a_declared_asker"));
        Assert.True(
            BridgeProtocol.TryDeserializeInboundOptional(
                json, "observe_request", out BridgeEnvelope<BridgeObserveRequest>? request, out string reason, "light", "asker", "knownSpatialRevision"),
            reason);
        Assert.Equal("undeclared", request!.Payload.AskerOrUndeclared());
    }

    [Fact]
    public void KnownSpatialRevisionTravelsWithLightObserveRequest()
    {
        string json = Serialize(new BridgeObserveRequest(Light: true, Asker: "launcher", KnownSpatialRevision: 17));
        Assert.True(
            BridgeProtocol.TryDeserializeInboundOptional(
                json, "observe_request", out BridgeEnvelope<BridgeObserveRequest>? request, out string reason, "light", "asker", "knownSpatialRevision"),
            reason);
        Assert.True(request!.Payload.Light);
        Assert.Equal("launcher", request.Payload.Asker);
        Assert.Equal(17L, request.Payload.KnownSpatialRevision);
    }
}
