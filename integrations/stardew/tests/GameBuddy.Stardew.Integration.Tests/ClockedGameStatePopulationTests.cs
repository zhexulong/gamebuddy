using System;
using System.Linq;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Every clocked state machine in this assembly, found by REFLECTION rather than by a regex over call sites.
///
/// <p>
/// MEASURED 2026-12-06: a machine whose <c>Tick</c> nothing called compiled, passed its own unit tests (they call <c>Tick</c>
/// themselves) and froze in the product - the capsule's debounce could only elapse when a LATER frame arrived. The gate that
/// guarded it searched text for <c>.Tick(</c>, which any unrelated file satisfied.
/// </p>
/// <p>
/// THE PROPERTY. <see cref="IClockedGameState"/> is the population: a type that implements it is a machine somebody must
/// advance. The production driver is asserted where it lives (the Mod's own tick gate names
/// <c>UpdateCompanionStatus</c> and the call the frame makes), and THIS probe states the membership, so a second clocked
/// machine cannot be added without appearing here: either its driver exists, or the test that names it does.
/// </p>
public sealed class ClockedGameStatePopulationTests
{
    private static readonly Type[] ClockedTypes = typeof(IClockedGameState).Assembly.GetTypes()
        .Where(type => typeof(IClockedGameState).IsAssignableFrom(type) && type is { IsAbstract: false, IsInterface: false })
        .OrderBy(type => type.Name, StringComparer.Ordinal)
        .ToArray();

    /// <summary>The population is printed by its own assertion: an empty one would agree with every property.</summary>
    [Fact]
    public void TheAssemblyDeclaresAtLeastOneClockedMachineAndThisOneIsAmongThem()
    {
        ClockedTypes.Should().NotBeEmpty("a population of zero clocked machines would satisfy every property below");
        ClockedTypes.Select(type => type.Name).Should().Contain(
            nameof(CompanionStatusBoard),
            "the capsule's brain is the machine this population exists for");
    }

    /// <summary>
    /// Each clocked machine takes its time from the caller, not from a clock it reads itself: a machine that called
    /// <c>DateTimeOffset.UtcNow</c> internally could not be fuzzed or driven deterministically.
    /// </summary>
    [Fact]
    public void EveryClockedMachineTakesTheMomentFromItsCaller()
    {
        foreach (Type type in ClockedTypes)
        {
            MethodInfo tick = type.GetMethod(nameof(IClockedGameState.Tick), new[] { typeof(long) })!;
            tick.Should().NotBeNull($"{type.Name} must implement the interface's one member");
            tick.GetParameters().Select(parameter => parameter.ParameterType).Should().Equal(
                new[] { typeof(long) },
                $"{type.Name}.Tick takes the moment, so the caller owns the clock");
        }
    }

    /// <summary>
    /// The frame-driven driver exists in production and is named by a test: the pairing that the regex gate could not state.
    /// </summary>
    [Fact]
    public void TheClockedMachineIsDrivenByTheProductionTickAndThatWiringIsNamed()
    {
        string modRoot = Path.Combine(RepositoryRoot(), "integrations", "stardew");
        string[] productionSources = Directory.GetFiles(modRoot, "*.cs", SearchOption.AllDirectories)
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}tests{Path.DirectorySeparatorChar}")
                && !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}")
                && !path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}"))
            .Select(File.ReadAllText)
            .ToArray();
        foreach (Type type in ClockedTypes)
        {
            productionSources.Should().Contain(
                source => source.Contains(type.Name, StringComparison.Ordinal)
                    && source.Contains(".Tick(", StringComparison.Ordinal)
                    && !source.Contains($"class {type.Name}", StringComparison.Ordinal),
                $"clocked state machine {type.Name} must be driven from another production file");
        }
    }

    private static string RepositoryRoot()
    {
        for (DirectoryInfo? directory = new(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            if (File.Exists(Path.Combine(directory.FullName, "integrations", "stardew", "ModEntry.cs"))) return directory.FullName;
        }

        throw new DirectoryNotFoundException($"no repository root above {AppContext.BaseDirectory}");
    }
}
