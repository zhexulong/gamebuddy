/**
 * THE SAME-CAUSE BAIL-OUT: when one plan keeps hitting the SAME blocker, the steps that have not started are cancelled
 * instead of walked into it one by one.
 *
 * <p>
 * THE DEFECT, MEASURED. `multiplayer-loop-dd3a784b` submitted one plan and 17 of its nodes answered `no_reachable_approach`
 * in a row: the leading node was refused, the Mod went on to the next, and the next, and every one of them was refused the
 * same way - 17 refusals, 17 `failed` rows, and a turn spent reading them back. The plan was written from ONE snapshot and
 * the FIRST refusal was already the answer to the rest: nothing had moved her reach since.
 * </p>
 *
 * <p>
 * WHAT IS DECIDED HERE, AND WHAT IS NOT. This module decides only whether the SAME kind of blocker has now answered twice
 * with nothing in between, and what was never attempted when it did. What a code's kind is does not live here: it is
 * `refusalBlockerClass` (`stardew-action-remedy.ts`), the one refusal vocabulary, so a family cannot be a path blocker for
 * this rule and something else for the sentence she reads. A `local` refusal - `soil_not_diggable:*`, a tile whose ground
 * will never take the hoe - is a fact about THAT tile and never stops the plan; a `path`, `precondition` or `resource`
 * refusal is about the body's reach, the world's instant or the pack, and the next step of the same plan meets it again.
 * </p>
 *
 * <p>
 * THE RULE IS BOUNDED ON PURPOSE and every bound is a defect that was measured:
 * </p>
 * <ul>
 *   <li>TWO, not one. A single refusal is a step that failed; that is what `failures` and `nextStep` are for, and stopping a
 *       whole plan on it would throw away the steps that would have worked.</li>
 *   <li>THE SAME CAUSE, not any two. `no_reachable_approach:46:17` and `no_reachable_approach:47:17` are one cause - the
 *       family is the fact and the tile travels in the code - while `no_reachable_approach` then `inventory_full` are two
 *       unrelated failures of one plan.</li>
 *   <li>NOTHING PROVED IN BETWEEN. A step that succeeded, or partly succeeded, changed the world the remaining plan was
 *       written against - `multiday_routine`'s clearing-then-tilling plans depend on exactly that - so its effect resets the
 *       count. Without this, one working step between two unrelated path refusals would stop a plan that was making
 *       progress.</li>
 * </ul>
 *
 * <p>
 * THE STOP IS THE EXISTING CONTROL. The Host has one way to stop the Mod from dispatching the rest of a program
 * (`port.stop`, the same path `stardew_action_program_stop` takes), and it settles every node that never ran as
 * `cancelled`. So the answer must say WHICH of them were never dispatched rather than reporting them as failures: this
 * module reads the journal as it stood BEFORE the stop, and a node still `pending`/`awaiting_host_admission` there is one
 * the stop cancelled un-attempted.
 * </p>
 */

import { type PlanAnswerNode, planBatchAnswer } from "../../../program-status-wait.js";
import { refusalBlockerClass, type RefusalBlockerClass } from "../../../games/stardew/stardew-action-remedy.js";

/** The prefix of the terminal reason a bail-out writes, so a reader can tell it from a stop the model asked for. */
export const PLAN_BAILOUT_TERMINAL_PREFIX = "body_program_bailed_out";

/**
 * The blocker classes that stop a plan, in the words `refusalBlockerClass` answers with.
 *
 * `local` is deliberately absent and that is the one entry this list exists to make visible: a permanent fact about one
 * tile says nothing about the next one, so it stays a per-node skip.
 */
export const PLAN_BAILING_BLOCKER_CLASSES: readonly RefusalBlockerClass[] = Object.freeze([
  "path",
  "precondition",
  "resource",
]);

/**
 * How many times one cause must answer before the plan stops.
 *
 * TWO, because one refusal is a step that failed and a plan is allowed to have one. The number is here rather than inline so
 * a reader can argue with it without reading the loop.
 */
export const PLAN_BAILOUT_SAME_CAUSE_COUNT = 2;

/**
 * How many times one `local` cause may answer before the plan stops anyway.
 *
 * <p>
 * `local` is not a BAILING class and must not become one: a `soil_not_diggable:occupied` on one tile says nothing about the
 * next, and stopping on the second would abandon a plan that is working its way across a strip. But a plan is also not
 * allowed to answer the same `local` fact forever, and it did: measured `multiplayer-loop-dfa64643` at 191.752–191.760 s, three
 * `sweep_scythe` steps at (47,14), (47,15) and (47,16) each answered `sweep_target_not_scythe_work:none`, and the run's own
 * `check-live-run-tool-loop` reported the longest same-way streak at 6 against a ceiling of 5.
 * </p>
 *
 * <p>
 * THE NUMBER IS THE GATE'S CEILING, not a second opinion: a run may not exceed the count its own gate calls a loop, and the
 * two layers agree by construction rather than by an exception list.
 * </p>
 */
export const PLAN_BAILOUT_LOCAL_SAME_CAUSE_COUNT = 5;

/**
 * The states in which a step PROVED it changed the world, so the count starts again.
 *
 * The same pair `fact-brief.ts` reads a chore from: a `partially_succeeded` pass worked some of its rows, and that is
 * progress even though the node itself owes the reason for the rest.
 */
const PROVEN_EFFECT_STATES: ReadonlySet<string> = new Set(["succeeded", "partially_succeeded"]);

/**
 * The states in which nothing was ever dispatched, so a stop can cancel the step without it having been attempted.
 *
 * Derived from the journal's own declaration rather than listed: these are the two `moving` states no execution was
 * dispatched for (`event-pump.ts` reads the same pair from the other side).
 */
const NOT_STARTED_STATES: ReadonlySet<string> = new Set(["pending", "awaiting_host_admission"]);

/** One journal row of the plan, joined to the node the Host compiled, in the plan's own order. */
export type PlanBailoutRow = Readonly<{
  nodeId: string;
  actionId: string;
  state: string;
  /** The Mod's own code for a step that stopped short of its effect, absent when it stopped without one (or did not stop). */
  reasonCode?: string | undefined;
  tile?: Readonly<{ x: number; y: number }> | undefined;
}>;

/** The cause a plan is stopped for: the family and class that answered repeatedly, and the first node it answered on. */
export type PlanBailoutCause = Readonly<{
  /** The family, with the tile stripped: `no_reachable_approach`, never `no_reachable_approach:46:17`. */
  reasonCode: string;
  blocker: RefusalBlockerClass;
  /** The first node this cause answered on - the step whose refusal is the root cause the rest share. */
  nodeId: string;
  /** How many nodes of this plan answered with this cause. */
  count: number;
}>;

/** One step the bail-out stopped before it was ever dispatched, with the coordinates it addressed. */
export type PlanUnexecutedTarget = Readonly<{
  nodeId: string;
  actionId: string;
  /** Where the step would have worked. Absent for a step whose arguments name no tile (sleep, a shop counter). */
  tile?: Readonly<{ x: number; y: number }> | undefined;
}>;

/** What the Host decided, and everything the answer needs to say about it. */
export type PlanBailout = Readonly<{
  /** `body_program_bailed_out:<family>:<class>` - the program's terminal reason, in the one spelling a reader can match. */
  reason: string;
  reasonCode: string;
  blocker: RefusalBlockerClass;
  nodeId: string;
  count: number;
  /** Every step the stop cancelled before it ran, in program order. */
  notExecuted: readonly PlanUnexecutedTarget[];
  notExecutedCount: number;
  /** The epoch the stop carried, so a later reader can join it to the Mod's own `stopped` event. */
  stopEpoch: number;
}>;

/** A reason code's trailing `:<x>:<y>`: the tile the refusal names, not the fact it answers. */
const COORDINATE_SUFFIX = /:-?\d+:-?\d+$/u;

/** The family a code names, which is what "the same cause" is keyed on. */
export function planCauseFamily(reasonCode: string): string {
  return reasonCode.replace(COORDINATE_SUFFIX, "");
}

/**
 * Whether this plan should stop, and on which cause - or `null` when it should keep going.
 *
 * <p>
 * ONE PASS, IN PROGRAM ORDER, and the order is the plan's own: a cause seen before a step that worked belongs to the
 * earlier shape, and the counter restarts at whatever answered next. A row that stopped without a reason, or with a code
 * the vocabulary does not classify, does not reset the count - it simply is not evidence either way.
 * </p>
 */
export function planBailoutCause(rows: readonly PlanBailoutRow[]): PlanBailoutCause | null {
  let current: Readonly<{ reasonCode: string; blocker: RefusalBlockerClass; nodeId: string; count: number }> | null =
    null;
  // The `local` population is counted ACROSS the plan, not consecutively: five tiles answering the same local fact is the
  // shape the ceiling is for, and a step that worked between them does not make the sixth answer a new question.
  const localCounts = new Map<string, number>();
  for (const row of rows) {
    if (PROVEN_EFFECT_STATES.has(row.state)) {
      current = null;
      continue;
    }
    if (typeof row.reasonCode !== "string" || row.reasonCode.length === 0) continue;
    const blocker = refusalBlockerClass(row.reasonCode);
    if (blocker === "local") {
      const reasonCode = planCauseFamily(row.reasonCode);
      const count = (localCounts.get(reasonCode) ?? 0) + 1;
      localCounts.set(reasonCode, count);
      if (count >= PLAN_BAILOUT_LOCAL_SAME_CAUSE_COUNT)
        return Object.freeze({ reasonCode, blocker, nodeId: row.nodeId, count });
      continue;
    }
    if (blocker === null || !PLAN_BAILING_BLOCKER_CLASSES.includes(blocker)) continue;
    const reasonCode = planCauseFamily(row.reasonCode);
    if (current !== null && current.reasonCode === reasonCode && current.blocker === blocker) {
      const next: Readonly<{ reasonCode: string; blocker: RefusalBlockerClass; nodeId: string; count: number }> =
        Object.freeze({
          reasonCode,
          blocker,
          nodeId: current.nodeId,
          count: current.count + 1,
        });
      if (next.count >= PLAN_BAILOUT_SAME_CAUSE_COUNT) return Object.freeze(next);
      current = next;
      continue;
    }
    current = Object.freeze({ reasonCode, blocker, nodeId: row.nodeId, count: 1 });
  }
  return null;
}

/**
 * The steps the stop will cancel un-attempted: everything after the cause's first node that had not started.
 *
 * <p>
 * AFTER, NOT BEFORE: a step that ran before the leading refusal and stopped on its own is that step's own row, and counting
 * it here would report work the plan really did as work that never happened. The population is the journal's own
 * `NOT_STARTED_STATES`, so a step that was running when the stop arrived is not claimed either way.
 * </p>
 */
export function planBailoutUnexecuted(
  rows: readonly PlanBailoutRow[],
  cause: PlanBailoutCause,
): readonly PlanUnexecutedTarget[] {
  const from = rows.findIndex((row) => row.nodeId === cause.nodeId);
  if (from < 0) return Object.freeze([]);
  const targets: PlanUnexecutedTarget[] = [];
  for (const row of rows.slice(from + 1)) {
    if (!NOT_STARTED_STATES.has(row.state)) continue;
    targets.push(
      Object.freeze({
        nodeId: row.nodeId,
        actionId: row.actionId,
        ...(row.tile === undefined ? {} : { tile: row.tile }),
      }),
    );
  }
  return Object.freeze(targets);
}

/** The one spelling of a bail-out's terminal reason. */
export function planBailoutTerminalReason(cause: PlanBailoutCause): string {
  return `${PLAN_BAILOUT_TERMINAL_PREFIX}:${cause.reasonCode}:${cause.blocker}`;
}

/**
 * The plan's own rows, in the plan's order: the journal's answer joined to the nodes the Host compiled, by node id.
 *
 * The join is by identity for the reason `planBatchAnswer` states: the Mod accepts the candidate's own ids verbatim, so a
 * snapshot listed in another order cannot be reported against the wrong step.
 */
export function planBailoutRows(nodes: readonly PlanAnswerNode[], snapshot: unknown): readonly PlanBailoutRow[] {
  const answer = planBatchAnswer(nodes, snapshot, []);
  return Object.freeze(
    answer.nodes.map((row, index) =>
      Object.freeze({
        nodeId: nodes[index]?.nodeId ?? `n${String(index)}`,
        actionId: row.actionId,
        state: row.state,
        ...(row.reasonCode === undefined ? {} : { reasonCode: row.reasonCode }),
        ...(row.tile === undefined ? {} : { tile: row.tile }),
      }),
    ),
  );
}

/** Where the bail-out reads and stops: the two port calls it is made of, so a test drives the real decision and the real stop. */
export type PlanBailoutSeam = Readonly<{
  programId: string;
  nodes: readonly PlanAnswerNode[];
  /** The journal as it stands NOW - the read that decides, and the one that proves which steps never started. */
  read: () => Promise<unknown>;
  stop: (request: Readonly<{ programId: string; stopEpoch: number }>) => Promise<unknown>;
  /** The next epoch the Host's own stops use, so this stop is ordered after every earlier one. */
  nextStopEpoch: () => number;
}>;

/**
 * Read, decide, stop - in that order, once.
 *
 * <p>
 * THE READ COMES FIRST because the stop destroys the evidence it needs: after `port.stop` the journal says `cancelled` for
 * every node that never ran, which is also what it says for one cancelled mid-run. The journal as it stood one instant
 * earlier is the only reading that can tell "never dispatched" from "stopped while running", and it is taken here rather
 * than reconstructed afterwards.
 * </p>
 */
export async function applyPlanBailout(seam: PlanBailoutSeam): Promise<PlanBailout | null> {
  const rows = planBailoutRows(seam.nodes, await seam.read());
  const cause = planBailoutCause(rows);
  if (cause === null) return null;
  const notExecuted = planBailoutUnexecuted(rows, cause);
  const stopEpoch = seam.nextStopEpoch();
  await seam.stop({ programId: seam.programId, stopEpoch });
  return Object.freeze({
    reason: planBailoutTerminalReason(cause),
    reasonCode: cause.reasonCode,
    blocker: cause.blocker,
    nodeId: cause.nodeId,
    count: cause.count,
    notExecuted,
    notExecutedCount: notExecuted.length,
    stopEpoch,
  });
}
