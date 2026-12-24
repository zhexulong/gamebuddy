#!/usr/bin/env node
/**
 * Delivery and presentation layers must never invent, prepend, or inject words the companion model did not write.
 *
 * Measured on `091923be4`: `host/src/companion-delivery-pacing.ts` (`GAME_DELIVERY_PACING.reaction.byLanguage`) held a
 * closed Host-authored interjection list that `host/src/native-companion-content.ts` randomly prepended ahead of the
 * companion's real words. The general invariant is that text flowing from model output to bubbles, Chat rows, or memory
 * is a PURE SUBTRACTION: allowed stage-direction/thinking-tag cleanup or protocol truncation, plus the model's own
 * words. A Host/intermediate layer must not concatenate or replace words the model did not generate.
 *
 * POPULATION:
 * - reaction vocabulary/helper checks: derived from `host/src/**\/*.ts` production files via `collectHostProductionFiles`.
 * - presentation purity checks: derived from the files that declare the allowed subtraction/projection authorities,
 *   the production files importing them, and the runtime imports of the authority owners.
 * Exit 0 when clean, 1 on findings, 2 when blocked on an empty population, missing delivery modules, or unreadable
 * TypeScript sources.
 */
// source-invariant: TypeScript's type system cannot forbid runtime presentation policies from declaring closed per-language interjection tables or speech-prepending mutators inside `host/src`; this gate inspects `host/src` TypeScript AST declarations and expressions directly.
// source-expiry: when companion presentation transport accepts only an immutable projection type whose transforms are statically restricted to truncation and stage-direction stripping, retire this AST gate.
// red-proof: inject  synthetic `host/src/companion-delivery-pacing.ts` carrying `reaction: { byLanguage: { zh: ["嗯。"] } }` and `host/src/native-companion-content.ts` calling `selectReactionSound` -> `host_forged_companion_speech` exit 1 (gates/product/check-speech-delivery-integrity.test.mjs)
// red-proof: inject  synthetic prefix concatenation in `host/src/native-companion-content.ts` with a new non-reaction helper name -> `host_forged_companion_speech` exit 1 (gates/product/check-speech-delivery-integrity.test.mjs)

export const gateDeclaration = {
  id: "check-speech-delivery-integrity",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { loadHostTypeScript, runStructuredGateCli } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { collectHostProductionFiles } from "./check-input-writer-authority.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const ts = loadHostTypeScript(REPO_ROOT);

/** The allowed subtraction/projection authorities: the only transforms model output may pass through on delivery. */
export const PRESENTATION_TRANSFORM_AUTHORITIES = Object.freeze({
  dehydrateCompanionSpeech: "remove stage directions and model reasoning scaffolds",
  stripInlineAudioTags: "remove bracketed prosody directions from the bubble projection",
  removeModelScaffolding: "remove model reasoning/emphasis scaffolding from a durable row",
  createScaffoldingStreamProjection: "streaming half of removeModelScaffolding",
  attachNativeCompanionContent: "native companion content observer and delivery projection",
  budgetedSpeechHead: "protocol truncation at the presentation transport's ceiling",
  budgetedSpeechPieces: "protocol split at the presentation transport's ceiling",
});

/** The delivery seam modules whose declarations are reaction vocabulary sites. */
export const DELIVERY_SEAM_AUTHORITIES = Object.freeze({
  GAME_DELIVERY_PACING: "game delivery pacing policy",
  attachNativeCompanionContent: "native companion content observer",
});

/** Reaction helper names that fabricate companion speech. */
const REACTION_HELPER_NAMES = Object.freeze(["selectReactionSound", "reactionSound", "emitReaction"]);

/** Names whose value is model-authored speech; used to find Host concatenation around it. */
const MODEL_TEXT_NAME =
  /^(?:texts?|speech|utterance|paragraphs?|sentences?|pieces?|delta|dialogue|words?|reply|cleaned|spoken|said|value|input|raw|source|body|content|[a-z][a-zA-Z0-9]*(?:Texts?|Speech|Utterance|Paragraphs?|Sentences?|Pieces?|Delta|Dialogue|Words?|Reply|Content))$/u;

/** Characters that make a literal a word rather than whitespace, punctuation, or a capture reference. */
const WORD_CHARACTER = /[A-Za-z\u4e00-\u9fff]/u;

function lineNumber(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function propertyNameText(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return "";
}

function resolveLocalImport(relPath, spec) {
  if (!spec.startsWith(".")) return null;
  let target = posix.normalize(posix.join(posix.dirname(relPath), spec));
  if (target.endsWith(".js")) target = `${target.slice(0, -3)}.ts`;
  if (!target.endsWith(".ts")) target = `${target}.ts`;
  return target;
}

function declarationNames(sourceFile) {
  const names = new Set();
  const visit = (node) => {
    if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) || ts.isTypeAliasDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

function localImports(relPath, sourceFile) {
  const imports = [];
  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.importClause?.isTypeOnly !== true
    ) {
      const target = resolveLocalImport(relPath, node.moduleSpecifier.text);
      if (target !== null) imports.push(target);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return imports;
}

function readAndParseHostSources(root, findings, counters) {
  const records = [];
  for (const relPath of collectHostProductionFiles(root)) {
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
      continue;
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
        kind: "read_error",
        match: relPath,
      });
      continue;
    }
    if (sourceFile.parseDiagnostics !== undefined && sourceFile.parseDiagnostics.length > 0) {
      counters.unreadable += 1;
      findings.push({
        code: "speech_delivery_integrity_unreadable",
        file: relPath,
        line: 1,
        kind: "syntax_diagnostic",
        match: relPath,
      });
      continue;
    }
    counters.filesExamined += 1;
    const declared = declarationNames(sourceFile);
    records.push({
      relPath,
      sourceFile,
      declared,
      imports: localImports(relPath, sourceFile),
    });
  }
  return records;
}

function presentationPopulation(records) {
  const transformOwners = new Set(
    records
      .filter((record) => Object.keys(PRESENTATION_TRANSFORM_AUTHORITIES).some((name) => record.declared.has(name)))
      .map((record) => record.relPath),
  );
  const population = new Set();
  for (const record of records) {
    if (transformOwners.has(record.relPath) || record.imports.some((target) => transformOwners.has(target))) {
      population.add(record.relPath);
    }
  }
  const byPath = new Map(records.map((record) => [record.relPath, record]));
  for (const owner of transformOwners) {
    for (const entry of byPath.get(owner)?.imports ?? []) {
      if (byPath.has(entry)) population.add(entry);
    }
  }
  return Object.freeze({ population, transformOwners });
}

function walkHasModelTextReference(node, sourceFile) {
  let found = null;
  const visit = (current) => {
    if (found !== null) return;
    if (ts.isIdentifier(current) && MODEL_TEXT_NAME.test(current.text)) {
      found = current.text;
      return;
    }
    if (
      ts.isPropertyAccessExpression(current) &&
      ts.isIdentifier(current.name) &&
      MODEL_TEXT_NAME.test(current.name.text)
    ) {
      found = current.getText(sourceFile);
      return;
    }
    if (
      ts.isPropertyAccessExpression(current) &&
      ts.isIdentifier(current.name) &&
      ["length", "size", "byteLength"].includes(current.name.text)
    )
      return;
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

function isWhitespaceLiteral(node) {
  return ts.isStringLiteralLike(node) && /^\s*$/u.test(node.text);
}

function literalHasWord(node) {
  if (ts.isStringLiteralLike(node)) return WORD_CHARACTER.test(node.text);
  if (ts.isTemplateExpression(node)) {
    const chunks = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
    return chunks.some((chunk) => WORD_CHARACTER.test(chunk));
  }
  return false;
}

function replacementInjectsWords(node) {
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return literalHasWord(node);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return walkHasWordLiteral(node);
  return true;
}

function walkHasWordLiteral(node) {
  let found = false;
  const visit = (current) => {
    if (found) return;
    if ((ts.isStringLiteralLike(current) || ts.isTemplateExpression(current)) && literalHasWord(current)) {
      found = true;
      return;
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

function scanSyntaxForSpeechIntegrity(record, inPresentation, inDeliverySeam, findings, counters) {
  const { relPath, sourceFile } = record;
  const recordFinding = (node, kind, match) => {
    findings.push({
      code: "host_forged_companion_speech",
      file: relPath,
      line: lineNumber(sourceFile, node),
      kind,
      match,
    });
  };

  const looksLikeModelText = (node) => walkHasModelTextReference(node, sourceFile);

  function checkConcatenation(node) {
    const modelRef = looksLikeModelText(node);
    if (modelRef === null) return;
    const summary = node.getText(sourceFile).replace(/\s+/gu, " ").slice(0, 160);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const leftModel = looksLikeModelText(node.left);
      const rightModel = looksLikeModelText(node.right);
      if (leftModel !== null && rightModel !== null) return;
      const other = leftModel === null ? node.left : node.right;
      if (isWhitespaceLiteral(other)) return;
      recordFinding(node, "presentation_text_concatenation", summary);
      return;
    }
    if (ts.isTemplateExpression(node)) {
      const spans = node.templateSpans;
      const modelSpans = spans.filter((span) => looksLikeModelText(span.expression) !== null);
      if (modelSpans.length === 0) return;
      const staticChunks = [node.head.text, ...spans.map((span) => span.literal.text)];
      const addsStaticText = staticChunks.some((chunk) => chunk.length > 0 && !/^\s*$/u.test(chunk));
      const addsOtherExpression = spans.some(
        (span) => looksLikeModelText(span.expression) === null && span.expression.getText(sourceFile).length > 0,
      );
      if (addsStaticText || addsOtherExpression) {
        recordFinding(node, "presentation_text_concatenation", summary);
      }
    }
  }

  function checkCall(node) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const callee = node.expression.name.text;
    const receiver = node.expression.expression;
    const summary = node.getText(sourceFile).replace(/\s+/gu, " ").slice(0, 160);
    if (callee === "replace" || callee === "replaceAll") {
      if (looksLikeModelText(receiver) === null) return;
      const replacement = node.arguments[1];
      if (replacement === undefined) return;
      if (replacementInjectsWords(replacement)) {
        recordFinding(node, "presentation_text_replacement", summary);
      }
      return;
    }
    if (callee === "concat") {
      const parts = [receiver, ...node.arguments];
      const hasModel = parts.some((part) => looksLikeModelText(part) !== null);
      if (!hasModel) return;
      const addsOther = parts.some((part) => looksLikeModelText(part) === null && !isWhitespaceLiteral(part));
      if (addsOther) recordFinding(node, "presentation_text_concatenation", summary);
      return;
    }
    if (callee === "join") {
      const hasModel =
        looksLikeModelText(receiver) !== null || node.arguments.some((arg) => looksLikeModelText(arg) !== null);
      if (!hasModel) return;
      const separator = node.arguments[0];
      if (separator === undefined) return;
      if (literalHasWord(separator)) {
        recordFinding(node, "presentation_text_concatenation", summary);
      }
    }
  }

  function visit(node) {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === "CompanionReactionPace") {
      recordFinding(node, "synthetic_interjection_vocabulary", node.name.text);
    }

    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      if (REACTION_HELPER_NAMES.includes(name)) {
        recordFinding(node, "synthetic_speech_injection", name);
      }
    }

    if (inDeliverySeam && ts.isPropertyAssignment(node)) {
      const key = propertyNameText(node.name);
      if (key === "byLanguage") {
        recordFinding(node, "synthetic_interjection_vocabulary", key);
      } else if (key === "reaction" && node.initializer.kind !== ts.SyntaxKind.NullKeyword) {
        recordFinding(node, "synthetic_interjection_vocabulary", key);
      }
    }

    if ((inDeliverySeam || inPresentation) && ts.isPropertySignature(node)) {
      const key = propertyNameText(node.name);
      if (key === "reaction" || key === "byLanguage") {
        recordFinding(node, "synthetic_interjection_vocabulary", key);
      }
    }

    if (inPresentation) {
      checkConcatenation(node);
      checkCall(node);
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  counters.presentationModulesExamined += inPresentation ? 1 : 0;
  counters.deliveryModulesExamined += inDeliverySeam ? 1 : 0;
}

/** Check Host production modules under `<root>` for forged companion speech, reaction vocabularies, and Host-added words. */
export function evaluateSpeechDeliveryIntegrity({ root = REPO_ROOT } = {}) {
  const counters = {
    filesExamined: 0,
    presentationModulesExamined: 0,
    deliveryModulesExamined: 0,
    unreadable: 0,
  };
  const findings = [];
  const records = readAndParseHostSources(root, findings, counters);
  const { population } = presentationPopulation(records);

  for (const record of records) {
    const inPresentation = population.has(record.relPath);
    const inDeliverySeam = Object.keys(DELIVERY_SEAM_AUTHORITIES).some((name) => record.declared.has(name));
    scanSyntaxForSpeechIntegrity(record, inPresentation, inDeliverySeam, findings, counters);
  }

  if (counters.unreadable > 0) {
    return {
      blocked: `unreadable_sources:count=${counters.unreadable}`,
      ...counters,
      findings,
    };
  }

  if (
    counters.filesExamined === 0 ||
    counters.presentationModulesExamined === 0 ||
    counters.deliveryModulesExamined < Object.keys(DELIVERY_SEAM_AUTHORITIES).length
  ) {
    return {
      blocked: `empty_population:files=${counters.filesExamined},presentationModules=${counters.presentationModulesExamined},deliveryModules=${counters.deliveryModulesExamined}`,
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
    `speech_delivery_integrity examined_files=${report.filesExamined} presentation_modules=${report.presentationModulesExamined} delivery_modules=${report.deliveryModulesExamined} findings=${report.findings.length}`,
  formatFinding: (f) => `${f.code}:${f.file}:${f.line}:${f.kind}:${f.match}`,
});
