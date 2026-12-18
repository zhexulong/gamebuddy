import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildRealSaveScript,
  buildRealSaveSteps,
  loadRealSaveMatrix,
  parseRealSaveMatrixArguments,
  runRealSaveActionMatrix,
} from "./real-save-action-matrix.mjs";
import { judgeProgramCompletion } from "../../live-program.mjs";

test("the committed real-save matrix loads declarative row bindings from the surface", () => {
  const matrix = loadRealSaveMatrix();
  assert.equal(matrix.schema, "gamebuddy-stardew-real-save-action-matrix/v1");
  assert.ok(matrix.entries.length >= 16);
  const machine = matrix.entries.find((entry) => entry.actionId === "machine_inspect");
  assert.ok(machine);
  assert.equal(
    machine.scriptText,
    'for (const row of (snapshot.machineTargets ?? []).slice(0, 1)) builder.machine_inspect({ "x": row.x, "y": row.y, "expectedTargetId": row.targetId });',
  );
  const chest = matrix.entries.find((entry) => entry.actionId === "chest_store");
  assert.equal(
    chest.scriptText,
    'for (const row of (snapshot.chests ?? []).slice(0, 1)) builder.chest_store({ "chestId": row.chestId, "expectedQualifiedItemId": "(O)24" });',
  );
  const load = matrix.entries.find((entry) => entry.actionId === "machine_load");
  assert.match(load.scriptText, /"slot": row\.loadInputSlot/u);
  assert.match(load.scriptText, /"expectedQualifiedItemId": row\.loadInputQualifiedItemId/u);
});

test("matrix declarations refuse an unknown action, mismatched row family, duplicate argument or invalid field", () => {
  const directory = mkdtempSync(join(tmpdir(), "gamebuddy-real-save-matrix-"));
  try {
    const write = (name, entries) => {
      const path = join(directory, `${name}.json`);
      writeFileSync(path, `${JSON.stringify({ schema: "gamebuddy-stardew-real-save-action-matrix/v1", entries })}\n`);
      return path;
    };
    const cases = [
      [[{ actionId: "not_an_action" }], /real_save_matrix_unknown_action:not_an_action/u],
      [
        [{ actionId: "machine_inspect", bindRow: "cropTargets", rowBindings: { x: "x" } }],
        /real_save_matrix_row_family_mismatch:machine_inspect/u,
      ],
      [
        [
          {
            actionId: "machine_inspect",
            bindRow: "machineTargets",
            rowBindings: { x: "x" },
            args: { x: 1 },
          },
        ],
        /real_save_matrix_argument_bound_twice:machine_inspect:x/u,
      ],
      [
        [
          {
            actionId: "machine_inspect",
            bindRow: "machineTargets",
            rowBindings: { nope: "x" },
          },
        ],
        /real_save_matrix_unknown_argument:machine_inspect:nope/u,
      ],
      [
        [
          {
            actionId: "machine_inspect",
            bindRow: "machineTargets",
            rowBindings: { x: "not-a-field" },
          },
        ],
        /real_save_matrix_row_field_invalid:machine_inspect:x/u,
      ],
      [
        [
          {
            actionId: "machine_inspect",
            script: "builder.machine_inspect({ x: 1, y: 2 });",
            bindRow: "machineTargets",
          },
        ],
        /real_save_matrix_script_with_bind_row:machine_inspect/u,
      ],
    ];
    for (const [entries, expected] of cases) {
      assert.throws(() => loadRealSaveMatrix({ matrixPath: write("invalid", entries) }), expected);
    }
    const duplicatePath = write("duplicate", [
      { actionId: "machine_inspect", script: "builder.machine_inspect({ x: 1, y: 2 });" },
      { actionId: "machine_inspect", script: "builder.machine_inspect({ x: 1, y: 2 });" },
    ]);
    assert.throws(
      () => loadRealSaveMatrix({ matrixPath: duplicatePath }),
      /real_save_matrix_duplicate_action:machine_inspect/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("buildRealSaveScript emits an explicit row expression or an explicit args call", () => {
  const descriptor = {
    targetFamily: "cropTargets",
    argumentSchema: { x: {}, y: {}, charge: {} },
  };
  assert.equal(
    buildRealSaveScript(
      { actionId: "water_crop", bindRow: "cropTargets", rowBindings: { x: "x", y: "y" }, args: { charge: 0 } },
      descriptor,
    ),
    'for (const row of (snapshot.cropTargets ?? []).slice(0, 1)) builder.water_crop({ "x": row.x, "y": row.y, "charge": 0 });',
  );
  assert.equal(buildRealSaveScript({ actionId: "dismiss_modal", args: {} }, descriptor), "builder.dismiss_modal();");
});

test("the CLI parses matrix options, repeatable action selection and dry-run without spawning", () => {
  const parsed = parseRealSaveMatrixArguments([
    "--matrix",
    "matrix.json",
    "--action",
    "machine_inspect",
    "--action",
    "break_rock",
    "--dry-run",
    "--settle-ms",
    "3000",
    "--window-mode",
    "background",
    "--keep-log",
  ]);
  assert.deepEqual(parsed.actionIds, ["machine_inspect", "break_rock"]);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.matrixPath, "matrix.json");
  assert.equal(parsed.liveOptions.settleMs, 3000);
  assert.equal(parsed.liveOptions.windowMode, "background");
  assert.equal(parsed.liveOptions.keepLog, true);
  assert.throws(() => parseRealSaveMatrixArguments(["--nope"]), /real_save_matrix_unknown_argument:--nope/u);
  assert.throws(
    () => parseRealSaveMatrixArguments(["--settle-ms", "0"]),
    /real_save_matrix_invalid_number:--settle-ms:0/u,
  );
});

test("a dry run plans every selected entry and never invokes the live runner", async () => {
  let runnerCalls = 0;
  const report = await runRealSaveActionMatrix({
    actionIds: ["machine_inspect", "break_rock"],
    dryRun: true,
    planner: async (entry) => ({
      scenarioKey: entry.actionId,
      scenario: `native_${entry.actionId}_v1`,
      script: entry.scriptText,
    }),
    runner: async () => {
      runnerCalls += 1;
      return { state: "blocked" };
    },
  });
  assert.equal(report.state, "planned");
  assert.equal(runnerCalls, 0);
  assert.equal(report.entries.length, 2);
  assert.deepEqual(
    report.entries.map((entry) => entry.state),
    ["planned", "planned"],
  );
});

test("the matrix judges CompletionContract acceptance and never counts a missing completion proof as passed", async () => {
  const planner = async (entry) => ({
    scenarioKey: entry.actionId,
    scenario: entry.actionId,
    script: entry.scriptText,
  });
  let calls = 0;
  const passed = await runRealSaveActionMatrix({
    actionIds: ["machine_inspect"],
    planner,
    runner: async () => {
      calls += 1;
      return {
        block: {
          state: "passed",
          reasonCode: "live_program_settled:every_node_succeeded",
          completion: { checked: [{ actionId: "machine_inspect", accepted: true }], refused: [] },
          rows: { receipts: [{ actionId: "machine_inspect", state: "succeeded", reasonCode: "machine_inspected" }] },
          restore: { fixtureRestored: true, saveRestored: true },
        },
      };
    },
  });
  assert.equal(passed.state, "passed");
  assert.equal(calls, 1);
  assert.equal(passed.entries[0].state, "passed");

  const unproven = await runRealSaveActionMatrix({
    actionIds: ["machine_inspect"],
    planner,
    runner: async () => ({
      block: {
        state: "passed",
        reasonCode: "live_program_settled:every_node_succeeded",
        completion: { checked: [], refused: [] },
        rows: { receipts: [] },
      },
    }),
  });
  assert.equal(unproven.state, "incomplete");
  assert.equal(unproven.entries[0].state, "blocked");
  assert.equal(unproven.entries[0].reasonCode, "real_save_matrix_completion_contract_not_proven");
});

test("judgeProgramCompletion accepts matching receipts and names the first refused postcondition", () => {
  const receipts = [
    {
      actionId: "break_rock",
      state: "succeeded",
      reasonCode: "rock_source_broken",
      evidence: { detail: "target=rock" },
    },
    { actionId: "till_soil", state: "refused", reasonCode: "world_not_ready", evidence: { detail: "" } },
  ];
  const accepted = judgeProgramCompletion(receipts, () => ({ accepted: true }));
  assert.equal(accepted.refused.length, 0);
  assert.deepEqual(
    accepted.checked.map((entry) => entry.actionId),
    ["break_rock"],
  );
  const refused = judgeProgramCompletion(receipts, () => ({ accepted: false, refusal: "postcondition_missing" }));
  assert.equal(refused.refused.length, 1);
  assert.equal(refused.refused[0].actionId, "break_rock");
  assert.match(refused.refused[0].blocker, /postcondition_missing/u);
});

test("a reachLocation entry emits a navigation prelude before the action program", () => {
  const entry = {
    actionId: "water_crop",
    bindRow: "cropTargets",
    rowBindings: { x: "x", y: "y" },
    args: { charge: 0 },
    reachLocation: "Farm",
    scriptText:
      'for (const row of (snapshot.cropTargets ?? []).slice(0, 1)) builder.water_crop({ "x": row.x, "y": row.y, "charge": 0 });',
  };
  const steps = buildRealSaveSteps(entry);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].label, "reach");
  assert.equal(steps[0].optional, true);
  assert.match(steps[0].script, /warp\.targetLocation === "Farm"/u);
  assert.match(steps[0].script, /builder\.move_to_tile/u);
  assert.match(steps[0].script, /builder\.enter_exit/u);
  assert.equal(steps[1].label, "action");
  assert.equal(steps[1].script, entry.scriptText);
  assert.equal(buildRealSaveSteps({ ...entry, reachLocation: undefined }).length, 1);
});
