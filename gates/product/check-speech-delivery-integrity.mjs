#!/usr/bin/env node
/**
 * Delivery and presentation layers must never invent, prepend, or inject words the companion model did not write.
 *
 * WHY (measured on `HEAD` `091923be4`): `host/src/companion-delivery-pacing.ts` (`GAME_DELIVERY_PACING.reaction.byLanguage`)
 * held a closed Host-authored interjection list (`zh: ["嗯。", "唔。", "哦。", "欸。"]`, `en`, `ja`) that
 * `host/src/native-companion-content.ts` (`reactionSound` / `commitTurnBubble` / `emitReaction`) randomly prepended
 * ahead of the companion's real words. `check-input-writer-authority` did not catch it because it scanned only input
 * writers for fixed imperative regexes, while output-side mutators fabricated persona speech outside presets/cards.
 *
 * POPULATION is derived from `host/src/**\/*.ts` production files via `collectHostProductionFiles`. Exit 0 when clean,
 * 1 when Host production modules declare synthetic speech/interjection vocabularies or mutator helpers, 2 when blocked
 * on an empty population, missing delivery modules, or unreadable TypeScript ASTs.
 */
// source-invariant: TypeScript's type system cannot forbid runtime presentation policies from declaring closed per-language interjection tables or speech-prepending mutators inside `host/src`; this gate inspects `host/src` TypeScript AST declarations directly.
// source-expiry: when companion presentation transport accepts only an immutable projection type whose transforms are statically restricted to truncation and stage-direction stripping, retire this AST gate.
// red-proof: history  pre-fix `host/src/companion-delivery-pacing.ts` + `host/src/native-companion-content.ts` (`GAME_DELIVERY_PACING.reaction`, `byLanguage`, `selectReactionSound`, `reactionSound`) -> `host_forged_companion_speech` exit 1 (gates/product/check-speech-delivery-integrity.test.mjs)
// red-proof: inject  synthetic `host/src/companion-delivery-pacing.ts` carrying `reaction: { byLanguage: { zh: ["嗯。"] } }` and `host/src/native-companion-content.ts` calling `selectReactionSound` -> `host_forged_companion_speech` exit 1 (gates/product/check-speech-delivery-integrity.test.mjs)

export const gateDeclaration = {
  id: "check-speech-delivery-integrity",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadHostTypeScript, runStructuredGateCli } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { collectHostProductionFiles } from "./check-input-writer-authority.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const ts = loadHostTypeScript(REPO_ROOT);

const DELIVERY_SEAM_SUFFIXES = Object.freeze(["companion-delivery-pacing.ts", "native-companion-content.ts"]);

function lineNumber(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function propertyNameText(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return "";
}

function isPacingModule(relPath) {
  return relPath.endsWith("companion-delivery-pacing.ts") || relPath.endsWith("native-companion-content.ts");
}

function scanProductionAst(root, relPath, findings, counters) {
  const fullPath = join(root, relPath);
  if (!existsSync(fullPath)) {
    counters.unreadable += 1;
    findings.push({
      code: "speech_delivery_integrity_unreadable",
      file: relPath,
      line: 1,
      kind: "missing_source",
      match: relPath,
    });
    return;
  }

  let sourceFile;
  try {
    const text = readFileSync(fullPath, "utf8");
    sourceFile = ts.createSourceFile(fullPath, text, ts.ScriptTarget.Latest, true);
  } catch {
    counters.unreadable += 1;
    findings.push({
      code: "speech_delivery_integrity_unreadable",
      file: relPath,
      line: 1,
      kind: "parse_error",
      match: relPath,
    });
    return;
  }

  if (sourceFile.parseDiagnostics && sourceFile.parseDiagnostics.length > 0) {
    counters.unreadable += 1;
    findings.push({
      code: "speech_delivery_integrity_unreadable",
      file: relPath,
      line: 1,
      kind: "syntax_diagnostic",
      match: relPath,
    });
    return;
  }

  counters.filesExamined += 1;
  if (DELIVERY_SEAM_SUFFIXES.some((suffix) => relPath.endsWith(suffix))) {
    counters.deliveryModulesExamined += 1;
  }

  const inDeliveryModule = isPacingModule(relPath);

  function record(node, kind, match) {
    findings.push({
      code: "host_forged_companion_speech",
      file: relPath,
      line: lineNumber(sourceFile, node),
      kind,
      match,
    });
  }

  function visit(node) {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === "CompanionReactionPace") {
      record(node, "synthetic_interjection_vocabulary", node.name.text);
    }

    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      if (name === "selectReactionSound" || name === "reactionSound" || name === "emitReaction") {
        record(node, "synthetic_speech_injection", name);
      }
    }

    if (inDeliveryModule && ts.isPropertyAssignment(node)) {
      const key = propertyNameText(node.name);
      if (key === "byLanguage") {
        record(node, "synthetic_interjection_vocabulary", "byLanguage");
      } else if (key === "reaction" && node.initializer.kind !== ts.SyntaxKind.NullKeyword) {
        record(node, "synthetic_interjection_vocabulary", "reaction");
      }
    }

    if (inDeliveryModule && ts.isPropertySignature(node)) {
      const key = propertyNameText(node.name);
      if (key === "reaction" || key === "byLanguage") {
        record(node, "synthetic_interjection_vocabulary", key);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

/** Check Host production modules under `<root>` for forged companion speech or interjection tables. */
export function evaluateSpeechDeliveryIntegrity({ root = REPO_ROOT } = {}) {
  const counters = { filesExamined: 0, deliveryModulesExamined: 0, unreadable: 0 };
  const findings = [];

  for (const relPath of collectHostProductionFiles(root)) {
    scanProductionAst(root, relPath, findings, counters);
  }

  if (counters.unreadable > 0) {
    return {
      blocked: `unreadable_sources:count=${counters.unreadable}`,
      ...counters,
      findings,
    };
  }

  if (counters.filesExamined === 0 || counters.deliveryModulesExamined < DELIVERY_SEAM_SUFFIXES.length) {
    return {
      blocked: `empty_population:files=${counters.filesExamined},deliveryModules=${counters.deliveryModulesExamined}`,
      ...counters,
      findings: [],
    };
  }

  return {
    blocked: null,
    ...counters,
    findings,
  };
}

runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: REPO_ROOT,
  evaluate: evaluateSpeechDeliveryIntegrity,
  blockedText: (report) => `speech_delivery_integrity_blocked: ${report.blocked}`,
  summaryText: (report) =>
    `speech_delivery_integrity examined_files=${report.filesExamined} delivery_modules=${report.deliveryModulesExamined} findings=${report.findings.length}`,
  formatFinding: (f) => `${f.code}:${f.file}:${f.line}:${f.kind}:${f.match}`,
});
