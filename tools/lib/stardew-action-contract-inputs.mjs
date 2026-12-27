/**
 * The closed contract input syntax for arguments and the fixture hand: `$snapshot.<path>`, row-binding paths and
 * `fixture`.
 *
 * Split out of `stardew-action-smoke-contract.mjs` when those rules pushed that file over its 1700-line ceiling; the
 * loader stays the owner of the format and passes its own `fail`/`assertKeys` in so every refusal keeps its code and
 * name.
 */

import {
  fixtureScenarioArmsAction,
  isKnownNativeLocalFixtureScenario,
} from "../../packages/stardew-tooling/src/stardew-native-local-fixture-scenarios.mjs";

const FIXTURE_KEYS = Object.freeze(["heldItemQualifiedId", "scenario"]);
/** The fixture's declared hand: the same qualified item id shape and 64-character ceiling the Mod's config gate reads. */
const QUALIFIED_ITEM_ID = /^\([A-Z]{1,3}\)[A-Za-z0-9_]+$/u;
const QUALIFIED_ITEM_ID_MAX_CHARS = 64;

/**
 * The closed set of snapshot root paths an argument may bind, as path -> segments.
 *
 * Only scalar snapshot facts an action argument can name belong here: `tile.x`/`tile.y` are the actor's own tile,
 * which `toggle_tool_light` addresses without any target row carrying it. Lists, nested rows and expressions are
 * discovery/secondary bindings or code, never a snapshot path.
 */
export const SNAPSHOT_ARGUMENT_PATHS = Object.freeze({
  "tile.x": Object.freeze(["tile", "x"]),
  "tile.y": Object.freeze(["tile", "y"]),
});

const SNAPSHOT_SUBSTITUTION = /^\$snapshot\.(.*)$/u;
const SECONDARY_PLACEHOLDER = /^\$secondary\.[A-Za-z][A-Za-z0-9_]{0,63}$/u;
const TARGET_SUBSTITUTION = /^\$target\.(.*)$/u;
const TARGET_BINDING_PATH = /^([A-Za-z][A-Za-z0-9_]{0,63})(?:\[([^\]]*)\])?$/u;
const TARGET_ARRAY_INDEX = /^(?:0|[1-9][0-9]*)$/u;

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Parse one row-binding path: a direct `field`, or `field[index]` with a strict canonical non-negative integer index.
 *
 * The index is a path fact the format can validate before a game runs: negative, fractional, signed, padded or
 * non-numeric indices are refused by the caller, never sent as a literal argument value.
 */
export function parseTargetBindingPath(value) {
  if (typeof value !== "string") return Object.freeze({ problem: "field" });
  const match = TARGET_BINDING_PATH.exec(value);
  if (match === null) return Object.freeze({ problem: "field" });
  if (match[2] === undefined) return Object.freeze({ field: match[1], index: null, indexText: null });
  if (!(TARGET_ARRAY_INDEX.test(match[2]) && Number.isSafeInteger(Number(match[2]))))
    return Object.freeze({ problem: "index", field: match[1], indexText: match[2] });
  return Object.freeze({ field: match[1], index: Number(match[2]), indexText: match[2] });
}

/** `$target.<field>` or `$target.<field>[<index>]`. */
function substitutionField(value) {
  if (typeof value !== "string") return null;
  const match = TARGET_SUBSTITUTION.exec(value);
  if (match === null) return null;
  const parsed = parseTargetBindingPath(match[1]);
  return parsed.problem === undefined && parsed.index === null ? parsed.field : null;
}

function isBindingPlaceholder(value) {
  if (typeof value !== "string") return false;
  const snapshot = SNAPSHOT_SUBSTITUTION.exec(value);
  if (snapshot !== null) return Object.hasOwn(SNAPSHOT_ARGUMENT_PATHS, snapshot[1]);
  if (SECONDARY_PLACEHOLDER.test(value)) return true;
  const target = TARGET_SUBSTITUTION.exec(value);
  return target !== null && parseTargetBindingPath(target[1]).problem === undefined;
}

/**
 * Refuse a `$snapshot.<path>` argument whose path is outside the closed list, naming the argument and the path.
 *
 * A path is data only when the format already knows what snapshot fact it names; an unknown path is refused at load
 * rather than sent as a literal string or resolved at run time.
 */
function assertSnapshotArgumentBindings(args, where, fail) {
  for (const [name, value] of Object.entries(args)) {
    if (typeof value !== "string") continue;
    const match = SNAPSHOT_SUBSTITUTION.exec(value);
    if (match === null) continue;
    if (Object.hasOwn(SNAPSHOT_ARGUMENT_PATHS, match[1])) continue;
    fail("snapshot_binding_path_invalid", `${where}.${name}:${match[1]}`);
  }
}

/**
 * One predicate per declared argument type, so the type check is a lookup rather than a chain of conditionals.
 *
 * A type this table does not carry is not checked here: the surface could publish a fourth one tomorrow, and refusing
 * it would be this file inventing a rule the declaration does not state.
 */
const DECLARED_TYPE_AGREES = Object.freeze({
  integer: (value) => Number.isInteger(value),
  string: (value) => typeof value === "string",
  boolean: (value) => typeof value === "boolean",
});

/**
 * The contract's argument names and types, against the ones the action's declaration carries - every one of them.
 *
 * A CONTRACT THAT LOADS IS NOT A FRAME THAT CAN BE SENT, and until this check existed the format only knew the first
 * fact. `deposit_silo_hay`'s draft carried `{x, y, expectedTargetId}`; the declaration carries `{x, y, slot,
 * expectedTargetId}` and the Mod's `ExecutionArgumentProperties` switch demands the frame's `args` match it exactly
 * (`HasExactProperties`), so the live slice came back `bridge_rejected:invalid_envelope` with `dispatchMs` 0. The
 * frame was never sent, and two gates had already said yes - this one, and a fake-world equivalence that compared
 * verdicts between two drivers whose arguments it never looked at.
 *
 * THREE DISAGREEMENTS, ONE REFUSAL. `missing` is an argument the declaration requires and the contract omits (the
 * deposit case); `extra` is one the declaration does not carry; `wrongtype` is a value that is not the declared type.
 * One code rather than three, because they are one fact - this argument object is not this action's - and a reader of
 * a blocked run should not have to learn three names to find that out.
 *
 * A `$target.<field>` SUBSTITUTION IS EXEMPT FROM THE TYPE CHECK. Discovery rows are untyped data published by the
 * Mod, so the format cannot know whether `$target.x` is an integer; what it CAN know is that the name is declared,
 * and that is what the other two branches read. An approved `$snapshot.<path>` placeholder is exempt for the same
 * reason.
 */
function assertArgsAgreeWithDeclaration(args, facts, fail) {
  const declared = facts.argumentSchema;
  const declaredNames = Object.keys(declared).sort();
  const parts = [];
  const missing = declaredNames.filter((name) => !Object.hasOwn(args, name) || args[name] === undefined);
  if (missing.length > 0) parts.push(`missing:${missing.join(",")}`);
  const extra = Object.keys(args)
    .filter((name) => !Object.hasOwn(declared, name))
    .sort();
  if (extra.length > 0) parts.push(`extra:${extra.join(",")}`);
  const wrongType = [];
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(declared, name) || isBindingPlaceholder(value)) continue;
    const type = declared[name].type;
    const agrees = DECLARED_TYPE_AGREES[type]?.(value) ?? true;
    if (!agrees) wrongType.push(`${name}(expected_${type}:actual=${JSON.stringify(value)})`);
  }
  if (wrongType.length > 0) parts.push(`wrongtype:${wrongType.join(",")}`);
  if (parts.length === 0) return;
  fail(
    "contract_args_disagree_with_the_declaration",
    `${facts.actionId}:${parts.join(":")}:declared=${declaredNames.join(",")}`,
  );
}

/**
 * The fixture options a contract carries beyond its derived scenario: the declared hand and an explicit world override.
 *
 * A block with no options is refused instead of loaded as a no-op, the id is checked with the fixture's own shape, and
 * a scenario override must be one the Mod arms and the fixture library selects for this contract's action.
 */
function validateFixture(fixture, facts, { fail, assertKeys }) {
  if (fixture === undefined) return Object.freeze({});
  if (!isPlainObject(fixture)) fail("fixture_not_object", facts.actionId);
  assertKeys(fixture, FIXTURE_KEYS, "fixture");
  if (Object.keys(fixture).length === 0) fail("fixture_empty", facts.actionId);
  const held = fixture.heldItemQualifiedId;
  if (held !== undefined) {
    if (
      typeof held !== "string" ||
      held.length === 0 ||
      held.length > QUALIFIED_ITEM_ID_MAX_CHARS ||
      !QUALIFIED_ITEM_ID.test(held)
    )
      fail("fixture_held_item_invalid", `${facts.actionId}:${JSON.stringify(held)}`);
  }
  const scenario = fixture.scenario;
  if (scenario !== undefined) {
    if (typeof scenario !== "string" || scenario.length === 0)
      fail("fixture_scenario_invalid", `${facts.actionId}:${JSON.stringify(scenario)}`);
    if (!isKnownNativeLocalFixtureScenario(scenario)) fail("fixture_scenario_unknown", `${facts.actionId}:${scenario}`);
    if (!fixtureScenarioArmsAction(scenario, facts.actionId))
      fail("fixture_scenario_unarmed", `${facts.actionId}:${scenario}`);
  }
  return Object.freeze({
    ...(held === undefined ? {} : { heldItemQualifiedId: held }),
    ...(scenario === undefined ? {} : { scenario }),
  });
}

/** The argument and fixture validation functions bound to the loader's own refusal helpers. */
export function createContractInputRules({ fail, assertKeys }) {
  const validateArgs = (args, facts) => {
    if (!isPlainObject(args)) fail("args_not_object");
    assertSnapshotArgumentBindings(args, `${facts.actionId}.args`, fail);
    assertArgsAgreeWithDeclaration(args, facts, fail);
    return Object.freeze({ ...args });
  };
  const validateStaleArgs = (args) => {
    if (!isPlainObject(args)) fail("stale_args_not_object");
    for (const [name, value] of Object.entries(args)) {
      if (typeof value !== "string" && substitutionField(value) === null)
        fail("stale_args_value_invalid", `${name}:${typeof value}`);
    }
    assertSnapshotArgumentBindings(args, "stale.args", fail);
    return Object.freeze({ ...args });
  };
  return Object.freeze({
    validateArgs,
    validateStaleArgs,
    validateFixture: (fixture, facts) => validateFixture(fixture, facts, { fail, assertKeys }),
  });
}
