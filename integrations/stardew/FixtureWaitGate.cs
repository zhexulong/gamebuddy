namespace GameBuddy.Stardew;

/// <summary>
/// Whether this process must hold its native-readiness line until its own fixture has armed.
///
/// <para>
/// ONLY THE PROCESS THAT ARMS THE FIXTURE WAITS FOR IT. Every scenario but the paired one runs in the AI client, so an
/// armed host waited for a flag only the client can set and never printed `native world ready for save ...` (measured
/// `sweep-gate-135714`). The paired world is the other exception: a farmhand can only join a LAN server this branch
/// starts, so waiting for a joined fixture there deadlocked the run.
/// </para>
/// </summary>
internal static class FixtureWaitGate
{
    internal static bool MustWaitForFixture(string scenario, bool fixtureInitialized, bool thisProcessArmsFixtures) =>
        scenario.Length > 0
        && !fixtureInitialized
        && scenario != "native_paired_companion_v1"
        && thisProcessArmsFixtures;
}
