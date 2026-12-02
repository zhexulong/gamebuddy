using GameBuddy.Stardew.Core;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Pathfinding;

namespace GameBuddy.Stardew;

internal sealed partial class StardewBodyController
{
    private const int MaxCharacterDetourAttempts = 3;
    private const int CharacterDetourBfsBudget = 256;

    internal static bool TryPlanCharacterDetour(
        Point actor,
        Point goal,
        Func<Point, bool> isWalkable,
        Func<Point, bool> hasCharacter,
        int maxVisited,
        out IReadOnlyList<Point> steps)
    {
        steps = Array.Empty<Point>();
        if (maxVisited <= 0 || actor == goal)
            return false;

        Dictionary<Point, Point> parents = new() { [actor] = actor };
        Queue<Point> queue = new();
        queue.Enqueue(actor);

        int actorChebyshev = ChebyshevDistance(actor, goal);
        int actorManhattan = ManhattanDistance(actor, goal);
        Point best = actor;
        int bestChebyshev = actorChebyshev;
        int bestManhattan = actorManhattan;
        bool improved = false;

        while (queue.Count > 0 && parents.Count < maxVisited)
        {
            Point current = queue.Dequeue();
            foreach (Point offset in CardinalOffsets)
            {
                Point next = new(current.X + offset.X, current.Y + offset.Y);
                if (parents.ContainsKey(next) || !isWalkable(next) || hasCharacter(next))
                    continue;
                parents[next] = current;
                queue.Enqueue(next);

                int nextChebyshev = ChebyshevDistance(next, goal);
                int nextManhattan = ManhattanDistance(next, goal);
                if (next == goal || IsCloserDetourTile(nextChebyshev, nextManhattan, actorChebyshev, actorManhattan, improved, bestChebyshev, bestManhattan))
                {
                    best = next;
                    bestChebyshev = nextChebyshev;
                    bestManhattan = nextManhattan;
                    improved = true;
                }
                if (next == goal)
                {
                    steps = ReconstructSteps(parents, actor, goal);
                    return steps.Count > 1;
                }
            }
        }

        if (!improved)
            return false;
        steps = ReconstructSteps(parents, actor, best);
        return steps.Count > 1;
    }

    private static bool IsCloserDetourTile(
        int nextCheb,
        int nextManh,
        int actorCheb,
        int actorManh,
        bool hasBest,
        int bestCheb,
        int bestManh)
    {
        bool strictlyCloserToGoal = nextCheb < actorCheb || (nextCheb == actorCheb && nextManh < actorManh);
        if (!strictlyCloserToGoal)
            return false;
        if (!hasBest)
            return true;
        return nextCheb < bestCheb || (nextCheb == bestCheb && nextManh < bestManh);
    }

    private static int ManhattanDistance(Point left, Point right) =>
        Math.Abs(left.X - right.X) + Math.Abs(left.Y - right.Y);

    private static IReadOnlyList<Point> ReconstructSteps(
        IReadOnlyDictionary<Point, Point> parents,
        Point start,
        Point end)
    {
        List<Point> reversed = new();
        Point cursor = end;
        reversed.Add(cursor);
        while (cursor != start)
        {
            cursor = parents[cursor];
            reversed.Add(cursor);
        }
        reversed.Reverse();
        return reversed;
    }

    private static bool HasCharacterOnTile(GameLocation location, Farmer localPlayer, Point tile)
    {
        Vector2 vector = new(tile.X, tile.Y);
        if (RefusalProbe.CharacterOn(location, vector).Refused)
            return true;
        foreach (Farmer farmer in location.farmers)
        {
            if (farmer is not null && !ReferenceEquals(farmer, localPlayer) && farmer.Tile == vector)
                return true;
        }
        return false;
    }

    private void ResumeOrDetourFromStall(LocalMoveSpec specification, Vector2 currentTile, Farmer localPlayer, int tick)
    {
        if (this.TryInstallCharacterDetour(specification, currentTile, localPlayer, tick))
            return;
        PathFindController resumedPath = this.BuildNativePath(specification, localPlayer);
        if (resumedPath.pathToEndPoint is null || resumedPath.pathToEndPoint.Count == 0)
        {
            this.Fail(StallRefusalCode(DescribeStallBlocker(localPlayer.currentLocation, localPlayer, specification.TargetTile)), FormatStallEvidence(localPlayer, specification, tick));
            return;
        }
        this.pathController = resumedPath;
        localPlayer.controller = resumedPath;
        this.isStallWaiting = false;
    }

    private void FailOrDetourOnStall(LocalMoveSpec specification, Vector2 currentTile, Farmer localPlayer, int tick)
    {
        if (this.TryInstallCharacterDetour(specification, currentTile, localPlayer, tick))
            return;
        this.Fail(StallRefusalCode(DescribeStallBlocker(localPlayer.currentLocation, localPlayer, specification.TargetTile)), FormatStallEvidence(localPlayer, specification, tick));
    }

    private bool TryInstallCharacterDetour(LocalMoveSpec specification, Vector2 currentTile, Farmer localPlayer, int tick)
    {
        GameLocation? location = localPlayer.currentLocation;
        if (location is null || specification.CharacterDetourAttempts >= MaxCharacterDetourAttempts)
            return false;
        string blocker = DescribeStallBlocker(location, localPlayer, specification.TargetTile);
        if (!blocker.StartsWith("character:", StringComparison.Ordinal))
            return false;

        Vector2 requested = specification.RequestedTile ?? specification.TargetTile;
        Point actor = new((int)currentTile.X, (int)currentTile.Y);
        Point goal = new((int)requested.X, (int)requested.Y);
        if (!TryPlanCharacterDetour(
                actor,
                goal,
                tile => IsWalkableTile(location, localPlayer, new Vector2(tile.X, tile.Y)),
                tile => HasCharacterOnTile(location, localPlayer, tile),
                CharacterDetourBfsBudget,
                out IReadOnlyList<Point> steps))
            return false;

        Stack<Point> stack = new();
        for (int i = steps.Count - 1; i >= 0; i--)
            stack.Push(steps[i]);
        Point waypoint = steps[^1];
        PathFindController detourController = new(stack, location, localPlayer, waypoint) { finalFacingDirection = -1 };
        LocalMoveSpec detourSpec = specification with
        {
            TargetTile = new Vector2(waypoint.X, waypoint.Y),
            RequestedTile = waypoint == goal && !specification.StagedApproach ? null : requested,
            StagedApproach = waypoint != goal || specification.StagedApproach,
            CharacterDetourAttempts = specification.CharacterDetourAttempts + 1,
        };
        this.InstallStagedStep(detourSpec, detourController, localPlayer, tick);
        return true;
    }

    private bool TryResumeGoalAfterCharacterDetour(LocalMoveSpec specification, Farmer localPlayer, int tick)
    {
        if (specification is not { CharacterDetourAttempts: > 0, RequestedTile: Vector2 requested })
            return false;
        LocalMoveSpec resumedSpec = specification with
        {
            TargetTile = requested,
            RequestedTile = null,
            StagedApproach = false,
            StagedSteps = 0,
        };
        PathFindController resumedPath = this.BuildNativePath(resumedSpec, localPlayer);
        if (resumedPath.pathToEndPoint is not { Count: > 1 })
            return false;
        this.InstallStagedStep(resumedSpec, resumedPath, localPlayer, tick);
        return true;
    }
}
