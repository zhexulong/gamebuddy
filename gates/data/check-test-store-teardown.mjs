#!/usr/bin/env node
/**
 * Gate for "a test opened a file-handle resource and never closed it".
 *
 * The incident: every test in `host/src/tavern/chat-thread-store.presentation.private.test.ts` opened its
 * own chat-thread store and none of them was ever closed. `removeTestRoot` then called a recursive
 * `fs.rm` on a directory holding the live continuity SQLite files (`tavern.sqlite`, `-wal`, `-shm`),
 * and on Windows that `rm` neither failed nor resolved: it sat pending for 12 s, then 60 s+, while
 * `node:test` waited for the first test to finish. The runner printed `TAP version 13` and hung for
 * four minutes with no result line at all - a cleanup slip that reads as a hung test runner. That
 * file now opens every store through one `openStore()` helper that registers it, and closes them all
 * before the root is deleted: 11 tests, 11 pass.
 *
 * The class is "a test owns a resource that holds a file handle". What makes that decidable without
 * a hand-written list of constructors is that the set of *openers* is derived:
 *
 *   - a production module that constructs a file-backed SQLite handle (`new DatabaseSync(<path>)`,
 *     never `:memory:`) contributes its exported declarations that contain that construction -
 *     today `createChatThreadStore` (tavern/chat-thread-store.ts) and `openProductionContinuityStore`
 *     (continuity-semantic-store/continuity-semantic-production-store.ts). A third store module is
 *     covered the day it lands, with no gate change;
 *   - a `*.test.ts` that opens the SQLite file itself (`new DatabaseSync(path)`) is counted the same
 *     way.
 *
 * The rule is a per-file ratchet: the baseline records how many store-opening lines each committed
 * test file has today, a file may not exceed its recorded count, and a file with no baseline entry
 * has an allowance of zero. So a new test cannot open a store at all until someone records the
 * opening deliberately - which is the point: an opener belongs either in a registered helper (and
 * the recording names it) or in a `*.test-support.ts` module, which is out of scope because owning
 * a registry is the *fix*, not the defect.
 *
 * The one exemption, and it is the false-positive boundary: a construction inside an argument to
 * `assert.throws(...)` / `assert.rejects(...)` is not counted. The construction is expected to
 * throw - `assert.throws(() => openProductionContinuityStore({ runtimeRoot: root }),
 * /unsupported_production_store_schema/)` - so no handle escapes to be closed. That is the only
 * shape where constructing a store inside a test is right; anything else must be registered.
 *
 * What it deliberately does not claim:
 *
 *   - The count is per file, not per handle. A file whose recorded count is higher than one may add
 *     another store without a baseline change as long as it stays under the number, and a file that
 *     already closes what it opens is not proven to close the *next* one. Matching each handle to
 *     its close site needs dataflow analysis, and its false findings are what gets a gate deleted;
 *     this one is a ratchet on the class, and it stops the class from growing.
 *   - The recorded counts include the files that leak today. This gate does not fix them: each of
 *     those test files belongs to another change, and a rule that is red on arrival for twenty-five
 *     files gets turned off. Growth is what fails, reductions are free.
 *   - A construction site is one source *line*, so two openings written on one line count once (the
 *     incident file's ternary is one line and one registered helper). Under-counting by formatting
 *     is deliberate; over-counting would churn on a reflow.
 *   - The derivation needs the construction to sit inside an exported `function`/`const` declaration
 *     whose body brace follows its parameter list. A store opened by some other shape is not derived
 *     - the gate's suite asserts the derived set for this tree, so a widening is visible.
 *   - Uncommitted test files are skipped: a lane's in-flight file is not a landed one, and several
 *     lanes work in one worktree. `--include-dirty` runs the raw predicate, which is what CI sees.
 *
 * Usage:
 *   node tools/check-test-store-teardown.mjs                   # ratchet
 *   node tools/check-test-store-teardown.mjs --update           # re-record, in its own commit
 *   node tools/check-test-store-teardown.mjs --include-dirty    # raw predicate (what CI runs)
 *   node tools/check-test-store-teardown.mjs <scopeDir> [--baseline <file>]
 *     Both are for the gate's own test: a throwaway scope with a planted construction, and the
 *     baseline it is compared against.
 * red-proof: inject  a throwaway scope whose test opens `new DatabaseSync(<file path>)` with no baseline entry ->
 * *                    `test_store_teardown_failed new=1` naming `<file>: 0 -> 1 store-opening line(s)`, exit 1
 * *                    (tools/check-test-store-teardown.mjs, the ratchet this marker names)
 */

export const gateDeclaration = {
  id: "check-test-store-teardown",
  domain: "data",
  tier: "l2",
  kind: "ratchet",
};

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { isProductionSource, isTestSource, listSources, sourcePath } from "../../tools/lib/host-production-sources.mjs";
import { loadHostTypeScript } from "../../tools/lib/gate-preamble.mjs";
import { runWhenEntry } from "../../tools/scripts/cli-entry.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
export const HOST_SOURCE = join(REPOSITORY_ROOT, "host", "src");
const BASELINE_PATH = join(REPOSITORY_ROOT, "tools", "test-store-teardown-baseline.json");
const typescript = loadHostTypeScript(REPOSITORY_ROOT);

function parseSource(text, fileName = "source.ts") {
  return typescript.createSourceFile(fileName, text, typescript.ScriptTarget.Latest, true, typescript.ScriptKind.TS);
}

function isExported(node) {
  return node.modifiers?.some((modifier) => modifier.kind === typescript.SyntaxKind.ExportKeyword) === true;
}

function isDefaultExported(node) {
  return node.modifiers?.some((modifier) => modifier.kind === typescript.SyntaxKind.DefaultKeyword) === true;
}

/** A SQLite handle on a real file; `:memory:` holds no file handle to leak. */
function isFileBackedConstruction(node) {
  if (!typescript.isNewExpression(node)) return false;
  if (!typescript.isIdentifier(node.expression) || node.expression.text !== "DatabaseSync") return false;
  const [first] = node.arguments ?? [];
  if (first === undefined) return true;
  return !(typescript.isStringLiteralLike(first) && first.text === ":memory:");
}

function containsFileBackedConstruction(root) {
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (isFileBackedConstruction(node)) {
      found = true;
      return;
    }
    typescript.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

function isFunctionValue(node) {
  let current = node;
  while (typescript.isParenthesizedExpression(current)) current = current.expression;
  return typescript.isArrowFunction(current) || typescript.isFunctionExpression(current);
}

/**
 * The store openers of a production tree: `module -> exported declaration names` that contain a
 * file-backed SQLite construction, plus the union of those names.
 */
export function deriveStoreOpeners(root) {
  const modules = new Map();
  const names = new Set();
  for (const file of listSources(root)) {
    const rel = sourcePath(root, file);
    if (!isProductionSource(rel)) continue;
    const text = readFileSync(file, "utf8");
    if (!text.includes("DatabaseSync")) continue;
    const sourceFile = parseSource(text, file);
    const found = [];
    const record = (name, container) => {
      if (name === undefined || !typescript.isIdentifier(name) || !containsFileBackedConstruction(container)) return;
      found.push(name.text);
      names.add(name.text);
    };
    const visit = (node) => {
      if (typescript.isFunctionDeclaration(node) && isExported(node) && !isDefaultExported(node)) {
        record(node.name, node);
        return;
      }
      if (typescript.isVariableStatement(node) && isExported(node) && !isDefaultExported(node)) {
        for (const declaration of node.declarationList.declarations) {
          if (declaration.initializer === undefined || !isFunctionValue(declaration.initializer)) continue;
          record(declaration.name, declaration);
        }
        return;
      }
      typescript.forEachChild(node, visit);
    };
    visit(sourceFile);
    if (found.length > 0) modules.set(rel, found);
  }
  return { modules, names };
}

/** The line numbers of every `.close(...)` call site in a source, for the reader's context. */
export function closeLines(text) {
  const sourceFile = parseSource(text);
  const lines = [];
  const visit = (node) => {
    if (typescript.isCallExpression(node)) {
      const callee = node.expression;
      if (typescript.isPropertyAccessExpression(callee) && callee.name.text === "close")
        lines.push(sourceFile.getLineAndCharacterOfPosition(callee.name.getStart(sourceFile)).line + 1);
    }
    typescript.forEachChild(node, visit);
  };
  visit(sourceFile);
  return lines;
}

/** Character ranges that lie inside an `assert.throws(...)` / `assert.rejects(...)` argument. */
function throwAssertionRanges(sourceFile) {
  const ranges = [];
  const visit = (node) => {
    if (typescript.isCallExpression(node)) {
      const callee = node.expression;
      if (
        typescript.isPropertyAccessExpression(callee) &&
        typescript.isIdentifier(callee.expression) &&
        callee.expression.text === "assert" &&
        (callee.name.text === "throws" || callee.name.text === "rejects")
      )
        ranges.push([node.getStart(sourceFile), node.getEnd()]);
    }
    typescript.forEachChild(node, visit);
  };
  visit(sourceFile);
  return ranges;
}

/** The 1-based lines of a source that open a store, excluding asserted throws. */
export function openingLines(text, openers) {
  if (!text.includes("DatabaseSync") && openers.every((name) => !text.includes(name))) return [];
  const sourceFile = parseSource(text);
  const ranges = throwAssertionRanges(sourceFile);
  const openerNames = new Set(openers);
  const offsets = new Set();
  const visit = (node) => {
    if (isFileBackedConstruction(node)) offsets.add(node.getStart(sourceFile));
    if (typescript.isCallExpression(node)) {
      const callee = node.expression;
      if (typescript.isIdentifier(callee) && openerNames.has(callee.text)) offsets.add(callee.getStart(sourceFile));
      else if (typescript.isPropertyAccessExpression(callee) && openerNames.has(callee.name.text))
        offsets.add(callee.name.getStart(sourceFile));
    }
    typescript.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...offsets]
    .filter((offset) => !ranges.some(([start, end]) => offset > start && offset < end))
    .map((offset) => sourceFile.getLineAndCharacterOfPosition(offset).line + 1)
    .filter((line, index, lines) => lines.indexOf(line) === index)
    .sort((left, right) => left - right);
}

/** Every test file's store-opening lines, keyed by source-relative path. */
export function inspect({ root = HOST_SOURCE, uncommitted = new Set() } = {}) {
  const { modules, names } = deriveStoreOpeners(root);
  const openers = [...names].sort();
  const openings = {};
  const closes = {};
  for (const file of listSources(root)) {
    const rel = sourcePath(root, file);
    if (!isTestSource(rel) || uncommitted.has(rel)) continue;
    const text = readFileSync(file, "utf8");
    const lines = openingLines(text, openers);
    if (lines.length === 0) continue;
    openings[rel] = lines;
    closes[rel] = closeLines(text).length;
  }
  return { modules, openers, openings, closes };
}

/** The files whose store-opening line count grew past the recorded one. */
export function ratchet({ baseline, openings }) {
  return Object.keys(openings)
    .filter((file) => openings[file].length > (baseline.openings[file] ?? 0))
    .sort();
}

/** `host/src`-relative paths of every file git reports as changed or untracked. */
export function uncommittedSources({ repo = REPOSITORY_ROOT } = {}) {
  const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
  });
  const files = new Set();
  for (const line of status.split(/\r?\n/u)) {
    if (line.length < 4) continue;
    let path = line.slice(3).trim();
    const arrow = path.indexOf(" -> ");
    if (arrow >= 0) path = path.slice(arrow + 4);
    path = path.replace(/^"|"$/gu, "").replace(/\\/gu, "/");
    if (path.startsWith("host/src/")) files.add(path.slice("host/src/".length));
  }
  return files;
}

function parseArguments(argv) {
  let scope;
  let baselinePath = BASELINE_PATH;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--baseline") {
      baselinePath = resolve(argv[++index]);
      continue;
    }
    if (argument.startsWith("--")) continue;
    scope ??= resolve(argument);
  }
  return { root: scope ?? HOST_SOURCE, baselinePath };
}

function counts(entries) {
  const result = {};
  for (const [file, lines] of Object.entries(entries)) result[file] = lines.length;
  return result;
}

function main(argv) {
  const update = argv.includes("--update");
  const includeDirty = update || argv.includes("--include-dirty");
  const { root, baselinePath } = parseArguments(argv);
  const uncommitted = includeDirty ? new Set() : uncommittedSources();
  const { modules, openers, openings, closes } = inspect({ root, uncommitted });

  process.stdout.write(`test_store_teardown_openers=${openers.length} ${openers.join(",")}\n`);
  for (const [module, names] of modules) process.stdout.write(`  ${module}: ${names.join(", ")}\n`);

  if (update) {
    const baseline = {
      note: "Store-opening source lines per committed host/src test file. Update deliberately, in its own commit; a file with no entry has an allowance of zero.",
      revision: execFileSync("git", ["rev-parse", "--short", "HEAD"], {
        cwd: REPOSITORY_ROOT,
        encoding: "utf8",
        windowsHide: true,
      }).trim(),
      files: Object.keys(openings).length,
      openings: counts(openings),
    };
    writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    process.stdout.write(`test_store_teardown_recorded files=${baseline.files} revision=${baseline.revision}\n`);
    return 0;
  }

  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const grew = ratchet({ baseline, openings });
  if (grew.length === 0) {
    process.stdout.write(`test_store_teardown_ok files=${Object.keys(openings).length}\n`);
    return 0;
  }
  process.stdout.write(`test_store_teardown_failed new=${grew.length}\n`);
  for (const file of grew)
    process.stdout.write(
      `  ${file}: ${baseline.openings[file] ?? 0} -> ${openings[file].length} store-opening line(s), at ${openings[file].join(",")} (${closes[file]} close site(s) in the file)\n`,
    );
  process.stdout.write(
    "a test that opens a store must register it for teardown: open every handle through one helper that closes them all before the test root is removed, keep that helper outside *.test.ts when it is shared, or record the opening deliberately with: node tools/check-test-store-teardown.mjs --update\n",
  );
  return 1;
}

await runWhenEntry(import.meta.url, main);
