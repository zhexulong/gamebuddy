import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * THE RUN'S OWN EVIDENCE, NAMED FILE BY FILE.
 *
 * <p>
 * The single-player lane's bundle is a directory beside its result. A paired run already writes the same shape under its
 * `--run-root`, so `evidenceBundle` here is a manifest of what the run produced: bytes and a digest per file, and a NAMED
 * absence for each one it did not produce. Omission would make "no evidence" and "evidence nobody looked for" the same
 * reading, which is the confusion this manifest exists to end (`design/operations/paired-live-instrumentation.md`).
 * </p>
 */
export const PAIRED_EVIDENCE_FILES = Object.freeze([
  "trace/paired-report.json",
  "trace/readings.partial.json",
  "trace/timeline.jsonl",
  "trace/slices.jsonl",
  "trace/host-player-script.json",
  "trace/host-player-script-records.jsonl",
  "mod-log.txt",
  "mod-log-sources.json",
]);

/**
 * @param {string} runRoot The run's root directory.
 * @returns {{state: string, examined: number, present: object[], absent: string[], totalBytes: number}}
 */
export function describeEvidenceBundle(runRoot) {
  const present = [];
  const absent = [];
  let totalBytes = 0;
  for (const relative of PAIRED_EVIDENCE_FILES) {
    const path = join(runRoot, relative);
    if (!existsSync(path)) {
      absent.push(relative);
      continue;
    }
    const bytes = statSync(path).size;
    totalBytes += bytes;
    present.push({
      path: relative,
      bytes,
      // CONTENT, NOT A CLOCK: two runs that wrote the same timeline have the same digest whatever their order.
      digest: createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16),
    });
  }
  return Object.freeze({
    state: present.length === 0 ? "not_measured:no_evidence_file" : "measured",
    examined: PAIRED_EVIDENCE_FILES.length,
    present: Object.freeze(present.map((entry) => Object.freeze(entry))),
    absent: Object.freeze(absent),
    totalBytes,
  });
}
