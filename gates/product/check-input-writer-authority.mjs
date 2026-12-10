#!/usr/bin/env node
/**
 * Runtime fact blocks, loop injections, and world vocabulary must never issue behavioral commands.
 *
 * Implements `input_writer_declares_an_owner` from `design/input-authority.md`:
 *   - Writers 4, 5, and 7 (`companion-loop.ts`, `fact-brief.ts`, `game-world-vocabulary.ts`, `companion-arrival-fact.ts`,
 *     `native-notice-fact.ts`, `snapshot-projection.ts`, `host-service.ts`, `game-runtime-context-assembly.ts`,
 *     `preset-tail-block.ts`) compose delivery shape, surface status facts, and world state — never "when X do Y" or
 *     "do not speak" directives, which belong exclusively to the Persona/Preset layer.
 *   - Replaying pre-fix `companion-loop.ts#speechSurfaceStatement` ("世界需要的话就行动，不必对着看不见的聊天说话。")
 *     or `game-world-vocabulary.ts` ("不必再排" / "可以走过去，但不能把他当作动作目标") fails red immediately.
 *
 * Population is derived from `host/src/**\/*.ts` production prompt/fact/loop composers. Exit 0 when clean, 1 on owner
 * boundary violations, 2 when blocked on an empty population.
 */
// source-invariant: TypeScript types cannot distinguish factual world/surface strings from imperative behavioral directives inside string literals; this gate inspects runtime writer AST literals in `host/src`.
// source-expiry: when runtime turn composers accept only typed factual schemas instead of arbitrary instruction prose, retire this AST literal scan.
// red-proof: inject  replaying pre-fix `companion-loop.ts` `"世界需要的话就行动，不必对着看不见的聊天说话。"` and `game-world-vocabulary.ts` `"不必再排"` -> `input_writer_declares_an_owner` exit 1 (gates/product/check-input-writer-authority.test.mjs)

export const gateDeclaration = {
  id: "check-input-writer-authority",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadHostTypeScript, runStructuredGateCli } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const ts = loadHostTypeScript(REPO_ROOT);

/** Runtime layers 4, 5, and 7 from `design/input-authority.md` (facts, delivery, vocabulary, forwarders). */
export const RUNTIME_WRITER_FILES = Object.freeze([
  "host/src/companion-loop.ts",
  "host/src/event-pump.ts",
  "host/src/fact-brief.ts",
  "host/src/game-world-vocabulary.ts",
  "host/src/companion-arrival-fact.ts",
  "host/src/native-notice-fact.ts",
  "host/src/games/stardew/bridge/snapshot-projection.ts",
  "host/src/host-service.ts",
  "host/src/tavern/preset-tail-block.ts",
  "host/src/composition/stardew/continuity-semantic-game-runtime-materializer/game-runtime-context-assembly.ts",
]);

/** Behavioral command shapes and unauthored disclaimers forbidden inside layers 4, 5, 7 and loop/pump files per `design/input-authority.md`. */
const FORBIDDEN_DIRECTIVE_PATTERNS = Object.freeze([
  {
    kind: "speech_mandate",
    re: /不必对着[^\n。]{0,20}说话|不需要对着[^\n。]{0,20}说话|\bdo not speak\b|\bnever speak\b/iu,
  },
  {
    kind: "action_mandate",
    re: /世界需要的话就行动|不必再排|可以走过去[^\n。]{0,24}不能把|\bact if the world calls\b/iu,
  },
  {
    kind: "persona_command",
    re: /必须主动开口|一定要回复|禁止写[^\n。]{0,12}旁白|\byou must (?:reply|speak|respond)\b/iu,
  },
  {
    kind: "unauthored_disclaimer",
    re: /不是动作的目标|不能把他当作动作目标|已经在做了|已在队列中|对方才听得到|这一回合你的话不会显示给玩家|<\/?speech-surface>/u,
  },
]);

function isRegexOrPropertyKey(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true;
  if (ts.isLiteralTypeNode(parent)) return true;
  return false;
}

function lineNumber(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function scanWriterFile(root, relPath, findings) {
  const fullPath = join(root, relPath);
  if (!existsSync(fullPath)) return null;
  const text = readFileSync(fullPath, "utf8");
  const sourceFile = ts.createSourceFile(fullPath, text, ts.ScriptTarget.Latest, true);
  let literalsExamined = 0;

  function checkText(literalNode, value) {
    literalsExamined += 1;
    if (!(value && /[\u4e00-\u9fa5A-Za-z]/u.test(value))) return;
    for (const rule of FORBIDDEN_DIRECTIVE_PATTERNS) {
      const m = rule.re.exec(value);
      if (m) {
        findings.push({
          code: "input_writer_declares_an_owner",
          file: relPath,
          line: lineNumber(sourceFile, literalNode),
          kind: rule.kind,
          match: m[0],
        });
      }
    }
  }

  function visit(node) {
    if (isRegexOrPropertyKey(node)) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      checkText(node, node.text);
    } else if (ts.isTemplateExpression(node)) {
      checkText(node, node.head.text);
      for (const span of node.templateSpans) {
        checkText(span.literal, span.literal.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return literalsExamined;
}

/** Check runtime writer modules under `<root>` for behavioral commands prohibited by `design/input-authority.md`. */
export function evaluateInputWriterAuthority({ root = REPO_ROOT } = {}) {
  let filesExamined = 0;
  let literalsExamined = 0;
  const findings = [];

  for (const relPath of RUNTIME_WRITER_FILES) {
    const count = scanWriterFile(root, relPath, findings);
    if (count === null) continue;
    filesExamined += 1;
    literalsExamined += count;
  }

  if (filesExamined === 0 || literalsExamined === 0) {
    return {
      blocked: `empty_population:files=${filesExamined},literals=${literalsExamined}`,
      filesExamined,
      literalsExamined,
      findings: [],
    };
  }

  return {
    blocked: null,
    filesExamined,
    literalsExamined,
    findings,
  };
}

runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: REPO_ROOT,
  evaluate: evaluateInputWriterAuthority,
  blockedText: (report) => `input_writer_authority_blocked: ${report.blocked}`,
  summaryText: (report) =>
    `input_writer_authority examined_files=${report.filesExamined} literals=${report.literalsExamined} findings=${report.findings.length}`,
  formatFinding: (f) => `${f.code}:${f.file}:${f.line}:${f.kind}:${f.match}`,
});
