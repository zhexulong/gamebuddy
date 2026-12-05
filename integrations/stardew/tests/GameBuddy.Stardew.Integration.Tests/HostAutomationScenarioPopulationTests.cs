using System;
using FluentAssertions;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE HOST-AUTOMATION ROWS ARE ALL REACHABLE: every scenario the dispatcher can build is one the config accepts.
///
/// <p>
/// WHY THIS EXISTS. The two lists met for the first time on a real machine, and it was a failure: a row was added for a
/// scenario whose name never reached <see cref="HostAutomationConfig.HostAutomationAcceptedScenarios"/>, so the Mod refused
/// the whole configuration by name at start-up (`rejected the HostAutomation fixture configuration;
/// scenario='native_tacit_habit_v1'`, measured 2026-12-06). The game sat at the title menu, the driver's
/// `host_fixture_readiness` waited, and nothing in either list looked wrong on its own - which is what a gate is for.
/// </p>
/// <p>
/// THE ASSERTION IS ONE-DIRECTIONAL ON PURPOSE. The accepted list is a SUPERSET: it also names scenarios the native-local
/// dispatcher arms (`native_ride_minecart_v1`, `native_jodi_harvest_deliver_v1`, ...) and legacy aliases
/// (`farmhand_chat_v1`, `native_talk_to_npc_v1`), none of which is a HostAutomation row. Asserting set equality would
/// therefore encode a property the code does not hold. What must hold is the direction that broke: a row nobody can ask
/// for is a world no configuration can produce, and the scenario it was written for is refused as a configuration error.
/// </p>
/// <p>
/// Both populations are read from their REAL declarations - <see cref="ModEntry.HostAutomationFixtureScenarioNames"/> and
/// <see cref="HostAutomationConfig.HostAutomationAcceptedScenarios"/> - because a pin on a spelling stops meaning anything
/// the moment the spelling moves.
/// </p>
/// </summary>
public sealed class HostAutomationScenarioPopulationTests
{
    [Fact]
    public void EveryDispatcherRowIsAScenarioTheConfigAccepts()
    {
        string[] unreachable = ModEntry.HostAutomationFixtureScenarioNames
            .Except(HostAutomationConfig.HostAutomationAcceptedScenarios, StringComparer.Ordinal)
            .ToArray();

        unreachable.Should().BeEmpty(
            "a HostAutomation row whose name the config does not accept is a world no configuration can produce; these are refused at start-up by name: {0}",
            string.Join(", ", unreachable));
    }

    [Fact]
    public void EveryDispatcherRowIsAValidConfigurationOnADisposableSave()
    {
        foreach (string scenario in ModEntry.HostAutomationFixtureScenarioNames)
        {
            Armed(scenario).IsValid.Should().BeTrue(
                $"{scenario} has a dispatcher row, so a HostAutomation configuration naming it must survive IsValid");
        }
    }

    [Fact]
    public void TheRowRosterHasNoDuplicates()
    {
        ModEntry.HostAutomationFixtureScenarioNames.Should().OnlyHaveUniqueItems(
            "two rows for one scenario would make which world gets built depend on declaration order");
        HostAutomationConfig.HostAutomationAcceptedScenarios.Should().OnlyHaveUniqueItems(
            "the accepted list is closed; a second spelling of one scenario makes the set ambiguous");
    }

    [Fact]
    public void AnEmptyScenarioStaysValid_AndAnUnknownOneIsRefused()
    {
        Armed(string.Empty).IsValid.Should().BeTrue("an armed fixture with no scenario is the ordinary cabin-only world");

        Armed("native_no_such_scenario_v1").IsValid.Should().BeFalse(
            "the list is closed: a name outside it is a configuration the Mod must refuse rather than a world it invents");
    }

    private static HostAutomationConfig Armed(string scenario) => new()
    {
        Enable = true,
        SaveName = "GameBuddyFixtureAlpha",
        FixtureScenario = scenario,
    };
}
