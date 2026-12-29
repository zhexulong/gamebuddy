using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.BodyPrograms;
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

    private sealed record ClearingToReach(
        ClearingPlan Plan,
        FirstClearStep Step,
        IReadOnlyDictionary<Point, string> Kinds,
        (int X, int Y) GoalTile)
    {
        public string? KindAt((int X, int Y) tile) =>
            this.Kinds.TryGetValue(new Point(tile.X, tile.Y), out string? kind) ? kind : null;
    }

    private static ClearingToReach? ResolveClearingToReach(
        Farmer localPlayer,
        Vector2 target,
        IReadOnlyList<(int X, int Y)>? approachTiles = null)
    {
        StardewValley.GameLocation? location = localPlayer.currentLocation;
        if (location is null)
            return null;
        var layer = location.map.Layers[0];
        Point actor = new((int)localPlayer.Tile.X, (int)localPlayer.Tile.Y);
        Point targetTile = new((int)target.X, (int)target.Y);
        var walkable = new HashSet<Point>();
        for (int x = 0; x < layer.LayerWidth; x += 1)
            for (int y = 0; y < layer.LayerHeight; y += 1)
            {
                if (IsWalkableTile(location, localPlayer, new Vector2(x, y)))
                    walkable.Add(new Point(x, y));
            }
        var clearable = new Dictionary<Point, int>();
        var kinds = new Dictionary<Point, string>();
        CollectClearableTiles(location, localPlayer, clearable, kinds);
        if (clearable.Count == 0)
            return null;
        HashSet<(int X, int Y)> walkableTiles = walkable.Select(tile => (tile.X, tile.Y)).ToHashSet();
        var clearableTiles = clearable.ToDictionary(entry => (entry.Key.X, entry.Key.Y), entry => entry.Value);
        ClearingPlan plan = approachTiles is { Count: > 0 }
            ? ClearingPlanner.PlanToAny((actor.X, actor.Y), approachTiles, walkableTiles, clearableTiles)
            : ClearingPlanner.Plan((actor.X, actor.Y), (targetTile.X, targetTile.Y), walkableTiles, clearableTiles);
        (int X, int Y) goalTile = plan.Goal
            ?? (approachTiles is { Count: > 0 } ? approachTiles[0] : (targetTile.X, targetTile.Y));
        FirstClearStep step = ClearStepPlanner.Resolve((actor.X, actor.Y), plan, walkableTiles);
        return new ClearingToReach(plan, step, kinds, goalTile);
    }

    internal ClearStepOffer? ResolveClearStep(
        Farmer localPlayer,
        Vector2 targetTile,
        IReadOnlyList<(int X, int Y)>? approachTiles = null)
    {
        try
        {
            if (ResolveClearingToReach(localPlayer, targetTile, approachTiles) is not { } resolution)
                return null;
            FirstClearStep step = resolution.Step;
            if (!step.Reachable || step.BlockerTile is null || step.ApproachTile is null)
                return null;
            if (ClearingEvidence.DescribeFirstStep(step, resolution.KindAt) is not { } evidence)
                return null;
            return new ClearStepOffer(step, evidence, ClearingEvidence.DescribeClearChain(resolution.Plan, resolution.KindAt), resolution.GoalTile);
        }
        catch
        {
            return null;
        }
    }

    /// <summary>What opens a route the engine cannot walk: the first clear, as the receipt names it.</summary>
    internal sealed record ClearStepOffer(FirstClearStep Step, string Evidence, string? Chain = null, (int X, int Y)? GoalTile = null);
}
