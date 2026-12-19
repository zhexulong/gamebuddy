/**
 * The action-gate route population contract: every execution action in the generated action surface resolves through
 * the one route resolver to an existing contract or runner artifact, with no dangling retired runner.
 *
 * red-proof: before the chest migration the deleted chest-store/chest-retrieve runners proved that a row naming a
 * runner file could outlive the file; the resolver's `runner_absent` refusal and this population gate name it.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CONTRACT_ROUTE, RUNNER_ROUTE, resolveStardewActionGateRoute } from "./lib/stardew-action-gate-route.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SURFACE_PATH = join(
  ROOT,
  "integrations",
  "stardew",
  "action-development",
  "contracts",
  "generated",
  "action-surface.v1.json",
);

test("every execution action resolves to an existing contract or runner, with no dangling gate", () => {
  const surface = JSON.parse(readFileSync(SURFACE_PATH, "utf8"));
  const execution = surface.actions.filter((action) => action.kind === "execution");
  assert.equal(execution.length, 104, `execution surface population changed: examined ${execution.length}`);
  const counts = { contract: 0, runner: 0, none: 0 };
  const problems = [];
  for (const action of execution) {
    const route = resolveStardewActionGateRoute(action.actionId);
    if (route.problem !== null) {
      problems.push(`${action.actionId}:${route.problem.code}:${route.problem.detail ?? ""}`);
      counts.none += 1;
      continue;
    }
    if (route.route === CONTRACT_ROUTE) {
      counts.contract += 1;
      assert.ok(existsSync(join(ROOT, route.gate)), `${action.actionId}: contract missing: ${route.gate}`);
      continue;
    }
    if (route.route === RUNNER_ROUTE) {
      counts.runner += 1;
      assert.ok(existsSync(join(ROOT, route.executes)), `${action.actionId}: runner missing: ${route.executes}`);
      continue;
    }
    problems.push(`${action.actionId}:unknown_route:${String(route.route)}`);
    counts.none += 1;
  }
  assert.deepEqual(problems, []);
  assert.equal(counts.none, 0);
  assert.equal(counts.contract + counts.runner, execution.length);
  console.log(
    `examined ${execution.length} execution actions · contract ${counts.contract} · runner ${counts.runner} · unresolved ${counts.none}`,
  );
});

test("chest_store and chest_retrieve resolve to their program contracts, not retired runners", () => {
  for (const actionId of ["chest_store", "chest_retrieve"]) {
    const route = resolveStardewActionGateRoute(actionId);
    assert.equal(route.problem, null, `${actionId} must resolve`);
    assert.equal(route.route, CONTRACT_ROUTE);
    assert.equal(route.gate, `contracts/smoke/${actionId}.json`);
  }
});
