using System.Globalization;
using FluentAssertions;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// ONE NODE TRANSITION, AT THE JOURNAL'S REAL SIZE.
///
/// <para>
/// The retention window is 128 programs and 4096 events, and a real day's planting plan carries sixty nodes. The capacity
/// suite fills that window - with ONE-NODE programs. Since the claim-ordering rule was O(K^3), K=1 made it free, so the
/// suite that exists to hold the retention window could not see the cost it was holding: filling the journal raised the
/// price of every later write and nothing measured the write.
/// </para>
/// <para>
/// WHAT THIS CASE MEASURES is one node transition (consume the Host grant and begin native dispatch) on a journal
/// already sitting at its ceiling, with two sixty-node programmes inside it. The cost is the managed bytes allocated on
/// the measuring thread, which is deterministic for a fixed journal shape and does not move with machine speed or
/// scheduler preemption the way wall time and process CPU time did. The same transition is also measured on a journal
/// with almost no history, and that reading is printed as context for how much of the allocation is the history.
/// </para>
/// </summary>
[Collection(TimingCases.Name)]
public sealed class BodyProgramJournalTransitionBudgetTests
{
    /// <summary>Programs to submit: just under the 128-program window, so every write still walks the whole journal.</summary>
    private const int SaturatedPrograms = 120;

    /// <summary>The node count a real planting day reaches (measured: plan_86 and plan_300 both carried sixty).</summary>
    private const int LongProgramNodes = 60;

    /// <summary>
    /// The ceiling for one transition on a journal at its real size, in bytes allocated on the measuring thread.
    ///
    /// <para>
    /// THE CEILING IS DERIVED FROM THE TWO MEASURED ENDPOINTS. The current implementation allocates 12.61 MB per
    /// transition on average across the five samples (12,608,651 B, range 10.97-14.24 MB); the old whole-history
    /// re-reading path (`bef1d78c5`) allocated 20.18 MB (20,176,200 B), and the old per-pair reachability path
    /// (`f76a9a165^`) allocated 647.36 MB (647,362,029 B). 16.0 MB is the geometric midpoint of the current baseline and
    /// the history-re-reading regression (15.95 MB), leaving 27% headroom over the baseline and staying 21% below that
    /// regression; a return to either old shape fails rather than only failing on a loaded runner.
    /// </para>
    /// </summary>
    private const long TransitionAllocationBudgetBytes = 16_000_000;
    private const int TransitionSamples = 5;

    private readonly ITestOutputHelper output;

    public BodyProgramJournalTransitionBudgetTests(ITestOutputHelper output) => this.output = output;

    [Fact]
    public void OneNodeTransitionOnASaturatedJournalAllocatesLessThanTheBudgetDerivedFromItsBaseline()
    {
        MemoryStore store = new();
        OpenBodyProgramJournalAuthority authority = Open(store);
        // Short programmes fill the PROGRAM window without spending the event budget, and two sixty-node ones keep the validation walk as expensive as a real day.
        for (int index = 0; index < SaturatedPrograms; index++)
        {
            string programId = ProgramId(index);
            int nodeCount = index is 0 or 1 ? LongProgramNodes : 4;
            authority.Submit(Program(programId, nodeCount)).Code.Should().Be(BodyProgramSubmitCode.Accepted, programId);
            Settle(authority, programId, nodeCount);
        }

        // Warm the grant and dispatch paths outside the measured window so serializer caches and one-time runtime setup
        // are initialized before the bytes are counted.
        MemoryStore warmStore = new();
        OpenBodyProgramJournalAuthority warm = Open(warmStore);
        warm.Submit(Program("budget_warm_0", 4)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        BodyProgramControllerResult<NodeAdmissionChallenge> warmChallenge = warm.TryCreateAdmissionChallenge("budget_warm_0");
        warmChallenge.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
        BodyProgramControllerResult<HostAdmissionGrant> warmGrant = warm.TryConsumeHostGrant(Grant(warmChallenge.Value!));
        warmGrant.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
        warm.TryBeginNativeDispatch(warmGrant.Value!, Execution(warmGrant.Value!))
            .Code.Should().Be(BodyProgramControllerResultCode.Succeeded);

        long saturatedAllocatedTotal = 0;
        for (int sample = 0; sample < TransitionSamples; sample++)
        {
            string target = ProgramId(SaturatedPrograms + sample);
            authority.Submit(Program(target, LongProgramNodes)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
            BodyProgramControllerResult<NodeAdmissionChallenge> challenge = authority.TryCreateAdmissionChallenge(target);
            challenge.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
            HostAdmissionGrant request = Grant(challenge.Value!);
            // Collect before each sample so the runtime's buffer pool and GC state start every sample alike; without
            // this, whether the serializer reuses a pooled buffer inside the measured window varies between processes.
            GC.Collect();
            GC.WaitForPendingFinalizers();
            GC.Collect();
            long allocatedBefore = GC.GetAllocatedBytesForCurrentThread();
            BodyProgramControllerResult<HostAdmissionGrant> grant = authority.TryConsumeHostGrant(request);
            BodyProgramControllerResult<NodeExecutionBinding> dispatch = grant.IsSuccess
                ? authority.TryBeginNativeDispatch(grant.Value!, Execution(grant.Value!))
                : default;
            saturatedAllocatedTotal += GC.GetAllocatedBytesForCurrentThread() - allocatedBefore;
            grant.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
            dispatch.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
        }
        double saturated = (double)saturatedAllocatedTotal / TransitionSamples;

        // THE SAME TRANSITION ON A JOURNAL WITH ALMOST NO HISTORY, measured the same way in the same process.
        MemoryStore emptyStore = new();
        OpenBodyProgramJournalAuthority empty = Open(emptyStore);
        empty.Submit(Program("budget_small_0", 4)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        empty.Submit(Program("budget_small_1", 4)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        Settle(empty, "budget_small_0", 4);
        string smallTarget = "budget_small_2";
        empty.Submit(Program(smallTarget, 4)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        BodyProgramControllerResult<NodeAdmissionChallenge> smallChallenge = empty.TryCreateAdmissionChallenge(smallTarget);
        smallChallenge.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
        HostAdmissionGrant smallRequest = Grant(smallChallenge.Value!);

        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();
        long smallAllocatedBefore = GC.GetAllocatedBytesForCurrentThread();
        BodyProgramControllerResult<HostAdmissionGrant> smallGrant = empty.TryConsumeHostGrant(smallRequest);
        BodyProgramControllerResult<NodeExecutionBinding> smallDispatch = smallGrant.IsSuccess
            ? empty.TryBeginNativeDispatch(smallGrant.Value!, Execution(smallGrant.Value!))
            : default;
        long nearlyEmptyAllocated = GC.GetAllocatedBytesForCurrentThread() - smallAllocatedBefore;
        smallGrant.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
        smallDispatch.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);

        // PRINTED, NOT ASSERTED: the near-empty number is the reader's context for how much of the allocation is the history.
        output.WriteLine(
            string.Create(
                CultureInfo.InvariantCulture,
                $"saturated alloc {saturated:F0} B ({saturated / (1024 * 1024):F2} MiB) · nearly empty {nearlyEmptyAllocated} B (x{saturated / Math.Max(nearlyEmptyAllocated, 1):F1}) · writes {store.WriteCount}"));
        saturated.Should().BeLessThan(
            TransitionAllocationBudgetBytes,
            string.Create(
                CultureInfo.InvariantCulture,
                $"one transition on {SaturatedPrograms} programs allocated {saturated:F0} B on the measuring thread; the journal validates and encodes its whole history on every write, so re-reading it or walking every claim pair allocates megabytes more per transition and is paid four times per node"));
    }

    private static void Settle(OpenBodyProgramJournalAuthority authority, string programId, int nodeCount)
    {
        // Walk the whole programme once so its nodes are terminal and its events are retained: that is what makes the
        // journal's history real rather than one pending row per programme.
        for (int node = 0; node < nodeCount; node++)
        {
            BodyProgramControllerResult<NodeAdmissionChallenge> challenge = authority.TryCreateAdmissionChallenge(programId);
            if (challenge.Code != BodyProgramControllerResultCode.Succeeded) return;
            BodyProgramControllerResult<HostAdmissionGrant> grant = authority.TryConsumeHostGrant(Grant(challenge.Value!));
            if (grant.Code != BodyProgramControllerResultCode.Succeeded) return;
            BodyProgramControllerResult<NodeExecutionBinding> dispatch = authority.TryBeginNativeDispatch(grant.Value!, Execution(grant.Value!));
            if (dispatch.Code != BodyProgramControllerResultCode.Succeeded) return;
            authority.TryComplete(grant.Value!, Terminal(grant.Value!));
        }
    }

    private static string ProgramId(int index) => "budget_" + index.ToString("D4", CultureInfo.InvariantCulture);

    private static ActionProgramCandidate Program(string programId, int nodeCount) =>
        WireBodyProgramCandidate.From(
            programId,
            Enumerable.Range(0, nodeCount)
                .Select(index => WireBodyProgramCandidate.Node(
                    "n" + index.ToString("D2", CultureInfo.InvariantCulture),
                    "till_soil",
                    new[] { ("tile", "integer", index.ToString(CultureInfo.InvariantCulture)) },
                    index == 0 ? Array.Empty<string>() : new[] { "n" + (index - 1).ToString("D2", CultureInfo.InvariantCulture) }))
                .ToArray());

    private static HostAdmissionGrant Grant(NodeAdmissionChallenge challenge) => new(
        challenge.ProgramId, challenge.NodeId, challenge.NodeAttempt, challenge.AdmissionAttempt, challenge.StopEpoch,
        challenge.CatalogRevision, challenge.PolicyIdentity, challenge.ActionId, challenge.CanonicalArguments,
        challenge.DerivedResourceClaims, challenge.DeadlineMs, "grant", "attachment_01", "host-policy_01");

    private static NodeExecutionBinding Execution(HostAdmissionGrant grant) => grant.ExecutionBinding!;

    private static BodyProgramTerminalResult Terminal(HostAdmissionGrant grant) => new(
        grant.ExecutionBinding!, BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(),
        "receipt_" + grant.NodeId, "evidence_" + grant.NodeId, null);

    private static OpenBodyProgramJournalAuthority Open(MemoryStore store) =>
        OpenBodyProgramJournalAuthority.Open(store, Catalog(), Scope(), () => Policy(), () => 10);

    private static BodyProgramPolicyIdentity Policy() => new("policy-a", 1);

    private static BridgeScope Scope() => new("stardew", "save", "world", "player", "companion");

    private static BodyProgramActionCatalog Catalog() => new(7, new[]
    {
        new BodyProgramActionDescriptor("till_soil", 1,
            new[] { new BodyProgramArgumentDescriptor("tile", BodyProgramArgumentKind.Integer) },
            Array.Empty<BodyProgramFactDescriptor>(),
            new[] { new BodyProgramResourceTemplateClaim("actor", BodyProgramResourceTemplateValue.ScopePlayer) },
            null, WatchdogMs: 1000),
    });

    private sealed class MemoryStore : IBodyProgramJournalStore
    {
        internal int WriteCount { get; private set; }

        private string? value;

        public BodyProgramJournalReadResult Read() => this.value is null
            ? new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Empty, null)
            : new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Present, this.value);

        public bool TryWrite(string encodedState, string? replacedSiblingFileName = null)
        {
            this.WriteCount++;
            this.value = encodedState;
            return true;
        }
    }
}
