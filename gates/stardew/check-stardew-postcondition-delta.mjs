#!/usr/bin/env node
/**
 * Gate: a write action's postcondition must be a READING, not a declaration.
 *
 * WHY. `tools/check-stardew-action-promotion.mjs` refuses a write action whose surface postcondition is still the
 * generic `native_action_postcondition`, and it refuses a placeholder that names no engine fact. That is compliance
 * with a JSON table: it cannot tell whether anything is ever MEASURED. A descriptor row may say `furniture_rotated`
 * while the receipt prints whatever the handler felt like, and the promotion gate stays green because the row is
 * specific.
 *
 * THE DECLARATION is the generated action surface: a write action declares a named postcondition (`furniture_rotated`)
 * or the generic `native_action_postcondition`. The generic name declares NO member, so those actions are outside this
 * gate's population and stay the promotion gate's recorded debt - the count is printed, never silently skipped.
 *
 * THE PHYSICAL SIDE is the receipt the execution path actually emits, and the tree enforces it in two places. This
 * gate reads both, because neither covers the surface alone:
 *
 *   1. THE MOD's succeeded evidence, on the handler the dispatch table routes the action to plus the `Execute*` bodies
 *      it delegates to. The convention is `<member>_before` / `<member>_after` - the same member measured on both
 *      sides of the native call - with the `after` side read off the object graph rather than repeated from a
 *      constant:
 *
 *        integrations/stardew/farmhandexecutioncontroller.colorobjectactions.cs
 *          Color after = chest.playerChoiceColor.Value;                              <- read after the native call
 *          $"...color_before={FormatColor(before)};color_after={FormatColor(after)}"  <- both readings on the receipt
 *
 *      The same evidence also carries an ASSERTION shape, `expected` / `actual`, which every warp, ride and facing
 *      action uses; dropping it would report the strongest evidence in the tree as absent.
 *
 *      THE HANDLER IS RESOLVED FROM THE WIRING, never from a name pattern. An arm is `"<id>" => this.executions.<entry>(`,
 *      and `<entry>` has two shapes: a controller method (`RequestLocalCutWeeds`) or an owned authority reached through a
 *      field (`this.executions.GiftProposals.Offer`). The second resolves through the DECLARATION - the field's declared
 *      type names the authority, that authority's own file holds the dispatched method, and the settlement is whatever
 *      method the Mod itself calls on the same field elsewhere (the frame loop's `this.GiftProposals.Pump(this, nowMs)`,
 *      which mints the gift's terminal from the team's own proposal). No action id and no method name appears in this
 *      gate. A reader that matched only `this.executions.<word>(` dropped the gift's arm outright, fell through to its
 *      Host row, and reported a settlement that prints `proposal_id`, `recipient_player_id`, `qualified_item_id`,
 *      `sent_at`, `answered_at` and `result` as `postcondition_delta_absent` - the shape's absence reported as the
 *      action's defect. That is the class: one action, several readers, each assuming every handler enters through a
 *      `RequestLocal*` method.
 *
 * red-proof: inject the gate's own `--self-verification` mode removes the `_after` reading from the real recolour handler
 * (`RequestLocalColorPlacedObject`) at run time and demands this gate name it -> `postcondition_delta_half`, printed in
 * the run's `self_verification` block (tools/check-stardew-postcondition-delta.mjs --self-verification)
 * red-proof: inject  removing the field declaration `GiftProposalAuthority GiftProposals = new()` leaves
 * `offer_gift_to_player`'s arm unresolvable (`handlerBodies` -> null) instead of resolved by a name in this gate, and
 * the two settlements the rule credits are named in the run's `self_verification` block
 * (tools/check-stardew-postcondition-delta.mjs --self-verification)
 * red-proof: fixture the tree as it stands carries `postcondition_delta_absent` debts (`answer_dialogue`,
 * `respond_level_up`, `sleep`, `send_multiplayer_chat`) whose declared postcondition is an EVENT with no settlement
 * schema behind it, so the gate records them with reasons rather than passing them
 * (tools/stardew-postcondition-delta-baseline.json)
 *
 *   2. THE HOST's completion-evidence contract (`host/src/extensions/stardew/stardew-completion-contracts.ts`): a per-action ROW of the
 *      declarative table that the receipt must satisfy before the Host will call the action complete, either through a
 *      named predicate or an inline key list. That contract names the exact keys, so it is the receipt SCHEMA for those
 *      actions - and it is production code, not a test.
 *
 * An action satisfies the gate when at least one of the two names a complete reading. Neither is a declaration: both
 * are read out of the code that assembles or refuses the receipt.
 *
 * THE THIRD READING, for what neither shape can express: a postcondition that measures no member twice because it is an
 * EVENT - a proposal, a modal answer, a toggle whose two sides are spelled `was_on`/`is_on`. Where neither delta shape
 * finds anything, the Host's completion contract IS the receipt schema, and the action is credited only when that row
 * declares a NON-EMPTY key set and the resolved Mod settlement prints EVERY member of it as a live reading. The rule is
 * anchored to the contract, not to "prints a lot of keys": an empty key set credits nothing, a settlement printing a
 * proper subset credits nothing, and one printing the whole set with a constant in it credits nothing. `toggle_tool_light`
 * is the precedent for what "live" means here - `was_on={wasOn.ToLowerInvariant()}` and `is_on={isOn.ToLowerInvariant()}`
 * are both read off `lantern.on`, one on each side of the native `DoFunction`. Such a reading proves the settlement NAMES
 * what happened, not that a member changed: the gift's `proposal_id` is an identity
 * (`Game1.player.UniqueMultiplayerID`, `GiftProposalAuthority.cs:106`), not a before/after pair, and it is credited and
 * reported as an identity reading.
 *
 * THREE FINDINGS THIS GATE MAKES, and the reviewer's gap is the second:
 *   - `postcondition_delta_absent:<action>:declared=<name>:handler=<where>` - the action declares what changed and no
 *     layer names a reading of it. This is the declaration-without-compliance shape.
 *   - `postcondition_delta_half:<action>:<member>_before has no <member>_after` - the author thought about the member,
 *     wrote what the world was, and never wrote what it became.
 *   - `postcondition_delta_not_measured:<action>:<member>_after=<expr>:<why>` - a slot whose after side is a constant
 *     or a local assigned from nothing, so it would print the same value whatever the world did.
 *
 * MEMBER-vs-DECLARATION DRIFT is measured and printed with names: for every action with a delta, the pair keys are
 * compared against the declared postcondition's words, and `raft_launched` witnessed by `stamina` is reported as
 * `member disjoint`. It is not blocking yet because naming the member a postcondition MEANS is per-action Mod work
 * (the descriptor carries a name and nothing else); this gate records the size of that debt on every run instead of
 * pretending it has none.
 *
 * RED PROOFS (tools/check-stardew-postcondition-delta.test.mjs): deleting `color_after` from the real handler names
 * `postcondition_delta_half:color_placed_object:color`; moving `Color after` to a copy taken before the native call
 * names `postcondition_delta_not_measured:color_placed_object:color`; dropping the key from the Host's contract names
 * the same half on the Host side.
 *
 * REFUSES TO PASS ON ZERO: no write action declaring a postcondition means the surface or the dispatch table moved and
 * this gate measured nothing - `not_measured`, exit 2.
 */

export const gateDeclaration = {
  id: "check-stardew-postcondition-delta",
  domain: "stardew",
  tier: "l1",
  kind: "contract",
};

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  bodyAfterParameters,
  matchingBracket,
  readModSources,
  withoutComments,
} from "../../integrations/stardew/action-development/src/analysis/stardew-mod-csharp-source.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const ROOT = repositoryRoot(import.meta.url);

export const POSTCONDITION_DELTA = Object.freeze({
  surface: "integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
  hostContract: "host/src/extensions/stardew/stardew-completion-contracts.ts",
  baseline: "tools/stardew-postcondition-delta-baseline.json",
  baselineSchema: "gamebuddy-stardew-postcondition-delta-baseline/v1",
  genericName: "native_action_postcondition",
  unavailablePrefix: "postcondition_delta_unavailable",
});

/** Longest shared prefix worth comparing, and the shortest word that can name a fact on its own (`hay`, `color`). */
const SHARED_WORD_PREFIX = 5;
const SHORTEST_FACT_WORD = 4;

// ---------------------------------------------------------------------------
// The Mod side: which bodies an action's execution runs through, and what they put on the receipt
// ---------------------------------------------------------------------------

/**
 * One handler body plus the `Execute*` bodies it delegates to - the unit the Mod's own observation-gap reader calls
 * "the body that touches the world" (`handlerFieldReads` reads the same two hops).
 *
 * `request` is the entry path as the arm spells it: a controller method, or `<field>.<method>` for an arm that reaches an
 * owned authority. The text keeps string literals, because the evidence IS a string: the shared reader's `codeOnly`
 * blanks every key this gate exists to read, and using it here is how a probe reported 0 of 100 delta pairs on a tree
 * carrying 33.
 */
export function handlerBodies({ files, request }) {
  if (typeof request !== "string") return null;
  if (request.includes(".")) return authorityBodies({ files, entry: request });
  const entry = locateMethod(files, request);
  if (entry === null) return null;
  const bodies = [{ ...entry, name: request, text: entry.body }];
  // TRANSITIVE delegation, not one hop: a two-step is ordinary. `ExecuteOpenGeode` opens the menu and hands the smash to
  // the body that reads the pack, so a one-hop walk never saw `geode_owned_after` and reported `open_geode`'s
  // `geode_owned_before` as half a delta while its handler measured the whole pair.
  const visited = new Set([request]);
  let pending = [entry.body];
  while (pending.length > 0) {
    const next = [];
    for (const text of pending) {
      for (const name of new Set([...text.matchAll(/\b(Execute\w+)\s*\(/gu)].map((match) => match[1]))) {
        if (visited.has(name)) continue;
        visited.add(name);
        const inner = locateMethod(files, name);
        if (inner === null) continue;
        bodies.push({ ...inner, name, text: inner.body });
        next.push(inner.body);
      }
    }
    pending = next;
  }
  return bodies;
}

/**
 * The arm spelling every handler family uses, with its FULL entry path: `"<id>" => this.executions.<entry>(`, where
 * `<entry>` is a controller method (`RequestLocalCutWeeds`) or a field and a method (`GiftProposals.Offer`).
 */
const HANDLER_ENTRY_ARM = /"([a-z0-9_]+)"\s*=>\s*this\.executions\.((?:\w+\.)?\w+)\s*\(/gu;

/** The Mod's handler directory - the dispatch table's own home. */
const HANDLER_DIRECTORY = "integrations/stardew/Handlers/";

/**
 * The action -> entry path map, from the handlers' own dispatch arms.
 *
 * `handlerDispatch` (the inventory-reconciliation analysis) answers the same question one shape short: its pattern
 * requires `(` straight after the field, so `this.executions.GiftProposals.Offer(` contributes no arm at all. This gate
 * reads the arm's whole entry path; when that reader grows the second shape, delete this one.
 */
export function actionEntryPoints(sources) {
  const entries = new Map();
  for (const source of sources) {
    if (!source.path.startsWith(HANDLER_DIRECTORY)) continue;
    for (const match of withoutComments(source.source).matchAll(HANDLER_ENTRY_ARM)) entries.set(match[1], match[2]);
  }
  return entries;
}

/** The first body named `name` across the Mod sources, with the file that owns it, or null. */
function locateMethod(files, name) {
  for (const file of files) {
    const body = bodyOf(file, name);
    if (body !== null) return { body, path: file.path };
  }
  return null;
}

/** The first body named `name` in one file, by brace balance, or null. */
function bodyOf(file, name) {
  const pattern = new RegExp(`\\b${name}\\s*(?:<[^<>]{0,80}>)?\\s*\\(`, "gu");
  for (const match of file.text.matchAll(pattern)) {
    const open = file.text.indexOf("(", match.index + match[0].length - 1);
    const close = matchingBracket(file.text, open);
    if (close < 0) continue;
    const body = bodyAfterParameters(file.text, close);
    if (body !== null) return body;
  }
  return null;
}

/**
 * The declared type of the controller field an arm dispatches through, read out of the declaration
 * (`internal readonly GiftProposalAuthority GiftProposals = new();` -> `GiftProposalAuthority`), or null.
 */
function declaredFieldType(files, field) {
  const pattern = new RegExp(`\\b([A-Z]\\w*)\\s+${field}\\s*=\\s*new\\b`, "u");
  for (const file of files) {
    const match = pattern.exec(file.text);
    if (match !== null) return match[1];
  }
  return null;
}

/**
 * The methods the Mod itself calls on that field apart from the dispatched one - the authority's settlement path. Read
 * from the calls (`this.GiftProposals.Pump(this, nowMs)` in the frame loop), so the settlement is never named here.
 */
function settlementMethods(files, field, dispatched) {
  const names = new Set();
  const pattern = new RegExp(`\\bthis\\.${field}\\.(\\w+)\\s*\\(`, "gu");
  for (const file of files)
    for (const match of file.text.matchAll(pattern)) if (match[1] !== dispatched) names.add(match[1]);
  return [...names].sort();
}

/**
 * The bodies behind an arm that reaches an owned authority through a field: the dispatched method plus the settlement
 * the Mod calls on that same field elsewhere. Both live in the authority's own file, so the method is looked up there
 * and not across the tree - and the authority is identified by the field's DECLARED TYPE, which is the Mod's own
 * statement about where the action's body is. No declaration means no resolution: this gate does not guess a file.
 */
function authorityBodies({ files, entry }) {
  const separator = entry.indexOf(".");
  const field = entry.slice(0, separator);
  const dispatched = entry.slice(separator + 1);
  const type = declaredFieldType(files, field);
  if (type === null) return null;
  const owner = files.find((file) => new RegExp(`\\bclass\\s+${type}\\b`, "u").test(file.text));
  if (owner === undefined) return null;
  const bodies = [];
  for (const name of [dispatched, ...settlementMethods(files, field, dispatched)]) {
    const body = bodyOf(owner, name);
    if (body !== null) bodies.push({ name, path: owner.path, text: body });
  }
  return bodies.length === 0 ? null : bodies;
}

/**
 * Every reading a handler puts on its receipt, in the two shapes the Mod uses.
 *
 * Only `KEY={expr}` slots count: a key with no interpolation carries no reading, and counting it would let a prose
 * sentence satisfy the gate. The `{expr}` is kept because the after side's shape is the difference between "we
 * measured it" and "we repeated a constant".
 */
export function evidenceDeltaSlots(text) {
  const slots = new Map();
  for (const match of text.matchAll(/([A-Za-z_][A-Za-z0-9_]*)_(before|after)=\{([^{}]*)\}/gu)) {
    const entry = slots.get(match[1]) ?? { before: null, after: null };
    entry[match[2]] = match[3].trim();
    slots.set(match[1], entry);
  }
  const assertions = new Map();
  for (const match of text.matchAll(/(?:([A-Za-z_][A-Za-z0-9_]*)_)?(expected|actual)=\{([^{}]*)\}/gu)) {
    const prefix = match[1] ?? "";
    const entry = assertions.get(prefix) ?? { expected: null, actual: null };
    entry[match[2]] = match[3].trim();
    assertions.set(prefix, entry);
  }
  const keys = [...slots.keys()].sort();
  return {
    slots,
    assertions,
    pairs: keys.filter((key) => slots.get(key).before !== null && slots.get(key).after !== null),
    // A `_before` with no `_after` is the half this gate exists to name. The reverse - an `_after` alone, e.g.
    // `mutex_locked_after` - is a state observation whose precondition admission already had to establish, not half of
    // a delta, so it is not reported.
    halves: keys.filter((key) => slots.get(key).before !== null && slots.get(key).after === null),
  };
}

/** The member an assertion's `actual` slot names: the last `.member` it reads, else the whole expression. */
export function assertionMember(expression) {
  const trimmed = expression.trim();
  const last = [...trimmed.matchAll(/\.\s*([A-Za-z_][A-Za-z0-9_]*)/gu)].at(-1);
  return last === undefined ? trimmed : last[1];
}

/**
 * Does an `after` slot come from the object graph, or from a constant?
 *
 * `{piece.currentRotation.Value}` reads it at the point of printing. `{FormatColor(after)}` prints a formatter's
 * argument, so the argument is what has to be followed: `after` is a reading only when the handler assigned it from a
 * member expression or a measuring call (`after = chest.playerChoiceColor.Value`, `countAfter = CountItems(...)`).
 *
 * Two shapes are refused whatever they are assigned from: a literal, and anything rooted in a `before` identifier - the
 * before side is measured by definition, and printing it as the after value would make the delta a tautology.
 *
 * Returns `{ live, because }` so the finding can say WHY, instead of asserting a boolean the reader has to trust.
 */
export function resolveAfterReading(expression, text, depth = 0) {
  const trimmed = stripOuterParens(expression.trim());
  if (trimmed.length === 0) return { live: false, because: "empty slot" };
  if (depth > 3) return { live: false, because: `nested too deep to follow: ${trimmed}` };
  if (/^(?:true|false|-?\d+(?:\.\d+)?|"[^"]*")$/u.test(trimmed)) return { live: false, because: "a literal" };
  // A ternary prints one of its branches; the condition is not the reading.
  const branch = ternaryBranch(trimmed);
  if (branch !== null) return resolveAfterReading(branch, text, depth + 1);
  // A guard (`fishTypeAfter ?? "none"`) prints its value side; the fallback is not the reading.
  const guard = splitTopLevelGuard(trimmed);
  if (guard !== null) return resolveAfterReading(guard, text, depth + 1);
  // A dereference or an index reads the object graph at the point of printing.
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*(?:\.|\?\.|\[)/u.test(trimmed))
    return { live: true, because: `read in place: ${trimmed}` };
  // A call prints its arguments: follow them, because the formatter is not the reading.
  const call = /^[A-Za-z_][A-Za-z0-9_.]*\s*\(/u.exec(trimmed);
  if (call !== null) {
    const open = call[0].length - 1;
    const close = matchingBracket(trimmed, open);
    if (close < 0) return { live: false, because: `${trimmed} has unbalanced parentheses` };
    const args = splitTopLevelArguments(trimmed.slice(open + 1, close));
    if (args.length === 0) return { live: false, because: `${trimmed} passes no value` };
    return resolveAfterReading(args[0], text, depth + 1);
  }
  const root = /^([A-Za-z_][A-Za-z0-9_]*)$/u.exec(trimmed)?.[1] ?? null;
  if (root === null) return { live: false, because: `${trimmed} names no value the handler produced` };
  if (/before/iu.test(root)) return { live: false, because: `${root} is the before reading` };
  // `TryReadWearableBodySlot(player, slot, out Item? occupantAfter)` writes its result INTO the local: the engine's
  // slot was read again after the call, and the out argument is where that value landed.
  const outParameter = new RegExp(`\\bout\\s+[A-Za-z_][\\w?<>.,\\[\\]]*\\s+${root}\\b`, "u").exec(text);
  if (outParameter !== null) return { live: true, because: `${root} is filled by ${outParameter[0]}` };
  const assigned = new RegExp(`(?:^|[;{}\\s])${root}\\s*=[^=]([^;]*);`, "u").exec(text);
  if (assigned === null) return { live: false, because: `${root} is never assigned in the handler` };
  const right = assigned[1].trim();
  if (/[A-Za-z_][A-Za-z0-9_]*\s*(?:\.|\?\.|\[|\()/u.test(right)) return { live: true, because: `${root} = ${right}` };
  return { live: false, because: `${root} is assigned from ${right}, which reads no member` };
}

function stripOuterParens(value) {
  let trimmed = value;
  while (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    let depth = 0;
    let closesAtEnd = true;
    for (const [index, character] of [...trimmed].entries()) {
      if (character === "(") depth += 1;
      else if (character === ")") {
        depth -= 1;
        if (depth === 0 && index < trimmed.length - 1) {
          closesAtEnd = false;
          break;
        }
      }
    }
    if (!closesAtEnd) return trimmed;
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/** The branch of a top-level ternary (`cond ? a : b`), or null when there is none. */
function ternaryBranch(value) {
  let depth = 0;
  let question = -1;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) depth -= 1;
    else if (depth === 0 && character === "?" && value[index + 1] === "?") {
      index += 1;
    } else if (depth === 0 && character === "?") question = index;
    else if (depth === 0 && character === ":" && question >= 0) return value.slice(question + 1, index).trim();
  }
  return null;
}

/** The top-level comma-separated arguments of a call's argument list. */
function splitTopLevelArguments(value) {
  const args = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) depth -= 1;
    else if (depth === 0 && character === ",") {
      args.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  const last = value.slice(start).trim();
  if (last.length > 0) args.push(last);
  return args;
}

/** The value side of a top-level `??` / ternary, or null when the expression carries no guard. */
function splitTopLevelGuard(value) {
  let depth = 0;
  for (let index = 0; index < value.length - 1; index += 1) {
    const character = value[index];
    if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) depth -= 1;
    else if (depth === 0 && character === "?" && value[index + 1] === "?") return value.slice(0, index).trim();
    else if (depth === 0 && character === "?" && value[index + 1] !== ".") return value.slice(0, index).trim();
  }
  return null;
}

/**
 * Every `KEY={expr}` slot a body prints, with whether ANY printing of that key is a live reading.
 *
 * The answer is "any" and not "every" because one action's terminals are printed on several paths: the gift's accepted
 * settlement reads `recipient_player_id` off the authority's own record, while its `gift_item_not_held` refusal echoes the
 * request argument. A key printed ONLY as a constant or an echo is not a reading anywhere, and that is the case the
 * settlement rule refuses.
 */
export function printedSlots(text) {
  const slots = new Map();
  for (const match of text.matchAll(/([A-Za-z_][A-Za-z0-9_]*)=\{([^{}]*)\}/gu)) {
    const key = match[1];
    if (slots.get(key)?.live === true) continue;
    const expression = match[2].trim();
    slots.set(key, { key, expression, ...resolveAfterReading(expression, text) });
  }
  return slots;
}

/**
 * The settlement reading of a postcondition that measures no member twice: the Host's completion contract declares the
 * receipt schema, and the Mod's settlement prints EVERY key of it as a live reading.
 *
 * Null when the contract declares no key set (there is nothing to anchor on, so the action stays `absent`), when the
 * settlement prints only part of the set, or when a member of it is printed as a constant. The rule therefore cannot be
 * satisfied by printing many keys, because the keys are the contract's and not the receipt's.
 */
export function settlementReading({ contract, printed }) {
  const keys = Array.isArray(contract?.keys) ? contract.keys : [];
  if (keys.length === 0) return null;
  const readings = [];
  for (const key of keys) {
    const slot = printed.get(key);
    if (slot === undefined || slot.live !== true) return null;
    readings.push({ key, expression: slot.expression, because: slot.because });
  }
  return { keys: [...keys], readings };
}

// ---------------------------------------------------------------------------
// The Host side: the completion-evidence contract, which is the receipt schema for its actions
// ---------------------------------------------------------------------------

/**
 * Every row of the Host's declarative completion table that gates completion on evidence KEYS, with the keys it requires.
 *
 * The population is the table's own rows (`  <actionId>: (claim) => {` inside `STARDEW_COMPLETION_CONTRACTS`), so it is
 * read from the same declaration the adapter folds over rather than from a list kept here. The keys are the quoted
 * lowercase words inside the row's array literals, whether the row spells them inline, names them in a predicate's
 * `expectedKeys`, or passes them to `exactEvidence`. One reading, because a second parser for the same contract is the
 * drift this repository keeps paying for.
 *
 * This parser used to read `case "<actionId>":` arms of a `switch`, and the table is that switch converted: the row IS
 * the arm, so the block a row owns ends where the next row begins.
 *
 * Comments are stripped first, and that is not cosmetic: `shop_purchase`'s evidence literal is described in a comment
 * ABOVE its check, and a gate that counted prose would score that action green off a sentence nobody wrote code for.
 */
export function readHostCompletionContracts(text) {
  const code = stripLineComments(text);
  const contracts = new Map();
  const findings = [];
  const tableStart = code.indexOf(COMPLETION_TABLE_OPEN);
  const tableEnd = tableStart < 0 ? -1 : code.indexOf(COMPLETION_TABLE_CLOSE, tableStart);
  if (tableStart < 0 || tableEnd < 0) {
    findings.push("postcondition_delta_host_table_not_located");
    return { contracts, findings };
  }
  const table = code.slice(tableStart, tableEnd);
  const rows = [...table.matchAll(/^ {2}([a-z0-9_]+): \(claim\) =>/gmu)];
  if (rows.length === 0) {
    findings.push("postcondition_delta_host_table_empty");
    return { contracts, findings };
  }
  for (const [index, match] of rows.entries()) {
    const actionId = match[1];
    const block = table.slice(match.index, index + 1 < rows.length ? rows[index + 1].index : table.length);
    if (!/CompletionEvidence|exactEvidence/u.test(block)) continue;
    const keys = new Set();
    const collect = (source) => {
      for (const array of source.matchAll(/\[([^[\]]*)\]/gu))
        for (const value of array[1].matchAll(/"([a-z][a-z0-9_]*)"/gu)) keys.add(value[1]);
      // A LIST HANDED OVER AS A SPREAD IS STILL A LIST. Where several rows publish one producer helper's fields, the
      // declaration is `...STARDEW_PLACED_PIECE_IDENTITY_FIELDS` in each row and the fields live in one module constant
      // - so reading the row alone would drop exactly the key the shared declaration exists for, and the schema this
      // gate builds for that action would silently narrow.
      for (const spread of source.matchAll(/\.\.\.([A-Z][A-Z0-9_]+)/gu)) {
        const body = constantArrayBody(code, spread[1]);
        if (body !== null) collect(body);
      }
    };
    collect(block);
    // A row that hands the shared reader a module constant (`declaredCompletionEvidence(detail, USE_BOMB_EVIDENCE_KEYS, ...)`)
    // names no array inline; resolve the constant from the same file so the row still carries its own key list.
    for (const reference of block.matchAll(/\b([A-Z][A-Z0-9_]+)\b/gu)) {
      const keys = constantArrayBody(code, reference[1]);
      if (keys !== null) collect(keys);
    }
    const named = /has([A-Za-z]+)CompletionEvidence/u.exec(block);
    let predicate = null;
    if (named !== null) {
      predicate = `has${named[1]}CompletionEvidence`;
      const body = functionBody(code, predicate);
      if (body === null) findings.push(`postcondition_delta_host_predicate_not_located:${actionId}:${predicate}`);
      else {
        collect(body);
        // A predicate that hands its key list to the shared reader as a MODULE CONSTANT
        // (`declaredCompletionEvidence(detail, SWEEP_SCYTHE_EVIDENCE_KEYS, ...)`) names no array inline, so following
        // the function alone read ZERO keys and reported a fully specified contract as `postcondition_delta_absent`.
        // The constant is resolved from the same file, so the keys are still read out of source, one indirection
        // further - exactly as the predicate itself is followed. A name with no such declaration contributes nothing
        // and the action keeps its `absent` finding.
        for (const reference of body.matchAll(/\b([A-Z][A-Z0-9_]+)\b/gu)) {
          const keys = constantArrayBody(code, reference[1]);
          if (keys !== null) collect(keys);
        }
      }
    }
    contracts.set(actionId, { actionId, predicate, keys: [...keys].sort() });
  }
  // A completion contract nothing calls is a contract no execution path enforces: `hasCookRecipeCompletionEvidence`
  // was declared and reachable from no `case`, so `cook_recipe` was exempted from the Host's receipt check by
  // accident. The dispatcher itself is named rather than counted, because it is the switch's own entry point.
  for (const declaration of code.matchAll(/function (has[A-Za-z]+CompletionEvidence)\s*\(/gu)) {
    const name = declaration[1];
    if (HOST_CONTRACT_ENTRY_POINTS.has(name)) continue;
    const callers = [...code.matchAll(new RegExp("\\b" + name + "\\s*\\(", "gu"))].length;
    if (callers > 1) continue;
    findings.push(`postcondition_delta_host_predicate_unwired:${name}`);
  }
  return { contracts, findings };
}

/** The dispatcher itself, which is the fold over the table rather than one of its rows. */
const HOST_CONTRACT_ENTRY_POINTS = new Set(["hasStardewCompletionEvidence"]);

/** The completion table's own delimiters, so the row population is read from the declaration, not from a list here. */
const COMPLETION_TABLE_OPEN = "export const STARDEW_COMPLETION_CONTRACTS = Object.freeze({";
const COMPLETION_TABLE_CLOSE = "\n} satisfies Record<";

/** The body of a module-level `const NAME = Object.freeze([...])` key list, or null. */
function constantArrayBody(text, name) {
  // The declaration may carry a type annotation between its name and the initialiser
  // (`export const FIELDS: readonly string[] = Object.freeze([...])`), and a reader that only matched the bare form
  // found no such constant at all - reporting a fully specified contract's key list as empty.
  const at = new RegExp(`const ${name}(?:\\s*:[^=;]*)?\\s*=\\s*Object\\.freeze\\(\\[`, "u").exec(text);
  if (at === null) return null;
  // The opening bracket of the ARRAY, which a declared type (`readonly string[]`) puts a `[` before.
  const open = text.indexOf("[", at.index + at[0].length - 1);
  const end = matchingBracket(text, open);
  return end < 0 ? null : text.slice(open, end + 1);
}

/** Line-leading `//` comments and `/* ... *\/` blocks removed; a key named only in prose is not a key. */
function stripLineComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
}

/** The body of `function <name>(...)` in `text`, by brace balance, or null. TypeScript may put a return type
 * between the parameter list and the body, so a `;` or `=>` there means this was a declaration of something else. */
function functionBody(text, name) {
  const at = text.indexOf(`function ${name}(`);
  if (at < 0) return null;
  const close = matchingBracket(text, text.indexOf("(", at));
  if (close < 0) return null;
  const open = text.indexOf("{", close);
  if (open < 0) return null;
  const between = text.slice(close + 1, open);
  if (between.includes(";") || between.includes("=>")) return null;
  const end = matchingBracket(text, open);
  return end < 0 ? null : text.slice(open, end + 1);
}

/**
 * The physical readings a Host contract names: complete `<member>_before`/`<member>_after` pairs, `expected`+`actual`
 * assertions, and the halves (a `_before` the contract demands and never checks the other side of).
 */
export function hostContractReadings(contract) {
  const keys = new Set(contract.keys);
  const pairs = contract.keys.filter(
    (key) => key.endsWith("_before") && keys.has(`${key.slice(0, -"_before".length)}_after`),
  );
  const halves = contract.keys.filter(
    (key) => key.endsWith("_before") && !keys.has(`${key.slice(0, -"_before".length)}_after`),
  );
  const assertions = keys.has("expected") && keys.has("actual") ? ["expected/actual"] : [];
  return {
    pairs: pairs.map((key) => key.slice(0, -"_before".length)),
    halves: halves.map((key) => key.slice(0, -"_before".length)),
    assertions,
  };
}

// ---------------------------------------------------------------------------
// The join
// ---------------------------------------------------------------------------

const WORD_SPLIT = /[^a-z0-9]+/u;

function words(value) {
  return String(value)
    .toLowerCase()
    .split(WORD_SPLIT)
    .filter((word) => word.length > 1);
}

function sharesAWord(left, right) {
  const rightWords = words(right);
  for (const word of words(left))
    for (const candidate of rightWords) {
      const shorter = word.length <= candidate.length ? word : candidate;
      const longer = shorter === word ? candidate : word;
      if (shorter.length >= SHORTEST_FACT_WORD && longer.includes(shorter)) return true;
      let shared = 0;
      while (shared < word.length && shared < candidate.length && word[shared] === candidate[shared]) shared += 1;
      if (shared >= Math.min(SHARED_WORD_PREFIX, word.length, candidate.length)) return true;
    }
  return false;
}

/** The recorded debt, read the way the promotion gate reads its own: an unreadable record is a PROBLEM, never empty. */
export function readPostconditionDeltaBaseline(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { entries: [], reason: null, problem: "postcondition_delta_baseline_malformed" };
  }
  if (parsed?.schema !== POSTCONDITION_DELTA.baselineSchema)
    return { entries: [], reason: null, problem: "postcondition_delta_baseline_schema_mismatch" };
  const listed = Array.isArray(parsed.entries) ? parsed.entries.filter((entry) => typeof entry === "string") : null;
  if (listed === null) return { entries: [], reason: null, problem: "postcondition_delta_baseline_malformed" };
  const entries = [...new Set(listed)];
  if (entries.length !== listed.length)
    return { entries, reason: null, problem: "postcondition_delta_baseline_duplicates" };
  const reason = typeof parsed.reason === "string" ? parsed.reason : "";
  if (reason.trim().length < 40) return { entries, reason, problem: "postcondition_delta_baseline_unreasoned" };
  return { entries, reason };
}

function emptyResult(findings) {
  return {
    findings,
    checked: 0,
    totalWrite: 0,
    declaredCount: 0,
    undeclared: 0,
    withDelta: [],
    settled: [],
    unavailable: [],
    absent: [],
    debt: [],
    contextHalves: [],
    undeclaredMember: [],
  };
}

/**
 * The check, pure over `surface`, `handlers`, `contracts` and `baseline`, so the falsifier suite injects a deleted
 * evidence key or a relocated read instead of editing the Mod or the Host.
 *
 * `handlers` maps actionId -> `{ request, bodies }` with each body `{ name, path, text }`; `contracts` is the
 * `Map<actionId, contract>` from `readHostCompletionContracts`.
 */
export function findPostconditionDeltas({ surface, handlers, contracts, baseline = { entries: [] } }) {
  const findings = [];
  const actions = Array.isArray(surface?.actions) ? surface.actions : null;
  if (actions === null) return emptyResult(["action_surface_unreadable"]);
  if (baseline?.problem !== undefined) findings.push(baseline.problem);
  const declared = actions.filter(
    (action) =>
      action?.effect === "write" &&
      typeof action.actionId === "string" &&
      typeof action.postcondition?.name === "string" &&
      action.postcondition.name.length > 0 &&
      action.postcondition.name !== POSTCONDITION_DELTA.genericName,
  );
  const totalWrite = actions.filter((action) => action?.effect === "write").length;
  const recorded = new Set(baseline?.entries ?? []);
  const withDelta = [];
  const settled = [];
  const unavailable = [];
  const undeclaredMember = [];
  const contextHalves = [];
  const absent = [];
  const debt = [];
  const debtByAction = new Map();
  let checked = 0;
  for (const action of declared) {
    checked += 1;
    const declaredName = action.postcondition.name;
    const entry = handlers?.get?.(action.actionId) ?? null;
    const contract = contracts?.get?.(action.actionId) ?? null;
    const text = entry === null ? "" : entry.bodies.map((body) => body.text).join("\n");
    const where =
      entry === null
        ? contract === null
          ? null
          : `${POSTCONDITION_DELTA.hostContract}:${action.actionId}`
        : entry.bodies.map((body) => `${body.path}:${body.name}`).join(",");
    if (where === null) {
      findings.push(`postcondition_delta_unbacked:${action.actionId}:declared=${declaredName}`);
      continue;
    }
    // A recorded action's findings are DEBT: printed with the same words, counted separately, never a failure. The
    // entry expires the moment the action carries a reading (`stale_postcondition_delta_debt`), so it can only shrink.
    const raise = (finding) => {
      if (!recorded.has(action.actionId)) {
        findings.push(finding);
        return;
      }
      debt.push(finding);
      debtByAction.set(action.actionId, (debtByAction.get(action.actionId) ?? 0) + 1);
    };
    const slots = evidenceDeltaSlots(text);
    const reasons = [...text.matchAll(/postcondition_delta_unavailable:([^;{}"\\]*)/gu)]
      .map((match) => match[1].trim())
      .filter((value) => value.length > 0);
    const modReadings = [
      ...slots.pairs.map((key) => ({
        source: "mod",
        key,
        display: `${key}_before/${key}_after`,
        words: key,
        after: slots.slots.get(key).after,
        ...resolveAfterReading(slots.slots.get(key).after, text),
      })),
      ...[...slots.assertions.entries()]
        .filter(([, slot]) => slot.expected !== null && slot.actual !== null)
        .map(([prefix, slot]) => ({
          source: "mod",
          key: prefix === "" ? assertionMember(slot.actual) : prefix,
          display: `${prefix === "" ? "" : `${prefix}_`}expected/actual`,
          words: `${prefix} ${slot.actual}`,
          after: slot.actual,
          ...resolveAfterReading(slot.actual, text),
        })),
    ].sort((left, right) => left.key.localeCompare(right.key));
    const hostReadings = contractReadingsOf(contract);
    const live = modReadings.filter((reading) => reading.live);
    const dead = modReadings.filter((reading) => !reading.live);
    const carriedDelta = live.length > 0 || hostReadings.pairs.length > 0 || hostReadings.assertions.length > 0;
    // WHERE NO MEMBER IS MEASURED TWICE the postcondition is an EVENT, and the schema it has to be settled by is the
    // Host's own key set. Credited only in that case, so an action carrying a real delta never leans on its key list.
    const settlement = carriedDelta ? null : settlementReading({ contract, printed: printedSlots(text) });
    const disjoint = live.filter((reading) => !sharesAWord(reading.words, declaredName));
    if (live.length > 0 && disjoint.length === live.length)
      undeclaredMember.push(
        `${action.actionId}:declared=${declaredName}:carries=${live.map((reading) => reading.display).join("+")}`,
      );
    // The halves, from both layers: a `_before` with nothing on the other side is a reading of the world that the
    // action never claims to have changed. Reported when the member touches the DECLARED postcondition
    // (`chest_capacity` for `building_chest_loaded`); a context reading such as `money_before` on `bus_arrived` is a
    // cost, not a delta, and is listed without failing so the difference stays visible.
    const halves = [];
    const seenHalves = new Set();
    for (const [half, at] of [
      ...slots.halves.map((half) => [half, where]),
      ...hostReadings.halves.map((half) => [
        half,
        `${POSTCONDITION_DELTA.hostContract}:${contract.predicate ?? action.actionId}`,
      ]),
    ]) {
      if (seenHalves.has(half)) continue;
      seenHalves.add(half);
      halves.push({ half, at });
    }
    for (const { half, at } of halves) {
      const finding = `postcondition_delta_half:${action.actionId}:${half}_before has no ${half}_after:${at}`;
      if (sharesAWord(half, declaredName)) raise(finding);
      else contextHalves.push(finding);
    }
    if (carriedDelta) {
      withDelta.push({
        actionId: action.actionId,
        postcondition: declaredName,
        pairs: [
          ...live.map((reading) => reading.display),
          ...hostReadings.pairs.map((key) => `${key}_before/${key}_after@host`),
          ...hostReadings.assertions.map((display) => `${display}@host`),
        ],
        evidence: live.map((reading) => ({ key: reading.key, after: reading.after, because: reading.because })),
        where,
      });
    } else if (settlement !== null) {
      // The reading is the settlement NAMING what happened - identity and answer - not a before/after pair, so it is
      // reported as its own kind and kept out of the member-vs-declaration drift count, where it would read disjoint
      // from a postcondition that has no member to be disjoint from.
      settled.push({
        actionId: action.actionId,
        postcondition: declaredName,
        keys: settlement.keys,
        evidence: settlement.readings,
        where,
      });
    }
    // A slot that CLAIMS to be the after reading and is not one is named whatever the rest of the receipt does: the
    // defect is the claim, not the absence of other readings.
    for (const reading of dead)
      raise(
        `postcondition_delta_not_measured:${action.actionId}:${reading.display}=${reading.after}:` +
          `${reading.because}:${where}`,
      );
    if (carriedDelta || settlement !== null) continue;
    if (dead.length > 0) continue;
    if (reasons.length > 0) {
      unavailable.push({ actionId: action.actionId, postcondition: declaredName, reasons, where });
      continue;
    }
    absent.push({ actionId: action.actionId, postcondition: declaredName, where });
    raise(`postcondition_delta_absent:${action.actionId}:declared=${declaredName}:handler=${where}`);
  }
  const declaredIds = new Set(declared.map((action) => action.actionId));
  // An entry expires when the action is out of debt in BOTH directions: it must still declare a postcondition, and it
  // must have no finding left of the shape this gate names. An action that gained one delta while another of its
  // members is still a half keeps its entry, and its remaining findings stay visible as debt.
  for (const actionId of recorded) {
    if (!declaredIds.has(actionId)) findings.push(`postcondition_delta_debt_unknown_declaration:${actionId}`);
    else if ((debtByAction.get(actionId) ?? 0) === 0) findings.push(`stale_postcondition_delta_debt:${actionId}`);
  }
  if (totalWrite === 0) findings.push("postcondition_delta_population_empty");
  else if (checked !== declared.length)
    findings.push(`postcondition_delta_population_incomplete:${checked}/${declared.length}`);
  return {
    findings,
    checked,
    totalWrite,
    declaredCount: declared.length,
    undeclared: totalWrite - declared.length,
    withDelta,
    settled,
    unavailable,
    absent,
    debt,
    contextHalves,
    undeclaredMember,
  };
}

function contractReadingsOf(contract) {
  if (contract === null) return { pairs: [], halves: [], assertions: [] };
  return hostContractReadings(contract);
}

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

/** The Mod's C# sources with comments removed and string literals kept, which is what an evidence key lives in. */
export function readModFiles({ root = ROOT } = {}) {
  return readModSources({ root, modRoot: "integrations/stardew" }).map(({ path, source }) => ({
    path,
    text: withoutComments(source),
  }));
}

/** The handler bodies behind every action, from one pass over the Mod source. */
export function readActionHandlers({ files, entries }) {
  const handlers = new Map();
  for (const [actionId, request] of entries) {
    const bodies = handlerBodies({ files, request });
    if (bodies === null) continue;
    handlers.set(actionId, { request, bodies });
  }
  return handlers;
}

/** The real tree, read once, so the CLI and the suite cannot read it two different ways. */
export function auditPostconditionDeltas({ root = ROOT } = {}) {
  const raw = readModSources({ root, modRoot: "integrations/stardew" });
  const entries = actionEntryPoints(raw);
  const hosts = readHostCompletionContracts(readFileSync(resolve(root, POSTCONDITION_DELTA.hostContract), "utf8"));
  const surface = JSON.parse(readFileSync(resolve(root, POSTCONDITION_DELTA.surface), "utf8"));
  const baseline = readPostconditionDeltaBaseline(readFileSync(resolve(root, POSTCONDITION_DELTA.baseline), "utf8"));
  const result = findPostconditionDeltas({
    surface,
    handlers: readActionHandlers({ files: readModFiles({ root }), entries }),
    contracts: hosts.contracts,
    baseline,
  });
  return { ...result, findings: [...hosts.findings, ...result.findings], baselineReason: baseline.reason };
}

export function formatCounts(result) {
  return (
    `checked ${result.checked} of ${result.totalWrite} write actions` +
    ` (${result.declaredCount} declare a postcondition, ${result.undeclared} carry the generic name),` +
    ` with delta ${result.withDelta.length}, declared-but-unavailable ${result.unavailable.length},` +
    ` absent ${result.absent.length} (${result.debt.length} recorded as debt),` +
    ` member-disjoint ${result.undeclaredMember.length}, settlement-witnessed ${result.settled.length}`
  );
}

/**
 * The gate's own falsifiers, run on every invocation.
 *
 * A gate whose red case nobody re-checks drifts into a gate that passes because its subject moved out of the way. Each
 * check below plants one defect in the REAL recolour handler (`ship` returns the Mod sources with one edit) and
 * demands the finding that names it, or in a synthetic case for the shapes the real tree has no live example of.
 */
export function selfVerification({ files = readModFiles() } = {}) {
  const checks = [];
  const record = (id, ok, detail) => checks.push({ id, status: ok ? "passed" : "failed", detail });
  const request = "RequestLocalColorPlacedObject";
  const mutant = (replace) => {
    const patched = files.map((file) => ({ path: file.path, text: replace(file.text) }));
    return handlerBodies({ files: patched, request });
  };
  const surface = {
    actions: [{ actionId: "color_placed_object", effect: "write", postcondition: { name: "placed_object_recolored" } }],
  };
  const run = (bodies) =>
    findPostconditionDeltas({
      surface,
      handlers: new Map([["color_placed_object", { request, bodies }]]),
      contracts: new Map(),
    });

  const intact = handlerBodies({ files, request });
  record(
    "the real recolour handler carries its delta",
    intact !== null && run(intact).findings.length === 0,
    intact === null ? "the handler is not locatable" : "color_before/color_after read off chest.playerChoiceColor",
  );

  const withoutAfter = mutant((text) => text.replace("color_after={FormatColor(after)}", ""));
  record(
    "deleting the after slot names the half",
    run(withoutAfter).findings.some((finding) =>
      finding.startsWith("postcondition_delta_half:color_placed_object:color_before has no color_after"),
    ),
    "postcondition_delta_half:color_placed_object:color_before has no color_after",
  );

  const beforeRooted = mutant((text) =>
    text
      .replace("Color after = chest.playerChoiceColor.Value;", "Color after = before;")
      .replace("color_after={FormatColor(after)}", "color_after={FormatColor(before)}"),
  );
  record(
    "a before-rooted after slot is not a measurement",
    run(beforeRooted).findings.some((finding) => finding.includes("is the before reading")),
    "postcondition_delta_not_measured:color_placed_object:color_before/color_after=FormatColor(before)",
  );

  const bare = findPostconditionDeltas({
    surface,
    handlers: new Map([
      [
        "color_placed_object",
        {
          request,
          bodies: [{ name: request, path: "x", text: 'string evidence = $"target={targetId}";' }],
        },
      ],
    ]),
    contracts: new Map(),
  });
  record(
    "an action whose receipt names no reading is refused by name",
    bare.findings.some((finding) => finding.startsWith("postcondition_delta_absent:color_placed_object")),
    "postcondition_delta_absent:color_placed_object",
  );

  const host = readHostCompletionContracts(
    [
      "export const STARDEW_COMPLETION_CONTRACTS = Object.freeze({",
      '  recolor: (claim) => claim.reasonCode === "recolored" && exactEvidence(claim.detail, ["color_before", "color_after"]),',
      '} satisfies Record<ExecutionRequest["action"], CompletionContract>);',
    ].join("\n"),
  );
  record(
    "the Host contract's key list is read as a receipt schema",
    host.contracts.get("recolor")?.keys.includes("color_after") === true,
    "exactEvidence(detail, [color_before, color_after])",
  );

  // THE SECOND WIRING SHAPE, on the real tree: an arm that reaches an owned authority through a controller field. Its
  // settlement is the method the Mod itself calls on that field from the frame loop, so the receipt that prints
  // `answered_at` and `result` is reached without this gate naming an action, a field or a method.
  const entries = actionEntryPoints(files.map((file) => ({ path: file.path, source: file.text })));
  const giftEntry = entries.get("offer_gift_to_player") ?? null;
  const giftBodies = giftEntry === null ? null : handlerBodies({ files, request: giftEntry });
  const giftText = giftBodies === null ? "" : giftBodies.map((body) => body.text).join("\n");
  record(
    "an arm that reaches an owned authority resolves the settlement, not only the entry",
    giftBodies !== null &&
      giftBodies.length > 1 &&
      /\banswered_at=\{[^}]*\}/u.test(giftText) &&
      /\bresult=\{[^}]*\}/u.test(giftText),
    giftEntry === null
      ? "the gift's arm is not locatable"
      : `${giftEntry} -> ${giftBodies.map((body) => body.name).join(",")}`,
  );
  const withoutDeclaration = files.map((file) => ({
    path: file.path,
    text: file.text.replace(/\b[A-Z]\w*\s+GiftProposals\s*=\s*new\b/u, "int GiftProposals = 0"),
  }));
  record(
    "the authority is resolved from the field's declared type, not from a name in this gate",
    giftEntry !== null && handlerBodies({ files: withoutDeclaration, request: giftEntry }) === null,
    "removing the field declaration leaves the arm unresolvable instead of resolved by a guess",
  );
  return checks;
}

function report(result, checks) {
  process.stdout.write(`postcondition delta: ${formatCounts(result)}\n`);
  for (const entry of result.withDelta)
    process.stdout.write(
      `postcondition delta: ${entry.actionId} ${entry.postcondition} <- ${entry.pairs.join("+")} (${entry.where})\n`,
    );
  for (const line of result.undeclaredMember) process.stdout.write(`postcondition delta member disjoint: ${line}\n`);
  for (const entry of result.settled)
    process.stdout.write(
      `postcondition delta settlement-witnessed: ${entry.actionId} ${entry.postcondition} <- ` +
        `${entry.keys.join("+")}@host-schema (${entry.where})\n`,
    );
  for (const entry of result.unavailable)
    process.stdout.write(`postcondition delta unavailable: ${entry.actionId} ${entry.reasons.join("+")}\n`);
  for (const line of result.contextHalves) process.stdout.write(`postcondition delta context half: ${line}\n`);
  for (const line of result.debt) process.stdout.write(`postcondition delta recorded debt: ${line}\n`);
  for (const finding of result.findings) process.stdout.write(`postcondition delta finding: ${finding}\n`);
  for (const check of checks.filter((entry) => entry.status === "failed"))
    process.stdout.write(`postcondition delta self check failed: ${check.id} (${check.detail})\n`);
  const status =
    result.findings.length === 0 && checks.every((entry) => entry.status === "passed") ? "passed" : "failed";
  process.stdout.write(
    `${JSON.stringify({ gate: SELF_VERIFICATION_SCHEMA, mode: "self_verification", status, examined: result.checked, checks })}\n`,
  );
  if (status === "passed") return 0;
  return result.totalWrite === 0 ? 2 : 1;
}

const SELF_VERIFICATION_SCHEMA = "stardew_postcondition_delta/v1";

function main() {
  const result = auditPostconditionDeltas();
  const checks = selfVerification();
  const status = report(result, checks);
  if (result.totalWrite === 0)
    process.stdout.write("postcondition delta: not_measured (the write surface declares no postcondition)\n");
  process.exitCode = status;
}

if (import.meta.main) main();
