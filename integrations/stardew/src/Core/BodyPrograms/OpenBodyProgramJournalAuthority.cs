using System.Collections.ObjectModel;
using System.Globalization;
using System.Text.Json;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;

namespace GameBuddy.Stardew.Core.BodyPrograms;

/// <summary>Lifecycle state for one Mod-owned Body Program authority tuple.</summary>
public enum BodyProgramAuthorityLifecycleState
{
    Open,
    Draining,
    Closed,
}

/// <summary>Single Mod-owned dynamic program authority. Host candidates never become authority before journal commit.</summary>
public sealed class OpenBodyProgramJournalAuthority
{
    private readonly IBodyProgramJournalStore store;
    private readonly BodyProgramActionCatalog catalog;
    private readonly BridgeScope scope;
    private readonly Func<BodyProgramPolicyIdentity> currentPolicy;
    private readonly Func<long> nowMs;
    private readonly object lifecycleGate = new();
    private BodyProgramAuthorityLifecycleState lifecycleState = BodyProgramAuthorityLifecycleState.Open;
    private int activeControllerUpdates;
    private readonly Dictionary<int, int> activeControllerUpdatesByThread = new();
    private bool policyIdentityChanged;
    private BodyProgramJournalState state;

    private OpenBodyProgramJournalAuthority(IBodyProgramJournalStore store, BodyProgramActionCatalog catalog, BridgeScope scope, Func<BodyProgramPolicyIdentity> currentPolicy,
        Func<long> nowMs, BodyProgramJournalState state, BodyProgramJournalOpenStatus status)
    {
        this.store = store; this.catalog = catalog; this.scope = scope; this.currentPolicy = currentPolicy; this.nowMs = nowMs; this.state = state; this.OpenStatus = status;
    }

    /// <summary>
    /// How stale a dispatched node's durable deadline must be before journal open abandons its program
    /// (ADR-006 amendment). The clock is <see cref="BodyProgramJournalNode.DerivedDeadlineMs"/>, the durable
    /// dispatch anchor: the Mod derives it at dispatch from the action's own descriptor watchdog.
    /// </summary>
    /// <remarks>
    /// Why one full largest-action watchdog: the largest execution budget any published action declares is the
    /// ten-minute navigation/lifecycle ceiling (<see cref="FarmhandActionCatalog.LifecycleWatchdogMs"/>), so
    /// requiring a further ten minutes past the deadline means a node is only abandoned once its dispatch is at
    /// least ~11 minutes old for an ordinary 60s action and ~20 minutes for a navigation/lifecycle one - strictly
    /// beyond every legitimate action window, so no live process could still settle it. Anything fresher is left
    /// alone, because a crash that recent may still be recovering.
    /// </remarks>
    internal const long RecoveryAbandonAgeMs = FarmhandActionCatalog.LifecycleWatchdogMs;

    /// <summary>Stable audit reason for a journal-open abandonment of a program whose unknown dispatch aged out.</summary>
    internal const string RecoveryAbandonReasonCode = "journal_open_stale_dispatch";

    public BodyProgramJournalOpenStatus OpenStatus { get; private set; }

    /// <summary>
    /// The older journal this open set aside, when there was one: which shape it was written in, and the lengths of what
    /// it held. Null for every other open, including <see cref="BodyProgramJournalOpenStatus.Corrupt"/> - a journal this
    /// build cannot read is not one it may discard.
    ///
    /// <para>
    /// Published once by <c>ModEntry</c> (the only place with a logger) as
    /// <c>body_program_journal_superseded fromSchema=...;discardedPrograms=...;discardedNodes=...</c>, so a fresh journal
    /// starting is an operational fact instead of a silent one.
    /// </para>
    /// </summary>
    public BodyProgramJournalSupersede? Superseded { get; private set; }

    /// <summary>
    /// Current lifecycle state of this exact authority tuple. A tuple moves only
    /// forward: Open → Draining → Closed.
    /// </summary>
    public BodyProgramAuthorityLifecycleState LifecycleState
    {
        get
        {
            lock (this.lifecycleGate)
                return this.lifecycleState;
        }
    }

    public BodyProgramJournalState Snapshot
    {
        get
        {
            this.ThrowIfLifecycleUnavailable();
            return this.state;
        }
    }

    /// <summary>
    /// Revokes this exact authority tuple and synchronously drains any active
    /// game-thread controller update. A close re-entered by a synchronous
    /// admission/native callback returns Draining rather than waiting on itself;
    /// the outermost update completes the one-time Closed transition.
    /// </summary>
    public BodyProgramAuthorityLifecycleState Close()
    {
        lock (this.lifecycleGate)
        {
            if (this.lifecycleState == BodyProgramAuthorityLifecycleState.Closed)
                return BodyProgramAuthorityLifecycleState.Closed;

            this.lifecycleState = BodyProgramAuthorityLifecycleState.Draining;
            if (this.activeControllerUpdates == 0)
            {
                this.lifecycleState = BodyProgramAuthorityLifecycleState.Closed;
                Monitor.PulseAll(this.lifecycleGate);
                return BodyProgramAuthorityLifecycleState.Closed;
            }

            if (this.activeControllerUpdatesByThread.ContainsKey(Environment.CurrentManagedThreadId))
                return BodyProgramAuthorityLifecycleState.Draining;

            while (this.activeControllerUpdates > 0)
                Monitor.Wait(this.lifecycleGate);
            return this.lifecycleState;
        }
    }

    internal bool IsLifecycleOpen
    {
        get
        {
            lock (this.lifecycleGate)
                return this.lifecycleState == BodyProgramAuthorityLifecycleState.Open;
        }
    }

    internal bool TryEnterControllerUpdate()
    {
        lock (this.lifecycleGate)
        {
            if (this.lifecycleState != BodyProgramAuthorityLifecycleState.Open)
                return false;
            this.activeControllerUpdates++;
            int threadId = Environment.CurrentManagedThreadId;
            this.activeControllerUpdatesByThread[threadId] = this.activeControllerUpdatesByThread.GetValueOrDefault(threadId) + 1;
            return true;
        }
    }

    internal void ExitControllerUpdate()
    {
        lock (this.lifecycleGate)
        {
            if (this.activeControllerUpdates <= 0)
                throw new InvalidOperationException("Body Program controller lifecycle update was not entered.");
            this.activeControllerUpdates--;
            int threadId = Environment.CurrentManagedThreadId;
            if (!this.activeControllerUpdatesByThread.TryGetValue(threadId, out int threadUpdates) || threadUpdates <= 0)
                throw new InvalidOperationException("Body Program controller lifecycle update thread ownership was not recorded.");
            if (threadUpdates == 1)
                this.activeControllerUpdatesByThread.Remove(threadId);
            else
                this.activeControllerUpdatesByThread[threadId] = threadUpdates - 1;
            if (this.activeControllerUpdates == 0)
            {
                if (this.lifecycleState == BodyProgramAuthorityLifecycleState.Draining)
                    this.lifecycleState = BodyProgramAuthorityLifecycleState.Closed;
                Monitor.PulseAll(this.lifecycleGate);
            }
        }
    }

    public static OpenBodyProgramJournalAuthority Open(IBodyProgramJournalStore store, BodyProgramActionCatalog catalog, BridgeScope scope, Func<BodyProgramPolicyIdentity> currentPolicy, Func<long> nowMs)
    {
        ArgumentNullException.ThrowIfNull(store); ArgumentNullException.ThrowIfNull(catalog); ArgumentNullException.ThrowIfNull(scope); ArgumentNullException.ThrowIfNull(currentPolicy); ArgumentNullException.ThrowIfNull(nowMs);
        BodyProgramPolicyIdentity policy = currentPolicy();
        if (!scope.IsValid || !policy.IsValid) throw new ArgumentException("Scope and policy identity must be valid.");
        try
        {
            BodyProgramJournalReadResult? read = store.Read();
            if (read is null || !Enum.IsDefined(read.Status))
                return new(store, catalog, scope, currentPolicy, nowMs, Empty(scope, policy), BodyProgramJournalOpenStatus.PersistenceReadFailed);

            switch (read.Status)
            {
                case BodyProgramJournalReadStatus.Empty:
                    return new(store, catalog, scope, currentPolicy, nowMs, Empty(scope, policy), BodyProgramJournalOpenStatus.Empty);
                case BodyProgramJournalReadStatus.ReadFailed:
                    return new(store, catalog, scope, currentPolicy, nowMs, Empty(scope, policy), BodyProgramJournalOpenStatus.PersistenceReadFailed);
                case BodyProgramJournalReadStatus.Present:
                    if (!BodyProgramJournalPersistence.TryReadSchemaVersion(read.Payload, out int fromSchema, out int discardedPrograms, out long discardedNodes))
                        return new(store, catalog, scope, currentPolicy, nowMs, Empty(scope, policy), BodyProgramJournalOpenStatus.Corrupt);
                    // Only the OLDER direction is set aside. A newer journal is `Corrupt`: this build cannot use it, and that
                    // is not the same fact as "this build may throw it away" - a downgrade must never destroy records it
                    // cannot read.
                    if (fromSchema > BodyProgramJournalPersistence.SchemaVersion)
                        return new(store, catalog, scope, currentPolicy, nowMs, Empty(scope, policy), BodyProgramJournalOpenStatus.Corrupt);
                    if (fromSchema < BodyProgramJournalPersistence.SchemaVersion)
                        return Supersede(store, catalog, scope, policy, currentPolicy, nowMs, fromSchema, discardedPrograms, discardedNodes);
                    if (!BodyProgramJournalPersistence.TryDecodeIgnoringCatalog(read.Payload, scope, out BodyProgramJournalState? decoded) || decoded is null)
                        return new(store, catalog, scope, currentPolicy, nowMs, Empty(scope, policy), BodyProgramJournalOpenStatus.Corrupt);

                    // A JOURNAL WRITTEN UNDER ANOTHER LAUNCH IS UNREADABLE, NOT RECOVERABLE. Measured 2026-11-26 (runs 17-25): `policyIdentity` changes on every launch (it is minted
                    // with the capability publication), so a stored journal always carries the previous launch's identity while its nodes were stamped with that same older one.
                    // Every write was then refused - `invalid_program:node:n01/attempt_policy_stale:f44768b5…/5c5d6e39…` - the authority stayed `PersistenceWriteFailed`, the pump was
                    // forbidden to dispatch, and the companion never moved for sixty runs. Nothing in that journal can be resumed either way, so it is set aside exactly like an
                    // older schema: the bytes are kept as the superseded copy and the journal starts on the current identity.
                    // THE JOURNAL IS SET ASIDE ONLY WHEN IT CANNOT BE WRITTEN. A state that still validates under the current identity keeps its programs (the restart fence
                    // handles whatever was in the air); a state whose nodes were stamped by another launch cannot be persisted at all - measured 2026-11-26, run 25:
                    //
                    // A state whose nodes were stamped by another launch cannot be persisted at all - measured 2026-11-26, runs 25-28: `attempt_policy_stale:1f0f1e89…/…` refused
                    // every write, her client answered `authority_journal_unwritable`, and the morning dispatched nothing. The bytes stay as the superseded copy.
                    if (decoded.PolicyIdentity.IsValid && !decoded.PolicyIdentity.Equals(policy))
                        return Supersede(store, catalog, scope, policy, currentPolicy, nowMs, fromSchema, decoded.Programs.Count, 0);
                    // A JOURNAL THAT NAMES AN ACTION THIS BUILD NO LONGER DECLARES IS HISTORY, NOT DAMAGE. Measured
                    // 2026-12-05: `clear_tree_sapling` retired into `chop_tree` (56efa7f38) while the save's journal still
                    // named it, the catalogue comparison answered "no" BEFORE the policy check above could run, the save
                    // reported `Corrupt`, the Host declined to mount `stardew_plan_work`, and the companion could only
                    // emote for two days (runs 36da8f64 through d8a6f062). Every future retirement - or any tightening of
                    // `MatchesCatalog` - would do the same to every save that ran the previous build, so the comparison
                    // belongs here, after the bytes are known readable and the identity is known current.
                    if (!BodyProgramJournalPersistence.MatchesCatalogProgram(decoded, catalog, scope))
                    {
                        // TWO MISMATCHES, TWO FACTS. An action the catalogue no longer declares is a build that moved
                        // on and the journal is history; a program whose facts contradict the descriptor of an action that
                        // still exists is a file inconsistent with its own world, which stays `Corrupt`.
                        if (!BodyProgramJournalPersistence.NamesAnActionOutsideTheCatalog(decoded, catalog))
                            return new(store, catalog, scope, currentPolicy, nowMs, Empty(scope, policy), BodyProgramJournalOpenStatus.Corrupt);
                        return Supersede(store, catalog, scope, policy, currentPolicy, nowMs, fromSchema, decoded.Programs.Count, 0);
                    }
                    BodyProgramJournalState fenced = RestartFence(decoded, out bool changed);
                    BodyProgramJournalOpenStatus openStatus = changed || fenced.Programs.Any(program => program.State == BodyProgramState.RecoveryRequired)
                        ? BodyProgramJournalOpenStatus.RecoveryRequired
                        : BodyProgramJournalOpenStatus.Opened;
                    var authority = new OpenBodyProgramJournalAuthority(store, catalog, scope, currentPolicy, nowMs, fenced, openStatus);
                    if (changed && !authority.TryPersist(fenced))
                    {
                        // A RECORD THE CURRENT CATALOG CANNOT WRITE MUST NOT BLOCK THE SAVE. Measured 2026-11-26 (runs 17-20): the restart fence produced a program whose
                        // node could not pass `attempt_shape`, so every later write was refused, the authority stayed `PersistenceWriteFailed`, the pump was forbidden to
                        // dispatch anything, and the companion never moved - for sixty runs of `refusal=invalid_program:node:n01/attempt_shape`. Nothing here can resume
                        // that program anyway, so the journal restarts on the current identity with the old bytes kept as the superseded copy.
                        BodyProgramJournalState fresh = Empty(scope, policy);
                        if (authority.TryPersist(fresh)) authority.OpenStatus = BodyProgramJournalOpenStatus.Opened;
                        else authority.OpenStatus = BodyProgramJournalOpenStatus.PersistenceWriteFailed;
                    }
                    // A STORED PROGRAM THE CURRENT CATALOG CANNOT WRITE KEEPS EVERY WRITE REFUSED. Measured 2026-11-26 (runs 17-21): the journal held a fenced program whose
                    // node failed `attempt_shape`, so submit and admission persisted nothing, the authority stayed `PersistenceWriteFailed`, and the pump was forbidden to
                    // dispatch - the companion never moved, 0 executions, for sixty runs. Nothing can resume that program, so it is dropped and the survivors are written.
                    authority.DropUnpersistablePrograms();
                    authority.AbandonAgedUnknownDispatches();
                    return authority;
                default:
                    return new(store, catalog, scope, currentPolicy, nowMs, Empty(scope, policy), BodyProgramJournalOpenStatus.PersistenceReadFailed);
            }
        }
        catch { return new(store, catalog, scope, currentPolicy, nowMs, Empty(scope, policy), BodyProgramJournalOpenStatus.PersistenceReadFailed); }
    }

    /// <summary>
    /// Sets an older journal aside and starts a fresh one, in ONE commit.
    ///
    /// <para>
    /// The empty document goes to the store with the sibling name the old bytes are kept under, so the store's commit is
    /// "the new journal exists and the old bytes exist" - never an instant in which neither does. When that commit fails
    /// nothing has been written and nothing lost: the record on disk is still the older journal, which this build cannot
    /// use, so the authority reports the persistence failure and stays closed. That is a different code from
    /// <see cref="BodyProgramJournalOpenStatus.Corrupt"/> on purpose: one says "there is a journal here I cannot read",
    /// the other says "I could not even replace it".
    /// </para>
    /// <para>
    /// Nothing of the older payload is decoded on this path. The counts are lengths read by
    /// <see cref="BodyProgramJournalPersistence.TryReadSchemaVersion"/>, which is the only reader that ever sees those
    /// bytes.
    /// </para>
    /// </summary>
    private static OpenBodyProgramJournalAuthority Supersede(IBodyProgramJournalStore store, BodyProgramActionCatalog catalog, BridgeScope scope,
        BodyProgramPolicyIdentity policy, Func<BodyProgramPolicyIdentity> currentPolicy, Func<long> nowMs, int fromSchema, int discardedPrograms, long discardedNodes)
    {
        BodyProgramJournalState fresh = Empty(scope, policy);
        try
        {
            if (!store.TryWrite(BodyProgramJournalPersistence.Encode(fresh, catalog, scope), BodyProgramJournalPersistence.SupersededFileName(fromSchema)))
                return new(store, catalog, scope, currentPolicy, nowMs, fresh, BodyProgramJournalOpenStatus.PersistenceReadFailed);
        }
        catch
        {
            return new(store, catalog, scope, currentPolicy, nowMs, fresh, BodyProgramJournalOpenStatus.PersistenceReadFailed);
        }
        return new(store, catalog, scope, currentPolicy, nowMs, BodyProgramJournalPersistence.FreezeState(fresh), BodyProgramJournalOpenStatus.Opened)
        {
            Superseded = new BodyProgramJournalSupersede(fromSchema, discardedPrograms, discardedNodes),
        };
    }

    public BodyProgramVerificationReport Verify(ActionProgramCandidate candidate, IReadOnlySet<string>? restrictiveActionIds = null)
    {
        this.ThrowIfLifecycleUnavailable();
        return BodyProgramVerifier.Verify(candidate, this.catalog, restrictiveActionIds);
    }

    public BodyProgramSubmitResult Submit(ActionProgramCandidate candidate, IReadOnlySet<string>? restrictiveActionIds = null)
    {
        // Re-evaluate a closed authority before refusing. A submit is the one moment we know a caller is alive and
        // waiting, so it is the right place to check whether the state that closed us has since aged out. Without this,
        // `quarantined` was permanent for the session and told the caller nothing it could act on - measured 2026-10-26,
        // 37 consecutive refusals that all read `authority_unavailable` while one expired node dispatch was the cause.
        if (!IsMutable) this.HealAgedRecovery();
        // A program waiting for recovery stops THAT program, not the save.
        //
        // Measured 2026-10-26 on a real run: one `pickup_item` node settled uncertain, and every later submission -
        // including the `advance_day` the companion needed to end its day - came back `quarantined`. The companion
        // could not end its day OR do anything else, so the night never began and the run burned to its timeout.
        //
        // The unknown node stays unreachable and stays un-retried: its program keeps `RecoveryRequired`, keeps its
        // binding, and `StartEligibleNodes` already skips it (`program.State != Active`). What a fresh submission gets
        // is a new Active program that shares nothing with it except the journal file.
        //
        // The narrowness matters: `Corrupt` and the persistence failures are NOT in this set, because there is nowhere
        // to write the new program and accepting it would promise a durability that does not exist.
        if (IsRecoveryScoped) return SubmitWhileRecovering(candidate, restrictiveActionIds);
        if (!IsMutable) return new(BodyProgramSubmitCode.Quarantined, Rejected(RecoveryUnavailableCode(this.OpenStatus), null, "/"), null);
        BodyProgramVerificationReport verification = Verify(candidate, restrictiveActionIds);
        if (!verification.Accepted || verification.CanonicalProgram is null) return new(BodyProgramSubmitCode.Rejected, verification, null);
        BodyProgramPolicyIdentity policy = ObservePolicy();
        if (!policy.IsValid) return new(BodyProgramSubmitCode.Rejected, Rejected("policy_identity_invalid", null, "/"), null);
        bool emptyJournal = this.state.Programs.Count == 0 && this.state.Events.Count == 0;
        if (!emptyJournal && !PolicyMatches(policy, this.state.PolicyIdentity))
        {
            // A CATALOG CHANGE MUST NOT BRICK A SAVE'S JOURNAL FOREVER. Measured 2026-11-26 (run 107): every submission came back
            // `policy_identity_stale`, the companion retried four times and then gave up and only spoke - so she never acted at all, and the
            // run spent its budget watching a farmer who could not move. The stored identity belonged to an earlier catalog and nothing
            // re-baselined it. When no program is in flight there is nothing to protect: adopting the current identity forgets only the
            // identities of finished programs, which is exactly what it is for.
            // ONLY AN ACTIVE PROGRAM IS IN FLIGHT. A `RecoveryRequired` one is quarantined by the restart fence and is never resumed
            // (`SubmitWhileRecovering` exists precisely so it does not block fresh work), so counting it as in-flight meant a save with one
            // old quarantined program could never re-baseline - measured 2026-11-26 (run 108): six submissions, all `policy_identity_stale`.
            bool inFlight = this.state.Programs.Any(program => program.State == BodyProgramState.Active);
            if (inFlight)
                return new(BodyProgramSubmitCode.Rejected, Rejected("policy_identity_stale", null, "/"), null);
            // THE OLD PROGRAMS CANNOT BE WRITTEN UNDER THE NEW CATALOG. Measured 2026-11-26 (run 108, after the re-baseline above shipped): the identity was adopted
            // and the write was then refused - `authority_journal_unwritable failed_precondition=program_shape` - because the persist validates the stored programs
            // against the current catalog, which is the very thing that changed. With nothing in flight, the journal keeps only identities of finished work, so it
            // restarts from the current identity rather than staying unwritable for ever.
            // ADOPTING THE NEW IDENTITY AND KEEPING THE OLD NODES IS THE CONTRADICTION. Measured 2026-11-26 (run 22): the named refusal was `attempt_policy_stale` - the journal
            // had adopted the current identity while its stored nodes were stamped with the previous one, so every write of the whole state was refused
            // (`status=PersistenceWriteFailed`, nothing dispatched, six runs). A journal either keeps its identity and its nodes, or starts a fresh state under the current
            // identity: the stored programs are finished or quarantined, nothing can resume them, and the bytes stay in the superseded copy.
            BodyProgramJournalState fresh = Empty(this.scope, policy);
            if (!TryPersist(fresh))
                return new(BodyProgramSubmitCode.PersistenceFailure, verification, null);
            this.OpenStatus = BodyProgramJournalOpenStatus.Opened;
        }
        BodyProgramJournalProgram? existing = this.state.Programs.SingleOrDefault(program => program.Program.ProgramId == candidate.ProgramId);
        if (existing is not null) return new(BodyProgramCanonical.CandidateEquals(verification.CanonicalProgram, ToCandidate(existing.Program)) ? BodyProgramSubmitCode.Idempotent : BodyProgramSubmitCode.Conflict, verification, SnapshotFor(existing));
        VerifiedBodyProgram verified = BodyProgramVerifier.Accept(verification.CanonicalProgram, this.catalog, this.scope);
        var program = new BodyProgramJournalProgram(verified, BodyProgramState.Active, 0,
            Array.AsReadOnly(verified.Nodes.Select(node => new BodyProgramJournalNode(node.NodeId, BodyProgramNodeState.Pending, 0, 0, null, null)).ToArray()), Array.Empty<RuntimeFact>());
        BodyProgramJournalState next = AppendEvent(this.state with { PolicyIdentity = policy, Programs = Array.AsReadOnly(this.state.Programs.Append(program).ToArray()) }, program.Program.ProgramId, "accepted", null, null);
        if (!TryPersist(next)) return new(BodyProgramSubmitCode.PersistenceFailure, verification, null);
        return new(BodyProgramSubmitCode.Accepted, verification, SnapshotFor(this.state.Programs.Single(p => p.Program.ProgramId == program.Program.ProgramId)));
    }

    /// <summary>
    /// One program by id, or - when the caller names no id - the newest programs in this journal, newest first.
    ///
    /// <para>
    /// THE JOURNAL STAYS THE ONE AUTHORITY on both paths. An absent id is not a second source of truth or a Host-side
    /// copy of this journal: it is the same authority answering the question a caller can still ask after a context fold,
    /// when it no longer holds any `programId` to name. That is the whole reason this overload exists - measured
    /// 2026-11-08, a 48-minute run that answered "15 plan submissions" against 143 real ones because nothing it could
    /// still reach named a program.
    /// </para>
    /// <para>
    /// The page is bounded by <see cref="BodyProgramValidation.MaximumRecentPrograms" /> and travels with the journal's
    /// own total (<see cref="BodyProgramStatusResult.ProgramCount" />), so a bounded read cannot be mistaken for a short
    /// history.
    /// </para>
    /// </summary>
    public BodyProgramStatusResult Status(string? programId)
    {
        this.ThrowIfLifecycleUnavailable();
        if (programId is null)
            return new(BodyProgramQueryCode.Found, null,
                Array.AsReadOnly(this.state.Programs.Reverse().Take(BodyProgramValidation.MaximumRecentPrograms).Select(SnapshotFor).ToArray()),
                this.state.Programs.Count);
        if (!BodyProgramValidation.IsIdentifier(programId)) return new(BodyProgramQueryCode.InvalidInput, null);
        BodyProgramJournalProgram? program = this.state.Programs.SingleOrDefault(item => item.Program.ProgramId == programId);
        return program is null ? new(BodyProgramQueryCode.NotFound, null) : new(BodyProgramQueryCode.Found, SnapshotFor(program), null, this.state.Programs.Count);
    }

    public BodyProgramEventsResult Events(string programId, long cursor, int pageSize)
    {
        this.ThrowIfLifecycleUnavailable();
        if (!BodyProgramValidation.IsIdentifier(programId) || cursor < 0 || pageSize is < 1 or > 32) return new(programId, BodyProgramQueryCode.InvalidInput, Array.Empty<BodyProgramJournalEvent>(), cursor, this.state.EventHighWater);
        if (!this.state.Programs.Any(program => program.Program.ProgramId == programId)) return new(programId, BodyProgramQueryCode.NotFound, Array.Empty<BodyProgramJournalEvent>(), cursor, this.state.EventHighWater);
        BodyProgramJournalEvent[] events = this.state.Events.Where(@event => @event.ProgramId == programId && @event.Cursor > cursor).Take(pageSize).ToArray();
        return new(programId, BodyProgramQueryCode.Found, Array.AsReadOnly(events), events.LastOrDefault()?.Cursor ?? cursor, this.state.EventHighWater);
    }

    /// <summary>
    /// Which programme node owns this execution, as the durable journal binds it.
    ///
    /// <para>
    /// The binding is written at the admission boundary and kept on the node through its whole life
    /// (<see cref="TryConsumeHostGrant"/> mints it, <see cref="TryComplete"/> carries it over), so a receipt that arrives
    /// after the node settled - the LAST node's receipt, which is the one `round62` measured - still finds its own plan
    /// here. That is the fact the Host's turn decision was missing.
    /// </para>
    /// <para>
    /// ABSENCE OF EVIDENCE IS NOT EVIDENCE OF NONE. A journal this build could not read, or one that set an older
    /// document aside, cannot say that NO node owns an execution - its miss means "nothing is known", which is a
    /// different statement from <see cref="BodyProgramExecutionOrigin.Standalone"/> and the only one a reader may act on.
    /// So those two conditions answer <see cref="BodyProgramExecutionOrigin.Unattributed"/> and the caller names the
    /// defect instead of guessing.
    /// </para>
    /// </summary>
    public BodyProgramExecutionOrigin AttributeExecution(string? executionId)
    {
        bool canSayNothingIsKnown = this.Superseded is null
            && this.OpenStatus is not (BodyProgramJournalOpenStatus.Corrupt or BodyProgramJournalOpenStatus.PersistenceReadFailed);
        if (!canSayNothingIsKnown || string.IsNullOrEmpty(executionId)) return BodyProgramExecutionOrigin.Unattributed;
        foreach (BodyProgramJournalProgram program in this.state.Programs)
            foreach (BodyProgramJournalNode node in program.Nodes)
                if (node.ExecutionBinding is { } binding && string.Equals(binding.ExecutionId, executionId, StringComparison.Ordinal))
                    return BodyProgramExecutionOrigin.OfNode(program.Program.ProgramId, node.NodeId);
        return BodyProgramExecutionOrigin.Standalone;
    }

    /// <summary>Stable audit reason for a stop that reached a programme whose dispatch is unknown.</summary>
    /// <remarks>
    /// A stop of a programme in <see cref="BodyProgramState.RecoveryRequired"/> cannot settle its unknown node as
    /// <c>Cancelled</c>: that is a claim about the world nobody can make. It is the abandon the recovery contract
    /// already declares (<see cref="TryAbandonProgram"/>) - `Abandoned` nodes with their binding retained, no receipt,
    /// no success - taken under the caller's own request instead of ten minutes later.
    /// </remarks>
    internal const string RecoveryStoppedReasonCode = "program_stopped_with_unknown_dispatch";

    public BodyProgramControllerResult<BodyProgramStatusSnapshot> TryStop(string programId, long stopEpoch)
    {
        if (!MayOperateOnPrograms) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.RecoveryRequired);
        if (!PolicyMatches(ObservePolicy(), this.state.PolicyIdentity)) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.PolicyIdentityStale);
        // Looked up WITHOUT `TryProgram`: that helper answers "is this program Active", and a programme whose dispatch is
        // unknown is not - which is exactly the state a player's stop has to be able to end. Measured 2026-11-22
        // (`round93`): a `navigate_to_destination` re-entry left `open_status=RecoveryRequired` for 627-829 s with the
        // stop answering `NotFound`, so the only exit left was the journal-open stale sweep
        // (`journal_open_stale_dispatch`, one further lifecycle watchdog later).
        BodyProgramJournalProgram? program = this.state.Programs.SingleOrDefault(item => item.Program.ProgramId == programId);
        if (program is null || program.State is not (BodyProgramState.Active or BodyProgramState.RecoveryRequired))
            return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.NotFound);
        if (stopEpoch <= program.StopEpoch) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.InvalidInput);
        if (program.State == BodyProgramState.RecoveryRequired)
            return this.TryAbandonProgram(programId, RecoveryStoppedReasonCode);
        BodyProgramJournalProgram stopped = program with { State = BodyProgramState.Cancelled, StopEpoch = stopEpoch,
            Nodes = Array.AsReadOnly(program.Nodes.Select(node => BodyProgramGraphRules.IsTerminal(node.State) ? node : node with
            {
                State = BodyProgramNodeState.Cancelled,
                GrantId = null,
                // Mid-run cancellation settles the durable ownership transition
                // exactly like TryComplete: any acquired claim is released.
                ClaimOwnership = node.ClaimOwnership is null ? null : BodyProgramValidation.FreezeMap(node.ClaimOwnership.ToDictionary(pair => pair.Key, _ => BodyProgramClaimOwnershipState.Released, StringComparer.Ordinal)),
            }).ToArray()) };
        if (!TryPersist(AppendEvent(ReplaceProgram(this.state, stopped), program.Program.ProgramId, "stopped", null, null))) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.PersistenceWriteFailed);
        return BodyProgramControllerResult.Success(SnapshotFor(this.state.Programs.Single(item => item.Program.ProgramId == programId)));
    }

    public BodyProgramControllerResult<BodyProgramStatusSnapshot> TryReprioritize(string programId, BodyProgramPriority priority)
    {
        if (!MayOperateOnPrograms) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.RecoveryRequired);
        if (!PolicyMatches(ObservePolicy(), this.state.PolicyIdentity)) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.PolicyIdentityStale);
        if (!Enum.IsDefined(priority)) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.InvalidInput);
        BodyProgramJournalProgram? program = this.state.Programs.SingleOrDefault(item => item.Program.ProgramId == programId);
        if (program is null) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.NotFound);
        if (program.State != BodyProgramState.Active) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.ProgramNotActive);
        if (program.Program.Priority == priority) return BodyProgramControllerResult.Success(SnapshotFor(program));
        BodyProgramJournalProgram updated = program with { Program = program.Program with { Priority = priority } };
        if (!TryPersist(AppendEvent(ReplaceProgram(this.state, updated), program.Program.ProgramId, "reprioritized", null, null)))
            return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.PersistenceWriteFailed);
        return BodyProgramControllerResult.Success(SnapshotFor(this.state.Programs.Single(item => item.Program.ProgramId == programId)));
    }

    public BodyProgramControllerResult<NodeAdmissionChallenge> TryCreateAdmissionChallenge(string programId)
    {
        BodyProgramControllerResult<BodyProgramStartCandidate> selected = this.SelectStartCandidate(programId);
        if (!selected.IsSuccess) return BodyProgramControllerResult.Failure<NodeAdmissionChallenge>(selected.Code, selected.Detail);
        BodyProgramStartCandidate start = selected.Value!;
        BodyProgramJournalProgram program = start.Program;
        BodyProgramJournalNode node = start.Node;
        VerifiedBodyProgramNode descriptor = start.Descriptor;
        BodyProgramPolicyIdentity policy = start.Policy;
        // The watchdog budget is descriptor-owned; the Mod derives a fresh
        // absolute deadline at admission time. Agent-authored candidates never
        // carry a clock field, so nothing here trusts a model-supplied value.
        long derivedDeadlineMs = DeriveWatchdogDeadlineMs(descriptor);
        if (derivedDeadlineMs <= this.nowMs()) return BodyProgramControllerResult.Failure<NodeAdmissionChallenge>(BodyProgramControllerResultCode.DeadlineExpired);
        // A successor declares typed fact bindings; the challenge is only minted
        // after the exact producing attempt's RuntimeFacts are proven from the
        // durable journal and the bound canonical arguments are materialized from
        // them. A declared binding that cannot be resolved fails closed here.
        IReadOnlyDictionary<string, BodyProgramCanonicalValue>? materialized = MaterializedArguments(program, descriptor);
        if (materialized is null)
            return BodyProgramControllerResult.Failure<NodeAdmissionChallenge>(BodyProgramControllerResultCode.NodeNotEligible,
                BodyProgramRefusal.Envelope("binding_unresolved", node.NodeId, descriptor.ActionId, "binding", "materialized", "unresolved",
                    "an argument bound to an earlier node's fact could not be materialized from the journal: re-observe and resubmit"));
        int nodeAttempt = node.NodeAttempt + 1;
        int admissionAttempt = node.AdmissionAttempt + 1;
        BodyProgramJournalNode changed = node with
        {
            State = BodyProgramNodeState.AwaitingHostAdmission,
            NodeAttempt = nodeAttempt,
            AdmissionAttempt = admissionAttempt,
            GrantId = null,
            ExecutionBinding = null,
            CanonicalBoundArguments = BodyProgramValidation.FreezeMap(materialized),
            // THE JOURNAL'S IDENTITY IS THE ONE IT MAY PERSIST. Measured 2026-11-26 (runs 17-19): the challenge stamped the freshly observed policy while the journal still
            // carried an older one, so the write failed validation (`invalid_program:node:n01/attempt_shape` -> `status=PersistenceWriteFailed`) and the pump could never
            // dispatch - the companion never moved. One fact, one spelling: the identity the journal stores is the identity its nodes carry.
            AttemptPolicyIdentity = this.state.PolicyIdentity.IsValid ? this.state.PolicyIdentity : policy,
            ClaimOwnership = BodyProgramValidation.FreezeMap(descriptor.DerivedResourceClaims.Keys.ToDictionary(key => key, _ => BodyProgramClaimOwnershipState.NotAcquired, StringComparer.Ordinal)),
            DerivedDeadlineMs = derivedDeadlineMs,
            ReceiptId = null,
            Evidence = null,
            PostconditionVerification = null,
            RecoveryDiagnostic = null,
        };
        if (!TryPersist(AppendEvent(ReplaceProgram(this.state, ReplaceNode(program, changed)), program.Program.ProgramId, "admission_challenge", changed.NodeId, changed.NodeAttempt))) return BodyProgramControllerResult.Failure<NodeAdmissionChallenge>(BodyProgramControllerResultCode.PersistenceWriteFailed);
        return BodyProgramControllerResult.Success(Challenge(program, changed, descriptor, changed.AttemptPolicyIdentity!, changed.CanonicalBoundArguments!));
    }

    /// <summary>
    /// The action of the node this program would start next, or the refusal a mint would answer - without minting.
    ///
    /// <para>
    /// WHY THIS IS APART FROM THE MINT. A caller that has to ask the WORLD before a node starts ("may this action run
    /// while the actor is held?") needs the ACTION, and the action lives only in the catalog descriptor: the journal
    /// node is deliberately action-free, so the descriptor set the program was verified into is the only place a node's
    /// action is readable. Minting first and asking afterwards is too late - the durable admission is what makes a node
    /// start, so a world that then says no leaves it `AwaitingHostAdmission` with a running watchdog instead of a node
    /// that simply has not started.
    /// </para>
    /// <para>
    /// The selection is SHARED with <see cref="TryCreateAdmissionChallenge"/> (<see cref="SelectStartCandidate"/>), so
    /// this answer and the node admitted a moment later cannot disagree about which node is next.
    /// </para>
    /// </summary>
    public BodyProgramControllerResult<BodyProgramNextNode> TryNextNode(string programId)
    {
        BodyProgramControllerResult<BodyProgramStartCandidate> selected = this.SelectStartCandidate(programId);
        return selected.IsSuccess
            ? BodyProgramControllerResult.Success(new BodyProgramNextNode(selected.Value!.Node.NodeId, selected.Value!.Descriptor.ActionId))
            : BodyProgramControllerResult.Failure<BodyProgramNextNode>(selected.Code, selected.Detail);
    }

    /// <summary>
    /// Every guard that has to hold before ONE node of this program may be admitted, and the node itself.
    ///
    /// <para>
    /// It is one method because it has two readers - the mint, and the pump's "which action would start next?" - and a
    /// second spelling of the guard chain would let the two disagree about the node they are talking about.
    /// </para>
    /// </summary>
    private BodyProgramControllerResult<BodyProgramStartCandidate> SelectStartCandidate(string programId)
    {
        // A program waiting for recovery must not hold back a DIFFERENT program's nodes.
        //
        // `IsMutable` is about the JOURNAL; this is about one PROGRAM. Measured 2026-10-27: a submitted plan
        // came back `Accepted` (`SubmitWhileRecovering` admits it) and then every one of its five nodes stayed
        // `Pending` because this line answered RecoveryRequired - the companion stood in the farmhouse with an
        // active program it could not start, while the model re-observed and waited. The submit fix alone was
        // half a fix.
        //
        // The narrowness still holds: only the RECOVERY status is waived, and only for a program that is not
        // itself in recovery. A corrupt or unwritable journal still refuses here.
        if (!IsMutable && !IsRecoveryScoped) return BodyProgramControllerResult.Failure<BodyProgramStartCandidate>(BodyProgramControllerResultCode.RecoveryRequired);
        // Three answers, and they must not be collapsed:
        //   - no such program                     -> NotFound
        //   - this program is ITSELF in recovery  -> RecoveryRequired (its unknown node must not run)
        //   - this program is Active              -> proceed, whatever a NEIGHBOUR is doing
        //
        // `TryProgram` folds the last two into one `false`, which read as NotFound for a program the caller
        // can plainly see. A recovery program is not missing; it is waiting.
        BodyProgramJournalProgram? program = this.state.Programs.SingleOrDefault(item => item.Program.ProgramId == programId);
        if (program is null) return BodyProgramControllerResult.Failure<BodyProgramStartCandidate>(BodyProgramControllerResultCode.NotFound);
        // A failed, cancelled or succeeded program is not MISSING and not RECOVERING - it is finished. It gets
        // `ProgramNotActive`, which is the code that exists for exactly this answer; folding it into NotFound made a
        // caller re-submit a program that had already run, and folding it into RecoveryRequired made a caller
        // believe an unknown dispatch was outstanding when none was.
        if (program.State != BodyProgramState.Active)
            return BodyProgramControllerResult.Failure<BodyProgramStartCandidate>(program.State == BodyProgramState.RecoveryRequired
                ? BodyProgramControllerResultCode.RecoveryRequired
                : BodyProgramControllerResultCode.ProgramNotActive);
        BodyProgramPolicyIdentity policy = ObservePolicy();
        if (!PolicyMatches(policy, this.state.PolicyIdentity)) return BodyProgramControllerResult.Failure<BodyProgramStartCandidate>(BodyProgramControllerResultCode.PolicyIdentityStale);
        // ONE NODE IN FLIGHT, decided here rather than by the pump's loop.
        //
        // `StartEligibleNodes` calls this in a `while` until it refuses, so a program with two genuinely independent nodes
        // (no edge between them, no shared claim) minted a challenge for each in one tick. The two edges this program now
        // has are about ORDERING; the serialization of one embodied actor's native mutations is a separate invariant, and a
        // guard that lives in the caller is a guard a second caller does not have.
        BodyProgramJournalNode? inFlight = program.Nodes.FirstOrDefault(node =>
            node.State is BodyProgramNodeState.AwaitingHostAdmission or BodyProgramNodeState.HostAdmitted or BodyProgramNodeState.Running);
        if (inFlight is not null)
            return BodyProgramControllerResult.Failure<BodyProgramStartCandidate>(BodyProgramControllerResultCode.NodeNotEligible,
                BodyProgramRefusal.Envelope("node_in_flight", inFlight.NodeId,
                    program.Program.Nodes.Single(item => item.NodeId == inFlight.NodeId).ActionId, "state", "idle", "in_flight",
                    "wait for that node to settle before another may start"));
        IReadOnlyList<BodyProgramGraphNode> graph = BodyProgramGraphRules.FromJournalNodes(program);
        IReadOnlyDictionary<string, BodyProgramNodeState> states = BodyProgramGraphRules.StatesOf(program);
        BodyProgramJournalNode? node = program.Nodes.OrderBy(item => item.NodeId, StringComparer.Ordinal).FirstOrDefault(item => item.State == BodyProgramNodeState.Pending && BodyProgramGraphRules.EligibleToStart(graph, states, item.NodeId));
        if (node is null) return BodyProgramControllerResult.Failure<BodyProgramStartCandidate>(BodyProgramControllerResultCode.NodeNotEligible, NoStartableNodeClause(program, states));
        return BodyProgramControllerResult.Success(new BodyProgramStartCandidate(program, node, program.Program.Nodes.Single(item => item.NodeId == node.NodeId), policy));
    }

    /// <summary>
    /// Why no node of this program may start now, in the envelope's shape, from what the journal holds.
    ///
    /// <para>
    /// THE DECISION IS NOT RE-DERIVED HERE. `EligibleToStart` has already refused every pending node; this reads the FIRST
    /// pending node and the dependencies of it that have not settled, which is the evidence a reader needs and not a second
    /// opinion about eligibility. When no pending node is left the clause says so instead of leaving a reader to guess
    /// whether the program is finished or stuck.
    /// </para>
    /// </summary>
    private static string NoStartableNodeClause(BodyProgramJournalProgram program, IReadOnlyDictionary<string, BodyProgramNodeState> states)
    {
        BodyProgramJournalNode? blocked = program.Nodes.OrderBy(item => item.NodeId, StringComparer.Ordinal)
            .FirstOrDefault(item => item.State == BodyProgramNodeState.Pending);
        if (blocked is null)
            return BodyProgramRefusal.Envelope("no_pending_node", null, null, "state", "pending_node", "none",
                "every node of this program is already terminal");
        VerifiedBodyProgramNode descriptor = program.Program.Nodes.Single(item => item.NodeId == blocked.NodeId);
        string[] unsettled = descriptor.DependsOn
            .Where(dependency => !states.TryGetValue(dependency, out BodyProgramNodeState state) || !BodyProgramGraphRules.IsTerminal(state))
            .ToArray();
        return unsettled.Length > 0
            ? BodyProgramRefusal.Envelope("dependency_unsettled", blocked.NodeId, descriptor.ActionId, "dependency", "settled",
                string.Join(",", unsettled), "wait for the node(s) this one depends on to settle")
            : BodyProgramRefusal.Envelope("no_startable_node", blocked.NodeId, descriptor.ActionId, "state", "eligible", "pending",
                "the graph offers no startable node now; observe the world and resubmit if the work is still needed");
    }

    /// <summary>One program's next node, with the descriptor whose action id the world is asked about.</summary>
    private sealed record BodyProgramStartCandidate(BodyProgramJournalProgram Program, BodyProgramJournalNode Node, VerifiedBodyProgramNode Descriptor, BodyProgramPolicyIdentity Policy);

    /// <summary>
    /// Derives the action's ordinary dispatch budget from its descriptor-owned
    /// static watchdog. This is hang protection, not an ETA prediction: the
    /// value is a fixed action budget, never computed from route distance,
    /// shoes, buffs, or frame-level physics.
    /// </summary>
    private long DeriveWatchdogDeadlineMs(VerifiedBodyProgramNode descriptor)
    {
        long watchdogMs = this.catalog.TryGetAction(descriptor.ActionId, out BodyProgramActionDescriptor? action) && action is not null
            ? BodyProgramValidation.IsValidWatchdogMs(action.WatchdogMs) ? action.WatchdogMs : BodyProgramValidation.DefaultWatchdogMs
            : BodyProgramValidation.DefaultWatchdogMs;
        return checked(this.nowMs() + watchdogMs);
    }

    /// <summary>
    /// Consumes one exact Host veto for the currently awaiting node. The veto is
    /// a Mod-owned durable terminal fact; Host cannot select nodes, alter the
    /// graph, or supply a replacement state. A successful first transition
    /// atomically records the rejection and skips every still-pending dependent.
    /// </summary>
    /// <param name="refusalDetail">
    /// What the rejection is a statement ABOUT, when the code alone cannot say it - the hold a node waited on for its
    /// whole watchdog, for instance. The code is a closed vocabulary and a detail is the sentence beside it, the same
    /// division a failed node's `FailureCode` and `RefusalDetail` already make. Written through
    /// <see cref="BodyProgramValidation.BoundRefusalDetail"/>: a hold's evidence has no budget of its own, and a rejection
    /// must not stop being a rejection because its sentence was long.
    /// </param>
    public BodyProgramControllerResult<NodeAdmissionChallenge> TryRejectAdmission(NodeAdmissionChallenge challenge, string code, string? refusalDetail = null)
    {
        // A REJECTION MUST BE WRITABLE WHEREVER AN ADMISSION COULD BE MINTED, and that is a wider question than "may a new
        // program be submitted". `IsMutable` is the SUBMIT gate: it is false for a journal whose neighbour already holds
        // an unknown dispatch, while that same journal still mints challenges (`SelectStartCandidate` waives recovery for a
        // program that is not itself in recovery) and still consumes grants. Every other execution-boundary seam
        // - consume, begin-dispatch, complete, settle-recovery-required - asks `MayOperateOnPrograms`; this one asked the
        // narrower question, so in exactly that journal shape an admitted node could not be rejected at all.
        //
        // Measured 2026-11-18 (`round76`): `n01` of `plan_346` was admitted, collided with Lewis's cutscene, and its
        // deadline settlement was answered `InvalidInput` here and discarded. The node stayed `AwaitingHostAdmission` for
        // three in-game hours, holding the one embodied actor, and every later program was refused
        // `held_by=body_program:plan_346_…` until the companion passed out at 02:00.
        if (!MayOperateOnPrograms || challenge is null || !BodyProgramValidation.IsValidRejectionCode(code))
            return BodyProgramControllerResult.Failure<NodeAdmissionChallenge>(BodyProgramControllerResultCode.InvalidInput);
        BodyProgramJournalProgram? program = this.state.Programs.SingleOrDefault(item => item.Program.ProgramId == challenge.ProgramId);
        if (program is null) return BodyProgramControllerResult.Failure<NodeAdmissionChallenge>(BodyProgramControllerResultCode.NotFound);
        BodyProgramJournalNode? node = program.Nodes.SingleOrDefault(item => item.NodeId == challenge.NodeId);
        VerifiedBodyProgramNode? descriptor = program.Program.Nodes.SingleOrDefault(item => item.NodeId == challenge.NodeId);
        if (node is null || descriptor is null) return BodyProgramControllerResult.Failure<NodeAdmissionChallenge>(BodyProgramControllerResultCode.NodeNotEligible);

        if (node.State == BodyProgramNodeState.Rejected)
        {
            if (node.RejectionCode == code && ExactAdmissionChallenge(challenge, program, node, descriptor, requireAwaiting: false))
                return BodyProgramControllerResult.Success(challenge);
            return BodyProgramControllerResult.Failure<NodeAdmissionChallenge>(BodyProgramControllerResultCode.InvalidInput);
        }

        if (node.State != BodyProgramNodeState.AwaitingHostAdmission || !ExactAdmissionChallenge(challenge, program, node, descriptor, requireAwaiting: true))
            return BodyProgramControllerResult.Failure<NodeAdmissionChallenge>(BodyProgramControllerResultCode.InvalidInput);

        BodyProgramJournalNode rejected = node with
        {
            State = BodyProgramNodeState.Rejected,
            GrantId = null,
            ExecutionBinding = null,
            ReceiptId = null,
            Evidence = null,
            PostconditionVerification = null,
            RecoveryDiagnostic = null,
            RejectionCode = code,
            FailureCode = null,
            RefusalDetail = BodyProgramValidation.BoundRefusalDetail(refusalDetail),
        };
        HashSet<string> descendants = new(StringComparer.Ordinal);
        bool changed;
        do
        {
            changed = false;
            foreach (VerifiedBodyProgramNode candidate in program.Program.Nodes)
                if (!descendants.Contains(candidate.NodeId) && candidate.DependsOn.Any(dependency => dependency == node.NodeId || descendants.Contains(dependency)))
                    changed |= descendants.Add(candidate.NodeId);
        } while (changed);

        BodyProgramJournalNode[] skipped = program.Nodes
            .Where(item => item.State == BodyProgramNodeState.Pending && descendants.Contains(item.NodeId))
            .OrderBy(item => item.NodeId, StringComparer.Ordinal)
            .Select(item => item with
            {
                State = BodyProgramNodeState.SkippedDependency,
                NodeAttempt = 0,
                AdmissionAttempt = 0,
                GrantId = null,
                ExecutionBinding = null,
                CanonicalBoundArguments = null,
                AttemptPolicyIdentity = null,
                ClaimOwnership = null,
                ReceiptId = null,
                Evidence = null,
                PostconditionVerification = null,
                RecoveryDiagnostic = null,
                RejectionCode = null,
                FailureCode = null,
                RefusalDetail = null,
            }).ToArray();
        BodyProgramJournalProgram updated = ReplaceNode(program, rejected);
        foreach (BodyProgramJournalNode skippedNode in skipped) updated = ReplaceNode(updated, skippedNode);
        updated = updated with { State = RecomputeProgramState(updated) };
        BodyProgramJournalState next = ReplaceProgram(this.state, updated);
        next = AppendEvent(next, program.Program.ProgramId, "admission_rejected", rejected.NodeId, rejected.NodeAttempt);
        foreach (BodyProgramJournalNode skippedNode in skipped)
            next = AppendEvent(next, program.Program.ProgramId, "node_skipped", skippedNode.NodeId, 0);
        if (!TryPersist(next)) return BodyProgramControllerResult.Failure<NodeAdmissionChallenge>(BodyProgramControllerResultCode.PersistenceWriteFailed);
        return BodyProgramControllerResult.Success(challenge);
    }

     public BodyProgramControllerResult<HostAdmissionGrant> TryConsumeHostGrant(HostAdmissionGrant grant)
     {
        if (!MayOperateOnPrograms) return BodyProgramControllerResult.Failure<HostAdmissionGrant>(BodyProgramControllerResultCode.RecoveryRequired);
        // A grant names the program it was minted for, so the program OWN state is checked before the grant own
        // shape: after a restart fence the program is RecoveryRequired, and answering ExecutionBindingMismatch there
        // would blame the grant for a state the journal imposed on the program.
        if (grant is not null && this.state.Programs.SingleOrDefault(p => p.Program.ProgramId == grant.ProgramId) is { State: not BodyProgramState.Active })
            return BodyProgramControllerResult.Failure<HostAdmissionGrant>(BodyProgramControllerResultCode.RecoveryRequired);
        if (grant?.ExecutionBinding is not null) return BodyProgramControllerResult.Failure<HostAdmissionGrant>(BodyProgramControllerResultCode.ExecutionBindingMismatch);
        if (!TryGrant(grant, BodyProgramNodeState.AwaitingHostAdmission, out BodyProgramJournalProgram? program, out BodyProgramJournalNode? node, out VerifiedBodyProgramNode? descriptor, out BodyProgramControllerResultCode failure)) return BodyProgramControllerResult.Failure<HostAdmissionGrant>(failure);
        NodeExecutionBinding execution = new(program!.Program.ProgramId, node!.NodeId, node.NodeAttempt, Guid.NewGuid().ToString("N"), Guid.NewGuid().ToString("N"), Guid.NewGuid().ToString("N"));
        HostAdmissionGrant boundGrant = grant! with { ExecutionBinding = execution };
        // Fresh-acquire each descriptor-derived claim at the exact admission
        // boundary: the grant is Host-approved and DescriptorMatchesLive already
        // revalidated live scope/catalog/args/claims on the game thread. The
        // durable HostAdmitted ownership transition is the Mod-owned
        // acquire point (ADR-006 "fresh-acquire concrete claims").
        IReadOnlyDictionary<string, BodyProgramClaimOwnershipState> acquired = BodyProgramValidation.FreezeMap(
            descriptor!.DerivedResourceClaims.Keys.ToDictionary(key => key, _ => BodyProgramClaimOwnershipState.Acquired, StringComparer.Ordinal));
        if (!TryPersist(AppendEvent(ReplaceProgram(this.state, ReplaceNode(program, node with { State = BodyProgramNodeState.HostAdmitted, GrantId = grant.GrantId, ExecutionBinding = execution, ClaimOwnership = acquired })), program.Program.ProgramId, "host_admitted", node.NodeId, node.NodeAttempt))) return BodyProgramControllerResult.Failure<HostAdmissionGrant>(BodyProgramControllerResultCode.PersistenceWriteFailed);
        return BodyProgramControllerResult.Success(boundGrant);
    }

    public BodyProgramControllerResult<NodeExecutionBinding> TryBeginNativeDispatch(HostAdmissionGrant grant, NodeExecutionBinding execution)
    {
        if (!MayOperateOnPrograms) return BodyProgramControllerResult.Failure<NodeExecutionBinding>(BodyProgramControllerResultCode.RecoveryRequired);
        // Same reason as TryConsumeHostGrant: the program own state is the first fact, so a restart-fenced
        // program is reported as RecoveryRequired rather than having its grant blamed.
        if (grant is not null && this.state.Programs.SingleOrDefault(p => p.Program.ProgramId == grant.ProgramId) is { State: not BodyProgramState.Active })
            return BodyProgramControllerResult.Failure<NodeExecutionBinding>(BodyProgramControllerResultCode.RecoveryRequired);
        if (grant is null) return BodyProgramControllerResult.Failure<NodeExecutionBinding>(BodyProgramControllerResultCode.GrantMismatch);
        if (!TryGrant(grant, BodyProgramNodeState.HostAdmitted, out BodyProgramJournalProgram? program, out BodyProgramJournalNode? node, out _, out BodyProgramControllerResultCode failure)
            || node!.GrantId != grant.GrantId) return BodyProgramControllerResult.Failure<NodeExecutionBinding>(failure == BodyProgramControllerResultCode.Succeeded ? BodyProgramControllerResultCode.GrantMismatch : failure);
        if (!MatchesNode(execution, program!, node!) || grant.ExecutionBinding is null || !Equals(node.ExecutionBinding, grant.ExecutionBinding) || !Equals(execution, grant.ExecutionBinding)) return BodyProgramControllerResult.Failure<NodeExecutionBinding>(BodyProgramControllerResultCode.ExecutionBindingMismatch);
        BodyProgramJournalNode running = node with { State = BodyProgramNodeState.Running };
        if (!TryPersist(AppendEvent(ReplaceProgram(this.state, ReplaceNode(program!, running)), program!.Program.ProgramId, "native_dispatch", node.NodeId, node.NodeAttempt))) return BodyProgramControllerResult.Failure<NodeExecutionBinding>(BodyProgramControllerResultCode.PersistenceWriteFailed);
        return BodyProgramControllerResult.Success(execution);
    }

    public BodyProgramControllerResult<BodyProgramTerminalResult> TryComplete(HostAdmissionGrant grant, BodyProgramTerminalResult result)
    {
        if (!MayOperateOnPrograms) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.RecoveryRequired);
        if (result is null || !Enum.IsDefined<BodyProgramNodeOutcome>(result.Outcome)) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.InvalidInput);
        if (!TryGrant(grant, BodyProgramNodeState.Running, out BodyProgramJournalProgram? program, out BodyProgramJournalNode? node, out VerifiedBodyProgramNode? descriptor, out BodyProgramControllerResultCode failure)
            || node!.GrantId != grant.GrantId) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(failure == BodyProgramControllerResultCode.Succeeded ? BodyProgramControllerResultCode.GrantMismatch : failure);
        if (grant.ExecutionBinding is null || !Equals(node.ExecutionBinding, grant.ExecutionBinding) || !Equals(result.Execution, grant.ExecutionBinding)) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.ExecutionBindingMismatch);
        if (result.Outcome == BodyProgramNodeOutcome.Succeeded)
        {
            if (!BodyProgramValidation.IsOpaqueTerminalProof(result.ReceiptId) || !BodyProgramValidation.IsOpaqueTerminalProof(result.Evidence) || !BodyProgramValidation.IsOpaqueTerminalProof(result.PostconditionVerification)) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.TerminalProofMissing);
            // A success may not also name a failure reason: the two are different statements about the same tuple, and
            // accepting both would let a reader pick whichever one it preferred.
            if (result.FailureCode is not null) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.InvalidInput);
            // ...nor a refusal DETAIL, which is the same statement one level down: `Evidence` is the proof a `Succeeded`
            // node already carries, and a reason detail on that node would be a second, unverifiable account of it.
            if (result.RefusalDetail is not null) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.InvalidInput);
            if (!ValidFactSet(descriptor!, grant, result.Facts)) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.FactProvenanceMismatch);
        }
        // A PARTIAL SETTLEMENT CARRIES BOTH, and that is what makes it a verdict rather than a polite success. It did some
        // of what it was asked, so the three proof projections are required exactly as a success requires them; it did
        // not do the rest, so the three reason fields a failure may carry are legal here too. A terminal with no proof at
        // all is not partial - nothing happened - and belongs in `Failed`.
        else if (result.Outcome == BodyProgramNodeOutcome.PartiallySucceeded)
        {
            if (!BodyProgramValidation.IsOpaqueTerminalProof(result.ReceiptId) || !BodyProgramValidation.IsOpaqueTerminalProof(result.Evidence) || !BodyProgramValidation.IsOpaqueTerminalProof(result.PostconditionVerification)) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.TerminalProofMissing);
            // No output fact. A fact is the statement that THIS NODE produced it, and the one producer of a partial
            // settlement - the `for_each` pass - declares none; accepting one here would license a fact nothing proved.
            if (result.Facts is null || result.Facts.Count != 0) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.InvalidInput);
            if ((result.FailureCode is not null && !BodyProgramValidation.IsReasonCode(result.FailureCode))
                || (result.Hint is not null && !BodyProgramValidation.IsValidNodeHint(result.Hint))
                || (result.RefusalDetail is not null && !BodyProgramValidation.IsValidRefusalDetail(result.RefusalDetail))) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.InvalidInput);
        }
        // A non-success terminal may carry WHY, and nothing that would read as proof of an effect: no facts, no receipt,
        // no evidence, no postcondition. The reason is a reason code (ADR-006 `:163`: "the code is not free-form text"),
        // the hint says where to go instead, and the refusal detail says why in the refusing layer's own words - all three
        // are statements about the absence of an effect, and the first two are already legal only on `Failed`/`Cancelled`.
        // The detail is the same statement one level down: `receipt.Evidence` is where it lives on the receipt, and it must
        // arrive here as `BodyProgramTerminalResult.RefusalDetail` or not at all.
        else if (result.Facts is null || result.Facts.Count != 0 || result.ReceiptId is not null || result.Evidence is not null || result.PostconditionVerification is not null
            || (result.FailureCode is not null && (result.Outcome is not (BodyProgramNodeOutcome.Failed or BodyProgramNodeOutcome.Cancelled) || !BodyProgramValidation.IsReasonCode(result.FailureCode)))
            // A hint is legal on the same two states as a reason code, and for the same reason: it names where to go
            // next, not what happened. A hint on a Succeeded node would be a claim about a world state nobody checked.
            || (result.Hint is not null && (result.Outcome is not (BodyProgramNodeOutcome.Failed or BodyProgramNodeOutcome.Cancelled) || !BodyProgramValidation.IsValidNodeHint(result.Hint)))
            // The refusal detail is legal on exactly the states the hint is, and bounded separately: 512 characters is a
            // reason, not a payload, and a control character would let it forge a line of its own.
            || (result.RefusalDetail is not null && (result.Outcome is not (BodyProgramNodeOutcome.Failed or BodyProgramNodeOutcome.Cancelled) || !BodyProgramValidation.IsValidRefusalDetail(result.RefusalDetail)))) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.InvalidInput);
        // The two statements are decided ONCE, here: an outcome that proves an effect carries the proof, and one that
        // names a shortfall carries the reason. `PartiallySucceeded` is in both sets - that is the whole point of it. WHICH
        // outcome proves an effect is asked of `BodyProgramValidation.MayCarryProof`, the same declaration the wire
        // validator refuses a frame by, so a node this stores proof on is exactly a node the wire will carry it for.
        BodyProgramNodeState nodeState = result.Outcome switch
        {
            BodyProgramNodeOutcome.Succeeded => BodyProgramNodeState.Succeeded,
            BodyProgramNodeOutcome.PartiallySucceeded => BodyProgramNodeState.PartiallySucceeded,
            BodyProgramNodeOutcome.Failed => BodyProgramNodeState.Failed,
            BodyProgramNodeOutcome.Cancelled => BodyProgramNodeState.Cancelled,
            _ => BodyProgramNodeState.RecoveryRequired,
        };
        bool provesEffect = BodyProgramValidation.MayCarryProof(nodeState);
        bool namesShortfall = result.Outcome is BodyProgramNodeOutcome.Failed or BodyProgramNodeOutcome.Cancelled or BodyProgramNodeOutcome.PartiallySucceeded;
        // THE TYPED CHORE RIDES THE STATES THE PROOF IT ACCOMPANIES RIDES. A node that proved no effect finished no chore,
        // so a terminal naming one there is refused rather than stored and later projected as work nobody watched happen.
        // Its grammar is the journal's own identifier rule, which is exactly the alphabet a wire family key is made of.
        if (result.Chore is not null && (!provesEffect || !BodyProgramValidation.IsIdentifier(result.Chore)))
            return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.InvalidInput);
        // THE TYPED EVICTIONS RIDE THE SAME STATES, and each entry must be an address this journal can store: an opaque row
        // id or a tile. Anything else is refused here rather than persisted and handed to a reader as an address it cannot
        // subtract - a value that is neither has to be named, not silently dropped.
        if (result.Evicted is not null && (!provesEffect || result.Evicted.Any(address => !BodyProgramValidation.IsEvictedAddress(address))))
            return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.InvalidInput);
        if (result.ReceiptReasonCode is not null && (!provesEffect || !BodyProgramValidation.IsReasonCode(result.ReceiptReasonCode)))
            return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.InvalidInput);
        // Terminal settle releases every claim this attempt acquired at the
        // HostAdmitted boundary (ADR-006 durable acquire/release transition).
        IReadOnlyDictionary<string, BodyProgramClaimOwnershipState>? released = node.ClaimOwnership is { } claims ? BodyProgramValidation.FreezeMap(claims.ToDictionary(pair => pair.Key, _ => BodyProgramClaimOwnershipState.Released, StringComparer.Ordinal)) : null;
        BodyProgramJournalNode completed = node with
        {
            State = nodeState,
            GrantId = null,
            ExecutionBinding = node.ExecutionBinding,
            ReceiptId = provesEffect ? result.ReceiptId : null,
            Evidence = provesEffect ? result.Evidence : null,
            PostconditionVerification = provesEffect ? result.PostconditionVerification : null,
            // The typed chore of the work this node settled, from the ONE value its clause was minted from as well.
            Chore = provesEffect ? result.Chore : null,
            // The addresses this node's work proved the reading no longer describes - the receipt's own list, unioned by a
            // `for_each` pass before it gets here, and the half a settlement delivers (the folded receipt is not published).
            Evicted = provesEffect && result.Evicted is not null ? Array.AsReadOnly(result.Evicted.ToArray()) : null,
            ReceiptReasonCode = provesEffect ? result.ReceiptReasonCode : null,
            RecoveryDiagnostic = result.Outcome == BodyProgramNodeOutcome.Uncertain ? "execution_uncertain" : null,
            FailureCode = namesShortfall ? result.FailureCode : null,
            Hint = namesShortfall ? result.Hint : null,
            // The reason detail rides the same states as the hint, for the same reason: it names why nothing happened. It is
            // written through `BoundRefusalDetail` like every other writer of the field: the gate above has already refused a
            // terminal that carried a detail out of bounds, so this is the same value, and the bound is the one spelling the
            // writers share (`RefusalDetailWriterPopulationGateTests`).
            RefusalDetail = namesShortfall ? BodyProgramValidation.BoundRefusalDetail(result.RefusalDetail) : null,
            ClaimOwnership = released,
        };
        BodyProgramJournalProgram updated = ReplaceNode(program!, completed) with { Facts = result.Outcome == BodyProgramNodeOutcome.Succeeded ? Array.AsReadOnly(program!.Facts.Concat(result.Facts!).ToArray()) : program!.Facts };
         // A failed node owes its dependents the same terminal answer a rejected one does.
         //
         // Measured 2026-10-25: `exit_house` was dispatched while the actor was still six tiles from the door, the
         // native call refused with `door_out_of_range`, and this node became Failed. Its dependents were never
         // touched, so they stayed Pending - and `HasExecutableWork` is "a Pending node whose DependsOn are all
         // Succeeded", which no longer holds for anything. The program then recomputed to Failed with unnamed
         // Pending nodes still inside it: the shape the persistence layer's own comment calls the poison.
         //
         // `Rejected` already computes this closure; the asymmetry was that only one of the two terminals did.
         //
         // A PARTIAL SETTLEMENT OWES THE SAME CLOSURE, for the same mechanical reason: a node that consumes what this one
         // produced can never run, because the fact it needs does not exist. Only a CONSUMING dependent is affected -
         // `FailedDependents` walks `DependsOn` edges alone, so an ordering-only (`OrderedAfter`) successor of a 58-of-60
         // pass starts normally, which is the case the state exists for.
         BodyProgramJournalNode[] skippedOnFailure =
             namesShortfall
                 ? FailedDependents
                     .Compute(
                         updated.Program.Nodes.Select(descriptor => (descriptor.NodeId, descriptor.DependsOn.ToArray())).ToArray(),
                         new[] { node.NodeId },
                         nodeId => updated.Nodes.First(candidate => candidate.NodeId == nodeId).State.ToString())
                     .Select(nodeId => updated.Nodes.First(candidate => candidate.NodeId == nodeId) with
                     {
                         State = BodyProgramNodeState.SkippedDependency,
                         NodeAttempt = 0,
                         AdmissionAttempt = 0,
                         GrantId = null,
                         ExecutionBinding = null,
                         ReceiptId = null,
                         Evidence = null,
                         PostconditionVerification = null,
                         RecoveryDiagnostic = null,
                         RejectionCode = null,
                         FailureCode = null,
                         RefusalDetail = null,
                         ClaimOwnership = null,
                     })
                     .ToArray()
                 : Array.Empty<BodyProgramJournalNode>();
         // The skip and the program state are decided together, on one node set: applying them in either
         // order leaves an intermediate document the validator refuses - skipped-on-Active, or a program
         // still counted as having executable work because its dependents had not been closed yet.
         BodyProgramJournalProgram withSkips = updated;
         foreach (BodyProgramJournalNode skippedNode in skippedOnFailure) withSkips = ReplaceNode(withSkips, skippedNode);
         updated = withSkips with { State = result.Outcome switch
         {
             BodyProgramNodeOutcome.Cancelled => BodyProgramState.Cancelled,
             BodyProgramNodeOutcome.Uncertain => BodyProgramState.RecoveryRequired,
             _ => RecomputeProgramState(withSkips),
         } };
         BodyProgramJournalState settled = AppendEvent(ReplaceProgram(this.state, updated), program!.Program.ProgramId, "node_completed", node.NodeId, node.NodeAttempt);
         foreach (BodyProgramJournalNode skippedNode in skippedOnFailure)
             settled = AppendEvent(settled, program!.Program.ProgramId, "node_skipped", skippedNode.NodeId, 0);
         if (!TryPersist(settled)) return BodyProgramControllerResult.Failure<BodyProgramTerminalResult>(BodyProgramControllerResultCode.PersistenceWriteFailed);
        if (result.Outcome == BodyProgramNodeOutcome.Uncertain) this.OpenStatus = BodyProgramJournalOpenStatus.RecoveryRequired;
        return BodyProgramControllerResult.Success(result);
    }

    /// <summary>
    /// Authority-owned settlement seam for a terminal the strict completion
    /// path refused after dispatch already durably projected the exact binding
    /// to Running (the live deadline or policy revalidation changed in between,
    /// or the terminal itself failed an acceptance gate). It durably
    /// transitions exactly that Running node to RecoveryRequired without
    /// accepting any facts, receipt, evidence, or postcondition from the
    /// terminal, without changing graph authority, and without creating a new
    /// admission attempt or retry. Exactness is preserved: the presented grant
    /// must be the exact grant currently bound to the Running node and the
    /// execution must equal that binding; any other tuple/state fails closed
    /// without mutating the journal.
    /// </summary>
    public BodyProgramControllerResult<BodyProgramStatusSnapshot> TrySettleRecoveryRequired(HostAdmissionGrant grant, NodeExecutionBinding execution, string? reasonCode = null)
    {
        if (!MayOperateOnPrograms) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.RecoveryRequired);
        if (grant is null || !BodyProgramValidation.IsIdentifier(grant.GrantId)) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.GrantMismatch);
        if (!TryProgram(grant.ProgramId, out BodyProgramJournalProgram? program)) return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.NotFound);
        BodyProgramJournalNode? node = program!.Nodes.SingleOrDefault(item => item.NodeId == grant.NodeId);
        VerifiedBodyProgramNode? descriptor = program.Program.Nodes.SingleOrDefault(item => item.NodeId == grant.NodeId);
        // Exact-grant/exact-binding gate. The live deadline expiry and current
        // policy revalidation that the strict completion path failed are
        // intentionally not repeated: this seam exists precisely so a node whose
        // deadline or policy changed after dispatch can still be settled. Every
        // frozen identity check still applies and wrong tuples/states fail
        // closed below.
        if (node is null || descriptor is null || node.State != BodyProgramNodeState.Running || node.GrantId != grant.GrantId
            || !grant.PolicyIdentity.Equals(this.state.PolicyIdentity) || grant.ExecutionBinding is null
            || !Equals(node.ExecutionBinding, grant.ExecutionBinding) || !Equals(execution, grant.ExecutionBinding)
            || !ExactGrantIdentity(grant, program, node, descriptor))
            return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.GrantMismatch);
        BodyProgramJournalNode settled = node with { State = BodyProgramNodeState.RecoveryRequired, GrantId = null, ExecutionBinding = node.ExecutionBinding, RecoveryDiagnostic = reasonCode is { Length: >= 1 and <= 4096 } && !reasonCode.Any(char.IsControl) ? reasonCode : "recovery_required", ClaimOwnership = node.ClaimOwnership is null ? null : BodyProgramValidation.FreezeMap(node.ClaimOwnership.ToDictionary(pair => pair.Key, _ => BodyProgramClaimOwnershipState.Released, StringComparer.Ordinal)) };
        BodyProgramJournalProgram updated = ReplaceNode(program, settled) with { State = BodyProgramState.RecoveryRequired };
        if (!TryPersist(AppendEvent(ReplaceProgram(this.state, updated), program.Program.ProgramId, "node_settled", node.NodeId, node.NodeAttempt)))
            return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.PersistenceWriteFailed);
        this.OpenStatus = BodyProgramJournalOpenStatus.RecoveryRequired;
        // Printed because this one assignment closes the authority for the rest of the session: every later submit
        // answers `quarantined`, and until now nothing said the authority had closed or why.
        Console.Error.WriteLine($"[GameBuddy-authority] open_status={this.OpenStatus}");
        return BodyProgramControllerResult.Success(SnapshotFor(this.state.Programs.Single(item => item.Program.ProgramId == program.Program.ProgramId)));
    }

    /// <summary>
    /// Abandon a program whose unknown nodes can never be settled: the explicit exit from
    /// <see cref="BodyProgramState.RecoveryRequired"/> (ADR-006 amendment, approved 2026-10-19).
    /// </summary>
    /// <remarks>
    /// Why this exists: a node whose outcome cannot be determined is settled as RecoveryRequired, which makes the whole
    /// authority non-mutable - so <see cref="Submit"/> answers EVERY later submission for this save with
    /// Quarantined/authority_unavailable, for ever, and the only repair was to clear the journal from outside. The
    /// settlement states ignorance honestly; ignorance must not be a life sentence.
    /// <para>
    /// What it is NOT: not a retry, and not a success. A node that was dispatched becomes \`Abandoned\` - terminal, its
    /// attempt and execution binding RETAINED (the fact that it was dispatched is the truth being recorded), its grant
    /// released, and no receipt, evidence or postcondition, so no success can ever be claimed from it. A node that was
    /// never dispatched becomes \`SkippedProgramAbandoned\`, the state for work that will not run because the PROGRAMME
    /// it belongs to was abandoned - deliberately not \`SkippedDependency\`, which says a dependency failed and would
    /// make every remaining tile of `round85`'s `plan_180` blame the one stale dispatch. The program becomes \`Failed\`
    /// and the scope is writable again once no program still holds an unknown node.
    /// </para>
    /// <para>
    /// Only a poisoned program may be abandoned: an Active one has its own stop machinery, and bypassing that would skip
    /// the stop epoch.
    /// </para>
    /// </remarks>
    public BodyProgramControllerResult<BodyProgramStatusSnapshot> TryAbandonProgram(string programId, string reasonCode)
    {
        this.ThrowIfLifecycleUnavailable();
        if (!BodyProgramValidation.IsIdentifier(programId) || !BodyProgramValidation.IsIdentifier(reasonCode))
            return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.InvalidInput);
        // Looked up WITHOUT `TryProgram`: that helper answers "is this program Active", and an abandonable program is by
        // definition not.
        BodyProgramJournalProgram? program = this.state.Programs.SingleOrDefault(item => item.Program.ProgramId == programId);
        if (program is null)
            return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.NotFound);
        if (program.State != BodyProgramState.RecoveryRequired)
            return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.InvalidInput);

        BodyProgramJournalNode[] settled = program.Nodes
            .Select(node => BodyProgramGraphRules.IsTerminal(node.State)
                ? node
                : node.NodeAttempt >= 1
                    // The diagnostic the recovery settlement wrote is CLEARED: in this format a non-success terminal may not carry one, and the reason now lives in the program-level `abandoned` event.
                    ? node with { State = BodyProgramNodeState.Abandoned, GrantId = null, RecoveryDiagnostic = null }
                    : node with { State = BodyProgramNodeState.SkippedProgramAbandoned, GrantId = null })
            .ToArray();
        BodyProgramJournalProgram abandoned = program with
        {
            State = BodyProgramState.Failed,
            Nodes = Array.AsReadOnly(settled),
        };
        BodyProgramJournalState next = ReplaceProgram(this.state, abandoned);
        // One `node_settled` per node that HAD an attempt (the journal's address rule forbids naming a node that never
        // attempted), plus the program-level `abandoned` event that carries the reason.
        foreach (BodyProgramJournalNode node in settled)
        {
            if (node.NodeAttempt < 1) continue;
            if (program.Nodes.Single(item => item.NodeId == node.NodeId).State == node.State) continue;
            next = AppendEvent(next, programId, "node_settled", node.NodeId, node.NodeAttempt);
        }
        next = AppendEvent(next, programId, "abandoned", null, null);
        if (!TryPersist(next))
            return BodyProgramControllerResult.Failure<BodyProgramStatusSnapshot>(BodyProgramControllerResultCode.PersistenceWriteFailed);
        // Writable again only once NO program still holds an unknown node.
        this.OpenStatus = this.state.Programs.Any(item => item.State == BodyProgramState.RecoveryRequired)
            ? BodyProgramJournalOpenStatus.RecoveryRequired
            : BodyProgramJournalOpenStatus.Opened;
        return BodyProgramControllerResult.Success(SnapshotFor(this.state.Programs.Single(item => item.Program.ProgramId == programId)));
    }

    /// <summary>
    /// Journal-open self-heal for the ADR-006 amendment: a program left <see cref="BodyProgramState.RecoveryRequired"/> by
    /// an unknown dispatch that is now older than <see cref="RecoveryAbandonAgeMs"/> is abandoned, so the save's program
    /// routes come back instead of answering <c>quarantined</c>/<c>authority_unavailable</c> for ever. Without this a
    /// single dispatched-but-unsettled node from a crash disabled that save until someone cleared the journal by hand.
    /// </summary>
    /// <remarks>
    /// Every unknown node in the program must have aged out before anything is written: one recent unknown dispatch still
    /// means the crash may be recoverable, and the journal is left exactly as it was. The abandonment itself is
    /// <see cref="TryAbandonProgram"/> - not a retry, not a success claim - and nothing is settled for a node whose
    /// execution binding was not retained, because the durable contract cannot express such a node as abandoned.
    /// </remarks>
    private void AbandonAgedUnknownDispatches()
    {
        if (this.OpenStatus != BodyProgramJournalOpenStatus.RecoveryRequired) return;
        // ONE writer for abandonment, called from both the journal-open path and every controller update.
        //
        // It used to run only at open. That is not a scheduling detail: `RecoveryRequired` is precisely the status in
        // which the controller's `Update()` is the only thing still running, so an open-only heal meant a session that
        // entered recovery could never leave it - measured 2026-10-26, a single expired `move_to_tile` dispatch kept
        // the save answering `quarantined` for 13+ minutes with `abandoned` event count still zero.
        long now = this.nowMs();
        foreach (BodyProgramJournalProgram program in this.state.Programs.ToArray())
        {
            if (program.State != BodyProgramState.RecoveryRequired) continue;
            BodyProgramJournalNode[] unknown = program.Nodes.Where(node => !BodyProgramGraphRules.IsTerminal(node.State) && node.NodeAttempt >= 1).ToArray();
            // `Abandoned` requires the retained execution binding, so a node fenced before its dispatch (an attempt with
            // no binding) is a shape this heal may not invent a meaning for: the whole program is left untouched.
            if (unknown.Length == 0 || unknown.Any(node => node.ExecutionBinding is null)) continue;
            // "Every unknown node aged out" is decided by the youngest one: its deadline is the largest.
            long youngestAgeMs = now - unknown.Max(node => node.DerivedDeadlineMs!.Value);
            if (youngestAgeMs < RecoveryAbandonAgeMs) continue;
            if (!this.TryAbandonProgram(program.Program.ProgramId, RecoveryAbandonReasonCode).IsSuccess) continue;
            Console.WriteLine($"[GameBuddy-body-program-abandoned] program={program.Program.ProgramId};nodes={string.Join(',', unknown.Select(node => node.NodeId))};dispatchAgeMs={youngestAgeMs};reason={RecoveryAbandonReasonCode}");
        }
    }

    /// <summary>
    /// The controller's per-tick re-evaluation of an authority that closed itself.
    ///
    /// Called before a submit is refused, so a caller gets a real answer instead of a permanent `quarantined`. It makes
    /// no claim on behalf of the unknown node: it abandons only what has already outlived the lifecycle watchdog, which
    /// is the same rule the open path applies, just evaluated when it can still help.
    /// </summary>
    internal void HealAgedRecovery() => this.AbandonAgedUnknownDispatches();

    /// <summary>
    /// Why an immutable authority refused a submission, phrased so the caller can tell the two apart.
    ///
    /// `authority_unavailable` used to cover both, and it is the reason a model spent 37 attempts rewriting its own
    /// script: a save-wide recovery state read to it exactly like "your program is malformed". The wire only accepts
    /// `[a-z0-9_:-]`, so the distinction is carried in the code rather than in the message.
    /// </summary>
    private static string RecoveryUnavailableCode(BodyProgramJournalOpenStatus openStatus) => openStatus switch
    {
        BodyProgramJournalOpenStatus.RecoveryRequired => "authority_recovery_pending",
        BodyProgramJournalOpenStatus.Corrupt => "authority_journal_corrupt",
        BodyProgramJournalOpenStatus.PersistenceReadFailed => "authority_journal_unreadable",
        BodyProgramJournalOpenStatus.PersistenceWriteFailed => "authority_journal_unwritable",
        _ => "authority_unavailable",
    };

    /// <summary>
    /// Re-entry gate the controller performs for a bound Running node before
    /// each continuation visit. It revalidates the exact same gate initial
    /// dispatch runs (mutable authority, current policy vs granted/stated
    /// identity, live deadline, stop epoch, exact grant↔journal identity, the
    /// node's GrantId binding, and the execution binding) against the journal's
    /// Running state. A non-Succeeded result means a mid-run gate changed
    /// (deadline/policy/stop) and the controller must settle the still-Running
    /// node via TrySettleRecoveryRequired instead of executing or retrying.
    /// </summary>
    internal BodyProgramControllerResultCode RevalidateRunningDispatch(HostAdmissionGrant grant, NodeExecutionBinding execution)
    {
        if (!MayOperateOnPrograms) return BodyProgramControllerResultCode.RecoveryRequired;
        if (!TryGrant(grant, BodyProgramNodeState.Running, out BodyProgramJournalProgram? program, out BodyProgramJournalNode? node, out _, out BodyProgramControllerResultCode failure)
            || node!.GrantId != grant.GrantId) return failure == BodyProgramControllerResultCode.Succeeded ? BodyProgramControllerResultCode.GrantMismatch : failure;
        if (grant.ExecutionBinding is null || !Equals(node.ExecutionBinding, grant.ExecutionBinding) || !Equals(execution, grant.ExecutionBinding)
            || !MatchesNode(execution, program!, node!)) return BodyProgramControllerResultCode.ExecutionBindingMismatch;
        return BodyProgramControllerResultCode.Succeeded;
    }

    /// <summary>
    /// Whether this exact challenge is the tuple the journal minted for this node attempt.
    ///
    /// <para>
    /// ITS POLICY IS THE ONE ITS OWN ATTEMPT WAS ADMITTED UNDER, not whatever the Mod's capability surface publishes now.
    /// An admission granted under policy A is rejected under policy A, because the thing being rejected - an attempt that
    /// never dispatched - happened under A. Both halves are already durable: the challenge carries the identity it was
    /// minted with, the journal node carries it as <see cref="BodyProgramJournalNode.AttemptPolicyIdentity"/>, and
    /// <see cref="BodyProgramJournalPersistence"/> pins every attempted node's identity to the journal's own policy. So
    /// comparing the two is the same check, minus a question about the live world that cannot change what already
    /// happened.
    /// </para>
    /// <para>
    /// MEASURED 2026-11-18 (`round76`): the farmhand action policy changed between an admission and its deadline, the
    /// deadline settlement's rejection was answered `InvalidInput` for it, and the node then held the only body for three
    /// in-game hours. A policy that has moved on means the node may not DISPATCH - that is `TryGrant`'s check, and it still
    /// refuses - but it is no reason to refuse the record that the node never ran.
    /// </para>
    /// </summary>
    private bool ExactAdmissionChallenge(NodeAdmissionChallenge challenge, BodyProgramJournalProgram program, BodyProgramJournalNode node, VerifiedBodyProgramNode descriptor,
        bool requireAwaiting)
    {
        return challenge is not null && (!requireAwaiting || node.State == BodyProgramNodeState.AwaitingHostAdmission)
            && challenge.ProgramId == program.Program.ProgramId && challenge.NodeId == node.NodeId
            && challenge.NodeAttempt == node.NodeAttempt && challenge.AdmissionAttempt == node.AdmissionAttempt
            && challenge.StopEpoch == program.StopEpoch && challenge.CatalogRevision == program.Program.CatalogRevision
            && challenge.CatalogRevision == this.catalog.Revision && challenge.PolicyIdentity is not null
            && challenge.CanonicalArguments is not null && challenge.DerivedResourceClaims is not null
            && node.AttemptPolicyIdentity is not null && challenge.PolicyIdentity.Equals(node.AttemptPolicyIdentity)
            && challenge.ActionId == descriptor.ActionId
            && challenge.DeadlineMs == node.DerivedDeadlineMs && node.CanonicalBoundArguments is not null
            && BodyProgramCanonical.CanonicalMapsEqual(challenge.CanonicalArguments, node.CanonicalBoundArguments)
            && BodyProgramCanonical.StringMapsEqual(challenge.DerivedResourceClaims, descriptor.DerivedResourceClaims)
            && DescriptorMatchesLive(descriptor);
    }

    private bool TryGrant(HostAdmissionGrant? grant, BodyProgramNodeState expected, out BodyProgramJournalProgram? program, out BodyProgramJournalNode? node,
        out VerifiedBodyProgramNode? descriptor, out BodyProgramControllerResultCode failure)
    {
        program = null; node = null; descriptor = null; failure = BodyProgramControllerResultCode.GrantMismatch;
        if (grant is null || !BodyProgramValidation.IsIdentifier(grant.GrantId) || !TryProgram(grant.ProgramId, out program)) return false;
        node = program!.Nodes.SingleOrDefault(item => item.NodeId == grant.NodeId);
        descriptor = program.Program.Nodes.SingleOrDefault(item => item.NodeId == grant.NodeId);
        BodyProgramPolicyIdentity policy = ObservePolicy();
        if (!PolicyMatches(policy, this.state.PolicyIdentity) || !PolicyMatches(policy, grant.PolicyIdentity)) { failure = BodyProgramControllerResultCode.PolicyIdentityStale; return false; }
        if (node is null || descriptor is null || node.DerivedDeadlineMs is null || node.DerivedDeadlineMs.Value < this.nowMs()) { failure = node is not null && node.DerivedDeadlineMs is not null && node.DerivedDeadlineMs.Value < this.nowMs() ? BodyProgramControllerResultCode.DeadlineExpired : failure; return false; }
        if (node.State != expected || !ExactGrantIdentity(grant, program, node, descriptor)) return false;
        failure = BodyProgramControllerResultCode.Succeeded;
        return true;
    }

    /// <summary>
    /// Frozen grant↔journal identity revalidation shared by the strict
    /// completion path and the RecoveryRequired settlement seam. It contains
    /// only checks that cannot change after dispatch (tuple counts, epoch,
    /// revisions, action identity, deadline value, materialized canonical
    /// arguments, resource claims, and live catalog/scope conformance); live
    /// deadline expiry and current policy identity revalidation stay in the
    /// callers so settlement can still settle a node whose deadline or policy
    /// changed after dispatch.
    /// </summary>
    private bool ExactGrantIdentity(HostAdmissionGrant grant, BodyProgramJournalProgram program, BodyProgramJournalNode node, VerifiedBodyProgramNode descriptor) =>
        node.NodeAttempt == grant.NodeAttempt && node.AdmissionAttempt == grant.AdmissionAttempt && node.AttemptPolicyIdentity is not null
        && node.AttemptPolicyIdentity.Equals(grant.PolicyIdentity) && grant.StopEpoch == program.StopEpoch
        && grant.CatalogRevision == program.Program.CatalogRevision && grant.CatalogRevision == this.catalog.Revision && grant.ActionId == descriptor.ActionId && grant.DeadlineMs == node.DerivedDeadlineMs
        && CanonicalArgumentsMatch(grant, node) && BodyProgramCanonical.StringMapsEqual(grant.DerivedResourceClaims, descriptor.DerivedResourceClaims)
        && DescriptorMatchesLive(descriptor);

    private static bool MatchesNode(NodeExecutionBinding? execution, BodyProgramJournalProgram program, BodyProgramJournalNode node) => BodyProgramValidation.IsValidExecutionBinding(execution)
        && execution!.ProgramId == program.Program.ProgramId && execution.NodeId == node.NodeId && execution.NodeAttempt == node.NodeAttempt;

    /// <summary>
    /// Produces the canonical argument map a successor actually runs with: every
    /// declared binding is replaced by the exact producing attempt's persisted
    /// RuntimeFact value from this same program's journal. Source nodes without
    /// bindings return their verified literal map unchanged. Returns null when a
    /// declared binding cannot be proven from the exact producing attempt, so
    /// every gate that consumes, dispatches, or completes a grant fails closed.
    /// </summary>
    private static IReadOnlyDictionary<string, BodyProgramCanonicalValue>? MaterializedArguments(BodyProgramJournalProgram program, VerifiedBodyProgramNode descriptor)
    {
        if (descriptor.Bindings.Count == 0) return descriptor.CanonicalArguments;
        Dictionary<string, BodyProgramCanonicalValue> materialized = new(descriptor.CanonicalArguments, StringComparer.Ordinal);
        foreach ((string argument, ActionProgramBinding binding) in descriptor.Bindings)
        {
            BodyProgramJournalNode? producer = program.Nodes.SingleOrDefault(item => item.NodeId == binding.ProducerNodeId);
            RuntimeFact? fact = producer is { State: BodyProgramNodeState.Succeeded }
                ? program.Facts.SingleOrDefault(item => item.NodeId == binding.ProducerNodeId && item.NodeAttempt == producer.NodeAttempt && item.FactName == binding.FactName)
                : null;
            if (fact is null || fact.ProgramId != program.Program.ProgramId || fact.Values is not { Count: 1 }
                || !fact.Values.TryGetValue(binding.FactName, out BodyProgramCanonicalValue? value)
                || !descriptor.CanonicalArguments.TryGetValue(argument, out BodyProgramCanonicalValue? declared)
                || !BodyProgramValidation.IsValidCanonicalValue(value, declared.Kind)) return null;
            materialized[argument] = value;
        }
        return BodyProgramValidation.FreezeMap(materialized);
    }

    private static bool CanonicalArgumentsMatch(HostAdmissionGrant grant, BodyProgramJournalNode node)
    {
        // The grant must echo the exact canonical map durably captured with this
        // attempt's challenge. It is never reconstructed from a new attempt or
        // accepted from a caller-supplied literal after the challenge boundary.
        return node.CanonicalBoundArguments is not null && BodyProgramCanonical.CanonicalMapsEqual(grant.CanonicalArguments, node.CanonicalBoundArguments);
    }
    private bool DescriptorMatchesLive(VerifiedBodyProgramNode node) => this.catalog.TryGetAction(node.ActionId, out BodyProgramActionDescriptor? action)
        && BodyProgramVerifier.ArgumentsMatch(node.CanonicalArguments, action!) && BodyProgramVerifier.ResourceClaimsMatch(node.DerivedResourceClaims, action!, this.scope);
    /// <summary>
    /// Whether the journal will accept a write right now.
    ///
    /// Internal rather than private because the controller has to ask it BEFORE asking
    /// <see cref="RevalidateRunningDispatch"/>: that method answers <c>RecoveryRequired</c> as its first line whenever this
    /// is false, and a caller that read that answer as "the dispatch failed" would settle every bound node to
    /// RecoveryRequired and record a diagnostic that only describes its own consequence.
    /// </summary>
    internal bool IsMutable => this.IsLifecycleOpen && (this.OpenStatus is BodyProgramJournalOpenStatus.Empty or BodyProgramJournalOpenStatus.Opened);

    /// <summary>
    /// The authority is closed for exactly one reason: a program holds an unknown dispatch.
    ///
    /// That is a narrower failure than "this journal cannot be written", and the two have opposite correct
    /// responses: an unwritable journal must refuse everything, while a program that cannot finish must only
    /// refuse THAT program. `Corrupt` and the persistence failures are deliberately outside this set.
    /// </summary>
    private bool IsRecoveryScoped => this.IsLifecycleOpen
        && this.OpenStatus is BodyProgramJournalOpenStatus.RecoveryRequired;

    /// <summary>
    /// May a program be STATUS-READ, ADMITTED, DISPATCHED, SETTLED or REVALIDATED right now?
    ///
    /// `IsMutable` answers a narrower question - may this journal accept a NEW program - and it is the right
    /// guard for `Submit` alone. Using it on the execution chain conflates two facts:
    ///
    ///     the journal cannot be written   -> nothing may run anywhere   (Corrupt, Persistence*)
    ///     one program is unknown          -> THAT program may not run   (RecoveryRequired)
    ///
    /// Measured 2026-10-27, twice in one session. First `Submit` refused every plan while a neighbour was
    /// unknown (fixed in 3aa7bd9f). Then a plan was admitted and its nodes still would not start, because
    /// admission is a THREE-STEP chain - challenge, consume grant, begin dispatch - and only the first step
    /// had been taught the difference (fixed in 0b8d6565). This predicate is that difference, applied once to
    /// every step instead of being rediscovered one method at a time.
    ///
    /// It does NOT relax the per-program rule: each method still validates the program it was handed, and a
    /// program in RecoveryRequired is refused by `TryProgram`'s own state check. What it stops doing is letting
    /// ONE program's unknown dispatch silence a DIFFERENT program's execution chain.
    /// </summary>
    internal bool MayOperateOnPrograms => this.IsMutable || this.IsRecoveryScoped;
    /// <summary>
    /// A submission while a DIFFERENT program holds an unknown dispatch.
    ///
    /// Everything the ordinary path validates still applies - verification, policy identity, idempotency, conflict,
    /// durable persistence - because those are facts about THIS candidate, not about the neighbour that failed. The
    /// only thing that changes is that the journal may receive a new Active program while it still holds a
    /// RecoveryRequired one.
    /// </summary>
    private BodyProgramSubmitResult SubmitWhileRecovering(ActionProgramCandidate candidate, IReadOnlySet<string>? restrictiveActionIds)
    {
        BodyProgramVerificationReport verification = Verify(candidate, restrictiveActionIds);
        if (!verification.Accepted || verification.CanonicalProgram is null) return new(BodyProgramSubmitCode.Rejected, verification, null);
        BodyProgramPolicyIdentity policy = ObservePolicy();
        if (!policy.IsValid) return new(BodyProgramSubmitCode.Rejected, Rejected("policy_identity_invalid", null, "/"), null);
        if (this.state.Programs.Count > 0 && !PolicyMatches(policy, this.state.PolicyIdentity))
        {
            // SAME RULE AS `Submit`: a quarantined program is not in flight. This path is the one taken while the journal holds a
            // `RecoveryRequired` program - the state a restart fence creates - and the unconditional refusal here is what kept a save
            // answering `policy_identity_stale` to every submission after a catalog change (measured 2026-11-26, runs 108-110: eight
            // rejections, nothing accepted, the companion gave up and only spoke). The append below already persists `policy`.
            if (this.state.Programs.Any(program => program.State == BodyProgramState.Active))
                return new(BodyProgramSubmitCode.Rejected, Rejected("policy_identity_stale", null, "/"), null);
            this.policyIdentityChanged = false;
        }
        BodyProgramJournalProgram? existing = this.state.Programs.SingleOrDefault(program => program.Program.ProgramId == candidate.ProgramId);
        if (existing is not null)
            return new(BodyProgramCanonical.CandidateEquals(verification.CanonicalProgram, ToCandidate(existing.Program)) ? BodyProgramSubmitCode.Idempotent : BodyProgramSubmitCode.Conflict, verification, SnapshotFor(existing));
        VerifiedBodyProgram verified = BodyProgramVerifier.Accept(verification.CanonicalProgram, this.catalog, this.scope);
        var program = new BodyProgramJournalProgram(verified, BodyProgramState.Active, 0,
            Array.AsReadOnly(verified.Nodes.Select(node => new BodyProgramJournalNode(node.NodeId, BodyProgramNodeState.Pending, 0, 0, null, null)).ToArray()), Array.Empty<RuntimeFact>());
        BodyProgramJournalState next = AppendEvent(this.state with { PolicyIdentity = policy, Programs = Array.AsReadOnly(this.state.Programs.Append(program).ToArray()) }, program.Program.ProgramId, "accepted", null, null);
        // The journal stays RecoveryRequired: the unknown program is still unknown, and saying otherwise would be the
        // very claim this state exists to refuse. Only the new program is added.
        if (!TryPersist(next)) return new(BodyProgramSubmitCode.PersistenceFailure, verification, null);
        return new(BodyProgramSubmitCode.Accepted, verification, SnapshotFor(this.state.Programs.Single(p => p.Program.ProgramId == program.Program.ProgramId)));
    }
    private void ThrowIfLifecycleUnavailable()
    {
        BodyProgramAuthorityLifecycleState lifecycle;
        lock (this.lifecycleGate)
            lifecycle = this.lifecycleState;
        if (lifecycle != BodyProgramAuthorityLifecycleState.Open)
            throw new ObjectDisposedException(nameof(OpenBodyProgramJournalAuthority), $"Body Program authority lifecycle is {lifecycle}.");
    }
    private BodyProgramPolicyIdentity ObservePolicy()
    {
        BodyProgramPolicyIdentity identity = this.currentPolicy();
        if (identity.IsValid && !identity.Equals(this.state.PolicyIdentity)) this.policyIdentityChanged = true;
        return identity;
    }
    private bool PolicyMatches(BodyProgramPolicyIdentity current, BodyProgramPolicyIdentity expected) => current.IsValid && expected.IsValid && current.Equals(expected) && !this.policyIdentityChanged;
    private bool TryProgram(string id, out BodyProgramJournalProgram? program) { program = this.state.Programs.SingleOrDefault(item => item.Program.ProgramId == id); return program is not null && program.State == BodyProgramState.Active; }
    /// <summary>Why the last persistence attempt was refused, when one was.</summary>
    internal string? LastPersistenceRefusal { get; private set; }

    /// <summary>A record this catalog cannot write is dropped, so one ghost program cannot freeze the whole journal.</summary>
    private void DropUnpersistablePrograms()
    {
        if (this.OpenStatus != BodyProgramJournalOpenStatus.PersistenceWriteFailed) return;
        var kept = new List<BodyProgramJournalProgram>();
        var dropped = new List<string>();
        foreach (BodyProgramJournalProgram program in this.state.Programs)
        {
            kept.Add(program);
            if (!TryPersist(this.state with { Programs = Array.AsReadOnly(kept.ToArray()) }))
            {
                kept.RemoveAt(kept.Count - 1);
                dropped.Add(program.Program.ProgramId);
            }
        }
        if (dropped.Count == 0) return;
        if (TryPersist(this.state with { Programs = Array.AsReadOnly(kept.ToArray()) }))
            this.OpenStatus = BodyProgramJournalOpenStatus.Opened;
    }

    private bool TryPersist(BodyProgramJournalState next)
    {
        next = BodyProgramJournalRetention.Trim(next);
        if (!BodyProgramJournalPersistence.TryValidate(next, out string? refusal) || !BodyProgramJournalPersistence.MatchesCatalogProgram(next, this.catalog, this.scope))
        {
            // A STALE ATTEMPT IDENTITY IS NOT REPAIRABLE BY WAITING. Measured 2026-11-26 (run 23): `node:n01/attempt_policy_stale:f44768b5…/d900300f…` - six stored programs were
            // stamped with the previous identity while the journal had adopted the current one, so every write of the whole state was refused, the authority stayed
            // `PersistenceWriteFailed`, the pump was forbidden to dispatch, and the companion never moved for sixty runs. A program whose nodes carry another identity can
            // never be resumed, so those programs are dropped and the write is retried ONCE. A submission that cannot be written is still refused, never discarded: only
            // programs stamped with a different identity are dropped, and a fresh program carries none.
            // ASK WHICH PROGRAM THE VALIDATOR REFUSES, one at a time: a stored program that cannot be written can never be resumed, and keeping it refuses every later write.
            // Measured 2026-11-26 (runs 25-27): `invalid_program:node:n01/attempt_policy_stale:…` held the journal in `PersistenceWriteFailed` for a whole run while her client
            // answered `authority_journal_unwritable` to every submission - the pump had nothing to dispatch and she never moved. The newest program is never dropped: that is
            // the submission this call is writing, and silently discarding it would report a durability that does not exist.
            if (refusal is not null && refusal.StartsWith("invalid_program", StringComparison.Ordinal) && next.Programs.Count > 0)
            {
                var kept = new List<BodyProgramJournalProgram>();
                var dropped = new List<string>();
                for (int index = 0; index < next.Programs.Count; index++)
                {
                    BodyProgramJournalProgram program = next.Programs[index];
                    kept.Add(program);
                    if (BodyProgramJournalPersistence.TryValidate(next with { Programs = Array.AsReadOnly(kept.ToArray()) }, out _)) continue;
                    kept.RemoveAt(kept.Count - 1);
                    if (index == next.Programs.Count - 1) { dropped.Clear(); break; }
                    dropped.Add(program.Program.ProgramId);
                }
                if (dropped.Count > 0)
                {
                    var reduced = next with { Programs = Array.AsReadOnly(kept.ToArray()) };
                    if (BodyProgramJournalPersistence.TryValidate(reduced, out _) && WriteState(reduced))
                    {
                        this.LastPersistenceRefusal = refusal + ":dropped=" + string.Join(",", dropped);
                        this.OpenStatus = BodyProgramJournalOpenStatus.Opened;
                        this.policyIdentityChanged = false;
                        return true;
                    }
                }
            }
            // FULL IS NOT CORRUPT. The bound check answers `invalid_state` because that is the validator's word for a
            // state it will not accept, and when every program in it is still live the policy has nothing it may evict - so
            // the write fails closed and the caller is told WHICH of the two happened, by name and with the counts.
            this.LastPersistenceRefusal = refusal == "invalid_state" && LiveBoundReached(next) is { } live
                ? $"program_bound_reached_by_live_programs:{live.ToString(CultureInfo.InvariantCulture)}/{BodyProgramJournalRetention.MaximumPrograms.ToString(CultureInfo.InvariantCulture)}"
                : refusal ?? "catalog_mismatch";
            this.OpenStatus = BodyProgramJournalOpenStatus.PersistenceWriteFailed;
            return false;
        }
        return WriteState(next);
    }

    /// <summary>
    /// The count of live programs when they are the reason the bound cannot be met, or null when the journal is simply out
    /// of room for a reason eviction can fix. "Live" is the retention policy's own question, asked here rather than restated.
    /// </summary>
    private static int? LiveBoundReached(BodyProgramJournalState next)
    {
        if (next.Programs.Count <= BodyProgramJournalRetention.MaximumPrograms) return null;
        int live = next.Programs.Count(program => program?.Program is not null && BodyProgramJournalRetention.IsLive(program.State));
        return live > 0 ? live : null;
    }

    private bool WriteState(BodyProgramJournalState next)
    {
        try
        {
            if (!this.store.TryWrite(BodyProgramJournalPersistence.EncodeValidated(next)))
            {
                this.OpenStatus = BodyProgramJournalOpenStatus.PersistenceWriteFailed;
                return false;
            }
            this.state = BodyProgramJournalPersistence.FreezeState(next);
            return true;
        }
        catch
        {
            this.OpenStatus = BodyProgramJournalOpenStatus.PersistenceWriteFailed;
            return false;
        }
    }
    private static BodyProgramJournalState Empty(BridgeScope scope, BodyProgramPolicyIdentity policy) => new(BodyProgramJournalPersistence.SchemaVersion, scope, policy, 0, Array.Empty<BodyProgramJournalProgram>(), Array.Empty<BodyProgramJournalEvent>());
    private static BodyProgramJournalState AppendEvent(BodyProgramJournalState source, string programId, string kind, string? nodeId, int? attempt) { long cursor = source.EventHighWater + 1; long revision = source.Programs.Single(program => program.Program.ProgramId == programId).Program.CatalogRevision; return source with { EventHighWater = cursor, Events = Array.AsReadOnly(source.Events.Append(new BodyProgramJournalEvent(cursor, programId, kind, revision, nodeId, attempt, BodyProgramJournalClock.ElapsedMs)).ToArray()) }; }
    private static BodyProgramJournalState ReplaceProgram(BodyProgramJournalState source, BodyProgramJournalProgram replacement) => source with { Programs = Array.AsReadOnly(source.Programs.Select(item => item.Program.ProgramId == replacement.Program.ProgramId ? replacement : item).ToArray()) };
    private static BodyProgramJournalProgram ReplaceNode(BodyProgramJournalProgram source, BodyProgramJournalNode replacement) => source with { Nodes = Array.AsReadOnly(source.Nodes.Select(item => item.NodeId == replacement.NodeId ? replacement : item).ToArray()) };
    private bool ValidFactSet(VerifiedBodyProgramNode descriptor, HostAdmissionGrant grant, IReadOnlyList<RuntimeFact>? facts)
    {
        if (facts is null || !this.catalog.TryGetAction(descriptor.ActionId, out BodyProgramActionDescriptor? action) || facts.Count != action!.OutputFacts.Count) return false;
        HashSet<string> names = new(StringComparer.Ordinal);
        foreach (RuntimeFact fact in facts)
        {
            if (fact is null || fact.ProgramId != grant.ProgramId || fact.NodeId != grant.NodeId || fact.NodeAttempt != grant.NodeAttempt
                || !names.Add(fact.FactName) || action.OutputFacts.SingleOrDefault(output => output.Name == fact.FactName) is not BodyProgramFactDescriptor output
                || fact.Values is not { Count: 1 } || !fact.Values.TryGetValue(fact.FactName, out BodyProgramCanonicalValue? value)
                || !BodyProgramValidation.IsValidCanonicalValue(value, output.Kind)) return false;
        }
        return action.OutputFacts.All(output => names.Contains(output.Name));
    }
    private BodyProgramStatusSnapshot SnapshotFor(BodyProgramJournalProgram program) => new(program.Program.ProgramId, program.State, program.Program.CatalogRevision, program.StopEpoch, this.state.EventHighWater,
        Array.AsReadOnly(program.Nodes.ToArray()),
        Array.AsReadOnly(program.Nodes.Select(node => WorkFor(program, node)).ToArray()));
    /// <summary>
    /// What the journal cannot say about a node: the action it runs, and the tile its canonical bound arguments address.
    ///
    /// <para>
    /// The tile is READ from the arguments the Mod itself bound at admission, never derived from an action's name and never
    /// reconstructed from a receipt's prose. An action whose arguments name no tile answers null on BOTH halves - the wire
    /// rule is that X and Y travel together - and a reader reports that node as `unproven` rather than guessing a
    /// coordinate.
    /// </para>
    /// </summary>
    private static BodyProgramNodeWork WorkFor(BodyProgramJournalProgram program, BodyProgramJournalNode node)
    {
        int? x = TileArgument(node.CanonicalBoundArguments, "x");
        int? y = TileArgument(node.CanonicalBoundArguments, "y");
        bool tile = x is not null && y is not null;
        return new(node.NodeId, program.Program.Nodes.Single(descriptor => descriptor.NodeId == node.NodeId).ActionId,
            tile ? x : null, tile ? y : null);
    }
    private static int? TileArgument(IReadOnlyDictionary<string, BodyProgramCanonicalValue>? arguments, string name) =>
        arguments is not null && arguments.TryGetValue(name, out BodyProgramCanonicalValue? value) && value.CanonicalValue is { } canonical
        && int.TryParse(canonical, NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsed) && parsed >= 0
            ? parsed
            : null;
    private static NodeAdmissionChallenge Challenge(BodyProgramJournalProgram program, BodyProgramJournalNode node, VerifiedBodyProgramNode descriptor, BodyProgramPolicyIdentity policy, IReadOnlyDictionary<string, BodyProgramCanonicalValue> materialized) => new(program.Program.ProgramId, node.NodeId, node.NodeAttempt, node.AdmissionAttempt, program.StopEpoch, program.Program.CatalogRevision, policy, descriptor.ActionId, materialized, descriptor.DerivedResourceClaims, node.DerivedDeadlineMs ?? throw new InvalidOperationException("admission challenge without derived deadline"));
    private static BodyProgramState RecomputeProgramState(BodyProgramJournalProgram program)
    {
        if (program.State == BodyProgramState.Cancelled || program.State == BodyProgramState.RecoveryRequired) return program.State;
        if (BodyProgramGraphRules.HasExecutableWork(BodyProgramGraphRules.FromJournalNodes(program), BodyProgramGraphRules.StatesOf(program))) return BodyProgramState.Active;
        // `PartiallySucceeded` is a settlement with no outright failure, so a program whose only shortfall is a partial node
        // settled `Succeeded`: the plan ran to its end, and each node's row carries what that node did not do. A
        // `SkippedDependency` or `SkippedProgramAbandoned`, on the other hand, is work that will never run - a node is
        // skipped because what it waited on can never arrive, or because its programme was abandoned - so either keeps the
        // program `Failed`, exactly as a failed dependency already does.
        return program.Nodes.Any(node => node.State is BodyProgramNodeState.Failed or BodyProgramNodeState.Rejected or BodyProgramNodeState.SkippedDependency or BodyProgramNodeState.SkippedProgramAbandoned)
            ? BodyProgramState.Failed
            : BodyProgramState.Succeeded;
    }
    private static BodyProgramVerificationReport Rejected(string code, string? node, string path) => new(false, 0, null, new[] { new BodyProgramDiagnostic(BodyProgramDiagnosticSeverity.Error, code, node, path, code, BodyProgramVerifier.PreconditionForCode(code)) });
    private static ActionProgramCandidate ToCandidate(VerifiedBodyProgram program) => new(program.ProgramId, program.Nodes.Select(node => new ActionProgramCandidateNode(node.NodeId, node.ActionId, node.CanonicalArguments.ToDictionary(pair => pair.Key, pair => BodyProgramValidation.ToRuntimeValue(pair.Value), StringComparer.Ordinal), node.DependsOn, node.Bindings)
    {
        OrderedAfter = node.OrderedAfter,
    }).ToArray())
    {
        Priority = program.Priority,
    };
    private static BodyProgramJournalState RestartFence(BodyProgramJournalState persisted, out bool changed)
    {
        changed = persisted.Programs.Any(program => program.State != BodyProgramState.RecoveryRequired
            && program.Nodes.Any(node => !BodyProgramGraphRules.IsTerminal(node.State)));
        if (!changed) return persisted;
        BodyProgramJournalProgram[] programs = persisted.Programs.Select(program => program.Nodes.All(node => BodyProgramGraphRules.IsTerminal(node.State))
            ? program
            : program with
            {
                State = BodyProgramState.RecoveryRequired,
                Nodes = Array.AsReadOnly(program.Nodes.Select(node => node.State switch
                {
                    BodyProgramNodeState.Pending when node.NodeAttempt == 0 => node,
                    BodyProgramNodeState.Succeeded or BodyProgramNodeState.PartiallySucceeded or BodyProgramNodeState.Failed or BodyProgramNodeState.Cancelled or BodyProgramNodeState.Rejected or BodyProgramNodeState.SkippedDependency or BodyProgramNodeState.RecoveryRequired => node,
                    _ => node with { State = BodyProgramNodeState.RecoveryRequired, GrantId = null, ExecutionBinding = node.ExecutionBinding, RecoveryDiagnostic = "recovery_required", ClaimOwnership = node.ClaimOwnership is null ? null : BodyProgramValidation.FreezeMap(node.ClaimOwnership.ToDictionary(pair => pair.Key, _ => BodyProgramClaimOwnershipState.Released, StringComparer.Ordinal)) },
                }).ToArray())
            }).ToArray();
        return new BodyProgramJournalState(persisted.SchemaVersion, persisted.Scope, persisted.PolicyIdentity, persisted.EventHighWater, Array.AsReadOnly(programs), persisted.Events);
    }
}

internal static class BodyProgramVerifier
{
    internal static BodyProgramVerificationReport Verify(ActionProgramCandidate candidate, BodyProgramActionCatalog catalog, IReadOnlySet<string>? restrictiveActionIds)
    {
        List<BodyProgramDiagnostic> diagnostics = new();
        if (candidate is null || !BodyProgramValidation.IsIdentifier(candidate.ProgramId) || !Enum.IsDefined(candidate.Priority) || candidate.Nodes is not { Count: >= 1 and <= BodyProgramValidation.MaximumNodes })
            return Reject(catalog, diagnostics, "invalid_program", null, "/", $"program_id_and_1..{BodyProgramValidation.MaximumNodes}_nodes", candidate is null ? "null" : $"programId={candidate.ProgramId};nodes={candidate.Nodes?.Count}");
        Dictionary<string, ActionProgramCandidateNode> nodes = new(StringComparer.Ordinal);
        foreach (ActionProgramCandidateNode node in candidate.Nodes)
        {
            string path = $"/nodes/{nodes.Count}";
            if (node is null || !BodyProgramValidation.IsIdentifier(node.NodeId) || !BodyProgramValidation.IsIdentifier(node.ActionId) || node.Arguments is null || node.DependsOn is null || node.Bindings is null || node.DependsOn.Count > 8 || node.OrderedAfter is null || node.OrderedAfter.Count > 8 || node.Bindings.Count > 4 || !nodes.TryAdd(node.NodeId, node))
            {
                diagnostics.Add(Error("invalid_node", node?.NodeId, path, "node_id,action_id,arguments,dependsOn<=8,orderedAfter<=8,bindings<=4", node?.NodeId ?? "unnamed"));
                continue;
            }
            if (!catalog.TryGetAction(node.ActionId, out BodyProgramActionDescriptor? action))
                diagnostics.Add(Error(Named("unknown_action", node.ActionId), node.NodeId, path + "/actionId",
                    $"'{node.ActionId}' cannot be a Body Program node: only published or live-verified execution actions with a scalar value contract are projected. Dispatch it as a single action instead.",
                    BodyProgramFailedPrecondition.ActionRegistration, "published_or_live_verified_execution_action", node.ActionId));
            // A PLAN FORM IS ADMITTED AS A FORM, NOT AS AN ACTION. It is not in the live action policy's enabled set
            // because it is not an action - it expands into many - so the policy gate belongs to its ROWS, checked one
            // by one at dispatch (`row_action_not_enabled:<actionId>`) rather than to the form. The bypass is spelled as
            // a membership test against `FarmhandPlanFormCatalog`, so an ordinary action id can never take it:
            // `BodyProgramPlanFormPolicyTests` fails if one does.
            else if (restrictiveActionIds is not null && !restrictiveActionIds.Contains(node.ActionId)
                && !FarmhandPlanFormCatalog.IsPlanForm(node.ActionId))
                diagnostics.Add(Error(Named("action_not_enabled", node.ActionId), node.NodeId, path + "/actionId",
                    $"'{node.ActionId}' is not enabled by the live action policy on this snapshot.",
                    BodyProgramFailedPrecondition.LiveActionPolicy, "enabled_by_live_action_policy", node.ActionId));
            else ValidateArguments(node, action!, diagnostics, path);
        }
        foreach (ActionProgramCandidateNode node in nodes.Values)
            if (node.DependsOn.Distinct(StringComparer.Ordinal).Count() != node.DependsOn.Count || node.DependsOn.Any(dependency => !nodes.ContainsKey(dependency) || dependency == node.NodeId))
                diagnostics.Add(Error("invalid_dependency", node.NodeId, "/nodes", "dependencies_exist_and_are_not_the_node_itself", string.Join(",", node.DependsOn)));
        // An ordering-only predecessor is an edge of the SAME graph, so it owes the same three facts: it exists, it is not
        // this node, and it is named once. What it does NOT owe is a failure: that is the whole difference between the two
        // relations (`BodyProgramGraphRules.EligibleToStart` reads this one as "terminal", never as "succeeded").
        foreach (ActionProgramCandidateNode node in nodes.Values)
            if (node.OrderedAfter.Distinct(StringComparer.Ordinal).Count() != node.OrderedAfter.Count || node.OrderedAfter.Any(predecessor => !nodes.ContainsKey(predecessor) || predecessor == node.NodeId))
                diagnostics.Add(Error("invalid_dependency", node.NodeId, "/nodes", "ordered_after_predecessors_exist_and_are_not_the_node_itself", string.Join(",", node.OrderedAfter)));
        IReadOnlyList<BodyProgramGraphNode> graph = BodyProgramGraphRules.FromCandidates(nodes, catalog);
        if (BodyProgramGraphRules.HasCycle(graph)) diagnostics.Add(Error("cycle", null, "/nodes", "acyclic_dependency_graph", "cycle"));
        foreach (ActionProgramCandidateNode node in nodes.Values) ValidateBindings(node, nodes, catalog, diagnostics);
        ValidateResourceConflicts(graph, nodes, diagnostics);
        return diagnostics.Count > 0 ? Reject(catalog, diagnostics) : new(true, catalog.Revision, Canonicalize(candidate), Array.Empty<BodyProgramDiagnostic>());
    }
    internal static VerifiedBodyProgram Accept(ActionProgramCandidate candidate, BodyProgramActionCatalog catalog, BridgeScope scope) => new(candidate.ProgramId, catalog.Revision, Array.AsReadOnly(candidate.Nodes.Select(node => new VerifiedBodyProgramNode(node.NodeId, node.ActionId, CanonicalArguments(node, catalog), Array.AsReadOnly(node.DependsOn.OrderBy(id => id, StringComparer.Ordinal).ToArray()), BodyProgramValidation.FreezeMap(node.Bindings), DeriveClaims(catalog, node.ActionId, scope))
    {
        OrderedAfter = Array.AsReadOnly(node.OrderedAfter.OrderBy(id => id, StringComparer.Ordinal).ToArray()),
    }).ToArray()))
    {
        Priority = candidate.Priority,
    };
    internal static bool ArgumentsMatch(IReadOnlyDictionary<string, BodyProgramCanonicalValue> values, BodyProgramActionDescriptor action) =>
        // AN ABSENT ARGUMENT IS LEGAL EXACTLY WHERE THE ACTION DECLARED IT RESOLVABLE. The count equality this replaces
        // read every declared argument as mandatory, so a node that left out `plant_seed.expectedTargetId` - the one
        // value a plan cannot copy out of a snapshot about a tile its own earlier node creates - was refused as an
        // argument shape mistake. The declaration is per action AND per argument (`FarmhandActionArgument.ResolvedAtExecution`),
        // so the next action cannot inherit an absence it has no way to answer for.
        action.Arguments.All(argument => values.TryGetValue(argument.Name, out BodyProgramCanonicalValue? value)
            ? BodyProgramValidation.IsValidCanonicalValue(value, argument.Kind)
            : argument.ResolvedAtExecution)
        && values.Keys.All(name => action.Arguments.Any(argument => argument.Name == name));
    internal static bool ResourceClaimsMatch(IReadOnlyDictionary<string, string> actual, BodyProgramActionDescriptor action, BridgeScope scope) => BodyProgramCanonical.StringMapsEqual(actual, DeriveClaims(action, scope));
    private static void ValidateArguments(ActionProgramCandidateNode node, BodyProgramActionDescriptor action, List<BodyProgramDiagnostic> diagnostics, string path)
    {
        string[] missing = action.Arguments.Where(argument => !argument.ResolvedAtExecution && !node.Arguments.ContainsKey(argument.Name)).Select(argument => argument.Name).ToArray();
        string[] unexpected = node.Arguments.Keys.Where(name => action.Arguments.All(argument => argument.Name != name)).OrderBy(name => name, StringComparer.Ordinal).ToArray();
        string[] wrongKind = action.Arguments
            .Where(argument => node.Arguments.TryGetValue(argument.Name, out BodyProgramRuntimeValue? value) && !BodyProgramValidation.TryDecodeRuntimeValue(value, argument.Kind, out _))
            .Select(argument => argument.Name).ToArray();
        if (missing.Length == 0 && unexpected.Length == 0 && wrongKind.Length == 0) return;
        // The descriptor's own arguments are the whole contract, so "missing: slot" is the answer to
        // "why can this action not be grouped": an equipped tool slot is a declared argument, never an
        // implicit one the Mod would guess. The five fields carry the same answer structurally: which
        // node, which precondition, and the declared-vs-supplied argument names.
        diagnostics.Add(Error(Named("invalid_arguments", node.ActionId), node.NodeId, path + "/arguments",
            $"Node arguments do not match '{node.ActionId}': missing [{string.Join(", ", missing)}], unexpected [{string.Join(", ", unexpected)}], wrong value kind [{string.Join(", ", wrongKind)}].",
            BodyProgramFailedPrecondition.ArgumentShape,
            string.Join(",", action.Arguments.Select(argument => argument.Name)),
            string.Join(",", node.Arguments.Keys.OrderBy(name => name, StringComparer.Ordinal)) + (missing.Length == 0 ? "" : $";missing={string.Join(",", missing)}") + (wrongKind.Length == 0 ? "" : $";wrong_kind={string.Join(",", wrongKind)}")));
    }
    private static IReadOnlyDictionary<string, BodyProgramCanonicalValue> CanonicalArguments(ActionProgramCandidateNode node, BodyProgramActionCatalog catalog) { BodyProgramActionCatalog _ = catalog; BodyProgramActionDescriptor action = catalog.TryGetAction(node.ActionId, out BodyProgramActionDescriptor? found) ? found! : throw new InvalidOperationException(); Dictionary<string, BodyProgramCanonicalValue> result = new(StringComparer.Ordinal); foreach (BodyProgramArgumentDescriptor argument in action.Arguments) { if (!node.Arguments.TryGetValue(argument.Name, out BodyProgramRuntimeValue? value)) { if (argument.ResolvedAtExecution) continue; throw new InvalidOperationException(); } if (!BodyProgramValidation.TryDecodeRuntimeValue(value, argument.Kind, out BodyProgramCanonicalValue? canonical) || !result.TryAdd(argument.Name, canonical!)) throw new InvalidOperationException(); } return new ReadOnlyDictionary<string, BodyProgramCanonicalValue>(result); }
    private static void ValidateBindings(ActionProgramCandidateNode node, IReadOnlyDictionary<string, ActionProgramCandidateNode> nodes, BodyProgramActionCatalog catalog, List<BodyProgramDiagnostic> diagnostics) { if (!catalog.TryGetAction(node.ActionId, out BodyProgramActionDescriptor? consumerAction)) { diagnostics.Add(Error(Named("invalid_binding", node.ActionId), node.NodeId, "/nodes", "a published action id", node.ActionId)); return; } foreach ((string argument, ActionProgramBinding binding) in node.Bindings) { BodyProgramArgumentDescriptor? consumerArgument = consumerAction!.Arguments.SingleOrDefault(item => item.Name == argument); if (binding is null || !nodes.TryGetValue(binding.ProducerNodeId, out ActionProgramCandidateNode? producer) || !node.DependsOn.Contains(binding.ProducerNodeId, StringComparer.Ordinal) || !catalog.TryGetAction(producer.ActionId, out BodyProgramActionDescriptor? producerAction) || consumerArgument is null || !producerAction!.OutputFacts.Any(fact => fact.Name == binding.FactName && fact.Kind == consumerArgument.Kind)) diagnostics.Add(Error(Named("invalid_binding", node.ActionId), node.NodeId, "/nodes", $"binding '{argument}' <- '{binding?.ProducerNodeId}'.'{binding?.FactName}' is not satisfied by '{node.ActionId}'", BodyProgramFailedPrecondition.ArgumentShape, string.Join(",", consumerAction!.Arguments.Select(item => item.Name)), $"{argument}<={binding?.FactName}")); } }
    /// <summary>
    /// Refuses a candidate whose nodes claim a shared resource without being ordered either way. The rule is
    /// <see cref="BodyProgramGraphRules.UnorderedClaimPairs"/> - the same declaration the journal validator applies to a
    /// document - and this reader owns only what a WIRE refusal says: the code names the action it cannot order, and the
    /// node field names that node.
    /// </summary>
    private static void ValidateResourceConflicts(IReadOnlyList<BodyProgramGraphNode> graph, IReadOnlyDictionary<string, ActionProgramCandidateNode> nodes, List<BodyProgramDiagnostic> diagnostics)
    {
        foreach ((BodyProgramGraphNode first, BodyProgramGraphNode second) in BodyProgramGraphRules.UnorderedClaimPairs(graph))
        {
            string actionId = nodes[second.NodeId].ActionId;
            diagnostics.Add(Error(Named("resource_conflict", actionId), second.NodeId, "/nodes", $"'{actionId}' claims the same resource as '{nodes[first.NodeId].ActionId}' without being ordered with it; order them with dependsOn (a consuming edge) or orderedAfter (ordering only) to group them in one program."));
        }
    }
    private static IReadOnlyDictionary<string, string> DeriveClaims(BodyProgramActionCatalog catalog, string actionId, BridgeScope scope) => DeriveClaims(catalog.TryGetAction(actionId, out BodyProgramActionDescriptor? found) ? found! : throw new InvalidOperationException(), scope);
    private static IReadOnlyDictionary<string, string> DeriveClaims(BodyProgramActionDescriptor action, BridgeScope scope) { Dictionary<string, string> claims = new(StringComparer.Ordinal); foreach (BodyProgramResourceTemplateClaim claim in action.ResourceTemplate) if (!claims.TryAdd(claim.Key, claim.Value switch { BodyProgramResourceTemplateValue.ScopePlayer => scope.PlayerId, BodyProgramResourceTemplateValue.ActionId => action.ActionId, BodyProgramResourceTemplateValue.ToolAnyUpgrade or BodyProgramResourceTemplateValue.ToolBasicOnly => claim.Key, _ => throw new InvalidOperationException() })) throw new InvalidOperationException(); return new ReadOnlyDictionary<string, string>(claims); }
    private static ActionProgramCandidate Canonicalize(ActionProgramCandidate candidate) => new(candidate.ProgramId, Array.AsReadOnly(candidate.Nodes.OrderBy(node => node.NodeId, StringComparer.Ordinal).Select(node => new ActionProgramCandidateNode(node.NodeId, node.ActionId, BodyProgramValidation.FreezeMap(node.Arguments), Array.AsReadOnly(node.DependsOn.OrderBy(id => id, StringComparer.Ordinal).ToArray()), BodyProgramValidation.FreezeMap(node.Bindings))
    {
        OrderedAfter = Array.AsReadOnly(node.OrderedAfter.OrderBy(id => id, StringComparer.Ordinal).ToArray()),
    }).ToArray()))
    {
        Priority = candidate.Priority,
    };
    private static BodyProgramDiagnostic Error(string code, string? node, string path) => new(BodyProgramDiagnosticSeverity.Error, code, node, path, code, PreconditionForCode(code));
    private static BodyProgramDiagnostic Error(string code, string? node, string path, string message) => new(BodyProgramDiagnosticSeverity.Error, code, node, path, message, PreconditionForCode(code));
    private static BodyProgramDiagnostic Error(string code, string? node, string path, string expected, string actual) =>
        new(BodyProgramDiagnosticSeverity.Error, code, node, path, $"{code}: expected {expected}, actual {actual}.", PreconditionForCode(code), expected, actual);
    private static BodyProgramDiagnostic Error(string code, string? node, string path, string message, string failedPrecondition, string expected, string actual) =>
        new(BodyProgramDiagnosticSeverity.Error, code, node, path, message, failedPrecondition, expected, actual);
    /// <summary>
    /// The precondition a reason code names, for the refusals that carry a bespoke message rather than the
    /// expected/actual pair. Keeping it a single switch means a new code cannot be added without deciding - once,
    /// here - which precondition it names.
    /// </summary>
    internal static string PreconditionForCode(string code) => code switch
    {
        "invalid_node" or "invalid_program" => BodyProgramFailedPrecondition.ProgramShape,
        "authority_unavailable" or "policy_identity_invalid" or "policy_identity_stale" => BodyProgramFailedPrecondition.AuthorityState,
        "invalid_dependency" or "cycle" => BodyProgramFailedPrecondition.DependencyGraph,
        "invalid_binding" => BodyProgramFailedPrecondition.FactBinding,
        "resource_conflict" => BodyProgramFailedPrecondition.ResourceClaim,
        _ => code.StartsWith("unknown_action", StringComparison.Ordinal) ? BodyProgramFailedPrecondition.ActionRegistration
            : code.StartsWith("action_not_enabled", StringComparison.Ordinal) ? BodyProgramFailedPrecondition.LiveActionPolicy
            : code.StartsWith("invalid_arguments", StringComparison.Ordinal) ? BodyProgramFailedPrecondition.ArgumentShape
            : BodyProgramFailedPrecondition.ProgramShape,
    };

    /// <summary>
    /// Names the offending action inside the reason code. The wire accepts only `[a-z0-9_:-]` reason
    /// codes, so an action id outside that alphabet keeps the bare code and is named in the message
    /// alone: an unnameable diagnostic must never turn the whole submit result into a protocol error.
    /// </summary>
    private static string Named(string code, string actionId)
    {
        string named = $"{code}:{actionId}";
        return named.Length <= 128 && named.All(character => (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9') || character is '_' or ':' or '-') ? named : code;
    }
    private static BodyProgramVerificationReport Reject(BodyProgramActionCatalog catalog, List<BodyProgramDiagnostic> diagnostics, string? code = null, string? node = null, string path = "/", string? expected = null, string? actual = null) { if (code is not null) diagnostics.Add(new BodyProgramDiagnostic(BodyProgramDiagnosticSeverity.Error, code, node, path, code, PreconditionForCode(code), expected, actual)); return new(false, catalog.Revision, null, Array.AsReadOnly(diagnostics.OrderBy(diagnostic => diagnostic.Path, StringComparer.Ordinal).ThenBy(diagnostic => diagnostic.Code, StringComparer.Ordinal).Take(64).ToArray())); }
}

internal static class BodyProgramCanonical
{
    internal static bool CandidateEquals(ActionProgramCandidate left, ActionProgramCandidate right) => left.ProgramId == right.ProgramId && left.Priority == right.Priority && left.Nodes.Count == right.Nodes.Count && left.Nodes.Zip(right.Nodes).All(pair => pair.First.NodeId == pair.Second.NodeId && pair.First.ActionId == pair.Second.ActionId && RuntimeMapsEqual(pair.First.Arguments, pair.Second.Arguments) && pair.First.DependsOn.SequenceEqual(pair.Second.DependsOn) && pair.First.OrderedAfter.SequenceEqual(pair.Second.OrderedAfter) && pair.First.Bindings.OrderBy(item => item.Key).SequenceEqual(pair.Second.Bindings.OrderBy(item => item.Key)));
    internal static bool RuntimeMapsEqual(IReadOnlyDictionary<string, BodyProgramRuntimeValue> left, IReadOnlyDictionary<string, BodyProgramRuntimeValue> right) => left.Count == right.Count && left.All(pair => right.TryGetValue(pair.Key, out BodyProgramRuntimeValue? other) && pair.Value == other);
    internal static bool CanonicalMapsEqual(IReadOnlyDictionary<string, BodyProgramCanonicalValue> left, IReadOnlyDictionary<string, BodyProgramCanonicalValue> right) => left.Count == right.Count && left.All(pair => right.TryGetValue(pair.Key, out BodyProgramCanonicalValue? other) && pair.Value == other);
    internal static bool StringMapsEqual(IReadOnlyDictionary<string, string> left, IReadOnlyDictionary<string, string> right) => left.Count == right.Count && left.All(pair => right.TryGetValue(pair.Key, out string? other) && pair.Value == other);
}

public static class ActionProgramCandidateCodec
{
    public static bool TryDecode(string json, out ActionProgramCandidate? candidate, out string reason)
    {
        candidate = null; reason = "invalid_candidate";
        if (string.IsNullOrEmpty(json)) return false;
        try
        {
            using JsonDocument document = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 16 });
            JsonElement root = document.RootElement;
            if (!NoDuplicateKeys(root, 0) || !ExactOrOptional(root, new[] { "programId", "nodes" }, new[] { "priority", "clearPathKinds" }) || root.GetProperty("programId").ValueKind != JsonValueKind.String || root.GetProperty("nodes").ValueKind != JsonValueKind.Array || root.GetProperty("nodes").GetArrayLength() is < 1 or > BodyProgramValidation.MaximumNodes) return false;
            string? clearPathKinds = null;
            if (root.TryGetProperty("clearPathKinds", out JsonElement clearPathKindsEl) && clearPathKindsEl.ValueKind != JsonValueKind.Null)
            {
                if (clearPathKindsEl.ValueKind != JsonValueKind.String) return false;
                clearPathKinds = clearPathKindsEl.GetString();
                if (clearPathKinds is null || !PathClearancePolicy.TryParseAllowedOccupants(clearPathKinds, out _, out _)) return false;
            }
            BodyProgramPriority priority = BodyProgramPriority.Normal;
            if (root.TryGetProperty("priority", out JsonElement priorityEl))
            {
                if (priorityEl.ValueKind == JsonValueKind.String)
                {
                    priority = priorityEl.GetString() switch
                    {
                        "background" => BodyProgramPriority.Background,
                        "normal" => BodyProgramPriority.Normal,
                        "foreground" => BodyProgramPriority.Foreground,
                        _ => (BodyProgramPriority)(-1),
                    };
                }
                else if (priorityEl.ValueKind == JsonValueKind.Number && priorityEl.TryGetInt32(out int rawPriority))
                {
                    priority = (BodyProgramPriority)rawPriority;
                }
                else
                {
                    return false;
                }
                if (!Enum.IsDefined(priority)) return false;
            }
            List<ActionProgramCandidateNode> nodes = new();
            foreach (JsonElement node in root.GetProperty("nodes").EnumerateArray())
            {
                if (!ExactOrOptional(node, new[] { "nodeId", "actionId", "arguments", "dependsOn", "bindings" }, new[] { "orderedAfter" }) || node.GetProperty("nodeId").ValueKind != JsonValueKind.String || node.GetProperty("actionId").ValueKind != JsonValueKind.String || !ReadRuntimeMap(node.GetProperty("arguments"), out IReadOnlyDictionary<string, BodyProgramRuntimeValue>? arguments) || !ReadStringList(node.GetProperty("dependsOn"), out IReadOnlyList<string>? dependsOn) || !ReadBindings(node.GetProperty("bindings"), out IReadOnlyDictionary<string, ActionProgramBinding>? bindings)) return false;
                nodes.Add(new ActionProgramCandidateNode(node.GetProperty("nodeId").GetString()!, node.GetProperty("actionId").GetString()!, arguments!, dependsOn!, bindings!)
                {
                    OrderedAfter = node.TryGetProperty("orderedAfter", out JsonElement orderedAfter) && ReadStringList(orderedAfter, out IReadOnlyList<string>? read) && read is not null ? read : Array.Empty<string>(),
                });
            }
            candidate = new ActionProgramCandidate(root.GetProperty("programId").GetString()!, Array.AsReadOnly(nodes.ToArray()))
            {
                Priority = priority,
                ClearPathKinds = clearPathKinds,
            };
            return true;
        }
        catch (JsonException) { return false; }
    }
    private static bool ReadRuntimeMap(JsonElement value, out IReadOnlyDictionary<string, BodyProgramRuntimeValue>? map)
    {
        map = null; if (value.ValueKind != JsonValueKind.Object || value.EnumerateObject().Count() > 32) return false;
        Dictionary<string, BodyProgramRuntimeValue> result = new(StringComparer.Ordinal);
        foreach (JsonProperty property in value.EnumerateObject())
        {
            if (!BodyProgramValidation.IsIdentifier(property.Name) || property.Value.ValueKind != JsonValueKind.Object || !property.Value.TryGetProperty("type", out JsonElement type) || type.ValueKind != JsonValueKind.String) return false;
            string token = type.GetString()!;
            BodyProgramRuntimeValue item;
            if (token == "destination_selector")
            {
                if (!Exact(property.Value, "type", "destination") || !ReadSelector(property.Value.GetProperty("destination"), out BodyProgramDestinationSelector? selector)) return false;
                item = new(token, null, selector);
            }
            else
            {
                if (!Exact(property.Value, "type", "canonicalValue") || property.Value.GetProperty("canonicalValue").ValueKind != JsonValueKind.String) return false;
                item = new(token, property.Value.GetProperty("canonicalValue").GetString());
            }
            if (!result.TryAdd(property.Name, item)) return false;
        }
        map = new ReadOnlyDictionary<string, BodyProgramRuntimeValue>(result); return true;
    }
    private static bool ReadSelector(JsonElement value, out BodyProgramDestinationSelector? selector)
    {
        selector = BodyProgramValidation.TryReadSelectorShape(value, out string? kind, out string? label, out string? reference)
            ? BodyProgramValidation.SelectorFromShape(kind, label, reference)
            : null;
        if (selector is not null && !BodyProgramValidation.IsValidSelector(selector)) selector = null;
        return selector is not null;
    }
    private static bool ReadStringList(JsonElement value, out IReadOnlyList<string>? values) { values = null; if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() > 8) return false; List<string> result = new(); foreach (JsonElement item in value.EnumerateArray()) if (item.ValueKind != JsonValueKind.String || !BodyProgramValidation.IsIdentifier(item.GetString())) return false; else result.Add(item.GetString()!); values = Array.AsReadOnly(result.ToArray()); return true; }
    private static bool ReadBindings(JsonElement value, out IReadOnlyDictionary<string, ActionProgramBinding>? bindings) { bindings = null; if (value.ValueKind != JsonValueKind.Object || value.EnumerateObject().Count() > 32) return false; Dictionary<string, ActionProgramBinding> result = new(StringComparer.Ordinal); foreach (JsonProperty property in value.EnumerateObject()) { if (!BodyProgramValidation.IsIdentifier(property.Name) || !Exact(property.Value, "producerNodeId", "factName") || property.Value.GetProperty("producerNodeId").ValueKind != JsonValueKind.String || property.Value.GetProperty("factName").ValueKind != JsonValueKind.String || !result.TryAdd(property.Name, new(property.Value.GetProperty("producerNodeId").GetString()!, property.Value.GetProperty("factName").GetString()!))) return false; } bindings = new ReadOnlyDictionary<string, ActionProgramBinding>(result); return true; }
    private static bool NoDuplicateKeys(JsonElement value, int depth) { if (depth > 16) return false; if (value.ValueKind == JsonValueKind.Array) return value.EnumerateArray().All(item => NoDuplicateKeys(item, depth + 1)); if (value.ValueKind != JsonValueKind.Object) return true; JsonProperty[] properties = value.EnumerateObject().ToArray(); return properties.Select(property => property.Name).Distinct(StringComparer.Ordinal).Count() == properties.Length && properties.All(property => NoDuplicateKeys(property.Value, depth + 1)); }
    /// <summary>The node shape's exactness rule with its one optional key, from the same declaration the wire decoder uses.</summary>
    private static bool ExactOrOptional(JsonElement value, string[] required, string[] optional) => BridgeProtocol.HasExactPropertiesOrOptional(value, required, optional);
    private static bool Exact(JsonElement value, params string[] names) => value.ValueKind == JsonValueKind.Object && value.EnumerateObject().Count() == names.Length && value.EnumerateObject().Select(property => property.Name).Distinct(StringComparer.Ordinal).Count() == names.Length && value.EnumerateObject().All(property => names.Contains(property.Name, StringComparer.Ordinal));
}
