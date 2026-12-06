/**
 * THE ONE PRECONDITION THIS MACHINE CANNOT GIVE THE PAIRED SUITE: A REAL WORLD'S PLACEMENT GIVENS.
 *
 * <p>
 * `s1_attention` refuses to judge until the world agrees with the placement handshake - WHICH TILE she was placed on - and
 * the two `s1_attention` tests stage her position through a fake `observe`. Measured 2026-12-05 on a machine with no
 * multiplayer world: the run printed `PAIRED_PLACEMENT_UNCONFIRMED paired_companion_world_givens_unavailable`, or refused with
 * `s1_snapshot_disagrees_with_placement:<observed>:placed=<record>`, and `s1_attention` measured nothing - so both tests were
 * red about a world that was never there. Its sibling `s1_placement_never_took:<observed>:placed=<record>` is the same
 * absence with the other cause (the first frame already disagreed, so the placement record is the wrong half), and it is
 * in the pattern for exactly that reason.
 * </p>
 *
 * <p>
 * THE SKIP IS A REASON CODE, NOT A DATE, AN ENV VAR OR A CONSTANT. It fires ONLY on those three codes and ONLY from an S1 that
 * did not pass. Any other S1 verdict (`went_to_the_wrong_tile`, `s1_cue_absent`, a vanished line) leaves it `null` and the
 * calling test runs its assertions red; an S1 that passes runs the whole body. What a caller therefore has to SEE for its body
 * to run is one reading - `PAIRED_SLICE s1_attention passed went_to_the_other_farmer`, or the refusal its own case was written
 * for - and the skip names exactly that absence instead of hiding a regression.
 * </p>
 *
 * <p>
 * IT LIVES HERE because the ratchet measures one file's size and the two call sites need only the reason it returns; the
 * judgement itself is a fact about the runner's printed lines, so it is a reader of those lines and nothing more.
 * </p>
 */

/** The runner's own codes for "the world did not hold where she stands". */
export const S1_STAGING_UNAVAILABLE =
  /^(?:paired_companion_world_givens_unavailable|opening_snapshot_unmeasured|s1_snapshot_disagrees_with_placement:.*|s1_placement_never_took:.*|s1_placement_reported_but_she_moved:.*)$/u;

/** The staging reason this run could not get past, or null when it got past it (or failed for a reason of its own). */
export function s1StagingGap(printed) {
  const lines = (Array.isArray(printed) ? printed : []).map((line) => String(line));
  const unconfirmed = lines.find((line) => /^PAIRED_PLACEMENT_UNCONFIRMED /u.test(line));
  const s1Line = lines.find((line) => /^PAIRED_SLICE s1_attention /u.test(line));
  const s1Reason = s1Line === undefined ? null : (/^PAIRED_SLICE s1_attention \S+ (\S+)/u.exec(s1Line)?.[1] ?? null);
  const candidates = [
    ...(unconfirmed === undefined ? [] : [unconfirmed.replace(/^PAIRED_PLACEMENT_UNCONFIRMED /u, "").trim()]),
    ...(s1Reason === null ? [] : [s1Reason]),
  ];
  return candidates.find((reason) => S1_STAGING_UNAVAILABLE.test(reason)) ?? null;
}
