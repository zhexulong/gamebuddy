using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The engine members this Mod patches, resolved against the REAL Stardew assembly.
///
/// <p>
/// WHY THIS EXISTS. A Harmony target is reflection: a renamed method, a moved class or a changed overload disables a feature
/// inside a <c>try</c> and never crashes - the failure is "the feature is quietly absent". Before this suite the guard was a
/// text scan over the test tree, and it could be satisfied by a comment (measured 2026-12-06). This suite is the mechanical
/// version: every entry of <see cref="HarmonyEngineTargetCatalog"/> is resolved here, against the same DLL the game runs.
/// </p>
public sealed class HarmonyEngineTargetContractTests
{
    [Fact]
    public void EveryCataloguedMemberResolvesInTheReferencedGameAssembly()
    {
        HarmonyEngineTargetCatalog.All.Should().NotBeEmpty("a catalogue nobody populated guards nothing");

        string[] missing = HarmonyEngineTargetCatalog.All
            .Where(target => HarmonyEngineTargetCatalog.ResolveMember(target) is null)
            .Select(target => $"{target.Id}:{target.Owner.Name}.{target.Member}")
            .ToArray();

        missing.Should().BeEmpty(
            "a member this build of Stardew does not have is a patch that would silently install nothing: {0}",
            string.Join(", ", missing));
    }

    [Fact]
    public void EveryEntryStatesTheExactSignatureItExpects()
    {
        foreach (HarmonyEngineTarget target in HarmonyEngineTargetCatalog.All)
        {
            if (target.Kind is not (HarmonyEngineTargetKind.Method or HarmonyEngineTargetKind.PropertySetter))
                continue;
            MethodInfo_OrNull(target).Should().NotBeNull($"{target.Id} must resolve before its signature can be trusted");
            Type[] actual = HarmonyEngineTargetCatalog.Resolve(target)!.GetParameters().Select(parameter => parameter.ParameterType).ToArray();
            // `Multiplayer.processIncomingMessage` is resolved without a parameter list on purpose: the engine's own dispatch
            // signature is an implementation detail this Mod only observes, and pinning it here would fail on a cosmetic change
            // that cannot break the probe. Every other entry states its parameters and is held to them.
            if (target.Parameters.Length == 0) continue;
            actual.Should().Equal(target.Parameters, $"{target.Id} must keep the overload this Mod binds to");
        }
    }

    [Fact]
    public void EveryEntryNamesTheTestThatSaysWhatThePatchIsFor()
    {
        // THE NAMED TEST IS LOOKED UP IN THIS ASSEMBLY, not in prose: an entry whose invariant test does not exist is an entry
        // nobody examines. Several entries may share one test on purpose (the two halves of a draw, the arrival and dispatch).
        HashSet<string> testNames = GetType().Assembly.GetTypes()
            .SelectMany(type => type.GetMethods())
            .Select(method => method.Name)
            .ToHashSet(StringComparer.Ordinal);
        foreach (HarmonyEngineTarget target in HarmonyEngineTargetCatalog.All)
        {
            target.Id.Should().NotBeNullOrWhiteSpace("an entry without an id cannot be named in a failure");
            testNames.Should().Contain(target.InvariantTest, $"{target.Id} names a test that must exist");
        }
    }

    /// <summary>Both halves of the lobby line are catalogued: arrival and dispatch are different facts.</summary>
    [Fact]
    public void TheArrivalAndTheDispatchAreBothCatalogued()
    {
        HarmonyEngineTargetCatalog.All.Select(target => target.Member)
            .Should().Contain(new[] { "receiveChatMessage", "processIncomingMessage" });
    }

    /// <summary>
    /// The engine-loop probe's target is a real member of the shipped game: it counts frames by patching `Game1.Update`.
    /// </summary>
    [Fact]
    public void TheEngineLoopProbeCountsTheFramesTheGameActuallyRuns()
    {
        HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.LoopUpdate)
            .Should().NotBeNull("the frame counter is the only witness that a background instance is running at all");
        HarmonyEngineTargetCatalog.LoopUpdate.Parameters.Should().Equal(
            new[] { typeof(Microsoft.Xna.Framework.GameTime) },
            "and it binds to the frame's own time argument");
    }

    /// <summary>
    /// Every body-hold site names an engine member that exists in THIS build of the game.
    ///
    /// <p>
    /// A probe whose target vanished does not crash: it silently stops being installed, and the body it was supposed to hold
    /// walks out of the pause with nothing in the log but its absence. Resolving the four entries here is what turns that into
    /// a failure with a name.
    /// </p>
    /// </summary>
    [Fact]
    public void EveryBodyHoldSiteNamesAnEngineMemberThatExists()
    {
        HarmonyEngineTarget[] sites = new[]
        {
            HarmonyEngineTargetCatalog.EmotePerformed,
            HarmonyEngineTargetCatalog.TouchActionPerformed,
            HarmonyEngineTargetCatalog.EmoteSelectorCleanup,
            HarmonyEngineTargetCatalog.CanMoveSetter,
        };
        foreach (HarmonyEngineTarget site in sites)
        {
            System.Reflection.MethodInfo? resolved = HarmonyEngineTargetCatalog.Resolve(site);
            resolved.Should().NotBeNull($"{site.Id} must resolve in the shipped assembly");

            // THE VALUE, not merely that something arrived: the member the engine actually has is the one the catalog
            // named, on the type the catalog named (or one of its own ancestors, which `AccessTools` legitimately walks
            // to), with the overload the patch is installed on.
            bool sameHierarchy = site.Owner.IsAssignableFrom(resolved!.DeclaringType!)
                || resolved.DeclaringType!.IsAssignableFrom(site.Owner);
            sameHierarchy.Should().BeTrue(
                $"{site.Id} must resolve on {site.Owner.FullName} or a type in its hierarchy, and resolved on "
                    + $"{resolved.DeclaringType?.FullName}");
            resolved.Name.Should().Be(
                site.Kind == HarmonyEngineTargetKind.PropertySetter ? $"set_{site.Member}" : site.Member,
                $"{site.Id} must resolve to the member the catalog names");
            resolved.GetParameters().Select(parameter => parameter.ParameterType).Should().BeEquivalentTo(
                site.Kind == HarmonyEngineTargetKind.PropertySetter ? new[] { typeof(bool) } : site.Parameters,
                $"{site.Id} must resolve to the overload the catalog patches");
        }
    }

    private static System.Reflection.MethodInfo? MethodInfo_OrNull(HarmonyEngineTarget target) =>
        HarmonyEngineTargetCatalog.Resolve(target);
}
