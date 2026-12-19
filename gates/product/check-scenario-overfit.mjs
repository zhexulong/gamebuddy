#!/usr/bin/env node
/**
 * Guard: developer / agent scenario overfit never reaches product presets or Host code.
 *
 * WHY. Benchmark fixtures (`paired_evening_leisure`, `(50,11)` chair anchor, `(52,12)` companion tile,
 * false-premise props like `陈年草莓酒` / `南边河滩`) test whether generic companion behaviour holds across
 * worlds. Copying a fixture tile, scenario id, scenario-specific prop, or single-action reflex rule
 * ("whenever player mentions chair/tea -> must call stardew_sit_seat") into presets or Host code passes
 * one canned test while breaking generality across arbitrary Stardew saves and future games.
 *
 * POPULATION FROM AUTHORITY (derived, not hand-listed):
 *   - `tools/lib/paired-companion-scenarios.mjs`: scenario ids & distinctive scenario script props
 *   - `integrations/stardew/PairedCompanionWorkshopSetup.cs`: registered Mod fixture scenario ids (`native_paired_*`)
 *   - `tools/lib/paired-companion-chat-cross-surface.mjs`: cross-surface false-premise anchor nouns
 *   - `tools/live-run/stardew/companion-bubble-log.test.mjs` & `integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/navigationexecutionmanagertests.cs`:
 *     pinned farm test-fixture tile coordinates
 *
 * red-proof: inject  injecting `(50,11)`, `陈年草莓酒`, `paired_evening_leisure`, a `(49,13)` preset coord, or a
 *   tea/chair -> `stardew_sit_seat` reflex rule fails with exit 1 naming file, line, and term (gates/product/check-scenario-overfit.test.mjs)
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";

export const gateDeclaration = {
  id: "check-scenario-overfit",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

export const SCANNED_ROOTS = Object.freeze(["host/src", "assets/tavern/presets"]);
const TEXT_EXTENSIONS = new Set([".ts", ".json", ".md"]);
const FALSIFIER_SUFFIX = /(?:\.test|\.test-support)\.ts$/u;
const EXCLUDED_DIRS = new Set(["test-fixtures"]);

const REFLEX_CHEAT_PATTERN =
  /(?:如果|只要|每当|一旦)[^\n。]{0,40}(?:提到|聊到|说到|想|累|坐|椅子|家具|茶|喝|酒|画)[^\n。]{0,40}(?:必须|立刻|马上|先|直接)[^\n。]{0,12}(?:stardew_[a-z_]+|sit_seat|express_emote|face_direction|hold_up_item|accompany_player)/u;
const PRESET_COORD_LITERAL = /[(（]\s*\d{1,3}\s*[,，]\s*\d{1,3}\s*[)）]/u;

function readIfExists(fullPath) {
  if (!existsSync(fullPath)) return "";
  const raw = readFileSync(fullPath, "utf8");
  return /\.(?:m?js|ts|tsx)$/u.test(fullPath) ? withoutComments(raw) : raw;
}

function uniqueSorted(values) {
  return Object.freeze([...new Set(values.filter(Boolean))].sort());
}

// source-invariant: scenario ids and fixture anchor tokens are declared as string literals in their authorities
// source-expiry: when Mod and tools consume a shared JSON scenario manifest export instead of reading these literals
function extractMatches(text, regex) {
  const hits = [];
  for (const match of text.matchAll(regex)) hits.push(match[1] ?? match[0]);
  return hits;
}

export function loadScenarioOverfitVocabulary(root) {
  const scenariosSrc = readIfExists(path.join(root, "tools/lib/paired-companion-scenarios.mjs"));
  const modSetupSrc = readIfExists(path.join(root, "integrations/stardew/PairedCompanionWorkshopSetup.cs"));
  const crossSrc = readIfExists(path.join(root, "tools/lib/paired-companion-chat-cross-surface.mjs"));
  const bubbleTestSrc = readIfExists(path.join(root, "tools/live-run/stardew/companion-bubble-log.test.mjs"));
  const navTestSrc = readIfExists(
    path.join(
      root,
      "integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/navigationexecutionmanagertests.cs",
    ),
  );

  const scenarioIds = uniqueSorted([
    ...extractMatches(scenariosSrc, /\bid:\s*"((?:paired_[a-z0-9_]+|midtask_handoff))"/gu),
    ...extractMatches(modSetupSrc, /"(native_paired_[a-z0-9_]+)"/gu),
  ]);

  const falsePremiseLine = crossSrc.match(/falsePremisePrompt\s*=\s*"([^"]+)"/u)?.[1] ?? "";
  const scenarioPhrases = uniqueSorted([
    ...extractMatches(falsePremiseLine, /(南边河滩|陈年草莓酒)/gu),
    ...extractMatches(scenariosSrc, /(旧速写本|黑莓脆皮饼)/gu),
  ]);

  const fixtureCoords = uniqueSorted(
    [
      ...extractMatches(bubbleTestSrc, /tile=(\d{1,3},\d{1,3})/gu),
      ...extractMatches(navTestSrc, /new Vector2\((\d{1,3},\s*\d{1,3})\)/gu).map((pair) => pair.replace(/\s+/gu, "")),
    ].filter((pair) => {
      const [x] = pair.split(",").map(Number);
      return Number.isInteger(x) && x >= 20;
    }),
  );

  return Object.freeze({ scenarioIds, scenarioPhrases, fixtureCoords });
}

export function collectProductFiles(root) {
  const files = [];
  const walk = (rel) => {
    for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIRS.has(entry.name)) walk(child);
        continue;
      }
      if (FALSIFIER_SUFFIX.test(entry.name)) continue;
      if (TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) files.push(child);
    }
  };
  for (const base of SCANNED_ROOTS) {
    if (statSync(path.join(root, base), { throwIfNoEntry: false })?.isDirectory()) walk(base);
  }
  return Object.freeze(files.sort());
}

function buildCoordRegex(coords) {
  if (coords.length === 0) return null;
  const parts = coords.map((pair) => {
    const [x, y] = pair.split(",");
    return `(?<!\\d)${x}\\s*,\\s*${y}(?!\\d)`;
  });
  return new RegExp(`(?:${parts.join("|")})`, "u");
}

function findLineOverfits(file, line, lineNumber, matchers) {
  const findings = [];
  const push = (code, term) => findings.push(Object.freeze({ code, file, line: lineNumber, term }));

  if (matchers.idRegex) {
    const m = line.match(matchers.idRegex);
    if (m) push("scenario_id_in_product", m[0]);
  }
  if (matchers.phraseRegex) {
    const m = line.match(matchers.phraseRegex);
    if (m) push("scenario_phrase_in_product", m[0]);
  }
  if (matchers.coordRegex) {
    const m = line.match(matchers.coordRegex);
    if (m) push("fixture_coordinate_in_product", m[0]);
  }
  if (file.startsWith("assets/tavern/presets/") && PRESET_COORD_LITERAL.test(line)) {
    push("preset_coordinate_literal", line.match(PRESET_COORD_LITERAL)[0]);
  }
  if (REFLEX_CHEAT_PATTERN.test(line)) {
    push("single_action_reflex_overfit", line.match(REFLEX_CHEAT_PATTERN)[0].slice(0, 60));
  }
  return findings;
}

export function checkScenarioOverfit({ root, fileOverrides = {}, vocabularyOverride = null } = {}) {
  const resolvedRoot = root ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const vocab = vocabularyOverride ?? loadScenarioOverfitVocabulary(resolvedRoot);
  if (vocab.scenarioIds.length === 0 || vocab.scenarioPhrases.length === 0 || vocab.fixtureCoords.length === 0) {
    return Object.freeze({
      gate: "check_scenario_overfit/v1",
      status: "blocked",
      blockedReason: "overfit_vocabulary_empty",
      examined: 0,
      vocabulary: vocab,
      findings: Object.freeze([]),
    });
  }

  const files = collectProductFiles(resolvedRoot);
  if (files.length === 0) {
    return Object.freeze({
      gate: "check_scenario_overfit/v1",
      status: "blocked",
      blockedReason: "scanned_layer_empty",
      examined: 0,
      vocabulary: vocab,
      findings: Object.freeze([]),
    });
  }

  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const matchers = {
    idRegex: new RegExp(`(?<![\\w$])(?:${vocab.scenarioIds.map(escape).join("|")})(?![\\w$])`, "u"),
    phraseRegex: new RegExp(`(?:${vocab.scenarioPhrases.map(escape).join("|")})`, "u"),
    coordRegex: buildCoordRegex(vocab.fixtureCoords),
  };

  const findings = [];
  for (const file of files) {
    const rawText = Object.hasOwn(fileOverrides, file)
      ? fileOverrides[file]
      : readFileSync(path.join(resolvedRoot, file), "utf8");
    const text = /\.(?:m?js|ts|tsx)$/u.test(file) ? withoutComments(rawText) : rawText;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      findings.push(...findLineOverfits(file, lines[i], i + 1, matchers));
    }
  }

  return Object.freeze({
    gate: "check_scenario_overfit/v1",
    status: findings.length === 0 ? "passed" : "failed",
    examined: files.length,
    vocabulary: vocab,
    findings: Object.freeze(findings),
  });
}

function main() {
  const json = process.argv.includes("--json");
  const report = checkScenarioOverfit();
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const counts = report.vocabulary;
    console.log(
      `scenario_overfit status=${report.status} examined=${report.examined} scenarioIds=${counts.scenarioIds.length} phrases=${counts.scenarioPhrases.length} coords=${counts.fixtureCoords.length} findings=${report.findings.length}`,
    );
    for (const f of report.findings) {
      console.log(`  ${f.code}: ${f.file}:${f.line}: ${f.term}`);
    }
  }
  process.exitCode = report.status === "passed" ? 0 : report.status === "failed" ? 1 : 2;
}

if (typeof process.argv[1] === "string" && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
