import assert from "node:assert/strict";
import test from "node:test";
import { selectVerification } from "./verify-changed.mjs";
import { runLadder, runParallelGates } from "./prelive.mjs";

test("unknowns, mixed ownership and shared protocol upgrade the entire diff", () => {
  for (const path of [
    "unknown",
    "host/src/protocol.ts",
    "integrations/stardew/GameBuddy.Stardew.csproj",
    "tools/absent.mjs",
  ])
    assert.equal(selectVerification(["tools/eval/stardew/paired-ground-eval.mjs", path]).tier, "Full");
  const picked = selectVerification(["tools/eval/stardew/paired-ground-eval.mjs"]);
  assert.equal(picked.tier, "Focused");
  assert.ok(picked.args.includes("tools/eval/stardew/feedback.test.mjs"));
  assert.equal(selectVerification(["tools/eval/stardew/feedback.test.mjs"]).tier, "Fast");
});

test("parallel L0 runs each identical command once, keeps declared order and all failed and unavailable readings", async () => {
  let active = 0,
    peak = 0,
    calls = 0;
  const gates = ["a", "b", "c", "b"];
  const report = await runParallelGates({
    gates,
    groups: [gates],
    concurrency: 2,
    run: async (gate) => {
      calls++;
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, gate === "a" ? 20 : 1));
      active--;
      return {
        status: gate === "b" ? 1 : gate === "c" ? 2 : 0,
        stdout: gate === "c" ? "input_skipped: absent" : "examined 1",
      };
    },
  });
  assert.equal(peak, 2);
  assert.equal(calls, 3);
  assert.equal(report.status, "failed");
  assert.deepEqual(
    report.gates.map((row) => row.gate),
    gates,
  );
  assert.equal(report.unavailable.length, 1);
  assert.equal(report.red.length, 2);
});

test("a failed asynchronous rung blocks the next runner", async () => {
  const ladder = await runLadder({
    rungs: [async () => ({ id: "l0", status: "failed" }), () => assert.fail("ran after red")],
  });
  assert.equal(ladder.firstRed.id, "l0");
});
