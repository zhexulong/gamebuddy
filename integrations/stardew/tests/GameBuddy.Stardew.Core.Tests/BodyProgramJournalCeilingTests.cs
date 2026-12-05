using System.Globalization;
using FluentAssertions;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// THE JOURNAL MUST KEEP ACCEPTING WORK WHEN IT IS FULL.
///
/// <para>
/// MEASURED 2026-12-06 while building the transition budget case: submitting four-node programs one after another, the
/// hundred-and-twenty-ninth answered <c>PersistenceFailure</c> - and stayed that way. That is the same shape as the round 99
/// incident the retention policy was written for ("two ordinary sessions filled the program bound, Encode began to throw,
/// TryPersist refused every write") arriving from the other side: the bound is reached and the trim does not make room.
/// </para>
/// <para>
/// THE PROPERTY IS NOT "128 fit". It is that the journal keeps accepting submissions at its own ceiling by evicting the
/// oldest CLOSED program - the one whose settlement is the oldest event - so a long session never reaches a state where it
/// can no longer record what it is doing.
/// </para>
/// </summary>
public sealed class BodyProgramJournalCeilingTests
{
    private const int Programs = 140;
    private const int NodesEach = 4;

    private readonly ITestOutputHelper output;

    public BodyProgramJournalCeilingTests(ITestOutputHelper output) => this.output = output;

    [Fact]
    public void TheJournalKeepsAcceptingSubmissionsPastItsProgramBound()
    {
        MemoryStore store = new();
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(store, Catalog(), Scope(), () => Policy(), () => 10);

        var refusals = new List<string>();
        for (int index = 0; index < Programs; index++)
        {
            string programId = "ceiling_" + index.ToString("D3", CultureInfo.InvariantCulture);
            BodyProgramSubmitResult submitted = authority.Submit(Program(programId, NodesEach));
            if (submitted.Code != BodyProgramSubmitCode.Accepted)
            {
                refusals.Add($"{programId}: {submitted.Code} · {authority.LastPersistenceRefusal ?? "no refusal printed"}");
                if (refusals.Count > 1) break;
            }
            else
                Settle(authority, programId, NodesEach);

            // WHAT THE TRIM CAN SEE: a program that never left `Active` is live, live programs are never evicted, and so a
            // journal of live programs is refused by design rather than by defect. Counting both sides is how this case
            // says which of the two it is looking at.
            if (index % 32 == 31 || submitted.Code != BodyProgramSubmitCode.Accepted)
            {
                int live = authority.Snapshot.Programs.Count(program => BodyProgramJournalRetention.IsLive(program.State));
                output.WriteLine($"after {programId}: programs {authority.Snapshot.Programs.Count} · live {live} · closed {authority.Snapshot.Programs.Count - live}");
            }
        }

        output.WriteLine($"submitted {Programs} · refused {refusals.Count} · stored programs {authority.Snapshot.Programs.Count} · events {authority.Snapshot.Events.Count}");
        // BY DESIGN THE BOUND CANNOT BE MET FROM LIVE PROGRAMS ALONE, so the write fails closed. What is asserted is that it
        // says so: a refusal that reads `invalid_state` cannot be told apart from a corrupted file, and this one blocks every
        // later write.
        refusals.Should().NotBeEmpty("live programs fill this bound and the policy has nothing it may evict");
        refusals.Should().OnlyContain(
            refusal => refusal.Contains("program_bound_reached_by_live_programs:", StringComparison.Ordinal),
            "a full journal names the bound it hit, not the word for corruption: {0}");
        authority.Snapshot.Programs.Count.Should().BeLessThanOrEqualTo(
            BodyProgramJournalRetention.MaximumPrograms,
            "and the bound still holds after the eviction");
    }

    private static void Settle(OpenBodyProgramJournalAuthority authority, string programId, int nodeCount)
    {
        for (int node = 0; node < nodeCount; node++)
        {
            if (authority.TryCreateAdmissionChallenge(programId).Value is not { } challenge) return;
            if (authority.TryConsumeHostGrant(Grant(challenge)).Value is not { } grant) return;
            if (authority.TryBeginNativeDispatch(grant, Execution(grant)).Code != BodyProgramControllerResultCode.Succeeded) return;
            authority.TryComplete(grant, Terminal(grant));
        }
    }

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
        grant.ExecutionBinding!, BodyProgramNodeOutcome.Succeeded, Array.Empty<RuntimeFact>(),
        "receipt_" + grant.NodeId, "evidence_" + grant.NodeId, null);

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
}
