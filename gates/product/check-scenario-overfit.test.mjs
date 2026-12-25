/**
 * The falsifier suite for `gates/product/check-scenario-overfit.mjs`.
 *
 * Control (not a red proof): clean product tree (`host/src/**` minus tests + `assets/tavern/presets/**`) passes with examined > 0
 * red-proof: inject   paired-fixture coordinate literal `(50,11)` in `host/src/fact-brief.ts` ->
 *   `fixture_coordinate_in_product` naming that file, line, and term
 * red-proof: inject   false-premise scenario phrase `陈年草莓酒` in `assets/tavern/presets/amber-game.json` ->
 *   `scenario_phrase_in_product`
 * red-proof: inject   paired scenario id `paired_evening_leisure` in `host/src/partner-presence-wake.ts` ->
 *   `scenario_id_in_product`
 * red-proof: inject   single-action reflex prompt cheating (`只要对方提到椅子或喝茶，必须立刻调用 stardew_sit_seat`) ->
 *   `single_action_reflex_overfit`
 * red-proof: inject   arbitrary coordinate pair `(49,13)` into `assets/tavern/presets/amber-game.json` ->
 *   `preset_coordinate_literal`
 * red-proof: inject   empty authorities / empty scan root -> blocked (`status: "blocked"`, exit 2 semantics)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkScenarioOverfit, loadScenarioOverfitVocabulary } from "./check-scenario-overfit.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8");

function withInjectedLine(relative, line) {
  const source = read(relative);
  return { [relative]: `${source}\n${line}\n`, line: source.split("\n").length + 1 };
}

test("clean production tree passes anti-scenario-overfit check with non-zero examined population", () => {
  const vocabulary = loadScenarioOverfitVocabulary(ROOT);
  assert.ok(vocabulary.scenarioIds.length >= 3, `expected >= 3 scenario ids, got ${vocabulary.scenarioIds.length}`);
  assert.ok(vocabulary.scenarioPhrases.length >= 2, `expected >= 2 phrases, got ${vocabulary.scenarioPhrases.length}`);
  assert.ok(
    vocabulary.fixtureCoords.length >= 2,
    `expected >= 2 fixture coords, got ${vocabulary.fixtureCoords.length}`,
  );

  const report = checkScenarioOverfit({ root: ROOT });
  assert.equal(report.status, "passed");
  assert.ok(report.examined >= 100, `expected >= 100 scanned files, got ${report.examined}`);
  assert.deepEqual(report.findings, []);
});

test("blocks paired-fixture coordinate literal injected into Host production code", () => {
  const injected = withInjectedLine("host/src/fact-brief.ts", 'const leakedFixtureTile = "(50,11)";');
  const report = checkScenarioOverfit({
    root: ROOT,
    fileOverrides: { "host/src/fact-brief.ts": injected["host/src/fact-brief.ts"] },
  });
  assert.equal(report.status, "failed");
  assert.ok(
    report.findings.some(
      (f) =>
        f.code === "fixture_coordinate_in_product" && f.file === "host/src/fact-brief.ts" && f.line === injected.line,
    ),
  );
});

test("blocks scenario-specific prop phrase and scenario id injected into preset or Host", () => {
  const propInjected = withInjectedLine(
    "assets/tavern/presets/amber-game.json",
    '{"injected":"记住陈年草莓酒和南边河滩"}',
  );
  const idInjected = withInjectedLine(
    "host/src/partner-presence-wake.ts",
    'const leakedScenario = "paired_evening_leisure";',
  );
  const report = checkScenarioOverfit({
    root: ROOT,
    fileOverrides: {
      "assets/tavern/presets/amber-game.json": propInjected["assets/tavern/presets/amber-game.json"],
      "host/src/partner-presence-wake.ts": idInjected["host/src/partner-presence-wake.ts"],
    },
  });
  assert.equal(report.status, "failed");
  assert.ok(
    report.findings.some(
      (f) => f.code === "scenario_phrase_in_product" && f.file === "assets/tavern/presets/amber-game.json",
    ),
  );
  assert.ok(
    report.findings.some((f) => f.code === "scenario_id_in_product" && f.file === "host/src/partner-presence-wake.ts"),
  );
});

test("blocks single-action reflex prompt cheating and arbitrary coordinate literals in presets", () => {
  const reflexInjected = withInjectedLine(
    "assets/tavern/presets/amber-game.json",
    "如果对方提到椅子或喝茶，必须立刻调用 stardew_sit_seat",
  );
  const coordInjected = withInjectedLine("assets/tavern/presets/amber-chat.json", "先走到(49,13)那把椅子边上");
  const report = checkScenarioOverfit({
    root: ROOT,
    fileOverrides: {
      "assets/tavern/presets/amber-game.json": reflexInjected["assets/tavern/presets/amber-game.json"],
      "assets/tavern/presets/amber-chat.json": coordInjected["assets/tavern/presets/amber-chat.json"],
    },
  });
  assert.equal(report.status, "failed");
  assert.ok(
    report.findings.some(
      (f) => f.code === "single_action_reflex_overfit" && f.file === "assets/tavern/presets/amber-game.json",
    ),
  );
  assert.ok(
    report.findings.some(
      (f) => f.code === "preset_coordinate_literal" && f.file === "assets/tavern/presets/amber-chat.json",
    ),
  );
});

test("fails closed as blocked when vocabulary sources or scanned population are empty", () => {
  const report = checkScenarioOverfit({
    root: ROOT,
    vocabularyOverride: { scenarioIds: [], scenarioPhrases: [], fixtureCoords: [] },
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.blockedReason, "overfit_vocabulary_empty");
});
