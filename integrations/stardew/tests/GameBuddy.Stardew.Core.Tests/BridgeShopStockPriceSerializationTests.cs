using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

public sealed class BridgeShopStockPriceSerializationTests
{
    [Fact]
    public void ARecipeStockRowSerializesIsRecipeTrueAndAnOrdinaryRowOmitsIt()
    {
        string recipeJson = JsonSerializer.Serialize(
            new BridgeShopStockPrice("(O)210", 50, IsRecipe: true),
            BridgeProtocol.JsonOptions);
        string ordinaryJson = JsonSerializer.Serialize(
            new BridgeShopStockPrice("(O)472", 20),
            BridgeProtocol.JsonOptions);

        recipeJson.Should().Contain("\"isRecipe\":true");
        ordinaryJson.Should().NotContain("isRecipe", "an ordinary stock row keeps the wire shape it always had");

        BridgeShopStockPrice recipe = JsonSerializer.Deserialize<BridgeShopStockPrice>(recipeJson, BridgeProtocol.JsonOptions)!;
        BridgeShopStockPrice ordinary = JsonSerializer.Deserialize<BridgeShopStockPrice>(ordinaryJson, BridgeProtocol.JsonOptions)!;
        recipe.IsRecipe.Should().BeTrue();
        ordinary.IsRecipe.Should().BeNull();
        ordinary.Should().Be(new BridgeShopStockPrice("(O)472", 20));
    }
}
