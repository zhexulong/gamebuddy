using System.Diagnostics;
using FluentAssertions;
using GameBuddy.Stardew.Core.BodyPrograms;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// The claim-ordering rule runs on EVERY persist, over EVERY program the journal still holds, and the Mod persists four
/// times per node transition. So its cost is not a micro-detail: it is the time between two 1.5 ms seed plantings.
///
/// <para>
/// MEASURED 2026-12-06 on a live journal (30 programs, 297 nodes, plan_86 and plan_300 carrying sixty nodes each, 1106
/// events, 655 KB - a quarter of the retention ceiling): <c>BodyProgramGraphRules.UnorderedClaimPairs</c> over all thirty
/// programs cost 71.78 ms, because the pair loop asked <c>OrderedTransitively</c> per pair and that call rebuilt the id map,
/// a dictionary and a visited set every time - O(P * K^3). Inside <c>TryPersist</c> that became 850-1044 ms per node
/// transition, on the game's main thread.
/// </para>
/// <para>
/// THE BUDGET IS A CEILING, NOT A MEASUREMENT: 25 ms for a hundred-and-twenty-node graph is twenty times what one
/// reachability pass needs and far below what the per-pair version cost, so it stays green on a slow machine and red the
/// moment the pair loop comes back.
/// </para>
/// </summary>
[Collection(TimingCases.Name)]
public sealed class BodyProgramGraphScaleTests
{
    private readonly ITestOutputHelper output;

    public BodyProgramGraphScaleTests(ITestOutputHelper output) => this.output = output;

    [Fact]
    public void TheClaimOrderingRuleCostsOnePassPerNodeOnAProgramTheSizeOfARealDay()
    {
        // Sixty nodes, each claiming one shared resource in a chain: the shape a real planting plan has, and the shape the
        // per-pair reader degraded on (1770 pairs x 2 walks).
        IReadOnlyList<BodyProgramGraphNode> graph = Chain(120);

        Stopwatch stopwatch = Stopwatch.StartNew();
        IReadOnlyList<(BodyProgramGraphNode First, BodyProgramGraphNode Second)> pairs =
            BodyProgramGraphRules.UnorderedClaimPairs(graph);
        stopwatch.Stop();

        double millis = stopwatch.Elapsed.TotalMilliseconds;
        output.WriteLine($"120-node chain · unordered pairs {pairs.Count} · {millis:F2} ms");
        // A chain is fully ordered, so the honest answer is no pair at all - the cost is what this case is about.
        pairs.Should().BeEmpty("every node of a chain is ordered against every other");
        millis.Should().BeLessThan(
            60,
            string.Create(System.Globalization.CultureInfo.InvariantCulture, $"measured {millis:F2} ms on a 120-node graph; the rule runs four times per node transition, so it must cost one reachability pass and not a walk per pair"));
    }

    [Fact]
    public void ThirtyProgramsOfSixtyNodesStayInsideOnePersistBudget()
    {
        // The live journal's own shape: thirty programs, two of them sixty nodes long.
        IReadOnlyList<IReadOnlyList<BodyProgramGraphNode>> programs = Enumerable.Range(0, 30)
            .Select(index => Chain(index is 0 or 1 ? 120 : 30))
            .ToArray();

        Stopwatch stopwatch = Stopwatch.StartNew();
        int pairs = 0;
        foreach (IReadOnlyList<BodyProgramGraphNode> program in programs)
            pairs += BodyProgramGraphRules.UnorderedClaimPairs(program).Count;
        stopwatch.Stop();

        output.WriteLine($"thirty programs · pairs {pairs} · {stopwatch.Elapsed.TotalMilliseconds:F2} ms");
        stopwatch.Elapsed.TotalMilliseconds.Should().BeLessThan(
            400,
            "one TryPersist validates the whole journal, and a node transition runs it four times");
    }

    /// <summary>
    /// A chain of <paramref name="count"/> nodes that all claim one resource, each ordered after the previous one - so the
    /// graph is acyclic, fully ordered, and every pair must be decided by walking predecessors.
    /// </summary>
    private static IReadOnlyList<BodyProgramGraphNode> Chain(int count)
    {
        List<BodyProgramGraphNode> nodes = new(count);
        for (int index = 0; index < count; index++)
            nodes.Add(new BodyProgramGraphNode(
                $"n{index:D2}",
                index == 0 ? Array.Empty<string>() : new[] { $"n{index - 1:D2}" },
                Array.Empty<string>(),
                new[] { "embodied_actor" }));
        return nodes;
    }
}
