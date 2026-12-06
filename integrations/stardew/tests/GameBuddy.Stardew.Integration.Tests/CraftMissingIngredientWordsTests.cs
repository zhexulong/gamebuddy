using System.Collections.Generic;
using FluentAssertions;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// WHICH LINE OF THE RECIPE SHE IS SHORT OF, not how many lines it has.
///
/// <para>
/// MEASURED `multiplayer-loop-59547c67`: seven `craft_item:craft_ingredients_missing` refusals whose detail carried only
/// `ingredient_count=4`. Each answer said the recipe has four lines and none of them said which one the bag lacked, so
/// there was no step to take between two identical refusals - the shape `insufficient_stamina` had before it was given a
/// class and a sentence. The requirement table is the engine's own `CraftingRecipe.recipeList` and the bag is
/// `Game1.player.Items`; this rule only says which lines fall short.
/// </para>
/// </summary>
public sealed class CraftMissingIngredientWordsTests
{
    [Fact]
    public void EachShortLineIsNamedWithWhatItWantsAndWhatTheBagHolds()
    {
        var required = new Dictionary<string, int> { ["(O)334"] = 5, ["(O)338"] = 1 };
        var held = new Dictionary<string, int> { ["(O)334"] = 1, ["(O)338"] = 3 };

        Assert.Equal("(O)334x5/1", ExecutionManager.DescribeMissing(required, held));
    }

    [Fact]
    public void TwoShortLinesAreBothNamedAndAFullOneIsNot()
    {
        var required = new Dictionary<string, int> { ["(O)334"] = 5, ["(O)338"] = 1, ["(O)92"] = 10 };
        var held = new Dictionary<string, int> { ["(O)92"] = 10 };

        Assert.Equal("(O)334x5/0,(O)338x1/0", ExecutionManager.DescribeMissing(required, held));
    }

    [Fact]
    public void ARecipeTheBagCoversSaysNoneRatherThanAnEmptyField()
    {
        var required = new Dictionary<string, int> { ["(O)334"] = 5 };
        var held = new Dictionary<string, int> { ["(O)334"] = 7 };

        Assert.Equal("none", ExecutionManager.DescribeMissing(required, held));
    }
}
