/**
 * The falsifiers for `check-observation-not-pinned.mjs`.
 *
 * Every case points the gate at a COPY of the tree it reads and changes one thing, so what is measured is the gate's own
 * reading of files rather than a re-implementation of it. The claims under test:
 *
 *   1. THE TREE PASSES, and the population is derived from authorities - the wire schema's own row types and their
 *      `"const"`s, the Mod's `Bridge*` records and the constructions that fill them, and the classifier the rectangle
 *      row answers `occupantKind` from. Nothing here lists a const or a row type the schema would not.
 *   2. A CONST THE PRODUCER DOES NOT ENFORCE IS NAMED. Restoring `treeChopSourceTarget.health`'s `const: 1` is
 *      `observation_fact_pinned_to_a_constant:treeChopSourceTargets:health`, even though the family publishes the
 *      field: the producer puts `tree.health.Value` there.
 *   3. THE LITERAL HALF IS CHECKED TOO. Replacing the literal a const rests on with a live engine read makes the same
 *      code name that field, so a producer edit cannot silently leave a const unearned.
 *   4. A ROW THAT REDUCES AN OBJECT TO A CATEGORY IS NAMED, per class and per fact: deleting the five `tree*` fields
 *      from `$defs.tileAreaRow` is `observation_row_reduces_an_object_to_a_category:tileAreaRow:Tree:hasMoss` and its
 *      `stump`/`tapped` siblings - the shipped defect, replayed against the wire that had it.
 *   5. WHAT IT CANNOT CHECK IS REPORTED. A row type whose producer this gate cannot find is `not_measured:<reason>`, and
 *      a tree with no row type at all is blocked (exit 2) rather than green.
 *
 * red-proof: inject a row pinned into the static projection -> `observation_row_pinned`; the case starts here: {
          "description": "Durability left out of a mature tree's 10. A tree is felled at <= 0, and an axe swing removes 1 or more, so this is a reading of one tree rather than a flag.",
          "type": "number",
          "minimum": 0,
          "maximum": 10
        }` on `treeChopSourceTarget` -> `observation_fact_pinned_to_a_constant`
 *   naming `treeChopSourceTargets:health` (this suite)
 * red-proof: inject  `crabPot.bait.Value.Stack` where the bait RESULT producer passes the literal `1` ->
 *   `observation_fact_pinned_to_a_constant` naming `baitCrabPotResultTargets:baitStack` (this suite)
 * red-proof: inject  the five `tree*` fields deleted from `$defs.tileAreaRow` -> `observation_row_reduces_an_object_to_a_category`
 *   naming `tileAreaRow:Tree:hasMoss`, `:stump` and `:tapped` (this suite)
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { auditObservationPinning } from "./check-observation-not-pinned.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const GATE = fileURLToPath(new URL("./check-observation-not-pinned.mjs", import.meta.url));
const SCHEMA = "protocol/bridge-v1.schema.json";
const MOD = "integrations/stardew";

/** A copied tree the gate can be pointed at, so an injected defect is the only difference from the real one. */
function fixtureTree(t) {
  const root = mkdtempSync(join(tmpdir(), "observation-not-pinned-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(REPOSITORY_ROOT, SCHEMA), join(root, SCHEMA));
  cpSync(join(REPOSITORY_ROOT, MOD), join(root, MOD), { recursive: true });
  return root;
}

/** Replace `from` with `to` in one fixture file, asserting the splice landed so a stale case reds as itself. */
function splice(root, relative, from, to) {
  const path = join(root, relative);
  const source = readFileSync(path, "utf8");
  const present = from instanceof RegExp ? from.test(source) : source.includes(from);
  assert.ok(present, `the fixture no longer contains the text this case edits in ${relative}: ${String(from)}`);
  writeFileSync(path, source.replace(from, to));
}

/** The gate as a command, so the exit code and the verdict line are measured rather than read off the module. */
function runGate(root) {
  const result = spawnSync(process.execPath, [GATE, "--root", root], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("the tree passes, and the population comes from the wire and the Mod's own producers", (t) => {
  const reading = auditObservationPinning({ root: fixtureTree(t) });
  assert.ok(
    reading.examined.consts > 0 && reading.examined.rowTypes > 0,
    `blocked: examined ${String(reading.examined.consts)} const(s) over ${String(reading.examined.rowTypes)} row type(s)`,
  );
  assert.deepEqual(reading.violations, [], `the tree pins a variable fact or reduces an object to a category`);
  // The verdict is spread over both rules, so a run that judged only one of them cannot read as green by accident.
  assert.ok(
    reading.examined.engineFacts > 0,
    "blocked: no engine fact was examined for any class a category field names, so rule two judged nothing",
  );
  assert.ok(
    reading.dispositions.every((entry) => entry.clearedBy !== null),
    `an examined const was neither cleared nor named: ${JSON.stringify(reading.dispositions.filter((entry) => entry.clearedBy === null))}`,
  );
  // Both pass sources are in use: a literal the record cannot vary, and a predicate the producer enforces.
  const sources = new Set(reading.dispositions.map((entry) => entry.clearedBy));
  assert.deepEqual(
    [...sources].sort(),
    ["literal", "predicate"],
    "both sources of a const must be exercised by the tree",
  );
});

test("a const the producer does not enforce is named, whatever the family publishes", (t) => {
  const root = fixtureTree(t);
  splice(
    root,
    SCHEMA,
    `"health": {
          "description": "Durability left out of a mature tree's 10. A tree is felled at <= 0, and an axe swing removes 1 or more, so this is a reading of one tree rather than a flag.",
          "type": "number",
          "minimum": 0,
          "maximum": 10
        }`,
    `"health": {
          "const": 1
        }`,
  );
  const { violations } = auditObservationPinning({ root });
  assert.deepEqual(
    violations.map((violation) => violation.code),
    [
      "observation_fact_pinned_to_a_constant:treeChopSourceTargets:health",
      // AND the row it pinned: with the five tree facts deleted, `tileAreaRow` answers for a tree carrying none of them,
      // which is the second half of the same defect.
      "observation_row_reduces_an_object_to_a_category:tileAreaRow:Tree:health",
    ],
    `the shipped pin must be red on its own: ${JSON.stringify(violations)}`,
  );
  assert.match(violations[0].detail, /tree\.health/u, "the refusal names the engine fact the producer puts there");
  assert.match(violations[0].detail, /farmhandtargetdiscovery\.cs:\d+/u, "and where the producer puts it");
});

test("the literal half is checked: a const whose literal became a live read is named", (t) => {
  const root = fixtureTree(t);
  splice(
    root,
    "integrations/stardew/farmhandexecutioncontroller.farmingconstructionactions.cs",
    `crabPot.owner.Value.ToString(System.Globalization.CultureInfo.InvariantCulture), 1)`,
    `crabPot.owner.Value.ToString(System.Globalization.CultureInfo.InvariantCulture), crabPot.bait.Value!.Stack)`,
  );
  const { violations } = auditObservationPinning({ root });
  assert.deepEqual(
    violations.map((violation) => violation.code),
    ["observation_fact_pinned_to_a_constant:baitCrabPotResultTargets:baitStack"],
    `a const is only cleared while its literal stands: ${JSON.stringify(violations)}`,
  );
});

test("the shipped wire is RED: a tree reduced to a category, and four pins its producer never enforced", (t) => {
  const root = fixtureTree(t);
  // HEAD AS IT WAS (measured 2026-11-30), replayed field for field: `tileAreaRow` had no tree fact at all, and the two
  // tree families pinned `health`/`moss`/`tapped` to constants their producer does not enforce. A promise about one
  // particular tree was unanswerable by any channel, and both halves of that are this gate's business.
  const path = join(root, SCHEMA);
  const schema = JSON.parse(readFileSync(path, "utf8"));
  const row = schema.$defs.tileAreaRow;
  for (const field of ["treeSpecies", "treeGrowthStage", "treeMoss", "treeStump", "treeTapped"]) {
    assert.ok(field in row.properties, `the fixture's tile row no longer declares ${field}`);
    delete row.properties[field];
    row.required = row.required.filter((name) => name !== field);
  }
  schema.$defs.treeChopSourceTarget.properties.health = { const: 1 };
  schema.$defs.treeChopSourceTarget.properties.moss = { const: false };
  schema.$defs.treeChopResultTarget.properties.moss = { const: false };
  schema.$defs.treeChopResultTarget.properties.tapped = { const: false };
  writeFileSync(path, JSON.stringify(schema));
  const { violations } = auditObservationPinning({ root });
  const unanswerable = violations
    .map((violation) => violation.code)
    .filter((code) => code.startsWith("observation_row_"))
    .sort();
  assert.deepEqual(unanswerable, [
    "observation_row_reduces_an_object_to_a_category:tileAreaRow:Tree:hasMoss",
    "observation_row_reduces_an_object_to_a_category:tileAreaRow:Tree:health",
  ]);
  const pinned = violations
    .map((violation) => violation.code)
    .filter((code) => code.startsWith("observation_fact_"))
    .sort();
  assert.deepEqual(pinned, [
    "observation_fact_pinned_to_a_constant:treeChopResultTargets:moss",
    "observation_fact_pinned_to_a_constant:treeChopResultTargets:tapped",
    "observation_fact_pinned_to_a_constant:treeChopSourceTargets:health",
    "observation_fact_pinned_to_a_constant:treeChopSourceTargets:moss",
  ]);
  const detail = violations.find((violation) => violation.code.endsWith(":hasMoss"))?.detail ?? "";
  assert.match(detail, /occupantKind/u, "the refusal names the field that reduces the object to a word");
  assert.match(detail, /Tree\.hasMoss/u, "and the fact that is now unanswerable");
});

test("what it cannot check is reported as not measured rather than passed", (t) => {
  const root = fixtureTree(t);
  splice(root, "integrations/stardew/TileAreaQuery.cs", "return new BridgeTileAreaRow(", "return null!; /*");
  const { notMeasured } = auditObservationPinning({ root });
  assert.ok(
    notMeasured.some((line) => line.startsWith("tileAreaRow:")),
    `a row type whose producer this gate cannot read must be reported, not passed: ${notMeasured.join(" | ")}`,
  );
});

test("a tree with no row types at all is blocked rather than green", (t) => {
  const root = fixtureTree(t);
  const path = join(root, SCHEMA);
  const schema = JSON.parse(readFileSync(path, "utf8"));
  delete schema.$defs;
  writeFileSync(path, JSON.stringify(schema));
  const run = runGate(root);
  assert.equal(run.status, 2, `no population is not a pass: ${run.stdout}${run.stderr}`);
  assert.match(run.stderr, /no const or no row type was examined/u);
});
