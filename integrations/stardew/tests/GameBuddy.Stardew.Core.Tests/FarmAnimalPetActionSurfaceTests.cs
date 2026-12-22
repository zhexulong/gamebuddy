using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// `pet_animal` is ONE action over ONE family, and the row's own `kind` is what picks the native seam.
///
/// <para>
/// The act used to be two actions over two families (`pet_animal` + `petTargets`, `pet_farm_animal` +
/// `farmAnimalPetTargets`), so the caller had to answer a question only the world can: which engine class is standing on
/// the tile it means to pet. A household <c>Pet</c> runs <c>Pet.checkAction</c> and reads <c>lastPetDay</c>; a
/// <c>FarmAnimal</c> runs <c>FarmAnimal.pet</c> and reads <c>wasPet</c>. Both are different collections, seams, day
/// markers and friendship amounts - which is why the compact answer is a field on the ROW rather than a second id.
/// </para>
///
/// <para>
/// These cases are the Core half: the single registration, the wire shape of the family it declares, and the two words a
/// row may carry. The execution rules (which native branches are refused by name, and what each terminal reads) are
/// pinned in <c>GameBuddy.Stardew.Integration.Tests/FarmAnimalPetActionTests.cs</c> against the handler source.
/// </para>
/// </summary>
public sealed class FarmAnimalPetActionSurfaceTests
{
    [Fact]
    public void PetAnimal_IsTheOnlyPettingActionAndItDeclaresOneFamilyForBothKinds()
    {
        FarmhandActionRegistration registration = FarmhandActionCatalog.Registrations
            .Single(candidate => candidate.ActionId == "pet_animal");

        registration.FamilyId.Should().Be("animals_pets", "petting belongs to the same surface family as the other animal work");
        registration.HandlerGroup.Should().Be(FarmhandActionHandlerGroup.MachinesAndAnimals);
        registration.Kind.Should().Be(FarmhandOperationKind.Execution);
        registration.Descriptor!.TargetFamily.Should().Be(
            "petTargets",
            "the descriptor must name the family its discovery publishes, or the round-trip gate has nothing to join");

        // The one thing this file exists to keep true: there is no second petting id. A second one would be a second
        // spelling of the same act, which is what the caller-intent gate refuses by name.
        FarmhandActionCatalog.Registrations
            .Where(candidate => candidate.ActionId.Contains("pet", StringComparison.Ordinal))
            .Select(candidate => candidate.ActionId)
            .Should().BeEquivalentTo(
                new[] { "pet_animal", "water_pet_bowl" },
                "`water_pet_bowl` fills a bowl; `pet_animal` is the only action that pets a creature, both kinds of one");
        FarmhandActionCatalog.CallerIntentOf("pet_animal").Should().Be(
            "pet_animal",
            "the intent a caller states is its own id now, because nothing else serves it");
    }

    [Fact]
    public void PetAnimal_PublishesTheIdentityBindingShapeItsLiveRungAndBothKinds()
    {
        FarmhandActionRegistration registration = FarmhandActionCatalog.Registrations
            .Single(candidate => candidate.ActionId == "pet_animal");
        FarmhandActionDescriptor descriptor = registration.Descriptor!;

        descriptor.Arguments.Select(argument => (argument.Name, argument.Type))
            .Should().BeEquivalentTo(
                new[] { ("x", "integer"), ("y", "integer"), ("expectedTargetId", "string") },
                options => options.WithStrictOrdering(),
                "both kinds wander, so x/y is geometry and the creature is named by identity");
        descriptor.Effect.Should().Be("write");
        descriptor.Postcondition.Should().Be("native_action_postcondition");
        // Not a restated rung: `ComputeEnabledActions` is the one place that decides which rungs reach the Agent, so a
        // demotion fails here without a second copy of the promotion fact.
        ActionPolicyEngine.ComputeEnabledActions(new ActionPolicyOptions())
            .Should().Contain("pet_animal", "a target-version live slice earned its place on the Agent surface");

        FarmhandActionPresentation presentation = FarmhandActionPresentationCatalog.ByActionId["pet_animal"];
        presentation.TargetKinds.Should().BeEquivalentTo(
            PetSubjectKind.Published,
            options => options.WithStrictOrdering(),
            "the kinds a caller may read on a row are the kinds the action acts on, in the family's own order");

        BridgeProtocol.ExecutionArgumentProperties("pet_animal")
            .Should().BeEquivalentTo(
                new[] { "x", "y", "expectedTargetId" },
                options => options.WithStrictOrdering(),
                "the wire rejects any other key set, so the descriptor's own list and the validator's must be one fact");
    }

    [Fact]
    public void PetTarget_RoundTripsWithItsExactWireKeysForBothKinds()
    {
        var targets = new[]
        {
            new BridgePetTarget("pet_0123456789abcdef", 3, 4, PetSubjectKind.Pet, "Dog", 40, PettedToday: false, Stationary: true),
            new BridgePetTarget("farm_animal_0123456789abcdef", 5, 6, PetSubjectKind.FarmAnimal, "White Chicken", 120, PettedToday: false, Stationary: false, WasAutoPet: false),
        };

        string json = JsonSerializer.Serialize(targets, BridgeProtocol.JsonOptions);
        using (JsonDocument document = JsonDocument.Parse(json))
        {
            document.RootElement[0].EnumerateObject().Select(property => property.Name)
                .Should().BeEquivalentTo(
                    new[] { "targetId", "x", "y", "kind", "type", "friendship", "pettedToday", "stationary" },
                    because: "the Host validator rejects an unknown key, so the row shape is a contract rather than a convention");
            // THE AUTO-PETTER IS STOCK'S OWN FACT, and a household pet writes no such key: the engine has no auto-petter
            // for one, so a `false` there would be a claim the game never made.
            document.RootElement[1].EnumerateObject().Select(property => property.Name)
                .Should().BeEquivalentTo(
                    new[] { "targetId", "x", "y", "kind", "type", "friendship", "pettedToday", "stationary", "wasAutoPet" },
                    because: "a stock row states the auto-petter's day marker");
        }

        JsonSerializer.Deserialize<BridgePetTarget[]>(json, BridgeProtocol.JsonOptions)!
            .Should().BeEquivalentTo(targets);
    }

    /// <summary>
    /// The family rides INSIDE the snapshot under the name the descriptor declares. A family that exists only as a
    /// record type and never as a snapshot field is the shape that makes the Host answer `invalid_snapshot:&lt;family&gt;`
    /// on every run, which is why the declared name and the serialized wire name are joined here rather than trusted.
    /// </summary>
    [Fact]
    public void PetTargets_AreASnapshotFamilyWhoseWireNameTheNamingPolicyProduces()
    {
        FarmhandActionDescriptor descriptor = FarmhandActionCatalog.Registrations
            .Single(candidate => candidate.ActionId == "pet_animal").Descriptor!;

        // The Mod half: the snapshot record declares the family, at the type the discovery publishes.
        System.Reflection.PropertyInfo? property = typeof(BridgeSnapshot).GetProperty("PetTargets");
        property.Should().NotBeNull("the declared family must be a BridgeSnapshot parameter, or nothing can publish it");
        property!.PropertyType.Should().Be<IReadOnlyList<BridgePetTarget>?>();

        // The wire half: the name the Host validates is produced by the SAME serializer the snapshot is written with,
        // not by a second hand-written camelCase copy that agrees today and drifts later.
        string wireName = BridgeProtocol.JsonOptions.PropertyNamingPolicy!.ConvertName(property.Name);
        wireName.Should().Be(
            descriptor.TargetFamily,
            "the descriptor's TargetFamily is the wire field name a refusal tells a caller to read");

        // And the retired family is gone from the snapshot, not merely unread: two fields carrying one entity's rows is
        // the split this merge removed.
        typeof(BridgeSnapshot).GetProperty("FarmAnimalPetTargets").Should().BeNull(
            "the farm animals are published by `petTargets` with their own `kind`");
    }
}
