using System;
using System.Collections.Generic;
using GameBuddy.Stardew.Core.Models;
using StardewValley;
using StardewValley.Network;
using StardewValley.Objects;

namespace GameBuddy.Stardew;

internal sealed class ContainerLockTarget
{
    internal ContainerLockTarget(string targetId, string kind, int x, int y, Chest chest)
    {
        this.TargetId = targetId;
        this.Kind = kind;
        this.X = x;
        this.Y = y;
        this.Chest = chest;
    }

    internal string TargetId { get; }

    internal string Kind { get; }

    internal int X { get; }

    internal int Y { get; }

    internal Chest Chest { get; }
}

internal sealed record ContainerLockResolution(
    IReadOnlyList<ContainerLockTarget> Targets,
    string? RefusalReasonCode,
    string? RefusalEvidence)
{
    internal bool Resolved => this.RefusalReasonCode is null;

    internal static ContainerLockResolution Ok(IReadOnlyList<ContainerLockTarget> targets) => new(targets, null, null);

    internal static ContainerLockResolution Refused(string reasonCode, string? evidence) =>
        new(Array.Empty<ContainerLockTarget>(), reasonCode, evidence);
}

internal sealed class ContainerMutexWaitState
{
    internal NetMutex? Mutex;
    internal bool Requested;
    internal bool Granted;
    internal bool Failed;
    internal bool Cancelled;
}

internal sealed class LocalContainerLockSpec
{
    internal LocalContainerLockSpec(
        string executionId,
        string requestId,
        string actionId,
        string location,
        int startedTick,
        long deadlineMs,
        IReadOnlyList<ContainerLockTarget> targets,
        IReadOnlyList<NetMutex> mutexes,
        List<ContainerMutexWaitState> waitStates,
        string activeTargetId,
        string activeTile,
        string baseEvidence,
        Func<GameLocation?, ContainerLockResolution> resolveTargets,
        Func<string, string, LocalExecutionReceipt> completeAction)
    {
        this.ExecutionId = executionId;
        this.RequestId = requestId;
        this.ActionId = actionId;
        this.Location = location;
        this.StartedTick = startedTick;
        this.DeadlineMs = deadlineMs;
        this.Targets = targets;
        this.Mutexes = mutexes;
        this.WaitStates = waitStates;
        this.ActiveTargetId = activeTargetId;
        this.ActiveTile = activeTile;
        this.BaseEvidence = baseEvidence;
        this.ResolveTargets = resolveTargets;
        this.CompleteAction = completeAction;
    }

    internal string ExecutionId { get; }

    internal string RequestId { get; }

    internal string ActionId { get; }

    internal string Location { get; }

    internal int StartedTick { get; }

    internal long DeadlineMs { get; }

    internal IReadOnlyList<ContainerLockTarget> Targets { get; }

    internal IReadOnlyList<NetMutex> Mutexes { get; }

    internal List<ContainerMutexWaitState> WaitStates { get; }

    internal string ActiveTargetId { get; }

    internal string ActiveTile { get; }

    internal string BaseEvidence { get; }

    internal Func<GameLocation?, ContainerLockResolution> ResolveTargets { get; }

    internal Func<string, string, LocalExecutionReceipt> CompleteAction { get; }
}

internal sealed class ContainerLockLease : IDisposable
{
    private readonly IReadOnlyList<NetMutex> mutexes;
    private bool released;

    internal ContainerLockLease(IReadOnlyList<NetMutex> mutexes) => this.mutexes = mutexes;

    public void Dispose()
    {
        if (this.released)
            return;
        this.released = true;
        ContainerLockOperations.ReleaseHeld(this.mutexes);
    }
}

internal static class ContainerLockOperations
{
    private const int PendingMutexMaxTicks = 90;

    internal static bool TryRequestLockImmediate(
        Chest chest,
        GameLocation location,
        ContainerMutexWaitState state)
    {
        NetMutex mutex = chest.GetMutex();
        state.Mutex ??= mutex;
        if (mutex.IsLockHeld())
        {
            state.Granted = true;
            return true;
        }
        if (!state.Requested)
        {
            state.Requested = true;
            mutex.RequestLock(
                () =>
                {
                    if (state.Cancelled)
                    {
                        if (mutex.IsLockHeld())
                            mutex.ReleaseLock();
                        return;
                    }
                    state.Granted = true;
                },
                () => state.Failed = true);
        }
        if (!state.Granted && !state.Failed)
            mutex.Update(location);
        if (mutex.IsLockHeld())
            state.Granted = true;
        return state.Granted;
    }

    internal static string? TryLockSync(Chest chest, GameLocation location)
    {
        ContainerMutexWaitState state = new() { Mutex = chest.GetMutex() };
        if (TryRequestLockImmediate(chest, location, state))
            return null;
        state.Cancelled = true;
        if (chest.GetMutex().IsLockHeld())
            chest.GetMutex().ReleaseLock();
        return ExecutionManager.ContainerLockNotGranted;
    }

    internal static LocalExecutionReceipt? AcquireAllOrWait(
        BodySlot<LocalContainerLockSpec> slot,
        string actionId,
        string requestId,
        string executionId,
        int currentTick,
        long deadlineMs,
        Func<GameLocation?, ContainerLockResolution> resolveTargets,
        string activeTargetId,
        string activeTile,
        Func<string, string, LocalExecutionReceipt> completeAction,
        Func<string, string, ExecutionState, string, string?, LocalExecutionReceipt> rememberTerminal,
        out ContainerLockLease? lease)
    {
        lease = null;
        GameLocation? location = Game1.player?.currentLocation;
        ContainerLockResolution resolution = resolveTargets(location);
        if (!resolution.Resolved)
            return rememberTerminal(requestId, executionId, ExecutionState.Rejected, resolution.RefusalReasonCode!, resolution.RefusalEvidence);

        IReadOnlyList<ContainerLockTarget> targets = resolution.Targets;
        List<NetMutex> mutexes = UniqueMutexes(targets);
        if (mutexes.Count == 0)
        {
            lease = new ContainerLockLease(Array.Empty<NetMutex>());
            return null;
        }

        string baseEvidence = DescribeTargetsEvidence(location, targets);
        List<ContainerMutexWaitState> waitStates = CreateWaitStates(mutexes);
        string? immediateReason = null;
        string? immediateEvidence = null;

        if (ContentionEvidence(mutexes) is string contentionEvidence)
        {
            immediateReason = ExecutionManager.ContainerInUse;
            immediateEvidence = $"{baseEvidence};{contentionEvidence}";
        }
        else
        {
            for (int index = 0; index < mutexes.Count; index++)
            {
                NetMutex mutex = mutexes[index];
                ContainerMutexWaitState state = waitStates[index];
                if (mutex.IsLockHeld())
                {
                    state.Granted = true;
                    continue;
                }
                state.Requested = true;
                mutex.RequestLock(
                    () =>
                    {
                        if (state.Cancelled)
                        {
                            if (mutex.IsLockHeld())
                                mutex.ReleaseLock();
                            return;
                        }
                        state.Granted = true;
                    },
                    () => state.Failed = true);
                if (!state.Granted && !state.Failed)
                    mutex.Update(location!);
                if (mutex.IsLockHeld())
                    state.Granted = true;
            }

            if (ContentionEvidence(mutexes) is string racedContention)
            {
                immediateReason = ExecutionManager.ContainerInUse;
                immediateEvidence = $"{baseEvidence};{racedContention}";
            }
            else if (AllGranted(waitStates, mutexes))
            {
                lease = new ContainerLockLease(mutexes);
                return null;
            }
            else if (waitStates.Exists(state => state.Failed) || !Game1.IsClient)
            {
                immediateReason = ExecutionManager.ContainerLockNotGranted;
                immediateEvidence = $"{baseEvidence};lock=not_granted";
            }
        }

        if (immediateReason is not null)
        {
            CancelAttempt(waitStates);
            return rememberTerminal(requestId, executionId, ExecutionState.Rejected, immediateReason, immediateEvidence);
        }

        LocalContainerLockSpec spec = new(
            executionId,
            requestId,
            actionId,
            location!.NameOrUniqueName,
            currentTick,
            deadlineMs,
            targets,
            mutexes,
            waitStates,
            activeTargetId,
            activeTile,
            baseEvidence,
            resolveTargets,
            completeAction);
        slot.Assign(spec);
        return rememberTerminal(requestId, executionId, ExecutionState.Accepted, "accepted", $"{baseEvidence};phase=pending_native_mutex");
    }

    internal static LocalExecutionReceipt? AcquireOrWait(
        BodySlot<LocalContainerLockSpec> slot,
        string actionId,
        string requestId,
        string executionId,
        GameLocation location,
        string chestId,
        int targetX,
        int targetY,
        string expectedQualifiedItemId,
        bool isFridge,
        Chest chest,
        int currentTick,
        long deadlineMs,
        Func<string, string, LocalExecutionReceipt> completeAction,
        Func<string, string, ExecutionState, string, string?, LocalExecutionReceipt> rememberTerminal,
        Func<Chest, GameLocation, string?> syncTakeLock)
    {
        if (chest.GetMutex().IsLockHeld())
            return null;
        string kind = isFridge ? "fridge" : "chest";
        Func<GameLocation?, ContainerLockResolution> resolver = live =>
        {
            string locationName = live?.NameOrUniqueName ?? "none";
            if (live is null || !string.Equals(live.NameOrUniqueName, location.NameOrUniqueName, StringComparison.Ordinal))
                return ContainerLockResolution.Refused("chest_target_changed", $"location={location.NameOrUniqueName};target={chestId};tile={targetX},{targetY}");
            ExecutionManager.StorageContainerResolution resolved = ExecutionManager.ResolveStorageContainerById(live, chestId);
            if (!resolved.Resolved || resolved.Chest is null)
                return ContainerLockResolution.Refused(resolved.RefusalReasonCode ?? "chest_target_changed", $"location={locationName};target={chestId};tile={targetX},{targetY}");
            return ContainerLockResolution.Ok(new[]
            {
                new ContainerLockTarget(chestId, kind, resolved.X, resolved.Y, resolved.Chest),
            });
        };
        return AcquireAllOrWait(
            slot,
            actionId,
            requestId,
            executionId,
            currentTick,
            deadlineMs,
            resolver,
            chestId,
            $"{targetX},{targetY}",
            completeAction,
            rememberTerminal,
            out _);
    }

    internal static void Advance(
        BodySlot<LocalContainerLockSpec> slot,
        int currentTick,
        long nowMs,
        Action advanceRevision,
        Func<string, string, ExecutionState, string, string?, LocalExecutionReceipt> rememberTerminal)
    {
        LocalContainerLockSpec? spec = slot.Peek();
        if (spec is null)
            return;

        GameLocation? location = Game1.player?.currentLocation;
        ContainerLockResolution resolution = spec.ResolveTargets(location);
        if (!resolution.Resolved)
        {
            CancelPending(slot, spec, ExecutionState.Rejected, resolution.RefusalReasonCode!, resolution.RefusalEvidence ?? spec.BaseEvidence, advanceRevision, rememberTerminal);
            return;
        }
        if (!TargetsStillMatch(spec.Targets, resolution.Targets))
        {
            CancelPending(slot, spec, ExecutionState.Rejected, "chest_target_changed", $"{spec.BaseEvidence};lock=changed", advanceRevision, rememberTerminal);
            return;
        }

        for (int index = 0; index < spec.WaitStates.Count; index++)
        {
            ContainerMutexWaitState state = spec.WaitStates[index];
            NetMutex? mutex = state.Mutex;
            if (mutex is null)
                continue;
            if (mutex.IsLocked() && !mutex.IsLockHeld())
            {
                CancelPending(slot, spec, ExecutionState.Rejected, ExecutionManager.ContainerInUse, $"{spec.BaseEvidence};lock=held_by_other_player", advanceRevision, rememberTerminal);
                return;
            }
            if (!state.Granted && !state.Failed && !mutex.IsLockHeld())
                mutex.Update(location!);
            if (mutex.IsLockHeld())
                state.Granted = true;
        }

        if (AllGranted(spec.WaitStates, spec.Mutexes))
        {
            slot.Clear();
            advanceRevision();
            try
            {
                _ = spec.CompleteAction(spec.ExecutionId, spec.RequestId);
            }
            finally
            {
                CancelAttempt(spec.WaitStates);
            }
            return;
        }

        if (spec.WaitStates.Exists(state => state.Failed)
            || currentTick - spec.StartedTick >= PendingMutexMaxTicks
            || nowMs >= spec.DeadlineMs)
        {
            CancelPending(slot, spec, ExecutionState.Rejected, ExecutionManager.ContainerLockNotGranted, $"{spec.BaseEvidence};lock=not_granted", advanceRevision, rememberTerminal);
        }
    }

    internal static void AbortActive(
        BodySlot<LocalContainerLockSpec> slot,
        ExecutionState state,
        string reasonCode,
        Action advanceRevision,
        Func<string, string, ExecutionState, string, string?, LocalExecutionReceipt> rememberTerminal)
    {
        LocalContainerLockSpec? spec = slot.Peek();
        if (spec is null)
            return;
        CancelPending(slot, spec, state, reasonCode, $"{spec.BaseEvidence};phase=pending_native_mutex", advanceRevision, rememberTerminal);
    }

    internal static bool ActiveMismatches(BodySlot<LocalContainerLockSpec> slot, string requestId, string executionId) =>
        slot.Peek() is { } spec && (spec.RequestId != requestId || spec.ExecutionId != executionId);

    internal static BridgeActiveExecution? DescribeActive(
        BodySlot<LocalContainerLockSpec> slot,
        IReadOnlyDictionary<string, LocalExecutionReceipt> receiptsByRequestId)
    {
        LocalContainerLockSpec? spec = slot.Peek();
        if (spec is null)
            return null;
        receiptsByRequestId.TryGetValue(spec.RequestId, out LocalExecutionReceipt? receipt);
        return new BridgeActiveExecution(
            spec.ExecutionId,
            spec.RequestId,
            spec.ActionId,
            (receipt?.State ?? ExecutionState.Accepted).ToWireValue(),
            receipt?.ReasonCode ?? "accepted",
            new Dictionary<string, string>
            {
                ["target"] = spec.ActiveTargetId,
                ["tile"] = spec.ActiveTile,
                ["phase"] = "pending_native_mutex",
            },
            null,
            true);
    }

    internal static void ReleaseHeld(IReadOnlyList<NetMutex> mutexes)
    {
        foreach (NetMutex mutex in mutexes)
        {
            if (mutex.IsLockHeld())
                mutex.ReleaseLock();
        }
    }

    private static List<NetMutex> UniqueMutexes(IReadOnlyList<ContainerLockTarget> targets)
    {
        List<NetMutex> mutexes = new();
        foreach (ContainerLockTarget target in targets)
        {
            NetMutex mutex = target.Chest.GetMutex();
            if (!mutexes.Exists(candidate => ReferenceEquals(candidate, mutex)))
                mutexes.Add(mutex);
        }
        return mutexes;
    }

    private static List<ContainerMutexWaitState> CreateWaitStates(IReadOnlyList<NetMutex> mutexes)
    {
        List<ContainerMutexWaitState> states = new(mutexes.Count);
        foreach (NetMutex mutex in mutexes)
            states.Add(new ContainerMutexWaitState { Mutex = mutex });
        return states;
    }

    private static string? ContentionEvidence(IReadOnlyList<NetMutex> mutexes)
    {
        foreach (NetMutex mutex in mutexes)
        {
            if (mutex.IsLocked() && !mutex.IsLockHeld())
                return "lock=held_by_other_player";
        }
        return null;
    }

    private static bool AllGranted(IReadOnlyList<ContainerMutexWaitState> states, IReadOnlyList<NetMutex> mutexes)
    {
        for (int index = 0; index < states.Count; index++)
        {
            ContainerMutexWaitState state = states[index];
            if (!state.Granted && !mutexes[index].IsLockHeld())
                return false;
        }
        return states.Count > 0;
    }

    private static bool TargetsStillMatch(IReadOnlyList<ContainerLockTarget> expected, IReadOnlyList<ContainerLockTarget> actual)
    {
        if (expected.Count != actual.Count)
            return false;
        for (int index = 0; index < expected.Count; index++)
        {
            ContainerLockTarget left = expected[index];
            ContainerLockTarget right = actual[index];
            if (!string.Equals(left.TargetId, right.TargetId, StringComparison.Ordinal)
                || !string.Equals(left.Kind, right.Kind, StringComparison.Ordinal)
                || left.X != right.X
                || left.Y != right.Y
                || !ReferenceEquals(left.Chest, right.Chest))
                return false;
        }
        return true;
    }

    private static string DescribeTargetsEvidence(GameLocation? location, IReadOnlyList<ContainerLockTarget> targets)
    {
        string locationName = location?.NameOrUniqueName ?? "none";
        if (targets.Count == 1)
        {
            ContainerLockTarget target = targets[0];
            return $"location={locationName};target={target.TargetId};tile={target.X},{target.Y};container={target.Kind}";
        }
        List<string> rows = new(targets.Count);
        foreach (ContainerLockTarget target in targets)
            rows.Add($"{target.TargetId}:{target.Kind}@{target.X},{target.Y}");
        return $"location={locationName};targets={string.Join("|", rows)}";
    }

    private static void CancelAttempt(List<ContainerMutexWaitState> states)
    {
        foreach (ContainerMutexWaitState state in states)
        {
            state.Cancelled = true;
            if (state.Mutex is { } mutex && mutex.IsLockHeld())
                mutex.ReleaseLock();
        }
    }

    private static void CancelPending(
        BodySlot<LocalContainerLockSpec> slot,
        LocalContainerLockSpec spec,
        ExecutionState state,
        string reasonCode,
        string evidence,
        Action advanceRevision,
        Func<string, string, ExecutionState, string, string?, LocalExecutionReceipt> rememberTerminal)
    {
        CancelAttempt(spec.WaitStates);
        slot.Clear();
        advanceRevision();
        _ = rememberTerminal(spec.RequestId, spec.ExecutionId, state, reasonCode, evidence);
    }
}
