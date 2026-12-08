using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew;

/// <summary>
/// WHAT A LANDED REFILL IS WORTH, decided from four readings and nothing else.
///
/// <para>
/// A refill is the can the request filled coming back to its own maximum, in the hand the request put it in. Both halves matter: a can
/// that reached `waterCanMax` but left the pack is not a refill she can use, and a can still in the pack that did not fill is not one
/// either. Pure for the reason the other three settlements are: the effect lands inside the engine's own `useTool` frame, so the rule is
/// tested directly and the landing is a live receipt's job.
/// </para>
/// </summary>
internal static class RefillSettlement
{
    internal const string Refilled = "watering_can_refilled";

    internal const string Unavailable = "watering_can_refill_postcondition_unavailable";

    internal static (ExecutionState State, string ReasonCode) Verdict(int waterBefore, int waterAfter, int waterMax, bool canStillInHand)
    {
        bool refilled = canStillInHand && waterBefore >= 0 && waterMax > 0 && waterBefore < waterMax && waterAfter == waterMax;
        return refilled
            ? (ExecutionState.Succeeded, Refilled)
            : (ExecutionState.Uncertain, Unavailable);
    }
}
