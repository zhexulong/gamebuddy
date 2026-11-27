#!/usr/bin/env node
/**
 * Cross-layer single-authority & end-to-end consumption gate for Stardew
 * WindowMode and Player Settings.
 *
 * WHY THIS EXISTS (measured 2026-11-27). While wiring `WindowMode = "background"`
 * headless skip-render, `StardewPlayerSettingsStore.update()` accepted `windowMode`
 * and `deniedActions` in its type, update validator, and read projection — yet
 * `writeMergingForeignKeys()` omitted writing both fields to disk and `update()`'s
 * readback check omitted them; `coordinator.updatePlayerSettings()` also dropped
 * forwarding `windowMode`/`deniedActions`; and `stageAiClientProfile()` omitted
 * `WindowMode` from the staged `ai-client/Mods/GameBuddy/config.json`. Meanwhile
 * the 4-state UI window-mode vocabulary and 5-state live-run vocabulary were
 * manually copied across Host, browser components, C# Mod, and 6 tools scripts.
 *
 * red-proof: inject  (1) dropping `windowMode` from `writeMergingForeignKeys` ->
 *   `settings_field_dropped_in_store_write:windowMode`; (2) dropping `windowMode`
 *   from coordinator `updatePlayerSettings` -> `settings_field_dropped_in_coordinator:windowMode`;
 *   (3) dropping `WindowMode` from composer `aiClientConfig` ->
 *   `settings_projection_dropped_in_composer:WindowMode`; (4) dropping `"background"`
 *   from C# `NormalizeMode` -> `window_mode_missing_in_mod:background`; (5) drifting
 *   `STARDEW_WINDOW_MODES` in `dialogue-web` -> `window_mode_drift_in_client:background`;
 *   (6) empty root -> exit 2 (`blocked`). (gates/product/check-stardew-player-settings-and-window-mode.test.mjs)
 */

// source-invariant: Cross-language C# WindowMode and TypeScript PlayerSettings persistence/composer
//   seams span .NET and Node with no shared compiler; every accepted contract field and window
//   mode must remain accounted for across C# Mod, Host contract/store/coordinator/composer,
//   browser client, and live-run tools.
// source-expiry: when Stardew settings and window modes are generated into all targets (.NET + TS + MJS)
//   from a single cross-language contract and every persistence/composer layer binds generated DTOs.

export const gateDeclaration = {
  id: "check-stardew-player-settings-and-window-mode",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const PATHS = Object.freeze({
  liveRunContract: "contracts/live-run-window-modes.v1.json",
  gameContract: "host/src/game-browser-contract/index.ts",
  playerSettingsStore: "host/src/games/stardew/stardew-player-settings.ts",
  actionPolicyProjection: "host/src/games/stardew/stardew-mod-action-policy-projection.ts",
  coordinator: "host/src/stardew-production-lifecycle-coordinator.internal.ts",
  composer: "host/src/games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.ts",
  browserApi: "dialogue-web/src/composed-reference-game-browser-api.ts",
  browserSettingsPanel: "dialogue-web/src/components/GamePlayerSettings.tsx",
  modWindowMode: "integrations/stardew/WindowModeManagement.cs",
  modWindowModeGenerated: "integrations/stardew/src/Core/Generated/LiveRunWindowModes.generated.cs",
});

const ENVELOPE_COMMAND_FIELDS = new Set(["apiVersion", "expectedRevision"]);

function stripComments(source) {
  const parts = [];
  let plain = 0;
  for (let i = 0; i < source.length; ) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i += 1;
      while (i < source.length && source[i] !== ch) {
        if (source[i] === "\\") i += 1;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      parts.push(source.slice(plain, i));
      const close = source.indexOf("\n", i);
      i = close < 0 ? source.length : close;
      plain = i;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      parts.push(source.slice(plain, i));
      const close = source.indexOf("*/", i + 2);
      i = close < 0 ? source.length : close + 2;
      plain = i;
      continue;
    }
    i += 1;
  }
  parts.push(source.slice(plain));
  return parts.join("");
}

function readOptional(root, relPath) {
  const fullPath = join(root, relPath);
  if (!existsSync(fullPath)) return null;
  return readFileSync(fullPath, "utf8");
}

function extractBraceBlock(rawSource, anchorRegex) {
  const source = stripComments(rawSource);
  const match = anchorRegex.exec(source);
  if (!match) return null;
  const openBrace = source.indexOf("{", match.index + match[0].length - 1);
  if (openBrace < 0) return null;
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      i += 1;
      while (i < source.length && source[i] !== q) {
        if (source[i] === "\\") i += 1;
        i += 1;
      }
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(openBrace, i + 1);
    }
  }
  return null;
}

function extractStringArray(source, name) {
  const pattern = new RegExp(
    `(?:export\\s+)?const\\s+${name}\\s*(?::[^=]+)?=\\s*(?:Object\\.freeze\\s*\\(\\s*)?\\[([^\\]]*)\\]`,
    "u",
  );
  const match = pattern.exec(stripComments(source));
  if (!match) return null;
  return [...match[1].matchAll(/"([^"]+)"/gu)].map((m) => m[1]);
}

function extractStrictObjectKeys(source, schemaName) {
  const anchor = new RegExp(`export\\s+const\\s+${schemaName}\\s*=\\s*strictObject\\s*\\(\\s*\\{`, "u");
  const block = extractBraceBlock(source, anchor);
  if (!block) return null;
  const clean = stripComments(block);
  const keys = [];
  let depth = 0;
  for (const line of clean.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (depth === 1) {
      const prop = /^([A-Za-z_$][\w$]*)\s*:/u.exec(trimmed);
      if (prop) keys.push(prop[1]);
    }
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"' || ch === "'" || ch === "`") {
        const q = ch;
        i += 1;
        while (i < line.length && line[i] !== q) {
          if (line[i] === "\\") i += 1;
          i += 1;
        }
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
  }
  return keys;
}

function toModConfigKey(field) {
  return field[0].toUpperCase() + field.slice(1);
}

export function evaluateSettingsAndWindowMode(root = REPO_ROOT) {
  const findings = [];
  const missing = [];
  const files = {};
  for (const [key, relPath] of Object.entries(PATHS)) {
    const text = readOptional(root, relPath);
    if (text === null) missing.push(relPath);
    else files[key] = text;
  }

  if (missing.length > 0) {
    return {
      gate: "stardew-player-settings-and-window-mode",
      status: "blocked",
      reason: `missing_source_files:${missing.join(",")}`,
      examined: 0,
      windowModesExamined: 0,
      settingsFieldsExamined: 0,
      findings,
    };
  }

  // 1. Live-run modes (contract) vs UI modes vs C# Mod vs Browser client
  let liveRunModes;
  try {
    liveRunModes = JSON.parse(files.liveRunContract).members;
  } catch {
    liveRunModes = null;
  }
  const uiModesContract = extractStringArray(files.gameContract, "STARDEW_WINDOW_MODES");
  const uiModesClient = extractStringArray(files.browserApi, "STARDEW_WINDOW_MODES");

  if (!Array.isArray(liveRunModes) || liveRunModes.length === 0 || !uiModesContract || !uiModesClient) {
    return {
      gate: "stardew-player-settings-and-window-mode",
      status: "blocked",
      reason: "window_mode_declarations_unreadable",
      examined: 0,
      windowModesExamined: 0,
      settingsFieldsExamined: 0,
      findings,
    };
  }

  for (const mode of uiModesContract) {
    if (!liveRunModes.includes(mode)) {
      findings.push(`window_mode_not_in_live_run:${mode}`);
    }
  }
  const contractUiSet = new Set(uiModesContract);
  const clientUiSet = new Set(uiModesClient);
  for (const mode of contractUiSet) {
    if (!clientUiSet.has(mode)) findings.push(`window_mode_drift_in_client:${mode}`);
  }
  for (const mode of clientUiSet) {
    if (!contractUiSet.has(mode)) findings.push(`window_mode_extra_in_client:${mode}`);
  }

  // Ensure GamePlayerSettings.tsx consumes STARDEW_WINDOW_MODES instead of re-declaring an array
  if (extractStringArray(files.browserSettingsPanel, "WINDOW_MODE_KEYS") !== null) {
    findings.push(
      "window_mode_duplicate_declaration:dialogue-web/src/components/GamePlayerSettings.tsx:WINDOW_MODE_KEYS",
    );
  }
  if (extractStringArray(files.playerSettingsStore, "WINDOW_MODES") !== null) {
    findings.push("window_mode_duplicate_declaration:host/src/games/stardew/stardew-player-settings.ts:WINDOW_MODES");
  }

  // C# Mod NormalizeMode must explicitly delegate to LiveRunWindowModes containing every mode in liveRunModes
  const normalizeBlock = extractBraceBlock(files.modWindowMode, /\bNormalizeMode\s*\([^)]*\)\s*\{/u);
  if (!normalizeBlock) {
    findings.push("window_mode_mod_normalizer_missing");
  } else {
    const cleanModNorm = stripComments(normalizeBlock);
    const delegatesToGenerated = cleanModNorm.includes("LiveRunWindowModes.Contains(");
    const cleanModSource = delegatesToGenerated ? stripComments(files.modWindowModeGenerated) : cleanModNorm;
    for (const mode of liveRunModes) {
      if (!cleanModSource.includes(`"${mode}"`)) {
        findings.push(`window_mode_missing_in_mod:${mode}`);
      }
    }
  }

  // 2. Settings command schema fields <-> Store write/readback <-> Coordinator forward <-> Composer config.json
  const commandKeys = extractStrictObjectKeys(files.gameContract, "StardewPlayerSettingsCommandV1Schema");
  if (!commandKeys || commandKeys.length === 0) {
    return {
      gate: "stardew-player-settings-and-window-mode",
      status: "blocked",
      reason: "settings_command_schema_unreadable",
      examined: 0,
      windowModesExamined: 0,
      settingsFieldsExamined: 0,
      findings,
    };
  }
  const playerSettingFields = commandKeys.filter((k) => !ENVELOPE_COMMAND_FIELDS.has(k));

  const storeUpdateBlock = extractBraceBlock(files.playerSettingsStore, /async\s+update\s*\(/u);
  const storeWriteBlock = extractBraceBlock(files.playerSettingsStore, /writeMergingForeignKeys\s*\(/u);
  const storeProjectBlock = extractBraceBlock(files.playerSettingsStore, /function\s+project\s*\(/u);
  const coordinatorUpdateBlock = stripComments(
    files.coordinator.slice(
      Math.max(0, files.coordinator.indexOf("const updatePlayerSettings")),
      Math.max(0, files.coordinator.indexOf("const activationOwner")),
    ),
  );
  const composerAiConfigStart = files.composer.indexOf("const aiClientConfig = JSON.stringify(");
  const composerAiConfigEnd = files.composer.indexOf("await writeManagedFile(", Math.max(0, composerAiConfigStart));
  const composerAiConfigBlock =
    composerAiConfigStart >= 0 && composerAiConfigEnd > composerAiConfigStart
      ? stripComments(files.composer.slice(composerAiConfigStart, composerAiConfigEnd))
      : "";
  const policyProjectionBlock = extractBraceBlock(
    files.actionPolicyProjection,
    /export\s+function\s+projectStardewModActionPolicy\s*\(/u,
  );

  for (const field of playerSettingFields) {
    if (!storeWriteBlock || !stripComments(storeWriteBlock).includes(`next.${field}`)) {
      findings.push(`settings_field_dropped_in_store_write:${field}`);
    }
    if (!storeUpdateBlock || !stripComments(storeUpdateBlock).includes(`readBack.${field}`)) {
      findings.push(`settings_field_unchecked_in_store_readback:${field}`);
    }
    if (!storeProjectBlock || !stripComments(storeProjectBlock).includes(`value.${field}`)) {
      findings.push(`settings_field_dropped_in_store_project:${field}`);
    }
    if (!coordinatorUpdateBlock.includes(`command.${field}`)) {
      findings.push(`settings_field_dropped_in_coordinator:${field}`);
    }
    const configKey = toModConfigKey(field);
    if (!policyProjectionBlock || !stripComments(policyProjectionBlock).includes(configKey)) {
      findings.push(`settings_projection_missing_in_policy_mapper:${configKey}`);
    }
    if (
      !composerAiConfigBlock.includes(`${configKey}:`) ||
      !composerAiConfigBlock.includes(`actionPolicy.${configKey}`)
    ) {
      findings.push(`settings_projection_dropped_in_composer:${configKey}`);
    }
  }

  const windowModesExamined = liveRunModes.length + uiModesContract.length + uiModesClient.length;
  const settingsFieldsExamined = playerSettingFields.length;
  const examined = windowModesExamined + settingsFieldsExamined;
  if (examined === 0) {
    return {
      gate: "stardew-player-settings-and-window-mode",
      status: "blocked",
      reason: "zero_population",
      examined: 0,
      windowModesExamined: 0,
      settingsFieldsExamined: 0,
      findings,
    };
  }

  return {
    gate: "stardew-player-settings-and-window-mode",
    status: findings.length === 0 ? "passed" : "failed",
    examined,
    windowModesExamined,
    settingsFieldsExamined,
    fields: playerSettingFields,
    findings,
  };
}

/**
 * The per-rule verdict `check-harness-conformance` reads.
 *
 * The rules are this gate's own finding prefixes, so the report cannot claim a rule it does not enforce: a finding whose
 * prefix is absent from `RULES` is reported as an unclassified failure rather than silently passing a rule with no id.
 */
const RULES = Object.freeze([
  "settings_field_dropped_in_store_write",
  "settings_field_dropped_in_store_readback",
  "settings_field_unchecked_in_store_readback",
  "settings_field_dropped_in_store_project",
  "settings_field_dropped_in_coordinator",
  "settings_projection_missing_in_policy_mapper",
  "settings_projection_dropped_in_composer",
  "window_mode_missing_in_mod",
  "window_mode_drift_in_client",
]);

function ruleChecks(findings) {
  const named = RULES.map((id) => ({
    id,
    status: findings.some((finding) => finding.startsWith(`${id}:`)) ? "failed" : "passed",
  }));
  const unclassified = findings.some((finding) => !RULES.some((id) => finding.startsWith(`${id}:`)));
  return unclassified ? [...named, { id: "finding_without_a_rule", status: "failed" }] : named;
}

function main(argv) {
  const result = evaluateSettingsAndWindowMode(REPO_ROOT);
  const report = { ...result, checks: ruleChecks(result.findings) };
  const summary =
    `window modes examined ${result.windowModesExamined} · settings fields examined ${result.settingsFieldsExamined} · ` +
    `examined ${result.examined} · findings ${result.findings.length}`;
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${summary}\n`);
    // THE REPORT TRAVELS WITH THE SUMMARY: `check-harness-conformance` reads one JSON line from the default run, and a gate
    // that only printed it under `--json` was `falsifier_signature_missing` (measured 2026-11-27).
    process.stdout.write(`${JSON.stringify(report)}\n`);
    for (const finding of result.findings) {
      process.stderr.write(`  ${finding}\n`);
    }
  }
  if (result.status === "blocked") {
    process.stderr.write(`stardew_player_settings_and_window_mode_blocked:${result.reason}\n`);
    return 2;
  }
  return result.findings.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
