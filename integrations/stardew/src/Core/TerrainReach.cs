using System;
using System.Collections.Generic;

namespace GameBuddy.Stardew.Core;

/// <summary>
/// One bounded cardinal search's answer: the shortest route to the nearest tile the caller's goal predicate accepts,
/// the number of cells examined, and whether the search stopped because it ran out of budget rather than because the
/// component ended.
///
/// <para>
/// "NO ROUTE" AND "DID NOT LOOK FAR ENOUGH" ARE TWO ANSWERS. A survival precheck that collapsed them would either
/// promise an escape nobody found or refuse every placement behind a wall it simply stopped before; the flag keeps
/// the two readable by the caller that has to refuse by name.
/// </para>
/// </summary>
public sealed record TerrainRoute(
    bool Found,
    IReadOnlyList<TilePoint> Steps,
    TilePoint? Goal,
    int Examined,
    bool BudgetExhausted);

/// <summary>
/// THE SHARED TERRAIN REACH PRIMITIVE: a bounded breadth-first walk over the engine's cardinal step set, with the
/// caller supplying what may be stood on and what counts as reached.
///
/// <para>
/// IT IS PURE AND IT IS ONE SEARCH. `PathFindController` searches cardinal only (`PathFindController.cs:45-51`), so a
/// diagonal here would promise a step the engine cannot take; the offset order is the finder's own order, which keeps
/// two equidistant goals resolving the same way on every replay. Both the bomb's placement precheck and the hazard
/// evade that follows it read this one walk, so the two cannot disagree about which tiles a body can use.
/// </para>
/// </summary>
public static class TerrainReach
{
    /// <summary>
    /// The engine's own cardinal directions, in the order `PathFindController.Directions` declares them. The order is
    /// part of the answer: two goals at the same depth resolve to the first one this walk settles.
    /// </summary>
    public static IReadOnlyList<TilePoint> CardinalOffsets { get; } = Array.AsReadOnly(new[]
    {
        new TilePoint(-1, 0),
        new TilePoint(1, 0),
        new TilePoint(0, 1),
        new TilePoint(0, -1),
    });

    /// <summary>
    /// The nearest tile reachable from <paramref name="start"/> that <paramref name="isGoal"/> accepts, or a search that
    /// found none. The start tile is never reported as a step; an already-accepted start answers an empty route.
    /// </summary>
    /// <param name="start">Where the body stands. It is traversable without asking, because the body is already there.</param>
    /// <param name="canStand">Whether the body may step onto a tile. The goal must satisfy it too.</param>
    /// <param name="isGoal">Whether reaching a tile answers the caller's question.</param>
    /// <param name="expansionBudget">The most distinct cells this search may examine, the start included.</param>
    public static TerrainRoute NearestGoal(
        TilePoint start,
        Func<TilePoint, bool> canStand,
        Func<TilePoint, bool> isGoal,
        int expansionBudget)
    {
        ArgumentNullException.ThrowIfNull(canStand);
        ArgumentNullException.ThrowIfNull(isGoal);
        if (expansionBudget <= 0)
            return new TerrainRoute(false, Array.Empty<TilePoint>(), null, 0, BudgetExhausted: true);
        if (isGoal(start))
            return new TerrainRoute(true, Array.Empty<TilePoint>(), start, 1, BudgetExhausted: false);

        var visited = new HashSet<TilePoint> { start };
        var cameFrom = new Dictionary<TilePoint, TilePoint>();
        var pending = new Queue<TilePoint>();
        pending.Enqueue(start);
        int examined = 1;
        while (pending.Count > 0)
        {
            TilePoint current = pending.Dequeue();
            foreach (TilePoint offset in CardinalOffsets)
            {
                var next = new TilePoint(current.X + offset.X, current.Y + offset.Y);
                if (visited.Contains(next) || !canStand(next))
                    continue;
                // The budget bounds the DISTINCT cells this search may examine, so the refusal it earns is "did not
                // look far enough" rather than "the map has no road".
                if (examined >= expansionBudget)
                    return new TerrainRoute(false, Array.Empty<TilePoint>(), null, examined, BudgetExhausted: true);
                visited.Add(next);
                cameFrom[next] = current;
                examined++;
                if (isGoal(next))
                    return new TerrainRoute(true, Reconstruct(cameFrom, start, next), next, examined, BudgetExhausted: false);
                pending.Enqueue(next);
            }
        }

        return new TerrainRoute(false, Array.Empty<TilePoint>(), null, examined, BudgetExhausted: false);
    }

    private static IReadOnlyList<TilePoint> Reconstruct(
        IReadOnlyDictionary<TilePoint, TilePoint> cameFrom,
        TilePoint start,
        TilePoint goal)
    {
        var reversed = new List<TilePoint>();
        for (TilePoint current = goal; current != start; current = cameFrom[current])
            reversed.Add(current);
        reversed.Reverse();
        return Array.AsReadOnly(reversed.ToArray());
    }
}
