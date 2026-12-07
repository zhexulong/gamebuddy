#!/usr/bin/env node
/**
 * Test fixture authority: a test builds the domain value its producer would build, or stubs the collaborator it is
 * standing in for - and either way the case proves something about the test rather than about the product.
 *
 * WHY (measured 2026-12-07). Two shapes recur in this tree and neither was being read:
 *
 *   `test_hand_built_standing_coordinate`  a C# case writes `new Vector2(47, 12)` - a hand-picked standing tile - where
 *                                          the production placement helper (`TileStopWindow.Centre(...)`) is the
 *                                          authority for where the companion actually stands. The case then asserts
 *                                          against a coordinate the game never produced, so a change to the placement
 *                                          rule turns the fixture red and the product stays broken.
 *   `test_hand_built_wire_value`           a case constructs `new BridgeExecutionRequest(…)` - or an
 *                                          `ActionProgramCandidate` / `ActionSurface` - field by field. The wire shape is
 *                                          the producer's, and a fixture that spells it by hand keeps compiling while the
 *                                          producer's required fields move.
 *   `test_stubbed_internal_collaborator`   a Host case stubs the module under test's own collaborator
 *                                          (`mock.module("./composition.js", …)`) instead of an external boundary -
 *                                          a clock, the filesystem, a pipe, a socket. A stubbed collaborator makes the
 *                                          case assert the stub's contract, and the seam it was written for is never
 *                                          executed.
 *
 * THE POPULATION is the authored one: the C# cases under `integrations/stardew/tests` and the Host cases under
 * `host/src` / `host/scripts`, from `tools/lib/maintained-test-population.mjs`. The C# side is parsed with
 * tree-sitter-c-sharp and the Host side with the TypeScript compiler, so a comment or a string naming the shape is not
 * the shape; a file either parser rejects is COUNTED AND NAMED (`unreadable`), never skipped.
 *
 * WHAT IS RECORDED rather than fixed, in `tools/test-fixture-authority-baseline.json` with a dated reason per code: the
 * cases that already hand-build a value or stub a collaborator. Rewriting one means knowing what the producer would say,
 * which is its owner's change; a NEW file doing it is red on sight, and a record whose file is clean fails as
 * `baseline_stale_entry`.
 *
 * ZERO POPULATION BLOCKS. "test files examined 0" is a reader that lost the tree, not a tree without tests.
 *
 * Usage:
 *   node gates/data/check-test-fixture-authority.mjs              # 0 clean / 1 findings / 2 blocked
 *   node gates/data/check-test-fixture-authority.mjs --json       # the whole reading
 *   node gates/data/check-test-fixture-authority.mjs --root <dir>
 *   node gates/data/check-test-fixture-authority.mjs --update     # re-record the ledger
 *
 * red-proof: inject  a C# case writing `new Vector2(47, 12)` -> `test_hand_built_standing_coordinate`; a case
 *   constructing `new BridgeExecutionRequest(…)` -> `test_hand_built_wire_value`; a Host case calling
 *   `mock.module("./composition.js", …)` -> `test_stubbed_internal_collaborator`, while a case that calls
 *   `TileStopWindow.Centre(...)` or stubs `node:fs/promises` stays clean, and a root with no test file exits 2
 *   (gates/data/check-test-fixture-authority.test.mjs).
 */

// source-invariant: whether a test fixture was hand-built instead of produced by the factory that owns the record is a property of where its members came from, which no compiler distinguishes for a value of the same type.
// source-expiry: when every high-risk domain record is a branded type only its producer can mint, so a literal fixture fails to type-check before a gate sees it.

export const gateDeclaration = {
  id: "check-test-fixture-authority",
  domain: "data",
  tier: "l1",
  kind: "ratchet",
};

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCsharpParser } from "../../tools/lib/csharp-parser.mjs";
import { loadHostTypeScript, rootFromArgv } from "../../tools/lib/gate-preamble.mjs";
import { csharpTestFiles, hostTestFiles } from "../../tools/lib/maintained-test-population.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import {
  judgeQualityReading,
  readQualityLedger,
  reportQualityReading,
  writeQualityLedger,
} from "../../tools/lib/test-quality-ledger.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const BASELINE_PATH = "tools/test-fixture-authority-baseline.json";

/** What each recorded code's debt means, stated once so the ledger carries a reason beside every class. */
const LEDGER_REASONS = Object.freeze({
  test_hand_built_standing_coordinate:
    "the case hand-picks a standing tile instead of asking the placement helper where the companion stands; rewriting it means calling that helper, which is the file owner's change",
  test_hand_built_wire_value:
    "the case spells a wire value field by field instead of going through its producer; rewriting it means finding the producer, which is the file owner's change",
  test_stubbed_internal_collaborator:
    "the case stubs a module under test's own collaborator rather than an external boundary, so it asserts the stub's contract; the seam it was written for needs a real boundary to be exercised",
});

const EXIT_STATUS = Object.freeze({ passed: 0, failed: 1, blocked: 2 });

/** The production helper that owns where a companion stands: a file that calls it is not hand-picking coordinates. */
const PLACEMENT_HELPER = "TileStopWindow.Centre";

/** The C# constructors whose arguments are a hand-picked standing tile. */
const STANDING_COORDINATE_TYPES = new Set(["Vector2", "Point"]);

/** The C# wire values a case must not build field by field. */
const WIRE_VALUE_TYPES = new Set(["BridgeExecutionRequest", "ActionProgramCandidate", "ActionSurface"]);

/** The Host stubbing entry points: calling one with a relative specifier stubs a collaborator, not a boundary. */
const STUB_ENTRY_POINTS = new Set(["module", "mock", "stub"]);

const textOf = (node, source) =>
  node === null || node === undefined ? "" : source.slice(node.startIndex, node.endIndex);

/** Every descendant of a tree-sitter node, in source order. */
function walkTree(node, visit) {
  visit(node);
  for (const child of node.namedChildren) walkTree(child, visit);
}

/** The constructor name a `new X(...)` expression names, or null. */
function constructedName(node, source) {
  if (node.type !== "object_creation_expression") return null;
  const type = node.childForFieldName("type") ?? node.namedChildren.find((child) => child.type.includes("name"));
  const written = textOf(type, source);
  return written.replace(/^.*\./u, "").replace(/<.*$/u, "");
}

/** The argument list of a C# construction, as the text between its parentheses. */
function argumentsOf(node, source) {
  const list = node.childForFieldName("argument_list") ?? node.namedChildren.find((c) => c.type === "argument_list");
  return list === null || list === undefined ? "" : textOf(list, source);
}

/** Whether every argument of a coordinate construction is an integer literal: a hand-picked tile. */
function isHandPickedCoordinate(argumentText) {
  const inner = argumentText.trim().replace(/^\(|\)$/gu, "");
  if (inner === "") return false;
  return inner.split(",").every((part) => /^\s*-?\d+\s*$/u.test(part));
}

/**
 * The C# findings of one file: standing coordinates hand-picked, and wire values built field by field.
 *
 * The placement helper is read per file rather than per case: a file that already asks `TileStopWindow.Centre` where the
 * companion stands is using the authority, and its other coordinates are that authority's inputs.
 */
export async function csharpFixtureFindings({ file, source, parser }) {
  const tree = parser.parse(source);
  const findings = [];
  try {
    if (tree.rootNode.hasError) return { findings: [], unreadable: true, clearedByPlacementHelper: 0 };
    const usesPlacementHelper = source.includes(PLACEMENT_HELPER);
    // Coordinates this file holds but the helper clears. Counted so the printed population can say how much the
    // whole-file escape is covering, instead of the reader having to notice the absence of findings.
    let clearedByPlacementHelper = 0;
    walkTree(tree.rootNode, (node) => {
      const constructor = constructedName(node, source);
      if (constructor === null) return;
      if (STANDING_COORDINATE_TYPES.has(constructor) && usesPlacementHelper) {
        if (isHandPickedCoordinate(argumentsOf(node, source))) clearedByPlacementHelper += 1;
        return;
      }
      if (STANDING_COORDINATE_TYPES.has(constructor) && !usesPlacementHelper) {
        const argumentText = argumentsOf(node, source);
        if (!isHandPickedCoordinate(argumentText)) return;
        findings.push({
          code: "test_hand_built_standing_coordinate",
          key: `test_hand_built_standing_coordinate::${file}::${constructor}`,
          file,
          detail: `${file} hand-picks new ${constructor}${argumentText} instead of ${PLACEMENT_HELPER}(...)`,
        });
        return;
      }
      if (WIRE_VALUE_TYPES.has(constructor))
        findings.push({
          code: "test_hand_built_wire_value",
          key: `test_hand_built_wire_value::${file}::${constructor}`,
          file,
          detail: `${file} builds new ${constructor}(...) field by field instead of through its producer`,
        });
    });
    return { findings, unreadable: false, clearedByPlacementHelper };
  } finally {
    if (typeof tree === "function") tree();
  }
}

/**
 * The Host findings of one file: a stub whose target is a relative module - the collaborator under the same directory as
 * the subject - rather than an external boundary (`node:fs/promises`, `node:net`, a package).
 */
export function hostStubFindings({ file, source, typescript }) {
  const ast = typescript.createSourceFile(
    file,
    source,
    typescript.ScriptTarget.Latest,
    true,
    file.endsWith(".ts") ? typescript.ScriptKind.TS : typescript.ScriptKind.JS,
  );
  if (ast.parseDiagnostics !== undefined && ast.parseDiagnostics.length > 0) return { findings: [], unreadable: true };
  const findings = [];
  const visit = (node) => {
    if (typescript.isCallExpression(node) && typescript.isPropertyAccessExpression(node.expression)) {
      const callee = node.expression;
      if (STUB_ENTRY_POINTS.has(callee.name.text)) {
        const target = node.arguments[0];
        const value =
          target !== undefined &&
          (typescript.isStringLiteralLike(target) ||
            typescript.isNoSubstitutionTemplateLiteral(target) ||
            typescript.isTemplateExpression(target))
            ? target.getText(ast)
            : null;
        // A relative specifier names a file of this repository: the collaborator, not the boundary.
        if (value !== null && /^["'`]\.{1,2}\//u.test(value))
          findings.push({
            code: "test_stubbed_internal_collaborator",
            key: `test_stubbed_internal_collaborator::${file}::${value.replace(/^["'`]|["'`]$/gu, "")}`,
            file,
            detail: `${file} stubs ${value} - a collaborator, not an external boundary`,
          });
      }
    }
    typescript.forEachChild(node, visit);
  };
  visit(ast);
  return { findings, unreadable: false };
}

/** The whole reading: the C# and Host test populations, judged by their own parser. */
export async function auditTestFixtureAuthority({ root = REPOSITORY_ROOT, parser = undefined } = {}) {
  const csharp = parser ?? (await createCsharpParser());
  const typescript = loadHostTypeScript(REPOSITORY_ROOT);
  const findings = [];
  const unreadable = [];
  // The whole-file placement-helper escape, measured: files it covers and coordinates it clears.
  let helperClearedFiles = 0;
  let helperClearedCoordinates = 0;
  const csharpFiles = csharpTestFiles({ root });
  const hostFiles = hostTestFiles({ root });
  for (const file of csharpFiles) {
    const reading = await csharpFixtureFindings({
      file,
      source: readFileSync(join(root, file), "utf8"),
      parser: csharp,
    });
    if (reading.unreadable) unreadable.push(file);
    if ((reading.clearedByPlacementHelper ?? 0) > 0) {
      helperClearedFiles += 1;
      helperClearedCoordinates += reading.clearedByPlacementHelper ?? 0;
    }
    findings.push(...reading.findings);
  }
  for (const file of hostFiles) {
    const reading = hostStubFindings({ file, source: readFileSync(join(root, file), "utf8"), typescript });
    if (reading.unreadable) unreadable.push(file);
    findings.push(...reading.findings);
  }
  for (const file of unreadable)
    findings.push({
      code: "test_fixture_file_unreadable",
      key: `test_fixture_file_unreadable::${file}`,
      file,
      detail: `${file} could not be parsed, so its fixtures were not judged`,
    });
  return {
    examined: csharpFiles.length + hostFiles.length,
    csharpFiles,
    hostFiles,
    findings,
    unreadable,
    helperClearedFiles,
    helperClearedCoordinates,
  };
}

/** The verdict, from the reading and the ledger. */
export function evaluateTestFixtureAuthority({ reading, ledger }) {
  return judgeQualityReading({ reading, ledger });
}

function report(reading, verdict, ledger) {
  reportQualityReading({
    population:
      `test files examined ${reading.examined} (csharp ${reading.csharpFiles.length}, host ${reading.hostFiles.length}) · ` +
      `unreadable ${reading.unreadable.length} · placement-helper escape covers ${reading.helperClearedFiles} files ` +
      `and clears ${reading.helperClearedCoordinates} coordinates`,
    reading,
    verdict,
    ledger,
  });
}

async function main(argv) {
  const root = rootFromArgv(argv, REPOSITORY_ROOT);
  const reading = await auditTestFixtureAuthority({ root });
  if (reading.examined === 0) {
    process.stdout.write(`test files examined 0 in ${root}, so nothing can be judged\n`);
    process.stdout.write(
      `${JSON.stringify({ gate: gateDeclaration.id, status: "blocked", examined: 0, findings: ["test_fixture_population_empty"] })}\n`,
    );
    process.stderr.write(
      "test_fixture_authority_blocked:no_test_file_found: the C# and Host test populations produced no file, so a " +
        "green run would describe a tree that was never read\n",
    );
    return EXIT_STATUS.blocked;
  }
  const ledger = readQualityLedger(root, BASELINE_PATH);
  if (argv.includes("--update")) {
    const written = writeQualityLedger(join(root, BASELINE_PATH), {
      dated: new Date().toISOString().slice(0, 10),
      note: "Test files that hand-build a domain value their producer owns, or stub a collaborator instead of a boundary, measured at this commit. A record of debt, not an acceptance of it: delete an entry by routing the case through the producer, never by recording more.",
      reasons: LEDGER_REASONS,
      recorded: reading.findings.map((entry) => entry.key),
    });
    process.stdout.write(`test_fixture_authority_baseline_recorded entries=${written} into ${BASELINE_PATH}\n`);
    return EXIT_STATUS.passed;
  }
  const verdict = evaluateTestFixtureAuthority({ reading, ledger });
  if (argv.includes("--json"))
    for (const finding of verdict.findings)
      process.stderr.write(`${finding.code}:${finding.file}: ${finding.detail}\n`);
  else report(reading, verdict, ledger);
  process.stdout.write(
    `${JSON.stringify({
      gate: gateDeclaration.id,
      status: verdict.status,
      examined: reading.examined,
      csharpFiles: reading.csharpFiles.length,
      hostFiles: reading.hostFiles.length,
      unreadable: reading.unreadable.length,
      held: verdict.held,
      ledger: ledger.recorded.size,
      findings: verdict.findings.map((entry) => `${entry.code}:${entry.file}`),
    })}\n`,
  );
  return EXIT_STATUS[verdict.status];
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));
