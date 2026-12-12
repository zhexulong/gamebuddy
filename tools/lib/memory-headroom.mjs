import { spawnSync } from "node:child_process";

/**
 * How much COMMIT CHARGE has to be left before a live run is allowed to start.
 *
 * <p>
 * Commit, not free physical memory: Windows refuses `CreateProcess` with `ERROR_NOT_ENOUGH_MEMORY (0x800700e8)` when the commit
 * limit is reached, and that is the failure MEASURED in this repository - the launch-parity fixture could not be started while
 * `Win32_OperatingSystem` reported 66.07 GB committed of a 74.36 GB limit, and the very same binary ran to exit 0 a minute later.
 * A run that starts here spends its first minutes spawning roles and PowerShelves, which is exactly what pushes a nearly-full
 * commit over the edge.
 * </p>
 * <p>
 * FIVE GIBIBYTES, FROM A MEASUREMENT OF A ROUND RATHER THAN A ROUND NUMBER. Sampled every 15 s through
 * `multiplayer-loop-460e2549` (2026-12-12): free commit fell from 7.71 GiB to a floor of 4.45 GiB of a 70.2 GiB limit, so a
 * paired round - two game instances in `background` window mode, two Hosts, one driver - spends about 3.3 GiB and its peak is
 * 3.5 GiB rounded up. Five leaves 1.5 GiB of headroom for the spikes this floor exists for; the eight it replaced came from
 * dividing one transient failure (8.29 GiB free when `CreateProcess` answered 0x800700e8, commit `76f59cc7f`) down to a round
 * number, which refused rounds that would have run and taught operators to diagnose the same three processes by hand.
 * </p>
 */
export const MIN_FREE_COMMIT_BYTES = 5 * 1024 ** 3;

/** The verdict for one reading: `null` when there is room, a stable code otherwise. Nothing is rounded away. */
export function commitVerdictFrom(reading, minimumBytes = MIN_FREE_COMMIT_BYTES) {
  if (reading === null || reading === undefined || reading.state !== "measured") return "commit_unmeasured";
  if (typeof reading.freeBytes !== "number" || !Number.isFinite(reading.freeBytes)) return "commit_unmeasured";
  if (reading.freeBytes >= minimumBytes) return null;
  return `commit_below_threshold:${(reading.freeBytes / 1024 ** 3).toFixed(1)}`;
}

/**
 * The machine's commit headroom right now, or `unmeasured`.
 *
 * <p>
 * One PowerShell process asks the operating system, because Windows does not expose the commit limit to Node. "Unmeasured" is a
 * reading of its own: a run that cannot ask is not a run that has room, and the caller says which of the two zeros it hit.
 * </p>
 */
export function readCommitCharge({ platform = process.platform, timeoutMs = 5_000 } = {}) {
  if (platform !== "win32") return Object.freeze({ state: "unmeasured" });
  const script =
    "$os = Get-CimInstance Win32_OperatingSystem; " +
    "[Console]::Out.WriteLine([string]$os.TotalVirtualMemorySize + ' ' + [string]$os.FreeVirtualMemory)";
  const result = spawnSync(
    "powershell",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { encoding: "utf8", timeout: timeoutMs, windowsHide: true },
  );
  if (result.status !== 0 || typeof result.stdout !== "string") return Object.freeze({ state: "unmeasured" });
  const [totalKb, freeKb] = result.stdout.trim().split(/\s+/u).map(Number);
  if (!Number.isFinite(totalKb) || !Number.isFinite(freeKb)) return Object.freeze({ state: "unmeasured" });
  return Object.freeze({ state: "measured", freeBytes: freeKb * 1024, totalBytes: totalKb * 1024 });
}
