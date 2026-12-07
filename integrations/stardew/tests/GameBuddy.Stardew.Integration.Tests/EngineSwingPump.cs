using System;
using GameBuddy.Stardew;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;

/// <summary>
/// One headless frame of the engine's tool swing: the actor's own sprite animation followed by the manager's own tick.
///
/// <para>
/// A tool use is a multi-tick lifecycle - <c>Farmer.BeginUsingTool</c> arms it, the sprite's frame table carries
/// <c>Farmer.useTool</c> at the frame that lands the effect and <c>Farmer.canMoveNow</c> at the frame that clears
/// <c>Farmer.UsingTool</c> (FarmerSprite.cs:1435-1466) - and a test that wants a terminal from a later tick has to run
/// both halves. It advances the ENGINE's animation through the engine's own <c>checkForSingleAnimation</c>; no frame
/// counter is written here.
/// </para>
/// </summary>
internal static class EngineSwingPump
{
    /// <summary>One engine frame. The sprite's own per-frame intervals decide how many of these a frame lasts.</summary>
    private static readonly GameTime Frame = new(TimeSpan.Zero, TimeSpan.FromMilliseconds(16));

    /// <summary>
    /// Runs frames until <paramref name="requestId"/> reads as a terminal other than <c>Accepted</c>, and answers the
    /// number of frames that took. The limit is the test's own bound on a swing that never settles, not a product budget.
    /// </summary>
    internal static int UntilSettled(ExecutionManager executions, string requestId, int limit = 600)
    {
        int frames = 0;
        while (frames < limit)
        {
            if (executions.TryGetReceipt(requestId, out LocalExecutionReceipt receipt)
                && receipt.State != ExecutionState.Accepted)
            {
                return frames;
            }

            Game1.player.FarmerSprite.checkForSingleAnimation(Frame);
            executions.Update();
            frames++;
        }

        return frames;
    }
}
