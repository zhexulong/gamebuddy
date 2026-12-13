using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using StardewModdingAPI;

namespace GameBuddy.Stardew;

public sealed partial class ModEntry
{
    private string? HandleObserve(ScreenEmbodimentState state, long generation, string json)
    {
        if (!BridgeProtocol.TryDeserializeInboundOptional(json, "observe_request", out BridgeEnvelope<BridgeObserveRequest>? request, out _, "light", "asker", "knownSpatialRevision")
            || request is null)
            return this.SerializeError(state, null, "invalid_envelope");
        if (!state.BridgeSession!.TryObserve(
                generation,
                request,
                out BridgeEnvelope<BridgeSnapshot>? snapshotReply,
                out BridgeEnvelope<BridgeSnapshotDelta>? deltaReply,
                out string reasonCode)
            || (snapshotReply is null && deltaReply is null))
            return this.SerializeError(state, request.CorrelationId, reasonCode);
        if (deltaReply is not null)
            return this.TrySerializeEnvelope(state, request.CorrelationId, deltaReply);
        return this.TrySerializeEnvelope(state, request.CorrelationId, snapshotReply!);
    }

    private string? TrySerializeEnvelope<TResponse>(ScreenEmbodimentState state, string? correlationId, BridgeEnvelope<TResponse> response)
    {
        if (BridgeProtocol.TrySerialize(response, out string json, out string serializeReason))
            return json;
        this.Monitor?.Log($"GameBuddy bridge response serialization failed: reason={serializeReason}; type={response.Type}; frameBytes={BridgeProtocol.LastFrameSizeBytes}", LogLevel.Error);
        return this.SerializeError(state, correlationId, "response_serialization_failed");
    }
}
