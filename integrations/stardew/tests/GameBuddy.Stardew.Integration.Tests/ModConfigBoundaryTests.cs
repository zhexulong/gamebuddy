using System.Collections;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew;
using Newtonsoft.Json;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The config boundary's own behaviour, pinned where the Mod actually crosses it.
///
/// <para>
/// `ModEntry.Entry` reads the document with SMAPI's <c>Helper.ReadConfig&lt;ModConfig&gt;()</c>, which deserializes through
/// Newtonsoft.Json with its default contract. Nothing in this repository re-implements that reader, so a
/// `JsonSerializerContext` (System.Text.Json source generation) would be a second, unused serializer for the same
/// document - and a test asserting ITS behaviour would report on a boundary the Mod never crosses. This file therefore
/// pins the reader the Mod uses, with the three facts a config document can get wrong:
/// </para>
///
/// <list type="number">
///   <item>a member nobody declared is ignored rather than fatal, because a config file outlives the build that wrote it;</item>
///   <item>a member's name is matched case-insensitively, so a hand-edited `"windowmode"` still means `WindowMode`;</item>
///   <item>every public property is present in the serialized document - the population is read by reflection, so a
///         property that is non-public, `[JsonIgnore]`d or otherwise dropped from the contract fails here by name
///         instead of silently never binding.</item>
/// </list>
///
/// <para>
/// source-invariant: the config reader is SMAPI's `Helper.ReadConfig&lt;T&gt;`, whose contract is Newtonsoft.Json's default
/// serializer; nothing in this repository can change it, and there is no second config reader to compare against.
/// </para>
/// <para>
/// source-expiry: when the Mod reads its own config through one serializer this repository owns.
/// </para>
/// </summary>
public sealed class ModConfigBoundaryTests
{
    private static readonly JsonSerializerSettings BoundarySettings = new();

    /// <summary>`ModConfig`'s public, settable properties: the contract the document has to satisfy.</summary>
    public static TheoryData<string> PublicProperties()
    {
        TheoryData<string> names = new();
        foreach (PropertyInfo property in typeof(ModConfig).GetProperties(BindingFlags.Public | BindingFlags.Instance))
        {
            if (property.GetSetMethod() is null && !property.CanWrite) continue;
            names.Add(property.Name);
        }

        return names;
    }

    [Fact]
    public void ThePropertyPopulationIsReadFromTheTypeAndNotEmpty()
    {
        TheoryData<string> names = PublicProperties();
        // A theory with no members silently passes, which is how a boundary test stops testing anything.
        names.Should().NotBeEmpty("ModConfig declares the fields the composer writes");
        names.Should().Contain("WindowMode").And.Contain("AdvanceDayMinimumOnlineFarmers");
        names.Should().Contain("BridgeToken").And.Contain("FarmhandProvisioner");
    }

    [Theory]
    [MemberData(nameof(PublicProperties))]
    public void EveryPublicPropertyReachesTheSerializedDocument(string propertyName)
    {
        string document = JsonConvert.SerializeObject(new ModConfig(), BoundarySettings);
        using System.Text.Json.JsonDocument parsed = System.Text.Json.JsonDocument.Parse(document);
        parsed.RootElement.TryGetProperty(propertyName, out _)
            .Should()
            .BeTrue($"{propertyName} must cross the config boundary: a property the serializer omits never binds");
    }

    [Theory]
    [MemberData(nameof(PublicProperties))]
    public void EveryPublicPropertyBindsFromADocumentThatNamesIt(string propertyName)
    {
        ModConfig reference = new();
        string document = JsonConvert.SerializeObject(reference, BoundarySettings);
        ModConfig? reread = JsonConvert.DeserializeObject<ModConfig>(document, BoundarySettings);

        reread.Should().NotBeNull();
        PropertyInfo property = typeof(ModConfig).GetProperty(propertyName, BindingFlags.Public | BindingFlags.Instance)!;
        object? expected = property.GetValue(reference);
        object? actual = property.GetValue(reread);
        if (expected is IEnumerable sequence && expected is not string)
            actual.Should().BeEquivalentTo(sequence, $"{propertyName} round-trips");
        else
            actual.Should().Be(expected, $"{propertyName} round-trips");
    }

    [Fact]
    public void AMemberNobodyDeclaredIsIgnoredInsteadOfFatal()
    {
        const string document = """{"AFieldFromALaterBuild":{"kept":true},"WindowMode":"background"}""";
        ModConfig? config = JsonConvert.DeserializeObject<ModConfig>(document, BoundarySettings);
        config.Should().NotBeNull();
        config!.WindowMode.Should().Be("background", "the members this build knows still bind");
    }

    [Fact]
    public void AMemberNameIsMatchedCaseInsensitivelyBecauseAConfigFileIsHandEdited()
    {
        ModConfig? config = JsonConvert.DeserializeObject<ModConfig>(
            """{"windowmode":"background","advancedayminimumonlinefarmers":3}""",
            BoundarySettings);
        config.Should().NotBeNull();
        config!.WindowMode.Should().Be("background");
        config.AdvanceDayMinimumOnlineFarmers.Should().Be(3);
    }

    [Fact]
    public void AnAbsentMemberKeepsTheDefaultTheModDeclares()
    {
        ModConfig? config = JsonConvert.DeserializeObject<ModConfig>("{}", BoundarySettings);
        config.Should().NotBeNull();
        // The one setting whose default the product argues about: absent is the Mod's own visible window, and the player's
        // record is what supplies `background`.
        config!.WindowMode.Should().Be("visible");
        config.AdvanceDayMinimumOnlineFarmers.Should().Be(1);
        config.DeniedActionFamilies.Should().BeEmpty();
        config.NativeLocalPlayerFixture.Should().BeNull("a fixture probe that defaults on would be a production fixture");
        config.SleepModalProbe.Should().BeNull();
        config.FarmhandProvisioner.Should().BeNull();
    }

    [Fact]
    public void TheConfigTheComposerWritesBindsEveryPlayerOwnedField()
    {
        // The composer's own document shape (`stardew-private-bootstrap-composer.core.internal.ts` `aiClientConfig`):
        // the player's two answers arrive, and the default is `background` rather than the Mod's `visible`.
        const string document = """
        {"EnableLocalBridge":true,"PipeName":"gamebuddy-stardew","BridgeToken":"bridge-token-0123456789",
         "ActionPolicyVersion":1,"WindowMode":"background","DeniedActions":[],"DeniedActionFamilies":["npc_social"],
         "AdvanceDayMinimumOnlineFarmers":2,
         "FarmhandProvisioner":{"Enable":true,"ManifestPath":"C:\\session\\manifest.json",
           "SessionToken":"session-token-0123456789","IntegrationVersion":"0.1.0","TimeoutSeconds":45}}
        """;
        ModConfig? config = JsonConvert.DeserializeObject<ModConfig>(document, BoundarySettings);
        config.Should().NotBeNull();
        config!.EnableLocalBridge.Should().BeTrue();
        config.WindowMode.Should().Be("background");
        config.DeniedActionFamilies.Should().Equal("npc_social");
        config.AdvanceDayMinimumOnlineFarmers.Should().Be(2);
        config.FarmhandProvisioner.Should().NotBeNull();
        config.FarmhandProvisioner!.TimeoutSeconds.Should().Be(45);
    }
}
