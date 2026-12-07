using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Handlers;
using Microsoft.Xna.Framework;
using Netcode;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Network;
using StardewValley.Objects;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// <c>rotate_furniture</c>: turning a piece of furniture that is ALREADY standing in the room, through the
/// piece's own <c>Furniture.rotate()</c> (Furniture.cs:1153-1162) and its bookkeeping
/// <c>updateRotation()</c> (:1164-1242), with the rotated footprint admitted by the game's own
/// <c>Furniture.canBePlacedHere</c> (:1331-1406).
///
/// <para>
/// THE CASE THAT DECIDES THE ACTION is a piece whose rotation changes the tiles it covers. A non-square
/// piece swaps its bounding box's width and height on the odd rotations (Furniture.cs:1182-1198), so a turn
/// can land the piece on a neighbour. The native <c>rotate()</c> does not look; it is the placement
/// PREVIEW's writer (<c>Game1.cs:11401-11409</c>), and the game never rotates placed furniture at all. So
/// the caller owns the occupancy question, and a turn that does not fit is put BACK rather than left
/// overlapping - which is what <c>OccupiedFootprintPutsTheRotationBackAndRefusesByName</c> drives.
/// </para>
///
/// <para>
/// The world here is the harness shape <c>MovePlacedFurnitureActionTests</c> established: an uninitialized
/// <c>Game1</c>, a real map-backed <see cref="GameLocation"/>, a real <see cref="Farmer"/> whose NetFields
/// are seeded because a save never loaded, and real <see cref="Furniture"/> instances in the location's own
/// furniture collection. Every case drives the PRODUCTION request path; nothing re-implements it.
/// </para>
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: one pin here asserts on repository source text because the ordering it
// protects (validate, then turn, then probe, then revert) is an order rather than an outcome, while the rest
// of the class calls the production request path against a real world.
[Collection(HeadlessGameWorld.Collection)]
public sealed class RotateFurnitureActionTests
{
    private const string ActionId = "rotate_furniture";
    private const string FurnitureItemId = "(F)0";
    private const string HandlerFile = "farmhandexecutioncontroller.furnituredecorationactions.cs";

    [Fact]
    public void Catalog_RegistersTheFurnitureRotationWithItsTileAndTargetAndNoSlot()
    {
        FarmhandActionRegistration registration = FarmhandActionCatalog.Registrations
            .Single(candidate => candidate.ActionId == ActionId);

        registration.FamilyId.Should().Be("buildings_farm_management");
        registration.Kind.Should().Be(FarmhandOperationKind.Execution);
        registration.HandlerGroup.Should().Be(FarmhandActionHandlerGroup.ResourceTools);
        // Not a restated rung: `ComputeEnabledActions` is the one place that decides which rungs reach the Agent
        // (`ModConfig.EnabledActionSet`), so a demotion fails here without a second copy of the promotion fact.
        ActionPolicyEngine.ComputeEnabledActions(new ActionPolicyOptions())
            .Should().Contain(ActionId, "a promoted action is on the Agent surface with no opt-in");
        registration.Descriptor!.Arguments.Select(argument => argument.Name)
            .Should().Equal(
                new[] { "x", "y", "expectedTargetId" },
                "no slot is involved: turning a placed piece consumes no item and swings no tool");
        registration.Descriptor.Postcondition.Should().Be("furniture_rotated");
        registration.Descriptor.NativeBinding.Should().Be("Furniture.rotate");
        registration.Descriptor.TargetFamily.Should().Be("worldObjectTargets");
        registration.Descriptor.Effect.Should().Be("write");
    }

    /// <summary>
    /// Two vocabularies for one fact drift silently: the parser's argument list decides what an inbound request
    /// may carry, the descriptor decides what the acceptance layer demands, and a request refused by the parser
    /// never reaches a handler.
    /// </summary>
    [Fact]
    public void Wire_AndCatalogDeclareTheSameArgumentNames()
    {
        FarmhandActionDescriptor descriptor = FarmhandActionCatalog.Registrations
            .Single(candidate => candidate.ActionId == ActionId).Descriptor!;

        BridgeProtocol.ExecutionArgumentProperties(ActionId).Should().NotBeNull();
        BridgeProtocol.ExecutionArgumentProperties(ActionId)!
            .OrderBy(name => name, StringComparer.Ordinal)
            .Should().Equal(descriptor.Arguments.Select(argument => argument.Name).OrderBy(name => name, StringComparer.Ordinal));
    }

    [Fact]
    public void Handler_RoutesTheFurnitureRotationToItsExecutionBody()
    {
        using var world = FurnitureRotationWorld.Create();
        world.PlaceFurniture(x: 2, y: 2, rotations: 4);
        world.StandAt(2, 3);

        LocalExecutionReceipt receipt = world.DispatchThroughTheResourceToolHandler(2, 2);

        receipt.ReasonCode.Should().NotBe("unsupported_action", "the resource-tool handler must own this action id");
        receipt.ReasonCode.Should().NotBe("world_not_ready", "the harness must satisfy the actor guard, not hide behind it");
        (receipt.ReasonCode == "furniture_rotated" || receipt.ReasonCode.StartsWith("furniture_rotation", StringComparison.Ordinal))
            .Should().BeTrue($"the handler must reach this action's own body, not another action's: {receipt.ReasonCode}");
    }

    /// <summary>
    /// THE SUCCESS PATH, and the proof that the write is the engine's own: the piece's <c>currentRotation</c> read
    /// AFTER the call is the next value in its own cycle, and the footprint the engine derived from it is the one
    /// a 1x2 piece covers at an odd rotation.
    /// </summary>
    [Fact]
    public void RotationAdvancesThePiecesOwnCycleAndTheFootprintItDerives()
    {
        using var world = FurnitureRotationWorld.Create();
        Furniture piece = world.PlaceFurniture(x: 2, y: 2, rotations: 4);
        world.StandAt(2, 3);
        piece.currentRotation.Value.Should().Be(0);
        Vector2 stoodOn = piece.TileLocation;

        LocalExecutionReceipt receipt = world.Request(2, 2);

        receipt.State.Should().Be(ExecutionState.Succeeded, receipt.Evidence);
        receipt.ReasonCode.Should().Be("furniture_rotated");
        piece.currentRotation.Value.Should().Be(1, "a four-rotation piece steps by one (Furniture.cs:1157)");
        receipt.Evidence.Should().Contain("rotation_before=0");
        receipt.Evidence.Should().Contain("rotation_after=1");
        receipt.Evidence.Should().Contain("rotations=4");
        // The derived footprint moved, which is the fact that makes the occupancy probe meaningful: a 1x2 piece
        // covers two tiles going up and two tiles across at an odd rotation.
        receipt.Evidence.Should().Contain("footprint_before=2,2:1x2", receipt.Evidence);
        receipt.Evidence.Should().Contain("footprint_after=2,2:2x1", receipt.Evidence);
        receipt.Evidence.Should().Contain("placeable=true");
        world.Location.furniture.Should().ContainSingle().Which.Should().BeSameAs(piece);
        piece.TileLocation.Should().Be(stoodOn, "turning a piece does not move it");
    }

    /// <summary>
    /// THE CRITICAL CASE. The rotated footprint lands on the chair beside it, so the turn is undone: the piece must
    /// report the rotation it really has, the receipt must NOT claim success, and the reason must name the
    /// occupant rather than a generic "not placeable".
    /// </summary>
    [Fact]
    public void OccupiedFootprintPutsTheRotationBackAndRefusesByName()
    {
        using var world = FurnitureRotationWorld.Create();
        Furniture turned = world.PlaceFurniture(x: 2, y: 2, rotations: 4);
        Furniture neighbour = world.PlaceFurniture(x: 3, y: 2, rotations: 1);
        world.StandAt(2, 3);

        LocalExecutionReceipt receipt = world.Request(2, 2);

        receipt.State.Should().Be(ExecutionState.Rejected, "the world shows no turn, so nothing succeeded");
        receipt.ReasonCode.Should().Be("furniture_rotation_blocked_by_occupant");
        receipt.Evidence.Should().Contain("placeable=false");
        receipt.Evidence.Should().Contain("reverted=true");
        receipt.Evidence.Should().Contain($"furniture:{neighbour.QualifiedItemId}");
        turned.currentRotation.Value.Should().Be(0, "a refused turn leaves the piece as it stood");
        // The revert re-derives the footprint from the restored value, so the piece is back on its own two tiles.
        turned.GetBoundingBox().Should().Be(new Rectangle(2 * 64, 2 * 64, 64, 128));
        world.Location.furniture.Should().HaveCount(2, "the probe puts the piece back in the room's collection");
    }

    /// <summary>
    /// <c>rotate()</c> does NOTHING below two rotations (Furniture.cs:1155). Running it anyway would leave the
    /// receipt with a turn it could only report as uncertain, so the request is refused by name instead.
    /// </summary>
    [Fact]
    public void APieceTheEngineWillNotTurnIsRefusedByName()
    {
        using var world = FurnitureRotationWorld.Create();
        Furniture piece = world.PlaceFurniture(x: 2, y: 2, rotations: 1);
        world.StandAt(2, 3);

        LocalExecutionReceipt receipt = world.Request(2, 2);

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("furniture_rotation_unsupported");
        receipt.Evidence.Should().Contain("rotations=1");
        piece.currentRotation.Value.Should().Be(0);
    }

    [Fact]
    public void StaleTargetId_IsRefusedByNameAndLeavesThePieceStanding()
    {
        using var world = FurnitureRotationWorld.Create();
        Furniture piece = world.PlaceFurniture(x: 2, y: 2, rotations: 4);
        world.StandAt(2, 3);

        LocalExecutionReceipt receipt = world.Request(2, 2, expectedTargetId: "placed_furniture_0000000000000000");

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("furniture_rotation_target_changed");
        piece.currentRotation.Value.Should().Be(0);
        world.Location.furniture.Should().ContainSingle().Which.Should().BeSameAs(piece);
    }

    /// <summary>
    /// THE REQUEST ANSWERS A DISTANCE WITH A STEP. The reach is still the game's own furniture predicate
    /// (<c>Furniture.IsCloseEnoughToFarmer</c>, Furniture.cs:1295-1308), but the actor outside it is now sent to a tile
    /// beside the piece's footprint instead of being refused - which is the whole of what `round79` lost.
    /// </summary>
    [Fact]
    public void OutOfReach_WalksToATileBesideThePieceInsteadOfRefusing()
    {
        using var world = FurnitureRotationWorld.Create();
        Furniture piece = world.PlaceFurniture(x: 2, y: 2, rotations: 4);
        world.StandAt(14, 14);

        LocalExecutionReceipt receipt = world.Request(2, 2);

        receipt.State.Should().Be(ExecutionState.Accepted, "being far from a piece you can walk to is a walk, not a refusal");
        receipt.ReasonCode.Should().Be("accepted");
        receipt.Evidence.Should().Contain("approach=adjacent");
        receipt.Evidence.Should().Contain("anchor=2,2", "the anchor stays the tile the request named");
        receipt.Evidence.Should().Contain("reached=footprint", "the walk aims at a footprint tile, not at the anchor alone");
        receipt.Evidence.Should().Contain("stand_at=");
        piece.currentRotation.Value.Should().Be(0, "nothing is turned while the body is walking");
        world.ArmedApproach().ActionId.Should().Be(ActionId, "the snapshot must publish the real action id");
    }

    /// <summary>
    /// THE OTHER FACT, and it is a different one: the body is entered with the piece still outside its own 96 px box, so
    /// the engine's predicate is asked again at the moment of the write and its bound is printed. `approach=arrived` is
    /// what separates this from the request's own question - a walk that merely fell short is the shared leg's
    /// `target_out_of_reach`.
    /// </summary>
    [Fact]
    public void TheArrival_RefusesByNameWhenTheBodyDidNotReachThePiece()
    {
        using var world = FurnitureRotationWorld.Create();
        Furniture piece = world.PlaceFurniture(x: 2, y: 2, rotations: 4);
        world.StandAt(14, 14);
        world.Request(2, 2).State.Should().Be(ExecutionState.Accepted);

        LocalExecutionReceipt arrival = world.RunArrival();

        arrival.State.Should().Be(ExecutionState.Rejected);
        arrival.ReasonCode.Should().Be("furniture_rotation_out_of_range");
        arrival.Evidence.Should().Contain("approach=arrived");
        arrival.Evidence.Should().Contain("reach_inflate_px=96", "the bound the predicate inflates the footprint by");
        arrival.Evidence.Should().Contain("reach_box=", "the rectangle the actor's standing pixel was tested against");
        arrival.Evidence.Should().Contain("actor_standing_pixel=", "the other side of the comparison");
        arrival.Evidence.Should().Contain("furniture_reach");
        piece.currentRotation.Value.Should().Be(0, "an arrival that never reached the piece turns nothing");
    }

    /// <summary>
    /// THE ONE CASE A REFUSAL IS HONEST, kept as a NAMED one. A piece whose every adjacent tile the body may not stop on has
    /// no walk to make, so the shared leg refuses <c>no_reachable_approach:&lt;x&gt;:&lt;y&gt;</c> and says which
    /// impossibility it is (<c>standable_neighbour=none</c>) - it does not answer with a distance and does not fall silent.
    /// Before this unit the same fact came out as <c>stand_at=none;next_steps=none</c> appended to a pixel box; the name is
    /// now the approach leg's, which is the one place that knows why no tile could be taken.
    /// </summary>
    [Fact]
    public void APieceWithNowhereToStand_RefusesByNameInsteadOfWalkingOrFallingSilent()
    {
        using var world = FurnitureRotationWorld.Create();
        Furniture piece = world.PlaceFurniture(x: 2, y: 2, rotations: 4);
        world.StandAt(14, 14);
        world.BufferEveryNeighbourOf(piece);

        LocalExecutionReceipt receipt = world.Request(2, 2);

        receipt.State.Should().Be(ExecutionState.Rejected, "with nowhere to stand there is no walk to dispatch");
        // THE NAME IS THE SHARED LEG'S, and it has two for this shape: the placement's own
        // `no_reachable_approach:<x>:<y>`, or `no_cuttable_blocker:<kind>` when the refusal could also say what stands on
        // the rim of her own pocket. Both mean "no walk was dispatched"; this test owns the fact that one of them is
        // published instead of silence.
        receipt.ReasonCode.Should().MatchRegex(
            "^(no_reachable_approach:[0-9]+:[0-9]+|no_cuttable_blocker:[a-z_]+)$",
            "a piece with nowhere to stand is refused by the leg's own name, never silently");
        receipt.Evidence.Should().Contain("standable_neighbour=none", "geometry, not a wall")
            .And.Contain("standable_tiles=0", "and the count says the same thing in numbers");
        receipt.Hint.Should().Contain(
            "standable_neighbour=none",
            "a refusal whose evidence is withheld still carries this much into the node");
        piece.currentRotation.Value.Should().Be(0, "a refusal turns nothing");
    }

    [Fact]
    public void AnEmptyTile_IsRefusedByName()
    {
        using var world = FurnitureRotationWorld.Create();
        world.StandAt(2, 3);

        LocalExecutionReceipt receipt = world.Request(2, 2);

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("furniture_rotation_target_not_found");
    }

    /// <summary>
    /// TWO PIECES, ONE ID: the identity is a hash of the location, the tile and the item, so two pieces of one item on one
    /// tile mint the SAME id for two pieces. This action used to resolve the tile's first piece and compare the id
    /// afterwards, which meant it turned a piece the caller never named whenever that collision existed. The collision is a
    /// defect in this Mod's identity, not in the request, so it is named and nothing turns.
    /// </summary>
    [Fact]
    public void TwoPiecesOnOneTileSharingOneId_IsNamedAsThisModsIdentityDefect()
    {
        using var world = FurnitureRotationWorld.Create();
        Furniture first = world.PlaceFurniture(x: 2, y: 2, rotations: 4);
        Furniture second = world.PlaceFurniture(x: 2, y: 2, rotations: 4);
        world.StandAt(2, 3);
        world.TargetIdAt(2, 2).Should().Be(
            ExecutionManager.BuildPlacedFurnitureTargetId(world.Location, 2, 2, second),
            "the fixture must reproduce the collision it is about: one id, two pieces");

        LocalExecutionReceipt receipt = world.Request(2, 2);

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("furniture_rotation_target_identity_ambiguous");
        receipt.Evidence.Should().Contain("matching_pieces=2", "the count IS the defect, so the receipt states it");
        first.currentRotation.Value.Should().Be(0, "an identity this Mod cannot resolve turns nothing");
        second.currentRotation.Value.Should().Be(0);
    }

    /// <summary>
    /// The ORDER the body must keep, pinned because it is an order and not an outcome: the proof of the piece (its
    /// identity and the engine's own rotation guard) lives in the shared describer both halves call, and inside the body
    /// the reach is admitted before the first mutation, the native turn runs before the occupancy probe, and the revert
    /// lives inside the not-placeable branch rather than after an unconditional success.
    /// </summary>
    [Fact]
    public void SourceShape_ValidatesFirstThenTurnsThenProbesThenReverts()
    {
        string source = File.ReadAllText(RepositoryFile("integrations", "stardew", HandlerFile));
        string describe = MethodBody(source, "private static bool TryDescribeTurnableFurniture(");
        string body = MethodBody(source, "private LocalExecutionReceipt ExecuteRotateFurniture(");

        int targetCheck = describe.IndexOf("furniture_rotation_target_changed", StringComparison.Ordinal);
        int unsupported = describe.IndexOf("furniture_rotation_unsupported", StringComparison.Ordinal);
        int reach = body.IndexOf("piece.IsCloseEnoughToFarmer(Game1.player)", StringComparison.Ordinal);
        int turn = body.IndexOf("piece.rotate();", StringComparison.Ordinal);
        int probe = body.IndexOf("piece.canBePlacedHere(location, placedTile)", StringComparison.Ordinal);
        // The revert also appears in the native-exception branch, which is EARLIER in the body; the pin is about the
        // one inside the not-placeable branch, so it is searched from the probe forward.
        int revert = body.IndexOf("RestoreFurnitureRotation(piece, rotationBefore)", probe, StringComparison.Ordinal);
        int blocked = body.IndexOf("\"furniture_rotation_blocked_by_occupant\"", StringComparison.Ordinal);

        foreach ((string step, int index) in new[]
                 {
                     ("target_changed", targetCheck),
                     ("unsupported", unsupported),
                     ("furniture_reach", reach),
                     ("rotate", turn),
                     ("canBePlacedHere", probe),
                     ("restore", revert),
                     ("blocked_by_occupant", blocked),
                 })
        {
            index.Should().BeGreaterThanOrEqualTo(0, $"{step} must exist in the body");
        }
        targetCheck.Should().BeLessThan(unsupported, "the id proves the piece before its own data is read");
        reach.Should().BeLessThan(turn, "no mutation may happen before the reach is admitted");
        turn.Should().BeLessThan(probe, "the footprint is judged AFTER the turn produced it");
        probe.Should().BeLessThan(blocked, "the engine answers before the refusal names a reason");
        revert.Should().BeGreaterThan(probe, "the revert belongs to the not-placeable branch");
        blocked.Should().BeGreaterThan(revert, "the refusal names the state the revert produced");
    }

    // -----------------------------------------------------------------------------------------------------------

    private static string RepositoryFile(params string[] relative)
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            DirectoryInfo? directory = new(start);
            for (int depth = 0; directory is not null && depth < 12; depth++, directory = directory.Parent)
            {
                string candidate = Path.Combine(directory.FullName, Path.Combine(relative));
                if (File.Exists(candidate)) return candidate;
            }
        }

        throw new FileNotFoundException($"repository path not found: {Path.Combine(relative)}");
    }

    private static string MethodBody(string source, string declaration)
    {
        int start = source.IndexOf(declaration, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"{declaration} must exist");

        int depth = 0;
        bool started = false;
        for (int index = start; index < source.Length; index++)
        {
            char character = source[index];
            if (character == '{')
            {
                depth++;
                started = true;
            }
            else if (character == '}')
            {
                depth--;
                if (started && depth == 0) return source[start..(index + 1)];
            }
        }

        throw new InvalidOperationException($"unbalanced body for {declaration}");
    }

    /// <summary>
    /// A real room with a real furniture collection and a real farmer, plus the <c>Game1</c> statics both the engine
    /// and <c>Context.IsWorldReady</c> dereference. Same shape as <c>MovePlacedFurnitureActionTests.FurnitureWorld</c>,
    /// with the three fields a ROTATION needs and a pickup does not: <c>furniture_type</c>, <c>rotations</c> and the
    /// default geometry <c>updateRotation</c> re-derives from.
    /// </summary>
    private sealed class FurnitureRotationWorld : IDisposable
    {
        private const long ActorId = 1001;
        private const int PackCapacity = 36;

        private static readonly FieldInfo WorldReadyPerScreen = typeof(Context)
            .GetProperty("IsWorldReady", BindingFlags.Public | BindingFlags.Static)!
            .GetGetMethod()!
            .Module.ResolveField(BitConverter.ToInt32(typeof(Context)
                .GetProperty("IsWorldReady", BindingFlags.Public | BindingFlags.Static)!
                .GetGetMethod()!.GetMethodBody()!.GetILAsByteArray()!, 1))!;

        private readonly Dictionary<string, object?> staticsBefore;

        internal GameLocation Location { get; }

        private FurnitureRotationWorld()
        {
            this.staticsBefore = HeadlessGameWorld.CaptureStatics();

            // A world fixture owns the `Game1` singleton while it runs: reusing a leftover instance would write this
            // world's location book on somebody else's singleton, and `getLocationFromName` answers from that book for
            // every later class that reuses the name.
            Game1.game1 = (Game1)FormatterServices.GetUninitializedObject(typeof(Game1));
            var root = (NetRoot<NetWorldState>)FormatterServices.GetUninitializedObject(typeof(NetRoot<NetWorldState>));
            root.Value = new NetWorldState();
            typeof(Game1).GetField("netWorldState", BindingFlags.Public | BindingFlags.Static)!.SetValue(null, root);
            Game1.random ??= new Random(1);
            Game1.otherFarmers ??= new NetRootDictionary<long, Farmer>();
            Game1.hudMessages ??= new List<HUDMessage>();
            var options = (Options)FormatterServices.GetUninitializedObject(typeof(Options));
            SetField(options, "gamepadControls", false);
            SetField(options, "rumble", false);
            Game1.options ??= options;
            if (Game1.game1!._locations is null) Game1.game1._locations = new List<GameLocation>();
            // `location.furniture`'s own `OnValueAdded` hook runs `Furniture.OnAdded` -> `minutesElapsed` ->
            // `timeToTurnOnLights` -> `IsRainingHere`, which needs a cached day. Caching it here is the same state a
            // loaded save carries.
            Game1.locationContextData = new Dictionary<string, StardewValley.GameData.LocationContexts.LocationContextData>(StringComparer.Ordinal);
            Game1.netWorldState.Value.GetWeatherForLocation("Default");
            Game1.locationContextData["Default"] = new StardewValley.GameData.LocationContexts.LocationContextData();

            var location = new GameLocation();
            var map = new xTile.Map();
            map.AddLayer(new xTile.Layers.Layer("Back", map, new xTile.Dimensions.Size(16, 16), new xTile.Dimensions.Size(64, 64)));
            map.AddLayer(new xTile.Layers.Layer("Buildings", map, new xTile.Dimensions.Size(16, 16), new xTile.Dimensions.Size(64, 64)));
            map.AddLayer(new xTile.Layers.Layer("Front", map, new xTile.Dimensions.Size(16, 16), new xTile.Dimensions.Size(64, 64)));
            // THE ROOM HAS A FLOOR. `Furniture.canBePlacedHere` asks `GameLocation.isTilePlaceable` per covered tile
            // (Furniture.cs:1356), and that method's second question is `hasTileAt(x, y, "Back")`
            // (GameLocation.cs:7532) - an unpainted map answers NO for every tile, so a bare map refuses every piece
            // before occupancy is ever considered. The sheet is a real `xTile.Tiles.TileSheet` because xTile rejects a
            // `StaticTile` that belongs to no parent map (`ApproachClassificationTests.ForBus` established the shape).
            var floorSheet = new xTile.Tiles.TileSheet(
                "probe", map, "Maps/probe", new xTile.Dimensions.Size(64, 64), new xTile.Dimensions.Size(16, 16));
            map.AddTileSheet(floorSheet);
            xTile.Layers.Layer back = map.GetLayer("Back");
            for (int tileX = 0; tileX < 16; tileX++)
            for (int tileY = 0; tileY < 16; tileY++)
                back.Tiles[tileX, tileY] = new xTile.Tiles.StaticTile(back, floorSheet, xTile.Tiles.BlendMode.Alpha, 0);
            location.map = map;
            location.IsFarm = true;
            // A ROOM, not a field: `GameLocation.CanPlaceThisFurnitureHere` (GameLocation.cs:7490-7523) answers "indoors
            // only" for a piece whose placement restriction is 0, so an outdoor location would refuse every piece in
            // this world before the occupancy question was ever asked. Furniture in a house stands indoors.
            location.IsOutdoors = false;
            SetField(location, "name", new NetString("ProbeFarmHouse"));
            this.Location = location;

            var sprite = (FarmerSprite)FormatterServices.GetUninitializedObject(typeof(FarmerSprite));
            SetField(sprite, "spriteWidth", new NetInt(16));
            SetField(sprite, "spriteHeight", new NetInt(32));
            SetField(sprite, "tempSpriteHeight", -1);

            var actor = (Farmer)FormatterServices.GetUninitializedObject(typeof(Farmer));
            SetField(actor, "position", new NetPosition());
            SetField(actor, "currentLocationRef", new NetLocationRef());
            SetField(actor, "netMount", new NetRef<StardewValley.Characters.Horse>());
            SetField(actor, "sprite", new NetRef<AnimatedSprite> { Value = sprite });
            SetField(actor, "uniqueMultiplayerID", new NetLong(ActorId));
            SetField(actor, "netStamina", new NetFloat(270f));
            SetField(actor, "usingTool", new NetBool(false));
            SetField(actor, "toolPower", new NetInt(0));
            SetField(actor, "temporaryItem", new NetRef<Item>());
            SetField(actor, "currentToolIndex", new NetInt(0));
            SetField(actor, "netItemStowed", new NetBool(false));
            SetField(actor, "miningLevel", new NetInt(0));
            SetField(actor, "foragingLevel", new NetInt(0));
            SetField(actor, "farmingLevel", new NetInt(0));
            SetField(actor, "facingDirection", new NetDirection(2));
            SetField(actor, "isSitting", new NetBool(false));
            SetField(actor, "movementDirections", new List<int>());
            SetField(actor, "friendshipData", new NetStringDictionary<Friendship, NetRef<Friendship>>());
            SetField(actor, "stats", new Stats());
            SetField(actor, "mailReceived", new NetStringHashSet());
            var team = (FarmerTeam)FormatterServices.GetUninitializedObject(typeof(FarmerTeam));
            SeedMissingNetFields(team);
            SetField(actor, "teamRoot", new NetRoot<FarmerTeam> { Value = team });
            var buffs = new StardewValley.Buffs.BuffManager();
            typeof(StardewValley.Buffs.BuffManager)
                .GetField("CombinedEffects", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(buffs, new StardewValley.Buffs.BuffEffects());
            buffs.Dirty = false;
            SetField(actor, "buffs", buffs);
            // `Furniture.OnAdded` offers the actor a temporary passable tile whenever the piece it is being added to
            // overlaps the actor's own bounding box (Furniture.cs:194-197), and the group holding those tiles is a field
            // initializer an uninitialized `Farmer` never ran. A piece that stands on the tile the actor is standing on -
            // which a 1x2 piece at (2,2) does for an actor at (2,3) - reaches that write, so the group is seeded here.
            SetField(actor, "temporaryPassableTiles", new StardewValley.Util.BoundingBoxGroup());
            typeof(Farmer).GetField("canMove", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(actor, true);

            var pack = new StardewValley.Inventories.Inventory();
            for (int slot = 0; slot < PackCapacity; slot++) pack.Add(null!);
            SetField(actor, "netItems", new NetRef<StardewValley.Inventories.Inventory> { Value = pack });
            SetField(actor, "maxItems", new NetInt(PackCapacity));

            PlaceBody(actor, 2, 3);
            actor.currentLocation = location;
            typeof(Game1).GetField("_player", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, actor);

            WorldReadyPerScreen.GetValue(null)!.GetType()
                .GetMethod("SetValueForScreen", new[] { typeof(int), typeof(bool) })!
                .Invoke(WorldReadyPerScreen.GetValue(null), new object[] { Context.ScreenId, true });
            Context.IsWorldReady.Should().BeTrue("the headless world must satisfy the readiness gate the body checks");
        }

        internal static FurnitureRotationWorld Create() => new();

        /// <summary>
        /// A real <see cref="Furniture"/> in the location's own furniture collection, one tile wide and TWO tiles
        /// high, so a turn really changes the tiles it covers. Nothing here derives from <c>Data/Furniture</c>: the
        /// type, the rotation count, the default geometry and the engine's own cached placement restriction are
        /// written explicitly, because this process loads no content manager and a value it cannot read is a value it
        /// must declare.
        /// </summary>
        internal Furniture PlaceFurniture(int x, int y, int rotations, int rotation = 0)
        {
            var piece = new Furniture { ItemId = FurnitureItemId[3..] };
            typeof(Item).GetField("_qualifiedItemId", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!
                .SetValue(piece, FurnitureItemId);
            typeof(Item).GetField("_contextTags", BindingFlags.Instance | BindingFlags.NonPublic)!
                .SetValue(piece, new HashSet<string>(StringComparer.OrdinalIgnoreCase));
            typeof(Item).GetField("_contextTagsDirty", BindingFlags.Instance | BindingFlags.NonPublic)!
                .SetValue(piece, false);
            // A chair: a ground piece of type 0, which `isGroundFurniture` accepts and `updateRotation` treats as a
            // non-table (Furniture.cs:1176, :1244-1251).
            piece.furniture_type.Value = 0;
            piece.rotations.Value = rotations;
            piece.currentRotation.Value = rotation;
            SetField(piece, "tileLocation", new NetVector2 { Value = new Vector2(x, y) });
            piece.defaultBoundingBox.Value = new Rectangle(x * 64, y * 64, 64, 128);
            piece.boundingBox.Value = piece.defaultBoundingBox.Value;
            piece.defaultSourceRect.Value = new Rectangle(0, 0, 16, 32);
            piece.sourceRect.Value = piece.defaultSourceRect.Value;
            // The engine's own cache of the `Data/Furniture` placement restriction (Furniture.cs:105-141). Written
            // here for the same reason as the geometry: the asset is not loaded, and the getter would read it.
            SetField(piece, "_placementRestriction", 0);
            piece.HasBeenInInventory = true;
            this.Location.furniture.Add(piece);
            if (rotation != 0) piece.updateRotation();
            return piece;
        }

        internal void StandAt(int x, int y) => PlaceBody(Game1.player, x, y);

        /// <summary>
        /// Puts a body on a tile the way a finished walk leaves it: <see cref="TileStopWindow.Centre"/> is where the body
        /// controller stops, so the feet are the pixel every case in this file then measures from. The first <c>Set</c> is
        /// the engine's own placement for a 32px-tall sprite; the second moves the standing pixel onto the centre the
        /// engine stops at, and the assertion refuses a body that is not where a walk would have stopped.
        /// </summary>
        private static void PlaceBody(Farmer actor, int x, int y)
        {
            actor.position.Set(new Vector2(x * 64 + 8, y * 64));
            actor.position.Set(
                actor.position.Value + (TileStopWindow.Centre(new Vector2(x, y)) - actor.StandingPixel.ToVector2()));
            TileStopWindow.HasArrivedFor(actor, new Vector2(x, y), controllerFinished: false)
                .Should().BeTrue("a body placed on a tile is placed where a finished walk would have stopped");
        }

        /// <summary>
        /// Makes every tile beside the piece's own footprint a warp buffer, which is this harness's way of saying "nowhere to
        /// stand": the approach leg asks <c>IsStandableTile &amp;&amp; !IsWarpBufferTile</c>, and the second half is a fact
        /// about the location's own warp table. The whole footprint is walked, not its anchor - a tall piece has standing
        /// tiles beside its far row that the anchor's own ring does not contain.
        /// </summary>
        internal void BufferEveryNeighbourOf(Furniture piece)
        {
            for (int width = 0; width < piece.getTilesWide(); width++)
            for (int height = 0; height < piece.getTilesHigh(); height++)
            for (int offsetX = -1; offsetX <= 1; offsetX++)
            for (int offsetY = -1; offsetY <= 1; offsetY++)
                this.Location.warps.Add(new Warp(
                    (int)piece.TileLocation.X + width + offsetX,
                    (int)piece.TileLocation.Y + height + offsetY,
                    "Elsewhere",
                    0,
                    0,
                    false));
        }

        /// <summary>The target id the snapshot publishes for this tile, read off the production builder.</summary>
        internal string TargetIdAt(int x, int y) => ExecutionManager.BuildPlacedFurnitureTargetId(
            this.Location,
            x,
            y,
            this.Location.furniture.FirstOrDefault(piece => piece.TileLocation == new Vector2(x, y))
                ?? throw new InvalidOperationException($"no furniture stands on {x},{y}"));

        private string TargetIdOrSynthetic(int x, int y) =>
            this.Location.furniture.Any(piece => piece.TileLocation == new Vector2(x, y))
                ? this.TargetIdAt(x, y)
                : "placed_furniture_0000000000000000";

        internal LocalExecutionReceipt Request(int x, int y, string? expectedTargetId = null) =>
            this.Manager().RequestLocalRotateFurniture(
                $"req_rotation_{x}_{y}_{expectedTargetId ?? "live"}",
                x,
                y,
                expectedTargetId ?? this.TargetIdOrSynthetic(x, y),
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);

        /// <summary>The walk the request path armed.</summary>
        internal LocalApproachSpec ArmedApproach() =>
            (LocalApproachSpec?)BodySlotSeeding.Peek(this.Manager(), "activeToolApproach")
                ?? throw new InvalidOperationException("the request path armed no approach, so there is no arriving body to run");

        /// <summary>
        /// The action's OWN arrival body - the delegate the request path handed the approach - run where it stands. This
        /// bypasses <c>CompleteToolApproach</c>'s shared location/radius gate on purpose: the case is what the body itself
        /// does when it is entered without the walk having moved anybody.
        /// </summary>
        internal LocalExecutionReceipt RunArrival()
        {
            LocalApproachSpec approach = this.ArmedApproach();
            return approach.Execute($"{approach.ExecutionId}_arrival", $"{approach.RequestId}_arrival");
        }

        /// <summary>The same request through the dispatch handler the production router registers for the group.</summary>
        internal LocalExecutionReceipt DispatchThroughTheResourceToolHandler(int x, int y)
        {
            ExecutionManager executions = this.Manager();
            var request = WireExecutionRequest.From(
                $"req_rotation_handler_{x}_{y}",
                ActionId,
                new BridgeExecutionArgs { X = x, Y = y, ExpectedTargetId = this.TargetIdAt(x, y) },
                idempotencyKey: $"idem_rotation_handler_{x}_{y}",
                expectedRevision: executions.Revision,
                deadlineMs: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);
            return new ResourceToolActionHandler(executions).Execute(request, executions);
        }

        private ExecutionManager? manager;

        private ExecutionManager Manager()
        {
            if (this.manager is not null) return this.manager;
            var publication = FarmhandCapabilityPublication.Initial(
                new HashSet<string>(StringComparer.Ordinal) { ActionId });
            // ONE manager per world, so a request and the arrival body it armed are the same execution's.
            this.manager = new ExecutionManager(new DummyMonitor(), () => publication, executionScope: null);
            return this.manager;
        }

        public void Dispose()
        {
            WorldReadyPerScreen.GetValue(null)!.GetType().GetMethod("ResetAllScreens")!
                .Invoke(WorldReadyPerScreen.GetValue(null), null);
            HeadlessGameWorld.RestoreStatics(this.staticsBefore);
        }

        private static void SeedMissingNetFields(object instance)
        {
            foreach (FieldInfo field in instance.GetType().GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
            {
                if (!field.FieldType.Namespace!.StartsWith("Netcode", StringComparison.Ordinal)) continue;
                if (field.GetValue(instance) is not null) continue;
                if (field.FieldType.GetConstructor(Type.EmptyTypes) is null) continue;
                field.SetValue(instance, Activator.CreateInstance(field.FieldType)!);
            }
        }

        private static void SetField(object target, string name, object value) =>
            target.GetType().GetField(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(target, value);
    }
}
