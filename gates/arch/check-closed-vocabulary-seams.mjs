#!/usr/bin/env node
/**
 * Repository-wide multi-authority closed-vocabulary discovery gate.
 *
 * WHY THIS EXISTS (measured 2026-11-27). `tools/check-fact-seams.mjs` validates a
 * hand-curated seam ledger and ignores module-nested declarations (`only column-zero,
 * depth-zero`), same-package duplicates, TypeScript string-literal unions, and C#
 * arrays. Because of that blind spot, duplicated vocabularies like inline `windowMode`
 * casts (`stardew-production-lifecycle-coordinator.internal.ts:4134`),
 * `StCardImportClassification`, `DurableChatLiveness`, `VoiceCloudTtsConsent`, and
 * `SEASON_NAMES` accumulated across multiple files untracked.
 *
 * POPULATION & INVARIANT. Walks every production TS/MJS/C# source file (`host/src`,
 * `dialogue-web/src`, `tools`, `integrations/stardew` excluding tests and generated
 * artifacts), extracts every closed string-literal set (>= 3 domain tokens, array
 * literal or TS string union at ANY nesting depth), and groups by canonical sorted
 * token set. Any set declared literally in >= 2 distinct files whose untracked files
 * leave > 1 literal copy unaccounted by `tools/check-fact-seams.mjs` or
 * `tools/lib/duplicated-authority.mjs` is reported as a multi-authority finding.
 *
 * // source-invariant: Every multi-file closed string-literal vocabulary (>= 3 tokens)
 * //   across TS, MJS, and C# production sources must resolve to one single-authority
 * //   module/contract (or be accounted for in `check-fact-seams.mjs` / tightening debt).
 * // source-expiry: when all vocabularies derive from `contracts/*.v1.json` across TS,
 * //   MJS, and C# via `tools/generate-vocabulary.mjs` and the baseline reaches zero.
 *
 * red-proof: inject  a second literal `["visible","minimized","hidden","background"]`
 *   in a scratch tree -> `untracked_closed_vocabulary_copy`; resolve a recorded debt
 *   -> `stale_closed_vocabulary_baseline`; empty tree -> exit 2 (`blocked`); a smoke runner declaring
 *   a requirement its fixture also lists -> no copy finding while a duplicated domain beside it still is one.
 *   (gates/arch/check-closed-vocabulary-seams.test.mjs)
 */
// source-invariant: A closed string-literal vocabulary (>= 3 domain tokens) has one literal copy in the tree; a second copy
//   is a seam finding unless `tools/check-fact-seams.mjs` records the pair.
// source-expiry: when every such vocabulary is derived from a single descriptor and this walk finds no duplicate literal copy.

export const gateDeclaration = {
  id: "check-closed-vocabulary-seams",
  domain: "arch",
  tier: "l0",
  kind: "totality",
};

import { existsSync, globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import process from "node:process";
import { RUNNER_REQUIREMENT_DECLARATION_NAMES } from "../../tools/lib/fixture-action-coverage.mjs";
import { runGateMain, withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { executeBaselineGate } from "../../tools/lib/tightening-baseline.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const BASELINE_REL = "tools/closed-vocabulary-seams-baseline.json";
const requireFromHost = createRequire(new URL("../../host/package.json", import.meta.url));
const ts = requireFromHost("typescript");

const SKIP_PATH =
  /node_modules|\/dist\/|\/dist-test\/|\/bin\/|\/obj\/|\.test\.|\.private\.test\.|test-support|test-fixtures|\.generated\./u;
const SEAM_INFRA_FILES = new Set([
  "tools/check-fact-seams.mjs",
  "tools/lib/duplicated-authority.mjs",
  "gates/arch/check-closed-vocabulary-seams.mjs",
]);

function walkFiles(root, dir, exts) {
  const full = resolve(root, dir);
  if (!existsSync(full)) return [];
  const extPattern = exts.length === 1 ? `*${exts[0]}` : `*{${exts.join(",")}}`;
  return globSync(`**/${extPattern}`, { cwd: full })
    .map((rel) => `${dir}/${rel.replaceAll("\\", "/")}`)
    .filter((rel) => !SKIP_PATH.test(rel) && !rel.includes("/tests/") && !SEAM_INFRA_FILES.has(rel))
    .sort();
}

const DOMAIN_TOKEN = /^[A-Za-z0-9_.:/-]{2,64}$/u;
const NOISE_TOKENS = new Set(["true", "false", "null", "undefined", "utf8", "utf-8", "string", "number", "boolean"]);

function isValidVocabularyTokens(items, name, rel) {
  const unique = [...new Set(items)].sort();
  if (unique.length < 3) return null;
  if (unique.every((t) => /^\d+$/u.test(t))) return null;
  if (unique.some((t) => NOISE_TOKENS.has(t) || !DOMAIN_TOKEN.test(t))) return null;
  // Skip pure CLI flag lists (`--foo`, `-z`) which belong to command invocations rather than closed domain vocabularies.
  if (unique.filter((t) => t.startsWith("-")).length >= 2) return null;
  // Skip a smoke runner's declaration of what its scenario must provide. It is a SUBSET ASSERTION about the fixture's
  // own action set - `tools/lib/stardew-native-local-player-fixture.mjs` `fixtureActions(action)` is the authority, and
  // `gates/stardew/check-stardew-fixture-action-coverage.mjs` checks every spelling of that assertion against it - so
  // it is not a closed vocabulary and a second copy of the SET is not a second authority.
  //
  // The name list is the coverage authority's (`RUNNER_REQUIREMENT_DECLARATION_NAMES`), never a copy of it here. The copy
  // this replaced held two of the five spellings, so `_EXPECTED_ACTIONS` and an inline `requiredActions` were reported
  // as duplicated vocabularies while `EXPECTED_ACTIONS` beside them was not - the same fact judged by its name.
  if (rel.startsWith("tools/run-") && RUNNER_REQUIREMENT_DECLARATION_NAMES.includes(name)) return null;
  return unique;
}

function ownerName(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name)) return cur.name.text;
    if (ts.isPropertyAssignment(cur) && ts.isIdentifier(cur.name)) return cur.name.text;
    if (ts.isTypeAliasDeclaration(cur) && ts.isIdentifier(cur.name)) return cur.name.text;
    if (ts.isPropertySignature(cur) && ts.isIdentifier(cur.name)) return cur.name.text;
    cur = cur.parent;
  }
  return "<anon>";
}

function extractUniformLiterals(nodes, toLiteralText, name, rel) {
  const items = [];
  for (const node of nodes) {
    const lit = toLiteralText(node);
    if (lit === null) return null;
    items.push(lit);
  }
  return isValidVocabularyTokens(items, name, rel);
}

function extractTsVocabularies(rel, text) {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  const found = [];

  function visit(node) {
    let sorted = null;
    const name = ownerName(node);
    if (ts.isArrayLiteralExpression(node)) {
      sorted = extractUniformLiterals(node.elements, (el) => (ts.isStringLiteralLike(el) ? el.text : null), name, rel);
    } else if (ts.isUnionTypeNode(node)) {
      sorted = extractUniformLiterals(
        node.types,
        (t) => (ts.isLiteralTypeNode(t) && ts.isStringLiteralLike(t.literal) ? t.literal.text : null),
        name,
        rel,
      );
    }
    if (sorted) {
      found.push({ file: rel, name, items: sorted, key: sorted.join("|") });
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return found;
}

function extractCsharpVocabularies(rel, text) {
  const code = withoutComments(text);
  const found = [];
  const arrayRe = /\bnew(?:\s+string)?\s*\[\s*\]\s*\{([^}]+)\}/gu;
  for (const m of code.matchAll(arrayRe)) {
    const body = m[1];
    const items = [];
    let ok = true;
    for (const part of body.split(",")) {
      const trimmed = part.trim();
      if (trimmed === "") continue;
      const sm = /^"([^"\\]+)"$/u.exec(trimmed);
      if (!sm) {
        ok = false;
        break;
      }
      items.push(sm[1]);
    }
    if (ok) {
      const sorted = isValidVocabularyTokens(items, "<cs-array>", rel);
      if (sorted) {
        found.push({ file: rel, name: "<cs-array>", items: sorted, key: sorted.join("|") });
      }
    }
  }
  return found;
}

export function evaluateClosedVocabularySeams(root = REPO_ROOT, { useBaseline = true } = {}) {
  const tsFiles = [
    ...walkFiles(root, "host/src", [".ts", ".tsx"]),
    ...walkFiles(root, "dialogue-web/src", [".ts", ".tsx"]),
    ...walkFiles(root, "tools", [".mjs", ".js"]),
  ];
  const csFiles = walkFiles(root, "integrations/stardew", [".cs"]);

  if (tsFiles.length + csFiles.length === 0) {
    return {
      status: "blocked",
      reason: "closed_vocabulary_seams_empty_population",
      filesExamined: 0,
      vocabulariesExamined: 0,
      multiFileSets: [],
      newFindings: [],
      staleBaseline: [],
    };
  }

  const factSeamsPath = join(root, "tools/check-fact-seams.mjs");
  const dupAuthPath = join(root, "tools/lib/duplicated-authority.mjs");
  const vocabGatePath = join(root, "dialogue-web/tests/vocabulary-drift-gate.test.mjs");
  const factSeamsText = existsSync(factSeamsPath) ? readFileSync(factSeamsPath, "utf8") : "";
  const dupAuthText = existsSync(dupAuthPath) ? readFileSync(dupAuthPath, "utf8") : "";
  const vocabGateText = existsSync(vocabGatePath) ? readFileSync(vocabGatePath, "utf8") : "";

  const byKey = new Map();
  let vocabulariesExamined = 0;

  for (const [groupFiles, extractFn] of [
    [tsFiles, extractTsVocabularies],
    [csFiles, extractCsharpVocabularies],
  ]) {
    for (const rel of groupFiles) {
      const entries = extractFn(rel, readFileSync(resolve(root, rel), "utf8"));
      vocabulariesExamined += entries.length;
      for (const entry of entries) {
        const list = byKey.get(entry.key) ?? [];
        list.push(entry);
        byKey.set(entry.key, list);
      }
    }
  }

  const untrackedMultiFile = [];
  for (const [key, list] of [...byKey.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const distinctFiles = [...new Set(list.map((e) => e.file))].sort();
    if (distinctFiles.length < 2) continue;

    // A file is governed if check-fact-seams / vocabDriftGate / duplicated-authority tracks ANY named symbol of this set in it.
    const allSetSymbols = [...new Set(list.map((e) => e.name).filter((s) => s !== "<anon>"))];
    const isVocabularyTracked = allSetSymbols.some((s) => factSeamsText.includes(s) || vocabGateText.includes(s));
    const untrackedFiles = new Set();
    for (const f of distinctFiles) {
      const symbolsInFile = list.filter((e) => e.file === f).map((e) => e.name);
      const isNamedInLedger =
        (factSeamsText.includes(f) && symbolsInFile.some((s) => s !== "<anon>" && factSeamsText.includes(s))) ||
        (factSeamsText.includes(f) && isVocabularyTracked) ||
        symbolsInFile.some((s) => s !== "<anon>" && vocabGateText.includes(s)) ||
        (dupAuthText.includes(f) && symbolsInFile.some((s) => s !== "<anon>" && dupAuthText.includes(s)));
      if (!isNamedInLedger) {
        untrackedFiles.add(f);
      }
    }

    // Every literal occurrence in a multi-file duplicate must be governed by check-fact-seams / vocabDrift / duplicated-authority.
    if (untrackedFiles.size > 0) {
      untrackedMultiFile.push({
        key,
        sample: list[0].items.slice(0, 6),
        count: list[0].items.length,
        files: distinctFiles,
        untrackedFiles: [...untrackedFiles].sort(),
      });
    }
  }

  const baselinePath = join(root, BASELINE_REL);
  let baselineKeys = new Map();
  if (useBaseline && existsSync(baselinePath)) {
    const parsed = JSON.parse(readFileSync(baselinePath, "utf8"));
    for (const row of parsed.seams ?? []) {
      baselineKeys.set(row.key, row);
    }
  }

  const liveMap = new Map(untrackedMultiFile.map((s) => [s.key, s]));
  const newFindings = [];
  for (const seam of untrackedMultiFile) {
    const recorded = baselineKeys.get(seam.key);
    if (!recorded) {
      newFindings.push({ code: "untracked_closed_vocabulary_copy", detail: `${seam.key} @ ${seam.files.join(", ")}` });
    } else {
      const recordedFiles = new Set(recorded.files ?? []);
      const extraFiles = seam.files.filter((f) => !recordedFiles.has(f));
      if (extraFiles.length > 0) {
        newFindings.push({
          code: "closed_vocabulary_copy_grew",
          detail: `${seam.key} gained new copy in ${extraFiles.join(", ")}`,
        });
      }
    }
  }

  const staleBaseline = useBaseline
    ? [...baselineKeys.keys()]
        .filter((k) => !liveMap.has(k))
        .sort()
        .map((k) => ({ code: "stale_closed_vocabulary_baseline", detail: k }))
    : [];

  const status = newFindings.length === 0 && staleBaseline.length === 0 ? "passed" : "failed";
  return {
    status,
    examined: tsFiles.length + csFiles.length,
    filesExamined: tsFiles.length + csFiles.length,
    vocabulariesExamined,
    multiFileCount: untrackedMultiFile.length,
    baselineCount: baselineKeys.size,
    untrackedMultiFile,
    newFindings,
    staleBaseline,
  };
}

const main = (argv = process.argv) =>
  executeBaselineGate({
    argv,
    defaultRoot: REPO_ROOT,
    evaluate: evaluateClosedVocabularySeams,
    summary: (r) =>
      `files examined ${r.filesExamined} · vocabularies ${r.vocabulariesExamined} · untracked multi-file ${r.multiFileCount ?? 0} (baseline ${r.baselineCount ?? 0} · new ${r.newFindings.length} · stale ${r.staleBaseline.length})`,
    failureLines: (r) => [...r.newFindings, ...r.staleBaseline].map((f) => `${f.code}:${f.detail}`),
    gate: gateDeclaration.id,
    mode: gateDeclaration.kind,
  });

runGateMain(main, import.meta.url);
