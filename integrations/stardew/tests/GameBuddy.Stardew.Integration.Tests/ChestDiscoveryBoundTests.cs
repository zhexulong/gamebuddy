using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using Netcode;
using StardewValley;
using StardewValley.Network;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Pins the bridge-v1 64-item ceiling on <see cref="FarmhandTargetDiscovery.DiscoverChestStates"/>.
/// Without a matching C# slice cap, 65+ chests inside discovery radius closed the transport on schema validation.
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class ChestDiscoveryBoundTests
{
    [Fact]
    public void DiscoverChestStatesCapsPublishedRowsAtBridgeMaxItemsNearestFirst()
    {
        using ChestWorld world = new();
        for (int row = 0; row < 65; row++)
            world.PlaceChest(4 + row % 9, 4 + row / 9);
        world.PlaceChest(14, 14);

        IReadOnlyList<BridgeChestState> published = FarmhandTargetDiscovery.DiscoverChestStates(world.Actor);

        published.Should().HaveCount(64);
        published.Should().NotContain(chest => chest.X == 14 && chest.Y == 14);
    }

    private sealed class ChestWorld : IDisposable
    {
        private readonly Game1? gameBefore = Game1.game1;
        private readonly object? worldStateBefore = WorldStateField.GetValue(null);
        private readonly Farmer? playerBefore = (Farmer?)PlayerField.GetValue(null);
        private readonly GameLocation location;

        internal ChestWorld()
        {
            if (Game1.game1 is null)
                Game1.game1 = (Game1)FormatterServices.GetUninitializedObject(typeof(Game1));
            var root = (NetRoot<NetWorldState>)FormatterServices.GetUninitializedObject(typeof(NetRoot<NetWorldState>));
            root.Value = new NetWorldState();
            WorldStateField.SetValue(null, root);

            var map = new xTile.Map();
            map.AddLayer(new xTile.Layers.Layer("Back", map, new xTile.Dimensions.Size(32, 32), new xTile.Dimensions.Size(64, 64)));
            this.location = new GameLocation { map = map };
            typeof(GameLocation).GetField("name", BindingFlags.Public | BindingFlags.Instance)!
                .SetValue(this.location, new NetString("ProbeFarm"));

            var sprite = (FarmerSprite)FormatterServices.GetUninitializedObject(typeof(FarmerSprite));
            SetField(sprite, "spriteWidth", new NetInt(16));
            SetField(sprite, "spriteHeight", new NetInt(32));
            SetField(sprite, "tempSpriteHeight", -1);

            var actor = (Farmer)FormatterServices.GetUninitializedObject(typeof(Farmer));
            SetField(actor, "uniqueMultiplayerID", new NetLong(1001));
            SetField(actor, "position", new NetPosition());
            SetField(actor, "currentLocationRef", new NetLocationRef());
            SetField(actor, "netMount", new NetRef<StardewValley.Characters.Horse>());
            SetField(actor, "sprite", new NetRef<AnimatedSprite> { Value = sprite });
            actor.position.Set(new Vector2(8 * 64 + 8, 8 * 64));
            actor.currentLocation = this.location;
            PlayerField.SetValue(null, actor);
            this.Actor = actor;
        }

        internal Farmer Actor { get; }

        internal void PlaceChest(int x, int y)
        {
            var chest = new StardewValley.Objects.Chest();
            chest.playerChest.Value = true;
            chest.globalInventoryId.Value = null;
            chest.ItemId = "130";
            chest.TileLocation = new Vector2(x, y);
            this.location.objects[new Vector2(x, y)] = chest;
        }

        public void Dispose()
        {
            Game1.game1 = this.gameBefore;
            WorldStateField.SetValue(null, this.worldStateBefore);
            PlayerField.SetValue(null, this.playerBefore);
        }

        private static readonly FieldInfo WorldStateField =
            typeof(Game1).GetField("netWorldState", BindingFlags.Public | BindingFlags.Static)!;

        private static readonly FieldInfo PlayerField =
            typeof(Game1).GetField("_player", BindingFlags.NonPublic | BindingFlags.Static)!;

        private static void SetField(object target, string name, object value)
        {
            for (Type? t = target.GetType(); t is not null; t = t.BaseType)
            {
                FieldInfo? field = t.GetField(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                if (field is null) continue;
                field.SetValue(target, value);
                return;
            }
            throw new MissingFieldException(target.GetType().FullName, name);
        }
    }
}
