using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using System.Text;
using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Tests;
using Netcode;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE RECEIPT THE MOD PUBLISHES IS ONE PROJECTION ACROSS A PROCESS BOUNDARY, AND EVERY MEMBER OF IT SURVIVES.
///
/// <para>
/// A receipt is minted here, encoded by this side's own <see cref="BridgeProtocol"/> and read back by the same parser the
/// Host's counterpart decodes with. Two facts have to hold at once, and each catches a different defect: the ROUND TRIP
/// must be lossless field for field (a member the decoder drops is evidence the Host silently lost), and the PROJECTION
/// must carry a member for every member the model has (a member that never got a wire spelling is evidence no reader can
/// ever see it). Both are asserted from the model's own reflection rather than from a list, so a field added to
/// <see cref="BridgeReceipt"/> tomorrow is measured without an edit here.
/// </para>
///
/// <para>
/// THE BASELINE IS THE THIRD READING, and the one a diff can talk about: the exact text the product projects for one
/// known receipt, stored beside this test. It is compared literally and never rewritten on mismatch — a run that accepted
/// its own new output would be a test that cannot fail — so a change is either a deliberate edit of the baseline or a
/// defect, and the failure message prints both texts.
/// </para>
/// </summary>
public sealed class ExecutionReceiptProjectionSnapshotTests
{
    private const long ActorId = 5001L;

    private const string BaselineFileName = "ExecutionReceiptProjection.snapshot.txt";

    /// <summary>The minted identity is the one member whose value the product chooses, so the baseline holds a placeholder.</summary>
    private const string ExecutionIdPlaceholder = "<minted-execution-id>";

    [Fact]
    public void TheReceiptRoundTripsFieldForField_AndTheProjectionCarriesEveryMember()
    {
        SessionProbe probe = new();
        BridgeReceipt minted = probe.Dispatch();

        BridgeProtocol.TrySerialize(probe.Envelope(minted), out string frame, out string serializeFailure)
            .Should().BeTrue($"the product's own encoder produced this frame; refused `{serializeFailure}`");

        BridgeProtocol.TryDeserializeExecutionReceipt(frame, out BridgeEnvelope<BridgeReceipt>? decoded, out string reason)
            .Should().BeTrue($"the Host's parser must read the frame this Mod wrote; refused `{reason}`");
        decoded.Should().NotBeNull();
        BridgeReceipt carried = decoded!.Payload;

        // THE ROUND TRIP, MEMBER FOR MEMBER: both sides are projected by the same encoder, so any member the decoder
        // dropped (or rewrote) differs here, whatever its shape.
        JsonSerializer.Serialize(carried, BridgeProtocol.JsonOptions).Should().Be(
            JsonSerializer.Serialize(minted, BridgeProtocol.JsonOptions),
            "every member the Mod minted must survive the wire and come back unchanged");

        // AND EVERY MEMBER THE MODEL CARRIES HAS A WIRE MEMBER: a field with no spelling is refused here even when the
        // encode and decode sides agree with each other about leaving it out.
        using JsonDocument frameDocument = JsonDocument.Parse(frame);
        JsonElement payload = frameDocument.RootElement.GetProperty("payload");
        foreach (PropertyInfo member in typeof(BridgeReceipt).GetProperties(BindingFlags.Public | BindingFlags.Instance))
        {
            if (member.GetValue(minted) is null) continue;
            payload.TryGetProperty(CamelCase(member.Name), out _).Should().BeTrue(
                $"`{member.Name}` is set on the receipt the Mod minted, so the wire must carry `{CamelCase(member.Name)}`");
        }

        string actual = ProjectedText(probe, carried);
        string baseline = File.ReadAllText(BaselinePath());
        actual.Should().Be(
            baseline.Replace("\r\n", "\n", StringComparison.Ordinal).TrimEnd('\n'),
            $"the receipt projection is a snapshot: change {BaselineFileName} only when the change is the product's own");
    }

    /// <summary>
    /// The receipt as the wire projects it, indented and with the minted identity replaced by its placeholder: the text
    /// the baseline holds.
    /// </summary>
    private static string ProjectedText(SessionProbe probe, BridgeReceipt receipt)
    {
        BridgeProtocol.TrySerialize(probe.Envelope(receipt), out string frame, out string failure)
            .Should().BeTrue($"the product's own encoder produced this frame; refused `{failure}`");

        using JsonDocument document = JsonDocument.Parse(frame);
        JsonElement payload = document.RootElement.GetProperty("payload");
        string executionId = payload.GetProperty("executionId").GetString()!;

        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream, new JsonWriterOptions { Indented = true }))
            payload.WriteTo(writer);
        string text = Encoding.UTF8.GetString(stream.ToArray()).Replace(executionId, ExecutionIdPlaceholder, StringComparison.Ordinal);
        return text.Replace("\r\n", "\n", StringComparison.Ordinal).TrimEnd('\n');
    }

    private static string BaselinePath() =>
        TestRepositoryPaths.Resolve("integrations", "stardew", "tests", "GameBuddy.Stardew.Integration.Tests", BaselineFileName);

    private static string CamelCase(string name) =>
        char.ToLowerInvariant(name[0]) + name[1..];

    /// <summary>
    /// The real session over the real journal, dispatching one side-effect-free execution whose receipt the product mints
    /// in full. The probe body stands in for the engine's actor because a headless process has no game loop to hold one.
    /// </summary>
    private sealed class SessionProbe
    {
        private const string Token = "execution_receipt_projection_token_0123456789";
        private const string Action = "express_emote";

        private readonly Farmer actor;

        internal SessionProbe()
        {
            this.Scope = new BridgeScope("stardew", "save-receipt", "world-receipt", ActorId.ToString(CultureInfo.InvariantCulture), "companion-receipt");
            this.Publication = FarmhandCapabilityPublication.Initial(new HashSet<string>(StringComparer.Ordinal) { Action });
            this.Executions = new ExecutionManager(new DummyMonitor(), () => this.Publication);
            this.actor = ProbeActor();
            this.Executions.SetTestActorResolver(() => this.actor);
            this.Session = new BridgeSession(this.Executions, ModEntry.CreateFarmhandActionRouter(this.Executions), this.Scope, Token, () => this.Publication);
            this.Session.TryAuthenticate(1, this.Hello(), out _, out string authReason).Should().BeTrue(authReason);
        }

        internal BridgeSession Session { get; }

        internal BridgeScope Scope { get; }

        internal FarmhandCapabilityPublication Publication { get; }

        internal ExecutionManager Executions { get; }

        internal BridgeReceipt Dispatch()
        {
            var request = new BridgeExecutionRequest(
                "receipt_projection_request",
                "receipt_projection_idempotency",
                Action,
                new BridgeExecutionArgs { Emote = FarmhandActionCatalog.EmoteEnum[0] },
                0,
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
            bool dispatched = this.Session.TryExecute(1, this.Envelope(request), out BridgeEnvelope<BridgeReceipt>? response, out string reasonCode);
            dispatched.Should().BeTrue($"`{Action}` is refused `{reasonCode}`");
            response.Should().NotBeNull();
            return response!.Payload;
        }

        internal BridgeEnvelope<BridgeReceipt> Envelope(BridgeReceipt receipt) => new(
            BridgeProtocol.Version,
            "msg_receipt_projection",
            "corr_receipt_projection",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            this.Scope,
            "execution_receipt",
            receipt);

        private BridgeEnvelope<BridgeExecutionRequest> Envelope(BridgeExecutionRequest request) => new(
            BridgeProtocol.Version,
            "msg_" + request.RequestId,
            "corr_" + request.RequestId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            this.Scope,
            "execution_request",
            request);

        private BridgeEnvelope<BridgeHello> Hello() => new(
            BridgeProtocol.Version,
            "receipt_hello",
            "receipt_hello",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            this.Scope,
            "hello",
            new BridgeHello(Token));

        private static Farmer ProbeActor()
        {
            var actor = (ProbeBody)FormatterServices.GetUninitializedObject(typeof(ProbeBody));
            Set(actor, "uniqueMultiplayerID", new NetLong(ActorId));
            Set(actor, "netStamina", new NetFloat(270f));
            Set(actor, "usingTool", new NetBool(value: false));
            Set(actor, "canMove", true);
            ProbeFarmerSprite.Attach(actor);
            return actor;
        }

        private static void Set(Farmer watched, string field, object value)
        {
            FieldInfo declared = typeof(Farmer).GetField(field, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)
                ?? throw new InvalidOperationException($"the probe body has no `{field}`, which the admission reads");
            declared.SetValue(watched, value);
        }

        private sealed class ProbeBody : Farmer
        {
            private int facing = 2;

            public override bool isMoving() => false;

            public override int FacingDirection { get => this.facing; set => this.facing = value; }

            public override void faceDirection(int direction) => this.facing = direction;
        }
    }
}
