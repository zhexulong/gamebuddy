#!/usr/bin/env node
/**
 * EVERY ACTION HAS A HAND THAT ANSWERS IT, and the answer is not the default.
 *
 * WHY. The Mod's dispatch is per-family `request.Action switch` expressions, each ending in
 * `_ => ... "unsupported_action" ... "Blocked"` (`Handlers/ExpressionActionHandler.cs:Execute`). Registering an action and
 * never adding its arm is therefore SILENT: the catalog publishes it, the surface artifact publishes its descriptor, the
 * Host mounts its tool, the model is told it exists - and every call comes back `unsupported_action`. That is the exact
 * shape Gate B of `design/tasks/active/companion-proactive-life-and-posture-plan.md` names: "冻结的四原语须在 descriptor、
 * handler、wire、可见性各层同时存在", and the layer that was unguarded is this one.
 *
 * THE POPULATION IS DERIVED FROM TWO AUTHORITIES, never a hand list:
 *   - the Mod catalog (`FarmhandActionDefinitions.cs`), through the promotion tool's own `parseModRegistrations`, so an
 *     action drafted into the catalog is under this gate by existing;
 *   - the handler arms (`integrations/stardew/Handlers/*.cs`), through the switch-arm spelling the handlers actually use.
 *
 * BOTH DIRECTIONS ARE FINDINGS, because each is its own defect: a registration with no arm is an action that always
 * answers `unsupported_action` (`handler_arm_missing`), and an arm with no registration is a hand nothing can reach
 * (`handler_arm_unregistered`) - dead code that also hides a second typo, since the switched id and the registered id
 * then differ by one character and only one of them is ever exercised.
 *
 * THE ONE DECLARED EXCEPTION is `READ_ONLY_ACTION_IDS`: those are answered by the read-only lane rather than an execution
 * arm, and they are read from the surface artifact's own `kind` field rather than written here.
 */
// red-proof: inject  deleting one arm from its family switch
//   (`"stand_up" => this.executions.RequestLocalStandUp(...)` in
//   `integrations/stardew/Handlers/ExpressionActionHandler.cs`) -> `handler_arm_missing:stand_up`, exit 1; restore it and
//   the gate is green again. Watched 2026-12-07 on this checkout.
//
// source-invariant: the Mod's dispatch is per-family `request.Action switch` expressions, so "this action has a hand"
//   exists only as a spelling in C# source - the compiler cannot require one switch arm per catalog registration across
//   files. This gate reads the catalog through the promotion tool's own parser and the arms through that switch spelling.
// source-expiry: when the Mod generates its dispatch from the catalog (or the catalog from the arms) so the compiler or
//   the generator owns the pairing, retire this gate and read the generated table instead

export const gateDeclaration = {
  id: "check-stardew-handler-arm-coverage",
  domain: "stardew",
  tier: "l1",
  kind: "totality",
};

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { PROMOTION_PATHS, parseModRegistrations } from "../../tools/promote-stardew-action.mjs";

export const ROOT = repositoryRoot(import.meta.url);
export const HANDLER_DIRECTORY = "integrations/stardew/Handlers";
export const SURFACE_ARTIFACT = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";

/** The arm spelling every handler family uses: `"<action id>" => ...` inside its `request.Action switch`. */
const ARM = /^\s*"([a-z][a-z0-9_]{1,127})"\s*=>/gmu;

export function handlerArmIds(handlerSources) {
  const arms = new Map();
  for (const [file, source] of handlerSources)
    for (const match of withoutComments(source).matchAll(ARM)) {
      const id = match[1];
      const owners = arms.get(id) ?? [];
      owners.push(file);
      arms.set(id, owners);
    }
  return arms;
}

/**
 * The gate itself, pure over the three sources so the falsifier suite injects a half-wired action into the real shapes
 * instead of editing the Mod.
 */
export function checkHandlerArmCoverage({ catalogSource, handlerSources, readOnlyActionIds }) {
  const findings = [];
  const registrations = parseModRegistrations(String(catalogSource ?? ""));
  if (registrations.length === 0) findings.push("handler_arm_population_empty");
  const arms = handlerArmIds(handlerSources);
  if (arms.size === 0) findings.push("handler_arm_table_unreadable");
  const registered = new Set();
  for (const { actionId } of registrations) {
    registered.add(actionId);
    if (readOnlyActionIds.has(actionId)) continue;
    if (!arms.has(actionId)) findings.push(`handler_arm_missing:${actionId}`);
  }
  for (const [actionId, owners] of arms) {
    if (registered.has(actionId)) continue;
    findings.push(`handler_arm_unregistered:${actionId}:${owners.join(",")}`);
  }
  // ONE ARM PER ACTION: two families answering the same id means the second is unreachable, because the family is chosen
  // by the registration's own handler group.
  for (const [actionId, owners] of arms)
    if (owners.length > 1) findings.push(`handler_arm_ambiguous:${actionId}:${owners.join(",")}`);
  return Object.freeze({
    schema: "gamebuddy-stardew-handler-arm-coverage/v1",
    examined: registrations.length,
    readOnly: registrations.filter(({ actionId }) => readOnlyActionIds.has(actionId)).length,
    arms: arms.size,
    findings,
  });
}

function readOnlyIdsFromArtifact(root) {
  const artifact = JSON.parse(readFileSync(join(root, SURFACE_ARTIFACT), "utf8"));
  return new Set(
    (artifact.actions ?? []).filter((action) => action.kind === "read_only").map((action) => action.actionId),
  );
}

export function auditHandlerArmCoverage(root = ROOT) {
  const catalogSource = withoutComments(readFileSync(join(root, PROMOTION_PATHS.modCatalog), "utf8"));
  const directory = join(root, HANDLER_DIRECTORY);
  const handlerSources = new Map(
    readdirSync(directory)
      .filter((name) => name.endsWith(".cs"))
      .map((name) => [`${HANDLER_DIRECTORY}/${name}`, readFileSync(join(directory, name), "utf8")]),
  );
  return checkHandlerArmCoverage({ catalogSource, handlerSources, readOnlyActionIds: readOnlyIdsFromArtifact(root) });
}

function main() {
  const report = auditHandlerArmCoverage();
  process.stdout.write(
    `handler arms: registrations ${String(report.examined)} · read-only ${String(report.readOnly)} · arms ${String(
      report.arms,
    )} · findings ${String(report.findings.length)}\n`,
  );
  for (const finding of report.findings) process.stdout.write(`  ${finding}\n`);
  // THE VERDICT BLOCK, because a gate in the harness registry is read as a self report: the population it derived,
  // the two directions it checked, and the findings by name. A gate that printed prose would be unreadable there.
  process.stdout.write(
    `${JSON.stringify({
      gate: "stardew_handler_arm_coverage",
      mode: "contract",
      status: report.findings.length === 0 ? "passed" : "failed",
      examined: report.examined,
      readOnly: report.readOnly,
      arms: report.arms,
      findings: report.findings,
    })}\n`,
  );
  if (report.findings.length > 0) process.exitCode = 1;
  else process.stdout.write("every registered action is answered by its own handler arm\n");
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/").split("/").pop() ?? "")) main();
