#!/usr/bin/env node
/**
 * GATE: every file git calls text must hold, in the WORKTREE, the line ending `.gitattributes` declares for it.
 *
 * WHY (measured 2026-12-19). `.gitattributes` declares `* text=auto eol=lf`, and
 * `host/src/extensions/stardew/bridge/protocol.ts` nevertheless sat in the worktree with 4117 CRLF pairs. Because the `eol=lf`
 * filter normalises a file on its way INTO the index, `git status` called that file clean: the drift is invisible to
 * version control and visible only to anything that reads the file's BYTES. Three gates read those bytes and went red as
 * one cause - `action-source-projection-drift.test.mjs` (producer exit 1,
 * `stardew_action_source_projection_execution_request_envelope_unreadable`: it locates
 * `function validateExecutionRequestEnvelope` with `[\s\S]*?\n\}\n`, and on CRLF the body never ends with `}\n`),
 * `check-generated-artifact-reproducibility.mjs` (`generated_artifact_producer_unavailable`) and
 * `check-stardew-action-promotion.mjs`. Normalising that ONE file made all three pass, and nothing in the repository would
 * have caught the next one.
 *
 * THE POPULATION IS THE DECLARATION'S, expanded against the index:
 *
 *   - the rules come from parsing `.gitattributes` itself - the file that owns the fact - with git's own semantics: a
 *     pattern with no `/` matches a file name at any depth, a pattern with one is anchored at the root, and the LAST
 *     matching rule wins per attribute. A rule carrying `binary` (`-text -diff -merge`) takes the path out of the
 *     population, which is why `*.dll` and `*.png` are not judged as text at all;
 *   - the paths come from `git ls-files`, so the checked set is the INDEX's own file list rather than a hand-written
 *     glob: a file the index carries is judged whether or not anybody remembered to list it, and the reason the drift is
 *     the index's business is that the index is what normalised it.
 *
 * THE PROPERTY, one rule per population and both directions are failures:
 *
 *   worktree_crlf:<path>:<pairs>:declared_by:<gitattributes-line>
 *       a file declared `eol=lf` holds at least one CRLF pair. This is the defect above: git calls it clean, and a reader
 *       of the bytes sees `}\r\n` where it expects `}\n`.
 *   worktree_lf_where_crlf_declared:<path>:<pairs>:declared_by:<gitattributes-line>
 *       a file declared `eol=crlf` holds no CRLF pair at all. That declaration exists for a MEASURED reason - cmd.exe
 *       misparses a `.cmd` that uses bare LF and reports `was unexpected at this time` instead of running it - so an
 *       exemption nobody checks is the same silence in the other direction. `tools/sandbox/sandbox-verify.cmd` is the
 *       file that drove that rule into `.gitattributes`.
 *
 * A file whose first 8 KiB hold a NUL byte is skipped as binary, and the skip is a READING: it is counted and printed, so
 * a tree where the population silently became binaries does not look like a clean tree. A file that declares text and
 * holds NUL is the pathological case (`tools/fixtures/stardew-native-source-closure/assembly.dll` is a 31-byte fixture
 * string, not an assembly) and it is exactly why the count is printed rather than assumed zero.
 *
 * ZERO IS BLOCKED, never green: no `.gitattributes`, no `eol=lf` rule, no tracked file, or no file left in the population
 * is a reading that did not happen, and each exits 2 with its own code - `gitattributes_unreadable`,
 * `no_eol_lf_rule`, `listing_unreadable`, `no_file_in_population`, `no_lf_population`. A gate that examined nothing
 * agrees with itself, which is the defect class this file exists for.
 *
 * WHAT IS NOT MEASURED, stated because it is the one part of the sentence above that a reader will test: this gate reads
 * the worktree of the checkout it is run in, so it says nothing about a copy somebody made with `cp -r`, and it cannot
 * see a file the index does not carry. Both are the right boundary - the index's file list is the population, and the
 * worktree bytes are the subject - not a hole this gate could close by reading more.
 *
 * Usage:
 *   node gates/arch/check-worktree-line-endings.mjs               # the gate; exit 0 passed, 1 failed, 2 blocked
 *   node gates/arch/check-worktree-line-endings.mjs --json        # the report only
 *   node gates/arch/check-worktree-line-endings.mjs --root <dir>  # the same reading of another checkout
 *
 * red-proof: inject  one small file of the real population (`gates/directories.mjs`) restored to CRLF in this worktree ->
 *            `✖ worktree_crlf:gates/directories.mjs:36:declared_by:* text=auto eol=lf`, `examined 4941 file(s) · findings
 *            1`, exit 1; the same file back at LF -> `findings 0`, exit 0. Replayed on the file the defect cost three reds
 *            on: `host/src/extensions/stardew/bridge/protocol.ts` back at CRLF is
 *            `✖ worktree_crlf:host/src/extensions/stardew/bridge/protocol.ts:4117:declared_by:* text=auto eol=lf`, exit 1, and
 *            restoring its bytes is `findings 0`, exit 0. The same two readings are driven by
 *            gates/arch/check-worktree-line-endings.test.mjs in a `git init` fixture, where the CRLF bytes and the LF-only
 *            `.cmd` exemption are written by the test.
 */

// source-invariant: `.gitattributes`'s `eol=lf` filter normalises a file on its way INTO the index and says nothing about
//   the bytes on disk, so only reading the worktree's own bytes can tell whether a reader of those bytes sees LF.
// source-expiry: when the repository stops declaring `eol=lf` in `.gitattributes` (every checkout then keeps whatever the
//   platform wrote), or when git itself can report a worktree-versus-index normalisation drift.

export const gateDeclaration = {
  id: "check-worktree-line-endings",
  domain: "arch",
  tier: "l0",
  kind: "contract",
};

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * The gate's own directory. The checkout it judges is discovered from HERE, not from the caller's `cwd`: git is asked
 * where this file lives, and a runner that happens to stand somewhere else cannot make the gate read another tree.
 *
 * Both halves of the population therefore come from one authority. `tools/lib/repository-root.mjs` answers a different
 * question - "the nearest ancestor holding package.json and integrations" - and for this gate that is a second guess
 * about a checkout git already names.
 */
const GATE_DIRECTORY = dirname(fileURLToPath(import.meta.url));

/** The file whose rules decide every path's line ending: the declaration this gate is the reading of. */
const ATTRIBUTE_FILE = ".gitattributes";

/** A NUL byte in the first 8 KiB is git's own "this is not text" probe; such a file cannot hold a line ending. */
const BINARY_PROBE_BYTES = 8192;

/** What each verdict exits with. `blocked` is a reading that did not happen, and it is never a pass. */
const EXIT = Object.freeze({ passed: 0, failed: 1, blocked: 2 });

/** The two failure codes, and the declaration's own two populations. */
const CRLF_FOUND = "worktree_crlf";
const LF_WHERE_CRLF_DECLARED = "worktree_lf_where_crlf_declared";
const LF = "lf";
const CRLF = "crlf";
const NOT_NORMALIZED = "not_normalized";

/** The three rules this gate can report red, as the ids a red run and the meta gates both read. */
const CHECKS = Object.freeze({
  population: "population_derived_from_the_declaration",
  lf: "every_file_declared_eol_lf_holds_lf",
  crlf: "every_file_declared_eol_crlf_holds_crlf",
});

/** The characters a gitattributes pattern reaches the matcher as literals rather than as glob syntax. */
const MATCHER_SPECIAL = /[.+^${}()|[\]\\]/u;

/** A CRFL pair, counted from the bytes: the only fact that distinguishes a normalised worktree from a drifted one. */
export function countCrlfPairs(bytes) {
  let pairs = 0;
  for (let cursor = bytes.indexOf(0x0d); cursor !== -1; cursor = bytes.indexOf(0x0d, cursor + 1)) {
    if (bytes[cursor + 1] === 0x0a) pairs += 1;
  }
  return pairs;
}

/** One gitattributes glob as its matcher body: `**` crosses directories, `*` and `?` do not. */
function globBody(pattern) {
  let body = "";
  let index = 0;
  while (index < pattern.length) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*") {
      if (pattern[index + 2] === "/") {
        body += "(?:[^/]+/)*";
        index += 3;
      } else {
        body += ".*";
        index += 2;
      }
      continue;
    }
    if (character === "*") body += "[^/]*";
    else if (character === "?") body += "[^/]";
    else body += MATCHER_SPECIAL.test(character) ? `\\${character}` : character;
    index += 1;
  }
  return body;
}

/**
 * Does one gitattributes pattern reach this path?
 *
 * The two shapes are gitignore's, which gitattributes shares: a pattern with no `/` matches a FILE NAME at any depth
 * (`*.cmd` reaches `tools/sandbox/sandbox-verify.cmd`), and a pattern with one is anchored at the repository root. The
 * bare `*` that declares the whole tree is therefore `^(?:[^/]+/)*[^/]*$`, not one directory's worth.
 */
export function patternMatches(pattern, path) {
  const body = globBody(pattern);
  return new RegExp(pattern.includes("/") ? `^${body}$` : `^(?:[^/]+/)*${body}$`, "u").test(path);
}

/**
 * One attribute token as the assignment it makes, or `null` for an attribute this gate does not read.
 *
 * Only `text` and `eol` decide whether a path is normalised and to what; `diff`, `merge` and the `linguist-*` family say
 * how git COMPARES a file, which is a different question from the bytes it writes. `binary` is the macro git defines as
 * `-diff -merge -text`, and it is read as the `-text` it carries: a `.dll` is not a text file whose line endings can be
 * wrong.
 */
function attributeAssignment(token) {
  if (token === "binary" || token === "-text") return { name: "text", value: "unset" };
  if (token === "text") return { name: "text", value: "set" };
  if (token === "text=auto") return { name: "text", value: "auto" };
  if (token === "!text") return { name: "text", value: null };
  if (token === "eol=lf") return { name: "eol", value: LF };
  if (token === "eol=crlf") return { name: "eol", value: CRLF };
  if (token === "-eol" || token === "!eol") return { name: "eol", value: null };
  return null;
}

/**
 * The rules `.gitattributes` declares, in file order, each with the line it was read from.
 *
 * The LINE is kept because a finding has to name the declaration rather than the file: `declared_by:*.cmd text eol=crlf`
 * is the reason the rule exists, and `declared_by:* text=auto eol=lf` is the rule that was broken.
 */
export function parseAttributeRules(text) {
  const rules = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index].endsWith("\r") ? lines[index].slice(0, -1) : lines[index]).trim();
    if (line === "" || line.startsWith("#")) continue;
    const [pattern, ...tokens] = line.split(/\s+/u);
    if (pattern === undefined) continue;
    const assignments = [];
    for (const token of tokens) {
      const assignment = attributeAssignment(token);
      if (assignment !== null) assignments.push(assignment);
    }
    rules.push({ pattern, line, number: index + 1, assignments });
  }
  return rules;
}

/** The declaration that reaches one path: last matching rule wins, per attribute, as git resolves it. */
export function resolveDeclaration(rules, path) {
  const state = { text: null, eol: null, eolDeclaredBy: null };
  for (const rule of rules) {
    if (!patternMatches(rule.pattern, path)) continue;
    for (const assignment of rule.assignments) {
      if (assignment.name === "text") {
        state.text = assignment.value;
        continue;
      }
      state.eol = assignment.value;
      // The line a finding quotes is the one that declared the eol the file is judged by, and nothing when the last
      // matching rule unset it.
      state.eolDeclaredBy = assignment.value === null ? null : rule.line;
    }
  }
  return state;
}

/** Which population a path is in: the two the declaration names, or none when git does not normalise it at all. */
export function populationOf(declaration) {
  if (declaration.text === "unset") return NOT_NORMALIZED;
  if (declaration.eol === LF) return LF;
  if (declaration.eol === CRLF) return CRLF;
  return NOT_NORMALIZED;
}

/** `git ls-files` and friends from one checkout: the index's own file list is the population this gate checks. */
function gitFiles(arguments_, cwd) {
  return execFileSync("git", arguments_, { cwd, encoding: "utf8", maxBuffer: 1 << 26, windowsHide: true });
}

const messageOf = (error) => (error instanceof Error ? error.message.split("\n")[0] : String(error));

/** The checkout this gate file lives in, as git names it: the same git that will list the files inside it. */
function checkoutOfGate(git) {
  return git(["rev-parse", "--show-toplevel"], GATE_DIRECTORY).trim();
}

/** The census every reading carries, so a report's numbers always partition the same way. */
const emptyCensus = () => ({
  files: 0,
  examined: 0,
  inLf: 0,
  inCrlf: 0,
  skippedBinary: 0,
  skippedDirectory: 0,
  skippedMissing: 0,
});

/**
 * The whole reading: the declaration, the population it describes, and the bytes of every file in it.
 *
 * `root` defaults to the checkout this gate file lives in, discovered through git; `--root` names another one and the
 * falsifier passes its own `git init` fixture. `git` and `readFile` are injectable for that fixture; the exports above
 * are the parts a reader tests on their own.
 */
export function checkWorktreeLineEndings({ root = null, git = gitFiles, readFile = readFileSync } = {}) {
  const census = emptyCensus();
  const blocked = (code, detail) => ({ status: "blocked", code, detail, ...census, findings: [] });

  let checkout = root;
  if (checkout === null) {
    try {
      checkout = checkoutOfGate(git);
    } catch (error) {
      // Outside a worktree there is no population: git naming no checkout is not a tree whose bytes are clean.
      return blocked("checkout_unreadable", `git rev-parse --show-toplevel: ${messageOf(error)}`);
    }
  }

  let attributeText;
  try {
    attributeText = readFile(join(checkout, ATTRIBUTE_FILE)).toString("utf8");
  } catch (error) {
    return blocked("gitattributes_unreadable", `${ATTRIBUTE_FILE}: ${messageOf(error)}`);
  }
  const rules = parseAttributeRules(attributeText);
  const declaresLf = rules.some((rule) =>
    rule.assignments.some((assignment) => assignment.name === "eol" && assignment.value === LF),
  );
  if (!declaresLf)
    return blocked(
      "no_eol_lf_rule",
      `${ATTRIBUTE_FILE} declares no \`eol=lf\` rule, so no file is in the population this gate checks`,
    );

  let listing;
  try {
    listing = git(["ls-files", "-z"], checkout);
  } catch (error) {
    // The listing is the population: a git that cannot answer is not a tree whose bytes are clean.
    return blocked("listing_unreadable", `git ls-files: ${messageOf(error)}`);
  }
  const paths = listing.split("\0").filter((path) => path !== "");
  census.files = paths.length;
  if (paths.length === 0) return blocked("listing_empty", `git ls-files named no file under ${checkout}`);

  const findings = [];
  for (const path of paths) {
    const declaration = resolveDeclaration(rules, path);
    const population = populationOf(declaration);
    if (population === NOT_NORMALIZED) continue;
    let bytes;
    try {
      bytes = readFile(join(checkout, path));
    } catch (error) {
      // A gitlink (a submodule) is a directory in the worktree, and a path the index carries that the worktree has not
      // got holds no line ending either. Both are outside the population and both are counted, so the census holds the
      // same number of files the listing named instead of one fewer per skip.
      if (error instanceof Error && error.code === "EISDIR") census.skippedDirectory += 1;
      else census.skippedMissing += 1;
      continue;
    }
    census.examined += 1;
    if (bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
      census.skippedBinary += 1;
      continue;
    }
    if (population === LF) census.inLf += 1;
    else census.inCrlf += 1;
    const pairs = countCrlfPairs(bytes);
    const declared = declaration.eolDeclaredBy ?? "(no rule declares an eol)";
    if (population === LF && pairs > 0) findings.push({ code: CRLF_FOUND, path, pairs, declared });
    if (population === CRLF && pairs === 0) findings.push({ code: LF_WHERE_CRLF_DECLARED, path, pairs, declared });
  }

  if (census.examined === 0)
    return blocked("no_file_in_population", `none of the ${census.files} tracked file(s) is normalised text`);
  if (census.inLf === 0)
    return blocked(
      "no_lf_population",
      `every normalised file is a \`eol=crlf\` exemption, so the \`eol=lf\` half is empty`,
    );
  return { status: findings.length === 0 ? "passed" : "failed", code: null, detail: null, ...census, findings };
}

/** One finding as the line a reader and a parser both use: the file, the count, and the declaration that was broken. */
export function describeFinding(finding) {
  return `${finding.code}:${finding.path}:${finding.pairs}:declared_by:${finding.declared}`;
}

/** The report's per-rule outcomes, so a red run names which of the three rules produced it. */
function checkOutcomes(report) {
  const state = (code) => {
    if (report.status === "blocked") return "blocked";
    return report.findings.some((finding) => finding.code === code) ? "failed" : "passed";
  };
  return [
    {
      id: CHECKS.population,
      status: report.status === "blocked" ? "blocked" : "passed",
      detail: `${report.inLf} file(s) declared \`eol=lf\`, ${report.inCrlf} declared \`eol=crlf\``,
    },
    {
      id: CHECKS.lf,
      status: state(CRLF_FOUND),
      detail: `${report.findings.filter((f) => f.code === CRLF_FOUND).length} file(s) hold CRLF`,
    },
    {
      id: CHECKS.crlf,
      status: state(LF_WHERE_CRLF_DECLARED),
      detail: `${report.findings.filter((f) => f.code === LF_WHERE_CRLF_DECLARED).length} exemption(s) hold no CRLF`,
    },
  ];
}

/** The lines a run prints: the census, why it blocked when it did, and the self-verification report last. */
export function renderReport(report) {
  const lines = [
    `examined ${report.examined} file(s) · findings ${report.findings.length} · in the eol=lf population ` +
      `${report.inLf} · eol=crlf exemptions ${report.inCrlf} · skipped binary ${report.skippedBinary} · ` +
      `skipped gitlink ${report.skippedDirectory} · skipped missing ${report.skippedMissing} · tracked ${report.files}`,
  ];
  if (report.status === "blocked") lines.push(`worktree_line_endings_blocked:${report.code}: ${report.detail}`);
  lines.push(
    JSON.stringify({
      gate: "worktree_line_endings",
      status: report.status,
      examined: report.examined,
      files: report.files,
      inLf: report.inLf,
      inCrlf: report.inCrlf,
      skippedBinary: report.skippedBinary,
      skippedDirectory: report.skippedDirectory,
      skippedMissing: report.skippedMissing,
      findings: report.findings.length,
      ...(report.code === null ? {} : { code: report.code }),
      checks: checkOutcomes(report),
    }),
  );
  return lines;
}

/** The findings as the lines stderr carries, so stdout stays the census and the report. */
export function renderFindings(report) {
  return report.findings.map((finding) => `✖ ${describeFinding(finding)}`);
}

/** The CLI: `--root <dir>` reads another checkout, and its absence leaves the discovery to git. */
export function main(argv) {
  const rootIndex = argv.indexOf("--root");
  const explicitRoot = rootIndex === -1 ? null : (argv[rootIndex + 1] ?? null);
  const report = checkWorktreeLineEndings({ root: explicitRoot });
  const lines = renderReport(report);
  const visible = argv.includes("--json") ? lines.slice(-1) : lines;
  for (const line of visible) process.stdout.write(`${line}\n`);
  for (const line of renderFindings(report)) process.stderr.write(`${line}\n`);
  return EXIT[report.status];
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url)
  process.exitCode = main(process.argv.slice(2));
