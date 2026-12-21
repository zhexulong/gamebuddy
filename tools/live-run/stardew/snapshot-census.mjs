/**
 * WHAT THE WORLD PUBLISHED, sample by sample.
 *
 * <p>
 * The single-player lane builds a snapshot census to give `actionBreadth` its denominator: which target families the
 * world offered, versus the actions the day actually used. The paired lane never recorded a snapshot at all, so a
 * question like "was there a tree target on the farm" could only be answered by guessing from her behaviour - and a
 * companion who walks around an obstacle without chopping it reads the same whether the target was published or not.
 * </p>
 *
 * <p>
 * THE SAMPLE IS THE FAMILY NAMES AND THEIR ROW COUNTS, nothing else: the payloads are the observation's business, and a
 * census that stored them would become a second copy of the world. A family that stops being published is named as
 * absent in the sample that lost it, because "the world stopped offering it" is a different fact from "it was empty".
 * </p>
 */

/** One observation, reduced to what the census needs: when, which revision, and the row count of every family. */
export function appendSnapshotSample({ samples = [], atMs, revision = null, location = null, families = {} } = {}) {
  const familyRows = {};
  for (const [family, rows] of Object.entries(families ?? {})) {
    familyRows[family] = Array.isArray(rows) ? rows.length : typeof rows === "number" ? rows : null;
  }
  const sample = Object.freeze({
    atMs: Number.isFinite(atMs) ? atMs : null,
    revision: Number.isInteger(revision) ? revision : null,
    location: typeof location === "string" && location.length > 0 ? location : null,
    familyRows: Object.freeze(familyRows),
  });
  return Object.freeze([...samples, sample]);
}

/**
 * What held across the run's samples: how many times each family was measured, and the range of rows it carried.
 *
 * `state: "not_measured"` with no samples is stated rather than left to a reader who might read zero families as "the
 * world offered nothing".
 */
export function summarizeSnapshotCensus(samples) {
  const list = Array.isArray(samples) ? samples : [];
  if (list.length === 0)
    return Object.freeze({ state: "not_measured", reason: "no_snapshot_was_recorded", examined: 0 });
  const seen = new Map();
  for (const sample of list) {
    for (const [family, rows] of Object.entries(sample?.familyRows ?? {})) {
      const entry = seen.get(family) ?? { family, measuredIn: 0, minRows: null, maxRows: null };
      if (Number.isInteger(rows)) {
        entry.measuredIn += 1;
        entry.minRows = entry.minRows === null ? rows : Math.min(entry.minRows, rows);
        entry.maxRows = entry.maxRows === null ? rows : Math.max(entry.maxRows, rows);
      }
      seen.set(family, entry);
    }
  }
  const families = [...seen.values()]
    .map((entry) =>
      Object.freeze({
        family: entry.family,
        measuredIn: entry.measuredIn,
        absentIn: list.length - entry.measuredIn,
        minRows: entry.minRows,
        maxRows: entry.maxRows,
      }),
    )
    .sort((left, right) => left.family.localeCompare(right.family));
  return Object.freeze({
    state: "measured",
    examined: list.length,
    families: Object.freeze(families),
    // The families that were published at least once: the population a breadth reading can be checked against.
    publishedFamilies: Object.freeze(
      families.filter((entry) => entry.maxRows !== null && entry.maxRows > 0).map((entry) => entry.family),
    ),
  });
}
