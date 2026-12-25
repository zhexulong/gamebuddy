import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * IS THE RUN STILL RUNNING?
 *
 * <p>
 * MEASURED 2026-12-07, `multiplayer-loop-6a7277a4`: the game and both SMAPI processes were gone at 03:48, the run's timeline
 * stopped growing at 04:07, and the loop runner was still waiting at 04:23 - I killed it by hand. Nothing in the loop asked
 * whether there was still anything to wait for, so a dead run looked exactly like a slow one until somebody read the clock.
 * </p>
 *
 * <p>
 * TWO SIGNALS, KEPT APART. A missing game process is proof the run is over. A timeline that stopped growing is evidence
 * only: the Mod writes on its own cadence, and a save/load pause or a long menu can silence it for a while. So a missing
 * process ends the run after one confirmation reading, while silence alone has to outlast a much longer window before it is
 * reported - and it is reported as `stalled`, not as `ended`, because the two mean different things to whoever reads it.
 * </p>
 */

/** How long the timeline may stay silent before the run is called stalled rather than slow. */
export const STALLED_AFTER_MS = 10 * 60 * 1000;

/** How many consecutive readings must agree before either signal is acted on. */
export const CONFIRMATION_READINGS = 2;

/**
 * One reading, judged. `gameProcesses` is the count of live Stardew/SMAPI processes; `silentForMs` is how long the run's
 * own timeline has gone unwritten; `readingsSayingTheSame` counts how many consecutive polls agreed with this one.
 *
 * Answers `null` while the run is still alive, and a named code when it is not.
 */
export function livenessVerdict({
  gameProcesses,
  silentForMs,
  readingsSayingTheSame,
  stalledAfterMs = STALLED_AFTER_MS,
}) {
  if (!Number.isFinite(gameProcesses) || !Number.isFinite(silentForMs)) return null;
  const confirmed = readingsSayingTheSame >= CONFIRMATION_READINGS;
  if (gameProcesses === 0) return confirmed ? "runtime_ended:no_game_process" : null;
  if (silentForMs >= stalledAfterMs)
    return confirmed ? `runtime_stalled:no_timeline_write_for_${String(Math.round(silentForMs / 1000))}s` : null;
  return null;
}

/**
 * WHAT A FINISHED RUN ROOT SAYS ABOUT HOW THE RUN ENDED.
 *
 * Reads the newest write among the files every run writes, so a run that stopped producing anything sixteen minutes before
 * it was killed says so in its own report instead of looking like an ordinary slow run. Frame-process liveness is not
 * measured here: it belongs to a live poller, and this reads what survived on disk.
 */
export function readRunLiveness({ runRoot, nowMs = Date.now(), stalledAfterMs = STALLED_AFTER_MS }) {
  if (typeof runRoot !== "string" || runRoot.length === 0) return null;
  const files = ["trace/timeline.jsonl", "probe/logs/host.stdout.log", "probe/logs/ai-client.stdout.log"];
  const written = files
    .map((relative) => join(runRoot, relative))
    .filter((path) => existsSync(path))
    .map((path) => statSync(path).mtimeMs)
    .filter((ms) => Number.isFinite(ms));
  if (written.length === 0)
    return Object.freeze({
      verdict: "not_measured",
      detail: `${String(files.length)} file(s) looked for, none written`,
    });
  const silentForMs = Math.max(0, nowMs - Math.max(...written));
  const seconds = String(Math.round(silentForMs / 1000));
  return Object.freeze({
    verdict: silentForMs >= stalledAfterMs ? `runtime_stalled:no_write_for_${seconds}s` : "runtime_wrote_at_exit",
    detail: `newest write ${seconds}s before the report was written`,
  });
}
