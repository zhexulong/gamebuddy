import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { COMPANION_ARCHIVE_TOOL_DESCRIPTIONS } from "./companion-archive-tool-descriptions.js";
import { COMPANION_FORMAT_TEMPLATES } from "./companion-prompt-assembly.js";
import { FACT_PRODUCERS } from "./event-pump.js";
import { GAME_DELIVERY_READING_RULE, GAME_SURFACE_INPUT_HEADER } from "./game-surface-prompt-floor.js";

/**
 * GATE `input_writer_declares_an_owner`: enforceable boundary gate derived from `design/input-authority.md`.
 *
 * Implements the second half of `design/input-authority.md` §三–§四 alongside `input-claim-gate.test.ts`:
 *   1. **Derived writer population across `host/src` and `assets/tavern/presets`**: discovers every module emitting
 *      tool definitions (`defineTool`), prompt sections (`<<<...>>>`), `world_fact` producers, or surface/profile
 *      prose, plus all preset/card/worldbook JSON assets, refusing empty or unregistered writers (`no_population`).
 *   2. **Layer #4 (Context assembly & tool descriptions)** must own delivery shape, tool schemas, DSL, and protocol
 *      safety — never behavioral commands ("when X speak/do/feel Y", narrative/note usage lifestyle mandates, or
 *      fallback persona prose in Host code).
 *   3. **Layer #5 (Code forwarders)** must only render delimiters, field labels, and macro substitutions — zero
 *      invented behavioral or persona sentences.
 *   4. **Layer #7 (Per-turn dynamic blocks & Host producers)** must report objective world state and machine
 *      events only — never:
 *      - Host-derived psychological/emotional decay floats feeding prompt prose (`warmth`, `socialFriction`, `exertion`,
 *        `worldDriveCue`) or Host-invented inner monologue (`<<<SHARED PREMISES - SOMETHING TO NOTICE`),
 *      - re-spelling `<world-state>` atomic facts (weather, time/dusk, stamina, first-visit location) into separate
 *        `world_fact` narrative cues,
 *      - behavioral coaching commands ("就去别的地图...", "也不必报备") or UI/panel jargon.
 *   5. **Layer #3 (WorldBook assets)** must hold setting/lore only — never hard runtime behavioral commands
 *      ("绝不...", "必须...", "一到...便会...").
 *   6. **Completeness of `input-claim-gate.test.ts`**: every prompt-contributing Host file and asset must also
 *      participate in cross-writer duplication detection (`input_claim_stated_twice`).
 */

const REPOSITORY_ROOT = (() => {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(directory, "integrations", "stardew", "action-development"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) throw new Error("repository_root_not_found");
    directory = parent;
  }
})();

export type AuthorityLayer = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type AuthorityFinding = Readonly<{
  code: string;
  layer: AuthorityLayer;
  writer: string;
  rule: string;
  excerpt: string;
}>;

/** Authoritative ownership map for every prompt-contributing file in `host/src`. */
const HOST_WRITER_OWNERS: Readonly<Record<string, AuthorityLayer>> = Object.freeze({
  "host/src/game-surface-prompt-floor.ts": 4,
  "host/src/chat-surface-block.ts": 4,
  "host/src/companion-prompt-assembly.ts": 5,
  "host/src/identity-profile.ts": 5,
  "host/src/tavern/preset-tail-block.ts": 5,
  "host/src/tavern/preset-game-session.ts": 5,
  "host/src/companion-archive-tool-descriptions.ts": 4,
  "host/src/companion-speech-tool.ts": 4,
  "host/src/knowledge.ts": 4,
  "host/src/worldbook.ts": 4,
  "host/src/extensions/stardew/tools/game-tools.ts": 4,
  "host/src/extensions/stardew/tools/body-program-script.ts": 4,
  "host/src/extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts": 4,
  "host/src/composition/desktop-presentation-admission-owner.ts": 4,
  "host/src/gameplay-task-subagent.ts": 4,
  "host/src/runtime-core.internal.ts": 4,
  "host/src/fact-brief.ts": 7,
  "host/src/partner-presence-wake.ts": 7,
  "host/src/companion-arrival-fact.ts": 7,
  "host/src/native-notice-fact.ts": 7,
  "host/src/program-settlement-digest.ts": 7,
  "host/src/event-pump.ts": 7,
  "host/src/event-pump-contracts.ts": 7,
  "host/src/lobby-line-anchor.ts": 7,
  "host/src/host-service.ts": 7,
  "host/src/shared-premises.ts": 7,
  "host/src/shared-premises-proposal.ts": 7,
  "host/src/shared-premises-source.ts": 7,
  "host/src/extensions/stardew/stardew-experience-summary.ts": 7,
  "host/src/extensions/stardew/stardew-integration-launcher-body-program.internal.ts": 7,
  "host/src/game-adapter-host/adapter-action-tools.ts": 4,
  "host/src/game-adapter-host/adapter-integration.ts": 4,
  "host/src/game-adapter-host/observation-admission.ts": 7,
  "host/src/untrusted-prompt-content.ts": 5,
});

function walkFiles(dir: string, predicate: (rel: string) => boolean): string[] {
  const results: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "dist-test") continue;
        visit(full);
      } else if (entry.isFile()) {
        const rel = relative(REPOSITORY_ROOT, full).replaceAll("\\", "/");
        if (predicate(rel)) results.push(rel);
      }
    }
  };
  visit(dir);
  return results.sort();
}

function discoverHostPromptContributors(): readonly string[] {
  const files = walkFiles(
    join(REPOSITORY_ROOT, "host", "src"),
    (rel) =>
      rel.endsWith(".ts") &&
      !rel.endsWith(".test.ts") &&
      !rel.endsWith(".test-support.ts") &&
      !rel.endsWith(".generated.ts") &&
      !rel.includes("/test-fixtures/") &&
      !rel.includes("/test-support/") &&
      !rel.startsWith("host/src/game-adapter-contract/") &&
      !rel.startsWith("host/src/tavern/browser-contract/") &&
      !rel.startsWith("host/src/contracts/"),
  );
  const contributors: string[] = [];
  for (const file of files) {
    const text = readFileSync(join(REPOSITORY_ROOT, file), "utf8");
    const emitsPrompt =
      /\bdefineTool\s*[<(]/u.test(text) ||
      /kind:\s*"world_fact"/u.test(text) ||
      /<<<[A-Z][A-Z _-]+/u.test(text) ||
      /export\s+const\s+(?:GAME_SURFACE_INPUT_HEADER|GAME_DELIVERY_READING_RULE|CHAT_SURFACE_DIVERGENCE|COMPANION_ARCHIVE_TOOL_DESCRIPTIONS|DEFAULT_IDENTITY_PROFILE|WORLD_FACT_KIND_ZH)\b/u.test(
        text,
      ) ||
      /\bexport\s+function\s+(?:lobbyChatInputText|partnerPresenceWake|stardewExperienceSummary)\b/u.test(text) ||
      file === "host/src/partner-presence-wake.ts" ||
      file === "host/src/extensions/stardew/stardew-experience-summary.ts";
    if (emitsPrompt) contributors.push(file);
  }
  return contributors;
}

type AssetInventory = Readonly<{
  presets: readonly string[];
  cards: readonly string[];
  worldbooks: readonly string[];
}>;

function discoverTavernAssets(): AssetInventory {
  const files = walkFiles(join(REPOSITORY_ROOT, "assets", "tavern", "presets"), (rel) => rel.endsWith(".json"));
  const presets: string[] = [];
  const cards: string[] = [];
  const worldbooks: string[] = [];
  for (const file of files) {
    const parsed = JSON.parse(readFileSync(join(REPOSITORY_ROOT, file), "utf8")) as Record<string, unknown>;
    if (Array.isArray(parsed.prompts) && !("data" in parsed) && !("entries" in parsed)) {
      presets.push(file);
    } else if (parsed.spec === "chara_card_v2" && !file.endsWith("card-source.json")) {
      cards.push(file);
    } else if ("entries" in parsed) {
      worldbooks.push(file);
    }
  }
  return Object.freeze({ presets, cards, worldbooks });
}

type ExtractedLiteral = Readonly<{ writer: string; text: string }>;

function declarationPath(node: ts.Node): string {
  const names: string[] = [];
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) names.push(current.name.text);
    if (ts.isPropertyAssignment(current) && (ts.isIdentifier(current.name) || ts.isStringLiteral(current.name)))
      names.push(current.name.text);
    if (ts.isFunctionDeclaration(current) && current.name !== undefined) names.push(current.name.text);
    current = current.parent;
  }
  return names.slice(0, 2).reverse().join(".");
}

function collectStringConcatExpression(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join("{}");
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = collectStringConcatExpression(node.left);
    const right = collectStringConcatExpression(node.right);
    if (left !== null && right !== null) return left + right;
    if (left !== null) return `${left}{}`;
    if (right !== null) return `{}${right}`;
  }
  return null;
}

function isErrorOrDiagnosticProperty(node: ts.Node): boolean {
  const parent = node.parent;
  if (parent === undefined || !ts.isPropertyAssignment(parent)) return false;
  const key = ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name) ? parent.name.text : "";
  return key === "reason" || key === "detail" || key === "why";
}

/** Extracts string literals (including concatenated expressions) from a TypeScript file (excluding diagnostics/reasons). */
function sourceStringLiterals(file: string, onlyDescriptionProperties = false): readonly ExtractedLiteral[] {
  const abs = join(REPOSITORY_ROOT, file);
  const source = ts.createSourceFile(abs, readFileSync(abs, "utf8"), ts.ScriptTarget.ESNext, true);
  const out: ExtractedLiteral[] = [];
  const visit = (node: ts.Node): void => {
    if (onlyDescriptionProperties) {
      if (ts.isPropertyAssignment(node)) {
        const key = ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : "";
        if (key === "description") {
          const combined = collectStringConcatExpression(node.initializer);
          if (combined !== null && combined.trim().length > 0) {
            out.push(Object.freeze({ writer: `${file}:${declarationPath(node.initializer)}`, text: combined.trim() }));
            return;
          }
        }
      }
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const combined = collectStringConcatExpression(node);
      if (combined !== null && combined.trim().length > 0 && !isErrorOrDiagnosticProperty(node)) {
        out.push(Object.freeze({ writer: `${file}:${declarationPath(node)}`, text: combined.trim() }));
        return;
      }
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isErrorOrDiagnosticProperty(node)) {
        const text = node.text.trim();
        if (text.length > 0) {
          out.push(Object.freeze({ writer: `${file}:${declarationPath(node)}`, text }));
        }
      }
    } else if (ts.isTemplateExpression(node)) {
      if (!isErrorOrDiagnosticProperty(node)) {
        const combined = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join("{}").trim();
        if (combined.length > 0) {
          out.push(Object.freeze({ writer: `${file}:${declarationPath(node)}`, text: combined }));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const SHORT_EXCERPT = (text: string): string => text.replace(/\s+/gu, " ").trim().slice(0, 140);

/** Layer #4 detectors: behavioral/narrative/silence commands or feeling rules outside presets & card. */
const LAYER4_PATTERNS: readonly Readonly<{ rule: string; pattern: RegExp }>[] = Object.freeze([
  {
    rule: "layer4_speech_timing_or_silence_mandate",
    pattern:
      /\b(?:save speech for|do NOT use `?stardew_say`? for|write only when|end with `?stardew_yield_turn`?|when you mean to go somewhere[^.]*dispatch)\b/iu,
  },
  {
    rule: "layer4_conversational_answer_mandate",
    pattern: /\bWhen your partner speaks,\s*the words at the front answer\b/iu,
  },
  {
    rule: "layer4_note_or_memory_lifestyle_command",
    pattern: /\b(?:Use notes for|Don't use notes for|Keep Magic Context's standard restraint)\b/iu,
  },
  {
    rule: "layer4_style_or_phrase_ban",
    pattern: /\bno bulleted or numbered lists\b|\bnever enter her lines\b/iu,
  },
  {
    rule: "layer4_host_hardcoded_persona_fallback",
    pattern: /\bDEFAULT_IDENTITY_PROFILE\b|Speaks in short spoken turns|never lectures; treats the player/iu,
  },
]);

/** Layer #7 detectors: Host-derived psychology, world-state duplication, behavioral commands, UI jargon. */
const LAYER7_MOOD_STATE_TOKENS: readonly Readonly<{ rule: string; pattern: RegExp }>[] = Object.freeze([
  {
    rule: "layer7_host_derived_mood_floats",
    pattern: /\bWorldDriveReading\b|\bapplyExponentialDecay\b|export\s+(?:type|class)\s+WorldDrive/u,
  },
  {
    rule: "layer7_host_derived_psychological_cue_prose",
    pattern: /(?:这阵一块待着挺顺心|刚才那点僵硬感淡了些|刚忙完一阵活计|刚才绕开了一处脚边小阻碍)/u,
  },
  {
    rule: "layer7_host_invented_inner_monologue",
    pattern: /<<<SHARED PREMISES - SOMETHING TO NOTICE|好像有些分寸不用再像刚来时那样试探着说了/u,
  },
]);

const LAYER7_WORLD_STATE_DUPLICATION_PATTERNS: readonly Readonly<{ rule: string; pattern: RegExp }>[] = Object.freeze([
  {
    rule: "layer7_world_fact_restates_world_state",
    pattern: /(?:天色渐渐沉下来了|外头雨落下来了|外头雨雾散开了|头一次来到这处地方|天气刚转了：)/u,
  },
  {
    rule: "layer7_world_fact_tells_her_what_she_noticed",
    pattern: /(?:你刚顺眼留意到同伴过来了|眼下没人等你回话，也不必报备)/u,
  },
]);

const LAYER7_BEHAVIORAL_COMMAND_PATTERNS: readonly Readonly<{ rule: string; pattern: RegExp }>[] = Object.freeze([
  {
    rule: "layer7_behavioral_action_command",
    pattern: /(?:就去别的地图水域下竿，别把这当成没水|别拿这当成|必须立刻|记得先去)/u,
  },
  {
    rule: "layer7_ui_panel_jargon",
    pattern: /(?:记忆面板|在面板置顶|置顶记忆)/u,
  },
  {
    rule: "layer7_imperative_prose",
    pattern:
      /\b(?:you are|you must|you should|you have to|never reply|never speak)\b|不要|必须|不准|禁止|记得|别忘了|切忌|你是/iu,
  },
]);

/** Layer #3 detectors: WorldBook entries carrying hard behavioral commands ("must", "never") rather than lore. */
const LAYER3_COMMAND_PATTERNS: readonly Readonly<{ rule: string; pattern: RegExp }>[] = Object.freeze([
  {
    rule: "layer3_worldbook_behavioral_command",
    pattern:
      /(?:前必须停下手头|绝不把想留给伴侣|绝不留着富余体力|绝不让荒地拖到第二天|绝不丢下对方|绝不恋战贪深|绝不让.*白赚|一到一点二十便会立刻收手催)/u,
  },
]);

/** Layer #5 detectors: Code forwarders inventing prose sentences instead of formatting templates/delimiters. */
const LAYER5_PROSE_TEMPLATE_FORBIDDEN =
  /\b(?:you are|never|always|must|reply|speak|remember|feel)\b|不要|必须|不准|记得|你是/iu;

export function auditLayer4Writers(): readonly AuthorityFinding[] {
  const findings: AuthorityFinding[] = [];
  const surfaceUnits: ExtractedLiteral[] = [
    { writer: "host/src/game-surface-prompt-floor.ts:GAME_SURFACE_INPUT_HEADER", text: GAME_SURFACE_INPUT_HEADER },
    { writer: "host/src/game-surface-prompt-floor.ts:GAME_DELIVERY_READING_RULE", text: GAME_DELIVERY_READING_RULE },
    ...sourceStringLiterals("host/src/chat-surface-block.ts"),
    ...Object.entries(COMPANION_ARCHIVE_TOOL_DESCRIPTIONS).map(([toolName, entry]) => ({
      writer: `host/src/companion-archive-tool-descriptions.ts:${toolName}`,
      text: entry.description,
    })),
    ...sourceStringLiterals("host/src/companion-speech-tool.ts", true),
    ...sourceStringLiterals("host/src/extensions/stardew/tools/game-tools.ts", true),
    ...sourceStringLiterals("host/src/extensions/stardew/tools/body-program-script.ts", true),
    ...sourceStringLiterals(
      "host/src/extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
      true,
    ),
    ...sourceStringLiterals("host/src/worldbook.ts", true),
    ...sourceStringLiterals("host/src/knowledge.ts", true),
    ...sourceStringLiterals("host/src/gameplay-task-subagent.ts", true),
    ...sourceStringLiterals("host/src/runtime-core.internal.ts", true),
    ...sourceStringLiterals("host/src/identity-profile.ts"),
  ];

  for (const unit of surfaceUnits) {
    for (const check of LAYER4_PATTERNS) {
      if (check.pattern.test(unit.text)) {
        findings.push(
          Object.freeze({
            code: `input_writer_declares_an_owner:layer4:${unit.writer}:${check.rule}`,
            layer: 4,
            writer: unit.writer,
            rule: check.rule,
            excerpt: SHORT_EXCERPT(unit.text),
          }),
        );
      }
    }
  }
  return findings;
}

export function auditLayer5Forwarders(): readonly AuthorityFinding[] {
  const findings: AuthorityFinding[] = [];
  for (const [key, template] of Object.entries(COMPANION_FORMAT_TEMPLATES)) {
    if (LAYER5_PROSE_TEMPLATE_FORBIDDEN.test(template)) {
      findings.push(
        Object.freeze({
          code: `input_writer_declares_an_owner:layer5:companion-prompt-assembly.ts.${key}:layer5_forwarder_invented_prose`,
          layer: 5,
          writer: `host/src/companion-prompt-assembly.ts:${key}`,
          rule: "layer5_forwarder_invented_prose",
          excerpt: SHORT_EXCERPT(template),
        }),
      );
    }
  }
  return findings;
}

export function auditLayer7DynamicBlocks(): readonly AuthorityFinding[] {
  const findings: AuthorityFinding[] = [];
  const layer7Files = Object.entries(HOST_WRITER_OWNERS)
    .filter(([, layer]) => layer === 7)
    .map(([file]) => file);

  for (const file of layer7Files) {
    const raw = readFileSync(join(REPOSITORY_ROOT, file), "utf8");
    for (const check of LAYER7_MOOD_STATE_TOKENS) {
      if (check.pattern.test(raw)) {
        findings.push(
          Object.freeze({
            code: `input_writer_declares_an_owner:layer7:${file}:${check.rule}`,
            layer: 7,
            writer: file,
            rule: check.rule,
            excerpt: raw.match(check.pattern)?.[0] ?? check.rule,
          }),
        );
      }
    }
    for (const literal of sourceStringLiterals(file)) {
      for (const check of [...LAYER7_WORLD_STATE_DUPLICATION_PATTERNS, ...LAYER7_BEHAVIORAL_COMMAND_PATTERNS]) {
        if (check.pattern.test(literal.text)) {
          findings.push(
            Object.freeze({
              code: `input_writer_declares_an_owner:layer7:${literal.writer}:${check.rule}`,
              layer: 7,
              writer: literal.writer,
              rule: check.rule,
              excerpt: SHORT_EXCERPT(literal.text),
            }),
          );
        }
      }
    }
  }
  return findings;
}

export function auditLayer3Worldbooks(worldbooks: readonly string[]): readonly AuthorityFinding[] {
  const findings: AuthorityFinding[] = [];
  for (const file of worldbooks) {
    const parsed = JSON.parse(readFileSync(join(REPOSITORY_ROOT, file), "utf8")) as Record<string, unknown>;
    const units: Array<{ path: string; text: string }> = [];
    if (typeof parsed.alwaysOnPremise === "string") {
      units.push({ path: "alwaysOnPremise", text: parsed.alwaysOnPremise });
    }
    if (Array.isArray(parsed.entries)) {
      for (const [idx, entry] of parsed.entries.entries()) {
        if (
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as Record<string, unknown>).content === "string"
        ) {
          const entryObj = entry as Record<string, unknown>;
          const id = typeof entryObj.entryId === "string" ? entryObj.entryId : String(idx);
          units.push({ path: `entries.${id}.content`, text: entryObj.content as string });
        }
      }
    } else if (typeof parsed.entries === "object" && parsed.entries !== null) {
      for (const [key, entry] of Object.entries(parsed.entries as Record<string, unknown>)) {
        if (
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as Record<string, unknown>).content === "string"
        ) {
          units.push({ path: `entries.${key}.content`, text: (entry as Record<string, unknown>).content as string });
        }
      }
    }
    for (const unit of units) {
      for (const check of LAYER3_COMMAND_PATTERNS) {
        if (check.pattern.test(unit.text)) {
          findings.push(
            Object.freeze({
              code: `input_writer_declares_an_owner:layer3:${file}:${unit.path}:${check.rule}`,
              layer: 3,
              writer: `${file}:${unit.path}`,
              rule: check.rule,
              excerpt: SHORT_EXCERPT(unit.text),
            }),
          );
        }
      }
    }
  }
  return findings;
}

/** Verifies `input-claim-gate.test.ts` derives its Host population dynamically rather than silently dropping writers. */
function findMissingClaimGateWriters(contributors: readonly string[]): readonly string[] {
  const claimGateText = readFileSync(join(REPOSITORY_ROOT, "host/src/input-claim-gate.test.ts"), "utf8");
  if (/discoverHostClaimFiles\s*\(/u.test(claimGateText) && /walkFiles\s*\(/u.test(claimGateText)) {
    return [];
  }
  const missing: string[] = [];
  for (const file of contributors) {
    const ownerLayer = HOST_WRITER_OWNERS[file];
    if (ownerLayer === 4 || ownerLayer === 7) {
      const hasProse = sourceStringLiterals(file).some(
        (lit) => lit.text.length >= 20 && (/[\u3400-\u9fff]{6}/u.test(lit.text) || lit.text.split(/\s+/u).length >= 5),
      );
      if (hasProse && !claimGateText.includes(file)) {
        missing.push(file);
      }
    }
  }
  return missing;
}

test("population is derived, non-empty, and every Host prompt contributor declares an owning layer", () => {
  const contributors = discoverHostPromptContributors();
  const assets = discoverTavernAssets();
  assert.ok(contributors.length > 0, "input_authority_no_population: no host prompt contributors discovered");
  assert.ok(assets.presets.length > 0, "input_authority_no_population: no presets discovered");
  assert.ok(assets.cards.length > 0, "input_authority_no_population: no cards discovered");
  assert.ok(assets.worldbooks.length > 0, "input_authority_no_population: no worldbooks discovered");
  assert.ok(FACT_PRODUCERS.length > 0, "input_authority_no_population: no FACT_PRODUCERS discovered");

  const unregistered = contributors.filter((file) => !(file in HOST_WRITER_OWNERS));
  process.stdout.write(
    `\ninput_authority_gate: host contributors examined ${String(contributors.length)} · ` +
      `presets ${String(assets.presets.length)} · cards ${String(assets.cards.length)} · ` +
      `worldbooks ${String(assets.worldbooks.length)} · unregistered ${String(unregistered.length)}\n`,
  );
  assert.deepEqual(
    unregistered.map((file) => `input_authority_unregistered_writer:${file}`),
    [],
    "every file emitting model-visible tools, facts, or prompt sections must declare an owning layer in HOST_WRITER_OWNERS",
  );
});

test("every writer obeys its declared input-authority boundary (Layer 3 / 4 / 5 / 7)", () => {
  const assets = discoverTavernAssets();
  const contributors = discoverHostPromptContributors();
  const layer4Findings = auditLayer4Writers();
  const layer5Findings = auditLayer5Forwarders();
  const layer7Findings = auditLayer7DynamicBlocks();
  const layer3Findings = auditLayer3Worldbooks(assets.worldbooks);
  const missingClaimWriters = findMissingClaimGateWriters(contributors);

  const allFindings = [...layer3Findings, ...layer4Findings, ...layer5Findings, ...layer7Findings];

  process.stdout.write(
    `input_authority_gate_violations: total=${String(allFindings.length)} ` +
      `(layer3=${String(layer3Findings.length)}, layer4=${String(layer4Findings.length)}, ` +
      `layer5=${String(layer5Findings.length)}, layer7=${String(layer7Findings.length)}) · ` +
      `missing_claim_gate_writers=${String(missingClaimWriters.length)}\n`,
  );
  for (const finding of allFindings) {
    process.stdout.write(`  RED [L${String(finding.layer)}] ${finding.code}\n      excerpt: ${finding.excerpt}\n`);
  }
  for (const file of missingClaimWriters) {
    process.stdout.write(`  MISSING_IN_CLAIM_GATE ${file}\n`);
  }

  assert.deepEqual(
    [
      ...allFindings.map((finding) => finding.code),
      ...missingClaimWriters.map((file) => `input_claim_gate_missing_writer:${file}`),
    ],
    [],
    "non-owning layers carry rules, derived mood floats, inner monologue, world-state restatements, or unmonitored writers",
  );
});

test("synthetic falsifiers: boundary rules catch planted violations on Layer 3 / 4 / 5 / 7", () => {
  const badLayer4 = "save speech for answering the player directly after your tools finish.";
  assert.equal(
    LAYER4_PATTERNS.some((check) => check.pattern.test(badLayer4)),
    true,
    "Layer 4 detector must catch speech-timing mandates in tool/assembly layers",
  );
  assert.equal(
    LAYER4_PATTERNS.some((check) =>
      check.pattern.test("no bulleted or numbered lists, and execution steps never enter her lines."),
    ),
    true,
    "Layer 4 detector must catch English list formatting and line-phrase bans in Host layers",
  );

  const badLayer7Mood = "这阵一块待着挺顺心";
  assert.equal(
    LAYER7_MOOD_STATE_TOKENS.some((check) => check.pattern.test(badLayer7Mood)),
    true,
    "Layer 7 detector must catch Host-derived mood/warmth prose",
  );

  const badLayer7WorldState = "外头雨落下来了";
  assert.equal(
    LAYER7_WORLD_STATE_DUPLICATION_PATTERNS.some((check) => check.pattern.test(badLayer7WorldState)),
    true,
    "Layer 7 detector must catch restating <world-state> weather inside world_fact cues",
  );

  const badLayer7Panel = "请打开记忆面板置顶";
  assert.equal(
    LAYER7_BEHAVIORAL_COMMAND_PATTERNS.some((check) => check.pattern.test(badLayer7Panel)),
    true,
    "Layer 7 detector must catch UI/panel jargon leaked to companion context",
  );

  const badLayer3Command = "深夜01:30前必须停下手头农活赶回农舍休息";
  assert.equal(
    LAYER3_COMMAND_PATTERNS.some((check) => check.pattern.test(badLayer3Command)),
    true,
    "Layer 3 detector must catch runtime behavioral mandates inside WorldBook entries",
  );

  assert.equal(
    LAYER5_PROSE_TEMPLATE_FORBIDDEN.test("Always speak in short warm sentences."),
    true,
    "Layer 5 detector must reject prose rules invented inside forwarder templates",
  );
});
