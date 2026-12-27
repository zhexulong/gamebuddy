#!/usr/bin/env node
/**
 * Self-enforcing meta-gate over every gate in `gates/`: prevents gates from shipping the same structural blind spots
 * that disabled earlier checks across this repository.
 *
 * WHY THIS EXISTS. Eight recurring failure modes were measured across our own gates:
 *   1. scanning raw C#/TS source text with regexes without stripping comments/strings or parsing an AST (`// fixed`
 *      comments or prose inside `"..."` turned a broken check green);
 *   2. counting `{`/`}` brace depth over raw text (a `"}"` string literal or `// {` comment truncated method spans);
 *   3. naively stripping C# `"..."` literals with regex, erasing real executable expressions inside `$"{...}"`;
 *   4. checking only one spelling or half the codebase (`AccessTools` without `Type.GetMethod/GetField/GetProperty`,
 *      SMAPI `ReadConfig` without `ReadJsonFile`/`StreamReader`, `dialogue-web` switches without `host`);
 *   5. judging coverage via `[...files.values()].some(t => t.includes(token))` across the whole tree instead of
 *      checking a real symbol/call/block binding;
 *   6. parsing source and dropping the nodes that failed to parse without counting them, so a grammar error SHRANK the
 *      population instead of failing it (`gate_silent_unreadable_ast`);
 *   7. a gate that knows the authoritative population (`gates/registry.mjs`, `tools/lib/gate-population.mjs`) and still
 *      scans one or two hard-coded subdirectories, so a move the authority performs leaves its scope silently
 *      (`gate_narrow_literal_directory_scope`);
 *   8. re-typing the members an action/family enumeration has (`const ACTION_FAMILIES = ["move_to_tile", …]`) instead of
 *      deriving them from the contract or the declaration that owns them
 *      (`gate_hand_maintained_member_enumeration`);
 *   9. exporting a `*_RULINGS` / `*_BINDINGS` / `*_DISPATCH` / `*_MAP` table that maps engine dispatch arms to
 *      published `action`/`actionId` entries without a comment-free executable probe outside the gate's own unit test
 *      (`gate_ruling_table_without_executable_probe`);
 *  10. a meta-gate under `gates/meta/` hardcoding a non-meta gate's filename in its AST decision logic
 *      (`gate_meta_domain_coupling`), catching self-discipline rules that overfit to one domain gate.
 *
 * Rule 4 (`gate_half_surface_coverage`) separates domain-specific paired-surface checks into the declarative
 * `PAIRED_SURFACE_CHECKS` table rather than mixing them into universal structural rules.
 *
 * POPULATION IS DERIVED, never listed: `gates/registry.mjs` (`isGateFile`) over `gates/`. This gate checks itself under
 * the exact same rules (`self: clean`). Pre-existing legacy gates not yet migrated live in a strictly shrinking ratchet
 * baseline (`tools/gate-defensibility-baseline.json`, written with `--update`), so new or edited gates cannot introduce
 * any of these blind spots, and paying down a legacy gate forces its baseline row to be removed (`stale_baseline_entry`).
 *
 * red-proof: inject  a synthetic gate reading `.cs` files with regex/brace matching without stripping comments, a naive
 *   C# string stripper erasing `$"..."`, a half-surface `AccessTools`-only check, and a `[...files.values()].some(includes)`
 *   check -> each fails with its named finding code (`gate_raw_source_matcher`, `gate_raw_brace_depth_walk`,
 *   `gate_csharp_interpolated_string_strip`, `gate_half_surface_coverage`, `gate_whole_tree_token_satisfaction`), exit 1;
 *   an empty `gates/` tree exits 2 (`population_empty`) (gates/meta/check-gate-defensibility.test.mjs).
 *
 * red-proof: inject  a gate whose parse sits in a `catch` that `continue`s without recording `unparsed`, a gate importing
 *   `gates/registry.mjs` that scans the literal `["gates/meta"]`, and a `const ACTION_FAMILIES = ["move_to_tile", …]` ->
 *   `gate_silent_unreadable_ast`, `gate_narrow_literal_directory_scope`, `gate_hand_maintained_member_enumeration`, with
 *   each rule's sanctioned twin (a recorded `unparsed`, a `gateFiles()` population, a `RED_PROOF_CASES` list) staying
 *   clean (gates/meta/check-gate-defensibility.test.mjs).
 */
// source-invariant: Checking whether gates parse ASTs, strip comments/strings safely, cover paired API/syntax surfaces, count what they could not parse, derive their scan population from the authority instead of a literal directory list, derive member enumerations from a declaration, avoid whole-tree string-presence shortcuts, and pair an action-mapping table with an executable probe is an invariant of gate script source text itself.
// source-expiry: when every source-reading gate runs through a single shared compiler/AST query runtime that forbids raw regex source matching at construction time.

export const gateDeclaration = {
  id: "check-gate-defensibility",
  domain: "meta",
  tier: "l0",
  kind: "totality",
};

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { gateFiles } from "../registry.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const typescript = createRequire(join(REPOSITORY_ROOT, "host", "package.json"))("typescript");

/** The seam a gate parses source through, and the seam a comment/string stripper is read through. */
const PARSE_SEAM = /\b(?:parseJavaScript|parseSourceShape|readSourceShape|createSourceFile|tree-sitter|ast-grep)\b/u;
/** The two spellings this tree uses for "what this reading could not read": recording it is what makes a drop visible. */
const UNREADABLE_RECORD = /\b(?:unreadable|unparsed)\b/u;
/** A skip that leaves no record: a catch that returns, continues, or does nothing at all. */
const SILENT_SKIP = /\b(?:continue|return)\b|^\s*$/u;
/** A bare `return null`/`return []`/`return {}` in a `.catch(…)` callback is the same silent skip one spelling over. */
const SILENT_CATCH_RESULT = /^(?:null|undefined|\{\}|\[\]|false|0)$/u;
/** A finding code the gate emits, so a `.catch` that hands its failure to the report is not a silent one. */
const RAISES = /\bthrow\b/u;
/** The arrays this rule reads: an UPPER_CASE name, minus the falsifier kinds a suite legitimately enumerates. */
const FALSIFIER_NAME = /RED_PROOF|FIXTURE|CASES|EXPECTED/u;
/** One member/action/family spelling: `move_to_tile` (this tree's actions), `moveToTile` (its identifiers), or a repo source file path. */
const MEMBER_SPELLING = /^(?:[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[a-z][a-zA-Z0-9]*[A-Z][A-Za-z0-9]*)$/u;
const SOURCE_FILE_SPELLING =
  /^(?:host|dialogue-web|integrations|gates|tools|packages|assets)\/.+\.(?:ts|tsx|mts|cts|js|mjs|cjs|cs|json)$/u;
/** A narrow subdirectory written as a literal: two or more path segments, no file extension. */
const DIRECTORY_LITERAL = /^[\w.-]+\/[\w.-]+$/u;
/** The calls that read a directory, so a literal list is a scope only where one of them walks it. */
const DIRECTORY_READ = /^(?:readdirSync|readdir|globSync|glob|walkDirectory|listDirectory)$/u;
/** The authority a scan's population is DERIVED from; a gate that imports one has no excuse for a literal directory list. */
const AUTHORITY_POPULATION = /(?:^|\/)(?:gates\/registry|tools\/lib\/gate-population)\.mjs$/u;
/**
 * A command line a gate prints for its operator - `node gates/data/check-x.mjs --run-dir <dir>` - names the gate itself.
 *
 * Measured 2026-12-07: `check-live-run-stalled-execution` read a finished run's `trace/timeline.jsonl` and was reported as
 * matching source files with regexes, because its usage string happens to name its own `.mjs` path. A path a gate tells the
 * reader to type is not a file the gate scans, and a finding a reader cannot act on is one they learn to skip.
 */
const SELF_INVOCATION = /\bnode\s+[\w./-]+\.(?:mjs|cjs|js|ts)\b/gu;

function collectGateFiles(root) {
  return gateFiles({ root });
}

/**
 * Every relative module a gate imports, as the path it resolves to.
 *
 * One spelling, because two readers here need the same list: the helper text this gate reads imported source through, and
 * the authority-population check that asks whether a gate already knows how to derive its population.
 */
function relativeImports(root, gatePath, raw) {
  const dir = dirname(join(root, gatePath));
  const resolved = [];
  for (const match of raw.matchAll(/import\s+[^;]*?from\s+["']([^"']+)["']/gu)) {
    const spec = match[1];
    if (!spec.startsWith(".")) continue;
    resolved.push(resolve(dir, spec).replaceAll("\\", "/"));
  }
  return resolved;
}

function usesAstOrStripping(code, importedText) {
  const combined = `${code}\n${importedText}`;
  // A comment-stripping delegate counts whatever it is called and whatever format it strips: `withoutComments` and
  // `stripComments` were the only two names this pattern knew, so a gate that imports `stripYamlComments` - which does
  // exactly the sanctioned thing to a workflow file - read as a raw matcher. The rule is "drops comments before matching",
  // not "is spelled one of two ways".
  return (
    /\b(?:without\w*Comments|strip\w*Comments|blank\w*Comments\w*|readSourceShape)\b/u.test(combined) ||
    PARSE_SEAM.test(combined)
  );
}

function readImportedHelpers(root, gatePath, raw) {
  const chunks = [];
  for (const candidate of relativeImports(root, gatePath, raw)) {
    if (existsSync(candidate)) chunks.push(withoutComments(readFileSync(candidate, "utf8")));
  }
  return chunks.join("\n");
}

/**
 * The parse sites where this gate drops what it could not read without saying so.
 *
 * The population of an AST gate is normally counted, never listed - which is exactly why a parse that fails and is
 * `continue`d past SHRINKS the population invisibly: the run prints one fewer subject and the same green verdict. A gate
 * may drop a node it could not read; it may not do it silently, so this looks for the two shapes of a silent drop - a
 * `catch` whose body returns/continues/nothing without recording, and a `parse(…).catch(() => null)` - around a parse seam.
 * How the record is spelled is the gate's business (`unreadable` and `unparsed` both count); that there IS one is not.
 */
function silentParseSkips(sf) {
  const skips = [];
  const line = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const visit = (node) => {
    if (typescript.isTryStatement(node) && node.catchClause !== undefined) {
      const catchText = node.catchClause.getText(sf);
      if (
        PARSE_SEAM.test(node.tryBlock.getText(sf)) &&
        !UNREADABLE_RECORD.test(catchText) &&
        !RAISES.test(catchText) &&
        SILENT_SKIP.test(
          catchText
            .replace(/^\s*catch\b[^{]*\{/u, "")
            .replace(/\}\s*$/u, "")
            .trim(),
        )
      )
        skips.push(line(node));
    }
    if (
      typescript.isCallExpression(node) &&
      typescript.isPropertyAccessExpression(node.expression) &&
      node.expression.name.getText(sf) === "catch" &&
      PARSE_SEAM.test(node.getText(sf))
    ) {
      const [handler] = node.arguments;
      const body = typescript.isArrowFunction(handler)
        ? handler.body.getText(sf).trim()
        : (handler?.getText(sf) ?? "").trim();
      if (SILENT_CATCH_RESULT.test(body)) skips.push(line(node));
    }
    typescript.forEachChild(node, visit);
  };
  visit(sf);
  return skips;
}

function unwrapStaticCollection(init, sf) {
  let current = init;
  for (let depth = 0; depth < 3 && current !== undefined; depth += 1) {
    if (typescript.isArrayLiteralExpression(current)) return current;
    if (
      typescript.isCallExpression(current) &&
      current.expression.getText(sf) === "Object.freeze" &&
      current.arguments.length === 1
    ) {
      current = current.arguments[0];
      continue;
    }
    if (
      typescript.isNewExpression(current) &&
      current.expression.getText(sf) === "Set" &&
      current.arguments !== undefined &&
      current.arguments.length === 1
    ) {
      current = current.arguments[0];
      continue;
    }
    return null;
  }
  return null;
}

/** The `const NAME = ["a", "b", …]` / `Object.freeze([...])` enumerations in a gate, with the name, the members and the line, for the third rule. */
function upperCaseEnumerations(sf) {
  const found = [];
  const visit = (node) => {
    if (typescript.isVariableDeclaration(node) && typescript.isIdentifier(node.name)) {
      const name = node.name.text;
      const collection = unwrapStaticCollection(node.initializer, sf);
      if (
        /^[A-Z][A-Z0-9_]*$/u.test(name) &&
        !FALSIFIER_NAME.test(name) &&
        collection !== null &&
        collection.elements.length >= 5 &&
        collection.elements.every(
          (element) =>
            typescript.isStringLiteralLike(element) &&
            (MEMBER_SPELLING.test(element.text) || SOURCE_FILE_SPELLING.test(element.text)),
        )
      )
        found.push({
          name,
          members: collection.elements.map((element) => element.text),
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        });
    }
    typescript.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

const RULING_TABLE_NAME = /^[A-Za-z_$][\w$]*_(?:RULINGS|BINDINGS|DISPATCH|MAP)$/u;
const TEST_PROBE_FILE = /(?:^|\/)(?:tests?|__tests__)\/.*\.cs$|(?:^|\/).*\.(?:test|spec)\.[cm]?[jt]sx?$/iu;
const SKIPPED_PROBE_DIRECTORIES = new Set([
  ".git",
  ".pi",
  ".audit-runs",
  ".cache",
  ".vite",
  ".vitest-cache",
  "node_modules",
  "vendor",
  "ref",
  "design",
  "scratch",
  "coverage",
  "test-fixtures",
  "fixtures",
]);
const SKIPPED_PROBE_DIRECTORY_PREFIX = /^(?:\.tmp|dist|\.worktree|build|out)/u;

function literalHasActionEntry(node) {
  let found = false;
  const visit = (child) => {
    if (found) return;
    if (typescript.isPropertyAssignment(child) && child.name !== undefined) {
      const name =
        typescript.isIdentifier(child.name) || typescript.isStringLiteralLike(child.name) ? child.name.text : null;
      if ((name === "action" || name === "actionId") && child.initializer !== undefined) {
        found = true;
        return;
      }
    }
    typescript.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

function exportedRulingTablesWithAction(sf) {
  const found = [];
  const visit = (node) => {
    if (
      typescript.isVariableDeclaration(node) &&
      typescript.isIdentifier(node.name) &&
      RULING_TABLE_NAME.test(node.name.text) &&
      node.initializer !== undefined
    ) {
      const statement = node.parent?.parent;
      const isExported =
        statement !== undefined &&
        typescript.isVariableStatement(statement) &&
        (statement.modifiers ?? []).some((modifier) => modifier.kind === typescript.SyntaxKind.ExportKeyword);
      if (isExported && literalHasActionEntry(node.initializer)) {
        found.push({
          name: node.name.text,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        });
      }
    }
    typescript.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function probeCandidatePaths(root) {
  const candidates = [];
  const walk = (relativeDirectory) => {
    let entries;
    try {
      entries = readdirSync(join(root, relativeDirectory), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relativePath = relativeDirectory === "" ? entry.name : `${relativeDirectory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIPPED_PROBE_DIRECTORIES.has(entry.name) && !SKIPPED_PROBE_DIRECTORY_PREFIX.test(entry.name))
          walk(relativePath);
      } else if (entry.isFile() && TEST_PROBE_FILE.test(relativePath)) {
        candidates.push(relativePath);
      }
    }
  };
  walk("");
  return candidates;
}

function hasExecutableRulingProbe(root, gatePath, tableName, probeContext) {
  if (probeContext.paths === null) probeContext.paths = probeCandidatePaths(root);
  const slash = gatePath.lastIndexOf("/");
  const gateDirectory = slash < 0 ? "" : gatePath.slice(0, slash);
  const gateBasename = gatePath.slice(slash + 1);
  const gateStem = gateBasename.replace(/\.mjs$/u, "");
  const ownTestPrefix = gateDirectory === "" ? `${gateStem}.test.` : `${gateDirectory}/${gateStem}.test.`;
  for (const candidate of probeContext.paths) {
    if (candidate === gatePath || candidate.startsWith(ownTestPrefix)) continue;
    let text;
    try {
      text = withoutComments(readFileSync(join(root, candidate), "utf8"));
    } catch {
      continue;
    }
    if (!text.includes(gatePath) && !text.includes(gateBasename)) continue;
    if (text.includes(tableName)) return true;
  }
  return false;
}

const PROSE_PROPERTY_NAMES = new Set(["detail", "reason", "summary", "description", "note", "message"]);
const META_REGISTRY_EXEMPT = new Set(["gates/meta/prelive-register-tables.mjs"]);

/**
 * Declarative paired-surface checks for Rule 4 (`gate_half_surface_coverage`).
 * Kept as data so domain-specific API/syntax pairs never masquerade as universal structural rules.
 */
export const PAIRED_SURFACE_CHECKS = Object.freeze([
  Object.freeze({
    id: "access_tools_vs_reflection",
    matches: ({ code }) =>
      /AccessTools\\\./u.test(code) &&
      !(/\bGetMethod\b/u.test(code) && /\bGetField\b/u.test(code) && /\bGetProperty\b/u.test(code)),
    detail: "guards AccessTools without sibling Type.GetMethod/GetField/GetProperty reflection calls",
  }),
  Object.freeze({
    id: "read_config_vs_read_json_file",
    matches: ({ code }) => /(?<![A-Za-z0-9_])(?:\\b)?ReadConfig\b/u.test(code) && !/ReadJsonFile\b/u.test(code),
    detail: "guards ReadConfig without sibling ReadJsonFile",
  }),
  Object.freeze({
    id: "dialogue_web_vs_host_switch",
    matches: ({ code }) =>
      /\bdialogue-web\b/u.test(code) && /\bswitch_not_exhaustive\b/u.test(code) && !/\bhost\b/u.test(code),
    detail: "guards dialogue-web switch exhaustiveness without sibling host workspace",
  }),
  Object.freeze({
    id: "context_tag_vs_base_tag",
    matches: ({ readsCSharp, code }) => readsCSharp && code.includes("HasContextTag") !== code.includes("HasBaseTag"),
    detail: "guards only one of HasContextTag / HasBaseTag in a C# source scan",
  }),
  Object.freeze({
    id: "is_predicate_both_cases",
    matches: ({ readsCSharp, regexes }) =>
      readsCSharp &&
      regexes.some((text) => text.includes("Is[A-Z") || text.includes(String.raw`Is\w`)) &&
      !regexes.some(
        (text) =>
          text.includes("is[A-Z") ||
          text.includes("[Ii]s") ||
          text.includes(String.raw`is\w`) ||
          text.includes("Is|is") ||
          text.includes("is|Is"),
      ),
    detail: "matches uppercase Is[A-Z] predicates in C# without lowercase is[A-Z]",
  }),
]);

function metaDomainCouplings(gatePath, sf, domainGateBasenames) {
  if (!gatePath.startsWith("gates/meta/") || META_REGISTRY_EXEMPT.has(gatePath)) return [];
  const findings = [];
  const seen = new Set();
  const isProseProperty = (node) => {
    let current = node;
    while (
      typescript.isBinaryExpression(current.parent) &&
      current.parent.operatorToken.kind === typescript.SyntaxKind.PlusToken
    ) {
      current = current.parent;
    }
    return (
      typescript.isPropertyAssignment(current.parent) &&
      current.parent.initializer === current &&
      (typescript.isIdentifier(current.parent.name) || typescript.isStringLiteralLike(current.parent.name)) &&
      PROSE_PROPERTY_NAMES.has(current.parent.name.text)
    );
  };
  const visit = (node) => {
    if (
      (typescript.isStringLiteralLike(node) || typescript.isRegularExpressionLiteral(node)) &&
      !isProseProperty(node)
    ) {
      const text = typescript.isStringLiteralLike(node) ? node.text : node.getText(sf);
      for (const basename of domainGateBasenames) {
        if (!text.includes(basename) || seen.has(basename)) continue;
        seen.add(basename);
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        findings.push({ basename, line });
      }
    }
    typescript.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

function regexLiteralTexts(sf) {
  const literals = [];
  const visit = (node) => {
    if (typescript.isRegularExpressionLiteral(node)) literals.push(node.getText(sf));
    typescript.forEachChild(node, visit);
  };
  visit(sf);
  return literals;
}

/** The name a call is made through, or `null` for an expression this rule does not read. */
function callName(callee) {
  if (typescript.isIdentifier(callee)) return callee.text;
  if (typescript.isPropertyAccessExpression(callee)) return callee.name.text;
  return null;
}

/**
 * The literal directory lists a gate SCANS: one or two narrow subdirectories written as strings and read as a population.
 *
 * Reading a directory is what makes a list a scan; a literal list of paths a gate only prints, or excludes, is not the
 * population it walks. Without that half the rule fires on every gate that mentions two directories anywhere, and a
 * finding a reader cannot act on is one they learn to skip.
 */
function literalDirectoryScopes(sf) {
  const reads = [];
  const visit = (node) => {
    if (typescript.isCallExpression(node)) {
      const name = callName(node.expression);
      if (name !== null && DIRECTORY_READ.test(name)) reads.push(node.getText(sf));
    }
    typescript.forEachChild(node, visit);
  };
  visit(sf);
  const lists = [];
  const collect = (node) => {
    if (typescript.isArrayLiteralExpression(node) && node.elements.length >= 1 && node.elements.length <= 2) {
      const directories = node.elements.map((element) =>
        typescript.isStringLiteralLike(element) ? element.text : null,
      );
      const name =
        typescript.isVariableDeclaration(node.parent) && typescript.isIdentifier(node.parent.name)
          ? node.parent.name.text
          : null;
      const consumed =
        name === null
          ? reads.some((text) => text.includes(node.getText(sf)))
          : // EITHER shape counts: the list handed to a directory read (`readdirSync(SCAN_DIRECTORIES)`), or the list
            // iterated into one (`SCAN_DIRECTORIES.flatMap((directory) => readdirSync(directory))`) - the second is how a
            // gate writes it when it also filters per directory, and reading only the first made the rule miss the shape
            // it exists for (measured 2026-12-07: the rule's own falsifier stayed green).
            reads.some((text) => text.includes(name)) ||
            new RegExp(`\\b${name}\\s*\\.\\s*(?:flatMap|map|forEach|some|filter|reduce)\\s*\\(`, "u").test(sf.text);
      if (directories.every((entry) => entry !== null && DIRECTORY_LITERAL.test(entry)) && consumed)
        lists.push({ directories, name });
    }
    typescript.forEachChild(node, collect);
  };
  collect(sf);
  return lists;
}

function detectFindingsInGate(root, gatePath, raw, probeContext, domainGateBasenames = []) {
  const sf = typescript.createSourceFile(gatePath, raw, typescript.ScriptTarget.Latest, true, typescript.ScriptKind.JS);
  const code = withoutComments(raw);
  const importedCode = readImportedHelpers(root, gatePath, raw);
  const readsCodeFiles =
    /\.(?:cs|ts|tsx|js|jsx|mjs)\b/u.test(code.replaceAll(SELF_INVOCATION, "")) &&
    /\b(?:readFileSync|readFile)\b/u.test(code);
  const delegatesMatchingToAstOrStripper = usesAstOrStripping(code, importedCode);
  const findings = [];

  if (readsCodeFiles && !delegatesMatchingToAstOrStripper) {
    let hasCodeRegexScan = false;
    const visit = (node) => {
      if (hasCodeRegexScan) return;
      if (typescript.isRegularExpressionLiteral(node)) {
        const text = node.getText(sf);
        if (!/\\?\.(?:cs|ts|tsx|js|jsx|mjs|json)\b/u.test(text) && text.length > 6) hasCodeRegexScan = true;
      }
      typescript.forEachChild(node, visit);
    };
    visit(sf);
    if (hasCodeRegexScan) {
      findings.push({
        rule: "gate_raw_source_matcher",
        key: `${gatePath}::gate_raw_source_matcher`,
        detail: `${gatePath}: matches source files with regexes without AST parsing or comment stripping`,
      });
    }
  }

  const hasBraceWalk =
    /(?:character|ch|char|c)\s*===\s*(?:"\{"|'\{')|(?:"\{"|'\{')\s*===\s*(?:character|ch|char|c)/u.test(code);
  if (
    readsCodeFiles &&
    hasBraceWalk &&
    !/\b(?:blankCommentsAndStrings|createSourceFile|parseJavaScript|readSourceShape|tree-sitter)\b/u.test(code)
  ) {
    const allowsStringSkip =
      /\bquote\b/u.test(code) && /\bstripComments\b|\bwithoutComments\b/u.test(`${code}\n${importedCode}`);
    if (!allowsStringSkip) {
      findings.push({
        rule: "gate_raw_brace_depth_walk",
        key: `${gatePath}::gate_raw_brace_depth_walk`,
        detail: `${gatePath}: walks '{'/'}' brace depth without stripping strings and comments or using an AST`,
      });
    }
  }

  if (
    /\.cs\b/u.test(code) &&
    /\.replace\(\s*\/"\(\?:\[\^"\\\\\]\|\\\\\.\)\*"/u.test(code) &&
    !/\\\$@?\??"/u.test(code) &&
    !/\bblankCommentsAndStrings\b/u.test(code)
  ) {
    findings.push({
      rule: "gate_csharp_interpolated_string_strip",
      key: `${gatePath}::gate_csharp_interpolated_string_strip`,
      detail: `${gatePath}: strips C# "..." string literals without preserving $"{...}" interpolated expressions`,
    });
  }

  const readsCSharp = readsCodeFiles && /\.cs\b/u.test(code);
  const regexes = readsCSharp ? regexLiteralTexts(sf) : [];
  for (const check of PAIRED_SURFACE_CHECKS) {
    if (check.matches({ code, readsCSharp, regexes })) {
      findings.push({
        rule: "gate_half_surface_coverage",
        key: `${gatePath}::gate_half_surface_coverage`,
        detail: `${gatePath}: ${check.detail}`,
      });
      break;
    }
  }

  const hasGlobalValuesIncludes =
    /\[\s*\.\.\.\s*\w+\.values\(\s*\)\s*\]\.some\([\s\S]{0,80}?=>[\s\S]{0,120}?\.includes\(/u.test(code) ||
    /testFiles\.map\([^)]+\)\.join\(\s*["']\\n["']\s*\)[\s\S]{0,400}\.includes\(/u.test(code);
  if (hasGlobalValuesIncludes) {
    findings.push({
      rule: "gate_whole_tree_token_satisfaction",
      key: `${gatePath}::gate_whole_tree_token_satisfaction`,
      detail: `${gatePath}: proves coverage via whole-tree string '.includes()' instead of call/block binding`,
    });
  }

  const silentSkips = silentParseSkips(sf);
  if (silentSkips.length > 0) {
    findings.push({
      rule: "gate_silent_unreadable_ast",
      key: `${gatePath}::gate_silent_unreadable_ast`,
      detail:
        `${gatePath}: drops a node it could not parse at line(s) ${silentSkips.join(", ")} without counting or printing an ` +
        "`unreadable` population, so the parse failure shrinks the population silently",
    });
  }

  const authorityImported = relativeImports(root, gatePath, raw).some((candidate) =>
    AUTHORITY_POPULATION.test(candidate),
  );
  const literals = literalDirectoryScopes(sf);
  if (authorityImported && literals.length > 0) {
    findings.push({
      rule: "gate_narrow_literal_directory_scope",
      key: `${gatePath}::gate_narrow_literal_directory_scope`,
      detail:
        `${gatePath}: imports the authority population and still scans the hard-coded director${literals.length === 1 ? "y" : "ies"} ` +
        `${literals.map((list) => list.directories.join(" + ")).join(", ")}, so a move the authority knows about ` +
        "silently leaves its scope",
    });
  }

  for (const enumeration of upperCaseEnumerations(sf)) {
    findings.push({
      rule: "gate_hand_maintained_member_enumeration",
      key: `${gatePath}::gate_hand_maintained_member_enumeration::${enumeration.name}`,
      detail:
        `${gatePath}:${enumeration.line}: \`${enumeration.name}\` hand-maintains ${enumeration.members.length} member name(s) ` +
        `(${enumeration.members.join(", ")}); derive them from the contract or the declaration they name`,
    });
  }

  for (const table of exportedRulingTablesWithAction(sf)) {
    if (!hasExecutableRulingProbe(root, gatePath, table.name, probeContext)) {
      findings.push({
        rule: "gate_ruling_table_without_executable_probe",
        key: `${gatePath}::gate_ruling_table_without_executable_probe::${table.name}`,
        detail:
          `${gatePath}:${table.line}: \`${table.name}\` maps engine dispatch arms to published action ids, but no ` +
          "executable test or probe outside the gate's own unit test references the gate and reads the ruling table",
      });
    }
  }

  for (const coupling of metaDomainCouplings(gatePath, sf, domainGateBasenames)) {
    findings.push({
      rule: "gate_meta_domain_coupling",
      key: `${gatePath}::gate_meta_domain_coupling::${coupling.basename}`,
      detail:
        `${gatePath}:${coupling.line}: meta-gate hardcodes non-meta gate \`${coupling.basename}\` in decision logic; ` +
        "derive the target set from the population authority instead",
    });
  }

  return findings;
}

export function checkGateDefensibility({
  root = REPOSITORY_ROOT,
  baselinePath,
  updateBaseline = false,
  gatePaths,
} = {}) {
  const population = collectGateFiles(root);
  if (population.length === 0) {
    return {
      status: "blocked",
      reason: "population_empty",
      examined: 0,
      clean: 0,
      baselineCount: 0,
      findings: [],
      allObserved: [],
    };
  }
  const scoped = gatePaths !== undefined;
  const requested = scoped ? new Set(gatePaths.map((path) => String(path).replaceAll("\\", "/"))) : null;
  const gates = scoped ? population.filter((gatePath) => requested.has(gatePath)) : population;
  if (scoped && gates.length === 0) {
    return {
      status: "blocked",
      reason: "scope_empty",
      examined: 0,
      clean: 0,
      baselineCount: 0,
      findings: [],
      allObserved: [],
    };
  }

  const domainGateBasenames = [
    ...new Set(
      population
        .filter((gatePath) => gatePath.startsWith("gates/") && !gatePath.startsWith("gates/meta/"))
        .map((gatePath) => gatePath.slice(gatePath.lastIndexOf("/") + 1)),
    ),
  ];

  const allObserved = [];
  const probeContext = { paths: null };
  for (const gatePath of gates) {
    const raw = readFileSync(join(root, gatePath), "utf8");
    allObserved.push(...detectFindingsInGate(root, gatePath, raw, probeContext, domainGateBasenames));
  }

  const effectiveBaselinePath = baselinePath ?? join(root, "tools", "gate-defensibility-baseline.json");
  if (updateBaseline) {
    writeFileSync(
      effectiveBaselinePath,
      `${JSON.stringify({ recorded: allObserved.map((f) => f.key).sort() }, null, 2)}\n`,
    );
  }
  const baseline = new Set(
    existsSync(effectiveBaselinePath) ? (JSON.parse(readFileSync(effectiveBaselinePath, "utf8")).recorded ?? []) : [],
  );

  const findings = [];
  for (const item of allObserved) {
    if (!baseline.has(item.key)) findings.push(item);
  }
  const observedKeys = new Set(allObserved.map((item) => item.key));
  if (!scoped) {
    for (const recorded of baseline) {
      if (!observedKeys.has(recorded)) {
        findings.push({
          rule: "stale_gate_defensibility_baseline",
          key: `${recorded}::stale`,
          detail: `${recorded} is now clean or removed; delete it from tools/gate-defensibility-baseline.json via --update`,
        });
      }
    }
  }

  const clean = gates.filter((g) => !allObserved.some((f) => f.key.startsWith(`${g}::`))).length;
  // Per-rule counts, so each rule says how much of the population it judged rather than only what it found: a rule that
  // reports `0` beside `examined 228` is a measured zero, and a rule that drops out of this census is visible.
  const rules = {};
  for (const item of allObserved) rules[item.rule] = (rules[item.rule] ?? 0) + 1;
  return {
    status: findings.length === 0 ? "passed" : "failed",
    examined: gates.length,
    clean,
    baselineCount: baseline.size,
    rules,
    findings,
    allObserved,
  };
}

function main() {
  const rootArg = process.argv.indexOf("--root");
  const root = rootArg >= 0 && process.argv[rootArg + 1] ? resolve(process.argv[rootArg + 1]) : REPOSITORY_ROOT;
  const updateBaseline = process.argv.includes("--update");
  const verdict = checkGateDefensibility({ root, updateBaseline });
  const summary = {
    gate: "gate_defensibility/v1",
    status: verdict.status,
    examined: verdict.examined,
    clean: verdict.clean,
    baselineCount: verdict.baselineCount,
    rules: verdict.rules,
    findings: verdict.findings,
  };

  if (verdict.status === "blocked") {
    console.log(JSON.stringify(summary));
    process.exitCode = 2;
    return;
  }
  console.log(
    `gates examined ${verdict.examined} · clean ${verdict.clean} · baseline ${verdict.baselineCount} · findings ${verdict.findings.length}`,
  );
  for (const finding of verdict.findings) console.error(finding.detail);
  if (process.argv.includes("--json") || verdict.findings.length > 0) console.log(JSON.stringify(summary));
  if (verdict.findings.length > 0) process.exitCode = 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main();
