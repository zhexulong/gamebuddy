using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// THE COST GATES (GraphScale's wall time and TransitionBudget's allocated bytes) RUN ALONE.
///
/// <para>
/// A budget in milliseconds is only a statement about this code if nothing else is running beside it, and xUnit runs
/// collections in parallel: measured 2026-12-06, the same transition that reads 25 ms on an idle machine read seconds while
/// the rest of the suite competed for the CPU, so the case failed for the calendar rather than for the code. TransitionBudget
/// counts managed allocations, but it forces collections and reads the runtime's buffer-pool state, so another test thread
/// allocating beside it would change the reading. Serialising these cost gates is the difference between a gate that names a
/// regression and a gate that names the weather.
/// </para>
/// </summary>
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class TimingCases
{
    /// <summary>The collection's own name, so a reader of either timing case can find this without guessing.</summary>
    public const string Name = "stardew-timing";
}
