using System.Text.RegularExpressions;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The spellings that mean "this handler begins a walk", declared once for the gates that read handler source.
///
/// <para>
/// Six markers because there are six seams, not because the fact has six meanings: the tool family's approach leg,
/// the building-contact form of it, <c>pickup_item</c>'s own debris approach, the tile-target request seam, and the
/// two shapes it hands on to. They live here rather than inside one gate because two gates ask the same question
/// about the same text - <c>ApproachDeclarationCoverageTests</c> asks whether every walking row SAYS it walks, and
/// <c>ApproachBeforeRefusalTests</c> asks whether every row that declares a reach either walks or says what stopped
/// it - and a second copy of the list is a disagreement scheduled for the day a seventh seam appears.
/// </para>
/// </summary>
internal static class HandlerApproachFacts
{
    internal static readonly string[] ApproachLegMarkers =
    {
        "TryBeginToolApproach(",
        "TryBeginBuildingApproach(",
        "new LocalMoveSpec(",
        "new LocalApproachSpec(",
        "new LocalItemPickupSpec(",
        "this.RequestLocalTileTarget(",
    };

    /// <summary>Does this handler body begin a walk? Comments must already be stripped by the caller.</summary>
    internal static bool BeginsAnApproachLeg(string body) =>
        Array.Exists(ApproachLegMarkers, marker => body.Contains(marker, StringComparison.Ordinal));

    /// <summary>The seam itself: its overloads call each other, so a walk that expanded it would find it in every path.</summary>
    private const string SeamMethod = "RequestLocalTileTarget";

    /// <summary>
    /// A call the request path continues through. UNQUALIFIED COUNTS TOO: a gate lambda hands the seam a predicate by its
    /// own name (`DescribePlantSeedRefusal(...)`, a static member of the same partial class), and a reader that only saw
    /// `this.` would stop at the gate and report the action as never resolving its slot - measured: that is exactly what
    /// it said about `plant_seed`, `fertilize_tile` and `bait_crab_pot` for one run after the predicate moved there.
    /// </summary>
    private static readonly Regex RequestHalfCall = new(@"(?:this[.])?(?<method>\w+)\(", RegexOptions.CultureInvariant);

    /// <summary>
    /// The whole REQUEST PATH one handler arm reaches, joined: its own body first, then every request half it calls, to
    /// a bounded depth. A request half that hands its reach-then-approach arm to a private sibling (the merged
    /// `pickup_item` does: the public half dispatches to `RequestLocalForagePickup`, which begins the leg) is otherwise
    /// reported as legless by a reader that only looks at the arm.
    /// </summary>
    internal static string RequestPath(IReadOnlyDictionary<string, string> sources, string arm)
    {
        var parts = new List<string>();
        var pending = new Queue<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal) { SeamMethod };
        pending.Enqueue(arm);
        while (pending.Count > 0 && parts.Count < 12)
        {
            string method = pending.Dequeue();
            if (!seen.Add(method)) continue;
            if (HandlerSourceFacts.MethodSite(sources, method) is not { } site) continue;

            string body = HandlerSourceFacts.StripLineComments(site.Body);
            parts.Add(body);
            foreach (Match call in RequestHalfCall.Matches(body))
            {
                string called = call.Groups["method"].Value;
                if (IsRequestHalf(called) && !seen.Contains(called)) pending.Enqueue(called);
            }
        }

        return string.Join("\n", parts);
    }

    /// <summary>
    /// The declarations a request path can continue through - and <c>Execute*</c> is one of them, because the receipt is
    /// minted there, and so is <c>Describe&lt;Action&gt;Refusal</c>, because that is where the target decision itself
    /// now lives: a request half hands its gate that function and its body asks the same one.
    /// </summary>
    private static bool IsRequestHalf(string method) =>
        method.StartsWith("RequestLocal", StringComparison.Ordinal)
        || method.StartsWith("Execute", StringComparison.Ordinal)
        || (method.StartsWith("Describe", StringComparison.Ordinal) && method.EndsWith("Refusal", StringComparison.Ordinal));
}
