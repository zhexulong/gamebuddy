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

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { loadHostTypeScript, runStructuredGateCli } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const ts = loadHostTypeScript(REPO_ROOT);

const IGNORED_DIRS = new Set(["node_modules", "dist", "dist-test", "test-fixtures", "test-support"]);

/** Derive the Host production source population by scanning `host/src/**\/*.ts` (excluding tests and generated files). */
export function collectHostProductionFiles(root = REPO_ROOT) {
  const hostSrc = join(root, "host", "src");
  if (!existsSync(hostSrc)) return [];
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) walk(full);
      } else if (
        entry.isFile() &&
        entry.name.endsWith(".ts") &&
        !entry.name.endsWith(".test.ts") &&
        !entry.name.endsWith(".test-support.ts") &&
        !entry.name.endsWith(".generated.ts") &&
        !entry.name.endsWith(".d.ts")
      ) {
        files.push(relative(root, full).replaceAll("\\", "/"));
      }
    }
  };
  walk(hostSrc);
  return files.sort();
}

/** Behavioral command shapes and unauthored disclaimers forbidden inside Host runtime modules per `design/input-authority.md`. */
const FORBIDDEN_DIRECTIVE_PATTERNS = Object.freeze([
  {
    kind: "speech_mandate",
    re: /不必对着[^\n。]{0,20}说话|不需要对着[^\n。]{0,20}说话|\bdo not speak (?:to|in) (?:the )?(?:hidden )?chat\b|\bnever speak\b/iu,
  },
  {
    kind: "action_mandate",
    re: /世界需要的话就行动|不必再排|可以走过去[^\n。]{0,24}不能把|\bact if the world calls\b/iu,
  },
  {
    kind: "persona_command",
    re: /必须主动开口|一定要回复|禁止写[^\n。]{0,12}旁白|\byou must (?:reply|speak|respond)\b|\bno bulleted or numbered lists\b|\bnever enter her lines\b/iu,
  },
  {
    kind: "unauthored_disclaimer",
    re: /不是动作的目标|不能把他当作动作目标|已经在做了|已在队列中|对方才听得到|这一回合你的话不会显示给玩家|<\/?speech-surface>/u,
  },
  {
    kind: "behavioral_wrapper_dial",
    re: /\b(?:proactiveness-by-save|quiet_mode|companion_proactiveness_)\b/u,
  },
]);

const FORBIDDEN_WRAPPER_IDENTIFIERS = new Set([
  "COMPANION_PROACTIVENESS_LEVELS",
  "proactivenessPolicy",
  "scaleProactiveDelay",
  "suppressCalmIdleIntention",
  "suppressCalmPartnerPresence",
  "setProactivenessLevel",
  "cadenceMultiplier",
]);

const SUBTRACTIVE_STYLE_POLICE_IDENTIFIERS = new Set([
  "ANTI_AI_SLOP_RULES",
  "assessAirpStyleCleanliness",
  "SLOP_BLACKLIST",
  "CLICHE_BLACKLIST",
]);

const VENDOR_DIRECTION_CONSTANTS = new Set([
  "SCENE_CUE_BEHAVIOUR_DIRECTION",
  "REUNION_RECALL_DIRECTION",
  "WORLD_DRIVE_RECALL_DIRECTION",
]);

const VENDOR_AUTO_SEARCH_REL = "vendor/magic-context/packages/pi-plugin/src/auto-search-pi.ts";

/** Derive tools/lib/*.mjs modules (excluding tests) to catch subtractive style-police gates. */
export function collectToolsLibFiles(root = REPO_ROOT) {
  const dir = join(root, "tools", "lib");
  if (!existsSync(dir)) return [];
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".mjs") && !entry.name.endsWith(".test.mjs")) {
      files.push(`tools/lib/${entry.name}`);
    }
  }
  return files.sort();
}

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
    if (ts.isIdentifier(node) && FORBIDDEN_WRAPPER_IDENTIFIERS.has(node.text)) {
      findings.push({
        code: "input_writer_declares_an_owner",
        file: relPath,
        line: lineNumber(sourceFile, node),
        kind: "behavioral_wrapper_dial",
        match: node.text,
      });
    }
    if (ts.isIdentifier(node) && SUBTRACTIVE_STYLE_POLICE_IDENTIFIERS.has(node.text)) {
      findings.push({
        code: "input_writer_declares_an_owner",
        file: relPath,
        line: lineNumber(sourceFile, node),
        kind: "subtractive_style_police",
        match: node.text,
      });
    }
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

function scanToolsSubtractiveFile(root, relPath, findings) {
  const fullPath = join(root, relPath);
  if (!existsSync(fullPath)) return null;
  const text = readFileSync(fullPath, "utf8");
  const sourceFile = ts.createSourceFile(fullPath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let identifiersExamined = 0;

  function visit(node) {
    if (ts.isIdentifier(node)) {
      identifiersExamined += 1;
      if (SUBTRACTIVE_STYLE_POLICE_IDENTIFIERS.has(node.text)) {
        findings.push({
          code: "input_writer_declares_an_owner",
          file: relPath,
          line: lineNumber(sourceFile, node),
          kind: "subtractive_style_police",
          match: node.text,
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return identifiersExamined;
}

const VENDOR_INJECTION_FN_RE = /^(?:build.*(?:Recall|Aftermath|Ongoing|SceneCue|Reunion).*Block|ongoing.*Hits)$/u;
const VENDOR_ALLOWED_SCHEMA_TOKENS = new Set([
  "stance",
  "stance:",
  "EMOTIONAL_AFTERMATH",
  "ONGOING_NOTE",
  "memory-recall",
  "<memory-recall>",
  "</memory-recall>",
  "<emotional-aftermath>",
  "</emotional-aftermath>",
  "game",
  "chat",
]);

/** Verify vendor magic-context recall injection blocks emit only factual schema, zero prose coaching. */
function scanVendorInjectionBlocks(root, findings) {
  const fullPath = join(root, VENDOR_AUTO_SEARCH_REL);
  if (!existsSync(fullPath)) return 0;
  const text = readFileSync(fullPath, "utf8");
  const sourceFile = ts.createSourceFile(fullPath, text, ts.ScriptTarget.Latest, true);
  let blocksExamined = 0;

  function checkInjectionTemplateText(node, raw) {
    const cleaned = raw.trim();
    if (!cleaned) return;
    const lines = cleaned
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of lines) {
      if (
        VENDOR_ALLOWED_SCHEMA_TOKENS.has(line) ||
        line === "-" ||
        line === "#" ||
        line === "(EMOTIONAL_AFTERMATH):" ||
        line === ") (EMOTIONAL_AFTERMATH):" ||
        /^-[ \t]+#$/u.test(line)
      ) {
        continue;
      }
      if (/[\u4e00-\u9fa5A-Za-z]{4,}/u.test(line)) {
        findings.push({
          code: "input_writer_declares_an_owner",
          file: VENDOR_AUTO_SEARCH_REL,
          line: lineNumber(sourceFile, node),
          kind: "vendor_injection_prose",
          match: line.slice(0, 60),
        });
      }
    }
  }

  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      VENDOR_DIRECTION_CONSTANTS.has(node.name.text)
    ) {
      blocksExamined += 1;
      const init = node.initializer;
      if (init && (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init))) {
        if (init.text.trim().length > 0) {
          findings.push({
            code: "input_writer_declares_an_owner",
            file: VENDOR_AUTO_SEARCH_REL,
            line: lineNumber(sourceFile, init),
            kind: "vendor_injection_prose",
            match: `${node.name.text}=${init.text.trim().slice(0, 48)}`,
          });
        }
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name && VENDOR_INJECTION_FN_RE.test(node.name.text) && node.body) {
      blocksExamined += 1;
      const visitFn = (inner) => {
        if (isRegexOrPropertyKey(inner)) return;
        if (ts.isTemplateExpression(inner)) {
          checkInjectionTemplateText(inner.head, inner.head.text);
          for (const span of inner.templateSpans) {
            checkInjectionTemplateText(span.literal, span.literal.text);
          }
        } else if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) {
          if (inner.text.trim().length > 0 && !/^(?:game|chat|\s+|\\s\+)$/u.test(inner.text)) {
            checkInjectionTemplateText(inner, inner.text);
          }
        }
        ts.forEachChild(inner, visitFn);
      };
      visitFn(node.body);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return blocksExamined;
}

/** Check runtime writer modules under `<root>` for behavioral commands prohibited by `design/input-authority.md`. */
export function evaluateInputWriterAuthority({ root = REPO_ROOT } = {}) {
  let filesExamined = 0;
  let literalsExamined = 0;
  const findings = [];

  for (const relPath of collectHostProductionFiles(root)) {
    const count = scanWriterFile(root, relPath, findings);
    if (count === null) continue;
    filesExamined += 1;
    literalsExamined += count;
  }

  for (const relPath of collectToolsLibFiles(root)) {
    const count = scanToolsSubtractiveFile(root, relPath, findings);
    if (count === null) continue;
    filesExamined += 1;
    literalsExamined += count;
  }

  const vendorBlocksExamined = scanVendorInjectionBlocks(root, findings);

  if (filesExamined === 0 || (literalsExamined === 0 && vendorBlocksExamined === 0)) {
    return {
      blocked: `empty_population:files=${filesExamined},literals=${literalsExamined},vendor_blocks=${vendorBlocksExamined}`,
      filesExamined,
      literalsExamined,
      vendorBlocksExamined,
      findings: [],
    };
  }

  return {
    blocked: null,
    filesExamined,
    literalsExamined,
    vendorBlocksExamined,
    findings,
  };
}

runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: REPO_ROOT,
  evaluate: evaluateInputWriterAuthority,
  blockedText: (report) => `input_writer_authority_blocked: ${report.blocked}`,
  summaryText: (report) =>
    `input_writer_authority examined_files=${report.filesExamined} literals=${report.literalsExamined} vendor_blocks=${report.vendorBlocksExamined} findings=${report.findings.length}`,
  formatFinding: (f) => `${f.code}:${f.file}:${f.line}:${f.kind}:${f.match}`,
});
