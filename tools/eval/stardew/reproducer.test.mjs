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

test("observed empty collections reproduce only the exact rows-qualified refusal", async () => {
  const surface = await buildBlindEvalToolSurface({ scenario: { rectangleRows: [] } });
  const args = {
    intent: "read",
    script: "for (const row of snapshot.cropTargets) { builder.harvest_crop({x:row.x,y:row.y}); }",
  };
  const action = "stardew_plan_work";
  const reasonCode = (await surface.executeTool(action, args)).details.reasonCode;
  assert.equal(reasonCode, "plan_script_empty_no_builder_call:rows=cropTargets:0");
  const make = (evidence) => makeReproducer(surface, { action, args, reasonCode, evidence });
  const result = await make("snapshotReads=cropTargets[0]");
  assert.equal(result.status, "reproduced");
  assert.deepEqual(result.snapshot, { cropTargets: [] });
  assert.equal((await surface.executeTool(action, result.args)).details.reasonCode, reasonCode);
  assert.equal((await make("snapshotReads=cropTargets[3]")).status, "missing_snapshot");
  assert.equal((await make(undefined)).status, "missing_snapshot");
});

test("synthetic inputs preserve the failing expression without asserting historical state", async () => {
  const s = await buildBlindEvalToolSurface({ scenario: { rectangleRows: [] } });
  const action = "stardew_plan_work";
  for (const script of [
    "const privateNote = snapshot.cropTargets[0].x;",
    'builder.navigate_to_destination({kind:"private"});',
  ]) {
    const args = { intent: "private", script };
    const reasonCode = (await s.executeTool(action, args)).details.reasonCode;
    assert.match(reasonCode, /^plan_script_(threw:TypeError|unknown_argument:navigate_to_destination.kind)/);
    const out = await makeReproducer(s, { args, action, reasonCode });
    assert.equal(out.status, "synthetic");
    assert.equal((await s.executeTool(action, out.args)).details.reasonCode, reasonCode);
    assert.doesNotMatch(JSON.stringify(out), /private/);
  }
});

test("synthetic resource and collection cases keep exact counts and never claim the original state", async () => {
  const surface = await buildBlindEvalToolSurface({ scenario: { rectangleRows: [] } });
  const make = (reasonCode, evidence) =>
    makeReproducer(surface, {
      action: "stardew_plan_work",
      args: { script: "for (const row of snapshot.cropTargets) builder.water_crop({x:row.x,y:row.y});" },
      reasonCode,
      evidence,
    });
  for (const [code, evidence] of [
    ["plan_script_not_enough_water:planned=20:held=0:can_max=40", undefined],
    [
      "plan_script_empty_no_builder_call:rows=weedTargets:2,grassTargets:0",
      "snapshotReads=weedTargets[2],grassTargets[0]",
    ],
  ]) {
    const result = await make(code, evidence);
    assert.equal(result.status, "synthetic");
    const s = await buildBlindEvalToolSurface({ scenario: { rectangleRows: [], snapshotOverrides: result.snapshot } });
    assert.equal((await s.executeTool(result.action, result.args)).details.reasonCode, code);
  }
  assert.equal(
    (await make("plan_script_empty_no_builder_call:rows=weedTargets:2", "snapshotReads=weedTargets[3]")).status,
    "missing_snapshot",
  );
  assert.equal((await make("plan_script_not_enough_water:planned=20:held=0")).status, "family_only");
  const bad = await make(
    "plan_script_argument_not_canonical:cut_weeds.expectedTargetId:resolvedAtExecution:omit_this_argument:got:private",
  );
  assert.equal(bad.status, "family_only");
  assert.doesNotMatch(JSON.stringify(bad), /private/);
});

test("refusal diagnostics count only accessed families and never copy row contents", async () => {
  const surface = await buildBlindEvalToolSurface({
    scenario: {
      rectangleRows: [],
      snapshotOverrides: {
        cropTargets: [{ x: 2, y: 1, targetId: "private-id" }],
        weedTargets: [{ x: 3, y: 2, targetId: "unread" }],
      },
    },
  });
  const { details } = await surface.executeTool("stardew_plan_work", {
    intent: "test",
    script: "const count=snapshot.cropTargets.length; throw new TypeError();",
  });
  assert.equal(details.reasonCode, "plan_script_threw:TypeError");
  assert.deepEqual(details.readCounts, ["cropTargets[1]"]);
  assert.doesNotMatch(JSON.stringify(details.readCounts), /private|unread|weedTargets/);
});

test("count-matched synthetic witnesses reproduce empty filtered loops, frozen-array sort TypeErrors, and retired equip calls", async () => {
  const surface = await buildBlindEvalToolSurface({ scenario: { rectangleRows: [] } });
  const emptyObserved = await makeReproducer(surface, {
    action: "stardew_plan_work",
    args: {
      intent: "private",
      script: "for (const t of snapshot.observed) { if (t.hoed) builder.plant_seed({x:t.x,y:t.y}); }",
    },
    reasonCode: "plan_script_empty_no_builder_call",
    evidence: "snapshotReads=observed[60]",
  });
  assert.equal(emptyObserved.status, "synthetic");
  assert.equal(emptyObserved.snapshot.observed.length, 60);
  assert.doesNotMatch(JSON.stringify(emptyObserved), /private/);

  const frozenSort = await makeReproducer(surface, {
    action: "stardew_plan_work",
    args: {
      intent: "private",
      script: "const w = snapshot.waterTargets || []; if (w.length) w.sort((a,b) => a.x - b.x);",
    },
    reasonCode: "plan_script_threw:TypeError",
    evidence: "snapshotReads=waterTargets[3]",
  });
  assert.equal(frozenSort.status, "synthetic");
  assert.equal(frozenSort.snapshot.waterTargets.length, 3);
  assert.equal(frozenSort.reasonCode, "plan_script_threw:TypeError");

  const retiredEquip = await makeReproducer(surface, {
    action: "stardew_plan_work",
    args: { intent: "private", script: "builder.equip_tool();" },
    reasonCode: "plan_script_equip_undone_by_the_step_it_precedes:equip_tool",
  });
  assert.equal(retiredEquip.status, "synthetic");
  assert.equal(retiredEquip.reasonCode, "plan_script_equip_undone_by_the_step_it_precedes:equip_tool");
});
