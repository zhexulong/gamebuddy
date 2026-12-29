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

test("focused Host and Core plans include actual consumers and real cross-language tests", () => {
  const owner = "host/src/extensions/stardew/tools/body-program-script.ts";
  const mod = "integrations/stardew/src/Core/BodyPrograms/RouteReenteringBodyProgramExecutor.cs";
  const test = "host/src/event-pump.body-holder.test.ts";
  assert.equal(selectVerification([test]).tier, "Fast");
  const a = selectVerification([owner]);
  assert.equal(a.tier, "Focused");
  assert.match(JSON.stringify(a), /body-program-script.test/);
  const b = selectVerification([mod]);
  assert.equal(b.tier, "Focused");
  assert.match(JSON.stringify(b), /GameBuddy.Stardew.Core.Tests.csproj/);
  const both = selectVerification([mod, owner]);
  assert.equal(both.tier, "Focused");
  assert.match(JSON.stringify(both), /stardew-snapshot-wire-parity.test/);
  for (const extra of [
    "host/src/missing.ts",
    "host/src/protocol.ts",
    "integrations/stardew/src/Core/Protocol/BridgeProtocol.cs",
    "integrations/stardew/src/Core/absent.cs",
  ])
    assert.equal(selectVerification([test, extra]).tier, "Full");
});

test("a clean checkout checks the commit; explicit base takes precedence and structural changes escalate", async () => {
  const { verificationDiff } = await import("./verify-changed.mjs");
  const file = "tools/eval/stardew/feedback.test.mjs";
  const run = (op, ...args) =>
    op === "rev-list"
      ? ["tip parent"]
      : op === "rev-parse"
        ? ["abc123"]
        : op === "diff" && args.at(-2) !== "HEAD" && !args.includes("--diff-filter=m")
          ? [file]
          : [];
  const plan = verificationDiff(["--changed"], run);
  assert.equal(plan.base, "HEAD^");
  assert.equal(plan.tier, "Fast");
  assert.equal(verificationDiff(["--changed", "--base", "branch"], run).base, "abc123");
  assert.equal(
    verificationDiff(["--changed"], (op, ...args) => (op === "ls-files" ? [file] : run(op, ...args))).tier,
    "Full",
  );
  assert.throws(() => verificationDiff(["--changed", "--base", "--help"], run));
});

test("tracks tools/lib, cross-language Mod integration C#, and Host->Tools loadHostTestModule edges", () => {
  const friction = selectVerification(["tools/lib/host-tool-friction.mjs"]);
  assert.equal(friction.tier, "Focused");
  assert.match(JSON.stringify(friction), /host-tool-friction\.test\.mjs/);

  const modFile = selectVerification(["integrations/stardew/TileAreaQuery.cs"]);
  assert.equal(modFile.tier, "Focused");
  assert.match(JSON.stringify(modFile), /GameBuddy\.Stardew\.Integration\.Tests\.csproj/);

  const modTest = selectVerification([
    "integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/WarpArrivalPostconditionTests.cs",
  ]);
  assert.equal(modTest.tier, "Fast");
  assert.match(JSON.stringify(modTest), /WarpArrivalPostconditionTests/);

  const mixedCrossLayer = selectVerification([
    "host/src/extensions/stardew/tools/body-program-script.ts",
    "tools/eval/stardew/reproducer.mjs",
  ]);
  assert.equal(mixedCrossLayer.tier, "Focused");
  assert.match(JSON.stringify(mixedCrossLayer), /reproducer\.test\.mjs/);
  assert.match(JSON.stringify(mixedCrossLayer), /body-program-script\.test/);

  assert.equal(selectVerification(["integrations/stardew/ModEntry.Fixtures.cs"]).tier, "Full");
  assert.equal(selectVerification(["tools/lib/host-test-module.mjs"]).tier, "Full");
});
