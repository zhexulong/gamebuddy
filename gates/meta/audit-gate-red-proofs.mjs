#!/usr/bin/env node
/**
 * Guard: a declared quality gate must show a red proof - a falsifier, not a promise.
 *
 * WHY (measured 2026-11-01)
 *
 * Three gates were wrong at once and none of them said so. `problem-code.13` was red before the session
 * started and nobody noticed, because its regex needed two identifiers on one line and prettier folded
 * them across three: a gate that cannot run is indistinguishable from a gate that passes.
 * `affordance-action-agreement` carried a "radar escape" branch true for all seven action kinds, so one
 * of its assertions had never distinguished anything. And `check-live-run-verdict-guards.mjs` exists
 * only because "a gate whose default on missing evidence is PASS" keeps recurring.
 *
 * The tree's existing answer to the same question is `tools/lib/harness-conformance.mjs`'s
 * `checkGateFalsifiers`, and it does not hold. Measured here: (1) its population is a `tools/check-*.mjs`
 * directory scan, so a gate declared in `package.json` outside `tools/` is invisible to it; (2) it
 * accepts a gate on the strength of a hand-maintained `GATES_WITHOUT_FALSIFIER` reason whose claim
 * ("falsifier in its test") it never resolves, so an entry can outlive the test it names; (3) it is red
 * at HEAD - four gate files have neither a printed report nor an entry - and no job runs its test file,
 * so the gap survived. A meta-gate cannot fail where nobody looks.
 *
 * THE POPULATION is the union `tools/lib/gate-population.mjs` derives once for this audit AND for
 * `tools/lib/harness-conformance.mjs`, so the two tools cannot disagree about how many gates there are:
 *   A. every `package.json` script named like a gate (`audit:` / `check:` / `test:`), with the files its
 *      command runs as that gate's entry points;
 *   B. every `tools/check-*.mjs` file no script names - today 16 of them, which is the half check 5 of
 *      the harness-conformance suite cannot see.
 * The two halves overlap by construction and are merged on the entry file, so a gate has one record. The
 * conformance suite reads the same derivation and judges only the members whose default run it can execute;
 * it prints the bucket it excluded and why, and the census line is built from these numbers.
 *
 * THE POPULATION IS THE INDEX (`tools/lib/indexed-sources.mjs`), because a gate that is not in the index
 * cannot be run by CI and therefore cannot be proven or owed anything yet. Measured 2026-11-12: an untracked
 * `tools/check-source-shape-readers.mjs` from another lane was counted as a proven gate here and as an
 * undeclared one there, so the census went red for every lane over a file no commit contained. It is now
 * dropped from the population and published by name as `untracked_not_counted N: <paths>`. The restriction
 * is about which gate is judged, never about how its claim is parsed: a gate that IS in the index has its
 * markers read exactly as before, and one whose marker cannot be read still fails the run.
 *
 * THE QUESTION, per gate: has this gate been shown to fail on a real injected violation? The answer is a
 * `red-proof:` marker in a comment line of a file the gate owns - its entry file or its falsifier suite -
 * naming the kind of falsifier and the violation it injects:
 *
 *   red-proof: <kind> <the violation injected -> the finding or exit the gate produced> (where it lives)
 *
 * with `<kind>` one of `inject`, `history` (a real shipped defect replayed), `fixture` (a known-rejected
 * input) or `self-check` (the gate exercises its own rules on violating samples). A marker is read from
 * COMMENT LINES ONLY, so a gate cannot satisfy itself with the regex it uses to find markers; the path a
 * marker names must resolve to a file (the paragraph below says how); a kind outside that set is reported
 * rather than skipped.
 *
 * THE PATH IS RESOLVED BY NAME, because a path is a position and a position moves. Measured 2026-11-23:
 * `676127db` moved the gate scripts from `tools/` into `gates/` and the markers went on naming
 * `tools/audit-*.test.mjs`, so 126 claims that pointed at a file two directories away read as
 * `pointer_missing` - `unreadable 3` became `unreadable 130` with not one falsifier changed. A cited path
 * is therefore resolved by its BASENAME over the paths the index carries (`repositoryFiles`), and the path
 * itself only first: a name one file carries is that file and the proof holds (each pointer's `resolved` or
 * `moved` status is in `--json`); a name two files carry is `pointer_ambiguous` naming both, because a
 * reading that can only be a guess says so instead of picking the nearer one; and only a name nothing
 * carries is `pointer_missing`, which is what a claim pointing at nothing looks like.
 *
 * THE FIFTH KIND, `external`, is for a gate whose rule lives in another program - `dotnet test`,
 * `pnpm knip`, `depcruise --config ...`, a project runner - and behind a mount this repository does not
 * carry. Such a gate cannot be turned red by any file here, so the honest record is the runner plus the
 * failure that runner produces, in one comment line:
 *
 *   `red-proof: external <runner command> — <how it fails>`
 *
 * Two rules make that label a claim rather than a silencer. The command must be the one the repository
 * actually invokes - it is matched against every `package.json` script and every workflow, and a command
 * found nowhere there is `external_runner_not_invoked:<gate>:<command>` and fails the run. The `<how it
 * fails>` clause must be present, or the marker is unreadable like any other malformed claim. And the
 * label is only written after the failure was seen once: break the thing the runner checks, run the
 * runner, watch it exit non-zero. An external gate leaves the population that owes an in-repo proof, so
 * its baseline entry is stale and must go - the ratchet tightens in this direction too.
 *
 * THE BASELINE, and why this gate is not simply red. Measured at this commit, of 220 declared gates: 11
 * carry a red proof and 209 do not - two of those are aggregates whose members are unproven, and 6 cannot
 * be assessed at all (their commands run `pnpm`, `dotnet` or `depcruise` over a project or a directory, so
 * no single file in this repo holds their rules). Writing 209 plausible falsifiers would manufacture the
 * exact illusion this gate exists to remove, so the reading is published instead of invented:
 * `tools/gate-red-proof-baseline.json` records those 209 gates. The ratchet over that recording is what
 * the gate enforces -
 *
 *   * a declared gate that is unproven and NOT in the baseline is a finding (a new gap cannot arrive
 *     quietly, which is the whole failure being prevented);
 *   * a baseline entry that is proven now, or whose gate no longer exists, is a finding (the baseline
 *     only tightens: add a proof, delete the entry);
 *   * a marker that cannot be read - wrong kind, a pointer to a file nothing carries, or a pointer whose
 *     basename two files carry - is a finding regardless of the baseline, because a claim nobody can read
 *     is a claim nobody can check.
 *
 * The baseline is a record of measured debt, not a claim that the debt is acceptable: every run prints
 * the proven set, the gap count and the totals, and `--gaps` prints every gate still owing a proof.
 * The same shape as `tools/scripts/check-format-ratchet.mjs`, for the same reason.
 *
 * THE FIFTH QUESTION: is the proof CODE, or is it a sentence? Measured 2026-11-14: of 373 gates carrying a
 * readable marker, 79 described an injection nothing performs - the comment said "dropping the guard ->
 * `finding_code`" and the suite it pointed at never contained `finding_code`, or there was no falsifier suite to point
 * at all. The ledger could not tell, because a marker was read from a comment and a comment is prose by construction.
 * This section makes the claim executable:
 *
 *   * the falsifier suite (the marker's `*.test.*` / `*.mutation.*` pointer, or a suite sitting beside the entry)
 *     must contain, IN ITS OWN CODE - comment lines are stripped first, or a marker would satisfy itself - either
 *     the failure the claim names after its arrow (a backticked fragment or a finding code), or a finding code the
 *     gate's own source graph emits. When it contains neither, the injection was performed by hand once and the
 *     comment is a story: `red_proof_debt_undeclared:<gate>`, carrying the claim.
 *   * a gate with no falsifier suite at all is `no_suite`, and it is the same finding - an artifact nothing can run.
 *   * a proof whose suite no script and no workflow runs is `red_proof_nothing_runs:<gate>:<pointer>`. That used to
 *     be a row printed beside the verdict and counted on a line; it is a finding now, because a gate nothing
 *     executes is not a gate and the reader has to see which one.
 *
 * WHAT THIS IS NOT: an execution of the suite. It is a static reading of two files - the gate's graph and the
 * suite's code - so a suite that asserts the right code with a stub beside it still reads as executable. `--run`
 * executes the suites this reading trusts; the reading is what decides which those are.
 *
 * THE POPULATION A COMMAND NAMES IS A MEMBER SET. Measured 2026-12-08: two CI-reachable scripts name a population
 * instead of files - `bun test tools/lib` and `pnpm --filter @gamebuddy/game-action-program test` - and the derivation
 * above reads literal paths, so both read `unassessed` ("runs no file in this repository") over scripts that run 84 and
 * 5 suites. A command nothing else can be read from is now resolved through the coverage gate's own authorities rather
 * than a second walk of the tree: `tokenCoversFile` for the path, glob or directory a token spells, `workspacePackages` for
 * the package a delegation names - so a nested workspace such as `vendor/magic-context`, deliberately outside this one, is not
 * followed in. Its members are the files it runs, each carrying a proof when the file states one itself; a population the
 * members all prove makes the runner proven by inheritance, a member that states none is named in the finding rather than
 * averaged away, and a command whose population expands to NO file stays `unassessed`, because an empty expansion is not a
 * reading.
 *
 * THE PROOF IS PRODUCED, NOT DESCRIBED. A proof that IS an execution - a `*.mutation.mjs` suite that overwrites the rule
 * the gate enforces, runs the falsifier, watches it go red and restores the file - is the strongest claim in this tree and
 * it is executed the way the repository invokes it (`node <suite>`, the same argv as its `package.json` script). Measured
 * 2026-12-07: three gates carried a mutation suite and `--run` ran only `*.test.mjs`, so nothing in this job ever produced
 * them. The run now prints what it produced (`red_proof_mutation examined …`), and covers the population whose claim IS
 * executable: a mutation suite that leaves its gate green is `red_proof_mutation_survived`, one that says it measured
 * nothing is `red_proof_mutation_not_measured` (a suite that skips every case proves nothing), and a gate whose claim is
 * executable while no suite of its own was executed is `red_proof_run_not_covered`, naming the gate - coverage is a
 * property of the run, and "the suite exists" is not "the suite ran". A run that executed nothing at all is
 * `red_proof_run_population_empty`, because a zero population that agrees with itself is the shape this file exists to
 * refuse. Every one of those is offline: the suites spawn `node` in this repository and touch no socket and no game.
 *
 * THE DEBT IS RECORDED, NOT ERASED. Writing 79 real injections would manufacture the illusion in the other
 * direction, so the measured set goes into `tools/gate-red-proof-execution-baseline.json` - one array of prose gates,
 * one of unexecuted proof files - and the ratchet over it only shrinks: a gate not recorded is a finding, and a
 * recorded gate whose proof becomes executable (or whose file a runner starts running) has a stale entry that must
 * go. The same discipline as the marker baseline above, for the same reason.
 *
 * THE DEBT IS DECLARED BY THE GATE THAT OWES IT. Measured 2026-11-23: 81 gates carried a prose proof and the ledger held
 * 72 of them as bare ids - a row says a debt exists and nothing about what would pay it, so every row would expire only
 * when the last one did. A gate that owes a falsifier now states the reason and the condition in its own file, the shape
 * `tools/source-reading-baseline.json` already uses, and the ledger keeps only the gates nobody has stated it for:
 *
 *   // red-proof-debt: why this gate has no falsifier of its own
 *   // red-proof-expiry: when the case that would write the violation arrives
 *
 * Four ways that declaration fails: `red_proof_debt_undeclared` (owes a falsifier, states nothing and holds no row -
 * the population nobody answered for), `red_proof_debt_reason_missing` (the pair is there and is not a claim a reviewer
 * can act on: a reason under the floor, or an expiry carrying neither a date nor a `when …` clause),
 * `red_proof_debt_expired` (the date it names is before today, so the review it asks for never happened) and
 * `red_proof_debt_row_stale` (the record outlived the debt: a row whose gate declares the pair now, or a pair on a gate
 * that owes no falsifier any more). The census is printed on every run and a zero population is a finding, because a
 * reading with nothing in it agrees with itself.
 *
 * Usage:
 *   node gates/meta/audit-gate-red-proofs.mjs              # the ratchet; exit 1 on a new or stale entry
 *   node gates/meta/audit-gate-red-proofs.mjs --gaps       # every gate that still owes a red proof
 *   node gates/meta/audit-gate-red-proofs.mjs --json       # every gate's record, with its proofs
 *   node gates/meta/audit-gate-red-proofs.mjs --run        # also execute the declared falsifier suites
 *   node gates/meta/audit-gate-red-proofs.mjs --update     # re-record the baseline, in its own commit
 *   node gates/meta/audit-gate-red-proofs.mjs --update-execution # re-record the prose ledger only
 *   node gates/meta/audit-gate-red-proofs.mjs --update-execution --record-unexecuted # ...and the unrun proof files
 *   node gates/meta/audit-gate-red-proofs.mjs --root <dir> # the gate's own fixture
 *
 * red-proof: inject  a gate whose proof is a mutation suite that survives its own rewrite, and a gate whose claim is
 *                    executable while its suite is not on disk -> `red_proof_mutation_survived` and
 *                    `red_proof_run_not_covered` name each gate, while the mutation suite that goes red stays clean
 *                    (gates/meta/audit-gate-red-proofs.test.mjs)
 *
 * red-proof: inject  deleting a gate's marker in a synthetic tree -> `no_red_proof` names that gate, its
 *                    aggregate, and `baseline_entry_stale` for the entry the proof had closed
 *                    (gates/meta/audit-gate-red-proofs.test.mjs)
 *
 * red-proof: inject  a suite reduced to asserting its own joined string instead of the gate's code ->
 *                    `red_proof_debt_undeclared:check:b` names the claim, while the suite that imports the gate and
 *                    asserts `fixture_lane_missing_required_action` stays executable
 *                    (gates/meta/audit-gate-red-proofs.test.mjs)
 *
 * red-proof: inject  a gate whose proof is prose and whose file states no debt -> `red_proof_debt_undeclared` names
 *                    it; the same gate with a `// red-proof-debt:` reason under the floor, or with an expiry date
 *                    before today, reads `red_proof_debt_reason_missing` and `red_proof_debt_expired`; and the pair
 *                    left on a gate whose proof became executable reads `red_proof_debt_row_stale`
 *                    (gates/meta/audit-gate-red-proofs.test.mjs)
 *
 * red-proof: inject  a `test:` script whose command spells a glob or hands a directory to one runner instead of files,
 *                    and one that delegates to a workspace package whose script spells the population -> the runner
 *                    reads `unproven_via_members`, naming the member that states no proof; a member that states one
 *                    makes it proven, and a population that expands to no file stays `unassessed`
 *                    (gates/meta/audit-gate-red-proofs.test.mjs)
 */

export const gateDeclaration = {
  id: "audit-gate-red-proofs",
  domain: "meta",
  tier: "l2",
  kind: "ratchet",
};

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { POPULATION_FIELDS, populationFieldPattern } from "../../tools/lib/assert-non-vacuous.mjs";
import { describeUntracked, indexedGatePopulation, repositoryFiles } from "../../tools/lib/indexed-sources.mjs";
import { reachableScripts, tokenCoversFile, workspacePackages } from "./check-maintained-test-coverage.mjs";
import {
  describeRedProofDebtCensus,
  judgeRedProofDebt,
  parseRedProofDebtDeclaration,
  statesRedProofDebt,
} from "../../tools/lib/red-proof-debt.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASELINE_PATH = "tools/gate-red-proof-baseline.json";

/** `red-proof: <kind> <claim>`; the claim may continue on the following comment lines. */
const RED_PROOF = /red-proof:\s*([A-Za-z][A-Za-z-]*)\s+([\s\S]{12,})/u;
/** The kinds that prove a gate can fail by showing this repository's own falsifier fail. */
const PROOF_KINDS = new Set(["inject", "history", "fixture", "self-check"]);
/** The kind for a gate whose rule lives in another program: it is falsified by that program, not by a file here. */
const EXTERNAL_KIND = "external";
/** Every kind a marker may carry; one outside this set is reported rather than skipped. */
const KINDS = new Set([...PROOF_KINDS, EXTERNAL_KIND]);
/** An `external` claim's two halves: the runner command, and the failure that runner is expected to produce. */
const EXTERNAL_CLAIM = /^([\s\S]+?)\s+[—–]\s+([\s\S]+)$/u;
/** A repo-relative path inside a claim that must resolve. Longest extension first, or `x.json` resolves to `x.js`. */
const POINTER =
  /(?:gates|tools|host|dialogue-web|integrations|scripts|desktop|vendor|\.github|packages)\/[\w./-]+\.(?:json|mjs|cjs|tsx|yml|ps1|cs|js|ts|py)/gu;
/** A finding code per unreadable status, so the status and the code a reader sees cannot drift apart. */
const UNREADABLE_CODE = Object.freeze({
  malformed: "red_proof_kind_unknown",
  pointer_missing: "red_proof_pointer_missing",
  pointer_ambiguous: "red_proof_pointer_ambiguous",
});
/** A marker is prose: read from a comment line only. */
const COMMENT_LINE = /^\s*(?:\/\/|\*|\/\*|#|--)/u;
/** A marker's claim may continue this many comment lines below its anchor. */
const MARKER_WINDOW = 3;
/** A script whose command names another gate script is an aggregate: it inherits, it has no rule of its own. */
const MEMBER_SCRIPT = /(?:^|[\s"'&|]+)((?:audit|check|test):[\w:-]+)/gu;
/**
 * A command that hands the paths to another package: `pnpm --filter <package> <script>` or
 * `pnpm --dir <directory> [run] <script>`. The files it runs are spelled in that package's own manifest, so a reader of
 * the root one sees a command that names no file at all.
 */
const DELEGATION = /--filter\s+([\w@/.-]+)\s+(?:run\s+)?([\w:.-]+)|--dir\s+([\w@/.-]+)\s+(?:run\s+)?([\w:.-]+)/gu;
/**
 * A gate that prints a self-verification report: a JSON object carrying the gate's own id.
 *
 * The next two patterns are a STATIC reading of the gate's source, which is the only reading this audit can make of
 * 300 gates without running them. They answer one question - could a zero population in this gate be seen? - and say
 * so in the census line, so the number is never mistaken for an execution.
 */
const REPORT_LITERAL = /JSON\.stringify\(\{[^}]*\bgate\b|\bgate["']?\s*:\s*["'`]/u;
/** The population fields `tools/lib/assert-non-vacuous.mjs` reads: name none of them and a zero is invisible. */
const POPULATION_FIELD = populationFieldPattern();
/** A falsifier suite: the only kind of file whose content can perform an injection. */
const SUITE_FILE = /\.(?:test|mutation)\.(?:mjs|ts|tsx|cjs)$/u;
/** A finding code: two or more snake_case segments, which is the shape every gate in this tree prints. */
const FINDING_CODE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/gu;
/** A marker's claim is `<violation> -> <what the gate then said>`; the second half is the half that must be code. */
const CLAIM_ARROW = /\s*(?:-{1,2}>|→)\s*/u;
/**
 * A mutation suite: it overwrites a real file, runs the proof and restores it. The one suite kind that PRODUCES the
 * injection instead of asserting a fixture, so it is executed with the argv its own script declares.
 */
const MUTATION_SUITE = /\.mutation\.(?:mjs|ts)$/u;
/** The suites a run can execute: `node --test` suites, and the mutation scripts that run their own children. */
const RUNNABLE_SUITE = /\.(?:test|mutation)\.(?:mjs|ts)$/u;
/** The exit a runner uses for `I measured nothing`: a mutation suite skipping every case is not a caught mutation. */
const NOT_MEASURED_STATUS = 2;
/** The name a run-level finding carries: it is about what the run produced, so no single gate file owns it. */
const RUN_POPULATION = "red-proof-run";
/** A relative import, so a gate's rule can be followed out of its entry file into `tools/lib/`. */
const RELATIVE_IMPORT = /(?:from\s+|import\(\s*)["'](\.{1,2}\/[^"']+)["']/gu;
/** The recorded set of proofs measured as prose, and of proof files nothing runs. */
const EXECUTION_BASELINE_PATH = "tools/gate-red-proof-execution-baseline.json";
/** The name a census-level finding carries: it is about the population, so no single gate owns it. */
const DEBT_POPULATION = "red-proof-debt";

/** A file's lines with its commentary removed: a claim written in a comment cannot be the code that performs it. */
const withoutCommentary = (text) =>
  text
    .split("\n")
    .filter((line) => !COMMENT_LINE.test(line))
    .join("\n");
/** Whitespace collapsed, so a sentence the suite splits across lines is still one token to compare. */
const oneLine = (text) => text.replace(/\s+/gu, " ");
const findingCodes = (text) => new Set([...text.matchAll(FINDING_CODE)].map((match) => match[0]));

const stripDecoration = (line) => line.replace(/^\s*(?:\/\*\*?|\*|\/\/|#|--)\s?/u, "").trim();

const read = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/** Whether a repository path is a file: the index also carries a submodule as one path, which is a directory here. */
const isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * Every file the repository carries, keyed by the name a claim cites rather than by the path it held at the time.
 *
 * A path the index carries and the worktree no longer has is left out: a claim resolved to it would be resolved to a
 * file nobody can open, which is the claim pointing at nothing with an extra step.
 */
function filesByName({ root, carried }) {
  const byName = new Map();
  for (const file of carried) {
    if (!existsSync(join(root, file))) continue;
    const name = basename(file);
    const carriers = byName.get(name);
    if (carriers === undefined) byName.set(name, [file]);
    else carriers.push(file);
  }
  return byName;
}

/** The top-level directories the name lookup covered, so a `pointer_missing` can say where it looked. */
function searchedDirectories(carried) {
  return [...new Set(carried.map((file) => (file.includes("/") ? file.slice(0, file.indexOf("/")) : "./")))].sort();
}

/**
 * A cited path resolved to the file it names: by name, because a path is a position and a position moves.
 *
 * `resolved` is the path as written; `moved` is the one file whose basename the claim cites; `ambiguous` is two or more
 * files carrying it, with the candidates named so the next reader does not have to guess which the claim meant; and
 * `missing` is a name nothing in the repository carries, reported with the directories the lookup covered.
 */
export function resolvePointer({ root, pointer, filesByName: byName, searched }) {
  if (existsSync(join(root, pointer))) return { pointer, status: "resolved", file: pointer };
  const name = basename(pointer);
  const carriers = byName.get(name) ?? [];
  if (carriers.length === 1) return { pointer, status: "moved", file: carriers[0], name };
  if (carriers.length > 1) return { pointer, status: "ambiguous", name, candidates: carriers };
  return { pointer, status: "missing", name, searched };
}

/** Every `red-proof:` marker in the comment lines of one file. */
export function readRedProofMarkers({ root, file }) {
  const text = read(join(root, file));
  if (text === null) return [];
  const lines = text.split("\n");
  const markers = [];
  // A marker is an ANCHOR line (`red-proof:` on it) plus its continuation lines; a continuation line is
  // never a second marker, or one claim would be counted twice with its tail truncated.
  let consumedUntil = -1;
  lines.forEach((line, index) => {
    if (index <= consumedUntil || !COMMENT_LINE.test(line)) return;
    // An anchor is the keyword followed by a word-shaped kind. Prose that names the keyword - this file's own
    // documentation, including the `<kind>` template line - is documentation, not a claim, so it is skipped;
    // a wrong kind such as `vibes` is word-shaped and is reported below rather than skipped.
    if (!/^red-proof:\s+[A-Za-z][A-Za-z-]*\s/u.test(stripDecoration(line))) return;
    const window = [];
    for (let cursor = index; cursor < Math.min(index + MARKER_WINDOW, lines.length); cursor += 1) {
      if (!COMMENT_LINE.test(lines[cursor])) break;
      window.push(lines[cursor]);
    }
    consumedUntil = index + window.length - 1;
    // Decoration is stripped per line and the lines are joined with a space, so a path a continuation
    // line names stays one token for the pointer check.
    const claim = window.map(stripDecoration).join(" ").trim();
    const match = RED_PROOF.exec(claim);
    if (match === null) {
      markers.push({ file, line: index + 1, kind: null, claim: line.trim(), valid: false });
      return;
    }
    markers.push({ file, line: index + 1, kind: match[1].toLowerCase(), claim: match[2].trim(), valid: true });
  });
  return markers;
}

/**
 * The markers a gate declares in `package.json`'s `gateRedProofs` map, keyed by gate id.
 *
 * A gate whose command runs a project (`dotnet test ...`, `pnpm knip && pnpm knip:production`, a workspace filter)
 * names no file in this repository, so it has no file to carry a comment marker and could never be recorded at all.
 * The declaration lives beside the command that defines it - in the same file, one string per gate - and is parsed by
 * the same rules as a comment marker:
 *
 *   "gateRedProofs": { "check:knip": "external pnpm knip && pnpm knip:production - an unused export fails the run" }
 */
export function declaredRedProofMarkers(root) {
  const parsed = JSON.parse(read(join(root, "package.json")) ?? "{}");
  return new Map(
    Object.entries(parsed.gateRedProofs ?? {}).map(([gate, text]) => [gate, { file: "package.json", text }]),
  );
}

/** One declaration as a marker: same keyword, same kinds, same claim - read from data instead of a comment line. */
function declarationMarker(declaration) {
  if (declaration === undefined) return null;
  const match = RED_PROOF.exec(`red-proof: ${declaration.text}`);
  if (match === null)
    return { file: "package.json (gateRedProofs)", line: 0, kind: null, claim: declaration.text, valid: false };
  return {
    file: "package.json (gateRedProofs)",
    line: 0,
    kind: match[1].toLowerCase(),
    claim: match[2].trim(),
    valid: true,
  };
}

/** The falsifier files that sit beside a gate, whether or not the gate declares them. */
/**
 * Whether a file is a GATE's falsifier: a gate script of the same stem is in the audit's own population, which is the rule
 * `siblingFalsifiers` draws. A library unit test that sits beside its own module (`tools/lib/x.test.mjs` beside
 * `tools/lib/x.mjs`) is NOT a gate falsifier and owes no gate proof - measured: a per-file neighbour check called all 84
 * of `tools/lib`'s suites gate falsifiers.
 */
function isGateFalsifier(root, file, gateEntryFiles) {
  // A gate falsifier is a suite that sits beside a GATE SCRIPT - the same stem with a code extension - in a gate directory.
  // Both halves are needed. The stem alone calls `tools/lib/x.test.mjs` a gate falsifier of its own module (measured: all 84
  // of `tools/lib`'s suites read as owing a proof), and the population alone cannot answer in a fixture tree, where no gate
  // is indexed. A `gates/` segment anywhere in the path is where this tree keeps its gates, which is what
  // `siblingFalsifiers` already assumes.
  if (!/(?:^|\/)gates\//u.test(file)) return false;
  const stem = file.replace(/\.(?:test|mutation)\.[a-z]+$/u, "");
  return [".mjs", ".ts", ".js"].some(
    (extension) => gateEntryFiles.has(`${stem}${extension}`) || existsSync(join(root, `${stem}${extension}`)),
  );
}

function siblingFalsifiers(root, entryFiles) {
  return entryFiles
    .flatMap((entry) => {
      const stem = entry.replace(/\.[a-z]+$/u, "");
      return [".test.mjs", ".test.ts", ".mutation.mjs"].map((suffix) => `${stem}${suffix}`);
    })
    .filter((candidate) => existsSync(join(root, candidate)));
}

/**
 * Every file the gate's rule lives in: its entry, plus the relative modules it imports, followed transitively.
 *
 * A gate is often a thin CLI over `tools/lib/<rule>.mjs`, and the finding code is emitted by the lib. Reading only the
 * entry file reported `check:scope-references` as a prose proof while its suite asserted `out_of_scope_reference` on
 * every other line - a warning about this reader, not about the proof.
 */
/** The texts a gate's entry reaches, with the entry's OWN text left out when asked. */
export function sourceGraph({ root, entry, without = [] }) {
  const seen = new Set();
  const pending = [entry];
  const texts = [];
  while (pending.length > 0) {
    const file = pending.shift();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    const text = read(join(root, file));
    if (text === null) continue;
    if (!without.includes(file)) texts.push(text);
    for (const match of text.matchAll(RELATIVE_IMPORT)) {
      const target = join(dirname(file), match[1]).replaceAll("\\", "/");
      if (existsSync(join(root, target))) pending.push(target);
    }
  }
  return texts.join("\n");
}

/**
 * The failures a claim says the gate produced: the half after its arrow, as backticked fragments and finding codes.
 *
 * A fragment that is one camelCase identifier (`` `deriveInstruments` ``) names the subject, not the failure, so it is
 * dropped: keeping it made a claim executable on the strength of the function name it mentioned. A fragment holding a
 * `<placeholder>` or an ellipsis is dropped for the same reason - it names a shape, not the text a suite can assert.
 */
export function claimFailures(claim) {
  const halves = claim.split(CLAIM_ARROW);
  const said = halves.length > 1 ? halves.slice(1).join(" ") : claim;
  const fragments = [...[...said.matchAll(/`([^`]+)`/gu)].map((match) => match[1]), ...said.matchAll(FINDING_CODE)].map(
    (entry) => (typeof entry === "string" ? entry : entry[0]),
  );
  return fragments
    .map((fragment) =>
      fragment
        .replace(/^\s*✖\s*/u, "")
        .replace(/[.:,;]+$/u, "")
        .replace(/\s+/gu, " ")
        .trim(),
    )
    .filter(
      (fragment) =>
        fragment.length >= 8 &&
        !fragment.includes("<") &&
        (/\s/u.test(fragment) || /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/u.test(fragment)),
    );
}

/** The falsifier suites a gate's own record points at, whether the marker names them or they sit beside the entry. */
function proofSuites(record) {
  // A C# suite is a suite: `dotnet test` runs `*Tests.cs`, and a claim that names the failure one of them prints is performed
  // by code exactly as a `.test.mjs` claim is. Reading only JS extensions made the two `test:stardew:*` gates - whose proof is
  // a real injected failing fact in `SuiteRedProofTests.cs` - look like prose.
  const isSuite = (file) => SUITE_FILE.test(file) || /Tests?\.cs$/u.test(file);
  return [
    ...new Set(
      [
        ...record.resolutions.flatMap((resolution) => (resolution.file === undefined ? [] : [resolution.file])),
        ...record.owned,
      ].filter((file) => isSuite(file)),
    ),
  ].sort();
}

/**
 * Whether a gate's proof is performed by code, and if not, what is missing.
 *
 * `executable` needs one of two ties between the claim and the suite, and both are read from the suite's CODE lines:
 *   - the failure the claim names after its arrow appears in the suite (`fixture_lane_missing_required_action`);
 *   - a finding code the gate's own graph emits appears in the suite (the `tools/lib/` rule the entry delegates to).
 * A suite that only builds the string it asserts satisfies neither, which is the "toy assertion" this reading exists
 * to refuse. `no_suite` is a third answer, not a fourth: nothing can perform an injection there at all.
 */
function proofExecution({ root, record }) {
  const suites = proofSuites(record);
  const suiteText = suites.map((file) => read(join(root, file)) ?? "").join("\n");
  const suiteCode = oneLine(withoutCommentary(suiteText));
  const asserted = findingCodes(withoutCommentary(suiteText));
  const entry = record.entryFiles[0];
  // A gate that IS its suite has no SEPARATE vocabulary to compare against, but its imports do: the codes such a suite
  // asserts are emitted by the gate it exercises, one hop away. Reading an empty set there was the audit's own defect -
  // 26 gates whose suite already asserts the code their gate prints read as `prose`, which is a verdict saying more than
  // it proves. The entry's own text is excluded so a suite cannot certify itself by quoting its own assertion.
  const vocabulary = findingCodes(
    withoutCommentary(sourceGraph({ root, entry, without: SUITE_FILE.test(entry) ? [entry] : [] })),
  );
  const claims = record.proofs.map((proof) => {
    const named = claimFailures(proof.claim).filter((failure) => suiteCode.includes(failure));
    const shared = [...vocabulary].filter((code) => asserted.has(code));
    return { ...proof, asserted: named[0] ?? shared[0] ?? null, executable: named.length > 0 || shared.length > 0 };
  });
  const verdict = suites.length === 0 ? "no_suite" : "prose";
  return {
    suites,
    claims,
    verdict: verdict === "prose" && claims.some((claim) => claim.executable) ? "executable" : verdict,
  };
}

/** The other gate scripts an aggregate gate runs; it has no rule of its own to prove. */
function memberScripts(id, command, scriptNames) {
  return [...new Set([...command.matchAll(MEMBER_SCRIPT)].map((match) => match[1]))].filter(
    (name) => name !== id && scriptNames.has(name),
  );
}

/**
 * A command that IS a runner over ONE directory: `bun test tools/lib`, `node --test gates/`.
 *
 * The shape is narrow on purpose. `bun test tools/lib` is the form that works through pnpm on Windows - the quoted glob
 * arrives at bun unexpanded, so it searched 74,826 files, found nothing and exited 1 (measured) - and the coverage gate
 * draws the same line for the same reason: a workflow line, or a command with two paths, mentions a directory as an
 * argument, and expanding that made 1,108 files look doubly claimed there.
 */
const DIRECTORY_RUNNER = /^(?:bun test|node --test|vitest run)\s+(\S+)$/u;

/** The one directory a runner command names, or `null` when the command is not that shape. */
function directoryRun(command) {
  const named = DIRECTORY_RUNNER.exec(command.trim());
  if (named === null) return null;
  const directory = named[1]
    .replace(/^["'`]+|["'`]+$/gu, "")
    .replace(/^\.\//u, "")
    .replace(/\/+$/u, "");
  return directory.includes("*") || /\.[a-z]+$/u.test(directory) ? null : directory;
}

/**
 * Every file one command runs when it names a POPULATION instead of naming files.
 *
 * Measured 2026-12-08: `bun test tools/lib` runs 84 suites and `pnpm --filter @gamebuddy/game-action-program test` runs
 * five, and both read `unassessed` - "runs no file in this repository" - because the population derivation reads literal
 * paths, and a directory or a delegation spells none.
 *
 * Both halves are the coverage gate's, imported rather than restated, because both questions already have one answer in this
 * tree: `tokenCoversFile` decides what a command token covers (a path, the glob that expands to it, or - asked
 * explicitly - the files beneath a directory) against the files the INDEX carries, and `workspacePackages` answers which
 * package a delegation names. The second matters as much as the first: `vendor/magic-context` is deliberately outside this
 * workspace, so `pnpm --dir vendor/magic-context run test:protocol` resolves to nothing here and stays unassessed rather than being
 * read through a package this repository does not declare.
 */
function commandMemberFiles({ root, command, base = "", carried, packages, invocations, seen = new Set() }) {
  const files = new Set();
  for (const token of command.split(/[\s"'`]+/u)) {
    // A token without a `/` cannot be a file: `tokenCoversFile` requires one, and the walk over the index is not free.
    if (!token.includes("/")) continue;
    for (const file of carried) if (tokenCoversFile(token, file, base)) files.add(file);
  }
  const directory = directoryRun(command);
  if (directory !== null)
    // A directory handed to a test runner names the SUITES beneath it: this file's own rule for where a proof can live,
    // so a source module beside them is not reported as a member owing one.
    for (const file of carried)
      if (SUITE_FILE.test(file) && tokenCoversFile(`${base}${directory}`, file, "", { directory: true }))
        files.add(file);
  for (const match of [...command.matchAll(DELEGATION)]) {
    const byPackage = match[1] !== undefined;
    const [name, script] = byPackage ? [match[1], match[2]] : [match[3].replace(/\/+$/u, ""), match[4]];
    const pkg = byPackage
      ? packages.find((entry) => entry.name === name)
      : packages.find((entry) => entry.directory === name);
    const invocation = pkg === undefined ? undefined : invocations.get(`${pkg.directory}:${script}`);
    // A cycle is not a reading, and neither is a script this workspace does not declare.
    if (invocation === undefined || seen.has(`${pkg.directory}:${script}`)) continue;
    seen.add(`${pkg.directory}:${script}`);
    const delegated = commandMemberFiles({
      root,
      command: invocation.command,
      base: pkg.directory === "." ? "" : `${pkg.directory}/`,
      carried,
      packages,
      invocations,
      seen,
    });
    for (const file of delegated) files.add(file);
  }
  // A member is a file a suite can be read in. The index carries a submodule as one path too (`vendor/magic-context`), and a
  // directory no glob can open is not a member of anything.
  return [...files].filter((file) => isFile(join(root, file))).sort();
}

/** Every file a declared script or a CI workflow names, so a proof nothing runs is visible. */
function declaredRunnerText(root) {
  const parsed = JSON.parse(read(join(root, "package.json")) ?? "{}");
  const workflows = join(root, ".github", "workflows");
  const workflowText = existsSync(workflows)
    ? readdirSync(workflows)
        .filter((name) => name.endsWith(".yml"))
        .map((name) => read(join(workflows, name)) ?? "")
        .join("\n")
    : "";
  // The two halves are kept apart because they are read differently: a script command can be a runner over one directory,
  // and a workflow line that mentions a folder as an argument is not one.
  return {
    scripts: Object.values(parsed.scripts ?? {}),
    text: `${Object.values(parsed.scripts ?? {}).join("\n")}\n${workflowText}`,
  };
}

/**
 * Whether something this repository runs reads this pointer.
 *
 * A runner names either the FILE (`node --test tools/x.test.mjs`) or the PROJECT DIRECTORY it compiles
 * (`dotnet test integrations/stardew/tests/GameBuddy.Stardew.Core.Tests`), and the second kind runs every C# file
 * beneath it. Matching the file alone reported the falsifiers behind `test:stardew:core` and
 * `test:stardew:integration` as `proven_but_nothing_runs` while `dotnet test` had been compiling them on every run:
 * a warning about the reader, not about the proof. The directory rule stays on the C# project runner rather than on
 * every command that names a directory, because a tool that merely parses a tree (`depcruise ... tools`) is not what
 * the claim `nothing runs this` is about.
 */
function isExecuted(pointer, runnerText, runDirectories, scriptCommands = []) {
  // A token covers the file when it IS the file or a GLOB that expands to it - the rule the coverage gate applies to the same
  // question, imported rather than re-implemented so the two readers cannot disagree about what "a script runs this file"
  // means. Without it a population-naming runner (`bun test "tools/lib/*.test.mjs"`) reads as naming nothing.
  if (runnerText.split(/[\s"'`]+/u).some((token) => tokenCoversFile(token, pointer))) return true;
  // A script that IS a runner over ONE directory names the suites beneath it and spells none of them: `bun test tools/lib`,
  // the form that works through pnpm on Windows. Only the SCRIPT half is asked and only in that shape - the coverage gate
  // measured 1,108 files looking doubly claimed when the workflow branch expanded a directory it merely mentioned.
  if (
    scriptCommands.some((command) => {
      const directory = directoryRun(command);
      return directory !== null && tokenCoversFile(directory, pointer, "", { directory: true });
    })
  )
    return true;
  return runDirectories.some((directory) => pointer.startsWith(`${directory}/`));
}

/** The project directories every `dotnet test`/`dotnet build` command in a runner names. */
function dotnetProjectDirectories(runnerText) {
  return [...runnerText.matchAll(/dotnet\s+(?:test|build)\s+([\w./-]+)/gu)]
    .map((match) => match[1].replace(/\/+$/u, ""))
    .map((project) => (project.endsWith(".csproj") ? project.slice(0, project.lastIndexOf("/")) : project));
}

/**
 * The directories whose tests a package runner compiles: `pnpm --filter @gamebuddy/companion-host test` runs every test
 * file under `host/`, the way `dotnet test <project>` compiles every C# file beneath it.
 *
 * Without this rule a proof pointing at `host/src/*.test.ts` read as executed by nothing while `pnpm test` had been
 * running it on every run - the same false alarm the dotnet-project rule already fixed, one package later.
 */
function packageTestDirectories(root, runnerText) {
  const directories = [];
  const walk = (relative, depth) => {
    const text = read(join(root, relative, "package.json"));
    const name = text === null ? undefined : JSON.parse(text).name;
    if (typeof name === "string" && runnerText.includes(`--filter ${name} test`))
      directories.push(relative.replace(/\/+$/u, ""));
    if (depth === 0) return;
    for (const child of readdirSync(join(root, relative), { withFileTypes: true }))
      if (child.isDirectory() && !["node_modules", "vendor", ".git", "dist", "ref"].includes(child.name))
        walk(join(relative, child.name), depth - 1);
  };
  walk("", 3);
  return directories;
}

/** One gate's record: what it owns, what it claims, and whether those claims can be read. */
function classify({
  root,
  gate,
  gateEntryFiles,
  scriptNames,
  runnerText,
  scriptCommands,
  dotnetProjects,
  declarations,
  filesByName: byName,
  searched,
  carried,
  packages,
  invocations,
}) {
  const owned = [...new Set([...gate.entryFiles, ...siblingFalsifiers(root, gate.entryFiles)])]
    .filter((file) => existsSync(join(root, file)))
    .sort();
  // A declaration belongs to the gate's own ENTRY file, not to every file it owns: a suite that sits beside a gate is
  // that gate's falsifier, and the debt stated inside it is the suite-gate's debt, not the gate-script's.
  const declaration = parseRedProofDebtDeclaration(gate.entryFiles.map((file) => read(join(root, file)) ?? ""));
  const declared = declarationMarker(declarations.get(gate.id));
  const markers = [
    ...owned.flatMap((file) => readRedProofMarkers({ root, file })),
    ...(declared === null ? [] : [declared]),
  ];
  const readable = markers.filter((marker) => marker.valid && KINDS.has(marker.kind));
  const unreadable = markers.filter((marker) => !(marker.valid && KINDS.has(marker.kind)));
  const proofMarkers = readable.filter((marker) => PROOF_KINDS.has(marker.kind));
  const runners = externalRunners({ markers: readable.filter((marker) => marker.kind === EXTERNAL_KIND), runnerText });
  const members = memberScripts(gate.id, gate.command, scriptNames);
  const pointers = [...new Set(proofMarkers.flatMap((marker) => marker.claim.match(POINTER) ?? []))];
  const resolutions = pointers.map((pointer) => resolvePointer({ root, pointer, filesByName: byName, searched }));
  return {
    ...gate,
    owned,
    declaration,
    members,
    // The files a POPULATION-naming command runs, read only in the one state where nothing else can be: no entry, no
    // member script, no proof and no external label is exactly the shape that would otherwise read `unassessed`. A member
    // carries a proof when the file states one itself - the marker rule above, applied to the file the runner runs, so a
    // population of suites that assert nothing is not "assessed" merely by being counted.
    memberFiles:
      owned.length === 0 && members.length === 0 && proofMarkers.length === 0 && runners.external.length === 0
        ? commandMemberFiles({ root, command: gate.command, carried, packages, invocations }).map((file) => ({
            file,
            // Owed only when this file is a gate's own falsifier. A library unit test is not a gate and owes nothing: the
            // distinction is the one `siblingFalsifiers` already draws, read from the gate population rather than restated.
            owed: isGateFalsifier(root, file, gateEntryFiles),
            proven: readRedProofMarkers({ root, file }).some((marker) => marker.valid && PROOF_KINDS.has(marker.kind)),
          }))
        : [],
    proofs: proofMarkers.map((marker) => ({
      kind: marker.kind,
      claim: marker.claim,
      file: marker.file,
      line: marker.line,
      pointers: marker.claim.match(POINTER) ?? [],
    })),
    // Each cited path and the file it names, so a claim resolved by name is visible as what it is rather than
    // looking like a path that happened to be right.
    resolutions,
    external: runners.external,
    unreadable: [...unreadable, ...runners.unreadable],
    // A claim naming a file nothing carries points at nothing, and one naming a name two files carry is a guess:
    // neither is a proof, whatever the baseline says.
    unresolved: resolutions.filter((resolution) => resolution.status === "missing"),
    ambiguous: resolutions.filter((resolution) => resolution.status === "ambiguous"),
    // A proof nothing runs is a proof that has stopped holding; reported beside the verdict, not in it. Read on the
    // file the pointer resolves to, or a moved suite would read as one no runner names.
    unexecuted: resolutions
      .flatMap((resolution) => (resolution.file === undefined ? [] : [resolution.file]))
      .filter((file) => !isExecuted(file, runnerText, dotnetProjects, scriptCommands)),
  };
}

/**
 * The `external` markers of one gate, split into the runner command and the failure that runner produces.
 *
 * A marker carrying one half and not the other is UNREADABLE rather than external: `red-proof: external pnpm
 * knip` says a rule lives elsewhere and nothing about how it fails, which is the promise this ledger exists to
 * replace. It joins the unreadable list, so the gate reads `malformed` however much else it claims, and a
 * command no script or workflow invokes is `invoked: false` - `evaluate` turns that into a finding.
 */
function externalRunners({ markers, runnerText }) {
  const external = [];
  const unreadable = [];
  for (const marker of markers) {
    const parsed = EXTERNAL_CLAIM.exec(marker.claim);
    const command = (parsed?.[1] ?? "").trim();
    const howItFails = (parsed?.[2] ?? "").trim();
    if (command.length === 0 || howItFails.length < 12) {
      unreadable.push({
        file: marker.file,
        line: marker.line,
        claim: `${marker.claim} (an external claim is \`red-proof: external <runner command> - <how it fails>\`)`,
      });
      continue;
    }
    external.push({ command, howItFails, file: marker.file, line: marker.line, invoked: runnerText.includes(command) });
  }
  return { external, unreadable };
}

/**
 * The second census: gates that would pass on a zero population.
 *
 * A gate that prints a report and names no population the shared judge reads cannot be told apart from one that
 * measured nothing - there is no number for `assertNonVacuous` to read, so `0 findings` stands beside no `examined N`.
 * The audit prints the count and the members rather than leaving a reader to count them by hand. What this is NOT: an
 * execution. It reads the gate's source; a population computed under a name the shared field list does not carry
 * (`runsJudged`, `tokens`) reads as absent here even when the gate does defend it, which is why the members are
 * printed - each one is a gate to inspect, not a proven defect.
 */
export function zeroPopulationPass({ root, files }) {
  const reporting = [];
  const invisible = [];
  for (const file of files.map((entry) => entry.entryFiles[0])) {
    const text = read(join(root, file));
    if (text === null || !REPORT_LITERAL.test(text)) continue;
    reporting.push(file);
    if (!POPULATION_FIELD.test(text)) invisible.push(file);
  }
  return { reporting, invisible };
}

/** The reading: for every declared gate, whether a red proof exists and where, or that it does not.
 *
 * `status` is one of `proven`, `unproven`, `unproven_via_members` (an aggregate with an unproven member),
 * `pointer_missing` (a proof naming a name no file carries), `pointer_ambiguous` (a proof naming a name two files
 * carry), `malformed` (a marker that cannot be read) or `unassessed` (the command runs no file in this repo, so there
 * is nothing to read).
 */
export function auditGateRedProofs({ root = REPOSITORY_ROOT, executionBaseline = { prose: [] } } = {}) {
  // One derivation, shared with the conformance suite: `tools/lib/gate-population.mjs`, restricted to the index. A
  // `tools/check-*.mjs` a script runs is ONE gate there, and the script is its id - what an operator types and what
  // CI's derived job names - so the directory half contributes only the gates no script names at all.
  const { gates, gateFiles: files, untrackedNotCounted } = indexedGatePopulation({ root });
  // Every gate script's path: the authority a member's stem is matched against.
  const gateEntryFiles = new Set(gates.flatMap((gate) => gate.entryFiles ?? []));
  // The files a cited path is resolved against: the index, not the directory, so build output and another checkout
  // cannot answer for a file this repository does not carry.
  const carried = repositoryFiles({ root });
  const byName = filesByName({ root, carried });
  const searched = searchedDirectories(carried);
  const scripts = gates.filter((gate) => gate.kind === "script");
  const scriptNames = new Set(scripts.map((gate) => gate.id));
  const runner = declaredRunnerText(root);
  const runnerText = runner.text;
  const scriptCommands = runner.scripts;
  const dotnetProjects = dotnetProjectDirectories(runnerText);
  const runDirectories = [...dotnetProjects, ...packageTestDirectories(root, runnerText)];
  const declarations = declaredRedProofMarkers(root);
  // The workspace's own answer to "which package does this delegation name", read from the two authorities the coverage
  // gate derives it with rather than a second walk of the tree. `entryText: ""` keeps the reachability closure out of it:
  // what is wanted here is the script-to-spelling table, not which of those scripts a workflow reaches.
  const packages = workspacePackages(root);
  const { invocations } = reachableScripts({ packages, entryText: "" });
  const records = gates
    .map((gate) =>
      classify({
        root,
        gate,
        gateEntryFiles,
        scriptNames,
        runnerText,
        scriptCommands,
        dotnetProjects,
        declarations,
        filesByName: byName,
        searched,
        carried,
        packages,
        invocations,
      }),
    )
    .map((record) => ({ ...record, execution: proofExecution({ root, record }) }));
  const status = assignStatus(records);
  // The declared-debt population: the gates whose proof is a sentence (or has no suite to be a sentence in). What each
  // one owes is either stated in its own file with the condition that ends it, or held as a row of the ledger - and a
  // gate with neither is a finding, which is the only reason a new prose proof cannot arrive quietly.
  const redProofDebt = judgeRedProofDebt({
    owed: records
      .filter((record) => record.proofs.length > 0 && ["prose", "no_suite"].includes(record.execution.verdict))
      .map((record) => ({ gate: record.id, declaration: record.declaration })),
    declaring: records
      .filter((record) => statesRedProofDebt(record.declaration))
      .map((record) => ({ gate: record.id, declaration: record.declaration })),
    baseline: new Set(executionBaseline.prose),
  });
  const gaps = records
    .filter((record) => !["proven", "external"].includes(status.get(record.id)))
    .map((record) => ({ gate: record.id, status: status.get(record.id), detail: describeGap({ record, status }) }));
  return {
    population: {
      total: records.length,
      scripts: scripts.length,
      gateFiles: files.length,
      unclaimedByScript: gates.length - scripts.length,
      untrackedNotCounted,
    },
    records: records.map((record) => ({ ...record, status: status.get(record.id) })),
    proven: records.filter((record) => status.get(record.id) === "proven"),
    // The gates whose rule lives in another program: they owe no in-repo falsifier, and they are counted as
    // their own population so `proven + external + recorded + undeclared = examined` reconciles on one line.
    external: records.filter((record) => status.get(record.id) === "external"),
    // An `external` label whose command no script or workflow invokes is the silencer this ledger exists to name.
    externalWithoutRunner: records.flatMap((record) =>
      status.get(record.id) === "external"
        ? record.external
            .filter((runner) => !runner.invoked)
            .map((runner) => ({ gate: record.id, command: runner.command }))
        : [],
    ),
    zeroPopulationPass: zeroPopulationPass({ root, files }),
    // The three answers to "is the proof code?": a suite that asserts the failure, a suite that does not, and no suite
    // at all. Read once here, so the finding, the line and the ratchet cannot disagree about which gate is which.
    execution: describeExecution({ root, records, runnerText, runDirectories, scriptCommands }),
    redProofDebt,
    gaps,
    // A claim that cannot be read is reported whatever the baseline says. Recording it would be
    // recording the disease: the baseline exists for gates with no proof, not for proofs nobody can check.
    unreadableClaims: gaps.filter((gap) => ["malformed", "pointer_missing", "pointer_ambiguous"].includes(gap.status)),
    unexecutedProofs: records.flatMap((record) => record.unexecuted.map((pointer) => ({ gate: record.id, pointer }))),
  };
}

/** Each gate's verdict, plus the inheritance an aggregate needs from the gates it runs. */
function assignStatus(records) {
  const status = new Map();
  for (const record of records) {
    if (record.unreadable.length > 0) status.set(record.id, "malformed");
    // `external` sits above the gaps: a gate whose rule lives in another program is not one that owes a proof here,
    // and an in-repo proof wins over the label when both are present - a demonstrated falsifier needs no excuse.
    else if (record.proofs.length === 0 && record.external.length > 0) status.set(record.id, "external");
    // A command that runs a population is an aggregate over the files it runs: `unassessed` is reserved for a command
    // whose population resolves to no file at all, which is the one state where nothing can be read.
    else if (
      record.proofs.length === 0 &&
      record.owned.length === 0 &&
      record.members.length === 0 &&
      record.memberFiles.length === 0
    )
      status.set(record.id, "unassessed");
    else if (record.proofs.length === 0 && record.members.length + record.memberFiles.length > 0)
      status.set(record.id, "unproven_via_members");
    else if (record.proofs.length === 0) status.set(record.id, "unproven");
    else if (record.ambiguous.length > 0) status.set(record.id, "pointer_ambiguous");
    else if (record.unresolved.length > 0) status.set(record.id, "pointer_missing");
    else status.set(record.id, "proven");
  }
  // An aggregate inherits: it is proven only when every member it runs is proven, or external when the members are
  // a mix of proven and external - an alias whose one unproven member is measured by another program owes nothing
  // here either. Two passes settle any nesting an aggregate of aggregates can have, and a cycle stops rather than
  // loops.
  for (let pass = 0; pass < 2; pass += 1)
    for (const record of records)
      if (status.get(record.id) === "unproven_via_members")
        status.set(record.id, inheritedStatus(inheritedStatuses(record, status)));
  return status;
}

/** What an aggregate inherits from: the gate scripts it names, and the files a population it runs carries a proof in. */
function inheritedStatuses(record, status) {
  return [
    ...record.members.map((member) => status.get(member)),
    ...record.memberFiles
      .filter((entry) => entry.owed !== false)
      .map((entry) => (entry.proven ? "proven" : "unproven")),
  ];
}

/** What an aggregate's members make it: proven when all are proven, external when the rest are measured elsewhere. */
function inheritedStatus(memberStatuses) {
  if (memberStatuses.every((member) => member === "proven")) return "proven";
  if (memberStatuses.every((member) => member === "proven" || member === "external")) return "external";
  return "unproven_via_members";
}

/**
 * The buckets that PARTITION `examined`: every gate is in exactly one of them, so their printed values must sum to the
 * population the same line prints - and `assertCensusReconciles` makes that identity the assertion rather than a habit.
 *
 * Three other numbers appear on the line and none of them is in the sum:
 *
 *   - `zero-population-pass` cuts across it INWARD: a gate can be proven and still print no population field;
 *   - `unlisted` members are inside `examined` and also inside `undeclared`, so counting them adds a gate twice;
 *   - `untracked_not_counted` members were removed from `examined` BEFORE it was computed (the population is the index),
 *     so counting them reads a total larger than the population it describes.
 *
 * Adding any of the three to the sum would make a correct line look wrong, which is why they are printed beside the
 * partition and named as such.
 */
const CENSUS_PARTITION = Object.freeze([
  "with a red proof",
  "external",
  "declared without",
  "unreadable",
  "undeclared",
]);

/** One label's count, read back out of the printed line: the arithmetic below is about what a reader can see. */
function printedCount(line, label) {
  const match = new RegExp(`(?:^|· )${label} (\\d+)(?: ·|$)`, "u").exec(line);
  return match === null ? null : Number(match[1]);
}

/**
 * The line is a partition or it is not printed at all.
 *
 * Measured 2026-11-13: the line read `357 · 341 · 7 · 7 · 0 · 0` while the sentence under it said "357 of 357 are
 * accounted for", because the two gates whose claim cannot be read were in no bucket the line printed - `341 + 7 + 7`
 * is 355. A reader who tries the arithmetic concludes the tool is broken. Printing that bucket fixed one instance; the
 * sum read back off the line is what makes the next forgotten bucket impossible, because a line that does not
 * reconcile is a throw and never a reading.
 */
function assertCensusReconciles(line) {
  const examined = printedCount(line, "gates examined");
  const missing = CENSUS_PARTITION.filter((label) => printedCount(line, label) === null);
  if (examined === null || missing.length > 0)
    throw new Error(
      `census_does_not_reconcile:${missing.join(",") || "examined"}_not_printed:${examined === null ? "none" : examined}`,
    );
  const sum = CENSUS_PARTITION.reduce((total, label) => total + printedCount(line, label), 0);
  if (sum !== examined) throw new Error(`census_does_not_reconcile:${sum}:${examined}`);
  return line;
}

/**
 * The index restriction's complement as one term: `untracked_not_counted 0`, or `untracked_not_counted N: <paths>`.
 *
 * One spelling, because both lines that report a population say the same thing about the same set: a file the census
 * could not see is either named here or it does not exist.
 */
function untrackedField(files) {
  return `untracked_not_counted ${files.length === 0 ? 0 : describeUntracked(files)}`;
}

/**
 * The census line BOTH tools print, from the same reading: how many gates the population has, how many carry a red proof,
 * how many owe one with the debt recorded, how many carry a claim nobody can read, how many nobody has declared at all,
 * and how many print a report that cannot show whether it measured anything.
 *
 * It lives here rather than in each printer because these numbers are one reading of one population. Two printers writing
 * them out separately is how "we have N gates" acquired two answers in the first place. The two optional terms a caller
 * adds are `unlisted` (a judged gate nobody declared) and `untracked_not_counted` (a gate file the index does not carry,
 * so it is nobody's yet). Neither is a bucket of the partition - `CENSUS_PARTITION` says which numbers sum and which cut
 * across it, and these cut across - so both are named rather than counted alone, and both vanish from this line when they
 * are empty. The audit's summary line prints the untracked term even at zero, because that line is where the quoted
 * `population=N` lives and it has to say whether N is the repository's.
 */
export function describeGateCensus({
  examined,
  withRedProof,
  external,
  recorded,
  unreadable,
  undeclared,
  zeroPopulationPass,
  unlisted = [],
  untrackedNotCounted = [],
}) {
  return assertCensusReconciles(
    `gates examined ${examined} · with a red proof ${withRedProof} · external ${external} · ` +
      `declared without ${recorded} · unreadable ${unreadable} · undeclared ${undeclared} · ` +
      `zero-population-pass ${zeroPopulationPass}` +
      (unlisted.length === 0 ? "" : ` · unlisted ${unlisted.length} (${unlisted.join(", ")})`) +
      (untrackedNotCounted.length === 0 ? "" : ` · ${untrackedField(untrackedNotCounted)}`),
  );
}

/**
 * The audit's own summary line: the population and its split, with the index restriction's complement ALWAYS printed.
 *
 * The complement is a field here rather than a suffix that disappears at zero, because this is the line an operator greps
 * and quotes as "the repository has N gates". Measured 2026-11-13: the same revision printed `population=357` in a clean
 * worktree and `population=371` in a checkout where a sibling lane had widened the population derivation without
 * committing it, and nothing on either line said which reading the reader was holding. `untracked_not_counted 0` says the
 * number beside it is the repository's; any other number names the files it is not counting.
 */
export function describePopulationLine({ population, proven, held, unproven, unassessed, unreadable }) {
  return (
    `gate_red_proofs population=${population.total} script_gates=${population.scripts} ` +
    `gate_files=${population.gateFiles} unclaimed_by_any_script=${population.unclaimedByScript} ` +
    `proven=${proven} held=${held} unproven=${unproven} unassessed=${unassessed} unreadable=${unreadable} ` +
    untrackedField(population.untrackedNotCounted)
  );
}

/**
 * The fifth reading, as one set of answers: which proofs are code, which are prose, which have nothing to run.
 *
 * `unexecuted` is about the proof's falsifier SUITE, not about every path a claim names: a marker usually points at the
 * file it mutated (`dialogue-web/src/composed-problem-view.ts`), and nothing is supposed to run that file. The pointer
 * reading stays on each record; what becomes a finding is the artifact that is meant to be run and is not.
 */
function describeExecution({ root, records, runnerText, runDirectories, scriptCommands }) {
  const counted = records.filter((record) => record.proofs.length > 0);
  const prose = [];
  const noSuite = [];
  const unexecuted = [];
  for (const record of counted) {
    const proof = record.execution.claims.find((claim) => !claim.executable) ?? record.execution.claims[0];
    if (record.execution.verdict === "prose")
      prose.push({
        gate: record.id,
        claim: proof.claim,
        detail:
          `the claim at ${proof.file}:${proof.line} says ${JSON.stringify(proof.claim.slice(0, 100))}, but ` +
          `${record.execution.suites.join(", ")} contains that failure nowhere in its own code - the injection was a ` +
          "sentence, not a statement. Make the suite write the violating input and assert the code the gate then prints",
      });
    if (record.execution.verdict === "no_suite")
      noSuite.push({
        gate: record.id,
        claim: proof.claim,
        detail:
          `the claim at ${proof.file}:${proof.line} names no falsifier suite and none sits beside ` +
          `${record.entryFiles[0] ?? "its entry"}, so there is nothing for an injection to be performed by`,
      });
    for (const suite of record.execution.suites)
      if (existsSync(join(root, suite)) && !isExecuted(suite, runnerText, runDirectories, scriptCommands))
        unexecuted.push({
          gate: record.id,
          pointer: suite,
          detail: `the proof's falsifier ${suite} is named by no package.json script and no workflow, so nothing runs it`,
        });
  }
  return {
    counts: {
      gates: counted.length,
      executable: counted.filter((record) => record.execution.verdict === "executable").length,
      prose: prose.length,
      noSuite: noSuite.length,
      unexecuted: unexecuted.length,
    },
    prose,
    noSuite,
    unexecuted,
  };
}

/**
 * The line that answers "is the proof code?" in the audit's own words, beside the census it belongs to.
 *
 * It is printed rather than folded into the census partition: every gate it counts is inside `with a red proof`, so a
 * sixth bucket would count those gates twice and a reader who adds the line up would get a total larger than the
 * population. The same reason `zero-population-pass` is printed beside the partition instead of in it.
 *
 * `prose-only baselined` is the recorded part of the same set: the two numbers beside it are the whole reading, so a
 * reader who subtracts them sees the debt this run is not allowed to grow and cannot mistake it for a clean bill.
 */
export function describeExecutionLine(counts) {
  return (
    `of the ${counts.gates} gate(s) with a red proof: executable ${counts.executable} · ` +
    `proof is prose ${counts.prose} · no falsifier suite ${counts.noSuite} · ` +
    `prose-only baselined ${counts.baselined} · proof file nothing runs ${counts.unexecuted}`
  );
}

/** One sentence naming what is wrong with a gate, for the operator who has to fix it. */
function describeGap({ record, status }) {
  const verdict = status.get(record.id);
  if (verdict === "malformed") {
    const [marker] = record.unreadable;
    const kinds = [...KINDS].join("|");
    return `the marker at ${marker.file}:${marker.line} is not readable as \`red-proof: <${kinds}> <claim>\`: ${JSON.stringify(marker.claim.slice(0, 80))}`;
  }
  if (verdict === "pointer_ambiguous") {
    const [ambiguous] = record.ambiguous;
    return (
      `the red proof names ${ambiguous.pointer}, and ${ambiguous.candidates.length} files carry the name ` +
      `${ambiguous.name}: ${ambiguous.candidates.join(", ")} - which one the claim means is a guess, so the marker has ` +
      "to name the path rather than a name two files answer to"
    );
  }
  if (verdict === "pointer_missing") {
    const [missing] = record.unresolved;
    return (
      `the red proof names ${missing.pointer}: no file carries that path, and no file named ${missing.name} is in the ` +
      `repository either, so the claim points at nothing (searched ${missing.searched.length} top-level ` +
      `directories: ${missing.searched.join(", ")})`
    );
  }
  if (verdict === "unassessed") return `\`${record.command}\` runs no file in this repository, so nothing can be read`;
  if (verdict === "unproven_via_members")
    return `delegates to ${[
      ...record.members.map((member) => `${member}=${status.get(member)}`),
      ...record.memberFiles
        .filter((entry) => entry.owed !== false && !entry.proven)
        .map((entry) => `${entry.file}=no proof of its own`),
    ].join(", ")}`;
  return `no \`red-proof:\` marker in ${record.owned.join(", ") || "any owned file"}`;
}

/** The recorded gap set: readings measured and not yet closed, one gate id per line in the file. */
export function readBaseline(root) {
  const text = read(join(root, BASELINE_PATH));
  if (text === null) return { gates: [], note: null };
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed.gates)) throw new Error("gate_red_proof_baseline_malformed:gates");
  return { gates: parsed.gates, note: parsed.note };
}

/** The recorded prose set and the recorded unexecuted files: the second ledger, same discipline as the first. */
export function readExecutionBaseline(root) {
  const text = read(join(root, EXECUTION_BASELINE_PATH));
  if (text === null) return { prose: [], unexecuted: [] };
  const parsed = JSON.parse(text);
  if (!(Array.isArray(parsed.prose) && Array.isArray(parsed.unexecuted)))
    throw new Error("gate_red_proof_execution_baseline_malformed:prose,unexecuted");
  return { prose: parsed.prose, unexecuted: parsed.unexecuted };
}

/** Why one run is red: a gap nobody recorded, a recorded gap that has closed, or an unreadable claim. */
export function evaluate({ reading, baseline, executionBaseline = { prose: [], unexecuted: [] } }) {
  const recorded = new Set(baseline.gates);
  const gaps = new Set(reading.gaps.map((gap) => gap.gate));
  const unreadable = new Set(reading.unreadableClaims.map((claim) => claim.gate));
  const findings = [];
  for (const gap of reading.gaps) {
    if (unreadable.has(gap.gate)) {
      findings.push({ code: UNREADABLE_CODE[gap.status], gate: gap.gate, detail: gap.detail });
      continue;
    }
    if (recorded.has(gap.gate)) continue;
    findings.push({
      code: gap.status === "unassessed" ? "gate_unassessed" : "no_red_proof",
      gate: gap.gate,
      detail: gap.detail,
    });
  }
  // The execution ratchet: a proof whose injection no code performs, or whose falsifier nothing runs, is a claim with
  // no execution behind it. Recorded debt holds; a new one is a finding, and the recording only tightens.
  const recordedProse = new Set(executionBaseline.prose);
  const measured = [...reading.execution.prose, ...reading.execution.noSuite];
  const measuredDetail = new Map(measured.map((entry) => [entry.gate, entry.detail]));
  // The declared-debt ratchet, in the four ways it fails. `undeclared` is the population nobody answered for, and it is
  // also where a prose proof is reported: the measured claim is appended to it, so one gate gets one finding and the
  // operator is not sent to a second one to learn which sentence to convert.
  const debt = reading.redProofDebt;
  for (const entry of debt.undeclared)
    findings.push({
      code: "red_proof_debt_undeclared",
      gate: entry.gate,
      detail: `${entry.detail}; ${measuredDetail.get(entry.gate) ?? "no falsifier suite sits beside it"}`,
    });
  for (const entry of debt.reasonMissing)
    findings.push({ code: "red_proof_debt_reason_missing", gate: entry.gate, detail: entry.detail });
  for (const entry of debt.expired)
    findings.push({ code: "red_proof_debt_expired", gate: entry.gate, detail: entry.detail });
  for (const entry of debt.rowStale)
    findings.push({ code: "red_proof_debt_row_stale", gate: entry.gate, detail: entry.detail });
  // Zero owed is the healthy answer when the reading did look at proofs: it means every one of them is code. Zero is a
  // blocked reading only when nothing with a proof was read at all, which is the state this check exists to tell apart.
  if (debt.census.owed === 0 && reading.execution.counts.gates === 0)
    findings.push({
      code: "red_proof_debt_population_empty",
      gate: DEBT_POPULATION,
      detail:
        "no gate with a red proof was read, so the declared-debt reading examined nothing and agrees with itself - " +
        "report the tree this was read from instead of a green line",
    });
  const unexecutedKey = (entry) => `${entry.gate} ${entry.pointer}`;
  const recordedUnexecuted = new Set(executionBaseline.unexecuted.map(unexecutedKey));
  for (const entry of reading.execution.unexecuted)
    if (!recordedUnexecuted.has(unexecutedKey(entry)))
      findings.push({ code: "red_proof_nothing_runs", gate: entry.gate, detail: entry.detail });
  for (const runner of reading.externalWithoutRunner)
    findings.push({
      code: "external_runner_not_invoked",
      gate: runner.gate,
      detail:
        `claims \`external ${runner.command}\`, which no package.json script and no workflow invokes, so the ` +
        "label names a rule nothing the repository runs checks",
    });
  for (const gate of baseline.gates)
    if (!gaps.has(gate))
      findings.push({
        code: "baseline_entry_stale",
        gate,
        detail: "this gate is proven now (or no longer declared); delete its entry so the baseline only tightens",
      });
  const liveProse = new Set(measured.map((entry) => entry.gate));
  for (const gate of executionBaseline.prose)
    if (!liveProse.has(gate))
      findings.push({
        code: "execution_baseline_entry_stale",
        gate,
        detail:
          "this gate's proof is executable now (or no longer declared); delete its entry so the baseline only tightens",
      });
  const liveUnexecuted = new Set(reading.execution.unexecuted.map(unexecutedKey));
  for (const entry of executionBaseline.unexecuted)
    if (!liveUnexecuted.has(unexecutedKey(entry)))
      findings.push({
        code: "execution_baseline_entry_stale",
        gate: entry.gate,
        detail: `${entry.pointer} is run by a runner now; delete this entry so the baseline only tightens`,
      });
  return {
    findings,
    held: reading.gaps.filter((gap) => recorded.has(gap.gate) && !unreadable.has(gap.gate)).length,
    heldProse: measured.filter((entry) => recordedProse.has(entry.gate)).length,
    heldUnexecuted: reading.execution.unexecuted.filter((entry) => recordedUnexecuted.has(unexecutedKey(entry))).length,
  };
}

/** What one suite run answered: `passed`, `not_measured` (a mutation suite that skipped its cases) or `failed`. */
function outcomeOf({ status, mutation }) {
  if (status === 0) return "passed";
  if (mutation && status === NOT_MEASURED_STATUS) return "not_measured";
  return "failed";
}

/**
 * Execute every proof suite this reading trusts, and judge what each one produced.
 *
 * The population is the suites the reading derived - never a list - and it holds both kinds: a `node --test` file, which
 * is green or red, and a mutation script, which overwrites the rule its gate enforces, runs the falsifier and answers
 * "all caught" (0), "some survived" (1) or "not measured" (2). A mutation that SURVIVES is the gate failing to enforce
 * its rule, so it is a finding of its own kind rather than one `suite is red`: a reader has to know whether to fix the
 * gate or the suite, and `exit 1` does not say which.
 */
function runProofSuites(root, records) {
  const files = [...new Set(records.flatMap((record) => record.execution.suites))]
    .filter((file) => RUNNABLE_SUITE.test(file) && existsSync(join(root, file)))
    .sort();
  const findings = [];
  const census = { examined: files.length, mutation: 0, caught: 0, survived: 0, notMeasured: 0 };
  const executed = new Set();
  for (const file of files) {
    const mutation = MUTATION_SUITE.test(file);
    // The argv the repository itself uses for this suite (its `package.json` script), in the tree it was written for.
    const result = spawnSync(process.execPath, mutation ? [file] : ["--test", file], {
      cwd: root,
      stdio: "ignore",
      timeout: 5 * 60_000,
    });
    const outcome = outcomeOf({ status: result.status, mutation });
    process.stdout.write(`red_proof_suite:${file}:${outcome}\n`);
    executed.add(file);
    if (!mutation) {
      if (outcome === "failed")
        findings.push({
          code: "red_proof_suite_red",
          gate: file,
          detail: "the falsifier suite a gate's proof points at is red, so the proof no longer holds",
        });
      continue;
    }
    census.mutation += 1;
    if (outcome === "passed") census.caught += 1;
    else if (outcome === "not_measured") {
      census.notMeasured += 1;
      findings.push({
        code: "red_proof_mutation_not_measured",
        gate: file,
        detail:
          "this mutation suite reports it measured nothing (exit 2), so every mutation under it is a verdict about no " +
          "case at all",
      });
    } else {
      census.survived += 1;
      findings.push({
        code: "red_proof_mutation_survived",
        gate: file,
        detail:
          "a mutation left this gate green, so the rule it removes is not load-bearing: the gate documents the rule " +
          "instead of enforcing it",
      });
    }
  }
  return { findings, census, executed };
}

/**
 * The gates whose claim is executable and whose proof this run did not execute.
 *
 * `executable` is the reading's word for "the suite asserts the failure the claim names", and a suite that is not on disk
 * is not one this run produced. A `malformed` claim is left out: its marker is already a finding, and a second one about
 * the same gate sends its reader to the same line twice.
 */
function uncoveredProofs({ records, executed }) {
  return records
    .filter((record) => record.execution.verdict === "executable" && record.status !== "malformed")
    .filter((record) => !record.execution.suites.some((file) => executed.has(file)))
    .map((record) => ({ gate: record.id, suites: record.execution.suites }));
}

/** The line that answers "was the proof PRODUCED?" beside the census it belongs to. */
export function describeMutationLine(census) {
  return (
    `red_proof_mutation examined ${census.examined} suite(s) · mutation ${census.mutation} · caught ${census.caught} · ` +
    `survived ${census.survived} · not measured ${census.notMeasured} · claims executed ${census.claimsExecuted} · ` +
    `claims not covered ${census.claimsNotCovered}`
  );
}

/**
 * The run evidence: every trustworthy suite executed, plus the gates whose executable claim none of them produced.
 *
 * Exported because the falsifiers drive it on a synthetic tree rather than on this repository: whether a surviving
 * mutation and an uncovered claim are FOUND is the question, and the answer has to come from a fixture holding exactly
 * those two.
 */
export function runRedProofEvidence({ root, reading }) {
  const run = runProofSuites(root, reading.records);
  const uncovered = uncoveredProofs({ records: reading.records, executed: run.executed });
  const findings = [...run.findings];
  for (const entry of uncovered)
    findings.push({
      code: "red_proof_run_not_covered",
      gate: entry.gate,
      detail:
        `its claim is executable and this run executed none of its suites ` +
        `(${entry.suites.join(", ") || "none declared"}), so the proof was not produced`,
    });
  if (run.executed.size === 0)
    findings.push({
      code: "red_proof_run_population_empty",
      gate: RUN_POPULATION,
      detail:
        "this run executed no proof suite at all, so it produced no evidence and its silence is not a pass - report the " +
        "tree and the suites it was read from instead",
    });
  const executable = reading.records.filter((record) => record.execution.verdict === "executable").length;
  return {
    findings,
    census: { ...run.census, claimsExecuted: executable - uncovered.length, claimsNotCovered: uncovered.length },
    executed: [...run.executed].sort(),
  };
}

function report({ reading, held, heldProse = 0, gaps, undeclared = 0, run = null }) {
  const { population } = reading;
  const byStatus = (status) => reading.records.filter((record) => record.status === status).length;
  process.stdout.write(
    `${describePopulationLine({
      population,
      proven: reading.proven.length,
      held,
      unproven: byStatus("unproven") + byStatus("unproven_via_members"),
      unassessed: byStatus("unassessed"),
      unreadable: reading.unreadableClaims.length,
    })}\n`,
  );
  for (const record of reading.proven) {
    const proof = record.proofs[0];
    if (proof === undefined) {
      // An aggregate proves nothing itself: it names what it inherited from, or the reader cannot tell a runner that runs
      // proven members from one whose members were quietly assumed.
      const inherited = [...record.members, ...record.memberFiles.map((entry) => entry.file)];
      process.stdout.write(`  proven:${record.id} inherited from ${inherited.join(", ")}\n`);
      continue;
    }
    process.stdout.write(`  proven:${record.id} kind=${proof.kind} at=${proof.file}:${proof.line}\n`);
  }
  // The external rows carry their command, so a reader can run one and watch it fail rather than trust the label.
  for (const record of reading.external) {
    if (record.external.length === 0) {
      process.stdout.write(`  external:${record.id} inherited from ${record.members.join(", ")}\n`);
      continue;
    }
    for (const runner of record.external)
      process.stdout.write(
        `  external:${record.id} runner=${runner.command} at=${runner.file}:${runner.line} ` +
          `invoked=${runner.invoked ? "yes" : "NO"} — ${runner.howItFails}\n`,
      );
  }
  // The census a reader would otherwise take a day to count: how many gates there are, how many carry a red proof,
  // which of the rest are recorded debt and which nobody has declared at all, and how many cannot see a zero
  // population. These numbers belong on ONE line, because they are the answer to "how much of this is measured" and
  // reading one without the others is how "0 violations" gets quoted.
  const zero = reading.zeroPopulationPass;
  process.stdout.write(
    `  ${describeGateCensus({
      examined: population.total,
      withRedProof: reading.proven.length,
      external: reading.external.length,
      recorded: held,
      // The bucket the line was missing: a claim nobody can read is a gate whose verdict is a finding, so it is neither
      // proven, external, declared debt nor undeclared - and leaving it off the line made the sum two short.
      unreadable: reading.unreadableClaims.length,
      undeclared,
      zeroPopulationPass: zero.invisible.length,
      untrackedNotCounted: population.untrackedNotCounted,
    })}\n`,
  );
  process.stdout.write(
    `  zero-population-pass reads ${zero.reporting.length} gate file(s) that print a report; these ` +
      `${zero.invisible.length} name no ${POPULATION_FIELDS.map((field) => `\`${field}\``).join("/")} field the ` +
      `shared judge reads, so a zero in them is invisible: ` +
      `${zero.invisible.map((file) => file.replace(/^tools\//u, "")).join(", ")}\n`,
  );
  process.stdout.write(`  ${describeExecutionLine({ ...reading.execution.counts, baselined: heldProse })}\n`);
  if (run !== null) process.stdout.write(`  ${describeMutationLine(run.census)}\n`);
  process.stdout.write(`  ${describeRedProofDebtCensus(reading.redProofDebt.census)}\n`);
  if (gaps) {
    for (const gap of reading.gaps) process.stdout.write(`  gap:${gap.gate} status=${gap.status}\n`);
    for (const entry of reading.execution.prose) process.stdout.write(`  proof_is_prose:${entry.gate}\n`);
    for (const entry of reading.execution.noSuite) process.stdout.write(`  proof_has_no_suite:${entry.gate}\n`);
    for (const entry of reading.execution.unexecuted)
      process.stdout.write(`  proof_file_nothing_runs:${entry.gate}:${entry.pointer}\n`);
    for (const entry of reading.unexecutedProofs)
      process.stdout.write(`  pointer_nothing_runs:${entry.gate}:${entry.pointer}\n`);
    // The declared rows print their owner's own sentence and the condition that ends it, so a debt a gate states is
    // read on the run rather than found by opening nine files.
    for (const gate of reading.redProofDebt.declared) {
      const record = reading.records.find((entry) => entry.id === gate);
      process.stdout.write(`  debt_declared:${gate}: ${record.declaration.reason} — ${record.declaration.expiry}\n`);
    }
  }
  process.stdout.write(
    `  ${reading.gaps.length} gate(s) still owe a red proof; ${held} of them are recorded in ${BASELINE_PATH}` +
      `; ${reading.execution.counts.prose + reading.execution.counts.noSuite} carry a proof that is prose or has no ` +
      `suite, ${reading.redProofDebt.census.declared} of them declare the reason and the expiry that ends it in their ` +
      `own file and ${reading.redProofDebt.census.recorded} are recorded in ${EXECUTION_BASELINE_PATH}` +
      `; ${reading.execution.counts.unexecuted} name a proof file nothing runs and are recorded in the same ledger` +
      `; ${reading.external.length} are external and ` +
      `${reading.gaps.length + reading.external.length + reading.proven.length} of ${population.total} are accounted for\n`,
  );
}

/** The execution ledger, recorded from the reading: the prose set and the proof files nothing runs. */
/**
 * The execution ledger, recorded from the reading: the prose set, and - only when asked - the proof files nothing runs.
 *
 * `recordUnexecuted` is opt-in because the two halves are different debts. A prose proof is a claim whose injection was
 * performed by hand once; recording it is honest and the conversion happens later. A falsifier no runner runs is a
 * gate that does not execute at all, and the three measured here are live defects - recording them by default is how a
 * finding becomes a number on a line, so it takes a second flag to say so deliberately.
 */
function recordExecutionBaseline({ root, reading, recordUnexecuted = false }) {
  const execution = {
    schema: "gamebuddy-gate-red-proof-execution-baseline/v1",
    note:
      "Gates that owe a falsifier and have stated neither the reason nor the expiry that ends it, at this commit. A " +
      "record of measured debt, not an acceptance of it: delete a row by stating `// red-proof-debt:` and " +
      "`// red-proof-expiry:` in the gate's own file, never by recording another gate. A gate that states the pair needs " +
      "no row - the declaration is the record, and the census line counts it as declared. `unexecuted` is recorded only " +
      "with `--record-unexecuted`; it is empty here because each one measured was a live defect and the finding names the " +
      "gate instead of this file holding it quiet.",
    prose: [...reading.execution.prose, ...reading.execution.noSuite]
      .map((entry) => entry.gate)
      // A gate that states its own reason and expiry needs no row: the declaration is the record, and the census line
      // keeps it counted as declared rather than as debt.
      .filter((gate) => !reading.redProofDebt.declared.includes(gate))
      .sort(),
    unexecuted: recordUnexecuted
      ? reading.execution.unexecuted
          .map((entry) => ({ gate: entry.gate, pointer: entry.pointer }))
          .sort((left, right) => `${left.gate} ${left.pointer}`.localeCompare(`${right.gate} ${right.pointer}`))
      : [],
  };
  writeFileSync(join(root, EXECUTION_BASELINE_PATH), `${JSON.stringify(execution, null, 2)}\n`, "utf8");
  return execution;
}

function main(argv) {
  const json = argv.includes("--json");
  const rootIndex = argv.indexOf("--root");
  const root =
    rootIndex >= 0 && typeof argv[rootIndex + 1] === "string" ? resolve(argv[rootIndex + 1]) : REPOSITORY_ROOT;
  const baseline = readBaseline(root);
  const executionBaseline = readExecutionBaseline(root);
  const reading = auditGateRedProofs({ root, executionBaseline });
  // Its own flag, because the marker ledger and this one record different debts and a lane converting one proof must be
  // able to re-record its own without touching the other. Re-recording by hand is how a baseline stops describing a run.
  if (argv.includes("--update-execution")) {
    const execution = recordExecutionBaseline({
      root,
      reading,
      recordUnexecuted: argv.includes("--record-unexecuted"),
    });
    process.stdout.write(
      `gate_red_proof_execution_baseline_recorded prose=${execution.prose.length} ` +
        `unexecuted=${execution.unexecuted.length} into ${EXECUTION_BASELINE_PATH}\n`,
    );
    return 0;
  }
  if (argv.includes("--update")) {
    const gates = reading.gaps.map((gap) => gap.gate).sort();
    writeFileSync(
      join(root, BASELINE_PATH),
      `${JSON.stringify(
        {
          schema: "gamebuddy-gate-red-proof-baseline/v1",
          note: "Gates measured with no red proof at this commit. A record of debt, not an acceptance of it: delete an entry by adding its proof, never by recording more gates.",
          gates,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const execution = recordExecutionBaseline({ root, reading });
    process.stdout.write(
      `gate_red_proof_baseline_recorded gates=${gates.length} into ${BASELINE_PATH}\n` +
        `gate_red_proof_execution_baseline_recorded prose=${execution.prose.length} ` +
        `unexecuted=${execution.unexecuted.length} into ${EXECUTION_BASELINE_PATH}\n`,
    );
    return 0;
  }
  const { findings, held, heldProse } = evaluate({ reading, baseline, executionBaseline });
  // `undeclared` is the half the baseline does not cover: a gate with no red proof and no record saying it owes one.
  // It is the number the conformance suite fails on, so it is counted here once and read from the same reading there.
  // Unreadable claims and external labels with no invoked runner are findings of their own and are NOT counted as
  // undeclared gates: they would break the arithmetic `proven + external + declared + undeclared = examined`.
  const undeclared = findings.filter((finding) => ["no_red_proof", "gate_unassessed"].includes(finding.code)).length;
  // The run's own evidence: what it executed, and which executable claims it could not produce. Its findings are the
  // answer to "was the proof performed", which the static reading above cannot give.
  const run = argv.includes("--run") ? runRedProofEvidence({ root, reading }) : null;
  const all = run === null ? findings : [...findings, ...run.findings];
  if (json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ...reading,
          baseline: baseline.gates.length,
          executionBaseline: executionBaseline.prose.length,
          findings: all,
        },
        null,
        2,
      )}\n`,
    );
    return all.length === 0 ? 0 : 1;
  }
  report({ reading, held, heldProse, gaps: argv.includes("--gaps"), undeclared, run });
  for (const finding of all)
    process.stderr.write(`gate_red_proof_${finding.code}:${finding.gate}: ${finding.detail}\n`);
  if (all.length > 0)
    process.stderr.write(
      "  fix: show the gate red on a real injected violation, then write it down in the gate or its falsifier as\n" +
        "       `red-proof: <inject|history|fixture|self-check> <the violation injected -> what the gate then said>`\n" +
        "       or, when the rule lives in another program, `red-proof: external <runner command> - <how it fails>`\n" +
        "       with that command written the way package.json or a workflow invokes it\n" +
        "       a `red_proof_debt_undeclared` gate has the sentence and not the statement: make its falsifier write the\n" +
        "       violating input and assert the code the gate then prints, so the injection is code rather than a claim\n",
    );
  return all.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
