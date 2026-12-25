import assert from "node:assert/strict";
import test from "node:test";

import { type ReclaimerSessionEvent, type ReclaimerSessionPhase, transitionReclaimerSession } from "./internal.js";

const PHASES: readonly ReclaimerSessionPhase[] = ["absent", "ready", "busy", "terminating"];
const EVENTS: readonly ReclaimerSessionEvent[] = [
  "operation_requested",
  "response_received",
  "invalid_output",
  "timeout",
  "child_error",
  "stdin_error",
  "child_close",
  "cleanup_deadline",
  "shutdown_requested",
];

const LEGAL_TRANSITIONS: ReadonlyMap<string, ReclaimerSessionPhase> = new Map([
  ["absent:operation_requested", "busy"],
  ["ready:operation_requested", "busy"],
  ["ready:invalid_output", "terminating"],
  ["ready:child_error", "terminating"],
  ["ready:stdin_error", "terminating"],
  ["ready:shutdown_requested", "terminating"],
  ["ready:child_close", "absent"],
  ["busy:response_received", "ready"],
  ["busy:invalid_output", "terminating"],
  ["busy:timeout", "terminating"],
  ["busy:child_error", "terminating"],
  ["busy:stdin_error", "terminating"],
  ["busy:child_close", "absent"],
  ["terminating:child_close", "absent"],
  ["terminating:cleanup_deadline", "absent"],
]);

function edgeKey(phase: ReclaimerSessionPhase, event: ReclaimerSessionEvent): string {
  return `${phase}:${event}`;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEEDS = [0x13579bdf, 0x2468ace0, 0x0badf00d, 0xfeedface] as const;
const WALK_STEPS = 300;

test("the explicit session transition table accepts exactly its legal edges and rejects the rest", () => {
  let accepted = 0;
  let rejected = 0;
  for (const phase of PHASES) {
    for (const event of EVENTS) {
      const key = edgeKey(phase, event);
      const expected = LEGAL_TRANSITIONS.get(key);
      const actual = transitionReclaimerSession(phase, event);
      assert.equal(actual, expected, `transition ${phase} + ${event}`);
      if (expected === undefined) rejected += 1;
      else accepted += 1;
    }
  }
  assert.equal(accepted, LEGAL_TRANSITIONS.size, "every declared legal edge must be in the phase x event population");
  assert.equal(accepted + rejected, PHASES.length * EVENTS.length, "the table must be total over the product");
});

test("legal edges preserve single-flight and terminating-containment invariants", () => {
  for (const phase of PHASES) {
    const forwardEvents = EVENTS.filter((event) => transitionReclaimerSession(phase, event) !== undefined);
    assert.ok(forwardEvents.length > 0, `phase ${phase} has no legal forward event`);
  }
  for (const phase of PHASES) {
    for (const event of EVENTS) {
      const next = transitionReclaimerSession(phase, event);
      if (next !== undefined) {
        assert.ok(PHASES.includes(next), `${phase} + ${event} produced unknown phase ${String(next)}`);
      }
      if (next === "busy") {
        assert.equal(event, "operation_requested", "only an operation request may enter busy");
        assert.ok(phase === "absent" || phase === "ready", `busy entered from ${phase}`);
      }
      if (phase === "busy" && event === "operation_requested") {
        assert.equal(next, undefined, "a busy session must not accept a second operation");
      }
      if (phase === "terminating") {
        if (event === "operation_requested") {
          assert.equal(next, undefined, "no next operation starts before the terminating process is gone");
        }
        if (next !== undefined) {
          assert.ok(
            event === "child_close" || event === "cleanup_deadline",
            `terminating accepted ${event} instead of only close/cleanup_deadline`,
          );
          assert.equal(next, "absent", "terminating may only finish into absent");
        }
      }
      if (next === "ready") {
        assert.equal(phase, "busy", "ready is entered only from busy");
        assert.equal(event, "response_received", "ready is entered only by a response");
      }
      if (next === "terminating") {
        assert.notEqual(phase, "terminating", "terminating cannot transition to itself");
        assert.ok(event !== "child_close" && event !== "cleanup_deadline", "close/deadline drain into absent");
      }
    }
  }
});

test("illegal transitions are pure rejections and do not disturb any legal edge", () => {
  const illegalPairs = PHASES.flatMap((phase) =>
    EVENTS.filter((event) => !LEGAL_TRANSITIONS.has(edgeKey(phase, event))).map((event) => [phase, event] as const),
  );
  assert.ok(illegalPairs.length > 0);
  for (const [phase, event] of illegalPairs) {
    assert.equal(transitionReclaimerSession(phase, event), undefined, `${phase} + ${event} must be refused`);
    assert.equal(
      transitionReclaimerSession(phase, event),
      undefined,
      `${phase} + ${event} must stay refused on repeat`,
    );
    for (const probe of EVENTS) {
      assert.equal(
        transitionReclaimerSession(phase, probe),
        LEGAL_TRANSITIONS.get(edgeKey(phase, probe)),
        `refusing ${phase} + ${event} changed ${phase} + ${probe}`,
      );
    }
  }
});

test("seeded random event walks never take an illegal edge or mutate phase on refusal", () => {
  for (const seed of SEEDS) {
    const next = mulberry32(seed);
    let phase: ReclaimerSessionPhase = "absent";
    for (let step = 0; step < WALK_STEPS; step += 1) {
      const event = EVENTS[Math.floor(next() * EVENTS.length)]!;
      const before: ReclaimerSessionPhase = phase;
      const result = transitionReclaimerSession(phase, event);
      const expected = LEGAL_TRANSITIONS.get(edgeKey(phase, event));
      assert.equal(result, expected, `seed=${String(seed)} step=${step} ${phase} + ${event}`);
      if (result === undefined) {
        assert.equal(phase, before, `seed=${String(seed)} step=${step} refusal mutated phase`);
        assert.equal(
          transitionReclaimerSession(before, event),
          undefined,
          `seed=${String(seed)} step=${step} refusal was not stable`,
        );
        continue;
      }
      assert.ok(PHASES.includes(result), `seed=${String(seed)} step=${step} unknown phase ${String(result)}`);
      phase = result;
    }
  }
});

test("unknown phases and events fail closed instead of being accepted as transitions", () => {
  assert.throws(
    () => transitionReclaimerSession("unknown" as ReclaimerSessionPhase, "operation_requested"),
    /unhandled union member/u,
  );
  for (const phase of PHASES) {
    let result: ReclaimerSessionPhase | undefined;
    try {
      result = transitionReclaimerSession(phase, "unknown" as ReclaimerSessionEvent);
    } catch (error) {
      assert.match(String(error), /unhandled union member/u);
      result = undefined;
    }
    assert.equal(result, undefined, `phase ${phase} accepted an unknown event`);
  }
});
