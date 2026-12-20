import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DESKTOP_HOST_DRAIN_DEADLINE_MS,
  DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS,
  DESKTOP_HOST_RECLAMATION_STEPS,
  DESKTOP_HOST_STEP_HANG_DEADLINE_MS,
  type DesktopHostReclamationStep,
  type DesktopHostReclamationStepBounds,
} from "./desktop-host-reclamation.js";
/**
 * The player-launched target and its containment helper keep their windows private.
 * Read the named constants from the source that owns them, so a moved bound reds here
 * rather than silently measuring the old number.
 */
const SOURCE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");

function readDeclaredMs(relativePath: string, name: string): number {
  const sourcePath = resolve(SOURCE_ROOT, relativePath);
  const source = readFileSync(sourcePath, "utf8");
  const match = new RegExp(`\\b${name}\\s*(?::[^=\\n]*)?=\\s*([\\d_]+)\\b`, "u").exec(source);
  if (match === null)
    throw new Error(
      `${sourcePath} no longer declares ${name} in the shape this gate reads: the operation this step waits on must be named here`,
    );
  const ms = Number(match[1]!.replaceAll("_", ""));
  if (!Number.isSafeInteger(ms) || ms <= 0)
    throw new Error(`${relativePath} ${name} is not a positive whole number of milliseconds`);
  return ms;
}

const PLAYER_LAUNCHED_TARGET = "composition/stardew/player-launched-companion-target.ts";
const PLAYER_LAUNCHED_CONTAINMENT = "player-launched-ai-client-containment.ts";
const PLAYER_SESSION_WINDOW_MS = readDeclaredMs(PLAYER_LAUNCHED_TARGET, "PLAYER_SESSION_WINDOW_MS");
const AI_CLIENT_START_WINDOW_MS = readDeclaredMs(PLAYER_LAUNCHED_TARGET, "AI_CLIENT_START_WINDOW_MS");
const LAN_JOIN_WINDOW_MS = readDeclaredMs(PLAYER_LAUNCHED_TARGET, "LAN_JOIN_WINDOW_MS");
const MANIFEST_TIMEOUT_MS = readDeclaredMs(PLAYER_LAUNCHED_TARGET, "MANIFEST_TIMEOUT_MS");
const BRIDGE_CONNECT_WINDOW_MS = readDeclaredMs(PLAYER_LAUNCHED_TARGET, "BRIDGE_CONNECT_WINDOW_MS");
const CONTAINMENT_START_TIMEOUT_MS = readDeclaredMs(PLAYER_LAUNCHED_CONTAINMENT, "START_TIMEOUT_MS");
const CONTAINMENT_STOP_TIMEOUT_MS = readDeclaredMs(PLAYER_LAUNCHED_CONTAINMENT, "STOP_TIMEOUT_MS");

/**
 * The gate over the exit reclamation's arithmetic.
 *
 * A step's bound is not a latency target: it is the point at which the exit NAMES that step as
 * failed, so it must sit above the ceiling of every operation the step can be waiting on. A step
 * whose own bounded operation is longer than its bound is therefore a defect, not a slow exit -
 * the reclamation abandons work the product still owns and the player reads a failure that never
 * happened.
 *
 * The population comes from the step table itself, the numbers come from the modules that own
 * them (or from the measurement that closed them), and the table is total over the step union: a
 * new step is a type error here until it answers what it waits on.
 */

/**
 * What a reclamation step can be waiting on, and the number its owner publishes for it.
 *
 * Every entry is an operation the step's close awaits - not an operation of some other surface it
 * merely coexists with - so the shape of this table is the answer to "what must the bound cover".
 * A step that grows a call has to add it here, because the gate reads this table rather than the
 * step's implementation.
 */
const STEP_OWNED_OPERATIONS: Readonly<
  Record<DesktopHostReclamationStep, readonly Readonly<{ owner: string; ms: number }>[]>
> = Object.freeze({
  /** Releases the presentation listener's port: a close with no operation budget of its own. */
  stop_admission: [],
  /** Ends the turn it was generating and releases the mounted lane: no operation budget of its own. */
  drain_chat_runtime: [],
  /**
   * The only step that waits on budgeted operations. Its close stops the player-launched
   * companion service: the session window, AI-client start, cabin manifest, bridge connect and
   * containment helper windows are the bounded operations an in-flight attach can still be inside.
   */
  drain_game_lifecycle: [
    Object.freeze({
      owner: `PLAYER_SESSION_WINDOW_MS (${PLAYER_LAUNCHED_TARGET})`,
      ms: PLAYER_SESSION_WINDOW_MS,
    }),
    Object.freeze({
      owner: `AI_CLIENT_START_WINDOW_MS (${PLAYER_LAUNCHED_TARGET})`,
      ms: AI_CLIENT_START_WINDOW_MS,
    }),
    Object.freeze({
      owner: `LAN_JOIN_WINDOW_MS (${PLAYER_LAUNCHED_TARGET})`,
      ms: LAN_JOIN_WINDOW_MS,
    }),
    Object.freeze({
      owner: `MANIFEST_TIMEOUT_MS (${PLAYER_LAUNCHED_TARGET})`,
      ms: MANIFEST_TIMEOUT_MS,
    }),
    Object.freeze({
      owner: `BRIDGE_CONNECT_WINDOW_MS (${PLAYER_LAUNCHED_TARGET})`,
      ms: BRIDGE_CONNECT_WINDOW_MS,
    }),
    Object.freeze({
      owner: `START_TIMEOUT_MS (${PLAYER_LAUNCHED_CONTAINMENT})`,
      ms: CONTAINMENT_START_TIMEOUT_MS,
    }),
    Object.freeze({
      owner: `STOP_TIMEOUT_MS (${PLAYER_LAUNCHED_CONTAINMENT})`,
      ms: CONTAINMENT_STOP_TIMEOUT_MS,
    }),
  ],
  /** Records the one reflection the runtime root is owed: one marker file, no operation to wait on. */
  reflect_session: [],
  /** Closes the durable semantic authority: a store close, with no operation budget of its own. */
  release_shared_authority: [],
  /** Destroys the optional Voice client's socket: a socket destroy, with no operation budget of its own. */
  release_voice_client: [],
  /** Disposes this process's own termination watchers: nothing to wait on. */
  release_termination_watchers: [],
});

/**
 * The closes measured on a real exit for the steps whose operations publish no budget.
 *
 * These are readings, not targets: each is the largest of five samples of the same physical close
 * the step performs (`.tmp/measure-exit-closes.mjs`), except the two taken from a real exit by the
 * commits that made those steps cheap. They are a floor the declared bound must clear, so they
 * cannot flake - a close that is faster than it was measured stays under any bound that cleared
 * the reading.
 */
const MEASURED_ORDINARY_CLOSES: readonly Readonly<{ step: DesktopHostReclamationStep; ms: number }>[] = Object.freeze([
  Object.freeze({ step: "stop_admission", ms: 0.401 }),
  Object.freeze({ step: "drain_chat_runtime", ms: 90 }),
  Object.freeze({ step: "reflect_session", ms: 3 }),
  Object.freeze({ step: "release_shared_authority", ms: 1.248 }),
  Object.freeze({ step: "release_voice_client", ms: 0.684 }),
  Object.freeze({ step: "release_termination_watchers", ms: 0.029 }),
]);

/**
 * Every step whose bound does not cover one of its owned operations, named with the owner of the
 * number that exposed it.
 *
 * The population is cross-checked against the table that declares it, because that table is total
 * over the step union: a reading over a different number of steps examined a population this file
 * did not measure, and a gate that examined nothing has not passed.
 */
function stepsOutlivingTheirBound(
  steps: readonly DesktopHostReclamationStep[],
  bounds: DesktopHostReclamationStepBounds,
  owned: Readonly<Record<DesktopHostReclamationStep, readonly Readonly<{ owner: string; ms: number }>[]>>,
): readonly Readonly<{ step: DesktopHostReclamationStep; owner: string; ms: number }>[] {
  const declared = Object.keys(owned).length;
  if (steps.length !== declared)
    throw new Error(
      `examined ${steps.length} of the ${declared} reclamation steps the owned-operations table declares: ` +
        "every step is checked against its own operations, or this reading measured nothing",
    );
  const outliving: { step: DesktopHostReclamationStep; owner: string; ms: number }[] = [];
  for (const step of steps) {
    for (const operation of owned[step]) {
      if (operation.ms > bounds[step]) {
        outliving.push(Object.freeze({ step, owner: operation.owner, ms: operation.ms }));
      }
    }
  }
  return Object.freeze(outliving);
}

const DESCRIBE_OUTLIVING = (
  outliving: readonly Readonly<{ step: DesktopHostReclamationStep; owner: string; ms: number }>[],
  bounds: DesktopHostReclamationStepBounds,
): string =>
  outliving
    .map((entry) => `${entry.step} waits ${entry.ms} ms on ${entry.owner} but may only spend ${bounds[entry.step]} ms`)
    .join("; ");

test("every step's bound covers every operation that step can be waiting on", () => {
  const outliving = stepsOutlivingTheirBound(
    DESKTOP_HOST_RECLAMATION_STEPS,
    DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS,
    STEP_OWNED_OPERATIONS,
  );
  assert.deepEqual(
    outliving,
    [],
    `these steps wait on an operation their own bound does not cover, so the exit would abandon work it still owns ` +
      `and name a step that never failed: ${DESCRIBE_OUTLIVING(outliving, DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS)}. ` +
      "Raise that step's entry in DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS (composition/desktop-host-reclamation.ts) " +
      "to the longest of them, or shorten that operation.",
  );
});

test("the gate is red at a bound below the operations a step waits on, and it names the step and the owner", () => {
  // The proof that the check above can fail, over the same population and the same numbers.
  const ordinaryBound = Math.min(
    ...DESKTOP_HOST_RECLAMATION_STEPS.map((step) => DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS[step]),
  );
  const uniform = (ms: number): DesktopHostReclamationStepBounds =>
    Object.freeze(
      Object.fromEntries(DESKTOP_HOST_RECLAMATION_STEPS.map((step) => [step, ms])) as Record<
        DesktopHostReclamationStep,
        number
      >,
    );

  // The ordinary bound fires inside every operation the game step owns.
  const atTheOrdinaryBound = stepsOutlivingTheirBound(
    DESKTOP_HOST_RECLAMATION_STEPS,
    uniform(ordinaryBound),
    STEP_OWNED_OPERATIONS,
  );
  assert.deepEqual([...new Set(atTheOrdinaryBound.map((entry) => entry.step))], ["drain_game_lifecycle"]);
  assert.deepEqual(
    atTheOrdinaryBound.map((entry) => entry.ms),
    [
      PLAYER_SESSION_WINDOW_MS,
      AI_CLIENT_START_WINDOW_MS,
      LAN_JOIN_WINDOW_MS,
      MANIFEST_TIMEOUT_MS,
      BRIDGE_CONNECT_WINDOW_MS,
      CONTAINMENT_START_TIMEOUT_MS,
      CONTAINMENT_STOP_TIMEOUT_MS,
    ],
  );

  // Lowered one millisecond under the bridge-connect window: the three 45 s windows are
  // named and the 30 s session window is not, so the gate still fails when a bound sits
  // under an operation the step owns - and it names which one.
  const belowBridgeConnect = BRIDGE_CONNECT_WINDOW_MS - 1;
  const atTheBridgeWindow = stepsOutlivingTheirBound(
    DESKTOP_HOST_RECLAMATION_STEPS,
    uniform(belowBridgeConnect),
    STEP_OWNED_OPERATIONS,
  );
  assert.deepEqual([...new Set(atTheBridgeWindow.map((entry) => entry.step))], ["drain_game_lifecycle"]);
  assert.deepEqual(
    atTheBridgeWindow.map((entry) => entry.owner),
    [
      `AI_CLIENT_START_WINDOW_MS (${PLAYER_LAUNCHED_TARGET})`,
      `MANIFEST_TIMEOUT_MS (${PLAYER_LAUNCHED_TARGET})`,
      `BRIDGE_CONNECT_WINDOW_MS (${PLAYER_LAUNCHED_TARGET})`,
    ],
  );
  assert.match(
    DESCRIBE_OUTLIVING(atTheBridgeWindow, uniform(belowBridgeConnect)),
    /BRIDGE_CONNECT_WINDOW_MS|MANIFEST_TIMEOUT_MS|AI_CLIENT_START_WINDOW_MS/,
  );
});

test("the exit no longer waits a legacy join, so the game step bound covers only player-launched windows", () => {
  // The old coordinator join envelope is gone; the bound still covers every bounded window in
  // the player-launched close, and must stay far below the retired six-minute join ceiling.
  const ownedMs = STEP_OWNED_OPERATIONS.drain_game_lifecycle.map((operation) => operation.ms);
  const bound = DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS.drain_game_lifecycle;
  assert.deepEqual(
    ownedMs.filter((ms) => ms > bound),
    [],
    `drain_game_lifecycle bound ${bound} does not cover every owned operation: ${ownedMs.join(", ")}`,
  );
  assert.equal(bound < 600_000, true, `drain_game_lifecycle still spends ${bound} ms, which only a legacy join needs`);
});

test("the gate refuses to pass over zero steps", () => {
  assert.throws(
    () => stepsOutlivingTheirBound([], DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS, STEP_OWNED_OPERATIONS),
    /examined 0/,
  );
});

test("the ordinary steps' bound clears every close measured on a real exit, with the multiple stated once", () => {
  const game = DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS.drain_game_lifecycle;
  const ordinary = DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS.stop_admission;
  assert.ok(Number.isSafeInteger(game) && Number.isSafeInteger(ordinary));

  // The seven steps that own no budgeted operation share one bound, and it is derived from the
  // largest close measured on a real exit rather than chosen: the Chat drain's 90 ms, doubled.
  for (const step of DESKTOP_HOST_RECLAMATION_STEPS) {
    if (step === "drain_game_lifecycle") continue;
    assert.equal(DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS[step], ordinary, `${step} must share the ordinary bound`);
  }
  const largest = MEASURED_ORDINARY_CLOSES.reduce((left, right) => (right.ms > left.ms ? right : left));
  assert.equal(largest.step, "drain_chat_runtime");
  assert.ok(
    ordinary >= largest.ms * 2,
    `the ordinary bound ${ordinary} ms must be at least twice the largest measured close (${largest.ms} ms, ${largest.step})`,
  );
  for (const measured of MEASURED_ORDINARY_CLOSES) {
    assert.ok(
      ordinary >= measured.ms,
      `${measured.step}'s measured ${measured.ms} ms close must fit inside the ordinary bound ${ordinary} ms`,
    );
  }
});

test("the published exit deadline is the sum of the declared per-step bounds", () => {
  // The launcher waits exactly this value, so it must be the same arithmetic that produced it. A
  // step's ceiling counted once is what the sequence can cost: every step runs once, and a step
  // that outlives its own bound is abandoned and named there rather than spending the next step's.
  const sum = DESKTOP_HOST_RECLAMATION_STEPS.reduce(
    (total, step) => total + DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS[step],
    0,
  );
  assert.equal(DESKTOP_HOST_DRAIN_DEADLINE_MS, sum);
  assert.ok(Number.isSafeInteger(DESKTOP_HOST_DRAIN_DEADLINE_MS));
  assert.ok(
    DESKTOP_HOST_DRAIN_DEADLINE_MS < DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS.drain_game_lifecycle * 2,
    "the deadline must not spend the game step's ceiling twice",
  );
});

test("the published step-hang number is the first point at which the Host has named a step stuck", () => {
  // The Desktop's second closing copy starts here, so it must be the smallest declared bound: the
  // point at which an ordinary step would already have been named.
  const smallest = Math.min(
    ...DESKTOP_HOST_RECLAMATION_STEPS.map((step) => DESKTOP_HOST_RECLAMATION_STEP_BOUND_MS[step]),
  );
  assert.equal(DESKTOP_HOST_STEP_HANG_DEADLINE_MS, smallest);
  assert.ok(DESKTOP_HOST_STEP_HANG_DEADLINE_MS <= DESKTOP_HOST_DRAIN_DEADLINE_MS);
});
