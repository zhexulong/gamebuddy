#!/usr/bin/env node
/**
 * Test fixture authority: a test builds the domain value its producer would build, or stubs the collaborator it is
 * standing in for - and either way the case proves something about the test rather than about the product.
 *
 * WHY (measured 2026-12-07). Two shapes recur in this tree and neither was being read:
 *
 *   `test_hand_built_standing_coordinate`  a C# case stands a body at a coordinate it picked itself, where the production
 *                                          placement helper (`TileStopWindow.Centre(...)`) is the authority for where the
 *                                          companion actually stands. The case then asserts against a coordinate the game
 *                                          never produced, so a change to the placement rule turns the fixture red and the
 *                                          product stays broken.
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
 * THE STANDING COORDINATE IS JUDGED PER LITERAL, from what the value feeds (measured 2026-12-07, after two lanes reported
 * the consequence of the whole-file rule this replaces: `source.includes("TileStopWindow.Centre")` cleared every
 * coordinate in a file). The evidence that the CONSUMER, not the constructor and not the field, is the fact:
 *
 *   the constructor does not decide   `new Point(4, 5)` is a `(skill, level)` pair seeded into `Farmer.newLevels`
 *                                     (`LevelUpMilestoneChoiceTests`), a building's door offset
 *                                     (`FixtureGroundTests`, `humanDoor`), a candidate footprint tile
 *                                     (`AnimalBuildingSiteGroundTests`), and the tile handed to the placement helper
 *                                     (`ReachabilityVerdictClaimTests`) - one constructor, four different values;
 *   the field does not decide         `terrainFeatures` keys and `Farmer.newLevels` entries are both `Point`/`Vector2`,
 *                                     and neither is a position, while `Character.Position` is where a body stands;
 *   the consumer decides              a value that becomes `Character.Position` / `NetPosition.Set(…)` /
 *                                     `MoveStandingPixelTo(…)` IS a body's position - the tree stands a body at 77 such
 *                                     sites across 42 files, spells them `actor.position.Set(new Vector2(x * 64 + 8,
 *                                     y * 64))`, and the ones that ask the authority route the tile through
 *                                     `TileStopWindow.Centre(...)`.
 *
 * So: a coordinate literal is a finding when the value it produces becomes the body's position without passing through
 * the placement helper, or when it is attached to nothing at all (an unused declaration shows no world model either).
 * Everything else is CLEARED WITH THE REASON the gate read - `argument of PlaceableCandidates`, `expectation in Be`,
 * `compared in a world predicate`, `read as Length` - and the placement helper's own arguments are counted separately,
 * because the helper is the producer of the pixel and its inputs are the authority's inputs. Measured on this tree: 138
 * judged, 138 cleared for a named reason, 0 findings, 0 placement-helper arguments - a genuine zero, because every tile
 * this tree hands to the helper is spelled `new Vector2(2f, 2f)`, and only an integer literal is judged here.
 *
 * THE POPULATION is the authored one: the C# cases under `integrations/stardew/tests` and the Host cases under
 * `host/src` / `host/scripts`, from `tools/lib/maintained-test-population.mjs`. The C# side is parsed with
 * tree-sitter-c-sharp and the Host side with the TypeScript compiler, so a comment or a string naming the shape is not
 * the shape; a file either parser rejects is COUNTED AND NAMED (`unreadable`), never skipped.
 *
 * WHAT IS RECORDED rather than fixed, in `tools/test-fixture-authority-baseline.json` with a dated reason per code: the
 * cases that already hand-build a value or stub a collaborator. Rewriting one means knowing what the producer would say,
 * which is its owner's change; a NEW literal doing it is red on sight, and a record whose literal is clean fails as
 * `baseline_stale_entry`.
 *
 * ZERO POPULATION BLOCKS. "test files examined 0" is a reader that lost the tree, not a tree without tests.
 *
 * Usage:
 *   node gates/data/check-test-fixture-authority.mjs              # 0 clean / 1 findings / 2 blocked
 *   node gates/data/check-test-fixture-authority.mjs --json       # the finding lines, name by name
 *   node gates/data/check-test-fixture-authority.mjs --cleared    # every cleared coordinate and the reason
 *   node gates/data/check-test-fixture-authority.mjs --root <dir>
 *   node gates/data/check-test-fixture-authority.mjs --update     # re-record the ledger
 *
 * red-proof: inject  a C# case standing a body at a tile it picked (`actor.position.Set(new Vector2(tile.X * 64 + 8,
 *   tile.Y * 64))` over `var tile = new Vector2(47, 12)`) -> `test_hand_built_standing_coordinate`; the same tile through
 *   `TileStopWindow.Centre(tile)` -> cleared, because the helper produced the pixel; a `(skill, level)` pair seeded into
 *   `Farmer.newLevels` -> cleared by the consumer it feeds, in a file that also calls the helper; a world model beside a
 *   helper call -> still judged literal by literal; a case constructing `new BridgeExecutionRequest(…)` ->
 *   `test_hand_built_wire_value`; a Host case calling `mock.module("./composition.js", …)` ->
 *   `test_stubbed_internal_collaborator`, while a case that stubs `node:fs/promises` stays clean, and a root with no test
 *   file exits 2 (gates/data/check-test-fixture-authority.test.mjs).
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
    "the case stands a body at a coordinate it picked instead of asking where a finished walk stops; rewriting it means calling that helper, which is the file owner's change",
  test_hand_built_wire_value:
    "the case spells a wire value field by field instead of going through its producer; rewriting it means finding the producer, which is the file owner's change",
  test_stubbed_internal_collaborator:
    "the case stubs a module under test's own collaborator rather than an external boundary, so it asserts the stub's contract; the seam it was written for needs a real boundary to be exercised",
});

const EXIT_STATUS = Object.freeze({ passed: 0, failed: 1, blocked: 2 });

/** The production helper that owns where a companion stands: its arguments are the tile a body stops on. */
const PLACEMENT_HELPER = "TileStopWindow.Centre";

/** The C# constructors whose integer arguments spell a coordinate. */
const STANDING_COORDINATE_TYPES = new Set(["Vector2", "Point"]);

/**
 * The members that hold where a BODY stands. A value assigned to one of them, or handed to its own `Set`, is the body's
 * position; every other coordinate in a case is a tile the case is talking about.
 */
const BODY_POSITION_MEMBERS = new Set(["Position", "position", "StandingPixel", "standingPixel"]);

/**
 * The test-side helper that stands a body at a standing pixel. Measured: each of the four files that has one spells the
 * conversion `actor.Position += standingPixel - actor.StandingPixel.ToVector2()`, so the helper IS the sink.
 */
const BODY_POSITION_CALLS = new Set(["MoveStandingPixelTo"]);

/** The C# wire values a case must not build field by field. */
const WIRE_VALUE_TYPES = new Set(["BridgeExecutionRequest", "ActionProgramCandidate", "ActionSurface"]);

/** The Host stubbing entry points: calling one with a relative specifier stubs a collaborator, not a boundary. */
const STUB_ENTRY_POINTS = new Set(["module", "mock", "stub"]);

/** The declarations that own a run of statements: a local declared in one is read inside it. */
const STATEMENT_OWNERS = new Set([
  "method_declaration",
  "local_function_statement",
  "constructor_declaration",
  "accessor_declaration",
  "lambda_expression",
]);

/** The declarations whose body holds a field's readers: fields are declared beside the cases, not inside one. */
const TYPE_DECLARATIONS = new Set([
  "class_declaration",
  "struct_declaration",
  "record_declaration",
  "record_struct_declaration",
  "interface_declaration",
]);

/** The declarations a literal can sit inside; the last reason the gate can give names one of them. */
const MEMBER_DECLARATIONS = new Set([
  "method_declaration",
  "local_function_statement",
  "constructor_declaration",
  "property_declaration",
  "accessor_declaration",
  "field_declaration",
  "lambda_expression",
  "class_declaration",
  "struct_declaration",
  "record_declaration",
  "record_struct_declaration",
  "interface_declaration",
]);

/** How far a coordinate is followed through the case's own declarations before the gate stops naming consumers. */
const MAXIMUM_HOPS = 3;

/** The expressions that combine a value with others: a read inside one is part of the bigger value, not a destination. */
const COMBINING_EXPRESSIONS = new Set([
  "binary_expression",
  "cast_expression",
  "parenthesized_expression",
  "conditional_expression",
  "element_access_expression",
  "member_access_expression",
]);

const textOf = (node, source) =>
  node === null || node === undefined ? "" : source.slice(node.startIndex, node.endIndex);

/** Whether two tree-sitter readings name the same range: the bindings hand back a new wrapper for the same node. */
function sameNode(left, right) {
  return (
    left !== null &&
    left !== undefined &&
    right !== null &&
    right !== undefined &&
    left.type === right.type &&
    left.startIndex === right.startIndex &&
    left.endIndex === right.endIndex
  );
}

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

/** The argument list of a C# construction or call, as the text between its parentheses. */
function argumentsOf(node, source) {
  const list =
    node.childForFieldName("arguments") ??
    node.childForFieldName("argument_list") ??
    node.namedChildren.find((c) => c.type === "argument_list");
  return list === null || list === undefined ? "" : textOf(list, source);
}

/** Whether every argument of a coordinate construction is an integer literal: a coordinate the case spelled itself. */
function isIntegerCoordinate(argumentText) {
  const inner = argumentText.trim().replace(/^\(|\)$/gu, "");
  if (inner === "") return false;
  return inner.split(",").every((part) => /^\s*-?\d+\s*$/u.test(part));
}

/** The rightmost identifier of a member access, with any trailing argument list taken off (`a.b.Centre` -> `Centre`). */
function lastSegment(text) {
  const trimmed = text.trim().replace(/\([^()]*\)\s*$/u, "");
  const dot = trimmed.lastIndexOf(".");
  return dot < 0 ? trimmed : trimmed.slice(dot + 1);
}

/** The operator a binary expression spells, or "" when the grammar puts neither operand in a field. */
function operatorOf(node, source) {
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  if (left === null || right === null) return "";
  return source.slice(left.endIndex, right.startIndex).trim();
}

/** The name a declaration is known by, for a reason string. */
function memberNameOf(node, source) {
  if (node.type === "lambda_expression") return "a lambda";
  const name = node.childForFieldName("name");
  if (name !== null && name !== undefined) return textOf(name, source);
  for (const child of node.namedChildren) {
    if (child.type !== "variable_declaration") continue;
    const declarator = child.namedChildren.find((c) => c.type === "variable_declarator");
    if (declarator !== undefined) return textOf(declarator.childForFieldName("name"), source);
  }
  return node.type;
}

/** The nearest declaration a coordinate sits inside, which is the last thing the gate can name about it. */
function enclosingMember(node, source) {
  for (let parent = node.parent; parent !== null && parent !== undefined; parent = parent.parent)
    if (MEMBER_DECLARATIONS.has(parent.type)) return memberNameOf(parent, source);
  return "the file";
}

/**
 * What one value feeds, as the gate reads it: `helper`, `body`, `argument`, `expectation`, `compared`, `assigned`,
 * `returned`, `read`, `asserted`, `declares` (with the name whose uses decide it) or `inside`.
 *
 * This walks out from the value to the construct that consumes it - the call it is an argument of, the member it is
 * assigned to, the comparison it takes part in - because that construct, and not the value's type, is what says whether
 * the coordinate is a body's position.
 */
function roleOf(value, source) {
  let child = value;
  for (let hop = 0; hop < 64; hop += 1) {
    const parent = child.parent;
    if (parent === null || parent === undefined) break;
    if (MEMBER_DECLARATIONS.has(parent.type)) return { kind: "inside", name: memberNameOf(parent, source) };
    const outward = stepOut(parent, child, source);
    if (outward !== null && outward.kind !== "climb") return outward;
    child = outward === null ? parent : outward.node;
  }
  return { kind: "inside", name: enclosingMember(value, source) };
}

/**
 * One step outward from a value: the role this construct gives it, `{kind: "climb", node}` for a construct that passes
 * the value outward (an argument wrapper, a creation the value is an argument OF), or null to climb to the parent.
 */
function stepOut(parent, child, source) {
  switch (parent.type) {
    case "argument":
      return null;
    case "argument_list": {
      const owner = parent.parent;
      // A construction that is itself an argument (`new NetPoint(new Point(3, 5))`) is not the consumer: the call the
      // frame is handed to is.
      const creation =
        owner?.type === "object_creation_expression" || owner?.type === "implicit_object_creation_expression";
      return creation ? { kind: "climb", node: owner } : roleOfCallee(owner, source);
    }
    case "assignment_expression": {
      const target = textOf(parent.childForFieldName("left"), source);
      return BODY_POSITION_MEMBERS.has(lastSegment(target))
        ? { kind: "body", name: target }
        : { kind: "assigned", name: target };
    }
    case "binary_expression": {
      const operator = operatorOf(parent, source);
      return operator === "==" || operator === "!=" ? { kind: "compared", name: "" } : null;
    }
    case "variable_declarator":
      return { kind: "declares", name: textOf(parent.childForFieldName("name"), source) };
    case "member_access_expression":
      return memberReadRole(parent, child, source);
    case "return_statement":
    case "arrow_expression_clause":
      return { kind: "returned", name: enclosingMember(parent, source) };
    default:
      return null;
  }
}

/** What a member access on the value says about it. */
function memberReadRole(parent, child, source) {
  if (!sameNode(parent.childForFieldName("expression"), child)) return null;
  const member = textOf(parent.childForFieldName("name"), source);
  // The value an assertion is made ABOUT: `clearance[new Point(0, 0)].Should().Be(1, …)`. The chain names an
  // expectation even when the coordinate sits in the receiver rather than in the argument.
  if (member === "Should") return { kind: "asserted", name: "" };
  // A call ON the value (`OpenGround.Contains(tile)`) is a reader of it, and a property that IS the value
  // (`subjects.Length`) is a destination of it; a read inside a larger expression (`tile.X * 64`, the pixel a walk lands
  // on) is only part of the value, so the climb continues to whatever consumes the whole expression.
  if (parent.parent?.type === "invocation_expression") return { kind: "argument", name: member };
  if (parent.parent !== null && parent.parent !== undefined && COMBINING_EXPRESSIONS.has(parent.parent.type))
    return null;
  return { kind: "read", name: member };
}

/** What a call does with the value it was handed. */
function roleOfCallee(owner, source) {
  if (owner === null || owner === undefined) return { kind: "inside", name: "the file" };
  if (owner.type === "object_creation_expression") return { kind: "argument", name: constructedName(owner, source) };
  if (owner.type !== "invocation_expression") return { kind: "argument", name: owner.type };
  const callee = textOf(owner.childForFieldName("function"), source);
  if (callee === PLACEMENT_HELPER) return { kind: "helper", name: PLACEMENT_HELPER };
  // An assertion is read from its own `Should()` chain, so an expected value is named as one.
  if (callee.includes(".Should()")) return { kind: "expectation", name: lastSegment(callee) };
  const name = lastSegment(callee);
  if (BODY_POSITION_CALLS.has(name)) return { kind: "body", name };
  if (name === "Set" && BODY_POSITION_MEMBERS.has(lastSegment(callee.replace(/\.Set\(?.*$/u, ""))))
    return { kind: "body", name: callee.replace(/\(.*$/u, "") };
  return { kind: "argument", name };
}

/** Every identifier in `scope` that names `name`, except the declaration itself. */
function usesOf(name, scope, source) {
  const uses = [];
  walkTree(scope, (node) => {
    if (node.type !== "identifier" || textOf(node, source) !== name) return;
    if (node.parent !== null && node.parent !== undefined && node.parent.type === "variable_declarator") return;
    uses.push(node);
  });
  return uses;
}

/**
 * The declaration a case's own local belongs to, so a hop reads that case's uses and not another member's.
 *
 * A field is declared beside its cases rather than inside one, so its scope is the type: `OpenGround` is read by every
 * case in the class, and a hop that stopped at the field's own declaration would find no reader and report a coordinate
 * the case plainly uses as one it never reads (measured: eleven of them, all world models).
 */
function scopeOf(node) {
  let type = node;
  for (let parent = node.parent; parent !== null && parent !== undefined; parent = parent.parent) {
    if (STATEMENT_OWNERS.has(parent.type)) return parent;
    if (TYPE_DECLARATIONS.has(parent.type)) type = parent;
  }
  return type;
}

/**
 * Every thing a coordinate reaches, in source order.
 *
 * One hop is not enough: `var tile = new Vector2(47, 12); var pixel = new Vector2(tile.X * 64 + 8, tile.Y * 64);
 * actor.position.Set(pixel);` stands a body at a coordinate the case spelled, and the body is two declarations away.
 */
function reachedBy(value, source, depth = 0, seen = new Set()) {
  const role = roleOf(value, source);
  if (role.kind !== "declares" || depth >= MAXIMUM_HOPS || seen.has(role.name)) return [role];
  const next = new Set(seen).add(role.name);
  const uses = usesOf(role.name, scopeOf(value), source);
  // A coordinate the case declares and then never reads shows no world model either: nothing is what it feeds.
  if (uses.length === 0) return [{ kind: "unconsumed", name: role.name }];
  return uses.flatMap((use) => reachedBy(use, source, depth + 1, next));
}

/** The paths a reason can be read from, most specific first, so a coordinate with several readers names the best one. */
const ROLE_SPECIFICITY = Object.freeze({
  argument: 0,
  expectation: 0,
  assigned: 0,
  returned: 0,
  compared: 1,
  read: 1,
  asserted: 2,
  inside: 3,
});

/** What a cleared literal feeds, as one sentence for the population line and the ledger's detail. */
function reasonOf(role) {
  switch (role.kind) {
    case "argument":
      return `argument of ${role.name}`;
    case "expectation":
      return `expectation in ${role.name}`;
    case "compared":
      return "compared in a world predicate";
    case "assigned":
      return `assigned to ${role.name}`;
    case "returned":
      return `returned from ${role.name}`;
    case "asserted":
      return "the subject of an assertion";
    case "read":
      return `read as ${role.name}`;
    case "declares":
      return `declared as ${role.name}`;
    default:
      return `inside ${role.name}`;
  }
}

/**
 * One coordinate literal, judged by what it reaches: a body's position (a finding), the placement helper's own argument
 * (counted, because the helper is the producer), or something that is not a body position (cleared, with its reason).
 */
function judgeCoordinate({ file, node, constructor, argumentText, source }) {
  const reached = reachedBy(node, source);
  const body = reached.find((role) => role.kind === "body");
  const literal = `new ${constructor}${argumentText}`;
  if (body !== undefined)
    return {
      outcome: "finding",
      reason: `the body's position (${body.name})`,
      detail: `${file} stands a body at ${literal}, which is the body's position (${body.name}) - ${PLACEMENT_HELPER}(...) is the authority for that pixel`,
    };
  if (reached.some((role) => role.kind === "unconsumed"))
    return {
      outcome: "finding",
      reason: "nothing at all",
      detail: `${file} declares ${literal} and never reads it, so nothing shows it is not the body's position`,
    };
  if (reached.every((role) => role.kind === "helper"))
    return { outcome: "helper", reason: `argument of ${PLACEMENT_HELPER}`, detail: `${file}: ${literal}` };
  // A coordinate with several readers names the most specific one: a call or an assertion says more than the member it
  // happens to sit inside.
  const candidates = reached.filter((role) => role.kind !== "helper");
  const best = candidates.reduce((left, right) =>
    (ROLE_SPECIFICITY[right.kind] ?? 4) < (ROLE_SPECIFICITY[left.kind] ?? 4) ? right : left,
  );
  return { outcome: "cleared", reason: reasonOf(best), detail: `${file}: ${literal} -> ${reasonOf(best)}` };
}

/**
 * The C# findings of one file: coordinates the case stood a body at, and wire values built field by field.
 *
 * A coordinate is judged by the consumer it reaches, never by what the rest of the file does - a case that asks
 * `TileStopWindow.Centre` where the body stops has only that helper's own arguments cleared, and every other coordinate
 * in the same file is still read.
 */
export async function csharpFixtureFindings({ file, source, parser }) {
  const tree = parser.parse(source);
  const findings = [];
  const cleared = [];
  try {
    if (tree.rootNode.hasError) return { findings: [], cleared: [], unreadable: true };
    walkTree(tree.rootNode, (node) => {
      const constructor = constructedName(node, source);
      if (constructor === null) return;
      if (WIRE_VALUE_TYPES.has(constructor)) {
        findings.push({
          code: "test_hand_built_wire_value",
          key: `test_hand_built_wire_value::${file}::${constructor}`,
          file,
          detail: `${file} builds new ${constructor}(...) field by field instead of through its producer`,
        });
        return;
      }
      if (!STANDING_COORDINATE_TYPES.has(constructor)) return;
      const argumentText = argumentsOf(node, source);
      if (!isIntegerCoordinate(argumentText)) return;
      const verdict = judgeCoordinate({ file, node, constructor, argumentText, source });
      if (verdict.outcome === "finding")
        findings.push({
          code: "test_hand_built_standing_coordinate",
          key: `test_hand_built_standing_coordinate::${file}::${constructor}${argumentText}`,
          file,
          detail: verdict.detail,
        });
      else
        cleared.push({
          file,
          coordinate: `new ${constructor}${argumentText}`,
          outcome: verdict.outcome,
          reason: verdict.reason,
        });
    });
    return { findings, cleared, unreadable: false };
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
  const cleared = [];
  const helperArgumentFiles = new Set();
  let standingTilesJudged = 0;
  let helperArguments = 0;
  const csharpFiles = csharpTestFiles({ root });
  const hostFiles = hostTestFiles({ root });
  for (const file of csharpFiles) {
    const reading = await csharpFixtureFindings({
      file,
      source: readFileSync(join(root, file), "utf8"),
      parser: csharp,
    });
    if (reading.unreadable) unreadable.push(file);
    for (const entry of reading.cleared ?? []) {
      standingTilesJudged += 1;
      cleared.push(entry);
      if (entry.outcome !== "helper") continue;
      helperArguments += 1;
      helperArgumentFiles.add(file);
    }
    for (const finding of reading.findings)
      if (finding.code === "test_hand_built_standing_coordinate") standingTilesJudged += 1;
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
  const clearedReasons = new Map();
  // The helper's own arguments are the other half of the population line, so they are not counted as clearances here:
  // the printed counts must add up to the literals judged.
  for (const entry of cleared)
    if (entry.outcome !== "helper") clearedReasons.set(entry.reason, (clearedReasons.get(entry.reason) ?? 0) + 1);
  return {
    examined: csharpFiles.length + hostFiles.length,
    csharpFiles,
    hostFiles,
    findings,
    unreadable,
    cleared,
    clearedReasons,
    standingTilesJudged,
    helperArguments,
    helperArgumentFiles: helperArgumentFiles.size,
  };
}

/** The verdict, from the reading and the ledger. */
export function evaluateTestFixtureAuthority({ reading, ledger }) {
  return judgeQualityReading({ reading, ledger });
}

/** The reasons the cleared coordinates name, most frequent first, so the population line says WHY they were cleared. */
function clearedReasonSummary(clearedReasons, limit = 4) {
  const ranked = [...clearedReasons].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], "en"));
  const named = ranked.slice(0, limit).map(([reason, count]) => `${reason}=${count}`);
  if (ranked.length > limit) named.push(`+${ranked.length - limit} more reasons`);
  return named.length === 0 ? "none" : named.join(",");
}

function report(reading, verdict, ledger) {
  const standingFindings = reading.findings.filter(
    (finding) => finding.code === "test_hand_built_standing_coordinate",
  ).length;
  const clearedCoordinates = reading.cleared.length - reading.helperArguments;
  reportQualityReading({
    population:
      `test files examined ${reading.examined} (csharp ${reading.csharpFiles.length}, host ${reading.hostFiles.length}) · ` +
      `unreadable ${reading.unreadable.length} · standing-tile literals judged ${reading.standingTilesJudged} = ` +
      `${reading.helperArguments} placement-helper arguments (in ${reading.helperArgumentFiles} files) + ` +
      `${clearedCoordinates} cleared as not-a-body-position (${clearedReasonSummary(reading.clearedReasons)}) + ` +
      `${standingFindings} findings`,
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
  // The other half of the ledger: what the rule cleared, and where it says so. A reader auditing a green run needs the
  // reasons beside the count, or "cleared" is the same silence the whole-file escape produced.
  if (argv.includes("--cleared"))
    for (const entry of reading.cleared)
      process.stdout.write(`cleared ${entry.file}: ${entry.coordinate} -> ${entry.reason}\n`);
  process.stdout.write(
    `${JSON.stringify({
      gate: gateDeclaration.id,
      status: verdict.status,
      examined: reading.examined,
      csharpFiles: reading.csharpFiles.length,
      hostFiles: reading.hostFiles.length,
      unreadable: reading.unreadable.length,
      standingTilesJudged: reading.standingTilesJudged,
      helperArguments: reading.helperArguments,
      clearedCoordinates: reading.cleared.length - reading.helperArguments,
      held: verdict.held,
      ledger: ledger.recorded.size,
      findings: verdict.findings.map((entry) => `${entry.code}:${entry.file}`),
    })}\n`,
  );
  return EXIT_STATUS[verdict.status];
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));
