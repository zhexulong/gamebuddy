import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createProgramProgressObserver,
  isTerminalProgramStatus,
  MAX_PROGRAM_STATUS_WAIT_MS,
  planBatchAnswer,
  planNodeReasonDetail,
  PROGRAM_STATUS_WAIT_HAND_BACKS,
  programStatusTerminality,
  waitForTerminalProgramStatus,
  withProgramStatusWaitSignal,
} from "./program-status-wait.js";
import {
  BODY_PROGRAM_NODE_STATE_VERDICTS,
  BODY_PROGRAM_NODE_STATES,
  BODY_PROGRAM_REFUSAL_DETAIL_NODE_STATES,
} from "./extensions/stardew/bridge/protocol.js";

/**
 * The predicate that decides whether a wait is over, pinned against every state the Mod can publish
 * (`BodyProgramState`, `BodyProgramModels.cs:144`).
 *
 * Getting this wrong in the "still running" direction is what made a model poll 48 times: a finished plan must be
 * reported finished on the first read, or the wait is a slower version of the same spin.
 */
test("only an active plan is still news; every settled state ends the wait", () => {
  const found = (state: string) => ({ code: "found", snapshot: { programId: "p1", state } });

  for (const settled of ["succeeded", "failed", "cancelled", "recovery_required", "quarantined"]) {
    assert.equal(isTerminalProgramStatus(found(settled)), true, `${settled} must end the wait`);
  }
  assert.equal(isTerminalProgramStatus(found("active")), false, "active must keep waiting");
});

test("a plan that does not exist ends the wait; a malformed request does not spin", () => {
  assert.equal(isTerminalProgramStatus({ code: "not_found", snapshot: null }), true);
  // `invalid_input` is a caller error, not a plan state: asking again produces the same answer, so treating it as
  // finished would be a lie and treating it as running would spin until the deadline.
  assert.equal(isTerminalProgramStatus({ code: "invalid_input", snapshot: null }), false);
  assert.equal(isTerminalProgramStatus({ code: "found", snapshot: null }), false);
  assert.equal(isTerminalProgramStatus(undefined), false);
  assert.equal(isTerminalProgramStatus("found"), false);
});

/** A fake clock so the wait's timing is asserted, not slept through. */
function fakeTime() {
  let current = 0;
  return {
    now: () => current,
    advance: (milliseconds: number) => {
      current += milliseconds;
    },
  };
}

/** One `program_status` payload with the fields the wait compares. */
function active(nodeStates: readonly string[], eventHighWater = 0) {
  return {
    code: "found",
    snapshot: {
      programId: "p1",
      state: "active",
      stopEpoch: 0,
      eventHighWater,
      nodes: nodeStates.map((state, index) => ({ nodeId: `n${index + 1}`, state })),
    },
  };
}

/**
 * THE RULE: while the journal shows a plan with a node it has not settled, the hold keeps the turn.
 *
 * <p>
 * MEASURED (`multiplayer-loop-dd3a784b`): a submitted plan queued 17 nodes and the wait came back two seconds later with
 * the journal still showing every one of them ahead of it - `n01` had not even been dispatched. The arm that did it read
 * "nothing dispatched" as "nothing to wait for", so an ADMITTED plan was handed back before its first step ran, and the
 * turns the model was given went on `emote` and on re-reading the same `in_flight_not_done` between waves.
 * </p>
 *
 * <p>
 * The three facts that MAY end a hold are the settlement, the wait's own bound and player input
 * (`PROGRAM_STATUS_WAIT_HAND_BACK`); a plan still owing a publication is none of them. This asserts the outcome rather
 * than the arm that produced it: on the tree before this rule the call returns `active` at about 2,000 ms with the first
 * node still queued.
 * </p>
 */
test("a plan whose first node has not settled keeps the turn until it does", async () => {
  const clock = fakeTime();
  // The journal the Mod publishes for a plan it has accepted and not yet started: the publication still to come is the
  // FIRST DISPATCH, which is the state `multiplayer-loop-dd3a784b` was in when its hold handed the turn back.
  const queued = () => active(["awaiting_host_admission", "pending", "pending"]);
  const settlesAtMs = 12_000;
  const outcome = await waitForTerminalProgramStatus(
    async () =>
      clock.now() < settlesAtMs
        ? queued()
        : {
            code: "found",
            snapshot: {
              programId: "p1",
              state: "succeeded",
              nodes: [
                { nodeId: "n1", state: "succeeded" },
                { nodeId: "n2", state: "succeeded" },
                { nodeId: "n3", state: "succeeded" },
              ],
            },
          },
    queued(),
    30_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.equal(
    outcome.waited.terminality,
    "terminal",
    `the hold handed back at ${String(clock.now())} ms with the first node unstarted`,
  );
  assert.ok(
    clock.now() >= settlesAtMs,
    `held ${String(clock.now())} ms against a first step that settled at ${String(settlesAtMs)} ms`,
  );
  assert.equal(
    outcome.waited.handedBackBy,
    "program_settled",
    "the settlement is what ended it, and the answer names it",
  );
  assert.equal(outcome.waited.unsettled, null, "and there is nothing left for a caller to wait on");
});

/**
 * WHICH FACT ENDED THE HOLD: all three, with the population read out of the declaration.
 *
 * "The hold ended" was one word for three different facts, and they are three different next moves - read the outcome,
 * wait again, answer the player. MEASURED (`multiplayer-loop-dd3a784b`) a run could tell none of them apart and re-asked
 * after each. Every member of `PROGRAM_STATUS_WAIT_HAND_BACKS` is driven here, so a fourth member fails until it is.
 */
test("a hold names which of the three facts ended it", async () => {
  const settledPlan = () => ({
    code: "found",
    snapshot: { programId: "p1", state: "succeeded", nodes: [{ nodeId: "n1", state: "succeeded" }] },
  });
  const settledClock = fakeTime();
  const settled = await waitForTerminalProgramStatus(
    async () => (settledClock.now() < 500 ? active(["running"]) : settledPlan()),
    active(["running"]),
    30_000,
    settledClock.now,
    async (milliseconds) => settledClock.advance(milliseconds),
  );
  assert.equal(
    settled.waited.handedBackBy,
    "program_settled",
    "a settlement inside the bound is the program's fact, not the clock's",
  );

  // THE BOUND RAN OUT with the node still running: the wait's own fact, and the answer keeps it apart from the plan's.
  const boundClock = fakeTime();
  const expired = await waitForTerminalProgramStatus(
    async () => active(["running"]),
    active(["running"]),
    1_000,
    boundClock.now,
    async (milliseconds) => boundClock.advance(milliseconds),
  );
  assert.equal(expired.waited.terminality, "active", "the plan did not stop, so the bound is what ended this hold");
  assert.equal(expired.waited.handedBackBy, "wait_bound");

  // PLAYER INPUT: the signal a turn detaches an active hold with.
  const playerClock = fakeTime();
  const controller = new AbortController();
  const preempted = await withProgramStatusWaitSignal(controller.signal, () =>
    waitForTerminalProgramStatus(
      async () => active(["running"]),
      active(["running"]),
      { silenceMs: 6_000, holdMs: 90_000 },
      playerClock.now,
      async (milliseconds) => {
        playerClock.advance(milliseconds);
        controller.abort("player_interruption");
      },
    ),
  );
  assert.equal(preempted.waited.handedBackBy, "player_input");
  assert.equal(preempted.waited.detached, true, "and it agrees with the field that already carried this fact");

  const examined = [settled.waited.handedBackBy, expired.waited.handedBackBy, preempted.waited.handedBackBy].map(
    (handBack) => String(handBack),
  );
  assert.deepEqual(
    [...new Set(examined)].sort(),
    [...PROGRAM_STATUS_WAIT_HAND_BACKS].sort(),
    `the declaration names ${String(PROGRAM_STATUS_WAIT_HAND_BACKS.length)} ways a hold can end and this drove ` +
      `${String(new Set(examined).size)}: ${examined.join(", ")}`,
  );
});

/**
 * THE defect: an action that is still running is not a plan with nothing to report.
 *
 * Measured over 83 runs and 2,674 dispatches, dispatch -> receipt is p90 3,612 ms for `move_to_tile` and 4,133 ms for
 * `harvest_crop`, and 22% of all executions outlive the 2,000 ms the early return waits. A node's state in the snapshot
 * the wait compares moves exactly once per transition and the only transition out of `running` is its terminal receipt,
 * so for the whole of that interval the snapshot is not quiet - it is provably frozen. Counting those polls as "nothing
 * changed" hands the caller a still-running plan and tells it asking again will say the same thing.
 */
test("an action still running in the game is not a plan with nothing to report", async () => {
  const clock = fakeTime();
  const settlesAtMs = 8_000;
  const outcome = await waitForTerminalProgramStatus(
    async () =>
      clock.now() < settlesAtMs
        ? active(["running"])
        : {
            code: "found",
            snapshot: { programId: "p1", state: "succeeded", nodes: [{ nodeId: "n1", state: "succeeded" }] },
          },
    active(["running"]),
    30_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  // The whole point: it waited for the action and reported what the action became.
  assert.equal(outcome.waited.terminality, "terminal", `returned after ${clock.now()} ms without reaching the settle`);
  assert.ok(
    clock.now() >= settlesAtMs,
    `returned at ${clock.now()} ms, before the action settled at ${settlesAtMs} ms`,
  );
});

test("a running action that never settles spends the caller's bound instead of calling it silence", async () => {
  // The other half of the same rule. A running node's next publication is guaranteed to be its settle, so the wait has
  // nothing to report only when the bound runs out - and then `snapshotChanged: false` is the truth, not a guess.
  const clock = fakeTime();
  const outcome = await waitForTerminalProgramStatus(
    async () => active(["running"]),
    active(["running"]),
    30_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.equal(outcome.waited.terminality, "active");
  assert.equal(outcome.waited.snapshotChanged, false);
  assert.ok(clock.now() >= 30_000, `returned after ${clock.now()} ms of a 30,000 ms bound, with an action in flight`);
});

test("the hold ends early only for a read that names no active plan, because nothing can renew it", async () => {
  // The one case the early return is still right about: the Mod answered a request it could not read, so every later poll
  // says the same thing and the caller's whole bound would be spent on it. `unreadable` is the word that names it, and
  // the hold still ends on a fact of its own - the bound - rather than on a claim about the plan.
  const clock = fakeTime();
  const unreadable = () => ({ code: "invalid_input", snapshot: null });
  const outcome = await waitForTerminalProgramStatus(
    async () => unreadable(),
    unreadable(),
    30_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.equal(outcome.waited.terminality, "unknown", "a read that proves nothing is not a running plan");
  assert.equal(outcome.waited.unreadable, "invalid_input");
  assert.ok(clock.now() < 5_000, `returned after ${String(clock.now())} ms of a 30,000 ms bound`);
  assert.equal(
    outcome.waited.handedBackBy,
    "wait_bound",
    "the wait's own bound ended it: there was nothing else left to wait for",
  );
});

test("a plan that IS moving is still waited for to the deadline", async () => {
  // The bound must survive for a plan that publishes progress: the early return is for silence, not for slowness.
  const clock = fakeTime();
  let index = 0;
  const outcome = await waitForTerminalProgramStatus(
    async () => {
      index++;
      // A different node state on every read, so every poll counts as movement.
      return active([`running-${index}`]);
    },
    active(["running-0"]),
    1_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.equal(outcome.waited.terminality, "active");
  assert.equal(outcome.waited.snapshotChanged, true);
  assert.ok(clock.now() >= 1_000, `spent the whole bound: ${clock.now()} ms`);
});

test("a plan that settles while waiting returns the settled read and says it waited", async () => {
  const clock = fakeTime();
  const reads = [active(["running"]), active(["running"]), { code: "found", snapshot: { state: "succeeded" } }];
  let index = 0;
  const outcome = await waitForTerminalProgramStatus(
    async () => reads[Math.min(index++, reads.length - 1)]!,
    reads[0]!,
    5_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.deepEqual(outcome.result, { code: "found", snapshot: { state: "succeeded" } });
  assert.equal(outcome.waited.terminality, "terminal");
  // The second read had moved a node, so the plan changed even before it settled.
  assert.equal(outcome.waited.snapshotChanged, true);
  assert.equal(index, 3);
});

test("expiry returns the honest still-running read, never a finished one", async () => {
  const clock = fakeTime();
  let reads = 0;
  const outcome = await waitForTerminalProgramStatus(
    async () => {
      reads += 1;
      return active(["running"]);
    },
    active(["running"]),
    1_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.deepEqual(outcome.result, active(["running"]));
  assert.equal(outcome.waited.terminality, "active");
  // It polled more than once but did not spin: ~4 intervals inside a 1s budget.
  assert.ok(reads >= 2 && reads <= 6, `unexpected read count ${String(reads)}`);
});

/**
 * THE FACT AN EXPIRED WAIT OWES, after `snapshotChanged` and for the same measured reason.
 *
 * MEASURED `round94` (2026-11-23): nine of 49 holds spent the whole 6,000 ms budget and came back `in_flight_not_done` -
 * 54.9 s of one run's waiting that ended with a word. The wait already holds the payload that names the plan and the
 * node, so the arm that runs out answers with it: which plan is still moving, which node it is on, and which
 * publication ends it. `program-status-wait.expired-holds.test.ts` drives that run's own nine through this.
 */
test("an expired wait names the plan, the node it is on, and the publication that ends it", async () => {
  const clock = fakeTime();
  const outcome = await waitForTerminalProgramStatus(
    async () => plan([["n01", "running"]]),
    plan([["n01", "running"]]),
    1_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.equal(outcome.waited.terminality, "active");
  assert.deepEqual(outcome.waited.unsettled, {
    programId: "p1",
    node: { nodeId: "n01", actionId: null, state: "running" },
    settlesWith: "node_receipt",
  });
});

test("a node the Mod has not started owes its dispatch before it owes a receipt", async () => {
  const clock = fakeTime();
  const queued = {
    code: "found",
    snapshot: {
      programId: "p1",
      state: "active",
      stopEpoch: 0,
      nodes: [
        { nodeId: "n01", actionId: "harvest_crop", state: "succeeded" },
        { nodeId: "n02", actionId: "plant_seed", state: "pending" },
      ],
    },
  };
  const outcome = await waitForTerminalProgramStatus(
    async () => queued,
    queued,
    1_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  // Nothing is dispatched, so nothing owes a receipt: "wait for the receipt" would be a promise nobody made.
  assert.deepEqual(outcome.waited.unsettled, {
    programId: "p1",
    node: { nodeId: "n02", actionId: "plant_seed", state: "pending" },
    settlesWith: "node_dispatch",
  });
});

test("a plan whose every node has stopped names its own terminal state as what is still owed", async () => {
  const clock = fakeTime();
  const finishedNodes = {
    code: "found",
    snapshot: {
      programId: "p1",
      state: "active",
      stopEpoch: 0,
      nodes: [{ nodeId: "n01", actionId: "harvest_crop", state: "succeeded" }],
    },
  };
  const outcome = await waitForTerminalProgramStatus(
    async () => finishedNodes,
    finishedNodes,
    1_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  // No node is left to name, and that is not the same fact as "nothing is owed": the plan's own settlement is one watch
  // interval away, which is what `idleWaitReading` says about the same state.
  assert.deepEqual(outcome.waited.unsettled, { programId: "p1", node: null, settlesWith: "program_terminal" });
});

test("a read that names no active plan names no node, and never reads as one still running", async () => {
  const clock = fakeTime();
  const waitOver = async (payload: unknown) =>
    (
      await waitForTerminalProgramStatus(
        async () => payload,
        payload,
        1_000,
        clock.now,
        async (milliseconds) => clock.advance(milliseconds),
      )
    ).waited;
  for (const payload of [
    { code: "found", snapshot: { programId: "p1", state: "succeeded", nodes: [] } },
    { code: "not_found", snapshot: null },
  ]) {
    const waited = await waitOver(payload);
    assert.equal(waited.terminality, "terminal", JSON.stringify(payload));
    assert.equal(waited.unsettled, null, JSON.stringify(payload));
  }
  // An answer nobody can classify knows no node either, and `unreadable` is what keeps it from reading as finished.
  const unreadable = await waitOver({ code: "invalid_input", snapshot: null });
  assert.equal(unreadable.terminality, "unknown");
  assert.equal(unreadable.unreadable, "invalid_input");
  assert.equal(unreadable.unsettled, null);
});

/**
 * THE GATE, over the declaration rather than a list written here.
 *
 * Population: every node state `BODY_PROGRAM_NODE_STATES` calls `moving` - the states a plan can still be in while a wait
 * holds its turn. Property: each one answers ONE of the two node publications, and both arms are reachable from that
 * population, so no state can quietly fall through to "nothing will settle this".
 *
 * The four-state anchor is pinned by hand once, because a gate whose buckets silently moved would agree with itself: a
 * queued node's next publication is the Mod starting it, and only a dispatched node owes a receipt
 * (`NODE_STATES_IN_FLIGHT`).
 */
test("every moving node state names the publication that ends it, and nothing falls through", async () => {
  const moving = BODY_PROGRAM_NODE_STATES.filter((state) => BODY_PROGRAM_NODE_STATE_VERDICTS[state] === "moving");
  assert.ok(moving.length > 0, "blocked: the declaration names no moving state, so this gate examined nothing");
  assert.deepEqual(moving, ["pending", "awaiting_host_admission", "host_admitted", "running"]);
  const answered: string[] = [];
  for (const state of moving) {
    const clock = fakeTime();
    const payload = {
      code: "found",
      snapshot: {
        programId: "p1",
        state: "active",
        stopEpoch: 0,
        nodes: [{ nodeId: "n01", actionId: "move_to_tile", state }],
      },
    };
    const outcome = await waitForTerminalProgramStatus(
      async () => payload,
      payload,
      0,
      clock.now,
      async (milliseconds) => clock.advance(milliseconds),
    );
    const unsettled = outcome.waited.unsettled;
    assert.equal(unsettled?.node?.state, state, `the state '${state}' must arrive verbatim`);
    const settlesWith = unsettled?.settlesWith ?? "none";
    assert.ok(
      settlesWith === "node_receipt" || settlesWith === "node_dispatch",
      `the state '${state}' is still moving, so a node publication ends it, not '${settlesWith}'`,
    );
    answered.push(settlesWith);
  }
  assert.deepEqual(
    answered,
    ["node_dispatch", "node_dispatch", "node_receipt", "node_receipt"],
    `examined ${String(answered.length)} moving states`,
  );
});

/**
 * The measurement this field exists for (`round4`): four consecutive 30 s waits on one plan, every one of them
 * returning the same `running` node. A caller told only "still running" waited again and paid the bound again.
 */
test("an expired wait whose plan never moved says so, instead of the bare still-running it used to say", async () => {
  const clock = fakeTime();
  const outcome = await waitForTerminalProgramStatus(
    async () => active(["succeeded", "running"]),
    active(["succeeded", "running"]),
    1_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.equal(outcome.waited.terminality, "active");
  assert.equal(outcome.waited.snapshotChanged, false);
});

test("a plan that advanced a node during an expired wait is reported as having advanced", async () => {
  const clock = fakeTime();
  const reads = [active(["running", "pending"]), active(["succeeded", "pending"]), active(["succeeded", "running"])];
  let index = 0;
  const outcome = await waitForTerminalProgramStatus(
    async () => reads[Math.min(index++, reads.length - 1)]!,
    reads[0]!,
    5_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.equal(outcome.waited.terminality, "active");
  assert.equal(outcome.waited.snapshotChanged, true);
});

/**
 * `eventHighWater` is the journal-wide cursor, so another plan's progress moves it while this one stands still.
 * Measured 2026-10-28: two programs ran in alternation, which is what made a single controller-wide slot useless for
 * the same de-duplication on the Mod side (`6e69b478`). Reporting this plan as "changed" because a DIFFERENT plan
 * moved would be the same mistake in the other direction.
 */
test("another program's journal entry does not count as this plan changing", async () => {
  const clock = fakeTime();
  let reads = 0;
  const outcome = await waitForTerminalProgramStatus(
    async () => {
      reads += 1;
      return active(["running"], 288 + reads);
    },
    active(["running"], 288),
    1_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.equal(outcome.waited.terminality, "active");
  assert.equal(outcome.waited.snapshotChanged, false);
});

test("the wait is capped, so a caller cannot hold a turn open indefinitely", async () => {
  const clock = fakeTime();
  let reads = 0;
  await waitForTerminalProgramStatus(
    async () => {
      reads += 1;
      return active(["running"]);
    },
    active(["running"]),
    MAX_PROGRAM_STATUS_WAIT_MS * 10,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  // Never past the cap: with a 250ms interval that is at most 120 sleeps.
  assert.equal(
    reads <= Math.ceil(MAX_PROGRAM_STATUS_WAIT_MS / 250) + 2,
    true,
    `wait escaped the cap: ${String(reads)} reads`,
  );
});

test("an already-finished plan costs exactly one read", async () => {
  const clock = fakeTime();
  let reads = 0;
  const outcome = await waitForTerminalProgramStatus(
    async () => {
      reads += 1;
      return { code: "found", snapshot: { state: "succeeded" } };
    },
    { code: "found", snapshot: { state: "succeeded" } },
    5_000,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  assert.equal(outcome.waited.terminality, "terminal");
  assert.equal(reads, 1);
});

/**
 * What one `program_status` payload PROVES, asked of the classifier directly: the two answers a read can give, and the
 * third it can refuse to give, named.
 *
 * The third state is why a boolean is gone: `invalid_input` is the Mod answering a question it could not read, and a
 * boolean cannot hold "the plan did not finish" apart from "this payload said nothing about the plan" - which is the
 * difference between waiting again and re-running work that already ran.
 */
test("a read that cannot say whether the plan finished is unknown, and names what it could not read", () => {
  const cases: readonly (readonly [unknown, string, string | null])[] = [
    [{ code: "found", snapshot: { state: "succeeded" } }, "terminal", null],
    [{ code: "found", snapshot: { state: "active" } }, "active", null],
    [{ code: "not_found", snapshot: null }, "terminal", null],
    [{ code: "invalid_input", snapshot: null }, "unknown", "invalid_input"],
    [{ code: "found", snapshot: null }, "unknown", "found_without_snapshot"],
    [{ code: "found" }, "unknown", "found_without_snapshot"],
    [{ code: "found", snapshot: {} }, "unknown", "found_without_state"],
    [undefined, "unknown", "unreadable_payload"],
    ["found", "unknown", "unreadable_payload"],
  ];
  const examined: string[] = [];
  for (const [payload, terminality, unreadable] of cases) {
    assert.deepEqual(programStatusTerminality(payload), { terminality, unreadable }, JSON.stringify(payload));
    // The boolean is that same reading, so a caller of either can never get two answers about one frame.
    assert.equal(isTerminalProgramStatus(payload), terminality === "terminal", JSON.stringify(payload));
    examined.push(terminality);
  }
  assert.deepEqual(
    [...new Set(examined)].sort(),
    ["active", "terminal", "unknown"],
    `examined ${examined.length} payloads`,
  );
});

const waitSourcePath = resolve(dirname(fileURLToPath(import.meta.url)), "../src", "program-status-wait.ts");

/**
 * Every `return` the wait's poll loop makes, with the line it is on, read out of the function itself.
 *
 * The population is the SOURCE, not a list written here: an arm added tomorrow is in it the moment it exists, and the
 * count assertion at the end of the gate refuses to pass until that arm has been driven.
 */
function waitReturnArms(source: string): readonly Readonly<{ line: number; text: string }>[] {
  const functionStart = source.indexOf("export async function waitForTerminalProgramStatus");
  assert.ok(functionStart >= 0, "the wait must still be in the source");
  const loopStart = source.indexOf("for (;;) {", functionStart);
  assert.ok(loopStart > functionStart, "the wait must still be a poll loop");
  let depth = 0;
  let loopEnd = -1;
  for (let index = loopStart; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        loopEnd = index;
        break;
      }
    }
  }
  assert.ok(loopEnd > loopStart, "the poll loop must have a body");
  const loop = source.slice(loopStart, loopEnd + 1);
  const arms: { line: number; text: string }[] = [];
  for (const match of loop.matchAll(/return\s+[^;]+;/gu)) {
    const offset = loopStart + (match.index ?? 0);
    arms.push({ line: source.slice(0, offset).split("\n").length, text: match[0].replace(/\s+/gu, " ").trim() });
  }
  return arms;
}

/**
 * THE GATE.
 *
 * Population: every `return` arm of the wait's poll loop, enumerated from the source and printed. Property: the
 * outcome's `terminality` and `unreadable` are what THAT arm's own read said - an arm may hand back a payload, it may
 * never state what the payload proves.
 *
 * The defect this closes hid in exactly two arms: the expiry read and the unchanged-poll read both returned the status
 * they had just read and simultaneously said it was not terminal. A plan that finished on that last poll was then
 * reported as unfinished, and the caller - whose whole rule is "not terminal, so run it again" - re-dispatched work
 * that had already run. No arm may do that again, including arms nobody has written yet: the arms are read from the
 * source, and the count assertion fails until each one is driven here.
 */
test("every return arm of the wait reports what its own read said", async () => {
  const arms = waitReturnArms(await readFile(waitSourcePath, "utf8"));
  const printed = arms.map((arm) => `line ${arm.line}: ${arm.text}`).join("; ");
  assert.ok(arms.length > 0, "the wait has no return arm to examine");
  for (const arm of arms)
    assert.doesNotMatch(
      arm.text,
      /\b(?:true|false)\b/u,
      `line ${arm.line} states the outcome itself instead of reading it: ${arm.text}`,
    );

  const settledPlan = () => ({
    code: "found",
    snapshot: { programId: "p1", state: "succeeded", nodes: [{ nodeId: "n1", state: "succeeded" }] },
  });
  // The Mod's own answer to a request it could not read: a plan state in no sense at all.
  const unreadablePlan = () => ({ code: "invalid_input", snapshot: null });

  const cases: readonly Readonly<{
    arm: number;
    label: string;
    waitMs: number;
    first: unknown;
    answer: (read: number) => unknown;
    reads: number;
    sleeps: number;
  }>[] = [
    {
      arm: 1,
      label: "the bound was already spent and that last read finished the plan",
      waitMs: 0,
      first: active(["running"]),
      answer: () => settledPlan(),
      reads: 1,
      sleeps: 0,
    },
    {
      arm: 1,
      label: "the bound was already spent and the plan is still running",
      waitMs: 0,
      first: active(["running"]),
      answer: () => active(["running"]),
      reads: 1,
      sleeps: 0,
    },
    {
      arm: 2,
      label: "eight quiet polls on a read that names no active plan, and the ninth read finished one",
      waitMs: 30_000,
      first: unreadablePlan(),
      answer: (read) => (read < 9 ? unreadablePlan() : settledPlan()),
      reads: 9,
      sleeps: 8,
    },
    {
      arm: 2,
      label: "eight quiet polls, and the ninth read is still an answer nobody can classify",
      waitMs: 30_000,
      first: unreadablePlan(),
      answer: () => unreadablePlan(),
      reads: 9,
      sleeps: 8,
    },
    {
      arm: 3,
      label: "the plan settled inside the window",
      waitMs: 5_000,
      first: active(["running"]),
      answer: (read) => (read < 3 ? active(["running"]) : settledPlan()),
      reads: 3,
      sleeps: 3,
    },
    {
      arm: 4,
      label: "the bound ran out with the plan still running",
      waitMs: 1_000,
      first: active(["running"]),
      answer: () => active(["running"]),
      reads: 4,
      sleeps: 4,
    },
    {
      arm: 4,
      label: "the bound ran out on an answer that says nothing about the plan",
      waitMs: 1_000,
      first: unreadablePlan(),
      answer: () => unreadablePlan(),
      reads: 4,
      sleeps: 4,
    },
  ];

  const covered = new Set<number>();
  for (const entry of cases) {
    const clock = fakeTime();
    let reads = 0;
    let sleeps = 0;
    const outcome = await waitForTerminalProgramStatus(
      async () => entry.answer((reads += 1)),
      entry.first,
      entry.waitMs,
      clock.now,
      async (milliseconds) => {
        sleeps += 1;
        clock.advance(milliseconds);
      },
    );
    // Which arm fired is observable from what the call did, not from what it says about itself.
    assert.equal(reads, entry.reads, `${entry.label}: read ${String(reads)} times`);
    assert.equal(sleeps, entry.sleeps, `${entry.label}: slept ${String(sleeps)} times`);
    const ownRead = programStatusTerminality(outcome.result);
    assert.equal(
      outcome.waited.terminality,
      ownRead.terminality,
      `${entry.label}: the flag must be what the last read said`,
    );
    assert.equal(
      outcome.waited.unreadable,
      ownRead.unreadable,
      `${entry.label}: and it must name what it could not read`,
    );
    covered.add(entry.arm);
  }
  assert.deepEqual(
    [...covered].sort((left, right) => left - right),
    arms.map((_, index) => index + 1),
    `the wait has ${String(arms.length)} return arms (${printed}) and this gate drove ${String(covered.size)}`,
  );
});

/**
 * THE CALLER, in its own words: re-dispatch whenever the wait did not prove settlement.
 *
 * This is the decision the outcome exists for, and it is why "I could not tell" could not keep wearing `false`: a plan
 * that finished on the last poll of a spent bound came back as "not terminal", and a farm action that had already run
 * was run a second time.
 */
test("a plan that finished on the last poll is not dispatched a second time", async () => {
  const clock = fakeTime();
  let dispatches = 0;
  const dispatch = () => {
    dispatches += 1;
    return active(["running"]);
  };
  const first = dispatch();
  const outcome = await waitForTerminalProgramStatus(
    async () => ({
      code: "found",
      snapshot: { programId: "p1", state: "succeeded", nodes: [{ nodeId: "n1", state: "succeeded" }] },
    }),
    first,
    0,
    clock.now,
    async (milliseconds) => clock.advance(milliseconds),
  );
  if (outcome.waited.terminality !== "terminal") dispatch();
  assert.equal(outcome.waited.terminality, "terminal", "the read it returned had already finished the plan");
  assert.equal(dispatches, 1, "the plan ran once, so the caller had nothing to re-dispatch");
});

/**
 * THE defect this file grew a second half for (`round18`).
 *
 * 65 `program_status` calls spent 281 s of a 24-minute run, the longest of them asking for the whole 30,000 ms bound, and
 * the plans were finishing (66 programs of 290 nodes at 93% success). The wait was not slow: the answer a caller got was
 * a node list with states, which says nothing about how much work is left or whether the node in front of it is moving.
 * With no basis to pick a bound, the maximum is the only safe choice - so the result has to carry the basis.
 */
test("a plan with work left says how much is left, and which node it is on", () => {
  const observer = createProgramProgressObserver();
  const progress = observer.observe(
    plan([
      ["n1", "succeeded"],
      ["n2", "running"],
      ["n3", "pending"],
      ["n4", "awaiting_host_admission"],
    ]),
    0,
  );
  assert.deepEqual(progress, {
    total: 4,
    settled: 1,
    remaining: 3,
    running: 1,
    queued: 2,
    current: { nodeId: "n2", state: "running", observedInStateMs: 0 },
    // Every node's own clock, in journal order: the same reading `current` publishes, for each node, so the per-node
    // answer `plan_work` gives and the `current` this tool gives cannot disagree about one plan's node.
    nodes: [
      { nodeId: "n1", state: "succeeded", observedInStateMs: 0 },
      { nodeId: "n2", state: "running", observedInStateMs: 0 },
      { nodeId: "n3", state: "pending", observedInStateMs: 0 },
      { nodeId: "n4", state: "awaiting_host_admission", observedInStateMs: 0 },
    ],
  });
});

test("the current node's clock is the plan's, not this call's", () => {
  // The measured cost: four consecutive 30 s waits on one plan all returned the same `running` node. Across those calls
  // the node had been running for two minutes, and no call could say so - each one only knew its own bound.
  const observer = createProgramProgressObserver();
  const payload = plan([
    ["n1", "succeeded"],
    ["n2", "running"],
    ["n3", "pending"],
  ]);
  observer.observe(payload, 1_000);
  const later = observer.observe(payload, 5_000);
  assert.equal(later?.current?.observedInStateMs, 4_000);
  assert.equal(later?.remaining, 2, "two nodes still to get through");
});

test("a node that changed state is timed from the change, not from when the node first appeared", () => {
  const observer = createProgramProgressObserver();
  observer.observe(
    plan([
      ["n1", "running"],
      ["n2", "pending"],
    ]),
    0,
  );
  const moved = observer.observe(
    plan([
      ["n1", "succeeded"],
      ["n2", "awaiting_host_admission"],
    ]),
    7_000,
  );
  // `n2` is the plan's work now, and it has been waiting on admission for no time at all: reporting `n1`'s seven
  // seconds as its predecessor's would tell a caller to stop waiting on a node that just started.
  assert.deepEqual(moved?.current, { nodeId: "n2", state: "awaiting_host_admission", observedInStateMs: 0 });
  assert.equal(moved?.settled, 1);
  assert.equal(moved?.running, 0);
  assert.equal(moved?.queued, 1);
});

test("a rejected node and the dependents it skipped are settled work, not work still to wait for", () => {
  // A plan with a rejected node stays `active`, so these would otherwise count as outstanding and keep a caller
  // waiting on work the Mod will never dispatch.
  const observer = createProgramProgressObserver();
  const progress = observer.observe(
    plan([
      ["n1", "succeeded"],
      ["n2", "rejected"],
      ["n3", "skipped_dependency"],
      ["n4", "abandoned"],
      ["n5", "cancelled"],
    ]),
    0,
  );
  assert.equal(progress?.settled, 5);
  assert.equal(progress?.remaining, 0);
  assert.equal(progress?.current, null, "nothing left names no current node");
});

test("a plan waiting on its next admission names the node it is waiting for", () => {
  const observer = createProgramProgressObserver();
  const progress = observer.observe(
    plan([
      ["n1", "succeeded"],
      ["n2", "awaiting_host_admission"],
    ]),
    2_000,
  );
  assert.deepEqual(progress?.current, { nodeId: "n2", state: "awaiting_host_admission", observedInStateMs: 0 });
  assert.equal(progress?.running, 0, "nothing is dispatched, so nothing owes a receipt");
});

test("a read that found no plan reports no progress instead of an empty one", () => {
  // Zeroes would read as "a plan with nothing left", which is the one thing this must never say about a plan it did not
  // read; the caller's next move on `not_found` is to stop asking, not to wait.
  const observer = createProgramProgressObserver();
  assert.equal(observer.observe({ code: "not_found", snapshot: null }), null);
  assert.equal(observer.observe({ code: "invalid_input", snapshot: null }), null);
  assert.equal(observer.observe({ code: "found", snapshot: null }), null);
});

test("a malformed found status frame is refused by every reader on the same path", async () => {
  const observer = createProgramProgressObserver();
  const malformed = [
    { code: "found", snapshot: { state: "active", stopEpoch: 0, nodes: [] } },
    { code: "found", snapshot: { programId: "p1", stopEpoch: 0, nodes: [] } },
    { code: "found", snapshot: { programId: "p1", state: "active", nodes: [] } },
    { code: "found", snapshot: { programId: "p1", state: "active", stopEpoch: 0 } },
    { code: "found", snapshot: { programId: "p1", state: "active", stopEpoch: 0, nodes: ["not-a-node"] } },
    { code: "found", snapshot: { programId: "p1", state: "active", stopEpoch: 0, nodes: [{ nodeId: "n1" }] } },
    { code: "found", snapshot: { programId: "p1", state: "active", stopEpoch: 0, nodes: [{ state: "running" }] } },
  ];
  for (const payload of malformed) {
    assert.equal(observer.observe(payload), null, JSON.stringify(payload));
    const clock = fakeTime();
    const waited = (
      await waitForTerminalProgramStatus(
        async () => payload,
        payload,
        1_000,
        clock.now,
        async (milliseconds) => clock.advance(milliseconds),
      )
    ).waited;
    assert.equal(waited.unsettled, null, `unsettled reader must refuse ${JSON.stringify(payload)}`);
  }
  assert.equal(observer.inFlight().programmes.length, 0);
});

test("a stopped plan keeps no clock, so a reused program id cannot inherit one", () => {
  const observer = createProgramProgressObserver();
  observer.observe(plan([["n1", "running"]]), 0);
  observer.observe(plan([["n1", "succeeded"]], "succeeded"), 4_000);
  // The same id, active again, is different work: its node starts its own clock rather than inheriting n1's seconds.
  const again = observer.observe(plan([["n1", "running"]]), 9_000);
  assert.equal(again?.current?.observedInStateMs, 0);
});

test("a STOP epoch starts its own clock, because it ends the work the old one was timing", () => {
  // STOP cancels the plan's nodes and the same ids are re-dispatched in a new epoch; a clock carried across it would
  // time work that no longer exists and tell a caller a node it has never waited on had been running for a minute.
  const observer = createProgramProgressObserver();
  observer.observe(plan([["n1", "running"]], "active", 0), 0);
  const afterStop = observer.observe(plan([["n1", "running"]], "active", 1), 30_000);
  assert.equal(afterStop?.current?.observedInStateMs, 0);
});

/** One `program_status` payload for the progress reads: a plan whose nodes are named by state. */
function plan(nodes: readonly (readonly [string, string])[], state = "active", stopEpoch = 0) {
  return {
    code: "found",
    snapshot: {
      programId: "p1",
      state,
      stopEpoch,
      nodes: nodes.map(([nodeId, nodeState]) => ({ nodeId, state: nodeState })),
    },
  };
}

/**
 * A PLAN'S PER-NODE ANSWER, read against the identity the frame carries.
 *
 * The join is the node id, and the Mod's journal accepts the candidate's own ids verbatim, so the journal order is
 * irrelevant: `plan_work` compiles `n01`, `n02`, ... and an `auto_walk_NN` for a door's walk, and those are the strings
 * the snapshot comes back with. Every case below hands the journal rows in an order that is NOT the script order, so a
 * reader that numbers them by array position answers the wrong node.
 */
const answerNode = (nodeId: string, actionId = "move_to_tile", x?: number, y?: number) => ({
  nodeId,
  actionId,
  arguments:
    x === undefined || y === undefined
      ? {}
      : {
          x: { type: "integer", canonicalValue: String(x) },
          y: { type: "integer", canonicalValue: String(y) },
        },
});

test("a plan answers every node it carries at its own index, never at the journal's array position", () => {
  const answer = planBatchAnswer([answerNode("n01", "move_to_tile", 5, 8), answerNode("n02")], {
    programId: "p1",
    state: "failed",
    nodes: [
      { nodeId: "n02", state: "succeeded", nodeAttempt: 1, admissionAttempt: 1 },
      { nodeId: "n01", state: "rejected", rejectionCode: "actor_held_by_modal" },
    ],
  });
  assert.deepEqual(answer.nodes, [
    {
      index: 0,
      actionId: "move_to_tile",
      state: "rejected",
      reasonCode: "actor_held_by_modal",
      tile: { x: 5, y: 8 },
    },
    { index: 1, actionId: "move_to_tile", state: "succeeded" },
  ]);
});

test("a batch is settled only when every node has stopped, and says how many have not", () => {
  const compiled = [answerNode("n01"), answerNode("n02"), answerNode("n03")];
  const running = planBatchAnswer(compiled, {
    nodes: [
      { nodeId: "n03", state: "pending" },
      { nodeId: "n02", state: "host_admitted" },
      { nodeId: "n01", state: "succeeded" },
    ],
  });
  assert.equal(running.settled, false, "one node is dispatched and one is queued");
  assert.equal(running.remaining, 2);
  const stopped = planBatchAnswer(compiled, {
    nodes: [
      { nodeId: "n01", state: "succeeded" },
      { nodeId: "n02", state: "cancelled" },
      // The wire's own word for a node whose fate is unknown (`BodyProgramNodeState` maps `SkippedDependency` and
      // `Abandoned` onto `recovery_required`), so a cancelled and an unknowable node both stop the batch.
      { nodeId: "n03", state: "recovery_required" },
    ],
  });
  assert.equal(stopped.settled, true, "a cancelled node and an unknowable one have both stopped");
  assert.equal(stopped.remaining, 0, "nothing is left to wait for");
});

test("a node the journal does not describe is unknown, and never counts as settled", () => {
  // A journal that does not list a node has not shown it to be WAITING, so `pending` would be the Host inventing
  // progress; counting it as settled would be worse - it would report a batch finished around work it never read. What it
  // also is not is a settlement: nothing ended, so the row carries no `reasonDetail`. `unknown_reason:unknown` used to
  // stand there, which named a defect about a step the Host had simply not read yet.
  const answer = planBatchAnswer([answerNode("n01"), answerNode("n02")], {
    nodes: [{ nodeId: "n01", state: "succeeded" }],
  });
  assert.deepEqual(answer.nodes[1], {
    index: 1,
    actionId: "move_to_tile",
    state: "unknown",
  });
  assert.equal(answer.settled, false);
  assert.equal(answer.remaining, 1);
  // No snapshot at all - `not_found`, or a submission the Mod refused - reads the same way, rather than as an empty plan.
  const unread = planBatchAnswer([answerNode("n01")], null);
  assert.equal(unread.remaining, 1);
  assert.equal(unread.settled, false);
});

test("a node's reason is the receipt's own word, and its reachability hint travels beside it", () => {
  const answer = planBatchAnswer([answerNode("n01", "move_to_tile", 49, 14)], {
    nodes: [
      {
        nodeId: "n01",
        state: "failed",
        failureCode: "no_native_path",
        hint: "closest=49,14;closest_distance=1",
        rejectionCode: null,
      },
    ],
  });
  // `failureCode` is why a dispatched node settled without succeeding; `rejectionCode` is why one never ran. They are
  // disjoint on the Mod's side, and reading either as the other would turn a refusal into a failure.
  assert.equal(answer.nodes[0]?.reasonCode, "no_native_path");
  assert.equal(answer.nodes[0]?.hint, "closest=49,14;closest_distance=1");
});

test("a skipped node names the producers it waited on that did not come good", () => {
  // The graph is the compiled one: a door depends on the walk written for it (`n001_approach`), nothing else has an
  // edge, and `n004` waits on the door. Read against the Mod's own states, that is a 1:1 skip for one failure and one
  // transitive skip two steps down - and an independent neighbour (`n003`) that ran.
  const answer = planBatchAnswer(
    [
      { nodeId: "n001_approach", actionId: "move_to_tile", arguments: {}, dependsOn: [] },
      { nodeId: "n002", actionId: "enter_exit", arguments: {}, dependsOn: ["n001_approach"] },
      { nodeId: "n003", actionId: "harvest_crop", arguments: {}, dependsOn: [] },
      { nodeId: "n004", actionId: "plant_seed", arguments: {}, dependsOn: ["n002"] },
      // No producer at all: the shape the Mod's abandon path writes for a node that never attempted.
      { nodeId: "n005", actionId: "water_crop", arguments: {} },
    ],
    {
      nodes: [
        { nodeId: "n001_approach", state: "failed", failureCode: "no_native_path" },
        { nodeId: "n002", state: "skipped_dependency" },
        { nodeId: "n003", state: "succeeded" },
        { nodeId: "n004", state: "skipped_dependency" },
        { nodeId: "n005", state: "skipped_dependency" },
      ],
    },
  );
  // "skipped" alone is a state with no subject. The walk is named, with the walk's own word for why it stopped.
  assert.deepEqual(answer.nodes[1]?.skippedBecause, [{ nodeId: "n001_approach", reasonCode: "no_native_path" }]);
  // A skip two steps down names the node it ACTUALLY waited on, which carries its own answer about the walk.
  assert.deepEqual(answer.nodes[3]?.skippedBecause, [{ nodeId: "n002", reasonCode: "skipped_dependency" }]);
  assert.equal("skippedBecause" in (answer.nodes[2] as object), false, "the neighbour that ran waits on nothing");
  assert.equal(
    "skippedBecause" in (answer.nodes[4] as object),
    false,
    "a skip this graph cannot explain stays unexplained instead of borrowing someone else's reason",
  );
  assert.deepEqual(
    answer.nodes.map((node) => node.state),
    ["failed", "skipped_dependency", "succeeded", "skipped_dependency", "skipped_dependency"],
  );
});

test("a tile rides only on a node whose own arguments name one", () => {
  const answer = planBatchAnswer(
    [
      answerNode("n01", "move_to_tile", 61, 18),
      { nodeId: "n02", actionId: "sleep", arguments: {} },
      // A destination selector carries no `canonicalValue`: it is a typed object, not a scalar, and a tile read out of one
      // would be a coordinate the caller never wrote.
      { nodeId: "n03", actionId: "enter_exit", arguments: { x: { type: "integer", canonicalValue: "3" } } },
    ],
    { nodes: [] },
  );
  assert.deepEqual(answer.nodes[0]?.tile, { x: 61, y: 18 });
  assert.equal("tile" in (answer.nodes[1] as object), false);
  assert.equal("tile" in (answer.nodes[2] as object), false, "an unpaired coordinate is not a tile");
});

test("a clock rides only on a node that has not stopped", () => {
  const clocks = [
    { nodeId: "n01", state: "succeeded", observedInStateMs: 4_000 },
    { nodeId: "n02", state: "running", observedInStateMs: 12_500 },
    { nodeId: "n03", state: "pending", observedInStateMs: 300 },
  ];
  const answer = planBatchAnswer(
    [answerNode("n01"), answerNode("n02"), answerNode("n03")],
    {
      nodes: [
        { nodeId: "n01", state: "succeeded" },
        { nodeId: "n02", state: "running" },
        { nodeId: "n03", state: "pending" },
      ],
    },
    clocks,
  );
  // A stopped node is not still being watched, so it carries no clock - and the two that are carry their own, which is
  // what makes "running for twelve seconds" sayable instead of a bare "still running".
  assert.equal("elapsedMs" in (answer.nodes[0] as object), false);
  assert.equal(answer.nodes[1]?.elapsedMs, 12_500);
  assert.equal(answer.nodes[2]?.elapsedMs, 300, "a queued node's wait is timed too");
});

/**
 * T2 - SINGLE READER.
 *
 * The Mod's refusal detail is a string the refusing layer wrote (`owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1`)
 * and the plan answer carries it BYTE-IDENTICAL. Not re-rendered, not summarised, not re-cased: a Host that reformatted it
 * would be a second author of a fact it did not observe, and the caller that reads it would be reading the Host's prose
 * about the game rather than the game's own answer.
 *
 * The `deepEqual` on the whole row is the assertion, not `row.reasonDetail === input`: it also pins that the detail arrives
 * beside the code it explains and not in place of it.
 */
test("the Mod's own refusal detail reaches the plan answer byte for byte", () => {
  const detail = "owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1";
  const answer = planBatchAnswer([{ nodeId: "n01", actionId: "shop_purchase", arguments: {} }], {
    nodes: [
      {
        nodeId: "n01",
        state: "failed",
        failureCode: "shop_counter_out_of_reach",
        refusalDetail: detail,
      },
    ],
  });
  assert.deepEqual(answer.nodes[0], {
    index: 0,
    actionId: "shop_purchase",
    state: "failed",
    reasonCode: "shop_counter_out_of_reach",
    reasonDetail: detail,
  });
  // A `shop_purchase` row's arguments name no tile, so the row invents none: the coordinate in a refusal is the one the
  // MOD bound, and reading one out of arguments that carry none is how "node 3 failed at 61,18" became sayable about a
  // node that acts on a shop counter.
  assert.equal("tile" in (answer.nodes[0] as object), false, "the arguments carry no tile, so the row invents none");
});

/**
 * A row for a node that has NOT stopped says nothing about why it stopped, because it has not.
 *
 * `round42` measured the cost: over one run, 100+ rows of a live plan answered
 * `{"state":"pending","reasonDetail":"unknown_reason:pending"}` against a census of 159 pending, 400 succeeded,
 * 47 failed and 22 rejected. The placeholder exists to name a DEFECT - a node that ended with nobody saying why -
 * and a row that has not ended wearing the same shape buries the 69 rows that do matter. So the three buckets are
 * decided by the state's own verdict (`BODY_PROGRAM_NODE_STATES`), and only the last one carries the field at all.
 */
test("a live plan's rows carry a reason only where a node actually stopped", () => {
  const detail = "owner=Pierre;owner_tile=4,17;actor_tile=4,19;radius=1";
  const answer = planBatchAnswer(
    ["n01", "n02", "n03", "n04", "n05", "n06"].map((nodeId) => answerNode(nodeId)),
    {
      programId: "p1",
      state: "active",
      nodes: [
        { nodeId: "n01", state: "pending" },
        { nodeId: "n02", state: "pending" },
        { nodeId: "n03", state: "running" },
        { nodeId: "n04", state: "failed", failureCode: "no_native_path" },
        {
          nodeId: "n05",
          state: "rejected",
          rejectionCode: "shop_counter_out_of_reach",
          refusalDetail: detail,
        },
        { nodeId: "n06", state: "failed" },
      ],
    },
  );
  assert.deepEqual(
    answer.nodes.map((node) => node.state),
    ["pending", "pending", "running", "failed", "rejected", "failed"],
  );
  assert.equal(answer.settled, false);
  assert.equal(answer.remaining, 3, "the three rows that have not stopped are the outstanding work");
  // The whole row, not just the key: a queued node answers with its state and nothing else, because nothing else
  // has happened to it.
  assert.deepEqual(answer.nodes[0], { index: 0, actionId: "move_to_tile", state: "pending" });
  assert.deepEqual(answer.nodes[2], { index: 2, actionId: "move_to_tile", state: "running" });
  for (const row of answer.nodes.slice(0, 3))
    assert.equal(
      Object.hasOwn(row as object, "reasonDetail"),
      false,
      `the '${row.state}' node has not ended, so it has no reason to give - not even a placeholder`,
    );
  // A row that NAMED its reason does not also say the reason is unknown: `no_native_path` is the why, and a placeholder
  // beside it denies the code the same row carries.
  assert.equal(answer.nodes[3]?.reasonCode, "no_native_path");
  assert.equal(
    Object.hasOwn(answer.nodes[3] as object, "reasonDetail"),
    false,
    "the row named its reason, so it owes no placeholder beside it",
  );
  // ...and the row that DID stop with nothing to say keeps the placeholder: that one is a settlement defect, and hiding
  // it would be the same defect one layer down.
  assert.equal(answer.nodes[5]?.reasonDetail, "unknown_reason:failed");
  assert.equal(
    "reasonCode" in (answer.nodes[5] as object),
    false,
    "nothing named it, which is what the placeholder says",
  );
  assert.equal(answer.nodes[4]?.reasonDetail, detail);
  assert.deepEqual(
    answer.nodes.filter((node) => node.reasonDetail !== undefined).map((node) => node.state),
    ["rejected", "failed"],
    "the reason field marks the row that carries the Mod's detail and the row that carries nothing, and no other",
  );
});

/**
 * T3 - THE GATE.
 *
 * Population: `BODY_PROGRAM_NODE_STATES`, the declaration the wire validator itself accepts (`isBodyProgramNodeState`),
 * not a list written here - and each state's answer is decided by its OWN verdict in that declaration, not by a table in
 * this file. There are three of those, and a state in none of them fails here:
 *  - `moving` (not ended): the row carries NO `reasonDetail` key at all - there is nothing to explain yet;
 *  - `stopped_succeeded`: the row carries none either, because the receipt's effect is the answer;
 *  - `stopped_without_success`: the row carries the Mod's detail verbatim, or `unknown_reason:<state>` when it sent none
 *    AND named none anywhere else on the row.
 *
 * Why a gate and not a test: the defect is a row whose reason is a lie in ONE OF THREE DIRECTIONS - a settlement with no
 * reason, a queued step dressed as one, or a reason denied by the placeholder printed beside it - and its members are
 * states nobody has written yet. `round42` measured the second direction: 100+ `unknown_reason:pending` rows in one run
 * against 47 failed and 22 rejected, so the placeholder that exists to name a defect buried every row that was one.
 * `2026-11-11` measured the third: every placeholder row of one session stood beside a `reasonCode` or a `skippedBecause`
 * that already named the reason. The count is printed and refused at zero, because a gate that examined nothing agrees
 * with itself.
 */
test("every node state the wire names answers what its own verdict says it owes", () => {
  const states = [...BODY_PROGRAM_NODE_STATES];
  assert.ok(states.length >= 11, `examined ${states.length} node states`);
  assert.equal(new Set(states).size, states.length, "the declaration names each state once");
  assert.deepEqual(
    [...new Set(states.map((state) => BODY_PROGRAM_NODE_STATE_VERDICTS[state]))].sort(),
    ["moving", "stopped_succeeded", "stopped_without_success"],
    "the declaration carries exactly the three verdicts a row knows how to answer",
  );
  // THE ANCHOR. The declaration gives the RULE, and a rule that silently reclassified `pending` as stopped would agree
  // with itself - so the CONTENT of each bucket is pinned here, by hand, once. These four are the states the journal moves
  // a node through before it settles (`BodyProgramNodeState`), and `round42` is why the list is asserted rather than
  // trusted: 159 pending nodes answering `unknown_reason:pending` is what a moved bucket looks like from the outside.
  assert.deepEqual(
    states.filter((state) => BODY_PROGRAM_NODE_STATE_VERDICTS[state] === "moving"),
    ["pending", "awaiting_host_admission", "host_admitted", "running"],
    "the states still in progress are exactly the four a node passes through before it settles",
  );
  assert.deepEqual(
    states.filter((state) => BODY_PROGRAM_NODE_STATE_VERDICTS[state] === "stopped_succeeded"),
    ["succeeded"],
    "one state proves its effect, and it is the only one",
  );
  const examined: string[] = [];
  const rowFor = (state: string, extra: Readonly<Record<string, unknown>> = {}) =>
    planBatchAnswer([{ nodeId: "n01", actionId: "shop_purchase", arguments: {} }], {
      nodes: [{ nodeId: "n01", state, ...extra }],
    }).nodes[0];
  for (const state of states) {
    const verdict = BODY_PROGRAM_NODE_STATE_VERDICTS[state];
    const row = rowFor(state);
    assert.ok(row !== undefined, `the state '${state}' must produce a row`);
    assert.equal(row.state, state, `the state '${state}' must arrive verbatim`);
    const owesReason = verdict === "stopped_without_success";
    assert.equal(
      Object.hasOwn(row as object, "reasonDetail"),
      owesReason,
      verdict === "moving"
        ? `the state '${state}' has not ended, so its row must carry no reason at all - not even a placeholder`
        : `the state '${state}' is '${verdict}', so it ${owesReason ? "owes a reason" : "proves its effect instead"}`,
    );
    if (owesReason)
      assert.equal(
        row.reasonDetail,
        `unknown_reason:${state}`,
        `the state '${state}' stopped short with no reason sent, so the row must say the reason is missing rather than omit it`,
      );
    // ...and with a real detail the placeholder is gone. One `??` chain, so the two arms cannot coexist.
    if (BODY_PROGRAM_REFUSAL_DETAIL_NODE_STATES.has(state)) {
      const explained = rowFor(state, { refusalDetail: "owner=Pierre;radius=1" });
      assert.equal(
        explained?.reasonDetail,
        "owner=Pierre;radius=1",
        `the state '${state}' must carry the Mod's detail`,
      );
    }
    // `recovery_required` is the one state whose journal reason is a diagnostic rather than a detail: the Mod writes
    // `execution_uncertain` there, and answering `unknown_reason:recovery_required` would deny something it had said.
    if (state === "recovery_required") {
      const diagnosed = rowFor(state, { recoveryDiagnostic: "execution_uncertain" });
      assert.equal(diagnosed?.reasonDetail, "execution_uncertain", "the journal's own diagnostic is the reason");
    }
    // A STATE THAT NAMED ITS REASON OWES NO PLACEHOLDER: `reasonCode` is on the same row, so `unknown_reason:<state>`
    // beside it says the reason is unknown in the one field that carries it.
    if (owesReason) {
      const coded = rowFor(state, { failureCode: "named_code" });
      assert.equal(coded?.reasonCode, "named_code");
      assert.equal(
        Object.hasOwn(coded as object, "reasonDetail"),
        false,
        `the state '${state}' names its reason in reasonCode, so a placeholder beside it would deny the code`,
      );
    }
    examined.push(state);
  }
  assert.deepEqual(examined, states, `examined ${examined.length} node states`);
  assert.equal(examined.length, BODY_PROGRAM_NODE_STATES.length);

  // THE OTHER CARRIER: a skip whose producer is named owes no placeholder either. `skippedBecause` IS the reason, and the
  // placeholder said the reason was unknown beside it (measured 2026-11-11: four such rows in one session, each naming a
  // producer). A skip this graph cannot explain keeps the placeholder, so the gate's two arms are the two cases.
  const skipRow = (dependsOn: readonly string[]) =>
    planBatchAnswer(
      [
        { nodeId: "n01", actionId: "pickup_item", arguments: {} },
        { nodeId: "n02", actionId: "claim_mail_attachment", arguments: {}, dependsOn },
      ],
      {
        nodes: [
          { nodeId: "n01", state: "failed", failureCode: "mail_target_changed" },
          { nodeId: "n02", state: "skipped_dependency" },
        ],
      },
    ).nodes[1];
  assert.deepEqual(skipRow(["n01"]), {
    index: 1,
    actionId: "claim_mail_attachment",
    state: "skipped_dependency",
    skippedBecause: [{ nodeId: "n01", reasonCode: "mail_target_changed" }],
  });
  assert.equal(
    skipRow([])?.reasonDetail,
    "unknown_reason:skipped_dependency",
    "a skip this graph cannot explain still says the reason is missing",
  );
});

/**
 * The single decision point, asked directly: a reason is owed by the states that stopped short, and by nothing else.
 */
test("a reason detail answers for every state that stopped short, and for no other", () => {
  assert.equal(planNodeReasonDetail("succeeded", false, null, null), null);
  assert.equal(
    planNodeReasonDetail("succeeded", false, "a detail a broken Mod sent", null),
    null,
    "a success has no reason",
  );
  assert.equal(planNodeReasonDetail("cancelled", false, "why", null), "why");
  assert.equal(planNodeReasonDetail("failed", false, null, null), "unknown_reason:failed");
  assert.equal(
    planNodeReasonDetail("failed", true, null, null),
    null,
    "a row that named its reason in another field owes no placeholder beside it",
  );
  assert.equal(planNodeReasonDetail("recovery_required", false, null, "execution_uncertain"), "execution_uncertain");
  // A node that has not ended has nothing to report, so it reports nothing - the `round42` shape, at the decision point.
  assert.equal(planNodeReasonDetail("pending", false, null, null), null);
  assert.equal(planNodeReasonDetail("running", false, "a detail through the wrong door", null), null);
  assert.equal(planNodeReasonDetail("unknown", false, null, null), null, "an unread row is not a settlement either");
});

test("an active plan wait detaches immediately on abort signal and performs one fresh final read", async () => {
  const clock = fakeTime();
  const controller = new AbortController();
  let reads = 0;
  let sleeps = 0;
  const outcome = await withProgramStatusWaitSignal(controller.signal, () =>
    waitForTerminalProgramStatus(
      async () => {
        reads += 1;
        return active(["running"]);
      },
      active(["running"]),
      { silenceMs: 6_000, holdMs: 90_000 },
      clock.now,
      async (milliseconds) => {
        sleeps += 1;
        clock.advance(milliseconds);
        controller.abort("player_interruption");
      },
    ),
  );
  assert.equal(sleeps, 1, "aborted during first sleep rather than waiting out the 6s/90s window");
  assert.equal(reads, 1, "one fresh final read upon detach");
  assert.equal(outcome.waited.terminality, "active");
  assert.equal(outcome.waited.detached, true, "detached signal marks waited.detached");

  // If the final fresh read at detach time proves the plan actually settled, terminality stays honest.
  const settledController = new AbortController();
  const settledOnDetach = await waitForTerminalProgramStatus(
    async () => ({
      code: "found",
      snapshot: { programId: "p1", state: "succeeded", nodes: [{ nodeId: "n1", state: "succeeded" }] },
    }),
    active(["running"]),
    30_000,
    clock.now,
    async (milliseconds) => {
      clock.advance(milliseconds);
      settledController.abort("player_interruption");
    },
    settledController.signal,
  );
  assert.equal(settledOnDetach.waited.terminality, "terminal");
  assert.equal(settledOnDetach.waited.detached, false);
});

test("an explicit signal wins over the scope's, so a nested wait names its own interruption", async () => {
  // `signal ?? waitSignalStorage.getStore()`: the scope is the DEFAULT, not the authority. A caller waiting on a plan other
  // than the one the enclosing turn detached must pass its own signal, and that signal - not the turn's - is the one whose
  // abort is reported. Nothing pinned this precedence before, so a refactor to `store ?? signal` would have silently made
  // every nested wait detachable by whichever turn happened to be running.
  const clock = fakeTime();
  const scope = new AbortController();
  const own = new AbortController();
  const outcome = await withProgramStatusWaitSignal(scope.signal, () =>
    waitForTerminalProgramStatus(
      async () => active(["running"]),
      active(["running"]),
      { silenceMs: 6_000, holdMs: 90_000 },
      clock.now,
      async (milliseconds) => {
        clock.advance(milliseconds);
        scope.abort("the turn, not this wait");
        own.abort("this wait's own interruption");
      },
      own.signal,
    ),
  );
  assert.equal(outcome.waited.detached, true, "the wait reports ITS signal, and its signal was aborted");

  // And the scope alone still detaches a wait that named none - the default a turn relies on.
  const scoped = new AbortController();
  const byScope = await withProgramStatusWaitSignal(scoped.signal, () =>
    waitForTerminalProgramStatus(
      async () => active(["running"]),
      active(["running"]),
      { silenceMs: 6_000, holdMs: 90_000 },
      clock.now,
      async (milliseconds) => {
        clock.advance(milliseconds);
        scoped.abort("player_interruption");
      },
    ),
  );
  assert.equal(byScope.waited.detached, true, "a wait with no signal of its own inherits the scope's");
});

test("planBatchAnswer carries receiptReasonCode on settled proof-bearing nodes", () => {
  const answer = planBatchAnswer(
    [
      {
        nodeId: "n01",
        actionId: "till_soil",
        arguments: {
          x: { type: "integer", canonicalValue: "4" },
          y: { type: "integer", canonicalValue: "7" },
        },
        dependsOn: [],
      },
    ],
    {
      nodes: [
        {
          nodeId: "n01",
          actionId: "till_soil",
          state: "succeeded",
          nodeAttempt: 1,
          admissionAttempt: 1,
          receiptReasonCode: "soil_tilled",
          evidence: "tile=4,7;stamina_before=100;stamina_after=98;stamina_delta=-2",
          postconditionVerification: "route_reentrant_terminal:state=Succeeded:request=req_1:revision=10",
        },
      ],
    },
  );
  assert.equal(answer.nodes[0]?.receiptReasonCode, "soil_tilled");
});
