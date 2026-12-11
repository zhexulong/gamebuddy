using System.Globalization;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Objects;
using GameBuddy.Stardew.Core.Policy;

namespace GameBuddy.Stardew;

/// <summary>
/// The closed set of layers a refusal can blame, declared once and in the ORDER the probe asks them.
///
/// <para>
/// `blocked_by` answered only the world question before this existed: it named a map tile, a building footprint or a
/// terrain feature, and everything else a refusal could know about arrived as a bare reason code. A model reading
/// `no_native_path` with `blocked_by=none` cannot tell "you lack the axe" from "an NPC is standing there" from "that
/// machine is full", so it re-aims instead of adapting. Naming the LAYER is the smallest thing that makes a refusal
/// actionable.
/// </para>
/// <para>
/// The members are ordered, and <see cref="RefusalProbe"/> stops at the first one that refuses: an ordered answer is a
/// CAUSE, while a list of everything that happens to be true is a puzzle. The terrain members keep the granularity the
/// engine itself reports (it asks the Back tile, then the Buildings tile, then the location's own collision test), so a
/// map that blocks in its own override stays distinguishable from a wall that is a wall.
/// </para>
/// </summary>
internal enum RefusalLayerKind
{
    /// <summary>No layer refused. Never a stand-in for "the probe did not run".</summary>
    None = 0,

    /// <summary>The tool the action's own registration claims, resolved against the pack.</summary>
    Tool = 1,

    /// <summary>
    /// The inventory item the LIVE game reports at the slot a request named.
    ///
    /// <para>
    /// No static producer answers this any more: the offline comparison between a pinned declaration and a pack
    /// (<c>DeclaredItem</c>) answered a refusal the conversation owns and duplicated what the executing handler decides, so it
    /// is deleted. The producers that remain are the live ones - a geode slot that is empty or holds something else, a rod
    /// that needs bait, a slot whose stack was already spent - and every one of them reads the real pack on the game thread.
    /// </para>
    /// </summary>
    Item = 2,

    /// <summary>A character or farm animal standing on the target tile.</summary>
    Character = 3,

    /// <summary>An object or furniture piece on the target tile.</summary>
    ObjectOnTile = 4,

    /// <summary>The actor is outside the spatial relation the action's registration declares.</summary>
    Range = 5,

    /// <summary>The map's Back tile property refuses the tile.</summary>
    BackTile = 6,

    /// <summary>The map's Buildings tile refuses the tile.</summary>
    MapBoundary = 7,

    /// <summary>The location's own collision override refuses the tile.</summary>
    LocationConstraint = 8,

    /// <summary>A terrain feature occupies the tile.</summary>
    Terrain = 9,

    /// <summary>A resource clump occupies the tile.</summary>
    Clump = 10,

    /// <summary>A large terrain feature's bounding box covers the tile.</summary>
    Large = 11,

    /// <summary>A building footprint covers the tile.</summary>
    Building = 12,

    /// <summary>
    /// The actor's own stamina cannot pay for the swings the action needs.
    ///
    /// <para>
    /// Not a world layer, and it earned its place the hard way: the engine does not refuse a swing for lack of stamina,
    /// it lets it run negative and then faints the actor (<c>Game1.cs:6452</c>), which halves next day's stamina. A
    /// handler that prices the action and refuses early is naming a fact no other layer can carry, and leaving it bare
    /// made it indistinguishable from "nothing is in the way".
    /// </para>
    /// </summary>
    Stamina = 13,
}

/// <summary>
/// The wire word of each layer, and the whole set as data.
///
/// <para>
/// The switch names every <see cref="RefusalLayerKind"/> and has no catch-all, so the compiler refuses the build when a
/// layer is added without a word here - a layer the Mod cannot render is a programming error at build time rather than a
/// token nobody declared. <see cref="All"/> is derived from the enum, not
/// written out again: the gate reads it to check that every token the probe can emit belongs to the declared set.
/// </para>
/// </summary>
internal static class RefusalLayerWire
{
    internal static string ToWireValue(this RefusalLayerKind layer) => layer switch
    {
        RefusalLayerKind.None => "none",
        RefusalLayerKind.Tool => "tool",
        RefusalLayerKind.Item => "item",
        RefusalLayerKind.Character => "character",
        RefusalLayerKind.ObjectOnTile => "object",
        RefusalLayerKind.Range => "range",
        RefusalLayerKind.BackTile => "back_tile",
        RefusalLayerKind.MapBoundary => "map_boundary",
        RefusalLayerKind.LocationConstraint => "location_constraint",
        RefusalLayerKind.Terrain => "terrain",
        RefusalLayerKind.Clump => "clump",
        RefusalLayerKind.Large => "large",
        RefusalLayerKind.Building => "building",
        RefusalLayerKind.Stamina => "stamina",
    };

    /// <summary>Every word <see cref="RefusalLayerKind"/> can put on the wire, in declaration order.</summary>
    internal static IReadOnlyList<string> All { get; } = Array.AsReadOnly(
        Enum.GetValues<RefusalLayerKind>().Select(static layer => layer.ToWireValue()).ToArray());
}

/// <summary>
/// One layer answer: the layer that refused, and the bounded detail that makes it specific.
///
/// <para>
/// The detail is what turns "blocked" into "blocked by this": the tool category, the item id, the occupant's name or
/// id, the declared relation and its distance. It is deliberately a single token with no spaces, so the whole field
/// stays machine-readable (`blocked_by=object:(O)390@12,3`) and a model can branch on the part before the first colon.
/// </para>
/// </summary>
internal readonly record struct RefusalLayerToken(RefusalLayerKind Layer, string? Detail = null)
{
    /// <summary>The absence of a refusal. Named rather than constructed at each call site.</summary>
    internal static RefusalLayerToken None => new(RefusalLayerKind.None);

    internal bool Refused => this.Layer != RefusalLayerKind.None;

    internal string Format() =>
        this.Detail is null ? this.Layer.ToWireValue() : $"{this.Layer.ToWireValue()}:{this.Detail}";
}

/// <summary>
/// The one probe that answers "which named precondition refuses this target, for this action".
///
/// <para>
/// It exists because the model can only adapt from a failure that says what the WORLD is missing, in world terms.
/// `ref/external/voyager` raises <c>No furnace nearby</c> and <c>No item named ${name}</c> and its agent changes its
/// plan on the first refusal; a bare <c>no_native_path</c> gets re-aimed at a neighbouring tile instead.
/// </para>
/// <para>
/// Every declared layer reads its requirement from the ACTION'S OWN ROW - the `tool:&lt;category&gt;` claim, the declared
/// approach - and never from a table here. A second hand-written copy of
/// what each action needs is the defect this project keeps paying for: the two copies agree on the day they are
/// written and disagree the first time either moves. And the row's PINNED ITEM is read by nobody here: whether the bag
/// carries it is a comparison the conversation owns, and the handler that takes the item out of the pack decides it from
/// the real thing (`tool_not_owned:&lt;category&gt;`, `*_not_owned_in_requested_slot`).
/// </para>
/// <para>
/// Order matters and is the whole design: the first layer that actually refuses is reported, so a tile that is both
/// walled and occupied names the occupant the caller could move away from rather than the wall it cannot. The world
/// layers keep the engine's own granularity so they stay separable from the declared ones.
/// </para>
/// </summary>
internal static class RefusalProbe
{
    /// <summary>
    /// The first layer that refuses <paramref name="tile"/> for <paramref name="action"/>, or
    /// <see cref="RefusalLayerToken.None"/> when none does.
    ///
    /// <paramref name="action"/> is null for a walk: a move declares no tool, no item and no approach, so the world
    /// layers are the only ones that can honestly answer - and passing a row a walk does not have would make
    /// `blocked_by` blame the caller's inventory for a route the planner refused.
    /// </summary>
    internal static RefusalLayerToken Describe(
        FarmhandActionRegistration? action,
        GameLocation? location,
        Vector2 tile,
        Farmer? player)
    {
        RefusalLayerToken declared = DescribeDeclaredTool(action, player?.Items);
        return declared.Refused
            ? declared
            : DescribeWorld(action, location, tile, player?.Tile, player);
    }

    /// <summary>
    /// The tool claim the ACTION'S OWN ROW declares, resolved against the pack it carries, with no world at all.
    ///
    /// <para>
    /// Split out because it needs no `GameLocation` and no `Farmer`: the same question a live refusal asks can be
    /// asked of a synthetic pack, which is what lets the gate drive every declared requirement from
    /// <see cref="FarmhandActionCatalog.Registrations"/> instead of a list of actions somebody remembered.
    /// </para>
    /// <para>
    /// THE ITEM COMPARISON THAT LIVED HERE IS GONE, and it is not moved. `DeclaredItem` asked whether the pack carried the
    /// id an action's acceptance pinned - a comparison between a DECLARATION and an INVENTORY, decided offline, with no
    /// game entity in the signature - and it answered a refusal the conversation owns (ADR-0014). It was also a second
    /// authority for a fact the executing handler already decides from the real pack on the game thread:
    /// `tool_not_owned:&lt;category&gt;`, `*_not_owned_in_requested_slot`, and `slot:empty` are the words a bag that lacks the
    /// item really produces, and they carry the live slot. A static copy that agrees with them today is a disagreement
    /// scheduled for later, so the copy is deleted rather than re-worded. <see cref="RefusalLayerKind.Item"/> stays: the
    /// LIVE producers still name it, with facts this probe cannot see.
    /// </para>
    /// </summary>
    internal static RefusalLayerToken DescribeDeclaredTool(FarmhandActionRegistration? action, IList<Item?>? pack) =>
        DeclaredTool(action, pack);

    /// <summary>
    /// The layers that need the world: an occupant standing or lying on the tile, the declared spatial relation, then
    /// the map itself.
    ///
    /// <paramref name="player"/> is the walking body, and the map stage needs it: a location that blocks in its own
    /// `isCollidingPosition` override (Mountain's `landslide`) has no entity and no tile property to find, so the only
    /// way to observe it is the rectangle test a walking character performs.
    /// </summary>
    internal static RefusalLayerToken DescribeWorld(
        FarmhandActionRegistration? action,
        GameLocation? location,
        Vector2 tile,
        Vector2? actorTile,
        Farmer? player = null)
    {
        if (location is not null)
        {
            RefusalLayerToken character = CharacterOn(location, tile);
            if (character.Refused)
                return character;
            RefusalLayerToken occupying = ObjectOn(location, tile);
            if (occupying.Refused)
                return occupying;
        }
        // The declared relation needs no location: it is arithmetic between the two tiles, and an action that declares
        // `adjacent` is out of range whether or not the caller could hand the probe a world.
        RefusalLayerToken range = OutsideDeclaredRange(action, tile, actorTile);
        if (range.Refused)
            return range;
        return location is null
            ? RefusalLayerToken.None
            : StardewBodyController.DescribeTerrainLayer(location, tile, player);
    }

    /// <summary>
    /// The tool the action's registration claims, resolved against the pack by the ONE resolver the handlers use, so a
    /// refusal cannot disagree with the selection that would have run.
    /// </summary>
    private static RefusalLayerToken DeclaredTool(FarmhandActionRegistration? action, IList<Item?>? pack)
    {
        if (action is null || pack is null)
            return RefusalLayerToken.None;
        // Only a row that DECLARES a `tool:` claim can be refused for one. Asking the resolver anyway would turn its
        // `tool_requirement_undeclared` answer - a registration defect inside the Mod - into a `blocked_by=tool:` the
        // caller is told to fix by finding a tool it was never asked for.
        if (ExecutionManager.DeclaredToolClaim(action.ActionId) is null)
            return RefusalLayerToken.None;
        DeclaredToolResolution resolution = ExecutionManager.ResolveDeclaredTool(pack, action.ActionId);
        return resolution.RefusalDetail is { } detail
            ? new RefusalLayerToken(RefusalLayerKind.Tool, detail)
            : RefusalLayerToken.None;
    }

    /// <summary>
    /// A villager, pet or farm animal standing on the tile.
    ///
    /// <para>
    /// The engine treats it as collision and says nothing, so a refusal about a tile an NPC happens to occupy used to
    /// read `blocked_by=none` - the one answer that reads as "nothing is in the way" about something that is, and that
    /// walks away on its own.
    /// </para>
    /// <para>
    /// Internal rather than private because the WALK asks it too: a person on the tile the caller named is not a wall,
    /// and the walk has to stand beside them instead of reporting a route that does not exist.
    /// </para>
    /// </summary>
    internal static RefusalLayerToken CharacterOn(GameLocation location, Vector2 tile)
    {
        foreach (NPC character in location.characters)
        {
            if (character is not null && character.Tile == tile)
                return Named(RefusalLayerKind.Character, character.Name, character.GetType().Name, tile);
        }
        foreach (FarmAnimal animal in location.animals.Values)
        {
            if (animal is not null && animal.Tile == tile)
                return Named(RefusalLayerKind.Character, animal.Name, animal.GetType().Name, tile);
        }
        return RefusalLayerToken.None;
    }

    /// <summary>
    /// An object or a furniture piece on the tile: both block a body, and furniture lives in its own collection
    /// (`GameLocation.furniture`) rather than in `objects`, so asking only `objects` answered `none` about a sofa.
    /// </summary>
    internal static RefusalLayerToken ObjectOn(GameLocation location, Vector2 tile)
    {
        if (location.objects.TryGetValue(tile, out StardewValley.Object? item) && item is not null)
            return new RefusalLayerToken(RefusalLayerKind.ObjectOnTile, $"{item.QualifiedItemId}@{FormatPoint(tile)}");
        Furniture? piece = location.furniture.FirstOrDefault(
            candidate => candidate is not null && candidate.TileLocation == tile);
        if (piece is not null)
            return new RefusalLayerToken(RefusalLayerKind.ObjectOnTile, $"{piece.QualifiedItemId}@{FormatPoint(tile)}");
        return RefusalLayerToken.None;
    }

    /// <summary>
    /// The actor is outside the spatial relation the action's row declares.
    ///
    /// <para>
    /// Both halves come from the declaration: the relation word and the distance the row allows. An action that declares
    /// `self_walked` states no distance - its handler walks the actor in itself - so this layer stays silent rather than
    /// refusing work the action does.
    /// </para>
    /// </summary>
    private static RefusalLayerToken OutsideDeclaredRange(FarmhandActionRegistration? action, Vector2 tile, Vector2? actorTile)
    {
        if (action?.Descriptor?.Approach is not { WithinTiles: int within } approach || actorTile is not Vector2 actor)
            return RefusalLayerToken.None;
        int distance = Math.Max(
            Math.Abs((int)actor.X - (int)tile.X),
            Math.Abs((int)actor.Y - (int)tile.Y));
        return distance > within
            ? new RefusalLayerToken(
                RefusalLayerKind.Range,
                $"{approach.Relation}:{distance.ToString(CultureInfo.InvariantCulture)}")
            : RefusalLayerToken.None;
    }

    /// <summary>One named occupant as a token: the name the player sees, or the type when it has none.</summary>
    private static RefusalLayerToken Named(RefusalLayerKind layer, string? name, string fallback, Vector2 tile) =>
        new(layer, $"{WithoutSpaces(string.IsNullOrWhiteSpace(name) ? fallback : name)}@{FormatPoint(tile)}");

    /// <summary>
    /// The occupant's own name, as a reason code may spell it.
    ///
    /// A `reasonCode` is judged TWICE: the Mod's journal accepts `[A-Za-z0-9_:-]`
    /// (`FarmhandExecutionJournal.IsValidReasonCode`) and the Host's own validator accepts `[a-z0-9_:-]`
    /// (`host/src/protocol.ts`, `isReasonCode`), so the stricter of the two is the rule here. A villager's name is
    /// free text (`Mr. Qi`), so it reaches a code only through this one mapping: pasted in raw it would make the
    /// receipt fail validation instead of reporting.
    /// </summary>
    internal static string ReasonCodeToken(RefusalLayerToken token) =>
        ReasonCodeToken(token.Detail is { } detail ? detail.Split('@')[0] : string.Empty);

    /// <summary>The same mapping for a bare name, so a token built elsewhere cannot take a second route to the wire.</summary>
    ///
    /// A CHARACTER THAT IS NOT ASCII IS SPELLED, NOT ERASED. MEASURED in run `cd7bf427`: the pet standing in the walk was
    /// `达德利`, and every stall it caused read `path_blocked_by_character:___` - three underscores, which name no one. The
    /// wire's rule is ASCII (`[a-z0-9_:-]`), so the name cannot be pasted in; erasing it is not the remaining option, because
    /// the one question this code exists to answer is WHO is in the way (wait for them, or work from the other side). A
    /// non-ASCII character is therefore written as `u` plus four lowercase hex digits - `达德利` becomes
    /// `u8fbeu5fb7u5229` - which stays inside the allowed set, distinguishes two different names, and can be decoded by
    /// anyone reading the receipt. ASCII names keep the mapping they had, so every code already asserted stays byte-identical.
    /// </summary>
    internal static string ReasonCodeToken(string name)
    {
        if (name.Length == 0)
            return "character";
        var mapped = new System.Text.StringBuilder(name.Length);
        foreach (char character in name)
        {
            if (character > 0x7f)
            {
                mapped.Append('u').Append(((int)character).ToString("x4", System.Globalization.CultureInfo.InvariantCulture));
                continue;
            }
            char lowered = char.ToLowerInvariant(character);
            bool allowed = (lowered >= 'a' && lowered <= 'z') || (lowered >= '0' && lowered <= '9')
                || lowered is '_' or '-' or ':';
            mapped.Append(allowed ? lowered : '_');
        }
        return mapped.ToString();
    }

    /// <summary>A token carries no spaces: the field is split on `;` and `:`, and a name must not break that.</summary>
    internal static string WithoutSpaces(string value) => value.Replace(' ', '_');

    internal static string FormatPoint(Vector2 tile) =>
        $"{(int)tile.X},{(int)tile.Y}";
}
