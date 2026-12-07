/**
 * The debt ledger the test-quality gates share: a content-keyed, strictly shrinking record of findings that cannot be
 * fixed in the change that named them, each carrying a dated reason for its class.
 *
 * WHY A SHAPE OF ITS OWN. `tools/assertion-substance-baseline.json` is the shape this copies - `{ schema, note,
 * entries }` - and `tools/gate-defensibility-baseline.json` is the reason it is not reused: that one records bare keys
 * and, on 2026-11-14, 75 of them, none of which says what paying it down would mean. A recorded finding whose reason is
 * nowhere is a finding nobody will ever remove, so this document carries `dated` (when the class was measured) and
 * `reasons` (one sentence per finding CODE) beside the keys.
 *
 * THE KEYS ARE CONTENT, NEVER POSITIONS. `"<code>::<identity>"`, where the identity is a path plus the thing's own name
 * - a method, a test title, a promise expression - and never a line number. A baseline keyed on a position re-records
 * itself the moment a comment moves, which turns a ratchet into a treadmill.
 *
 * STRICTLY SHRINKING, in both directions: an observed key that is not recorded FAILS (`baseline_missing_entry`, the
 * finding itself), and a recorded key that is no longer observed FAILS too (`baseline_stale_entry`). The second half is
 * what makes the ledger a ratchet rather than an allow-list: paying a debt down forces its row to be deleted, so the
 * document cannot keep claiming work that is done.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The schema string every ledger of this shape writes, so a reader can refuse a document of another kind. */
export const QUALITY_LEDGER_SCHEMA = "gamebuddy-test-quality-ledger/v1";

const EMPTY = Object.freeze({ dated: null, note: null, reasons: new Map(), recorded: new Set() });

/**
 * One ledger document, or the empty one when the file is absent.
 *
 * An unreadable or wrong-schema document is NOT treated as empty: that would silently un-record every entry and turn
 * the missing file into a hundred findings. It throws, and the CLI turns that into exit 2 (`blocked`) with the reason.
 */
export function readQualityLedger(root, relative) {
  const path = join(root, relative);
  if (!existsSync(path)) return { ...EMPTY, path };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`test_quality_ledger_unreadable:${relative}: ${String(error?.message ?? error).split("\n")[0]}`);
  }
  if (parsed.schema !== QUALITY_LEDGER_SCHEMA)
    throw new Error(
      `test_quality_ledger_schema_mismatch:${relative}: expected ${QUALITY_LEDGER_SCHEMA}, got ${String(parsed.schema)}`,
    );
  if (!Array.isArray(parsed.recorded))
    throw new Error(`test_quality_ledger_malformed:${relative}: \`recorded\` must be an array of keys`);
  return {
    path,
    dated: typeof parsed.dated === "string" ? parsed.dated : null,
    note: typeof parsed.note === "string" ? parsed.note : null,
    reasons: new Map(Object.entries(parsed.reasons ?? {})),
    recorded: new Set(parsed.recorded),
  };
}

/** Write one ledger document: keys deduplicated and sorted, reasons and date kept beside them. */
export function writeQualityLedger(path, { dated, note, reasons = {}, recorded }) {
  const keys = [...new Set(recorded)].sort();
  const sortedReasons = Object.fromEntries(
    Object.entries(reasons).sort(([left], [right]) => left.localeCompare(right)),
  );
  writeFileSync(
    path,
    `${JSON.stringify({ schema: QUALITY_LEDGER_SCHEMA, dated, note, reasons: sortedReasons, recorded: keys }, null, 2)}\n`,
  );
  return keys.length;
}

/**
 * The ledger's verdict over one run.
 *
 * `observed` is what this run measured, as `{ key, code, file, detail }`. The reading answers three questions
 * separately, because they have three owners: which observations are new (fix or record them), which records are stale
 * (delete them), and how many observations the ledger is holding (the size of the debt).
 */
export function judgeQualityLedger({ observed, ledger }) {
  const observedKeys = new Set(observed.map((entry) => entry.key));
  const newFindings = observed.filter((entry) => !ledger.recorded.has(entry.key));
  const stale = [...ledger.recorded].filter((key) => !observedKeys.has(key)).sort();
  return { newFindings, stale, held: observed.length - newFindings.length };
}

/**
 * The verdict a test-quality gate prints, from the reading and the ledger.
 *
 * Shared because three gates had written the same twenty lines: the new observations, the stale records turned into
 * findings, and the same `{status, newFindings, stale, held, findings}` shape. A gate that spelled its own copy would
 * agree today and disagree the day this one changed, which is the duplication a reader least notices.
 */
export function judgeQualityReading({ reading, ledger }) {
  const { newFindings, stale, held } = judgeQualityLedger({ observed: reading.findings, ledger });
  const findings = [
    ...newFindings.map((entry) => ({ code: entry.code, file: entry.file, detail: entry.detail })),
    ...stale.map((key) => ({
      code: "baseline_stale_entry",
      file: key.split("::")[1] ?? key,
      detail: `${key} is recorded but no longer observed; delete its entry`,
    })),
  ];
  return { status: findings.length === 0 ? "passed" : "failed", newFindings, stale, held, findings };
}

/** `code=count` for the findings a gate observed, sorted, or the empty string. */
export function formatCodeCounts(findings) {
  const byCode = new Map();
  for (const finding of findings) byCode.set(finding.code, (byCode.get(finding.code) ?? 0) + 1);
  return [...byCode.entries()]
    .sort(([left], [right]) => left.localeCompare(right, "en"))
    .map(([code, count]) => `${code}=${count}`)
    .join(" ");
}

/**
 * One test-quality gate's report: the reading line this suite reads, plus a line per finding on stderr.
 *
 * Shared because four gates had written it: the finding lines are identical and the counts come from the shared
 * formatter, so only the leading population sentence belongs to each gate.
 */
export function reportQualityReading({ population, reading, verdict, ledger }) {
  const counts = formatCodeCounts(reading.findings);
  process.stdout.write(
    `${population} · findings ${reading.findings.length} · held ${verdict.held} · ledger ${ledger.recorded.size}${counts === "" ? "" : ` · ${counts}`}\n`,
  );
  for (const finding of verdict.findings) process.stderr.write(`${finding.code}:${finding.file}: ${finding.detail}\n`);
}
