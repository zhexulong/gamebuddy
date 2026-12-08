using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// `a_durability_alarm_covers_only_actions_that_can_change_the_world`.
///
/// The durable journal exists so a response-loss retry cannot become a SECOND native execution of something that
/// already happened, and a terminal receipt it could not record is a real loss for an action that changed the world:
/// the execution coordinator refuses rather than report a change it cannot recover. For an action that changed nothing
/// the same failure means one missing row, and refusing takes away the only thing the action did.
///
/// Measured `round78`, game time 12:10, the instant a warp into `Mine` landed: a pure `express_emote` was answered
/// `execution_receipt_persistence_failed`, `MarkDurabilityFailure` circuit-broke the run, and an emote that touched no
/// world state was counted as a failure.
///
/// THE POPULATION IS THE CATALOGUE'S OWN EXECUTION ROWS, not a list here: every `FarmhandActionCatalog.Registrations` row of
/// kind `Execution` is crossed with the declaration that decides the alarm (`FarmhandActionCatalog.ChangesTheWorld`) and
/// driven through the REAL receipt funnel with the journal's write failing, so `refused-on-persistence` is observed rather
/// than described. The `ReadOnly` rows are named and excluded: they travel over their own read channels
/// (`navigation_read_request`, `observe_scene_request`) and can never arrive as an `execution_request`, so a request for
/// one does not exist to be journalled.
/// </summary>
public sealed class DurabilityAlarmScopeGateTests
{
    private const string ProbeReasonCode = "probe_native_ok";

    private readonly ITestOutputHelper output;

    public DurabilityAlarmScopeGateTests(ITestOutputHelper output) => this.output = output;

    [Fact]
    public void ADurabilityAlarmCoversOnlyActionsThatCanChangeTheWorld()
    {
        IReadOnlyList<FarmhandActionRegistration> population = FarmhandActionCatalog.Registrations
            .Where(row => row.Kind == FarmhandOperationKind.Execution)
            .ToList();
        List<string> readOnly = FarmhandActionCatalog.Registrations
            .Where(row => row.Kind != FarmhandOperationKind.Execution)
            .Select(row => row.ActionId)
            .ToList();
        List<string> mutating = population.Where(row => FarmhandActionCatalog.ChangesTheWorld(row.ActionId)).Select(row => row.ActionId).ToList();
        List<string> expression = population.Where(row => !FarmhandActionCatalog.ChangesTheWorld(row.ActionId)).Select(row => row.ActionId).ToList();
        var journalled = new List<string>();
        var refused = new List<string>();
        foreach (FarmhandActionRegistration row in population)
        {
            (bool Journalled, bool Refused) probe = ProbeDurability(row.ActionId);
            if (probe.Journalled)
                journalled.Add(row.ActionId);
            if (probe.Refused)
                refused.Add(row.ActionId);
        }

        string line = $"actions examined {population.Count} · mutating {mutating.Count} · expression {expression.Count} · refused-on-persistence {refused.Count}";
        this.output.WriteLine(line);
        this.output.WriteLine($"  read-only (not execution requests): {string.Join(", ", readOnly.OrderBy(id => id, StringComparer.Ordinal))}");
        this.output.WriteLine($"  journalled: {string.Join(", ", journalled.OrderBy(id => id, StringComparer.Ordinal))}");
        this.output.WriteLine($"  refused:    {string.Join(", ", refused.OrderBy(id => id, StringComparer.Ordinal))}");
        this.output.WriteLine($"  exempt:     {string.Join(", ", expression.OrderBy(id => id, StringComparer.Ordinal))}");

        mutating.Should().NotBeEmpty("every catalogued action is classified by one declaration");
        (mutating.Count + expression.Count).Should().Be(population.Count, because: $"every catalogued action is either mutating or expression · {line}");

        // THE DRIFT GATE, in the two directions this tree can still DERIVE. A NEW expression action must be decided: the
        // whole `Expression` group is a member, and the check below requires each member to state its native reason. The
        // reverse direction is BEHAVIOURAL rather than declarative, and it is the stronger half: `face_direction` is a
        // `Movement` action that writes only the actor's own facing (`Character.faceDirection`), so membership can no
        // longer equal the `Expression` group - that equivalence was a statement about a handler group, not about the
        // native calls. An action that DOES change the world is still caught the moment it is exempted, by the probe
        // below: its receipt is journalled, its write fails, and the funnel that must refuse it no longer does, so
        // `refused` stops equalling `journalledMutating`.
        HashSet<string> exempt = new(FarmhandActionCatalog.ActionsThatChangeNothing.Keys, StringComparer.Ordinal);
        HashSet<string> declaredExpression = population
            .Where(row => row.HandlerGroup == FarmhandActionHandlerGroup.Expression)
            .Select(row => row.ActionId)
            .ToHashSet(StringComparer.Ordinal);
        // AN EXPRESSION ACTION IS DECIDED, NOT NECESSARILY EXEMPT. The group is a handler taxonomy; this catalogue now has a
        // member that changes the world through it - `offer_gift_to_player` sends a proposal the RECIPIENT answers and the item
        // moves only then - so "Expression implies changes nothing" was a statement about the group's original members, not about
        // the group. What this gate is named for still holds: a world-changing Expression action must be under the alarm.
        List<string> expressionThatChangesTheWorld = declaredExpression.Intersect(mutating, StringComparer.Ordinal).ToList();
        this.output.WriteLine($"  expression actions that change the world: {string.Join(", ", expressionThatChangesTheWorld.OrderBy(id => id, StringComparer.Ordinal))}");
        // COVERED MEANS JOURNALLED OR REFUSED: the alarm's job is that a world-changing action never writes without a durable record,
        // and a funnel that refuses it when persistence is broken is the other half of the same job.
        List<string> uncoveredExpression = expressionThatChangesTheWorld
            .Where(id => !journalled.Contains(id) && !refused.Contains(id))
            .ToList();
        uncoveredExpression.Should().BeEmpty(
            because: $"an Expression action that changes the world must still be journalled by the durability alarm · uncovered {string.Join(", ", uncoveredExpression)} · {line}");
        declaredExpression.Except(exempt, StringComparer.Ordinal).Except(mutating, StringComparer.Ordinal).Should().BeEmpty(
            because: $"every action in the catalogue's Expression group is either exempt with its native reason or declared as changing the world · {line}");
        exempt.Should().BeSubsetOf(population.Select(row => row.ActionId), "an exemption names a catalogued action, never an id nobody serves");
        FarmhandActionCatalog.ActionsThatChangeNothing.Should().OnlyContain(entry => entry.Value.Length > 60, "each exemption states the native reason it cannot change the world");

        // THE GATE. An expression action the funnel refuses is the defect this test exists for, and it is named.
        List<string> refusedExpression = refused.Intersect(expression, StringComparer.Ordinal).ToList();
        refusedExpression.Should().BeEmpty(
            because: $"an expression action loses nothing by an unjournalled receipt, so a durability failure must never refuse it (offenders: {string.Join(", ", refusedExpression)}) · {line}");

        // AND THE ALARM IS STILL ARMED WHERE IT MATTERS: every journalled action that changes the world is refused.
        List<string> journalledMutating = journalled.Where(FarmhandActionCatalog.ChangesTheWorld).ToList();
        journalledMutating.Should().NotBeEmpty(
            because: $"the probe must observe a real alarm, not an empty population · {line}");
        refused.Should().BeEquivalentTo(
            journalledMutating,
            because: $"a receipt the journal could not record refuses exactly the actions that changed the world · {line}");
    }

    /// <summary>
    /// The falsifier: the SAME write fails for an expression action and for one that changes the world, and only the
    /// second is refused.
    ///
    /// The expression arm goes through the bridge exactly as `round78` did - `TryExecute` admits the request, the
    /// handler performs the native effect, and the receipt the funnel cannot journal still reaches the caller. The
    /// world-changing arm is a WALK (`navigate_to_destination`) driven through the same durable ingress: the journal can
    /// only express a request whose arguments are a destination, an emote or a direction
    /// (<see cref="FarmhandCanonicalRequest.TryCreate"/>), so a coordinate action such as `cut_weeds` has no canonical
    /// form to record at all and the walk is the world-changing half the alarm can actually be armed for.
    /// </summary>
    [Fact]
    public void TheSameWriteFailureLetsAnExpressionActionThroughAndStillRefusesAWorldChangingAction()
    {
        // ---- ARM ONE: `express_emote`, end to end through the bridge's own execution entry.
        var emotePersistence = new FakeModGlobalDataPersistence { WritesBeforeFailure = 1 };
        BridgeScope emoteScope = CreateScope("durability-emote");
        FarmhandCapabilityPublication emotePublication = FarmhandCapabilityPublication.Initial(
            new HashSet<string>(StringComparer.Ordinal) { "express_emote" });
        var emoteReceipts = new List<LocalExecutionReceipt>();
        var emoteExecutions = new ExecutionManager(
            new DummyMonitor(),
            () => emotePublication,
            receiptPublished: emoteReceipts.Add,
            executionJournal: new FarmhandExecutionJournal(emotePersistence),
            executionScope: emoteScope);
        var emoteRouter = new FarmhandActionRouter();
        emoteRouter.Register(
            FarmhandActionCatalog.Registrations.Single(row => row.ActionId == "express_emote"),
            new SucceededProbeHandler());
        const string emoteToken = "durability_emote_token_0123456789";
        var emoteSession = new BridgeSession(emoteExecutions, emoteRouter, emoteScope, emoteToken, () => emotePublication);
        emoteSession.TryAuthenticate(1, CreateHelloEnvelope(emoteScope, emoteToken), out _, out string emoteAuthReason).Should().BeTrue(emoteAuthReason);

        emoteSession.TryExecute(
            1,
            CreateExecEnvelope(emoteScope, "req_emote_write_loss", "idem_emote_write_loss", "express_emote", new BridgeExecutionArgs { Emote = "note" }),
            out BridgeEnvelope<BridgeReceipt>? emoteResponse,
            out string emoteReason).Should().BeTrue(emoteReason);
        emoteReason.Should().Be("accepted", "an emote she actually performed is answered, not refused over a row that records no world change");
        emoteResponse.Should().NotBeNull();
        emoteResponse!.Payload.State.Should().Be("succeeded");
        emoteResponse.Payload.ReasonCode.Should().Be(ProbeReasonCode);
        emoteReceipts.Should().ContainSingle("the emote reached the fact stream");
        emoteExecutions.HasDurabilityFailure("req_emote_write_loss").Should().BeFalse("the expression action is not quarantined for a missing journal row");

        // ---- ARM TWO: `navigate_to_destination`, the same failing write, the same funnel.
        FarmhandActionCatalog.ChangesTheWorld("navigate_to_destination").Should().BeTrue("a walk moves her across the world");
        var walkPersistence = new FakeModGlobalDataPersistence();
        BridgeScope walkScope = CreateScope("durability-walk");
        FarmhandCapabilityPublication walkPublication = FarmhandCapabilityPublication.Initial(
            new HashSet<string>(StringComparer.Ordinal) { "navigate_to_destination" });
        var walkReceipts = new List<LocalExecutionReceipt>();
        var walkExecutions = new ExecutionManager(
            new DummyMonitor(),
            () => walkPublication,
            receiptPublished: walkReceipts.Add,
            executionJournal: new FarmhandExecutionJournal(walkPersistence),
            executionScope: walkScope);
        var walkRequest = WireExecutionRequest.From(
            "req_walk_write_loss",
            "navigate_to_destination",
            new BridgeExecutionArgs { Destination = new BridgeNavigationDestinationSelector("label", "Farm", null) },
            "idem_walk_write_loss",
            expectedRevision: 0,
            deadlineMs: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
        walkExecutions.TryAdmitNavigation(walkRequest, "exec_walk_write_loss", out string walkAdmission).Should().BeTrue(walkAdmission);
        walkPersistence.FailWrites = true;
        ((IExecutionLedger)walkExecutions).RememberTerminal(
            walkRequest.RequestId,
            "exec_walk_write_loss",
            ExecutionState.Succeeded,
            ProbeReasonCode,
            "native_dispatched=true");

        walkExecutions.HasDurabilityFailure(walkRequest.RequestId).Should().BeTrue("a world change we could not record is the alarm");
        walkReceipts.Should().BeEmpty("an unpersisted world change never becomes a public receipt");

        const string walkToken = "durability_walk_token_0123456789a";
        var walkRouter = new FarmhandActionRouter();
        var walkSession = new BridgeSession(walkExecutions, walkRouter, walkScope, walkToken, () => walkPublication);
        walkSession.TryAuthenticate(1, CreateHelloEnvelope(walkScope, walkToken), out _, out string walkAuthReason).Should().BeTrue(walkAuthReason);
        var query = new BridgeEnvelope<BridgeExecutionReceiptQuery>(
            BridgeProtocol.Version,
            "msg_walk_query",
            "corr_walk_query",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            walkScope,
            "execution_receipt_query",
            new BridgeExecutionReceiptQuery(walkRequest.RequestId, walkRequest.IdempotencyKey));
        walkSession.TryQueryExecutionReceipt(1, query, out BridgeEnvelope<BridgeReceipt>? walkResponse, out string walkReason).Should().BeFalse();
        walkReason.Should().Be("execution_receipt_persistence_failed:persistence_write_failed");
        walkResponse.Should().BeNull();
    }

    /// <summary>
    /// One catalogue row, driven through the real funnel: admit it durably (or observe that this ingress will not), then
    /// fail the journal's writes and mint the terminal the dispatch would have minted.
    ///
    /// `Journalled` is the observation that the Mod tried to record this action at all - an action that is never
    /// journalled has no write to fail, so no persistence failure can refuse it - and `Refused` is
    /// `HasDurabilityFailure`, the quarantine <see cref="BridgeSession"/> answers
    /// `execution_receipt_persistence_failed:&lt;cause&gt;` from.
    /// </summary>
    private static (bool Journalled, bool Refused) ProbeDurability(string actionId)
    {
        var persistence = new FakeModGlobalDataPersistence();
        BridgeScope scope = CreateScope($"durability-probe-{actionId}");
        FarmhandCapabilityPublication publication = FarmhandCapabilityPublication.Initial(
            new HashSet<string>(StringComparer.Ordinal) { actionId });
        var executions = new ExecutionManager(
            new DummyMonitor(),
            () => publication,
            executionJournal: new FarmhandExecutionJournal(persistence),
            executionScope: scope);
        string requestId = $"req_probe_{actionId}";
        string executionId = $"exec_probe_{actionId}";
        BridgeExecutionRequest request = ProbeRequest(actionId, requestId);
        bool Journalled = request.Args.Destination is not null
            ? executions.TryAdmitNavigation(request, executionId, out _)
            : executions.TryAdmitCandidate(request, executionId, out _);
        if (!Journalled)
            return (false, false);

        persistence.FailWrites = true;
        ((IExecutionLedger)executions).RememberTerminal(requestId, executionId, ExecutionState.Succeeded, ProbeReasonCode, "native_dispatched=true");
        return (true, executions.HasDurabilityFailure(requestId));
    }

    /// <summary>
    /// The probe's request carries EVERY argument the row DECLARES (<see cref="DeclaredExecutionArgs"/>), so the request is
    /// the one the wire parser admits for that row and no action list is written here.
    ///
    /// <para>
    /// IT USED TO CARRY ONLY THE FAMILY ARGUMENTS (`destination`, `emote`, `direction`), which meant the request for a
    /// coordinate action was an argument-less one: `move_to_tile` requires `x` and `y`, so the hand-built literal had been
    /// dispatching a request the Mod's own parser refuses.
    /// </para>
    /// </summary>
    private static BridgeExecutionRequest ProbeRequest(string actionId, string requestId) =>
        WireExecutionRequest.From(
            requestId,
            actionId,
            DeclaredExecutionArgs.For(actionId),
            $"idem_probe_{actionId}",
            expectedRevision: 0,
            deadlineMs: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);

    private static BridgeScope CreateScope(string suffix) => new(
        $"save-{suffix}",
        $"world-{suffix}",
        $"player-{suffix}",
        $"companion-{suffix}",
        $"session-{suffix}");

    private static BridgeEnvelope<BridgeHello> CreateHelloEnvelope(BridgeScope scope, string token) =>
        new(BridgeProtocol.Version, "msg_hello", "corr_hello", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), scope, "hello", new BridgeHello(token));

    private static BridgeEnvelope<BridgeExecutionRequest> CreateExecEnvelope(
        BridgeScope scope,
        string requestId,
        string idempotencyKey,
        string action,
        BridgeExecutionArgs args) =>
        WireExecutionRequest.Envelope(scope, requestId, action, args, idempotencyKey, 0, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);

    /// <summary>
    /// Stands in for a handler whose native effect succeeded, on the real registration: the funnel is the subject, not
    /// the native call. The execution id is the one the bridge bound before routing, so the receipt matches its
    /// journalled tuple.
    /// </summary>
    private sealed class SucceededProbeHandler : IFarmhandActionHandler
    {
        public LocalExecutionReceipt Execute(BridgeExecutionRequest request, IExecutionLedger ledger)
        {
            string executionId = ledger is IDispatchExecutionLedger dispatch
                && dispatch.TryGetBoundExecutionId(request.RequestId, out string bound)
                ? bound
                : request.RequestId;
            return ledger.RememberTerminal(
                request.RequestId,
                executionId,
                ExecutionState.Succeeded,
                ProbeReasonCode,
                "native_dispatched=true");
        }
    }

    /// <summary>
    /// The journal's two file operations, with the failure the live run hit: every write after the first one fails, so
    /// the admission lands and the receipt's own transition does not.
    /// </summary>
    private sealed class FakeModGlobalDataPersistence : IModGlobalDataPersistence
    {
        private FarmhandExecutionJournalState? state;

        internal bool FailWrites { get; set; }

        internal int? WritesBeforeFailure { get; set; }

        internal FarmhandExecutionJournalState? State => this.state;

        public FarmhandExecutionJournalState? Read(string key) => this.state;

        public bool TryWrite(string key, FarmhandExecutionJournalState value)
        {
            if (this.WritesBeforeFailure is { } budget)
            {
                if (budget <= 0)
                    return false;
                this.WritesBeforeFailure = budget - 1;
            }
            if (this.FailWrites)
                return false;

            this.state = value;
            return true;
        }
    }
}
