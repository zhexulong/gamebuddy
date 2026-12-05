import assert from "node:assert/strict";
import { test } from "node:test";
import { observeReadyWorld } from "./harness.mjs";

/**
 * THE FIRST READ OF A SLICE IS THE ONE MOST LIKELY TO RACE.
 *
 * `observeFresh` refuses a reply when the client already holds a NEWER snapshot, which happens whenever a push overtakes
 * the reply - and `s1_attention` of run `multiplayer-loop-396fd97f` died of exactly that, taking s2/s3/s4 down as
 * not_measured with it. The wait already tolerated the refusal; its first read did not, and that is the whole difference
 * between a slice that measures the world and a slice that reports the world was too busy to be read.
 */

function client({ snapshots, cached }) {
  let index = 0;
  return {
    state: cached === undefined ? {} : { snapshot: cached },
    calls: () => index,
    async observe() {
      const step = snapshots[Math.min(index, snapshots.length - 1)];
      index += 1;
      return typeof step === "function" ? step() : step;
    },
  };
}

test("a stale first read falls back to the cached snapshot and the wait continues", async () => {
  const stale = () => {
    throw Object.assign(new Error("stale_native_snapshot"), { code: "stale_native_snapshot" });
  };
  const probe = client({
    cached: { revision: 9, actionable: false, activeExecution: null },
    snapshots: [stale, { revision: 10, actionable: true, activeExecution: null }],
  });

  const snapshot = await observeReadyWorld(probe, { budgetMs: 2_000 });

  assert.equal(snapshot.actionable, true, "the slice must end on a world it can act in");
  assert.equal(probe.calls(), 2, "one refused read, one answered read - the refusal is a race, not a failure");
});

test("a stale first read with nothing cached is retried rather than fatal", async () => {
  const stale = () => {
    throw Object.assign(new Error("stale_native_snapshot"), { code: "stale_native_snapshot" });
  };
  const probe = client({ snapshots: [stale, { revision: 2, actionable: true, activeExecution: null }] });

  const snapshot = await observeReadyWorld(probe, { budgetMs: 2_000 });

  assert.equal(snapshot.actionable, true, "a slice that starts before any push has landed still gets a world");
  assert.equal(probe.calls(), 2, "the first read was refused and the second answered");
});

test("a bridge that never answers still fails, after the bounded attempts", async () => {
  const probe = client({
    snapshots: [
      () => {
        throw Object.assign(new Error("stale_native_snapshot"), { code: "stale_native_snapshot" });
      },
    ],
  });

  await assert.rejects(() => observeReadyWorld(probe, { budgetMs: 300 }), /stale_native_snapshot/u);
  assert.equal(probe.calls(), 3, "three attempts, not an unbounded retry");
});

test("a world that never becomes actionable is still refused, with the budget it waited", async () => {
  const probe = client({ snapshots: [{ revision: 4, actionable: false, activeExecution: null }] });

  await assert.rejects(
    () => observeReadyWorld(probe, { budgetMs: 250 }),
    /slice_world_not_actionable:250/u,
    "the tolerance must not turn a world that cannot act into a pass",
  );
});
