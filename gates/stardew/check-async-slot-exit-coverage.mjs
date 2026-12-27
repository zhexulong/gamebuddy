#!/usr/bin/env node
// source-invariant: derives all 18 BodySlot<T> members from ActiveBodySlots.cs and checks every engine-backed slot against AST exit signals, which no compiler can check across the Mod C# and engine source.
// source-expiry: when the Mod replaces multi-tick polling with direct engine event adapters
// red-proof: inject  the pre-fix FishingRod settle branch on a76a04a97^ -> unhandled_engine_exit for isFishing, isReeling, lastCatchWasJunk, exit 1 (gates/stardew/check-async-slot-exit-coverage.test.mjs)
/**
 * Async-slot exit-branch coverage gate (`ActiveBodySlots.cs` ↔ decompiled Stardew engine source).
 *
 * WHY THIS EXISTS (measured on `multiplayer-loop-804b-fork-02`, fixed in `a76a04a97`):
 * `check-engine-affordance-census.mjs` verifies entry reachability (`fish_here` calls `FishingRod.DoFunction`) and
 * `audit-stardew-state-coverage.mjs` verifies snapshot read visibility (`Farmer.IsBusyDoingSomething()`), so neither
 * saw that `LocalFishingPhase.AwaitingCatchWindow` only polled `BobberBar` and ignored the junk/seaweed
 * (`lastCatchWasJunk` + `fishCaught`) and empty-pull (`donefishingEndFunction` clearing `isFishing`/`isReeling`)
 * exits — burning 4 × 60 s real time and 7 game hours on `fish_here_catch_window_deadline_expired`.
 *
 * Usage:
 *   node gates/stardew/check-async-slot-exit-coverage.mjs [--json]
 */
// source-invariant: derives all 18 BodySlot<T> members from ActiveBodySlots.cs and checks every engine-backed slot against AST exit signals of the invoked Stardew engine method.
// source-expiry: when the Mod replaces multi-tick polling with direct engine event adapters.
// red-proof: history  replays pre-fix a76a04a97^ fishingactions.cs and catches missing junk/empty-pull exits (gates/stardew/check-async-slot-exit-coverage.test.mjs)
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Language, Parser } from "web-tree-sitter";

import {
  resolveStardewDecompileRoot,
  StardewDecompileRootMissingError,
} from "../../packages/stardew-tooling/src/stardew-decompile-root.mjs";
import { fail } from "../../tools/lib/gate-preamble.mjs";

export const gateDeclaration = {
  id: "check-async-slot-exit-coverage",
  domain: "stardew",
  tier: "l0",
  kind: "totality",
};

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SLOTS_FILE = "integrations/stardew/ActiveBodySlots.cs";
const require = createRequire(import.meta.url);
const CSHARP_GRAMMAR = require.resolve("@vscode/tree-sitter-wasm/wasm/tree-sitter-c-sharp.wasm");

/**
 * Every `BodySlot<T>` declared in `ActiveBodySlots.cs` must appear here — either checked against the Stardew engine
 * method it invokes (`kind: "engine_backed"`) or classified with a concrete reason (`kind: "non_engine"`).
 * Any `dispositions` entry must be non-stale (still emitted by the engine and not already read by the Mod methods).
 */
export const ASYNC_SLOT_BINDINGS = Object.freeze({
  Fishing: {
    kind: "engine_backed",
    engineFile: "StardewValley.Tools/FishingRod.cs",
    engineMethod: "DoFunction",
    modFile: "integrations/stardew/farmhandexecutioncontroller.fishingactions.cs",
    modMethods: ["UpdateFishingCast", "TrySettleNonBobberBarFishingCatch", "SettleFishingCast"],
    dispositions: {
      canMove:
        "Mod reads Farmer.CanMove (capitalised property wrapper) in SettleFishingCast and DescribeHeldFishingBody.",
      canReleaseTool:
        "Engine-internal cast release bookkeeping; SettleFishingCast hands the body back via doneFishing/UsingTool/CanMove.",
      favBait: "Reward-weighting flag only; never alters whether the cast finishes or opens a catch window.",
      goldenTreasure:
        "Treasure-chest bonus flag inside BobberBar; this action settles fish/junk/empty pulls without playing the bar.",
      hasDoneFucntionYet: "Engine-internal one-shot cast guard inside FishingRod.DoFunction.",
      lastCursorMotionWasMouse: "Client mouse input mode bookkeeping inside FishingRod, unrelated to cast termination.",
      PauseForSingleAnimation: "Sprite playback flag cleared by doneFishing / doneHoldingFish.",
    },
  },
  BusRide: {
    kind: "engine_backed",
    engineFile: "StardewValley.Locations/BusStop.cs",
    engineMethod: "busDriveOff",
    modFile: "integrations/stardew/farmhandexecutioncontroller.busactions.cs",
    modMethods: ["UpdateBusRide", "InvalidateBusRide"],
    dispositions: {
      drivingBack: "Bus cutscene animation flag; UpdateBusRide settles on arrival at Desert or deadline expiry.",
      drivingOff: "Bus cutscene animation flag; UpdateBusRide settles on arrival at Desert or deadline expiry.",
      paused: "BusStop sprite pause flag during cutscene playback; arrival is observed via currentLocation.",
    },
  },
  BombFuse: {
    kind: "engine_backed",
    engineFile: "StardewValley/GameLocation.cs",
    engineMethod: "explode",
    modFile: "integrations/stardew/farmhandexecutioncontroller.explosiveactions.cs",
    modMethods: ["UpdateBombFuse"],
    dispositions: {
      _mapPathDirty: "Internal GameLocation pathfinding-cache dirty flag; not an explosion completion signal.",
    },
  },
  Pet: {
    kind: "engine_backed",
    engineFile: "StardewValley/FarmAnimal.cs",
    engineMethod: "pet",
    modFile: "integrations/stardew/farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
    modMethods: ["ExecutePetAnimal", "PetRefusalReason"],
    dispositions: {
      AnimalQueryMenu:
        "Pre-guarded by PetRefusalReason (`if (animal.wasPet.Value) return farm_animal_already_petted_today`) before FarmAnimal.pet runs.",
    },
  },
  DayAdvance: {
    kind: "engine_backed",
    engineFile: "StardewValley/Game1.cs",
    engineMethod: "NewDay",
    modFile: "integrations/stardew/farmhandexecutioncontroller.lifecycleactions.cs",
    modMethods: ["UpdateActiveDayAdvance"],
    dispositions: {
      CanMove: "Managed by SleepAndAdvanceDayLifecycle / native day start rather than the outer slot switch.",
      newDay:
        "Observed by SleepAndAdvanceDayLifecycle via SMAPI Saved/DayStarted events (`ObserveDayAdvanceDayStarted`).",
      nonWarpFade: "Screen fade animation flag inside Game1.NewDay; completion is observed via DayStarted.",
      passedOut: "Mapped via active.Lifecycle.TerminalState == 'passed_out' inside UpdateActiveDayAdvance.",
    },
  },
  Active: {
    kind: "non_engine",
    reason:
      "Local movement controller lease owned by StardewBodyController; does not invoke a separate async engine callback.",
  },
  Travel: {
    kind: "non_engine",
    reason:
      "Warp arrival slot settled by SettleCompletedClientWarp on Game1.currentLocation change or deadline expiry.",
  },
  MountTransport: {
    kind: "non_engine",
    reason: "Synchronous mount/dismount wrapper tracking warp/location outcome without an endFunction state machine.",
  },
  AnimalProduct: {
    kind: "non_engine",
    reason: "Polls Game1.player.UsingTool, animal.currentProduce.Value, and inventory delta in frameloop.cs::Update.",
  },
  ToolSwing: {
    kind: "non_engine",
    reason: "Polls Game1.player.UsingTool and delegates settlement to per-action ManagedSwingSettlement callback.",
  },
  ItemUse: {
    kind: "non_engine",
    reason: "Polls Game1.player.isEating and backpack stack decrement in frameloop.cs::Update.",
  },
  ItemPickup: {
    kind: "non_engine",
    reason: "Polls inventory delta and target tile presence in frameloop.cs::Update.",
  },
  PedestalTaking: {
    kind: "non_engine",
    reason: "Polls pedestal state and inventory delta in frameloop.cs::Update.",
  },
  ContainerLock: {
    kind: "non_engine",
    reason: "Internal chest mutex wait state managed by ContainerLockOperations.Advance; no Stardew gameplay method.",
  },
  ToolApproach: {
    kind: "non_engine",
    reason: "Approach-leg movement slot handed off to CompleteToolApproach once Active clears.",
  },
  Navigate: {
    kind: "non_engine",
    reason: "Multi-map navigation state machine whose warp/arrival exits are verified by Navigation unit tests.",
  },
  NavigationCoordinator: {
    kind: "non_engine",
    reason: "In-process coordinator lease pairing Navigate and Active under one execution id.",
  },
  HazardEvade: {
    kind: "non_engine",
    reason: "Mod-local defensive movement reflex driven by UpdateHazardEvade; no async engine callback.",
  },
});

let cachedParser = null;
async function getCSharpParser() {
  if (cachedParser !== null) return cachedParser;
  await Parser.init();
  const parser = new Parser();
  parser.setLanguage(await Language.load(CSHARP_GRAMMAR));
  cachedParser = parser;
  return parser;
}

function walk(node, visit) {
  visit(node);
  for (let i = 0; i < node.childCount; i += 1) walk(node.child(i), visit);
}

function findMethod(tree, name) {
  let found = null;
  walk(tree.rootNode, (node) => {
    if (found !== null) return;
    if (node.type === "method_declaration" && node.childForFieldName("name")?.text === name) {
      found = node;
    }
  });
  return found;
}

function collectLocals(methodNode) {
  const locals = new Set();
  walk(methodNode, (node) => {
    if (node.type === "variable_declarator") {
      const id = node.childForFieldName("name");
      if (id?.text) locals.add(id.text);
    } else if (node.type === "parameter") {
      const id = node.childForFieldName("name");
      if (id?.text) locals.add(id.text);
    }
  });
  return locals;
}

function isInsideInitializer(node) {
  let cursor = node.parent;
  while (cursor !== null) {
    if (cursor.type === "initializer_expression") return true;
    if (cursor.type === "block" || cursor.type === "method_declaration") return false;
    cursor = cursor.parent;
  }
  return false;
}

/** Derive the exact `BodySlot<T>` property population from `ActiveBodySlots.cs`. */
export function deriveActiveBodySlots(slotsSource) {
  const names = new Set();
  for (const match of slotsSource.matchAll(/this\.(\w+)\s*=\s*new\s+BodySlot</gu)) {
    names.add(match[1]);
  }
  return [...names].sort();
}

/**
 * Extract AST exit signals (non-local boolean writes, `activeClickableMenu = new X`, `endFunction =` targets) from a
 * decompiled engine method and up to 2 hops of intra-file callees/callbacks — zero `if` parsing.
 */
export function extractEngineExitSignals(tree, entryMethod) {
  const seen = new Set();
  const boolFields = new Set();
  const menus = new Set();
  const callbacks = new Set();

  function visit(name, depth) {
    if (depth > 2 || seen.has(name)) return;
    seen.add(name);
    const method = findMethod(tree, name);
    if (method === null) return;
    const locals = collectLocals(method);
    const nextCalls = new Set();

    walk(method, (node) => {
      if (node.type === "assignment_expression") {
        if (isInsideInitializer(node)) return;
        const left = node.childForFieldName("left");
        const right = node.childForFieldName("right");
        const isBare = left?.type === "identifier";
        const prop = isBare ? left.text : left?.childForFieldName("name")?.text;
        if (!prop) return;
        if (isBare && locals.has(prop)) return;

        if (prop === "endFunction" && right !== null) {
          walk(right, (rn) => {
            if (rn.type === "identifier" && rn.parent?.type !== "member_access_expression" && rn.text.length > 2) {
              callbacks.add(rn.text);
              nextCalls.add(rn.text);
            }
          });
        } else if (prop === "activeClickableMenu" && right?.type === "object_creation_expression") {
          const menuType = right.childForFieldName("type")?.text;
          if (menuType) menus.add(menuType);
        } else if (right?.type === "boolean_literal") {
          boolFields.add(prop);
        }
      } else if (node.type === "invocation_expression") {
        const fn = node.childForFieldName("function");
        const callee = fn?.type === "identifier" ? fn.text : fn?.childForFieldName("name")?.text;
        if (callee && findMethod(tree, callee) !== null) nextCalls.add(callee);
      }
    });

    for (const next of nextCalls) visit(next, depth + 1);
  }

  visit(entryMethod, 0);
  return Object.freeze({
    boolFields: Object.freeze([...boolFields].sort()),
    menus: Object.freeze([...menus].sort()),
    callbacks: Object.freeze([...callbacks].sort()),
  });
}

/** Collect every member name and Menu/Bar type symbol referenced inside the named Mod methods. */
export function readModReferencedSymbols(parser, csharpSource, methodNames) {
  const tree = parser.parse(csharpSource);
  const symbols = new Set();
  for (const name of methodNames) {
    const method = findMethod(tree, name);
    if (method === null) continue;
    walk(method, (node) => {
      if (node.type === "member_access_expression") {
        const prop = node.childForFieldName("name")?.text;
        if (prop) symbols.add(prop);
      } else if (node.type === "identifier" && /(?:Menu|Bar)$/u.test(node.text)) {
        symbols.add(node.text);
      }
    });
  }
  return symbols;
}

export async function auditAsyncSlotExitCoverage({
  root = ROOT,
  decompileRoot = null,
  bindings = ASYNC_SLOT_BINDINGS,
  sourceOverrides = {},
} = {}) {
  const resolvedDecompile = decompileRoot ?? resolveStardewDecompileRoot({ repositoryRoot: root });
  const slotsSource = sourceOverrides[SLOTS_FILE] ?? readFileSync(path.join(root, SLOTS_FILE), "utf8");
  const slots = deriveActiveBodySlots(slotsSource);
  if (slots.length === 0) fail("async_slot_population_empty", `No BodySlot<T> found in ${SLOTS_FILE}.`);

  const parser = await getCSharpParser();
  const parsedEngineTrees = new Map();
  const getEngineTree = (relFile) => {
    if (parsedEngineTrees.has(relFile)) return parsedEngineTrees.get(relFile);
    const full = path.join(resolvedDecompile, relFile);
    const tree = parser.parse(readFileSync(full, "utf8"));
    parsedEngineTrees.set(relFile, tree);
    return tree;
  };

  const findings = [];
  const summary = [];
  let engineBackedCount = 0;

  for (const slot of slots) {
    const spec = bindings[slot];
    if (!spec) {
      findings.push({ code: "unmapped_async_slot", slot, detail: `Add ${slot} to ASYNC_SLOT_BINDINGS.` });
      continue;
    }
    if (spec.kind === "non_engine") {
      if (typeof spec.reason !== "string" || spec.reason.trim().length < 20) {
        findings.push({ code: "non_engine_reason_missing", slot, detail: `Explain why ${slot} has no engine exit.` });
      }
      summary.push({ slot, kind: "non_engine", exits: 0, missing: [] });
      continue;
    }
    engineBackedCount += 1;
    const engineTree = getEngineTree(spec.engineFile);
    const exits = extractEngineExitSignals(engineTree, spec.engineMethod);
    const signals = [...new Set([...exits.boolFields, ...exits.menus])].sort();
    const modSource = sourceOverrides[spec.modFile] ?? readFileSync(path.join(root, spec.modFile), "utf8");
    const modSymbols = readModReferencedSymbols(parser, modSource, spec.modMethods);
    const dispositions = spec.dispositions ?? {};
    const missing = [];

    for (const signal of signals) {
      const covered = modSymbols.has(signal);
      const hasDisposition = Object.hasOwn(dispositions, signal);
      if (!covered && !hasDisposition) {
        missing.push(signal);
        findings.push({
          code: "unhandled_engine_exit",
          slot,
          signal,
          detail: `${slot} (${spec.engineFile}::${spec.engineMethod}) writes/opens ${signal}, not read by ${spec.modMethods.join(", ")}.`,
        });
      }
    }
    for (const signal of Object.keys(dispositions)) {
      if (!signals.includes(signal)) {
        findings.push({
          code: "stale_exit_disposition",
          slot,
          signal,
          detail: `${slot} disposition '${signal}' is no longer emitted by ${spec.engineMethod}.`,
        });
      } else if (modSymbols.has(signal)) {
        findings.push({
          code: "stale_exit_disposition",
          slot,
          signal,
          detail: `${slot} disposition '${signal}' is now read directly by ${spec.modMethods.join(", ")}; remove it.`,
        });
      }
    }
    summary.push({ slot, kind: "engine_backed", exits: signals.length, missing });
  }

  for (const boundSlot of Object.keys(bindings)) {
    if (!slots.includes(boundSlot)) {
      findings.push({
        code: "stale_slot_binding",
        slot: boundSlot,
        detail: `${boundSlot} is absent from ${SLOTS_FILE}.`,
      });
    }
  }

  return Object.freeze({
    ok: findings.length === 0,
    examined: slots.length,
    engineBackedCount,
    summary,
    findings,
  });
}

async function main(argv) {
  const json = argv.includes("--json");
  let result;
  try {
    result = await auditAsyncSlotExitCoverage();
  } catch (error) {
    if (error instanceof StardewDecompileRootMissingError) {
      process.stdout.write(`stardew_async_slot_exit_coverage_skipped: ${error.message}\n`);
      return 0;
    }
    throw error;
  }
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      `async_slot_exit_coverage: examined=${result.examined} engine_backed=${result.engineBackedCount} findings=${result.findings.length}\n`,
    );
    for (const f of result.findings) {
      process.stdout.write(`  [${f.code}] ${f.slot}${f.signal ? `:${f.signal}` : ""} — ${f.detail}\n`);
    }
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    });
}
