using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew;

/// <summary>
/// WHAT A LANDED WATERING IS WORTH, decided from two readings and nothing else.
///
/// <para>
/// The engine plays the swing on later frames, so the decision cannot live in the handler that accepted the request. Keeping it a
/// pure function is what lets the rule be tested where the engine cannot follow: the headless fixture cannot load the water
/// sprite the swing spawns (<c>TemporaryAnimatedSprite.loadTexture</c>), so "does a dry tile that came back wet count" is proven
/// here and the engine's landing is proven by a live run's receipt.
/// </para>
///
/// <para>
/// ONE ASYMMETRY IS DELIBERATE: a tile that was ALREADY wet is <c>Succeeded</c>, not <c>Uncertain</c>. The engine answered the use,
/// the tile is in the state the request asked for, and the reason code names the clause that says so - the same reading
/// <c>TileTargetSettledBy</c> mints for the pre-swing path.
/// </para>
/// </summary>
internal static class CropWaterSettlement
{
    internal const string Watered = "crop_watered";

    internal const string Unavailable = "crop_water_postcondition_unavailable";

    internal static (ExecutionState State, string ReasonCode) Verdict(bool beforeWatered, bool afterWatered, string alreadyWateredReasonCode)
    {
        if (beforeWatered) return (ExecutionState.Succeeded, alreadyWateredReasonCode);
        return afterWatered
            ? (ExecutionState.Succeeded, Watered)
            : (ExecutionState.Uncertain, Unavailable);
    }
}
