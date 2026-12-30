using GameBuddy.Stardew.Core.Generated;

namespace GameBuddy.Stardew.Core.Policy;

public enum FarmhandActionLifecycle { Published, LiveVerified, Experimental }
public static class FarmhandActionLifecycleWire { public static string ToWireValue(this FarmhandActionLifecycle lifecycle) => lifecycle switch { FarmhandActionLifecycle.Published => "published", FarmhandActionLifecycle.LiveVerified => "live_verified", FarmhandActionLifecycle.Experimental => "experimental", _ => throw new ArgumentOutOfRangeException(nameof(lifecycle)) }; }
public enum FarmhandOperationKind { Execution, ReadOnly }
public static class FarmhandOperationKindWire { public static string ToWireValue(this FarmhandOperationKind kind) => kind switch { FarmhandOperationKind.Execution => "execution", FarmhandOperationKind.ReadOnly => "read_only", _ => throw new ArgumentOutOfRangeException(nameof(kind)) }; }
/// <summary>
/// The symbolic value half of a <see cref="FarmhandActionResourceTemplateClaim"/>. It says what the claim
/// materializes to, never a live identity: the Mod re-derives that on the game thread.
/// </summary>
public enum FarmhandResourceTemplateValue
{
    /// <summary>`embodied_actor`: the current scoped player.</summary>
    ScopePlayer = 1,

    /// <summary>
    /// `tool:&lt;category&gt;`: a tool of that category at ANY upgrade level satisfies the claim; among the owned ones the
    /// best is selected and ties go to the smallest slot.
    ///
    /// <para>
    /// There used to be a `BasicOnly` value here, `(0, 0)`, declared by `chop_tree_source` and `break_rock_source` on the
    /// axe/pickaxe - while `water_crop`, `cut_weeds` and `cut_grass` in the SAME file declared `AnyUpgrade`. Two spells for
    /// one question cannot both be right.
    /// </para>
    /// <para>
    /// The claim's own docblock justified `BasicOnly` by "the native handler refuses an upgraded pickaxe". I checked that
    /// against the game (`ref/external/.../Pickaxe.cs`, `Axe.cs`) and it is false: `Pickaxe` refuses `UpgradeLevel < 2`,
    /// i.e. it demands MORE than basic, and only for `Name.Contains("Boulder")` tiles (Pickaxe.cs:180-190) that the
    /// native breakable-stone category (`Category == -999 && Name == "Stone"`, Object.cs:6082) cannot select; `Axe` has no
    /// upgrade-level refusal at all. So `(0, 0)` admitted exactly the tier the game rejects and
    /// refused every tier it accepts: the two actions would have permanently stopped working the moment a player
    /// upgraded an axe, which is the first week of a normal playthrough.
    /// </para>
    /// <para>
    /// No live run caught it because every run so far starts from level-0 tools - measured 2026-10-30: `toolSlots`
    /// reported `upgradeLevel: 0` for axe, hoe, watering can, pickaxe and scythe. A defect that only appears after an
    /// upgrade is invisible to a harness that never upgrades.
    /// </para>
    /// </summary>
    AnyUpgrade = 2,

    /// <summary>
    /// `tool:&lt;category&gt;`: exactly the level-0 tool. NO ACTION DECLARES THIS.
    ///
    /// <para>
    /// It is kept because the BodyProgram wire vocabulary carries it
    /// (`BodyProgramResourceTemplateValue.ToolBasicOnly`), so a journal written by a build that emitted it still reads.
    /// </para>
    /// <para>
    /// `chop_tree_source`, `break_rock_source` and the felled-stump swing that is now `chop_tree`'s second phase used to
    /// declare it, justified by "the native handler refuses an upgraded pickaxe". Checked against the game, that is
    /// backwards: `Pickaxe` refuses `UpgradeLevel &lt; 2` - it demands MORE than basic, and only for
    /// `Name.Contains("Boulder")` tiles (Pickaxe.cs:180-190) that the breakable-stone category cannot select - and `Axe`
    /// refuses no upgrade level at all.
    /// `(0, 0)` therefore admitted exactly the tier the game rejects and
    /// refused every tier it accepts, so those actions would have stopped working the moment a player upgraded an axe.
    /// No live run caught it because every run starts from level-0 tools (measured 2026-10-30: `upgradeLevel: 0` for
    /// all five tool slots).
    /// </para>
    /// </summary>
    BasicOnly = 3,
}
/// <summary>
/// WHICH MAP a tile argument's coordinates are read on - the declaration that keeps "the door tile on this map" apart
/// from "the tile that door lands you on somewhere else".
///
/// <para>
/// WHY ONE MEMBER IS THE WHOLE SET. Every coordinate the product accepts is a tile of the map the actor is standing on:
/// a crop, a machine, a slot's target, a warp SOURCE tile (encoded one step outside the boundary for an edge exit, and
/// still in THIS map's own warp table), and <c>enter_exit</c>'s door. Nothing accepted is an arrival tile - where a
/// transition lands her is decided by the warp and published on the row it comes from
/// (<c>doorTargets</c>/<c>warps</c> carry <c>targetLocation</c>, <c>targetX</c>, <c>targetY</c>), never supplied by the
/// caller. A future action that wants a coordinate on ANOTHER map has to add a member here, and
/// <c>a_coordinate_argument_names_the_map_it_is_on</c> is the gate that refuses it until it says which map it means.
/// </para>
///
/// <para>
/// THE INCIDENT. Measured <c>round82</c>, twice in one run: from <c>FarmHouse</c> at <c>(3,11)</c> she sent
/// <c>move_to_tile(64,14)</c> and then <c>enter_exit(64,14)</c>; from <c>AnimalShop</c> at <c>(13,19)</c> the same shape
/// with <c>(90,15)</c>. Both numbers are the door tile of the SAME door as the map she had just left spells it
/// (<c>Farm:64,14</c> for the farmhouse, <c>Forest:90,15</c> for the shop), and neither refusal said so: <c>enter_exit</c>
/// answered <c>door_out_of_range ... distance=61</c> - a walk that does not exist - and <c>move_to_tile</c> answered
/// <c>target_not_addressable</c> with <c>target_on_map=false</c> and no map at all.
/// </para>
/// </summary>
public enum FarmhandTileSpace
{
    /// <summary>A tile of the map the actor is standing on now.</summary>
    CurrentMap = 1,
}

/// <summary>
/// One argument of one action. <see cref="TileSpace"/> is the declaration a tile coordinate may not leave implicit:
/// <c>x</c> and <c>y</c> are the two names every published tile pair uses, and an argument carrying either one states
/// which map's coordinates they are read on. Null means the argument is not a tile (a slot, a skill level, an id) or
/// that a tile argument has not said - and <c>a_coordinate_argument_names_the_map_it_is_on</c> counts the second as a
/// failure naming the action and the argument.
/// </summary>
public sealed record FarmhandActionArgument(
    string Name,
    string Type,
    IReadOnlyList<string>? Enum = null,
    string? Description = null,
    FarmhandTileSpace? TileSpace = null,
    /// <summary>
    /// This argument's value may be ABSENT, and the body resolves it on the game thread from the arguments that are
    /// present - the reading a plan can only copy out of a snapshot, and therefore cannot write at all about a target
    /// its own earlier node creates (`till_soil` then `plant_seed` on that tile).
    ///
    /// <para>
    /// DECLARED PER ACTION, never granted by a rule: only an action whose identity is a pure function of the arguments
    /// it already requires can answer for a value nobody sent, and an action that cannot would fail in the body instead
    /// of at the door. `plant_seed` and `plant_sapling` name it on `expectedTargetId` because their builder reads
    /// `(location, tile, the item the request names)` - a value that does not need the caller at all.
    /// </para>
    /// </summary>
    bool ResolvedAtExecution = false)
{
    /// <summary>
    /// The longest sentence <see cref="Description"/> may carry: the HOST'S number, and the frame is what bounds it.
    /// `hello_ack` carries every registration inside `MAX_MESSAGE_BYTES` (128 KiB) so 2,048 was a ceiling no frame could
    /// carry - 71 argument sentences at 2,048 is 145,408 characters, against an artifact already at 120,907 bytes. At 595
    /// the Host refused `exit_mine.expectedTargetId` and with it the WHOLE registration list; the refusal below and the agreement test hold this constant to the wire's.
    /// </summary>
    public const int MaximumDescriptionLength = 512;
}
/// <summary>Mod-owned symbolic resource claim; ScopePlayer materializes embodied_actor to the current scoped player.
/// A `tool:&lt;category&gt;` key is the SAME shape with a different subject: the tool that category names, which the
/// handler requires the actor to OWN and takes as the current tool by selecting it, and whose value half is the
/// upgrade-level requirement (<see cref="FarmhandResourceTemplateValue.AnyUpgrade"/> /
/// <see cref="FarmhandResourceTemplateValue.BasicOnly"/>).</summary>
public sealed record FarmhandActionResourceTemplateClaim(string Key, FarmhandResourceTemplateValue Value);

/// <summary>
/// Where the actor's body must be before an action can happen.
///
/// Declared beside the claims but deliberately NOT a claim: `embodied_actor` and `tool:&lt;category&gt;` say what the
/// action OCCUPIES for its duration, and a spatial precondition says where the body must already be. Folding the
/// second into the first would give a resource claim two meanings, and the Host's projection reads claims as
/// resources.
///
/// Why it exists: measured 2026-10-25, the companion submitted a one-node program `enter_exit(3,12)` while it was in
/// bed at `FarmHouse(9,9)`. The Mod refused with `door_out_of_range` - correctly - and the companion learned the
/// precondition only by being refused, then added `move_to_tile(3,11)` on its second attempt and succeeded. A
/// refusal that teaches is worse than a shape that says so.
/// </summary>
/// <param name="Relation">The surface's own word for the relationship, e.g. `adjacent`.</param>
/// <param name="WithinTiles">How far away that relationship allows, or null when the surface states no distance.</param>
/// <param name="Stance">
/// Which neighbours of the target the body may work it from (<see cref="ApproachStance"/>), for an action whose native
/// entry cannot be aimed from all eight. It is a SEPARATE FACT from the relation: the relation says who closes the
/// distance, the stance says which tiles count once it is closed. `sweep_scythe` needs both - it walks in itself and it
/// must end on a cardinal neighbour, because the swing's facing IS its arc's orientation.
///
/// <para>
/// THE RING IS THE STRICTEST ONE THE ACTION CAN NEED, and the charge is why that is the whole action's answer rather than
/// the request's: a charged tool use above zero aims its rectangle along the facing (<c>Tool.tilesAffected</c>,
/// <c>Tool.cs:919</c>), so `till_soil` and `water_crop` are worked from a cardinal neighbour only - while a charge of zero
/// ignores the facing. Declaring the ring here over-restricts a charge-0 request by one step; leaving it undeclared lets a
/// charge-4 request be walked to a diagonal the body then refuses, and a walk the executor refuses is the worse half of
/// the pair.
/// </para>
/// </param>
public sealed record FarmhandActionApproachRequirement(string Relation, int? WithinTiles, ApproachStance Stance = ApproachStance.Any)
{
    /// <summary>You must already stand beside the target, in a step of your own: the handler refuses from further
    /// away (`enter_exit`'s `door_out_of_range`, `ride_minecart`'s `minecart_station_out_of_range`).</summary>
    public static readonly FarmhandActionApproachRequirement Adjacent = new("adjacent", 1);

    /// <summary>
    /// Whether this is the <c>self_walked</c> relation: the action closes the distance itself.
    ///
    /// <para>
    /// Read by the gates that ask "does this row say it walks" (<c>ApproachDeclarationCoverageTests</c>,
    /// <c>ActionExecutionCapabilityMatrixTests</c>) instead of comparing the whole record, because a row may also declare
    /// a <see cref="Stance"/> and the two facts are independent: `sweep_scythe` walks in AND must end on a cardinal tile,
    /// and a gate that compared records would read that second declaration as "does not walk".
    /// </para>
    /// </summary>
    public bool Walks => string.Equals(this.Relation, SelfWalked.Relation, StringComparison.Ordinal);

    /// <summary>
    /// The action closes the distance itself, so there is nothing for the caller to stand beside first and no distance
    /// to state.
    ///
    /// <para>
    /// Every handler that begins its own approach leg (<c>TryBeginToolApproach</c> / <c>TryBeginBuildingApproach</c>,
    /// or its own <c>LocalMoveSpec</c> for <c>pickup_item</c>) declares this. `adjacent` would be false in front of the
    /// companion - it would spend a separate `move_to_tile` on a precondition the action satisfies on its own - and
    /// declaring NOTHING was worse than either: `plan_shape` answered `approach_requirement_undeclared`, which the
    /// model cannot tell from "no constraint" (measured 2026-11-06: thirteen such answers for `cut_weeds` in one run,
    /// whose handler walks in at `farmhandexecutioncontroller.resourcetoolactions.cs`).
    /// </para>
    /// <para>
    /// `ApproachDeclarationCoverageTests` derives the population of this relation from the handler sources, so a
    /// declaration added here without the leg - or a leg added without the declaration - fails by action id.
    /// </para>
    /// </summary>
    public static readonly FarmhandActionApproachRequirement SelfWalked = new("self_walked", null);
}
/// <summary>Action-specific typed binding metadata owned exclusively by Mod registration.</summary>
public sealed record FarmhandActionObservationBindingDescriptor(string Type, int Version, bool Required, IReadOnlyList<string> RequiredProperties);
/// <summary>
/// What ONE clearing swing costs the actor, and what it buys.
///
/// <para>
/// The GAIN is the same on every declaration, so it is stated once here rather than repeated per row: the occupant
/// leaves the tile and the tile becomes passable. The COST differs per action and is what a caller weighing "clear it
/// or go around it" has to put beside a route length: which tool the swing needs, and how many dispatched turns it takes
/// from the caller (always one - a clearing action is one action).
/// </para>
/// <para>
/// STAMINA IS NOT PINNED HERE, on purpose. The charge is the engine's own formula per clear KIND
/// (<see cref="GameBuddy.Stardew.Core.ClearCostTable"/>, `2 * (power + 1) - MiningLevel * 0.1` for a pickaxe and so
/// on) and it moves with the tool the actor is actually holding and the skill level it actually has - a number typed
/// into the catalog would be wrong for every actor but the one it was measured on. What the row knows and the engine
/// formula does not is WHICH tool the swing needs.
/// </para>
/// </summary>
/// <param name="Tool">
/// The engine tool family the swing selects (`axe`, `pickaxe`, `scythe`), or <c>TargetDecidesTool</c> for a row whose
/// tool requirement travels with the TARGET instead (`ResourceClump.performToolAction` decides by clump index).
/// </param>
/// <param name="Turns">How many dispatched actions the clear costs. One, for every row: clearing is one action.</param>
public sealed record FarmhandClearingCost(string Tool, int Turns)
{
    /// <summary>The tool requirement is the TARGET's own, not this row's.</summary>
    public const string TargetDecidesTool = "target_requirement";
}

/// <summary>
/// One action's declaration of the occupants it removes, with the price its own row states for removing them.
///
/// <para>
/// Occupants and price travel together because a refusal quotes both in one breath ("a weed is in the way; `cut_weeds`
/// removes it for one turn with the scythe"), and two separate fields would let a row declare a clearer without ever
/// saying what dispatching it costs.
/// </para>
/// <para>
/// THE DECLARATION PUBLISHES THE FLAG, NOT THE SENTENCE. A destructive clear a pass refuses is answered with
/// <c>no_safe_clear
/// the tile, the only published swing for it was weighed and withheld, and which action that was. The SENTENCE that turns
/// those facts into something to do is the HOST's (`host/src/stardew-action-remedy.ts`), because the Host owns the prompt
/// and the locale: a sentence composed here shipped in English inside a Chinese run, and could not be re-worded without a
/// Mod release. `ClearanceProseOwnershipTests` fails by name if a sentence comes back into this declaration or into the
/// records the healing join publishes.
/// </para>
/// </summary>
/// <param name="Occupants">The engine's own names for what one swing removes.</param>
/// <param name="Cost">What that one swing costs: the tool family it selects, and one turn.</param>
/// <param name="Destructive">
/// Whether the swing DESTROYS SOMETHING THE PLAYER PUT THERE, as opposed to taking something out of the way.
///
/// <para>
/// WHY THE FLAG IS ON THE DECLARATION. The declaration is what a consumer reads to answer "what removes this" - and the
/// `for_each` heal asks exactly that question about a tile the row was refused on, then dispatches the answer without
/// being asked to. A `Clears` entry that merely OPENED the tile and one that LEVELS what she planted were the same word,
/// so a pass over a strip that happened to run through her crop scythed it: a destructive effect the player could not
/// foresee, produced by a step neither she nor the player wrote. Half the declaration - the half that says whether
/// dispatching it is a wipe - was simply missing.
/// </para>
/// <para>
/// THE FLAG IS ANSWERED AT EVERY ROW, and that is why the helper takes it as a required argument rather than defaulting
/// to `false`: a new clearing declaration that never had to think about it would be the same silence this field was
/// added to end, and `NoPassDispatchesADestructiveClearingAction` would keep passing because the new row answered
/// nothing. A destructive declaration is still a REAL declaration - an agent that is asked to harvest a crop may
/// dispatch `harvest_crop`, which tears the plant out of the tile - it is only never dispatched ON THE PLAYER'S BEHALF.
/// </para>
/// <para>
/// WHY EACH ENTRY ANSWERS WHAT IT DOES, one line each:
/// </para>
/// <list type="bullet">
/// <item>`harvest_crop` (crop) - DESTRUCTIVE, and it is the arguable one: the crop on the tile is the player's own
/// planting. Its scythe terminals (`HoeDirt.performToolAction`, HoeDirt.cs:713-735) take a ready crop or clear a dead one,
/// neither of which opens a way THROUGH the tile - a pass proposing that swing to open a strip would level her planting.</item>
/// <item>`cut_grass` (grass) - DESTRUCTIVE, and it is the arguable one: a grass tuft is what a grass starter plants for
/// animals, so a swing at one can take feed she deliberately put there. Cutting it drops hay, which is a real reason to
/// want it - but that decision is hers, not a pass's.</item>
/// <item>`cut_weeds` (weed) - not: a weed is not planted and nothing of hers is behind it; cutting it is how the tile is
/// opened.</item>
/// <item>`chop_tree` (tree, tree_stump, tree_sapling) - not: a wild tree is not planted stock, and chopping it drops the
/// wood it was holding - the swing produces her a resource rather than taking one. The felled stump the same swing leaves
/// and the growing sapling are that same `treeChopSourceTargets` row's two other phases (`tree.stump`, `growthStage` 0-4).</item>
/// <item>`break_rock` (stone) - not: a stone is terrain, and breaking it drops the stone or ore inside it.</item>
/// <item>`clear_debris` / `break_resource_clump` (the clump occupants) - not: a stump, hollow log, meteorite or boulder
/// is natural debris, and the clump's own `performToolAction` drops its resources.</item>
/// </list>
/// </param>
/// </param>
public sealed record FarmhandClearingDeclaration(IReadOnlyList<string> Occupants, FarmhandClearingCost Cost, bool Destructive);

/// <summary>
/// What ONE charged tool use is declared to do to the tiles the engine's rectangle reaches, and why that is safe.
///
/// <para>
/// THE FACT THIS EXISTS FOR. <c>Tool.tilesAffected</c> is not centred on the named tile: a 3x3 covers one row either side
/// of it and a 3x6 the same (<c>Tool.cs:972-989</c>), so ONE packed row also reaches rows the plan never named. A
/// <c>charge</c> argument is therefore a claim about a whole rectangle, and the rectangle has to be answered for - either
/// the handler walks it before the swing (<see cref="Prechecked"/>) or the row states, with an engine citation, that
/// walking it would find nothing (<see cref="Reason"/>).
/// </para>
/// <para>
/// A DECLARATION IS NOT A PREFERENCE, and <c>ChargedFootprintDeclarationTests</c> is what makes that true: its population
/// is this catalogue's own registrations, so an action that starts accepting <c>charge</c> without an answer fails by name
/// as <c>charged_footprint_unchecked:&lt;action&gt;</c>.
/// </para>
/// </summary>
/// <param name="Prechecked">
/// The handler reads the engine's own rectangle before the native swing and refuses with
/// <c>charged_use_would_destroy:&lt;occupant&gt;:&lt;x&gt;:&lt;y&gt;</c> when it holds anything the request did not name.
/// </param>
/// <param name="Reason">
/// Why a footprint that is not pre-checked loses nothing, or null when it is pre-checked. One word rather than a sentence,
/// because the reason is a claim the gate compares, not prose.
/// </param>
public sealed record FarmhandChargedFootprintDeclaration(bool Prechecked, string? Reason = null)
{
    /// <summary>
    /// A charged use removes nothing outside the named tile: the only engine path that takes a tile's occupant needs a
    /// heavy hitter (<c>Object.cs:1350</c>), and <c>Tool.isHeavyHitter</c> is false for a <c>WateringCan</c>
    /// (<c>Tool.cs:427-434</c>), so the can's swing can only set <c>HoeDirt.state</c> on the dirt its rectangle covers.
    /// </summary>
    public const string NonDestructive = "non_destructive_footprint";
}

/// <summary>
/// What ONE action's success takes out of the published work it addressed: whether the row it worked leaves its family,
/// and - when it does not - why not.
///
/// <para>
/// WHY IT IS NOT `Clears`. <see cref="FarmhandActionDescriptor.Clears"/> answers a ROUTING question - which occupant this
/// swing removes and what one swing of it costs - and this catalogue declares it only on the actions that OPEN a route,
/// nine of the hundred-odd registrations. Harvesting a crop, picking forage, watering a crop, petting a pet and
/// collecting an animal's produce all take a unit of work out of a family without ever standing in anybody's way, so
/// asking `Clears` "which family did this chore clear" answered `未测` for eight of every nine actions. Measured
/// `round70`: **14 `剩下的：` clauses in 10 delivered batches, and 14 of 14 read
/// `未测（这一份结算没说是哪一类活）`** - while 15 of that run's world changes were crops. Widening `Clears` to cover them
/// would make a route fact true of an action that opens no route: the two are different questions and one field cannot
/// hold both.
/// </para>
///
/// <para>
/// WHY IT IS NOT `TargetFamily` ALONE. <see cref="FarmhandActionDescriptor.TargetFamily"/> says which family SUPPLIES
/// this action's targets - an addressing fact. `machine_inspect`, `machine_load` and `machine_collect_output` all address
/// `machineTargets`, and working one takes no machine out of the world, so "how many machines are left" is not work
/// anybody gave her; `ship_item` addresses `shippingBinTargets`, whose rows are bin slots that outlast the sale. A
/// family's leftovers are countable as work only when its row LEAVES as the work is done, and that is a fact about this
/// action's SUCCESS.
/// </para>
///
/// <para>
/// THE FAMILY IS NOT RESTATED HERE. The leftovers are counted in the family the action ADDRESSED, so this declaration
/// carries the CLAIM - does my success take that row out - and not a second copy of the family name: two copies that
/// agree today are a disagreement scheduled for later. `SettlementNamesItsChoreTests` fails by name if an action ever
/// needs the two to differ.
/// </para>
/// </summary>
/// <param name="Consumes">
/// This action's success takes the row it addressed out of the family it addressed, so the family's remaining rows are
/// work of the same kind still to do.
/// </param>
/// <param name="LeavesRows">
/// Why working the addressed family leaves its rows where they are, or null when it consumes them. One token from this
/// type's own closed set rather than a sentence, because the claim is compared by a gate, not read as prose.
/// </param>
public sealed record FarmhandChoreDeclaration(bool Consumes, string? LeavesRows = null)
{
    /// <summary>
    /// The subject is still published after a successful step: a machine, a cask, a chest, a silo, a shop, a warp, a
    /// sign, a gate, a pond, a tool slot - and an object that was only moved or rotated. Its row is not a unit of work.
    /// </summary>
    public const string SubjectSurvivesTheWork = "subject_survives_the_work";

    /// <summary>
    /// The step does take something out of the world, but not the thing the family publishes a row for: a machine's
    /// output is not the machine, the item put into a fish tank is not the tank, the items a sale ships are not the bin.
    /// </summary>
    public const string WorkIsNotARow = "work_is_not_a_row";

    /// <summary>
    /// The row is one held stack against one tile, so its leftovers are a cross-product of keys rather than a count of
    /// work: the same seeds pair again with every other plantable tile, and the stack is the plan's, not the farm's.
    /// </summary>
    public const string RowPairsAStackWithATile = "row_pairs_a_stack_with_a_tile";

    /// <summary>Every admitted token, so the gates compare against one set instead of a hand-written copy.</summary>
    public static readonly IReadOnlyList<string> LeavesRowsReasons = Array.AsReadOnly(new[]
    {
        SubjectSurvivesTheWork,
        WorkIsNotARow,
        RowPairsAStackWithATile,
    });
}

/// <summary>
/// The four ways one action changes what a LATER action in the same plan can require, and nothing else.
///
/// <para>
/// WHY THIS EXISTS. A Body Program's dependency edges are "the same (x, y) tile" and nothing more
/// (<c>host/src/body-program-script.ts</c>), so a step on a different tile consumes nothing of an earlier one: a walk to
/// a door that this script's own transition was refused for stayed in the plan, and a `sleep()` written after a refused
/// `enter_exit` ran alone from the wrong map. Four patches have been bolted onto that one blindness
/// (<c>planWalkToRefusedExit</c>, <c>planSeedCounts</c>, <c>planWaterBudget</c>, and the orphan refusal), each of them a
/// table of action pairs that agrees with the catalogue today and cannot see an action it has not been told about.
/// </para>
/// <para>
/// THE VOCABULARY IS CLOSED AND IT IS THE COMPILER'S, NOT THE WORLD'S: what an effect class has to answer is "can the
/// next step depend on this one", so it holds only the four facts a cross-tile dependency can be built from. A change
/// this set does not name is not thereby absent from the world - it is a change no plan can require, and
/// <see cref="FarmhandActionEffects.None"/> names why.
/// </para>
/// </summary>
public enum FarmhandActionEffectClass
{
    /// <summary>The actor's own place: her standing tile, or the map she is on.</summary>
    MovesActor = 1,

    /// <summary>Where the body must already be for the native entry to accept the request at all.</summary>
    RequiresPlace = 2,

    /// <summary>A resource that becomes available to a later step (a pack item, the water in a can).</summary>
    Produces = 3,

    /// <summary>A resource a step spends, so a later step can find it gone (a pack item, the water in a can).</summary>
    Consumes = 4,
}

public static class FarmhandActionEffectClassWire
{
    public static string ToWireValue(this FarmhandActionEffectClass effectClass) => effectClass switch
    {
        FarmhandActionEffectClass.MovesActor => "moves_actor",
        FarmhandActionEffectClass.RequiresPlace => "requires_place",
        FarmhandActionEffectClass.Produces => "produces",
        FarmhandActionEffectClass.Consumes => "consumes",
        _ => throw new ArgumentOutOfRangeException(nameof(effectClass)),
    };
}

/// <summary>
/// One declared effect, with the SEAM that observes it - because a declaration nothing can check is prose, and prose is
/// what this field replaces.
///
/// <para>
/// <see cref="ObservedBy"/> is read per class, and each class has exactly one kind of authority:
/// </para>
/// <list type="bullet">
/// <item><see cref="FarmhandActionEffectClass.MovesActor"/> - the STATE THE EXECUTOR ACTUALLY WRITES, as the symbol the
/// handler contains (<c>LocalMoveSpec</c> for a walk, <c>warpFarmer</c> for a change of map). A subject the Mod never
/// writes is a subject nothing moves.</item>
/// <item><see cref="FarmhandActionEffectClass.RequiresPlace"/> - THE PREDICATE THE HANDLER ALREADY REFUSES WITH, as the
/// symbol the handler contains (<c>SleepAndAdvanceDayLifecycle.HomeOf</c>). A precondition the handler does not enforce
/// is an invented one.</item>
/// <item><see cref="FarmhandActionEffectClass.Produces"/> - WHAT A RECEIPT ALREADY PROVES: <c>postcondition</c> for the
/// row's own postcondition name, or a key of the descriptor's <see cref="FarmhandActionDescriptor.OutputFacts"/>. The
/// generic <c>native_action_postcondition</c> proves that the native call resolved and NOT which resource appeared, so it
/// is never admitted here - that gap is named by
/// <see cref="FarmhandActionEffects.ResourceUnprovenByTheReceipt"/> rather than papered over.</item>
/// <item><see cref="FarmhandActionEffectClass.Consumes"/> - THE REFUSAL THE HANDLER ALREADY ANSWERS WHEN THE RESOURCE IS
/// ABSENT, as a reason-code literal (<c>seed_not_owned_in_pack</c>). A consumption has no receipt of its own: it is
/// observable exactly where the Mod says "you do not have it".</item>
/// </list>
/// </summary>
/// <param name="Subject">What moves, what must hold, or which resource - in the engine's or the pack's own words.</param>
/// <param name="ObservedBy">The seam, read as its class says above.</param>
public sealed record FarmhandActionEffect(FarmhandActionEffectClass Class, string Subject, string ObservedBy);

/// <summary>
/// What ONE action declares about the world a later step can require: the effects it has, or the reason it has none.
///
/// <para>
/// ONE OF THE TWO IS ALWAYS SAID. An empty list with no reason is the silence this field replaces - the same shape
/// <see cref="FarmhandChoreDeclaration.LeavesRows"/> and <see cref="FarmhandClearingDeclaration.Destructive"/> were given,
/// and for the same reason: a default would let the next row stay silent without noticing that silence is the answer
/// nobody can act on. `ActionEffectDeclarationCoverageTests` refuses both halves of the pair at once.
/// </para>
/// </summary>
/// <param name="Declared">The effects this action has, each with the seam that observes it.</param>
/// <param name="None">Why this action has none, from <see cref="NoneReasons"/>, or null when <paramref name="Declared"/> says it.</param>
public sealed record FarmhandActionEffects(IReadOnlyList<FarmhandActionEffect> Declared, string? None = null)
{
    /// <summary>The step only reads: its `effect` is `read`, and what it returns is a reading no later step can require.</summary>
    public const string ObservationOnly = "observation_only";

    /// <summary>
    /// The change is the actor's OWN body - the tool she holds, the wearable she has on, the mount under her, the emote
    /// or the facing - and the Mod re-resolves all of it at execution, so no step can depend on having set it.
    /// </summary>
    public const string ActorBodyOnly = "actor_body_only";

    /// <summary>
    /// The change is confined to the row the action ADDRESSED: a machine's held object, a cask, a sign's text, a pond,
    /// a gate, a light, a colour, a rotation, a pet's mood, a villager's friendship. The tile rule already orders a later
    /// step on that row, and nothing outside it moved.
    /// </summary>
    public const string AddressedRowOnly = "addressed_row_only";

    /// <summary>
    /// The step writes a record the GAME owns - a quest or order accepted, a modal or dialogue answered, a level-up
    /// choice made, a chat line posted, an entity named - and the plan's vocabulary has no requirement that reads it.
    /// </summary>
    public const string GameOwnedLedger = "game_owned_ledger";

    /// <summary>
    /// THE HONEST GAP, declared rather than smoothed over: the action really does move a resource in or out of the pack,
    /// and no receipt fact names WHICH. Its postcondition is the generic `native_action_postcondition` and it publishes no
    /// `outputFact`, so `produces` could only be backed by prose. Giving the row a receipt fact is what closes it.
    ///
    /// <para>
    /// AND IT NAMES THE RESOURCE IT CANNOT PROVE, because a bare `resource_unproven_by_the_receipt` is the same hole
    /// wearing a word: it says a gap exists without saying where to stand to close it, and the next reader cannot tell two
    /// rows apart - `chop_tree` whose receipt never names the wood it drops and `refill_watering_can` whose receipt
    /// already carries `water_before`/`water_after`/`water_max` and only lacks the name. The resource is the engine's or
    /// the pack's own word for it (`pack_item`, `crop_produce`, `watering_can_water`), spelled as
    /// <c>resource_unproven_by_the_receipt:&lt;resource&gt;</c>, so the reason a row gives IS the fact a receipt change
    /// would have to publish.
    /// </para>
    /// </summary>
    public const string ResourceUnprovenByTheReceiptPrefix = "resource_unproven_by_the_receipt";

    /// <summary>The gap marker for ONE action: the resource that action moves and its receipt cannot name.</summary>
    public static string ResourceUnprovenByTheReceipt(string resource) =>
        IsResourceWord(resource)
            ? $"{ResourceUnprovenByTheReceiptPrefix}:{resource}"
            : throw new InvalidOperationException($"'{resource}' is not a resource word, so it cannot say which resource a receipt fails to prove.");

    /// <summary>The absence reasons: what a row declares when it has NO resource to prove.</summary>
    public static readonly IReadOnlyList<string> AbsenceReasons = Array.AsReadOnly(new[]
    {
        ObservationOnly,
        ActorBodyOnly,
        AddressedRowOnly,
        GameOwnedLedger,
    });

    /// <summary>
    /// Whether a row may carry this reason for having no effect: one of the four absences, or the gap marker with the
    /// resource it names - never the marker alone.
    /// </summary>
    public static bool IsAdmitted(string reason)
    {
        if (AbsenceReasons.Contains(reason, StringComparer.Ordinal)) return true;
        string prefix = ResourceUnprovenByTheReceiptPrefix + ":";
        return reason.StartsWith(prefix, StringComparison.Ordinal) && IsResourceWord(reason[prefix.Length..]);
    }

    /// <summary>
    /// The shape a resource word has: lower snake case, 2 to 64 characters - the same shape an effect's `subject` uses,
    /// so the resource named here is the word a `produces`/`consumes` row would declare once the receipt names it.
    /// </summary>
    private static bool IsResourceWord(string value) =>
        value.Length is >= 2 and <= 64
        && value[0] is >= 'a' and <= 'z'
        && value.All(character => character is >= 'a' and <= 'z' or >= '0' and <= '9' or '_');
}

/// <summary>Versioned descriptor contract owned exclusively by Mod registration.</summary>
/// <remarks><see cref="WatchdogMs"/> is the descriptor-owned static execution
/// budget for Body Program nodes of this action (default 60s). It is a Mod
/// registration fact, not an Agent-facing field: the Mod derives a fresh
/// absolute deadline at admission time (watchdog authority decision
/// 2026-09-20). `navigate_to_destination` declares an action-specific 10-minute
/// budget matching its ordinary-pipeline deadline ceiling.</remarks>
/// <param name="TargetFamily">
/// The <see cref="FarmhandActionDescriptor"/>'s snapshot family: the `BridgeSnapshot` array that supplies this
/// action's targets, or null for an action that addresses nothing a snapshot publishes.
///
/// <para>
/// Declared because the two halves of every action are otherwise unconnected: `Discover*` publishes rows and the
/// per-action preflight refuses them, both in this assembly, with nothing naming which family belongs to which
/// action. Eight shipped defects are that one shape - `treeChopSourceTargets` published a health predicate the chop
/// preflight did not accept, `forageTargets` published no `observationId` for a binding the action required,
/// `shippingBinTargets` was organised by pack slot while `ship_item` wanted an item id, `rockSourceTargets` filtered
/// `health == 1` so every real ore was invisible, `cropTargets` counted a season-killed crop as harvestable, and
/// `enter_exit` consulted only `location.doors` while the snapshot published edge warps too.
/// </para>
/// <para>
/// The name is the WIRE field (`cropTargets`, not `CropTargets`), because that is what a caller reads and what a
/// refusal should tell it to read. `TargetFamilyRoundTripTests` derives its population from these declarations and
/// fails by name for any action whose family the snapshot does not publish, or whose published rows its own
/// preflight refuses.
/// </para>
/// </param>
/// <param name="Clears">
/// The OCCUPANTS this action removes, in the engine's own names for them (`weed` for `Object.IsWeeds`,
/// `quarry_boulder` for `ResourceClump.quarryBoulderIndex`, `grass` for the `Grass` terrain feature), WITH the price
/// of one swing (<see cref="FarmhandClearingCost"/>), or null for an action that clears nothing.
///
/// <para>
/// Declared because a `clear_step_blocked` refusal has to name an action the caller can dispatch AND let it weigh that
/// dispatch against walking around: the alternative - a kind-to-action table beside the catalog - is the defect this
/// file already pays for elsewhere, because the table would keep naming an action after that action stopped accepting
/// the occupant. The join reads this field (<see cref="GameBuddy.Stardew.Core.ClearingActionSurface"/>), so a
/// declaration and its consequence are one edit.
/// </para>
/// <para>
/// Only the actions that OPEN a route declare it: `harvest_crop` takes a crop off a tile the crop was never blocking,
/// `clear_hoedirt` takes soil that was never a wall, and `harvest_bush` HARVES a bush that is squarely in the way -
/// which is why a bush answers `no_published_action_clears:bush` instead of advertising a harvest as a way through. An
/// occupant left undeclared is reported as `no_published_action_clears:&lt;kind&gt;` rather than guessed at.
/// </para>
/// <para>
/// THIS IS NOT THE CHORE FIELD, AND WIDENING IT TO BE ONE IS THE DEFECT TO AVOID. A settlement owes the remainder of
/// the work it finished, and that question was once answered from here - which made every settlement of an action that
/// stood in nobody's way say `未测`, because 9 of 106 registrations open a route while far more take a unit of work out
/// of a family. The chore is <see cref="FarmhandActionDescriptor.Chore"/>; this field stays the routing answer, and the
/// two are different questions about the same action.
/// </para>
/// <para>
/// A declaration also says whether its swing DESTROYS what the player put there
/// (<see cref="FarmhandClearingDeclaration.Destructive"/>), because the `for_each` heal dispatches what it reads here on
/// a tile nobody asked it to work. A route that has to go THROUGH a crop is not a route: the crop is the goal, not the
/// obstruction.
/// </para>
/// </param>
/// <param name="Synthetic">
/// This action performs its effect without the NPC counter the player would use.
///
/// <para>
/// WHY IT IS DECLARED. `build_farm_building` deducts the `Data/Buildings` cost and materials itself and calls
/// `GameLocation.buildStructure` directly: it never opens Robin's carpenter menu, never waits for the hours she works, and
/// never joins her build queue. That is a deliberate product decision, and before this field it was indistinguishable
/// from a normal counter purchase - the descriptor, the artifact and the receipt all described a building that appeared,
/// and none of them said the transaction a player would have made at her counter never happened. A caller reading the
/// published surface could not tell the two apart.
/// </para>
/// <para>
/// FALSE IS THE DEFAULT AND IS NOT PUBLISHED: an action that does go through the counter says nothing, and the artifact
/// omits the member, so the field is a claim only where the claim is true. `synthetic_effect_undeclared`
/// (`integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/SyntheticEffectDeclarationTests.cs`) derives its
/// population from this catalogue plus the handlers' own placement settlements, so an action that starts bypassing a
/// counter without saying so fails there by name.
/// </para>
/// </param>
/// <param name="ChargedFootprint">
/// What the rectangles ONE charged use covers do to the tiles the request did not name, or null for an action that takes no
/// <c>charge</c>. Declared because a <c>charge</c> argument is a claim about a rectangle no request names a tile of, so the
/// handler either walks that rectangle before the swing (<see cref="FarmhandChargedFootprintDeclaration.Prechecked"/>) or
/// states why nothing can be lost there - and a missing declaration is named
/// <c>charged_footprint_unchecked:&lt;action&gt;</c> by `ChargedFootprintDeclarationTests` rather than passing silently.
/// </param>
/// <param name="Chore">
/// What this action's SUCCESS takes out of the work its <see cref="TargetFamily"/> publishes, or null on an action whose
/// family nobody has had to answer for yet. <see cref="FarmhandChoreDeclaration"/> states why `Clears` is the wrong field
/// to ask and why `TargetFamily` alone cannot answer; here, one row says what the answer buys: the settlement mints
/// <c>chore=&lt;family&gt;</c> into its own evidence (<see cref="FarmhandActionCatalog.ChoreEntry"/>), and the Host counts
/// what is left of that family from the reading it already holds (`host/src/fact-brief.ts#remainderSentence`). A step
/// that consumes no family says so with a token from <see cref="FarmhandChoreDeclaration.LeavesRowsReasons"/> instead of
/// staying silent, because silence is what the remainder clause has to report as `未测`.
/// </param>
/// <param name="Effects">
/// What this action REQUIRES of the world and what it CHANGES, in the four classes that decide whether a later step can
/// depend on it (<see cref="FarmhandActionEffectClass"/>), or the reason it has none. Null only on a row that is not an
/// action: every registration states one or the other, and `ActionEffectDeclarationCoverageTests` fails by name on a row
/// that states neither.
/// </param>
public sealed record FarmhandActionDescriptor(IReadOnlyList<FarmhandActionArgument> Arguments, IReadOnlyDictionary<string, string> OutputFacts, IReadOnlyList<FarmhandActionResourceTemplateClaim> ResourceTemplate, string Effect, string Postcondition, string? NativeBinding = null, FarmhandActionObservationBindingDescriptor? SceneTarget = null, FarmhandExecutionAcceptanceFacts? Acceptance = null, FarmhandActionApproachRequirement? Approach = null, long WatchdogMs = FarmhandActionCatalog.DefaultWatchdogMs, string? TargetFamily = null, FarmhandClearingDeclaration? Clears = null, bool Synthetic = false, FarmhandChargedFootprintDeclaration? ChargedFootprint = null, FarmhandChoreDeclaration? Chore = null, FarmhandActionEffects? Effects = null);
/// <summary>The only ordinary-Farmhand operation membership and descriptor source.</summary>
public sealed record FarmhandActionRegistration(string ActionId, string FamilyId, int IdentityVersion, FarmhandActionLifecycle Lifecycle, FarmhandOperationKind Kind, FarmhandActionHandlerGroup? HandlerGroup, FarmhandActionDescriptor? Descriptor = null);
public enum FarmhandActionHandlerGroup { Movement, Farming, Gathering, MachinesAndAnimals, ResourceTools, Expression, WorldLifecycle, Modal }
public static class FarmhandActionHandlerGroupWire
{
    public static string ToWireValue(this FarmhandActionHandlerGroup group) => group switch
    {
        FarmhandActionHandlerGroup.Movement => "movement",
        FarmhandActionHandlerGroup.Farming => "farming",
        FarmhandActionHandlerGroup.Gathering => "gathering",
        FarmhandActionHandlerGroup.MachinesAndAnimals => "machines_and_animals",
        FarmhandActionHandlerGroup.ResourceTools => "resource_tools",
        FarmhandActionHandlerGroup.Expression => "expression",
        FarmhandActionHandlerGroup.WorldLifecycle => "world_lifecycle",
        FarmhandActionHandlerGroup.Modal => "modal",
        _ => throw new ArgumentOutOfRangeException(nameof(group)),
    };
}

public static partial class FarmhandActionCatalog
{
    /// <summary>
    /// One native chat line's worth of text. The native ingress is a single 896-px line (ChatBox.cs:91) that stops
    /// accepting input once the text would overrun it (ChatTextBox.cs:39), so a longer payload is not a chat line at
    /// all. It lives HERE, on the Core side, because both the wire validator and the Mod handler must read the same
    /// number - an argument the wire accepts but the handler refuses (or the reverse) is a registered capability that
    /// cannot be invoked, which is the defect `quantity` once was.
    /// </summary>
    public const int ChatMessageMaximumLength = 256;

    public static readonly IReadOnlyList<string> EmoteEnum = Array.AsReadOnly(new[]
    {
        "happy", "sad", "heart", "exclamation", "note", "sleep", "game", "question",
        "x", "pause", "blush", "angry", "yes", "no", "sick", "laugh", "surprised",
        "hi", "taunt", "uh", "music"
    });

    public static readonly IReadOnlyList<string> DirectionEnum = StardewFacingDirections.Values;

    /// <summary>
    /// The two ways a displayed <c>LevelUpMenu</c> can be settled, plus the ordinary confirmation.
    ///
    /// <c>confirm</c> is legal only for an ordinary level and <c>branch_a</c>/<c>branch_b</c> only for a
    /// profession milestone; the Mod refuses the other pairings by name. There is deliberately no "pick the
    /// first branch" value: which professions level 10 offers depends on the level-5 choice
    /// (<c>LevelUpMenu.cs:428-436</c>), so a default would decide the companion's growth path for it.
    /// </summary>
    public static readonly IReadOnlyList<string> LevelUpChoiceEnum = LevelUpChoices.Values;

    /// <summary>Semantic tool selector for equip_tool/v2. Mod resolves a canonical
    /// category to the deterministically best owned item; slot stays private.
    ///
    /// `lantern` is the word a tool action needs when the tool it drives is neither a resource tool nor a weapon:
    /// `toggle_tool_light` acts through the actor's own `Lantern`. It is published here rather than hidden because the
    /// vocabulary is the ONE place a `tool:&lt;category&gt;` claim, an `equip_tool` selector and a `toolSlots[].category`
    /// all read, and a second list of words beside it is the two-spellings defect this file keeps paying for.</summary>
    public static readonly IReadOnlyList<string> ToolEnum = StardewToolCategories.Values;

    private static readonly IReadOnlyList<FarmhandActionResourceTemplateClaim> EmbodiedActorResource = Array.AsReadOnly(new[]
    {
        new FarmhandActionResourceTemplateClaim("embodied_actor", FarmhandResourceTemplateValue.ScopePlayer),
    });

    /// <summary>
    /// The SAME claim shape as <see cref="EmbodiedActorResource"/>, with the TOOL the handler needs as its subject:
    /// `tool:&lt;category&gt;` plus the upgrade-level requirement that handler enforces. It is a resource claim and not a
    /// new descriptor field because it names a native resource the action needs; the one fact the Host cannot derive
    /// from the world and therefore could not plan around (it used to guess, then eat a
    /// `*_not_equipped_in_requested_slot` refusal). Category vocabulary is <see cref="FarmhandActionCatalog.ToolEnum"/>,
    /// the same one `equip_tool` selects on, so a planner can satisfy the claim with the action it already has - and
    /// the handler takes that tool out of the pack instead of requiring it in the actor's hand.
    /// </summary>
    private static IReadOnlyList<FarmhandActionResourceTemplateClaim> ToolResource(string category, FarmhandResourceTemplateValue upgrade) => Array.AsReadOnly(new[]
    {
        new FarmhandActionResourceTemplateClaim("embodied_actor", FarmhandResourceTemplateValue.ScopePlayer),
        new FarmhandActionResourceTemplateClaim($"tool:{category}", upgrade),
    });

    /// <summary>Descriptor-owned static watchdog for ordinary short actions</summary>
    /// (hang protection, not ETA; watchdog authority decision 2026-09-20).</summary>
    public const long DefaultWatchdogMs = 60_000;

    /// <summary>Action-specific Body Program watchdog for navigate_to_destination, matching its own published ceiling.</summary>
    /// <summary>
    /// The ceiling for an ORDINARY action's declared deadline: one minute. It is the FALLBACK for an action whose
    /// registration publishes no watchdog, and it is the same number the Host uses when it sizes a dispatch deadline
    /// (`DEFAULT_DISPATCH_DEADLINE_MS`), so the two sides fall back identically.
    ///
    /// Both sides otherwise read the action's OWN published watchdog: `BridgeSession.IsFreshExecutionRequest` accepts
    /// a deadline up to `descriptor.WatchdogMs`, and the Host sizes the deadline from that same number. The two used to
    /// disagree - the text below records that this ceiling "was the reason `advance_day` could not converge", while
    /// `IsFreshExecutionRequest` kept its own hard-coded split beside the parameterised ceiling, so a multi-day run's
    /// own `advance_day` was refused by name (`invalid_deadline`).
    /// </summary>
    public const long OrdinaryActionCeilingMs = 60_000;

    public const long NavigationWatchdogMs = 600_000;

    /// <summary>
    /// Action-specific watchdog for the cross-day lifecycle. A co-op night waits
    /// on other players' native ready state, a save, and a new-day transition, so
    /// it cannot fit the 60s ordinary-action ceiling; 10 minutes matches the
    /// navigation ceiling and the lifecycle's own ready-barrier budget.
    /// </summary>
    public const long LifecycleWatchdogMs = 600_000;

    /// <summary>
    /// Every occupant a `ResourceClump` can be that the native tool table prices, in the engine's OWN constant names
    /// (<c>ResourceClump.cs:15-35</c>): <c>stumpIndex</c>, <c>hollowLogIndex</c>, <c>meteoriteIndex</c>,
    /// <c>boulderIndex</c>, <c>quarryBoulderIndex</c> and the four <c>mineRock*Index</c> rows.
    ///
    /// <para>
    /// One list for both clump actions, because which clump a swing removes is a property of the CLUMP
    /// (<c>ResourceClump.performToolAction</c>) - neither action picks its tool family, so neither can address a subset.
    /// </para>
    /// <para>
    /// Declared ABOVE <see cref="Registrations"/> because static field initializers run in declaration order: a list
    /// below the catalog it feeds is still null when the catalog is built, which the compiler reports as a possible null
    /// argument and which would have thrown at type initialization.
    /// </para>
    /// </summary>
    private static readonly string[] ClumpOccupants =
    {
        "stump", "hollow_log", "meteorite", "boulder", "quarry_boulder",
        "mine_rock_1", "mine_rock_2", "mine_rock_3", "mine_rock_4",
    };

    /// <summary>The word a settlement publishes before the family its work consumed, so the reader can count what is
    /// left of that family from the reading it already holds (`fact-brief.ts#remainderSentence`).</summary>
    public const string ChoreField = "chore";

    /// <summary>
    /// The one family this action's WORK consumes - the family a finished step leaves a remainder in - or null.
    ///
    /// <para>
    /// WHY THIS EXISTS AT ALL. Measured `round69`: a script of 16 nodes cut six weeds out of a field that has more, the
    /// settlement said `16/16 步做成了`, and the run then sat idle for 2.8 minutes - nothing in the answer said how much
    /// of the same chore was left. The reader can count that remainder from the world reading it already holds; what it
    /// cannot derive is WHICH family a step consumed, and that is this catalogue's declaration.
    /// </para>
    /// <para>
    /// IT READS THE DESCRIPTOR'S <see cref="FarmhandActionDescriptor.Chore"/> AND NOTHING ELSE - not `Clears`, which
    /// answers a ROUTING question and is declared only on the nine actions that open a route, and not `TargetFamily`,
    /// which says which family SUPPLIES the targets and is true of actions that finish nothing
    /// (`machine_inspect`, `ship_item`). Measured `round70`: the `Clears` form answered `未测` for 14 of 14 delivered
    /// batches, because a harvest never stood in anybody's way.
    /// </para>
    /// <para>
    /// IT COSTS NO WORLD READ: the claim is a descriptor fact this catalogue already publishes.
    /// </para>
    /// </summary>
    /// <summary>
    /// Where the body must stand to work the action <paramref name="actionId"/> names, or null when its row declares no
    /// approach relation.
    ///
    /// <para>
    /// THE APPROACH LEG READS THIS, which is the whole point of it: <c>TryBeginToolApproach</c> is handed an action id and
    /// nothing about its geometry, so the stand tile it picks has to be chosen for the action that will stand there. Asking
    /// the catalogue rather than hard-coding an adjacency keeps the two halves of the leg - "is she already where this
    /// action can be done from?" and "where may she be sent?" - reading one declaration.
    /// </para>
    /// </summary>
    public static FarmhandActionApproachRequirement? ApproachOf(string? actionId) => DescriptorOf(actionId)?.Approach;

    /// <summary>The one descriptor an action id is registered with, or null for an id the catalogue does not own.</summary>
    public static FarmhandActionDescriptor? DescriptorOf(string? actionId) =>
        actionId is null
            ? null
            : Registrations
                .FirstOrDefault(registration => string.Equals(registration.ActionId, actionId, StringComparison.Ordinal))
                ?.Descriptor;

    /// <summary>
    /// The family that SUPPLIES this action's targets - the one a body asks when it has to mint an identity the caller did
    /// not send - or null on an action that addresses something no discovery family publishes.
    ///
    /// <para>
    /// IT IS THE DECLARATION, READ AT THE SITE THAT NEEDS IT. An action whose `expectedTargetId` may be absent resolves it
    /// on the game thread (<see cref="FarmhandActionArgument.ResolvedAtExecution"/>), and the family it must ask is the one
    /// its own row already names for its discovery, its chore and its settlement. A handler that restated the family would
    /// be a second authority for the same fact, one catalogue edit behind.
    /// </para>
    /// </summary>
    public static string? TargetFamilyOf(string? actionId) =>
        DescriptorOf(actionId)?.TargetFamily is { Length: > 0 } family ? family : null;

    /// <summary>
    /// The occupants this action's row declares its swing removes (<see cref="FarmhandActionDescriptor.Clears"/>), or null.
    /// A refusal about a tile this action was aimed at names them, so the words come from the declaration rather than from
    /// a second list beside the handler.
    /// </summary>
    public static FarmhandClearingDeclaration? ClearsOf(string? actionId) => DescriptorOf(actionId)?.Clears;


    public static string? ChoreFamilyOf(string? actionId)
    {
        FarmhandActionDescriptor? descriptor = DescriptorOf(actionId);
        if (descriptor?.Chore is not { Consumes: true }) return null;
        return descriptor.TargetFamily is { Length: > 0 } family ? family : null;
    }

    /// <summary>
    /// The ONE spelling of the clause: `chore=&lt;family&gt;`, or null for a family nobody named.
    ///
    /// <para>
    /// ONE FUNCTION, TWO FORMS, ONE VALUE. The family itself is the declaration (`ChoreFamilyOf` for a settled action,
    /// `PassChoreFamily` for a finished pass) and from that value three spellings are minted: the receipt's
    /// `evidence.detail` appends this clause after a `;`, a `for_each` pass's verdict line appends it after a `:`, and the
    /// same family travels as a TYPED field (`LocalExecutionReceipt.Chore` -> `BodyProgramJournalNode.Chore` -> the wire
    /// node's `chore`). Both string seams and the typed field read the one family value, and both string seams spell it
    /// through this function, so a clause and a field can never name different families.
    /// </para>
    /// <para>
    /// WHY THAT MATTERS RATHER THAN "they agree today": a reader that parses a string cannot be deleted while the fact it
    /// guesses at is spelled only in the string. `host/src/fact-brief.ts` did exactly that - it found `chore=` with
    /// `indexOf` in `evidence.detail` - and a space, a reordering or a renamed key turned a finished chore into
    /// `未测`. The field is what makes the parser deletable; this function is what keeps the string it replaces honest
    /// until the last reader leaves.
    /// </para>
    /// </summary>
    public static string? ChoreClause(string? family) => family is null ? null : $"{ChoreField}={family}";

    /// <summary>One descriptor's effects: the classes it has, each with its own seam.</summary>
    private static FarmhandActionEffects Effects(params FarmhandActionEffect[] declared) =>
        new(Array.AsReadOnly(declared), null);

    /// <summary>One descriptor's answer that it has no effect, with an admitted reason from <see cref="FarmhandActionEffects.IsAdmitted"/>.</summary>
    private static FarmhandActionEffects None(string reason) =>
        FarmhandActionEffects.IsAdmitted(reason)
            ? new FarmhandActionEffects(Array.AsReadOnly(Array.Empty<FarmhandActionEffect>()), reason)
            : throw new InvalidOperationException($"effect reason '{reason}' is not in the declared set");

    /// <summary>
    /// The gap marker for one action: it moves <paramref name="resource"/> and its receipt does not say so. The resource
    /// is the word a `produces`/`consumes` row would declare, which is what makes the marker a to-do rather than a shrug.
    /// </summary>
    private static string Unproven(string resource) => FarmhandActionEffects.ResourceUnprovenByTheReceipt(resource);

    /// <summary>Her place changed: `writtenBy` is the symbol the executor writes it through.</summary>
    private static FarmhandActionEffect MovesActor(string subject, string writtenBy) =>
        new(FarmhandActionEffectClass.MovesActor, subject, writtenBy);

    /// <summary>The handler refuses unless `refusedByPredicate` holds where she stands.</summary>
    private static FarmhandActionEffect RequiresPlace(string place, string refusedByPredicate) =>
        new(FarmhandActionEffectClass.RequiresPlace, place, refusedByPredicate);

    /// <summary>A receipt fact (`postcondition`, or an `outputFact` key) already proves the resource is in hand.</summary>
    private static FarmhandActionEffect Produces(string resource, string provedByReceiptFact) =>
        new(FarmhandActionEffectClass.Produces, resource, provedByReceiptFact);

    /// <summary>The handler refuses with the reason code `refusedBy` when the resource is not held.</summary>
    private static FarmhandActionEffect Consumes(string resource, string refusedBy) =>
        new(FarmhandActionEffectClass.Consumes, resource, refusedBy);

    public static readonly IReadOnlyList<FarmhandActionRegistration> Registrations = Array.AsReadOnly(new[]
    {
        E("move_to_tile", "movement_navigation", FarmhandActionHandlerGroup.Movement, MoveToTileA()),
        E("equip_tool", "body_tools", FarmhandActionHandlerGroup.ResourceTools, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("tool", "string", ToolEnum) }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "native_action_postcondition", "Game1.player.CurrentToolIndex"), FarmhandActionLifecycle.Published, "toolSlots"),
        // Native 1.6 minecart travel is a distinct action, not a warp objective
        // family. Both the Mod's execution parser and FarmhandExecutionAcceptance
        // are exact-shape allow-lists with no optional-argument concept, so a
        // second argument shape means a second action: `enter_exit` stays {x,y}
        // (one native transition at the source tile) and `ride_minecart` declares
        // {x,y,expectedTargetId} where x,y is the minecart STATION tile and
        // expectedTargetId selects one advertised (station, destination) ride.
        // LiveVerified: the target-version native-local gate passed
        // (fixtures/stardew/RUNBOOK.md) on the repaired fixture (scenario name +
        // real UnlockCondition); publication review is still owed for the final
        // `published` rung.
        E("ride_minecart", "transport_warps", FarmhandActionHandlerGroup.Movement, MinecartRide() with { Approach = FarmhandActionApproachRequirement.Adjacent }, FarmhandActionLifecycle.LiveVerified, "minecartTargets"),
        // The bus has no reusable UI-free warp seam: its fare, the driver check,
        // the control freeze and the cutscene all live inside
        // BusStop.answerDialogue("Bus_Yes"). This action therefore drives the
        // native ticket interaction and waits for the arrival the game itself
        // produces (see farmhandexecutioncontroller.busactions.cs).
        E("ride_bus", "transport_warps", FarmhandActionHandlerGroup.Movement, new FarmhandActionDescriptor(
            Array.Empty<FarmhandActionArgument>(),
            new Dictionary<string, string>(),
            EmbodiedActorResource,
            "write",
            "bus_arrived",
            "BusStop.checkAction+answerDialogue"), FarmhandActionLifecycle.LiveVerified),
        E("select_mine_elevator_floor", "world_navigation", FarmhandActionHandlerGroup.Movement, ElevatorFloor(), FarmhandActionLifecycle.LiveVerified, "mineElevatorFloorTargets"),
        E("use_raft", "water_travel", FarmhandActionHandlerGroup.Movement, SelfWalked(ResolvesToolSlotAtExecution(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("slot", "integer", null, AutoSelectedToolSlotMeaning), new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap) }, new Dictionary<string, string>(), ToolResource("raft", FarmhandResourceTemplateValue.AnyUpgrade), "write", "raft_launched"))), FarmhandActionLifecycle.LiveVerified, "raftTargets"),
        // approachRequirement IS declared here, as `self_walked`: both handlers walk the actor in themselves
        // (`TryBeginToolApproach`), so "you must already stand beside this" would be false and stating a distance
        // would be a second, invented spelling of the leg. Declaring nothing was worse than either - `plan_shape`
        // then answered `approach_requirement_undeclared`, which the model cannot tell from "no constraint".
        //
        // The declaration lives on `FarmhandActionCatalog` and `FarmhandActionSurfacePublication` (the
        // `action-surface.v1.json` artifact), and `BridgeSession` also publishes it on the `hello_ack`
        // `FarmhandActionDescriptorWire` so `plan_shape` can answer with it.
        E("mount_transport", "animal_transport", FarmhandActionHandlerGroup.Movement, SelfWalked(TileA(null, null, "horse_mounted", ("x", "integer"), ("y", "integer"), ("expectedTargetId", "string"))), FarmhandActionLifecycle.LiveVerified, "horseTargets"),
        E("enter_mine", "world_navigation", FarmhandActionHandlerGroup.Movement, SelfWalked(TileA(null, null, "mine_entered", ("x", "integer"), ("y", "integer"), ("expectedTargetId", "string"))), FarmhandActionLifecycle.LiveVerified, "mineEntranceTargets"),
        // The way OUT of a mine level, and its own action rather than an `enter_mine` argument: the level's exit ladder
        // (Buildings tile 115) opens the game's `ExitMine` question, whose Leave response performs the warp itself
        // (MineShaft.cs:3073-3081 -> GameLocation.cs:12388-12401). `enter_mine` owns the descent ladder (173) and
        // refuses this tile by name with `use_action=exit_mine`; this action owns 115 and refuses 173 the same
        // way. Round30 measured the gap: a companion inside a freshly generated level was published no ladder at all
        // and stayed in the mine until it passed out. Experimental: it has no live gate yet, and promotion to
        // LiveVerified is a separate catalog edit owned by the parent.
        // AND IT RESOLVES ITS OWN TARGET: the floor is what the caller knows, the ladder is what the game thread can
        // count. `ResolvedTargetAtExecutionDeclarationTests` holds this declaration, and the four facility actions that
        // keep `expectedTargetId` mandatory (ship_item, enter_mine, ride_minecart, shop_purchase) stay that way because
        // their scope can hold two of the thing - which is the same test's other half.
        E("exit_mine", "world_navigation", FarmhandActionHandlerGroup.Movement, SelfWalked(ResolvesTargetAtExecution(TileA(null, null, "mine_left", ("x", "integer"), ("y", "integer"), ("expectedTargetId", "string")), ResolvedMineExitLadderMeaning)), FarmhandActionLifecycle.LiveVerified, "mineEntranceTargets"),
        // `enter_exit` resolves a warp from (x,y) and refuses when the actor is more than one tile from it
// (`Utility.tileWithinRadiusOfPlayer(sourceX, sourceY, 1, player)`), so the body must already stand beside the
// door. Measured 2026-10-25: the companion submitted this as a one-node program from its bed six tiles away and
// learned the precondition only by being refused. Declared here so `plan_shape` can say it instead.
E("enter_exit", "movement_navigation", FarmhandActionHandlerGroup.Movement, Transition(), FarmhandActionLifecycle.Published, "warps"),
        // till_soil drives the actor's own Hoe: the handler takes the hoe its claim names before tilling
        // (`tool_not_owned:hoe` when the pack holds none), so the hoe is an unconditional requirement - declared the way
        // water_crop declares its can, and for the same reason: a planner cannot see a tool requirement the surface never
        // states. Which hoe is NOT declared (the handler accepts any upgrade level). Its arguments are {x,y,charge}: the
        // Mod derives the target identity it uses for the approach leg itself (`till_soil_x_y`), so there is no id for
        // the caller to copy, and `charge` is how far the actor charges the hoe before ONE native use - `0` covers
        // exactly the named tile, 1..5 the engine's own rectangle up to the held hoe's ceiling.
        //
        // AND IT DECLARES THE CARDINAL STANCE, because a charged use is AIMED BY THE FACING: `Tool.tilesAffected` derives
        // its rectangle from `who.FacingDirection` (`Tool.cs:919`), so a target on a diagonal is on no axis the tool can
        // point down. `RefuseToolCharge` refuses exactly that (`charge_needs_cardinal_stance`), which is the refusal this
        // declaration is what keeps from arriving after a walk - measured 2026-11-22, the same shape `sweep_scythe` had in
        // `round92`, and `ChargedFootprintDeclarationTests` holds this pairing over every row that accepts a charge.
        E("till_soil", "farming_crops", FarmhandActionHandlerGroup.Farming, Charged(SelfWalked(TileA(null, ToolResource("hoe", FarmhandResourceTemplateValue.AnyUpgrade), "native_action_postcondition", ("x","integer"),("y","integer"),("charge","integer")), ApproachStance.Cardinal)), FarmhandActionLifecycle.Published, "soilTiles"),
        // ONE LOOSE THING, ONE PICKING ID: the row publishes the kind (`forage` = the object on the tile, `item` = the magnet's
        // ground chunk), so the Mod dispatches on it and `pickup_forage` is gone; what each half knew survives as its own terminal.
        E("pickup_item", "inventory_items", FarmhandActionHandlerGroup.Gathering, Finishes(SelfWalked(ResolvesTargetAtExecution(PickupSubject()))), FarmhandActionLifecycle.Published, "itemTargets"),
        // water_crop drives the actor's own WateringCan: the handler selects the can its claim names before watering
        // (`tool_not_owned:watering_can` when the pack holds none), so the can is an unconditional requirement.
        // Which can is NOT declared: the handler accepts any upgrade level (its `watering_can_empty` refusal is about
        // the can's water, runtime state a planner cannot read from the surface). Its `charge` is till_soil's argument
        // for the same reason: one native use covers the engine's charged footprint, and `0` keeps the single tile.
        E("water_crop", "farming_crops", FarmhandActionHandlerGroup.Farming, Finishes(Charged(SelfWalked(ResolvesTargetAtExecution(TileA(null, ToolResource("watering_can", FarmhandResourceTemplateValue.AnyUpgrade), "native_action_postcondition", ("x","integer"),("y","integer"),("expectedTargetId","string"),("charge","integer"))), ApproachStance.Cardinal), FarmhandChargedFootprintDeclaration.NonDestructive)), FarmhandActionLifecycle.Published, "cropTargets"), E("plant_seed", "farming_crops", FarmhandActionHandlerGroup.Farming, Leaves(SelfWalked(PlantedTarget()), FarmhandChoreDeclaration.RowPairsAStackWithATile), FarmhandActionLifecycle.Published, "seedTargets"), E("fertilize_tile", "farming_crops", FarmhandActionHandlerGroup.Farming, Leaves(SelfWalked(SlotItemTarget()), FarmhandChoreDeclaration.RowPairsAStackWithATile), FarmhandActionLifecycle.Published, "fertilizerTargets"),
        E("machine_inspect", "machines_processing", FarmhandActionHandlerGroup.MachinesAndAnimals, Leaves(SelfWalked(MachineInspect()), FarmhandChoreDeclaration.SubjectSurvivesTheWork), FarmhandActionLifecycle.Published, "machineTargets"), E("machine_load", "machines_processing", FarmhandActionHandlerGroup.MachinesAndAnimals, Leaves(SelfWalked(ResolvesTargetAtExecution(MachineLoad())), FarmhandChoreDeclaration.SubjectSurvivesTheWork), FarmhandActionLifecycle.Published, "machineTargets"), E("machine_collect_output", "machines_processing", FarmhandActionHandlerGroup.MachinesAndAnimals, Leaves(SelfWalked(ResolvesTargetAtExecution(Target())), FarmhandChoreDeclaration.WorkIsNotARow), FarmhandActionLifecycle.Published, "machineTargets"),
        E("collect_animal_product", "animals_pets", FarmhandActionHandlerGroup.MachinesAndAnimals, Finishes(SelfWalked(SlotTarget(ItemSlotMeaning))), FarmhandActionLifecycle.Published, "animalProductTargets"), E("feed_animal", "animals_pets", FarmhandActionHandlerGroup.MachinesAndAnimals, Finishes(SelfWalked(SlotTarget(ItemSlotMeaning))), FarmhandActionLifecycle.Published, "feedTroughTargets"), E("use_item", "inventory_items", FarmhandActionHandlerGroup.MachinesAndAnimals, Described(new[] { new FarmhandActionArgument("slot", "integer", null, ItemSlotMeaning), new FarmhandActionArgument("expectedQualifiedItemId", "string") }), FarmhandActionLifecycle.Published, "foodTargets"),
        // ONE CROP ROW, ONE HARVEST ID: the row's own `harvestMethod` names the native path (`grab` = hand pick,
        // `scythe` = `HoeDirt.performToolAction`), so the Mod dispatches on it and `scythe_crop` is gone. What the two names
        // each knew survives as arguments: the scythe branch is claimed (`tool_not_owned:scythe`), the slot is the action's
        // own, and `expectedQualifiedItemId` is the BODY's because only a hand pick has an item to promise.
        E("harvest_crop", "farming_crops", FarmhandActionHandlerGroup.Farming, Finishes(SelfWalked(ResolvesTargetAtExecution(ResolvesItemAtExecution(Clears(TileA(null, ToolResource("scythe", FarmhandResourceTemplateValue.AnyUpgrade), "native_action_postcondition", ("x","integer"),("y","integer"),("expectedQualifiedItemId","string"),("expectedTargetId","string")), "scythe", destructive: true, TileOccupantKind.Crop))))), FarmhandActionLifecycle.Published, "cropTargets"), E("place_wood_fence", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, Leaves(SelfWalked(SlotItemTarget("(O)322")), FarmhandChoreDeclaration.RowPairsAStackWithATile), FarmhandActionLifecycle.Published, "woodFenceTargets"), E("place_crab_pot", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, Leaves(SelfWalked(SlotItemTarget("(O)710")), FarmhandChoreDeclaration.RowPairsAStackWithATile), FarmhandActionLifecycle.Published, "crabPotPlacementTargets"), E("bait_crab_pot", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, Finishes(SelfWalked(SlotItemTarget("(O)685"))), FarmhandActionLifecycle.Published, "crabPotTargets"),

        E("place_owned_object", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, ResolvesTargetAtExecution(Leaves(SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, ItemSlotMeaning, ResolvedAtExecution: true), new FarmhandActionArgument("expectedQualifiedItemId", "string"), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "owned_object_placed", "Object.placementAction")), FarmhandChoreDeclaration.SubjectSurvivesTheWork)), FarmhandActionLifecycle.LiveVerified, "worldObjectTargets"),
        // PUTTING A CRAFTED EXPLOSIVE INTO THE WORLD, which the product could not do at all before this row. Measured
        // `multiplayer-loop-73b4a9ec` day 4: a Cherry Bomb (`craft_item` receipt `output=(O)286`) cost 4 copper and 1 coal
        // - the copper she was short of - and no action anywhere could place one, so the fabric was craftable and
        // unusable. `Object.placementAction` dispatches `(O)286`/`(O)287`/`(O)288` (`Object.cs:6353`, `:6388`, `:6423`),
        // so the engine seam existed and only the verb was missing.
        //
        // IT IS NOT `place_owned_object` WITH A BOMB IN THE PACK. That action's postcondition is the placed thing read
        // back from the collection it landed in, and a bomb lands in NO collection: the engine's branch lights a sprite
        // and detonates about 2.4 s later (`TemporaryAnimatedSprite.update`, :1937-1969 -> `GameLocation.explode`), so the
        // postcondition this row declares is `bomb_detonated` and its handler settles on a later tick. The two actions
        // also differ in admission: a bomb's blast can take another player's building, which this row refuses by name.
        //
        // NO TARGET FAMILY, AND THAT IS A STATEMENT RATHER THAN AN OMISSION. `worldObjectTargets` publishes PLACED things
        // with an opaque id; a bomb is placed on a bare tile the caller names itself, and discovery has no row for "a tile
        // a bomb may go on" - inventing one would be a collection nobody derives. So there is no id argument either, and
        // the approach leg this handler starts echoes the tile it was told.
        //
        // LIVE VERIFIED, measured 2026-12-08: `native_use_bomb_v1` armed a Cherry Bomb `(O)286` in slot 5 at Farm 41,3 and the
        // engine's own fuse burned for 1800 ms, so the receipt settled `succeeded` / `bomb_detonated` with all fourteen
        // `BombBlastPolicy.Settle` keys (`settled_by=engine_flag:bomb_sprite_fuse_completed`) and a non-bomb slot refused
        // `bomb_not_held`. That is the gate descriptor's precondition, so the row is `LiveVerified` and
        // `tools/stardew-action-gate-descriptors.mjs` carries its `gate()` row in this same commit.
        E("use_bomb", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, ItemSlotMeaning), new FarmhandActionArgument("expectedQualifiedItemId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "bomb_detonated", "Object.placementAction")), FarmhandActionLifecycle.LiveVerified),
        // Twig litter is removed by its own natural clearing verb, not by the player-object removal action: a strip's twig
        // reaches a planner as `occupantKind: twig` (`TileOccupancy.ObjectKind`) and the native admission is the axe branch
        // (`Object.cs:1182`). The row declares the twig it clears and carries no slot argument because the axe claim alone
        // selects the tool; `remove_placed_item` keeps only player-placed objects and multi-hit containers.
        E("clear_twig", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, ResolvesTargetAtExecution(Finishes(Clears(SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), ToolResource("axe", FarmhandResourceTemplateValue.AnyUpgrade), "write", "placed_item_removed", "Object.performToolAction")), "axe", destructive: false, TileOccupantKind.Twig))), FarmhandActionLifecycle.Published, "worldObjectTargets"),
        E("remove_placed_item", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, ResolvesTargetAtExecution(Finishes(SelfWalked(ResolvesToolSlotAtExecution(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, AutoSelectedToolSlotMeaning), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), ToolResource("axe_or_pickaxe", FarmhandResourceTemplateValue.AnyUpgrade), "write", "placed_item_removed", "Object.performRemoveAction"))))), FarmhandActionLifecycle.LiveVerified, "worldObjectTargets"),
        // PICKING FURNITURE UP IS NOT `remove_placed_item` WITH A DIFFERENT TOOL. Furniture is
        // `Furniture` in `location.furniture` (GameLocation.cs:452), never in `location.objects`, it is
        // addressed by its own tile rather than by a key, and the native pickup
        // (`GameLocation.removeQueuedFurniture`, GameLocation.cs:8074-8101) does not swing a tool at all:
        // it performs the piece's own removal teardown, takes it out of the collection and delivers it to
        // the backpack. So the argument shape carries no `slot` either - which slot receives the piece is
        // the game's own decision (first free slot), exactly as `ship_item` declines to name one.
        //
        // `placed_furniture_picked_up` is the observed postcondition (gone from the collection AND one
        // more in the pack), and the action is registered `Experimental`: it stays off the Agent surface
        // until it passes its own native-local live gate, and promotion is a separate catalog edit owned
        // by the parent.
        E("move_placed_furniture", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, Leaves(SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId", "string", null, "The opaque `placed_furniture` target id of the piece standing on this tile, copied from the `worldObjectTargets` entry of the MOST RECENT observe result. It binds the location, the tile and the item, so it is also what proves the piece is still the one you saw.") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "placed_furniture_picked_up", "GameLocation.removeQueuedFurniture")), FarmhandChoreDeclaration.SubjectSurvivesTheWork), FarmhandActionLifecycle.LiveVerified, "worldObjectTargets"),
        E("break_container", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, Finishes(SelfWalked(ResolvesToolSlotAtExecution(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, AutoSelectedToolSlotMeaning), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), ToolResource("heavy_hitter", FarmhandResourceTemplateValue.AnyUpgrade), "write", "container_source_broken", "BreakableContainer.performToolAction")))), FarmhandActionLifecycle.LiveVerified, "worldObjectTargets"),
        // TURNING A PLACED PIECE IS THE MISSING HALF OF PLACEMENT. The lane can put a piece down
        // (`place_owned_object`), pick it up (`move_placed_furniture`) and repaint a chest
        // (`color_placed_object`), but nothing could turn what is already standing, so every layout the
        // companion built stayed the way the first tile happened to orient it.
        //
        // It is NOT `place_owned_object` with an extra argument: that action's subject is a placement
        // CANDIDATE (a tile plus a backpack slot, the object does not exist yet), and this one's subject is
        // a piece ALREADY in `location.furniture`, named by the same opaque `placed_furniture` id
        // `move_placed_furniture` takes. No slot is declared, because no item is involved.
        //
        // `furniture_rotated` is the observed postcondition: the piece's own `currentRotation` read AFTER the
        // native call differs from the value read before it, the rotated footprint is the one the game's own
        // `Furniture.canBePlacedHere` accepts, and the piece is still standing on the tile it was named on.
        // A rotation that would push the piece into a neighbour is put BACK and refused by name
        // (`furniture_rotation_blocked_by_occupant`), never reported as a success the world does not show.
        //
        // Locked to a live gate on 2026-11-14: `run-stardew-native-local-player-rotate-furniture-smoke.mjs`
        // turned an oak chair 0 -> 1 on the Farm and drove the 0-rotation refusal in the same session.
        E("rotate_furniture", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, Leaves(SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId", "string", null, "The opaque `placed_furniture` target id of the piece standing on this tile, copied from the `worldObjectTargets` entry of the MOST RECENT observe result. It binds the location, the tile and the item, so it is also what proves the piece is still the one you saw.") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "furniture_rotated", "Furniture.rotate")), FarmhandChoreDeclaration.SubjectSurvivesTheWork), FarmhandActionLifecycle.LiveVerified, "worldObjectTargets"),
        // TAKING A FENCE DOWN IS NOT `remove_placed_item` WITH A FENCE IN FRONT OF IT. The fence's own write is
        // `Fence.performToolAction` (Fence.cs:436-474), which overrides the Object-shaped guards that action mirrors:
        // the question "can this tool break THIS fence" is answered by `Fence.IsValidRemovalTool` (Fence.cs:478-513)
        // from `Data/Fences`, and a GATE is a separate branch that only an Axe or a Pickaxe reaches (:447-454).
        // `remove_placed_item`'s `RemovesThisObject` knows none of that, so it would admit a tool the fence refuses and
        // report an uncertain postcondition twelve swings later instead of naming the reason.
        //
        // The native method ALSO returns false on every branch, including the one that destroyed the fence (:473), so
        // success can only be the fence being GONE from `location.objects` plus the drops it produced.
        //
        // The target id is the object identity `remove_placed_item` already publishes for the same fence
        // (`BuildPlacedItemTargetId`): one fence, one id, whichever action takes it down.
        // Locked to a live gate on 2026-11-14: `run-stardew-native-local-player-remove-fence-smoke.mjs` took a
        // wood fence off the Farm in one axe swing, with the tile empty and its `(O)322` drop observed.
        E("remove_fence", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, Finishes(SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, ToolSlotMeaning), new FarmhandActionArgument("expectedTargetId", "string", null, "The opaque object target id of the fence on this tile, copied from the `worldObjectTargets` entry of the MOST RECENT observe result.") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "fence_removed", "Fence.performToolAction"))), FarmhandActionLifecycle.LiveVerified, "worldObjectTargets"),
        // A FISH TANK IS FURNITURE, and it is the only thing that decides what it will hold. `FishTankFurniture`
        // lives in `location.furniture` (GameLocation.cs:452), so the target id is the same `placed_furniture` id the
        // pickup and the rotation take - one piece, one id. The deposit itself is the tank's own
        // `checkForAction` (FishTankFurniture.cs:220-268), whose acceptance rule (`CanBeDeposited`, :270-309) reads
        // `Data/Aquarium` for the normal case and a closed vanilla id list plus a hat branch for the rest; this action
        // does not restate any of it.
        //
        // The item is named by the SLOT it occupies, because the native method reads the HELD item
        // (`who.ActiveObject`/`who.CurrentItem`, :235). `expectedQualifiedItemId` binds the stack, so a slot whose
        // contents changed under a waiting request is refused rather than depositing something the caller never named.
        //
        // `fish_tank_item_deposited` is the observed postcondition: the tank's own `heldItems` grew by exactly one with
        // this item at the end, and the pack lost exactly one. A deposit the engine took the item for but never
        // completed is put back the way the native failure callback does it (:255-263) and reported as
        // `fish_tank_deposit_not_observed`, never as a success.
        E("put_item_in_fish_tank", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, Leaves(SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, ItemSlotMeaning), new FarmhandActionArgument("expectedQualifiedItemId", "string"), new FarmhandActionArgument("expectedTargetId", "string", null, "The opaque `placed_furniture` target id of the tank standing on this tile, copied from the `worldObjectTargets` entry of the MOST RECENT observe result.") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "fish_tank_item_deposited", "FishTankFurniture.checkForAction")), FarmhandChoreDeclaration.WorkIsNotARow), FarmhandActionLifecycle.Experimental, "worldObjectTargets"),
        // PUTTING SOMETHING ON A PEDESTAL IS THE PEDESTAL'S OWN DECISION, and its seam has one branch a caller must never
        // reach: while it already holds an item, `performObjectDropInAction` KNOCKS THAT ITEM OFF and answers false
        // (ItemPedestal.cs:97-101). So an occupied pedestal is refused BY NAME before the call, and the remaining
        // acceptance is the pedestal's own two guards asked through `probe: true` - the item must be trashable (:93-96) and
        // must be EXACTLY a plain `Object` (:102), which excludes hats, clothing and furniture.
        //
        // The pedestal is an OBJECT in `location.objects`, not furniture, and its identity here is published as
        // `worldObjectTargets` kind `empty_pedestal`. `pedestalTargets` cannot supply it: that family is the TAKE
        // projection and carries only a pedestal that already holds something.
        //
        // `pedestal_item_placed` is the observed postcondition: the pedestal's own `heldObject` is this item and the pack
        // lost exactly one. `match`/`locked` are reported because the pedestal writes them itself when the item it wants
        // lands, so the caller can see it just satisfied a shrine rather than merely decorating.
        E("place_item_on_pedestal", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, Leaves(SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, ItemSlotMeaning), new FarmhandActionArgument("expectedQualifiedItemId", "string"), new FarmhandActionArgument("expectedTargetId", "string", null, "The opaque `empty_pedestal` target id of the pedestal on this tile, copied from the `worldObjectTargets` entry of the MOST RECENT observe result. It binds the location, the tile and the pedestal itself.") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "pedestal_item_placed", "ItemPedestal.performObjectDropInAction")), FarmhandChoreDeclaration.WorkIsNotARow), FarmhandActionLifecycle.Experimental, "worldObjectTargets"),
        // Declares the axe its handler requires, like break_rock declares its pickaxe. Without the claim there was
        // nothing for the handler to select from, so it demanded the caller pre-equip - the one asymmetry between
        // chopping and the three actions that had already moved to declared tool selection.
        E("chop_tree", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, ResolvesTargetAtExecution(Finishes(Clears(SelfWalked(SlotTargetWith("axe", FarmhandResourceTemplateValue.AnyUpgrade, AutoSelectedToolSlotMeaning)), "axe", destructive: false, TileOccupantKind.Tree, TileOccupantKind.TreeStump, TileOccupantKind.TreeSapling))), FarmhandActionLifecycle.Published, "treeChopSourceTargets"), E("harvest_tree_moss", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, ResolvesTargetAtExecution(Leaves(SelfWalked(SlotTargetWith("scythe", FarmhandResourceTemplateValue.AnyUpgrade, AutoSelectedToolSlotMeaning, "tree_moss_harvested")), FarmhandChoreDeclaration.SubjectSurvivesTheWork)), FarmhandActionLifecycle.LiveVerified, "treeChopSourceTargets"),
        E("break_rock", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, ResolvesTargetAtExecution(Finishes(Clears(SelfWalked(SlotTargetWith("pickaxe", FarmhandResourceTemplateValue.AnyUpgrade, AutoSelectedToolSlotMeaning)), "pickaxe", destructive: false, "stone"))), FarmhandActionLifecycle.Published, "rockSourceTargets"), E("clear_hoedirt", "farming_crops", FarmhandActionHandlerGroup.Farming, Finishes(SelfWalked(SlotTargetWith("pickaxe", FarmhandResourceTemplateValue.AnyUpgrade, AutoSelectedToolSlotMeaning))), FarmhandActionLifecycle.Published, "hoeDirtTargets"), E("dig_artifact_spot", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, Finishes(SelfWalked(SlotTargetWith("hoe", FarmhandResourceTemplateValue.AnyUpgrade, AutoSelectedToolSlotMeaning))), FarmhandActionLifecycle.Published, "artifactSpotTargets"), E("refill_watering_can", "farming_crops", FarmhandActionHandlerGroup.ResourceTools, Leaves(SelfWalked(SlotTargetWith("watering_can", FarmhandResourceTemplateValue.AnyUpgrade, AutoSelectedToolSlotMeaning)), FarmhandChoreDeclaration.SubjectSurvivesTheWork), FarmhandActionLifecycle.Published, "refillWateringCanTargets"),
        R("inspect_world_map", "world_navigation"), R("find_destination", "world_navigation"), R("observe_scene", "world_perception"),
        E("navigate_to_destination", "world_navigation", FarmhandActionHandlerGroup.Movement, new FarmhandActionDescriptor(
            new[] { new FarmhandActionArgument("destination", "destination_selector") },
            new Dictionary<string, string> { ["arrival"] = "destination_arrival" },
            EmbodiedActorResource, "write", "arrived_at_destination",
            WatchdogMs: NavigationWatchdogMs)),
        // The same ResourceClumps, addressed the way every other tool action is now addressed: no `slot`, and the
        // handler resolves, selects and restores the tool itself.
        //
        // It declares NO `tool:` claim, and that is the honest registration rather than an omission: WHICH tool a clump
        // needs is a property of the clump (`ResourceClump.performToolAction`, ResourceClump.cs:150-234 - 600 needs an
        // Axe at upgrade 1, 602 an Axe at 2, 672 a Pickaxe at 2, 148/622 a Pickaxe at 3, 752-758 any Pickaxe), and a
        // row that claimed one family would be wrong for every clump of the other. The requirement therefore travels
        // with the TARGET, from the same one table the native switch is mirrored in, and the refusal is named
        // `clump_tool_too_weak` instead of the slot-and-holding words the old contract used.
        // LiveVerified, not Experimental: `run-stardew-native-local-player-break-resource-clump-smoke.mjs`
        // cracked a live 2x2 boulder on 2026-11-14 (health 8 -> 0, tool selected from the clump's own switch and
        // restored), so this row now carries the gate descriptor that claims exactly that.
        E("break_resource_clump", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, ResolvesTargetAtExecution(Finishes(Clears(SelfWalked(Target()), FarmhandClearingCost.TargetDecidesTool, destructive: false, ClumpOccupants))), FarmhandActionLifecycle.LiveVerified, "debrisTargets"),
        // Fishing. `waterTargets` is the engine's own castable-tile answer (`GameLocation.canFishHere` + `isTileFishable`),
        // and the postcondition is `fish_caught` because that is the fact the receipt measures a before/after of
        // (`fish_caught_before`/`fish_caught_after` around `Farmer.fishCaught`).
        //
        // `Published`, NOT `Experimental`: an experimental action is off the agent surface, so no run can dispatch it and
        // no live evidence is ever obtainable for it - a task naming it can never be satisfied (the task table's own
        // falsifier says so: "reads fish_here, which the Mod registers Experimental - no run can dispatch it"). The
        // missing half is the Host's, and it is the promotion gate that names it field by field; `LiveVerified` stays
        // for the run that proves the catch is credited by the engine.
        E("fish_here", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(TileA(null, ToolResource("fishing_rod", FarmhandResourceTemplateValue.AnyUpgrade), "fish_caught", ("x", "integer"), ("y", "integer"), ("expectedTargetId", "string"))), FarmhandActionLifecycle.Published, "waterTargets"),
        E("npc_relationship", "npc_social", FarmhandActionHandlerGroup.MachinesAndAnimals, SelfWalked(Target() with { Effect = "read" }), FarmhandActionLifecycle.LiveVerified, "npcRelationshipTargets"),
        // ONE CREATURE PER ROW, ONE PETTING ID. `petTargets` publishes a household `Pet` and the barn/coop `FarmAnimal`s
        // with their own `kind`, so the Mod dispatches on it (`Pet.checkAction` vs `FarmAnimal.pet`) and `pet_farm_animal`
        // - the same act under a second name - is gone. What each half knew survives as its own gates and its own terminal.
        E("pet_animal", "animals_pets", FarmhandActionHandlerGroup.MachinesAndAnimals, Finishes(SelfWalked(Target())), FarmhandActionLifecycle.LiveVerified, "petTargets"),
        E("water_pet_bowl", "animals_pets", FarmhandActionHandlerGroup.MachinesAndAnimals, Finishes(SelfWalked(TargetWith("watering_can", FarmhandResourceTemplateValue.AnyUpgrade))), FarmhandActionLifecycle.LiveVerified, "petBowlTargets"),
        E("water_slime_hutch_trough", "animals_pets", FarmhandActionHandlerGroup.MachinesAndAnimals, Finishes(SelfWalked(TargetWith("watering_can", FarmhandResourceTemplateValue.AnyUpgrade))), FarmhandActionLifecycle.LiveVerified, "slimeHutchTroughTargets"),
        E("interact_npc_with_item", "npc_social", FarmhandActionHandlerGroup.MachinesAndAnimals, SelfWalked(SlotItemTarget()), FarmhandActionLifecycle.LiveVerified, "npcRelationshipTargets"),
        // Talking is the OTHER half of NPC.checkAction (NPC.cs:2464) and is its own
        // action rather than an optional argument on the gift action, because the
        // protocol has no optional arguments and the two intents are orthogonal
        // (owner ruling: method-layer verdict NPC.checkAction@2464 ->
        // newPrimitive("talk_to_npc"), stardew-action-inventory-reconciliation.mjs:406).
        // Same {x,y,expectedTargetId} shape as npc_relationship: the actor names the
        // villager through the NPC family's opaque target id and the Mod re-resolves
        // the person on the game thread. Experimental: it stays off the default Agent
        // surface until it passes its own native-local live gate, and the promotion to
        // LiveVerified is a separate catalog edit owned by the parent.
        E("talk_to_npc", "npc_social", FarmhandActionHandlerGroup.MachinesAndAnimals, SelfWalked(TileA(null, null, "talk_to_npc_talked", ("x", "integer"), ("y", "integer"), ("expectedTargetId", "string"))), FarmhandActionLifecycle.LiveVerified, "npcRelationshipTargets"),
        E("express_emote", "expression", FarmhandActionHandlerGroup.Expression, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("emote", "string", EmoteEnum, EmoteMeaning) }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "emote_started", "Farmer.doEmote"), FarmhandActionLifecycle.LiveVerified),
        E("face_direction", "movement_navigation", FarmhandActionHandlerGroup.Movement, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("direction", "string", DirectionEnum) }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "actor_facing_matches", "Farmer.faceDirection"), FarmhandActionLifecycle.LiveVerified),
        // THE TWO HALVES OF ONE POSTURE, and the engine's own body state: `Farmer.isSitting` is `[XmlIgnore]` (`Farmer.cs:821`)
        // and so is the furniture's `sittingFarmers` (`Furniture.cs:89`), so sitting writes nothing that outlives the session -
        // the same class as `express_emote`. They are EXPERIMENTAL because no run on the target version has ever returned
        // `seated`/`stood_up`; the promotion gate refuses a live-gate row for an experimental action, so claiming one would be
        // the lie this lifecycle member exists to prevent.
        E("sit_seat", "expression", FarmhandActionHandlerGroup.Expression, Leaves(SelfWalked(ResolvesTargetAtExecution(SeatA(), "The opaque `placed_furniture` target id of the seat standing on this tile. OMIT IT: the body resolves the live seat at `(x, y)` on the game thread (`resolvedAtExecution`) and states `targetId_source=resolved_at_execution` in the receipt. Sent anyway, it is compared against what stands there and a different piece refuses `sit_seat_target_changed`."), ApproachStance.Cardinal), FarmhandChoreDeclaration.SubjectSurvivesTheWork), FarmhandActionLifecycle.LiveVerified, "worldObjectTargets"),
        E("stand_up", "expression", FarmhandActionHandlerGroup.Expression, new FarmhandActionDescriptor(Array.Empty<FarmhandActionArgument>(), new Dictionary<string, string>(), EmbodiedActorResource, "write", "stood_up", "Farmer.StopSitting"), FarmhandActionLifecycle.LiveVerified),
        E("hold_up_item", "expression", FarmhandActionHandlerGroup.Expression, PostureA("item_held_up", "Farmer.showCarrying"), FarmhandActionLifecycle.LiveVerified),
        // CARDINAL, because "beside" is the four orthogonal neighbours and nothing else. The shared approach leg offers the
// eight-neighbour ring by default, which is right for a tool aimed at a tile and wrong here: measured 2026-12-08, she
// walked to a DIAGONAL tile one step from the player's and the postcondition correctly refused it
// (`accompany_player_not_adjacent`, `distance_now=1.41`). The stance is read by BOTH halves of the leg - the reach test
// and the stand-tile search - so the walk now ends on a tile the postcondition accepts.
E("accompany_player", "expression", FarmhandActionHandlerGroup.Expression, SelfWalked(BesidePlayerA(), ApproachStance.Cardinal), FarmhandActionLifecycle.LiveVerified, "otherFarmers"),
        E("chest_store", "inventory_items", FarmhandActionHandlerGroup.MachinesAndAnimals, SelfWalked(ContainerItemTarget(ChestStoreItemMeaning)), FarmhandActionLifecycle.LiveVerified, "chests"),
        E("chest_retrieve", "inventory_items", FarmhandActionHandlerGroup.MachinesAndAnimals, SelfWalked(ContainerItemTarget(ChestRetrieveItemMeaning)), FarmhandActionLifecycle.LiveVerified, "chests"),
        E("plant_sapling", "farming_crops", FarmhandActionHandlerGroup.Farming, Leaves(SelfWalked(PlantedTarget()), FarmhandChoreDeclaration.RowPairsAStackWithATile), FarmhandActionLifecycle.LiveVerified, "treeSaplingTargets"),
        // Scythe actions: the handler selects the actor's own scythe before swinging, from the `tool:scythe` claim
        // below. A scythe has no upgrade ladder, so "any" is exact.
        E("cut_weeds", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, ResolvesTargetAtExecution(Finishes(Clears(SelfWalked(SlotTargetWith("scythe", FarmhandResourceTemplateValue.AnyUpgrade, AutoSelectedToolSlotMeaning), ApproachStance.Cardinal), "scythe", destructive: false, "weed"))), FarmhandActionLifecycle.LiveVerified, "weedTargets"),
        E("cut_grass", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, ResolvesTargetAtExecution(Finishes(Clears(SelfWalked(SlotTargetWith("scythe", FarmhandResourceTemplateValue.AnyUpgrade, AutoSelectedToolSlotMeaning)), "scythe", destructive: true, "grass"))), FarmhandActionLifecycle.LiveVerified, "grassTargets"),
        E("clear_cask", "facility_storage_lighting", FarmhandActionHandlerGroup.ResourceTools, Leaves(SelfWalked(ResolvesToolSlotAtExecution(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, AutoSelectedToolSlotMeaning), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), ToolResource("heavy_hitter_not_melee_weapon", FarmhandResourceTemplateValue.AnyUpgrade), "write", "cask_cleared", "Cask.performToolAction"))), FarmhandChoreDeclaration.SubjectSurvivesTheWork), FarmhandActionLifecycle.LiveVerified, "caskTargets"),
        E("dress_mannequin", "facility_storage_lighting", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, HeldItemSlotMeaning), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "mannequin_dressed", "Mannequin.performObjectDropInAction")), FarmhandActionLifecycle.LiveVerified, "mannequinTargets"),
        E("set_sign_display", "facility_storage_lighting", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, HeldItemSlotMeaning), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "sign_display_set", "Sign.checkForAction")), FarmhandActionLifecycle.LiveVerified, "signTargets"),
        E("deposit_silo_hay", "facility_storage_lighting", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, HeldItemSlotMeaning), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "silo_hay_deposited", "GameLocation.tryToAddHay")), FarmhandActionLifecycle.LiveVerified, "siloTargets"),
        E("toggle_tool_light", "facility_storage_lighting", FarmhandActionHandlerGroup.ResourceTools, ResolvesToolSlotAtExecution(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("slot", "integer", null, AutoSelectedToolSlotMeaning), new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap) }, new Dictionary<string, string>(), ToolResource("lantern", FarmhandResourceTemplateValue.AnyUpgrade), "write", "tool_light_toggled", "Lantern.DoFunction")), FarmhandActionLifecycle.LiveVerified, "lanternSlots"),
        E("withdraw_silo_hay", "facility_storage_lighting", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "silo_hay_taken", "GameLocation.GetHayFromAnySilo")), FarmhandActionLifecycle.LiveVerified, "siloTargets"),
        E("use_obelisk", "transport_warps", FarmhandActionHandlerGroup.Movement, TileA(null, null, "obelisk_arrived", ("x", "integer"), ("y", "integer"), ("expectedTargetId", "string")) with { Approach = FarmhandActionApproachRequirement.Adjacent }, FarmhandActionLifecycle.LiveVerified, "obeliskTargets"),
        E("toggle_animal_door", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "animal_door_toggled", "Building.ToggleAnimalDoor")), FarmhandActionLifecycle.LiveVerified, "animalDoorTargets"),
        // Item/tile lane. use_warp_item is the native object branch plus the consumption the
        // action-button dispatch pairs with it; pan_ore is the one-use panning lifecycle; the
        // mailbox claim is the TALK/claim verb on a map Action tile. All three stay
        // Experimental until each passes its own native-local live gate.
        E("use_warp_item", "inventory_items", FarmhandActionHandlerGroup.MachinesAndAnimals, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("slot", "integer", null, ItemSlotMeaning), new FarmhandActionArgument("expectedQualifiedItemId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "warp_item_arrived", "Object.performUseAction"), FarmhandActionLifecycle.LiveVerified, "warpItemTargets"),
        E("pan_ore", "body_tools", FarmhandActionHandlerGroup.ResourceTools, ResolvesToolSlotAtExecution(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("slot", "integer", null, AutoSelectedToolSlotMeaning), new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap) }, new Dictionary<string, string>(), ToolResource("pan", FarmhandResourceTemplateValue.AnyUpgrade), "write", "ore_panned", "Pan.DoFunction")), FarmhandActionLifecycle.LiveVerified, "panSites"),
        E("claim_mail_attachment", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, Leaves(SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "mail_claimed", "GameLocation.mailbox")), FarmhandChoreDeclaration.SubjectSurvivesTheWork), FarmhandActionLifecycle.LiveVerified, "mailboxTargets"),
        // The building-chest pair. Some buildings declare their OWN storage in Data/Buildings
        // (BuildingData.Chests: the Mill's Input/Output, the Junimo Hut's Output), reached by
        // a click on a building tile rather than by any C# class, so neither
        // chest_store/chest_retrieve (player-owned Chests and the fridge) nor
        // machine_load/machine_collect_output (one machine's heldObject) can serve them.
        // Both drive the terminal public `Building.PerformBuildingChestAction`
        // (Building.cs:746) that the native click path ends in, and both prove their
        // postcondition from the world afterwards. Experimental: they stay off the default
        // Agent surface until each passes its own native-local live gate, and the promotion
        // to LiveVerified is a separate catalog edit owned by the parent.
        E("load_building_chest", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(BuildingChestLoad()), FarmhandActionLifecycle.LiveVerified, "buildingChestTargets"),
        E("collect_building_chest_output", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(BuildingChestCollect()), FarmhandActionLifecycle.LiveVerified, "buildingChestTargets"),
        // ONE SWING, THE ENGINE'S WHOLE ARC. A scythe is a `MeleeWeapon` (`MeleeWeapon.cs:999`), so its area is NOT a
        // rectangle a caller names: `DoDamage` derives one rectangle per swing frame from the wielder's bounding box plus
        // a per-index offset (`MeleeWeapon.cs:694-867`) and sweeps the nine border/centre points of it
        // (`Utility.cs:7437-7451`). `{x,y}` is therefore the tile the actor STANDS BESIDE AND FACES - the arc is rotated
        // by `who.FacingDirection`, so a diagonal stance is refused by name rather than swung at a direction nobody
        // chose. Measured on this target version: ten to sixteen distinct tiles per swing, and the named tile is inside
        // the arc for every standing pixel in the actor's own tile (`.tmp/boundary-card-scythe-area.md` M0).
        //
        // IT IS NOT A WIDER cut_grass / cut_weeds / harvest_crop, and that is a fact about the other three. The `for_each`
        // heal dispatches `cut_weeds` with NO arguments (`FarmhandForEachExpansion.cs:502`), which the row executor refuses
        // as `row_argument_missing:<name>` for any declared argument it cannot supply, and `by_kind` maps grass and weed
        // by action id (`FarmhandForEachKindActions.cs:54-61`). An area argument on those three would break two shipped
        // forms to save one registration.
        //
        // IT IS FOR WHAT A SCYTHE CUTS, AND THAT INTENT IS READ FROM THE CATALOGUE rather than from its own `Clears`:
        // `cut_weeds`, `cut_grass` and `harvest_crop` already declare weed, grass and crop, and a fourth declaration here
        // would have to name the target family that publishes those rows (`ClearStepBlockerNamingTests`), which a sweep
        // has none of - the arc, not the action, decides which tiles it reaches. So the mask reads those three
        // declarations, allows a tuft and a ready crop, refuses an IMMATURE crop by name, and refuses any destructive
        // occupant the scythe family never declared.
        //
        // THE FIRST VERSION OF THAT RULE WAS A BINARY CHECK AND IT TURNED THE CAPABILITY INTO DEAD CODE: it refused every
        // swing whose arc held a tuft or a crop, so the one action built for pasture could never swing on pasture. A rule
        // that refuses the normal case is not a safety rule, it is the absence of one - the intent has three values (a
        // loss, the work, and a surprise) and a boolean cannot carry them.
        //
        // `LiveVerified`, because the rung is EARNED BY A RUN and this swing now has one
        // (`target-version-evidence/sweep-scythe-native-local-live-run.json`). `published` is defined as an action with
        // native live evidence (`tools/stardew-action-gate-descriptors.mjs`), and the promotion gate refuses a published
        // action that owns no live-run gate row - that row IS the claim, so writing one without the run would be the
        // half-promotion the gate exists for. The run: Farm stance (3,9) facing LEFT, `succeeded/scythe_sweep_cut`, the
        // engine's own `arc_tiles=14` (the count its rectangles measure for that facing), `arc_sweepable=2`, and two
        // weeds moved - the named (2,9) and (4,10), which is BEHIND the actor and is the live proof that the footprint
        // is a footprint rather than a direction.
        //
        // THE POSTCONDITION NAMES WHAT THE HANDLER RE-READS: the arc's own occupant set, before the swing and after it
        // (`MeleeSweepOccupancy.Read` over every sampled tile, then `Changes`/`Changed`). The generic
        // `native_action_postcondition` would have said only "the native call did something" - and here the deciding
        // comparison is the one that separates a swing that cut from a swing that reached nothing, which is why a
        // no-change arc is `sweep_postcondition_unavailable` rather than a success. The native binding is the engine entry
        // the swing is driven through (`MeleeWeapon.DoDamage`, one call per frame index).
        // THE STANCE IS DECLARED, because the arc's orientation IS the facing: `MeleeWeapon.DoDamage` derives one
        // rectangle per animation frame from the wielder's bounding box and facing (MeleeWeapon.cs:694-867), so a swing
        // can only be aimed from a cardinal neighbour. Measured `round92` `plan_40`: four swings, zero successes - the
        // approach leg chose a DIAGONAL stand tile three times (target 64,22 while she stood at 65,21; target 66,23
        // while she stood at 65,22), which every other tool family works from and this one cannot, and each swing was
        // refused `sweep_needs_cardinal_stance` after the walk had already committed. Declaring it here is what makes
        // the leg walk her to a cardinal tile instead.
        E("sweep_scythe", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap) }, new Dictionary<string, string>(), ToolResource("scythe", FarmhandResourceTemplateValue.AnyUpgrade), "write", "scythe_sweep_cut", "MeleeWeapon.DoDamage"), ApproachStance.Cardinal), FarmhandActionLifecycle.LiveVerified),
        E("harvest_bush", "resource_gathering", FarmhandActionHandlerGroup.Farming, Finishes(SelfWalked(Target())), FarmhandActionLifecycle.LiveVerified, "bushTargets"),
        E("harvest_fruit_tree", "resource_gathering", FarmhandActionHandlerGroup.Farming, Finishes(SelfWalked(Target())), FarmhandActionLifecycle.LiveVerified, "fruitTreeTargets"),
        E("shake_tree", "resource_gathering", FarmhandActionHandlerGroup.Farming, ResolvesTargetAtExecution(Finishes(SelfWalked(Target()))), FarmhandActionLifecycle.LiveVerified, "treeChopSourceTargets"),
        E("take_pedestal_item", "inventory_items", FarmhandActionHandlerGroup.MachinesAndAnimals, Leaves(SelfWalked(Target()), FarmhandChoreDeclaration.SubjectSurvivesTheWork), FarmhandActionLifecycle.LiveVerified, "pedestalTargets"),
        E("toggle_fence_gate", "resource_gathering", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(Target()), FarmhandActionLifecycle.LiveVerified, "fenceGateTargets"),
        // Loop-closure W0a pre-registration. W0a owns registration and routing;
        // the native bodies are lane-owned partials
        // (farmhandexecutioncontroller.{crafting,cooking,crabpot,shipping}actions.cs)
        // whose placeholder terminals are replaced by lanes B/C/D/E.
        // craft_item and cook_recipe carry the opaque recipe identity in expectedTargetId, re-validated
        // against live craftingRecipes/cookingRecipes on the game thread (unknown/unlearned fails closed).
        // cook_recipe derives and re-checks station adjacency Mod-side; a kitchen tile adds the unlocked
        // fridge and placed mini-fridges while a cookout kit stays backpack-only. craft_item adds the 8
        // neighboring Workbench chests plus the fridge when its tile is a neighbor; both hold every
        // material container NetMutex atomically through one shared helper before checking/consuming.
        // collect_crab_pot_output reuses the machine-collect target shape;
        // ship_item names a shipping bin and an item, with no slot: a walk to a bin
        // takes tens of ticks and a magnet pickup or a stack merge shifts every slot
        // behind the one that changed, so the slot a request closed over is a stale
        // perception by the time it arrives. The body resolves the FIRST carried stack
        // of the item id on arrival instead, the same rule chest_store uses.
        E("craft_item", "crafting_cooking", FarmhandActionHandlerGroup.MachinesAndAnimals, A(null, null, "native_action_postcondition", ("expectedTargetId", "string")), FarmhandActionLifecycle.LiveVerified, "craftingRecipeTargets"),
        E("cook_recipe", "crafting_cooking", FarmhandActionHandlerGroup.MachinesAndAnimals, A(null, null, "native_action_postcondition", ("expectedTargetId", "string")), FarmhandActionLifecycle.LiveVerified, "cookingRecipeTargets"),
        E("collect_crab_pot_output", "buildings_farm_management", FarmhandActionHandlerGroup.MachinesAndAnimals, Finishes(SelfWalked(Target())), FarmhandActionLifecycle.LiveVerified, "crabPotTargets"),
        // Buying is the mirror of ship_item and lives in the same economy family. Its
        // declared shape is (expectedTargetId, expectedQualifiedItemId, quantity): the
        // target is an opaque shop identity, the item is the wire identity of the good,
        // and quantity is clamped against live stock and the purse on the game thread.
        E("shop_purchase", "shops_economy", FarmhandActionHandlerGroup.MachinesAndAnimals, ShopPurchase(), FarmhandActionLifecycle.LiveVerified, "shopTargets"),
        E("ship_item", "shops_economy", FarmhandActionHandlerGroup.MachinesAndAnimals, Leaves(SelfWalked(ShipItem()), FarmhandChoreDeclaration.WorkIsNotARow), FarmhandActionLifecycle.LiveVerified, "shippingBinTargets"),

        // The actor's OWN attachment state. All three change what the farmer is wearing or
        // riding rather than a world tile, so every postcondition is an ACTOR fact and the opaque
        // target id names a body slot of the actor (hat/boots/shirt/pants/left_ring/right_ring)
        // instead of a coordinate. Both wearable actions drive Farmer.Equip<TItem>, the method the
        // native InventoryPage click path ends in; dismount_transport drives the Horse.dismount
        // terminal the game's own non-interactive callers use. Experimental: each stays off the
        // default Agent surface until it passes its own native-local live gate, and promotion to
        // LiveVerified is a separate catalog edit owned by the parent.
        E("equip_wearable", "body_tools", FarmhandActionHandlerGroup.ResourceTools, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("slot", "integer", null, "Backpack slot HOLDING the wearable to equip. `snapshot.toolSlots` lists tools only, so this is NOT a tool slot."), new FarmhandActionArgument("expectedQualifiedItemId", "string"), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "wearable_equipped", "Farmer.Equip"), FarmhandActionLifecycle.LiveVerified, "wearableTargets"),
        E("unequip_wearable", "body_tools", FarmhandActionHandlerGroup.ResourceTools, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("slot", "integer", null, "Backpack slot the wearable is taken OFF into. It must be EMPTY: an occupied destination is refused by name (`wearable_destination_slot_occupied`)."), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "wearable_unequipped", "Farmer.Equip"), FarmhandActionLifecycle.LiveVerified, "wearableTargets"),
        E("dismount_transport", "animal_transport", FarmhandActionHandlerGroup.Movement, new FarmhandActionDescriptor(Array.Empty<FarmhandActionArgument>(), new Dictionary<string, string>(), EmbodiedActorResource, "write", "transport_dismounted", "Horse.dismount"), FarmhandActionLifecycle.LiveVerified),
    // WIA §4.2 modal-handling family: the ONE action that may run while the
    // world holds a modal. `dismiss_modal` only closes an informational native
    // dialogue (a DialogueBox with no pending question); answering a question
    // dialogue is answer_dialogue's future seam (design 7.4.2) and is refused
    // here. It carries no arguments: the target is the currently open modal
    // itself, and readiness is native state. The receipt is minted by the one
    // execution ledger and the Modal admission profile (AdmitExecution) is the
    // only profile that grants it admission.
    E("dismiss_modal", "modal_handling", FarmhandActionHandlerGroup.Modal, new FarmhandActionDescriptor(
        Array.Empty<FarmhandActionArgument>(),
        new Dictionary<string, string>(),
        EmbodiedActorResource,
        "write",
        "modal_dismissed",
        "DialogueBox.closeDialogue"), FarmhandActionLifecycle.LiveVerified),
            E("answer_dialogue", "modal_handling", FarmhandActionHandlerGroup.Modal, new FarmhandActionDescriptor(
                new[] { new FarmhandActionArgument("responseKey", "string") },
                new Dictionary<string, string>(),
                EmbodiedActorResource,
                "write",
                "answer_dialogue_answered",
                "GameLocation.answerDialogue"), FarmhandActionLifecycle.LiveVerified),
            // respond_level_up settles the pending level-up the actor is being shown: an ordinary level through
            // the menu's own `okButtonClicked` (LevelUpMenu.cs:637-643), or one of the two profession branches at
            // levels 5/10, which the engine only offers inside a mouse handler (:485-506) - a public call sequence,
            // the same shape color_placed_object and ride_minecart accepted.
            //
            // It is NOT dismiss_modal: an ACTIVE LevelUpMenu grants its perk when it closes
            // (cleanupBeforeExit -> okButtonClicked, :629-635), so the menu has no pure-cancel path, and the
            // profession branch writes `Farmer.professions` (a persisted, synced field).
            //
            // `choice` is the game's own input domain and `expectedSkill`/`expectedLevel` are the binding: the Mod
            // refuses unless the displayed menu is about that exact pair.
            E("respond_level_up", "modal_handling", FarmhandActionHandlerGroup.Modal, new FarmhandActionDescriptor(
                new[]
                {
                    new FarmhandActionArgument("choice", "string", LevelUpChoiceEnum),
                    new FarmhandActionArgument("expectedSkill", "integer"),
                    new FarmhandActionArgument("expectedLevel", "integer"),
                },
                new Dictionary<string, string>(),
                EmbodiedActorResource,
                "write",
                "level_up_resolved",
                "LevelUpMenu.okButtonClicked"), FarmhandActionLifecycle.LiveVerified, "pendingLevelUpChoices"),
        // M2 cross-day lifecycle wiring. The catalog contract
        // (single_player_sleep_and_advance_day / end_day_with_all_players_ready)
        // is coordinated, but the AI's own share of it is one bounded native
        // lifecycle: walk to the actor's own bed, let the native sleep path run
        // exactly as the keyboard/mouse paths do, declare local ready through
        // that same native path, then OBSERVE the native Saving/Saved/DayStarted
        // pipeline. It carries no arguments because the target is the actor's own
        // bed and the ready state is native; nothing about it is client-supplied.
        // The receipt is minted by the one execution ledger, so a coordinated
        // terminal (requires_other_player) is traceable rather than a second
        // receipt authority.
        E("sleep", "world_lifecycle", FarmhandActionHandlerGroup.WorldLifecycle, Lifecycle(), FarmhandActionLifecycle.LiveVerified),
        // The one SOCIAL act that is not about an NPC in front of the actor: say a line to the whole lobby
        // through the game's own chat egress (`Multiplayer.sendChatMessage`, Multiplayer.cs:1127). No body, no
        // geometry, no target, no world write - it takes exactly one string and its terminal proves the SEND.
        E("send_multiplayer_chat", "npc_social", FarmhandActionHandlerGroup.Expression, A(null, null, "chat_message_sent", ("text", "string")), FarmhandActionLifecycle.LiveVerified),
        // A GIFT TO A TEAMMATE IS A PROPOSAL, NOT AN EFFECT. `Farmer.cs:7499` hands the item to the team
        // (`who.team.SendProposal(this, ProposalType.Gift, who.ActiveObject.getOne())`), the recipient answers on
        // `PendingProposalDialog` (`:43`), and only that answer moves it - so the sender's terminal cannot claim delivery.
        // THE RECIPIENT IS ADDRESSED BY THE ROW THE OBSERVATION PUBLISHES HER IN: `expectedPlayerId` is
        // `otherFarmers[].playerId`, so the argument is spelled after the property the model copies instead of being
        // re-named into a second identity for one teammate. `targetFamily` states that row list, which is why the family's
        // description may no longer call itself a perception fact with no address.
        E("offer_gift_to_player", "npc_social", FarmhandActionHandlerGroup.Expression, SelfWalked(Described(new[] { new FarmhandActionArgument("slot", "integer", null, OfferedGiftSlotMeaning), new FarmhandActionArgument("expectedPlayerId", "string", null, ExpectedPlayerIdMeaning), new FarmhandActionArgument("expectedQualifiedItemId", "string") }, "gift_offered")), FarmhandActionLifecycle.LiveVerified, "otherFarmers"),
        // Empties a built fish pond through `FishPond.ClearPond()` (Buildings/FishPond.cs:840) -
        // public, no arguments, and reached in-game only through the pond menu's two-click
        // confirmation, which is UI-only state with no game-logic fork. The body DROPS the fish as
        // ground debris and resets the pond, which is the destructiveness the boundary card names.
        E("color_placed_object", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId", "string"), new FarmhandActionArgument("colorSelection", "integer") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "placed_object_recolored", "DiscreteColorPicker.getColorFromSelection")), FarmhandActionLifecycle.LiveVerified, "colorTargets"),
      E("clear_fish_pond", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "fish_pond_cleared", "FishPond.ClearPond")), FarmhandActionLifecycle.LiveVerified, "fishPondTargets"),
        // Commission a NEW farm building through `GameLocation.buildStructure` (GameLocation.cs:16926
        // -> :16800), the exact settlement `CarpenterMenu.tryToBuild` calls at :1087. Only the BUILD
        // branch of the carpenter menu is this action; demolish, move and paint are separate world
        // changes and are deferred. The cost the seam does NOT charge (the Data/Buildings BuildCost
        // and BuildMaterials) is debited by the handler itself, because the only native debit lives
        // on the menu (CarpenterMenu.ConsumeResources) and driving the menu is forbidden.
        //
        // `Synthetic: true` is the honest half of that: the companion spends the gold and the wood and
        // places the structure without Robin's counter, her hours or her build queue, so a reader of the
        // artifact can tell this apart from a commission the player would have made there.
        E("build_farm_building", "buildings_farm_management", FarmhandActionHandlerGroup.ResourceTools, SelfWalked(new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("buildingType", "string"), new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "farm_building_built", "GameLocation.buildStructure", Synthetic: true)), FarmhandActionLifecycle.LiveVerified, "farmBuildingTargets"),
        // Accepting the day's help-wanted quest. The handler carries ONLY the write half of
        // Billboard.receiveLeftClick's acceptQuestButton branch (Menus/Billboard.cs:363-374): the
        // daily/accepted/daysLeft fields on Game1.questOfTheDay, the quest-log entry and
        // Farmer.acceptedDailyQuest. The branch's click sound and button refresh are presentation
        // and are not reproduced. Experimental: it has no live gate yet, and promotion to
        // LiveVerified is a separate catalog edit owned by the parent.
        E("accept_daily_quest", "quests_journal", FarmhandActionHandlerGroup.WorldLifecycle, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "daily_quest_accepted", "Quest.accept"), FarmhandActionLifecycle.LiveVerified, "dailyQuestTargets"),
        // accept_special_order takes one offered special order through the creation half's public,
        // menu-free face (FarmerTeam.AddSpecialOrder, FarmerTeam.cs:681). The board's own Accept branch also
        // writes the board marker, which the handler reproduces; see
        // farmhandexecutioncontroller.specialorders.cs.
        E("accept_special_order", "quests_journal", FarmhandActionHandlerGroup.WorldLifecycle, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "special_order_accepted", "FarmerTeam.AddSpecialOrder"), FarmhandActionLifecycle.LiveVerified, "specialOrderTargets"),
        // claim_museum_reward collects the museum's computed reward set through the two native members the
        // reward menu's own flow uses (LibraryMuseum.getRewardsForPlayer + LibraryMuseum.OnRewardCollected);
        // see farmhandexecutioncontroller.museumrewards.cs.
        E("claim_museum_reward", "quests_journal", FarmhandActionHandlerGroup.WorldLifecycle, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "museum_rewards_collected", "LibraryMuseum.getRewardsForPlayer"), FarmhandActionLifecycle.LiveVerified, "museumRewardTargets"),
        // Give the actor's OWN horse its name through the game's own naming settlement
        // (`Horse.nameHorse`, Characters/Horse.cs:570): public, UI-free, and the body the naming
        // menu's own callback binding (Horse.cs:637) ends in. The subject is the actor's own
        // horse (`Utility.findHorseForPlayer`), so it carries the wire's one free-text argument
        // and NO target id - an unnamed horse is published by no projection.
        E("name_entity", "animals_pets", FarmhandActionHandlerGroup.MachinesAndAnimals, A(null, null, "entity_named", ("text", "string")), FarmhandActionLifecycle.LiveVerified),
        // Redeeming one prize ticket at the machine. The exchange is the timed branch inside
        // `PrizeTicketMenu.update` (Menus/PrizeTicketMenu.cs:180-185): the prize the machine's own track
        // head derives, the native `addItemToInventoryBool` delivery, `Items.ReduceId("PrizeTicket", 1)`
        // and `stats.Increment("ticketPrizesClaimed")`. There is no single settlement to call and the
        // click handler only arms UI state (:145-160), so the handler reproduces that PUBLIC CALL
        // SEQUENCE and re-derives the choice from the game's own public faces
        // (`PrizeTicketMenu.getPrizeItem` + the live `ticketPrizesClaimed` stat) - the B1b form
        // `design/domains/stardew/menu-bound-and-ui-boundary.md` 2.1 already ruled on.
        // No arguments: the subject is the actor's own ticket stack and the machine's own track
        // position, both native state that no projection publishes. Experimental: it has no live gate
        // yet, and promotion to LiveVerified is a separate catalog edit owned by the parent.
        E("redeem_prize_ticket", "shops_economy", FarmhandActionHandlerGroup.WorldLifecycle, new FarmhandActionDescriptor(Array.Empty<FarmhandActionArgument>(), new Dictionary<string, string>(), EmbodiedActorResource, "write", "prize_ticket_redeemed", "PrizeTicketMenu.getPrizeItem"), FarmhandActionLifecycle.LiveVerified),
        // The sewing machine. Both actions are backpack transactions: the actor names TWO slots and the
        // opaque pair identity discovery published. `tailor_clothing` consumes the cloth and the reagent a
        // live recipe pairs and produces that recipe's garment (`TailoringMenu.CraftItem`);
        // `dye_clothing_with_item` recolours one existing garment from one dye item
        // (`TailoringMenu.DyeItems`). Neither carries a coordinate: the subject is the actor's own backpack,
        // not a world tile. Experimental: each stays off the default Agent surface until it passes its own
        // native-local live gate, and promotion to LiveVerified is a separate catalog edit owned by the
        // parent. See farmhandexecutioncontroller.tailoringactions.cs.
        E("tailor_clothing", "body_tools", FarmhandActionHandlerGroup.ResourceTools, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("leftSlot", "integer"), new FarmhandActionArgument("rightSlot", "integer"), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "clothing_tailored", "TailoringMenu.CraftItem"), FarmhandActionLifecycle.LiveVerified, "tailoringTargets"),
        E("dye_clothing_with_item", "body_tools", FarmhandActionHandlerGroup.ResourceTools, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("leftSlot", "integer"), new FarmhandActionArgument("rightSlot", "integer"), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "clothing_dyed", "TailoringMenu.DyeItems"), FarmhandActionLifecycle.LiveVerified, "tailoringTargets"),
        // The blacksmith's geode counter. The geode is NOT a menu slot: `GeodeMenu` holds it as the CURSOR
        // item (`heldItem`, GeodeMenu.cs:133) and mints the treasure from it inside its own update
        // (:373-385, delivered at :230). So the request names the BACKPACK slot the geode comes from plus
        // the id it expects to find there, and no coordinate: the counter is Clint's own dialogue case
        // (GameLocation.cs:12345-12346, `Game1.activeClickableMenu = new GeodeMenu()`), not a world tile.
        // Locked to a live gate on 2026-11-14: `run-stardew-native-local-player-open-geode-smoke.mjs` cracked a
        // carried `(O)535` at Clint's own counter - guide consumed 1 -> 0, his 25g fee taken, `(O)378` Copper Ore
        // x3 delivered into the pack, menu closed. See farmhandexecutioncontroller.geodeactions.cs.
        E("open_geode", "body_tools", FarmhandActionHandlerGroup.ResourceTools, new FarmhandActionDescriptor(new[] { new FarmhandActionArgument("slot", "integer", null, "The backpack slot holding the geode, taken from the observation inventory row."), new FarmhandActionArgument("expectedQualifiedItemId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "geode_opened", "GeodeMenu.receiveLeftClick"), FarmhandActionLifecycle.LiveVerified),
    });

    /// <summary>
    /// Every registered action whose WORKING PRECONDITION is an open modal - the set the registration's own
    /// handler group already declares (<see cref="FarmhandActionHandlerGroup.Modal"/>).
    ///
    /// It is derived here rather than written out beside each gate that needs it, because two gates DO need it and
    /// they have to agree: the flat admission decides which actions may be admitted while a menu is up, and the
    /// Body Program pump decides which nodes may be dispatched while one is up. A hand-written second list would let
    /// the pump refuse the very node that exists to close the menu the pump is waiting for - which is what it did:
    /// `dismiss_modal` parked for the whole cadence window whenever a modal was open. Deriving from the catalog means
    /// registering an action as modal-resolving is ONE edit, and both gates move together.
    /// </summary>
    public static readonly IReadOnlySet<string> ModalResolvingActionIds = new HashSet<string>(
        Registrations.Where(registration => registration.HandlerGroup == FarmhandActionHandlerGroup.Modal).Select(registration => registration.ActionId),
        StringComparer.Ordinal);

    /// <summary>
    /// THE ONE ACTION THAT CROSSES A NIGHT WITH A RECEIPT: the registration whose descriptor declares the
    /// <c>day_advanced</c> postcondition (<c>sleep</c>, <c>world_lifecycle</c>).
    ///
    /// <para>
    /// DERIVED, because three gates must point at it by name and two hand-written copies of the id is exactly how the
    /// pump came to advise `answer_dialogue` for a box only this action answers. `GameLocation.cs:3763-3765` raises the
    /// engine's bed prompt as the `Sleep` touch action, answering it `Yes` runs `startSleep` -&gt; `NewDay`, and that
    /// calendar crossing is this action's own work: the answer and the receipt are the same act, which is why no other
    /// route may take it.
    /// </para>
    /// </summary>
    public static readonly string DayCrossingActionId = Registrations
        .Single(registration => string.Equals(registration.Descriptor?.Postcondition, "day_advanced", StringComparison.Ordinal))
        .ActionId;

    /// <summary>
    /// THE ONE ACTION THAT ANSWERS A LEVEL-UP MENU: the registration whose descriptor declares the
    /// <c>level_up_resolved</c> postcondition (<c>respond_level_up</c>, <c>modal_handling</c>).
    ///
    /// <para>
    /// DERIVED for the same reason <see cref="DayCrossingActionId"/> is: the hold that releases the action while the
    /// menu stands and the hold that names it to everyone else must point at ONE id. `LevelUpMenu` is not dismissible -
    /// closing it grants the level's perk and, at a milestone, writes a profession - so a `dismiss_modal` admitted
    /// against it spends a node on a refusal the menu's own handler already makes.
    /// </para>
    /// </summary>
    public static readonly string LevelUpAnswerActionId = Registrations
        .Single(registration => string.Equals(registration.Descriptor?.Postcondition, "level_up_resolved", StringComparison.Ordinal))
        .ActionId;

    /// <summary>Whether an action's working precondition is an open modal. Unknown ids are not.</summary>
    public static bool IsModalResolving(string? actionId) => actionId is not null && ModalResolvingActionIds.Contains(actionId);

    /// <summary>
    /// The modal-family members whose HANDLER has an event path: called while an event runs, they act on the event's
    /// own dialogue box instead of waiting for the scene to end.
    ///
    /// <para>
    /// WHY THIS EXISTS. The admission admitted the modal family only while a modal was mounted AND no cutscene was
    /// running, so a cutscene refused the family - and a cutscene's own dialogue box is the ONE thing two of its three
    /// handlers exist to close. Measured from a live run's transcript: four retries over twenty minutes against
    /// `cutscene_active`, ending in "Persistent cutscene ... I just wait." and <c>镇上好像有事件正演着，我的脚被定住了，动不了。</c>
    /// The agent was right about the mechanism and had no action to try.
    /// </para>
    /// <para>
    /// Membership is a CLAIM about the handler, so it is not derivable from the catalog row: `CutsceneModalAdmissionTests`
    /// reads each member's handler body and each member's own event seam (`Game1.eventUp` for a branch,
    /// `DialogueBox.closeDialogue` for the native close that advances an event), failing by name when a member here has
    /// lost that seam - or when a handler grows one without joining here. Every other modal-family member must be
    /// declared in <see cref="ModalFamilyActionsWithoutAnEventPath"/> instead, so a new row cannot stay undecided.
    /// </para>
    /// </summary>
    public static readonly IReadOnlySet<string> EventActingActionIds = new HashSet<string>(
        new[]
        {
            // Answers a question raised inside the cutscene, on the event itself (`Event.answerDialogue`).
            "answer_dialogue",
            // Closes the cutscene's informational box through the native close, which advances the event.
            "dismiss_modal",
        },
        StringComparer.Ordinal);

    /// <summary>
    /// The modal-family members whose handler has NO event path, each with the native reason. An entry here is a
    /// decision, not an omission: the action stays refused while an event runs (`cutscene_active`) because nothing its
    /// handler does can reach the event.
    /// </summary>
    public static readonly IReadOnlyDictionary<string, string> ModalFamilyActionsWithoutAnEventPath =
        new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["respond_level_up"] =
                "its handler requires Game1.activeClickableMenu to BE a LevelUpMenu, and the engine raises that menu only "
                + "from the overnight rollover (Game1.cs:9121-9134), never from an event: no event branch exists and a "
                + "cutscene holding a LevelUpMenu is not a state the engine produces",
        };

    /// <summary>Whether an action's handler acts on a RUNNING event. Unknown ids, and ids with no event path, are not.</summary>
    public static bool IsEventActing(string? actionId) => actionId is not null && EventActingActionIds.Contains(actionId);

    /// <summary>
    /// The actions whose execution changes nothing about the world, each with the reason it cannot.
    ///
    /// <para>
    /// WHY ANYONE ASKS. The durable journal exists so that a response-loss retry cannot become a SECOND native execution
    /// of something that already happened. For an action that changed the world, a terminal receipt the journal could not
    /// record is a real loss: the receipt funnel must refuse rather than report a change it cannot recover. For an action
    /// that changed nothing the journal row buys replay convenience and nothing else, and refusing on it takes away the
    /// only thing the action did. Measured `round78`, game time 12:10, the instant a warp into `Mine` landed: an
    /// `express_emote` came back `execution_receipt_persistence_failed` and `MarkDurabilityFailure` circuit-broke the
    /// run, for an emote that touched no world state at all.
    /// </para>
    /// <para>
    /// EACH ENTRY IS A DECISION WITH ITS EVIDENCE, not an omission, and the evidence is the NATIVE reason the action
    /// cannot write world state. `DurabilityAlarmScopeGateTests` keeps two things true of this table: every `Expression`
    /// handler-group action is a member (a new expression action has to be decided, not forgotten), and the behavioural
    /// half proves that no member's receipt is refused when the journal's write fails while an action that DOES change
    /// the world still is - so a world-changing action cannot be smuggled in here. An action this table does not name -
    /// including one this build has never heard of - keeps the alarm.
    /// </para>
    /// <para>
    /// `face_direction` IS A MEMBER AND IS NOT IN THE `Expression` GROUP: it lives in `Movement` because it is a body
    /// action, and it writes the actor's own facing and nothing else (`Character.faceDirection`), so the exemption is a
    /// fact about the native call and not about which group the catalogue files it under. The same reading is what
    /// forbids gating it on the body being still: a request that changes nothing has nothing to lose by being applied
    /// (`RefusalForANonChangingActionGateTests` reads its population from THIS table).
    /// </para>
    /// </summary>
    public static readonly IReadOnlyDictionary<string, string> ActionsThatChangeNothing =
        new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["express_emote"] =
                "`Farmer.doEmote` arms an animation on the actor and nothing else: no object, tile, terrain, inventory, "
                + "container or NPC state is written, and a repeat re-arms the same animation",
            ["send_multiplayer_chat"] =
                "`Game1.multiplayer.sendChatMessage` posts a line to the other players' chat box: no game state is "
                + "written, and refusing its receipt cannot unsend the line",
            ["face_direction"] =
                "`Character.faceDirection` writes the actor's own `FacingDirection` and sprite row: no object, tile, "
                + "terrain, inventory, container or NPC state is written, and a walk re-asserts its own direction",
            ["sit_seat"] =
                "`Farmer.BeginSitting` writes the actor's own `isSitting`/`mapChairSitPosition` and the seat's "
                + "`sittingFarmers` - all three `[XmlIgnore]` (`Farmer.cs:819-822`, `Furniture.cs:89`) - so nothing is saved and "
                + "a body that stops updating releases the seat by itself",
            ["stand_up"] =
                "`Farmer.StopSitting(animate: false)` clears the same three in-memory fields; a body that was not sitting "
                + "is answered by name rather than silently",
            ["hold_up_item"] =
                "`Farmer.showCarrying` sets a sprite frame and `mostRecentlyGrabbedItem` on the actor and nothing else "
                + "(`Farmer.cs:3406-3438`): no object, tile, terrain, inventory, container or NPC state is written",
            ["accompany_player"] =
                "the shared walk leg moves the actor's own tile and nothing else - no object, terrain, inventory, container "
                + "or NPC state is written, and the player's own position is read, never set",
            ["offer_gift_to_player"] = "`Farmer.team.SendProposal` stores ONE entry in `FarmerTeam.proposals[sender]` (`Farmer.cs:7499`) and this frame writes nothing else: the item leaves the sender's pack only when the RECIPIENT answers on `PendingProposalDialog` (`FarmerTeam.cs:1405-1420`), which is that player's own action, so refusing this receipt cannot undo a transfer",
        };

    /// <summary>
    /// Whether an execution of this action can change the world - which is whether its receipt has to be journalled
    /// before the caller is answered. The durability alarm is scoped by THIS answer and no other (the Mod's receipt
    /// funnel), so `execution_receipt_persistence_failed` can never mean "a world change we did not record" for an action
    /// listed in <see cref="ActionsThatChangeNothing"/>.
    /// </summary>
    public static bool ChangesTheWorld(string? actionId) =>
        actionId is null || !ActionsThatChangeNothing.ContainsKey(actionId);

    static FarmhandActionCatalog()
    {
        if (Registrations.Select(x => x.ActionId).Distinct(StringComparer.Ordinal).Count() != Registrations.Count) throw new InvalidOperationException("Farmhand action registrations must have unique action IDs.");
        ValidateArgumentDescriptions(Registrations);
        ValidateSharedCallerIntents(Registrations, SharedCallerIntents);
    }

    /// <summary>Refuse an argument sentence the Host's `hello_ack` validator refuses, where it is AUTHORED: one over-long descriptor refuses the whole registration list at attach, so this names the action, the argument and both numbers.</summary>
    public static void ValidateArgumentDescriptions(IReadOnlyList<FarmhandActionRegistration> registrations)
    {
        foreach (FarmhandActionRegistration registration in registrations)
        {
            if (registration.Descriptor is not { } descriptor) continue;
            foreach (FarmhandActionArgument argument in descriptor.Arguments)
            {
                if (argument.Description is not { } description) continue;
                if (description.Trim().Length == 0) throw new InvalidOperationException($"farmhand action '{registration.ActionId}' argument '{argument.Name}' publishes an empty description: the Host refuses a present-but-empty one, and an ABSENT description is how an argument says its name is the whole story");
                if (description.Length > FarmhandActionArgument.MaximumDescriptionLength) throw new InvalidOperationException($"farmhand action '{registration.ActionId}' argument '{argument.Name}' description is {description.Length} characters, over the {FarmhandActionArgument.MaximumDescriptionLength} the Host's hello_ack validator admits: one such descriptor refuses the WHOLE registration list at attach (invalid_hello_ack)");
            }
        }
    }
    private static FarmhandActionRegistration E(string id, string family, FarmhandActionHandlerGroup group, FarmhandActionDescriptor descriptor, FarmhandActionLifecycle lifecycle = FarmhandActionLifecycle.Published, string? targetFamily = null) => new(id, family, 1, lifecycle, FarmhandOperationKind.Execution, group, (targetFamily is null ? descriptor : descriptor with { TargetFamily = targetFamily }) with { Effects = DeclaredEffectsOf(id) });

    /// <summary>
    /// The effects one registration declared, or a throw naming the row that declared neither an effect nor a reason.
    ///
    /// Thrown at TYPE INITIALIZATION rather than left null: a descriptor whose effects were simply never filled in is the
    /// silence this field replaces, and a null that reads as "no effects" is the one answer nobody can act on.
    /// </summary>
    private static FarmhandActionEffects DeclaredEffectsOf(string actionId) =>
        DeclaredEffects.TryGetValue(actionId, out FarmhandActionEffects? effects)
            ? effects
            : throw new InvalidOperationException($"farmhand action '{actionId}' declares neither an effect nor a reason it has none");

    /// <summary>
    /// The same descriptor with its approach requirement declared as <see cref="FarmhandActionApproachRequirement.SelfWalked"/>:
    /// this action's handler closes the distance itself, so the surface says so instead of saying nothing.
    ///
    /// One wrapper rather than a `with { Approach = ... }` at every row, because the fact is the same on all of them and
    /// `ApproachDeclarationCoverageTests` derives the set of rows that must carry it from the handlers themselves.
    ///
    /// <paramref name="stance"/> is the SECOND fact a few rows also owe - which tiles the body may end on. It defaults to
    /// <see cref="ApproachStance.Any"/> so a row that has no stance still declares one relation and nothing else.
    /// </summary>
    private static FarmhandActionDescriptor SelfWalked(FarmhandActionDescriptor descriptor, ApproachStance stance = ApproachStance.Any) =>
        descriptor with { Approach = FarmhandActionApproachRequirement.SelfWalked with { Stance = stance } };

    /// <summary>
    /// The same descriptor with the OCCUPANTS it removes and the PRICE of removing them declared, in the engine's own
    /// names for the occupants.
    ///
    /// <para>
    /// It lives on the action rather than in a table beside the catalog because the question it answers is asked at a
    /// refusal - "what of mine takes this weed away, and what does that cost me?" - and a table beside the surface
    /// would keep naming an action after that action stopped accepting the occupant.
    /// <see cref="GameBuddy.Stardew.Core.ClearingActionSurface"/> is the join: it reads these declarations and nothing
    /// else.
    /// </para>
    /// <para>
    /// One wrapper rather than a `with { Clears = ... }` at every row, because `E` already re-writes the descriptor for
    /// its target family and a nested `with` at each of the eight rows would obscure which of the two facts each row is
    /// declaring. `turns` is one on every row: a clearing action is one dispatched action.
    /// </para>
    /// <paramref name="destructive"/> is REQUIRED, and the rows justify their own answer in
    /// <see cref="FarmhandClearingDeclaration.Destructive"/>. It is required because the flag's absence is the defect it
    /// exists to remove: a default would let the next clearing row declare a wipe as a way through without ever noticing
    /// that the two are different.
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptor Clears(FarmhandActionDescriptor descriptor, string tool, bool destructive, params string[] occupants) =>
        descriptor with { Clears = new FarmhandClearingDeclaration(Array.AsReadOnly(occupants), new FarmhandClearingCost(tool, 1), destructive) };

    /// <summary>
    /// One area action's answer for the rectangle its charge reaches, written where its other claims are.
    ///
    /// <para>
    /// <paramref name="reason"/> DEFAULTS TO NOTHING RATHER THAN TO AN EXEMPTION: a row that says nothing is pre-checked, so a
    /// new charged action is safe by default and an exemption is the conscious act.
    /// </para>
    /// <para>
    /// <c>prechecked</c> is DERIVED from the reason instead of being a second argument, because the two cannot disagree:
    /// a row that named a reason AND claimed a pre-check would be saying two things at once, and
    /// <c>ChargedFootprintDeclarationTests</c> refuses that pair by name.
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptor Charged(FarmhandActionDescriptor descriptor, string? reason = null) =>
        descriptor with { ChargedFootprint = new FarmhandChargedFootprintDeclaration(reason is null, reason) };

    /// <summary>
    /// The same descriptor with its <c>expectedTargetId</c> declared RESOLVED BY THE BODY
    /// (<see cref="FarmhandActionArgument.ResolvedAtExecution"/>): the caller may leave it out and the handler mints it on
    /// the game thread from the live tile, by the family the row's own <c>TargetFamily</c> names.
    ///
    /// <para>
    /// DECLARED ONE ACTION AT A TIME, NEVER BY A RULE. Only an action whose identity is a function of the tile its request
    /// already names can answer for a value nobody sent, and only where <see cref="TileTargetMint"/> can name that family -
    /// so a blanket flag would grant the omission to actions whose bodies would then fail instead of refusing at the door.
    /// `ResolvedTargetAtExecutionDeclarationTests` derives its population from the catalogue: an action that declares it
    /// without a family the mint knows fails there by name, and so does a clearing action that names its family and omits
    /// the flag.
    /// </para>
    /// <para>
    /// WHY A CLEARING ACTION NEEDS IT AT ALL. Measured `round44`/`round80`: a plan re-asking for work it had already had
    /// settled spent one node per tile learning the world had moved, and a node whose target its own earlier node created
    /// had no way to name one at all. A swing is the moment the tile's occupant is decided; the observation a plan was
    /// written from is not.
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptor ResolvesTargetAtExecution(FarmhandActionDescriptor descriptor, string? meaning = null) =>
        descriptor.Arguments.Any(argument => string.Equals(argument.Name, ExpectedTargetIdArgument, StringComparison.Ordinal))
            ? descriptor with
            {
                Arguments = descriptor.Arguments
                    .Select(argument => string.Equals(argument.Name, ExpectedTargetIdArgument, StringComparison.Ordinal)
                        ? argument with { ResolvedAtExecution = true, Description = meaning ?? ResolvedTargetIdentityMeaning }
                        : argument)
                    .ToArray(),
            }
            : throw new InvalidOperationException($"an action declaring its target identity resolved at execution must declare {ExpectedTargetIdArgument}");

    /// <summary>
    /// What the identity argument means once the body answers for it: SHE NAMES THE TILE, THE EXECUTOR NAMES THE OBJECT.
    ///
    /// <para>
    /// The sentence travels on the argument itself, once, where `plan_shape` prints it and the plan compiler reads the
    /// flag beside it. Measured `round99` (`game-1795514126213`): the block she was reading said `可收的作物 (33,16)` while
    /// `harvestTargets` was empty and she stood nine to thirty-five tiles away, so the only way to write the step was to
    /// retype an id no reading carried - four observations and three game hours spent learning that. An id a caller must
    /// type is a defect; an id that stops the wrong object being acted on is not, so the intent stays hers and the
    /// identity moves to the executor, which is the only half holding the live tile.
    /// </para>
    /// </summary>
    private const string ResolvedTargetIdentityMeaning =
        "The identity of the object on this tile. OMIT IT: the body mints it from the LIVE tile at execution (`resolvedAtExecution`), by the family this action's own row declares, and the receipt states `targetId_source=resolved_at_execution` with the identity and kind it used. Sent anyway, it is compared against what the tile holds now and a different object answers `<action>_target_changed:<expected>:<found>`.";

    /// <summary>
    /// What the identity argument means on the ONE action whose target is a FACILITY scoped by the floor she stands on,
    /// rather than an object on a tile she names.
    ///
    /// <para>
    /// A separate sentence from <see cref="ResolvedTargetIdentityMeaning"/> because the refusal a stale value earns is a
    /// different one: a tile mints whichever object stands there now, while a facility is looked up by its own opaque id
    /// and a floor that no longer answers to it has no ladder to act on
    /// (<c>mine_exit_ladder_target_unavailable</c>) - the word the resolver already answers, not a second one invented
    /// for this declaration.
    /// </para>
    /// </summary>
    private const string ResolvedMineExitLadderMeaning =
        "The way out of this mine floor. OMIT IT: the body resolves the level's own exit ladder on the game thread (`resolvedAtExecution`); the receipt states `targetId_source=resolved_at_execution` with the ladder it used. Refused `facility_absent:mine_exit_ladder:<location>` when the floor carries none and `facility_ambiguous:mine_exit_ladder:<location>:count=<n>` when it carries several. Sent anyway, it is compared against the live ladder and a different one answers `mine_exit_ladder_target_unavailable`.";

    /// <summary>The argument name every target-carrying action uses, so the wrapper above cannot misspell what it marks.</summary>
    private const string ExpectedTargetIdArgument = "expectedTargetId";

    /// <summary>The argument name of the item a pickup promises, so the wrapper below cannot misspell what it marks.</summary>
    private const string ExpectedQualifiedItemIdArgument = "expectedQualifiedItemId";

    /// <summary>
    /// The one argument name whose value is the backpack slot of the tool THIS ROW'S OWN <c>tool:</c> claim names.
    /// </summary>
    private const string SlotArgument = "slot";

    /// <summary>
    /// The same descriptor with its <c>slot</c> declared RESOLVED BY THE BODY
    /// (<see cref="FarmhandActionArgument.ResolvedAtExecution"/>): the caller may leave it out and the handler takes the
    /// slot its own <c>tool:</c> claim selects (<c>TrySelectDeclaredTool</c>), refusing by name when the pack answers
    /// nothing.
    ///
    /// <para>
    /// ONLY AN ACTION WHOSE TOOL COMES FROM ITS OWN DECLARATION EARNS AN ABSENT SLOT. The value must be derivable on the
    /// game thread by the producer AND refused by name when it cannot be: `ResolveOwnedTool` ranks the pack by the claim,
    /// and its refusal is <c>tool_not_owned:&lt;word&gt;</c> - the same code every declared-tool action has always answered
    /// the caller's own slot with, so no second refusal word is invented here. An action whose SLOT IS A CHOICE keeps it
    /// required: `fertilize_tile`/`place_wood_fence`/`plant_*` name an item stack (only the caller knows which of two
    /// fertilizers it means), `clear_debris` obeys the named slot and happens to demand it hold a tool, and `remove_fence`
    /// requires the named slot to BE the held one - three different facts, none of which the body could recompute from a
    /// claim.
    /// </para>
    /// <para>
    /// WHY THE ROW SAYS SO AND THE BUILDER DOES NOT. A blanket flag would grant the omission to `clear_debris`, whose
    /// handler reads the caller's index directly, so the marking is per action - and `ResolvesToolSlotAtExecution` is the
    /// ONE spelling of it, refusing at type initialization any row that tries to mark a slot it never declares or a tool
    /// it never claims. `ResolvedSlotAtExecutionDeclarationTests` holds both directions over the whole catalogue, so a
    /// ninth declared-tool action that stays silent fails there by name.
    /// </para>
    /// <para>
    /// AND IT IS NOT A PROMISE ABOUT THE WORLD. The dropped index cannot be wrong, because the number she would have
    /// copied out of <c>snapshot.toolSlots</c> indexes a pack that re-packs between the compile and the run: the body ranks
    /// it again at the moment it swings, which is the same reading the receipt publishes as `slot=`.
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptor ResolvesToolSlotAtExecution(FarmhandActionDescriptor descriptor)
    {
        bool claimsATool = descriptor.ResourceTemplate.Any(claim => claim.Key.StartsWith("tool:", StringComparison.Ordinal));
        if (!claimsATool || !descriptor.Arguments.Any(argument => string.Equals(argument.Name, SlotArgument, StringComparison.Ordinal)))
            throw new InvalidOperationException("an action declaring its tool slot resolved at execution must declare a tool: claim AND a slot argument");
        return descriptor with
        {
            Arguments = descriptor.Arguments
                .Select(argument => string.Equals(argument.Name, SlotArgument, StringComparison.Ordinal)
                    ? argument with { ResolvedAtExecution = true }
                    : argument)
                .ToArray(),
        };
    }

    /// <summary>
    /// The same descriptor with its CHORE declared: this action's success takes the row it addressed out of the family it
    /// addressed, so the family's remaining rows are work of the same kind still to do.
    ///
    /// <para>
    /// One wrapper rather than a <c>with { Chore = ... }</c> at every consuming row, and a separate one from
    /// <see cref="Leaves"/> because the two are opposite answers to ONE question: a row that consumes says nothing about
    /// why, and a row that does not must say why. The family name is not an argument here - it is the row's own
    /// <c>TargetFamily</c>, restated nowhere (see <see cref="FarmhandChoreDeclaration"/>).
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptor Finishes(FarmhandActionDescriptor descriptor) =>
        descriptor with { Chore = new FarmhandChoreDeclaration(Consumes: true) };

    /// <summary>
    /// The same descriptor stating that working its own family leaves that family's rows where they are, with the reason
    /// from <see cref="FarmhandChoreDeclaration.LeavesRowsReasons"/>.
    ///
    /// <para>
    /// THE REASON IS REQUIRED for the same reason <c>Clears</c>'s destructiveness flag is: the answer this replaces is
    /// silence, and a default would let the next row stay silent without noticing that silence is what the Host has to
    /// report as `未测`.
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptor Leaves(FarmhandActionDescriptor descriptor, string reason) =>
        descriptor with
        {
            Chore = FarmhandChoreDeclaration.LeavesRowsReasons.Contains(reason, StringComparer.Ordinal)
                ? new FarmhandChoreDeclaration(Consumes: false, reason)
                : throw new InvalidOperationException($"{nameof(FarmhandChoreDeclaration)} reason '{reason}' is not in the declared set."),
        };

    private static FarmhandActionRegistration R(string id, string family) => new(id, family, 1, FarmhandActionLifecycle.Published, FarmhandOperationKind.ReadOnly, null, A(null, Array.Empty<FarmhandActionResourceTemplateClaim>(), "observation_complete") with { Effects = DeclaredEffectsOf(id) });
    /// <summary>
    /// One descriptor from a list of <c>(name, type)</c> arguments, none of which is a TILE: an argument named
    /// <c>x</c> or <c>y</c> built here is left <see cref="FarmhandTileSpace"/>-less on purpose, so
    /// <c>a_coordinate_argument_names_the_map_it_is_on</c> fails by action and argument.
    /// </summary>
    private static FarmhandActionDescriptor A(IReadOnlyDictionary<string,string>? facts = null, IReadOnlyList<FarmhandActionResourceTemplateClaim>? resources = null, string postcondition = "native_action_postcondition", params (string,string)[] args) =>
        Describe(facts, resources, postcondition, null, args);

    /// <summary>
    /// The same, where the action addresses a TILE: its <c>x</c>/<c>y</c> pair is the coordinates of a place on the map
    /// the actor is standing on, and that is declared HERE rather than repeated on each argument.
    ///
    /// <para>
    /// WHY THE SPACE IS THE BUILDER'S NAME. Measured <c>round82</c>, twice in one run: <c>enter_exit(64,14)</c> from
    /// <c>FarmHouse(3,11)</c> and <c>enter_exit(90,15)</c> from <c>AnimalShop(13,19)</c> both named the door tile of the map
    /// she had just LEFT, and the refusal answered <c>door_out_of_range ... distance=61</c> - a walk that does not exist.
    /// A coordinate whose map is stated nowhere is a coordinate the caller can copy from the wrong map, so the two
    /// builders are different words for two different shapes instead of one helper that guesses from the argument's name.
    /// </para>
    /// </summary>
    /// <summary>A posture that names no target: the subject is the body, and the postcondition is its own state.</summary>
    private static FarmhandActionDescriptor PostureA(string postcondition, string nativeBinding) =>
        new(Array.Empty<FarmhandActionArgument>(), new Dictionary<string, string>(), EmbodiedActorResource, "write", postcondition, nativeBinding);

    /// <summary>Walk beside a player; optional `expectedPlayerId` resolves their live tile at execution time.</summary>
    private const string AccompanyExpectedPlayerIdMeaning = "Optional multiplayer player id copied from `otherFarmers[].playerId`. When supplied, the body resolves that player's LIVE tile at execution time instead of failing on a stale snapshot tile.";
    private static FarmhandActionDescriptor BesidePlayerA() =>
        new(
            new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedPlayerId", "string", null, AccompanyExpectedPlayerIdMeaning, ResolvedAtExecution: true) },
            new Dictionary<string, string>(), EmbodiedActorResource, "write", "beside_player", "StardewBodyController");

    private static FarmhandActionDescriptor SeatA() =>
        new(
            new[]
            {
                new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
                new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
                new FarmhandActionArgument("expectedTargetId", "string", Description: SeatTargetMeaning),
            },
            new Dictionary<string, string>(),
            EmbodiedActorResource,
            "write",
            "seated",
            "Farmer.BeginSitting");

    private static FarmhandActionDescriptor TileA(IReadOnlyDictionary<string,string>? facts = null, IReadOnlyList<FarmhandActionResourceTemplateClaim>? resources = null, string postcondition = "native_action_postcondition", params (string,string)[] args) =>
        Describe(facts, resources, postcondition, FarmhandTileSpace.CurrentMap, args);

    /// <summary>
    /// The one walk action's argument set: the tile, and the caller's VETO over the clearing the walk does on its own route.
    ///
    /// <para>
    /// THE CHAIN IS THE WALK'S OWN. Measured `multiplayer-loop-1908e417`: a walk stopped beside two colliding weeds
    /// answering `clear_step_blocked;remaining_clears=2`, and the pass ended there while the body stood beside a weed with a
    /// scythe in its hand - so the one decision the body had every fact for was being handed back to a caller that would have
    /// to walk to it again. `clearPathWeeds` is therefore a veto rather than a permission: absent means the body rules on each
    /// tile as it reaches it (<see cref="PathClearancePolicy"/>), and `false` keeps the non-destructive walk it has always
    /// had. The occupant a cut covers is NOT stated here; it is the policy's reading of `cut_weeds`' own `Clears` row, so the
    /// whitelist has one owner rather than two.
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptor MoveToTileA() =>
        new(
            new[]
            {
                new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
                new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
                new FarmhandActionArgument(
                    "clearPathWeeds",
                    "boolean",
                    Description: "Optional veto. Absent: the walk auto-clears safe bounded non-destructive debris (default weed, stone, twig; see clearPathKinds) within the stamina safeguards and refuses clear_step_blocked for anything else. False: this walk clears nothing.",
                    ResolvedAtExecution: true),
                new FarmhandActionArgument(
                    "maxPathClears",
                    "integer",
                    Description: "Optional ceiling on how many tiles ONE walk may clear; absent means the policy's own ceiling. Every clear is its own action receipt, and a chain longer than the ceiling stops and asks.",
                    ResolvedAtExecution: true),
                new FarmhandActionArgument("clearPathKinds", "string", Description: "Optional session override of auto-clearable occupant kinds: comma-separated canonical kinds from weed,stone,twig,grass, or none/empty to disable. Unknown or unclearable kinds (crop, bush, building) are refused invalid_args.", ResolvedAtExecution: true),
            },
            new Dictionary<string, string>(),
            EmbodiedActorResource,
            "write",
            "native_action_postcondition");

    private static FarmhandActionDescriptor Describe(IReadOnlyDictionary<string,string>? facts, IReadOnlyList<FarmhandActionResourceTemplateClaim>? resources, string postcondition, FarmhandTileSpace? tileSpace, (string,string)[] args) =>
        new(args.Select(argument => new FarmhandActionArgument(
                argument.Item1,
                argument.Item2,
                TileSpace: argument.Item1 is "x" or "y" ? tileSpace : null)).ToArray(), facts ?? new Dictionary<string,string>(), resources ?? EmbodiedActorResource, resources is { Count: 0 } ? "read" : "write", postcondition);

    /// <summary>
    /// The same descriptor with each argument carrying a MEANING.
    ///
    /// A separate entry point because `A` takes `(name, type)` pairs, and passing a description as the second element
    /// of a pair silently writes a sentence into `type` - measured 2026-10-29, `use_raft` published
    /// `"slot": {"type": "The TOOL's backpack slot..."}`. A signature that cannot express the mistake is worth more
    /// than a comment warning about it.
    /// </summary>
    private static FarmhandActionDescriptor Described(FarmhandActionArgument[] arguments, string postcondition = "native_action_postcondition") => new(arguments, new Dictionary<string,string>(), EmbodiedActorResource, "write", postcondition);

    /// <summary>
    /// What `slot` means on an action whose handler compares the named slot against the actor's held one.
    ///
    /// Published per ARGUMENT rather than as one Host-side paragraph, because the families disagree: some handlers read
    /// `Items[CurrentToolIndex]` and refuse a slot that is not the held one, while an item action's slot is any pack
    /// index. One sentence covering both was false for one of them - measured 2026-10-29, the Host carried exactly such a
    /// sentence ("never a backpack index") that is false for all four of them.
    ///
    /// <para>
    /// An action that declares a `tool:&lt;category&gt;` claim publishes <see cref="AutoSelectedToolSlotMeaning"/> instead:
    /// its handler selects the tool its own claim names and restores the actor's selection afterwards, so a slot that
    /// differs from `currentToolSlot` is recorded rather than refused. `InventoryAddressabilityTests` reads each published
    /// claim and fails when an action's slot description and its enforcement disagree.
    /// </para>
    ///
    /// <para>
    /// WHO STILL PUBLISHES THIS SENTENCE, and why it is a gap rather than a design: the five actions whose requirement is
    /// a native PREDICATE rather than a category - `clear_cask` and `break_container` (any `isHeavyHitter()` tool),
    /// `remove_placed_item` (an Axe OR a Pickaxe), `toggle_tool_light` (a Lantern) and `use_raft` (a Raft). A
    /// `tool:&lt;category&gt;` claim names one category and cannot say "any of these", so those handlers still demand the
    /// hand. `ToolPreconditionUniformityTests.TheActionsWhoseToolRequirementIsAPredicateAreNamed` prints them on every
    /// run; that list shrinking is the measure of this gap closing, and it is what stops the sentence from spreading.
    /// </para>
    /// </summary>
    private const string ToolSlotMeaning = "The TOOL's backpack slot, which must also be `snapshot.currentToolSlot`: the tool family validates `CurrentToolIndex == slot` and the tool's own type. `equipFor` answers this slot for you and writes no step - the handler selects the tool its own claim names.";

    /// <summary>What `slot` means on an action that consumes an inventory item: any backpack index, no tool rule.</summary>
    private const string ItemSlotMeaning = "The item's backpack slot. Unlike a tool action's slot this need not be the held one - `snapshot.toolSlots` lists tools only, so an item's slot is never published there.";

    /// <summary>
    /// What `slot` means on the one action that offers an item to a TEAMMATE, where the item id is the address and the
    /// slot is only where it sat when the plan was written.
    ///
    /// <para>
    /// Both halves are the handler's own words (<see cref="GiftProposalAuthority"/>): a slot that does not hold the named
    /// item is refused `gift_item_not_held`, and the live slot is re-resolved from the item id afterwards, because the pack
    /// shifts between the request and the frame. So the number a caller copies is a claim about the item and never a claim
    /// that must still be true when the frame runs - which is the half `ItemSlotMeaning` says nothing about.
    /// </para>
    /// </summary>
    private const string OfferedGiftSlotMeaning = "The item's backpack slot, and the ITEM is the address: `expectedQualifiedItemId` names what she offers, a slot that does not hold that item is refused `gift_item_not_held`, and the body re-resolves the live slot from the item id afterwards, so a pack that shifted since the plan was written cannot send the wrong stack. The recipient answers the proposal, so nothing leaves her pack here.";
    private const string ExpectedPlayerIdMeaning = "The TEAMMATE this offer is for, copied from `otherFarmers[].playerId` in the most recent observe result - a multiplayer player id, which is the only id that family publishes. A stale copy is refused rather than applied: the body re-resolves the live farmer from it before the proposal is filed.";

    /// <summary>
    /// What `slot` means on an action that takes a carried TOOL and does not require it to be the held one.
    ///
    /// Every action that consumes a tool declares a `tool:` claim and selects the tool it names itself
    /// (`ResolveDeclaredTool` / `TrySelectDeclaredTool`), so the number a caller passes is recorded in the receipt and
    /// never compared to `CurrentToolIndex`. Publishing <see cref="ToolSlotMeaning"/> there demanded something nothing
    /// checks: a caller reading it would believe a mismatch is refused when it is ignored.
    /// </summary>
    private const string AutoSelectedToolSlotMeaning = "The TOOL's backpack slot, copied from `snapshot.toolSlots`. The action selects the tool its `tool:` claim declares and restores the selection afterwards, so it need NOT be `snapshot.currentToolSlot` - the number is reported in the receipt. Omitted (`resolvedAtExecution`), the body takes the slot the claim selects, which is what lets a plan name a tile the submit-time snapshot lacks, and refuses `tool_not_owned:<claim>` or `tool_upgrade_insufficient`/`tool_being_upgraded` by name.";

    /// <summary>
    /// What `slot` means on an action whose named slot must hold the exact item AND be the held one.
    ///
    /// `clear_debris` is the tool case of this shape: it uses the tool in the named slot but never requires it to be
    /// held. The item actions below do require it, and they read `Items[CurrentToolIndex]` through `TryGetHeldItem`.
    /// </summary>
    private const string CarriedToolSlotMeaning = "The TOOL's backpack slot, copied from `snapshot.toolSlots`. The slot must hold a tool this action can use, but it need not be `snapshot.currentToolSlot`: the handler takes the tool from the named slot directly.";

    /// <summary>What `slot` means on an action that consumes a held non-tool item (clothing, a display item, hay).</summary>
    private const string HeldItemSlotMeaning = "The backpack slot HOLDING the item this action consumes, which must also be `snapshot.currentToolSlot`: the handler reads `Items[CurrentToolIndex]` and refuses with a named `*_not_held_in_requested_slot` code when the named slot is not the held one. `snapshot.currentToolSlotItem` names what that slot holds.";

    /// <summary>
    /// What `x`/`y` mean on a location-transition action: the WARP or DOOR tile you stand next to, never the tile you
    /// end up on.
    ///
    /// Measured 2026-10-30 (`round8`): the companion was at `Farm:60,26` and called
    /// `builder.enter_exit({ x: 64, y: 14 })` - the FarmHouse door's own source tile, which it had read from
    /// `snapshot.warps[]`. The script COMPILED, and the runtime then refused with
    /// `door_out_of_range source=64,14;door=64,14` because the actor was sixteen tiles away. The refusal carried
    /// `requiredArguments: [{name:"x",type:"integer"},{name:"y",type:"integer"}]`, so the model already knew the
    /// names - what it could not know is that these coordinates name the SOURCE side of a transition. Every other
    /// action family in this catalog uses `x`/`y` for the tile being acted on, which makes the wrong reading the
    /// natural one.
    /// </summary>
    public const string TransitionSourceTileMeaning = "The SOURCE tile of the transition - the door or warp tile you must already be standing next to. This is NOT the destination: which map and tile you arrive at is decided by the warp itself, and `snapshot.warps[]` lists each one as `{sourceX, sourceY, target, accessible}` with the source side matching these coordinates.";

    /// <summary>
    /// <summary>
    /// What `expectedTargetId` means on a seat: the piece, not the tile, and the refusal a non-seat earns.
    /// </summary>
    /// <remarks>
    /// The two refusals this action reads BEFORE the native call are `sit_seat_not_a_seat` (the piece's own
    /// `GetSeatPositions` is empty - a table, a lamp) and `sit_seat_occupied` (every place the seat publishes is taken);
    /// `Farmer.BeginSitting` returns void and has five early returns, so a success that cannot be read back is the one answer
    /// this action must never give.
    /// </remarks>
    private const string SeatTargetMeaning =
        "The opaque `placed_furniture` target id of the seat standing on this tile, copied from the `worldObjectTargets` entry of the MOST RECENT observe result. It binds the location, the tile and the piece, so it is also what proves the seat is still the one you saw; a piece that is not a seat is refused by name rather than reported as a failed animation.";

    /// <summary>
    /// What `emote` means on the gesture that shows it: the two engine guards, and the balloons the GAME sends.
    ///
    /// <para>
    /// MEASURED `round99` (turn 109, `UndergroundMine1` at `2500`): `express_emote(note)` came back `emote_busy` with
    /// `emoting=true;current_emote=24`, and 24 is the SLEEPY balloon `Game1` sends the avatar itself at 24:00 and 25:00
    /// (<c>Game1.cs:5962</c>, <c>:5967</c>) - a balloon the caller never sent, at a minute nothing on the surface
    /// mentioned. The refusal was right and the turn was wasted anyway. <c>Farmer.doEmote</c> is
    /// `if (!Game1.eventUp && !isEmoting)` and keeps no pending gesture (<c>Farmer.cs:9046-9055</c>), so a request that
    /// meets either guard is a NO-OP rather than a queued gesture; both guards are facts the caller can read for itself
    /// (`snapshot.actorDispositionKind` is `event` during a cutscene), so they belong where the word is chosen - on the
    /// argument's own meaning, which `plan_shape` prints - and not only on the refusal.
    /// </para>
    /// </summary>
    public const string EmoteMeaning = "The emote word from the closed set. The Mod refuses rather than queues, because `Farmer.doEmote` keeps no pending gesture: `cutscene_active` while a cutscene holds the actor (`snapshot.actorDispositionKind` is `event`), and `emote_busy` while a balloon is still playing, which reports `retry_window_ms` and clears by itself. The game also emotes the avatar ITSELF at 24:00 and 25:00 (the sleepy balloon), so a gesture sent in those two minutes waits about two seconds for a balloon this tool never sent.";
    private static FarmhandActionDescriptor Target() => TileA(null, null, "native_action_postcondition", ("x","integer"),("y","integer"),("expectedTargetId","string"));

    /// <summary>
    /// A location transition whose coordinates name the door/warp SOURCE tile.
    ///
    /// ONE ACTION, TWO NATIVE ENTRIES. `enter_exit` resolves the map's own door when the tile carries one and the plain
    /// warp otherwise, and the two differ in ONE thing, which is the native entry: a door additionally goes through the
    /// game's own door action (`GameLocation.checkAction`'s Warp family), while a plain warp tile calls
    /// `Game1.player.warpFarmer` itself. It is NOT a difference in reach - both run through <c>RequestLocalEnterExit</c>,
    /// whose gate is <c>Utility.tileWithinRadiusOfPlayer(sourceX, sourceY, 1, Game1.player)</c> - and the only things
    /// `doorOwned` decides are which word the same refusal carries (`door_out_of_range` or `warp_out_of_range`,
    /// `door_not_available` or `warp_not_available`) and which terminal the arrival mints (`enter_exit_completed` or
    /// `travel_completed`).
    ///
    /// <para>
    /// SO IT DECLARES THE REACH THE HANDLER ENFORCES. The plain-warp half declared nothing until round99, and the
    /// sentence that justified it - "a warp reaches `travel_completed` from wherever the actor stands" - was false of
    /// the code beneath it: the shared gate refuses a wander from two tiles away with `warp_out_of_range`, because the
    /// body of this Mod may not teleport across a map it could walk. Declaring nothing published
    /// `approach_requirement_undeclared` (a value the caller cannot tell from "no constraint"), so the range existed
    /// only in the refusal - and the Host's own walk insertion reads this number
    /// (`body-program-script.ts#approachTilesOf`, which falls back to `0` when the surface states none) to decide
    /// whether the step before a transition already stands close enough.
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptor Transition() => new(
        new[]
        {
            new FarmhandActionArgument("x", "integer", null, TransitionSourceTileMeaning, FarmhandTileSpace.CurrentMap),
            new FarmhandActionArgument("y", "integer", null, TransitionSourceTileMeaning, FarmhandTileSpace.CurrentMap),
        },
        new Dictionary<string, string>(),
        Array.Empty<FarmhandActionResourceTemplateClaim>(),
        "write",
        "native_action_postcondition")
    {
        // A transition's x/y is the warp SOURCE tile, and an edge exit's source lies one tile OUTSIDE the map, so this
        // action's coordinate floor is the producer's own source floor rather than the walk-target one. Every other
        // action using x/y keeps the default 0: an off-map tile is never a walk target.
        Acceptance = new FarmhandExecutionAcceptanceFacts(
            MinimumTileCoordinate: FarmhandWarpCoordinateRange.MinimumSourceCoordinate),
        Approach = FarmhandActionApproachRequirement.Adjacent,
    };

    private static FarmhandActionDescriptor TargetWith(string toolCategory, FarmhandResourceTemplateValue toolUpgrade) => TileA(null, ToolResource(toolCategory, toolUpgrade), "native_action_postcondition", ("x","integer"),("y","integer"),("expectedTargetId","string"));

    private static FarmhandActionDescriptor SlotTargetWith(string toolCategory, FarmhandResourceTemplateValue toolUpgrade, string slotMeaning, string postcondition = "native_action_postcondition") => ResolvesToolSlotAtExecution(new(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, slotMeaning), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), ToolResource(toolCategory, toolUpgrade), "write", postcondition));
    private static FarmhandActionDescriptor TargetItem(string postcondition = "native_action_postcondition") => TileA(null, null, postcondition, ("x","integer"),("y","integer"),("expectedQualifiedItemId","string"),("expectedTargetId","string"));
    private static FarmhandActionDescriptor SlotTarget(string slotMeaning) => new(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, slotMeaning), new FarmhandActionArgument("expectedTargetId", "string") }, new Dictionary<string, string>(), EmbodiedActorResource, "write", "native_action_postcondition");

    /// <summary>
    /// What `chestId` means on the two container actions: the published identity of the container, which IS
    /// its address.
    ///
    /// No `x`/`y` beside it, because that would be the same fact twice: `BuildContainerTargetId` hashes the
    /// location, the tile and the chest type into this one id, and the body reverses that by walking the
    /// location's containers and matching the id (`ResolveStorageContainerById`) - so the tile is *derived*
    /// here rather than trusted from the caller, and a container that has moved no longer matches anything.
    /// </summary>
    private const string ChestIdMeaning = "The container's published id, copied from `targetId` of the chestStoreTargets / chestRetrieveTargets row you mean. It already names the location, the tile and the chest type, so there is no separate `x`/`y` argument: the body re-derives the tile from this id and refuses `chest_target_changed` when no live container answers to it (removed, moved, or replaced by another chest type). A fridge is named by the same kind of id.";

    /// <summary>
    /// What `expectedQualifiedItemId` means when storing: which carried item to put in.
    ///
    /// No `slot`, and the reason is the item itself rather than a convenience. The container half of this
    /// action is named by ONE identity, and the pack half is the same kind of fact: the body takes the first
    /// carried stack of this item id - the exact rule `chest_retrieve` has always used on the container side
    /// (`GetItemsForPlayer().FirstOrDefault(...)`) - so two carried stacks of one item are one address here
    /// too. The slot that actually moved is published in the receipt's evidence.
    /// </summary>
    private const string ChestStoreItemMeaning = "The item id to move, copied from `qualifiedItemId` of the chestStoreTargets row. There is no `slot`: the body takes the FIRST stack of this item id in the backpack and releases exactly that stack, and the receipt's `source_slot` names which one moved. Refused `item_not_owned_in_slot` when the backpack holds none of it by then.";

    /// <summary>What `expectedQualifiedItemId` means when taking: which item inside the container to withdraw.</summary>
    private const string ChestRetrieveItemMeaning = "The item id to move, copied from `qualifiedItemId` of the chestRetrieveTargets row. There is no `slot`: the body takes the FIRST stack in the container holding this item id, so the item id is the whole address on the container's side too. Refused `chest_empty` when nothing there still holds it.";

    /// <summary>
    /// A storage-container action: name the container, name the item.
    ///
    /// Two arguments and no geometry, because a container action's subject is a container and an item - the
    /// tile and the pack slot are facts the snapshot already publishes, and asking for them again asked the
    /// caller to keep two spellings of one address in sync (`slot` for `chest_retrieve` was worse still: the
    /// item lives in the CHEST's slots, and the handler never read the value at all). Perception mirrors the
    /// world completely; this descriptor is the execution slice, and the slice is the two facts the body
    /// cannot derive - which container, which item. Everything else it re-derives on the game thread.
    /// </summary>
    private static FarmhandActionDescriptor ContainerItemTarget(string itemMeaning) => new(
        new[]
        {
            new FarmhandActionArgument("chestId", "string", null, ChestIdMeaning),
            new FarmhandActionArgument("expectedQualifiedItemId", "string", null, itemMeaning),
        },
        new Dictionary<string, string>(),
        EmbodiedActorResource,
        "write",
        "native_action_postcondition");

    /// <summary>
    /// load_building_chest carries a required `slot` because the native Load branch reads
    /// `who.ActiveObject` (Building.cs:764) — the HELD item, which is `Items[CurrentToolIndex]`
    /// — and not "some item in the pack", unlike chest_store. The slot names the inventory
    /// slot to HOLD for the call, which is what the branch reads; this action selects it around
    /// the call and restores the previous selection afterwards, refusing with
    /// item_not_owned_in_slot when the slot holds no Object. x,y is the building chest's
    /// published interaction tile and expectedTargetId the opaque "which building's which
    /// chest" id.
    /// </summary>
    private static FarmhandActionDescriptor BuildingChestLoad() => new(
        new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, "The backpack slot holding the item to load. This action SELECTS that slot for the native call and restores the previous selection after, so it need not be the held one now - but it is not a tool slot."), new FarmhandActionArgument("expectedTargetId", "string") },
        new Dictionary<string, string>(),
        EmbodiedActorResource,
        "write",
        "building_chest_loaded",
        "Building.PerformBuildingChestAction");

    /// <summary>
    /// collect_building_chest_output takes no slot: the native Collect branch takes whatever
    /// single stack the chest holds, and a chest holding two or more stacks is refused by name
    /// (building_chest_requires_menu) rather than handed to the container menu the branch would
    /// otherwise open.
    /// </summary>
    private static FarmhandActionDescriptor BuildingChestCollect() => new(
        new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId", "string") },
        new Dictionary<string, string>(),
        EmbodiedActorResource,
        "write",
        "building_chest_output_collected",
        "Building.PerformBuildingChestAction");

    /// <summary>
    /// ride_minecart carries the station tile plus the opaque published ride
    /// selector, and names the ride's own terminal so the Host can map exactly
    /// this action's postcondition instead of a bare coordinate pair.
    /// </summary>
    /// <summary>shop_purchase carries an opaque shop target, the good's wire identity and a
    /// quantity. It deliberately has no coordinates: it buys from a shop the actor already
    /// stands next to, and refuses with shop_counter_out_of_reach otherwise, because
    /// walking is move_to_tile's job — so a walk failure is never reported as a trade
    /// failure.</summary>
    private static FarmhandActionDescriptor ShopPurchase() => A(
        null,
        null,
        "item_purchased",
        ("expectedTargetId", "string"), ("expectedQualifiedItemId", "string"), ("quantity", "integer"));

    private static FarmhandActionDescriptor MinecartRide() => TileA(
        null,
        null,
        "minecart_ride_completed",
        ("x", "integer"), ("y", "integer"), ("expectedTargetId", "string"));

    /// <summary>
    /// The mine elevator has no client coordinate: its whole intent is WHICH
    /// already-reached floor to select, and the native floor set is a pure function
    /// of the live <c>MineShaft.lowestLevelReached</c> (floor 0, plus every multiple
    /// of 5 up to min(lowestLevelReached, 120) — the exact enumeration
    /// <c>MineElevatorMenu</c> builds at MineElevatorMenu.cs:16/37). The Mod
    /// re-derives that set on the game thread and refuses an unadvertised floor, so a
    /// client cannot use this action to teleport to a level the player has not
    /// reached.
    ///
    /// Terminal: the selection the menu itself performs —
    /// <c>Game1.enterMine(floor)</c> after setting the public
    /// <c>Farmer.ridingMineElevator</c> flag (the mine entrance reads it to place the
    /// actor on the elevator tile rather than the ladder), or for floor 0 the
    /// <c>Game1.warpFarmer("Mine", 17, 4)</c> return. Both are public; the floor
    /// SELECTION only exists inside the menu's receiveLeftClick, which is why this is
    /// an action rather than a travel target. See
    /// farmhandexecutioncontroller.mineelevatoractions.cs.
    /// </summary>
    private static FarmhandActionDescriptor ElevatorFloor() => A(
        null,
        null,
        "mine_elevator_floor_selected",
        ("expectedTargetId", "string"));

    /// <summary>
    /// ship_item's subject is a shipping bin and an item, so it declares the bin's footprint tile (a hint the body
    /// never executes against - the live bin is re-resolved by its opaque id) and the item id the body resolves the
    /// FIRST carried stack of. The item id's meaning is published here because `plan_shape` answers from it.
    /// </summary>
    private static string ShipItemMeaning =>
        "The item id to ship, copied from `qualifiedItemId` of the shippingBinTargets row. There is no `slot`: the body takes the FIRST carried stack of this item id on arrival and ships exactly that stack, because the walk to a bin takes many ticks and a magnet pickup or a stack merge shifts slots on the way. The receipt's `slot` names which stack actually moved.";

    /// <summary>
    /// The item id the ship body resolves on arrival. A separate helper from <see cref="TargetItem"/> because this
    /// action's item is what it hands to the native bin, not what it harvests from a tile.
    /// </summary>
    private static FarmhandActionDescriptor ShipItem() => new(
        new[]
        {
            new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
            new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
            new FarmhandActionArgument("expectedQualifiedItemId", "string", null, ShipItemMeaning),
            new FarmhandActionArgument("expectedTargetId", "string", null, ShippingBinIdMeaning),
        },
        new Dictionary<string, string>(),
        EmbodiedActorResource,
        "write",
        "native_action_postcondition");

    /// <summary>
    /// The opaque shipping-bin identity, stated where the action that takes it can publish it: it already binds the
    /// location and the bin's footprint, so the body re-resolves the live bin from it and a bin that moved or was
    /// replaced is refused as `shipping_bin_target_changed` rather than retargeted.
    /// </summary>
    private const string ShippingBinIdMeaning =
        "The bin's published id, copied from `targetId` of the shippingBinTargets row. It already names the location and the bin's footprint, so the body re-resolves the live bin from it; a bin that has moved or been replaced is refused `shipping_bin_target_changed` instead of being retargeted onto whatever now stands there.";

    /// <summary>advance_day carries no arguments: its target is the actor's own bed and its
    /// readiness is native state, so no client coordinate, slot, or target identity is trusted.</summary>
    private static FarmhandActionDescriptor Lifecycle() => new FarmhandActionDescriptor(
        Array.Empty<FarmhandActionArgument>(),
        new Dictionary<string, string>(),
        EmbodiedActorResource,
        "write",
        "day_advanced",
        null) with
    {
        WatchdogMs = FarmhandActionCatalog.LifecycleWatchdogMs,
    };
    /// <summary>
    /// `machine_load`'s subject is a machine tile, a carried slot and the item that slot holds. The item is NOT pinned
    /// here: which inputs a machine accepts is the machine's own content (`Data/Machines`), so the surface names the
    /// machine row that answers it instead of restating one answer in this source.
    ///
    /// <para>
    /// It used to be `SlotItemTarget("(O)433")` - one Keg rule (five coffee beans) published as a general machine
    /// action, with the handler refusing every other machine by name. The pin was a boundary in the wrong place: the
    /// game has a whole table of machine rules, and `Data/Machines` already states every one of them. Measured
    /// 2026-10-31: a furnace, a preserves jar and a cheese press were all refused by an action whose name promised
    /// machines generally.
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptor MachineLoad() => Described(new[]
    {
        new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
        new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
        new FarmhandActionArgument("slot", "integer", null, ItemSlotMeaning),
        new FarmhandActionArgument("expectedQualifiedItemId", "string", null, MachineLoadItemMeaning),
        new FarmhandActionArgument("expectedTargetId", "string"),
    });

    /// <summary>
    /// Where `machine_load`'s item comes from: the machine, not this catalog. The body re-reads the machine's own
    /// `Data/Machines` rows on the game thread and asks the machine itself whether it takes this item, so the value a
    /// caller can copy is the one discovery published on that machine's row.
    /// </summary>
    private const string MachineLoadItemMeaning =
        "The item to load into the machine, copied from `loadInputQualifiedItemId` of the machineTargets row. The machine's own Data/Machines rows decide which inputs it accepts and how many it consumes; the row publishes the item that machine takes. An input its data does not accept is refused `machine_load_unsupported_input`, and that refusal names the inputs the machine does take.";

    /// <summary>
    /// The planting pair's argument list: `plant_seed` and `plant_sapling` take the same five names as the other
    /// slot-item targets, and their `expectedTargetId` is the one argument the BODY can answer for itself
    /// (<see cref="FarmhandActionArgument.ResolvedAtExecution"/>).
    ///
    /// <para>
    /// WHY THESE TWO AND NOT THE SHAPE: their identities are pure functions of arguments the request already carries -
    /// `BuildSeedTargetId`/`BuildTreeSaplingTargetId` read `(location, x, y, expectedQualifiedItemId)` and nothing else -
    /// so a plan whose own earlier node creates the target can leave the value out and the body resolves it on the game
    /// thread. The SLOT is declared here for the same reason and on the same evidence: both bodies resolve it from the
    /// item the request names (`ResolveLiveSlot`) and treat the caller's index as evidence only
    /// (`farmhandexecutioncontroller.farmingconstructionactions.cs`, `slot=`/`named_slot=`), so an index nobody sent costs
    /// the request nothing. `fertilize_tile` keeps the plain list on purpose: its target identity embeds the caller's
    /// SLOT (`BuildFertilizerTargetId`), a backpack index that moves between the compile and the run, so there is no
    /// value the body could resolve that the caller did not have to name; the pinned forms (`place_wood_fence`,
    /// `place_crab_pot`, `bait_crab_pot`) embed a slot for the same reason.
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptor PlantedTarget() => Described(new[]
    {
        new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
        new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap),
        new FarmhandActionArgument("slot", "integer", null, ItemSlotMeaning, ResolvedAtExecution: true),
        new FarmhandActionArgument("expectedQualifiedItemId", "string"),
        new FarmhandActionArgument("expectedTargetId", "string", ResolvedAtExecution: true),
    });

    private static FarmhandActionDescriptor SlotItemTarget(string? exactQualifiedItemId = null) => exactQualifiedItemId is null
            ? Described(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, ItemSlotMeaning), new FarmhandActionArgument("expectedQualifiedItemId", "string"), new FarmhandActionArgument("expectedTargetId", "string") })
            : Described(new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("slot", "integer", null, ItemSlotMeaning), new FarmhandActionArgument("expectedQualifiedItemId", "string", null, ExactItemPinMeaning(exactQualifiedItemId)), new FarmhandActionArgument("expectedTargetId", "string") }) with
        {
            Acceptance = new FarmhandExecutionAcceptanceFacts(ExactExpectedQualifiedItemId: exactQualifiedItemId),
        };

    /// <summary>
    /// The sentence that publishes an exact item pin on the argument the pin narrows.
    ///
    /// The pin is a real product boundary where an action takes exactly one item: `place_wood_fence` takes `(O)322`,
    /// `place_crab_pot` `(O)710`, `bait_crab_pot` `(O)685`. What was wrong was that a caller could not SEE it: the
    /// argument is a bare `string` and the only way to learn the restriction was to be refused. `plan_shape` answers
    /// from these descriptions, so this is where a caller looks BEFORE writing a plan.
    ///
    /// `machine_load` used to be in this list and is not any more: the item a machine accepts is its own content row,
    /// so it is published on the machine row (`loadInputQualifiedItemId`) rather than pinned here - see
    /// <see cref="MachineLoadItemMeaning"/>.
    ///
    /// Derived from the SAME value that builds the acceptance fact, never a second spelling: the published sentence
    /// cannot promise something the enforcement does not do, and a new exact-pinned action inherits it by declaring
    /// its pin once.
    /// </summary>
    private static string ExactItemPinMeaning(string exactQualifiedItemId) =>
        $"Exactly {exactQualifiedItemId}, and no other qualified item id: this action's acceptance refuses every other value on this argument before any native call runs. Copy the id from the target's own published field instead of substituting the item you would rather use.";
    /// <summary>
    /// Frozen Body Program read-only source descriptor: machine_inspect is a
    /// read-only observation whose declared output fact machine_target_id:string
    /// carries the action-validated opaque machine target identity that
    /// machine_load's expectedTargetId binds via RFC 6901 on the exact
    /// producing {programId,nodeId,nodeAttempt}.
    /// </summary>
    private static FarmhandActionDescriptor MachineInspect() => new(
        new[] { new FarmhandActionArgument("x", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("y", "integer", TileSpace: FarmhandTileSpace.CurrentMap), new FarmhandActionArgument("expectedTargetId","string") },
        new Dictionary<string, string> { ["machine_target_id"] = "string" },
        EmbodiedActorResource, "read", "native_action_postcondition");
    /// <summary>
    /// What EVERY action REQUIRES of the world and what it CHANGES, or why it has none.
    ///
    /// <para>
    /// LAZY, AND DELIBERATELY NOT A FIELD BESIDE THE ROWS. A static field initialized textually before
    /// <see cref="Registrations"/> would have to sit INSIDE the registration block, and four source-shape tests slice
    /// this file from the first \<id>\` they find to the next marker - a table placed there made them read the table's
    /// tail as if it were the action's descriptor (measured: BuildFarmBuildingActionSourceShapeTests,
    /// ClearFishPondActionSourceShapeTests, AcceptDailyQuestActionTests, DeclaredToolSelectionTests). The property is
    /// therefore declared here and its table is declared at the END of the file, so the text a source reader meets first
    /// is still the registration.
    /// </para>
    /// <para>
    /// ONE TABLE, AND IT ANSWERS EVERY REGISTRATION. <see cref="E"/> calls <see cref="DeclaredEffectsOf"/>, which
    /// throws for an id this table does not answer - so a new row cannot be silently empty, which is the defect the field
    /// exists to remove. ActionEffectDeclarationCoverageTests holds both directions (every registration has an entry,
    /// every entry names a registration), prints the population, and re-reads each entry against the handler or the
    /// receipt it names.
    /// </para>
    /// </summary>
    private static IReadOnlyDictionary<string, FarmhandActionEffects> DeclaredEffects => declaredEffects ??= DeclareEffects();

    /// <summary>The one dictionary <see cref="DeclaredEffects"/> builds on first use; null until then.</summary>
    private static IReadOnlyDictionary<string, FarmhandActionEffects>? declaredEffects;

    /// <summary>
    /// The declaration itself, keyed by the action id it belongs to. Declared at the END of the file for the reason
    /// <see cref="DeclaredEffects"/> states, and kept in this class because the ids are the CATALOGUE's own and a
    /// second file would let the two drift apart.
    /// </summary>
    /// <summary>
    /// What EVERY action REQUIRES of the world and what it CHANGES, keyed by the action id it belongs to.
    ///
    /// <para>
    /// WHY ONE TABLE AND NOT 106 DESCRIPTOR SUFFIXES. The facts are declared once per action and applied by
    /// <see cref="E"/>, which throws at type initialization for a registration this table does not answer - so a new row
    /// cannot be silently empty, which is the defect the field exists to remove. `ActionEffectDeclarationCoverageTests`
    /// holds both directions (every registration has an entry, every entry names a registration), prints the counts, and
    /// re-reads each entry against the handler or the receipt it names.
    /// </para>
    /// <para>
    /// THE IDS ARE THE CATALOGUE'S OWN. This file already carries action-keyed declarations beside the rows they describe
    /// (<see cref="ActionsThatChangeNothing"/>, <see cref="ModalResolvingActionIds"/>), and the thing they replace here is
    /// not a table but a SILENCE: four Host-side patches, each a pair of action ids written where nothing could check it
    /// against the Mod.
    /// </para>
    /// </summary>
    private static IReadOnlyDictionary<string, FarmhandActionEffects> DeclareEffects() =>
        new Dictionary<string, FarmhandActionEffects>(StringComparer.Ordinal)
        {
            ["move_to_tile"] = Effects(MovesActor("actor_position", "LocalMoveSpec")),
            ["equip_tool"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["ride_minecart"] = Effects(MovesActor("actor_location", "MinecartWarp")),
            ["ride_bus"] = Effects(MovesActor("actor_location", "answerDialogue")),
            ["select_mine_elevator_floor"] = Effects(MovesActor("actor_location", "warpFarmer")),
            ["use_raft"] = Effects(MovesActor("actor_position", "isRafting")),
            ["mount_transport"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["enter_mine"] = Effects(MovesActor("actor_location", "Game1.enterMine")),
            ["exit_mine"] = Effects(MovesActor("actor_location", "TryAnswerLocationQuestion")),
            ["enter_exit"] = Effects(MovesActor("actor_location", "warpFarmer"), RequiresPlace("exit_tile_of_this_map", "ResolveLocationWarp")),
            ["till_soil"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["pickup_item"] = Effects(Produces("pack_item", "postcondition")),
            ["water_crop"] = Effects(Consumes("watering_can_water", "watering_can_empty")),
            ["plant_seed"] = Effects(Consumes("seed", "seed_not_owned_in_pack")),
            ["fertilize_tile"] = Effects(Consumes("fertilizer", "fertilizer_not_owned_in_slot")),
            ["machine_inspect"] = None(FarmhandActionEffects.ObservationOnly),
            ["machine_load"] = Effects(Consumes("machine_input", "machine_load_input_not_owned_in_pack")),
            ["machine_collect_output"] = None(Unproven("machine_output")),
            ["collect_animal_product"] = None(Unproven("animal_product")),
            ["feed_animal"] = Effects(Consumes("hay", "hay_not_owned_in_slot")),
            ["use_item"] = Effects(Consumes("pack_item", "item_not_owned_in_pack")),
            ["harvest_crop"] = None(Unproven("crop_produce")),
            ["place_wood_fence"] = Effects(Consumes("wood_fence", "wood_fence_not_owned_in_slot")),
            ["place_crab_pot"] = Effects(Consumes("crab_pot", "crab_pot_not_owned_in_slot")),
            ["bait_crab_pot"] = Effects(Consumes("bait", "bait_not_owned_in_slot")),
            ["place_owned_object"] = Effects(Consumes("pack_item", "place_owned_object_not_owned_in_slot")),
            // The bomb leaves the pack: `placementAction` is what consumes it (`Utility.tryToPlaceItem`'s own decrement,
            // Utility.cs:6955), and the refusal that names a missing one is the action's own `bomb_not_held`.
            ["use_bomb"] = Effects(Consumes("pack_item", "bomb_not_held")),
            ["clear_twig"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["remove_placed_item"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["move_placed_furniture"] = Effects(Produces("carried_furniture", "postcondition")),
            ["break_container"] = None(Unproven("container_loot")),
            ["rotate_furniture"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["remove_fence"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["put_item_in_fish_tank"] = Effects(Consumes("pack_item", "fish_tank_item_not_owned_in_slot")),
            ["place_item_on_pedestal"] = Effects(Consumes("pack_item", "pedestal_item_not_owned_in_slot")),
            ["chop_tree"] = None(Unproven("wood")),
            ["break_rock"] = None(Unproven("stone")),
            ["clear_hoedirt"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["dig_artifact_spot"] = None(Unproven("artifact")),
            ["refill_watering_can"] = None(Unproven("watering_can_water")),
            ["inspect_world_map"] = None(FarmhandActionEffects.ObservationOnly),
            ["find_destination"] = None(FarmhandActionEffects.ObservationOnly),
            ["observe_scene"] = None(FarmhandActionEffects.ObservationOnly),
            ["navigate_to_destination"] = Effects(MovesActor("actor_position", "LocalMoveSpec")),
            ["break_resource_clump"] = None(Unproven("resource_clump_drop")),
            ["fish_here"] = None(Unproven("fish")),
            ["npc_relationship"] = None(FarmhandActionEffects.ObservationOnly),
            ["pet_animal"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["water_pet_bowl"] = Effects(Consumes("watering_can_water", "watering_can_empty")),
            ["water_slime_hutch_trough"] = Effects(Consumes("watering_can_water", "watering_can_empty")),
            ["interact_npc_with_item"] = Effects(Consumes("pack_item", "item_not_owned_in_pack")),
            ["talk_to_npc"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["express_emote"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["face_direction"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["sit_seat"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["stand_up"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["hold_up_item"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["accompany_player"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["chest_store"] = Effects(Consumes("pack_item", "item_not_owned")),
            ["chest_retrieve"] = None(Unproven("pack_item")),
            ["harvest_tree_moss"] = None(Unproven("moss")),
            ["plant_sapling"] = Effects(Consumes("sapling", "sapling_not_owned_in_pack")),
            ["cut_weeds"] = None(Unproven("weed_fiber")),
            ["cut_grass"] = None(Unproven("grass_fiber")),
            ["clear_cask"] = None(Unproven("cask_product")),
            ["dress_mannequin"] = Effects(Consumes("clothing", "clothing_not_held_in_requested_slot")),
            ["set_sign_display"] = Effects(Consumes("pack_item", "item_not_held_in_requested_slot")),
            ["deposit_silo_hay"] = Effects(Consumes("hay", "hay_not_held_in_requested_slot")),
            ["toggle_tool_light"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["withdraw_silo_hay"] = Effects(Produces("hay", "postcondition")),
            ["use_obelisk"] = Effects(MovesActor("actor_location", "PerformObeliskWarp")),
            ["toggle_animal_door"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["use_warp_item"] = Effects(Consumes("pack_item", "item_not_owned_in_slot"), MovesActor("actor_location", "performUseAction")),
            ["pan_ore"] = None(Unproven("ore")),
            ["claim_mail_attachment"] = None(Unproven("mail_attachment")),
            ["load_building_chest"] = Effects(Consumes("pack_item", "item_not_owned_in_slot")),
            ["collect_building_chest_output"] = None(Unproven("building_chest_output")),
            ["sweep_scythe"] = None(Unproven("swept_ground_item")),
            ["harvest_bush"] = None(Unproven("bush_produce")),
            ["harvest_fruit_tree"] = None(Unproven("fruit")),
            ["shake_tree"] = None(Unproven("tree_seed")),
            ["take_pedestal_item"] = None(Unproven("pedestal_item")),
            ["toggle_fence_gate"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["craft_item"] = Effects(Consumes("craft_ingredients", "craft_ingredients_missing")),
            ["cook_recipe"] = Effects(Consumes("recipe_ingredients", "recipe_ingredients_unavailable")),
            ["collect_crab_pot_output"] = None(Unproven("crab_pot_catch")),
            ["shop_purchase"] = Effects(Produces("purchased_item", "postcondition")),
            ["ship_item"] = Effects(Consumes("pack_item", "item_not_owned_in_slot")),
            ["equip_wearable"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["unequip_wearable"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["dismount_transport"] = None(FarmhandActionEffects.ActorBodyOnly),
            ["dismiss_modal"] = None(FarmhandActionEffects.GameOwnedLedger),
            ["answer_dialogue"] = None(FarmhandActionEffects.GameOwnedLedger),
            ["respond_level_up"] = None(FarmhandActionEffects.GameOwnedLedger),
            ["sleep"] = Effects(RequiresPlace("home_indoors", "SleepAndAdvanceDayLifecycle.HomeOf")),
            ["send_multiplayer_chat"] = None(FarmhandActionEffects.GameOwnedLedger),
            // A GIFT IS NOT CONSUMED BY OFFERING IT: the recipient's answer moves the item (`FarmerTeam.cs:1417-1420` sets
            // `proposal.gift.Value = null` only on Yes), so until an `accepted` terminal exists the stack is still hers.
            ["offer_gift_to_player"] = None(Unproven("gift_proposal")),
            ["color_placed_object"] = None(FarmhandActionEffects.AddressedRowOnly),
            ["clear_fish_pond"] = None(Unproven("pond_fish")),
            ["build_farm_building"] = Effects(Consumes("build_materials", "build_farm_building_insufficient_materials")),
            ["accept_daily_quest"] = None(FarmhandActionEffects.GameOwnedLedger),
            ["accept_special_order"] = None(FarmhandActionEffects.GameOwnedLedger),
            ["claim_museum_reward"] = Effects(Produces("museum_rewards", "postcondition")),
            ["name_entity"] = None(FarmhandActionEffects.GameOwnedLedger),
            ["redeem_prize_ticket"] = Effects(Consumes("prize_ticket", "prize_ticket_unavailable")),
            ["tailor_clothing"] = None(Unproven("clothing")),
            ["dye_clothing_with_item"] = None(Unproven("clothing")),
            ["open_geode"] = Effects(Consumes("geode", "geode_not_owned")),
        };
}
