using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using FluentAssertions;
using FsCheck;
using FsCheck.Xunit;
using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE RECEIPT LEDGER IS A BOUNDED FIFO, AND EVICTION RETIRES ONE RECORD AT A TIME.
///
/// <para>
/// <see cref="ExecutionReceiptStore"/> remembers at most
/// <see cref="ExecutionReceiptStore.MaximumRememberedReceipts"/> requests, evicting the oldest insertion when the next one
/// arrives (<c>receiptOrder</c> is the ring). One request is not one map entry: the receipt, its action identity, its
/// execution identity and the address it named are four maps written by four different seams and retired by ONE block in
/// <c>Remember</c>. A store that evicted the receipt and left the action id behind would answer "which action was this"
/// for a request it just forgot, and a store that kept only the receipt would leave the idle drain believing it still owes
/// a silence to an execution nobody can look up any more.
/// </para>
///
/// <para>
/// THE PROPERTY IS A MODEL, NOT A HAND-PICKED CASE. The generators drive insert/update/settle sequences whose length
/// crosses the bound many times over, against a model of exactly the two rules <c>Remember</c> states (insertion order, one
/// bound), and every step compares all four maps to it. "Drain slower than fill" is the update path: re-remembering a
/// request whose id is already stored must not consume a second slot, or a long-running execution would push the whole
/// history out of the ledger by making progress.
/// </para>
/// </summary>
public sealed class BoundedReceiptLedgerModelPropertyTests
{
    /// <summary>Enough operations that every generated run crosses the bound many times over.</summary>
    private const int Operations = 700;

    [Property(MaxTest = 50)]
    public Property Remember_KeepsTheBound_AndEvictsOnlyWholeRecords(int[] seeds, bool[] terminals)
    {
        Model model = new();
        var store = new ExecutionReceiptStore(new BodyOwnershipSeam());
        int nextRequest = 0;

        for (int step = 0; step < Operations; step++)
        {
            int choice = At(seeds, step, step);
            bool terminal = At(terminals, step, step % 2 == 0);
            // An UPDATE re-remembers a request the model still holds; an INSERT is a request the ledger has never seen.
            bool update = model.Count > 0 && (choice & 1) == 1;
            string requestId;
            string executionId;
            string actionId;
            if (update)
            {
                requestId = model.IdAt((choice >> 1) & int.MaxValue);
                executionId = model.ExecutionIdOf(requestId);
                // `Remember` never rewrites the identity maps: the action a request was bound to stays its action, however
                // many progress transitions the same request stores afterwards.
                actionId = model.ActionIdOf(requestId);
            }
            else
            {
                requestId = "req_" + nextRequest.ToString("D4", CultureInfo.InvariantCulture);
                executionId = "exec_" + nextRequest.ToString("D4", CultureInfo.InvariantCulture);
                actionId = "action_" + (step % 3).ToString(CultureInfo.InvariantCulture);
                nextRequest++;
                store.TryBindDispatch(requestId, actionId, executionId, out string bindReason)
                    .Should().BeTrue($"a fresh request binds its identity; refused `{bindReason}`");
                store.RecordAddressedTarget(requestId, Model.TargetOf(requestId));
            }

            var receipt = new LocalExecutionReceipt(
                executionId,
                requestId,
                terminal ? ExecutionState.Succeeded : ExecutionState.Running,
                terminal ? "task_complete" : "in_flight",
                step,
                Evidence: "step=" + step.ToString(CultureInfo.InvariantCulture),
                ActionId: actionId);
            store.Remember(receipt);
            model.Remember(requestId, actionId, executionId, terminal);

            string drift = model.FirstDrift(store);
            if (drift.Length > 0)
            {
                return false.ToProperty().Label(
                    $"op {step} ({(update ? "update" : "insert")} {requestId}, terminal={terminal}) — {drift}");
            }
        }

        return true.ToProperty();
    }

    /// <summary>One generated sequence element, or a value derived from the step when the generator produced none.</summary>
    private static int At(int[] values, int index, int fallback) => values.Length == 0 ? fallback : values[index % values.Length];

    /// <summary>The same rule for the generated terminal flags.</summary>
    private static bool At(bool[] values, int index, bool fallback) => values.Length == 0 ? fallback : values[index % values.Length];

    /// <summary>
    /// The model of the ledger: the two rules <c>Remember</c> states, and nothing else.
    /// </summary>
    private sealed class Model
    {
        private readonly List<string> order = new();
        private readonly Dictionary<string, Entry> entries = new(StringComparer.Ordinal);
        // The requests the bound has already retired. Insertion ids are minted once and never reused, so a forgotten
        // request cannot legitimately come back - which is what makes "the ledger still answers for it" a defect.
        private readonly HashSet<string> forgotten = new(StringComparer.Ordinal);

        internal int Count => this.order.Count;

        internal string IdAt(int index) => this.order[index % this.order.Count];

        internal string ExecutionIdOf(string requestId) => this.entries[requestId].ExecutionId;

        internal string ActionIdOf(string requestId) => this.entries[requestId].ActionId;

        internal static string TargetOf(string requestId) => "target_" + requestId;

        internal void Remember(string requestId, string actionId, string executionId, bool terminal)
        {
            if (this.entries.TryGetValue(requestId, out Entry? stored) && stored.Terminal && !terminal)
            {
                // A settled receipt stands: the late progress transition is refused and nothing is enqueued.
                return;
            }

            if (!this.entries.ContainsKey(requestId))
            {
                this.order.Add(requestId);
                if (this.order.Count > ExecutionReceiptStore.MaximumRememberedReceipts)
                {
                    this.forgotten.Add(this.order[0]);
                    this.entries.Remove(this.order[0]);
                    this.order.RemoveAt(0);
                }
            }

            this.entries[requestId] = new Entry(actionId, executionId, terminal);
        }

        /// <summary>The first way the store disagrees with the model, or an empty string when it agrees.</summary>
        internal string FirstDrift(ExecutionReceiptStore store)
        {
            if (store.ByRequestId.Count > ExecutionReceiptStore.MaximumRememberedReceipts)
            {
                return $"the ledger grew to {store.ByRequestId.Count} past its bound of "
                    + ExecutionReceiptStore.MaximumRememberedReceipts.ToString(CultureInfo.InvariantCulture);
            }

            if (store.ByRequestId.Count != this.entries.Count)
            {
                return $"the ledger holds {store.ByRequestId.Count} receipts where the model holds {this.entries.Count}"
                    + $" (stored: {Join(store.ByRequestId.Keys)}); (model: {Join(this.entries.Keys)})";
            }

            foreach (string requestId in this.entries.Keys.OrderBy(key => key, StringComparer.Ordinal))
            {
                Entry expected = this.entries[requestId];
                if (!store.TryGetReceipt(requestId, out LocalExecutionReceipt receipt))
                {
                    return $"the model holds `{requestId}` and the ledger did not return its receipt";
                }

                if (!string.Equals(receipt.ExecutionId, expected.ExecutionId, StringComparison.Ordinal))
                {
                    return $"`{requestId}` kept execution `{receipt.ExecutionId}` where the model holds `{expected.ExecutionId}`";
                }

                // THE RECORD IS ONE RECORD: the three identity maps retire with the receipt they describe, never before.
                string actionId = store.TryGetActionId(requestId, out string keptAction) ? keptAction : "<evicted>";
                if (!string.Equals(actionId, expected.ActionId, StringComparison.Ordinal))
                {
                    return $"`{requestId}` receipt survived with action `{actionId}` where the model holds `{expected.ActionId}`";
                }

                string executionId = store.TryGetBoundExecutionId(requestId, out string keptExecution) ? keptExecution : "<evicted>";
                if (!string.Equals(executionId, expected.ExecutionId, StringComparison.Ordinal))
                {
                    return $"`{requestId}` receipt survived with execution `{executionId}` where the model holds `{expected.ExecutionId}`";
                }

                string target = store.TryGetAddressedTarget(requestId, out string keptTarget) ? keptTarget : "<evicted>";
                if (!string.Equals(target, TargetOf(requestId), StringComparison.Ordinal))
                {
                    return $"`{requestId}` receipt survived with target `{target}` where the model holds `{TargetOf(requestId)}`";
                }
            }

            string newest = this.order[^1];
            if (store.MostRecentReceipt is not { } mostRecent
                || !string.Equals(mostRecent.RequestId, newest, StringComparison.Ordinal))
            {
                return $"the newest stored receipt is `{store.MostRecentReceipt?.RequestId ?? "<none>"}` where the model's insertion order ends at `{newest}`";
            }

            // AND A RETIRED RECORD IS GONE FROM ALL FOUR MAPS: a request the bound dropped must not still answer "which
            // action was this" or "which execution", because those answers are kept for a receipt nobody can read any
            // more. This is the direction the live-entry loop above cannot see.
            foreach (string requestId in this.forgotten.OrderBy(key => key, StringComparer.Ordinal))
            {
                if (store.TryGetReceipt(requestId, out _))
                {
                    return $"the ledger grew past its bound and still returns the receipt of `{requestId}`, which the model retired";
                }

                if (store.TryGetActionId(requestId, out string forgottenAction))
                {
                    return $"`{requestId}` was evicted and the ledger still answers its action `{forgottenAction}`";
                }

                if (store.TryGetBoundExecutionId(requestId, out string forgottenExecution))
                {
                    return $"`{requestId}` was evicted and the ledger still answers its execution `{forgottenExecution}`";
                }

                if (store.TryGetAddressedTarget(requestId, out string forgottenTarget))
                {
                    return $"`{requestId}` was evicted and the ledger still answers its address `{forgottenTarget}`";
                }
            }

            return string.Empty;
        }

        private static string Join(IEnumerable<string> keys) =>
            string.Join(",", keys.OrderBy(key => key, StringComparer.Ordinal));

        private sealed record Entry(string ActionId, string ExecutionId, bool Terminal);
    }

    /// <summary>
    /// The body seam the ledger asks when a receipt settles: the one collaborator <c>Remember</c> reaches outward to. It
    /// answers "nothing is owned", so the eviction under test is never confounded with a live body hold.
    /// </summary>
    private sealed class BodyOwnershipSeam : IActiveBodyOwnership
    {
        public bool HasOwnership(string executionId) => false;

        public void ReleaseModalLease(string executionId)
        {
        }
    }
}
