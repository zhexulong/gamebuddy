import { writeFile } from "node:fs/promises";

/**
 * THE GUARANTEES EVERY CENSUS ARTIFACT MAKES, stated once.
 *
 * <p>
 * A census that reads source text has to say what it did NOT do, because its numbers look authoritative. These six sentences
 * are the same for every artifact the analysis scripts publish; a script adds its own beside them rather than restating these.
 * </p>
 */
export const CENSUS_NON_GUARANTEES = Object.freeze([
  "no_action_identity_inferred",
  "unit_is_exit_x_class_not_player_intent",
  "nine_predicates_reject_but_do_not_authorize",
  "unmatched_candidate_is_a_review_input_not_a_required_action",
  "registered_without_candidate_usually_means_mod_calls_the_internal_method_directly",
  "net_observable_is_read_from_field_declarations_and_broadcast_calls_not_from_field_names",
]);

/** The shared list plus this script's own lines, frozen in that order. */
export function censusNonGuarantees(...extra) {
  return Object.freeze([...CENSUS_NON_GUARANTEES, ...extra]);
}

/**
 * Write the artifact to \`out\` and report what was written, or print it.
 *
 * <p>
 * The report goes to stdout and the artifact does not, so a caller can pipe one and read the other. That shape is the reason
 * this is one function rather than five: a script that printed the artifact AND the report would corrupt whichever was piped.
 * </p>
 */
export async function emitAnalysisArtifact({ artifact, out, pretty = false, note = null }) {
  const serialized = `${JSON.stringify(artifact, null, pretty ? 2 : 0)}\n`;
  if (out) {
    await writeFile(out, serialized);
    if (note !== null) process.stdout.write(`${note}
`);
    process.stdout.write(`${JSON.stringify({ state: "written", out, ...artifact.counts })}\n`);
    return;
  }

  process.stdout.write(serialized);
}
