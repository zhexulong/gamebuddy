using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using StardewValley;
using StardewValley.GameData.Machines;
using StardewValley.Monsters;
using StardewValley.Objects;
using StardewValley.Objects.Trinkets;
using Netcode;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// ONE RUNNER AROUND THE REAL EXECUTION MANAGER: a fixture may arrange the world, but every tick, receipt,
/// postcondition and settlement is the production code's.
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
internal sealed class ActionRunnerHarness : IDisposable
{
    private static readonly GameTime Frame = new(TimeSpan.Zero, TimeSpan.FromMilliseconds(16));

    private readonly TargetFamilyWorld world;

    private readonly LocalizedContentManager? content;

    private readonly LocalizedContentManager? contentOwner;

    private readonly bool registeredItemTypes;

    private ActionRunnerHarness(
        TargetFamilyWorld world,
        LocalizedContentManager? content,
        LocalizedContentManager? contentOwner,
        bool registeredItemTypes)
    {
        this.world = world;
        this.content = content;
        this.contentOwner = contentOwner;
        this.registeredItemTypes = registeredItemTypes;
    }

    internal TargetFamilyWorld World => this.world;

    internal GameLocation Farm => this.world.Farm;

    internal Farmer Actor => this.world.Actor;

    internal static ActionRunnerHarness Create(bool withContent = false)
    {
        TargetFamilyWorld world = TargetFamilyWorld.Create();
        if (!withContent) return new ActionRunnerHarness(world, null, null, false);
        try
        {
            (LocalizedContentManager content, LocalizedContentManager owner, bool registered) = InstallContent();
            return new ActionRunnerHarness(world, content, owner, registered);
        }
        catch
        {
            world.Dispose();
            throw;
        }
    }

    internal ExecutionManager Manager(params string[] actionIds) => this.world.NewExecutionManager(actionIds);

    internal long Deadline(int milliseconds = 30_000) =>
        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + milliseconds;

    /// <summary>Runs the engine animation and the manager tick together until the request reaches a terminal.</summary>
    internal ActionRunnerRun RunUntilSettled(ExecutionManager manager, string requestId, int limit = 600)
    {
        var ticks = new List<ActionRunnerTick>();
        ActionRunnerTick? last = null;

        void Observe(int frame)
        {
            if (!manager.TryGetReceipt(requestId, out LocalExecutionReceipt receipt)) return;
            var sample = new ActionRunnerTick(
                frame,
                receipt.ActionId,
                receipt.State.ToString(),
                receipt.ReasonCode,
                receipt.Evidence);
            if (last is null
                || last.ActionId != sample.ActionId
                || last.State != sample.State
                || last.ReasonCode != sample.ReasonCode
                || last.Evidence != sample.Evidence)
            {
                ticks.Add(sample);
                last = sample;
            }
        }

        Observe(0);
        if (TryTerminal(manager, requestId, out LocalExecutionReceipt? terminal))
            return new ActionRunnerRun(0, terminal, ticks);

        for (int frame = 1; frame <= limit; frame++)
        {
            Tick(manager);
            Observe(frame);
            if (TryTerminal(manager, requestId, out terminal))
                return new ActionRunnerRun(frame, terminal, ticks);
        }

        return new ActionRunnerRun(limit, null, ticks);
    }

    /// <summary>Advances one real engine animation frame and one manager tick.</summary>
    internal void Tick(ExecutionManager manager)
    {
        Game1.player.FarmerSprite.checkForSingleAnimation(Frame);
        manager.Update();
    }

    internal int Advance(ExecutionManager manager, int frames)
    {
        for (int frame = 0; frame < frames; frame++) Tick(manager);
        return frames;
    }

    internal StardewValley.Object PlaceFurnace(int x, int y)
    {
        StardewValley.Object furnace = TargetFamilyWorld.PlacedObject("(BC)13", name: null, category: -9);
        furnace.bigCraftable.Value = true;
        furnace.Type = "Crafting";
        furnace.ParentSheetIndex = 13;
        furnace.ItemId = "13";
        this.Farm.objects[new Vector2(x, y)] = furnace;
        return furnace;
    }

    internal void PutInPackSlot(int slot, string qualifiedItemId, int stack)
    {
        StardewValley.Object item = TargetFamilyWorld.PlacedObject(qualifiedItemId, name: null, category: 0);
        item.Stack = stack;
        this.Actor.Items[slot] = item;
    }

    internal IReadOnlyList<Monster> Monsters => this.Farm.characters.OfType<Monster>().ToList();

    internal GreenSlime SpawnGreenSlime(int tileX, int tileY, int mineLevel = 1)
    {
        var slime = new GreenSlime(new Vector2(tileX * 64 + 8, tileY * 64 + 8), mineLevel);
        slime.currentLocation = this.Farm;
        this.Farm.characters.Add(slime);
        return slime;
    }

    internal void SetRandomSeed(int seed)
    {
        Game1.random = new Random(seed);
        Game1.recentMultiplayerRandom = new Random(seed);
    }

    internal void PrepareActorForDamage(int health = 100)
    {
        this.Actor.health = health;
        this.Actor.maxHealth = health;
        this.Actor.temporarilyInvincible = false;
        this.Actor.buffs.SetOwner(this.Actor);
        if (Game1.buffsDisplay is null)
        {
            var display = (StardewValley.Menus.BuffsDisplay)FormatterServices.GetUninitializedObject(typeof(StardewValley.Menus.BuffsDisplay));
            SetField(display, "updatedIDs", new HashSet<string>());
            typeof(Game1).GetField("buffsDisplay", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)!
                .SetValue(null, display);
        }
        if (this.Actor.trinketItems is null) SetField(this.Actor, "trinketItems", new NetList<Trinket, NetRef<Trinket>>());
        if (this.Actor.leftRing is null) SetField(this.Actor, "leftRing", new NetRef<Ring>());
        if (this.Actor.rightRing is null) SetField(this.Actor, "rightRing", new NetRef<Ring>());
        Game1.eventUp = false;
        Game1.fadeToBlack = false;
    }

    internal int ApplyContactDamage()
    {
        int before = this.Actor.health;
        typeof(Farmer)
            .GetMethod("checkDamage", BindingFlags.Instance | BindingFlags.NonPublic)!
            .Invoke(this.Actor, new object[] { this.Farm });
        return before - this.Actor.health;
    }

    internal void TickMonsters()
    {
        foreach (Monster monster in this.Farm.characters.OfType<Monster>().ToList())
            monster.update(Frame, this.Farm);
    }

    private static void SetField(object target, string name, object value) =>
        target.GetType()
            .GetField(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(target, value);

    private static bool TryTerminal(
        ExecutionManager manager,
        string requestId,
        out LocalExecutionReceipt? terminal)
    {
        if (manager.TryGetReceipt(requestId, out LocalExecutionReceipt receipt)
            && receipt.State != ExecutionState.Accepted)
        {
            terminal = receipt;
            return true;
        }

        terminal = null;
        return false;
    }

    private static (LocalizedContentManager Content, LocalizedContentManager Owner, bool Registered) InstallContent()
    {
        string gameRoot = DeclaredGamePath();
        string contentRoot = Path.Combine(gameRoot, "Content");
        if (!Directory.Exists(contentRoot))
            throw new InvalidOperationException($"content directory absent at {contentRoot}");
        var owner = new LocalizedContentManager(new NoServices(), contentRoot);
        var content = new DataOnlyContentManager(owner, contentRoot);
        SetStatic("content", content);
        SetStatic("objectData", DataLoader.Objects(content));
        SetStatic("bigCraftableData", DataLoader.BigCraftables(content));
        SetStatic("pantsData", DataLoader.Pants(content));
        SetStatic("shirtData", DataLoader.Shirts(content));
        SetStatic("toolData", DataLoader.Tools(content));
        SetStatic("weaponData", DataLoader.Weapons(content));
        SetStatic("cropData", DataLoader.Crops(content));
        bool registered = false;
        if (ItemRegistry.ItemTypes.Count == 0)
        {
            typeof(ItemRegistry)
                .GetMethod("RegisterItemTypes", BindingFlags.NonPublic | BindingFlags.Static)!
                .Invoke(null, null);
            registered = true;
        }

        return (content, owner, registered);
    }

    private static void SetStatic(string field, object value) =>
        typeof(Game1)
            .GetField(field, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)!
            .SetValue(null, value);

    private static string DeclaredGamePath() =>
        typeof(ActionRunnerHarness).Assembly
            .GetCustomAttributes<AssemblyMetadataAttribute>()
            .FirstOrDefault(attribute => string.Equals(attribute.Key, "StardewGamePath", StringComparison.Ordinal))
            ?.Value
        ?? throw new InvalidOperationException("the test project must declare StardewGamePath metadata");

    public void Dispose()
    {
        if (this.registeredItemTypes && ItemRegistry.ItemTypes.Count > 0)
        {
            ItemRegistry.ItemTypes.Clear();
            ((System.Collections.IDictionary)typeof(ItemRegistry)
                .GetField("IdentifierLookup", BindingFlags.NonPublic | BindingFlags.Static)!
                .GetValue(null)!)
                .Clear();
            ItemRegistry.ResetCache();
        }

        this.content?.Dispose();
        this.contentOwner?.Dispose();
        this.world.Dispose();
    }

    private sealed class DataOnlyContentManager : LocalizedContentManager
    {
        private readonly LocalizedContentManager source;

        internal DataOnlyContentManager(LocalizedContentManager source, string contentRoot)
            : base(new NoServices(), contentRoot)
        {
            this.source = source;
        }

        public override bool DoesAssetExist<T>(string assetName) =>
            typeof(T) == typeof(Texture2D) ? false : this.source.DoesAssetExist<T>(assetName);

        public override T Load<T>(string assetName) =>
            typeof(T) == typeof(Texture2D) ? default! : this.source.Load<T>(assetName);

        public override T Load<T>(string assetName, LanguageCode language) =>
            typeof(T) == typeof(Texture2D) ? default! : this.source.Load<T>(assetName, language);
    }

    private sealed class NoServices : IServiceProvider
    {
        public object? GetService(Type serviceType) => null;
    }
}

internal sealed record ActionRunnerTick(
    int Frame,
    string? ActionId,
    string State,
    string ReasonCode,
    string? Evidence);

internal sealed record ActionRunnerRun(
    int Frames,
    LocalExecutionReceipt? Terminal,
    IReadOnlyList<ActionRunnerTick> Ticks);
