using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using Xunit;
using Xunit.Abstractions;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A MACHINE ACTION'S TARGET IDENTITY IS THE BODY'S, and a caller that sends one anyway is answered with both sides.
///
/// <para>
/// `machine_load` and `machine_collect_output` declare `expectedTargetId` as resolved at execution
/// (`FarmhandActionDefinitions.MachineLoad` and its collect sibling), because the identity is a pure function of
/// `(location, x, y, qualifiedItemId)` - the tile she names - and `stardew_observe({ tiles })` publishes `x`/`y` with no
/// `machineTargets` id to copy. Measured `multiplayer-loop-de5fe8ed`: a script that had to carry the id compiled to
/// nothing and the turn ended in `plan_script_empty_no_builder_call`.
/// </para>
///
/// <para>
/// THE THREE FACTS HERE ARE ONE, read off receipts the machine bodies returned: a request that names only the tile is
/// admitted and the BODY mints the identity it acted on (the receipt says which half answered, `targetId_source`); an id
/// that disagrees with the tile is refused with `expected=` and `found=` both printed; and that refusal is a RECEIPT - a
/// terminal the ledger replays for the same request, with the remedy clause a caller acts on - rather than a silent
/// `false`.
/// </para>
///
/// <para>
/// THE WORLD IS THE INSTALLED GAME'S OWN CONTENT. `Object.GetMachineData` is `DataLoader.Machines(Game1.content)`
/// (Object.cs:6046) and `GameLocation.checkAction` resolves the tile's object through `ItemRegistry`
/// (GameLocation.cs:7726), so the fixture installs the content manager and the six item tables those two read through
/// the engine's own `DataLoader`, then registers the engine's own item types. Nothing here restates a `Data/Machines`
/// row: the Keg's acceptance is the shipped one.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class MachineTargetResolvedAtExecutionTests
{
    private const string KegItemId = "(BC)12";

    private const string FurnaceItemId = "(BC)13";

    private const string CoffeeBeanItemId = "(O)433";

    private const string CopperOreItemId = "(O)378";

    private const string WineItemId = "(O)348";

    private const int ActorX = 2;

    private const int ActorY = 2;

    private const int MachineX = 3;

    private const int MachineY = 2;

    /// <summary>An id shaped like a published one and naming no machine on this map.</summary>
    private const string AbsentTargetId = "machine_0000000000000000";

    private readonly ITestOutputHelper output;

    public MachineTargetResolvedAtExecutionTests(ITestOutputHelper output) => this.output = output;

    /// <summary>
    /// (a) THE IDENTITY THE REQUEST LEFT OUT IS THE BODY'S, and the receipt says so.
    ///
    /// <para>
    /// `machine_collect_output` with `{x, y}` alone against a ready Keg: the gate mints the machine's own id from the live
    /// tile, the native collect runs, and the success receipt names that id beside the half that answered for it. Red
    /// before this unit: the receipt read `target=;` - an empty identity on a success, which says nothing about which
    /// machine was emptied.
    /// </para>
    /// </summary>
    [Fact]
    public void ACollectThatNamesOnlyTheTileReportstheIdentityTheBodyMinted()
    {
        using MachineWorld world = MachineWorld.Create();
        string minted = world.MachineTargetId();

        LocalExecutionReceipt receipt = world.Manager("machine_collect_output")
            .RequestLocalCollectMachineOutput("machine_collect_unnamed", MachineX, MachineY, string.Empty, world.Deadline());

        this.output.WriteLine($"collect receipt: {receipt.State}/{receipt.ReasonCode} {receipt.Evidence}");
        receipt.State.Should().Be(
            ExecutionState.Succeeded,
            $"the Keg is ready and the actor is beside it, so the collect is the machine's own (evidence: {receipt.Evidence})");
        receipt.ReasonCode.Should().Be("machine_output_collected");
        receipt.Evidence.Should().Contain($"target={minted}",
            "the receipt names the identity the body minted from the live tile, not the empty argument it was sent");
        receipt.Evidence.Should().Contain("targetId_source=resolved_at_execution",
            "and which half answered for it, so a resolved identity is never read as a stale copy the caller supplied");
        receipt.Evidence.Should().Contain("targetId_kind=machineTargets",
            "and the family that identity belongs to, read from the action's own declared target family");
        world.Carried(WineItemId).Should().Be(1, "the output the Keg held is in the pack, so the collect really ran");
    }

    /// <summary>
    /// (a) THE SAME FACT ON `machine_load`, whose native path is not reachable in a process with no graphics device: the
    /// load a Keg does not take is refused by the machine's own data, and the receipt still names the identity the body
    /// minted - so an omitted id is answered by the tile rather than by a guard that would have refused the request.
    ///
    /// <para>
    /// The refusal is `machine_load_unsupported_input` from `Object.performObjectDropInAction(probe: true)`, the shipped
    /// admission of the shipped `(BC)12` row; copper ore is not one of its inputs.
    /// </para>
    /// </summary>
    [Fact]
    public void ALoadThatNamesOnlyTheTileReportstheIdentityTheBodyMinted()
    {
        using MachineWorld world = MachineWorld.CreateIdle();
        world.PutInPack(CopperOreItemId, 5);
        string minted = world.MachineTargetId();

        LocalExecutionReceipt receipt = world.Manager("machine_load")
            .RequestLocalLoadMachineInput("machine_load_unnamed", 0, MachineX, MachineY, CopperOreItemId, string.Empty, world.Deadline());

        this.output.WriteLine($"load receipt: {receipt.State}/{receipt.ReasonCode} {receipt.Evidence}");
        receipt.State.Should().Be(ExecutionState.Rejected, "a Keg does not take copper ore, and the machine's own data says so");
        receipt.ReasonCode.Should().Be(
            "machine_load_unsupported_input",
            $"the omitted id is admitted - the refusal is about the INPUT, not about a target nobody named (evidence: {receipt.Evidence})");
        receipt.Evidence.Should().Contain($"target={minted}",
            "the receipt names the identity the body minted, so the caller learns which machine answered without another read");
        receipt.Evidence.Should().Contain("targetId_source=resolved_at_execution");
        receipt.Evidence.Should().Contain("targetId_kind=machineTargets");
    }

    /// <summary>
    /// (b) AN ID THAT DISAGREES WITH THE TILE IS REFUSED WITH BOTH SIDES NAMED - the caller's claim and what the tile
    /// holds now - for the loading half.
    /// </summary>
    [Fact]
    public void ALoadThatNamesTheWrongMachineIsRefusedWithBothIdentities()
    {
        using MachineWorld world = MachineWorld.Create();
        world.PutInPack(CoffeeBeanItemId, 5);
        string live = world.MachineTargetId();

        LocalExecutionReceipt receipt = world.Manager("machine_load")
            .RequestLocalLoadMachineInput("machine_load_stale_id", 0, MachineX, MachineY, CoffeeBeanItemId, AbsentTargetId, world.Deadline());

        this.output.WriteLine($"load refusal: {receipt.State}/{receipt.ReasonCode} {receipt.Evidence}");
        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("machine_load_target_changed", "the tile holds a different machine from the one the caller named");
        receipt.Evidence.Should().Contain($"expected={AbsentTargetId}", "the identity the caller claimed");
        receipt.Evidence.Should().Contain($"found={live}", "and the identity the tile holds now, so the two are comparable without a second read");
    }

    /// <summary>
    /// (b) The same two-sided refusal for the collecting half, so neither action can silently accept a stale identity.
    /// </summary>
    [Fact]
    public void ACollectThatNamesTheWrongMachineIsRefusedWithBothIdentities()
    {
        using MachineWorld world = MachineWorld.Create();
        string live = world.MachineTargetId();

        LocalExecutionReceipt receipt = world.Manager("machine_collect_output")
            .RequestLocalCollectMachineOutput("machine_collect_stale_id", MachineX, MachineY, AbsentTargetId, world.Deadline());

        this.output.WriteLine($"collect refusal: {receipt.State}/{receipt.ReasonCode} {receipt.Evidence}");
        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("machine_collect_target_changed");
        receipt.Evidence.Should().Contain($"expected={AbsentTargetId}");
        receipt.Evidence.Should().Contain($"found={live}");
        world.Carried(WineItemId).Should().Be(0, "a refused collect empties nothing");
    }

    /// <summary>
    /// (c) THE REFUSAL IS A RECEIPT, NOT A SILENT `false`: the same request asked twice is answered from the ledger with
    /// the same terminal, and that terminal carries the remedy clause every tile-target refusal owes - what the caller
    /// does next after "the thing you named is not there".
    /// </summary>
    [Fact]
    public void TheMismatchIsATerminalTheLedgerReplaysWithItsRemedy()
    {
        using MachineWorld world = MachineWorld.Create();
        world.PutInPack(CoffeeBeanItemId, 5);
        ExecutionManager manager = world.Manager("machine_load");

        LocalExecutionReceipt first = manager.RequestLocalLoadMachineInput(
            "machine_load_replayed", 0, MachineX, MachineY, CoffeeBeanItemId, AbsentTargetId, world.Deadline());
        LocalExecutionReceipt replay = manager.RequestLocalLoadMachineInput(
            "machine_load_replayed", 0, MachineX, MachineY, CoffeeBeanItemId, AbsentTargetId, world.Deadline());

        this.output.WriteLine($"replayed: {first.State}/{first.ReasonCode} {first.Evidence}");
        replay.Should().Be(first, "the terminal is remembered by request id, so a retry reads the same answer rather than a second attempt");
        first.Evidence.Should().Contain("remedy=reobserve_the_target_family",
            "and it says what to do about it, which is the one next step a stale identity has");
        first.ExecutionId.Should().Be(replay.ExecutionId, "one request, one execution, whichever half answered");
    }

    /// <summary>
    /// One headless world with the installed game's own machine data and item tables, a Keg at
    /// <c>(3, 2)</c>, and the probe actor standing beside it.
    ///
    /// <para>
    /// THE CONTENT MANAGER IS THE INSTALLATION THE BUILD RESOLVED, read the way `FixtureWalkwaySouthDoorGateTests`
    /// reads `Data/Buildings`: the path comes from the assembly's own `StardewGamePath` metadata rather than a second
    /// literal, and the tables are the engine's own `DataLoader` output.
    /// </para>
    /// </summary>
    private sealed class MachineWorld : IDisposable
    {
        private readonly TargetFamilyWorld world;

        private readonly LocalizedContentManager content;

        private MachineWorld(TargetFamilyWorld world, LocalizedContentManager content, StardewValley.Object machine)
        {
            this.world = world;
            this.content = content;
            this.Machine = machine;
        }

        internal StardewValley.Object Machine { get; }

        /// <summary>A Keg holding a bottle of wine, ready to be emptied.</summary>
        internal static MachineWorld Create() => Build(readyToCollect: true);

        /// <summary>The same Keg with nothing in it, which is the state the machine's own data answers about an input.</summary>
        internal static MachineWorld CreateIdle() => Build(readyToCollect: false);

        /// <summary>An idle Furnace, whose Data/Machines row also consumes coal beside the copper ore trigger.</summary>
        internal static MachineWorld CreateFurnace() => Build(readyToCollect: false, machineId: FurnaceItemId, parentSheetIndex: 13);

        private static MachineWorld Build(bool readyToCollect, string machineId = KegItemId, int parentSheetIndex = 12)
        {
            TargetFamilyWorld world = TargetFamilyWorld.Create();
            LocalizedContentManager content = InstallContent();
            StardewValley.Object keg = PlaceMachine(world, machineId, parentSheetIndex);
            if (readyToCollect)
            {
                keg.heldObject.Value = ObjectOf(WineItemId, bigCraftable: false);
                keg.readyForHarvest.Value = true;
                keg.MinutesUntilReady = 0;
            }

            world.StandAt(ActorX, ActorY);
            return new MachineWorld(world, content, keg);
        }

        internal ExecutionManager Manager(string actionId) => this.world.NewExecutionManager(actionId);

        /// <summary>The identity the family publishes for this machine, read from the producer's own builder.</summary>
        internal string MachineTargetId() => ExecutionManager.BuildMachineTargetId(this.world.Farm, MachineX, MachineY, this.Machine.QualifiedItemId);

        internal void PutInPack(string qualifiedItemId, int stack) => this.world.PutInPackSlot(0, qualifiedItemId, stack);

        /// <summary>How many of one item the pack holds, read the way `machine_collect_output` reads it.</summary>
        internal int Carried(string qualifiedItemId) => this.world.Actor.Items
            .OfType<StardewValley.Object>()
            .Where(item => string.Equals(item.QualifiedItemId, qualifiedItemId, StringComparison.Ordinal))
            .Sum(item => item.Stack);

        internal long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;

        public void Dispose()
        {
            // THE ITEM TYPES ARE PROCESS STATE, so the fixture hands them back: a registry left behind outlives the data
            // tables this world restores, and the next class then resolves a display name through `RequireTypeDefinition`
            // over a `Game1.objectData` that is null again.
            if (ItemTypesAreRegistered()) ResetItemRegistry();
            this.content.Dispose();
            this.world.Dispose();
        }

        private static bool ItemTypesAreRegistered() => ItemRegistry.ItemTypes.Count > 0;

        private static void ResetItemRegistry()
        {
            ItemRegistry.ItemTypes.Clear();
            IdentifierLookup().Clear();
            ItemRegistry.ResetCache();
        }

        /// <summary>The engine's own private cache of type definitions by identifier, cleared beside the public list.</summary>
        private static System.Collections.IDictionary IdentifierLookup() =>
            (System.Collections.IDictionary)typeof(ItemRegistry)
                .GetField("IdentifierLookup", BindingFlags.NonPublic | BindingFlags.Static)!
                .GetValue(null)!;

        /// <summary>
        /// The engine's own machine, item and item-type tables, installed for the length of this world.
        ///
        /// <para>
        /// `Object.GetMachineData` reads `Data/Machines`, and `GameLocation.checkAction` resolves the tile's object
        /// through `ItemRegistry`, whose type definitions are registered once per process by `Game1`'s own startup -
        /// `ItemRegistry.RegisterItemTypes`, invoked here because a headless process never ran that startup. The guard
        /// is the engine's own list: a second registration throws, so the first fixture to build one world does it.
        /// </para>
        /// </summary>
        private static LocalizedContentManager InstallContent()
        {
            string gameRoot = DeclaredGamePath();
            string contentRoot = Path.Combine(gameRoot, "Content");
            Directory.Exists(contentRoot).Should().BeTrue(
                $"not_measured: the installation this project built against ({gameRoot}) has no Content directory, so no "
                + "Data/Machines row could be read");
            var content = new LocalizedContentManager(new NoServices(), contentRoot);
            SetStatic("content", content);
            SetStatic("objectData", DataLoader.Objects(content));
            SetStatic("bigCraftableData", DataLoader.BigCraftables(content));
            SetStatic("pantsData", DataLoader.Pants(content));
            SetStatic("shirtData", DataLoader.Shirts(content));
            SetStatic("toolData", DataLoader.Tools(content));
            SetStatic("weaponData", DataLoader.Weapons(content));
            if (ItemRegistry.ItemTypes.Count == 0)
                typeof(ItemRegistry).GetMethod("RegisterItemTypes", BindingFlags.NonPublic | BindingFlags.Static)!.Invoke(null, null);
            return content;
        }

        /// <summary>
        /// The shipped Keg: `(BC)12`, a big craftable of the engine's `Crafting` type, which is the branch
        /// `GameLocation.checkAction` performs a machine interaction through (GameLocation.cs:7758).
        ///
        /// <para>
        /// Built through the fixture's own object factory - an uninitialized instance whose NetFields it seeds, because
        /// `new Object(string)` resolves its row through `ItemRegistry` - with the identity the ENGINE derives: the item
        /// id and the big-craftable flag, so `QualifiedItemId` is `(BC)12` rather than a string this test typed.
        /// </para>
        /// </summary>
        private static StardewValley.Object PlaceMachine(TargetFamilyWorld world, string machineId, int parentSheetIndex)
        {
            StardewValley.Object keg = ObjectOf(machineId, bigCraftable: true);
            keg.Type = "Crafting";
            keg.ParentSheetIndex = parentSheetIndex;
            world.Farm.objects[new Vector2(MachineX, MachineY)] = keg;
            return keg;
        }

        private static StardewValley.Object ObjectOf(string qualifiedItemId, bool bigCraftable)
        {
            StardewValley.Object placed = TargetFamilyWorld.PlacedObject(qualifiedItemId, name: null, category: -9);
            placed.bigCraftable.Value = bigCraftable;
            // The engine derives the qualified id from the flag and the item id, so both are written in this order and
            // the `(BC)` prefix is the engine's answer rather than a literal.
            placed.ItemId = qualifiedItemId[(qualifiedItemId.IndexOf(')') + 1)..];
            return placed;
        }

        private static void SetStatic(string field, object value) =>
            typeof(Game1).GetField(field, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, value);

        /// <summary>The installation the build resolved, carried into the assembly as metadata by the test project.</summary>
        private static string DeclaredGamePath() =>
            typeof(MachineTargetResolvedAtExecutionTests).Assembly
                .GetCustomAttributes<AssemblyMetadataAttribute>()
                .FirstOrDefault(attribute => string.Equals(attribute.Key, GamePathMetadataKey, StringComparison.Ordinal))
                ?.Value
            ?? throw new InvalidOperationException($"the test project must declare {GamePathMetadataKey} metadata");

        private sealed class NoServices : IServiceProvider
        {
            public object? GetService(Type serviceType) => null;
        }
    }

    [Fact]
    public void AFurnaceRefusingCopperForWantOfCoalNamesTheCoalItAlsoNeeds()
    {
        using MachineWorld world = MachineWorld.CreateFurnace();
        world.PutInPack(CopperOreItemId, 5);

        LocalExecutionReceipt receipt = world.Manager("machine_load")
            .RequestLocalLoadMachineInput("machine_load_no_coal", 0, MachineX, MachineY, CopperOreItemId, string.Empty, world.Deadline());

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("machine_load_unsupported_input");
        receipt.Evidence.Should().Contain("accepts=", "the trigger input is still named");
        receipt.Evidence.Should().Contain("additional=", "the machine's own AdditionalConsumedItems are named beside the trigger input");
        receipt.Evidence.Should().Contain("382", "and the missing extra is the coal this furnace also consumes");
        receipt.Evidence.Should().Contain("missing=", "so the refusal names what the pack is short of");
    }

    private const string GamePathMetadataKey = "StardewGamePath";
}
