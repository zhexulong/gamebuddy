using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// THE CASES THAT MEASURE WALL TIME (GraphScale and TransitionBudget) RUN ALONE.
///
/// <para>
/// A budget in milliseconds is only a statement about this code if nothing else is running beside it, and xUnit runs
/// collections in parallel: measured 2026-12-06, the same transition that reads 25 ms on an idle machine read seconds while
/// the rest of the suite competed for the CPU, so the case failed for the calendar rather than for the code. Serialising
/// these timing cases is the difference between a gate that names a regression and a gate that names the weather.
/// </para>
/// </summary>
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class TimingCases
{
    /// <summary>The collection's own name, so a reader of either timing case can find this without guessing.</summary>
    public const string Name = "stardew-timing";
}
