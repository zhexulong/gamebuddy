/**
 * A SPLICE IS A FALSIFIER ONLY IF IT LANDED: every injection into a copy of a real file is measured against that file's
 * own bytes, so a needle that no longer matches is named instead of silently editing nothing.
 *
 * WHY (measured 2026-12-09). Three cases in this tree wrote a target string with `\n` into a checkout that stores
 * `\r\n` - `check-player-social-privacy-boundary.test.mjs` twice (repaired in `e0de85d8a`),
 * `check-observation-not-pinned.test.mjs` and `check-player-state-scope-policy.test.mjs` still, each red on its own
 * fixture - so the string never matched and each case asserted about an unmodified tree. Read as red, all three said "the
 * gate changed"; the red was their own fixture, and it had been there long enough to be read as one. A helper that
 * asserts presence catches this only by accident and only for the helpers that carry the assertion, and a helper that
 * calls `text.replace(from, to)` without one turns the same drift into a case that passes while testing nothing.
 *
 * WHAT IS MEASURED, and against what. A SPLICE SITE is a call to a function whose body reads a file, substitutes text and
 * writes the file back - the shape, derived by parsing every falsifier suite under `GATE_TREE_ROOTS` and the one module
 * each of their imports comes from, not a list of names. For each site the target path and the needle are resolved from
 * the call's own arguments (literals, `const`s, `join`s and a named import one hop away), and the needle is counted in
 * the REPOSITORY file the fixture is a copy of:
 *
 *   splice_needle_absent:<file>:<line>            the needle is in neither the file's bytes nor their `\n` form, so the
 *                                                 injection cannot land and the case proves nothing
 *   splice_needle_fragile:<file>:<line>           the needle matches only after `\r\n` is folded to `\n`, and the helper
 *                                                 it goes through does not fold: it works today by luck of the checkout
 *                                                 and dies the day the helper is tidied or the file is re-saved
 *
 * Both are defects in the INSTRUMENT, not in the product, and both were the same repair: fold both sides in the helper,
 * which is why the three suites now import `tools/lib/fixture-splice.mjs` instead of each carrying a copy - the copies
 * are how the defect outlived its first repair.
 *
 * WHAT IT CANNOT MEASURE is printed, never dropped: a site whose target or needle is computed in a way this reader
 * cannot resolve is `not_measured` with its reason and its line, and the count of those is printed beside `examined`.
 * Two counts are evidence rather than absence, printed so a reader can tell them apart from a silent zero: a needle that
 * lands only after folding through a helper that DOES fold (`landed only after folding`), and a needle that matches more
 * than once and is edited by a first-match `replace` (`ambiguous`).
 *
 * SCOPE. Offline, no child process, no game: it reads the tree's own sources and the bytes of the files they copy. It
 * does not run the suites, so it cannot see a splice whose arguments are built at runtime; the companion harness
 * `tools/lib/splice-witness.mjs` measures those by watching the writes of a real run.
 */
// red-proof: fixture - a needle present only in `\r\n` form, through a helper that does not fold, is
// `splice_needle_fragile`; a needle that is in neither form is `splice_needle_absent`. Real history - the three cases named
// above were red on their own fixture at `11dbe0983`, and unfolding the shared helper reds four needles across three suites.
// source-invariant: a falsifier's needle is a fact about another file's bytes, and no compiler can tie the two together - the
// string is opaque to the type system, so only counting it in the target file says whether the injection can land.
// source-expiry: when the suites stop copying real files into a fixture tree (a fixture that states its own inputs), this
// reader measures nothing and the rung deletes it.
export const gateDeclaration = {
  id: "check-fixture-splices-are-live",
  domain: "meta",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { GATE_TREE_ROOTS } from "../directories.mjs";
import { parseJavaScript } from "../../tools/lib/javascript-ast.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Directories that hold no falsifier suite of this tree's, so a walk of `tools/` does not wander into a dependency. */
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "dist-test",
  "out",
  "build",
  "coverage",
  "fixtures",
  "vendor",
  ".git",
  ".tmp",
  ".worktrees",
  ".audit-runs",
]);

/** The falsifier suites: a `.test.mjs` beside its gate, or under a tool's directory. */
const SUITE_SUFFIX = ".test.mjs";

/** The calls that read, substitute or write a file's text: the shape a splice is made of. */
const READS_A_FILE = /(?:^|\.)(?:readFileSync|readFile)$/u;
const WRITES_A_FILE = /(?:^|\.)(?:writeFileSync|writeFile)$/u;
const COPIES_A_FILE = /(?:^|\.)(?:copyFileSync|cpSync)$/u;
/** The substitution, as a callee name the AST spells. */
const SUBSTITUTE_CALL = /\.(?:replace|replaceAll|split)$/u;
const NEEDLE_TAKING = /\.(?:replace|replaceAll|includes|startsWith|endsWith|split|match)$/u;

const normalize = (path) => String(path).replace(/\\/gu, "/");

/** Every falsifier suite under the trees this repository publishes gates in, relative to `root`. */
function suiteFiles({ root, list = (path) => readdirSync(path), stat = (path) => statSync(path) }) {
  const files = [];
  const walk = (directory) => {
    const absolute = join(root, directory);
    if (!existsSync(absolute)) return;
    for (const name of list(absolute)) {
      if (SKIPPED_DIRECTORIES.has(name)) continue;
      const child = `${directory}/${name}`;
      let info;
      try {
        info = stat(join(root, child));
      } catch {
        continue;
      }
      if (info.isDirectory()) walk(child);
      else if (name.endsWith(SUITE_SUFFIX)) files.push(child);
    }
  };
  for (const tree of GATE_TREE_ROOTS) walk(tree);
  return files.sort();
}

/**
 * A module's plain `const` bindings and its named imports, so a needle written `SCHEMA` or `SOURCES.lifecycle` resolves
 * to the text and the path the call site really uses.
 */
function moduleScope(tree) {
  const constants = new Map();
  const imports = new Map();
  for (const statement of tree.rootNode.descendantsOfType("import_statement")) {
    const source = statement.childForFieldName("source");
    if (source === null) continue;
    const specifier = source.text.slice(1, -1);
    for (const clause of statement.descendantsOfType("import_specifier")) {
      const imported = clause.childForFieldName("name")?.text ?? clause.namedChild(0)?.text ?? null;
      const local = clause.childForFieldName("alias")?.text ?? imported;
      if (imported !== null && local !== null) imports.set(local, { specifier, imported });
    }
  }
  for (const declaration of tree.rootNode.descendantsOfType("lexical_declaration")) {
    for (const declarator of declaration.descendantsOfType("variable_declarator")) {
      const name = declarator.childForFieldName("name")?.text ?? null;
      const value = declarator.childForFieldName("value");
      if (name !== null && value !== null) constants.set(name, value);
    }
  }
  return { constants, imports };
}

/** The object literal a `const` is bound to, through `Object.freeze(...)`, or `null`. */
const objectOf = (node) => {
  if (node === null) return null;
  if (node.type === "object") return node;
  if (node.type === "call_expression" && node.childForFieldName("function")?.text === "Object.freeze")
    return objectOf(node.childForFieldName("arguments")?.namedChild(0) ?? null);
  return null;
};

const UNSOLVED = (reason) => ({ ok: false, reason });

/**
 * The value of one expression this reader can resolve: a literal, a `const`, a `join`, a member of a module's frozen
 * object, or a `new URL(...)` relative to its module. Anything else is `{ok:false, reason}` rather than a guess, because
 * a guessed needle would report a finding about text nobody wrote.
 */
function evaluate(node, context, environment = new Map(), depth = 0) {
  if (node === null || node === undefined) return UNSOLVED("empty expression");
  if (depth > 8) return UNSOLVED("deeper than eight hops");

  switch (node.type) {
    case "string":
      return {
        ok: true,
        value: node.text.slice(1, -1).replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/gsu, unescape),
      };
    case "template_string": {
      let text = "";
      for (const child of node.namedChildren) {
        if (child.type === "string_fragment") {
          text += child.text;
          continue;
        }
        if (child.type === "escape_sequence") {
          text += unescape(child.text, child.text.slice(1));
          continue;
        }
        const inner = evaluate(
          child.type === "template_substitution" ? child.namedChild(0) : child,
          context,
          environment,
          depth + 1,
        );
        if (!inner.ok) return inner;
        text += String(inner.value);
      }
      return { ok: true, value: text };
    }
    case "regex": {
      const end = node.text.lastIndexOf("/");
      return { ok: true, value: { regex: node.text.slice(1, end), flags: node.text.slice(end + 1) } };
    }
    case "parenthesized_expression":
      return evaluate(node.namedChild(0), context, environment, depth + 1);
    // `typeof from === "string" ? from.split(...).join(...) : from` - the fold a helper applies to its own needle. Both
    // branches are the same text under either line ending, so the first one this reader can compute is the needle.
    case "ternary_expression": {
      const consequent = evaluate(node.childForFieldName("consequence"), context, environment, depth + 1);
      if (consequent.ok) return consequent;
      return evaluate(node.childForFieldName("alternative"), context, environment, depth + 1);
    }
    case "identifier": {
      const bound = environment.get(node.text);
      if (bound !== undefined) return evaluate(bound.node, bound.context, environment, depth + 1);
      const constant = context.scope.constants.get(node.text);
      if (constant !== undefined) return evaluate(constant, context, environment, depth + 1);
      const imported = context.scope.imports.get(node.text);
      if (imported !== undefined) return importedValue(context, imported, depth + 1);
      return UNSOLVED(`no binding for \`${node.text}\``);
    }
    case "member_expression": {
      const object = node.childForFieldName("object");
      const property = node.childForFieldName("property")?.text ?? null;
      if (object === null || property === null) return UNSOLVED("computed member");
      const holder = memberHolder(object, context, depth + 1);
      if (holder.literal === null) return UNSOLVED(`\`${object.text}\` is not an object this reader can open`);
      return memberOf(holder.literal, property, holder.context, environment, depth + 1);
    }
    case "call_expression": {
      const callee = node.childForFieldName("function")?.text ?? "";
      const args = node.childForFieldName("arguments")?.namedChildren ?? [];
      if (callee === "join") {
        const parts = args.map((argument) => evaluate(argument, context, environment, depth + 1));
        const failed = parts.find((part) => !part.ok);
        if (failed !== undefined) return failed;
        return { ok: true, value: join(...parts.map((part) => String(part.value))) };
      }
      if (callee === "repositoryRoot") return { ok: true, value: context.root };
      if (callee === "Object.freeze") return evaluate(args[0] ?? null, context, environment, depth + 1);
      if (callee === "resolve") {
        const parts = args.map((argument) => evaluate(argument, context, environment, depth + 1));
        if (parts.some((part) => !part.ok)) return parts.find((part) => !part.ok);
        return { ok: true, value: resolve(...parts.map((part) => String(part.value))) };
      }
      return UNSOLVED(`\`${callee}(...)\` is not resolved by this reader`);
    }
    case "new_expression": {
      const callee = node.childForFieldName("constructor")?.text ?? "";
      const args = node.childForFieldName("arguments")?.namedChildren ?? [];
      if (callee === "RegExp") {
        const parts = args.map((argument) => evaluate(argument, context, environment, depth + 1));
        const failed = parts.find((part) => !part.ok);
        if (failed !== undefined) return failed;
        return { ok: true, value: { regex: String(parts[0]?.value ?? ""), flags: String(parts[1]?.value ?? "") } };
      }
      if (callee === "URL") {
        const target = evaluate(args[0] ?? null, context, environment, depth + 1);
        if (!target.ok) return target;
        return { ok: true, value: join(dirname(context.file), String(target.value)) };
      }
      return UNSOLVED(`\`new ${callee}(...)\` is not resolved by this reader`);
    }
    case "binary_expression": {
      if (node.childForFieldName("operator")?.text !== "+") return UNSOLVED("operator this reader cannot fold");
      const left = evaluate(node.childForFieldName("left"), context, environment, depth + 1);
      const right = evaluate(node.childForFieldName("right"), context, environment, depth + 1);
      if (!left.ok) return left;
      if (!right.ok) return right;
      return { ok: true, value: `${String(left.value)}${String(right.value)}` };
    }
    case "array": {
      const values = [];
      for (const child of node.namedChildren) {
        const value = evaluate(child, context, environment, depth + 1);
        if (!value.ok) return value;
        values.push(value.value);
      }
      return { ok: true, value: values };
    }
    default:
      return UNSOLVED(
        `a \`${String(node.type ?? typeof node)}\` (${String(node.text ?? "")}) is not resolved by this reader`,
      );
  }
}

/**
 * The object literal a member is read off, with the scope it belongs to: a plain `const` nearby, or a named import whose
 * module is where the object and everything it references actually live.
 */
function memberHolder(object, context, depth) {
  if (object.type !== "identifier") return { literal: objectOf(object), context };
  const imported = context.scope.imports.get(object.text);
  if (imported !== undefined) {
    const binding = importedBinding(context, imported, depth + 1);
    return { literal: binding.node === null ? null : objectOf(binding.node), context: binding.context };
  }
  const constant = context.scope.constants.get(object.text);
  return { literal: constant === undefined ? null : objectOf(constant), context };
}

/** One property of an object literal, as a node. */
function memberOf(literal, property, context, environment, depth) {
  for (const pair of literal.namedChildren) {
    if (pair.type !== "pair") continue;
    const key = pair.childForFieldName("key");
    const name = key?.type === "string" ? key.text.slice(1, -1) : key?.text;
    if (name !== property) continue;
    return evaluate(pair.childForFieldName("value"), context, environment, depth + 1);
  }
  return UNSOLVED(`\`${property}\` is not a member of that object literal`);
}

/** A named import's own value, read from the module it names - one hop, cached, and never executed. */
function importedValue(context, imported, depth) {
  const value = importedBinding(context, imported, depth);
  if (value.node !== null) return evaluate(value.node, value.context, new Map(), depth + 1);
  return UNSOLVED(`\`${imported.imported}\` is not a plain binding in \`${imported.specifier}\``);
}

/** The declaration of a named import's binding, in the module it names, with that module's own scope. */
function importedBinding(context, imported, depth) {
  const key = `${imported.specifier}#${imported.imported}`;
  const cached = context.importCache.get(key);
  if (cached !== undefined) return cached;
  const path = normalize(join(dirname(context.file), imported.specifier));
  const tree = context.trees.get(path) ?? null;
  if (tree === null) {
    const missing = { node: null, context };
    context.importCache.set(key, missing);
    return missing;
  }
  const scope = moduleScope(tree);
  const node = scope.constants.get(imported.imported) ?? null;
  const resolved = { node, context: { ...context, file: path, scope } };
  context.importCache.set(key, resolved);
  return resolved;
}

/** JavaScript's own escapes in a string literal, resolved the way the runtime would. */
function unescape(match, sequence) {
  if (sequence === "n") return "\n";
  if (sequence === "r") return "\r";
  if (sequence === "t") return "\t";
  if (sequence === "\\") return "\\";
  if (sequence === '"') return '"';
  if (sequence === "'") return "'";
  if (sequence === "`") return "`";
  if (sequence === "$") return "$";
  if (sequence.startsWith("x")) return String.fromCodePoint(Number.parseInt(sequence.slice(1), 16));
  if (sequence.startsWith("u{")) return String.fromCodePoint(Number.parseInt(sequence.slice(2, -1), 16));
  if (sequence.startsWith("u")) return String.fromCodePoint(Number.parseInt(sequence.slice(1), 16));
  return sequence;
}

/** The parameter names a helper declares, in order, with a default peeled off and a destructuring named by its text. */
function parametersOf(node) {
  const list = node.childForFieldName("parameters")?.namedChildren ?? [];
  return list.map((parameter) => {
    if (parameter.type === "identifier") return { name: parameter.text, type: "identifier" };
    if (parameter.type === "assignment_pattern")
      return { name: parameter.childForFieldName("left")?.text ?? parameter.text, type: "identifier" };
    return { name: parameter.text, type: parameter.type };
  });
}

/**
 * Does this helper actually FOLD `\r\n` to `\n`, rather than merely noticing it?
 *
 * The distinction is load-bearing: `source.includes("\r\n") ? ... : ...` picks a line ending to RESTORE and folds
 * nothing, while `source.split("\r\n").join("\n")` is what makes a needle written with `\n` match a CRLF file. A
 * reading that accepted the mention called every helper that restores line endings a folding one, and excused the four
 * needles that land only after folding with the very code that would stop them landing.
 */
function foldsLineEndings(body) {
  for (const call of body.descendantsOfType("call_expression")) {
    const callee = call.childForFieldName("function")?.text ?? "";
    const args = call.childForFieldName("arguments")?.namedChildren ?? [];
    if (callee.endsWith(".split") && isLineBreakPattern(args[0] ?? null) && joinsOnNewline(call)) return true;
    if (/[.]replace(?:All)?$/u.test(callee) && isLineBreakPattern(args[0] ?? null) && isNewlineLiteral(args[1] ?? null))
      return true;
  }
  return false;
}

/** `"\n"`: the half a fold writes back. */
const isNewlineLiteral = (node) => node?.type === "string" && node.text.slice(1, -1).replaceAll("\\n", "\n") === "\n";

/** `"\r\n"`: the half a fold splits on when the file's endings are already known. */
const isLineBreakLiteral = (node) =>
  node?.type === "string" && node.text.slice(1, -1).replaceAll("\\r", "\r").replaceAll("\\n", "\n") === "\r\n";

/** `/\r\n/` or `/\r?\n/`: the pattern half of the same fold. */
const isLineBreakPattern = (node) =>
  isLineBreakLiteral(node) || (node?.type === "regex" && /^\/\\r\??\\n\/[a-z]*$/u.test(node.text));

/** Is this `split(...)` result the receiver of a `.join("\n")`? The second half of the fold. */
const joinsOnNewline = (call) => {
  const member = call.parent;
  if (member === null || member === undefined || member.type !== "member_expression") return false;
  if (member.childForFieldName("property")?.text !== "join") return false;
  const joinCall = member.parent;
  if (joinCall?.type !== "call_expression") return false;
  return isNewlineLiteral(joinCall.childForFieldName("arguments")?.namedChild(0) ?? null);
};

/**
 * One helper that splices: its parameter names, which parameters it reads a file through, which expressions make the
 * needle, and whether it folds line endings.
 *
 * The shape is read from CALLS, not from the text: a gate that mentions `"writeFileSync"` in a string - this one does,
 * four times - is not a helper that writes, and reading the text would have made every gate that spells the shape a
 * splice site of its own.
 */
function mutatorsIn(tree, file) {
  const mutators = [];
  const candidates = [
    ...tree.rootNode.descendantsOfType("function_declaration"),
    ...tree.rootNode.descendantsOfType("variable_declarator"),
  ];
  for (const node of candidates) {
    const fn = node.type === "function_declaration" ? node : node.childForFieldName("value");
    if (fn === null || !["function_declaration", "arrow_function", "function_expression"].includes(fn.type)) continue;
    const body = fn.childForFieldName("body");
    if (body === null) continue;
    const called = body
      .descendantsOfType("call_expression")
      .map((call) => call.childForFieldName("function")?.text ?? "");
    if (!called.some((name) => READS_A_FILE.test(name))) continue;
    if (!called.some((name) => WRITES_A_FILE.test(name))) continue;
    const buildsPattern = body
      .descendantsOfType("new_expression")
      .some((construct) => construct.childForFieldName("constructor")?.text === "RegExp");
    if (!called.some((name) => SUBSTITUTE_CALL.test(name)) && !buildsPattern) continue;
    const name =
      node.type === "function_declaration"
        ? node.childForFieldName("name")?.text
        : node.childForFieldName("name")?.text;
    if (name === undefined || name === null) continue;
    const parameters = parametersOf(fn);
    mutators.push({
      name,
      file,
      line: node.startPosition.row + 1,
      parameters,
      needleExpressions: needleExpressionsIn(body, pairVariablesIn(body)),
      pairParameters: pairParametersIn(body),
      // `text.split(from).join(to)` edits every occurrence; `text.replace(from, to)` edits the first.
      pairsEveryMatch: body.text.includes(".split("),
      callbackParameters: callbackParametersIn(body),
      foldsLineEndings: foldsLineEndings(body),
      copySource: copySourceIn(body),
      returnsItsSplice: /return\s*\{/u.test(body.text),
    });
  }
  return [...mutators, ...delegatesOf(tree, mutators)];
}

/** The identifier tokens a text is written from, so `[[from, to]]` forwards the parameter `[from, to]`. */
const identifiersOf = (text) => text.match(/[A-Za-z_$][\w$]*/gu) ?? [];

/** How many array literals a text opens with: one edit is `[a, b]`, a list of edits is `[[a, b]]`. */
const nestingOf = (text) => text.replace(/^\s*/u, "").match(/^\[+/u)?.[0].length ?? 0;

/**
 * Helpers that only forward to a splice: `mutated(source, name, [from, to]) { return mutatedMany(source, name, [[from,
 * to]]); }`. Their call sites are the ones a case actually writes, so a reading that stopped at `mutatedMany` would
 * measure the definition's parameters against the file and never the call that injects anything. Only a positional
 * forward is followed - the alias hands the splice its arguments in the splice's own order - because any other relation
 * would need this reader to reason about the arguments instead of the shape.
 */
function delegatesOf(tree, mutators) {
  const aliases = [];
  for (const node of tree.rootNode.descendantsOfType("function_declaration")) {
    const name = node.childForFieldName("name")?.text ?? null;
    const body = node.childForFieldName("body");
    if (name === null || body === null) continue;
    if (mutators.some((mutator) => mutator.name === name)) continue;
    const parameters = parametersOf(node);
    const names = parameters.map((parameter) => parameter.name);
    for (const call of body.descendantsOfType("call_expression")) {
      const callee = call.childForFieldName("function")?.text ?? "";
      const target = mutators.find((mutator) => mutator.name === callee);
      if (target === undefined) continue;
      const args = (call.childForFieldName("arguments")?.namedChildren ?? []).map((argument) => argument.text);
      if (args.length !== names.length) continue;
      const consistent = args.every((text, index) => identifiersOf(text).join() === identifiersOf(names[index]).join());
      if (!consistent) continue;
      // `mutated(source, name, [from, to])` forwards `[[from, to]]`: the edit it hands on is wrapped one level deeper
      // than the argument its own callers write, so the call site's array IS one edit rather than a list of them.
      const wrapped = new Set(
        args
          .map((text, index) => ({ index, extra: nestingOf(text) - nestingOf(names[index]) }))
          .filter((entry) => entry.extra > 0)
          .map((entry) => target.parameters[entry.index]?.name)
          .filter((parameter) => parameter !== undefined),
      );
      aliases.push({ ...target, name, line: node.startPosition.row + 1, wrappedParameters: wrapped });
      break;
    }
  }
  return aliases;
}

/**
 * The expressions in a helper's body that ARE the needle, each with the KIND of call it feeds, because a substitution
 * that edits every match cannot be ambiguous while one that edits the first can.
 */
function needleExpressionsIn(body, pairVariables = new Set()) {
  const found = new Map();
  const add = (node, kind) => {
    if (node.type === "identifier" && pairVariables.has(node.text)) return;
    if (!found.has(node.text)) found.set(node.text, { node, kind });
  };
  for (const call of body.descendantsOfType("call_expression")) {
    const callee = call.childForFieldName("function")?.text ?? "";
    if (!NEEDLE_TAKING.test(callee)) continue;
    const first = call.childForFieldName("arguments")?.namedChild(0);
    if (first === undefined || first === null) continue;
    // `"\n"` and `"\r\n"` are the line endings a helper folds or probes for, never a length of product text: counting
    // them would report a finding about the helper's own repair.
    if (isLineEndingLiteral(first)) continue;
    add(first, kindOf(callee));
  }
  for (const construct of body.descendantsOfType("new_expression")) {
    if (construct.childForFieldName("constructor")?.text !== "RegExp") continue;
    // Only a pattern built IN the call that uses it is a separate needle: one a `const` holds arrives through the name
    // that `replace` is given, and reading it twice would measure the same text as a pattern and as its source string.
    const parent = construct.parent;
    const usedDirectly =
      parent?.type === "arguments" ||
      (parent?.type === "member_expression" && ["test", "exec"].includes(parent.childForFieldName("property")?.text));
    if (!usedDirectly) continue;
    const first = construct.childForFieldName("arguments")?.namedChild(0);
    if (first !== undefined && first !== null) add(first, "pattern");
  }
  return [...found.values()];
}

/** Which substitution a needle feeds: `replaceAll` and `split().join()` edit every match, `replace` only the first. */
function kindOf(callee) {
  if (callee.endsWith(".replaceAll")) return "replaceAll";
  if (callee.endsWith(".split")) return "split";
  if (callee.endsWith(".replace")) return "replace";
  return "probe";
}

/** Does this needle, through this kind of call, edit every occurrence? A `g` pattern does; a probe does not care. */
function editsEveryMatch(kind, needle) {
  if (kind !== "replace" && kind !== "pattern") return true;
  return typeof needle === "object" && needle.flags.includes("g");
}

/** `"\n"` / `"\r\n"`: the two strings a line-ending fold splits on, and never a length of product text. */
const isLineEndingLiteral = (node) =>
  node.type === "string" &&
  ["\n", "\r\n"].includes(node.text.slice(1, -1).replaceAll("\\r", "\r").replaceAll("\\n", "\n"));

/** `for (const [from, to] of edits)`: the parameter whose elements are the edits, and the two names bound per edit. */
function pairParametersIn(body) {
  const names = new Set();
  for (const loop of body.descendantsOfType("for_in_statement")) {
    const right = loop.childForFieldName("right");
    if (right === null || right.type !== "identifier") continue;
    if (patternOf(loop) !== null) names.add(right.text);
  }
  return names;
}

/** The two names a `for (const [from, to] of edits)` binds: those are the needle and its replacement, not needles of
 * their own, so a reading that also measured them would name `from` as an unresolvable text. */
function pairVariablesIn(body) {
  const names = new Set();
  for (const loop of body.descendantsOfType("for_in_statement")) {
    const pattern = patternOf(loop);
    if (pattern === null) continue;
    for (const binding of pattern.namedChildren) names.add(binding.text);
  }
  return names;
}

/** The array pattern a `for (... of ...)` binds, whether it is written directly or through a `const` declarator. */
function patternOf(loop) {
  const left = loop.childForFieldName("left") ?? loop.namedChild(0);
  if (left === null) return null;
  if (left.type === "array_pattern") return left;
  const declarator = left.descendantsOfType("variable_declarator").at(0);
  const name = declarator?.childForFieldName("name") ?? null;
  return name !== null && name.type === "array_pattern" ? name : null;
}

/** A parameter the helper CALLS: the `replace` callback of `rewrite(root, path, replace)`, whose needles live at the
 * call site instead of in the helper. */
function callbackParametersIn(body) {
  const names = new Set();
  for (const call of body.descendantsOfType("call_expression")) {
    const callee = call.childForFieldName("function");
    if (callee !== null && callee.type === "identifier") names.add(callee.text);
  }
  return names;
}

/** The expression a helper copies INTO its fixture, when the file it edits is a copy rather than the path it is given. */
function copySourceIn(body) {
  for (const call of body.descendantsOfType("call_expression")) {
    const callee = call.childForFieldName("function")?.text ?? "";
    if (!COPIES_A_FILE.test(callee)) continue;
    const first = call.childForFieldName("arguments")?.namedChild(0);
    if (first !== undefined && first !== null) return first;
  }
  return null;
}

/** How many times `needle` occurs in `text`, as a literal or as a pattern. */
function occurrencesIn(text, needle) {
  if (typeof needle === "string") return needle.length === 0 ? 0 : text.split(needle).length - 1;
  let pattern;
  try {
    pattern = new RegExp(needle.regex, needle.flags.includes("g") ? needle.flags : `${needle.flags}g`);
  } catch {
    return -1;
  }
  return [...text.matchAll(pattern)].length;
}

/** The needles a callback arrow builds, one per substitution it makes - the `rewrite(root, path, (text) => ...)` shape. */
function needlesOfCallback(node) {
  if (node === null || node === undefined) return null;
  const body = node.type === "arrow_function" ? node.childForFieldName("body") : node;
  if (body === null) return null;
  const needles = needleExpressionsIn(body);
  return needles.length > 0 ? needles : null;
}

/** Two needles are the same text when they are the same string, or the same pattern with the same flags. */
const sameNeedle = (left, right) =>
  typeof left === "string" && typeof right === "string"
    ? left === right
    : typeof left === "object" && typeof right === "object"
      ? left.regex === right.regex && left.flags === right.flags
      : false;

/**
 * Every tree a reading needs: the suites, and the one module each of their named imports comes from, parsed up front so
 * the resolution below is a plain lookup instead of a promise every evaluator would have to await.
 */
async function loadTrees({ root, files }) {
  const trees = new Map();
  for (const file of files) {
    const absolute = join(root, file);
    if (!existsSync(absolute)) continue;
    const source = readFileSync(absolute, "utf8");
    // A suite that never reads a file and writes one back cannot hold a splice, and parsing it costs more than reading
    // it: the shape is filtered on the text first, so the walk costs a read per suite rather than a parse.
    if (!source.includes("readFileSync") || !source.includes("writeFileSync")) continue;
    trees.set(file, await parseJavaScript(source, file));
  }
  const imported = new Set();
  for (const [file, tree] of trees) {
    for (const statement of tree.rootNode.descendantsOfType("import_statement")) {
      const source = statement.childForFieldName("source");
      if (source === null) continue;
      const path = normalize(join(dirname(file), source.text.slice(1, -1)));
      if (trees.has(path) || imported.has(path)) continue;
      imported.add(path);
    }
  }
  for (const path of imported) {
    const absolute = join(root, path);
    if (!existsSync(absolute)) continue;
    trees.set(path, await parseJavaScript(readFileSync(absolute, "utf8"), path));
  }
  return trees;
}

/**
 * The splice sites one helper is called at, with the target file and the needles this reader could resolve.
 *
 * A site whose target or needle needs a value this reader cannot compute is returned with `unresolved` naming what it
 * needed, so the gate prints it rather than dropping it: a population that shrinks silently reads green while checking
 * less.
 */
function sitesOf(tree, mutator, context) {
  const sites = [];
  const calls = tree.rootNode.descendantsOfType("call_expression").filter((call) => {
    const callee = call.childForFieldName("function");
    return callee !== null && callee.text === mutator.name;
  });
  for (const call of calls) {
    const line = call.startPosition.row + 1;
    const args = call.childForFieldName("arguments")?.namedChildren ?? [];
    const bindings = new Map();
    mutator.parameters.forEach((parameter, index) => {
      if (args[index] !== undefined) bindings.set(parameter.name, { node: args[index], context });
    });
    // The needle expressions are the HELPER's body, so they resolve in the helper's own module even when the helper is
    // imported; the arguments they bind resolve where the case wrote them. A binding therefore carries its context.
    const body = mutator.module ?? context;

    const target = resolveTarget(args, mutator, context);
    const needles = [];
    const unresolved = [];
    const see = (value, kind) => {
      if (!value.ok) {
        unresolved.push(value.reason);
        return;
      }
      const duplicate = needles.some((needle) => sameNeedle(needle.value, value.value));
      if (!duplicate) needles.push({ value: value.value, kind });
    };
    for (const expression of mutator.needleExpressions) see(evaluate(expression.node, body, bindings), expression.kind);
    for (const [name, binding] of bindings) {
      if (!mutator.pairParameters.has(name)) continue;
      const edits = evaluate(binding.node, binding.context, new Map());
      if (!edits.ok) {
        unresolved.push(edits.reason);
        continue;
      }
      // A helper that wraps the edit it forwards (`mutated`) is handed ONE pair where `mutatedMany` is handed a list.
      const list = wrappedPair(mutator, name, edits.value) ? [edits.value] : edits.value;
      for (const edit of list) {
        if (!Array.isArray(edit) || edit.length === 0) continue;
        see({ ok: true, value: edit[0] }, mutator.pairsEveryMatch ? "replaceAll" : "replace");
      }
    }
    for (const [name, binding] of bindings) {
      if (!mutator.callbackParameters.has(name)) continue;
      const callbackNeedles = needlesOfCallback(binding.node);
      if (callbackNeedles === null) {
        unresolved.push(`the callback \`${name}\` makes no substitution this reader can see`);
        continue;
      }
      for (const expression of callbackNeedles)
        see(evaluate(expression.node, binding.context, new Map()), expression.kind);
    }

    sites.push({
      file: mutator.file,
      line,
      helper: mutator.name,
      helperLine: mutator.line,
      foldsLineEndings: mutator.foldsLineEndings,
      target,
      needles,
      unresolved: [...new Set(unresolved)],
    });
  }
  return sites;
}

/**
 * Is this binding the ONE edit a wrapping helper was handed? `mutated(source, name, [from, to])` takes a single pair
 * where `mutatedMany` takes a list, so the same argument shape means two different things at the two call sites.
 */
const wrappedPair = (mutator, name, value) =>
  (mutator.wrappedParameters?.has(name) ?? false) &&
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === "string";

/** The file a site's fixture is a copy of: an argument that names one, or the path a helper copies from. */
function resolveTarget(args, mutator, context) {
  const asRepositoryPath = (value) => {
    if (typeof value !== "string" || value.length === 0) return null;
    const path = isAbsolute(value) ? normalize(relative(context.root, value)) : normalize(value);
    if (path.startsWith("..")) return null;
    return existsSync(join(context.root, path)) ? path : null;
  };
  for (const argument of args) {
    const value = evaluate(argument, context, new Map());
    if (!value.ok) continue;
    const path = asRepositoryPath(value.value);
    if (path !== null) return { ok: true, path };
  }
  if (mutator.copySource !== null) {
    const value = evaluate(mutator.copySource, context, new Map());
    if (value.ok) {
      const path = asRepositoryPath(value.value);
      if (path !== null) return { ok: true, path };
    }
  }
  return {
    ok: false,
    reason: mutator.returnsItsSplice
      ? "the helper returns its own splice method, whose call sites this reader does not follow"
      : "no argument names a file of this repository",
  };
}

/**
 * Splice helpers a suite IMPORTS rather than defines: `tools/lib/fixture-splice.mjs` is the one authored copy, and every
 * suite that calls it must still be measured against the file it edits. The imported name is what the call sites use,
 * and the module's own parameters line up with those call sites because the helper is called with the arguments it
 * declares - which is why a suite cannot satisfy this reading by wrapping the helper in a different signature.
 */
function importedMutators(context, tree) {
  const imported = [];
  for (const [local, binding] of context.scope.imports) {
    const path = normalize(join(dirname(context.file), binding.specifier));
    const moduleTree = context.trees.get(path);
    if (moduleTree === undefined) continue;
    const module = { ...context, file: path, scope: moduleScope(moduleTree), importCache: new Map() };
    for (const mutator of mutatorsIn(moduleTree, path))
      if (mutator.name === binding.imported) imported.push({ ...mutator, name: local, file: context.file, module });
  }
  return imported;
}

/** The reading: every splice site, what it measures, and the findings a dead one is. */
export async function auditFixtureSplices({ root = REPOSITORY_ROOT } = {}) {
  const files = suiteFiles({ root });
  const trees = await loadTrees({ root, files });
  const examined = [];
  const findings = [];
  const notMeasured = [];
  let mutators = 0;
  let folded = 0;
  let ambiguous = 0;

  for (const file of files) {
    const tree = trees.get(file);
    if (tree === undefined) continue;
    const source = readFileSync(join(root, file), "utf8");
    if (!source.includes("readFileSync") || !source.includes("writeFileSync")) continue;
    const context = { root, file, scope: moduleScope(tree), importCache: new Map(), trees };
    for (const mutator of [...mutatorsIn(tree, file), ...importedMutators(context, tree)]) {
      mutators += 1;
      for (const site of sitesOf(tree, mutator, context)) {
        if (!site.target.ok) {
          notMeasured.push({ ...site, reason: site.target.reason });
          continue;
        }
        if (site.needles.length === 0) {
          notMeasured.push({ ...site, reason: site.unresolved[0] ?? "no needle expression was found in the helper" });
          continue;
        }
        const bytes = readFileSync(join(root, site.target.path), "utf8");
        const foldedBytes = bytes.split("\r\n").join("\n");
        for (const record of site.needles) {
          const needle = record.value;
          const raw = occurrencesIn(bytes, needle);
          const normalised = occurrencesIn(foldedBytes, needle);
          examined.push({ ...site, needle, kind: record.kind, raw, normalised, target: site.target.path });
          if (raw === -1 || normalised === -1) {
            notMeasured.push({ ...site, reason: "the pattern is not a regular expression this reader can run" });
            continue;
          }
          if (normalised === 0) {
            findings.push({ code: "splice_needle_absent", file, line: site.line, needle, target: site.target.path });
            continue;
          }
          if (raw === 0) {
            if (site.foldsLineEndings) folded += 1;
            else
              findings.push({ code: "splice_needle_fragile", file, line: site.line, needle, target: site.target.path });
            continue;
          }
          // A needle that occurs more than once still LANDS: the substitution edits the first match, so the case is
          // live and its subject is merely implicit. Counted and printed rather than failed, because a dead splice is
          // the defect this gate owns and this is not one.
          if (raw > 1 && !editsEveryMatch(record.kind, needle)) ambiguous += 1;
        }
      }
    }
  }

  return {
    status: examined.length === 0 ? "blocked" : findings.length === 0 ? "passed" : "failed",
    population: files.length,
    examined: examined.length,
    sites: new Set(examined.map((entry) => `${entry.file}:${String(entry.line)}`)).size,
    mutators,
    folded,
    ambiguous,
    findings,
    notMeasured,
    detail: examined,
  };
}

const describeNeedle = (needle) =>
  typeof needle === "string"
    ? `${JSON.stringify(needle).slice(0, 120)}${needle.includes("\n") ? " (spans lines)" : ""}`
    : `/${needle.regex}/${needle.flags}`;

/** The verdict line, and one line per site so a reader sees what was measured rather than a count alone. */
export function report(reading, { out = process.stdout } = {}) {
  for (const entry of reading.detail) {
    out.write(
      `  ${entry.file}:${String(entry.line)} ${entry.helper} -> ${entry.target} ` +
        `${describeNeedle(entry.needle)} raw ${String(entry.raw)} · normalised ${String(entry.normalised)}\n`,
    );
  }
  for (const entry of reading.notMeasured) {
    out.write(`  not_measured: ${entry.file}:${String(entry.line)} ${entry.helper} - ${entry.reason}\n`);
  }
  for (const finding of reading.findings) {
    out.write(
      `${finding.code}: ${finding.file}:${String(finding.line)} ` +
        `${describeNeedle(finding.needle)} in ${finding.target}` +
        `${finding.raw === undefined ? "" : ` (occurs ${String(finding.raw)} time(s))`}\n`,
    );
  }
  out.write(
    `fixture splices: suites ${String(reading.population)} · helpers ${String(reading.mutators)} · ` +
      `sites ${String(reading.sites)} · needles examined ${String(reading.examined)} · ` +
      `landed only after folding \\r\\n ${String(reading.folded)} · ambiguous ${String(reading.ambiguous)} · ` +
      `not measured ${String(reading.notMeasured.length)} · findings ${String(reading.findings.length)} · ` +
      `${reading.status}\n`,
  );
  return reading.status;
}

const EXIT_STATUS = Object.freeze({ passed: 0, failed: 1, blocked: 2 });

async function main(argv) {
  const rootIndex = argv.indexOf("--root");
  const root = rootIndex < 0 ? REPOSITORY_ROOT : resolve(argv[rootIndex + 1] ?? "");
  const reading = await auditFixtureSplices({ root });
  const status = report(reading);
  // A SELF-VERIFICATION REPORT IS THE GATE'S OWN FALSIFIER SIGNATURE, and without one `check-harness-conformance` cannot tell
  // this gate's default run from a script that prints a line and exits zero: `falsifier_signature_missing`. Each check names a
  // property this reader holds, so a reader that stops holding it fails here rather than printing a smaller number.
  process.stdout.write(
    `${JSON.stringify({
      gate: "check-fixture-splices-are-live",
      status,
      examined: reading.examined,
      checks: [
        {
          id: "every site this reader could not measure names its reason",
          status: reading.notMeasured.every(
            (entry) =>
              typeof entry.reason === "string" && entry.reason.trim().length > 0 && Number.isInteger(entry.line),
          )
            ? "passed"
            : "failed",
          detail: `${String(reading.sites)} site(s) walked, ${String(reading.notMeasured.length)} printed as not_measured rather than dropped`,
        },
        {
          id: "every finding names the file, the line and the needle",
          status: reading.findings.every(
            (finding) =>
              typeof finding.file === "string" && Number.isInteger(finding.line) && finding.needle !== undefined,
          )
            ? "passed"
            : "failed",
          detail: `${String(reading.findings.length)} finding(s), ${String(reading.folded)} needle(s) landing only after \\r\\n folding, ${String(reading.ambiguous)} matching more than once`,
        },
      ],
      findings: reading.findings.map((finding) => finding.code),
    })}\n`,
  );
  if (status === "passed" && argv.includes("--json")) process.stdout.write(`${JSON.stringify(reading, null, 2)}\n`);
  return EXIT_STATUS[status];
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
