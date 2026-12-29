import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { STARDEW_COMPLETION_CONTRACTS } from "./extensions/stardew/stardew-completion-contracts.js";

// source-invariant: the Host's declared evidence keys are the key arrays and membership checks in the completion-contract
// TypeScript declarations, and the Mod's emitted keys are the C# evidence literals bound to each success reason code;
// neither side publishes a runtime key inventory, so this gate parses those declarations.
// source-expiry: delete this file when a generated cross-language manifest publishes each action/terminal's evidence keys
// to both consumers.

/**
 * `a_success_evidence_field_carries_a_value_the_contract_can_read:<action>.<field>` - the value the Mod PRINTS for a
 * declared evidence field is a value the Host's reader for that field can read, and EVERY success evidence field the
 * Mod prints for an action/terminal is declared by that row's contract.
 *
 * WHY. A receipt is read by two programs written in two languages, and the only thing joining them was the field NAME.
 * The value's spelling was nobody's job: `fish_here` printed `bite_observed=isNibbling` - a C# expression's own source
 * text, where a value belongs - and the Host's boolean reader accepts only `true`/`false`, so EVERY real catch in
 * `round80` was a `fish_caught` receipt that proved nothing (`succeeded_receipt_without_its_own_postcondition`), and the
 * day's `a_fish_from_the_water` was ruled `task_purpose_evidence_without_postcondition`. The same split hid
 * `named_slot` omissions on `bait_crab_pot` / `open_geode` / `place_item_on_pedestal` until live runs refused their
 * receipts: a field no declaration knows refuses the whole receipt, see `an_undeclared_receipt_field_refuses_a_real_receipt`.
 *
 * POPULATION, FROM THE DECLARATIONS AND NEVER FROM A LIST. Both halves are read out of the authorities:
 *   - the FIELDS and the READER THE CONTRACT USES FOR EACH are parsed from the completion contract declarations:
 *     every row's `claim.reasonCode === "<code>"` branches, the `declaredCompletionEvidence(...)` call beside them,
 *     its key list, and the helper predicates the row delegates to (`hasBaitCrabPotCompletionEvidence`,
 *     `hasWateringToolCompletionEvidence`, the tree/sleep contracts, ...) including their key arrays, `declaresEvidenceKeys`
 *     / `hasOnlyDeclaredEvidenceFields` checks and `"key" in evidence` membership checks. A row added tomorrow is
 *     examined without touching this file, and a row that hands its evidence to a named predicate is judged for its
 *     full declared key set instead of being skipped.
 *   - the VALUES and KEYS are the Mod's own evidence literals, bound to an arm by the CALL that mints that reason code -
 *     the code literal has to be in the call, and the evidence is either inline in it or the local the call passes (which
 *     is resolved to its `string x = ...` initializer, including a cross-member evidence prefix passed as a parameter).
 *     That binding is what keeps one member's refusal shape from being judged against another terminal's success
 *     contract in the same member.
 *
 * PROPERTY, in four clauses. Every (arm, field) the Mod prints is classified:
 *   - `literals`   the producer printed a value, and the reader accepts it (`true`, `-1`, `none`, `{hole}`, ...);
 *   - `expressions` the producer printed the SOURCE TEXT OF AN EXPRESSION where a value belongs (`isNibbling`);
 *   - `unreadable`  the producer printed a value the reader refuses (`True` where `true` is read, `every_slot_...` where
 *                   an integer is read, a value carrying the `;` field separator, ...);
 *   - `undeclared`  the producer printed a success evidence key for an action/terminal that its row does not declare
 *                   anywhere, so the whole receipt would be refused.
 * `E > 0`, `U > 0` (except named debt) and `undeclared > 0` fail, naming the action, the terminal, the field and the
 * producer site. `undeclared` is never exemptible - it is the defect named_slot drifted into.
 *
 * PRINT. `fields examined F · literals L · expressions E · unreadable U`, then `rows R · arms A · witnesses W`,
 * then uncovered/delegated rows, then one line per finding. An empty population is BLOCKED, never green: a fold over
 * no fields agrees with itself.
 *
 * WHAT IT CANNOT SEE, stated rather than implied. A field whose value is assembled from a vocabulary constant
 * (`$"{TileTargetSettledBy.EvidenceField}{settledBy}"`, `dismiss_modal`'s warrant) is a value the producer COMPUTES, so it
 * reads as a hole here; that spelling is held by the producer's own test (`ModalDismissActionTests`,
 * `Dismiss_WithoutAModal_IsTheNoOp_TheInsertedNodeNeeds`) and by the row that requires it
 * (`stardew-completion-contract-mintability.test.ts`).
 *
 * red-proof: history  the tree before this unit, read by this file: `expressions 1 · unreadable 1`, naming
 *                    `fish_here.fish_caught.bite_observed = "isNibbling"` in
 *                    `farmhandexecutioncontroller.fishingactions.cs:UpdateFishingCast`. The `armed=` half of the same
 *                    run is measured by `stardew-live-receipt-parity.test.ts`, whose population is undeclared producer
 *                    fields (host/src/stardew-completion-evidence-values.test.ts).
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONTRACT_SOURCES = Object.freeze([
  "stardew-completion-contracts.ts",
  "stardew-completion-tree-contracts.ts",
  "stardew-completion-sleep-contract.ts",
  "stardew-completion-evidence-primitives.ts",
  "stardew-beside-player-contracts.ts",
]);
const CONTRACTS_SOURCE = CONTRACT_SOURCES[0] as string;

/** One accepted terminal of one action, with the evidence contract its row or helper declares beside it. */
type Arm = Readonly<{
  actionId: string;
  reasonCode: string;
  keys: ReadonlySet<string>;
  readers: ReadonlyMap<string, ReadonlySet<string>>;
}>;

type FunctionDef = Readonly<{ name: string; params: readonly string[]; body: string }>;
type ConstantDef = Readonly<{ expr: string; module: ContractModule }>;
type ImportRef = Readonly<{ module: string; original: string }>;
type ContractModule = {
  readonly file: string;
  readonly name: string;
  readonly text: string;
  readonly functions: Map<string, FunctionDef>;
  readonly constants: Map<string, ConstantDef>;
  readonly imports: Map<string, ImportRef>;
};

/** Strip `//` and block comments outside string/template literals so commented-out shapes are prose, not declarations. */
function stripComments(source: string): string {
  let out = "";
  let index = 0;
  let state: "code" | "line" | "block" | '"' | "'" | "`" = "code";
  while (index < source.length) {
    const character = source[index];
    const next = source[index + 1];
    if (state === "code") {
      if (character === "/" && next === "/") {
        state = "line";
        index += 2;
        continue;
      }
      if (character === "/" && next === "*") {
        state = "block";
        index += 2;
        continue;
      }
      if (character === '"' || character === "'" || character === "`") {
        state = character;
        out += character;
        index += 1;
        continue;
      }
      out += character;
      index += 1;
    } else if (state === "line") {
      if (character === "\n") {
        state = "code";
        out += character;
      }
      index += 1;
    } else if (state === "block") {
      if (character === "*" && next === "/") {
        state = "code";
        index += 2;
      } else index += 1;
    } else {
      out += character;
      if (character === "\\") {
        const escaped = source[index + 1];
        if (escaped !== undefined) {
          out += escaped;
          index += 2;
          continue;
        }
      }
      if (character === state) state = "code";
      index += 1;
    }
  }
  return out;
}

/** The index of the bracket closing the opener at `openIndex`, or -1 when the text runs out. */
function scanBalanced(text: string, openIndex: number, openChar: string, closeChar: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = openIndex; index < text.length; index += 1) {
    const character = text[index];
    if (quote !== null) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === openChar) depth += 1;
    else if (character === closeChar) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** Split a comma/operator-separated expression at nesting depth zero. */
function splitTopLevel(text: string, separator: string, trackAngles = false): string[] {
  const parts: string[] = [];
  let start = 0;
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  let angles = 0;
  let quote: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quote !== null) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === "(") parens += 1;
    else if (character === ")") parens -= 1;
    else if (character === "[") brackets += 1;
    else if (character === "]") brackets -= 1;
    else if (character === "{") braces += 1;
    else if (character === "}") braces -= 1;
    else if (trackAngles && character === "<") angles += 1;
    else if (trackAngles && character === ">" && angles > 0) angles -= 1;
    if (character === separator && parens === 0 && brackets === 0 && braces === 0 && angles === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** Split a claim expression by its top-level `||` alternatives (the row's or helper's terminal branches). */
function splitTopLevelOr(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  let quote: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quote !== null) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === "(") parens += 1;
    else if (character === ")") parens -= 1;
    else if (character === "[") brackets += 1;
    else if (character === "]") brackets -= 1;
    else if (character === "{") braces += 1;
    else if (character === "}") braces -= 1;
    if (character === "|" && text[index + 1] === "|" && parens === 0 && brackets === 0 && braces === 0) {
      parts.push(text.slice(start, index));
      index += 1;
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** The first `{` after a signature that opens a function body, skipping object type literals in the return type. */
function findFunctionBodyBrace(text: string, from: number): number {
  let index = from;
  let angles = 0;
  while (index < text.length) {
    const character = text[index];
    if (character === '"' || character === "'" || character === "`") {
      const quote = character;
      index += 1;
      while (index < text.length) {
        if (text[index] === "\\") {
          index += 2;
          continue;
        }
        if (text[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    if (character === "<") angles += 1;
    else if (character === ">" && angles > 0) angles -= 1;
    else if (character === "{" && angles === 0) {
      const close = scanBalanced(text, index, "{", "}");
      if (close < 0) return -1;
      const after = text.slice(close + 1).trimStart();
      const typeOperator = ["|", "&", ">", "[", "?"].some((prefix) => after.startsWith(prefix));
      if (!typeOperator) return index;
    }
    index += 1;
  }
  return -1;
}

function parseContractSource(name: string, raw: string): ContractModule {
  const text = stripComments(raw.replace(/\r/gu, ""));
  const module: ContractModule = {
    file: name,
    name,
    text,
    functions: new Map(),
    constants: new Map(),
    imports: new Map(),
  };
  for (const match of text.matchAll(/^(?:export\s+)?function\s+(\w+)\s*\(/gmu)) {
    const openParen = match.index + match[0].length - 1;
    const closeParen = scanBalanced(text, openParen, "(", ")");
    if (closeParen < 0) continue;
    const params = splitTopLevel(text.slice(openParen + 1, closeParen), ",", true)
      .map((parameter) => parameter.trim().split(/[:\s=]/u)[0] ?? "")
      .filter((parameter) => parameter.length > 0);
    const brace = findFunctionBodyBrace(text, closeParen + 1);
    if (brace < 0) continue;
    const closeBrace = scanBalanced(text, brace, "{", "}");
    if (closeBrace < 0) continue;
    module.functions.set(match[1] as string, {
      name: match[1] as string,
      params,
      body: text.slice(brace + 1, closeBrace),
    });
  }
  for (const match of text.matchAll(/^(?:export\s+)?const\s+([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*\(/gmu)) {
    const openParen = match.index + match[0].length - 1;
    const closeParen = scanBalanced(text, openParen, "(", ")");
    if (closeParen < 0) continue;
    const brace = findFunctionBodyBrace(text, closeParen + 1);
    if (brace < 0) continue;
    if (!/^\s*(?::[^=]+)?=>\s*$/u.test(text.slice(closeParen + 1, brace))) continue;
    const closeBrace = scanBalanced(text, brace, "{", "}");
    if (closeBrace < 0) continue;
    const params = splitTopLevel(text.slice(openParen + 1, closeParen), ",", true)
      .map((parameter) => parameter.trim().split(/[:\s=]/u)[0] ?? "")
      .filter((parameter) => parameter.length > 0);
    if (!module.functions.has(match[1] as string)) {
      module.functions.set(match[1] as string, {
        name: match[1] as string,
        params,
        body: text.slice(brace + 1, closeBrace),
      });
    }
  }
  for (const match of text.matchAll(/^(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*(?::[^=\n]+)?=\s*/gmu)) {
    const start = match.index + match[0].length;
    let index = start;
    let depth = 0;
    let quote: string | null = null;
    for (; index < text.length; index += 1) {
      const character = text[index];
      if (quote !== null) {
        if (character === "\\") {
          index += 1;
          continue;
        }
        if (character === quote) quote = null;
        continue;
      }
      if (character === '"' || character === "'" || character === "`") {
        quote = character;
        continue;
      }
      if (character === "(" || character === "[" || character === "{") depth += 1;
      else if (character === ")" || character === "]" || character === "}") depth -= 1;
      else if (character === ";" && depth === 0) break;
    }
    module.constants.set(match[1] as string, { expr: text.slice(start, index).trim(), module });
  }
  return module;
}

function parseContractModules(sources: Readonly<Record<string, string>>): Map<string, ContractModule> {
  const modules = new Map<string, ContractModule>();
  for (const [name, raw] of Object.entries(sources)) modules.set(name, parseContractSource(name, raw));
  for (const module of modules.values()) {
    for (const match of module.text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"([^"]+)"/gu)) {
      const targetName = basename(match[2] as string).replace(/\.js$/u, ".ts");
      for (const rawEntry of (match[1] as string).split(",")) {
        const entry = rawEntry.trim();
        if (entry.length === 0 || entry.startsWith("type ")) continue;
        const parsed = /^(\w+)(?:\s+as\s+(\w+))?$/u.exec(entry);
        if (parsed === null) continue;
        module.imports.set(parsed[2] ?? (parsed[1] as string), {
          module: targetName,
          original: parsed[1] as string,
        });
      }
    }
  }
  return modules;
}

function resolveFunction(
  modules: ReadonlyMap<string, ContractModule>,
  module: ContractModule,
  name: string,
): Readonly<{ module: ContractModule; fn: FunctionDef }> | null {
  const local = module.functions.get(name);
  if (local !== undefined) return { module, fn: local };
  const imported = module.imports.get(name);
  if (imported === undefined) return null;
  const target = modules.get(imported.module);
  const fn = target?.functions.get(imported.original);
  return target !== undefined && fn !== undefined ? { module: target, fn } : null;
}

function resolveConstant(
  modules: ReadonlyMap<string, ContractModule>,
  module: ContractModule,
  name: string,
): Readonly<{ module: ContractModule; def: ConstantDef }> | null {
  const local = module.constants.get(name);
  if (local !== undefined) return { module, def: local };
  const imported = module.imports.get(name);
  if (imported === undefined) return null;
  const target = modules.get(imported.module);
  const def = target?.constants.get(imported.original);
  return target !== undefined && def !== undefined ? { module: target, def } : null;
}

function evalKeyArray(
  modules: ReadonlyMap<string, ContractModule>,
  expr: string,
  module: ContractModule,
  locals: ReadonlyMap<string, string> | undefined,
  unresolved: Set<string>,
  depth = 0,
): Set<string> {
  const keys = new Set<string>();
  if (depth > 20) return keys;
  const expression = expr
    .trim()
    .replace(/\s+as\s+const\s*$/u, "")
    .trim();
  if (expression.length === 0) return keys;
  if (expression.startsWith("Object.freeze(") && expression.endsWith(")")) {
    return evalKeyArray(modules, expression.slice("Object.freeze(".length, -1), module, locals, unresolved, depth + 1);
  }
  if (expression.startsWith("[") && scanBalanced(expression, 0, "[", "]") === expression.length - 1) {
    for (const rawElement of splitTopLevel(expression.slice(1, -1), ",", true)) {
      const element = rawElement.trim();
      if (element.length === 0) continue;
      if (element.startsWith("...")) {
        for (const key of evalKeyArray(modules, element.slice(3), module, locals, unresolved, depth + 1)) keys.add(key);
        continue;
      }
      const literal = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`([^`]*)`)$/u.exec(element);
      if (literal !== null) {
        const value = literal[1] ?? literal[2] ?? literal[3] ?? "";
        if (/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(value)) keys.add(value);
        continue;
      }
      if (/^[A-Za-z_$][\w$]*$/u.test(element)) {
        if (locals?.has(element)) {
          for (const key of evalKeyArray(modules, locals.get(element) ?? "", module, locals, unresolved, depth + 1))
            keys.add(key);
          continue;
        }
        const resolved = resolveConstant(modules, module, element);
        if (resolved !== null) {
          for (const key of evalKeyArray(modules, resolved.def.expr, resolved.module, undefined, unresolved, depth + 1))
            keys.add(key);
          continue;
        }
        unresolved.add(element);
      }
    }
    return keys;
  }
  if (/^[A-Za-z_$][\w$]*$/u.test(expression)) {
    if (locals?.has(expression))
      return evalKeyArray(modules, locals.get(expression) ?? "", module, locals, unresolved, depth + 1);
    const resolved = resolveConstant(modules, module, expression);
    if (resolved !== null)
      return evalKeyArray(modules, resolved.def.expr, resolved.module, undefined, unresolved, depth + 1);
    unresolved.add(expression);
  }
  return keys;
}

function localArrays(body: string): Map<string, string> {
  const locals = new Map<string, string>();
  for (const match of body.matchAll(/\bconst\s+([A-Za-z_]\w*)\s*(?::[^=;]+)?=\s*/gu)) {
    const start = match.index + match[0].length;
    let index = start;
    let depth = 0;
    let quote: string | null = null;
    for (; index < body.length; index += 1) {
      const character = body[index];
      if (quote !== null) {
        if (character === "\\") {
          index += 1;
          continue;
        }
        if (character === quote) quote = null;
        continue;
      }
      if (character === '"' || character === "'" || character === "`") {
        quote = character;
        continue;
      }
      if (character === "(" || character === "[" || character === "{") depth += 1;
      else if (character === ")" || character === "]" || character === "}") depth -= 1;
      else if (character === ";" && depth === 0) break;
    }
    const expression = body.slice(start, index).trim();
    if (
      expression.startsWith("[") ||
      expression.startsWith("Object.freeze(") ||
      /^[A-Z][A-Z0-9_]*$/u.test(expression)
    ) {
      locals.set(match[1] as string, expression);
    }
  }
  return locals;
}

function readersFromValidator(validatorText: string): Map<string, Set<string>> {
  const readers = new Map<string, Set<string>>();
  const add = (key: string, reader: string) => {
    let set = readers.get(key);
    if (set === undefined) {
      set = new Set();
      readers.set(key, set);
    }
    set.add(reader);
  };
  for (const match of validatorText.matchAll(/\b([A-Za-z]\w*)\(\s*(?:e|evidence)\.([A-Za-z0-9_]+)\b/gu))
    add(match[2] as string, match[1] as string);
  for (const match of validatorText.matchAll(/\b(?:e|evidence)\.([A-Za-z0-9_]+)\s*===\s*"([^"]*)"/gu))
    add(match[1] as string, `exact:${match[2] as string}`);
  return readers;
}

const DECLARATION_CALL =
  /(?:[A-Za-z_$][\w$]*\.)?(declaredCompletionEvidence|declaresEvidenceKeys|hasOnlyDeclaredEvidenceFields)\s*\(/gu;

function collectDeclarations(
  modules: ReadonlyMap<string, ContractModule>,
  text: string,
  module: ContractModule,
  locals: ReadonlyMap<string, string>,
  unresolved: Set<string>,
): Readonly<{ keys: Set<string>; readers: Map<string, Set<string>> }> {
  const keys = new Set<string>();
  const readers = new Map<string, Set<string>>();
  const mergeReaders = (incoming: ReadonlyMap<string, Set<string>>) => {
    for (const [key, set] of incoming) {
      let target = readers.get(key);
      if (target === undefined) {
        target = new Set();
        readers.set(key, target);
      }
      for (const reader of set) target.add(reader);
    }
  };
  for (const match of text.matchAll(DECLARATION_CALL)) {
    const open = match.index + match[0].length - 1;
    const close = scanBalanced(text, open, "(", ")");
    if (close < 0) continue;
    const args = splitTopLevel(text.slice(open + 1, close), ",");
    const name = match[1];
    if (name === "declaredCompletionEvidence") {
      for (const key of evalKeyArray(modules, args[1] ?? "", module, locals, unresolved)) keys.add(key);
      for (const key of evalKeyArray(modules, args[3] ?? "", module, locals, unresolved)) keys.add(key);
      if (args[2] !== undefined) mergeReaders(readersFromValidator(args[2]));
    } else if (name === "declaresEvidenceKeys") {
      for (const key of evalKeyArray(modules, args[1] ?? "", module, locals, unresolved)) keys.add(key);
      for (const key of evalKeyArray(modules, args[2] ?? "", module, locals, unresolved)) keys.add(key);
    } else if (name === "hasOnlyDeclaredEvidenceFields") {
      for (const key of evalKeyArray(modules, args[1] ?? "", module, locals, unresolved)) keys.add(key);
    }
  }
  return { keys, readers };
}

function collectInChecks(text: string): Set<string> {
  const keys = new Set<string>();
  for (const match of text.matchAll(/"([A-Za-z][A-Za-z0-9_]*)"\s+in\s+(?:evidence|e)\b/gu))
    keys.add(match[1] as string);
  return keys;
}

/** Field membership checks (`fields.includes("state=passed")`) and key-argument helpers (`dayCounterFieldInt(fields, "day_before")`). */
function collectFieldChecks(text: string, module: ContractModule): Set<string> {
  const keys = new Set<string>();
  for (const match of text.matchAll(/(["'`])((?:[^"'`\\]|\\.)*)\1/gu)) {
    const content = match[2] as string;
    const keyed = /^([A-Za-z][A-Za-z0-9_]*)=/u.exec(content);
    if (keyed !== null) keys.add(keyed[1] as string);
  }
  for (const fn of module.functions.values()) {
    const keyParam = fn.params.findIndex((parameter) =>
      new RegExp(`\\$\\{\\s*${parameter}\\s*\\}=`, "u").test(fn.body),
    );
    if (keyParam < 0) continue;
    for (const match of text.matchAll(new RegExp(`(?<![\\w$.])${fn.name}\\s*\\(`, "gu"))) {
      const open = match.index + match[0].length - 1;
      const close = scanBalanced(text, open, "(", ")");
      if (close < 0) continue;
      const args = splitTopLevel(text.slice(open + 1, close), ",");
      const argument = (args[keyParam] ?? "").trim();
      const literal = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')$/u.exec(argument);
      if (literal !== null) keys.add(literal[1] ?? literal[2] ?? "");
    }
  }
  return keys;
}

const DECLARATION_UTILITIES = new Set([
  "declaredCompletionEvidence",
  "declaresEvidenceKeys",
  "hasOnlyDeclaredEvidenceFields",
]);
const NON_CALL_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "return",
  "function",
  "catch",
  "typeof",
  "new",
  "String",
  "Number",
  "Object",
  "Array",
  "Math",
]);

type HelperContents = Readonly<{
  keys: ReadonlySet<string>;
  readers: ReadonlyMap<string, ReadonlySet<string>>;
  unresolved: ReadonlySet<string>;
}>;

function helperContents(
  modules: ReadonlyMap<string, ContractModule>,
  module: ContractModule,
  name: string,
  cache: Map<string, HelperContents>,
  stack: Set<string>,
): HelperContents {
  const resolved = resolveFunction(modules, module, name);
  if (resolved === null) return { keys: new Set(), readers: new Map(), unresolved: new Set() };
  const cacheKey = `${resolved.module.name}::${resolved.fn.name}`;
  const cached = cache.get(cacheKey);
  if (cached !== undefined) return cached;
  if (stack.has(cacheKey)) return { keys: new Set(), readers: new Map(), unresolved: new Set() };
  stack.add(cacheKey);
  const { fn } = resolved;
  const unresolved = new Set<string>();
  const locals = localArrays(fn.body);
  const direct = collectDeclarations(modules, fn.body, resolved.module, locals, unresolved);
  const keys = new Set(direct.keys);
  const readers = new Map<string, Set<string>>();
  for (const [key, set] of direct.readers) readers.set(key, new Set(set));
  if (direct.keys.size === 0) {
    for (const key of collectInChecks(fn.body)) keys.add(key);
    if (keys.size === 0) for (const key of collectFieldChecks(fn.body, resolved.module)) keys.add(key);
  }
  for (const match of fn.body.matchAll(/(?<![\w$.])([A-Za-z_]\w*)\s*\(/gu)) {
    const called = match[1] as string;
    if (NON_CALL_KEYWORDS.has(called) || DECLARATION_UTILITIES.has(called)) continue;
    if (resolveFunction(modules, resolved.module, called) === null) continue;
    const nested = helperContents(modules, resolved.module, called, cache, stack);
    for (const key of nested.keys) keys.add(key);
    for (const [key, set] of nested.readers) {
      let target = readers.get(key);
      if (target === undefined) {
        target = new Set();
        readers.set(key, target);
      }
      for (const reader of set) target.add(reader);
    }
    for (const identifier of nested.unresolved) unresolved.add(identifier);
  }
  stack.delete(cacheKey);
  const result: HelperContents = { keys, readers, unresolved };
  cache.set(cacheKey, result);
  return result;
}

function codesInText(text: string): string[] {
  return [...text.matchAll(/claim\.reasonCode\s*===\s*"([a-z0-9_]+)"/gu)].map((match) => match[1] as string);
}

function mergeArm(
  arms: Map<string, { keys: Set<string>; readers: Map<string, Set<string>> }>,
  code: string,
  keys: ReadonlySet<string>,
  readers: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  let arm = arms.get(code);
  if (arm === undefined) {
    arm = { keys: new Set(), readers: new Map() };
    arms.set(code, arm);
  }
  for (const key of keys) arm.keys.add(key);
  for (const [key, set] of readers) {
    let target = arm.readers.get(key);
    if (target === undefined) {
      target = new Set();
      arm.readers.set(key, target);
    }
    for (const reader of set) target.add(reader);
  }
}

function analyzeDecisionText(
  modules: ReadonlyMap<string, ContractModule>,
  text: string,
  module: ContractModule,
  cache: Map<string, HelperContents>,
  stack: Set<string>,
  unresolved: Set<string>,
): Map<string, { keys: Set<string>; readers: Map<string, Set<string>> }> {
  const result = new Map<string, { keys: Set<string>; readers: Map<string, Set<string>> }>();
  let expression = text.trim();
  if (/^return\b/u.test(expression)) expression = expression.replace(/^return\b/u, "").trim();
  expression = expression.replace(/;\s*$/u, "").trim();
  for (;;) {
    if (expression.startsWith("(") && scanBalanced(expression, 0, "(", ")") === expression.length - 1)
      expression = expression.slice(1, -1).trim();
    else break;
  }
  for (const rawAlternative of splitTopLevelOr(expression)) {
    let alternative = rawAlternative.trim();
    if (alternative.length === 0) continue;
    for (;;) {
      if (alternative.startsWith("(") && scanBalanced(alternative, 0, "(", ")") === alternative.length - 1)
        alternative = alternative.slice(1, -1).trim();
      else break;
    }
    const directCodes = codesInText(alternative);
    const locals = localArrays(alternative);
    const direct = collectDeclarations(modules, alternative, module, locals, unresolved);
    const keys = new Set(direct.keys);
    for (const key of collectInChecks(alternative)) keys.add(key);
    const readers = new Map<string, Set<string>>();
    for (const [key, set] of direct.readers) readers.set(key, new Set(set));
    const nestedDecision = new Map<string, { keys: Set<string>; readers: Map<string, Set<string>> }>();
    for (const match of alternative.matchAll(/(?<![\w$.])([A-Za-z_]\w*)\s*\(/gu)) {
      const called = match[1] as string;
      if (NON_CALL_KEYWORDS.has(called) || DECLARATION_UTILITIES.has(called)) continue;
      const target = resolveFunction(modules, module, called);
      if (target === null) continue;
      if (/claim\.reasonCode\s*===/u.test(target.fn.body)) {
        const sub = analyzeDecisionText(modules, target.fn.body, target.module, cache, stack, unresolved);
        for (const [code, arm] of sub) {
          let destination = nestedDecision.get(code);
          if (destination === undefined) {
            destination = { keys: new Set(), readers: new Map() };
            nestedDecision.set(code, destination);
          }
          for (const key of arm.keys) destination.keys.add(key);
          for (const [key, set] of arm.readers) {
            let targetSet = destination.readers.get(key);
            if (targetSet === undefined) {
              targetSet = new Set();
              destination.readers.set(key, targetSet);
            }
            for (const reader of set) targetSet.add(reader);
          }
        }
        continue;
      }
      const helper = helperContents(modules, module, called, cache, stack);
      for (const key of helper.keys) keys.add(key);
      for (const [key, set] of helper.readers) {
        let targetSet = readers.get(key);
        if (targetSet === undefined) {
          targetSet = new Set();
          readers.set(key, targetSet);
        }
        for (const reader of set) targetSet.add(reader);
      }
      for (const identifier of helper.unresolved) unresolved.add(identifier);
    }
    if (directCodes.length > 0) {
      for (const code of directCodes) mergeArm(result, code, keys, readers);
    }
    for (const [code, arm] of nestedDecision) mergeArm(result, code, arm.keys, arm.readers);
  }
  return result;
}

/** One statement of a row body, reduced to its condition and returned expression. */
function readUntilSemicolon(text: string, start: number): Readonly<{ expr: string; end: number }> {
  let index = start;
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  let quote: string | null = null;
  for (; index < text.length; index += 1) {
    const character = text[index];
    if (quote !== null) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === "(") parens += 1;
    else if (character === ")") parens -= 1;
    else if (character === "[") brackets += 1;
    else if (character === "]") brackets -= 1;
    else if (character === "{") braces += 1;
    else if (character === "}") braces -= 1;
    if (character === ";" && parens === 0 && brackets === 0 && braces === 0) break;
  }
  return { expr: text.slice(start, index).trim(), end: index };
}

function splitRowStatements(body: string): Array<{ condition: string; expr: string }> {
  const statements: Array<{ condition: string; expr: string }> = [];
  let text = body.trim();
  if (!text.startsWith("{")) {
    statements.push({ condition: "", expr: text.replace(/;\s*$/u, "").trim() });
    return statements;
  }
  text = text.slice(1, -1);
  let index = 0;
  while (index < text.length) {
    while (index < text.length && /\s/u.test(text[index] as string)) index += 1;
    if (index >= text.length) break;
    if (/\bif\b/u.test(text.slice(index, index + 2))) {
      let afterIf = index + 2;
      while (afterIf < text.length && /\s/u.test(text[afterIf] as string)) afterIf += 1;
      if (text[afterIf] === "(") {
        const close = scanBalanced(text, afterIf, "(", ")");
        const condition = text.slice(afterIf + 1, close);
        let cursor = close + 1;
        while (cursor < text.length && /\s/u.test(text[cursor] as string)) cursor += 1;
        if (text[cursor] === "{") {
          const closeBrace = scanBalanced(text, cursor, "{", "}");
          const inner = text.slice(cursor + 1, closeBrace).trim();
          const returned = /^return\s+([\s\S]*?);?$/u.exec(inner);
          statements.push({ condition, expr: (returned?.[1] ?? inner).trim() });
          index = closeBrace + 1;
          continue;
        }
        if (text.startsWith("return", cursor)) {
          const returned = readUntilSemicolon(text, cursor + "return".length);
          statements.push({ condition, expr: returned.expr });
          index = returned.end + 1;
          continue;
        }
        index = cursor;
        continue;
      }
    }
    if (text.startsWith("return", index)) {
      const returned = readUntilSemicolon(text, index + "return".length);
      statements.push({ condition: "", expr: returned.expr });
      index = returned.end + 1;
      continue;
    }
    let cursor = index;
    let parens = 0;
    let quote: string | null = null;
    for (; cursor < text.length; cursor += 1) {
      const character = text[cursor];
      if (quote !== null) {
        if (character === "\\") {
          cursor += 1;
          continue;
        }
        if (character === quote) quote = null;
        continue;
      }
      if (character === '"' || character === "'" || character === "`") {
        quote = character;
        continue;
      }
      if (character === "(") parens += 1;
      else if (character === ")") parens -= 1;
      if (character === ";" && parens === 0) break;
    }
    index = cursor + 1;
  }
  return statements;
}

type ContractScan = Readonly<{
  arms: readonly Arm[];
  rows: readonly string[];
  delegatingRows: number;
  coveredDelegatingRows: number;
  uncovered: readonly string[];
  unresolved: readonly string[];
}>;

function declaredArmsFromModules(modules: ReadonlyMap<string, ContractModule>): ContractScan {
  const module = modules.get(CONTRACTS_SOURCE);
  assert.ok(module !== undefined, `blocked: ${CONTRACTS_SOURCE} was not loaded, so nothing was examined`);
  const tableStart = module.text.indexOf("export const STARDEW_COMPLETION_CONTRACTS");
  assert.ok(
    tableStart >= 0,
    "blocked: the completion table is no longer where this gate reads it, so nothing below was examined",
  );
  const openBrace = module.text.indexOf("{", tableStart);
  const closeBrace = scanBalanced(module.text, openBrace, "{", "}");
  assert.ok(openBrace >= 0 && closeBrace > openBrace, "blocked: the completion table has no readable body");
  const table = module.text.slice(openBrace + 1, closeBrace);
  const rowMatches = [...table.matchAll(/^[ \t]+([a-z][a-z0-9_]*): \(claim\) =>/gmu)];
  assert.ok(rowMatches.length > 0, "blocked: no rows were found in the completion table");

  const arms: Arm[] = [];
  const rows: string[] = [];
  const uncovered: string[] = [];
  const unresolved = new Set<string>();
  const helperCache = new Map<string, HelperContents>();
  let delegatingRows = 0;
  let coveredDelegatingRows = 0;
  for (let index = 0; index < rowMatches.length; index += 1) {
    const match = rowMatches[index] as RegExpMatchArray;
    const actionId = match[1] as string;
    rows.push(actionId);
    const rowText = table.slice(
      match.index,
      index + 1 < rowMatches.length ? (rowMatches[index + 1] as RegExpMatchArray).index : table.length,
    );
    const arrowAt = rowText.indexOf("=>");
    const body = rowText
      .slice(arrowAt + 2)
      .replace(/,\s*$/u, "")
      .trim();
    const armsByCode = new Map<string, { keys: Set<string>; readers: Map<string, Set<string>> }>();
    for (const statement of splitRowStatements(body)) {
      const combined =
        statement.condition.length > 0 ? `${statement.condition} && (${statement.expr})` : statement.expr;
      const analyzed = analyzeDecisionText(modules, combined, module, helperCache, new Set(), unresolved);
      for (const [code, arm] of analyzed) mergeArm(armsByCode, code, arm.keys, arm.readers);
    }
    const directlyDeclared = rowText.includes("declaredCompletionEvidence(");
    if (!directlyDeclared) delegatingRows += 1;
    if (armsByCode.size === 0) {
      uncovered.push(`${actionId}:<no terminals found>`);
      continue;
    }
    let rowCovered = true;
    for (const [reasonCode, arm] of armsByCode) {
      if (arm.keys.size === 0) {
        uncovered.push(`${actionId}:${reasonCode}`);
        rowCovered = false;
        continue;
      }
      arms.push({ actionId, reasonCode, keys: arm.keys, readers: arm.readers });
    }
    if (!directlyDeclared && rowCovered) coveredDelegatingRows += 1;
  }
  return {
    arms,
    rows,
    delegatingRows,
    coveredDelegatingRows,
    uncovered,
    unresolved: [...unresolved].sort(),
  };
}

function loadContractModules(): Map<string, ContractModule> {
  const sources: Record<string, string> = {};
  for (const file of CONTRACT_SOURCES) {
    sources[file] = readFileSync(join(ROOT, "host", "src", "extensions", "stardew", file), "utf8");
  }
  return parseContractModules(sources);
}

// Producer-side parsing continues below.

/** A member declaration of any shape, so the body a producer's evidence sits in can be read. */
const MEMBER =
  /^[ \t]*(?:(?:private|internal|public|protected|static|sealed|override|partial|async|readonly|unsafe|new)\s+)+[\w<>?,[\].\s]+?\s(?<name>\w+)\s*\(/gmu;
const CALL = /\b(?:this\.)?(?<name>\w+)\s*\(/gu;

type CallInfo = Readonly<{
  name: string;
  index: number;
  end: number;
  open: number;
  close: number;
  text: string;
  literals: readonly string[];
}>;

type ProducerMember = Readonly<{
  file: string;
  name: string;
  text: string;
  params: readonly string[];
  calls: readonly CallInfo[];
}>;

type ProducerModel = Readonly<{
  members: readonly ProducerMember[];
  callsByName: ReadonlyMap<string, readonly { caller: ProducerMember; call: CallInfo }[]>;
}>;

/** The string literals of a piece of C#, with the text they print (interpolation holes included, as written). */
function stringLiterals(text: string): string[] {
  return [...text.matchAll(/(\$@|@\$|\$|@)?"((?:[^"\\\n]|\\.|"")*)"/gu)].map((match) => match[2] as string);
}

function closingParen(text: string, from: number): number {
  let depth = 0;
  for (let index = from; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function csParameterNames(parametersText: string): string[] {
  return splitTopLevel(parametersText, ",", true)
    .map((raw) => {
      const withoutDefault = raw.trim().split("=")[0] ?? "";
      const tokens = withoutDefault
        .trim()
        .split(/\s+/u)
        .filter((token) => token.length > 0 && !["out", "ref", "in", "params", "this"].includes(token));
      const last = tokens[tokens.length - 1] ?? "";
      return last.replace(/[^\w]/gu, "");
    })
    .filter((name) => name.length > 0);
}

function parseProducerMembers(files: ReadonlyArray<{ file: string; source: string }>): ProducerModel {
  const members: ProducerMember[] = [];
  for (const entry of files) {
    const source = entry.source
      .replace(/\r/gu, "")
      .split("\n")
      .map((line) => {
        const comment = line.indexOf("//");
        return comment < 0 ? line : line.slice(0, comment);
      })
      .join("\n");
    const starts = [...source.matchAll(MEMBER)];
    starts.forEach((start, index) => {
      const headerOpen = start.index + start[0].length - 1;
      const headerClose = closingParen(source, headerOpen);
      const params = headerClose > headerOpen ? csParameterNames(source.slice(headerOpen + 1, headerClose)) : [];
      const text = source.slice(start.index, index + 1 < starts.length ? starts[index + 1]?.index : source.length);
      const calls: CallInfo[] = [];
      for (const call of text.matchAll(CALL)) {
        const open = call.index + call[0].length - 1;
        const close = closingParen(text, open);
        if (close < 0) continue;
        const callText = text.slice(call.index, close + 1);
        calls.push({
          name: call.groups?.name ?? "",
          index: call.index,
          end: close + 1,
          open,
          close,
          text: callText,
          literals: stringLiterals(callText),
        });
      }
      members.push({
        file: entry.file,
        name: start.groups?.name ?? "",
        text,
        params,
        calls,
      });
    });
  }
  const callsByName = new Map<string, { caller: ProducerMember; call: CallInfo }[]>();
  for (const member of members) {
    for (const call of member.calls) {
      let sites = callsByName.get(call.name);
      if (sites === undefined) {
        sites = [];
        callsByName.set(call.name, sites);
      }
      sites.push({ caller: member, call });
    }
  }
  return { members, callsByName };
}

/** The `string <name> = ...;` initializer before `before`, when the member holds one. */
function findInitializer(member: ProducerMember, name: string, before: number): string | null {
  const pattern = new RegExp(`(?:^|[\\s;{])(?:string|var)\\??\\s+${name}\\s*=`, "gu");
  let start = -1;
  for (const match of member.text.slice(0, before).matchAll(pattern)) start = match.index + match[0].length;
  if (start < 0) return null;
  let index = start;
  let quote: string | null = null;
  for (; index < member.text.length; index += 1) {
    const character = member.text[index];
    if (quote !== null) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"') {
      quote = character;
      continue;
    }
    if (character === ";") break;
  }
  if (index >= member.text.length) return null;
  return member.text.slice(start, index);
}

/**
 * String literals of a local/parameter expression referenced by an interpolation hole: follows same-member locals,
 * and a member parameter is resolved through its call sites so a prefix composed by the caller
 * (`ExecuteOpenGeode`'s `slotIdentity`) is read from the member that actually prints it.
 */
function resolveHoleLiterals(
  model: ProducerModel,
  texts: readonly string[],
  member: ProducerMember,
  before: number,
  visited: Set<string>,
  depth: number,
): string[] {
  if (depth > 6) return [];
  const found: string[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/gu)) {
      const name = match[1] as string;
      const key = `${member.file}:${member.name}:${name}:${String(before)}`;
      if (visited.has(key)) continue;
      visited.add(key);
      const initializer = findInitializer(member, name, before);
      if (initializer !== null) {
        const literals = stringLiterals(initializer);
        found.push(...literals);
        found.push(...resolveHoleLiterals(model, literals, member, before, visited, depth + 1));
        continue;
      }
      const parameterIndex = member.params.indexOf(name);
      if (parameterIndex < 0) continue;
      for (const site of model.callsByName.get(member.name) ?? []) {
        const args = splitTopLevel(site.caller.text.slice(site.call.open + 1, site.call.close), ",");
        const argument = (args[parameterIndex] ?? "").trim();
        if (argument.length === 0) continue;
        const literals = stringLiterals(argument);
        if (/^[A-Za-z_]\w*$/u.test(argument)) {
          const callerInitializer = findInitializer(site.caller, argument, site.call.index);
          if (callerInitializer !== null) literals.push(...stringLiterals(callerInitializer));
        }
        found.push(...literals);
        found.push(...resolveHoleLiterals(model, literals, site.caller, site.call.index, visited, depth + 1));
      }
    }
  }
  return found;
}

/** The literals BOUND to the calls that mint this reason code, after selecting the innermost mint call. */
function boundLiteralsFromCalls(model: ProducerModel, member: ProducerMember, calls: readonly CallInfo[]): string[] {
  const found: string[] = [];
  for (const call of calls) {
    const locals: string[] = [];
    found.push(...call.literals);
    for (const name of new Set([...call.text.matchAll(/\b([a-z]\w*)\b/gu)].map((match) => match[1] as string))) {
      const initializer = findInitializer(member, name, call.index);
      if (initializer === null) continue;
      const literals = stringLiterals(initializer);
      found.push(...literals);
      locals.push(...literals);
    }
    found.push(...resolveHoleLiterals(model, call.literals, member, call.index, new Set(), 0));
    found.push(...resolveHoleLiterals(model, locals, member, call.index, new Set(), 0));
  }
  return found;
}

/** The calls in one member that mint a reason code, keeping only the innermost call around each code literal. */
function mintCalls(member: ProducerMember, codes: ReadonlySet<string>): Map<string, CallInfo[]> {
  const result = new Map<string, CallInfo[]>();
  for (const call of member.calls) {
    for (const literal of new Set(call.literals)) {
      if (!codes.has(literal)) continue;
      const hasInner = member.calls.some(
        (inner) => inner.index > call.index && inner.end <= call.end && inner.literals.includes(literal),
      );
      if (hasInner) continue;
      let list = result.get(literal);
      if (list === undefined) {
        list = [];
        result.set(literal, list);
      }
      list.push(call);
    }
  }
  return result;
}

/**
 * The `field=value` clauses the printed literals carry, as the wire will read them.
 *
 * A value the literal COMPUTES is written as a hole and stops the literal's own text: `commit_already_driven=true{tail}`
 * prints `true` and then whatever `tail` holds, and `";text=" + bounded` prints `text=` with the line appended from
 * another expression - which is a computed value, not an empty one (an empty value would be the whole receipt, refused by
 * the shared parser). Both are recorded as `{...}` so they are judged as values and not as source text.
 */
function clauses(literals: readonly string[]): Map<string, string> {
  const values = new Map<string, string>();
  for (const literal of literals) {
    for (const part of literal.split(";")) {
      const separator = part.indexOf("=");
      if (separator <= 0) continue;
      const key = part.slice(0, separator);
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(key)) continue;
      const printed = part.slice(separator + 1);
      const hole = printed.indexOf("{");
      const value = hole === 0 ? "{...}" : hole > 0 ? printed.slice(0, hole).trim() : printed.trim();
      values.set(key, value.length === 0 ? "{...}" : value);
    }
  }
  return values;
}

type Verdict = "literals" | "expressions" | "unreadable";

/**
 * What a value the producer printed IS, as far as the reader the contract uses on that field goes.
 *
 * A `{...}` hole is a value the producer computes, so this gate cannot judge it. A field read OPAQUELY
 * (`hasOpaqueEvidenceValue` and its siblings) reads any non-empty token, so only its presence is a contract - which is
 * why the expression-text verdict below is reserved for a field the contract reads as a TYPED value (a boolean, a number,
 * an enumerated word): there, an identifier with an inner capital (`isNibbling`, `IsEmoting`) can only be the source text
 * of the expression that computed the value, never a value.
 *
 * A TYPED READER IS ASKED ABOUT THE SPELLING, NOT THE MATCH: `clump_removed=false` and `tool=hoe` are readable values of
 * a field whose accepted words are `true` and `axe`/`pickaxe` (the other branch's literal, which this scan cannot
 * separate from this one); the row itself decides whether the value is the one it wanted. What this gate refuses is a
 * token the reader cannot read AT ALL - a word where a number goes, `True` where `true` is read.
 */
function classify(value: string, readers: ReadonlySet<string>): Verdict {
  if (value.startsWith("{")) return "literals";
  if (value.length === 0) return "unreadable";
  const exact = [...readers].filter((name) => name.startsWith("exact:")).map((name) => name.slice("exact:".length));
  const boolean = readers.has("booleanEvidenceValue");
  const numeric = [...readers].some((name) => /integer|Slot|finite/iu.test(name));
  if (!boolean && exact.length === 0 && !numeric) return "literals";
  if (exact.includes(value)) return "literals";
  if (boolean && (value === "true" || value === "false")) return "literals";
  if (exact.some((accepted) => sameKind(accepted, value))) return "literals";
  if (numeric && /^-?\d+(?:\.\d+)?$/u.test(value)) return "literals";
  return /^[A-Za-z_][A-Za-z0-9_]*$/u.test(value) && /[A-Z]/u.test(value) ? "expressions" : "unreadable";
}

/** Whether two tokens are spellings of the same kind: a boolean, a number, or a bare lowercase word. */
function sameKind(accepted: string, value: string): boolean {
  const isBoolean = (token: string) => token === "true" || token === "false";
  const isNumber = (token: string) => /^-?\d+(?:\.\d+)?$/u.test(token);
  const isWord = (token: string) => /^[a-z][a-z0-9_]*$/u.test(token);
  return (
    (isBoolean(accepted) && isBoolean(value)) ||
    (isNumber(accepted) && isNumber(value)) ||
    (isWord(accepted) && isWord(value))
  );
}

const UNREADABLE_DEBT: Readonly<Record<string, string>> = Object.freeze({});

/** The arms this unit measured, so a refactor that drops one from the population fails instead of shrinking it. */
const MUST_BE_WITNESSED: readonly string[] = Object.freeze([
  "fish_here:fish_caught",
  "express_emote:emote_started",
  "dismiss_modal:nothing_to_dismiss",
  "bait_crab_pot:crab_pot_baited",
  "open_geode:geode_opened",
  "place_item_on_pedestal:pedestal_item_placed",
  "sit_seat:seated",
  "stand_up:stood_up",
  "hold_up_item:item_held_up",
]);

type JudgedArms = Readonly<{
  counts: Readonly<{
    fields: number;
    literals: number;
    expressions: number;
    unreadable: number;
    undeclared: number;
  }>;
  findings: readonly string[];
  undeclaredFindings: readonly string[];
  witnessed: ReadonlySet<string>;
}>;

function judgeArms(arms: readonly Arm[], model: ProducerModel): JudgedArms {
  const counts = { fields: 0, literals: 0, expressions: 0, unreadable: 0, undeclared: 0 };
  const findings: string[] = [];
  const undeclaredFindings: string[] = [];
  const witnessed = new Set<string>();
  const armsByCode = new Map<string, Arm[]>();
  for (const arm of arms) {
    let list = armsByCode.get(arm.reasonCode);
    if (list === undefined) {
      list = [];
      armsByCode.set(arm.reasonCode, list);
    }
    list.push(arm);
  }
  const codes = new Set(armsByCode.keys());
  for (const member of model.members) {
    const mints = mintCalls(member, codes);
    for (const [reasonCode, calls] of mints) {
      const values = clauses(boundLiteralsFromCalls(model, member, calls));
      if (values.size === 0) continue;
      const keys = [...values.keys()];
      for (const arm of armsByCode.get(reasonCode) ?? []) {
        if (!keys.some((key) => arm.keys.has(key))) continue;
        witnessed.add(`${arm.actionId}:${arm.reasonCode}`);
        const where = `${member.file}:${member.name}`;
        for (const key of keys.filter((candidate) => !arm.keys.has(candidate))) {
          counts.undeclared += 1;
          const finding = `evidence_field_not_declared:${arm.actionId}:${arm.reasonCode}:${key} - the Mod prints ${key}="${values.get(key) ?? ""}" (${where}) and the row does not declare it, so the receipt is refused whole`;
          undeclaredFindings.push(finding);
          findings.push(finding);
        }
        for (const key of keys.filter((candidate) => arm.keys.has(candidate))) {
          counts.fields += 1;
          const verdict = classify(values.get(key) ?? "", arm.readers.get(key) ?? new Set());
          counts[verdict] += 1;
          if (verdict === "literals") continue;
          findings.push(
            `${verdict === "expressions" ? "evidence_value_is_expression_text" : "evidence_value_not_readable"}:${arm.actionId}:${arm.reasonCode}:${key} - the Mod prints ${key}="${values.get(key) ?? ""}" (${where}) and the row reads it with [${[...(arm.readers.get(key) ?? [])].join(",")}]`,
          );
        }
      }
    }
  }
  return {
    counts,
    findings: findings.sort((left, right) => left.localeCompare(right)),
    undeclaredFindings: undeclaredFindings.sort((left, right) => left.localeCompare(right)),
    witnessed,
  };
}

function producerModelFromDisk(): ProducerModel {
  const files: Array<{ file: string; source: string }> = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory)) {
      if (["obj", "bin", "tests", "action-development", "node_modules"].includes(entry)) continue;
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry.endsWith(".cs")) {
        files.push({ file: relative(ROOT, path), source: readFileSync(path, "utf8") });
      }
    }
  };
  walk(join(ROOT, "integrations", "stardew"));
  return parseProducerMembers(files);
}

test("a_success_evidence_field_carries_a_value_the_contract_can_read:<action>.<field>", (t) => {
  const scan = declaredArmsFromModules(loadContractModules());
  const model = producerModelFromDisk();
  assert.ok(
    scan.arms.length > 0,
    "blocked: no row declares its evidence through declaredCompletionEvidence or a helper predicate",
  );
  assert.ok(model.members.length > 0, "blocked: no producer member was found, so no value could be read");
  assert.deepEqual(
    [...scan.rows].sort(),
    [...Object.keys(STARDEW_COMPLETION_CONTRACTS)].sort(),
    "the source scan and the compiled completion table must cover the same action rows",
  );
  assert.deepEqual(
    scan.unresolved,
    [],
    "blocked: a declared key expression could not be resolved, so the key set would be smaller than the contract",
  );
  assert.deepEqual(
    scan.uncovered,
    [],
    "every completion-contract row and terminal must yield a declared key set; an empty or missing row is unexplained coverage, not a skipped arm",
  );

  const { counts, findings, undeclaredFindings, witnessed } = judgeArms(scan.arms, model);
  const exempt = new Set<string>();
  const failing = findings.filter((finding) => {
    if (!finding.startsWith("evidence_value_not_readable:")) return true;
    const head = finding.split(" - ")[0] ?? "";
    const [, actionId = "", , field = ""] = head.split(":");
    const name = `${actionId}.${field}`;
    if (!Object.hasOwn(UNREADABLE_DEBT, name)) return true;
    exempt.add(name);
    return false;
  });

  console.log(
    `fields examined ${String(counts.fields)} · literals ${String(counts.literals)} · expressions ${String(counts.expressions)} · unreadable ${String(counts.unreadable)}`,
  );
  console.log(
    `rows ${String(scan.rows.length)} · arms ${String(scan.arms.length)} · witnesses ${String(witnessed.size)} · delegating rows ${String(scan.delegatingRows)} · covered delegating rows ${String(scan.coveredDelegatingRows)} · uncovered ${String(scan.uncovered.length)} · undeclared fields ${String(counts.undeclared)} · exempt ${String(exempt.size)}`,
  );
  t.diagnostic(`witnessed ${[...witnessed].sort((left, right) => left.localeCompare(right)).join(", ")}`);

  assert.equal(
    scan.coveredDelegatingRows,
    scan.delegatingRows,
    "a row that delegates its evidence to a named predicate is still a row of this contract and must be covered, not counted as skipped",
  );
  assert.ok(counts.fields > 0, "blocked: no declared field was matched to a printed value, so nothing was judged");
  assert.deepEqual(
    MUST_BE_WITNESSED.filter((name) => !witnessed.has(name)),
    [],
    "the gate cannot see an arm round80 refused, so its population has silently lost the receipts this file exists for",
  );
  assert.equal(
    counts.expressions,
    0,
    "an evidence field carries a VALUE, never the source text of an expression that computed one",
  );
  assert.deepEqual(
    undeclaredFindings,
    [],
    "a success evidence field the producer prints and the row for its action/terminal does not declare refuses the whole receipt; add the field to the contract or stop printing it",
  );
  assert.deepEqual(failing, [], "a value the contract's own reader cannot read is a receipt that proves nothing");
  assert.deepEqual(
    Object.keys(UNREADABLE_DEBT).filter((name) => !exempt.has(name)),
    [],
    "an exemption whose finding is gone must be deleted: it would exempt the next defect at that field",
  );
});

function dedent(text: string): string {
  const lines = text.split("\n");
  const indents = lines.filter((line) => line.trim().length > 0).map((line) => /^[ \t]*/u.exec(line)?.[0].length ?? 0);
  const common = Math.min(...indents);
  return lines.map((line) => line.slice(common)).join("\n");
}

test("an_injected_undeclared_helper_evidence_key_is_named_with_action_terminal_field_and_site", () => {
  const modules = parseContractModules({
    [CONTRACTS_SOURCE]: dedent(`
      const DEMO_EVIDENCE_KEYS = Object.freeze(["location", "target"]);
      function hasDemoCompletionEvidence(detail: string): boolean {
        return declaredCompletionEvidence(detail, DEMO_EVIDENCE_KEYS, (e) => e.location === "Farm");
      }
      export const STARDEW_COMPLETION_CONTRACTS = Object.freeze({
        demo_action: (claim) => {
          return claim.reasonCode === "demo_done" && hasDemoCompletionEvidence(claim.detail);
        },
      });
    `),
  });
  const scan = declaredArmsFromModules(modules);
  assert.deepEqual(scan.uncovered, []);
  assert.equal(scan.delegatingRows, 1);
  assert.equal(scan.coveredDelegatingRows, 1);
  assert.deepEqual(
    scan.arms.map((arm) => `${arm.actionId}:${arm.reasonCode}:${[...arm.keys].sort().join(",")}`),
    ["demo_action:demo_done:location,target"],
  );
  const syntheticFile = "synthetic/demoactions.cs";
  const model = parseProducerMembers([
    {
      file: syntheticFile,
      source: `
        private LocalExecutionReceipt RunDemo(string requestId, string executionId)
        {
            string evidence = "location=Farm;target=field;named_slot=3";
            return this.RememberTerminal(requestId, executionId, ExecutionState.Succeeded, "demo_done", evidence);
        }
      `,
    },
  ]);
  const judged = judgeArms(scan.arms, model);
  assert.deepEqual(judged.undeclaredFindings, [
    `evidence_field_not_declared:demo_action:demo_done:named_slot - the Mod prints named_slot="3" (${syntheticFile}:RunDemo) and the row does not declare it, so the receipt is refused whole`,
  ]);
});

test("a_row_whose_helper_declares_no_evidence_keys_is_reported_as_uncovered_not_silently_skipped", () => {
  const modules = parseContractModules({
    [CONTRACTS_SOURCE]: dedent(`
      function hasNothingCompletionEvidence(detail: string): boolean { return detail.length > 0; }
      export const STARDEW_COMPLETION_CONTRACTS = Object.freeze({
        hollow_action: (claim) =>
          claim.reasonCode === "hollow_done" && hasNothingCompletionEvidence(claim.detail),
      });
    `),
  });
  const scan = declaredArmsFromModules(modules);
  assert.deepEqual(scan.uncovered, ["hollow_action:hollow_done"]);
});
