import { existsSync, readdirSync, statSync, copyFileSync } from "node:fs";
import { join } from "node:path";

/**
 * THE MOD'S OWN TRACE, BROUGHT INTO THE RUN IT BELONGS TO.
 *
 * <p>
 * `ModTraceRecorder` writes `gamebuddy-trace-<timestamp>.json` beside the game's SMAPI log, which is the machine's
 * `StardewValley/ErrorLogs` directory - NOT the run root. So a finished run's own `trace/` holds the Host timeline and no
 * Mod spans at all, and both gates that read spans answer `not_measured`: measured `multiplayer-loop-8767855b`, whose
 * report says `TIME game thread: not_measured (no Mod trace read)` while the file it wanted was sitting in AppData the
 * whole time.
 * </p>
 *
 * <p>
 * WHICH TRACES BELONG TO THIS RUN: the ones written after it started. A profile directory accumulates a trace per launch,
 * and a sibling lane's client writes into the same machine directory, so the run's start is the only bound that separates
 * ours from theirs - a trace that predates the launch is not this run's evidence.
 * </p>
 */
export function collectModTraces({ errorLogsDir, runStartedAtMs, destinationDir }) {
  const copied = [];
  const skipped = [];
  if (typeof errorLogsDir !== "string" || !existsSync(errorLogsDir)) {
    return Object.freeze({ copied: Object.freeze(copied), skipped: Object.freeze(skipped), examined: 0 });
  }
  let examined = 0;
  for (const entry of readdirSync(errorLogsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^gamebuddy-trace-\d{8}-\d{6}\.json$/u.test(entry.name)) continue;
    examined += 1;
    const source = join(errorLogsDir, entry.name);
    let writtenAtMs;
    try {
      writtenAtMs = statSync(source).mtimeMs;
    } catch {
      skipped.push(entry.name);
      continue;
    }
    if (Number.isFinite(runStartedAtMs) && writtenAtMs < runStartedAtMs) {
      skipped.push(entry.name);
      continue;
    }
    try {
      copyFileSync(source, join(destinationDir, entry.name));
      copied.push(entry.name);
    } catch {
      skipped.push(entry.name);
    }
  }
  return Object.freeze({ copied: Object.freeze(copied), skipped: Object.freeze(skipped), examined });
}
