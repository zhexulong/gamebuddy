namespace GameBuddy.Stardew.Core.Policy;

public enum ApproachReaimAction
{
    ExecuteNow,
    Reaim,
    Exhausted,
    DeadlineExpired,
}

public readonly record struct ApproachReaimDecision(
    ApproachReaimAction Action,
    (int X, int Y)? TargetTile,
    int NextReaimCount,
    string? ReasonCode);

public static class ApproachReaimPolicy
{
    public const int DefaultMaxReaims = 4;

    public const string TargetMovedDuringApproachReasonCode = "target_moved_during_approach";

    public const string DeadlineExpiredReasonCode = "tool_approach_deadline_expired";

    public static ApproachReaimDecision Decide(
        bool hasLiveTargetResolver,
        (int X, int Y)? liveTile,
        bool inReachOfTarget,
        bool outsideDeclaredStance,
        int reaimCount,
        int maxReaims,
        long nowMs,
        long deadlineMs)
    {
        if (!hasLiveTargetResolver)
            return new ApproachReaimDecision(ApproachReaimAction.ExecuteNow, liveTile, reaimCount, null);
        if (liveTile is null)
            return new ApproachReaimDecision(ApproachReaimAction.ExecuteNow, null, reaimCount, null);
        if (inReachOfTarget && !outsideDeclaredStance)
            return new ApproachReaimDecision(ApproachReaimAction.ExecuteNow, liveTile, reaimCount, null);
        if (nowMs > deadlineMs)
            return new ApproachReaimDecision(ApproachReaimAction.DeadlineExpired, liveTile, reaimCount, DeadlineExpiredReasonCode);
        if (reaimCount >= maxReaims)
            return new ApproachReaimDecision(ApproachReaimAction.Exhausted, liveTile, reaimCount, TargetMovedDuringApproachReasonCode);
        return new ApproachReaimDecision(ApproachReaimAction.Reaim, liveTile, reaimCount + 1, null);
    }
}
