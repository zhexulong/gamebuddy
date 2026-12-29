/**
 * ONE ACTIVE PLAN AT A TIME, BY NAME.
 *
 * <p>
 * THE DEFECT (`cadc09cb`, L54, 2026-12-05): a second `stardew_plan_work` submission beside a programme that had not
 * settled went into the Mod's journal as a SECOND active programme. The two then held each other (each node waiting on
 * the other's `held_by`) while both plans' rows interleaved in `<world-facts>`, so the model read two plans and neither
 * ran. Nothing refused it, because a submission only asked "is this script valid", never "is a plan still running".
 * </p>
 *
 * <p>
 * THE READING IS THE HOST'S OWN LEDGER (`programStatusProgress.inFlight`), driven here through its real `observe` call
 * with a real `body_program_status` frame - the same frame `stardew_action_program_status` answers with. A programme is
 * unsettled while the journal still has a node it has not seen settle, and it stops blocking when the journal says so,
 * which is why this is a ledger read and not a flag set at submission.
 * </p>
 *
 * <p>
 * THE CASES RUN IN ONE ORDER ON PURPOSE: the ledger is one per process (`programStatusProgress`), so each case settles the
 * programme it opened before the next one reads. A case that left a programme running would make the next case's answer
 * about the wrong plan.
 * </p>
 *
 * <p>
 * WHAT THIS GATE DOES NOT COVER, stated rather than implied: the `stardew_plan_work` tool that CALLS this decision is built
 * inside `createBodyProgramTools`, which is only reachable through a materialized Stardew session (a named-pipe bridge with
 * a real `hello_ack` attestation). The seam is the exported decision; the tool's own call order
 * (`refusal -> stopActive stop -> submit`) is wired in the same edit and verified by reading, and a materialized-session
 * harness is the missing piece (`not_measured`).
 * </p>
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  activePlanInFlightRefusal,
  activePlanInFlightResponse,
  shouldAutoReplaceActivePlan,
  stopSingleBodyProgram,
} from "./extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js";
import { PLAN_REFUSAL_SHAPES, planRefusalAnswer } from "./extensions/stardew/tools/plan-refusal-shape.js";
import { programStatusProgress } from "./program-status-wait.js";

/** One `body_program_status` frame, in the shape `readPlanProgressSource` reads. */
function statusFrame(
  programId: string,
  states: readonly string[],
  actionId: string = "water_crop",
): Record<string, unknown> {
  return {
    code: "found",
    programs: null,
    snapshot: {
      programId,
      stopEpoch: "1",
      state: "active",
      nodes: states.map((state, index) => ({
        nodeId: `n${String(index + 1)}`,
        actionId,
        state,
      })),
    },
  };
}

function runningProgrammes(): number {
  return programStatusProgress.inFlight().programmes.filter((programme) => programme.remaining > 0).length;
}

test("nothing running is nothing refused, so the mutex cannot pass by refusing everything", () => {
  assert.equal(runningProgrammes(), 0, "blocked: this suite starts with no programme in the ledger");
  assert.equal(activePlanInFlightRefusal({}, "plan_next"), null);
});

test("a submission beside an unsettled plan is refused BY NAME, and the repair it names comes from the declaration", () => {
  programStatusProgress.observe(statusFrame("plan_running", ["succeeded", "running", "queued"]));
  const refusal = activePlanInFlightRefusal({}, "plan_next");
  process.stderr.write(`running programmes ${String(runningProgrammes())} · refusal ${String(refusal)}\n`);
  assert.ok(refusal !== null, "a plan with unsettled nodes refuses the submission beside it");
  // THE SHAPE, NOT THE SPELLING. The code carries the programme and the count the entry was refused over; the repair is
  // read from the one declaration, so the answer cannot state a second one beside it.
  const declared = PLAN_REFUSAL_SHAPES.active_plan_in_flight;
  assert.deepEqual(planRefusalAnswer(refusal), {
    code: "active_plan_in_flight",
    subject: "plan_running",
    have: "2",
    want: "0",
    remedy: { token: declared.token, data: declared.data },
  });
  const response = activePlanInFlightResponse(refusal, "plan_next", 42, 3);
  assert.deepEqual(
    response.details.refusal,
    planRefusalAnswer(refusal),
    "the answer the model reads carries the same shape the refusal code resolves to",
  );
});

test("a settled plan stops blocking: the ledger is the authority, not a flag set at submission", () => {
  assert.notEqual(
    activePlanInFlightRefusal({}, "plan_next"),
    null,
    "the programme from the previous case is still unsettled",
  );
  // THE SAME PROGRAMME, READ AGAIN with every node settled: the ledger counts what the journal has seen settle, so the
  // plan stops blocking without anyone clearing a flag.
  programStatusProgress.observe(statusFrame("plan_running", ["succeeded", "succeeded", "succeeded"]));
  process.stderr.write(`settled reading · running programmes ${String(runningProgrammes())}\n`);
  assert.equal(
    activePlanInFlightRefusal({}, "plan_next"),
    null,
    "a plan whose every node settled does not block the next one",
  );
});

test("stopActive:true is the caller replacing the plan, so the same submission is not refused", () => {
  programStatusProgress.observe(statusFrame("plan_second", ["running", "queued"]));
  assert.notEqual(activePlanInFlightRefusal({}, "plan_next"), null, "a plan with nodes left blocks a plain submission");
  assert.equal(
    activePlanInFlightRefusal({ stopActive: true }, "plan_next"),
    null,
    "a caller that said replace is not refused",
  );
  // The submission that follows stops the running plan and submits the replacement, which is one plan in the journal.
  programStatusProgress.observe(statusFrame("plan_second", ["cancelled", "cancelled"]));
  assert.equal(
    activePlanInFlightRefusal({}, "plan_next"),
    null,
    "and once the old plan is stopped nothing blocks the new one",
  );
});

test("explicit stop via stopSingleBodyProgram retires the stopped plan immediately", async () => {
  programStatusProgress.observe(statusFrame("plan_stopped_explicitly", ["succeeded", "running", "queued"]));
  assert.notEqual(activePlanInFlightRefusal({}, "plan_after_stop"), null);
  await stopSingleBodyProgram(
    {
      stop: async ({ programId }: { programId: string }) => ({ code: "succeeded", programId }),
    } as never,
    "plan_stopped_explicitly",
    42,
  );
  assert.equal(
    activePlanInFlightRefusal({}, "plan_after_stop"),
    null,
    "a succeeded explicit stop must retire the plan so subsequent work is not refused active_plan_in_flight",
  );
});

test("passive unanswered offer_gift_to_player yields cleanly to non-gift work without active_plan_in_flight", () => {
  programStatusProgress.observe(statusFrame("plan_passive_gift", ["running"], "offer_gift_to_player"));
  const sleepNodes = [{ nodeId: "n1", actionId: "sleep" }];
  assert.equal(
    activePlanInFlightRefusal({}, "plan_sleep", sleepNodes),
    null,
    "a sole passive gift proposal waiting on a teammate must not block sleeping or farm work",
  );
  assert.equal(shouldAutoReplaceActivePlan("plan_sleep", sleepNodes), true);

  const repeatGiftNodes = [{ nodeId: "n1", actionId: "offer_gift_to_player" }];
  assert.notEqual(
    activePlanInFlightRefusal({}, "plan_gift_again", repeatGiftNodes),
    null,
    "another offer_gift_to_player beside an unanswered proposal still refuses without stopActive:true",
  );

  programStatusProgress.observe(statusFrame("plan_passive_gift", ["cancelled"], "offer_gift_to_player"));
});
