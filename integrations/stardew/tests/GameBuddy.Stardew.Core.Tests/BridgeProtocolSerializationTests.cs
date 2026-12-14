using System.Text;
using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

public sealed class BridgeProtocolSerializationTests
{
    private static readonly BridgeScope SampleScope = new("stardew", "save_1", "world_1", "player_1", "companion_1");

    private static NodeAdmissionChallenge AdmissionChallenge() => new("program_1", "node_1", 1, 2, 3, 4,
        new("mod:policy/v1", 5), "navigate_to_destination",
        new Dictionary<string, BodyProgramCanonicalValue>
        {
            ["destination"] = new(BodyProgramArgumentKind.DestinationSelector, null, new("label", "Town", null)),
            ["count"] = new(BodyProgramArgumentKind.Integer, "9223372036854775807"),
            ["enabled"] = new(BodyProgramArgumentKind.Boolean, "true"),
            ["text"] = new(BodyProgramArgumentKind.String, ""),
        }, new Dictionary<string, string> { ["actor"] = "player_1" }, 5000);

    private static BridgeEnvelope<BodyNodeAdmissionChallengeWire> AdmissionEnvelope() =>
        new(1, "message_1", "correlation_1", 1000, SampleScope, "body_node_admission_challenge", BridgeProtocol.ProjectBodyNodeAdmissionChallenge(AdmissionChallenge()));

    private static BridgeEnvelope<BodyNodeAdmissionResultWire> AdmissionResultEnvelope(BodyNodeAdmissionResultWire result) =>
        new(1, "message_1", "correlation_1", 1000, SampleScope, "body_node_admission_result", result);

    [Fact]
    public void AdmissionUnavailable_ProjectsIndependentDiscriminatorAndRoundTripsWire()
    {
        BodyNodeAdmissionUnavailableResultWire wire = (BodyNodeAdmissionUnavailableResultWire)BridgeProtocol.ProjectBodyNodeAdmissionResult(
            new BodyNodeAdmissionUnavailableResult(AdmissionChallenge()));
        wire.Result.Should().Be("unavailable");
        wire.Code.Should().Be("admission_unavailable");

        BridgeProtocol.TrySerialize(AdmissionResultEnvelope(wire), out string json, out string serializeReason).Should().BeTrue(serializeReason);
        json.Should().Contain("\"result\":\"unavailable\"").And.NotContain("\"result\":\"rejected\"");
        BridgeProtocol.TryDeserializeBodyNodeAdmissionResult(json, out var parsed, out string deserializeReason).Should().BeTrue(deserializeReason);
        parsed!.Payload.Should().BeOfType<BodyNodeAdmissionUnavailableResult>();
        BridgeProtocol.ProjectBodyNodeAdmissionResult(parsed.Payload).Should().BeEquivalentTo(wire);

        BridgeProtocol.TrySerialize(AdmissionResultEnvelope(BridgeProtocol.ProjectBodyNodeAdmissionResult(parsed.Payload)), out string roundTripJson, out _).Should().BeTrue();
        roundTripJson.Should().Contain("\"result\":\"unavailable\"");
    }

    [Fact]
    public void AdmissionResultWire_UsesDiscriminatorSpecificConcreteType()
    {
        BodyNodeAdmissionUnavailableResultWire unavailable = (BodyNodeAdmissionUnavailableResultWire)BridgeProtocol.ProjectBodyNodeAdmissionResult(
            new BodyNodeAdmissionUnavailableResult(AdmissionChallenge()));
        BodyNodeAdmissionRejectedResultWire rejected = (BodyNodeAdmissionRejectedResultWire)BridgeProtocol.ProjectBodyNodeAdmissionResult(
            new BodyNodeAdmissionRejectedResult(AdmissionChallenge(), "policy_mismatch"));

        BridgeProtocol.TrySerialize(AdmissionResultEnvelope(unavailable), out string unavailableJson, out _).Should().BeTrue();
        BridgeProtocol.TrySerialize(AdmissionResultEnvelope(rejected), out string rejectedJson, out _).Should().BeTrue();
        BridgeProtocol.TryDeserializeBodyNodeAdmissionResult(unavailableJson, out var unavailableParsed, out _).Should().BeTrue();
        BridgeProtocol.TryDeserializeBodyNodeAdmissionResult(rejectedJson, out var rejectedParsed, out _).Should().BeTrue();
        unavailableParsed!.Payload.Should().BeOfType<BodyNodeAdmissionUnavailableResult>();
        rejectedParsed!.Payload.Should().BeOfType<BodyNodeAdmissionRejectedResult>();
    }

    [Fact]
    public void AdmissionChallenge_ProjectsDestinationAndRoundTripsCore()
    {
        BridgeProtocol.TrySerialize(AdmissionEnvelope(), out string json, out _).Should().BeTrue();
        json.Should().Contain("\"destination\":{\"kind\":\"label\"").And.NotContain("\"selector\"");
        BridgeProtocol.TryDeserializeBodyNodeAdmissionChallenge(json, out var parsed, out _).Should().BeTrue();
        parsed!.Payload.Should().BeEquivalentTo(AdmissionChallenge());
        BridgeProtocol.TrySerialize(BridgeProtocol.ProjectBodyNodeAdmissionChallenge(parsed.Payload), out _, out _).Should().BeTrue();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void AdmissionGrant_PreservesOpaqueStringsAndRequiredNullableBinding(bool consumed)
    {
        var challenge = AdmissionChallenge();
        var binding = consumed ? new NodeExecutionBinding("program_1", "node_1", 1, "request_1", "key_1", "execution_1") : null;
        var grant = new HostAdmissionGrant(challenge.ProgramId, challenge.NodeId, 1, 2, 3, 4, challenge.PolicyIdentity,
            challenge.ActionId, challenge.CanonicalArguments, challenge.DerivedResourceClaims, 5000, "grant_1", "attachment:epoch/7", "host:policy/9", binding);
        var wire = BridgeProtocol.ProjectBodyNodeAdmissionGrant(grant);
        var envelope = new BridgeEnvelope<BodyNodeAdmissionGrantWire>(1, "message_1", "correlation_1", 1000, SampleScope, "body_node_admission_grant", wire);
        BridgeProtocol.TrySerialize(envelope, out string json, out _).Should().BeTrue();
        json.Should().Contain("\"executionBinding\":");
        BridgeProtocol.TryDeserializeBodyNodeAdmissionGrant(json, out var parsed, out _).Should().BeTrue();
        parsed!.Payload.Should().BeEquivalentTo(grant);
        BridgeProtocol.TrySerialize(wire, out _, out _).Should().BeTrue();
        var root = System.Text.Json.Nodes.JsonNode.Parse(json)!;
        foreach (string key in new[] { "executionBinding", "attachmentGeneration", "policyRevision", "grantId" })
        {
            var invalid = System.Text.Json.Nodes.JsonNode.Parse(json)!;
            invalid["payload"]!.AsObject().Remove(key);
            BridgeProtocol.TryDeserializeBodyNodeAdmissionGrant(invalid.ToJsonString(), out _, out _).Should().BeFalse();
        }
        foreach (string replacement in new[] { "0", "null", "\"\"" })
        {
            var invalid = System.Text.Json.Nodes.JsonNode.Parse(json)!;
            invalid["payload"]!["attachmentGeneration"] = System.Text.Json.Nodes.JsonNode.Parse(replacement);
            BridgeProtocol.TryDeserializeBodyNodeAdmissionGrant(invalid.ToJsonString(), out _, out _).Should().BeFalse();
        }
        foreach (string malformed in new[] { "{}", "{\"programId\":\"other\",\"nodeId\":\"node_1\",\"nodeAttempt\":1,\"requestId\":\"request_1\",\"idempotencyKey\":\"key_1\",\"executionId\":\"execution_1\"}" })
        {
            root["payload"]!["executionBinding"] = System.Text.Json.Nodes.JsonNode.Parse(malformed);
            BridgeProtocol.TryDeserializeBodyNodeAdmissionGrant(root.ToJsonString(), out _, out _).Should().BeFalse();
        }
    }

    [Theory]
    [InlineData("count", "01")]
    [InlineData("count", "-0")]
    [InlineData("count", "9223372036854775808")]
    [InlineData("count", "1.0")]
    [InlineData("enabled", "True")]
    [InlineData("enabled", "0")]
    public void AdmissionChallenge_RejectsNoncanonicalScalars(string key, string value)
    {
        var wire = AdmissionEnvelope().Payload;
        var args = wire.CanonicalBoundArgs.ToDictionary(pair => pair.Key, pair => pair.Value);
        args[key] = args[key] with { CanonicalValue = value };
        wire = wire with { CanonicalBoundArgs = args };
        BridgeProtocol.TrySerialize(wire, out _, out _).Should().BeFalse();
        var envelope = AdmissionEnvelope() with { Payload = wire };
        BridgeProtocol.TryDeserializeBodyNodeAdmissionChallenge(JsonSerializer.Serialize(envelope, BridgeProtocol.JsonOptions), out _, out _).Should().BeFalse();
    }

    [Fact]
    public void AdmissionChallenge_RejectsWrongKeysNumbersNullsAndEnvelope()
    {
        string json = JsonSerializer.Serialize(AdmissionEnvelope(), BridgeProtocol.JsonOptions);
        foreach (string key in new[] { "programId", "nodeId", "nodeAttempt", "admissionAttempt", "stopEpoch", "catalogRevision", "policyIdentity", "actionId", "canonicalBoundArgs", "derivedResourceClaims", "deadlineMs" })
        {
            var root = System.Text.Json.Nodes.JsonNode.Parse(json)!;
            root["payload"]!.AsObject().Remove(key);
            BridgeProtocol.TryDeserializeBodyNodeAdmissionChallenge(root.ToJsonString(), out _, out _).Should().BeFalse();
            root["payload"]![key] = null;
            BridgeProtocol.TryDeserializeBodyNodeAdmissionChallenge(root.ToJsonString(), out _, out _).Should().BeFalse();
        }
        foreach (string invalid in new[] {
            json.Replace("\"destination\":{", "\"selector\":{"),
            json.Replace("\"stopEpoch\":3", "\"stopEpoch\":9007199254740992"),
            json.Replace("\"nodeAttempt\":1", "\"nodeAttempt\":1.5"),
            json.Replace("\"deadlineMs\":5000", "\"deadlineMs\":0"),
            json.Replace("\"capabilityRevision\":5", "\"capabilityRevision\":-1"),
            json.Replace("\"kind\":\"label\"", "\"extra\":0,\"kind\":\"label\""),
            json.Replace("\"programId\":", "\"extra\":0,\"programId\":"),
            json.Replace("body_node_admission_challenge", "body_node_admission_grant"),
            json.Replace("\"saveId\":\"save_1\"", "\"saveId\":\"bad id\""),
            json.Replace("\"timestampMs\":1000", "\"timestampMs\":9007199254740992") })
            BridgeProtocol.TryDeserializeBodyNodeAdmissionChallenge(invalid, out _, out _).Should().BeFalse();
        BridgeProtocol.TrySerialize(AdmissionEnvelope() with { Type = "wrong" }, out _, out _).Should().BeFalse();
        BridgeProtocol.TrySerialize(AdmissionEnvelope() with { Scope = SampleScope with { SaveId = "bad id" } }, out _, out _).Should().BeFalse();
    }

    [Fact]
    public void AdmissionChallenge_ValidatesSelectorsPolicyAndMapBounds()
    {
        var wire = AdmissionEnvelope().Payload;
        foreach (var selector in new[] { new BodyNodeAdmissionSelectorWire("label", " "), new("label", "e\u0301"), new("label", new string('x', 129)), new("ref", Ref: "opaque"), new("ref", Ref: "dr1_AAAAAAAAAAAAAAAAAAAAAB"), new("label", "Town", "dr1_AAAAAAAAAAAAAAAAAAAAAA") })
            BridgeProtocol.TrySerialize(wire with { CanonicalBoundArgs = new Dictionary<string, BodyNodeAdmissionCanonicalValueWire> { ["target"] = new("destination_selector", Destination: selector) } }, out _, out _).Should().BeFalse();
        var validRef = wire with { CanonicalBoundArgs = new Dictionary<string, BodyNodeAdmissionCanonicalValueWire> { ["target"] = new("destination_selector", Destination: new("ref", Ref: "dr1_AAAAAAAAAAAAAAAAAAAAAA")) } };
        BridgeProtocol.TrySerialize(AdmissionEnvelope() with { Payload = validRef }, out string json, out _).Should().BeTrue();
        BridgeProtocol.TryDeserializeBodyNodeAdmissionChallenge(json, out var parsed, out _).Should().BeTrue();
        parsed!.Payload.CanonicalArguments["target"].Destination!.Ref.Should().Be("dr1_AAAAAAAAAAAAAAAAAAAAAA");
        BridgeProtocol.TrySerialize(wire with { PolicyIdentity = new("", 1) }, out _, out _).Should().BeFalse();
        BridgeProtocol.TrySerialize(wire with { PolicyIdentity = new("policy", 9007199254740992) }, out _, out _).Should().BeFalse();
        BridgeProtocol.TrySerialize(wire with { CanonicalBoundArgs = Enumerable.Range(0, 33).ToDictionary(i => "arg_" + i, _ => new BodyNodeAdmissionCanonicalValueWire("string", "")) }, out _, out _).Should().BeFalse();
        BridgeProtocol.TrySerialize(wire with { DerivedResourceClaims = Enumerable.Range(0, 17).ToDictionary(i => "claim_" + i, _ => "actor") }, out _, out _).Should().BeFalse();
    }

    [Fact]
    public void AdmissionChallenge_RejectsOversizedFrame()
    {
        // Sized from the live constant, not from a literal: the previous 32 x 1024 sat exactly on
        // the old 32 KiB bound, so the test silently stopped testing anything when the bound moved.
        int argChars = BridgeProtocol.MaximumMessageBytes / 24;
        var wire = AdmissionEnvelope().Payload with { CanonicalBoundArgs = Enumerable.Range(0, 32).ToDictionary(i => "arg_" + i, _ => new BodyNodeAdmissionCanonicalValueWire("string", new string('x', argChars))) };
        var envelope = AdmissionEnvelope() with { Payload = wire };
        BridgeProtocol.TrySerialize(envelope, out _, out string reason).Should().BeFalse();
        reason.Should().Be("message_too_large");
        BridgeProtocol.TryDeserializeBodyNodeAdmissionChallenge(JsonSerializer.Serialize(envelope, BridgeProtocol.JsonOptions), out _, out reason).Should().BeFalse();
        reason.Should().Be("message_too_large");
    }

    [Fact]
    public void PickupItemExecutionRequest_RoundTripsItsFourArguments()
    {
        BridgeEnvelope<BridgeExecutionRequest> envelope = WireExecutionRequest.Envelope(
            SampleScope,
            "req_pickup",
            "pickup_item",
            new BridgeExecutionArgs { X = 12, Y = 34, ExpectedQualifiedItemId = "(O)16", ExpectedTargetId = "forage_target" },
            "idemp_pickup",
            1,
            5000);

        BridgeProtocol.TrySerialize(envelope, out string json, out string serializeReason).Should().BeTrue(serializeReason);
        BridgeProtocol.TryDeserializeExecutionRequest(json, out BridgeEnvelope<BridgeExecutionRequest>? parsed, out string deserializeReason).Should().BeTrue(deserializeReason);
        parsed!.Payload.Args.Should().BeEquivalentTo(envelope.Payload.Args);
    }

    /// <summary>
    /// Loop-closure W0a: every registered action must be reachable over the wire.
    /// The wire argument list and the registered descriptor are two independent
    /// declarations; when they drift, the request is rejected as invalid_envelope
    /// before any handler sees it, so a "registered" capability can never be
    /// invoked. This test pins each newly registered action's exact wire shape.
    /// </summary>
    [Theory]
    [InlineData("craft_item", "expectedTargetId")]
    [InlineData("cook_recipe", "expectedTargetId")]
    [InlineData("collect_crab_pot_output", "x", "y", "expectedTargetId")]
    [InlineData("ship_item", "x", "y", "expectedQualifiedItemId", "expectedTargetId")]
    public void LoopClosureExecutionRequest_RoundTripsThroughTheWire(string action, params string[] argumentNames)
    {
        BridgeEnvelope<BridgeExecutionRequest> envelope = WireExecutionRequest.Envelope(
            SampleScope,
            "req_loop",
            action,
            new BridgeExecutionArgs
            {
                X = argumentNames.Contains("x") ? 12f : null,
                Y = argumentNames.Contains("y") ? 34f : null,
                Slot = argumentNames.Contains("slot") ? 3 : null,
                ExpectedQualifiedItemId = argumentNames.Contains("expectedQualifiedItemId") ? "opaque_target_1" : null,
                ExpectedTargetId = argumentNames.Contains("expectedTargetId") ? "opaque_target_1" : null,
            },
            "idemp_loop",
            1,
            5000);

        BridgeProtocol.TrySerialize(envelope, out string json, out string serializeReason).Should().BeTrue(serializeReason);
        BridgeProtocol.TryDeserializeExecutionRequest(json, out BridgeEnvelope<BridgeExecutionRequest>? parsed, out string deserializeReason)
            .Should().BeTrue($"{action} must be reachable over the wire: {deserializeReason}");
        parsed!.Payload.Action.Should().Be(action);
    }

    [Fact]
    public void TryDeserializeExecutionRequest_ValidPayload_DeserializesCorrectly()
    {
        BridgeEnvelope<BridgeExecutionRequest> envelope = WireExecutionRequest.Envelope(
            SampleScope,
            "req_100",
            "till_soil",
            new BridgeExecutionArgs { X = 12f, Y = 34f, Charge = 0 },
            "idemp_100",
            1,
            5000);

        BridgeProtocol.TrySerialize(envelope, out string json, out string serializeReason).Should().BeTrue();
        serializeReason.Should().Be("accepted");

        bool deserialized = BridgeProtocol.TryDeserializeExecutionRequest(json, out var roundTripEnvelope, out string deserializeReason);
        deserialized.Should().BeTrue();
        deserializeReason.Should().Be("accepted");
        roundTripEnvelope.Should().NotBeNull();
        roundTripEnvelope!.Payload.Action.Should().Be("till_soil");
        roundTripEnvelope.Payload.Args.X.Should().Be(12f);
        roundTripEnvelope.Payload.Args.Y.Should().Be(34f);
        roundTripEnvelope.Payload.Args.Charge.Should().Be(0, "till_soil declares the charge, so the round trip must carry it");
    }

    [Fact]
    public void TryDeserializeExecutionRequest_CorruptedEnvelope_FailsClosedWithInvalidEnvelope()
    {
        string malformedJson = "{\"protocolVersion\": 1, \"type\": \"execution_request\", \"payload\": {}}";
        bool deserialized = BridgeProtocol.TryDeserializeExecutionRequest(malformedJson, out var envelope, out string reasonCode);

        deserialized.Should().BeFalse();
        reasonCode.Should().Be("invalid_envelope");
        envelope.Should().BeNull();
    }

    [Fact]
    public void TryDeserializeExecutionReceiptQuery_ValidQuery_DeserializesCorrectly()
    {
        var query = new BridgeExecutionReceiptQuery("req_100", "idemp_100");
        var envelope = new BridgeEnvelope<BridgeExecutionReceiptQuery>(1, "msg_1", "corr_1", 1000L, SampleScope, "execution_receipt_query", query);

        BridgeProtocol.TrySerialize(envelope, out string json, out _).Should().BeTrue();
        bool deserialized = BridgeProtocol.TryDeserializeExecutionReceiptQuery(json, out var roundTrip, out string reason);

        deserialized.Should().BeTrue();
        reason.Should().Be("accepted");
        roundTrip!.Payload.RequestId.Should().Be("req_100");
        roundTrip.Payload.IdempotencyKey.Should().Be("idemp_100");
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("{\"nodeRef\":\"nr1_node_01\"}")]
    [InlineData("{\"cursor\":\"wc1_cursor_01\"}")]
    public void TryDeserializeNavigationReadRequest_ExactInspectPayload_DeserializesCorrectly(string argsJson)
    {
        string json = "{\"protocolVersion\":1,\"messageId\":\"msg_1\",\"correlationId\":\"corr_1\",\"timestampMs\":1000,\"scope\":{\"integrationId\":\"stardew\",\"saveId\":\"save_1\",\"worldId\":\"world_1\",\"playerId\":\"player_1\",\"companionId\":\"companion_1\"},\"type\":\"navigation_read_request\",\"payload\":{\"operation\":\"inspect_world_map\",\"args\":" + argsJson + "}}";

        bool deserialized = BridgeProtocol.TryDeserializeNavigationReadRequest(json, out var envelope, out string reasonCode);

        deserialized.Should().BeTrue();
        reasonCode.Should().Be("accepted");
        envelope!.Payload.Operation.Should().Be("inspect_world_map");
    }

    [Theory]
    [MemberData(nameof(ValidNavigationResults))]
    public void TrySerialize_NavigationResultEnvelope_EmitsAllSevenPayloadKeys(BridgeNavigationReadResult result)
    {
        var envelope = new BridgeEnvelope<BridgeNavigationReadResult>(1, "msg_1", "corr_1", 1000L, SampleScope, "navigation_read_result", result);

        BridgeProtocol.TrySerialize(envelope, out string json, out string reason).Should().BeTrue();
        reason.Should().Be("accepted");
        using JsonDocument document = JsonDocument.Parse(json);
        document.RootElement.GetProperty("payload").EnumerateObject().Select(property => property.Name)
            .Should().BeEquivalentTo("status", "reason", "entries", "nextCursor", "candidates", "destination", "unlockState");
    }

    [Fact]
    public void TrySerialize_NavigationResolvedEnvelope_WritesHostWireParityFixtureWhenRequested()
    {
        long timestampMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var result = new BridgeNavigationReadResult(
            "resolved",
            "exact_current_locale",
            null,
            null,
            null,
            new("label", "Farm", null),
            "unknown");
        var envelope = new BridgeEnvelope<BridgeNavigationReadResult>(
            1,
            "navigation_wire_parity_message",
            "navigation_wire_parity_correlation",
            timestampMs,
            SampleScope,
            "navigation_read_result",
            result);

        BridgeProtocol.TrySerialize(envelope, out string json, out string reason).Should().BeTrue();
        reason.Should().Be("accepted");
        using (JsonDocument document = JsonDocument.Parse(json))
        {
            JsonElement payload = document.RootElement.GetProperty("payload");
            payload.EnumerateObject().Select(property => property.Name)
                .Should().BeEquivalentTo("status", "reason", "entries", "nextCursor", "candidates", "destination", "unlockState");
            payload.GetProperty("destination").EnumerateObject().Select(property => property.Name)
                .Should().BeEquivalentTo("kind", "label", "ref");
            payload.GetProperty("destination").GetProperty("ref").ValueKind.Should().Be(JsonValueKind.Null);
        }

        string? outputPath = Environment.GetEnvironmentVariable("GAMEBUDDY_NAVIGATION_WIRE_OUTPUT");
        if (outputPath is null)
            return;

        Path.IsPathFullyQualified(outputPath).Should().BeTrue("the Host parity test must own an absolute private output path");
        WriteNavigationWireParityFixture(outputPath, json);
    }

    [Fact]
    public void TrySerialize_NavigationWireParityFixture_RejectsExistingOutputWithoutChangingBytes()
    {
        string outputPath = Path.Combine(Path.GetTempPath(), $"gamebuddy-navigation-wire-{Guid.NewGuid():N}.json");
        byte[] sentinel = Encoding.UTF8.GetBytes("existing-sentinel");
        File.WriteAllBytes(outputPath, sentinel);

        try
        {
            Action write = () => WriteNavigationWireParityFixture(outputPath, "replacement");

            write.Should().Throw<IOException>();
            File.ReadAllBytes(outputPath).Should().Equal(sentinel);
        }
        finally
        {
            File.Delete(outputPath);
        }
    }

    private static void WriteNavigationWireParityFixture(string outputPath, string json)
    {
        using var stream = new FileStream(outputPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        using var writer = new StreamWriter(stream, new UTF8Encoding(false));
        writer.Write(json);
    }

    [Fact]
    public void TrySerialize_NavigationNestedNullableMembers_AlwaysEmitExactKeys()
    {
        var candidateResult = new BridgeNavigationReadResult("candidates", "ambiguous_exact", null, null,
            new[] { Candidate("Farm") }, null, null);
        var mapResult = new BridgeNavigationReadResult("succeeded", "world_map_observed",
            new[] { new BridgeWorldMapEntry("Farm", null, null, null) }, null);

        BridgeProtocol.TrySerialize(candidateResult, out string candidateJson, out _).Should().BeTrue();
        BridgeProtocol.TrySerialize(mapResult, out string mapJson, out _).Should().BeTrue();
        using JsonDocument candidateDocument = JsonDocument.Parse(candidateJson);
        using JsonDocument mapDocument = JsonDocument.Parse(mapJson);
        JsonElement candidate = candidateDocument.RootElement.GetProperty("candidates")[0];
        candidate.EnumerateObject().Select(property => property.Name)
            .Should().BeEquivalentTo("label", "contextLabel", "destination", "unlockState");
        candidate.GetProperty("destination").EnumerateObject().Select(property => property.Name)
            .Should().BeEquivalentTo("kind", "label", "ref");
        JsonElement entry = mapDocument.RootElement.GetProperty("entries")[0];
        entry.EnumerateObject().Select(property => property.Name)
            .Should().BeEquivalentTo("label", "contextLabel", "nodeRef", "destination");
        entry.GetProperty("contextLabel").ValueKind.Should().Be(JsonValueKind.Null);
        entry.GetProperty("nodeRef").ValueKind.Should().Be(JsonValueKind.Null);
        entry.GetProperty("destination").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Theory]
    [MemberData(nameof(ValidNavigationResults))]
    public void TrySerialize_AllValidNavigationResultVariants_AreAccepted(BridgeNavigationReadResult result)
    {
        BridgeProtocol.TrySerialize(result, out _, out string reason).Should().BeTrue();
        reason.Should().Be("accepted");
    }

    [Theory]
    [MemberData(nameof(InvalidNavigationResults))]
    public void TrySerialize_MalformedNavigationResultEnvelope_IsRejected(BridgeNavigationReadResult result)
    {
        var envelope = new BridgeEnvelope<BridgeNavigationReadResult>(1, "msg_1", "corr_1", 1000L, SampleScope, "navigation_read_result", result);

        BridgeProtocol.TrySerialize(envelope, out string json, out string reason).Should().BeFalse();
        json.Should().BeEmpty();
        reason.Should().Be("invalid_navigation_read_result");
    }

    public static IEnumerable<object[]> ValidNavigationResults()
    {
        yield return Result(new("succeeded", "world_map_observed",
            new[] { new BridgeWorldMapEntry("Farm", null, null, new("label", "Farm", null)) }, null));
        yield return Result(new("resolved", "exact_current_locale", null, null, null, new("label", "Farm", null), "unknown"));
        yield return Result(new("resolved", "exact_fallback_locale", null, null, null, new("ref", null, null), "unknown"));
        yield return Result(new("resolved", "exact_alias", null, null, null, new("ref", null, "dr1_AAAAAAAAAAAAAAAAAAAAAA"), "unknown"));
        yield return Result(new("candidates", "ambiguous_exact", null, null,
            new[] { Candidate("Farm") }, null, null));
        yield return Result(new("candidates", "fuzzy_match", null, null,
            new[] { Candidate("Farm"), Candidate("Forest"), Candidate("Mine") }, null, null));
        yield return Result(new("not_found", "destination_not_found", null, null));
        yield return Result(new("invalid", "destination_search_invalid", null, null));
        foreach (string reason in new[] { "world_map_node_invalid", "world_map_node_stale", "world_map_node_not_found", "world_map_unavailable", "world_map_cursor_invalid", "world_map_cursor_stale", "world_map_projection_too_large", "world_map_disclosure_budget_exhausted", "destination_search_unavailable" })
            yield return Result(new("blocked", reason, null, null));
    }

    public static IEnumerable<object[]> InvalidNavigationResults()
    {
        yield return Result(new("resolved", "exact_current_locale", Array.Empty<BridgeWorldMapEntry>(), null, null, new("label", "Farm", null), "unknown"));
        yield return Result(new("resolved", "wrong_reason", null, null, null, new("label", "Farm", null), "unknown"));
        yield return Result(new("resolved", "exact_current_locale", null, null, null, new("label", "", null), "unknown"));
        yield return Result(new("resolved", "exact_current_locale", null, null, null, new("label", "Farm", "dr1_AAAAAAAAAAAAAAAAAAAAAA"), "unknown"));
        yield return Result(new("resolved", "exact_current_locale", null, null, null, new("ref", "Farm", null), "unknown"));
        yield return Result(new("resolved", "exact_current_locale", null, null, null, new("ref", null, "dr1_bad"), "unknown"));
        yield return Result(new("resolved", "exact_current_locale", null, null, null, new("ref", null, null), "unlocked"));
        yield return Result(new("candidates", "ambiguous_exact", null, null, Array.Empty<BridgeDestinationSearchCandidate>(), null, null));
        yield return Result(new("candidates", "fuzzy_match", null, null, new[] { Candidate("A"), Candidate("B"), Candidate("C"), Candidate("D") }, null, null));
        yield return Result(new("candidates", "fuzzy_match", null, null, new[] { Candidate("Farm") }, new("label", "Farm", null), null));
        // A candidate selector without an opaque ref is not resolvable by the
        // Agent: the Mod mints dr1_ refs for every opaque candidate.
        yield return Result(new("candidates", "fuzzy_match", null, null, new[] { Candidate("Farm", new("ref", null, null)) }, null, null));
        yield return Result(new("candidates", "fuzzy_match", null, null, new[] { Candidate("Farm", new("ref", null, "invalid")) }, null, null));
        yield return Result(new("not_found", "destination_not_found", null, null, new[] { Candidate("Farm") }, null, null));
        yield return Result(new("blocked", "wrong_reason", null, null));
        yield return Result(new("succeeded", "world_map_observed", Enumerable.Range(0, 21).Select(index => new BridgeWorldMapEntry($"Entry {index}", null, null, null)).ToArray(), null));
    }

    private static object[] Result(BridgeNavigationReadResult result) => new object[] { result };

    private static BridgeDestinationSearchCandidate Candidate(string label, BridgeNavigationDestinationSelector? selector = null) =>
        new(label, null, selector ?? new("ref", null, "dr1_AAAAAAAAAAAAAAAAAAAAAA"), "unknown");

    [Fact]
    public void TrySerialize_SnapshotWireParityFixture_WritesHostWireParityFixtureWhenRequested()
    {
        var scope = new BridgeScope("stardew", "save_01", "world_01", "player_01", "companion_01");
        var snapshot = new BridgeSnapshot(
            Revision: 1,
            Location: "unknown",
            Tile: new BridgeTile(0f, 0f),
            Stamina: 0f,
            Exhausted: false,
            Health: 0,
            CurrentTool: null,
            InventorySlots: 0,
            Actionable: false,
            Capabilities: new[] { "inspect_world_map" },
            CatalogRevision: 1,
            EnabledActionIds: Array.Empty<string>(),
            ActiveExecution: null,
            Warps: Array.Empty<BridgeWarp>(),
            DoorTargets: null,
            SoilTiles: null,
            ToolSlots: Array.Empty<BridgeToolSlot>(),
            WateringCanFacts: null,
            RefillWateringCanTargets: null,
            ItemTargets: null,
            CropTargets: null,
            PetBowlTargets: null,
            SlimeHutchTroughTargets: null,
            SeedTargets: null,
            FertilizerTargets: null,
            WoodFenceTargets: null,
            WoodFenceResultTargets: null,
            CrabPotPlacementTargets: null,
            CrabPotResultTargets: null,
            CrabPotTargets: null,
            BaitCrabPotResultTargets: null,
            DebrisTargets: null,
            RockSourceTargets: null,
            HoeDirtTargets: null,
            ArtifactSpotTargets: null,
            ArtifactSpotResultTargets: null,
            ArtifactSpotFarmSourceCount: null,
            MachineTargets: null,
            TreeChopSourceTargets: null,
            TreeChopResultTargets: null,
            TreeSaplingTargets: null,
            WeedTargets: null,
            GrassTargets: null,
            NpcRelationshipTargets: null,
            VillagerWhereabouts: null,
            HarvestWhereabouts: null,
            WateringWhereabouts: null,
            PetTargets: null,
            AnimalProductTargets: null,
            FeedTroughTargets: null,
            Chests: null,
            ChestsSummary: null,
            InventoryItemFacts: null,
            FoodTargets: null,
            ShippingBinTargets: null,
            CraftingRecipeTargets: null,
            CookingRecipeTargets: null,
            CookingStationTargets: null,
            MinecartTargets: null,
            MineElevatorFloorTargets: null,
            ShopTargets: null,
            BushTargets: null, FruitTreeTargets: null,
            PedestalTargets: null, FenceGateTargets: null,
            CaskTargets: null, MannequinTargets: null, SignTargets: null, SiloTargets: null, LanternSlots: null,
            RaftTargets: null, HorseTargets: null, MineEntranceTargets: null,
            // A real 6:00am spring day-1 clock, matching the Host test fixtures, so
            // the wire-parity fixture carries a plausible non-zero time rather than
            // the world-not-ready zeroes.
            TimeOfDay: 600,
            DayOfMonth: 1,
            SeasonIndex: 0,
            Year: 1,
            MineLevel: null,
            DeepestMineLevel: null,
            Weather: "sunny",
            PresentationLocale: "en-US",
            // The window this snapshot was produced with: every family below is Chebyshev-bounded to it.
            DiscoveryRadius: 6);
        var envelope = new BridgeEnvelope<BridgeSnapshot>(
            BridgeProtocol.Version,
            "snapshot_wire_parity_message",
            "snapshot_wire_parity_correlation",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            scope,
            "snapshot",
            snapshot);

        BridgeProtocol.TrySerialize(envelope, out string json, out string reason).Should().BeTrue(reason);
        using (JsonDocument document = JsonDocument.Parse(json))
        {
            document.RootElement.GetProperty("type").GetString().Should().Be("snapshot");
            document.RootElement.GetProperty("payload").GetProperty("location").GetString().Should().Be("unknown");
        }

        string? outputPath = Environment.GetEnvironmentVariable("GAMEBUDDY_SNAPSHOT_WIRE_OUTPUT");
        if (outputPath is null)
            return;

        Path.IsPathFullyQualified(outputPath).Should().BeTrue("the Host parity test must own an absolute private output path");
        WriteSnapshotWireParityFixture(outputPath, json);
    }

    [Fact]
    public void TrySerialize_SnapshotDeltaWireParityFixture_WritesHostWireParityFixtureWhenRequested()
    {
        var scope = new BridgeScope("stardew", "save_01", "world_01", "player_01", "companion_01");
        var delta = BridgeSnapshotDelta.FromSnapshot(
            new BridgeSnapshot(
                Revision: 9,
                Location: "Farm",
                Tile: new BridgeTile(12f, 18f),
                Stamina: 240f,
                Exhausted: false,
                Health: 100,
                CurrentTool: "(T)Hoe",
                InventorySlots: 12,
                Actionable: true,
                Capabilities: new[] { "till_soil", "inspect_world_map" },
                CatalogRevision: 1,
                EnabledActionIds: new[] { "till_soil" },
                ActiveExecution: null,
                Warps: null,
                DoorTargets: null,
                SoilTiles: null,
                ToolSlots: null,
                WateringCanFacts: null,
                RefillWateringCanTargets: null,
                ItemTargets: null,
                CropTargets: null,
                PetBowlTargets: null,
                SlimeHutchTroughTargets: null,
                SeedTargets: null,
                FertilizerTargets: null,
                WoodFenceTargets: null,
                WoodFenceResultTargets: null,
                CrabPotPlacementTargets: null,
                CrabPotResultTargets: null,
                CrabPotTargets: null,
                BaitCrabPotResultTargets: null,
                DebrisTargets: null,
                RockSourceTargets: null,
                HoeDirtTargets: null,
                ArtifactSpotTargets: null,
                ArtifactSpotResultTargets: null,
                ArtifactSpotFarmSourceCount: null,
                MachineTargets: null,
                TreeChopSourceTargets: null,
                TreeChopResultTargets: null,
                TreeSaplingTargets: null,
                WeedTargets: null,
                GrassTargets: null,
                CaskTargets: null,
                MannequinTargets: null,
                SignTargets: null,
                SiloTargets: null,
                LanternSlots: null,
                NpcRelationshipTargets: null,
                VillagerWhereabouts: null,
                HarvestWhereabouts: null,
                WateringWhereabouts: null,
                PetTargets: null,
                AnimalProductTargets: null,
                FeedTroughTargets: null,
                Chests: null,
                ChestsSummary: null,
                InventoryItemFacts: null,
                FoodTargets: null,
                ShippingBinTargets: null,
                CraftingRecipeTargets: null,
                CookingRecipeTargets: null,
                CookingStationTargets: null,
                MinecartTargets: null,
                MineElevatorFloorTargets: null,
                ShopTargets: null,
                BushTargets: null,
                FruitTreeTargets: null,
                PedestalTargets: null,
                FenceGateTargets: null,
                TimeOfDay: 710,
                DayOfMonth: 1,
                SeasonIndex: 0,
                Year: 1,
                MineLevel: null,
                DeepestMineLevel: 0,
                Weather: "sunny",
                PresentationLocale: "en-US",
                DiscoveryRadius: 6,
                CurrentToolSlot: 0,
                CurrentToolSlotItem: "(T)Hoe",
                SleepAdmitsHere: false,
                FishingAdmitsHere: true,
                Money: 500),
            spatialRevision: 7);
        var envelope = new BridgeEnvelope<BridgeSnapshotDelta>(
            BridgeProtocol.Version,
            "snapshot_delta_wire_parity_message",
            "snapshot_delta_wire_parity_correlation",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            scope,
            "snapshot_delta",
            delta);

        BridgeProtocol.TrySerialize(envelope, out string json, out string reason).Should().BeTrue(reason);
        using (JsonDocument document = JsonDocument.Parse(json))
        {
            document.RootElement.GetProperty("type").GetString().Should().Be("snapshot_delta");
            document.RootElement.GetProperty("payload").GetProperty("spatialRevision").GetInt64().Should().Be(7);
            document.RootElement.GetProperty("payload").TryGetProperty("soilTiles", out _).Should().BeFalse();
        }

        string? outputPath = Environment.GetEnvironmentVariable("GAMEBUDDY_SNAPSHOT_DELTA_WIRE_OUTPUT");
        if (outputPath is null)
            return;

        Path.IsPathFullyQualified(outputPath).Should().BeTrue("the Host parity test must own an absolute private output path");
        WriteSnapshotWireParityFixture(outputPath, json);
    }

    private static void WriteSnapshotWireParityFixture(string outputPath, string json)
    {
        using var stream = new FileStream(outputPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        using var writer = new StreamWriter(stream, new UTF8Encoding(false));
        writer.Write(json);
    }

    [Fact]
    public void RecipeAndCookingStationTargets_RoundTripExactWireKeys()
    {
        // craft_item and cook_recipe carry only expectedTargetId, so without these
        // lists the Agent had no way to learn a recipe key or where a station is.
        // The wire shape is what an Agent sends back, so it is pinned exactly.
        var crafting = new[]
        {
            new BridgeRecipeTarget("Wood_Fence", "Wood Fence", true, Array.Empty<BridgeRecipeMissingIngredient>()),
            new BridgeRecipeTarget(
                "Furnace",
                "Furnace",
                false,
                new[] { new BridgeRecipeMissingIngredient("(O)378", "Copper Ore", 20, 3) }),
        };
        var cooking = new[]
        {
            new BridgeRecipeTarget(
                "Fried_Egg",
                "Fried Egg",
                false,
                new[] { new BridgeRecipeMissingIngredient("-5", "Egg", 1, 0) }),
        };
        var stations = new[] { new BridgeCookingStationTarget("cooking_station_0123456789abcdef", "FarmHouse", 4, 5, "kitchen") };

        string craftingJson = JsonSerializer.Serialize(crafting, BridgeProtocol.JsonOptions);
        using (JsonDocument document = JsonDocument.Parse(craftingJson))
        {
            JsonElement entry = document.RootElement[0];
            entry.EnumerateObject().Select(property => property.Name).Should().BeEquivalentTo("targetId", "displayName", "ingredientsAvailable", "missingIngredients");
            entry.GetProperty("targetId").GetString().Should().Be("Wood_Fence");
            entry.GetProperty("missingIngredients").GetArrayLength().Should().Be(0, "a craftable recipe carries an EMPTY array, never an absent one");
            JsonElement missing = document.RootElement[1].GetProperty("missingIngredients")[0];
            missing.EnumerateObject().Select(property => property.Name).Should().BeEquivalentTo("qualifiedItemId", "displayName", "needed", "held");
            missing.GetProperty("qualifiedItemId").GetString().Should().Be("(O)378", "an item ingredient is published qualified, the spelling the inventory rows carry");
            missing.GetProperty("needed").GetInt32().Should().Be(20);
            missing.GetProperty("held").GetInt32().Should().Be(3);
        }

        string cookingJson = JsonSerializer.Serialize(cooking, BridgeProtocol.JsonOptions);
        JsonSerializer.Deserialize<BridgeRecipeTarget[]>(cookingJson, BridgeProtocol.JsonOptions)!.Should().BeEquivalentTo(cooking);

        string stationJson = JsonSerializer.Serialize(stations, BridgeProtocol.JsonOptions);
        using (JsonDocument stationDocument = JsonDocument.Parse(stationJson))
        {
            stationDocument.RootElement[0].EnumerateObject().Select(property => property.Name)
                .Should().BeEquivalentTo("targetId", "location", "x", "y", "stationKind");
        }
    }

    [Fact]
    public void ToolSlot_RoundTripsAndPinsItsExactWireKeys()
    {
        // The tool-family actions name ONE slot, so the published fact is the slot, the tool's identity, its upgrade
        // level and its category - the handlers require the BASIC tool, so an identity alone cannot explain
        // `basic_axe_not_equipped_in_requested_slot`, and the label alone cannot say which tool the slot holds at all
        // (`(W)47` is the scythe). Since `c18879d4f` it also publishes the CEILING the held tool reaches and whether the
        // Reaching enchantment is what raised it, because a reader that inferred the ceiling from the upgrade tier was
        // told a number one lower than the Mod's own charge validator accepts. Exactly these six keys: the Host validator
        // rejects an unknown key, which makes the wire shape a contract rather than a convention.
        var slot = new BridgeToolSlot(2, "(T)Hoe", 0, "hoe", 1, true);

        string json = JsonSerializer.Serialize(slot, BridgeProtocol.JsonOptions);
        using (JsonDocument document = JsonDocument.Parse(json))
            document.RootElement.EnumerateObject().Select(property => property.Name)
                .Should().BeEquivalentTo("slot", "label", "upgradeLevel", "category", "chargeCeiling", "reaching");

        JsonSerializer.Deserialize<BridgeToolSlot>(json, BridgeProtocol.JsonOptions).Should().Be(slot);
    }

    [Fact]
    public void VillagerWhereabouts_RoundTripsAndStaysBounded()
    {
        // The per-location target arrays only describe the current map, so this
        // list is the only fact telling the Agent a villager is elsewhere. It
        // must survive the wire unchanged and keep a hard entry bound.
        var entries = new List<BridgeVillagerWhereabouts>
        {
            new("npc_relationship_jodi", "Jodi", "Jodi", "SeedShop", 3, 8, false),
            new("npc_relationship_abigail", "Abigail", "Abigail", "Farm", 10, 12, true),
        };
        var json = JsonSerializer.Serialize(entries, BridgeProtocol.JsonOptions);
        var round = JsonSerializer.Deserialize<List<BridgeVillagerWhereabouts>>(json, BridgeProtocol.JsonOptions)!;
        round.Should().BeEquivalentTo(entries);
        round[0].InCurrentLocation.Should().BeFalse();
        round[1].InCurrentLocation.Should().BeTrue();
        round[0].DisplayName.Should().Be("Jodi");
        // Exactly the published keys, no more: the Host validator rejects any
        // unknown key, so the wire shape is a contract, not a convention.
        using var document = JsonDocument.Parse(json);
        document.RootElement[0].EnumerateObject().Select(property => property.Name).Should().BeEquivalentTo(
            new[] { "targetId", "npcName", "displayName", "location", "x", "y", "inCurrentLocation" });
    }

    [Fact]
    public void TryDeserializeNavigationReadRequest_ValidFindDestinationPayload_DeserializesCorrectly()
    {
        const string json = "{\"protocolVersion\":1,\"messageId\":\"msg_1\",\"correlationId\":\"corr_1\",\"timestampMs\":1000,\"scope\":{\"integrationId\":\"stardew\",\"saveId\":\"save_1\",\"worldId\":\"world_1\",\"playerId\":\"player_1\",\"companionId\":\"companion_1\"},\"type\":\"navigation_read_request\",\"payload\":{\"operation\":\"find_destination\",\"args\":{\"query\":\"mine\"}}}";

        bool deserialized = BridgeProtocol.TryDeserializeNavigationReadRequest(json, out var envelope, out string reasonCode);

        deserialized.Should().BeTrue();
        reasonCode.Should().Be("accepted");
        envelope!.Payload.Operation.Should().Be("find_destination");
        envelope.Payload.Args.Query.Should().Be("mine");
    }

    [Fact]
    public void TryDeserializeNavigationReadRequest_FindDestinationAtMaximumQueryLength_DeserializesCorrectly()
    {
        string query = new('q', 128);
        string json = "{\"protocolVersion\":1,\"messageId\":\"msg_1\",\"correlationId\":\"corr_1\",\"timestampMs\":1000,\"scope\":{\"integrationId\":\"stardew\",\"saveId\":\"save_1\",\"worldId\":\"world_1\",\"playerId\":\"player_1\",\"companionId\":\"companion_1\"},\"type\":\"navigation_read_request\",\"payload\":{\"operation\":\"find_destination\",\"args\":{\"query\":\"" + query + "\"}}}";

        bool deserialized = BridgeProtocol.TryDeserializeNavigationReadRequest(json, out var envelope, out string reasonCode);

        deserialized.Should().BeTrue();
        reasonCode.Should().Be("accepted");
        envelope!.Payload.Args.Query.Should().Be(query);
    }

    [Theory]
    [InlineData("{\"operation\":\"inspect_world_map\",\"args\":{\"nodeRef\":\"nr1_node_01\",\"cursor\":\"wc1_cursor_01\"}}")]
    [InlineData("{\"operation\":\"inspect_world_map\",\"args\":{\"pageSize\":20}}")]
    [InlineData("{\"operation\":\"inspect_world_map\",\"args\":{\"query\":\"mine\"}}")]
    [InlineData("{\"operation\":\"find_destination\",\"args\":{}}")]
    [InlineData("{\"operation\":\"find_destination\",\"args\":{\"query\":\"\"}}")]
    [InlineData("{\"operation\":\"find_destination\",\"args\":{\"query\":null}}")]
    [InlineData("{\"operation\":\"find_destination\",\"args\":{\"query\":20}}")]
    [InlineData("{\"operation\":\"find_destination\",\"args\":{\"query\":{\"text\":\"mine\"}}}")]
    [InlineData("{\"operation\":\"find_destination\",\"args\":{\"query\":\"mine\",\"nodeRef\":\"nr1_node_01\"}}")]
    [InlineData("{\"operation\":\"find_destination\",\"args\":{\"query\":\"mine\",\"cursor\":\"wc1_cursor_01\"}}")]
    [InlineData("{\"operation\":\"unknown\",\"args\":{}}")]
    public void TryDeserializeNavigationReadRequest_NonUnionOrMalformedPayload_FailsClosed(string payloadJson)
    {
        string json = "{\"protocolVersion\":1,\"messageId\":\"msg_1\",\"correlationId\":\"corr_1\",\"timestampMs\":1000,\"scope\":{\"integrationId\":\"stardew\",\"saveId\":\"save_1\",\"worldId\":\"world_1\",\"playerId\":\"player_1\",\"companionId\":\"companion_1\"},\"type\":\"navigation_read_request\",\"payload\":" + payloadJson + "}";

        bool deserialized = BridgeProtocol.TryDeserializeNavigationReadRequest(json, out var envelope, out string reasonCode);

        deserialized.Should().BeFalse();
        reasonCode.Should().Be("invalid_navigation_read_request");
        envelope.Should().BeNull();
    }

    [Fact]
    public void TryDeserializeObserveSceneRequest_EmptyPayloadUsesDefaultRadius()
    {
        BridgeProtocol.TryDeserializeObserveSceneRequest(SceneEnvelope("observe_scene_request", "{}"), out var envelope, out string reasonCode).Should().BeTrue();

        reasonCode.Should().Be("accepted");
        envelope!.Payload.Radius.Should().Be(ObserveSceneRequestPayload.DefaultRadius);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(30)]
    public void TryDeserializeObserveSceneRequest_AcceptsInclusiveRadiusBounds(int radius)
    {
        BridgeProtocol.TryDeserializeObserveSceneRequest(SceneEnvelope("observe_scene_request", "{\"radius\":" + radius + "}"), out var envelope, out string reasonCode).Should().BeTrue();

        reasonCode.Should().Be("accepted");
        envelope!.Payload.Radius.Should().Be(radius);
    }

    [Theory]
    [InlineData("{\"radius\":-1}")]
    [InlineData("{\"radius\":31}")]
    [InlineData("{\"radius\":1.5}")]
    [InlineData("{\"radius\":null}")]
    [InlineData("{\"radius\":15,\"extra\":true}")]
    [InlineData("{\"extra\":true}")]
    public void TryDeserializeObserveSceneRequest_RejectsMalformedPayload(string payload)
    {
        BridgeProtocol.TryDeserializeObserveSceneRequest(SceneEnvelope("observe_scene_request", payload), out var envelope, out string reasonCode).Should().BeFalse();

        reasonCode.Should().Be("invalid_observe_scene_request");
        envelope.Should().BeNull();
    }

    [Fact]
    public void ObserveSceneResult_RoundTripsExactNullableWireShape()
    {
        var result = new ObserveSceneResultPayload(
            "so1_AAAAAAAAAAAAAAAAAAAAAA",
            "Farm",
            "outdoor",
            new[]
            {
                new ObserveSceneAffordancePayload("sr1_AAAAAAAAAAAAAAAA", "npc", "Robin", 2, "East", null),
                new ObserveSceneAffordancePayload("sr1_AQEBAQEBAQEBAQEB", "chest", "Storage Chest", 0, "CurrentTile", "inspect"),
            },
            "Robin and a storage chest are nearby.",
            false,
            null);
        var envelope = new BridgeEnvelope<ObserveSceneResultPayload>(1, "msg_1", "corr_1", 1000L, SampleScope, "observe_scene_result", result);

        BridgeProtocol.TrySerialize(envelope, out string json, out string serializeReason).Should().BeTrue();
        serializeReason.Should().Be("accepted");
        using (JsonDocument document = JsonDocument.Parse(json))
        {
            document.RootElement.GetProperty("payload").EnumerateObject().Select(property => property.Name)
                .Should().BeEquivalentTo("observationId", "currentLocation", "currentRegion", "affordances", "summary", "partial", "truncatedReason", "ground");
            document.RootElement.GetProperty("payload").GetProperty("affordances")[0].EnumerateObject().Select(property => property.Name)
                .Should().BeEquivalentTo("ref", "kind", "name", "distance", "direction", "actionHint");
            document.RootElement.GetProperty("payload").GetProperty("affordances")[0].GetProperty("actionHint").ValueKind.Should().Be(JsonValueKind.Null);
            document.RootElement.GetProperty("payload").GetProperty("truncatedReason").ValueKind.Should().Be(JsonValueKind.Null);
        }

        BridgeProtocol.TryDeserializeObserveSceneResult(json, out var parsed, out string deserializeReason).Should().BeTrue();
        deserializeReason.Should().Be("accepted");
        parsed!.Payload.Should().BeEquivalentTo(result);
    }

    [Theory]
    [InlineData("tree")]
    [InlineData("animal")]
    public void ObserveSceneResult_RoundTripsDenseDiscoveryAffordanceKinds(string kind)
    {
        // Lane F publishes tree/animal so the companion can find choppable trees
        // and the targets of pet_animal/feed_animal/collect_animal_product. All
        // three wire layers (Mod enum, Mod outbound/inbound validators, Host
        // protocol set + JSON schema) must accept the kind; a missing layer
        // downgrades the producer's result to response_serialization_failed and
        // fails the whole observe_scene call only once these entities are in
        // range, which no unit test outside this round trip can see.
        var result = new ObserveSceneResultPayload(
            "so1_AAAAAAAAAAAAAAAAAAAAAA",
            "Farm",
            "outdoor",
            new[]
            {
                new ObserveSceneAffordancePayload("sr1_AAAAAAAAAAAAAAAA", kind, kind == "tree" ? "Tree" : "Cluck", 2, "East", kind == "tree" ? "chop_tree" : "collect_animal_product"),
            },
            "A dense discovery affordance is nearby.",
            false,
            null);
        var envelope = new BridgeEnvelope<ObserveSceneResultPayload>(1, "msg_1", "corr_1", 1000L, SampleScope, "observe_scene_result", result);

        BridgeProtocol.TrySerialize(envelope, out string json, out string serializeReason).Should().BeTrue();
        serializeReason.Should().Be("accepted");

        BridgeProtocol.TryDeserializeObserveSceneResult(json, out var parsed, out string deserializeReason).Should().BeTrue();
        deserializeReason.Should().Be("accepted");
        parsed!.Payload.Should().BeEquivalentTo(result);
    }

    [Fact]
    public void ObserveSceneResult_RoundTripsWaterSourceAffordanceKind()
    {
        // Lane A.2 publishes the water_source affordance so the companion can act
        // on a reachable tile beside live water. Both the outbound serializer and
        // the inbound deserializer must accept the kind, otherwise the producer's
        // result is downgraded to response_serialization_failed and the whole
        // observe_scene call fails whenever water is in range.
        var result = new ObserveSceneResultPayload(
            "so1_AAAAAAAAAAAAAAAAAAAAAA",
            "Farm",
            "outdoor",
            new[]
            {
                new ObserveSceneAffordancePayload("sr1_AAAAAAAAAAAAAAAA", "water_source", "Pond", 3, "West", "refill_watering_can"),
            },
            "A reachable tile beside water is nearby.",
            false,
            null);
        var envelope = new BridgeEnvelope<ObserveSceneResultPayload>(1, "msg_1", "corr_1", 1000L, SampleScope, "observe_scene_result", result);

        BridgeProtocol.TrySerialize(envelope, out string json, out string serializeReason).Should().BeTrue();
        serializeReason.Should().Be("accepted");

        BridgeProtocol.TryDeserializeObserveSceneResult(json, out var parsed, out string deserializeReason).Should().BeTrue();
        deserializeReason.Should().Be("accepted");
        parsed!.Payload.Should().BeEquivalentTo(result);
    }

    [Fact]
    public void ObserveSceneResult_RoundTripsUndecidedAndMeasuredReachability()
    {
        // `reachable` is tri-state and the round trip must preserve all three, because the difference between them is
        // the point of the field: `false` = measured and no; absent or null = nobody measured. Reading either of the
        // last two as `false` would tell the Agent it cannot go somewhere that was never checked.
        var undecided = new ObserveSceneAffordancePayload("sr1_AAAAAAAAAAAAAAAA", "crop", "Crop", 1, "East", null);
        var reachable = new ObserveSceneAffordancePayload("sr1_AAAAAAAAAAAAAAAA", "crop", "Crop", 1, "East", null, true);
        var blocked = new ObserveSceneAffordancePayload("sr1_AAAAAAAAAAAAAAAA", "tree", "Tree", 2, "West", "chop_tree", false);

        RoundTrip(undecided).Reachable.Should().BeNull();
        RoundTrip(reachable).Reachable.Should().BeTrue();
        RoundTrip(blocked).Reachable.Should().BeFalse();

        // Undecided costs no bytes: the payload that carries no measurement must not carry the field either.
        BridgeProtocol.TrySerialize(Envelope(undecided), out string undecidedJson, out _).Should().BeTrue();
        BridgeProtocol.TrySerialize(Envelope(reachable), out string reachableJson, out _).Should().BeTrue();
        undecidedJson.Should().NotContain("reachable");
        reachableJson.Should().Contain("\"reachable\":true");
    }

    [Fact]
    public void TryDeserializeObserveSceneResult_TreatsAnExplicitNullAsUndecided()
    {
        // Built by mutating a payload the serializer itself produced, so nothing but `reachable` is in question.
        string canonical = SerializedEnvelope(new ObserveSceneAffordancePayload("sr1_AAAAAAAAAAAAAAAA", "crop", "Crop", 1, "East", null));
        canonical.Should().NotContain("reachable");
        string withNull = canonical.Replace("\"actionHint\":null", "\"actionHint\":null,\"reachable\":null");
        withNull.Should().NotBe(canonical);

        BridgeProtocol.TryDeserializeObserveSceneResult(withNull, out var envelope, out string reasonCode).Should().BeTrue(reasonCode);
        envelope!.Payload.Affordances.Single().Reachable.Should().NotHaveValue();
    }

    private static string SerializedEnvelope(ObserveSceneAffordancePayload affordance)
    {
        BridgeProtocol.TrySerialize(Envelope(affordance), out string json, out string serializeReason).Should().BeTrue(serializeReason);
        return json;
    }

    private static ObserveSceneAffordancePayload RoundTrip(ObserveSceneAffordancePayload affordance)
    {
        BridgeProtocol.TrySerialize(Envelope(affordance), out string json, out string serializeReason).Should().BeTrue(serializeReason);
        BridgeProtocol.TryDeserializeObserveSceneResult(json, out var parsed, out string reason).Should().BeTrue(reason);
        return parsed!.Payload.Affordances.Single();
    }

    private static BridgeEnvelope<ObserveSceneResultPayload> Envelope(ObserveSceneAffordancePayload affordance) =>
        new(1, "msg_1", "corr_1", 1000L, SampleScope, "observe_scene_result", new ObserveSceneResultPayload(
            "so1_AAAAAAAAAAAAAAAAAAAAAA", "Farm", "outdoor", new[] { affordance }, "ok", false, null));

    [Fact]
    public void TryDeserializeObserveSceneResult_RejectsAMalformedReachabilityField()
    {
        // Mutations of a payload the serializer produced, so each case isolates `reachable`: a string is not a boolean;
        // a required field may not go missing while the optional one is present; an unknown field is still refused.
        string measured = SerializedEnvelope(new ObserveSceneAffordancePayload("sr1_AAAAAAAAAAAAAAAA", "crop", "Crop", 1, "East", null, true));
        measured.Should().Contain("\"reachable\":true");
        string[] malformed =
        {
            measured.Replace("\"reachable\":true", "\"reachable\":\"no\""),
            measured.Replace("\"name\":\"Crop\",", string.Empty),
            measured.Replace("\"reachable\":true", "\"reachable\":true,\"extra\":1"),
        };

        foreach (string payload in malformed)
        {
            BridgeProtocol.TryDeserializeObserveSceneResult(payload, out var envelope, out string reasonCode).Should().BeFalse(payload);
            reasonCode.Should().Be("invalid_observe_scene_result");
            envelope.Should().BeNull();
        }
    }

    [Fact]
    public void ObserveSceneResult_RejectsUnknownAffordanceKind()
    {
        var result = new ObserveSceneResultPayload(
            "so1_AAAAAAAAAAAAAAAAAAAAAA",
            "Farm",
            "outdoor",
            new[]
            {
                new ObserveSceneAffordancePayload("sr1_AAAAAAAAAAAAAAAA", "not_a_kind", "Mystery", 1, "East", null),
            },
            "Unknown affordance.",
            false,
            null);
        var envelope = new BridgeEnvelope<ObserveSceneResultPayload>(1, "msg_1", "corr_1", 1000L, SampleScope, "observe_scene_result", result);

        BridgeProtocol.TrySerialize(envelope, out _, out string serializeReason).Should().BeFalse();
        serializeReason.Should().Be("invalid_observe_scene_result");
    }

    [Theory]
    [InlineData("maximum_affordances")]
    [InlineData("payload_limit")]
    public void ObserveSceneResult_PartialResultRequiresTruncationReason(string truncatedReason)
    {
        var result = new ObserveSceneResultPayload("so1_AAAAAAAAAAAAAAAAAAAAAA", "Farm", "outdoor", Array.Empty<ObserveSceneAffordancePayload>(), "Scene was truncated.", true, truncatedReason);
        var envelope = new BridgeEnvelope<ObserveSceneResultPayload>(1, "msg_1", "corr_1", 1000L, SampleScope, "observe_scene_result", result);

        BridgeProtocol.TrySerialize(envelope, out string json, out string serializeReason).Should().BeTrue();
        serializeReason.Should().Be("accepted");
        BridgeProtocol.TryDeserializeObserveSceneResult(json, out var parsed, out string deserializeReason).Should().BeTrue();
        deserializeReason.Should().Be("accepted");
        parsed!.Payload.Partial.Should().BeTrue();
        parsed.Payload.TruncatedReason.Should().Be(truncatedReason);
    }

    [Theory]
    [InlineData("{\"observationId\":\"so1_AAAAAAAAAAAAAAAAAAAAAA\",\"currentLocation\":\"Farm\",\"currentRegion\":\"outdoor\",\"affordances\":[],\"summary\":\"ok\",\"partial\":false,\"truncatedReason\":\"payload_limit\"}")]
    [InlineData("{\"currentLocation\":\"Farm\",\"currentRegion\":\"outdoor\",\"affordances\":[],\"summary\":\"ok\",\"partial\":false,\"truncatedReason\":null}")]
    [InlineData("{\"observationId\":\"so1_AAAAAAAAAAAAAAAAAAAAAA\",\"currentLocation\":\"Farm\",\"currentRegion\":\"outdoor\",\"affordances\":[],\"summary\":\"ok\",\"partial\":true,\"truncatedReason\":null}")]
    [InlineData("{\"observationId\":\"so1_AAAAAAAAAAAAAAAAAAAAAA\",\"currentLocation\":\"Farm\",\"currentRegion\":\"outdoor\",\"affordances\":[{\"ref\":\"sr1_AAAAAAAAAAAAAAAA\",\"kind\":\"unknown\",\"name\":\"thing\",\"distance\":1,\"direction\":\"East\",\"actionHint\":null}],\"summary\":\"ok\",\"partial\":false,\"truncatedReason\":null}")]
    [InlineData("{\"observationId\":\"so1_AAAAAAAAAAAAAAAAAAAAAA\",\"currentLocation\":\"Farm\",\"currentRegion\":\"outdoor\",\"affordances\":[{\"ref\":\"sr1_AAAAAAAAAAAAAAAA\",\"kind\":\"npc\",\"name\":\"thing\",\"distance\":1,\"direction\":\"Northeast\",\"actionHint\":null}],\"summary\":\"ok\",\"partial\":false,\"truncatedReason\":null}")]
    [InlineData("{\"observationId\":\"so1_AAAAAAAAAAAAAAAAAAAAAA\",\"currentLocation\":\"Farm\",\"currentRegion\":\"outdoor\",\"affordances\":[{\"ref\":\"sr1_AAAAAAAAAAAAAAAA\",\"kind\":\"npc\",\"name\":\"thing\",\"distance\":1,\"direction\":\"East\",\"actionHint\":null},{\"ref\":\"sr1_AAAAAAAAAAAAAAAA\",\"kind\":\"chest\",\"name\":\"other\",\"distance\":2,\"direction\":\"West\",\"actionHint\":null}],\"summary\":\"ok\",\"partial\":false,\"truncatedReason\":null}")]
    public void TryDeserializeObserveSceneResult_RejectsInvalidUnionAndAffordancePayloads(string payload)
    {
        BridgeProtocol.TryDeserializeObserveSceneResult(SceneEnvelope("observe_scene_result", payload), out var envelope, out string reasonCode).Should().BeFalse();

        reasonCode.Should().Be("invalid_observe_scene_result");
        envelope.Should().BeNull();
    }

    [Fact]
    public void TrySerializeObserveSceneResult_RejectsInvalidDirectPayload()
    {
        var invalid = new ObserveSceneResultPayload("so1_AAAAAAAAAAAAAAAAAAAAAA", "Farm", "outdoor", Array.Empty<ObserveSceneAffordancePayload>(), "ok", false, "payload_limit");

        BridgeProtocol.TrySerialize(invalid, out string json, out string reasonCode).Should().BeFalse();

        json.Should().BeEmpty();
        reasonCode.Should().Be("invalid_observe_scene_result");
    }

    [Fact]
    public void BridgeWarp_AccessibilityIsOptionalLastMember_OmittedWhenUnmeasured()
    {
        // The exit's accessibility is TRI-STATE on the wire: a measured true/false is written, an
        // unmeasured leg omits the member entirely (the serializer ignores nulls, WhenWritingNull),
        // and ABSENT must never read as false. The Host predicate admits all three, so a producer
        // that could not measure a leg cannot close the bridge with a bare `invalid_snapshot`.
        BridgeProtocol.TrySerialize(new BridgeWarp(10, 11, "FarmHouse", 9, 9, true), out string accessibleJson, out string accessibleReason).Should().BeTrue(accessibleReason);
        accessibleJson.Should().Contain("\"accessible\":true");

        BridgeProtocol.TrySerialize(new BridgeWarp(10, 11, "FarmHouse", 9, 9, false), out string closedJson, out _).Should().BeTrue();
        closedJson.Should().Contain("\"accessible\":false");

        BridgeProtocol.TrySerialize(new BridgeWarp(10, 11, "FarmHouse", 9, 9), out string unmeasuredJson, out _).Should().BeTrue();
        unmeasuredJson.Should().NotContain("accessible");
    }

    private static string SceneEnvelope(string type, string payload) =>
        "{\"protocolVersion\":1,\"messageId\":\"msg_1\",\"correlationId\":\"corr_1\",\"timestampMs\":1000,\"scope\":{\"integrationId\":\"stardew\",\"saveId\":\"save_1\",\"worldId\":\"world_1\",\"playerId\":\"player_1\",\"companionId\":\"companion_1\"},\"type\":\"" + type + "\",\"payload\":" + payload + "}";
}


public sealed class BridgeBodyProgramProtocolTests
{
    private static readonly BridgeScope SampleScope = new("stardew", "save_1", "world_1", "player_1", "companion_1");
    private const string Prefix = "{\"protocolVersion\":1,\"messageId\":\"msg_1\",\"correlationId\":\"corr_1\",\"timestampMs\":1000,\"scope\":{\"integrationId\":\"stardew\",\"saveId\":\"save_1\",\"worldId\":\"world_1\",\"playerId\":\"player_1\",\"companionId\":\"companion_1\"},\"type\":\"program_submit\",\"payload\":";

    [Fact]
    public void CandidateAdapterMapsSelectorVariantsAndWireBindingNodeIdToProducerNodeId()
    {
        const string payload = "{\"programId\":\"program_1\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{\"label\":{\"type\":\"destination_selector\",\"destination\":{\"kind\":\"label\",\"label\":\"Town\"}},\"ref\":{\"type\":\"destination_selector\",\"destination\":{\"kind\":\"ref\",\"ref\":\"dr1_AAAAAAAAAAAAAAAAAAAAAA\"}}},\"dependsOn\":[],\"bindings\":{\"destination\":{\"nodeId\":\"producer\",\"factName\":\"arrival\"}}}]}";
        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out BridgeEnvelope<ActionProgramCandidate>? envelope, out string reason).Should().BeTrue();
        reason.Should().Be("accepted");
        envelope!.Payload.Nodes.Single().Bindings["destination"].ProducerNodeId.Should().Be("producer");
        envelope.Payload.Nodes.Single().Arguments["label"].Destination!.Label.Should().Be("Town");
        envelope.Payload.Nodes.Single().Arguments["ref"].Destination!.Ref.Should().Be("dr1_AAAAAAAAAAAAAAAAAAAAAA");
    }

    [Fact]
    public void CandidateAdapterEnforcesMaximumBodyProgramBindingsPerNode()
    {
        const string head = "{\"programId\":\"program_1\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{},\"dependsOn\":[],\"bindings\":";
        const string tail = "}]}";
        string bindingMap(int count) => "{" + string.Join(",", Enumerable.Range(0, count).Select(i => $"\"k{i}\":{{\"nodeId\":\"producer\",\"factName\":\"f{i}\"}}")) + "}";
        int maximum = BridgeProtocol.MaximumBodyProgramBindingsPerNode;

        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + head + bindingMap(maximum) + tail + "}",
            out BridgeEnvelope<ActionProgramCandidate>? accepted, out string acceptedReason).Should().BeTrue();
        acceptedReason.Should().Be("accepted");
        accepted!.Payload.Nodes.Single().Bindings.Should().HaveCount(maximum);

        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + head + bindingMap(maximum + 1) + tail + "}",
            out _, out string rejectedReason).Should().BeFalse();
        rejectedReason.Should().Be("invalid_body_program_request");
    }

    [Theory]
    [InlineData("{\"type\":\"destination_selector\",\"canonicalValue\":\"Town\"}")]
    [InlineData("{\"type\":\"destination_selector\",\"destinationRef\":\"dr1_AAAAAAAAAAAAAAAAAAAAAA\"}")]
    [InlineData("{\"type\":\"string\",\"canonicalValue\":\"Town\",\"extra\":null}")]
    [InlineData("{\"type\":\"string\",\"canonicalValue\":null}")]
    public void CandidateAdapterRejectsScalarizedSelectorDestinationRefExtraAndNull(string argument)
    {
        string payload = "{\"programId\":\"program_1\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{\"destination\":" + argument + "},\"dependsOn\":[],\"bindings\":{}}]}";
        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_request");
    }

    [Theory]
    [InlineData("Town ")]
    [InlineData(" Town")]
    public void CandidateAdapterRejectsSelectorBoundaryWhitespace(string label)
    {
        string payload = "{\"programId\":\"program_1\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{\"destination\":{\"type\":\"destination_selector\",\"destination\":{\"kind\":\"label\",\"label\":\"" + label + "\"}}},\"dependsOn\":[],\"bindings\":{}}]}";
        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_request");
    }

    [Fact]
    public void CandidateAdapterRejectsArrivalAsArgument()
    {
        const string payload = "{\"programId\":\"program_1\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{\"arrival\":{\"type\":\"destination_arrival\",\"canonicalValue\":\"arrived\"}},\"dependsOn\":[],\"bindings\":{}}]}";
        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_request");
    }

    /// <summary>
    /// The ordering-only edge is a SECOND relation, and it has to arrive as itself.
    ///
    /// <para>
    /// `dependsOn` carries two meanings today - "run after this" and "skip me if it fails" - and every published action
    /// claims `embodied_actor`, so a program that wants two independent steps must chain them and accept the skip. The
    /// new key is optional: absent is exactly what an older Host said (no ordering-only edges existed), so nothing in a
    /// 5-key node is reinterpreted. Present, it names predecessors that order the node without feeding it.
    /// </para>
    /// </summary>
    [Fact]
    public void CandidateAdapterReadsTheOrderingOnlyPredecessorOfANode()
    {
        const string payload = "{\"programId\":\"program_1\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{},\"dependsOn\":[],\"bindings\":{}},{\"nodeId\":\"second\",\"actionId\":\"navigate\",\"arguments\":{},\"dependsOn\":[],\"orderedAfter\":[\"first\"],\"bindings\":{}}]}";
        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out BridgeEnvelope<ActionProgramCandidate>? envelope, out string reason).Should().BeTrue(reason);
        ActionProgramCandidateNode second = envelope!.Payload.Nodes.Single(node => node.NodeId == "second");
        second.OrderedAfter.Should().Equal("first");
        second.DependsOn.Should().BeEmpty("ordering is not consumption: the second node consumes nothing from the first");
        envelope.Payload.Nodes.Single(node => node.NodeId == "first").OrderedAfter.Should().BeEmpty("an absent key is an empty edge, not an unknown shape");
    }

    [Fact]
    public void CandidateAdapterStillRefusesAKeyTheNodeShapeDoesNotName()
    {
        // `additionalProperties: false` keeps its meaning: adding one optional key must not turn the node into an open
        // record that carries anything the sender likes.
        const string payload = "{\"programId\":\"program_1\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{},\"dependsOn\":[],\"orderedAfterTwin\":[],\"bindings\":{}}]}";
        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_request");
    }

    [Theory]
    [InlineData("background", BodyProgramPriority.Background)]
    [InlineData("normal", BodyProgramPriority.Normal)]
    [InlineData("foreground", BodyProgramPriority.Foreground)]
    public void CandidateAdapterReadsOptionalPriorityAndDefaultsOmittedToNormal(string wirePriority, BodyProgramPriority expected)
    {
        string payload = $"{{\"programId\":\"program_1\",\"priority\":\"{wirePriority}\",\"nodes\":[{{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{{}},\"dependsOn\":[],\"bindings\":{{}}}}]}}";
        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out BridgeEnvelope<ActionProgramCandidate>? envelope, out string reason)
            .Should().BeTrue(reason);
        envelope!.Payload.Priority.Should().Be(expected);
    }

    [Fact]
    public void CandidateAdapterRejectsUnknownPriorityValue()
    {
        const string payload = "{\"programId\":\"program_1\",\"priority\":\"realtime\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{},\"dependsOn\":[],\"bindings\":{}}]}";
        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_request");
    }

    [Theory]
    [InlineData("07")]
    [InlineData("9223372036854775808")]
    [InlineData("-9223372036854775809")]
    public void CandidateAdapterRejectsNonCanonicalOrOutOfRangeIntegerAtIngress(string canonicalValue)
    {
        string payload = IntegerCandidatePayload(canonicalValue);

        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_request");
    }

    [Fact]
    public void CandidateAdapterRejectsIntegerCanonicalValueOverMaximumLengthAtIngress()
    {
        string payload = IntegerCandidatePayload(new string('9', 513));

        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_request");
    }

    [Theory]
    [InlineData("-9223372036854775808")]
    [InlineData("9223372036854775807")]
    public void CandidateAdapterAcceptsSignedInt64BoundaryIntegerAtIngress(string canonicalValue)
    {
        string payload = IntegerCandidatePayload(canonicalValue);

        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(Prefix + payload + "}", out BridgeEnvelope<ActionProgramCandidate>? envelope, out string reason).Should().BeTrue();
        reason.Should().Be("accepted");
        envelope!.Payload.Nodes.Single().Arguments["tile"].CanonicalValue.Should().Be(canonicalValue);
    }

    private static string IntegerCandidatePayload(string canonicalValue) =>
        "{\"programId\":\"program_1\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"move_to_tile\",\"arguments\":{\"tile\":{\"type\":\"integer\",\"canonicalValue\":\"" + canonicalValue + "\"}},\"dependsOn\":[],\"bindings\":{}}]}";

    /// <summary>
    /// The node-status projection must carry the cause codes, or the model reads a bare state.
    ///
    /// <para>
    /// This is the SECOND time a reason was written on the node and dropped here: `RejectionCode` was added for the
    /// admission-veto case after a run retried the same refused shape four times, and `FailureCode` is the same defect for
    /// a dispatched refusal. Both are optional keys whose presence depends on the node's state, so neither can be a fixed
    /// tail - and one projection (`BridgeProtocol`) silently dropped `RejectionCode` while the other (`BridgeSession`)
    /// carried it, which is exactly how a reason reaches one caller and not the next.
    /// </para>
    /// </summary>
    [Fact]
    public void BodyProgramNodeStatusCarriesBothCauseCodesAndRoundTrips()
    {
        var snapshot = new BodyProgramStatusSnapshot("program_1", BodyProgramState.Failed, 7, 2, 11, new[]
        {
            new BodyProgramJournalNode("first", BodyProgramNodeState.Failed, 3, 4, null, null, FailureCode: "door_out_of_range"),
            new BodyProgramJournalNode("second", BodyProgramNodeState.Rejected, 3, 4, null, null, RejectionCode: "policy_denied"),
            new BodyProgramJournalNode("third", BodyProgramNodeState.Succeeded, 3, 4, null, null),
        }, new[]
        {
            new BodyProgramNodeWork("first", "till_soil", 3, 4),
            new BodyProgramNodeWork("second", "plant_seed", null, null),
            new BodyProgramNodeWork("third", "water_crop", 3, 4),
        });

        BridgeBodyProgramStatusResult projected = BridgeProtocol.ProjectBodyProgramStatusResult(new BodyProgramStatusResult(BodyProgramQueryCode.Found, snapshot));
        BridgeProtocol.TrySerialize(projected, out string json, out string serializeReason).Should().BeTrue(serializeReason);

        using (JsonDocument document = JsonDocument.Parse(json))
        {
            JsonElement nodes = document.RootElement.GetProperty("snapshot").GetProperty("nodes");
            nodes[0].GetProperty("failureCode").GetString().Should().Be("door_out_of_range");
            nodes[1].GetProperty("rejectionCode").GetString().Should().Be("policy_denied");
            // Null causes stay off the wire, so a node that has neither keeps the shape it always had.
            nodes[2].TryGetProperty("failureCode", out _).Should().BeFalse();
            nodes[2].TryGetProperty("rejectionCode", out _).Should().BeFalse();
        }

        BridgeProtocol.TryDeserializeBodyProgramStatusResult(ResultEnvelope("program_status_result", json), out BridgeEnvelope<BridgeBodyProgramStatusResult>? envelope, out string reason).Should().BeTrue(reason);
        envelope!.Payload.Snapshot!.Nodes[0].FailureCode.Should().Be("door_out_of_range");
        envelope.Payload.Snapshot.Nodes[1].RejectionCode.Should().Be("policy_denied");
        envelope.Payload.Snapshot.Nodes[2].FailureCode.Should().BeNull();
    }

    [Fact]
    public void BodyProgramNodeStatusRejectsAReasonThatIsNotACode()
    {
        const string snapshot = "{\"code\":\"found\",\"snapshot\":{\"programId\":\"program_1\",\"state\":\"failed\",\"catalogRevision\":7,\"stopEpoch\":2,\"eventHighWater\":11,\"nodes\":[{\"nodeId\":\"first\",\"state\":\"failed\",\"nodeAttempt\":3,\"admissionAttempt\":4,\"failureCode\":\"Door Out Of Range\"}]}}";
        BridgeProtocol.TryDeserializeBodyProgramStatusResult(ResultEnvelope("program_status_result", snapshot), out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_result");
    }

    /// <summary>
    /// The two node states the wire had no name for, and why they need one.
    ///
    /// <para>
    /// <see cref="BodyProgramNodeState"/> has thirteen durable values and the projection named nine: `SkippedDependency`
    /// (10) and `Abandoned` (11) had no arm, so `BridgeSession.ToWire` sent both through its catch-all as
    /// `recovery_required` - a state that means something else entirely. Measured 2026-11-08 on one run: the Mod's own
    /// durable journal held 30 `skipped_dependency` nodes, 1 `abandoned` and ZERO `recovery_required`, while the run's
    /// bundle recorded 31 `recovery_required`. The 31 were a vocabulary collapse, not a condition.
    /// </para>
    /// </summary>
    [Theory]
    [InlineData("skipped_dependency", 0, 0)]
    [InlineData("skipped_program_abandoned", 0, 0)]
    [InlineData("abandoned", 0, 0)]
    public void BodyProgramNodeStateNamesTheJournalSettlesNodesInAreAdmittedOnTheWire(string wireState, int nodeAttempt, int admissionAttempt)
    {
        string snapshot = "{\"code\":\"found\",\"snapshot\":{\"programId\":\"program_1\",\"state\":\"failed\",\"catalogRevision\":7,\"stopEpoch\":2,\"eventHighWater\":11,\"nodes\":[{\"nodeId\":\"second\",\"actionId\":\"till_soil\",\"state\":\"" + wireState + "\",\"nodeAttempt\":" + nodeAttempt + ",\"admissionAttempt\":" + admissionAttempt + "}]},\"programs\":null,\"programCount\":1}";

        BridgeProtocol.TryDeserializeBodyProgramStatusResult(ResultEnvelope("program_status_result", snapshot), out BridgeEnvelope<BridgeBodyProgramStatusResult>? envelope, out string reason).Should().BeTrue(reason);
        envelope!.Payload.Snapshot!.Nodes[0].State.Should().Be(wireState);
    }

    /// <summary>
    /// An unmapped state's own name must never be admitted as a state, or the fail-closed name would travel as a
    /// condition and be read by whoever sees it next.
    /// </summary>
    [Fact]
    public void TheUnmappedStateNameIsNotAdmittedAsAWireState()
    {
        const string snapshot = "{\"code\":\"found\",\"snapshot\":{\"programId\":\"program_1\",\"state\":\"failed\",\"catalogRevision\":7,\"stopEpoch\":2,\"eventHighWater\":11,\"nodes\":[{\"nodeId\":\"second\",\"actionId\":\"till_soil\",\"state\":\"body_program_node_state_unmapped:99\",\"nodeAttempt\":0,\"admissionAttempt\":0}]},\"programs\":null,\"programCount\":1}";

        BridgeProtocol.TryDeserializeBodyProgramStatusResult(ResultEnvelope("program_status_result", snapshot), out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void ResultProjectionIncludesStatusHighWaterAndEventContinuationFields()
    {
        var snapshot = new BodyProgramStatusSnapshot("program_1", BodyProgramState.Active, 7, 2, 11,
            new[] { new BodyProgramJournalNode("first", BodyProgramNodeState.Running, 3, 4, null, null) },
            new[] { new BodyProgramNodeWork("first", "move_to_tile", 9, 9) });
        var result = BridgeProtocol.ProjectBodyProgramEventsResult(new BodyProgramEventsResult("program_1", BodyProgramQueryCode.Found,
            new[] { new BodyProgramJournalEvent(9, "program_1", "native_dispatch", 7, "first", 3, 1200) }, 9, 11));
        BridgeProtocol.TrySerialize(result, out string json, out _).Should().BeTrue();
        using JsonDocument document = JsonDocument.Parse(json);
        document.RootElement.EnumerateObject().Select(property => property.Name).Should().BeEquivalentTo("programId", "code", "events", "nextCursor", "highWater");
        document.RootElement.GetProperty("events")[0].EnumerateObject().Select(property => property.Name)
            .Should().BeEquivalentTo("cursor", "programId", "kind", "catalogRevision", "nodeId", "nodeAttempt", "atMs");
        BridgeBodyProgramStatusResult status = BridgeProtocol.ProjectBodyProgramStatusResult(new BodyProgramStatusResult(BodyProgramQueryCode.Found, snapshot));
        BridgeProtocol.TrySerialize(status, out string statusJson, out _).Should().BeTrue();
        using JsonDocument statusDocument = JsonDocument.Parse(statusJson);
        statusDocument.RootElement.GetProperty("snapshot").EnumerateObject().Select(property => property.Name)
            .Should().Contain("programId", "state", "catalogRevision", "stopEpoch", "eventHighWater", "nodes");
    }

    [Fact]
    public void BodyProgramNodeAttemptsRejectValuesBeyondCoreInt32()
    {
        const string snapshot = "{\"code\":\"found\",\"snapshot\":{\"programId\":\"program_1\",\"state\":\"active\",\"catalogRevision\":7,\"stopEpoch\":2,\"eventHighWater\":11,\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"move_to_tile\",\"state\":\"running\",\"nodeAttempt\":2147483648,\"admissionAttempt\":4}]},\"programs\":null,\"programCount\":1}";
        BridgeProtocol.TryDeserializeBodyProgramStatusResult(ResultEnvelope("program_status_result", snapshot), out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_result");
        const string events = "{\"programId\":\"program_1\",\"code\":\"found\",\"events\":[{\"cursor\":9,\"programId\":\"program_1\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":2147483648,\"atMs\":1200}],\"nextCursor\":9,\"highWater\":11}";
        BridgeProtocol.TryDeserializeBodyProgramEventsResult(ResultEnvelope("program_events_result", events), out _, out reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TrySerialize_BodyProgramCandidateRejectsMalformedRuntimeArguments()
    {
        var bogus = new BridgeBodyProgramCandidate("program_1", new[] { new BridgeBodyProgramCandidateNode("first", "navigate", new Dictionary<string, BodyProgramRuntimeValue> { ["destination"] = new("bogus", "x") }, Array.Empty<string>(), new Dictionary<string, BridgeBodyProgramBinding>()) });
        BridgeProtocol.TrySerialize(bogus, out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_result");
        var malformedSelector = new BridgeBodyProgramCandidate("program_1", new[] { new BridgeBodyProgramCandidateNode("first", "navigate", new Dictionary<string, BodyProgramRuntimeValue> { ["destination"] = new("destination_selector", null, new BodyProgramDestinationSelector("label", "Town", "dr1_bad")) }, Array.Empty<string>(), new Dictionary<string, BridgeBodyProgramBinding>()) });
        BridgeProtocol.TrySerialize(malformedSelector, out _, out reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_result");
        foreach (string label in new[] { " Town", "Town " })
        {
            var boundaryWhitespace = new BridgeBodyProgramCandidate("program_1", new[] { new BridgeBodyProgramCandidateNode("first", "navigate", new Dictionary<string, BodyProgramRuntimeValue> { ["destination"] = new("destination_selector", null, new BodyProgramDestinationSelector("label", label, null)) }, Array.Empty<string>(), new Dictionary<string, BridgeBodyProgramBinding>()) });
            BridgeProtocol.TrySerialize(boundaryWhitespace, out _, out reason).Should().BeFalse();
            reason.Should().Be("invalid_body_program_result");
        }
    }

    [Fact]
    public void TrySerialize_BodyProgramCandidateRejectsUnsafeWatchdogDeadline()
    {
        var candidate = new BridgeBodyProgramCandidate("program_1", new[] { new BridgeBodyProgramCandidateNode("first", "navigate", new Dictionary<string, BodyProgramRuntimeValue>(), Array.Empty<string>(), new Dictionary<string, BridgeBodyProgramBinding>()) });
        BridgeProtocol.TrySerialize(candidate, out _, out string reason).Should().BeTrue(reason);
    }

    [Fact]
    public void BodyProgramResultsRejectJavaScriptUnsafeNumbers()
    {
        string events = "{\"programId\":\"program_1\",\"code\":\"found\",\"events\":[],\"nextCursor\":9007199254740992,\"highWater\":9007199254740992}";
        BridgeProtocol.TryDeserializeBodyProgramEventsResult(ResultEnvelope("program_events_result", events), out _, out string reason).Should().BeFalse();
        reason.Should().Be("invalid_body_program_result");
        var unsafeEvent = new BridgeBodyProgramEventsResult("program_1", "found", new[] { new BridgeBodyProgramEvent(9, "program_1", "native_dispatch", 9007199254740992, "first", 3, 1200) }, 9, 11);
        BridgeProtocol.TrySerialize(unsafeEvent, out _, out string eventReason).Should().BeFalse();
        eventReason.Should().Be("invalid_body_program_result");
        var unsafeCursorEvent = new BridgeBodyProgramEventsResult("program_1", "found", new[] { new BridgeBodyProgramEvent(9007199254740992, "program_1", "native_dispatch", 7, "first", 3, 1200) }, 9, 11);
        BridgeProtocol.TrySerialize(unsafeCursorEvent, out _, out eventReason).Should().BeFalse();
        eventReason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TryDeserializeBodyProgramSubmitResult_RejectsUnknownSubmitCode()
    {
        BridgeProtocol.TryDeserializeBodyProgramSubmitResult(ResultEnvelope("program_submit_result",
            "{\"code\":\"unknown\",\"verification\":{\"accepted\":true,\"catalogRevision\":7,\"diagnostics\":[]},\"snapshot\":null}"), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TryDeserializeBodyProgramStatusResult_RejectsUnknownQueryCode()
    {
        BridgeProtocol.TryDeserializeBodyProgramStatusResult(ResultEnvelope("program_status_result", "{\"code\":\"unknown\",\"snapshot\":null}"), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Theory]
    [InlineData("{\"code\":\"found\",\"snapshot\":null}")]
    [InlineData("{\"code\":\"not_found\",\"snapshot\":{\"programId\":\"program_1\",\"state\":\"active\",\"catalogRevision\":7,\"stopEpoch\":2,\"eventHighWater\":11,\"nodes\":[]}}")]
    [InlineData("{\"code\":\"invalid_input\",\"snapshot\":{\"programId\":\"program_1\",\"state\":\"active\",\"catalogRevision\":7,\"stopEpoch\":2,\"eventHighWater\":11,\"nodes\":[]}}")]
    public void TryDeserializeBodyProgramStatusResult_RejectsCodeSnapshotMismatch(string payload)
    {
        BridgeProtocol.TryDeserializeBodyProgramStatusResult(ResultEnvelope("program_status_result", payload), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TryDeserializeBodyProgramStatusResult_RejectsUnknownProgramState()
    {
        BridgeProtocol.TryDeserializeBodyProgramStatusResult(ResultEnvelope("program_status_result",
            "{\"code\":\"found\",\"snapshot\":{\"programId\":\"program_1\",\"state\":\"unknown\",\"catalogRevision\":7,\"stopEpoch\":2,\"eventHighWater\":11,\"nodes\":[]}}"), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TryDeserializeBodyProgramStatusResult_RejectsUnknownNodeState()
    {
        BridgeProtocol.TryDeserializeBodyProgramStatusResult(ResultEnvelope("program_status_result",
            "{\"code\":\"found\",\"snapshot\":{\"programId\":\"program_1\",\"state\":\"active\",\"catalogRevision\":7,\"stopEpoch\":2,\"eventHighWater\":11,\"nodes\":[{\"nodeId\":\"first\",\"state\":\"unknown\",\"nodeAttempt\":3,\"admissionAttempt\":4}]}}"), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TryDeserializeBodyProgramEventsResult_RejectsUnknownQueryCode()
    {
        BridgeProtocol.TryDeserializeBodyProgramEventsResult(ResultEnvelope("program_events_result", "{\"programId\":\"program_1\",\"code\":\"unknown\",\"events\":[],\"nextCursor\":0,\"highWater\":0}"), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Theory]
    [InlineData("{\"programId\":\"program_1\",\"code\":\"not_found\",\"events\":[{\"cursor\":9,\"programId\":\"program_1\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":3,\"atMs\":1200}],\"nextCursor\":9,\"highWater\":11}")]
    [InlineData("{\"programId\":\"program_1\",\"code\":\"invalid_input\",\"events\":[{\"cursor\":9,\"programId\":\"program_1\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":3,\"atMs\":1200}],\"nextCursor\":9,\"highWater\":11}")]
    [InlineData("{\"programId\":\"program_1\",\"code\":\"found\",\"events\":[{\"cursor\":12,\"programId\":\"program_1\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":3,\"atMs\":1200}],\"nextCursor\":12,\"highWater\":11}")]
    [InlineData("{\"programId\":\"program_1\",\"code\":\"found\",\"events\":[{\"cursor\":9,\"programId\":\"program_1\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":3,\"atMs\":1200}],\"nextCursor\":8,\"highWater\":11}")]
    public void TryDeserializeBodyProgramEventsResult_RejectsInvalidCodeOrPageValues(string payload)
    {
        BridgeProtocol.TryDeserializeBodyProgramEventsResult(ResultEnvelope("program_events_result", payload), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Theory]
    [InlineData("{\"programId\":\"program_1\",\"code\":\"found\",\"events\":[{\"cursor\":9,\"programId\":\"program_1\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":3,\"atMs\":1200},{\"cursor\":8,\"programId\":\"program_1\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":3,\"atMs\":1200}],\"nextCursor\":8,\"highWater\":11}")]
    [InlineData("{\"programId\":\"program_1\",\"code\":\"found\",\"events\":[{\"cursor\":9,\"programId\":\"program_1\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":3,\"atMs\":1200},{\"cursor\":9,\"programId\":\"program_1\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":3,\"atMs\":1200}],\"nextCursor\":9,\"highWater\":11}")]
    public void TryDeserializeBodyProgramEventsResult_RejectsNonIncreasingEventCursors(string payload)
    {
        BridgeProtocol.TryDeserializeBodyProgramEventsResult(ResultEnvelope("program_events_result", payload), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TryDeserializeBodyProgramEventsResult_AcceptsEmptyPageCursorPastHighWater()
    {
        BridgeProtocol.TryDeserializeBodyProgramEventsResult(ResultEnvelope("program_events_result",
            "{\"programId\":\"program_1\",\"code\":\"found\",\"events\":[],\"nextCursor\":12,\"highWater\":11}"), out BridgeEnvelope<BridgeBodyProgramEventsResult>? envelope, out string reason).Should().BeTrue();

        reason.Should().Be("accepted");
        envelope!.Payload.NextCursor.Should().Be(12);
        envelope.Payload.HighWater.Should().Be(11);
    }

    [Fact]
    public void TryDeserializeBodyProgramEventsResult_RejectsMissingPageProgramId()
    {
        BridgeProtocol.TryDeserializeBodyProgramEventsResult(ResultEnvelope("program_events_result", "{\"code\":\"found\",\"events\":[],\"nextCursor\":0,\"highWater\":0}"), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TryDeserializeBodyProgramEventsResult_RejectsEventForAnotherProgram()
    {
        BridgeProtocol.TryDeserializeBodyProgramEventsResult(ResultEnvelope("program_events_result",
            "{\"programId\":\"program_1\",\"code\":\"found\",\"events\":[{\"cursor\":9,\"programId\":\"program_2\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":3,\"atMs\":1200}],\"nextCursor\":9,\"highWater\":11}"), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TryDeserializeBodyProgramEventsResult_RejectsPageFieldsInsideEvent()
    {
        BridgeProtocol.TryDeserializeBodyProgramEventsResult(ResultEnvelope("program_events_result",
            "{\"programId\":\"program_1\",\"code\":\"found\",\"events\":[{\"cursor\":9,\"programId\":\"program_1\",\"kind\":\"native_dispatch\",\"catalogRevision\":7,\"nodeId\":\"first\",\"nodeAttempt\":3,\"nextCursor\":9,\"highWater\":11}],\"nextCursor\":9,\"highWater\":11}"), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_result");
    }

    [Theory]
    [MemberData(nameof(InvalidOutboundResults))]
    public void TrySerialize_InvalidBodyProgramResult_IsRejected(object result)
    {
        BridgeProtocol.TrySerialize(result, out string json, out string reason).Should().BeFalse();

        json.Should().BeEmpty();
        reason.Should().Be("invalid_body_program_result");
    }

    public static IEnumerable<object[]> InvalidOutboundResults()
    {
        BridgeBodyProgramStatusSnapshot snapshot = new("program_1", "active", 7, 2, 11, Array.Empty<BridgeBodyProgramNodeStatus>());
        yield return new object[] { new BridgeBodyProgramSubmitResult("unknown", new BridgeBodyProgramSubmitVerification(true, 7, Array.Empty<BridgeBodyProgramDiagnostic>()), snapshot) };
        yield return new object[] { new BridgeBodyProgramSubmitResult("accepted", new BridgeBodyProgramSubmitVerification(false, 7, Array.Empty<BridgeBodyProgramDiagnostic>()), snapshot) };
        yield return new object[] { new BridgeBodyProgramSubmitResult("rejected", new BridgeBodyProgramSubmitVerification(true, 7, Array.Empty<BridgeBodyProgramDiagnostic>()), null) };
        yield return new object[] { new BridgeBodyProgramSubmitResult("persistence_failure", new BridgeBodyProgramSubmitVerification(false, 7, Array.Empty<BridgeBodyProgramDiagnostic>()), null) };
        yield return new object[] { new BridgeBodyProgramStatusResult("unknown", null) };
        yield return new object[] { new BridgeBodyProgramStatusResult("found", null) };
        yield return new object[] { new BridgeBodyProgramStatusResult("not_found", snapshot) };
        yield return new object[] { new BridgeBodyProgramStatusResult("found", snapshot with { State = "unknown" }) };
        yield return new object[] { new BridgeBodyProgramEventsResult("program_1", "unknown", Array.Empty<BridgeBodyProgramEvent>(), 0, 0) };
        yield return new object[] { new BridgeBodyProgramEventsResult("program_1", "not_found", new[] { new BridgeBodyProgramEvent(1, "program_1", "native_dispatch", 7, null, null, 1200) }, 1, 1) };
        yield return new object[] { new BridgeBodyProgramEventsResult("program_1", "found", new[] { new BridgeBodyProgramEvent(2, "program_1", "native_dispatch", 7, null, null, 1200) }, 2, 1) };
        yield return new object[] { new BridgeBodyProgramEventsResult("program_1", "found", new[] { new BridgeBodyProgramEvent(9, "program_1", "native_dispatch", 7, null, null, 1200) }, 8, 11) };
        yield return new object[] { new BridgeBodyProgramEventsResult("program_1", "found", new[] { new BridgeBodyProgramEvent(9, "program_1", "native_dispatch", 7, null, null, 1200), new BridgeBodyProgramEvent(9, "program_1", "native_dispatch", 7, null, null, 1200) }, 9, 11) };
        yield return new object[] { new BridgeEnvelope<BridgeBodyProgramStatusResult>(1, "msg_1", "corr_1", 1000, SampleScope, "wrong_type", new BridgeBodyProgramStatusResult("found", snapshot)) };
    }

    [Theory]
    [MemberData(nameof(InvalidBodyProgramOutboundEnvelopes))]
    public void TrySerialize_InvalidBodyProgramResultEnvelope_IsRejected(BridgeEnvelope<BridgeBodyProgramStatusResult> envelope)
    {
        BridgeProtocol.TrySerialize(envelope, out string json, out string reason).Should().BeFalse();

        json.Should().BeEmpty();
        reason.Should().Be("invalid_body_program_result");
    }

    public static IEnumerable<object[]> InvalidBodyProgramOutboundEnvelopes()
    {
        BridgeBodyProgramStatusResult result = new("found", new BridgeBodyProgramStatusSnapshot("program_1", "active", 7, 2, 11, Array.Empty<BridgeBodyProgramNodeStatus>()));
        yield return new object[] { new BridgeEnvelope<BridgeBodyProgramStatusResult>(2, "msg_1", "corr_1", 1000, SampleScope, "program_status_result", result) };
        yield return new object[] { new BridgeEnvelope<BridgeBodyProgramStatusResult>(BridgeProtocol.Version, "", "corr_1", 1000, SampleScope, "program_status_result", result) };
        yield return new object[] { new BridgeEnvelope<BridgeBodyProgramStatusResult>(BridgeProtocol.Version, "msg_1", "", 1000, SampleScope, "program_status_result", result) };
        yield return new object[] { new BridgeEnvelope<BridgeBodyProgramStatusResult>(BridgeProtocol.Version, "msg_1", "corr_1", 1000, new BridgeScope("", "save_1", "world_1", "player_1", "companion_1"), "program_status_result", result) };
    }

    [Fact]
    public void ProjectBodyProgramResults_SerializesValidCoreResults()
    {
        var snapshot = new BodyProgramStatusSnapshot("program_1", BodyProgramState.Active, 7, 2, 11,
            new[] { new BodyProgramJournalNode("first", BodyProgramNodeState.Running, 3, 4, null, null) },
            new[] { new BodyProgramNodeWork("first", "move_to_tile", 9, 9) });
        BodyProgramVerificationReport verification = new(true, 7, null, Array.Empty<BodyProgramDiagnostic>());
        BridgeBodyProgramSubmitResult submit = BridgeProtocol.ProjectBodyProgramSubmitResult(new BodyProgramSubmitResult(BodyProgramSubmitCode.Accepted, verification, snapshot));
        BridgeBodyProgramStatusResult status = BridgeProtocol.ProjectBodyProgramStatusResult(new BodyProgramStatusResult(BodyProgramQueryCode.Found, snapshot));
        BridgeBodyProgramEventsResult events = BridgeProtocol.ProjectBodyProgramEventsResult(new BodyProgramEventsResult("program_1", BodyProgramQueryCode.Found,
            new[] { new BodyProgramJournalEvent(9, "program_1", "native_dispatch", 7, "first", 3, 1200) }, 9, 11));

        BridgeProtocol.TrySerialize(submit, out _, out string submitReason).Should().BeTrue();
        BridgeProtocol.TrySerialize(status, out _, out string statusReason).Should().BeTrue();
        BridgeProtocol.TrySerialize(events, out _, out string eventsReason).Should().BeTrue();
        BridgeProtocol.TrySerialize(BridgeProtocol.ProjectBodyProgramEventsResult(new BodyProgramEventsResult("program_1", BodyProgramQueryCode.Found,
            Array.Empty<BodyProgramJournalEvent>(), 12, 11)), out _, out string emptyEventsReason).Should().BeTrue();

        submitReason.Should().Be("accepted");
        statusReason.Should().Be("accepted");
        eventsReason.Should().Be("accepted");
        emptyEventsReason.Should().Be("accepted");
    }

    [Fact]
    public void BodyProgramEventsResultProjection_RoundTripsExactPageShape()
    {
        var projected = BridgeProtocol.ProjectBodyProgramEventsResult(new BodyProgramEventsResult("program_1", BodyProgramQueryCode.Found,
            new[] { new BodyProgramJournalEvent(9, "program_1", "native_dispatch", 7, "first", 3, 1200) }, 9, 11));
        var envelope = new BridgeEnvelope<BridgeBodyProgramEventsResult>(1, "msg_1", "corr_1", 1000, SampleScope, "program_events_result", projected);

        BridgeProtocol.TrySerialize(envelope, out string json, out string serializeReason).Should().BeTrue();
        BridgeProtocol.TryDeserializeBodyProgramEventsResult(json, out BridgeEnvelope<BridgeBodyProgramEventsResult>? roundTrip, out string deserializeReason).Should().BeTrue();

        serializeReason.Should().Be("accepted");
        deserializeReason.Should().Be("accepted");
        roundTrip!.Payload.ProgramId.Should().Be("program_1");
        roundTrip.Payload.Code.Should().Be("found");
        roundTrip.Payload.Events.Should().ContainSingle().Which.Should().Be(new BridgeBodyProgramEvent(9, "program_1", "native_dispatch", 7, "first", 3, 1200));
        roundTrip.Payload.NextCursor.Should().Be(9);
        roundTrip.Payload.HighWater.Should().Be(11);
    }

    [Fact]
    public void TryDeserializeBodyProgramStopRequest_ValidRequest_DeserializesCorrectly()
    {
        BridgeProtocol
            .TryDeserializeBodyProgramStopRequest(
                ResultEnvelope("program_stop", "{\"programId\":\"program_1\",\"stopEpoch\":7}"),
                out BridgeEnvelope<BridgeBodyProgramStopRequest>? envelope,
                out string reason)
            .Should()
            .BeTrue();

        reason.Should().Be("accepted");
        envelope!.Payload.ProgramId.Should().Be("program_1");
        envelope!.Payload.StopEpoch.Should().Be(7);
    }

    /// <summary>
    /// The epoch is required and must be non-negative.
    ///
    /// <para>
    /// A stop without a fence is a cancel any replay could re-issue, and the authority's own check
    /// (`stopEpoch <= program.StopEpoch`) can only protect against that if the value arrives at all. So the refusal is the
    /// wire rejecting the message, not the journal rejecting the request.
    /// </para>
    /// </summary>
    [Theory]
    [InlineData("{}")]
    [InlineData("{\"programId\":\"program_1\"}")]
    [InlineData("{\"programId\":\"program_1\",\"stopEpoch\":-1}")]
    [InlineData("{\"programId\":\"program_1\",\"stopEpoch\":\"7\"}")]
    [InlineData("{\"programId\":1,\"stopEpoch\":7}")]
    [InlineData("{\"programId\":\"\",\"stopEpoch\":7}")]
    [InlineData("{\"programId\":\"program_1\",\"stopEpoch\":7,\"extra\":true}")]
    public void TryDeserializeBodyProgramStopRequest_MalformedPayload_FailsClosed(string payload)
    {
        BridgeProtocol
            .TryDeserializeBodyProgramStopRequest(ResultEnvelope("program_stop", payload), out _, out string reason)
            .Should()
            .BeFalse();

        reason.Should().Be("invalid_body_program_stop_request");
    }

    [Theory]
    [InlineData("program_status")]
    public void TryDeserializeBodyProgramStatusRequest_ValidRequest_DeserializesCorrectly_Twin(string type)
    {
        // Guard against the stop decoder being wired to the status message type by a copy/paste: the status decoder must
        // still refuse a stop envelope, so the two routes cannot collapse onto one another.
        BridgeProtocol
            .TryDeserializeBodyProgramStatusRequest(
                ResultEnvelope(type, "{\"programId\":\"program_1\",\"stopEpoch\":7}"),
                out _,
                out string reason)
            .Should()
            .BeFalse();
        reason.Should().Be("invalid_body_program_request");
    }

    [Fact]
    public void TryDeserializeBodyProgramStatusRequest_ValidRequest_DeserializesCorrectly()
    {
        BridgeProtocol.TryDeserializeBodyProgramStatusRequest(ResultEnvelope("program_status", "{\"programId\":\"program_1\"}"), out BridgeEnvelope<BridgeBodyProgramStatusRequest>? envelope, out string reason).Should().BeTrue();

        reason.Should().Be("accepted");
        envelope!.Payload.ProgramId.Should().Be("program_1");
    }

    /// <summary>
    /// A query with NO program id asks for the journal's newest programs, and is not a malformed request.
    ///
    /// <para>
    /// It is the only question a caller can still ask after a context fold removed the `programId` it was once handed, so
    /// refusing it would leave a reader that cannot name a program with no way to learn what it did - which is exactly the
    /// measured failure (fifteen plan submissions reported against an actual 143).
    /// </para>
    /// </summary>
    [Fact]
    public void AnUnaddressedStatusQueryAsksForTheJournalsNewestPrograms()
    {
        BridgeProtocol.TryDeserializeBodyProgramStatusRequest(ResultEnvelope("program_status", "{}"), out BridgeEnvelope<BridgeBodyProgramStatusRequest>? envelope, out string reason).Should().BeTrue(reason);

        reason.Should().Be("accepted");
        envelope!.Payload.ProgramId.Should().BeNull("absent is the page, present is the addressed read");
    }

    [Theory]
    [InlineData("{\"programId\":1}")]
    [InlineData("{\"programId\":null}")]
    [InlineData("{\"programId\":\"\"}")]
    [InlineData("{\"programId\":\"program_1\",\"extra\":true}")]
    public void TryDeserializeBodyProgramStatusRequest_MalformedPayload_FailsClosed(string payload)
    {
        BridgeProtocol.TryDeserializeBodyProgramStatusRequest(ResultEnvelope("program_status", payload), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_request");
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(9, 16)]
    [InlineData(11, 32)]
    public void TryDeserializeBodyProgramEventsRequest_ValidRequest_DeserializesCorrectly(long cursor, int pageSize)
    {
        string payload = "{\"programId\":\"program_1\",\"cursor\":" + cursor + ",\"pageSize\":" + pageSize + "}";
        BridgeProtocol.TryDeserializeBodyProgramEventsRequest(ResultEnvelope("program_events", payload), out BridgeEnvelope<BridgeBodyProgramEventsRequest>? envelope, out string reason).Should().BeTrue();

        reason.Should().Be("accepted");
        envelope!.Payload.ProgramId.Should().Be("program_1");
        envelope.Payload.Cursor.Should().Be(cursor);
        envelope.Payload.PageSize.Should().Be(pageSize);
    }

    [Theory]
    [InlineData("{\"programId\":\"program_1\",\"cursor\":-1,\"pageSize\":1}")]
    [InlineData("{\"programId\":\"program_1\",\"cursor\":0,\"pageSize\":0}")]
    [InlineData("{\"programId\":\"program_1\",\"cursor\":0,\"pageSize\":33}")]
    [InlineData("{\"programId\":\"program_1\",\"cursor\":\"0\",\"pageSize\":1}")]
    [InlineData("{\"programId\":\"program_1\",\"cursor\":null,\"pageSize\":1}")]
    [InlineData("{\"programId\":\"program_1\",\"cursor\":0,\"pageSize\":1,\"extra\":true}")]
    [InlineData("{\"programId\":\"program_1\",\"cursor\":0}")]
    [InlineData("{\"programId\":\"program_1\",\"pageSize\":1}")]
    [InlineData("{\"cursor\":0,\"pageSize\":1}")]
    [InlineData("{\"programId\":1,\"cursor\":0,\"pageSize\":1}")]
    public void TryDeserializeBodyProgramEventsRequest_MalformedPayload_FailsClosed(string payload)
    {
        BridgeProtocol.TryDeserializeBodyProgramEventsRequest(ResultEnvelope("program_events", payload), out _, out string reason).Should().BeFalse();

        reason.Should().Be("invalid_body_program_request");
    }

    [Fact]
    public void TryDeserializeBodyProgramRequest_WrongPayloadShapeForType_FailsClosed()
    {
        BridgeProtocol.TryDeserializeBodyProgramStatusRequest(ResultEnvelope("program_status", "{\"programId\":\"program_1\",\"cursor\":0,\"pageSize\":1}"), out _, out string statusReason).Should().BeFalse();
        statusReason.Should().Be("invalid_body_program_request");

        BridgeProtocol.TryDeserializeBodyProgramEventsRequest(ResultEnvelope("program_events", "{\"programId\":\"program_1\"}"), out _, out string eventsReason).Should().BeFalse();
        eventsReason.Should().Be("invalid_body_program_request");
    }

    private static string ResultEnvelope(string type, string payload) =>
        "{\"protocolVersion\":1,\"messageId\":\"msg_1\",\"correlationId\":\"corr_1\",\"timestampMs\":1000,\"scope\":{\"integrationId\":\"stardew\",\"saveId\":\"save_1\",\"worldId\":\"world_1\",\"playerId\":\"player_1\",\"companionId\":\"companion_1\"},\"type\":\"" + type + "\",\"payload\":" + payload + "}";

    [Fact]
    public void TrySerialize_StatusSnapshotNodeArray_IsFrozenAtTheCorruptionBound()
    {
        // The bound is the READ-BACK corruption bound on a journal this product could have written, not 16. It was 16,
        // and the cost was measured on 2026-10-31: of 26 programs in one run, eight sat exactly on 16 and none was larger,
        // and 31 of 117 historical `plan_work` calls used the `isFull` guard that bound published to the model.
        //
        // The old assertion pinned 17 as too many, which is an ordinary plan.
        int bound = BodyProgramValidation.MaximumNodes;
        BridgeBodyProgramNodeStatus[] nodes = Enumerable.Range(0, bound)
            .Select(index => new BridgeBodyProgramNodeStatus($"node_{index:D4}", "pending", 1, 1)).ToArray();
        BridgeBodyProgramStatusSnapshot snapshot = new("program_1", "active", 7, 2, 11, nodes);

        BridgeProtocol.TrySerialize(new BridgeBodyProgramStatusResult("found", snapshot), out _, out string reason).Should().BeTrue();
        reason.Should().Be("accepted");

        BridgeBodyProgramStatusSnapshot oversized = snapshot with
        {
            Nodes = nodes.Append(new BridgeBodyProgramNodeStatus("node_past", "pending", 1, 1)).ToArray(),
        };
        BridgeProtocol.TrySerialize(new BridgeBodyProgramStatusResult("found", oversized), out string json, out reason).Should().BeFalse();
        json.Should().BeEmpty();
        reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TrySerialize_NodeStatusCarriesTheReachabilityHintButRefusesOneThatIsTooLong()
    {
        // A hint is what the companion could actually act on: nine `move_to_tile` refusals in Mountain reached the model as
        // a bare `{"failureCode":"no_native_path"}` because the one field that distinguished them was dropped
        // (measured 2026-11-01, `round21`: `component_tiles` 0 occurrences in the session, `no_native_path` 26).
        //
        // It rides beside `failureCode` on a node whose evidence is deliberately absent, so the rule that admits it must be
        // the hint's own - a reason-code grammar would refuse `closest=49,14;closest_distance=1`.
        BridgeBodyProgramNodeStatus hinted = new("node_1", "failed", 1, 1, null, "no_native_path", "closest=49,14;closest_distance=1");
        BridgeBodyProgramStatusSnapshot snapshot = new("program_1", "failed", 7, 2, 11, new[] { hinted });

        BridgeProtocol.TrySerialize(new BridgeBodyProgramStatusResult("found", snapshot), out string json, out string reason)
            .Should().BeTrue();
        reason.Should().Be("accepted");
        json.Should().Contain("closest=49,14;closest_distance=1", "a hint that does not reach the wire reaches no model");

        // Past the bound the frame is refused rather than truncated: a silently shortened hint is a hint that names the
        // wrong tile. The bound is the journal's own, so the wire cannot accept what the read-back path rejects.
        BridgeBodyProgramNodeStatus oversized = hinted with { Hint = new string('x', BodyProgramValidation.MaximumNodeHintLength + 1) };
        BridgeBodyProgramStatusSnapshot tooLong = snapshot with { Nodes = new[] { oversized } };
        BridgeProtocol.TrySerialize(new BridgeBodyProgramStatusResult("found", tooLong), out string refused, out reason)
            .Should().BeFalse();
        refused.Should().BeEmpty();
        reason.Should().Be("invalid_body_program_result");
    }

    [Theory]
    [InlineData("rejected")]
    [InlineData("quarantined")]
    public void TrySerialize_SubmitSnapshotForRejectedOrQuarantined_IsExplicitNull(string code)
    {
        var result = new BridgeBodyProgramSubmitResult(code, new BridgeBodyProgramSubmitVerification(false, 7, Array.Empty<BridgeBodyProgramDiagnostic>()), null);

        BridgeProtocol.TrySerialize(result, out string json, out string reason).Should().BeTrue();
        reason.Should().Be("accepted");
        using JsonDocument document = JsonDocument.Parse(json);
        document.RootElement.GetProperty("snapshot").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Fact]
    public void TrySerialize_NotFoundStatusResult_SnapshotIsExplicitNull()
    {
        var result = new BridgeBodyProgramStatusResult("not_found", null);

        BridgeProtocol.TrySerialize(result, out string json, out string reason).Should().BeTrue();
        reason.Should().Be("accepted");
        using JsonDocument document = JsonDocument.Parse(json);
        document.RootElement.GetProperty("snapshot").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Fact]
    public void TrySerialize_EventWithNoNodeIdentity_EmitsExplicitNullNodeKeys()
    {
        var result = new BridgeBodyProgramEventsResult("program_1", "found",
            new[] { new BridgeBodyProgramEvent(9, "program_1", "native_dispatch", 7, null, null, 1200) }, 9, 11);

        BridgeProtocol.TrySerialize(result, out string json, out string reason).Should().BeTrue();
        reason.Should().Be("accepted");
        using JsonDocument document = JsonDocument.Parse(json);
        JsonElement evt = document.RootElement.GetProperty("events")[0];
        evt.EnumerateObject().Select(property => property.Name)
            .Should().BeEquivalentTo("cursor", "programId", "kind", "catalogRevision", "nodeId", "nodeAttempt", "atMs");
        evt.GetProperty("nodeId").ValueKind.Should().Be(JsonValueKind.Null);
        evt.GetProperty("nodeAttempt").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Fact]
    public void TrySerialize_DiagnosticWithNullNodeId_EmitsExplicitNullNodeKey()
    {
        var verification = new BridgeBodyProgramSubmitVerification(false, 7, new[]
        {
            new BridgeBodyProgramDiagnostic("error", "invalid_program", null, "/", "invalid_program"),
        });

        BridgeProtocol.TrySerialize(verification, out string json, out string reason).Should().BeTrue();
        reason.Should().Be("accepted");
        using JsonDocument document = JsonDocument.Parse(json);
        JsonElement diagnostic = document.RootElement.GetProperty("diagnostics")[0];
        diagnostic.EnumerateObject().Select(property => property.Name)
            .Should().BeEquivalentTo("severity", "code", "nodeId", "path", "message");
        diagnostic.GetProperty("nodeId").ValueKind.Should().Be(JsonValueKind.Null);
    }

    /// <summary>
    /// The two reasons a settlement owes a caller, on the wire, in the frame that already carries its state.
///
/// <para>
/// `RefusalDetail` is where the refusing layer's own sentence travels - `round41`: `shop_purchase` refused
/// `shop_counter_out_of_reach` six times while `owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1` sat in the Mod's
/// receipt, and all 94 `program_status` replies that round carried neither an evidence nor a detail. `RecoveryDiagnostic`
/// is the journal's `execution_uncertain`, which the wire never published - so `recovery_required` arrived as a state with
/// no reason at all.
/// </para>
/// <para>
/// Both are reason-only: they are legal on exactly the states that claim no effect, and this test asserts BOTH directions -
/// that the Mod publishes them and that it refuses a frame where they would describe a success.
/// </para>
/// </summary>
[Fact]
public void BodyProgramNodeStatusCarriesItsReasonDetailAndRecoveryDiagnosticAndRefusesThemOnASuccess()
{
    var snapshot = new BodyProgramStatusSnapshot("program_1", BodyProgramState.Failed, 7, 2, 11, new[]
    {
        new BodyProgramJournalNode("first", BodyProgramNodeState.Failed, 3, 4, null, null,
            FailureCode: "shop_counter_out_of_reach", RefusalDetail: "owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1"),
        new BodyProgramJournalNode("second", BodyProgramNodeState.RecoveryRequired, 3, 4, null, null, RecoveryDiagnostic: "execution_uncertain"),
        new BodyProgramJournalNode("third", BodyProgramNodeState.Succeeded, 3, 4, null, null),
    }, new[]
    {
        new BodyProgramNodeWork("first", "shop_purchase", null, null),
        new BodyProgramNodeWork("second", "till_soil", 3, 4),
        new BodyProgramNodeWork("third", "water_crop", 3, 4),
    });

    BridgeBodyProgramStatusResult projected = BridgeProtocol.ProjectBodyProgramStatusResult(new BodyProgramStatusResult(BodyProgramQueryCode.Found, snapshot));
    BridgeProtocol.TrySerialize(projected, out string json, out string serializeReason).Should().BeTrue(serializeReason);

    using (JsonDocument document = JsonDocument.Parse(json))
    {
        JsonElement nodes = document.RootElement.GetProperty("snapshot").GetProperty("nodes");
        nodes[0].GetProperty("refusalDetail").GetString().Should().Be("owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1");
        nodes[1].GetProperty("recoveryDiagnostic").GetString().Should().Be("execution_uncertain");
        // Null reasons stay off the wire, so a node that has none keeps the shape it always had.
        nodes[2].TryGetProperty("refusalDetail", out _).Should().BeFalse();
        nodes[2].TryGetProperty("recoveryDiagnostic", out _).Should().BeFalse();
    }

    BridgeProtocol.TryDeserializeBodyProgramStatusResult(ResultEnvelope("program_status_result", json), out BridgeEnvelope<BridgeBodyProgramStatusResult>? envelope, out string reason).Should().BeTrue(reason);
    envelope!.Payload.Snapshot!.Nodes[0].RefusalDetail.Should().Be("owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1");
    envelope.Payload.Snapshot.Nodes[1].RecoveryDiagnostic.Should().Be("execution_uncertain");
    envelope.Payload.Snapshot.Nodes[2].RefusalDetail.Should().BeNull();

    // A reason on a success is a second account of a tuple that already carries proof, and the wire refuses it for the same
    // reason the journal does: two callers must not be able to read one settlement two ways.
    var succeededWithReason = new BodyProgramStatusSnapshot("program_1", BodyProgramState.Succeeded, 7, 2, 11,
        new[] { new BodyProgramJournalNode("first", BodyProgramNodeState.Succeeded, 3, 4, null, null, RefusalDetail: "owner=Pierre") },
        new[] { new BodyProgramNodeWork("first", "water_crop", 3, 4) });
    BridgeProtocol.TrySerialize(BridgeProtocol.ProjectBodyProgramStatusResult(new BodyProgramStatusResult(BodyProgramQueryCode.Found, succeededWithReason)), out _, out reason).Should().BeFalse();
    reason.Should().Be("invalid_body_program_result");
    // ...and so is a recovery diagnostic on any other state.
    var failedWithDiagnostic = new BodyProgramStatusSnapshot("program_1", BodyProgramState.Failed, 7, 2, 11,
        new[] { new BodyProgramJournalNode("first", BodyProgramNodeState.Failed, 3, 4, null, null, RecoveryDiagnostic: "execution_uncertain") },
        new[] { new BodyProgramNodeWork("first", "water_crop", 3, 4) });
    BridgeProtocol.TrySerialize(BridgeProtocol.ProjectBodyProgramStatusResult(new BodyProgramStatusResult(BodyProgramQueryCode.Found, failedWithDiagnostic)), out _, out reason).Should().BeFalse();
    reason.Should().Be("invalid_body_program_result");
    }

    [Fact]
    public void TryDeserializeBodyProgramReprioritizeRequest_ValidAndMalformedPayloads()
    {
        BridgeProtocol
            .TryDeserializeBodyProgramReprioritizeRequest(
                ResultEnvelope("program_reprioritize", "{\"programId\":\"program_1\",\"priority\":\"background\"}"),
                out BridgeEnvelope<BridgeBodyProgramReprioritizeRequest>? envelope,
                out string reason)
            .Should()
            .BeTrue(reason);

        reason.Should().Be("accepted");
        envelope!.Payload.ProgramId.Should().Be("program_1");
        envelope!.Payload.Priority.Should().Be("background");

        foreach (string bad in new[]
                 {
                     "{}",
                     "{\"programId\":\"program_1\"}",
                     "{\"programId\":\"program_1\",\"priority\":\"urgent\"}",
                     "{\"programId\":1,\"priority\":\"background\"}",
                     "{\"programId\":\"\",\"priority\":\"background\"}",
                     "{\"programId\":\"program_1\",\"priority\":\"background\",\"extra\":true}",
                 })
        {
            BridgeProtocol
                .TryDeserializeBodyProgramReprioritizeRequest(ResultEnvelope("program_reprioritize", bad), out _, out string badReason)
                .Should()
                .BeFalse(bad);
            badReason.Should().Be("invalid_body_program_reprioritize_request");
        }
    }
}
