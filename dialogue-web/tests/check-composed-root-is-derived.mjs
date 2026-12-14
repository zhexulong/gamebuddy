#!/usr/bin/env node
/**
 * The composed root a journey mounts has one producer, and a journey is never a second copy of it.
 *
 * WHY (measured 2026-12-14). `composed-reference-game-fixtures.ts` publishes the document the composed shell is mounted
 * with: `apiVersion`, `build`, `platform`, `chat`, `game`. A journey that writes that object itself is a copy of ONE
 * protocol contract, and the bill arrives once per copy. When the shell began requiring the `platform` member, 86
 * hand-written roots lost the entire mounted zone at once: every journey in the directory rendered the page/Host mismatch
 * card instead of the page, and not one of them was about the root it mounted. Adding the member to the fixture was one
 * edit; adding it to 86 copies was the work.
 *
 * THE POPULATION is the directory, scanned on every run: every file under `dialogue-web/tests` whose bytes name the route
 * a journey mounts the document through (`composed-reference-game/v1/bootstrap`). A helper beside a journey joins exactly
 * as a spec does, because a helper is usually where the copy is kept.
 *
 * DERIVED is the file that calls `composedRootFixture(` and lets the fixture own `apiVersion`, `build` and `platform`.
 * HAND-WRITTEN is a file in the population that also spells the contract literal
 * `composed_reference_game_browser_api/v1`, which is what only a hand-written `build` block is made of. The literal - not
 * the import - is the discriminator, and that is measured rather than assumed: 32 of the 34 offenders at `1bf453e17`
 * already import from the fixtures module and write the block themselves anyway
 * (`app-bar-status-narrow.spec.ts` takes `platform` from it and rebuilds the root around it).
 *
 * WHAT THIS CANNOT SEE, stated rather than hidden:
 *   - a copy whose `build` is assembled from parts (a constant, a spread of another module) never spells the contract
 *     literal, so it is not an offender here;
 *   - a root read out of a `.json` fixture, or a literal in a directory other than `tests`, is outside the population;
 *   - this reads bytes, not an AST: a comment quoting the contract literal is named. For a gate whose finding is "this
 *     file carries its own copy of the root", the conservative direction is the one that keeps its force;
 *   - a UNIT TEST is not a mounted root: `*.test.mjs` beside these specs asserts the document's SHAPE
 *     (`assert.equal(root.build.browserContract, …)`) and never mounts a page. Such a file is outside the population by
 *     category - not by name - and every one of them that still names the contract is printed with its reason, so the
 *     difference between "migrated" and "never a journey" is visible rather than assumed.
 *
 * This file is the one file it does not examine, and the output says so: it necessarily contains both literals, and a
 * census that counts itself reports its own vocabulary as a defect.
 *
 * Usage:
 *   node tests/check-composed-root-is-derived.mjs                # this package's own test tree
 *   node tests/check-composed-root-is-derived.mjs --root <dir>   # this gate's own fixture
 *
 * OUTPUT is ONE summary line, then one line per offender:
 *   composed_root_producer · examined 148 spec(s) · hand-written 34
 *     hand_written_root: tests/app-bar-status-narrow.spec.ts
 * exit 1 when a journey hand-writes the root, and when the population is zero - `not_measured:` when the directory is not
 * there, `blocked_zero:` when nothing under it names the mount route. exit 0 otherwise.
 */
// source-invariant: one producer for the composed root a journey mounts
// source-expiry: when every journey derives its root; delete this gate then, it can no longer fail.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const THIS_FILE = fileURLToPath(import.meta.url);
export const PACKAGE_ROOT = resolve(dirname(THIS_FILE), "..");
/** The one directory whose files mount the composed root. */
export const DEFAULT_ROOT = join(PACKAGE_ROOT, "tests");
/** The route a journey mounts the document through: what puts a file in the population. */
export const BOOTSTRAP_ROUTE = "composed-reference-game/v1/bootstrap";
/** The contract a hand-written `build` block spells: what makes a file in the population an offender. */
export const HAND_WRITTEN_CONTRACT = "composed_reference_game_browser_api/v1";
/** A unit test beside the specs: it asserts the document's shape and never mounts a page, so it is not a journey. */
const UNIT_TEST = /\.test\.m?js$/u;

const toPosix = (path) => path.split(sep).join("/");

/** How a finding is named: the path a reader can open, from the package root when that is where it lives. */
const displayPath = (file) => {
  const fromPackage = relative(PACKAGE_ROOT, file);
  return fromPackage.startsWith("..") ? toPosix(file) : toPosix(fromPackage);
};

/** Every file under `directory`, depth first, so a helper beside a journey joins the population on its own. */
function filesUnder(directory, out = []) {
  for (const name of readdirSync(directory).sort()) {
    if (name === "node_modules") continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) filesUnder(path, out);
    else out.push(path);
  }
  return out;
}

/**
 * The reading: the population, the files in it that carry their own copy of the root, and - when the population is
 * empty - which zero it is. `not_measured` is a missing prerequisite (there is no directory to scan); `blocked_zero` is
 * a directory that names the mount route nowhere, which means the scan target moved or the journeys are gone.
 */
export function readingOf(directory = DEFAULT_ROOT) {
  const root = resolve(directory);
  if (!existsSync(root) || !statSync(root).isDirectory())
    return { root, zero: "not_measured", examined: 0, offenders: [], unitTests: [], excluded: null };
  const files = filesUnder(root).filter((file) => relative(THIS_FILE, file) !== "");
  const texts = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));
  const population = files.filter((file) => !UNIT_TEST.test(file) && texts.get(file).includes(BOOTSTRAP_ROUTE));
  const unitTests = files.filter(
    (file) => UNIT_TEST.test(file) && texts.get(file).includes(HAND_WRITTEN_CONTRACT),
  );
  const offenders = population
    .filter((file) => texts.get(file).includes(HAND_WRITTEN_CONTRACT))
    .map((file) => displayPath(file));
  const self = relative(root, THIS_FILE);
  return {
    root,
    zero: population.length === 0 ? "blocked_zero" : null,
    examined: population.length,
    offenders,
    unitTests: unitTests.map((file) => displayPath(file)),
    excluded: self.startsWith("..") ? null : displayPath(THIS_FILE),
  };
}

/** The lines this gate prints, in the order it prints them. */
export function reportLines(reading) {
  const lines = [
    `composed_root_producer · examined ${reading.examined} spec(s) · hand-written ${reading.offenders.length}`,
  ];
  for (const file of reading.offenders) lines.push(`  hand_written_root: ${file}`);
  for (const file of reading.unitTests ?? [])
    lines.push(`  not_examined_unit_test: ${file} (asserts the document's shape; never mounts a page)`);
  if (reading.excluded !== null)
    lines.push(`  not examined: ${reading.excluded} (the gate's own copy of both literals)`);
  if (reading.zero === "not_measured")
    lines.push(`  not_measured: ${displayPath(reading.root)} is not a directory, so no journey could be examined`);
  if (reading.zero === "blocked_zero")
    lines.push(
      `  blocked_zero: no file under ${displayPath(reading.root)} names ${BOOTSTRAP_ROUTE}, so nothing mounts the ` +
        "composed root - the mount route moved, or the journeys that mount it are gone",
    );
  return lines;
}

/** A hand-written root is a defect; an empty population is a reading that measured nothing. Both are failures. */
export function verdictOf(reading) {
  return reading.offenders.length > 0 || reading.zero !== null ? 1 : 0;
}

export function main(argv) {
  const flag = argv.indexOf("--root");
  const directory = flag < 0 ? DEFAULT_ROOT : argv[flag + 1];
  if (flag >= 0 && (directory === undefined || directory.startsWith("--"))) {
    process.stderr.write("usage: node tests/check-composed-root-is-derived.mjs [--root <directory>]\n");
    return 2;
  }
  const reading = readingOf(directory);
  process.stdout.write(`${reportLines(reading).join("\n")}\n`);
  return verdictOf(reading);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === THIS_FILE) process.exitCode = main(process.argv.slice(2));
