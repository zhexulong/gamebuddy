using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew;

/// <summary>
/// WHAT A LANDED DIG IS WORTH, decided from three readings and nothing else.
///
/// <para>
/// The dig's success is a reading of the tile after the engine's swing: the spot is gone, the ground it left is `HoeDirt` with no crop
/// planted in it, and the tile did not already carry that dirt before the swing (a tile that did is not a dig that produced it).
/// Keeping the rule pure is the same split `CropWaterSettlement` makes and for the same measured reason: the landing spawns debris
/// sprites headless cannot load, so the rule is tested directly and the engine's landing is a live receipt's job.
/// </para>
/// </summary>
internal static class ArtifactSpotSettlement
{
    internal const string Dug = "artifact_spot_dug";

    internal const string Unavailable = "artifact_spot_postcondition_unavailable";

    internal static (ExecutionState State, string ReasonCode) Verdict(
        bool hoeDirtPresentBefore,
        bool sourcePresentAfter,
        bool hoeDirtPresentAfter)
    {
        bool dug = !hoeDirtPresentBefore && !sourcePresentAfter && hoeDirtPresentAfter;
        return dug
            ? (ExecutionState.Succeeded, Dug)
            : (ExecutionState.Uncertain, Unavailable);
    }
}
