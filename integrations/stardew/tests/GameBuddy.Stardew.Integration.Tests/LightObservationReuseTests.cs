using System.Text.Json;
using System.Text.RegularExpressions;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The LIGHT observation: the request that asks for one, and the one property that makes it cheap - no radar family is
/// re-read.
///
/// <para>
/// MEASURED `multiplayer-loop-a87fcb34` (2026-12-07): `observe_request` ran 3254 times for 196.4 s of game main thread
/// (max 697.6 ms) while the model itself called `stardew_observe` 27 times - 80 full census rebuilds per look. The Host's
/// idle pump takes a look every measured turn ON PURPOSE, so the look was not made rarer; it was split into a BODY SYNC
/// (this request, `light`) and a CENSUS (every other caller, the default). The body sync reuses the spatial row families
/// of the last full observation, which is only cheap if it genuinely does not walk the map - and "genuinely" is what these
/// assertions read, because `CreateBridgeSnapshot` needs a live `Game1.player` and cannot be executed in a test.
/// </para>
///
/// <para>
/// WHY SOURCE-SHAPE, and what the property is. The population is derived from the builder's own body (every family call it
/// makes), not from a list kept here, so a family added tomorrow is covered before anyone remembers it; the property is
/// that each of those calls sits behind the reuse (`spatialFamilies?.X ?? ...`). A dropped guard costs a full radar walk on
/// every ambient look, which is invisible in any assertion about values - only this shape can see it.
/// </para>
/// </summary>
[Trait("kind", "source-shape")]
public class LightObservationReuseTests
{
    private const string ControllerPath = "integrations/stardew/farmhandexecutioncontroller.cs";

    /// <summary>
    /// The calls that WALK THE MAP: one `Discover*` source, or the two helpers that enumerate the location's own objects
    /// (chests) and the farm's artifact sources. Everything else in the builder's arguments is a native player read.
    /// </summary>
    private static readonly Regex FamilyCall = new(
        @"FarmhandTargetDiscovery\.Discover[A-Za-z]+|TargetDiscovery\.Discover[A-Za-z]+|(?<!\.)\bDiscover[A-Za-z]+\(|[^.]\bSummarizeChests\(|CountArtifactSpotFarmSources\(",
        RegexOptions.Compiled);

    [Fact]
    public void EveryFamilyTheSnapshotBuilderReads_IsReadFromTheReuseFirst()
    {
        string body = BuilderBody();
        string[] lines = WithoutComments(body).Split('\n');
        var offenders = new List<string>();
        int examined = 0;
        for (int index = 0; index < lines.Length; index++)
        {
            Match call = FamilyCall.Match(lines[index]);
            if (!call.Success) continue;
            examined++;
            // THE GUARD IS ON THE ARGUMENT OR ON THE LOCAL THAT DECLARES IT: `spatialFamilies?.<Family> ?? (gate ? Discover(
            // ...) : null)`, which may wrap over three lines. So the reading is the whole argument/statement the call sits
            // in - from the previous `,`/`;` boundary - and the guard must be somewhere in it.
            int start = index;
            while (start > 0 && index - start < 12 && !EndsAnArgumentOrStatement(lines[start - 1])) start--;
            bool guarded = string.Join("\n", lines[start..(index + 1)]).Contains("spatialFamilies", StringComparison.Ordinal);
            if (!guarded) offenders.Add($"{call.Value}@line {index + 1}");
        }

        // A population of zero is BLOCKED, never green: a reader that stopped finding the builder would agree with itself.
        examined.Should().BeGreaterThanOrEqualTo(60, "the builder walks the whole radar, so its family calls must be found");
        offenders.Should().BeEmpty(
            "a light observation must run ZERO map walks - each of these is a family read that the reuse must answer first; "
                + "offending reads: " + string.Join(", ", offenders));
    }

    /// <summary>Whether a line closes the argument or the statement it is in, so a guard search must stop above it.</summary>
    private static bool EndsAnArgumentOrStatement(string line)
    {
        string trimmed = line.Trim();
        return trimmed.EndsWith(';') || trimmed.EndsWith(',');
    }

    [Fact]
    public void TheReuseValidity_KeepsEveryClauseTheRuleStates()
    {
        // The rows may only be reused while they are still this world's, and each clause is a different way for them not to
        // be: another map, a window that moved with her, an action of her own (the revision is the Mod's action ledger), a
        // day rollover (crops, weeds, debris, crows change with no receipt), and a different capability/catalog publication.
        // Dropping one keeps every value assertion green while serving rows from the wrong world.
        string predicate = MethodBody(WithoutComments(Read(ControllerPath)), "private string? SpatialReuseRefusal(");

        foreach ((string clause, string why) in new[]
                 {
                     ("cached.UniqueLocation", "another map publishes a different row set, and the IDENTITY is what says so: " +
                         "two cabins share the published word (`LocationLabel`) and are different maps"),
                     // `cached.Snapshot.Location` is DELIBERATELY not a clause, and neither are `cached.Tile.X` and
                     // `cached.Revision`: the published word is what she reads (and so carries no GUID), so comparing it
                     // against the live identity refused every ask inside an instanced interior - the census storm
                     // `af493597b` removed, in exactly the places she sleeps. Her tile and the revision are not refusals for
                     // the reason recorded at 2026-12-08 (multiplayer-loop-d766136f: 17 of 17 censuses over one frame)
                     // either; the reused reading is named (`spatial_revision`) instead of guessed.
                     ("cached.Snapshot.DayOfMonth", "the day rollover changes crops, weeds, debris and crows with no receipt"),
                     ("cached.Snapshot.SeasonIndex", "the season decides which crops exist at all"),
                     ("cached.Snapshot.Year", "and so does the year"),
                     ("cached.Snapshot.CatalogRevision", "a new publication can change which families are gated in"),
                     ("cached.Snapshot.DiscoveryRadius", "the window the rows were cut to must still be the window in force"),
                     ("cached.Snapshot.Capabilities", "the advertised capability set is what the family gates were evaluated against"),
                 })
        {
            predicate.Should().Contain(clause, $"the validity rule must keep comparing {clause}: {why}");
        }

        // THE NEGATIVE THAT KEEPS THE FIX: the published word may not decide reuse. A predicate that compares it again
        // answers `location_changed` on every ask inside a cabin while every value assertion above stays green.
        predicate.Should().NotContain(
            "cached.Snapshot.Location",
            "reuse is decided by the remembered `NameOrUniqueName`, never by the word the snapshot publishes");
    }

    [Fact]
    public void ALightRequestIsAbsentByDefault_SoEveryExistingCallerSendsTheSameFrame()
    {
        // ABSENT, not `false`: the payload every existing caller writes is `{}`, and a default that serialized would change
        // the frame of the model's own `stardew_observe`, the stale-snapshot re-take and every fixture in this repository.
        new BridgeObserveRequest().Light.Should().BeFalse("the default look is the census");
        string full = SerializedPayload(new BridgeObserveRequest());
        using (JsonDocument document = JsonDocument.Parse(full))
            document.RootElement.EnumerateObject().Should().BeEmpty("the census asks with an empty payload, as it always has");
        using (JsonDocument document = JsonDocument.Parse(SerializedPayload(new BridgeObserveRequest(Light: true))))
        {
            document.RootElement.EnumerateObject().Select(property => property.Name).Should().Equal("light");
            document.RootElement.GetProperty("light").GetBoolean().Should().BeTrue();
        }
    }

    [Fact]
    public void LightObservationRefreshesOtherFarmersLive_RatherThanReusingFrozenTeammateOutfitAndExertion()
    {
        string observeBody = MethodBody(
            WithoutComments(Read("integrations/stardew/BridgeSession.cs")),
            "out BridgeEnvelope<BridgeSnapshot>? snapshotResponse, out BridgeEnvelope<BridgeSnapshotDelta>? deltaResponse");
        observeBody.Should().Contain(
            "PartnerPresenceObserver.WithLiveOtherFarmers",
            "light body sync must delegate teammate presence/outfit/stamina refresh to PartnerPresenceObserver.WithLiveOtherFarmers");
        string helperBody = MethodBody(WithoutComments(Read("integrations/stardew/Sensory/PartnerPresenceObserver.cs")), "internal static BridgeSnapshot WithLiveOtherFarmers(");
        helperBody.Should().Contain(
            "DiscoverOtherFarmers",
            "WithLiveOtherFarmers must read live otherFarmers rows");
        helperBody.Should().Contain(
            "OtherFarmersOmitted =",
            "light body sync must keep omitted teammate count paired with the live OtherFarmers rows");
    }

    [Fact]
    public void PartnerPresenceSignatureDetectsOutfitExertionAndWitnessChangesWithoutMovementNoise()
    {
        var baseline = new[]
        {
            new BridgeOtherFarmerTarget(
                "player_1",
                "Farm",
                44,
                9,
                "MockPlayer",
                "up",
                "(T)Axe",
                "Axe",
                "idle",
                Emote: "none",
                HatDisplayName: "none",
                ShirtDisplayName: "Classic Overalls",
                PantsDisplayName: "Farmer Pants",
                BootsDisplayName: "none",
                StaminaBand: "normal",
                CaughtDisplayName: "none",
                WitnessedNpcEvents: Array.Empty<BridgeOtherFarmerNpcEvent>())
        };
        var movedOnly = new[] { baseline[0] with { X = 46, Y = 11 } };
        var hatEquipped = new[] { baseline[0] with { HatDisplayName = "草帽" } };
        var tired = new[] { baseline[0] with { StaminaBand = "low" } };
        var sitting = new[] { baseline[0] with { Doing = "sitting" } };
        var usingTool = new[] { baseline[0] with { Doing = "using_tool" } };

        string s0 = GameBuddy.Stardew.Sensory.PartnerPresenceObserver.BuildOtherFarmersPresenceSignature(baseline, 0);
        GameBuddy.Stardew.Sensory.PartnerPresenceObserver.BuildOtherFarmersPresenceSignature(movedOnly, 0).Should().Be(s0, "tile drift without presence edge stays quiet");
        GameBuddy.Stardew.Sensory.PartnerPresenceObserver.BuildOtherFarmersPresenceSignature(hatEquipped, 0).Should().NotBe(s0, "equipping a hat must change signature");
        GameBuddy.Stardew.Sensory.PartnerPresenceObserver.BuildOtherFarmersPresenceSignature(tired, 0).Should().NotBe(s0, "crossing stamina band must change signature");
        GameBuddy.Stardew.Sensory.PartnerPresenceObserver.BuildOtherFarmersPresenceSignature(sitting, 0).Should().NotBe(s0, "sitting down for a breather must change signature");
        GameBuddy.Stardew.Sensory.PartnerPresenceObserver.BuildOtherFarmersPresenceSignature(usingTool, 0).Should().Be(s0, "tool swings without posture rest stay quiet");
    }

    // ---- helpers -------------------------------------------------------------

    private static string Read(string relative) =>
        File.ReadAllText(Path.Combine(TestRepositoryPaths.FindRepositoryRoot(), relative));

    /// <summary>The body of `CreateBridgeSnapshot`, which is where every family the observation reads is named.</summary>
    private static string BuilderBody() =>
        MethodBody(WithoutComments(Read(ControllerPath)), "public BridgeSnapshot CreateBridgeSnapshot(");

    private static string SerializedPayload(BridgeObserveRequest request)
    {
        var scope = new BridgeScope("stardew", "save_01", "world_01", "player_01", "companion_01");
        var envelope = new BridgeEnvelope<BridgeObserveRequest>(
            BridgeProtocol.Version,
            "observe_light_01",
            "observe_light_01",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            scope,
            "observe_request",
            request);
        BridgeProtocol.TrySerialize(envelope, out string json, out string reason).Should().BeTrue(reason);
        using JsonDocument document = JsonDocument.Parse(json);
        return document.RootElement.GetProperty("payload").GetRawText();
    }

    /// <summary>A source-shape assertion must read CODE: a member named in a comment is not a member being compared.</summary>
    private static string WithoutComments(string source)
    {
        var result = new System.Text.StringBuilder(source.Length);
        bool inLine = false;
        bool inBlock = false;
        bool inString = false;
        bool inCharacter = false;
        for (int position = 0; position < source.Length; position++)
        {
            char current = source[position];
            char next = position + 1 < source.Length ? source[position + 1] : '\0';
            if (inLine)
            {
                if (current == '\n')
                {
                    inLine = false;
                    result.Append(current);
                }

                continue;
            }

            if (inBlock)
            {
                if (current == '*' && next == '/')
                {
                    inBlock = false;
                    position++;
                }
                else if (current == '\n')
                {
                    result.Append(current);
                }

                continue;
            }

            if (inString || inCharacter)
            {
                result.Append(current);
                if (current == '\\')
                {
                    if (next != '\0') result.Append(next);
                    position++;
                }
                else if (inString && current == '"')
                {
                    inString = false;
                }
                else if (inCharacter && current == '\'')
                {
                    inCharacter = false;
                }

                continue;
            }

            if (current == '/' && next == '/')
            {
                inLine = true;
                continue;
            }

            if (current == '/' && next == '*')
            {
                inBlock = true;
                position++;
                continue;
            }

            if (current == '"')
            {
                inString = true;
            }
            else if (current == '\'')
            {
                inCharacter = true;
            }

            result.Append(current);
        }

        return result.ToString();
    }

    private static string MethodBody(string source, string signature)
    {
        int index = source.IndexOf(signature, StringComparison.Ordinal);
        index.Should().BeGreaterThanOrEqualTo(0, $"{signature} must exist");
        int opening = source.IndexOf('{', index + signature.Length);
        opening.Should().BeGreaterThanOrEqualTo(0, $"{signature} must have a body");
        int depth = 0;
        for (int position = opening; position < source.Length; position++)
        {
            if (source[position] == '{') depth++;
            else if (source[position] == '}')
            {
                depth--;
                if (depth == 0) return source.Substring(opening, position - opening + 1);
            }
        }

        return source.Substring(opening);
    }
}
