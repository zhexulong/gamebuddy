using System;
using System.Reflection;
using System.Threading;
using HarmonyLib;
using StardewValley;
using StardewValley.TerrainFeatures;

namespace GameBuddy.Stardew;

/// <summary>
/// Fixture-only hook ensuring <c>Farm.addCrows</c> yields at least one real crow crop loss on the target morning
/// when armed by <c>HostPlayerScriptCoopActions.TryArmCrowNight</c>. Runs strictly inside the engine's own
/// <c>Farm.addCrows()</c> path (preserving real <c>HoeDirt.destroyCrop</c> + <c>spawnCrowEvent.Fire</c>).
/// </summary>
internal static class HostCrowNightFixture
{
    private const int MaxAddCrowsRetries = 32; // policy-anchor: contracts/policy-bounds.v1.json
    private static int armedTargetDay;
    private static bool inRetry;
    private static int installed;

    internal static int ArmedTargetDay => Volatile.Read(ref armedTargetDay);

    internal static void ArmForNextDay(int targetTotalDays) =>
        Volatile.Write(ref armedTargetDay, targetTotalDays > 0 ? targetTotalDays : 0);

    internal static void Clear() => Volatile.Write(ref armedTargetDay, 0);

    internal static int CountEligibleCrops(Farm farm)
    {
        int count = 0;
        foreach (TerrainFeature feature in farm.terrainFeatures.Values)
        {
            if (feature is HoeDirt { crop: { } crop } && !crop.dead.Value && crop.currentPhase.Value > 1)
                count += 1;
        }
        return count;
    }

    internal static string? TryInstall(Harmony harmony, Action<string> logWarning)
    {
        if (Interlocked.CompareExchange(ref installed, 1, 0) != 0)
            return null;
        MethodInfo? addCrows = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.FarmAddCrows);
        if (addCrows is null)
        {
            Interlocked.Exchange(ref installed, 0);
            string reason = $"missing_target:{HarmonyEngineTargetCatalog.FarmAddCrows.Id}";
            logWarning($"GameBuddy crow-night fixture hook not installed: {reason}.");
            return reason;
        }
        harmony.Patch(
            addCrows,
            prefix: new HarmonyMethod(typeof(HostCrowNightFixture), nameof(AddCrowsPrefix)),
            postfix: new HarmonyMethod(typeof(HostCrowNightFixture), nameof(AddCrowsPostfix)));
        return null;
    }

    internal static void EnsureInstalledForFixture() =>
        TryInstall(new Harmony("gamebuddy.stardew.crow-night-fixture"), static _ => { });

    private static void AddCrowsPrefix(Farm __instance, out int __state)
    {
        int targetDay = Volatile.Read(ref armedTargetDay);
        if (!Game1.IsMasterGame || inRetry || targetDay <= 0 || Game1.Date?.TotalDays != targetDay)
        {
            __state = -1;
            return;
        }
        __state = CountEligibleCrops(__instance);
    }

    private static void AddCrowsPostfix(Farm __instance, int __state)
    {
        if (__state <= 0 || inRetry || !Game1.IsMasterGame)
            return;
        try
        {
            inRetry = true;
            for (int attempt = 0; attempt < MaxAddCrowsRetries && CountEligibleCrops(__instance) >= __state; attempt += 1)
            {
                __instance.addCrows();
            }
        }
        finally
        {
            inRetry = false;
            Clear();
        }
    }
}
