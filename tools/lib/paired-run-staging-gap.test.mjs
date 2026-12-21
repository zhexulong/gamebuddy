import assert from "node:assert/strict";
import test from "node:test";

import { S1_STAGING_UNAVAILABLE } from "./paired-run-staging-gap.mjs";

test("both ways the world can fail to hold her where she was put are a staging gap, and her own failures are not", () => {
  // The pattern is the ONE place that decides whether S1 measured nothing because the world moved rather than because she
  // failed. `ece3acc28` renamed the code and `cf5a22e4` renamed it again (`s1_placement_reported_but_she_moved`, after the
  // 91 ms reading showed a one-tile walk); every rename has to land here or a harness fact starts reading as her failure.
  assert.equal(
    S1_STAGING_UNAVAILABLE.test("s1_snapshot_disagrees_with_placement:63,31:placed=45,9:attempts=3:within=1000ms"),
    true,
  );
  assert.equal(
    S1_STAGING_UNAVAILABLE.test(
      "s1_placement_reported_but_she_moved:44,10:placed=45,9:attempts=9:first=91ms:within=3067ms",
    ),
    true,
  );
  assert.equal(S1_STAGING_UNAVAILABLE.test("paired_companion_world_givens_unavailable"), true);
  assert.equal(S1_STAGING_UNAVAILABLE.test("went_to_the_wrong_tile"), false);
  assert.equal(S1_STAGING_UNAVAILABLE.test("s1_cue_absent"), false);
});
