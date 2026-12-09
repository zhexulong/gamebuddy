import assert from "node:assert/strict";
import test from "node:test";

import { appendSnapshotSample, summarizeSnapshotCensus } from "./snapshot-census.mjs";

/**
 * The census that makes a question answerable: was a target family ever published in this run?
 *
 * <p>
 * `paired-verify-29` tilled a strip and walked around the trees without one axe swing, and nothing on disk could say
 * whether the world had offered a tree target at all - the paired lane recorded no snapshot. The single-player lane has
 * had this denominator since `action-breadth.mjs`; here it is, sample by sample.
 * </p>
 */
test("a family that was published once is named with the rows it carried", () => {
  const samples = appendSnapshotSample({
    families: { treeTargets: [{ id: "t1" }, { id: "t2" }], soilTiles: [{ x: 1 }] },
    atMs: 10,
    revision: 4,
    location: "Farm",
  });
  const census = summarizeSnapshotCensus(samples);
  assert.equal(census.state, "measured");
  assert.equal(census.examined, 1);
  assert.deepEqual(census.publishedFamilies, ["soilTiles", "treeTargets"]);
  const trees = census.families.find((entry) => entry.family === "treeTargets");
  assert.equal(trees.minRows, 2);
  assert.equal(trees.maxRows, 2);
});

test("a family that stops being published is counted as absent, not as an empty list", () => {
  let samples = appendSnapshotSample({ families: { treeTargets: [{ id: "t1" }] }, atMs: 10 });
  samples = appendSnapshotSample({ samples, families: { soilTiles: [] }, atMs: 20 });
  const census = summarizeSnapshotCensus(samples);
  const trees = census.families.find((entry) => entry.family === "treeTargets");
  assert.equal(trees.measuredIn, 1, "it was measured once");
  assert.equal(trees.absentIn, 1, "and the second sample did not carry it at all");
  const soil = census.families.find((entry) => entry.family === "soilTiles");
  assert.equal(soil.minRows, 0, "an empty list is a measurement of zero rows");
  assert.deepEqual(census.publishedFamilies, ["treeTargets"], "an empty family never published a row");
});

test("no samples is not_measured, never a world that offered nothing", () => {
  const census = summarizeSnapshotCensus([]);
  assert.equal(census.state, "not_measured");
  assert.equal(census.reason, "no_snapshot_was_recorded");
  assert.deepEqual(summarizeSnapshotCensus(undefined), census);
});
