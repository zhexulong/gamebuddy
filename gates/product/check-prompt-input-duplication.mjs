#!/usr/bin/env node
/**
 * Co-mounted prompt writers and always-on worldbook blocks must not duplicate the same rules and mechanics.
 *
 * Implements the single-authority duplication check described in `design/input-authority.md`:
 *   1. `always_on_premise_duplicates_constant_entry` - a worldbook's `alwaysOnPremise` repeats clauses already
 *      unconditionally injected via its own `constant: true` entries.
 *   2. `input_claim_stated_twice` - co-mounted writers on the same surface (Game: `card.system_prompt`,
 *      `amber-game.main`, `amber-game.jailbreak`; Chat: `card.system_prompt`, `amber-deepseek-v4.1.main`,
 *      `amber-deepseek-v4.1.jailbreak`) restate substantially identical behavioral or factual clauses.
 *
 * Population is derived from the preset/worldbook files under `assets/tavern/presets`. Exit 0 when clean, 1 when
 * duplicates are detected, 2 when blocked on missing files or empty clause population.
 */
// source-invariant: authored preset JSON and worldbook JSON carry natural-language prose clauses with no compiler-checked deduplication; this gate compares normalized clause trigrams across co-mounted files.
// source-expiry: when authored worldbooks and presets are compiled from one schema without overlapping prose blocks, retire this reader.
// red-proof: inject  (1) a worldbook whose `alwaysOnPremise` and `constant: true` entry state the same shipping-bin or chest rule -> `always_on_premise_duplicates_constant_entry`; (2) `card.system_prompt` and `amber-game.main` restating the same behavioral rule -> `input_claim_stated_twice` (gates/product/check-prompt-input-duplication.test.mjs)

export const gateDeclaration = {
  id: "check-prompt-input-duplication",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runStructuredGateCli } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);

export const PRESET_PATHS = Object.freeze({
  card: "assets/tavern/presets/default-companion/card.json",
  chatWorldbook: "assets/tavern/presets/default-companion/worldbook.json",
  gameWorldbook: "assets/tavern/presets/worldbook-game.json",
  gamePreset: "assets/tavern/presets/amber-game.json",
  chatPreset: "assets/tavern/presets/amber-deepseek-v4.1.json",
});

const MIN_CLAUSE_CHARS = 18;
const WORLD_OVERLAP_THRESHOLD = 0.35;
const CROSS_WRITER_OVERLAP_THRESHOLD = 0.45;
const MIN_TRIGRAM_INTERSECTION = 6;

function normalizeChars(text) {
  return String(text ?? "").replace(/[^\u4e00-\u9fa5A-Za-z0-9:]/gu, "");
}

function charTrigrams(text) {
  const clean = normalizeChars(text);
  const grams = new Set();
  for (let i = 0; i <= clean.length - 3; i++) {
    grams.add(clean.slice(i, i + 3));
  }
  return grams;
}

function trigramOverlap(a, b) {
  if (a.size === 0 || b.size === 0) return { score: 0, shared: 0 };
  let shared = 0;
  for (const gram of a) {
    if (b.has(gram)) shared++;
  }
  return { score: shared / Math.min(a.size, b.size), shared };
}

function splitClauses(text) {
  return String(text ?? "")
    .split(/[。！？；;\n]+/u)
    .map((part) => part.trim())
    .filter((part) => normalizeChars(part).length >= MIN_CLAUSE_CHARS);
}

function readJsonIfExists(root, relPath) {
  const full = join(root, relPath);
  if (!existsSync(full)) return null;
  return JSON.parse(readFileSync(full, "utf8"));
}

function presetPromptContent(preset, identifier) {
  const entry = Array.isArray(preset?.prompts)
    ? preset.prompts.find((p) => p?.identifier === identifier && p?.enabled !== false)
    : undefined;
  return typeof entry?.content === "string" ? entry.content : "";
}

function buildSurfaceWriters(card, preset, prefix) {
  if (!(card && preset)) return null;
  return {
    surface: prefix === "amber-game" ? "game" : "chat",
    writers: [
      { name: "card.system_prompt", clauses: splitClauses(card.data?.system_prompt) },
      { name: `${prefix}.main`, clauses: splitClauses(presetPromptContent(preset, "main")) },
      { name: `${prefix}.jailbreak`, clauses: splitClauses(presetPromptContent(preset, "jailbreak")) },
    ],
  };
}

function countExaminedClauses(worldbooks, surfaceWriters) {
  let count = 0;
  for (const wb of worldbooks) {
    count += splitClauses(wb.data.alwaysOnPremise).length;
    for (const entry of wb.data.entries ?? []) {
      if (entry?.constant === true) count += splitClauses(entry.content).length;
    }
  }
  for (const s of surfaceWriters) {
    for (const w of s.writers) count += w.clauses.length;
  }
  return count;
}

function collectWorldbookDuplications(wb, findings) {
  const premiseClauses = splitClauses(wb.data.alwaysOnPremise);
  for (const entry of wb.data.entries ?? []) {
    if (entry?.constant !== true) continue;
    for (const p of premiseClauses) {
      const pt = charTrigrams(p);
      for (const eClause of splitClauses(entry.content)) {
        const { score, shared } = trigramOverlap(pt, charTrigrams(eClause));
        if (shared >= MIN_TRIGRAM_INTERSECTION && score >= WORLD_OVERLAP_THRESHOLD) {
          findings.push({
            code: "always_on_premise_duplicates_constant_entry",
            file: wb.rel,
            entryId: entry.entryId ?? entry.title ?? "constant",
            overlap: Number(score.toFixed(2)),
            clauseA: p,
            clauseB: eClause,
          });
        }
      }
    }
  }
}

function collectWriterPairDuplications(surface, left, right, findings) {
  for (const a of left.clauses) {
    const ta = charTrigrams(a);
    for (const b of right.clauses) {
      const { score, shared } = trigramOverlap(ta, charTrigrams(b));
      if (shared >= MIN_TRIGRAM_INTERSECTION && score >= CROSS_WRITER_OVERLAP_THRESHOLD) {
        findings.push({
          code: "input_claim_stated_twice",
          surface,
          writerA: left.name,
          writerB: right.name,
          overlap: Number(score.toFixed(2)),
          clauseA: a,
          clauseB: b,
        });
      }
    }
  }
}

/** Check intra-worldbook always-on duplication and cross-writer clause duplication across co-mounted surfaces. */
export function evaluatePromptInputDuplication({ root = REPO_ROOT } = {}) {
  const card = readJsonIfExists(root, PRESET_PATHS.card);
  const chatWb = readJsonIfExists(root, PRESET_PATHS.chatWorldbook);
  const gameWb = readJsonIfExists(root, PRESET_PATHS.gameWorldbook);
  const gamePreset = readJsonIfExists(root, PRESET_PATHS.gamePreset);
  const chatPreset = readJsonIfExists(root, PRESET_PATHS.chatPreset);

  const worldbooks = [
    ...(chatWb ? [{ rel: PRESET_PATHS.chatWorldbook, data: chatWb }] : []),
    ...(gameWb ? [{ rel: PRESET_PATHS.gameWorldbook, data: gameWb }] : []),
  ];
  const surfaceWriters = [
    buildSurfaceWriters(card, gamePreset, "amber-game"),
    buildSurfaceWriters(card, chatPreset, "amber-deepseek"),
  ].filter(Boolean);

  if (worldbooks.length === 0 && surfaceWriters.length === 0) {
    return {
      blocked: "missing_preset_inputs",
      worldbooksExamined: 0,
      surfacesExamined: 0,
      clausesExamined: 0,
      findings: [],
    };
  }

  const clausesExamined = countExaminedClauses(worldbooks, surfaceWriters);
  if (clausesExamined === 0) {
    return {
      blocked: "empty_clause_population",
      worldbooksExamined: worldbooks.length,
      surfacesExamined: surfaceWriters.length,
      clausesExamined: 0,
      findings: [],
    };
  }

  const findings = [];
  for (const wb of worldbooks) collectWorldbookDuplications(wb, findings);
  for (const { surface, writers } of surfaceWriters) {
    for (let i = 0; i < writers.length; i++) {
      for (let j = i + 1; j < writers.length; j++) {
        collectWriterPairDuplications(surface, writers[i], writers[j], findings);
      }
    }
  }

  return {
    blocked: null,
    worldbooksExamined: worldbooks.length,
    surfacesExamined: surfaceWriters.length,
    clausesExamined,
    findings,
  };
}

runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: REPO_ROOT,
  evaluate: evaluatePromptInputDuplication,
  blockedText: (report) => `prompt_input_duplication_blocked: ${report.blocked}`,
  summaryText: (report) =>
    `prompt_input_duplication examined=${report.clausesExamined} worldbooks=${report.worldbooksExamined} surfaces=${report.surfacesExamined} findings=${report.findings.length}`,
  formatFinding: (f) =>
    f.code === "always_on_premise_duplicates_constant_entry"
      ? `${f.code}:${f.file}:${f.entryId}:overlap=${f.overlap}`
      : `${f.code}:${f.surface}:${f.writerA}<->${f.writerB}:overlap=${f.overlap}`,
});
