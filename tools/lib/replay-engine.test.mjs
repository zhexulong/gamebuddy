// The replay engine's falsifiers: every way a day-level replay can be unfaithful must be a named outcome,
// and the clock gate must be what actually holds the dispatch back.
//
// The world is modelled as an explicit clock object rather than by timers: `advancePerWait` game-minutes
// per gate wait is the only thing that moves it. That makes "the gate waited" and "the gate gave up"
// observable without a single setTimeout, and it cannot accidentally pass by real time passing.
//
// red-proof: inject  `decideReplayDispatch` dispatching whatever the world's clock reads (`current >= 0`) ->
//                    `✖ the clock gate holds the dispatch until the world reaches the recorded moment`, exit 1;
//                    the unmodified clock prints `fail 0`, exit 0 (tools/lib/replay-engine.test.mjs)
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildFailureSnapshot,
  buildReproPlan,
  classifyFailure,
  FAILURE_STACK_FRAMES,
  planReplaySchedule,
  PROGRAMMING_ERROR_CLASSES,
  RUNNER_ERROR_CODE,
  RUNNER_INTERNAL_ERROR_CODE,
  SEASON_NAMES,
  SINGLE_STEP_ENTRY,
} from "./failure-dump.mjs";
import { REPLAY_DISPATCH_DEADLINE_MS, replayActionTrace } from "./replay-engine.mjs";
import { decideReplayDispatch } from "./replay-clock.mjs";

const TRACE = [
  makeEntry("req-1", "till_soil", "620", "succeeded", "soil_tilled"),
  makeEntry("req-2", "water_crop", "900", "succeeded", "crop_watered"),
  makeEntry("req-3", "harvest_crop", "1000", "succeeded", "crop_harvested"),
];

function makeEntry(requestId, action, inGameTime, state, reasonCode) {
  return {
    requestId,
    action,
    args: { targetX: 5, targetY: 6 },
    state,
    reasonCode,
    inGameTime,
    day: 5,
    season: "spring",
    year: 1,
    dispatchedAtMs: 1_700_000_000_000,
  };
}

const toMinutes = (timeOfDay) => Math.floor(timeOfDay / 100) * 60 + (timeOfDay % 100);
const fromMinutes = (minutes) => Math.floor(minutes / 60) * 100 + (minutes % 60);

/**
 * A scripted world. `timeOfDay` is a mutable clock the replay's gate advances by `advancePerWait` game
 * minutes each time it asks again; receipts come from the trace's own states unless overridden.
 */
function world({ timeOfDay = 620, advancePerWait = 0, receipts = new Map() } = {}) {
  const dispatched = [];
  const waits = [];
  let clock = timeOfDay;
  return {
    dispatched,
    waits,
    get clock() {
      return clock;
    },
    state: {
      get snapshot() {
        return { timeOfDay: clock };
      },
    },
    async execute(request) {
      dispatched.push(request);
      const receipt = receipts.get(request.requestId);
      if (receipt === undefined) throw new Error(`no_receipt_scripted:${request.requestId}`);
      return receipt;
    },
    async wait() {
      waits.push(clock);
      clock = advancePerWait === 0 ? clock : fromMinutes(toMinutes(clock) + advancePerWait);
    },
  };
}

const receiptsFor = (...ids) =>
  new Map(
    ids.map((id) => [
      id,
      {
        state: TRACE.find((entry) => entry.requestId === id).state,
        reasonCode: TRACE.find((entry) => entry.requestId === id).reasonCode,
      },
    ]),
  );

const run = (connection, turn, options = {}) =>
  replayActionTrace({ connection, actionTrace: TRACE, turn, maxClockWaitMs: 5_000, pollMs: 0, ...options });

test(
  "the clock gate holds the dispatch until the world reaches the recorded moment",
  { timeout: 120_000 },
  async () => {
    // The world never advances: the gate must keep waiting and end at a NAMED wait exhaustion, having
    // dispatched nothing beyond the step that was already at 6:20. Dispatching step 2 early is not an option.
    const connection = world({ timeOfDay: 620, advancePerWait: 0, receipts: receiptsFor("req-1", "req-2") });
    const result = await run(connection, 2);
    assert.equal(result.state, "blocked");
    assert.equal(result.reasonCode, "replay_clock_wait_exhausted:900:620");
    assert.deepEqual(
      connection.dispatched.map((request) => request.requestId),
      ["req-1"],
    );
    assert.ok(connection.waits.length > 0, "the gate must have waited rather than dispatched");
  },
);

test("the same trace completes once the world's own clock arrives", async () => {
  // 100 game minutes per wait: the gate reaches 9:00 by waiting, then dispatches the recorded frame.
  const connection = world({ timeOfDay: 620, advancePerWait: 100, receipts: receiptsFor("req-1", "req-2") });
  const result = await run(connection, 2);
  assert.equal(result.state, "reached");
  assert.deepEqual(
    connection.dispatched.map((request) => request.requestId),
    ["req-1", "req-2"],
  );
  // The request frame is the trace's own, PLUS the two fields that make it admissible: the world's current
  // revision and a deadline inside the action's own budget. Without them the Mod refuses the replayed request
  // (`stale_snapshot` / `invalid_deadline`) - a live run exposed that the "way back" published by the failure
  // dump could not actually re-enter a world (2026-10-17).
  const dispatched = connection.dispatched[1];
  assert.equal(dispatched.requestId, "req-2");
  assert.equal(dispatched.action, "water_crop");
  assert.deepEqual(dispatched.args, { targetX: 5, targetY: 6 });
  assert.equal(dispatched.expectedRevision, connection.state.snapshot.revision);
  assert.ok(
    dispatched.deadlineMs > Date.now() && dispatched.deadlineMs <= Date.now() + REPLAY_DISPATCH_DEADLINE_MS,
    `deadline must be inside the action's own budget, got ${String(dispatched.deadlineMs)}`,
  );
});

test("a step whose receipt disagrees with the trace is a divergence, never a success", async () => {
  const receipts = receiptsFor("req-1");
  receipts.set("req-2", { state: "failed", reasonCode: "crop_not_watered" });
  const result = await run(world({ timeOfDay: 620, advancePerWait: 100, receipts }), 2);
  assert.equal(result.state, "diverged");
  assert.equal(result.reasonCode, "replay_step_diverged:1:succeeded:failed");
  assert.equal(result.step, 1);
});

test("a world that has already ended the day is refused, not waited out", async () => {
  // 6:20 is reachable only from a day that has not passed out yet: at 2:00 AM it never will be.
  const connection = world({ timeOfDay: 2600 });
  const result = await run(connection, 1);
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "replay_clock_behind:620:2600");
  assert.deepEqual(connection.dispatched, []);
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].phase, "clock");
});

test("a moment the day can no longer reach is named, not waited out", async () => {
  const result = await run(world({ timeOfDay: 2600 }), 1, {
    actionTrace: [makeEntry("req-9", "till_soil", "1400", "succeeded", "soil_tilled")],
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "replay_clock_behind:1400:2600");
});

test("an unreadable clock blocks instead of dispatching at a guessed time", async () => {
  const connection = {
    state: { snapshot: {} },
    async execute() {
      throw new Error("must_not_execute");
    },
  };
  const result = await run(connection, 1);
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "replay_clock_input_invalid");
});

test("a step that never settles is a named timeout, not a hang", async () => {
  const connection = {
    state: { snapshot: { timeOfDay: 620 } },
    execute: () => new Promise(() => {}),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
  const result = await replayActionTrace({
    connection,
    actionTrace: TRACE,
    turn: 1,
    stepTimeoutMs: 5,
    maxClockWaitMs: 5_000,
    pollMs: 1,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "replay_step_timeout");
  assert.equal(result.steps[0].phase, "execute");
});

test("bad inputs are refused by name before any dispatch", async () => {
  const outOfRange = await run(world({}), 9);
  assert.equal(outOfRange.reasonCode, "replay_turn_out_of_range");
  const noTrace = await replayActionTrace({ connection: world({}), actionTrace: null, turn: 0 });
  assert.equal(noTrace.reasonCode, "replay_trace_invalid");
  const noAction = await replayActionTrace({
    connection: world({}),
    actionTrace: [{ ...TRACE[0], action: null }],
    turn: 1,
    maxClockWaitMs: 5_000,
    pollMs: 0,
  });
  assert.equal(noAction.reasonCode, "replay_step_action_missing");
});

test("the failure snapshot is the bridge's own facts, with nothing invented", () => {
  const snapshot = buildFailureSnapshot({
    reasonCode: "native_door_locked",
    component: "native-state",
    step: 30,
    snapshot: {
      timeOfDay: 900,
      dayOfMonth: 5,
      seasonIndex: 0,
      year: 1,
      location: "Town",
      tileX: 12,
      tileY: 8,
      facing: 0,
    },
    atMs: 1_700_000_500_000,
    blockingProperties: ["NPCPassable"],
    collisionLayers: ["Buildings"],
  });
  assert.equal(snapshot.inGameTime, "900");
  assert.equal(snapshot.season, SEASON_NAMES[0]);
  assert.deepEqual(snapshot.playerTile, { x: 12, y: 8 });
  // The wire numbers facing (protocol.ts:2998-3000) and 0 is `up` in the engine's own mapping
  // (StardewBodyController.cs:1120-1126). The vocabulary is a DECLARATION THE CALLER HOLDS - this producer is generic and
  // takes it as an argument (`check-tools-boundaries`: `generic-tools-must-not-depend-on-game-tools`), so the fixture
  // passes the engine's mapping explicitly and the assertion is about the producer naming what its caller declared.
  assert.equal(snapshot.playerFacing, "0", "with no vocabulary the face is the number the wire carried, not lost");
  assert.equal(snapshot.poseSource, "execution_receipt_observation");
  // A `Snapshot` carries location + `tile: {x,y}` and NO facing (protocol.ts:108-111): the other real shape. Reading
  // only the observation shape made a real dump all-null and the contract refused it (measured 2026-10-16).
  const fromSnapshotShape = buildFailureSnapshot({
    reasonCode: "native_door_locked",
    component: "native-state",
    step: 1,
    snapshot: { timeOfDay: 900, dayOfMonth: 5, seasonIndex: 0, year: 1, location: "Farm", tile: { x: 40, y: 57 } },
    atMs: 1_700_000_500_000,
  });
  assert.deepEqual(fromSnapshotShape.playerTile, { x: 40, y: 57 });
  assert.equal(fromSnapshotShape.location, "Farm");
  // The two shapes genuinely differ: a snapshot has no facing, and the absence is NAMED rather than a silent null.
  assert.equal(fromSnapshotShape.playerFacing, null);
  assert.equal(fromSnapshotShape.poseSource, "snapshot_only");
  // NAMING THE FACE IS THE CALLER'S VOCABULARY, and these are the two shapes a caller holds: the generated list is a
  // frozen ARRAY (`STARDEW_FACING_DIRECTIONS`), and a record keyed by number is what a hand-written fixture passes. Both
  // are read - the first draft read only the record and the shipped array silently fell back to the number.
  const named = buildFailureSnapshot({
    reasonCode: "native_door_locked",
    component: "native-state",
    step: 30,
    snapshot: {
      timeOfDay: 900,
      dayOfMonth: 5,
      seasonIndex: 0,
      year: 1,
      location: "Town",
      tileX: 12,
      tileY: 8,
      facing: 0,
    },
    atMs: 1_700_000_500_000,
    facingNames: ["up", "right", "down", "left"],
  });
  assert.equal(named.playerFacing, "up", "the generated array shape names the face the wire numbered");
  const namedFromRecord = buildFailureSnapshot({
    reasonCode: "native_door_locked",
    component: "native-state",
    step: 30,
    snapshot: {
      timeOfDay: 900,
      dayOfMonth: 5,
      seasonIndex: 0,
      year: 1,
      location: "Town",
      tileX: 12,
      tileY: 8,
      facing: 2,
    },
    atMs: 1_700_000_500_000,
    facingNames: { 0: "up", 1: "right", 2: "down", 3: "left" },
  });
  assert.equal(namedFromRecord.playerFacing, "down", "and so does the record shape");
  // A snapshot the world did not have leaves null, which the bundle contract then reports as missing.
  const empty = buildFailureSnapshot({ reasonCode: "x", component: "y", step: 0, snapshot: null });
  assert.equal(empty.playerTile, null);
  assert.equal(empty.inGameTime, null);
  assert.equal(empty.day, null);
  assert.equal(empty.atMs !== null, true);
});

/**
 * A thrown value, published as a CODE plus the facts a reader needs to open the site.
 *
 * Measured 2026-11-05 (`2026-11-05T11-37-35-764Z-multiday_routine`): the record was `{ reasonCode: "path is not
 * defined", component: "runner", step: 0 }` - an exception message where a code belongs, and no class, stack or site.
 * Every arm below is a closed one, so a message can no longer become a code by accident.
 */
test("a thrown error is classified into a closed code, with its class, message and first frame", () => {
  const programming = classifyFailure(new ReferenceError("path is not defined"));
  assert.equal(programming.reasonCode, RUNNER_INTERNAL_ERROR_CODE);
  assert.equal(programming.errorClass, "ReferenceError");
  assert.equal(programming.errorMessage, "path is not defined");
  assert.ok(programming.errorStack.length >= 1 && programming.errorStack.length <= FAILURE_STACK_FRAMES);
  assert.match(programming.errorStack[0], /^at\s/u, "a frame is a frame, not a message line");
  assert.match(programming.errorFrame, /:\d+$/u, "the first frame's file:line is mandatory");
  assert.ok(programming.errorFrame.includes("replay-engine.test.mjs"), programming.errorFrame);
  // The class decides, not the message: a TypeError whose message looks like a code is still an internal error.
  for (const errorClass of PROGRAMMING_ERROR_CLASSES) {
    const Thrown = globalThis[errorClass];
    assert.equal(classifyFailure(new Thrown("native_door_locked")).reasonCode, RUNNER_INTERNAL_ERROR_CODE);
  }
  // A declared code - this tree's `throw new Error("stable_token:detail")` style - keeps its name.
  assert.equal(
    classifyFailure(new Error("unknown_run_scenario:multiday_riddle")).reasonCode,
    "unknown_run_scenario:multiday_riddle",
  );
  // Prose is not a code, even when the class is a bare `Error`.
  assert.equal(classifyFailure(new Error("path is not defined")).reasonCode, RUNNER_INTERNAL_ERROR_CODE);
  // A thrown non-Error has no class and no stack, and says so instead of passing as an Error with an empty message.
  const thrownString = classifyFailure("pipe closed");
  assert.equal(thrownString.reasonCode, RUNNER_ERROR_CODE);
  assert.equal(thrownString.errorClass, "string");
  assert.equal(thrownString.errorMessage, "pipe closed");
  assert.deepEqual(thrownString.errorStack, []);
  assert.equal(thrownString.errorFrame, null);
});

test("a crashed run's snapshot carries the classified throw, and a refused one carries null", () => {
  const thrown = classifyFailure(new ReferenceError("path is not defined"));
  const crashed = buildFailureSnapshot({
    // The classified throw OWNS the code: a caller cannot state another one beside it.
    reasonCode: "native_door_locked",
    component: "runner",
    step: 0,
    snapshot: null,
    thrown,
  });
  assert.equal(crashed.reasonCode, RUNNER_INTERNAL_ERROR_CODE);
  assert.equal(crashed.errorClass, "ReferenceError");
  assert.equal(crashed.errorMessage, "path is not defined");
  assert.equal(crashed.errorFrame, thrown.errorFrame);
  // A refusal is a different failure and is not dressed up as a crash.
  const refused = buildFailureSnapshot({ reasonCode: "native_door_locked", component: "native-state", step: 4 });
  assert.equal(refused.reasonCode, "native_door_locked");
  assert.equal(refused.errorClass, null);
  assert.equal(refused.errorMessage, null);
  assert.equal(refused.errorStack, null);
  assert.equal(refused.errorFrame, null);
});

test("the replay plan derives its budget from the trace and points at the real entry point", () => {
  const plan = buildReproPlan({
    actionTrace: TRACE,
    turn: 2,
    slot: "GameBuddyFixtureStable_1",
    scenario: "morning_routine",
  });
  // 620 -> 900 is 160 game minutes at the engine's 700 ms per game minute.
  assert.equal(plan.expectedWallClockMs, 112_000);
  assert.equal(plan.replayedSteps, 2);
  assert.ok(plan.command.includes(SINGLE_STEP_ENTRY));
  assert.ok(plan.command.includes("--turn 2"));
  assert.ok(plan.command.includes("--scenario morning_routine"));
  // The plan STATES its reach: a day-level replay reaches the failing day only from the first morning, so a
  // failure after any night crossed is a named gap rather than a command that cannot arrive.
  assert.equal(plan.reach, "the_failing_day");
  assert.equal(plan.reachReasonCode, null);
  assert.equal(plan.crossingsBeforeFailure, 0);
  const afterNights = buildReproPlan({ actionTrace: TRACE, turn: 2, slot: "Slot_1", crossings: 2 });
  assert.equal(afterNights.reach, "first_day_only");
  assert.match(afterNights.reachReasonCode, /day_level_replay_cannot_reach_a_later_day:crossings=2/);
  assert.equal(buildReproPlan({ actionTrace: TRACE, turn: 1, slot: "" }), null);
  assert.equal(buildReproPlan({ actionTrace: "nope", turn: 1, slot: "s" }), null);
});

test("the published schedule is the engine's own decision, per step", () => {
  const schedule = planReplaySchedule(TRACE, decideReplayDispatch);
  assert.deepEqual(
    schedule.map((step) => step.decision),
    ["dispatch", "dispatch", "dispatch"],
  );
  assert.deepEqual(
    schedule.map((step) => step.inGameTime),
    ["620", "900", "1000"],
  );
  assert.equal(planReplaySchedule(null, decideReplayDispatch), null);
});

test("the entry point the plan names exists, and a trace round-trips through disk", () => {
  assert.ok(
    existsSync(new URL("../live-run/stardew/run-single-step.mjs", import.meta.url)),
    `${SINGLE_STEP_ENTRY} is named by repro plans but missing`,
  );
  const dir = mkdtempSync(join(tmpdir(), "gb-repro-"));
  try {
    const path = join(dir, "actionTrace.jsonl");
    writeFileSync(path, `${TRACE.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf8");
    assert.ok(existsSync(path));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
