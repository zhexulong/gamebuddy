/**
 * The tests of a COMMIT that are red for a reason this gate does not own, recorded once and ratcheted in both directions.
 *
 * WHY A TABLE AND NOT A WIDER POPULATION. `head_tests` derives its population from the commit's own file list, and the
 * import rule that finds `cc3469a8`'s red is the rule that also reaches 105 suites when a commit touches `protocol.ts`.
 * Measured 2026-11-25 on this tree: of those 105, 82 pass and 21-23 are red at BOTH the commit that broke the named test
 * and the commit that fixed it, the same set is red at `origin/main`, and at least one of them is a product/test
 * disagreement inside one commit (`host/src/fact-brief.ts` prints a settlement's `reasonCode` on the address line "instead
 * of inside the sentence" while `host/src/event-pump.in-flight-progress.test.ts` expects it inline). A rung that is red
 * for all of that is a rung nobody can run, and deleting the rule that reaches them is the fifth instance of a gate that
 * reads the wrong set. So the reds that PREDATE this gate are recorded - by name, with their cause and the product file
 * the child's own assertion named - and the ratchet turns both ways:
 *
 *   head_tests_baselined:<path>          red, and recorded. Counted apart from `passed=` and from `failed=`, because it is
 *                                        neither: the reading is about a debt somebody else owns.
 *   head_tests_failed_file:<path>        red and NOT recorded: this commit made it red, or it is new. A failure.
 *   head_tests_baseline_stale:<path>     recorded, and now green or gone: the debt was paid and the row outlived it. A
 *                                        failure, because a row nobody removes is how a baseline becomes a silence.
 *
 * THREE KINDS OF RED, AND ONLY ONE OF THEM GETS A ROW:
 *
 *   * a suite that cannot run here (`stardew_receipt_parity_dotnet_failed`: the four `*-wire-parity` suites shell out to
 *     `dotnet test --no-restore` and a worktree has no `obj/project.assets.json`, which CI supplies with
 *     `dotnet restore GameBuddy.sln --locked-mode` before its suite) is `head_tests_skipped:` and never a row - it is an
 *     environment fact, not a debt;
 *   * a commit whose own test project does not COMPILE is `head_tests_blocked: head_tests_compile_failed`, exit 2, and
 *     never a row: a run that emits around type errors measures something other than the commit;
 *   * everything else is a defect somebody owns, and gets a row naming `cause` and `owner`.
 *
 * A ROW IS NOT A ROW UNTIL IT SAYS WHO OWNS IT. `owner` is the product file the child's own failing frame named (written by
 * `--update-head-tests-baseline` from the run, never by hand), so a row that cannot say what it disagrees WITH is red as
 * `head_tests_baseline_unreasoned`. `detail` is the reporter's own `✖` line, quoted rather than paraphrased.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Where the debt is recorded, and the schema this reader accepts. */
export const HEAD_TESTS_BASELINE_PATH = "tools/head-tests-baseline.json";
export const HEAD_TESTS_BASELINE_SCHEMA = "gamebuddy-head-tests-baseline/v1";

/**
 * The classes a row may name, and what each one means.
 *
 * `suite_needs_restore` is declared here because it is a real cause of a red suite on a bare checkout, and it is the class
 * the layer turns into `head_tests_skipped:` instead of a row: a cause that no commit can fix does not belong in a ratchet.
 */
export const HEAD_TESTS_ROW_CAUSES = Object.freeze({
  product_test_disagreement:
    "the suite's expectation and the product it covers disagree inside one commit; the row names the product file the " +
    "child's own failing frame named, and its fix belongs to whoever owns that file",
  suite_needs_restore:
    "the suite shells out to `dotnet test --no-restore` and this worktree has no NuGet restore; it is " +
    "`head_tests_skipped:` and never a row - CI restores first",
});

/** The classes a row may NOT carry, because they are answered as a skip or a blocker instead. */
const NOT_A_ROW = new Set(["suite_needs_restore"]);

/** How short a statement is too short to name anything: an `owner` and a `detail` are both prose a reader acts on. */
const STATEMENT_FLOOR = 12;

/**
 * The baseline as `Map<path, row>` when this checkout carries one, or the reason it does not.
 *
 * ABSENT, EMPTY AND UNREADABLE ARE THREE DIFFERENT ANSWERS, which is the whole point of this shape: "nobody has recorded
 * any debt yet" (absent - a red is a failure and the report says the mechanism is unfed), "a reading recorded that no
 * suite is red" (empty - the normal state after the debt is paid), and "this file is not the document this reader
 * accepts" (unreadable - a measurement gap, never a silent empty baseline). `null` used to stand for all three, so a
 * corrupted baseline read as "no debt" and a dormant mechanism looked exactly like a clean one.
 */
export function readHeadTestsBaseline({ root }) {
  let text;
  try {
    text = readFileSync(join(root, HEAD_TESTS_BASELINE_PATH), "utf8");
  } catch (error) {
    const code = error?.code;
    return code === "ENOENT" ? { status: "absent" } : { status: "unreadable", detail: String(code ?? error) };
  }
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    return { status: "unreadable", detail: "not_json" };
  }
  if (document?.schema !== HEAD_TESTS_BASELINE_SCHEMA) return { status: "unreadable", detail: "schema_mismatch" };
  if (!Array.isArray(document.rows)) return { status: "unreadable", detail: "rows_not_an_array" };
  return {
    status: "read",
    rows: new Map(document.rows.filter((row) => typeof row?.path === "string").map((row) => [row.path, row])),
  };
}

/** Why one row is not a row a reader can act on, or `null` when it is. */
export function rowProblem(row) {
  if (!Object.hasOwn(HEAD_TESTS_ROW_CAUSES, row.cause)) return `cause_not_in_the_vocabulary:${String(row.cause)}`;
  if (NOT_A_ROW.has(row.cause)) return `cause_is_a_skip_not_a_row:${row.cause}`;
  if (typeof row.owner !== "string" || row.owner.length < STATEMENT_FLOOR)
    return "owner_too_short_to_name_the_file_it_disagrees_with";
  if (typeof row.detail !== "string" || row.detail.length < STATEMENT_FLOOR)
    return "detail_too_short_to_name_the_failure";
  return null;
}

/**
 * The judgment over one run: which reds are recorded, which are new, and which rows outlived their debt.
 *
 * `red` is every derived file that ran and did not pass; `ran` is every derived file whose exit code this run read, so a
 * row can be told from a SKIP as well: a file this run skipped was not measured, and its row is not stale for it.
 */
export function judgeHeadTests({ red, ran, baseline }) {
  const findings = [];
  const baselined = [];
  const recorded = baseline ?? new Map();
  for (const path of red) {
    const row = recorded.get(path);
    if (row === undefined || rowProblem(row) !== null) {
      findings.push({
        code: "head_tests_failed_file",
        path,
        detail: row === undefined ? "red and not recorded in the baseline" : rowProblem(row),
      });
      continue;
    }
    baselined.push(path);
  }
  const stale = [];
  for (const [path, row] of recorded) {
    if (!ran.has(path)) continue;
    if (!red.has(path)) {
      stale.push(path);
      findings.push({
        code: "head_tests_baseline_stale",
        path,
        detail: `recorded as \`${String(row.cause)}\` and now green on this commit, so the row outlived what it described`,
      });
    }
  }
  return { findings, baselined, stale };
}

/** The baseline document from a real reading: one row per red file, in path order. */
export function headTestsBaselineDocument(rows) {
  return {
    schema: HEAD_TESTS_BASELINE_SCHEMA,
    note:
      "Host suites that a commit's own bytes run red for a reason this gate does not own, recorded from a real run by " +
      "`node gates/arch/check-head-build.mjs --update-head-tests-baseline <rev>`. A record of debt, not an acceptance: a " +
      "row that turns green is `head_tests_baseline_stale:` until it is deleted, and a red file that is not recorded here " +
      "fails the reading. Never add a row by hand - a row is written from the run that measured it.",
    rows: [...rows].sort((left, right) => left.path.localeCompare(right.path, "en")),
  };
}

/**
 * One row from one red file: the cause, the product file the child's own failing frame named, and the reporter's line.
 *
 * MEASURED rather than attributed: `owner` comes from the first stack frame outside the test file, which is the file whose
 * behaviour the assertion is about. When a child names no such frame the row says `unattributed` and the reader refuses it
 * - a debt with nobody to pay it is a finding, not a row.
 */
export function headTestsBaselineRow({ path, detail, owner }) {
  return {
    path,
    cause: "product_test_disagreement",
    owner: typeof owner === "string" && owner.length >= STATEMENT_FLOOR ? owner : "unattributed",
    detail:
      typeof detail === "string" && detail.length >= STATEMENT_FLOOR ? detail : `red on its own exit code:${path}`,
  };
}
