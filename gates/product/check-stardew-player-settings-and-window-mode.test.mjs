// red-proof: inject dropping `windowMode` from `writeMergingForeignKeys` -> `settings_field_dropped_in_store_write:windowMode`; dropping `windowMode` from coordinator `updatePlayerSettings` -> `settings_field_dropped_in_coordinator:windowMode`; dropping `WindowMode` from composer `aiClientConfig` -> `settings_projection_dropped_in_composer:WindowMode`; dropping `"background"` from C# `NormalizeMode` -> `window_mode_missing_in_mod:background`; drifting `STARDEW_WINDOW_MODES` in `dialogue-web` -> `window_mode_drift_in_client:background`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateSettingsAndWindowMode } from "./check-stardew-player-settings-and-window-mode.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GATE_CLI = join(REPO, "gates", "product", "check-stardew-player-settings-and-window-mode.mjs");

const FIXTURE_FILES = [
  "contracts/live-run-window-modes.v1.json",
  "host/src/game-browser-contract/index.ts",
  "host/src/games/stardew/stardew-player-settings.ts",
  "host/src/games/stardew/stardew-mod-action-policy-projection.ts",
  "host/src/stardew-production-lifecycle-coordinator.internal.ts",
  "host/src/games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.ts",
  "dialogue-web/src/composed-reference-game-browser-api.ts",
  "dialogue-web/src/components/GamePlayerSettings.tsx",
  "integrations/stardew/WindowModeManagement.cs",
  "integrations/stardew/src/Core/Generated/LiveRunWindowModes.generated.cs",
];

function createCopiedTree(label) {
  const root = mkdtempSync(join(tmpdir(), `settings-wm-gate-${label}-`));
  for (const rel of FIXTURE_FILES) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(REPO, rel), dest);
  }
  return root;
}

test("settings and window-mode single-authority gate passes on the repository tree", () => {
  const result = evaluateSettingsAndWindowMode(REPO);
  assert.equal(result.status, "passed", `unexpected findings: ${result.findings.join(", ")}`);
  assert.ok(result.examined > 0);
  assert.deepEqual(result.findings, []);
});

test("red proof: dropping windowMode persistence in writeMergingForeignKeys fails by name", () => {
  const root = createCopiedTree("store-drop");
  try {
    const storePath = join(root, "host/src/games/stardew/stardew-player-settings.ts");
    const mutated = readFileSync(storePath, "utf8").replace(
      "...(next.windowMode === undefined ? {} : { windowMode: next.windowMode }),",
      "",
    );
    writeFileSync(storePath, mutated);
    const result = evaluateSettingsAndWindowMode(root);
    assert.equal(result.status, "failed");
    assert.ok(
      result.findings.includes("settings_field_dropped_in_store_write:windowMode"),
      `expected store write finding, got: ${result.findings.join(", ")}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("red proof: dropping windowMode forwarding in coordinator updatePlayerSettings fails by name", () => {
  const root = createCopiedTree("coord-drop");
  try {
    const coordPath = join(root, "host/src/stardew-production-lifecycle-coordinator.internal.ts");
    const mutated = readFileSync(coordPath, "utf8").replace(
      "...(command.windowMode === undefined ? {} : { windowMode: command.windowMode }),",
      "",
    );
    writeFileSync(coordPath, mutated);
    const result = evaluateSettingsAndWindowMode(root);
    assert.equal(result.status, "failed");
    assert.ok(
      result.findings.includes("settings_field_dropped_in_coordinator:windowMode"),
      `expected coordinator finding, got: ${result.findings.join(", ")}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("red proof: dropping WindowMode from staged composer aiClientConfig fails by name", () => {
  const root = createCopiedTree("composer-drop");
  try {
    const composerPath = join(
      root,
      "host/src/games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.ts",
    );
    const mutated = readFileSync(composerPath, "utf8").replace("WindowMode: actionPolicy.WindowMode,", "");
    writeFileSync(composerPath, mutated);
    const result = evaluateSettingsAndWindowMode(root);
    assert.equal(result.status, "failed");
    assert.ok(
      result.findings.includes("settings_projection_dropped_in_composer:WindowMode"),
      `expected composer finding, got: ${result.findings.join(", ")}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("red proof: dropping background from C# NormalizeMode fails by name", () => {
  const root = createCopiedTree("mod-drop");
  try {
    const modPath = join(root, "integrations/stardew/src/Core/Generated/LiveRunWindowModes.generated.cs");
    const mutated = readFileSync(modPath, "utf8")
      .replace('        "background",\n', "")
      .replace('        "background",\r\n', "");
    writeFileSync(modPath, mutated);
    const result = evaluateSettingsAndWindowMode(root);
    assert.equal(result.status, "failed");
    assert.ok(
      result.findings.includes("window_mode_missing_in_mod:background"),
      `expected mod finding, got: ${result.findings.join(", ")}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("red proof: browser client STARDEW_WINDOW_MODES drift fails by name", () => {
  const root = createCopiedTree("client-drift");
  try {
    const clientPath = join(root, "dialogue-web/src/composed-reference-game-browser-api.ts");
    const mutated = readFileSync(clientPath, "utf8").replace(
      '["visible", "minimized", "hidden", "background"]',
      '["visible", "minimized", "hidden"]',
    );
    writeFileSync(clientPath, mutated);
    const result = evaluateSettingsAndWindowMode(root);
    assert.equal(result.status, "failed");
    assert.ok(
      result.findings.includes("window_mode_drift_in_client:background"),
      `expected client drift finding, got: ${result.findings.join(", ")}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("zero population blocks rather than returning a vacuous pass", () => {
  const emptyRoot = mkdtempSync(join(tmpdir(), "settings-wm-gate-empty-"));
  try {
    const result = evaluateSettingsAndWindowMode(emptyRoot);
    assert.equal(result.status, "blocked");
    assert.equal(result.examined, 0);
  } finally {
    rmSync(emptyRoot, { recursive: true, force: true });
  }
});

test("gate CLI exits 0 cleanly on the repository tree", () => {
  const run = spawnSync(process.execPath, [GATE_CLI, "--json"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.equal(parsed.status, "passed");
  assert.ok(parsed.examined > 0);
});
