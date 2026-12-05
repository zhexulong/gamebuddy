using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core.Policy;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// The catalogue read in the other direction: given the thing a tile CARRIES, which action's own declaration clears it.
///
/// A refusal already says `found=twig` and `expected=stump+hollow_log+…`, and a caller holding those two words still has to
/// guess the action that owns the twig. MEASURED `multiplayer-loop-5b8e09e7`: two `break_resource_clump` refusals over twigs,
/// after which the model's own notes weigh `sweep_scythe`, `cut_weeds`, `chop_tree` and `remove_placed_item` and give up on
/// both tiles - two of the sixty the day had declared.
///
/// The population is the catalogue itself: every occupant ANY action declares must answer with actions that declare it, so a
/// kind nobody clears is the only kind that answers nothing.
/// </summary>
public sealed class OccupantOwnerTests
{
    private static IReadOnlyList<string> DeclaredOccupants() =>
        FarmhandActionCatalog.Registrations
            .Select(registration => registration.Descriptor?.Clears)
            .Where(clears => clears is not null)
            .SelectMany(clears => clears!.Occupants)
            .Distinct(StringComparer.Ordinal)
            .OrderBy(kind => kind, StringComparer.Ordinal)
            .ToList();

    [Fact]
    public void EveryOccupantTheCatalogueClearsIsAnsweredByTheActionsThatClearIt()
    {
        IReadOnlyList<string> declared = DeclaredOccupants();
        declared.Should().NotBeEmpty("at least one action declares what it removes");
        List<string> faults = new();
        foreach (string occupantKind in declared)
        {
            string? callers = FarmhandActionCatalog.ActionsClearingOccupant(occupantKind);
            if (string.IsNullOrEmpty(callers))
            {
                faults.Add($"{occupantKind}: cleared by a declaration and answered by none");
                continue;
            }
            foreach (string actionId in callers.Split('+', StringSplitOptions.RemoveEmptyEntries))
                if (!FarmhandActionCatalog.ClearsOf(actionId)!.Occupants.Contains(occupantKind))
                    faults.Add($"{occupantKind}: named {actionId}, whose declaration does not clear it");
        }
        faults.Should().BeEmpty($"examined {declared.Count} declared occupants: {string.Join(" | ", faults)}");
    }

    [Fact]
    public void ATwigIsNamedByAnActionWhoseDeclarationClearsIt()
    {
        string? callers = FarmhandActionCatalog.ActionsClearingOccupant(TileOccupantKind.Twig);
        callers.Should().NotBeNull(
            "a twig stands on farm tiles and the catalogue declares an action that removes it, which is what the refusal names");
        foreach (string actionId in (callers ?? string.Empty).Split('+', StringSplitOptions.RemoveEmptyEntries))
            FarmhandActionCatalog.ClearsOf(actionId)!.Occupants.Should().Contain(TileOccupantKind.Twig);
    }

    [Fact]
    public void ANothingAnswersWithNoOwnerRatherThanAnEmptyClause()
    {
        FarmhandActionCatalog.ActionsClearingOccupant(TileOccupantKind.None).Should().BeNull(
            "a bare tile has no owner, and an empty clears_with would read as one");
        FarmhandActionCatalog.ActionsClearingOccupant("no_such_occupant").Should().BeNull();
        FarmhandActionCatalog.ActionsClearingOccupant(null).Should().BeNull();
    }
}
