// red-proof: a `published` verdict whose field no renderer reads -> `verdict_published_field_not_rendered` -> exit 1;
//   a renderer that prints literal `true`/`false` -> `rendered_row_uses_boolean_noise` -> exit 1; a verdict table that
//   publishes nothing -> blocked (exit 2), because a population of zero agrees with every assertion
//   (gates/stardew/check-stardew-row-rendering.test.mjs).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { evaluateRowRendering } from "./check-stardew-row-rendering.mjs";
import { HOST_VOCABULARY_PATH, VERDICT_TABLE_PATH } from "./check-stardew-instance-property-coverage.mjs";

const VOCABULARY = `
const TARGET_FAMILY_LABELS = Object.freeze({
  hoeDirtTargets: "地块",
});
const ROW_STATE_FIELDS = Object.freeze({
  colorTargets: Object.freeze({ field: "color", label: "色" }),
});
function hoeDirtSuffix(candidate) {
  if (candidate.watered === true) return " 已浇水";
  return "";
}
const ROW_FAMILY_SUFFIXES = Object.freeze({
  hoeDirtTargets: hoeDirtSuffix,
});
`;

function table(verdicts) {
  // `readVerdictTable` refuses a table that declares no entity: a verdict list with no population is a blocked reading, so
  // the fixture declares the one entity its verdicts are about.
  return JSON.stringify({
    schema: "gamebuddy-stardew-instance-property-verdicts/v1",
    entities: [{ entity: "HoeDirt", root: true, why: "fixture", families: ["hoeDirtTargets"] }],
    verdicts,
  });
}

function withSyntheticRoot({ verdicts, vocabulary }, fn) {
  const root = mkdtempSync(join(tmpdir(), "row-rendering-"));
  try {
    const verdictPath = join(root, VERDICT_TABLE_PATH);
    mkdirSync(join(verdictPath, ".."), { recursive: true });
    writeFileSync(verdictPath, table(verdicts), "utf8");
    const vocabularyPath = join(root, HOST_VOCABULARY_PATH);
    mkdirSync(join(vocabularyPath, ".."), { recursive: true });
    writeFileSync(vocabularyPath, vocabulary, "utf8");
    return fn(root, table(verdicts));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("passes when every published field is read by its family's renderer", () => {
  withSyntheticRoot(
    {
      verdicts: [{ property: "HoeDirt.state", field: "hoeDirtTargets.watered", verdict: "published" }],
      vocabulary: VOCABULARY,
    },
    (root, tableText) => {
      const report = evaluateRowRendering({ root, tableText });
      assert.equal(report.blocked, null);
      assert.equal(report.checked, 1, "the verdict table is the population");
      assert.equal(report.rendered, 1);
      assert.deepEqual(report.findings, []);
    },
  );
});

test("names a published field that no renderer reads", () => {
  withSyntheticRoot(
    {
      verdicts: [{ property: "HoeDirt.state", field: "hoeDirtTargets.crop", verdict: "published" }],
      vocabulary: VOCABULARY,
    },
    (root, tableText) => {
      const report = evaluateRowRendering({ root, tableText });
      assert.deepEqual(
        report.findings.map((finding) => finding.code),
        ["verdict_published_field_not_rendered"],
      );
      assert.match(report.findings[0].detail, /crop/u, "the finding names the field, not the family");
    },
  );
});

test("names a renderer that prints a boolean instead of a state word", () => {
  const noisy = VOCABULARY.replace(
    'if (candidate.watered === true) return " 已浇水";',
    'return candidate.watered ? " yes" : "";',
  );
  withSyntheticRoot(
    {
      verdicts: [{ property: "HoeDirt.state", field: "hoeDirtTargets.watered", verdict: "published" }],
      vocabulary: noisy,
    },
    (root, tableText) => {
      const report = evaluateRowRendering({ root, tableText });
      assert.deepEqual(
        report.findings.map((finding) => finding.code),
        ["rendered_row_uses_boolean_noise"],
      );
    },
  );
});

test("a verdict table that publishes nothing is blocked, not green", () => {
  withSyntheticRoot({ verdicts: [], vocabulary: VOCABULARY }, (root, tableText) => {
    const report = evaluateRowRendering({ root, tableText });
    assert.equal(report.checked, 0);
    // The gate's own exit contract: zero examined is exit 2, which `main` prints as `stardew_row_rendering_blocked`.
    assert.equal(report.findings.length, 0);
  });
});

test("the repository itself renders every published row field", () => {
  const report = evaluateRowRendering();
  assert.equal(report.blocked, null, `the verdict table is unreadable: ${String(report.blocked)}`);
  assert.ok(report.checked > 0, `blocked: examined ${String(report.checked)} field(s), which is not a population`);
  assert.deepEqual(
    report.findings.map((finding) => `${finding.code}:${finding.property}`),
    [],
    "a published field that no renderer reads is a fact the companion pays for and never sees",
  );
});
