using System;
using HarmonyLib;
using Microsoft.Xna.Framework;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// THE ONE PLACE THAT DECIDES WHICH TILE AN ANIMATED TOOL USE WORKS.
///
/// <para>
/// A swing the engine plays does not take a tile as an argument: <c>Tool.beginUsing</c>, <c>MilkPail.beginUsing</c> /
/// <c>Shears.beginUsing</c> and <c>Farmer.useTool</c> all ask <c>who.GetToolLocation()</c>, whose answer is
/// <c>lastClick</c> when the mouse was visible that frame and the facing tile otherwise
/// (<c>Character.cs:1243-1250</c>, <c>:1193-1241</c>). Writing <c>lastClick</c> to steer it is a fallback that only works
/// on one of those two paths - measured `bdc21ca6` (5 of 22 <c>till_soil</c> receipts spent stamina and tilled nothing at
/// the requested tile on the click path) and, in the other direction, a headless process where
/// <c>!Game1.wasMouseVisibleThisFrame</c> forces <c>ignoreClick = true</c> and the same write is silently ignored.
/// </para>
///
/// <para>
/// So the override happens at the ONE point both paths share: a Postfix on
/// <c>Character.GetToolLocation(Vector2, bool)</c> - the overload the one-argument form delegates to - which answers the
/// armed tile's centre while a managed swing is in flight, and only for <c>Game1.player</c>. Nothing about the cursor, the
/// gamepad, or the facing can change that answer, and <see cref="Release"/> puts the engine's own answer back the moment
/// the swing settles or is cancelled, so no later action inherits this one's target.
/// </para>
/// </summary>
internal static class ManagedToolSwingProbe
{
    private static readonly object Sync = new();

    private static (int X, int Y)? armed;

    /// <summary>Whether a managed swing currently owns the engine's aim.</summary>
    internal static bool IsArmed
    {
        get
        {
            lock (Sync) return armed is not null;
        }
    }

    /// <summary>The installed patch, or null when this process never installed one (a fixture that drives the manager directly).</summary>
    internal static Harmony? Installed { get; private set; }

    /// <summary>
    /// Installs the Postfix, and returns null on success or the reason on failure - a silent absence would be
    /// indistinguishable from a world where every swing happened to be aimed correctly.
    /// </summary>
    internal static string? TryInstall(Harmony harmony, Action<string> log)
    {
        System.Reflection.MethodInfo? target = typeof(Character).GetMethod(
            nameof(Character.GetToolLocation),
            new[] { typeof(Vector2), typeof(bool) });
        if (target is null) return "Character.GetToolLocation(Vector2, bool) was not found";
        if (target.ReturnType != typeof(Vector2)) return $"GetToolLocation returns {target.ReturnType.Name}, not Vector2";
        try
        {
            harmony.Patch(
                target,
                prefix: new HarmonyMethod(
                    typeof(ManagedToolSwingProbe).GetMethod(
                        nameof(BeforeGetToolLocation),
                        System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic)!));
        }
        catch (Exception error)
        {
            return error.Message;
        }

        Installed = harmony;
        log($"GameBuddy managed tool swing owns GetToolLocation while a swing is armed ({target.DeclaringType?.Name}).");
        return null;
    }

    /// <summary>Arms the tile centre every <c>GetToolLocation</c> answer will read until the swing ends.</summary>
    internal static void Arm(int tileX, int tileY)
    {
        lock (Sync) armed = (tileX, tileY);
    }

    /// <summary>Gives the engine's own answer back. Called on settlement, cancellation and every applied exit.</summary>
    internal static void Release()
    {
        lock (Sync) armed = null;
    }

    /// <summary>The engine's own two-argument answer, for a caller that needs to compare the override with the world.</summary>
    internal static Vector2 CentreOf(int tileX, int tileY) => new((tileX * 64) + 32, (tileY * 64) + 32);

    /// <summary>
    /// Skips the engine's own answer while a swing is armed, instead of correcting it afterwards: the original body reads state
    /// this process may not have (measured: a <c>NullReferenceException</c> inside it when <c>wasMouseVisibleThisFrame</c> is true
    /// and the actor came from an uninitialized instance), and a Postfix would run only after that throw.
    /// </summary>
    private static bool BeforeGetToolLocation(Character __instance, ref Vector2 __result)
    {
        if (!ReferenceEquals(__instance, Game1.player)) return true;
        // THE ARM IS A CLAIM ABOUT A SWING, NOT A GLOBAL AIM: with nothing animating there is no swing to aim, so an arm that was
        // never released is inert instead of poisoning the next action. Measured the first time this probe ran: a leaked arm made
        // 175 unrelated integration cases read a stale tile, because a process-wide patch inherits whatever the last swing left.
        if (!Game1.player.UsingTool) return true;
        (int X, int Y)? target;
        lock (Sync) target = armed;
        if (target is null) return true;
        __result = CentreOf(target.Value.X, target.Value.Y);
        return false;
    }
}
