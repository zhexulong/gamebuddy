/**
 * NO PROMPT TEXT MAY NAME AN ACTION THE PUBLISHED SURFACE NO LONGER CARRIES.
 *
 * <p>
 * POPULATION FROM THE AUTHORITY: the published action ids come from the Mod-owned surface artifact
 * (`action-surface.v1.json`) - the same file the plan compiler's vocabulary is generated from - and the declared
 * builder's own members come from `PLAN_BUILDER_OWN_MEMBERS`, so nothing here is a list somebody maintains.
 * </p>
 *
 * <p>
 * WHAT IT READS, and why each reader can drift on its own. `stardew_plan_work`'s description is prose the model plans
 * against, and `DECLARED_ACTION_TOOL_DESCRIPTIONS` is one sentence per action keyed by the action id. Both are written by
 * hand, while the actions they talk about are retired by the Mod's catalog. Measured `cadc09cb` (2026-12-05): the tree
 * still carried a sentence for `clear_tree_sapling`, an id the published surface had already dropped, so a model that read
 * the tree's own prompt was being taught a call no surface accepts.
 * </p>
 *
 * <p>
 * ASSERT A PROPERTY, NAME THE DRIFTING MEMBER: every action identifier either text declares must exist on the surface,
 * and the failure names the identifier and where it was written. A dead `chop_stump` or `travel` sentence added tomorrow is
 * the same finding as today's `clear_tree_sapling`, without an edit here.
 * </p>
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { ActionRegistration } from "./extensions/stardew/bridge/protocol.js";
import { DECLARED_ACTION_TOOL_DESCRIPTIONS } from "./extensions/stardew/tools/game-tools.js";
import { planActionsFromRegistrations, planWorkDescription } from "./extensions/stardew/tools/body-program-script.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SURFACE_PATH = resolve(
  hostRoot,
  "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);

type SurfaceAction = Readonly<{
  actionId: string;
  lifecycle: string;
  kind: string;
  argumentSchema?: Readonly<Record<string, { type: string }>>;
}>;

const SURFACE = (JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as { actions: readonly SurfaceAction[] }).actions;

/** The ids the Mod really publishes: the artifact's own list, never a subset chosen here. */
const PUBLISHED: ReadonlySet<string> = new Set(SURFACE.map((action) => action.actionId));

/** The registrations the plan vocabulary is generated from, so the description is composed by the product's own path. */
const REGISTRATIONS: readonly ActionRegistration[] = SURFACE.map((action) =>
  Object.freeze({
    actionId: action.actionId,
    familyId: "fixture_family",
    identityVersion: 1,
    lifecycle: action.lifecycle as ActionRegistration["lifecycle"],
    kind: action.kind as ActionRegistration["kind"],
    ...(action.argumentSchema === undefined
      ? {}
      : {
          descriptor: {
            argumentSchema: action.argumentSchema,
            outputFacts: {},
          },
        }),
  }),
);

/**
 * Every action identifier one text NAMES, as opposed to the words around it.
 *
 * Two shapes are declarations rather than prose: a `builder.<id>(...)` call in the description, and a vocabulary row the
 * description prints as `family: id(arg,...), id(arg,...)`. Refusal codes (`not_home`), snapshot families
 * (`cropTargets`) and field names (`occupantKind`) are not matched by either, which is why this gate needs no allow-list
 * of words: it reads the two places an action id can actually be written.
 */
function namedActionIds(text: string): readonly string[] {
  const named: string[] = [];
  // A builder call is matched only when the name carries an underscore: that is every action id and none of the builder's
  // own three members (`nodeCount`, `isFull`, `equipFor`).
  for (const match of text.matchAll(/\bbuilder\.([a-z][a-z0-9]*_[a-z0-9_]*)\(/gu)) named.push(match[1] as string);
  // The vocabulary block: one line per family, `family: id(args), id(args)`.
  for (const line of text.split("\n")) {
    const match = /^[a-z][a-z0-9_]*: (.+)$/u.exec(line);
    if (match === null || !(match[1] ?? "").includes("(")) continue;
    for (const call of (match[1] ?? "").matchAll(/(?:^|, )([A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]*)\(/gu))
      named.push(call[1] as string);
  }
  return named;
}

test("plan_work's description names only actions the published surface carries", () => {
  const description = planWorkDescription(planActionsFromRegistrations(REGISTRATIONS));
  const named = namedActionIds(description);
  // ZERO POPULATION IS BLOCKED: a description that names no action at all would pass this gate while teaching nothing.
  assert.ok(named.length > 0, "the description names no action identifier, so this gate would examine nothing");
  const dead = named.filter((id) => !PUBLISHED.has(id));
  process.stderr.write(
    `plan_work description examined · named action identifiers ${String(named.length)} · published ${String(PUBLISHED.size)} · dead ${String(dead.length)}\n`,
  );
  assert.deepEqual(
    dead.map((id) => `plan_description_names_retired_action:${id}`),
    [],
    `stardew_plan_work's description names an action the published surface no longer carries: ${dead.join(", ")}`,
  );
});

test("every declared action sentence is a sentence for an action the surface still publishes", () => {
  const keys = Object.keys(DECLARED_ACTION_TOOL_DESCRIPTIONS);
  assert.ok(keys.length > 0, "blocked: DECLARED_ACTION_TOOL_DESCRIPTIONS is empty, so nothing is described");
  const dead = keys.filter((actionId) => !PUBLISHED.has(actionId));
  process.stderr.write(
    `declared tool sentences examined ${String(keys.length)} · published ${String(PUBLISHED.size)} · dead ${String(dead.length)}\n`,
  );
  assert.deepEqual(
    dead.map((actionId) => `declared_sentence_for_retired_action:${actionId}`),
    [],
    `DECLARED_ACTION_TOOL_DESCRIPTIONS carries a sentence for a retired action id: ${dead.join(", ")} - an id the surface ` +
      "no longer publishes is a call the model is being taught that nothing accepts",
  );
});

test("the tree's own action-id list is a subset of the published surface, so a retirement reaches the compiler too", () => {
  // THE ROOT THE SENTENCES ARE KEYED BY. `STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS` is what `DECLARED_ACTION_TOOL_DESCRIPTIONS`
  // is typed against, and a retired id left in it is where a sentence for a dead action comes from. Read against the
  // Mod's artifact, so the two lists cannot disagree in silence.
  const registry = Object.keys(DECLARED_ACTION_TOOL_DESCRIPTIONS);
  const dead = registry.filter((actionId) => !PUBLISHED.has(actionId));
  assert.deepEqual(
    dead.map((actionId) => `descriptor_action_id_not_published:${actionId}`),
    [],
    `the Host's descriptor-derived action list carries an id the published surface does not: ${dead.join(", ")} - retire ` +
      "it from the registry in the same change that drops its sentence",
  );
  for (const actionId of registry) assert.ok(PUBLISHED.has(actionId), `${actionId} is in the registry and the surface`);
});
