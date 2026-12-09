// red-proof: inject  missing `charge` on `till_soil` (`runner_wire_args_missing`), undeclared `travelToFarm()` (`action_file_undeclared_identifier`), unwired `*-smoke.test.mjs` (`smoke_test_unwired_in_package_scripts`), and mock client missing `catalogRegistrations` (`smoke_test_mock_missing_catalog_registrations`) -> each turns `evaluateActionTestContracts` red naming the exact defect class and file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateActionTestContracts } from "./check-stardew-action-test-contracts.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const GATE_SCRIPT = join(REPO_ROOT, "gates/stardew/check-stardew-action-test-contracts.mjs");

const SURFACE_FIXTURE = {
  schema: "gamebuddy-action-descriptors/v1",
  actions: [
    {
      actionId: "till_soil",
      kind: "execution",
      argumentSchema: {
        x: { type: "integer" },
        y: { type: "integer" },
        charge: { type: "integer" },
      },
    },
    {
      actionId: "water_crop",
      kind: "execution",
      argumentSchema: {
        x: { type: "integer" },
        y: { type: "integer" },
        expectedTargetId: { type: "string", resolvedAtExecution: true },
        charge: { type: "integer" },
      },
    },
  ],
};

function withSyntheticRoot(
  {
    runnerCode = null,
    runnerName = "run-stardew-native-local-player-till-soil-smoke.mjs",
    testCode = null,
    testName = "run-stardew-native-local-player-till-soil-smoke.test.mjs",
    scripts = null,
    includeSurface = true,
  },
  fn,
) {
  const root = mkdtempSync(join(tmpdir(), "action-test-contracts-"));
  try {
    mkdirSync(join(root, "tools"), { recursive: true });
    if (includeSurface) {
      const surfaceDir = join(root, "integrations/stardew/action-development/contracts/generated");
      mkdirSync(surfaceDir, { recursive: true });
      writeFileSync(join(surfaceDir, "action-surface.v1.json"), JSON.stringify(SURFACE_FIXTURE, null, 2));
    }
    const defaultScripts = scripts ?? {
      "suite:stardew-native-local-smoke": `node --test tools/${testName}`,
    };
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", scripts: defaultScripts }, null, 2));
    if (runnerCode !== null) writeFileSync(join(root, "tools", runnerName), runnerCode);
    if (testCode !== null) writeFileSync(join(root, "tools", testName), testCode);
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const CLEAN_RUNNER = `
export async function runTill(client) {
  return client.execute({
    action: "till_soil",
    args: { x: 1, y: 2, charge: 0 },
  });
}
export async function dispatchWater(executeFresh, client, snapshot) {
  return executeFresh(client, {
    action: "water_crop",
    args: { x: 1, y: 2, charge: 0 },
    snapshot,
  });
}
`;

const CLEAN_TEST = `
import { runTill } from "./run-stardew-native-local-player-till-soil-smoke.mjs";
const client = {
  state: { catalogRegistrations: [] },
  execute: async () => ({ state: "succeeded" }),
};
export const ok = runTill(client);
`;

test("clean runner and smoke test pass all contract checks", () => {
  withSyntheticRoot({ runnerCode: CLEAN_RUNNER, testCode: CLEAN_TEST }, (root) => {
    const report = evaluateActionTestContracts({ root });
    assert.equal(report.blocked, false, report.reason);
    assert.equal(report.runnersExamined, 1);
    assert.equal(report.smokeTestsExamined, 1);
    assert.deepEqual(report.findings, []);
  });
});

test("red-proof: omitting required wire arg (e.g. charge on till_soil) triggers runner_wire_args_missing", () => {
  const brokenRunner = `
export async function runTill(executeFresh, client, snapshot) {
  return executeFresh(client, {
    action: "till_soil",
    args: { x: 1, y: 2 },
    snapshot,
  });
}
`;
  withSyntheticRoot({ runnerCode: brokenRunner, testCode: CLEAN_TEST }, (root) => {
    const report = evaluateActionTestContracts({ root });
    assert.equal(report.blocked, false);
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].code, "runner_wire_args_missing");
    assert.deepEqual(report.findings[0].missing, ["charge"]);
  });
});

test("red-proof: calling an undeclared helper like travelToFarm triggers action_file_undeclared_identifier", () => {
  const brokenRunner = `
export async function runTill(client) {
  return travelToFarm(client);
}
`;
  withSyntheticRoot({ runnerCode: brokenRunner, testCode: CLEAN_TEST }, (root) => {
    const report = evaluateActionTestContracts({ root });
    assert.equal(report.blocked, false);
    assert.ok(report.findings.some((f) => f.code === "action_file_undeclared_identifier"));
    assert.ok(report.findings.some((f) => f.detail.includes("travelToFarm")));
  });
});

test("red-proof: unwired smoke test absent from package.json triggers smoke_test_unwired_in_package_scripts", () => {
  withSyntheticRoot({ runnerCode: CLEAN_RUNNER, testCode: CLEAN_TEST, scripts: {} }, (root) => {
    const report = evaluateActionTestContracts({ root });
    assert.equal(report.blocked, false);
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].code, "smoke_test_unwired_in_package_scripts");
  });
});

test("red-proof: mock bridge client omitting catalogRegistrations triggers smoke_test_mock_missing_catalog_registrations", () => {
  const brokenMockTest = `
import { runTill } from "./run-stardew-native-local-player-till-soil-smoke.mjs";
const client = {
  state: { snapshot: null },
  execute: async () => ({ state: "succeeded" }),
};
export const out = runTill(client);
`;
  const negativeRegistrationTest = `
import { runTill } from "./run-stardew-native-local-player-till-soil-smoke.mjs";
const client = {
  state: { snapshot: null },
  execute: async () => { throw new Error("native_catalog_registrations_missing"); },
};
export const out = runTill(client);
`;
  withSyntheticRoot({ runnerCode: CLEAN_RUNNER, testCode: brokenMockTest }, (root) => {
    const report = evaluateActionTestContracts({ root });
    assert.equal(report.blocked, false);
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].code, "smoke_test_mock_missing_catalog_registrations");
  });
  withSyntheticRoot({ runnerCode: CLEAN_RUNNER, testCode: negativeRegistrationTest }, (root) => {
    const report = evaluateActionTestContracts({ root });
    assert.equal(report.blocked, false);
    assert.deepEqual(report.findings, []);
  });
});

test("blocked closed (exit 2) when action surface is missing or AST is unparseable", () => {
  withSyntheticRoot({ runnerCode: CLEAN_RUNNER, testCode: CLEAN_TEST, includeSurface: false }, (root) => {
    const res = spawnSync(process.execPath, [GATE_SCRIPT, "--root", root], {
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(res.status, 2);
    assert.match(res.stdout, /missing_action_surface/u);
  });
  withSyntheticRoot({ runnerCode: "export function broken( { }", testCode: CLEAN_TEST }, (root) => {
    const report = evaluateActionTestContracts({ root });
    assert.equal(report.blocked, true);
    assert.match(report.reason, /unparsed_ast_files/u);
  });
});
