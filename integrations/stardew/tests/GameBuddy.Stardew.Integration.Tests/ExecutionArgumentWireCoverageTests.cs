using FluentAssertions;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The wire argument list IS the catalogue row's own list, and these three facts are what that has to mean:
/// every execution action answers its row's names in the row's declaration order, no read-only row answers a list at
/// all (so none of them can be admitted as an execution request), and an action the catalogue does not register
/// answers nothing (so the parser refuses it with `invalid_envelope`).
///
/// <para>
/// WHY THIS IS ABOUT THE DERIVATION AND NOT ABOUT TWO TABLES. `BridgeProtocol.ExecutionArgumentProperties` used to
/// spell every action's names a second time beside the row that declares them, and the copy was compared here. That
/// comparison could only fail in the one direction the copy had already failed: an action in the catalogue and missing
/// from the copy dies at the parser, and `invalid_envelope` carries no correlation id, so neither side can match the
/// refusal to the call it refused. Measured 2026-10-18, on the multi-day run that was supposed to cross its first
/// night: `respond_level_up` was registered, published, admitted through the Modal profile and granted by the fixture,
/// and every dispatch died at the parser while the run reported a 45 s timeout. `cut_grass` had the same shape before
/// it. The list is the descriptor's now, so what is left to hold is the shape of the answer rather than the equality
/// of two copies.
/// </para>
/// </summary>
public sealed class ExecutionArgumentWireCoverageTests
{
    [Fact]
    public void EveryExecutionActionAnswersItsCatalogueRowsArgumentsInDeclarationOrder()
    {
        FarmhandActionCatalog.Registrations
            .Where((registration) => registration.Kind == FarmhandOperationKind.Execution)
            .Should().NotBeEmpty("the claim below ranges over the catalogue's execution rows");

        var wrong = new List<string>();
        foreach (FarmhandActionRegistration registration in FarmhandActionCatalog.Registrations)
        {
            if (registration.Kind != FarmhandOperationKind.Execution) continue;
            if (registration.Descriptor is not { } descriptor) continue;
            string[] declared = descriptor.Arguments.Select((argument) => argument.Name).ToArray();
            string[]? wire = BridgeProtocol.ExecutionArgumentProperties(registration.ActionId);
            // Order is compared too: the parser reads the names as a set, but this answer is the WRITTEN contract the
            // Host's table and the tool schemas are checked against, and a sort here would rewrite it for no reason.
            if (wire is null || !wire.SequenceEqual(declared, StringComparer.Ordinal))
                wrong.Add($"{registration.ActionId}: wire=[{string.Join(",", wire ?? Array.Empty<string>())}] row=[{string.Join(",", declared)}]");
        }

        wrong.Should().BeEmpty(
            "an execution action's wire list is its catalogue row's own list, in the row's own order: " + string.Join(" | ", wrong));
    }

    [Fact]
    public void NoReadOnlyActionAnswersAnExecutionArgumentList()
    {
        // A read-only row carries an argument list for its own read channel. Answering it here would admit an
        // `execution_request` frame for an action that does not travel that channel at all.
        string[] readOnly = FarmhandActionCatalog.Registrations
            .Where((registration) => registration.Kind == FarmhandOperationKind.ReadOnly)
            .Select((registration) => registration.ActionId)
            .ToArray();
        readOnly.Should().NotBeEmpty("the catalogue's read-only rows are what this refusal is about");

        foreach (string actionId in readOnly)
            BridgeProtocol.ExecutionArgumentProperties(actionId).Should().BeNull($"{actionId} is read_only, not an execution action");
    }

    [Fact]
    public void AnActionTheCatalogueDoesNotRegisterAnswersNothing()
    {
        const string Unregistered = "no_such_action";
        FarmhandActionCatalog.Registrations.Should().NotContain((registration) => registration.ActionId == Unregistered);

        BridgeProtocol.ExecutionArgumentProperties(Unregistered).Should().BeNull("a frame for an unknown action is refused with invalid_envelope");
        BridgeProtocol.ExecutionArgumentProperties(null).Should().BeNull();
    }
}
