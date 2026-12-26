using System.Globalization;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.GameData.BigCraftables;
using StardewValley.GameData.Buildings;
using StardewValley.GameData.Crops;
using StardewValley.GameData.FarmAnimals;
using StardewValley.GameData.Machines;
using StardewValley.GameData.Objects;
using StardewValley.GameData.Shops;
using StardewValley.GameData.Tools;
using StardewValley.ItemTypeDefinitions;
using StardewValley.TokenizableStrings;

namespace GameBuddy.Stardew;

/// <summary>
/// The game's own content tables, answered to the Agent.
///
/// <para>
/// "How do I get an animal?", "what does Marnie charge for a chicken?", "how many days until this hen lays?" are
/// questions about `Data/FarmAnimals`, `Data/Shops` and `Data/Machines`, and before this class there was no channel to
/// any of them: the companion could see a coop standing on the farm and could not say what it produces. The tables were
/// already in the engine's cache, filed in the observation baseline as "never read", which was the debt this pays.
/// </para>
/// <para>
/// Every row is read through the engine's own loader (`DataLoader`), never from a file this Mod ships and never from a
/// constant copied into this source, so a content pack that edits `Data/FarmAnimals` changes the answer. Each table
/// declares the engine cache property it is the parsed form of (<c>Game1.farmAnimalData</c>) so
/// `tools/audit-stardew-discovery-channels.mjs` can prove that every `Game1.*Data` this Mod touches is either askable
/// or carries a stated reason.
/// </para>
/// <para>
/// A row is PROJECTED, never dumped: the fields kept are the ones an action decides from (what a building costs, how
/// long it takes, what an animal produces and when, what a shop sells and for how much), and the ones dropped are the
/// presentation half - textures, sprite indexes, sounds, hitboxes, shadow frames - which no action reads and which
/// would turn one answer into an observation. `not_projectable` is a first-class answer for a table whose rows are too
/// large to answer with at all.
/// </para>
/// <para>
/// THE ONE PRESENTATION FIELD THAT IS KEPT IS THE ITEM'S OWN PURPOSE TEXT. `ObjectRow`, `BigCraftableRow` and `ToolRow`
/// publish `description`, which is the item's own tooltip text parsed by the engine (`PublishedDescription`), because
/// "what is a cherry bomb for" is the question a companion asked to explain an item cannot answer from price and
/// category - and the alternative, a sentence written here, would be a second spelling of a fact the game states.
/// </para>
/// </summary>
internal static class ContentDataQuery
{
    /// <summary>One queryable table: its engine asset, the cache property it is parsed into, and how it answers.</summary>
    private sealed record Table(
        string Asset,
        string EngineCache,
        Func<IReadOnlyList<string>> Ids,
        Func<string, BridgeDataQueryRow?> Row,
        string? NotProjectable = null);

    /// <summary>Shop entries per row. A shop that sells forty things answers with twelve and the count it did not show.</summary>
    private const int MaximumShopItems = 12;

    /// <summary>Distinct machine outputs and triggers per row, bounded for the same reason.</summary>
    private const int MaximumMachineFacts = 8;

    /// <summary>Building materials per row.</summary>
    private const int MaximumBuildingMaterials = 6;

    private static readonly Dictionary<string, Table> Tables = new(StringComparer.Ordinal)
    {
        ["FarmAnimals"] = Of<FarmAnimalData>(
            "Data/FarmAnimals",
            "Game1.farmAnimalData",
            () => DataLoader.FarmAnimals(Game1.content),
            FarmAnimalRow),
        ["Buildings"] = Of<BuildingData>(
            "Data/Buildings",
            "Game1.buildingData",
            () => DataLoader.Buildings(Game1.content),
            BuildingRow),
        ["Crops"] = Of<CropData>(
            "Data/Crops",
            "Game1.cropData",
            () => DataLoader.Crops(Game1.content),
            CropRow),
        ["Objects"] = Of<ObjectData>(
            "Data/Objects",
            "Game1.objectData",
            () => DataLoader.Objects(Game1.content),
            ObjectRow),
        ["BigCraftables"] = Of<BigCraftableData>(
            "Data/BigCraftables",
            "Game1.bigCraftableData",
            () => DataLoader.BigCraftables(Game1.content),
            BigCraftableRow),
        ["Tools"] = Of<ToolData>(
            "Data/Tools",
            "Game1.toolData",
            () => DataLoader.Tools(Game1.content),
            ToolRow),
        // Machines and Shops are the two tables an action reads that the engine keeps no `Game1.*Data` cache for: the
        // mod-facing loader is the only way in, and it is the same one `Object` and `ShopBuilder` call.
        ["Machines"] = Of<MachineData>(
            "Data/Machines",
            "DataLoader.Machines",
            () => DataLoader.Machines(Game1.content),
            MachineRow),
        ["Shops"] = Of<ShopData>(
            "Data/Shops",
            "DataLoader.Shops",
            () => DataLoader.Shops(Game1.content),
            ShopRow),
        // WHAT A RECIPE COSTS. `craftingRecipeTargets`/`cookingRecipeTargets` publish which recipes are learned and whether
        // the backpack can make one right now; the ingredients and their amounts are in the data and reached the Agent
        // nowhere, so a companion holding an unmakeable recipe could not say what she was short of or what to buy. Keyed
        // by the recipe's OWN key ("Wood Fence"), and the wire identity a recipe row carries ("Wood_Fence") is resolved
        // back to it, because that is the name she has in hand.
        ["CraftingRecipes"] = Recipes("Data/CraftingRecipes", "DataLoader.CraftingRecipes", isCooking: false),
        // The product has a cooking action (`cook_recipe`, FarmhandActionDefinitions, cookingactions.cs), and its target
        // family has the same gap, so the same answer is exposed over `Data/CookingRecipes` rather than only over crafting.
        ["CookingRecipes"] = Recipes("Data/CookingRecipes", "DataLoader.CookingRecipes", isCooking: true),
        // A location row is tens of kilobytes of spawn tables, fish lists and art. Answering with it would be an
        // observation, so this table refuses by name instead of dumping a fragment that looks like an answer.
        ["Locations"] = new Table(
            "Data/Locations",
            "Game1.locationData",
            static () => Array.Empty<string>(),
            static _ => null,
            "each row is a LocationData whose spawn, fish and forage tables are tens of kilobytes; the locations " +
            "themselves are already published as world rows, and no action chooses a target from this table"),
        // The one question about `Data/Locations` that IS answerable: which species MAY be caught in one location at this
        // moment. It is a different table from `Locations` on purpose - that one refuses because a whole row is an
        // observation, while this one projects two tables into the rows an action decides on (`fish_here` is the action,
        // and its admission guard reads the same answer through `FishingCatchableQuery.Answer`).
        ["LocationFish"] = new Table(
            "LocationFish",
            "Game1.locationData",
            LocationFishIds,
            LocationFishRow),
    };

    private static Table Of<T>(
        string asset,
        string engineCache,
        Func<Dictionary<string, T>> load,
        Func<string, T, BridgeDataQueryRow> project)
    {
        return new Table(
            asset,
            engineCache,
            () => load().Keys.OrderBy(static key => key, StringComparer.Ordinal).ToArray(),
            key => load().TryGetValue(key, out T? value) && value is not null ? project(key, value) : null);
    }

    /// <summary>
    /// The one answer: the row ids, one projected row, an absent row, an unknown table, or a table that refuses.
    ///
    /// <para>
    /// `Population` is counted for every table that was found, including the one a missing key was asked of, so
    /// "there is no such row" arrives with the size of the table it is missing from.
    /// </para>
    /// </summary>
    internal static BridgeDataQueryResult Answer(string table, string? key)
    {
        if (!Tables.TryGetValue(table, out Table? definition))
            return new BridgeDataQueryResult(
                "unknown_table",
                table,
                -1,
                null,
                null,
                $"the engine has no content table named `{table}`");
        if (definition.NotProjectable is not null)
            return new BridgeDataQueryResult("not_projectable", table, -1, null, null, definition.NotProjectable);
        IReadOnlyList<string> ids = definition.Ids();
        if (string.IsNullOrWhiteSpace(key))
            return new BridgeDataQueryResult("index", table, ids.Count, ids, null, null);
        BridgeDataQueryRow? row = definition.Row(key);
        return row is null
            ? new BridgeDataQueryResult(
                "absent_row",
                table,
                ids.Count,
                null,
                null,
                $"`{table}` has {ids.Count.ToString(CultureInfo.InvariantCulture)} row(s) and none is `{key}`")
            : new BridgeDataQueryResult("row", table, ids.Count, null, row, null);
    }

    /// <summary>Whether this Mod exposes the named table at all, for the discovery audit's own cross-check.</summary>
    internal static bool Exposes(string table) => Tables.ContainsKey(table);

    /// <summary>
    /// The fields an action decides from, in the order the answer prints them.
    ///
    /// A null value is kept rather than dropped: "the data declares no harvest tool" and "this answer did not carry the
    /// field" are different facts, and only one of them is true.
    /// </summary>
    private static Dictionary<string, object?> Fields(params (string Name, object? Value)[] fields)
    {
        Dictionary<string, object?> map = new(StringComparer.Ordinal);
        foreach ((string name, object? value) in fields) map[name] = value;
        return map;
    }

    /// <summary>
    /// The same map, plus the item's own purpose text where the data declares one - and NOTHING where it does not.
    ///
    /// <para>
    /// WHY THIS IS NOT ONE OF THE FIELDS ABOVE. Every other entry keeps a null, because "the data declares no harvest
    /// tool" is an answer. A description is different: absent means the row carries no purpose text at all, and an
    /// empty string printed beside `displayName` would be a field the answer claims to have measured.
    /// </para>
    /// </summary>
    private static Dictionary<string, object?> FieldsWithDescription(
        string? description,
        params (string Name, object? Value)[] fields)
    {
        Dictionary<string, object?> map = Fields(fields);
        if (description is not null) map["description"] = description;
        return map;
    }

    /// <summary>
    /// The wire's bound on one `dataQueryRow.fields` string value (<c>protocol/bridge-v1.schema.json</c>,
    /// <c>$defs.dataQueryRow</c>): 256 characters, and a seventeenth field array entry refuses the whole row.
    /// </summary>
    private const int MaximumDescriptionLength = 240;

    /// <summary>
    /// An item's purpose text, from the engine's own parsed copy of it - or null where the data declares none.
    ///
    /// <para>
    /// ONE AUTHORITY, AND IT IS THE ITEM'S. `ObjectData.Description`, `BigCraftableData.Description` and
    /// `ToolData.Description` are what the item's own tooltip shows, and `TokenParser.ParseText` is the engine's parser
    /// for that text (<c>ObjectDataDefinition.cs</c> builds every <c>ParsedItemData.Description</c> through it, also
    /// `BigCraftableDataDefinition.cs:44` and `ToolDataDefinition.cs:43</c>; this Mod already parses data text the same
    /// way in <c>farmhandexecutioncontroller.minecartactions.cs:107</c>). So a content pack that rewrites a description
    /// changes this answer, and no sentence written into this Mod can drift from it: a hand-written effect string or a
    /// copied recipe dictionary would be a second spelling of a fact the game already states.
    /// </para>
    /// <para>
    /// TRIMMED AND BOUNDED, NEVER REWRITTEN. A description longer than <see cref="MaximumDescriptionLength" /> is cut
    /// with a visible ellipsis rather than refused, because the alternative - dropping the whole answer because one
    /// object's prose is long - hides the fact instead of shortening it.
    /// </para>
    /// </summary>
    internal static string? PublishedDescription(string? declared)
    {
        if (string.IsNullOrWhiteSpace(declared)) return null;
        string text = TokenParser.ParseText(declared).Trim();
        if (text.Length == 0) return null;
        return text.Length <= MaximumDescriptionLength
            ? text
            : string.Concat(text.AsSpan(0, MaximumDescriptionLength - 1), "…");
    }

    /// <summary>
    /// One farm animal: how long it takes to mature, what it produces and when, and the house it must live in.
    ///
    /// Dropped: textures, sprite frames, sounds, skins, shadows, hitboxes, pregnancy and profession plumbing - none of
    /// them decides whether a milk pail works or what a hen costs.
    /// </summary>
    internal static BridgeDataQueryRow FarmAnimalRow(string id, FarmAnimalData data) =>
        new(
            id,
            Fields(
                ("displayName", data.DisplayName),
                ("house", data.House),
                ("daysToMature", data.DaysToMature),
                ("daysToProduce", data.DaysToProduce),
                ("produce", ProduceIds(data.ProduceItemIds)),
                ("deluxeProduce", ProduceIds(data.DeluxeProduceItemIds)),
                ("deluxeProduceMinimumFriendship", data.DeluxeProduceMinimumFriendship),
                ("harvestType", data.HarvestType.ToString()),
                ("harvestTool", data.HarvestTool),
                ("produceOnMature", data.ProduceOnMature),
                ("purchasePrice", data.PurchasePrice),
                ("sellPrice", data.SellPrice),
                ("requiredBuilding", data.RequiredBuilding),
                ("canGetPregnant", data.CanGetPregnant)));

    /// <summary>
    /// The item ids a produce list names.
    ///
    /// `FarmAnimalData.ProduceItemIds` is a list of `FarmAnimalProduce` records (id, condition, minimum friendship),
    /// not a list of strings. The row carries the ITEM IDS, because that is what a caller names when it acts, and the
    /// friendship threshold travels as its own scalar (`deluxeProduceMinimumFriendship`) rather than as text welded
    /// onto an id - an answer whose values are half data and half prose cannot be compared by anything.
    /// </summary>
    private static IReadOnlyList<string> ProduceIds(IReadOnlyList<FarmAnimalProduce>? produce)
    {
        if (produce is null) return Array.Empty<string>();
        List<string> ids = new(produce.Count);
        foreach (FarmAnimalProduce entry in produce)
        {
            if (!string.IsNullOrEmpty(entry.ItemId)) ids.Add(entry.ItemId);
        }
        return ids;
    }

    /// <summary>
    /// One building type: what the commission charges, how many days it takes, its footprint, its materials, and the
    /// door/animal-door geometry that decides whether the actor can walk in or reach the animals.
    ///
    /// Dropped: textures, draw offsets, skins, sounds, tile properties, indoor item moves - the menu's half.
    /// </summary>
    private static BridgeDataQueryRow BuildingRow(string id, BuildingData data) =>
        new(
            id,
            Fields(
                ("displayName", data.Name),
                ("size", $"{data.Size.X.ToString(CultureInfo.InvariantCulture)}x{data.Size.Y.ToString(CultureInfo.InvariantCulture)}"),
                ("buildCost", data.BuildCost),
                ("buildDays", data.BuildDays),
                ("materials", Bounded(data.BuildMaterials.Select(static material =>
                    $"{material.ItemId} x{material.Amount.ToString(CultureInfo.InvariantCulture)}"), MaximumBuildingMaterials)),
                ("buildingToUpgrade", data.BuildingToUpgrade),
                ("magicalConstruction", data.MagicalConstruction),
                ("humanDoor", $"{data.HumanDoor.X.ToString(CultureInfo.InvariantCulture)},{data.HumanDoor.Y.ToString(CultureInfo.InvariantCulture)}"),
                ("animalDoor", $"{data.AnimalDoor.X.ToString(CultureInfo.InvariantCulture)},{data.AnimalDoor.Y.ToString(CultureInfo.InvariantCulture)} {data.AnimalDoor.Width.ToString(CultureInfo.InvariantCulture)}x{data.AnimalDoor.Height.ToString(CultureInfo.InvariantCulture)}"),
                ("indoorMap", data.IndoorMap),
                ("maxOccupants", data.MaxOccupants),
                ("validOccupantTypes", data.ValidOccupantTypes),
                ("hayCapacity", data.HayCapacity)));

    /// <summary>
    /// One crop: the seasons it grows in, the days each phase takes, what it yields and how, and whether it regrows.
    ///
    /// Dropped: tint colours, textures, sprite index, the monoculture/polyculture bookkeeping.
    /// </summary>
    private static BridgeDataQueryRow CropRow(string id, CropData data) =>
        new(
            id,
            Fields(
                ("seasons", data.Seasons),
                ("daysInPhase", data.DaysInPhase),
                ("daysToHarvest", data.DaysInPhase.Sum()),
                ("regrowDays", data.RegrowDays),
                ("harvestItemId", data.HarvestItemId),
                ("harvestMethod", data.HarvestMethod.ToString()),
                ("harvestMinStack", data.HarvestMinStack),
                ("harvestMaxStack", data.HarvestMaxStack),
                ("harvestMinQuality", data.HarvestMinQuality),
                ("harvestMaxQuality", data.HarvestMaxQuality),
                ("needsWatering", data.NeedsWatering),
                ("isRaised", data.IsRaised),
                ("isPaddyCrop", data.IsPaddyCrop)));

    /// <summary>
    /// One object: what it is, what it is worth, what its own text says it does, and whether eating it is a drink (the
    /// fact `use_item` decides on).
    ///
    /// Dropped: texture, sprite index, buffs, geode and artifact-spot tables, context tags, gift/trash flags.
    /// </summary>
    internal static BridgeDataQueryRow ObjectRow(string id, ObjectData data)
    {
        Dictionary<string, object?> fields = FieldsWithDescription(
            PublishedDescription(data.Description),
            ("name", data.Name),
            ("displayName", data.DisplayName),
            ("type", data.Type),
            ("category", data.Category),
            ("price", data.Price),
            ("edibility", data.Edibility),
            ("isDrink", data.IsDrink),
            ("canBeGivenAsGift", data.CanBeGivenAsGift));
        AddObjectGeometryFields(fields, ItemRegistry.ManuallyQualifyItemId(id, "(O)"));
        return new BridgeDataQueryRow(id, fields);
    }

    /// <summary>
    /// One big craftable: its price, where it may be placed, whether it is a lamp, and what its own text says it does.
    /// </summary>
    internal static BridgeDataQueryRow BigCraftableRow(string id, BigCraftableData data)
    {
        Dictionary<string, object?> fields = FieldsWithDescription(
            PublishedDescription(data.Description),
            ("name", data.Name),
            ("displayName", data.DisplayName),
            ("price", data.Price),
            ("fragility", data.Fragility),
            ("canBePlacedOutdoors", data.CanBePlacedOutdoors),
            ("canBePlacedIndoors", data.CanBePlacedIndoors),
            ("isLamp", data.IsLamp));
        AddObjectGeometryFields(fields, ItemRegistry.ManuallyQualifyItemId(id, "(BC)"));
        return new BridgeDataQueryRow(id, fields);
    }

    /// <summary>
    /// One tool: what class it is, its upgrade level, what it upgrades from, its sale price, and what its own text says
    /// it does.
    /// </summary>
    internal static BridgeDataQueryRow ToolRow(string id, ToolData data) =>
        new(
            id,
            FieldsWithDescription(
                PublishedDescription(data.Description),
                ("className", data.ClassName),
                ("name", data.Name),
                ("displayName", data.DisplayName),
                ("upgradeLevel", data.UpgradeLevel),
                ("conventionalUpgradeFrom", data.ConventionalUpgradeFrom),
                ("upgradeFrom", DescribeToolUpgrades(data.UpgradeFrom)),
                ("salePrice", data.SalePrice),
                ("attachmentSlots", data.AttachmentSlots)));

    private const int MaximumToolUpgrades = 15;

    private static IReadOnlyList<string>? DescribeToolUpgrades(IReadOnlyList<ToolUpgradeData>? upgrades)
    {
        if (upgrades is null) return null;
        if (upgrades.Count == 0) return Array.Empty<string>();
        return Bounded(upgrades.Select(static upgrade =>
        {
            List<string> parts = new(4);
            if (!string.IsNullOrWhiteSpace(upgrade.RequireToolId)) parts.Add($"from {upgrade.RequireToolId}");
            if (upgrade.Price > 0) parts.Add($"{upgrade.Price.ToString(CultureInfo.InvariantCulture)}g");
            if (!string.IsNullOrWhiteSpace(upgrade.TradeItemId))
                parts.Add($"{upgrade.TradeItemId} x{upgrade.TradeItemAmount.ToString(CultureInfo.InvariantCulture)}");
            if (!string.IsNullOrWhiteSpace(upgrade.Condition)) parts.Add($"if {upgrade.Condition}");
            string line = parts.Count == 0 ? "upgrade" : string.Join(" ", parts);
            return line.Length <= MaximumDescriptionLength
                ? line
                : string.Concat(line.AsSpan(0, MaximumDescriptionLength - 1), "…");
        }), MaximumToolUpgrades);
    }

    /// <summary>
    /// One machine: what it accepts, what it produces, and how long it takes.
    ///
    /// The rules are what `MachineDataUtility.CanApplyOutput` walks, so the answer names the triggers and the output
    /// item ids rather than the rule objects: a caller asking "what goes in a keg" wants the item ids and the minutes,
    /// not the condition trees. Dropped: load/working effects, lights, sprites, stat increments, message strings.
    /// </summary>
    private static BridgeDataQueryRow MachineRow(string id, MachineData data)
    {
        IReadOnlyList<MachineOutputRule> rules = data.OutputRules ?? new List<MachineOutputRule>();
        return new BridgeDataQueryRow(
            id,
            Fields(
                ("hasInput", data.HasInput),
                ("hasOutput", data.HasOutput),
                ("isIncubator", data.IsIncubator),
                ("allowLoadWhenFull", data.AllowLoadWhenFull),
                ("onlyCompleteOvernight", data.OnlyCompleteOvernight),
                ("ruleCount", rules.Count),
                ("triggers", Bounded(rules
                    .Where(static rule => rule.Triggers is not null)
                    .SelectMany(static rule => rule.Triggers)
                    .Select(static trigger => trigger.ToString() ?? string.Empty)
                    .Distinct(StringComparer.Ordinal), MaximumMachineFacts)),
                ("outputs", Bounded(rules
                    .Where(static rule => rule.OutputItem is not null)
                    .SelectMany(static rule => rule.OutputItem)
                    .Select(static output => output.ItemId)
                    .Where(static itemId => !string.IsNullOrEmpty(itemId))
                    .Select(static itemId => itemId!)
                    .Distinct(StringComparer.Ordinal), MaximumMachineFacts)),
                ("minutesUntilReady", rules.Count > 0 ? rules[0].MinutesUntilReady : 0),
                ("daysUntilReady", rules.Count > 0 ? rules[0].DaysUntilReady : 0)));
    }

    /// <summary>
    /// One shop: its currency and what it sells, with the price and stock of each entry.
    ///
    /// The prices here are the table's own declared ones; `ShopBuilder` applies profit margins, price modifiers and the
    /// player's own condition state when the menu opens, and the purchase action's receipt carries what was actually
    /// charged. A caller that needs the exact charge reads the receipt, not this row.
    /// </summary>
    private static BridgeDataQueryRow ShopRow(string id, ShopData data)
    {
        IReadOnlyList<ShopItemData> items = data.Items ?? new List<ShopItemData>();
        return new BridgeDataQueryRow(
            id,
            Fields(
                ("currency", data.Currency),
                ("itemCount", items.Count),
                ("items", Bounded(items.Select(static item => DescribeShopItem(item)), MaximumShopItems))));
    }

    private static string DescribeShopItem(ShopItemData item)
    {
        string stock = item.AvailableStock > 0
            ? item.AvailableStock.ToString(CultureInfo.InvariantCulture)
            : "unlimited";
        string trade = string.IsNullOrEmpty(item.TradeItemId)
            ? string.Empty
            : $" for {item.TradeItemAmount.ToString(CultureInfo.InvariantCulture)} {item.TradeItemId}";
        return $"{item.ItemId} price={item.Price.ToString(CultureInfo.InvariantCulture)} stock={stock}{trade}";
    }

    /// <summary>Ingredients per recipe row; the wire admits at most sixteen entries in one field array.</summary>
    private const int MaximumRecipeIngredients = 15;

    /// <summary>Alternative products per recipe row, which vanilla recipes declare one of.</summary>
    private const int MaximumRecipeOutputs = 4;

    /// <summary>
    /// One recipe table, keyed by the recipe's own key and reachable by the wire identity a recipe row carries.
    ///
    /// <para>
    /// The two tables are the same answer over the two assets the engine keeps distinct (<c>Data/CraftingRecipes</c>,
    /// <c>Data/CookingRecipes</c>), parsed by the engine's own <see cref="CraftingRecipe" /> rather than by a second
    /// reader of the pipe-delimited string.
    /// </para>
    /// </summary>
    private static Table Recipes(string asset, string engineCache, bool isCooking)
    {
        Dictionary<string, string> Load() => isCooking
            ? DataLoader.CookingRecipes(Game1.content)
            : DataLoader.CraftingRecipes(Game1.content);
        return new Table(
            asset,
            engineCache,
            () => Load().Keys.OrderBy(static key => key, StringComparer.Ordinal).ToArray(),
            key => ResolveRecipeKey(Load().Keys, key) is { } recipeKey ? RecipeRow(recipeKey, isCooking) : null);
    }

    /// <summary>
    /// The live recipe key a caller named, which may be the wire identity an observation row carries.
    ///
    /// <para>
    /// The opaque-argument alphabet cannot carry the space in "Wood Fence", so `craftingRecipeTargets` publishes
    /// `Wood_Fence` and <c>craft_item</c> resolves that back. Asking for a recipe's cost by the name she was shown must
    /// reach the same row as asking by the data's own key, so the handler's resolver is used rather than a second copy
    /// of the alias rule.
    /// </para>
    /// </summary>
    private static string? ResolveRecipeKey(IEnumerable<string> liveRecipeKeys, string key) =>
        ExecutionManager.TryResolveRecipeIdentity(liveRecipeKeys, key, out string recipeId, out _) ? recipeId : null;

    /// <summary>
    /// One recipe: what it costs, what it makes, how many it makes per craft, and what the produced item's own text
    /// says it does.
    ///
    /// <para>
    /// Dropped: the unlock condition string, the display-name token and the sort order - the crafting menu's half. What
    /// is kept is what a plan is priced and reasoned from.
    /// </para>
    /// </summary>
    private static BridgeDataQueryRow? RecipeRow(string key, bool isCooking)
    {
        CraftingRecipe recipe = new(key, isCooking);
        // The vanilla constructor silently falls back to "Torch" for an unknown name (CraftingRecipe.cs:101-105), so a
        // miss is published as a miss rather than as another recipe's cost.
        if (!string.Equals(recipe.name, key, StringComparison.Ordinal)) return null;
        return BuildRecipeRow(
            key,
            recipe.DisplayName,
            recipe.description,
            recipe.recipeList.Select(static ingredient => DescribeRecipeCost(ingredient.Key, ingredient.Value)),
            recipe.itemToProduce.Select(output => DescribeRecipeOutput(recipe, output)),
            recipe.numberProducedPerCraft,
            recipe.bigCraftable);
    }

    internal static BridgeDataQueryRow BuildRecipeRow(
        string key,
        string displayName,
        string? description,
        IEnumerable<string> ingredients,
        IEnumerable<string> produces,
        int producedPerCraft,
        bool bigCraftable)
    {
        List<string> produced = produces.ToList();
        Dictionary<string, object?> fields = FieldsWithDescription(
            PublishedDescription(description),
            ("displayName", displayName),
            ("ingredients", Bounded(ingredients, MaximumRecipeIngredients)),
            ("produces", Bounded(produced, MaximumRecipeOutputs)),
            ("producedPerCraft", producedPerCraft),
            ("bigCraftable", bigCraftable));
        foreach (string line in produced)
        {
            string token = line.Split(' ')[0];
            if (!ItemRegistry.IsQualifiedItemId(token)) continue;
            Dictionary<string, object?> geometry = new(StringComparer.Ordinal);
            AddObjectGeometryFields(geometry, token);
            if (geometry.Count == 0) continue;
            foreach ((string field, object? value) in geometry) fields[field] = value;
            break;
        }
        return new BridgeDataQueryRow(key, fields);
    }

    /// <summary>
    /// Sprinkler coverage and scarecrow protection geometry, read from the engine's own object methods and attached
    /// only when the object is one of those two; every other item carries no geometry fields at all.
    /// </summary>
    internal static void AddObjectGeometryFields(Dictionary<string, object?> fields, StardewValley.Object obj)
    {
        if (obj.IsSprinkler())
        {
            fields["sprinklerBaseRadius"] = obj.GetBaseRadiusForSprinkler();
            fields["sprinklerModifiedRadius"] = obj.GetModifiedRadiusForSprinkler();
            List<Vector2> tiles = obj.GetSprinklerTiles();
            fields["sprinklerTileCount"] = tiles.Count;
            fields["sprinklerTiles"] = DescribeSprinklerOffsets(tiles, obj.TileLocation);
        }
        if (obj.IsScarecrow())
        {
            fields["scarecrowRadius"] = obj.GetRadiusForScarecrow();
        }
    }

    /// <summary>
    /// Resolves the item through the engine's factory before reading geometry. Headless processes have no loaded item
    /// registry and content; there the row is published without geometry instead of failing the whole answer.
    /// </summary>
    internal static void AddObjectGeometryFields(Dictionary<string, object?> fields, string qualifiedItemId)
    {
        StardewValley.Object? obj;
        try
        {
            obj = ItemRegistry.Create(qualifiedItemId, 1, 0, allowNull: true) as StardewValley.Object;
        }
        catch (Exception)
        {
            return;
        }
        if (obj is null) return;
        AddObjectGeometryFields(fields, obj);
    }

    /// <summary>
    /// The sprinkler's covered tiles as tile offsets from the object's own tile, sorted row-major and packed into one
    /// compact wire-bounded string (`dx,dy;...`).
    /// </summary>
    internal static string DescribeSprinklerOffsets(IEnumerable<Vector2> tiles, Vector2 origin)
    {
        List<(int X, int Y)> offsets = tiles
            .Select(tile => (X: (int)(tile.X - origin.X), Y: (int)(tile.Y - origin.Y)))
            .OrderBy(static offset => offset.Y)
            .ThenBy(static offset => offset.X)
            .ToList();
        return string.Join(";", offsets.Select(static offset => string.Create(CultureInfo.InvariantCulture, $"{offset.X},{offset.Y}")));
    }

    /// <summary>One ingredient as `<qualifiedItemId> <displayName> x<amount>`, the shape the building materials use.</summary>
    private static string DescribeRecipeCost(string ingredientKey, int amount)
    {
        (string qualifiedItemId, string displayName) = DescribeRecipeIngredient(ingredientKey);
        return string.Create(CultureInfo.InvariantCulture, $"{qualifiedItemId} {displayName} x{amount}");
    }

    /// <summary>One possible product of a craft, qualified with the type prefix the recipe's own flag decides.</summary>
    private static string DescribeRecipeOutput(CraftingRecipe recipe, string itemId)
    {
        string qualifiedItemId = ItemRegistry.ManuallyQualifyItemId(itemId, recipe.bigCraftable ? "(BC)" : "(O)");
        ParsedItemData data = ItemRegistry.GetDataOrErrorItem(qualifiedItemId);
        return $"{data.QualifiedItemId} {data.DisplayName}";
    }

    /// <summary>
    /// How ONE recipe ingredient key is addressed: the qualified item id, and the name to show for it.
    ///
    /// <para>
    /// An ingredient key is an unqualified item id (<c>388</c>) or the engine's negative category number (<c>-5</c>, and
    /// <c>-777</c> for its seasonal-wild-seeds rule), because <c>CraftingRecipe.ItemMatchesForCrafting</c> compares an
    /// item's <c>Category</c> before it compares any <c>QualifiedItemId</c> (CraftingRecipe.cs:358-378). An item key is
    /// answered QUALIFIED (<c>(O)388</c>) so it matches the inventory rows it is compared against; a category key has no
    /// item to qualify and is answered as the engine spells it, named by the engine's own category name - never as a
    /// fabricated item id. This is the one resolver: both the recipe tables above and the observation row's
    /// <c>missingIngredients</c> ask it, so one ingredient cannot be named two ways in two answers.
    /// </para>
    /// </summary>
    internal static (string QualifiedItemId, string DisplayName) DescribeRecipeIngredient(string ingredientKey)
    {
        if (IsRecipeIngredientCategory(ingredientKey, out int category))
        {
            string categoryName = StardewValley.Object.GetCategoryDisplayName(category);
            return (ingredientKey, string.IsNullOrWhiteSpace(categoryName) ? ingredientKey : categoryName);
        }

        string qualifiedItemId = ItemRegistry.ManuallyQualifyItemId(ingredientKey, "(O)");
        return (qualifiedItemId, ItemRegistry.GetDataOrErrorItem(qualifiedItemId).DisplayName);
    }

    /// <summary>
    /// Whether an ingredient key names a CATEGORY rather than an item, and which one.
    ///
    /// <para>
    /// The engine writes a category ingredient as its own negative number (<c>-5</c>, <c>-777</c>) and matches it against
    /// an item's <c>Category</c>; every other key it writes is an item id. Split out because that one branch decides how
    /// an ingredient is addressed and needs no content to decide it.
    /// </para>
    /// </summary>
    internal static bool IsRecipeIngredientCategory(string ingredientKey, out int category)
    {
        category = 0;
        return ingredientKey.Length > 1
            && ingredientKey[0] == '-'
            && int.TryParse(ingredientKey, NumberStyles.Integer, CultureInfo.InvariantCulture, out category);
    }

    /// <summary>The first `limit` entries plus the count that did not fit, so a short list is never mistaken for a full one.</summary>
    private static IReadOnlyList<string> Bounded(IEnumerable<string> values, int limit)
    {
        List<string> all = values.ToList();
        if (all.Count <= limit) return all;
        List<string> bounded = all.GetRange(0, limit);
        bounded.Add($"+{all.Count - limit} more");
        return bounded;
    }

    /// <summary>
    /// Species lines one answer carries per half: fifteen plus one omission line, because the wire admits at most sixteen
    /// entries in a field array (<c>host/src/protocol.ts:3168</c>) and a seventeenth entry would refuse the whole row.
    /// </summary>
    private const int MaximumLocationSpecies = 15;

    /// <summary>
    /// The keys <c>LocationFish</c> answers: <see cref="FishingCatchableQuery.HereKey"/> first, then every location
    /// <c>Data/Locations</c> declares.
    ///
    /// <para>
    /// `Default` is deliberately absent: it is the shared spawn row the engine concatenates into EVERY location
    /// (<c>GameLocation.cs:13940-13944</c>), not a place the actor can stand in, so listing it would invite a caller to ask
    /// what may be caught in a location that does not exist.
    /// </para>
    /// </summary>
    private static IReadOnlyList<string> LocationFishIds()
    {
        List<string> names = new() { FishingCatchableQuery.HereKey };
        names.AddRange(Game1.locationData.Keys
            .Where(static key => !string.Equals(key, "Default", StringComparison.Ordinal))
            .OrderBy(static key => key, StringComparer.Ordinal));
        return names;
    }

    /// <summary>
    /// One location's fish answer, projected into the fields a caller decides from.
    ///
    /// <para>
    /// <c>status</c> is <c>measured</c> or <c>not_measured</c>, and a not-measured answer carries no species at all rather
    /// than an empty list: the two look identical in a language without null, and only one of them is a claim about the
    /// world. <c>catchable</c> and <c>blocked</c> are bounded lines, one per species, and each blocked line ends with the
    /// code that names the fact which would have to change.
    /// </para>
    /// </summary>
    private static BridgeDataQueryRow LocationFishRow(string key)
    {
        FishingCatchableQuery.FishingCatchAnswer answer = FishingCatchableQuery.Answer(Game1.player, key);
        FishingCatchReport report = answer.Report;
        FishingMoment? moment = answer.Moment;
        return new BridgeDataQueryRow(
            key,
            Fields(
                ("status", report.Measured ? "measured" : "not_measured"),
                ("reason", report.NotMeasuredReason ?? string.Empty),
                ("location", moment?.Location ?? key),
                ("season", moment?.Season ?? string.Empty),
                ("day", moment?.DayOfMonth ?? 0),
                ("timeOfDay", moment?.TimeOfDay ?? 0),
                ("raining", moment?.Raining ?? false),
                ("fishingLevel", moment?.FishingLevel ?? 0),
                ("fishArea", moment?.FishAreaId),
                ("examined", report.Examined),
                ("catchableCount", report.Catchable.Count),
                ("blockedCount", report.Blocked.Count),
                ("depthApplied", report.DepthApplied),
                ("junkFallbackSpecies", FishingCatchable.JunkFallbackSpecies),
                ("catchable", Bounded(report.Catchable.Select(static row => DescribeSpecies(row, blocked: false)), MaximumLocationSpecies)),
                ("catchableOmitted", Math.Max(0, report.Catchable.Count - MaximumLocationSpecies)),
                ("blocked", Bounded(report.Blocked.Select(static row => DescribeSpecies(row, blocked: true)), MaximumLocationSpecies)),
                ("blockedOmitted", Math.Max(0, report.Blocked.Count - MaximumLocationSpecies))));
    }

    /// <summary>
    /// One species as a single line: who it is, how hard it fights, what it needs, when, in what weather, and - when it is
    /// blocked - the code naming the fact that would change the answer.
    /// </summary>
    private static string DescribeSpecies(FishingSpeciesRow row, bool blocked)
    {
        string label = row.DisplayName is { Length: > 0 } display ? $"{row.Species} {display}" : row.Species;
        string line = string.Format(
            CultureInfo.InvariantCulture,
            "{0} difficulty={1} level={2} window={3} weather={4}",
            label,
            row.Difficulty?.ToString(CultureInfo.InvariantCulture) ?? "none",
            row.MinimumFishingLevel.ToString(CultureInfo.InvariantCulture),
            row.TimeWindow,
            row.Weather);
        return blocked ? $"{line} blocked_by={row.BlockedCode}" : line;
    }
}
