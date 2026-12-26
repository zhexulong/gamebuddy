using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley.GameData.Objects;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Trait("kind", "content-data")]
public sealed class ContentDataQueryGeometryTests
{
    [Fact]
    public void ASprinklerPublishesItsRadiiAndSortedRelativeTileOffsets()
    {
        var obj = new GeometryProbeObject
        {
            IsSprinklerValue = true,
            BaseRadius = 2,
            ModifiedRadius = 3,
            SprinklerTiles = new List<Vector2>
            {
                new(11, 12),
                new(9, 12),
                new(10, 11),
                new(10, 12),
            },
        };
        obj.TileLocation = new Vector2(10, 12);
        Dictionary<string, object?> fields = new(StringComparer.Ordinal);

        ContentDataQuery.AddObjectGeometryFields(fields, obj);

        fields["sprinklerBaseRadius"].Should().Be(2);
        fields["sprinklerModifiedRadius"].Should().Be(3);
        fields["sprinklerTileCount"].Should().Be(4);
        fields["sprinklerTiles"].Should().Be("0,-1;-1,0;0,0;1,0", "offsets are relative to the object's tile and sorted row-major");
        fields.Should().ContainKey("sprinklerTileCount").And.NotContainKey("scarecrowRadius");
    }

    [Fact]
    public void AnIridiumSprinklersNativeTilesFitOneCompactWireString()
    {
        var sprinkler = new StardewValley.Object { ItemId = "645", Name = "Iridium Sprinkler" };

        sprinkler.IsSprinkler().Should().BeTrue();
        List<Vector2> tiles = sprinkler.GetSprinklerTiles();
        tiles.Should().HaveCount(25);
        string offsets = ContentDataQuery.DescribeSprinklerOffsets(tiles, sprinkler.TileLocation);
        offsets.Length.Should().BeLessOrEqualTo(256);
        offsets.Split(';').Should().HaveCount(25);
        offsets.Should().StartWith("-2,-2;-1,-2;0,-2;1,-2;2,-2;-2,-1;", "the compact string is row-major and complete");
    }

    [Fact]
    public void AScarecrowPublishesItsRadiusOnly()
    {
        var obj = new GeometryProbeObject { IsScarecrowValue = true, CrowRadius = 17 };
        Dictionary<string, object?> fields = new(StringComparer.Ordinal);

        ContentDataQuery.AddObjectGeometryFields(fields, obj);

        fields.Should().ContainSingle().Which.Should().Be(new KeyValuePair<string, object?>("scarecrowRadius", 17));
    }

    [Fact]
    public void AnOrdinaryObjectAddsNoGeometryFields()
    {
        var obj = new GeometryProbeObject();
        Dictionary<string, object?> fields = new(StringComparer.Ordinal) { ["name"] = "Wood" };

        ContentDataQuery.AddObjectGeometryFields(fields, obj);

        fields.Should().ContainSingle().Which.Key.Should().Be("name");
    }

    [Fact]
    public void AnOrdinaryObjectRowHasNoGeometryFields()
    {
        BridgeDataQueryRow row = ContentDataQuery.ObjectRow("388", new ObjectData { Name = "Wood", DisplayName = "Wood" });

        row.Fields.Keys.Should().NotContain(key =>
            key.StartsWith("sprinkler", StringComparison.Ordinal) || string.Equals(key, "scarecrowRadius", StringComparison.Ordinal));
    }

    private sealed class GeometryProbeObject : StardewValley.Object
    {
        public bool IsSprinklerValue { get; init; }
        public bool IsScarecrowValue { get; init; }
        public int BaseRadius { get; init; }
        public int ModifiedRadius { get; init; }
        public int CrowRadius { get; init; }
        public List<Vector2> SprinklerTiles { get; init; } = new();

        public override bool IsSprinkler() => IsSprinklerValue;
        public override bool IsScarecrow() => IsScarecrowValue;
        public override int GetBaseRadiusForSprinkler() => BaseRadius;
        public override int GetModifiedRadiusForSprinkler() => ModifiedRadius;
        public override List<Vector2> GetSprinklerTiles() => SprinklerTiles;
        public override int GetRadiusForScarecrow() => CrowRadius;
    }
}
