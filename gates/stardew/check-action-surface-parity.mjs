#!/usr/bin/env node
/**
 * An action the companion can INTEND is an action every surface on the way to the game accepts.
 *
 * WHY. Five instances in two days, one shape: the layer that let the companion say a thing and the layer that refused
 * it disagreed, and each was found by a human noticing rather than by a check.
 *
 *   charge        the wire required `charge` on `till_soil`; the tool schema did not offer it, so a schema-conformant
 *                 call was refused `invalid_args` before the bridge, and the plan example printed the same call.
 *   sweep_scythe  the catalog carried the action, the completion contract named it and the wire validated it, and no
 *                 tool mounted it - a registered, advertised capability with nothing recording that it was absent.
 *   for_each      the grammar accepted `family`/`query` and the Mod answered `for_each_source_unavailable:<kind>`.
 *   express_emote the prompt named `stardew_express_emote` and no surface mounted it.
 *   refusalDetail the Mod put a field on `partially_succeeded` and the Host refused `invalid_body_program_result`.
 *
 * Two of those pairs have a gate now (tool schema vs wire, plan example vs wire, both in
 * `host/src/game-tools-argument-contract.test.ts`). The matrix as a whole did not, so this gate is that matrix: one
 * (action, argument) cell, every surface that must carry it, and the surface that does not named by name.
 *
 * THE POPULATION IS THE ACTION CATALOG, CROSSED WITH THE SURFACES IT MUST CROSS. The catalog
 * (`action-surface.v1.json`) is the Mod's published descriptor surface and states each action's `lifecycle`, `kind` and
 * `argumentSchema`; every other surface is read from its OWN authority, never from a hand list here:
 *
 *   catalog       the descriptor requirements: `actions[].argumentSchema` and `actions[].kind`/`lifecycle`.
 *   wire          the Host's request validator: the key-set row of each key in `EXECUTION_REQUEST_ARGUMENT_RULES`
 *                 (`host/src/games/stardew/bridge/protocol.ts`) - `exactArgs([...], code)`, or `exactArgsExceptResolved([...], <list>, code)`
 *                 whose second argument names the arguments a caller may OMIT - followed through a shared frozen row list
 *                 (`REMOVES_PLACED_OBJECT`) and through `textOnlyRow`, because three actions reference a list by name and
 *                 two delegate to a helper. The whole-number ranges the same rows pin are `executionRequestIntegerBounds`,
 *                 which the tool schema reads rather than restating (`declaredIntegerArgument`).
 *   plan-grammar  `body-program-script.ts`: which actions a script may name at all, from the grammar's own published
 *                 admission rule (`PLAN_ACTION_LIFECYCLES`, `PLAN_ARGUMENT_TYPES`, and the registry's
 *                 `EXPRESSION_ONLY_ACTION_IDS` through `isExpressionOnlyAction`, applied in
 *                 `planActionsFromRegistrations`). Its per-action argument vocabulary is `declaredArgumentsOf(registration)`
 *                 - the same descriptor the catalog projects - so this gate reads THAT DEPENDENCY and blocks if the
 *                 grammar stops deriving from the descriptor, or adds a `continue` beside its three declared filters;
 *                 inventing a second copy of the names here would be the drift the gate exists to catch.
 *   tool-schema   `game-tools.ts`: the parameters each mounted Game Action tool declares, either inline
 *                 (`parameters: Type.Object({...})`) or from the descriptor (`buildCandidateToolSchema`), whose per-action
 *                 arms are read here and whose fallback is `declaredArgumentNames(descriptor)`. The caller-identity fields
 *                 (`requestId`, `idempotencyKey`) are the ones `callerRequestIds` reads - a declaration, not a list.
 *   tool-args     the same mounts, one layer further: the arguments `toArgs` forwards to the wire, read from the
 *                 DECLARATION it derives from rather than from the syntax it is written in - its own object literal, the
 *                 frozen table it names (`forwardDeclaredArguments(TILE_TARGET_ARGUMENTS, params)`, declared in
 *                 `host/src/games/stardew/tools/action-registry.ts`), or the action's descriptor (`declaredArguments(descriptor, params)`),
 *                 whose arguments the catalog already projects. A schema that declares an argument the projector drops is
 *                 an intent the tool accepts and silently discards, which is instance `charge`'s second half; and a mount
 *                 that forwards names is a claim about its action, so a forwarded set that differs from the action's own
 *                 declared arguments is `tool_args_disagrees_with_declaration:<action>`.
 *   mod           the Mod's reader: `BridgeProtocol.ExecutionArgumentProperties(action)`, the function
 *                 `TryDeserializeExecutionRequest` requires to match the frame's `args` exactly. It DERIVES its names from
 *                 the action's catalogue row (2026-12-10), so this gate follows that derivation - the source must still
 *                 build them from `FarmhandActionCatalog.Registrations` filtered by `FarmhandOperationKind.Execution`,
 *                 projecting `.Descriptor.Arguments` - and reads the surface from the same catalogue the `catalog` surface
 *                 is read from. A body this reader cannot see the derivation in BLOCKS; it never reads as agreement.
 *
 * THE PROPERTY, per (action, argument): if any surface that carries the action admits an argument, every surface that
 * carries it must admit it, or the one that does not is named -
 *
 *   surface_refuses_what_another_accepts:<action>:<argument>:<refusingSurface>:<admittingSurface>
 *
 * one line per refusing surface, so an argument two surfaces drop is two lines and not one. The admitting surface named is
 * the first in alphabetical order, which is a spelling of "this is not a complaint about the other one".
 *
 * READING THROUGH A DECLARATION, NOT THROUGH SYNTAX (2026-11-13). Six mounts stopped spelling their argument names twice
 * and began forwarding `TILE_TARGET_ARGUMENTS`; eight more resolved their own descriptor inside a loop. This gate parsed
 * the call's syntax, found no literal, and blocked with `tool_args_unreadable` on fourteen actions that were correct -
 * the reading depended on HOW a mount was written. It now follows the declaration the mount names, so both shapes resolve
 * to the same set for the same action, and the only thing still blocked is a declaration this reader cannot read.
 *
 * THE KEY SET IS REQUIRED ∪ OPTIONAL, AND THIS READER ASSUMED IT WAS ALL REQUIRED (2026-11-25). `8264f967` let the five
 * tile-addressed actions leave `expectedTargetId` to the executor, through `exactArgsExceptResolved(names, resolvable,
 * refusal)`; this reader looked for the literal call `exactArgs(` whose ONE argument is the key list, so a rule named
 * anything else resolved to null and fourteen actions blocked with `wire_argument_key_set_unreadable`. The block was
 * right - unreadable must never read as agreement - and the READING was what was wrong: an optional argument is part of
 * the key set, and the wire states it twice (`argumentNames` is `required ∪ optional`, `resolvableArguments` is the
 * optional half). Both halves are read per action now, and a rule this reader still cannot resolve - an unknown
 * construction, a list this source does not declare, an optional name outside the set it is subtracted from - keeps
 * exactly the block it had.
 *
 * THE OPTIONAL HALF IS COMPARED TOO, WHICH IS THE PART NOBODY TESTED. A key set says which names travel; the optional
 * half says which of them may be LEFT OUT, and the catalogue states the same permission per argument
 * (`argumentSchema[name].resolvedAtExecution`). A surface that still REQUIRES an argument the wire lets be omitted
 * refuses, on the omitted form, a call the wire admits -
 *
 *   surface_requires_what_another_calls_optional:<action>:<argument>:<requiringSurface>:<wire>
 *
 * The opposite direction - a descriptor permitting an omission the wire still demands - is MEASURED AND PRINTED rather
 * than failed: it is the wire being stricter than its own publication, `host/src/protocol-catalog-agreement.test.ts`
 * already counts it and calls it its own unit, and printing the size here is what stops this gate's green from being read
 * as closing it.
 *
 * THE LIFECYCLE RULE, per (action, surface): an action absent from a surface is `surface_silently_omits_action:<action>:
 * <surface>` unless TWO things hold - a declaration says why it is absent, and the action has a route to the actor
 * somewhere else. Both are read, never restated:
 *   - `kind: "read_only"` - the wire, the Mod's execution reader and the Game Action tools all take EXECUTION actions;
 *     a read-only action (`observe_scene`, `inspect_world_map`, `find_destination`) is not one.
 *   - the grammar's own admission rule - `experimental` is not nameable in a plan, an action carrying an argument type
 *     the grammar's value contracts do not cover is not either, neither is one the registry declares EXPRESSION-ONLY
 *     (`EXPRESSION_ONLY_ACTION_IDS`, because a gesture is one step by nature and queues behind the plan's work steps), and
 *     neither is an action the grammar excludes by a NAMED CONSTANT (`EQUIP_TOOL_ACTION_ID`: a step that equips is undone
 *     by the step it precedes). The rule is ATTRIBUTION, not a count of reasons: whatever the grammar skips has to be
 *     named by one of those declarations, and a skip spelled as a string literal is red - see the 2026-11-25 note above.
 * That is precisely the `sweep_scythe` shape: `experimental`, present in three surfaces and absent from a fourth with
 * nothing recording the intent. A lifecycle is NOT a declaration for the tool surfaces - staging an experimental action is
 * an explicit mount (`isModDescriptorComplete`) and an omission is what this gate exists to name.
 *
 * A DECLARATION IS ONLY AN EXCUSE WHILE THE ACTION HAS A ROUTE (2026-11-14). Until this pass the rule above was
 * unconditional: `plan-grammar-lifecycle 4` and `expression-only 2` were printed as explained while nothing asked whether
 * those actions could be reached at all. They can - `keepsOwnToolOnPlanSurface` (`host/src/action-policy/plan-surface.ts`) keeps a
 * mounted tool for exactly the actions the plan cannot carry - but that was taken on faith, and a declaration that names
 * no destination is how `sweep_scythe` disappeared: three surfaces, no tool, nothing said. So an omission keeps its
 * declaration only while a route for the action is read out of the tool source; without one the surface is
 * `surface_silently_omits_action:<action>:<surface>` again and the action is `action_has_no_route:<action>` once.
 *
 * THE ROUTE, per action, from the tool source this gate already reads - never from a list here:
 *   - a per-action mount (`makeGameActionTool({...})`), labelled by its `name:` member;
 *   - a hand-written constant tool whose `execute` names the one catalog action it performs - `stardew_read_scene` names
 *     `observe_scene` through `readOnlyRefusal`, `stardew_inspect_world_map` and `stardew_find_destination` through
 *     `operation:`. A block naming no catalog action, or more than one, is attributed to none: an unrouted action is loud,
 *     a wrongly routed one hides the defect.
 *
 * ZERO POPULATION IS BLOCKED, NEVER GREEN. `actions examined 0`, any surface that read nothing, and any reader that could
 * not resolve an action's argument set are all `blocked` (exit 2) with the authority named, and the run prints how many
 * actions came from EACH authority - so a shrinking catalog cannot look like a clean matrix. It also prints how many
 * actions have a route and how many have none: `with no route 0` beside `examined 0` is still blocked.
 *
/**
 * WHAT THIS GATE DOES NOT COVER, said out loud so a green run is not read as covering it.
 *
 * The family it is built for has five instances and this matrix is one answer to it, not the whole family:
 *   - VALUE-level constraints. This compares which arguments a surface admits, never the enum or the range it admits them
 *     in. Those have one authority each and are already read from it: the tool schema takes its whole-number ranges from
 *     `executionRequestIntegerBounds` (`declaredIntegerArgument`), asserted by
 *     `host/src/game-tools-argument-contract.test.ts`.
 *   - The JSON wire schema's action enum (`protocol/bridge-v1.schema.json`), which is where `sweep_scythe` was missing
 *     from the fourth place. `tools/check-stardew-action-promotion.mjs` owns it (`missing_schema_execution_action`);
 *     reading it again here would be a second spelling of one fact.
 *   - `for_each` sources and `where` tests: the grammar's loop document against the Mod's expansion
 *     (`for_each_source_unavailable:<kind>`) is not a per-action argument, so no surface in this matrix carries it.
 *   - Frame fields (`partially_succeeded` + `refusalDetail`): `tools/check-cross-language-wire-parity.mjs` and
 *     `tools/check-refusal-detail-state-parity.mjs` own those, by frame.
 * `express_emote` IS covered, and was one of the five: it is an action with an `emote` argument, its mount is conditional
 * on `isModDescriptorComplete`, and a mount that silently stops happening is `surface_silently_omits_action`.
 *
 * VERDICT. `actions examined N · surfaces S · pairs checked P`, then the population per authority, then
 * `actions with a route M · with no route J`, then the omission declarations it used, then one line per action a route
 * explains, then one line per finding. Exit 0 agree, 1 drift, 2 blocked.
 *
 * USAGE
 *   node tools/check-action-surface-parity.mjs            # the matrix; exit 1 on drift, 2 when blocked
 *   node tools/check-action-surface-parity.mjs --json     # the whole report
 *   node tools/check-action-surface-parity.mjs --root DIR # read another checkout (the falsifier's own tree)
 *
 * red-proof: history  the pre-0d4ce1b2 tree, where the tool schema and the projector omitted `charge` on `till_soil` and
 *   `water_crop` while the wire required it -> `surface_refuses_what_another_accepts:till_soil:charge:tool-schema:wire`
 *   (tools/check-action-surface-parity.test.mjs)
 * red-proof: history  the pre-8c53105e tree, where the catalog carried `sweep_scythe` and no tool mounted it ->
 *   `surface_silently_omits_action:sweep_scythe:tool-schema` (tools/check-action-surface-parity.test.mjs)
 * red-proof: inject  a per-action tool mount deleted -> `surface_silently_omits_action:put_item_in_fish_tank:
 *   plan-grammar` and `action_has_no_route:put_item_in_fish_tank`, where the same tree answered `plan-grammar-lifecycle`
 *   while that mount existed (tools/check-action-surface-parity.test.mjs)
 * red-proof: inject  the grammar's expression filter replaced by a hand-written id test ->
 *   `plan_grammar_vocabulary_not_descriptor_derived:undeclared_skip:*` (tools/check-action-surface-parity.test.mjs)
 * red-proof: inject  a catalogue row that stops declaring `expectedTargetId` resolved at execution ->
 *   `surface_requires_what_another_calls_optional:water_crop:expectedTargetId:catalog:wire`
 *   (tools/check-action-surface-parity.test.mjs)
 * red-proof: inject  a wire rule whose key-set construction this reader does not know, and a wire whose every rule is
 *   such a rule -> `wire_argument_key_set_unreadable:ride_bus`, `wire_argument_key_sets_none_readable:<n>`
 *   (tools/check-action-surface-parity.test.mjs)
 * red-proof: inject  a fifth plan exclusion written as a string literal BESIDE the one `EQUIP_TOOL_ACTION_ID` declares ->
 *   `plan_grammar_vocabulary_not_descriptor_derived:undeclared_skip:*` (tools/check-action-surface-parity.test.mjs)
 * red-proof: inject  an argument deleted from a mount's `toArgs`, a key deleted from the wire declaration, an arm
 *   deleted from the Mod's switch, a `continue` added beside the grammar's declared filters, a `toArgs` this reader
 *   cannot enumerate, an argument deleted from the frozen table a forwarded mount names, and an empty source tree ->
 *   `surface_refuses_what_another_accepts:<action>:<argument>:tool-args:*`,
 *   `tool_args_disagrees_with_declaration:<action>`, `surface_silently_omits_action:<action>:wire|mod`,
 *   `plan_grammar_vocabulary_not_descriptor_derived:undeclared_skip:*`, `tool_args_unreadable:<action>`,
 *   `action_surface_population_empty` (tools/check-action-surface-parity.test.mjs)
 */

export const gateDeclaration = {
  id: "check-action-surface-parity",
  domain: "stardew",
  tier: "l1",
  kind: "contract",
};

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);

export const PATHS = Object.freeze({
  catalog: "integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
  wire: "host/src/games/stardew/bridge/protocol.ts",
  planGrammar: "host/src/games/stardew/tools/body-program-script.ts",
  planAtomicBuilder: "host/src/games/stardew/tools/body-program-atomic-builder.ts",
  // The lifecycle set the grammar admits moved to the kernel: `PLAN_ACTION_LIFECYCLES` is one declaration both layers ask,
  // so the gate reads it where it now lives rather than reporting the population as empty.
  planLifecycles: "host/src/plan-lifecycles/plan-action-lifecycles.ts",
  toolSchema: "host/src/games/stardew/tools/game-tools.ts",
  mod: "integrations/stardew/src/Core/Protocol/BridgeProtocol.cs",
  // Not an ARGUMENT surface: the declarations a mounted tool FORWARDS by name, the two files that decide which of the
  // built tools the live Game surface really DELIVERS, and the Host's own action tables. Read because `tool-args` must
  // follow the declaration a mount names, because a tool that is built and never mounted is not a face the model can be
  // handed, and because the ids the Host PUBLISHES are compared with the catalog below rather than trusted.
  actionRegistry: "host/src/games/stardew/tools/action-registry.ts",
  planSurfaceComposition:
    "host/src/composition/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
  planSurfaceFilter: "host/src/runtime-core.internal.ts",
  // WHERE THE PLAN-SURFACE PREDICATE ACTUALLY LIVES. It used to be exported from the action registry beside the tables, which is
  // why this gate read it there; after the kernel game-seam refactor the registry kept a dead copy and the live rule moved here.
  planSurfacePredicate: "host/src/action-policy/plan-surface.ts",
});

/** The surfaces, in the order findings name them. Every one is read from its own declaration, never from a table here. */
export const SURFACE_IDS = Object.freeze(["catalog", "mod", "plan-grammar", "tool-args", "tool-schema", "wire"]);

export const EXIT = Object.freeze({ passed: 0, failed: 1, blocked: 2 });

export const CODES = Object.freeze({
  refuses: "surface_refuses_what_another_accepts",
  requires: "surface_requires_what_another_calls_optional",
  omits: "surface_silently_omits_action",
  disagrees: "tool_args_disagrees_with_declaration",
  noRoute: "action_has_no_route",
  notMeasured: "plan_surface_delivery_not_measured",
  notDeclared: "action_not_in_catalog",
});

// ---------------------------------------------------------------------------
// Reading primitives: strings and comments are inert, so a description that
// quotes an argument name cannot be mistaken for a declaration of one.
// ---------------------------------------------------------------------------

/**
 * The index just past the string or comment starting at `index`, or `index + 1` when none starts there.
 *
 * Every structural reader below walks through this, because these files carry MODEL-FACING PROSE - tool descriptions
 * naming `expectedTargetId`, reason codes naming `charge` - and a reader that counted braces or keys inside a template
 * literal would report a declaration the file does not make.
 */
function inertEnd(text, index) {
  const char = text[index];
  if (char === '"' || char === "'" || char === "`") {
    let cursor = index + 1;
    while (cursor < text.length && text[cursor] !== char) cursor += text[cursor] === "\\" ? 2 : 1;
    return Math.min(cursor + 1, text.length);
  }
  if (char === "/" && text[index + 1] === "/") {
    const end = text.indexOf("\n", index);
    return end < 0 ? text.length : end;
  }
  if (char === "/" && text[index + 1] === "*") {
    const end = text.indexOf("*/", index + 2);
    return end < 0 ? text.length : end + 2;
  }
  return index + 1;
}

/** The source without its comments; string literals are kept, because a declaration sometimes IS a literal. */
export function stripComments(source) {
  let out = "";
  for (let index = 0; index < source.length; ) {
    const end = inertEnd(source, index);
    out += end > index + 1 && source[index] === "/" ? "" : source.slice(index, end);
    index = end;
  }
  return out;
}

/** Index of the bracket closing the one at `openIndex`, or -1. Brackets inside strings and comments do not count. */
export function balancedEnd(text, openIndex) {
  const close = { "(": ")", "[": "]", "{": "}" }[text[openIndex]];
  if (close === undefined) return -1;
  const open = text[openIndex];
  let depth = 0;
  for (let index = openIndex; index < text.length; ) {
    const end = inertEnd(text, index);
    if (end > index + 1) {
      index = end;
      continue;
    }
    if (text[index] === open) depth += 1;
    else if (text[index] === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

/** `text` split on `separator` at nesting depth 0. */
export function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; ) {
    const end = inertEnd(text, index);
    if (end > index + 1) {
      index = end;
      continue;
    }
    const char = text[index];
    if (char === "(" || char === "[" || char === "{") depth += 1;
    else if (char === ")" || char === "]" || char === "}") depth = Math.max(0, depth - 1);
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
    index += 1;
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * The keys of an object literal BODY (the text between its braces), or null when a member is not a plain
 * `name: ...` / `name(...)`.
 *
 * Null rather than a partial list: a spread (`...shared`) contributes keys this reader cannot see, and reporting the
 * visible subset as the whole set is exactly the silent shortfall the gate exists to name.
 */
export function objectLiteralKeys(body) {
  const keys = [];
  for (const part of splitTopLevel(body, ",")) {
    if (part.trim().length === 0) continue;
    const match = /^\s*([A-Za-z_$][\w$]*)\s*[:(]/u.exec(part);
    if (match === null) return null;
    keys.push(match[1]);
  }
  return keys;
}

/**
 * The string members of `const <name> ... = Object.freeze([...])`, or null.
 *
 * Anchored on `Object.freeze(` rather than on `const <name>`, because the declaration's TYPE annotation comes first and
 * `readonly string[]` carries a `[` of its own - a reader that took the first array literal would report the annotation.
 */
export function frozenStringArray(source, name) {
  const match = new RegExp(`${name}\\b[^=]*=\\s*Object\\.freeze\\(\\[`, "u").exec(source);
  if (match === null) return null;
  const open = match.index + match[0].length - 1;
  const close = balancedEnd(source, open);
  if (close < 0) return null;
  return [...source.slice(open + 1, close).matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
}

/** The body of `function <name>(...) { ... }`, or null. */
function functionBody(source, name) {
  const declaration = new RegExp(`\\bfunction\\s+${name}\\s*(?:<[\\s\\S]*?>)?\\s*\\(`, "u").exec(source);
  if (declaration === null) return null;
  const open = source.indexOf("{", declaration.index + declaration[0].length);
  const close = open < 0 ? -1 : balancedEnd(source, open);
  return close < 0 ? null : source.slice(open, close + 1);
}

// ---------------------------------------------------------------------------
// Surface readers, one per authority
// ---------------------------------------------------------------------------

/**
 * The catalog: the Mod's published descriptor surface, and the population every other surface is crossed with.
 *
 * A member without an `actionId`, without a string `kind`, or whose `argumentSchema` is not an object is a problem rather
 * than a silent skip - a catalog this reader cannot read in full cannot be the denominator of a matrix.
 */
export function readCatalogSurface(catalog) {
  const problems = [];
  const actions = new Map();
  const listed = Array.isArray(catalog?.actions) ? catalog.actions : null;
  if (listed === null) return { actions, problems: ["catalog_actions_unreadable"] };
  for (const entry of listed) {
    if (typeof entry?.actionId !== "string" || typeof entry?.kind !== "string") {
      problems.push(`catalog_action_malformed:${JSON.stringify(entry?.actionId)}`);
      continue;
    }
    const schema = entry.argumentSchema;
    if (schema === undefined || typeof schema !== "object" || schema === null || Array.isArray(schema)) {
      problems.push(`catalog_argument_schema_unreadable:${entry.actionId}`);
      continue;
    }
    actions.set(entry.actionId, {
      arguments: new Set(Object.keys(schema)),
      // The catalogue's own statement of which of those arguments a caller may omit: the Mod's runtime parser reads this
      // very flag (`HasExecutionArgumentShape`), so it is the permission the wire's `resolvableArguments` is a copy of.
      optional: new Set(
        Object.entries(schema)
          .filter(([, argument]) => argument?.resolvedAtExecution === true)
          .map(([name]) => name),
      ),
      types: new Map(Object.entries(schema).map(([name, argument]) => [name, argument?.type])),
      kind: entry.kind,
      lifecycle: typeof entry.lifecycle === "string" ? entry.lifecycle : "unstated",
    });
  }
  return { actions, problems };
}

/**
 * The Host's request validator: the argument key set each action's rows declare, and which of those names may be omitted.
 *
 * The set is the required ∪ optional set the row pins - the one whose `argumentNames` the type declares "so a gate that
 * compares the Host's demand against the Mod's published `argumentSchema` reads a key list" - plus the `resolvable`
 * subset the same row states. Reading only the mandatory half would report a `water_crop` that names its tile and leaves
 * the crop to the executor as agreeing with an argument list that has three names when it has four.
 *
 * Three actions reference a shared frozen list by name (`remove_placed_item: REMOVES_PLACED_OBJECT`) and two delegate to
 * `textOnlyRow`, and both are followed here rather than left as an empty set: reading them as "this action takes no
 * arguments" would report five actions as agreeing with an argument list they do not have.
 */
export function readWireSurface(source) {
  const text = stripComments(source);
  const problems = [];
  const actions = new Map();
  const optional = new Map();
  const keysets = { examined: 0, readable: 0, unreadable: 0 };
  const at = text.indexOf("export const EXECUTION_REQUEST_ARGUMENT_RULES = Object.freeze({");
  if (at < 0) return { actions, optional, problems: ["wire_declaration_not_found"], keysets };
  const end = text.indexOf("\n} satisfies Record<", at);
  if (end < 0) return { actions, optional, problems: ["wire_declaration_unterminated"], keysets };
  const body = text.slice(at, end);
  const keys = [...body.matchAll(/^ {2}([a-z0-9_]+): /gmu)];
  if (keys.length === 0) return { actions, optional, problems: ["wire_declaration_empty"], keysets };
  for (const [index, key] of keys.entries()) {
    keysets.examined += 1;
    const chunk = body.slice(key.index, index + 1 < keys.length ? keys[index + 1].index : body.length);
    const pinned = pinnedWireArguments(text, chunk);
    if (pinned === null) {
      keysets.unreadable += 1;
      problems.push(`wire_argument_key_set_unreadable:${key[1]}`);
      continue;
    }
    keysets.readable += 1;
    actions.set(key[1], new Set(pinned.names));
    if (pinned.optional.length > 0) optional.set(key[1], new Set(pinned.optional));
  }
  // A run that resolved no rule at all is a reading that failed, not a wire with no arguments: the same zero the
  // per-authority population reports, named for the reading that produced it.
  if (keysets.readable === 0) problems.push(`wire_argument_key_sets_none_readable:${keysets.examined}`);
  return {
    actions,
    optional,
    problems,
    keysets,
    ranges: [...body.matchAll(/integerRow\(\s*"([^"]+)"/gu)].map((match) => match[1]),
  };
}

/** The argument names one action's row list pins, through the shared list or the helper it may name. */
function pinnedWireArguments(source, chunk) {
  const own = declaredKeySetRule(source, chunk);
  if (own !== null) return own;
  const shared = /^ {2}[a-z0-9_]+:\s*([A-Z][A-Z0-9_]*),/mu.exec(chunk);
  if (shared !== null) {
    const declaration = new RegExp(`const ${shared[1]}[^=]*=\\s*(?:Object\\.freeze\\()?\\[`, "u").exec(source);
    if (declaration === null) return null;
    const open = declaration.index + declaration[0].length - 1;
    const close = balancedEnd(source, open);
    return close < 0 ? null : declaredKeySetRule(source, source.slice(open, close));
  }
  if (/textOnlyRow\(\s*\d+\s*\)/u.test(chunk)) {
    const helper = functionBody(source, "textOnlyRow");
    const keys = helper === null ? null : /hasExactKeys\(reading\.args,\s*\[([^\]]*)\]/u.exec(helper);
    return keys === null
      ? null
      : { names: [...keys[1].matchAll(/"([^"]+)"/gu)].map((match) => match[1]), optional: [] };
  }
  return null;
}

/**
 * The key set one argument-list rule declares: the names it pins and the subset it lets the caller omit, or null.
 *
 * Two constructions state a set, and the second is the one this reader used to miss: `exactArgs(names, refusal)` pins
 * every name, and `exactArgsExceptResolved(names, resolvable, refusal)` pins the same set while naming the arguments the
 * body mints at execution. The optional half is followed through its declaration - the frozen list `resolvable` names -
 * rather than through a name list here, and a list this source does not declare, or an optional name outside the set it
 * is subtracted from, makes the whole rule unreadable rather than half-read.
 */
function declaredKeySetRule(source, text) {
  const resolvable = /exactArgsExceptResolved\(\s*\[([^\]]*)\]\s*,\s*(\[[^\]]*\]|[^,)\s]+)\s*,/u.exec(text);
  if (resolvable !== null) {
    const names = [...resolvable[1].matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
    const optional = wireNameList(source, resolvable[2]);
    if (optional === null || !optional.every((name) => names.includes(name))) return null;
    return { names, optional };
  }
  const exact = /exactArgs\(\s*\[([^\]]*)\]/u.exec(text);
  return exact === null
    ? null
    : { names: [...exact[1].matchAll(/"([^"]+)"/gu)].map((match) => match[1]), optional: [] };
}

/** The names one `resolvable` expression leads to: an inline array literal, or a frozen list this source declares. */
function wireNameList(source, expression) {
  const inline = /^\s*\[([^\]]*)\]\s*$/u.exec(expression);
  if (inline !== null) return [...inline[1].matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
  const identifier = /^\s*([A-Za-z_$][\w$]*)\s*$/u.exec(expression)?.[1];
  if (identifier === undefined) return null;
  const names = frozenStringArray(source, identifier);
  return names === null || names.length === 0 ? null : names;
}

/**
 * The Mod's reader: `ExecutionArgumentProperties(action)`, the function `TryDeserializeExecutionRequest` passes the
 * action to.
 *
 * IT DERIVES ITS NAMES FROM THE CATALOGUE, AND THIS READER FOLLOWS THE DERIVATION (2026-12-10). The per-action literal
 * switch that used to stand here spelled every action's argument names a second time beside the row that declares them,
 * and no compiler compared the two: the day they drifted, a request the Host validated and the schemas offered died at
 * the Mod's parser with `invalid_envelope` - which carries no correlation id, so neither side could match the refusal to
 * the call. So this gate reads the DEPENDENCY instead of a list it can no longer parse, exactly as it follows the plan
 * grammar's `declaredArgumentsOf(registration)`: the source must still build each action's names out of
 * `FarmhandActionCatalog.Registrations` / `FarmhandOperationKind.Execution` / `.Descriptor.Arguments`, and the surface is
 * then the catalogue's own execution rows - the same authority the `catalog` surface is read from, which is the point:
 * one spelling means one surface.
 *
 * WHAT A BLOCK MEANS HERE. A reader that cannot see the derivation (a body that is not one expression, a switch that
 * came back, a projection that stopped reading `.Arguments`) must never read as agreement, so it blocks and names what it
 * looked for. `Array.Empty<string>()` for an argument-free action is the ROW's statement now, so it is read where the row
 * is.
 */
export function readModSurface(source, catalog) {
  const text = stripComments(source);
  const problems = [];
  const actions = new Map();
  const at = text.indexOf("public static string[]? ExecutionArgumentProperties(");
  if (at < 0) return { actions, problems: ["mod_argument_properties_not_found"] };
  const end = text.indexOf(";", at);
  if (end < 0) return { actions, problems: ["mod_argument_properties_unterminated"] };
  const body = text.slice(at, end);
  if (body.includes("{")) return { actions, problems: ["mod_argument_properties_multi_statement"] };
  for (const required of ["FarmhandActionCatalog.Registrations", "FarmhandOperationKind.Execution", ".Arguments"])
    if (!body.includes(required)) problems.push(`mod_argument_properties_not_catalog_derived:${required}`);
  if (problems.length > 0) return { actions, problems };
  for (const [actionId, entry] of catalog.actions)
    if (entry.kind === "execution") actions.set(actionId, entry.arguments);
  if (actions.size === 0) problems.push("mod_argument_properties_empty");
  return { actions, problems };
}

/**
 * The plan grammar: which actions a script may name, and the vocabulary it derives for each.
 *
 * FOUR FACTS, all declarations: the admission sets the grammar publishes (`PLAN_ACTION_LIFECYCLES`,
 * `PLAN_ARGUMENT_TYPES`), the expression declaration the registry owns (`EXPRESSION_ONLY_ACTION_IDS`, passed in because
 * the grammar reads it through `isExpressionOnlyAction`), the action ids the grammar names by CONSTANT to exclude
 * (`EQUIP_TOOL_ACTION_ID` and any successor), and the derivation its vocabulary comes from. The last is read as a
 * dependency - the grammar must still build each action's arguments out of `declaredArgumentsOf(registration)` - because a
 * grammar that started carrying its own copy of the names would make this gate's reading of it wrong in the one direction
 * that matters, and a blocked run is the only honest answer to that.
 *
 * EVERY SKIP IS ATTRIBUTABLE TO A NAMED DECLARATION HERE, AND A NEW LITERAL SKIP IS RED. That is the property, not a
 * count: the loop may reject a registration because one of the four declarations above says so, and an exclusion spelled
 * as a string literal - or as a comparison with a constant this source does not declare - is a vocabulary only the author
 * knows, which blocks. Writing `exactly three` here (2026-11-25) is how this rule went red on a fourth declaration that
 * was as declared as the first three; the count is the defect, and `expressionOnly` is still null rather than empty when
 * the registry cannot be read.
 */
/**
 * `lifecycleSource` is the file that DECLARES `PLAN_ACTION_LIFECYCLES`. It is the kernel's
 * (`host/src/plan-lifecycles/plan-action-lifecycles.ts`) because both layers ask the same question, and the grammar imports it
 * rather than restating it - so a reader that looked only at the grammar would report the population as empty. Defaults to
 * `source`, which is what a caller with one file means.
 */
export function readPlanGrammarSurface(
  source,
  catalog,
  expressionOnly,
  lifecycleSource = source,
  atomicBuilderSource = "",
) {
  const text = stripComments(source);
  const atomicText = stripComments(atomicBuilderSource);
  const problems = [];
  const lifecycles = frozenStringArray(stripComments(lifecycleSource), "PLAN_ACTION_LIFECYCLES");
  const argumentTypes = frozenStringArray(text, "PLAN_ARGUMENT_TYPES");
  if (lifecycles === null || lifecycles.length === 0) problems.push("plan_grammar_lifecycles_unreadable");
  if (argumentTypes === null || argumentTypes.length === 0) problems.push("plan_grammar_argument_types_unreadable");
  const legacyBuilder = functionBody(text, "planActionsFromRegistrations");
  const admissionBuilder = functionBody(atomicText, "planActionsWithAtomicBuilder") ?? legacyBuilder;
  const descriptorBuilder = functionBody(text, "publishedPlanActionOf") ?? legacyBuilder;
  for (const required of ["declaredArgumentsOf(registration)", "PLAN_ARGUMENT_TYPES.includes("])
    if (descriptorBuilder === null || !descriptorBuilder.includes(required))
      problems.push(`plan_grammar_vocabulary_not_descriptor_derived:${required}`);
  if (admissionBuilder === null || !admissionBuilder.includes("PLAN_ACTION_LIFECYCLES.includes("))
    problems.push("plan_grammar_vocabulary_not_descriptor_derived:PLAN_ACTION_LIFECYCLES.includes(");
  const expressionFiltered = admissionBuilder?.includes("isExpressionOnlyAction(registration.actionId)") === true;
  if (expressionOnly === null) problems.push("plan_grammar_expression_declaration_unreadable");
  else if (expressionOnly.length > 0 && !expressionFiltered) problems.push("plan_grammar_expression_filter_missing");
  // The declared filters are the WHOLE admission rule, so every other `continue` must be attributable to a declaration
  // this source makes: an extra `continue` on a string literal - or on a constant it does not declare - is a hand-written
  // vocabulary this reader cannot enumerate, and the honest answer to that is blocked rather than a matrix that silently
  // stopped covering the actions it drops.
  const idConstants = declaredIdConstants(text);
  for (const line of undeclaredSkips(admissionBuilder, idConstants))
    problems.push(`plan_grammar_vocabulary_not_descriptor_derived:${line}`);
  const expressionIds = expressionFiltered && expressionOnly !== null ? new Set(expressionOnly) : new Set();
  const excluded = declaredExclusions(text, idConstants);
  for (const [actionId, constant] of constantExclusions(admissionBuilder, idConstants))
    excluded.set(actionId, constant);
  const admitted = new Map();
  const omittedForLifecycle = [];
  const omittedForExpression = [];
  const omittedForDeclaration = [];
  const omittedForArgumentType = [];
  for (const [actionId, entry] of catalog.actions) {
    if (entry.kind !== "execution") continue;
    if (lifecycles === null || !lifecycles.includes(entry.lifecycle)) {
      omittedForLifecycle.push(actionId);
      continue;
    }
    if (expressionIds.has(actionId)) {
      omittedForExpression.push(actionId);
      continue;
    }
    if (excluded.has(actionId)) {
      omittedForDeclaration.push(actionId);
      continue;
    }
    if (argumentTypes === null || ![...entry.types.values()].every((type) => argumentTypes.includes(type))) {
      omittedForArgumentType.push(actionId);
      continue;
    }
    admitted.set(actionId, entry.arguments);
  }
  return {
    actions: admitted,
    problems,
    lifecycles,
    argumentTypes,
    expressionOnly: [...expressionIds],
    excluded: [...excluded.keys()],
    excludedDeclarations: Object.fromEntries(excluded),
    omittedForLifecycle,
    omittedForExpression,
    omittedForDeclaration,
    omittedForArgumentType,
  };
}

/**
 * The expression-only declaration the grammar reads, from the registry that owns it.
 *
 * Null rather than an empty list when it cannot be read or reads empty: `no action is expression-only` and `this reader
 * lost the declaration` are different facts, and only the first one may be green.
 */
export function readExpressionOnlyIds(source) {
  const names = frozenStringArray(stripComments(source ?? ""), "EXPRESSION_ONLY_ACTION_IDS");
  return names === null || names.length === 0 ? null : names;
}

/**
 * The Host's OWN action tables: the names this build publishes, and the one crossing nothing made.
 *
 * WHY. Six surfaces were crossed with the catalog and every one of them was a surface that CARRIES an action some other
 * declaration already named - the wire, the plan grammar, the tool schema, the projector, the Mod's reader. The tables
 * the Host publishes a name FROM were not among them: `STARDEW_ACTION_ADAPTERS` states which Mod action this build has a
 * concrete adapter for, `STARDEW_ACTION_TOOL_NAMES` is typed against it, `STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS` decides
 * which actions take their schema from the Mod's descriptor, and `EXPRESSION_ONLY_ACTION_IDS` decides which ones keep
 * their own tool. A name in any of them is an offer - the model can be told the action exists - and the tree never asked
 * whether the Mod declared it. This gate's own header said why not: the registry "carries no actions of its own, so it
 * adds no population", which was the premise that made the crossing look complete.
 *
 * THE PROPERTY, per (table, id): every id a Host action table publishes is one the Mod declares -
 * `action_not_in_catalog:<id>:<table>` - read from each table's own declaration and compared with the same catalog the
 * other six surfaces are crossed with. A table this reader cannot find, and a table that names nothing, are BLOCKED: the
 * first would otherwise read as "no names", and the second agrees with itself.
 */
const declarationBlock = (source, startMarker, endMarker) => {
  const start = new RegExp(`${startMarker}\\b`, "u").exec(source);
  if (start === null) return null;
  const end = source.indexOf(endMarker, start.index + start[0].length);
  return end < 0 ? null : source.slice(start.index, end);
};

/** One reader per table, each from that table's own syntax; null when the table is not where it belongs. */
const HOST_ACTION_TABLES = Object.freeze([
  [
    "host-adapters",
    (text) => {
      const block = declarationBlock(
        text,
        "export const STARDEW_ACTION_ADAPTERS",
        "satisfies readonly StardewActionAdapter[]",
      );
      return block === null ? null : [...block.matchAll(/actionAdapter\(\s*"([a-z0-9_]+)"/gu)].map((match) => match[1]);
    },
  ],
  [
    "host-tool-names",
    (text) => {
      const block = declarationBlock(
        text,
        "export const STARDEW_ACTION_TOOL_NAMES",
        "} as const satisfies Record<StardewActionId",
      );
      return block === null ? null : [...block.matchAll(/^ {2}([a-z0-9_]+):\s*"stardew_/gmu)].map((match) => match[1]);
    },
  ],
  ["host-descriptor-derived", (text) => frozenStringArray(text, "STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS")],
  ["host-expression-only", (text) => readExpressionOnlyIds(text)],
]);

/** Every Host action table, its ids, and the tables this reader could not read or found empty. */
export function readHostActionSurfaces(source) {
  const text = stripComments(source ?? "");
  const tables = new Map();
  const problems = [];
  for (const [surfaceId, readTable] of HOST_ACTION_TABLES) {
    const ids = readTable(text);
    if (ids === null) {
      problems.push(`host_action_table_unreadable:${surfaceId}`);
      continue;
    }
    const named = new Set(ids);
    if (named.size === 0) problems.push(`host_action_table_empty:${surfaceId}`);
    tables.set(surfaceId, named);
  }
  return { tables, problems };
}

/**
 * The `continue` statements in `planActionsFromRegistrations` that are not attributable to a declaration this source makes.
 *
 * ATTRIBUTABLE means one of four things, and none of them is a count: the loop consulted a published admission set
 * (`PLAN_ACTION_LIFECYCLES`/`PLAN_ARGUMENT_TYPES`), it consulted the registry's expression declaration by CALL
 * (`isExpressionOnlyAction`), or it compared the action id with a CONSTANT this source declares as an id. A comparison
 * with a string literal is unattributable wherever it appears in the line - including beside an attributable one, because
 * `x === DECLARED || x === "something"` is a second vocabulary wearing the first one's clothes.
 *
 * Line-scoped on purpose: a guard the formatter split over four lines is reported rather than guessed at, because the
 * failure this protects against is a reader believing it enumerated a vocabulary it did not.
 */
function undeclaredSkips(builder, idConstants) {
  if (builder === null) return [];
  const at = builder.indexOf("for (const registration of registrations) {");
  const open = at < 0 ? -1 : builder.indexOf("{", at);
  const close = open < 0 ? -1 : balancedEnd(builder, open);
  if (close < 0) return [];
  return splitTopLevel(builder.slice(open + 1, close), "\n")
    .filter((line) => /\bcontinue;/u.test(line))
    .filter((line) => !attributableSkip(line, idConstants))
    .map((line) => `undeclared_skip:${line.trim()}`);
}

/** Whether one skipping line pins its reason to a declaration this source makes. */
function attributableSkip(line, idConstants) {
  if (/PLAN_ACTION_LIFECYCLES\.includes\(|PLAN_ARGUMENT_TYPES\.includes\(/u.test(line)) return true;
  if (/isExpressionOnlyAction\(registration\.actionId\)/u.test(line)) return true;
  if (/stepUndoneActionIds\.includes\(registration\.actionId\)/u.test(line)) return true;
  if (/isAtomicPlanActionId\(registration\.actionId\)/u.test(line)) return true;
  if (/action === undefined/u.test(line)) return true;
  if (/registration\.actionId\s*(?:===|!==)\s*"/u.test(line)) return false;
  const compared = /registration\.actionId\s*===\s*([A-Z][A-Z0-9_]*)\b/u.exec(line);
  return compared !== null && idConstants.has(compared[1]);
}

/**
 * The action ids this source declares as named constants (`const EQUIP_TOOL_ACTION_ID = "equip_tool";`).
 *
 * The declaration an exclusion may be attributed to, read rather than listed: a fifth exclusion spelled through its own
 * constant is attributable from the moment it is written, and the one thing this reader will not accept is the id itself
 * spelled at the call site.
 */
function declaredIdConstants(source) {
  const constants = new Map();
  for (const match of source.matchAll(/const ([A-Z][A-Z0-9_]*) = "([a-z0-9_]+)";/gu)) constants.set(match[1], match[2]);
  return constants;
}

/** The catalog actions excluded through the exported step-undone declaration, and the constant each names. */
function declaredExclusions(source, idConstants) {
  const excluded = new Map();
  const list = /STEP_UNDONE_ACTION_IDS[^=]*=\s*Object\.freeze\(\[([^\]]*)\]\)/u.exec(source)?.[1] ?? "";
  for (const match of list.matchAll(/\b([A-Z][A-Z0-9_]*)\b/gu))
    if (idConstants.has(match[1])) excluded.set(idConstants.get(match[1]), match[1]);
  return excluded;
}

/** The catalog actions the grammar excludes by comparing against one of those constants, and the constant each names. */
function constantExclusions(builder, idConstants) {
  const excluded = new Map();
  if (builder === null) return excluded;
  for (const [constant, actionId] of idConstants)
    if (new RegExp(`registration\\.actionId\\s*===\\s*${constant}\\b`, "u").test(builder))
      excluded.set(actionId, constant);
  return excluded;
}

/**
 * The tool surface, read one layer at a time: what each mounted tool's `parameters` DECLARE, what its `toArgs`
 * FORWARDS, and which actions have a route at all. They are separate because they fail separately - a declared argument
 * the projector drops is accepted from the model and thrown away, a forwarded argument no parameter declares can never be
 * filled, and an action with no route is an intent the companion can form and never carry out.
 *
 * Mounts arrive in two shapes and both are read: an inline `parameters: Type.Object({...})`, and a schema built from the
 * descriptor (`buildCandidateToolSchema`), whose per-action arms are override constraints and whose fallback is the
 * descriptor's own argument list. The caller-identity fields are the ones `callerRequestIds` reads.
 */
export function readToolSurface(source, catalog, argumentDeclarations = "") {
  const text = stripComments(source);
  const problems = [];
  const identity = callerIdentityFields(text);
  const arms = schemaArmKeys(text);
  const declaredToDerive = frozenStringArray(
    stripComments(argumentDeclarations),
    "STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS",
  );
  if (declaredToDerive === null || declaredToDerive.length === 0)
    problems.push("tool_schema_declared_action_loop_unreadable");
  const loops = loopActionIds(text, declaredToDerive ?? []);
  const tables = readArgumentTables(argumentDeclarations);
  const describesDescriptor = (text.match(/declaredArgumentNames\(descriptor\)/gu) ?? []).length > 0;
  if (!describesDescriptor) problems.push("tool_schema_descriptor_fallback_unreadable");
  if (loops.length === 0) problems.push("tool_schema_loop_mounts_unreadable");
  const declaredByAction = new Map();
  const forwardedByAction = new Map();
  const routes = new Map();
  const actionMounts = [];
  for (const mount of text.matchAll(/makeGameActionTool\(\{/gu)) {
    const open = mount.index + mount[0].length - 1;
    const close = balancedEnd(text, open);
    if (close < 0) {
      problems.push("tool_mount_unterminated");
      continue;
    }
    actionMounts.push({ start: open, end: close });
    const block = text.slice(open + 1, close);
    const literal = /\baction:\s*"([a-z0-9_]+)"/u.exec(block)?.[1];
    const enclosing = loops.find((loop) => loop.start < mount.index && mount.index < loop.end);
    const ids = literal === undefined ? (enclosing?.ids ?? []) : [literal];
    if (ids.length === 0) {
      problems.push(`tool_mount_action_unreadable:${block.slice(0, 60).replace(/\s+/gu, " ")}`);
      continue;
    }
    const declaration = forwardedArgumentDeclaration(block);
    const route = mountToolName(block);
    for (const id of ids) {
      // Per id, because a projection loop writes ONE block for every action in its own list: the schema that block
      // builds is the schema of the action the CURRENT iteration names, not of the first id in the loop.
      const parameters = declaredToolParameters(block, arms, catalog, identity, id);
      if (parameters === null) problems.push(`tool_schema_parameters_unreadable:${id}`);
      else if (declaredByAction.has(id)) problems.push(`tool_mounted_twice:${id}`);
      else declaredByAction.set(id, parameters);
      routes.set(id, route ?? "tool_name_unreadable");
      const forwarded = forwardedArguments(declaration, id, catalog, tables);
      if (forwarded !== null) forwardedByAction.set(id, forwarded);
      else if (declaration?.kind === "table")
        problems.push(`tool_args_declaration_unreadable:${id}:${declaration.name}`);
      else problems.push(`tool_args_unreadable:${id}`);
    }
  }
  for (const [id, route] of constantToolRoutes(text, catalog, actionMounts)) if (!routes.has(id)) routes.set(id, route);
  if (declaredByAction.size === 0) problems.push("tool_schema_mounts_empty");
  return { actions: declaredByAction, forwarded: forwardedByAction, problems, identity, routes };
}

/**
 * The tool name a mount declares, as written: a literal, the closed projection, or the loop's index.
 *
 * Null when the member is not one of those - a name this reader cannot attribute is still a mount, so the route is
 * recorded as unreadable rather than dropped: the point of the reading is that a route exists, and hiding a mount this
 * reader failed to name would turn a naming gap into a silently missing capability.
 */
function mountToolName(block) {
  const literal = /\bname:\s*"([^"]+)"/u.exec(block)?.[1];
  if (literal !== undefined) return literal;
  const projected = /\bname:\s*STARDEW_ACTION_TOOL_NAMES\.([a-z0-9_]+)/u.exec(block)?.[1];
  if (projected !== undefined) return `STARDEW_ACTION_TOOL_NAMES.${projected}`;
  const indexed = /\bname:\s*STARDEW_ACTION_TOOL_NAMES\[([^\]]*)\]/u.exec(block)?.[1];
  return indexed === undefined ? null : `STARDEW_ACTION_TOOL_NAMES[${indexed}]`;
}

/**
 * The hand-written constant tools that reach one catalog action each, keyed by that action.
 *
 * `stardew_read_scene`, `stardew_inspect_world_map` and `stardew_find_destination` are the read-only tools: they take no
 * descriptor and forward no argument list, so they are not `makeGameActionTool` mounts and the argument matrix above
 * never sees them. Without this reading the catalog's three `read_only` actions would have no route at all, every
 * `read_only` declaration would name nothing, and the `with no route` population would be three actions nobody could
 * fix. The action is read from the block's own statement of what it performs - `readOnlyRefusal("observe_scene")` for
 * the scene, `operation: "inspect_world_map"` for the two navigation reads - and a block that names no catalog action,
 * or more than one, is a route for none of them.
 */
function constantToolRoutes(text, catalog, actionMounts) {
  const routes = new Map();
  const starts = [...text.matchAll(/\bdefineTool\(\{/gu)].map((match) => match.index);
  for (const [index, start] of starts.entries()) {
    if (actionMounts.some((mount) => mount.start <= start && start < mount.end)) continue;
    const end = index + 1 < starts.length ? starts[index + 1] : text.length;
    const block = text.slice(start, end);
    const named = [
      ...new Set(
        [...block.matchAll(/readOnlyRefusal\(\s*"([a-z0-9_]+)"|operation:\s*"([a-z0-9_]+)"/gu)]
          .map((match) => match[1] ?? match[2])
          .filter((id) => catalog.actions.has(id)),
      ),
    ];
    if (named.length !== 1) continue;
    routes.set(named[0], mountToolName(block) ?? "tool_name_unreadable");
  }
  return routes;
}

/**
 * The caller-identity fields: the names `callerRequestIds` reads off the params.
 *
 * Read from the member's BODY rather than a list written here, because the two names are a fact about the tool layer and
 * a third identity field would otherwise silently become an action argument in this matrix. The region runs to the next
 * member declaration, so a signature that annotates its return type (this one does) cannot truncate the reading at the
 * type literal's closing brace.
 */
function callerIdentityFields(text) {
  const at = text.indexOf("function callerRequestIds(");
  if (at < 0) return [];
  const next = /\n(?:function |\/\*\*|const [A-Z_]+)/u.exec(text.slice(at + 1));
  const region = text.slice(at, next === null ? text.length : at + 1 + next.index);
  return [...new Set([...region.matchAll(/record\.([A-Za-z_$][\w$]*)/gu)].map((match) => match[1]))];
}

/**
 * `for (const action of [...] as const) { ... }` -> the ids each loop body mounts, as regions.
 *
 * A mount inside a loop names its action with a variable (`action: action,`), so the id is the loop header's list - which
 * is the only place it is written down. Each entry carries the region it covers, because a mount's id must come from the
 * loop it is INSIDE rather than from the nearest one above it.
 */
function loopActionIds(text, declaredToDerive) {
  const loops = [];
  for (const loop of text.matchAll(/for \(const action of \[([^\]]*)\] as const\) \{/gu)) {
    const open = loop.index + loop[0].length - 1;
    const close = balancedEnd(text, open);
    if (close < 0) continue;
    loops.push({ start: open, end: close, ids: [...loop[1].matchAll(/"([a-z0-9_]+)"/gu)].map((match) => match[1]) });
  }
  // A projection loop: the ids are the registry's own list, so the population is read from that declaration rather than
  // spelled here. A loop over any other name is left out, and the mounts inside it are blocked by name below.
  for (const loop of text.matchAll(/for \(const [A-Za-z_$][\w$]* of ([A-Z][A-Z0-9_]*)(?: as const)?\) \{/gu)) {
    const open = loop.index + loop[0].length - 1;
    const close = balancedEnd(text, open);
    if (close < 0) continue;
    loops.push({
      start: open,
      end: close,
      ids: loop[1] === "STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS" ? [...declaredToDerive] : [],
    });
  }
  return loops;
}

/** `buildCandidateToolSchema`'s per-action override arms: action id -> the key set its `Type.Object` returns. */
function schemaArmKeys(text) {
  const goals = new Map();
  const body = functionBody(text, "buildCandidateToolSchema");
  if (body === null) return goals;
  for (const arm of body.matchAll(/if \(([^)]*actionId === "[a-z0-9_]+"[^)]*)\) \{/gu)) {
    const open = arm.index + arm[0].length - 1;
    const close = balancedEnd(body, open);
    if (close < 0) continue;
    const block = body.slice(open + 1, close);
    const keys = lastObjectLiteralKeys(block);
    if (keys === null) continue;
    for (const id of [...arm[1].matchAll(/actionId === "([a-z0-9_]+)"/gu)].map((match) => match[1]))
      goals.set(id, new Set(keys));
  }
  return goals;
}

/** The keys of the LAST `Type.Object({...})` in a block: the value an arm returns, past any enum it built first. */
function lastObjectLiteralKeys(block) {
  let keys = null;
  for (const match of block.matchAll(/Type\.Object\(\s*\{/gu)) {
    const open = match.index + match[0].length - 1;
    const close = balancedEnd(block, open);
    if (close < 0) continue;
    keys = objectLiteralKeys(block.slice(open + 1, close));
    if (keys === null) return null;
  }
  return keys;
}

/** What one mount's `parameters` DECLARES, minus the caller-identity fields, or null when the reading is incomplete. */
function declaredToolParameters(block, arms, catalog, identity, mountActionId) {
  const inline = /\bparameters:\s*Type\.Object\(\s*\{/u.exec(block);
  if (inline !== null) {
    const open = inline.index + inline[0].length - 1;
    const close = balancedEnd(block, open);
    if (close < 0) return null;
    const keys = objectLiteralKeys(block.slice(open + 1, close));
    return keys === null ? null : new Set(keys.filter((name) => !identity.includes(name)));
  }
  // A projection loop builds every mount's schema from the same call, so the action it is built for is the loop's own
  // id - read from the enclosing region above - and never a literal in the block.
  const derived = /\bparameters:\s*buildCandidateToolSchema\(/u.test(block);
  const identifier = derived ? null : /\bparameters:\s*([A-Za-z_$][\w$]*)/u.exec(block);
  if (!derived && identifier === null) return null;
  const actionId = mountActionId ?? /\baction:\s*"([a-z0-9_]+)"/u.exec(block)?.[1];
  if (actionId === undefined) return null;
  if (arms.has(actionId)) return new Set([...arms.get(actionId)].filter((name) => !identity.includes(name)));
  const entry = catalog.actions.get(actionId);
  if (entry === undefined) return null;
  return new Set([...entry.arguments].filter((name) => !identity.includes(name)));
}

/**
 * The argument tables a mount may FORWARD by name: every `const NAME … = Object.freeze(["a", "b"])` in the registry.
 *
 * A map rather than a list, because which table a mount names is a fact about that mount; writing `TILE_TARGET_ARGUMENTS`
 * here as well would be the second spelling this gate exists to catch. A table whose literal this reader cannot enumerate
 * is left out, so a mount forwarding it is blocked by name instead of being read as an argument set it does not have.
 */
export function readArgumentTables(source) {
  const text = stripComments(source);
  const tables = new Map();
  for (const declaration of text.matchAll(/const ([A-Za-z_$][\w$]*)[^=;\n]*=\s*Object\.freeze\(\[/gu)) {
    const names = frozenStringArray(text, declaration[1]);
    if (names !== null && names.length > 0) tables.set(declaration[1], names);
  }
  return tables;
}

/**
 * What one mount's `toArgs` forwards, as the DECLARATION it derives from - never as a key list parsed out of the call.
 *
 * Three shapes, and the third is why this reader is shaped like this: a mount may hand-write its object literal, name a
 * frozen table of arguments (`forwardDeclaredArguments(TILE_TARGET_ARGUMENTS, params)`), or forward the action's own
 * descriptor (`declaredArguments(descriptor, params)`). Only the first carries its names; the other two name a
 * declaration, and the resolution below reads that declaration per action. Anything else is null: a reading this gate
 * cannot take is blocked by name rather than guessed at.
 */
function forwardedArgumentDeclaration(block) {
  const at = block.indexOf("toArgs:");
  if (at < 0) return null;
  const rest = block.slice(at);
  if (/=>\s*declaredArguments\(/u.test(rest)) return { kind: "descriptor" };
  const table = /=>\s*forwardDeclaredArguments\(\s*([A-Za-z_$][\w$]*)\s*,/u.exec(rest);
  if (table !== null) return { kind: "table", name: table[1] };
  const arrow = /=>\s*\(\s*\{/u.exec(rest);
  if (arrow === null) return null;
  const open = arrow.index + arrow[0].length - 1;
  const close = balancedEnd(rest, open);
  if (close < 0) return null;
  const keys = objectLiteralKeys(rest.slice(open + 1, close));
  return keys === null ? null : { kind: "literal", names: new Set(keys) };
}

/** The argument set one mount's declaration yields for one action, or null when that declaration cannot be read. */
function forwardedArguments(declaration, actionId, catalog, tables) {
  if (declaration === null) return null;
  if (declaration.kind === "literal") return declaration.names;
  if (declaration.kind === "table") {
    const names = tables.get(declaration.name);
    return names === undefined ? null : new Set(names);
  }
  const entry = catalog.actions.get(actionId);
  return entry === undefined ? null : new Set(entry.arguments);
}

// ---------------------------------------------------------------------------
// What the live Game surface DELIVERS, as opposed to what the adapter builds
// ---------------------------------------------------------------------------

/**
 * Which action tools the plan surface mounts, read from the composition and the filter it applies.
 *
 * WHY THIS IS A READING OF ITS OWN. `tool-schema`/`tool-args` above are the tools the adapter BUILDS. The live Game
 * composition declares `planActionSurface: true as const` and then mounts only the tools its filter keeps, so for every
 * action the plan vocabulary carries, the built flat tool is never handed to the model - a green argument face over it
 * certifies a surface nobody sees. This reading says which tools really reach the actor, and the route an action omitted
 * from the plan must have is read HERE, from the composition, not from the built set: measured on the pre-58ca1f73 tree,
 * the filter kept no action tool at all, so seven committed actions were built, advertised, and reachable by nothing.
 *
 * NOT IMPORTED, BECAUSE IT CANNOT BE. `import`ing `host/src/action-policy/plan-surface.ts` from this Node script fails
 * on its `./protocol.js` specifier (the Host compiles to that specifier; this reader has no compiler). So the predicate is
 * read as the ONE DECLARATION it makes - `!planActionIds.has(actionId)`, beside the null guard for a tool that is not an
 * action - and its own body is checked to still be exactly that: a second early return, or a rule that names the
 * expression declaration, is the dead copy this reader used to follow coming back. A filter or a predicate of any other
 * shape is `not_measured` with the reason printed, never a guess, and then the built set is the only route this gate can
 * vouch for and it says so.
 *
 * Returns `delivered` as null when the composition declares the plan surface and the filter is not one of the shapes
 * this reader knows; `problems` carries the reason either way.
 */
export function readPlanSurfaceDelivery({
  composition,
  filter,
  registry,
  actionIds,
  planCarried,
  expressionOnly,
  hasTool,
}) {
  const problems = [];
  const declared = /planActionSurface:\s*true/u.test(stripComments(composition ?? ""));
  const built = actionIds.filter((actionId) => hasTool(actionId));
  if (!declared) return { declared, delivered: new Set(built), problems };
  const runtime = stripComments(filter ?? "");
  const at = runtime.indexOf("const actionToolsToMount");
  if (at < 0) return { declared, delivered: null, problems: ["plan_surface_filter_not_found"] };
  const block = runtime.slice(at, at + 800);
  if (/keepsOwnToolOnPlanSurface\(/u.test(block)) {
    // ONE DECLARATION, AND IT IS THE ONE THAT RUNS. This read the body out of `games/stardew/tools/action-registry.ts`, which
    // still exported a copy carrying the old `isExpressionOnlyAction(actionId) || !planActionIds.has(actionId)` test - imported
    // by nobody while `action-policy/plan-surface.ts` held the live rule. Two spellings of one predicate, and the gate read the
    // dead one: MEASURED 2026-12-12, the registry copy also contradicted the live rule, which keeps no expression exception.
    const predicate = functionBody(stripComments(registry ?? ""), "keepsOwnToolOnPlanSurface");
    // ONE DECLARATION, AND NOTHING BESIDE IT. The live rule is `!planActionIds.has(actionId)`; every guard that returns
    // early must be the null tool-name check, and there is one return left for the rule itself. A predicate that adds
    // `if (isExpressionOnlyAction(actionId)) return true;` is the second authority this layer used to hold - the plan
    // vocabulary already excludes every expression action, so the clause can only re-state it - and `game-surface-prompt-
    // floor.test.ts` already fails if this layer decides expression for itself again.
    const guards = [...(predicate ?? "").matchAll(/if\s*\(([^)]*)\)\s*return\b/gu)].map((match) => match[1].trim());
    const returns = (predicate ?? "").match(/\breturn\b/gu)?.length ?? 0;
    const oneDeclaration =
      predicate !== null &&
      /return\s+!\s*planActionIds\.has\(actionId\);?/u.test(predicate) &&
      guards.every((guard) => guard === "actionId === null") &&
      returns === guards.length + 1;
    if (!oneDeclaration)
      return { declared, delivered: null, problems: ["plan_surface_predicate_not_the_one_declaration"] };
    return {
      declared,
      delivered: new Set(built.filter((actionId) => !planCarried.has(actionId))),
      problems,
    };
  }
  // The shapes this reader knows, each with the delivered set it implies. A filter of any other shape is not measured.
  if (/actionId\s*===\s*null\s*\|\|\s*isExpressionOnlyAction\(actionId\)/u.test(block))
    return {
      declared,
      delivered: new Set(built.filter((actionId) => expressionOnly.has(actionId))),
      problems,
    };
  // The pre-58ca1f73 shape: only tools that are NOT an action survive, so no action tool reaches the plan surface.
  if (/actionIdForToolName\([^)]*\)\s*===\s*null/u.test(block)) return { declared, delivered: new Set(), problems };
  return {
    declared,
    delivered: null,
    problems: [
      `plan_surface_filter_unreadable:${block.split("\n").slice(0, 4).join(" ").replace(/\s+/gu, " ").slice(0, 120)}`,
    ],
  };
}

// ---------------------------------------------------------------------------
// The matrix
// ---------------------------------------------------------------------------

/**
 * What a surface's own declaration says about an action it does not carry, or null when it says nothing.
 *
 * The reason, not the excuse: `compareAction` keeps it only while the action has a route, because a reason that names no
 * destination is how `sweep_scythe` vanished - three surfaces carried it, the fourth omitted it, and the omission read as
 * explained. A read-only action's reason is its KIND, and its route is the read tool that names it.
 */
function omissionDeclaration(actionId, surfaceId, catalogEntry, grammar) {
  if (catalogEntry.kind !== "execution") return "read_only";
  if (surfaceId !== "plan-grammar") return null;
  if (!grammar.lifecycles.includes(catalogEntry.lifecycle)) return "plan-grammar-lifecycle";
  if (grammar.expressionOnly.includes(actionId)) return "expression-only";
  // Named with the declaration that excludes it, rather than with a prose reason written here: `equip_tool` is out of the
  // vocabulary because `EQUIP_TOOL_ACTION_ID` says so, and the reason the constant exists lives beside the constant.
  if (grammar.excluded.includes(actionId))
    return `plan-grammar-declared-exclusion:${grammar.excludedDeclarations[actionId]}`;
  if (![...catalogEntry.types.values()].every((type) => grammar.argumentTypes.includes(type)))
    return "plan-grammar-argument-type";
  return null;
}

/**
 * One action's row of the matrix: the surfaces that carry it, and for every argument the union names, the surfaces that
 * refuse it while another admits it. An absent surface is a finding unless its reason AND a route for the action are both
 * read - `route` is the tool this gate found for the action, or null when the action has nowhere to go.
 *
 * Returned rather than pushed into a caller's arrays, so the accumulation in `compareSurfaces` stays a loop over rows and
 * this function stays one reading per cell.
 */
function compareAction(actionId, catalogEntry, carried, grammarSurface, route) {
  const findings = [];
  const declared = [];
  const omitted = [];
  const present = [];
  for (const surfaceId of SURFACE_IDS) {
    const actions = carried.get(surfaceId);
    if (actions.has(actionId)) {
      present.push({ surfaceId, arguments: actions.get(actionId) });
      continue;
    }
    const declaration = omissionDeclaration(actionId, surfaceId, catalogEntry, grammarSurface);
    if (declaration === null || route === null) {
      findings.push(`${CODES.omits}:${actionId}:${surfaceId}`);
      continue;
    }
    declared.push(declaration);
    omitted.push({ surfaceId, declaration });
  }
  const arguments_ = [...new Set(present.flatMap((surface) => [...surface.arguments]))].sort();
  for (const argument of arguments_) {
    const admitting = present.filter((surface) => surface.arguments.has(argument));
    if (admitting.length === 0) continue;
    const admittingSurface = admitting.map((surface) => surface.surfaceId).sort()[0];
    for (const surface of present.filter((candidate) => !candidate.arguments.has(argument)))
      findings.push(`${CODES.refuses}:${actionId}:${argument}:${surface.surfaceId}:${admittingSurface}`);
  }
  return { findings, declared, omitted, pairs: arguments_.length };
}

/**
 * The projector must forward exactly the arguments its action declares.
 *
 * A mount is a claim about the arguments its action carries, whether it spells them or forwards them; the set the action's
 * catalog entry declares is the one it had to match. A difference in EITHER direction is `tool_args_disagrees_with_
 * declaration:<action>` - a finding rather than a blocked run, because both readings were taken and both are readable: this
 * is the two of them disagreeing, which is the defect, not a reading this gate could not make.
 */
function projectionDisagreements(forwarded, catalog) {
  const findings = [];
  for (const [actionId, names] of forwarded) {
    const entry = catalog.get(actionId);
    if (entry === undefined) continue;
    if (names.size === entry.arguments.size && [...names].every((name) => entry.arguments.has(name))) continue;
    findings.push(`${CODES.disagrees}:${actionId}`);
  }
  return findings;
}

/**
 * The argument each surface lets the caller LEAVE OUT, crossed with the surface that still demands it.
 *
 * A key set states which names travel; the permission states which of them may be missing from a request. Two surfaces
 * declare that permission in a form this gate can read - the wire's `resolvableArguments`, and the catalogue's
 * `resolvedAtExecution` flag on the argument itself, which the Mod's runtime parser consults (`HasExecutionArgumentShape`)
 * - and when they disagree, one of the two permissions is false.
 *
 * THE DIRECTION THAT IS A FINDING IS THE WIRE'S PERMISSION. A wire that admits an omission the published descriptor does
 * not declare forwards a request the Mod refuses `invalid_args`, and the caller had no way to know: it followed the
 * permission the Host stated. That is `surface_requires_what_another_calls_optional:<action>:<argument>:catalog:wire`.
 *
 * THE OTHER DIRECTION IS MEASURED, NOT FAILED, AND SAYS SO. A descriptor permitting an omission the wire still demands is
 * the wire being STRICTER than its own publication - a different owner's unit, already counted by name in
 * `host/src/protocol-catalog-agreement.test.ts` - and the report prints its size so this gate's green is never read as
 * having closed it.
 */
function requirednessDisagreements(wireSurface, catalogSurface, carried) {
  const findings = [];
  const debt = [];
  const catalogCarried = carried.get("catalog");
  const wireCarried = carried.get("wire");
  for (const [actionId, names] of wireSurface.optional) {
    if (!catalogCarried.has(actionId)) continue;
    const permitted = catalogSurface.actions.get(actionId)?.optional ?? new Set();
    for (const name of names)
      if (!permitted.has(name)) findings.push(`${CODES.requires}:${actionId}:${name}:catalog:wire`);
  }
  for (const [actionId, entry] of catalogSurface.actions) {
    if (!wireCarried.has(actionId)) continue;
    const permitted = wireSurface.optional.get(actionId) ?? new Set();
    for (const name of entry.optional)
      if (wireCarried.get(actionId).has(name) && !permitted.has(name)) debt.push(`${actionId}:${name}`);
  }
  return { findings: findings.sort(), debt: debt.sort() };
}

/** The verdict, worst first: a surface this gate could not read is blocked even when other surfaces also disagree. */
function verdictOf({ findings, problems, blocks }) {
  if (blocks.length > 0 || problems.length > 0) return "blocked";
  return findings.length > 0 ? "failed" : "passed";
}

/**
 * The matrix, over the sources it is given.
 *
 * `sources` is the files' text plus the parsed catalog, so the falsifier injects a violation into a real declaration
 * instead of rewriting the reader. `argumentDeclarations` is `host/src/games/stardew/tools/action-registry.ts`, read for the frozen argument
 * tables a mount forwards by name, for the expression declaration the plan vocabulary excludes, AND for the Host's own
 * action tables - the last of which DOES add a population: those ids were once believed to carry no actions of their own
 * (see `readHostActionSurfaces`), which is the premise that let a name nothing declares sit in the adapter table.
 * `planSurfaceComposition` and `planSurfaceFilter` are the two files that decide
 * which of the BUILT tools the live Game surface really mounts. `examined` is the number of actions any surface names,
 * `pairs` is the number of (action, argument) cells those actions contribute - the two numbers a zero can hide behind.
 */
export function checkActionSurfaceParity(sources) {
  const {
    catalogSurface,
    wireSurface,
    toolSurface,
    grammarSurface,
    carried,
    populations,
    actionIds,
    problems,
    blocks,
  } = readSurfaces(sources);
  const delivery = readPlanSurfaceDelivery({
    composition: sources.planSurfaceComposition ?? "",
    filter: sources.planSurfaceFilter ?? "",
    registry: sources.planSurfacePredicate ?? "",
    actionIds: [...catalogSurface.actions.keys()],
    planCarried: new Set(grammarSurface.actions.keys()),
    expressionOnly: new Set(grammarSurface.expressionOnly),
    hasTool: (actionId) => toolSurface.routes.has(actionId),
  });
  const reading = deliveredReading(delivery, toolSurface, grammarSurface, actionIds);
  const findings = projectionDisagreements(toolSurface.forwarded, catalogSurface.actions);
  const requiredness = requirednessDisagreements(wireSurface, catalogSurface, carried);
  findings.push(...requiredness.findings);
  const hostActions = readHostActionSurfaces(sources.argumentDeclarations ?? "");
  problems.push(...hostActions.problems);
  const namedNowhere = [];
  for (const [surfaceId, named] of hostActions.tables)
    for (const actionId of named)
      if (!catalogSurface.actions.has(actionId)) {
        namedNowhere.push(actionId);
        blocks.push(`${CODES.notDeclared}:${actionId}:${surfaceId}`);
      }
  // A composition that declares the plan surface and a filter this reader cannot classify is not a passing reading: the
  // gate cannot say what the model is handed, so it names the reason instead of vouching for the built set.
  for (const problem of delivery.problems) findings.push(`${CODES.notMeasured}:${problem}`);
  // Named once per action as well as once per omitted surface: a route is what makes a declaration an excuse, so an
  // action nothing reaches has to appear in the findings even when every surface that omits it has a reason for it.
  for (const actionId of reading.unrouted) findings.push(`${CODES.noRoute}:${actionId}`);
  const declarations = new Map();
  const omittedWithRoute = [];
  let pairs = 0;
  for (const actionId of actionIds) {
    const catalogEntry = catalogSurface.actions.get(actionId);
    if (catalogEntry === undefined) continue;
    const route = reading.routeOf(actionId);
    const row = compareAction(actionId, catalogEntry, carried, grammarSurface, route);
    findings.push(...row.findings);
    pairs += row.pairs;
    for (const declaration of row.declared) declarations.set(declaration, (declarations.get(declaration) ?? 0) + 1);
    if (row.omitted.length > 0)
      omittedWithRoute.push({
        actionId,
        route,
        surfaces: row.omitted.map((entry) => entry.surfaceId),
        declarations: [...new Set(row.omitted.map((entry) => entry.declaration))].sort(),
      });
  }
  findings.sort();
  return Object.freeze({
    status: verdictOf({ findings, problems, blocks }),
    examined: actionIds.length,
    surfaces: SURFACE_IDS.length,
    pairs,
    populations,
    wireKeysets: Object.freeze({
      ...wireSurface.keysets,
      optional: [...wireSurface.optional.values()].reduce((total, names) => total + names.size, 0),
      actions: wireSurface.optional.size,
      disagreeing: requiredness.findings.length,
      wireStricter: requiredness.debt.length,
    }),
    hostActions: Object.freeze({
      named: new Set([...hostActions.tables.values()].flatMap((named) => [...named])).size,
      declaredInMod: catalogSurface.actions.size,
      namedNowhere: Object.freeze([...new Set(namedNowhere)].sort()),
      bySurface: Object.freeze(
        Object.fromEntries([...hostActions.tables].map(([surfaceId, named]) => [surfaceId, named.size])),
      ),
    }),
    routes: { reachable: actionIds.length - reading.unrouted.length, unreachable: reading.unrouted },
    delivery: {
      declared: delivery.declared,
      measured: delivery.delivered !== null,
      built: reading.toolFaceIds.length,
      delivered: reading.deliveredFaces.length,
      expressionKept: reading.deliveredFaces.filter((id) => grammarSurface.expressionOnly.includes(id)).length,
      keptBecauseNotCarried: reading.deliveredFaces.filter((id) => !grammarSurface.expressionOnly.includes(id)).length,
      replacedByPlan: reading.replacedByPlan.length,
      droppedWithNoPlanRow: reading.droppedWithNoPlanRow,
      notApplicable: reading.replacedByPlan,
      problems: delivery.problems,
    },
    declarations: Object.fromEntries([...declarations].sort(([left], [right]) => left.localeCompare(right))),
    omittedWithRoute,
    grammar: {
      lifecycles: grammarSurface.lifecycles,
      argumentTypes: grammarSurface.argumentTypes,
      expressionOnly: grammarSurface.expressionOnly,
      excluded: grammarSurface.excluded,
      excludedDeclarations: grammarSurface.excludedDeclarations,
      omittedForLifecycle: grammarSurface.omittedForLifecycle,
      omittedForExpression: grammarSurface.omittedForExpression,
      omittedForDeclaration: grammarSurface.omittedForDeclaration,
      omittedForArgumentType: grammarSurface.omittedForArgumentType,
    },
    findings,
    blocked: [...problems, ...blocks],
  });
}

/** Every surface read once, its population, and the blocks a population of zero is. */
function readSurfaces({
  catalog,
  wire,
  planGrammar,
  planAtomicBuilder,
  planLifecycles,
  toolSchema,
  mod,
  argumentDeclarations,
}) {
  const problems = [];
  const blocks = [];
  const catalogSurface = readCatalogSurface(catalog);
  const wireSurface = readWireSurface(wire ?? "");
  const modSurface = readModSurface(mod ?? "", catalogSurface);
  const grammarSurface = readPlanGrammarSurface(
    planGrammar ?? "",
    catalogSurface,
    readExpressionOnlyIds(argumentDeclarations ?? ""),
    planLifecycles ?? planGrammar ?? "",
    planAtomicBuilder ?? "",
  );
  const toolSurface = readToolSurface(toolSchema ?? "", catalogSurface, argumentDeclarations ?? "");
  for (const [id, surface] of [
    ["catalog", catalogSurface],
    ["wire", wireSurface],
    ["mod", modSurface],
    ["plan-grammar", grammarSurface],
    ["tool-schema", toolSurface],
    ["tool-args", { actions: toolSurface.forwarded, problems: [] }],
  ])
    problems.push(...surface.problems.map((problem) => (problem.includes(":") ? problem : `${problem}:${id}`)));
  const carried = new Map([
    ["catalog", new Map([...catalogSurface.actions].map(([actionId, entry]) => [actionId, entry.arguments]))],
    ["mod", modSurface.actions],
    ["plan-grammar", grammarSurface.actions],
    ["tool-args", toolSurface.forwarded],
    ["tool-schema", toolSurface.actions],
    ["wire", wireSurface.actions],
  ]);
  const populations = Object.fromEntries(SURFACE_IDS.map((id) => [id, carried.get(id).size]));
  for (const id of SURFACE_IDS) if (carried.get(id).size === 0) blocks.push(`action_surface_population_empty:${id}`);
  const actionIds = [...new Set([...carried.values()].flatMap((actions) => [...actions.keys()]))].sort();
  if (actionIds.length === 0) blocks.push("action_surface_population_empty");
  for (const [surfaceId, actions] of carried)
    for (const actionId of actions.keys())
      if (!catalogSurface.actions.has(actionId)) blocks.push(`${CODES.notDeclared}:${actionId}:${surfaceId}`);
  return {
    catalogSurface,
    wireSurface,
    toolSurface,
    grammarSurface,
    carried,
    populations,
    actionIds,
    problems,
    blocks,
  };
}

/**
 * What each action's route is, and which tool faces the plan surface does not have.
 *
 * The route an omitted action must have is "a plan row, or a tool the live surface really mounts". When the composition
 * cannot be read, the built set is the only thing this gate can vouch for - and the printed `not measured` line says so.
 */
function deliveredReading(delivery, toolSurface, grammarSurface, actionIds) {
  const planCarried = new Set(grammarSurface.actions.keys());
  const deliveredTools = delivery.delivered ?? new Set(toolSurface.routes.keys());
  const routeOf = (actionId) => {
    if (planCarried.has(actionId)) return "a plan row";
    if (!deliveredTools.has(actionId)) return null;
    return toolSurface.routes.get(actionId) ?? "a mounted tool";
  };
  const toolFaceIds = [...toolSurface.actions.keys()];
  const deliveredFaces = delivery.delivered === null ? toolFaceIds : toolFaceIds.filter((id) => deliveredTools.has(id));
  return {
    routeOf,
    unrouted: actionIds.filter((actionId) => routeOf(actionId) === null),
    toolFaceIds,
    deliveredFaces,
    replacedByPlan: toolFaceIds.filter((id) => !deliveredFaces.includes(id) && planCarried.has(id)),
    droppedWithNoPlanRow: toolFaceIds.filter((id) => !(deliveredFaces.includes(id) || planCarried.has(id))),
  };
}

/** Read one checkout's five authorities and the argument declarations they forward from, and run the matrix over them. */
export function readActionSurfaceParity({ root = REPOSITORY_ROOT } = {}) {
  const sources = {};
  const blocked = [];
  for (const [key, path] of [
    ["wire", PATHS.wire],
    ["planGrammar", PATHS.planGrammar],
    ["planLifecycles", PATHS.planLifecycles],
    ["toolSchema", PATHS.toolSchema],
    ["mod", PATHS.mod],
    ["argumentDeclarations", PATHS.actionRegistry],
    ["planSurfaceComposition", PATHS.planSurfaceComposition],
    ["planSurfaceFilter", PATHS.planSurfaceFilter],
    ["planSurfacePredicate", PATHS.planSurfacePredicate],
  ]) {
    try {
      sources[key] = readFileSync(resolve(root, path), "utf8");
    } catch {
      blocked.push(`action_surface_source_missing:${path}`);
      sources[key] = "";
    }
  }
  try {
    sources.planAtomicBuilder = readFileSync(resolve(root, PATHS.planAtomicBuilder), "utf8");
  } catch {
    sources.planAtomicBuilder = "";
  }
  try {
    sources.catalog = JSON.parse(readFileSync(resolve(root, PATHS.catalog), "utf8"));
  } catch {
    blocked.push(`action_surface_source_missing:${PATHS.catalog}`);
    sources.catalog = { actions: null };
  }
  const report = checkActionSurfaceParity(sources);
  return {
    ...report,
    blocked: [...blocked, ...report.blocked],
    status: blocked.length > 0 ? "blocked" : report.status,
  };
}

/**
 * The delivery lines: what the live Game surface mounts, and which tool faces therefore do not exist on it.
 *
 * Printed beside the populations rather than folded into them, because the two numbers answer different questions - how
 * many tools are built, and how many are handed to the model - and a reader who sees only the first is reading the
 * surface this gate used to certify.
 */
function deliveryLines(delivery) {
  if (!delivery.measured)
    return [
      `plan surface delivery: not measured (${delivery.problems.join(" · ")}) · the built set is all this gate can ` +
        "vouch for",
    ];
  if (!delivery.declared)
    return [`plan surface delivery: not declared · every built action tool is mounted (${delivery.built})`];
  return [
    `plan surface delivery: declared · action tools built ${delivery.built} · delivered ${delivery.delivered} ` +
      `(expression-only ${delivery.expressionKept} · the plan cannot carry them ${delivery.keptBecauseNotCarried}) · ` +
      `replaced by a plan row ${delivery.replacedByPlan} · dropped with no plan row ` +
      `${delivery.droppedWithNoPlanRow.length}`,
    `tool faces not applicable on the plan surface: tool-schema ${delivery.notApplicable.length} · tool-args ` +
      `${delivery.notApplicable.length} (the plan carries them) - their face above measures the BUILT declaration, ` +
      "which only a composition that does not declare `planActionSurface` mounts",
  ];
}

/** Every authority's population, the routes, then the declarations they justify, then one line per finding. */
export function describeReport(report) {
  const lines = [
    `actions examined ${report.examined} · surfaces ${report.surfaces} · pairs checked ${report.pairs}`,
    `population per authority: ${SURFACE_IDS.map((id) => `${id} ${report.populations[id]}`).join(" · ")}`,
    // The wire's own reading, counted rather than assumed: how many key sets were resolved, how many could not be, and
    // how many omissions one surface still calls required. `readable 0` is blocked by the reader, never a clean matrix.
    `wire argument key sets: examined ${report.wireKeysets.examined} · readable ${report.wireKeysets.readable} · ` +
      `unreadable ${report.wireKeysets.unreadable} · disagreeing ${report.wireKeysets.disagreeing}`,
    `wire declared omissions: ${report.wireKeysets.optional} argument(s) over ${report.wireKeysets.actions} action(s) · ` +
      `a surface calls optional and the wire still demands ${report.wireKeysets.wireStricter} ` +
      "(the wire stricter than its publication, its own unit)",
    // Both sides of the crossing this gate did not make until now: the names the Host PUBLISHES, against the surface
    // the Mod declares. A non-zero third number is the finding; a zero population is a blocked reading above.
    `host action ids ${report.hostActions.named} (${Object.entries(report.hostActions.bySurface)
      .map(([surfaceId, named]) => `${surfaceId.replace(/^host-/u, "")} ${named}`)
      .join(" · ")}) · declared in the Mod ${report.hostActions.declaredInMod} · named nowhere ` +
      `${report.hostActions.namedNowhere.length}`,
    `actions with a route ${report.routes.reachable} · with no route ${report.routes.unreachable.length}`,
    `omission declarations: ${
      Object.keys(report.declarations).length === 0
        ? "none used"
        : Object.entries(report.declarations)
            .map(([name, count]) => `${name} ${count}`)
            .join(" · ")
    }`,
  ];
  for (const entry of report.omittedWithRoute)
    lines.push(
      `omitted with a route: ${entry.actionId} [${entry.declarations.join("/")}] ${entry.surfaces.join("+")} -> ${
        entry.route ?? "no route"
      }`,
    );
  lines.push(...deliveryLines(report.delivery));
  lines.push(
    `plan grammar admission: lifecycles ${report.grammar.lifecycles.join("/")} (omits ${
      report.grammar.omittedForLifecycle.length
    }) · argument types ${report.grammar.argumentTypes.join("/")} (omits ${
      report.grammar.omittedForArgumentType.length
    }) · expression-only ${
      report.grammar.expressionOnly.length === 0 ? "none" : report.grammar.expressionOnly.join("/")
    } (omits ${report.grammar.omittedForExpression.length}) · excluded by a named declaration ${
      report.grammar.excluded.length === 0
        ? "none"
        : report.grammar.excluded
            .map((actionId) => `${actionId} ${report.grammar.excludedDeclarations[actionId]}`)
            .join("/")
    } (omits ${report.grammar.omittedForDeclaration.length})`,
  );
  for (const entry of report.blocked) lines.push(`blocked: ${entry}`);
  for (const entry of report.findings) lines.push(entry);
  lines.push(`action surface parity ${report.status}`);
  return lines;
}

function main() {
  const rootIndex = process.argv.indexOf("--root");
  const root = rootIndex < 0 ? REPOSITORY_ROOT : resolve(process.argv[rootIndex + 1] ?? REPOSITORY_ROOT);
  const report = readActionSurfaceParity({ root });
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ gate: "action_surface_parity/v1", ...report }, null, 2)}\n`);
  } else {
    for (const line of describeReport(report)) process.stdout.write(`${line}\n`);
  }
  process.exitCode = EXIT[report.status];
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file:///${process.argv[1].replaceAll("\\", "/")}`).href
)
  main();
