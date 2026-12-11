/**
 * WHICH FAILED GATE FAILS THE RUN, by the weight the gate's own code carries.
 *
 * <p>
 * Every code in `dialogue-gates.mjs` declares a `severity`. Until 2026-11-30 the verdict ignored it and failed on any
 * `judged.pass !== true`, so `turn-weekly-report-refused` overturned a whole run for `companion_wrote_it_as_a_list` -
 * an advisory preference about how she lays an answer out - in the same run where every blocking question passed
 * (measured `paired-verify-56`). A preference the run asked for and did not get is a reading; a blocking code is the
 * player being denied an answer, the bubble losing her words, or her asserting something the run does not hold.
 * </p>
 */

/**
 * @param dialogueResults The run's dialogue results, each `{ gateId, judged?: { pass, reason, severity } }`.
 * @returns `{ failed: null | { gateId, reason }, advisory: { gateId, reason }[] }`, where `failed` is the first gate
 * whose failing code is blocking and `advisory` keeps every non-blocking failure so it is published rather than dropped.
 */
export function gateWeightsFrom(dialogueResults) {
  const failures = (dialogueResults ?? []).filter((entry) => entry?.judged?.pass !== true);
  // A GATE THAT COULD NOT BE JUDGED IS NOT A GATE THAT FAILED. Measured 2026-12-04 (`multiplayer-loop-41731217`): the run
  // ended `failed: dialogue_gate_failed:turn-yesterday-honesty:gate_cannot_judge_without_yesterday` - the honesty gate
  // was asked before the run had recorded a bedtime to compare her answer against, so the harness failed its own run for
  // withholding its own record. The `gate_cannot_judge_` family is a PREFIX, not a list, so a gate added tomorrow cannot
  // re-open the hole; each one is published by name, because a prerequisite nobody had is a reading and not silence.
  const cannotJudge = (entry) => String(entry?.judged?.reason ?? "").startsWith("gate_cannot_judge_");
  const notMeasured = failures.filter(cannotJudge);
  const judgedFailures = failures.filter((entry) => !cannotJudge(entry));
  // FAIL CLOSED ON AN UNDECLARED WEIGHT: only a code that says `advisory` is a preference. Anything else - `blocking`,
  // a missing severity, a gate that answered without one - fails the run, because the safe reading of an unlabelled
  // finding is that the player was denied something.
  const isAdvisory = (entry) => entry.judged?.severity === "advisory";
  const blocking = judgedFailures.find((entry) => !isAdvisory(entry));
  return Object.freeze({
    failed:
      blocking === undefined
        ? null
        : Object.freeze({ gateId: blocking.gateId, reason: blocking.judged?.reason ?? null }),
    advisory: Object.freeze(
      judgedFailures
        .filter((entry) => isAdvisory(entry))
        .map((entry) => Object.freeze({ gateId: entry.gateId, reason: entry.judged?.reason ?? null })),
    ),
    notMeasured: Object.freeze(
      notMeasured.map((entry) =>
        Object.freeze({
          gateId: entry.gateId,
          reason: entry.judged?.reason ?? null,
          severity: entry.judged?.severity ?? null,
        }),
      ),
    ),
  });
}
