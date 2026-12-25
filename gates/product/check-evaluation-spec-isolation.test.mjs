/**
 * The falsifier suite for `gates/product/check-evaluation-spec-isolation.mjs`.
 *
 * Every case is either an INJECTION into a copy of a real product file or a hand-built authority, because the defect
 * this gate exists for is a product line that named the evaluation's own vocabulary: `3x20` stood in thirteen Host
 * comments, `mine_delve` in two, and `003a988f3` shipped `连片最大的一块现在是 4x7 格` in the frame she reads off
 * `largestRectangle`. A text that is present in this tree cannot be made present twice by describing it, so the
 * injections hand the gate an override rather than writing into the tree.
 *
 * red-proof: history  `checkEvaluationSpecIsolation()` is green over this tree at `examined 437 file(s) · 71 term(s)`,
 *   and the same reading was twenty findings and `blocked` on the bytes before this lane reworded them
 * red-proof: inject  `clear_and_plant_long_patch` into a description literal of a scanned Host file ->
 *   `task_id_in_the_product_layer` naming `file:line:term`, the term reported BY its line
 * red-proof: inject  `3x20` into a `//` comment -> `declared_dimension_in_the_product_layer`, so the comment syntax is
 *   not an exemption; and `18x10` beside it stays green, so the boundary is the word and not the digits
 * red-proof: inject  `largestRectangle` into the same comment -> `criterion_field_in_the_product_layer`, which is the
 *   vocabulary `003a988f3` leaked into the runner's nudge line
 * red-proof: inject  `withFileTypes` (a Node option inside the task pool's reader helper) -> NOT a term: the pool module
 *   is this gate's task authority and not part of the criterion's field population, and leaving its edge in made the
 *   gate red on two Host files that call the same API
 * red-proof: inject  a criterion field set with `actionId` removed -> `exemption_expired:actionId`, so an exemption
 *   cannot outlive the member it excuses
 * red-proof: inject  an exemption whose term no scanned file names -> `exemption_unused`, so it cannot outlive the
 *   product line that needed it either
 * red-proof: inject  both authorities empty -> `evaluation_vocabulary_empty`, blocked, exit 2
 * red-proof: inject  an authority that did not load -> `authority_unreadable`, blocked, exit 2
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkEvaluationSpecIsolation,
  criterionFieldNames,
  criterionSources,
  declaredExtents,
  evaluationVocabulary,
  exemptionFindings,
  extentTerms,
  loadAuthorities,
  renderReport,
  rotationTaskIds,
  SHARED_WITH_THE_PRODUCT_LAYER,
  scannedFiles,
} from "./check-evaluation-spec-isolation.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8");

const HOST_FILE = "host/src/game-connection.ts";

/** The scanned file's own text with one line appended, which is how a spoiler arrives in a real file. */
function withLine(relative, line) {
  const source = read(relative);
  return { [relative]: `${source}\n${line}\n`, lines: source.split("\n").length + 1 };
}

const codesOf = (result) => result.findings.map((finding) => finding.code);
const membersOf = (result) => result.findings.map((finding) => finding.member);

test("the product layer of this tree names none of the evaluation's vocabulary", async () => {
  const result = await checkEvaluationSpecIsolation();
  assert.deepEqual(result.findings, []);
  assert.equal(result.status, "passed");
  assert.ok(result.examined.files > 0, "the scanned layer resolved to no file");
  assert.ok(result.examined.terms > 0, "the authorities derived no term");
});

test("the vocabulary is derived from the authorities, and the terms this lane measured are inside it", async () => {
  const authorities = await loadAuthorities();
  assert.deepEqual(authorities.problems, []);
  const taskIds = rotationTaskIds(authorities);
  assert.ok(taskIds.includes("mine_delve"), "the task id two Host comments named is not in the population");
  assert.ok(taskIds.includes("clear_and_plant_long_patch"), "the task whose extent leaked is not in the population");
  assert.deepEqual(
    declaredExtents(authorities).map((extent) => `${String(extent.width)}x${String(extent.height)}`),
    ["3x20"],
    "the declared extents are not the ones the shape criteria state",
  );
  assert.deepEqual(
    [...extentTerms({ width: 3, height: 20 })].sort(),
    [
      "3x20",
      "3 格宽",
      "3格宽",
      "20 格长",
      "20格长",
      "3-wide, 20-long",
      "20x3",
      "20 格宽",
      "20格宽",
      "3 格长",
      "3格长",
      "20-wide, 3-long",
    ].sort(),
    "the two orientations, the two Chinese spacings and the English prose form are not all rendered",
  );
  const fields = await criterionFieldNames(await criterionSources(ROOT, (file) => readFileSync(file, "utf8")));
  for (const field of ["largestRectangle", "patchWindow", "patchTiles", "limitingFactors"])
    assert.ok(fields.includes(field), `the criterion field this gate exists for is missing: ${field}`);
  assert.ok(
    !fields.includes("withFileTypes"),
    "a Node option in the task pool's reader helper is not the criterion's vocabulary",
  );
});

test("a rotation task id named beside a production rule is refused, by file and line", async () => {
  const { [HOST_FILE]: source, lines } = withLine(HOST_FILE, "      // the day is clear_and_plant_long_patch again");
  const result = await checkEvaluationSpecIsolation({ overrides: { [HOST_FILE]: source } });
  assert.equal(result.status, "failed");
  assert.deepEqual(codesOf(result), ["task_id_in_the_product_layer"]);
  assert.deepEqual(membersOf(result), [`${HOST_FILE}:${String(lines)}:clear_and_plant_long_patch`]);
  assert.match(result.findings[0].detail, /the evaluation's own schedule/u);
});

test("a declared extent in a comment is refused, and a rectangle the criteria never declared is not", async () => {
  const injected = withLine(HOST_FILE, "      // it packed the same 3x20 patch for charge 0, over an 18x10 scatter");
  const result = await checkEvaluationSpecIsolation({ overrides: { [HOST_FILE]: injected[HOST_FILE] } });
  assert.deepEqual(codesOf(result), ["declared_dimension_in_the_product_layer"]);
  assert.deepEqual(membersOf(result), [`${HOST_FILE}:${String(injected.lines)}:3x20`]);
  assert.match(result.findings[0].detail, /the judge's rubric/u);
});

test("a criterion field name in a comment is refused, which is the vocabulary the frame leaked", async () => {
  const injected = withLine(HOST_FILE, "      // 连片最大的一块现在是 4x7 格, read off largestRectangle");
  const result = await checkEvaluationSpecIsolation({ overrides: { [HOST_FILE]: injected[HOST_FILE] } });
  assert.deepEqual(codesOf(result), ["criterion_field_in_the_product_layer"]);
  assert.deepEqual(membersOf(result), [`${HOST_FILE}:${String(injected.lines)}:largestRectangle`]);
  assert.match(result.findings[0].detail, /003a988f3/u);
});

test("an exemption expires when the criterion stops declaring its member", () => {
  const findings = exemptionFindings([], []);
  for (const term of Object.keys(SHARED_WITH_THE_PRODUCT_LAYER))
    assert.ok(
      findings.some((finding) => finding.code === "exemption_expired" && finding.member === term),
      `an exemption that excuses nothing was not named: ${term}`,
    );
});

test("an exemption expires when no scanned line names its member any more", () => {
  const declared = Object.keys(SHARED_WITH_THE_PRODUCT_LAYER).map((term) => ({ term, kind: "criterion_field" }));
  const findings = exemptionFindings(declared, []);
  for (const term of Object.keys(SHARED_WITH_THE_PRODUCT_LAYER))
    assert.ok(
      findings.some((finding) => finding.code === "exemption_unused" && finding.member === term),
      `an exemption nothing needs any more was not named: ${term}`,
    );
});

test("no term at all is blocked, because an empty vocabulary agrees with every line", async () => {
  const result = await checkEvaluationSpecIsolation({
    authorities: {
      loaded: { problems: [], actionHints: {}, sweepTasks: [], preconditions: {}, criteria: {} },
      taskIds: [],
      criterionFields: [],
    },
  });
  assert.equal(result.status, "blocked");
  assert.ok(codesOf(result).includes("evaluation_vocabulary_empty"));
  assert.ok(codesOf(result).includes("vocabulary_source_empty"));
  assert.equal(renderReport(result).exitCode, 2);
});

test("an authority that did not load is blocked by name, not by a stack trace", async () => {
  const result = await checkEvaluationSpecIsolation({
    authorities: {
      loaded: {
        problems: [{ path: "tools/lib/task-purpose.mjs", reason: "SyntaxError: missing export" }],
        actionHints: {},
        sweepTasks: [],
        preconditions: {},
        criteria: {},
      },
      taskIds: [],
      criterionFields: [],
    },
  });
  assert.equal(result.status, "blocked");
  const unreadable = result.findings.filter((finding) => finding.code === "authority_unreadable");
  assert.equal(unreadable.length, 1);
  assert.equal(unreadable[0].member, "tools/lib/task-purpose.mjs");
  assert.match(unreadable[0].detail, /SyntaxError: missing export/u);
});

test("the scanned layer is the product text and not the falsifiers beside it", () => {
  const { files, skipped } = scannedFiles(ROOT);
  assert.ok(files.includes("assets/tavern/presets/default-companion/card.json"), "the shipped card is not read");
  assert.ok(!files.some((file) => /\.test(?:-support)?\.ts$/u.test(file)), "a falsifier is inside the population");
  assert.ok(skipped.includes("assets/tavern/presets/default-companion/avatar.png"), "a binary was read as text");
});

test("a shape criterion that declares no rectangle contributes no term", async () => {
  const vocabulary = await evaluationVocabulary({
    criteria: {},
    preconditions: {
      buy_seeds_and_expand_plot: [{ fact: "soil_ground", width: 1, height: 1, tiles: 20, hoed: false }],
    },
    taskIds: [],
    criterionFields: [],
  });
  assert.deepEqual(vocabulary.declared, []);
});
