using System.Collections.ObjectModel;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew.Core.BodyPrograms;

/// <summary>Opaque projection of the Mod publication identity and its independent capability revision.</summary>
public sealed record BodyProgramPolicyIdentity(string Value, long CapabilityRevision)
{
    [JsonIgnore]
    public bool IsValid => BodyProgramValidation.IsOpaquePolicyValue(this.Value) && this.CapabilityRevision >= 0;
}

#pragma warning disable CA1720 // Wire-level scalar-kind tokens intentionally name JSON scalar types.
public enum BodyProgramArgumentKind { Integer = 1, String = 2, Boolean = 3, DestinationSelector = 4, DestinationArrival = 5 }
#pragma warning restore CA1720
public sealed record BodyProgramArgumentDescriptor(string Name, BodyProgramArgumentKind Kind, bool ResolvedAtExecution = false);
public sealed record BodyProgramFactDescriptor(string Name, BodyProgramArgumentKind Kind);
/// <summary>
/// What a <see cref="BodyProgramResourceTemplateClaim"/> materializes to. <see cref="ToolAnyUpgrade"/> and
/// <see cref="ToolBasicOnly"/> are the upgrade-level half of a `tool:&lt;category&gt;` claim: the category is in the
/// claim KEY (the resource identity the journal conflicts on), the level requirement is here.
/// </summary>
public enum BodyProgramResourceTemplateValue { ScopePlayer = 1, ActionId = 2, ToolAnyUpgrade = 3, ToolBasicOnly = 4 }
public sealed record BodyProgramResourceTemplateClaim(string Key, BodyProgramResourceTemplateValue Value);

/// <summary>Mod registration projection used to verify candidates; it is the only action membership source for this Core slice.</summary>
/// <summary>Canonical descriptor metadata retained opaquely by the Body Program catalog.</summary>
public sealed record BodyProgramActionMetadata(string Lifecycle, string OperationKind, string Effect, string Postcondition);

/// <summary>
/// Mod-owned action descriptor. <see cref="WatchdogMs"/> is the descriptor-owned
/// static execution budget for ordinary short actions; the Mod derives a fresh
/// absolute deadline from it at admission time. Agent-authored candidates never
/// carry a clock field (watchdog governing authority; see open-gameplay-release).
/// </summary>
public sealed record BodyProgramActionDescriptor(string ActionId, int IdentityVersion, IReadOnlyList<BodyProgramArgumentDescriptor> Arguments,
    IReadOnlyList<BodyProgramFactDescriptor> OutputFacts, IReadOnlyList<BodyProgramResourceTemplateClaim> ResourceTemplate,
    BodyProgramActionMetadata? Metadata = null, long WatchdogMs = 60000);

public sealed class BodyProgramActionCatalog
{
    private readonly IReadOnlyDictionary<string, BodyProgramActionDescriptor> actions;
    public BodyProgramActionCatalog(long revision, IEnumerable<BodyProgramActionDescriptor> actions)
    {
        if (revision < 0 || actions is null) throw new ArgumentException("Catalog is malformed.");
        Dictionary<string, BodyProgramActionDescriptor> copied = new(StringComparer.Ordinal);
        foreach (BodyProgramActionDescriptor action in actions)
            if (!BodyProgramValidation.IsValidActionDescriptor(action) || !copied.TryAdd(action.ActionId, BodyProgramValidation.FreezeActionDescriptor(action)))
                throw new ArgumentException("Catalog contains an invalid action descriptor.", nameof(actions));
        this.Revision = revision;
        this.actions = new ReadOnlyDictionary<string, BodyProgramActionDescriptor>(copied);
    }
    public long Revision { get; }
    public bool TryGetAction(string actionId, out BodyProgramActionDescriptor? action) => this.actions.TryGetValue(actionId, out action);
}

public sealed record BodyProgramDestinationSelector(
    string Kind,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Label,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Ref);
public sealed record BodyProgramArrivalDestination(
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Label,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ContextLabel,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Ref = null);
public sealed record BodyProgramDestinationArrival(string Reason, BodyProgramArrivalDestination Destination);

/// <summary>Exact Host value. Scalar values retain canonicalValue; typed values retain their object payload.</summary>
public sealed record BodyProgramRuntimeValue(
    string Type,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? CanonicalValue = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] BodyProgramDestinationSelector? Destination = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] BodyProgramDestinationArrival? Arrival = null);
/// <summary>Mod-owned canonical value, produced only after descriptor-aware decoding.</summary>
public sealed record BodyProgramCanonicalValue(
    BodyProgramArgumentKind Kind,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? CanonicalValue = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] BodyProgramDestinationSelector? Destination = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] BodyProgramDestinationArrival? Arrival = null);

public enum BodyProgramPriority
{
    Background = 0,
    Normal = 1,
    Foreground = 2,
}

/// <summary>Strict Host transport candidate. Program-level deadline and resources are deliberately absent from the frozen wire contract.</summary>
public sealed record ActionProgramCandidate(
    string ProgramId,
    IReadOnlyList<ActionProgramCandidateNode> Nodes,
    BodyProgramPriority Priority = BodyProgramPriority.Normal,
    string? ClearPathKinds = null);
public sealed record ActionProgramCandidateNode(string NodeId, string ActionId, IReadOnlyDictionary<string, BodyProgramRuntimeValue> Arguments,
    IReadOnlyList<string> DependsOn, IReadOnlyDictionary<string, ActionProgramBinding> Bindings)
{
    /// <summary>
    /// Predecessors this node must wait for WITHOUT consuming anything from them: it does not start before they are
    /// terminal, and it is NOT skipped when one of them fails.
    ///
    /// <para>
    /// <see cref="DependsOn"/> carried both meanings alone, and every published action claims <c>embodied_actor</c>, so the
    /// claim-ordering rule forced two independent steps into a chain - which made the second a dependent that a failure of
    /// the first skipped. Absent is the older meaning exactly (no ordering-only edges existed), so a 5-key node is not
    /// reinterpreted; present, this edge orders without feeding.
    /// </para>
    /// </summary>
    public IReadOnlyList<string> OrderedAfter { get; init; } = Array.Empty<string>();
}
public sealed record ActionProgramBinding(string ProducerNodeId, string FactName);

public enum BodyProgramDiagnosticSeverity { Error = 1 }

/// <summary>
/// The failed precondition named by a refusal, in the same vocabulary the argument refusals already use. One spelling per
/// concept, because a caller that has to match several spellings of "the tool is not equipped" cannot act on either.
/// </summary>
public static class BodyProgramFailedPrecondition
{
    /// <summary>The submission itself is malformed (program identity, node count, node identity or shape).</summary>
    public const string ProgramShape = "program_shape";
    /// <summary>The node names an action that no published/live-verified execution registration projects.</summary>
    public const string ActionRegistration = "action_registration";
    /// <summary>The action is registered but the live action policy on this snapshot does not enable it.</summary>
    public const string LiveActionPolicy = "live_action_policy";
    /// <summary>The node's declared arguments do not match the descriptor's own argument contract.</summary>
    public const string ArgumentShape = "argument_shape";
    /// <summary>The dependency graph is malformed (duplicate/unknown/self edge, or a cycle).</summary>
    public const string DependencyGraph = "dependency_graph";
    /// <summary>A declared fact binding cannot be resolved to a producer fact of the claimed kind.</summary>
    public const string FactBinding = "fact_binding";
    /// <summary>Two nodes claim the same resource without depending on each other.</summary>
    public const string ResourceClaim = "resource_claim";
    /// <summary>The authority's journal or policy identity cannot accept this submission.</summary>
    public const string AuthorityState = "authority_state";
}

/// <summary>
/// One preflight refusal. <see cref="Code"/> is the machine reason code (already the one the wire carries) and
/// <see cref="NodeId"/> is the node it names; the last three fields are the cause, in the same spirit as the argument
/// refusals: WHICH precondition failed, what was expected, and what was actually observed. A refusal that leaves these
/// null is a refusal a caller can only guess about, which is the defect this shape exists to close.
/// </summary>
public sealed record BodyProgramDiagnostic(
    BodyProgramDiagnosticSeverity Severity,
    string Code,
    string? NodeId,
    string Path,
    string Message,
    string? FailedPrecondition = null,
    string? Expected = null,
    string? Actual = null)
{
    /// <summary>
    /// The canonical, machine-parseable rendering of the cause that rides INSIDE the wire's existing `message`
    /// field. It is a separate method, not a second field, because `BridgeBodyProgramDiagnostic` has an exact-key
    /// boundary that both sides validate: adding keys would make every refusal unreadable to a reader that predates
    /// them. So the cause is rendered the way the argument refusals already render theirs (`missing [...]` lives in
    /// the message too), and `expected=`/`actual=` remain greppable without a schema change.
    /// </summary>
    public string WireMessage => this.FailedPrecondition is null
        ? this.Message
        : $"{this.Message} failed_precondition={this.FailedPrecondition} expected={this.Expected ?? "unspecified"} actual={this.Actual ?? "unspecified"}";
}
public sealed record BodyProgramVerificationReport(bool Accepted, long CatalogRevision, ActionProgramCandidate? CanonicalProgram, IReadOnlyList<BodyProgramDiagnostic> Diagnostics);
public enum BodyProgramSubmitCode { Accepted, Rejected, Idempotent, Conflict, PersistenceFailure, Quarantined }
public sealed record BodyProgramSubmitResult(BodyProgramSubmitCode Code, BodyProgramVerificationReport Verification, BodyProgramStatusSnapshot? Snapshot);

public enum BodyProgramState { Active = 1, Succeeded = 2, Failed = 3, Cancelled = 4, RecoveryRequired = 5, Quarantined = 6 }
public enum BodyProgramNodeState
    {
        Pending = 1,
        AwaitingHostAdmission = 2,
        HostAdmitted = 3,
        Running = 4,
        Succeeded = 5,
        Failed = 6,
        Cancelled = 7,
        RecoveryRequired = 8,
        Rejected = 9,
        SkippedDependency = 10,
        /// <summary>
        /// Dispatched, and its outcome can never be determined. Terminal, durable value 11 (ADR-006 amendment).
        ///
        /// Why it exists: a node whose outcome cannot be determined is settled as RecoveryRequired, which makes the whole
        /// authority non-mutable - every later submission for that save answered Quarantined/authority_unavailable, for ever,
        /// with no path out. The settlement states ignorance honestly, but ignorance must not be a life sentence. This state
        /// records "this WAS dispatched (attempt and binding retained) and the truth will never be known", so the program can
        /// end as Failed and the save scope becomes writable again.
        /// </summary>
        Abandoned = 11,
        /// <summary>
        /// Dispatched, settled, and did PART of what it was asked - some of its rows/parts happened and some did not.
        /// Terminal, durable value 12 (ADR-006 amendment).
        ///
        /// Why it exists: a `for_each` node decides each row on its own, and the node's terminal state is the verdict the
        /// graph, the settlement digest and the model read. Reporting a 60-tile pass with 58 tiles worked as `Succeeded`
        /// is a lie the row table would contradict, and reporting it as `Failed` is a lie in the other direction: the
        /// measured consequence was that the companion concluded "batch loops are unreliable, write one tile at a time".
        /// This state is the honest middle, so a node with ANY effect keeps the proof of that effect and still names why
        /// the rest did not happen - which is impossible in either neighbour: `Succeeded` may carry no reason at all and
        /// `Failed` may carry no proof (`:163`, `:175`).
        /// </summary>
        PartiallySucceeded = 12,
        /// <summary>
        /// Never attempted, and never will be: the PROGRAMME was abandoned, not a dependency of this node.
        ///
        /// Why it exists: `round85`'s `plan_180` abandoned `n03` (a dispatch 659 s past its own deadline) and closed
        /// `n04..n06` - three independent tiles, tied to it by `orderedAfter` alone - as `SkippedDependency`. The skips
        /// were REQUIRED (`Pending` leaves the programme executable), so the defect was the WORD: it said a dependency
        /// had failed, and the plan's answer then blamed three tiles for one stale dispatch. Two facts may not share one
        /// code, so the programme's abandonment gets its own. The shape is a skip's - no attempt, no binding, no proof,
        /// no code - so nothing downstream can read it as a failure that happened, and `TryAbandonProgram` is its only
        /// writer.
        /// </summary>
        SkippedProgramAbandoned = 13,
    }
public enum BodyProgramNodeOutcome { Succeeded = 1, Failed = 2, Cancelled = 3, Uncertain = 4, PartiallySucceeded = 5 }
public enum BodyProgramClaimOwnershipState { NotAcquired = 1, Acquired = 2, Released = 3 }

/// <summary>Immutable action dispatch lineage, bound to one exact accepted node attempt.</summary>
public sealed record NodeExecutionBinding(string ProgramId, string NodeId, int NodeAttempt, string RequestId, string IdempotencyKey, string ExecutionId);

/// <summary>
/// Which programme node an execution belongs to, as this journal states it.
///
/// <para>
/// THE JOURNAL IS THE ONLY LAYER THAT CAN SAY IT. <see cref="NodeExecutionBinding"/> is minted at the admission boundary
/// and kept on the node for the node's whole life, so "which plan asked for this execution" is a durable fact here and
/// nowhere else. Everything downstream carried only an `executionId`, so a consumer that needed to know whether a
/// `succeeded` receipt was a STEP of a programme or a LONE outcome had to infer it from what happened to be running - and
/// that inference is what opened 57, 79 and 82 turns in `round57`, `round59` and `round62` against 224 dispatches.
/// </para>
/// <para>
/// THE THIRD MEMBER IS THE POINT. <see cref="Standalone"/> and <see cref="OfNode"/> are COMPLETE statements - this journal
/// read the whole document and knows. <see cref="Unattributed"/> says it could not answer, and it exists so that condition
/// is NAMED by the reader (`unattributed_execution:&lt;id&gt;`) instead of being spelled as an absent field that the
/// reader resolves for itself.
/// </para>
/// </summary>
public sealed record BodyProgramExecutionOrigin(BodyProgramExecutionOriginKind Kind, string? ProgramId, string? NodeId)
{
    /// <summary>One exact node attempt owns this execution.</summary>
    public static BodyProgramExecutionOrigin OfNode(string programId, string nodeId) =>
        new(BodyProgramExecutionOriginKind.Node, programId, nodeId);

    /// <summary>No node owns this execution: a flat action, and a statement the journal is able to make.</summary>
    public static BodyProgramExecutionOrigin Standalone { get; } = new(BodyProgramExecutionOriginKind.Standalone, null, null);

    /// <summary>This journal cannot answer. A named defect, never an absence a reader resolves by itself.</summary>
    public static BodyProgramExecutionOrigin Unattributed { get; } = new(BodyProgramExecutionOriginKind.Unattributed, null, null);
}

public enum BodyProgramExecutionOriginKind { Node = 1, Standalone = 2, Unattributed = 3 }
/// <summary>
/// Action-owned terminal input. Successful results require receipt, evidence, and postcondition verification projections.
///
/// <para>
/// <see cref="FailureCode"/> is the receipt's own `ReasonCode` for a terminal that did NOT succeed - `door_out_of_range`,
/// `player_not_actionable`, `stamina_depleted`. It is deliberately NOT <see cref="Evidence"/>: ADR-006 defines evidence as
/// the projection component that licenses `succeeded` (`:175`), so a node that claims no effect must not carry it. The
/// reason is a third, disjoint statement ("why nothing happened") and lives in its own field, exactly as the ADR already
/// decided for `Rejected`/`RejectionCode` (`:163`, "the code is not free-form text").
/// </para>
/// </summary>
public sealed record BodyProgramTerminalResult(NodeExecutionBinding Execution, BodyProgramNodeOutcome Outcome, IReadOnlyList<RuntimeFact>? Facts,
    string? ReceiptId, string? Evidence, string? PostconditionVerification)
{
    /// <summary>
    /// The receipt's own `ReasonCode` for a terminal that did NOT succeed, written by name beside
    /// <see cref="Hint"/> and <see cref="RefusalDetail"/>.
    ///
    /// <para>
    /// THREE ADJACENT STRINGS THAT MEAN THREE DIFFERENT THINGS, which is why none of them is a positional parameter any
    /// more: `reasonCode`, `hint` and `evidence` were the seventh, eighth and ninth arguments of every settlement, so a
    /// swapped pair compiled and read as a fact, and a writer could hand a detail past a scan of the named writes. A named
    /// write is the shape a bound can be checked at (`RefusalDetailWriterPopulationGateTests`).
    /// </para>
    /// </summary>
    public string? FailureCode { get; init; }

    /// <summary>
    /// Where the caller can act, in the field the journal stores as <see cref="BodyProgramJournalNode.Hint"/>.
    /// </summary>
    public string? Hint { get; init; }

    /// <summary>
    /// The receipt's own <see cref="LocalExecutionReceipt.Evidence"/> for a terminal that did NOT succeed, carried into
    /// <see cref="BodyProgramJournalNode.RefusalDetail"/> instead of into <see cref="Evidence"/>.
    ///
    /// The two fields hold the same string on the same receipt and must not be confused: `Evidence` licenses `Succeeded`
    /// (ADR-006 `:175`) and is therefore refused on every other outcome by <c>TryComplete</c>, while this one is the reason
    /// detail a caller reads and is legal exactly there. A writer passes it through
    /// <see cref="BodyProgramValidation.BoundRefusalDetail"/>: the journal refuses a longer detail, and a refusal it refuses
    /// is settled as RecoveryRequired instead of settling as the refusal it is.
    /// </summary>
    public string? RefusalDetail { get; init; }

    /// <summary>
    /// The family this node's work consumed, typed - the value its own clause was minted from, carried beside the strings
    /// instead of only inside them.
    ///
    /// <para>
    /// The clause (`;chore=&lt;family&gt;`) already rides <see cref="Evidence"/>, and a READER had to find it by scanning
    /// that string: `host/src/fact-brief.ts` did exactly that with `indexOf`, so a space or a reordered pair turned a
    /// finished chore into `未测`. This field is the same family in a shape no separator can break, and it is what lets
    /// that parser be deleted rather than mended. Both forms come from ONE value at the settlement
    /// (<see cref="Core.Policy.FarmhandActionCatalog.ChoreFamilyOf"/> or `PassChoreFamily`), and the string form keeps
    /// working for every reader that still reads it.
    /// </para>
    /// </summary>
    public string? Chore { get; init; }

    /// <summary>
    /// The addresses this terminal proved the world reading no longer describes, typed.
    ///
    /// <para>
    /// A row's own opaque id, or - for a row addressed only by where it stands - its tile, both in the spelling
    /// <see cref="BodyProgramValidation.IsEvictedAddress"/> admits. The reader this exists for
    /// (`host/src/fact-brief.ts#provedGoneTargets`) stops offering such a row, and it used to learn this by splitting the
    /// receipt's `key=val;` detail on `;` and reading `target=`/`expected=`/`removed=`/`changed=`. A space, a reorder or a
    /// renamed key turned a finished removal into "nothing was proved" without saying anything, so the row the companion
    /// had just taken out was offered as work again (`round78`'s four wasted `rock_source_gone`, `round80`'s 54
    /// `soil_already_tilled`).
    /// </para>
    /// </summary>
    public IReadOnlyList<string>? Evicted { get; init; }

    /// <summary>
    /// The action-owned receipt's <c>ReasonCode</c> when the node proved an effect (<c>Succeeded</c>/<c>PartiallySucceeded</c>),
    /// omitted otherwise.
    /// </summary>
    public string? ReceiptReasonCode { get; init; }
}

public sealed record VerifiedBodyProgramNode(string NodeId, string ActionId, IReadOnlyDictionary<string, BodyProgramCanonicalValue> CanonicalArguments,
    IReadOnlyList<string> DependsOn, IReadOnlyDictionary<string, ActionProgramBinding> Bindings, IReadOnlyDictionary<string, string> DerivedResourceClaims)
{
    /// <summary>
    /// The ordering-only predecessors of this node, persisted rather than derived.
    ///
    /// <para>
    /// The durable record is compared against a fresh candidate on every re-submission (<c>BodyProgramCanonical.
    /// CandidateEquals</c>), and `programId` is Host-chosen, so dropping this key would answer `Idempotent` for a
    /// different graph - or `Conflict` for the same one after a reload.
    /// </para>
    /// </summary>
    public IReadOnlyList<string> OrderedAfter { get; init; } = Array.Empty<string>();
}
public sealed record VerifiedBodyProgram(string ProgramId, long CatalogRevision, IReadOnlyList<VerifiedBodyProgramNode> Nodes)
{
    public BodyProgramPriority Priority { get; init; } = BodyProgramPriority.Normal;
}

/// <summary>Exact diagnostic projection for one accepted node attempt. Claim
/// ownership records the Mod-owned fresh-acquire (HostAdmitted) and release
/// (terminal settle) transitions; see OpenBodyProgramJournalAuthority.</summary>
public sealed record BodyProgramJournalNode(string NodeId, BodyProgramNodeState State, int NodeAttempt, int AdmissionAttempt, string? GrantId,
    NodeExecutionBinding? ExecutionBinding,
    IReadOnlyDictionary<string, BodyProgramCanonicalValue>? CanonicalBoundArguments = null,
    BodyProgramPolicyIdentity? AttemptPolicyIdentity = null,
    IReadOnlyDictionary<string, BodyProgramClaimOwnershipState>? ClaimOwnership = null,
    long? DerivedDeadlineMs = null,
    string? ReceiptId = null,
    string? Evidence = null,
    string? PostconditionVerification = null,
    string? RecoveryDiagnostic = null,
    string? RejectionCode = null,
    /// <summary>
    /// Why a dispatched node settled without succeeding, in the action-owned receipt's own vocabulary. Legal only on
    /// <see cref="BodyProgramNodeState.Failed"/> and <see cref="BodyProgramNodeState.Cancelled"/>; null everywhere else.
    /// This is a reason, never proof of an effect - `ReceiptId`, `Evidence` and `PostconditionVerification` stay absent on
    /// those states (ADR-006 `:163`, `:175`), which is what makes it safe to carry.
    /// </summary>
    string? FailureCode = null,
    /// <summary>
    /// Where the caller can actually go, when the reason is "the target is unreachable".
    ///
    /// <para>
    /// A hint, not evidence: it claims nothing happened, names no receipt and proves no effect, so ADR-006's ban on
    /// evidence for a failed node (`:163`, `:175`) does not reach it - the same footing as <see cref="FailureCode"/>,
    /// which is why it carries the same state restriction.
    /// </para>
    /// <para>
    /// Measured 2026-11-01 (`round21`): nine `move_to_tile` refusals in Mountain arrived at the model as a bare
    /// `{"failureCode":"no_native_path"}`. The Mod had already computed 284 bytes of reachability evidence per refusal and
    /// thrown it away at the success-only `Evidence` assignment, and the one field that would have ended the loop - the
    /// closest tile the actor can actually reach - was in that evidence. Counted in the model's own session file:
    /// `component_tiles` 0, `target_enclosed` 0, `route_exists_cardinal` 0, `no_native_path` 26. The companion re-aimed at
    /// nine different coordinates because nothing in its input distinguished them.
    /// </para>
    /// <para>
    /// Bounded by <see cref="BodyProgramValidation.MaximumNodeHintLength"/>: `closest=49,14;closest_distance=1` is 33
    /// characters, and the ceiling leaves room for a longer form without letting a free-form string become a payload.
    /// </para>
    string? Hint = null,
    /// <summary>
    /// WHY, in the refusing layer's own words - the part of <see cref="BodyProgramTerminalResult.Evidence"/> a caller needs
    /// and could not read, carried as a reason detail and NOT as proof of an effect.
    ///
    /// <para>
    /// Measured 2026-11-01 (`round41`): `shop_purchase` answered `shop_counter_out_of_reach` six times and the Mod's own
    /// receipt held `owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1`. The model received
    /// `{"reasonCode":"shop_counter_out_of_reach","actionId":"shop_purchase"}`, invented the world fact it needed, and
    /// retried. Across that round's 94 `program_status` replies, `evidence` and `detail` appeared zero times.
    /// </para>
    /// <para>
    /// ADR-006 (`:163`, `:175`) forbids EVIDENCE on a node that claims no effect, and this is deliberately not that: it
    /// proves nothing happened, names no receipt and verifies no postcondition - it says why nothing happened. It is legal
    /// exactly where a node settled without succeeding (`Failed`, `Cancelled`, and `Rejected`, whose deterministic veto
    /// names its reason in <see cref="RejectionCode"/> instead), which is the same set of states the ADR already refuses
    /// proof for.
    /// </para>
    /// <para>
    /// Bounded by <see cref="BodyProgramValidation.MaximumNodeRefusalDetailLength"/> on both the write and the read path, so
    /// a detail long enough to become a payload fails closed instead of reaching a model.
    /// </para>
    string? RefusalDetail = null,
    /// <summary>
    /// The family this node's work consumed, or null - the ONE value its `Evidence`'s `chore=` clause and
    /// <see cref="PostconditionVerification"/>'s pass clause were both minted from.
    ///
    /// <para>
    /// Legal exactly where the node PROVED an effect (`BodyProgramValidation.MayCarryProof`), the same states
    /// <see cref="Evidence"/> rides: a node that proved nothing finished no chore. Bounded by the journal's own identifier
    /// grammar (<see cref="BodyProgramValidation.IsIdentifier"/>), which is the alphabet a wire family key is made of.
    /// </para>
    /// </summary>
    string? Chore = null,
    /// <summary>
    /// The addresses this node's work proved the world reading no longer describes, or null - the journal's copy of
    /// <see cref="BodyProgramTerminalResult.Evicted"/>, and the one place a `for_each` pass unions its rows.
    ///
    /// <para>
    /// Legal exactly where the node PROVED an effect, for the same reason <see cref="Chore"/> is: a step that proved
    /// nothing took nothing out of the world. Each entry is an opaque row id or a tile, the union
    /// <see cref="BodyProgramValidation.IsEvictedAddress"/> admits - one address space, two spellings, because a row
    /// addressed by its own id and a row addressed only by where it stands are the same kind of address to the reader that
    /// subtracts them from a reading.
    /// </para>
    /// </summary>
    IReadOnlyList<string>? Evicted = null,
    /// <summary>
    /// The action-owned receipt's <c>ReasonCode</c> for a node that proved an effect, or null.
    /// </summary>
    string? ReceiptReasonCode = null);
public sealed record RuntimeFact(string ProgramId, string NodeId, int NodeAttempt, string FactName, IReadOnlyDictionary<string, BodyProgramCanonicalValue> Values);
public sealed record BodyProgramJournalProgram(VerifiedBodyProgram Program, BodyProgramState State, long StopEpoch, IReadOnlyList<BodyProgramJournalNode> Nodes, IReadOnlyList<RuntimeFact> Facts);

/// <summary>
/// One node's own work, kept BESIDE the durable journal node rather than inside it: the action it runs and the tile it
/// addressed.
///
/// <para>
/// Third instance of the same defect class as <see cref="BodyProgramJournalNode.FailureCode"/> and
/// <see cref="BodyProgramJournalNode.Hint"/>: the journal held the fact and the projection dropped it. Measured
/// 2026-11-08, a 48-minute run forked afterwards and asked what it had done answered "15 plan submissions, 0 tiles
/// tilled" against 143 submissions and ~20 tilled tiles. The action ids were in this journal the whole time; the only
/// program identity the model ever received was a `programId` inside an unprotected `plan_work` tool result, which a
/// context fold removes.
/// </para>
/// <para>
/// A SEPARATE row rather than three more fields on <see cref="BodyProgramJournalNode"/>: neither fact is journal state. The
/// action id lives on the program's compiled descriptor and the tile is a bounded reading of the canonical arguments the
/// Mod bound at admission, so copying them into the durable record would be a second spelling of facts the journal already
/// holds - and the persisted document would grow fields no writer ever sets.
/// </para>
/// </summary>
/// <param name="X">The tile's x, or null when this node's arguments name no tile. X and Y travel together or not at all.</param>
/// <param name="Y">The tile's y, beside <see cref="X"/>.</param>
public sealed record BodyProgramNodeWork(string NodeId, string ActionId, int? X, int? Y);
/// <summary>
/// Addressed event projection. CatalogRevision is persisted at the event, never guessed by an adapter.
///
/// <para>
/// <see cref="AtMs"/> is the moment the Mod appended this event, on the process's monotonic clock
/// (<see cref="BodyProgramJournalClock"/>) and NOT on the wall clock and NOT at the moment a Host read the frame: a
/// receipt that carried the reader's clock would measure the bridge instead of the game. It is therefore the moment the
/// native effect was DISPATCHED on a <c>native_dispatch</c> event and the moment it SETTLED on <c>node_completed</c> /
/// <c>node_settled</c>, which is what makes a node's execution time computable at all. Persisted with the event, so an
/// execution read back from the journal after a restart keeps its original stamp.
/// </para>
/// </summary>
public sealed record BodyProgramJournalEvent(long Cursor, string ProgramId, string Kind, long CatalogRevision, string? NodeId, int? NodeAttempt, long AtMs);
public sealed record BodyProgramJournalState(int SchemaVersion, BridgeScope Scope, BodyProgramPolicyIdentity PolicyIdentity, long EventHighWater,
    IReadOnlyList<BodyProgramJournalProgram> Programs, IReadOnlyList<BodyProgramJournalEvent> Events);
/// <summary>
/// One program as the journal reports it: its durable node records in <see cref="Nodes"/>, and one <see cref="Work"/> row per
/// node in the SAME order carrying what the durable record cannot say - which action the node runs, and which tile it
/// addressed.
/// </summary>
public sealed record BodyProgramStatusSnapshot(string ProgramId, BodyProgramState State, long CatalogRevision, long StopEpoch, long EventHighWater, IReadOnlyList<BodyProgramJournalNode> Nodes, IReadOnlyList<BodyProgramNodeWork> Work);
public enum BodyProgramQueryCode { Found, NotFound, InvalidInput }

/// <summary>
/// One `program_status` answer: by id (<see cref="Snapshot"/>) or, when the caller named no id, the journal's newest
/// programs (<see cref="Programs"/>).
///
/// <para>
/// <see cref="ProgramCount"/> is the journal's TOTAL program count on both paths, so a bounded page can be reported as
/// "read 8 of 143" instead of reading as an empty history. An absent id is not a second source of truth: it is the same
/// journal answering the only question a caller can still ask after a context fold, when it holds no id to name.
/// </para>
/// </summary>
public sealed record BodyProgramStatusResult(BodyProgramQueryCode Code, BodyProgramStatusSnapshot? Snapshot,
    IReadOnlyList<BodyProgramStatusSnapshot>? Programs = null, int ProgramCount = 0);
public sealed record BodyProgramEventsResult(string ProgramId, BodyProgramQueryCode Code, IReadOnlyList<BodyProgramJournalEvent> Events, long NextCursor, long HighWater);

public sealed record NodeAdmissionChallenge(string ProgramId, string NodeId, int NodeAttempt, int AdmissionAttempt, long StopEpoch, long CatalogRevision,
    BodyProgramPolicyIdentity PolicyIdentity, string ActionId, IReadOnlyDictionary<string, BodyProgramCanonicalValue> CanonicalArguments,
    IReadOnlyDictionary<string, string> DerivedResourceClaims, long DeadlineMs);
public sealed record HostAdmissionGrant(string ProgramId, string NodeId, int NodeAttempt, int AdmissionAttempt, long StopEpoch, long CatalogRevision,
    BodyProgramPolicyIdentity PolicyIdentity, string ActionId, IReadOnlyDictionary<string, BodyProgramCanonicalValue> CanonicalArguments,
    IReadOnlyDictionary<string, string> DerivedResourceClaims, long DeadlineMs, string GrantId, string AttachmentGeneration, string PolicyRevision, NodeExecutionBinding? ExecutionBinding = null);

public abstract record BodyNodeAdmissionResult;
public sealed record BodyNodeAdmissionGrantedResult(HostAdmissionGrant Grant) : BodyNodeAdmissionResult;
public sealed record BodyNodeAdmissionRejectedResult(NodeAdmissionChallenge Challenge, string Code) : BodyNodeAdmissionResult;
// `Code` is optional so an older Host that sends none still works, and present whenever the Host named a cause:
// five different failures used to share one word, which is why a run could spend a day retrying.
public sealed record BodyNodeAdmissionUnavailableResult(NodeAdmissionChallenge Challenge, string? Code = null) : BodyNodeAdmissionResult;

public enum BodyProgramJournalReadStatus { Empty, Present, ReadFailed }
public sealed record BodyProgramJournalReadResult(BodyProgramJournalReadStatus Status, string? Payload);

/// <summary>
/// An older journal that was set aside rather than read: the shape it was written in, and the lengths of what was in it.
///
/// <para>
/// Counts, not contents: the operation is published once so that "a fresh journal started" is a fact the operator can see,
/// while nothing of the old document becomes an input. The condition has no <see cref="BodyProgramJournalOpenStatus"/>
/// member on purpose - that enum is a WRITABILITY statement, and a superseded journal is writable.
/// </para>
/// </summary>
public sealed record BodyProgramJournalSupersede(int FromSchema, int DiscardedPrograms, long DiscardedNodes);

public interface IBodyProgramJournalStore
{
    BodyProgramJournalReadResult Read();

    /// <summary>
    /// Commits <paramref name="encodedState"/>. When <paramref name="replacedSiblingFileName"/> is given, the bytes this
    /// write REPLACES are kept under that name in the same commit, so a caller that is setting an unreadable record aside
    /// never leaves an instant in which neither exists.
    /// </summary>
    bool TryWrite(string encodedState, string? replacedSiblingFileName = null);
}
public enum BodyProgramJournalOpenStatus { Empty, Opened, RecoveryRequired, Corrupt, PersistenceReadFailed, PersistenceWriteFailed }
public enum BodyProgramControllerResultCode { Succeeded, NotFound, InvalidInput, ProgramNotActive, NodeNotEligible, PolicyIdentityStale, GrantMismatch, ExecutionBindingMismatch, FactProvenanceMismatch, InvalidFact, TerminalProofMissing, RecoveryRequired, PersistenceWriteFailed, DeadlineExpired }
public readonly record struct BodyProgramControllerResult<T>(BodyProgramControllerResultCode Code, T? Value, string? Detail = null) where T : class { public bool IsSuccess => this.Code == BodyProgramControllerResultCode.Succeeded && this.Value is not null; }
public static class BodyProgramControllerResult { public static BodyProgramControllerResult<T> Success<T>(T value) where T : class => new(BodyProgramControllerResultCode.Succeeded, value); public static BodyProgramControllerResult<T> Failure<T>(BodyProgramControllerResultCode code, string? detail = null) where T : class => new(code, null, detail); }

/// <summary>
/// ONE REFUSAL, ONE SPELLING: the clause, the node it refused, that node's action, and the delta the clause compared.
///
/// <para>
/// WHY IT IS A SHAPE AND NOT A CODE. This pump answered `challenge_not_created;program=…;code=NodeNotEligible` 40+ times in
/// one measured run (2026-11-21) and the code stood for four different clauses - a node already in flight, no pending node
/// whose dependencies settled, a binding that could not be materialized, and a program that is not active. A reader could
/// not tell which, and the companion was never told anything at all: it saw a program that simply did not start.
/// </para>
/// <para>
/// EVERY FIELD IS THE REFUSING LAYER'S OWN. `field`/`expected`/`actual` state the comparison that was made, and a layer
/// that refused without comparing a field it can name passes `UnknownField` and lets the code carry the clause - it never
/// invents a value. The spelling is the Host's (`bodyProgramRefusalText`), deliberately: the companion reads a refusal from
/// either end of the bridge, and one spelling means it never has to work out which end answered.
/// </para>
/// </summary>
internal static class BodyProgramRefusal
{
    /// <summary>The word for "this clause compared no field it can name".</summary>
    internal const string UnknownField = "unknown";

    /// <summary>The word for a side of the delta this layer holds no value for.</summary>
    private const string NoValue = "none";

    internal static string Envelope(string rejectionCode, string? nodeId, string? actionId, string field, string? expected, string? actual, string remedy) => string.Join(";", new[]
    {
        $"rejectionCode={rejectionCode}",
        $"node={nodeId ?? NoValue}",
        $"action={actionId ?? NoValue}",
        $"field={field}",
        $"expected={expected ?? NoValue}",
        $"actual={actual ?? NoValue}",
        $"remedy={remedy}",
    });
}

/// <summary>
/// The node a program would start next: the journal's node id, and the CATALOG action it runs.
///
/// <para>
/// Both halves are needed by the one caller that reads it. The node id says which node a hold is about, and the action
/// id is the argument the world's start gate takes: a hold is per ACTION (an open modal is the working precondition of
/// the family that closes it), so an answer keyed by node id would have to invent the rule.
/// </para>
/// </summary>
public sealed record BodyProgramNextNode(string NodeId, string ActionId);

internal static class BodyProgramValidation
{
    /// <summary>
    /// The largest node count a journal this product could have written may declare, and the ONLY bound on how much
    /// work one program may carry.
    ///
    /// <para>
    /// A CORRUPTION BOUND, in the same class as `state.Programs.Count > 128` and `state.Events.Count > 4096` beside it in
    /// `TryValidate`: it refuses a decoded file that cannot be a journal this build produced. It was 16, which is not a
    /// corruption bound at all - a 16-node program is perfectly ordinary, so the reader was enforcing the writer's policy.
    /// </para>
    /// <para>
    /// NOT A GAMEPLAY BUDGET. The Host declares the same number for the same reason - `MAX_PLAN_NODES` in
    /// `host/src/body-program-script.ts` - and `host/src/plan-node-bound-agreement.test.ts` fails if the two ever differ.
    /// A program's size is the task's, so no count of nodes, steps or edges may bound what a companion is allowed to try.
    /// </para>
    /// <para>
    /// WHY THE EDGE COUNT IS NOT BESIDE IT. `BodyProgramVerifier.Verify` used to sum every node's
    /// `DependsOn.Count + OrderedAfter.Count` and refuse above 32 edges (`too_many_edges`). The Host writes one ordering
    /// edge per step, so 32 edges is 33 steps - an action-count budget wearing a graph's clothes. MEASURED 2026-11-30
    /// (`paired-verify-50`): two programs of 57 and 58 steps were refused whole with
    /// `too_many_edges: expected <=32_edges, actual 56_edges`, and a 3x20 field of sixty tiles is fifty-nine edges, so no
    /// program could hold the work a patch that size needs. The node count is the bound that remains.
    /// </para>
    /// </summary>
    internal const int MaximumNodes = 256;
    /// <summary>
    /// How many programs a no-id `program_status` answers with, newest first.
    ///
    /// <para>
    /// A transport bound, not a product one: the answer names recent programs so a reader can pick an id out of it, and
    /// the journal's own total travels beside it as `programCount`, so a truncated page is visible rather than looking
    /// like a short history.
    /// </para>
    /// </summary>
    internal const int MaximumRecentPrograms = 8;
    /// <summary>
    /// The largest a node's actionable hint may be.
    ///
    /// <para>
    /// A BOUNDED ADVISORY, not free-form text. `closest=49,14;closest_distance=1` is 33 characters; 256 leaves room for a
    /// richer form without letting a hint become a second evidence channel. The value is checked on the write path and
    /// on the read-back path, so a journal carrying a longer one fails closed rather than reaching a model.
    /// </para>
    /// </summary>
    internal const int MaximumNodeHintLength = 256;
    internal static bool IsValidNodeHint(string? value) => value is null or { Length: <= MaximumNodeHintLength };
    /// <summary>
    /// The largest a node's refusal detail may be.
    ///
    /// <para>
    /// A BOUNDED REASON, not a payload. The measured instance is
    /// `owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1` (52 characters); 512 leaves room for a shop's own
    /// `closed_message=` tail without letting a free-form string become a second evidence channel. Checked on the write
    /// path, on the read-back path and on the wire, so a journal carrying a longer one fails closed rather than reaching a
    /// model - and control characters are refused for the same reason they are refused in every other opaque projection.
    /// </para>
    /// </summary>
    internal const int MaximumNodeRefusalDetailLength = 512;
    internal static bool IsValidRefusalDetail(string? value) => value is null
        || (value.Length is >= 1 and <= MaximumNodeRefusalDetailLength && !value.Any(char.IsControl));
    /// <summary>
    /// A writer's reason detail in the form the journal stores: whatever the refusing layer wrote, this is a value
    /// <see cref="IsValidRefusalDetail"/> accepts, so a real refusal cannot change its STATE because its text was long.
    ///
    /// <para>
    /// MEASURED `round92`: two `no_native_path` refusals carried 544 and 698 characters of route evidence, the journal
    /// refused both as `InvalidInput`, and the controller settled those nodes `RecoveryRequired`
    /// (`terminal_rejected_by_authority`) while every shorter `no_native_path` of the same run stayed an ordinary `Failed`.
    /// The bound is therefore applied WHERE THE DETAIL IS WRITTEN - by every writer of a reason detail - and what does not
    /// fit is COUNTED, never dropped in silence: `;truncated=N` names how many characters the bound left out. The journal
    /// keeps refusing a detail a writer never bounded, because a bound at the reader would be a second place a refusal
    /// could disappear.
    /// </para>
    /// <para>
    /// The cut lands on a `;` boundary when there is one, so the kept text stays a whole `key=value` list instead of ending
    /// mid-token; a detail with no separator is cut at the budget. Control characters become spaces for the same reason the
    /// length is bounded: the journal refuses them, and that refusal costs the node its state exactly as a long detail did.
    /// A writer with no detail to state writes `null` - absence is this product's word for it, and an empty string is not a
    /// detail any reader can use.
    /// </para>
    /// </summary>
    internal static string? BoundRefusalDetail(string? detail)
    {
        if (string.IsNullOrEmpty(detail)) return null;
        string flat = detail.Any(char.IsControl) ? NeutralizeControlCharacters(detail) : detail;
        if (flat.Length <= MaximumNodeRefusalDetailLength) return flat;
        // The marker's own width depends on the count it names, and the count depends on how much the marker leaves: the
        // two are settled against each other here rather than by reserving a worst case the text would then waste.
        int keep = MaximumNodeRefusalDetailLength;
        while (true)
        {
            string marker = TruncationMarker(flat.Length - keep);
            int fits = MaximumNodeRefusalDetailLength - marker.Length;
            if (fits >= keep) return string.Concat(flat.AsSpan(0, keep), marker);
            int boundary = flat.LastIndexOf(';', Math.Min(fits, flat.Length - 1));
            keep = boundary > 0 ? boundary : fits;
        }
    }

    private static string NeutralizeControlCharacters(string detail)
    {
        char[] characters = detail.ToCharArray();
        for (int index = 0; index < characters.Length; index += 1)
            if (char.IsControl(characters[index])) characters[index] = ' ';
        return new string(characters);
    }

    private static string TruncationMarker(int dropped) =>
        string.Create(CultureInfo.InvariantCulture, $";truncated={dropped}");
    internal const long MaximumJavaScriptSafeInteger = 9007199254740991L;
    /// <summary>Descriptor-owned static watchdog budget for ordinary short actions (hang protection, not ETA).</summary>
    internal const long DefaultWatchdogMs = 60_000;
    internal static bool IsValidWatchdogMs(long value) => value is > 0 and <= MaximumJavaScriptSafeInteger;
    internal static bool IsValidDerivedDeadlineMs(long? value) => value is not null and > 0 and <= MaximumJavaScriptSafeInteger;
    internal static bool IsIdentifier(string? value) => value is { Length: >= 1 and <= 128 } && value.All(c => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c is '_' or '-');

    /// <summary>
    /// An address a receipt may prove gone: a row's own opaque id, or the tile a row with no identity of its own is
    /// addressed by (`AreaToolFootprint.Format`'s `62:19`).
    ///
    /// <para>
    /// ONE ADDRESS SPACE, TWO SPELLINGS. The reader that subtracts these from a world reading
    /// (`host/src/fact-brief.ts#provedGoneTargets`) keys on the address alone, exactly as
    /// `host/src/game-world-vocabulary.ts#rowTargetId` gives a row its id when it publishes one and its tile when it does
    /// not - so `soilTiles` (a tile) and `rockSourceTargets` (an id) leave one list by one rule. Anything else is refused
    /// by name rather than used: a list of strings that happens to work is the `key=val;` form this field replaced.
    /// </para>
    /// </summary>
    internal static bool IsEvictedAddress(string? value) => IsIdentifier(value) || IsTileAddress(value);

    /// <summary>
    /// One tile in the Mod's own spelling - `62:19`, with its sign when the map runs negative, and no leading zero.
    ///
    /// The colon is admitted here and not by widening <see cref="IsIdentifier"/>, whose alphabet also guards program, node,
    /// request and argument identities: a tile must never be mistakable for one of those, which is the same reason
    /// <see cref="IsResourceClaimKey"/> has its own rule.
    /// </summary>
    internal static bool IsTileAddress(string? value)
    {
        if (value is null) return false;
        int colon = value.IndexOf(':');
        return colon > 0 && IsCoordinate(value.AsSpan(0, colon)) && IsCoordinate(value.AsSpan(colon + 1));
    }

    /// <summary>One coordinate of a tile address: an optional `-`, then the digits of a canonical integer.</summary>
    private static bool IsCoordinate(ReadOnlySpan<char> value)
    {
        if (value.Length > 0 && value[0] == '-') value = value[1..];
        if (value.Length is 0 or > 9) return false;
        if (value.Length > 1 && value[0] == '0') return false;
        foreach (char character in value)
            if (character is < '0' or > '9') return false;
        return true;
    }
    /// <summary>
    /// A resource-claim key: one or more lowercase identifier segments joined by `:`, so `embodied_actor` and
    /// `tool:scythe` are the same shape and a future subject (`inventory:seed_maker`) needs no new rule. The colon is
    /// admitted here and not by widening <see cref="IsIdentifier"/>, because that rule also guards program, node,
    /// request and argument identities that must never carry one. Anything outside the shape is refused, never
    /// silently normalized: the key IS the resource identity the journal conflicts on, so a re-spelled key would
    /// collide two resources that are not the same.
    /// </summary>
    internal static bool IsResourceClaimKey(string? value)
    {
        if (value is null || value.Length > 128) return false;
        int segmentStart = 0;
        for (int index = 0; index <= value.Length; index++)
        {
            if (index != value.Length && value[index] != ':') continue;
            if (index == segmentStart) return false;
            for (int position = segmentStart; position < index; position++)
            {
                char character = value[position];
                if (!((character >= 'a' && character <= 'z') || (character >= '0' && character <= '9') || character == '_')) return false;
            }
            segmentStart = index + 1;
        }
        return true;
    }
    internal static bool IsValidExecutionBinding(NodeExecutionBinding? value) => value is not null
        && IsIdentifier(value.ProgramId) && IsIdentifier(value.NodeId) && value.NodeAttempt > 0
        && IsIdentifier(value.RequestId) && IsIdentifier(value.IdempotencyKey) && IsIdentifier(value.ExecutionId);
    internal static bool IsOpaqueTerminalProof(string? value) => value is { Length: >= 1 and <= 4096 } && !value.Any(char.IsControl);
    internal static bool IsOpaqueDiagnostic(string? value) => value is { Length: >= 1 and <= MaximumRecoveryDiagnosticLength } && !value.Any(char.IsControl);
    /// <summary>
    /// The largest a node's recovery diagnostic may be. Shared with the wire validator so a bound cannot differ between the
    /// journal that wrote it and the frame that carries it.
    /// </summary>
    internal const int MaximumRecoveryDiagnosticLength = 4096;
    /// <summary>
    /// The states a node may carry a refusal detail on: the ones where it settled without succeeding.
    ///
    /// <para>
    /// One rule for four states rather than a second rule for a fifth case. `Rejected` is included because a veto is
    /// also a settlement with no effect - it names its cause in <see cref="BodyProgramJournalNode.RejectionCode"/>, and a
    /// detail beside it is the same statement one level down. `PartiallySucceeded` is included because what part of it did
    /// NOT happen is a refusal of the same kind, one row at a time, and it is the only field that says which rows and
    /// why. Nothing else may carry one: an in-flight node has not refused anything, a `Succeeded` one proves an effect
    /// instead, and `RecoveryRequired` already says why in <see cref="BodyProgramJournalNode.RecoveryDiagnostic"/>.
    /// </para>
    /// </summary>
    internal static bool MayCarryRefusalDetail(BodyProgramNodeState state) => state
        is BodyProgramNodeState.Failed or BodyProgramNodeState.Cancelled or BodyProgramNodeState.Rejected or BodyProgramNodeState.PartiallySucceeded;
    /// <summary>
    /// The states that PROVED an effect, and are therefore the only ones that may carry
    /// <see cref="BodyProgramJournalNode.Evidence"/> or <see cref="BodyProgramJournalNode.PostconditionVerification"/>.
    ///
    /// <para>
    /// ONE DECLARATION, THREE READERS: <see cref="OpenBodyProgramJournalAuthority.TryComplete"/> decides what to STORE with it,
    /// the wire validator (<c>BridgeProtocol.IsProofShape</c>) decides what it will ACCEPT by it, and the projection carries
    /// what was stored. Three hand-written state lists would be three chances to disagree about a field that only one state
    /// shape may carry at all. `PartiallySucceeded` is in the set for the reason it is in
    /// <see cref="MayCarryRefusalDetail"/>: a `for_each` pass that did forty-five of sixty rows proved those forty-five.
    /// </para>
    /// </summary>
    internal static bool MayCarryProof(BodyProgramNodeState state) => state
        is BodyProgramNodeState.Succeeded or BodyProgramNodeState.PartiallySucceeded;
    /// <summary>
    /// The one state that may carry a <see cref="BodyProgramJournalNode.RecoveryDiagnostic"/>: the one whose whole meaning
    /// is "the outcome could not be determined", so the reason there is a diagnostic and not a cause.
    /// </summary>
    internal static bool MayCarryRecoveryDiagnostic(BodyProgramNodeState state) => state == BodyProgramNodeState.RecoveryRequired;
    internal static bool IsOpaquePolicyValue(string? value) => value is { Length: >= 1 and <= 4096 } && !value.Any(char.IsControl);
    /// <summary>
    /// The prefix of a rejection that names the loop ROW the live policy does not offer.
    ///
    /// <para>
    /// One spelling, because two gates say this sentence: the row gate at dispatch
    /// (<see cref="RouteReenteringBodyProgramExecutor"/>) and the Host's answer to one form's admission challenge. A
    /// rejection that named only the form would blame the wrong node - the form is not what the policy judged - and a
    /// rejection that said `policy_denied` would throw away the one part a caller can act on.
    /// </para>
    /// </summary>
    internal const string RowActionNotEnabledPrefix = "row_action_not_enabled:";
    /// <summary>
    /// The prefix of a rejection that says a durable Host admission record refuses THIS challenge.
    ///
    /// <para>
    /// The Host's own words, and the reason the set has to hold them: the record is durable across sessions, so a record
    /// written by an earlier session can disagree with a live one. Measured `round99`, `plan_0_01eb956d2f831b31` was
    /// compiled at `snapshotRevision: 0` - the revision every session starts at - a previous session's record answered
    /// for it, and the code that reached the model was `policy_identity_mismatch`: a claim about the live policy identity,
    /// which had not moved. The fields after the prefix are the ones that actually differed
    /// (`deadline`, `policy_identity`, `catalog_revision`, `stop_epoch`, `action_id`, `arguments`, `claims`), so the line
    /// a reader sees names the fact instead of the incident.
    /// </para>
    /// <para>
    /// WIDENED BY GRAMMAR, NOT BY A VOCABULARY. This side never acts on an individual field - it settles the node with the
    /// whole sentence - so validating the character class is all the closed set this guard has to be. Writing the field
    /// list here too would be a second spelling of a fact the Host owns.
    /// </para>
    /// </summary>
    internal const string AdmissionRecordConflictPrefix = "admission_record_conflict:";
    /// <summary>
    /// The rejection codes the Host may answer one node's admission with, plus the three the MOD answers for a challenge
    /// its own transport refused to carry.
    ///
    /// <para>
    /// The closed set is deliberate: a rejection is a durable veto against the node, so only words this product can
    /// honour are admitted. `RowActionNotEnabledPrefix` widens it by exactly one SENTENCE rather than by a free-form
    /// field - the prefix plus an action identifier the model already validates - because the Host can distinguish WHICH
    /// row of a loop the policy does not offer, and `policy_denied` would settle that node as a refusal the caller cannot
    /// act on. This is the ADR-006 amendment `FarmhandBodyProgramController` names where it declines to widen the set for
    /// `admission_unavailable`: those causes are properties of the ATTACHMENT; this one is a property of the node.
    /// </para>
    /// <para>
    /// `enqueue_failed`, `admission_not_delivered` and `challenge_not_serialisable` widen it for the other end of the pipe:
    /// a challenge the transport refused to take never left this process, so no Host answer can ever arrive for that attempt
    /// and the node would otherwise wait forever while nothing counted it (measured `round73`, `plan_311` n15). They are not
    /// attachment verdicts - an attachment can come back, but it cannot answer a question it was never asked - so they settle
    /// the node with a NAME instead of leaving it `AwaitingHostAdmission`.
    /// </para>
    /// </summary>
    internal static bool IsValidRejectionCode(string? value) => value is "policy_denied" or "deadline_expired" or "resource_conflict" or "catalog_stale"
        or "schema_rejected" or "scope_mismatch" or "stop_epoch_closed" or "policy_identity_mismatch"
        or "enqueue_failed" or "admission_not_delivered" or "challenge_not_serialisable"
        || (value is not null && IsReasonCode(value) && value.StartsWith(RowActionNotEnabledPrefix, StringComparison.Ordinal)
            && IsIdentifier(value[RowActionNotEnabledPrefix.Length..]))
        || (value is not null && IsReasonCode(value) && value.StartsWith(AdmissionRecordConflictPrefix, StringComparison.Ordinal)
            && value.Length > AdmissionRecordConflictPrefix.Length);
    /// <summary>
    /// The one spelling of the reason-code grammar on this side of the boundary: lowercase ASCII, digits, and `_`/`:`/`-`.
    ///
    /// <para>
    /// A failure reason is a machine code, not prose (ADR-006 `:163` says the same of `RejectionCode`), and this is also
    /// the grammar every wire reason code already uses - so <c>BridgeProtocol.IsReasonCode</c> delegates here rather than
    /// restating the character class a second time.
    /// </para>
    /// </summary>
    internal static bool IsReasonCode(string? value) => value is { Length: >= 1 and <= 128 } && value.All(character =>
        (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9') || character is '_' or ':' or '-');
    internal static bool IsValidActionDescriptor(BodyProgramActionDescriptor? action) => action is not null && IsIdentifier(action.ActionId) && action.IdentityVersion > 0
        && (action.Metadata is null || IsOpaqueDescriptorMetadata(action.Metadata))
        && IsValidWatchdogMs(action.WatchdogMs)
        && action.Arguments is { Count: <= 32 } && action.OutputFacts is { Count: <= 32 } && action.ResourceTemplate is { Count: <= 16 }
        && action.Arguments.All(argument => argument is not null && IsIdentifier(argument.Name) && Enum.IsDefined(argument.Kind) && argument.Kind != BodyProgramArgumentKind.DestinationArrival)
        && action.OutputFacts.All(fact => fact is not null && IsIdentifier(fact.Name) && Enum.IsDefined(fact.Kind) && fact.Kind != BodyProgramArgumentKind.DestinationSelector)
        && action.ResourceTemplate.All(claim => claim is not null && IsResourceClaimKey(claim.Key) && Enum.IsDefined(claim.Value))
        && action.Arguments.Select(argument => argument.Name).Distinct(StringComparer.Ordinal).Count() == action.Arguments.Count
        && action.OutputFacts.Select(fact => fact.Name).Distinct(StringComparer.Ordinal).Count() == action.OutputFacts.Count
        && action.ResourceTemplate.Select(claim => claim.Key).Distinct(StringComparer.Ordinal).Count() == action.ResourceTemplate.Count;
    internal static bool IsOpaqueDescriptorMetadata(BodyProgramActionMetadata? metadata) => metadata is not null
        && IsOpaqueMetadataValue(metadata.Lifecycle) && IsOpaqueMetadataValue(metadata.OperationKind)
        && IsOpaqueMetadataValue(metadata.Effect) && IsOpaqueMetadataValue(metadata.Postcondition);
    private static bool IsOpaqueMetadataValue(string? value) => value is { Length: >= 1 and <= 128 } && !value.Any(char.IsControl);
    internal static BodyProgramActionDescriptor FreezeActionDescriptor(BodyProgramActionDescriptor action) => new(action.ActionId, action.IdentityVersion,
        Array.AsReadOnly(action.Arguments.ToArray()), Array.AsReadOnly(action.OutputFacts.ToArray()), Array.AsReadOnly(action.ResourceTemplate.ToArray()), action.Metadata!, action.WatchdogMs);
    internal static IReadOnlyDictionary<T, U> FreezeMap<T, U>(IReadOnlyDictionary<T, U> values) where T : notnull => new ReadOnlyDictionary<T, U>(new Dictionary<T, U>(values));
    internal static bool TryDecodeRuntimeValue(BodyProgramRuntimeValue? value, BodyProgramArgumentKind kind, out BodyProgramCanonicalValue? canonical)
    {
        canonical = null;
        if (value is null || value.Type is not { Length: >= 1 and <= 64 }) return false;
        if (kind is BodyProgramArgumentKind.DestinationSelector)
        {
            if (value.Type != "destination_selector" || value.CanonicalValue is not null || value.Arrival is not null || !IsValidSelector(value.Destination)) return false;
            canonical = new(kind, null, value.Destination); return true;
        }
        if (kind is BodyProgramArgumentKind.DestinationArrival) return false;
        string expected = kind switch { BodyProgramArgumentKind.Integer => "integer", BodyProgramArgumentKind.String => "string", BodyProgramArgumentKind.Boolean => "boolean", _ => throw new ArgumentOutOfRangeException(nameof(kind), kind, null) };
        if (value.Type != expected || value.CanonicalValue is null || value.CanonicalValue.Length > 512 || value.Destination is not null || value.Arrival is not null) return false;
        switch (kind)
        {
            case BodyProgramArgumentKind.Integer:
                if (!long.TryParse(value.CanonicalValue, System.Globalization.NumberStyles.Integer, System.Globalization.CultureInfo.InvariantCulture, out long integer) || integer.ToString(System.Globalization.CultureInfo.InvariantCulture) != value.CanonicalValue) return false;
                break;
            case BodyProgramArgumentKind.Boolean: if (value.CanonicalValue is not ("true" or "false")) return false; break;
            case BodyProgramArgumentKind.String: break;
            case BodyProgramArgumentKind.DestinationSelector:
            case BodyProgramArgumentKind.DestinationArrival:
                return false;
            default:
                throw new ArgumentOutOfRangeException(nameof(kind), kind, null);
        }
        canonical = new BodyProgramCanonicalValue(kind, value.CanonicalValue); return true;
    }
    internal static bool IsValidCanonicalValue(BodyProgramCanonicalValue? value, BodyProgramArgumentKind expected)
    {
        if (value is null || value.Kind != expected) return false;
        if (expected == BodyProgramArgumentKind.DestinationSelector) return value.CanonicalValue is null && value.Arrival is null && IsValidSelector(value.Destination);
        if (expected == BodyProgramArgumentKind.DestinationArrival) return value.CanonicalValue is null && value.Destination is null && IsValidArrival(value.Arrival);
        return TryDecodeRuntimeValue(new BodyProgramRuntimeValue(expected switch { BodyProgramArgumentKind.Integer => "integer", BodyProgramArgumentKind.String => "string", BodyProgramArgumentKind.Boolean => "boolean", _ => throw new ArgumentOutOfRangeException(nameof(expected), expected, null) }, value.CanonicalValue), expected, out _);
    }
    internal static BodyProgramRuntimeValue ToRuntimeValue(BodyProgramCanonicalValue value) => value.Kind switch
    {
        BodyProgramArgumentKind.DestinationSelector => new("destination_selector", null, value.Destination),
        BodyProgramArgumentKind.DestinationArrival => throw new ArgumentException("Arrival values are output-only.", nameof(value)),
        _ => new(value.Kind switch { BodyProgramArgumentKind.Integer => "integer", BodyProgramArgumentKind.String => "string", BodyProgramArgumentKind.Boolean => "boolean", _ => throw new ArgumentOutOfRangeException(nameof(value)) }, value.CanonicalValue)
    };
    internal static bool IsValidSelector(BodyProgramDestinationSelector? selector) => selector is not null && ((selector.Kind == "label" && IsPlayerText(selector.Label) && selector.Ref is null) || (selector.Kind == "ref" && selector.Label is null && IsNavigationRef(selector.Ref)));

    /// <summary>
    /// The closed SHAPE of a destination selector on the wire: `kind` names the arm, that arm carries the value, and the
    /// arm that does not apply is either absent or explicitly `null` - because this product writes it BOTH ways.
    ///
    /// <para>
    /// MEASURED (round42, round60, round67): the navigation result publishes a selector through
    /// `BridgeNavigationDestinationSelector`, whose arms are `JsonIgnoreCondition.Never`, so a label selector is on the
    /// wire as `{"kind":"label","label":"Mine","ref":null}`; every reader of the same closed shape demanded exactly
    /// the two keys of the arm that is present, and refused it. The companion copied the object `find_destination` had
    /// just handed it and was answered `destination_selector[one_of:label,ref]`. So the absent arm's spelling is NOT a
    /// fact any reader may key on: absent and `null` mean the same thing, and there is exactly one place that says so.
    /// </para>
    /// <para>
    /// What is still refused, deliberately: an unknown key (a selector never carries `route`, `tile`, `x` or a legacy
    /// `destinationRef`), a key that is not a string or `null`, a duplicate key, and BOTH arms present - a selector names
    /// one destination one way. The content of the named arm is the caller's rule, not this one's.
    /// </para>
    /// </summary>
    internal static bool TryReadSelectorShape(JsonElement value, out string? kind, out string? label, out string? reference)
    {
        kind = null;
        label = null;
        reference = null;
        if (value.ValueKind != JsonValueKind.Object) return false;
        bool kindSeen = false, labelSeen = false, refSeen = false, wellFormed = true;
        foreach (JsonProperty property in value.EnumerateObject())
        {
            bool isString = property.Value.ValueKind == JsonValueKind.String;
            bool isAbsentArm = isString || property.Value.ValueKind == JsonValueKind.Null;
            switch (property.Name)
            {
                case "kind":
                    wellFormed &= !kindSeen && isString;
                    kindSeen = true;
                    kind = isString ? property.Value.GetString() : null;
                    break;
                case "label":
                    wellFormed &= !labelSeen && isAbsentArm;
                    labelSeen = true;
                    label = isString ? property.Value.GetString() : null;
                    break;
                case "ref":
                    wellFormed &= !refSeen && isAbsentArm;
                    refSeen = true;
                    reference = isString ? property.Value.GetString() : null;
                    break;
                default:
                    wellFormed = false;
                    break;
            }
        }
        return wellFormed && kindSeen;
    }

    /// <summary>The selector a closed shape names, or null when the arm it names is not the arm it has.</summary>
    internal static BodyProgramDestinationSelector? SelectorFromShape(string? kind, string? label, string? reference) => kind switch
    {
        "label" when reference is null => new BodyProgramDestinationSelector("label", label, null),
        "ref" when label is null => new BodyProgramDestinationSelector("ref", null, reference),
        _ => null,
    };
    internal static bool IsValidArrival(BodyProgramDestinationArrival? arrival)
    {
        if (arrival is null || (arrival.Reason is not ("destination_arrived" or "already_at_destination")) || arrival.Destination is null)
            return false;
        // A DESTINATION IS NAMED ONE WAY, and the two ways are the two the selector has: a `label` the world publishes, or a
        // `ref` `find_destination` hands back. `ref` used to be unstorable here, so a program that walked to a ref arrived,
        // reported success, and produced no fact - which the journal read as a provenance mismatch and turned into
        // `RecoveryRequired` on a completed walk (measured `cf5a22e4`: two multi-map trips, both after `navigation_completed
        // Succeeded`). Exactly one of them, never both, and `Ref` carries the same handle shape the selector validated.
        bool named =
            arrival.Destination.Label is not null
                ? arrival.Destination.Ref is null && IsPlayerText(arrival.Destination.Label)
                : IsNavigationRef(arrival.Destination.Ref);
        return named
            && (arrival.Destination.ContextLabel is null || IsPlayerText(arrival.Destination.ContextLabel));
    }
    /// <summary>
    /// The ONE label rule: a bounded, self-trimmed, NFC name.
    ///
    /// <para>
    /// There were three spellings of it - the execution door checked the length alone, the candidate adapter checked
    /// trimming, and the journal readers checked NFC - so a label one door accepted was refused by the next. A label
    /// that does not equal its own `Trim()` is not a location name (`find_destination` normalizes its query and would
    /// match it), and a label that is not NFC has two byte sequences for one name in an ORDINAL comparison. One rule
    /// answers all three readers, and `CandidateAdapterRejectsSelectorBoundaryWhitespace` pins it.
    /// </para>
    /// </summary>
    private static bool IsPlayerText(string? value) => value is not null && value.Length is >= 1 and <= 128
        && value.Trim().Length > 0 && value == value.Trim() && value.Normalize(System.Text.NormalizationForm.FormC) == value;
    private static bool IsNavigationRef(string? value)
    {
        if (value is null || !value.StartsWith("dr1_", StringComparison.Ordinal) || value.Length != 26) return false;
        string encoded = value[4..];
        if (encoded.Any(c => !char.IsLetterOrDigit(c) && c is not '-' and not '_') || encoded[^1] is not ('A' or 'Q' or 'g' or 'w')) return false;
        Span<byte> bytes = stackalloc byte[16]; return Convert.TryFromBase64String(encoded.Replace('-', '+').Replace('_', '/') + "==", bytes, out int written) && written == 16;
    }
}
