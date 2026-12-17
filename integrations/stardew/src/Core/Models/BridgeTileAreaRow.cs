using System.Text.Json.Serialization;

namespace GameBuddy.Stardew.Core.Models;

/// <summary>
/// One tile of a rectangle, with the facts a planner decides from and nothing else.
///
/// <para>
/// <see cref="Tillable"/> is the Hoe's own admission (<c>ExecutionManager.IsTillableTile</c>, the predicate the soil
/// discovery calls); <see cref="Occupant"/> is the engine's stored thing for the tile, named by its own type
/// (<c>none</c> when the tile is free, <c>unspecified</c> when the name does not survive); <see cref="Passable"/> is the
/// pathfinder's own answer (<c>StardewBodyController.IsWalkableTile</c>, the wrapper over
/// <c>PathFindController.cs:222</c>). There is no <c>fixture</c> field: a fixture plants real engine entities, so the
/// occupant and soil facts already carry it and a flag beside them would be a second spelling of one fact.
/// </para>
/// <para>
/// TWO OCCUPANT FIELDS, TWO VOCABULARIES, said out loud because a reader must never have to guess which one a filter
/// speaks: <see cref="Occupant"/> answers "what engine thing is stored here" in runtime type names, and
/// <see cref="OccupantKind"/> answers "what is standing here" in the words a `for_each` `where: [{ occupant: ... }]`
/// filter and an action's `Clears` declaration are written in (<see cref="TileOccupancy.Of"/>, the one producer both
/// this row and the pass read). A weed is `object` in the first and `weed` in the second; a crop tile is `none` in the
/// first and `crop` in the second.
/// </para>
/// <para>
/// AND THE OBJECT BEHIND THE WORD: <see cref="OccupantKind"/> saying `tree` is a category, so a tree's own state travels
/// beside it - species, growth stage, moss, stump and tap. Measured 2026-11-30: a promise about 「那棵长了青苔的树」 could
/// not be resolved by any channel, because the two tree families publish only choppable trees near the actor (and pinned
/// moss, stump and tap to constants) while this rectangle answer said only that a tree stood there. A player pointed at
/// something visible and the world answered with a category. The five fields are the engine properties the tree families
/// read (<c>Tree.treeType</c>, <c>.growthStage</c>, <c>.hasMoss</c>, <c>.stump</c>, <c>.tapped</c>), published for ANY
/// tile, and null where no tree stands - absent, not false, so "no tree here" never reads as "a tree without moss".
/// </para>
/// </summary>
public sealed record BridgeTileAreaRow(
    int X,
    int Y,
    bool Tillable,
    string Occupant,
    string OccupantKind,
    bool Hoed,
    bool Watered,
    bool Crop,
    bool Passable,
    string Surface,
    // WRITTEN OUT AS NULL, NEVER OMITTED (`JsonIgnoreCondition.Never`): the Host validates this row by its EXACT key set,
    // so a treeless tile whose five keys the wire's default `WhenWritingNull` dropped would fail validation and close the
    // transport on the commonest row a rectangle read returns.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? TreeSpecies,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] int? TreeGrowthStage,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] bool? TreeMoss,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] bool? TreeStump,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] bool? TreeTapped,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Detail,
    // BASELINE SILENCE: null when some applicable action can be executed from the pack, or when the occupant declares no
    // tool at all. Present only when every applicable tool action is blocked by the pack (missing, tier, or at Clint's).
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] BridgeTileToolBlock? ToolBlock = null
);

/// <summary>
/// One tile's structured tool block: the tool word, its required upgrade tier, and why the pack cannot answer it.
/// <para>
/// Language-neutral on purpose: the Mod publishes facts, the Host renders them with its one tool vocabulary.
/// <c>State</c> is one of <c>not_owned</c>, <c>upgrade_insufficient</c>, <c>being_upgraded</c>; <c>DaysLeft</c> is present
/// only for <c>being_upgraded</c> (0 when the tool is ready at Clint's).
/// </para>
/// </summary>
public sealed record BridgeTileToolBlock(
    string ToolWord,
    int RequiredUpgrade,
    string State,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] int? DaysLeft
);
