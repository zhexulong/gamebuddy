using System.Text.Json;
using System.Text.Json.Serialization;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;

namespace GameBuddy.Stardew.Core.Protocol;

/// <summary>
/// Transport-neutral wire serialization and framing protocol.
/// Matches host protocol and schema in protocol/bridge-v1.schema.json.
/// </summary>
public static partial class BridgeProtocol
{
    public const int Version = 1;
    // hello_ack carries the complete published action catalog (every registered
    // action's wire descriptor). With a 34-action catalog the serialized
    // acknowledgement is ~16.7 KiB, so the framing bound must admit the full
    // publication plus growth; 32 KiB keeps a margin while staying well below
    // the 64 KiB named-pipe buffer ceiling.
    // RAISED 2026-10-07 from 32 KiB, which the action catalog had outgrown. hello_ack carries the
    // complete published catalog and it crossed the old bound at 70 registered actions, which made
    // EVERY live gate fail with message_too_large — not one action's fault but all of them, because
    // every runner's first call is hello. The old bound was sized from the surface as it stood at 34
    // actions (~16.7 KiB, per the mirror comment on the Host side), so it encoded a snapshot of growth
    // rather than a limit: the catalog costs ~365 bytes per action and any further action would have
    // tripped it again. 128 KiB admits roughly 290 actions of head-room.
    //
    // This is not a security boundary and never was: the frame travels over a local, authenticated,
    // owner-scoped named pipe, not a network ingress. Its job is to bound one allocation per frame,
    // which 128 KiB still does. The alternative — splitting the descriptor publication out of
    // hello_ack — is the better shape long term (Capabilities and EnabledActionIds are also two
    // projections of the same set), but it changes the handshake contract and deserves its own pass.
    public const int MaximumMessageBytes = 128 * 1024;

    /// <summary>Byte size of the last frame that exceeded <see cref="MaximumMessageBytes"/>.</summary>
    public static int LastFrameSizeBytes { get; private set; }

    /// <summary>
    /// Frozen per-node wire binding-map bound on the inbound Body program candidate,
    /// aligned with the existing Core verifier bound of 4 (BodyProgramValidation does not
    /// expose it, so this protocol-level constant is the single source on the wire path).
    /// </summary>
    public const int MaximumBodyProgramBindingsPerNode = 4;

    public static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static bool TrySerialize<T>(T value, out string json, out string reasonCode)
    {
        BridgeNavigationReadResult? navigationResult = value switch
        {
            BridgeNavigationReadResult result => result,
            BridgeEnvelope<BridgeNavigationReadResult> envelope => envelope.Payload,
            _ => null,
        };
        if (navigationResult is not null && !IsValidNavigationReadResult(navigationResult))
        {
            json = string.Empty;
            reasonCode = "invalid_navigation_read_result";
            return false;
        }
        bool validObserveScene = value switch
        {
            ObserveSceneRequestPayload request => IsValidObserveSceneRequest(request),
            BridgeEnvelope<ObserveSceneRequestPayload> envelope => IsValidObserveSceneRequestEnvelope(envelope),
            ObserveSceneResultPayload result => IsValidObserveSceneResult(result),
            BridgeEnvelope<ObserveSceneResultPayload> envelope => IsValidObserveSceneResultEnvelope(envelope),
            _ => true,
        };
        if (!validObserveScene)
        {
            json = string.Empty;
            reasonCode = value is ObserveSceneResultPayload or BridgeEnvelope<ObserveSceneResultPayload>
                ? "invalid_observe_scene_result"
                : "invalid_observe_scene_request";
            return false;
        }
        if (!IsValidBodyProgramOutboundResult(value))
        {
            json = string.Empty;
            reasonCode = "invalid_body_program_result";
            return false;
        }
        BridgeDestinationIndexResult? destinationIndex = value switch
        {
            BridgeDestinationIndexResult result => result,
            BridgeEnvelope<BridgeDestinationIndexResult> envelope => envelope.Payload,
            _ => null,
        };
        if (destinationIndex is not null && !IsValidDestinationIndexResult(destinationIndex))
        {
            json = string.Empty;
            reasonCode = "invalid_destination_index_result";
            return false;
        }
        try
        {
            json = WireJson.Canonical(value switch
            {
                BridgeEnvelope<BodyNodeAdmissionResultWire> envelope => SerializeBodyNodeAdmissionResultEnvelope(envelope),
                _ => JsonSerializer.Serialize(value, value?.GetType() ?? typeof(T), JsonOptions),
            });
            if (System.Text.Encoding.UTF8.GetByteCount(json) > MaximumMessageBytes)
            {
                // The size is diagnostics, so it does NOT go in the reason code: the reason is a
                // contract value consumers match on (the serialization test asserts it by equality,
                // and the Host mirrors it). It is published separately so the ModEntry diagnostic —
                // which is what reaches the SMAPI log — can report how far past the bound the frame
                // is, instead of every oversize failure reading identically.
                LastFrameSizeBytes = System.Text.Encoding.UTF8.GetByteCount(json);
                reasonCode = "message_too_large";
                json = string.Empty;
                return false;
            }

            bool validAdmission = value switch
            {
                BodyNodeAdmissionChallengeWire => IsValidAdmissionPayload(JsonSerializer.SerializeToElement(value, JsonOptions), false, out _),
                BodyNodeAdmissionGrantWire => IsValidAdmissionPayload(JsonSerializer.SerializeToElement(value, JsonOptions), true, out _),
                BodyNodeAdmissionGrantedResultWire => IsValidAdmissionResultPayload(JsonSerializer.SerializeToElement(value, JsonOptions), out _),
                BodyNodeAdmissionRejectedResultWire => IsValidAdmissionResultPayload(JsonSerializer.SerializeToElement(value, JsonOptions), out _),
                BodyNodeAdmissionUnavailableResultWire => IsValidAdmissionResultPayload(JsonSerializer.SerializeToElement(value, JsonOptions), out _),
                BridgeEnvelope<BodyNodeAdmissionChallengeWire> => TryDeserializeBodyNodeAdmissionChallenge(json, out _, out _),
                BridgeEnvelope<BodyNodeAdmissionGrantWire> => TryDeserializeBodyNodeAdmissionGrant(json, out _, out _),
                BridgeEnvelope<BodyNodeAdmissionResultWire> => TryDeserializeBodyNodeAdmissionResultWire(json, out _, out _),
                _ => true,
            };
            if (!validAdmission)
            {
                json = string.Empty;
                reasonCode = "invalid_body_node_admission";
                return false;
            }
            reasonCode = "accepted";
            return true;
        }
        catch (JsonException)
        {
            json = string.Empty;
            reasonCode = "message_not_serializable";
            return false;
        }
    }

    public static BodyNodeAdmissionChallengeWire ProjectBodyNodeAdmissionChallenge(NodeAdmissionChallenge value) =>
        new(value.ProgramId, value.NodeId, value.NodeAttempt, value.AdmissionAttempt, value.StopEpoch, value.CatalogRevision,
            new(value.PolicyIdentity.Value, value.PolicyIdentity.CapabilityRevision), value.ActionId,
            value.CanonicalArguments.ToDictionary(pair => pair.Key, pair => ProjectAdmissionCanonical(pair.Value)),
            value.DerivedResourceClaims, value.DeadlineMs);

    public static BodyNodeAdmissionGrantWire ProjectBodyNodeAdmissionGrant(HostAdmissionGrant value) =>
        new(value.ProgramId, value.NodeId, value.NodeAttempt, value.AdmissionAttempt, value.StopEpoch, value.CatalogRevision,
            new(value.PolicyIdentity.Value, value.PolicyIdentity.CapabilityRevision), value.ActionId,
            value.CanonicalArguments.ToDictionary(pair => pair.Key, pair => ProjectAdmissionCanonical(pair.Value)),
            value.DerivedResourceClaims, value.DeadlineMs, value.GrantId,
            value.AttachmentGeneration, value.PolicyRevision,
            value.ExecutionBinding is null ? null : new(value.ExecutionBinding.ProgramId, value.ExecutionBinding.NodeId,
                value.ExecutionBinding.NodeAttempt, value.ExecutionBinding.RequestId, value.ExecutionBinding.IdempotencyKey, value.ExecutionBinding.ExecutionId));

    private static BodyNodeAdmissionCanonicalValueWire ProjectAdmissionCanonical(BodyProgramCanonicalValue value) =>
        new(value.Kind switch { BodyProgramArgumentKind.Integer => "integer", BodyProgramArgumentKind.Boolean => "boolean", BodyProgramArgumentKind.String => "string", BodyProgramArgumentKind.DestinationSelector => "destination_selector", BodyProgramArgumentKind.DestinationArrival => throw new ArgumentOutOfRangeException(nameof(value)) }, value.CanonicalValue,
            value.Destination is null ? null : new(value.Destination.Kind, value.Destination.Label, value.Destination.Ref));

    public static bool TryDeserializeBodyNodeAdmissionChallenge(string json, out BridgeEnvelope<NodeAdmissionChallenge>? envelope, out string reasonCode) =>
        TryDeserializeAdmission(json, false, out envelope, out reasonCode);

    public static bool TryDeserializeBodyNodeAdmissionGrant(string json, out BridgeEnvelope<HostAdmissionGrant>? envelope, out string reasonCode) =>
        TryDeserializeAdmission(json, true, out envelope, out reasonCode);

    public static bool TryDeserializeBodyNodeAdmissionResult(string json, out BridgeEnvelope<BodyNodeAdmissionResult>? envelope, out string reasonCode)
    {
        envelope = null;
        reasonCode = "message_too_large";
        if (System.Text.Encoding.UTF8.GetByteCount(json) > MaximumMessageBytes) return false;
        if (!TryReadInboundPayload(json, "body_node_admission_result", out JsonDocument? document, out JsonElement payload, out reasonCode)) return false;
        using (document)
        {
            if (!IsValidAdmissionResultPayload(payload, out object? core))
            {
                reasonCode = "invalid_body_node_admission";
                return false;
            }
            JsonElement root = document!.RootElement;
            BridgeScope scope = ReadScope(root.GetProperty("scope"));
            envelope = new(Version, root.GetProperty("messageId").GetString()!, root.GetProperty("correlationId").GetString()!,
                root.GetProperty("timestampMs").GetInt64(), scope, "body_node_admission_result", (BodyNodeAdmissionResult)core!);
            reasonCode = "accepted";
            return true;
        }
    }

    internal static bool TryDeserializeBodyNodeAdmissionResultWire(string json, out BridgeEnvelope<BodyNodeAdmissionResultWire>? envelope, out string reasonCode)
    {
        envelope = null;
        reasonCode = "message_too_large";
        if (System.Text.Encoding.UTF8.GetByteCount(json) > MaximumMessageBytes) return false;
        if (!TryReadInboundPayload(json, "body_node_admission_result", out JsonDocument? document, out JsonElement payload, out reasonCode)) return false;
        using (document)
        {
            if (!IsValidAdmissionResultPayload(payload, out _))
            {
                reasonCode = "invalid_body_node_admission";
                return false;
            }
            JsonElement root = document!.RootElement;
            BodyNodeAdmissionResultWire wire = payload.GetProperty("result").GetString() switch
            {
                "granted" => JsonSerializer.Deserialize<BodyNodeAdmissionGrantedResultWire>(payload.GetRawText(), JsonOptions)!,
                "rejected" => JsonSerializer.Deserialize<BodyNodeAdmissionRejectedResultWire>(payload.GetRawText(), JsonOptions)!,
                "unavailable" => JsonSerializer.Deserialize<BodyNodeAdmissionUnavailableResultWire>(payload.GetRawText(), JsonOptions)!,
                _ => throw new InvalidOperationException("Admission result discriminator was not validated."),
            };
            envelope = new(Version, root.GetProperty("messageId").GetString()!, root.GetProperty("correlationId").GetString()!,
                root.GetProperty("timestampMs").GetInt64(), ReadScope(root.GetProperty("scope")), "body_node_admission_result", wire);
            reasonCode = "accepted";
            return true;
        }
    }

    private static bool TryDeserializeAdmission<T>(string json, bool grant, out BridgeEnvelope<T>? envelope, out string reasonCode)
    {
        envelope = null;
        reasonCode = "message_too_large";
        if (System.Text.Encoding.UTF8.GetByteCount(json) > MaximumMessageBytes) return false;
        string type = grant ? "body_node_admission_grant" : "body_node_admission_challenge";
        if (!TryReadInboundPayload(json, type, out JsonDocument? document, out JsonElement payload, out reasonCode)) return false;
        using (document)
        {
            if (!IsValidAdmissionPayload(payload, grant, out object? core))
            {
                reasonCode = "invalid_body_node_admission";
                return false;
            }
            JsonElement root = document!.RootElement;
            TryReadScope(root.GetProperty("scope"), out BridgeScope? scope);
            envelope = new(Version, root.GetProperty("messageId").GetString()!, root.GetProperty("correlationId").GetString()!,
                root.GetProperty("timestampMs").GetInt64(), scope!, type, (T)core!);
            return true;
        }
    }

    public static BodyNodeAdmissionResultWire ProjectBodyNodeAdmissionResult(BodyNodeAdmissionResult value) => value switch
    {
        BodyNodeAdmissionGrantedResult granted => ProjectBodyNodeAdmissionGrantedResult(granted.Grant),
        BodyNodeAdmissionRejectedResult rejected => ProjectBodyNodeAdmissionRejectedResult(rejected.Challenge, rejected.Code),
        BodyNodeAdmissionUnavailableResult unavailable => ProjectBodyNodeAdmissionUnavailableResult(unavailable.Challenge),
        _ => throw new ArgumentOutOfRangeException(nameof(value)),
    };

    private static BodyNodeAdmissionGrantedResultWire ProjectBodyNodeAdmissionGrantedResult(HostAdmissionGrant value)
    {
        BodyNodeAdmissionGrantWire grant = ProjectBodyNodeAdmissionGrant(value);
        return new("granted", grant.ProgramId, grant.NodeId, grant.NodeAttempt, grant.AdmissionAttempt, grant.StopEpoch, grant.CatalogRevision,
            grant.PolicyIdentity, grant.ActionId, grant.CanonicalBoundArgs, grant.DerivedResourceClaims, grant.DeadlineMs,
            grant.GrantId, grant.AttachmentGeneration, grant.PolicyRevision, grant.ExecutionBinding);
    }

    private static BodyNodeAdmissionRejectedResultWire ProjectBodyNodeAdmissionRejectedResult(NodeAdmissionChallenge value, string code)
    {
        BodyNodeAdmissionChallengeWire challenge = ProjectBodyNodeAdmissionChallenge(value);
        return new("rejected", challenge.ProgramId, challenge.NodeId, challenge.NodeAttempt, challenge.AdmissionAttempt, challenge.StopEpoch, challenge.CatalogRevision,
            challenge.PolicyIdentity, challenge.ActionId, challenge.CanonicalBoundArgs, challenge.DerivedResourceClaims, challenge.DeadlineMs, code);
    }

    private static BodyNodeAdmissionUnavailableResultWire ProjectBodyNodeAdmissionUnavailableResult(NodeAdmissionChallenge value)
    {
        BodyNodeAdmissionChallengeWire challenge = ProjectBodyNodeAdmissionChallenge(value);
        return new("unavailable", challenge.ProgramId, challenge.NodeId, challenge.NodeAttempt, challenge.AdmissionAttempt, challenge.StopEpoch, challenge.CatalogRevision,
            challenge.PolicyIdentity, challenge.ActionId, challenge.CanonicalBoundArgs, challenge.DerivedResourceClaims, challenge.DeadlineMs, "admission_unavailable");
    }

    private static string SerializeBodyNodeAdmissionResultEnvelope(BridgeEnvelope<BodyNodeAdmissionResultWire> envelope) =>
        JsonSerializer.Serialize(new BridgeEnvelope<object>(envelope.ProtocolVersion, envelope.MessageId, envelope.CorrelationId,
            envelope.TimestampMs, envelope.Scope, envelope.Type, envelope.Payload), JsonOptions);

    private static bool IsValidAdmissionResultPayload(JsonElement payload, out object? core)
    {
        core = null;
        if (payload.ValueKind != JsonValueKind.Object || !payload.TryGetProperty("result", out JsonElement result) || result.ValueKind != JsonValueKind.String)
            return false;
        string? resultValue = result.GetString();
        if (resultValue == "granted")
        {
            if (!IsValidAdmissionPayload(payload, true, out object? grant, true) || grant is not HostAdmissionGrant hostGrant) return false;
            core = new BodyNodeAdmissionGrantedResult(hostGrant);
            return true;
        }
        if (resultValue is not ("rejected" or "unavailable") || !payload.TryGetProperty("code", out JsonElement code)
            || code.ValueKind != JsonValueKind.String || !IsReasonCode(code.GetString())
            || (resultValue == "unavailable" && !(code.GetString() ?? string.Empty).StartsWith("admission_unavailable", StringComparison.Ordinal))) return false;
        if (!IsValidAdmissionPayload(payload, false, out object? challenge, true) || challenge is not NodeAdmissionChallenge nodeChallenge) return false;
        core = resultValue == "rejected"
            ? new BodyNodeAdmissionRejectedResult(nodeChallenge, code.GetString()!)
            : new BodyNodeAdmissionUnavailableResult(nodeChallenge, code.GetString());
        return true;
    }

    private static bool IsValidAdmissionPayload(JsonElement payload, bool grant, out object? core, bool result = false)
    {
        core = null;
        string[] keys = { "programId", "nodeId", "nodeAttempt", "admissionAttempt", "stopEpoch", "catalogRevision", "policyIdentity", "actionId", "canonicalBoundArgs", "derivedResourceClaims", "deadlineMs" };
        string[] expectedKeys = grant
            ? keys.Concat(new[] { "grantId", "attachmentGeneration", "policyRevision", "executionBinding" }).ToArray()
            : keys;
        if (result)
            expectedKeys = grant ? expectedKeys.Concat(new[] { "result" }).ToArray() : expectedKeys.Concat(new[] { "result", "code" }).ToArray();
        if (!HasExactProperties(payload, expectedKeys)
            || !ReadOpaqueString(payload.GetProperty("programId"), out string? programId)
            || !ReadOpaqueString(payload.GetProperty("nodeId"), out string? nodeId)
            || !ReadOpaqueString(payload.GetProperty("actionId"), out string? actionId)
            || !ReadAdmissionAttempt(payload.GetProperty("nodeAttempt"), out int nodeAttempt)
            || !ReadAdmissionAttempt(payload.GetProperty("admissionAttempt"), out int admissionAttempt)
            || !ReadAdmissionRevision(payload.GetProperty("stopEpoch"), out long stopEpoch)
            || !ReadAdmissionRevision(payload.GetProperty("catalogRevision"), out long catalogRevision)
            || !ReadAdmissionRevision(payload.GetProperty("deadlineMs"), out long deadlineMs) || deadlineMs == 0
            || !TryReadRuntimeArguments(payload.GetProperty("canonicalBoundArgs"), out var arguments)) return false;
        JsonElement policy = payload.GetProperty("policyIdentity");
        if (!HasExactProperties(policy, "value", "capabilityRevision") || !ReadAdmissionOpaque(policy.GetProperty("value"), out string? policyValue)
            || !ReadAdmissionRevision(policy.GetProperty("capabilityRevision"), out long capabilityRevision)) return false;
        Dictionary<string, BodyProgramCanonicalValue> canonical = new(StringComparer.Ordinal);
        foreach (var pair in arguments!)
        {
            BodyProgramArgumentKind kind = pair.Value.Type switch { "integer" => BodyProgramArgumentKind.Integer, "boolean" => BodyProgramArgumentKind.Boolean, "string" => BodyProgramArgumentKind.String, _ => BodyProgramArgumentKind.DestinationSelector };
            if (!BodyProgramValidation.TryDecodeRuntimeValue(pair.Value, kind, out var value)) return false;
            canonical.Add(pair.Key, value!);
        }
        JsonElement claims = payload.GetProperty("derivedResourceClaims");
        if (claims.ValueKind != JsonValueKind.Object || claims.EnumerateObject().Count() > 16) return false;
        Dictionary<string, string> resources = new(StringComparer.Ordinal);
        foreach (var pair in claims.EnumerateObject())
            if (!BodyProgramValidation.IsResourceClaimKey(pair.Name) || !ReadResourceClaimValue(pair.Value, out string? claim) || !resources.TryAdd(pair.Name, claim!)) return false;
        var identity = new BodyProgramPolicyIdentity(policyValue!, capabilityRevision);
        if (!grant)
        {
            core = new NodeAdmissionChallenge(programId!, nodeId!, nodeAttempt, admissionAttempt, stopEpoch, catalogRevision, identity, actionId!, canonical, resources, deadlineMs);
            return true;
        }
        if (!ReadOpaqueString(payload.GetProperty("grantId"), out string? grantId)
            || !ReadAdmissionOpaque(payload.GetProperty("attachmentGeneration"), out string? attachment)
            || !ReadAdmissionOpaque(payload.GetProperty("policyRevision"), out string? revision)) return false;
        JsonElement binding = payload.GetProperty("executionBinding");
        NodeExecutionBinding? execution = null;
        if (binding.ValueKind != JsonValueKind.Null)
        {
            if (!HasExactProperties(binding, "programId", "nodeId", "nodeAttempt", "requestId", "idempotencyKey", "executionId")
                || !ReadOpaqueString(binding.GetProperty("programId"), out string? bindingProgram) || bindingProgram != programId
                || !ReadOpaqueString(binding.GetProperty("nodeId"), out string? bindingNode) || bindingNode != nodeId
                || !ReadAdmissionAttempt(binding.GetProperty("nodeAttempt"), out int bindingAttempt) || bindingAttempt != nodeAttempt
                || !ReadOpaqueString(binding.GetProperty("requestId"), out string? requestId)
                || !ReadOpaqueString(binding.GetProperty("idempotencyKey"), out string? idempotencyKey)
                || !ReadOpaqueString(binding.GetProperty("executionId"), out string? executionId)) return false;
            execution = new(bindingProgram!, bindingNode!, bindingAttempt, requestId!, idempotencyKey!, executionId!);
        }
        core = new HostAdmissionGrant(programId!, nodeId!, nodeAttempt, admissionAttempt, stopEpoch, catalogRevision, identity, actionId!, canonical, resources, deadlineMs, grantId!, attachment!, revision!, execution);
        return true;
    }

    private static bool ReadAdmissionAttempt(JsonElement value, out int attempt)
    {
        attempt = 0;
        return value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out attempt) && attempt > 0;
    }

    private static bool ReadAdmissionRevision(JsonElement value, out long revision)
    {
        revision = 0;
        return value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out revision) && revision >= 0 && IsJavaScriptSafeInteger(revision);
    }

    private static bool ReadAdmissionOpaque(JsonElement value, out string? text)
    {
        text = value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        return BodyProgramValidation.IsOpaquePolicyValue(text);
    }

    /// <summary>
    /// The opaque identity grammar's length bounds, stated once for the grammar and for the descriptor that publishes
    /// them (<see cref="Policy.FarmhandArgumentBounds.LengthBound"/>).
    /// </summary>
    public const int OpaqueIdMinimumLength = 1;
    public const int OpaqueIdMaximumLength = 128;

    public static bool IsOpaqueId(string? value) => value is not null && value.Length is >= OpaqueIdMinimumLength and <= OpaqueIdMaximumLength && value.All(character =>
        (character >= 'A' && character <= 'Z') || (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9') || character is '_' or '-');

    /// <summary>
    /// The reason-code grammar, defined once in <see cref="BodyProgramValidation.IsReasonCode"/> (a code, never prose).
    /// </summary>
    public static bool IsReasonCode(string? value) => BodyProgramValidation.IsReasonCode(value);

    /// <summary>
    /// The closed shape of a <c>navigation_read_result</c>, which this side still mirrors in full.
    ///
    /// <para>
    /// The Mod now emits two arms of it - <c>succeeded</c> for the world map and <c>blocked</c> for a map it cannot project -
    /// because the destination search is the Host's (`host/src/stardew-destination-search.ts`). The search arms stay
    /// declared here anyway: this method is the Mod's mirror of the wire contract, the Host's authority for it is
    /// <c>host/src/protocol.ts</c>, and the cross-language parity fixture (`BridgeProtocolSerializationTests`,
    /// <c>host/src/stardew-navigation-wire-parity.test.ts</c>) serializes through THIS shape. Deleting the arms would not
    /// remove a code path - nothing here produces them - it would remove the wire contract from the side that serializes it.
    /// </para>
    /// </summary>
    private static bool IsValidNavigationReadResult(BridgeNavigationReadResult result)
    {
        bool noMap = result.Entries is null && result.NextCursor is null;
        bool noSearch = result.Candidates is null && result.Destination is null && result.UnlockState is null;

        return result.Status switch
        {
            "succeeded" => result.Reason == "world_map_observed"
                && result.Entries is { Count: <= 20 }
                && result.Entries.All(IsValidWorldMapEntry)
                && (result.NextCursor is null || IsNavigationHandle(result.NextCursor, "wc1_"))
                && noSearch,
            "resolved" => noMap
                && result.Reason is "exact_current_locale" or "exact_fallback_locale" or "exact_alias"
                && result.Candidates is null
                && result.Destination is not null
                && IsValidNavigationDestinationSelector(result.Destination)
                && result.UnlockState == "unknown",
            "candidates" => noMap
                && result.Reason is "ambiguous_exact" or "fuzzy_match"
                && result.Candidates is { Count: >= 1 and <= 3 }
                && result.Candidates.All(IsValidDestinationSearchCandidate)
                && result.Destination is null
                && result.UnlockState is null,
            "not_found" => noMap && noSearch && result.Reason == "destination_not_found",
            "invalid" => noMap && noSearch && result.Reason == "destination_search_invalid",
            "blocked" => noMap && noSearch && result.Reason is
                "world_map_node_invalid"
                or "world_map_node_stale"
                or "world_map_node_not_found"
                or "world_map_unavailable"
                or "world_map_cursor_invalid"
                or "world_map_cursor_stale"
                or "world_map_projection_too_large"
                or "world_map_disclosure_budget_exhausted"
                or "destination_search_unavailable",
            _ => false,
        };
    }

    private static bool IsValidDestinationSearchCandidate(BridgeDestinationSearchCandidate candidate) =>
        candidate.Label.Length is >= 1 and <= 128
        && candidate.ContextLabel is null or { Length: >= 1 and <= 128 }
        && candidate.UnlockState == "unknown"
        && candidate.Destination.Kind == "ref"
        && candidate.Destination.Label is null
        && IsNavigationHandle(candidate.Destination.Ref, "dr1_");

    private static bool IsValidWorldMapEntry(BridgeWorldMapEntry entry)
    {
        if (entry.Label.Length is < 1 or > 128
            || entry.ContextLabel is { Length: < 1 or > 128 }
            || (entry.NodeRef is not null && !IsNavigationHandle(entry.NodeRef, "nr1_")))
            return false;
        return entry.Destination is null || IsValidNavigationDestinationSelector(entry.Destination);
    }

    private static bool IsValidNavigationDestinationSelector(BridgeNavigationDestinationSelector selector) =>
        (selector.Kind == "label" && selector.Label is { Length: >= 1 and <= 128 } && selector.Ref is null)
        || (selector.Kind == "ref" && selector.Label is null
            && (selector.Ref is null || IsNavigationHandle(selector.Ref, "dr1_")));

    /// <summary>
    /// Rows one publication may carry, and names one row's list may carry.
    ///
    /// <para>
    /// The row count is the engine's loaded-location count, which a real world holds in the tens (a save with the island and
    /// every cellar open measured 87) and a modded world can raise. Past this ceiling the publication is REFUSED BY NAME
    /// rather than truncated, because a directory with a missing row turns "that place does not exist" into a true answer.
    /// The Host states the same two numbers on its own side of the wire (`host/src/protocol.ts`,
    /// `DESTINATION_INDEX_ROW_LIMIT` / `DESTINATION_INDEX_NAME_LIMIT`); they are two because each side refuses a different
    /// thing - the Mod refuses to compose a partial list, the Host refuses a frame that claims one.
    /// </para>
    /// </summary>
    private const int MaximumDestinationIndexRows = 512;
    private const int MaximumDestinationIndexNames = 256;

    private static bool IsValidDestinationIndexResult(BridgeDestinationIndexResult result) =>
        result.Status switch
        {
            "index" => result.Reason == "destination_index_published"
                && IsOpaqueId(result.Generation)
                && result.Destinations is { Count: >= 1 and <= MaximumDestinationIndexRows }
                && result.Destinations.All(IsValidDestinationIndexRow),
            "blocked" => result.Generation is null && result.Destinations is null && IsReasonCode(result.Reason),
            _ => false,
        };

    private static bool IsValidDestinationIndexRow(BridgeDestinationIndexRow row) =>
        row.Label.Length is >= 1 and <= 128
        && row.ContextLabel is null or { Length: >= 1 and <= 128 }
        && row.FallbackLabel is null or { Length: >= 1 and <= 128 }
        && IsValidDestinationIndexNames(row.Aliases)
        && IsValidDestinationIndexNames(row.RelatedNpcs)
        && IsValidDestinationIndexNames(row.ServiceTerms)
        && IsNavigationHandle(row.Ref, "dr1_");

    private static bool IsValidDestinationIndexNames(IReadOnlyList<string> names) =>
        names.Count <= MaximumDestinationIndexNames && names.All(name => name.Length is >= 1 and <= 128);

    /// <summary>
    /// Whether an execution argument names a destination the closed shape admits.
    ///
    /// <para>
    /// The shape (which keys may be present, and that the absent arm may be written out as `null`) and the content of
    /// the arm it names both belong to <see cref="BodyProgramValidation"/>; this door adds no rule of its own, because
    /// a door with its own rule is a second spelling of the same fact.
    /// </para>
    /// </summary>
    private static bool IsExactNavigationDestinationSelector(JsonElement destination) =>
        BodyProgramValidation.TryReadSelectorShape(destination, out string? kind, out string? label, out string? reference)
        && BodyProgramValidation.IsValidSelector(BodyProgramValidation.SelectorFromShape(kind, label, reference));

    private static bool IsNavigationHandle(string? value, string prefix)
    {
        if (value is null || !value.StartsWith(prefix, StringComparison.Ordinal) || value.Length != prefix.Length + 22)
            return false;

        string encoded = value[prefix.Length..];
        if (encoded.Any(character => !((character >= 'A' && character <= 'Z')
            || (character >= 'a' && character <= 'z')
            || (character >= '0' && character <= '9')
            || character is '-' or '_'))
            || encoded[^1] is not ('A' or 'Q' or 'g' or 'w'))
            return false;

        Span<byte> bytes = stackalloc byte[16];
        return Convert.TryFromBase64String(encoded.Replace('-', '+').Replace('_', '/') + "==", bytes, out int bytesWritten)
            && bytesWritten == bytes.Length;
    }

    public static bool TryDeserializeInbound<TPayload>(
        string json,
        string expectedType,
        out BridgeEnvelope<TPayload>? envelope,
        out string reasonCode,
        params string[] payloadProperties)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, expectedType, out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound payload parser returned no document.");
        using (parsedDocument)
        {
            if (!HasExactProperties(payload, payloadProperties))
            {
                reasonCode = "invalid_envelope";
                return false;
            }
            return TryDeserializeEnvelope(parsedDocument, out envelope, out reasonCode);
        }
    }

    /// <summary>
    /// Decode one inbound frame whose payload members are ALL optional: an unknown or duplicated name still fails, and no
    /// name is required.
    /// </summary>
    /// <remarks>
    /// MEASURED 2026-12-08 (`multiplayer-loop-b7f5d9c5`): `observe_request` was decoded through <see cref="TryDeserializeInbound"/>
    /// with NO payload names, so its payload was required to be an EMPTY object - `{light:true}` came back
    /// `invalid_envelope` every single time, and the body-sync path never reached the game while the dispatch span still
    /// said `light=true` (the tag is written before validation). `asker` was refused the same way. A frame with optional
    /// members needs the rule that says "only these names, any subset", which is what this entry point is.
    /// </remarks>
    public static bool TryDeserializeInboundOptional<TPayload>(
        string json,
        string expectedType,
        out BridgeEnvelope<TPayload>? envelope,
        out string reasonCode,
        params string[] optionalProperties)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, expectedType, out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound payload parser returned no document.");
        using (parsedDocument)
        {
            if (!HasAtMostProperties(payload, optionalProperties))
            {
                reasonCode = "invalid_envelope";
                return false;
            }
            return TryDeserializeEnvelope(parsedDocument, out envelope, out reasonCode);
        }
    }

    /// <summary>Every present member is one of <paramref name="allowed"/>, each at most once, and none is required.</summary>
    private static bool HasAtMostProperties(JsonElement value, string[] allowed)
    {
        if (value.ValueKind != JsonValueKind.Object)
            return false;
        HashSet<string> allowedNames = new(allowed, StringComparer.Ordinal);
        HashSet<string> seen = new(StringComparer.Ordinal);
        foreach (JsonProperty property in value.EnumerateObject())
        {
            if (!allowedNames.Contains(property.Name) || !seen.Add(property.Name))
                return false;
        }
        return true;
    }

    /// <summary>Decodes the program_submit wire candidate and maps binding.nodeId to Core ProducerNodeId.</summary>
    public static bool TryDeserializeBodyProgramCandidateRequest(
        string json,
        string expectedType,
        out BridgeEnvelope<ActionProgramCandidate>? envelope,
        out string reasonCode)
    {
        envelope = null;
        reasonCode = "invalid_body_program_request";
        if (expectedType is not "program_submit"
            || !TryReadInboundPayload(json, expectedType, out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound body program parser returned no document.");
        using (parsedDocument)
        {
            if (!TryReadBodyProgramCandidate(payload, out ActionProgramCandidate? candidate) || candidate is null)
            {
                reasonCode = "invalid_body_program_request";
                return false;
            }
            JsonElement root = parsedDocument.RootElement;
            if (!TryReadScope(root.GetProperty("scope"), out BridgeScope? scope) || scope is null)
            {
                reasonCode = "invalid_envelope";
                return false;
            }
            envelope = new BridgeEnvelope<ActionProgramCandidate>(
                Version,
                root.GetProperty("messageId").GetString()!,
                root.GetProperty("correlationId").GetString()!,
                root.GetProperty("timestampMs").GetInt64(),
                scope,
                expectedType,
                candidate);
            reasonCode = "accepted";
            return true;
        }
    }


    public static bool TryDeserializeBodyProgramSubmitRequest(string json, out BridgeEnvelope<ActionProgramCandidate>? envelope, out string reasonCode) =>
        TryDeserializeBodyProgramCandidateRequest(json, "program_submit", out envelope, out reasonCode);

    public static bool TryDeserializeBodyProgramStopRequest(
        string json,
        out BridgeEnvelope<BridgeBodyProgramStopRequest>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "program_stop", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound body program stop parser returned no document.");
        using (parsedDocument)
        {
            // The epoch is REQUIRED and must be non-negative: a stop without a fence would be a cancel that any replay
            // could re-issue, which is the one thing the epoch exists to prevent.
            if (!HasExactProperties(payload, "programId", "stopEpoch")
                || !payload.TryGetProperty("programId", out JsonElement programId)
                || programId.ValueKind != JsonValueKind.String
                || !IsOpaqueId(programId.GetString())
                || !payload.TryGetProperty("stopEpoch", out JsonElement stopEpoch)
                || stopEpoch.ValueKind != JsonValueKind.Number
                || !stopEpoch.TryGetInt64(out long epoch)
                || epoch < 0)
            {
                reasonCode = "invalid_body_program_stop_request";
                return false;
            }
            return TryDeserializeEnvelope(parsedDocument, out envelope, out reasonCode);
        }
    }

    public static bool TryDeserializeBodyProgramStatusRequest(
        string json,
        out BridgeEnvelope<BridgeBodyProgramStatusRequest>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "program_status", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound body program status parser returned no document.");
        using (parsedDocument)
        {
            // An ABSENT programId is the journal's newest-program answer, not a malformed query. It is the one question a
            // caller can still ask after a context fold removed the id it was once handed, and refusing it would leave a
            // reader that cannot name a program with no way to learn anything about its own work.
            bool addressed = payload.TryGetProperty("programId", out JsonElement programId);
            if (!HasExactProperties(payload, addressed ? new[] { "programId" } : Array.Empty<string>())
                || (addressed && (programId.ValueKind != JsonValueKind.String || !IsOpaqueId(programId.GetString()))))
            {
                reasonCode = "invalid_body_program_request";
                return false;
            }
            return TryDeserializeEnvelope(parsedDocument, out envelope, out reasonCode);
        }
    }

    public static bool TryDeserializeBodyProgramEventsRequest(
        string json,
        out BridgeEnvelope<BridgeBodyProgramEventsRequest>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "program_events", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound body program events parser returned no document.");
        using (parsedDocument)
        {
            if (!HasExactProperties(payload, "programId", "cursor", "pageSize")
                || !payload.TryGetProperty("programId", out JsonElement programId)
                || programId.ValueKind != JsonValueKind.String
                || !IsOpaqueId(programId.GetString())
                || !payload.TryGetProperty("cursor", out JsonElement cursor)
                || cursor.ValueKind != JsonValueKind.Number
                || !cursor.TryGetInt64(out long cursorValue)
                || cursorValue < 0
                || !payload.TryGetProperty("pageSize", out JsonElement pageSize)
                || pageSize.ValueKind != JsonValueKind.Number
                || !pageSize.TryGetInt32(out int pageSizeValue)
                || pageSizeValue is < 1 or > 32)
            {
                reasonCode = "invalid_body_program_request";
                return false;
            }
            return TryDeserializeEnvelope(parsedDocument, out envelope, out reasonCode);
        }
    }


    public static bool TryDeserializeBodyProgramSubmitResult(
        string json,
        out BridgeEnvelope<BridgeBodyProgramSubmitResult>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadBodyProgramResultEnvelope(json, "program_submit_result", out JsonDocument? document, out JsonElement payload, out reasonCode)
            || !HasExactProperties(payload, "code", "verification", "snapshot")
            || !IsBodyProgramSubmitCode(payload.GetProperty("code"))
            || !TryReadBodyProgramVerification(payload.GetProperty("verification"), out BridgeBodyProgramSubmitVerification? verification)
            || !TryReadNullableBodyProgramSnapshot(payload.GetProperty("snapshot"), out BridgeBodyProgramStatusSnapshot? snapshot)
            || !IsValidBodyProgramSubmitResult(new BridgeBodyProgramSubmitResult(payload.GetProperty("code").GetString()!, verification!, snapshot)))
        {
            reasonCode = "invalid_body_program_result";
            document?.Dispose();
            return false;
        }
        using (document!)
        {
            JsonElement root = document!.RootElement;
            envelope = new BridgeEnvelope<BridgeBodyProgramSubmitResult>(Version, root.GetProperty("messageId").GetString()!, root.GetProperty("correlationId").GetString()!,
                root.GetProperty("timestampMs").GetInt64(), ReadScope(root.GetProperty("scope")), "program_submit_result",
                new BridgeBodyProgramSubmitResult(payload.GetProperty("code").GetString()!, verification!, snapshot));
            reasonCode = "accepted";
            return true;
        }
    }

    public static bool TryDeserializeBodyProgramStatusResult(
        string json,
        out BridgeEnvelope<BridgeBodyProgramStatusResult>? envelope,
        out string reasonCode) => TryDeserializeBodyProgramStatusResultCore(json, "program_status_result", out envelope, out reasonCode);

    private static bool TryDeserializeBodyProgramStatusResultCore(string json, string expectedType, out BridgeEnvelope<BridgeBodyProgramStatusResult>? envelope, out string reasonCode)
    {
        envelope = null;
        if (!TryReadBodyProgramResultEnvelope(json, expectedType, out JsonDocument? document, out JsonElement payload, out reasonCode)
            || !HasExactProperties(payload, "code", "snapshot", "programs", "programCount")
            || !IsBodyProgramQueryCode(payload.GetProperty("code"))
            || !TryReadNullableBodyProgramSnapshot(payload.GetProperty("snapshot"), out BridgeBodyProgramStatusSnapshot? snapshot)
            || !TryReadRecentPrograms(payload.GetProperty("programs"), out IReadOnlyList<BridgeBodyProgramStatusSnapshot>? programs)
            || !payload.GetProperty("programCount").TryGetInt32(out int programCount)
            || !IsValidBodyProgramStatusResult(new BridgeBodyProgramStatusResult(payload.GetProperty("code").GetString()!, snapshot, programs, programCount)))
        {
            reasonCode = "invalid_body_program_result";
            document?.Dispose();
            return false;
        }
        using (document!)
        {
            JsonElement root = document!.RootElement;
            envelope = new BridgeEnvelope<BridgeBodyProgramStatusResult>(Version, root.GetProperty("messageId").GetString()!, root.GetProperty("correlationId").GetString()!,
                root.GetProperty("timestampMs").GetInt64(), ReadScope(root.GetProperty("scope")), expectedType,
                new BridgeBodyProgramStatusResult(payload.GetProperty("code").GetString()!, snapshot, programs, programCount));
            reasonCode = "accepted";
            return true;
        }
    }

    /// <summary>
    /// The newest-programs page: null when the query named an id, or a bounded array of program snapshots.
    ///
    /// <para>
    /// A page that claims more entries than <see cref="BodyProgramValidation.MaximumRecentPrograms"/> is refused rather than
    /// truncated, exactly as the node list is: the bound belongs to the producer, and a reader that silently cut it would
    /// be reporting a history it did not read.
    /// </para>
    /// </summary>
    private static bool TryReadRecentPrograms(JsonElement value, out IReadOnlyList<BridgeBodyProgramStatusSnapshot>? programs)
    {
        programs = null;
        if (value.ValueKind == JsonValueKind.Null) return true;
        if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() > BodyProgramValidation.MaximumRecentPrograms) return false;
        foreach (JsonElement entry in value.EnumerateArray())
            if (!TryReadNullableBodyProgramSnapshot(entry, out BridgeBodyProgramStatusSnapshot? listed) || listed is null) return false;
        programs = JsonSerializer.Deserialize<IReadOnlyList<BridgeBodyProgramStatusSnapshot>>(value.GetRawText(), JsonOptions);
        return programs is not null;
    }

    public static bool TryDeserializeBodyProgramEventsResult(string json, out BridgeEnvelope<BridgeBodyProgramEventsResult>? envelope, out string reasonCode)
    {
        envelope = null;
        if (!TryReadBodyProgramResultEnvelope(json, "program_events_result", out JsonDocument? document, out JsonElement payload, out reasonCode)
            || !HasExactProperties(payload, "programId", "code", "events", "nextCursor", "highWater")
            || !ReadOpaqueString(payload.GetProperty("programId"), out string? programId)
            || !IsBodyProgramQueryCode(payload.GetProperty("code"))
            || payload.GetProperty("events").ValueKind != JsonValueKind.Array
            || !payload.GetProperty("events").EnumerateArray().All(IsValidBodyProgramEvent)
            || !payload.GetProperty("nextCursor").TryGetInt64(out long nextCursor)
            || !payload.GetProperty("highWater").TryGetInt64(out long highWater)
            || !IsValidBodyProgramEventsResult(new BridgeBodyProgramEventsResult(programId!, payload.GetProperty("code").GetString()!,
                JsonSerializer.Deserialize<IReadOnlyList<BridgeBodyProgramEvent>>(payload.GetProperty("events"), JsonOptions)!, nextCursor, highWater)))
        {
            reasonCode = "invalid_body_program_result";
            document?.Dispose();
            return false;
        }
        using (document!)
        {
            JsonElement root = document!.RootElement;
            envelope = new BridgeEnvelope<BridgeBodyProgramEventsResult>(Version, root.GetProperty("messageId").GetString()!, root.GetProperty("correlationId").GetString()!,
                root.GetProperty("timestampMs").GetInt64(), ReadScope(root.GetProperty("scope")), "program_events_result",
                new BridgeBodyProgramEventsResult(programId!, payload.GetProperty("code").GetString()!,
                    JsonSerializer.Deserialize<IReadOnlyList<BridgeBodyProgramEvent>>(payload.GetProperty("events"), JsonOptions)!, nextCursor, highWater));
            reasonCode = "accepted";
            return true;
        }
    }

    private static bool TryReadBodyProgramResultEnvelope(string json, string expectedType, out JsonDocument? document, out JsonElement payload, out string reasonCode) =>
        TryReadInboundPayload(json, expectedType, out document, out payload, out reasonCode);

    private static bool TryReadBodyProgramVerification(JsonElement value, out BridgeBodyProgramSubmitVerification? verification)
    {
        verification = null;
        if (!HasExactProperties(value, "accepted", "catalogRevision", "diagnostics") || value.GetProperty("accepted").ValueKind is not (JsonValueKind.True or JsonValueKind.False)
            || !value.GetProperty("catalogRevision").TryGetInt64(out long revision) || !IsJavaScriptSafeInteger(revision) || value.GetProperty("diagnostics").ValueKind != JsonValueKind.Array
            || !value.GetProperty("diagnostics").EnumerateArray().All(IsValidBodyProgramDiagnostic)) return false;
        verification = JsonSerializer.Deserialize<BridgeBodyProgramSubmitVerification>(value.GetRawText(), JsonOptions);
        return verification is not null;
    }

    private static bool TryReadNullableBodyProgramSnapshot(JsonElement value, out BridgeBodyProgramStatusSnapshot? snapshot)
    {
        snapshot = null;
        if (value.ValueKind == JsonValueKind.Null) return true;
        if (!HasExactProperties(value, "programId", "state", "catalogRevision", "stopEpoch", "eventHighWater", "nodes")
            || !ReadOpaqueString(value.GetProperty("programId"), out _)
            || !IsBodyProgramState(value.GetProperty("state"))
|| !value.GetProperty("catalogRevision").TryGetInt64(out long revision) || !IsJavaScriptSafeInteger(revision)
             || !value.GetProperty("stopEpoch").TryGetInt64(out long stopEpoch) || !IsJavaScriptSafeInteger(stopEpoch)
             || !value.GetProperty("eventHighWater").TryGetInt64(out long highWater) || !IsJavaScriptSafeInteger(highWater)
            || value.GetProperty("nodes").ValueKind != JsonValueKind.Array
            || !value.GetProperty("nodes").EnumerateArray().All(IsValidBodyProgramNodeStatus)) return false;
        snapshot = JsonSerializer.Deserialize<BridgeBodyProgramStatusSnapshot>(value.GetRawText(), JsonOptions);
        return snapshot is not null;
    }

    private static bool IsValidBodyProgramOutboundResult<T>(T value) => value switch
    {
        BridgeBodyProgramCandidate result => IsValidBodyProgramCandidate(result),
        BridgeEnvelope<BridgeBodyProgramCandidate> envelope => IsValidBodyProgramCandidateEnvelope(envelope),
        BridgeBodyProgramSubmitResult result => IsValidBodyProgramSubmitResult(result),
        BridgeEnvelope<BridgeBodyProgramSubmitResult> envelope => IsValidBodyProgramOutboundEnvelope(envelope, "program_submit_result", IsValidBodyProgramSubmitResult),
        BridgeBodyProgramStatusResult result => IsValidBodyProgramStatusResult(result),
        BridgeEnvelope<BridgeBodyProgramStatusResult> envelope => IsValidBodyProgramOutboundEnvelope(envelope, "program_status_result", IsValidBodyProgramStatusResult),
        BridgeBodyProgramEventsResult result => IsValidBodyProgramEventsResult(result),
        BridgeEnvelope<BridgeBodyProgramEventsResult> envelope => IsValidBodyProgramOutboundEnvelope(envelope, "program_events_result", IsValidBodyProgramEventsResult),
        _ => true,
    };

    private static bool IsValidBodyProgramOutboundEnvelope<TPayload>(BridgeEnvelope<TPayload>? envelope, string expectedType, Func<TPayload, bool> isValidPayload) => envelope is not null
        && IsValidEnvelope(envelope.ProtocolVersion, envelope.MessageId, envelope.CorrelationId, envelope.TimestampMs, envelope.Scope, envelope.Type, expectedType)
        && isValidPayload(envelope.Payload);

    private static bool IsValidBodyProgramCandidateEnvelope(BridgeEnvelope<BridgeBodyProgramCandidate>? envelope) => envelope is not null
        && IsValidEnvelope(envelope.ProtocolVersion, envelope.MessageId, envelope.CorrelationId, envelope.TimestampMs, envelope.Scope, envelope.Type, envelope.Type is "program_submit" ? envelope.Type : "")
        && IsValidBodyProgramCandidate(envelope.Payload);

    private static bool IsValidBodyProgramCandidate(BridgeBodyProgramCandidate? candidate) => candidate is not null
        && BodyProgramValidation.IsIdentifier(candidate.ProgramId)
        && (candidate.Priority is null || IsBodyProgramPriority(candidate.Priority))
        && candidate.Nodes is { Count: >= 1 and <= BodyProgramValidation.MaximumNodes }
        && candidate.Nodes.All(node => node is not null
            && BodyProgramValidation.IsIdentifier(node.NodeId)
            && BodyProgramValidation.IsIdentifier(node.ActionId)
            && node.Arguments is not null && node.Arguments.Count <= 32
            && node.Arguments.All(argument => IsValidBodyProgramRuntimeArgument(argument.Key, argument.Value))
            && node.DependsOn is not null && node.DependsOn.Count <= 8 && node.DependsOn.All(BodyProgramValidation.IsIdentifier)
            && node.Bindings is not null && node.Bindings.Count <= MaximumBodyProgramBindingsPerNode
            && node.Bindings.All(binding => BodyProgramValidation.IsIdentifier(binding.Key)
                && binding.Value is not null && BodyProgramValidation.IsIdentifier(binding.Value.NodeId) && BodyProgramValidation.IsIdentifier(binding.Value.FactName)));

    private static bool IsValidBodyProgramRuntimeArgument(string key, BodyProgramRuntimeValue? value)
    {
        if (!BodyProgramValidation.IsIdentifier(key) || value is null) return false;
        return value.Type switch
        {
            "integer" => BodyProgramValidation.TryDecodeRuntimeValue(value, BodyProgramArgumentKind.Integer, out _),
            "string" => BodyProgramValidation.TryDecodeRuntimeValue(value, BodyProgramArgumentKind.String, out _),
            "boolean" => BodyProgramValidation.TryDecodeRuntimeValue(value, BodyProgramArgumentKind.Boolean, out _),
            "destination_selector" => IsValidBodyProgramSelector(value),
            _ => false,
        };
    }

    private static bool IsValidBodyProgramSelector(BodyProgramRuntimeValue value)
    {
        if (!BodyProgramValidation.TryDecodeRuntimeValue(value, BodyProgramArgumentKind.DestinationSelector, out BodyProgramCanonicalValue? canonical)
            || canonical?.Destination is not { } destination)
            return false;
        return destination.Kind switch
        {
            "label" => destination.Label is { Length: > 0 } label && label == label.TrimStart() && label == label.TrimEnd(),
            "ref" => true,
            _ => false,
        };
    }

    private static bool IsValidBodyProgramVerification(BridgeBodyProgramSubmitVerification? result) => result is not null
        && IsJavaScriptSafeInteger(result.CatalogRevision)
        && result.Diagnostics is not null
        && result.Diagnostics.Count <= 64
        && result.Diagnostics.All(diagnostic => IsValidBodyProgramDiagnostic(diagnostic));

    private static bool IsValidBodyProgramSubmitResult(BridgeBodyProgramSubmitResult? result) => result is not null
        && IsBodyProgramSubmitCode(result.Code)
        && IsValidBodyProgramVerification(result.Verification)
        && (result.Code switch
        {
            "accepted" or "idempotent" or "conflict" => result.Verification.Accepted && IsValidBodyProgramStatusSnapshot(result.Snapshot),
            "rejected" or "quarantined" => !result.Verification.Accepted && result.Snapshot is null,
            "persistence_failure" => result.Verification.Accepted && result.Snapshot is null,
            _ => false,
        });

    /// <summary>
    /// One query answer: exactly one of the two paths, and a total that cannot claim fewer programs than it listed.
    ///
    /// <para>
    /// `found` means "this journal answered": either one addressed snapshot, or the newest-programs page. Requiring exactly
    /// one of them keeps "the program does not exist" (`not_found`) distinguishable from "the journal has nothing to
    /// list", which is a `found` answer with an EMPTY page - two different statements that an empty list alone would
    /// collapse into one.
    /// </para>
    /// </summary>
    private static bool IsValidBodyProgramStatusResult(BridgeBodyProgramStatusResult? result) => result is not null
        && IsBodyProgramQueryCode(result.Code)
        && IsJavaScriptSafeInteger(result.ProgramCount)
        && (result.Code == "found"
            ? (result.Snapshot is null) != (result.Programs is null)
              && (result.Snapshot is null
                  ? result.Programs!.Count <= BodyProgramValidation.MaximumRecentPrograms
                    && result.Programs.All(program => IsValidBodyProgramStatusSnapshot(program) && program.ProgramId.Length > 0)
                    && result.ProgramCount >= result.Programs.Count
                  : IsValidBodyProgramStatusSnapshot(result.Snapshot))
            : result.Snapshot is null && result.Programs is null && result.ProgramCount == 0);

    private static bool IsValidBodyProgramEventsResult(BridgeBodyProgramEventsResult? result) => result is not null
        && IsOpaqueId(result.ProgramId)
        && IsBodyProgramQueryCode(result.Code)
        && result.Events is not null
        && result.Events.Count <= 32
        && result.NextCursor >= 0 && result.NextCursor <= BodyProgramValidation.MaximumJavaScriptSafeInteger
        && result.HighWater >= 0 && result.HighWater <= BodyProgramValidation.MaximumJavaScriptSafeInteger
        && result.Events.All(@event => IsValidBodyProgramEvent(@event)
            && @event.ProgramId == result.ProgramId
            && @event.Cursor <= result.HighWater)
        && IsValidBodyProgramEventPage(result.Events, result.NextCursor)
        && (result.Code == "found" || result.Events.Count == 0);

    private static bool IsValidBodyProgramEventPage(IReadOnlyList<BridgeBodyProgramEvent> events, long nextCursor)
    {
        if (events.Count == 0)
            return true;

        long priorCursor = -1;
        foreach (BridgeBodyProgramEvent @event in events)
        {
            if (@event.Cursor <= priorCursor)
                return false;
            priorCursor = @event.Cursor;
        }

        return nextCursor == priorCursor;
    }


    private static bool IsValidBodyProgramStatusSnapshot(BridgeBodyProgramStatusSnapshot? snapshot) => snapshot is not null
        && IsOpaqueId(snapshot.ProgramId)
        && IsBodyProgramState(snapshot.State)
        && IsJavaScriptSafeInteger(snapshot.CatalogRevision)
        && IsJavaScriptSafeInteger(snapshot.StopEpoch)
        && IsJavaScriptSafeInteger(snapshot.EventHighWater)
        && snapshot.Nodes is not null
        && snapshot.Nodes.Count <= BodyProgramValidation.MaximumNodes
        && snapshot.Nodes.All(IsValidBodyProgramNodeStatus);

    private static bool IsValidBodyProgramDiagnostic(BridgeBodyProgramDiagnostic? diagnostic) => diagnostic is not null
        && diagnostic.Severity == "error"
        && IsReasonCode(diagnostic.Code)
        && (diagnostic.NodeId is null || IsOpaqueId(diagnostic.NodeId))
        && diagnostic.Path is not null
        && diagnostic.Message is not null;

    private static bool IsValidBodyProgramNodeStatus(BridgeBodyProgramNodeStatus? node) => node is not null
        && IsOpaqueId(node.NodeId)
        && (node.ActionId is null || BodyProgramValidation.IsIdentifier(node.ActionId))
        && IsBodyProgramNodeState(node.State)
&& IsJavaScriptSafeInteger(node.NodeAttempt)
         && IsJavaScriptSafeInteger(node.AdmissionAttempt)
         // X and Y are one coordinate: half of one is not a coordinate, so they travel together or not at all.
         && (node.X is null) == (node.Y is null)
         && (node.X is null || (IsJavaScriptSafeInteger(node.X.Value) && IsJavaScriptSafeInteger(node.Y!.Value)))
         && (node.RejectionCode is null || IsReasonCode(node.RejectionCode))
         && (node.FailureCode is null || IsReasonCode(node.FailureCode))
         // A hint is not a reason code (`closest=49,14;closest_distance=1` is outside that grammar), so it carries the
         // journal's own length bound instead. Both validators must agree: the typed one guards the outgoing object graph
         // and the JsonElement one guards a reparse, and a rule present in only one of them is a rule that does not hold.
         && (node.Hint is null || BodyProgramValidation.IsValidNodeHint(node.Hint))
         // The refusal detail and the recovery diagnostic carry the same two rules the journal enforces: a bound (so a
         // reason cannot become a payload) and a STATE (so a node that proved an effect can never also describe its
         // absence). The state rule is asked of the same declaration the journal uses, not restated here.
         && IsLocatedReasonShape(node.State, node.RefusalDetail, node.RecoveryDiagnostic)
         // The two fields a BATCH node proves with, on the same footing and the opposite direction: those name the absence
         // of an effect, these ARE the effect, and each is legal only on the states its declaring layer permits.
         && IsProofShape(node.State, node.Evidence, node.PostconditionVerification);

private static bool IsValidBodyProgramEvent(BridgeBodyProgramEvent? @event) => @event is not null
         && IsJavaScriptSafeInteger(@event.Cursor)
        && IsOpaqueId(@event.ProgramId)
        && IsReasonCode(@event.Kind)
        && IsJavaScriptSafeInteger(@event.CatalogRevision)
        && (@event.NodeId is null || IsOpaqueId(@event.NodeId))
        && (@event.NodeAttempt is null || IsJavaScriptSafeInteger(@event.NodeAttempt.Value))
        && IsJavaScriptSafeInteger(@event.AtMs);

    private static bool IsJavaScriptSafeInteger(long value) => value is >= 0 and <= BodyProgramValidation.MaximumJavaScriptSafeInteger;

    private static bool IsBodyProgramSubmitCode(string? value) => value is "accepted" or "rejected" or "idempotent" or "conflict" or "persistence_failure" or "quarantined";
    private static bool IsBodyProgramPriority(string? value) => value is "background" or "normal" or "foreground";
    private static bool IsBodyProgramQueryCode(string? value) => value is "found" or "not_found" or "invalid_input";
    private static bool IsBodyProgramState(string? value) => value is "active" or "succeeded" or "failed" or "cancelled" or "recovery_required" or "quarantined";
    private static bool IsBodyProgramNodeState(string? value) => value is "pending" or "awaiting_host_admission" or "host_admitted" or "running" or "succeeded" or "partially_succeeded" or "failed" or "cancelled" or "recovery_required" or "rejected" or "skipped_dependency" or "skipped_program_abandoned" or "abandoned";

    private static bool IsValidBodyProgramDiagnostic(JsonElement value) => HasExactProperties(value, "severity", "code", "nodeId", "path", "message")
        && value.GetProperty("severity").ValueKind == JsonValueKind.String && value.GetProperty("severity").GetString() == "error"
        && value.GetProperty("code").ValueKind == JsonValueKind.String && IsReasonCode(value.GetProperty("code").GetString())
        && (value.GetProperty("nodeId").ValueKind == JsonValueKind.Null || ReadOpaqueString(value.GetProperty("nodeId"), out _))
        && value.GetProperty("path").ValueKind == JsonValueKind.String && value.GetProperty("message").ValueKind == JsonValueKind.String;

    private static bool IsValidBodyProgramNodeStatus(JsonElement value) => HasExactPropertiesOrOptional(value, new[] { "nodeId", "state", "nodeAttempt", "admissionAttempt" }, new[] { "rejectionCode", "failureCode", "hint", "refusalDetail", "recoveryDiagnostic", "evidence", "postconditionVerification", "actionId", "x", "y", "chore", "evicted" })
         && ReadOpaqueString(value.GetProperty("nodeId"), out _) && IsBodyProgramNodeState(value.GetProperty("state"))
         && value.GetProperty("nodeAttempt").TryGetInt32(out int attempt) && attempt >= 0 && value.GetProperty("admissionAttempt").TryGetInt32(out int admission) && admission >= 0
         && IsAbsentNullOrIdentifier(value, "actionId")
         && IsAbsentNullOrCoordinatePair(value)
         && IsAbsentNullOrReasonCode(value, "rejectionCode") && IsAbsentNullOrReasonCode(value, "failureCode")
         && IsAbsentNullOrBoundedHint(value, "hint")
         && IsLocatedReasonShape(value)
         && IsProofShape(value)
         && IsChoreShape(value)
         && IsEvictedShape(value);

    /// <summary>
    /// An optional action id: absent, JSON null, or a program identifier in the journal's own grammar.
    /// </summary>
    private static bool IsAbsentNullOrIdentifier(JsonElement value, string name) =>
        !value.TryGetProperty(name, out JsonElement property)
        || property.ValueKind == JsonValueKind.Null
        || (property.ValueKind == JsonValueKind.String && BodyProgramValidation.IsIdentifier(property.GetString()));

    /// <summary>
    /// The optional tile: both keys absent or null, or both present as non-negative int32. One half alone is refused here
    /// for the same reason the typed validator refuses it - a lone `x` would be a coordinate nobody can act on.
    /// </summary>
    private static bool IsAbsentNullOrCoordinatePair(JsonElement value)
    {
        bool hasX = value.TryGetProperty("x", out JsonElement x) && x.ValueKind != JsonValueKind.Null;
        bool hasY = value.TryGetProperty("y", out JsonElement y) && y.ValueKind != JsonValueKind.Null;
        if (hasX != hasY) return false;
        return !hasX || (x.TryGetInt32(out int tileX) && tileX >= 0 && y.TryGetInt32(out int tileY) && tileY >= 0);
    }

    /// <summary>
    /// An optional node-status cause code: absent, JSON null (the serializer omits nulls, but an explicit null comes from
    /// the other side's model), or a code in the reason-code grammar.
    /// </summary>
    /// <summary>
    /// An optional node-status hint: absent, JSON null, or a string within the declared bound.
    ///
    /// <para>
    /// A hint is not a reason code - it carries `closest=49,14;closest_distance=1`, which is not in the reason-code
    /// grammar - so it needs its own rule. The bound is the same one the journal enforces
    /// (`BodyProgramValidation.MaximumNodeHintLength`), so a frame the wire accepts cannot be one the journal refuses.
    /// </para>
    /// </summary>
    private static bool IsAbsentNullOrBoundedHint(JsonElement value, string name) =>
        !value.TryGetProperty(name, out JsonElement property)
        || property.ValueKind == JsonValueKind.Null
        || (property.ValueKind == JsonValueKind.String
            && property.GetString() is string hint
            && hint.Length <= 256);

    private static bool IsAbsentNullOrReasonCode(JsonElement value, string name) =>
        !value.TryGetProperty(name, out JsonElement property)
        || property.ValueKind == JsonValueKind.Null
        || (property.ValueKind == JsonValueKind.String && IsReasonCode(property.GetString()));

    /// <summary>
    /// The two reasons whose legality depends on the STATE they ride: absent-or-null, or a bounded string on one of the
    /// states the journal itself permits.
    ///
    /// <para>
    /// One rule in one place, asked from both directions: this overload takes the journal's own state and strings, and the
    /// <see cref="JsonElement"/> overload recovers the state through the same `ToWireValue` projection that produced the
    /// token. The state predicates are <see cref="BodyProgramValidation.MayCarryRefusalDetail"/> and
    /// <see cref="BodyProgramValidation.MayCarryRecoveryDiagnostic"/> - the journal's own declarations - so a frame the wire
    /// accepts cannot be one the journal refuses, and a `succeeded` node can never also describe the absence of its own
    /// effect.
    /// </para>
    /// </summary>
    private static bool IsLocatedReasonShape(string? wireState, string? refusalDetail, string? recoveryDiagnostic)
    {
        BodyProgramNodeState[] named = Enum.GetValues<BodyProgramNodeState>().Where(state => ToWireValue(state) == wireState).ToArray();
        if (named.Length != 1) return false;
        BodyProgramNodeState state = named[0];
        return BodyProgramValidation.IsValidRefusalDetail(refusalDetail)
            && (refusalDetail is null || BodyProgramValidation.MayCarryRefusalDetail(state))
            && (recoveryDiagnostic is null || BodyProgramValidation.IsOpaqueDiagnostic(recoveryDiagnostic))
            && (recoveryDiagnostic is null || BodyProgramValidation.MayCarryRecoveryDiagnostic(state));
    }

    private static bool IsLocatedReasonShape(JsonElement value)
    {
        if (!value.TryGetProperty("state", out JsonElement stateValue) || stateValue.ValueKind != JsonValueKind.String) return false;
        return TryReadOptionalString(value, "refusalDetail", out string? refusalDetail)
            && TryReadOptionalString(value, "recoveryDiagnostic", out string? recoveryDiagnostic)
            && IsLocatedReasonShape(stateValue.GetString(), refusalDetail, recoveryDiagnostic);
    }

    /// <summary>
    /// The two PROOF fields a batch node carries, checked against the state that may carry them.
    ///
    /// <para>
    /// The mirror of <see cref="IsLocatedReasonShape(string, string, string)"/>: that pair names the ABSENCE of an effect and
    /// is legal exactly on the states that stopped short, while `Evidence`/`PostconditionVerification` ARE the effect and are
    /// legal only where it was proved (<see cref="BodyProgramValidation.MayCarryProof"/>). The bound is the journal's own
    /// <see cref="BodyProgramValidation.IsOpaqueTerminalProof"/>, which is also the aggregate's ceiling
    /// (`MaximumAggregateChars`), so a frame this accepts cannot be one the journal would have refused - and a frame it
    /// refuses cannot be one the journal stored. Both overloads recover the state through the same `ToWireValue` projection
    /// that produced the token.
    /// </para>
    /// </summary>
    private static bool IsProofShape(string? wireState, string? evidence, string? postconditionVerification)
    {
        BodyProgramNodeState[] named = Enum.GetValues<BodyProgramNodeState>().Where(state => ToWireValue(state) == wireState).ToArray();
        if (named.Length != 1) return false;
        bool proved = BodyProgramValidation.MayCarryProof(named[0]);
        return (evidence is null || (proved && BodyProgramValidation.IsOpaqueTerminalProof(evidence)))
            && (postconditionVerification is null || (proved && BodyProgramValidation.IsOpaqueTerminalProof(postconditionVerification)));
    }

    private static bool IsProofShape(JsonElement value)
    {
        if (!value.TryGetProperty("state", out JsonElement stateValue) || stateValue.ValueKind != JsonValueKind.String) return false;
        return TryReadOptionalString(value, "evidence", out string? evidence)
            && TryReadOptionalString(value, "postconditionVerification", out string? postconditionVerification)
            && IsProofShape(stateValue.GetString(), evidence, postconditionVerification);
    }

    /// <summary>
    /// The optional `chore`: absent, JSON null, or a family identifier on a node that PROVED an effect.
    ///
    /// <para>
    /// Not a proof field and not a reason: it names WHICH family the work consumed, and the reader counts what is left of
    /// that family from the reading it already holds. It rides the same states <see cref="IsProofShape"/> admits, for the
    /// same reason - a node that proved no effect finished no chore - and its grammar is the journal's own identifier
    /// rule, which is exactly the alphabet a wire family key is made of (`harvestTargets`, `weedTargets`). The state is
    /// recovered through the same `ToWireValue` projection that produced the token, so a frame this accepts cannot be one
    /// the journal would have refused.
    /// </para>
    /// </summary>
    private static bool IsChoreShape(JsonElement value)
    {
        if (!TryReadOptionalString(value, "chore", out string? chore) || chore is null) return true;
        if (!BodyProgramValidation.IsIdentifier(chore)) return false;
        if (!value.TryGetProperty("state", out JsonElement stateValue) || stateValue.ValueKind != JsonValueKind.String) return false;
        BodyProgramNodeState[] named = Enum.GetValues<BodyProgramNodeState>().Where(state => ToWireValue(state) == stateValue.GetString()).ToArray();
        return named.Length == 1 && BodyProgramValidation.MayCarryProof(named[0]);
    }

    /// <summary>
    /// The optional `evicted`: absent, JSON null, or a list of addresses on a node that PROVED an effect.
    ///
    /// <para>
    /// An ADDRESS is a row's own opaque id or the tile a row with no identity is addressed by
    /// (<see cref="BodyProgramValidation.IsEvictedAddress"/>), so the frame refuses a list of arbitrary strings: the field
    /// is what replaced a `key=val;` scan, and a member this gate let through would be a value the Host then has to guess
    /// at. Same states and same reason as <see cref="IsChoreShape"/>, recovered through the same `ToWireValue` projection.
    /// </para>
    /// </summary>
    private static bool IsEvictedShape(JsonElement value)
    {
        if (!value.TryGetProperty("evicted", out JsonElement evicted) || evicted.ValueKind == JsonValueKind.Null) return true;
        if (evicted.ValueKind != JsonValueKind.Array) return false;
        foreach (JsonElement entry in evicted.EnumerateArray())
            if (entry.ValueKind != JsonValueKind.String || !BodyProgramValidation.IsEvictedAddress(entry.GetString())) return false;
        if (!value.TryGetProperty("state", out JsonElement stateValue) || stateValue.ValueKind != JsonValueKind.String) return false;
        BodyProgramNodeState[] named = Enum.GetValues<BodyProgramNodeState>().Where(state => ToWireValue(state) == stateValue.GetString()).ToArray();
        return named.Length == 1 && BodyProgramValidation.MayCarryProof(named[0]);
    }

    /// <summary>
    /// An optional string: absent or JSON null answer true with a null, a non-string answers false rather than reading as
    /// "no reason" - the shape this field exists to make unreadable-by-accident impossible.
    /// </summary>
    private static bool TryReadOptionalString(JsonElement value, string name, out string? text)
    {
        text = null;
        if (!value.TryGetProperty(name, out JsonElement property) || property.ValueKind == JsonValueKind.Null) return true;
        if (property.ValueKind != JsonValueKind.String) return false;
        text = property.GetString();
        return true;
    }

    private static bool IsValidBodyProgramEvent(JsonElement value) => HasExactProperties(value, "cursor", "programId", "kind", "catalogRevision", "nodeId", "nodeAttempt", "atMs")
        && value.GetProperty("cursor").TryGetInt64(out long cursor) && cursor >= 0 && cursor <= BodyProgramValidation.MaximumJavaScriptSafeInteger && ReadOpaqueString(value.GetProperty("programId"), out _)
        && value.GetProperty("kind").ValueKind == JsonValueKind.String && IsReasonCode(value.GetProperty("kind").GetString())
        && value.GetProperty("catalogRevision").TryGetInt64(out long revision) && IsJavaScriptSafeInteger(revision)
        && (value.GetProperty("nodeId").ValueKind == JsonValueKind.Null || ReadOpaqueString(value.GetProperty("nodeId"), out _))
         && (value.GetProperty("nodeAttempt").ValueKind == JsonValueKind.Null || (value.GetProperty("nodeAttempt").TryGetInt32(out int attempt) && attempt >= 0))
         && value.GetProperty("atMs").TryGetInt64(out long atMs) && IsJavaScriptSafeInteger(atMs);

    private static BridgeScope ReadScope(JsonElement value)
    {
        return TryReadScope(value, out BridgeScope? scope) && scope is not null ? scope : throw new InvalidOperationException("Invalid bridge scope.");
    }

    public static BridgeBodyProgramCandidate ProjectBodyProgramCandidate(ActionProgramCandidate candidate) =>
        new(candidate.ProgramId, candidate.Nodes.Select(node => new BridgeBodyProgramCandidateNode(
            node.NodeId, node.ActionId, node.Arguments, node.DependsOn,
            node.Bindings.ToDictionary(pair => pair.Key, pair => new BridgeBodyProgramBinding(pair.Value.ProducerNodeId, pair.Value.FactName), StringComparer.Ordinal))).ToArray(),
            candidate.Priority == BodyProgramPriority.Normal ? null : ToWireValue(candidate.Priority));

    private static string ToWireValue(this BodyProgramPriority priority) => priority switch
    {
        BodyProgramPriority.Background => "background",
        BodyProgramPriority.Normal => "normal",
        BodyProgramPriority.Foreground => "foreground",
        _ => "normal",
    };

    private static bool TryParseBodyProgramPriority(JsonElement container, out BodyProgramPriority priority)
    {
        priority = BodyProgramPriority.Normal;
        if (!container.TryGetProperty("priority", out JsonElement value)) return true;
        if (value.ValueKind != JsonValueKind.String) return false;
        switch (value.GetString())
        {
            case "background":
                priority = BodyProgramPriority.Background;
                return true;
            case "normal":
                priority = BodyProgramPriority.Normal;
                return true;
            case "foreground":
                priority = BodyProgramPriority.Foreground;
                return true;
            default:
                return false;
        }
    }

    private static string ToWireValue(this BodyProgramSubmitCode code) => code switch
    {
        BodyProgramSubmitCode.Accepted => "accepted",
        BodyProgramSubmitCode.Rejected => "rejected",
        BodyProgramSubmitCode.Idempotent => "idempotent",
        BodyProgramSubmitCode.Conflict => "conflict",
        BodyProgramSubmitCode.PersistenceFailure => "persistence_failure",
        BodyProgramSubmitCode.Quarantined => "quarantined",
    };

    private static string ToWireValue(this BodyProgramQueryCode code) => code switch
    {
        BodyProgramQueryCode.Found => "found",
        BodyProgramQueryCode.NotFound => "not_found",
        BodyProgramQueryCode.InvalidInput => "invalid_input",
    };

    private static bool IsBodyProgramSubmitCode(JsonElement value) => value.ValueKind == JsonValueKind.String && IsBodyProgramSubmitCode(value.GetString());

    private static bool IsBodyProgramQueryCode(JsonElement value) => value.ValueKind == JsonValueKind.String && IsBodyProgramQueryCode(value.GetString());

    private static bool IsBodyProgramState(JsonElement value) => value.ValueKind == JsonValueKind.String && IsBodyProgramState(value.GetString());

    private static bool IsBodyProgramNodeState(JsonElement value) => value.ValueKind == JsonValueKind.String && IsBodyProgramNodeState(value.GetString());

    private static string ToWireValue(this BodyProgramState state) => state switch
    {
        BodyProgramState.Active => "active",
        BodyProgramState.Succeeded => "succeeded",
        BodyProgramState.Failed => "failed",
        BodyProgramState.Cancelled => "cancelled",
        BodyProgramState.RecoveryRequired => "recovery_required",
        BodyProgramState.Quarantined => "quarantined",
    };

    private static string ToWireValue(this BodyProgramNodeState state) => state switch
    {
        BodyProgramNodeState.Pending => "pending",
        BodyProgramNodeState.AwaitingHostAdmission => "awaiting_host_admission",
        BodyProgramNodeState.HostAdmitted => "host_admitted",
        BodyProgramNodeState.Running => "running",
        BodyProgramNodeState.Succeeded => "succeeded",
        BodyProgramNodeState.PartiallySucceeded => "partially_succeeded",
        BodyProgramNodeState.Failed => "failed",
        BodyProgramNodeState.Cancelled => "cancelled",
        BodyProgramNodeState.RecoveryRequired => "recovery_required",
        BodyProgramNodeState.Rejected => "rejected",
        BodyProgramNodeState.SkippedDependency => "skipped_dependency",
        BodyProgramNodeState.SkippedProgramAbandoned => "skipped_program_abandoned",
        BodyProgramNodeState.Abandoned => "abandoned",
    };

    public static BridgeBodyProgramSubmitResult ProjectBodyProgramSubmitResult(BodyProgramSubmitResult result) =>
        new(result.Code.ToWireValue(), new BridgeBodyProgramSubmitVerification(result.Verification.Accepted, result.Verification.CatalogRevision, result.Verification.Diagnostics.Select(ProjectDiagnostic).ToArray()), result.Snapshot is null ? null : ProjectBodyProgramStatusSnapshot(result.Snapshot));

    public static BridgeBodyProgramStatusResult ProjectBodyProgramStatusResult(BodyProgramStatusResult result) =>
        new(result.Code.ToWireValue(), result.Snapshot is null ? null : ProjectBodyProgramStatusSnapshot(result.Snapshot),
            result.Programs is null ? null : result.Programs.Select(ProjectBodyProgramStatusSnapshot).ToArray(), result.ProgramCount);

    public static BridgeBodyProgramEventsResult ProjectBodyProgramEventsResult(BodyProgramEventsResult result) =>
        new(result.ProgramId, result.Code.ToWireValue(), result.Events.Select(@event => new BridgeBodyProgramEvent(
            @event.Cursor, @event.ProgramId, @event.Kind, @event.CatalogRevision, @event.NodeId, @event.NodeAttempt, @event.AtMs)).ToArray(), result.NextCursor, result.HighWater);

    private static BridgeBodyProgramDiagnostic ProjectDiagnostic(BodyProgramDiagnostic diagnostic) =>
        new(diagnostic.Severity == BodyProgramDiagnosticSeverity.Error ? "error" : throw new ArgumentOutOfRangeException(nameof(diagnostic)),
            diagnostic.Code, diagnostic.NodeId, diagnostic.Path, diagnostic.WireMessage);

    private static BridgeBodyProgramStatusSnapshot ProjectBodyProgramStatusSnapshot(BodyProgramStatusSnapshot snapshot) =>
        new(snapshot.ProgramId, snapshot.State.ToWireValue(), snapshot.CatalogRevision, snapshot.StopEpoch, snapshot.EventHighWater,
            snapshot.Nodes.Select(node =>
            {
                BodyProgramNodeWork work = snapshot.Work.Single(candidate => candidate.NodeId == node.NodeId);
                return new BridgeBodyProgramNodeStatus(node.NodeId, node.State.ToWireValue(), node.NodeAttempt, node.AdmissionAttempt, node.RejectionCode, node.FailureCode, node.Hint, node.RefusalDetail, node.RecoveryDiagnostic, work.ActionId, work.X, work.Y, node.Evidence, node.PostconditionVerification, node.Chore, node.Evicted);
            }).ToArray());

    private static bool TryReadBodyProgramCandidate(JsonElement value, out ActionProgramCandidate? candidate)
    {
        candidate = null;
        if (value.ValueKind != JsonValueKind.Object || !HasExactPropertiesOrOptional(value, new[] { "programId", "nodes" }, new[] { "priority" })
            || value.GetProperty("programId").ValueKind != JsonValueKind.String
            || !IsOpaqueId(value.GetProperty("programId").GetString())
            || !TryParseBodyProgramPriority(value, out BodyProgramPriority priority)
            || value.GetProperty("nodes").ValueKind != JsonValueKind.Array
            || value.GetProperty("nodes").GetArrayLength() is < 1 or > BodyProgramValidation.MaximumNodes)
            return false;

        List<ActionProgramCandidateNode> nodes = new();
        foreach (JsonElement node in value.GetProperty("nodes").EnumerateArray())
        {
            if (node.ValueKind != JsonValueKind.Object
                || !HasExactPropertiesOrOptional(node, new[] { "nodeId", "actionId", "arguments", "dependsOn", "bindings" }, new[] { "orderedAfter" })
                || !ReadOpaqueString(node.GetProperty("nodeId"), out string? nodeId)
                || !ReadOpaqueString(node.GetProperty("actionId"), out string? actionId)
                || !TryReadRuntimeArguments(node.GetProperty("arguments"), out IReadOnlyDictionary<string, BodyProgramRuntimeValue>? arguments)
                || !TryReadIdentifierList(node.GetProperty("dependsOn"), 8, out IReadOnlyList<string>? dependsOn)
                || !TryReadOptionalIdentifierList(node, "orderedAfter", 8, out IReadOnlyList<string> orderedAfter)
                || !TryReadBodyProgramBindings(node.GetProperty("bindings"), out IReadOnlyDictionary<string, ActionProgramBinding>? bindings))
                return false;
            nodes.Add(new ActionProgramCandidateNode(nodeId!, actionId!, arguments!, dependsOn!, bindings!) { OrderedAfter = orderedAfter });
        }
        candidate = new ActionProgramCandidate(value.GetProperty("programId").GetString()!, Array.AsReadOnly(nodes.ToArray()))
        {
            Priority = priority,
        };
        return true;
    }

    private static bool TryReadRuntimeArguments(JsonElement value, out IReadOnlyDictionary<string, BodyProgramRuntimeValue>? arguments)
    {
        arguments = null;
        if (value.ValueKind != JsonValueKind.Object || value.EnumerateObject().Count() > 32) return false;
        Dictionary<string, BodyProgramRuntimeValue> result = new(StringComparer.Ordinal);
        foreach (JsonProperty property in value.EnumerateObject())
        {
            if (!IsOpaqueId(property.Name) || property.Value.ValueKind != JsonValueKind.Object
                || !property.Value.TryGetProperty("type", out JsonElement type)
                || type.ValueKind != JsonValueKind.String || !IsBoundedString(type.GetString(), 64)) return false;
            string typeValue = type.GetString()!;
            // THE LOOP FORM arrives tagged, and becomes the canonical string its argument declares at this boundary - the
            // one place that knows the tag exists. See `FarmhandForEachArguments.TryCanonicalize`.
            if (typeValue == "loop")
            {
                if (!FarmhandForEachArguments.TryCanonicalize(property.Value, out string? document)
                    || !result.TryAdd(property.Name, new BodyProgramRuntimeValue("string", document))) return false;
                continue;
            }
            if (typeValue is not ("integer" or "string" or "boolean" or "destination_selector")) return false;
            if (typeValue == "destination_selector")
            {
                if (!HasExactProperties(property.Value, "type", "destination")
                    || !TryReadBodyProgramSelector(property.Value.GetProperty("destination"), out BodyProgramDestinationSelector? selector)) return false;
                if (!result.TryAdd(property.Name, new BodyProgramRuntimeValue(typeValue, null, selector))) return false;
            }
            else
            {
                if (!HasExactProperties(property.Value, "type", "canonicalValue")
                    || property.Value.GetProperty("canonicalValue").ValueKind != JsonValueKind.String
                    || !IsBoundedString(property.Value.GetProperty("canonicalValue").GetString(), 512)) return false;
                string canonicalValue = property.Value.GetProperty("canonicalValue").GetString()!;
                if (typeValue == "integer"
                    && !BodyProgramValidation.TryDecodeRuntimeValue(new BodyProgramRuntimeValue(typeValue, canonicalValue), BodyProgramArgumentKind.Integer, out _)) return false;
                if (!result.TryAdd(property.Name, new BodyProgramRuntimeValue(typeValue, canonicalValue))) return false;
            }
        }
        arguments = new System.Collections.ObjectModel.ReadOnlyDictionary<string, BodyProgramRuntimeValue>(result);
        return true;
    }

    private static bool TryReadBodyProgramSelector(JsonElement value, out BodyProgramDestinationSelector? selector)
    {
        selector = BodyProgramValidation.TryReadSelectorShape(value, out string? kind, out string? label, out string? reference)
            ? BodyProgramValidation.SelectorFromShape(kind, label, reference)
            : null;
        if (selector is not null && !BodyProgramValidation.IsValidSelector(selector)) selector = null;
        return selector is not null;
    }

    private static bool TryReadIdentifierList(JsonElement value, int maximum, out IReadOnlyList<string>? values)
    {
        values = null;
        if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() > maximum) return false;
        List<string> result = new();
        foreach (JsonElement item in value.EnumerateArray()) if (!ReadOpaqueString(item, out string? id)) return false; else result.Add(id!);
        values = Array.AsReadOnly(result.ToArray()); return true;
    }

    /// <summary>
    /// An optional identifier list: absent reads as an EMPTY list, never as an unknown shape.
    ///
    /// <para>
    /// This is the one property the optional key has. A 5-key node is what every Host sent before an ordering-only edge
    /// existed, so an absent `orderedAfter` means exactly what it said then: nothing is ordered by it. A key that is
    /// present but malformed fails the whole frame, the way every other malformed field does.
    /// </para>
    /// </summary>
    private static bool TryReadOptionalIdentifierList(JsonElement node, string name, int maximum, out IReadOnlyList<string> values)
    {
        values = Array.Empty<string>();
        if (!node.TryGetProperty(name, out JsonElement value)) return true;
        if (!TryReadIdentifierList(value, maximum, out IReadOnlyList<string>? read) || read is null) return false;
        values = read;
        return true;
    }

    private static bool TryReadBodyProgramBindings(JsonElement value, out IReadOnlyDictionary<string, ActionProgramBinding>? bindings)
    {
        bindings = null;
        if (value.ValueKind != JsonValueKind.Object || value.EnumerateObject().Count() > MaximumBodyProgramBindingsPerNode) return false;
        Dictionary<string, ActionProgramBinding> result = new(StringComparer.Ordinal);
        foreach (JsonProperty property in value.EnumerateObject())
        {
            if (!IsOpaqueId(property.Name) || !HasExactProperties(property.Value, "nodeId", "factName")
                || !ReadOpaqueString(property.Value.GetProperty("nodeId"), out string? producerNodeId)
                || !ReadOpaqueString(property.Value.GetProperty("factName"), out string? factName)) return false;
            if (!result.TryAdd(property.Name, new ActionProgramBinding(producerNodeId!, factName!))) return false;
        }
        bindings = new System.Collections.ObjectModel.ReadOnlyDictionary<string, ActionProgramBinding>(result); return true;
    }

    private static bool ReadOpaqueString(JsonElement value, out string? result) { result = value.ValueKind == JsonValueKind.String ? value.GetString() : null; return IsOpaqueId(result); }
    /// <summary>
    /// A derived resource claim's VALUE is either an opaque id (a scoped player, an action identity) or the resource
    /// identity the Mod published verbatim (`tool:scythe`). The namespaced shape is admitted here and nowhere else,
    /// so widening it cannot loosen any other opaque-id field.
    /// </summary>
    private static bool ReadResourceClaimValue(JsonElement value, out string? result)
    {
        result = value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        return IsOpaqueId(result) || BodyProgramValidation.IsResourceClaimKey(result);
    }
    private static bool IsBoundedString(string? value, int maximum) => value is not null && value.Length <= maximum;
    /// <summary>
    /// The `correlationId` of a frame whose typed parse FAILED, so a refusal can still be attached to the call it
    /// refuses.
    ///
    /// Measured 2026-10-17/18 (audit of that night's runs): `HandleExecute` refused an unparseable execution request
    /// with `SerializeError(state, null, "invalid_envelope")`, and the Host resolves responses by correlation id - so a
    /// null-correlated refusal matched no pending call and could never settle it. The caller saw only its own 45 s
    /// timer, which is the same "refusal nobody named" shape the night was made of. The id is read best-effort and
    /// bounded: a frame that has no usable id still refuses, it just cannot be attributed.
    /// </summary>
    internal static string? TryReadCorrelationId(string json)
    {
        try
        {
            using JsonDocument document = JsonDocument.Parse(json);
            if (document.RootElement.ValueKind != JsonValueKind.Object) return null;
            if (!document.RootElement.TryGetProperty("correlationId", out JsonElement correlation)) return null;
            if (correlation.ValueKind != JsonValueKind.String) return null;
            string? value = correlation.GetString();
            return IsOpaqueId(value) ? value : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public static bool TryDeserializeExecutionRequest(
        string json,
        out BridgeEnvelope<BridgeExecutionRequest>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "execution_request", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound execution parser returned no document.");
        using (parsedDocument)
        {
            if (!HasExactProperties(payload, "requestId", "idempotencyKey", "action", "args", "expectedRevision", "deadlineMs")
                || !payload.TryGetProperty("action", out JsonElement action)
                || action.ValueKind != JsonValueKind.String
                || !payload.TryGetProperty("args", out JsonElement args)
                || ExecutionArgumentProperties(action.GetString()) is not { } argumentProperties
                || !HasExecutionArgumentShape(args, action.GetString()!, argumentProperties)
                 || (action.GetString() == "navigate_to_destination"
                     && (!args.TryGetProperty("destination", out JsonElement destination)
                         || !IsExactNavigationDestinationSelector(destination)))
                 || (action.GetString() == "send_multiplayer_chat"
                     && (!args.TryGetProperty("text", out JsonElement chatText)
                         || chatText.ValueKind != JsonValueKind.String
                         || chatText.GetString() is not { } chatTextValue
                         || string.IsNullOrWhiteSpace(chatTextValue)
                         || chatTextValue.Length > FarmhandActionCatalog.ChatMessageMaximumLength))
                 || (action.GetString() == "express_emote"
                    && (!args.TryGetProperty("emote", out JsonElement emote)
                        || emote.ValueKind != JsonValueKind.String
                        || emote.GetString() is not { } emoteStr
                        || !FarmhandActionCatalog.EmoteEnum.Contains(emoteStr, StringComparer.Ordinal)))
                || (action.GetString() == "equip_tool"
                    && (!args.TryGetProperty("tool", out JsonElement tool)
                        || tool.ValueKind != JsonValueKind.String
                        || tool.GetString() is not { } toolStr
                        || !FarmhandActionCatalog.ToolEnum.Contains(toolStr, StringComparer.Ordinal)))
                || (action.GetString() == "face_direction"
                    && (!args.TryGetProperty("direction", out JsonElement direction)
                        || direction.ValueKind != JsonValueKind.String
                        || direction.GetString() is not { } directionStr
                        || !FarmhandActionCatalog.DirectionEnum.Contains(directionStr, StringComparer.Ordinal))))
            {
                reasonCode = "invalid_envelope";
                return false;
            }
            return TryDeserializeEnvelope(parsedDocument, out envelope, out reasonCode);
        }
    }

    public static bool TryDeserializeObserveSceneRequest(
        string json,
        out BridgeEnvelope<ObserveSceneRequestPayload>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "observe_scene_request", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        using (document!)
        {
            if (!TryReadObserveSceneRequest(payload, out int radius))
            {
                reasonCode = "invalid_observe_scene_request";
                return false;
            }

            JsonElement root = document!.RootElement;
            envelope = new BridgeEnvelope<ObserveSceneRequestPayload>(
                Version,
                root.GetProperty("messageId").GetString()!,
                root.GetProperty("correlationId").GetString()!,
                root.GetProperty("timestampMs").GetInt64(),
                ReadScope(root.GetProperty("scope")),
                "observe_scene_request",
                new ObserveSceneRequestPayload(radius));
            reasonCode = "accepted";
            return true;
        }
    }

    public static bool TryDeserializeObserveSceneResult(
        string json,
        out BridgeEnvelope<ObserveSceneResultPayload>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "observe_scene_result", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        using (document!)
        {
            if (!TryReadObserveSceneResult(payload, out ObserveSceneResultPayload? result) || result is null)
            {
                reasonCode = "invalid_observe_scene_result";
                return false;
            }

            JsonElement root = document!.RootElement;
            envelope = new BridgeEnvelope<ObserveSceneResultPayload>(
                Version,
                root.GetProperty("messageId").GetString()!,
                root.GetProperty("correlationId").GetString()!,
                root.GetProperty("timestampMs").GetInt64(),
                ReadScope(root.GetProperty("scope")),
                "observe_scene_result",
                result);
            reasonCode = "accepted";
            return true;
        }
    }

    private static bool TryReadObserveSceneRequest(JsonElement payload, out int radius)
    {
        radius = ObserveSceneRequestPayload.DefaultRadius;
        if (HasExactProperties(payload))
            return true;
        if (!HasExactProperties(payload, "radius")
            || !payload.TryGetProperty("radius", out JsonElement radiusValue)
            || radiusValue.ValueKind != JsonValueKind.Number
            || !radiusValue.TryGetInt32(out radius))
            return false;
        return radius is >= 0 and <= 30;
    }

    private static bool TryReadObserveSceneResult(JsonElement payload, out ObserveSceneResultPayload? result)
    {
        result = null;
        if (!HasExactProperties(payload, "observationId", "currentLocation", "currentRegion", "affordances", "summary", "partial", "truncatedReason", "ground")
            || !ReadOpaqueString(payload.GetProperty("observationId"), out string? observationId)
            || !IsValidObservationId(observationId)
            || !ReadSceneText(payload.GetProperty("currentLocation"), 128, out string? currentLocation)
            || !ReadSceneText(payload.GetProperty("currentRegion"), 128, out string? currentRegion)
            || !ReadSceneText(payload.GetProperty("summary"), 512, out string? summary)
            || payload.GetProperty("affordances").ValueKind != JsonValueKind.Array
            || payload.GetProperty("affordances").GetArrayLength() > 20
            || !TryReadSceneBoolean(payload.GetProperty("partial"), out bool partial))
            return false;

        if (!TryReadObserveSceneGround(payload.GetProperty("ground"), out ObserveSceneGroundPayload? ground))
            return false;

        JsonElement truncatedReason = payload.GetProperty("truncatedReason");
        string? parsedTruncatedReason = null;
        if (!partial)
        {
            if (truncatedReason.ValueKind != JsonValueKind.Null)
                return false;
        }
        else if (truncatedReason.ValueKind != JsonValueKind.String
            || truncatedReason.GetString() is not ("maximum_affordances" or "payload_limit" or "ground_limit"))
        {
            return false;
        }
        else
        {
            parsedTruncatedReason = truncatedReason.GetString();
        }

        List<ObserveSceneAffordancePayload> affordances = new();
        HashSet<string> references = new(StringComparer.Ordinal);
        foreach (JsonElement affordance in payload.GetProperty("affordances").EnumerateArray())
        {
            if (!TryReadObserveSceneAffordance(affordance, out ObserveSceneAffordancePayload? parsedAffordance)
                || parsedAffordance is null
                || !references.Add(parsedAffordance.Ref))
                return false;
            affordances.Add(parsedAffordance);
        }

        result = new ObserveSceneResultPayload(
            observationId!,
            currentLocation!,
            currentRegion!,
            Array.AsReadOnly(affordances.ToArray()),
            summary!,
            partial,
            parsedTruncatedReason,
            ground);
        return true;
    }

    private static bool TryReadObserveSceneGround(JsonElement value, out ObserveSceneGroundPayload? ground)
    {
        ground = null;
        if (value.ValueKind == JsonValueKind.Null)
            return true;
        if (value.ValueKind != JsonValueKind.Object
            || !HasExactProperties(value, "dominantKind", "dominantTileCount", "scannedTileCount", "exceptions", "omittedExceptionTileCount")
            || !ReadSceneText(value.GetProperty("dominantKind"), 16, out string? dominantKind)
            || dominantKind is not ("grass" or "dirt" or "stone" or "wood" or "other")
            || !value.GetProperty("dominantTileCount").TryGetInt32(out int dominantTileCount)
            || dominantTileCount < 0
            || !value.GetProperty("scannedTileCount").TryGetInt32(out int scannedTileCount)
            || scannedTileCount < 0
            || dominantTileCount > scannedTileCount
            || !value.GetProperty("omittedExceptionTileCount").TryGetInt32(out int omittedExceptionTileCount)
            || omittedExceptionTileCount < 0
            || value.GetProperty("exceptions").ValueKind != JsonValueKind.Array
            || value.GetProperty("exceptions").GetArrayLength() > 12)
            return false;

        List<ObserveSceneGroundTilePayload> exceptions = new();
        foreach (JsonElement exception in value.GetProperty("exceptions").EnumerateArray())
        {
            if (exception.ValueKind != JsonValueKind.Object
                || !HasExactProperties(exception, "tileX", "tileY", "kind")
                || !exception.GetProperty("tileX").TryGetInt32(out int tileX)
                || !exception.GetProperty("tileY").TryGetInt32(out int tileY)
                || !ReadSceneText(exception.GetProperty("kind"), 16, out string? exceptionKind)
                || exceptionKind is not ("grass" or "dirt" or "stone" or "wood" or "other"))
                return false;
            exceptions.Add(new ObserveSceneGroundTilePayload(tileX, tileY, exceptionKind));
        }

        ground = new ObserveSceneGroundPayload(
            dominantKind,
            dominantTileCount,
            scannedTileCount,
            Array.AsReadOnly(exceptions.ToArray()),
            omittedExceptionTileCount);
        return true;
    }

    private static bool TryReadObserveSceneAffordance(JsonElement value, out ObserveSceneAffordancePayload? affordance)
    {
        affordance = null;
        // `reachable` is OPTIONAL on the wire: it is written only when the observation could measure it, because an
        // `reachable` and `identity` are both optional: an undecided probe and an affordance kind with no entity identity
        // each omit their key rather than writing `null` (measured: an explicit null pushed the golden payload past the
        // byte ceiling's headroom). ABSENT and `null` both mean undecided, and NEITHER may be read as `false`.
        bool hasReachable = value.TryGetProperty("reachable", out JsonElement reachableElement);
        bool hasIdentity = value.TryGetProperty("identity", out JsonElement identityElement);
        string[] expectedNames = new[] { "ref", "kind", "name", "distance", "direction", "actionHint" }
            .Concat(hasReachable ? new[] { "reachable" } : Array.Empty<string>())
            .Concat(hasIdentity ? new[] { "identity" } : Array.Empty<string>())
            .ToArray();
        bool? reachable = null;
        string? identity = null;
        if (!HasOptionalProperties(value, expectedNames)
            || !ReadSceneReference(value.GetProperty("ref"), out string? reference)
            || !ReadSceneText(value.GetProperty("name"), 128, out string? name)
            || !value.GetProperty("distance").TryGetInt32(out int distance)
            || distance is < 0 or > 30
            || !TryReadSceneOptionalText(value.GetProperty("actionHint"), 160, out string? actionHint)
            || (hasReachable && !TryReadSceneOptionalBoolean(reachableElement, out reachable))
            || (hasIdentity && !ReadSceneText(identityElement, 128, out identity))
            || value.GetProperty("kind").ValueKind != JsonValueKind.String
            || value.GetProperty("kind").GetString() is not ("npc" or "chest" or "crop" or "tree" or "animal" or "forage" or "door" or "machine" or "water_source" or "weed" or "stone" or "debris" or "artifact_spot")
            || value.GetProperty("direction").ValueKind != JsonValueKind.String
            || value.GetProperty("direction").GetString() is not ("North" or "South" or "East" or "West" or "CurrentTile"))
            return false;

        affordance = new ObserveSceneAffordancePayload(
            reference!,
            value.GetProperty("kind").GetString()!,
            name!,
            distance,
            value.GetProperty("direction").GetString()!,
            actionHint,
            reachable,
            identity);
        return true;
    }

    /// <summary>
    /// The exact-required set plus a NAMED set of keys that may be present or absent, in any combination: unknown and
    /// duplicated names still fail, and absence is not a fixed tail.
    ///
    /// <para>
    /// This exists because the two node-status cause codes are mutually exclusive by state - a `rejected` node carries
    /// `rejectionCode`, a `failed` one carries `failureCode` - so no declaration order can express both as an optional
    /// tail. It mirrors the Host's <c>hasExactKeysOrOptional</c> so the two sides state the same rule once.
    /// </para>
    /// </summary>
    internal static bool HasExactPropertiesOrOptional(JsonElement value, string[] required, string[] optional)
    {
        if (value.ValueKind != JsonValueKind.Object) return false;
        HashSet<string> requiredNames = new(required, StringComparer.Ordinal);
        HashSet<string> optionalNames = new(optional, StringComparer.Ordinal);
        HashSet<string> seen = new(StringComparer.Ordinal);
        foreach (JsonProperty property in value.EnumerateObject())
        {
            if ((!requiredNames.Contains(property.Name) && !optionalNames.Contains(property.Name)) || !seen.Add(property.Name)) return false;
        }
        return requiredNames.All(seen.Contains);
    }

    /// <summary>
    /// The exactness rule of <see cref="HasExactProperties"/> for a record whose optional members may be present or
    /// absent: unknown and duplicated names still fail, and absence is allowed only from the tail of
    /// <paramref name="names"/> onward, so a required field cannot go missing while an optional one is present.
    /// </summary>
    private static bool HasOptionalProperties(JsonElement value, string[] names)
    {
        if (value.ValueKind != JsonValueKind.Object)
            return false;
        HashSet<string> expected = new(names, StringComparer.Ordinal);
        HashSet<string> actual = new(StringComparer.Ordinal);
        foreach (JsonProperty property in value.EnumerateObject())
        {
            if (!expected.Contains(property.Name) || !actual.Add(property.Name))
                return false;
        }
        for (int index = 0; index < names.Length; index += 1)
        {
            if (actual.Contains(names[index]))
                continue;
            // First absent name: every later name must be absent as well.
            for (int later = index; later < names.Length; later += 1)
            {
                if (actual.Contains(names[later]))
                    return false;
            }
            return true;
        }
        return true;
    }

    /// <summary>Reads a tri-state boolean from the wire: <c>true</c>, <c>false</c>, or <c>null</c> for undecided.</summary>
    private static bool TryReadSceneOptionalBoolean(JsonElement value, out bool? result)
    {
        result = null;
        switch (value.ValueKind)
        {
            case JsonValueKind.Null:
                return true;
            case JsonValueKind.True:
            case JsonValueKind.False:
                result = value.GetBoolean();
                return true;
            default:
                return false;
        }
    }

    private static bool TryReadSceneBoolean(JsonElement value, out bool result)
    {
        result = false;
        if (value.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            return false;
        result = value.GetBoolean();
        return true;
    }

    private static bool TryReadSceneOptionalText(JsonElement value, int maximumLength, out string? text)
    {
        text = null;
        if (value.ValueKind == JsonValueKind.Null)
            return true;
        if (value.ValueKind != JsonValueKind.String)
            return false;
        text = value.GetString();
        return text is not null
            && text.Length <= maximumLength
            && !text.Any(char.IsControl);
    }

    private static bool ReadSceneText(JsonElement value, int maximumLength, out string? text)
    {
        text = value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        return text is { Length: >= 1 }
            && text.Length <= maximumLength
            && !text.Any(char.IsControl);
    }

    private static bool ReadSceneReference(JsonElement value, out string? reference)
    {
        reference = value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        if (reference is null || !reference.StartsWith("sr1_", StringComparison.Ordinal) || reference.Length != 20)
            return false;

        string encoded = reference[4..];
        if (encoded.Any(character => !((character >= 'A' && character <= 'Z')
            || (character >= 'a' && character <= 'z')
            || (character >= '0' && character <= '9')
            || character is '-' or '_')))
            return false;

        Span<byte> bytes = stackalloc byte[12];
        return Convert.TryFromBase64String(encoded.Replace('-', '+').Replace('_', '/'), bytes, out int written)
            && written == bytes.Length;
    }

    private static bool IsValidObserveSceneRequest(ObserveSceneRequestPayload? request) => request is not null
        && request.Radius is >= 0 and <= 30;

    private static bool IsValidObserveSceneResult(ObserveSceneResultPayload? result) => result is not null
        && IsValidObservationId(result.ObservationId)
         && IsValidSceneText(result.CurrentLocation, 128)
        && IsValidSceneText(result.CurrentRegion, 128)
        && IsValidSceneText(result.Summary, 512)
        && result.Affordances is { Count: <= 20 }
        && result.Affordances.DistinctBy(affordance => affordance.Ref, StringComparer.Ordinal).Count() == result.Affordances.Count
        && result.Affordances.All(IsValidObserveSceneAffordance)
        && IsValidObserveSceneGround(result.Ground)
        && (!result.Partial ? result.TruncatedReason is null : result.TruncatedReason is "maximum_affordances" or "payload_limit" or "ground_limit");

    private static bool IsValidObserveSceneGround(ObserveSceneGroundPayload? ground) => ground is null
        || (ground.DominantKind is "grass" or "dirt" or "stone" or "wood" or "other"
            && ground.DominantTileCount >= 0
            && ground.ScannedTileCount >= 0
            && ground.DominantTileCount <= ground.ScannedTileCount
            && ground.OmittedExceptionTileCount >= 0
            && ground.Exceptions is { Count: <= 12 }
            && ground.Exceptions.All(tile => tile is not null
                && tile.Kind is "grass" or "dirt" or "stone" or "wood" or "other"));

    private static bool IsValidObserveSceneAffordance(ObserveSceneAffordancePayload? affordance) => affordance is not null
        && IsValidSceneReference(affordance.Ref)
        && affordance.Kind is "npc" or "chest" or "crop" or "tree" or "animal" or "forage" or "door" or "machine" or "water_source" or "weed" or "stone" or "debris" or "artifact_spot"
        && IsValidSceneText(affordance.Name, 128)
        && affordance.Distance is >= 0 and <= 30
        && affordance.Direction is "North" or "South" or "East" or "West" or "CurrentTile"
        && (affordance.ActionHint is null || affordance.ActionHint.Length <= 160 && !affordance.ActionHint.Any(char.IsControl));

    private static bool IsValidSceneText(string? value, int maximumLength) => value is { Length: >= 1 }
        && value.Length <= maximumLength
        && !value.Any(char.IsControl);

    private static bool IsValidObservationId(string? value) => value is not null
        && value.StartsWith("so1_", StringComparison.Ordinal)
        && value.Length == 26
        && value[4..].All(character =>
            (character >= 'A' && character <= 'Z') || (character >= 'a' && character <= 'z')
            || (character >= '0' && character <= '9') || character is '-' or '_');

    private static bool IsValidSceneReference(string? value)
    {
        if (value is null || !value.StartsWith("sr1_", StringComparison.Ordinal) || value.Length != 20)
            return false;
        string encoded = value[4..];
        if (encoded.Any(character => !((character >= 'A' && character <= 'Z')
            || (character >= 'a' && character <= 'z')
            || (character >= '0' && character <= '9')
            || character is '-' or '_')))
            return false;
        Span<byte> bytes = stackalloc byte[12];
        return Convert.TryFromBase64String(encoded.Replace('-', '+').Replace('_', '/'), bytes, out int written)
            && written == bytes.Length;
    }

    private static bool IsValidObserveSceneRequestEnvelope(BridgeEnvelope<ObserveSceneRequestPayload>? envelope) => envelope is not null
        && IsValidEnvelope(envelope.ProtocolVersion, envelope.MessageId, envelope.CorrelationId, envelope.TimestampMs, envelope.Scope, envelope.Type, "observe_scene_request")
        && IsValidObserveSceneRequest(envelope.Payload);

    private static bool IsValidObserveSceneResultEnvelope(BridgeEnvelope<ObserveSceneResultPayload>? envelope) => envelope is not null
        && IsValidEnvelope(envelope.ProtocolVersion, envelope.MessageId, envelope.CorrelationId, envelope.TimestampMs, envelope.Scope, envelope.Type, "observe_scene_result")
        && IsValidObserveSceneResult(envelope.Payload);

    public static bool TryDeserializeNavigationReadRequest(
        string json,
        out BridgeEnvelope<BridgeNavigationReadRequest>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "navigation_read_request", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound navigation-read parser returned no document.");
        using (parsedDocument)
        {
            if (!HasExactProperties(payload, "operation", "args")
                || !payload.TryGetProperty("operation", out JsonElement operation)
                || operation.ValueKind != JsonValueKind.String
                || !payload.TryGetProperty("args", out JsonElement args)
                || !IsExactNavigationReadArgs(operation.GetString(), args))
            {
                reasonCode = "invalid_navigation_read_request";
                return false;
            }
            try
            {
                envelope = JsonSerializer.Deserialize<BridgeEnvelope<BridgeNavigationReadRequest>>(parsedDocument.RootElement.GetRawText(), JsonOptions);
                if (envelope is null || envelope.Payload.Args is null)
                {
                    reasonCode = "invalid_navigation_read_request";
                    return false;
                }
                reasonCode = "accepted";
                return true;
            }
            catch (JsonException)
            {
                reasonCode = "invalid_json";
                return false;
            }
        }
    }

    /// <summary>
    /// One destination-index publication request: the current generation's names, and nothing else.
    ///
    /// <para>
    /// The payload is an EMPTY object. There is no argument because the answer is not a query: it is the one directory the
    /// world has, published so the Host can match a query against it without a game launch, a game thread or a ranking
    /// algorithm in the Mod (`design/adr/0014-thin-stardew-mod.md`). A shape with a selector or a limit would move the
    /// decision back to this side of the wire.
    /// </para>
    /// </summary>
    public static bool TryDeserializeDestinationIndexRequest(
        string json,
        out BridgeEnvelope<BridgeDestinationIndexRequest>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "destination_index_request", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound destination-index parser returned no document.");
        using (parsedDocument)
        {
            if (!HasExactProperties(payload))
            {
                reasonCode = "invalid_destination_index_request";
                return false;
            }
            try
            {
                envelope = JsonSerializer.Deserialize<BridgeEnvelope<BridgeDestinationIndexRequest>>(parsedDocument.RootElement.GetRawText(), JsonOptions);
                if (envelope is null)
                {
                    reasonCode = "invalid_destination_index_request";
                    return false;
                }
                reasonCode = "accepted";
                return true;
            }
            catch (JsonException)
            {
                reasonCode = "invalid_json";
                return false;
            }
        }
    }

    /// <summary>
    /// One content-table query: `{ table, key }`, where `key` is null for the row ids.
    ///
    /// <para>
    /// `table` is an engine table name, not a path: the Mod resolves it against its own registry and answers
    /// `unknown_table` by name for anything else, so an unknown table can never become a filesystem read.
    /// </para>
    /// </summary>
    public static bool TryDeserializeDataQueryRequest(
        string json,
        out BridgeEnvelope<BridgeDataQueryRequest>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "data_query_request", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound data-query parser returned no document.");
        using (parsedDocument)
        {
            if (!HasExactProperties(payload, "table", "key")
                || !payload.TryGetProperty("table", out JsonElement table)
                || table.ValueKind != JsonValueKind.String
                || !IsTableName(table.GetString())
                || !payload.TryGetProperty("key", out JsonElement key)
                || key.ValueKind is not (JsonValueKind.String or JsonValueKind.Null)
                || (key.ValueKind == JsonValueKind.String && !IsTableRowKey(key.GetString())))
            {
                reasonCode = "invalid_data_query_request";
                return false;
            }
            try
            {
                envelope = JsonSerializer.Deserialize<BridgeEnvelope<BridgeDataQueryRequest>>(parsedDocument.RootElement.GetRawText(), JsonOptions);
                if (envelope is null)
                {
                    reasonCode = "invalid_data_query_request";
                    return false;
                }
                reasonCode = "accepted";
                return true;
            }
            catch (JsonException)
            {
                reasonCode = "invalid_json";
                return false;
            }
        }
    }

    /// <summary>
    /// One social question about another human player: `{}` for the bounded overview, or `{ npcName }` for one villager.
    ///
    /// <para>
    /// THE TWO SHAPES ARE EXCLUSIVE and the exact key set is what enforces it, the same rule the tile-area parser states:
    /// a frame carrying `npcName` asks about that villager, an EMPTY frame asks for the overview, and anything else - an
    /// unknown key, a non-string name, a blank name - is `invalid_player_social_query_request` rather than a question the
    /// Mod guessed at.
    /// </para>
    /// </summary>
    public static bool TryDeserializePlayerSocialQueryRequest(
        string json,
        out BridgeEnvelope<BridgePlayerSocialQueryRequest>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "player_social_query_request", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound player-social parser returned no document.");
        using (parsedDocument)
        {
            bool overview = HasExactProperties(payload);
            bool named = HasExactProperties(payload, "npcName")
                && payload.TryGetProperty("npcName", out JsonElement npcName)
                && npcName.ValueKind == JsonValueKind.String
                && IsTableName(npcName.GetString());
            if (!overview && !named)
            {
                reasonCode = "invalid_player_social_query_request";
                return false;
            }
            try
            {
                envelope = JsonSerializer.Deserialize<BridgeEnvelope<BridgePlayerSocialQueryRequest>>(parsedDocument.RootElement.GetRawText(), JsonOptions);
                if (envelope is null)
                {
                    reasonCode = "invalid_player_social_query_request";
                    return false;
                }
                reasonCode = "accepted";
                return true;
            }
            catch (JsonException)
            {
                reasonCode = "invalid_json";
                return false;
            }
        }
    }

    /// <summary>
    /// One tile question, in exactly one of its two shapes: `{ x, y, w, h }` for the tiles `x..x+w-1` by `y..y+h-1`,
    /// or `{ tiles: [{ x, y }, ...] }` for a discrete point list.
    ///
    /// <para>
    /// The numbers are bounded here and nowhere narrower: the AREA bound (<c>TileAreaQuery.AreaLimit</c>, derived from the
    /// frame) belongs to the answer, not to the frame, because a caller that asks for more than it admits must be told
    /// `inspect_tiles_area_too_large:&lt;limit&gt;:&lt;w&gt;x&lt;h&gt;` rather than have the whole frame rejected by the
    /// transport with no statement of the limit.
    /// </para>
    ///
    /// <para>
    /// THE TWO SHAPES ARE EXCLUSIVE, and the exact key set is what enforces it: a frame carrying the four rectangle
    /// numbers AND `tiles`, or carrying neither, is refused here as `invalid_tile_area_request` - a request that named two
    /// questions would get one answer, and the caller could not tell which of the two it describes. A point must also be
    /// exactly `{ x, y }` inside the same <c>TileAreaQuery.CoordinateLimit</c>-shaped bounds the rectangle corners
    /// use, because a point outside them is a coordinate no map declares.
    /// </para>
    /// </summary>
    public static bool TryDeserializeTileAreaRequest(
        string json,
        out BridgeEnvelope<BridgeTileAreaQueryRequest>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "tile_area_request", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound tile-area parser returned no document.");
        using (parsedDocument)
        {
            if (!IsTileRectangleQuestion(payload) && !IsTilePointQuestion(payload))
            {
                reasonCode = "invalid_tile_area_request";
                return false;
            }
            try
            {
                envelope = JsonSerializer.Deserialize<BridgeEnvelope<BridgeTileAreaQueryRequest>>(parsedDocument.RootElement.GetRawText(), JsonOptions);
                if (envelope is null)
                {
                    reasonCode = "invalid_tile_area_request";
                    return false;
                }
                reasonCode = "accepted";
                return true;
            }
            catch (JsonException)
            {
                reasonCode = "invalid_json";
                return false;
            }
        }
    }

    /// <summary>The rectangle form: the four numbers and nothing else, each inside the bounds the answer re-states.</summary>
    private static bool IsTileRectangleQuestion(JsonElement payload) =>
        HasExactProperties(payload, "x", "y", "w", "h")
        && TryReadRectangleCoordinate(payload, "x", out _)
        && TryReadRectangleCoordinate(payload, "y", out _)
        && TryReadRectangleSide(payload, "w", out _)
        && TryReadRectangleSide(payload, "h", out _);

    /// <summary>
    /// The point form: `tiles` and nothing else, holding at least one `{ x, y }` in the rectangle corners' own bounds.
    ///
    /// <para>
    /// An empty list is refused rather than answered, for the reason a zero-sided rectangle is: "these tiles hold
    /// nothing" and "I asked about no tiles" are different facts, and only the first one is a reading of the world.
    /// </para>
    /// </summary>
    private static bool IsTilePointQuestion(JsonElement payload) =>
        HasExactProperties(payload, "tiles")
        && payload.TryGetProperty("tiles", out JsonElement tiles)
        && tiles.ValueKind == JsonValueKind.Array
        && tiles.GetArrayLength() > 0
        && tiles.EnumerateArray().All(IsTilePoint);

    private static bool IsTilePoint(JsonElement point) =>
        HasExactProperties(point, "x", "y")
        && TryReadRectangleCoordinate(point, "x", out _)
        && TryReadRectangleCoordinate(point, "y", out _);

    /// <summary>
    /// One coordinate on the wire - a rectangle corner or a named point - bounded to the same range the Host validator
    /// admits.
    ///
    /// Negative coordinates are legitimate - a map can declare an edge exit at `x = -1` - so the bound is symmetric and
    /// the map's own edges, not this, decide whether a rectangle or a point exists.
    /// </summary>
    private static bool TryReadRectangleCoordinate(JsonElement payload, string name, out int value)
    {
        value = 0;
        return payload.TryGetProperty(name, out JsonElement element)
            && element.ValueKind == JsonValueKind.Number
            && element.TryGetInt32(out value)
            && value is >= -1000 and <= 1000;
    }

    /// <summary>One side of the rectangle: at least one tile, and never so many that the product cannot be read.</summary>
    private static bool TryReadRectangleSide(JsonElement payload, string name, out int value)
    {
        value = 0;
        return payload.TryGetProperty(name, out JsonElement element)
            && element.ValueKind == JsonValueKind.Number
            && element.TryGetInt32(out value)
            && value is >= 1 and <= 1000;
    }

    /// <summary>An engine table name: a plain identifier, bounded so no caller can name a path.</summary>
    private static bool IsTableName(string? value) => value is { Length: > 0 and <= 64 }
        && value.All(static character => char.IsLetterOrDigit(character) || character is '_' or '/' or ' ');
    /// <summary>One row id: bounded and printable, because table ids are the game's own keys.</summary>
    private static bool IsTableRowKey(string? value) => value is { Length: > 0 and <= 128 }
        && value.All(static character => !char.IsControl(character));

    private static bool IsExactNavigationReadArgs(string? operation, JsonElement args) => operation switch
    {
        "inspect_world_map" => IsExactInspectWorldMapArgs(args),
        "find_destination" => IsExactFindDestinationArgs(args),
        _ => false,
    };

    private static bool IsExactInspectWorldMapArgs(JsonElement args)
    {
        if (args.ValueKind != JsonValueKind.Object)
            return false;
        if (HasExactProperties(args))
            return true;
        return (HasExactProperties(args, "nodeRef")
                && args.TryGetProperty("nodeRef", out JsonElement nodeRef)
                && nodeRef.ValueKind == JsonValueKind.String
                && IsOpaqueId(nodeRef.GetString()))
            || (HasExactProperties(args, "cursor")
                && args.TryGetProperty("cursor", out JsonElement cursor)
                && cursor.ValueKind == JsonValueKind.String
                && IsOpaqueId(cursor.GetString()));
    }

    private static bool IsExactFindDestinationArgs(JsonElement args)
    {
        if (!HasExactProperties(args, "query")
            || !args.TryGetProperty("query", out JsonElement query)
            || query.ValueKind != JsonValueKind.String)
            return false;

        string? value = query.GetString();
        return value is { Length: >= 1 and <= 128 };
    }

    public static bool TryDeserializeExecutionReceiptQuery(
        string json,
        out BridgeEnvelope<BridgeExecutionReceiptQuery>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "execution_receipt_query", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound execution query parser returned no document.");
        using (parsedDocument)
        {
            if (!HasExactProperties(payload, "requestId", "idempotencyKey")
                || !payload.TryGetProperty("requestId", out JsonElement requestId)
                || requestId.ValueKind != JsonValueKind.String
                || !IsOpaqueId(requestId.GetString())
                || !payload.TryGetProperty("idempotencyKey", out JsonElement idempotencyKey)
                || idempotencyKey.ValueKind != JsonValueKind.String
                || !IsOpaqueId(idempotencyKey.GetString()))
            {
                reasonCode = "invalid_execution_receipt_query";
                return false;
            }
            return TryDeserializeEnvelope(parsedDocument, out envelope, out reasonCode);
        }
    }

    public static bool TryDeserializeExecutionReceipt(
        string json,
        out BridgeEnvelope<BridgeReceipt>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "execution_receipt", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound receipt parser returned no document.");
        using (parsedDocument)
        {
            if (!payload.TryGetProperty("executionId", out JsonElement executionId) || executionId.ValueKind != JsonValueKind.String || !IsOpaqueId(executionId.GetString())
                || !payload.TryGetProperty("requestId", out JsonElement requestId) || requestId.ValueKind != JsonValueKind.String || !IsOpaqueId(requestId.GetString())
                || !payload.TryGetProperty("actionId", out JsonElement actionId) || actionId.ValueKind != JsonValueKind.String
                || !payload.TryGetProperty("state", out JsonElement state) || state.ValueKind != JsonValueKind.String
                || !payload.TryGetProperty("reasonCode", out JsonElement reason) || reason.ValueKind != JsonValueKind.String
                || !payload.TryGetProperty("revision", out JsonElement revision) || !revision.TryGetInt64(out _))
            {
                reasonCode = "invalid_envelope";
                return false;
            }
            return TryDeserializeEnvelope(parsedDocument, out envelope, out reasonCode);
        }
    }

    public static bool TryDeserializeWorldFact(
        string json,
        out BridgeEnvelope<BridgeWorldFact>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "world_fact", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound world fact parser returned no document.");
        using (parsedDocument)
        {
            if (!payload.TryGetProperty("eventId", out JsonElement eventId) || eventId.ValueKind != JsonValueKind.String || !IsOpaqueId(eventId.GetString())
                || !payload.TryGetProperty("sourceEventId", out JsonElement sourceEventId) || sourceEventId.ValueKind != JsonValueKind.String || !IsOpaqueId(sourceEventId.GetString())
                || !payload.TryGetProperty("kind", out JsonElement kind) || kind.ValueKind != JsonValueKind.String
                || !payload.TryGetProperty("observedTick", out JsonElement tick) || !tick.TryGetInt64(out _)
                || !payload.TryGetProperty("revision", out JsonElement revision) || !revision.TryGetInt32(out _))
            {
                reasonCode = "invalid_envelope";
                return false;
            }
            return TryDeserializeEnvelope(parsedDocument, out envelope, out reasonCode);
        }
    }

    private static bool TryReadInboundPayload(
        string json,
        string expectedType,
        out JsonDocument? document,
        out JsonElement payload,
        out string reasonCode)
    {
        document = null;
        payload = default;
        try
        {
            document = JsonDocument.Parse(json);
            JsonElement root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !HasExactProperties(root, "protocolVersion", "messageId", "correlationId", "timestampMs", "scope", "type", "payload")
                || root.GetProperty("protocolVersion").ValueKind != JsonValueKind.Number
                || !root.GetProperty("protocolVersion").TryGetInt32(out int version)
                || root.GetProperty("messageId").ValueKind != JsonValueKind.String
                || root.GetProperty("correlationId").ValueKind != JsonValueKind.String
                || root.GetProperty("timestampMs").ValueKind != JsonValueKind.Number
                || !root.GetProperty("timestampMs").TryGetInt64(out long timestampMs)
                || root.GetProperty("type").ValueKind != JsonValueKind.String
                || !TryReadScope(root.GetProperty("scope"), out BridgeScope? scope)
                || scope is null
                || !IsValidEnvelope(version, root.GetProperty("messageId").GetString(), root.GetProperty("correlationId").GetString(), timestampMs, scope, root.GetProperty("type").GetString(), expectedType))
            {
                document.Dispose();
                document = null;
                reasonCode = "invalid_envelope";
                return false;
            }
            payload = root.GetProperty("payload");
            reasonCode = "accepted";
            return true;
        }
        catch (JsonException)
        {
            document?.Dispose();
            document = null;
            reasonCode = "invalid_json";
            return false;
        }
        catch (InvalidOperationException)
        {
            document?.Dispose();
            document = null;
            reasonCode = "invalid_envelope";
            return false;
        }
    }

    private static bool IsValidEnvelope(int protocolVersion, string? messageId, string? correlationId, long timestampMs, BridgeScope? scope, string? type, string expectedType) =>
        protocolVersion == Version
        && IsOpaqueId(messageId)
        && IsOpaqueId(correlationId)
        && IsValidTimestamp(timestampMs)
        && scope is { IsValid: true }
        && type == expectedType;

    // The inbound wire contract accepts every JSON Int64 timestamp; the typed envelope can only hold that same domain.
    private static bool IsValidTimestamp(long timestampMs) => IsJavaScriptSafeInteger(timestampMs);

    private static bool TryReadScope(JsonElement value, out BridgeScope? scope)
    {
        scope = null;
        if (!HasExactProperties(value, "integrationId", "saveId", "worldId", "playerId", "companionId")
            || !value.TryGetProperty("integrationId", out JsonElement integrationId)
            || !value.TryGetProperty("saveId", out JsonElement saveId)
            || !value.TryGetProperty("worldId", out JsonElement worldId)
            || !value.TryGetProperty("playerId", out JsonElement playerId)
            || !value.TryGetProperty("companionId", out JsonElement companionId)
            || integrationId.ValueKind != JsonValueKind.String
            || saveId.ValueKind != JsonValueKind.String
            || worldId.ValueKind != JsonValueKind.String
            || playerId.ValueKind != JsonValueKind.String
            || companionId.ValueKind != JsonValueKind.String)
            return false;

        var parsed = new BridgeScope(
            integrationId.GetString()!,
            saveId.GetString()!,
            worldId.GetString()!,
            playerId.GetString()!,
            companionId.GetString()!);
        if (!parsed.IsValid) return false;
        scope = parsed;
        return true;
    }

    private static bool HasExactProperties(JsonElement value, params string[] names)
    {
        if (value.ValueKind != JsonValueKind.Object)
            return false;
        HashSet<string> expected = new(names, StringComparer.Ordinal);
        HashSet<string> actual = new(StringComparer.Ordinal);
        foreach (JsonProperty property in value.EnumerateObject())
        {
            if (!expected.Contains(property.Name) || !actual.Add(property.Name))
                return false;
        }
        return actual.SetEquals(expected);
    }

    /// <summary>
    /// The inbound <c>args</c> object's shape: every property present is one this action declares, and every name this
    /// action's wire list names is present - UNLESS the action's own catalogue row says the BODY resolves that argument at
    /// execution (<see cref="FarmhandActionArgument.ResolvedAtExecution"/>), in which case it may be absent.
    ///
    /// <para>
    /// WHY THE DECLARATION IS READ HERE RATHER THAN A SECOND LIST KEPT. The wire list
    /// (<see cref="ExecutionArgumentProperties"/>) states which NAMES an action takes; the catalogue states which of them
    /// the caller may leave out. Splitting the omission into a third list beside both would be a third spelling of a fact
    /// the row has already stated, and `cut_weeds`'s old shape is the incident that shape produces: the row declared its
    /// target resolvable at execution while this parser still demanded the key, so a clearing proxy that mints its own
    /// target could not be dispatched without a snapshot row it does not need. A row that resolves nothing keeps the
    /// exact set, and an action the catalogue does not know keeps it too.
    /// </para>
    /// </summary>
    private static bool HasExecutionArgumentShape(JsonElement args, string action, string[] declared)
    {
        if (args.ValueKind != JsonValueKind.Object) return false;
        FarmhandActionRegistration? registration = FarmhandActionCatalog.Registrations
            .FirstOrDefault(candidate => string.Equals(candidate.ActionId, action, StringComparison.Ordinal));
        FarmhandActionDescriptor? descriptor = registration?.Descriptor;
        HashSet<string> names = new(declared, StringComparer.Ordinal);
        HashSet<string> seen = new(StringComparer.Ordinal);
        foreach (JsonProperty property in args.EnumerateObject())
            if (!names.Contains(property.Name) || !seen.Add(property.Name))
                return false;
        foreach (string name in declared)
        {
            bool resolvable = descriptor is not null && descriptor.Arguments.Any(argument =>
                string.Equals(argument.Name, name, StringComparison.Ordinal) && argument.ResolvedAtExecution);
            if (!resolvable && !seen.Contains(name)) return false;
        }
        return true;
    }

    public static string[]? ExecutionArgumentProperties(string? action) => action switch
    {
            // `move_to_tile` names the tile and, when the caller wants it, the permission for the walk to cut the weeds
            // the clearing search finds on its own route. Both clearing names are on the wire list because the parser
            // reads only the names listed here; the catalogue's own `ResolvedAtExecution` rows are what make them
            // optional, so a walk that says nothing carries exactly the two coordinates it always did.
            "move_to_tile" => new[] { "x", "y", "clearPathWeeds", "maxPathClears" },
            "enter_exit" => new[] { "x", "y" },
            // till_soil names the tile AND the tool charge one native use covers. `charge` is required rather than
            // optional: `BodyProgramVerifier.ArgumentsMatch` demands exact arity, so an optional argument is not
            // expressible, and `0` is the spelling for "this tile only".
            "till_soil" => new[] { "x", "y", "charge" },
            // ride_minecart is its own action rather than a `travel` objective
            // family: every declared argument is mandatory here, and its x,y is
            // the station tile while expectedTargetId selects one advertised
            // (station, destination) ride.
            "ride_minecart" => new[] { "x", "y", "expectedTargetId" },
            // select_mine_elevator_floor has no coordinate: the whole intent is WHICH already
            // reached floor, and the native floor set is derived from live
            // MineShaft.lowestLevelReached on the game thread.
            "select_mine_elevator_floor" => new[] { "expectedTargetId" },
            "use_raft" => new[] { "slot", "x", "y" },
            // The teammate gift names the slot the item leaves from, the recipient's `otherFarmers[].playerId` as the
            // address, and the item's wire identity. All three are re-read on the game thread before the proposal is sent.
            "offer_gift_to_player" => new[] { "slot", "expectedPlayerId", "expectedQualifiedItemId" },
            "mount_transport" or "enter_mine" or "use_mine_ladder" => new[] { "x", "y", "expectedTargetId" },
            "equip_tool" => new[] { "tool" },
        "pickup_item" or "harvest_crop" => new[] { "x", "y", "expectedQualifiedItemId", "expectedTargetId" },
            "water_pet_bowl" or "water_slime_hutch_trough" or "machine_inspect" or "machine_collect_output" or "npc_relationship" or "pet_animal" or "harvest_bush" or "harvest_fruit_tree" or "shake_tree" or "take_pedestal_item" or "toggle_fence_gate" or "break_resource_clump" => new[] { "x", "y", "expectedTargetId" },
            // water_crop carries the same required `charge` as till_soil, on top of the crop's opaque target id.
            "water_crop" => new[] { "x", "y", "expectedTargetId", "charge" },
        // talk_to_npc names the villager through the NPC family's opaque target id
        // (the same one npc_relationship/interact_npc_with_item publish) plus the tile
        // it was published at, which is only the approach leg's destination: the Mod
        // re-resolves the person and measures reach against the live tile.
        "talk_to_npc" => new[] { "x", "y", "expectedTargetId" },
        "refill_watering_can" => new[] { "x", "y", "slot", "expectedTargetId" },
        // fish_here names the water tile it casts at and the opaque `waterTargets` row that binds it. It carries no slot:
        // the rod comes from the action's own `tool:fishing_rod` claim, exactly as every other declared-tool action takes
        // its tool, and the slot the actor held before the cast is restored on every exit.
        "fish_here" => new[] { "x", "y", "expectedTargetId" },
        "plant_seed" or "fertilize_tile" or "place_wood_fence" or "place_crab_pot" or "bait_crab_pot" or "machine_load" or "plant_sapling" or "interact_npc_with_item" => new[] { "x", "y", "slot", "expectedQualifiedItemId", "expectedTargetId" },
        "collect_animal_product" or "feed_animal" or "chop_tree" or "harvest_tree_moss" or "break_rock" or "clear_hoedirt" or "dig_artifact_spot" or "cut_weeds" or "cut_grass" => new[] { "x", "y", "slot", "expectedTargetId" },
        // sweep_scythe names the tile to FACE and nothing else. No `slot`: the scythe comes from the action's own
        // `tool:scythe` claim, exactly as till_soil takes its hoe. No `expectedTargetId`: the arc covers a SET of
        // occupants, so one occupant's opaque id could not describe it - the same reason till_soil mints its own
        // approach identity instead of taking one.
        "sweep_scythe" => new[] { "x", "y" },
        "clear_cask" or "dress_mannequin" or "set_sign_display" or "deposit_silo_hay" => new[] { "x", "y", "slot", "expectedTargetId" },
            "withdraw_silo_hay" => new[] { "x", "y", "expectedTargetId" },
                "toggle_animal_door" => new[] { "x", "y", "expectedTargetId" },
        // use_warp_item's native ingress reads the HELD item, so the request names the slot
        // that must hold the totem plus the totem's wire identity. pan_ore names the pan slot
        // and the live ore-pan site its own predicate resolves. claim_mail_attachment names
        // the mailbox tile and its opaque target.
        "use_warp_item" => new[] { "slot", "expectedQualifiedItemId" },
        "pan_ore" => new[] { "slot", "x", "y" },
        "claim_mail_attachment" => new[] { "x", "y", "expectedTargetId" },
        // The storage-container pair names a container and an item, never a tile and a slot: the container id
        // already binds the location and tile (`BuildContainerTargetId`), so x/y beside it would be one address
        // spelled twice, and which stack moves is the body's own decision (first carried / first stored stack of
        // that item id). See farmhandexecutioncontroller.containeractions.cs.
        "chest_store" or "chest_retrieve" => new[] { "chestId", "expectedQualifiedItemId" },
        // The building-chest pair. A building chest is reached from a tile of the building
        // EXTERIOR (Data/Buildings ActionTiles, or DefaultAction), so x,y is that tile and
        // expectedTargetId names which building's which chest. load_building_chest also needs
        // the held slot: the native Load branch reads who.ActiveObject, not the pack.
        "load_building_chest" => new[] { "x", "y", "slot", "expectedTargetId" },
        "collect_building_chest_output" => new[] { "x", "y", "expectedTargetId" },
        "use_obelisk" => new[] { "x", "y", "expectedTargetId" },
        "toggle_tool_light" => new[] { "slot", "x", "y" },
        "clear_fish_pond" => new[] { "x", "y", "expectedTargetId" },
        "build_farm_building" => new[] { "buildingType", "x", "y", "expectedTargetId" },

        // accept_daily_quest names the day's posted help-wanted quest through the opaque target id
        // the Mod publishes. There is no coordinate: the offer is native world state, not a tile.
        "accept_daily_quest" => new[] { "expectedTargetId" },
        // accept_special_order names one offered special order through the opaque target id the Mod
        // publishes. There is no coordinate: the offer is the player team's own state, not a tile.
        "accept_special_order" => new[] { "expectedTargetId" },
        // claim_museum_reward names the museum's current reward set through the opaque target id the Mod
        // publishes. There is no coordinate: the reward set is computed state, not a tile.
        "claim_museum_reward" => new[] { "expectedTargetId" },
        // redeem_prize_ticket carries NO client-supplied arguments at all: the prize track head is the
        // game's own state (`ticketPrizesClaimed`) and the subject is the actor's own ticket stack, so
        // there is no published target a caller could name - and none that could go stale.
        "redeem_prize_ticket" => Array.Empty<string>(),
        // The sewing-machine pair. Both actions are two-slot backpack transactions: the request names
        // BOTH inventory slots and the opaque pair identity discovery published. There is no coordinate:
        // the subject is the actor's own backpack, not a world tile.
        "tailor_clothing" or "dye_clothing_with_item" => new[] { "leftSlot", "rightSlot", "expectedTargetId" },
        // open_geode is a backpack transaction as well, but it names ONE slot: the geode carried to the
        // blacksmith's counter. There is no coordinate - the counter is Clint's own dialogue case
        // (GameLocation.cs:12345-12346) - and no opaque target id: the geode is named by the slot's own
        // live item, which the Mod re-reads and refuses by name when it is not a geode.
        "open_geode" => new[] { "slot", "expectedQualifiedItemId" },
        // The chest repaint: a world tile locates the chest and the palette index is the colour itself.
        // Only the 21 palette colours are writable, so no RGB value is accepted.
        "color_placed_object" => new[] { "x", "y", "expectedTargetId", "colorSelection" },
        // name_entity's subject is the actor's OWN horse and its one input is the name itself,
        // so the wire carries exactly the protocol's free-text argument.
        "name_entity" => new[] { "text" },
        "use_item" => new[] { "slot", "expectedQualifiedItemId" },
        "navigate_to_destination" => new[] { "destination" },
        "express_emote" => new[] { "emote" },
        // THE POSTURE PAIR. `sit_seat` names a seat the same way every furniture action does (`x`, `y` and the opaque id), so
        // the wire has one spelling for "this piece on this tile"; `stand_up` names nothing, because the subject is the body.
        "sit_seat" => new[] { "x", "y", "expectedTargetId" },
        "stand_up" => Array.Empty<string>(),
        "hold_up_item" => Array.Empty<string>(),
        "accompany_player" => new[] { "x", "y" },
        "send_multiplayer_chat" => new[] { "text" },
        "face_direction" => new[] { "direction" },
        // Loop-closure W0a registrations (FarmhandActionCatalog): the wire list
        // must cover every registered action, otherwise the parser rejects the
        // request with invalid_envelope before any handler sees it — a registered
        // capability that can never be invoked.
        "craft_item" or "cook_recipe" => new[] { "expectedTargetId" },
        "collect_crab_pot_output" => new[] { "x", "y", "expectedTargetId" },
        // ship_item names a bin and an item, never a slot: a walk to the bin takes tens of ticks and the pack
        // moves meanwhile, so which stack ships is the body's own decision (the first carried stack of that id).
        "ship_item" => new[] { "x", "y", "expectedQualifiedItemId", "expectedTargetId" },
        // sleep targets the actor's own bed and its readiness is native
        // state, so it carries no client-supplied arguments at all.
            "sleep" => Array.Empty<string>(),
    // respond_level_up answers the day-end `LevelUpMenu`: `choice` is the one value its own declared domain allows,
    // and the `(skill, level)` pair the caller believes the menu is about is the binding - a persistent profession
    // write must never be applicable to the wrong level-up.
    "respond_level_up" => new[] { "choice", "expectedSkill", "expectedLevel" },
    // WIA §4.2: dismiss_modal targets the currently open modal itself, so it
    // carries no client-supplied arguments either.
    "dismiss_modal" => Array.Empty<string>(),
    // ride_bus targets the ticket machine of the current location, so it carries
    // no client-supplied arguments either.
    "ride_bus" => Array.Empty<string>(),
    // shop_purchase carries an opaque shop target, the good's wire identity, and how
    // many units to buy. There is deliberately no coordinate: it buys from a shop the
    // actor already stands next to (walking is move_to_tile's job).
    "shop_purchase" => new[] { "expectedTargetId", "expectedQualifiedItemId", "quantity" },

        "place_owned_object" => new[] { "x", "y", "slot", "expectedQualifiedItemId", "expectedTargetId" },
        "use_bomb" => new[] { "x", "y", "slot", "expectedQualifiedItemId" },
        "remove_placed_item" or "break_container" => new[] { "x", "y", "slot", "expectedTargetId" },
        // The furniture pickup names the tile and the piece's own opaque id, and NO slot: which backpack slot
        // receives the piece is the game's own decision (`GameLocation.removeQueuedFurniture`,
        // GameLocation.cs:8084-8093, takes the first free one), so a caller-supplied slot would be a value
        // nothing reads.
        "move_placed_furniture" => new[] { "x", "y", "expectedTargetId" },
        // Turning a placed piece names the same tile and the same `placed_furniture` id, and nothing else: the
        // rotation it ends up with is the action's own cycle, not a caller-supplied angle. A free-form angle would
        // have to pretend to accept orientations the game does not have (`Furniture.rotate`, Furniture.cs:1153-1162,
        // advances by 1 or 2 and wraps at 4, and refuses to run at all below `rotations >= 2`).
        "rotate_furniture" => new[] { "x", "y", "expectedTargetId" },
        // The fence removal names the tile, the tool slot the swing goes through, and the fence's own object target id -
        // the same id `remove_placed_item` publishes for it, because it is the same physical thing.
        "remove_fence" => new[] { "x", "y", "slot", "expectedTargetId" },
        // The tank deposit names the tile, the pack slot holding the item, that item's own identity and the tank's
        // `placed_furniture` id: the native method reads the HELD item, so the slot is what selects the stack and the id
        // is what proves the stack is still the one the caller saw.
        "put_item_in_fish_tank" or "place_item_on_pedestal" => new[] { "x", "y", "slot", "expectedQualifiedItemId", "expectedTargetId" },
    "answer_dialogue" => new[] { "responseKey" },

        // The actor's own attachment state. dismount_transport carries NO arguments: its subject
        // is the actor's own mount and its readiness is native state, and the Host rejects an
        // extra OR missing key, so a target id "for safety" would make every request invalid.
        "equip_wearable" => new[] { "slot", "expectedQualifiedItemId", "expectedTargetId" },
        "unequip_wearable" => new[] { "slot", "expectedTargetId" },
        "dismount_transport" => Array.Empty<string>(),
        // advance_day targets the actor's own bed and its readiness is native
        // state, so it carries no client-supplied arguments at all.
        _ => null,
    };
}
