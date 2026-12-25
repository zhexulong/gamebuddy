/**
 * THE STOP-ID LEDGER IS A BOUNDED FIFO, AND A DUPLICATE IS AN OBSERVATION RATHER THAN AN ADMISSION.
 *
 * `createCompanionInterruption` remembers completed stop IDs so a replayed STOP answers `accepted: false` instead of
 * cancelling a second time. `maxRememberedStops` is the whole bound, and the only way to read which IDs the ledger still
 * dedupes is to ask it: the map is private, `stop()` is the only door, and an accepted answer is exactly "this ID was not
 * remembered". So the properties below drive the real object through generated sequences and compare every answer against
 * a model of the two rules the producer states - insertion order, one bound, duplicates never admitted.
 *
 * What each defect looks like in these readings:
 * - a ledger that never evicts answers `accepted: false` for an ID the model already dropped;
 * - a ledger that evicts too early re-admits an ID the model still holds, and its epoch moves;
 * - a duplicate that refreshed or re-inserted its entry would extend the lifetime of a live entry, which is the
 *   "drain slower than fill" case: a long run of duplicates over a full ledger must evict nothing.
 *
 * Every comparison carries both records, so a failure names the whole answer and the whole expectation rather than one
 * field of them.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { createCompanionInterruption, type StopAdmission } from "./companion-interruption.js";

/**
 * The alphabet is deliberately wider than the largest generated bound, so a run of ordinary length fills the ledger and
 * evicts from it many times over.
 */
const REMEMBERED_STOPS = ["stop_a", "stop_b", "stop_c", "stop_d", "stop_e"] as const;

type StopCall = Readonly<{ stopId: string; sourceEventId: string; reasonCode: string }>;

const generatedCall: fc.Arbitrary<StopCall> = fc
  .record({
    stopId: fc.constantFrom(...REMEMBERED_STOPS),
    sourceEventId: fc.constantFrom("event_1", "event_2", "event_3"),
    reasonCode: fc.constantFrom("player_stop", "redirect", "teardown"),
  })
  .map((call) => Object.freeze(call));

/**
 * The model of the ledger: the two rules above and nothing else. It is written from that specification rather than from
 * the implementation's shape - the store is a map, this is the admissions in the order they were admitted.
 */
class DedupeModel {
  readonly #bound: number;
  readonly #order: string[] = [];
  readonly #admissions = new Map<string, StopAdmission>();
  #epoch = 0;

  constructor(bound: number) {
    this.#bound = bound;
  }

  get epoch(): number {
    return this.#epoch;
  }

  stop(call: StopCall): StopAdmission {
    const prior = this.#admissions.get(call.stopId);
    // A DUPLICATE IS OBSERVATIONAL: the answer is the first admission with `accepted: false`, and neither the epoch nor
    // the eviction order moves.
    if (prior !== undefined) return Object.freeze({ ...prior, accepted: false });

    const previousEpoch = this.#epoch;
    this.#epoch += 1;
    const admission: StopAdmission = Object.freeze({
      accepted: true,
      stopId: call.stopId,
      sourceEventId: call.sourceEventId,
      reasonCode: call.reasonCode,
      previousEpoch,
      epoch: this.#epoch,
    });
    this.#admissions.set(call.stopId, admission);
    this.#order.push(call.stopId);
    if (this.#order.length > this.#bound) {
      const evicted = this.#order.shift();
      if (evicted !== undefined) this.#admissions.delete(evicted);
    }
    return admission;
  }
}

function describe(admission: StopAdmission): string {
  return (
    `${admission.accepted ? "accepted" : "duplicate"} stop=${admission.stopId} event=${admission.sourceEventId}` +
    ` reason=${admission.reasonCode} epoch=${admission.previousEpoch}->${admission.epoch}`
  );
}

/**
 * EVERY ID OF THE ALPHABET IS ASKED ONCE AT THE END OF A RUN, so the reading always covers what the ledger holds after
 * the last eviction instead of only what a short prefix happened to touch. The suffix is part of the modelled sequence
 * rather than a probe afterwards, so the comparison stays exact instead of predicting from a state one step stale.
 */
const OBSERVATION_SUFFIX: readonly StopCall[] = REMEMBERED_STOPS.map((stopId) => ({
  stopId,
  sourceEventId: `observed_${stopId}`,
  reasonCode: "observed",
}));

/** One generated run, step by step against the model, ending with the whole alphabet asked once. */
function replayAgainstTheModel(bound: number, generated: readonly StopCall[]): void {
  const interruption = createCompanionInterruption({ maxRememberedStops: bound });
  const model = new DedupeModel(bound);
  const calls = [...generated, ...OBSERVATION_SUFFIX];

  for (const [index, call] of calls.entries()) {
    const answered = interruption.stop(call.stopId, call.sourceEventId, call.reasonCode);
    const expected = model.stop(call);

    assert.deepEqual(
      answered,
      expected,
      `op ${index} of ${calls.length} (bound ${bound}, asked ${call.stopId}) — the ledger answered ${describe(answered)} ` +
        `where the bounded FIFO model holds ${describe(expected)}`,
    );
    assert.equal(
      Object.isFrozen(answered),
      true,
      `op ${index}: the admission must be a frozen value the caller cannot rewrite — ${describe(answered)}`,
    );
    // THE CLOCK THE ADMISSION IS COUNTED ON, read from the object rather than from the model: one epoch per admitted
    // STOP, and admission stays closed after the first of them.
    const captured = interruption.capture();
    assert.deepEqual(
      captured,
      { epoch: model.epoch, open: false },
      `op ${index}: the ledger's own clock reads epoch=${captured.epoch} open=${captured.open} where ${model.epoch} ` +
        `STOP(s) have been admitted and admission is closed`,
    );
  }
}

test("the stop ledger keeps exactly the newest admitted IDs, however the sequence repeats itself", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 4 }),
      fc.array(generatedCall, { minLength: 1, maxLength: 40 }),
      (bound, calls) => {
        replayAgainstTheModel(bound, calls);
      },
    ),
    { numRuns: 200 },
  );
});

test("a duplicate of the oldest remembered stop drains nothing: it admits no epoch and evicts no live entry", () => {
  fc.assert(
    fc.property(
      // Distinct IDs, so the ledger ends up exactly full: the bound is the count this property needs filled.
      fc.uniqueArray(fc.constantFrom(...REMEMBERED_STOPS), { minLength: 2, maxLength: 4 }),
      fc.integer({ min: 1, max: 30 }),
      // A STOP ID from the alphabet, made distinct from the fill where it collides, so the only thing that can make
      // room for it is a real eviction.
      fc.constantFrom(...REMEMBERED_STOPS),
      (filled, duplicateRounds, nextStopId) => {
        const bound = filled.length;
        const oldest = filled[0]!;
        const interruption = createCompanionInterruption({ maxRememberedStops: bound });
        const oldestAdmission = interruption.stop(oldest, `event_${oldest}`, "player_stop");
        for (const stopId of filled.slice(1)) interruption.stop(stopId, `event_${stopId}`, "player_stop");
        assert.deepEqual(
          interruption.capture(),
          { epoch: bound, open: false },
          `a ledger bounded at ${bound} must admit all ${bound} distinct STOPs, then read epoch=${bound}`,
        );

        // THE DRAIN, SLOWER THAN THE FILL: a duplicate answers from the first admission and moves nothing - not the
        // epoch, and not the eviction order that would otherwise retire a live entry to make room for it.
        for (let round = 0; round < duplicateRounds; round += 1) {
          const duplicated = interruption.stop(oldest, `drain_${round}`, "player_stop");
          assert.deepEqual(
            duplicated,
            { ...oldestAdmission, accepted: false },
            `duplicate round ${round} of ${duplicateRounds} of ${oldest} — the ledger answered ${describe(duplicated)} ` +
              `where the only remembered admission for that ID is ${describe({ ...oldestAdmission, accepted: false })}`,
          );
        }
        assert.deepEqual(
          interruption.capture(),
          { epoch: bound, open: false },
          `${duplicateRounds} duplicate(s) of ${oldest} must leave the ledger at epoch=${bound}; it reads ` +
            `epoch=${interruption.capture().epoch}`,
        );

        // THE BOUND IS THE BOUND: a genuinely new STOP ID is admitted, and it retires exactly the oldest entry - which
        // is then a fresh admission again, so the duplicates above bought it no lifetime.
        const fresh = filled.some((stopId) => stopId === nextStopId) ? "stop_fresh" : nextStopId;
        const admittedFresh = interruption.stop(fresh, "event_fresh", "player_stop");
        assert.equal(
          admittedFresh.accepted,
          true,
          `a new STOP ID after a full ledger of ${bound} must be admitted — the ledger answered ${describe(admittedFresh)}`,
        );
        assert.equal(
          admittedFresh.epoch,
          bound + 1,
          `the ${bound + 1}th admission is the ledger's epoch ${bound + 1}, not ${admittedFresh.epoch}`,
        );
        const reAdmitted = interruption.stop(oldest, "event_after_eviction", "player_stop");
        assert.equal(
          reAdmitted.accepted,
          true,
          `${oldest} must be outside a bound of ${bound} once ${fresh} was admitted, so its next STOP is a new ` +
            `admission — the ledger answered ${describe(reAdmitted)}`,
        );
        assert.equal(reAdmitted.epoch, bound + 2, `the re-admitted ${oldest} carries epoch ${bound + 2}`);

        // EVERY OTHER ADMISSION SURVIVES THOSE TWO EVICTIONS, which is the clause a duplicate that re-inserted its own
        // entry would have broken: draining must never cost a live entry its slot.
        for (const stopId of filled.slice(2)) {
          const stillRemembered = interruption.stop(stopId, "event_still_remembered", "player_stop");
          assert.equal(
            stillRemembered.accepted,
            false,
            `${stopId} was admitted ${filled.indexOf(stopId) + 1} of ${bound} and only the two oldest slots may have ` +
              `been retired — the ledger answered ${describe(stillRemembered)}`,
          );
        }
      },
    ),
    { numRuns: 200 },
  );
});
