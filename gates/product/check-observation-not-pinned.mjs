#!/usr/bin/env node
// red-proof: inject a row pinned into the static projection -> `observation_row_pinned`; the case is in the gate's own test file, which pins and then clears it
/**
 * The gate for "an observation contract that pins a VARIABLE engine fact to a constant, or a row that reduces a rich
 * object to a category" - the defect family one wrong `"const"` belongs to.
 *
 * WHY (measured 2026-11-30). `protocol/bridge-v1.schema.json`'s `$defs.treeChopSourceTarget` declared
 * `"health": {"const": 1}`, `"stump": {"const": false}`, `"moss": {"const": false}` and `"tapped": {"const": false}`
 * while its own producer publishes `tree.health.Value`, `tree.stump.Value`, `tree.hasMoss.Value` and
 * `tree.tapped.Value`. A player asked about 「那棵长了青苔的树」 and no channel could answer: the tree families pinned
 * moss to false, and the one row a rectangle read answers with (`tileAreaRow`) published `occupantKind: tree` - a
 * CATEGORY - and no tree fact at all. Every layer was green: the schema validated, the Mod's records matched, the
 * renderer printed a word for every field it had. Nothing asked whether the contract could ever say the second thing.
 *
 * THE POPULATION IS THE WIRE'S OWN DECLARATIONS, never a list here:
 *   row types  `$defs.snapshot.properties` - every family whose items are a `$ref` - plus `$defs.tileAreaResult`'s own
 *              `rows` item. A row type added to the observation joins both rules without an edit here.
 *   consts     every `"const"` on a field of one of those row types.
 *   producer   the `Bridge<RowType>` record `integrations/stardew/src/Core/Models/BridgeProtocolModels.cs` declares,
 *              and every `new Bridge<RowType>(` site under `integrations/stardew/**`, so the arguments are the Mod's own
 *              statement of which engine properties a row carries.
 *
 * RULE ONE - a `"const"` is a statement about every row the family lists, so it passes only when the producer cannot
 * put another value there. Two machine-checked sources clear it:
 *   literal    every construction passes a literal equal to the const (`"(O)710"`, `true`, `1`): the record has no
 *              other value to publish.
 *   predicate  the producer constrains the engine property to the const - an `==` against it, a truthiness test in a
 *              `where` conjunct (pins true), or a truthiness test whose body drops the row (pins false). Read out of
 *              the discovery method AND the helpers it calls, because `treeChopSourceTargets`' `stump`/`tapped` pins
 *              live in `TreeChopSourceExclusion`, not in the loop that publishes the rows.
 * Comments are stripped before the predicate half is read: prose that argues a field is constant is a claim, not an
 * enforcement, and a gate that counted it would clear every const whose author wrote a confident paragraph.
 *
 * RULE TWO - the same class one layer up: a row type that NAMES an object through a category must still be able to say
 * something about it. The classifier is derived by shape, not named: a C# method whose body answers in one closed
 * vocabulary from a switch over engine types (`TileOccupancy.Of`) is one, and every row field fed by it is a category
 * field. For each class such a field can name, the gate takes that class's FACT UNIVERSE - every engine property the
 * Mod reads for it in ANY record construction - and requires each fact to be carried by a non-`const` field of a row
 * type that names the same class. A class whose universe is empty, and a row type whose producer is not in the tree,
 * are printed as `not_measured:<reason>` rather than passed: a zero this gate could not examine is not a zero it found.
 *
 * Usage:
 *   node gates/product/check-observation-not-pinned.mjs              # exit 1 on a violation, 2 on no population
 *   node gates/product/check-observation-not-pinned.mjs --json       # every const and verdict, machine-readable
 *   node gates/product/check-observation-not-pinned.mjs --root <dir> # the gate's own fixture (a copied tree)
 *
 * red-proof: inject  restoring `"health": {"const": 1}` in a copied tree -> exit 1,
 *            `observation_fact_pinned_to_a_constant:treeChopSourceTargets:health` (check-observation-not-pinned.test.mjs)
 * red-proof: inject  deleting the five `tree*` fields from `$defs.tileAreaRow` in a copied tree -> exit 1,
 *            `observation_row_reduces_an_object_to_a_category:tileAreaRow:Tree:hasMoss` and its `stump`/`tapped`
 *            siblings (the same suite) - the shipped defect, replayed
 * red-proof: inject  passing `tree.hasMoss.Value` where the producer passes the literal -> the const is no longer
 *            enforced by any predicate or literal, and the same code names the field (the same suite)
 */

// source-invariant: no compiler relates a wire schema's `"const"` to the C# record construction that fills the row, nor
//   a row's category field to the object facts its sibling rows publish - both claims live in files no type system joins,
//   so they are read here from the schema's own declarations and the Mod's own `Bridge*` records and predicates.
// source-expiry: when the wire schema and the Mod's records are generated from one declaration (the const would then be
//   checked by the generator), or when `occupantKind` is replaced by typed per-object row families.

export const gateDeclaration = {
  id: "check-observation-not-pinned",
  domain: "product",
  tier: "l0",
  kind: "totality",
};

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const SCHEMA_PATH = "protocol/bridge-v1.schema.json";
const MOD_ROOT = "integrations/stardew";
/** Directories under the Mod that hold no producer: build output, the Mod's own tests, and a separate project. */
const NOT_PRODUCERS = new Set(["bin", "obj", "tests", "action-development", "node_modules"]);

const simpleType = (type) => type.replace(/\?/gu, "").split(".").pop() ?? type;
const camel = (name) => name.charAt(0).toLowerCase() + name.slice(1);
const upperCamel = (name) => name.charAt(0).toUpperCase() + name.slice(1);
const lineAt = (source, index) => source.slice(0, index).split("\n").length;
const escaping = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const numeric = (text) => Number(text.replace(/f$/u, ""));

/**
 * A C# source with its comments blanked and its line count kept.
 *
 * THE PREDICATE HALF MUST NOT READ PROSE. `farmhandtargetdiscovery.cs` argues at length that a felled tree "is never
 * mossy or tapped" and names `tapped.Value` while arguing; a pin read out of that sentence would clear a const the
 * producer does not enforce.
 */
function withoutComments(source) {
  let out = "";
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") {
        out += " ";
        index += 1;
      }
      continue;
    }
    if (char === "/" && next === "*") {
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        out += source[index] === "\n" ? "\n" : " ";
        index += 1;
      }
      out += "  ";
      index += 2;
      continue;
    }
    if (char === '"') {
      let end = index + 1;
      while (end < source.length && !(source[end] === '"' && source[end - 1] !== "\\")) end += 1;
      out += source.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/** The text between the bracket at `open` and its partner. */
function balanced(source, open) {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) {
      depth -= 1;
      if (depth === 0) return { text: source.slice(open + 1, index), end: index };
    }
  }
  return { text: "", end: source.length };
}

/** Split on the commas at depth zero. */
function topLevelCommas(text) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if ("([{<".includes(char)) depth += 1;
    if (")]}>".includes(char)) depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else current += char;
  }
  if (current.trim().length > 0) parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

/** Every `.cs` file under the Mod that is a producer, as `{ path, source, code }`. */
function producerSources(root) {
  const sources = [];
  const walk = (relative) => {
    for (const entry of readdirSync(join(root, relative))) {
      const path = join(relative, entry);
      const stat = statSync(join(root, path));
      if (stat.isDirectory()) {
        if (NOT_PRODUCERS.has(entry)) continue;
        walk(path);
      } else if (entry.endsWith(".cs")) {
        const source = readFileSync(join(root, path), "utf8");
        sources.push({ path: path.replace(/\\/gu, "/"), source, code: withoutComments(source) });
      }
    }
  };
  walk(MOD_ROOT);
  return sources;
}

/** The positional parameters of every `public sealed record Bridge*` the Mod declares, wherever it declares it. */
function protocolRecords(sources) {
  const records = new Map();
  for (const { code } of sources)
    for (const match of code.matchAll(/public sealed record (Bridge\w+)\s*\(/gu)) {
      const { text } = balanced(code, match.index + match[0].length - 1);
      records.set(
        match[1],
        topLevelCommas(text).map((parameter) => {
          const named = /^([A-Za-z_]\w*)\s*:/u.exec(parameter);
          const pieces = parameter.split(/\s+/u);
          return {
            name: named ? named[1] : (pieces[pieces.length - 1] ?? ""),
            type: simpleType(pieces.slice(0, -1).join(" ")),
          };
        }),
      );
    }
  return records;
}

/**
 * `varName -> simple engine type`, from the declarations a file carries.
 *
 * A nullable engine type keeps its `?` (`Tree? tree = ...`) and an `is Tree found` pattern names one too, so the
 * receiver of a `.Value` read resolves to the class whose fact it is.
 */
function declaredTypes(code) {
  const types = new Map();
  const patterns = [
    /([A-Z][\w.]*\??)\s+([a-z]\w*)\s*=\s*/gu,
    /\bis\s+([A-Z][\w.]*\??)\s+([a-z]\w*)\b/gu,
    /\bout\s+([A-Z][\w.]*\??)\s+([a-z]\w*)\b/gu,
    /foreach\s*\(\s*([A-Z][\w.]*\??)\s+([a-z]\w*)\s+in\b/gu,
    /\(\s*([A-Z][\w.]*\??)\s+([a-z]\w*)\s*\)/gu,
  ];
  for (const pattern of patterns)
    for (const match of code.matchAll(pattern)) {
      const type = simpleType(match[1]);
      if (["String", "Int32", "Boolean", "Single", "Double", "Vector2", "Dictionary"].includes(type)) continue;
      if (!types.has(match[2])) types.set(match[2], type);
    }
  return types;
}

/** `<receiver>.<property>.Value` - an engine field read through its net wrapper. */
const ENGINE_READ = /\b([a-z]\w*)\s*\??\.\s*([A-Za-z]\w*)\s*(?:\??\.\s*([A-Za-z]\w*)\s*)?\??\.\s*Value\b/gu;
const LITERAL = /^(-?\d+(?:\.\d+)?f?|true|false|"[^"]*")$/u;

/** A literal's own value, so `"(O)710"` compares equal to the const `(O)710`. */
function literalValue(text) {
  if (text.startsWith('"')) return text.slice(1, -1);
  if (text === "true") return true;
  if (text === "false") return false;
  return numeric(text);
}

/** The method a construction sits in: its signature line, its body and where that body begins. */
function enclosingMethod(code, index) {
  const lineEnd = code.indexOf("\n", index);
  const lines = code.slice(0, lineEnd < 0 ? code.length : lineEnd).split("\n");
  let start = -1;
  for (let cursor = lines.length - 1; cursor >= 0; cursor -= 1) {
    if (/^\s{0,8}(?:internal|private|public|protected)\s[^;=]*\s\w+\s*\([^;]*$/u.test(lines[cursor] ?? "")) {
      start = cursor;
      break;
    }
  }
  if (start < 0) return null;
  const signature = lines.slice(0, start).join("\n").length + (start > 0 ? 1 : 0);
  const open = code.indexOf("{", signature);
  if (open < 0) return null;
  // AN EXPRESSION BODY IS NOT A BLOCK: `ObjectKind(...) => a ? x : y;` would otherwise be read as the NEXT method's
  // body, and a classifier read from the wrong body is a class list nobody declared.
  const arrow = code.indexOf("=>", signature);
  if (arrow >= 0 && arrow < open) return null;
  let depth = 0;
  for (let cursor = open; cursor < code.length; cursor += 1) {
    if (code[cursor] === "{") depth += 1;
    else if (code[cursor] === "}") {
      depth -= 1;
      if (depth === 0)
        return {
          name: /\s(\w+)\s*\([^;]*$/u.exec(lines[start] ?? "")?.[1] ?? "",
          body: code.slice(open, cursor + 1),
          bodyStart: open,
        };
    }
  }
  return null;
}

/**
 * Every construction of one row type, with the field each argument feeds and the engine reads inside it.
 *
 * TWO SPELLINGS, ONE RECORD: `new BridgeX(...)` and the target-typed `BridgeX row = new(...)` the pet discovery uses.
 * A reader that only knew the first found no producer at all for the second and reported it unmeasured.
 */
function constructions(recordName, parameters, sources) {
  const sites = [];
  const openings = [
    new RegExp(`(?:new\\s+${recordName}|\\b${recordName}\\s+[A-Za-z_]\\w*\\s*=\\s*new)\\s*\\(`, "gu"),
    // An expression-bodied factory returning the record: `BridgeTileAreaCell CellOf(BridgeTileAreaRow row) => new(...)`.
    new RegExp(`\\b${recordName}\\s+[A-Za-z_]\\w*\\s*\\([^)]*\\)\\s*=>\\s*new\\s*\\(`, "gu"),
  ];
  for (const { path, code } of sources)
    for (const opening of openings)
      for (const match of code.matchAll(opening)) {
        const { text } = balanced(code, match.index + match[0].length - 1);
        const types = declaredTypes(code);
        const method = enclosingMethod(code, match.index + 1);
        const locals = new Map();
        for (const local of (method?.body ?? "").matchAll(
          /\b(?:string|var|int|float|double|bool|long|Vector2|[A-Z][\w.]+)\??\s+([a-z]\w*)\s*=\s*([^;]+);/gu,
        ))
          if (!locals.has(local[1])) locals.set(local[1], local[2].trim());
        const fields = topLevelCommas(text).map((arg, position) => {
          const named = /^([A-Za-z_]\w*)\s*:\s*([\s\S]*)$/u.exec(arg);
          let value = (named ? named[2] : arg).trim();
          // A local alias still names the same producer: `string occupantKind = TileOccupancy.Of(...)` then
          // `OccupantKind: occupantKind` is the classifier call, not a second spelling of the category.
          for (let depth = 0; depth < 8 && /^[a-z]\w*$/u.test(value) && locals.has(value); depth += 1)
            value = locals.get(value);
          const declared = parameters[position]?.name;
          const spelled = LITERAL.exec(value)?.[1];
          const reads = [];
          for (const read of value.matchAll(ENGINE_READ)) {
            const type = types.get(read[1]);
            if (type === undefined) continue;
            reads.push({ type, property: read[3] ?? read[2], expression: `${read[1]}.${read[2]}` });
          }
          const member = /^([a-z]\w*)\??\.\s*([A-Z]\w*)$/u.exec(value);
          const sourceRecord = member === null ? undefined : types.get(member[1]);
          return {
            position,
            field: named ? camel(named[1]) : declared === undefined ? undefined : camel(declared),
            value,
            literal: spelled === undefined ? undefined : literalValue(spelled),
            reads,
            passesFrom:
              member === null || sourceRecord === undefined
                ? undefined
                : { record: sourceRecord, field: camel(member[2]) },
          };
        });
        sites.push({ path, code, index: match.index, line: lineAt(code, match.index), fields });
      }
  return sites;
}

/**
 * A record's constructions, following a converter that only carries another record's fields.
 *
 * `BridgeTileAreaCell` is built by `TileAreaGridEncoding.CellOf(BridgeTileAreaRow row) => new(row.Tillable, ...)`, so
 * the engine reads this row publishes live in the `BridgeTileAreaRow` construction that feeds that converter. The
 * trace is read from the converter's own member accesses - never a name list - and a row whose source construction is
 * gone has no construction at all, which is reported as not measured rather than passed.
 */
function recordConstructions(recordName, records, sources, seen = new Set()) {
  if (!records.has(recordName) || seen.has(recordName)) return [];
  const direct = constructions(recordName, records.get(recordName), sources);
  if (direct.length === 0) return [];
  const passThrough = direct.every(
    (site) =>
      site.fields.length > 0 &&
      site.fields.every((field) => field.passesFrom !== undefined) &&
      site.fields.every((field) => field.passesFrom.record === direct[0].fields[0].passesFrom.record),
  );
  if (!passThrough) return direct;
  const sourceRecord = direct[0].fields[0].passesFrom.record;
  const sourceSites = recordConstructions(sourceRecord, records, sources, new Set([...seen, recordName]));
  if (sourceSites.length === 0) return [];
  const template = direct[0];
  return sourceSites.map((sourceSite) => ({
    ...sourceSite,
    fields: template.fields.map((cellField) => {
      const carried = sourceSite.fields.find((field) => field.field === cellField.passesFrom.field);
      return carried === undefined
        ? { ...cellField, reads: [] }
        : { ...carried, position: cellField.position, field: cellField.field };
    }),
  }));
}

/**
 * Whether `body` constrains one of `expressions` to `value`, and by which shape.
 *
 * The three shapes are the ones the Mod's producers use: an equality (`health.Value == 5f`), a `where` conjunct
 * (`tree.stump.Value &&`), and a truthiness test that drops the row (`if (tree.stump.Value) { ...; continue; }`).
 */
function pinIn(body, expressions, value) {
  const boolean = typeof value === "boolean";
  for (const expression of expressions) {
    const pattern = escaping(expression);
    for (const match of body.matchAll(new RegExp(`\\b${pattern}\\b[\\w.\\s?]*?==\\s*([\\w.]+)`, "gu"))) {
      const spelled = match[1] ?? "";
      const equal = typeof value === "number" ? numeric(spelled) === value : spelled === String(value);
      if (equal) return { source: "predicate-equality", offset: match.index ?? 0 };
    }
    for (const match of body.matchAll(/\.Where\s*\(/gu)) {
      const { text } = balanced(body, match.index + match[0].length - 1);
      const operand = new RegExp(`(?:^|[^!\\w.])\\s*${pattern}(?:\\.Value)?\\s*(?:&&|\\|\\||\\))`, "u");
      if (operand.test(text) && !new RegExp(`!\\s*${pattern}\\b`, "u").test(text))
        return { source: "predicate-conjunct", offset: match.index ?? 0 };
    }
    // A TEST THAT COMPARES DOES NOT PIN A VALUE: `if (tree.health.Value <= 0f) return Dead;` excludes a range, and a
    // numeric const `1` inside that range is still a value the producer publishes. Only a bare truthiness test drops
    // the rows whose value is the OTHER boolean.
    if (!boolean) continue;
    for (const match of body.matchAll(/\bif\s*\(/gu)) {
      const { text, end } = balanced(body, match.index + match[0].length - 1);
      if (/[<>!=]/u.test(text)) continue;
      if (!new RegExp(`(?:^|[^!\\w])${pattern}\\b`, "u").test(text)) continue;
      const after = body.slice(end, end + 400);
      if (/\b(?:continue|break)\s*;/u.test(after) || /\breturn\b/u.test(after))
        return { source: "predicate-exclusion", offset: match.index ?? 0 };
    }
  }
  return null;
}

/** Every method `body` names that this tree declares, one level deep - the pins may live in a helper. */
function calledHelpers(sources, body) {
  const helpers = [];
  for (const name of new Set([...body.matchAll(/[.\s]([A-Z]\w+)\s*\(/gu)].map((match) => match[1])))
    for (const { path, code } of sources) {
      const declaration = new RegExp(
        `^[ \\t]*(?:internal|private|public|protected|static)(?:[ \\t]+[\\w<>\\[\\],.?]+)+[ \\t]+${name}[ \\t]*\\(`,
        "mu",
      ).exec(code);
      if (declaration === null) continue;
      const method = enclosingMethod(code, declaration.index + 1);
      if (method !== null) helpers.push({ path, code, name, ...method });
    }
  return helpers;
}

/**
 * Every C# method that answers in one closed vocabulary from a switch over engine types - the classifiers that reduce
 * an object to a category. Derived from the shape (`Tree tree => ... TileOccupantKind.TreeStump : ... Tree`).
 */
function classifiers(sources) {
  const found = new Map();
  for (const { path, code } of sources) {
    if (!/TileOccupantKind\.\w+/u.test(code)) continue;
    for (const match of code.matchAll(
      /^[ \t]*(?:internal|private|public|static)(?:[ \t]+[\w<>[\],.?]+)+[ \t]+(\w+)[ \t]*\(/gmu,
    )) {
      const method = enclosingMethod(code, match.index + 1);
      if (method === null) continue;
      const arms = new Map();
      for (const word of method.body.matchAll(/TileOccupantKind\.(\w+)/gu)) {
        const before = method.body.slice(Math.max(0, (word.index ?? 0) - 200), word.index ?? 0);
        const arm = [...before.matchAll(/([A-Z]\w*)\s+(?:\w+\s*)?=>/gu)].pop();
        if (arm === null || arm === undefined) continue;
        if (!arms.has(arm[1])) arms.set(arm[1], []);
        const words = arms.get(arm[1]);
        if (!words.includes(word[1])) words.push(word[1]);
      }
      if (arms.size < 2) continue;
      found.set(`${path}:${match[1]}`, {
        name: match[1],
        path,
        arms: [...arms].map(([type, words]) => ({ type, words })),
      });
    }
  }
  return found;
}

/** The families each row type is published under, from the observation response and the rectangle read. */
function observationRowTypes(defs) {
  const rows = new Map();
  const add = (name, family) => {
    if (!rows.has(name)) rows.set(name, []);
    rows.get(name).push(family);
  };
  for (const [family, spec] of Object.entries(defs.snapshot?.properties ?? {})) {
    if (spec?.type !== "array" || typeof spec.items?.$ref !== "string") continue;
    add(spec.items.$ref.slice(spec.items.$ref.lastIndexOf("/") + 1), family);
  }
  const rectangle = defs.tileAreaResult?.properties?.rows;
  if (typeof rectangle?.items?.$ref === "string")
    add(rectangle.items.$ref.slice(rectangle.items.$ref.lastIndexOf("/") + 1), "tileAreaResult.rows");
  const grid = defs.tileAreaResult?.properties?.grid;
  const gridSpec = [grid, ...(grid?.oneOf ?? [])]
    .map((candidate) =>
      typeof candidate?.$ref === "string" ? defs[candidate.$ref.slice(candidate.$ref.lastIndexOf("/") + 1)] : candidate,
    )
    .find((candidate) => typeof candidate?.properties?.legend?.items?.$ref === "string");
  if (gridSpec !== undefined) {
    const ref = gridSpec.properties.legend.items.$ref;
    add(ref.slice(ref.lastIndexOf("/") + 1), "tileAreaResult.grid.legend");
  }
  return rows;
}

/**
 * The whole reading: every const a row type declares and whether its producer enforces it, and every object class a
 * category field reduces with the facts that class has.
 */
export function auditObservationPinning({ root }) {
  const schema = JSON.parse(readFileSync(join(root, SCHEMA_PATH), "utf8"));
  const defs = schema.$defs ?? {};
  const rows = observationRowTypes(defs);
  const sources = producerSources(root);
  const violations = [];
  const notMeasured = [];
  const dispositions = [];

  const records = protocolRecords(sources);
  if (records.size === 0)
    return {
      status: "not_measured",
      examined: { consts: 0, rowTypes: 0, engineFacts: 0 },
      dispositions,
      violations,
      notMeasured: [
        `the Mod declares no \`public sealed record Bridge*\` under \`${MOD_ROOT}\`, so no row has a producer`,
      ],
    };

  const produced = new Map();
  for (const [rowType] of rows) {
    const recordName = `Bridge${upperCamel(rowType)}`;
    if (!records.has(recordName)) continue;
    const sites = recordConstructions(recordName, records, sources);
    // A RECORD WITH NO CONSTRUCTION IS NOT A MEASURED ROW: it publishes nothing this gate can read, and calling that
    // "examined" would let a producer this reader could not parse read as a tree with no defects.
    if (sites.length > 0) produced.set(rowType, sites);
  }

  /** Every engine property some construction reads, per engine type: the Mod's own statement of a class's facts. */
  const universes = new Map();
  const namers = new Map();
  for (const [rowType, sites] of produced)
    for (const site of sites)
      for (const field of site.fields)
        for (const read of field.reads) {
          if (!universes.has(read.type)) universes.set(read.type, new Map());
          universes.get(read.type).set(read.property, { rowType, path: site.path, line: site.line });
          if (!namers.has(read.type)) namers.set(read.type, new Set());
          namers.get(read.type).add(rowType);
        }

  const categoryFields = [];
  for (const classifier of classifiers(sources).values())
    for (const [rowType, sites] of produced)
      for (const site of sites)
        for (const field of site.fields)
          if (field.field !== undefined && new RegExp(`\\b${classifier.name}\\s*\\(`, "u").test(field.value)) {
            categoryFields.push({
              rowType,
              field: field.field,
              classifier: classifier.name,
              path: site.path,
              line: site.line,
              arms: classifier.arms,
            });
            for (const arm of classifier.arms) {
              if (!namers.has(arm.type)) namers.set(arm.type, new Set());
              namers.get(arm.type).add(rowType);
            }
          }

  /** Every engine fact some row type publishes without pinning it. */
  const expressed = new Map();
  for (const [rowType, sites] of produced)
    for (const site of sites)
      for (const field of site.fields) {
        if (field.field === undefined) continue;
        const declaration = defs[rowType]?.properties?.[field.field];
        if (declaration === undefined || Object.hasOwn(declaration, "const")) continue;
        for (const read of field.reads) {
          const key = `${read.type}.${read.property}`;
          if (!expressed.has(key)) expressed.set(key, []);
          expressed.get(key).push({ rowType, field: field.field, path: site.path, line: site.line });
        }
      }

  // ---- rule one: a const the producer does not enforce ---------------------------------------------------------
  for (const [rowType, families] of [...rows].sort()) {
    const declared = defs[rowType]?.properties ?? {};
    const sites = produced.get(rowType);
    for (const [field, declaration] of Object.entries(declared)) {
      if (declaration === null || typeof declaration !== "object") continue;
      if (!Object.hasOwn(declaration, "const")) continue;
      const value = declaration.const;
      const where = `${rowType}.${field}`;
      if (sites === undefined) {
        notMeasured.push(`${where}: the Mod declares no \`Bridge${upperCamel(rowType)}\` construction`);
        dispositions.push({ rule: "const", where, families, value, clearedBy: null, enforcement: "not_measured" });
        continue;
      }
      const literals = sites.map((site) => site.fields.find((candidate) => candidate.field === field)?.literal);
      if (sites.length > 0 && literals.every((literal) => literal !== undefined && literal === value)) {
        dispositions.push({
          rule: "const",
          where,
          families,
          value,
          clearedBy: "literal",
          enforcement: `${sites[0].path}:${sites[0].line}`,
        });
        continue;
      }
      const enforcement = [];
      let enforced = sites.length > 0;
      for (const site of sites) {
        const carried = site.fields.find((candidate) => candidate.field === field);
        const expressions = [
          ...new Set([...(carried?.reads ?? []).map((read) => read.expression), upperCamel(field), field]),
        ];
        const method = enclosingMethod(site.code, site.index + 1);
        const bodies =
          method === null
            ? []
            : [{ path: site.path, code: site.code, ...method }, ...calledHelpers(sources, method.body)];
        let pin = null;
        for (const candidate of bodies) {
          pin = pinIn(candidate.body, expressions, value);
          if (pin === null) continue;
          enforcement.push(
            `${candidate.path}:${lineAt(candidate.code, candidate.bodyStart + pin.offset)} (${pin.source})`,
          );
          break;
        }
        if (pin !== null) continue;
        enforced = false;
        enforcement.push(`${site.path}:${site.line}`);
      }
      if (enforced) {
        dispositions.push({
          rule: "const",
          where,
          families,
          value,
          clearedBy: "predicate",
          enforcement: enforcement.join(", "),
        });
        continue;
      }
      const carried = sites[0]?.fields.find((candidate) => candidate.field === field);
      const observed = (carried?.reads ?? []).map((read) => read.expression).join(", ") || "a live engine read";
      dispositions.push({
        rule: "const",
        where,
        families,
        value,
        clearedBy: null,
        enforcement: enforcement.join(", "),
      });
      violations.push({
        code: `observation_fact_pinned_to_a_constant:${families.join("/")}:${field}`,
        detail:
          `\`$defs.${rowType}.${field}\` is \`const: ${JSON.stringify(value)}\` and the Mod's producer puts \`${observed}\` ` +
          `there (${enforcement.join(", ")}). A family that pins a variable engine fact to one value can only ever say ` +
          "that one thing: publish the field the producer reads, or enforce the value in the producer.",
      });
    }
  }

  // ---- rule two: a row that names an object it can say nothing about -------------------------------------------
  let rowTypesExamined = 0;
  let engineFacts = 0;
  for (const [rowType] of [...rows].sort()) {
    const sites = produced.get(rowType);
    if (sites === undefined) {
      notMeasured.push(
        `${rowType}: the Mod declares no \`Bridge${upperCamel(rowType)}\` construction, so its facts are unreadable`,
      );
      continue;
    }
    rowTypesExamined += 1;
    for (const category of categoryFields.filter((candidate) => candidate.rowType === rowType))
      for (const arm of category.arms) {
        const universe = universes.get(arm.type) ?? new Map();
        if (universe.size === 0) {
          notMeasured.push(
            `${rowType}.${category.field}: no engine property is read for \`${arm.type}\` in any record construction, so its facts cannot be named`,
          );
          continue;
        }
        for (const property of [...universe.keys()].sort()) {
          engineFacts += 1;
          if ((expressed.get(`${arm.type}.${property}`) ?? []).length > 0) continue;
          const source = universe.get(property);
          violations.push({
            code: `observation_row_reduces_an_object_to_a_category:${rowType}:${arm.type}:${property}`,
            detail:
              `\`$defs.${rowType}.${category.field}\` names a \`${arm.type}\` as \`${arm.words.join("/")}\` ` +
              `(${category.path}:${category.line}) and the Mod reads \`${arm.type}.${property}\` for that object ` +
              `(${source.rowType} at ${source.path}:${source.line}), but no row type naming a \`${arm.type}\` carries it ` +
              'outside a `const`: this row answers "what stands on this tile" with a category and cannot answer ' +
              "anything about the object itself. A promise about one such object is unanswerable.",
          });
        }
      }
  }

  return {
    status: violations.length > 0 ? "failed" : "passed",
    examined: { consts: dispositions.length, rowTypes: rowTypesExamined, engineFacts },
    dispositions,
    violations,
    notMeasured,
  };
}

function main(argv) {
  const rootIndex = argv.indexOf("--root");
  const root =
    rootIndex >= 0 && typeof argv[rootIndex + 1] === "string"
      ? resolve(argv[rootIndex + 1])
      : repositoryRoot(import.meta.url);
  const json = argv.includes("--json");
  const reading = auditObservationPinning({ root });
  const count = (prefix) => reading.violations.filter((violation) => violation.code.startsWith(prefix)).length;
  const verdict = (prefix) => (count(prefix) === 0 ? "passed" : "failed");
  const report = {
    gate: "observation_not_pinned",
    status: reading.status,
    examined: reading.examined,
    cleared: reading.dispositions.filter((entry) => entry.clearedBy !== null).length,
    pinned: reading.dispositions.filter((entry) => entry.clearedBy === null).length,
    unanswerable: count("observation_row_"),
    notMeasured: reading.notMeasured.length,
    checks: [
      {
        id: "const_population",
        status: reading.examined.consts === 0 || reading.examined.rowTypes === 0 ? "blocked" : "passed",
        detail: `${String(reading.examined.consts)} const(s) over ${String(reading.examined.rowTypes)} row type(s)`,
      },
      {
        id: "every_const_enforced_by_its_producer",
        status: reading.examined.consts === 0 ? "blocked" : verdict("observation_fact_"),
        detail: `${String(count("observation_fact_"))} pinned variable fact(s)`,
      },
      {
        id: "every_named_class_can_be_described",
        status: reading.examined.rowTypes === 0 ? "blocked" : verdict("observation_row_"),
        detail: `${String(count("observation_row_"))} unanswerable fact(s) over ${String(reading.examined.engineFacts)} engine fact(s)`,
      },
    ],
  };
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ ...report, dispositions: reading.dispositions, violations: reading.violations, notMeasured: reading.notMeasured })}\n`,
    );
  } else {
    process.stdout.write(
      `observation consts examined ${String(report.examined.consts)} · row types examined ${String(report.examined.rowTypes)} · ` +
        `engine facts examined ${String(report.examined.engineFacts)} · cleared ${String(report.cleared)} · pinned ${String(report.pinned)} · ` +
        `unanswerable ${String(report.unanswerable)} · not measured ${String(report.notMeasured)} · status ${report.status}\n`,
    );
    for (const disposition of reading.dispositions)
      process.stdout.write(
        `  ${disposition.where} = ${JSON.stringify(disposition.value)} · family ${disposition.families.join("/")} · ` +
          `${disposition.clearedBy === null ? "PINNED" : `cleared by ${disposition.clearedBy}`} ${disposition.enforcement}\n`,
      );
    for (const line of reading.notMeasured) process.stderr.write(`observation_not_measured: ${line}\n`);
    for (const violation of reading.violations) process.stderr.write(`${violation.code}: ${violation.detail}\n`);
    process.stdout.write(`${JSON.stringify(report)}\n`);
  }
  if (reading.examined.consts === 0 || reading.examined.rowTypes === 0) {
    process.stderr.write(
      "observation_not_pinned: no const or no row type was examined, so nothing can be judged; a green run reads examined>=1\n",
    );
    process.exitCode = 2;
    return;
  }
  process.exitCode = reading.status === "passed" ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2));
