using System.Text.Json;
using System.Text.Json.Nodes;
using FluentAssertions;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

[Collection(TimingCases.Name)]
public sealed class BodyProgramAuthorityTests
{
    [Theory]
    [InlineData(BodyProgramJournalReadStatus.Empty, BodyProgramJournalOpenStatus.Empty)]
    [InlineData(BodyProgramJournalReadStatus.ReadFailed, BodyProgramJournalOpenStatus.PersistenceReadFailed)]
    public void OpenMapsExplicitStoreReadStatusWithoutUsingAbsenceSentinels(BodyProgramJournalReadStatus readStatus, BodyProgramJournalOpenStatus expectedStatus)
    {
        var store = new MemoryStore();
        if (readStatus == BodyProgramJournalReadStatus.ReadFailed)
        {
            store.Set("committed-old-target");
            store.ReadResult = new BodyProgramJournalReadResult(readStatus, null);
        }
        else
        {
            store.ReadResult = new BodyProgramJournalReadResult(readStatus, null);
        }

        OpenBodyProgramJournalAuthority authority = Open(store);

        authority.OpenStatus.Should().Be(expectedStatus);
        store.WriteCount.Should().Be(0);
        if (readStatus == BodyProgramJournalReadStatus.ReadFailed)
            store.Value.Should().Be("committed-old-target");
        if (expectedStatus != BodyProgramJournalOpenStatus.Empty)
            authority.Submit(Program("blocked")).Code.Should().Be(BodyProgramSubmitCode.Quarantined);
    }

    [Fact]
    public void CloseIsIdempotentAndRetainedAuthorityQueriesAndMutationsFailClosed()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        authority.Close().Should().Be(BodyProgramAuthorityLifecycleState.Closed);
        authority.Close().Should().Be(BodyProgramAuthorityLifecycleState.Closed);
        authority.LifecycleState.Should().Be(BodyProgramAuthorityLifecycleState.Closed);

        Action query = () => authority.Status("program");
        Action verify = () => authority.Verify(Program("program"));
        query.Should().Throw<ObjectDisposedException>();
        verify.Should().Throw<ObjectDisposedException>();
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Quarantined);
        authority.TryStop("program", 1).Code.Should().Be(BodyProgramControllerResultCode.RecoveryRequired);
    }

    [Fact]
    public void OpenTreatsPresentEmptyOrMalformedPayloadAsCorruptWithoutClearingIt()
    {
        foreach (string payload in new[] { string.Empty, "not-json" })
        {
            var store = new MemoryStore { ReadResult = new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Present, payload) };

            OpenBodyProgramJournalAuthority authority = Open(store);

            authority.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
            store.WriteCount.Should().Be(0);
            authority.Submit(Program("blocked")).Code.Should().Be(BodyProgramSubmitCode.Quarantined);
        }
    }

    [Fact]
    public void OpenUsesPresentPayloadForStrictDecode()
    {
        BodyProgramJournalState emptyState = new(BodyProgramJournalPersistence.SchemaVersion, Scope(), Policy(), 0, Array.Empty<BodyProgramJournalProgram>(), Array.Empty<BodyProgramJournalEvent>());
        string encoded = BodyProgramJournalPersistence.Encode(emptyState, Catalog(), Scope());
        var store = new MemoryStore { ReadResult = new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Present, encoded) };

        OpenBodyProgramJournalAuthority authority = Open(store);

        authority.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
        authority.Snapshot.Programs.Should().BeEmpty();
        store.WriteCount.Should().Be(0);
    }

    [Fact]
    public void OpenFailsClosedOnUnknownStoreReadStatus()
    {
        var store = new MemoryStore { ReadResult = new BodyProgramJournalReadResult((BodyProgramJournalReadStatus)999, "ignored") };

        OpenBodyProgramJournalAuthority authority = Open(store);

        authority.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.PersistenceReadFailed);
        authority.Submit(Program("blocked")).Code.Should().Be(BodyProgramSubmitCode.Quarantined);
        store.WriteCount.Should().Be(0);
    }

    [Fact]
    public void CodecMatchesFrozenHostCandidateShapeAndDecodesTypedArguments()
    {
        const string json = "{\"programId\":\"program\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"move_to_tile\",\"arguments\":{\"tile\":{\"type\":\"integer\",\"canonicalValue\":\"7\"}},\"dependsOn\":[],\"bindings\":{}}]}";
        ActionProgramCandidateCodec.TryDecode(json, out ActionProgramCandidate? candidate, out _).Should().BeTrue();
        Open().Verify(candidate!).Accepted.Should().BeTrue();
        ActionProgramCandidateCodec.TryDecode(json.Replace("\"7\"", "\"07\"", StringComparison.Ordinal), out _, out _).Should().BeTrue();
        ActionProgramCandidateCodec.TryDecode(json.Replace("\"7\"", "\"07\"", StringComparison.Ordinal), out ActionProgramCandidate? invalid, out _).Should().BeTrue();
        Open().Verify(invalid!).Accepted.Should().BeFalse();
        // Agent-facing candidates never carry a clock field; any deadlineMs is rejected.
        ActionProgramCandidateCodec.TryDecode(json.Replace("\"nodes\"", "\"deadlineMs\":1000,\"nodes\"", StringComparison.Ordinal), out _, out _).Should().BeFalse();
        ActionProgramCandidateCodec.TryDecode(json.Replace("\"bindings\":{}", "\"bindings\":{},\"deadlineMs\":9007199254740992", StringComparison.Ordinal), out _, out _).Should().BeFalse();
    }

    [Fact]
    public void CandidateCodecRoundTripsNonEmptyBindingUsingCanonicalCamelCaseKeys()
    {
        ActionProgramCandidate source = Program("program", twoNodes: true);
        string json = JsonSerializer.Serialize(source, new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase });

        json.Should().Contain("producerNodeId").And.NotContain("\"nodeId\":\"first\",\"factName\"");
        ActionProgramCandidateCodec.TryDecode(json, out ActionProgramCandidate? decoded, out _).Should().BeTrue();
        decoded!.Nodes.Single(node => node.NodeId == "second").Bindings["tile"]
            .Should().Be(new ActionProgramBinding("first", "arrival"));
        ActionProgramCandidateCodec.TryDecode(json.Replace("producerNodeId", "nodeId", StringComparison.Ordinal), out _, out _).Should().BeFalse();
    }

    [Fact]
    public void CandidateCodecAcceptsDestinationSelectorObjectAndRejectsScalarizedSelector()
    {
        const string json = "{\"programId\":\"program\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{\"destination\":{\"type\":\"destination_selector\",\"destination\":{\"kind\":\"label\",\"label\":\"Town\"}}},\"dependsOn\":[],\"bindings\":{}}]}";
        ActionProgramCandidateCodec.TryDecode(json, out ActionProgramCandidate? candidate, out _).Should().BeTrue();
        candidate!.Nodes.Single().Arguments["destination"].CanonicalValue.Should().BeNull();
        candidate.Nodes.Single().Arguments["destination"].Destination!.Label.Should().Be("Town");
        ActionProgramCandidateCodec.TryDecode(json.Replace("{\"kind\":\"label\",\"label\":\"Town\"}", "\"Town\"", StringComparison.Ordinal), out _, out _).Should().BeFalse();
    }

    [Fact]
    public void JournalPersistenceRoundTripsValidArrivalWithNullContextLabel()
    {
        BodyProgramActionCatalog catalog = ArrivalCatalog();
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, catalog: catalog);
        authority.Submit(ArrivalProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        authority.TryComplete(grant, TerminalSuccess(grant, ArrivalFact(grant))).IsSuccess.Should().BeTrue();

        OpenBodyProgramJournalAuthority reopened = Open(store, catalog: catalog);

        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
        using (JsonDocument persisted = JsonDocument.Parse(store.Value!))
        {
            persisted.RootElement.GetProperty("policyIdentity").EnumerateObject().Select(property => property.Name)
                .Should().BeEquivalentTo(new[] { "value", "capabilityRevision" }, options => options.WithStrictOrdering());
            persisted.RootElement.GetProperty("policyIdentity").GetProperty("value").GetString().Should().Be("policy-a");
            persisted.RootElement.GetProperty("policyIdentity").GetProperty("capabilityRevision").GetInt64().Should().Be(1);
        }
         reopened.Snapshot.PolicyIdentity.Should().Be(Policy());
         reopened.Snapshot.Programs.Single().Nodes.Single().ExecutionBinding.Should().Be(grant.ExecutionBinding);
         reopened.Snapshot.Programs.Single().Facts.Single().Values["arrival"].Arrival.Should()
             .Be(new BodyProgramDestinationArrival("destination_arrived", new BodyProgramArrivalDestination("Town", null)));
    }

    [Fact]
    public void JournalPersistenceRejectsNullDestinationAndForbiddenArrivalFields()
    {
        BodyProgramActionCatalog catalog = ArrivalCatalog();
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, catalog: catalog);
        authority.Submit(ArrivalProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        authority.TryComplete(grant, TerminalSuccess(grant, ArrivalFact(grant))).IsSuccess.Should().BeTrue();
        string valid = store.Value!;

        string[] invalidForms =
        {
            valid.Replace("\"destination\":{\"label\":\"Town\"}", "\"destination\":null", StringComparison.Ordinal),
            valid.Replace("\"arrival\":{\"reason\":\"destination_arrived\",\"destination\":{\"label\":\"Town\"}}", "\"arrival\":null", StringComparison.Ordinal),
            valid.Replace("\"destination\":{\"label\":\"Town\"}", "\"destination\":{\"label\":\"Town\",\"extra\":null}", StringComparison.Ordinal),
            valid.Replace("\"destination\":{\"label\":\"Town\"}", "\"destination\":{\"label\":\"Town\",\"ref\":\"forbidden\"}", StringComparison.Ordinal),
            valid.Replace("\"factName\":\"arrival\",\"values\"", "\"factName\":\"arrival\",\"route\":[],\"values\"", StringComparison.Ordinal),
            valid.Replace("\"factName\":\"arrival\",\"values\"", "\"factName\":\"arrival\",\"evidence\":\"forbidden\",\"values\"", StringComparison.Ordinal),
        };

        foreach (string invalid in invalidForms)
        {
            store.Set(invalid);
            Open(store, catalog: catalog).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
        }
    }

    [Fact]
    public void ActionDescriptorRejectsSelectorAsFactAndArrivalAsArgument()
    {
        Action selectorAsFact = () => _ = new BodyProgramActionCatalog(7, new[]
        {
            new BodyProgramActionDescriptor("produces_selector", 1, Array.Empty<BodyProgramArgumentDescriptor>(),
                new[] { new BodyProgramFactDescriptor("destination", BodyProgramArgumentKind.DestinationSelector) }, Array.Empty<BodyProgramResourceTemplateClaim>()),
        });
        Action arrivalAsArgument = () => _ = new BodyProgramActionCatalog(7, new[]
        {
            new BodyProgramActionDescriptor("accepts_arrival", 1,
                new[] { new BodyProgramArgumentDescriptor("arrival", BodyProgramArgumentKind.DestinationArrival) },
                Array.Empty<BodyProgramFactDescriptor>(), Array.Empty<BodyProgramResourceTemplateClaim>()),
        });

        selectorAsFact.Should().Throw<ArgumentException>();
        arrivalAsArgument.Should().Throw<ArgumentException>();
    }

    [Fact]
    public void CandidateCodecAcceptsDestinationSelectorRefAndRejectsExtraSelectorKeys()
    {
        const string reference = "dr1_AAAAAAAAAAAAAAAAAAAAAA";
        string json = $"{{\"programId\":\"program\",\"nodes\":[{{\"nodeId\":\"first\",\"actionId\":\"navigate\",\"arguments\":{{\"destination\":{{\"type\":\"destination_selector\",\"destination\":{{\"kind\":\"ref\",\"ref\":\"{reference}\"}}}}}},\"dependsOn\":[],\"bindings\":{{}}}}]}}";
        ActionProgramCandidateCodec.TryDecode(json, out ActionProgramCandidate? candidate, out _).Should().BeTrue();
        candidate!.Nodes.Single().Arguments["destination"].Destination!.Ref.Should().Be(reference);
        ActionProgramCandidateCodec.TryDecode(json.Replace("\"ref\":\"" + reference, "\"ref\":\"" + reference + "\",\"extra\":null", StringComparison.Ordinal), out _, out _).Should().BeFalse();
    }

    [Fact]
    public void VerifyIsPureWhileSubmitDurablyAcceptsAndIsIdempotent()
    {
        var store = new MemoryStore(); var authority = Open(store); ActionProgramCandidate candidate = Program("program");
        authority.Verify(candidate).Accepted.Should().BeTrue(); store.Value.Should().BeNull();
        authority.Submit(candidate).Code.Should().Be(BodyProgramSubmitCode.Accepted); store.Value.Should().NotBeNull();
        authority.Submit(candidate).Code.Should().Be(BodyProgramSubmitCode.Idempotent);
        // A candidate with a different bound argument is a distinct program.
        string other = "{\"programId\":\"program\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"move_to_tile\",\"arguments\":{\"tile\":{\"type\":\"integer\",\"canonicalValue\":\"8\"}},\"dependsOn\":[],\"bindings\":{}}]}";
        ActionProgramCandidateCodec.TryDecode(other, out ActionProgramCandidate? otherCandidate, out _).Should().BeTrue();
        authority.Submit(otherCandidate!).Code.Should().Be(BodyProgramSubmitCode.Conflict);
    }

    [Fact]
    public void FinishedJournalAdoptsTheCurrentPolicyIdentityInsteadOfBrickingTheSave()
    {
        // Measured 2026-11-26 (run 107): the stored identity belonged to an earlier catalog, every submission answered
        // `policy_identity_stale`, and the companion gave up and only spoke - she never acted at all. With nothing in flight there
        // is nothing to protect, so the identity is adopted instead of the save staying unusable for ever.
        BodyProgramPolicyIdentity policy = Policy("policy-a", 2);
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, policy: () => policy);
        authority.Submit(Program("finished")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        authority.TryStop("finished", 1).IsSuccess.Should().BeTrue();

        policy = Policy("policy-b", 2);
        BodyProgramSubmitResult adopted = authority.Submit(Program("next"));

        adopted.Code.Should().Be(BodyProgramSubmitCode.Accepted);
        authority.Snapshot.PolicyIdentity.Should().Be(policy);
    }

    [Fact]
    public void ExistingSameCandidateRejectsChangedPolicyIdentity()
    {
        BodyProgramPolicyIdentity policy = Policy("policy-a", 2);
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, policy: () => policy);
        ActionProgramCandidate candidate = Program("program");
        authority.Submit(candidate).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        policy = Policy("policy-b", 2);
        BodyProgramSubmitResult stale = authority.Submit(candidate);

        stale.Code.Should().Be(BodyProgramSubmitCode.Rejected);
        stale.Verification.Diagnostics.Should().ContainSingle(diagnostic => diagnostic.Code == "policy_identity_stale");
        authority.Status("program").Code.Should().Be(BodyProgramQueryCode.Found);
    }

    [Fact]
    public void ExistingConflictRejectsChangedPolicyIdentity()
    {
        BodyProgramPolicyIdentity policy = Policy("policy-a", 2);
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, policy: () => policy);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        policy = Policy("policy-a", 3);
        BodyProgramSubmitResult stale = authority.Submit(Program("program"));

        stale.Code.Should().Be(BodyProgramSubmitCode.Rejected);
        stale.Verification.Diagnostics.Should().ContainSingle(diagnostic => diagnostic.Code == "policy_identity_stale");
        authority.Status("program").Code.Should().Be(BodyProgramQueryCode.Found);
    }

    [Fact]
    public void ExistingSameCandidateReturnsIdempotentForExactPolicyIdentity()
    {
        BodyProgramPolicyIdentity policy = Policy("policy-a", 2);
        var authority = Open(policy: () => policy);
        ActionProgramCandidate candidate = Program("program");
        authority.Submit(candidate).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        authority.Submit(candidate).Code.Should().Be(BodyProgramSubmitCode.Idempotent);
    }

    [Fact]
    public void SubmitRejectsChangedPolicyIdentityWithoutChangingDurableState()
    {
        BodyProgramPolicyIdentity policy = Policy("policy-a", 2);
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, policy: () => policy);
        authority.Submit(Program("accepted")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        string persistedPolicy = store.Value!;

        policy = Policy("policy-b", 2);
        BodyProgramSubmitResult stale = authority.Submit(Program("stale"));

        stale.Code.Should().Be(BodyProgramSubmitCode.Rejected);
        stale.Verification.Diagnostics.Should().ContainSingle(diagnostic => diagnostic.Code == "policy_identity_stale");
        store.Value.Should().Be(persistedPolicy);
        authority.Snapshot.PolicyIdentity.Should().Be(Policy("policy-a", 2));
        authority.Status("stale").Code.Should().Be(BodyProgramQueryCode.NotFound);
    }

    [Fact]
    public void SubmitRejectsChangedPolicyRevisionAndAbaWithoutChangingDurableState()
    {
        BodyProgramPolicyIdentity policy = Policy("policy-a", 2);
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, policy: () => policy);
        authority.Submit(Program("accepted")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        string persistedPolicy = store.Value!;

        policy = Policy("policy-a", 3);
        authority.Submit(Program("revision-stale")).Code.Should().Be(BodyProgramSubmitCode.Rejected);
        policy = Policy("policy-b", 2);
        authority.Submit(Program("value-stale")).Code.Should().Be(BodyProgramSubmitCode.Rejected);
        policy = Policy("policy-a", 2);
        BodyProgramSubmitResult aba = authority.Submit(Program("aba-stale"));

        aba.Code.Should().Be(BodyProgramSubmitCode.Rejected);
        aba.Verification.Diagnostics.Should().ContainSingle(diagnostic => diagnostic.Code == "policy_identity_stale");
        store.Value.Should().Be(persistedPolicy);
        authority.Snapshot.PolicyIdentity.Should().Be(Policy("policy-a", 2));
        authority.Status("revision-stale").Code.Should().Be(BodyProgramQueryCode.NotFound);
        authority.Status("value-stale").Code.Should().Be(BodyProgramQueryCode.NotFound);
        authority.Status("aba-stale").Code.Should().Be(BodyProgramQueryCode.NotFound);
    }

    [Fact]
    public void PolicyIdentityRequiresExactValueAndRevisionAndRejectsAbaReuse()
    {
        BodyProgramPolicyIdentity policy = Policy("policy-a", 1);
        var authority = Open(policy: () => policy);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        policy = Policy("policy-b", 1);
        authority.TryConsumeHostGrant(grant).Code.Should().Be(BodyProgramControllerResultCode.PolicyIdentityStale);

        policy = Policy("policy-a", 2);
        authority.TryConsumeHostGrant(grant).Code.Should().Be(BodyProgramControllerResultCode.PolicyIdentityStale);

        policy = Policy("policy-b", 2);
        authority.TryConsumeHostGrant(grant).Code.Should().Be(BodyProgramControllerResultCode.PolicyIdentityStale);
        policy = Policy("policy-a", 1);
        authority.TryConsumeHostGrant(grant).Code.Should().Be(BodyProgramControllerResultCode.PolicyIdentityStale);
    }

    [Fact]
    public void PolicyIdentityPersistenceRejectsLegacyAndMalformedShapes()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        string persisted = store.Value!;
        store.Set(persisted.Replace("\"value\":\"policy-a\",\"capabilityRevision\":1", "\"embodimentId\":\"policy-a\",\"generation\":1", StringComparison.Ordinal));
        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);

        Action malformed = () => Open(policy: () => new BodyProgramPolicyIdentity("", 1));
        malformed.Should().Throw<ArgumentException>();
    }

    [Fact]
    public void StatusAndEventsCarryHostAddressedCatalogProjection()
    {
        var authority = Open(); authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.CatalogRevision.Should().Be(7); status.EventHighWater.Should().BeGreaterThan(0);
        BodyProgramEventsResult events = authority.Events("program", 0, 1);
        events.Events.Should().ContainSingle().Which.CatalogRevision.Should().Be(7);
        events.NextCursor.Should().Be(events.Events.Single().Cursor);
    }

    [Fact]
    public void EventsPastHighWaterProjectAndSerializeAsAnEmptyContinuationPage()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        long highWater = authority.Status("program").Snapshot!.EventHighWater;

        BodyProgramEventsResult page = authority.Events("program", highWater + 1, 1);

        page.Code.Should().Be(BodyProgramQueryCode.Found);
        page.Events.Should().BeEmpty();
        page.NextCursor.Should().Be(highWater + 1);
    }

    [Fact]
    public void DispatchAndCompletionRejectModifiedGrantDeadlineStopCatalogArgsResourcesAndPolicyAba()
    {
        BodyProgramPolicyIdentity policy = Policy(); long now = 10; var authority = Open(policy: () => policy, now: () => now);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!; HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        NodeExecutionBinding execution = Execution(grant);
        authority.TryBeginNativeDispatch(grant with { GrantId = "forged" }, execution).Code.Should().Be(BodyProgramControllerResultCode.GrantMismatch);
        authority.TryBeginNativeDispatch(grant with { DeadlineMs = 999 }, execution).Code.Should().Be(BodyProgramControllerResultCode.GrantMismatch);
        authority.TryBeginNativeDispatch(grant with { CanonicalArguments = CanonicalMap("tile", 8) }, execution).Code.Should().Be(BodyProgramControllerResultCode.GrantMismatch);
        authority.TryBeginNativeDispatch(grant with { DerivedResourceClaims = Claims("actor", "other") }, execution).Code.Should().Be(BodyProgramControllerResultCode.GrantMismatch);
        policy = Policy("policy-b", 1); authority.TryBeginNativeDispatch(grant, execution).Code.Should().Be(BodyProgramControllerResultCode.PolicyIdentityStale);
        policy = Policy("policy-a", 2); authority.TryBeginNativeDispatch(grant, execution).Code.Should().Be(BodyProgramControllerResultCode.PolicyIdentityStale);
        now = 1001; authority.TryBeginNativeDispatch(grant, execution).Code.Should().Be(BodyProgramControllerResultCode.PolicyIdentityStale);
    }

    [Fact]
    public void CompleteRejectsUndefinedOutcomeWithoutChangingRunningNodeOrJournal()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        var controller = new FarmhandBodyProgramController(authority);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = controller.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = controller.TryConsumeHostGrant(grant).Value!;
        controller.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        string journalBeforeCompletion = store.Value!;

        BodyProgramControllerResult<BodyProgramTerminalResult> result = controller.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), (BodyProgramNodeOutcome)999, Array.Empty<RuntimeFact>(), null, null, null));

        result.Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
        authority.Status("program").Snapshot!.State.Should().Be(BodyProgramState.Active);
        authority.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.Running);
        store.Value.Should().Be(journalBeforeCompletion);
    }

    [Fact]
    public void AuthorityCompleteRejectsUndefinedOutcomeWithoutChangingRunningNodeOrJournal()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        string journalBeforeCompletion = store.Value!;

        BodyProgramControllerResult<BodyProgramTerminalResult> result = authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), (BodyProgramNodeOutcome)999, Array.Empty<RuntimeFact>(), null, null, null));

        result.Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
        authority.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Empty);
        authority.OpenStatus.Should().NotBe(BodyProgramJournalOpenStatus.PersistenceWriteFailed);
        authority.Status("program").Snapshot!.State.Should().Be(BodyProgramState.Active);
        authority.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.Running);
        store.Value.Should().Be(journalBeforeCompletion);
    }

    [Theory]
    [InlineData(BodyProgramNodeOutcome.Failed)]
    [InlineData(BodyProgramNodeOutcome.Cancelled)]
    public void RestartFencesTerminalFailedOrCancelledProgramsWithAnyNonterminalSibling(BodyProgramNodeOutcome outcome)
    {
        var store = new MemoryStore(); var authority = Open(store);
        authority.Submit(Program("program", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!; HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!; authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        authority.TryComplete(grant, TerminalOutcome(grant, outcome)).IsSuccess.Should().BeTrue();

        // AN IDENTITY CHANGE IS NOT A RESTART. `policyIdentity` is minted with the capability publication, so it differs on every launch (measured 2026-11-26:
        // `attempt_policy_stale:1f0f1e89…/…` refused every write, her client answered `authority_journal_unwritable`, and the morning dispatched nothing). A journal written
        // under another identity cannot be written again, so it is set aside - and the property this test protects is that the NEXT submission is accepted, not that the
        // old program is retained for ever.
        OpenBodyProgramJournalAuthority reopened = Open(store, policy: () => Policy("policy-b", 2));
        reopened.OpenStatus.Should().NotBe(BodyProgramJournalOpenStatus.PersistenceWriteFailed);
        BodyProgramJournalPersistence.TryValidate(reopened.Snapshot, out string? restartValidationReason).Should().BeTrue(restartValidationReason);
        reopened.Submit(Program("after-restart", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted, "a new identity must not leave the journal unwritable");
        reopened.Snapshot.Programs.Select(program => program.Program.ProgramId).Should().Contain("after-restart");
    }
    /// <summary>
    /// A node that was dispatched and refused must hand the model the reason, not just the verdict.
    ///
    /// <para>
    /// Measured 2026-10-25: `exit_house` was refused `door_out_of_range` from six tiles away. The journal recorded
    /// `Failed`, the reason was discarded by the executor, and `stardew_action_program_status` answered a bare `failed`
    /// node - so the companion re-sent the same doomed node. This asserts BOTH halves: the reason survives to the status
    /// the model reads and through a reopen, AND the node still presents no proof of an effect (ADR-006 `:175`).
    /// </para>
    /// </summary>
    [Fact]
    public void AFailedNodeSurfacesItsReasonCodeWithoutPresentingProofOfAnEffect()
    {
        var store = new MemoryStore(); var authority = Open(store);
        authority.Submit(Program("program", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!; HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!; authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();

        authority.TryComplete(grant, TerminalReason(grant, BodyProgramNodeOutcome.Failed, "door_out_of_range")).IsSuccess.Should().BeTrue();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        BodyProgramJournalNode failed = status.Nodes.Single(node => node.NodeId == "first");
        failed.State.Should().Be(BodyProgramNodeState.Failed);
        failed.FailureCode.Should().Be("door_out_of_range", "the model reads this node through `stardew_action_program_status`; a reason it cannot read is no reason");
        failed.ReceiptId.Should().BeNull("a node claiming no effect must not present proof of one");
        failed.Evidence.Should().BeNull();
        failed.PostconditionVerification.Should().BeNull();

        OpenBodyProgramJournalAuthority reopened = Open(store);
        BodyProgramJournalPersistence.TryValidate(reopened.Snapshot, out string? reason).Should().BeTrue(reason);
        reopened.Snapshot.Programs.Single().Nodes.Single(node => node.NodeId == "first").FailureCode
            .Should().Be("door_out_of_range", "the reason is part of the durable node, not a transient projection");
    }

    [Fact]
    public void AFailureReasonIsRefusedWhereItWouldBeASecondClaim()
    {
        var store = new MemoryStore(); var authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!; HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!; authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();

        // A success may not also name a failure: accepting both would let a reader pick whichever it preferred.
        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(), "receipt", "evidence", "postcondition")
            { FailureCode = "door_out_of_range" })
            .Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
        // Nor may a reason that is not a code: ADR-006 is explicit that "the code is not free-form text".
        authority.TryComplete(grant, TerminalReason(grant, BodyProgramNodeOutcome.Failed, "Door Out Of Range"))
            .Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
        // Nor may an UNKNOWN outcome claim one: it settles as RecoveryRequired, whose reason is `RecoveryDiagnostic`.
        authority.TryComplete(grant, TerminalReason(grant, BodyProgramNodeOutcome.Uncertain, "door_out_of_range"))
            .Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);

        // Nothing was mutated by any of the three refusals.
        authority.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.Running);
        BodyProgramJournalPersistence.TryValidate(authority.Snapshot, out string? refusal).Should().BeTrue(refusal);
    }

     /// <summary>
     /// A refused node owes the caller the refusing layer's OWN sentence, and owes it without presenting proof of an effect.
     ///
     /// <para>
     /// Measured 2026-11-01 (`round41`): `shop_purchase` refused `shop_counter_out_of_reach` six times while the Mod's
     /// receipt held `owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1`; the model received the code alone and invented
     /// the world fact it needed. ADR-006 (`:175`) forbids EVIDENCE here, and this is not that - it is the same statement the
     /// reason code makes, one level down - so it lives in its own field instead of dissolving the ADR.
     /// </para>
     /// </summary>
     [Fact]
     public void ARefusedNodesReasonDetailSurvivesWithoutPresentingProofOfAnEffect()
     {
         var store = new MemoryStore(); var authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!; HostAdmissionGrant grant = Grant(challenge);
         grant = authority.TryConsumeHostGrant(grant).Value!; authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();

         const string detail = "owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1";
         authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Failed,
             Array.Empty<RuntimeFact>(), null, null, null)
             { FailureCode = "shop_counter_out_of_reach", RefusalDetail = detail }).IsSuccess.Should().BeTrue();

         BodyProgramJournalNode failed = authority.Status("program").Snapshot!.Nodes.Single();
         failed.State.Should().Be(BodyProgramNodeState.Failed);
         failed.RefusalDetail.Should().Be(detail, "the model reads this node; a reason it cannot read is no reason");
         failed.Evidence.Should().BeNull("a node claiming no effect must not present proof of one");
         failed.ReceiptId.Should().BeNull();
         failed.PostconditionVerification.Should().BeNull();

         OpenBodyProgramJournalAuthority reopened = Open(store);
         BodyProgramJournalPersistence.TryValidate(reopened.Snapshot, out string? reason).Should().BeTrue(reason);
         reopened.Snapshot.Programs.Single().Nodes.Single().RefusalDetail
             .Should().Be(detail, "the reason is part of the durable node, not a transient projection");
     }

     /// <summary>
     /// ...and it is refused everywhere a second account of the same tuple would be.
     ///
     /// <para>
     /// The same gate `FailureCode` and `Hint` already pass, one state over: a success proves an effect and may not also
     /// explain its absence, an undetermined outcome states its reason in `RecoveryDiagnostic`, and a detail long enough to
     /// become a payload - or carrying a control character - is not a reason any more.
     /// </para>
     /// </summary>
     [Fact]
     public void ARefusalDetailIsRefusedWhereItWouldBeASecondClaim()
     {
         var store = new MemoryStore(); var authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!; HostAdmissionGrant grant = Grant(challenge);
         grant = authority.TryConsumeHostGrant(grant).Value!; authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
         const string detail = "owner=Pierre;owner_tile=4,17";

         authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded,
                 Array.Empty<RuntimeFact>(), "receipt", "evidence", "postcondition") { RefusalDetail = detail })
             .Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
         authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Uncertain,
                 Array.Empty<RuntimeFact>(), null, null, null) { RefusalDetail = detail })
             .Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
         // A writer that bypasses the bound: the value is presented to the journal as it was built, and the journal still
         // refuses it rather than storing a detail over the bound. Nothing here may be softened into a truncation, or the
         // producer's bound would be unobservable - and a writer that skipped it would be settled RecoveryRequired.
         authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Failed,
                 Array.Empty<RuntimeFact>(), null, null, null)
                 { FailureCode = "shop_counter_out_of_reach", RefusalDetail = new string('a', BodyProgramValidation.MaximumNodeRefusalDetailLength + 1) })
             .Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
         authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Failed,
                 Array.Empty<RuntimeFact>(), null, null, null)
                 { FailureCode = "shop_counter_out_of_reach", RefusalDetail = "owner=Pierre\nradius=1" })
             .Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);

         // Nothing was mutated by any of the four refusals.
         authority.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.Running);
         BodyProgramJournalPersistence.TryValidate(authority.Snapshot, out string? refusal).Should().BeTrue(refusal);
     }

     /// <summary>
     /// THE FAMILY A NODE'S WORK CONSUMED IS PART OF THE DURABLE NODE, and it is refused where it would claim work nobody
     /// saw happen.
     ///
     /// <para>
     /// The clause `;chore=&lt;family&gt;` used to be the only statement of it, so a reader had to find it inside a string -
     /// and `host/src/fact-brief.ts` did, with `indexOf`, which turned a finished chore into `未测` whenever the string's
     /// shape moved. This is the field that lets that scan be deleted, so it has to survive the record: encoded, read back
     /// from the store, and validated on the way in. A chore is legal exactly where the node proved an effect, which is the
     /// states its `Evidence` rides.
     /// </para>
     /// </summary>
     [Fact]
     public void AChoreSurvivesTheJournalAndIsRefusedWhereItWouldBeASecondClaim()
     {
         var store = new MemoryStore(); var authority = Open(store);
         // A programme whose action declares NO output fact: a chore is the only thing under test, and a success that owed
         // a fact would fail its own provenance gate first.
         authority.Submit(NoOutputFactProgram("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!; HostAdmissionGrant grant = Grant(challenge);
         grant = authority.TryConsumeHostGrant(grant).Value!; authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();

         static BodyProgramTerminalResult settled(NodeExecutionBinding execution) => new(
             execution, BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(), "receipt-1", "evidence-1", "postcondition-1");

         // A family that is not an identifier would be a value the wire's own grammar could never carry.
         authority.TryComplete(grant, settled(Execution(grant)) with { Chore = "harvest targets" })
             .Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
         // A node that proved no effect finished no chore, so a terminal that names one there is refused rather than stored.
         authority.TryComplete(grant, TerminalReason(grant, BodyProgramNodeOutcome.Failed, "no_native_path") with { Chore = "cropTargets" })
             .Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);

         // Nothing was mutated by either refusal, and the real terminal now names the family it consumed.
         authority.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.Running);
         authority.TryComplete(grant, settled(Execution(grant)) with { Chore = "cropTargets" }).IsSuccess.Should().BeTrue();

         authority.Status("program").Snapshot!.Nodes.Single().Chore.Should().Be("cropTargets");
         OpenBodyProgramJournalAuthority reopened = Open(store);
         BodyProgramJournalPersistence.TryValidate(reopened.Snapshot, out string? reason).Should().BeTrue(reason);
         reopened.Snapshot.Programs.Single().Nodes.Single().Chore
             .Should().Be("cropTargets", "the family is part of the durable node, not a value the reader re-derives");
     }

     /// <summary>
     /// A LEGITIMATE REFUSAL DOES NOT CHANGE ITS STATE BECAUSE ITS TEXT WAS LONG.
     ///
     /// <para>
     /// Measured `round92`: `plan_703` (`move_to_tile` 71,51) and `plan_745` (`navigate_to_destination` Mountain) were
     /// refused `no_native_path` with 544 and 698 characters of route evidence. The executor carried that evidence into
     /// `RefusalDetail` verbatim, the journal refused it as `InvalidInput`, and the controller settled the node
     /// `RecoveryRequired` with `terminal_rejected_by_authority` - two ordinary refusals stopped their programs, while every
     /// shorter `no_native_path` of the run stayed an ordinary `Failed`. The bound belongs to the WRITER, and this is the
     /// chain it has to hold across: a receipt, the executor's settlement, and the journal's own write gate.
     /// </para>
     /// </summary>
     [Theory]
     [InlineData(544)]
     [InlineData(698)]
     public void ALegitimateRefusalsLongEvidenceSettlesTheNodeInsteadOfPromotingIt(int evidenceLength)
     {
         var store = new MemoryStore(); var authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!; HostAdmissionGrant grant = Grant(challenge);
         grant = authority.TryConsumeHostGrant(grant).Value!; authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();

         string evidence = RouteRefusalEvidence(evidenceLength);
         BodyProgramTerminalResult terminal = RouteReenteringBodyProgramExecutor.SettleWithoutProof(
             Execution(grant),
             new LocalExecutionReceipt("exec_1", "req_1", ExecutionState.Rejected, "no_native_path", 7, evidence, ActionId: "move_to_tile"),
             BodyProgramNodeOutcome.Failed);

         authority.TryComplete(grant, terminal).IsSuccess.Should().BeTrue(
             "the journal's acceptance gate is what turns a long reason into `RecoveryRequired`; the writer owes it a detail it can store");

         BodyProgramJournalNode node = authority.Status("program").Snapshot!.Nodes.Single();
         node.State.Should().Be(BodyProgramNodeState.Failed, "a refused route is a refuted node, not an unknown one");
         node.RecoveryDiagnostic.Should().BeNull("nothing about this dispatch is unknown");
         node.FailureCode.Should().Be("no_native_path");
         node.Evidence.Should().BeNull();
         BodyProgramValidation.IsValidRefusalDetail(node.RefusalDetail).Should().BeTrue(
             $"the stored detail is bounded: {evidenceLength} characters of evidence became "
             + $"{(node.RefusalDetail is null ? "null" : node.RefusalDetail.Length.ToString(System.Globalization.CultureInfo.InvariantCulture))}");
         authority.OpenStatus.Should().NotBe(
             BodyProgramJournalOpenStatus.RecoveryRequired,
             "round92's cost was that two ordinary refusals left the scope's program routes answering `quarantined`; a refusal that settles stores a reason, it does not report an unknown dispatch");
         BodyProgramJournalPersistence.TryValidate(authority.Snapshot, out string? reason).Should().BeTrue(reason);
     }

     /// <summary>The route evidence `no_native_path` composes, at the exact length `round92` measured.</summary>
     private static string RouteRefusalEvidence(int length)
     {
         var evidence = new System.Text.StringBuilder(
             "from=71,49;to=71,51;component_tiles=19;target_enclosed=true;route_exists_cardinal=false;closest=71,50;closest_distance=1;blocked_by:stone@71,50",
             length + 64);
         for (int tile = 0; evidence.Length < length; tile += 1)
             evidence.Append(System.Globalization.CultureInfo.InvariantCulture, $";component_tile={tile},51");
         return evidence.ToString()[..length];
     }

     [Fact]
     public void ReopenRejectsPersistedFactWithTamperedOutputKind()    {
        var store = new MemoryStore(); var authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!; HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!; authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        authority.TryComplete(grant, TerminalSuccess(grant, Fact(grant))).IsSuccess.Should().BeTrue();

        store.Set(store.Value!.Replace("\"factName\":\"arrival\",\"values\":{\"arrival\":{\"kind\":1", "\"factName\":\"arrival\",\"values\":{\"arrival\":{\"kind\":2", StringComparison.Ordinal));
        OpenBodyProgramJournalAuthority? reopened = null;
        Action reopen = () => reopened = Open(store);
        reopen.Should().NotThrow();
        reopened!.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
    }

    [Fact]
    public void CandidateVerifierRejectsDuplicateDependencyIds()
    {
        ActionProgramCandidate candidate = new("program", new[]
        {
            new ActionProgramCandidateNode("first", "move_to_tile", RuntimeMap("tile", 7), Array.Empty<string>(), Bindings()),
            new ActionProgramCandidateNode("second", "till_soil", RuntimeMap("tile", 8), new[] { "first", "first" }, Bindings()),
        });

        BodyProgramVerificationReport verification = Open().Verify(candidate);

        verification.Accepted.Should().BeFalse();
        verification.Diagnostics.Should().ContainSingle(diagnostic => diagnostic.Code == "invalid_dependency" && diagnostic.NodeId == "second");
    }

    [Fact]
    public void ProjectedLiveVerifiedWeedNodeProgramIsAcceptedWithItsToolSlot()
    {
        BodyProgramActionCatalog catalog = FarmhandBodyProgramCatalogProjection.Create().Catalog!;
        ActionProgramCandidate candidate = new("weed_clear_a", new[]
        {
            new ActionProgramCandidateNode("first", "cut_weeds", WeedArguments(), Array.Empty<string>(), Bindings()),
        });

        BodyProgramVerificationReport verification = Open(catalog: catalog).Verify(candidate);

        verification.Accepted.Should().BeTrue();
        verification.CatalogRevision.Should().Be(catalog.Revision);
    }

    /// <summary>
    /// The whole path, not just the projection: a program node for the tool-family `cut_weeds` must verify, derive a
    /// `tool:scythe` resource claim VERBATIM, submit, durably persist through the journal's own round trip, and reopen
    /// intact. Before the tool claim was translated the projection refused the action outright; before the derived
    /// claim and the journal key rule were taught the namespaced shape it verified and then THREW on submit, which is
    /// the "looks registered, cannot be called" defect this test exists to keep closed.
    /// </summary>
    [Fact]
    public void ProjectedWeedNodeVerifiesDerivesPersistsAndReopensWithItsToolClaim()
    {
        BodyProgramActionCatalog catalog = FarmhandBodyProgramCatalogProjection.Create().Catalog!;
        ActionProgramCandidate candidate = new("weed_clear_a", new[]
        {
            new ActionProgramCandidateNode("first", "cut_weeds", WeedArguments(), Array.Empty<string>(), Bindings()),
        });
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, catalog: catalog);

        BodyProgramVerificationReport verification = authority.Verify(candidate);
        verification.Accepted.Should().BeTrue();

        BodyProgramSubmitResult submitted = authority.Submit(candidate);
        submitted.Code.Should().Be(BodyProgramSubmitCode.Accepted);
        store.Value.Should().NotBeNull();

        // The derived value is the SAME string the surface declares - no re-spelling, no second vocabulary - and it
        // survives the journal's decode because the namespaced key shape is the one the claim map admits.
        BodyProgramJournalPersistence.TryDecode(store.Value!, catalog, Scope(), out BodyProgramJournalState? decoded).Should().BeTrue();
        decoded!.Programs.Single().Program.Nodes.Single().DerivedResourceClaims.Should().Contain("tool:scythe", "tool:scythe");

        store.Set(store.Value!);
        OpenBodyProgramJournalAuthority reopened = Open(store, catalog: catalog);
        // A program with pending work fences to RecoveryRequired on reopen - that is the ordinary restart state, not a
        // refusal. What this asserts is that the journal DOES decode and reopen it at all, key and value intact.
        reopened.OpenStatus.Should().NotBe(BodyProgramJournalOpenStatus.Corrupt);
        reopened.Snapshot.Programs.Single().Program.Nodes.Single().DerivedResourceClaims.Should().Contain("tool:scythe", "tool:scythe");
    }

    /// <summary>
    /// THE DECLARATION IS THE ONE THAT DECIDES, AND THIS IS ITS READING AT THE JOURNAL'S DOOR.
    ///
    /// <para>
    /// <c>cut_weeds</c> declares both <c>slot</c> and <c>expectedTargetId</c> resolved at execution, so a node that names
    /// neither is a complete node: the handler takes the slot its own <c>tool:scythe</c> claim selects and mints the
    /// weed's identity from the tile at the moment it swings. This used to assert the opposite - a `cut_weeds` node without
    /// a slot was `invalid_arguments:cut_weeds` - which made the surface's own permission unexecutable and left a plan over a
    /// tile the submit-moment snapshot holds no row for impossible to write.
    /// </para>
    /// <para>
    /// AND A NODE THE DECLARATION STILL BOUNDS IS REFUSED BY THE SAME CODE PATH: `y` is required on every tile action, so
    /// dropping it is what that diagnostic is for - the assertion below would pass on a verifier that refused everything,
    /// which is why the accepted case sits beside it.
    /// </para>
    /// </summary>
    [Fact]
    public void ProjectedWeedNodeWithNeitherItsToolSlotNorItsIdentityIsAdmittedAndOneThatDropsItsTileIsRefused()
    {
        BodyProgramActionCatalog catalog = FarmhandBodyProgramCatalogProjection.Create().Catalog!;
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, catalog: catalog);

        ActionProgramCandidate complete = new("weed_clear_a", new[]
        {
            new ActionProgramCandidateNode("first", "cut_weeds", WeedArguments(withSlot: false, withTargetId: false), Array.Empty<string>(), Bindings()),
        });
        authority.Verify(complete).Accepted.Should().BeTrue(
            "the row declares both readings resolved at execution, so a node carrying only the tile is complete");

        Dictionary<string, BodyProgramRuntimeValue> withoutY = new(StringComparer.Ordinal)
        {
            ["x"] = new("integer", "20"),
        };
        ActionProgramCandidate incomplete = new("weed_clear_b", new[]
        {
            new ActionProgramCandidateNode("first", "cut_weeds", withoutY, Array.Empty<string>(), Bindings()),
        });

        BodyProgramVerificationReport verification = authority.Verify(incomplete);

        verification.Accepted.Should().BeFalse();
        BodyProgramDiagnostic diagnostic = verification.Diagnostics.Should().ContainSingle().Subject;
        diagnostic.Code.Should().Be("invalid_arguments:cut_weeds");
        diagnostic.NodeId.Should().Be("first");
        diagnostic.Message.Should().Contain("y", "the diagnostic names the argument the row still requires");
        BridgeProtocol.IsReasonCode(diagnostic.Code).Should().BeTrue();
    }

    /// <summary>
    /// A precondition refusal must tell the caller WHICH node failed and WHY, the way the argument refusals already do:
    /// the caller fixed a missing `expectedQualifiedItemId` in one attempt because `invalid_arguments` named the node,
    /// the missing argument and its path, while a bare precondition code left it unable to tell whether to fix, retry
    /// or abandon. So the five fields are asserted here on a known bad precondition (the declared `y` is absent).
    /// </summary>
    [Fact]
    public void PreconditionRefusalNamesTheNodeTheReasonAndTheDeclaredVersusSuppliedArguments()
    {
        BodyProgramActionCatalog catalog = FarmhandBodyProgramCatalogProjection.Create().Catalog!;
        ActionProgramCandidate candidate = new("mow_a", new[]
        {
            new ActionProgramCandidateNode("first", "move_to_tile", RuntimeMap("x", 7), Array.Empty<string>(), Bindings()),
        });

        BodyProgramVerificationReport verification = Open(catalog: catalog).Verify(candidate);

        verification.Accepted.Should().BeFalse();
        BodyProgramDiagnostic diagnostic = verification.Diagnostics.Should().ContainSingle().Subject;
        diagnostic.NodeId.Should().Be("first");
        diagnostic.Code.Should().Be("invalid_arguments:move_to_tile");
        diagnostic.FailedPrecondition.Should().Be(BodyProgramFailedPrecondition.ArgumentShape);
        diagnostic.Expected.Should().Contain("x").And.Contain("y");
        diagnostic.Actual.Should().Contain("x").And.Contain("missing=y");
        diagnostic.Path.Should().Be("/nodes/0/arguments");
        // The cause still reaches a reader through the wire's one free-text field, because its exact-key boundary
        // cannot carry three more keys without making every refusal unreadable to a reader that predates them.
        diagnostic.WireMessage.Should().Contain($"failed_precondition={BodyProgramFailedPrecondition.ArgumentShape}")
            .And.Contain("expected=").And.Contain("actual=");
    }

    [Fact]
    public void CandidateVerifierNamesTheActionThatCannotBeGrouped()
    {
        ActionProgramCandidate candidate = new("program", new[]
        {
            new ActionProgramCandidateNode("first", "cut_weeds", WeedArguments(), Array.Empty<string>(), Bindings()),
        });

        BodyProgramVerificationReport verification = Open().Verify(candidate);

        verification.Accepted.Should().BeFalse();
        BodyProgramDiagnostic diagnostic = verification.Diagnostics.Single(item => item.Code == "unknown_action:cut_weeds");
        diagnostic.NodeId.Should().Be("first");
        diagnostic.Message.Should().Contain("single action");
        BridgeProtocol.IsReasonCode(diagnostic.Code).Should().BeTrue();
    }

    [Fact]
    public void VerifierKeepsAnUnwireableActionIdOutOfTheReasonCode()
    {
        ActionProgramCandidate candidate = new("program", new[]
        {
            new ActionProgramCandidateNode("first", "Cut_Weeds", WeedArguments(), Array.Empty<string>(), Bindings()),
        });

        BodyProgramVerificationReport verification = Open().Verify(candidate);

        BodyProgramDiagnostic diagnostic = verification.Diagnostics.Single(item => item.Code == "unknown_action");
        diagnostic.Message.Should().Contain("Cut_Weeds");
        BridgeProtocol.IsReasonCode(diagnostic.Code).Should().BeTrue();
    }

    [Fact]
    public void ReopenRejectsPersistedDuplicateDependencyId()
    {
        var store = new MemoryStore();
        Open(store).Submit(OrderedConflictingProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        store.Set(store.Value!.Replace("\"dependsOn\":[\"first\"]", "\"dependsOn\":[\"first\",\"first\"]", StringComparison.Ordinal));

        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
    }

    [Fact]
    public void ReopenRejectsPersistedUnorderedResourceConflict()
    {
        var store = new MemoryStore();
        Open(store).Submit(OrderedConflictingProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        store.Set(store.Value!.Replace("\"dependsOn\":[\"first\"]", "\"dependsOn\":[]", StringComparison.Ordinal));

        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
    }

    [Fact]
    public void CandidateCodecRejectsAgentAuthoredDeadlineField()
    {
        string withDeadline = "{\"programId\":\"program\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"move_to_tile\",\"arguments\":{\"tile\":{\"type\":\"integer\",\"canonicalValue\":\"7\"}},\"dependsOn\":[],\"bindings\":{},\"deadlineMs\":9007199254740992}]}";
        ActionProgramCandidateCodec.TryDecode(withDeadline, out _, out _).Should().BeFalse();
        // The descriptor/Mod derives the watchdog deadline at admission time;
        // a candidate without any clock field is the only accepted shape.
        string clean = "{\"programId\":\"program\",\"nodes\":[{\"nodeId\":\"first\",\"actionId\":\"move_to_tile\",\"arguments\":{\"tile\":{\"type\":\"integer\",\"canonicalValue\":\"7\"}},\"dependsOn\":[],\"bindings\":{}}]}";
        ActionProgramCandidateCodec.TryDecode(clean, out ActionProgramCandidate? candidate, out _).Should().BeTrue();
        Open().Verify(candidate!).Accepted.Should().BeTrue();
    }

    [Fact]
    public void CandidateCodecDoesNotApplyBodyProgramSpecificSizeCap()
    {
        BodyProgramArgumentDescriptor[] arguments = Enumerable.Range(0, 32).Select(index => new BodyProgramArgumentDescriptor($"arg{index:D2}", BodyProgramArgumentKind.String)).ToArray();
        BodyProgramActionCatalog catalog = new(7, new[] { new BodyProgramActionDescriptor("large_action", 1, arguments, Array.Empty<BodyProgramFactDescriptor>(), Array.Empty<BodyProgramResourceTemplateClaim>()) });
        IReadOnlyDictionary<string, BodyProgramRuntimeValue> values = arguments.ToDictionary(argument => argument.Name, _ => new BodyProgramRuntimeValue("string", new string('x', 400)), StringComparer.Ordinal);
        ActionProgramCandidate source = new("program", new[] { new ActionProgramCandidateNode("first", "large_action", values, Array.Empty<string>(), Bindings()) });
        string json = JsonSerializer.Serialize(source, new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase });

        System.Text.Encoding.UTF8.GetByteCount(json).Should().BeGreaterThan(12 * 1024);
        ActionProgramCandidateCodec.TryDecode(json, out ActionProgramCandidate? decoded, out _).Should().BeTrue();
        Open(catalog: catalog).Verify(decoded!).Accepted.Should().BeTrue();
    }

    [Fact]
    public void ReopenRejectsMalformedDescriptorMapsFactsBindingsAndTopologyWithoutThrowing()
    {
        Action invalidTemplate = () => _ = new BodyProgramActionCatalog(7, new[] { new BodyProgramActionDescriptor("move_to_tile", 1, new[] { new BodyProgramArgumentDescriptor("tile", BodyProgramArgumentKind.Integer) }, Array.Empty<BodyProgramFactDescriptor>(), new[] { new BodyProgramResourceTemplateClaim("actor", BodyProgramResourceTemplateValue.ScopePlayer), new BodyProgramResourceTemplateClaim("actor", BodyProgramResourceTemplateValue.ActionId) }) });
        invalidTemplate.Should().Throw<ArgumentException>();
        var store = new MemoryStore(); var authority = Open(store); authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        string corrupt = store.Value!.Replace("\"canonicalValue\":\"7\"", "\"canonicalValue\":\"07\"", StringComparison.Ordinal);
        store.Set(corrupt);
        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
    }

    [Fact]
    public void ExecutionBindingExactLinksProgramIdNodeAttemptAndIsPersistedOnRunningNode()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        NodeExecutionBinding execution = Execution(grant);
        authority.TryBeginNativeDispatch(grant, execution).IsSuccess.Should().BeTrue();
        authority.Status("program").Snapshot!.Nodes.Single().ExecutionBinding.Should().Be(execution);
        BodyProgramJournalState persisted = BodyProgramJournalPersistence.FreezeState(authority.Snapshot);
        persisted.Programs.Single().Nodes.Single().ExecutionBinding.Should().Be(execution);
        using JsonDocument document = JsonDocument.Parse(store.Value!);
        JsonElement binding = document.RootElement.GetProperty("programs")[0].GetProperty("nodes")[0].GetProperty("executionBinding");
        binding.GetProperty("programId").GetString().Should().Be(execution.ProgramId);
        binding.GetProperty("nodeId").GetString().Should().Be(execution.NodeId);
        binding.GetProperty("nodeAttempt").GetInt32().Should().Be(execution.NodeAttempt);
        binding.GetProperty("requestId").GetString().Should().Be(execution.RequestId);
        binding.GetProperty("idempotencyKey").GetString().Should().Be(execution.IdempotencyKey);
        binding.GetProperty("executionId").GetString().Should().Be(execution.ExecutionId);
    }

    [Fact]
    public void DispatchRejectsExecutionBindingWithMismatchedNodeAttempt()
    {
        var authority = Open();
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        NodeExecutionBinding mismatched = new(grant.ProgramId, grant.NodeId, grant.NodeAttempt + 1, "request-1", "idem-1", "exec-1");
        authority.TryBeginNativeDispatch(grant, mismatched).Code.Should().Be(BodyProgramControllerResultCode.ExecutionBindingMismatch);
    }

    [Fact]
    public void CompletionRejectsExecutionBindingNotEqualToDispatchBinding()
    {
        var authority = Open();
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        NodeExecutionBinding different = new(grant.ProgramId, grant.NodeId, grant.NodeAttempt, "other-request", "other-idem", "other-exec");
        authority.TryComplete(grant, new BodyProgramTerminalResult(different, BodyProgramNodeOutcome.Succeeded, new[] { Fact(grant) }, "receipt", "evidence", "postcondition")).Code.Should().Be(BodyProgramControllerResultCode.ExecutionBindingMismatch);
    }

    [Fact]
    public void CompletionRejectsGrantMissingExecutionBindingWithoutChangingRunningNodeOrJournal()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        string journalBeforeCompletion = store.Value!;

        HostAdmissionGrant forgedGrant = grant with { ExecutionBinding = null };
        BodyProgramControllerResult<BodyProgramTerminalResult> result = authority.TryComplete(
            forgedGrant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, new[] { Fact(grant) }, "receipt", "evidence", "postcondition"));

        result.Code.Should().Be(BodyProgramControllerResultCode.ExecutionBindingMismatch);
        authority.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.Running);
        store.Value.Should().Be(journalBeforeCompletion);
    }

    [Fact]
    public void CompletionRejectsGrantWithAlteredExecutionBindingWithoutChangingRunningNodeOrJournal()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        string journalBeforeCompletion = store.Value!;

        NodeExecutionBinding altered = new(grant.ProgramId, grant.NodeId, grant.NodeAttempt, "altered-request", "altered-idempotency", "altered-execution");
        HostAdmissionGrant forgedGrant = grant with { ExecutionBinding = altered };
        BodyProgramControllerResult<BodyProgramTerminalResult> result = authority.TryComplete(
            forgedGrant, new BodyProgramTerminalResult(altered, BodyProgramNodeOutcome.Succeeded, new[] { Fact(grant) }, "receipt", "evidence", "postcondition"));

        result.Code.Should().Be(BodyProgramControllerResultCode.ExecutionBindingMismatch);
        authority.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.Running);
        store.Value.Should().Be(journalBeforeCompletion);
    }

    [Fact]
    public void SuccessRequiresNonemptyEvidenceReceiptAndPostconditionVerification()
    {
        var authority = Open();
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        RuntimeFact fact = Fact(grant);
        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, new[] { fact }, null, "evidence", "postcondition")).Code.Should().Be(BodyProgramControllerResultCode.TerminalProofMissing);
        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, new[] { fact }, "receipt", null, "postcondition")).Code.Should().Be(BodyProgramControllerResultCode.TerminalProofMissing);
        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, new[] { fact }, "receipt", "evidence", null)).Code.Should().Be(BodyProgramControllerResultCode.TerminalProofMissing);
    }

    [Fact]
    public void SuccessRequiresNonemptyFactWithValidProvenance()
    {
        var authority = Open();
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(), "receipt", "evidence", "postcondition")).Code.Should().Be(BodyProgramControllerResultCode.FactProvenanceMismatch);
    }

    [Fact]
    public void SuccessRequiresAnExactDescriptorFactSetAndPersistsEveryFact()
    {
        BodyProgramActionCatalog catalog = MultiFactCatalog();
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, catalog: catalog);
        authority.Submit(MultiFactProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();

        RuntimeFact first = new(grant.ProgramId, grant.NodeId, grant.NodeAttempt, "count", CanonicalMap("count", 7));
        RuntimeFact second = new(grant.ProgramId, grant.NodeId, grant.NodeAttempt, "ready", CanonicalBooleanMap("ready", true));
        RuntimeFact extra = new(grant.ProgramId, grant.NodeId, grant.NodeAttempt, "extra", CanonicalMap("extra", 7));
        RuntimeFact wrongKind = second with { Values = CanonicalMap("ready", 7) };
        RuntimeFact wrongAttempt = second with { NodeAttempt = grant.NodeAttempt + 1 };

        foreach (IReadOnlyList<RuntimeFact> invalid in new IReadOnlyList<RuntimeFact>[] { Array.Empty<RuntimeFact>(), new[] { first }, new[] { first, first }, new[] { first, second, extra }, new[] { first, wrongKind }, new[] { first, wrongAttempt } })
            authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, invalid, "receipt", "evidence", "postcondition"))
                .Code.Should().Be(BodyProgramControllerResultCode.FactProvenanceMismatch);

        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, new[] { first, second }, "receipt", "evidence", "postcondition"))
            .IsSuccess.Should().BeTrue();
        authority.Snapshot.Programs.Single().State.Should().Be(BodyProgramState.Succeeded);
        authority.Snapshot.Programs.Single().Facts.Should().BeEquivalentTo(new[] { first, second }, options => options.WithStrictOrdering());
        Open(store, catalog: catalog).Snapshot.Programs.Single().Facts.Should().BeEquivalentTo(new[] { first, second }, options => options.WithStrictOrdering());
    }

    [Fact]
    public void SuccessWithoutDeclaredOutputFactsRequiresProofButAllowsNoFact()
    {
        var authority = Open();
        authority.Submit(NoOutputFactProgram("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();

        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(), null, "evidence", "postcondition"))
            .Code.Should().Be(BodyProgramControllerResultCode.TerminalProofMissing);
        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(), "receipt", "evidence", "postcondition"))
            .IsSuccess.Should().BeTrue();

        BodyProgramJournalProgram program = authority.Snapshot.Programs.Single();
        program.State.Should().Be(BodyProgramState.Succeeded);
        program.Nodes.Single().State.Should().Be(BodyProgramNodeState.Succeeded);
        program.Facts.Should().BeEmpty();
    }

    [Fact]
    public void SuccessWithoutDeclaredOutputFactsRejectsFact()
    {
        var authority = Open();
        authority.Submit(NoOutputFactProgram("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();

        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Succeeded, new[] { Fact(grant) }, "receipt", "evidence", "postcondition"))
            .Code.Should().Be(BodyProgramControllerResultCode.FactProvenanceMismatch);
    }

    [Fact]
    public void NonSuccessOutcomeRejectsFactReceiptEvidenceAndPostcondition()
    {
        var authority = Open();
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        RuntimeFact fact = Fact(grant);
        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Failed, new[] { fact }, null, null, null)).Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Failed, Array.Empty<RuntimeFact>(), "receipt", null, null)).Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
        authority.TryComplete(grant, new BodyProgramTerminalResult(Execution(grant), BodyProgramNodeOutcome.Cancelled, Array.Empty<RuntimeFact>(), null, "evidence", null)).Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
    }

    [Fact]
    public void UncertainOutcomeTransitionsToRecoveryRequiredWithoutFactOrProof()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        NodeExecutionBinding execution = Execution(grant);
        authority.TryBeginNativeDispatch(grant, execution).IsSuccess.Should().BeTrue();
        authority.TryComplete(grant, TerminalOutcome(grant, BodyProgramNodeOutcome.Uncertain)).IsSuccess.Should().BeTrue();
        BodyProgramJournalProgram program = authority.Snapshot.Programs.Single();
        program.State.Should().Be(BodyProgramState.RecoveryRequired);
        BodyProgramJournalNode uncertain = program.Nodes.Single(node => node.NodeId == "first");
        uncertain.State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        uncertain.GrantId.Should().BeNull();
        uncertain.ExecutionBinding.Should().Be(execution);
        uncertain.CanonicalBoundArguments.Should().NotBeNull();
        uncertain.AttemptPolicyIdentity.Should().Be(Policy());
        uncertain.ClaimOwnership.Should().NotBeNull();
        uncertain.ReceiptId.Should().BeNull();
        uncertain.Evidence.Should().BeNull();
        uncertain.PostconditionVerification.Should().BeNull();
        uncertain.RecoveryDiagnostic.Should().Be("execution_uncertain");
        program.Nodes.Single(node => node.NodeId == "second").State.Should().Be(BodyProgramNodeState.Pending);
        program.Facts.Should().BeEmpty();

        OpenBodyProgramJournalAuthority reopened = Open(store);
        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
        BodyProgramJournalNode persisted = reopened.Snapshot.Programs.Single().Nodes.Single(node => node.NodeId == "first");
        persisted.ExecutionBinding.Should().Be(execution);
        persisted.CanonicalBoundArguments.Should().BeEquivalentTo(uncertain.CanonicalBoundArguments);
        persisted.AttemptPolicyIdentity.Should().Be(Policy());
        persisted.ClaimOwnership.Should().BeEquivalentTo(uncertain.ClaimOwnership);
    }

      [Fact]
      public void ReopenRejectsRecoveryRequiredNodeWithZeroAttempt()
      {
          var store = new MemoryStore();
          string valid = PersistRecoveryRequiredState(store);

          OpenBodyProgramJournalAuthority reopened = Open(store);
          reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
          BodyProgramJournalPersistence.TryValidate(reopened.Snapshot, out string? reason).Should().BeTrue(reason);

          store.Set(MutatePersistedNode(valid, node => node["nodeAttempt"] = 0));

          Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
      }

      [Theory]
      [InlineData("receiptId")]
      [InlineData("evidence")]
      [InlineData("postconditionVerification")]
      [InlineData("grantId")]
      public void ReopenRejectsRecoveryRequiredNodeWithTerminalProofOrGrant(string propertyName)
      {
          var store = new MemoryStore();
          string valid = PersistRecoveryRequiredState(store);
          Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);

          store.Set(MutatePersistedNode(valid, node => node[propertyName] = "forged"));

          Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
      }

      [Theory]
      [InlineData(BodyProgramNodeState.HostAdmitted)]
      [InlineData(BodyProgramNodeState.Running)]
      public void ReopenRejectsRecoveryRequiredProgramWithExecutableNodeResidue(BodyProgramNodeState executableState)
      {
          var store = new MemoryStore();
          string valid = PersistRecoveryRequiredState(store);
          Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);

          store.Set(MutatePersistedNode(valid, node =>
          {
              node["state"] = (int)executableState;
              node["grantId"] = "grant";
              node["recoveryDiagnostic"] = null;
          }));

          Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
      }

      [Fact]
      public void FailedTerminalPreservesExecutionLineageAfterReopen()
     {
         var store = new MemoryStore();
         OpenBodyProgramJournalAuthority authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
         HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
         NodeExecutionBinding execution = Execution(grant);
         authority.TryBeginNativeDispatch(grant, execution).IsSuccess.Should().BeTrue();

         authority.TryComplete(grant, TerminalOutcome(grant, BodyProgramNodeOutcome.Failed)).IsSuccess.Should().BeTrue();

         BodyProgramJournalNode failed = authority.Snapshot.Programs.Single().Nodes.Single();
         failed.State.Should().Be(BodyProgramNodeState.Failed);
         failed.NodeAttempt.Should().Be(1);
         failed.GrantId.Should().BeNull();
         failed.ExecutionBinding.Should().Be(execution);
         failed.ReceiptId.Should().BeNull();
         failed.Evidence.Should().BeNull();
         failed.PostconditionVerification.Should().BeNull();
         OpenBodyProgramJournalAuthority reopened = Open(store);
         reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
         reopened.Snapshot.Programs.Single().Nodes.Single().ExecutionBinding.Should().Be(execution);
     }

     [Fact]
     public void CancelledBoundTerminalPreservesExecutionLineageAfterReopen()
     {
         var store = new MemoryStore();
         OpenBodyProgramJournalAuthority authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
         HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
         NodeExecutionBinding execution = Execution(grant);
         authority.TryBeginNativeDispatch(grant, execution).IsSuccess.Should().BeTrue();

         authority.TryComplete(grant, TerminalOutcome(grant, BodyProgramNodeOutcome.Cancelled)).IsSuccess.Should().BeTrue();

         BodyProgramJournalNode cancelled = authority.Snapshot.Programs.Single().Nodes.Single();
         cancelled.State.Should().Be(BodyProgramNodeState.Cancelled);
         cancelled.GrantId.Should().BeNull();
         cancelled.ExecutionBinding.Should().Be(execution);
         OpenBodyProgramJournalAuthority reopened = Open(store);
         reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
         reopened.Snapshot.Programs.Single().Nodes.Single().ExecutionBinding.Should().Be(execution);
     }

     /// <summary>
     /// The stamp on an event is the moment the event happened, and the test can tell that apart from the moment the
     /// reader arrived: the reader waits, so a stamp taken at read (or at encode, or at projection) time is hundreds of
     /// milliseconds later than the dispatch it claims to describe. This is the whole point of the field - a receipt
     /// that carried the reader's clock measures the bridge instead of the game.
     /// </summary>
     [Fact]
     public void EventStampIsTheMomentTheEffectWasDispatchedOrSettledNotTheMomentItWasRead()
     {
         const int ReadGapMs = 250;
         var store = new MemoryStore();
         OpenBodyProgramJournalAuthority authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
         HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
         NodeExecutionBinding execution = Execution(grant);

         long beforeDispatch = BodyProgramJournalClock.ElapsedMs;
         authority.TryBeginNativeDispatch(grant, execution).IsSuccess.Should().BeTrue();
         long afterDispatch = BodyProgramJournalClock.ElapsedMs;

         authority.TryComplete(grant, TerminalSuccess(grant, Fact(grant))).IsSuccess.Should().BeTrue();
         long afterSettle = BodyProgramJournalClock.ElapsedMs;

         // The reader arrives later than the events it reads. Any implementation that stamped on the way OUT - at
         // Events(), at Encode(), at the wire projection - would answer with this moment instead.
         Thread.Sleep(ReadGapMs);
         long readMoment = BodyProgramJournalClock.ElapsedMs;
         BodyProgramJournalEvent[] events = authority.Events("program", 0, 32).Events.ToArray();

         BodyProgramJournalEvent dispatched = events.Single(@event => @event.Kind == "native_dispatch");
         BodyProgramJournalEvent settled = events.Single(@event => @event.Kind == "node_completed");
         dispatched.AtMs.Should().BeInRange(beforeDispatch, afterDispatch, "the dispatch is stamped where it is dispatched");
         settled.AtMs.Should().BeInRange(afterDispatch, afterSettle, "the settlement is stamped where it settles");
         settled.AtMs.Should().BeGreaterThanOrEqualTo(dispatched.AtMs);
         readMoment.Should().BeGreaterThan(afterSettle);
         dispatched.AtMs.Should().BeLessThanOrEqualTo(readMoment - ReadGapMs, "a read-time stamp would equal the read moment");
         settled.AtMs.Should().BeLessThanOrEqualTo(readMoment - ReadGapMs);
     }

     /// <summary>
     /// A receipt read back after a restart still carries the stamp the game wrote when it acted, because the stamp is
     /// durable journal state and not something a reader fabricates. The re-read is deliberately delayed: a build that
     /// re-stamped events when the journal reopened (or when the events were projected) would answer with a later value
     /// on the second read.
     /// </summary>
     [Fact]
     public void JournalReplayKeepsTheOriginalStampForEveryEvent()
     {
         var store = new MemoryStore();
         OpenBodyProgramJournalAuthority authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
         HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
         NodeExecutionBinding execution = Execution(grant);
         authority.TryBeginNativeDispatch(grant, execution).IsSuccess.Should().BeTrue();
         authority.TryComplete(grant, TerminalSuccess(grant, Fact(grant))).IsSuccess.Should().BeTrue();

         long[] written = authority.Events("program", 0, 32).Events.Select(@event => @event.AtMs).ToArray();
         written.Should().HaveCountGreaterThanOrEqualTo(2);
         store.Value.Should().Contain("\"atMs\":", "the stamp is persisted with the event, not derived when it is read");

         Thread.Sleep(250);
         OpenBodyProgramJournalAuthority reopened = Open(store);
         reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
         reopened.Events("program", 0, 32).Events.Select(@event => @event.AtMs).Should().Equal(written);
     }

     [Fact]
     public void PreAdmissionCancellationRemainsUnboundAndPreservesAttemptProjection()
     {
         var store = new MemoryStore();
         OpenBodyProgramJournalAuthority authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         authority.TryCreateAdmissionChallenge("program").IsSuccess.Should().BeTrue();

         authority.TryStop("program", 1).IsSuccess.Should().BeTrue();

         BodyProgramJournalNode cancelled = authority.Snapshot.Programs.Single().Nodes.Single();
         cancelled.State.Should().Be(BodyProgramNodeState.Cancelled);
         cancelled.NodeAttempt.Should().Be(1);
         cancelled.GrantId.Should().BeNull();
         cancelled.ExecutionBinding.Should().BeNull();
         cancelled.CanonicalBoundArguments.Should().NotBeNull();
         OpenBodyProgramJournalAuthority reopened = Open(store);
         reopened.Snapshot.Programs.Single().Nodes.Single().ExecutionBinding.Should().BeNull();
     }

     [Fact]
     public void UnboundAwaitingAdmissionIsQuarantinedWithoutFabricatedExecutionLineage()
     {
         var store = new MemoryStore();
         OpenBodyProgramJournalAuthority authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         authority.TryCreateAdmissionChallenge("program").IsSuccess.Should().BeTrue();

         OpenBodyProgramJournalAuthority reopened = Open(store);

         reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
         BodyProgramJournalProgram program = reopened.Snapshot.Programs.Single();
         program.State.Should().Be(BodyProgramState.RecoveryRequired);
         BodyProgramJournalNode node = program.Nodes.Single();
         node.State.Should().Be(BodyProgramNodeState.RecoveryRequired);
         node.NodeAttempt.Should().Be(1);
         node.GrantId.Should().BeNull();
         node.ExecutionBinding.Should().BeNull();
         node.RecoveryDiagnostic.Should().Be("recovery_required");
         BodyProgramJournalPersistence.TryValidate(reopened.Snapshot, out string? reason).Should().BeTrue(reason);
         reopened.TryCreateAdmissionChallenge("program").Code.Should().Be(BodyProgramControllerResultCode.RecoveryRequired);
     }

     [Fact]
     public void ReopenRejectsTerminalBindingWithCrossAttemptOrCrossProgramLineage()
     {
         var store = new MemoryStore();
         OpenBodyProgramJournalAuthority authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
         HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
         authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
         authority.TryComplete(grant, TerminalOutcome(grant, BodyProgramNodeOutcome.Failed)).IsSuccess.Should().BeTrue();
         string valid = store.Value!;

         store.Set(valid.Replace("\"executionBinding\":{\"programId\":\"program\",\"nodeId\":\"first\",\"nodeAttempt\":1", "\"executionBinding\":{\"programId\":\"other\",\"nodeId\":\"first\",\"nodeAttempt\":1", StringComparison.Ordinal));
         Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);

         store.Set(valid.Replace("\"executionBinding\":{\"programId\":\"program\",\"nodeId\":\"first\",\"nodeAttempt\":1", "\"executionBinding\":{\"programId\":\"program\",\"nodeId\":\"first\",\"nodeAttempt\":2", StringComparison.Ordinal));
         Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
     }

     [Fact]
      public void ReopenRejectsSucceededTerminalBindingWithCrossAttemptOrCrossProgramLineage()
      {
          var store = new MemoryStore();
          OpenBodyProgramJournalAuthority authority = Open(store);
          authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
          NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
          HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
          NodeExecutionBinding execution = Execution(grant);
          authority.TryBeginNativeDispatch(grant, execution).IsSuccess.Should().BeTrue();
          authority.TryComplete(grant, TerminalSuccess(grant, Fact(grant))).IsSuccess.Should().BeTrue();

          authority.Snapshot.Programs.Single().State.Should().Be(BodyProgramState.Succeeded);
          authority.Snapshot.Programs.Single().Nodes.Single().State.Should().Be(BodyProgramNodeState.Succeeded);
          Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
          string valid = store.Value!;

          store.Set(MutatePersistedNode(valid, node => node["executionBinding"]!.AsObject()["programId"] = "other"));
          Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);

          store.Set(MutatePersistedNode(valid, node => node["executionBinding"]!.AsObject()["nodeAttempt"] = 2));
          Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
      }

       [Fact]
       public void ReopenRejectsPersistedActiveProgramWithOnlySucceededNodes()
       {
           var store = new MemoryStore();
           OpenBodyProgramJournalAuthority authority = Open(store);
           authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
           NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
           HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
           authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
           authority.TryComplete(grant, TerminalSuccess(grant, Fact(grant))).IsSuccess.Should().BeTrue();

           BodyProgramJournalProgram persistedProgram = authority.Snapshot.Programs.Single();
           persistedProgram.State.Should().Be(BodyProgramState.Succeeded);
           persistedProgram.Nodes.Should().OnlyContain(node => node.State == BodyProgramNodeState.Succeeded);
           string valid = store.Value!;
           JsonObject root = JsonNode.Parse(valid)?.AsObject() ?? throw new InvalidOperationException("Persisted journal root is not an object.");
           JsonArray programs = root["programs"]?.AsArray() ?? throw new InvalidOperationException("Persisted journal has no programs.");
           JsonObject program = programs[0]?.AsObject() ?? throw new InvalidOperationException("Persisted journal has no program object.");
           program["state"] = (int)BodyProgramState.Active;
           store.Set(root.ToJsonString());

           Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
       }

       [Fact]
       public void StopAfterNativeDispatchCancelsNodeAndPreservesExecutionBinding()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        NodeExecutionBinding execution = Execution(grant);
        authority.TryBeginNativeDispatch(grant, execution).IsSuccess.Should().BeTrue();

        BodyProgramControllerResult<BodyProgramStatusSnapshot> stopped = authority.TryStop("program", 1);

        stopped.IsSuccess.Should().BeTrue();
        stopped.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
        stopped.Value!.State.Should().Be(BodyProgramState.Cancelled);
         stopped.Value.Nodes.Single().State.Should().Be(BodyProgramNodeState.Cancelled);
         stopped.Value.Nodes.Single().ExecutionBinding.Should().Be(execution);
         BodyProgramJournalNode persisted = Open(store).Snapshot.Programs.Single().Nodes.Single();
         persisted.State.Should().Be(BodyProgramNodeState.Cancelled);
         persisted.ExecutionBinding.Should().Be(execution);
        authority.OpenStatus.Should().NotBe(BodyProgramJournalOpenStatus.PersistenceWriteFailed);
    }

    [Fact]
    public void RestartFencePreservesExecutionLineageAndFencesPendingSuccessor()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(challenge);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        NodeExecutionBinding execution = Execution(grant);
        authority.TryBeginNativeDispatch(grant, execution).IsSuccess.Should().BeTrue();
        BodyProgramJournalNode beforeRestart = authority.Snapshot.Programs.Single().Nodes.Single(node => node.NodeId == "first");

        OpenBodyProgramJournalAuthority reopened = Open(store);

        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
        BodyProgramJournalProgram program = reopened.Snapshot.Programs.Single();
        BodyProgramJournalNode running = program.Nodes.Single(node => node.NodeId == "first");
        running.State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        running.GrantId.Should().BeNull();
        running.ExecutionBinding.Should().Be(execution);
        running.CanonicalBoundArguments.Should().BeEquivalentTo(beforeRestart.CanonicalBoundArguments);
        running.AttemptPolicyIdentity.Should().Be(beforeRestart.AttemptPolicyIdentity);
        running.ClaimOwnership.Should().NotBeNull();
        running.ClaimOwnership!.Values.Should().AllBeEquivalentTo(BodyProgramClaimOwnershipState.Released,
            "a restart fence durably releases every claim the interrupted attempt held (acquire→release transition)");
        beforeRestart.ClaimOwnership!.Values.Should().AllBeEquivalentTo(BodyProgramClaimOwnershipState.Acquired,
            "the running attempt held the claims before the restart fence");
        running.RecoveryDiagnostic.Should().Be("recovery_required");
         BodyProgramJournalNode pending = program.Nodes.Single(node => node.NodeId == "second");
         pending.State.Should().Be(BodyProgramNodeState.Pending);
         pending.NodeAttempt.Should().Be(0);
         pending.GrantId.Should().BeNull();
         pending.ExecutionBinding.Should().BeNull();
         pending.RecoveryDiagnostic.Should().BeNull();

        reopened.TryCreateAdmissionChallenge("program").Code.Should().Be(BodyProgramControllerResultCode.RecoveryRequired);
        reopened.TryConsumeHostGrant(grant).Code.Should().Be(BodyProgramControllerResultCode.RecoveryRequired);
        reopened.TryBeginNativeDispatch(grant, execution).Code.Should().Be(BodyProgramControllerResultCode.RecoveryRequired);
    }

    [Fact]
    public void OpenAbandonsAProgramWhoseUnknownDispatchAgedPastTheBoundAndTheScopeBecomesWritable()
    {
        // The crash shape: one node is dispatched (Running) and never settled, so the persisted journal is exactly what
        // a killed process leaves behind. Opening it must heal the save instead of disabling its program routes for ever.
        var store = new MemoryStore();
        long now = 10;
        OpenBodyProgramJournalAuthority authority = Open(store, now: () => now);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        long dispatchedDeadlineMs = authority.Status("program").Snapshot!.Nodes.Single().DerivedDeadlineMs!.Value;

        // Long after both the dispatch and its own deadline: no live process can settle that node any more.
        now = dispatchedDeadlineMs + OpenBodyProgramJournalAuthority.RecoveryAbandonAgeMs + 1;
        OpenBodyProgramJournalAuthority reopened = Open(store, now: () => now);

        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
        BodyProgramStatusSnapshot status = reopened.Status("program").Snapshot!;
        status.State.Should().Be(BodyProgramState.Failed);
        BodyProgramJournalNode abandoned = status.Nodes.Single();
        abandoned.State.Should().Be(BodyProgramNodeState.Abandoned);
        abandoned.NodeAttempt.Should().Be(1);
        abandoned.ExecutionBinding.Should().NotBeNull("the dispatch is the fact this state exists to record");
        abandoned.GrantId.Should().BeNull();
        abandoned.ReceiptId.Should().BeNull();
        // The durable receipt for the abandonment, and the scope writable again: the next submission is accepted
        // instead of Quarantined.
        reopened.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "abandoned");
        reopened.Submit(Program("next")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
    }

    [Fact]
    public void ASubmitReevaluatesAClosedAuthoritySoOneExpiredDispatchCannotDisableTheSession()
    {
        // The live shape, measured 2026-10-26: one `move_to_tile` dispatch expired mid-run, the controller settled it
        // to RecoveryRequired, and every later submit in that SAME session answered `quarantined`. The journal-open
        // heal never ran again, because opening happens once and the controller was never even composed for a
        // RecoveryRequired status - so the only writer able to clear the status had been removed from the process.
        var store = new MemoryStore();
        long now = 10;
        OpenBodyProgramJournalAuthority authority = Open(store, now: () => now);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        long dispatchedDeadlineMs = authority.Status("program").Snapshot!.Nodes.Single().DerivedDeadlineMs!.Value;

        // Mid-session settlement, no reopen: this is the state the companion sat in.
        authority.TryComplete(grant, TerminalOutcome(grant, BodyProgramNodeOutcome.Uncertain)).IsSuccess.Should().BeTrue();
        authority.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
        // CHANGED, deliberately. This assertion used to demand `Quarantined` - "a dispatch that has not aged out may
        // still be recoverable, so the refusal stands". That is true of the unknown program and was applied to the
        // whole journal, which is exactly the 10-minute freeze measured on 2026-10-26: the companion could not dispatch
        // the `advance_day` it needed to end its day, so the night never began.
        //
        // The unknown is still unknown here - same program, same node, same binding - and nothing below relaxes that.
        authority.Submit(Program("while_fresh")).Code.Should().Be(BodyProgramSubmitCode.Accepted,
            "a neighbour is not the one in doubt");
        authority.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.RecoveryRequired,
            "admitting a neighbour must not settle the unknown");

        // Past the bound, still without reopening anything: the next submit must be the moment it heals.
        now = dispatchedDeadlineMs + OpenBodyProgramJournalAuthority.RecoveryAbandonAgeMs + 1;
        authority.Submit(Program("after_aging")).Code.Should().Be(BodyProgramSubmitCode.Accepted,
            "the state that closed the authority has aged out, and a caller is alive asking");
        authority.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "abandoned");
    }

    [Fact]
    public void ARefusalNamesTheRecoveryStateInsteadOfBlamingTheSubmission()
    {
        // 37 consecutive refusals read `authority_unavailable` while one expired dispatch was the cause, and the model
        // responded by rewriting its script each time. A save-wide state and a malformed program are different facts
        // and the caller has to be able to tell them apart.
        //
        // The reason code survives the scope change below, and it is still worth pinning: this is the branch a caller
        // reaches when the journal genuinely cannot take a program - a corrupt file, or a store whose write fails -
        // and the code has to name which. A program that merely waits for recovery no longer reaches it, because that
        // state no longer blocks a neighbour.
        var store = new MemoryStore();
        store.Set("{ not a journal");
        OpenBodyProgramJournalAuthority authority = Open(store, now: () => 10);
        authority.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);

        BodyProgramSubmitResult refused = authority.Submit(Program("anything"));

        refused.Code.Should().Be(BodyProgramSubmitCode.Quarantined);
        refused.Verification.Diagnostics.Should().ContainSingle().Which.Code.Should().Be("authority_journal_corrupt",
            "the refusal must name the recovery state, not the caller's program");
    }

    [Fact]
    public void OpenLeavesAFreshUnknownDispatchUntouchedBecauseTheCrashMayStillBeRecovering()
    {
        var store = new MemoryStore();
        long now = 10;
        OpenBodyProgramJournalAuthority authority = Open(store, now: () => now);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        long dispatchedDeadlineMs = authority.Status("program").Snapshot!.Nodes.Single().DerivedDeadlineMs!.Value;

        // FALSIFIER: the dispatch has only just reached its own deadline, far inside the bound - the crash may still be
        // recovering, so nothing may be abandoned and the unknown must stay visibly unknown.
        //
        // NOTE ON THE SUBMISSION ASSERTION BELOW. It used to say `Quarantined`, on the reasoning that a dispatch which
        // has not aged out may still be recoverable so the refusal stands. That reasoning is sound about the UNKNOWN
        // and wrong about the SAVE: it froze every other program for the whole abandonment window, which is 600s past
        // the deadline. Measured 2026-10-26, that window is what stopped the companion from dispatching the
        // `advance_day` it needed. What must not happen is the unknown being forgotten; a neighbour being admitted is
        // a different matter, and that is what this now asserts.
        now = dispatchedDeadlineMs;
        OpenBodyProgramJournalAuthority fresh = Open(store, now: () => now);
        fresh.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
        fresh.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.RecoveryRequired,
            "nothing may be abandoned inside the bound");
        fresh.Events("program", 0, 32).Events.Should().NotContain(@event => @event.Kind == "abandoned");
        fresh.Submit(Program("neighbour")).Code.Should().Be(BodyProgramSubmitCode.Accepted,
            "the neighbour is admitted; the unknown program is what stays pending");
        fresh.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired,
            "admitting a neighbour must not launder the unknown");
        fresh.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.RecoveryRequired);

        // One millisecond inside the bound the answer is still the same: the bound is what decides, not the mere
        // passage of the deadline.
        now = dispatchedDeadlineMs + OpenBodyProgramJournalAuthority.RecoveryAbandonAgeMs - 1;
        OpenBodyProgramJournalAuthority younger = Open(store, now: () => now);
        younger.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
        younger.Status("program").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        younger.Events("program", 0, 32).Events.Should().NotContain(@event => @event.Kind == "abandoned");
    }

    [Fact]
    public void SuccessorChallengeMaterializesDeclaredBindingFromExactProducingAttempt()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        authority.Submit(Program("program", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge first = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(first);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        authority.TryComplete(grant, TerminalSuccess(grant, Fact(grant))).IsSuccess.Should().BeTrue();

        NodeAdmissionChallenge second = authority.TryCreateAdmissionChallenge("program").Value!;

        second.NodeId.Should().Be("second");
        // tile is bound to first.arrival; the challenge must carry the producing
        // attempt's persisted fact value (7), never the candidate literal (8).
        second.CanonicalArguments["tile"].CanonicalValue.Should().Be("7");
    }

    [Fact]
    public void ExactAdmissionRejectionPersistsCodeCascadesPendingDescendantsAndIsIdempotent()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;

        authority.TryRejectAdmission(challenge, "policy_denied").IsSuccess.Should().BeTrue();

        BodyProgramJournalProgram rejected = authority.Snapshot.Programs.Single();
        rejected.State.Should().Be(BodyProgramState.Failed);
        BodyProgramJournalNode first = rejected.Nodes.Single(node => node.NodeId == "first");
        first.State.Should().Be(BodyProgramNodeState.Rejected);
        first.RejectionCode.Should().Be("policy_denied");
        first.RecoveryDiagnostic.Should().BeNull();
        first.GrantId.Should().BeNull();
        first.ExecutionBinding.Should().BeNull();
        first.ReceiptId.Should().BeNull();
        first.Evidence.Should().BeNull();
        first.PostconditionVerification.Should().BeNull();
        BodyProgramJournalNode second = rejected.Nodes.Single(node => node.NodeId == "second");
        second.State.Should().Be(BodyProgramNodeState.SkippedDependency);
        second.NodeAttempt.Should().Be(0);
        second.AdmissionAttempt.Should().Be(0);
        second.CanonicalBoundArguments.Should().BeNull();
        second.AttemptPolicyIdentity.Should().BeNull();
        second.ClaimOwnership.Should().BeNull();
        second.RejectionCode.Should().BeNull();
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "admission_rejected")
            .Which.NodeAttempt.Should().Be(1);
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "node_skipped")
            .Which.NodeAttempt.Should().Be(0);
        int eventCount = authority.Snapshot.Events.Count;

        authority.TryRejectAdmission(challenge, "policy_denied").IsSuccess.Should().BeTrue();
        authority.Snapshot.Events.Should().HaveCount(eventCount);
        authority.TryRejectAdmission(challenge, "deadline_expired").Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
        authority.TryRejectAdmission(challenge with { StopEpoch = challenge.StopEpoch + 1 }, "policy_denied")
            .Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
        authority.Snapshot.Events.Should().HaveCount(eventCount);

        OpenBodyProgramJournalAuthority reopened = Open(store);
        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
        reopened.Snapshot.Programs.Single().Nodes.Single(node => node.NodeId == "first").RejectionCode.Should().Be("policy_denied");
        reopened.Snapshot.Programs.Single().Nodes.Single(node => node.NodeId == "second").State.Should().Be(BodyProgramNodeState.SkippedDependency);
    }

    [Fact]
    public void RejectionCodeMustBeAllowlistedAndStrictlyLowerSnakeCase()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;

        foreach (string code in new[] { "POLICY_DENIED", "policy-denied", "policy_denied_extra", " policy_denied", "policy_denied ", "policy_denied:till_soil", "row_action_not_enabled:", "row_action_not_enabled:Till Soil" })
            authority.TryRejectAdmission(challenge, code).Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);

        authority.Snapshot.Programs.Single().Nodes.Single().State.Should().Be(BodyProgramNodeState.AwaitingHostAdmission);
        authority.Snapshot.Events.Should().ContainSingle(@event => @event.Kind == "admission_challenge");
    }

    /// <summary>
    /// A LOOP'S REFUSED ROW IS ONE SENTENCE, NOT A FREE-FORM CODE.
    ///
    /// <para>
    /// The Host can distinguish WHICH row of a `for_each` the live policy does not offer, and `policy_denied` would throw
    /// that away - the node would settle as a refusal nobody can act on. So the set admits exactly
    /// `row_action_not_enabled:` plus an action identifier (the word the row gate already says at dispatch), and it
    /// refuses the same shape with anything else appended. Without this the Host's row-named answer was unrepresentable:
    /// `TryRejectAdmission` returned InvalidInput, the controller dropped the answer, and the node waited until its
    /// deadline settled it as `deadline_expired` - a code that says nothing about the cause.
    /// </para>
    /// </summary>
    [Fact]
    public void RejectionCodeAdmitsExactlyOneRowNamedSentenceAndNothingFreeForm()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;

        authority.TryRejectAdmission(challenge, "row_action_not_enabled:till_soil").IsSuccess.Should().BeTrue();
        BodyProgramJournalNode node = authority.Snapshot.Programs.Single().Nodes.Single();
        node.State.Should().Be(BodyProgramNodeState.Rejected);
        node.RejectionCode.Should().Be("row_action_not_enabled:till_soil");
    }

    [Fact]
    public void ReopenRejectsRejectedNodeWithoutAllowlistedRejectionCode()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        authority.TryRejectAdmission(challenge, "policy_denied").IsSuccess.Should().BeTrue();
        string valid = store.Value!;
        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);

        store.Set(MutatePersistedNode(valid, node => node["rejectionCode"] = null));
        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);

        store.Set(MutatePersistedNode(valid, node => node["rejectionCode"] = "policy_denied_extra"));
        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
    }

    [Fact]
    public void ReopenAcceptsSkippedDependencyWhenTheProgramItselfEndedAsFailed()
    {
        BodyProgramActionCatalog catalog = DisjointClaimsCatalog();
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, catalog: catalog);
        authority.Submit(DependentProgram("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        authority.TryRejectAdmission(challenge, "policy_denied").IsSuccess.Should().BeTrue();
        string valid = store.Value!;
        Open(store, catalog: catalog).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);

        JsonObject root = JsonNode.Parse(valid)!.AsObject();
        root["programs"]!.AsArray()[0]!.AsObject()["program"]!.AsObject()["nodes"]!.AsArray()[1]!.AsObject()["dependsOn"] = new JsonArray();
        store.Set(root.ToJsonString());

        // AMENDED 2026-10-19 (ADR-006 amendment): a skipped node needs an eligible ancestor UNLESS the program itself
        // ended as Failed - then the program-level fact is the reason, which is what lets an abandoned program close its
        // never-attempted nodes instead of leaving them Pending (and the program therefore still having work, which was
        // the poison). Breaking the dependency edge is still a shape the journal accepts in that state; the rule keeps
        // its teeth for every other program state.
        Open(store, catalog: catalog).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
    }

    /// <summary>
    /// TWO FACTS, TWO WORDS: the abandonment skip exists only where the programme ended `Failed`.
    ///
    /// <para>
    /// `round85`'s `plan_180` closed three untilled tiles as `skipped_dependency`, so every one of them read as a tile whose
    /// dependency failed - one stale dispatch blamed on three tiles. `SkippedProgramAbandoned` names the programme instead,
    /// and the distinction has to be a RULE rather than a spelling: a document carrying the new word in any program state
    /// but `Failed` would be a quiet way to close live work, so the journal refuses it by name. `Cancelled` is the case
    /// that isolates the rule - it accepts a `Cancelled` node and a never-attempted skip - so without the clause this
    /// document would pass on every other rule.
    /// </para>
    /// </summary>
    [Fact]
    public void ASkipCausedByItsProgrammesAbandonmentIsOnlyLegalInAFailedProgram()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        authority.Submit(Program("program", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        BodyProgramJournalProgram submitted = authority.Snapshot.Programs.Single();

        BodyProgramJournalState Document(BodyProgramState programState) => new(
            BodyProgramJournalPersistence.SchemaVersion, Scope(), Policy(), 0,
            new[]
            {
                submitted with
                {
                    State = programState,
                    Nodes = Array.AsReadOnly(new[]
                    {
                        new BodyProgramJournalNode("first", BodyProgramNodeState.Cancelled, 0, 0, null, null),
                        new BodyProgramJournalNode("second", BodyProgramNodeState.SkippedProgramAbandoned, 0, 0, null, null),
                    }),
                },
            },
            Array.Empty<BodyProgramJournalEvent>());

        BodyProgramJournalPersistence.TryValidate(Document(BodyProgramState.Cancelled), out string? refusal).Should().BeFalse();
        refusal.Should().Contain("skipped_program_abandoned_shape",
            "the rule that separates the two skip words refuses this document, not a neighbouring state rule");
        BodyProgramJournalPersistence.TryValidate(Document(BodyProgramState.Failed), out string? accepted).Should().BeTrue(accepted);
    }

    [Fact]
    public void ReopenRejectsRejectedNodeWhoseDescendantStillCarriesExecutableContinuation()
    {
        BodyProgramActionCatalog catalog = DisjointClaimsCatalog();
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, catalog: catalog);
        authority.Submit(IndependentProgram("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        authority.TryRejectAdmission(challenge, "deadline_expired").IsSuccess.Should().BeTrue();

        JsonObject root = JsonNode.Parse(store.Value!)!.AsObject();
        JsonObject program = root["programs"]!.AsArray()[0]!.AsObject();
        program["state"] = (int)BodyProgramState.Failed;
        program["program"]!.AsObject()["nodes"]!.AsArray()[1]!.AsObject()["dependsOn"] = new JsonArray("first");
        store.Set(root.ToJsonString());

        Open(store, catalog: catalog).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
    }

    [Fact]
    public void ReopenKeepsRejectedAndSkippedDependencyTerminalWithoutRevivingExecutableContinuation()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        authority.TryRejectAdmission(challenge, "scope_mismatch").IsSuccess.Should().BeTrue();

        OpenBodyProgramJournalAuthority reopened = Open(store);

        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
        BodyProgramJournalProgram program = reopened.Snapshot.Programs.Single();
        program.State.Should().Be(BodyProgramState.Failed);
        program.Nodes.Single(node => node.NodeId == "first").State.Should().Be(BodyProgramNodeState.Rejected);
        program.Nodes.Single(node => node.NodeId == "first").RejectionCode.Should().Be("scope_mismatch");
        program.Nodes.Single(node => node.NodeId == "second").State.Should().Be(BodyProgramNodeState.SkippedDependency);
        // CHANGED DELIBERATELY. This used to expect `NotFound`, which was a consequence of `TryProgram` folding
        // every non-Active state into `false`. The program is right there in the snapshot, `Failed`, with a
        // Rejected node and a SkippedDependency - so `NotFound` was never true, it was just what the fold produced.
        // `ProgramNotActive` is the code that exists for this answer, and a caller can act on it: the program is
        // finished, do not re-submit, do not wait for a node.
        reopened.TryCreateAdmissionChallenge("program").Code.Should().Be(BodyProgramControllerResultCode.ProgramNotActive);
    }

    [Fact]
     public void SuccessorGrantMustEchoMaterializedArgumentsBeforeConsumeDispatchAndComplete()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        authority.Submit(Program("program", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge first = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(first);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        authority.TryComplete(grant, TerminalSuccess(grant, Fact(grant))).IsSuccess.Should().BeTrue();
        NodeAdmissionChallenge second = authority.TryCreateAdmissionChallenge("program").Value!;

        HostAdmissionGrant forged = Grant(second) with { CanonicalArguments = CanonicalMap("tile", 8) };
        authority.TryConsumeHostGrant(forged).Code.Should().Be(BodyProgramControllerResultCode.GrantMismatch);

        HostAdmissionGrant real = authority.TryConsumeHostGrant(Grant(second)).Value!;
        real.CanonicalArguments["tile"].CanonicalValue.Should().Be("7");
        authority.TryBeginNativeDispatch(real, Execution(real)).IsSuccess.Should().BeTrue();
        authority.TryComplete(real, new BodyProgramTerminalResult(Execution(real), BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(), "receipt-2", "evidence-2", "postcondition-2")).IsSuccess.Should().BeTrue();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.State.Should().Be(BodyProgramState.Succeeded);
        status.Nodes.Should().OnlyContain(node => node.State == BodyProgramNodeState.Succeeded);
        BodyProgramEventsResult events = authority.Events("program", 0, 32);
        events.Events.Select(@event => @event.NodeId).Where(node => node is not null).Distinct().Should().BeEquivalentTo(new[] { "first", "second" }, options => options.WithStrictOrdering());
        events.Events.Should().Contain(@event => @event.Kind == "admission_challenge" && @event.NodeId == "second" && @event.NodeAttempt == 1);
    }

        [Fact]
    public void ReopenRejectsAdmissionRejectionEventWithTamperedNodeState()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        authority.TryRejectAdmission(challenge, "policy_denied").IsSuccess.Should().BeTrue();

        JsonObject root = JsonNode.Parse(store.Value!)!.AsObject();
        root["programs"]!.AsArray()[0]!.AsObject()["state"] = (int)BodyProgramState.Failed;
        root["programs"]!.AsArray()[0]!.AsObject()["nodes"]!.AsArray()[0]!.AsObject()["state"] = (int)BodyProgramNodeState.Failed;
        store.Set(root.ToJsonString());

        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
    }

    [Fact]
    public void ReopenRejectsAdmissionRejectionEventWithWrongExactAttempt()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        authority.TryRejectAdmission(challenge, "policy_denied").IsSuccess.Should().BeTrue();
        JsonObject root = JsonNode.Parse(store.Value!)!.AsObject();
        JsonObject rejection = root["events"]!.AsArray().Single(item => item!.AsObject()["kind"]!.GetValue<string>() == "admission_rejected")!.AsObject();
        rejection["nodeAttempt"] = 2;
        store.Set(root.ToJsonString());

        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
    }

    [Fact]
    public void ReopenRejectsPersistedSuccessorFactWithWrongProducingAttemptOrProgram()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store);
        authority.Submit(Program("program", twoNodes: true)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge first = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = Grant(first);
        grant = authority.TryConsumeHostGrant(grant).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();
        authority.TryComplete(grant, TerminalSuccess(grant, Fact(grant))).IsSuccess.Should().BeTrue();
        string valid = store.Value!;

        store.Set(valid.Replace("\"nodeAttempt\":1,\"factName\":\"arrival\"", "\"nodeAttempt\":2,\"factName\":\"arrival\"", StringComparison.Ordinal));
        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);

        store.Set(valid.Replace("\"programId\":\"program\",\"nodeId\":\"first\",\"nodeAttempt\":1,\"factName\":\"arrival\"", "\"programId\":\"other\",\"nodeId\":\"first\",\"nodeAttempt\":1,\"factName\":\"arrival\"", StringComparison.Ordinal));
        Open(store).OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Corrupt);
    }

     private static string PersistRecoveryRequiredState(MemoryStore store)
     {
         OpenBodyProgramJournalAuthority authority = Open(store);
         authority.Submit(Program("program")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
         NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
         HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
         NodeExecutionBinding execution = Execution(grant);
         authority.TryBeginNativeDispatch(grant, execution).IsSuccess.Should().BeTrue();
         authority.TryComplete(grant, TerminalOutcome(grant, BodyProgramNodeOutcome.Uncertain)).IsSuccess.Should().BeTrue();
         return store.Value!;
     }

     private static string MutatePersistedNode(string encoded, Action<JsonObject> mutate)
     {
         JsonObject root = JsonNode.Parse(encoded)?.AsObject() ?? throw new InvalidOperationException("Persisted journal root is not an object.");
         JsonArray programs = root["programs"]?.AsArray() ?? throw new InvalidOperationException("Persisted journal has no programs.");
         JsonObject program = programs[0]?.AsObject() ?? throw new InvalidOperationException("Persisted journal has no program object.");
         JsonArray nodes = program["nodes"]?.AsArray() ?? throw new InvalidOperationException("Persisted journal has no nodes.");
         JsonObject node = nodes[0]?.AsObject() ?? throw new InvalidOperationException("Persisted journal has no node object.");
         mutate(node);
         return root.ToJsonString();
     }

    /// <summary>
    /// The durable journal stays the ONE authority when the caller can no longer name a program.
    ///
    /// <para>
    /// Measured 2026-11-08: a 48-minute run forked afterwards and asked what it had done answered "15 plan submissions, 0
    /// tiles tilled" against 143 submissions and ~20 tilled tiles. Nothing it could still reach named a program - a context
    /// fold had removed the only `programId` it was ever handed - so a query that can only be addressed was a query the
    /// reader could not ask. An absent id answers from the same journal, newest first, with the total beside it.
    /// </para>
    /// </summary>
    [Fact]
    public void AStatusQueryWithoutAProgramIdAnswersTheJournalsNewestProgramsNewestFirst()
    {
        var authority = Open();
        foreach (string programId in new[] { "oldest", "middle", "newest" })
            authority.Submit(Program(programId)).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        BodyProgramStatusResult unaddressed = authority.Status(null);

        unaddressed.Code.Should().Be(BodyProgramQueryCode.Found);
        unaddressed.Snapshot.Should().BeNull("the two paths are distinguishable, not one being an empty page");
        unaddressed.Programs!.Select(program => program.ProgramId).Should().Equal("newest", "middle", "oldest");
        unaddressed.ProgramCount.Should().Be(3, "a bounded page must be reportable as 'read N of M'");
    }

    /// <summary>
    /// Every property of the journal's node model has a stated projection decision, so a field added later cannot be
    /// silently dropped.
    ///
    /// <para>
    /// This is the gate for the defect class that produced this change: `ActionId` sat in the journal while
    /// `BridgeBodyProgramNodeStatus` published only the node's state, so a reader could see that node 3 `failed` and never
    /// what node 3 WAS. The population is `VerifiedBodyProgramNode` itself, not a list here; adding a property to that
    /// model makes this test fail until someone decides what the wire does with it.
    /// </para>
    /// </summary>
    [Fact]
    public void EveryJournalNodePropertyHasAStatedProjectionDecision()
    {
        var decisions = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["NodeId"] = "projected as nodeId",
            ["ActionId"] = "projected as actionId",
            ["CanonicalArguments"] = "projected as x/y when both are integer tile arguments; both absent otherwise",
            ["DependsOn"] = "not projected: the graph is the Mod's own and a caller re-reads it from its own script",
            ["OrderedAfter"] = "not projected, for the same reason as DependsOn and one more: an ordering edge never skips a node, so no wire fact is owed to it",
            ["Bindings"] = "not projected: a binding is the Mod's internal fact plumbing, never a caller's input",
            ["DerivedResourceClaims"] = "not projected: claims are ownership the Mod enforces, never a caller's input",
        };

        typeof(VerifiedBodyProgramNode).GetProperties().Select(property => property.Name).Should()
            .BeEquivalentTo(decisions.Keys,
                "every field the journal's node model carries needs a decision here; an unlisted one is a fact the status projection silently drops");
    }

    /// <summary>
    /// The action id and the addressed tile reach the wire, and a node that names no tile says so on BOTH halves.
    /// </summary>
    [Fact]
    public void TheWireProjectionCarriesEveryNodesActionIdAndAddressedTile()
    {
        var authority = Open(catalog: TileCatalog());
        authority.Submit(TileProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        // The tile is read from the arguments the Mod BOUND at admission, so a node that never reached one has no tile to
        // report - which is the truth, not a missing projection.
        authority.TryCreateAdmissionChallenge("tiles").IsSuccess.Should().BeTrue();

        BodyProgramStatusSnapshot snapshot = authority.Status("tiles").Snapshot!;
        BridgeBodyProgramStatusSnapshot projected = BridgeProtocol.ProjectBodyProgramStatusResult(
            new BodyProgramStatusResult(BodyProgramQueryCode.Found, snapshot)).Snapshot!;
        BridgeBodyProgramNodeStatus tiled = projected.Nodes.Single();
        tiled.ActionId.Should().Be("till_soil");
        tiled.X.Should().Be(12);
        tiled.Y.Should().Be(34);

        // An action whose arguments name no tile (`move_to_tile` here takes a `tile` object) must not invent a coordinate:
        // the reader reports that node as `unproven` rather than acting on a guessed one.
        var untiled = Open();
        untiled.Submit(Program("untiled")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        untiled.TryCreateAdmissionChallenge("untiled").IsSuccess.Should().BeTrue();
        BridgeBodyProgramNodeStatus tillable = BridgeProtocol.ProjectBodyProgramStatusResult(
            new BodyProgramStatusResult(BodyProgramQueryCode.Found, untiled.Status("untiled").Snapshot!)).Snapshot!.Nodes.Single();
        tillable.ActionId.Should().Be("move_to_tile");
        tillable.X.Should().BeNull();
        tillable.Y.Should().BeNull();
    }

    private static BodyProgramActionCatalog TileCatalog() => new(7, new[]
    {
        new BodyProgramActionDescriptor("till_soil", 1,
            new[] { new BodyProgramArgumentDescriptor("x", BodyProgramArgumentKind.Integer), new BodyProgramArgumentDescriptor("y", BodyProgramArgumentKind.Integer) },
            Array.Empty<BodyProgramFactDescriptor>(),
            new[] { new BodyProgramResourceTemplateClaim("actor", BodyProgramResourceTemplateValue.ScopePlayer) }),
    });
    private static ActionProgramCandidate TileProgram() => new("tiles", new[]
    {
        new ActionProgramCandidateNode("first", "till_soil", new Dictionary<string, BodyProgramRuntimeValue>(StringComparer.Ordinal)
        {
            ["x"] = new("integer", "12"),
            ["y"] = new("integer", "34"),
        }, Array.Empty<string>(), Bindings()),
    });

     [Fact]
    public void ARefDestinationArrivalIsAcceptedAndSurvivesTheJournal()
    {
        // THE SEAM THAT SPLIT. The executor refused to emit an arrival for a `ref` selector while this Authority required
        // one, and each side's own test was green about its half (`Navigate_RefSelectorWithoutLabel_FailsClosedNoFact` on
        // the left, `JournalPersistenceRoundTripsValidArrivalWithNullContextLabel` on the right). In the world that was
        // `terminal_rejected_by_authority` on a completed walk. This is the right half asserting that the shape the executor
        // now produces is the shape this journal accepts and keeps.
        BodyProgramActionCatalog catalog = ArrivalCatalog();
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = Open(store, catalog: catalog);
        authority.Submit(ArrivalProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant grant = authority.TryConsumeHostGrant(Grant(challenge)).Value!;
        authority.TryBeginNativeDispatch(grant, Execution(grant)).IsSuccess.Should().BeTrue();

        var refFact = new RuntimeFact(grant.ProgramId, grant.NodeId, grant.NodeAttempt, "arrival",
            new Dictionary<string, BodyProgramCanonicalValue>(StringComparer.Ordinal)
            {
                ["arrival"] = new(BodyProgramArgumentKind.DestinationArrival, null, null,
                    new BodyProgramDestinationArrival("destination_arrived",
                        new BodyProgramArrivalDestination(null, null, "dr1_AAAAAAAAAAAAAAAAAAAAAA"))),
            });

        authority.TryComplete(grant, TerminalSuccess(grant, refFact)).IsSuccess.Should().BeTrue(
            "a walk to a ref is a walk that arrived; the arrival must not be refused for naming the other arm");

        OpenBodyProgramJournalAuthority reopened = Open(store, catalog: catalog);
        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
        reopened.Snapshot.Programs.Single().Facts.Single().Values["arrival"].Arrival!.Destination.Ref
            .Should().Be("dr1_AAAAAAAAAAAAAAAAAAAAAA");
        reopened.Snapshot.Programs.Single().Facts.Single().Values["arrival"].Arrival!.Destination.Label
            .Should().BeNull();
    }

    [Fact]
    public void AnArrivalNamingBothALabelAndARefIsRefused()
    {
        // The other half of the same rule: one destination, one name. A writer that emitted both would leave a reader
        // choosing which is true, and the journal's job is to keep facts that have one meaning.
        BodyProgramValidation.IsValidArrival(new BodyProgramDestinationArrival("destination_arrived",
            new BodyProgramArrivalDestination("Town", null, "dr1_AAAAAAAAAAAAAAAAAAAAAA"))).Should().BeFalse();
        BodyProgramValidation.IsValidArrival(new BodyProgramDestinationArrival("destination_arrived",
            new BodyProgramArrivalDestination(null, null, null))).Should().BeFalse();
    }

    private static BodyProgramActionCatalog ArrivalCatalog() => new(7, new[]
    {
        new BodyProgramActionDescriptor("move_to_tile", 1, new[] { new BodyProgramArgumentDescriptor("tile", BodyProgramArgumentKind.Integer) }, new[] { new BodyProgramFactDescriptor("arrival", BodyProgramArgumentKind.DestinationArrival) }, new[] { new BodyProgramResourceTemplateClaim("actor", BodyProgramResourceTemplateValue.ScopePlayer) }),
    });
    private static ActionProgramCandidate ArrivalProgram() => new("program", new[]
    {
        new ActionProgramCandidateNode("first", "move_to_tile", RuntimeMap("tile", 7), Array.Empty<string>(), Bindings()),
    });
    private static RuntimeFact ArrivalFact(HostAdmissionGrant grant) => new(grant.ProgramId, grant.NodeId, grant.NodeAttempt, "arrival", new Dictionary<string, BodyProgramCanonicalValue>(StringComparer.Ordinal)
    {
        ["arrival"] = new(BodyProgramArgumentKind.DestinationArrival, null, null, new BodyProgramDestinationArrival("destination_arrived", new BodyProgramArrivalDestination("Town", null))),
    });
    private static OpenBodyProgramJournalAuthority Open(MemoryStore? store = null, BodyProgramActionCatalog? catalog = null, Func<BodyProgramPolicyIdentity>? policy = null, Func<long>? now = null) =>
        OpenBodyProgramJournalAuthority.Open(store ?? new MemoryStore(), catalog ?? Catalog(), Scope(), policy ?? (() => Policy()), now ?? (() => 10));
    private static NodeExecutionBinding Execution(HostAdmissionGrant grant) => grant.ExecutionBinding!;
    private static BodyProgramTerminalResult TerminalSuccess(HostAdmissionGrant grant, RuntimeFact fact) => new(Execution(grant), BodyProgramNodeOutcome.Succeeded, new[] { fact }, "receipt-1", "evidence-1", "postcondition-1");
    private static BodyProgramTerminalResult TerminalOutcome(HostAdmissionGrant grant, BodyProgramNodeOutcome outcome) => new(Execution(grant), outcome, Array.Empty<RuntimeFact>(), null, null, null);
    private static BodyProgramTerminalResult TerminalReason(HostAdmissionGrant grant, BodyProgramNodeOutcome outcome, string failureCode) =>
        new(Execution(grant), outcome, Array.Empty<RuntimeFact>(), null, null, null) { FailureCode = failureCode };
    private static BodyProgramTerminalResult TerminalWithFact(HostAdmissionGrant grant, BodyProgramNodeOutcome outcome, RuntimeFact fact) => new(Execution(grant), outcome, new[] { fact }, null, null, null);
    private static BodyProgramActionCatalog MultiFactCatalog() => new(7, new[]
    {
        new BodyProgramActionDescriptor("measure", 1, new[] { new BodyProgramArgumentDescriptor("tile", BodyProgramArgumentKind.Integer) }, new[] { new BodyProgramFactDescriptor("count", BodyProgramArgumentKind.Integer), new BodyProgramFactDescriptor("ready", BodyProgramArgumentKind.Boolean) }, new[] { new BodyProgramResourceTemplateClaim("actor", BodyProgramResourceTemplateValue.ScopePlayer) }),
    });
    private static ActionProgramCandidate MultiFactProgram() => new("program", new[]
    {
        new ActionProgramCandidateNode("first", "measure", RuntimeMap("tile", 7), Array.Empty<string>(), Bindings()),
    });
    private static BodyProgramActionCatalog Catalog() => new(7, new[]
    {
        new BodyProgramActionDescriptor("move_to_tile", 1, new[] { new BodyProgramArgumentDescriptor("tile", BodyProgramArgumentKind.Integer) }, new[] { new BodyProgramFactDescriptor("arrival", BodyProgramArgumentKind.Integer) }, new[] { new BodyProgramResourceTemplateClaim("actor", BodyProgramResourceTemplateValue.ScopePlayer) }),
        new BodyProgramActionDescriptor("till_soil", 1, new[] { new BodyProgramArgumentDescriptor("tile", BodyProgramArgumentKind.Integer) }, Array.Empty<BodyProgramFactDescriptor>(), new[] { new BodyProgramResourceTemplateClaim("actor", BodyProgramResourceTemplateValue.ScopePlayer) }),
    });
    private static ActionProgramCandidate OrderedConflictingProgram() => new("program", new[]
    {
        new ActionProgramCandidateNode("first", "move_to_tile", RuntimeMap("tile", 7), Array.Empty<string>(), Bindings()),
        new ActionProgramCandidateNode("second", "till_soil", RuntimeMap("tile", 8), new[] { "first" }, Bindings()),
    });
    private static ActionProgramCandidate Program(string programId, bool twoNodes = false)
    {
        ActionProgramCandidateNode first = new("first", "move_to_tile", RuntimeMap("tile", 7), Array.Empty<string>(), Bindings());
        return twoNodes ? new(programId, new[] { first, new ActionProgramCandidateNode("second", "till_soil", RuntimeMap("tile", 8), new[] { "first" }, Bindings("tile", new ActionProgramBinding("first", "arrival"))) }) : new(programId, new[] { first });
    }
    private static ActionProgramCandidate NoOutputFactProgram(string programId) => new(programId, new[]
    {
        new ActionProgramCandidateNode("first", "till_soil", RuntimeMap("tile", 8), Array.Empty<string>(), Bindings()),
    });

    /// <summary>Claim-disjoint actions so a program can hold a rejected node beside a still-live independent node.</summary>
    private static BodyProgramActionCatalog DisjointClaimsCatalog() => new(7, new[]
    {
        new BodyProgramActionDescriptor("move_to_tile", 1, new[] { new BodyProgramArgumentDescriptor("tile", BodyProgramArgumentKind.Integer) }, new[] { new BodyProgramFactDescriptor("arrival", BodyProgramArgumentKind.Integer) }, new[] { new BodyProgramResourceTemplateClaim("actor", BodyProgramResourceTemplateValue.ScopePlayer) }),
        new BodyProgramActionDescriptor("till_soil", 1, new[] { new BodyProgramArgumentDescriptor("tile", BodyProgramArgumentKind.Integer) }, Array.Empty<BodyProgramFactDescriptor>(), Array.Empty<BodyProgramResourceTemplateClaim>()),
    });
    private static ActionProgramCandidate IndependentProgram(string programId) => new(programId, new[]
    {
        new ActionProgramCandidateNode("first", "move_to_tile", RuntimeMap("tile", 7), Array.Empty<string>(), Bindings()),
        new ActionProgramCandidateNode("second", "till_soil", RuntimeMap("tile", 8), Array.Empty<string>(), Bindings()),
    });
    private static ActionProgramCandidate DependentProgram(string programId) => new(programId, new[]
    {
        new ActionProgramCandidateNode("first", "move_to_tile", RuntimeMap("tile", 7), Array.Empty<string>(), Bindings()),
        new ActionProgramCandidateNode("second", "till_soil", RuntimeMap("tile", 8), new[] { "first" }, Bindings()),
    });
    private static HostAdmissionGrant Grant(NodeAdmissionChallenge challenge) => new(challenge.ProgramId, challenge.NodeId, challenge.NodeAttempt, challenge.AdmissionAttempt, challenge.StopEpoch, challenge.CatalogRevision, challenge.PolicyIdentity, challenge.ActionId, challenge.CanonicalArguments, challenge.DerivedResourceClaims, challenge.DeadlineMs, "grant", "attachment_01", "host-policy_01");
    private static RuntimeFact Fact(HostAdmissionGrant grant) => new(grant.ProgramId, grant.NodeId, grant.NodeAttempt, "arrival", CanonicalMap("arrival", 7));
    private static BodyProgramPolicyIdentity Policy(string value = "policy-a", long revision = 1) => new(value, revision);
    private static BridgeScope Scope() => new("stardew", "save", "world", "player", "companion");
    private static IReadOnlyDictionary<string, ActionProgramBinding> Bindings(params object[] values) => values.Chunk(2).ToDictionary(pair => (string)pair[0], pair => (ActionProgramBinding)pair[1], StringComparer.Ordinal);
    private static IReadOnlyDictionary<string, BodyProgramRuntimeValue> RuntimeMap(string key, long value) => new Dictionary<string, BodyProgramRuntimeValue>(StringComparer.Ordinal) { [key] = new("integer", value.ToString(System.Globalization.CultureInfo.InvariantCulture)) };
    /// <summary>The declared arguments of the projected `cut_weeds` descriptor; `slot` is the equipped scythe's.</summary>
    private static IReadOnlyDictionary<string, BodyProgramRuntimeValue> WeedArguments(bool withSlot = true, bool withTargetId = true)
    {
        Dictionary<string, BodyProgramRuntimeValue> arguments = new(StringComparer.Ordinal)
        {
            ["x"] = new("integer", "20"),
            ["y"] = new("integer", "12"),
        };
        if (withTargetId) arguments["expectedTargetId"] = new("string", "weed_20_12");
        if (withSlot) arguments["slot"] = new("integer", "1");
        return arguments;
    }
    private static IReadOnlyDictionary<string, BodyProgramCanonicalValue> CanonicalMap(string key, long value) => new Dictionary<string, BodyProgramCanonicalValue>(StringComparer.Ordinal) { [key] = new(BodyProgramArgumentKind.Integer, value.ToString(System.Globalization.CultureInfo.InvariantCulture)) };
    private static IReadOnlyDictionary<string, BodyProgramCanonicalValue> CanonicalBooleanMap(string key, bool value) => new Dictionary<string, BodyProgramCanonicalValue>(StringComparer.Ordinal) { [key] = new(BodyProgramArgumentKind.Boolean, value ? "true" : "false") };
    private static IReadOnlyDictionary<string, string> Claims(string key, string value) => new Dictionary<string, string>(StringComparer.Ordinal) { [key] = value };
     private sealed class MemoryStore : IBodyProgramJournalStore
     {
         internal string? Value { get; private set; }
         internal BodyProgramJournalReadResult? ReadResult { get; set; }
         internal int WriteCount { get; private set; }
         public BodyProgramJournalReadResult Read() => this.ReadResult ?? (this.Value is null
             ? new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Empty, null)
             : new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Present, this.Value));
         public bool TryWrite(string encodedState, string? replacedSiblingFileName = null) { this.WriteCount++; this.Value = encodedState; return true; }
         internal void Set(string value) { this.ReadResult = null; this.Value = value; }
     }
}
