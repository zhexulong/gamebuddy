using StardewValley;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

/// <summary>
/// Whether the native save menu the Mod opened is still standing after the engine finished saving.
///
/// <para>
/// <c>SaveGameMenu.readyToClose()</c> is false by design (<c>SaveGameMenu.cs:50-53</c>) and only <c>complete()</c> clears
/// <c>Game1.game1.IsSaving</c> (<c>:43</c>), so a menu the Mod opens outside the end-of-night flow is never closed by any
/// regular path - and a standing menu stops every later tick (measured: the host froze at 96 ticks while the client ran).
/// </para>
/// </summary>
internal static class NativeSaveMenuGate
{
    /// <summary>True when that menu is still open and the engine is no longer saving.</summary>
    internal static bool IsStandingAfterSaving(bool openedByThisProcess)
    {
        if (!openedByThisProcess)
            return false;
        if (Game1.activeClickableMenu is not SaveGameMenu)
            return false;
        return !Game1.game1.IsSaving;
    }
}
