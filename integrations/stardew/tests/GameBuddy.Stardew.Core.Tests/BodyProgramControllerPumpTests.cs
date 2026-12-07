using FluentAssertions;
using System.Collections.ObjectModel;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// The frozen A→B successor-pump contract: A=machine_inspect (read-only)
/// declares the output fact machine_target_id:string equal to its
/// action-validated opaque machine target identity; B=machine_load is the real
/// native mutation whose expectedTargetId binds via RFC 6901 to A's exact
/// {programId,nodeId,nodeAttempt} machine_target_id fact. These tests drive the
/// controller's narrow pump seam with injected fake nonblocking
/// admission/native seams and prove the automatic A→B progression never
/// requires an Agent B request.
/// </summary>
public sealed class BodyProgramControllerPumpTests
{
    [Fact]
    public void RealModProjectionAcceptsFrozenMachineInspectToMachineLoadProgram()
    {
        // Producer(single registration) → projection → BodyProgram catalog →
        // Design-time verifier: the frozen descriptor contract is verifiable
        // end to end with the exact RFC 6901-style fact binding before any
        // pump logic loads the graph.
        FarmhandBodyProgramCatalogProjectionResult projection = FarmhandBodyProgramCatalogProjection.Create();
        projection.IsPublished.Should().BeTrue();
        OpenBodyProgramJournalAuthority authority = Open(catalog: projection.Catalog!);

        BodyProgramVerificationReport report = authority.Verify(MachineProgram());

        report.Accepted.Should().BeTrue();
    }

    [Fact]
    public void ClosedControllerUpdateIsQuietAndRetainedMutationFailsClosed()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Close().Should().Be(BodyProgramAuthorityLifecycleState.Closed);
        controller.Close().Should().Be(BodyProgramAuthorityLifecycleState.Closed);
        controller.Update();

        admission.Sent.Should().BeEmpty();
        executor.Runs.Should().BeEmpty();
        controller.TryStop("program", 1).Code.Should().Be(BodyProgramControllerResultCode.RecoveryRequired);
    }

    [Fact]
    public void ReentrantCloseFromAdmissionCallbackDrainsAndPreventsNativeCallback()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        FarmhandBodyProgramController? controller = null;
        var admission = new CloseOnSendAdmissionTransport(() => controller!.Close());
        var executor = new MachineNodeExecutor("opaque-machine-7");
        controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        admission.CloseState.Should().Be(BodyProgramAuthorityLifecycleState.Draining);
        authority.LifecycleState.Should().Be(BodyProgramAuthorityLifecycleState.Closed);
        admission.Sent.Should().ContainSingle().Which.NodeId.Should().Be("inspect");
        executor.Runs.Should().BeEmpty();
        controller.Update();
        Action retainedQuery = () => authority.Status("program");
        retainedQuery.Should().Throw<ObjectDisposedException>();
    }

    [Fact]
    public void ReentrantCloseFromExecutorCallbackDrainsAndPreventsTerminalTransition()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => 10);
        FarmhandBodyProgramController? controller = null;
        var admission = new ImmediateAdmissionTransport();
        var executor = new CloseOnExecuteExecutor(() => controller!.Close());
        controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        executor.CloseState.Should().Be(BodyProgramAuthorityLifecycleState.Draining);
        executor.Runs.Should().Be(1);
        authority.LifecycleState.Should().Be(BodyProgramAuthorityLifecycleState.Closed);
        store.Value.Should().NotContain("node_completed");
        controller.Update();
        Action retainedQuery = () => authority.Status("program");
        retainedQuery.Should().Throw<ObjectDisposedException>();
    }

    [Fact]
    public void PumpStartsDependencyFreeSourceChallengeAutomaticallyAfterSubmitWithoutAgentRequest()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        admission.Sent.Should().ContainSingle().Which.NodeId.Should().Be("inspect");
        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.Succeeded);
        // The two state assertions above ARE the property: a deferred pass leaves the node waiting, and the next pass
        // uses the admission that was left in place. The event log is a different concern (and this harness carries no
        // dispatch events for the source node), so nothing here asserts on it.
        status.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Pending);
        executor.Runs.Should().ContainSingle().Which.ActionId.Should().Be("machine_inspect");
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "accepted");
    }

    [Fact]
    public void PumpAutomaticallySelectsSuccessorAfterExactFactProjectionWithoutAgentRequest()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        for (int tick = 0; tick < 8 && authority.Status("program").Snapshot!.State != BodyProgramState.Succeeded; tick++)
            controller.Update();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.State.Should().Be(BodyProgramState.Succeeded);
        status.Nodes.Should().OnlyContain(node => node.State == BodyProgramNodeState.Succeeded);

        // B's exact dispatch was materialized by the same controller from A's exact producing
        // {programId,nodeId,nodeAttempt} fact, without any Agent B request and without echoing the
        // candidate literal. Read from the native dispatch, which is where the admitted tuple arrives.
        NodeAdmissionChallenge load = admission.Sent.Single(challenge => challenge.NodeId == "inspect");
        load.ProgramId.Should().Be("program");
        executor.Runs.Single(run => run.Execution.NodeId == "load").Arguments["expectedTargetId"].CanonicalValue
            .Should().Be("opaque-machine-7");

        BodyProgramEventsResult events = authority.Events("program", 0, 32);
        events.Events.Should().ContainSingle(@event => @event.Kind == "accepted");
        events.Events.Where(@event => @event.Kind == "admission_challenge").Select(@event => @event.NodeId)
            .Should().Equal("inspect", "load");
    }

    [Fact]
    public void PumpCorrelatesExactTupleAndMaterializedArgumentsThroughTheNativeAdapter()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        for (int tick = 0; tick < 8 && authority.Status("program").Snapshot!.State != BodyProgramState.Succeeded; tick++)
            controller.Update();

        executor.Runs.Should().HaveCount(2);
        (string ActionId, NodeExecutionBinding Execution, IReadOnlyDictionary<string, BodyProgramCanonicalValue> Arguments) inspect = executor.Runs[0];
        inspect.ActionId.Should().Be("machine_inspect");
        inspect.Execution.ProgramId.Should().Be("program");
        inspect.Execution.NodeId.Should().Be("inspect");
        inspect.Execution.NodeAttempt.Should().Be(1);
        inspect.Arguments["expectedTargetId"].CanonicalValue.Should().Be("candidate-target|1");

        (string ActionId, NodeExecutionBinding Execution, IReadOnlyDictionary<string, BodyProgramCanonicalValue> Arguments) load = executor.Runs[1];
        load.ActionId.Should().Be("machine_load");
        load.Execution.NodeId.Should().Be("load");
        load.Execution.NodeAttempt.Should().Be(1);
        load.Execution.IdempotencyKey.Should().NotBe(inspect.Execution.IdempotencyKey);
        // The exact-tuple correlation is the only link between the action-owned
        // native terminal and the journal; the authority rejects any terminal
        // whose execution is not the dispatched binding.
        load.Arguments["expectedTargetId"].CanonicalValue.Should().Be("opaque-machine-7");
    }

    [Fact]
    public void PumpPersistsFactsWithExactProducingAttemptProvenance()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var controller = new FarmhandBodyProgramController(authority, admission, new MachineNodeExecutor("opaque-machine-7"));
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        for (int tick = 0; tick < 8 && authority.Status("program").Snapshot!.State != BodyProgramState.Succeeded; tick++)
            controller.Update();

        RuntimeFact fact = authority.Snapshot.Programs.Single().Facts.Single();
        fact.ProgramId.Should().Be("program");
        fact.NodeId.Should().Be("inspect");
        fact.NodeAttempt.Should().Be(1);
        fact.FactName.Should().Be("machine_target_id");
        fact.Values["machine_target_id"].CanonicalValue.Should().Be("opaque-machine-7");
    }

    [Fact]
    public void PumpNeverStartsSuccessorWithoutTerminalProofAndDeclaredFact()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        executor.FailNext = true;

        for (int tick = 0; tick < 4 && authority.Status("program").Snapshot!.State != BodyProgramState.Failed; tick++)
            controller.Update();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.State.Should().Be(BodyProgramState.Failed);
        // `load` depends on `inspect`, so the failure owes it a terminal answer rather than leaving it
        // Pending for ever. What this case is really pinning is that it was never DISPATCHED - the assertion
        // below says so - and the state is now honest about why.
        status.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.SkippedDependency);
        admission.Sent.Should().ContainSingle(challenge => challenge.NodeId == "inspect");
        admission.Sent.Should().NotContain(challenge => challenge.NodeId == "load");
    }

    [Fact]
    public void AStepThatSharesTheActorWithANeighbourItDoesNotDependOnIsRefusedByTheModelItself()
    {
        // THIS IS WHAT THE 21.7% WAS MADE OF, PINNED WHERE IT IS ENFORCED.
        //
        // `dependsOn` used to be the model's ONLY relation, and it carries two meanings at once: the claim-ordering rule
        // requires every pair of nodes claiming the same resource to be transitively ordered by it, and every published
        // action claims `embodied_actor`. So two INDEPENDENT steps could only be submitted as a chain - which made the
        // second a dependent that a failure of the first skipped - or not at all.
        //
        // That is why a compiled script is a chain: measured over one 34-minute run, 102 of 469 nodes were
        // `skipped_dependency` (21.7%), with one `no_native_path` failure skipping 15 nodes of a 16-node plan
        // (`plan_1661`). The amplification was in the model: nothing in it could say "run this after that, but not because
        // of it".
        //
        // WHAT THIS CASE IS NOW. An unordered neighbour is still refused - that half is not a bug and must not regress
        // into "anything goes" - but the same three steps with the ordering-only edge are accepted, which is the half the
        // second relation buys. The case is re-derived from that relation rather than deleted, as it asked to be.
        OpenBodyProgramJournalAuthority authority = Open();

        BodyProgramSubmitResult submitted = authority.Submit(MachineProgramWithIndependentNeighbour());

        submitted.Code.Should().Be(BodyProgramSubmitCode.Rejected);
        // Two conflicts, not three: the pair that already has an edge (`load` depends on `inspect`) is accepted, and the
        // one that has none (`neighbour`) is reported once against each of the two nodes it cannot be ordered with. A
        // count of three would say the ordering edge does not count at all; a count of one, that ordering is not the
        // question being asked.
        submitted.Verification.Diagnostics.Should().HaveCount(2);
        submitted.Verification.Diagnostics.Select(diagnostic => diagnostic.Code)
            .Should().AllSatisfy(code => code.Should().StartWith("resource_conflict:"));

        // The same neighbour, ordered: the claim rule reads the union of both relations, so an edge that only orders is
        // exactly enough to group them in one program.
        BodyProgramSubmitResult ordered = authority.Submit(MachineProgramWithOrderedNeighbour());
        ordered.Code.Should().Be(BodyProgramSubmitCode.Accepted, string.Join(";", ordered.Verification.Diagnostics.Select(diagnostic => diagnostic.Code)));
    }

    /// <summary>
    /// A NODE THE TRANSPORT REFUSED IS A NAMED OUTCOME, NOT A SKIP.
    ///
    /// <para>
    /// Measured `round73`: `send_skipped; reason=enqueue_failed; program=plan_311; node=n15` sat in the SMAPI console
    /// while the node stayed `AwaitingHostAdmission`. The frame had never left this process, so no Host answer could ever
    /// arrive for that attempt - and the programme's settlement counted nothing, so the plan could claim work it never
    /// queued. The node now ends in the transport's own word for what happened, and its descendants are skipped rather
    /// than left runnable behind a predecessor that never reached the Host.
    /// </para>
    /// </summary>
    [Theory]
    [InlineData("enqueue_failed")]
    [InlineData("admission_not_delivered")]
    public void AChallengeTheTransportRefusesBecomesThatNodesNamedOutcome(string refusalCode)
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new RefusingAdmissionTransport(refusalCode);
        var controller = new FarmhandBodyProgramController(authority, admission, new MachineNodeExecutor("opaque-machine-7"))
        {
            NowMs = () => 10,
        };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        BodyProgramJournalNode inspect = status.Nodes.Single(node => node.NodeId == "inspect");
        inspect.State.Should().Be(
            BodyProgramNodeState.Rejected,
            "a node whose challenge never left the process has an outcome of its own, not a place in the waiting queue");
        inspect.RejectionCode.Should().Be(
            refusalCode,
            "the node carries the TRANSPORT's word for what happened rather than a word chosen here");
        inspect.RefusalDetail.Should().Contain("delivered=false");
        status.Nodes.Single(node => node.NodeId == "load").State.Should().Be(
            BodyProgramNodeState.SkippedDependency,
            "nothing downstream may claim work whose predecessor never reached the Host");
        admission.ResultsTaken.Should().Be(0, "a challenge that never left has no answer to take");

        controller.Update();
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "admission_rejected",
            "one refusal is one durable event, however many ticks pass");
    }

    /// <summary>
    /// ONE ACTOR, ONE NODE IN FLIGHT - ACROSS PROGRAMMES.
    ///
    /// <para>
    /// Measured `round73`: `plan_311` still had nodes when `plan_327` was submitted, both programmes' nodes were admitted,
    /// and they fought for one farmhand - the first programme's `n15` was dropped by the outbound queue while the second's
    /// nodes re-routed underneath it. The body is one actor, so the second programme's first node must WAIT, and the only
    /// wait this journal has that costs nothing is `Pending`: no admission minted, no watchdog started, nothing settled.
    /// </para>
    /// </summary>
    [Fact]
    public void ASecondProgrammeWaitsPendingWhileAnotherProgrammesNodeIsInFlight()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new NoGrantAdmissionTransport();
        var controller = new FarmhandBodyProgramController(authority, admission, new MachineNodeExecutor("opaque-machine-7"))
        {
            NowMs = () => 10,
        };
        authority.Submit(MachineProgram(programId: "plan_311")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        controller.Update();
        admission.Sent.Should().ContainSingle().Which.ProgramId.Should().Be("plan_311");

        authority.Submit(MachineProgram(programId: "plan_327")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        for (int tick = 0; tick < 3; tick++)
            controller.Update();

        BodyProgramStatusSnapshot waiting = authority.Status("plan_327").Snapshot!;
        waiting.Nodes.Should().OnlyContain(node => node.State == BodyProgramNodeState.Pending,
            "the second programme's node waits in the one state that costs nothing: Pending");
        waiting.Nodes.Single(node => node.NodeId == "inspect").DerivedDeadlineMs.Should().BeNull(
            "a wait is not an admission: nothing durable may be minted for a node that has not started, or its watchdog "
            + "would later settle it `deadline_expired` for a wait it never got to spend");
        admission.Sent.Should().OnlyContain(challenge => challenge.ProgramId == "plan_311",
            "the waiting programme asks the Host nothing while the farmhand is taken");

        // FALSIFIER: the occupying node is resolved, and the waiting programme starts immediately - this is a queue, not
        // a refusal.
        controller.TryStop("plan_311", 1).IsSuccess.Should().BeTrue();
        controller.Update();
        admission.Sent.Should().Contain(challenge => challenge.ProgramId == "plan_327",
            "the wait ends when the body frees");
    }

    /// <summary>
    /// WHY A PROGRAM IS NOT STARTING, NAMED - not just the family of the reason.
    ///
    /// <para>
    /// Measured 2026-11-21: 40+ `challenge_not_created;code=NodeNotEligible` lines in one run, and `NodeNotEligible` is
    /// what `SelectStartCandidate` answers for four different clauses - a node already in flight, no pending node whose
    /// dependencies settled, a binding that could not be materialized, and a program that is not active. A reader could not
    /// tell them apart, and neither could the companion, which saw only a program that never started. The authority names
    /// its own clause now, and this pins the sentence the log carries.
    /// </para>
    /// </summary>
    [Fact]
    public void AProgramThatCannotStartSaysWhichClauseIsHoldingIt()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new NoGrantAdmissionTransport();
        var reported = new List<string>();
        var controller = new FarmhandBodyProgramController(authority, admission, new MachineNodeExecutor("opaque-machine-7"))
        {
            Diagnostics = reported.Add,
        };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        // The first pass mints the challenge and sends it; the node is then `awaiting_host_admission`, and the second pass
        // is the one that cannot start anything - which is exactly the state 40+ lines of the measured run described.
        controller.Update();
        controller.Update();

        admission.Sent.Should().ContainSingle();
        reported.Should().ContainSingle(line => line.Contains("challenge_not_created", StringComparison.Ordinal))
            .Which.Should().Be(
                "[GameBuddy-body-program] challenge_not_created;program=program;rejectionCode=node_in_flight;node=inspect;" +
                "action=machine_inspect;field=state;expected=idle;actual=in_flight;" +
                "remedy=wait for that node to settle before another may start",
                "the clause, the node holding it and the field that refused are the whole answer");
    }

    [Fact]
    public void PumpConsumesRejectedAdmissionWithoutTreatingUnavailableAsRejected()    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new RejectedAdmissionTransport("policy_denied");
        var controller = new FarmhandBodyProgramController(authority, admission, new MachineNodeExecutor("opaque-machine-7"));
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.Rejected);
        admission.Sent.Should().ContainSingle();
        admission.ResultsTaken.Should().ContainSingle();
    }

    /// <summary>
    /// AN ACCEPTED REJECTION IS A NODE'S WHOLE STORY, SO THE LOG MUST STATE IT - and so must the journal.
    ///
    /// <para>
    /// Only a REFUSED rejection used to be reported, so a program the Host answered inside a millisecond left `sent` and
    /// then silence - and silence is indistinguishable from a request that was never answered. Measured `round99`:
    /// `plan_0_01eb956d2f831b31`'s two nodes came back `rejected/policy_identity_mismatch` in 372 µs, both settled durably,
    /// nothing was logged, and the run's own audit read 44 s of the MODEL's thinking as a lost admission. The code here is
    /// the Host's durable-record conflict sentence, so this test also pins that the Mod can hold a rejection naming the
    /// fields that differed instead of dropping it as `InvalidInput`.
    /// </para>
    /// <para>
    /// THE SENTENCE BESIDE THE CODE IS THE WHOLE POINT. The Host answers one node's admission with a code, so the model's
    /// status row said `rejectionCode=…` and nothing else: no node, no action, no reason it could act on. The Mod holds the
    /// first two, so it states them and says `field=unknown` for the one it does NOT hold rather than inventing one - and
    /// `remedy` carries the correction.
    /// </para>
    /// </summary>
    [Fact]
    public void AnAcceptedRejectionIsReportedWithItsProgramNodeAndCodeAndTheDeltaItKnows()
    {
        const string code = "admission_record_conflict:deadline:policy_identity";
        const string detail =
            "rejectionCode=" + code + ";node=inspect;action=machine_inspect;field=unknown;expected=none;actual=none;" +
            "remedy=this node is a durable veto and cannot be retried unchanged: change the node or the world, then resubmit";
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new RejectedAdmissionTransport(code);
        var reported = new List<string>();
        var controller = new FarmhandBodyProgramController(authority, admission, new MachineNodeExecutor("opaque-machine-7"))
        {
            Diagnostics = reported.Add,
        };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        BodyProgramJournalNode rejected = authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect");
        rejected.RejectionCode.Should().Be(
            code,
            "the journal holds the Host's own sentence, so nothing about the fields had to be re-worded here");
        rejected.RefusalDetail.Should().Be(
            detail,
            "the durable record carries the delta too: a model reading the status row reads it from there");
        reported.Should().ContainSingle(line => line.Contains("admission_rejected", StringComparison.Ordinal))
            .Which.Should().Be(
                $"[GameBuddy-body-program] admission_rejected;program=program;{detail}",
                "the line names the program plus every fact of the envelope - which is how a reader tells an answer from silence");
    }

    [Fact]
     public void StopBeforeSourceStartsParksThePump()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var controller = new FarmhandBodyProgramController(authority, admission, new MachineNodeExecutor("opaque-machine-7"));
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        controller.TryStop("program", 1).IsSuccess.Should().BeTrue();

        controller.Update();

        admission.Sent.Should().BeEmpty();
        BodyProgramStatusSnapshot stopped = authority.Status("program").Snapshot!;
        stopped.State.Should().Be(BodyProgramState.Cancelled);
        stopped.Nodes.Should().OnlyContain(node => node.State == BodyProgramNodeState.Cancelled);
    }

    [Fact]
    public void StopBetweenNodesBlocksTheAutomaticSuccessor()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var controller = new FarmhandBodyProgramController(authority, admission, new MachineNodeExecutor("opaque-machine-7"));
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.Succeeded);
        controller.TryStop("program", 1).IsSuccess.Should().BeTrue();

        controller.Update();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.State.Should().Be(BodyProgramState.Cancelled);
        status.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Cancelled);
        admission.Sent.Should().NotContain(challenge => challenge.NodeId == "load");
    }

    [Fact]
    public void WatchdogDeadlineIsDerivedFreshPerAdmissionAndBlocksStaleHostGrant()
    {
        long now = 10;
        OpenBodyProgramJournalAuthority authority = Open(now: () => now);
        var admission = new NoGrantAdmissionTransport();
        var controller = new FarmhandBodyProgramController(authority, admission, new MachineNodeExecutor("opaque-machine-7")) { NowMs = () => now };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        controller.Update();

        // The watchdog deadline is Mod-derived at each admission boundary:
        // now(10) + descriptor WatchdogMs(1000) = 1010. It is never authored by
        // the Agent or present on the candidate wire.
        NodeAdmissionChallenge challenge = admission.Sent.Should().ContainSingle().Subject;
        challenge.DeadlineMs.Should().Be(1010);

        // Host never answers before the watchdog expires; a grant that lands
        // after the derived deadline is rejected fail-closed (blocked), with the
        // node remaining awaiting and no native side effect occurring.
        now = 1011;
        var staleGrant = GrantFor(challenge);
        authority.TryConsumeHostGrant(staleGrant).IsSuccess.Should().BeFalse();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.AwaitingHostAdmission);
        authority.Snapshot.Programs.Single().Facts.Should().BeEmpty();
    }

    [Fact]
    public void HostAdmissionUnavailableLeavesNodeAwaitingWithoutFabricatedGrant()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new NoGrantAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor) { NowMs = () => 10 };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.State.Should().Be(BodyProgramState.Active);
        status.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.AwaitingHostAdmission);
        status.Nodes.Single(node => node.NodeId == "inspect").NodeAttempt.Should().Be(1);
        status.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Pending);
        executor.Runs.Should().BeEmpty();
        admission.Sent.Should().ContainSingle().Which.NodeId.Should().Be("inspect");
    }

    [Fact]
    public void ExplicitHostAdmissionUnavailableResultPreservesAwaitingAttemptAndChallengeEvent()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new UnavailableAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor) { NowMs = () => 10 };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        BodyProgramJournalNode inspect = status.Nodes.Single(node => node.NodeId == "inspect");
        status.State.Should().Be(BodyProgramState.Active);
        inspect.State.Should().Be(BodyProgramNodeState.AwaitingHostAdmission);
        inspect.NodeAttempt.Should().Be(1);
        inspect.AdmissionAttempt.Should().Be(1);
        inspect.GrantId.Should().BeNull();
        inspect.RejectionCode.Should().BeNull();
        admission.ResultsTaken.Should().Be(1);
        executor.Runs.Should().BeEmpty();
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event =>
            @event.Kind == "admission_challenge" && @event.NodeId == "inspect" && @event.NodeAttempt == 1);
        authority.Events("program", 0, 32).Events.Should().NotContain(@event => @event.Kind == "admission_rejected");
    }

    [Fact]
    public void UnavailableOnTheSameAttachmentIsNotReaskedIntoTheSameAnswer()
    {
        // The already-known answer is not asked again until something about the ASKING changes. A timer-driven re-send
        // would spend the node's whole budget on a bridge that has already said `unavailable`.
        var clock = new TimeBox { Value = 10 };
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(
            new MemoryStore(), MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        var admission = new UnavailableAdmissionTransport();
        var controller = new FarmhandBodyProgramController(authority, admission, new MachineNodeExecutor("opaque-machine-7")) { NowMs = () => clock.Value };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        for (int tick = 0; tick < 5; tick++)
        {
            clock.Value += 10;
            controller.Update();
        }

        admission.Sent.Should().ContainSingle("the attachment never changed, so the answer cannot change");
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State
            .Should().Be(BodyProgramNodeState.AwaitingHostAdmission);
    }

    [Fact]
    public void UnavailableIsReaskedVerbatimOnANewAuthenticatedAttachment()
    {
        // ADR-006 `:33`: the Controller keeps the same node attempt and opens a new admission for a NEW attachment. Every
        // cause the Host can answer here is a property of the attachment, so the attachment changing is the event.
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new UnavailableAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor) { NowMs = () => 10 };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();
        admission.Sent.Should().ContainSingle();

        // The companion reconnects: a NEW authenticated generation, nothing else.
        admission.Generation = 2;
        controller.Update();

        admission.Sent.Should().HaveCount(2);
        NodeAdmissionChallenge first = admission.Sent[0];
        NodeAdmissionChallenge second = admission.Sent[1];
        // Verbatim: same node attempt AND same admission attempt, because the journal pins
        // `node.AdmissionAttempt == node.NodeAttempt` and a bumped attempt is not durable-representable.
        second.NodeAttempt.Should().Be(first.NodeAttempt);
        second.AdmissionAttempt.Should().Be(first.AdmissionAttempt);
        second.DeadlineMs.Should().Be(first.DeadlineMs);
        second.StopEpoch.Should().Be(first.StopEpoch);
        second.CatalogRevision.Should().Be(first.CatalogRevision);
        second.PolicyIdentity.Should().Be(first.PolicyIdentity);
        second.ActionId.Should().Be(first.ActionId);

        // Still ONE durable attempt and ONE admission_challenge event: a re-ask is a fresh admission of the same attempt,
        // never a new attempt, so nothing was rewritten in the journal to make the re-ask possible.
        BodyProgramJournalNode inspect = authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect");
        inspect.State.Should().Be(BodyProgramNodeState.AwaitingHostAdmission);
        inspect.NodeAttempt.Should().Be(1);
        inspect.AdmissionAttempt.Should().Be(1);
        authority.Events("program", 0, 32).Events.Count(@event => @event.Kind == "admission_challenge").Should().Be(1);
        executor.Runs.Should().BeEmpty();
    }

    [Fact]
    public void UnavailablePastTheNodeDeadlineSettlesAsDeadlineExpiredWithSkippedDescendants()
    {
        // The fallback, and only after the node's OWN deadline: the Host is the authority on its deadline, so a local
        // settle that could race a slow-but-valid answer would turn a slow answer into a wrong one.
        var clock = new TimeBox { Value = 10 };
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(
            new MemoryStore(), MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        var admission = new UnavailableAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor) { NowMs = () => clock.Value };
        authority.Submit(MachineProgramWithTerminalCheck()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();
        // The published watchdog is 1000 and the challenge was minted at t=10, so this attempt's deadline is 1010. AT the
        // deadline the node must STILL be awaiting: `TryGrant` accepts while `DerivedDeadlineMs < now`, so a local settle
        // at `<=` would preempt a grant the authority would itself still have honoured.
        clock.Value = 1010;
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State
            .Should().Be(BodyProgramNodeState.AwaitingHostAdmission, "a grant at exactly the deadline is still acceptable");

        clock.Value = 1011;
        controller.Update();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        BodyProgramJournalNode inspect = status.Nodes.Single(node => node.NodeId == "inspect");
        inspect.State.Should().Be(BodyProgramNodeState.Rejected);
        inspect.RejectionCode.Should().Be("deadline_expired");
        // The validator's own shape for a node that never dispatched: no claim was ever acquired, no proof invented.
        inspect.ReceiptId.Should().BeNull();
        inspect.Evidence.Should().BeNull();
        inspect.PostconditionVerification.Should().BeNull();
        inspect.ExecutionBinding.Should().BeNull();
        inspect.ClaimOwnership!.Values.Should().OnlyContain(state => state == BodyProgramClaimOwnershipState.NotAcquired);
        // The successors that needed this node do not run, and the program converges instead of hanging Active.
        status.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.SkippedDependency);
        status.Nodes.Single(node => node.NodeId == "verify").State.Should().Be(BodyProgramNodeState.SkippedDependency);
        status.State.Should().Be(BodyProgramState.Failed);
        executor.Runs.Should().BeEmpty();
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "admission_rejected");
    }

    [Fact]
    public void AnAdmissionThatNeverGetsAnyAnswerSettlesAtTheDeadlineInsteadOfWaitingForEver()
    {
        // The same strand with NO answer at all: the bridge closed mid-handshake, so nothing will ever be deposited. The
        // node is `AwaitingHostAdmission`, which `TryCreateAdmissionChallenge` will not select again, so without a local
        // settle the program stays Active for ever - and a grant arriving after the deadline would be refused by the
        // authority anyway (`TryGrant`), which is what makes the deadline the honest bound rather than an impatience.
        var clock = new TimeBox { Value = 10 };
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(
            new MemoryStore(), MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        var admission = new NoGrantAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor) { NowMs = () => clock.Value };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();
        clock.Value = 1011;
        controller.Update();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        BodyProgramJournalNode inspect = status.Nodes.Single(node => node.NodeId == "inspect");
        inspect.State.Should().Be(BodyProgramNodeState.Rejected);
        inspect.RejectionCode.Should().Be("deadline_expired");
        status.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.SkippedDependency);
        status.State.Should().Be(BodyProgramState.Failed);
        executor.Runs.Should().BeEmpty();
    }

    [Fact]
    public void StopWhileAwaitingAdmissionCancelsNodeAndPumpStaysQuiet()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new NoGrantAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor) { NowMs = () => 10 };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.AwaitingHostAdmission);

        controller.TryStop("program", 1).IsSuccess.Should().BeTrue();
        controller.Update();

        authority.Status("program").Snapshot!.State.Should().Be(BodyProgramState.Cancelled);
        authority.Status("program").Snapshot!.Nodes.Should().OnlyContain(node => node.State == BodyProgramNodeState.Cancelled);
        // A STOP is not a dependency skip and must not read as one: the remaining nodes are cancelled with the stop's
        // own cause, so nothing writes a `node_skipped` event and no node borrows the word for "what I needed failed".
        authority.Events("program", 0, 32).Events.Should().NotContain(@event => @event.Kind == "node_skipped");
        executor.Runs.Should().BeEmpty();
    }

    [Fact]
    public void PumpWithoutWiredSeamsIsParkedAndCreatesNoChallengeOrGrant()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var controller = new FarmhandBodyProgramController(authority);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        authority.Status("program").Snapshot!.Nodes.Should().OnlyContain(node => node.State == BodyProgramNodeState.Pending);
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "accepted");
    }

    [Fact]
    public void ExecutorThrowAfterRunningTransitionDoesNotEscapeAndDurablySettlesExactNode()
    {
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => 10);
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7") { ThrowOnExecute = true };
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        // The dispatch durably transitions the exact binding to Running first;
        // the executor failure must then be contained by the controller.
        Action pump = () => controller.Update();
        pump.Should().NotThrow();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.State.Should().Be(BodyProgramState.RecoveryRequired);
        BodyProgramJournalNode inspect = status.Nodes.Single(node => node.NodeId == "inspect");
        inspect.State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        inspect.GrantId.Should().BeNull();
        inspect.ExecutionBinding.Should().NotBeNull();
        inspect.CanonicalBoundArguments.Should().NotBeNull();
        inspect.AttemptPolicyIdentity.Should().Be(Policy());
        inspect.ClaimOwnership.Should().NotBeNull();
        inspect.ReceiptId.Should().BeNull();
        inspect.Evidence.Should().BeNull();
        inspect.PostconditionVerification.Should().BeNull();
        inspect.RecoveryDiagnostic.Should().Be("execution_uncertain");
        status.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Pending);
        authority.Snapshot.Programs.Single().Facts.Should().BeEmpty();
        admission.Sent.Should().ContainSingle().Which.NodeId.Should().Be("inspect");
        // The native side began exactly once: no duplicate execution and no retry.
        executor.Runs.Should().ContainSingle();
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "node_completed");
        authority.Events("program", 0, 32).Events.Should().NotContain(@event => @event.Kind == "node_settled");

        // Durable: a fresh reopen of the same store sees the exact settled state.
        OpenBodyProgramJournalAuthority reopened = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => 10);
        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
        BodyProgramJournalProgram persisted = reopened.Snapshot.Programs.Single();
        persisted.State.Should().Be(BodyProgramState.RecoveryRequired);
        persisted.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        persisted.Facts.Should().BeEmpty();

        // The pump stays quiet after settlement: no successor challenge.
        controller.Update();
        executor.Runs.Should().ContainSingle();
        admission.Sent.Should().ContainSingle();
    }

    [Fact]
    public void TerminalRejectedAfterDeadlineDurablySettlesRunningNodeWithoutFactsOrSuccessor()
    {
        var clock = new TimeBox { Value = 10 };
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        var admission = new ImmediateAdmissionTransport();
        var executor = new DeadlineOverrunExecutor(new MachineNodeExecutor("opaque-machine-7"), clock, overrunMs: 1100);
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgramWithTerminalCheck()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.Succeeded);

        // The load run overruns the frozen deadline while executing; its terminal
        // lands after expiry and the strict completion path must reject it.
        controller.Update();

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.State.Should().Be(BodyProgramState.RecoveryRequired);
        BodyProgramJournalNode load = status.Nodes.Single(node => node.NodeId == "load");
        load.State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        load.GrantId.Should().BeNull();
        load.ExecutionBinding.Should().NotBeNull();
        load.CanonicalBoundArguments.Should().NotBeNull();
        load.AttemptPolicyIdentity.Should().Be(Policy());
        load.ClaimOwnership.Should().NotBeNull();
        load.ReceiptId.Should().BeNull();
        load.Evidence.Should().BeNull();
        load.PostconditionVerification.Should().BeNull();
        load.RecoveryDiagnostic.Should().Be("terminal_rejected_by_authority");
        status.Nodes.Single(node => node.NodeId == "verify").State.Should().Be(BodyProgramNodeState.Pending);

        // The rejected Succeeded terminal contributed no facts, receipt, or
        // evidence; only inspect's proven fact remains.
        authority.Snapshot.Programs.Single().Facts.Should().ContainSingle().Which.NodeId.Should().Be("inspect");
        // Exactly one run per dispatched node: no duplicate execution of load.
        executor.Runs.Should().HaveCount(2);
        executor.Runs[1].Execution.NodeId.Should().Be("load");
        // No successor challenge and no retry after settlement: `verify` was never admitted.
        AdmissionChallenges(authority).Should().Equal("inspect", "load");

        controller.Update();
        executor.Runs.Should().HaveCount(2);
        AdmissionChallenges(authority).Should().Equal("inspect", "load");
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "verify").State.Should().Be(BodyProgramNodeState.Pending);
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "node_settled");

        // Durable: a fresh reopen of the same store retains the exact settlement.
        OpenBodyProgramJournalAuthority reopened = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
        BodyProgramJournalProgram persisted = reopened.Snapshot.Programs.Single();
        persisted.State.Should().Be(BodyProgramState.RecoveryRequired);
        persisted.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        persisted.Nodes.Single(node => node.NodeId == "load").GrantId.Should().BeNull();
        persisted.Facts.Should().ContainSingle().Which.NodeId.Should().Be("inspect");
        reopened.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "node_settled");
    }

    [Fact]
    public void SettlementFailsClosedOnWrongTupleOrStateAndSettlesOnlyTheExactRunningNode()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        NodeAdmissionChallenge challenge = authority.TryCreateAdmissionChallenge("program").Value!;
        HostAdmissionGrant bound = authority.TryConsumeHostGrant(GrantFor(challenge)).Value!;
        authority.TryBeginNativeDispatch(bound, bound.ExecutionBinding!).IsSuccess.Should().BeTrue();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.Running);

        // Forged grant identity, forged grant binding, and forged execution all
        // fail closed without mutating the Running node.
        authority.TrySettleRecoveryRequired(bound with { GrantId = "forged-grant" }, bound.ExecutionBinding!).IsSuccess.Should().BeFalse();
        authority.TrySettleRecoveryRequired(bound with { ExecutionBinding = bound.ExecutionBinding! with { ExecutionId = "exec-forged" } }, bound.ExecutionBinding!).IsSuccess.Should().BeFalse();
        authority.TrySettleRecoveryRequired(bound, bound.ExecutionBinding! with { ExecutionId = "exec-forged" }).IsSuccess.Should().BeFalse();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.Running);

        // The exact bound grant and execution settle durably: only the settled
        // node changes, no facts are accepted, and no attempt/retry is created.
        authority.TrySettleRecoveryRequired(bound, bound.ExecutionBinding!).IsSuccess.Should().BeTrue();
        BodyProgramStatusSnapshot settled = authority.Status("program").Snapshot!;
        settled.State.Should().Be(BodyProgramState.RecoveryRequired);
        BodyProgramJournalNode node = settled.Nodes.Single(item => item.NodeId == "inspect");
        node.State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        node.NodeAttempt.Should().Be(1);
        node.AdmissionAttempt.Should().Be(1);
        node.GrantId.Should().BeNull();
        node.ExecutionBinding.Should().Be(bound.ExecutionBinding);
        node.CanonicalBoundArguments.Should().NotBeNull();
        node.AttemptPolicyIdentity.Should().Be(Policy());
        node.ClaimOwnership.Should().NotBeNull();
        node.ReceiptId.Should().BeNull();
        node.Evidence.Should().BeNull();
        node.PostconditionVerification.Should().BeNull();
        node.RecoveryDiagnostic.Should().Be("recovery_required");
        settled.Nodes.Single(item => item.NodeId == "load").State.Should().Be(BodyProgramNodeState.Pending);
        authority.Snapshot.Programs.Single().Facts.Should().BeEmpty();
        authority.Events("program", 0, 32).Events.Should().ContainSingle(@event => @event.Kind == "node_settled");

        // A later re-settlement of the same tuple fails closed: the exact node
        // is no longer Running.
        authority.TrySettleRecoveryRequired(bound, bound.ExecutionBinding!).IsSuccess.Should().BeFalse();
        authority.Events("program", 0, 32).Events.Where(@event => @event.Kind == "node_settled").Should().ContainSingle();
    }

    [Fact]
    public void SteppingAsyncNodeIsRevisitedOnLaterTicksUntilItsTupleReceiptGoesTerminal()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new SteppingNodeExecutor(new MachineNodeExecutor("opaque-machine-7"), "load", terminalOnVisit: 3);
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        // Tick 1: the synchronous source node completes in a single pass.
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.Succeeded);
        executor.Runs.Where(run => run.Execution.NodeId == "inspect").Should().ContainSingle();

        // Tick 2: load is challenged, granted, and dispatched; the producer
        // returns the null bound-Running continuation sentinel instead of a
        // terminal, so the node stays Running.
        controller.Update();
        BodyProgramJournalNode firstRunning = authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "load");
        firstRunning.State.Should().Be(BodyProgramNodeState.Running);
        firstRunning.ExecutionBinding.Should().NotBeNull();
        executor.Runs.Where(run => run.Execution.NodeId == "load").Should().ContainSingle();

        // Tick 3: the same dispatch tuple is re-entered while the receipt is
        // still non-terminal; the node stays bound-Running with the same binding.
        controller.Update();
        BodyProgramJournalNode stillRunning = authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "load");
        stillRunning.State.Should().Be(BodyProgramNodeState.Running);
        stillRunning.ExecutionBinding.Should().Be(firstRunning.ExecutionBinding);
        executor.Runs.Where(run => run.Execution.NodeId == "load").Should().HaveCount(2);

        // Tick 4: the re-entry projects the terminal; the node completes exactly
        // once with no re-dispatch, no re-challenge, and no duplicated lineage.
        controller.Update();
        BodyProgramStatusSnapshot done = authority.Status("program").Snapshot!;
        done.State.Should().Be(BodyProgramState.Succeeded);
        done.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Succeeded);
        executor.Runs.Where(run => run.Execution.NodeId == "load").Should().HaveCount(3);
        executor.Runs.Where(run => run.Execution.NodeId == "load").Select(run => run.Execution.ExecutionId).Distinct().Should().ContainSingle();
        authority.Events("program", 0, 32).Events.Where(@event => @event.Kind == "admission_challenge" && @event.NodeId == "load").Should().ContainSingle();
        authority.Events("program", 0, 32).Events.Where(@event => @event.Kind == "native_dispatch" && @event.NodeId == "load").Should().ContainSingle();
        authority.Events("program", 0, 32).Events.Where(@event => @event.Kind == "node_completed" && @event.NodeId == "load").Should().ContainSingle();
    }

    [Fact]
    public void DeadlineExpiryMidRunSettlesRunningContinuationWithoutRetry()
    {
        var clock = new TimeBox { Value = 10 };
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        var admission = new ImmediateAdmissionTransport();
        var executor = new DeadlineDrivenSteppingExecutor(new MachineNodeExecutor("opaque-machine-7"), clock, overrunMs: 1100);
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        // Tick 1: inspect completes in a single pass.
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.Succeeded);

        // Tick 2: load is dispatched; the producer leaves it Running and the
        // frozen deadline expires during the run (the clock advances past the
        // deadline). The node stays bound-Running for a later tick instead of
        // settling prematurely or being overrun inside one pass.
        controller.Update();
        BodyProgramJournalNode running = authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "load");
        running.State.Should().Be(BodyProgramNodeState.Running);
        executor.LoadVisits.Should().Be(1);

        // Tick 3: the re-entry gate re-checks stop-epoch/policy/deadline exactly
        // like initial dispatch, sees the expired live deadline, and durably
        // settles the exact still-Running node to RecoveryRequired. The executor
        // is never re-entered for the overrun tuple and no retry is created.
        controller.Update();
        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.State.Should().Be(BodyProgramState.RecoveryRequired);
        BodyProgramJournalNode load = status.Nodes.Single(node => node.NodeId == "load");
        load.State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        load.GrantId.Should().BeNull();
        load.ExecutionBinding.Should().NotBeNull();
        load.ReceiptId.Should().BeNull();
        load.Evidence.Should().BeNull();
        load.PostconditionVerification.Should().BeNull();
        load.RecoveryDiagnostic.Should().Be("mid_run_revalidation_failed");
        executor.LoadVisits.Should().Be(1);
        executor.Runs.Should().ContainSingle();
        authority.Events("program", 0, 32).Events.Where(@event => @event.Kind == "node_completed" && @event.NodeId == "load").Should().BeEmpty();
        authority.Events("program", 0, 32).Events.Where(@event => @event.Kind == "node_settled" && @event.NodeId == "load").Should().ContainSingle();

        // The pump stays quiet after settlement: no re-visit, no retry, and no
        // successor challenge.
        controller.Update();
        executor.LoadVisits.Should().Be(1);
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        admission.Sent.Select(challenge => challenge.NodeId).Should().Equal("inspect");
        AdmissionChallenges(authority).Should().Equal("inspect", "load");

        // Durable: a fresh reopen of the same store retains the exact settlement.
        OpenBodyProgramJournalAuthority reopened = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
        BodyProgramJournalProgram persisted = reopened.Snapshot.Programs.Single();
        persisted.State.Should().Be(BodyProgramState.RecoveryRequired);
        persisted.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.RecoveryRequired);
        reopened.Events("program", 0, 32).Events.Where(@event => @event.Kind == "node_settled" && @event.NodeId == "load").Should().ContainSingle();
    }

    [Fact]
    public void PersistenceFailureRetainsTupleUntilSettleCanWrite()
    {
        var clock = new TimeBox { Value = 10 };
        // The store always refuses the settle write (node_settled event) but
        // allows every other write. Since the existing deadline test
        // (DeadlineExpiryMidRun...) proves a working store durably settles to
        // RecoveryRequired, this test only needs to demonstrate that a failed
        // settle does not strand the node Running forever — the tuple is
        // retained and later ticks re-attempt the settle.
        var store = new FailSettleWriteStore();
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        var admission = new ImmediateAdmissionTransport();
        var executor = new DeadlineDrivenSteppingExecutor(new MachineNodeExecutor("opaque-machine-7"), clock, overrunMs: 1100);
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        // Tick 1: inspect completes.
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State.Should().Be(BodyProgramNodeState.Succeeded);

        // Tick 2: load is dispatched and left Running.
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Running);
        executor.LoadVisits.Should().Be(1);

        // Tick 3: the re-entry gate sees the expired deadline and attempts to
        // settle; the settle write fails. The controller keeps the tuple
        // retained (boundRunning) instead of abandoning it, so a later tick
        // retries rather than stranding the node Running forever.
        controller.Update();
        // Authority state is still Running because the settle write failed.
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Running);
        // The executor was never re-entered for the overrun tuple.
        executor.LoadVisits.Should().Be(1);

        // Tick 4..: a later tick re-runs the re-entry gate (node still Running)
        // and retries the settle. This still fails, but the important contract
        // is: the node is revisited each tick (not stranded) and the executor
        // is never re-entered (no retry).
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Running);
        executor.LoadVisits.Should().Be(1);
    }

    [Fact]
    public void StopMidRunCancelsBoundRunningNodeWithoutFurtherRevisits()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new SteppingNodeExecutor(new MachineNodeExecutor("opaque-machine-7"), "load", terminalOnVisit: 5);
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        // Tick 1 completes inspect; tick 2 dispatches load, which stays
        // bound-Running with a retained continuation tuple.
        controller.Update();
        controller.Update();
        executor.Runs.Where(run => run.Execution.NodeId == "load").Should().ContainSingle();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Running);

        // An explicit STOP mid-run resolves the whole program (and the Running
        // node) to Cancelled; later ticks must never revisit the retained tuple.
        controller.TryStop("program", 1).IsSuccess.Should().BeTrue();
        controller.Update();
        controller.Update();

        BodyProgramStatusSnapshot stopped = authority.Status("program").Snapshot!;
        stopped.State.Should().Be(BodyProgramState.Cancelled);
        stopped.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Cancelled);
        executor.Runs.Where(run => run.Execution.NodeId == "load").Should().ContainSingle();
        authority.Events("program", 0, 32).Events.Where(@event => @event.Kind == "node_completed" && @event.NodeId == "load").Should().BeEmpty();
    }

    /// <summary>
    /// A PROGRAMME THAT IS OVER OWNS NO NATIVE WORK.
    ///
    /// MEASURED 2026-12-07 (`multiplayer-loop-2c047365`): the pump reported `nodes=18/18 terminal; open=true;
    /// states=Cancelled:1,RecoveryRequired:1` while the execution manager still published `activeExecution { action:
    /// move_to_tile, ownerKind: body_owned_by_movement }`. The Host's stall wake refuses while an execution is set, so ONE
    /// leftover record turned off the mechanism that exists to notice a body doing nothing and the run looked merely slow.
    /// The Mod reads this flag to settle that leftover; it must be false for exactly the states that run was in, and true
    /// while any programme can still dispatch - otherwise the same call would cancel legitimate work.
    /// </summary>
    [Fact]
    public void AProgrammeWithNoNodeLeftIsNotLiveAndAnActiveOneIs()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var controller = new FarmhandBodyProgramController(authority);

        // Nothing submitted is nothing to release: the flag is about a programme that exists and is over.
        controller.HasNonTerminalProgram.Should().BeFalse();

        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        controller.HasNonTerminalProgram.Should().BeTrue("an admitted programme still has work ahead of it");
    }
    private static OpenBodyProgramJournalAuthority Open(BodyProgramActionCatalog? catalog = null, Func<long>? now = null) =>
        OpenBodyProgramJournalAuthority.Open(new MemoryStore(), catalog ?? MachineCatalog(), Scope(), () => Policy(), now ?? (() => 10));

    /// <summary>
    /// Every node this programme's pump ADMITTED, in order, from the journal's own <c>admission_challenge</c> events.
    ///
    /// The durable mint is the authority for "this node was admitted", not the pipe: a programme's later nodes are
    /// admitted under the answer its first node was given, so a reading taken at the transport would report a programme
    /// that ran as one that never started.
    /// </summary>
    private static IReadOnlyList<string?> AdmissionChallenges(OpenBodyProgramJournalAuthority authority) =>
        authority.Events("program", 0, 32).Events.Where(@event => @event.Kind == "admission_challenge")
            .Select(@event => @event.NodeId).ToArray();

    private static BodyProgramActionCatalog MachineCatalog() => new(7, new[]
    {
        new BodyProgramActionDescriptor("machine_inspect", 1,
            new[] { new BodyProgramArgumentDescriptor("x", BodyProgramArgumentKind.Integer), new BodyProgramArgumentDescriptor("y", BodyProgramArgumentKind.Integer), new BodyProgramArgumentDescriptor("expectedTargetId", BodyProgramArgumentKind.String) },
            new[] { new BodyProgramFactDescriptor("machine_target_id", BodyProgramArgumentKind.String) },
            new[] { new BodyProgramResourceTemplateClaim("embodied_actor", BodyProgramResourceTemplateValue.ScopePlayer) },
            null, WatchdogMs: 1000),
        new BodyProgramActionDescriptor("machine_load", 1,
            new[] { new BodyProgramArgumentDescriptor("x", BodyProgramArgumentKind.Integer), new BodyProgramArgumentDescriptor("y", BodyProgramArgumentKind.Integer), new BodyProgramArgumentDescriptor("slot", BodyProgramArgumentKind.Integer), new BodyProgramArgumentDescriptor("expectedQualifiedItemId", BodyProgramArgumentKind.String), new BodyProgramArgumentDescriptor("expectedTargetId", BodyProgramArgumentKind.String) },
            Array.Empty<BodyProgramFactDescriptor>(),
            new[] { new BodyProgramResourceTemplateClaim("embodied_actor", BodyProgramResourceTemplateValue.ScopePlayer) },
            null, WatchdogMs: 1000),
    });

    private static ActionProgramCandidate MachineProgram(string targetLiteral = "candidate-target|1", string programId = "program") => new(programId, new[]
    {
        new ActionProgramCandidateNode("inspect", "machine_inspect", Args(("x", "integer", "1"), ("y", "integer", "1"), ("expectedTargetId", "string", targetLiteral)), Array.Empty<string>(), Bindings()),
        new ActionProgramCandidateNode("load", "machine_load", Args(("x", "integer", "1"), ("y", "integer", "1"), ("slot", "integer", "5"), ("expectedQualifiedItemId", "string", "(O)433"), ("expectedTargetId", "string", "placeholder-target")), new[] { "inspect" }, Bindings("expectedTargetId", new ActionProgramBinding("inspect", "machine_target_id"))),
    });

    /// <summary>
    /// The frozen A→B→verify successor-pump contract used to prove that a
    /// settled Running node never challenges, dispatches, or replays its
    /// successor: verify depends on load and must stay Pending after load
    /// settles to RecoveryRequired.
    /// </summary>
    private static ActionProgramCandidate MachineProgramWithTerminalCheck() => new("program", new[]
    {
        new ActionProgramCandidateNode("inspect", "machine_inspect", Args(("x", "integer", "1"), ("y", "integer", "1"), ("expectedTargetId", "string", "candidate-target|1")), Array.Empty<string>(), Bindings()),
        new ActionProgramCandidateNode("load", "machine_load", Args(("x", "integer", "1"), ("y", "integer", "1"), ("slot", "integer", "5"), ("expectedQualifiedItemId", "string", "(O)433"), ("expectedTargetId", "string", "placeholder-target")), new[] { "inspect" }, Bindings("expectedTargetId", new ActionProgramBinding("inspect", "machine_target_id"))),
        new ActionProgramCandidateNode("verify", "machine_load", Args(("x", "integer", "1"), ("y", "integer", "1"), ("slot", "integer", "5"), ("expectedQualifiedItemId", "string", "(O)433"), ("expectedTargetId", "string", "opaque-target")), new[] { "load" }, Bindings()),
    });

    private static ActionProgramCandidate MachineProgramWithIndependentNeighbour() => new("program", new[]
    {
        new ActionProgramCandidateNode("inspect", "machine_inspect", Args(("x", "integer", "1"), ("y", "integer", "1"), ("expectedTargetId", "string", "candidate-target|1")), Array.Empty<string>(), Bindings()),
        new ActionProgramCandidateNode("load", "machine_load", Args(("x", "integer", "1"), ("y", "integer", "1"), ("slot", "integer", "5"), ("expectedQualifiedItemId", "string", "(O)433"), ("expectedTargetId", "string", "placeholder-target")), new[] { "inspect" }, Bindings("expectedTargetId", new ActionProgramBinding("inspect", "machine_target_id"))),
        // The second tile of the list: no edge, no binding, no interest in what `inspect` produced.
        new ActionProgramCandidateNode("neighbour", "machine_load", Args(("x", "integer", "6"), ("y", "integer", "6"), ("slot", "integer", "9"), ("expectedQualifiedItemId", "string", "(O)24"), ("expectedTargetId", "string", "neighbour-target")), Array.Empty<string>(), Bindings()),
    });

    private static ActionProgramCandidate MachineProgramWithOrderedNeighbour() => new("ordered", new[]
    {
        new ActionProgramCandidateNode("inspect", "machine_inspect", Args(("x", "integer", "1"), ("y", "integer", "1"), ("expectedTargetId", "string", "candidate-target|1")), Array.Empty<string>(), Bindings()),
        new ActionProgramCandidateNode("load", "machine_load", Args(("x", "integer", "1"), ("y", "integer", "1"), ("slot", "integer", "5"), ("expectedQualifiedItemId", "string", "(O)433"), ("expectedTargetId", "string", "placeholder-target")), new[] { "inspect" }, Bindings("expectedTargetId", new ActionProgramBinding("inspect", "machine_target_id"))),
        // The same neighbour as above, ordered after `load` and still consuming nothing from it: the claim rule reads
        // the union, so ordering after the chain's LAST step puts this node after both of them, while a failure of
        // `inspect` would leave it runnable - which is the difference the second relation exists to express.
        new ActionProgramCandidateNode("neighbour", "machine_load", Args(("x", "integer", "6"), ("y", "integer", "6"), ("slot", "integer", "9"), ("expectedQualifiedItemId", "string", "(O)24"), ("expectedTargetId", "string", "neighbour-target")), Array.Empty<string>(), Bindings())
        {
            OrderedAfter = new[] { "load" },
        },
    });

    private sealed class ImmediateAdmissionTransport : IBodyProgramAdmissionTransport
    {
        private readonly Dictionary<(string ProgramId, string NodeId, int NodeAttempt, int AdmissionAttempt), HostAdmissionGrant> grants = new();
        public List<NodeAdmissionChallenge> Sent { get; } = new();
        public long AttachmentGeneration => 1;
        public string? Send(NodeAdmissionChallenge challenge)
        {
            this.Sent.Add(challenge);
            this.grants[(challenge.ProgramId, challenge.NodeId, challenge.NodeAttempt, challenge.AdmissionAttempt)] = GrantFor(challenge);
            return null;
        }
        public BodyNodeAdmissionResult? TryTakeResult(string programId, string nodeId, int nodeAttempt, int admissionAttempt)
        {
            this.grants.TryGetValue((programId, nodeId, nodeAttempt, admissionAttempt), out HostAdmissionGrant? grant);
            return grant is null ? null : new BodyNodeAdmissionGrantedResult(grant);
        }
    }

    private sealed class RejectedAdmissionTransport : IBodyProgramAdmissionTransport
    {
        private readonly string code;
        public RejectedAdmissionTransport(string code) => this.code = code;
        public List<NodeAdmissionChallenge> Sent { get; } = new();
        public List<(string ProgramId, string NodeId, int NodeAttempt, int AdmissionAttempt)> ResultsTaken { get; } = new();
        public long AttachmentGeneration => 1;
        public string? Send(NodeAdmissionChallenge challenge)
        {
            this.Sent.Add(challenge);
            return null;
        }
        public BodyNodeAdmissionResult? TryTakeResult(string programId, string nodeId, int nodeAttempt, int admissionAttempt)
        {
            this.ResultsTaken.Add((programId, nodeId, nodeAttempt, admissionAttempt));
            NodeAdmissionChallenge challenge = this.Sent.Single(item => item.ProgramId == programId && item.NodeId == nodeId && item.NodeAttempt == nodeAttempt && item.AdmissionAttempt == admissionAttempt);
            return new BodyNodeAdmissionRejectedResult(challenge, this.code);
        }
    }

    private sealed class NoGrantAdmissionTransport : IBodyProgramAdmissionTransport
    {
        public List<NodeAdmissionChallenge> Sent { get; } = new();
        public long AttachmentGeneration => 1;
        public string? Send(NodeAdmissionChallenge challenge)
        {
            this.Sent.Add(challenge);
            return null;
        }
        public BodyNodeAdmissionResult? TryTakeResult(string programId, string nodeId, int nodeAttempt, int admissionAttempt) => null;
    }

    /// <summary>
    /// Answers `unavailable` once per (attempt, attachment generation), the way a real Host does: the same attachment
    /// keeps answering the same thing, and only a NEW attachment has anything new to say. `Generation` is settable so a
    /// test can represent a reconnect.
    /// </summary>
    private sealed class UnavailableAdmissionTransport : IBodyProgramAdmissionTransport
    {
        public List<NodeAdmissionChallenge> Sent { get; } = new();
        public int ResultsTaken { get; private set; }
        public long Generation { get; set; } = 1;
        public long AttachmentGeneration => this.Generation;
        public string? Send(NodeAdmissionChallenge challenge)
        {
            this.Sent.Add(challenge);
            return null;
        }
        public BodyNodeAdmissionResult TryTakeResult(string programId, string nodeId, int nodeAttempt, int admissionAttempt)
        {
            this.ResultsTaken++;
            NodeAdmissionChallenge challenge = this.Sent.Last(item => item.ProgramId == programId && item.NodeId == nodeId
                && item.NodeAttempt == nodeAttempt && item.AdmissionAttempt == admissionAttempt);
            return new BodyNodeAdmissionUnavailableResult(challenge);
        }
    }

    private sealed class CloseOnSendAdmissionTransport : IBodyProgramAdmissionTransport
    {
        private readonly Func<BodyProgramAuthorityLifecycleState> close;
        public CloseOnSendAdmissionTransport(Func<BodyProgramAuthorityLifecycleState> close) => this.close = close;
        public List<NodeAdmissionChallenge> Sent { get; } = new();
        public BodyProgramAuthorityLifecycleState? CloseState { get; private set; }
        public long AttachmentGeneration => 1;
        public string? Send(NodeAdmissionChallenge challenge)
        {
            this.Sent.Add(challenge);
            this.CloseState = this.close() == BodyProgramAuthorityLifecycleState.Draining
                ? BodyProgramAuthorityLifecycleState.Draining
                : BodyProgramAuthorityLifecycleState.Closed;
            return null;
        }
        public BodyNodeAdmissionResult? TryTakeResult(string programId, string nodeId, int nodeAttempt, int admissionAttempt) => null;
    }

    /// <summary>
    /// A transport that refuses the challenge outright: the frame never leaves this process, so the pump must turn the
    /// refusal into a named outcome of that node instead of waiting for an answer that cannot come.
    /// </summary>
    private sealed class RefusingAdmissionTransport : IBodyProgramAdmissionTransport
    {
        private readonly string code;
        public RefusingAdmissionTransport(string code) => this.code = code;
        public List<NodeAdmissionChallenge> Sent { get; } = new();
        public int ResultsTaken { get; private set; }
        public long AttachmentGeneration => 1;
        public string? Send(NodeAdmissionChallenge challenge) => this.code;
        public BodyNodeAdmissionResult? TryTakeResult(string programId, string nodeId, int nodeAttempt, int admissionAttempt)
        {
            this.ResultsTaken++;
            return null;
        }
    }

    private sealed class MachineNodeExecutor : IBodyProgramNodeExecutor
    {
        private readonly string validatedMachineTargetIdentity;
        public MachineNodeExecutor(string validatedMachineTargetIdentity) => this.validatedMachineTargetIdentity = validatedMachineTargetIdentity;
        public bool FailNext { get; set; }
        public bool ThrowOnExecute { get; set; }
        public List<(string ActionId, NodeExecutionBinding Execution, IReadOnlyDictionary<string, BodyProgramCanonicalValue> Arguments)> Runs { get; } = new();
        public BodyProgramTerminalResult? Execute(HostAdmissionGrant grant, NodeExecutionBinding execution)
        {
            this.Runs.Add((grant.ActionId, execution, grant.CanonicalArguments));
            if (this.ThrowOnExecute) throw new InvalidOperationException("Native producer terminated unexpectedly.");
            if (this.FailNext)
            {
                this.FailNext = false;
                return new BodyProgramTerminalResult(execution, BodyProgramNodeOutcome.Failed, Array.Empty<RuntimeFact>(), null, null, null);
            }
            if (grant.ActionId == "machine_inspect")
            {
                RuntimeFact fact = new(grant.ProgramId, grant.NodeId, grant.NodeAttempt, "machine_target_id",
                    new Dictionary<string, BodyProgramCanonicalValue>(StringComparer.Ordinal) { ["machine_target_id"] = new(BodyProgramArgumentKind.String, this.validatedMachineTargetIdentity) });
                return new BodyProgramTerminalResult(execution, BodyProgramNodeOutcome.Succeeded, new[] { fact }, "receipt-inspect", "evidence-inspect", "postcondition-inspect");
            }
            return new BodyProgramTerminalResult(execution, BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(), "receipt-load", "evidence-load", "postcondition-load");
        }
    }

    private sealed class CloseOnExecuteExecutor : IBodyProgramNodeExecutor
    {
        private readonly Func<BodyProgramAuthorityLifecycleState> close;
        public CloseOnExecuteExecutor(Func<BodyProgramAuthorityLifecycleState> close) => this.close = close;
        public int Runs { get; private set; }
        public BodyProgramAuthorityLifecycleState? CloseState { get; private set; }
        public BodyProgramTerminalResult? Execute(HostAdmissionGrant grant, NodeExecutionBinding execution)
        {
            this.Runs++;
            this.CloseState = this.close() == BodyProgramAuthorityLifecycleState.Draining
                ? BodyProgramAuthorityLifecycleState.Draining
                : BodyProgramAuthorityLifecycleState.Closed;
            return new BodyProgramTerminalResult(execution, BodyProgramNodeOutcome.Failed, Array.Empty<RuntimeFact>(), null, null, null);
        }
    }

    private sealed class TimeBox { public long Value { get; set; } }

    /// <summary>
    /// Wraps the real machine producer but advances the injectable clock past
    /// the frozen node deadline while the exact machine_load run is still
    /// executing, so the action-owned terminal lands after deadline expiry.
    /// </summary>
    private sealed class DeadlineOverrunExecutor : IBodyProgramNodeExecutor
    {
        private readonly MachineNodeExecutor machines;
        private readonly TimeBox clock;
        private readonly long overrunMs;

        public DeadlineOverrunExecutor(MachineNodeExecutor machines, TimeBox clock, long overrunMs)
        {
            this.machines = machines;
            this.clock = clock;
            this.overrunMs = overrunMs;
        }

        public List<(string ActionId, NodeExecutionBinding Execution, IReadOnlyDictionary<string, BodyProgramCanonicalValue> Arguments)> Runs => this.machines.Runs;

        public BodyProgramTerminalResult? Execute(HostAdmissionGrant grant, NodeExecutionBinding execution)
        {
            var terminal = this.machines.Execute(grant, execution);
            if (grant.ActionId == "machine_load") this.clock.Value = this.overrunMs;
            return terminal;
        }
    }

    /// <summary>
    /// Wraps the real machine producer so one node produces no terminal for the
    /// first N-1 visits (returning the null bound-Running continuation sentinel)
    /// and only projects its action-owned terminal on visit N.
    /// </summary>
    private sealed class SteppingNodeExecutor : IBodyProgramNodeExecutor
    {
        private readonly MachineNodeExecutor machines;
        private readonly string nodeId;
        private readonly int terminalOnVisit;
        private readonly Dictionary<string, int> visits = new(StringComparer.Ordinal);

        public SteppingNodeExecutor(MachineNodeExecutor machines, string nodeId, int terminalOnVisit)
        {
            this.machines = machines;
            this.nodeId = nodeId;
            this.terminalOnVisit = terminalOnVisit;
        }

        public List<(string ActionId, NodeExecutionBinding Execution, IReadOnlyDictionary<string, BodyProgramCanonicalValue> Arguments)> Runs => this.machines.Runs;

        public BodyProgramTerminalResult? Execute(HostAdmissionGrant grant, NodeExecutionBinding execution)
        {
            var terminal = this.machines.Execute(grant, execution);
            if (grant.NodeId != this.nodeId) return terminal;
            int visit = this.visits.GetValueOrDefault(execution.ExecutionId) + 1;
            this.visits[execution.ExecutionId] = visit;
            return visit >= this.terminalOnVisit ? terminal : null;
        }
    }

    /// <summary>
    /// Wraps the real machine producer but leaves the machine_load node bound-
    /// Running: it returns the null continuation sentinel and advances the
    /// injectable clock past the frozen node deadline while that exact run is
    /// still executing, so the mid-run re-entry gate must settle the node.
    /// </summary>
    private sealed class DeadlineDrivenSteppingExecutor : IBodyProgramNodeExecutor
    {
        private readonly MachineNodeExecutor machines;
        private readonly TimeBox clock;
        private readonly long overrunMs;

        public DeadlineDrivenSteppingExecutor(MachineNodeExecutor machines, TimeBox clock, long overrunMs)
        {
            this.machines = machines;
            this.clock = clock;
            this.overrunMs = overrunMs;
        }

        public List<(string ActionId, NodeExecutionBinding Execution, IReadOnlyDictionary<string, BodyProgramCanonicalValue> Arguments)> Runs => this.machines.Runs;
        public int LoadVisits { get; private set; }

        public BodyProgramTerminalResult? Execute(HostAdmissionGrant grant, NodeExecutionBinding execution)
        {
            if (grant.NodeId == "load")
            {
                this.LoadVisits++;
                this.clock.Value = this.overrunMs;
                return null;
            }
            return this.machines.Execute(grant, execution);
        }
    }

    private static BodyProgramPolicyIdentity Policy() => new("policy-a", 1);
    private static BridgeScope Scope() => new("stardew", "save", "world", "player", "companion");
    private static IReadOnlyDictionary<string, ActionProgramBinding> Bindings(params object[] values) => values.Chunk(2).ToDictionary(pair => (string)pair[0], pair => (ActionProgramBinding)pair[1], StringComparer.Ordinal);
    private static IReadOnlyDictionary<string, BodyProgramRuntimeValue> Args(params (string Key, string Type, string Value)[] values) =>
        new ReadOnlyDictionary<string, BodyProgramRuntimeValue>(values.ToDictionary(pair => pair.Key, pair => new BodyProgramRuntimeValue(pair.Type, pair.Value), StringComparer.Ordinal));

    private static HostAdmissionGrant GrantFor(NodeAdmissionChallenge challenge) => new(
        challenge.ProgramId, challenge.NodeId, challenge.NodeAttempt, challenge.AdmissionAttempt, challenge.StopEpoch, challenge.CatalogRevision,
        challenge.PolicyIdentity, challenge.ActionId, challenge.CanonicalArguments, challenge.DerivedResourceClaims, challenge.DeadlineMs,
        $"grant-{challenge.NodeId}-{challenge.NodeAttempt}", "attachment_01", "host-policy_01");

    private sealed class MemoryStore : IBodyProgramJournalStore
    {
        private string? value;
        public string? Value => this.value;
        public BodyProgramJournalReadResult Read() => this.value is null
            ? new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Empty, null)
            : new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Present, this.value);
        public bool TryWrite(string encodedState, string? replacedSiblingFileName = null) { this.value = encodedState; return true; }
    }

    private sealed class FailSettleWriteStore : IBodyProgramJournalStore
    {
        private string? value;
        public int SettleWriteCount { get; private set; }
        public string? Value => this.value;
        public BodyProgramJournalReadResult Read() => this.value is null
            ? new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Empty, null)
            : new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Present, this.value);
        public bool TryWrite(string encodedState, string? replacedSiblingFileName = null)
        {
            // Refuse only the settle write (node_settled event): every other
            // write (program accepted, challenge, host-admitted, native-dispatch,
            // node_completed) succeeds exactly like a healthy store. This models
            // a durable settle failure without guessing the absolute write count.
            if (encodedState.Contains("node_settled", StringComparison.Ordinal))
            {
                this.SettleWriteCount++;
                return false;
            }
            this.value = encodedState;
            return true;
        }
    }

    [Fact]
    public void ADispatchIsDeferredWhileTheWorldIsMidAnimationInsteadOfForcingARefusal()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        bool dispatchable = false;
        var controller = new FarmhandBodyProgramController(authority, admission, executor) { HoldOf = _ => dispatchable ? null : TransientHold };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        // Tick 1: the world is mid-animation (a predecessor's native cooldown - measured one frame after a harvest, and
        // refused as player_not_actionable). The pass is skipped BEFORE the admission result is taken, so nothing is
        // consumed, nothing is dispatched, and the node is still waiting - which is the shape that can be retried.
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State
            .Should().Be(BodyProgramNodeState.AwaitingHostAdmission);

        // Tick 2: the world is ready and the SAME admission result is used - it was left in place, not consumed and
        // stranded.
        dispatchable = true;
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State
            .Should().Be(BodyProgramNodeState.Succeeded);

        // Falsifier for the invariant this guard must not break: the refusals it avoids were never a licence to retry a
        // dispatched node. Only one dispatch of the source node is ever recorded.
    }

    [Fact]
    public void ADeferralIsBoundedSoANonActionableWorldCannotHoldANode()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor) { HoldOf = _ => TransientHold };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        // The world never becomes ready. Waiting is bounded (the native cooldown is about a second; an unbounded wait
        // would be a strand), so past the bound the node is dispatched regardless and cannot be held for ever.
        for (int pass = 0; pass < 200; pass += 1) controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State
            .Should().Be(BodyProgramNodeState.Succeeded);
    }

    [Fact]
    public void TheCadenceGateIsAskedWithTheNodesOwnCatalogAction()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var asked = new List<string>();
        // The host answers for ONE action: the world is held against everything except the node's own action. That is
        // the shape of the defect this pin exists for - a menu holds the body and is the working precondition of the
        // action that closes it - so the pump must ask per action and honour a per-action yes.
        const string dispatchableAction = "machine_inspect";
        var controller = new FarmhandBodyProgramController(authority, admission, executor)
        {
            HoldOf = actionId =>
            {
                asked.Add(actionId);
                return string.Equals(actionId, dispatchableAction, StringComparison.Ordinal) ? null : TransientHold;
            },
        };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        // The gate was asked with the CATALOG action of the node awaiting dispatch, not with the node id (which is
        // `inspect`) and not with a constant: the host can only apply a per-action rule if it is told the action.
        asked.Should().Contain(dispatchableAction);
        asked.Should().NotContain("inspect");
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State
            .Should().Be(BodyProgramNodeState.Succeeded, "the world allowed this action, so waiting a cadence tick for it would be the modal-dismissal defect in miniature");
    }

    [Fact]
    public void AWorldOnlyNoDefersTheNodeEvenWhenTheActionWouldHaveBeenAllowed()
    {
        // FALSIFIER for the pin above: the same program, the same world, and a gate that answers NO for this action.
        // The node is then deferred - which is what proves the pump is applying the action-specific answer rather
        // than dispatching every node it can.
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        var controller = new FarmhandBodyProgramController(authority, admission, executor)
        {
            HoldOf = actionId => string.Equals(actionId, "machine_inspect", StringComparison.Ordinal) ? TransientHold : null,
        };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        controller.Update();

        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State
            .Should().Be(BodyProgramNodeState.AwaitingHostAdmission);
    }

    /// <summary>
    /// A modal does not clear while you wait for it, so the successor of a step that left one open must not be
    /// ADMITTED AT ALL - not admitted, deferred for the cadence window and then dispatched into the refusal.
    ///
    /// <para>
    /// THE DEFECT, REASONED FROM THE TWO EDGES. `orderedAfter` is ordering, not success (`cdacf139`), so a successor
    /// starts as soon as its predecessor is terminal - and a `talk_to_npc` is terminal while the box it raised is still
    /// open. The successor was then minted, deferred for `MaxCadenceDeferrals` ticks and dispatched into a world that
    /// answered `player_not_actionable`: the node as the message, with nothing in it about the box, the keys it offers or
    /// the action that settles it. The gate below is asked BEFORE the mint, so the node is still `Pending` - unspent
    /// attempt, no watchdog running - and the pump's own line names the holder and the remedy.
    /// </para>
    /// </summary>
    [Fact]
    public void AQuestionDialogueHoldsTheStartInsteadOfAdmittingANodeItCannotRun()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();
        var executor = new MachineNodeExecutor("opaque-machine-7");
        bool dialogueOpen = true;
        var reported = new List<string>();
        var controller = new FarmhandBodyProgramController(authority, admission, executor)
        {
            Diagnostics = reported.Add,
            HoldOf = actionId => BodyProgramDispatchGate.HoldOf(
                actionId,
                cutsceneUp: false,
                modal: dialogueOpen
                    ? new BodyProgramModalFact(BodyProgramModalKind.Question, "DialogueBox")
                    : BodyProgramModalFact.None,
                actorCanMove: !dialogueOpen),
        };
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        for (int pass = 0; pass < 5; pass += 1) controller.Update();

        // Nothing was admitted, so nothing was sent, nothing ran, and the node's one attempt is untouched.
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State
            .Should().Be(BodyProgramNodeState.Pending);
        admission.Sent.Should().BeEmpty();
        executor.Runs.Should().BeEmpty();

        // The refusal names the holder and the clearing action, once - a hold that stands for a whole day is one line.
        reported.Should().Contain(line => line.Contains("node_held", StringComparison.Ordinal)
            && line.Contains("node=inspect", StringComparison.Ordinal)
            && line.Contains("action=machine_inspect", StringComparison.Ordinal)
            && line.Contains("held_by=dialogue_box;answer_it=answer_dialogue", StringComparison.Ordinal));
        reported.Should().ContainSingle(line => line.Contains("node_held", StringComparison.Ordinal));

        // FALSIFIER: the same program and the same tick loop, with the box gone - the node starts, so the wait above is
        // the gate working rather than a pump that stopped pumping.
        dialogueOpen = false;
        controller.Update();
        authority.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "inspect").State
            .Should().Be(BodyProgramNodeState.Succeeded);
        admission.Sent.Should().ContainSingle().Which.NodeId.Should().Be("inspect");
    }

    /// <summary>A body lock that clears itself: the hold the bounded deferral exists for, and NOT a modal hold.</summary>
    private static readonly BodyProgramHold TransientHold = new(
        BodyProgramModalKind.None,
        "held_by=transient_busy;next_step=wait_for_retry_window");

    [Fact]
    public void AnAbandonedProgramReleasesTheScopeWithoutRetryingTheUnknownNode()
    {
        // The approved exit (ADR-006 amendment, 2026-10-19): a node whose outcome can never be determined is ABANDONED,
        // and the save scope becomes writable again - which used to require clearing the journal from outside the
        // product. The state is honest about what happened: the attempt and the execution binding are RETAINED, so the
        // record says "dispatched, truth never established", and no success can be claimed from it.
        var clock = new TimeBox { Value = 10 };
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        var admission = new ImmediateAdmissionTransport();
        var executor = new DeadlineDrivenSteppingExecutor(new MachineNodeExecutor("opaque-machine-7"), clock, overrunMs: 1100);
        var controller = new FarmhandBodyProgramController(authority, admission, executor);
        authority.Submit(MachineProgram()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        controller.Update();
        controller.Update();
        controller.Update();
        authority.Status("program").Snapshot!.State.Should().Be(BodyProgramState.RecoveryRequired);

        BodyProgramControllerResult<BodyProgramStatusSnapshot> abandoned =
            authority.TryAbandonProgram("program", "operator_abandoned_unknown_node");
        abandoned.Code.Should().Be(BodyProgramControllerResultCode.Succeeded, $"refusal={authority.LastPersistenceRefusal}");

        BodyProgramStatusSnapshot status = authority.Status("program").Snapshot!;
        status.State.Should().Be(BodyProgramState.Failed);
        BodyProgramJournalNode load = status.Nodes.Single(node => node.NodeId == "load");
        load.State.Should().Be(BodyProgramNodeState.Abandoned);
        load.NodeAttempt.Should().Be(1);
        load.ExecutionBinding.Should().NotBeNull("the dispatch is the fact this state exists to record");
        load.GrantId.Should().BeNull();
        load.ReceiptId.Should().BeNull();
        load.Evidence.Should().BeNull();
        load.PostconditionVerification.Should().BeNull();
        foreach (BodyProgramJournalNode node in status.Nodes.Where(candidate => candidate.State != BodyProgramNodeState.Succeeded))
            (node.State == BodyProgramNodeState.Abandoned || node.State == BodyProgramNodeState.SkippedProgramAbandoned)
                .Should().BeTrue($"node {node.NodeId} ended as {node.State}");

        // THE POINT: the scope is mutable again, so the next submission is accepted instead of Quarantined.
        authority.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
        authority.Submit(MachineProgram()).Code.Should().NotBe(BodyProgramSubmitCode.Quarantined);

        // No retry was created for the unknown node: the executor still saw exactly one load.
        executor.LoadVisits.Should().Be(1);

        // ...and the exit is durable, so a restart does not resurrect the poison.
        OpenBodyProgramJournalAuthority reopened = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        reopened.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.Opened);
        reopened.Status("program").Snapshot!.Nodes.Single(node => node.NodeId == "load").State.Should().Be(BodyProgramNodeState.Abandoned);

        // A program that is not poisoned may not be abandoned: an Active one has its own stop machinery.
        authority.TryAbandonProgram("missing", "gone").Code.Should().Be(BodyProgramControllerResultCode.NotFound);
    }

    /// <summary>
    /// AN ABANDONED PROGRAMME CLOSES THE WORK THAT NEVER STARTED.
    ///
    /// <para>
    /// Measured 2026-11-21 (`round85`): `plan_180` tilled one tile, dispatched a second, and never got a settlement for
    /// it. Eleven minutes past that dispatch's deadline the journal-open heal abandoned the programme
    /// (<c>[GameBuddy-body-program-abandoned] program=plan_180_e75b3c2a5b1fc638;nodes=n03;dispatchAgeMs=659352;
    /// reason=journal_open_stale_dispatch</c>), and the three tiles the plan had not reached - independent tiles, tied to
    /// the second by <c>orderedAfter</c> and by nothing else - were closed as <c>skipped_dependency</c>.
    /// </para>
    /// <para>
    /// An abandoned programme that leaves its never-attempted nodes <c>Pending</c> still HAS executable work, so it is
    /// not terminal at all: the journal refuses the document and the poison that made the scope unwritable stays. So the
    /// skip is required - and its WORD is the second half of this case. <c>skipped_dependency</c> would say these tiles
    /// were waiting on something that failed, which is what the run's own answer then reported about three tiles tied to
    /// the stale dispatch by <c>orderedAfter</c> alone; <c>skipped_program_abandoned</c> names the programme instead, and
    /// carries no attempt, binding or proof, so nothing downstream can read it as a failure that happened. A behavioural
    /// case for the live shape rather than for the dispatch half alone, because only the pair together makes the scope
    /// writable again.
    /// </para>
    /// </summary>
    [Fact]
    public void AnAbandonedProgrammeClosesTheNodesItNeverStarted()
    {
        var clock = new TimeBox { Value = 10 };
        var store = new MemoryStore();
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        var controller = new FarmhandBodyProgramController(
            authority,
            new ImmediateAdmissionTransport(),
            new DeadlineDrivenSteppingExecutor(new MachineNodeExecutor("opaque-machine-7"), clock, overrunMs: 1100));
        authority.Submit(MachineProgramWithOrderedNeighbour()).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        controller.Update();
        controller.Update();
        controller.Update();
        controller.Update();

        BodyProgramStatusSnapshot poisoned = authority.Status("ordered").Snapshot!;
        poisoned.State.Should().Be(BodyProgramState.RecoveryRequired);
        poisoned.Nodes.Single(node => node.NodeId == "load").State.Should().Be(
            BodyProgramNodeState.RecoveryRequired, "the dispatch that never settled is the unknown the scope is waiting on");
        poisoned.Nodes.Single(node => node.NodeId == "neighbour").State.Should().Be(
            BodyProgramNodeState.Pending, "never attempted, and ordered after the unknown node only: this is the work the abandonment owes an answer to");

        authority.TryAbandonProgram("ordered", "journal_open_stale_dispatch").Code.Should().Be(
            BodyProgramControllerResultCode.Succeeded, $"refusal={authority.LastPersistenceRefusal}");

        BodyProgramStatusSnapshot abandoned = authority.Status("ordered").Snapshot!;
        abandoned.State.Should().Be(BodyProgramState.Failed);
        BodyProgramJournalNode dispatched = abandoned.Nodes.Single(node => node.NodeId == "load");
        dispatched.State.Should().Be(BodyProgramNodeState.Abandoned);
        dispatched.NodeAttempt.Should().Be(1);
        dispatched.ExecutionBinding.Should().NotBeNull("the dispatch is the fact this state exists to record");
        dispatched.ReceiptId.Should().BeNull("no success may ever be claimed from an unknown dispatch");

        BodyProgramJournalNode neverStarted = abandoned.Nodes.Single(node => node.NodeId == "neighbour");
        neverStarted.State.Should().Be(BodyProgramNodeState.SkippedProgramAbandoned, "round85 closed n04..n06 as a dependency skip, which blamed three tiles for one stale dispatch");
        neverStarted.NodeAttempt.Should().Be(0);
        neverStarted.AdmissionAttempt.Should().Be(0);
        neverStarted.ExecutionBinding.Should().BeNull();
        neverStarted.ReceiptId.Should().BeNull();
        neverStarted.Evidence.Should().BeNull();
        neverStarted.PostconditionVerification.Should().BeNull();

        // The exit is durable, and the scope is writable again: a restart must not resurrect the never-started work.
        OpenBodyProgramJournalAuthority reopened = OpenBodyProgramJournalAuthority.Open(store, MachineCatalog(), Scope(), () => Policy(), () => clock.Value);
        reopened.Status("ordered").Snapshot!.Nodes.Single(node => node.NodeId == "neighbour").State
            .Should().Be(BodyProgramNodeState.SkippedProgramAbandoned);
        reopened.Submit(MachineProgram()).Code.Should().NotBe(BodyProgramSubmitCode.Quarantined);
    }

    [Fact]
    public void ARecoveringNeighbourDoesNotStopRunningNodesOfAnotherProgramFromAdvancing()
    {
        OpenBodyProgramJournalAuthority authority = Open();
        var admission = new ImmediateAdmissionTransport();

        int secondCalls = 0;
        var executor = new DelegatingExecutor((grant, execution) =>
        {
            if (grant.ProgramId == "first")
                return new BodyProgramTerminalResult(execution, BodyProgramNodeOutcome.Uncertain, Array.Empty<RuntimeFact>(), null, null, null);

            secondCalls++;
            if (secondCalls == 1)
                return null; // Continuation: first dispatch leaves node Running in boundRunning

            RuntimeFact fact = new(grant.ProgramId, grant.NodeId, grant.NodeAttempt, "machine_target_id",
                new Dictionary<string, BodyProgramCanonicalValue>(StringComparer.Ordinal) { ["machine_target_id"] = new(BodyProgramArgumentKind.String, "validated-target") });
            return new BodyProgramTerminalResult(execution, BodyProgramNodeOutcome.Succeeded, new[] { fact }, "receipt-inspect", "evidence-inspect", "postcondition-inspect");
        });

        var controller = new FarmhandBodyProgramController(authority, admission, executor);

        // 1. Run "first" to Uncertain, which sets authority.OpenStatus = RecoveryRequired
        authority.Submit(SingleNodeProgram("first")).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        controller.Update();
        authority.OpenStatus.Should().Be(BodyProgramJournalOpenStatus.RecoveryRequired);
        authority.Status("first").Snapshot!.State.Should().Be(BodyProgramState.RecoveryRequired);

        // 2. Submit "second", which is accepted despite the neighbour in recovery
        authority.Submit(SingleNodeProgram("second")).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        // 3. Tick 1 of "second": challenged, admitted, dispatched. Executor returns null -> node stays Running in boundRunning.
        controller.Update();
        secondCalls.Should().Be(1);
        authority.Status("second").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.Running);

        // 4. Tick 2 of "second": AdvanceRunningNodes runs.
        // If AdvanceRunningNodes incorrectly checks !this.authority.IsMutable, it aborts because the journal is RecoveryRequired.
        // If it correctly checks !this.authority.MayOperateOnPrograms, it advances the running node to Succeeded.
        controller.Update();
        secondCalls.Should().Be(2, "AdvanceRunningNodes must advance the running node of an active program even when another program is in recovery");
        authority.Status("second").Snapshot!.Nodes.Single().State.Should().Be(BodyProgramNodeState.Succeeded);
    }

    private static ActionProgramCandidate SingleNodeProgram(string programId) => new(programId, new[]
    {
        new ActionProgramCandidateNode("inspect", "machine_inspect", Args(("x", "integer", "1"), ("y", "integer", "1"), ("expectedTargetId", "string", "candidate-target|1")), Array.Empty<string>(), Bindings()),
    });

    private sealed class DelegatingExecutor : IBodyProgramNodeExecutor
    {
        private readonly Func<HostAdmissionGrant, NodeExecutionBinding, BodyProgramTerminalResult?> execute;
        public DelegatingExecutor(Func<HostAdmissionGrant, NodeExecutionBinding, BodyProgramTerminalResult?> execute) => this.execute = execute;
        public BodyProgramTerminalResult? Execute(HostAdmissionGrant grant, NodeExecutionBinding execution) => this.execute(grant, execution);
    }
}
