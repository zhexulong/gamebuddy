#!/usr/bin/env node
/**
 * EVERY ACTION HAS A HAND THAT ANSWERS IT, and the answer is not the default.
 *
 * WHY. The Mod's dispatch is per-family `request.Action switch` expressions, each ending in
 * `_ => ... "unsupported_action" ... "Blocked"` (`Handlers/ExpressionActionHandler.cs:29-35`). Registering an action and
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
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseModRegistrations, PROMOTION_PATHS } from "../../tools/promote-stardew-action.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";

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
    continue;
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
  return new Set((artifact.actions ?? []).filter((action) => action.kind === "read_only").map((action) => action.actionId));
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
  if (report.findings.length > 0) process.exitCode = 1;
  else process.stdout.write("every registered action is answered by its own handler arm\n");
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/").split("/").pop() ?? "")) main();
