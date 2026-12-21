/**
// red-proof: `--root` at the PRE-FIX runner bytes (`git show d5bfc5fb0:tools/run-stardew-native-local-player-paired-companion-live-run.mjs`)
//   -> exit 1 naming `hardcoded_outcome_field:passedOut` at lastNightHonestyInput - the fabricated night; and a report whose two
//   halves are computed in two chains -> `verdict_fields_from_different_sources`. On this tree -> passed (examined 682 files).

export const gateDeclaration = {
  id: "check-report-verdict-single-authority",
  domain: "data",
  tier: "l0",
  kind: "totality",
};

// source-invariant: the population is derived by scanning `tools/**` through node:fs readdirSync/readFileSync for a report
//   literal - a `state` key beside a `reasonCode` key - so a new runner is in population the moment it publishes a verdict, and
//   comments are stripped before the match so a comment that quotes the defect is not read as one.
// source-expiry: when a run verdict is a typed object whose provenance the compiler can check (one type minted by one
//   resolver), a compiler-expressible invariant replaces this scan and this gate retires.

 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * THE CODE WITHOUT ITS PROSE. A comment that quotes the defect it explains is a sentence about the defect, not a second
 * verdict - reading it as one makes this gate report its own documentation, which is exactly what it did on the first run.
 */
export function withoutComments(source) {
  return String(source ?? "")
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .map((line) => line.replace(/\/\/[^\n]*$/u, ""))
    .join("\n");
}

/** The keys that carry a run's outcome, and may therefore never be written as a literal in a projection. */
export const OUTCOME_KEYS = Object.freeze(["passedOut", "accepted", "ready", "state"]);

/** The functions that project a recorded fact into a gate's input. */
const PROJECTION_NAME = /(?:Input|Hand|Project|Verdict)$/u;

/**
 * WHERE THE REPORT'S VERDICT IS WRITTEN, and the two expressions that fill it.
 *
 * <p>
 * The population is the top-level report literal - the one that carries `state` and `reasonCode` together - because the defect
 * this gate exists for is a REPORT whose two fields came from two places. A receipt row or a ledger line also carries a state
 * and a reason, and it is not this gate's subject: measured on the tree that had the defect, `tools/lib/host-tool-friction.mjs`
 * publishes seven such rows and was never the problem.
 * </p>
 */
export function verdictExpressions(source) {
  const literal = /report\s*=\s*Object\.freeze\(\{/u.exec(source);
  if (literal === null) return null;
  const from = literal.index;
  const to = source.indexOf("\n  }", from) + 1 || source.length;
  const body = source.slice(from, to);
  const read = (key) => {
    const assigned = new RegExp(`\\b${key}\\s*:\\s*([^,\\n]+)`, "u").exec(body);
    if (assigned !== null) return { text: assigned[1].trim(), index: from + (assigned.index ?? 0) };
    const shorthand = new RegExp(`(?:\\{|,)\\s*${key}\\s*(?:,|\\})`, "u").exec(body);
    if (shorthand !== null) return { text: key, index: from + (shorthand.index ?? 0) };
    return null;
  };
  const state = read("state");
  const reason = read("reasonCode");
  if (state === null || reason === null) return null;
  return { state, reason };
}

/** The identifier a value reads through: `verdict.state` and `verdict.reasonCode` share a root. */
function rootOf(text) {
  const cleaned = String(text)
    .replace(/[;,]+$/u, "")
    .trim();
  const dotted = /^([A-Za-z0-9_$]+)\s*(?:\?\.|\.)/u.exec(cleaned);
  if (dotted !== null) return dotted[1];
  if (/^[A-Za-z0-9_$]+$/u.test(cleaned)) return cleaned;
  return null;
}

function lineOf(source, index) {
  let line = 1;
  for (let at = 0; at < index; at += 1) if (source[at] === "\n") line += 1;
  return line;
}

/** The function a line sits in, by the nearest preceding `function <name>(`. */
function enclosingFunctionName(source, index) {
  const before = source.slice(0, index);
  const matches = [...before.matchAll(/(?:export\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/gu)];
  return matches.length === 0 ? null : matches[matches.length - 1][1];
}

export function checkVerdictSingleAuthority(root = ".") {
  const files = [];
  const toolsRoot = join(root, "tools");
  if (!existsSync(toolsRoot)) return { status: "blocked", findings: [], examined: 0, verdictFiles: 0 };
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "dist" || entry.name === "dist-test" || entry.name === "__fixtures__") continue;
        walk(full);
        continue;
      }
      if (!entry.name.endsWith(".mjs") || entry.name.endsWith(".test.mjs")) continue;
      if (statSync(full).size > 4_000_000) continue;
      files.push(full);
    }
  })(toolsRoot);

  const findings = [];
  let examined = 0;
  let verdictFiles = 0;
  for (const file of files) {
    let raw;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const source = withoutComments(raw);
    examined += 1;
    const path = relative(root, file).replace(/\\/gu, "/");
    const verdict = verdictExpressions(source);
    if (verdict !== null) {
      verdictFiles += 1;
      const roots = [rootOf(verdict.state.text), rootOf(verdict.reason.text)];
      // A LITERAL IS A COMPOSED VERDICT, not a split one: an object literal that names state and reasonCode side by side is the
      // shape this gate asks for. Only two COMPUTED halves with different roots can disagree.
      const bothComputed = roots[0] !== null && roots[1] !== null;
      const sameRoot = roots[0] !== null && roots[0] === roots[1];
      if (bothComputed && !sameRoot) {
        findings.push({
          code: "verdict_fields_from_different_sources",
          path,
          line: lineOf(source, verdict.state.index),
          message: `the report writes state from \`${verdict.state.text}\` (line ${String(lineOf(source, verdict.state.index))}) and reasonCode from \`${verdict.reason.text}\` (line ${String(lineOf(source, verdict.reason.index))}) - one resolver must return the pair so a run cannot be blocked in one field and passed in the other`,
        });
      }
    }
    for (const match of source.matchAll(/\b(passedOut|accepted|ready|state)\s*:\s*(?:true|false)\b/gu)) {
      const at = match.index ?? 0;
      // THE ANNOTATION LIVES IN THE PROSE, which is exactly what `withoutComments` removed - so it is read from the raw file, on the
      // same line as the key or the line that closes the literal it sits in.
      const rawLineStart = raw.lastIndexOf("\n", at) + 1;
      const rawLineEnd = raw.indexOf("\n", at) === -1 ? raw.length : raw.indexOf("\n", at);
      const annotationWindow = raw.slice(rawLineStart, Math.min(raw.length, rawLineEnd + 200));
      if (
        /\/\/\s*constant-outcome:/u.test(raw.slice(rawLineStart, rawLineEnd)) ||
        /\/\/\s*constant-outcome:/u.test(annotationWindow)
      )
        continue;
      const owner = enclosingFunctionName(source, at);
      if (owner === null || !PROJECTION_NAME.test(owner)) continue;
      findings.push({
        code: "hardcoded_outcome_field",
        path,
        line: lineOf(source, at),
        key: match[1],
        message: `${owner}() hands ${match[1]} the literal ${match[2]} - derive it from the run's own record, or declare it with \`// constant-outcome:<reason>\` if the value really is a constant of the projection`,
      });
    }
  }
  return {
    status: examined === 0 ? "blocked" : findings.length === 0 ? "passed" : "failed",
    findings,
    examined,
    verdictFiles,
  };
}

function main(argv) {
  const index = argv.indexOf("--root");
  const root = index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : ".";
  const outcome = checkVerdictSingleAuthority(root);
  console.log(
    JSON.stringify({
      gate: "report_verdict_single_authority/v1",
      status: outcome.status,
      examined: outcome.examined,
      verdictFiles: outcome.verdictFiles,
      findings: outcome.findings,
    }),
  );
  if (outcome.status === "blocked") return 2;
  if (outcome.status === "failed") return 1;
  return 0;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/gu, "/").replace(/^\//u, "")}`) {
  process.exitCode = main(process.argv.slice(2));
}
