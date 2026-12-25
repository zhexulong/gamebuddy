#!/usr/bin/env node
/**
 * Every published Stardew action represents ONE atomic native contract, never a preparation-variant duplicate or a
 * read-only inspection marked as a world write.
 *
 * Enforces `design/domains/stardew/action-scope-rulings.md` §9 over the derived catalog authority:
 *   1. `duplicate_action_contract`: two actions sharing `(targetFamily, effect, postcondition, nativeBinding, effects)`
 *      differ at most in caller-supplied vs self-contained preparation arguments (`slot`, `expectedTargetId`), violating
 *      minimal completeness (`clear_debris` vs `break_resource_clump`).
 *   2. `duplicate_clearing_contract`: two clearing actions over the same `(targetFamily, clearedOccupants)` cover the
 *      exact same world occupant clearance even if named with distinct postcondition labels.
 *   3. `read_inspection_declared_as_write`: an action whose handler switch delegates to a `RequestLocalInspect*` seam
 *      must declare `effect = "read"`, never `"write"` (`npc_relationship` vs `machine_inspect`).
 *
 * POPULATION: every action declared in `integrations/stardew/action-development/contracts/generated/action-surface.v1.json`,
 * paired with handler dispatches in `integrations/stardew/Handlers/*.cs` and `Clears(...)` declarations in
 * `integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs`. Zero actions examined is blocked (exit 2).
 *
 * red-proof: history  `node gates/stardew/check-stardew-action-minimality.mjs --revision c8345c615` -> `✖
 *                     duplicate_action_contract:debrisTargets` (`clear_debris`, `break_resource_clump`), `✖
 *                     duplicate_clearing_contract:debrisTargets` (`clear_debris`, `break_resource_clump`), `✖
 *                     read_inspection_declared_as_write:npc_relationship`, exit 1
 * red-proof: history  `node gates/stardew/check-stardew-action-minimality.mjs --revision 139f8006e` -> same 3
 *                     violations (`clear_debris` + `break_resource_clump`, `npc_relationship`), exit 1
 */

export const gateDeclaration = {
  id: "check-stardew-action-minimality",
  domain: "stardew",
  tier: "l0",
  kind: "totality",
};

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SURFACE_PATH = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";
const DEFINITIONS_PATH = "integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs";
const HANDLERS_DIR = "integrations/stardew/Handlers";
const ACTIVE_LIFECYCLES = new Set(["published", "live_verified"]);

/**
 * Shared-signature families whose same-row semantics are two legal player choices rather than a mutually exclusive split.
 * Each entry is a checked statement: an entry whose group disappears or whose members change fails by name.
 */
const MULTI_INTENT_SHARED_GROUPS = new Map(
  [
    [
      "worldObjectTargets|write|expectedTargetId,x,y",
      {
        actionIds: ["clear_twig", "move_placed_furniture", "rotate_furniture", "sit_seat"],
        reason:
          "one world-object tile can hold a twig or a furniture piece; clear_twig, pickup, rotation and sitting are separate self-named player choices on that family",
      },
    ],
    [
      "treeChopSourceTargets|write|expectedTargetId,slot,x,y",
      {
        actionIds: ["chop_tree", "harvest_tree_moss"],
        reason: "a mossy mature tree offers both chopping and non-destructive moss harvesting on the same row",
      },
    ],
    [
      "chests|write|chestId,expectedQualifiedItemId",
      {
        actionIds: ["chest_retrieve", "chest_store"],
        reason: "storing and retrieving are opposite transactions on the same chest",
      },
    ],
    [
      "tailoringTargets|write|expectedTargetId,leftSlot,rightSlot",
      {
        actionIds: ["dye_clothing_with_item", "tailor_clothing"],
        reason: "one tailoring bench row offers dying an existing garment or crafting a new one",
      },
    ],
  ].map(([key, value]) => [key, Object.freeze({ key, ...value })]),
);

/**
 * U1 migration debt: shared-signature groups whose target kinds are mutually exclusive, kept explicitly until converged.
 * Baseline entries fail stale if the group or its members disappear, so this table only shrinks.
 */
const U1_BASELINE = new Map(
  [
    [
      "mineEntranceTargets|write|expectedTargetId,x,y",
      { actionIds: ["enter_mine", "exit_mine"], reason: "legacy mine entrance/ladder split" },
    ],
    [
      "worldObjectTargets|write|expectedTargetId,slot,x,y",
      {
        actionIds: ["break_container", "remove_fence", "remove_placed_item"],
        reason: "legacy world-object removal triple",
      },
    ],
  ].map(([key, value]) => [key, Object.freeze({ key, ...value })]),
);

function canonicalEffectsKey(effects) {
  const declared = Array.isArray(effects?.declared)
    ? effects.declared.map((entry) => `${String(entry.class)}:${String(entry.subject)}`).sort()
    : [];
  const none = effects?.none ?? null;
  return JSON.stringify({ declared, none });
}

// source-invariant: Handler switch arms and FarmhandActionDefinitions.cs are the declarative routing/clearing authorities; no regex matches whitespace layout across lines of implementation logic.
// source-expiry: when handler routing and Clears metadata are both emitted directly into `action-surface.v1.json`.
export function parseInspectDispatchesFromHandlers(handlerFiles) {
  const inspected = new Map();
  for (const { file, text } of handlerFiles) {
    for (const match of text.matchAll(/"([a-z0-9_]+)"\s*=>[\s\S]{0,160}?RequestLocal([A-Za-z0-9_]+)/gu)) {
      const [, actionId, method] = match;
      if (method.startsWith("Inspect") || actionId.startsWith("inspect_")) {
        inspected.set(actionId, { handlerFile: file, method: `RequestLocal${method}` });
      }
    }
  }
  return inspected;
}

// source-invariant: Parses only `E("<actionId>", ..., Clears(..., <occupantExpr>), ..., "<targetFamily>")` catalog declarations from `FarmhandActionDefinitions.cs`.
// source-expiry: when `Clears` occupants are serialized in `action-surface.v1.json`.
export function parseClearingDeclarations(definitionsText) {
  const declarations = new Map();
  const lines = definitionsText.split(/\r?\n/u);
  for (const line of lines) {
    const idMatch = line.match(/^\s*(?:\}\s*)?E\("([a-z0-9_]+)"/u);
    if (!idMatch || !line.includes("Clears(")) continue;
    const actionId = idMatch[1];
    const clearsIdx = line.indexOf("Clears(");
    let depth = 0;
    let clearsEnd = -1;
    for (let i = clearsIdx + "Clears".length; i < line.length; i += 1) {
      if (line[i] === "(") depth += 1;
      else if (line[i] === ")") {
        depth -= 1;
        if (depth === 0) {
          clearsEnd = i;
          break;
        }
      }
    }
    if (clearsEnd === -1) continue;
    const clearsBody = line.slice(clearsIdx, clearsEnd + 1);
    const tail = clearsBody.split(",").pop()?.replace(/\)$/, "").trim() ?? "";
    const familyMatch = line.match(/,\s*"([A-Za-z0-9_]+)"\)\s*(?:,\s*|$)/u);
    declarations.set(actionId, {
      occupantsKey: tail,
      targetFamily: familyMatch ? familyMatch[1] : null,
    });
  }
  return declarations;
}

export function deriveSharedSignatureGroups(actions) {
  const groups = new Map();
  for (const action of Array.isArray(actions) ? actions : []) {
    if (!action?.targetFamily || !ACTIVE_LIFECYCLES.has(action.lifecycle)) continue;
    const argKeys = Object.keys(action.argumentSchema ?? {}).sort();
    const key = `${action.targetFamily}|${String(action.effect ?? "")}|${argKeys.join(",")}`;
    const existing = groups.get(key) ?? [];
    existing.push(action.actionId);
    groups.set(key, existing);
  }
  return [...groups.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([key, ids]) => ({ key, actionIds: Object.freeze([...ids].sort()) }))
    .sort((left, right) => left.key.localeCompare(right.key));
}

export function evaluateActionMinimality({
  actions,
  inspectDispatches,
  clearingDeclarations,
  assertCompleteSurface = false,
}) {
  const list = Array.isArray(actions) ? actions : [];
  if (list.length === 0) {
    return {
      status: "blocked",
      examined: 0,
      violations: [{ code: "action_minimality_empty_population", detail: "no actions in surface artifact" }],
    };
  }

  const violations = [];

  // Rule 0: U1 - every shared (targetFamily, effect, sorted argument keys) group needs a checked ruling.
  const sharedGroups = deriveSharedSignatureGroups(list);
  for (const group of sharedGroups) {
    const justified = MULTI_INTENT_SHARED_GROUPS.get(group.key);
    if (justified !== undefined) {
      if (JSON.stringify(justified.actionIds) !== JSON.stringify(group.actionIds))
        violations.push({
          code: `stale_multi_intent_ruling:${group.key}`,
          detail: `ruling names ${justified.actionIds.join(",")} but surface has ${group.actionIds.join(",")}`,
        });
      continue;
    }
    const baseline = U1_BASELINE.get(group.key);
    if (baseline !== undefined) {
      if (JSON.stringify(baseline.actionIds) !== JSON.stringify(group.actionIds))
        violations.push({
          code: `stale_u1_baseline:${group.key}`,
          detail: `baseline names ${baseline.actionIds.join(",")} but surface has ${group.actionIds.join(",")}`,
        });
      continue;
    }
    violations.push({
      code: `shared_signature_unsplit:${group.key}`,
      detail: `${group.actionIds.join(",")} share ${group.key} and have no multi-intent ruling; split by row field or justify the same-row player choice`,
    });
  }
  if (assertCompleteSurface) {
    for (const [key, ruling] of MULTI_INTENT_SHARED_GROUPS.entries()) {
      if (!sharedGroups.some((group) => group.key === key))
        violations.push({
          code: `stale_multi_intent_ruling:${key}`,
          detail: `multi-intent ruling names ${ruling.actionIds.join(",")} but no shared group exists`,
        });
    }
    for (const [key, baseline] of U1_BASELINE.entries()) {
      if (!sharedGroups.some((group) => group.key === key))
        violations.push({
          code: `stale_u1_baseline:${key}`,
          detail: `U1 baseline entry ${baseline.actionIds.join(",")} is no longer a shared group and must be removed`,
        });
    }
  }

  // Rule 1: Two actions sharing (targetFamily, effect, postcondition, nativeBinding, effects) violate minimality.
  const contractBuckets = new Map();
  for (const action of list) {
    if (!action?.targetFamily) continue;
    const key = JSON.stringify([
      action.targetFamily,
      action.effect ?? "",
      action.postcondition?.name ?? "",
      action.nativeBinding ?? "",
      canonicalEffectsKey(action.effects),
    ]);
    if (!contractBuckets.has(key)) contractBuckets.set(key, []);
    contractBuckets.get(key).push(action);
  }
  for (const bucket of contractBuckets.values()) {
    if (bucket.length <= 1) continue;
    const ids = bucket.map((entry) => entry.actionId).sort();
    violations.push({
      code: `duplicate_action_contract:${bucket[0].targetFamily}`,
      detail: `${ids.join(",")} share (targetFamily=${bucket[0].targetFamily}, effect=${bucket[0].effect}, postcondition=${bucket[0].postcondition?.name ?? "none"}, nativeBinding=${bucket[0].nativeBinding ?? "none"}, same effects) and differ only by preparation arguments`,
    });
  }

  // Rule 2: Two clearing actions targeting the exact same (targetFamily, clearedOccupants) duplicate clearance.
  const clearBuckets = new Map();
  for (const [actionId, decl] of clearingDeclarations.entries()) {
    const surfaceRow = list.find((entry) => entry.actionId === actionId);
    const family = surfaceRow?.targetFamily ?? decl.targetFamily;
    if (!family || !decl.occupantsKey) continue;
    const key = `${family}|${decl.occupantsKey}`;
    if (!clearBuckets.has(key)) clearBuckets.set(key, []);
    clearBuckets.get(key).push(actionId);
  }
  for (const [key, ids] of clearBuckets.entries()) {
    if (ids.length <= 1) continue;
    const [family, occupants] = key.split("|");
    violations.push({
      code: `duplicate_clearing_contract:${family}`,
      detail: `${ids.slice().sort().join(",")} declare identical Clears(${occupants}) on ${family}`,
    });
  }

  // Rule 3: An inspection handler (`RequestLocalInspect*`) cannot declare `effect: "write"`.
  for (const action of list) {
    const inspect = inspectDispatches.get(action.actionId);
    if (!inspect) continue;
    if (action.effect !== "read") {
      violations.push({
        code: `read_inspection_declared_as_write:${action.actionId}`,
        detail: `${action.actionId} dispatches to read-only handler ${inspect.method} (${inspect.handlerFile}) yet declares effect=${action.effect}`,
      });
    }
  }

  return {
    status: violations.length === 0 ? "passed" : "failed",
    examined: list.length,
    inspectCount: inspectDispatches.size,
    clearingCount: clearingDeclarations.size,
    sharedGroups: sharedGroups.length,
    violations,
  };
}

function readTreeAtRevision(root, revision) {
  const readGit = (relPath) => execFileSync("git", ["show", `${revision}:${relPath}`], { cwd: root, encoding: "utf8" });
  const surface = JSON.parse(readGit(SURFACE_PATH));
  const definitions = withoutComments(readGit(DEFINITIONS_PATH));
  const filesOutput = execFileSync("git", ["ls-tree", "--name-only", revision, `${HANDLERS_DIR}/`], {
    cwd: root,
    encoding: "utf8",
  });
  const handlerFiles = filesOutput
    .split(/\r?\n/u)
    .filter((file) => file.endsWith(".cs"))
    .map((file) => ({ file, text: withoutComments(readGit(file)) }));
  return { surface, definitions, handlerFiles };
}

function readCurrentTree(root, surfaceOverridePath = null) {
  const surfacePath = surfaceOverridePath ? path.resolve(root, surfaceOverridePath) : path.join(root, SURFACE_PATH);
  const surface = JSON.parse(readFileSync(surfacePath, "utf8"));
  const definitions = withoutComments(readFileSync(path.join(root, DEFINITIONS_PATH), "utf8"));
  const handlersAbs = path.join(root, HANDLERS_DIR);
  const handlerFiles = readdirSync(handlersAbs)
    .filter((name) => name.endsWith(".cs"))
    .map((name) => ({
      file: `${HANDLERS_DIR}/${name}`,
      text: withoutComments(readFileSync(path.join(handlersAbs, name), "utf8")),
    }));
  return { surface, definitions, handlerFiles };
}

export function runMinimalityGate({ root = REPOSITORY_ROOT, revision = null, surfacePath = null } = {}) {
  const loaded = revision ? readTreeAtRevision(root, revision) : readCurrentTree(root, surfacePath);
  const inspectDispatches = parseInspectDispatchesFromHandlers(loaded.handlerFiles);
  const clearingDeclarations = parseClearingDeclarations(loaded.definitions);
  return evaluateActionMinimality({
    actions: loaded.surface.actions,
    inspectDispatches,
    clearingDeclarations,
    assertCompleteSurface: true,
  });
}

function parseArgs(argv) {
  let revision = null;
  let surfacePath = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--revision" && argv[i + 1]) {
      revision = argv[++i];
    } else if (argv[i] === "--surface" && argv[i + 1]) {
      surfacePath = argv[++i];
    }
  }
  return { revision, surfacePath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const verdict = runMinimalityGate(args);
  console.log(
    `stardew_action_minimality: actions examined ${String(verdict.examined)} · inspect handlers ${String(verdict.inspectCount ?? 0)} · clearing rows ${String(verdict.clearingCount ?? 0)} · shared groups ${String(verdict.sharedGroups ?? 0)} · violations ${String(verdict.violations.length)}`,
  );
  for (const violation of verdict.violations) {
    console.log(`✖ ${violation.code}: ${violation.detail}`);
  }
  if (verdict.status === "blocked") process.exit(2);
  if (verdict.status !== "passed") process.exit(1);
}
