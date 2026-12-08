using Microsoft.Xna.Framework;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// ONE ENTRY FOR LIGHTING AN ENGINE SWING, so every animated tool action aims the same way.
///
/// <para>
/// A handler that calls <c>BeginUsingTool</c> itself has to remember the engine's aim, the charge, the release, and the
/// difference between "my swing started" and "the previous one is still animating". Three of those have been got wrong by a
/// separate handler at least once (<c>till_soil</c> aimed by a stale click point, measured `bdc21ca6`; a second swing
/// accepted while the first was animating, measured `485147d9`). So the sequence lives here, once.
/// </para>
///
/// <para>
/// THE AIM IS THE PROBE'S, NOT A FIELD ON THE ACTOR: <see cref="ManagedToolSwingProbe"/> answers
/// <c>GetToolLocation</c> for this tile while the swing is in flight, which is the same answer on the click path and on the
/// facing path. <see cref="ReleaseManagedToolSwing"/> is the other half and must run on every exit - settlement,
/// cancellation, or a swing that never started.
/// </para>
/// </summary>
internal sealed partial class ExecutionManager
{
    /// <summary>
    /// Lights one swing at <paramref name="tileX"/>,<paramref name="tileY"/> and returns whether the engine took it.
    ///
    /// <para>
    /// <c>false</c> means the engine did not light a swing for this call (something else is animating), and the caller must
    /// refuse by name instead of reporting an <c>Accepted</c> the engine never agreed to.
    /// </para>
    /// </summary>
    internal static bool StartManagedToolSwing(int tileX, int tileY, int charge)
    {
        ManagedToolSwingProbe.Arm(tileX, tileY);
        FaceTileForToolSwing(Game1.player, tileX, tileY);
        Game1.player.toolPower.Value = charge;
        // The RELEASE is what starts the engine's swing (the animation runs from `EndUsingTool`, not from the begin).
        Game1.player.BeginUsingTool();
        Game1.player.EndUsingTool();
        if (Game1.player.UsingTool) return true;
        // A CHARGE NOBODY TOOK IS A CHARGE LEFT ON THE HAND, which holds the body forever (`toolPower != 0` is part of the
        // physical-embodiment predicate). The engine zeroes `toolPower` when its own animation ends, so the only path that needs
        // this restore is the one where no animation started.
        Game1.player.toolPower.Value = 0;
        ReleaseManagedToolSwing();
        return false;
    }

    /// <summary>Gives the engine's own aim back. Idempotent, and safe to call from a tick where no swing exists.</summary>
    internal static void ReleaseManagedToolSwing() => ManagedToolSwingProbe.Release();

    /// <summary>
    /// What a landed hoe swing did: the soil the engine wrote, the tiles around the target that changed since the scan taken
    /// when the swing was lit, and the stamina the swing cost. Read HERE, after <c>UsingTool</c> cleared, because the frame
    /// after the landing describes the use rather than the tick it was asked in.
    /// </summary>
    private static ManagedSwingSettlement SettleSoilTillingSpec(ExecutionManager manager, LocalManagedSwingSpec swing)
    {
        StardewValley.GameLocation? soilLocation = Game1.getLocationFromName(swing.Location);
        StardewValley.TerrainFeatures.HoeDirt? dirt = soilLocation?.GetHoeDirtAtTile(new Vector2(swing.TargetX, swing.TargetY));
        HashSet<Vector2> after = AreaToolFootprint.Observe(
            swing.TargetX,
            swing.TargetY,
            scanTile => soilLocation?.GetHoeDirtAtTile(scanTile) is not null);
        List<Vector2> changed = AreaToolFootprint.Changed(swing.ScanBefore, after);
        float staminaAfter = Game1.player.Stamina;
        float staminaDelta = staminaAfter - swing.StaminaBefore;
        (ExecutionState state, string reason) =
            ExecutionManager.PostconditionVerdict(dirt is not null, "soil_tilled", "soil_postcondition_unavailable");
        string evidence = $"location={swing.Location};target={swing.TargetX},{swing.TargetY};before={swing.Before};after={(dirt is null ? "none" : "HoeDirt")};stamina_before={swing.StaminaBefore.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture)};stamina_after={staminaAfter.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture)};stamina_delta={staminaDelta.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture)};expected_stamina_cost={swing.ExpectedStaminaCost.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture)};charge_requested={swing.Charge.ToString(System.Globalization.CultureInfo.InvariantCulture)};charge_applied={swing.Charge.ToString(System.Globalization.CultureInfo.InvariantCulture)};window={AreaToolFootprint.Window(swing.TargetX, swing.TargetY)};tiles_changed={changed.Count.ToString(System.Globalization.CultureInfo.InvariantCulture)};changed={AreaToolFootprint.Format(changed)}";
        return new ManagedSwingSettlement(state, reason, evidence, changed);
    }
}
