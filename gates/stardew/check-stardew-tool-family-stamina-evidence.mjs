#!/usr/bin/env node
/**
 * Gate: every tool-family action's succeeded receipt must report the agent's
 * stamina change, because a tool use is a first-order embodied mutation.
 *
 * The native attack tree: `Game1.toolAnimationDone` calls `CurrentTool.DoFunction`
 * only when `who.Stamina > 0f` and every concrete tool (`Axe`, `Pickaxe`, `Hoe`,
 * `WateringCan`, `MilkPail`, `Shears`) deducts stamina inside `DoFunction`
 * (`Stamina -= ...`). Scythe costs 0 but the receipt must still say `stamina_after`
 * so the agent learns "this family is free".
 *
 * `action-specific` has never meant "each action bespoke"; it means "same native
 * family, same evidence shape". Causal completeness -- the world side AND the agent
 * side of the irreversible mutation -- requires both halves on the receipt.
 *
 * Tool-family entries are keyed by handler prefix and the native tool each drives.
 *
 * Second invariant: the cross-day exhaustion consequence. A vanilla swing runs
 * through `FarmerSprite` -> `Farmer.useTool`, which calls
 * `who.checkForExhaustion(oldStamina)` after `DoFunction`. That method is the ONLY
 * writer of the persistent `exhausted.Value` flag (`if (stamina <= 0f) exhausted.Value
 * = true`), and that flag halves the next morning's restored stamina
 * (`Farmer.cs` day-update: `Stamina = MaxStamina / 2 + 1`). A direct
 * game-thread `DoFunction` bypasses `Farmer.useTool`, so it must call
 * `checkForExhaustion` itself or the companion silently escapes vanilla's
 * exhaustion penalty -- an embodiment difference that is invisible in the
 * receipt without this gate.
 *
 * red-proof: inject  the shared `UseNativeToolOnTile` seam with its closing `checkForExhaustion(` step removed ->
 *                    `tool-family stamina evidence: 1 violation(s)` with `✖ UseNativeToolOnTile: the seam body must
 *                    run Farmer.useTool's `checkForExhaustion(` step in native order, after `lastClick = Vector2.Zero``,
 *                    exit 1; the unmodified tree prints `OK (every tool-family action reports stamina)`, exit 0
 *                    (tools/check-stardew-tool-family-stamina-evidence.mjs)
 */

export const gateDeclaration = {
  id: "check-stardew-tool-family-stamina-evidence",
  domain: "stardew",
  tier: "l0",
  kind: "contract",
};

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { csharpMethods } from "../../tools/lib/csharp-parser.mjs";

const ROOT = repositoryRoot(import.meta.url);
export const STARDEW_EXECUTION_MANAGER_FILES = Object.freeze([
  "integrations/stardew/farmhandexecutioncontroller.cs",
  "integrations/stardew/farmhandexecutioncontroller.resourcetoolactions.cs",
  "integrations/stardew/farmhandexecutioncontroller.farmingconstructionactions.cs",
  "integrations/stardew/farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
]);
const EXECUTION_MANAGER_FILES = STARDEW_EXECUTION_MANAGER_FILES;

/**
 * Tool-family entries: the native side of each handler drives a real Tool
 * (DoFunction directly, or BeginUsingTool whose apex frame calls DoFunction).
 * Each of those tools deducts stamina inside DoFunction (Axe/Pickaxe/Hoe/
 * WateringCan/MilkPail/Shears); Scythe and the watering-can refill branch cost
 * 0 but must still report stamina_delta so the agent learns the fact.
 *
 * harvest_crop is deliberately NOT in this family: it is a hand-pick
 * (HoeDirt.performUseAction Grab) with no tool involved, so it has no stamina
 * side-effect to report.
 */
const TOOL_FAMILY = Object.freeze({
  RequestLocalChopTreeSource: { tool: "axe", dispatch: "DoFunction", terminal: "tree_source_chopped" },
  RequestLocalBreakRockSource: { tool: "pickaxe", dispatch: "DoFunction", terminal: "rock_source_broken" },
  RequestLocalClearHoeDirt: { tool: "pickaxe", dispatch: "DoFunction", terminal: "hoedirt_cleared" },
  RequestLocalDigArtifactSpot: { tool: "hoe", dispatch: "DoFunction", terminal: "artifact_spot_dug" },
  RequestLocalTillSoil: { tool: "hoe", dispatch: "DoFunction", terminal: "soil_tilled" },
  RequestLocalWaterCrop: { tool: "wateringCan", dispatch: "DoFunction", terminal: "crop_watered" },
  RequestLocalRefillWateringCan: { tool: "wateringCan", dispatch: "DoFunction", terminal: "watering_can_refilled" },
  RequestLocalHarvestCrop: { tool: "scythe", dispatch: "performToolAction", terminal: "scythe_crops_harvested" },
  RequestLocalCutWeeds: { tool: "scythe", dispatch: "performToolAction", terminal: "weeds_cut" },
  RequestLocalCutGrass: { tool: "scythe", dispatch: "performToolAction", terminal: "grass_cut" },
  RequestLocalBreakResourceClump: { tool: "pickaxe", dispatch: "DoFunction", terminal: "clump_broken" },
  RequestLocalCollectAnimalProduct: { tool: "tool", dispatch: "BeginUsingTool", terminal: "animal_product_collected" },
});
export const STARDEW_TOOL_FAMILY = TOOL_FAMILY;

/** The native calls that mean "this handler drives a tool", so the family can be derived from the C# rather than listed. */
const TOOL_DISPATCH_CALLS = Object.freeze([
  "DoFunction(",
  "UseNativeToolOnTile(",
  "BeginUsingTool(",
  "performToolAction(",
]);

/**
 * Every handler the execution-manager sources declare that drives a native tool, read from the C# itself: the handler's
 * own body, or a body it delegates to, contains one of `TOOL_DISPATCH_CALLS`. This is the authority `TOOL_FAMILY` answers
 * to - the table is a projection of this set, so a handler the sources grow is a missing row rather than a silent gap.
 */
export function toolDrivingHandlers(sources) {
  const handlers = new Set();
  for (const text of Object.values(sources)) {
    for (const match of text.matchAll(/public LocalExecutionReceipt (Request[A-Za-z0-9_]*)\(/gu)) {
      const handler = match[1];
      const declaration = handlerBody(sources, HANDLER_DECLARATION, handler);
      if (declaration === null) continue;
      const bodies = [declaration, ...reachableExecutionBodies(sources, declaration)];
      if (bodies.some((body) => TOOL_DISPATCH_CALLS.some((call) => body.includes(call)))) handlers.add(handler);
    }
  }
  return [...handlers].sort();
}

const STAMINA_EVIDENCE_ALL = /stamina_before/;
const STAMINA_EVIDENCE_FIELDS = ["stamina_before", "stamina_after", "stamina_delta", "expected_stamina_cost"];

export const STARDEW_EXHAUSTION_FAMILY = Object.freeze([
  "RequestLocalChopTreeSource",
  "RequestLocalChopStump",
  "RequestLocalBreakRockSource",
  "RequestLocalClearHoeDirt",
  "RequestLocalDigArtifactSpot",
  "RequestLocalTillSoil",
  "RequestLocalWaterCrop",
  "RequestLocalRefillWateringCan",
  "RequestLocalBreakResourceClump",
]);

/**
 * The one shared native tool-use seam. Every direct-dispatch tool-family handler
 * routes its single `DoFunction` swing through this helper instead of hand-copying
 * vanilla `Farmer.useTool`'s closing steps. Naming the seam here is what lets the
 * exhaustion invariant be checked in two places at once: each handler must reach
 * the seam (below), and the seam itself must still run both native steps (further
 * below). Either half drifting is a failure.
 */
export const STARDEW_NATIVE_TOOL_USE_SEAM = "UseNativeToolOnTile";

/** `Farmer.useTool`'s three native steps, in their native order. */
const SEAM_REQUIRED_STEPS = Object.freeze(["DoFunction(", "lastClick = Vector2.Zero", "checkForExhaustion("]);

/**
 * Handlers that drive their tool through native `BeginUsingTool` and let the
 * game run the swing animation. The native frame ends in `Farmer.useTool`, which
 * calls `checkForExhaustion` for them -- so, unlike the direct-dispatch family,
 * they must NOT hand-roll it (a second call would be redundant, not wrong, but
 * asserting absence keeps the ownership unambiguous).
 */
export const STARDEW_NATIVE_ANIMATION_FAMILY = Object.freeze(["RequestLocalCollectAnimalProduct"]);

/** How the declarations this gate reads are spelled, from their modifiers through their return type. */
const HANDLER_DECLARATION = "public LocalExecutionReceipt";
const EXECUTION_BODY_DECLARATION = "private LocalExecutionReceipt";
const SEAM_DECLARATION = "private static void";

/**
 * Every method declaration in `sources`, by name, in file order and then source order.
 *
 * The two facts a lookup needs are a declaration's name and the modifiers-plus-return-type spelling in front of it,
 * because the handler a request names and the shared body it delegates to carry the SAME return type. Both come from
 * the pinned C# grammar (`tools/lib/csharp-parser.mjs`), so a `}`, `{`, `"` or `'` inside a body is one leaf rather
 * than a brace to miscount, and a body written as an expression is read as the one statement it is.
 *
 * MEMOISED on the source list: the gate asks the same handful of names from every handler, and re-parsing the four
 * execution-manager files per lookup is the whole cost of the gate.
 */
const DECLARATIONS = new WeakMap();

function declarationsByName(sources) {
  let index = DECLARATIONS.get(sources);
  if (index !== undefined) return index;
  index = new Map();
  for (const text of Object.values(sources)) {
    for (const method of csharpMethods(text)) {
      const bucket = index.get(method.name);
      if (bucket === undefined) index.set(method.name, [method.text]);
      else bucket.push(method.text);
    }
  }
  DECLARATIONS.set(sources, index);
  return index;
}

/** The declarations of `name` spelled `<declaration> <name>`, in file order and then source order. */
function declaredBodies(sources, declaration, name) {
  const bucket = declarationsByName(sources).get(name) ?? [];
  return bucket.filter((text) => text.startsWith(`${declaration} ${name}`));
}

/** The first declaration of `name` spelled `<declaration> <name>`, or null when no source states one. */
function handlerBody(sources, declaration, name) {
  return declaredBodies(sources, declaration, name)[0] ?? null;
}

/**
 * The bodies an action's execution actually runs through, found by following the
 * action's own `this.SomeBody(` delegations to private methods in the same sources.
 *
 * Why this exists rather than checking only the handler body: the tool family
 * deliberately has ONE execution body per action, shared by the in-range path and
 * the post-approach path (design 5.2). That makes the handler a thin wrapper --
 * admission, position-independent preconditions, then either `TryBeginToolApproach`
 * or the execution body. A wrapper is only acceptable if some body it reaches still
 * carries the whole contract, so the invariant is checked on the reachable set
 * rather than on the wrapper. Delegation cannot hide a violation: if no reachable
 * body reports the full stamina shape or routes through the seam, the action fails
 * exactly as it did before.
 */
function reachableExecutionBodies(sources, body, depth = 0, seen = new Set()) {
  if (depth > 3) return [];
  const found = [];
  for (const match of body.matchAll(/this\.([A-Z][A-Za-z0-9_]*)\(/g)) {
    const name = match[1];
    if (seen.has(name)) continue;
    seen.add(name);
    for (const delegated of declaredBodies(sources, EXECUTION_BODY_DECLARATION, name)) {
      found.push(delegated);
      found.push(...reachableExecutionBodies(sources, delegated, depth + 1, seen));
    }
  }
  return found;
}

/** The shared seam body, or null when no execution-manager file declares it. */
function toolUseSeamBody(sources) {
  return handlerBody(sources, SEAM_DECLARATION, STARDEW_NATIVE_TOOL_USE_SEAM);
}

/**
 * The seam half of the exhaustion invariant. A handler reaching the seam only
 * helps if the seam still performs vanilla `Farmer.useTool`'s steps, in that
 * order: dispatch the swing, clear the click anchor, then apply the exhaustion
 * consequence. Weakening or reordering the seam is reported here.
 */
function seamStepFailures(sources) {
  const body = toolUseSeamBody(sources);
  if (body === null)
    return [
      `${STARDEW_NATIVE_TOOL_USE_SEAM}: the shared native tool-use seam is declared in no execution-manager file, so no direct-dispatch handler can inherit Farmer.useTool's lastClick/checkForExhaustion steps`,
    ];

  const failures = [];
  let cursor = 0;
  for (let step = 0; step < SEAM_REQUIRED_STEPS.length; step += 1) {
    const required = SEAM_REQUIRED_STEPS[step];
    const index = body.indexOf(required, cursor);
    if (index < 0) {
      const after = step === 0 ? "the swing dispatch that must come first" : `\`${SEAM_REQUIRED_STEPS[step - 1]}\``;
      failures.push(
        `${STARDEW_NATIVE_TOOL_USE_SEAM}: the seam body must run Farmer.useTool's \`${required}\` step in native order, after ${after}`,
      );
      continue;
    }
    cursor = index + required.length;
  }
  return failures;
}

export function validateToolFamilyStaminaEvidence(sources) {
  const failures = [];
  const bodies = new Map();
  const allSources = Object.values(sources).join("\n");
  for (const [handler, entry] of Object.entries(TOOL_FAMILY)) {
    const body = handlerBody(sources, HANDLER_DECLARATION, handler);
    if (body === null) {
      failures.push(`handler ${handler} not found in any execution-manager file`);
      continue;
    }
    bodies.set(handler, { body, tool: entry.tool, dispatch: entry.dispatch, terminal: entry.terminal });
  }

  for (const [handler, { body, tool, dispatch, terminal }] of bodies) {
    // Some families are async (BeginUsingTool → native animation frame → terminal
    // receipt in the tick handler, not in the accept body). The succeeded receipt
    // names the terminal reasonCode as an argument, followed by an inline `$"..."`
    // evidence string inside the same constructor call. Resolve exactly that
    // statement: from the reasonCode forward to the first `);` (the constructor's
    // close). Never a fixed window, so a neighbor handler's evidence in another
    // file/statement can never satisfy this receiver.
    //
    // The contract is satisfied when ANY body the action executes through carries
    // it, so a thin wrapper delegating to a shared execution body is fine while a
    // body that actually forgets the stamina half still fails.
    const executionBodies = [body, ...reachableExecutionBodies(sources, body)];
    let scanned = body;
    const satisfying = executionBodies.find((candidate) => STAMINA_EVIDENCE_FIELDS.every((f) => candidate.includes(f)));
    if (satisfying === undefined && !STAMINA_EVIDENCE_ALL.test(body)) {
      const idx = allSources.indexOf(terminal);
      if (idx >= 0) {
        const close = allSources.indexOf(");", idx);
        const window =
          close >= 0 ? allSources.slice(Math.max(0, idx - 40), close + 2) : allSources.slice(idx, idx + 1500);
        if (window.includes("ExecutionState.Succeeded")) scanned = window;
      }
    }
    const missing = satisfying === undefined ? STAMINA_EVIDENCE_FIELDS.filter((f) => !scanned.includes(f)) : [];
    if (missing.length > 0) {
      failures.push(
        `${handler}: terminal receipt lacks ${missing.join("/")} (tool=${tool}, dispatch=${dispatch}; scanned ${scanned === body ? "handler body" : "terminal receipt"})`,
      );
    }
    // Second invariant: a directly dispatched stamina-deducting tool must set the
    // persistent exhaustion consequence the way Farmer.useTool does. Checked in two
    // halves, because the shared seam is where the consequence now lives: a handler
    // that hand-rolls a bare `DoFunction` bypasses it, and a seam that drops or
    // reorders a native step stops providing it for every caller at once.
    if (
      STARDEW_EXHAUSTION_FAMILY.includes(handler) &&
      !executionBodies.some((candidate) => candidate.includes(`${STARDEW_NATIVE_TOOL_USE_SEAM}(`))
    ) {
      failures.push(
        `${handler}: direct tool dispatch does not route through ${STARDEW_NATIVE_TOOL_USE_SEAM}(), so it bypasses Farmer.useTool's lastClick/checkForExhaustion steps and the companion escapes the vanilla cross-day exhaustion penalty`,
      );
    }
  }
  failures.push(...seamStepFailures(sources));
  return failures;
}

async function main() {
  const sources = {};
  for (const file of EXECUTION_MANAGER_FILES) {
    sources[file] = withoutComments(await readFile(resolve(ROOT, file), "utf8"));
  }
  const failures = validateToolFamilyStaminaEvidence(sources);
  if (failures.length > 0) {
    console.error(`tool-family stamina evidence: ${failures.length} violation(s)`);
    for (const f of failures) console.error(`  × ${f}`);
    process.exitCode = 1;
  } else {
    console.log("tool-family stamina evidence: OK (every tool-family action reports stamina)");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((e) => {
    console.error(`${e.message}`);
    process.exitCode = 2;
  });
}
