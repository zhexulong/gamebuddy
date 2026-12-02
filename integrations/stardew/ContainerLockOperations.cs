using System;
using System.Collections.Generic;
using GameBuddy.Stardew.Core.Models;
using StardewValley;
using StardewValley.Network;
using StardewValley.Objects;

namespace GameBuddy.Stardew;

internal static class ContainerLockOperations
{
    private const int PendingMutexMaxTicks = 90;

    internal static bool TryRequestLockImmediate(
        Chest chest,
        GameLocation location,
        ContainerMutexWaitState state)
    {
        NetMutex mutex = chest.GetMutex();
        if (mutex.IsLockHeld())
        {
            state.Granted = true;
            return true;
        }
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
            mutex.Update(location);
        return state.Granted || mutex.IsLockHeld();
    }

    internal static string? TryLockSync(Chest chest, GameLocation location)
    {
        ContainerMutexWaitState state = new();
        if (TryRequestLockImmediate(chest, location, state))
            return null;
        state.Cancelled = true;
        if (chest.GetMutex().IsLockHeld())
            chest.GetMutex().ReleaseLock();
        return ExecutionManager.ContainerLockNotGranted;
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
        string baseEvidence = $"location={location.NameOrUniqueName};target={chestId};tile={targetX},{targetY};container={kind}";
        if (!Game1.IsClient)
        {
            if (syncTakeLock(chest, location) is string lockRefusal)
                return rememberTerminal(requestId, executionId, ExecutionState.Rejected, lockRefusal, $"{baseEvidence};lock=not_granted");
            return null;
        }
        ContainerMutexWaitState waitState = new();
        if (TryRequestLockImmediate(chest, location, waitState))
            return null;
        if (waitState.Failed)
        {
            waitState.Cancelled = true;
            return rememberTerminal(requestId, executionId, ExecutionState.Rejected, ExecutionManager.ContainerLockNotGranted, $"{baseEvidence};lock=not_granted");
        }
        LocalContainerLockSpec spec = new(executionId, requestId, actionId, location.NameOrUniqueName, chestId, targetX, targetY, expectedQualifiedItemId, isFridge, currentTick, deadlineMs, waitState, completeAction);
        slot.Assign(spec);
        return rememberTerminal(requestId, executionId, ExecutionState.Accepted, "accepted", $"{baseEvidence};phase=pending_native_mutex");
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
        if (location is null || !string.Equals(location.NameOrUniqueName, spec.Location, StringComparison.Ordinal))
        {
            CancelPending(slot, spec, chest: null, ExecutionState.Rejected, "chest_target_changed",
                $"location={spec.Location};target={spec.ChestId};tile={spec.TargetX},{spec.TargetY}", advanceRevision, rememberTerminal);
            return;
        }

        ExecutionManager.StorageContainerResolution resolved = ExecutionManager.ResolveStorageContainerById(location, spec.ChestId);
        if (!resolved.Resolved || resolved.Chest is null)
        {
            CancelPending(slot, spec, chest: null, ExecutionState.Rejected, resolved.RefusalReasonCode ?? "chest_target_changed",
                $"target={spec.ChestId}", advanceRevision, rememberTerminal);
            return;
        }

        Chest chest = resolved.Chest;
        NetMutex mutex = chest.GetMutex();
        if (!spec.WaitState.Granted && !spec.WaitState.Failed && !mutex.IsLockHeld())
            mutex.Update(location);

        if (spec.WaitState.Granted || mutex.IsLockHeld())
        {
            slot.Clear();
            advanceRevision();
            _ = spec.CompleteAction(spec.ExecutionId, spec.RequestId);
            return;
        }

        string kind = spec.IsFridge ? "fridge" : "chest";
        string baseEvidence = $"location={spec.Location};target={spec.ChestId};tile={spec.TargetX},{spec.TargetY};container={kind}";
        if (ExecutionManager.ReadContainerContentionRefusal(chest) is string contentionRefusal)
        {
            CancelPending(slot, spec, chest, ExecutionState.Rejected, contentionRefusal, $"{baseEvidence};lock=held_by_other_player", advanceRevision, rememberTerminal);
            return;
        }

        if (spec.WaitState.Failed || currentTick - spec.StartedTick >= PendingMutexMaxTicks || nowMs >= spec.DeadlineMs)
        {
            CancelPending(slot, spec, chest, ExecutionState.Rejected, ExecutionManager.ContainerLockNotGranted, $"{baseEvidence};lock=not_granted", advanceRevision, rememberTerminal);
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
        GameLocation? location = Game1.player?.currentLocation;
        Chest? chest = location is not null
            ? ExecutionManager.ResolveStorageContainerById(location, spec.ChestId).Chest
            : null;
        string kind = spec.IsFridge ? "fridge" : "chest";
        CancelPending(slot, spec, chest, state, reasonCode,
            $"location={spec.Location};target={spec.ChestId};tile={spec.TargetX},{spec.TargetY};container={kind};phase=pending_native_mutex",
            advanceRevision, rememberTerminal);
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
                ["target"] = spec.ChestId,
                ["tile"] = $"{spec.TargetX},{spec.TargetY}",
                ["phase"] = "pending_native_mutex",
            },
            null,
            true);
    }

    private static void CancelPending(
        BodySlot<LocalContainerLockSpec> slot,
        LocalContainerLockSpec spec,
        Chest? chest,
        ExecutionState state,
        string reasonCode,
        string evidence,
        Action advanceRevision,
        Func<string, string, ExecutionState, string, string?, LocalExecutionReceipt> rememberTerminal)
    {
        spec.WaitState.Cancelled = true;
        if (chest is not null && chest.GetMutex().IsLockHeld())
            chest.GetMutex().ReleaseLock();
        slot.Clear();
        advanceRevision();
        _ = rememberTerminal(spec.RequestId, spec.ExecutionId, state, reasonCode, evidence);
    }
}
