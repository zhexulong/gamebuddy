/**
 * Whether the game process is answering, what its threads are waiting on, and how much of the machine it holds.
 *
 * Read-only: nothing here kills or signals anything. Every probe distinguishes "the world answered", "the world is not
 * running" and "the probe itself failed", because the last one is not evidence about the world - measured 2026-10-19
 * (g70probe), a freeze recorded `game_responding=null` while collapsing a dead process into a failed query.
 */
import { execFileSync } from "node:child_process";

/**
 * Whether the game process is answering Windows messages, and how much CPU it has burned.
 *
 * Read-only, and matched by name because the runner does not receive the launched pid: nothing here kills or signals
 * anything, and an absent process answers `responded: null` rather than guessing.
 */
/**
 * The threads of the game process and what they are waiting on.
 *
 * The decisive reading after g80stall: BOTH timer-thread files stopped - the engine-frame writer and the watchdog's
 * fallback - while the process stayed alive, which points at the managed side as a whole rather than one blocked
 * thread. A thread-state census taken during the stall separates the remaining cases: every thread parked on one
 * lock (a managed deadlock), threads waiting on I/O, or a suspended runtime.
 *
 * Four different answers, four different values, each naming the pid it asked about: `no_game_process` (nothing to
 * census), `pid=<id>;process_without_threads`, `pid=<id>;threads=<n>;<groups>`, and `probe_unavailable:<why>` (the
 * query itself failing, which is NOT evidence about the world). They used to be ONE value, `unavailable` - and a
 * real artifact shows why that was unreadable: the same tick reported `game_cpu_s=539` from the process probe beside
 * it while the census said `unavailable`, so the reader could not tell a dead process from a threadless one from a
 * broken query (2026-10-19, multiday_routine).
 */
export function sampleGameThreads() {
  const query = () =>
    execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "$p = Get-Process -Name StardewModdingAPI,Stardew* -ErrorAction SilentlyContinue | Select-Object -First 1; " +
          'if ($null -ne $p) { [pscustomobject]@{ "pid" = $p.Id; "threadCount" = $p.Threads.Count; "census" = ' +
          '(($p.Threads | Group-Object ThreadState,WaitReason | ForEach-Object { "$($_.Count)x$($_.Name)" }) -join "|") } ' +
          "| ConvertTo-Json -Compress }",
      ],
      { encoding: "utf8", timeout: 8_000 },
    );
  let rows;
  try {
    rows = query();
  } catch (error) {
    return `probe_unavailable:${String(error?.message ?? error)
      .replace(/\s+/gu, " ")
      .slice(0, 120)}`;
  }
  const text = rows.trim();
  // An empty answer is Get-Process finding nothing, which is the only reading here that says the game is not running.
  if (text === "") return "no_game_process";
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return `probe_unavailable:unparseable_output:${text.slice(0, 120)}`;
  }
  const pid = Number.isInteger(parsed?.pid) ? String(parsed.pid) : "unknown";
  const census = typeof parsed?.census === "string" ? parsed.census.trim().replace(/\s+/gu, " ") : "";
  if (census === "") return `pid=${pid};process_without_threads`;
  const threadCount = Number.isInteger(parsed?.threadCount) ? String(parsed.threadCount) : "unknown";
  return `pid=${pid};threads=${threadCount};${census.slice(0, 400)}`;
}

/**
 * The reading for EVERY game process the query answered, or `null` when the answer was empty and the caller should say why.
 *
 * <p>
 * Its own exported function because the sum is the part that was wrong and the part a test can hold without a game: a paired
 * round runs two instances, and `Select-Object -First 1` measured whichever Windows listed first. Exported so the arithmetic
 * (two instances, one frozen, none at all) is asserted against text instead of against a live machine.
 * </p>
 */
export function describeGameProcesses(text) {
  const trimmed = String(text ?? "").trim();
  if (trimmed === "") return null;
  const parsed = JSON.parse(trimmed);
  const all = (Array.isArray(parsed) ? parsed : [parsed]).filter(
    (row) => row !== null && typeof row === "object",
  );
  if (all.length === 0) return null;
  const sum = (key) =>
    all.some((row) => typeof row[key] === "number")
      ? all.reduce((total, row) => total + (typeof row[key] === "number" ? row[key] : 0), 0)
      : null;
  const workingSet = sum("WorkingSet64");
  const privateBytes = sum("PrivateMemorySize64");
  const cpu = sum("CPU");
  return Object.freeze({
    // EVERY instance answers, because one frozen instance beside a healthy one IS the freeze this sampler exists to catch;
    // reading only the first would report the healthy one.
    responding: all.every((row) => row.Responding === true),
    instances: all.length,
    cpuSeconds: cpu === null ? null : Math.round(cpu * 1000) / 1000,
    // The game's own working set, summed over the instances. Without it a run that dies of memory exhaustion cannot say
    // whose: the harness records system-wide free memory and the Host's RSS, and never the processes that own most of the
    // machine. Measured 2026-11-09: `minFreeMb: 97` beside `hostRssMb: 934` on a machine whose rest state is 4.2 GB free
    // of 31 - a 934 MB process cannot account for that, so the attribute had no owner in any artifact.
    workingSetMb: workingSet === null ? null : Math.round(workingSet / (1024 * 1024)),
    privateMb: privateBytes === null ? null : Math.round(privateBytes / (1024 * 1024)),
    note: null,
  });
}

export function sampleGameProcess() {
  /**
   * Three different answers, three different values.
   *
   * `responding: false` is a live process that is not pumping messages - the signature of the engine-side freeze.
   * `responding: null` with `note: "no_game_process"` is a game that is not running. `note: "probe_unavailable"` is the
   * query itself failing, which is NOT evidence about the world: measured 2026-10-19 (g70probe), the sampler recorded
   * `game_responding=null` during a freeze in which the game was alive, collapsing two of these into one value.
   */
  const query = () =>
    execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        // EVERY INSTANCE, NOT THE FIRST ONE. A paired round runs TWO game processes (the MockPlayer's host and the AI
        // client) and `-First 1` measured whichever Windows listed first: the reading then described one instance while
        // the machine's commit was spent by two, which is why the attribute could not account for the pressure it was
        // collected to explain. MEASURED 2026-12-12: a round's own commit demand was ~4.3 GiB with both instances and
        // two Hosts running, and this sampler had been reporting a single process.
        "Get-Process -Name StardewModdingAPI,Stardew* -ErrorAction SilentlyContinue | Select-Object -Property Id,Responding,CPU,WorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", timeout: 8_000 },
    );

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const described = describeGameProcesses(query());
      if (described !== null) return described;
    } catch {
      // A failed query is not evidence; try once more, then say so.
    }
  }
  return Object.freeze({ responding: null, cpuSeconds: null, note: "probe_unavailable" });
}
