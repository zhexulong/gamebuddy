#!/usr/bin/env node
/**
 * Co-mounted prompt writers must not duplicate the same rules and mechanics.
 *
 * Implements the single-authority duplication check described in `design/input-authority.md`:
 *   1. `always_on_premise_duplicates_constant_entry` - a worldbook's `alwaysOnPremise` repeats clauses already
 *      unconditionally injected via its own `constant: true` entries. Both halves are composed into ONE stable
 *      `lorebook_constant` source (`catalog-service.ts`), so a shared claim there is pure duplication.
 *   2. `input_claim_stated_twice` - two writers composed into the SAME request restate a substantially identical
 *      behavioural or factual clause.
 *
 * THE POPULATION IS THE REQUEST, NOT A FILE LIST. Every writer below is a unit the product actually mounts, and each
 * one is derived rather than named:
 *   - the card's own permanent fields, read from the card the durable profile is seeded from
 *     (`default-companion/card.json`: `description` -> `persona.core`, `personality` -> `persona.interactionStyle`,
 *     `scenario` -> the stable scenario source, `system_prompt` -> `characterVoice`,
 *     `post_history_instructions` -> the post-history slot);
 *   - the durable world book (`default-companion/worldbook.json`), whose premise and each entry are their own units;
 *   - the generation preset of each surface, resolved from the presets' OWN surface declarations
 *     (`tools/live-run/core/persona.mjs` - the same derivation the live-run harness binds with), with a preset that
 *     declares no surface counted and printed rather than silently composed. A preset's `main` and `jailbreak` are ONE
 *     writer: Post-History Instructions is the format's declared tail reminder of the same document, which is a named
 *     projection rather than a second author.
 *
 * WHAT IS THEREFORE NOT MEASURED, said so green is not mistaken for clean: two presets of DIFFERENT surfaces are never
 * composed together (a session binds one preset), so their shared premise is out of scope - and so is every paraphrase
 * whose character trigrams fall below the floor, which is why `input_claim_gate` beside this file carries a recorded
 * ledger of the pairs it has already answered.
 *
 * Exit 0 when clean, 1 when duplicates are detected, 2 when blocked on missing inputs, an unresolved surface preset or
 * an empty clause population.
 */
// source-invariant: authored preset JSON and worldbook JSON carry natural-language prose clauses with no compiler-checked deduplication; this gate compares normalized clause trigrams across co-mounted files.
// source-expiry: when authored worldbooks and presets are compiled from one schema without overlapping prose blocks, retire this reader.
// red-proof: inject  (1) a worldbook whose `alwaysOnPremise` and `constant: true` entry state the same shipping-bin or chest rule -> `always_on_premise_duplicates_constant_entry`; (2) a card field and the surface preset's `main` restating the same behavioural rule -> `input_claim_stated_twice`; (3) a preset directory where two files declare one surface -> blocked with `preset_surface_ambiguous` (gates/product/check-prompt-input-duplication.test.mjs)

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
import { readPresetDeclarations } from "../../tools/live-run/core/persona.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);

export const PRESET_PATHS = Object.freeze({
  card: "assets/tavern/presets/default-companion/card.json",
  worldbook: "assets/tavern/presets/default-companion/worldbook.json",
  presetsDirectory: "assets/tavern/presets",
});

/** The card's permanent fields, in the order the card format sends them, with the slot each one lands in. */
const CARD_FIELDS = Object.freeze([
  Object.freeze({ field: "description", slot: "persona.core" }),
  Object.freeze({ field: "personality", slot: "persona.interactionStyle" }),
  Object.freeze({ field: "scenario", slot: "scenario" }),
  Object.freeze({ field: "system_prompt", slot: "characterVoice" }),
  Object.freeze({ field: "post_history_instructions", slot: "post_history_instructions" }),
]);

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

/** One unit a request mounts: a writer, the document it belongs to, the surface(s) that mount it, and its clauses. */
function unit({ document, label, surface, text, role }) {
  const clauses = splitClauses(text).map((clause) => Object.freeze({ text: clause, grams: charTrigrams(clause) }));
  return clauses.length === 0 ? null : Object.freeze({ document, label, surface, role, clauses });
}

/**
 * The preset each surface mounts, resolved from the presets' own declarations.
 *
 * Returns one entry per declared surface; a surface claimed twice is a refusal, because the gate would otherwise pick
 * an answer the product has not made.
 */
export function resolveSurfacePresets(root) {
  const directory = join(root, PRESET_PATHS.presetsDirectory);
  if (!existsSync(directory)) {
    return { presets: [], examined: 0, declared: 0, undeclared: 0, ambiguous: null };
  }
  const declarations = readPresetDeclarations({ presetsDir: directory });
  const bySurface = new Map();
  for (const declaration of declarations) {
    for (const surface of declaration.surfaces) {
      const entries = bySurface.get(surface) ?? [];
      entries.push(declaration);
      bySurface.set(surface, entries);
    }
  }
  const presets = [];
  let ambiguous = null;
  for (const [surface, entries] of [...bySurface.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    if (entries.length !== 1) {
      ambiguous = { surface, files: entries.map((entry) => entry.file) };
      continue;
    }
    const [entry] = entries;
    const document = JSON.parse(readFileSync(join(directory, entry.file), "utf8"));
    const text = (Array.isArray(document.prompts) ? document.prompts : [])
      .filter((prompt) => prompt?.enabled !== false)
      .map((prompt) => prompt?.content)
      .filter((content) => typeof content === "string")
      .join("\n");
    presets.push({
      surface,
      file: `${PRESET_PATHS.presetsDirectory}/${entry.file}`,
      text,
    });
  }
  return {
    presets,
    examined: declarations.length,
    declared: declarations.filter((entry) => entry.surfaces.length > 0).length,
    undeclared: declarations.filter((entry) => entry.surfaces.length === 0).length,
    ambiguous,
  };
}

/** Every writer this root's requests compose, grouped by the document that owns it. */
export function collectWriters(root) {
  const card = readJsonIfExists(root, PRESET_PATHS.card);
  const worldBook = readJsonIfExists(root, PRESET_PATHS.worldbook);
  const resolved = resolveSurfacePresets(root);

  const units = [];
  const bookUnits = [];
  if (card) {
    for (const { field, slot } of CARD_FIELDS) {
      const built = unit({
        document: `card:${field}`,
        label: `card.${field}`,
        surface: "both",
        role: slot,
        text: card.data?.[field],
      });
      if (built) units.push(built);
    }
  }
  if (worldBook) {
    const premise = unit({
      document: "worldbook:premise",
      label: "worldbook.always_on_premise",
      surface: "both",
      role: "always_on_premise",
      text: worldBook.alwaysOnPremise,
    });
    if (premise) bookUnits.push(premise);
    for (const entry of worldBook.entries ?? []) {
      const built = unit({
        document: `worldbook:${entry.entryId ?? entry.title ?? "entry"}`,
        label: `worldbook.${entry.entryId ?? entry.title ?? "entry"}`,
        surface: "both",
        role: entry.constant === true ? "constant" : "keyword",
        text: entry.content,
      });
      if (built) bookUnits.push(built);
    }
  }
  for (const preset of resolved.presets) {
    const built = unit({
      document: `preset:${preset.file}`,
      label: preset.file,
      surface: preset.surface,
      role: "preset",
      text: preset.text,
    });
    if (built) units.push(built);
  }
  return { units, bookUnits, resolved, hasCard: card !== null, hasWorldBook: worldBook !== null };
}

function collectWorldbookDuplications(premise, entries, findings) {
  if (premise.role !== "always_on_premise") return;
  for (const entry of entries) {
    if (entry.role !== "constant") continue;
    for (const p of premise.clauses) {
      for (const eClause of entry.clauses) {
        const { score, shared } = trigramOverlap(p.grams, eClause.grams);
        if (shared >= MIN_TRIGRAM_INTERSECTION && score >= WORLD_OVERLAP_THRESHOLD) {
          findings.push({
            code: "always_on_premise_duplicates_constant_entry",
            entryId: entry.label.replace(/^worldbook\./u, ""),
            overlap: Number(score.toFixed(2)),
            clauseA: p.text,
            clauseB: eClause.text,
          });
        }
      }
    }
  }
}

/** Two units are compared when one request can carry both: a card, the book and one surface's preset. */
function composedTogether(left, right) {
  if (left.surface !== "both" && right.surface !== "both" && left.surface !== right.surface) return false;
  if (left.document === right.document) return false;
  // The premise and an always-on entry are already answered by their own code, which names the entry.
  const pair = [left.role, right.role].sort().join("+");
  return pair !== "always_on_premise+constant";
}

function collectCrossWriterDuplications(units, findings) {
  for (let i = 0; i < units.length; i++) {
    for (let j = i + 1; j < units.length; j++) {
      const left = units[i];
      const right = units[j];
      if (!composedTogether(left, right)) continue;
      const surface = left.surface === "both" ? right.surface : left.surface;
      for (const a of left.clauses) {
        for (const b of right.clauses) {
          const { score, shared } = trigramOverlap(a.grams, b.grams);
          if (shared < MIN_TRIGRAM_INTERSECTION || score < CROSS_WRITER_OVERLAP_THRESHOLD) continue;
          findings.push({
            code: "input_claim_stated_twice",
            surface,
            writerA: left.label,
            writerB: right.label,
            slotA: left.role,
            slotB: right.role,
            overlap: Number(score.toFixed(2)),
            clauseA: a.text,
            clauseB: b.text,
          });
        }
      }
    }
  }
}

/** Check intra-worldbook always-on duplication and cross-writer clause duplication across co-mounted writers. */
export function evaluatePromptInputDuplication({ root = REPO_ROOT } = {}) {
  const { units, bookUnits, resolved, hasCard, hasWorldBook } = collectWriters(root);

  if (resolved.ambiguous !== null) {
    return {
      blocked: `preset_surface_ambiguous:${resolved.ambiguous.surface}:${resolved.ambiguous.files.join(",")}`,
      writersExamined: 0,
      presetsExamined: resolved.examined,
      presetsDeclared: resolved.declared,
      presetsUndeclared: resolved.undeclared,
      clausesExamined: 0,
      findings: [],
    };
  }
  if (!hasCard && !hasWorldBook && resolved.presets.length === 0) {
    return {
      blocked: "missing_preset_inputs",
      writersExamined: 0,
      presetsExamined: resolved.examined,
      presetsDeclared: resolved.declared,
      presetsUndeclared: resolved.undeclared,
      clausesExamined: 0,
      findings: [],
    };
  }

  const writers = [...units, ...bookUnits];
  const clausesExamined = writers.reduce((total, writer) => total + writer.clauses.length, 0);
  if (clausesExamined === 0) {
    return {
      blocked: "empty_clause_population",
      writersExamined: 0,
      presetsExamined: resolved.examined,
      presetsDeclared: resolved.declared,
      presetsUndeclared: resolved.undeclared,
      clausesExamined: 0,
      findings: [],
    };
  }

  const findings = [];
  const premise = bookUnits.find((writer) => writer.role === "always_on_premise");
  if (premise) collectWorldbookDuplications(premise, bookUnits, findings);
  collectCrossWriterDuplications(writers, findings);

  return {
    blocked: null,
    writersExamined: writers.length,
    presetsExamined: resolved.examined,
    presetsDeclared: resolved.declared,
    presetsUndeclared: resolved.undeclared,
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
    `prompt_input_duplication examined=${report.clausesExamined} writers=${report.writersExamined} presets=${report.presetsDeclared}/${report.presetsExamined} undeclared=${report.presetsUndeclared} findings=${report.findings.length}`,
  formatFinding: (f) =>
    f.code === "always_on_premise_duplicates_constant_entry"
      ? `${f.code}:${f.entryId}:overlap=${f.overlap}`
      : `${f.code}:${f.surface}:${f.writerA}<->${f.writerB}:overlap=${f.overlap}`,
});
