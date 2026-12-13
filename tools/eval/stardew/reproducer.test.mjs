import test from "node:test";
import assert from "node:assert/strict";
import { makeReproducer } from "./reproducer.mjs";
import { buildBlindEvalToolSurface, GROUND_WORK_VARIANTS } from "./host-tool-blind-eval.mjs";

test("shrink only when the same refusal survives; omit private or world-dependent inputs", async () => {
  const surface = await buildBlindEvalToolSurface({ scenario: GROUND_WORK_VARIANTS[0] });
  const reasonCode = "plan_script_empty_no_builder_call";
  const make = (script) =>
    makeReproducer(surface, { action: "stardew_plan_work", args: { intent: "private", script }, reasonCode });
  const record = await make("const x = 1;\nconst y = 2;");
  assert.equal(record.status, "reproduced");
  assert.ok(record.args.script.length < 22);
  assert.equal((await surface.executeTool(record.action, record.args)).details.reasonCode, reasonCode);
  assert.doesNotMatch(JSON.stringify(record), /private|snapshotOverrides/);
  assert.equal((await make("const x = snapshot.tile.x;")).status, "missing_snapshot");
  assert.notEqual((await make('const x = "private";')).status, "reproduced");
  const bad = await makeReproducer(surface, {
    action: "stardew_observe",
    args: { select: [{ x: 1 }], private: "private" },
    reasonCode: "tool_arguments_rejected_by_schema",
  });
  assert.equal(bad.status, "schema_mismatch");
  assert.doesNotMatch(JSON.stringify(bad), /private/);
});

test("reducing invalid plan arguments must preserve the original schema keyword and path", async () => {
  const surface = await buildBlindEvalToolSurface({ scenario: GROUND_WORK_VARIANTS[0] });
  const record = await makeReproducer(surface, {
    action: "stardew_plan_work",
    args: { intent: "private", script: 123 },
    reasonCode: "tool_arguments_rejected_by_schema",
  });
  assert.equal(record.status, "schema_mismatch");
  assert.equal(typeof record.args.script, "number");
  assert.ok(record.args.intent);
  assert.equal(record.diagnostic, "/script:type");
});
