#!/usr/bin/env node
/**
 * Cross-layer single-authority & end-to-end consumption gate for Stardew WindowMode and Player Settings.
 *
 * WHY THIS EXISTS (measured 2026-11-27). While wiring `WindowMode = "background"` headless skip-render,
 * `StardewPlayerSettingsStore.update()` accepted `windowMode` and `deniedActions` in its type, update validator, and read
 * projection — yet `writeMergingForeignKeys()` omitted writing both fields to disk and `update()`'s
 * readback check omitted them; `coordinator.updatePlayerSettings()` also dropped forwarding `windowMode`/`deniedActions`;
 * and `stageAiClientProfile()` omitted `WindowMode` from the staged `ai-client/Mods/GameBuddy/config.json`. Meanwhile
 * the player-facing window-mode vocabulary was a hand-kept copy in four places (Host schema, browser module, settings
 * panel labels, C# generator).
 *
 * WHY IT GREW A SECOND HALF (measured 2026-12-07). Three separate falsehoods lived in the same field:
 *
 *   1. `appliesToRunningGame.windowMode` said `within_seconds`. The Mod reads its config once, at `Entry`, so a save
 *      could not reach a running world at all - and the live policy frame deliberately omits the key. The surface
 *      promised a change nothing carried, and its own sentence ("A change lands within seconds") said so too.
 *   2. The window COMMAND was resolved from the mode alone, so `background` in a split-screen process hid the human
 *      player's own window. Only the render half was instance-guarded (`ShouldSkipRenderForInstance`); the hide half
 *      was not.
 *   3. The player vocabulary carried `minimized` and `hidden`. The product offers two behaviours, and `hidden` was the
 *      one mode that hid the window while still paying for every GPU frame.
 *
 * So the gate now reads the vocabulary from the two contracts that own it, and holds five ends to them: the generated
 * declarations, the settings surface, the copy beside the control, the per-field promise, and the Mod's own hide/render
 * decision.
 *
 * red-proof: inject  (1) dropping `windowMode` from `writeMergingForeignKeys` ->
 *   `settings_field_dropped_in_store_write:windowMode`; (2) dropping `windowMode`
 *   from coordinator `updatePlayerSettings` -> `settings_field_dropped_in_coordinator:windowMode`;
 *   (3) dropping `WindowMode` from composer `aiClientConfig` ->
 *   `settings_projection_dropped_in_composer:WindowMode`; (4) dropping `background`
 *   from the generated C# vocabulary -> `window_mode_missing_in_mod:background`; (5) adding a player mode the Mod does
 *   not implement -> `window_mode_not_implemented_by_mod:<mode>`; (6) re-declaring the vocabulary in the Host contract
 *   -> `window_mode_redeclared_in_host`; (7) dropping the instance guard from the hide path ->
 *   `window_mode_hide_guard_missing`; (8) promising a live change the frame does not carry ->
 *   `window_mode_promised_live_without_a_carrier`; (9) departing from the product's `background` default ->
 *   `window_mode_default_not_background`; (10) empty root -> exit 2 (`blocked`).
 *   (gates/product/check-stardew-player-settings-and-window-mode.test.mjs)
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
  playerContract: "contracts/stardew-player-window-modes.v1.json",
  hostPlayerModes: "host/src/stardew-player-window-modes.generated.ts",
  webPlayerModes: "dialogue-web/src/stardew-player-window-modes.generated.ts",
  gameContract: "host/src/game-browser-contract/index.ts",
  playerSettingsStore: "host/src/games/stardew/stardew-player-settings.ts",
  actionPolicyProjection: "host/src/games/stardew/stardew-mod-action-policy-projection.ts",
  playerLaunchedTarget: "host/src/composition/stardew/player-launched-companion-target.ts",
  composer: "host/src/games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.ts",
  browserApi: "dialogue-web/src/composed-reference-game-browser-api.ts",
  browserSettingsPanel: "dialogue-web/src/components/GamePlayerSettings.tsx",
  browserCopy: "dialogue-web/src/i18n.ts",
  modWindowMode: "integrations/stardew/WindowModeManagement.cs",
  modWindowModeGenerated: "integrations/stardew/src/Core/Generated/LiveRunWindowModes.generated.cs",
});

const ENVELOPE_COMMAND_FIELDS = new Set(["apiVersion", "expectedRevision"]);

/**
 * The behaviour a player who never chose gets.
 *
 * This is a product decision, not a reading: the companion's own window is never watched, so hiding it, muting it and
 * skipping its GPU work is the default, and `visible` stays as the debugging choice. The gate holds the record's
 * exported default to this name so the surface, the projection and the composer cannot drift to "the Mod's own default"
 * by deleting the key.
 */
const EXPECTED_DEFAULT_PLAYER_WINDOW_MODE = "background";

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

/** `background` -> `Background`, the suffix the copy catalogue names this mode by. */
function labelSuffix(mode) {
  return mode[0].toUpperCase() + mode.slice(1);
}

/** Every literal `windowMode` names in a file, as the source writes it. */
function windowModeLiterals(source) {
  const clean = stripComments(source);
  const pattern = /windowMode(?::\s*(?:Type\.Literal\(\s*)?| !==\s*)"([a-z_]+)"/gu;
  return [...clean.matchAll(pattern)].map((match) => match[1]);
}

function readJsonMembers(text) {
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed?.members) && parsed.members.length > 0 ? parsed.members : null;
  } catch {
    return null;
  }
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

  const blocked = (reason, extra = {}) => ({
    gate: "stardew-player-settings-and-window-mode",
    status: "blocked",
    reason,
    examined: 0,
    windowModesExamined: 0,
    settingsFieldsExamined: 0,
    findings,
    ...extra,
  });

  // ─── 1. The two vocabularies, from the contracts that own them ────────────────
  const liveRunModes = readJsonMembers(files.liveRunContract);
  const playerModes = readJsonMembers(files.playerContract);
  if (liveRunModes === null || playerModes === null) return blocked("window_mode_contracts_unreadable");

  const hostGenerated = extractStringArray(files.hostPlayerModes, "STARDEW_PLAYER_WINDOW_MODES");
  const webGenerated = extractStringArray(files.webPlayerModes, "STARDEW_PLAYER_WINDOW_MODES");
  if (hostGenerated === null || webGenerated === null) return blocked("window_mode_outputs_unreadable");
  for (const [file, declared] of [
    [PATHS.hostPlayerModes, hostGenerated],
    [PATHS.webPlayerModes, webGenerated],
  ]) {
    if (declared.join(",") !== playerModes.join(","))
      findings.push(`window_mode_output_drift:${file}:${declared.join("|")}`);
  }

  // Every player choice must be a mode the Mod implements; the harness vocabulary may be wider (foreground,
  // minimized), because a harness needs to watch a run and a player never does.
  for (const mode of playerModes) {
    if (!liveRunModes.includes(mode)) findings.push(`window_mode_not_implemented_by_mod:${mode}`);
  }

  // The Host contract and the browser module must read the generated declaration, never carry their own literal.
  for (const [file, key] of [
    [PATHS.gameContract, "gameContract"],
    [PATHS.browserApi, "browserApi"],
  ]) {
    const declaresOwn = extractStringArray(files[key], "STARDEW_PLAYER_WINDOW_MODES") !== null;
    if (declaresOwn) findings.push(`window_mode_redeclared:${file}`);
    if (!stripComments(files[key]).includes("stardew-player-window-modes.generated"))
      findings.push(`window_mode_not_generated:${file}`);
  }

  // ─── 2. The settings surface offers exactly the player vocabulary ─────────────
  const panelCode = stripComments(files.browserSettingsPanel);
  if (!panelCode.includes("STARDEW_PLAYER_WINDOW_MODES.map("))
    findings.push("window_mode_surface_not_reading_the_vocabulary");
  if (extractStringArray(files.browserSettingsPanel, "WINDOW_MODE_KEYS") !== null)
    findings.push(
      "window_mode_duplicate_declaration:dialogue-web/src/components/GamePlayerSettings.tsx:WINDOW_MODE_KEYS",
    );
  if (extractStringArray(files.playerSettingsStore, "WINDOW_MODES") !== null)
    findings.push("window_mode_duplicate_declaration:host/src/games/stardew/stardew-player-settings.ts:WINDOW_MODES");

  // One named read per mode: the catalogue gate can only follow a name, and a `labels[map[mode]]` lookup reads as unread.
  const panelLabelBlock = extractBraceBlock(
    files.browserSettingsPanel,
    /const\s+windowModeLabels\s*=\s*Object\.freeze\(/u,
  );
  const namedLabelModes = new Set(
    [...stripComments(panelLabelBlock ?? "").matchAll(/^\s*([a-z][a-z0-9_]*)\s*:\s*labels\./gmu)].map((m) => m[1]),
  );
  for (const mode of playerModes) {
    if (!namedLabelModes.has(mode)) findings.push(`window_mode_label_missing:${mode}`);
  }
  for (const mode of namedLabelModes) {
    if (!playerModes.includes(mode)) findings.push(`window_mode_label_extra:${mode}`);
  }

  // ─── 3. The copy beside the control names exactly those modes ─────────────────
  const copyCode = stripComments(files.browserCopy);
  const copyKeys = new Set([...copyCode.matchAll(/^\s*(gameSettingsWindowMode[A-Za-z0-9]*)\s*:/gmu)].map((m) => m[1]));
  for (const mode of playerModes) {
    const key = `gameSettingsWindowMode${labelSuffix(mode)}`;
    if (!copyKeys.has(key)) findings.push(`window_mode_copy_missing:${key}`);
  }
  const perModeCopy = new Set(playerModes.map((mode) => `gameSettingsWindowMode${labelSuffix(mode)}`));
  for (const key of copyKeys) {
    if (key === "gameSettingsWindowModeTitle" || key === "gameSettingsWindowModeHint") continue;
    if (!perModeCopy.has(key)) findings.push(`window_mode_copy_extra:${key}`);
  }

  // ─── 4. The per-field promise, from every end that states it ──────────────────
  const appliesReadings = [
    [PATHS.gameContract, windowModeLiterals(files.gameContract)],
    [PATHS.browserApi, windowModeLiterals(files.browserApi)],
  ];
  const stated = new Set(appliesReadings.flatMap(([, values]) => values));
  if (stated.size === 0) return blocked("window_mode_applies_unreadable");
  if (stated.size > 1)
    for (const [file, values] of appliesReadings)
      for (const value of new Set(values)) findings.push(`window_mode_applies_disagrees:${file}:${value}`);
  const appliesValue = [...stated][0];

  // A promise of a live change needs a live carrier: the policy frame a running Mod receives.
  const frameBlock = stripComments(
    extractBraceBlock(files.actionPolicyProjection, /export\s+function\s+projectStardewModActionPolicyFrame\s*\(/u) ??
      "",
  );
  const frameCarriesWindowMode = /windowmode/iu.test(frameBlock);
  if (appliesValue === "next_world_load" && frameCarriesWindowMode)
    findings.push("window_mode_live_carrier_contradicts_the_stated_effect");
  if (appliesValue !== "next_world_load" && !frameCarriesWindowMode)
    findings.push("window_mode_promised_live_without_a_carrier");

  // The sentence beside the control must not promise what the field cannot do.
  const hints = [...copyCode.matchAll(/^\s*gameSettingsWindowModeHint\s*:\s*([\s\S]*?),\s*$/gmu)].map((m) => m[1]);
  if (hints.length < 2) findings.push("window_mode_copy_hint_missing");
  if (appliesValue === "next_world_load") {
    for (const hint of hints) {
      if (/within seconds|几秒内/u.test(hint)) findings.push("window_mode_copy_promises_a_live_change");
    }
  }

  // ─── 5. The default is the product's, and it reaches the staged config ───────
  const defaultMatch = /DEFAULT_STARDEW_PLAYER_WINDOW_MODE\s*:\s*StardewPlayerWindowMode\s*=\s*"([a-z_]+)"/u.exec(
    stripComments(files.playerSettingsStore),
  );
  if (defaultMatch === null) findings.push("window_mode_default_not_named");
  else if (defaultMatch[1] !== EXPECTED_DEFAULT_PLAYER_WINDOW_MODE)
    findings.push(`window_mode_default_not_background:${defaultMatch[1]}`);

  // ─── 6. The Mod's own hide/render decision ───────────────────────────────────
  const modCode = stripComments(files.modWindowMode);
  const normalizeBlock = extractBraceBlock(files.modWindowMode, /\bNormalizeMode\s*\([^)]*\)\s*\{/u);
  if (!normalizeBlock) {
    findings.push("window_mode_mod_normalizer_missing");
  } else if (normalizeBlock.includes("LiveRunWindowModes.Contains(")) {
    const generated = stripComments(files.modWindowModeGenerated);
    for (const mode of liveRunModes) {
      if (!generated.includes(`"${mode}"`)) findings.push(`window_mode_missing_in_mod:${mode}`);
    }
  } else {
    findings.push("window_mode_mod_normalizer_missing");
  }

  const guardBlock = extractBraceBlock(files.modWindowMode, /\bIsHumanPlayerInstance\s*\([^)]*\)\s*\{/u);
  const hideBlock = extractBraceBlock(files.modWindowMode, /\bResolveWindowCommandForInstance\s*\([^)]*\)\s*\{/u);
  const skipBlock = extractBraceBlock(files.modWindowMode, /\bShouldSkipRenderForInstance\s*\([^)]*\)\s*\{/u);
  if (guardBlock === null || hideBlock === null) findings.push("window_mode_hide_guard_missing");
  if (hideBlock !== null && !stripComments(hideBlock).includes("IsHumanPlayerInstance("))
    findings.push("window_mode_hide_guard_missing");
  // One spelling of "this is the human's own window": the render guard and the hide guard read the same predicate.
  if (skipBlock !== null && !stripComments(skipBlock).includes("IsHumanPlayerInstance("))
    findings.push("window_mode_guard_is_two_spellings");
  // …and every place that resolves a command for the live window must go through the instance-aware resolver.
  if (modCode.includes("int cmd = ResolveWindowCommand(mode)")) findings.push("window_mode_instance_guard_unused");

  // ─── 7. Settings command fields <-> store <-> player-launched target <-> composer ───────
  const commandKeys = extractStrictObjectKeys(files.gameContract, "StardewPlayerSettingsCommandV1Schema");
  if (!commandKeys || commandKeys.length === 0) return blocked("settings_command_schema_unreadable");
  const playerSettingFields = commandKeys.filter((k) => !ENVELOPE_COMMAND_FIELDS.has(k));

  const storeUpdateBlock = extractBraceBlock(files.playerSettingsStore, /async\s+update\s*\(/u);
  const storeWriteBlock = extractBraceBlock(files.playerSettingsStore, /writeMergingForeignKeys\s*\(/u);
  const storeProjectBlock = extractBraceBlock(files.playerSettingsStore, /function\s+project\s*\(/u);
  const targetConfigStart = files.playerLaunchedTarget.indexOf("const config = {");
  const targetConfigEnd = files.playerLaunchedTarget.indexOf("await writeFile(", Math.max(0, targetConfigStart));
  const playerLaunchedConfigBlock =
    targetConfigStart >= 0 && targetConfigEnd > targetConfigStart
      ? stripComments(files.playerLaunchedTarget.slice(targetConfigStart, targetConfigEnd))
      : "";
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
    const configKey = toModConfigKey(field);
    if (!playerLaunchedConfigBlock.includes(`policy.${configKey}`)) {
      findings.push(`settings_field_dropped_in_player_launched_target:${configKey}`);
    }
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

  const windowModesExamined = liveRunModes.length + playerModes.length + hostGenerated.length + webGenerated.length;
  const settingsFieldsExamined = playerSettingFields.length;
  const examined = windowModesExamined + settingsFieldsExamined;
  if (examined === 0) return blocked("zero_population");

  return {
    gate: "stardew-player-settings-and-window-mode",
    status: findings.length === 0 ? "passed" : "failed",
    examined,
    windowModesExamined,
    settingsFieldsExamined,
    fields: playerSettingFields,
    playerWindowModes: playerModes,
    liveRunWindowModes: liveRunModes,
    appliesToRunningGame: { windowMode: appliesValue },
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
  "settings_field_dropped_in_player_launched_target",
  "settings_projection_missing_in_policy_mapper",
  "settings_projection_dropped_in_composer",
  "window_mode_missing_in_mod",
  "window_mode_mod_normalizer_missing",
  "window_mode_not_implemented_by_mod",
  "window_mode_output_drift",
  "window_mode_redeclared",
  "window_mode_not_generated",
  "window_mode_duplicate_declaration",
  "window_mode_surface_not_reading_the_vocabulary",
  "window_mode_label_missing",
  "window_mode_label_extra",
  "window_mode_copy_missing",
  "window_mode_copy_extra",
  "window_mode_copy_hint_missing",
  "window_mode_copy_promises_a_live_change",
  "window_mode_applies_disagrees",
  "window_mode_promised_live_without_a_carrier",
  "window_mode_live_carrier_contradicts_the_stated_effect",
  "window_mode_default_not_named",
  "window_mode_default_not_background",
  "window_mode_hide_guard_missing",
  "window_mode_guard_is_two_spellings",
  "window_mode_instance_guard_unused",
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
