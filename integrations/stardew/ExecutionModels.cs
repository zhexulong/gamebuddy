using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Navigation;
using Microsoft.Xna.Framework;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// Bounded public body-transition record. It intentionally contains no action
/// arguments, receipt evidence, planner state, or arbitrary object dumps.
/// Idle is emitted only when an owned route has settled, never on every tick.
/// </summary>
internal sealed record LocalMoveSpec(
    string ExecutionId,
    string RequestId,
    Vector2 TargetTile,
    bool AllowAdjacentArrival,
    long RouteRevision,
    int DeadlineTick,
    long DeadlineMs,
    // Set when the goal is not the tile the caller asked for: `TargetTile` is then a staged step
    // towards `RequestedTile` (the native finder refused the far goal but the target IS reachable).
    // Every receipt that names the target also names the request, so a `target_reached` can never
    // be read as "the requested tile was reached" when it was not.
    Vector2? RequestedTile = null,
    bool StagedApproach = false,
    // How many single-tile steps this staged walk has already taken towards `RequestedTile`. Bounded so a
    // walk that cannot make progress stops instead of re-planning for ever, and reported so a receipt can
    // say how far the actor actually got.
    int StagedSteps = 0,
    int CharacterDetourAttempts = 0,
    // WHETHER THIS WALK MAY CUT THE TILES ON ITS OWN ROUTE, and how many. Resolved from `move_to_tile`'s `clearPathWeeds` /
    // `maxPathClears` before the walk starts, so the body controller reads one word (this record) rather than a protocol
    // argument it has no business knowing. The chain itself belongs to the walk: each tile is ruled on by
    // `PathClearancePolicy` at the moment the body stands beside it, and a caller's `false` is the veto that keeps the
    // walk non-destructive.
    bool ClearPathWeeds = false,
    int MaxPathClears = 0);

internal sealed record LocalTravelSpec(
    string ExecutionId,
    string RequestId,
    string Action,
    string SourceLocation,
    int SourceX,
    int SourceY,
    string TargetLocation,
    int TargetX,
    int TargetY,
    long RouteRevision,
    long DeadlineMs,
    string? MinecartNetworkId = null,
    string? MinecartDestinationId = null,
    // Whether the tile resolved as the map's own DOOR rather than as a plain warp: `enter_exit` serves both, and this bit
    // is the only thing that decides which terminal its arrival mints (`enter_exit_completed` or `travel_completed`). It
    // does NOT replace `Action`, which is still the action id every other transition in this record names.
    bool DoorOwned = false);

/// <summary>
/// ONE ANIMATED TOOL SWING, WHATEVER ACTION ASKED FOR IT.
///
/// <para>
/// The engine plays the swing on LATER frames, so every fact a terminal needs is taken when the swing is lit and carried here,
/// and the action supplies the one thing that is its own: how to read what the swing did. Before this record existed, an animated
/// action owned a slot of its own, a row in the slot table, a clause in the admission conjunction and a settlement block in the
/// frame loop - `till_soil` cost five shared-file edits. A new animated action now costs the handler and nothing else.
/// </para>
/// </summary>
internal sealed record LocalManagedSwingSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    // WHAT THE REQUEST NAMED, in the action's own words: a tile target names coordinates, a crop names its published id. The
    // terminal quotes the target the caller asked about, not whichever tile the engine happened to write.
    string Target,
    long RouteRevision,
    long DeadlineMs,
    string ActionId,
    int PreviousSlot,
    int Charge,
    float StaminaBefore,
    float ExpectedStaminaCost,
    string Before,
    // A SECOND READING THE ACTION NEEDS AT SETTLE, in its own words: the water a can held. `Before` stays the one named reading
    // every action publishes (`before=`), so an evidence reader keeps one shape.
    string Detail,
    HashSet<Vector2> ScanBefore,
    // THE SLOT THE HAND GOES BACK TO WHEN THE SWING ENDS. It is its own field because a refill's fill runs inside the engine's
    // `Farmer.useTool` and reads `CurrentTool` there, so the hand cannot be put back on the accepting frame; and the can it filled is
    // found by `PreviousSlot`, which is the slot the SELECTION chose. For every other action the two are the same number.
    int RestoreSlot,
    // THE ACTION'S OWN PRE-SWING READING, opaque to the slot: a sweep needs the whole arc and what stood on each tile of it, and a
    // `HashSet<Vector2>` cannot carry that. Typed by the action in its own settle delegate, never read by the frame loop.
    object? Payload,
    // AN ACTION THE ENGINE CANNOT FINISH IN ONE SWING SAYS SO HERE. `Object.performToolAction`'s weeds branch deals one damage per
    // swing and a common weed carries two, so the same request needs a second swing of the same tool at the same tile. Asked after
    // the settle has been read but before anything is published: true means `StartManagedToolSwing` lights the next swing and the
    // execution stays open, so one request still publishes exactly one terminal (`ExecutionTerminalUniquenessTests`).
    Func<ExecutionManager, LocalManagedSwingSpec, bool>? Rearm,
    Func<ExecutionManager, LocalManagedSwingSpec, ManagedSwingSettlement> Settle,
    IReadOnlyDictionary<string, string>? SelectionEvidence = null)
{
    /// <summary>How many swings of this execution the frame loop lit and folded, including the one in flight.</summary>
    internal int SwingsFolded { get; set; } = 1;
}

/// <summary>
/// What one swing did, read after the engine's animation cleared <c>UsingTool</c>. The action decides the state, the reason and the
/// evidence; the frame loop publishes them and records the tiles the swing changed.
/// </summary>
internal readonly record struct ManagedSwingSettlement(
    ExecutionState State,
    string ReasonCode,
    string Evidence,
    List<Vector2> Changed);

internal sealed record LocalForagePickupSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    string TargetId,
    string QualifiedItemId,
    long RouteRevision,
    long DeadlineMs);

internal sealed record LocalItemPickupSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    string TargetId,
    string QualifiedItemId,
    int Stack,
    int InventoryBefore,
    long RouteRevision,
    long DeadlineMs,
    /// <summary>
    /// Which half answered for <see cref="TargetId"/>: the caller's own copy, or the body's mint from the LIVE tile.
    /// Defaults to `caller` because every construction that does not say is a request that named one.
    /// </summary>
    string TargetIdSource = "caller");

/// <summary>
/// A tool-family action that was accepted while the actor stood outside the
/// native interaction radius (Chebyshev-1) and is therefore waiting for an
/// approach leg to finish before its native call runs. The approach is a
/// regular <see cref="LocalMoveSpec"/> with <c>AllowAdjacentArrival: true</c>;
/// once it settles, the completion pass re-validates the world (the target may
/// have changed while walking) and then executes the kind-specific native call.
/// </summary>
/// <summary>
/// One action that was accepted while the actor stood outside the native
/// interaction radius (Chebyshev-1) and is therefore waiting for an approach leg
/// to finish before its native call runs.
///
/// The action-specific work is carried as a delegate rather than as a kind enum:
/// the geometry, the ownership rules and the progress/terminal split are identical
/// for every family that needs an approach, but what each action DOES on arrival is
/// not, and a closed enum would force every new family to edit this shared seam.
/// The delegate is a closure the action itself builds, so the shared mechanism
/// never has to know the action's vocabulary.
/// </summary>
/// <param name="Execute">
/// Runs the action's terminal step against the current world, re-validating the
/// tool and the target first. Called only after the approach settled and the
/// shared checks (location, radius) passed, and it mints the action's own
/// terminal receipt.
/// </param>
/// <param name="ActionId">
/// The wire action id, published in snapshots so an observer sees the real action
/// rather than an internal approach phase.
/// </param>
internal sealed record LocalApproachSpec(
    string ExecutionId,
    string RequestId,
    string ActionId,
    string Location,
    int TargetX,
    int TargetY,
    string ExpectedTargetId,
    Func<string, string, LocalExecutionReceipt> Execute,
    long RouteRevision,
    long DeadlineMs,
    Func<GameLocation, (int X, int Y)?>? ResolveLiveTargetTile = null,
    int ReaimCount = 0);

internal sealed record LocalCropWateringSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    string TargetId,
    string CropId,
    long RouteRevision,
    long DeadlineMs);

internal sealed record LocalPedestalTakingSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    string TargetId,
    string QualifiedItemId,
    int StackBefore,
    int InventoryBefore,
    int StartedTick,
    long DeadlineMs);

internal sealed record LocalCropHarvestingSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    string TargetId,
    string CropId,
    string QualifiedHarvestItemId,
    bool RegrowsAfterHarvest,
    long RouteRevision,
    long DeadlineMs);

internal sealed record LocalSeedPlantingSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int Slot,
    int TargetX,
    int TargetY,
    string TargetId,
    string QualifiedItemId,
    long RouteRevision,
    long DeadlineMs);

internal sealed record LocalFertilizerApplicationSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int Slot,
    int TargetX,
    int TargetY,
    string TargetId,
    string QualifiedItemId,
    long RouteRevision,
    long DeadlineMs);

internal sealed record LocalWoodFencePlacementSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int Slot,
    int TargetX,
    int TargetY,
    string TargetId,
    string QualifiedItemId,
    int InventoryBefore,
    long RouteRevision,
    long DeadlineMs);

internal sealed record LocalCrabPotPlacementSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int Slot,
    int TargetX,
    int TargetY,
    string TargetId,
    string QualifiedItemId,
    int InventoryBefore,
    long RouteRevision,
    long DeadlineMs);


internal sealed record LocalMachineInspectionSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    string TargetId,
    long RouteRevision,
    long DeadlineMs);

internal sealed record LocalNpcRelationshipInspectionSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    string TargetId,
    string NpcName,
    long RouteRevision,
    long DeadlineMs);

internal sealed record LocalPettingSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    string TargetId,
    string PetIdentity,
    int FriendshipBefore,
    int ExpectedFriendshipAfter,
    int PetDay,
    long RouteRevision,
    long DeadlineMs);

internal sealed record LocalMountTransportSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    string TargetId,
    System.Guid HorseId,
    long DeadlineMs);


internal sealed record LocalAnimalProductCollectionSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int Slot,
    int TargetX,
    int TargetY,
    string TargetId,
    long AnimalId,
    string AnimalType,
    string QualifiedProduceItemId,
    string ToolKind,
    int ProduceStack,
    int InventoryBefore,
    int PreviousSlot,
    float StaminaBefore,
    long RouteRevision,
    long DeadlineMs,
    ExecutionState? DeferredTerminalState = null,
    string? DeferredTerminalReason = null);

internal enum LocalNavigatePhase { Approaching, ApproachReleased, AwaitingWarp }

/// <summary>
/// Manager-private persistent Navigation execution. One request owns exactly one
/// direct ordinary warp leg under one receipt lineage; the coordinator re-resolves
/// current destination/source facts and the manager remains the only receipt/ledger
/// owner. Route/tile/phase detail is never projected to a Host-facing surface.
/// </summary>
internal sealed record LocalNavigateSpec(
    string ExecutionId,
    string RequestId,
    NavigationDestinationSelector Selector,
    string CanonicalDestinationIdentity,
    string ExpectedSourceLocation,
    NavigationTransitionLeg Leg,
    Vector2 ApproachTargetTile,
    long DeadlineMs,
    LocalNavigatePhase Phase);

internal sealed record LocalItemUseSpec(
    string ExecutionId,
    string RequestId,
    int Slot,
    string QualifiedItemId,
    int StackBefore,
    int Edibility,
    bool IsDrink,
    float StaminaBefore,
    int HealthBefore,
    long RouteRevision,
    long DeadlineMs,
    ExecutionState? DeferredTerminalState = null,
    string? DeferredTerminalReason = null);

/// <summary>
/// Where one `fish_here` cast is. The rod's own state machine runs inside the engine's tool tick, so this phase only
/// says what the Mod is still waiting for; it never re-derives a bite, a fish or a size.
/// </summary>
internal enum LocalFishingPhase
{
    /// <summary>The line is in the water and the engine has not bitten yet (`FishingRod.isNibbling` is still false).</summary>
    WaitingForBite,

    /// <summary>The rod was hooked; the engine's own catch window is opening the minigame it builds from its own values.</summary>
    AwaitingCatchWindow,

    /// <summary>The engine's win path was entered with engine-read values; the catch is in hand but not yet booked.</summary>
    AwaitingCredit,
}

/// <summary>
/// Manager-private persistent `fish_here` execution: one request owns one line in the water under one receipt lineage.
///
/// <para>
/// The four pre-cast facts are captured here so the terminal receipt can state the deltas the card requires without a
/// second read: stamina, the pool slot the action displaced, and the bait stack. `RodSlot` is the ONLY place the rod's
/// slot lives - every exit restores `PreviousSlot`, because a rod left selected would change what the actor is holding
/// for the next action.
/// </para>
/// </summary>
internal sealed record LocalFishingCastSpec(
    string ExecutionId,
    string RequestId,
    string Location,
    int TargetX,
    int TargetY,
    string TargetId,
    int RodSlot,
    int PreviousSlot,
    float StaminaBefore,
    int BaitBefore,
    long StartedAtMs,
    long DeadlineMs,
    LocalFishingPhase Phase,
    string? CaughtQualifiedItemId = null,
    int CaughtFishSize = 0,
    int CaughtFishQuality = 0,
    int CaughtCountBefore = 0);

internal sealed class ContainerMutexWaitState
{
    public bool Granted;
    public bool Failed;
    public bool Cancelled;
}

internal sealed record LocalContainerLockSpec(
    string ExecutionId,
    string RequestId,
    string ActionId,
    string Location,
    string ChestId,
    int TargetX,
    int TargetY,
    string ExpectedQualifiedItemId,
    bool IsFridge,
    int StartedTick,
    long DeadlineMs,
    ContainerMutexWaitState WaitState,
    Func<string, string, LocalExecutionReceipt> CompleteAction);
