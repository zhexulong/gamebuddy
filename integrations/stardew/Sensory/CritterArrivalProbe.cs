using System;
using System.Reflection;
using HarmonyLib;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;

namespace GameBuddy.Stardew.Sensory;

/// <summary>
/// The engine's own critter arrivals, observed where they happen: a Harmony postfix on
/// <c>GameLocation.addJumperFrog</c>, the one method that makes a frog jump.
///
/// <para>
/// WHY A PATCH AND NOT A POLL. The alternative is diffing <c>GameLocation.critters</c> every frame, which reads the whole
/// list sixty times a second to notice something that happens a few times a day. The postfix runs only when the engine
/// actually puts an animal into the world, and it runs on the game thread with the engine's own arguments.
/// </para>
///
/// <para>
/// WHAT THE TWO CONSTANTS ARE, and why they are here rather than in the fact. `addJumperFrog` is what the engine calls to
/// spawn a frog, and the only caller of it in the shipped 1.6 assembly is `Object.cutWeed` (17,741 method bodies examined,
/// one caller), so the species and the disturbing action are facts about THIS ENTRY POINT. A second entry point - the
/// shaken-tree squirrel, the rabbit - arrives as its own postfix with its own pair rather than through a table that guesses.
/// </para>
///
/// <para>
/// NOTHING ABOUT THE WORLD FACT IS DECIDED HERE. Whether the animal appeared in her own location, whether it is within the
/// radius she can see, whether today has already told her about this species on this map, and whether anything leaves at all
/// belong to <see cref="StardewSalientEventHooks.OnCritterArrived"/> and <see cref="NoticedCritters"/>; this class only says
/// that the engine made one.
/// </para>
/// </summary>
internal static class CritterArrivalProbe
{
    /// <summary>The species `addJumperFrog` spawns, in the word the fact publishes.</summary>
    internal const string FrogSpecies = "frog";

    /// <summary>The published action whose engine path calls `addJumperFrog` (`Object.cutWeed`).</summary>
    internal const string FrogDisturbedBy = "cut_weeds";

    private static Action<GameLocation, int, int, string, string>? report;

    /// <summary>
    /// Installs the postfix. Returns null when it took, or the reason it did not - a probe whose target has moved does not
    /// crash, so the absence has to be named somewhere or the channel is quietly dead.
    /// </summary>
    internal static string? TryInstall(Harmony harmony, Action<GameLocation, int, int, string, string> sink, IMonitor? monitor = null)
    {
        MethodInfo? target = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.GameLocationAddJumperFrog);
        MethodInfo? postfix = AccessTools.Method(typeof(CritterArrivalProbe), nameof(AddJumperFrogPostfix));
        if (target is null || postfix is null) return "GameLocation.addJumperFrog is not in this build of Stardew";

        report = sink;
        try
        {
            harmony.Patch(target, postfix: new HarmonyMethod(postfix));
        }
        catch (Exception error)
        {
            // A postfix that binds by name fails HERE, not at the frog: `tileLocation` is the engine's own parameter name,
            // and a rename would otherwise take the whole Mod load down with it.
            return $"patching {target.DeclaringType?.FullName}.{target.Name} failed: {error.GetType().Name}";
        }

        monitor?.Log(
            $"GameBuddy critter-arrival observation installed on {target.DeclaringType?.FullName}.{target.Name}.",
            LogLevel.Trace);
        return null;
    }

    /// <summary>
    /// The engine has just built a `Frog` from <paramref name="tileLocation"/> and added it to the location's own
    /// `critters`; the argument is in TILES (the `Frog` constructor is the one that multiplies by 64). The parameter name is
    /// the engine's own (`addJumperFrog(Vector2 tileLocation)`), because a Harmony postfix binds an original argument by
    /// name.
    /// </summary>
    private static void AddJumperFrogPostfix(GameLocation __instance, Vector2 tileLocation) =>
        report?.Invoke(__instance, (int)tileLocation.X, (int)tileLocation.Y, FrogSpecies, FrogDisturbedBy);
}
