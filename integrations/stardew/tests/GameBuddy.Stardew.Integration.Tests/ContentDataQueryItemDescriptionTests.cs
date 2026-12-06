using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using StardewValley.GameData.BigCraftables;
using StardewValley.GameData.Objects;
using StardewValley.GameData.Tools;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// `look_up({ subject: "data", table: "Objects" | "BigCraftables" | "Tools", key })` answers what an item's own text
/// says it is for.
///
/// <para>
/// WHY THE FIELD EXISTS. `Data/Objects`, `Data/BigCraftables` and `Data/Tools` each carry a `Description`, and the
/// engine parses it into `ParsedItemData.Description`, which is what the item's own tooltip shows
/// (`ObjectDataDefinition.cs`, `BigCraftableDataDefinition.cs:44`, `ToolDataDefinition.cs:43`, all through
/// `TokenParser.ParseText`). The three rows published every other decided field and dropped this one, so a companion
/// holding a cherry bomb or an upgraded watering can could read its price, its category and its edibility and still
/// have nothing to say about what it does - and the only way to answer was to write an effect string into this Mod,
/// which would be a second spelling of a fact the game already states.
/// </para>
/// <para>
/// WHAT A HEADLESS RUN CAN PIN, AND WHAT IT CANNOT. The row builders are pure over one data record: nothing here reads
/// `Game1.content`, so a constructed record is the whole input. What this suite therefore does NOT cover is the text
/// the installed game ships - `DataLoader.Objects(Game1.content)` supplies that, and the game-gated lane is where a
/// real description is read.
/// </para>
/// </summary>
[Trait("kind", "content-data")]
public sealed class ContentDataQueryItemDescriptionTests
{
    [Fact]
    public void AnObjectRowPublishesTheDescriptionItsOwnDataDeclares()
    {
        BridgeDataQueryRow row = ContentDataQuery.ObjectRow(
            "286",
            new ObjectData { Name = "Cherry Bomb", DisplayName = "Cherry Bomb", Description = "Generates a small explosion. Stand back!" });

        row.Fields.Should().ContainKey("description", "the object's own text is what a caller asks when it asks what an item does");
        row.Fields["description"].Should().Be("Generates a small explosion. Stand back!");
        row.Fields["displayName"].Should().Be("Cherry Bomb", "the name is still the row's name, never re-derived from the text");
    }

    [Fact]
    public void ABigCraftableRowPublishesTheDescriptionItsOwnDataDeclares()
    {
        BridgeDataQueryRow row = ContentDataQuery.BigCraftableRow(
            "130",
            new BigCraftableData { Name = "Chest", DisplayName = "Chest", Description = "Holds up to 36 different types of items." });

        row.Fields["description"].Should().Be("Holds up to 36 different types of items.");
    }

    [Fact]
    public void AToolRowPublishesTheDescriptionItsOwnDataDeclares()
    {
        BridgeDataQueryRow row = ContentDataQuery.ToolRow(
            "WateringCan",
            new ToolData { ClassName = "WateringCan", Name = "Watering Can", DisplayName = "Watering Can", Description = "Use this to water your crops.", UpgradeLevel = 2 });

        row.Fields["description"].Should().Be("Use this to water your crops.");
        row.Fields["upgradeLevel"].Should().Be(2, "the level is a field of its own and the text does not replace it");
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void ARowWhoseDataDeclaresNoTextPublishesNoDescriptionField(string? declared)
    {
        BridgeDataQueryRow row = ContentDataQuery.ObjectRow(
            "388",
            new ObjectData { Name = "Coal", DisplayName = "Coal", Description = declared });

        row.Fields.Should().NotContainKey(
            "description",
            "an item with no purpose text is a fact, and an empty string beside its name would be a field the answer claims to have measured");
    }

    [Fact]
    public void ADescriptionIsTrimmedAndCutToTheWiresOwnStringLimit()
    {
        string prose = "  " + new string('x', 400) + "  ";

        string? published = ContentDataQuery.PublishedDescription(prose);

        published.Should().NotBeNull();
        published!.Length.Should().Be(240, "the wire admits 256 characters in one `dataQueryRow.fields` value and the cut costs one");
        published.Should().EndWith("…", "a cut description says that it was cut");
        published.Should().NotStartWith(" ", "the engine's own text is trimmed, never printed with the padding around it");
        published.TrimEnd('x', '…').Should().BeEmpty("nothing but the item's own characters is spliced into it");
    }

    [Fact]
    public void ADescriptionAtTheLimitIsPublishedWhole()
    {
        string prose = new('y', 240);

        ContentDataQuery.PublishedDescription(prose).Should().Be(prose, "a description inside the bound is not a shortened one");
    }
}
