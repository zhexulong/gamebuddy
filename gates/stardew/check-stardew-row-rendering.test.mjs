// red-proof: inject a `published` verdict whose field no renderer reads -> `verdict_published_field_not_rendered` -> exit 1;
//   a renderer that prints literal `true`/`false` -> `rendered_row_uses_boolean_noise` -> exit 1; a verdict table that
//   publishes nothing -> blocked (exit 2), because a population of zero agrees with every assertion
//   (gates/stardew/check-stardew-row-rendering.test.mjs).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { evaluateRowRendering } from "./check-stardew-row-rendering.mjs";
import {
  HOST_VOCABULARY_PATH,
  OBSERVATION_SCHEMA_PATH,
  VERDICT_TABLE_PATH,
  judgePublishedRowRendering,
} from "./check-stardew-instance-property-coverage.mjs";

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
    // The rendering rule reads the wire's own discriminators; this fixture declares a snapshot with none, which is the
    // shape a tree with nothing polymorphic has, and the `kind` falsifier passes its own schema to the judge directly.
    const schemaPath = join(root, OBSERVATION_SCHEMA_PATH);
    mkdirSync(join(schemaPath, ".."), { recursive: true });
    writeFileSync(schemaPath, JSON.stringify({ $defs: { BridgeSnapshot: { properties: {} } } }), "utf8");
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

test("names a family whose rows are polymorphic in `kind` and whose renderer reads none of it", () => {
  // MEASURED 2026-12-04 (`multiplayer-loop-dd3a784b`, day 4): `worldObjectTargets` rows for a tile the held furnace could
  // go on (`kind: "placement_candidate"`) printed as `可交互的物件 熔炉 (2,10)`, so the companion believed three furnaces
  // already stood by the stove, never placed hers, and every `machine_load` was refused by name.
  const vocabulary = `
const TARGET_FAMILY_LABELS = Object.freeze({
  worldObjectTargets: "可交互的物件",
});
const ROW_STATE_FIELDS = Object.freeze({});
function worldObjectSuffix(candidate) {
  const rotation = candidate.rotation;
  return typeof rotation === "number" ? " 朝" + String(rotation) : "";
}
const ROW_FAMILY_SUFFIXES = Object.freeze({
  worldObjectTargets: worldObjectSuffix,
});
`;
  const schema = JSON.stringify({
    $defs: {
      BridgeSnapshot: { properties: { worldObjectTargets: { items: { $ref: "#/$defs/worldObjectTarget" } } } },
      worldObjectTarget: { properties: { kind: { enum: ["placed_furniture", "placement_candidate"] } } },
    },
  });
  const findings = judgePublishedRowRendering({
    verdicts: [],
    vocabularySource: vocabulary,
    schemaText: schema,
  }).findings;
  const finding = findings.find((item) => item.code === "polymorphic_kind_not_rendered");
  assert.notEqual(finding, undefined, "the family's kind is a closed set of two and its renderer reads neither");
  assert.equal(finding.property, "worldObjectTargets");

  // THE SAME FAMILY, RENDERING ITS KIND, IS CLEAN: the rule is about the state the line omits, not about the family's name.
  const rendering = vocabulary.replace(
    "  const rotation = candidate.rotation;",
    '  if (candidate.kind === "placement_candidate") return " 空位";\n  const rotation = candidate.rotation;',
  );
  assert.equal(
    judgePublishedRowRendering({ verdicts: [], vocabularySource: rendering, schemaText: schema }).findings.filter(
      (item) => item.code === "polymorphic_kind_not_rendered",
    ).length,
    0,
  );
});

test("flags an unpaved surface that hides 不可锄 when tillable is false", () => {
  const hiddenGrass = `
const TARGET_FAMILY_LABELS = Object.freeze({ hoeDirtTargets: "地块" });
const ROW_STATE_FIELDS = Object.freeze({});
const ROW_FAMILY_SUFFIXES = Object.freeze({});
const SURFACE_LABELS = Object.freeze({ soil: "土地", dirt: "泥地", grass: "草地", stone: "石地", water: "水面" });
function tileTillableWord(row) {
  if (row.occupantKind === "none" && (row.surface === "soil" || row.surface === "dirt")) {
    return row.tillable === false && row.hoed !== true ? "不可锄" : null;
  }
  return row.tillable === true ? "可锄" : null;
}
`;
  const findings = judgePublishedRowRendering({ verdicts: [], vocabularySource: hiddenGrass }).findings;
  const finding = findings.find((item) => item.code === "unpaved_surface_hides_untillable");
  assert.notEqual(finding, undefined);
  assert.match(finding.detail, /grass/u);

  const explicitGrass = hiddenGrass.replace(
    'row.surface === "soil" || row.surface === "dirt"',
    'row.surface === "soil" || row.surface === "dirt" || row.surface === "grass"',
  );
  assert.equal(
    judgePublishedRowRendering({ verdicts: [], vocabularySource: explicitGrass }).findings.filter(
      (item) => item.code === "unpaved_surface_hides_untillable",
    ).length,
    0,
  );
});
