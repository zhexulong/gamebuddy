#!/usr/bin/env node
/**
 * The observation verdict at the level where the drops happen: an engine type's instance PROPERTIES.
 *
 * WHY. `tools/check-stardew-observation-gap.mjs` arms `stardew-action-inventory-reconciliation.mjs --fail-on-ungranted`,
 * and its red reads `tier_b_unit_without_verdict: AboutMenu@160, AmbientLocationSounds@83, Background@102, …`. That is a
 * verdict per engine *unit* - a class, a file, a line - and a unit-level verdict cannot state the defect this report is
 * about: the bed in the player's house is `Furniture`, which is "covered", while `Furniture.furniture_type` never
 * reaches any row. Measured 2026-11-14 on this tree, that gate is red with hundreds of unit names and nobody reads it,
 * for the reason every count-without-a-member fails: `AboutMenu@160` names nothing a reader can act on.
 *
 * So this gate asks the question at the level of the property, and it derives the population from the ENGINE.
 *
 *   1. POPULATION. For each declared entity (`Furniture`, `Object`, `Chest`, `HoeDirt`, … - the types a live run
 *      actually touches), walk its engine base chain and collect the instance state the game stores per instance: a
 *      `Net*`-typed or `[XmlElement]`-declared member, which is what the engine itself persists and syncs, plus the
 *      members the engine switches on (a closed discriminator such as `furniture_type`, `treeType`, `grassType`).
 *      Derived from the decompiled source, never listed by hand, so a field the engine adds joins on its own.
 *
 *   2. VERDICT, for every property, in `tools/stardew-instance-property-verdicts.json`:
 *        published            a row carries it - the verdict NAMES the family and the field
 *        deliberately_absent  a reason and an EXPIRY, which is checked: the entry goes red the day a row carries a
 *                             field with that name, and red when the engine stops declaring the property
 *        not_measured         no verdict - a finding, never a pass
 *      `not_measured N > 0` fails the gate, and so does an empty population.
 *
 *   3. THE INSTANCE CASE, not only the type. A finding reads
 *        property_not_published:Furniture.furniture_type:the furniture at (12,7) has no row carrying furniture_type
 *      where the parenthesised case comes from run data supplied with `--snapshot` when the entity has a row family,
 *      and otherwise from the engine's own closed value set (`a Furniture whose furniture_type is 0 (Furniture.chair)`).
 *      A finding that says only `AboutMenu@160` is what this file exists to replace.
 *
 * THE PUBLISHED VERDICTS ARE CHECKED AGAINST THE WIRE, which is the half a hand-written table gets wrong: a verdict
 * naming a field the protocol does not carry is `verdict_field_not_on_the_wire`. The row field lists come from the
 * schema's own `$defs` and the Mod's `record Bridge<Row>(...)` through the reconciliation analyzer's two readers
 * (`publishedRowFields`, `modRowFields`), so the wire has ONE authority and this gate is not a second copy of it.
 *
 * WHY A GATE BESIDE THE OBSERVATION GAP, and not inside it: that gate's own verdict is a 20 s child-process chain
 * whose first step is already red at HEAD, so a section added after it would never run, and a section added before it
 * would nest two unrelated skip conditions in one exit status. This gate reads the tree directly (about 0.4 s),
 * measures a different population, and is independently actionable.
 *
 * NO PUBLICATION IS DECIDED HERE. The deliverable is the verdict table and this gate; publishing a dropped property is
 * a follow-on per finding.
 *
 *   node tools/check-stardew-instance-property-coverage.mjs                 # the verdict; exit 1 on a finding
 *   node tools/check-stardew-instance-property-coverage.mjs --json          # the whole reading
 *   node tools/check-stardew-instance-property-coverage.mjs --type Bush     # one entity's properties
 *   node tools/check-stardew-instance-property-coverage.mjs --snapshot <run-result.json>  # instance cases from run data
 *
 * red-proof: inject a property the table does not verdict (`Bush.inBloom` in a synthetic tree) -> `verdict_missing`
 *   names it (tools/check-stardew-observation-gap.test.mjs drives it against this file's own functions); the sibling
 *   injections are `verdict_field_not_on_the_wire`, `verdict_for_absent_property`, `absent_entry_expired` and
 *   `verdict_table_missing`.
 */

export const gateDeclaration = {
  id: "check-stardew-instance-property-coverage",
  domain: "stardew",
  tier: "l1",
  kind: "totality",
};

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { publishedRowFields } from "../../integrations/stardew/action-development/src/analysis/stardew-action-inventory-reconciliation.mjs";
import { blankCommentsAndStrings, withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { STARDEW_DECOMPILE_ROOT_RELATIVE_PATH } from "../../packages/stardew-tooling/src/stardew-decompile-root.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const ROOT = repositoryRoot(import.meta.url);

export const VERDICT_TABLE_PATH = "tools/stardew-instance-property-verdicts.json";
export const VERDICT_TABLE_SCHEMA = "gamebuddy-stardew-instance-property-verdicts/v1";
export const OBSERVATION_SCHEMA_PATH = "protocol/bridge-v1.schema.json";
export const OBSERVATION_MODELS_PATH = "integrations/stardew/src/Core/Models";

/** The Mod's C# sources, minus the suites, the build output and the fixture trees: the row builders live there. */
export const MOD_SOURCE_ROOT = "integrations/stardew";
const NOT_MOD_SOURCE = /(?:^|[/\\])(?:tests|obj|bin|fixtures|\.git)(?:[/\\]|$)/u;

/**
 * Every C# file the Mod's row builders may live in, as text: the models and the discovery code together.
 *
 * Read as one list because a published field's witness is the expression the BUILDER passes: the record says what a row
 * declares and the builder says what fills it, and a gate that read only the models would check the shape and never the
 * filling.
 */
export function modSources({
  root = resolve(ROOT, MOD_SOURCE_ROOT),
  read = (path) => readFileSync(path, "utf8"),
  walk = readdirSync,
} = {}) {
  const files = [];
  const stack = [root];
  while (stack.length > 0) {
    const directory = stack.pop();
    for (const entry of walk(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!NOT_MOD_SOURCE.test(absolute)) stack.push(absolute);
      } else if (entry.name.endsWith(".cs")) files.push(absolute);
    }
  }
  return files.sort().map((file) => read(file));
}

/** The three verdicts, and nothing else: a fourth spelling would be a fourth meaning. */
export const VERDICTS = Object.freeze(["published", "deliberately_absent", "not_measured"]);

/** Engine assemblies that also declare a `Tree`, a `Bush` and a `Crop`. A name is not a type identity. */
const NOT_ENGINE =
  /(?:^|[\\/])(?:Ionic(?:\.Zlib)?|Netcode|LWJGL|Force\.DeepCloner|Sickhead\.Engine\.Util)(?:[\\/]|\.)|\\(?:Tests|Minigames|Properties)\\/u;

const ENGINE_NAMESPACE = /^\s*namespace\s+(StardewValley[\w.]*)/mu;
const CLASS_DECLARATION =
  /^[ \t]*(?:public\s+|internal\s+|private\s+)?(?:sealed\s+|abstract\s+|static\s+|partial\s+)*class\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*(?::\s*([^{\r\n]+))?/mu;

const FIELD_DECLARATION =
  /^\s*(?:(?:public|protected|internal|private)\s+)?((?:(?:static|readonly|const|new|override|virtual|volatile|unsafe|extern)\s+)*)([A-Za-z_][\w.<>,[\]?\s]*?)\s+([A-Za-z_]\w*)\s*(?:=[^;]*)?;\s*$/u;
const PROPERTY_DECLARATION =
  /^\s*(?:(?:public|protected|internal|private)\s+)?((?:(?:static|new|override|virtual|abstract)\s+)*)([A-Za-z_][\w.<>,[\]?\s]*?)\s+([A-Za-z_]\w*)\s*\{\s*(?:get;\s*(?:(?:private|protected|internal)\s+)?set;|get;|set;)\s*\}\s*$/u;
const CONSTANT_DECLARATION =
  /^\s*(?:(?:public|protected|internal|private)\s+)?const\s+([A-Za-z_][\w.<>,[\]?\s]*?)\s+([A-Za-z_]\w*)\s*=\s*([^;]*);\s*$/u;

/** A member the engine persists or syncs. `[XmlElement]` is the save format; `Net*` is the multiplayer sync graph. */
const NETWORKED = /^Net[A-Z]/u;
const XML_STORAGE = "XmlElement";

const isModifierOnly = (modifiers) => /\b(?:static|const)\b/u.test(modifiers);

/** A source line with its string and comment noise removed, so a brace in a literal cannot move the depth. */
function uncommented(line) {
  return line.replace(/"(?:\\.|[^"\\])*"/gu, '""').replace(/\/\/.*$/u, "");
}

/**
 * The `{ ... }` a declaration opens, from its own `{`.
 *
 * The switch scrutinee and its `case` labels have to be read as a unit: a `case` in a nested `switch` is a label of
 * the inner one, and attributing it to the outer member would name an instance kind the engine never tests.
 */
function blockAfter(text, open, close = "}", masked = blankCommentsAndStrings(text)) {
  let depth = 0;
  for (let index = open; index < masked.length; index += 1) {
    const character = masked[index];
    if (character === "{") depth += 1;
    else if (character === close) {
      depth -= 1;
      if (depth === 0) return text.slice(open, index + 1);
    }
  }
  return text.slice(open);
}

/** Every member a type declares at its own body's top level, with the constants it names values with. */
export function typeBody(text) {
  const lines = withoutComments(text).split("\n");
  const members = [];
  const constants = new Map();
  let depth = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = uncommented(lines[index]);
    if (depth === 1) {
      const constant = CONSTANT_DECLARATION.exec(line);
      if (constant !== null) constants.set(constant[2], constant[3].trim());
      else {
        const attribute = lines.slice(Math.max(0, index - 2), index).join(" ");
        const property = PROPERTY_DECLARATION.exec(line);
        const field = property === null ? FIELD_DECLARATION.exec(line) : null;
        if (property !== null)
          members.push({
            name: property[3],
            type: property[2].trim(),
            modifiers: property[1].trim(),
            stored: attribute.includes(XML_STORAGE),
          });
        else if (field !== null)
          members.push({
            name: field[3],
            type: field[2].trim(),
            modifiers: field[1].trim(),
            stored: attribute.includes(XML_STORAGE) || NETWORKED.test(field[2].trim()),
          });
      }
    }
    depth += (line.match(/\{/gu) ?? []).length - (line.match(/\}/gu) ?? []).length;
  }
  return { members, constants };
}

/**
 * The members this file switches on, with the labels its `case`s name.
 *
 * A scrutinee is accepted only when the last segment of the chain names a member THIS type family declares, so
 * `switch (itemId)` in `Furniture.cs` counts and `switch (Game1.GetSeasonForLocation(location))` does not.
 */
export function switchDomains(text, declaredNames) {
  const code = withoutComments(text);
  const masked = blankCommentsAndStrings(text);
  const domains = new Map();
  for (const match of code.matchAll(/\bswitch\s*\(\s*([^{}()]+?)\s*\)|([A-Za-z_][\w.]*)\s+switch\b/gu)) {
    const raw = (match[1] ?? match[2])
      .trim()
      .replace(/^base\./u, "")
      .replace(/\.Value$/u, "");
    const member = raw.includes(".") ? raw.slice(raw.lastIndexOf(".") + 1) : raw;
    if (!(/^[A-Za-z_]\w*$/u.test(member) && declaredNames.has(member))) continue;
    const labels = domains.get(member) ?? new Set();
    const open = masked.indexOf("{", match.index + match[0].length - 1);
    if (open >= 0)
      for (const label of blockAfter(text, open, "}", masked).matchAll(/\bcase\s+(-?\d+|[A-Za-z_]\w*)\s*:/gu))
        labels.add(label[1]);
    domains.set(member, labels);
  }
  const named = new Map();
  for (const [member, labels] of domains) named.set(member, [...labels]);
  return named;
}

/**
 * Every engine type the decompiled tree declares, by name, from its own declaration.
 *
 * The tree also holds Ionic's `Tree` and the crane game's `Bush`; a name alone is not a type identity, so a candidate
 * has to be a `StardewValley*` namespace declaration and outside the vendored assemblies, or it is not the engine's.
 */
export function engineTypes({ root, read = (path) => readFileSync(path, "utf8"), walk = readdirSync } = {}) {
  const files = [];
  const stack = [root];
  while (stack.length > 0) {
    const directory = stack.pop();
    for (const entry of walk(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) stack.push(absolute);
      else if (entry.name.endsWith(".cs") && !NOT_ENGINE.test(absolute)) files.push(absolute);
    }
  }
  const types = new Map();
  for (const file of files.sort()) {
    const text = read(file);
    const namespace = ENGINE_NAMESPACE.exec(text)?.[1];
    if (namespace === undefined) continue;
    const declaration = CLASS_DECLARATION.exec(text);
    if (declaration === null || types.has(declaration[1])) continue;
    types.set(declaration[1], {
      name: declaration[1],
      namespace,
      file,
      bases: (declaration[2] ?? "")
        .split(",")
        .map((base) => base.trim().split(/[<\s]/u)[0])
        .filter((base) => base.length > 0),
      text,
    });
  }
  return types;
}

/** The base chain of one engine type, following only bases the engine itself declares (interfaces stop it). */
export function baseChain(types, name) {
  const chain = [];
  const seen = new Set();
  let cursor = types.get(name);
  while (cursor !== undefined && !seen.has(cursor.name)) {
    chain.push(cursor);
    seen.add(cursor.name);
    cursor = cursor.bases.map((base) => types.get(base)).find((base) => base !== undefined);
  }
  return chain;
}

/**
 * The instance-property population of the declared entities, derived from the engine.
 *
 * `properties` is deduplicated by `declaringType.member`, so `Object.quality` is one property whether a reader arrives
 * through `Object`, `Chest` or `Furniture`. The DECLARING type is the property's subject, not the root that reached it:
 * `Item.quality` is the item's field, and a row that carries it is an item row whatever entity a reader walked from.
 */
export function instanceProperties({ types, entities }) {
  const properties = new Map();
  const reachedTypes = new Set();
  const absent = [];
  for (const entity of entities) {
    if (!types.has(entity)) {
      absent.push(entity);
      continue;
    }
    const chain = baseChain(types, entity);
    for (const link of chain) {
      reachedTypes.add(link.name);
      const { members, constants } = typeBody(link.text);
      const names = new Set(members.map((member) => member.name));
      const domains = switchDomains(link.text, names);
      for (const member of members) {
        if (isModifierOnly(member.modifiers)) continue;
        const domain = domains.get(member.name);
        if (!member.stored && domain === undefined) continue;
        const key = `${link.name}.${member.name}`;
        if (!properties.has(key))
          properties.set(key, {
            key,
            entity: link.name,
            declaringType: link.name,
            member: member.name,
            declared: member.type,
            discriminator: domain === undefined ? null : domainValues(constants, domain),
          });
      }
    }
  }
  return { properties, reachedTypes, absent };
}

/**
 * A discriminator's closed value set, with the engine's own name for each value when it declares one.
 *
 * The decompiler inlines constants, so a `switch (furniture_type.Value)` reads `case 15:` and not `case bed:`. The name
 * is recovered from the type's own `const int bed = 15`, which is what lets a finding say "a bed" instead of "case 15".
 */
function domainValues(constants, labels) {
  const byValue = new Map();
  for (const [name, value] of constants) if (!byValue.has(value)) byValue.set(value, name);
  return [...new Set(labels)].map((label) => ({ label, name: byValue.get(label) ?? null }));
}

/** Every declared engine type with per-instance state that the examined chains do not reach: the remainder's cost. */
export function remainder(types, examined) {
  const reached = new Set(examined.flatMap((entity) => baseChain(types, entity).map((link) => link.name)));
  const outside = [];
  let withState = 0;
  for (const [name, type] of types) {
    if (reached.has(name)) continue;
    outside.push(name);
    if (typeBody(type.text).members.some((member) => !isModifierOnly(member.modifiers) && member.stored))
      withState += 1;
  }
  return { types: outside.length, withState };
}

/**
 * The snapshot a run wrote, wherever the artifact keeps it.
 *
 * A run result carries one snapshot per day record under keys this gate cannot know in advance, and every one of them
 * is a row bundle. So the finder looks for the SHAPE (`warps`, `chests`, `tile`) rather than for a path: a locator that
 * needs a JSON pointer is a locator that breaks the first time an artifact nests one level deeper.
 */
export function findSnapshot(node, seen = new Set()) {
  if (node === null || typeof node !== "object" || seen.has(node)) return null;
  seen.add(node);
  if (
    !Array.isArray(node) &&
    Array.isArray(node.warps) &&
    Array.isArray(node.chests) &&
    typeof node.tile?.x === "number" &&
    typeof node.tile?.y === "number"
  )
    return node;
  for (const value of Object.values(node)) {
    const found = findSnapshot(value, seen);
    if (found !== null) return found;
  }
  return null;
}

/** One tile per row family, so a finding can name the instance a run actually had in hand. */
export function witnessTiles(snapshot) {
  const tiles = new Map();
  if (snapshot === null || typeof snapshot !== "object") return tiles;
  for (const [family, rows] of Object.entries(snapshot)) {
    if (!Array.isArray(rows)) continue;
    const row = rows.find((entry) => Number.isFinite(entry?.x) && Number.isFinite(entry?.y));
    if (row !== undefined) tiles.set(family, { x: row.x, y: row.y, targetId: row.targetId ?? null });
  }
  return tiles;
}

/** The row families each entity's instances appear in, as the verdict table declares them. */
export function entityFamilies(table) {
  return new Map((table?.entities ?? []).map((entry) => [entry?.entity, entry?.families ?? []]));
}

/**
 * Top-level comma splitting of a parameter or argument list, so a generic's comma is not a separator.
 *
 * `<` and `>` are NOT brackets here. Treating them as ones closed a level on every C# LAMBDA - `data.Seasons.Select(static
 * season => ...)` - so the depth went negative and every comma after it stopped separating fields. MEASURED 2026-12-04: a
 * 22-field `new BridgeCropTarget(...)` split into 15 parts, the last two `Dead:`/`ForageCrop:` arguments were unreachable by
 * name, and this gate reported both as "published with no witness" while the construction passed `crop.dead.Value` verbatim.
 * A generic list inside one argument is already protected by the bracket that encloses it, which is the case this splitter
 * has to get right; the angle bracket version of the same guess made the common case wrong.
 */
function splitTopLevel(text) {
  const masked = blankCommentsAndStrings(text);
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < masked.length; index += 1) {
    const character = masked[index];
    if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) depth -= 1;
    else if (character === "," && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * The text between a pair of brackets from the opening one, counting only that bracket kind. */
function between(text, open, opening, closing) {
  const masked = blankCommentsAndStrings(text);
  let depth = 0;
  for (let index = open; index < masked.length; index += 1) {
    if (masked[index] === opening) depth += 1;
    else if (masked[index] === closing) {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, index);
    }
  }
  return text.slice(open + 1);
}

/** The brace block containing `at`, walked backwards: the body of the method a construction sits in. */
function enclosingBlock(text, at) {
  const masked = blankCommentsAndStrings(text);
  let depth = 0;
  for (let index = at; index >= 0; index -= 1) {
    if (masked[index] === "}") depth += 1;
    else if (masked[index] === "{") {
      if (depth === 0) return between(text, index, "{", "}");
      depth -= 1;
    }
  }
  return "";
}

/**
 * The Mod's row records, read from the model files' own `record Bridge<Name>(...)` declarations.
 *
 * The records live in five files under `src/Core/Models` and not always under the schema's own name (`chests` rows
 * are `BridgeChestState`), so the reader takes every declaration and resolves a definition by exact name first and by
 * a UNIQUE prefix second. A prefix two declarations answer is a finding, never a pick: a gate that guesses which record
 * the wire means is a gate that will disagree with the compiler.
 */
export function modRecords(sources) {
  const records = new Map();
  for (const text of sources) {
    const code = withoutComments(text);
    for (const match of code.matchAll(/\brecord\s+(Bridge[A-Za-z_]\w*)\s*\(/gu)) {
      const open = code.indexOf("(", match.index + match[0].length - 1);
      const body = between(code, open, "(", ")");
      const parameters = splitTopLevel(body).map((parameter) =>
        parameter
          .replace(/\[[^\]]*\]/gu, "")
          .replace(/=[\s\S]*$/u, "")
          .trim(),
      );
      const names = parameters.map((parameter) => /([A-Za-z_]\w*)\s*$/u.exec(parameter)?.[1] ?? "");
      if (!records.has(match[1]))
        records.set(
          match[1],
          names.filter((name) => name.length > 0),
        );
    }
  }
  return records;
}

/**
 * The record a wire definition names.
 *
 * Exact name first. When the Mod's record is not named after the schema's definition - `chests` rows are
 * `BridgeChestState`, next to `BridgeChestItem` and `BridgeChestsSummary` - the record is the one whose DECLARED FIELDS
 * are the wire's fields, not the one whose name happens to start the same way: a prefix three declarations answer is a
 * guess, and a guess here would let a verdict name a field of a record the wire never sends.
 */
export function recordFor(records, definition, fields = []) {
  const exact = `Bridge${definition[0].toUpperCase()}${definition.slice(1)}`;
  if (records.has(exact)) return { name: exact, fields: records.get(exact), finding: null };
  const wanted = new Set(fields.map((field) => field.toLowerCase()));
  const ranked = [...records]
    .filter(([name]) => name.startsWith(exact))
    .map(([name, declared]) => ({
      name,
      declared,
      overlap: declared.filter((field) => wanted.has(field.toLowerCase())).length,
    }))
    .sort((left, right) => right.overlap - left.overlap);
  if (ranked.length === 0) return { name: null, fields: null, finding: `declares no \`${exact}\` record` };
  if (ranked.length > 1 && ranked[0].overlap === ranked[1].overlap)
    return {
      name: null,
      fields: null,
      finding: `has ${ranked
        .filter((candidate) => candidate.overlap === ranked[0].overlap)
        .map((candidate) => candidate.name)
        .join(", ")} with the same overlap on the wire's fields`,
    };
  return { name: ranked[0].name, fields: ranked[0].declared, finding: null };
}

/**
 * Every expression a row builder passes for one field.
 *
 * A record's constructor is written three ways in the Mod (`new BridgeX(...)`, and the target-typed `BridgeX row = new(...)`)
 * and the argument for a field is either the parameter's position or an explicit `Field:` name. Both are read, because a
 * builder that names its arguments is the same claim as one that positions them.
 */
export function builderArguments({ sources, record, field }) {
  const argumentsFound = [];
  const position = record.fields.findIndex((name) => name.toLowerCase() === field.toLowerCase());
  if (position < 0) return argumentsFound;
  for (const text of sources) {
    const code = withoutComments(text);
    const constructions = [
      ...code.matchAll(new RegExp(`new\\s+${record.name}\\s*\\(`, "gu")),
      ...code.matchAll(new RegExp(`\\b${record.name}\\s+[A-Za-z_]\\w*\\s*=\\s*new\\s*\\(`, "gu")),
    ];
    for (const construction of constructions) {
      const open = construction.index + construction[0].lastIndexOf("(");
      const parts = splitTopLevel(between(code, open, "(", ")"));
      const named = parts.find((part) => new RegExp(`^\\s*${field}\\s*:`, "iu").test(part));
      const argument = named === undefined ? parts[position] : named.replace(/^\s*\w+\s*:/u, "");
      if (argument === undefined) continue;
      argumentsFound.push({ argument: argument.replace(/\s+/gu, " ").trim(), method: enclosingBlock(code, open) });
    }
  }
  return argumentsFound;
}

/**
 * The instance case a finding names, in the order the run data allows.
 *
 * A tile from a run is the strongest form (`the bush at (12,7)`); the engine's own closed value set is the second
 * (`a Tree whose treeType is 0 (Tree.oak)`); the property's own declaration is the last. All three name an instance;
 * none names a line number.
 */
export function instanceCase(property, { families = new Map(), tiles = new Map() } = {}) {
  for (const family of families.get(property.entity) ?? [])
    if (tiles.has(family)) return `the ${property.entity} at (${tiles.get(family).x},${tiles.get(family).y})`;
  const article = /^[AEIOU]/u.test(property.entity) ? "an" : "a";
  if (property.discriminator !== null) {
    const named = property.discriminator
      .filter((value) => value.name !== null)
      .sort((left, right) => Number(left.label) - Number(right.label));
    const chosen = named[0] ?? property.discriminator[0];
    const kind = property.discriminator.length;
    if (chosen !== undefined)
      return chosen.name === null
        ? `${article} ${property.entity} whose ${property.member} is ${chosen.label} (one of ${kind} closed values)`
        : `${article} ${property.entity} whose ${property.member} is ${chosen.name} (${property.declaringType}.${chosen.name} = ${chosen.label})`;
  }
  return `${article} ${property.entity} instance`;
}

/**
 * A `published` verdict, checked against the three places the claim can be false.
 *
 * The wire (does the row type declare the field), the Mod's record (does the record declare it), the builder (does the
 * expression the verdict names actually land there), and the entity's own row families (is this row even about this
 * entity). A verdict that names a field the wire does not carry is the defect this half exists for.
 */
export function judgePublishedVerdict({ property, entry, rows, records, declaredEntities, builders }) {
  const findings = [];
  const segments = typeof entry.field === "string" ? String(entry.field).split(".") : [];
  const [family, ...pathSegments] = segments;
  const row = family === undefined ? undefined : rows.get(family);
  if (row === undefined || pathSegments.length === 0)
    return [
      {
        code: "verdict_field_not_on_the_wire",
        property: property.key,
        detail: `published as \`${String(entry.field)}\`, and no snapshot family carries a row by that name`,
      },
    ];
  const path = pathSegments.join(".");
  const pathEntry =
    row.paths?.get(path) ??
    (pathSegments.length === 1 && row.fields.includes(pathSegments[0])
      ? { definition: row.definition, field: pathSegments[0], fields: row.fields }
      : undefined);
  if (!(declaredEntities.get(property.entity) ?? []).includes(family))
    findings.push({
      code: "verdict_field_outside_entity_rows",
      property: property.key,
      detail: `published as \`${entry.field}\`, but ${property.entity} declares no \`${family}\` row - a field on another entity's row is not this property's row`,
    });
  if (pathEntry === undefined)
    return [
      ...findings,
      {
        code: "verdict_field_not_on_the_wire",
        property: property.key,
        detail: `published as \`${entry.field}\`, and ${OBSERVATION_SCHEMA_PATH} gives \`${family}\` rows [${row.fields.join(", ")}] with no nested path \`${path}\``,
      },
    ];
  const name = pathEntry.field;
  if (!pathEntry.fields.includes(name))
    return [
      ...findings,
      {
        code: "verdict_field_not_on_the_wire",
        property: property.key,
        detail: `published as \`${entry.field}\`, and ${OBSERVATION_SCHEMA_PATH} gives \`${family}\` rows [${row.fields.join(", ")}]`,
      },
    ];
  const record = recordFor(records, pathEntry.definition, pathEntry.fields);
  if (record.fields === null)
    findings.push({
      code: "verdict_field_not_on_the_mod_record",
      property: property.key,
      detail: `published as \`${entry.field}\`, and ${OBSERVATION_MODELS_PATH} ${record.finding}`,
    });
  else if (!record.fields.some((declared) => declared.toLowerCase() === name.toLowerCase()))
    findings.push({
      code: "verdict_field_not_on_the_mod_record",
      property: property.key,
      detail: `published as \`${entry.field}\`, and \`${record.name}\` declares [${record.fields.join(", ")}]`,
    });
  findings.push(...judgeWitness({ property, entry, name, record, builders }));
  return findings;
}

/** The builder half: the witness the verdict names has to appear in the argument, or in the method that builds the row. */
export function judgeWitness({ property, entry, name, record, builders }) {
  const witness = typeof entry.witness === "string" ? entry.witness.trim() : "";
  if (witness.length === 0)
    return [
      {
        code: "verdict_field_without_witness",
        property: property.key,
        detail: `published as \`${entry.field}\` with no \`witness\`; name the expression the builder passes for that field, so a reader can find it`,
      },
    ];
  if (record.fields === null) return [];
  const found = builderArguments({ sources: builders, record, field: name });
  if (found.some((candidate) => candidate.argument.includes(witness) || candidate.method.includes(witness))) return [];
  const seen = [...new Set(found.map((candidate) => candidate.argument))].slice(0, 3).join(" | ");
  return [
    {
      code: "verdict_field_without_witness",
      property: property.key,
      detail: `published as \`${entry.field}\` witnessed by \`${witness}\`, and no \`${record.name}\` construction passes it there or reads it in the method that builds the row (${found.length === 0 ? "no construction found" : seen})`,
    },
  ];
}

/** A `deliberately_absent` verdict: an absence has to argue, and its argument has to expire. */
export function judgeAbsentVerdict({ property, entry, rows }) {
  if (typeof entry.reason !== "string" || entry.reason.trim().length === 0)
    return [
      {
        code: "absent_entry_unexplained",
        property: property.key,
        detail: "deliberately_absent with no reason; an absence with no argument is a silent drop",
      },
    ];
  const expiry =
    typeof entry.expires === "string" ? /^row_field:([A-Za-z]\w*)\.([A-Za-z]\w*)$/u.exec(entry.expires) : null;
  if (expiry === null)
    return [
      {
        code: "absent_entry_without_expiry",
        property: property.key,
        detail: `\`${String(entry.expires)}\` is not an expiry this gate checks; declare \`row_field:<family>.<field>\` - the fact whose arrival ends the absence`,
      },
    ];
  if (rows.get(expiry[1]) === undefined)
    return [
      {
        code: "absent_entry_unknown_family",
        property: property.key,
        detail: `\`${entry.expires}\` names \`${expiry[1]}\`, which is not a published row family (known: ${[...rows.keys()].join(", ")}) - a renamed family would otherwise never expire its absence`,
      },
    ];
  if (rows.get(expiry[1])?.fields.includes(expiry[2]))
    return [
      {
        code: "absent_entry_expired",
        property: property.key,
        detail: `excused until \`${entry.expires}\`, and \`${expiry[1]}\` rows now carry \`${expiry[2]}\` - the absence is over, verdict it again`,
      },
    ];
  return [];
}

/**
 * The verdict table judged against the derived population and against the wire.
 *
 * Every finding names the property, because a table that drifts silently is the defect this file replaces: a verdict
 * for a property the engine no longer declares is a row nobody can act on, and a `published` verdict naming a field no
 * row carries is the exact lie the second half of this gate exists to catch.
 */
export function judgeVerdicts({
  population,
  table,
  rows,
  records,
  builders = [],
  witnesses = { families: new Map(), tiles: new Map() },
}) {
  const findings = [];
  const counts = { published: 0, deliberately_absent: 0, not_measured: 0 };
  const declaredEntities = entityFamilies(table);
  const verdicts = new Map();
  for (const entry of table?.verdicts ?? []) {
    if (typeof entry?.property !== "string" || entry.property.length === 0) {
      findings.push({
        code: "verdict_entry_invalid",
        property: String(entry?.property ?? "unknown"),
        detail: `a verdict entry needs \`property\` (EngineType.member) and one of ${VERDICTS.join(", ")}`,
      });
      continue;
    }
    if (verdicts.has(entry.property)) {
      findings.push({
        code: "verdict_duplicate",
        property: entry.property,
        detail: `declared twice (${verdicts.get(entry.property).verdict} and ${entry.verdict}); one property has one verdict`,
      });
      continue;
    }
    verdicts.set(entry.property, entry);
  }
  for (const property of population.values()) {
    const entry = verdicts.get(property.key);
    if (entry === undefined) {
      findings.push({
        code: "verdict_missing",
        property: property.key,
        detail: `no verdict for ${property.key} (${property.declared}); declare published, deliberately_absent or not_measured in ${VERDICT_TABLE_PATH}`,
      });
      continue;
    }
    if (!VERDICTS.includes(entry.verdict)) {
      findings.push({
        code: "verdict_invalid",
        property: property.key,
        detail: `\`${String(entry.verdict)}\` is not one of ${VERDICTS.join(", ")}`,
      });
      continue;
    }
    counts[entry.verdict] += 1;
    if (entry.verdict === "published")
      findings.push(...judgePublishedVerdict({ property, entry, rows, records, declaredEntities, builders }));
    else if (entry.verdict === "deliberately_absent") findings.push(...judgeAbsentVerdict({ property, entry, rows }));
    else
      findings.push({
        code: "property_not_published",
        property: property.key,
        detail: `${instanceCase(property, witnesses)} has no row carrying ${property.member}`,
      });
  }
  for (const [property] of verdicts)
    if (!population.has(property))
      findings.push({
        code: "verdict_for_absent_property",
        property,
        detail: `${VERDICT_TABLE_PATH} verdicts \`${property}\`, and the engine declares no such instance property in the examined chains - the entry has expired`,
      });
  return { findings, counts };
}

/** The verdict table read from disk, or the reason it cannot be read. */
export function readVerdictTable({ read = (path) => readFileSync(path, "utf8") } = {}) {
  let text;
  try {
    text = read(resolve(ROOT, VERDICT_TABLE_PATH));
  } catch {
    return { table: null, reason: `${VERDICT_TABLE_PATH} is not readable` };
  }
  let table;
  try {
    table = JSON.parse(text);
  } catch {
    return { table: null, reason: `${VERDICT_TABLE_PATH} is not JSON` };
  }
  if (table?.schema !== VERDICT_TABLE_SCHEMA)
    return {
      table: null,
      reason: `${VERDICT_TABLE_PATH} declares \`${String(table?.schema)}\`, not ${VERDICT_TABLE_SCHEMA}`,
    };
  if (!Array.isArray(table.entities) || table.entities.length === 0)
    return { table: null, reason: `${VERDICT_TABLE_PATH} declares no entity, so there is no population` };
  if (!Array.isArray(table.verdicts)) return { table: null, reason: `${VERDICT_TABLE_PATH} declares no verdict list` };
  return { table, reason: null };
}

/** The row fields the wire publishes, per definition, and the records the Mod declares them with. */
export function wireRows({ schema, models }) {
  const rows = publishedRowFields(schema);
  const records = modRecords(models);
  return { rows, records };
}

export const HOST_VOCABULARY_PATH = "host/src/game-world-vocabulary.ts";
export const HOST_LOOKUP_PATH = "host/src/game-lookup.ts";
export const HOST_FACT_BRIEF_PATH = "host/src/fact-brief.ts";

const ADDRESS_OR_ID_ROW_FIELDS = new Set([
  "x",
  "y",
  "targetX",
  "targetY",
  "location",
  "targetId",
  "chestId",
  "buildingId",
  "ownerId",
  "cropId",
  "npcName",
  "items",
  "parentSheetIndex",
  "rotations",
]);

function isAddressOrHandleField(field) {
  // TWO KINDS OF EXEMPTION, and both are the same distinction: a field that NAMES the thing is not state the row can
  // print. `parentSheetIndex` is which debris sprite a clump is - its identity, the same on every swing, while `health`
  // beside it is what the swing changed. `rotations` is the item's allowed set, the same for every chair of its kind;
  // `rotation` beside it is the direction this one faces now. A field that is changeable state belongs in a renderer.
  return ADDRESS_OR_ID_ROW_FIELDS.has(field) || /Id$/u.test(field);
}

function braceBlockAfter(source, headerRegex) {
  const text = withoutComments(source);
  const m = headerRegex.exec(text);
  if (!m) return "";
  const start = text.indexOf("{", m.index + m[0].length);
  if (start < 0) return "";
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i += 1) {
    const character = text[i];
    if (quote !== null) {
      if (character === "\\" && quote !== "`") {
        i += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return "";
}

/**
 * Inspect whether `published` non-address engine properties actually reach Host `<world-state>` / `stardew_observe`
 * row renderers in sparse `物体 状态` prose without boolean flag noise.
 *
 * <p>
 * WHAT THIS PROVES, precisely: that the family's renderer NAMES each published field, so no field is published on the wire
 * and printed nowhere. It does not prove the emitted word is right, that the branch is reachable, or that the word is the
 * one a reader needs - `host/src/game-world-vocabulary.test.ts` pins the rendered lines for that half. The two readings are
 * complements, and a field moving from "named" to "meaningful" is a test, not this gate.
 * </p>
 */
// source-invariant: TARGET_FAMILY_LABELS, NON_ROW_FAMILIES, ROW_STATE_FIELDS and ROW_FAMILY_SUFFIXES are declarations in
//   host/src/game-world-vocabulary.ts - one label per family, one state field per family, one renderer per family - and this
//   reading answers "which family's renderer reads this field" from them.
// source-expiry: delete this reading when the vocabulary declares its rendered fields as data (a `ROW_FAMILY_FIELDS` map the
//   renderers are checked against by the compiler), which is the shape that replaces reading function bodies.
export function judgePublishedRowRendering({
  verdicts = [],
  vocabularySource = "",
  schemaText = null,
  lookupSource = "",
} = {}) {
  const labelsBlock = braceBlockAfter(
    vocabularySource,
    /\bconst\s+TARGET_FAMILY_LABELS\b[^=]*=\s*(?:Object\.freeze\s*\(\s*)?/u,
  );
  const nonRowBlock = braceBlockAfter(
    vocabularySource,
    /\bconst\s+NON_ROW_FAMILIES\b[^=]*=\s*(?:Object\.freeze\s*\(\s*)?/u,
  );
  const stateBlock = braceBlockAfter(
    vocabularySource,
    /\bconst\s+ROW_STATE_FIELDS\b[^=]*=\s*(?:Object\.freeze\s*\(\s*)?/u,
  );
  const suffixTableBlock = braceBlockAfter(
    vocabularySource,
    /\bconst\s+ROW_FAMILY_SUFFIXES\b[^=]*=\s*(?:Object\.freeze\s*\(\s*)?/u,
  );
  if (!labelsBlock || !stateBlock || !suffixTableBlock) return { checked: 0, rendered: 0, findings: [] };

  const labelFamilies = new Set([...labelsBlock.matchAll(/([A-Za-z_]\w*)\s*:/gu)].map((m) => m[1]));
  const nonRowFamilies = new Set([...nonRowBlock.matchAll(/([A-Za-z_]\w*)\s*:/gu)].map((m) => m[1]));
  const sharedRowsBody = [
    braceBlockAfter(vocabularySource, /\bfunction\s+placedTargetTiles\b/u),
    braceBlockAfter(vocabularySource, /\bfunction\s+rowDisplayName\b/u),
    braceBlockAfter(vocabularySource, /\bfunction\s+surfaceSuffix\b/u),
    braceBlockAfter(vocabularySource, /\bfunction\s+buildingSceneSuffix\b/u),
    braceBlockAfter(vocabularySource, /\bfunction\s+declaredWindowSuffix\b/u),
    braceBlockAfter(vocabularySource, /\bfunction\s+nearbyTargetFamilies\b/u),
  ].join("\n");
  // THE FOOTPRINT IS PUBLISHED AS TWO NUMBERS AND PRINTED ONCE, AS A CORNER: `w`/`h` reach the line through
  // `footprintSuffix`, which every family's rows pass through, as `(25,10 到 31,15)` - the form a reader compares against
  // the tile she stands on, and the reason `game-world-vocabulary.ts` says "IT IS THE FAR CORNER, NOT `[w×h]`". A second
  // `7×6` beside it would be the same two numbers twice on one row, so the shared renderer is where this rule looks for
  // them: the family-scoped test above still runs first, and a family that renders its own field is caught there.
  // The header is matched THROUGH the signature: `footprintSuffix` takes a type literal, and the first `{` after its name
  // is that literal's, so a reader that stopped at the name would return the parameter's shape instead of the body.
  const footprintBody = braceBlockAfter(vocabularySource, /\bfunction\s+footprintSuffix\b[\s\S]*?\):\s*string/u);

  const familyFields = new Map();
  for (const m of stateBlock.matchAll(/([A-Za-z_]\w*)\s*:\s*Object\.freeze\(\{\s*field:\s*"([^"]+)"/gu)) {
    familyFields.set(m[1], new Set([m[2]]));
  }
  const findings = [];
  for (const m of suffixTableBlock.matchAll(/([A-Za-z_]\w*)\s*:\s*([A-Za-z_]\w*)/gu)) {
    const [, family, fnName] = m;
    const body = braceBlockAfter(vocabularySource, new RegExp(`\\bfunction\\s+${fnName}\\b`, "u"));
    // THE WORDS A RENDERER *SAYS* ARE THE ONES OUTSIDE ITS COMMENTS. A row function explains itself in prose, and prose
    // uses `no` and `yes` as ordinary English: a comment ending 「the state that needs no action」 was reported as
    // boolean noise, which is a gate reading a sentence a reader wrote for a person rather than a value the line prints.
    if (
      /\b(?:true|false|yes|no)\b|["'](?:=true|=false)["']/u.test(
        withoutComments(body).replace(/===\s*(?:true|false)|!==\s*(?:true|false)/gu, ""),
      )
    ) {
      findings.push({
        code: "rendered_row_uses_boolean_noise",
        property: `${family}:${fnName}`,
        detail: `${fnName} emits literal boolean/yes-no words instead of sparse 物体 状态 words`,
      });
    }
    const existing = familyFields.get(family) ?? new Set();
    for (const fm of body.matchAll(/\.(?:([A-Za-z_]\w*))\b/gu)) existing.add(fm[1]);
    familyFields.set(family, existing);
  }

  // A POLYMORPHIC `kind` IS A STATE, AND A RENDERER THAT IGNORES IT PRINTS A LIE. Measured 2026-12-04
  // (`multiplayer-loop-dd3a784b`, day 4): `worldObjectTargets` rows for a tile the held item could go on
  // (`kind: "placement_candidate"`) printed as `可交互的物件 熔炉 (2,10)` - three furnaces already standing - so the
  // companion never placed the furnace she had crafted and every `machine_load` on those tiles was refused. The
  // population is the schema's own discriminators, so a family added later is checked without touching this gate.
  if (schemaText !== null) {
    const schema = (() => {
      try {
        return JSON.parse(schemaText);
      } catch {
        return null;
      }
    })();
    const definitions = schema?.$defs ?? {};
    const snapshot = definitions[Object.keys(definitions).find((name) => /Snapshot$/u.test(name)) ?? ""] ?? {};
    for (const [family, property] of Object.entries(snapshot.properties ?? {})) {
      const ref = /#\/\$defs\/([A-Za-z]+)$/u.exec(String(property?.items?.$ref ?? ""))?.[1];
      if (ref === undefined) continue;
      const kinds = definitions[ref]?.properties?.kind?.enum;
      if (!Array.isArray(kinds) || kinds.length < 2) continue;
      const fnName = new RegExp(`\\b${family}\\s*:\\s*([A-Za-z_]\\w*)`, "u").exec(suffixTableBlock)?.[1];
      const body =
        fnName === undefined ? "" : braceBlockAfter(vocabularySource, new RegExp(`\\bfunction\\s+${fnName}\\b`, "u"));
      const readsKind = /\.kind\b/u.test(withoutComments(body)) || /\.kind\b/u.test(sharedRowsBody);
      if (readsKind) continue;
      findings.push({
        code: "polymorphic_kind_not_rendered",
        property: family,
        detail: `${family} rows carry a closed kind [${kinds.join(", ")}] and its renderer reads none of it: the label prints the item, so a candidate tile and a placed object read the same`,
      });
    }
  }

  // AN UNPAVED SURFACE CANNOT HIDE `不可锄`: in Stardew, `Type="Grass"` comes from `playTerrainSound` (even on bare brown
  // yard tiles outside Farmhouse at y=17), so suppressing `不可锄` on `grass` hides `not_map_diggable` until a hoe swings.
  const PAVED_OR_WATER_SURFACES = new Set(["stone", "wood", "path", "water"]);
  const surfaceLabelsBlock = braceBlockAfter(
    vocabularySource,
    /\bconst\s+SURFACE_LABELS\b[^=]*=\s*(?:Object\.freeze\s*\(\s*)?/u,
  );
  const tillableBody = braceBlockAfter(vocabularySource, /\bfunction\s+tileTillableWord\b/u);
  if (surfaceLabelsBlock && tillableBody) {
    // A COMMENT IS NOT A KEY. That block carries prose about what a surface word may and may not stand for, and a scan
    // over the raw text read `NEVER WORK:` in it as a surface called `WORK` and then demanded 不可锄 for that surface
    // (measured 2026-12-04: `unpaved surface(s) [WORK] in SURFACE_LABELS omit 不可锄`). Strip comments first, exactly
    // as the tillable reading below already does.
    const surfaceKeys = [...withoutComments(surfaceLabelsBlock).matchAll(/([A-Za-z_]\w*)\s*:/gu)].map((m) => m[1]);
    const unpavedSurfaces = surfaceKeys.filter((key) => !PAVED_OR_WATER_SURFACES.has(key));
    const tillableCode = withoutComments(tillableBody);
    const mentionsUntillable = /\buntillable\b/u.test(tillableCode) || tillableCode.includes("不可锄");
    const surfaceLiteralsInUntillable = new Set(
      [...tillableCode.matchAll(/row\.surface\s*===\s*["']([A-Za-z_]\w*)["']/gu)].map((m) => m[1]),
    );
    const missingUnpaved = !mentionsUntillable
      ? unpavedSurfaces
      : surfaceLiteralsInUntillable.size > 0
        ? unpavedSurfaces.filter((key) => !surfaceLiteralsInUntillable.has(key))
        : [];
    if (missingUnpaved.length > 0) {
      findings.push({
        code: "unpaved_surface_hides_untillable",
        property: "tileAreaRow.tillable",
        detail: `unpaved surface(s) [${missingUnpaved.join(", ")}] in SURFACE_LABELS omit 不可锄 when tillable === false`,
      });
    }
  }

  let checked = 0;
  let rendered = 0;
  for (const entry of verdicts) {
    if (entry?.verdict !== "published" || typeof entry.field !== "string") continue;
    const [family, ...fieldPath] = entry.field.split(".");
    const field = fieldPath.at(-1);
    if (!family || !field || isAddressOrHandleField(field)) continue;
    if (!labelFamilies.has(family) || nonRowFamilies.has(family)) continue;
    checked += 1;
    const famFields = familyFields.get(family);
    const inFamily = famFields?.has(field) ?? false;
    const inShared =
      new RegExp(`\\.${field}\\b`, "u").test(sharedRowsBody) || new RegExp(`\\.${field}\\b`, "u").test(footprintBody);
    const inLookup =
      fieldPath.length > 1 &&
      typeof lookupSource === "string" &&
      new RegExp(`\\b${field}\\b`, "u").test(withoutComments(lookupSource));
    if (inFamily || inShared || inLookup) {
      rendered += 1;
    } else {
      findings.push({
        code: "verdict_published_field_not_rendered",
        property: entry.property,
        detail: `published as \`${entry.field}\`, and Host row renderer (${HOST_VOCABULARY_PATH}) does not render \`${field}\` in sparse 物体 状态 prose`,
      });
    }
  }
  return { checked, rendered, findings };
}

/**
 * The whole reading: derived population, declared verdicts, and the findings that make each verdict checkable.
 *
 * Pure over its inputs, so the falsifier suite can hand it a synthetic engine tree, a synthetic wire and a synthetic
 * table instead of editing the real ones.
 */
export function measure({
  types,
  table,
  schema,
  models,
  builders = [],
  snapshot = null,
  vocabularySource = null,
  lookupSource = null,
}) {
  const declared = entityFamilies(table);
  const roots = (table?.entities ?? []).filter((entry) => entry?.root === true).map((entry) => entry.entity);
  const derived = instanceProperties({ types, entities: roots });
  const { rows, records } = wireRows({ schema, models });
  const witnesses = { families: declared, tiles: witnessTiles(snapshot) };
  const judged = judgeVerdicts({ population: derived.properties, table, rows, records, builders, witnesses });
  const renderCheck =
    typeof vocabularySource === "string"
      ? judgePublishedRowRendering({ verdicts: table?.verdicts ?? [], vocabularySource, lookupSource })
      : { checked: 0, rendered: 0, findings: [] };
  const undeclared = [...derived.reachedTypes].filter((type) => !declared.has(type)).sort();
  return {
    typesExamined: roots.filter((name) => types.has(name)).length,
    basesExamined: [...derived.reachedTypes].filter((type) => !roots.includes(type)).length,
    properties: derived.properties,
    absentEntities: derived.absent,
    undeclaredTypes: undeclared,
    discriminators: [...derived.properties.values()].filter((property) => property.discriminator !== null).length,
    remainder: remainder(
      types,
      roots.filter((name) => types.has(name)),
    ),
    counts: judged.counts,
    renderCheck,
    findings: [...judged.findings, ...renderCheck.findings],
    witnesses,
  };
}

/** The checks the self-verification report carries, in the order a reader needs them. */
export function buildChecks(reading) {
  const has = (code) => reading.findings.filter((finding) => finding.code === code).length;
  return [
    {
      id: "population_derived",
      status: reading.properties.size > 0 ? "passed" : "blocked",
      detail: `${reading.properties.size} instance properties over ${reading.typesExamined} engine types`,
    },
    {
      id: "chain_types_declared",
      status: reading.undeclaredTypes.length === 0 ? "passed" : "failed",
      detail: `${reading.undeclaredTypes.length} engine base type(s) the table does not describe: ${reading.undeclaredTypes.join(", ") || "none"}`,
    },
    {
      id: "verdicts_declared",
      status:
        has("verdict_missing") + has("verdict_invalid") + has("verdict_duplicate") + has("verdict_entry_invalid") === 0
          ? "passed"
          : "failed",
      detail: `${has("verdict_missing")} missing, ${has("verdict_duplicate")} duplicated, ${has("verdict_invalid") + has("verdict_entry_invalid")} invalid`,
    },
    {
      id: "published_verdicts_on_the_wire",
      status:
        has("verdict_field_not_on_the_wire") +
          has("verdict_field_not_on_the_mod_record") +
          has("verdict_field_outside_entity_rows") +
          has("verdict_field_without_witness") ===
        0
          ? "passed"
          : "failed",
      detail: `${has("verdict_field_not_on_the_wire")} field(s) no row carries, ${has("verdict_field_not_on_the_mod_record")} absent from the Mod record, ${has("verdict_field_without_witness")} without a builder witness, ${has("verdict_field_outside_entity_rows")} on another entity's row`,
    },
    {
      id: "absent_verdicts_expire",
      status:
        has("absent_entry_unexplained") +
          has("absent_entry_without_expiry") +
          has("absent_entry_expired") +
          has("absent_entry_unknown_family") ===
        0
          ? "passed"
          : "failed",
      detail: `${has("absent_entry_unexplained")} unexplained, ${has("absent_entry_without_expiry")} without a checked expiry, ${has("absent_entry_expired")} expired, ${has("absent_entry_unknown_family")} with an unknown family`,
    },
    {
      id: "verdicts_refer_to_live_properties",
      status: has("verdict_for_absent_property") === 0 ? "passed" : "failed",
      detail: `${has("verdict_for_absent_property")} verdict(s) for a property the engine no longer declares`,
    },
    {
      id: "no_unmeasured_property",
      status: reading.counts.not_measured === 0 ? "passed" : "failed",
      detail: `${reading.counts.not_measured} propert(y|ies) with no verdict`,
    },
    ...(reading.renderCheck
      ? [
          {
            id: "published_state_rendered",
            status:
              has("verdict_published_field_not_rendered") + has("rendered_row_uses_boolean_noise") === 0
                ? "passed"
                : "failed",
            detail: `${reading.renderCheck.rendered}/${reading.renderCheck.checked} published row state field(s) rendered sparsely (${has("verdict_published_field_not_rendered")} unrendered, ${has("rendered_row_uses_boolean_noise")} boolean noise)`,
          },
        ]
      : []),
  ];
}

function main(argv) {
  const decompileRoot = argv.includes("--decompile-root")
    ? resolve(argv[argv.indexOf("--decompile-root") + 1])
    : resolve(ROOT, STARDEW_DECOMPILE_ROOT_RELATIVE_PATH);
  const reading = readVerdictTable();
  if (reading.table === null) {
    process.stdout.write(`instance_property_coverage_skipped: ${reading.reason}\n`);
    process.stdout.write(
      `${JSON.stringify({ gate: "stardew_instance_property_coverage/v1", status: "blocked", population: 0, checks: [{ id: "verdict_table_readable", status: "blocked", detail: reading.reason }] })}\n`,
    );
    return 0;
  }
  const vocabularyPath = resolve(ROOT, HOST_VOCABULARY_PATH);
  const vocabularySource = existsSync(vocabularyPath) ? readFileSync(vocabularyPath, "utf8") : "";
  const lookupPath = resolve(ROOT, HOST_LOOKUP_PATH);
  const lookupSource = existsSync(lookupPath) ? readFileSync(lookupPath, "utf8") : "";
  // THE RENDERING HALF NEEDS NO ENGINE, so it runs on every invocation and not only under `--render-only`: a published
  // field no renderer reads is a fact the companion pays for on the wire and never sees, and the mode that measured it
  // was reachable only by hand. `--render-only` stays as the way to ask that question alone.
  const renderReading = judgePublishedRowRendering({
    verdicts: reading.table.verdicts,
    vocabularySource,
    lookupSource,
  });
  if (argv.includes("--render-only")) {
    process.stdout.write(
      `published_row_rendering examined=${renderReading.checked} rendered=${renderReading.rendered} findings=${renderReading.findings.length}\n`,
    );
    for (const f of renderReading.findings) process.stdout.write(`${f.code}:${f.property}:${f.detail}\n`);
    return renderReading.findings.length === 0 ? 0 : 1;
  }
  if (!existsSync(decompileRoot)) {
    process.stdout.write(`instance_property_coverage_skipped: needs ${STARDEW_DECOMPILE_ROOT_RELATIVE_PATH}\n`);
    // The rendering half was still measured above: on a checkout without the decompiled engine the engine half is
    // `not_measured` and the render verdict is what this gate can say. A rendering finding blocks here rather than being
    // hidden behind the missing engine - a field the Host never prints is a defect in THIS tree, not in a decompile.
    process.stdout.write(
      `${JSON.stringify({
        gate: "stardew_instance_property_coverage/v1",
        status: renderReading.findings.length === 0 ? "not_measured" : "failed",
        population: 0,
        checks: [
          {
            id: "decompiled_engine_present",
            status: "not_measured",
            detail: `${STARDEW_DECOMPILE_ROOT_RELATIVE_PATH} is absent, so no property population can be derived`,
          },
          {
            id: "published_state_rendered",
            status: renderReading.findings.length === 0 ? "passed" : "failed",
            detail: `${String(renderReading.rendered)}/${String(renderReading.checked)} published row state field(s) rendered sparsely (${String(renderReading.findings.length)} finding(s))`,
          },
        ],
      })}\n`,
    );
    if (renderReading.findings.length > 0) {
      for (const f of renderReading.findings) process.stdout.write(`${f.code}:${f.property}:${f.detail}\n`);
      return 1;
    }
    return 0;
  }
  const snapshotArgument = argv.includes("--snapshot") ? resolve(argv[argv.indexOf("--snapshot") + 1]) : null;
  const snapshot = snapshotArgument === null ? null : findSnapshot(JSON.parse(readFileSync(snapshotArgument, "utf8")));
  const builders = modSources();
  const measured = measure({
    types: engineTypes({ root: decompileRoot }),
    table: reading.table,
    schema: JSON.parse(readFileSync(resolve(ROOT, OBSERVATION_SCHEMA_PATH), "utf8")),
    models: builders.filter((text) => /\brecord\s+Bridge[A-Z]/u.test(text)),
    builders,
    snapshot,
    vocabularySource,
    lookupSource,
  });
  const only = argv.includes("--type") ? argv[argv.indexOf("--type") + 1] : null;
  const findings =
    only === null
      ? measured.findings
      : measured.findings.filter((finding) => measured.properties.get(finding.property)?.entity === only);

  if (argv.includes("--json")) {
    process.stdout.write(
      `${JSON.stringify(
        {
          gate: "stardew_instance_property_coverage/v1",
          typesExamined: measured.typesExamined,
          basesExamined: measured.basesExamined,
          properties: [...measured.properties.values()].map((property) => ({ ...property })),
          discriminators: measured.discriminators,
          remainder: measured.remainder,
          counts: measured.counts,
          findings,
          absentEntities: measured.absentEntities,
        },
        null,
        2,
      )}\n`,
    );
    return findings.length === 0 ? 0 : 1;
  }

  process.stdout.write(
    `engine types examined ${measured.typesExamined} (+${measured.basesExamined} engine bases) · instance properties ${measured.properties.size} · discriminators ${measured.discriminators}` +
      ` · remainder ${measured.remainder.types} engine types (${measured.remainder.withState} with per-instance state) outside these chains\n`,
  );
  if (measured.absentEntities.length > 0)
    process.stdout.write(
      `entity_not_in_engine: ${measured.absentEntities.join(", ")} - declared in ${VERDICT_TABLE_PATH} and this decompiled tree declares no such class\n`,
    );
  if (measured.undeclaredTypes.length > 0)
    process.stdout.write(
      `chain_type_undeclared: ${measured.undeclaredTypes.join(", ")} - reached through a declared entity and described by no row-family list\n`,
    );
  process.stdout.write(
    `properties examined ${measured.properties.size} · published ${measured.counts.published} · deliberately absent ${measured.counts.deliberately_absent} · not measured ${measured.counts.not_measured}\n`,
  );
  for (const finding of findings) process.stdout.write(`${finding.code}:${finding.property}:${finding.detail}\n`);
  const checks = buildChecks({ ...measured, findings });
  let status = "failed";
  if (measured.properties.size === 0) status = "blocked";
  else if (findings.length === 0) status = "passed";
  process.stdout.write(
    `${JSON.stringify({ gate: "stardew_instance_property_coverage/v1", status, population: measured.properties.size, checks })}\n`,
  );
  return status === "passed" ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
