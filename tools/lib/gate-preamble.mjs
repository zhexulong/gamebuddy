/**
 * The small helpers every gate's preamble re-spells, in one place.
 *
 * WHY THIS FILE EXISTS. `tools/check-code-duplication.mjs` measured them on the 2026-11-15 tree as STRUCTURAL duplication
 * - a block of statements at three or more sites, not the syntax floor of a file of that kind: `fail(code, message,
 * details = {})` at 5 sites, the `--root` argument resolution at 5 (and that one had just GROWN, because the gate written
 * that week spelled it a fifth time), `withoutComments` at 3, and the brace-matching scan that finds a declaration's body
 * at 3 more. None of them is a decision any gate makes differently; each was written again because a gate file is written
 * from the last gate file. So they live here, and a gate imports them.
 *
 * WHAT IS NOT HERE. Nothing that reads the world - no census, no verdict, no format. Those are the parts a gate is
 * supposed to disagree about, and folding them together is how two gates stop being two checks.
 *
 * THE CLI BLOCK, measured 2026-11-25 at `5288b666`: three files - `gates/arch/check-head-build.mjs`,
 * `gates/product/check-credential-export-isolation.mjs` and `host/scripts/check-staged-test-typecheck.mjs` - carried the
 * same `process.argv[1]` / `fileURLToPath(import.meta.url)` comparison together with the `catch` under it, token for
 * token, which made it a structural group (`clone_group:63tokens:3sites`). It is here as `runGateMain`, because whether a
 * file was the one the operator named is a fact about the CALL, not about what the gate checks. The other ~120 gate files
 * spell this guard in their own way (`path.resolve`, `pathToFileURL`, `main()` instead of an exit code) and are NOT one
 * group: only three were identical, and those three are what this function was extracted from.
 */
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** A rule violation with a code and details a caller can act on, thrown rather than returned so no reader ignores it. */
export function fail(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  error.details = details;
  throw error;
}

/** The root a gate was asked to read: `--root <dir>` when the caller named one, the gate's own root otherwise. */
export function rootFromArgv(argv, fallback) {
  const index = argv.indexOf("--root");
  return index >= 0 && typeof argv[index + 1] === "string" ? resolve(argv[index + 1]) : fallback;
}

/** The value after `flag` on the command line, or `null` when the flag is absent or carries no value. */
export function optionFromArgv(argv, flag) {
  const index = argv.indexOf(flag);
  return index < 0 || index + 1 >= argv.length ? null : argv[index + 1];
}

/**
 * The source with its comments removed: a line comment, a block comment - text a reader wrote for a person, never a value
 * a gate may read as one. Newlines survive, so a line number read off the result is the line number of the file.
 */
export function withoutComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, (comment) => comment.replace(/[^\n]/gu, ""))
    .split("\n")
    .map((line) => line.replace(/^\s*\/\/.*$/u, ""))
    .join("\n");
}

/**
 * The index of the `}` matching the `{` at `open`, or -1 when the braces do not close. Every caller here starts from a
 * declaration it found by name and needs the extent of the body under it; one brace scan answers all of them, whether the
 * caller wants the slice, the closing offset or the block's contents.
 */
export function braceEnd(source, open) {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** The text from the `{` at `open` to its matching `}`, inclusive, or `null` when the braces do not close. */
export function bracesFrom(source, open) {
  const end = braceEnd(source, open);
  return end < 0 ? null : source.slice(open, end + 1);
}

/**
 * A gate's CLI block: run `main` on the arguments the operator typed when THIS file is the one they named, and turn a
 * throw into exit code 2 so a crash reads as a failed gate rather than an uncaught exception.
 *
 * `moduleUrl` is the CALLER's `import.meta.url` and has to be passed - a helper comparing its own URL would answer "not
 * the entry point" for every gate that imports it. `argv` is a parameter so both branches are provable without spawning
 * a process. The return value says which branch ran, because "this file is not the entry point" and "it was, and the
 * check passed" both leave exit code 0 behind - the one reading a batch cannot tell apart.
 */
export function runGateMain(main, moduleUrl, argv = process.argv) {
  const entry = argv[1];
  if (entry === undefined || entry === "" || resolve(entry) !== resolve(fileURLToPath(moduleUrl))) return false;
  try {
    process.exitCode = main(argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
  return true;
}

/** Load the workspace TypeScript compiler anchored at `host/package.json`. */
export function loadHostTypeScript(repoRoot) {
  return createRequire(join(repoRoot, "host", "package.json"))("typescript");
}

/** Unwrap parenthesized, type-assertion, `as`, `satisfies`, and `!` wrappers around a TS AST node. */
export function unwrapTsExpression(ts, node) {
  let cur = node;
  while (
    cur &&
    (ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isSatisfiesExpression(cur))
  ) {
    cur = cur.expression;
  }
  return cur;
}

/** Standard CLI entrypoint for structured `--root`/`--json` product gates. */
export function runStructuredGateCli({
  moduleUrl,
  repoRoot,
  evaluate,
  isBlocked = (report) => Boolean(report.blocked),
  blockedText,
  summaryText,
  formatFinding,
  argv = process.argv,
}) {
  return runGateMain(
    (args) => {
      const root = rootFromArgv(args, repoRoot);
      const jsonMode = args.includes("--json");
      const report = evaluate({ root });
      if (isBlocked(report)) {
        process.stdout.write(
          jsonMode ? `${JSON.stringify({ status: "blocked", ...report }, null, 2)}\n` : `${blockedText(report)}\n`,
        );
        return 2;
      }
      const findings = report.findings ?? [];
      if (jsonMode) {
        process.stdout.write(
          `${JSON.stringify({ status: findings.length === 0 ? "passed" : "failed", ...report }, null, 2)}\n`,
        );
      } else {
        process.stdout.write(`${summaryText(report)}\n`);
        for (const f of findings) process.stdout.write(`${formatFinding(f)}\n`);
      }
      return findings.length === 0 ? 0 : 1;
    },
    moduleUrl,
    argv,
  );
}
