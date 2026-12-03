#!/usr/bin/env node
/**
 * Per-turn `<world-state>` must stay high-signal, spatial, and entity-named:
 *   1. Execution `*ResultTargets` and non-spatial menus/recipes/quests/gear never pollute per-turn nearby targets.
 *   2. Chest cosmetic overlays (`colorTargets`) and long-tail empty catalogs (`这一带没有 ... 等 55 类`) stay silent per turn.
 *   3. Every spatial entity family carrying `displayName` in `protocol/bridge-v1.schema.json` preserves concrete names
 *      in `rowDisplayName` (never silently dropped behind `typeof candidate.kind === "string"`).
 *   4. Runtime `<world-state>` pack prose never injects per-turn tool coaching (`全都要看用 stardew_observe`).
 *
 * Population is derived from `protocol/bridge-v1.schema.json` and TypeScript AST of `host/src/game-world-vocabulary.ts`
 * + `host/src/fact-brief.ts`. Exit 0 when clean, 1 on findings, 2 when blocked.
 */
// source-invariant: `game-world-vocabulary.ts` and `fact-brief.ts` declare `PER_TURN_OMITTED_TARGET_FAMILIES`, `WORLD_STATE_EMPTY_SUMMARY_FAMILIES`, `NAMED_ENTITY_ROW_FAMILIES`, and render logic; inspecting AST declarations + call sites guarantees these policies are wired without waiting for `host/dist-test`.
// source-expiry: if per-turn world-state composition moves to a schema-driven view-model generator, migrate this gate to judge that generator directly.
// red-proof: pre-fix HEAD (`TARGET_FAMILY_LABELS` in `<world-state>` with `*ResultTargets`, non-spatial menus, `colorTargets`, unbounded `这一带没有`, `kind`-gated `rowDisplayName`, and `全都要看用 stardew_observe`) exits 1 with concrete findings (also verified by `gates/product/check-observation-signal-value.test.mjs`).

export const gateDeclaration = {
  id: "check-observation-signal-value",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadHostTypeScript, runStructuredGateCli, unwrapTsExpression } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const ts = loadHostTypeScript(REPO_ROOT);

export const SCHEMA_REL = "protocol/bridge-v1.schema.json";
export const VOCAB_REL = "host/src/game-world-vocabulary.ts";
export const BRIEF_REL = "host/src/fact-brief.ts";

const SPATIAL_TILE_FIELDS = Object.freeze([
  ["x", "y"],
  ["sourceX", "sourceY"],
  ["ownerTileX", "ownerTileY"],
  ["stationX", "stationY"],
]);

/** Low-signal cosmetic overlay families redundant with the owning entity row. */
const REDUNDANT_OVERLAY_FAMILIES = new Set(["colorTargets"]);

/**
 * Families carrying `displayName` in `bridge-v1.schema.json` where `displayName` is NOT the row's distinct world entity:
 * non-spatial menus/packs, inventory items paired onto empty ground/pots, or uniform 1-thing labels.
 * Every other coordinate family carrying `displayName` (and lacking `kind`) must be rendered via `NAMED_ENTITY_ROW_FAMILIES`.
 */
export const NON_ENTITY_DISPLAY_NAME_FAMILIES = new Set([
  "inventoryItemFacts",
  "foodTargets",
  "craftingRecipeTargets",
  "cookingRecipeTargets",
  "warpItemTargets",
  "minecartTargets",
  "villagerWhereabouts",
  "seedTargets",
  "fertilizerTargets",
  "treeSaplingTargets",
  "woodFenceTargets",
  "woodFenceResultTargets",
  "crabPotTargets",
  "crabPotResultTargets",
  "crabPotCollectTargets",
  "baitCrabPotTargets",
  "baitCrabPotResultTargets",
  "artifactSpotTargets",
  "shippingBinTargets",
]);

function resolveSchemaProps(defs, node, seen = new Set()) {
  if (!node || typeof node !== "object") return {};
  if (node.$ref) {
    const key = node.$ref.split("/").pop();
    if (seen.has(key)) return {};
    seen.add(key);
    return resolveSchemaProps(defs, defs[key], seen);
  }
  const out = { ...(node.properties || {}) };
  for (const branch of [...(node.anyOf || []), ...(node.allOf || []), ...(node.oneOf || [])]) {
    Object.assign(out, resolveSchemaProps(defs, branch, seen));
  }
  return out;
}

function resolveArrayItemProps(defs, propSchema) {
  if (!propSchema || typeof propSchema !== "object") return null;
  if (propSchema.items) return resolveSchemaProps(defs, propSchema.items);
  for (const branch of [...(propSchema.anyOf || []), ...(propSchema.allOf || [])]) {
    if (branch.items) return resolveSchemaProps(defs, branch.items);
  }
  return null;
}

function unwrapInitializer(node) {
  const cur = unwrapTsExpression(ts, node);
  if (cur && ts.isCallExpression(cur) && cur.arguments.length >= 1) {
    const fnText = cur.expression.getText();
    if (fnText === "Object.freeze" || fnText === "freeze") return unwrapInitializer(cur.arguments[0]);
  }
  return cur;
}

function findConstInitializer(sourceFile, varName) {
  let found = null;
  function visit(node) {
    if (found) return;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === varName &&
      node.initializer
    ) {
      found = unwrapInitializer(node.initializer);
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return found;
}

function extractObjectLiteralKeys(sourceFile, varName) {
  const init = findConstInitializer(sourceFile, varName);
  if (!(init && ts.isObjectLiteralExpression(init))) return null;
  const keys = new Set();
  for (const prop of init.properties) {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
      const name = prop.name?.text ?? (ts.isStringLiteral(prop.name) ? prop.name.text : undefined);
      if (name) keys.add(name);
    }
  }
  return keys;
}

function extractSetLiteralStrings(sourceFile, varName) {
  const init = findConstInitializer(sourceFile, varName);
  if (!(init && ts.isNewExpression(init))) return null;
  const expr = init.expression;
  if (!ts.isIdentifier(expr) || expr.text !== "Set") return null;
  const arg = init.arguments?.[0];
  const arr = arg ? unwrapInitializer(arg) : null;
  if (!(arr && ts.isArrayLiteralExpression(arr))) return null;
  const values = new Set();
  for (const el of arr.elements) {
    if (ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el)) values.add(el.text);
  }
  return values;
}

function findFunctionText(sourceFile, fnName) {
  let found = null;
  function visit(node) {
    if (found) return;
    if (ts.isFunctionDeclaration(node) && node.name?.text === fnName) {
      found = node.getText(sourceFile);
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return found;
}

export function readSnapshotFamilies(root) {
  const full = join(root, SCHEMA_REL);
  if (!existsSync(full)) return null;
  const schema = JSON.parse(readFileSync(full, "utf8"));
  const defs = schema.$defs || schema.definitions || {};
  const snapEntry =
    Object.values(defs).find((d) => d?.properties?.cropTargets || d?.properties?.harvestTargets) || schema;
  const props = snapEntry?.properties || {};
  const families = new Map();
  for (const [name, propSchema] of Object.entries(props)) {
    const itemProps = resolveArrayItemProps(defs, propSchema);
    if (!itemProps) continue;
    const keys = Object.keys(itemProps);
    const hasTile = SPATIAL_TILE_FIELDS.some(([xField, yField]) => xField in itemProps && yField in itemProps);
    families.set(name, {
      name,
      hasTile,
      hasDisplayName: "displayName" in itemProps,
      hasKind: "kind" in itemProps,
      isResult: /ResultTargets$/u.test(name),
      fields: keys,
    });
  }
  return families;
}

function collectFamilyFindings(families, { labels, places, omitted, namedEntities }) {
  const findings = [];
  for (const family of families.values()) {
    if (!labels.has(family.name)) continue;
    const isOmitted = omitted?.has(family.name) ?? false;

    if (family.isResult && !isOmitted) {
      findings.push({
        code: "result_family_emitted_in_world_state",
        family: family.name,
        detail: `${family.name} is an execution result record and must be excluded from per-turn <world-state> via PER_TURN_OMITTED_TARGET_FAMILIES`,
      });
    }

    if (!(family.hasTile || family.isResult || places.has(family.name) || isOmitted)) {
      findings.push({
        code: "non_spatial_family_emitted_in_world_state",
        family: family.name,
        detail: `${family.name} has no tile coordinates in schema (${family.fields.slice(0, 6).join(",")}) and must be excluded from per-turn <world-state> via PER_TURN_OMITTED_TARGET_FAMILIES`,
      });
    }

    if (REDUNDANT_OVERLAY_FAMILIES.has(family.name) && !isOmitted) {
      findings.push({
        code: "low_signal_overlay_emitted_in_world_state",
        family: family.name,
        detail: `${family.name} duplicates an owning world entity (chests) and must be excluded from per-turn <world-state> via PER_TURN_OMITTED_TARGET_FAMILIES`,
      });
    }

    const needsEntityName =
      family.hasDisplayName &&
      !family.hasKind &&
      !NON_ENTITY_DISPLAY_NAME_FAMILIES.has(family.name) &&
      !isOmitted &&
      !(namedEntities?.has(family.name) ?? false);
    if (needsEntityName) {
      findings.push({
        code: "entity_display_name_not_registered",
        family: family.name,
        detail: `${family.name} carries schema displayName without kind and must be rendered via NAMED_ENTITY_ROW_FAMILIES`,
      });
    }
  }
  return findings;
}

function collectComposerFindings(
  families,
  { omitted, emptySummary, namedEntities, rowDisplayNameFn, machineSuffixFn, composeNearbyFn, formatCarryingFn },
) {
  const findings = [];
  if (!(namedEntities && rowDisplayNameFn.includes("NAMED_ENTITY_ROW_FAMILIES"))) {
    findings.push({
      code: "row_display_name_gated_only_on_kind",
      family: "rowDisplayName",
      detail:
        "rowDisplayName must support NAMED_ENTITY_ROW_FAMILIES instead of dropping every row lacking candidate.kind",
    });
  }

  if (namedEntities?.has("machineTargets") && /candidate\.displayName/u.test(machineSuffixFn)) {
    findings.push({
      code: "machine_suffix_duplicates_row_display_name",
      family: "machineTargets",
      detail:
        "machineTargetSuffix must not re-read candidate.displayName once machineTargets is rendered via rowDisplayName",
    });
  }

  if (!(omitted && composeNearbyFn.includes("PER_TURN_OMITTED_TARGET_FAMILIES"))) {
    findings.push({
      code: "per_turn_omission_table_unwired",
      family: "composeNearbyTargets",
      detail: "composeNearbyTargets must filter out PER_TURN_OMITTED_TARGET_FAMILIES",
    });
  }

  if (emptySummary && composeNearbyFn.includes("WORLD_STATE_EMPTY_SUMMARY_FAMILIES")) {
    for (const member of emptySummary) {
      const fam = families.get(member);
      if (omitted?.has(member) || fam?.isResult || (fam && !fam.hasTile)) {
        findings.push({
          code: "low_value_member_in_empty_summary",
          family: member,
          detail: `${member} is omitted/result/non-spatial and must not be in WORLD_STATE_EMPTY_SUMMARY_FAMILIES`,
        });
      }
    }
  } else {
    findings.push({
      code: "empty_catalog_enum_unbounded",
      family: "composeNearbyTargets",
      detail:
        "composeNearbyTargets must restrict `这一带没有：` to high-signal WORLD_STATE_EMPTY_SUMMARY_FAMILIES instead of enumerating all empty target families",
    });
  }

  if (/全都要看用 stardew_observe/u.test(formatCarryingFn)) {
    findings.push({
      code: "world_state_embeds_tool_instruction",
      family: "formatCarrying",
      detail: "formatCarrying must not embed tool coaching prose (`全都要看用 stardew_observe`) inside <world-state>",
    });
  }
  return findings;
}

export function evaluateObservationSignalValue({ root = REPO_ROOT } = {}) {
  const families = readSnapshotFamilies(root);
  const vocabPath = join(root, VOCAB_REL);
  const briefPath = join(root, BRIEF_REL);
  if (!families || families.size === 0 || !existsSync(vocabPath) || !existsSync(briefPath)) {
    return {
      blocked: `missing_inputs:families=${families?.size ?? 0},vocab=${existsSync(vocabPath)},brief=${existsSync(briefPath)}`,
      examined: 0,
      findings: [],
    };
  }

  const vocabText = readFileSync(vocabPath, "utf8");
  const briefText = readFileSync(briefPath, "utf8");
  const vocabAst = ts.createSourceFile(vocabPath, vocabText, ts.ScriptTarget.Latest, true);
  const briefAst = ts.createSourceFile(briefPath, briefText, ts.ScriptTarget.Latest, true);

  const labels = extractObjectLiteralKeys(vocabAst, "TARGET_FAMILY_LABELS") ?? new Set();
  const places = extractObjectLiteralKeys(vocabAst, "TARGET_FAMILY_PLACES") ?? new Set();
  const omitted = extractObjectLiteralKeys(vocabAst, "PER_TURN_OMITTED_TARGET_FAMILIES");
  const emptySummary = extractSetLiteralStrings(vocabAst, "WORLD_STATE_EMPTY_SUMMARY_FAMILIES");
  const namedEntities = extractSetLiteralStrings(vocabAst, "NAMED_ENTITY_ROW_FAMILIES");
  const rowDisplayNameFn = findFunctionText(vocabAst, "rowDisplayName") ?? "";
  const machineSuffixFn = findFunctionText(vocabAst, "machineTargetSuffix") ?? "";
  const composeNearbyFn = findFunctionText(briefAst, "composeNearbyTargets") ?? "";
  const formatCarryingFn = findFunctionText(briefAst, "formatCarrying") ?? "";

  if (labels.size === 0) {
    return { blocked: "empty_population:TARGET_FAMILY_LABELS", examined: 0, findings: [] };
  }

  const findings = [
    ...collectFamilyFindings(families, { labels, places, omitted, namedEntities }),
    ...collectComposerFindings(families, {
      omitted,
      emptySummary,
      namedEntities,
      rowDisplayNameFn,
      machineSuffixFn,
      composeNearbyFn,
      formatCarryingFn,
    }),
  ];

  return {
    blocked: null,
    examined: families.size,
    labelsExamined: labels.size,
    findings,
  };
}

runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: REPO_ROOT,
  evaluate: evaluateObservationSignalValue,
  blockedText: (report) => `observation_signal_value_blocked ${report.blocked}`,
  summaryText: (report) =>
    `observation_signal_value schema_families=${report.examined} labels=${report.labelsExamined} findings=${report.findings.length}`,
  formatFinding: (f) => `${f.code}:${f.family}:${f.detail}`,
});
