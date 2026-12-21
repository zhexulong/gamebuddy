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
 * red-proof: inject  dropping `checkForExhaustion(` from the shared `UseNativeToolOnTile` seam adds exactly one
 *                    violation naming that seam step (exit 1); the stamina half is falsified in the sibling tests
 *                    (`a settlement formatter that stops writing it is reported`, `a nullable execution body is the
 *                    same body, not a missing one`). The unmodified tree reports no violation: the direct-dispatch
 *                    family is the `DoFunction` subset, and the four managed-swing handlers carry the consequence
 *                    through native `BeginUsingTool` -> `Farmer.useTool`
 *                    (gates/stardew/check-stardew-tool-family-stamina-evidence.test.mjs)
 */

export const gateDeclaration = {
  id: "check-stardew-tool-family-stamina-evidence",
  domain: "stardew",
  tier: "l0",
  kind: "contract",
};

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { csharpMethods } from "../../tools/lib/csharp-parser.mjs";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const ROOT = repositoryRoot(import.meta.url);

/**
 * The Mod partials one request runs through, and why each one is here.
 *
 * THE ENTRY POINTS AND THEIR EXECUTION BODIES live in the action partials. `frameloop.cs` is a member because a tool
 * action does not always mint its receipt where it is accepted: an action the engine finishes on a later frame
 * publishes its terminal from the tick handler (`animal_product_collected`,
 * farmhandexecutioncontroller.frameloop.cs:311), and every managed swing's terminal is the settlement that handler runs
 * (`swing.Settle(this, swing)` -> `RememberTerminal(... settlement.Evidence ...)`, :349). `managedtoolswing.cs` is a
 * member because the swing entry a managed action lights (`StartManagedToolSwing`, :33) and `till_soil`'s settlement
 * bearer (:58) live there.
 *
 * ADDING A FILE IS A POPULATION CHANGE and is measured as one: the family is derived from these sources, so a handler
 * that only becomes visible with a new file arrives as a missing `TOOL_FAMILY` row rather than as silence.
 */
export const STARDEW_EXECUTION_MANAGER_FILES = Object.freeze([
  "integrations/stardew/farmhandexecutioncontroller.cs",
  "integrations/stardew/farmhandexecutioncontroller.resourcetoolactions.cs",
  "integrations/stardew/farmhandexecutioncontroller.farmingconstructionactions.cs",
  "integrations/stardew/farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
  "integrations/stardew/farmhandexecutioncontroller.frameloop.cs",
  "integrations/stardew/farmhandexecutioncontroller.managedtoolswing.cs",
]);

/**
 * The one class that states each tool action's receipt detail. A managed swing's four stamina fields are written once,
 * in `FinishSettlement`, and every settlement formatter composes through it - so a walk that stops at the settlement
 * body reads a call (`ToolActionEvidence.FormatCutWeedsSettlement(`) rather than the fields it produces.
 */
export const STARDEW_TOOL_EVIDENCE_FILES = Object.freeze(["integrations/stardew/ToolActionEvidence.cs"]);

/** Every source this gate reads: the execution-manager partials plus the evidence seam. */
export const STARDEW_TOOL_FAMILY_FILES = Object.freeze([
  ...STARDEW_EXECUTION_MANAGER_FILES,
  ...STARDEW_TOOL_EVIDENCE_FILES,
]);

/** The sources this gate reads, exactly as `main` reads them: comments stripped, so a doc comment can never answer a row. */
export async function loadToolFamilySources() {
  const sources = {};
  for (const file of STARDEW_TOOL_FAMILY_FILES)
    sources[file] = withoutComments(await readFile(resolve(ROOT, file), "utf8"));
  return sources;
}

/**
 * Tool-family entries: the native side of each handler drives a real Tool
 * (DoFunction directly, or BeginUsingTool whose apex frame calls DoFunction).
 * Each of those tools deducts stamina inside DoFunction (Axe/Pickaxe/Hoe/
 * WateringCan/MilkPail/Shears); Scythe and the watering-can refill branch cost
 * 0 but must still report stamina_delta so the agent learns the fact.
 *
 * harvest_crop has TWO native routes and this entry is the scythe one
 * (`ExecuteScytheCrop` -> `ScytheCrop`); the hand pick
 * (`HoeDirt.performUseAction` Grab) is the route that spends no stamina.
 */
const TOOL_FAMILY = Object.freeze({
  RequestLocalChopTreeSource: { tool: "axe", dispatch: "DoFunction", terminal: "tree_source_chopped" },
  RequestLocalBreakRockSource: { tool: "pickaxe", dispatch: "DoFunction", terminal: "rock_source_broken" },
  RequestLocalClearHoeDirt: { tool: "pickaxe", dispatch: "DoFunction", terminal: "hoedirt_cleared" },
  RequestLocalDigArtifactSpot: { tool: "hoe", dispatch: "StartManagedToolSwing", terminal: "artifact_spot_dug" },
  RequestLocalTillSoil: { tool: "hoe", dispatch: "StartManagedToolSwing", terminal: "soil_tilled" },
  RequestLocalWaterCrop: { tool: "wateringCan", dispatch: "StartManagedToolSwing", terminal: "crop_watered" },
  RequestLocalRefillWateringCan: {
    tool: "wateringCan",
    dispatch: "StartManagedToolSwing",
    terminal: "watering_can_refilled",
  },
  RequestLocalHarvestCrop: { tool: "scythe", dispatch: "performToolAction", terminal: "scythe_crops_harvested" },
  RequestLocalCutWeeds: { tool: "scythe", dispatch: "StartManagedToolSwing", terminal: "weeds_cut" },
  RequestLocalCutGrass: { tool: "scythe", dispatch: "performToolAction", terminal: "grass_cut" },
  RequestLocalSweepScythe: { tool: "scythe", dispatch: "StartManagedToolSwing", terminal: "scythe_sweep_cut" },
  RequestLocalBreakResourceClump: { tool: "pickaxe", dispatch: "DoFunction", terminal: "clump_broken" },
  RequestLocalCollectAnimalProduct: {
    tool: "tool",
    dispatch: "StartManagedToolSwing",
    terminal: "animal_product_collected",
  },
});
export const STARDEW_TOOL_FAMILY = TOOL_FAMILY;

/**
 * The native calls that mean "this handler drives a tool", so the family can be derived from the C# rather than listed.
 *
 * `StartManagedToolSwing(` is the animated entry: it arms the tile, faces the actor and runs `BeginUsingTool` /
 * `EndUsingTool` (`farmhandexecutioncontroller.managedtoolswing.cs:33`), whose apex frame is `FredFarmer.useTool` ->
 * `CurrentTool.DoFunction`. A managed-swing action never spells `DoFunction(` itself, so without this spelling the
 * family would lose every animated handler - which is exactly what it did before the walk could see them.
 */
const TOOL_DISPATCH_CALLS = Object.freeze([
  "DoFunction(",
  "UseNativeToolOnTile(",
  "BeginUsingTool(",
  "StartManagedToolSwing(",
  "performToolAction(",
]);

/**
 * Every handler the execution-manager sources declare that drives a native tool, read from the C# itself: the body the
 * handler's own declaration runs - or a body the walk reaches from it - contains one of `TOOL_DISPATCH_CALLS`. This is
 * the authority `TOOL_FAMILY` answers to - the table is a projection of this set, so a handler the sources grow is a
 * missing row rather than a silent gap.
 *
 * A handler is a PUBLIC `Request…` declaration returning a receipt: `RequestLocalTileTarget` is the private tile-target
 * seam every walking action shares, and it is not an action a caller can address.
 */
export function toolDrivingHandlers(sources) {
  const handlers = new Set();
  for (const [name, declarations] of declarationsByName(sources)) {
    if (!name.startsWith("Request")) continue;
    const declaration = declarations.find(
      (method) => declaredType(method) === RECEIPT_TYPE && method.text.startsWith("public "),
    );
    if (declaration === undefined) continue;
    const bodies = [declaration.text, ...reachableExecutionBodies(sources, declaration.text)];
    if (bodies.some((body) => TOOL_DISPATCH_CALLS.some((call) => body.includes(call)))) handlers.add(name);
  }
  return [...handlers].sort();
}

const STAMINA_EVIDENCE_ALL = /stamina_before/;
const STAMINA_EVIDENCE_FIELDS = ["stamina_before", "stamina_after", "stamina_delta", "expected_stamina_cost"];

export const STARDEW_EXHAUSTION_FAMILY = Object.freeze(
  Object.entries(TOOL_FAMILY)
    .filter(([, entry]) => entry.dispatch === "DoFunction")
    .map(([handler]) => handler),
);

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
 * they must NOT hand-roll it. They are exempt from the seam half of the exhaustion
 * invariant by being absent from `STARDEW_EXHAUSTION_FAMILY`; both lists are
 * projections of `TOOL_FAMILY.dispatch` so a moved handler cannot leave a stale
 * family row naming a bypass that no longer exists.
 */
export const STARDEW_NATIVE_ANIMATION_FAMILY = Object.freeze(
  Object.entries(TOOL_FAMILY)
    .filter(([, entry]) => entry.dispatch === "StartManagedToolSwing")
    .map(([handler]) => handler),
);

/**
 * The three return types the stamina half of a receipt travels through, and the type of the seam.
 *
 * Keyed on the DECLARED RETURN TYPE rather than on a modifiers-plus-type spelling, because that is the one fact a walk
 * asking "does this body return a receipt" needs, and the grammar states it (`tools/lib/csharp-parser.mjs`).
 * `LocalExecutionReceipt?` and `LocalExecutionReceipt` are the same type here: `private LocalExecutionReceipt?
 * BeginGuardedLocalExecution(`, the guard preamble every walking handler starts with, is a receipt-returning body, and a
 * filter that compared the spelling could not see it at all. Measured when the tolerance was added: no row on the
 * shipped tree moves - the walk reaches `till_soil`'s execution body by name regardless - so this is a latent hole
 * closed, not the cause of the rows this gate was reporting.
 */
const RECEIPT_TYPE = "LocalExecutionReceipt";
const SETTLEMENT_TYPE = "ManagedSwingSettlement";
const EVIDENCE_TYPE = "string";
const SEAM_RETURN_TYPE = "void";
const EVIDENCE_TYPES = Object.freeze([RECEIPT_TYPE, SETTLEMENT_TYPE, EVIDENCE_TYPE]);

/**
 * How many delegation hops a walk may take. Four is the depth of the longest managed-swing path on the shipped tree:
 * handler -> shared execution body -> settlement bearer -> `ToolActionEvidence` formatter -> `FinishSettlement`, which is
 * the one body that writes the four stamina fields for an engine-animated swing.
 */
const WALK_DEPTH = 4;

/**
 * Every method declaration in `sources`, by name, in file order and then source order.
 *
 * The facts a lookup needs are a declaration's name and its return type, because the handler a request names, the
 * shared body it delegates to and the settlement that publishes its evidence are told apart by what they return. Both
 * come from the pinned C# grammar (`tools/lib/csharp-parser.mjs`), so a `}`, `{`, `"` or `'` inside a body is one leaf
 * rather than a brace to miscount, and a body written as an expression is read as the one statement it is.
 *
 * MEMOISED on the source list: the gate asks the same handful of names from every handler, and re-parsing the sources
 * per lookup is the whole cost of the gate.
 */
const DECLARATIONS = new WeakMap();

function declarationsByName(sources) {
  let index = DECLARATIONS.get(sources);
  if (index !== undefined) return index;
  index = new Map();
  for (const text of Object.values(sources)) {
    for (const method of csharpMethods(text)) {
      const bucket = index.get(method.name);
      if (bucket === undefined) index.set(method.name, [method]);
      else bucket.push(method);
    }
  }
  DECLARATIONS.set(sources, index);
  return index;
}

/** The type a declaration returns, with the nullable marker removed: `LocalExecutionReceipt?` is that receipt type. */
function declaredType(method) {
  return method.returnType.replace(/\?$/u, "");
}

/** The bodies of `name` whose declaration returns `type`, in file order and then source order. */
function declaredBodies(sources, type, name) {
  return (declarationsByName(sources).get(name) ?? [])
    .filter((method) => declaredType(method) === type)
    .map((method) => method.text);
}

/** The first body of `name` whose declaration returns `type`, or null when no source states one. */
function handlerBody(sources, type, name) {
  return declaredBodies(sources, type, name)[0] ?? null;
}

/** Every capitalised identifier a body mentions: a delegated body is CALLED (`this.ExecuteTillSoil(`) or NAMED. */
function mentionedNames(body) {
  return new Set(body.match(/[A-Z][A-Za-z0-9_]*/gu) ?? []);
}

/**
 * The bodies an action's execution actually runs through, found by following the names its own body mentions into
 * declarations of the three types the stamina half travels through.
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
 *
 * WHY IT FOLLOWS A MENTION AND NOT ONLY A `this.Name(` CALL. An engine-animated action names its settlement instead of
 * calling it: `LocalManagedSwingSpec` takes the bearer as a delegate (`SettleRefillWateringCan,`, `(manager, spec) =>
 * this.SettleCutWeeds(spec)`), and the frame loop runs it (`swing.Settle(this, swing)`) to publish the receipt. A walk
 * that followed only `this.Name(` stopped at the handler and read a managed-swing action as reporting no stamina.
 */
function reachableExecutionBodies(sources, body, depth = 0, seen = new Set()) {
  if (depth > WALK_DEPTH) return [];
  const found = [];
  for (const name of mentionedNames(body)) {
    if (seen.has(name)) continue;
    seen.add(name);
    for (const type of EVIDENCE_TYPES) {
      for (const delegated of declaredBodies(sources, type, name)) {
        found.push(delegated);
        found.push(...reachableExecutionBodies(sources, delegated, depth + 1, seen));
      }
    }
  }
  return found;
}

/** The shared seam body, or null when no execution-manager file declares it. */
function toolUseSeamBody(sources) {
  return handlerBody(sources, SEAM_RETURN_TYPE, STARDEW_NATIVE_TOOL_USE_SEAM);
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
    const body = handlerBody(sources, RECEIPT_TYPE, handler);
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
  const failures = validateToolFamilyStaminaEvidence(await loadToolFamilySources());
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
