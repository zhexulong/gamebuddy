using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.IO;
using System.Linq;
using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

public sealed class WateringCanDependencyJournalGateTests
{
    private const string ProgramId = "plan_water_gate";
    private const string ProgramInputVariable = "GAMEBUDDY_WATER_DEPENDENCY_PROGRAM";

    [Fact]
    public void CompiledRefillFailureSkipsDownstreamWaterConsumers()
    {
        string? inputPath = Environment.GetEnvironmentVariable(ProgramInputVariable);
        Fixture fixture = string.IsNullOrWhiteSpace(inputPath)
            ? DefaultFixture()
            : JsonSerializer.Deserialize<Fixture>(File.ReadAllText(inputPath), new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
                ?? throw new InvalidOperationException("compiled water program input could not be read");
        FixtureNode refill = fixture.Nodes.Single(node => node.ActionId == "refill_watering_can");
        FixtureNode[] consumers = fixture.Nodes.Where(node => node.ActionId != "refill_watering_can").ToArray();
        consumers.Should().NotBeEmpty("the program carries downstream water consumers");
        foreach (FixtureNode consumer in consumers)
        {
            consumer.DependsOn.Should().Contain(
                refill.NodeId,
                $"{consumer.NodeId} ({consumer.ActionId}) must consume the refill producer {refill.NodeId}");
        }

        OpenBodyProgramJournalAuthority authority = Open(CatalogOf(fixture.Actions));
        var admission = new GrantingAdmissionTransport();
        var executor = new RefillFailingExecutor();
        var controller = new FarmhandBodyProgramController(authority, admission, executor)
        {
            Diagnostics = _ => { },
            NowMs = () => 10,
        };

        authority.Submit(CandidateOf(fixture.Nodes)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        for (int pass = 0; pass < 4; pass += 1)
            controller.Update();

        Node(authority, refill.NodeId).State.Should().Be(BodyProgramNodeState.Failed);
        foreach (FixtureNode consumer in consumers)
        {
            Node(authority, consumer.NodeId).State.Should().Be(
                BodyProgramNodeState.SkippedDependency,
                $"{consumer.NodeId} consumes water the failed refill was expected to produce");
        }
        executor.Runs.Should().Equal(
            new[] { $"{ProgramId}/{refill.NodeId}" },
            "no downstream water consumer may be dispatched after its refill dependency failed");
    }

    private static BodyProgramJournalNode Node(OpenBodyProgramJournalAuthority authority, string nodeId) =>
        authority.Status(ProgramId).Snapshot!.Nodes.Single(node => node.NodeId == nodeId);

    private static OpenBodyProgramJournalAuthority Open(BodyProgramActionCatalog catalog) =>
        OpenBodyProgramJournalAuthority.Open(new MemoryStore(), catalog, Scope(), static () => Policy(), static () => 10);

    private static BodyProgramActionCatalog CatalogOf(IReadOnlyList<FixtureAction> actions) =>
        new(1, actions.Select(action => new BodyProgramActionDescriptor(
            action.ActionId,
            1,
            action.Arguments.Select(argument => new BodyProgramArgumentDescriptor(
                argument.Name,
                ParseKind(argument.Kind),
                argument.ResolvedAtExecution)).ToArray(),
            Array.Empty<BodyProgramFactDescriptor>(),
            action.Claims.Select(claim => new BodyProgramResourceTemplateClaim(claim.Key, ParseClaimValue(claim.Value))).ToArray(),
            null,
            WatchdogMs: 1000)).ToArray());

    private static BodyProgramArgumentKind ParseKind(string kind) => kind switch
    {
        "integer" => BodyProgramArgumentKind.Integer,
        "string" => BodyProgramArgumentKind.String,
        "boolean" => BodyProgramArgumentKind.Boolean,
        _ => throw new InvalidOperationException($"unsupported fixture argument kind '{kind}'"),
    };

    private static BodyProgramResourceTemplateValue ParseClaimValue(string value) => value switch
    {
        "ScopePlayer" => BodyProgramResourceTemplateValue.ScopePlayer,
        "AnyUpgrade" => BodyProgramResourceTemplateValue.ToolAnyUpgrade,
        "BasicOnly" => BodyProgramResourceTemplateValue.ToolBasicOnly,
        _ => throw new InvalidOperationException($"unsupported fixture claim value '{value}'"),
    };

    private static ActionProgramCandidate CandidateOf(IReadOnlyList<FixtureNode> nodes) =>
        new(ProgramId, nodes.Select(node =>
            new ActionProgramCandidateNode(
                node.NodeId,
                node.ActionId,
                new ReadOnlyDictionary<string, BodyProgramRuntimeValue>(
                    node.Arguments.ToDictionary(
                        pair => pair.Key,
                        pair => new BodyProgramRuntimeValue(pair.Value.Type, pair.Value.CanonicalValue),
                        StringComparer.Ordinal)),
                node.DependsOn,
                NoBindings())
            {
                OrderedAfter = node.OrderedAfter,
            }).ToArray());

    private static Fixture DefaultFixture()
    {
        FixtureArgument[] coordinateArguments =
        {
            new("x", "integer", false),
            new("y", "integer", false),
        };
        FixtureClaim[] claims = { new("embodied_actor", "ScopePlayer") };
        return new Fixture(
            new[]
            {
                new FixtureAction("refill_watering_can", coordinateArguments, claims),
                new FixtureAction("water_crop", coordinateArguments, claims),
            },
            new[]
            {
                new FixtureNode("n01", "refill_watering_can", Arguments(60, 20), Array.Empty<string>(), Array.Empty<string>()),
                new FixtureNode("n02", "water_crop", Arguments(60, 18), new[] { "n01" }, Array.Empty<string>()),
                new FixtureNode("n03", "water_crop", Arguments(63, 18), new[] { "n01" }, new[] { "n01", "n02" }),
            });
    }

    private static IReadOnlyDictionary<string, FixtureRuntimeValue> Arguments(int x, int y) =>
        new ReadOnlyDictionary<string, FixtureRuntimeValue>(new Dictionary<string, FixtureRuntimeValue>(StringComparer.Ordinal)
        {
            ["x"] = new("integer", x.ToString(System.Globalization.CultureInfo.InvariantCulture)),
            ["y"] = new("integer", y.ToString(System.Globalization.CultureInfo.InvariantCulture)),
        });

    private static IReadOnlyDictionary<string, ActionProgramBinding> NoBindings() =>
        new ReadOnlyDictionary<string, ActionProgramBinding>(new Dictionary<string, ActionProgramBinding>(StringComparer.Ordinal));

    private static BodyProgramPolicyIdentity Policy() => new("policy-a", 1);

    private static BridgeScope Scope() => new("stardew", "save", "world", "player", "companion");

    private static HostAdmissionGrant GrantFor(NodeAdmissionChallenge challenge) => new(
        challenge.ProgramId, challenge.NodeId, challenge.NodeAttempt, challenge.AdmissionAttempt, challenge.StopEpoch, challenge.CatalogRevision,
        challenge.PolicyIdentity, challenge.ActionId, challenge.CanonicalArguments, challenge.DerivedResourceClaims, challenge.DeadlineMs,
        $"grant_{challenge.NodeId}_{challenge.NodeAttempt}", "attachment_01", "policy-a");

    private sealed class MemoryStore : IBodyProgramJournalStore
    {
        private string? value;
        public BodyProgramJournalReadResult Read() => this.value is null
            ? new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Empty, null)
            : new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Present, this.value);
        public bool TryWrite(string encodedState, string? replacedSiblingFileName = null)
        {
            this.value = encodedState;
            return true;
        }
    }

    private sealed class GrantingAdmissionTransport : IBodyProgramAdmissionTransport
    {
        private readonly List<NodeAdmissionChallenge> sent = new();
        public long AttachmentGeneration => 1;
        public string? Send(NodeAdmissionChallenge challenge)
        {
            this.sent.Add(challenge);
            return null;
        }
        public BodyNodeAdmissionResult? TryTakeResult(string programId, string nodeId, int nodeAttempt, int admissionAttempt) =>
            this.sent.SingleOrDefault(asked => asked.ProgramId == programId && asked.NodeId == nodeId
                && asked.NodeAttempt == nodeAttempt && asked.AdmissionAttempt == admissionAttempt) is { } challenge
                ? new BodyNodeAdmissionGrantedResult(GrantFor(challenge))
                : null;
    }

    private sealed class RefillFailingExecutor : IBodyProgramNodeExecutor
    {
        public List<string> Runs { get; } = new();

        public BodyProgramTerminalResult? Execute(HostAdmissionGrant grant, NodeExecutionBinding execution)
        {
            this.Runs.Add($"{grant.ProgramId}/{grant.NodeId}");
            if (grant.ActionId == "refill_watering_can")
                return new BodyProgramTerminalResult(execution, BodyProgramNodeOutcome.Failed, Array.Empty<RuntimeFact>(), null, null, null)
                {
                    FailureCode = "watering_can_refill_failed",
                    RefusalDetail = "watering_can_refill_failed",
                };
            return new BodyProgramTerminalResult(execution, BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(), "receipt_watered", "evidence_watered", "postcondition_watered");
        }
    }

    private sealed record Fixture(IReadOnlyList<FixtureAction> Actions, IReadOnlyList<FixtureNode> Nodes);
    private sealed record FixtureAction(string ActionId, IReadOnlyList<FixtureArgument> Arguments, IReadOnlyList<FixtureClaim> Claims);
    private sealed record FixtureArgument(string Name, string Kind, bool ResolvedAtExecution);
    private sealed record FixtureClaim(string Key, string Value);
    private sealed record FixtureNode(
        string NodeId,
        string ActionId,
        IReadOnlyDictionary<string, FixtureRuntimeValue> Arguments,
        IReadOnlyList<string> DependsOn,
        IReadOnlyList<string> OrderedAfter);
    private sealed record FixtureRuntimeValue(string Type, string? CanonicalValue);
}
