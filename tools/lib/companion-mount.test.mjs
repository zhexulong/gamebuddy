import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readGameSurfaceMount } from "./companion-mount.mjs";

function runWithManifests(manifests) {
  const root = mkdtempSync(join(tmpdir(), "gb-mount-"));
  for (const [index, mounted] of manifests.entries()) {
    const session = join(root, "runtime-root", "contexts", `context-${String(index)}`, "surface-sessions", `game-${String(index)}`);
    mkdirSync(session, { recursive: true });
    writeFileSync(join(session, "companion-run-manifest.json"), JSON.stringify({ mountedTools: mounted }), "utf8");
  }
  return root;
}

test("a game surface offered every plan tool reads as mounted", () => {
  const root = runWithManifests([["stardew_observe", "stardew_plan_work", "stardew_plan_shape", "stardew_action_program_status"]]);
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
  assert.deepEqual(reading.missing, ["stardew_plan_work", "stardew_plan_shape", "stardew_action_program_status"]);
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
  const root = mkdtempSync(join(tmpdir(), "gb-mount-empty-"));
  const reading = readGameSurfaceMount(root);
  assert.equal(reading.state, "not_measured");
  assert.equal(reading.reason, "no_game_surface_manifest");
});
