using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew;

internal sealed partial class BridgeSession
{
    internal bool TryObserve(long generation, BridgeEnvelope<BridgeObserveRequest>? envelope, out BridgeEnvelope<BridgeSnapshot>? response, out string reasonCode)
    {
        response = null;
        if (!TryObserve(generation, envelope, out BridgeEnvelope<BridgeSnapshot>? snapshotResponse, out BridgeEnvelope<BridgeSnapshotDelta>? _, out reasonCode))
            return false;
        if (snapshotResponse is null)
        {
            reasonCode = "unexpected_snapshot_delta";
            return false;
        }
        response = snapshotResponse;
        return true;
    }

    internal bool TryObserve(
        long generation,
        BridgeEnvelope<BridgeObserveRequest>? envelope,
        out BridgeEnvelope<BridgeSnapshot>? snapshotResponse,
        out BridgeEnvelope<BridgeSnapshotDelta>? deltaResponse,
        out string reasonCode)
    {
        snapshotResponse = null;
        deltaResponse = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "observe_request", out reasonCode)) return false;
        if (!TryCurrentPresentationLocale(out string locale))
        { reasonCode = "invalid_presentation_locale"; return false; }
        if (envelope!.Payload.Light)
        {
            BridgeSnapshot? full = this.executions.CreateLightBridgeObservation(
                envelope.Payload.KnownSpatialRevision,
                out BridgeSnapshotDelta? delta,
                out ExecutionManager.BridgeObservationServed served);
            this.LastObserveServed = served;
            if (delta is not null)
            {
                deltaResponse = Reply("snapshot_delta", envelope.CorrelationId, delta with { PresentationLocale = locale });
                reasonCode = "accepted";
                return true;
            }
            snapshotResponse = Reply("snapshot", envelope.CorrelationId, full! with { PresentationLocale = locale });
            reasonCode = "accepted";
            return true;
        }

        BridgeSnapshot read = this.executions.CreateBridgeSnapshot();
        this.LastObserveServed = new ExecutionManager.BridgeObservationServed("full_census", null, 0);
        snapshotResponse = Reply("snapshot", envelope.CorrelationId, read with { PresentationLocale = locale });
        reasonCode = "accepted";
        return true;
    }
}
