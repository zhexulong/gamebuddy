using System.Globalization;
using FluentAssertions;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

[Collection(TimingCases.Name)]
public sealed class BodyProgramStopEpochOrderingTests
{
    [Fact]
    public void TryStop_RejectsNonAdvancingStopEpochAsInvalidInputAndAcceptsHigherEpoch()
    {
        var store = new InMemoryStore();
        var catalog = new BodyProgramActionCatalog(1, new[]
        {
            new BodyProgramActionDescriptor(
                "move_to_tile",
                1,
                new[] { new BodyProgramArgumentDescriptor("tile", BodyProgramArgumentKind.Integer) },
                Array.Empty<BodyProgramFactDescriptor>(),
                new[] { new BodyProgramResourceTemplateClaim("actor", BodyProgramResourceTemplateValue.ScopePlayer) }),
        });
        var scope = new BridgeScope("stardew", "save", "world", "player", "companion");
        var policy = new BodyProgramPolicyIdentity("policy-a", 1);
        OpenBodyProgramJournalAuthority authority = OpenBodyProgramJournalAuthority.Open(
            store,
            catalog,
            scope,
            () => policy,
            () => 10);

        var candidate = new ActionProgramCandidate("program", new[]
        {
            new ActionProgramCandidateNode(
                "first",
                "move_to_tile",
                new Dictionary<string, BodyProgramRuntimeValue>(StringComparer.Ordinal)
                {
                    ["tile"] = new("integer", 7.ToString(CultureInfo.InvariantCulture)),
                },
                Array.Empty<string>(),
                new Dictionary<string, ActionProgramBinding>(StringComparer.Ordinal)),
        });

        authority.Submit(candidate).Code.Should().Be(BodyProgramSubmitCode.Accepted);

        // StopEpoch on an active program begins at 0, so a stop at 0 or lower fails closed with InvalidInput.
        authority.TryStop("program", 0).Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);
        authority.TryStop("program", -1).Code.Should().Be(BodyProgramControllerResultCode.InvalidInput);

        BodyProgramControllerResult<BodyProgramStatusSnapshot> stopped = authority.TryStop("program", 1);
        stopped.IsSuccess.Should().BeTrue();
        stopped.Value!.State.Should().Be(BodyProgramState.Cancelled);
        stopped.Value.StopEpoch.Should().Be(1);
    }

    private sealed class InMemoryStore : IBodyProgramJournalStore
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
