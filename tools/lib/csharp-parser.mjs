/**
 * The C# parsing seam the static gates share.
 *
 * A gate that reads C# method bodies by brace depth cannot see a `}` inside `@"..."`, `$"..."` or `'{'`: the depth
 * closes early, the body it hands back ends at the string, and every ceiling written below that line is invisible - a
 * producer with a `.Take(32)` reports as unbounded. The extraction seams below read the pinned `tree-sitter-c-sharp`
 * grammar instead of counting characters, so a string or a character literal is one leaf and nothing else.
 *
 * THE GRAMMAR LOADS ONCE AT IMPORT, and the seams are synchronous on purpose: the gates that call them assemble one
 * report in a single pass and memoise their method index per source list, so an async seam would make every one of those
 * callers async - a change to the shape a report is assembled in, paid to avoid one wasm load per process.
 * `createCsharpParser` keeps its name and stays `await`-compatible for the gates that already call it that way.
 */
import { createRequire } from "node:module";
import { Language, Parser } from "web-tree-sitter";

const require = createRequire(import.meta.url);

await Parser.init();
const csharpLanguage = await Language.load(require.resolve("@vscode/tree-sitter-wasm/wasm/tree-sitter-c-sharp.wasm"));

/** A parser for the pinned `tree-sitter-c-sharp` grammar. */
export function createCsharpParser() {
  const parser = new Parser();
  parser.setLanguage(csharpLanguage);
  return parser;
}

/**
 * The parser the extraction seams below share, created on first use.
 *
 * One instance rather than one per call, because a caller asks the same question hundreds of times in a pass (every
 * family, every delegating overload) and a fresh parser each time pays the wasm instance setup and releases nothing.
 */
let extractionParser = null;

function extraction() {
  extractionParser ??= createCsharpParser();
  return extractionParser;
}

/** Every named node at or under `node`, in source order. */
function walkNamed(node, visit) {
  visit(node);
  for (const child of node.namedChildren) walkNamed(child, visit);
}

/** The keywords C# allows in front of a parameter's type, which are not part of it. */
const PARAMETER_MODIFIERS = new Set(["params", "ref", "out", "in", "this", "scoped"]);

/**
 * Every parameter of `list`, in declaration order, as the type text written beside its name.
 *
 * The split is over the grammar's own comma tokens rather than over the parameter node, because `params string[] rest`
 * is not a `parameter` node: the grammar writes it as its keyword, its type and its name side by side in the list. A
 * reader that only collected `parameter` nodes dropped it - and since a caller binds forwarded arguments by POSITION,
 * dropping a parameter silently moves every later one.
 */
function parametersOf(source, list) {
  if (list === null) return [];
  const groups = [];
  let group = [];
  for (const child of list.children) {
    if (child.type === "(" || child.type === ")") continue;
    if (child.type === ",") {
      groups.push(group);
      group = [];
      continue;
    }
    group.push(child);
  }
  if (group.length > 0) groups.push(group);

  const parameters = [];
  for (const parts of groups) {
    const [only] = parts;
    if (parts.length === 1 && only.type === "parameter") {
      const type = only.childForFieldName("type");
      const name = only.childForFieldName("name");
      parameters.push({
        type: type === null ? "" : source.slice(type.startIndex, type.endIndex),
        name: name === null ? "" : source.slice(name.startIndex, name.endIndex),
      });
      continue;
    }
    const name = parts.findLast((child) => child.type === "identifier") ?? null;
    const head = parts.find((child) => child.type !== "attribute_list" && !PARAMETER_MODIFIERS.has(child.type));
    parameters.push({
      type: head === undefined || name === null ? "" : source.slice(head.startIndex, name.startIndex).trim(),
      name: name === null ? "" : source.slice(name.startIndex, name.endIndex),
    });
  }
  return parameters;
}

/**
 * Every method declaration in `source` that HAS a body, in source order.
 *
 * A local function is a method here too: C# lets one carry a body outside a class, and a caller reading a fragment (one
 * method, or the bare statements a fixture writes) gets the same entry a class member would produce.
 *
 * `returnType` is the declared type as written, so `IReadOnlyList<T>` and `IReadOnlyList<T>?` are told apart by the
 * caller rather than collapsed here, and `parameters` keeps each parameter's own type text (`int`, `List<T>`, `string[]`).
 *
 * `text` is the declaration's own source: from its first modifier - or its return type when it has none - through the
 * closing `}` of a block body or the `;` of an expression body. Attributes and the leading indentation sit outside it,
 * because a caller that reads a body reads the method, not its annotation. A declaration with no body (an interface or
 * abstract member) is absent: it states no lines, so it reads as no method rather than as an empty one.
 */
export function csharpMethods(source) {
  const tree = extraction().parse(source);
  const methods = [];
  try {
    walkNamed(tree.rootNode, (node) => {
      if (node.type !== "method_declaration" && node.type !== "local_function_statement") return;
      const name = node.childForFieldName("name");
      const returnType = node.childForFieldName("returns") ?? node.childForFieldName("type");
      const body = node.childForFieldName("body");
      if (name === null || returnType === null || body === null) return;
      const modifiers = node.children.filter((child) => child.type === "modifier");
      methods.push({
        name: source.slice(name.startIndex, name.endIndex),
        returnType: source.slice(returnType.startIndex, returnType.endIndex),
        parameters: parametersOf(source, node.childForFieldName("parameters")),
        text: source.slice((modifiers[0] ?? returnType).startIndex, node.endIndex),
      });
    });
  } finally {
    tree.delete();
  }
  return methods;
}

/**
 * The number of entries a returned collection literal states, or null when the expression is not one.
 *
 * A creation expression with an `initializer_expression` publishes one entry per element of that initializer, whatever
 * the creation spelling is (`new[] { a }`, `new X[] { a }`, `new List<X> { a }`, `new X { A = 1 }`), so the test is the
 * initializer itself rather than a list of creation kinds - the list is what missed `new[] { target }`, whose node is
 * `implicit_array_creation_expression`.
 */
function initializerElements(expression) {
  if (expression === null) return null;
  const initializer = expression.namedChildren.find((child) => child.type === "initializer_expression");
  return initializer === undefined ? null : initializer.namedChildren.length;
}

/**
 * Every `return` statement in `text`, in source order.
 *
 * `text` may be a whole file, one method, or the bare statement list a caller assembles in a fixture: the grammar reads
 * a fragment as global statements, so a body reader can ask its own slice what it returns without re-deriving the slice.
 *
 * `expression` is null for a bare `return;`. `initializerElements` is the size of a returned collection literal and null
 * for every other expression, because "returns a list of two" and "returns a list of unknown length" are different
 * findings to a caller bounding a published array.
 */
export function csharpReturnStatements(text) {
  const tree = extraction().parse(text);
  const statements = [];
  try {
    walkNamed(tree.rootNode, (node) => {
      if (node.type !== "return_statement") return;
      const expression = node.namedChildren.at(-1) ?? null;
      statements.push({
        expression: expression === null ? null : text.slice(expression.startIndex, expression.endIndex),
        initializerElements: initializerElements(expression),
      });
    });
  } finally {
    tree.delete();
  }
  return statements;
}
