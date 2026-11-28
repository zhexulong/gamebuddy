using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;

namespace GameBuddy.Stardew;

public sealed partial class ModEntry
{
    private bool TryHandleLocalBridgeControlRequest(
        ScreenEmbodimentState state,
        long generation,
        string? requestType,
        string json,
        string? correlationId,
        out string? response)
    {
        response = requestType switch
        {
            "program_submit" => this.HandleProgramSubmit(state, generation, json, correlationId),
            "program_status" => this.HandleProgramStatus(state, generation, json, correlationId),
            "program_stop" => this.HandleProgramStop(state, generation, json, correlationId),
            "program_reprioritize" => this.HandleProgramReprioritize(state, generation, json, correlationId),
            "program_events" => this.HandleProgramEvents(state, generation, json, correlationId),
            _ => null,
        };
        return requestType is "program_submit" or "program_status" or "program_stop" or "program_reprioritize" or "program_events";
    }

    private string? HandleProgramSubmit(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(json, out BridgeEnvelope<ActionProgramCandidate>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<ActionProgramCandidate, BridgeBodyProgramSubmitResult>(state, request,
            (BridgeEnvelope<ActionProgramCandidate> r, out BridgeEnvelope<BridgeBodyProgramSubmitResult>? response, out string reason) => state.BridgeSession!.TryProgramSubmit(generation, r, out response, out reason), out _);
    }

    private string? HandleProgramStatus(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeBodyProgramStatusRequest(json, out BridgeEnvelope<BridgeBodyProgramStatusRequest>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<BridgeBodyProgramStatusRequest, BridgeBodyProgramStatusResult>(state, request,
            (BridgeEnvelope<BridgeBodyProgramStatusRequest> r, out BridgeEnvelope<BridgeBodyProgramStatusResult>? response, out string reason) => state.BridgeSession!.TryProgramStatus(generation, r, out response, out reason), out _);
    }

    private string? HandleProgramStop(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeBodyProgramStopRequest(json, out BridgeEnvelope<BridgeBodyProgramStopRequest>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<BridgeBodyProgramStopRequest, BridgeBodyProgramStopResult>(state, request,
            (BridgeEnvelope<BridgeBodyProgramStopRequest> r, out BridgeEnvelope<BridgeBodyProgramStopResult>? response, out string reason) => state.BridgeSession!.TryProgramStop(generation, r, out response, out reason), out _);
    }

    private string? HandleProgramReprioritize(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeBodyProgramReprioritizeRequest(json, out BridgeEnvelope<BridgeBodyProgramReprioritizeRequest>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<BridgeBodyProgramReprioritizeRequest, BridgeBodyProgramReprioritizeResult>(state, request,
            (BridgeEnvelope<BridgeBodyProgramReprioritizeRequest> r, out BridgeEnvelope<BridgeBodyProgramReprioritizeResult>? response, out string reason) => state.BridgeSession!.TryReprioritizeProgram(generation, r, out response, out reason), out _);
    }

    private string? HandleProgramEvents(ScreenEmbodimentState state, long generation, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeBodyProgramEventsRequest(json, out BridgeEnvelope<BridgeBodyProgramEventsRequest>? request, out string parseReason) || request is null)
            return this.SerializeError(state, correlationId, parseReason);
        return this.SerializeBridgeResponse<BridgeBodyProgramEventsRequest, BridgeBodyProgramEventsResult>(state, request,
            (BridgeEnvelope<BridgeBodyProgramEventsRequest> r, out BridgeEnvelope<BridgeBodyProgramEventsResult>? response, out string reason) => state.BridgeSession!.TryProgramEvents(generation, r, out response, out reason), out _);
    }
}
