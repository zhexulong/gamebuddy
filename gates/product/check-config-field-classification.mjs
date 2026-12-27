#!/usr/bin/env node
/**
 * Gate: config_field_classification/v1 — a configuration field is a SYSTEM FACT or a PLAYER ANSWER, never both.
 *
 * THE DEFECT CLASS (measured 2026-12-07). Three different kinds of value lived in the same shape:
 *
 *   1. a player's answer (`windowMode`, `deniedActionFamilies`) that a surface writes and a runtime reads;
 *   2. a machine fact (`BridgeToken`, `PipeName`, `FarmhandProvisioner`) that only a bootstrap may author, and that a
 *      player-writable DTO must never carry;
 *   3. a test probe (`NativeLocalPlayerFixture`, `SleepModalProbe`) that must default to OFF and must never be reached by
 *      a production bootstrap.
 *
 * Nothing classified them, so a new probe property was one line away from being offered to players, and a runtime
 * binding one field away from being persisted from a browser payload.
 *
 * POPULATION IS DERIVED, never listed here: `contracts/config-field-classifications.v1.json` is the one table, and the
 * FIELDS it must cover come from the three declarations themselves - `ModConfig` public properties read from
 * `tree-sitter-c-sharp`, `StardewPlayerSettings` and `PlayerPreference` read from the TypeScript AST. A field added to
 * any of them is `config_field_unclassified` on the next run without an edit to this file.
 *
 * THE FOUR CLASSES, and what each one owes:
 *
 *   player_setting    a surface writes it and a runtime reads it. A `game_settings` field must close the chain
 *                     schema -> store -> panel -> runtime consumer.
 *   runtime_binding   the product's own binding of one run (`PipeName`, `BridgeToken`, `SaveId`, the CAS `revision`,
 *                     a decision timestamp). Never a settable member of a player-writable command: the only revision a
 *                     payload carries is the one it read (`expectedRevision`), which is a refusal token, not a value.
 *   fixture_only      a test probe. Its default must be closed or empty, and no production lifecycle module may name it.
 *   deployment_only   authored by the bootstrap composer or a launcher. It must be named by one of them, and never by a
 *                     player-writable DTO or the settings panel.
 *
 * AND THE EFFECT CLAIM IS CHECKED. Every member of `StardewPlayerSettingsV1Schema.appliesToRunningGame` that says
 * `within_seconds` must be a key the live policy frame really carries, and must be received by the Mod's own handler -
 * the same question the settings surface asks on the player's behalf.
 *
 * Usage:
 *   node gates/product/check-config-field-classification.mjs          # the verdict; exit 1 on a finding, 2 when blocked
 *   node gates/product/check-config-field-classification.mjs --json   # the same report, machine-readable
 *
 * red-proof: inject  (1) an unclassified `ModConfig` property -> `config_field_unclassified:modConfig:<name>`;
 *   (2) a row for a field the source no longer declares -> `config_field_stale:<source>:<field>`;
 *   (3) a `runtime_binding` field added to the Game settings command schema ->
 *   `runtime_binding_on_player_surface:<field>`; (4) a `fixture_only` property whose default is ON ->
 *   `fixture_only_default_open:<field>`; (5) a `fixture_only` property named by the production composer ->
 *   `fixture_only_read_by_production:<field>`; (6) a `deployment_only` property named nowhere ->
 *   `deployment_only_not_injected:<field>`; (7) a `game_settings` field dropped from the settings panel ->
 *   `player_setting_missing_in_panel:<field>`; (8) a field claimed `within_seconds` that the frame does not carry ->
 *   `within_seconds_without_a_live_carrier:<field>`; (9) an empty tree -> exit 2 (`population_empty`).
 *   (gates/product/check-config-field-classification.test.mjs)
 */
// source-invariant: the classification table, the three field declarations, and the four consumers are separate files with no shared compiler; only a cross-file reading can say a field is classified once and reaches the surfaces its class owes.
// source-expiry: when every config DTO is generated from this one contract, so the class travels with the field declaration itself.

export const gateDeclaration = {
  id: "check-config-field-classification",
  domain: "product",
  tier: "l1",
  kind: "totality",
};

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCsharpParser } from "../../tools/lib/csharp-parser.mjs";
import {
  blankCommentsAndStrings,
  braceEnd,
  loadHostTypeScript,
  rootFromArgv,
  stripComments,
  withoutComments,
} from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);

/** The settings panel and Host contract the settings/window-mode gates share. */
export const PLAYER_SETTINGS_PANEL_PATH = "dialogue-web/src/components/GamePlayerSettings.tsx";
export const PLAYER_SETTINGS_SCHEMA_PATH = "host/src/composition/stardew/browser/settings.ts";

const PATHS = Object.freeze({
  contract: "contracts/config-field-classifications.v1.json",
  classes: "tools/config-field-classifications.generated.mjs",
  playerSettingsPanel: PLAYER_SETTINGS_PANEL_PATH,
  playerSettingsSchema: PLAYER_SETTINGS_SCHEMA_PATH,
});

/** The production modules that author a game's config. A fixture probe named by one of these is a production leak. */
const PRODUCTION_BOOTSTRAP = Object.freeze(["host/src/composition/stardew"]);

/** The modules that author a config for a role: the player-launched target and the launchers. */
const INJECTORS = Object.freeze([
  "host/src/composition/stardew/player-launched-companion-target.ts",
  "tools/start-farmhand-launcher.ps1",
  "tools/provision-stardew-multiplayer-profiles.mjs",
  "tools/lib/stardew-paired-live-player-launch.mjs",
]);

const cap = (name) => name[0].toUpperCase() + name.slice(1);

export function readOptional(root, relPath) {
  const fullPath = join(root, relPath);
  if (!existsSync(fullPath)) return null;
  return readFileSync(fullPath, "utf8");
}

export function extractBraceBlock(rawSource, anchorRegex) {
  const source = withoutComments(rawSource);
  const masked = blankCommentsAndStrings(rawSource);
  const match = anchorRegex.exec(source);
  if (!match) return null;
  const openBrace = source.indexOf("{", match.index + match[0].length - 1);
  if (openBrace < 0) return null;
  const end = braceEnd(masked, openBrace);
  return end < 0 ? null : source.slice(openBrace, end + 1);
}

export function extractStringArray(source, name) {
  const pattern = new RegExp(
    `(?:export\\s+)?const\\s+${name}\\s*(?::[^=]+)?=\\s*(?:Object\\.freeze\\s*\\(\\s*)?\\[([^\\]]*)\\]`,
    "u",
  );
  const match = pattern.exec(withoutComments(source));
  if (!match) return null;
  return [...match[1].matchAll(/"([^"]+)"/gu)].map((m) => m[1]);
}

export function extractStrictObjectKeys(source, schemaName) {
  const anchor = new RegExp(`export\\s+const\\s+${schemaName}\\s*=\\s*strictObject\\s*\\(\\s*\\{`, "u");
  const block = extractBraceBlock(source, anchor);
  if (!block) return null;
  const clean = withoutComments(block).split(/\r?\n/u);
  const masked = blankCommentsAndStrings(block).split(/\r?\n/u);
  const keys = [];
  let depth = 0;
  for (let index = 0; index < clean.length; index += 1) {
    const trimmed = clean[index].trim();
    if (depth === 1) {
      const prop = /^([A-Za-z_$][\w$]*)\s*:/u.exec(trimmed);
      if (prop) keys.push(prop[1]);
    }
    for (const character of masked[index] ?? "") {
      if (character === "{") depth += 1;
      else if (character === "}") depth = Math.max(0, depth - 1);
    }
  }
  return keys;
}

/** Every file at (or under) `scope`, repository-relative, with tests excluded: a test is not a consumer. */
function sourceFilesUnder(root, scope) {
  const full = join(root, scope);
  if (!existsSync(full)) return [];
  const out = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "obj" || entry.name === "bin")
        continue;
      const child = join(current, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (/\.(?:ts|cs|ps1)$/u.test(entry.name) && !/\.test\.ts$/u.test(entry.name)) out.push(child);
    }
  };
  if (statSync(full).isDirectory()) walk(full);
  else out.push(full);
  return out.map((path) => path.slice(root.length + 1).replaceAll("\\", "/"));
}

/** The TypeScript members of a `type X = Readonly<{ ... }>` alias, in declaration order. */
function tsAliasMembers(ts, source, fileName, aliasName) {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const members = [];
  const visit = (node) => {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === aliasName) {
      const typeNode = ts.isTypeReferenceNode(node.type) ? node.type.typeArguments?.[0] : node.type;
      if (typeNode && ts.isTypeLiteralNode(typeNode)) {
        for (const member of typeNode.members) {
          if (member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)))
            members.push(member.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return members;
}

/**
 * The `{ name, type, initializer }` of one C# record member, or `null` when the member is not a config field.
 *
 * A CONFIG FIELD has an accessor list and is public. An expression-bodied property is a derived fact
 * (`EnabledActionSet => ...`), and an internal one is not a field a config document can name.
 */
function configFieldOf(member, source) {
  if (member.type !== "property_declaration") return null;
  const nameNode = member.childForFieldName("name");
  if (nameNode === null) return null;
  const accessors = member.namedChildren.find((child) => child.type === "accessor_list");
  const modifiers = member.namedChildren.find((child) => child.type === "modifier");
  if (accessors === undefined) return null;
  if (modifiers === undefined || source.slice(modifiers.startIndex, modifiers.endIndex) !== "public") return null;
  const value = member.childForFieldName("value");
  const typeNode = member.childForFieldName("type");
  return {
    name: source.slice(nameNode.startIndex, nameNode.endIndex),
    type: typeNode === null ? "" : source.slice(typeNode.startIndex, typeNode.endIndex).trim(),
    initializer: value === null ? null : source.slice(value.startIndex, value.endIndex).trim(),
  };
}

/** The public configuration properties of one C# record. */
async function modConfigProperties(source) {
  const parser = await createCsharpParser();
  const tree = parser.parse(source);
  const properties = [];
  const visit = (node) => {
    if (node.type === "record_declaration") {
      const nameNode = node.childForFieldName("name");
      const body = node.childForFieldName("body");
      const named = nameNode !== null && source.slice(nameNode.startIndex, nameNode.endIndex) === "ModConfig";
      if (named && body !== null) {
        for (const member of body.namedChildren) {
          const field = configFieldOf(member, source);
          if (field !== null) properties.push(field);
        }
      }
    }
    for (const child of node.namedChildren) visit(child);
  };
  visit(tree.rootNode);
  return properties;
}

/** The brace-matched block a named declaration opens, or `null`. */
function blockOf(clean, anchor) {
  const at = clean.indexOf(anchor);
  if (at < 0) return null;
  const open = clean.indexOf("{", at);
  if (open < 0) return null;
  const end = braceEnd(clean, open);
  return end < 0 ? null : clean.slice(open, end + 1);
}

/** `appliesToRunningGame` entries of `StardewPlayerSettingsV1Schema`, by field name. */
function appliesToRunningGame(contractSource) {
  const clean = stripComments(contractSource);
  const block = blockOf(clean, "appliesToRunningGame: strictObject(");
  if (block === null) return null;
  return Object.fromEntries(
    [...block.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*Type\.Literal\("([a-z_]+)"\)/gu)].map((match) => [match[1], match[2]]),
  );
}

/** The keys the live policy frame really returns. */
function liveFrameKeys(projectionSource) {
  const clean = stripComments(projectionSource);
  const block = blockOf(clean, "export function projectStardewModActionPolicyFrame(");
  if (block === null) return null;
  return new Set([...block.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*:/gmu)].map((match) => match[1]));
}

/** The settable keys of the Game settings command schema. */
function commandKeysOf(contractSource) {
  return new Set(extractStrictObjectKeys(contractSource, "StardewPlayerSettingsCommandV1Schema") ?? []);
}

/**
 * Whether a `fixture_only` default is CLOSED: off, empty, zero, or absent (a nullable reference defaults to null).
 *
 * `new()` means two different things depending on the property's type, and the difference is the whole point: an empty
 * list is a closed default, while `new()` on a probe object arms it.
 */
function isClosedFixtureDefault(type, initializer) {
  if (initializer === null) return true;
  if (["false", "0", "string.Empty", "null"].includes(initializer)) return true;
  if (initializer === "new()") return /List<|HashSet<|Dictionary</u.test(type);
  return false;
}

/** The totality rule: the derived population and the table's rows are the same set, and every class is a declared one. */
function checkTotality({ populated, declared, classes, push }) {
  const bySource = {};
  for (const [sourceId, fields] of Object.entries(populated)) {
    bySource[sourceId] = fields.length;
    if (fields.length === 0)
      push("config_field_source_unreadable", `${sourceId} declares no field this reader can find`);
  }
  const rows = new Map();
  for (const row of declared) {
    const key = `${row.source}:${row.name}`;
    if (rows.has(key)) push("config_field_duplicate_row", key);
    else rows.set(key, row);
    if (!classes.includes(row.class)) push("config_field_class_unknown", `${key}: ${String(row.class)}`);
  }
  for (const [sourceId, fields] of Object.entries(populated)) {
    const known = new Set(fields);
    for (const field of fields)
      if (!rows.has(`${sourceId}:${field}`)) push("config_field_unclassified", `${sourceId}:${field}`);
    for (const row of declared)
      if (row.source === sourceId && !known.has(row.name)) push("config_field_stale", `${sourceId}:${row.name}`);
  }
  return bySource;
}

/** What one classified row owes its class. */
function checkClassObligation({ row, commandKeys, propertyByName, namesIn, chain, push }) {
  if (row.class === "runtime_binding") {
    const camel = row.name[0].toLowerCase() + row.name.slice(1);
    if (commandKeys.has(camel)) push("runtime_binding_on_player_surface", `${camel} (${chain.schema})`);
    return;
  }
  if (row.class === "fixture_only") {
    const property = propertyByName.get(row.name);
    if (property !== undefined && !isClosedFixtureDefault(property.type, property.initializer))
      push("fixture_only_default_open", `${row.name} = ${String(property.initializer)}`);
    for (const scope of PRODUCTION_BOOTSTRAP)
      if (namesIn(scope, row.name)) push("fixture_only_read_by_production", `${row.name} (${scope})`);
    return;
  }
  if (row.class === "deployment_only") {
    for (const scope of [PATHS.playerSettingsSchema, PATHS.playerSettingsPanel])
      if (namesIn(scope, row.name)) push("deployment_only_on_player_surface", `${row.name} (${scope})`);
    if (!INJECTORS.some((scope) => namesIn(scope, row.name))) push("deployment_only_not_injected", row.name);
  }
}

/** The four-end closure a `game_settings` player answer must hold. */
function checkGameSettingsClosure({ row, commandKeys, storeFields, namesIn, chain, push }) {
  const camel = row.name[0].toLowerCase() + row.name.slice(1);
  const modKey = row.source === "modConfig" ? row.name : cap(row.name);
  if (!commandKeys.has(camel)) push("player_setting_missing_in_schema", `${camel} (${chain.schema})`);
  if (!storeFields.has(camel)) push("player_setting_missing_in_store", `${camel} (${chain.store})`);
  if (!namesIn(PATHS.playerSettingsPanel, camel)) push("player_setting_missing_in_panel", `${camel} (${chain.panel})`);
  if (!namesIn(chain.runtimeConsumer ?? "", modKey))
    push("player_setting_missing_in_runtime_consumer", `${modKey} (${String(chain.runtimeConsumer)})`);
}

/** A claimed live effect needs a carrier and a receiver. */
function checkLiveEffects({ applies, frameKeys, namesIn, chain, push }) {
  for (const [field, effect] of Object.entries(applies)) {
    if (effect !== "within_seconds") continue;
    // `actionPolicy` is the group name the surface uses for the two denial lists they share.
    const carriers = field === "actionPolicy" ? ["deniedActionFamilies", "deniedActions"] : [field];
    for (const carrier of carriers) {
      if (!frameKeys.has(carrier)) push("within_seconds_without_a_live_carrier", `${carrier} (${chain.liveFrame})`);
      if (!namesIn(chain.modPolicyReceiver ?? "", cap(carrier)))
        push("within_seconds_without_a_mod_receiver", `${cap(carrier)} (${String(chain.modPolicyReceiver)})`);
    }
  }
}

function blockReason(findings, reason) {
  return { gate: "config_field_classification", status: "blocked", reason, examined: 0, findings };
}

/** The tables, contracts and sources this evaluation reads, or the reason it cannot. */
function loadInputs(root) {
  const contractText = readOptional(root, PATHS.contract);
  if (contractText === null) return { blocked: "contract_missing" };
  const classesText = readOptional(root, PATHS.classes);
  if (classesText === null) return { blocked: "class_vocabulary_missing" };
  let contract;
  try {
    contract = JSON.parse(contractText);
  } catch {
    return { blocked: "contract_unreadable" };
  }
  const classes = [...stripComments(classesText).matchAll(/"([a-z_]+)"/gu)].map((match) => match[1]);
  if (classes.length === 0) return { blocked: "class_vocabulary_empty" };
  const sources = contract.sources ?? {};
  const sourceText = {};
  for (const [sourceId, relPath] of Object.entries(sources)) {
    const text = readOptional(root, relPath);
    if (text === null) return { blocked: `source_missing:${relPath}` };
    sourceText[sourceId] = text;
  }
  const contractSource = readOptional(root, PATHS.playerSettingsSchema);
  if (contractSource === null) return { blocked: `missing_source:${PATHS.playerSettingsSchema}` };
  const chain = contract.gameSettingsChain ?? {};
  const projectionSource = readOptional(root, chain.liveFrame ?? "");
  if (projectionSource === null) return { blocked: `missing_source:${String(chain.liveFrame)}` };
  return {
    contract,
    classes,
    sources,
    sourceText,
    contractSource,
    projectionSource,
    chain,
    declared: Array.isArray(contract.fields) ? contract.fields : [],
  };
}

export async function evaluateConfigFieldClassification(root = REPOSITORY_ROOT) {
  const findings = [];
  const push = (code, detail) => findings.push({ code, detail });
  const inputs = loadInputs(root);
  if (inputs.blocked !== undefined) return blockReason(findings, inputs.blocked);

  const { classes, sources, sourceText, contractSource, projectionSource, chain, declared } = inputs;

  // ─── 1. The derived population, and the table's rows, must be the same set ─
  // The compiler is the repository's tool, not the tree under judgement: a copied tree carries no node_modules.
  const ts = loadHostTypeScript(REPOSITORY_ROOT);
  const populated = {
    stardewPlayerSettings: tsAliasMembers(
      ts,
      sourceText.stardewPlayerSettings,
      sources.stardewPlayerSettings,
      "StardewPlayerSettings",
    ),
    playerPreference: tsAliasMembers(ts, sourceText.playerPreference, sources.playerPreference, "PlayerPreference"),
  };
  const modProperties = await modConfigProperties(sourceText.modConfig);
  populated.modConfig = modProperties.map((property) => property.name);
  const bySource = checkTotality({ populated, declared, classes, push });

  // ─── 2. What each class owes ────────────────────────────────────────────────
  const textCache = new Map();
  const namesIn = (scope, token) =>
    sourceFilesUnder(root, scope).some((file) => {
      if (!textCache.has(file)) textCache.set(file, stripComments(readFileSync(join(root, file), "utf8")));
      return new RegExp(`\\b${token}\\b`, "u").test(textCache.get(file));
    });
  const commandKeys = commandKeysOf(contractSource);
  const storeFields = new Set(populated.stardewPlayerSettings);
  const propertyByName = new Map(modProperties.map((property) => [property.name, property]));
  for (const row of declared) {
    checkClassObligation({ row, commandKeys, propertyByName, namesIn, chain, push });
    if (row.class === "player_setting" && row.domain === "game_settings")
      checkGameSettingsClosure({ row, commandKeys, storeFields, namesIn, chain, push });
  }

  // ─── 3. Every claimed live effect needs a carrier and a receiver ─────────────
  const applies = appliesToRunningGame(contractSource);
  if (applies === null) return blockReason(findings, "applies_to_running_game_unreadable");
  const frameKeys = liveFrameKeys(projectionSource);
  if (frameKeys === null) return blockReason(findings, "live_frame_unreadable");
  checkLiveEffects({ applies, frameKeys, namesIn, chain, push });

  const examined = Object.values(bySource).reduce((total, count) => total + count, 0);
  if (examined === 0) return blockReason(findings, "population_empty");

  return {
    gate: "config_field_classification",
    status: findings.length === 0 ? "passed" : "failed",
    examined,
    classified: declared.length,
    bySource,
    byClass: Object.fromEntries(classes.map((name) => [name, declared.filter((row) => row.class === name).length])),
    findings,
  };
}

function report(report_, argv) {
  const jsonMode = argv.includes("--json");
  if (report_.status === "blocked") {
    process.stdout.write(`config_field_classification_blocked:${report_.reason}\n`);
    if (jsonMode) process.stdout.write(`${JSON.stringify(report_, null, 2)}\n`);
    return 2;
  }
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(report_, null, 2)}\n`);
    return report_.findings.length === 0 ? 0 : 1;
  }
  const byClass = Object.entries(report_.byClass)
    .map(([name, count]) => `${name}=${count}`)
    .join(" ");
  process.stdout.write(
    `config fields examined ${report_.examined} · classified ${report_.classified} · findings ${report_.findings.length} · ${byClass}\n`,
  );
  for (const finding of report_.findings) process.stdout.write(`${finding.code}: ${finding.detail}\n`);
  process.stdout.write(`${JSON.stringify(report_)}\n`);
  return report_.findings.length === 0 ? 0 : 1;
}

async function main(argv) {
  return report(await evaluateConfigFieldClassification(rootFromArgv(argv, REPOSITORY_ROOT)), argv);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
