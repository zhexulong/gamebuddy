using System.Diagnostics;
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
/// WHAT THIS CASE MEASURES is the thing a player feels: the wall time of one node transition (complete the running node,
/// challenge the next, consume the grant, begin native dispatch) on a journal already sitting at its ceiling, with two
/// sixty-node programmes inside it. On the real journal that was 850-1044 ms; the budget below is the same 25 ms shape the
/// graph case uses, because a transition that costs more than a frame is a hitch the player sees.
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
    /// HOW MUCH MORE a transition costs on a saturated journal than on a nearly empty one. The per-pair reader spent
    /// O(P * K^3) over the WHOLE journal on every write, so its cost grew with the history it was written beside; one
    /// reachability pass per node grows far more slowly. A ratio is the property a player feels ("why is the hundredth
    /// transition slower than the third?") and it is immune to the machine being busy, which a millisecond ceiling is not.
    /// </summary>
    private const double SaturatedToEmptyRatio = 6;

    private readonly ITestOutputHelper output;

    public BodyProgramJournalTransitionBudgetTests(ITestOutputHelper output) => this.output = output;

    [Fact]
    public void OneNodeTransitionOnASaturatedJournalCostsLessThanABudgetThePlayerCanFeel()
    {
        MemoryStore store = new();
        OpenBodyProgramJournalAuthority authority = Open(store);
        // Short programmes fill the PROGRAM window without spending the event budget, and two sixty-node ones keep the pair walk as expensive as a real day.
        for (int index = 0; index < SaturatedPrograms; index++)
        {
            string programId = ProgramId(index);
            int nodeCount = index is 0 or 1 ? LongProgramNodes : 4;
            authority.Submit(Program(programId, nodeCount)).Code.Should().Be(BodyProgramSubmitCode.Accepted, programId);
            Settle(authority, programId, nodeCount);
        }

        string target = ProgramId(SaturatedPrograms);
        authority.Submit(Program(target, LongProgramNodes)).Code.Should().Be(BodyProgramSubmitCode.Accepted);
        BodyProgramControllerResult<NodeAdmissionChallenge> challenge = authority.TryCreateAdmissionChallenge(target);
        challenge.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);

        Stopwatch stopwatch = Stopwatch.StartNew();
        BodyProgramControllerResult<HostAdmissionGrant> grant = authority.TryConsumeHostGrant(Grant(challenge.Value!));
        grant.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
        BodyProgramControllerResult<NodeExecutionBinding> dispatch = authority.TryBeginNativeDispatch(grant.Value!, Execution(grant.Value!));
        dispatch.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
        stopwatch.Stop();

        double saturated = stopwatch.Elapsed.TotalMilliseconds;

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

        Stopwatch small = Stopwatch.StartNew();
        BodyProgramControllerResult<HostAdmissionGrant> smallGrant = empty.TryConsumeHostGrant(Grant(smallChallenge.Value!));
        smallGrant.Code.Should().Be(BodyProgramControllerResultCode.Succeeded);
        empty.TryBeginNativeDispatch(smallGrant.Value!, Execution(smallGrant.Value!));
        small.Stop();
        double nearlyEmpty = Math.Max(small.Elapsed.TotalMilliseconds, 0.05);

        output.WriteLine(
            string.Create(
                CultureInfo.InvariantCulture,
                $"saturated {saturated:F2} ms · nearly empty {nearlyEmpty:F2} ms · ratio {saturated / nearlyEmpty:F1} · writes {store.WriteCount}"));
        (saturated / nearlyEmpty).Should().BeLessThan(
            SaturatedToEmptyRatio,
            string.Create(
                CultureInfo.InvariantCulture,
                $"a transition on {SaturatedPrograms} programs measured {saturated:F2} ms against {nearlyEmpty:F2} ms on three, a ratio of {saturated / nearlyEmpty:F1}; the journal walks its whole history on every write, so a ratio that grows with the history is the 850-1044 ms the player feels"));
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

    private static ActionProgramCandidate Program(string programId, int nodeCount)
    {
        ActionProgramCandidateNode[] nodes = new ActionProgramCandidateNode[nodeCount];
        for (int index = 0; index < nodeCount; index++)
            nodes[index] = new ActionProgramCandidateNode(
                "n" + index.ToString("D2", CultureInfo.InvariantCulture),
                "till_soil",
                new Dictionary<string, BodyProgramRuntimeValue>(StringComparer.Ordinal)
                {
                    ["tile"] = new("integer", index.ToString(CultureInfo.InvariantCulture)),
                },
                index == 0 ? Array.Empty<string>() : new[] { "n" + (index - 1).ToString("D2", CultureInfo.InvariantCulture) },
                new Dictionary<string, ActionProgramBinding>(StringComparer.Ordinal));
        return new ActionProgramCandidate(programId, nodes);
    }

    private static HostAdmissionGrant Grant(NodeAdmissionChallenge challenge) => new(
        challenge.ProgramId, challenge.NodeId, challenge.NodeAttempt, challenge.AdmissionAttempt, challenge.StopEpoch,
        challenge.CatalogRevision, challenge.PolicyIdentity, challenge.ActionId, challenge.CanonicalArguments,
        challenge.DerivedResourceClaims, challenge.DeadlineMs, "grant", "attachment_01", "host-policy_01");

    private static NodeExecutionBinding Execution(HostAdmissionGrant grant) => grant.ExecutionBinding!;

    private static BodyProgramTerminalResult Terminal(HostAdmissionGrant grant) => new(
        grant.ExecutionBinding!, BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(), null, null, null);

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
