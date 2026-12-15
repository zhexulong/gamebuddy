using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.Policy;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

public sealed class FarmhandActionSurfaceExportTests
{
    [Fact]
    public void Publication_BindsExactlyToCatalogDescriptorProjection()
    {
        FarmhandActionDescriptorArtifact artifact = FarmhandActionSurfaceExport.CreateArtifact();

        artifact.Schema.Should().Be("gamebuddy-action-descriptors/v1");
        artifact.CatalogRevision.Should().Be(FarmhandActionSurfacePublication.CatalogRevision);
        artifact.Actions.Should().HaveSameCount(FarmhandActionCatalog.Registrations);
        artifact.Actions.Select(action => action.ActionId)
            .Should().Equal(FarmhandActionCatalog.Registrations.Select(registration => registration.ActionId));

        for (int index = 0; index < artifact.Actions.Count; index++)
        {
            FarmhandActionRegistration source = FarmhandActionCatalog.Registrations[index];
            FarmhandActionDescriptorProjection projection = artifact.Actions[index];
            FarmhandActionDescriptor descriptor = source.Descriptor
                ?? throw new InvalidOperationException("Catalog registration needs a descriptor.");

            projection.ActionId.Should().Be(source.ActionId);
            projection.IdentityVersion.Should().Be(source.IdentityVersion);
            projection.Lifecycle.Should().Be(source.Lifecycle.ToWireValue());
            projection.Kind.Should().Be(source.Kind.ToWireValue());
            // The description is part of the equality: the projected schema must carry the Mod's own words, or a
            // surface could drop them and nothing here would notice.
            projection.ArgumentSchema.Should().Equal(descriptor.Arguments.ToDictionary(
                argument => argument.Name,
                argument => FarmhandActionArgumentPublication.ToSurface(descriptor, argument)));
            projection.OutputFacts.Should().Equal(descriptor.OutputFacts);
            projection.ResourceTemplate.Claims.Should().Equal(descriptor.ResourceTemplate.Select(claim =>
                new FarmhandActionResourceTemplateValueProjection(claim.Key, claim.Value.ToString())));
            projection.Effect.Should().Be(descriptor.Effect);
            projection.Postcondition.Name.Should().Be(descriptor.Postcondition);
            // The effects are part of the equality for the reason the argument descriptions are: the artifact is the only
            // descriptor a consumer outside a running game can read, so a projection that dropped the declaration would
            // leave the compiler answering "no effect" for every action in the catalogue.
            descriptor.Effects.Should().NotBeNull($"the registration {source.ActionId} states its effects or why it has none");
            projection.Effects.Should().NotBeNull();
            projection.Effects!.None.Should().Be(descriptor.Effects!.None);
            projection.Effects.Declared.Select(effect => (effect.Class, effect.Subject, effect.ObservedBy)).Should()
                .Equal(descriptor.Effects.Declared.Select(effect => (effect.Class.ToWireValue(), effect.Subject, effect.ObservedBy)));
        }
    }

    [Fact]
    public void PublicationDeclaresEmbodiedActorScopePlayerInModOwnedRegistration()
    {
        FarmhandActionRegistration move = FarmhandActionCatalog.Registrations.Single(registration => registration.ActionId == "move_to_tile");

        move.Descriptor!.ResourceTemplate.Should().ContainSingle().Which.Should().Be(new FarmhandActionResourceTemplateClaim("embodied_actor", FarmhandResourceTemplateValue.ScopePlayer));
    }

    [Fact]
    public void ObserveSceneIsPublishedAsModOwnedReadOnlyRegistration()
    {
        FarmhandActionRegistration observe = FarmhandActionCatalog.Registrations.Single(registration => registration.ActionId == "observe_scene");

        observe.FamilyId.Should().Be("world_perception");
        observe.IdentityVersion.Should().Be(1);
        observe.Lifecycle.Should().Be(FarmhandActionLifecycle.Published);
        observe.Kind.Should().Be(FarmhandOperationKind.ReadOnly);
        observe.HandlerGroup.Should().BeNull();
        observe.Descriptor.Should().BeEquivalentTo(new FarmhandActionDescriptor(
            Array.Empty<FarmhandActionArgument>(),
            new Dictionary<string, string>(),
            Array.Empty<FarmhandActionResourceTemplateClaim>(),
            "read",
            "observation_complete",
            // A read-only action is the one row whose effects are answered by its own `effect`: it returns a reading and
            // nothing a later step can require, which is what `observation_only` says.
            Effects: new FarmhandActionEffects(Array.Empty<FarmhandActionEffect>(), FarmhandActionEffects.ObservationOnly)));
    }

    [Fact]
    public void SerializeToJson_IsCanonicalAndDeterministic()
    {
        string first = FarmhandActionSurfaceExport.SerializeToJson();
        string second = FarmhandActionSurfaceExport.SerializeToJson();

        first.Should().Be(second);
        // Compactness is a claim about the SERIALIZER, not about the payload: no newline and no tab say the writer
        // emits no formatting whitespace. It used to assert `NotContain(" ")` as well, which happened to hold only
        // because every string in the artifact was an identifier. The moment a Mod-owned `description` carries a
        // sentence, a space inside a JSON string is not formatting and the assertion was refusing the very field it
        // should have been checking. Measured 2026-10-29.
        first.Should().NotContain("\n");
        first.Should().NotContain("\r");
        first.Should().NotContain("\t");
        // ...and no space BETWEEN tokens: strip the string literals and what is left must have none.
        System.Text.RegularExpressions.Regex.Replace(first, "\"(?:[^\"\\\\]|\\\\.)*\"", "\"\"")
            .Should().NotContain(" ");
        first.Should().Contain("{\"schema\":\"gamebuddy-action-descriptors/v1\"");
        first.Should().Contain("\"catalogRevision\":1");
        first.Should().Contain("\"actionId\":\"move_to_tile\"");
        first.Should().Contain("\"actionId\":\"pet_animal\"");
        // Every catalog action has now passed its live run, so the artifact carries
        // no experimental entry. Assert the lifecycles that MUST appear from the
        // live catalog rather than a fixed rung that may legitimately be empty.
        foreach (FarmhandActionLifecycle lifecycle in FarmhandActionCatalog.Registrations
            .Select(registration => registration.Lifecycle)
            .Distinct())
            first.Should().Contain($"\"lifecycle\":\"{lifecycle.ToWireValue()}\"");
        first.Should().Contain("\"kind\":\"read_only\"");
    }

    [Fact]
    public void SerializeToJson_ContainsExactDescriptorValidatorShape()
    {
        using JsonDocument document = JsonDocument.Parse(FarmhandActionSurfaceExport.SerializeToJson());
        JsonElement root = document.RootElement;

        root.EnumerateObject().Select(property => property.Name)
            .Should().Equal("schema", "catalogRevision", "actions");
        root.GetProperty("actions").GetArrayLength().Should().Be(FarmhandActionCatalog.Registrations.Count);

        foreach (JsonElement action in root.GetProperty("actions").EnumerateArray())
        {
            // `approach`, `sceneTarget` and `targetFamily` are each present only on the actions that declare them
            // (WhenWritingNull), and they are INDEPENDENT: `pickup_item` declares two of the three, so the expected set is
            // built from what is actually there rather than picking one branch. Still an EXACT set, not a superset check - an
            // action that gained or lost a field has to change this assertion.
            //
            // `targetFamily` was the third one and this assertion caught its absence the moment it was added - which is the
            // point of an exact set. It reaches the wire so a refusal can name the family a caller should re-read
            // (`756a0394`); before that the Host's `requirementOf` clause never fired.
            List<string> declared = new() { "actionId", "identityVersion", "lifecycle", "kind", "argumentSchema", "outputFacts", "resourceTemplate", "effect", "postcondition" };
            if (action.TryGetProperty("approach", out _)) declared.Add("approach");
            if (action.TryGetProperty("sceneTarget", out _)) declared.Add("sceneTarget");
            if (action.TryGetProperty("targetFamily", out _)) declared.Add("targetFamily");
            // `nativeBinding` is present only on the actions that declare one (`express_emote`, `face_direction`), and it
            // is what the Host's mount arms require: an artifact that omits it withdraws the action from the Agent with
            // no error raised.
            if (action.TryGetProperty("nativeBinding", out _)) declared.Add("nativeBinding");
            // `synthetic` is present only on the actions that perform their effect without the NPC counter the player
            // would use (`build_farm_building`). It is a CONDITIONAL member, not a flag on every row: the Mod omits it
            // when it is false, so its presence is the claim and its absence says the counter was used.
            if (action.TryGetProperty("synthetic", out _)) declared.Add("synthetic");
            // `effects` is on EVERY registration and is the LAST member of the record, not only on the rows that declare a
            // class: the reason a row has none is the declaration an empty list would otherwise be silent about, so its
            // absence is a defect rather than a shape.
            declared.Add("effects");
            // What the action is called and the kinds it acts on, from the Mod's own declaration
            // (`FarmhandActionPresentationCatalog`). Published together or not at all - an action with no row states that by
            // omitting both, which is why they are added as ONE conditional block rather than two. There is no
            // `description` member: the sentence a model reads about a tool is the Host's (`game-tools.ts`), and this
            // record publishes facts.
            if (action.TryGetProperty("label", out _))
            {
                declared.Add("label");
                declared.Add("targetKinds");
            }
            // `clears` is the action's occupant-clearing declaration and is omitted when null.
            if (action.TryGetProperty("clears", out _)) declared.Add("clears");
            action.EnumerateObject().Select(property => property.Name).Should().Equal(declared);
            action.GetProperty("resourceTemplate").EnumerateObject().Select(property => property.Name)
                .Should().Equal("claims");
            action.GetProperty("postcondition").EnumerateObject().Select(property => property.Name)
                .Should().Equal("name");
            action.TryGetProperty("familyId", out _).Should().BeFalse();
            action.TryGetProperty("handlerGroup", out _).Should().BeFalse();
            action.TryGetProperty("enabledActionIds", out _).Should().BeFalse();
            action.TryGetProperty("capabilities", out _).Should().BeFalse();
        }
    }

    [Fact]
    public void Publication_CatalogIdentitiesMatchFrozenSchemaPattern()
    {
        FarmhandActionCatalog.Registrations.Should().OnlyContain(registration =>
            MatchesFrozenIdentifier(registration.ActionId)
            && MatchesFrozenIdentifier(registration.FamilyId));

        FarmhandActionSurfacePublication.Actions.Should().OnlyContain(action =>
            MatchesFrozenIdentifier(action.ActionId));
    }

    /// <summary>
    /// The committed surface artifact is a DERIVED product of the Mod catalog, and this reads the FILE rather than
    /// the catalog that emits it: the separation is the point, because a tool claim present in the definitions but
    /// absent from the regenerated artifact is invisible to every consumer downstream of the file.
    /// </summary>
    [Fact]
    public void GeneratedSurfaceArtifactCarriesTheToolClaimsTheModDeclares()
    {
        using JsonDocument document = JsonDocument.Parse(File.ReadAllText(GeneratedSurfaceArtifactPath()));
        // The expected upgrade VALUE is read off the catalog descriptor rather than repeated here. This test's job is
        // the FILE-versus-CATALOG separation, so the only thing it may compare is the file against the authority that
        // emits it; a second spelling of the upgrade level is exactly what drifted - measured 2026-10-31: this table
        // still said `BasicOnly` for break_rock_source after commit 6d5a086d moved the source to `AnyUpgrade` (its own
        // docblock records that `BasicOnly` was backwards: `Pickaxe` demands MORE than basic and `Axe` refuses no tier),
        // so the test pinned a value the catalog no longer declared while the artifact stayed stale with it.
        Dictionary<string, (string Category, string Upgrade)> expected = new(StringComparer.Ordinal)
        {
            ["cut_weeds"] = ("scythe", DeclaredUpgrade("cut_weeds")),
            ["cut_grass"] = ("scythe", DeclaredUpgrade("cut_grass")),
            ["break_rock"] = ("pickaxe", DeclaredUpgrade("break_rock")),
            ["till_soil"] = ("hoe", DeclaredUpgrade("till_soil")),
            ["water_crop"] = ("watering_can", DeclaredUpgrade("water_crop")),
        };

        foreach ((string actionId, (string category, string upgrade)) in expected)
        {
            JsonElement claims = document.RootElement.GetProperty("actions").EnumerateArray()
                .Single(action => action.GetProperty("actionId").GetString() == actionId)
                .GetProperty("resourceTemplate").GetProperty("claims");
            claims.EnumerateArray().Should().Contain(claim =>
                claim.GetProperty("key").GetString() == $"tool:{category}"
                && claim.GetProperty("value").GetString() == upgrade,
                $"{actionId} must publish the exact tool claim its handler enforces");
        }
    }

    /// <summary>The upgrade-level word the catalog itself declares for one action's `tool:` claim.</summary>
    private static string DeclaredUpgrade(string actionId) =>
        FarmhandActionCatalog.Registrations
            .Single(registration => registration.ActionId == actionId)
            .Descriptor!.ResourceTemplate
            .Single(claim => claim.Key.StartsWith("tool:", StringComparison.Ordinal))
            .Value
            .ToString();

    private static string GeneratedSurfaceArtifactPath()
    {
        return Path.Combine(TestRepositoryPaths.FindRepositoryRoot(), "integrations", "stardew", "action-development", "contracts", "generated", "action-surface.v1.json");
    }

    private static bool MatchesFrozenIdentifier(string value) =>
        value.Length is >= 2 and <= FarmhandActionSurfacePublication.MaximumIdentityLength
        && value[0] is >= 'a' and <= 'z'
        && value.Skip(1).All(character =>
        character is >= 'a' and <= 'z'
        or >= '0' and <= '9'
        or '_');

    [Fact]
    public void Publication_DoesNotExposeMutableProducerInput()
    {
        FarmhandActionDescriptorArtifact artifact = FarmhandActionSurfaceExport.CreateArtifact();
        ((object)artifact.Actions).Should().NotBeSameAs(FarmhandActionCatalog.Registrations);
        artifact.Actions.Should().BeAssignableTo<IReadOnlyList<FarmhandActionDescriptorProjection>>();
        FarmhandActionSurfacePublication.Actions.Should().BeAssignableTo<IReadOnlyList<FarmhandActionDescriptorProjection>>();

        Action mutate = () => ((IList<FarmhandActionDescriptorProjection>)FarmhandActionSurfacePublication.Actions)
            .Add(new FarmhandActionDescriptorProjection("unexpected", 1, "published", "read_only", new Dictionary<string, FarmhandActionArgumentSchema>(), new Dictionary<string, string>(), new FarmhandActionResourceTemplate(Array.Empty<FarmhandActionResourceTemplateValueProjection>()), "read", new FarmhandActionPostcondition("none")));
        mutate.Should().Throw<NotSupportedException>();

        artifact.Actions[0].ActionId.Should().Be(FarmhandActionCatalog.Registrations[0].ActionId);
        FarmhandActionSurfaceExport.CreateArtifact().Actions[0].ActionId
            .Should().Be(FarmhandActionCatalog.Registrations[0].ActionId);
    }

    [Fact]
    public void Publication_RetainsEveryCatalogEntryIncludingReadOnly()
    {
        IReadOnlyList<FarmhandActionDescriptorProjection> actions = FarmhandActionSurfacePublication.Actions;

        actions.Should().Contain(action => action.Kind == "read_only");
        actions.Should().Contain(action => action.ActionId == "inspect_world_map");
        // The publication is the whole catalog, not only the published rung: a
        // live_verified action is exported too, so promotion never removes an entry.
        actions.Should().Contain(action => action.ActionId == "break_resource_clump");
        actions.Select(action => action.ActionId).Should().BeEquivalentTo(
            FarmhandActionCatalog.Registrations.Select(registration => registration.ActionId));
    }

    [Fact]
    public void SyntheticIsPublishedOnlyOnTheActionsThatBypassTheirCounter()
    {
        using JsonDocument document = JsonDocument.Parse(FarmhandActionSurfaceExport.SerializeToJson());
        JsonElement actions = document.RootElement.GetProperty("actions");

        // The expected set is the CATALOG's own declarations, not a list here: an action that stops being synthetic
        // leaves this expectation with no edit, and one that starts being synthetic joins it the same way.
        string[] declared = FarmhandActionCatalog.Registrations
            .Where(registration => registration.Descriptor!.Synthetic)
            .Select(registration => registration.ActionId)
            .ToArray();
        declared.Should().NotBeEmpty("build_farm_building places a structure without Robin's counter, so the population is not empty today");

        string[] published = actions.EnumerateArray()
            .Where(action => action.TryGetProperty("synthetic", out _))
            .Select(action => action.GetProperty("actionId").GetString()!)
            .ToArray();
        published.Should().BeEquivalentTo(declared);

        // And the VALUE is the claim: a published `false` would say the same thing as omitting it.
        foreach (JsonElement action in actions.EnumerateArray())
        {
            if (!action.TryGetProperty("synthetic", out JsonElement synthetic)) continue;
            synthetic.GetBoolean().Should().BeTrue($"{action.GetProperty("actionId").GetString()} publishes a synthetic effect");
        }
    }

    [Fact]
    public void FrozenMachineInspectDeclaresMachineTargetIdStringOutputFactWithReadEffect()
    {
        FarmhandActionDescriptorProjection inspect = FarmhandActionSurfacePublication.Actions
            .Single(action => action.ActionId == "machine_inspect");

        inspect.OutputFacts.Should().Equal(new Dictionary<string, string> { ["machine_target_id"] = "string" });
        inspect.Effect.Should().Be("read");
        inspect.ArgumentSchema["expectedTargetId"].Type.Should().Be("string");
    }

    [Fact]
    public void FrozenMachineLoadKeepsBindableExpectedTargetIdStringArgument()
    {
        FarmhandActionDescriptorProjection load = FarmhandActionSurfacePublication.Actions
            .Single(action => action.ActionId == "machine_load");

        load.ArgumentSchema["expectedTargetId"].Type.Should().Be("string");
        load.OutputFacts.Should().BeEmpty();
    }

    [Fact]
    public void WireAndSurfaceAgreeOnResolvedAtExecutionForEveryArgument()
    {
        foreach (FarmhandActionRegistration registration in FarmhandActionCatalog.Registrations)
        {
            FarmhandActionDescriptor descriptor = registration.Descriptor
                ?? throw new InvalidOperationException($"Descriptor missing for {registration.ActionId}");
            foreach (FarmhandActionArgument argument in descriptor.Arguments)
            {
                var wire = FarmhandActionArgumentPublication.ToWire(descriptor, argument);
                var surface = FarmhandActionArgumentPublication.ToSurface(descriptor, argument);
                bool? expected = argument.ResolvedAtExecution ? true : null;

                surface.ResolvedAtExecution.Should().Be(
                    expected,
                    $"{registration.ActionId}.{argument.Name} surface projection must match ResolvedAtExecution declaration");
                wire.ResolvedAtExecution.Should().Be(
                    expected,
                    $"{registration.ActionId}.{argument.Name} hello_ack wire projection must carry the same ResolvedAtExecution flag as surface");
            }
        }
    }
}
