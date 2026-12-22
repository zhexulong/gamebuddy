import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { readGameSurfaceMount, enforceBodyProgramMount } from "./companion-mount.mjs";

const testRoots = [];
after(() => {
  for (const root of testRoots) rmSync(root, { recursive: true, force: true });
});

function scratchRoot(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  testRoots.push(root);
  return root;
}

function runWithManifests(manifests) {
  const root = scratchRoot("gb-mount-");
  for (const [index, mounted] of manifests.entries()) {
    const session = join(
      root,
      "runtime-root",
      "contexts",
      `context-${String(index)}`,
      "surface-sessions",
      `game-${String(index)}`,
    );
    mkdirSync(session, { recursive: true });
    writeFileSync(join(session, "companion-run-manifest.json"), JSON.stringify({ mountedTools: mounted }), "utf8");
  }
  return root;
}

test("a game surface offered every plan tool reads as mounted", () => {
  const root = runWithManifests([["stardew_observe", "stardew_plan_work", "stardew_plan_shape"]]);
  const reading = readGameSurfaceMount(root);
  assert.equal(reading.state, "mounted");
  assert.deepEqual(reading.missing, []);
});

test("a game surface without the plan family names the tools it was never offered", () => {
  // THE SHAPE MEASURED 2026-12-05 (runs 36da8f64 .. d8a6f062): 23 tools, no plan family. The harness reported "she chose
  // not to plan" for two days; the manifest says she was never offered the tool.
  const root = runWithManifests([["stardew_observe", "stardew_express_emote", "stardew_face_direction"]]);
  const reading = readGameSurfaceMount(root);
  assert.equal(reading.state, "unmounted");
  assert.deepEqual(reading.missing, ["stardew_plan_work", "stardew_plan_shape"]);
});

test("the last game session is the one that describes this run", () => {
  const root = runWithManifests([
    ["stardew_plan_work", "stardew_plan_shape", "stardew_action_program_status"],
    ["stardew_observe"],
  ]);
  const reading = readGameSurfaceMount(root);
  assert.equal(reading.state, "unmounted", "an earlier day's manifest must not vouch for this one");
  assert.equal(reading.sessions, 2);
});

test("a run that kept no manifest says so instead of publishing a zero", () => {
  const root = scratchRoot("gb-mount-empty-");
  const reading = readGameSurfaceMount(root);
  assert.equal(reading.state, "not_measured");
  assert.equal(reading.reason, "no_game_surface_manifest");
});

test("the run stops on a surface that was never offered a plan tool, and names it", () => {
  // THE HARNESS FAILURE, NOT HER CHOICE: with the plan family missing the run must end here. `d8a6f062` is the historical
  // red proof - 23 tools, two days of `express_emote`, and a report that read it as her choosing not to work.
  const root = runWithManifests([["stardew_observe", "stardew_express_emote"]]);
  const traced = [];
  assert.throws(
    () =>
      enforceBodyProgramMount({
        traceDir: join(root, "trace"),
        at: () => 1,
        timeline: (payload) => traced.push(payload),
      }),
    /body_program_mount_failed:plan_family_missing:stardew_plan_work,stardew_plan_shape/u,
  );
  assert.equal(traced.length, 1, "the decision is published before the run ends, so the artifact says why");
  assert.equal(traced[0].payload.state, "unmounted");
});

test("a fitted surface runs, and a run with no manifest yet is not failed", () => {
  const fitted = runWithManifests([["stardew_observe", "stardew_plan_work", "stardew_plan_shape"]]);
  assert.doesNotThrow(() =>
    enforceBodyProgramMount({ traceDir: join(fitted, "trace"), at: () => 1, timeline: () => {} }),
  );
  const empty = scratchRoot("gb-mount-none-");
  assert.doesNotThrow(
    () => enforceBodyProgramMount({ traceDir: join(empty, "trace"), at: () => 1, timeline: () => {} }),
    "a session that has not opened yet is not_measured, and not_measured must never fail a run",
  );
});
