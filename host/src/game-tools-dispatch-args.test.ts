import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS,
  isDescriptorDerivedActionId,
} from "./extensions/stardew/tools/action-registry.js";

/**
 * The two ways a mounted action can be MOUNTED BUT UNUSABLE - neither of which a native-local runner can see, because
 * those runners call `client.execute` directly and the Host's request validation never runs during a live gate.
 *
 *   1. `toArgs(params)` is the ONLY source of the wire arguments
 *      (`executeGameAction(..., definition.toArgs(params), ...)`), so a mount that derives a complete parameter schema
 *      and then forwards nothing sends an empty `args` and `validateExecutionRequest` refuses every call. Six published
 *      actions shipped that way - use_obelisk, withdraw_silo_hay, clear_fish_pond, toggle_animal_door,
 *      build_farm_building, accept_daily_quest - visible to the agent and dead on every invocation.
 *   2. `isModDescriptorComplete` answers only for the ids `MOD_DESCRIPTOR_REQUIREMENTS` carries, and `false` for
 *      every other id, so a mount block asking about an action nobody enrolled is never mounted and never appears
 *      in `visibleActionsFromModCatalog`: the agent cannot see it. Promoting such an action changes its lifecycle
 *      and its gate while the tool does not exist.
 *
 * Both assertions read the two sources of truth - the mount blocks in `game-tools.ts` and the Mod's own catalog - so a
 * newly mounted action is covered the moment it is mounted rather than when someone remembers to extend a list.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const GAME_TOOLS = readFileSync(join(ROOT, "host", "src", "extensions", "stardew", "tools", "game-tools.ts"), "utf8");
const CATALOG = readFileSync(
  join(ROOT, "integrations", "stardew", "src", "Core", "Policy", "FarmhandActionDefinitions.cs"),
  "utf8",
);

/** The mount blocks, with the action id and the toArgs expression that feeds the request. */
function mountBlocks() {
  const blocks: Array<{ action: string; params: string; body: string }> = [];
  // The mount's action literal is the `find` predicate that selects the registration, and the arrow it belongs to
  // closes right after the id (`")`), not with the comma an object-literal comparison would have. Reading `",`
  // here found ZERO blocks after the mounts were rewritten into that shape, which is why this case failed with
  // "expected the mount blocks to be found, found 0" - and why the pattern is written to the CURRENT shape with
  // the floor assertion below still guarding it.
  const re = /entry\.actionId === "([a-z_]+)"\)[\s\S]{0,1200}?toArgs: \(([^)]*)\) => \(([\s\S]{0,400}?)\),\n/g;
  for (const match of GAME_TOOLS.matchAll(re)) {
    const [, action, params, body] = match;
    assert.ok(
      action !== undefined && params !== undefined && body !== undefined,
      "the mount-block pattern must capture action, params and body together",
    );
    blocks.push({ action, params: params.trim(), body: body.trim() });
  }
  // The projection loop: ONE block serves every action in the registry's own id list, so the population it covers is
  // that list and the expression it forwards with is the loop body's own `toArgs`.
  const loop = /for \(const [A-Za-z_$][\w$]* of STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS\) \{([\s\S]*?)\n  \}/u.exec(
    GAME_TOOLS,
  );
  const forwards = loop === null ? null : /toArgs: \(([^)]*)\) => ([\s\S]{0,120}?),\n/u.exec(loop[1]!);
  if (forwards !== null)
    for (const action of STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS)
      blocks.push({ action, params: forwards[1]!.trim(), body: forwards[2]!.trim() });
  return blocks;
}

/** Every action id a mount block asks the completeness gate about, straight from the source. */
function gateGuardedActionIds(): readonly string[] {
  const calls = GAME_TOOLS.matchAll(/isModDescriptorComplete\("([a-z_]+)"/gu);
  // The projection loop asks the same gate once, for the action the current iteration names, so its ids are read from
  // the list the loop iterates rather than from a literal argument a loop cannot write.
  const projected = /for \(const [A-Za-z_$][\w$]* of STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS\)/u.test(GAME_TOOLS)
    ? [...STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS]
    : [];
  return [...new Set([...calls].map((match) => match[1]!).concat(projected))].sort();
}

/** The arguments the Mod declares, in EITHER descriptor syntax (the long form or the `A(...)` shorthand). */
function declaredArgumentNames(id: string): string[] | null {
  const at = CATALOG.indexOf('E("' + id + '"');
  if (at === -1) return null;
  const segment = CATALOG.slice(at, at + 3000);
  const lifecycle = segment.indexOf("FarmhandActionLifecycle");
  const head = lifecycle > 0 ? segment.slice(0, lifecycle) : segment;
  const names = [
    ...[...head.matchAll(/new FarmhandActionArgument\("([A-Za-z]+)"/g)].map((m) => m[1]),
    ...[...head.matchAll(/\(\s*"([A-Za-z]+)",\s*"(?:integer|string|boolean|number)"\s*\)/g)].map((m) => m[1]),
  ].filter((name): name is string => name !== undefined);
  return [...new Set(names)];
}

test("every mount forwards the arguments its action declares", () => {
  const blocks = mountBlocks();
  assert.ok(blocks.length >= 20, `expected the mount blocks to be found, found ${blocks.length}`);

  const offenders: string[] = [];
  for (const block of blocks) {
    const declared = declaredArgumentNames(block.action);
    assert.notEqual(declared, null, `${block.action} has a mount block but is not in the Mod catalog`);
    if (declared!.length === 0) continue;
    const source = block.params.length > 0 ? block.params : "params";
    // TWO legitimate forms. The explicit one names each declared argument from the tool's own input. The generic one
    // delegates to a helper that takes the names off the descriptor - the stronger design, because the schema and the
    // wire args then come from one source. That helper is asserted below, so "delegates to something" is not a loophole.
    const delegated = new RegExp(
      "declaredArguments\\(\\s*(?:registration\\.)?descriptor\\s*,\\s*" + source + "\\s*\\)",
    ).test(block.body);
    const forwardsAll =
      delegated ||
      declared!.every((name) =>
        new RegExp("\\b" + name + ":\\s*[A-Za-z]*\\(?\\s*" + source + "\\." + name + "\\b").test(block.body),
      );
    if (!forwardsAll) offenders.push(`${block.action} declares [${declared!.join(", ")}] but sends "${block.body}"`);
  }
  assert.deepEqual(offenders, [], "a mount that drops its arguments is a tool the agent can call and never use");
});

test("every action the mount gate asks about is enrolled, or it cannot be seen at all", () => {
  const guarded = gateGuardedActionIds();
  assert.ok(guarded.length > 0, "blocked: no mount block asks the completeness gate, so this gate examines nothing");
  const unreachable = guarded.filter((action) => !isDescriptorDerivedActionId(action));
  assert.deepEqual(
    unreachable,
    [],
    "isModDescriptorComplete answers false for every id the requirement table does not carry, so a mount block asking " +
      "about an unenrolled action is dead: nothing mounts it and the action never reaches the Agent",
  );
});

test("a delegated forwarder reads the argument names off the descriptor", () => {
  const at = GAME_TOOLS.indexOf("function declaredArguments(");
  assert.notEqual(at, -1, "the delegated helper must exist for a mount to rely on it");
  const body = GAME_TOOLS.slice(at, GAME_TOOLS.indexOf("\n}", at));
  assert.match(
    body,
    /declaredArgumentNames\(descriptor\)/,
    "it must take the NAMES from the descriptor: forwarding the params object whole would send keys the wire does not declare",
  );
});
