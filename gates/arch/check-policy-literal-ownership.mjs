#!/usr/bin/env node
/**
 * Gate: policy_literal_ownership/v1 — every policy number says where its number comes from.
 *
 * THE DEFECT CLASS (measured 2026-12-07). Timeouts, budgets, retry counts, poll intervals, cooldowns and length caps were
 * written into code as bare numbers, each with its own reason and none of them recorded: `timeoutMs: 12345` in one
 * adapter, `maxChars: 80` in a projection, `delayMs: 750` in a retry loop. Nothing said whether a value was a
 * TRANSPORT bound (the wire cannot carry more), an ENGINE bound (the game ticks at 60 Hz), a PRODUCT decision the player
 * owns, or a guess somebody made once. So a change was unfalsifiable in both directions: shortening a timeout looked
 * like a bug and lengthening it looked like a fix, with no owner to ask.
 *
 * THE RULE. A literal whose name is a policy stem (see `POLICY_STEMS`) must carry at least one static anchor:
 *
 *   // policy-anchor: <repo path>          the file that owns the bound (a contract, a settings DTO, an engine source)
 *   // engine-invariant: <symbol or path>  a fact this repository cannot change
 *   // transport-limit: <symbol or path>   a bound the wire imposes
 *
 * The marker is REFERENCE-CHECKED: the name it carries must resolve to a file in this repository that exists, or to an
 * identifier declared in the same file - a comment naming nothing is not an anchor. Two further anchors are facts
 * rather than prose: a field name that `contracts/config-field-classifications.v1.json` classifies as a
 * `player_setting` (the player owns that number) and a literal whose stem and value both appear in a
 * `contracts/**\/*.json` artifact (the contract states the bound).
 *
 * EXISTING DEBT is recorded once in `tools/policy-literal-ownership-baseline.json`, keyed on the literal's own content
 * (`<file>::<name>=<value>`), never on a line number: a recorded literal that disappears is `stale` and must be removed,
 * and an unrecorded one is a finding. The baseline can therefore only shrink.
 *
 * POPULATION: `host/src` (tests excluded) and `integrations/stardew` (tests and `Generated/` excluded). A `.ts` file is
 * read through the TypeScript AST, a `.cs` file through `tree-sitter-c-sharp`; a file the reader cannot parse is counted
 * and printed as `unreadable`, never silently skipped.
 *
 * Usage:
 *   node gates/arch/check-policy-literal-ownership.mjs            # the verdict
 *   node gates/arch/check-policy-literal-ownership.mjs --json     # the same report, machine-readable
 *   node gates/arch/check-policy-literal-ownership.mjs --update   # re-record the baseline (deliberate, reviewed)
 *
 * red-proof: inject  (1) an unanchored `const timeoutMs = 12345` -> `policy_literal_unowned:<file>::timeoutMs=12345`;
 *   (2) an unanchored `maxChars: 80` property -> `policy_literal_unowned:<file>::maxChars=80`;
 *   (3) a `// policy-anchor:` naming a file that does not exist -> the same finding (a comment is not an anchor);
 *   (4) the same literal WITH an anchor -> no finding; (5) an empty tree -> exit 2 (`population_empty`).
 *   (gates/arch/check-policy-literal-ownership.test.mjs)
 */
// source-invariant: policy bounds (timeouts, budgets, retry counts, caps) are declared in .ts and .cs source with no shared manifest; only a cross-file reading can say each one has an owner.
// source-expiry: when every policy bound is generated into the languages that read it from one contract, so the anchor travels with the constant.

export const gateDeclaration = {
  id: "check-policy-literal-ownership",
  domain: "arch",
  tier: "l1",
  kind: "ratchet",
};

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCsharpParser } from "../../tools/lib/csharp-parser.mjs";
import { loadHostTypeScript, rootFromArgv, writeContentKeyedBaseline } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const DEFAULT_BASELINE = join(REPOSITORY_ROOT, "tools", "policy-literal-ownership-baseline.json");

/** Each recorded literal's bucket, keyed on the same content identity the ledger uses. */
function readBuckets(path) {
  if (!existsSync(path)) return new Map();
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  return new Map((parsed.bounds ?? []).map((row) => [row.key, row.bucket]));
}

/** The recorded `heuristic_retry` membership: the bucket's ceiling, key by key, so growth is named rather than counted. */
function readRatchet(path) {
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  return parsed.ratchet?.heuristic_retry ?? [];
}
const CLASSIFICATIONS = "contracts/config-field-classifications.v1.json";

/** The scopes a policy literal can live in. Tests are not policy: they choose values to prove a bound. */
const SCOPES = Object.freeze([
  {
    root: "host/src",
    // Tests and their scaffolding are not policy: a fixture chooses a value to prove a bound, and a support module exists
    // only to serve one. The `-test-fixtures.ts`, `.test-support.ts` and `-fixture-worker.ts` spellings are scaffolding that
    // lives outside a `test-support/` directory, which is why the directory patterns alone left them in.
    exclude: [
      /\.test\.ts$/u,
      /(?:^|\/)test-fixtures\//u,
      /(?:^|\/)test-support\//u,
      /-test-fixtures\.ts$/u,
      /[-.]test-support\.ts$/u,
      /-fixture-worker\.ts$/u,
    ],
  },
  {
    root: "integrations/stardew",
    exclude: [/(?:^|\/)tests\//u, /(?:^|\/)Generated\//u, /(?:^|\/)obj\//u, /(?:^|\/)bin\//u],
  },
]);

/**
 * The name stems that make a literal a POLICY bound rather than a shape.
 *
 * Deliberately a small, closed list: `maxItems` and `minLength` in a TypeBox schema are wire shape, judged by the
 * contract gates; what this gate owns is the number that decides how long the product waits, how many times it tries,
 * how much it spends, or how much it keeps.
 */
const POLICY_STEMS = Object.freeze([
  "timeout",
  "deadline",
  "budget",
  "retry",
  "retries",
  "backoff",
  "cooldown",
  "throttle",
  "ttl",
  "lease",
  "quota",
  "maxattempts",
  "maxchars",
  "maxbytes",
  "maxlines",
  "maxentries",
  "maxconcurrent",
  "pollinterval",
  "tickinterval",
  "delayms",
  "budgetms",
  "gracepts",
]);

const ANCHOR_MARKERS = Object.freeze(["policy-anchor:", "engine-invariant:", "transport-limit:"]);

/** How many lines above a declaration its anchor may sit: a doc comment plus the attribute lines it needs. */
const ANCHOR_REACH = 12;

const normalize = (path) => path.replaceAll("\\", "/");
const stemOf = (name) => name.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");

/** The words of a declaration name: camelCase, snake_case and kebab-case all split the same way. */
function wordsOf(name) {
  return name
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
}

/**
 * Whether a name is a POLICY bound.
 *
 * The comparison is on WORD BOUNDARIES, not on a substring of the flattened name. The substring form matched
 * `se[ttl]ed`, `re[lease]d` and `thro[ttl]ing`, so a loop counter, a resource-release count and a Win32 enum all read as
 * policy bounds - the gate was demanding an owner for `let released = 0`.
 *
 * A word matches a stem when the word IS the stem or continues it (`throttling`, `retries`, `deadlineMs`), which is what
 * keeps real policy names matched while a stem buried in the middle of a word no longer counts. Adjacent words are joined
 * as well, because `maxAttempts` and `pollInterval` are two-word spellings of one stem.
 */
function isPolicyName(name) {
  const words = wordsOf(name);
  const candidates = new Set(words);
  for (let index = 1; index < words.length; index += 1) candidates.add(`${words[index - 1]}${words[index]}`);
  for (const policy of POLICY_STEMS)
    for (const candidate of candidates) if (candidate === policy || candidate.startsWith(policy)) return true;
  return false;
}

function collectScopeFiles(root) {
  const out = [];
  for (const scope of SCOPES) {
    const base = join(root, scope.root);
    if (!existsSync(base)) continue;
    const walk = (current) => {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const child = join(current, entry.name);
        if (entry.isDirectory()) {
          walk(child);
          continue;
        }
        if (!/\.(?:ts|cs)$/u.test(entry.name)) continue;
        const relative = normalize(child.slice(root.length + 1));
        if (scope.exclude.some((pattern) => pattern.test(relative))) continue;
        out.push(relative);
      }
    };
    walk(base);
  }
  return out.sort();
}

/**
 * The classified configuration fields, by the file that DECLARES them.
 *
 * A bound written as a settings property IS the DTO's own default: the classification table already says what that number
 * is for, so the DTO is its anchor. The same name written somewhere else is a different number and gets no such credit.
 */
function classifiedFieldsByFile(root) {
  const path = join(root, CLASSIFICATIONS);
  if (!existsSync(path)) return new Map();
  const contract = JSON.parse(readFileSync(path, "utf8"));
  const byFile = new Map();
  const sources = contract.sources ?? {};
  const fileOfSource = Object.fromEntries(Object.entries(sources).map(([id, rel]) => [id, normalize(rel)]));
  for (const row of contract.fields ?? []) {
    const file = fileOfSource[row.source];
    if (file === undefined) continue;
    if (!byFile.has(file)) byFile.set(file, new Set());
    byFile.get(file).add(stemOf(row.name));
  }
  return byFile;
}

/** Every `name`/`value` pair stated by a contract artifact: the second fact-shaped anchor. */
function contractStatedValues(root) {
  const dir = join(root, "contracts");
  const stated = new Set();
  if (!existsSync(dir)) return stated;
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const child = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(child);
        continue;
      }
      if (!entry.name.endsWith(".json")) continue;
      let parsed;
      try {
        parsed = JSON.parse(readFileSync(child, "utf8"));
      } catch {
        continue;
      }
      const visit = (value) => {
        if (Array.isArray(value)) {
          for (const item of value) visit(item);
          return;
        }
        if (typeof value !== "object" || value === null) return;
        for (const [key, item] of Object.entries(value)) {
          if (typeof item === "number" && isPolicyName(key)) stated.add(`${stemOf(key)}=${item}`);
          if (typeof item === "string" && isPolicyName(key) && /^\d+$/u.test(item))
            stated.add(`${stemOf(key)}=${item}`);
          visit(item);
        }
      };
      visit(parsed);
    }
  };
  walk(dir);
  return stated;
}

/** The comment lines above (and on) a line, in source order. */
function anchorWindow(lines, lineIndex) {
  const window = [];
  for (let index = Math.max(0, lineIndex - ANCHOR_REACH); index <= lineIndex; index += 1)
    window.push(lines[index] ?? "");
  return window.join("\n");
}

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * Whether an owner file states the bound an anchor names.
 *
 * The file EXISTING is not evidence. An anchor pointed at a real file that declares no such ceiling was accepted, so a wrong
 * owner read as an owned number - the defect this function exists to close. The owner must state the value itself, in any
 * spelling this tree uses (`300000`, `300_000`, `120_000`), or name the symbol the anchor points at.
 *
 * A value like `TimeSpan.FromMinutes(5)` states 300000 without writing it, which is why the symbol is evidence too: the anchor
 * that names `MaximumDeadline` is answered by the owner declaring `MaximumDeadline`.
 */
function statesTheBound({ owner, named, path, value }) {
  const spellings = new Set([String(value), String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, "_")]);
  for (const spelling of spellings)
    if (new RegExp(`(?<![\\d.])${escapeRegExp(spelling)}(?![\\d])`, "u").test(owner)) return true;
  for (const token of named) {
    const symbol = token.replaceAll("`", "").trim();
    if (symbol === path || symbol.length < 3 || !/^[\w.]+$/u.test(symbol)) continue;
    if (new RegExp(`\\b${escapeRegExp(symbol)}\\b`, "u").test(owner)) return true;
  }
  return false;
}

/**
 * The anchor a policy literal carries, or `null`.
 *
 * A marker's payload must reference something real: a repository path whose file STATES the bound, or an identifier this file
 * declares. That is what separates an anchor from a reassuring sentence.
 */
function anchorFor({ text, file, fileSource, root, classifiedFields, statedValues, name, value }) {
  const payloads = [];
  for (const line of text.split(/\r?\n/u)) {
    for (const marker of ANCHOR_MARKERS) {
      const at = line.indexOf(marker);
      if (at < 0) continue;
      const payload = line
        .slice(at + marker.length)
        .trim()
        .replace(/[*/#]+$/u, "")
        .trim();
      if (payload.length > 0) payloads.push({ marker, payload });
    }
  }
  for (const { marker, payload } of payloads) {
    const named = payload.split(/[\s,;]+/u).filter((token) => token.length > 2);
    for (const token of named) {
      const path = normalize(token.replaceAll("`", ""));
      if (path.includes("/") && existsSync(join(root, path))) {
        // The path is a candidate owner, not an answer: the file must SAY the bound. A path that resolves and says nothing
        // about this number is a worse anchor than none, because it reads as owned.
        const owner = readFileSync(join(root, path), "utf8");
        if (statesTheBound({ owner, named, path, value })) return `${marker} ${path}`;
        continue;
      }
      if (
        new RegExp(
          `\\b(?:export\\s+)?(?:const|function|class|interface|type|static|readonly)\\s+[^\\n]*\\b${path.replaceAll(/[^\w.]/gu, "")}\\b`,
          "u",
        ).test(fileSource)
      )
        return `${marker} ${path}`;
    }
  }
  if (classifiedFields.get(normalize(file))?.has(stemOf(name)) === true) return `config_dto ${file}`;
  if (statedValues.has(`${stemOf(name)}=${value}`)) return `contract ${stemOf(name)}=${value}`;
  void file;
  return null;
}

/**
 * Whether a numeric literal is a POLICY VALUE at all.
 *
 * Zero is not a bound: it is an initialiser (`let released = 0`), a counter's starting point, or the "unset" sentinel that a
 * bound later replaces. The substring form of the name test pulled those in by the dozen, and a gate that demands an owner for
 * `let guardianLeaseNameIndex = 0` is measuring its own noise.
 */
function isPolicyValue(value) {
  return /^\d+$/u.test(value) && Number(value.replaceAll("_", "")) > 0;
}

/** Policy literals a TypeScript file declares, as `{ name, value, line }`. */
function tsPolicyLiterals(ts, source, fileName) {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found = [];
  const declaration = (nameNode, initializer) => {
    if (nameNode === undefined || nameNode === null) return;
    if (!(ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode))) return;
    const literal = initializer === undefined ? null : unwrap(initializer);
    if (literal === null || !ts.isNumericLiteral(literal)) return;
    const name = ts.isIdentifier(nameNode) ? nameNode.text : nameNode.text;
    if (!isPolicyName(name)) return;
    // A mutable binding is a counter or an accumulator, not a bound: `let settled = 0` is reassigned, never chosen.
    if (declarationKind(initializer) === "let") return;
    if (!isPolicyValue(literal.text)) return;
    found.push({
      name,
      value: literal.text,
      line: file.getLineAndCharacterOfPosition(literal.getStart(file)).line,
    });
  };
  const declarationKind = (node) => {
    const parent = node?.parent;
    if (parent === undefined || parent === null) return null;
    const list = parent.declarationList;
    if (list === undefined || list === null) return null;
    return list.flags !== undefined && (list.flags & 2) === 2 ? "let" : null;
  };
  const unwrap = (node) => {
    let current = node;
    while (
      current &&
      (ts.isParenthesizedExpression(current) ||
        ts.isAsExpression(current) ||
        ts.isTypeAssertionExpression(current) ||
        ts.isSatisfiesExpression(current) ||
        ts.isNonNullExpression(current))
    )
      current = current.expression;
    return current;
  };
  const visit = (node) => {
    if (ts.isVariableDeclaration(node)) declaration(node.name, node.initializer);
    else if (ts.isPropertyAssignment(node)) declaration(node.name, node.initializer);
    else if (ts.isPropertyDeclaration(node)) declaration(node.name, node.initializer);
    else if (ts.isParameter(node) && ts.isObjectBindingPattern(node.name)) {
      // A destructured parameter with a policy default (`{ timeoutMs = 30000 }`) is the same number in a different place.
      for (const element of node.name.elements) {
        if (element.initializer === undefined) continue;
        declaration(element.name, element.initializer);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * Policy literals a C# file declares, as `{ name, value, line }`.
 *
 * Two syntax shapes carry a bound: a PROPERTY with an initializer (`public int TimeoutSeconds { get; init; } = 90`,
 * which has `name`/`value` fields) and a FIELD (`internal const int TimeoutSeconds = 90`, whose declarator has neither
 * field and is read from its own children). Reading only the first shape missed every `const`, which is where the
 * engine-facing numbers live.
 */
async function csPolicyLiterals(parser, source) {
  const tree = parser.parse(source);
  const found = [];
  const lineOf = (index) => source.slice(0, index).split("\n").length - 1;
  const record = (nameNode, valueNode) => {
    const name = source.slice(nameNode.startIndex, nameNode.endIndex);
    const value = source.slice(valueNode.startIndex, valueNode.endIndex).trim();
    if (isPolicyName(name) && isPolicyValue(value)) found.push({ name, value, line: lineOf(nameNode.startIndex) });
  };
  const visit = (node) => {
    if (node.type === "property_declaration") {
      const nameNode = node.childForFieldName("name");
      const valueNode = node.childForFieldName("value");
      if (nameNode !== null && valueNode !== null) record(nameNode, valueNode);
    } else if (node.type === "variable_declarator") {
      const nameNode = node.namedChildren.find((child) => child.type === "identifier");
      const valueNode = node.namedChildren.find((child) => child.type === "integer_literal");
      if (nameNode !== undefined && valueNode !== undefined) record(nameNode, valueNode);
    }
    for (const child of node.namedChildren) visit(child);
  };
  visit(tree.rootNode);
  return found;
}

export async function evaluatePolicyLiteralOwnership({ root = REPOSITORY_ROOT, baselinePath, policyBucketsPath } = {}) {
  const files = collectScopeFiles(root);
  if (files.length === 0)
    return {
      gate: "policy_literal_ownership",
      status: "blocked",
      reason: "population_empty",
      examined: 0,
      findings: [],
    };

  const ts = loadHostTypeScript(REPOSITORY_ROOT);
  const parser = await createCsharpParser();
  const classifiedFields = classifiedFieldsByFile(root);
  const statedValues = contractStatedValues(root);

  const observed = [];
  let unreadable = 0;
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    let literals;
    if (file.endsWith(".ts")) {
      literals = tsPolicyLiterals(ts, source, file);
    } else {
      try {
        literals = await csPolicyLiterals(parser, source);
      } catch {
        unreadable += 1;
        continue;
      }
    }
    const lines = source.split(/\r?\n/u);
    for (const literal of literals) {
      const key = `${file}::${literal.name}=${literal.value}`;
      const anchor = anchorFor({
        text: anchorWindow(lines, literal.line),
        file,
        fileSource: source,
        root,
        classifiedFields,
        statedValues,
        name: literal.name,
        value: literal.value,
      });
      observed.push({ key, file, ...literal, anchor });
    }
  }

  const effectiveBaseline = baselinePath ?? DEFAULT_BASELINE;
  const recorded = new Set(
    existsSync(effectiveBaseline) ? (JSON.parse(readFileSync(effectiveBaseline, "utf8")).recorded ?? []) : [],
  );
  const findings = [];
  const observedKeys = new Set(observed.map((entry) => entry.key));
  for (const entry of observed) {
    if (entry.anchor !== null) continue;
    if (recorded.has(entry.key)) continue;
    findings.push({ code: "policy_literal_unowned", detail: entry.key });
  }
  for (const key of recorded) {
    if (!observedKeys.has(key)) findings.push({ code: "policy_literal_baseline_stale", detail: key });
  }

  // A recorded literal is a debt, not a decision. Which AUTHORITY decides the number - whether it should be computed, belongs
  // to a timing chain, mirrors an OS ABI, caps an algorithm, or is a heuristic somebody chose - decides how it can be resolved,
  // and a comment cannot express any of that. So EVERY observed policy literal names one bucket, anchored or not: an anchor
  // names a file that states the bound (a reference), while the bucket names what KIND of authority that is (the decision), and
  // requiring only the anchor was the escape hatch two unrelated constants could satisfy by citing each other.
  const buckets = readBuckets(policyBucketsPath ?? join(root, "contracts", "policy-bounds.v1.json"));
  const BUCKET_NAMES = ["derived", "domain_chain", "external_abi", "safeguard_cap", "heuristic_retry"];
  for (const entry of observed) {
    const bucket = buckets.get(entry.key);
    if (bucket === undefined) {
      findings.push({
        code: "policy_bound_unclassified",
        detail: `${entry.key} -> choose one of: ${BUCKET_NAMES.join(", ")}`,
      });
      continue;
    }
    if (!BUCKET_NAMES.includes(bucket)) {
      findings.push({ code: "policy_bound_bucket_unknown", detail: `${entry.key} -> ${bucket}` });
      continue;
    }
    // `derived` claims the number is COMPUTABLE from another fact. A bare integer cannot be: if the row were computed, the
    // declaration would carry an expression. Anchoring it instead would leave the claim and the code disagreeing.
    if (bucket === "derived" && Number.isInteger(Number(entry.value)))
      findings.push({
        code: "policy_bound_derived_cannot_be_literal",
        detail: `${entry.key} -> declare it as a product`,
      });
  }
  // A row whose SOURCE file is gone is already `policy_literal_baseline_stale`; reporting it twice would make one absence
  // look like two. The contract is stale when the file is still there and the literal is not.
  for (const key of buckets.keys())
    if (!observedKeys.has(key) && existsSync(join(root, key.split("::")[0])))
      findings.push({ code: "policy_bound_bucket_stale", detail: key });

  // `heuristic_retry` is the bucket that may only SHRINK, and until now that was a sentence in the contract with nothing
  // enforcing it: a new `const barTimeoutMs = 9999` pointed at any file that states a bound, bucketed `heuristic_retry`, passed.
  // The ratchet is the recorded set of keys in that bucket, so progress is a deletion and every addition is named.
  const ratchet = new Set(readRatchet(policyBucketsPath ?? join(root, "contracts", "policy-bounds.v1.json")));
  const heuristic = observed.filter((entry) => buckets.get(entry.key) === "heuristic_retry");
  for (const entry of heuristic)
    if (!ratchet.has(entry.key)) findings.push({ code: "policy_heuristic_bucket_grew", detail: entry.key });
  // A ratchet entry that is no longer observed must be deleted: keeping it would let the bucket regrow that slot later.
  for (const key of ratchet)
    if (!observedKeys.has(key)) findings.push({ code: "policy_heuristic_bucket_stale", detail: key });

  return {
    gate: "policy_literal_ownership",
    status: findings.length === 0 ? "passed" : "failed",
    examined: observed.length,
    anchored: observed.filter((entry) => entry.anchor !== null).length,
    recorded: recorded.size,
    unreadable,
    files: files.length,
    findings,
  };
}

/** Re-record the baseline: every currently unanchored literal, sorted, keyed on content. */
export async function recordPolicyLiteralBaseline({ root = REPOSITORY_ROOT, baselinePath } = {}) {
  // The sentinel names a baseline that cannot exist, so the reading reports every unowned literal instead of the ones a
  // previous recording already excused.
  const report = await evaluatePolicyLiteralOwnership({ root, baselinePath: join(root, ".tmp-never-written.json") });
  const unowned = report.findings
    .filter((finding) => finding.code === "policy_literal_unowned")
    .map((finding) => finding.detail);
  const path = baselinePath ?? DEFAULT_BASELINE;
  return { path, count: writeContentKeyedBaseline(path, unowned) };
}

async function main(argv) {
  const root = rootFromArgv(argv, REPOSITORY_ROOT);
  const baselineIndex = argv.indexOf("--baseline");
  const baselinePath = baselineIndex < 0 ? undefined : resolve(argv[baselineIndex + 1] ?? "");

  if (argv.includes("--update")) {
    const outcome = await recordPolicyLiteralBaseline({ root, baselinePath });
    process.stdout.write(`policy literal baseline recorded ${outcome.count} member(s) into ${outcome.path}\n`);
    return 0;
  }

  const report = await evaluatePolicyLiteralOwnership({ root, baselinePath });
  if (report.status === "blocked") {
    process.stdout.write(`policy_literal_ownership_blocked:${report.reason}\n`);
    return 2;
  }
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.findings.length === 0 ? 0 : 1;
  }
  process.stdout.write(
    `policy literals examined ${report.examined} · anchored ${report.anchored} · recorded debt ${report.recorded} · ` +
      `files ${report.files} · unreadable ${report.unreadable} · findings ${report.findings.length}\n`,
  );
  for (const finding of report.findings) process.stdout.write(`${finding.code}: ${finding.detail}\n`);
  process.stdout.write(`${JSON.stringify(report)}\n`);
  return report.findings.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
