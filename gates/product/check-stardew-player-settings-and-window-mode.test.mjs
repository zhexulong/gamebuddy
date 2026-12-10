// red-proof: inject a dropped store write -> `settings_field_dropped_in_store_write:windowMode`; a dropped forward -> `settings_field_dropped_in_coordinator:windowMode`; a dropped staged key -> `settings_projection_dropped_in_composer:WindowMode`; a mode the Mod cannot implement -> `window_mode_missing_in_mod:background`; a hide without the instance guard -> `window_mode_hide_guard_missing`; a default that is not the product's -> `window_mode_default_not_background:visible`
// names - a dropped settings field, a player mode the Mod cannot implement, a re-declared vocabulary, a lost instance
// guard, a promise with no carrier, a default that is not the product's. The copy is real source, so the mechanism is
// the gate's own and not a mock of it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateSettingsAndWindowMode } from "./check-stardew-player-settings-and-window-mode.mjs";
import { replaceAnchor } from "../../tools/lib/source-injection.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GATE_CLI = join(REPO, "gates", "product", "check-stardew-player-settings-and-window-mode.mjs");

const FIXTURE_FILES = [
  "contracts/live-run-window-modes.v1.json",
  "contracts/stardew-player-window-modes.v1.json",
  "host/src/stardew-player-window-modes.generated.ts",
  "dialogue-web/src/stardew-player-window-modes.generated.ts",
  "host/src/game-browser-contract/index.ts",
  "host/src/games/stardew/stardew-player-settings.ts",
  "host/src/games/stardew/stardew-mod-action-policy-projection.ts",
  "host/src/composition/stardew/stardew-production-lifecycle-coordinator.internal.ts",
  "host/src/games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.ts",
  "dialogue-web/src/composed-reference-game-browser-api.ts",
  "dialogue-web/src/components/GamePlayerSettings.tsx",
  "dialogue-web/src/i18n.ts",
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

/**
 * Runs one named mutation over a fresh copy and hands back the finding codes.
 *
 * The edit goes through `replaceAnchor`, which matches the anchor with any whitespace between its tokens and throws when
 * it matches nothing or matches twice. Both halves matter here: an exact-string anchor made this proof depend on how
 * `i18n.ts` happened to be wrapped (measured 2026-12-07), and a silently-missed anchor would search the unchanged tree and
 * read its green verdict as a pass.
 */
function findingsAfter(label, relPath, find, replace, options = {}) {
  const root = createCopiedTree(label);
  try {
    const path = join(root, relPath);
    writeFileSync(
      path,
      replaceAnchor({ text: readFileSync(path, "utf8"), find, replace, label: `${label} in ${relPath}`, ...options }),
    );
    return evaluateSettingsAndWindowMode(root).findings;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("settings and window-mode single-authority gate passes on the repository tree", () => {
  const result = evaluateSettingsAndWindowMode(REPO);
  assert.equal(result.status, "passed", `unexpected findings: ${result.findings.join(", ")}`);
  assert.ok(result.examined > 0);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.playerWindowModes, ["background", "visible"]);
  assert.equal(result.appliesToRunningGame.windowMode, "next_world_load");
});

test("red proof: dropping windowMode persistence in writeMergingForeignKeys fails by name", () => {
  const findings = findingsAfter(
    "store-drop",
    "host/src/games/stardew/stardew-player-settings.ts",
    "      windowMode: next.windowMode,\n",
    "",
  );
  assert.ok(
    findings.includes("settings_field_dropped_in_store_write:windowMode"),
    `expected store write finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: dropping windowMode forwarding in coordinator updatePlayerSettings fails by name", () => {
  const findings = findingsAfter(
    "coord-drop",
    "host/src/composition/stardew/stardew-production-lifecycle-coordinator.internal.ts",
    "...(command.windowMode === undefined ? {} : { windowMode: command.windowMode }),",
    "",
  );
  assert.ok(
    findings.includes("settings_field_dropped_in_coordinator:windowMode"),
    `expected coordinator finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: dropping WindowMode from staged composer aiClientConfig fails by name", () => {
  const findings = findingsAfter(
    "composer-drop",
    "host/src/games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.ts",
    "WindowMode: actionPolicy.WindowMode,",
    "",
  );
  assert.ok(
    findings.includes("settings_projection_dropped_in_composer:WindowMode"),
    `expected composer finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: a Mod that cannot implement a player's mode fails by name", () => {
  const findings = findingsAfter(
    "mod-drop",
    "integrations/stardew/src/Core/Generated/LiveRunWindowModes.generated.cs",
    '        "background",\n',
    "",
  );
  assert.ok(
    findings.includes("window_mode_missing_in_mod:background"),
    `expected mod finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: a player mode the Mod does not implement fails by name", () => {
  const root = createCopiedTree("player-extra");
  try {
    // The contract AND both of its generated outputs move together, so the only rule left to catch it is the one that
    // compares the player vocabulary against the modes the Mod's own generated declaration implements.
    for (const [rel, from, to] of [
      [
        "contracts/stardew-player-window-modes.v1.json",
        '"members": ["background", "visible"],',
        '"members": ["background", "visible", "headless"],',
      ],
      [
        "host/src/stardew-player-window-modes.generated.ts",
        '["background", "visible"]',
        '["background", "visible", "headless"]',
      ],
      [
        "dialogue-web/src/stardew-player-window-modes.generated.ts",
        '["background", "visible"]',
        '["background", "visible", "headless"]',
      ],
    ]) {
      const path = join(root, rel);
      const before = readFileSync(path, "utf8");
      assert.ok(before.includes(from), `the player-extra red proof must match real source in ${rel}`);
      writeFileSync(path, before.replaceAll(from, to));
    }
    const findings = evaluateSettingsAndWindowMode(root).findings;
    assert.ok(
      findings.includes("window_mode_not_implemented_by_mod:headless"),
      `expected an unimplemented-mode finding, got: ${findings.join(", ")}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("red proof: hand-copying the vocabulary into the Host contract fails by name", () => {
  const findings = findingsAfter(
    "host-redeclare",
    "host/src/game-browser-contract/index.ts",
    "export { STARDEW_PLAYER_WINDOW_MODES, type StardewPlayerWindowMode };",
    'export const STARDEW_PLAYER_WINDOW_MODES = ["background", "visible"] as const;\nexport type StardewPlayerWindowMode = "background" | "visible";',
  );
  assert.ok(
    findings.includes("window_mode_redeclared:host/src/game-browser-contract/index.ts"),
    `expected redeclaration finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: a generated output that drifts from its contract fails by name", () => {
  const findings = findingsAfter(
    "output-drift",
    "dialogue-web/src/stardew-player-window-modes.generated.ts",
    '["background", "visible"]',
    '["background", "visible", "headless"]',
  );
  assert.ok(
    findings.some((finding) => finding.startsWith("window_mode_output_drift:")),
    `expected output drift finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: a settings surface with no label for a mode fails by name", () => {
  const findings = findingsAfter(
    "label-missing",
    "dialogue-web/src/components/GamePlayerSettings.tsx",
    "    visible: labels.gameSettingsWindowModeVisible,\n",
    "",
  );
  assert.ok(
    findings.includes("window_mode_label_missing:visible"),
    `expected label finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: the Mod hiding a window without the instance guard fails by name", () => {
  const findings = findingsAfter(
    "hide-guard",
    "integrations/stardew/WindowModeManagement.cs",
    "        return command == Win32WindowInterop.SW_HIDE && IsHumanPlayerInstance(gameInstanceCount, isMainInstance)",
    "        return command == Win32WindowInterop.SW_HIDE && gameInstanceCount > 1",
  );
  assert.ok(
    findings.includes("window_mode_hide_guard_missing"),
    `expected hide guard finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: two spellings of 'the human's own window' fail by name", () => {
  const findings = findingsAfter(
    "guard-two-spellings",
    "integrations/stardew/WindowModeManagement.cs",
    "        return ShouldSkipRender(mode) && !IsHumanPlayerInstance(gameInstanceCount, isMainInstance);",
    "        return ShouldSkipRender(mode) && (gameInstanceCount <= 1 || !isMainInstance);",
  );
  assert.ok(
    findings.includes("window_mode_guard_is_two_spellings"),
    `expected two-spellings finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: resolving the live window command without the instance guard fails by name", () => {
  // BOTH resolve sites: the property is "every place that resolves the command keeps the instance guard", so the injection
  // is the whole spelling, not one occurrence of it.
  const findings = findingsAfter(
    "guard-unused",
    "integrations/stardew/WindowModeManagement.cs",
    "        int cmd = ResolveWindowCommandForCurrentInstance(mode);",
    "        int cmd = ResolveWindowCommand(mode);",
    { all: true },
  );
  assert.ok(
    findings.includes("window_mode_instance_guard_unused"),
    `expected unused-guard finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: promising a live change the frame does not carry fails by name", () => {
  const findings = findingsAfter(
    "live-promise",
    "host/src/game-browser-contract/index.ts",
    '    windowMode: Type.Literal("next_world_load"),',
    '    windowMode: Type.Literal("within_seconds"),',
  );
  assert.ok(
    findings.some((finding) => finding.startsWith("window_mode_applies_disagrees:")),
    `expected applies disagreement, got: ${findings.join(", ")}`,
  );
});

test("red proof: copy that promises a live change beside a next-load field fails by name", () => {
  const findings = findingsAfter(
    "copy-live",
    "dialogue-web/src/i18n.ts",
    '  gameSettingsWindowModeHint: "How her own game window behaves. A change takes effect the next time the world loads.",',
    '  gameSettingsWindowModeHint: "How her own game window behaves. A change lands within seconds, even while the game is running.",',
  );
  assert.ok(
    findings.includes("window_mode_copy_promises_a_live_change"),
    `expected live-promise copy finding, got: ${findings.join(", ")}`,
  );
});

test("red proof: a default that is not the product's fails by name", () => {
  const findings = findingsAfter(
    "default-drift",
    "host/src/games/stardew/stardew-player-settings.ts",
    'export const DEFAULT_STARDEW_PLAYER_WINDOW_MODE: StardewPlayerWindowMode = "background";',
    'export const DEFAULT_STARDEW_PLAYER_WINDOW_MODE: StardewPlayerWindowMode = "visible";',
  );
  assert.ok(
    findings.includes("window_mode_default_not_background:visible"),
    `expected default finding, got: ${findings.join(", ")}`,
  );
});

test("zero population blocks rather than returning a vacuous pass", () => {
  const emptyRoot = mkdtempSync(join(tmpdir(), "settings-wm-gate-empty-"));
  try {
    const result = evaluateSettingsAndWindowMode(emptyRoot);
    assert.equal(result.status, "blocked");
    assert.equal(result.examined, 0);
    assert.equal(result.reason.startsWith("missing_source_files:"), true);
    const run = spawnSync(process.execPath, [GATE_CLI], { encoding: "utf8", cwd: emptyRoot });
    assert.equal(run.status, 0, "the CLI reads the repository it lives in, not its working directory");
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
