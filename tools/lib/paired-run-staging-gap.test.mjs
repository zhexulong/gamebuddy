import assert from "node:assert/strict";
import test from "node:test";

import { S1_STAGING_UNAVAILABLE } from "./paired-run-staging-gap.mjs";

test("both ways the world can fail to name her place are a staging gap, and a real failure is not", () => {
  // The pattern is the ONE place that decides whether S1 measured nothing because the machine had no world. A new cause
  // (`s1_placement_never_took`, 2026-12-06) that is missing here would silently stop being a staging gap and start being
  // read as the companion failing her own slice.
  assert.equal(
    S1_STAGING_UNAVAILABLE.test("s1_snapshot_disagrees_with_placement:63,31:placed=45,9:attempts=3:first=1000ms:within=1000ms"),
    true,
  );
  assert.equal(
    S1_STAGING_UNAVAILABLE.test("s1_placement_never_took:53,10:placed=45,9:attempts=9:first=250ms:within=3087ms"),
    true,
  );
  assert.equal(S1_STAGING_UNAVAILABLE.test("paired_companion_world_givens_unavailable"), true);
  // A verdict that says she went somewhere else is hers, so it must NOT be skipped as an absent world.
  assert.equal(S1_STAGING_UNAVAILABLE.test("went_to_the_wrong_tile"), false);
  assert.equal(S1_STAGING_UNAVAILABLE.test("s1_cue_absent"), false);
});
