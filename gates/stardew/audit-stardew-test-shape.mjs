// Which tests in GameBuddy.Stardew.Integration.Tests pin repository source text?
//
// THE DEFINITION (one sentence, repeated in the project README and the commit):
//   A source-shape pin is a test whose body reads a repository file
//   (File.ReadAllText/ReadAllLines/ReadAllBytes) and asserts on its text
//   (Should().Contain/NotContain) instead of constructing and calling product code.
//
// A test that reaches the file through a helper declared in the same file counts too -
// the read and the assertion are the same act whether they are written inline or one
// call away. A test whose assertion is hidden inside a custom helper the reader cannot
// see through (`AssertLinesContain(...)`, `AssertRunner(...)`) is AMBIGUOUS: the
// sentence cannot decide it, so the file is reported and left alone.
//
// The population is derived from file content on every run, never from a list, so a new
// file is classified the moment it exists.

export const gateDeclaration = {
  id: "audit-stardew-test-shape",
  domain: "stardew",
  tier: "l0",
  kind: "contract",
};

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { stripComments } from "../../tools/lib/gate-preamble.mjs";
export { stripComments };

/** Test attributes this tree runs: xUnit facts/theories, the custom game-folder fact, and FsCheck properties. */
const TEST_ATTRIBUTE = /\[(?:Fact|Theory|Property|GameFolderFact)\b[^\]]*\]/g;

/**
 * Blank C# comments and string, character and raw literals while preserving newlines, so an attribute or brace inside
 * a literal is never read as code. A `[Fact]` inside a fixture string is not a test; a verbatim regex literal that
 * happens to spell `"""` is not a raw string delimiter.
 */
function blankStructure(source) {
  const BACKSLASH = String.fromCharCode(92);
  const isNewline = (character) => character === String.fromCharCode(10) || character === String.fromCharCode(13);
  const charEndAt = (start) => {
    let cursor = start + 1;
    while (cursor < source.length) {
      if (source[cursor] === BACKSLASH) {
        cursor += 2;
        continue;
      }
      if (source[cursor] === "'") return cursor + 1;
      cursor++;
    }
    return source.length;
  };
  function stringEndAt(start) {
    const character = source[start];
    let quote = -1;
    let prefix = "";
    if (character === '"') quote = start;
    else if (character === "@" || character === "$") {
      let cursor = start;
      while (cursor < source.length && (source[cursor] === "@" || source[cursor] === "$")) cursor++;
      if (source[cursor] === '"') {
        quote = cursor;
        prefix = source.slice(start, cursor);
      }
    }
    if (quote === -1) return null;
    const verbatim = prefix.includes("@");
    const interpolated = prefix.includes("$");
    let run = 0;
    while (source[quote + run] === '"') run++;
    if (!verbatim && run >= 3) {
      let cursor = quote + run;
      while (cursor < source.length) {
        if (source[cursor] !== '"') {
          cursor++;
          continue;
        }
        let closingRun = 0;
        while (source[cursor + closingRun] === '"') closingRun++;
        if (closingRun >= run) return cursor + closingRun;
        cursor += closingRun;
      }
      return source.length;
    }
    let cursor = quote + 1;
    while (cursor < source.length) {
      const current = source[cursor];
      if (verbatim) {
        if (current === '"' && source[cursor + 1] === '"') {
          cursor += 2;
          continue;
        }
        if (current === '"') return cursor + 1;
        cursor++;
        continue;
      }
      if (current === BACKSLASH) {
        cursor += 2;
        continue;
      }
      if (interpolated && current === "{") {
        if (source[cursor + 1] === "{") {
          cursor += 2;
          continue;
        }
        cursor = codeEndAt(cursor + 1);
        continue;
      }
      if (current === '"') return cursor + 1;
      cursor++;
    }
    return source.length;
  }
  function codeEndAt(from) {
    let depth = 1;
    let cursor = from;
    while (cursor < source.length) {
      const current = source[cursor];
      if (current === "/" && source[cursor + 1] === "/") {
        while (cursor < source.length && !isNewline(source[cursor])) cursor++;
        continue;
      }
      if (current === "/" && source[cursor + 1] === "*") {
        const close = source.indexOf("*/", cursor + 2);
        cursor = close === -1 ? source.length : close + 2;
        continue;
      }
      if (current === "'") {
        cursor = charEndAt(cursor);
        continue;
      }
      const literalEnd = stringEndAt(cursor);
      if (literalEnd !== null) {
        cursor = literalEnd;
        continue;
      }
      if (current === "{") depth++;
      else if (current === "}") {
        depth--;
        if (depth === 0) return cursor + 1;
      }
      cursor++;
    }
    return source.length;
  }
  const characters = source.split("");
  const blank = (from, to) => {
    for (let cursor = from; cursor < to; cursor++) {
      if (!isNewline(characters[cursor])) characters[cursor] = " ";
    }
  };
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (character === "/" && source[index + 1] === "/") {
      let end = index + 2;
      while (end < source.length && !isNewline(source[end])) end++;
      blank(index, end);
      index = end;
      continue;
    }
    if (character === "/" && source[index + 1] === "*") {
      const close = source.indexOf("*/", index + 2);
      const end = close === -1 ? source.length : close + 2;
      blank(index, end);
      index = end;
      continue;
    }
    if (character === "'") {
      const end = charEndAt(index);
      blank(index, end);
      index = end;
      continue;
    }
    const end = stringEndAt(index);
    if (end !== null) {
      blank(index, end);
      index = end;
      continue;
    }
    index++;
  }
  return characters.join("");
}
import { fileURLToPath } from "node:url";

export const TRAIT = '[Trait("kind", "source-shape")]';
export const MIXED_MARKER = "// MIXED SHAPE AND BEHAVIOUR:";
export const SHAPE_FILE_SUFFIX = "SourceShapeTests.cs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PROJECT_DIRECTORY = path.join(ROOT, "integrations", "stardew", "tests", "GameBuddy.Stardew.Integration.Tests");

const READS_REPOSITORY_FILE = /\bFile\.(?:ReadAllText|ReadAllLines|ReadAllBytes)\s*\(/;
const ASSERTS_ON_TEXT = /\.Should\(\)\.(?:Contain|NotContain)\(/;
/**
 * Any FluentAssertions call at all.
 *
 * A test that reads repository source and then asserts on a SET it parsed out of that text (`engine.Should().BeEmpty()`
 * after collecting the switch arms) is still pinning the source's shape - the assertion is about a derived value, not
 * about behaviour of the product. Labelling it `behaviour` is wrong in the other direction: it would let a real shape
 * pin wear a behaviour name. Such tests are `ambiguous`: reported, and the file is left alone, because the sentence
 * cannot say from the text alone whether the derivation is the point.
 */
const ASSERTS_ANYTHING = /\.Should\(\)\./;

function matchingBrace(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    // Skip string and character literals: `'}'` and `"{"` are text, not braces.
    if (text[index] === '"' || text[index] === "'") {
      const quote = text[index];
      index++;
      while (index < text.length && text[index] !== quote) {
        if (text[index] === "\\") index++;
        index++;
      }
      continue;
    }
    if (text[index] === "{") depth++;
    else if (text[index] === "}") {
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

const NOT_A_METHOD = new Set([
  "if",
  "for",
  "foreach",
  "while",
  "switch",
  "catch",
  "using",
  "return",
  "new",
  "nameof",
  "typeof",
  "when",
  "lock",
  "fixed",
]);

/**
 * Keywords that can precede an identifier and a `(` at a CALL site: `new Foo(`, `return Foo(`, `await Foo(`. They are
 * never a return type, so an identifier after one is not a declaration.
 */
const CALL_CONTEXT_KEYWORDS = new Set([
  "new",
  "return",
  "await",
  "throw",
  "yield",
  "else",
  "in",
  "is",
  "as",
  "when",
  "where",
  "nameof",
  "typeof",
  "sizeof",
  "default",
  "case",
  "do",
  "using",
  "lock",
  "if",
  "for",
  "foreach",
  "while",
  "switch",
  "catch",
  "not",
  "and",
  "or",
  "select",
  "from",
  "let",
  "orderby",
  "group",
  "join",
  "on",
  "equals",
  "into",
  "stackalloc",
]);

/**
 * Whether the identifier at `index` is a METHOD DECLARATION rather than a call site.
 *
 * The scanner used to take the first `name(` match in the file as the body, so a test that CALLED a helper declared
 * below it registered the call site instead - and when that call sat in an argument list whose lambda contained `=>`,
 * the lambda became the helper's body and the real declaration was never read. A declaration is preceded by its return
 * type (a word, or a type closed by `>`, `]` or `?`); a call is preceded by `(`, `.`, `,`, `=`, an operator or a
 * call-context keyword like `new` / `return` / `await`.
 */
function isMethodDeclaration(stripped, index) {
  let before = index - 1;
  while (before >= 0 && /\s/.test(stripped[before])) before--;
  if (before < 0) return false;
  const previous = stripped[before];
  if (/[A-Za-z0-9_]/.test(previous)) {
    let start = before;
    while (start >= 0 && /[A-Za-z0-9_]/.test(stripped[start])) start--;
    return !CALL_CONTEXT_KEYWORDS.has(stripped.slice(start + 1, before + 1));
  }
  if (previous === ">" || previous === "]" || previous === "?") {
    // `List<string> Name(` / `string[] Name(` / `string? Name(`: the marker binds to the type, with no space before it.
    return before > 0 && !/\s/.test(stripped[before - 1]);
  }
  return false;
}

/** `name -> body` for every method declared in one file. The first declaration of a name wins. */
export function methodBodies(stripped) {
  const bodies = new Map();
  for (const match of stripped.matchAll(/([A-Za-z_]\w*)\s*(?:<[^;{}<>]*>)?\s*\(/g)) {
    const name = match[1];
    if (NOT_A_METHOD.has(name)) continue;
    if (!isMethodDeclaration(stripped, match.index)) continue;
    let index = match.index + match[0].length - 1;
    let parens = 0;
    for (; index < stripped.length; index++) {
      if (stripped[index] === "(") parens++;
      else if (stripped[index] === ")") {
        parens--;
        if (parens === 0) break;
      }
    }
    if (parens !== 0) continue;
    const rest = stripped.slice(index + 1);
    const arrow = rest.search(/=>/);
    const brace = rest.indexOf("{");
    const semicolon = rest.indexOf(";");
    let body;
    if (arrow !== -1 && (brace === -1 || arrow < brace) && (semicolon === -1 || arrow < semicolon)) {
      body = rest.slice(arrow + 2, semicolon === -1 ? rest.length : semicolon + 1);
    } else if (brace !== -1 && (semicolon === -1 || brace < semicolon)) {
      const open = index + 1 + brace;
      const close = matchingBrace(stripped, open);
      if (close === -1) continue;
      body = stripped.slice(open, close + 1);
    } else continue;
    if (!bodies.has(name)) bodies.set(name, body);
  }
  return bodies;
}

/** Every `[Fact]`/`[Theory]` method in one file: its name and the body declared under that name. */
export function testMethods(stripped, bodies) {
  const starts = [...stripped.matchAll(TEST_ATTRIBUTE)].map((match) => match.index);
  return starts.map((start, position) => {
    const slice = stripped.slice(start, starts[position + 1] ?? stripped.length);
    const signature = slice.match(
      /\b(?:public|internal)\s+(?:static\s+|async\s+|override\s+)*[\w<>\[\],\.\?\s]+?\s([A-Za-z_]\w*)\s*\(/,
    );
    const name = signature?.[1] ?? `#${position + 1}`;
    return { name, body: bodies.get(name) ?? slice };
  });
}

/** Names in this file whose body reaches a repository-file read, following same-file calls. */
function sourceReadingHelpers(bodies) {
  const reading = new Set();
  for (const [name, body] of bodies) if (READS_REPOSITORY_FILE.test(body)) reading.add(name);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, body] of bodies) {
      if (reading.has(name)) continue;
      for (const call of body.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
        if (!reading.has(call[1])) continue;
        reading.add(name);
        grew = true;
        break;
      }
    }
  }
  return reading;
}

const calledNames = (text) => [...text.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)].map((match) => match[1]);

/**
 * Classify one file.
 *
 * - `pinCount`: tests that read repository source and assert `Contain`/`NotContain` on it.
 * - `ambiguous`: tests that read repository source but whose assertion lives in a custom
 *   helper (a same-file method holding the `Should().Contain`), so the sentence cannot say
 *   whether they are pins. The caller reports these and leaves the file alone.
 */
export function classifySource(source, fileName) {
  const stripped = blankStructure(source);
  const bodies = methodBodies(stripped);
  const tests = testMethods(stripped, bodies);
  const reading = sourceReadingHelpers(bodies);

  const rows = tests.map((test) => {
    const reads = READS_REPOSITORY_FILE.test(test.body) || calledNames(test.body).some((name) => reading.has(name));
    if (!reads) return { name: test.name, kind: "behaviour" };
    if (ASSERTS_ON_TEXT.test(test.body)) return { name: test.name, kind: "pin" };
    const assertsInHelper = calledNames(test.body).some((name) => ASSERTS_ON_TEXT.test(bodies.get(name) ?? ""));
    if (assertsInHelper) return { name: test.name, kind: "ambiguous" };
    // Reads the source and asserts on something derived from it, without pinning the text itself.
    if (ASSERTS_ANYTHING.test(test.body)) return { name: test.name, kind: "ambiguous" };
    return { name: test.name, kind: "behaviour" };
  });

  const pinCount = rows.filter((row) => row.kind === "pin").length;
  const ambiguous = rows.filter((row) => row.kind === "ambiguous").map((row) => row.name);
  const kind =
    rows.length === 0
      ? "no-tests"
      : ambiguous.length > 0
        ? "ambiguous"
        : pinCount === 0
          ? "behaviour-only"
          : pinCount === rows.length
            ? "shape-only"
            : "mixed";
  return {
    file: fileName,
    kind,
    pinCount,
    testCount: rows.length,
    trait: source.includes(TRAIT),
    ambiguous,
    classComments: classComments(source),
    className: className(source),
  };
}

function className(source) {
  const match = source.match(
    /^\s*(?:\[[^\]]*\]\s*)*(?:public|internal)\s+(?:sealed\s+|static\s+|partial\s+|abstract\s+)*class\s+(\w+)/m,
  );
  return match?.[1] ?? null;
}

/** The comment lines directly above the first class declaration. */
function classComments(source) {
  const lines = source.split(/\r?\n/);
  const declaration = lines.findIndex((line) =>
    /^\s*(?:\[[^\]]*\]\s*)*(?:public|internal)\s+(?:sealed\s+|static\s+|partial\s+|abstract\s+)*class\s+\w+/.test(line),
  );
  if (declaration === -1) return [];
  const comments = [];
  for (let index = declaration - 1; index >= 0; index--) {
    const trimmed = lines[index].trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("[")) {
      comments.unshift(trimmed);
      continue;
    }
    break;
  }
  return comments;
}

const WHY = 80;

export function auditStardewTestShape({ directory = PROJECT_DIRECTORY } = {}) {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".cs"))
    .sort();
  const rows = files.map((name) => classifySource(readFileSync(path.join(directory, name), "utf8"), name));
  const findings = [];

  for (const row of rows) {
    if (row.kind === "no-tests" || row.kind === "ambiguous") continue;
    if (row.kind === "behaviour-only") {
      if (row.trait)
        findings.push({
          file: row.file,
          rule: "trait_misdescribes",
          detail: `none of its ${row.testCount} tests pins source text, so ${TRAIT} would misdescribe what they do`,
        });
      continue;
    }
    if (row.kind === "shape-only") {
      if (!row.trait)
        findings.push({
          file: row.file,
          rule: "trait_missing",
          detail: `all ${row.testCount} of its tests pin source text, so the class must carry ${TRAIT}`,
        });
      if (!row.file.endsWith(SHAPE_FILE_SUFFIX))
        findings.push({
          file: row.file,
          rule: "name_not_shape",
          detail: `all ${row.testCount} of its tests pin source text, so the file must be named *${SHAPE_FILE_SUFFIX}`,
        });
      continue;
    }
    if (row.trait)
      findings.push({
        file: row.file,
        rule: "trait_misdescribes",
        detail: `${row.testCount - row.pinCount} of its ${row.testCount} tests exercise behaviour, so ${TRAIT} would misdescribe them`,
      });
    const marker = row.classComments.find((comment) => comment.startsWith(MIXED_MARKER));
    if (marker === undefined)
      findings.push({
        file: row.file,
        rule: "mixed_unstated",
        detail: `mixes ${row.pinCount} source-shape pins with ${row.testCount - row.pinCount} behaviour tests, so a "${MIXED_MARKER} ..." line must say so above the class`,
      });
    else if (marker.slice(MIXED_MARKER.length).trim().length < WHY)
      findings.push({
        file: row.file,
        rule: "mixed_why_missing",
        detail: `"${MIXED_MARKER}" needs ${WHY}+ characters saying why this file holds both kinds`,
      });
  }

  const count = (kind) => rows.filter((row) => row.kind === kind).length;
  return {
    fileCount: rows.length,
    shapeOnly: count("shape-only"),
    mixed: count("mixed"),
    behaviourOnly: count("behaviour-only"),
    ambiguous: count("ambiguous"),
    noTests: count("no-tests"),
    pins: rows.reduce((total, row) => total + row.pinCount, 0),
    tests: rows.reduce((total, row) => total + row.testCount, 0),
    rows,
    findings: findings.sort((left, right) => `${left.file}${left.rule}`.localeCompare(`${right.file}${right.rule}`)),
  };
}

function main() {
  const report = auditStardewTestShape();
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.findings.length === 0 ? 0 : 1;
  }
  if (process.argv.includes("--list")) {
    for (const kind of ["shape-only", "mixed", "behaviour-only", "ambiguous"]) {
      console.log(`--- ${kind}`);
      for (const row of report.rows.filter((candidate) => candidate.kind === kind)) {
        const why = row.ambiguous.length > 0 ? ` (${row.ambiguous.join(", ")})` : "";
        console.log(`  ${row.file} ${row.pinCount}/${row.testCount}${why}`);
      }
    }
    return report.findings.length === 0 ? 0 : 1;
  }
  console.log(
    `integration test files: ${report.fileCount} - ${report.tests} tests, ${report.pins} of them source-shape pins`,
  );
  console.log(
    `shape-only ${report.shapeOnly} | mixed ${report.mixed} | behaviour-only ${report.behaviourOnly} | ambiguous ${report.ambiguous} | no tests ${report.noTests}`,
  );
  if (report.findings.length === 0) {
    console.log("shape: ok (every class states which kind it holds)");
    return 0;
  }
  console.log(`shape: ${report.findings.length} finding(s)`);
  for (const finding of report.findings) console.log(`  [${finding.rule}] ${finding.file}: ${finding.detail}`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
