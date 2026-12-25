/**
 * When does a submitted plan stop being news?
 *
 * `stardew_action_program_status` used to answer that only by being polled, and `plan_work` returns immediately, so
 * a model that wanted to know had one option: ask again. Measured on the 2026-10-26 run, 48 calls at a p50 gap of
 * 6,365 ms and a max of 34,918 ms - each gap a whole model turn spent learning nothing.
 *
 * The facts a wait needs are already published, so this module adds no authority: it reads the same
 * `program_status` payload the tool already reads, and it never invents a finished state. On expiry the caller gets
 * the last real snapshot plus what THAT read said about the plan (`waited.terminality`). The one thing it now
 * remembers is when it first saw each node in its state (`createProgramProgressObserver`), because the wire carries no
 * timestamp and a caller choosing its next wait needs to know how long the node in front of it has been there.
 *
 * "It did not finish" alone is not an answer a caller can act on. The wait re-reads the live journal every interval
 * (`PROGRAM_STATUS_POLL_INTERVAL_MS`), so it already knows whether the journal published anything at all while it
 * held the turn. Measured 2026-10-28 (`round4`): 84 `program_status` calls blocked 459 s, seven of them the full 30 s
 * bound, and in six of those the snapshot handed back was identical to the one the caller already had - four
 * consecutive 30 s waits on `plan_273` all returned `eventHighWater: 288` with `n03` running. Reporting that
 * re-ask-would-tell-you-nothing fact is `snapshotChanged`.
 *
 * An unchanged snapshot is only that fact when the read names no plan still owing a publication. While the journal shows
 * a node it has not settled, the snapshot it compares cannot change by construction between that node's transitions (see
 * `NODE_STATES_IN_FLIGHT`), so silence there is the work in progress, not the plan stalling - and returning early on it
 * hands the caller a still-running plan it can only ask about again.
 *
 * ## Exactly three facts end a hold
 *
 * MEASURED (`multiplayer-loop-dd3a784b`): a submitted plan queued 17 nodes and the wait handed the turn back while the
 * journal still showed every one of them ahead of it - an admitted plan owes its first dispatch, not a receipt - and the
 * model spent the turns it was given on `emote` and on re-reading the same `in_flight_not_done`. The arm that did it read
 * "nothing dispatched" as "nothing to wait for", which is true only of a read that names no active plan at all.
 *
 * So the conditions are the three that exist and `handedBackBy` names which one fired: the program settles
 * (`program_settled`), player input or the preemption event behind it detaches the wait (`player_input`), or the wait's
 * own bound runs out (`wait_bound`). A plan still owing a publication is not one of them.
 *
 * ## Why the wait is informed, not shortened
 *
 * Measured 2026-11-02 over one 24-minute run: `stardew_action_program_status` was called 65 times for 281 s, the longest
 * single call spending its whole 30,000 ms bound (`round 7` was worse: 89 calls, 452 s). A fifth of that run sat inside
 * one read-only tool, and the plans were finishing - 66 programs of 290 nodes at 93% success. So the waste was the
 * polling, not the execution.
 *
 * The bound is not what was wrong with it. A wait returns the instant the plan settles, so a large bound costs nothing
 * when the plan finishes inside it; it costs only when the plan does not. What was wrong is that the result gave a
 * caller nothing to choose a bound FROM: a node list with states, and no statement of how much work was left or how
 * long the node in front of it had been in that state. With no basis, the only safe choice is the maximum, every time.
 *
 * That makes this (b) - return progress, not just state - rather than (a). `createProgramProgressObserver` publishes
 * `total`, `settled`, `remaining`, `running`, `queued` and the current node with the time the Host has watched it in
 * its state, so a second call is informed rather than blind. Two things are deliberately NOT done. Omitting `waitMs`
 * still means "one read and return": "what is the state now" is a different question from "wait for it", and a
 * blocking default would charge every cheap check for a wait it did not ask for. And the 30 s cap stays, because no
 * smaller cap can know when a plan genuinely needs longer - it would turn one wait into three with the caller learning
 * nothing in between.
 */

import { AsyncLocalStorage } from "node:async_hooks";

import {
  BODY_PROGRAM_NODE_STATE_VERDICTS,
  BODY_PROGRAM_NODE_STATES,
  type BodyProgramPriority,
  bodyProgramNodeStateVerdict,
} from "./bridge-protocol/index.js";

const waitSignalStorage = new AsyncLocalStorage<AbortSignal>();

/** Run an async wait scope under an interruption/detach signal without changing caller wait bounds. */
export function withProgramStatusWaitSignal<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  if (signal === undefined) return fn();
  return waitSignalStorage.run(signal, fn);
}

/** The only non-terminal program state (`BodyProgramState`, `BodyProgramModels.cs:144`). */
const ACTIVE_PROGRAM_STATE = "active";

/**
 * How often a waiting call re-reads. The bridge round-trip this rides on is cheap; the cost being avoided is a model
 * turn between polls, not a network hop.
 */
const PROGRAM_STATUS_POLL_INTERVAL_MS = 250;

/**
 * The largest wait a caller may ask for.
 *
 * Bounded on purpose: a tool call that can block for as long as a caller names is a hang waiting to happen, and the
 * plan this waits on has its own action-scoped watchdogs. Thirty seconds covers a multi-node farm batch comfortably
 * and stays inside a single tool turn.
 */
export const MAX_PROGRAM_STATUS_WAIT_MS = 30_000;

/**
 * What the last read of a wait PROVED about the plan: `terminal` and `active` are the two answers a payload can give,
 * and `unknown` is the one it can refuse to give.
 *
 * The third state exists because the alternative was a claim nobody made. `invalid_input` (a request the Mod could not
 * answer) and a `found` frame whose state is unreadable are answers that do not say whether the plan finished, and
 * folding them into "it did not finish" is how a caller that re-dispatches on that word runs work that already ran.
 */
type ProgramStatusWaitTerminality = "terminal" | "active" | "unknown";

/** What one `program_status` payload says about whether the plan has stopped, and what could not be read when it says nothing. */
export interface ProgramStatusReadTerminality {
  readonly terminality: ProgramStatusWaitTerminality;
  /**
   * WHY the read could not be classified, named with the payload's own word (`invalid_input`, `found_without_state`).
   *
   * `null` whenever `terminality` is `terminal` or `active`: then the payload gave an answer, and there is nothing it
   * failed to say. Always present otherwise, so "the plan is still running" and "I could not read your plan" cannot
   * arrive in the same shape.
   */
  readonly unreadable: string | null;
}

/**
 * What ENDS a wait that has not ended yet, named by the publication that will end it.
 *
 * The three members are the three states a readable `active` plan can be in, and they are exhaustive: a node dispatched
 * with its receipt owed (`node_receipt`), a node the Mod has not started yet whose dispatch comes first
 * (`node_dispatch`), and a plan whose every node has stopped and now owes only its own terminal state
 * (`program_terminal`).
 *
 * MEASURED 2026-11-23 (`round94`) is why this exists. Of 49 `stardew_plan_work` calls that held their turn, 40 were
 * answered by the hold and **nine came back `in_flight_not_done` after a median 6,082 ms of the 6,000 ms bound** - 54.9 s
 * that ended in a word. The run's own journal says what they were: one dispatched node, still `running`, in a plan whose
 * journal span ran from 6,865 ms (`refill_watering_can`) to 328,317 ms (`sleep`), every one of them settling after the
 * bound and none of them stuck. "Not done" is not an answer a caller can choose from; "`n01` is `running` and its receipt
 * ends it" is.
 */
export const PROGRAM_STATUS_WAIT_SETTLEMENT = Object.freeze({
  /** Nothing has been dispatched yet: the Mod starting the node is the publication to come. */
  nodeDispatch: "node_dispatch",
  /** A dispatched node owes its terminal state, and that receipt is the publication to come. */
  nodeReceipt: "node_receipt",
  /** Every node has stopped: what is still owed is the plan's own terminal state. */
  programTerminal: "program_terminal",
});

export type ProgramStatusWaitSettlement =
  (typeof PROGRAM_STATUS_WAIT_SETTLEMENT)[keyof typeof PROGRAM_STATUS_WAIT_SETTLEMENT];

export const PROGRAM_STATUS_WAIT_SETTLEMENTS: readonly ProgramStatusWaitSettlement[] = Object.freeze(
  Object.values(PROGRAM_STATUS_WAIT_SETTLEMENT),
);

/**
 * WHY a hold ended: the three facts that may end one, and there are no others.
 *
 * `PROGRAM_STATUS_WAIT_SETTLEMENT` says what the plan still owes while the hold goes on; this says what stopped the
 * waiting. They are two questions and a caller deciding its next move asks both - "`n01` is `running`" and "the bound ran
 * out" is a re-ask, the same node and "the plan settled" is a read of the outcome.
 *
 * MEASURED (`multiplayer-loop-dd3a784b`): a run whose plan was still queued got its turn back and could not tell "your
 * plan finished" from "we stopped waiting for it", so it re-asked and spent the turn between the two on `emote`. One word
 * for three facts is the defect; this is the three.
 */
export const PROGRAM_STATUS_WAIT_HAND_BACK = Object.freeze({
  /** The read the hold ended on proved the program stopped: the settlement the hold existed to carry. */
  programSettled: "program_settled",
  /** Player input, or the preemption event behind it, detached the hold: the turn belongs to the player now. */
  playerInput: "player_input",
  /** The wait's OWN bound ended it: the window ran out, the total was reached, or the read named nothing left to renew. */
  waitBound: "wait_bound",
});

export type ProgramStatusWaitHandBack =
  (typeof PROGRAM_STATUS_WAIT_HAND_BACK)[keyof typeof PROGRAM_STATUS_WAIT_HAND_BACK];

export const PROGRAM_STATUS_WAIT_HAND_BACKS: readonly ProgramStatusWaitHandBack[] = Object.freeze(
  Object.values(PROGRAM_STATUS_WAIT_HAND_BACK),
);

/**
 * The plan an unfinished wait is waiting on: WHICH programme, WHICH node, and what would settle it.
 *
 * A wait that runs out says `active` and stops there, which leaves a caller exactly one informed move - wait again - and
 * `round94` is the reading of it: nine 6 s holds on one-node plans whose single action outlived the bound, each one
 * answered with the word `in_flight_not_done` and no statement of what it was waiting for.
 *
 * The node is the journal's own row, chosen by the same rule `ProgramStatusProgress.current` uses (the first node in
 * flight, else the next one the plan will start), so the block and `progress` cannot name different nodes for one plan.
 * `observedInStateMs` is deliberately NOT here: it is the ledger's clock and it is published by `progress` and by every
 * plan answer's `elapsedMs`, where a caller reading how long the node has been that way already looks.
 */
export interface ProgramStatusWaitUnsettled {
  /** The plan the wait is still watching, from that plan's own payload. */
  readonly programId: string;
  /** The node that has to move for the wait to end, or `null` when every node has stopped and only the plan owes more. */
  readonly node: Readonly<{
    readonly nodeId: string;
    /** The Mod's own action name for the node, when the journal row named one. */
    readonly actionId: string | null;
    /** The Mod's node-state token, verbatim - never a Host word for it. */
    readonly state: string;
  }> | null;
  readonly settlesWith: ProgramStatusWaitSettlement;
}

/**
 * What the wait itself saw, BESIDE the payload it returned last.
 *
 * `terminality` is what that last read proved, and it is derived from that read on EVERY return arm rather than stated
 * by the arm that returned - an arm that decides on the caller's behalf is how a plan that finished inside the last
 * poll came back as "not terminal". `snapshotChanged` is what makes an expired wait actionable: a caller told only
 * "still running" cannot tell a long node from a plan that published nothing for thirty seconds, and the measured
 * answer to that is to ask again and pay the same bound once more.
 *
 * `unsettled` is the same discipline one step further: on the arm that runs out, the caller is told which plan is still
 * moving, which node it is on, and which publication ends it - so "wait again" is a choice made against a fact rather
 * than the only word on offer. `null` exactly when the last read did not identify an active plan (it proved the plan
 * stopped, or it could not read one and `unreadable` says so).
 */
export interface ProgramStatusWaitFacts extends ProgramStatusReadTerminality {
  readonly snapshotChanged: boolean;
  readonly unsettled: ProgramStatusWaitUnsettled | null;
  readonly detached?: boolean;
  /**
   * Which of the three facts stopped the hold (`PROGRAM_STATUS_WAIT_HAND_BACK`), projected in `settle` from the read it
   * ended on and from the signal - never stated by the arm that returned.
   *
   * Absent only on an answer assembled where no hold ran (the submit echo, or a first read that already proved the
   * settlement): there the enclosing answer says what happened and no wait had a reason to end.
   */
  readonly handedBackBy?: ProgramStatusWaitHandBack;
}

export interface ProgramStatusWaitOutcome<TResult> {
  readonly result: TResult;
  readonly waited: ProgramStatusWaitFacts;
}

/**
 * A wait bounded by the PLAN'S SILENCE instead of by the clock: hold until it settles, or until it has settled no node
 * for `silenceMs`. (A read that names no active program is handed back sooner - that is
 * `UNCHANGED_POLLS_BEFORE_EARLY_RETURN`'s arm, and it is a strict subset: with no plan owing a publication, nothing can
 * settle it.)
 *
 * <p>
 * THE TWO BOUNDS ANSWER TWO QUESTIONS, and telling them apart is the defect this exists for. A NUMBER is a duration the
 * caller named - "give me at most this long" - so it starts when the call does and nothing extends it. A silence bound is
 * what `stardew_plan_work` holds its own turn with, and the wait it held it with before this was decided by the plan's
 * NODE COUNT: measured `round94`/`round95`, nine of 49 holds spent the whole 6,000 ms and came back
 * `in_flight_not_done`, for plans whose own journal span ran from 6,865 ms (`refill_watering_can`) to 328,317 ms
 * (`sleep`). None of the nine was stuck - all nine had `snapshotChanged: true` for the whole hold and all nine published
 * a terminal state later - so a `sleep` and a `move_to_tile` were given the same 6,000 ms and neither was given the time
 * it actually took.
 * </p>
 *
 * <p>
 * WHAT RENEWS IT IS A NODE THAT FINISHED, not a frame that differed. A dispatch, a republished `running` row and a node
 * churning between `pending` and `awaiting_host_admission` all publish without saying anything about the work left, so
 * none of them buys another window; a node reaching a SETTLED state does. The window itself is capped by
 * `MAX_PROGRAM_STATUS_WAIT_MS`, the same maximum a caller-named wait obeys.
 * </p>
 *
 * <p>
 * THAT RENEWAL NEEDS A CEILING, AND THE CEILING IS A TOTAL: `holdMs` bounds the whole hold however many settlements renew
 * it. Renewal alone is a node allowance in disguise - a hold would last one window per node the caller wrote - and that
 * is the arithmetic this bound replaced: 629 ms a node was a duration assumed BEFORE anything ran, which is why a `sleep`
 * and a `move_to_tile` were handed the same 6,000 ms. A total is not about the plan's size at all: `stardew_plan_work`
 * passes `PLAN_SELF_WAIT_HOLD_MS`, three of the longest wait a caller may name, so a plan that keeps finishing steps
 * keeps its turn for three times the longest single wait a caller could have asked for - and then it is handed back with
 * the progress it made rather than cut at a per-node allowance. The two numbers are ONE declaration side by side
 * because they answer two questions: `silenceMs` is what RENEWS, `holdMs` is what BOUNDS.
 * </p>
 *
 * <p>
 * WHAT IT DOES NOT BUY: one node that outruns a whole window - measured `sleep` at 174 s and `navigate_to_destination`
 * at 54 s - settles nothing while it runs, so that turn comes back at the window exactly as it does today. The gain
 * there is the answer rather than the duration: `unsettled` names the node, its state and the receipt that would have
 * ended it, so the caller decides on a fact instead of on the word `in_flight_not_done`.
 * </p>
 */
export interface ProgramStatusSilenceBound {
  /** How long the plan may settle nothing before the wait hands back what it has: one finished step buys another window. */
  readonly silenceMs: number;
  /**
   * The most the hold may spend IN TOTAL, renewals included - the one ceiling a plan that keeps finishing steps cannot
   * buy past. Independent of the plan's node count on purpose: one window per node is the node allowance this bound
   * exists to replace, and it cuts a long plan by a number that knows nothing about the action it is on.
   */
  readonly holdMs: number;
  /**
   * OPT-IN: while an active plan has a node actually in flight (`host_admitted`/`running`), the silence window may
   * extend to this value from the last settlement, capped at `MAX_PROGRAM_STATUS_WAIT_MS` and still bounded by `holdMs`.
   * Absent keeps the plain `silenceMs` window.
   */
  readonly activeNodeSilenceMs?: number;
}

/**
 * The wait's bound: a duration the caller named, or the silence window `ProgramStatusSilenceBound` describes.
 *
 * The MODE IS THE TYPE rather than a flag on one shape, because the two produce different answers: only a silence bound
 * reports `settledWhileHeld`, so a caller that wants that fact has to have asked the question that produces it.
 */
export type ProgramStatusWaitBound = number | ProgramStatusSilenceBound;

/**
 * What a SILENCE-bounded wait proved: every fact a wait reports, plus the progress that bought the hold its time.
 *
 * `settledWhileHeld` is what explains a hold longer than one window: nodes that reached a settled state while the call
 * held the turn, counted by the journal's own node id, each one restarting the window. A hold that returns at 40 s with
 * `settledWhileHeld: 39` was working the whole way; one that returns at 40 s with `settledWhileHeld: 0` was resting on
 * `first` and had a bound that was never renewed.
 *
 * `cutByHoldCeiling` is the arm `holdMs` exists for: the hold reached its TOTAL while the plan was still active, so it
 * ended on progress rather than on silence. The answer is not a failure - `result` is a real read, `settledWhileHeld`
 * counts the steps that bought the time and `unsettled` names the node it stopped on - but it says WHICH bound ended the
 * wait, because "nothing settled for a window" and "it is still working and we stopped anyway" are two facts a caller
 * decides differently on.
 *
 * The rest of "what progress was made" is already published beside it and is deliberately not repeated: the node the
 * plan is on and the publication that ends it are `unsettled`, and how long that node has been in its state is
 * `programStatusProgress`'s per-node `observedInStateMs` - which the caller refreshes by feeding this answer's `result`
 * through `observe` - and which every plan answer publishes for itself as `elapsedMs`.
 */
export interface PlanSettlementWaitFacts extends ProgramStatusWaitFacts {
  readonly settledWhileHeld: number;
  readonly cutByHoldCeiling: boolean;
}

export interface PlanSettlementWaitOutcome<TResult> {
  readonly result: TResult;
  readonly waited: PlanSettlementWaitFacts;
}

/**
 * The node states in which the Mod owes this plan a publication, so a still snapshot is not news.
 *
 * A node's state is the only part of the compared snapshot that moves during an action, and it moves exactly once per
 * transition (`BodyProgramNodeState`, `BodyProgramModels.cs:145`): `host_admitted` -> `running` -> a terminal state. So
 * from the moment a node is admitted until its terminal receipt the snapshot is not quiet, it is frozen.
 *
 * Measured 2026-10-31 over 83 runs and 2,674 dispatches (dispatch -> terminal receipt, joined by `requestId` on the
 * Mod's 60 Hz tick): `move_to_tile` p90 3,612 ms, `harvest_crop` p90 4,133 ms, `break_rock_source` p90 2,960 ms, and
 * 22% of all executions outlive the 2,000 ms `cb48fdac` waits. Treating that interval as silence is why 74% of waits
 * came back while the action was still running.
 *
 * `awaiting_host_admission` is deliberately NOT here: that state waits on the Host, and measured over 1,205 admissions
 * the Host answers in p90 200 ms, so two seconds of it is a stall the caller should be told about rather than a
 * dispatch whose receipt is owed.
 */
const NODE_STATES_IN_FLIGHT: ReadonlySet<string> = new Set(["host_admitted", "running"]);

/**
 * The node states with nothing left to run, DERIVED from the one declaration (`BODY_PROGRAM_NODE_STATE_VERDICTS`).
 *
 * Everything here has stopped for good, so counting one of them as outstanding work would overstate what waiting can
 * still deliver. `rejected` and `skipped_dependency` are the two a naive reader misses: a plan whose remaining nodes
 * depend on a rejected one is still `active`, and the Mod will never dispatch the node that was refused or the
 * descendants it skipped. `abandoned` is the ADR-006 state for a dispatch whose outcome can never be known - settled
 * ignorance, which the plan itself reports as `failed`.
 *
 * The membership is not written here: a state added to the declaration is settled or moving by its own verdict, and
 * "nothing left to run" and "owes a reason" cannot come apart.
 */
const NODE_STATES_SETTLED: ReadonlySet<string> = new Set(
  BODY_PROGRAM_NODE_STATES.filter((state) => BODY_PROGRAM_NODE_STATE_VERDICTS[state] !== "moving"),
);

/**
 * The nodes this payload shows SETTLED, by the journal's own id.
 *
 * Identity, not a count: a plan can hold its `remaining` steady while one node finishes and another is admitted, and a
 * renewal keyed on that number would grant a window for work it had already counted. `NODE_STATES_SETTLED` is the
 * module's one statement about which states have stopped for good, so this cannot disagree with the counts beside it.
 */
function settledNodeIds(payload: unknown): ReadonlySet<string> {
  const plan = readPlanProgressSource(payload, true);
  if (plan === null) return new Set();
  const settled = new Set<string>();
  for (const node of plan.nodes) if (NODE_STATES_SETTLED.has(node.state)) settled.add(node.nodeId);
  return settled;
}

/**
 * What a wait that is NOT finished is still waiting on: the plan, the node, and the publication that ends it.
 *
 * The two questions this answers - which node, and what settles it - are both read off the payload the wait already
 * holds: `readPlanProgressSource` is the one reader of a status frame, and `NODE_STATES_IN_FLIGHT` is the module's own
 * statement about which node states owe a receipt. The node is chosen by the rule `ProgramStatusProgress.current` uses,
 * so the block and the progress published beside it cannot name different nodes for one plan.
 *
 * `null` is "the last read did not identify an active plan", never "nothing is wrong": a plan that stopped has nothing
 * left to wait on, and a payload nobody could classify says so in `unreadable`.
 */
function unsettledProgramme(payload: unknown): ProgramStatusWaitUnsettled | null {
  const plan = readPlanProgressSource(payload, true);
  if (plan === null || plan.state !== ACTIVE_PROGRAM_STATE) return null;
  const dispatched = plan.nodes.find((node) => NODE_STATES_IN_FLIGHT.has(node.state));
  const node = dispatched ?? plan.nodes.find((candidate) => !NODE_STATES_SETTLED.has(candidate.state));
  if (node === undefined)
    return Object.freeze({
      programId: plan.programId,
      node: null,
      settlesWith: PROGRAM_STATUS_WAIT_SETTLEMENT.programTerminal,
    });
  return Object.freeze({
    programId: plan.programId,
    node: Object.freeze({ nodeId: node.nodeId, actionId: node.actionId ?? null, state: node.state }),
    settlesWith:
      dispatched === undefined
        ? PROGRAM_STATUS_WAIT_SETTLEMENT.nodeDispatch
        : PROGRAM_STATUS_WAIT_SETTLEMENT.nodeReceipt,
  });
}

/**
 * The work a `program_status` payload still has outstanding, and how long the node in front of it has been there.
 *
 * A node list with states is not an answer to "should I wait again": four nodes of which two are `pending` reads the
 * same as four nodes of which three settled while the caller was not looking. The counts make the remaining work
 * something the caller can decide from, and `current.observedInStateMs` says whether the node it would be waiting on is
 * behaving like a normal action (measured per-action p90s are seconds, not tens of seconds) or has stopped moving.
 */
export interface ProgramStatusProgress {
  readonly total: number;
  /** Nodes in a settled state (`NODE_STATES_SETTLED`): nothing more will happen to them. */
  readonly settled: number;
  /** `total - settled`: what the plan still has to get through, including the node executing now. */
  readonly remaining: number;
  /** Nodes dispatched with their receipt still owed (`host_admitted`, `running`). */
  readonly running: number;
  /** Nodes not started yet: `pending`, or waiting for this Host's admission. */
  readonly queued: number;
  /**
   * The node the plan is on now - the first one in flight, or the next one it will start when nothing is in flight.
   *
   * `observedInStateMs` is how long THIS HOST has continuously watched that node in that state, across calls, so `0`
   * means the state is new to this process and does not mean the node has done nothing.
   */
  readonly current: Readonly<{ nodeId: string; state: string; observedInStateMs: number }> | null;
  /**
   * Every node's own clock, in the order the journal listed them - the same reading `current` publishes, for each node.
   *
   * `current` answers "what is the plan waiting on"; this answers "how long has EACH step been where it is", which is
   * what a per-node answer needs and what one plan cannot have two of: `plan_work` and
   * `stardew_action_program_status` read their clocks from this one ledger, so a node cannot have one elapsed time in
   * one tool's answer and a different one in the other's.
   */
  readonly nodes: readonly ProgramNodeProgress[];
}

/** One node's state and how long this Host has watched it there. */
export interface ProgramNodeProgress {
  readonly nodeId: string;
  readonly state: string;
  readonly observedInStateMs: number;
}

/**
 * One node of a programme the Mod's journal still shows in flight, as the Host last read it.
 *
 * `state` is the Mod's own token VERBATIM (`pending`, `host_admitted`, `running`), never a Host word for it: the batch
 * that carries this row and a `stardew_action_program_status` answer name one node one way.
 */
interface InFlightProgrammeNode {
  /** 0-based position in the journal's own node list, so the batch and the tool answer count the same steps. */
  readonly index: number;
  readonly nodeId: string;
  /** The Mod's own action name for this node, when the journal row named one. */
  readonly actionId?: string;
  readonly state: string;
  /** How long this Host has watched THIS node in that state. */
  readonly observedInStateMs: number;
}

/**
 * A programme the journal still calls `active`, with nothing settled - what a turn used to have to ask for.
 *
 * <p>
 * MEASURED 2026-11-11 (`round46`), from the run's own session: `plan_work` was accepted at 07:25:53 with
 * `{"accepted":true,"nodeCount":2,"settled":false,"remaining":2}`, she spoke twice over batches that said nothing about
 * it (`*推开门，晨风凉凉地扑在脸上* 门前这片草和石头还横着呢…`, `*靴底踩着屋里的木地板往西挪*`), and the world was first
 * observed moving at 07:26:34. She could not tell "dispatched" from "done", because the batch drew no line between
 * them: `<world-state>` said `revision 0，本轮无新观察` and `<world-facts>` had no line to add.
 * </p>
 *
 * <p>
 * THIS IS THE LEDGER'S OWN READING, not a second one. Every field comes from the payloads the Host already reads -
 * the submit echo, the settlement watch, and every `stardew_action_program_status` call all pass through
 * `observe` - so the block and the tool cannot disagree about a node's state or its clock.
 * </p>
 */
export interface InFlightProgramme {
  readonly programId: string;
  /** Scheduling tier (`background` < `normal` < `foreground`). */
  readonly priority?: BodyProgramPriority;
  /** Optional caller-supplied short goal label (`stardew_plan_work.intent`). */
  readonly intent?: string;
  /** Deterministic run-length summary of remaining unfinished node actions (e.g. `move_to_tile -> cut_weeds×5`). */
  readonly trunkSummary?: string;
  /** How long this programme has been tracked active by the Host, in ms. */
  readonly elapsedMs?: number;
  /** The journal's own node count for this programme. */
  readonly total: number;
  /** Nodes in a settled state (`NODE_STATES_SETTLED`): done, and nothing more will happen to them. */
  readonly settled: number;
  /** `total - settled`: what has NOT happened yet. */
  readonly remaining: number;
  /** How long ago the journal read this rendering came from. */
  readonly readAgeMs: number;
  /** The rows, journal order, bounded by `MAX_IN_FLIGHT_NODE_ROWS`. */
  readonly nodes: readonly InFlightProgrammeNode[];
  /** Node rows the bound left out. `0` inside the bound, and `total` above still covers them. */
  readonly omitted: number;
  /**
   * The tiles this programme's un-settled nodes addressed, as `x:y` - what a next plan must not ask for again.
   *
   * <p>
   * TILE, NOT TARGET ID, because a tile is the only address the journal publishes for a node in flight
   * (`BodyProgramNodeStatus.x`/`y`: "the tile this node addressed", read from the canonical arguments the Mod bound at
   * admission). A tile is the WEAKER identity: two families can publish a row at one tile, and a subtraction keyed on it
   * removes every row standing there. Weak is the safe direction - a row that is not offered cannot be worked twice.
   * </p>
   *
   * <p>
   * NOT BOUNDED BY `MAX_IN_FLIGHT_NODE_ROWS`, and that is the difference from `nodes`: the row list is a rendering, and
   * its cap exists so a batch stays readable. A guarantee that a queued node's work is not offered again cannot inherit a
   * rendering's cap, because a plan of 16 nodes would leave four tiles plainly available.
   * </p>
   */
  readonly unsettledTiles: readonly string[];
}

/** Every programme the journal still shows in flight, and the ones the bound left out. */
export interface InFlightProgrammeReading {
  readonly programmes: readonly InFlightProgramme[];
  readonly omittedProgrammes: number;
}

/**
 * How many node rows the in-flight block names.
 *
 * The same order of magnitude as the settled digest's bound (`MAX_SETTLED_DIGEST_NODES`, 20) and below it on purpose:
 * a node in flight prints a state and a clock, where a settled one prints its refusal. `plan_work` caps a script at 16
 * nodes, so a 16-node plan arrives at this bound with four rows COUNTED rather than dropped.
 */
export const MAX_IN_FLIGHT_NODE_ROWS = 12;

/** How many unsettled programmes the block names. The Mod serializes native mutation on one actor; this is slack. */
export const MAX_IN_FLIGHT_PROGRAMMES = 4;

/**
 * How old a journal read may be and still be evidence that a programme is in flight.
 *
 * The settlement watch re-reads once a second (`PROGRAM_SETTLEMENT_WATCH_INTERVAL_MS`), so healthy operation is three
 * orders of magnitude inside this. It exists for the other case: a watch that ended - an expired bound, a drained
 * runtime - leaves its last read in the ledger, and a batch that kept stating it would be reporting a programme
 * nothing is watching as though it were running now. Past the bound the reading says nothing, which is honest, and
 * `execution_stalled` is the fact that speaks for the silence.
 */
export const IN_FLIGHT_READING_MAX_AGE_MS = 30_000;

/** How many plans the Host keeps a node clock for. A measured run submitted 66 programs in 24 minutes, so this is slack. */
const MAX_OBSERVED_PROGRAMS = 64;

/** How long an unread plan keeps its clock: longer than any action, shorter than a session, so ids cannot be inherited. */
const OBSERVATION_RETENTION_MS = 10 * 60_000;

/** One plan's node clocks: when the Host first saw each node in the state it is in now, and that node's action. */
type ObservedProgram = {
  readonly programId: string;
  readonly startedAtMs: number;
  priority?: BodyProgramPriority;
  intent?: string;
  lastSeen: number;
  nodes: Map<string, { state: string; since: number; actionId?: string; tile?: string }>;
};

function priorityRank(priority: BodyProgramPriority | undefined): number {
  if (priority === "foreground") return 2;
  if (priority === "background") return 0;
  return 1;
}

const MAX_TRUNK_RUNS = 4;

/**
 * Deterministic run-length summary over unfinished nodes in execution order
 * (e.g. `move_to_tile -> cut_weeds×5 -> plant_seed×4`).
 */
export function summarizeProgramTrunk(
  nodes: readonly Readonly<{ actionId?: string | undefined; state?: string | undefined }>[],
): string {
  const runs: Array<{ actionId: string; count: number }> = [];
  for (const node of nodes) {
    if (node.state !== undefined && NODE_STATES_SETTLED.has(node.state)) continue;
    const actionId = node.actionId ?? "step";
    const last = runs[runs.length - 1];
    if (last !== undefined && last.actionId === actionId) last.count += 1;
    else runs.push({ actionId, count: 1 });
  }
  if (runs.length === 0) return "";
  const shown = runs
    .slice(0, MAX_TRUNK_RUNS)
    .map((run) => (run.count > 1 ? `${run.actionId}×${run.count}` : run.actionId));
  const extraSteps = runs.slice(MAX_TRUNK_RUNS).reduce((sum, run) => sum + run.count, 0);
  return extraSteps > 0 ? `${shown.join(" -> ")} -> +${extraSteps}` : shown.join(" -> ");
}

export interface ProgramProgressObserver {
  /** The progress a `program_status` payload describes, or `null` when that payload is not a found plan. */
  observe(payload: unknown, nowMs?: number): ProgramStatusProgress | null;
  /** Annotates optional human intent (and initial node actions before the first status poll). */
  annotateProgram(
    programId: string,
    intent?: string,
    nodes?: readonly Readonly<{ nodeId: string; actionId: string }>[],
    nowMs?: number,
    priority?: BodyProgramPriority,
  ): void;
  /**
   * Every programme this observer has read and the journal still calls `active`, with nothing settled left out.
   *
   * A READING, not a poll: it never reads the journal, never mints a fact and never starts a turn. The pump asks it when
   * it composes a batch, which is the only moment the answer is model-visible - and NOT when it decides whether a receipt
   * is a step or a lone outcome, because the receipt states that itself
   * (`event-pump.ts#factExecutionOrigin`).
   */
  inFlight(nowMs?: number): InFlightProgrammeReading;
  /**
   * Stops counting a programme the journal has just told this Host is no longer work.
   *
   * <p>
   * THE JOURNAL ALREADY SAID SO AND THE LEDGER DID NOT. A `program_stop` the Mod answers `succeeded` settles the
   * programme and cancels every node it had not finished (`OpenBodyProgramJournalAuthority.TryStop`), so nothing of it
   * is left for a next submission to queue behind - but the clocks above are only fed by `program_status` reads, and a
   * stop is answered on the control path. Measured `2a38ff31` (main session `01a26144`): a plan replacing a running one
   * with `stopActive: true` was stopped and then refused `plan_action_not_composable_ahead:answer_dialogue:modal` four
   * times against a row the stop had just cancelled, and the day stalled until the reading aged out
   * (`IN_FLIGHT_READING_MAX_AGE_MS`).
   * </p>
   * <p>
   * WHAT IT DOES NOT DO is decide that a programme ended: the caller passes only the ids the Mod answered a stop for, so
   * a stop that did not settle the programme (a persistence failure, a stale policy identity, an unknown dispatch) leaves
   * its row here and the next submission is still refused by name.
   * </p>
   */
  retire(programId: string): void;
  /**
   * Forgets every programme this observer has seen. A reader of the Mod's journal does not outlive the world it read: a new
   * runtime has its own session, so programmes another session left unsettled are not "in flight" for this one - they are
   * fiction, and a fiction here refuses the next real submission by name. Production calls this once per process (never);
   * tests call it between cases, which is the only point where two runtimes share one observer.
   */
  reset(): void;
}

/**
 * A ledger of "when did this Host first see THIS node in THIS state", and the progress it makes answerable.
 *
 * The elapsed time cannot come off the wire: `BodyProgramNodeStatus` carries no timestamp (protocol.ts:1503) and the
 * Mod's own history is the event log, which a status read does not page. The Host is already reading these payloads,
 * so it times what it reads. That is observation, not authority: a node's clock restarts whenever its state changes,
 * nothing here can make a plan look finished, and a payload that is not `found` is answered with `null`.
 */
function trimMapToCap<K, V>(map: Map<K, V>, cap: number): void {
  while (map.size > cap) {
    const firstKey = map.keys().next().value;
    if (firstKey === undefined) break;
    map.delete(firstKey);
  }
}

export function createProgramProgressObserver(): ProgramProgressObserver {
  const programs = new Map<string, ObservedProgram>();
  const intentsByProgramId = new Map<string, string>();
  const prioritiesByProgramId = new Map<string, BodyProgramPriority>();
  const initialNodesByProgramId = new Map<string, readonly Readonly<{ nodeId: string; actionId: string }>[]>();

  const fillProgramAnnotation = (
    programId: string,
    cleanIntent: string,
    priority: BodyProgramPriority | undefined,
    nodes: readonly Readonly<{ nodeId: string; actionId: string }>[] | undefined,
  ): void => {
    for (const program of programs.values()) {
      if (program.programId !== programId) continue;
      if (cleanIntent.length > 0) program.intent = cleanIntent;
      if (priority !== undefined) program.priority = priority;
      for (const node of nodes ?? []) {
        const anchor = program.nodes.get(node.nodeId);
        if (anchor !== undefined && anchor.actionId === undefined) anchor.actionId = node.actionId;
      }
    }
  };

  return Object.freeze({
    annotateProgram(
      programId: string,
      intent?: string,
      nodes?: readonly Readonly<{ nodeId: string; actionId: string }>[],
      nowMs: number = Date.now(),
      priority?: BodyProgramPriority,
    ): void {
      if (programId.length === 0) return;
      const cleanIntent = typeof intent === "string" ? intent.trim() : "";
      if (cleanIntent.length > 0) intentsByProgramId.set(programId, cleanIntent);
      if (priority !== undefined) prioritiesByProgramId.set(programId, priority);
      if (nodes !== undefined && nodes.length > 0) initialNodesByProgramId.set(programId, nodes);
      fillProgramAnnotation(programId, cleanIntent, priority, nodes);
      trimMapToCap(intentsByProgramId, MAX_OBSERVED_PROGRAMS);
      trimMapToCap(prioritiesByProgramId, MAX_OBSERVED_PROGRAMS);
      trimMapToCap(initialNodesByProgramId, MAX_OBSERVED_PROGRAMS);
      void nowMs;
    },
    retire(programId: string): void {
      if (programId.length === 0) return;
      // Every epoch of the id: a stop is a new `stopEpoch` of the same programme, and both rows timed the same plan.
      for (const [key, programme] of programs) if (programme.programId === programId) programs.delete(key);
    },
    reset(): void {
      programs.clear();
      intentsByProgramId.clear();
      prioritiesByProgramId.clear();
      initialNodesByProgramId.clear();
    },
    observe(payload: unknown, nowMs: number = Date.now()): ProgramStatusProgress | null {
      const plan = readPlanProgressSource(payload, true);
      if (plan === null) return null;
      // Keyed by the plan AND its STOP epoch: a STOP is a new epoch of the same id, whose nodes are about to be
      // cancelled and re-dispatched, so inheriting the previous epoch's clock would time work that no longer exists.
      const key = `${plan.programId}|${plan.stopEpoch}`;
      const previous = programs.get(key);
      const anchors = new Map(previous?.nodes ?? []);
      const knownInitialNodes = initialNodesByProgramId.get(plan.programId);
      const actionByNodeId = knownInitialNodes
        ? new Map(knownInitialNodes.map((entry) => [entry.nodeId, entry.actionId]))
        : undefined;
      let settled = 0;
      let running = 0;
      let current: ProgramStatusProgress["current"] = null;
      let next: ProgramStatusProgress["current"] = null;
      const views: ProgramNodeProgress[] = [];
      for (const node of plan.nodes) {
        const mappedAction = node.actionId ?? actionByNodeId?.get(node.nodeId);
        const {
          view,
          settled: isSettled,
          inFlight: isInFlight,
        } = observeNode(anchors, mappedAction === undefined ? node : { ...node, actionId: mappedAction }, nowMs);
        views.push(view);
        if (isSettled) settled += 1;
        else if (isInFlight) {
          running += 1;
          current ??= view;
        } else next ??= view;
      }
      if (plan.programId.length > 0 && plan.state === ACTIVE_PROGRAM_STATE) {
        const intent = previous?.intent ?? intentsByProgramId.get(plan.programId);
        const priority = previous?.priority ?? prioritiesByProgramId.get(plan.programId);
        programs.set(key, {
          programId: plan.programId,
          startedAtMs: previous?.startedAtMs ?? nowMs,
          ...(priority === undefined ? {} : { priority }),
          ...(intent === undefined ? {} : { intent }),
          lastSeen: nowMs,
          nodes: anchors,
        });
      } else {
        programs.delete(key);
        intentsByProgramId.delete(plan.programId);
        prioritiesByProgramId.delete(plan.programId);
        initialNodesByProgramId.delete(plan.programId);
      }
      pruneObservations(programs, nowMs);
      const remaining = plan.nodes.length - settled;
      return Object.freeze({
        total: plan.nodes.length,
        settled,
        remaining,
        running,
        queued: remaining - running,
        current: current ?? next,
        nodes: Object.freeze(views),
      });
    },
    inFlight(nowMs: number = Date.now()): InFlightProgrammeReading {
      const live: InFlightProgramme[] = [];
      for (const program of programs.values()) {
        const readAgeMs = Math.max(0, nowMs - program.lastSeen);
        if (readAgeMs > IN_FLIGHT_READING_MAX_AGE_MS) continue;
        const rows = [...program.nodes.entries()];
        const nodes = rows.slice(0, MAX_IN_FLIGHT_NODE_ROWS).map(([nodeId, anchor], index) =>
          Object.freeze({
            index,
            nodeId,
            ...(anchor.actionId === undefined ? {} : { actionId: anchor.actionId }),
            state: anchor.state,
            observedInStateMs: Math.max(0, nowMs - anchor.since),
          }),
        );
        const settled = rows.filter(([, anchor]) => NODE_STATES_SETTLED.has(anchor.state)).length;
        // Every tile a node that has NOT settled addressed, from the anchors and not from the rendered rows: the row cap
        // above is a rendering decision and must not decide what counts as work already queued.
        const unsettledTiles: string[] = [];
        for (const [, anchor] of rows)
          if (
            !NODE_STATES_SETTLED.has(anchor.state) &&
            anchor.tile !== undefined &&
            !unsettledTiles.includes(anchor.tile)
          )
            unsettledTiles.push(anchor.tile);
        const trunkSummary = summarizeProgramTrunk(
          rows.map(([, anchor]) => ({ actionId: anchor.actionId, state: anchor.state })),
        );
        const elapsedMs = Math.max(0, nowMs - program.startedAtMs);
        live.push(
          Object.freeze({
            programId: program.programId,
            ...(program.priority === undefined ? {} : { priority: program.priority }),
            ...(program.intent === undefined ? {} : { intent: program.intent }),
            ...(trunkSummary.length === 0 ? {} : { trunkSummary }),
            elapsedMs,
            total: rows.length,
            settled,
            remaining: rows.length - settled,
            readAgeMs,
            nodes: Object.freeze(nodes),
            omitted: rows.length - nodes.length,
            unsettledTiles: Object.freeze(unsettledTiles),
          }),
        );
      }
      // Highest scheduling priority first (foreground > normal > background), then FIFO tie-break on age/id.
      live.sort(
        (left, right) =>
          priorityRank(right.priority) - priorityRank(left.priority) ||
          left.readAgeMs - right.readAgeMs ||
          left.programId.localeCompare(right.programId),
      );
      const shown = live.slice(0, MAX_IN_FLIGHT_PROGRAMMES);
      return Object.freeze({
        programmes: Object.freeze(shown),
        omittedProgrammes: live.length - shown.length,
      });
    },
  });
}

/**
 * What a `program_status` payload says about one node: its state, why it stopped, and how the pinned `nodeId` joined it.
 *
 * @param anchors The plan's clocks, updated in place.
 * @param node The journal row, as `readPlanProgressSource` read it.
 * @param nowMs The read's clock.
 */
function observeNode(
  anchors: Map<string, { state: string; since: number; actionId?: string; tile?: string }>,
  node: Readonly<{ nodeId: string; state: string; actionId?: string; tile?: string }>,
  nowMs: number,
): Readonly<{
  view: ProgramNodeProgress;
  settled: boolean;
  inFlight: boolean;
}> {
  const anchor = anchors.get(node.nodeId);
  const actionId = node.actionId ?? anchor?.actionId;
  const tile = node.tile ?? anchor?.tile;
  if (anchor === undefined || anchor.state !== node.state)
    anchors.set(node.nodeId, {
      state: node.state,
      since: nowMs,
      ...(actionId === undefined ? {} : { actionId }),
      ...(tile === undefined ? {} : { tile }),
    });
  // The action a node runs is stable across its states, so a row that only starts naming it later (a payload that
  // dropped it, then one that carries it) fills the same anchor rather than restarting the clock above.
  else if (anchor.actionId === undefined && actionId !== undefined) anchor.actionId = actionId;
  // The tile is a property of the node's ARGUMENTS, so it is one fact for the node's whole life and survives a payload
  // that omits it - the same rule, one field over.
  else if (anchor.tile === undefined && tile !== undefined) anchor.tile = tile;
  return Object.freeze({
    view: Object.freeze({
      nodeId: node.nodeId,
      state: node.state,
      observedInStateMs: Math.max(0, nowMs - anchors.get(node.nodeId)!.since),
    }),
    settled: NODE_STATES_SETTLED.has(node.state),
    inFlight: NODE_STATES_IN_FLIGHT.has(node.state),
  });
}

/**
 * The Host's own observation of the plans it reads.
 *
 * One per process on purpose: the number is about the plan, not about the call, so a node the previous call already
 * saw running has been running since then rather than since this one began.
 */
export const programStatusProgress: ProgramProgressObserver = createProgramProgressObserver();

/**
 * Every programme this process is still reading as in flight - the one reading a delivered batch cannot derive itself.
 *
 * <p>
 * WHY THIS IS A FUNCTION AND NOT A PUMP FIELD. The facts a batch carries are receipts and world events, and none of them
 * names a programme or a node: an `execution_receipt` carries an `executionId`, not the step that owned it. The one
 * layer that knows is the journal ledger above, which the submit echo, the settlement watch and every status call all
 * write - so this hands the pump the SAME rendering `stardew_action_program_status` answers with, instead of a second
 * read of the bridge (which would be a second authority, and a network round-trip inside a turn).
 * </p>
 */
export function readInFlightProgrammes(nowMs: number = Date.now()): InFlightProgrammeReading {
  return programStatusProgress.inFlight(nowMs);
}

/**
 * Every tile an in-flight node has not got through yet: the work a next plan must not ask for a second time.
 *
 * <p>
 * THE SAME READING, one question further. `InFlightProgramme.remaining` says how much is left; these are the places it is
 * left in, so a snapshot that still publishes a tree she has already queued can stop offering it. Nothing here decides
 * anything: it is the journal's own rows, joined on the tile the journal itself publishes.
 * </p>
 */
export function inFlightTargets(reading: InFlightProgrammeReading): ReadonlySet<string> {
  const tiles = new Set<string>();
  for (const programme of reading.programmes) for (const tile of programme.unsettledTiles) tiles.add(tile);
  return tiles;
}

/**
 * Why the Host is idle, in the conditions an idle companion can actually be in.
 *
 * <p>
 * MEASURED 2026-11-21 (`round94`, one 535 s gap between two programmes, the run's own account): `wait.idle (reason:
 * "nothing_owed")` read 509.7 s of it - 171.1 s waiting for a fresh reading, 217.4 s waiting for the world's next fact,
 * 121.2 s with no wait named at all - and a task was unfinished through all of it. The word was the defect: `nothing_owed`
 * was computed from the journal's node count (`remaining === 0`), so between two programmes it answered NO PLAN HAS A NODE
 * LEFT - a statement about the executor's ledger - and a reader took it for a statement about the task. Those are not the
 * same fact, and the answer pooled three situations that need three different next steps.
 * </p>
 * <p>
 * THE THREE ARE THE ONES THAT DECIDE WHETHER ANYTHING SHOULD HAPPEN, in the order that decides it:
 * </p>
 * <ol>
 *   <li>`run_quiet` - the run is quiet by its own decision (STOP, an ended run, admission sealed). Nothing is owed because
 *     nothing may happen, and the honest reading is the decision, not a silence. STAY QUIET.</li>
 *   <li>`body_still_working` - her own plan still has nodes the journal has not seen settle. The wait is our executor's, and
 *     its settlement is the turn that carries it.</li>
 *   <li>`a_held_body` - the engine holds the actor: a menu, a native performance, an animation, a transition. Wait for the
 *     NATIVE actionable fact that ends it (`bodyHeldByEngine`), and do not wake: nothing a turn could do would be admitted.
 *     (`round84`: eleven `DialogueBox` facts each bought a turn in a cutscene and `lost 21 {no_presentation_lease}`.)</li>
 *   <li>`a_fresh_reading` - none of the above, and the pump holds a picture she has already been shown: the next plan would
 *     be composed from a world nobody has read since. The read path owns the ask, and one pipe round-trip that opens no turn
 *     is what this member authorizes. This is the member the other three used to be pooled under.</li>
 * </ol>
 * <p>
 * WHAT THE LIST DOES NOT SAY is how long to wait: no member names a duration, and none of them is a wake. A name is a
 * reason a run can print and a moment at which a condition can be acted on.
 * </p>
 */
export const IDLE_WAIT_REASON = Object.freeze({
  /** Her own plan still has nodes left: the wait is our executor's, not the world's. */
  bodyStillWorking: "body_still_working",
  /** The engine holds the actor (a menu, a performance, an animation): wait for the native actionable fact, do not wake. */
  heldBody: "a_held_body",
  /** The pump holds a picture she has already been shown: the next plan needs a world that has been read again. */
  freshReading: "a_fresh_reading",
  /** The run is quiet by its own decision (STOP, an ended run, sealed admission): stay quiet, and say so. */
  runQuiet: "run_quiet",
});

export const IDLE_WAIT_REASONS = Object.freeze(Object.values(IDLE_WAIT_REASON));

export type IdleWaitReason = (typeof IDLE_WAIT_REASONS)[number];

/**
 * The two facts about the world an idle decision needs, named rather than passed as bare booleans.
 *
 * <p>
 * BOTH ARE OTHER LAYERS' READINGS, COPIED NOWHERE: `heldBody` is the pump's own `bodyHeldByEngine` (the engine's admission
 * gate, the Mod's `actorDispositionKind`, and the transition hold, each of which publishes the fact that ends it), and
 * `runQuiet` is the Host's own decision (`#runTermination`). The journal reading this module already owns answers the third.
 * </p>
 */
export type IdleCondition = Readonly<{
  heldBody: boolean;
  runQuiet: boolean;
}>;

/** One idle wait: which of the four it was, and the population the answer was taken on. */
export interface IdleWaitReading {
  readonly reason: IdleWaitReason;
  readonly programmes: number;
  readonly remaining: number;
}

/**
 * The idle reason for one reading, so the span and any test asking the same question cannot disagree.
 *
 * `remaining` is summed over the programmes the reading shows; `programmes` is that same population's size. Both are
 * printed beside the reason because a wait of 35 s behind one node and one behind four plans are different facts, and a
 * bare word would answer neither.
 *
 * <p>
 * THE ORDER IS THE DECISION. `runQuiet` first because a session that will not make another turn is not waiting for anything
 * else, whatever the ledger still shows - and after it the two waits with a fact that ends them (`remaining > 0` is a
 * settlement, `heldBody` is the native actionable fact) come before the one that is ours to act on. The last member is not a
 * residual: it states the positive condition that the pump holds a picture she has already been shown
 * (`worldReadingAsk` is what the read path can still do about it).
 * </p>
 */
export function idleWaitReading(
  condition: IdleCondition,
  reading: InFlightProgrammeReading = readInFlightProgrammes(),
): IdleWaitReading {
  const programmes = reading.programmes.length;
  const remaining = reading.programmes.reduce((total, programme) => total + programme.remaining, 0);
  if (condition.runQuiet) return Object.freeze({ reason: IDLE_WAIT_REASON.runQuiet, programmes, remaining });
  // A plan whose last node has happened is not work left to wait for: its settlement is one watch interval away, and
  // `body_still_working` would say the executor had something in front of it when the only thing left is the answer.
  if (remaining > 0) return Object.freeze({ reason: IDLE_WAIT_REASON.bodyStillWorking, programmes, remaining });
  if (condition.heldBody) return Object.freeze({ reason: IDLE_WAIT_REASON.heldBody, programmes, remaining });
  return Object.freeze({ reason: IDLE_WAIT_REASON.freshReading, programmes, remaining });
}

/**
 * One node of a plan, answered where the caller wrote it: at its index, with the Mod's own state and reason.
 *
 * `state` is the Mod's node-state token VERBATIM (`BodyProgramNodeState` -> `BridgeSession.ToWire`), not a Host
 * translation. The four states a caller must be able to tell apart are `succeeded` (it did the thing, and its receipt
 * proved it), `rejected` (refused before it ran, `reasonCode` says why), `failed`/`cancelled` (it ran or was stopped
 * without succeeding, `reasonCode` is the action's own word), and the non-terminal `pending`,
 * `awaiting_host_admission`, `host_admitted`, `running`. Folding those into one "did not work" word would erase the
 * difference between a refusal and a cancellation, which is the difference between "fix the argument" and "you stopped
 * me".
 */
interface PlanNodeAnswer {
  /** The 0-based position among the nodes THIS plan carries, so a script can be read back positionally. */
  readonly index: number;
  readonly actionId: string;
  readonly state: string;
  /** `rejectionCode`, else `failureCode`: the Mod's own reason for a node that did not succeed. */
  readonly reasonCode?: string;
  /** The action-owned receipt's `reasonCode` when the node proved an effect. */
  readonly receiptReasonCode?: string;
  /** Where to go instead, when the reason was that the target had no route. */
  readonly hint?: string;
  /**
   * WHY, in the Mod's own words - the receipt's evidence for a node that STOPPED WITHOUT SUCCEEDING, carried verbatim.
   *
   * Present only where a node ended short of its effect, and absent everywhere else, because the two absences mean
   * different things. A `pending` or `running` node has not ended, so it has nothing to explain and the field is not
   * there: measured `round42`, 100+ live rows answered `{"state":"pending","reasonDetail":"unknown_reason:pending"}`
   * against 159 pending, 400 succeeded, 47 failed and 22 rejected, which dressed every queued step as a defect and
   * buried the 69 rows that were one. A `succeeded` node proves its effect instead.
   *
   * Where it IS owed, a settlement that named NO reason anywhere on the row answers `unknown_reason:<state>` rather than
   * omitting the key, so "the Mod had nothing more to say" and "the Host forgot to ask" cannot be the same answer. A row
   * that names its reason elsewhere - a `reasonCode`, or the `skippedBecause` producers a skip is owed to - does not owe
   * this one, and must not carry it: measured 2026-11-11 (`multiday_routine`, 10 rows of one session) every placeholder
   * stood beside a named reason, so `reasonCode: "no_modal_present"` arrived with `reasonDetail: "unknown_reason:failed"`
   * and the model read the reason denied in the field that carries it.
   *
   * Never re-rendered and never summarised: `owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1` is what the refusing
   * layer wrote, and a Host that reformatted it into prose would be a second author of a fact it did not observe.
   */
  readonly reasonDetail?: string;
  /** The tile the node acts on, when its arguments name one - the coordinate a refusal is read against. */
  readonly tile?: Readonly<{ x: number; y: number }>;
  /**
   * How long this Host has watched a node that has NOT stopped, in its current state.
   *
   * Absent on a terminal node: nothing is still being watched. Present on the rest, including a `pending` one, so
   * "running for twelve seconds" is a fact the caller can size against "queued for twelve seconds".
   */
  readonly elapsedMs?: number;
  /**
   * WHY a node was skipped, named: the producers this node waits on that stopped without succeeding.
   *
   * Present only on `skipped_dependency`, and only when the compiled graph names such a producer. `skipped_dependency`
   * is the one state that says nothing on its own - it is `skipped` because of ANOTHER node, and a caller told only the
   * token has to guess which step to fix. Measured 2026-11-09: 102 of 469 nodes over one run, where a single
   * `no_native_path` failure skipped 15 (`plan_1661`); a caller reading "15 skipped" without the name learns nothing
   * about the one tile to avoid.
   *
   * Absent is a fact too, and not the same one: when a program is abandoned the Mod settles every never-attempted node
   * as `skipped_program_abandoned`, whose own token names that cause (so it is not this state and owes no producer), and
   * a skip whose producers are not in the graph (or are still running) names nothing rather than guessing one.
   */
  readonly skippedBecause?: readonly Readonly<{ nodeId: string; reasonCode: string }>[];
  /**
   * The pass's own ROW TABLE, verbatim - what a batch node proved it did, one row per row.
   *
   * <p>
   * A `for_each` node settles ONE node for sixty tiles, and the Mod writes the whole pass into its
   * `BodyProgramJournalNode.Evidence` (`RouteReenteringBodyProgramExecutor.Aggregate`: `{"state":…,"succeeded":N,…,
   * "rows":[{"x":67,"y":19,"action":"till_soil","state":"refused","reasonCode":…,"detail":…}]}`). Until this field
   * existed the projection kept the node's state and dropped the table, so a pass that had fifteen blocked tiles and
   * forty-five good ones reached a caller as `succeeded` - and `round63` is the reading: `plan_239_2793c52c60b8cadf`
   * node `n02` settled `succeeded` with fifteen `soil_tilled` receipts, and the run's own bundle carries
   * `{"nodeId":"n02","actionId":"for_each","state":"succeeded"}` and no row of it. **A count is not this field**:
   * which tile was refused, and what was on it, is the fact that makes the next plan different from this one.
   * </p>
   *
   * <p>
   * CARRIED, NEVER RENDERED. The Mod's own bytes, under the Mod's own name, bounded by the Mod's own
   * `BodyProgramValidation.IsOpaqueTerminalProof` (1..4096) - the aggregate is built to that same ceiling
   * (`MaximumAggregateChars`) and counts what it could not fit (`rowsOmitted`), so a table that arrives short says so
   * itself rather than being cut here. Absent on every node that proved no effect, which is `rejected`, `failed`,
   * `cancelled`, `recovery_required` and every state short of a terminal one (ADR-006: a node claiming no effect must
   * not present proof of one).
   * </p>
   */
  readonly evidence?: string;
  /**
   * The pass's own verdict line, verbatim: `for_each_pass:decided=60:succeeded=45:left_alone=0:omitted=0`, or the
   * `partially_succeeded` spelling with `failed`/`refused` beside them.
   *
   * <p>
   * The Mod's `BodyProgramJournalNode.PostconditionVerification`. It is the one sentence that says HOW MANY of the rows
   * the table lists did the thing, and `partially_succeeded` lives only here - a batch node carries no other field that
   * distinguishes "all sixty" from "forty-five of sixty". Carried for the same reason `evidence` is: it is the
   * producer's own words, and re-deriving the counts here would be a second author of a fact the Mod observed.
   * </p>
   */
  readonly postconditionVerification?: string;
  /**
   * The family this step's work CONSUMED, typed - the Mod's `BodyProgramJournalNode.Chore`.
   *
   * <p>
   * The settlement renders what is LEFT of a chore, and the one thing it cannot derive is which family a step worked:
   * that is the Mod's declaration (the action's own `Chore` claim). It used to arrive only inside `evidence`'s
   * `chore=<family>` clause, so the reader found it with `indexOf` - a space, a reordered pair or a renamed key turned a
   * finished chore into `未测`. This field is the same family in a shape no separator can break.
   * </p>
   *
   * <p>
   * Present only where the node PROVED an effect (`succeeded`/`partially_succeeded`), the same states `evidence` rides:
   * a step that proved nothing finished no chore. A `for_each` pass names the ONE family its rows agree on, or nothing.
   * </p>
   */
  readonly chore?: string;
  /**
   * The addresses this step proved the reading no longer describes - the Mod's `BodyProgramJournalNode.Evicted`.
   *
   * <p>
   * THE PAIR WITH `chore`, AND THEY ARE THE SAME KIND OF FACT: `chore` says what the step's work CONSUMED, `evicted` says
   * what it INVALIDATED - a row it took out of the world, a row the world answered is not there, or a tile whose state it
   * changed. Both are the Mod's own statements arriving typed, both are legal only where the node PROVED an effect, and
   * both exist because the reader used to find them by scanning the node's `evidence` string: the row list was subtracted
   * from a reading by splitting `target=`/`expected=`/`removed=`/`changed=` out of `key=val;` text, so a space or a
   * renamed key turned a finished removal into "nothing was removed" (`round78`, `round80`).
   * </p>
   *
   * <p>
   * An entry is a row's own opaque id (`rock_source_d941…`) or, for a row with no identity of its own, the tile it stands on
   * (`62:19`) - one address space, two spellings, because that is how `rowTargetId` (game-world-vocabulary.ts) gives a row
   * its address. A `for_each` pass unions its rows into one list here, since the settlement is the only shape its proofs
   * reach a reader in.
   * </p>
   */
  readonly evicted?: readonly string[];
}

/** A plan's per-node answer, and the batch statement that goes with it. */
export interface PlanBatchAnswer {
  readonly nodes: readonly PlanNodeAnswer[];
  /** True only when every node reached a terminal state. Never true of a batch that is still running. */
  readonly settled: boolean;
  /** Nodes with nothing terminal to report yet. `0` exactly when `settled`. */
  readonly remaining: number;
}

/**
 * The node a plan answer has to name, as the Host compiled it: the id the Mod's journal will carry it under, the
 * action, the arguments the caller wrote, and the nodes it waits on.
 *
 * `dependsOn` is the compiled graph's own CONSUMPTION edge (`body-program-script.ts` `emitPlanNode`), which is what
 * lets this answer say which producer a skip is owed to instead of only that it happened.
 */
export interface PlanAnswerNode {
  readonly nodeId: string;
  readonly actionId: string;
  readonly arguments: Readonly<Record<string, Readonly<{ type: string; canonicalValue?: string }>>>;
  readonly dependsOn?: readonly string[];
}

/**
 * The state a plan answers for a node the Mod's journal said nothing about.
 *
 * Not `pending`: a node the journal does not list has not been shown to be waiting, and reporting it as queued would be
 * the Host inventing progress. It is counted as remaining, so a batch with an unreadable node can never read as
 * settled.
 */
const PLAN_NODE_STATE_UNREADABLE = "unknown";

/**
 * What became of each node the caller wrote, joined on the identity the frame carries.
 *
 * <p>
 * THE JOIN IS THE NODE ID, and it has to be: `plan_work` compiles the ids itself (`n001`, `n002`, ... and
 * `n003_approach` for a walk the compiler inserts before a door), and the Mod's journal accepts the candidate's own ids
 * verbatim (`OpenBodyProgramJournalAuthority.Accept` -> `new VerifiedBodyProgramNode(node.NodeId, ...)`), so
 * `nodes[].nodeId` on the status snapshot is the same string the Host compiled. Nothing here reads array position, so
 * a snapshot that lists its nodes in another order - or a node the Mod re-attempts - cannot be reported against the
 * wrong step.
 * </p>
 * <p>
 * WHY THIS EXISTS AT ALL: measured in a companion's own session, `plan_work` answered `settled: false` for every batch,
 * which is a statement about the CALL and was read as one about the WORK. It re-submitted an identical `sleep({})`
 * three times in twenty seconds, its average batch fell 8.00 -> 5.04 -> 4.47 across one run, and one `sleep` refused
 * with `actor_held_by_modal` was only discovered from a later fact batch. The states were always in the journal; what
 * was missing was this projection.
 * </p>
 */
export function planBatchAnswer(
  compiled: readonly PlanAnswerNode[],
  snapshot: unknown,
  clocks: readonly ProgramNodeProgress[] = [],
): PlanBatchAnswer {
  const journal = new Map(readPlanJournalNodes(snapshot).map((node) => [node.nodeId, node] as const));
  const elapsed = new Map(clocks.map((node) => [node.nodeId, node.observedInStateMs] as const));
  const nodes = compiled.map((node, index) => {
    const row = journal.get(node.nodeId);
    const state = row?.state ?? PLAN_NODE_STATE_UNREADABLE;
    const reasonCode = row?.rejectionCode ?? row?.failureCode ?? null;
    const hint = row?.hint ?? null;
    const skippedBecause = state === "skipped_dependency" ? producersThatSkipped(node.dependsOn, journal) : [];
    const reasonDetail = planNodeReasonDetail(
      state,
      reasonCode !== null || skippedBecause.length > 0,
      row?.refusalDetail ?? null,
      row?.recoveryDiagnostic ?? null,
    );
    const tile = planNodeTile(node.arguments);
    const clock = NODE_STATES_SETTLED.has(state) ? undefined : elapsed.get(node.nodeId);
    return Object.freeze({
      index,
      actionId: node.actionId,
      state,
      ...(reasonCode === null ? {} : { reasonCode }),
      ...(row?.receiptReasonCode == null ? {} : { receiptReasonCode: row.receiptReasonCode }),
      ...(hint === null ? {} : { hint }),
      ...(reasonDetail === null ? {} : { reasonDetail }),
      ...(tile === undefined ? {} : { tile }),
      ...(clock === undefined ? {} : { elapsedMs: clock }),
      ...(skippedBecause.length === 0 ? {} : { skippedBecause }),
      ...(row?.evidence == null ? {} : { evidence: row.evidence }),
      ...(row?.postconditionVerification == null ? {} : { postconditionVerification: row.postconditionVerification }),
      ...(row?.chore == null ? {} : { chore: row.chore }),
      ...(row?.evicted == null ? {} : { evicted: row.evicted }),
    });
  });
  const remaining = nodes.filter((node) => !NODE_STATES_SETTLED.has(node.state)).length;
  return Object.freeze({ nodes: Object.freeze(nodes), settled: remaining === 0, remaining });
}

/**
 * WHY a node ended, as the row states it: the Mod's own detail, else the state it stopped in.
 *
 * <para>
 * The state's own verdict decides whether a reason is owed at all (`BODY_PROGRAM_NODE_STATE_VERDICTS`), so `null` means
 * "nothing to explain" in exactly two cases: the node has not stopped (`pending`, `host_admitted`, `running`, and the
 * Host's own `unknown` for a node the journal does not list - none of them has ended, so none of them has a reason), or
 * it `succeeded`, where the receipt's effect is the answer. Everything the declaration calls `stopped_without_success`
 * answers a string or carries the reason in another field of the row (`reasonCode`, `skippedBecause`), never a bare
 * silence. That is deliberate. `round41` measured the whole defect this closes: `shop_purchase` refused
 * `shop_counter_out_of_reach` six times while the Mod's receipt held
 * `owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1`, the model read only the code, and it invented the world fact it
 * needed. Ninety-four `program_status` replies in that round carried no `evidence` and no `detail` at all.
 * </para>
 * <para>
 * `unknown_reason:<state>` is therefore the placeholder for "this node ENDED and NOTHING on its row says why", and where
 * it is owed it must stay IMPOSSIBLE to omit: a row that simply dropped the key would be indistinguishable from one whose
 * refusal carried no detail, and the difference between "the Mod said nothing" and "there was nothing to say" is the
 * difference between a bug and a success. It never coexists with a real detail, because the two are arms of one `??`
 * chain. It is never owed by a node that has not ended: that row would report a settlement defect about a step that is
 * still queued, and `round42` shows it buries the rows that are real.
 * </para>
 * <para>
 * IT IS NOT OWED BY A ROW THAT NAMES ITS REASON ELSEWHERE. `reasonCode` and `skippedBecause` are on the same row, so a
 * placeholder beside either of them says the reason is unknown in the one field that carries it - measured 2026-11-11
 * (`multiday_routine`): all ten placeholder rows of one session named their reason (six beside a `reasonCode` such as
 * `no_modal_present`, four beside the `skippedBecause` producer), and not one of them stood for a silent Mod. The
 * placeholder keeps its force only while it means "nothing here explains this", which is why it is the empty case's word
 * alone.
 * </para>
 * <para>
 * `recoveryDiagnostic` is consulted for the same reason: the journal's own `execution_uncertain` did not use to reach the
 * wire, so `recovery_required` would otherwise answer `unknown_reason:recovery_required` - a second lie about a state the
 * Mod had already explained.
 * </para>
 */
export function planNodeReasonDetail(
  state: string,
  reasonNamedOnTheRow: boolean,
  refusalDetail: string | null,
  recoveryDiagnostic: string | null,
): string | null {
  if (bodyProgramNodeStateVerdict(state) !== "stopped_without_success") return null;
  const modSaid = refusalDetail ?? recoveryDiagnostic;
  if (modSaid !== null) return modSaid;
  return reasonNamedOnTheRow ? null : `unknown_reason:${state}`;
}

/**
 * The producers of a skipped node that stopped without succeeding, named with the reason each stopped.
 *
 * Derived from TWO facts the answer already holds - the compiled graph's edges and the Mod's own states - and from
 * nothing else: a producer is named only when the journal says it is settled and not `succeeded`, so a skip this graph
 * cannot explain stays unexplained instead of borrowing someone else's reason. A transitive skip (`c` depends on `b`,
 * `b` on `a`) names `b`, the node actually waited on, because `b` carries its own answer about `a`.
 */
function producersThatSkipped(
  dependsOn: readonly string[] | undefined,
  journal: ReadonlyMap<string, PlanJournalNode>,
): readonly Readonly<{ nodeId: string; reasonCode: string }>[] {
  if (dependsOn === undefined) return [];
  const named: { nodeId: string; reasonCode: string }[] = [];
  for (const producerId of dependsOn) {
    const producer = journal.get(producerId);
    if (producer === undefined || producer.state === "succeeded" || !NODE_STATES_SETTLED.has(producer.state)) continue;
    named.push(
      Object.freeze({
        nodeId: producerId,
        reasonCode: producer.rejectionCode ?? producer.failureCode ?? producer.state,
      }),
    );
  }
  return Object.freeze(named);
}

/** One journal row as a plan answer reads it: the Mod's state, and the reasons that may ride with it. */
type PlanJournalNode = Readonly<{
  nodeId: string;
  state: string;
  rejectionCode?: string | null;
  failureCode?: string | null;
  hint?: string | null;
  refusalDetail?: string | null;
  recoveryDiagnostic?: string | null;
  evidence?: string | null;
  postconditionVerification?: string | null;
  chore?: string | null;
  /**
   * The addresses the node proved the reading no longer describes, read for the same reason as `chore` above and as the
   * two proof fields: this is the ONE reader of a status frame, so a field it does not read is a field no plan answer -
   * and therefore no settlement - can ever carry.
   */
  evicted?: readonly string[] | null;
  receiptReasonCode?: string | null;
}>;

/**
 * The node rows a status snapshot carries, read defensively for the same reason `readPlanProgressSource` is: this is
 * the shape of a frame from another process, and a row it cannot read is a row a plan answer must not guess at.
 */
function readPlanJournalNodes(snapshot: unknown): readonly PlanJournalNode[] {
  if (typeof snapshot !== "object" || snapshot === null) return [];
  const rows = (snapshot as Record<string, unknown>).nodes;
  if (!Array.isArray(rows)) return [];
  const nodes: PlanJournalNode[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const entry = row as Record<string, unknown>;
    if (typeof entry.nodeId !== "string" || typeof entry.state !== "string") continue;
    const evicted = Array.isArray(entry.evicted)
      ? entry.evicted.filter((address): address is string => typeof address === "string")
      : [];
    nodes.push(
      Object.freeze({
        nodeId: entry.nodeId,
        state: entry.state,
        rejectionCode: typeof entry.rejectionCode === "string" ? entry.rejectionCode : null,
        failureCode: typeof entry.failureCode === "string" ? entry.failureCode : null,
        hint: typeof entry.hint === "string" ? entry.hint : null,
        refusalDetail: typeof entry.refusalDetail === "string" ? entry.refusalDetail : null,
        recoveryDiagnostic: typeof entry.recoveryDiagnostic === "string" ? entry.recoveryDiagnostic : null,
        // The two proof fields a batch node carries. Read here rather than at a call site because this is the ONE reader
        // of a status frame, and a field it does not read is a field no plan answer can ever carry.
        evidence: typeof entry.evidence === "string" ? entry.evidence : null,
        postconditionVerification:
          typeof entry.postconditionVerification === "string" ? entry.postconditionVerification : null,
        // The family the step worked, typed. Read here for the same reason as the two proof fields above: this is the ONE
        // reader of a status frame, and a field it does not read is a field no plan answer can ever carry.
        chore: typeof entry.chore === "string" ? entry.chore : null,
        // The addresses it invalidated, typed - the same kind of fact as `chore` one line up: what the work consumed, and
        // what it left no longer worth offering. A list rather than a string for the reason the field exists at all, so an
        // entry that is not a string is unreadable here rather than cast, and a row that proved nothing carries no list.
        evicted: evicted.length === 0 ? null : Object.freeze(evicted),
        receiptReasonCode: typeof entry.receiptReasonCode === "string" ? entry.receiptReasonCode : null,
      }),
    );
  }
  return nodes;
}

/**
 * The tile a node acts on, when its arguments name one as two integers.
 *
 * Read from the arguments the caller wrote rather than from the snapshot: the compile-time arguments are what the node
 * was submitted with, and the tile is the one fact that makes "node 3 failed at 61,18" sayable without matching an
 * execution id. Absent for the thirteen families whose rows carry no tile, and for an action that names none.
 */
function planNodeTile(arguments_: PlanAnswerNode["arguments"]): Readonly<{ x: number; y: number }> | undefined {
  const x = arguments_.x;
  const y = arguments_.y;
  if (x?.type !== "integer" || y?.type !== "integer") return undefined;
  if (x.canonicalValue === undefined || y.canonicalValue === undefined) return undefined;
  const xValue = Number(x.canonicalValue);
  const yValue = Number(y.canonicalValue);
  if (!(Number.isSafeInteger(xValue) && Number.isSafeInteger(yValue))) return undefined;
  return Object.freeze({ x: xValue, y: yValue });
}

/**
 * How many consecutive polls with an unchanged snapshot end a wait early.
 *
 * An expired wait is the expensive outcome, and it is usually the predictable one: measured 2026-10-30, a 32-minute run
 * issued **82 `program_status` calls with `waitMs` set, 2,084 s of requested waiting (34.7 min), and only 21 of them
 * (26%) reached a terminal state**. The model had learned to wait instead of polling and then treated the wait as work.
 *
 * WHAT COUNTS IS THE POPULATION, and it is `unsettledProgramme` - the same reader the answer names its plan with: this
 * arm fires only when the read says no active program still owes a publication, which is a frame that is not a plan (a
 * request the Mod could not read) or a plan with nothing left to publish. Every state in which a plan owes SOMETHING -
 * a dispatch for a queued node, a receipt for a dispatched one, a terminal state for a finished one - is outside it, so
 * the arm can no longer hand back a plan that is merely earlier than the model expected. Measured
 * (`multiplayer-loop-dd3a784b`): a plan admitted with 17 nodes queued came back after this arm's two seconds with its
 * first node unstarted, and the turns that bought were spent on `emote`.
 *
 * The interval, not the bound, is what makes the remaining case safe: nothing a longer hold could learn is coming, and
 * two polls at the 250 ms interval is half a second against a caller's own bound that may be thirty seconds.
 */
const UNCHANGED_POLLS_BEFORE_EARLY_RETURN = 8;

/**
 * Is this `program_status` payload finished?
 *
 * `active` is the only state that is still going. Everything else - `succeeded`, `failed`, `cancelled`,
 * `recovery_required`, `quarantined` - has stopped for good. `recovery_required` and `quarantined` especially: a plan
 * that will never run again is exactly what a waiting caller needs told, and treating it as "still running" is how a
 * poller waits for news that cannot come.
 *
 * `not_found` counts as finished for the same reason: there is no longer anything to wait for, and the answer does
 * not change by asking again. `invalid_input` does not - that is a caller error, not a plan state, and the read that
 * produced it will keep producing it, so the loop must not spin on it.
 *
 * The boolean is a projection of `programStatusTerminality`, not a second reading of the same payload: a caller that
 * needs the third state asks the classifier, and the two can never disagree about one frame.
 */
export function isTerminalProgramStatus(payload: unknown): boolean {
  return programStatusTerminality(payload).terminality === "terminal";
}

/**
 * What one `program_status` payload PROVES about the plan, and - when it proves nothing - which answer was unreadable.
 *
 * The two answers a payload can give are `terminal` (`not_found`, or a `found` plan in any state but `active`) and
 * `active`. Everything else is a payload this Host cannot classify: a frame that is not an object, a code the Host
 * does not know (`invalid_input` included), a `found` claim with no snapshot, or one with no state on it. Those are
 * named rather than guessed, because the guess that used to be made here - "not terminal" - is a statement about the
 * plan that the read never established.
 */
export function programStatusTerminality(payload: unknown): ProgramStatusReadTerminality {
  if (typeof payload !== "object" || payload === null) return unreadableAnswer("unreadable_payload");
  const record = payload as Record<string, unknown>;
  if (record.code === "not_found") return Object.freeze({ terminality: "terminal", unreadable: null });
  if (record.code !== "found")
    return unreadableAnswer(typeof record.code === "string" ? record.code : "unreadable_code");
  const snapshot = record.snapshot;
  if (typeof snapshot !== "object" || snapshot === null) return unreadableAnswer("found_without_snapshot");
  const state = (snapshot as Record<string, unknown>).state;
  if (typeof state !== "string") return unreadableAnswer("found_without_state");
  return Object.freeze({
    terminality: state === ACTIVE_PROGRAM_STATE ? "active" : "terminal",
    unreadable: null,
  });
}

function unreadableAnswer(unreadable: string): ProgramStatusReadTerminality {
  return Object.freeze({ terminality: "unknown", unreadable });
}

/**
 * Poll until the plan stops or the bound runs out, then return the LAST read either way.
 *
 * `first` is the caller's own read, which it already made; the wait starts from it rather than repeating it, so a plan
 * that finished before the wait began costs nothing extra and every later comparison is against what the caller was
 * actually told.
 *
 * EVERY return arm goes through `settle`, and `settle` asks the payload it is about to hand back. That is the whole
 * structure of the fix: an arm that says `false` by itself is a claim about a plan that read said had finished, and
 * two of these arms did exactly that - one on expiry, one on the unchanged-poll return - so a plan that rolled over
 * on the last poll came back as "did not reach terminal" and a caller re-dispatched work that had already run.
 *
 * `bound` decides what "runs out" MEANS: a NUMBER is a duration the caller named and nothing extends it; a
 * `ProgramStatusSilenceBound` is the plan's own silence, so every node that reaches a settled state restarts the window.
 * The loop, the reader and the facts are the same either way - one waiter, two questions - and the silence arm answers
 * with the progress that bought it its time (`settledWhileHeld`) so a long hold explains itself. The loop branches only on
 * whether anything can renew the bound, not on what to report, so its own type is the union of the two answers; the
 * overloads above are what tell a caller which one it asked for.
 */
export function waitForTerminalProgramStatus<TResult>(
  read: () => Promise<TResult>,
  first: TResult,
  bound: number,
  now?: () => number,
  sleep?: (milliseconds: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<ProgramStatusWaitOutcome<TResult>>;
export function waitForTerminalProgramStatus<TResult>(
  read: () => Promise<TResult>,
  first: TResult,
  bound: ProgramStatusSilenceBound,
  now?: () => number,
  sleep?: (milliseconds: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<PlanSettlementWaitOutcome<TResult>>;
/**
 * The two above, for a caller whose bound is a value of BOTH kinds - `stardew_plan_work` takes a duration the caller named
 * or the silence bound it defaults to, and passes whichever it decided on. Its answer is the union because which facts
 * came back depends on which question it asked: only the silence arm reports `settledWhileHeld` and `cutByHoldCeiling`.
 */
export function waitForTerminalProgramStatus<TResult>(
  read: () => Promise<TResult>,
  first: TResult,
  bound: ProgramStatusWaitBound,
  now?: () => number,
  sleep?: (milliseconds: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<ProgramStatusWaitOutcome<TResult> | PlanSettlementWaitOutcome<TResult>>;
export async function waitForTerminalProgramStatus<TResult>(
  read: () => Promise<TResult>,
  first: TResult,
  bound: ProgramStatusWaitBound,
  now: () => number = Date.now,
  sleep: (milliseconds: number) => Promise<void> = defaultSleep,
  signal?: AbortSignal,
): Promise<ProgramStatusWaitOutcome<TResult> | PlanSettlementWaitOutcome<TResult>> {
  const effectiveSignal = signal ?? waitSignalStorage.getStore();
  const sleepOrDetach = async (milliseconds: number): Promise<void> => {
    if (effectiveSignal === undefined) {
      await sleep(milliseconds);
      return;
    }
    if (effectiveSignal.aborted) return;
    let onAbort: (() => void) | undefined;
    try {
      await Promise.race([
        sleep(milliseconds),
        new Promise<void>((resolve) => {
          onAbort = () => resolve();
          effectiveSignal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } finally {
      if (onAbort !== undefined) effectiveSignal.removeEventListener("abort", onAbort);
    }
  };
  const windowMs = Math.max(
    0,
    Math.min(MAX_PROGRAM_STATUS_WAIT_MS, Math.trunc(typeof bound === "number" ? bound : bound.silenceMs)),
  );
  const declaredActiveWindowMs = typeof bound === "number" ? undefined : bound.activeNodeSilenceMs;
  const activeWindowMs =
    typeof declaredActiveWindowMs === "number" && Number.isFinite(declaredActiveWindowMs)
      ? Math.max(windowMs, Math.min(MAX_PROGRAM_STATUS_WAIT_MS, Math.trunc(declaredActiveWindowMs)))
      : null;
  const startedAtMs = now();
  // THE TOTAL the renewals cannot cross, and `Infinity` for a duration - a bound the caller named has no ceiling to
  // reach, because nothing extends it in the first place.
  const holdDeadline =
    typeof bound === "number" ? Number.POSITIVE_INFINITY : startedAtMs + Math.max(0, Math.trunc(bound.holdMs));
  let lastSettlementAtMs = startedAtMs;
  const initiallyInFlight =
    activeWindowMs !== null && unsettledProgramme(first)?.settlesWith === PROGRAM_STATUS_WAIT_SETTLEMENT.nodeReceipt;
  // THE DEADLINE IS THE WINDOW, CAPPED BY THE TOTAL. The cap is what makes the ceiling a bound rather than a second
  // check: every renewal below is written through it, so the loop the windows already drive is the loop the total ends,
  // and no arm of it can be reached only when the ceiling is.
  let deadline = Math.min(lastSettlementAtMs + (initiallyInFlight ? activeWindowMs : windowMs), holdDeadline);
  let previous = first;
  let snapshotChanged = false;
  let unchangedPolls = 0;
  // `null` for a duration: nothing renews a bound the caller named. A silence window starts from the settlements
  // `first` already carried, because a node that was done before this call cannot buy it another window.
  const settledNodes = typeof bound === "number" ? null : new Set(settledNodeIds(first));
  let settledWhileHeld = 0;
  // The flag comes from the read AND the clock, not from the arm that returned. `settle` takes no terminality and no
  // "why it ended" argument, so no return arm can state either: a read that proved the plan stopped ended the wait on
  // its settlement, the ceiling is the clock having reached the total, which `holdDeadline` is the one statement of, and
  // a detached signal is the caller being preempted. The three together are `handedBackBy`'s whole derivation.
  const settle = (result: TResult): ProgramStatusWaitOutcome<TResult> | PlanSettlementWaitOutcome<TResult> => {
    const readTerminality = programStatusTerminality(result);
    return Object.freeze({
      result,
      waited: Object.freeze({
        terminality: readTerminality.terminality,
        unreadable: readTerminality.unreadable,
        snapshotChanged,
        unsettled: unsettledProgramme(result),
        handedBackBy:
          readTerminality.terminality === "terminal"
            ? PROGRAM_STATUS_WAIT_HAND_BACK.programSettled
            : effectiveSignal?.aborted === true
              ? PROGRAM_STATUS_WAIT_HAND_BACK.playerInput
              : PROGRAM_STATUS_WAIT_HAND_BACK.waitBound,
        ...(effectiveSignal === undefined
          ? {}
          : { detached: effectiveSignal.aborted && readTerminality.terminality !== "terminal" }),
        ...(settledNodes === null
          ? {}
          : {
              settledWhileHeld,
              cutByHoldCeiling: now() >= holdDeadline && readTerminality.terminality !== "terminal",
            }),
      }),
    });
  };
  // Every read passes through here, so the expiry read counts the same as any other: a plan that moved on the last
  // poll before the deadline is a plan that moved, and saying otherwise is the blindness this reports on.
  const readOnce = async (): Promise<TResult> => {
    const result = await read();
    if (programSnapshot(result) !== programSnapshot(previous)) {
      snapshotChanged = true;
      unchangedPolls = 0;
    } else if (unsettledProgramme(result) === null) {
      // The read names no active program owing a publication, which is the only silence a longer hold cannot resolve:
      // nothing else in this frame can move, and asking again says the same. A plan with a queued node, a dispatched
      // node or a finished one is OUTSIDE this arm - it owes a dispatch, a receipt or its own terminal state - so its
      // next publication is guaranteed to come and only the bound, the settlement or the player may end the hold.
      unchangedPolls++;
    }
    if (settledNodes !== null) {
      // THE ONE THING THAT BUYS A SILENCE WINDOW: a node that was not settled before and is now. A dispatch, a
      // republished row or a node moving between two unsettled states changes this snapshot and renews nothing - which
      // is what keeps a plan that publishes every 900 ms forever from keeping the turn forever.
      let settledThisRead = false;
      for (const nodeId of settledNodeIds(result))
        if (!settledNodes.has(nodeId)) {
          settledNodes.add(nodeId);
          settledWhileHeld += 1;
          settledThisRead = true;
        }
      if (settledThisRead) lastSettlementAtMs = now();
    }
    const effectiveWindowMs =
      activeWindowMs !== null && unsettledProgramme(result)?.settlesWith === PROGRAM_STATUS_WAIT_SETTLEMENT.nodeReceipt
        ? activeWindowMs
        : windowMs;
    deadline = Math.min(lastSettlementAtMs + effectiveWindowMs, holdDeadline);
    previous = result;
    return result;
  };
  for (;;) {
    const remaining = effectiveSignal?.aborted ? 0 : deadline - now();
    if (remaining <= 0) {
      const result = await readOnce();
      // The read that ended the window may be the one that carried a settlement, and then it has just been replaced.
      // Returning here would abandon a plan that is visibly working, which is the whole defect this bound closes.
      if (deadline - now() > 0 && effectiveSignal?.aborted !== true) continue;
      return settle(result);
    }
    // The read names no active program: hand back what is known NOW rather than what will still be known at the
    // deadline, because nothing here can renew it. `snapshotChanged` and `unreadable` say the same thing the deadline
    // would have said. The read is fresh, so the caller never receives a stale payload for this decision.
    if (unchangedPolls >= UNCHANGED_POLLS_BEFORE_EARLY_RETURN) return settle(await readOnce());
    await sleepOrDetach(Math.min(remaining, PROGRAM_STATUS_POLL_INTERVAL_MS));
    const result = await readOnce();
    const answer = settle(result);
    if (answer.waited.terminality === "terminal") return answer;
    if (now() >= deadline || effectiveSignal?.aborted === true) return answer;
  }
}

/**
 * The part of a `program_status` payload that is about THIS program.
 *
 * `eventHighWater` is deliberately left out: it is the journal-wide cursor (`BodyProgramJournalState.EventHighWater`),
 * so another program's node would make two reads differ while this one stood still. What a caller waiting on one plan
 * needs is that plan's own state and nodes, compared textually - the Mod's serialization has a fixed field order, so
 * the Mod's value and this string are the same fact.
 */
function programSnapshot(payload: unknown): string {
  if (typeof payload !== "object" || payload === null) return "";
  const record = payload as Record<string, unknown>;
  const snapshot = record.snapshot;
  if (typeof snapshot !== "object" || snapshot === null) return `${String(record.code)}|`;
  const program = snapshot as Record<string, unknown>;
  return `${String(record.code)}|${String(program.state)}|${JSON.stringify(program.nodes ?? null)}`;
}

/**
 * The part of a `program_status` payload the progress counts read: its own state and its nodes' states, and nothing else.
 *
 * Only a `found` payload describes a plan. `not_found` and `invalid_input` have no nodes to count, and answering them
 * with zeroes would read as "a plan with nothing left" - the one thing this must never say about a plan it did not read.
 */
function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function validStopEpoch(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

function strictPlanHeaderIsValid(plan: Record<string, unknown>): boolean {
  return (
    Array.isArray(plan.nodes) &&
    nonEmptyString(plan.programId) &&
    validStopEpoch(plan.stopEpoch) &&
    nonEmptyString(plan.state)
  );
}

function readPlanNode(
  node: unknown,
  strict: boolean,
): Readonly<{ nodeId: string; state: string; actionId?: string; tile?: string }> | null {
  if (typeof node !== "object" || node === null) return null;
  const entry = node as Record<string, unknown>;
  if (strict && (!nonEmptyString(entry.nodeId) || !nonEmptyString(entry.state))) return null;
  // `actionId` is REQUIRED by the wire's own node validator (`isBodyProgramNodeStatus`), and it is read here for the
  // one reason a node needs a name in a batch: `- 1/2 enter_exit pending` says which step is standing still where
  // `- 1/2 pending` only says something is.
  return {
    nodeId: typeof entry.nodeId === "string" ? entry.nodeId : "",
    state: typeof entry.state === "string" ? entry.state : "",
    ...(typeof entry.actionId === "string" && entry.actionId !== "" ? { actionId: entry.actionId } : {}),
    // `x`/`y` are the tile the node ADDRESSED (`BodyProgramNodeStatus`), null for a node whose arguments name none -
    // which is a fact, not a missing value. Read here because this is the ONE reader of a status frame.
    ...(typeof entry.x === "number" && typeof entry.y === "number" ? { tile: `${entry.x}:${entry.y}` } : {}),
  };
}

function readPlanProgressSource(
  payload: unknown,
  strict = false,
): {
  programId: string;
  stopEpoch: string;
  state: string;
  nodes: readonly Readonly<{ nodeId: string; state: string; actionId?: string; tile?: string }>[];
} | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  if (record.code !== "found") return null;
  const snapshot = record.snapshot;
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const plan = snapshot as Record<string, unknown>;
  if (strict && !strictPlanHeaderIsValid(plan)) return null;
  const nodes: { nodeId: string; state: string; actionId?: string; tile?: string }[] = [];
  if (Array.isArray(plan.nodes))
    for (const node of plan.nodes) {
      const read = readPlanNode(node, strict);
      if (read === null) {
        if (strict) return null;
        continue;
      }
      nodes.push(read);
    }
  return {
    programId: typeof plan.programId === "string" ? plan.programId : "",
    stopEpoch: validStopEpoch(plan.stopEpoch) ? String(plan.stopEpoch) : "",
    state: typeof plan.state === "string" ? plan.state : "",
    nodes,
  };
}

/** Drop clocks nobody will read again, oldest first, so a long session cannot grow this without bound. */
function pruneObservations(programs: Map<string, ObservedProgram>, nowMs: number): void {
  for (const [programId, entry] of programs)
    if (nowMs - entry.lastSeen > OBSERVATION_RETENTION_MS) programs.delete(programId);
  while (programs.size > MAX_OBSERVED_PROGRAMS) {
    let oldestId: string | undefined;
    let oldestSeen = Number.POSITIVE_INFINITY;
    for (const [programId, entry] of programs)
      if (entry.lastSeen < oldestSeen) {
        oldestSeen = entry.lastSeen;
        oldestId = programId;
      }
    if (oldestId === undefined) return;
    programs.delete(oldestId);
  }
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}
