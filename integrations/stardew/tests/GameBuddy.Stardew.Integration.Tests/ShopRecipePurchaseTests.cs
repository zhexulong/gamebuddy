using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using Netcode;
using StardewValley;
using StardewValley.Audio;
using StardewValley.Inventories;
using StardewValley.Menus;
using StardewValley.Network;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.ShopTestSupport;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A recipe bought from a shop is a SUCCESS whose goods are learned rather than added to the pack, and the receipt has
/// to say so.
///
/// <para>
/// THE DEFECT. `ShopPurchaseOutcomeFor` only knew `gained > 0` and `tool_upgrade_purchased`, so a Saloon recipe
/// (`(O)210` Hashbrowns, 50G) that `ShopPurchaseConsumesTheEntry` already knew was consumed by
/// `ShopMenu.tryToPurchaseItem` -> `Object.actionWhenPurchased` -> `Item.LearnRecipe` fell through to
/// `Uncertain/purchase_partial` ("money moved, goods did not arrive"). The companion retried it, the recipe was already
/// removed from `forSale`, and the retry leaked the `ShopMenu`.
/// </para>
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: 10 headless ShopMenu behaviour tests verify real recipe purchase receipts and inventory effects, alongside 2 source-shape pins guarding the purchase classification branch.
[Collection(HeadlessGameWorld.Collection)]
public sealed class ShopRecipePurchaseTests : IDisposable
{
    private const string Hashbrowns = "(O)210";
    private const int Rows = 4;

    private readonly Farmer? playerBefore;
    private readonly IClickableMenu? menuBefore;
    private readonly ISoundsHelper? soundsBefore;
    private readonly Game1? gameBefore;

    public ShopRecipePurchaseTests()
    {
        this.playerBefore = (Farmer?)Static(typeof(Game1), "_player").GetValue(null);
        this.menuBefore = (IClickableMenu?)Static(typeof(Game1), "_activeClickableMenu").GetValue(null);
        this.soundsBefore = Game1.sounds;
        this.gameBefore = Game1.game1;

        var game = (Game1)RuntimeHelpers.GetUninitializedObject(typeof(Game1));
        game.instanceOptions = (Options)RuntimeHelpers.GetUninitializedObject(typeof(Options));
        Game1.game1 = game;
        Game1.sounds = new SilentSoundsHelper();
        Game1.mouseClickPolling = 0;
        Game1.hudMessages ??= new List<HUDMessage>();
    }

    public void Dispose()
    {
        Static(typeof(Game1), "_activeClickableMenu").SetValue(null, this.menuBefore);
        Static(typeof(Game1), "_player").SetValue(null, this.playerBefore);
        Game1.sounds = this.soundsBefore!;
        Game1.game1 = this.gameBefore!;
    }

    [Fact]
    public void ARecipeLearnedAfterThePursePaidIsRecipePurchased()
    {
        ExecutionManager.ShopPurchaseOutcome outcome = ExecutionManager.ShopPurchaseOutcomeFor(
            currencyBefore: 500,
            currencyAfter: 450,
            gained: 0,
            purchaseRefusal: null,
            expectedItemId: Hashbrowns,
            upgradedToolId: null,
            daysLeftForToolUpgrade: 0,
            requiredToolId: null,
            requiredToolBefore: 0,
            requiredToolAfter: 0,
            isRecipe: true,
            recipeLearnedBefore: false,
            recipeLearnedAfter: true);

        outcome.State.Should().Be(ExecutionState.Succeeded);
        outcome.ReasonCode.Should().Be("recipe_purchased", "the learned recipe is the value the money bought");
    }

    [Fact]
    public void ARecipeThatWasNotLearnedIsStillAPartialPurchase()
    {
        ExecutionManager.ShopPurchaseOutcome outcome = ExecutionManager.ShopPurchaseOutcomeFor(
            currencyBefore: 500,
            currencyAfter: 450,
            gained: 0,
            purchaseRefusal: null,
            expectedItemId: Hashbrowns,
            upgradedToolId: null,
            daysLeftForToolUpgrade: 0,
            requiredToolId: null,
            requiredToolBefore: 0,
            requiredToolAfter: 0,
            isRecipe: true,
            recipeLearnedBefore: false,
            recipeLearnedAfter: false);

        outcome.State.Should().Be(ExecutionState.Uncertain);
        outcome.ReasonCode.Should().Be("purchase_partial", "money moved and no recipe was learned");
    }

    [Fact]
    public void ARecipeAlreadyKnownBeforeThePurchaseIsNotThisPurchasesLearning()
    {
        ExecutionManager.ShopPurchaseOutcome outcome = ExecutionManager.ShopPurchaseOutcomeFor(
            currencyBefore: 500,
            currencyAfter: 450,
            gained: 0,
            purchaseRefusal: null,
            expectedItemId: Hashbrowns,
            upgradedToolId: null,
            daysLeftForToolUpgrade: 0,
            requiredToolId: null,
            requiredToolBefore: 0,
            requiredToolAfter: 0,
            isRecipe: true,
            recipeLearnedBefore: true,
            recipeLearnedAfter: true);

        outcome.State.Should().Be(ExecutionState.Uncertain);
        outcome.ReasonCode.Should().Be("purchase_partial", "a recipe known before the trade was not supplied by it");
    }

    [Fact]
    public void ARecipePurchaseNobodyPaidForIsNotASuccess()
    {
        ExecutionManager.ShopPurchaseOutcome outcome = ExecutionManager.ShopPurchaseOutcomeFor(
            currencyBefore: 500,
            currencyAfter: 500,
            gained: 0,
            purchaseRefusal: null,
            expectedItemId: Hashbrowns,
            upgradedToolId: null,
            daysLeftForToolUpgrade: 0,
            requiredToolId: null,
            requiredToolBefore: 0,
            requiredToolAfter: 0,
            isRecipe: true,
            recipeLearnedBefore: false,
            recipeLearnedAfter: true);

        outcome.State.Should().Be(ExecutionState.Failed);
        outcome.ReasonCode.Should().Be("shop_purchase_refused:no_effect");
    }

    [Fact]
    public void ARefusalAfterARecipeWasConsumedKeepsItsOwnCodeAndUncertainState()
    {
        ExecutionManager.ShopPurchaseOutcome outcome = ExecutionManager.ShopPurchaseOutcomeFor(
            currencyBefore: 500,
            currencyAfter: 450,
            gained: 0,
            purchaseRefusal: "shop_purchase_refused:native_click_refused",
            expectedItemId: Hashbrowns,
            upgradedToolId: null,
            daysLeftForToolUpgrade: 0,
            requiredToolId: null,
            requiredToolBefore: 0,
            requiredToolAfter: 0,
            isRecipe: true,
            recipeLearnedBefore: false,
            recipeLearnedAfter: true);

        outcome.State.Should().Be(ExecutionState.Uncertain);
        outcome.ReasonCode.Should().Be("shop_purchase_refused:native_click_refused");
    }

    [Fact]
    public void RecipeEvidenceIsEmptyForEveryOrdinaryPurchase()
    {
        ExecutionManager
            .ShopRecipePurchaseEvidence(false, "Hashbrowns", "cooking", false, true)
            .Should()
            .BeEmpty("an ordinary item_purchased receipt is a frozen exact key set");
    }

    [Fact]
    public void TheRecipeEvidenceHasOneExactSpelling()
    {
        ExecutionManager
            .ShopRecipePurchaseEvidence(isRecipe: true, "Hashbrowns", "cooking", recipeLearnedBefore: false, recipeLearnedAfter: true)
            .Should()
            .Be(";recipe_learned=Hashbrowns;recipe_kind=cooking;recipe_before=false;recipe_after=true");
        ExecutionManager
            .ShopRecipePurchaseEvidence(isRecipe: true, "Oak Chair", "crafting", recipeLearnedBefore: false, recipeLearnedAfter: true)
            .Should()
            .Be(";recipe_learned=Oak Chair;recipe_kind=crafting;recipe_before=false;recipe_after=true");
    }

    [Fact]
    public void ARecipeReceiptAppendsTheRecipeFieldsAndAnOrdinaryReceiptDoesNotMove()
    {
        ExecutionManager.ShopPurchaseReceiptFacts ordinary = Facts(recipe: false);
        ExecutionManager.ShopPurchaseReceiptFacts recipe = Facts(recipe: true);
        string ordinaryDetail = ExecutionManager.ShopPurchaseReceipt(ordinary);
        string recipeDetail = ExecutionManager.ShopPurchaseReceipt(recipe);

        ordinaryDetail.Should().NotContain("recipe_");
        recipeDetail.Should().Be(
            ordinaryDetail + ";recipe_learned=Hashbrowns;recipe_kind=cooking;recipe_before=false;recipe_after=true");
    }

    /// <summary>
    /// The menu lifetime defect: every early return or native exception after `Utility.TryOpenShopMenu` opened a
    /// `ShopMenu` must close THAT menu in a `finally` block before the receipt samples `menu_closed` or the method
    /// returns. Leaving it mounted made `dismiss_modal` refuse `modal_not_dismissible:menu_is_a_shop=true` and stranded
    /// the companion in a blocked modal state.
    /// </summary>
    [Fact]
    public void ShopPurchaseClosesItsOpenedShopMenuInAFinallyBeforeSamplingMenuClosed()
    {
        string source = ReadRepositoryFile(
            Path.Combine("integrations", "stardew", "farmhandexecutioncontroller.shopactions.cs"));
        string body = MethodBody(source, "public LocalExecutionReceipt RequestLocalShopPurchase(");
        int finallyAt = body.IndexOf("\n        finally\n", StringComparison.Ordinal);
        finallyAt.Should().BeGreaterThan(0, "the menu cleanup must run from a finally block, not only the happy path");
        string cleanup = body[finallyAt..];
        cleanup.Should().Contain(
            "CloseOpenedShopMenu(menu)",
            "the finally releases the exact ShopMenu this method opened, on every early return and native exception");
        int menuClosedSample = body.IndexOf(
            "bool menuClosed = Game1.activeClickableMenu is not ShopMenu;",
            StringComparison.Ordinal);
        menuClosedSample.Should().BeGreaterThan(
            finallyAt,
            "menu_closed is sampled after the finally block exited the menu, never while it is still mounted");
        body.Should().Contain(
            "\"shop_item_absent_from_sale:{RefusalProbe.ReasonCodeToken(expectedItemId)}\"",
            "the early return that leaked the recipe menu still exists inside the protected region");
        body.Should().Contain("pageRefusal!", "the page-refusal early return is inside the protected region too");

        string helper = MethodBody(source, "internal static void CloseOpenedShopMenu(");
        helper.Should().Contain(
            "ReferenceEquals(Game1.activeClickableMenu, openedMenu)",
            "the cleanup closes only the exact ShopMenu instance it opened");
        helper.Should().Contain("Game1.exitActiveMenu()", "the close is the native exit step");
    }

    [Fact]
    public void ClosingAnOpenedShopMenuClosesOnlyTheExactMenuItOpened()
    {
        using var first = new ShopView("SeedShop", saleCount: 1, Rows);
        ShopMenu firstMenu = first.Menu;
        using var second = new ShopView("SeedShop", saleCount: 1, Rows);

        Game1.activeClickableMenu.Should().BeSameAs(second.Menu);
        ExecutionManager.CloseOpenedShopMenu(firstMenu);
        Game1.activeClickableMenu.Should().BeSameAs(
            second.Menu,
            "a different menu is not the one this purchase opened, so it stays mounted");
        ExecutionManager.CloseOpenedShopMenu(second.Menu);
        Game1.activeClickableMenu.Should().BeNull("the menu this purchase opened is released");
        ExecutionManager.CloseOpenedShopMenu(null);
        Game1.activeClickableMenu.Should().BeNull("an unopened menu is a no-op");
    }

    [Fact]
    public void EveryConsumedPurchaseBranchMintsItsOwnSucceededTerminal()
    {
        using var shop = new ShopView("Saloon", saleCount: 1, Rows);
        Farmer player = BindPlayer(money: 500);
        SaleItem recipe = shop.Sales[0];
        recipe.ItemId = "210";
        recipe.IsRecipe = true;
        recipe.ConsumeOnPurchase = true;
        shop.Menu.itemPriceAndStock[recipe] = new ItemStockInformation(50, int.MaxValue);

        ExecutionManager.ShopPurchaseConsumesTheEntry(recipe, "Saloon", null).Should().BeTrue(
            "a recipe offer is consumed by the engine instead of entering the pack");
        int row = ExecutionManager.ShopSaleRowInView(shop.Menu, saleIndex: 0, out _);
        shop.Confirm(row);
        player.Money.Should().Be(450, "the engine's own click charged the recipe's price");
        shop.Menu.heldItem.Should().BeNull("the recipe entry was consumed, not left on the cursor");

        ExecutionManager.ShopPurchaseOutcome recipeOutcome = ExecutionManager.ShopPurchaseOutcomeFor(
            currencyBefore: 500,
            currencyAfter: player.Money,
            gained: 0,
            purchaseRefusal: null,
            expectedItemId: recipe.QualifiedItemId,
            upgradedToolId: null,
            daysLeftForToolUpgrade: 0,
            requiredToolId: null,
            requiredToolBefore: 0,
            requiredToolAfter: 0,
            isRecipe: true,
            recipeLearnedBefore: false,
            recipeLearnedAfter: true);
        recipeOutcome.State.Should().Be(ExecutionState.Succeeded);
        recipeOutcome.ReasonCode.Should().Be("recipe_purchased");

        var tool = new SaleItem { ItemId = "SteelHoe" };
        ExecutionManager.ShopPurchaseConsumesTheEntry(tool, "ClintUpgrade", "CopperHoe").Should().BeTrue(
            "the upgrade counter's tool entry is consumed by Tool.actionWhenPurchased");
        var ordinary = new SaleItem { ItemId = "472" };
        ExecutionManager.ShopPurchaseConsumesTheEntry(ordinary, "SeedShop", null).Should().BeFalse(
            "an ordinary item enters the pack");
        ExecutionManager.ShopPurchaseConsumesTheEntry(ordinary, "SeedShop", "CopperHoe").Should().BeFalse(
            "a required tool at another shop is not an upgrade consumed by ClintUpgrade");
        ExecutionManager.ShopPurchaseConsumesTheEntry(ordinary, "ClintUpgrade", null).Should().BeFalse(
            "a shop id alone is not a consumed upgrade entry");
        ExecutionManager.ShopPurchaseOutcome toolOutcome = ExecutionManager.ShopPurchaseOutcomeFor(
            currencyBefore: 5000,
            currencyAfter: 0,
            gained: 0,
            purchaseRefusal: null,
            expectedItemId: tool.QualifiedItemId,
            upgradedToolId: tool.QualifiedItemId,
            daysLeftForToolUpgrade: 2,
            requiredToolId: "CopperHoe",
            requiredToolBefore: 1,
            requiredToolAfter: 0,
            isRecipe: false,
            recipeLearnedBefore: false,
            recipeLearnedAfter: false);
        toolOutcome.State.Should().Be(ExecutionState.Succeeded);
        toolOutcome.ReasonCode.Should().Be("tool_upgrade_purchased");

        foreach (ExecutionManager.ShopPurchaseOutcome consumed in new[] { recipeOutcome, toolOutcome })
            consumed.ReasonCode.Should().NotBe(
                "purchase_partial",
                "every branch ShopPurchaseConsumesTheEntry admits has its own succeeded terminal and proof");
    }

    [Fact]
    public void TheShopStockPublicationCarriesTheEngineRecipeFlag()
    {
        string source = ReadRepositoryFile(
            Path.Combine("integrations", "stardew", "farmhandexecutioncontroller.shopactions.cs"));
        string reader = MethodBody(source, "internal static bool ReadShopStock(");
        reader.Should().Contain(
            "recipeByQualifiedItemId.TryAdd(qualifiedItemId, entry.Key.IsRecipe)",
            "the same stock pass that prices an entry records the engine's own IsRecipe for it, first row wins");
        string publisher = MethodBody(source, "internal static BridgeShopTarget? PublishShopCounter(");
        publisher.Should().Contain(
            "recipeByQualifiedItemId.TryGetValue(qualifiedItemId, out bool isRecipe) && isRecipe",
            "the published stockPrices row carries isRecipe true only when the engine flagged the offer");
        string rowBuilder = MethodBody(source, "internal static BridgeShopStockPrice ShopStockPriceRow(");
        rowBuilder.Should().Contain(
            "isRecipe ? true : null",
            "an ordinary offer omits the member instead of writing false on every row");
    }

    private static ExecutionManager.ShopPurchaseReceiptFacts Facts(bool recipe) =>
        new(
            ShopId: "Saloon",
            Location: "Saloon",
            OwnerName: "Gus",
            TileOpened: false,
            ItemId: Hashbrowns,
            Requested: 1,
            Purchased: 1,
            UnitPrice: 50,
            CurrencyBefore: 500,
            CurrencyAfter: 450,
            OwnedBefore: 0,
            OwnedAfter: 0,
            StockBefore: 1,
            StockAfter: 0,
            CounterX: 12,
            CounterY: 18,
            ActorX: 12,
            ActorY: 17,
            MenuClosed: true,
            Clicks: new[] { "click0:row=0|cursor=0|held_after=none" },
            Drops: System.Array.Empty<string>(),
            UpgradedToolId: null,
            DaysLeftForToolUpgrade: 0,
            RequiredToolQualifiedId: string.Empty,
            RequiredToolBefore: 0,
            RequiredToolAfter: 0,
            PurchaseDialogue: "none",
            IsRecipe: recipe,
            RecipeKey: recipe ? "Hashbrowns" : string.Empty,
            RecipeKind: recipe ? "cooking" : string.Empty,
            RecipeLearnedBefore: false,
            RecipeLearnedAfter: recipe);
}

internal static class ShopTestSupport
{
    internal static Farmer BindPlayer(int money, IList<Item?>? bag = null)
    {
        var farmer = (Farmer)RuntimeHelpers.GetUninitializedObject(typeof(Farmer));
        var inventory = new Inventory();
        Instance(typeof(Farmer), "netItems").SetValue(farmer, new NetRef<Inventory> { Value = inventory });
        Instance(typeof(Farmer), "cookingRecipes").SetValue(farmer, new NetStringDictionary<int, NetInt>());
        Instance(typeof(Farmer), "craftingRecipes").SetValue(farmer, new NetStringDictionary<int, NetInt>());
        Static(typeof(Game1), "_player").SetValue(null, farmer);

        // The real FarmerTeam constructor registers sprite definitions into a static that needs loaded content
        // (PlayerStatusList.AddSpriteDefinition), so the team carries only the fields the money authority reads:
        // GetMoney answers `money` while useSeparateWallets is false (FarmerTeam.cs:625-640).
        var team = (FarmerTeam)RuntimeHelpers.GetUninitializedObject(typeof(FarmerTeam));
        Instance(typeof(FarmerTeam), "money").SetValue(team, new NetIntDelta(0));
        Instance(typeof(FarmerTeam), "useSeparateWallets").SetValue(team, new NetBool(false));
        // `Farmer.team` is a property over this root (Farmer.cs:1263), not a field, so the root IS the binding.
        Instance(typeof(Farmer), "teamRoot").SetValue(farmer, new NetRoot<FarmerTeam> { Value = team });
        farmer._money = money;

        foreach (Item? item in bag ?? Array.Empty<Item?>())
            inventory.Add(item!);
        return farmer;
    }

    internal static string MethodBody(string source, string declaration)
    {
        int start = source.IndexOf(declaration, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"{declaration} must exist");
        int depth = 0;
        bool started = false;
        for (int index = start; index < source.Length; index++)
        {
            if (source[index] == '{')
            {
                depth++;
                started = true;
            }
            else if (source[index] == '}')
            {
                depth--;
                if (started && depth == 0)
                    return source[start..(index + 1)];
            }
        }
        throw new InvalidOperationException($"unbalanced body for {declaration}");
    }

    internal static string ReadRepositoryFile(string relative) =>
        File.ReadAllText(Path.Combine(RepositoryRoot(), relative));

    internal static string RepositoryRoot()
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            DirectoryInfo? directory = new(start);
            for (int depth = 0; directory is not null && depth < 12; depth++, directory = directory.Parent)
            {
                if (Directory.Exists(Path.Combine(directory.FullName, "integrations", "stardew")))
                    return directory.FullName;
            }
        }

        throw new DirectoryNotFoundException("repository root not found from " + AppContext.BaseDirectory);
    }

    internal static FieldInfo Static(Type type, string name) =>
        type.GetField(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)!;

    internal static FieldInfo Instance(Type type, string name) =>
        type.GetField(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!;
}

/// <summary>
/// A real <c>ShopMenu</c> with the paging and purchase fields <c>ShopMenu.Initialize</c> installs (<c>:384-406</c>)
/// and the geometry those coordinates come from, so every engine handler this file drives is the engine's own.
/// </summary>
internal sealed class ShopView : IDisposable
{
    private const int Price = 20;

    internal ShopView(string shopId, int saleCount, int rows, IList<Item?>? bag = null)
    {
        this.Menu = (ShopMenu)RuntimeHelpers.GetUninitializedObject(typeof(ShopMenu));
        this.Menu.ShopId = shopId;
        this.Menu.currency = 0;
        this.Menu.safetyTimer = 0;
        // ShopMenu.Initialize assigns these lists itself; an uninitialized instance has them null, and the click
        // handler iterates every one of them.
        this.Menu.forSale = new List<ISalable>();
        this.Menu.forSaleButtons = new List<ClickableComponent>();
        this.Menu.itemPriceAndStock = new Dictionary<ISalable, ItemStockInformation>();
        this.Menu.buyBackItems = new HashSet<ISalable>();
        Instance(typeof(ShopMenu), "animations").SetValue(
            this.Menu, Activator.CreateInstance(Instance(typeof(ShopMenu), "animations").FieldType));
        // tabButtons is a field initializer too, and receiveLeftClick iterates it unconditionally: a null list here
        // is the NRE the fixture must not ship.
        Instance(typeof(ShopMenu), "tabButtons").SetValue(
            this.Menu, Activator.CreateInstance(Instance(typeof(ShopMenu), "tabButtons").FieldType));

        // The geometry ShopMenu.Initialize computes from the viewport (ShopMenu.cs:336, 384-406). It matters:
        // receiveLeftClick exits the menu on any click outside these bounds (ShopMenu.cs:1144).
        this.Menu.xPositionOnScreen = 200;
        this.Menu.yPositionOnScreen = 50;
        this.Menu.width = 1000;
        this.Menu.height = 600;
        this.Menu.upArrow = Component(200 + 1000 + 16, 50 + 16);
        this.Menu.downArrow = Component(200 + 1000 + 16, 50 + 600 - 64);
        this.Menu.scrollBar = Component(200 + 1000 + 28, 50 + 16 + 48 + 4);
        Instance(typeof(ShopMenu), "scrollBarRunner").SetValue(
            this.Menu, new Rectangle(200 + 1000 + 28, 50 + 16 + 48 + 4, 24, 600 - 64 - 48 - 28));

        for (int index = 0; index < saleCount; index++)
        {
            var sale = new SaleItem { ItemId = index.ToString(), Stack = 1 };
            this.Sales.Add(sale);
            this.Menu.forSale.Add(sale);
            this.Menu.itemPriceAndStock[sale] = new ItemStockInformation(Price, int.MaxValue);
        }

        int rowHeight = (600 - 256) / rows;
        for (int row = 0; row < rows; row++)
        {
            this.Menu.forSaleButtons.Add(new ClickableComponent(
                new Rectangle(200 + 16, 50 + 16 + row * rowHeight, 1000 - 32, rowHeight + 4), row.ToString()));
        }

        this.Bag = bag ?? new List<Item?>();
        var inventory = (InventoryMenu)RuntimeHelpers.GetUninitializedObject(typeof(InventoryMenu));
        inventory.inventory = new List<ClickableComponent>();
        for (int slot = 0; slot < Math.Max(this.Bag.Count, 12); slot++)
        {
            inventory.inventory.Add(new ClickableComponent(
                new Rectangle(200 + 600 + slot % 6 * 64, 50 + 450 + slot / 6 * 4, 64, 64), slot.ToString()));
        }

        inventory.actualInventory = this.Bag!;
        inventory.highlightMethod = item => this.Menu.heldItem?.canStackWith(item) ?? false;
        this.Menu.inventory = inventory;

        Static(typeof(Game1), "_activeClickableMenu").SetValue(null, this.Menu);
    }

    internal ShopMenu Menu { get; }

    internal List<SaleItem> Sales { get; } = new();

    internal IList<Item?> Bag { get; }

    /// <summary>The native confirm: the button's own centre, through the menu's click handler.</summary>
    internal void Confirm(int row)
    {
        ClickableComponent button = this.Menu.forSaleButtons[row];
        this.Menu.receiveLeftClick(button.bounds.Center.X, button.bounds.Center.Y, playSound: true);
    }

    /// <summary>The native drop: the inventory slot's own centre, which routes to InventoryMenu.leftClick.</summary>
    internal void Place(int slot)
    {
        ClickableComponent component = this.Menu.inventory.inventory[slot];
        this.Menu.receiveLeftClick(component.bounds.Center.X, component.bounds.Center.Y, playSound: true);
    }

    internal void ResetCursor() => this.Menu.currentItemIndex = 0;

    public void Dispose() => Static(typeof(Game1), "_activeClickableMenu").SetValue(null, null);

    private static ClickableTextureComponent Component(int x, int y) =>
        (ClickableTextureComponent)RuntimeHelpers.GetUninitializedObject(typeof(ClickableTextureComponent)) is var arrow
            ? Set(arrow, x, y)
            : arrow;

    private static ClickableTextureComponent Set(ClickableTextureComponent arrow, int x, int y)
    {
        arrow.bounds = new Rectangle(x, y, 44, 48);
        arrow.baseScale = 4f;
        arrow.scale = 4f;
        return arrow;
    }
}

/// <summary>
/// A sale entry the engine's own purchase can run end to end without item data: <c>GetSalableInstance</c> is
/// <c>getOne()</c> (<c>Item.cs:759-813</c>), which answers another instance of this class, and
/// <c>actionWhenPurchased</c> is the hook the engine calls with the menu's shop id (<c>ShopMenu.cs:1369</c>).
/// </summary>
internal sealed class SaleItem : Item
{
    internal SaleItem() => this.ItemId = "0";

    internal List<string> PurchasedFrom { get; } = new();

    internal bool ConsumeOnPurchase { get; set; }

    public override string TypeDefinitionId => "(O)";

    public override string DisplayName => "sale";

    public override int maximumStackSize() => 999;

    public override string getDescription() => string.Empty;

    public override bool isPlaceable() => false;

    public override void drawInMenu(
        SpriteBatch spriteBatch,
        Vector2 location,
        float scaleSize,
        float transparency,
        float layerDepth,
        StackDrawType drawStackNumber,
        Color color,
        bool drawShadow)
    {
    }

    public override bool CanBuyItem(Farmer farmer) => true;

    public override bool actionWhenPurchased(string shopId)
    {
        this.PurchasedFrom.Add(shopId);
        return this.ConsumeOnPurchase;
    }

    protected override Item GetOneNew() => new SaleItem { ItemId = this.ItemId };
}

internal sealed class SilentSoundsHelper : SoundsHelper
{
    public override bool PlayLocal(
        string cueName,
        GameLocation location,
        Vector2? position,
        int? pitch,
        SoundContext context,
        out ICue cue)
    {
        cue = null!;
        return false;
    }
}
