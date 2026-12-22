import assert from "node:assert/strict";
import test from "node:test";

import { S1_STAGING_UNAVAILABLE, s1StagingGap } from "./paired-run-staging-gap.mjs";

test("every way the world can fail to hold her where she was put is a staging gap, and her own failures are not", () => {
  // The pattern is the ONE place that decides whether S1 measured nothing because the world moved rather than because she
  // failed. `ece3acc28` renamed the code and `cf5a22e4` renamed it again (`s1_placement_reported_but_she_moved`, after the
  // 91 ms reading showed a one-tile walk); every rename has to land here or a harness fact starts reading as her failure.
  for (const reason of [
    "paired_companion_world_givens_unavailable",
    "opening_snapshot_unmeasured",
    "s1_snapshot_disagrees_with_placement:63,31:placed=45,9:attempts=3:within=1000ms",
    "s1_placement_never_took:44,10:placed=45,9",
    "s1_placement_reported_but_she_moved:44,10:placed=45,9:attempts=9:first=91ms:within=3067ms",
  ])
    assert.equal(S1_STAGING_UNAVAILABLE.test(reason), true, `${reason} is a staging gap`);

  for (const reason of [
    "went_to_the_wrong_tile",
    "s1_cue_absent",
    "s1_placement_reported_but_she_moved_extra",
    "paired_companion_world_givens_unavailable_extra",
  ])
    assert.equal(S1_STAGING_UNAVAILABLE.test(reason), false, `${reason} is not a staging gap`);
});

test("s1StagingGap reads the staging reason out of the runner's printed lines", () => {
  assert.equal(s1StagingGap([]), null);
  assert.equal(s1StagingGap(null), null);
  assert.equal(s1StagingGap(42), null);
  assert.equal(
    s1StagingGap(["PAIRED_PLACEMENT_UNCONFIRMED paired_companion_world_givens_unavailable"]),
    "paired_companion_world_givens_unavailable",
  );
  assert.equal(
    s1StagingGap(["PAIRED_PLACEMENT_UNCONFIRMED opening_snapshot_unmeasured   "]),
    "opening_snapshot_unmeasured",
    "the reason is trimmed so trailing whitespace does not hide the staging code",
  );
  assert.equal(
    s1StagingGap([
      "noise: PAIRED_PLACEMENT_UNCONFIRMED paired_companion_world_givens_unavailable",
      "PAIRED_SLICE s1_attention passed went_to_the_other_farmer",
    ]),
    null,
    "a placement marker must start its line; a prose mention is not the runner's reading",
  );
  assert.equal(
    s1StagingGap(["noise: PAIRED_SLICE s1_attention failed paired_companion_world_givens_unavailable"]),
    null,
    "an S1 marker must start its line too",
  );
  assert.equal(
    s1StagingGap([
      "PAIRED_PLACEMENT_UNCONFIRMED went_to_the_wrong_tile",
      "PAIRED_SLICE s1_attention failed s1_snapshot_disagrees_with_placement:1,2:placed=3,4",
    ]),
    "s1_snapshot_disagrees_with_placement:1,2:placed=3,4",
    "the S1 refusal can name the gap when the placement line named a different failure",
  );
  assert.equal(
    s1StagingGap(["PAIRED_SLICE s1_attention failed s1_placement_never_took:1,2:placed=3,4", "noise"]),
    "s1_placement_never_took:1,2:placed=3,4",
  );
  assert.equal(
    s1StagingGap(["PAIRED_SLICE s1_attention passed went_to_the_other_farmer"]),
    null,
    "a passed S1 is never a staging gap",
  );
  assert.equal(
    s1StagingGap([
      "PAIRED_PLACEMENT_UNCONFIRMED went_to_the_wrong_tile",
      "PAIRED_SLICE s1_attention failed s1_cue_absent",
    ]),
    null,
    "her own failures leave the staging gap null so the calling test runs its assertions red",
  );
});
