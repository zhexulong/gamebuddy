namespace GameBuddy.Stardew;

/// <summary>The cross-day lifecycle, updated once per tick: the driver that walks a body to its bed and out of the night.</summary>
internal static class HostBodyDrivers
{
    /// <summary>Update the lifecycle once; a finished one stops being the driver.</summary>
    internal static SleepAndAdvanceDayLifecycle? PumpLifecycle(SleepAndAdvanceDayLifecycle? lifecycle) =>
        lifecycle is not null && lifecycle.Update() ? null : lifecycle;
}
